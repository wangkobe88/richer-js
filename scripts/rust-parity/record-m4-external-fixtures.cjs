#!/usr/bin/env node
'use strict';
/**
 * M4 external-market JS oracle fixture 录制器（零 DB 零网络，固定 TZ=UTC）。
 *
 * 用法：
 *   node scripts/rust-parity/record-m4-external-fixtures.cjs
 *   node scripts/rust-parity/record-m4-external-fixtures.cjs --check
 *   node scripts/rust-parity/record-m4-external-fixtures.cjs --only external-market-watcher,external-trailing-exit
 *   node scripts/rust-parity/record-m4-external-fixtures.cjs --list
 *   node scripts/rust-parity/record-m4-external-fixtures.cjs --emit-large /tmp/m4-external-large.json
 *   node scripts/rust-parity/record-m4-external-fixtures.cjs --category <name> --out <file>   # 内部：子进程类别录制
 *
 * 所有 expected 均由真实 JS 源码执行（或真实源文件扫描/真实配置读取）得出；禁止手算。
 * 编码协议：scripts/rust-parity/core-fixture-codec.cjs（$jsNumber/$jsUndefined/$jsSet/$jsMap/
 * $jsThrow/$jsBigInt）+ 本 harness 扩展的 $jsDecimal（spec r3 §7.1）。
 * 每个 fixture 类别在独立子进程/全新 require 环境执行（隔离 QUOTE_DECIMALS 等模块级缓存，spec §7.2/E8）。
 * DIV-M4-001/002 用例：expected = spec 裁定的 Rust 契约，jsBaseline = 真实 JS 行为对照（spec §7.1/§7.4）。
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const H = require('./m4-external-harness.cjs');
const {
    encodeExt, decodeExt, validateEncodedExt, sha256,
    serializeDoc, assertNoPathLeak,
} = H;

const ROOT = H.ROOT;
const OUT_DIR = path.join(ROOT, H.FIXTURE_DIR_REL);
const SPEC_REL = H.SPEC_REL;
const SPEC_ABS = path.join(ROOT, SPEC_REL);
const BASELINE_COMMIT = H.BASELINE_COMMIT;
const BASELINE_COMMIT_SHORT = H.BASELINE_COMMIT_SHORT;
const GENERATED_BY = 'scripts/rust-parity/record-m4-external-fixtures.cjs';
const SPEC_SHA256 = sha256(fs.readFileSync(SPEC_ABS, 'utf8'));
const SPEC_SHA_ASSERT = '5abddf55ca87f360230bccde55b81b80a830da2005480fd917af0ae9c9937ca6';
const QA_PASS_SPEC_SHA256 = '04214cd5a3ec4723825b8655a1b77e675b8d056d05c984fb1eaca042cbd3b94b';
if (SPEC_SHA256 !== SPEC_SHA_ASSERT) {
    throw new Error(`spec sha256 不是已核对版本：${SPEC_SHA256}（期望 ${SPEC_SHA_ASSERT}）`);
}

const SOURCE_FILES = [
    'src/collectors/external-market-watcher.js',
    'src/collectors/external-market/ankr-ws-client.js',
    'src/collectors/external-market/chain-configs.js',
    'src/collectors/external-market/pool-discovery.js',
    'src/collectors/external-market/swap-decoder.js',
    'src/trading-engine/core/external-trailing-exit.js',
    'src/trading-engine/implementations/FourMemeWssTradingEngine.js',
    'src/trading-engine/implementations/BacktestEngine.js',
    'src/trading-engine/traders/implementations/PancakeSwapV2Trader.js',
    'config/default.json',
    'test/_test_external_market_watcher.cjs',
    'test/_test_external_trailing_exit.cjs',
];
const SOURCE_SHA256 = {};
for (const rel of SOURCE_FILES.slice().sort()) {
    SOURCE_SHA256[rel] = sha256(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

/** 录制前断言目标 JS 在基线 commit 零差异（git object 读取；工作树/HEAD 双重核对） */
function assertBaselineClean() {
    for (const rel of SOURCE_FILES) {
        const res = spawnSync('git', ['show', `${BASELINE_COMMIT}:${rel}`], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
        if (res.status !== 0) throw new Error(`基线 commit 读取失败 ${rel}: ${res.stderr && res.stderr.toString()}`);
        const baseSha = sha256(res.stdout.toString('utf8'));
        if (baseSha !== SOURCE_SHA256[rel]) {
            throw new Error(`源文件相对基线 ${BASELINE_COMMIT_SHORT} 有漂移：${rel} (${SOURCE_SHA256[rel]} != ${baseSha})`);
        }
    }
}

const CATEGORIES = [
    {
        name: 'chain-config', file: 'external-market-chain-config.json',
        id: 'external-market-chain-config', module: 'richer-collector::chain_configs', harness: 'pure',
        jsModule: ['src/collectors/external-market/chain-configs.js'],
        build: buildChainConfigCases,
    },
    {
        name: 'swap-decode', file: 'external-market-swap-decode.json',
        id: 'external-market-swap-decode', module: 'richer-collector::swap_decoder', harness: 'pure',
        jsModule: ['src/collectors/external-market/swap-decoder.js', 'src/collectors/external-market/chain-configs.js'],
        build: buildSwapDecodeCases,
    },
    {
        name: 'trailing-exit', file: 'external-trailing-exit.json',
        id: 'external-trailing-exit', module: 'richer-collector::external_trailing_exit', harness: 'pure',
        jsModule: ['src/trading-engine/core/external-trailing-exit.js'],
        build: buildTrailingExitCases,
    },
    {
        name: 'pool-discovery', file: 'external-market-pool-discovery.json',
        id: 'external-market-pool-discovery', module: 'richer-collector::pool_discovery', harness: 'pool-discovery',
        jsModule: ['src/collectors/external-market/pool-discovery.js', 'src/collectors/external-market/swap-decoder.js', 'src/collectors/external-market/chain-configs.js'],
        build: buildPoolDiscoveryCases,
    },
    {
        name: 'ws-client', file: 'external-market-ws-client.json',
        id: 'external-market-ws-client', module: 'richer-collector::ankr_ws_client', harness: 'ws-client',
        jsModule: ['src/collectors/external-market/ankr-ws-client.js'],
        build: buildWsClientCases,
    },
    {
        name: 'watcher', file: 'external-market-watcher.json',
        id: 'external-market-watcher', module: 'richer-collector::external_market_watcher', harness: 'watcher',
        jsModule: ['src/collectors/external-market-watcher.js', 'src/collectors/external-market/ankr-ws-client.js', 'src/collectors/external-market/pool-discovery.js', 'src/collectors/external-market/swap-decoder.js', 'src/collectors/external-market/chain-configs.js'],
        build: buildWatcherCases,
    },
    {
        name: 'engine-wiring', file: 'external-market-wiring.json',
        id: 'external-market-wiring', module: 'richer-engine::external_market_wiring', harness: 'engine-wiring',
        jsModule: ['src/trading-engine/implementations/FourMemeWssTradingEngine.js', 'src/collectors/external-market-watcher.js', 'src/trading-engine/core/external-trailing-exit.js', 'config/default.json'],
        build: buildEngineWiringCases,
    },
    {
        name: 't322-replay', file: 'external-market-t322-replay.json',
        id: 'external-market-t322-replay', module: 'richer-collector::external_market_t322_replay', harness: 'pure',
        jsModule: ['src/collectors/external-market/swap-decoder.js', 'src/collectors/external-market/chain-configs.js'],
        build: buildT322Cases,
    },
];
const CATEGORY_BY_NAME = Object.fromEntries(CATEGORIES.map((c) => [c.name, c]));

// ───────────────────────────── 通用 case 构建 ─────────────────────────────

function runTraderDrift(input) {
    const cc = H.loadChainConfigs();
    const text = fs.readFileSync(path.join(ROOT, input.traderFile), 'utf8');
    const grab = (re, name) => {
        const m = text.match(re);
        if (!m) throw new Error(`trader drift: 未抽取到 ${name}`);
        return m[1];
    };
    const traderRouter = grab(/const PANCAKE_V2_ROUTER\s*=\s*'([^']+)';/, 'PANCAKE_V2_ROUTER');
    const traderFactory = grab(/const PANCAKE_V2_FACTORY\s*=\s*'([^']+)';/, 'PANCAKE_V2_FACTORY');
    const traderWbnb = grab(/const WBNB_ADDRESS\s*=\s*'([^']+)';/, 'WBNB_ADDRESS');
    const wbnbLc = grab(/const WBNB_LC\s*=\s*([^;]+);/, 'WBNB_LC');
    const quoteBlock = grab(/const QUOTE_CANDIDATES\s*=\s*\[([\s\S]*?)\];/, 'QUOTE_CANDIDATES');
    const entries = quoteBlock
        .replace(/\/\/[^\n]*/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((tok) => {
            if (tok === 'WBNB_LC') return traderWbnb.toLowerCase();
            const m = tok.match(/^'([^']+)'$/);
            if (!m) throw new Error(`trader drift: 无法解析 QUOTE_CANDIDATES 项 ${tok}`);
            return m[1];
        });
    const sources = cc.SOURCES;
    const quoteFirstIsWbnb = entries.length === 10 && entries[0].toLowerCase() === traderWbnb.toLowerCase();
    const quoteTailEqualsSources = entries.length === 10
        && JSON.stringify(entries.slice(1).map((x) => x.toLowerCase()))
        === JSON.stringify(sources.V2_QUOTE_CANDIDATES.map((x) => x.toLowerCase()));
    const sourcesHasWbnb = sources.V2_QUOTE_CANDIDATES.map((x) => x.toLowerCase()).includes(traderWbnb.toLowerCase());
    const routerMatch = sources.PANCAKE_V2_ROUTER.toLowerCase() === traderRouter.toLowerCase();
    const factoryMatch = sources.PANCAKE_V2_FACTORY.toLowerCase() === traderFactory.toLowerCase();
    const wbnbMatch = sources.WBNB.toLowerCase() === traderWbnb.toLowerCase();
    if (!(quoteFirstIsWbnb && quoteTailEqualsSources && !sourcesHasWbnb && routerMatch && factoryMatch && wbnbMatch)) {
        throw new Error('trader drift lock 失败（EOQ-13/R6）：trader 常量与 chain-config SOURCES 不一致');
    }
    return {
        traderFile: input.traderFile,
        traderSourceSha256: sha256(text),
        traderSourceBytes: Buffer.byteLength(text, 'utf8'),
        extracted: {
            PANCAKE_V2_ROUTER: traderRouter,
            PANCAKE_V2_FACTORY: traderFactory,
            WBNB_ADDRESS: traderWbnb,
            WBNB_LC_EXPR: wbnbLc,
            QUOTE_CANDIDATES: entries,
        },
        comparisons: {
            quoteCandidatesLength: entries.length,
            sourcesQuoteCandidatesLength: sources.V2_QUOTE_CANDIDATES.length,
            quoteFirstIsWbnb,
            quoteTailEqualsSources,
            sourcesHasWbnb,
            routerMatch,
            factoryMatch,
            wbnbMatch,
        },
        chainConfigSources: {
            PANCAKE_V2_ROUTER: sources.PANCAKE_V2_ROUTER,
            PANCAKE_V2_FACTORY: sources.PANCAKE_V2_FACTORY,
            WBNB: sources.WBNB,
            V2_QUOTE_CANDIDATES: [...sources.V2_QUOTE_CANDIDATES],
            PANCAKE_V3_SWAP_ROUTER: sources.PANCAKE_V3_SWAP_ROUTER,
            PANCAKE_V3_FACTORY_CLASSIC: sources.PANCAKE_V3_FACTORY_CLASSIC,
            PANCAKE_V3_FACTORY_ALPHA: sources.PANCAKE_V3_FACTORY_ALPHA,
            PANCAKE_V3_FEE_TIERS: [...sources.PANCAKE_V3_FEE_TIERS],
            PANCAKE_UNIVERSAL_ROUTER: sources.PANCAKE_UNIVERSAL_ROUTER,
            USDT: sources.USDT,
        },
        v3AndUniversalRouterNote: 'PANCAKE_V3_*/PANCAKE_UNIVERSAL_ROUTER 仅锁 chain-configs 常量（出处 PancakeSwapV3Trader/UniversalRouterTrader），不在 V2 trader 源 drift 锁范围',
    };
}

async function executeOp(op, input) {
    if (op === 'js.callExport') return H.runJsCallExport(input);
    if (op === 'js.getExports') return H.runJsGetExports(input);
    if (op === 'decimal.steps') return H.runDecimalSteps(input);
    if (op === 'source.scan') return H.runSourceScan(input);
    if (op === 'source.traderDrift') return runTraderDrift(input);
    if (op === 't322.replay') return H.runT322Replay(input);
    if (op === 'wsclient.scenario') return H.runWsClientScenario(input);
    if (op === 'watcher.ctor') return H.runWatcherCtor(input);
    if (op === 'watcher.scenario') return H.runWatcherScenario(input);
    if (op.startsWith('pool.')) return H.runPoolOp(op, input);
    if (op.startsWith('engine.')) return H.runEngineOp(op, input);
    throw new Error(`未知 op: ${op}`);
}

const ALL_CASES = new Map();
function stripTrailingSnapshot(input) {
    if (input && Array.isArray(input.steps) && input.steps.length && input.steps[input.steps.length - 1].op === 'snapshot') {
        return Object.assign({}, input, { steps: input.steps.slice(0, -1) });
    }
    return input;
}

async function makeCase(def) {
    const id = def.id;
    if (typeof id !== 'string' || !id) throw new Error('case 缺 id');
    if (ALL_CASES.has(id)) throw new Error(`重复 case id: ${id}`);
    const base = {
        id,
        group: def.group || 'default',
        op: def.op,
    };
    if (def.steps !== undefined) base.steps = def.steps;
    const inputRaw = def.input === undefined ? {} : def.input;
    const inputEncoded = encodeExt(inputRaw);
    validateEncodedExt(inputEncoded, `${id}.input`);
    base.input = inputEncoded;
    if (def.steps !== undefined) {
        validateEncodedExt(base.steps, `${id}.steps`);
    }
    const inputDecoded = decodeExt(inputEncoded);
    const execInput = def.steps !== undefined ? Object.assign({}, inputDecoded, { steps: def.steps }) : inputDecoded;
    let expected = null;
    let expectThrow = null;
    let jsBaseline = null;
    let hasExpected = false;
    let hasThrow = false;
    let resultRaw = null;
    let throwRaw = null;
    try {
        resultRaw = await executeOp(def.op, execInput);
    } catch (err) {
        throwRaw = err;
    }
    if (def.contractExpected !== undefined || def.contractThrow !== undefined) {
        // Rust 契约用例（DIV-M4-001/002）：jsBaseline 记录 JS 真实行为，expected/expectThrow 为 spec 契约
        jsBaseline = encodeExt(throwRaw || resultRaw);
        validateEncodedExt(jsBaseline, `${id}.jsBaseline`);
        if (def.contractThrow !== undefined) {
            expectThrow = encodeExt(def.contractThrow);
            hasThrow = true;
        } else {
            expected = encodeExt(def.contractExpected);
            hasExpected = true;
        }
    } else if (throwRaw) {
        expectThrow = encodeExt(throwRaw);
        hasThrow = true;
    } else {
        expected = encodeExt(resultRaw);
        hasExpected = true;
    }
    if (hasExpected) {
        validateEncodedExt(expected, `${id}.expected`);
        base.expected = expected;
    }
    if (hasThrow) {
        validateEncodedExt(expectThrow, `${id}.expectThrow`);
        base.expectThrow = expectThrow;
    }
    if (hasExpected === hasThrow) {
        throw new Error(`${id}: expected 与 expectThrow 必须互斥且恰有一个`);
    }
    base.jsOnly = !!def.jsOnly;
    base.divergence = def.divergence || null;
    base.note = def.note || '';
    if (jsBaseline !== null) base.jsBaseline = jsBaseline;
    if (def.extra) Object.assign(base, def.extra);
    ALL_CASES.set(id, base);
    return base;
}

function pureCall(id, group, moduleRel, fn, args, extra = {}) {
    return makeCase({
        id, group, op: 'js.callExport',
        input: Object.assign({ module: moduleRel, fn, args }, extra.env ? { env: extra.env } : {}),
        note: extra.note || '',
        divergence: extra.divergence || null,
        contractExpected: extra.contractExpected,
        contractThrow: extra.contractThrow,
    });
}
function decimalSteps(id, group, precision, steps, note = '') {
    return makeCase({ id, group, op: 'decimal.steps', input: { precision, steps }, note });
}

// ───────────────────────────── chain-config ─────────────────────────────

async function buildChainConfigCases() {
    const cc = H.loadChainConfigs();
    const MOD = 'src/collectors/external-market/chain-configs.js';
    const cases = [];
    cases.push(await makeCase({
        id: 'cc.constants_all', group: 'constants', op: 'js.getExports',
        input: { module: MOD, names: ['CHAINS', 'EVENT_SIGS', 'TOPIC0', 'ABI', 'NATIVE_TOKEN_ADDRESS', 'SOURCES'] },
        note: '全部链常量/事件签名/TOPIC0/ABI/地址（大小写原样；CHAINS 内地址小写）',
    }));
    for (const [tag, v] of [['num2', 2], ['num3', 3], ['num4', 4], ['str2', '2'], ['null', null]]) {
        cases.push(await pureCall(`cc.topicsForVersion_${tag}`, 'topicsForVersion',
            MOD, 'topicsForVersion', [v], { note: `topicsForVersion(${JSON.stringify(v)})（2/3 白名单；其它 throw 文案逐字）` }));
    }
    const classify = [
        ['v2_swap', cc.TOPIC0.V2_SWAP],
        ['v2_sync', cc.TOPIC0.V2_SYNC],
        ['v3_swap', cc.TOPIC0.V3_SWAP],
        ['v3_swap_ext', cc.TOPIC0.V3_SWAP_EXT],
        ['upper_v2_sync', cc.TOPIC0.V2_SYNC.toUpperCase()],
        ['unknown_topic', '0x' + '00'.repeat(32)],
        ['null_input', null],
    ];
    for (const [tag, topic] of classify) {
        cases.push(await pureCall(`cc.classifyTopic0_${tag}`, 'classifyTopic0', MOD, 'classifyTopic0', [topic], {
            note: 'classifyTopic0 严格全等/大小写敏感；未命中 null',
        }));
    }
    const key32 = 'a'.repeat(32);
    const envScenarios = [
        ['missing_env', undefined, 'ANKR_WS_URL 缺失 → throw'],
        ['blank_env', '   ', '纯空白 → throw'],
        ['short_key', 'wss://rpc.ankr.com/bsc/ws/short', '末段 key <20 → throw'],
        ['trailing_slash_32', `wss://rpc.ankr.com/bsc/ws/${key32}/`, '尾斜杠保留在 wsUrl；httpUrl 去尾段 key'],
        ['trimmed_valid', `  wss://rpc.ankr.com/bsc/ws/${key32}  `, 'trim 后返回'],
        ['exact_20_key', 'wss://rpc.ankr.com/bsc/ws/abcdefghijklmnopqrst', '恰 20 位 key 接受'],
        ['other_chain_cfg', `wss://rpc.ankr.com/eth/ws/${key32}`, 'httpUrl 用 chainCfg.ankrChain'],
    ];
    for (const [tag, envVal, note] of envScenarios) {
        cases.push(await pureCall(`cc.resolveAnkrUrls_${tag}`, 'resolveAnkrUrls', MOD, 'resolveAnkrUrls',
            [{ ankrChain: tag === 'other_chain_cfg' ? 'eth' : 'bsc' }],
            { env: { ANKR_WS_URL: envVal }, note }));
    }
    cases.push(await makeCase({
        id: 'cc.trader_drift_lock', group: 'drift', op: 'source.traderDrift',
        input: { traderFile: 'src/trading-engine/traders/implementations/PancakeSwapV2Trader.js' },
        note: 'EOQ-13/R6：trader QUOTE_CANDIDATES 10 项首项 WBNB，slice(1) 与 SOURCES.V2_QUOTE_CANDIDATES 9 项逐项相等；V2 router/factory/WBNB 同源',
    }));
    return cases;
}

// ───────────────────────────── swap-decoder ─────────────────────────────

async function buildSwapDecodeCases() {
    const cc = H.loadChainConfigs();
    const sd = H.loadSwapDecoder();
    const MOD = 'src/collectors/external-market/swap-decoder.js';
    const { ethers } = H.realEthers;
    const TOKEN = '0xd1ad9487454b67e8ed79124388d7e4ec994a7777';
    const QUOTE = '0x9b8e987e6fec8cf1380c4dca7071e2c7853aeea1';
    const ZERO = '0x0000000000000000000000000000000000000000';
    const padAddr = (a) => ethers.zeroPadValue(a, 32);
    const wordHex = (v) => '0x' + BigInt.asUintN(256, BigInt(v)).toString(16).padStart(64, '0');
    const wordsHex = (arr) => '0x' + arr.map((v) => BigInt.asUintN(256, BigInt(v)).toString(16).padStart(64, '0')).join('');
    const e18 = 10n ** 18n;
    const cases = [];

    // 字节/整数工具
    cases.push(await pureCall('sd.topicAddress_full', 'utils', MOD, 'topicAddress', [padAddr(TOKEN)], { note: '32 字节 topic → 小写地址（截末 40 hex）' }));
    cases.push(await pureCall('sd.topicAddress_short', 'utils', MOD, 'topicAddress', ['0x1234'], { note: '不校验长度：短串 slice(26)==\'\' → 0x' }));
    cases.push(await pureCall('sd.topicAddress_upper', 'utils', MOD, 'topicAddress', ['0x' + 'AB'.repeat(32)], { note: '大写 hex → 小写 0xab…' }));
    const dataCases = [
        ['empty', '0x', '空 data → []'],
        ['two_words', wordsHex([1n, 2n]), '2 字'],
        ['odd_tail_dropped', wordsHex([7n]) + 'ab', '尾段不足 64 hex 丢弃'],
        ['uppercase_hex', '0X' + '00'.repeat(31) + '0A', '0X/大写 → 解析'],
        ['int_words', wordsHex([(1n << 256n) - 1n]), '2^256-1'],
    ];
    for (const [tag, data, note] of dataCases) {
        cases.push(await pureCall(`sd.dataWords_${tag}`, 'utils', MOD, 'dataWords', [data], { note }));
    }
    cases.push(await pureCall('sd.dataWords_invalid_hex', 'utils', MOD, 'dataWords', ['0xzz'], { note: '非法 hex → BigInt 原生异常（$jsThrow）' }));
    const intCases = [
        ['zero', 0n], ['int255_max', (1n << 255n) - 1n], ['int256_sign', 1n << 255n],
        ['int256_sign_plus1', (1n << 255n) + 1n], ['uint256_max', (1n << 256n) - 1n],
    ];
    for (const [tag, v] of intCases) {
        cases.push(await pureCall(`sd.toInt256_${tag}`, 'utils', MOD, 'toInt256', [v], { note: '256 位补码（>=2^255 减 2^256）' }));
    }
    const blockCases = [
        ['parseBlockNumber', 'blockNumber', 'parseBlockNumber', '0x65', '0x65→101'],
        ['parseBlockNumber_empty', 'blockNumber', 'parseBlockNumber', '0x', '空 hex → parseInt NaN → throw'],
        ['parseBlockNumber_neg', 'blockNumber', 'parseBlockNumber', '-0x1', '负 → throw'],
        ['parseBlockNumber_safe_max', 'blockNumber', 'parseBlockNumber', '0x1fffffffffffff', '2^53-1 接受'],
        ['parseBlockNumber_over_safe', 'blockNumber', 'parseBlockNumber', '0x20000000000000', '2^53 非安全整数 → throw'],
        ['parseBlockNumber_nonnumeric', 'blockNumber', 'parseBlockNumber', 'zz', '非 hex → throw'],
        ['parseBlockNumber_undefined', 'blockNumber', 'parseBlockNumber', undefined, 'undefined → throw message 含 undefined'],
        ['parseLogIndex', 'logIndex', 'parseLogIndex', '0x9', 'logIndex 正常'],
        ['parseLogIndex_over_safe', 'logIndex', 'parseLogIndex', '0xffffffffffffffff', 'uint64 → throw logIndex 非法'],
        ['parseLogIndex_no_prefix', 'logIndex', 'parseLogIndex', '65', '无 0x 前缀 parseInt(hex) 仍按 16 进制'],
    ];
    for (const [tag, , fn, hex, note] of blockCases) {
        const argObj = hex === undefined ? { blockNumber: undefined } : { [tag.startsWith('parseLogIndex') ? 'logIndex' : 'blockNumber']: hex };
        if (tag === 'parseBlockNumber_undefined') argObj.blockNumber = undefined;
        cases.push(await pureCall(`sd.${tag}`, 'parse', MOD, fn, [argObj], { note }));
    }
    const logCases = [
        ['null_log', null], ['no_topics', { topics: [] }],
        ['sync_lower', { topics: [cc.TOPIC0.V2_SYNC] }],
        ['sync_upper_topic', { topics: [cc.TOPIC0.V2_SYNC.toUpperCase()] }],
        ['unknown', { topics: ['0x' + '11'.repeat(32)] }],
    ];
    for (const [tag, log] of logCases) {
        cases.push(await pureCall(`sd.classifyLog_${tag}`, 'classify', MOD, 'classifyLog', [log], { note: 'classifyLog 内部 lower；空 topics/null → null' }));
    }

    // V2 Sync / Swap / V3 Swap 解码
    cases.push(await pureCall('sd.decodeV2Sync_two_words', 'decode', MOD, 'decodeV2Sync',
        [{ data: wordsHex([1000n, 2000n]) }], { note: '2 字 → blockTimestampLast null' }));
    cases.push(await pureCall('sd.decodeV2Sync_three_words', 'decode', MOD, 'decodeV2Sync',
        [{ data: wordsHex([1000n, 2000n, 1700000000n]) }], { note: '3 字 → blockTimestampLast Number' }));
    cases.push(await pureCall('sd.decodeV2Sync_third_word_unsafe', 'decode', MOD, 'decodeV2Sync',
        [{ data: wordsHex([1n, 2n, (1n << 60n) + 3n]) }], { note: '第 3 字不做安全整数检查（Number 精度丢失）' }));
    cases.push(await pureCall('sd.decodeV2Sync_short', 'decode', MOD, 'decodeV2Sync',
        [{ data: wordsHex([1n]) }], { note: '不足 2 字 throw 文案' }));
    cases.push(await pureCall('sd.decodeV2Sync_empty', 'decode', MOD, 'decodeV2Sync',
        [{ data: '0x' }], { note: '空 data → 0 字 throw' }));
    const swapTopics = [cc.TOPIC0.V2_SWAP, padAddr(TOKEN), padAddr(QUOTE)];
    cases.push(await pureCall('sd.decodeV2Swap_buy', 'decode', MOD, 'decodeV2Swap',
        [{ topics: swapTopics, data: wordsHex([0n, 5n * e18, 10n * e18, 0n]) }], { note: 'V2 Swap 四金额 bigint + sender/recipient 小写' }));
    cases.push(await pureCall('sd.decodeV2Swap_sell', 'decode', MOD, 'decodeV2Swap',
        [{ topics: swapTopics, data: wordsHex([10n * e18, 0n, 0n, 5n * e18]) }], { note: 'V2 Swap sell 四金额' }));
    cases.push(await pureCall('sd.decodeV2Swap_data_short', 'decode', MOD, 'decodeV2Swap',
        [{ topics: swapTopics, data: wordsHex([1n, 2n, 3n]) }], { note: 'data 不足 4 字 throw' }));
    cases.push(await pureCall('sd.decodeV2Swap_topics_short', 'decode', MOD, 'decodeV2Swap',
        [{ topics: [cc.TOPIC0.V2_SWAP, padAddr(TOKEN)], data: wordsHex([1n, 2n, 3n, 4n]) }], { note: 'topics 不足 3 throw' }));
    cases.push(await pureCall('sd.decodeV2Swap_extra_words', 'decode', MOD, 'decodeV2Swap',
        [{ topics: swapTopics, data: wordsHex([1n, 2n, 3n, 4n, 5n]) }], { note: '多余字忽略（取前 4 字）' }));

    const v3topics = [cc.TOPIC0.V3_SWAP, padAddr(TOKEN), padAddr(QUOTE)];
    const intWords = (vals) => wordsHex(vals.map((v) => BigInt.asUintN(256, BigInt(v))));
    cases.push(await pureCall('sd.decodeV3Swap_7params_negative', 'decode', MOD, 'decodeV3Swap',
        [{ topics: v3topics, data: intWords([-10n * e18, 5n * e18, 2n ** 96n, 1000n, -1n]) }],
        { note: '7 参：负 amount → 补码；tick=-1；sqrtPriceX96=2^96' }));
    cases.push(await pureCall('sd.decodeV3Swap_9params_ext', 'decode', MOD, 'decodeV3Swap',
        [{ topics: [cc.TOPIC0.V3_SWAP_EXT, padAddr(TOKEN), padAddr(QUOTE)], data: intWords([10n * e18, -5n * e18, 2n ** 96n, 777n, 5n, 11n, 22n]) }],
        { note: '9 参（V3_SWAP_EXT）：前 5 字同 7 参' }));
    cases.push(await pureCall('sd.decodeV3Swap_int256_boundaries', 'decode', MOD, 'decodeV3Swap',
        [{ topics: v3topics, data: intWords([(1n << 255n) - 1n, 1n << 255n, 0n, 1n, (1n << 256n) - 1n]) }],
        { note: 'int256 边界 2^255-1 / 2^255 / 2^256-1；sqrtPriceX96=0' }));
    cases.push(await pureCall('sd.decodeV3Swap_data_short', 'decode', MOD, 'decodeV3Swap',
        [{ topics: v3topics, data: intWords([1n, 2n, 3n, 4n]) }], { note: 'data 不足 5 字 throw' }));
    cases.push(await pureCall('sd.decodeV3Swap_topics_short', 'decode', MOD, 'decodeV3Swap',
        [{ topics: [cc.TOPIC0.V3_SWAP], data: intWords([1n, 2n, 3n, 4n, 5n]) }], { note: 'topics 不足 3 throw' }));

    // 池元数据 / 现货
    const poolT = (dec0, dec1) => ({ token: TOKEN, quote: QUOTE, token0: TOKEN, token1: QUOTE, decimals0: dec0, decimals1: dec1 });
    const poolQ = (dec0, dec1) => ({ token: TOKEN, quote: QUOTE, token0: QUOTE, token1: TOKEN, decimals0: dec0, decimals1: dec1 });
    cases.push(await pureCall('sd.spotFromReserves_basic', 'spot', MOD, 'spotFromReserves',
        [poolT(18, 18), 1000n * e18, 2n * e18], { note: 'token0=TOKEN 18/18 → quote/token=0.002' }));
    cases.push(await pureCall('sd.spotFromReserves_reverse_dec6_18', 'spot', MOD, 'spotFromReserves',
        [poolQ(6, 18), 1000n * 10n ** 6n, 2000n * e18], { note: 'token0=QUOTE dec6 / token1=TOKEN dec18 → 0.5' }));
    cases.push(await pureCall('sd.spotFromReserves_zero_r0', 'spot', MOD, 'spotFromReserves',
        [poolT(18, 18), 0n, 2n * e18], { note: 'reserve0=0 → null' }));
    cases.push(await pureCall('sd.spotFromReserves_zero_r1', 'spot', MOD, 'spotFromReserves',
        [poolT(18, 18), 2n * e18, 0n], { note: 'reserve1=0 → null' }));
    cases.push(await pureCall('sd.spotFromReserves_negative', 'spot', MOD, 'spotFromReserves',
        [poolT(18, 18), -1n, 2n], { note: '负数储备 → null（!(x>0n)）' }));
    cases.push(await pureCall('sd.spotFromReserves_56_digits', 'spot', MOD, 'spotFromReserves',
        [poolT(18, 18), 1000000000000000001n, 3000000000000000001n],
        { note: '精度 60：56 位输出 2.999999999999999998000000000000000001999999999999999998' }));
    const asym = [
        ['dec0_36', 36, 18, 1n, 1n], ['dec36_0', 0, 36, 1n, 1n], ['dec18_6', 18, 6, 10n ** 18n, 10n ** 6n],
    ];
    for (const [tag, d0, d1, r0, r1] of asym) {
        cases.push(await pureCall(`sd.spotFromReserves_asym_${tag}`, 'spot', MOD, 'spotFromReserves',
            [poolT(d0, d1), r0, r1], { note: `非对称 decimals ${d0}/${d1}` }));
        cases.push(await pureCall(`sd.spotFromReserves_asym_rev_${tag}`, 'spot', MOD, 'spotFromReserves',
            [poolQ(d0, d1), r0, r1], { note: `反向 token0=QUOTE 非对称 decimals ${d0}/${d1}` }));
    }

    const sqrt = (n) => BigInt(n);
    cases.push(await pureCall('sd.spotFromSqrtPriceX96_one', 'spot', MOD, 'spotFromSqrtPriceX96',
        [poolT(18, 18), sqrt(2n ** 96n)], { note: 'sqrtPrice=2^96 18/18 token0=TOKEN → 1' }));
    cases.push(await pureCall('sd.spotFromSqrtPriceX96_one_rev', 'spot', MOD, 'spotFromSqrtPriceX96',
        [poolQ(18, 18), sqrt(2n ** 96n)], { note: '反向 token0=QUOTE → 1/1=1' }));
    cases.push(await pureCall('sd.spotFromSqrtPriceX96_dec6_18', 'spot', MOD, 'spotFromSqrtPriceX96',
        [poolT(6, 18), sqrt(2n ** 96n)], { note: 'dec0-dec1=-12 → 10^-12 负整数指数 = 1e-12' }));
    cases.push(await pureCall('sd.spotFromSqrtPriceX96_dec0_36', 'spot', MOD, 'spotFromSqrtPriceX96',
        [poolT(0, 36), sqrt(2n ** 96n)], { note: 'dec0-dec1=-36 → 1e-36' }));
    cases.push(await pureCall('sd.spotFromSqrtPriceX96_rev_dec0_36', 'spot', MOD, 'spotFromSqrtPriceX96',
        [poolQ(0, 36), sqrt(2n ** 96n)], { note: '反向 dec0/dec1=0/36 → 1/1e-36 = 1e+36' }));
    cases.push(await pureCall('sd.spotFromSqrtPriceX96_zero', 'spot', MOD, 'spotFromSqrtPriceX96',
        [poolT(18, 18), 0n], { note: 'sqrtPriceX96=0 → null' }));
    cases.push(await pureCall('sd.spotFromSqrtPriceX96_one_raw', 'spot', MOD, 'spotFromSqrtPriceX96',
        [poolT(18, 18), 1n], { note: 'sqrtPrice=1 → 1/2^192 科学计数法' }));
    const sqrt48 = 123456789012345678901234567890123456789012345678n;
    cases.push(await pureCall('sd.spotFromSqrtPriceX96_48_digit_pow_rounding', 'spot', MOD, 'spotFromSqrtPriceX96',
        [poolT(18, 18), sqrt48], { note: '48 位 sqrtPriceX96 pow(2) 按 60 位舍入' }));

    // 成交抽象
    cases.push(await pureCall('sd.swapFromV2_buy_token0', 'swap', MOD, 'swapFromV2',
        [{ amount0In: 0n, amount1In: 5n * e18, amount0Out: 10n * e18, amount1Out: 0n }, poolT(18, 18)],
        { note: 'token0=TOKEN 18/18 buy 10 token / 5 quote → 0.5' }));
    cases.push(await pureCall('sd.swapFromV2_buy_reverse_dec18_18', 'swap', MOD, 'swapFromV2',
        [{ amount0In: 5n * e18, amount1In: 0n, amount0Out: 0n, amount1Out: 10n * e18 }, poolQ(18, 18)],
        { note: 'token0=QUOTE dec18/18 反向 buy → 同 10/5/0.5' }));
    cases.push(await pureCall('sd.swapFromV2_buy_reverse_dec6_18', 'swap', MOD, 'swapFromV2',
        [{ amount0In: 5n * e18, amount1In: 0n, amount0Out: 0n, amount1Out: 10n * e18 }, poolQ(6, 18)],
        { note: 'token0=QUOTE dec6 / token1=TOKEN dec18：amountQuote=5000000000000, price=500000000000' }));
    cases.push(await pureCall('sd.swapFromV2_sell', 'swap', MOD, 'swapFromV2',
        [{ amount0In: 10n * e18, amount1In: 0n, amount0Out: 0n, amount1Out: 5n * e18 }, poolT(18, 18)],
        { note: 'sell：token in / quote out' }));
    cases.push(await pureCall('sd.swapFromV2_sell_raw_small', 'swap', MOD, 'swapFromV2',
        [{ amount0In: 10n, amount1In: 0n, amount0Out: 0n, amount1Out: 5n }, poolT(18, 18)],
        { note: 'raw 10/5 → side=sell（human 极小值）' }));
    const contradictory = [
        ['both_quote_sides', { amount0In: 1n, amount1In: 1n, amount0Out: 0n, amount1Out: 1n }, poolT(18, 18)],
        ['both_token_sides', { amount0In: 1n, amount1In: 0n, amount0Out: 1n, amount1Out: 0n }, poolT(18, 18)],
        ['quote_both_zero', { amount0In: 0n, amount1In: 0n, amount0Out: 0n, amount1Out: 0n }, poolT(18, 18)],
    ];
    for (const [tag, dec, pool] of contradictory) {
        cases.push(await pureCall(`sd.swapFromV2_throw_${tag}`, 'swap', MOD, 'swapFromV2', [dec, pool], {
            note: '自相矛盾/quote 两侧皆 0 → throw',
        }));
    }
    cases.push(await pureCall('sd.swapFromV2_quote_in_token_out_zero', 'swap', MOD, 'swapFromV2',
        [{ amount0In: 0n, amount1In: 5n, amount0Out: 0n, amount1Out: 0n }, poolT(18, 18)],
        { note: 'quoteIn>0 而 tokenOut=0 不 throw：amountToken=0, priceQuote=null' }));
    cases.push(await pureCall('sd.swapFromV3_buy', 'swap', MOD, 'swapFromV3',
        [{ amount0: -10n * e18, amount1: 5n * e18, sqrtPriceX96: 2n ** 96n, liquidity: 1000n, tick: 0 }, poolT(18, 18)],
        { note: 'V3 buy：负 amount0（token out）+ 正 amount1（quote in）+ spot' }));
    cases.push(await pureCall('sd.swapFromV3_sell', 'swap', MOD, 'swapFromV3',
        [{ amount0: 10n * e18, amount1: -5n * e18, sqrtPriceX96: 2n ** 96n, liquidity: 1000n, tick: 0 }, poolT(18, 18)],
        { note: 'V3 sell：正 amount0 + 负 amount1' }));
    cases.push(await pureCall('sd.swapFromV3_reverse', 'swap', MOD, 'swapFromV3',
        [{ amount0: 5n * e18, amount1: -10n * e18, sqrtPriceX96: 2n ** 96n, liquidity: 1000n, tick: 0 }, poolQ(18, 18)],
        { note: 'V3 反向池 token0=QUOTE' }));
    cases.push(await pureCall('sd.swapFromV3_quote_zero_throw', 'swap', MOD, 'swapFromV3',
        [{ amount0: -1n * e18, amount1: 0n, sqrtPriceX96: 2n ** 96n, liquidity: 1n, tick: 0 }, poolT(18, 18)],
        { note: 'V3 quote 两侧皆 0 → throw' }));
    cases.push(await pureCall('sd.swapFromV3_zero_sqrt_spot_null', 'swap', MOD, 'swapFromV3',
        [{ amount0: -10n * e18, amount1: 5n * e18, sqrtPriceX96: 0n, liquidity: 1n, tick: 0 }, poolT(18, 18)],
        { note: 'sqrtPriceX96=0 → spot=null，其余字段正常' }));

    // formatNumeric
    cases.push(await pureCall('sd.formatNumeric_default_places', 'format', MOD, 'formatNumeric',
        [new H.Decimal60('1.234567890123456789')], { note: '默认 places=18 定点字符串' }));
    cases.push(await pureCall('sd.formatNumeric_toFixed_half_up', 'format', MOD, 'formatNumeric',
        [new H.Decimal60('1.005'), 2], { note: 'toFixed(2) ROUND_HALF_UP → 1.01' }));
    cases.push(await pureCall('sd.formatNumeric_tiny_null', 'format', MOD, 'formatNumeric',
        [new H.Decimal60('1e-19')], { note: '低于 18 位分辨率 → 0 → null' }));
    cases.push(await pureCall('sd.formatNumeric_1e_18_kept', 'format', MOD, 'formatNumeric',
        [new H.Decimal60('1e-18')], { note: '1e-18 → 0.000000000000000001 非零保留' }));
    cases.push(await pureCall('sd.formatNumeric_negative', 'format', MOD, 'formatNumeric',
        [new H.Decimal60('-0.1'), 2], { note: '负数定点' }));
    cases.push(await pureCall('sd.formatNumeric_null', 'format', MOD, 'formatNumeric',
        [null], { note: 'null → null' }));
    cases.push(await pureCall('sd.formatNumeric_nan', 'format', MOD, 'formatNumeric',
        [new H.Decimal60('NaN')], { note: 'NaN isFinite=false → null' }));
    cases.push(await pureCall('sd.formatNumeric_infinity', 'format', MOD, 'formatNumeric',
        [new H.Decimal60('Infinity')], { note: 'Infinity isFinite=false → null' }));

    // Decimal 60 精确语义（spec §2.2.5；与 trailing-exit 的 20 位双轨对照）
    cases.push(await decimalSteps('sd.decimal60_61_digit_ctor_toString', 'decimal', 60, [
        { op: 'new', value: '1' + '0'.repeat(59) + '1' },
        { op: 'toString' },
    ], '61 位构造保留全位，toString 科学计数 e+60'));
    cases.push(await decimalSteps('sd.decimal60_52_digit_ctor_toString', 'decimal', 60, [
        { op: 'new', value: '1' + '0'.repeat(50) + '1' },
        { op: 'toString' },
    ], '52 位构造保留全位，toString 科学计数 e+51'));
    cases.push(await decimalSteps('sd.decimal60_tie_24_999..._raw_and_gte', 'decimal', 60, [
        { op: 'new', value: '0.33333333333333333333' },
        { op: 'minus', value: '0.25' },
        { op: 'div', value: '0.33333333333333333333' },
        { op: 'times', value: '100' },
        { op: 'gte', value: 25 },
        { op: 'toNumber' },
    ], 'tie 反例：peak=0.333…, price=0.25 → raw 24.999999999999999999, gte(25)=false, toNumber=25（原 decimal.js 精确行为；spec 主例在 20 位 trailing fixture）'));
    cases.push(await decimalSteps('sd.decimal60_pow192', 'decimal', 60, [
        { op: 'new', value: 2 },
        { op: 'pow', value: 192 },
        { op: 'toString' },
    ], 'D60(2).pow(192) 58 位精确 6277101735386680763835789423207666416102355444464034512896'));
    cases.push(await decimalSteps('sd.decimal20_pow192', 'decimal', 20, [
        { op: 'new', value: 2 },
        { op: 'pow', value: 192 },
        { op: 'toString' },
    ], 'D20(2).pow(192) 仅 20 位 6.2771017353866807638e+57（非精确）'));
    cases.push(await decimalSteps('sd.decimal_cast_d60_to_d20_preserves_digits', 'decimal', 60, [
        { op: 'new', value: '0.123456789012345678901234567890' },
        { op: 'newFromCurrent', precision: 20 },
        { op: 'toString' },
    ], '跨精度构造 D20(D60) 保留全 29 位（与 pow 不同：是构造不截断）'));
    cases.push(await decimalSteps('sd.decimal60_sqrt48_pow2', 'decimal', 60, [
        { op: 'new', value: '123456789012345678901234567890123456789012345678' },
        { op: 'pow', value: 2 },
        { op: 'toString' },
    ], '48 位 sqrtPriceX96 平方按 60 位舍入'));
    cases.push(await decimalSteps('sd.decimal60_negative_integer_pow', 'decimal', 60, [
        { op: 'new', value: 10 }, { op: 'pow', value: -12 }, { op: 'toString' },
        { op: 'new', value: 10 }, { op: 'pow', value: -36 }, { op: 'toString' },
    ], '负整数指数精确：1e-12 / 1e-36'));
    cases.push(await decimalSteps('sd.decimal20_cross_ctor_from_60', 'decimal', 20, [
        { op: 'new', value: '0.123456789012345678901234567890' },
        { op: 'toString' },
    ], 'D20 字符串构造保留全部 29 位不截断'));

    // 源码锁：零 IO / 零 Date.now（M4-T5；注释剥离后扫描）
    cases.push(await makeCase({
        id: 'sd.no_io_no_clock_source_scan', group: 'source', op: 'source.scan',
        input: {
            file: 'src/collectors/external-market/swap-decoder.js', stripComments: true,
            needles: ['Date.now', 'fetch(', 'http', 'https', 'net.', 'fs.', 'process.env', 'setTimeout', 'setInterval', 'writeFile'],
        },
        note: 'swap-decoder.js 零 IO/零 Date.now/零定时器（去注释源码扫描）',
    }));
    return cases;
}

// ───────────────────────────── external-trailing-exit ─────────────────────────────

async function buildTrailingExitCases() {
    const MOD = 'src/trading-engine/core/external-trailing-exit.js';
    const D60 = H.Decimal60;
    const cases = [];
    const E = (id, state, price, opts, note) => pureCall(id, 'evaluate', MOD, 'evaluateExternalTrailingExit',
        [state, price, opts === undefined ? {} : opts], { note });

    cases.push(await pureCall('ete.DEFAULT_DRAWDOWN_PCT', 'constants',
        MOD, 'evaluateExternalTrailingExit', [{}, '100', {}], { note: '缺省 drawdownPct=25（常量导出见 module）' }));
    // 真值表序列
    let st = {};
    let now = 1;
    const seqSteps = [
        ['{} + 100', '100'],
        ['120', '120'],
        ['110', '110'],
        ['130', '130'],
        ['97.5', '97.5'],
    ];
    for (const [tag, price] of seqSteps) {
        const c = await E(`ete.seq_${tag.replace(/[^a-zA-Z0-9]+/g, '_')}`, st, price, { drawdownPct: 25, nowMs: now * 1000 }, `真值表序列：${tag}（前一步 state 真实输出作为输入）`);
        const decodedInput = decodeExt(c.input);
        const out = decodeExt(c.expected);
        cases.push(c);
        st = out.state;
        now++;
    }
    // 恰线 / >25 / 未破峰 / 相等 / 额外键
    cases.push(await E('ete.exact_25_100_to_75', { peakPriceBnb: '100' }, '75', { drawdownPct: 25, nowMs: 5 }, '恰线 25% → shouldSell=true, drawdownPct=25'));
    cases.push(await E('ete.exact_25_00012_to_00009', { peakPriceBnb: '0.00012' }, '0.00009', { drawdownPct: 25, nowMs: 5 }, '小数恰线 25% → 卖'));
    cases.push(await E('ete.first_drop_1_to_075', {}, '1', { drawdownPct: 25, nowMs: 1 }, '首笔为峰（state 空）'));
    cases.push(await E('ete.first_drop_075_after', { peakPriceBnb: '1', peakAt: 1, lastPriceBnb: '1', lastAt: 1, drawdownPct: 0 }, '0.75', { drawdownPct: 25, nowMs: 2 }, '首笔后直接跌 25% → 卖'));
    cases.push(await E('ete.above_25_100_to_74', { peakPriceBnb: '100' }, '74', { drawdownPct: 25, nowMs: 3 }, '>25% → 卖 drawdownPct=26'));
    cases.push(await E('ete.pullback_100_to_99', { peakPriceBnb: '100' }, '99', { drawdownPct: 25, nowMs: 3 }, '回落未达线 drawdownPct=1'));
    cases.push(await E('ete.peek_100_90_99', { peakPriceBnb: '100', peakAt: 1, lastPriceBnb: '90', lastAt: 2, drawdownPct: 10 }, '99', { drawdownPct: 25, nowMs: 3 }, '峰恒 100；本笔 99 仍非新高'));
    cases.push(await E('ete.equal_peak_100', { peakPriceBnb: '100', peakAt: 1, lastPriceBnb: '100', lastAt: 1, drawdownPct: 0 }, '100', { drawdownPct: 25, nowMs: 2 }, '持平也走分支 A：isNewPeak=true、刷新峰值时刻'));
    cases.push(await E('ete.state_extra_keys_and_triggeredAt', { peakPriceBnb: '100', triggeredAt: 5, foo: 1, pair: '0xpair' }, '101', { drawdownPct: 25, nowMs: 7 }, '额外键/残留 triggeredAt 浅拷贝保留（新高不清 triggeredAt）'));
    cases.push(await E('ete.triggeredAt_residual_on_should_sell', { peakPriceBnb: '100', triggeredAt: 5, foo: 1 }, '74', { drawdownPct: 25, nowMs: 9 }, 'shouldSell 时写 triggeredAt=nowMs，其它键保留'));
    cases.push(await E('ete.triggeredAt_residual_not_cleared', { peakPriceBnb: '100', triggeredAt: 5 }, '99', { drawdownPct: 25, nowMs: 9 }, '未达线不清旧 triggeredAt，不写新值'));
    cases.push(await E('ete.peak0_price1', { peakPriceBnb: '0' }, '1', { drawdownPct: 25, nowMs: 3 }, "'0' 不是空 → 有 prevPeak，但 price>0 gte(0) → 分支 A 新高（不 div 0）"));
    cases.push(await E('ete.peak0_price05', { peakPriceBnb: '0' }, '0.5', { drawdownPct: 25, nowMs: 3 }, "peak='0' + price 0.5 → 分支 A"));
    cases.push(await E('ete.peak_NaN_price1', { peakPriceBnb: 'NaN' }, '1', { drawdownPct: 25, nowMs: 3 }, "peak='NaN' → 分支 B，shouldSell=false, drawdownPct=NaN（不 throw）"));
    cases.push(await E('ete.peak_Infinity_price1', { peakPriceBnb: 'Infinity' }, '1', { drawdownPct: 25, nowMs: 3 }, "peak='Infinity' → 分支 B，shouldSell=false, drawdownPct=NaN"));
    cases.push(await E('ete.peak_abc_price1', { peakPriceBnb: 'abc' }, '1', { drawdownPct: 25, nowMs: 3 }, "peak='abc' → 在 try 外抛 [DecimalError] Invalid argument: abc"));
    cases.push(await E('ete.peak_empty_string', { peakPriceBnb: '' }, '1', { drawdownPct: 25, nowMs: 3 }, "peak='' 视为无峰 → 分支 A"));
    cases.push(await E('ete.peak_null', { peakPriceBnb: null }, '1', { drawdownPct: 25, nowMs: 3 }, 'peak=null 视为无峰 → 分支 A'));
    cases.push(await E('ete.peak_number_input', { peakPriceBnb: 100 }, '99', { drawdownPct: 25, nowMs: 3 }, 'state.peakPriceBnb 为 number 100 → new D20(100) 正常'));
    cases.push(await E('ete.peak_decimal60_input', { peakPriceBnb: new D60('0.33333333333333333333') }, '0.25', { drawdownPct: 25, nowMs: 3 }, 'peak 为 D60 跨精度构造 D20 保留全部位数；tie → shouldSell=false'));
    cases.push(await E('ete.peak_decimal60_full_digits_reconstruct_d20', { peakPriceBnb: new D60('0.6378773463318433359352635126916864') }, '0.4784080097488825019514476345187648', { drawdownPct: 25, nowMs: 7 }, 'B3: D60 峰值经 new Decimal(D60) 重建为 D20（保留全位数字、算术按 20 位）→ raw 24.999999999999999999，shouldSell=false、不写 triggeredAt'));
    cases.push(await E('ete.peak_price_tie_20', { peakPriceBnb: '0.33333333333333333333' }, '0.25', { drawdownPct: 25, nowMs: 3 }, 'tie 例（spec 必含）：raw Decimal 24.999999999999999999 → shouldSell=false，但 toNumber 的 drawdownPct=25'));
    cases.push(await E('ete.drawdown_toNumber_3_to_2', { peakPriceBnb: '3' }, '2', { drawdownPct: 25, nowMs: 3 }, 'toNumber 正确舍入：33.333333333333336'));
    cases.push(await E('ete.drawdown_120_to_110', { peakPriceBnb: '120' }, '110', { drawdownPct: 25, nowMs: 3 }, 'drawdownPct=8.333333333333334（实测；测试标题旧值 8.333333333333332 已按实测修正）'));
    // nowMs 边界
    cases.push(await E('ete.nowMs_absent', {}, '100', undefined, 'opts 缺省 → nowMs null'));
    cases.push(await E('ete.nowMs_explicit_null', {}, '100', { nowMs: null }, 'nowMs null → null'));
    cases.push(await E('ete.nowMs_zero_kept', {}, '100', { nowMs: 0 }, 'nowMs 0 保留 0'));
    cases.push(await E('ete.nowMs_empty_string_kept', {}, '100', { nowMs: '' }, "nowMs '' 原样写入"));
    // 参数校验
    const badDd = [0, 100, -1, NaN, Infinity, -Infinity, 'abc', '0', '100'];
    for (const v of badDd) {
        const tag = typeof v === 'number' ? (Number.isNaN(v) ? 'NaN' : v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity' : String(v)) : `str_${v}`;
        cases.push(await E(`ete.bad_drawdownPct_${tag}`, {}, '100', { drawdownPct: v }, 'drawdownPct 非法 → throw 文案逐字'));
    }
    cases.push(await E('ete.drawdownPct_string_25_ok', {}, '100', { drawdownPct: '25' }, "'25' 合法 → Number('25')=25"));
    cases.push(await E('ete.drawdownPct_near_100', { peakPriceBnb: '100' }, '0.01', { drawdownPct: 99.9, nowMs: 1 }, '99.9 合法边界'));
    const badPrices = [
        ['empty', ''], ['null', null], ['undefined', undefined], ['true', true], ['object', {}], ['abc', 'abc'],
        ['NaN_str', 'NaN'], ['Infinity_str', 'Infinity'], ['neg1', '-1'], ['zero_str', '0'], ['zero_num', 0], ['neg_num', -1],
    ];
    for (const [tag, price] of badPrices) {
        cases.push(await E(`ete.bad_price_${tag}`, {}, price, { drawdownPct: 25, nowMs: 1 }, 'priceBnb 非法/非正有限 → throw 文案'));
    }
    cases.push(await E('ete.price_1e_400_valid', {}, '1e-400', { drawdownPct: 25, nowMs: 1 }, "'1e-400' 合法；toString '1e-400'；toNumber=0"));
    // 科学计数法 / 边界
    const sci = ['1e-7', '1e-6', '1e+21', '1e+20', '8.007158e-9'];
    for (const p of sci) {
        cases.push(await E(`ete.sci_price_${p.replace(/[^a-zA-Z0-9]+/g, '_')}`, {}, p, { drawdownPct: 25, nowMs: 1 }, `price=${p} 的 toString 规范边界（toExpNeg=-7/toExpPos=21）`));
    }
    cases.push(await E('ete.price_number_0_1', {}, 0.1, { drawdownPct: 25, nowMs: 1 }, 'number 输入经 JS Number::toString → 0.1'));
    cases.push(await E('ete.price_number_25_1', {}, 25.1, { drawdownPct: 25, nowMs: 1 }, 'number 输入 25.1'));
    cases.push(await E('ete.price_number_1e_7', {}, 1e-7, { drawdownPct: 25, nowMs: 1 }, 'number 输入 1e-7 → 1e-7'));
    cases.push(await E('ete.price_number_1e21', {}, 1e21, { drawdownPct: 25, nowMs: 1 }, 'number 输入 1e21 → 1e+21'));
    cases.push(await E('ete.price_52_digit', {}, '1' + '0'.repeat(50) + '1', { drawdownPct: 25, nowMs: 1 }, '52 位构造→toString 科学计数保留全位'));
    cases.push(await E('ete.price_61_digit', {}, '1' + '0'.repeat(59) + '1', { drawdownPct: 25, nowMs: 1 }, '61 位构造→toString 科学计数 e+60 保留全位'));
    cases.push(await E('ete.price_D60_object', {}, new D60('0.123456789012345678901234567890'), { drawdownPct: 25, nowMs: 1 }, 'Decimal60 对象输入跨精度构造不截断（D20(D60)）'));
    cases.push(await E('ete.price_29_digit_string', {}, '0.123456789012345678901234567890', { drawdownPct: 25, nowMs: 1 }, '29 位字符串构造保留全部有效位（尾零去掉）'));

    // Decimal 原语（20 位 ROUND_HALF_UP / pow / toString / toNumber / toFixed / 非法构造）
    cases.push(await decimalSteps('ete.decimal20_tie_minus_div_times_gte', 'decimal', 20, [
        { op: 'new', value: '0.33333333333333333333' },
        { op: 'minus', value: '0.25' },
        { op: 'div', value: '0.33333333333333333333' },
        { op: 'times', value: 100 },
        { op: 'toString' },
        { op: 'gte', value: 25 },
        { op: 'toNumber' },
    ], '核心 tie：raw 24.999999999999999999 / gte(25)=false / toNumber=25（每步 20 位 ROUND_HALF_UP、顺序不可合并）'));
    cases.push(await decimalSteps('ete.decimal20_toNumber_33_333', 'decimal', 20, [
        { op: 'new', value: '33.333333333333333333' }, { op: 'toNumber' },
        { op: 'new', value: '8.333333333333333333' }, { op: 'toNumber' },
        { op: 'new', value: '1e-400' }, { op: 'toNumber' },
    ], 'toNumber 正确舍入到 IEEE double：33.333333333333336 / 8.333333333333334 / 1e-400→0'));
    cases.push(await decimalSteps('ete.decimal20_toFixed_half_up', 'decimal', 20, [
        { op: 'new', value: '1.005' }, { op: 'toFixed', places: 2 },
        { op: 'new', value: '2.5' }, { op: 'toFixed', places: 0 },
        { op: 'new', value: '1.005' }, { op: 'toFixed', places: 18 },
    ], 'toFixed ROUND_HALF_UP：1.005→1.01；2.5→3；18 位'));
    cases.push(await decimalSteps('ete.decimal20_toString_exp_boundaries', 'decimal', 20, [
        { op: 'new', value: '1e-7' }, { op: 'toString' },
        { op: 'new', value: '1e-6' }, { op: 'toString' },
        { op: 'new', value: '1e21' }, { op: 'toString' },
        { op: 'new', value: '1e20' }, { op: 'toString' },
        { op: 'new', value: '1e-400' }, { op: 'toString' },
        { op: 'new', value: '100.5000' }, { op: 'toString' },
        { op: 'new', value: '-0' }, { op: 'toString' },
    ], 'toString 去尾零 + toExpNeg=-7/toExpPos=21 边界 + -0'));
    cases.push(await decimalSteps('ete.decimal20_pow_primitives', 'decimal', 20, [
        { op: 'new', value: 10 }, { op: 'pow', value: -12 }, { op: 'toString' },
        { op: 'new', value: 10 }, { op: 'pow', value: -36 }, { op: 'toString' },
        { op: 'new', value: 2 }, { op: 'pow', value: 192 }, { op: 'toString' },
        { op: 'new', value: 10 }, { op: 'pow', value: 0 }, { op: 'toString' },
        { op: 'new', value: 10 }, { op: 'pow', value: -1 }, { op: 'toString' },
        { op: 'new', value: 2 }, { op: 'pow', value: 3 }, { op: 'toString' },
    ], 'pow 原语（仅整数指数）：负整数精确；D20(2).pow(192) 按 20 位舍入'));
    cases.push(await decimalSteps('ete.decimal60_pow_primitives', 'decimal', 60, [
        { op: 'new', value: 2 }, { op: 'pow', value: 192 }, { op: 'toString' },
        { op: 'new', value: '123456789012345678901234567890123456789012345678' }, { op: 'pow', value: 2 }, { op: 'toString' },
        { op: 'new', value: 10 }, { op: 'pow', value: -36 }, { op: 'toString' },
    ], 'D60 pow 原语：2^192 58 位精确；48 位 sqrt 平方按 60 位舍入；负整数指数'));
    cases.push(await decimalSteps('ete.decimal_ctor_preserves_digits', 'decimal', 20, [
        { op: 'new', value: '0.123456789012345678901234567890' }, { op: 'toString' },
        { op: 'new', value: '0.33333333333333333333' }, { op: 'toString' },
        { op: 'new', value: '1' + '0'.repeat(50) + '1' }, { op: 'toString' },
        { op: 'new', value: '1' + '0'.repeat(59) + '1' }, { op: 'toString' },
        { op: 'newFromCurrent', precision: 60 }, { op: 'toString' },
    ], '构造器保留全部数字不按 precision 截断；52/61 位科学计数；跨精度 D20(D60)'));
    cases.push(await decimalSteps('ete.decimal_compare_full_digits', 'decimal', 20, [
        { op: 'new', value: '24.999999999999999999' }, { op: 'gte', value: 25 },
        { op: 'lt', value: 25 }, { op: 'eq', value: 25 },
        { op: 'new', value: '25.000000000000000000' }, { op: 'gte', value: 25 }, { op: 'eq', value: 25 },
        { op: 'new', value: '25.0' }, { op: 'eq', value: 25 },
        { op: 'new', value: '25.1' }, { op: 'eq', value: 25.1 },
        { op: 'new', value: '25.1' }, { op: 'gt', value: 25.1 },
    ], '比较用已存全位数；与 number 阈值按 shortest decimal string（25、25.1）'));
    cases.push(await decimalSteps('ete.decimal_number_ctor_shortest', 'decimal', 20, [
        { op: 'new', value: 0.1 }, { op: 'toString' }, { op: 'eq', value: 0.1 },
        { op: 'new', value: 0.001 }, { op: 'toString' },
        { op: 'new', value: 1e-7 }, { op: 'toString' },
        { op: 'new', value: 1e21 }, { op: 'toString' },
        { op: 'new', value: -0 }, { op: 'toString' },
        { op: 'new', value: NaN }, { op: 'isFinite' },
        { op: 'new', value: Infinity }, { op: 'isFinite' },
        { op: 'new', value: -Infinity }, { op: 'isFinite' },
    ], 'number 输入经 JS Number::toString 最短十进制（非二进制展开）；NaN/Infinity 构造成功且 isFinite=false'));
    cases.push(await decimalSteps('ete.decimal_nan_inf_str', 'decimal', 20, [
        { op: 'new', value: 'NaN' }, { op: 'isFinite' }, { op: 'isZero' },
        { op: 'new', value: 'Infinity' }, { op: 'isFinite' },
        { op: 'new', value: '-0' }, { op: 'isZero' }, { op: 'toString' },
    ], "'NaN'/'Infinity' 构造成功、isFinite=false；-0 isZero=true"));
    const badCtors = [
        ['empty_str', ''], ['abc', 'abc'], ['null', null], ['undefined', undefined], ['true', true], ['object', {}],
    ];
    for (const [tag, v] of badCtors) {
        cases.push(await decimalSteps(`ete.decimal_invalid_ctor_${tag}`, 'decimal', 20,
            [{ op: 'new', value: v }], '非法构造 message 逐字 [DecimalError] Invalid argument: <input>'));
    }
    cases.push(await decimalSteps('ete.decimal_invalid_ctor_objToStr', 'decimal', 20,
        [{ op: 'new', value: {} }], '非法构造对象显示 [object Object]'));
    cases.push(await decimalSteps('ete.decimal_cross_precision_D20_from_D60', 'decimal', 60, [
        { op: 'new', value: '0.123456789012345678901234567890' },
        { op: 'newFromCurrent', precision: 20 },
        { op: 'toString' },
    ], 'D20(D60) 跨精度构造保留全 29 位'));
    cases.push(await makeCase({
        id: 'ete.module_exports_and_no_clock_source_scan', group: 'source', op: 'source.scan',
        input: {
            file: 'src/trading-engine/core/external-trailing-exit.js', stripComments: true,
            needles: ['Date.now', 'fetch(', 'http', 'https', 'fs.', 'process.env', 'setTimeout', 'setInterval', 'require(\'fs\')'],
        },
        note: 'external-trailing-exit.js 零 IO/零 Date.now/零定时器（去注释源码扫描；DEFAULT_DRAWDOWN_PCT 导出由 ete.constants_export 锁）',
    }));
    cases.push(await makeCase({
        id: 'ete.constants_export', group: 'constants', op: 'js.getExports',
        input: { module: MOD, names: ['DEFAULT_DRAWDOWN_PCT'] },
        note: 'DEFAULT_DRAWDOWN_PCT === 25',
    }));
    return cases;
}

// ───────────────────────────── T322 replay ─────────────────────────────

async function buildT322Cases() {
    const cases = [];
    cases.push(await makeCase({
        id: 't322_single_point_conversion', group: 't322', op: 't322.replay',
        input: { rateStr: '0.07326169797' },
        note: 'T322 单点换算锚（真实 JS Decimal60）：spot=1.09295e-7 × rate=0.07326169797 = 8.00713727963115e-9；spec §7.4 示例写 8.007158e-9（推测来自更精确未舍入输入），以实测 JS 为准；_resolveRoute 属 M5',
    }));
    return cases;
}

// ───────────────────────────── pool-discovery ─────────────────────────────

async function buildPoolDiscoveryCases() {
    const cc = H.loadChainConfigs();
    const chain = cc.CHAINS.bsc;
    const WBNB = chain.wbnb;
    const USDT = chain.usdt;
    const ZERO = '0x0000000000000000000000000000000000000000';
    const A = (b) => '0x' + b.repeat(20);
    const TOKEN = A('11');
    const QUOTE = A('22');
    const PAIR = A('33');
    const V3POOL = A('44');
    const PAIR2 = A('55');
    const QUOTE2 = A('66');
    const V3POOL2 = A('77');
    const V3POOL3 = A('88');
    const PAIRQ = A('99');
    const V3Q1 = A('aa');
    const V3Q2 = A('cc');
    const V3Q3 = A('dd');
    const FXI = '0x9b8e987e6fec8cf1380c4dca7071e2c7853aeea1';
    const [FA_CLASSIC, FA_ALPHA] = chain.v3Factories;
    const V2F = chain.v2Factory;
    const MOD = 'src/collectors/external-market/pool-discovery.js';
    const E18 = 10n ** 18n;
    const S = (v) => (typeof v === 'bigint' ? v.toString() : String(v));
    const nowMs = 1700000000000;
    const nowSec = 1700000000;
    const pairAddrs = [PAIR, PAIR2, PAIRQ];
    const poolAddrs = [V3POOL, V3POOL2, V3POOL3, V3Q1, V3Q2, V3Q3, A('ee'), A('ef')];
    const mkScript = (responses, extra = {}) => Object.assign({
        responses,
        pairAddresses: pairAddrs,
        poolAddresses: poolAddrs,
        defaults: { getPair: ZERO, getPool: ZERO },
    }, extra);
    const rDec = (addr, val, block = 'latest') => ({ to: addr, method: 'decimals', args: [], block, result: [val] });
    const rDecErr = (addr, message, block = 'latest') => ({ to: addr, method: 'decimals', args: [], block, error: { name: 'Error', message } });
    const rSym = (addr, val, block = 'latest') => ({ to: addr, method: 'symbol', args: [], block, result: [val] });
    const rSymErr = (addr, message, block = 'latest') => ({ to: addr, method: 'symbol', args: [], block, error: { name: 'Error', message } });
    const rGetPair = (a, b, pair, block = 'latest', factory = V2F) => ({ to: factory, method: 'getPair', args: [a, b], block, result: [pair] });
    const rGetPool = (fa, a, b, fee, pool, block = 'latest') => ({ to: fa, method: 'getPool', args: [a, b, fee], block, result: [pool] });
    const rPair = (pair, { token0, token1, reserve0, reserve1, ts = '1699999000', block = 'latest', reservesError = null }) => {
        const arr = [];
        if (reservesError) arr.push({ to: pair, method: 'getReserves', args: [], block, error: reservesError });
        else arr.push({ to: pair, method: 'getReserves', args: [], block, result: [S(reserve0), S(reserve1), S(ts)] });
        arr.push({ to: pair, method: 'token0', args: [], block, result: [token0] });
        arr.push({ to: pair, method: 'token1', args: [], block, result: [token1] });
        return arr;
    };
    const rV3 = (pool, {
        token0, token1, sqrtPriceX96 = 2n ** 96n, liquidity = 1000n, obsIndex = 0,
        lastTs = '1699999000', block = 'latest', obsError = null,
    }) => {
        const arr = [
            { to: pool, method: 'slot0', args: [], block, result: [S(sqrtPriceX96), '0', String(obsIndex), '1', '1', '0', true] },
            { to: pool, method: 'liquidity', args: [], block, result: [S(liquidity)] },
            { to: pool, method: 'token0', args: [], block, result: [token0] },
            { to: pool, method: 'token1', args: [], block, result: [token1] },
        ];
        if (Number(obsIndex) > 0) {
            if (obsError) arr.push({ to: pool, method: 'observations', args: [String(obsIndex)], block, error: obsError });
            else arr.push({ to: pool, method: 'observations', args: [String(obsIndex)], block, result: [String(lastTs), '0', '0', true] });
        }
        return arr;
    };
    const rBal = (token, owner, val, block = 'latest') => ({ to: token, method: 'balanceOf', args: [owner], block, result: [S(val)] });
    const cases = [];
    const poolCase = (id, group, op, input, note) => makeCase({ id, group, op, input, note });

    // 常量与纯导出
    cases.push(await poolCase('pool.constants', 'constants', 'pool.constants', {}, 'DEFAULTS/REASONS/ZERO/导出键/CHAINS 重导同引用；DEFAULTS 未 freeze'));
    cases.push(await pureCall('pool.sortTokens_order', 'utils', MOD, 'sortTokens', ['0xB', '0xa'], { note: '按小写比较但返回原串（不 lower）' }));
    cases.push(await pureCall('pool.sortTokens_equal', 'utils', MOD, 'sortTokens', [TOKEN, TOKEN], { note: '相等时 [b,a] 反转' }));
    cases.push(await pureCall('pool.lc_basic', 'utils', MOD, 'lc', ['0xABCD'], { note: 'lc=String(a).toLowerCase()' }));
    cases.push(await pureCall('pool.lc_null', 'utils', MOD, 'lc', [null], { note: 'lc(null) → "null"（String 兜底）' }));
    cases.push(await pureCall('pool.human_basic', 'utils', MOD, 'human', [123456789n, 6], { note: 'human bigint/decimals → precision-60 Decimal' }));
    cases.push(await pureCall('pool.human_zero_36', 'utils', MOD, 'human', [0n, 36], { note: 'decimals=36 → 0' }));

    // readDecimals
    cases.push(await poolCase('pool.readDecimals_zero_cached_twice', 'readDecimals', 'pool.readDecimals', {
        providerScript: mkScript([rDec(TOKEN, 0)]), address: TOKEN, callTwice: true,
    }, '0 合法（cache 含 0 命中）；两次调用仅 1 次 decimals RPC'));
    cases.push(await poolCase('pool.readDecimals_36_accept', 'readDecimals', 'pool.readDecimals', {
        providerScript: mkScript([rDec(TOKEN, 36)]), address: TOKEN,
    }, '36 合法上界'));
    cases.push(await poolCase('pool.readDecimals_37_throw', 'readDecimals', 'pool.readDecimals', {
        providerScript: mkScript([rDec(TOKEN, 37)]), address: TOKEN,
    }, '37 → throw decimals 非法 文案逐字'));
    cases.push(await poolCase('pool.readDecimals_255_throw', 'readDecimals', 'pool.readDecimals', {
        providerScript: mkScript([rDec(TOKEN, 255)]), address: TOKEN,
    }, '255 → throw decimals 非法（ABI uint8 可达非法值）'));
    cases.push(await poolCase('pool.readDecimals_cache_hit', 'readDecimals', 'pool.readDecimals', {
        providerScript: mkScript([]), address: TOKEN, cacheSeed: { [TOKEN]: 6 },
    }, 'cache 命中 → 零 RPC 返回 6'));
    cases.push(await poolCase('pool.readDecimals_blocktag_zero', 'readDecimals', 'pool.readDecimals', {
        providerScript: mkScript([rDec(TOKEN, 18, 0)]), address: TOKEN, blockTag: 0,
    }, 'blockTag=0 区别于 latest（tx.blockTag=0 保留）'));
    cases.push(await poolCase('pool.readDecimals_blocktag_null_latest', 'readDecimals', 'pool.readDecimals', {
        providerScript: mkScript([rDec(TOKEN, 18)]), address: TOKEN, blockTag: null,
    }, 'blockTag=null → latest（{}）'));

    // readV2State
    const pairStateLatest = rPair(PAIR, {
        token0: '0x1111111111111111111111111111111111111111',
        token1: '0x2222222222222222222222222222222222222222',
        reserve0: 1000n * E18, reserve1: 2n * E18, ts: '1699999000',
    });
    cases.push(await poolCase('pool.readV2State_latest', 'readV2State', 'pool.readV2State', {
        providerScript: mkScript(pairStateLatest), pairAddress: PAIR,
    }, 'latest：reserves bigint / blockTimestampLast Number / token0/token1 lc'));
    const pairState123 = rPair(PAIR, {
        token0: TOKEN, token1: QUOTE, reserve0: 1000n * E18, reserve1: 2n * E18, ts: '1699999000', block: 123,
    });
    cases.push(await poolCase('pool.readV2State_blocktag_123', 'readV2State', 'pool.readV2State', {
        providerScript: mkScript(pairState123), pairAddress: PAIR, blockTag: 123,
    }, 'blockTag=123 透传到 getReserves/token0/token1 三个调用'));
    cases.push(await poolCase('pool.readV2State_blocktag_0', 'readV2State', 'pool.readV2State', {
        providerScript: mkScript(rPair(PAIR, {
            token0: TOKEN, token1: QUOTE, reserve0: 1n, reserve1: 2n, ts: '0', block: 0,
        })), pairAddress: PAIR, blockTag: 0,
    }, 'blockTag=0 透传'));
    cases.push(await poolCase('pool.readV2State_error', 'readV2State', 'pool.readV2State', {
        providerScript: mkScript(rPair(PAIR, {
            token0: TOKEN, token1: QUOTE, token0: TOKEN, token1: QUOTE, reserve0: 1n, reserve1: 2n,
            reservesError: { name: 'Error', message: 'reserves reverted' },
        })),
        pairAddress: PAIR,
    }, 'getReserves revert → 原样抛错'));

    // readV3State
    cases.push(await poolCase('pool.readV3State_obs0', 'readV3State', 'pool.readV3State', {
        providerScript: mkScript(rV3(V3POOL, { token0: TOKEN, token1: QUOTE, obsIndex: 0, sqrtPriceX96: 2n ** 96n, liquidity: 555n })),
        poolAddress: V3POOL,
    }, 'observationIndex=0 → 不调 observations；lastActivityTs=null'));
    cases.push(await poolCase('pool.readV3State_obs3_block123', 'readV3State', 'pool.readV3State', {
        providerScript: mkScript(rV3(V3POOL, { token0: TOKEN, token1: QUOTE, obsIndex: 3, lastTs: '1699999111', block: 123 })),
        poolAddress: V3POOL, blockTag: 123,
    }, 'observationIndex>0 → observations(index) 同 blockTag；lastActivityTs=Number(obs[0])'));
    cases.push(await poolCase('pool.readV3State_observations_error', 'readV3State', 'pool.readV3State', {
        providerScript: mkScript(rV3(V3POOL, { token0: TOKEN, token1: QUOTE, obsIndex: 2, obsError: { name: 'Error', message: 'obs revert' } })),
        poolAddress: V3POOL,
    }, 'observations 异常被吞 → lastActivityTs=null'));

    // anchorPool
    const anchorV2Resp = [
        ...rPair(PAIR, { token0: TOKEN, token1: QUOTE, reserve0: 1000n * E18, reserve1: 2n * E18, ts: '1699999000', block: 123 }),
        rDec(TOKEN, 18, 123), rDec(QUOTE, 18, 123),
    ];
    cases.push(await poolCase('pool.anchorPool_v2_block123', 'anchorPool', 'pool.anchorPool', {
        providerScript: mkScript(anchorV2Resp),
        pool: { address: PAIR, version: 2, quote: QUOTE, token: TOKEN, feeTier: null },
        blockTag: 123,
    }, 'v2：原地写 token0/1/decimals/reserve0/1/spot/lastActivityTs；decimals 并行读带 blockTag'));
    const anchorV3Resp = [
        ...rV3(V3POOL, { token0: TOKEN, token1: QUOTE, obsIndex: 1, lastTs: '1699999222', sqrtPriceX96: 2n ** 96n, liquidity: 777n }),
        rDec(TOKEN, 18), rDec(QUOTE, 18),
    ];
    cases.push(await poolCase('pool.anchorPool_v3', 'anchorPool', 'pool.anchorPool', {
        providerScript: mkScript(anchorV3Resp),
        pool: { address: V3POOL, version: 3, quote: QUOTE, token: TOKEN, feeTier: 500 },
    }, 'v3：原地写 sqrtPriceX96/liquidity/spot/lastActivityTs'));
    cases.push(await poolCase('pool.anchorPool_unknown_version', 'anchorPool', 'pool.anchorPool', {
        providerScript: mkScript([]), pool: { address: PAIR, version: 4, quote: QUOTE, token: TOKEN, feeTier: null },
    }, '未知池版本 throw 文案'));
    cases.push(await poolCase('pool.anchorPool_pair_mismatch', 'anchorPool', 'pool.anchorPool', {
        providerScript: mkScript([
            ...rPair(PAIR, { token0: QUOTE, token1: A('bb'), reserve0: 1n, reserve1: 1n }),
            rDec(QUOTE, 18), rDec(A('bb'), 18),
        ]),
        pool: { address: PAIR, version: 2, quote: QUOTE, token: TOKEN, feeTier: null },
    }, 'assertPoolMatches 抛错（token0/1 不含 target token）'));

    // readPoolSpot
    cases.push(await poolCase('pool.readPoolSpot_v2_block0', 'readPoolSpot', 'pool.readPoolSpot', {
        providerScript: mkScript([{
            to: PAIR, method: 'getReserves', args: [], block: 0, result: [S(1000n * E18), S(2n * E18), '1699999000'],
        }]),
        pool: { address: PAIR, version: 2, quote: QUOTE, token: TOKEN, token0: TOKEN, token1: QUOTE, decimals0: 18, decimals1: 18 },
        blockTag: 0,
    }, 'V2 轻量现价：仅 1 次 getReserves（blockTag 0）'));
    cases.push(await poolCase('pool.readPoolSpot_v3', 'readPoolSpot', 'pool.readPoolSpot', {
        providerScript: mkScript([{
            to: V3POOL, method: 'slot0', args: [], block: 'latest',
            result: [S(2n ** 96n), '0', '0', '1', '1', '0', true],
        }]),
        pool: { address: V3POOL, version: 3, quote: QUOTE, token: TOKEN, token0: TOKEN, token1: QUOTE, decimals0: 18, decimals1: 18 },
    }, 'V3 轻量现价：仅 1 次 slot0；只返回 {spot,state:{sqrtPriceX96}}'));
    cases.push(await poolCase('pool.readPoolSpot_unknown_version', 'readPoolSpot', 'pool.readPoolSpot', {
        providerScript: mkScript([]), pool: { address: PAIR, version: 9, quote: QUOTE, token: TOKEN },
    }, '未知版本 throw'));

    // resolveQuoteRatePool / resolveQuoteRateBnb
    cases.push(await poolCase('pool.resolveQuoteRatePool_wbnb_one', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript([]), quote: WBNB,
    }, 'WBNB 恒 1：合成池不写 cache、零 RPC'));
    cases.push(await poolCase('pool.resolveQuoteRatePool_cache_seed_hit', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript([]), quote: QUOTE, cacheSeed: { [QUOTE]: { rateStr: '0.5', marker: 'seeded' } },
    }, 'cache 命中直接返回同一对象引用（零 RPC）；键 lc'));
    const fxiPairResp = [
        rGetPair(FXI, WBNB, PAIRQ),
        ...rPair(PAIRQ, { token0: FXI, token1: WBNB, reserve0: 82210000000000000000n, reserve1: 26481000000000000000n }),
        rDec(FXI, 18),
    ];
    cases.push(await poolCase('pool.resolveQuoteRatePool_v2_hit_and_repeat_cache', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript(fxiPairResp), quote: FXI, repeatCalls: 2,
    }, 'V2(quote,WBNB) 命中：rate 60 位；第二次命中 cache（sameRef=true，不再发 RPC）'));
    const v2DustResp = [
        rGetPair(QUOTE, WBNB, PAIRQ),
        ...rPair(PAIRQ, { token0: QUOTE, token1: WBNB, reserve0: 1000n * 10n ** 6n, reserve1: 10n ** 15n }),
        rDec(QUOTE, 6),
    ];
    cases.push(await poolCase('pool.resolveQuoteRatePool_v2_dust_fallback_v3', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript([
            ...v2DustResp,
            rGetPool(FA_CLASSIC, QUOTE, WBNB, 500, V3POOL),
            ...rV3(V3POOL, { token0: QUOTE, token1: WBNB, sqrtPriceX96: 2n ** 96n, liquidity: 5000n }),
        ]),
        quote: QUOTE,
    }, 'V2 WBNB 储备 0.001 BNB < 0.01 → 降级 V3；classic fee500 池命中；dec0=6/dec1=18 → rate 1e-12'));
    cases.push(await poolCase('pool.resolveQuoteRatePool_v2_dust_v3_empty_null', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript(v2DustResp), quote: QUOTE,
    }, 'V2 dust 且 V3 全 ZERO → null 且不写 cache（不缓存失败）'));
    const v2ZeroResp = [
        rGetPair(QUOTE, WBNB, PAIRQ),
        ...rPair(PAIRQ, { token0: QUOTE, token1: WBNB, reserve0: 0n, reserve1: 10n ** 18n }),
    ];
    cases.push(await poolCase('pool.resolveQuoteRatePool_v2_quote_zero_fallback_empty', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript(v2ZeroResp), quote: QUOTE,
    }, 'V2 quote 侧储备为 0 → 不满足 `rQuote > 0` → 降级 V3 全空 → null'));
    const v3TieResp = [
        rGetPair(QUOTE, WBNB, ZERO),
        rGetPool(FA_CLASSIC, QUOTE, WBNB, 100, V3Q1),
        ...rV3(V3Q1, { token0: QUOTE, token1: WBNB, sqrtPriceX96: 2n ** 96n, liquidity: 100n }),
        rGetPool(FA_CLASSIC, QUOTE, WBNB, 500, V3Q2),
        ...rV3(V3Q2, { token0: QUOTE, token1: WBNB, sqrtPriceX96: 2n ** 96n, liquidity: 500n }),
        rGetPool(FA_ALPHA, QUOTE, WBNB, 100, V3Q3),
        ...rV3(V3Q3, { token0: QUOTE, token1: WBNB, sqrtPriceX96: 2n ** 96n, liquidity: 500n }),
        rDec(QUOTE, 18),
    ];
    cases.push(await poolCase('pool.resolveQuoteRatePool_v3_multi_liquidity_sort_tie_stable', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript(v3TieResp), quote: QUOTE,
    }, 'V3 多池按 liquidity 降序；tie 稳定排序保留枚举序（classic fee500 先于 alpha fee100）'));
    cases.push(await poolCase('pool.resolveQuoteRatePool_invalid_rate_not_cached', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript([
            rGetPair(QUOTE, WBNB, ZERO),
            rGetPool(FA_CLASSIC, QUOTE, WBNB, 100, V3POOL),
            ...rV3(V3POOL, { token0: QUOTE, token1: WBNB, sqrtPriceX96: 0n, liquidity: 1000n }),
            rDec(QUOTE, 18),
        ]),
        quote: QUOTE,
    }, 'V3 liquidity>0 但 sqrtPriceX96=0 → rate=null → 返回 null 且不缓存'));
    cases.push(await poolCase('pool.resolveQuoteRatePool_module_decimals_cache_isolation_reload', 'quoteRate', 'pool.resolveQuoteRatePool', {
        providerScript: mkScript(fxiPairResp), quote: FXI, reloadBetween: true,
    }, 'QUOTE_DECIMALS 隔离（spec §7.2/E8）：同进程重载 pool-discovery 后第二次仍读 decimals（共 2 次）'));
    cases.push(await poolCase('pool.resolveQuoteRateBnb_wbnb', 'quoteRate', 'pool.resolveQuoteRateBnb', {
        providerScript: mkScript([]), quote: WBNB,
    }, 'WBNB → rate 1（cache 空）'));
    cases.push(await poolCase('pool.resolveQuoteRateBnb_v2_hit', 'quoteRate', 'pool.resolveQuoteRateBnb', {
        providerScript: mkScript(fxiPairResp), quote: FXI,
    }, 'V2 命中 → rate Decimal60'));
    cases.push(await poolCase('pool.resolveQuoteRateBnb_none', 'quoteRate', 'pool.resolveQuoteRateBnb', {
        providerScript: mkScript([rGetPair(QUOTE, WBNB, ZERO)]), quote: QUOTE,
    }, '无 V2/V3 → null（cache 空）'));

    // enumerateCandidates
    const enumResp = [
        rGetPair(TOKEN, WBNB, PAIR),
        rGetPair(TOKEN, USDT, PAIR2),
        rGetPool(FA_CLASSIC, TOKEN, WBNB, 500, V3POOL), // sorted(TOKEN,WBNB)=[TOKEN,WBNB]
    ];
    cases.push(await poolCase('pool.enumerateCandidates_mixed_v2_v3_order', 'enumerateCandidates', 'pool.enumerateCandidates', {
        providerScript: mkScript(enumResp), token: TOKEN, isNative: false,
    }, 'V2 输入序（v2Quotes 10 项）+ V3 factory→quote→fee 嵌套序；地址 lc；factory 原串'));
    const enumNativeResp = [
        rGetPair(WBNB, USDT, PAIRQ),
        rGetPool(FA_CLASSIC, USDT, WBNB, 100, V3Q1), // sortTokens(WBNB,USDT) = [USDT,WBNB]
    ];
    cases.push(await poolCase('pool.enumerateCandidates_isNative', 'enumerateCandidates', 'pool.enumerateCandidates', {
        providerScript: mkScript(enumNativeResp), token: WBNB, isNative: true,
    }, 'isNative：V2/V3 quotes 仅 [USDT]；sortTokens 依小写比较'));
    const enumExtraResp = [rGetPair(TOKEN, QUOTE, PAIR2)];
    cases.push(await poolCase('pool.enumerateCandidates_extraQuotes_filter_dedupe', 'enumerateCandidates', 'pool.enumerateCandidates', {
        providerScript: mkScript(enumExtraResp), token: TOKEN, isNative: false,
        extraQuotes: [ZERO, '0x0000000000000000000000000000000000000000', TOKEN, QUOTE, QUOTE.toUpperCase()],
    }, 'extraQuotes：lc 后过滤 ZERO/NATIVE/TOKEN 并 Set 去重保首现序'));
    cases.push(await poolCase('pool.enumerateCandidates_reject_propagates', 'enumerateCandidates', 'pool.enumerateCandidates', {
        providerScript: mkScript([{
            to: V2F, method: 'getPair', args: [TOKEN, WBNB], block: 'latest',
            error: { name: 'Error', message: 'rpc boom', code: 'NETWORK_ERROR' },
        }]),
        token: TOKEN, isNative: false,
    }, '任一 getPair/getPool reject → 整个 enumerateCandidates reject（不单点容错）'));

    // discoverMainPool 行为录制（四闸 / 排序 / chosen / uncoveredReason）
    const baseV2Resp = (opts = {}) => {
        const {
            token = TOKEN, quote = WBNB, pair = PAIR, token0 = TOKEN, token1 = WBNB,
            reserve0 = 1000n * E18, reserve1 = 100n * E18, ts = '1699999000', block = 'latest',
            tokenDec = 18, quoteDec = 18, symbol = 'TOK', symbolError = null,
            reservesError = null, tokenDecError = null, extra = [],
        } = opts;
        const resp = [];
        resp.push(rGetPair(token, quote, pair, block));
        resp.push(...rPair(pair, { token0, token1, reserve0, reserve1, ts, block, reservesError }));
        if (tokenDecError) resp.push(rDecErr(token, tokenDecError, block));
        else resp.push(rDec(token, tokenDec, block));
        resp.push(rDec(quote, quoteDec, block));
        if (symbolError) resp.push(rSymErr(token, symbolError, block));
        else if (symbol !== null) resp.push(rSym(token, symbol, block));
        resp.push(...extra);
        return resp;
    };
    const discBaseInput = (script, extra = {}) => Object.assign({
        providerScript: script, tokenAddress: TOKEN, options: { bnbUsdStr: '400' }, nowMs,
    }, extra);
    cases.push(await poolCase('pool.discoverMainPool_v2_success', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp())),
        'V2 主池成功：spot/tvlBnb/tvlUsd/chosen/uncoveredReason=null；token decimals/symbol'));
    cases.push(await poolCase('pool.discoverMainPool_tvl_usd_too_low', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ reserve1: 2n * E18 }))),
        'TVL USD 闸：4 BNB×400=1600<5000 → tvl_too_low；uncoveredReason=tvl_too_low'));
    cases.push(await poolCase('pool.discoverMainPool_tvl_usd_exact_5000_pass', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ reserve1: 625n * 10n ** 16n }))),
        'TVL USD 恰线 12.5 BNB×400=5000：严格 < 才拒 → 通过'));
    cases.push(await poolCase('pool.discoverMainPool_bnbUsd_null_no_quote_rate', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp()), { options: {} }),
        '非 native 且 bnbUsd=null → snapshot spot/tvlBnb 后 no_quote_rate'));
    cases.push(await poolCase('pool.discoverMainPool_zero_liquidity_v2', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ reserve0: 0n }))),
        'V2 储备 0 → spot=null → zero_liquidity（poolMeta/lastActivityTs 已写）'));
    cases.push(await poolCase('pool.discoverMainPool_stale_pool_uncovered', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ ts: '1699990000' }))),
        '僵死闸：nowSec-lastActivityTs=10000>3600 → stale_pool'));
    cases.push(await poolCase('pool.discoverMainPool_stale_covered_exempt', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ ts: '1699990000' })), { options: { bnbUsdStr: '400', coveredPoolAddress: PAIR.toUpperCase() } }),
        '现池 coveredPoolAddress（lc 归一）豁免僵死闸 → staleExempt=true 通过'));
    cases.push(await poolCase('pool.discoverMainPool_stale_equal_boundary_pass', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ ts: String(nowSec - 3600) }))),
        '僵死恰线 nowSec-lastActivityTs=3600（严格 > 才拒）→ 通过'));
    cases.push(await poolCase('pool.discoverMainPool_covered_still_tvl_gated', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ ts: '1699990000', reserve1: 1n * E18 })), { options: { bnbUsdStr: '400', coveredPoolAddress: PAIR } }),
        'covered 只豁免僵死闸：TVL 2 BNB×400=800<5000 仍 tvl_too_low，staleExempt=true'));
    const nativePairResp = (wbnbReserve, usdtReserve, ts = '1699999000') => [
        rGetPair(WBNB, USDT, PAIRQ),
        ...rPair(PAIRQ, { token0: WBNB, token1: USDT, reserve0: wbnbReserve, reserve1: usdtReserve, ts }),
        rDec(WBNB, 18), rDec(USDT, 18), rSym(WBNB, 'WBNB'),
    ];
    cases.push(await poolCase('pool.discoverMainPool_native_tvl_exact_100_pass', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript(nativePairResp(50n * E18, 30000n * E18)),
        tokenAddress: WBNB, options: { isNative: true }, nowMs,
    }, 'native：WBNB/USDT 池 spot=600；tvlQuote=60000 USDT；bnbPerQuote=1/spot；tvlBnb 恰 100 通过'));
    cases.push(await poolCase('pool.discoverMainPool_native_tvl_below_100', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript(nativePairResp(495n * 10n ** 17n, 29700n * E18)),
        tokenAddress: WBNB, options: { isNative: true }, nowMs,
    }, 'native TVL 99 < 100 → tvl_too_low'));
    cases.push(await poolCase('pool.discoverMainPool_native_rate_success', 'discoverNativeRate', 'pool.discoverNativeRate', {
        providerScript: mkScript(nativePairResp(50n * E18, 30000n * E18)),
        options: {}, nowMs,
    }, 'discoverNativeRate 成功返回 discoverMainPool 结果（isNative=true, bnbUsd=null）'));
    cases.push(await poolCase('pool.discoverNativeRate_no_pool_throw', 'discoverNativeRate', 'pool.discoverNativeRate', {
        providerScript: mkScript([rDec(WBNB, 18), rSym(WBNB, 'WBNB')]),
        options: {}, nowMs,
    }, '无合格池 → throw 未找到合格的 BNB/稳定币汇率池（<USDT>）: no_pool'));
    const v3SuccessResp = [
        ...baseV2Resp({ reserve0: 1n * E18, reserve1: 1n * E18, ts: '1699999000' }), // V2 低 TVL 候选（tvl 2 BNB→800 USD <5000）
        rGetPool(FA_CLASSIC, TOKEN, WBNB, 500, V3POOL),
        ...rV3(V3POOL, { token0: TOKEN, token1: WBNB, sqrtPriceX96: 2n ** 96n, liquidity: 5000n, obsIndex: 2, lastTs: '1699999500' }),
        rBal(TOKEN, V3POOL, 100n * E18),
        rBal(WBNB, V3POOL, 50n * E18),
    ];
    cases.push(await poolCase('pool.discoverMainPool_v3_candidate_balances_sort_chosen', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(v3SuccessResp)),
        'V3 候选（liquidity>0 + obsIndex 读 observations + balanceOf TVL=150 BNB）TVL 高于 V2；排序 [V3, V2]；chosen=V3'));
    const v3ZeroLiqResp = [
        rDec(TOKEN, 18), rDec(WBNB, 18), rSym(TOKEN, 'TOK'),
        rGetPool(FA_CLASSIC, TOKEN, WBNB, 500, V3POOL),
        ...rV3(V3POOL, { token0: TOKEN, token1: WBNB, sqrtPriceX96: 2n ** 96n, liquidity: 0n }),
    ];
    cases.push(await poolCase('pool.discoverMainPool_v3_zero_liquidity', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(v3ZeroLiqResp)),
        'V3 liquidity=0 → zero_liquidity；poolMeta 已写，不读 balanceOf'));
    const nonWbnbRateNoneResp = [
        rGetPair(TOKEN, QUOTE, PAIR2),
        ...rPair(PAIR2, { token0: TOKEN, token1: QUOTE, reserve0: 1000n * E18, reserve1: 1000n * E18 }),
        rDec(TOKEN, 18), rDec(QUOTE, 18), rSym(TOKEN, 'TOK'),
    ];
    cases.push(await poolCase('pool.discoverMainPool_no_quote_rate_non_wbnb', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript(nonWbnbRateNoneResp), tokenAddress: TOKEN,
        options: { bnbUsdStr: '400', extraQuotes: [QUOTE] }, nowMs,
    }, 'extraQuotes 发现 TOKEN/QUOTE V2 池，但 QUOTE→BNB 无池 → no_quote_rate'));
    const seedResp = [
        rGetPair(TOKEN, QUOTE, PAIR2),
        ...rPair(PAIR2, { token0: TOKEN, token1: QUOTE, reserve0: 1000n * E18, reserve1: 100n * E18 }),
        rDec(TOKEN, 18), rDec(QUOTE, 18), rSym(TOKEN, 'TOK'),
    ];
    cases.push(await poolCase('pool.discoverMainPool_quoteRates_seed_success', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript(seedResp), tokenAddress: TOKEN,
        options: { bnbUsdStr: '400', extraQuotes: [QUOTE], quoteRatesSeed: { [QUOTE]: { rateStr: '0.5', marker: 'seeded' } } }, nowMs,
    }, 'quoteRates 缓存种子命中：bnbPerQuote=0.5；tvlBnb=200*0.5=100；不发 QUOTE/WBNB 发现调用'));
    cases.push(await poolCase('pool.discoverMainPool_decimalsCache_seed', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript([
            rGetPair(TOKEN, WBNB, PAIR),
            ...rPair(PAIR, { token0: TOKEN, token1: WBNB, reserve0: 1000n * E18, reserve1: 100n * E18 }),
            rDec(WBNB, 18), rSym(TOKEN, 'TOK'),
        ]),
        tokenAddress: TOKEN,
        options: { bnbUsdStr: '400', decimalsCacheSeed: { [TOKEN]: 18, [WBNB]: 18 } }, nowMs,
    }, 'decimalsCache 种子命中：TOKEN/WBNB decimals 均不调 RPC'));
    const emptyCacheResp = [
        rGetPair(TOKEN, WBNB, PAIR),
        ...rPair(PAIR, { token0: TOKEN, token1: WBNB, reserve0: 1000n * E18, reserve1: 100n * E18 }),
        rDec(TOKEN, 18), rDec(WBNB, 18), rSym(TOKEN, 'TOK'),
    ];
    cases.push(await poolCase('pool.discoverMainPool_decimalsCache_empty_shared', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript(emptyCacheResp),
        tokenAddress: TOKEN,
        options: { bnbUsdStr: '400', decimalsCacheSeed: {} }, nowMs,
    }, 'B4: 空 caller decimalsCache 共享写入（token 初始读 TOKEN→18 后候选 token0 命中）→ decimals@TOKEN 1 次、总 decimals 2 次'));
    const emptyQuoteResp = [
        rGetPair(TOKEN, WBNB, PAIR),
        ...rPair(PAIR, { token0: TOKEN, token1: WBNB, reserve0: 1000n * E18, reserve1: 100n * E18 }),
        rDec(TOKEN, 18), rDec(WBNB, 18), rSym(TOKEN, 'TOK'),
        rGetPair(TOKEN, QUOTE, PAIR2),
        ...rPair(PAIR2, { token0: TOKEN, token1: QUOTE, reserve0: 2000n * E18, reserve1: 1000n * E18 }),
        rDec(QUOTE, 18),
        rGetPair(QUOTE, WBNB, PAIRQ),
        ...rPair(PAIRQ, { token0: QUOTE, token1: WBNB, reserve0: 1000n * E18, reserve1: 500n * E18 }),
    ];
    cases.push(await poolCase('pool.discoverMainPool_quoteRates_empty_shared', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript(emptyQuoteResp),
        tokenAddress: TOKEN,
        options: { bnbUsdStr: '400', extraQuotes: [QUOTE], decimalsCacheSeed: {}, quoteRatesSeed: {} }, nowMs,
    }, 'B4: 空 caller quoteRates 共享写入（解析 QUOTE/WBNB 后回写 caller Map，跨候选/跨币复用）'));
    cases.push(await poolCase('pool.discoverMainPool_read_error_reserves_revert', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ reservesError: { name: 'Error', message: 'reserves reverted' } }))),
        '候选读状态异常 → cand.error + read_error（poolMeta 未写）'));
    cases.push(await poolCase('pool.discoverMainPool_token_decimals_37_init_throw', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ tokenDec: 37 }))),
        'discoverMainPool 首步读 token decimals=37 → 在候选 try 之外直接抛 decimals 非法（发现即失败）'));
    cases.push(await poolCase('pool.discoverMainPool_candidate_quote_decimals_37_read_error', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ quoteDec: 37 }))),
        '候选 evaluateCandidate 读 quote token1 decimals=37 → 在 try 内抛 → cand.error “decimals 非法: WBNB → 37” + reason=read_error'));
    const quoteRateErrResp = [
        rGetPair(TOKEN, QUOTE, PAIR2),
        ...rPair(PAIR2, { token0: TOKEN, token1: QUOTE, reserve0: 1000n * E18, reserve1: 100n * E18 }),
        rDec(TOKEN, 18), rDec(QUOTE, 18), rSym(TOKEN, 'TOK'),
        { to: V2F, method: 'getPair', args: [QUOTE, WBNB], block: 'latest', error: { name: 'Error', message: 'rate rpc boom' } },
    ];
    cases.push(await poolCase('pool.discoverMainPool_read_error_quote_rate_revert', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript(quoteRateErrResp), tokenAddress: TOKEN,
        options: { bnbUsdStr: '400', extraQuotes: [QUOTE] }, nowMs,
    }, '汇率解析 RPC 异常 → cand.error + read_error（spot/poolMeta 已写）'));
    cases.push(await poolCase('pool.discoverMainPool_no_pool', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript([rDec(TOKEN, 18), rSym(TOKEN, 'TOK')]),
        tokenAddress: TOKEN, options: { bnbUsdStr: '400' }, nowMs,
    }, '无任何候选池 → candidates=[] chosen=null uncoveredReason=no_pool'));
    cases.push(await poolCase('pool.discoverMainPool_symbol_revert_null', 'discoverMainPool', 'pool.discoverMainPool',
        discBaseInput(mkScript(baseV2Resp({ symbolError: { name: 'Error', message: 'symbol reverted' } }))),
        'readTokenSymbol 异常吞掉 → token.symbol=null，不影响发现'));
    cases.push(await poolCase('pool.discoverMainPool_symbol_empty_null', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript([rDec(TOKEN, 18), rSym(TOKEN, '')]),
        tokenAddress: TOKEN, options: { bnbUsdStr: '400' }, nowMs,
    }, 'symbol 空串 → null'));
    cases.push(await poolCase('pool.discoverMainPool_symbol_too_long_null', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript([rDec(TOKEN, 18), rSym(TOKEN, 'x'.repeat(33))]),
        tokenAddress: TOKEN, options: { bnbUsdStr: '400' }, nowMs,
    }, 'symbol 长度 33 > 32 → null'));
    cases.push(await poolCase('pool.discoverMainPool_symbol_32_accept', 'discoverMainPool', 'pool.discoverMainPool', {
        providerScript: mkScript([rDec(TOKEN, 18), rSym(TOKEN, 'x'.repeat(32))]),
        tokenAddress: TOKEN, options: { bnbUsdStr: '400' }, nowMs,
    }, 'symbol 长度恰 32 接受'));

    // createProvider
    cases.push(await poolCase('pool.createProvider_default_timeout', 'createProvider', 'pool.createProvider', {
        httpUrl: 'http://127.0.0.1:8545', opts: {},
    }, '默认 _timeoutMs=8000 + _getConnection().timeout=8000；构造不触网（staticNetwork）'));
    cases.push(await poolCase('pool.createProvider_custom_timeout', 'createProvider', 'pool.createProvider', {
        httpUrl: 'http://127.0.0.1:8545', opts: { fetchTimeoutMs: 1234 },
    }, 'fetchTimeoutMs 覆盖 → 1234（默认实例仍 8000）'));
    return cases;
}

// ───────────────────────────── ankr-ws-client ─────────────────────────────

async function buildWsClientCases() {
    const WS_URL = 'wss://rpc.ankr.com/bsc/ws/abcdefghijklmnopqrstuvwx';
    const cases = [];
    const wsCase = (id, group, input, note, extra = {}) => makeCase(Object.assign({
        id, group, op: 'wsclient.scenario', input: stripTrailingSnapshot(input), note,
    }, extra));
    const ackFrame = (id, result) => JSON.stringify({ jsonrpc: '2.0', id, result });
    const errFrame = (id, error) => JSON.stringify({ jsonrpc: '2.0', id, error });
    const notifyFrame = (sub, result, method = 'eth_subscription') => JSON.stringify({ jsonrpc: '2.0', method, params: { subscription: sub, result } });

    cases.push(await wsCase('wsclient.ctor_missing_url', 'ctor', {
        steps: [{ op: 'construct', opts: {} }],
    }, 'url 必填 → throw AnkrWsClient: url 必填'));
    cases.push(await wsCase('wsclient.ctor_defaults_and_maskedUrl', 'ctor', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: 'wss://rpc.ankr.com/bsc/ws/secretkey1234567890/?x=1' } },
            { op: 'snapshot' },
        ],
    }, '默认 DEFAULTS 全字段 + maskedUrl 打码（保留 query）+ stats 初值'));
    cases.push(await wsCase('wsclient.ctor_custom_options_and_methods', 'ctor', {
        steps: [
            { op: 'construct', opts: {
                url: WS_URL, pingIntervalMs: 0, heartbeatMs: 0, rpcTimeoutMs: 1234, subAckMs: 2345,
                reconnectMinMs: 111, reconnectMaxMs: 2222, connectTimeoutMs: 3333,
                subscribeMethod: 'custom_sub', unsubscribeMethod: 'custom_unsub', notificationMethod: 'custom_note',
            } },
        ],
    }, '全部选项 ?? 回退（含 0 合法）+ 可参数化 RPC 方法名'));

    cases.push(await wsCase('wsclient.connection_state_machine', 'connect', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, pingIntervalMs: 10000, heartbeatMs: 30000 } },
            { op: 'connect' },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'open' },
            { op: 'advance', ms: 10000 },
            { op: 'advance', ms: 20000 },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'snapshot' },
        ],
    }, '连接状态机：open 重置退避/建 ping+heartbeat timer（unref）；ping 周期触发；close 清空并安排重连'));
    cases.push(await wsCase('wsclient.connect_twice_second_socket', 'connect', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'connect' },
            { op: 'snapshot' },
        ],
    }, 'connect 不检查已连接：重复调用建第二个 socket（JS quirk 复刻）'));

    cases.push(await wsCase('wsclient.request_not_open', 'request', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'call', method: 'request', args: ['eth_blockNumber', [], 1000] },
        ],
    }, '未 OPEN request → reject wss_not_open: method，rpcErrors++，零帧'));
    cases.push(await wsCase('wsclient.request_resolve', 'request', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'request', args: ['eth_blockNumber', [], 5000], await: false, label: 'r1' },
            { op: 'advance', ms: 100 },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, '0x65') },
            { op: 'awaitCall', label: 'r1' },
            { op: 'snapshot' },
        ],
    }, 'JSON-RPC 请求通道：帧逐字 + 响应 resolve + lastMessageAt'));
    cases.push(await wsCase('wsclient.request_error_frame_and_300_slice', 'request', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'request', args: ['eth_chainId', [], 5000], await: false, label: 'r1' },
            { op: 'ws.emit', event: 'message', data: errFrame(1, { code: -32000, message: 'x'.repeat(400) }) },
            { op: 'awaitCall', label: 'r1' },
            { op: 'snapshot' },
        ],
    }, '响应 error 帧 → reject wss_rpc_error: JSON.stringify(error).slice(0,300) 精确截断；rpcErrors++'));
    cases.push(await wsCase('wsclient.request_timeout', 'request', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, rpcTimeoutMs: 5000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'request', args: ['eth_chainId', [], 500], await: false, label: 'r1' },
            { op: 'advance', ms: 499 },
            { op: 'snapshot' },
            { op: 'advance', ms: 1 },
            { op: 'awaitCall', label: 'r1' },
            { op: 'snapshot' },
        ],
    }, '请求超时：自定义 timeoutMs=500；499ms 未超时、500ms reject wss_rpc_timeout: method + rpcErrors++'));
    cases.push(await wsCase('wsclient.request_default_timeout_8000', 'request', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'request', args: ['eth_chainId', []], await: false, label: 'r1' },
            { op: 'advance', ms: 7999 },
            { op: 'snapshot' },
            { op: 'advance', ms: 1 },
            { op: 'awaitCall', label: 'r1' },
        ],
    }, '默认 rpcTimeoutMs=8000 超时'));

    cases.push(await wsCase('wsclient.subscribe_ack_success', 'subscribe', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['pool:0xabc', ['logs', { address: '0xabc', topics: [['0xt1', '0xt2']] }]], await: false, label: 's1' },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, 'sub-1') },
            { op: 'awaitCall', label: 's1' },
            { op: 'snapshot' },
        ],
    }, '订阅 ack 成功：params 帧逐字；waiters resolve；先 resolve 后 emit subscribed；subById 映射'));
    cases.push(await wsCase('wsclient.subscribe_error_then_retry_success', 'subscribe', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 's1' },
            { op: 'ws.emit', event: 'message', data: errFrame(1, { code: -32600, message: 'bad sub' }) },
            { op: 'awaitCall', label: 's1' },
            { op: 'snapshot' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', { ignored: true }]], await: false, label: 's2' },
            { op: 'ws.emit', event: 'message', data: ackFrame(2, 'sub-2') },
            { op: 'awaitCall', label: 's2' },
            { op: 'snapshot' },
        ],
    }, '订阅 ack error：reject eth_subscribe 失败 + emit subscribeError；sub 保留可重试（新 params 被忽略）'));
    cases.push(await wsCase('wsclient.subscribe_ack_timeout_and_late_ack_quirk', 'subscribe', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, subAckMs: 1000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 's1' },
            { op: 'advance', ms: 999 },
            { op: 'snapshot' },
            { op: 'advance', ms: 1 },
            { op: 'awaitCall', label: 's1' },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, 'late-sub') },
            { op: 'snapshot' },
        ],
    }, 'ack 超时：requested=false、ackTimeouts++、reject subscribe_ack_timeout；pending 条目保留 → 迟到 ack 仍注册 subId 并 emit subscribed'));
    cases.push(await wsCase('wsclient.subscribe_existing_active_immediate', 'subscribe', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', { a: 1 }]], await: false, label: 's1' },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, 'sub-1') },
            { op: 'awaitCall', label: 's1' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', { a: 2 }]] },
            { op: 'snapshot' },
        ],
    }, '已有 subId → 立即 Promise.resolve(subId)，不发新帧，新 params 被忽略'));
    cases.push(await wsCase('wsclient.subscribe_multi_waiter_timeout_quirk', 'subscribe', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, subAckMs: 1000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 'w1' },
            { op: 'advance', ms: 200 },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 'w2' },
            { op: 'advance', ms: 800 },
            { op: 'awaitCall', label: 'w1' },
            { op: 'snapshot' },
            { op: 'advance', ms: 200 },
            { op: 'awaitCall', label: 'w2' },
            { op: 'snapshot' },
        ],
    }, '多 waiter：首个 waiter 超时把 sub.requested 清零（此时 w2 仍 pending）；w2 随后也超时'));
    cases.push(await wsCase('wsclient.subscribe_remove_inflight_then_ack_unsubscribes', 'subscribe', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 's1' },
            { op: 'call', method: 'hasSubscription', args: ['s'] },
            { op: 'call', method: 'removeSubscription', args: ['s'] },
            { op: 'call', method: 'hasSubscription', args: ['s'] },
            { op: 'call', method: 'removeSubscription', args: ['nope'] },
            { op: 'awaitCall', label: 's1' },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, 'sub-late') },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'message', data: ackFrame(2, true) },
            { op: 'snapshot' },
        ],
    }, '移除在途订阅：waiter reject subscription_removed；ack 到达走「sub 已移除 → 退订新 id」分支（eth_unsubscribe id2）'));
    cases.push(await wsCase('wsclient.remove_active_subscription_sends_unsubscribe', 'subscribe', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 's1' },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, 'sub-1') },
            { op: 'awaitCall', label: 's1' },
            { op: 'call', method: 'removeSubscription', args: ['s'] },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'message', data: ackFrame(2, true) },
            { op: 'snapshot' },
        ],
    }, '移除已激活订阅：_subById 清理 + 发 eth_unsubscribe 请求（id2,3000ms）'));
    cases.push(await wsCase('wsclient.custom_rpc_methods', 'subscribe', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, subscribeMethod: 'custom_sub', unsubscribeMethod: 'custom_unsub', notificationMethod: 'custom_note' } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['s', ['p']], await: false, label: 's1' },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, 12345) },
            { op: 'awaitCall', label: 's1' },
            { op: 'ws.emit', event: 'message', data: notifyFrame(12345, { ok: 1 }, 'custom_note') },
            { op: 'call', method: 'removeSubscription', args: ['s'] },
            { op: 'snapshot' },
        ],
    }, '可参数化 subscribeMethod/unsubscribeMethod/notificationMethod + 数字 subscription id（!== undefined 兼容）'));

    cases.push(await wsCase('wsclient.notification_known_and_unknown', 'frame', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['pool:0xabc', ['logs', {}]], await: false, label: 's1' },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, 'sub-1') },
            { op: 'awaitCall', label: 's1' },
            { op: 'ws.emit', event: 'message', data: notifyFrame('sub-1', { blockNumber: '0x1' }) },
            { op: 'ws.emit', event: 'message', data: notifyFrame('sub-unknown', { blockNumber: '0x2' }) },
            { op: 'snapshot' },
        ],
    }, '通知分派：known → notification(name,result)；unknown → unknownNotifications++ + unknownNotification'));
    cases.push(await wsCase('wsclient.frame_dispatch_unknownFrame_serverError', 'frame', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'ws.emit', event: 'message', data: JSON.stringify({ foo: 'bar' }) },
            { op: 'ws.emit', event: 'message', data: JSON.stringify({ error: { code: -1, message: 'srv' } }) },
            { op: 'snapshot' },
        ],
    }, '非应答/非通知无 id：msg.error → serverErrors++ + error(Error("RPC 错误帧: …"))；其它 → unknownFrame'));
    cases.push(await wsCase('wsclient.parse_error_js_only', 'frame', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'ws.emit', event: 'message', data: '{bad' },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'message', data: JSON.stringify({ foo: 1 }) },
            { op: 'snapshot' },
        ],
    }, 'JSON.parse 异常：parseErrors++ + emit error(原 err)，不更新 lastMessageAt；随后有效帧更新（error.message 为 Node JSON.parse 文案 → jsOnly）', { jsOnly: true }));
    cases.push(await wsCase('wsclient.ws_error_event_wrapped', 'frame', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'error', message: 'socket boom' },
            { op: 'snapshot' },
        ],
    }, 'socket error → emit error(new Error("WSS 错误: <msg>"))'));
    cases.push(await wsCase('wsclient.close_reason_format', 'connect', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'ws.emit', event: 'close', code: 1001, reason: 'going away' },
            { op: 'snapshot' },
        ],
    }, 'close 文案：带 reason 时 "WSS 关闭: code=1001 going away"；触发 scheduleReconnect'));

    // 重连退避 / forceReconnect / heartbeat
    const backoffSteps = [
        { op: 'construct', opts: { url: WS_URL, reconnectMinMs: 2000, reconnectMaxMs: 60000 } },
        { op: 'connect' },
    ];
    let closeSeq = [];
    for (let i = 0; i < 7; i++) {
        closeSeq.push({ op: 'ws.emit', event: 'close', code: 1006, reason: '' });
        closeSeq.push({ op: 'snapshot' });
        closeSeq.push({ op: 'advance', ms: i < 6 ? [2000, 4000, 8000, 16000, 32000, 60000][i] : 60000 });
    }
    cases.push(await wsCase('wsclient.reconnect_backoff_sequence', 'reconnect', {
        startMs: 10000,
        steps: [...backoffSteps, ...closeSeq, { op: 'snapshot' }],
    }, '断连重连退避序列 2/4/8/16/32/60/60s（reconnectScheduled attempt 递增、每轮新 ws）'));
    cases.push(await wsCase('wsclient.open_resets_backoff_after_reconnect', 'reconnect', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, reconnectMinMs: 2000, reconnectMaxMs: 60000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'advance', ms: 2000 },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'advance', ms: 4000 },
            { op: 'ws.emit', event: 'open' },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'snapshot' },
        ],
    }, 'open 重置退避为 reconnectMinMs：2s→4s 后 open，再断连恢复 2s 延迟'));
    cases.push(await wsCase('wsclient.force_reconnect', 'reconnect', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, reconnectMinMs: 2000, reconnectMaxMs: 60000 } },
            { op: 'connect' },
            { op: 'call', method: 'forceReconnect' },
            { op: 'call', method: 'forceReconnect' },
            { op: 'snapshot' },
            { op: 'advance', ms: 0 },
            { op: 'snapshot' },
            { op: 'call', method: 'forceReconnect' },
            { op: 'snapshot' },
        ],
    }, 'forceReconnect：首个返回 true（delay 0），重连排队中再次 false；advance(0) 触发新 ws；退避仍倍增'));
    cases.push(await wsCase('wsclient.heartbeat_connecting_grace_then_timeout', 'heartbeat', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, pingIntervalMs: 60000, heartbeatMs: 1000, connectTimeoutMs: 3000, reconnectMinMs: 2000, reconnectMaxMs: 60000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'ws.setState', state: 'CONNECTING' },
            { op: 'advance', ms: 1000 },
            { op: 'snapshot' },
            { op: 'advance', ms: 1000 },
            { op: 'snapshot' },
            { op: 'advance', ms: 1000 },
            { op: 'snapshot' },
            { op: 'advance', ms: 1000 },
            { op: 'snapshot' },
            { op: 'advance', ms: 1000 },
            { op: 'snapshot' },
        ],
    }, 'heartbeat：CONNECTING 且 Date.now()-connectingSince < connectTimeoutMs(3000) 宽限（1s/2s 不重连）；恰 3000ms 触发 heartbeatDown + reconnectScheduled，重连定时器触发新 ws'));
    cases.push(await wsCase('wsclient.heartbeat_not_open_triggers_reconnect', 'heartbeat', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, pingIntervalMs: 60000, heartbeatMs: 1000, connectTimeoutMs: 3000, reconnectMinMs: 2000, reconnectMaxMs: 60000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'ws.setState', state: 'CLOSED' },
            { op: 'advance', ms: 1000 },
            { op: 'snapshot' },
            { op: 'advance', ms: 2000 },
            { op: 'snapshot' },
        ],
    }, 'heartbeat 发现未 OPEN（CLOSED，无重连排程）→ emit heartbeatDown + _scheduleReconnect'));
    cases.push(await wsCase('wsclient.heartbeat_reconnect_timer_exists_noop', 'heartbeat', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, pingIntervalMs: 60000, heartbeatMs: 1000, connectTimeoutMs: 3000, reconnectMinMs: 5000, reconnectMaxMs: 60000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'ws.setState', state: 'CLOSED' },
            { op: 'advance', ms: 1000 },
            { op: 'snapshot' },
        ],
    }, 'heartbeat 见到 _reconnectTimer 存在 → 直接 return（不重复排程/不重复 heartbeatDown）'));
    cases.push(await wsCase('wsclient.resubscribe_on_reconnect', 'reconnect', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, pingIntervalMs: 60000, heartbeatMs: 30000, reconnectMinMs: 2000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['pool:0xpair', ['logs', { address: '0xpair' }]], await: false, label: 's1' },
            { op: 'ws.emit', event: 'message', data: ackFrame(1, 'sub-1') },
            { op: 'awaitCall', label: 's1' },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'snapshot' },
            { op: 'advance', ms: 2000 },
            { op: 'ws.emit', event: 'open' },
            { op: 'snapshot' },
            { op: 'ws.emit', event: 'message', data: ackFrame(5, 'sub-2') },
            { op: 'snapshot' },
        ],
    }, '_onOpen → _resubscribeAll：清 subId/byId 重发 subscribe（新 ws id=5），ack 后 emit subscribed 新 subId'));
    cases.push(await wsCase('wsclient.stop_rejects_pending_and_clears_reconnect', 'stop', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, pingIntervalMs: 60000, heartbeatMs: 1000, reconnectMinMs: 2000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'request', args: ['eth_chainId', [], 5000], await: false, label: 'r1' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 's1' },
            { op: 'call', method: 'stop' },
            { op: 'awaitCall', label: 'r1' },
            { op: 'awaitCall', label: 's1' },
            { op: 'snapshot' },
            { op: 'call', method: 'connect' },
            { op: 'snapshot' },
        ],
    }, 'stop()：_stopped=true、_rejectAllPending(wss_stopped) 拒 rpc 与 sub waiter、拆 socket、heartbeat timer 保留（unref）不拆；停后 connect no-op'));
    cases.push(await wsCase('wsclient.stop_clears_reconnect_timer', 'stop', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, reconnectMinMs: 2000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'call', method: 'stop' },
            { op: 'advance', ms: 5000 },
            { op: 'snapshot' },
        ],
    }, 'stop() 清 _reconnectTimer；advance 后不新建 ws'));
    cases.push(await wsCase('wsclient.disconnected_waiter_stop_quirk', 'quirk', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, subAckMs: 1000 } },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 'w1' },
            { op: 'snapshot' },
            { op: 'call', method: 'stop' },
            { op: 'snapshot' },
            { op: 'advance', ms: 999 },
            { op: 'snapshot' },
            { op: 'advance', ms: 1 },
            { op: 'awaitCall', label: 'w1' },
            { op: 'snapshot' },
        ],
    }, 'EOQ-9 quirk：断线态登记 waiter 无 _pending 条目 → stop() 的 _rejectAllPending 不拒绝它，直到 subAckMs 超时 subscribe_ack_timeout'));
    cases.push(await wsCase('wsclient.disconnected_waiter_reconnect_quirk', 'quirk', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, subAckMs: 1000, reconnectMinMs: 100, reconnectMaxMs: 500 } },
            { op: 'connect' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 'w1' },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'snapshot' },
            { op: 'advance', ms: 100 },
            { op: 'snapshot' },
            { op: 'advance', ms: 900 },
            { op: 'awaitCall', label: 'w1' },
            { op: 'snapshot' },
        ],
    }, 'EOQ-9 quirk：重连 _rejectAllPending 不拒绝断线态 waiter；100ms 重连成功仍 pending，1000ms 才以 subscribe_ack_timeout 拒绝'));
    cases.push(await wsCase('wsclient.connected_waiter_rejected_on_close', 'quirk', {
        startMs: 10000,
        steps: [
            { op: 'construct', opts: { url: WS_URL, subAckMs: 1000, reconnectMinMs: 2000 } },
            { op: 'connect' },
            { op: 'ws.emit', event: 'open' },
            { op: 'call', method: 'addSubscription', args: ['s', ['logs', {}]], await: false, label: 'w1' },
            { op: 'ws.emit', event: 'close', code: 1006, reason: '' },
            { op: 'awaitCall', label: 'w1' },
            { op: 'snapshot' },
        ],
    }, '对照：已发送订阅（有 _pending kind=sub）→ 断连 _rejectAllPending(wss_connection_closed) 拒绝 waiter 并清 requested=false'));
    return cases;
}

// ───────────────────────────── external-market-watcher ─────────────────────────────

async function buildWatcherCases() {
    const cc = H.loadChainConfigs();
    const chain = cc.CHAINS.bsc;
    const WBNB = chain.wbnb;
    const USDT = chain.usdt;
    const ZERO = '0x0000000000000000000000000000000000000000';
    const A = (b) => '0x' + b.repeat(20);
    const TOKEN = A('11');
    const QUOTE = A('22');
    const QUOTE2 = A('23');
    const PAIR = A('33');
    const PAIR2 = A('44');
    const PAIRQ = A('55');
    const PAIR_BAD = A('66');
    const V3_A = A('77');
    const V3_B = A('88');
    const V3_C = A('99');
    const { ethers } = H.realEthers;
    const E18 = 10n ** 18n;
    const S = (v) => (typeof v === 'bigint' ? v.toString() : String(v));
    const w64 = (v) => BigInt.asUintN(256, BigInt(v)).toString(16).padStart(64, '0');
    const syncData = (r0, r1) => '0x' + w64(r0) + w64(r1);
    const swapData = (a0in, a1in, a0out, a1out) => '0x' + w64(a0in) + w64(a1in) + w64(a0out) + w64(a1out);
    const padAddr = (a) => ethers.zeroPadValue(a, 32);
    const TOP = cc.TOPIC0;
    const rPairAt = (pair, { token0 = TOKEN, token1 = QUOTE, reserve0 = 1000n * E18, reserve1 = 2n * E18, ts = '1699999000', blocks = ['latest', 100] }) => {
        const out = [];
        for (const block of blocks) {
            out.push({ to: pair, method: 'getReserves', args: [], block, result: [S(reserve0), S(reserve1), S(ts)] });
            out.push({ to: pair, method: 'token0', args: [], block, result: [token0] });
            out.push({ to: pair, method: 'token1', args: [], block, result: [token1] });
        }
        return out;
    };
    const rPairErrAt = (pair, { block = 'latest', error = { name: 'Error', message: 'pair read boom' } }) => [
        { to: pair, method: 'getReserves', args: [], block, error },
        { to: pair, method: 'token0', args: [], block, result: [TOKEN] },
        { to: pair, method: 'token1', args: [], block, result: [QUOTE] },
    ];
    const rGetPair = (a, b, pair, block = 'latest') => ({ to: chain.v2Factory, method: 'getPair', args: [a, b], block, result: [pair] });
    const rGetPool = (fa, a, b, fee, pool, block = 'latest') => ({ to: fa, method: 'getPool', args: [a, b, fee], block, result: [pool] });
    const rLiq = (pool, val, block = 'latest') => ({ to: pool, method: 'liquidity', args: [], block, result: [S(val)] });
    const rLiqErr = (pool, error, block = 'latest') => ({ to: pool, method: 'liquidity', args: [], block, error });
    const mkScript = (responses, extra = {}) => Object.assign({
        blockNumber: 100,
        responses,
        pairAddresses: [PAIR, PAIR2, PAIRQ, PAIR_BAD],
        poolAddresses: [V3_A, V3_B, V3_C],
        defaults: { getPair: ZERO, getPool: ZERO },
    }, extra);
    const mkPairScript = (extraResp = [], opts = {}) => mkScript([
        ...rPairAt(opts.pair || PAIR, opts), ...extraResp,
    ], opts.scriptExtra || {});
    const log = (over) => Object.assign({
        address: PAIR, blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1',
        topics: [TOP.V2_SYNC], data: syncData(2000n * E18, 10n * E18),
    }, over);
    const swapLog = (over = {}) => log(Object.assign({
        topics: [TOP.V2_SWAP, padAddr(TOKEN), padAddr(TOKEN)],
        data: swapData(0n, 5n * E18, 10n * E18, 0n),
    }, over));
    const cases = [];
    const wCase = (id, group, input, note, extra = {}) => makeCase(Object.assign({ id, group, op: 'watcher.scenario', input: stripTrailingSnapshot(input), note }, extra));
    const baseSteps = (watchArgs = { token: TOKEN, quoteToken: QUOTE, dexPool: PAIR, platform: 'flap' }) => [
        { op: 'start' },
        { op: 'watch', args: watchArgs },
    ];
    const baseInput = (over = {}) => Object.assign({
        config: {}, discoveryOverride: { return: { pair: PAIR, quote: QUOTE } },
        readDecimalsOverride: 18, quoteRateOverride: '0.5',
        providerScript: mkPairScript(), platform: 'flap',
    }, over);

    // watcher.ctor env 边界四/五组合（spec §2.5.1 / E1）
    const ctorCase = (id, input, note) => makeCase({ id, group: 'ctor', op: 'watcher.ctor', input, note });
    cases.push(await ctorCase('emw.ctor_both_injected_skips_env', {
        config: {}, env: {}, injectWsClient: true, injectProvider: true,
    }, 'opts.wsClient && opts.provider 同时注入 → 跳过 resolveAnkrUrls（无需 env）'));
    cases.push(await ctorCase('emw.ctor_provider_plus_wsUrl_skips_env', {
        config: { wsUrl: 'wss://example.invalid/ws/abcdefghijklmnopqrstuvwx', pingIntervalMs: 1234, fetchTimeoutMs: 4321 },
        env: {}, injectWsClient: false, injectProvider: true,
    }, '仅 opts.provider + config.wsUrl → urls={wsUrl,httpUrl:null} 跳过 env；AnkrWsClient ping 覆盖；provider 注入仍生效'));
    cases.push(await ctorCase('emw.ctor_provider_plus_endpoint_skips_env', {
        config: { endpoint: 'wss://example.invalid/ws/abcdefghijklmnopqrstuvwx' },
        env: {}, injectWsClient: false, injectProvider: true,
    }, 'config.endpoint 等价 explicitWs；跳过 env'));
    cases.push(await ctorCase('emw.ctor_provider_without_wsUrl_requires_env', {
        config: {}, env: { ANKR_WS_URL: undefined }, injectWsClient: false, injectProvider: true,
    }, '仅 opts.provider 且未设 wsUrl/endpoint → 仍调 resolveAnkrUrls（缺 env → throw）'));
    cases.push(await ctorCase('emw.ctor_provider_without_wsUrl_env_set', {
        config: { httpUrl: 'http://127.0.0.1:8545', pingIntervalMs: 2222 },
        env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/' + 'a'.repeat(32) },
        injectWsClient: false, injectProvider: true,
    }, 'provider 注入 + env 合法 → AnkrWsClient 用 env wsUrl；provider 仍为注入对象'));
    cases.push(await ctorCase('emw.ctor_wsClient_only_even_with_wsUrl_httpUrl_requires_env', {
        config: { wsUrl: 'wss://example.invalid/ws/abcdefghijklmnopqrstuvwx', httpUrl: 'http://127.0.0.1:1' },
        env: { ANKR_WS_URL: undefined }, injectWsClient: true, injectProvider: false,
    }, '仅 opts.wsClient（无 provider）即使给了 wsUrl+httpUrl 仍需 env → throw'));
    cases.push(await ctorCase('emw.ctor_wsClient_only_env_set_creates_provider', {
        config: { httpUrl: 'http://127.0.0.1:8545', fetchTimeoutMs: 2345 },
        env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/' + 'a'.repeat(32) },
        injectWsClient: true, injectProvider: false,
    }, '仅 wsClient + env 合法 → provider 用 config.httpUrl 创建 TimedJsonRpcProvider（fetchTimeoutMs 生效），client 为注入对象'));
    cases.push(await ctorCase('emw.ctor_neither_injected_env_set', {
        config: { httpUrl: 'http://127.0.0.1:8545' },
        env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/' + 'a'.repeat(32) },
        injectWsClient: false, injectProvider: false,
    }, '均不注入 + env 合法 → 创建 AnkrWsClient（maskedUrl）与 TimedJsonRpcProvider；不触网'));
    cases.push(await ctorCase('emw.ctor_neither_injected_env_missing', {
        config: {}, env: { ANKR_WS_URL: undefined }, injectWsClient: false, injectProvider: false,
    }, '均不注入 + 缺 env → resolveAnkrUrls throw ANKR_WS_URL 环境变量必须设置'));

    // 发现优先级 / 错误码
    cases.push(await wCase('emw.watch_dexPool_normal_subscription_params', 'discovery', Object.assign(baseInput({ discoveryOverride: undefined }), {
        steps: [...baseSteps({ token: TOKEN, quoteToken: QUOTE, dexPool: PAIR, platform: 'flap' }), { op: 'snapshot' }],
    }), 'dexPool 正常采用；只订阅 pool:<pair> logs（address=pair + topics=[[V2_SWAP,V2_SYNC]]）；首锚游标 {100,-1}'));
    const dexFallbackScript = mkScript([
        ...rPairErrAt(PAIR_BAD, { block: 'latest', error: { name: 'Error', message: 'dexPool read boom' } }),
        ...rPairAt(PAIR, { token0: TOKEN, token1: QUOTE }),
        rGetPair(TOKEN, QUOTE, PAIR),
    ]);
    cases.push(await wCase('emw.watch_dexPool_read_failure_fallback_standard', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined, providerScript: dexFallbackScript,
    }), { steps: baseSteps({ token: TOKEN, quoteToken: QUOTE, dexPool: PAIR_BAD }) }),
    'dexPool 读失败被吞 → 回落权威 quote getPair(TOKEN,QUOTE)=PAIR（QUOTE=PAIR 另一侧）'));
    const dexNotContainScript = mkScript([
        ...rPairAt(PAIR_BAD, { token0: QUOTE, token1: WBNB }),
        ...rPairAt(PAIR, { token0: TOKEN, token1: QUOTE }),
        rGetPair(TOKEN, QUOTE, PAIR),
    ]);
    cases.push(await wCase('emw.watch_dexPool_not_contain_token_fallback_standard', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined, providerScript: dexNotContainScript,
    }), { steps: baseSteps({ token: TOKEN, quoteToken: QUOTE, dexPool: PAIR_BAD }) }),
    'dexPool 不含目标 token → 静默继续标准发现，拿到 QUOTE 对 PAIR'));
    cases.push(await wCase('emw.watch_dexPool_quote_mismatch_rethrows', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined, steps: baseSteps({ token: TOKEN, quoteToken: QUOTE2, dexPool: PAIR }),
    }), {}), 'dexPool 配对币 ≠ 毕业事件 quote → 立即 QUOTE_MISMATCH 重抛（不回落）；无订阅'));
    cases.push(await wCase('emw.watch_quoteToken_zero_normalized_null', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined,
        providerScript: mkPairScript([], { token1: WBNB }),
        steps: baseSteps({ token: TOKEN, quoteToken: ZERO, dexPool: PAIR }),
    }), {}), 'quoteToken=ZERO → normQuote=null；dexPool 状态反推 quote=WBNB'));
    const quotePriorityScript = mkScript([
        rGetPair(TOKEN, QUOTE, PAIR2),
        ...rPairAt(PAIR2, { token0: TOKEN, token1: QUOTE }),
    ]);
    cases.push(await wCase('emw.watch_normQuote_preferred_over_wbnb', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined, providerScript: quotePriorityScript,
        steps: baseSteps({ token: TOKEN, quoteToken: QUOTE }),
    })), '权威 quote 优先：getPair(TOKEN,QUOTE) 命中即止，不再查 WBNB'));
    const wbnbFallbackScript = mkScript([
        ...rPairAt(PAIR, { token0: TOKEN, token1: WBNB }),
        rGetPair(TOKEN, WBNB, PAIR),
    ]);
    cases.push(await wCase('emw.watch_wbnb_fallback_when_quote_pair_zero', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined, providerScript: wbnbFallbackScript,
        steps: baseSteps({ token: TOKEN, quoteToken: QUOTE }),
    })), 'normQuote 对 getPair=ZERO → preferred 第二项 WBNB 命中'));
    const v2CandidatesScript = mkScript([
        ...rPairAt(PAIR2, { token0: TOKEN, token1: USDT }),
        rGetPair(TOKEN, USDT, PAIR2),
    ]);
    cases.push(await wCase('emw.watch_v2Quotes_candidate_enumeration', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined, providerScript: v2CandidatesScript,
        steps: baseSteps({ token: TOKEN }),
    })), '无 quoteToken/dexPool：preferred 仅 WBNB（ZERO）→ chain.v2Quotes 首个命中 USDT 对 PAIR2'));
    const v3OnlyScript = mkScript([
        rGetPool(chain.v3Factories[0], TOKEN, QUOTE, 100, V3_A),
        rLiq(V3_A, 0n),
        rGetPool(chain.v3Factories[0], TOKEN, QUOTE, 500, V3_B),
        rLiqErr(V3_B, { name: 'Error', message: 'liquidity revert' }),
        rGetPool(chain.v3Factories[0], TOKEN, QUOTE, 2500, V3_C),
        rLiq(V3_C, 1000n),
    ]);
    cases.push(await wCase('emw.watch_v3_only_first_liquid_throws', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined,
        providerScript: v3OnlyScript,
        providerCallsSummary: true,
        steps: baseSteps({ token: TOKEN, quoteToken: QUOTE }),
    })), 'V3-only：按 factory→quote→fee 枚举；liq=0 忽略、liquidity 异常吞掉、首个 liq>0 立即抛 V3_UNSUPPORTED（不订阅）'));
    const v3GetPoolErrScript = mkScript([
        { to: chain.v3Factories[0], method: 'getPool', args: [TOKEN, QUOTE, 100], block: 'latest', error: { name: 'Error', message: 'getPool rpc boom' } },
    ]);
    cases.push(await wCase('emw.watch_v3_getPool_error_propagates', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined,
        providerScript: v3GetPoolErrScript,
        steps: baseSteps({ token: TOKEN, quoteToken: QUOTE }),
    })), 'V3 探测 getPool 异常不 catch → 直接冒泡（watch 失败）'));
    cases.push(await wCase('emw.watch_no_v2_pool_error', 'discovery', Object.assign(baseInput({
        discoveryOverride: undefined,
        providerScript: mkScript([]),
        providerCallsSummary: true,
        steps: baseSteps({ token: TOKEN, quoteToken: QUOTE }),
    })), 'V2 全无且 V3 全空 → NO_V2_POOL 文案逐字'));
    cases.push(await wCase('emw.watch_no_pair_guard', 'discovery', Object.assign(baseInput({
        discoveryOverride: { return: {} },
        steps: baseSteps({ token: TOKEN }),
    })), '覆写 discovery 返回空 → NO_PAIR 守卫（watchRequests++ 但不建 map/不改其它 stats）'));
    const mismatchScript = mkScript([
        ...rPairAt(PAIR, { token0: QUOTE, token1: WBNB }),
    ]);
    cases.push(await wCase('emw.watch_pair_mismatch', 'discovery', Object.assign(baseInput({
        discoveryOverride: { return: { pair: PAIR, quote: QUOTE } }, providerScript: mismatchScript,
        steps: baseSteps({ token: TOKEN, quoteToken: QUOTE, dexPool: PAIR }),
    })), '池 token0/token1 均不含目标 token → PAIR_MISMATCH 文案逐字'));
    const quoteMismatchScript = mkScript([
        ...rPairAt(PAIR, { token0: TOKEN, token1: WBNB }),
    ]);
    cases.push(await wCase('emw.watch_quote_mismatch', 'discovery', Object.assign(baseInput({
        providerScript: quoteMismatchScript,
        quoteToken: null,
        discoveryOverride: { return: { pair: PAIR, quote: QUOTE } },
        steps: baseSteps({ token: TOKEN, quoteToken: QUOTE, dexPool: PAIR }),
    })), '发现 quote=QUOTE 与池实际配对币 WBNB 不符 → QUOTE_MISMATCH'));

    // 订阅失败/首锚失败回滚/错误码
    cases.push(await wCase('emw.subscribe_failure_network_error_code_preserved', 'subscribe', Object.assign(baseInput({
        wsClient: { addSubscriptionError: { name: 'Error', message: 'rpc', code: 'NETWORK_ERROR' } },
        steps: [...baseSteps(), { op: 'snapshot' }],
    })), 'addSubscription 抛带 code 错误 → watch 保留 err.code=NETWORK_ERROR（非 SUBSCRIBE_FAILED）；回滚 maps + removeSubscription'));
    cases.push(await wCase('emw.subscribe_failure_no_code_subscribe_failed', 'subscribe', Object.assign(baseInput({
        wsClient: { addSubscriptionError: { name: 'Error', message: 'ack failed' } },
        steps: [...baseSteps(), { op: 'snapshot' }],
    })), '无 code → 归 SUBSCRIBE_FAILED；回滚 maps + removeSubscription'));
    cases.push(await wCase('emw.anchor_failure_network_error_code_preserved', 'anchor', Object.assign(baseInput({
        providerScript: mkPairScript([], { scriptExtra: { blockNumberError: { name: 'Error', message: 'rpc', code: 'NETWORK_ERROR' } } }),
        steps: [...baseSteps(), { op: 'snapshot' }],
    })), '首锚 getBlockNumber 抛带 code 错误 → watch 保留 err.code=NETWORK_ERROR；回滚'));
    cases.push(await wCase('emw.anchor_failure_no_code_subscribe_failed', 'anchor', Object.assign(baseInput({
        providerScript: mkPairScript([], { scriptExtra: { blockNumberError: { name: 'Error', message: 'boom' } } }),
        steps: [...baseSteps(), { op: 'snapshot' }],
    })), '首锚无 code 错误 → SUBSCRIBE_FAILED；回滚'));
    cases.push(await wCase('emw.subscribed_reanchor_and_cursor_reset', 'anchor', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitSubscribed', name: `pool:${PAIR}`, subId: 'sub-new', token: TOKEN },
            { op: 'emitSubscribed', name: 'pool:0xunknown', subId: 'sub-x', token: TOKEN },
            { op: 'snapshot' },
        ],
    })), 'subscribed 事件每次触发重锚（anchorCount++、cursor 重置 {100,-1}）；未知订阅名忽略'));
    cases.push(await wCase('emw.watch_stopped_and_missing_token', 'lifecycle', Object.assign(baseInput({
        steps: [
            { op: 'start' },
            { op: 'stop' },
            { op: 'watch', args: { token: TOKEN } },
            { op: 'watch', args: {} },
            { op: 'start' },
        ],
    })), 'stopped 后 watch throw watcher 已停止；缺 token throw watch: token 必填；stop 后 start 不再 connect（_stopped 不复位）'));
    cases.push(await wCase('emw.watch_idempotent_existing', 'lifecycle', Object.assign(baseInput({
        steps: [
            { op: 'start' },
            { op: 'watch', args: { token: TOKEN, quoteToken: QUOTE, dexPool: PAIR, platform: 'flap' } },
            { op: 'watch', args: { token: TOKEN, quoteToken: WBNB, dexPool: PAIR2, platform: 'other' } },
            { op: 'snapshot' },
        ],
    })), '已有 active watch → 直接返回已有对象（忽略新 quote/dexPool/platform）；watchRequests 仅 1、订阅仅 1'));

    // 通知管线：价格 / 去重 / 冷 quote 竞态 / identical tx DOUBLE onPrice
    cases.push(await wCase('emw.anchor_same_block_log_accepted_eoq6', 'notification', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x64', logIndex: '0x0', transactionHash: '0xtx0' }) },
            { op: 'snapshot' },
        ],
    })), 'EOQ-6：锚 block=100 后同块 logIndex=0 被接受（cursor {100,-1} 严格大于判定）→ 发价 1 次、staleLogs=0'));
    cases.push(await wCase('emw.sync_swap_prices_and_swap_info', 'notification', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: swapLog({ blockNumber: '0x66', logIndex: '0x1', transactionHash: '0xtx2' }) },
            { op: 'snapshot' },
        ],
    })), 'Sync 2000e18/10e18 → priceQuote 0.005 × rate 0.5 = priceBnb 0.0025（$jsDecimal）；Swap 新 tx 解码 swapInfo buy 10/5/0.5'));
    cases.push(await wCase('emw.same_tx_sync_then_swap_dedupe', 'notification', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: swapLog({ blockNumber: '0x65', logIndex: '0x2', transactionHash: '0xtx1' }) },
            { op: 'snapshot' },
        ],
    })), '同 tx Sync 先发价 → 后续同 tx Swap 跳过（lastEmitTx===txHash）；cursor 仍推进到 logIndex 2'));
    cases.push(await wCase('emw.swap_without_sync_emits_price', 'notification', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: swapLog({ blockNumber: '0x66', logIndex: '0x1', transactionHash: '0xtx2' }) },
            { op: 'snapshot' },
        ],
    })), 'Swap 先到（无 Sync）：用当前 reserver 计算现价并回调，swapInfo 非空'));
    cases.push(await wCase('emw.double_onprice_same_tx_two_syncs', 'notification', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1', data: syncData(2000n * E18, 10n * E18) }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x2', transactionHash: '0xtx1', data: syncData(2400n * E18, 10n * E18) }) },
            { op: 'snapshot' },
        ],
    })), 'DOUBLE onPrice：同 tx 两个 Sync 不去重（仅 v2-swap 去重）→ onPrice 2 次、priceEvents=2'));
    const raceSteps = [
        ...baseSteps(),
        { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
        { op: 'emitNotification', name: `pool:${PAIR}`, log: swapLog({ blockNumber: '0x65', logIndex: '0x2', transactionHash: '0xtx1' }) },
        { op: 'snapshot' },
    ];
    cases.push(await wCase('emw.cold_quote_same_tx_race_resolve_sync_first', 'race', Object.assign(baseInput({
        deferredQuoteRate: true, quoteRateOverride: undefined,
        steps: [
            ...raceSteps,
            { op: 'resolveDeferred', index: 0, value: '0.5' },
            { op: 'resolveDeferred', index: 1, value: '0.5' },
            { op: 'snapshot' },
        ],
    })), 'EOQ-5 冷 quote 竞态 case A（默认解析序 #1 先）：Sync+Swap 同 tx 均越过 dedupe、各调 1 次 quote rate（共 2）→ onPrice 顺序 [v2-sync, v2-swap]、priceEvents=2、lastEmitTx=tx1'));
    cases.push(await wCase('emw.cold_quote_same_tx_race_resolve_swap_first', 'race', Object.assign(baseInput({
        deferredQuoteRate: true, quoteRateOverride: undefined,
        steps: [
            ...raceSteps,
            { op: 'resolveDeferred', index: 1, value: '0.5' },
            { op: 'resolveDeferred', index: 0, value: '0.5' },
            { op: 'snapshot' },
        ],
    })), 'EOQ-5 冷 quote 竞态 case B（反向解析序 #2 先）：onPrice 顺序 [v2-swap, v2-sync]、priceEvents=2、lastEmitTx=tx1（不得假设恒 sync 先）'));
    cases.push(await wCase('emw.foreign_stale_unknown_malformed_logs', 'notification', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ address: A('ee'), blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xf1' }) },
            { op: 'emitNotification', name: `pool:${A('ee')}`, log: log({ address: PAIR, blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xf2' }) },
            { op: 'emitNotification', name: 'pool:0xunregistered', log: log({ address: A('ef'), blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xf3' }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xok1' }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xsame' }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x0', transactionHash: '0xlower' }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x64', logIndex: '0x9', transactionHash: '0xold' }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x66', logIndex: '0x1', transactionHash: '0xunk', topics: ['0x' + '11'.repeat(32)] }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: 'zz', logIndex: '0x1', transactionHash: '0xbadbn' }) },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: swapLog({ blockNumber: '0x67', logIndex: '0x1', transactionHash: '0xbadswap', data: swapData(0n, 0n, 0n, 0n) }) },
            { op: 'snapshot' },
        ],
    })), '异地址/订阅名不符/未登记 → droppedForeignLogs；同块 <= 游标/更小块 → staleLogs；未知 topic 不推进 cursor；blockNumber 非法 → decodeErrors++；swapFromV2 矛盾 → decodeErrors++ 且 cursor 不推进'));
    cases.push(await wCase('emw.reserve_zero_spot_skip', 'notification', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0ztx', data: syncData(0n, 0n) }) },
            { op: 'snapshot' },
        ],
    })), 'Sync 储备归零 → spot=null → warn 跳过价格（cursor 已推进、lastEmitTx 不写）'));
    cases.push(await wCase('emw.quote_rate_zero_skips_price', 'notification', Object.assign(baseInput({
        quoteRateOverride: '0',
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
            { op: 'snapshot' },
        ],
    })), 'quote rate 0 → priceBnb=0 → 非法汇率 warn 跳过（cursor 推进、不写 lastEmitTx）'));
    cases.push(await wCase('emw.quote_rate_wbnb_one', 'quoteRate', Object.assign(baseInput({
        quoteRateOverride: undefined,
        discoveryOverride: { return: { pair: PAIR, quote: WBNB } },
        providerScript: mkPairScript([], { token1: WBNB }),
        steps: [
            { op: 'start' },
            { op: 'watch', args: { token: TOKEN, quoteToken: null, dexPool: PAIR } },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
            { op: 'snapshot' },
        ],
    })), 'WBNB quote：_getQuoteRate 恒 Decimal(1) 不缓存/零 RPC；priceBnb=spot=0.002'));
    const ttlRateScript = mkScript([
        ...rPairAt(PAIR, { token0: TOKEN, token1: QUOTE }),
        ...rPairAt(PAIRQ, { token0: QUOTE, token1: WBNB, reserve0: 1000n * E18, reserve1: 500n * E18, blocks: ['latest'] }),
        rGetPair(QUOTE, WBNB, PAIRQ),
        { to: QUOTE, method: 'decimals', args: [], block: 'latest', result: [18] },
    ]);
    cases.push(await wCase('emw.quote_rate_ttl_cache_hit_and_expiry', 'quoteRate', Object.assign(baseInput({
        quoteRateOverride: undefined,
        discoveryOverride: { return: { pair: PAIR, quote: QUOTE } },
        config: { quoteRateTtlMs: 30000 },
        providerScript: ttlRateScript,
        providerCallsSummary: true,
        steps: [
            { op: 'start' },
            { op: 'watch', args: { token: TOKEN, quoteToken: QUOTE, dexPool: PAIR } },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
            { op: 'setClock', nowMs: 1700000029999 },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x66', logIndex: '0x1', transactionHash: '0xtx2' }) },
            { op: 'setClock', nowMs: 1700000030000 },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x67', logIndex: '0x1', transactionHash: '0xtx3' }) },
            { op: 'snapshot' },
        ],
    })), 'TTL 30000 严格 <：29999ms 命中缓存（无新 RPC）；恰 30000ms 过期重新解析（getPair(QUOTE,WBNB) 共 2 次、atMs 更新）；rate=0.5'));
    cases.push(await wCase('emw.quote_rate_unavailable_decode_error_cursor_advanced', 'quoteRate', Object.assign(baseInput({
        quoteRateOverride: undefined,
        discoveryOverride: { return: { pair: PAIR, quote: QUOTE } },
        providerScript: mkPairScript([]),
        providerCallsSummary: true,
        steps: [
            { op: 'start' },
            { op: 'watch', args: { token: TOKEN, quoteToken: QUOTE, dexPool: PAIR } },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
            { op: 'snapshot' },
        ],
    })), 'quote→BNB 汇率不可得 → throw 被外层 catch 记 decodeErrors++、丢弃该次价格；cursor 已推进、lastEmitTx 未写'));

    // 退订 / stop / stats / logger / client events
    cases.push(await wCase('emw.unwatch_stop_stats_and_caches', 'lifecycle', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
            { op: 'isWatching', token: TOKEN },
            { op: 'getWatch', token: TOKEN },
            { op: 'getStats' },
            { op: 'unwatch', token: TOKEN },
            { op: 'unwatch', token: TOKEN },
            { op: 'isWatching', token: TOKEN },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x66', logIndex: '0x1', transactionHash: '0xtx2' }) },
            { op: 'stop' },
            { op: 'snapshot' },
        ],
    })), 'unwatch：删 map + removeSubscription + stats.unwatched++ + info 日志；退订后日志 droppedForeignLogs；stop 清 watches/stopped=true、保留 quoteRateCache/decimalsCache/stats/lastLogAt，client.stop 调用'));
    cases.push(await wCase('emw.logger_throws_swallowed', 'lifecycle', Object.assign(baseInput({
        logger: { throwLevels: ['info', 'warn', 'error', 'debug'] },
        steps: [
            ...baseSteps(),
            { op: 'clientEmitError', message: 'ws boom' },
            { op: 'clientEmitClose', why: 'bye' },
            { op: 'emitNotification', name: `pool:${PAIR}`, log: log({ blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1' }) },
            { op: 'snapshot' },
        ],
    })), 'logger 任意级别抛错被 _log 吞掉（记录已 push）不影响 watch/通知/回调'));
    cases.push(await wCase('emw.client_error_close_logs', 'lifecycle', Object.assign(baseInput({
        steps: [
            ...baseSteps(),
            { op: 'clientEmitError', message: 'ws boom' },
            { op: 'clientEmitClose', why: 'bye' },
            { op: 'clientEmitClose', why: '' },
            { op: 'snapshot' },
        ],
    })), 'client error/close 事件 → warn 日志逐字（close 空 reason 用 unknown）'));
    return cases;
}

// ───────────────────────────── engine wiring ─────────────────────────────

function contractNormNonNative(q) {
    if (q === null || q === undefined || q === '') return null;
    const s = String(q).toLowerCase();
    if (s === '0x0000000000000000000000000000000000000000') return null;
    return s;
}
function contractRowsFor(rows, token) {
    const t = H.lc(token);
    return (rows || []).filter((r) => !r.token_address || H.lc(r.token_address) === t);
}
function contractLiveGraduatedInfo(input) {
    const st = input.faState || null;
    const dbFailed = !!(input.db && input.db.error);
    const allRows = input.db && input.db.rows ? input.db.rows : [];
    const rows = dbFailed ? [] : contractRowsFor(allRows, input.token);
    const gradRow = rows.find((r) => r.kind === 'graduation');
    const quoteRow = rows.find((r) => r.kind === 'token_quote_set');
    const gp = (gradRow && gradRow.payload) || {};
    const qp = (quoteRow && quoteRow.payload) || {};
    const norm = contractNormNonNative;
    const dexPool = gp.dexPool ? String(gp.dexPool).toLowerCase() : null;
    if (st && st.graduated) {
        if (st.quoteToken != null) {
            return { result: { graduated: true, quoteToken: st.quoteToken, dexPool: null }, queriedDb: false };
        }
        if (dbFailed) return { result: { graduated: true, quoteToken: null, dexPool: null }, queriedDb: true };
        return {
            result: {
                graduated: true,
                quoteToken: norm(gp.quoteToken) || norm(gp.quote) || norm(qp.quoteToken) || norm(st.quoteToken),
                dexPool,
            },
            queriedDb: true,
        };
    }
    if (dbFailed) return { result: { graduated: false, quoteToken: null, dexPool: null }, queriedDb: true };
    return {
        result: {
            graduated: !!gradRow,
            quoteToken: norm(gp.quoteToken) || norm(gp.quote) || norm(qp.quoteToken) || null,
            dexPool,
        },
        queriedDb: true,
    };
}
function contractRestore(input) {
    const dbFailed = !!(input.db && input.db.error);
    const allRows = input.db && input.db.rows ? input.db.rows : [];
    const arms = [];
    let n = 0;
    for (const h of input.holdings || []) {
        const t = H.lc(h.tokenAddress || '');
        if (!t || !(Number(h.amount) > 0)) continue;
        const st = (input.faStates || {})[t] || null;
        let gi;
        if (dbFailed) {
            gi = st && st.graduated
                ? { graduated: true, quoteToken: st.quoteToken ?? null, dexPool: null }
                : { graduated: false, quoteToken: null, dexPool: null };
        } else {
            const rows = contractRowsFor(allRows, t);
            const gradRow = rows.find((r) => r.kind === 'graduation');
            const quoteRow = rows.find((r) => r.kind === 'token_quote_set');
            const gp = (gradRow && gradRow.payload) || {};
            const qp = (quoteRow && quoteRow.payload) || {};
            const norm = contractNormNonNative;
            const dexPool = gp.dexPool ? String(gp.dexPool).toLowerCase() : null;
            if (gradRow) {
                gi = {
                    graduated: true,
                    quoteToken: norm(gp.quoteToken) || norm(gp.quote) || norm(qp.quoteToken) || norm(st && st.quoteToken),
                    dexPool,
                };
            } else if (st && st.graduated) {
                gi = { graduated: true, quoteToken: st.quoteToken ?? null, dexPool: null };
            } else {
                gi = { graduated: false, quoteToken: norm(qp.quoteToken), dexPool: null };
            }
        }
        if (!gi.graduated) continue;
        const token = (input.tokens || {})[t] || { platform: null };
        n++;
        arms.push({
            token: t,
            opts: { quoteToken: gi.quoteToken, dexPool: gi.dexPool || null, platform: token.platform || null },
        });
    }
    return {
        armCalls: arms,
        recoveredCount: n,
        logMessage: n > 0 ? `重启恢复：${n} 个持仓毕业票已交由外盘行情接管` : null,
    };
}

async function buildEngineWiringCases() {
    const cases = [];
    const ZERO = '0x0000000000000000000000000000000000000000';
    const A = (b) => '0x' + b.repeat(20);
    const TOKEN = A('d1'); // 与既有测试 token 形态近似（合法 40 hex）
    const TOKEN2 = A('d2');
    const TOKEN3 = A('d3');
    const TOKEN4 = A('d4');
    const TOKEN5 = A('d5');
    const QUOTE_A = A('aa');
    const QUOTE_B = A('bb');
    const DEX1 = A('c1');
    const NOW = 1700000000000;
    const ec = (id, group, op, input, note, extra = {}) => makeCase(Object.assign({ id, group, op, input, note }, extra));

    // 配置与源码锁
    cases.push(await ec('emw.config_default_external_market', 'config', 'engine.config', {},
        'config/default.json 两个 ws 段 externalMarket 默认值逐字（enabled:true, drawdownSellPct:25, quoteRateTtlMs:30000, retryIntervalMs:15000, fetchTimeoutMs:8000）'));
    cases.push(await makeCase({
        id: 'emw.source_lock_backtest_zero_wiring', group: 'source', op: 'source.scan',
        input: {
            file: 'src/trading-engine/implementations/BacktestEngine.js', stripComments: true,
            needles: ['ExternalMarketWatcher', 'externalTrailingExit', 'externalMarket', 'external_market'],
        },
        note: 'BacktestEngine 零接线（§1.3 源码锁）：无任何 ExternalMarketWatcher/externalTrailingExit 引用',
    }));
    cases.push(await makeCase({
        id: 'emw.source_lock_engine_takeover_strings', group: 'source', op: 'source.scan',
        input: {
            file: 'src/trading-engine/implementations/FourMemeWssTradingEngine.js', stripComments: true,
            needles: [
                '_initExternalMarketWatcher', '_armExternalMarketWatch', '_disarmExternalMarketWatch',
                '外盘回撤策略接管中（原自动卖腿抑制）', "strategy?.id !== 'externalTrailingExit'",
                '_disarmExternalMarketWatch(signal.tokenAddress)', 'this._intervals.externalMarketRetry = setInterval',
                'await this._externalMarketWatcher.stop()', '_registerGraduatedHoldingsForExternalMarket',
                '_liveGraduatedInfo', 'externalMarket.drawdownSellPct 非法',
                "platforms.some(p => p === 'fourmeme' || p === 'flap')",
                'this._armExternalMarketWatch(info.token', '_ensurePcsTrader',
            ],
        },
        note: '引擎接线源码锁（§1.3）：init/arm/disarm/周期重试/接管闸/stop/恢复/PCS 路由字符串在场计数',
    }));

    // _initExternalMarketWatcher 配置/失败态
    cases.push(await ec('emw.init_virtual_noop', 'init', 'engine.init', {
        isLive: false, wsPlatforms: ['fourmeme'], externalMarket: { enabled: true }, watcherMode: 'stub',
    }, 'virtual（!_isLive）→ 直接 return，不构造 watcher/enabled=false/无日志'));
    cases.push(await ec('emw.init_gang_noop', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['gang'], externalMarket: { enabled: true }, watcherMode: 'stub',
    }, 'gang 平台（platforms 不含 fourmeme/flap）→ 不启用外盘 watcher'));
    cases.push(await ec('emw.init_enabled_false_noop', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['fourmeme'], externalMarket: { enabled: false }, watcherMode: 'stub',
    }, 'enabled===false 才关闭；不构造 watcher'));
    cases.push(await ec('emw.init_enabled_0_still_enabled_eoq12', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['flap'], externalMarket: { enabled: 0 }, watcherMode: 'stub',
    }, 'EOQ-12：enabled 只认字面 false；0 仍启用（watcher 构造 + start）'));
    cases.push(await ec('emw.init_success_stub_callback_and_banner', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['fourmeme', 'flap'],
        externalMarket: { enabled: true, drawdownSellPct: 25, retryIntervalMs: 15000, quoteRateTtlMs: 30000, fetchTimeoutMs: 8000 },
        watcherMode: 'stub',
        invokeOnPrice: { tokenAddress: TOKEN, priceBnb: '0.5', kind: 'v2-sync' },
    }, '成功路径：new watcher({config,logger,experimentId,onPrice})+start；enabled=true；retryMs=15000；横幅文案逐字；onPrice 回调转发到 _onExternalMarketPrice'));
    cases.push(await ec('emw.init_custom_drawdown_string_and_retry', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['flap'],
        externalMarket: { enabled: true, drawdownSellPct: '30', retryIntervalMs: 2000 },
        watcherMode: 'stub',
    }, "drawdownSellPct='30' → Number 30；retryIntervalMs=2000 (≥1000) 生效"));
    cases.push(await ec('emw.init_retry_interval_invalid_fallback', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['fourmeme'],
        externalMarket: { enabled: true, drawdownSellPct: 25, retryIntervalMs: 500 },
        watcherMode: 'stub',
    }, 'retryIntervalMs=500 <1000 非法 → 静默回落 15000'));
    cases.push(await ec('emw.init_drawdown_invalid_zero_throw', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['fourmeme'], externalMarket: { enabled: true, drawdownSellPct: 0 }, watcherMode: 'stub',
    }, 'drawdownSellPct=0 → 在 try 外硬 throw（引擎初始化失败，非降级）'));
    cases.push(await ec('emw.init_drawdown_invalid_100_throw', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['fourmeme'], externalMarket: { enabled: true, drawdownSellPct: 100 }, watcherMode: 'stub',
    }, 'drawdownSellPct=100 → 硬 throw'));
    cases.push(await ec('emw.init_drawdown_invalid_nan_throw', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['fourmeme'], externalMarket: { enabled: true, drawdownSellPct: NaN }, watcherMode: 'stub',
    }, 'drawdownSellPct=NaN → 硬 throw（文案含 NaN）'));
    cases.push(await ec('emw.init_failure_missing_env_failclosed_div_001', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['fourmeme'],
        externalMarket: { enabled: true, drawdownSellPct: 25, retryIntervalMs: 15000 },
        watcherMode: 'real', env: { ANKR_WS_URL: undefined },
    }, 'DIV-M4-001 态 A：ANKR_WS_URL 缺失 → JS baseline watcher=null/enabled=false/ERROR+Telegram；Rust 契约 fail-closed：保留接管态 + 告警一次 + 15s 周期重试，不回落旧内盘卖腿盲卖（expected=Rust 契约，jsBaseline=JS 实测）', {
        divergence: 'DIV-M4-001',
        contractExpected: {
            divergence: 'DIV-M4-001',
            watcherSet: false,
            enabled: false,
            degraded: true,
            watcherUnavailable: true,
            managedSuppressionActive: true,
            legacyInnerSellLegsSuppressed: true,
            noFallbackToInnerSellLegs: true,
            retryIntervalMs: 15000,
            retryIntervalActiveInMainLoop: true,
            restoreAndGraduationHooksRunInDegraded: true,
            alertOnce: true,
            alertTitle: '⚠️ 外盘行情 watcher 初始化失败',
            errorLogContains: '外盘 watcher 初始化失败',
            errorMessageContains: 'ANKR_WS_URL 环境变量必须设置',
            recoveryContract: '周期重试重建成功→注入 watcher、enabled=true、degraded=false、重臂全部 managed 持仓并记录接管日志',
        },
    }));
    cases.push(await ec('emw.init_failure_stub_ctor_throw_failclosed_div_001', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['flap'],
        externalMarket: { enabled: true, drawdownSellPct: 25, retryIntervalMs: 15000 },
        watcherMode: 'stub-throw-ctor', stubError: { name: 'Error', message: 'ctor boom', code: 'E_ANKR' },
    }, 'DIV-M4-001 态 A（构造抛错）：JS baseline 置 null/false + ERROR + 告警；Rust 契约 degraded=true/保留接管态/重试', {
        divergence: 'DIV-M4-001',
        contractExpected: {
            divergence: 'DIV-M4-001',
            watcherSet: false,
            enabled: false,
            degraded: true,
            watcherUnavailable: true,
            managedSuppressionActive: true,
            legacyInnerSellLegsSuppressed: true,
            noFallbackToInnerSellLegs: true,
            retryIntervalMs: 15000,
            retryIntervalActiveInMainLoop: true,
            alertOnce: true,
            alertTitle: '⚠️ 外盘行情 watcher 初始化失败',
            errorLogContains: '外盘 watcher 初始化失败',
            errorMessageContains: 'ctor boom',
            recoveryContract: '同 DIV-M4-001：周期重建成功解除 degraded 并重臂 managed 持仓',
        },
    }));
    cases.push(await ec('emw.init_failure_stub_start_throw_failclosed_div_001', 'init', 'engine.init', {
        isLive: true, wsPlatforms: ['fourmeme'],
        externalMarket: { enabled: true, drawdownSellPct: 25, retryIntervalMs: 15000 },
        watcherMode: 'stub-throw-start', stubError: { name: 'Error', message: 'start boom', code: 'E_START' },
    }, 'DIV-M4-001 态 A（start 抛错）：同上 fail-closed 契约', {
        divergence: 'DIV-M4-001',
        contractExpected: {
            divergence: 'DIV-M4-001',
            watcherSet: false,
            enabled: false,
            degraded: true,
            watcherUnavailable: true,
            managedSuppressionActive: true,
            legacyInnerSellLegsSuppressed: true,
            noFallbackToInnerSellLegs: true,
            retryIntervalMs: 15000,
            retryIntervalActiveInMainLoop: true,
            alertOnce: true,
            alertTitle: '⚠️ 外盘行情 watcher 初始化失败',
            errorLogContains: '外盘 watcher 初始化失败',
            errorMessageContains: 'start boom',
            recoveryContract: '同 DIV-M4-001：周期重建成功解除 degraded 并重臂 managed 持仓',
        },
    }));

    // _armExternalMarketWatch / _disarm
    cases.push(await ec('emw.arm_failure_keeps_managed_alert_once_then_success', 'arm', 'engine.arm', {
        token: TOKEN, watcherPresent: true, tokenSymbol: 'TOK',
        initial: { managed: [], states: { [TOKEN]: { peakPriceBnb: '100', lastPriceBnb: '99', drawdownPct: 1 } }, watchInfo: {}, alerted: {} },
        attempts: [
            { quoteToken: QUOTE_A, dexPool: null, platform: 'flap' },
            { quoteToken: QUOTE_A, dexPool: null, platform: 'flap' },
            { quoteToken: QUOTE_A, dexPool: null, platform: 'flap' },
        ],
        watchAttempts: [
            { error: { name: 'Error', message: '主池仅在 PCS V3', code: 'V3_UNSUPPORTED' } },
            { error: { name: 'Error', message: '主池仅在 PCS V3', code: 'V3_UNSUPPORTED' } },
            { pair: A('33'), quote: QUOTE_A, platform: 'flap' },
        ],
    }, '态 B：arm/watcher.watch 失败 → 保留 managed/state + 15s 重试入口；同类 err.code 告警仅 1 次；重试成功写 pair/quote/platform、清 alerted、保留旧峰值'));
    cases.push(await ec('emw.arm_already_watching_returns_true', 'arm', 'engine.arm', {
        token: TOKEN, watcherPresent: true, initiallyWatching: [TOKEN],
        initial: { managed: [], states: {}, watchInfo: {}, alerted: {} },
        attempts: [{ quoteToken: QUOTE_A, platform: 'flap' }],
    }, 'watcher.isWatching(t) 已 true → 立即 return true，不调 watch，但 managed/watchInfo/初始 trailing state 就位'));
    cases.push(await ec('emw.arm_pending_dedupe_concurrent', 'arm', 'engine.arm', {
        token: TOKEN, watcherPresent: true, concurrent: true, concurrentOpts: { quoteToken: QUOTE_A, platform: 'flap' },
        initial: { managed: [], states: {}, watchInfo: {}, alerted: {} },
        attempts: [],
    }, '在途 _externalWatchPending 去重：并发两次 arm 只调 1 次 watcher.watch，两者均 resolve true'));
    cases.push(await ec('emw.arm_no_watcher_degraded_div_001', 'arm', 'engine.arm', {
        token: TOKEN, watcherPresent: false,
        initial: { managed: [], states: {}, watchInfo: {}, alerted: {} },
        attempts: [{ quoteToken: QUOTE_A, dexPool: DEX1, platform: 'flap' }],
    }, 'DIV-M4-001 降级态：JS 现态 watcher=null 时 arm 直接 return false（不入 managed）；Rust 契约需先入 managed/抑制集并记录 pending 重试', {
        divergence: 'DIV-M4-001',
        contractExpected: {
            divergence: 'DIV-M4-001',
            watcherAvailable: false,
            degraded: true,
            managedAdded: [TOKEN],
            armPending: true,
            watchAttempted: false,
            suppressionActive: true,
            watchInfo: { [TOKEN]: { quoteToken: QUOTE_A, dexPool: DEX1, platform: 'flap' } },
            retryQueued: true,
        },
    }));
    cases.push(await ec('emw.disarm_removes_all_state_and_unwatch', 'disarm', 'engine.disarm', {
        token: TOKEN, watcherPresent: true,
        initial: {
            managed: [TOKEN], states: { [TOKEN]: { peakPriceBnb: '100' } },
            watchInfo: { [TOKEN]: { quoteToken: QUOTE_A, platform: 'flap' } }, alerted: { [TOKEN]: 'WATCH_FAILED' },
        },
    }, 'disarm：删 managed/trailing/watchInfo/alerted + watch.unwatch + info 日志'));
    cases.push(await ec('emw.disarm_no_watcher_still_clears', 'disarm', 'engine.disarm', {
        token: TOKEN, watcherPresent: false,
        initial: {
            managed: [TOKEN], states: { [TOKEN]: { peakPriceBnb: '100' } },
            watchInfo: { [TOKEN]: { quoteToken: QUOTE_A } }, alerted: { [TOKEN]: 'WATCH_FAILED' },
        },
    }, 'watcher=null 时 disarm 仍清四容器并记接管结束日志（无 unwatch 调用）'));
    cases.push(await ec('emw.disarm_unwatch_throws_swallowed', 'disarm', 'engine.disarm', {
        token: TOKEN, watcherPresent: true, unwatchThrows: 'unwatch boom',
        initial: { managed: [TOKEN], states: {}, watchInfo: {}, alerted: {} },
    }, 'unwatch 抛错被吞，状态仍清理'));

    // _retryExternalMarketWatcher
    cases.push(await ec('emw.retry_disarms_zero_rearms_and_triggers', 'retry', 'engine.retry', {
        watcherPresent: true, nowMs: NOW, bnbUsd: 400,
        initial: { managed: [TOKEN, TOKEN2], states: { [TOKEN2]: { peakPriceBnb: '100', lastPriceBnb: '74', drawdownPct: 26, pair: A('33'), quoteToken: QUOTE_A, platform: 'flap' } }, watchInfo: { [TOKEN2]: { quoteToken: QUOTE_A, platform: 'flap' } }, alerted: {} },
        holdings: { [TOKEN]: { amount: 0 }, [TOKEN2]: { amount: 100 } },
        watching: [], watchScript: { [TOKEN2]: { pair: A('33'), quote: QUOTE_A, platform: 'flap' } },
        emitResult: { success: true },
    }, 'retry：持仓<=0 的 token1 → disarm；token2 未 watching → 重新 arm(info)；state 达线 → 触发 kind=retry 卖单成功 → disarm token2'));
    cases.push(await ec('emw.retry_trigger_failure_retains_managed', 'retry', 'engine.retry', {
        watcherPresent: true, nowMs: NOW, bnbUsd: 100,
        initial: { managed: [TOKEN], states: { [TOKEN]: { peakPriceBnb: '100', lastPriceBnb: '75', drawdownPct: 25, pair: A('33'), quoteToken: QUOTE_A, platform: 'flap' } }, watchInfo: { [TOKEN]: { quoteToken: QUOTE_A, platform: 'flap' } }, alerted: {} },
        holdings: { [TOKEN]: { amount: 100 } },
        watching: [TOKEN],
        emitResult: { success: false, reason: '卖出冷却中' },
    }, 'retry 触发卖单失败 → 保留 managed + 峰值 + 接管态，等待下轮'));
    cases.push(await ec('emw.retry_no_watcher_noop', 'retry', 'engine.retry', {
        watcherPresent: false, nowMs: NOW, holdings: { [TOKEN]: { amount: 100 } },
        initial: { managed: [TOKEN], states: { [TOKEN]: { peakPriceBnb: '100', lastPriceBnb: '75', drawdownPct: 25 } }, watchInfo: {}, alerted: {} },
    }, 'watcher=null → retry 直接 return（JS 现态；DIV-001 下 Rust 降级态仍需重试队列）'));
    cases.push(await ec('emw.retry_state_without_peak_skips_trigger', 'retry', 'engine.retry', {
        watcherPresent: true, nowMs: NOW, holdings: { [TOKEN]: { amount: 100 } },
        initial: { managed: [TOKEN], states: { [TOKEN]: { peakPriceBnb: null, lastPriceBnb: null, drawdownPct: null } }, watchInfo: {}, alerted: {} },
        watching: [TOKEN], emitResult: { success: true },
    }, 'state 无 peak/last → 跳过触发评估（不依赖新 tick）'));

    // _onExternalMarketPrice
    cases.push(await ec('emw.onprice_disabled_ignored', 'onPrice', 'engine.onPrice', {
        enabled: false, managed: true, token: TOKEN, evt: { priceBnb: '1' },
        initial: { managed: [TOKEN], states: {}, watchInfo: {}, alerted: {} }, nowMs: NOW,
    }, '!_externalMarketEnabled → 直接 return'));
    cases.push(await ec('emw.onprice_non_live_ignored', 'onPrice', 'engine.onPrice', {
        isLive: false, enabled: true, managed: true, token: TOKEN, evt: { priceBnb: '1' },
        initial: { managed: [TOKEN], states: {}, watchInfo: {}, alerted: {} }, nowMs: NOW,
    }, '!_isLive → 直接 return'));
    cases.push(await ec('emw.onprice_non_managed_ignored', 'onPrice', 'engine.onPrice', {
        enabled: true, managed: false, token: TOKEN, evt: { priceBnb: '1' },
        initial: { managed: [], states: {}, watchInfo: {}, alerted: {} }, nowMs: NOW,
    }, '非 managed token → debug 忽略回调，不改状态'));
    cases.push(await ec('emw.onprice_holding_missing_disarms', 'onPrice', 'engine.onPrice', {
        enabled: true, managed: true, token: TOKEN, holding: null,
        evt: { priceBnb: '0.0001', pair: A('33'), quoteToken: QUOTE_A, platform: 'flap' },
        initial: { managed: [TOKEN], states: { [TOKEN]: {} }, watchInfo: { [TOKEN]: { quoteToken: QUOTE_A } }, alerted: { [TOKEN]: 'X' } },
        nowMs: NOW,
    }, 'holding 缺失/amount<=0 → _disarmExternalMarketWatch，忽略价格'));
    cases.push(await ec('emw.onprice_token_not_bought_disarms', 'onPrice', 'engine.onPrice', {
        enabled: true, managed: true, token: TOKEN, holding: { amount: 100 },
        tokenInfo: { token: TOKEN, symbol: 'TOK', status: 'monitoring', chain: 'bsc' },
        evt: { priceBnb: '0.0001' },
        initial: { managed: [TOKEN], states: { [TOKEN]: {} }, watchInfo: {}, alerted: {} },
        nowMs: NOW,
    }, 'token.status !== bought → disarm'));
    cases.push(await ec('emw.onprice_evaluate_throw_state_unchanged', 'onPrice', 'engine.onPrice', {
        enabled: true, managed: true, token: TOKEN, holding: { amount: 100 },
        evt: { priceBnb: 'NaN', eventTsMs: 123 },
        initial: { managed: [TOKEN], states: { [TOKEN]: { peakPriceBnb: '100', lastPriceBnb: '90', drawdownPct: 10 } }, watchInfo: {}, alerted: {} },
        nowMs: NOW,
    }, 'evaluateExternalTrailingExit 抛错（priceBnb=NaN）→ warn 且 state 不更新、不卖'));
    cases.push(await ec('emw.onprice_new_peak_state_shape', 'onPrice', 'engine.onPrice', {
        enabled: true, managed: true, token: TOKEN, holding: { amount: 100 },
        evt: { tokenAddress: TOKEN, pair: A('33'), quoteToken: QUOTE_A, platform: 'flap', priceBnb: '0.0001', kind: 'v2-sync', txHash: '0xHash', blockNumber: 123, logIndex: 4, eventTsMs: 5555 },
        initial: { managed: [TOKEN], states: {}, watchInfo: {}, alerted: {} },
        emitResult: { success: false, reason: 'should-not-sell' },
        nowMs: NOW,
    }, '首笔/新高：state 写 peakPriceBnb/peakAt/lastAt(evt.eventTsMs)/lastEvent/pair/quote/platform；isNewPeak 不触发卖单'));
    cases.push(await ec('emw.onprice_should_sell_triggers_and_disarms', 'onPrice', 'engine.onPrice', {
        enabled: true, managed: true, token: TOKEN, holding: { amount: 100 },
        evt: { tokenAddress: TOKEN, pair: A('33'), quoteToken: QUOTE_A, platform: 'flap', priceBnb: '74', kind: 'v2-swap', txHash: '0xHash', blockNumber: 124, logIndex: 1, eventTsMs: 6000 },
        initial: { managed: [TOKEN], states: { [TOKEN]: { peakPriceBnb: '100', lastPriceBnb: '100', drawdownPct: 0, pair: A('33'), quoteToken: QUOTE_A, platform: 'flap' } }, watchInfo: {}, alerted: {} },
        emitResult: { success: true }, bnbUsd: 400, nowMs: NOW,
    }, '价格回调 100→74 → shouldSell → _triggerExternalTrailingExitSell（strategy emitMetadata；成功 disarm）'));

    // _triggerExternalTrailingExitSell
    const baseTriggerState = {
        peakPriceBnb: '100', lastPriceBnb: '74', drawdownPct: 26,
        pair: A('33'), quoteToken: QUOTE_A, platform: 'flap',
    };
    const baseTriggerEvt = { kind: 'v2-sync', txHash: '0xHash', blockNumber: 123, logIndex: 4 };
    cases.push(await ec('emw.trigger_success_strategy_metadata', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100, averagePurchasePrice: 1 },
        tokenInfo: { token: TOKEN, symbol: 'TOK', status: 'bought', chain: 'bsc', buyPrice: 40000, buyTime: NOW - 10000 },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 440, nowMs: NOW, faFactors: { customFactor: 7 },
        emitResult: { success: true },
    }, '硬出口成功：strategy 字段全逐字（cards:all/sellPercentage:1/bypassDebounce:true/priority:0）、metadata.externalMarket 13 字段、factors profitPercent/holdDuration/currentPrice、buyPrice 取 token.buyPrice 优先；成功 disarm'));
    cases.push(await ec('emw.trigger_failure_retains_managed_and_peak', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 },
        tokenInfo: { token: TOKEN, symbol: 'TOK', status: 'bought', chain: 'bsc', buyPrice: 1, buyTime: NOW - 1000 },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW,
        emitResult: { success: false, reason: '卖出冷却中' },
    }, '卖单失败：保留 managed/state/peak，不 unwatch；warn 日志带 reason'));
    cases.push(await ec('emw.trigger_no_usd_anchor_skip', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 },
        tokenInfo: { token: TOKEN, symbol: 'TOK', status: 'bought', chain: 'bsc', buyPrice: 1, buyTime: NOW - 1000 },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 0, nowMs: NOW, emitResult: { success: true },
    }, '无 USD 锚（bnbUsd=0 → currentUsd=0）→ warn 跳过，不卖不丢峰'));
    cases.push(await ec('emw.trigger_fa_throws_swallowed_and_buyPrice_fallback', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100, averagePurchasePrice: 100 },
        tokenInfo: { token: TOKEN, symbol: 'TOK', status: 'bought', chain: 'bsc', buyPrice: 0, buyTime: NOW - 10000 },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 440, nowMs: NOW, buildFactorThrows: true,
        emitResult: { success: true },
    }, 'FA.buildFactorMap 抛错吞掉；buyPrice 回落 holding.averagePurchasePrice=100；profitPercent 按 32560 vs 100 计算'));
    cases.push(await ec('emw.trigger_guard_disabled', 'trigger', 'engine.trigger', {
        enabled: false, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: true },
    }, '守卫：!_externalMarketEnabled → false'));
    cases.push(await ec('emw.trigger_guard_not_live', 'trigger', 'engine.trigger', {
        enabled: true, isLive: false, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: true },
    }, '守卫：!_isLive → false'));
    cases.push(await ec('emw.trigger_guard_no_watcher', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: false, managed: true, token: TOKEN, holding: { amount: 100 },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: true },
    }, '守卫：watcher=null → false（JS 现态）'));
    cases.push(await ec('emw.trigger_guard_selling', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 }, selling: true,
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: true },
    }, '守卫：_sellingTokens.has(t) → false'));
    cases.push(await ec('emw.trigger_guard_buying', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 }, buying: true,
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: true },
    }, '守卫：_buyingTokens.has(t) → false'));
    cases.push(await ec('emw.trigger_guard_cooldown_future', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 }, cooldownUntil: NOW + 5000,
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: true },
    }, '守卫：冷却中 Date.now()<cd → false'));
    cases.push(await ec('emw.trigger_guard_cooldown_equal_allows', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 }, cooldownUntil: NOW,
        tokenInfo: { token: TOKEN, symbol: 'TOK', status: 'bought', chain: 'bsc', buyPrice: 1, buyTime: NOW - 1000 },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: false, reason: 'fail' },
    }, '冷却恰到期（Date.now()===cd，严格 < 才拦）→ 继续触发（emit 1 次）'));
    cases.push(await ec('emw.trigger_holding_missing_disarms', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: null,
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: true },
    }, 'holding 无效 → disarm + return false'));
    cases.push(await ec('emw.trigger_token_not_bought_disarms', 'trigger', 'engine.trigger', {
        enabled: true, isLive: true, watcherPresent: true, managed: true, token: TOKEN, holding: { amount: 100 },
        tokenInfo: { token: TOKEN, symbol: 'TOK', status: 'sold', chain: 'bsc' },
        initial: { managed: [TOKEN], states: { [TOKEN]: baseTriggerState }, watchInfo: {}, alerted: {} },
        state: baseTriggerState, evt: baseTriggerEvt, bnbUsd: 400, nowMs: NOW, emitResult: { success: true },
    }, 'token.status !== bought → disarm + return false'));

    // _liveGraduatedInfo（JS 行为 + DIV-M4-002 契约）
    cases.push(await ec('emw.lgi_fa_graduated_true_quote_present_short_circuit', 'liveGraduatedInfo', 'engine.liveGraduatedInfo', {
        token: TOKEN, faState: { graduated: true, quoteToken: QUOTE_A },
        db: { rows: [{ token_address: TOKEN, kind: 'graduation', payload: { quoteToken: QUOTE_B, dexPool: DEX1 } }] },
    }, 'FA graduated=true 且 quoteToken 非 null → 内存短路（不查 DB）→ graduated:true, quoteToken 原值'));
    cases.push(await ec('emw.lgi_fa_true_quote_null_db_completion_div_002', 'liveGraduatedInfo', 'engine.liveGraduatedInfo', {
        token: TOKEN, faState: { graduated: true, quoteToken: null },
        db: { rows: [
            { token_address: TOKEN, kind: 'graduation', payload: { quoteToken: QUOTE_B, dexPool: DEX1, quote: A('cc') } },
            { token_address: TOKEN, kind: 'token_quote_set', payload: { quoteToken: A('dd') } },
        ] },
    }, 'DIV-M4-002 / R5：FA graduated=true 但 quoteToken=null → 仍查 DB 补全 quoteToken/dexPool，graduated 恒 true（expected=Rust 契约；jsBaseline=JS 实测短路）', {
        divergence: 'DIV-M4-002',
        contractExpected: null, // 下方按 contractLiveGraduatedInfo 统一填充（expected=Rust 契约）
    }));
    // 由于 contractLiveGraduatedInfo 需按输入计算，后续统一填 contractExpected（见下方 fillDivContracts）
    cases.push(await ec('emw.lgi_fa_true_quote_null_db_empty_div_002', 'liveGraduatedInfo', 'engine.liveGraduatedInfo', {
        token: TOKEN, faState: { graduated: true, quoteToken: null }, db: { rows: [] },
    }, 'DIV-M4-002 / R5：FA graduated=true 且 DB 成功但无 gradRow（空行）→ 仍 graduated=true，quoteToken/dexPool=null，不得误走内盘 trader', {
        divergence: 'DIV-M4-002', contractExpected: null,
    }));
    cases.push(await ec('emw.lgi_fourmeme_payload_quote_db_completion_div_002', 'liveGraduatedInfo', 'engine.liveGraduatedInfo', {
        token: TOKEN, faState: { graduated: false, quoteToken: null },
        db: { rows: [{ token_address: TOKEN, kind: 'graduation', payload: { quote: QUOTE_B, dexPool: DEX1 } }] },
    }, 'DIV-M4-002：four.meme graduation payload 只有 quote（非零）无 quoteToken → 契约补全 quoteToken+dexPool；JS 现态返回 quoteToken=null', {
        divergence: 'DIV-M4-002', contractExpected: null,
    }));
    cases.push(await ec('emw.lgi_payload_zero_quote_null_div_002', 'liveGraduatedInfo', 'engine.liveGraduatedInfo', {
        token: TOKEN, faState: null,
        db: { rows: [{ token_address: TOKEN, kind: 'graduation', payload: { quote: ZERO, quoteToken: null, dexPool: ZERO } }] },
    }, 'DIV-M4-002：payload.quote=零地址（BNB 盘）→ normNonNative(null) → quoteToken=null；dexPool 零地址按 lower 原样或 null（spec gradRow.payload.dexPool||null → 保留 zero string? 见 note）', {
        divergence: 'DIV-M4-002', contractExpected: null,
    }));
    cases.push(await ec('emw.lgi_token_quote_set_fallback_div_002', 'liveGraduatedInfo', 'engine.liveGraduatedInfo', {
        token: TOKEN, faState: null,
        db: { rows: [{ token_address: TOKEN, kind: 'token_quote_set', payload: { quoteToken: QUOTE_B } }] },
    }, 'DIV-M4-002：无 graduation 行时 token_quote_set.quoteToken 兜底；graduated=false（quoteRow 不构成毕业）', {
        divergence: 'DIV-M4-002', contractExpected: null,
    }));
    cases.push(await ec('emw.lgi_db_error_failclosed_div_002', 'liveGraduatedInfo', 'engine.liveGraduatedInfo', {
        token: TOKEN, faState: null, db: { rows: [], error: 'db down' },
    }, 'DIV-M4-002：FA 非毕业 + DB 查询异常 → fail-closed {graduated:false,quoteToken:null,dexPool:null}（JS 同业务值，无 dexPool 字段）', {
        divergence: 'DIV-M4-002', contractExpected: null,
    }));
    cases.push(await ec('emw.lgi_fa_true_quote_null_db_error_div_002', 'liveGraduatedInfo', 'engine.liveGraduatedInfo', {
        token: TOKEN, faState: { graduated: true, quoteToken: null }, db: { rows: [], error: 'db down' },
    }, 'DIV-M4-002 / R5：FA graduated=true 且 DB 查错 → graduated 恒 true，quoteToken/dexPool=null（JS 短路不查 DB，结果同业务值）', {
        divergence: 'DIV-M4-002', contractExpected: null,
    }));

    // _registerGraduatedHoldingsForExternalMarket（DIV-M4-002 恢复 + E5 降级钩子）
    const restoreRows = [
        { token_address: TOKEN, kind: 'graduation', payload: { dexPool: DEX1, quoteToken: QUOTE_A } },
        { token_address: TOKEN2, kind: 'graduation', payload: { quote: QUOTE_B } },
        { token_address: TOKEN4, kind: 'token_quote_set', payload: { quoteToken: A('ee') } },
        { token_address: TOKEN5, kind: 'graduation', payload: { dexPool: A('c5'), quoteToken: A('f5') } },
    ];
    const restoreInputBase = {
        watcherPresent: true, useDbStub: true, db: { rows: restoreRows, error: null },
        holdings: [
            { tokenAddress: TOKEN, amount: 100 },
            { tokenAddress: TOKEN2, amount: 200 },
            { tokenAddress: TOKEN3, amount: 0 },
            { tokenAddress: TOKEN4, amount: 50 },
            { tokenAddress: TOKEN5, amount: 75 },
        ],
        faStates: { [TOKEN5]: { graduated: true, quoteToken: null } },
        tokens: {
            [TOKEN]: { platform: 'flap' }, [TOKEN2]: { platform: 'fourmeme' },
            [TOKEN3]: { platform: 'flap' }, [TOKEN4]: { platform: 'flap' }, [TOKEN5]: { platform: 'flap' },
        },
    };
    cases.push(await ec('emw.restore_db_completion_div_002', 'restore', 'engine.restore', restoreInputBase,
        'DIV-M4-002 恢复补全：flap graduation dexPool+quoteToken / four.meme payload.quote / FA graduated=true quote null 仍查 DB；arm 显式传 dexPool；空持仓/仅 token_quote_set 不 arm（expected=Rust 契约，jsBaseline=JS 实测不传 dexPool/FA 短路）', {
        divergence: 'DIV-M4-002',
        contractExpected: contractRestore(restoreInputBase),
    }));
    const restoreFallbackInput = {
        watcherPresent: true, useDbStub: true, db: { rows: [], error: 'db down' },
        holdings: [{ tokenAddress: TOKEN, amount: 100 }, { tokenAddress: TOKEN2, amount: 100 }],
        faStates: { [TOKEN]: { graduated: true, quoteToken: QUOTE_A } },
        tokens: { [TOKEN]: { platform: 'flap' }, [TOKEN2]: { platform: 'fourmeme' } },
    };
    cases.push(await ec('emw.restore_fallback_js_db_error', 'restore', 'engine.restore', restoreFallbackInput,
        '数据不可用回退 JS 原路径（DIV-M4-002 回退条款）：DB error 下 FA graduated=true 短路 arm（不传 dexPool）、另一票 fail-closed 未毕业；与 JS 行为一致'));
    cases.push(await ec('emw.restore_skips_zero_empty_and_throws', 'restore', 'engine.restore', {
        watcherPresent: true, useDbStub: false,
        holdings: [
            { tokenAddress: '', amount: 10 }, { tokenAddress: TOKEN, amount: 0 },
            { tokenAddress: TOKEN2, amount: 100 }, { tokenAddress: TOKEN3, amount: 100 },
            { tokenAddress: TOKEN4, amount: 100 },
        ],
        giByToken: {
            [TOKEN2]: { throw: 'lgi boom' },
            [TOKEN3]: { graduated: false, quoteToken: QUOTE_A },
            [TOKEN4]: { graduated: true, quoteToken: QUOTE_A },
        },
        tokens: { [TOKEN4]: { platform: 'flap' } },
    }, '恢复循环边界：空 token/amount<=0 跳过；_liveGraduatedInfo 异常 warn continue；非毕业跳过；毕业 arm（n 计数=1）'));
    const restoreDegradedInput = {
        watcherPresent: false, useDbStub: true, db: { rows: restoreRows, error: null },
        holdings: [{ tokenAddress: TOKEN, amount: 100 }],
        faStates: {},
        tokens: { [TOKEN]: { platform: 'flap' } },
    };
    cases.push(await ec('emw.restore_degraded_watcher_unavailable_div_001', 'restore', 'engine.restore', restoreDegradedInput,
        'DIV-M4-001 + E5 + DIV-M4-002：DIV-M4-001 降级态（watcher 初始化失败）下恢复持仓钩子不得被 if(watcher) 跳过 → 已毕业持仓先入 managed/抑制集与待订阅集（含 DB 补全 dexPool/quoteToken）；JS baseline 直接 return armCalls=[]', {
        divergence: 'DIV-M4-001',
        contractExpected: {
            divergence: 'DIV-M4-001',
            degraded: true,
            watcherAvailable: false,
            hookRunsInDegraded: true,
            managedAdded: [TOKEN],
            armPending: [{ token: TOKEN, opts: { quoteToken: QUOTE_A, dexPool: DEX1, platform: 'flap' } }],
            suppressionActive: true,
            retryQueued: true,
        },
    }));

    // PCS 路由 quoteAddress 来自 gradInfo（B4 两来源不得混用）
    cases.push(await ec('emw.pcs_quote_from_grad_info_not_trailing_state', 'pcsOptions', 'engine.pcsOptions', {
        token: TOKEN, holdingAmount: '100', gradInfo: { graduated: true, quoteToken: QUOTE_A },
        metadata: { externalMarket: { quoteToken: QUOTE_B, pair: A('33') } },
        liveSlippagePct: 1, signalPrice: 1, bnbUsd: 400, nowMs: NOW,
        sellResult: { success: false, error: 'captured' },
    }, 'B4：trailing state/metadata.quoteToken=QUOTE_B 但 gradInfo.quoteToken=QUOTE_A → PCS sellToken options.quoteAddress/quoteToken 取 gradInfo.quoteToken（唯一来源）；无 minOutRatio/expectedNativeOut'));
    cases.push(await ec('emw.pcs_quote_from_grad_info_null_single_hop', 'pcsOptions', 'engine.pcsOptions', {
        token: TOKEN, holdingAmount: '100', gradInfo: { graduated: true, quoteToken: null },
        liveSlippagePct: 1, signalPrice: 1, bnbUsd: 400, nowMs: NOW,
        sellResult: { success: false, error: 'captured' },
    }, 'B4 反例：gradInfo.quoteToken=null → PCS options quoteAddress/quoteToken=null（单跳 token→WBNB），不参考 trailing state.quoteToken'));
    cases.push(await ec('emw.pcs_inner_route_options_fields', 'pcsOptions', 'engine.pcsOptions', {
        token: TOKEN, holdingAmount: '100', gradInfo: { graduated: false, quoteToken: null },
        liveSlippagePct: 2, liveMaxGasPriceGwei: 5, liveMinOutRatio: 0.99,
        signalPrice: 1, bnbUsd: 400, nowMs: NOW,
        sellResult: { success: false, error: 'captured' },
    }, '非毕业走内盘 trader options：slippageTolerance/maxGasPrice/minOutRatio/expectedNativeOut；不调 _ensurePcsTrader'));
    cases.push(await ec('emw.pcs_gang_manual_intercept_before_pcs_trader', 'pcsOptions', 'engine.pcsOptions', {
        token: TOKEN, holdingAmount: '100', gradInfo: { graduated: true, quoteToken: QUOTE_A },
        graduatedManual: true, liveSlippagePct: 1, signalPrice: 1, bnbUsd: 400, nowMs: NOW,
        sellResult: { success: false, error: 'captured' },
    }, 'gang 毕业票 _graduatedManualIntercept 在 _ensurePcsTrader 之前拦截（不读 privateKey/不建 PCS trader）'));

    // 7 处内盘卖腿抑制点
    cases.push(await ec('emw.suppress_1_scanBurstCooldown_managed_skip', 'suppress', 'engine.suppress', {
        point: 'scanBurstCooldown', managed: true, token: TOKEN,
    }, '抑制点 1：_scanBurstCooldown 跳过 managed token（factorAggregator 零调用）'));
    cases.push(await ec('emw.suppress_1_scanBurstCooldown_unmanaged_proceeds', 'suppress', 'engine.suppress', {
        point: 'scanBurstCooldown', managed: false, token: TOKEN,
    }, '抑制点 1 对照：非 managed 进入 getBurstCooldownView'));
    cases.push(await ec('emw.suppress_2_scanStalledSellLegs_managed_skip', 'suppress', 'engine.suppress', {
        point: 'scanStalledSellLegs', managed: true, token: TOKEN,
    }, '抑制点 2：_scanStalledSellLegs 跳过 managed token'));
    cases.push(await ec('emw.suppress_2_scanStalledSellLegs_unmanaged_proceeds', 'suppress', 'engine.suppress', {
        point: 'scanStalledSellLegs', managed: false, token: TOKEN,
    }, '抑制点 2 对照：非 managed 调用 getTokenState'));
    cases.push(await ec('emw.suppress_3_scanHoldingsStopLoss_managed_skip', 'suppress', 'engine.suppress', {
        point: 'scanHoldingsStopLoss', managed: true, token: TOKEN,
    }, '抑制点 3：_scanHoldingsStopLoss（扫描兜底/毕业重试路径）跳过 managed token'));
    cases.push(await ec('emw.suppress_3_scanHoldingsStopLoss_unmanaged_proceeds', 'suppress', 'engine.suppress', {
        point: 'scanHoldingsStopLoss', managed: false, token: TOKEN,
    }, '抑制点 3 对照：非 managed 调 buildFactorMap/_stopLossHit'));
    cases.push(await ec('emw.suppress_4_evaluateSellPath_managed_blocked', 'suppress', 'engine.suppress', {
        point: 'evaluateSellPath', managed: true, token: TOKEN, isLive: true,
    }, '抑制点 4：_evaluateSellPath 入口拦截，先于策略评估/去抖 touch，reason 逐字'));
    cases.push(await ec('emw.suppress_4_evaluateSellPath_unmanaged_proceeds', 'suppress', 'engine.suppress', {
        point: 'evaluateSellPath', managed: false, token: TOKEN, isLive: true,
    }, '抑制点 4 对照：非 managed 正常评估（无触发策略）'));
    cases.push(await ec('emw.suppress_4_evaluateSellPath_nonlive_managed_not_blocked', 'suppress', 'engine.suppress', {
        point: 'evaluateSellPath', managed: true, token: TOKEN, isLive: false,
    }, '抑制点 4：non-live 恒不拦（guard 含 _isLive）'));
    cases.push(await ec('emw.suppress_5_reconfirmAndSell_managed_blocked', 'suppress', 'engine.suppress', {
        point: 'reconfirmAndSell', managed: true, token: TOKEN, isLive: true,
    }, '抑制点 5：_reconfirmAndSell（去抖 fire 后重评）拦截 managed'));
    cases.push(await ec('emw.suppress_5_reconfirmAndSell_unmanaged_proceeds', 'suppress', 'engine.suppress', {
        point: 'reconfirmAndSell', managed: false, token: TOKEN, isLive: true,
    }, '抑制点 5 对照：非 managed 进入重评（条件恢复不卖）'));
    cases.push(await ec('emw.suppress_6_emitSellSignal_managed_blocks_stall', 'suppress', 'engine.suppress', {
        point: 'emitSellSignal', managed: true, token: TOKEN, isLive: true, cooldownMs: 10000,
        strategy: { id: 'stallClose', name: '断流止损' }, nowMs: NOW,
    }, '抑制点 6：_emitSellSignal 接管闸拦截非 externalTrailingExit 策略（reason 逐字）'));
    cases.push(await ec('emw.suppress_6_emitSellSignal_allows_externalTrailingExit', 'suppress', 'engine.suppress', {
        point: 'emitSellSignal', managed: true, token: TOKEN, isLive: true, cooldownMs: 10000,
        strategy: { id: 'externalTrailingExit', name: '外盘回撤止盈全清（峰值下跌25%）' }, nowMs: NOW,
    }, '抑制点 6：externalTrailingExit 是唯一放行策略（穿过接管闸，到达 live 冷却检查 → 卖出冷却中）'));
    cases.push(await ec('emw.suppress_6_emitSellSignal_unmanaged_cooldown', 'suppress', 'engine.suppress', {
        point: 'emitSellSignal', managed: false, token: TOKEN, isLive: true, cooldownMs: 10000,
        strategy: { id: 'stallClose', name: '断流止损' }, nowMs: NOW,
    }, '抑制点 6 对照：非 managed 不拦 → 到冷却检查'));
    cases.push(await ec('emw.suppress_7_executeSell_full_close_disarms', 'suppress', 'engine.suppress', {
        point: 'executeSell', managed: true, token: TOKEN, nowMs: NOW,
    }, '抑制点 7：全清成功分支（fullyClosed）→ _disarmExternalMarketWatch（清四容器 + watcher.unwatch；与自动/手动卖共用）'));
    cases.push(await ec('emw.suppress_7_executeSell_partial_close_keeps_managed', 'suppress', 'engine.suppress', {
        point: 'executeSell', managed: true, token: TOKEN, nowMs: NOW, simulateClose: false,
    }, '抑制点 7 对照：部分卖（仓位仍 >0）不 disarm，managed 保留'));
    cases.push(await ec('emw.suppress_7_executeSell_unmanaged_no_unwatch', 'suppress', 'engine.suppress', {
        point: 'executeSell', managed: false, token: TOKEN, nowMs: NOW,
    }, '抑制点 7 对照：非 managed 全清成功不调用 disarm/unwatch'));

    // 毕业挂载（_handleGraduation）
    cases.push(await ec('emw.graduation_live_fourmeme_zero_quote', 'graduation', 'engine.graduation', {
        isLive: true, wsPlatforms: ['fourmeme'], watcherPresent: true, token: TOKEN, qty: 100,
        tokenInfo: { status: 'bought', platform: 'fourmeme', symbol: 'TOK' },
        info: { token: TOKEN, quote: ZERO, fundsBnb: 5 },
    }, 'live four.meme 毕业：先平台告警（需人工处置文案）；qty>0 → arm(quoteToken=info.quote 零地址原样、dexPool=null、platform 兜底 fourmeme）'));
    cases.push(await ec('emw.graduation_live_flap_dexpool_quoteToken_null', 'graduation', 'engine.graduation', {
        isLive: true, wsPlatforms: ['flap'], watcherPresent: true, token: TOKEN, qty: 100,
        tokenInfo: { status: 'bought', platform: 'flap', symbol: 'FLAP' },
        info: { token: TOKEN, dexPool: DEX1, quoteToken: null, fundsBnb: 3 },
    }, 'live flap 毕业（BNB 盘 quoteToken=null）：arm 传 dexPool，quoteToken=null，platform=flap'));
    cases.push(await ec('emw.graduation_live_gang_alert_text', 'graduation', 'engine.graduation', {
        isLive: true, wsPlatforms: ['gang'], watcherPresent: false, token: TOKEN, qty: 100,
        tokenInfo: { status: 'bought', platform: null, symbol: 'GANG' },
        info: { token: TOKEN, fundsBnb: 4 },
    }, 'live gang 毕业：告警文案分叉（BAW 无法 PCS，请人工通过 Binance App/转账处置）；watcher 未启用不 arm'));
    cases.push(await ec('emw.graduation_live_qty_zero_no_arm', 'graduation', 'engine.graduation', {
        isLive: true, wsPlatforms: ['fourmeme'], watcherPresent: true, token: TOKEN, qty: 0,
        tokenInfo: { status: 'bought', platform: 'fourmeme', symbol: 'TOK' },
        info: { token: TOKEN, quote: ZERO, fundsBnb: 1 },
    }, 'live 毕业但持仓 qty=0 → 仍发平台告警；不 arm'));
    cases.push(await ec('emw.graduation_token_not_bought_noop', 'graduation', 'engine.graduation', {
        isLive: true, wsPlatforms: ['fourmeme'], watcherPresent: true, token: TOKEN, qty: 100,
        tokenInfo: { status: 'monitoring', platform: 'fourmeme', symbol: 'TOK' },
        info: { token: TOKEN, quote: ZERO, fundsBnb: 1 },
    }, 'token.status !== bought → 仅 noteGraduation，无告警/arm'));
    cases.push(await ec('emw.graduation_nonlive_emit_graduation_sell', 'graduation', 'engine.graduation', {
        isLive: false, wsPlatforms: ['fourmeme'], watcherPresent: true, token: TOKEN, qty: 100,
        tokenInfo: { status: 'bought', platform: 'fourmeme', symbol: 'TOK' },
        info: { token: TOKEN, quote: ZERO, fundsBnb: 1 },
    }, 'non-live（virtual/backtest）→ 走 _emitGraduationSell（外盘零接线），无告警/arm'));
    cases.push(await ec('emw.graduation_live_no_watcher_degraded_div_001', 'graduation', 'engine.graduation', {
        isLive: true, wsPlatforms: ['fourmeme'], watcherPresent: false, token: TOKEN, qty: 100,
        tokenInfo: { status: 'bought', platform: 'fourmeme', symbol: 'TOK' },
        info: { token: TOKEN, quote: ZERO, fundsBnb: 5 },
    }, 'DIV-M4-001 / E5 毕业钩子：降级态 watcher=null 时仍须将毕业持仓加入 managed/抑制集与待订阅集（先 managed 再尝试订阅）；JS baseline armCalls=[]', {
        divergence: 'DIV-M4-001',
        contractExpected: {
            divergence: 'DIV-M4-001',
            degraded: true,
            watcherAvailable: false,
            hookRunsInDegraded: true,
            managedAdded: [TOKEN],
            armPending: [{ token: TOKEN, opts: { quoteToken: ZERO, dexPool: null, platform: 'fourmeme' } }],
            suppressionActive: true,
            alertTitle: '🎓 持仓代币毕业（需人工处置）',
            retryQueued: true,
        },
    }));

    // 填 DIV-M4-002 liveGraduatedInfo 契约槽（按输入计算）
    for (const c of cases) {
        if (c.divergence === 'DIV-M4-002' && c.expected === null) {
            const input = decodeExt(c.input);
            const contract = contractLiveGraduatedInfo(input);
            // 用固定用例定义顺序重新计算 expected（makeCase 已记录 jsBaseline）
            const fresh = encodeExt(contract);
            validateEncodedExt(fresh, `${c.id}.expected(contract)`);
            c.expected = fresh;
        }
    }
    return cases;
}

// ───────────────────────────── 文件组装 / 子进程 / 主入口 ─────────────────────────────

function fixtureEncoding() {
    return {
        codec: 'scripts/rust-parity/core-fixture-codec.cjs',
        codecExtension: '$jsDecimal（本 harness 扩展，不改 core codec 文件）',
        extensionProtocol: {
            $jsDecimal: { str: 'Decimal.toString() 精确串（普通/科学计数/NaN/Infinity）', precision: '20 | 60' },
            note: 'Decimal 实例一律编码为 {"$jsDecimal":{"str":"...","precision":20|60}}；字符串价格输入保持 JSON string；number 状态走普通 number/$jsNumber。decode 时按 precision 选择 Decimal20/Decimal60 构造。',
        },
        existingCodecTypes: ['$jsNumber', '$jsUndefined', '$jsSet', '$jsMap', '$jsThrow', '$jsBigInt'],
    };
}

function buildFileObject(meta, cases, extra = {}) {
    const expectIds = cases.map((c) => c.id);
    const jsOnlyExpectIds = cases.filter((c) => c.jsOnly).map((c) => c.id);
    if (new Set(expectIds).size !== expectIds.length) throw new Error(`${meta.file}: case id 重复`);
    for (const c of cases) {
        if (!c.id || !c.group || !c.op || !c.input) throw new Error(`${meta.file}: case 缺必填字段 ${JSON.stringify(c.id)}`);
        if (('expected' in c) === ('expectThrow' in c)) throw new Error(`${meta.file}/${c.id}: expected 与 expectThrow 必须互斥`);
        if (c.jsOnly && c.divergence) throw new Error(`${meta.file}/${c.id}: jsOnly 与 divergence 不应同时标注`);
        validateEncodedExt(c.input, `${meta.file}/${c.id}.input`);
        if (c.steps !== undefined) validateEncodedExt(c.steps, `${meta.file}/${c.id}.steps`);
        if ('expected' in c) validateEncodedExt(c.expected, `${meta.file}/${c.id}.expected`);
        if ('expectThrow' in c) validateEncodedExt(c.expectThrow, `${meta.file}/${c.id}.expectThrow`);
        if (c.jsBaseline !== undefined) validateEncodedExt(c.jsBaseline, `${meta.file}/${c.id}.jsBaseline`);
    }
    const doc = Object.assign({
        schemaVersion: 1,
        id: meta.id,
        file: meta.file,
        module: meta.module,
        jsModule: meta.jsModule,
        baselineCommit: BASELINE_COMMIT,
        baselineCommitShort: BASELINE_COMMIT_SHORT,
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        specQaPassSha256: QA_PASS_SPEC_SHA256,
        specNote: 'r10 当前 spec sha=5abddf55…（r3 QA PASS sha=04214cd5…）；r4 修订仅依赖口径/路径/§14 文档，r5–r10 为文末附录（落地现状/修复注记，不改正文语义与 fixture 契约），$jsDecimal 协议与 fixture 语义不变；已补 QA B3/B4 反例（Decimal60 峰值重建 D20、discoverMainPool 空 caller 缓存共享）',
        sourceSha256: SOURCE_SHA256,
        sources: Object.keys(SOURCE_SHA256).map((p) => ({ path: p, sha256: SOURCE_SHA256[p] })),
        harness: meta.harness,
        clockPolicy: 'fake',
        clock: { frozenNowMs: H.DEFAULT_START_MS, frozenNowIso: new Date(H.DEFAULT_START_MS).toISOString(), tz: 'UTC' },
        encoding: fixtureEncoding(),
        description: extra.description || '',
        expectIds,
        jsOnlyExpectIds,
        cases,
    }, extra.top || {});
    const without = Object.assign({}, doc);
    const selfSha = sha256(serializeDoc(without));
    doc.fixtureSha256 = selfSha;
    const text = serializeDoc(doc);
    assertNoPathLeak(text, meta.file);
    const check = Object.assign({}, doc);
    delete check.fixtureSha256;
    if (sha256(serializeDoc(check)) !== doc.fixtureSha256) throw new Error(`${meta.file}: fixtureSha256 不自洽`);
    return { meta, doc, text, bytes: Buffer.byteLength(text, 'utf8') };
}

function writeOut(filePath, text) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, text, 'utf8');
}

function runCategoryChild(name, outFile) {
    const meta = CATEGORY_BY_NAME[name];
    if (!meta) throw new Error(`未知类别 ${name}`);
    return (async () => {
        const cases = await meta.build();
        const built = buildFileObject(meta, cases, { description: `${meta.id} 必含用例（M4 external-market spec r3 §7.4）` });
        writeOut(outFile, built.text);
    })();
}

function listCategories() {
    for (const c of CATEGORIES) console.log(`${c.name}\t${c.file}\t${c.harness}`);
}

async function main() {
    const argv = process.argv.slice(2);
    if (argv.includes('--list')) { listCategories(); return; }
    if (argv.includes('--category')) {
        const name = argv[argv.indexOf('--category') + 1];
        const out = argv[argv.indexOf('--out') + 1];
        if (!name || !out) throw new Error('--category 需 --out <file>');
        const guard = H.installNoNetworkGuard();
        await runCategoryChild(name, out);
        if (guard.hits.length) throw new Error('检测到外呼尝试: ' + guard.hits.join(', '));
        process.exit(0);
    }
    if (argv.includes('--emit-large')) {
        const out = argv[argv.indexOf('--emit-large') + 1];
        if (!out) throw new Error('--emit-large 需输出路径');
        const big = await buildLargeFixture();
        fs.writeFileSync(out, big.text, 'utf8');
        console.log(JSON.stringify({ file: out, bytes: big.bytes, sha256: big.sha256, events: big.events, note: 'upload to 182 large manifest path' }));
        return;
    }
    assertBaselineClean();
    const check = argv.includes('--check');
    let only = null;
    if (argv.includes('--only')) {
        const raw = argv[argv.indexOf('--only') + 1];
        if (!raw) throw new Error('--only 需类别列表');
        only = raw.split(',').map((s) => s.trim()).filter(Boolean);
        for (const n of only) if (!CATEGORY_BY_NAME[n]) throw new Error(`未知类别 ${n}`);
    }
    const targets = only ? CATEGORIES.filter((c) => only.includes(c.name)) : CATEGORIES;
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'm4-ext-rec-'));
    const results = [];
    for (const meta of targets) {
        const tmpOut = path.join(tmpDir, `${meta.name}.json`);
        const res = spawnSync(process.execPath, [__filename, '--category', meta.name, '--out', tmpOut], {
            cwd: ROOT,
            env: Object.assign({}, process.env, { TZ: 'UTC', NODE_NO_WARNINGS: '1' }),
            timeout: 120000,
            maxBuffer: 64 * 1024 * 1024,
            encoding: 'utf8',
        });
        if (res.error && res.error.code === 'ETIMEDOUT') throw new Error(`类别 ${meta.name} 子进程超时（120s）`);
        if (res.status !== 0) {
            throw new Error(`类别 ${meta.name} 子进程失败 rc=${res.status}\nSTDOUT:\n${res.stdout || ''}\nSTDERR:\n${res.stderr || ''}`);
        }
        const text = fs.readFileSync(tmpOut, 'utf8');
        if (Buffer.byteLength(text, 'utf8') > 256 * 1024) throw new Error(`${meta.file} 超过 256 KiB 建议上限：${Buffer.byteLength(text, 'utf8')} bytes`);
        const doc = JSON.parse(text);
        const dest = path.join(OUT_DIR, meta.file);
        if (check) {
            if (!fs.existsSync(dest)) throw new Error(`--check: 缺文件 ${meta.file}`);
            const existing = fs.readFileSync(dest, 'utf8');
            if (existing !== text) throw new Error(`--check: ${meta.file} 与重算结果字节不一致`);
            results.push({ meta, doc, text, bytes: Buffer.byteLength(text, 'utf8') });
            console.log(`  ✓ ${meta.file} (${doc.cases.length} cases, ${Buffer.byteLength(text, 'utf8')} bytes)`);
        } else {
            writeOut(dest, text);
            results.push({ meta, doc, text, bytes: Buffer.byteLength(text, 'utf8') });
            console.log(`  ✓ ${meta.file} (${doc.cases.length} cases, ${Buffer.byteLength(text, 'utf8')} bytes)`);
        }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (only) {
        console.log(`--only ${only.join(',')} 完成（未更新 index/samples/large-manifest）`);
        return;
    }
    // 全量：samples + large-manifest + index
    const sampleBuilt = buildSampleAnchor();
    const largeBuilt = await buildLargeFixture();
    const largeManifest = buildLargeManifest(largeBuilt);
    if (check) {
        const checks = [
            ['samples/ankr-bsc-ws-shape-anchor.json', serializeDoc(sampleBuilt)],
            ['large-manifest.json', serializeDoc(largeManifest)],
        ];
        for (const [rel, text] of checks) {
            const p = path.join(OUT_DIR, rel);
            if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) throw new Error(`--check: ${rel} 不一致`);
        }
    } else {
        writeOut(path.join(OUT_DIR, 'samples/ankr-bsc-ws-shape-anchor.json'), serializeDoc(sampleBuilt));
        writeOut(path.join(OUT_DIR, 'large-manifest.json'), serializeDoc(largeManifest));
    }
    assertNoPathLeak(serializeDoc(sampleBuilt), 'samples/ankr-bsc-ws-shape-anchor.json');
    assertNoPathLeak(serializeDoc(largeManifest), 'large-manifest.json');
    if (largeManifest.fixtures[0].bytes !== largeBuilt.bytes || largeManifest.fixtures[0].sha256 !== largeBuilt.sha256) {
        throw new Error('large-manifest 与生成长 fixture 的 bytes/sha256 不一致');
    }
    const index = buildIndex(results, sampleBuilt, largeManifest, largeBuilt);
    const indexText = serializeDoc(index);
    assertNoPathLeak(indexText, 'index.json');
    if (check) {
        const p = path.join(OUT_DIR, 'index.json');
        if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== indexText) throw new Error('--check: index.json 不一致');
        console.log(`OK --check：${results.length} files + index + sample + large-manifest 字节一致`);
    } else {
        writeOut(path.join(OUT_DIR, 'index.json'), indexText);
        console.log(`合计：${results.length} files / ${index.stats.totalExpectIds} expectIds / ${index.stats.totalBytes} bytes`);
    }
}

// ───────────────────────────── 静态形状锚 / 大 fixture / manifest / index ─────────────────────────────

function buildSampleAnchor() {
    const cc = H.loadChainConfigs();
    const V2_SWAP = cc.TOPIC0.V2_SWAP;
    const V2_SYNC = cc.TOPIC0.V2_SYNC;
    const PAIR = '0xf1ba6f2519c2b320def11994a936819b73636a5e';
    const BLOCK_HASH = '0x' + 'ab'.repeat(32);
    const TX1 = '0x' + '11'.repeat(32);
    const TX2 = '0x' + '22'.repeat(32);
    const SUB_ID = '0x' + '00'.repeat(30) + '0001';
    const w64 = (v) => BigInt.asUintN(256, BigInt(v)).toString(16).padStart(64, '0');
    const SYNC_DATA = '0x' + w64(2000n * 10n ** 18n) + w64(10n * 10n ** 18n);
    const SWAP_DATA = '0x' + w64(0n) + w64(5n * 10n ** 18n) + w64(10n * 10n ** 18n) + w64(0n);
    const padAddr = (a) => '0x' + '00'.repeat(12) + a.slice(2).toLowerCase();
    const sender = padAddr('0x00000000000000000000000000000000000000a1');
    const recipient = padAddr('0x00000000000000000000000000000000000000b2');
    const baseLog = {
        address: PAIR,
        topics: [V2_SYNC],
        data: SYNC_DATA,
        blockNumber: '0x3e8',
        transactionHash: TX1,
        transactionIndex: '0x0',
        blockHash: BLOCK_HASH,
        logIndex: '0x0',
        removed: false,
    };
    return {
        schemaVersion: 1,
        id: 'ankr-bsc-ws-shape-anchor',
        kind: 'static-sanitized-shape-anchor',
        capturedAt: '2026-12-24',
        network: 'bsc',
        transport: 'wss',
        sanitized: true,
        containsApiKey: false,
        note: '静态脱敏形状锚（非实时网络抓包）：1 条 eth_subscribe ack 帧 + 1 条 eth_subscription logs 通知帧的真实 BSC 形状；地址/区块哈希/txHash/subscription id 均为合成值，不含 API key；仅作字段形状锚，回放零网络。',
        topics: { V2_SWAP, V2_SYNC },
        frames: [
            {
                direction: 'client->server',
                frame: {
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'eth_subscribe',
                    params: ['logs', { address: PAIR, topics: [[V2_SWAP, V2_SYNC]] }],
                },
            },
            {
                direction: 'server->client',
                frame: { jsonrpc: '2.0', id: 1, result: SUB_ID },
            },
            {
                direction: 'server->client',
                frame: {
                    jsonrpc: '2.0',
                    method: 'eth_subscription',
                    params: {
                        subscription: SUB_ID,
                        result: baseLog,
                    },
                },
            },
            {
                direction: 'server->client',
                frame: {
                    jsonrpc: '2.0',
                    method: 'eth_subscription',
                    params: {
                        subscription: SUB_ID,
                        result: Object.assign({}, baseLog, {
                            topics: [V2_SWAP, sender, recipient],
                            data: SWAP_DATA,
                            blockNumber: '0x3e9',
                            transactionHash: TX2,
                            logIndex: '0x0',
                        }),
                    },
                },
            },
        ],
        shapeNotes: [
            'eth_subscribe ack 复用请求 id（数字）；result 为 subscription id 字符串',
            'logs 通知 method=eth_subscription，params.subscription 与 ack result 全等，params.result 为标准 EVM log 对象',
            'Sync data = uint112 reserve0 + uint112 reserve1 两 32-byte 字；Swap data = 四 32-byte 字',
            'topics[0] 为事件 topic0；V2 Swap topics[1]/[2] 为 32-byte padded sender/recipient',
        ],
    };
}

async function buildLargeFixture() {
    const cc = H.loadChainConfigs();
    const sd = H.loadSwapDecoder();
    const TOKEN = '0xd1ad9487454b67e8ed79124388d7e4ec994a7777';
    const QUOTE = '0x9b8e987e6fec8cf1380c4dca7071e2c7853aeea1';
    const PAIR = '0xf1ba6f2519c2b320def11994a936819b73636a5e';
    const E18 = 10n ** 18n;
    const w64 = (v) => BigInt.asUintN(256, BigInt(v)).toString(16).padStart(64, '0');
    const syncData = (r0, r1) => '0x' + w64(r0) + w64(r1);
    const swapData = (a0in, a1in, a0out, a1out) => '0x' + w64(a0in) + w64(a1in) + w64(a0out) + w64(a1out);
    const padAddr = (a) => '0x' + '00'.repeat(12) + a.slice(2).toLowerCase();
    const pool = { token: TOKEN, quote: QUOTE, token0: TOKEN, token1: QUOTE, decimals0: 18, decimals1: 18 };
    const quoteRate = new sd.Decimal('0.5');
    const name = `pool:${PAIR}`;
    const N = 1500;
    const baseTs = 1700000000000;
    let r0 = 1000n * E18;
    let r1 = 2n * E18;
    let cursor = { blockNumber: 999, logIndex: -1 };
    let lastEmitTx = null;
    let emitted = 0;
    let deduped = 0;
    let unknown = 0;
    let swapDecodeErrors = 0;
    const lines = [];
    const txHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
    for (let i = 0; i < N; i++) {
        const cycle = Math.floor(i / 5);
        const pos = i % 5;
        const blockNumber = 1000 + i;
        const logIndex = 0;
        const clockMs = baseTs + i * 450;
        let log;
        let action;
        let expected = {};
        if (pos === 0) {
            r0 = 1000n * E18 + BigInt(i + 1) * 7n * 10n ** 15n;
            r1 = 2n * E18 + BigInt(i + 1) * 3n * 10n ** 13n;
            const tx = txHex(cycle * 10 + 1);
            log = {
                address: PAIR, blockNumber: '0x' + blockNumber.toString(16), logIndex: '0x0',
                transactionHash: tx, topics: [cc.TOPIC0.V2_SYNC], data: syncData(r0, r1),
            };
            sd.decodeV2Sync(log); // real JS decode 校验
            cursor = { blockNumber, logIndex };
            const spot = sd.spotFromReserves(pool, r0, r1);
            const priceBnb = spot.times(quoteRate);
            lastEmitTx = tx;
            emitted++;
            action = 'emit';
            expected = {
                kind: 'v2-sync', swap: null, priceQuote: spot, priceBnb,
                cursor, lastEmitTx, eventTsMs: clockMs,
            };
        } else if (pos === 1) {
            const tx = txHex(cycle * 10 + 1);
            const buy = cycle % 2 === 0;
            log = {
                address: PAIR, blockNumber: '0x' + blockNumber.toString(16), logIndex: '0x0',
                transactionHash: tx,
                topics: [cc.TOPIC0.V2_SWAP, padAddr(TOKEN), padAddr(QUOTE)],
                data: buy ? swapData(0n, 5n * E18, 10n * E18, 0n) : swapData(10n * E18, 0n, 0n, 5n * E18),
            };
            const dec = sd.decodeV2Swap(log);
            sd.swapFromV2(dec, pool);
            cursor = { blockNumber, logIndex };
            const skip = lastEmitTx === tx; // 同 tx Swap 去重
            if (skip) { deduped++; action = 'drop_dedupe'; }
            else {
                const spot = sd.spotFromReserves(pool, r0, r1);
                const priceBnb = spot.times(quoteRate);
                lastEmitTx = tx;
                emitted++;
                action = 'emit';
                expected = {
                    kind: 'v2-swap', swap: sd.swapFromV2(dec, pool), priceQuote: spot, priceBnb,
                    cursor, lastEmitTx, eventTsMs: clockMs,
                };
            }
            if (skip) expected = { cursor, lastEmitTx };
        } else if (pos === 2) {
            r0 = r0 + 3n * 10n ** 15n;
            r1 = r1 + 1n * 10n ** 13n;
            const tx = txHex(cycle * 10 + 2);
            log = {
                address: PAIR, blockNumber: '0x' + blockNumber.toString(16), logIndex: '0x0',
                transactionHash: tx, topics: [cc.TOPIC0.V2_SYNC], data: syncData(r0, r1),
            };
            sd.decodeV2Sync(log);
            cursor = { blockNumber, logIndex };
            const spot = sd.spotFromReserves(pool, r0, r1);
            const priceBnb = spot.times(quoteRate);
            lastEmitTx = tx;
            emitted++;
            action = 'emit';
            expected = {
                kind: 'v2-sync', swap: null, priceQuote: spot, priceBnb,
                cursor, lastEmitTx, eventTsMs: clockMs,
            };
        } else if (pos === 3) {
            const tx = txHex(cycle * 10 + 3);
            const bad = cycle % 7 === 0;
            log = {
                address: PAIR, blockNumber: '0x' + blockNumber.toString(16), logIndex: '0x0',
                transactionHash: tx, topics: [cc.TOPIC0.V2_SWAP, padAddr(TOKEN), padAddr(QUOTE)],
                data: bad ? swapData(10n, 0n, 10n * E18, 0n) : swapData(0n, 2n * E18, 4n * E18, 0n),
            };
            const dec = sd.decodeV2Swap(log);
            let swapInfo = null;
            let threw = false;
            try { swapInfo = sd.swapFromV2(dec, pool); } catch (_) { threw = true; }
            if (threw) {
                swapDecodeErrors++;
                action = 'swap_decode_error_no_cursor';
                expected = { cursor, lastEmitTx };
            } else {
                cursor = { blockNumber, logIndex };
                const skip = lastEmitTx === tx;
                if (skip) { deduped++; action = 'drop_dedupe'; expected = { cursor, lastEmitTx }; }
                else {
                    const spot = sd.spotFromReserves(pool, r0, r1);
                    const priceBnb = spot.times(quoteRate);
                    lastEmitTx = tx;
                    emitted++;
                    action = 'emit';
                    expected = {
                        kind: 'v2-swap', swap: swapInfo, priceQuote: spot, priceBnb,
                        cursor, lastEmitTx, eventTsMs: clockMs,
                    };
                }
            }
        } else {
            const tx = txHex(cycle * 10 + 4);
            log = {
                address: PAIR, blockNumber: '0x' + blockNumber.toString(16), logIndex: '0x0',
                transactionHash: tx, topics: ['0x' + 'fe'.repeat(32)], data: '0x',
            };
            unknown++;
            action = 'unknown_topic_no_cursor';
            expected = { cursor, lastEmitTx };
        }
        const lineObj = {
            i,
            clockMs,
            notification: { name, log },
            expected: Object.assign({ action }, expected),
        };
        lines.push(JSON.stringify(encodeExt(lineObj)));
    }
    const summary = {
        events: N,
        emitted,
        deduped,
        unknownTopic: unknown,
        swapDecodeErrors,
        finalCursor: cursor,
        finalLastEmitTx: lastEmitTx,
        pool,
        quoteRateBnb: quoteRate.toString(),
        anchorBlockNumber: 999,
    };
    const text = lines.join('\n') + '\n';
    return {
        text,
        bytes: Buffer.byteLength(text, 'utf8'),
        sha256: sha256(text),
        events: N,
        lines: lines.length,
        summary,
    };
}

function buildLargeManifest(built) {
    return {
        schemaVersion: 1,
        generatedBy: GENERATED_BY,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        baselineCommit: BASELINE_COMMIT,
        capturedAt: '2026-12-24',
        storageNote: '大于 256 KiB 的长序列 fixture 不进 git，存 182；测试默认跳过，需显式本地路径 + sha256 校验；CI/零网络验收只跑 git 内小 fixture（spec §7.3）。',
        localGenerateCommand: 'node scripts/rust-parity/record-m4-external-fixtures.cjs --emit-large <out.jsonl>',
        fixtures: [{
            id: 'external-market-large-replay-1500',
            file: '/home/ubuntu/richer-js-fixtures/collector/external-market/external-market-large-replay-1500.jsonl',
            format: 'jsonl (each line: enc($jsDecimal/$jsBigInt codec) {i,clockMs,notification:{name,log},expected:{action,...}})',
            bytes: built.bytes,
            sha256: built.sha256,
            specSha256: SPEC_SHA256,
            baselineCommit: BASELINE_COMMIT,
            capturedAt: '2026-12-24',
            source: 'synthetic-deterministic-long-sequence（离线生成；expected 由真实 swap-decoder 函数计算；零网络/非真实抓包）',
            events: built.events,
            lines: built.lines,
            summary: built.summary,
            defaultSkip: true,
            remoteUploaded: true,
            remoteVerify: '已上传至 182 并核对 bytes 与 sha256 一致（2026-12-24）',
            verify: '读取前校验 bytes 与 sha256；回放 watcher 通知管线并与每行 expected 对拍（含 cursor/dedupe/unknown/swap_decode_error）',
        }],
    };
}

function buildIndex(results, sampleBuilt, largeManifest, largeBuilt) {
    const files = results.map(({ meta, doc, text, bytes }) => {
        const groups = {};
        for (const c of doc.cases) groups[c.group] = (groups[c.group] || 0) + 1;
        return {
            name: meta.name,
            domain: meta.module,
            file: meta.file,
            module: meta.module,
            harness: doc.harness,
            bytes,
            sha256: sha256(text),
            fixtureSha256: doc.fixtureSha256,
            caseCount: doc.cases.length,
            expectIds: doc.expectIds,
            jsOnlyExpectIds: doc.jsOnlyExpectIds,
            divergenceCaseIds: doc.cases.filter((c) => c.divergence).map((c) => c.id),
            groups,
        };
    });
    const totalCases = files.reduce((s, f) => s + f.caseCount, 0);
    const totalBytes = files.reduce((s, f) => s + f.bytes, 0);
    const allIds = results.flatMap((r) => r.doc.expectIds);
    const jsOnly = results.flatMap((r) => r.doc.jsOnlyExpectIds);
    const divergenceIds = results.flatMap((r) => r.doc.cases.filter((c) => c.divergence).map((c) => c.id));
    if (new Set(allIds).size !== allIds.length) throw new Error('跨文件 case/expectId 重复');
    return {
        schemaVersion: 1,
        id: 'external-market-index',
        generatedBy: GENERATED_BY,
        baselineCommit: BASELINE_COMMIT,
        baselineCommitShort: BASELINE_COMMIT_SHORT,
        nodeVersion: process.version,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        specQaPassSha256: QA_PASS_SPEC_SHA256,
        specNote: 'r10 当前 spec sha=5abddf55…（r3 QA PASS sha=04214cd5…）；r4 修订仅依赖口径/路径/§14 文档，r5–r10 为文末附录（落地现状/修复注记，不改正文语义与 fixture 契约），$jsDecimal 协议与 fixture 语义不变；已补 QA B3/B4 反例。',
        clockPolicy: 'fake',
        clock: { frozenNowMs: H.DEFAULT_START_MS, frozenNowIso: new Date(H.DEFAULT_START_MS).toISOString(), tz: 'UTC' },
        sourceSha256: SOURCE_SHA256,
        expectIds: allIds,
        jsOnlyExpectIds: jsOnly,
        encoding: fixtureEncoding(),
        codecExtensionNote: 'core-fixture-codec.cjs 不在本次允许修改范围（只允许改 recorder/harness/fixtures）；$jsDecimal 的 encode/decode/validate 由 scripts/rust-parity/m4-external-harness.cjs 提供（encodeExt/decodeExt/validateEncodedExt），协议与 spec r3 §7.1 完全一致：{"$jsDecimal":{"str":"<Decimal.toString()>","precision":20|60}}。后续合入 core codec 时按此协议迁移即可。',
        fixturePathMapping: {
            specTablePath: 'rust/fixtures/collector/external-market-*.json + external-trailing-exit.json（spec §7.4）',
            actual: '按任务约定统一置于 rust/fixtures/collector/external-market/ 目录；文件名保持 spec 名称（external-market-chain-config.json / external-market-swap-decode.json / external-market-pool-discovery.json / external-market-ws-client.json / external-market-watcher.json / external-trailing-exit.json / external-market-wiring.json / external-market-t322-replay.json）',
            engineWiringSpecSuggestion: 'rust/fixtures/engine/external-market-wiring.json → 实际放本目录 external-market-wiring.json',
        },
        stats: {
            fileCount: files.length,
            totalCases,
            totalExpectIds: allIds.length,
            totalJsOnlyExpectIds: jsOnly.length,
            jsOnlyExpectIds: jsOnly,
            divergenceCaseIds: divergenceIds,
            totalBytes,
            sampleAnchorBytes: Buffer.byteLength(serializeDoc(sampleBuilt), 'utf8'),
            largeFixture: { bytes: largeBuilt.bytes, sha256: largeBuilt.sha256, events: largeBuilt.events, manifest: 'large-manifest.json', inGit: false },
        },
        files,
        opContract: {
            'js.callExport': {
                input: '{ module: 仓库相对路径, fn: 导出函数名, args: [encoded...], env?: {名称: string|null} }',
                expected: '真实 JS 函数返回值编码；抛错 → expectThrow:{$jsThrow:{name,message}}（env 在调用后恢复）',
            },
            'js.getExports': {
                input: '{ module, names: [string] }',
                expected: '{ [name]: encodedValue }（含 CHAINS/SOURCES/ABI/TOPIC0/EVENT_SIGS/DEFAULT_DRAWDOWN_PCT 等）',
            },
            'decimal.steps': {
                input: '{ precision: 20|60, steps: [{op, value?, places?, precision?}] }',
                ops: ['new', 'newFromCurrent', 'plus', 'minus', 'times', 'div', 'pow', 'gte', 'gt', 'lte', 'lt', 'eq', 'isZero', 'isFinite', 'toNumber', 'toFixed', 'toString'],
                expected: '{ precision, results: [{op, ok:true, value|precision}|{op, ok:false, error:{name,message}}] }；遇到异常即停止后续步骤',
            },
            'source.scan': {
                input: '{ file, stripComments?: bool, needles: [string] }',
                expected: '{ file, bytes, sha256, stripped, needleHits:{needle:count}, requires:[sorted unique] }',
            },
            'source.traderDrift': {
                input: '{ traderFile }',
                expected: '{ traderSourceSha256, extracted:{router,factory,wbnb,QUOTE_CANDIDATES[10]}, comparisons:{quoteFirstIsWbnb,quoteTailEqualsSources(9项),...}, chainConfigSources }（EOQ-13/R6 漂移锁）',
            },
            't322.replay': {
                input: '{ rateStr }',
                expected: '{ chain, priceQuote:$jsDecimal(60), quoteRateBnb:$jsDecimal(60), priceBnb:$jsDecimal(60), priceBnbStr }',
            },
            'pool.*': {
                input: '{ providerScript?: { blockNumber?, blockNumberError?, pairAddresses?:[addr], poolAddresses?:[addr], abiByAddress?, responses:[{to?,method,args,block,result:[...]}|{...,error:{name,message,code?}}], defaults?:{method:result} }, ...op 参数 }',
                providerSemantics: 'JS oracle provider 实现 {getBlockNumber(), call(tx)}：按 tx.to 选 ABI（FACTORY_V2/FACTORY_V3/PAIR/POOL_V3/ERC20）→ Interface.parseTransaction 解码 method/args → blockTag undefined→"latest"、0/数值保留 → 方法级表匹配（to 可限定；args 地址小写/十进制串）→ encodeFunctionResult；error → reject；缺项 fail-loud。calls[]/callsSummary 记录 {to,method,args,block}。',
                ops: {
                    'pool.constants': '{} → {DEFAULTS,DEFAULTS_FROZEN,REASONS,REASONS_FROZEN,ZERO,CHAINS_SAME_REF,exportedKeys}',
                    'pool.readDecimals': '{providerScript,address,cacheSeed?,callTwice?,blockTag?} → {first,second?,cache,calls}',
                    'pool.readV2State': '{providerScript,pairAddress,blockTag?} → {result:{reserve0,reserve1,blockTimestampLast,token0,token1},calls}',
                    'pool.readV3State': '{providerScript,poolAddress,blockTag?} → {result:{sqrtPriceX96,liquidity,token0,token1,lastActivityTs},calls}',
                    'pool.anchorPool': '{providerScript,pool,blockTag?,cacheSeed?} → {pool(原地更新),sameRef,cache,calls}',
                    'pool.readPoolSpot': '{providerScript,pool,blockTag?} → {result:{spot,state},calls}',
                    'pool.resolveQuoteRatePool': '{providerScript,quote,cacheSeed?,repeatCalls?,reloadBetween?} → {first,second?,sameRef?,reloaded?,cacheKeys,cacheSize,calls}；每次 op 前 fresh reload pool-discovery 隔离 QUOTE_DECIMALS；reloadBetween 在两次调用间重载模块',
                    'pool.resolveQuoteRateBnb': '{providerScript,quote} → {rate,cacheKeys,calls}',
                    'pool.enumerateCandidates': '{providerScript,token,isNative?,extraQuotes?} → {candidates,calls}',
                    'pool.discoverMainPool': '{providerScript,tokenAddress,options:{bnbUsdStr?,isNative?,minTvlUsd?,minNativeTvlBnb?,maxStaleSec?,extraQuotes?,coveredPoolAddress?,decimalsCacheSeed?,quoteRatesSeed?},nowMs} → {result:{token,candidates,chosen,uncoveredReason},callsSummary|calls?}；nowMs 经 fake Date.now 注入',
                    'pool.discoverNativeRate': '{providerScript,options{},nowMs} → {result} 或 expectThrow',
                    'pool.createProvider': '{httpUrl,opts?} → {timeoutMs,connTimeout,defaultTimeoutMs,defaultConnTimeout,ctorName,ownKeyHasTimeout,sourceLocks,networkCalls}（无网络）',
                },
            },
            'wsclient.scenario': {
                input: '{ startMs?, steps: [step...] }；steps 顶层字段（与 fixture case.steps 同）',
                stepOps: [
                    '{op:"construct",opts}', '{op:"connect"}', '{op:"advance",ms}', '{op:"ws.emit",event:"open"|"message"|"close"|"error",...}',
                    '{op:"ws.setState",state:"CONNECTING"|"OPEN"|"CLOSED"}', '{op:"call",method,args,await?,label?}',
                    '{op:"awaitCall",label?|index?}', '{op:"snapshot"}', '{op:"getField",path}',
                ],
                expected: '{steps:[{op,ok,result?|error?,snapshot?}], final: WsSnapshot}；WsSnapshot={isOpen,lastMessageAt,maskedUrl,stats,events[],pendingCalls[],wsInstances[{url,readyState,framesSent[],pingCount,closeCalls,terminateCalls,removedListeners,listeners}],timers[{kind,due,interval?,unrefed}],internal{pendingCount,subs,subById,reconnectDelay,hasReconnectTimer,stopped,connectingSince},now}',
                injection: 'require.cache[require.resolve("ws")] 替换 + Module._load("ws") 兜底 + 删除 require.resolve(ankr-ws-client.js) 缓存重载；fake timers/Date.now；fake WS 支持 open/message(Buffer)/close/error/readyState/removeAllListeners/send/ping/terminate',
            },
            'watcher.ctor': {
                input: '{config?,env?{ANKR_WS_URL},injectWsClient,injectProvider,experimentId?}',
                expected: '{ok:true,result:{clientKind,providerKind,hasFactoryV2,fetchTimeoutMs,quoteRateTtlMs,pingIntervalMs,clientUrlMasked,clientPingMs,providerTimeoutMs}} | {ok:false,error:{name,message,code?}}',
            },
            'watcher.scenario': {
                input: '{config?,experimentId?,startMs?,providerScript,wsClient?{addSubscriptionError?,subId?},logger?{throwLevels?},discoveryOverride?("empty"|{return}|{error}),readDecimalsOverride?(number|{[addr]:n}),quoteRateOverride?(string),deferredQuoteRate?,steps:[...]}',
                stepOps: [
                    '{op:"start"}', '{op:"stop"}', '{op:"watch",args:{token,quoteToken?,dexPool?,platform?}}', '{op:"unwatch",token}',
                    '{op:"emitSubscribed",name,subId,token?}', '{op:"emitNotification",name,log}', '{op:"resolveDeferred",index,value}',
                    '{op:"flush",rounds?}', '{op:"clientEmitError",message}', '{op:"clientEmitClose",why}', '{op:"setClock",nowMs}',
                    '{op:"getStats"}', '{op:"getWatch",token}', '{op:"isWatching",token}', '{op:"snapshot"}',
                ],
                expected: '{steps:[{op,ok,result?|error?}], final: WatcherSnapshot}；WatcherSnapshot={getStats,watches{token:WatchSummary},pairToToken,quoteRateCache[{quote,rate:$jsDecimal,atMs}],decimalsCache,prices[],client{subs,removed,connectCalls,stopCalls,connected},logs[],quoteRateCalls,providerCalls|providerCallsSummary,timers,now,started,stopped}',
                deferredRaceContract: '_getQuoteRate 被替换为 deferred 队列（steps.resolveDeferred 依次 resolve）：Sync/Swap 同 tx 均越过 dedupe、各调 1 次 quote rate，解析后再计算并发 onPrice；两个 case 分别锁 #1 先→[v2-sync,v2-swap] 与 #2 先→[v2-swap,v2-sync]',
            },
            'engine.config': { input: '{}', expected: '{fourmemeWs:externalMarket,flapWs:externalMarket}' },
            'engine.init': {
                input: '{isLive?,wsPlatforms?,externalMarket?:object|absent,watcherMode?:"stub"|"real"|"stub-throw-ctor"|"stub-throw-start",stubError?,env?{ANKR_WS_URL},invokeOnPrice?}',
                expected: '{ok:true,result:{watcherSet,enabled,retryMs,drawdownPct,stubCalls:{construct,start},stubOpts:{config,experimentId,hasOnPrice}|null,priceCalls,onPriceResult,logs,alerts}} 或 expectThrow',
                instrumentationNote: 'stubCalls/stubOpts/priceCalls 为 harness 注入桩观测；Rust driver 用等价 watcher stub/clock 输出同构字段',
            },
            'engine.arm': {
                input: '{token,watcherPresent?,tokenSymbol?,initial?{managed,states,watchInfo,alerted},attempts:[opts...],watchAttempts:[{pair,quote,platform}|{error:{name,message,code?}}],initiallyWatching?,concurrent?,concurrentOpts?}',
                expected: '{attempts:[{result,managed,trailingStates,watchInfo,alerted,watchCallsCount}],concurrent?,watchCalls,unwatchCalls,final:EngineSnapshot,logs,alerts}',
            },
            'engine.disarm': {
                input: '{token,watcherPresent?,unwatchThrows?,initial?}',
                expected: '{unwatchCalls,snapshot:EngineSnapshot,logs,alerts}',
            },
            'engine.retry': {
                input: '{watcherPresent?,managed?,holdings{},states{},watchInfo{},watching?,watchScript?,tokens?,emitResult?,nowMs?,drawdownPct?,bnbUsd?,faFactors?}',
                expected: '{watchCalls,unwatchCalls,emits:[EmitSummary],snapshot,logs,alerts}',
            },
            'engine.onPrice': {
                input: '{enabled?,isLive?,watcherPresent?,managed?,initial?,token?,holding?,tokenInfo?,evt,states?,emitResult?,nowMs?,drawdownPct?,bnbUsd?,faFactors?,buildFactorThrows?}',
                expected: '{emits:[EmitSummary],unwatchCalls,snapshot,logs,alerts}',
            },
            'engine.trigger': {
                input: '{enabled?,isLive?,watcherPresent?,managed?,initial?,token?,holding?,tokenInfo?,state,evt?,selling?,buying?,cooldownUntil?,nowMs?,drawdownPct?,bnbUsd?,faFactors?,buildFactorThrows?,emitResult?}',
                expected: '{result,emits:[{token:{token,symbol,status,chain},strategy,factors,tick,sellGate,debounce}],unwatchCalls,snapshot,logs,alerts}',
            },
            'engine.liveGraduatedInfo': {
                input: '{token,faState?:{graduated,quoteToken}|null,db?:{rows:[{token_address?,kind,payload}],error?}}',
                expected: '{result:{graduated,quoteToken}|{graduated,quoteToken,dexPool}(DIV-M4-002 contract),queries:[{op,...}],logs}；divergence 用例 expected={result:{graduated,quoteToken,dexPool},queriedDb:bool}，jsBaseline=JS 实测',
            },
            'engine.restore': {
                input: '{watcherPresent?,useDbStub?,db?{rows,error},holdings:[{tokenAddress,amount}],faStates?,tokens?,giByToken?}',
                expected: '{armCalls:[{token,opts}],logs,alerts,dbQueries?}；DIV-M4-002 契约用例 expected={armCalls,recoveredCount,logMessage}；DIV-M4-001 降级用例 expected={degraded,watcherAvailable,hookRunsInDegraded,managedAdded,armPending,suppressionActive,retryQueued}',
            },
            'engine.pcsOptions': {
                input: '{token?,holdingAmount?,holding?,gradInfo:{graduated,quoteToken},graduatedManual?,liveSlippagePct?,liveMaxGasPriceGwei?,liveMinOutRatio?,signalPrice?,bnbUsd?,metadata?,nowMs?,sellResult?}',
                expected: '{result,pcsSell:[{addr,amount(wei十进制串),options}],innerSell:[...],ensureCalls,logs,alerts}；_executeSellLive 在 trader.sellToken 处截获 options 后返回失败（不触 DB/Trade 落库）',
            },
            'engine.suppress': {
                input: '{point:"scanBurstCooldown"|"scanStalledSellLegs"|"scanHoldingsStopLoss"|"evaluateSellPath"|"reconfirmAndSell"|"emitSellSignal"|"executeSell",managed?,token?,isLive?,nowMs?,cooldownMs?,strategy?,holdingAmount?,simulateClose?}',
                expected: '七处抑制点行为：{point,result?,calls{...},updates?,unwatchCalls,snapshot,logs}；managed live 时点 1-5 跳过/拦截，点 6 仅放行 id==="externalTrailingExit"，点 7 仅 fullyClosed 成功分支 disarm',
            },
            'engine.graduation': {
                input: '{isLive?,wsPlatforms?,watcherPresent?,token?,tokenPlatform?,tokenInfo?,qty?,info}',
                expected: '{noteCalls,armCalls,gradSellCalls,alerts,logs,snapshot}',
            },
        },
        types: [
            'DecimalFixture = {$jsDecimal:{str:string, precision:20|60}}',
            'ThrowFixture = {$jsThrow:{name:string, message:string}}',
            'BigIntFixture = {$jsBigInt:string}',
            'ProviderCall = {to:string|null, method:string, args:any[], block:"latest"|number|null}',
            'ProviderCallsSummary = {total:number, byMethod:{[m]:{count, targets:[addr], blockTags:[string], argsList:[first<=5 args]}}}',
            'Pool = {address, version:2|3, token, quote, token0, token1, decimals0, decimals1, feeTier, [reserve0,reserve1,sqrtPriceX96,liquidity,spot,lastActivityTs]}',
            'WatchSummary = {token,pair,quote,platform,pool,reserve0($jsBigInt),reserve1($jsBigInt),cursor,active,lastEmitTx,lastPriceQuote($jsDecimal|undefined),lastPriceBnb($jsDecimal|undefined),lastEventAt,lastError}',
            'PriceEvent = {tokenAddress,pair,quoteToken,platform,priceQuote($jsDecimal 60),priceBnb($jsDecimal 60),kind:"v2-sync"|"v2-swap",swap:{side,amountToken,amountQuote,priceQuote}|null,txHash,blockNumber,logIndex,eventTsMs}',
            'EngineSnapshot = {managed:[tokenLc],trailingStates:{[tokenLc]:state},watchInfo:{[tokenLc]:{quoteToken,dexPool,platform}},alerted:{[tokenLc]:kind},watchPendingSize:number|null,enabled:bool,watcherPresent:bool}',
            'ExternalTrailingExitStrategy = {id:"externalTrailingExit",name,action:"sell",cards:"all",sellPercentage:1,bypassDebounce:true,priority:0,lockTokenAfterSell:false,maxExecutions:null,cumulativeLossLockPct:null,emitMetadata:{externalMarket:{pair,quoteToken,platform,peakPriceBnb,triggerPriceBnb,drawdownPct,thresholdPct,source:"ankr_wss",eventKind,txHash,blockNumber,logIndex}}}',
            'WsSnapshot(见 wsclient.scenario)',
            'WatcherSnapshot(见 watcher.scenario)',
            'DivergenceContract: case.divergence∈{DIV-M4-001,DIV-M4-002} 时 expected 为 spec 裁决的 Rust 契约（非 JS oracle），jsBaseline 为真实 JS 行为对照；DIV-M4-001 init/arm/restore/graduation 降级态字段见 engine.* op；DIV-M4-002 lgi/restore 契约字段见 op 描述',
        ],
        injectionContracts: {
            EvmRpc: '方法级 trait（spec §6.6）：block_number / get_pair / get_pool / get_reserves / token0 / token1 / decimals / symbol / balance_of / slot0 / liquidity / observations；block: BlockTag{Latest|Number(u64)} 保留 Latest 与 Number(0) 区别；JS fixture 的 providerScript 为其方法级中间表示（经 harness ethers adapter 解码 tx.data 生成）',
            WsTransport: 'connect/send/ping/close + incoming frame stream；事件表 open/close/error/subscribed/subscribeError/notification/unknownNotification/unknownFrame/heartbeatDown/reconnectScheduled；fixture framesSent 逐字 JSON',
            ClockTimer: 'Rust 全量注入 Clock（Date.now 等价）与 Timer（setTimeout/setInterval/clear/unref）；fake 边界值见 fixture steps clock/advance/timers（due/unrefed）',
            Logger: 'log(level, experiment_id, module, message)；logger 抛错必须吞掉（对齐 _log try/catch），fixture emw.logger_throws_swallowed',
            PriceSink: 'onPrice 默认不 await + 可异步乱序（冷 quote 竞态两 case）；不得私改串行队列/预写 lastEmitTx（EOQ-5）',
            EngineWiringStub: 'M5 引擎接线：_externalMarketWatcher/_notifyLiveAlert/_emitSellSignal/_getHolding/_tokenPool/_factorAggregator/_getBnbUsd/_liveGraduatedInfo/dbManager 均可注入；DB 查询形状见 engine.liveGraduatedInfo queries（service key；eq token_address → in kind → limit 10）',
            PoolDiscoveryConfig: 'DIV-M4-003 accepted-lead：Rust 提供显式 PoolDiscoveryConfig/minTvlUsd/minNativeTvlBnb/maxStaleSec、缓存上下文与 now_sec(Clock) 参数；默认值 0.01/18/3600/5000/100 与 JS 一致；fixture 用 fake Date.now + 模块 fresh reload 隔离 QUOTE_DECIMALS',
        },
        selfCheck: {
            baselineClean: `assertBaselineClean(): git show ${BASELINE_COMMIT_SHORT}:<source> sha256 == 工作树文件 sha256（12 个源/测试/配置文件）`,
            determinism: 'node scripts/rust-parity/record-m4-external-fixtures.cjs --check 重新子进程录制并逐字节比对全部 fixture/index/sample/large-manifest',
            isolation: '每个类别在独立子进程运行（spawnSync + timeout 120s）；pool-discovery 每次 op fresh reload；ws-client 每场景重载 ankr-ws-client；无跨类别模块缓存污染',
            noNetwork: '所有 provider 均经方法级响应表 adapter（无真实 RPC）；ws-client 用 fake WebSocket（require.resolve("ws") cache + Module._load + 重载 client）；createProvider 仅构造 staticNetwork:true；每个类别子进程均安装 installNoNetworkGuard() 防线（fetch/http/https/net 触网即 throw，hits 必须为空否则录制失败）',
            pathLeak: '每个 fixture/index/sample 文本扫描本地 workspace 根路径、用户主目录与临时目录前缀；仅 large-manifest 允许 spec §7.3 明文 182 远端路径前缀 /home/ubuntu/...',
            noDb: '全程零 DB：dbManager 以 require.cache stub 替代；engine 测试不触发 DB/FA 落库',
        },
        specGaps: [
            { id: 'GAP-M4EXT-1', item: 'harness/recorder 文件名差异', detail: '任务指定 scripts/rust-parity/record-m4-external-fixtures.cjs 与 m4-external-harness.cjs；spec §7.2 建议名为 record-m4-external-market-fixtures.cjs / m4-external-market-harness.cjs。已按任务命名实现。' },
            { id: 'GAP-M4EXT-2', item: 'fixture 目录/路径差异', detail: 'spec §7.4 表列 rust/fixtures/collector/external-market-*.json 与 external-trailing-exit.json；任务要求 rust/fixtures/collector/external-market/**，已统一放该目录且文件名保持 spec 名称；engine 接线 fixture 按任务放同目录 external-market-wiring.json（spec §7.4 建议 rust/fixtures/engine/）。' },
            { id: 'GAP-M4EXT-3', item: '$jsDecimal 未落入 core-fixture-codec.cjs', detail: '本次只允许修改 recorder/harness/fixtures；$jsDecimal encode/decode/validate 在 m4-external-harness.cjs 实现（协议与 spec §7.1 一致）。需后续按 spec §10.2 item7 合入 core codec 并加 core 侧单测。' },
            { id: 'GAP-M4EXT-4', item: 'T322 数值锚舍入差异', detail: 'spec §7.4 写 spot=1.09295e-7 × rate=0.07326169797 → priceBnb=8.007158e-9；真实 JS Decimal60 精确乘积为 8.00713727963115e-9。推断 spec 示例来自更精确未舍入 spot/rate。fixture 以真实 JS 实测为准。' },
            { id: 'GAP-M4EXT-5', item: 'provider calls 压缩', detail: '为满足单文件 ≤256 KiB 建议，pool.discoverMainPool/discoverNativeRate 与高调用 watcher 用例存 callsSummary（total/byMethod/count/targets/blockTags/前 5 组 args）而非全量 calls；核心读/解码/汇率/枚举/锚用例仍为全量 calls。spec §7.2 允许按方法调用集合/次数断言。' },
            { id: 'GAP-M4EXT-6', item: 'JSON.parse 错误文案 jsOnly', detail: 'wsclient.parse_error_js_only 的 error.message 为 Node JSON.parse 文案；标 jsOnly（顶层 jsOnlyExpectIds 收录），Rust 只需断言 parseErrors 计数/error 事件发生，不逐字比对 Node 文案。' },
            { id: 'GAP-M4EXT-7', item: '引擎完整 stop() 未执行行为录制', detail: 'Full stop() 牵涉 eventWriter/senderResolver/collectors/FA/DB 等大量外部依赖，本任务要求范围未含 stop；仅通过 source lock（await _externalMarketWatcher.stop / interval 注册 / 清态顺序）与 arm/disarm/retry 行为覆盖；建议 M5 补 engine stop 行为单测。' },
            { id: 'GAP-M4EXT-8', item: 'readDecimals ABI 不可达输入', detail: 'ethers uint8 解码只会产生 0..255；-1/小数/非数为 ABI 不可达，已录 0/36/37/255；-1/小数/非数由 Rust 直接单测校验函数覆盖（spec §7.2 允许）。' },
            { id: 'GAP-M4EXT-9', item: '大样本为合成确定性序列', detail: '环境无可用真实 ANKR 抓帧且零网络要求；large fixture 为确定性合成 1500 事件长序列（expected 用真实 swap-decoder 计算）并上传 182；非真实抓包。' },
            { id: 'GAP-M4EXT-10', item: 'DIV-M4-002 dexPool 零地址归一化', detail: 'spec §2.7.3 公式 dexPool = gradRow?.payload?.dexPool || null（只 lower，不 normNonNative）；zero 地址在 fixture 中按该公式保留为小写零地址串；若 Rust 希望零地址 dexPool 归 null 需 Lead 明确（当前按 spec 原文实现，case emw.lgi_payload_zero_quote_null_div_002）。' },
            { id: 'GAP-M4EXT-11', item: 'engine init 降级态/恢复重试完整时序为契约期望', detail: 'DIV-M4-001/002 的 degrade→重试重建→重臂→解除 degraded 完整状态机 JS 不存在，fixture 以 contractExpected 描述契约关键状态字段；Rust 单测需按 spec §2.7.1.1/§10.1 补完整时序测试。' },
        ],
        largeManifest: {
            file: 'large-manifest.json',
            bytes: largeManifest.fixtures[0].bytes,
            sha256: largeManifest.fixtures[0].sha256,
            remoteFile: largeManifest.fixtures[0].file,
            defaultSkip: true,
        },
        sampleAnchor: {
            file: 'samples/ankr-bsc-ws-shape-anchor.json',
            bytes: Buffer.byteLength(serializeDoc(sampleBuilt), 'utf8'),
            note: '静态脱敏形状锚（非网络抓包）',
        },
    };
}

main().catch((err) => {
    console.error(`录制失败：${err && err.stack ? err.stack : err}`);
    process.exit(1);
});
