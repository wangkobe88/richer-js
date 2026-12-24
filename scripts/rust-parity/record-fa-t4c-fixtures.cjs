#!/usr/bin/env node
'use strict';
/**
 * M1-T4c FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：node scripts/rust-parity/record-fa-t4c-fixtures.cjs [--out <dir>]
 * 输出：rust/fixtures/fa/t4c/<fixtureId>.json（spec M1-T4c §9；schema 沿用 T4a/T4b §9.1）
 *   - slice="M1-T4c"；projection=T4A∪T4B∪T4C=200 键（T4C 渐进键缺席省略，不得补 null）
 *   - getFactorKeys 空实例期望 200 键（JS oracle 记录 490/sha）
 *   - 每 fixture 顶层 expectIds/eventsExpectCount/sourceSha256/baselineCommit
 *
 * 跨切片隔离（T4c 独立验收，不依赖 T4d/T4e/T4f/T4g/T4h/T4i 写点）：
 *   - `_positions`（T4f）：一律 patchTokenState 以 $jsMap 种最小 {buyTime,buySignalAt,buyPriceBnb}；
 *     种完不再跑 processTick（避免 T4f priceAccepted 循环改写字段）。
 *   - `_blockBuyAgg`（T4e）：真实 tick 流在每次 buildFactorMap 前 patch 空 Map 隔离（JS T4e 写点
 *     会自然填充；Rust T4c 只读不写）——legGap 专用 fixture 用 patchTokenState 种非空值。
 *   - `_postPeak*`（T4g）：mcap fixture 用 sell tick 验证清零（避 T4g 买入累计写点）。
 *   - `_relPriceTrend`/`_tradedBlockPrices`（T4a/T4b 已实现）可真实 tick 也可 patch 种。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4c');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4c-fixtures.cjs';

const H = require('./fa-t4c-fixture-harness.cjs');
const {
    T4A_KEYS, T4B_KEYS, T4C_KEYS, T4C_KEY_HASH, EXPECTED_T4C_KEY_HASH,
    T4C_GRADUAL_KEYS, T4C_PROJECTION_KEYS, T4C_FACTOR_KEYS_UNION, ALL_STATE_FIELDS,
    encode, decode, validateEncoded, sha256,
} = H;

const T0 = 1700000000000;
const FM = 4496173469e-18;
const FL = 6.14 / (107036752 + 1e9);

const SOURCE_PATHS = [
    'src/services/FourMemeFactorAggregator.js',
    'src/trading-engine/TrendDetector.js',
    'src/trading-engine/HolderTrendDetector.js',
    'src/market-analysis/buy-point-snapshot.js',
];
const SOURCE_SHA256 = Object.fromEntries(SOURCE_PATHS.map((rel) => [
    rel,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'),
]));

// ───────────────────────── 通用构造辅助 ─────────────────────────

function cfg(overrides = {}) {
    return {
        fourmemeWs: { maxTrackedTokens: 300, factorParams: {}, ...(overrides.fourmemeWs || {}) },
        maintainClassifierTracks: overrides.maintainClassifierTracks !== undefined ? overrides.maintainClassifierTracks : true,
        ignoreLaunchPriceBnb: overrides.ignoreLaunchPriceBnb === true,
        flapP0CachePath: overrides.flapP0CachePath !== undefined ? overrides.flapP0CachePath : null,
    };
}

function sharedInit() {
    return {
        freshWalletProfiles: null,
        sybilClusters: null,
        rosters: {
            smartBot: null, sniper: null, copy: null, gmgnProfiled: null, famousCopy: null,
            notorious: null, smartMoney: null, famousBehavior: null, machine: null, cheatCrew: null,
        },
    };
}

let _txSeq = 0;
function nextTx(tag) {
    _txSeq++;
    return `0x${tag || 'tx'}${_txSeq}`;
}

function tick(token, o = {}) {
    const ts = o.timestamp !== undefined ? o.timestamp : T0 + 1000;
    return Object.assign({
        token_address: token,
        trade_type: 'buy',
        trader_address: '0xtraderA',
        sender_address: '0xsenderA',
        price_bnb: 1e-6,
        price_usd: 0.0006,
        bnb_amount: 0.1,
        token_amount: 100000,
        offers: 0,
        funds_bnb: 0,
        block_number: 100,
        timestamp: ts,
        tx_hash: o.tx_hash !== undefined ? o.tx_hash : `0x${token.slice(-6)}_${ts}_${o.block_number === undefined ? 100 : o.block_number}_${_txSeq++}`,
        log_index: o.log_index !== undefined ? o.log_index : 1,
    }, o);
}

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function countEmitsFromOps(ops) {
    let n = 0;
    for (const op of ops) {
        if (op.op !== 'processTick' && op.op !== 'applyWalletTick') continue;
        const tk = op.tick;
        if (!tk || !tk.token_address || !tk.timestamp) continue;
        if (op.opts && op.opts.emitFactors === false) continue;
        n++;
    }
    return n;
}

function mkDef(id, def) {
    const expectIds = [];
    const seen = new Set();
    for (const op of def.ops) {
        if (op.expectId === undefined) continue;
        if (seen.has(op.expectId)) throw new Error(`${id}: expectId 重复 ${op.expectId}`);
        seen.add(op.expectId);
        expectIds.push(op.expectId);
    }
    const eventsExpectCount = def.eventsExpectCount !== undefined
        ? def.eventsExpectCount
        : countEmitsFromOps(def.ops);
    return {
        id,
        description: def.description,
        config: def.config || cfg(),
        clock: def.clock || { nowMs: T0 },
        shared: def.shared || sharedInit(),
        ops: def.ops,
        seed: def.seed,
        notes: def.notes,
        expectIds,
        eventsExpectCount,
        pathDependent: def.pathDependent === true,
    };
}

function reg(ops, token, info = {}, inst) {
    const op = { op: 'registerToken', token, info: Object.assign({ createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T' }, info) };
    if (inst) op.instance = inst;
    ops.push(op);
}

function pt(ops, token, o, inst, emit = false, defer = false) {
    const opts = { emitFactors: emit };
    if (defer) opts.deferWallet = true;
    const op = { op: 'processTick', tick: tick(token, o), opts };
    if (inst) op.instance = inst;
    ops.push(op);
}

function awt(ops, token, o, inst, emit = false) {
    const op = { op: 'applyWalletTick', tick: tick(token, o), opts: { emitFactors: emit } };
    if (inst) op.instance = inst;
    ops.push(op);
}

function patch(ops, token, fields, inst) {
    const op = { op: 'patchTokenState', token, fields };
    if (inst) op.instance = inst;
    ops.push(op);
}

function build(ops, token, now, expectId, inst) {
    const op = { op: 'buildFactorMap', token, now, expectId };
    if (inst) op.instance = inst;
    ops.push(op);
}

function state(ops, token, fields, expectId, inst) {
    const op = { op: 'getTokenState', token, fields, expectId };
    if (inst) op.instance = inst;
    ops.push(op);
}

function call(ops, kind, fields, expectId, inst) {
    const op = Object.assign({ op: kind }, fields, { expectId });
    if (inst) op.instance = inst;
    ops.push(op);
}

function clearBBA(ops, token, inst) {
    patch(ops, token, { _blockBuyAgg: new Map() }, inst);
}

function newFa(ops, inst, config, clockNowMs) {
    ops.push({ op: 'newFa', instance: inst, config, clockNowMs: clockNowMs === undefined ? T0 : clockNowMs });
}

const ST_ANCHOR = [
    'platform', 'quoteToken', 'launchPriceBnb', 'totalSupply', 'createdAtMs',
    '_relPriceBnb', '_relFirstPriceBnb', '_firstBuyPriceBnb', '_minRelPriceBnb',
    '_relHighestPriceBnb', '_relHighestAt', 'currentPriceBnb', 'highestPriceBnb',
];
const ST_T4C = [
    '_priceSeries', '_relPriceTrend', '_relPriceTrendLastPruned',
    '_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct',
    '_relHighestPriceBnb', '_relHighestAt',
    '_postPeakBuyBnb', '_postPeakBuyCnt', '_postPeakSmallBuyBnb08', '_postPeakSmallBuyCnt10',
    '_secCurrent', '_secCloses', '_bar5mCurrent', '_bar5mCloses',
    '_holderSeries', '_holderExSniperStartBlock', '_holderDistinctBlocks',
    '_holderEvents', '_holderSeriesDirty',
    '_holderHistorySnapshots', '_holderHistoryBlocksMap', '_holderHistoryDirty', '_holderHistoryDeferred',
    '_blockBuyAgg', '_tradedBlockPrices', '_tradedBlockCount', '_positions', '_lastPositionKey',
];

// 空态默认（patch-only 场景重置用；与 JS _createEmptyState 一致）
function baseT4cFields(extra = {}) {
    return Object.assign({
        totalSupply: 1e9,
        _priceSeries: [],
        _relPriceTrend: [],
        _relPriceTrendLastPruned: null,
        _trendRunMaxPrice: 0,
        _trendPullbackN: 0,
        _trendMaxPullbackPct: 0,
        _relHighestPriceBnb: 0,
        _relHighestAt: 0,
        _postPeakBuyBnb: 0,
        _postPeakBuyCnt: 0,
        _postPeakSmallBuyBnb08: 0,
        _postPeakSmallBuyCnt10: 0,
        _secCurrent: null,
        _secCloses: [],
        _bar5mCurrent: null,
        _bar5mCloses: [],
        _holderSeries: [],
        _holderExSniperStartBlock: null,
        _holderDistinctBlocks: 0,
        _holderEvents: [],
        _holderSeriesDirty: false,
        _holderHistorySnapshots: [],
        _holderHistoryBlocksMap: null,
        _holderHistoryDirty: false,
        _holderHistoryDeferred: false,
        _blockBuyAgg: new Map(),
        _tradedBlockPrices: [],
        _tradedBlockCount: 0,
        _positions: new Map(),
        _lastPositionKey: null,
        currentPriceBnb: 0,
        highestPriceBnb: 0,
        firstPriceBnb: 0,
        _relPriceBnb: 0,
        _relFirstPriceBnb: 0,
        _firstBuyPriceBnb: 0,
        _minRelPriceBnb: 0,
    }, extra);
}

// patch-only 趋势认知场景种子：由 arr 派生锚字段并重置全部 T4c 状态
function seedTrendState(arr, extra = {}) {
    let minP = arr[0].price;
    let maxP = arr[0].price;
    let maxAt = arr[0].ts;
    for (const p of arr) {
        if (p.price < minP) minP = p.price;
        if (p.price > maxP) { maxP = p.price; maxAt = p.ts; }
    }
    const last = arr[arr.length - 1];
    const chain = extra.chain || [];
    return baseT4cFields(Object.assign({
        _relPriceTrend: arr.map((p) => ({ ts: p.ts, price: p.price, blk: p.blk === undefined ? null : p.blk })),
        _relFirstPriceBnb: extra.relFirst !== undefined ? extra.relFirst : arr[0].price,
        _relPriceBnb: last.price,
        _minRelPriceBnb: extra.minRel !== undefined ? extra.minRel : minP,
        _firstBuyPriceBnb: extra.firstBuy !== undefined ? extra.firstBuy : 0,
        _relHighestPriceBnb: extra.relHighest !== undefined ? extra.relHighest : maxP,
        _relHighestAt: extra.relHighestAt !== undefined ? extra.relHighestAt : maxAt,
        currentPriceBnb: last.price,
        highestPriceBnb: extra.highest !== undefined ? extra.highest : maxP,
        highestPriceAt: maxAt,
        firstPriceBnb: arr[0].price,
        _trendRunMaxPrice: extra.trendRunMaxPrice !== undefined ? extra.trendRunMaxPrice : maxP,
        _trendPullbackN: extra.pullN !== undefined ? extra.pullN : 0,
        _trendMaxPullbackPct: extra.pullMax !== undefined ? extra.pullMax : 0,
        _tradedBlockPrices: chain,
        _tradedBlockCount: extra.tradedBlockCount !== undefined ? extra.tradedBlockCount : chain.length,
        _positions: extra.positions || new Map(),
        _lastPositionKey: extra.lastPositionKey === undefined ? null : extra.lastPositionKey,
        _blockBuyAgg: extra.blockBuyAgg || new Map(),
    }, extra.fields || {}));
}

// ───────────────────────── 1. fa-t4c-default-001 ─────────────────────────

function buildDefault001() {
    const token = '0xdefault';
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'DEF', platform: 'fourmeme' }, expectId: 'reg' },
        { op: 'buildFactorMap', token, now: T0 + 60000, expectId: 'snap' },
        { op: 'buildFactorMap', token: '0xmissing', now: T0 + 60000, expectId: 'missing' },
        { op: 'getTokenState', token, fields: [...ST_ANCHOR, ...ST_T4C], expectId: 'state' },
        { op: 'getFactorKeys', expectId: 'keys' },
        { op: 'getStats', expectId: 'stats' },
    ];
    return mkDef('fa-t4c-default-001', {
        description: '仅 registerToken 后 buildFactorMap(now=T0+60000) 无 tick：T4c 80 键空态 57 在场（47 null + 10 个 0）+ 23 渐进键缺席 + 空态 state + getFactorKeys 200 键投影（JS oracle 490/sha）',
        ops,
        notes: 'T4c 空态精确形状锁；getFactorKeys JS 全量 490/sha 记 jsOracle；T4a∪T4b∪T4c 投影 200 键。',
    });
}

// ───────────────────────── 2. fa-t4c-anchors-001 ─────────────────────────

function buildAnchors001() {
    const ops = [];
    const snap = (token, now, id) => { clearBBA(ops, token); build(ops, token, now, id); };
    // A1 fourmeme 1.0FM→1.5FM
    reg(ops, '0xancA', { platform: 'fourmeme' });
    pt(ops, '0xancA', { timestamp: T0 + 1000, price_bnb: FM * 1.0, block_number: 100, log_index: 1 });
    pt(ops, '0xancA', { timestamp: T0 + 2000, price_bnb: FM * 1.5, block_number: 101, log_index: 1 });
    snap('0xancA', T0 + 2000, 'snapA');

    // A2 fourmeme 1.0→2.5
    reg(ops, '0xancUp', { platform: 'fourmeme' });
    pt(ops, '0xancUp', { timestamp: T0 + 1000, price_bnb: FM * 1.0, block_number: 100, log_index: 1 });
    pt(ops, '0xancUp', { timestamp: T0 + 2000, price_bnb: FM * 2.5, block_number: 101, log_index: 1 });
    snap('0xancUp', T0 + 2000, 'snapUp');

    // A3 fourmeme 破发 0.5
    reg(ops, '0xancDn', { platform: 'fourmeme' });
    pt(ops, '0xancDn', { timestamp: T0 + 1000, price_bnb: FM * 1.0, block_number: 100, log_index: 1 });
    pt(ops, '0xancDn', { timestamp: T0 + 2000, price_bnb: FM * 0.5, block_number: 101, log_index: 1 });
    snap('0xancDn', T0 + 2000, 'snapDn');

    // A4 低开 0.8→1.0
    reg(ops, '0xancLow', { platform: 'fourmeme' });
    pt(ops, '0xancLow', { timestamp: T0 + 1000, price_bnb: FM * 0.8, block_number: 100, log_index: 1 });
    pt(ops, '0xancLow', { timestamp: T0 + 2000, price_bnb: FM * 1.0, block_number: 101, log_index: 1 });
    snap('0xancLow', T0 + 2000, 'snapLow');

    // A5 高开 1.5→1.2
    reg(ops, '0xancHigh', { platform: 'fourmeme' });
    pt(ops, '0xancHigh', { timestamp: T0 + 1000, price_bnb: FM * 1.5, block_number: 100, log_index: 1 });
    pt(ops, '0xancHigh', { timestamp: T0 + 2000, price_bnb: FM * 1.2, block_number: 101, log_index: 1 });
    snap('0xancHigh', T0 + 2000, 'snapHigh');

    // A6 sell-first 低价入滚动地板
    reg(ops, '0xancSellLow', { platform: 'fourmeme' });
    pt(ops, '0xancSellLow', { timestamp: T0 + 1000, price_bnb: FM * 0.7, trade_type: 'sell', block_number: 100, log_index: 1 });
    pt(ops, '0xancSellLow', { timestamp: T0 + 2000, price_bnb: FM * 0.9, block_number: 101, log_index: 1 });
    pt(ops, '0xancSellLow', { timestamp: T0 + 3000, price_bnb: FM * 0.945, block_number: 102, log_index: 1 });
    snap('0xancSellLow', T0 + 3000, 'snapSellLow');

    // A7 K2/J1 fourmeme 1.0→0.75 sell→0.9
    reg(ops, '0xancK2', { platform: 'fourmeme' });
    pt(ops, '0xancK2', { timestamp: T0 + 1000, price_bnb: FM * 1.0, block_number: 100, log_index: 1 });
    pt(ops, '0xancK2', { timestamp: T0 + 2000, price_bnb: FM * 0.75, trade_type: 'sell', block_number: 101, log_index: 1 });
    pt(ops, '0xancK2', { timestamp: T0 + 3000, price_bnb: FM * 0.9, block_number: 102, log_index: 1 });
    snap('0xancK2', T0 + 3000, 'snapK2');
    state(ops, '0xancK2', ST_ANCHOR, 'stK2');

    // A8 J2 回升不回拨 1.4
    pt(ops, '0xancK2', { timestamp: T0 + 4000, price_bnb: FM * 1.4, block_number: 103, log_index: 1 });
    snap('0xancK2', T0 + 4000, 'snapJ2');

    // A9 J3 低开+新低 0.8→0.7 sell→0.85
    reg(ops, '0xancJ3', { platform: 'fourmeme' });
    pt(ops, '0xancJ3', { timestamp: T0 + 1000, price_bnb: FM * 0.8, block_number: 100, log_index: 1 });
    pt(ops, '0xancJ3', { timestamp: T0 + 2000, price_bnb: FM * 0.7, trade_type: 'sell', block_number: 101, log_index: 1 });
    pt(ops, '0xancJ3', { timestamp: T0 + 3000, price_bnb: FM * 0.85, block_number: 102, log_index: 1 });
    snap('0xancJ3', T0 + 3000, 'snapJ3');

    // A10 flap FL→2FL
    reg(ops, '0xancFlap', { platform: 'flap' });
    pt(ops, '0xancFlap', { timestamp: T0 + 1000, price_bnb: FL, block_number: 100, log_index: 1 });
    pt(ops, '0xancFlap', { timestamp: T0 + 2000, price_bnb: FL * 2, block_number: 101, log_index: 1 });
    snap('0xancFlap', T0 + 2000, 'snapFlap');

    // A11 flap quote 2FL→3FL
    reg(ops, '0xancQuote', { platform: 'flap' });
    pt(ops, '0xancQuote', { timestamp: T0 + 1000, price_bnb: FL * 2, quote_token: '0xquote', block_number: 100, log_index: 1 });
    pt(ops, '0xancQuote', { timestamp: T0 + 2000, price_bnb: FL * 3, quote_token: '0xquote', block_number: 101, log_index: 1 });
    snap('0xancQuote', T0 + 2000, 'snapQuote');

    // A12 gang 旧口径
    reg(ops, '0xancGang', { platform: 'gang' });
    pt(ops, '0xancGang', { timestamp: T0 + 1000, price_bnb: 1e-9, block_number: 100, log_index: 1 });
    pt(ops, '0xancGang', { timestamp: T0 + 2000, price_bnb: 2e-9, block_number: 101, log_index: 1 });
    snap('0xancGang', T0 + 2000, 'snapGang');
    state(ops, '0xancGang', ST_ANCHOR, 'stGang');

    // A13 仅尘 tick
    reg(ops, '0xancDust', { platform: 'fourmeme' });
    pt(ops, '0xancDust', { timestamp: T0 + 1000, price_bnb: 1e-6, bnb_amount: 0.00001, block_number: 100, log_index: 1 });
    snap('0xancDust', T0 + 1000, 'snapDust');

    // A14 outlier/尘不砸锚（J6）
    reg(ops, '0xancOut', { platform: 'fourmeme' });
    for (let i = 1; i <= 3; i++) {
        pt(ops, '0xancOut', { timestamp: T0 + i * 500, price_bnb: FM * 1.0, block_number: 100 + i, log_index: 1 });
    }
    pt(ops, '0xancOut', { timestamp: T0 + 2500, price_bnb: FM * 0.0005, block_number: 104, log_index: 1 });
    pt(ops, '0xancOut', { timestamp: T0 + 3000, price_bnb: FM * 0.2, bnb_amount: 0.00001, block_number: 105, log_index: 1 });
    pt(ops, '0xancOut', { timestamp: T0 + 4000, price_bnb: FM * 0.95, block_number: 106, log_index: 1 });
    snap('0xancOut', T0 + 4000, 'snapOut');

    // A15 minVsFirstPrice 1e-6→8e-7
    reg(ops, '0xancMinFirst', { platform: 'fourmeme' });
    pt(ops, '0xancMinFirst', { timestamp: T0 + 1000, price_bnb: 1e-6, block_number: 100, log_index: 1 });
    pt(ops, '0xancMinFirst', { timestamp: T0 + 2000, price_bnb: 8e-7, block_number: 101, log_index: 1 });
    snap('0xancMinFirst', T0 + 2000, 'snapMinFirst');

    // A16 锚间分叉（K2 形状 + 峰 1.2）
    reg(ops, '0xancDiverge', { platform: 'fourmeme' });
    pt(ops, '0xancDiverge', { timestamp: T0 + 1000, price_bnb: FM * 1.0, block_number: 100, log_index: 1 });
    pt(ops, '0xancDiverge', { timestamp: T0 + 2000, price_bnb: FM * 0.75, trade_type: 'sell', block_number: 101, log_index: 1 });
    pt(ops, '0xancDiverge', { timestamp: T0 + 3000, price_bnb: FM * 1.2, block_number: 102, log_index: 1 });
    pt(ops, '0xancDiverge', { timestamp: T0 + 4000, price_bnb: FM * 0.9, trade_type: 'sell', block_number: 103, log_index: 1 });
    snap('0xancDiverge', T0 + 4000, 'snapDiverge');
    state(ops, '0xancDiverge', ST_ANCHOR, 'stDiverge');

    return mkDef('fa-t4c-anchors-001', {
        description: '价格/市值锚族 #1–#7：fourmeme/flap/quote/gang/缺平台旧口径；T130 首买地板、T134 滚动最低、T170b currentVsFloor 不含滚动最低、T145 launchMin、T213 athVsLaunch 首可靠价锚、T234 athVsFloor 地板锚、minVsFirst、尘/outlier 不砸锚、锚间分叉',
        ops,
        notes: '真实 tick 流；全部 emitFactors:false + buildFactorMap 显式快照；T4c anchors 字面量恒算无 _need 门控。',
    });
}

// ───────────────────────── 3. fa-t4c-mcap-001 ─────────────────────────

function buildMcap001() {
    const ops = [];
    const tok = '0xmcap1';
    reg(ops, tok, { platform: 'fourmeme' });
    pt(ops, tok, { timestamp: T0 + 1000, price_bnb: 2e-6, block_number: 100, log_index: 1 });
    pt(ops, tok, { timestamp: T0 + 2000, price_bnb: 1.6e-6, trade_type: 'sell', block_number: 101, log_index: 1 });
    build(ops, tok, T0 + 2000, 'snapDrop');
    state(ops, tok, ['_relHighestPriceBnb', '_relHighestAt', 'highestPriceBnb', 'highestPriceAt', 'currentPriceBnb', '_priceSeries'], 'stDrop');

    // 新高
    pt(ops, tok, { timestamp: T0 + 3000, price_bnb: 2.4e-6, block_number: 102, log_index: 1 });
    build(ops, tok, T0 + 3000, 'snapNewHigh');
    state(ops, tok, ['_relHighestPriceBnb', '_relHighestAt', 'highestPriceBnb', 'highestPriceAt', 'currentPriceBnb'], 'stNewHigh');

    // 持平（严格 > 才更新 relHighestAt）
    pt(ops, tok, { timestamp: T0 + 4000, price_bnb: 2.4e-6, trade_type: 'sell', block_number: 103, log_index: 1 });
    build(ops, tok, T0 + 4000, 'snapTie');
    state(ops, tok, ['_relHighestPriceBnb', '_relHighestAt', 'highestPriceBnb', 'highestPriceAt'], 'stTie');

    // 回落
    pt(ops, tok, { timestamp: T0 + 5000, price_bnb: 2.0e-6, trade_type: 'sell', block_number: 104, log_index: 1 });
    build(ops, tok, T0 + 5000, 'snapFall');
    state(ops, tok, ['_relHighestPriceBnb', '_relHighestAt', 'highestPriceBnb', 'currentPriceBnb'], 'stFall');

    // 尘 tick：任意接受价轨更新 highestPriceBnb/priceSeries，不进可靠价 _relHighest
    pt(ops, tok, { timestamp: T0 + 6500, price_bnb: 3e-6, bnb_amount: 0.0005, block_number: 105, log_index: 1 });
    build(ops, tok, T0 + 6500, 'snapDustAny');
    state(ops, tok, ['_relHighestPriceBnb', '_relHighestAt', 'highestPriceBnb', 'highestPriceAt', 'currentPriceBnb', '_priceSeries', '_relPriceTrend'], 'stDustAny');

    // outlier：任何轨都不进
    pt(ops, tok, { timestamp: T0 + 7000, price_bnb: 1e-12, block_number: 106, log_index: 1 });
    build(ops, tok, T0 + 7000, 'snapOutlier');
    state(ops, tok, ['_relHighestPriceBnb', '_relHighestAt', 'highestPriceBnb', 'currentPriceBnb', '_priceSeries', '_relPriceTrend'], 'stOutlier');

    // 无 supply：mcapFromPeakPct null
    reg(ops, '0xmcapNoSup', { platform: 'fourmeme', totalSupply: 0 });
    pt(ops, '0xmcapNoSup', { timestamp: T0 + 1000, price_bnb: 2e-6, block_number: 200, log_index: 1 });
    build(ops, '0xmcapNoSup', T0 + 1000, 'snapNoSupply');

    // 空态
    reg(ops, '0xmcapEmpty', { platform: 'fourmeme' });
    build(ops, '0xmcapEmpty', T0 + 60000, 'snapEmpty');

    // _postPeak* 清零（sell tick 避 T4g 买入累计写点）
    const tp = '0xmcapPost';
    reg(ops, tp, { platform: 'fourmeme' });
    pt(ops, tp, { timestamp: T0 + 1000, price_bnb: 2e-6, trade_type: 'sell', block_number: 300, log_index: 1 });
    patch(ops, tp, {
        _postPeakBuyBnb: 0.5, _postPeakBuyCnt: 3,
        _postPeakSmallBuyBnb08: 0.2, _postPeakSmallBuyCnt10: 2,
    });
    state(ops, tp, ['_relHighestPriceBnb', '_relHighestAt', '_postPeakBuyBnb', '_postPeakBuyCnt', '_postPeakSmallBuyBnb08', '_postPeakSmallBuyCnt10'], 'stPostPatched');
    // 非新高：不清零
    pt(ops, tp, { timestamp: T0 + 2000, price_bnb: 1.5e-6, trade_type: 'sell', block_number: 301, log_index: 1 });
    state(ops, tp, ['_relHighestPriceBnb', '_relHighestAt', '_postPeakBuyBnb', '_postPeakBuyCnt', '_postPeakSmallBuyBnb08', '_postPeakSmallBuyCnt10'], 'stPostNonPeak');
    // 新高：清零 + relHighestAt 更新
    pt(ops, tp, { timestamp: T0 + 3000, price_bnb: 3e-6, trade_type: 'sell', block_number: 302, log_index: 1 });
    state(ops, tp, ['_relHighestPriceBnb', '_relHighestAt', '_postPeakBuyBnb', '_postPeakBuyCnt', '_postPeakSmallBuyBnb08', '_postPeakSmallBuyCnt10'], 'stPostCleared');
    build(ops, tp, T0 + 3000, 'snapPost');

    return mkDef('fa-t4c-mcap-001', {
        description: 'mcapFromPeakPct（创新高=0/回撤/无 supply/无峰 null）+ 任意接受价 highestPriceBnb 与可靠价 _relHighestPriceBnb 双轨差异 + _relHighestAt 首次达峰 + _postPeak* 新峰清零（非峰保持）',
        ops,
        notes: '_postPeak* 清零用 sell tick（避开 T4g 买入累计写点）；尘 tick 进 _priceSeries/highestPriceBnb 不进 _relPriceTrend/_relHighest。',
    });
}

// ───────────────────────── 4. fa-t4c-windowfloor-001 ─────────────────────────

function buildWindowFloor001() {
    const ops = [];
    // 纯函数真值表（A1–A3）
    call(ops, 'callWindowFloorStats', { arr: null, lastPruned: null, now: T0 + 200000, winSec: 180 }, 'wNull');
    call(ops, 'callWindowFloorStats', { arr: [], lastPruned: null, now: T0 + 200000, winSec: 180 }, 'wEmpty');
    call(ops, 'callWindowFloorStats', { arr: [{ ts: T0, price: 1e-8 }], lastPruned: null, now: 0, winSec: 180 }, 'wNow0');
    call(ops, 'callWindowFloorStats', {
        arr: [{ ts: T0 + 1000, price: 1e-8 }, { ts: T0 + 100000, price: 1.2e-8 }],
        lastPruned: null, now: T0 + 180000, winSec: 180,
    }, 'wShort');
    call(ops, 'callWindowFloorStats', {
        arr: [{ ts: T0, price: 1.5e-8 }, { ts: T0 + 60000, price: 1.2e-8 }, { ts: T0 + 180000, price: 1.4e-8 }],
        lastPruned: null, now: T0 + 180000, winSec: 180,
    }, 'wExact');
    call(ops, 'callWindowFloorStats', {
        arr: [{ ts: T0, price: 0.9e-8 }, { ts: T0 + 10000, price: 1.2e-8 }, { ts: T0 + 180000, price: 1.3e-8 }],
        lastPruned: null, now: T0 + 180000, winSec: 180,
    }, 'wAnchorLow');
    call(ops, 'callWindowFloorStats', {
        arr: [{ ts: T0, price: 0.5e-8 }, { ts: T0, price: 1.1e-8 }, { ts: T0 + 90000, price: 1.3e-8 }],
        lastPruned: null, now: T0 + 180000, winSec: 180,
    }, 'wSameSecCut');
    call(ops, 'callWindowFloorStats', {
        arr: [{ ts: T0, price: 1.2e-8 }, { ts: T0 + 100000, price: 1.5e-8 }, { ts: T0 + 200000, price: 0.3e-8 }],
        lastPruned: null, now: T0 + 180000, winSec: 180,
    }, 'wFuture');
    call(ops, 'callWindowFloorStats', {
        arr: [{ ts: T0 + 700000, price: 1.3e-8 }],
        lastPruned: { ts: T0 + 50000, price: 1.1e-8 }, now: T0 + 700000, winSec: 180,
    }, 'wLastPruned');
    call(ops, 'callWindowFloorStats', {
        arr: [{ ts: T0 + 700000, price: 1.3e-8 }],
        lastPruned: { ts: T0 + 600000, price: 1.1e-8 }, now: T0 + 700000, winSec: 180,
    }, 'wLastPrunedLate');
    call(ops, 'callDualWindowFloorStats', {
        arr: [{ ts: T0, price: 1.5e-8 }, { ts: T0 + 60000, price: 1.2e-8 }, { ts: T0 + 180000, price: 1.4e-8 }],
        lastPruned: null, now: T0 + 180000,
    }, 'dExact');
    call(ops, 'callDualWindowFloorStats', {
        arr: [{ ts: T0, price: 1.2e-8 }, { ts: T0 + 1000, price: 1.1e-8 }, { ts: T0 + 60000, price: 1.3e-8 }, { ts: T0 + 120000, price: 1.2e-8 }],
        lastPruned: null, now: T0 + 120000,
    }, 'd60Boundary');
    call(ops, 'callDualWindowFloorStats', {
        arr: [{ ts: T0 + 700000, price: 1.3e-8 }],
        lastPruned: { ts: T0 + 50000, price: 1.1e-8 }, now: T0 + 700000,
    }, 'dLastPruned');

    // 200 组随机 reference（A4）
    const batchSeed = 20261214;
    const rnd = (() => { const R = mulberry32(batchSeed); return R; })();
    const cases = [];
    const refs = [];
    for (let trial = 0; trial < 200; trial++) {
        const n = Math.floor(rnd() * 35);
        let t = T0 + Math.floor(rnd() * 100) * 1000;
        const lp = rnd() < 0.4 ? { ts: t - Math.floor(1 + rnd() * 400) * 1000, price: (5 + rnd() * 20) * 1e-9 } : null;
        const arr = [];
        for (let i = 0; i < n; i++) {
            t += rnd() < 0.2 ? 0 : Math.floor(1 + rnd() * 25) * 1000;
            arr.push({ ts: t, price: (5 + rnd() * 25) * 1e-9 });
        }
        const now = T0 + Math.floor(rnd() * 600) * 1000;
        cases.push({ arr, lastPruned: lp, now, winSec: 180 });
        refs.push({ arr, lp, now });
    }
    call(ops, 'callWindowFloorBatch', { cases }, 'random200');

    // 真实 FA 满 180s/未满/满 300s/outlier/尘/prune lastPruned（A6–A8）
    const tok = '0xwf180';
    reg(ops, tok, { platform: 'flap' });
    pt(ops, tok, { timestamp: T0 + 1000, price_bnb: 1.2e-8, bnb_amount: 0.3, block_number: 100, log_index: 1, sender_address: '0xw1', trader_address: '0xw1', token_amount: 2.5e7 });
    build(ops, tok, T0 + 100000, 'snapEarly');
    pt(ops, tok, { timestamp: T0 + 10000, price_bnb: 1.2e-8, bnb_amount: 0.2, block_number: 101, log_index: 1, sender_address: '0xw1b', trader_address: '0xw1b', token_amount: 1e7 });
    pt(ops, tok, { timestamp: T0 + 20000, price_bnb: 1.2e-8, bnb_amount: 0.2, block_number: 102, log_index: 1, sender_address: '0xw1c', trader_address: '0xw1c', token_amount: 1e7 });
    pt(ops, tok, { timestamp: T0 + 50000, price_bnb: 1e-12, bnb_amount: 0.2, block_number: 103, log_index: 1, sender_address: '0xw2', trader_address: '0xw2', token_amount: 1e7 });
    pt(ops, tok, { timestamp: T0 + 55000, price_bnb: 1e-9, bnb_amount: 0.001, block_number: 104, log_index: 1, sender_address: '0xw2b', trader_address: '0xw2b', token_amount: 1e6 });
    for (let i = 1; i <= 6; i++) {
        pt(ops, tok, {
            timestamp: T0 + 1000 + i * 30000, price_bnb: (1.1 + i * 0.05) * 1e-8, bnb_amount: 0.2,
            block_number: 105 + i, log_index: 1, sender_address: `0xw${i + 2}`, trader_address: `0xw${i + 2}`, token_amount: 1e7,
        });
    }
    clearBBA(ops, tok);
    build(ops, tok, T0 + 181000, 'snap181');
    for (let i = 0; i < 70; i++) {
        pt(ops, tok, {
            timestamp: T0 + 200000 + i * 2000, price_bnb: 1.3e-8, bnb_amount: 0.1,
            block_number: 200 + i, log_index: 1, sender_address: `0xp${i % 10}`, trader_address: `0xp${i % 10}`, token_amount: 5e6,
        });
    }
    pt(ops, tok, {
        timestamp: T0 + 1038000, price_bnb: 1.4e-8, bnb_amount: 0.2, block_number: 900,
        log_index: 1, sender_address: '0xlast', trader_address: '0xlast', token_amount: 1e7,
    });
    state(ops, tok, ['_relPriceTrend', '_relPriceTrendLastPruned'], 'stPrune');
    clearBBA(ops, tok);
    build(ops, tok, T0 + 1038000, 'snapPostPrune');

    // priceVsMean180Pct 分子用 currentPriceBnb（尘 tick 改任意接受价不改可靠价）
    const tm = '0xwfMean';
    reg(ops, tm, { platform: 'flap' });
    pt(ops, tm, { timestamp: T0 + 1000, price_bnb: 1e-8, bnb_amount: 0.1, block_number: 100, log_index: 1, sender_address: '0xm', trader_address: '0xm', token_amount: 1e7 });
    pt(ops, tm, { timestamp: T0 + 2000, price_bnb: 1.5e-8, bnb_amount: 0.0005, block_number: 101, log_index: 1, sender_address: '0xm2', trader_address: '0xm2', token_amount: 1e6 });
    clearBBA(ops, tm);
    build(ops, tm, T0 + 5000, 'snapMeanDiv');
    state(ops, tm, ['_relPriceBnb', 'currentPriceBnb', '_relPriceTrend', '_priceSeries'], 'stMeanDiv');

    // defer 直推 vs 乱序 defer 等价（A9）
    const rows = [
        { blk: 100, ts: T0, price: 1.1e-8, bnb: 0.3, type: 'buy', w: '0xa' },
        { blk: 110, ts: T0 + 30000, price: 1.2e-8, bnb: 0.2, type: 'buy', w: '0xb' },
        { blk: 120, ts: T0 + 60000, price: 1.05e-8, bnb: 0.2, type: 'sell', w: '0xc' },
        { blk: 130, ts: T0 + 100000, price: 1.3e-8, bnb: 0.3, type: 'buy', w: '0xd' },
        { blk: 140, ts: T0 + 140000, price: 1.25e-8, bnb: 0.2, type: 'buy', w: '0xe' },
        { blk: 150, ts: T0 + 180000, price: 1.4e-8, bnb: 0.2, type: 'buy', w: '0xf' },
        { blk: 160, ts: T0 + 300000, price: 1.35e-8, bnb: 0.2, type: 'buy', w: '0xg' },
        { blk: 170, ts: T0 + 310000, price: 1.45e-8, bnb: 0.25, type: 'buy', w: '0xh' },
    ];
    const armCfg = cfg({ fourmemeWs: { factorParams: {} } });
    reg(ops, '0xwfD', { platform: 'flap' });
    for (const r of rows) pt(ops, '0xwfD', { timestamp: r.ts, price_bnb: r.price, bnb_amount: r.bnb, trade_type: r.type, block_number: r.blk, log_index: 1, sender_address: r.w, trader_address: r.w, token_amount: 1e7 });
    clearBBA(ops, '0xwfD');
    build(ops, '0xwfD', T0 + 310000, 'snapDirect');
    newFa(ops, 'wfShuf', armCfg, T0 + 310000);
    reg(ops, '0xwfS', { platform: 'flap' }, 'wfShuf');
    for (const r of rows) pt(ops, '0xwfS', { timestamp: r.ts, price_bnb: r.price, bnb_amount: r.bnb, trade_type: r.type, block_number: r.blk, log_index: 1, sender_address: r.w, trader_address: r.w, token_amount: 1e7 }, 'wfShuf', false, true);
    for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i];
        awt(ops, '0xwfS', { timestamp: r.ts, price_bnb: r.price, bnb_amount: r.bnb, trade_type: r.type, block_number: r.blk, log_index: 1, sender_address: r.w, trader_address: r.w, token_amount: 1e7 }, 'wfShuf');
    }
    clearBBA(ops, '0xwfS', 'wfShuf');
    build(ops, '0xwfS', T0 + 310000, 'snapShuf', 'wfShuf');
    state(ops, '0xwfS', ['_relPriceTrend', '_relPriceTrendLastPruned'], 'stShuf', 'wfShuf');

    return mkDef('fa-t4c-windowfloor-001', {
        description: 'windowFloorStats/_dualWindowFloorStats 真值表（A1–A3）+ 200 组随机 reference（A4）+ 真 FA 满 180s/未满/300s/outlier/尘/超 600s 裁剪 lastPruned（A6–A8）+ priceVsMean180Pct 分子 currentPriceBnb（尘 tick 分叉）+ relTrades60s 恰界 + defer 乱序等价（A9）',
        ops,
        config: cfg(),
        seed: batchSeed,
        pathDependent: true,
        notes: '200 组随机 case 经 callWindowFloorBatch（真实 JS 调 windowFloorStats+_dualWindowFloorStats）；真 FA 臂 build 前 patch _blockBuyAgg 空 Map 隔离 T4e 写点；defer 臂乱序 apply 与直推 7 键应逐位一致。',
    });
}

// ───────────────────────── 5. fa-t4c-trenddet-001 ─────────────────────────

function buildTrenddet001() {
    const ops = [];
    const det = (which, method, input, expectId, config) => {
        const op = { op: 'callDetector', which, method, input, expectId };
        if (config !== undefined) op.config = config;
        ops.push(op);
    };
    const getDet = (expectId) => ops.push({ op: 'getDetectors', expectId });

    getDet('detDefaults');
    // 默认 Trend 锚（§3.4）
    getDet('detDefaults2');
    det('trend', 'calculateCV', [1, 2, 3, 4, 5, 6], 'tdCv6');
    det('trend', 'linearRegressionSlope', [1, 2, 3, 4, 5, 6], 'tdSlope6');
    det('trend', 'median', [3, 1, 2, 4], 'tdMedianEven');
    det('trend', 'median', [3, 1, 2], 'tdMedianOdd');
    det('trend', 'confirmDirection', [1, 2, 3, 4, 5, 6], 'tdConfirm6');
    det('trend', 'calculateTrendStrength', [1, 2, 3, 4, 5, 6], 'tdStrength6');
    det('trend', 'fourStepMethod', [1, 2, 3, 4, 5, 6], 'tdFourStepPass');
    det('trend', 'fourStepMethod', [1, 1, 1, 1, 1, 1], 'tdFourStepFlat');
    det('trend', 'detect', [1, 2, 3, 4, 5, 6, 7, 8], 'tdDetect8');
    det('trend', 'detect', [1, 2, 3, 4, 5, 6], 'tdDetect6');
    det('trend', 'detect', [1, 1, 1, 1, 1, 1], 'tdDetectFlat');
    det('trend', 'detect', [1, 2, 3], 'tdDetectShort');
    det('trend', 'detect', null, 'tdDetectNull');
    det('trend', 'detect', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'tdDetect10');
    det('trend', 'confirmDirection', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'tdConfirm10');
    det('trend', 'calculateTrendStrength', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'tdStrength10');
    det('trend', 'calculateCV', [0, 0, 0, 0], 'tdCvZero');
    det('trend', 'calculateCV', [1], 'tdCvOne');
    det('trend', 'linearRegressionSlope', [1], 'tdSlopeOne');

    // 默认 Holder 锚
    det('holderTrend', 'calculateCV', [1, 2, 3, 4, 5, 6], 'hdCv6');
    det('holderTrend', 'confirmDirection', [1, 2, 3, 4, 5, 6], 'hdConfirm6');
    det('holderTrend', 'calculateTrendStrength', [1, 2, 3, 4, 5, 6], 'hdStrength6');
    det('holderTrend', 'detect', [1, 2, 3, 4, 5, 6, 7, 8], 'hdDetect8');
    det('holderTrend', 'detect', [1, 2, 3], 'hdDetectShort');
    det('holderTrend', 'detect', null, 'hdDetectNull');
    det('holderTrend', 'calculateDecreaseStats', [1, 2, 3, 2, 1, 0], 'hdDecreaseStats');
    det('holderTrend', 'calculateDecreaseStats', [3], 'hdDecreaseStatsOne');
    det('holderTrend', 'calculateDecreaseStats', null, 'hdDecreaseStatsNull');
    det('holderTrend', 'calculateDecreaseStats', [1, 2], 'hdDecreaseStatsTwo');
    getDet('detDefaultsAfterUse');

    // 构造归一化：|| vs ??、0/NaN/null/undefined
    det('trend', 'calculateCV', [1, 2, 3, 4, 5, 6], 'tdCfgFalsy', {
        minDataPoints: 0, maxDataPoints: 0, cvThreshold: null, scoreThreshold: 0,
        totalReturnThreshold: 0, riseRatioThreshold: 0, minSlopeThreshold: 0,
    });
    getDet('detTrendFalsy');
    det('trend', 'calculateCV', [1, 2, 3, 4, 5, 6], 'tdCfgKeepZero', {
        minDataPoints: 2, maxDataPoints: -3, cvThreshold: 0, scoreThreshold: 1,
        totalReturnThreshold: 1, riseRatioThreshold: 0.25, minSlopeThreshold: 5,
    });
    getDet('detTrendKeepZero');
    det('trend', 'calculateCV', [1, 2, 3, 4, 5, 6], 'tdCfgNaN', {
        minDataPoints: NaN, maxDataPoints: NaN, cvThreshold: NaN, scoreThreshold: NaN,
        totalReturnThreshold: NaN, riseRatioThreshold: NaN, minSlopeThreshold: NaN,
    });
    getDet('detTrendNaN');
    det('holderTrend', 'calculateCV', [1, 2, 3, 4, 5, 6], 'hdCfgFalsy', {
        minDataPoints: 0, maxDataPoints: 0, cvThreshold: null, scoreThreshold: 0,
        growthRatioThreshold: 0, riseRatioThreshold: 0, minSlopeThreshold: 0,
    });
    getDet('detHolderFalsy');
    det('holderTrend', 'calculateCV', [1, 2, 3, 4, 5, 6], 'hdCfgKeepZero', {
        minDataPoints: 2, maxDataPoints: -3, cvThreshold: 0, scoreThreshold: 1,
        growthRatioThreshold: 1, riseRatioThreshold: 0.25, minSlopeThreshold: 5,
    });
    getDet('detHolderKeepZero');
    // -0 编码/保留（nullish 检查不吞 -0）
    det('trend', 'calculateCV', [1], 'tdCfgNegZero', { minSlopeThreshold: -0, scoreThreshold: -0 });
    getDet('detTrendNegZero');

    // 阈值边界（含端）
    det('trend', 'fourStepMethod', [1, 2, 3, 4, 5, 6], 'tdCvEqBlocks', { cvThreshold: 0.48795003647426655 });
    det('trend', 'fourStepMethod', [1, 2, 3, 4, 5, 6], 'tdCvJustBelow', { cvThreshold: 0.4879500364742664 });
    det('trend', 'detect', [1, 2, 3, 4, 5, 6], 'tdScoreEqPass', { scoreThreshold: 80 });
    det('trend', 'detect', [1, 2, 3, 4, 5, 6], 'tdScoreJustAbove', { scoreThreshold: 80.0000001 });
    det('trend', 'detect', [1, 2, 3, 4, 5, 6], 'tdReturnEqBlocks', { totalReturnThreshold: 500 });
    det('trend', 'detect', [1, 2, 3, 4, 5, 6], 'tdReturnJustBelow', { totalReturnThreshold: 499.999999 });
    det('trend', 'detect', [1, 2, 3, 4, 5, 6], 'tdRiseEqBlocks', { riseRatioThreshold: 1 });
    det('trend', 'detect', [1, 2, 3, 4, 5, 6], 'tdRiseJustBelow', { riseRatioThreshold: 0.999999 });
    det('trend', 'detect', [1, 2, 3, 4, 5, 6], 'tdMaxLessMin', { minDataPoints: 6, maxDataPoints: 3 });
    det('holderTrend', 'detect', [1, 2, 3, 4, 5, 6], 'hdGrowthEqBlocks', { growthRatioThreshold: 500 });
    det('holderTrend', 'detect', [1, 2, 3, 4, 5, 6], 'hdGrowthJustBelow', { growthRatioThreshold: 499.999999 });
    det('holderTrend', 'detect', [1, 2, 3, 4, 5, 6, 7, 8], 'hdRiseEqBlocks', { riseRatioThreshold: 1 });

    // updateConfig：!== undefined（null 写入）、undefined 不写、minSlopeThreshold 不更新
    det('trend', 'calculateCV', [1], 'tdCfgBeforeUpdate', { minDataPoints: 6, scoreThreshold: 30, minSlopeThreshold: 0.02 });
    ops.push({
        op: 'callDetector', which: 'trend', method: 'updateConfig',
        input: { minDataPoints: null, maxDataPoints: 8, cvThreshold: 0, scoreThreshold: undefined, riseRatioThreshold: 0.25, minSlopeThreshold: 99 },
    });
    getDet('detTrendAfterUpdate');
    ops.push({ op: 'callDetector', which: 'trend', method: 'updateConfig', input: { minDataPoints: 6, maxDataPoints: Infinity } });
    getDet('detTrendAfterUpdate2');
    det('holderTrend', 'calculateCV', [1], 'hdCfgBeforeUpdate', { minDataPoints: 6, scoreThreshold: 30, minSlopeThreshold: 0.01 });
    ops.push({
        op: 'callDetector', which: 'holderTrend', method: 'updateConfig',
        input: { minDataPoints: null, maxDataPoints: 8, cvThreshold: 0, scoreThreshold: undefined, growthRatioThreshold: 7, riseRatioThreshold: 0.25, minSlopeThreshold: 99 },
    });
    getDet('detHolderAfterUpdate');
    return mkDef('fa-t4c-trenddet-001', {
        description: 'TrendDetector/HolderTrendDetector 全方法：构造默认与 ||/?? 归一化（0/NaN/null/undefined）、updateConfig（!==undefined、null 写入、minSlopeThreshold 不更新）、_calculateCV/_calculateLinearRegressionSlope/_median/_confirmDirection/_calculateTrendStrength/_fourStepMethod（四步含端 + direction.passed undefined 永不拦截 quirk）/detect（滑动前缀/insufficient/not_passed/direction:undefined）/calculateDecreaseStats',
        ops,
        notes: '全部经 callDetector/getDetectors 真实调用 JS 类；direction:undefined 以 $jsUndefined 编码；Infinity 以 $jsNumber 编码；FA 仅用 _calculateCV/_confirmDirection/_calculateTrendStrength，测试覆盖完整类。',
    });
}

// ───────────────────────── 6. fa-t4c-trend-001 ─────────────────────────

function buildTrend001() {
    const ops = [];
    const tok6 = '0xtrend6';
    reg(ops, tok6, { platform: 'flap' });
    const M6 = [1, 1.1, 1.2, 1.3, 1.4, 1.5];
    for (let i = 0; i < 6; i++) {
        pt(ops, tok6, {
            timestamp: T0 + 1000 + i * 10000, price_bnb: 1e-6 * M6[i], bnb_amount: 0.1,
            block_number: 100 + i, log_index: 1, sender_address: `0xw${i}`, trader_address: `0xw${i}`, token_amount: 1e7,
        });
    }
    clearBBA(ops, tok6);
    build(ops, tok6, T0 + 1000 + 5 * 10000, 'snap6');
    state(ops, tok6, ['_priceSeries', '_relPriceTrend'], 'st6');

    const tok9 = '0xtrend9';
    reg(ops, tok9, { platform: 'flap' });
    const M9 = [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8];
    for (let i = 0; i < 9; i++) {
        pt(ops, tok9, {
            timestamp: T0 + 1000 + i * 10000, price_bnb: 1e-6 * M9[i], bnb_amount: 0.1,
            block_number: 100 + i, log_index: 1, sender_address: `0xw${i}`, trader_address: `0xw${i}`, token_amount: 1e7,
        });
    }
    clearBBA(ops, tok9);
    build(ops, tok9, T0 + 1000 + 8 * 10000, 'snap9');
    state(ops, tok9, ['_priceSeries'], 'st9');

    // 同 10s 桶覆盖
    const tokSame = '0xtrendSame';
    reg(ops, tokSame, { platform: 'flap' });
    pt(ops, tokSame, { timestamp: T0 + 1000, price_bnb: 1e-6, block_number: 100, log_index: 1 });
    pt(ops, tokSame, { timestamp: T0 + 5000, price_bnb: 2e-6, block_number: 101, log_index: 1 });
    clearBBA(ops, tokSame);
    build(ops, tokSame, T0 + 5000, 'snapSameBucket');
    state(ops, tokSame, ['_priceSeries'], 'stSameBucket');

    // 6 笔同 1 秒 → 同一 10s 桶 dp=1，渐进键全缺
    const tokSec = '0xtrendSec';
    reg(ops, tokSec, { platform: 'flap' });
    for (let i = 0; i < 6; i++) {
        pt(ops, tokSec, {
            timestamp: T0 + 1000 + i * 100, price_bnb: 1e-6 * (1 + i * 0.1), bnb_amount: 0.1,
            block_number: 100 + i, log_index: 1, sender_address: `0xws${i}`, trader_address: `0xws${i}`, token_amount: 1e7,
        });
    }
    clearBBA(ops, tokSec);
    build(ops, tokSec, T0 + 1600, 'snapSameSec');
    state(ops, tokSec, ['_priceSeries'], 'stSameSec');

    // 2 点（len>=2 7 键、len<4 4 键缺）
    const tok2 = '0xtrend2';
    reg(ops, tok2, { platform: 'flap' });
    pt(ops, tok2, { timestamp: T0 + 1000, price_bnb: 1e-6, block_number: 100, log_index: 1 });
    pt(ops, tok2, { timestamp: T0 + 11000, price_bnb: 1.1e-6, block_number: 101, log_index: 1 });
    clearBBA(ops, tok2);
    build(ops, tok2, T0 + 11000, 'snap2');
    state(ops, tok2, ['_priceSeries'], 'st2');

    // 4 点平盘
    const tokFlat = '0xtrendFlat';
    reg(ops, tokFlat, { platform: 'flap' });
    for (let i = 0; i < 4; i++) {
        pt(ops, tokFlat, {
            timestamp: T0 + 1000 + i * 10000, price_bnb: 1e-6, bnb_amount: 0.1,
            block_number: 100 + i, log_index: 1, sender_address: `0xf${i}`, trader_address: `0xf${i}`, token_amount: 1e7,
        });
    }
    clearBBA(ops, tokFlat);
    build(ops, tokFlat, T0 + 31000, 'snapFlat4');

    // 全 0 价序列（patch _priceSeries）：CV=0 支 / NaN 传播
    const tokZero = '0xtrendZero';
    reg(ops, tokZero, { platform: 'flap' });
    patch(ops, tokZero, baseT4cFields({
        _priceSeries: [{ bucket: 1, price: 0 }, { bucket: 2, price: 0 }, { bucket: 3, price: 0 }, { bucket: 4, price: 0 }],
    }));
    build(ops, tokZero, T0 + 40000, 'snapZeroPrice');

    // 过滤：outlier/chainLate 不进 _priceSeries；尘 tick 进
    const tokF = '0xtrendFilter';
    reg(ops, tokF, { platform: 'flap' });
    pt(ops, tokF, { timestamp: T0 + 1000, price_bnb: 1e-6, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    pt(ops, tokF, { timestamp: T0 + 2000, price_bnb: 1e-6, bnb_amount: 0.1, block_number: 101, log_index: 1 });
    pt(ops, tokF, { timestamp: T0 + 3000, price_bnb: 1e-6, bnb_amount: 0.1, block_number: 102, log_index: 1 });
    pt(ops, tokF, { timestamp: T0 + 4000, price_bnb: 1e-12, bnb_amount: 0.1, block_number: 103, log_index: 1 });
    pt(ops, tokF, { timestamp: T0 + 5000, price_bnb: 1.2e-6, bnb_amount: 0.0005, block_number: 104, log_index: 1 });
    pt(ops, tokF, { timestamp: T0 + 6000, price_bnb: 1.3e-6, bnb_amount: 0.1, block_number: 103, log_index: 5 });
    state(ops, tokF, ['_priceSeries', '_relPriceTrend', '_relPriceBnb', 'currentPriceBnb'], 'stFilter');
    clearBBA(ops, tokF);
    build(ops, tokF, T0 + 6000, 'snapFilter');

    return mkDef('fa-t4c-trend-001', {
        description: '_priceSeries 10s 桶（同桶覆盖/跨桶追加/8 点 shift/仅 priceAccepted；outlier/chainLate 不进；尘 tick 进）+ trend* #18–#29 精确输出：6 点/9 点（8 点窗滑出）/同秒 1 桶 dp=1/2 点渐进缺席/4 点平盘/全 0 价 NaN/CV=0',
        ops,
        notes: '真实 tick 流；build 前 patch _blockBuyAgg 空 Map 隔离 T4e。',
    });
}

// ───────────────────────── 7. fa-t4c-pullback-001 ─────────────────────────

function buildPullback001() {
    const ops = [];
    const mkTok = (name) => { reg(ops, name, { platform: 'flap' }); };

    // A2/A3/A4 回调族
    const a = '0xpbA';
    mkTok(a);
    const seqA = [[T0 + 1000, 100], [T0 + 6000, 106], [T0 + 11000, 112], [T0 + 16000, 120]];
    for (let i = 0; i < seqA.length; i++) {
        pt(ops, a, { timestamp: seqA[i][0], price_bnb: seqA[i][1] * 1e-8, bnb_amount: 0.1, block_number: 100 + i, log_index: 1, sender_address: `0xpa${i}`, trader_address: `0xpa${i}`, token_amount: 1e7 });
    }
    state(ops, a, ['_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'], 'stA2');
    clearBBA(ops, a);
    build(ops, a, T0 + 16000, 'snapA2');
    // 4.7% 浅回调不分段
    pt(ops, a, { timestamp: T0 + 21000, price_bnb: 114.4e-8, bnb_amount: 0.1, block_number: 104, log_index: 1, sender_address: '0xpa4', trader_address: '0xpa4', token_amount: 1e7 });
    state(ops, a, ['_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'], 'stA3');
    // 回 120 再跌 10%
    pt(ops, a, { timestamp: T0 + 26000, price_bnb: 120e-8, bnb_amount: 0.1, block_number: 105, log_index: 1, sender_address: '0xpa5', trader_address: '0xpa5', token_amount: 1e7 });
    pt(ops, a, { timestamp: T0 + 31000, price_bnb: 108e-8, bnb_amount: 0.1, block_number: 106, log_index: 1, sender_address: '0xpa6', trader_address: '0xpa6', token_amount: 1e7 });
    state(ops, a, ['_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'], 'stA4');
    clearBBA(ops, a);
    build(ops, a, T0 + 31000, 'snapA4');

    // 5% 恰界 9501/10000 = 4.99 不记；9500 → 5 记；Math.round 13.635→13.64
    const b1 = '0xpbB1';
    mkTok(b1);
    pt(ops, b1, { timestamp: T0 + 1000, price_bnb: 10000e-8, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    pt(ops, b1, { timestamp: T0 + 2000, price_bnb: 9501e-8, bnb_amount: 0.1, block_number: 101, log_index: 1 });
    state(ops, b1, ['_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'], 'stB1');
    clearBBA(ops, b1);
    build(ops, b1, T0 + 2000, 'snapB1');
    const b2 = '0xpbB2';
    mkTok(b2);
    pt(ops, b2, { timestamp: T0 + 1000, price_bnb: 10000e-8, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    pt(ops, b2, { timestamp: T0 + 2000, price_bnb: 9500e-8, bnb_amount: 0.1, block_number: 101, log_index: 1 });
    state(ops, b2, ['_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'], 'stB2');
    clearBBA(ops, b2);
    build(ops, b2, T0 + 2000, 'snapB2');
    const b3 = '0xpbB3';
    mkTok(b3);
    pt(ops, b3, { timestamp: T0 + 1000, price_bnb: 1000e-9, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    pt(ops, b3, { timestamp: T0 + 2000, price_bnb: 863.65e-9, bnb_amount: 0.1, block_number: 101, log_index: 1 });
    state(ops, b3, ['_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'], 'stB3');
    clearBBA(ops, b3);
    build(ops, b3, T0 + 2000, 'snapB3');

    // 多回调：C1 序列（pullN=4/max=13.64）
    const c = '0xpbC1';
    mkTok(c);
    const seqC = [
        [T0 + 1000, 100], [T0 + 3000, 120], [T0 + 5000, 107], [T0 + 7000, 96],
        [T0 + 9000, 110], [T0 + 11000, 107], [T0 + 13000, 95], [T0 + 15000, 88],
        [T0 + 17000, 97], [T0 + 19000, 94],
    ];
    for (let i = 0; i < seqC.length; i++) {
        pt(ops, c, { timestamp: seqC[i][0], price_bnb: seqC[i][1] * 1e-8, bnb_amount: 0.1, block_number: 100 + i, log_index: 1, sender_address: `0xpc${i}`, trader_address: `0xpc${i}`, token_amount: 1e7 });
    }
    state(ops, c, ['_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'], 'stC1');
    clearBBA(ops, c);
    build(ops, c, T0 + 19000, 'snapC1');
    build(ops, c, T0 + 19000 + 301000, 'snapC3');

    // 非 reliable 不更新（尘/outlier/chainLate；先喂 3 笔建立 recent 窗使 outlier 判据生效）
    const d = '0xpbDry';
    mkTok(d);
    pt(ops, d, { timestamp: T0 + 1000, price_bnb: 100e-8, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    pt(ops, d, { timestamp: T0 + 1500, price_bnb: 100e-8, bnb_amount: 0.1, block_number: 101, log_index: 1 });
    pt(ops, d, { timestamp: T0 + 2000, price_bnb: 100e-8, bnb_amount: 0.1, block_number: 102, log_index: 1 });
    pt(ops, d, { timestamp: T0 + 2500, price_bnb: 50e-8, bnb_amount: 0.0005, block_number: 103, log_index: 1 });
    pt(ops, d, { timestamp: T0 + 3000, price_bnb: 1e-12, bnb_amount: 0.1, block_number: 104, log_index: 1 });
    pt(ops, d, { timestamp: T0 + 3500, price_bnb: 40e-8, bnb_amount: 0.1, block_number: 101, log_index: 1 });
    state(ops, d, ['_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'], 'stDry');
    clearBBA(ops, d);
    build(ops, d, T0 + 3500, 'snapDry');

    // 早退分支（单点/dir0 下跌）仍输出 pullN/pullMax state 值
    const e = '0xpbEarly';
    mkTok(e);
    patch(ops, e, seedTrendState([{ ts: T0 + 1000, price: 100e-8 }], { pullN: 2, pullMax: 7.5, relFirst: 100e-8 }));
    build(ops, e, T0 + 2000, 'snapEarly1');
    patch(ops, e, seedTrendState([{ ts: T0 + 1000, price: 100e-8 }, { ts: T0 + 2000, price: 98e-8 }, { ts: T0 + 3000, price: 96e-8 }], { pullN: 3, pullMax: 9.25, relFirst: 100e-8 }));
    build(ops, e, T0 + 3000, 'snapEarlyDown');

    return mkDef('fa-t4c-pullback-001', {
        description: '_trendRunMaxPrice 5% 恰界（9501 不记/9500 记）、重置峰、连续回调计数、Math.round(dd*100)/100 边界（13.635→13.64）、非 reliable（尘/outlier/chainLate）不更新、早退分支仍输出 pullN/pullMax',
        ops,
        notes: '真实 tick 流；build 前 patch _blockBuyAgg 空 Map 隔离 T4e。',
    });
}

// ───────────────────────── 8. fa-t4c-holdertrend-001 ─────────────────────────

function buildHoldertrend001() {
    const ops = [];
    const HT_FIELDS = ['_holderSeries', '_holderExSniperStartBlock', '_holderDistinctBlocks', '_holderEvents', '_holderSeriesDirty', '_holderHistorySnapshots', '_holderHistoryDeferred'];
    const buyW = (tok, w, blk, ts, li = 1, amt = 1000) => pt(ops, tok, {
        timestamp: ts, trade_type: 'buy', block_number: blk, log_index: li,
        sender_address: w, trader_address: w, token_amount: amt, bnb_amount: 0.1, price_bnb: 1e-5,
    });

    // A1 同块覆盖：1 块 2 买 → count 2
    const a = '0xhtA';
    reg(ops, a, { platform: 'flap' });
    buyW(a, '0xA', 100, T0 + 1000, 1);
    buyW(a, '0xB', 100, T0 + 1100, 2);
    state(ops, a, HT_FIELDS, 'stA1');
    clearBBA(ops, a);
    build(ops, a, T0 + 1200, 'snapA1');
    // A2/A3 新块追加 + 8 块封顶（共 9 不同块 → series 8 / distinct 9 / startBlock 104）
    for (let i = 0; i < 8; i++) {
        buyW(a, `0xC${i}`, 101 + i, T0 + 2000 + i * 500, 1);
    }
    state(ops, a, HT_FIELDS, 'stA2');
    clearBBA(ops, a);
    build(ops, a, T0 + 6000, 'snapA2');

    // A5 block null 不推进
    const an = '0xhtNullBlk';
    reg(ops, an, { platform: 'flap' });
    buyW(an, '0xN', 100, T0 + 1000, 1);
    pt(ops, an, { timestamp: T0 + 2000, block_number: null, log_index: 1, sender_address: '0xN2', trader_address: '0xN2', token_amount: 1000, price_bnb: 1e-5, bnb_amount: 0.1 });
    state(ops, an, HT_FIELDS, 'stNullBlk');

    // A6 零价 tick 照样推进 holder 桶（价格臂不推进）
    const az = '0xhtZero';
    reg(ops, az, { platform: 'flap' });
    pt(ops, az, { timestamp: T0 + 1000, block_number: 200, log_index: 1, sender_address: '0xZ', trader_address: '0xZ', token_amount: 1000, price_bnb: 0, bnb_amount: 0.1 });
    state(ops, az, ['_priceSeries', '_holderSeries', '_holderDistinctBlocks'], 'stZeroPrice');
    build(ops, az, T0 + 1500, 'snapZeroPrice');

    // A7 价格臂 10s 桶回归不变
    const ap = '0xhtPrice10s';
    reg(ops, ap, { platform: 'flap' });
    pt(ops, ap, { timestamp: T0, block_number: 300, log_index: 1, sender_address: '0xP', trader_address: '0xP', token_amount: 1000, price_bnb: 1e-5, bnb_amount: 0.1 });
    pt(ops, ap, { timestamp: T0 + 5000, block_number: 300, log_index: 2, sender_address: '0xP', trader_address: '0xP', token_amount: 1000, price_bnb: 2e-5, bnb_amount: 0.1 });
    pt(ops, ap, { timestamp: T0 + 11000, block_number: 301, log_index: 1, sender_address: '0xP2', trader_address: '0xP2', token_amount: 1000, price_bnb: 3e-5, bnb_amount: 0.1 });
    state(ops, ap, ['_priceSeries', '_holderSeries'], 'stPrice10s');

    // B1 1 块
    const b1 = '0xhtB1';
    reg(ops, b1, { platform: 'flap' });
    buyW(b1, '0xB1', 100, T0 + 1000, 1);
    clearBBA(ops, b1);
    build(ops, b1, T0 + 1500, 'snapB1');
    // B2 3 块 counts 1,2,3
    const b2 = '0xhtB2';
    reg(ops, b2, { platform: 'flap' });
    for (let i = 0; i < 3; i++) buyW(b2, `0xB2${i}`, 100 + i, T0 + 1000 + i * 100, 1);
    clearBBA(ops, b2);
    build(ops, b2, T0 + 1300, 'snapB2');
    // B3 4 块 counts 1..4
    const b3 = '0xhtB3';
    reg(ops, b3, { platform: 'flap' });
    for (let i = 0; i < 4; i++) buyW(b3, `0xB3${i}`, 100 + i, T0 + 1000 + i * 100, 1);
    state(ops, b3, HT_FIELDS, 'stB3');
    clearBBA(ops, b3);
    build(ops, b3, T0 + 1400, 'snapB3');
    // B4 6 块跌趋势 [1,2,3,2,1,0]
    const b4 = '0xhtB4';
    reg(ops, b4, { platform: 'flap' });
    buyW(b4, '0xA', 100, T0 + 1000, 1, 100);
    buyW(b4, '0xB', 101, T0 + 1100, 1, 100);
    buyW(b4, '0xC', 102, T0 + 1200, 1, 100);
    pt(ops, b4, { timestamp: T0 + 1300, trade_type: 'sell', block_number: 103, log_index: 1, sender_address: '0xA', trader_address: '0xA', token_amount: 100, price_bnb: 1e-5, bnb_amount: 0.1 });
    pt(ops, b4, { timestamp: T0 + 1400, trade_type: 'sell', block_number: 104, log_index: 1, sender_address: '0xB', trader_address: '0xB', token_amount: 100, price_bnb: 1e-5, bnb_amount: 0.1 });
    pt(ops, b4, { timestamp: T0 + 1500, trade_type: 'sell', block_number: 105, log_index: 1, sender_address: '0xC', trader_address: '0xC', token_amount: 100, price_bnb: 1e-5, bnb_amount: 0.1 });
    clearBBA(ops, b4);
    build(ops, b4, T0 + 1600, 'snapB4');
    // B5 4 块秒级
    const b5 = '0xhtB5';
    reg(ops, b5, { platform: 'flap' });
    for (let i = 0; i < 4; i++) buyW(b5, `0xB5${i}`, 200 + i, T0 + 2000 + i * 50, 1);
    clearBBA(ops, b5);
    build(ops, b5, T0 + 2200, 'snapB5');

    // E1 前 4 块全剔（4 块各 1 买）
    const e1 = '0xhtE1';
    reg(ops, e1, { platform: 'flap' });
    for (let i = 0; i < 4; i++) buyW(e1, `0xE1${i}`, 100 + i, T0 + 1000 + i * 100, 1);
    clearBBA(ops, e1);
    build(ops, e1, T0 + 1500, 'snapE1');
    // E2 块号间隔不计跳过数；第 5 个有 tick 块定型
    const e2 = '0xhtE2';
    reg(ops, e2, { platform: 'flap' });
    for (const blk of [200, 300, 400, 500]) buyW(e2, `0xG${blk}`, blk, T0 + blk, 1);
    state(ops, e2, HT_FIELDS, 'stE2');
    buyW(e2, '0xG600', 600, T0 + 600, 1);
    state(ops, e2, HT_FIELDS, 'stE2b');
    // E3 8 块 counts 1..8 → ExSniper 后 4 点 slope 1/6.5
    const e3 = '0xhtE3';
    reg(ops, e3, { platform: 'flap' });
    for (let i = 0; i < 8; i++) buyW(e3, `0xF${i}`, 100 + i, T0 + 1000 + i * 100, 1);
    state(ops, e3, HT_FIELDS, 'stE3');
    clearBBA(ops, e3);
    build(ops, e3, T0 + 1800, 'snapE3');
    // E4 狙击爆发+横盘：前 4 块 1,2,3,8；后 4 块仅占位行（token_amount 0）→ counts [8,8,8,8]
    const e4 = '0xhtE4';
    reg(ops, e4, { platform: 'flap' });
    buyW(e4, '0xA', 100, T0 + 1000, 1);
    buyW(e4, '0xB', 101, T0 + 1100, 1);
    buyW(e4, '0xC', 102, T0 + 1200, 1);
    for (const w of ['0xD', '0xE', '0xF', '0xG', '0xH']) buyW(e4, w, 103, T0 + 1300, 1);
    for (let i = 0; i < 4; i++) {
        const blk = 104 + i;
        pt(ops, e4, { timestamp: T0 + 1400 + i * 100, trade_type: 'sell', block_number: blk, log_index: 1, sender_address: `0xO${i}`, trader_address: `0xO${i}`, token_amount: 0, price_bnb: 1e-5, bnb_amount: 0.1 });
    }
    clearBBA(ops, e4);
    build(ops, e4, T0 + 2000, 'snapE4');
    // E5 12 块边界滑出：ExSniper === 旧 slope
    const e5 = '0xhtE5';
    reg(ops, e5, { platform: 'flap' });
    for (let i = 0; i < 12; i++) buyW(e5, `0xZ${i}`, 300 + i, T0 + i * 100, 1);
    clearBBA(ops, e5);
    build(ops, e5, T0 + 2000, 'snapE5');
    // E6 defer 倒序 vs 直推
    const seq = [];
    for (let i = 0; i < 10; i++) seq.push([`0xD${i}`, 400 + i, T0 + i * 100]);
    const ed = '0xhtE6D';
    reg(ops, ed, { platform: 'flap' });
    for (const [w, blk, ts] of seq) buyW(ed, w, blk, ts, 1);
    clearBBA(ops, ed);
    build(ops, ed, T0 + 3000, 'snapE6Direct');
    state(ops, ed, ['_holderSeries', '_holderExSniperStartBlock', '_holderHistorySnapshots'], 'stE6Direct');
    newFa(ops, 'htDef', cfg(), T0 + 3000);
    const ef = '0xhtE6F';
    reg(ops, ef, { platform: 'flap' }, 'htDef');
    for (const [w, blk, ts] of seq) pt(ops, ef, { timestamp: ts, trade_type: 'buy', block_number: blk, log_index: 1, sender_address: w, trader_address: w, token_amount: 1000, price_bnb: 1e-5, bnb_amount: 0.1 }, 'htDef', false, true);
    for (let i = seq.length - 1; i >= 0; i--) {
        const [w, blk, ts] = seq[i];
        awt(ops, ef, { timestamp: ts, trade_type: 'buy', block_number: blk, log_index: 1, sender_address: w, trader_address: w, token_amount: 1000, price_bnb: 1e-5, bnb_amount: 0.1 }, 'htDef');
    }
    clearBBA(ops, ef, 'htDef');
    build(ops, ef, T0 + 3000, 'snapE6Defer', 'htDef');
    state(ops, ef, ['_holderSeries', '_holderExSniperStartBlock', '_holderHistorySnapshots'], 'stE6Defer', 'htDef');

    // recent4 B1 flat2 counts [2,3,3,3,4]
    const r1 = '0xhtR4a';
    reg(ops, r1, { platform: 'flap' });
    buyW(r1, '0xA', 100, T0 + 1000, 1, 100);
    buyW(r1, '0xB', 100, T0 + 1010, 1, 100);
    buyW(r1, '0xC', 101, T0 + 1100, 1, 100);
    buyW(r1, '0xD', 102, T0 + 1200, 1, 100);
    pt(ops, r1, { timestamp: T0 + 1250, trade_type: 'sell', block_number: 102, log_index: 2, sender_address: '0xA', trader_address: '0xA', token_amount: 100, price_bnb: 1e-5, bnb_amount: 0.1 });
    buyW(r1, '0xE', 103, T0 + 1300, 1, 100);
    pt(ops, r1, { timestamp: T0 + 1350, trade_type: 'sell', block_number: 103, log_index: 2, sender_address: '0xB', trader_address: '0xB', token_amount: 100, price_bnb: 1e-5, bnb_amount: 0.1 });
    buyW(r1, '0xF', 104, T0 + 1400, 1, 100);
    clearBBA(ops, r1);
    build(ops, r1, T0 + 1500, 'snapRecent4Flat2');
    // recent4 B2 one [1,1,1,1,2]
    const r2 = '0xhtR4b';
    reg(ops, r2, { platform: 'flap' });
    buyW(r2, '0xA', 100, T0 + 1000, 1, 100);
    for (let i = 0; i < 3; i++) {
        pt(ops, r2, { timestamp: T0 + 1100 + i * 100, trade_type: 'sell', block_number: 101 + i, log_index: 1, sender_address: '0xA', trader_address: '0xA', token_amount: 10, price_bnb: 1e-5, bnb_amount: 0.1 });
    }
    buyW(r2, '0xB', 104, T0 + 1400, 1, 100);
    clearBBA(ops, r2);
    build(ops, r2, T0 + 1500, 'snapRecent4One');
    // recent4 B3 defer 5 块（全升 [1..5] → recent4RiseCount=4）
    const r3d = '0xhtR4defD';
    reg(ops, r3d, { platform: 'flap' });
    const rseq = [];
    for (let i = 0; i < 5; i++) rseq.push([`0xRD${i}`, 500 + i, T0 + 1000 + i * 100]);
    for (const [w, blk, ts] of rseq) buyW(r3d, w, blk, ts, 1);
    clearBBA(ops, r3d);
    build(ops, r3d, T0 + 2000, 'snapRecent4DeferD');
    newFa(ops, 'htR4Def', cfg(), T0 + 2000);
    const r3f = '0xhtR4defF';
    reg(ops, r3f, { platform: 'flap' }, 'htR4Def');
    for (const [w, blk, ts] of rseq) pt(ops, r3f, { timestamp: ts, trade_type: 'buy', block_number: blk, log_index: 1, sender_address: w, trader_address: w, token_amount: 1000, price_bnb: 1e-5, bnb_amount: 0.1 }, 'htR4Def', false, true);
    for (let i = rseq.length - 1; i >= 0; i--) {
        const [w, blk, ts] = rseq[i];
        awt(ops, r3f, { timestamp: ts, trade_type: 'buy', block_number: blk, log_index: 1, sender_address: w, trader_address: w, token_amount: 1000, price_bnb: 1e-5, bnb_amount: 0.1 }, 'htR4Def');
    }
    clearBBA(ops, r3f, 'htR4Def');
    build(ops, r3f, T0 + 2000, 'snapRecent4DeferF', 'htR4Def');

    // Q1 事件缓冲裁剪 quirk（defer）
    // (a) 同一 block 65 笔 → events 清空 len=0
    const q1 = '0xhtTrimSame';
    reg(ops, q1, { platform: 'flap' });
    for (let i = 0; i < 65; i++) pt(ops, q1, { timestamp: T0 + 1000 + i * 10, trade_type: 'buy', block_number: 100, log_index: i + 1, sender_address: `0xT${i}`, trader_address: `0xT${i}`, token_amount: 10, price_bnb: 1e-5, bnb_amount: 0.1 }, undefined);
    // 需要 defer：上面用 pt 默认直推；重建为 defer op
    ops.splice(ops.length - 65, 65);
    for (let i = 0; i < 65; i++) {
        const tk = tick(q1, { timestamp: T0 + 1000 + i * 10, trade_type: 'buy', block_number: 100, log_index: i + 1, sender_address: `0xT${i}`, trader_address: `0xT${i}`, token_amount: 10, price_bnb: 1e-5, bnb_amount: 0.1 });
        ops.push({ op: 'processTick', tick: tk, opts: { deferWallet: true, emitFactors: false } });
        ops.push({ op: 'applyWalletTick', tick: tk, opts: { emitFactors: false } });
    }
    state(ops, q1, ['_holderEvents', '_holderSeries', '_holderSeriesDirty', '_holderDistinctBlocks'], 'stTrimSame');

    // (b) 5 块 × 13 = 65 笔 → 清空
    const q2 = '0xhtTrim5';
    reg(ops, q2, { platform: 'flap' });
    for (let i = 0; i < 65; i++) {
        const blk = 100 + Math.floor(i / 13);
        const tk = tick(q2, { timestamp: T0 + 1000 + i * 20, trade_type: 'buy', block_number: blk, log_index: i + 1, sender_address: `0xU${i}`, trader_address: `0xU${i}`, token_amount: 10, price_bnb: 1e-5, bnb_amount: 0.1 });
        ops.push({ op: 'processTick', tick: tk, opts: { deferWallet: true, emitFactors: false } });
        ops.push({ op: 'applyWalletTick', tick: tk, opts: { emitFactors: false } });
    }
    state(ops, q2, ['_holderEvents', '_holderSeries', '_holderSeriesDirty'], 'stTrim5');

    // (c) 11 块 × 6 = 66 笔 → 保留最后 10 块 60 笔
    const q3 = '0xhtTrim11';
    reg(ops, q3, { platform: 'flap' });
    for (let i = 0; i < 66; i++) {
        const blk = 100 + Math.floor(i / 6);
        const tk = tick(q3, { timestamp: T0 + 1000 + i * 20, trade_type: 'buy', block_number: blk, log_index: i + 1, sender_address: `0xV${i}`, trader_address: `0xV${i}`, token_amount: 10, price_bnb: 1e-5, bnb_amount: 0.1 });
        ops.push({ op: 'processTick', tick: tk, opts: { deferWallet: true, emitFactors: false } });
        ops.push({ op: 'applyWalletTick', tick: tk, opts: { emitFactors: false } });
    }
    state(ops, q3, ['_holderEvents', '_holderSeries', '_holderSeriesDirty', '_holderDistinctBlocks', '_holderExSniperStartBlock'], 'stTrim11BeforeBuild');
    clearBBA(ops, q3);
    build(ops, q3, T0 + 5000, 'snapTrim11');
    state(ops, q3, ['_holderEvents', '_holderSeries', '_holderSeriesDirty', '_holderExSniperStartBlock'], 'stTrim11');

    return mkDef('fa-t4c-holdertrend-001', {
        description: 'holderTrend #30–#43：同块覆盖/新块/8 块 cap/block null 不推进/零价 tick 推进/10s 价格桶回归；B1–B5 门槛与方向；E1–E6 ExSniper 剔前 4 块/第 5 块定型/1/6.5/横盘 slope=0/12 块滑出/defer 倒序；recent4RiseCount 全升4/2/1 与 defer；Q1 >64 事件裁剪（同块 65→清空、5×13→清空、11×6→保留 60）',
        ops,
        notes: '真实 tick；build 前 patch _blockBuyAgg 空 Map 隔离 T4e；E4 横盘块用 token_amount:0 占位行（原始单测 buy 行会增 holderCount，测试链式 assert.ok 短路未测出——本 fixture 按「横盘 8」语义构造）；defer 臂乱序 apply 证明 ExSniper/序列 bit 一致。',
    });
}

// ───────────────────────── 9. fa-t4c-holderhist-001 ─────────────────────────

function histSnaps(counts, blocks, tsList) {
    return counts.map((count, i) => ({
        block: blocks ? blocks[i] : (100 + i),
        count,
        ts: tsList ? tsList[i] : (T0 + i * 500),
    }));
}

function buildHolderhist001() {
    const ops = [];
    const tok = '0xhhPure';
    reg(ops, tok, { platform: 'flap' });
    const callHist = (expectId, snaps, extra = {}) => {
        patch(ops, tok, baseT4cFields(Object.assign({
            _holderHistorySnapshots: snaps,
            _holderHistoryDeferred: false,
            _holderHistoryDirty: false,
        }, extra)));
        call(ops, 'callHolderHistoryFactors', { token: tok }, expectId);
    };
    // A1 netChange
    callHist('a1_4pts', histSnaps([1, 2, 3, 4], [1, 2, 3, 4]));
    callHist('a1_5pts', histSnaps([1, 2, 3, 4, 6], [10, 11, 12, 13, 15]));
    callHist('a1_9pts', histSnaps([9, 9, 1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 7, 8, 9]));
    callHist('a1_flat', histSnaps([3, 3, 3, 3, 3]));
    callHist('a1_down', histSnaps([5, 4, 3, 2, 1]));
    // A2 空/1 点
    callHist('a2_empty', []);
    callHist('a2_one', histSnaps([3]));
    // B1-B7 fast drawdown
    const b1ts = [0, 450, 900, 1350, 1800, 2250, 2700, 3800, 4250].map((x) => T0 + x);
    callHist('b1', histSnaps([3, 5, 6, 4, 3, 4, 4, 11, 12], [100, 101, 102, 103, 104, 105, 106, 108, 109], b1ts));
    // build one full factor snapshot for B1
    patch(ops, tok, baseT4cFields({
        _holderHistorySnapshots: histSnaps([3, 5, 6, 4, 3, 4, 4, 11, 12], [100, 101, 102, 103, 104, 105, 106, 108, 109], b1ts),
        _holderHistoryDeferred: false,
        _holderHistoryDirty: false,
    }));
    build(ops, tok, T0 + 5000, 'snapBuildB1');
    const b2ts = [0, 500, 1000, 1500, 2500, 3500, 4000].map((x) => T0 + x);
    callHist('b2', histSnaps([3, 6, 5, 3, 13, 13, 15], [10, 11, 13, 14, 16, 19, 20], b2ts));
    const b3ts = [0, 500, 1000, 1500, 2000, 2500, 3500, 4000].map((x) => T0 + x);
    callHist('b3', histSnaps([4, 6, 3, 3, 6, 7, 8, 18], [0, 1, 4, 5, 6, 7, 11, 12], b3ts));
    callHist('b4_slow1', histSnaps([5, 7, 7, 7, 6, 9, 16, 16, 16, 16, 9, 12, 20],
        [482, 483, 484, 485, 491, 493, 498, 500, 502, 504, 508, 512, 513]));
    callHist('b4_slow2', histSnaps([4, 9, 10, 11, 9, 9, 8, 8, 7, 5, 11, 13],
        [695, 696, 697, 698, 699, 700, 703, 706, 708, 709, 710, 711]));
    const b5ts = [0, 450, 900, 1350, 1800, 2250, 2700].map((x) => T0 + x);
    callHist('b5', histSnaps([8, 8, 8, 8, 8, 3, 9], [0, 1, 2, 3, 4, 5, 6], b5ts));
    const tsOk = [0, 500, 1000, 1500, 2000].map((x) => T0 + x);
    callHist('b6_abs2', histSnaps([5, 3, 9], [0, 1, 2], tsOk));
    callHist('b6_jump4', histSnaps([5, 2, 6], [0, 1, 2], tsOk));
    callHist('b6_jump3', histSnaps([5, 2, 5], [0, 1, 2], tsOk));
    callHist('b6_drop4', histSnaps([5, 2, 9], [0, 4, 5], tsOk));
    callHist('b6_rec5', histSnaps([5, 2, 9], [0, 1, 6], tsOk));
    const tsSlow = [0, 1000, 3001].map((x) => T0 + x);
    callHist('b6_2001ms', histSnaps([5, 2, 9], [0, 1, 2], tsSlow));
    callHist('b6_afterrec', histSnaps([4, 6, 3, 6, 16], [0, 1, 2, 3, 4], tsOk));
    callHist('b6_jump5line', histSnaps([5, 2, 7], [0, 1, 2], tsOk));
    const tsLine = [0, 0, 2000].map((x) => T0 + x);
    callHist('b6_line1', histSnaps([5, 2, 7], [0, 2, 3], tsLine));
    callHist('b6_line2', histSnaps([5, 2, 7], [0, 3, 7], tsLine));
    callHist('b7', histSnaps([10, 7, 12, 8, 9, 10, 12], [0, 1, 2, 3, 4, 5, 6]));

    // C1 direct 真 FA 6 块
    const T1 = T0 + 1000;
    const SEQ = [
        [0, 10, 1, 'buy', '0xA', 100], [0, 10, 2, 'buy', '0xB', 100],
        [1, 11, 1, 'buy', '0xC', 100], [1, 11, 2, 'buy', '0xD', 100], [1, 11, 3, 'sell', '0xA', 100],
        [2, 12, 1, 'buy', '0xE', 100], [2, 12, 2, 'buy', '0xF', 100], [2, 12, 3, 'buy', '0xA', 100],
        [3, 14, 1, 'sell', '0xB', 100], [3, 14, 2, 'buy', '0xG', 100],
        [4, 15, 1, 'buy', '0xH', 100], [4, 15, 2, 'sell', '0xC', 100],
        [5, 16, 1, 'buy', '0xI', 100], [5, 16, 2, 'buy', '0xJ', 100],
    ].map(([sec, blk, li, type, sender, amount]) => tick('0xhist', {
        timestamp: T1 + sec * 1000, trade_type: type, trader_address: sender, sender_address: sender,
        price_bnb: 1e-8, bnb_amount: 0.5, token_amount: amount, block_number: blk, log_index: li,
        tx_hash: `0xhist_${blk}_${li}`, platform: 'fourmeme',
    }));
    reg(ops, '0xhist', { platform: 'fourmeme' });
    for (const t of SEQ) ops.push({ op: 'processTick', tick: t, opts: { emitFactors: false } });
    clearBBA(ops, '0xhist');
    build(ops, '0xhist', T1 + 6000, 'snapC1');
    state(ops, '0xhist', ['_holderHistorySnapshots', '_holderHistoryDeferred', '_holderHistoryDirty', '_holderHistoryBlocksMap'], 'stC1');

    // C2 defer 逆序 / 交错 apply
    const arms = [
        ['hhRev', '0xhistF', [...SEQ.keys()].reverse(), 'snapC2Rev', 'stC2Rev'],
        ['hhInter', '0xhistI', [0, 5, 2, 9, 1, 6, 11, 3, 8, 12, 4, 10, 7, 13], 'snapC2Inter', 'stC2Inter'],
    ];
    for (const [inst, token, order, snapId, stId] of arms) {
        newFa(ops, inst, cfg(), T1 + 6000);
        reg(ops, token, { platform: 'fourmeme' }, inst);
        for (const t of SEQ) ops.push({ op: 'processTick', instance: inst, tick: { ...t, token_address: token }, opts: { deferWallet: true, emitFactors: false } });
        for (const i of order) ops.push({ op: 'applyWalletTick', instance: inst, tick: { ...SEQ[i], token_address: token }, opts: { emitFactors: false } });
        clearBBA(ops, token, inst);
        build(ops, token, T1 + 6000, snapId, inst);
        state(ops, token, ['_holderHistorySnapshots', '_holderHistoryDeferred', '_holderHistoryDirty', '_holderHistoryBlocksMap'], stId, inst);
    }

    // Q5 直接路径乱序迟到块（写入此刻 holderCount）
    const oops = '0xhistOops';
    reg(ops, oops, { platform: 'fourmeme' });
    pt(ops, oops, { timestamp: T0 + 5000, block_number: 105, log_index: 1, sender_address: '0xA', trader_address: '0xA', token_amount: 100, price_bnb: 1e-8, bnb_amount: 0.5 });
    pt(ops, oops, { timestamp: T0 + 4000, block_number: 104, log_index: 1, sender_address: '0xB', trader_address: '0xB', token_amount: 100, price_bnb: 1e-8, bnb_amount: 0.5 });
    state(ops, oops, ['_holderHistorySnapshots', '_holderHistoryDeferred'], 'stOops');
    // 同块 ts 取 min
    const mts = '0xhistMinTs';
    reg(ops, mts, { platform: 'fourmeme' });
    pt(ops, mts, { timestamp: T0 + 5000, block_number: 105, log_index: 1, sender_address: '0xA', trader_address: '0xA', token_amount: 100, price_bnb: 1e-8, bnb_amount: 0.5 });
    pt(ops, mts, { timestamp: T0 + 4000, block_number: 105, log_index: 2, sender_address: '0xB', trader_address: '0xB', token_amount: 100, price_bnb: 1e-8, bnb_amount: 0.5 });
    state(ops, mts, ['_holderHistorySnapshots'], 'stMinTs');
    // defer 重复块 min ts + delta 聚合 + 空钱包占位
    const da = '0xhistDefAgg';
    reg(ops, da, { platform: 'fourmeme' });
    const defTicks = [
        tick(da, { timestamp: T0 + 5000, trade_type: 'buy', block_number: 100, log_index: 1, sender_address: '0xA', trader_address: '0xA', token_amount: 100, price_bnb: 1e-8, bnb_amount: 0.5 }),
        tick(da, { timestamp: T0 + 4000, trade_type: 'buy', block_number: 100, log_index: 2, sender_address: '0xA', trader_address: '0xA', token_amount: 50, price_bnb: 1e-8, bnb_amount: 0.5 }),
        tick(da, { timestamp: T0 + 6000, trade_type: 'sell', block_number: 100, log_index: 3, sender_address: '0xB', trader_address: '0xB', token_amount: 20, price_bnb: 1e-8, bnb_amount: 0.5 }),
        tick(da, { timestamp: T0 + 7000, trade_type: 'buy', block_number: 101, log_index: 1, sender_address: null, trader_address: null, token_amount: 0, price_bnb: 1e-8, bnb_amount: 0.5 }),
        tick(da, { timestamp: T0 + 8000, trade_type: 'buy', block_number: 101, log_index: 2, sender_address: '0xC', trader_address: '0xC', token_amount: 30, price_bnb: 1e-8, bnb_amount: 0.5 }),
    ];
    for (const t of defTicks) ops.push({ op: 'processTick', tick: t, opts: { deferWallet: true, emitFactors: false } });
    for (let i = defTicks.length - 1; i >= 0; i--) ops.push({ op: 'applyWalletTick', tick: defTicks[i], opts: { emitFactors: false } });
    state(ops, da, ['_holderHistoryBlocksMap', '_holderHistoryDirty', '_holderHistoryDeferred', '_holderHistorySnapshots'], 'stDefAggBefore');
    clearBBA(ops, da);
    build(ops, da, T0 + 9000, 'snapDefAgg');
    state(ops, da, ['_holderHistorySnapshots', '_holderHistoryDirty', '_holderHistoryDeferred'], 'stDefAggAfter');

    return mkDef('fa-t4c-holderhist-001', {
        description: 'holderHistory #44–#50：A1/A2 netChange 边界 + B1–B7 fast drawdown 全阈值（3/3/4/2000/5、恰线、平台峰、多段取最大、收回后回升不计、慢速无候选）+ C1/C2 真 FA direct/defer 乱序逐点一致 + Q5 直接路径乱序迟到插入 quirk + 同块 ts min + defer 重复块 min ts/delta 聚合/空钱包占位',
        ops,
        notes: '纯逻辑臂用 patchTokenState 种 _holderHistorySnapshots 后 callHolderHistoryFactors；真 FA 臂 build 前 patch _blockBuyAgg 空 Map 隔离 T4e。',
    });
}

// ───────────────────────── 10. fa-t4c-rsi-001 ─────────────────────────

function buildRsi001() {
    const ops = [];
    // 直调 _rsi
    const dirs = {
        up15: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        down15: [15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
        flat15: new Array(15).fill(5),
        len14: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
        mixed: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 13],
        up10: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        len9: [1, 2, 3, 4, 5, 6, 7, 8, 9],
        empty: [],
        one: [5],
    };
    for (const [name, closes] of Object.entries(dirs)) {
        const period = name.endsWith('9') || name === 'up10' ? 9 : 14;
        call(ops, 'callRsi', { closes, period }, `rsi_${name}`);
    }

    // scenarioRsi 80 秒随机流（seed 42）
    const t0 = 1758600000000;
    const rsiTok = '0xrsi80';
    reg(ops, rsiTok, { createdAtMs: t0 - 1000 });
    const rng = mulberry32(42);
    let price = 100;
    for (let s = 0; s < 80; s++) {
        price = Math.max(price * (1 + (rng() - 0.5) * 0.1), 1);
        const ts = t0 + s * 1000 + 500;
        pt(ops, rsiTok, { timestamp: ts, trade_type: 'buy', price_bnb: price, bnb_amount: 0.01, block_number: 300 + s, log_index: 1, tx_hash: `0xr${s}a`, sender_address: '0xR', trader_address: '0xR', token_amount: 100 });
        pt(ops, rsiTok, { timestamp: ts + 200, trade_type: 'sell', price_bnb: price * 1.001, bnb_amount: 0.01, block_number: 300 + s, log_index: 2, tx_hash: `0xr${s}b`, sender_address: '0xR2', trader_address: '0xR2', token_amount: 50 });
    }
    pt(ops, rsiTok, { timestamp: t0 + 80500, trade_type: 'buy', price_bnb: price, bnb_amount: 0.01, block_number: 400, log_index: 1, tx_hash: '0xrFinal', sender_address: '0xR', trader_address: '0xR', token_amount: 100 });
    clearBBA(ops, rsiTok);
    build(ops, rsiTok, t0 + 80500, 'snapRsi80');
    state(ops, rsiTok, ['_secCurrent', '_secCloses', '_bar5mCurrent', '_bar5mCloses'], 'stRsi80');

    // warmup 3 秒
    const warm = '0xrsiWarm';
    reg(ops, warm, { createdAtMs: t0 });
    for (let s = 0; s < 3; s++) {
        pt(ops, warm, { timestamp: t0 + s * 1000 + 100, price_bnb: 100 + s, bnb_amount: 0.01, block_number: 500 + s, log_index: 1 });
    }
    clearBBA(ops, warm);
    build(ops, warm, t0 + 3100, 'snapWarm');

    // 5m bar 桶：同 bar 覆盖 → 9 bar null → 10 bar 有值
    const TB = 1700000100000; // 对齐 300s
    const barTok = '0xrsiBar';
    reg(ops, barTok, { createdAtMs: TB });
    pt(ops, barTok, { timestamp: TB + 1000, price_bnb: 100, bnb_amount: 0.01, block_number: 100, log_index: 1 });
    pt(ops, barTok, { timestamp: TB + 200000, price_bnb: 200, bnb_amount: 0.01, block_number: 101, log_index: 1 });
    state(ops, barTok, ['_bar5mCurrent', '_bar5mCloses', '_secCurrent', '_secCloses'], 'stBarSame');
    for (let k = 1; k <= 8; k++) {
        pt(ops, barTok, { timestamp: TB + k * 300000 + 1000, price_bnb: 200 + k * 10, bnb_amount: 0.01, block_number: 100 + k * 2, log_index: 1 });
    }
    clearBBA(ops, barTok);
    build(ops, barTok, TB + 8 * 300000 + 1000, 'snapBarNull');
    state(ops, barTok, ['_bar5mCurrent', '_bar5mCloses'], 'stBarNull');
    pt(ops, barTok, { timestamp: TB + 9 * 300000 + 1000, price_bnb: 300, bnb_amount: 0.01, block_number: 120, log_index: 1 });
    clearBBA(ops, barTok);
    build(ops, barTok, TB + 9 * 300000 + 1000, 'snapBarVal');
    state(ops, barTok, ['_bar5mCurrent', '_bar5mCloses'], 'stBarVal');

    // 秒桶：同秒覆盖 / 回退秒忽略 / 空秒不闭桶
    const secTok = '0xrsiSec';
    reg(ops, secTok, { createdAtMs: T0 });
    pt(ops, secTok, { timestamp: T0 + 10000, price_bnb: 1, bnb_amount: 0.01, block_number: 100, log_index: 1 });
    pt(ops, secTok, { timestamp: T0 + 10100, price_bnb: 1.5, bnb_amount: 0.01, block_number: 100, log_index: 2 });
    pt(ops, secTok, { timestamp: T0 + 12000, price_bnb: 2, bnb_amount: 0.01, block_number: 101, log_index: 1 });
    pt(ops, secTok, { timestamp: T0 + 11000, price_bnb: 3, bnb_amount: 0.01, block_number: 102, log_index: 1 });
    state(ops, secTok, ['_secCurrent', '_secCloses', '_bar5mCurrent', '_bar5mCloses'], 'stSec');
    clearBBA(ops, secTok);
    build(ops, secTok, T0 + 12000, 'snapSec');

    // 环形上限自定义（secRsiMaxBars 5 / bar5mRsiMaxBars 3）
    newFa(ops, 'rsiCap', cfg({ fourmemeWs: { factorParams: { secRsiMaxBars: 5, bar5mRsiMaxBars: 3 } } }), TB + 2000000);
    const capTok = '0xrsiCap';
    reg(ops, capTok, { createdAtMs: TB }, 'rsiCap');
    for (let k = 0; k < 10; k++) {
        pt(ops, capTok, { timestamp: TB + k * 150000 + 1000, price_bnb: 1 + k, bnb_amount: 0.01, block_number: 100 + k, log_index: 1 }, 'rsiCap');
    }
    state(ops, capTok, ['_secCurrent', '_secCloses', '_bar5mCurrent', '_bar5mCloses'], 'stCap', 'rsiCap');
    clearBBA(ops, capTok, 'rsiCap');
    build(ops, capTok, TB + 9 * 150000 + 1000, 'snapCap', 'rsiCap');

    // patch 读点接线门槛（14 vs 15 收盘；8 vs 9 bar + current）
    const patTok = '0xrsiPatch';
    reg(ops, patTok, { platform: 'fourmeme' });
    patch(ops, patTok, baseT4cFields({
        _secCloses: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
        _secCurrent: { sec: 14, close: 15 },
        _bar5mCloses: [1, 2, 3, 4, 5, 6, 7, 8],
        _bar5mCurrent: { bar: 8, close: 9 },
    }));
    build(ops, patTok, T0 + 60000, 'snapPatch14');
    patch(ops, patTok, baseT4cFields({
        _secCloses: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        _secCurrent: { sec: 15, close: 16 },
        _bar5mCloses: [1, 2, 3, 4, 5, 6, 7, 8, 9],
        _bar5mCurrent: { bar: 9, close: 10 },
    }));
    build(ops, patTok, T0 + 60000, 'snapPatch15');

    return mkDef('fa-t4c-rsi-001', {
        description: 'RSI #51–#52：_rsi 直调（升/降/平/14 warmup/mixed=86.666…/period9 边界）+ 80 秒随机流 rsi14Sec 全量重算对拍 + warmup null + 秒桶同秒覆盖/回退忽略/空秒不闭桶 + 5m bar 同 bar 覆盖/9 bar null/10 bar 有值 + 环形 secRsiMaxBars/bar5mRsiMaxBars 裁剪 + patch 14/15 与 8/9 门槛',
        ops,
        notes: '真实 tick 与 patch 读点双覆盖；build 前 patch _blockBuyAgg 空 Map 隔离 T4e。',
    });
}

// ───────────────────────── 11. fa-t4c-blockchg-001 ─────────────────────────

function buildBlockchg001() {
    const ops = [];
    const feedBlocks = (tok, seq) => {
        for (const [ts, blk, price] of seq) {
            pt(ops, tok, { timestamp: ts, block_number: blk, price_bnb: price, bnb_amount: 0.1, log_index: 1 });
        }
    };
    const mk = (tok) => reg(ops, tok, { platform: 'flap' });

    // A1 链维护
    const a1 = '0xbcA1';
    mk(a1);
    pt(ops, a1, { timestamp: T0, block_number: 100, price_bnb: 1e-6, log_index: 1 });
    pt(ops, a1, { timestamp: T0 + 1000, block_number: 100, price_bnb: 2e-6, log_index: 2 });
    pt(ops, a1, { timestamp: T0 + 2000, block_number: 101, price_bnb: 3e-6, log_index: 1 });
    pt(ops, a1, { timestamp: T0 + 3000, block_number: 102, price_bnb: 4e-6, log_index: 1 });
    pt(ops, a1, { timestamp: T0 + 4000, block_number: 102, price_bnb: 5e-6, log_index: 2 });
    state(ops, a1, ['_tradedBlockPrices', '_tradedBlockCount'], 'stA1');
    clearBBA(ops, a1);
    build(ops, a1, T0 + 5000, 'snapA1');

    // A2 70 块裁剪（链 49 / count 70）
    const a2 = '0xbcA2';
    mk(a2);
    const seq70 = [];
    for (let i = 0; i < 70; i++) seq70.push([T0 + i * 1000, 1000 + i, (1 + i) * 1e-6]);
    feedBlocks(a2, seq70);
    state(ops, a2, ['_tradedBlockPrices', '_tradedBlockCount'], 'stA2');
    clearBBA(ops, a2);
    build(ops, a2, T0 + 70000, 'snapA2');

    // B1 22 块 1.1^k
    const prices22 = [];
    let pp = 1e-6;
    for (let i = 0; i < 22; i++) { prices22.push(pp); pp *= 1.1; }
    const b1 = '0xbcB1';
    mk(b1);
    feedBlocks(b1, prices22.map((px, i) => [T0 + i * 1000, 100 + i, px]));
    clearBBA(ops, b1);
    build(ops, b1, T0 + 22000, 'snapB1');

    // B2 5/6/21 点边界
    const b25 = '0xbcB2a';
    mk(b25);
    feedBlocks(b25, prices22.slice(0, 5).map((px, i) => [T0 + i * 1000, 100 + i, px]));
    clearBBA(ops, b25);
    build(ops, b25, T0 + 6000, 'snapB2_5');
    const b26 = '0xbcB2b';
    mk(b26);
    feedBlocks(b26, prices22.slice(0, 6).map((px, i) => [T0 + i * 1000, 100 + i, px]));
    clearBBA(ops, b26);
    build(ops, b26, T0 + 7000, 'snapB2_6');
    const b221 = '0xbcB2c';
    mk(b221);
    feedBlocks(b221, prices22.slice(0, 21).map((px, i) => [T0 + i * 1000, 100 + i, px]));
    clearBBA(ops, b221);
    build(ops, b221, T0 + 22000, 'snapB2_21');

    // B3 空链 / 零价
    const b3 = '0xbcB3';
    mk(b3);
    clearBBA(ops, b3);
    build(ops, b3, T0 + 1000, 'snapB3Empty');
    feedBlocks(b3, [[T0, 100, 1e-6], [T0 + 1000, 101, 0]]);
    clearBBA(ops, b3);
    build(ops, b3, T0 + 2000, 'snapB3Zero');

    // B4 0x5287 形状 4 块
    const b4 = '0xbcB4';
    mk(b4);
    feedBlocks(b4, [[T0, 100, 8.69e-9], [T0 + 25000, 101, 9.392e-9], [T0 + 32000, 102, 9.5113e-9], [T0 + 34000, 103, 9.8965e-9]]);
    clearBBA(ops, b4);
    build(ops, b4, T0 + 34000, 'snapB4');

    // C1 0x732b 9 块
    const c1 = '0xbcC1';
    mk(c1);
    const seq732b = [6.0675e-9, 6.2464e-9, 6.5184e-9, 7.0767e-9, 7.2698e-9, 7.3277e-9, 7.9189e-9, 8.1849e-9, 9.3027e-9];
    feedBlocks(c1, seq732b.map((px, i) => [T0 + i * 1000, 100 + i, px]));
    clearBBA(ops, c1);
    build(ops, c1, T0 + 9000, 'snapC1');
    // C2 单块段=100
    const c2 = '0xbcC2';
    mk(c2);
    const c2seq = [[T0, 100, 6.9e-9], [T0 + 92000, 101, 7.129e-9], [T0 + 92000, 101, 7.568e-9], [T0 + 92000, 101, 8.020e-9], [T0 + 92000, 101, 8.485e-9], [T0 + 92000, 101, 8.963e-9]];
    for (let i = 0; i < c2seq.length; i++) {
        pt(ops, c2, { timestamp: c2seq[i][0], block_number: c2seq[i][1], price_bnb: c2seq[i][2], bnb_amount: 0.1, log_index: i + 1 });
    }
    clearBBA(ops, c2);
    build(ops, c2, T0 + 92000, 'snapC2');
    // C3 下跌腿 conc null
    const c3 = '0xbcC3';
    mk(c3);
    feedBlocks(c3, [[T0, 100, 1e-6], [T0 + 1000, 101, 1.2e-6], [T0 + 2000, 102, 1.128e-6]]);
    clearBBA(ops, c3);
    build(ops, c3, T0 + 3000, 'snapC3');
    // C4 腿起点晚于链首块
    const c4 = '0xbcC4';
    mk(c4);
    feedBlocks(c4, [[T0, 100, 1e-6], [T0 + 1000, 101, 1.3e-6], [T0 + 2000, 102, 1.2e-6], [T0 + 3000, 103, 1.5e-6]]);
    clearBBA(ops, c4);
    build(ops, c4, T0 + 4000, 'snapC4');

    // minMaxBlockSpan 场景
    const mr1 = '0xbcRise0';
    mk(mr1);
    feedBlocks(mr1, [[T0, 100, 1e-9]]);
    clearBBA(ops, mr1);
    build(ops, mr1, T0 + 1000, 'snapSpanNull');
    const mr2 = '0xbcRise5';
    mk(mr2);
    feedBlocks(mr2, [[T0, 100, 1.0e-9], [T0 + 3000, 101, 1.2e-9], [T0 + 6000, 102, 1.3e-9], [T0 + 9000, 103, 1.5e-9], [T0 + 12000, 104, 1.8e-9]]);
    clearBBA(ops, mr2);
    build(ops, mr2, T0 + 13000, 'snapSpan5');
    const mr3 = '0xbcRise2';
    mk(mr3);
    feedBlocks(mr3, [[T0, 100, 1.0e-9], [T0 + 3000, 101, 0.9e-9], [T0 + 6000, 102, 0.8e-9], [T0 + 9000, 103, 1.6e-9]]);
    clearBBA(ops, mr3);
    build(ops, mr3, T0 + 10000, 'snapSpan2');
    const mr4 = '0xbcRise3';
    mk(mr4);
    feedBlocks(mr4, [[T0, 100, 1.5e-9], [T0 + 3000, 101, 2.0e-9], [T0 + 6000, 102, 1.0e-9], [T0 + 9000, 103, 0.6e-9], [T0 + 12000, 104, 1.1e-9]]);
    clearBBA(ops, mr4);
    build(ops, mr4, T0 + 13000, 'snapSpan3');

    // prune survival / 复流重注册
    const sv = '0xbcSurvive';
    mk(sv);
    feedBlocks(sv, [[T0 + 1000, 100, 1e-9], [T0 + 2000, 101, 1.1e-9], [T0 + 3000, 102, 1.2e-9], [T0 + 4000, 103, 1.3e-9]]);
    clearBBA(ops, sv);
    build(ops, sv, T0 + 5000, 'snapSurviveA1');
    ops.push({
        op: 'pruneStaleTokens', maxAgeMs: 30 * 60000, heldTokens: [],
        nowMs: T0 + 5000 + 112 * 60000, expectId: 'pruned',
    });
    state(ops, sv, ['_tradedBlockPrices', '_tradedBlockCount'], 'stAfterPrune');
    ops.push({ op: 'registerToken', token: sv, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'flap', symbol: 'SV' } });
    clearBBA(ops, sv);
    build(ops, sv, T0 + 5000 + 112 * 60000 + 1000, 'snapSurviveA3');
    let blk = 104;
    let ts = T0 + 5000 + 112 * 60000 + 2000;
    for (const p of [2e-9, 3e-9, 4e-9, 5e-9, 6e-9]) {
        pt(ops, sv, { block_number: blk++, timestamp: ts, price_bnb: p, bnb_amount: 0.1, log_index: 1 });
        ts += 1000;
    }
    clearBBA(ops, sv);
    build(ops, sv, ts, 'snapSurviveA4');

    // 双实例隔离
    const script = [[200, T0 + 1000, 1e-9], [201, T0 + 2000, 1.5e-9], [202, T0 + 3000, 2e-9]];
    for (const inst of ['di1', 'di2']) {
        newFa(ops, inst, cfg(), T0 + 4000);
        reg(ops, '0xsame', { platform: 'flap' }, inst);
        for (const [b, t, p] of script) pt(ops, '0xsame', { block_number: b, timestamp: t, price_bnb: p, bnb_amount: 0.1, log_index: 1 }, inst);
        clearBBA(ops, '0xsame', inst);
        build(ops, '0xsame', T0 + 4000, `snapIso_${inst}`, inst);
        state(ops, '0xsame', ['_tradedBlockPrices', '_tradedBlockCount'], `stIso_${inst}`, inst);
    }

    return mkDef('fa-t4c-blockchg-001', {
        description: 'tradedBlkChg5/10/20Pct 与 tradedBlkCount（#76–#79）+ minMaxBlockSpan（#80）+ tradedBlkConcPct（#61）：A1–A3 链维护/裁剪、B1–B4 边界、C1–C4 块版集中度、minMaxBlockSpan null/5/2/3、跨 prune 复流重注册存活、双实例隔离',
        ops,
        notes: '真实 tick；build 前 patch _blockBuyAgg 空 Map 隔离 T4e；pruneStaleTokens 触发实例级链回填（T4a 已实现）。',
    });
}

// ───────────────────────── 12. fa-t4c-leg-gap-001 ─────────────────────────

function bbMap(entries) {
    // entries: [[blk, {t, b?, bnbB?, wallets?}], ...]
    const m = new Map();
    for (const [blk, rec] of entries) {
        const r = { t: rec.t, b: rec.b === undefined ? 0 : rec.b, wallets: new Set(rec.wallets || []) };
        if (Object.prototype.hasOwnProperty.call(rec, 'bnbB')) r.bnbB = rec.bnbB;
        m.set(blk, r);
    }
    return m;
}

function buildLegGap001() {
    const ops = [];
    const tok = '0xlg';
    reg(ops, tok, { platform: 'flap' });
    const seedAndBuild = (arr, bba, now, expectId) => {
        patch(ops, tok, seedTrendState(arr, { blockBuyAgg: bba }));
        build(ops, tok, now, expectId);
    };
    // A1 ab53 形状：96s 空窗 / 95.05 / pre 1.2 / post 0.2 / rr 600
    const arrA1 = [
        { ts: T0 + 1000, price: 0.95e-6 }, { ts: T0 + 2000, price: 1.0e-6 }, { ts: T0 + 3000, price: 1.05e-6 },
        { ts: T0 + 4000, price: 1.1e-6 }, { ts: T0 + 5000, price: 1.15e-6 }, { ts: T0 + 101000, price: 1.2e-6 },
        { ts: T0 + 102000, price: 1.25e-6 },
    ];
    const bbaA1 = bbMap([
        [101, { t: T0 + 2000, bnbB: 0.3, wallets: ['0xb1'] }],
        [102, { t: T0 + 3000, bnbB: 0.3, wallets: ['0xb2'] }],
        [103, { t: T0 + 4000, bnbB: 0.3, wallets: ['0xb3'] }],
        [104, { t: T0 + 5000, bnbB: 0.3, wallets: ['0xb4'] }],
        [105, { t: T0 + 101000, bnbB: 0.1, wallets: ['0xf1'] }],
        [106, { t: T0 + 102000, bnbB: 0.1, wallets: ['0xf2'] }],
    ]);
    seedAndBuild(arrA1, bbaA1, T0 + 102000, 'snapA1');

    // A2 3 块无大空窗
    const arrA2 = [{ ts: T0 + 1000, price: 1.0e-6 }, { ts: T0 + 2000, price: 1.05e-6 }, { ts: T0 + 3000, price: 1.1e-6 }];
    const bbaA2 = bbMap([
        [100, { t: T0 + 1000, bnbB: 0.3, wallets: ['0xa'] }],
        [101, { t: T0 + 2000, bnbB: 0.3, wallets: ['0xb'] }],
        [102, { t: T0 + 3000, bnbB: 0.3, wallets: ['0xc'] }],
    ]);
    seedAndBuild(arrA2, bbaA2, T0 + 3000, 'snapA2');

    // A3 下跌无腿
    const arrA3 = [{ ts: T0 + 1000, price: 1.0e-6 }, { ts: T0 + 2000, price: 0.95e-6 }, { ts: T0 + 3000, price: 0.9e-6 }];
    seedAndBuild(arrA3, bbaA2, T0 + 3000, 'snapA3');

    // A4 同时间戳
    const arrA4 = [{ ts: T0 + 1000, price: 1.0e-6 }, { ts: T0 + 1000, price: 1.05e-6 }, { ts: T0 + 1000, price: 1.1e-6 }];
    const bbaA4 = bbMap([
        [100, { t: T0 + 1000, bnbB: 0.3 }], [101, { t: T0 + 1000, bnbB: 0.3 }], [102, { t: T0 + 1000, bnbB: 0.3 }],
    ]);
    seedAndBuild(arrA4, bbaA4, T0 + 2000, 'snapA4');

    // 边界：t=legStartTs-1 容差 / t>now 排除 / bnbB 缺失走 0 / t<legStart-1 排除
    const arrBd = [{ ts: T0 + 5000, price: 100e-6 }, { ts: T0 + 6000, price: 120e-6 }, { ts: T0 + 7000, price: 130e-6 }];
    const bbaBd = bbMap([
        [10, { t: T0 + 4999, bnbB: 0.2, wallets: ['0xa'] }],
        [11, { t: T0 + 4997, bnbB: 0.9, wallets: ['0xb'] }],
        [12, { t: T0 + 7001, bnbB: 0.4, wallets: ['0xc'] }],
        [13, { t: T0 + 6500, b: 10, wallets: ['0xd'] }],
        [14, { t: T0 + 6000, bnbB: 0.5, wallets: ['0xe'] }],
        [15, { t: T0 + 6501, bnbB: 0, wallets: ['0xf'] }],
    ]);
    seedAndBuild(arrBd, bbaBd, T0 + 7000, 'snapBoundary');

    // 块 1 个 → legGap defaults
    const arrOne = [{ ts: T0 + 1000, price: 100e-6 }, { ts: T0 + 3000, price: 120e-6 }];
    seedAndBuild(arrOne, bbMap([[100, { t: T0 + 1000, bnbB: 0.3 }]]), T0 + 3000, 'snapOneBlock');

    // legDur=0（now == legStart.ts）
    seedAndBuild([{ ts: T0 + 1000, price: 100e-6 }, { ts: T0 + 2000, price: 120e-6 }], bbaA2, T0 + 1000, 'snapLegDur0');

    // 直接调 helper + neededKeys 门控
    patch(ops, tok, seedTrendState(arrA1, { blockBuyAgg: bbaA1 }));
    call(ops, 'callTrendCognitionFactors', { token: tok, now: T0 + 102000, neededKeys: ['legMaxGapSec'] }, 'helperNeedGap');
    call(ops, 'callTrendCognitionFactors', { token: tok, now: T0 + 102000, neededKeys: [] }, 'helperNeedNone');
    state(ops, tok, ['_blockBuyAgg', '_relPriceTrend'], 'stAfterHelper');

    return mkDef('fa-t4c-leg-gap-001', {
        description: 'legGap #71–#75：A1–A4（ab53 96/95.05/1.2/0.2/600；3 块 1/50/0.3/0.6；下跌无腿；同 ts 0/0/0/0/null）+ bb.t=legStartTs-1 容差/-2 排除/t>now 排除/bnbB 缺失走 0/单块/legDur=0 + helper neededKeys 门控',
        ops,
        notes: 'patchTokenState 种 _relPriceTrend 与 _blockBuyAgg（$jsMap 数字键 + $jsSet wallets）；不跑 processTick（避免依赖未实现 T4e 写点）。',
    });
}

// ───────────────────────── 13. fa-t4c-flex-fall-001 ─────────────────────────

function buildFlexFall001() {
    const ops = [];
    const flexTick = (tok, { type = 'sell', blk, li = 1, ts, price, bnb = 0.2, w = '0xw1' }, inst) => {
        const tk = tick(tok, {
            trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
            bnb_amount: bnb, token_amount: bnb / price, block_number: blk, log_index: li,
            timestamp: ts, tx_hash: `0x${tok.slice(-6)}_${blk}_${li}_${_txSeq++}`, platform: 'flap',
        });
        const op = { op: 'processTick', tick: tk, opts: { emitFactors: false } };
        if (inst) op.instance = inst;
        ops.push(op);
    };
    const posDefault = (buyTime, buyPriceBnb, buySignalAt) => new Map([['default', {
        buyTime, buySignalAt: buySignalAt === undefined ? undefined : buySignalAt, buyPriceBnb,
    }]]);
    const posPlain = (buyTime, buyPriceBnb) => new Map([['default', { buyTime, buyPriceBnb }]]);

    // A1 同块夹子事故现场
    const a = '0xflexA1';
    reg(ops, a, { platform: 'flap' });
    flexTick(a, { type: 'buy', blk: 99, li: 1, ts: T0, price: 0.5e-8 });
    flexTick(a, { type: 'buy', blk: 100, li: 1, ts: T0 + 1000, price: 1.6e-8 });
    flexTick(a, { type: 'buy', blk: 102, li: 1, ts: T0 + 2000, price: 2.0e-8 });
    flexTick(a, { blk: 110, li: 1, ts: T0 + 6000, price: 1.5e-8 });
    flexTick(a, { blk: 118, li: 1, ts: T0 + 10000, price: 1.2e-8 });
    flexTick(a, { blk: 126, li: 1, ts: T0 + 14000, price: 1.0e-8 });
    flexTick(a, { type: 'buy', blk: 126, li: 2, ts: T0 + 14000, price: 1.09e-8 });
    flexTick(a, { blk: 126, li: 3, ts: T0 + 14000, price: 1.0e-8 });
    flexTick(a, { blk: 130, li: 1, ts: T0 + 16000, price: 0.99e-8 });
    patch(ops, a, { _positions: posPlain(T0 + 1000, 1.6e-8), _lastPositionKey: 'default' });
    clearBBA(ops, a);
    build(ops, a, T0 + 16000, 'snapA1');
    call(ops, 'callFlexFallLegFactors', { token: a, now: T0 + 16000 }, 'helperA1');
    state(ops, a, ['_positions', '_lastPositionKey', '_relPriceTrend'], 'stA1');

    // B1 pre/post（两 token 避免 patch 后跑 tick）
    const b1pre = '0xflexB1pre';
    reg(ops, b1pre, { platform: 'flap' });
    flexTick(b1pre, { type: 'buy', blk: 99, ts: T0, price: 0.5e-8 });
    flexTick(b1pre, { type: 'buy', blk: 100, ts: T0 + 1000, price: 1.0e-8 });
    flexTick(b1pre, { type: 'buy', blk: 102, ts: T0 + 2000, price: 2.0e-8 });
    flexTick(b1pre, { blk: 110, ts: T0 + 10000, price: 1.0e-8 });
    flexTick(b1pre, { type: 'buy', blk: 112, ts: T0 + 12000, price: 1.065e-8 });
    flexTick(b1pre, { blk: 114, ts: T0 + 14000, price: 0.98e-8 });
    patch(ops, b1pre, { _positions: posPlain(T0 + 1000, 1.0e-8), _lastPositionKey: 'default' });
    clearBBA(ops, b1pre);
    build(ops, b1pre, T0 + 14000, 'snapB1Pre');
    call(ops, 'callFlexFallLegFactors', { token: b1pre, now: T0 + 14000 }, 'helperB1Pre');

    const b1post = '0xflexB1post';
    reg(ops, b1post, { platform: 'flap' });
    flexTick(b1post, { type: 'buy', blk: 99, ts: T0, price: 0.5e-8 });
    flexTick(b1post, { type: 'buy', blk: 100, ts: T0 + 1000, price: 1.0e-8 });
    flexTick(b1post, { type: 'buy', blk: 102, ts: T0 + 2000, price: 2.0e-8 });
    flexTick(b1post, { blk: 110, ts: T0 + 10000, price: 1.0e-8 });
    flexTick(b1post, { type: 'buy', blk: 112, ts: T0 + 12000, price: 1.065e-8 });
    flexTick(b1post, { blk: 114, ts: T0 + 14000, price: 0.98e-8 });
    flexTick(b1post, { type: 'buy', blk: 118, ts: T0 + 18000, price: 1.08e-8 });
    patch(ops, b1post, { _positions: posPlain(T0 + 1000, 1.0e-8), _lastPositionKey: 'default' });
    clearBBA(ops, b1post);
    build(ops, b1post, T0 + 18000, 'snapB1Post');
    call(ops, 'callFlexFallLegFactors', { token: b1post, now: T0 + 18000 }, 'helperB1Post');

    // B2 factorParams flexFallSwingPct=12
    newFa(ops, 'flexB2', cfg({ fourmemeWs: { factorParams: { flexFallSwingPct: 12 } } }), T0 + 12000);
    const b2 = '0xflexB2';
    reg(ops, b2, { platform: 'flap' }, 'flexB2');
    flexTick(b2, { type: 'buy', blk: 100, ts: T0 + 1000, price: 1.0e-8 }, 'flexB2');
    flexTick(b2, { type: 'buy', blk: 102, ts: T0 + 2000, price: 2.0e-8 }, 'flexB2');
    flexTick(b2, { blk: 110, ts: T0 + 10000, price: 1.0e-8 }, 'flexB2');
    flexTick(b2, { type: 'buy', blk: 112, ts: T0 + 12000, price: 1.10e-8 }, 'flexB2');
    patch(ops, b2, { _positions: posPlain(T0 + 1000, 1.0e-8), _lastPositionKey: 'default' }, 'flexB2');
    clearBBA(ops, b2, 'flexB2');
    build(ops, b2, T0 + 12000, 'snapB2', 'flexB2');
    call(ops, 'callFlexFallLegFactors', { token: b2, now: T0 + 12000 }, 'helperB2', 'flexB2');

    // C1 旧腿延续 & 无锚
    const cpre = '0xflexC1pre';
    reg(ops, cpre, { platform: 'flap' });
    flexTick(cpre, { type: 'buy', blk: 100, ts: T0 + 1000, price: 2.0e-8 });
    flexTick(cpre, { blk: 105, ts: T0 + 5000, price: 1.6e-8 });
    clearBBA(ops, cpre);
    build(ops, cpre, T0 + 5000, 'snapC1Pre');
    call(ops, 'callFlexFallLegFactors', { token: cpre, now: T0 + 5000 }, 'helperC1Pre');

    const cpost = '0xflexC1post';
    reg(ops, cpost, { platform: 'flap' });
    flexTick(cpost, { type: 'buy', blk: 100, ts: T0 + 1000, price: 2.0e-8 });
    flexTick(cpost, { blk: 105, ts: T0 + 5000, price: 1.6e-8 });
    flexTick(cpost, { blk: 110, ts: T0 + 10000, price: 1.4e-8 });
    patch(ops, cpost, { _positions: posPlain(T0 + 5000, 1.6e-8), _lastPositionKey: 'default' });
    clearBBA(ops, cpost);
    build(ops, cpost, T0 + 10000, 'snapC1Post');
    call(ops, 'callFlexFallLegFactors', { token: cpost, now: T0 + 10000 }, 'helperC1Post');

    // flexFallSwingPct 非法值回落 8（patch 种子 + callFlex）
    // 10% 回弹：8%（含非法回落）→ 实质反弹重置 sec=0；12 → 不断腿 sec=10/depth45
    const arrB1 = [
        { ts: T0, price: 0.5e-8, blk: 99 }, { ts: T0 + 1000, price: 1.0e-8, blk: 100 },
        { ts: T0 + 2000, price: 2.0e-8, blk: 102 }, { ts: T0 + 10000, price: 1.0e-8, blk: 110 },
        { ts: T0 + 12000, price: 1.10e-8, blk: 112 },
    ];
    const badVals = [['zero', 0], ['neg', -1], ['nan', NaN], ['inf', Infinity], ['null', null], ['valid12', 12]];
    for (const [name, val] of badVals) {
        const inst = `flexBad_${name}`;
        newFa(ops, inst, cfg({ fourmemeWs: { factorParams: { flexFallSwingPct: val } } }), T0 + 12000);
        const tk = `0xflexBad${name}`;
        reg(ops, tk, { platform: 'flap' }, inst);
        patch(ops, tk, seedTrendState(arrB1, { positions: posPlain(T0 + 1000, 1.0e-8), lastPositionKey: 'default' }), inst);
        call(ops, 'callFlexFallLegFactors', { token: tk, now: T0 + 12000 }, `helperBad_${name}`, inst);
    }

    // 同块归并（保留末笔）/ 连续 blk=null 不合并
    const tokMB = '0xflexMerge';
    reg(ops, tokMB, { platform: 'flap' });
    patch(ops, tokMB, seedTrendState([
        { ts: T0 + 1000, price: 2.0e-6, blk: 1 },
        { ts: T0 + 2000, price: 0.5e-6, blk: 1 },
        { ts: T0 + 3000, price: 0.4e-6, blk: 2 },
    ]));
    call(ops, 'callFlexFallLegFactors', { token: tokMB, now: T0 + 5000 }, 'helperSameBlockMerge');
    build(ops, tokMB, T0 + 5000, 'snapSameBlockMerge');
    patch(ops, tokMB, seedTrendState([
        { ts: T0, price: 2.0e-6, blk: null },
        { ts: T0 + 3000, price: 1.8e-6, blk: null },
        { ts: T0 + 6000, price: 1.6e-6, blk: null },
    ]));
    call(ops, 'callFlexFallLegFactors', { token: tokMB, now: T0 + 6000 }, 'helperNullBlk');
    build(ops, tokMB, T0 + 6000, 'snapNullBlk');

    return mkDef('fa-t4c-flex-fall-001', {
        description: '柔性下跌腿 #64/#65/#69/#70：A1 同块夹子（柔性 14/50.5 vs 原腿重置）/B1 +6.5% 不断腿→+10% 重置/B2 factorParams 12%/C1 旧腿延续 20%→10% 与无锚 null/flexFallSwingPct 非法值回落 8/同块归并保留末笔/连续 blk=null 不合并',
        ops,
        notes: '真实 tick；patchTokenState 以 $jsMap 种 _positions（T4f 最小 shape）且种后不再跑 processTick；build 前 patch _blockBuyAgg 空 Map 隔离 T4e。',
    });
}

// ───────────────────────── 14. fa-t4c-swings-001 ─────────────────────────

const BASE = 1e-6;
const PX = (m) => BASE * m;

function buildSwings001() {
    const ops = [];
    const tok = '0xsw';
    reg(ops, tok, { platform: 'flap' });
    const arrOf = (pairs) => pairs.map(([ts, m]) => ({ ts, price: PX(m), blk: null }));
    const doSnap = (arr, now, expectId, extra = {}, useHelper = false) => {
        patch(ops, tok, seedTrendState(arr, extra));
        if (useHelper) call(ops, 'callTrendCognitionFactors', { token: tok, now }, expectId);
        else build(ops, tok, now, expectId);
    };
    const arrNBase = [
        [T0 + 1000, 100], [T0 + 6000, 106], [T0 + 11000, 112], [T0 + 16000, 120],
        [T0 + 21000, 114.4], [T0 + 26000, 120], [T0 + 31000, 108],
    ];

    // A1 单点
    doSnap(arrOf([[T0 + 1000, 100]]), T0 + 2000, 'snapA1');
    // A2 早期上涨 dir0
    const arrA2 = arrOf([[T0 + 1000, 100], [T0 + 6000, 106], [T0 + 11000, 112], [T0 + 16000, 120]]);
    doSnap(arrA2, T0 + 16000, 'snapA2');
    doSnap(arrA2, T0 + 20000, 'snapA2b');
    // A3 浅回调 4.7%
    const arrA3 = arrA2.concat(arrOf([[T0 + 21000, 114.4]]));
    doSnap(arrA3, T0 + 21000, 'snapA3');
    // A4 深回调 10%（先回 120 再 108）
    const arrA4 = arrA3.concat(arrOf([[T0 + 26000, 120], [T0 + 31000, 108]]));
    doSnap(arrA4, T0 + 31000, 'snapA4', { pullN: 1, pullMax: 10 });
    // A5 未定向整体下跌
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 6000, 99], [T0 + 11000, 98]]), T0 + 11000, 'snapA5');
    // A6 苏醒首笔
    doSnap(arrOf([[T0 + 1000, 5.5], [T0 + 2000000, 6.9707], [T0 + 2050000, 7.1755], [T0 + 2060000, 7.3923], [T0 + 2069000, 8.8253]]), T0 + 2069000, 'snapA6');
    // A6b 苏醒涨幅不足 8% → 阶段低点
    doSnap(arrOf([[T0 + 1000, 9.1161], [T0 + 11000, 9.2], [T0 + 20000, 9.6], [T0 + 39000, 9.8977]]), T0 + 39000, 'snapA6b');

    // B1 单桶
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 110], [T0 + 4000, 120]]), T0 + 4000, 'snapB1');
    // B2 两桶
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 110], [T0 + 12000, 121]]), T0 + 12000, 'snapB2');
    // B3 腿幅 4.99 null
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 104.99]]), T0 + 2000, 'snapB3');
    // B4 腿幅 5.01 出值
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 105.01]]), T0 + 2000, 'snapB4');
    // zigzag 阈值 5 边界（-5 确认 vs -4.99 不确认）
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 106], [T0 + 3000, 100.7]]), T0 + 4000, 'snapThrOver5');
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 106], [T0 + 3000, 100.71]]), T0 + 4000, 'snapThrUnder5');
    // 峰优先 / 重复同价 ext 取后
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 110], [T0 + 2000, 110], [T0 + 3000, 104]]), T0 + 4000, 'snapPeakTie');

    // C1 三跌腿 + C3 switch 窗
    const arrC1 = arrOf([
        [T0 + 1000, 100], [T0 + 3000, 120], [T0 + 5000, 107], [T0 + 7000, 96],
        [T0 + 9000, 110], [T0 + 11000, 107], [T0 + 13000, 95], [T0 + 15000, 88],
        [T0 + 17000, 97], [T0 + 19000, 94],
    ]);
    doSnap(arrC1, T0 + 19000, 'snapC1', { pullN: 4, pullMax: 13.64 });
    doSnap(arrC1, T0 + 19000 + 301000, 'snapC3', { pullN: 4, pullMax: 13.64 });

    // 塌落 D1-D6
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 120], [T0 + 3000, 112], [T0 + 5000, 108]]), T0 + 6000, 'snapD1');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 95], [T0 + 2000, 90], [T0 + 3000, 96], [T0 + 4000, 105]]), T0 + 5000, 'snapD2');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 95], [T0 + 2000, 90]]), T0 + 3000, 'snapD3');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 105], [T0 + 2000, 110]]), T0 + 3000, 'snapD4');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 108]]), T0 + 3000, 'snapD5');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 95], [T0 + 2000, 105], [T0 + 3000, 110], [T0 + 4000, 108]]), T0 + 5000, 'snapD5b');

    // E 直线砸盘
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 120], [T0 + 5000, 87]]), T0 + 6000, 'snapE1');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 120], [T0 + 5000, 87], [T0 + 15000, 80]]), T0 + 16000, 'snapE2');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 120], [T0 + 3000, 118], [T0 + 4000, 116], [T0 + 5000, 112]]), T0 + 6000, 'snapE3');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 120], [T0 + 6000, 112]]), T0 + 7000, 'snapE4');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 120], [T0 + 4000, 110]]), T0 + 4500, 'snapE5a');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 120], [T0 + 4000, 110], [T0 + 5000, 90]]), T0 + 5500, 'snapE5b');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 80], [T0 + 2000, 70]]), T0 + 3000, 'snapE7');
    doSnap(arrOf([[T0, 100], [T0 + 1000, 110], [T0 + 2000, 120], [T0 + 3000, 118], [T0 + 4000, 117], [T0 + 7500, 117.5], [T0 + 10000, 85]]), T0 + 11000, 'snapE7b');

    // E7c 随机 10 组（callTrendCognitionFactors；self-check 朴素 O(n²) 参考）
    let seedE = 269;
    const rE = () => { seedE = (seedE * 1664525 + 1013904223) >>> 0; return seedE / 4294967296; };
    for (let k = 0; k < 10; k++) {
        const seq = [];
        let ts = T0, p = PX(100);
        const n = 3 + Math.floor(rE() * 12);
        for (let i = 0; i < n; i++) {
            ts += 500 + Math.floor(rE() * 3000);
            if (rE() < 0.06) p = p * (1 - 0.25 - rE() * 0.15);
            else p = p * (1 + (rE() - 0.5) * 0.08);
            seq.push({ ts, price: p, blk: null });
        }
        doSnap(seq, seq[seq.length - 1].ts + 1, `snapE7c_${k}`, {}, true);
    }

    // N0–N7 AfterEntry（patch _positions $jsMap）
    const mkPos = (obj) => new Map([['default', obj]]);
    doSnap(arrOf(arrNBase), T0 + 33000, 'snapN0');
    doSnap(arrOf(arrNBase), T0 + 35000, 'snapN1', { positions: mkPos({ buyTime: T0 + 33000, buySignalAt: T0 + 33000, buyPriceBnb: PX(108) }), lastPositionKey: 'default' });
    const arrN2 = arrNBase.concat([[T0 + 40000, 100]]);
    doSnap(arrOf(arrN2), T0 + 40000, 'snapN2', { positions: mkPos({ buyTime: T0 + 33000, buySignalAt: T0 + 33000, buyPriceBnb: PX(108) }), lastPositionKey: 'default' });
    const arrN3 = arrN2.concat([[T0 + 45000, 130]]);
    doSnap(arrOf(arrN3), T0 + 45000, 'snapN3', { positions: mkPos({ buyTime: T0 + 33000, buySignalAt: T0 + 33000, buyPriceBnb: PX(108) }), lastPositionKey: 'default' });
    const arrN4 = arrN3.concat([[T0 + 50000, 120]]);
    doSnap(arrOf(arrN4), T0 + 50000, 'snapN4', { positions: mkPos({ buyTime: T0 + 33000, buySignalAt: T0 + 33000, buyPriceBnb: PX(108) }), lastPositionKey: 'default' });
    doSnap(arrOf(arrN2), T0 + 40000, 'snapN5', { positions: mkPos({ buyTime: T0 + 33000, buySignalAt: T0 + 33000, buyPriceBnb: 0 }), lastPositionKey: 'default' });
    doSnap(arrOf(arrN2), T0 + 40000, 'snapN6', { positions: mkPos({ buyTime: T0 + 35000, buySignalAt: null, buyPriceBnb: PX(108) }), lastPositionKey: 'default' });
    doSnap(arrOf(arrNBase), T0 + 31000, 'snapN7', { positions: mkPos({ buyTime: T0 + 16000, buySignalAt: T0 + 16000, buyPriceBnb: PX(120) }), lastPositionKey: 'default' });

    // O 尾跳占比
    doSnap(arrOf([[T0 + 1000, 100]]), T0 + 2000, 'snapO0Single');
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 6000, 120], [T0 + 11000, 108]]), T0 + 12000, 'snapO0Down');
    const arrO1 = arrOf([[T0 + 1000, 100], [T0 + 6000, 103], [T0 + 11000, 106], [T0 + 16000, 109], [T0 + 21000, 112]]);
    doSnap(arrO1, T0 + 21000, 'snapO1');
    const arrO2 = arrOf([[T0 + 1000, 100], [T0 + 6000, 102], [T0 + 11000, 104], [T0 + 20000, 105], [T0 + 21500, 106], [T0 + 22000, 112]]);
    doSnap(arrO2, T0 + 22000, 'snapO2');
    doSnap(arrO2, T0 + 62000, 'snapO6');
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 6000, 102], [T0 + 11000, 104], [T0 + 22000, 112]]), T0 + 22000, 'snapO3');
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 108]]), T0 + 2000, 'snapO4');
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 6000, 103], [T0 + 11000, 106], [T0 + 16000, 109], [T0 + 20000, 110], [T0 + 21000, 108], [T0 + 22000, 112]]), T0 + 22000, 'snapO5');

    // P 终点切/相位/对称
    doSnap(arrOf([[T0 + 1000, 100]]), T0 + 2000, 'snapP0Single');
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 6000, 120], [T0 + 11000, 108]]), T0 + 12000, 'snapP0Down');
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 2000, 104.99]]), T0 + 2000, 'snapP0Low');
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 1000, 110]]), T0 + 1000, 'snapP0SameTs');
    // P1 KMM 案源（真实 34 笔可靠价子集：喂到 stopSec 103 / 102）
    const KMM = [
        [0, 5.5352588624477425e-9], [20, 5.878517247381452e-9], [20, 6.232058306768213e-9], [20, 6.595878350867266e-9],
        [27, 4.8771149503771206e-9], [31, 4.972815075722091e-9], [36, 4.704795401822315e-9], [36, 4.471580903512122e-9],
        [36, 4.266992133157416e-9], [36, 4.314673144636261e-9], [36, 4.266992133157416e-9], [61, 4.190844683600737e-9],
        [94, 4.644056435382115e-9], [95, 5.0233099186217365e-9], [95, 5.42197702799647e-9], [95, 5.626998562776768e-9],
        [96, 5.42197702799647e-9], [100, 5.624929788997052e-9], [100, 5.831598126322215e-9], [102, 5.873374492529462e-9],
        [103, 6.298779976125694e-9],
    ];
    const kmmAt = (stopSec, asOff) => {
        const arr = KMM.filter((x) => x[0] <= stopSec).map(([sec, p]) => ({ ts: T0 + 1000 + sec * 1000, price: p, blk: null }));
        return arr;
    };
    doSnap(kmmAt(103, 200), T0 + 1000 + 103000 + 200, 'snapP1_103');
    doSnap(kmmAt(102, 200), T0 + 1000 + 102000 + 200, 'snapP1_102');
    // P2 相位（断流 d 秒）
    const WAVE = [[0, 110.83], [0.8, 119.84], [1.0, 129.34], [1.2, 134.26], [2, 129.34], [6, 134.16], [6.2, 139.10], [8, 140.10], [9, 150.30]];
    for (const d of [1, 2, 11]) {
        const LEG0 = T0 + 60000;
        const arr = [
            { ts: T0 + 11000, price: PX(140), blk: null }, { ts: T0 + 12000, price: PX(170), blk: null },
            { ts: T0 + 13000, price: PX(150), blk: null }, { ts: LEG0, price: PX(100), blk: null },
        ];
        for (const [off, m] of WAVE) arr.push({ ts: LEG0 + Math.round((d + off) * 1000), price: PX(m), blk: null });
        doSnap(arr, LEG0 + (d + 9) * 1000 + 200, `snapP2_d${d}`);
    }
    // P3 腿长整 10s 倍数 → 两键相等
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 11000, 110]]), T0 + 11000, 'snapP3');
    // P4 腿头一波流（终点切/起点切）
    doSnap(arrOf([[T0 + 1000, 100], [T0 + 3000, 130], [T0 + 14000, 131]]), T0 + 14000, 'snapP4');
    // P5 随机 5 组（call helper；两端切都在输出对象中）
    let seedP = 20261202;
    const rP = () => { seedP = (seedP * 1103515245 + 12345) & 0x7fffffff; return seedP / 0x7fffffff; };
    for (let k = 0; k < 5; k++) {
        const seq = [];
        let p = PX(100), t = T0 + 1000;
        for (let i = 0; i < 20; i++) {
            p = p * (1 + (rP() - 0.48) * 0.08);
            t += 500 + Math.floor(rP() * 3000);
            seq.push({ ts: t, price: p, blk: null });
        }
        doSnap(seq, seq[seq.length - 1].ts + 1, `snapP5_${k}`);
    }

    // helper neededKeys 门控
    patch(ops, tok, seedTrendState(arrC1, { pullN: 4, pullMax: 13.64 }));
    call(ops, 'callTrendCognitionFactors', { token: tok, now: T0 + 19000, neededKeys: ['swingDirSwitchN'] }, 'helperNeedSwitch');
    call(ops, 'callTrendCognitionFactors', { token: tok, now: T0 + 19000, neededKeys: ['riseConcentrationPct'] }, 'helperNeedConc');
    call(ops, 'callTrendCognitionFactors', { token: tok, now: T0 + 19000, neededKeys: [] }, 'helperNeedNone');
    call(ops, 'callTrendCognitionFactors', { token: tok, now: T0 + 19000 }, 'helperAll');

    return mkDef('fa-t4c-swings-001', {
        description: 'swings/trendCog 族：zigzag 阈值 5 边界/峰优先/同价 ext 取后 + A1–A6b（early rise/浅深回调/surge）+ B1–B4 浓度桶数学 + C1/C3 回调与 300s 切换窗 + T257 D1–D5b 下跌腿 + T269 E1–E7c 直线砸盘 + T277 N0–N7 AfterEntry（patch _positions $jsMap）+ T289 O0–O6 tail jump + T290 P0–P5 终点切/相位/对称/KMM + helper neededKeys 门控',
        ops,
        notes: 'patchTokenState 种 _relPriceTrend（含 _relFirstPriceBnb 等派生锚）+ _positions/_blockBuyAgg；不跑 processTick。',
    });
}

// ───────────────────────── 15. fa-t4c-defer-order-001 ─────────────────────────

function buildDeferOrder001() {
    const ops = [];
    const cfgDO = cfg({ fourmemeWs: { factorParams: { quietThresholdMs: 1000000000 } } });
    const wallets = ['0xwA', '0xwB', '0xwC', '0xwD', '0xwE', '0xwF', '0xwG', '0xwH'];
    const stream = [];
    {
        const R = mulberry32(20261224);
        let ts = T0 + 1000;
        let bn = 100;
        let li = 0;
        let price = 1e-6;
        for (let i = 0; i < 24; i++) {
            let dt = 2000 + Math.floor(R() * 2000);
            if (i === 12) dt = 310000; // 跨 300s gap（prune 边界）
            ts += dt;
            if (i === 8) { /* missing block below */ }
            else if (i === 17) { li = 1; } // 同块 log 回退触发 chainLate（块号不变）
            else { bn += 1; li += 1; }
            price = Math.max(2e-11, Math.min(5e-7, price * (0.9 + R() * 0.22)));
            let pB = price;
            const rp = R();
            if (i === 5) pB = price * 6000; // outlier
            else if (i === 9) pB = 0;
            let bnb = 0.02 + R() * 0.4;
            if (i === 6) bnb = 0.0005; // 尘
            const isBuy = i !== 11 && R() < 0.62;
            const w = i === 10 ? null : wallets[Math.floor(R() * wallets.length)];
            const useBn = i === 8 ? null : bn;
            const tk = tick('TOKEN', {
                timestamp: ts, trade_type: isBuy ? 'buy' : 'sell', bnb_amount: bnb, price_bnb: pB,
                token_amount: Math.max(1, Math.floor(bnb / Math.max(pB, 1e-12))),
                sender_address: w, trader_address: w ? w + 't' : '0xrouterX',
                block_number: useBn, log_index: i === 8 ? null : li, tx_hash: '0xdo' + i,
            });
            stream.push(tk);
        }
    }
    const tokens = { direct: '0xdoDirect', same: '0xdoSame', shuf: '0xdoShuf', inter: '0xdoInter' };
    const stateFields = ['_holderSeries', '_holderExSniperStartBlock', '_holderDistinctBlocks', '_holderHistorySnapshots', '_holderHistoryBlocksMap', '_holderHistoryDeferred', '_secCurrent', '_secCloses', '_bar5mCurrent', '_bar5mCloses', '_priceSeries', '_relPriceTrendLastPruned'];
    // 直推
    reg(ops, tokens.direct, { platform: 'flap' });
    for (const t of stream) pt(ops, tokens.direct, { ...t, token_address: tokens.direct }, undefined, false);
    clearBBA(ops, tokens.direct);
    build(ops, tokens.direct, stream[stream.length - 1].timestamp + 1000, 'snapDirect');
    state(ops, tokens.direct, stateFields, 'stDirect');
    // 同序 defer
    newFa(ops, 'same', cfgDO, T0 + 400000);
    reg(ops, tokens.same, { platform: 'flap' }, 'same');
    for (const t of stream) {
        const tk = { ...t, token_address: tokens.same };
        ops.push({ op: 'processTick', instance: 'same', tick: tk, opts: { deferWallet: true, emitFactors: false } });
    }
    for (const t of stream) {
        const tk = { ...t, token_address: tokens.same };
        ops.push({ op: 'applyWalletTick', instance: 'same', tick: tk, opts: { emitFactors: false } });
    }
    clearBBA(ops, tokens.same, 'same');
    build(ops, tokens.same, stream[stream.length - 1].timestamp + 1000, 'snapSame', 'same');
    state(ops, tokens.same, stateFields, 'stSame', 'same');
    // 乱序 defer（反序 apply）
    newFa(ops, 'shuf', cfgDO, T0 + 400000);
    reg(ops, tokens.shuf, { platform: 'flap' }, 'shuf');
    for (const t of stream) {
        const tk = { ...t, token_address: tokens.shuf };
        ops.push({ op: 'processTick', instance: 'shuf', tick: tk, opts: { deferWallet: true, emitFactors: false } });
    }
    for (let i = stream.length - 1; i >= 0; i--) {
        const tk = { ...stream[i], token_address: tokens.shuf };
        ops.push({ op: 'applyWalletTick', instance: 'shuf', tick: tk, opts: { emitFactors: false } });
    }
    clearBBA(ops, tokens.shuf, 'shuf');
    build(ops, tokens.shuf, stream[stream.length - 1].timestamp + 1000, 'snapShuf', 'shuf');
    state(ops, tokens.shuf, stateFields, 'stShuf', 'shuf');
    // 交错 apply
    newFa(ops, 'inter', cfgDO, T0 + 400000);
    reg(ops, tokens.inter, { platform: 'flap' }, 'inter');
    for (const t of stream) {
        const tk = { ...t, token_address: tokens.inter };
        ops.push({ op: 'processTick', instance: 'inter', tick: tk, opts: { deferWallet: true, emitFactors: false } });
        ops.push({ op: 'applyWalletTick', instance: 'inter', tick: tk, opts: { emitFactors: false } });
    }
    clearBBA(ops, tokens.inter, 'inter');
    build(ops, tokens.inter, stream[stream.length - 1].timestamp + 1000, 'snapInter', 'inter');
    state(ops, tokens.inter, stateFields, 'stInter', 'inter');

    // events 两段滞后语义（价格段 holderTrend/history 滞后、钱包段补齐）：4 笔 defer + 1 笔最终 sell 双 emit
    newFa(ops, 'ev', cfgDO, T0 + 200000);
    reg(ops, '0xdoEv', { platform: 'flap' }, 'ev');
    const evTicks = [
        tick('0xdoEv', { timestamp: T0 + 1000, trade_type: 'buy', bnb_amount: 0.1, price_bnb: 1e-6, block_number: 100, log_index: 1, sender_address: '0xe1', trader_address: '0xe1', token_amount: 1000, tx_hash: '0xev1' }),
        tick('0xdoEv', { timestamp: T0 + 2000, trade_type: 'buy', bnb_amount: 0.2, price_bnb: 1.1e-6, block_number: 101, log_index: 1, sender_address: '0xe2', trader_address: '0xe2', token_amount: 1000, tx_hash: '0xev2' }),
        tick('0xdoEv', { timestamp: T0 + 3000, trade_type: 'buy', bnb_amount: 0.3, price_bnb: 1.2e-6, block_number: 102, log_index: 1, sender_address: '0xe3', trader_address: '0xe3', token_amount: 1000, tx_hash: '0xev3' }),
        tick('0xdoEv', { timestamp: T0 + 4000, trade_type: 'buy', bnb_amount: 0.15, price_bnb: 1.3e-6, block_number: 103, log_index: 1, sender_address: '0xe4', trader_address: '0xe4', token_amount: 1000, tx_hash: '0xev4' }),
    ];
    for (const t of evTicks) ops.push({ op: 'processTick', instance: 'ev', tick: t, opts: { deferWallet: true, emitFactors: false } });
    for (const t of evTicks) ops.push({ op: 'applyWalletTick', instance: 'ev', tick: t, opts: { emitFactors: false } });
    clearBBA(ops, '0xdoEv', 'ev');
    const evFinal = tick('0xdoEv', { timestamp: T0 + 5000, trade_type: 'sell', bnb_amount: 0.05, price_bnb: 1.25e-6, block_number: 104, log_index: 1, sender_address: '0xe5', trader_address: '0xe5', token_amount: 100, tx_hash: '0xev5' });
    ops.push({ op: 'processTick', instance: 'ev', tick: evFinal, opts: { deferWallet: true, emitFactors: true } });
    ops.push({ op: 'applyWalletTick', instance: 'ev', tick: evFinal, opts: { emitFactors: true } });
    build(ops, '0xdoEv', T0 + 6000, 'snapEv', 'ev');

    return mkDef('fa-t4c-defer-order-001', {
        description: '随机/结构化 tick 流（含多块/多钱包/买卖/尘/outlier/chainLate/缺 block/缺 li/跨 300s prune gap）：直推 vs 同序 defer vs 乱序 defer vs 交错 apply，80 键投影与 holderSeries/holderHistory 逐点一致；另 5 tick defer 双 emit 验证价格段 holderTrend 滞后、钱包段补齐',
        ops,
        config: cfgDO,
        seed: 20261224,
        pathDependent: true,
        notes: '直推/乱序 defer 的 _holderDistinctBlocks 观测差异属 direct-only 字段（defer 不写该计数）；主臂 build 前 patch _blockBuyAgg 空 Map 隔离 T4e；events 臂用 sell 末笔避免 wallet 段写 blockBuyAgg。',
    });
}

// ───────────────────────── 16. fa-t4c-live-trend-001 ─────────────────────────

function buildLiveTrend001() {
    const ops = [];
    const TB = 1700000100000; // 对齐 300s（5m bar 边界）
    const tok = '0xlive';
    reg(ops, tok, { platform: 'flap' });
    // 16 个 5m bar 各一笔（间隔 300s），价格递增 5%：16 不同块 / 16 个 10s 桶 / 15 秒收盘 / 15 5m bar 收盘
    let p = 100e-8;
    for (let k = 0; k < 16; k++) {
        p = p * 1.05;
        pt(ops, tok, {
            timestamp: TB + k * 300000 + 1000, price_bnb: p, bnb_amount: 0.2, block_number: 100 + k,
            log_index: 1, sender_address: `0xL${k}`, trader_address: `0xL${k}`, token_amount: 1e7,
        });
    }
    clearBBA(ops, tok);
    build(ops, tok, TB + 15 * 300000 + 1000, 'snapMatureRise');
    state(ops, tok, ['_priceSeries', '_relPriceTrend', '_holderSeries', '_holderExSniperStartBlock', '_holderHistorySnapshots', '_secCurrent', '_secCloses', '_bar5mCurrent', '_bar5mCloses'], 'stRise');
    // 第 17 笔跌 10% → 下跌腿/直线砸盘/AfterEntry 非空
    pt(ops, tok, {
        timestamp: TB + 16 * 300000 + 1000, price_bnb: p * 0.9, bnb_amount: 0.2, block_number: 116,
        log_index: 1, sender_address: '0xL16', trader_address: '0xL16', token_amount: 1e7,
    });
    clearBBA(ops, tok);
    build(ops, tok, TB + 16 * 300000 + 1000, 'snapMatureFall');
    // patch 持仓锚后读 AfterEntry（种完不再跑 tick）
    patch(ops, tok, {
        _positions: new Map([['default', { buyTime: TB + 15 * 300000 + 1000, buySignalAt: TB + 15 * 300000 + 1000, buyPriceBnb: p }]]),
        _lastPositionKey: 'default',
    });
    build(ops, tok, TB + 16 * 300000 + 1000, 'snapMaturePos');

    return mkDef('fa-t4c-live-trend-001', {
        description: '长序列成熟态：16 不同块 + 16 个 10s 桶 + 15 秒收盘 + 15 个 5m bar（80 键全在场门禁）；第 17 笔跌 10% 覆盖 fall* 非空 + patch _positions 后 AfterEntry 非空',
        ops,
        notes: '真实 tick 流；build 前 patch _blockBuyAgg 空 Map 隔离 T4e；80 键全在场由 recorder 自检锁死。',
    });
}

// ───────────────────────── 17. fa-t4c-random-001..003 ─────────────────────────

function genRandomStreamT4c(seed, n, opts = {}) {
    const R = mulberry32(seed);
    const wallets = ['0xrA', '0xrB', '0xrC', '0xrD', '0xrE', '0xrF', '0xrG', '0xrH', '0xrI', '0xrJ'];
    const out = [];
    let ts = T0 + 1000;
    let bn = 1000;
    let li = 0;
    let price = 100e-9;
    for (let i = 0; i < n; i++) {
        let dt = 150 + Math.floor(R() * 700);
        if (opts.longGap && i > 0 && i % 47 === 0) dt += 320000 + Math.floor(R() * 4000);
        ts += dt;
        if (i % 29 === 0 && i > 0) {
            bn = Math.max(1, bn - 2); // chainLate（块回退）
            li += 1;
        } else {
            bn += Math.floor(R() * 3);
            li += 1 + Math.floor(R() * 2);
        }
        const missingBlock = i % 23 === 0;
        const missingLi = i % 19 === 0;
        price *= 0.88 + R() * 0.26;
        if (price < 2e-11) price = 2e-11;
        if (price > 5e-7) price = 5e-7;
        let pB = price;
        const rp = R();
        if (rp < 0.03) pB = price * 6000;
        else if (rp < 0.05) pB = 0;
        else if (rp < 0.06) pB = null;
        let bnb = 0.003 + R() * 0.4;
        const rb = R();
        if (rb < 0.08) bnb = 0.0004 + R() * 0.0012;
        else if (rb < 0.11) bnb = 0;
        else if (rb < 0.13) bnb = -(0.001 + R() * 0.05);
        else if (rb < 0.15) bnb = NaN;
        const isBuy = R() < 0.62;
        const w = R() < 0.08 ? null : wallets[Math.floor(R() * wallets.length)];
        const tk = tick('TOKEN', {
            timestamp: ts, trade_type: isBuy ? 'buy' : 'sell', bnb_amount: bnb,
            price_bnb: pB === null ? null : pB, price_usd: pB ? pB * 600 : 0,
            token_amount: bnb > 0 && pB > 0 ? Math.max(1, bnb / pB) : 0,
            sender_address: w, trader_address: w ? w + 't' : '0xrouterX',
            block_number: missingBlock ? null : bn,
            log_index: missingLi ? null : li,
            tx_hash: '0xrndT' + i,
        });
        out.push(tk);
    }
    return { ticks: out, info: { endTs: ts } };
}

function buildRandomT4c(index, seed, opts) {
    const n = opts.n || 200;
    const { ticks: stream, info } = genRandomStreamT4c(seed, n, opts.streamOpts);
    const ops = [];
    const cfgR = cfg({ fourmemeWs: { factorParams: opts.factorParams } });
    const tokD = '0xrndT4cD' + index;
    const tokS = '0xrndT4cS' + index;
    const toArm = (t, token) => ({ ...t, token_address: token });
    const nowEnd = info.endTs + 1000;
    const patchFields = opts.seedFields || null;
    const stateFields = ['_priceSeries', '_relPriceTrend', '_relPriceTrendLastPruned', '_holderSeries', '_holderExSniperStartBlock', '_holderHistorySnapshots', '_secCloses', '_secCurrent', '_bar5mCloses', '_bar5mCurrent', '_relHighestPriceBnb', '_relHighestAt', '_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct'];
    const checkpoints = opts.checkpoints || [];

    reg(ops, tokD, { platform: 'flap', symbol: 'RT' });
    if (patchFields) patch(ops, tokD, patchFields);
    for (let i = 0; i < stream.length; i++) {
        pt(ops, tokD, toArm(stream[i], tokD), undefined, false);
        if (checkpoints.includes(i + 1)) {
            clearBBA(ops, tokD);
            build(ops, tokD, stream[i].timestamp + 1000, 'direct_' + (i + 1));
        }
    }
    clearBBA(ops, tokD);
    build(ops, tokD, nowEnd, 'directFinal');
    state(ops, tokD, stateFields, 'stDirect');

    newFa(ops, 'rshuf', cfgR, nowEnd);
    reg(ops, tokS, { platform: 'flap', symbol: 'RT' }, 'rshuf');
    if (patchFields) patch(ops, tokS, patchFields, 'rshuf');
    for (const t of stream) {
        const tk = toArm(t, tokS);
        ops.push({ op: 'processTick', instance: 'rshuf', tick: tk, opts: { deferWallet: true, emitFactors: false } });
    }
    for (let i = stream.length - 1; i >= 0; i--) {
        const tk = toArm(stream[i], tokS);
        ops.push({ op: 'applyWalletTick', instance: 'rshuf', tick: tk, opts: { emitFactors: false } });
    }
    clearBBA(ops, tokS, 'rshuf');
    build(ops, tokS, nowEnd, 'shufFinal', 'rshuf');
    state(ops, tokS, stateFields, 'stShuf', 'rshuf');

    return mkDef('fa-t4c-random-00' + index, {
        description: `确定性 PRNG ${n} tick 流（seed=${seed}）：直推 vs 乱序 defer，含 chainLate/outlier/尘/缺 block·li/0·负·NaN bnb/随机 factorParams（flexFallSwingPct/secRsiMaxBars/bar5mRsiMaxBars/minPriceUpdateBnb/holderDustBnb）；检查点 T4c 80 键投影 + patch _positions/_blockBuyAgg`,
        ops,
        config: cfgR,
        seed,
        pathDependent: true,
        notes: opts.notes,
    });
}

function buildRandom001() {
    return buildRandomT4c(1, 20261224, {
        n: 200,
        factorParams: {
            flexFallSwingPct: 8, secRsiMaxBars: 60, bar5mRsiMaxBars: 30,
            minPriceUpdateBnb: 0.002, holderDustBnb: 0.015, quietThresholdMs: 1000000000,
        },
        streamOpts: { longGap: true },
        seedFields: {
            _positions: new Map([['posR', { buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 100e-9 }]]),
            _lastPositionKey: 'posR',
            _blockBuyAgg: new Map(),
        },
        checkpoints: [60, 120, 200],
        notes: '默认 factorParams + 长 gap 触发 prune/_relPriceTrendLastPruned；patch _positions 最小三字段验 AfterEntry；每检查点前 patch _blockBuyAgg 空 Map 隔离 T4e。',
    });
}

function buildRandom002() {
    return buildRandomT4c(2, 20261225, {
        n: 200,
        factorParams: {
            flexFallSwingPct: 12, secRsiMaxBars: 20, bar5mRsiMaxBars: 5,
            minPriceUpdateBnb: 0.001, holderDustBnb: 0, quietThresholdMs: 1000000000,
        },
        streamOpts: { longGap: false },
        seedFields: {
            _positions: new Map([['posR2', { buyTime: T0 + 2000, buySignalAt: null, buyPriceBnb: 0 }]]),
            _lastPositionKey: 'posR2',
            _blockBuyAgg: new Map(),
        },
        checkpoints: [80, 200],
        notes: '随机 factorParams（flexFallSwingPct=12 / secRsiMaxBars=20 / bar5mRsiMaxBars=5 / minPriceUpdateBnb=0.001 / holderDustBnb=0）+ buySignalAt:null 回落 buyTime / buyPriceBnb=0 AfterEntry 降级。',
    });
}

function buildRandom003() {
    return buildRandomT4c(3, 20261226, {
        n: 220,
        factorParams: {
            flexFallSwingPct: 5, secRsiMaxBars: 8, bar5mRsiMaxBars: 4,
            minPriceUpdateBnb: 0.003, holderDustBnb: 0.02, quietThresholdMs: 1000000000,
        },
        streamOpts: { longGap: true },
        seedFields: {
            _positions: new Map([['posR3', { buyTime: T0 + 1000, buySignalAt: T0 + 1500, buyPriceBnb: 120e-9 }]]),
            _lastPositionKey: 'posR3',
            _blockBuyAgg: new Map(),
        },
        checkpoints: [80, 160, 220],
        notes: 'flexFallSwingPct=5 / secRsiMaxBars=8 / bar5mRsiMaxBars=4 / minPriceUpdateBnb=0.003 / holderDustBnb=0.02；长 gap 跨 5m bar 与副本裁剪。',
    });
}

// ───────────────────────── 18. fa-t4c-flex-nonnumber-001 ─────────────────────────

function buildFlexNonnumber001() {
    // QA blocking：flexFallSwingPct 非 number 类型（string/bool/array/object）JS typeof 检查回落 8；
    // 覆盖三序列：无回弹 / 10% 回弹（区分 12 与 8）/ 5% 回弹（区分 1 与 8）。真实 JS 期望录制。
    const ops = [];
    const values = [
        ['str12', '12'],
        ['true', true],
        ['arr1', [1]],
        ['obj', {}],
        ['false', false],
        ['arrStr12', ['12']],
    ];
    const seqs = {
        noRebound: {
            arr: [
                { ts: T0, price: 0.5e-8, blk: 99 }, { ts: T0 + 1000, price: 1.0e-8, blk: 100 },
                { ts: T0 + 2000, price: 2.0e-8, blk: 102 }, { ts: T0 + 10000, price: 1.0e-8, blk: 110 },
                { ts: T0 + 14000, price: 0.98e-8, blk: 114 },
            ],
            now: T0 + 14000,
        },
        rebound10: {
            arr: [
                { ts: T0, price: 0.5e-8, blk: 99 }, { ts: T0 + 1000, price: 1.0e-8, blk: 100 },
                { ts: T0 + 2000, price: 2.0e-8, blk: 102 }, { ts: T0 + 10000, price: 1.0e-8, blk: 110 },
                { ts: T0 + 12000, price: 1.10e-8, blk: 112 },
            ],
            now: T0 + 12000,
        },
        rebound5: {
            arr: [
                { ts: T0, price: 0.5e-8, blk: 99 }, { ts: T0 + 1000, price: 1.0e-8, blk: 100 },
                { ts: T0 + 2000, price: 2.0e-8, blk: 102 }, { ts: T0 + 10000, price: 1.0e-8, blk: 110 },
                { ts: T0 + 12000, price: 1.05e-8, blk: 112 },
            ],
            now: T0 + 12000,
        },
    };
    for (const [name, val] of values) {
        const inst = `flexNN_${name}`;
        const tk = `0xflexNN${name}`;
        newFa(ops, inst, cfg({ fourmemeWs: { factorParams: { flexFallSwingPct: val } } }), T0 + 14000);
        reg(ops, tk, { platform: 'flap' }, inst);
        for (const seqKey of ['noRebound', 'rebound10', 'rebound5']) {
            const seq = seqs[seqKey];
            patch(ops, tk, seedTrendState(seq.arr), inst);
            call(ops, 'callFlexFallLegFactors', { token: tk, now: seq.now }, `helper_${name}_${seqKey}`, inst);
            build(ops, tk, seq.now, `snap_${name}_${seqKey}`, inst);
        }
    }
    return mkDef('fa-t4c-flex-nonnumber-001', {
        description: 'flexFallSwingPct 非 number 类型回落 8（QA blocking）："12"/true/[1]/{}/false/["12"] × {无回弹, 10% 回弹, 5% 回弹}；JS typeof 检查一律回落 8（10% 回弹断腿 sec=0/null；5% 回弹不断腿 sec=10/depth=47.5；无回弹 sec=12/depth=51），不得强转 ToNumber（12/1 会改变结果）',
        ops,
        notes: 'config.factorParams.flexFallSwingPct 为非 number（string/bool/array/object）；真实 JS 期望：typeof fp.flexFallSwingPct === "number" 为假 → 回落 8。全部 patchTokenState 种 _relPriceTrend，不跑 processTick；helper 与 buildFactorMap 双覆盖。',
    });
}

// ───────────────────────── __NEXT_BUILDERS__ ─────────────────────────

// ───────────────────────── 执行/落盘/自检 ─────────────────────────

function finalizeFixture(def) {
    const id = def.id;
    const encodedOps = encode(def.ops);
    const decodedOps = decode(encodedOps);
    const decodedDef = {
        ...def,
        ops: decodedOps,
        config: decode(encode(def.config)),
        clock: decode(encode(def.clock)),
        shared: decode(encode(def.shared)),
    };
    const out = H.executeFixture(decodedDef, { slice: 'M1-T4c', expectIds: def.expectIds });
    const actualEvents = out.events.length;
    if (actualEvents !== def.eventsExpectCount) {
        throw new Error(`${id}: eventsExpectCount 预测 ${def.eventsExpectCount} 实际 ${actualEvents}`);
    }
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4c',
        file: id + '.json',
        module: 'richer-fa::t4c',
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        sourceSha256: SOURCE_SHA256,
        description: def.description,
        projection: {
            slice: 'M1-T4c',
            sliceKeys: T4C_KEYS,
            sliceKeyCount: T4C_KEYS.length,
            sliceKeySha256: T4C_KEY_HASH,
            projectionKeys: T4C_PROJECTION_KEYS,
            projectionKeyCount: T4C_PROJECTION_KEYS.length,
            factorKeysProjection: 'T4a∪T4b∪T4c(200)',
            getFactorKeysSliceCount: 200,
            expectIds: def.expectIds,
            gradualKeys: T4C_GRADUAL_KEYS,
        },
        expectIds: def.expectIds,
        eventsExpectCount: actualEvents,
        config: encode(def.config),
        clock: encode(def.clock),
        shared: encode(def.shared),
    };
    if (def.seed !== undefined) fixture.seed = def.seed;
    if (def.notes) fixture.notes = def.notes;
    if (def.pathDependent === true) fixture.pathDependent = true;
    fixture.ops = encodedOps;
    fixture.expect = out.expect;
    fixture.events = encode(out.events);
    if (out.jsOracle) fixture.jsOracle = encode(out.jsOracle);
    const body = JSON.stringify(fixture, null, 2);
    fixture.fixtureSha256 = sha256(body);
    return fixture;
}

function selfCheck(fixture, filePath) {
    const copy = Object.assign({}, fixture);
    const recorded = copy.fixtureSha256;
    delete copy.fixtureSha256;
    if (sha256(JSON.stringify(copy, null, 2)) !== recorded) throw new Error(`${fixture.fixtureId}: fixtureSha256 不匹配`);
    validateEncoded(fixture.ops, `ops[${fixture.fixtureId}]`);
    validateEncoded(fixture.expect, `expect[${fixture.fixtureId}]`);
    validateEncoded(fixture.events, `events[${fixture.fixtureId}]`);
    validateEncoded(fixture.config, `config[${fixture.fixtureId}]`);
    if (fixture.jsOracle) validateEncoded(fixture.jsOracle, `jsOracle[${fixture.fixtureId}]`);
    const text = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(text);
    const parsedCopy = Object.assign({}, parsed);
    const parsedSha = parsedCopy.fixtureSha256;
    delete parsedCopy.fixtureSha256;
    if (sha256(JSON.stringify(parsedCopy, null, 2)) !== parsedSha) throw new Error(`${fixture.fixtureId}: 文件重算 sha 不符`);
    if (parsed.fixtureId !== fixture.fixtureId) throw new Error(`${fixture.fixtureId}: 回读 fixtureId 不符`);
    const declared = new Set();
    for (const op of fixture.ops) if (op.expectId !== undefined) declared.add(op.expectId);
    if (!Array.isArray(fixture.expectIds)) throw new Error(`${fixture.fixtureId}: 顶层缺 expectIds`);
    if (fixture.expectIds.length !== declared.size) throw new Error(`${fixture.fixtureId}: expectIds 长度不符`);
    for (const id of fixture.expectIds) if (!declared.has(id)) throw new Error(`${fixture.fixtureId}: expectIds 含未声明 ${id}`);
    const actual = new Set(Object.keys(fixture.expect));
    for (const id of declared) if (!actual.has(id)) throw new Error(`${fixture.fixtureId}: expect 缺 ${id}`);
    for (const id of actual) if (!declared.has(id)) throw new Error(`${fixture.fixtureId}: expect 多 ${id}`);
    if (!Array.isArray(fixture.events) || fixture.events.length !== fixture.eventsExpectCount) {
        throw new Error(`${fixture.fixtureId}: events 长度不符 eventsExpectCount`);
    }
    for (const bad of ['/Users/', '/var/folders', os.tmpdir(), '__TMP__']) {
        if (text.includes(bad)) throw new Error(`${fixture.fixtureId}: 泄漏路径 ${bad}`);
    }
    // 确定性重放：真实 JS 再跑一遍结果必须逐字相同
    const def = {
        ...fixture,
        ops: decode(fixture.ops),
        config: decode(fixture.config),
        clock: decode(fixture.clock),
        shared: decode(fixture.shared),
    };
    const out = H.executeFixture(def, { slice: 'M1-T4c', expectIds: fixture.expectIds });
    if (JSON.stringify(out.expect) !== JSON.stringify(fixture.expect)) throw new Error(`${fixture.fixtureId}: 重放 expect 不确定`);
    if (JSON.stringify(encode(out.events)) !== JSON.stringify(fixture.events)) throw new Error(`${fixture.fixtureId}: 重放 events 不确定`);
    if (out.jsOracle && JSON.stringify(encode(out.jsOracle)) !== JSON.stringify(fixture.jsOracle)) {
        throw new Error(`${fixture.fixtureId}: 重放 jsOracle 不确定`);
    }
    return { id: fixture.fixtureId, ops: fixture.ops.length, expectIds: actual.size, events: fixture.events.length };
}

// 自检辅助
function getSnap(fx, key) {
    const v = fx.expect[key];
    if (v && typeof v === 'object' && v.factors && typeof v.factors === 'object') return v.factors;
    return v;
}
function numVal(v) {
    if (v && typeof v === 'object' && v.$jsNumber) {
        if (v.$jsNumber === 'NaN') return NaN;
        if (v.$jsNumber === 'Infinity') return Infinity;
        if (v.$jsNumber === '-Infinity') return -Infinity;
        if (v.$jsNumber === '-0') return -0;
    }
    return v;
}
function assertEq(a, b, label) {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${label}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}
function assertClose(a, b, label, tol = 1e-9) {
    const x = numVal(a), y = numVal(b);
    if (typeof x === 'number' && typeof y === 'number') {
        if (!(Math.abs(x - y) <= tol * Math.max(1, Math.abs(x), Math.abs(y)))) throw new Error(`${label}: ${x} != ${y}`);
        return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${label}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}
function factorKeys(fx, key) {
    const s = getSnap(fx, key);
    return Object.keys(s);
}
function assertHasT4cKeys(fx, key, expectAll) {
    const f = getSnap(fx, key);
    if (!f || typeof f !== 'object') throw new Error(`${fx.fixtureId}.${key}: 非对象`);
    for (const k of [...T4A_KEYS, ...T4B_KEYS]) {
        if (!Object.prototype.hasOwnProperty.call(f, k)) throw new Error(`${fx.fixtureId}.${key}: 缺键 ${k}`);
    }
    const t4cPresent = T4C_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(f, k));
    if (expectAll && t4cPresent.length !== 80) {
        throw new Error(`${fx.fixtureId}.${key}: T4c 应 80 键全在，实得 ${t4cPresent.length}`);
    }
    return f;
}

const EMPTY_ZERO_KEYS = [
    'launchMaxPullbackPct', 'launchPullbackN', 'relTrades180s', 'relTrades60s',
    'trendDataPoints', 'holderTrendDataPoints', 'holderTrendDataPointsExSniper',
    'legPostGapBuyBnb', 'legPreGapBuyBnb', 'tradedBlkCount',
];
const EMPTY_NULL_KEYS = [
    'athVsFloorPct', 'athVsLaunchPct', 'currentVsFloorPct', 'currentVsLaunchPct',
    'launchConstVsPct', 'launchMinVsFloorPct', 'minVsFirstPricePct', 'mcapFromPeakPct',
    'minMcap180s', 'minMcap300s', 'minCurVs180sPct', 'minCurVs300sPct', 'priceVsMean180Pct',
    'holderFastDrawdownAbs', 'holderFastDrawdownDropBlocks', 'holderFastDrawdownHit',
    'holderFastDrawdownReboundJump', 'holderFastDrawdownRecoveryBlocks', 'holderFastDrawdownRecoveryMs',
    'holderRecent4BlockNetChange', 'rsi14Sec', 'rsi9Bar5mRt',
    'riseConcentrationEndPct', 'riseConcentrationPct', 'riseLegAmplPct', 'riseLegSec',
    'riseLegStartVsFirstPct', 'riseLegTailJumpSharePct', 'surgeStartSec', 'swingDirSwitchN',
    'tradedBlkConcPct', 'fallLegDepthPct', 'fallLegDepthPctAfterEntry', 'fallLegDepthPctFlex',
    'fallLegDepthPctFlexAfterEntry', 'fallLegMaxDrop3sPct', 'fallLegSec', 'fallLegSecAfterEntry',
    'fallLegSecFlex', 'fallLegSecFlexAfterEntry', 'legGapRatioPct', 'legMaxGapSec',
    'legPrePostBuyRatioPct', 'tradedBlkChg10Pct', 'tradedBlkChg20Pct', 'tradedBlkChg5Pct',
    'minMaxBlockSpan',
];

function checkDefault001(fx) {
    const s = getSnap(fx, 'snap');
    const own = Object.keys(s);
    const t4cPresent = T4C_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(s, k));
    if (t4cPresent.length !== 57) throw new Error(`default-001: T4c 在场应 57 得 ${t4cPresent.length}`);
    for (const k of EMPTY_ZERO_KEYS) if (s[k] !== 0) throw new Error(`default-001: ${k} 应 0 得 ${JSON.stringify(s[k])}`);
    for (const k of EMPTY_NULL_KEYS) if (s[k] !== null) throw new Error(`default-001: ${k} 应 null 得 ${JSON.stringify(s[k])}`);
    const absent = T4C_KEYS.filter((k) => !Object.prototype.hasOwnProperty.call(s, k)).sort();
    const expAbsent = [...T4C_GRADUAL_KEYS].sort();
    assertEq(absent, expAbsent, 'default-001 缺席键');
    // 空态 state
    const st = fx.expect.state;
    assertEq(st._priceSeries, [], 'st._priceSeries');
    assertEq(st._relPriceTrend, [], 'st._relPriceTrend');
    assertEq(st._relPriceTrendLastPruned, null, 'st._relPriceTrendLastPruned');
    assertEq(st._trendRunMaxPrice, 0, 'st._trendRunMaxPrice');
    assertEq(st._trendPullbackN, 0, 'st._trendPullbackN');
    assertEq(st._trendMaxPullbackPct, 0, 'st._trendMaxPullbackPct');
    assertEq(st._relHighestPriceBnb, 0, 'st._relHighestPriceBnb');
    assertEq(st._relHighestAt, 0, 'st._relHighestAt');
    assertEq(st._postPeakBuyBnb, 0, 'st._postPeakBuyBnb');
    assertEq(st._secCurrent, null, 'st._secCurrent');
    assertEq(st._secCloses, [], 'st._secCloses');
    assertEq(st._bar5mCurrent, null, 'st._bar5mCurrent');
    assertEq(st._bar5mCloses, [], 'st._bar5mCloses');
    assertEq(st._holderSeries, [], 'st._holderSeries');
    assertEq(st._holderExSniperStartBlock, null, 'st._holderExSniperStartBlock');
    assertEq(st._holderDistinctBlocks, 0, 'st._holderDistinctBlocks');
    assertEq(st._holderEvents, [], 'st._holderEvents');
    assertEq(st._holderSeriesDirty, false, 'st._holderSeriesDirty');
    assertEq(st._holderHistorySnapshots, [], 'st._holderHistorySnapshots');
    assertEq(st._holderHistoryBlocksMap, null, 'st._holderHistoryBlocksMap');
    assertEq(st._holderHistoryDirty, false, 'st._holderHistoryDirty');
    assertEq(st._holderHistoryDeferred, false, 'st._holderHistoryDeferred');
    assertEq(st._blockBuyAgg, { $jsMap: [] }, 'st._blockBuyAgg');
    assertEq(st._positions, { $jsMap: [] }, 'st._positions');
    assertEq(st._lastPositionKey, null, 'st._lastPositionKey');
    // getFactorKeys 期望 200 + oracle 490/sha
    const keys = fx.expect.keys.$jsSet;
    if (!Array.isArray(keys) || keys.length !== 200) throw new Error(`default-001: keys 应 200 得 ${keys && keys.length}`);
    assertEq(keys, T4C_FACTOR_KEYS_UNION, 'default-001 keys 集');
    const o = fx.jsOracle.getFactorKeys[0];
    if (o.fullKeyCount !== 490) throw new Error(`default-001: oracle 应 490 得 ${o.fullKeyCount}`);
    if (o.fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') throw new Error('default-001: oracle sha 异常');
    if (fx.expect.missing !== null) throw new Error('default-001: missing 应 null');
}

// ───────────────────────── 各 fixture 精确自检 ─────────────────────────

function checkAllProjections(fx) {
    const projSet = new Set(T4C_PROJECTION_KEYS);
    const checkFactors = (f, label) => {
        if (!f || typeof f !== 'object') return;
        for (const k of [...T4A_KEYS, ...T4B_KEYS]) {
            if (!Object.prototype.hasOwnProperty.call(f, k)) throw new Error(`${label}: 缺投影键 ${k}`);
        }
        for (const k of Object.keys(f)) {
            if (!projSet.has(k)) throw new Error(`${label}: 非投影键 ${k}`);
        }
    };
    for (const [k, v] of Object.entries(fx.expect)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            if (v.factors && typeof v.factors === 'object') checkFactors(v.factors, `${fx.fixtureId}.${k}.factors`);
            else if (Object.prototype.hasOwnProperty.call(v, 'platform') && Object.prototype.hasOwnProperty.call(v, 'tokenAgeSec')) {
                checkFactors(v, `${fx.fixtureId}.${k}`);
            }
        }
    }
    for (const e of fx.events) {
        if (e.factors) checkFactors(e.factors, `${fx.fixtureId}.events.${e.tokenAddress}`);
    }
}

function checkAnchors(fx) {
    const a = getSnap(fx, 'snapA');
    if (a.athVsFloorPct !== 50 || a.athVsLaunchPct !== 50 || a.currentVsFloorPct !== 50 || a.currentVsLaunchPct !== 50 || a.launchConstVsPct !== 50) throw new Error('anchors A 异常');
    if (a.launchMinVsFloorPct !== 0 || a.minVsFirstPricePct !== 0 || a.mcapFromPeakPct !== 0) throw new Error('anchors A min/mcap 异常');
    const up = getSnap(fx, 'snapUp');
    if (up.currentVsLaunchPct !== 150 || up.currentVsFloorPct !== 150 || up.launchConstVsPct !== 150) throw new Error('anchors Up 异常');
    const dn = getSnap(fx, 'snapDn');
    if (dn.currentVsLaunchPct !== 0 || dn.currentVsFloorPct !== -50 || dn.launchConstVsPct !== -50 || dn.launchMinVsFloorPct !== -50 || dn.minVsFirstPricePct !== -50 || dn.mcapFromPeakPct !== 50 || dn.athVsFloorPct !== 100 || dn.athVsLaunchPct !== 0) throw new Error('anchors Dn 异常');
    const low = getSnap(fx, 'snapLow');
    if (low.currentVsLaunchPct !== 25 || low.currentVsFloorPct !== 25 || low.launchConstVsPct !== 0) throw new Error('anchors Low 异常');
    const high = getSnap(fx, 'snapHigh');
    if (high.currentVsLaunchPct !== 20 || high.currentVsFloorPct !== 20 || high.launchConstVsPct !== 20 || high.launchMinVsFloorPct !== 20 || high.minVsFirstPricePct !== -20 || high.athVsFloorPct !== 50 || high.athVsLaunchPct !== 0) throw new Error('anchors High 异常');
    const sl = getSnap(fx, 'snapSellLow');
    if (sl.currentVsLaunchPct !== 35 || sl.currentVsFloorPct !== 5 || sl.launchConstVsPct !== -5.5 || sl.launchMinVsFloorPct !== -22.22 || sl.minVsFirstPricePct !== 0) throw new Error('anchors SellLow 异常');
    const k2 = getSnap(fx, 'snapK2');
    if (k2.currentVsLaunchPct !== 20 || k2.currentVsFloorPct !== -10 || k2.launchConstVsPct !== -10 || k2.launchMinVsFloorPct !== -25 || k2.minVsFirstPricePct !== -25 || k2.athVsFloorPct !== 33.33 || k2.athVsLaunchPct !== 0 || k2.mcapFromPeakPct !== 10) throw new Error('anchors K2 异常');
    const j2 = getSnap(fx, 'snapJ2');
    if (j2.currentVsLaunchPct !== 86.67 || j2.currentVsFloorPct !== 40 || j2.athVsFloorPct !== 86.67 || j2.athVsLaunchPct !== 40) throw new Error('anchors J2 异常');
    const j3 = getSnap(fx, 'snapJ3');
    if (j3.currentVsLaunchPct !== 21.43 || j3.currentVsFloorPct !== 6.25 || j3.launchConstVsPct !== -15) throw new Error('anchors J3 异常');
    const flap = getSnap(fx, 'snapFlap');
    if (flap.currentVsLaunchPct !== 100 || flap.launchConstVsPct !== 100 || flap.athVsLaunchPct !== 100) throw new Error('anchors Flap 异常');
    const q = getSnap(fx, 'snapQuote');
    if (q.currentVsLaunchPct !== 200 || q.launchConstVsPct !== 200 || q.athVsFloorPct !== 200 || q.athVsLaunchPct !== 50 || q.launchMinVsFloorPct !== 100) throw new Error('anchors Quote 异常');
    const g = getSnap(fx, 'snapGang');
    if (g.currentVsLaunchPct !== 100 || g.currentVsFloorPct !== null || g.launchConstVsPct !== null || g.launchMinVsFloorPct !== null || g.athVsFloorPct !== 100 || g.athVsLaunchPct !== 100) throw new Error('anchors Gang 异常');
    const dust = getSnap(fx, 'snapDust');
    if (dust.currentVsLaunchPct !== null || dust.currentVsFloorPct !== null || dust.launchConstVsPct !== null || dust.launchMinVsFloorPct !== null || dust.minVsFirstPricePct !== null || dust.athVsFloorPct !== null || dust.athVsLaunchPct !== null) throw new Error('anchors Dust 异常');
    const out = getSnap(fx, 'snapOut');
    if (out.currentVsLaunchPct !== 0 || out.currentVsFloorPct !== -5 || out.minVsFirstPricePct !== -5 || out.athVsLaunchPct !== 0) throw new Error('anchors Out 异常');
    const mf = getSnap(fx, 'snapMinFirst');
    if (mf.minVsFirstPricePct !== -20 || mf.athVsLaunchPct !== 0 || mf.mcapFromPeakPct !== 20) throw new Error('anchors MinFirst 异常');
    const dv = getSnap(fx, 'snapDiverge');
    if (dv.athVsFloorPct !== 60 || dv.athVsLaunchPct !== 20 || dv.currentVsFloorPct !== -10 || dv.currentVsLaunchPct !== 20 || dv.launchMinVsFloorPct !== -25 || dv.minVsFirstPricePct !== -25 || dv.mcapFromPeakPct !== 25) throw new Error('anchors Diverge 异常');
    const stK2 = fx.expect.stK2;
    if (stK2._relFirstPriceBnb !== FM * 1.0 || stK2._firstBuyPriceBnb !== FM * 1.0 || stK2._minRelPriceBnb !== FM * 0.75 || stK2._relPriceBnb !== FM * 0.9) throw new Error('anchors stK2 锚字段异常');
}

function checkMcap(fx) {
    const drop = getSnap(fx, 'snapDrop');
    if (drop.mcapFromPeakPct !== 20) throw new Error('mcap drop 异常');
    const nh = getSnap(fx, 'snapNewHigh');
    if (nh.mcapFromPeakPct !== 0) throw new Error('mcap newHigh 异常');
    if (fx.expect.stNewHigh._relHighestPriceBnb !== 2.4e-6 || fx.expect.stNewHigh._relHighestAt !== T0 + 3000) throw new Error('mcap stNewHigh 异常');
    const tie = getSnap(fx, 'snapTie');
    if (tie.mcapFromPeakPct !== 0 || fx.expect.stTie._relHighestAt !== T0 + 3000) throw new Error('mcap tie 异常');
    const fall = getSnap(fx, 'snapFall');
    if (fall.mcapFromPeakPct !== 16.67) throw new Error('mcap fall 异常');
    const da = getSnap(fx, 'snapDustAny');
    if (da.mcapFromPeakPct !== 0 || fx.expect.stDustAny.highestPriceBnb !== 3e-6 || fx.expect.stDustAny._relHighestPriceBnb !== 2.4e-6) throw new Error('mcap dust 双轨异常');
    if (fx.expect.stDustAny._priceSeries.length !== 1 || fx.expect.stDustAny._priceSeries[0].price !== 3e-6 || fx.expect.stDustAny._relPriceTrend.length !== 5) throw new Error('mcap dust 轨点数异常');
    const out = getSnap(fx, 'snapOutlier');
    if (out.mcapFromPeakPct !== 0 || fx.expect.stOutlier._priceSeries.length !== 1 || fx.expect.stOutlier._priceSeries[0].price !== 3e-6 || fx.expect.stOutlier._relPriceTrend.length !== 5 || fx.expect.stOutlier.currentPriceBnb !== 3e-6) throw new Error('mcap outlier 异常');
    if (getSnap(fx, 'snapNoSupply').mcapFromPeakPct !== null) throw new Error('mcap noSupply 应 null');
    if (getSnap(fx, 'snapEmpty').mcapFromPeakPct !== null) throw new Error('mcap empty 应 null');
    const patched = fx.expect.stPostPatched;
    if (patched._postPeakBuyBnb !== 0.5 || patched._postPeakBuyCnt !== 3 || patched._postPeakSmallBuyBnb08 !== 0.2 || patched._postPeakSmallBuyCnt10 !== 2) throw new Error('mcap postPatched 异常');
    const np = fx.expect.stPostNonPeak;
    if (np._postPeakBuyBnb !== 0.5 || np._postPeakBuyCnt !== 3 || np._postPeakSmallBuyBnb08 !== 0.2 || np._postPeakSmallBuyCnt10 !== 2 || np._relHighestPriceBnb !== 2e-6) throw new Error('mcap postNonPeak 应保持');
    const cl = fx.expect.stPostCleared;
    if (cl._postPeakBuyBnb !== 0 || cl._postPeakBuyCnt !== 0 || cl._postPeakSmallBuyBnb08 !== 0 || cl._postPeakSmallBuyCnt10 !== 0 || cl._relHighestPriceBnb !== 3e-6 || cl._relHighestAt !== T0 + 3000) throw new Error('mcap postCleared 异常');
}

function checkWindowFloor(fx) {
    assertEq(fx.expect.wNull, { minPrice: null, relTrades: 0 }, 'wf wNull');
    assertEq(fx.expect.wEmpty, { minPrice: null, relTrades: 0 }, 'wf wEmpty');
    assertEq(fx.expect.wNow0, { minPrice: null, relTrades: 0 }, 'wf wNow0');
    assertEq(fx.expect.wShort, { minPrice: null, relTrades: 2 }, 'wf wShort');
    assertEq(fx.expect.wExact, { minPrice: 1.2e-8, relTrades: 2 }, 'wf wExact');
    assertEq(fx.expect.wAnchorLow, { minPrice: 0.9e-8, relTrades: 2 }, 'wf wAnchorLow');
    assertEq(fx.expect.wSameSecCut, { minPrice: 1.1e-8, relTrades: 1 }, 'wf wSameSecCut');
    assertEq(fx.expect.wFuture, { minPrice: 1.2e-8, relTrades: 1 }, 'wf wFuture');
    assertEq(fx.expect.wLastPruned, { minPrice: 1.1e-8, relTrades: 1 }, 'wf wLastPruned');
    assertEq(fx.expect.wLastPrunedLate, { minPrice: null, relTrades: 1 }, 'wf wLastPrunedLate');
    if (fx.expect.dExact.min180 !== 1.2e-8 || fx.expect.dExact.cnt180 !== 2 || fx.expect.dExact.mean180 !== 1.3e-8 || fx.expect.dExact.min300 !== null || fx.expect.dExact.cnt300 !== 3 || fx.expect.dExact.cnt60 !== 1) throw new Error('wf dExact 异常');
    if (fx.expect.d60Boundary.cnt60 !== 1 || fx.expect.d60Boundary.cnt180 !== 4) throw new Error('wf d60Boundary 异常');
    if (fx.expect.dLastPruned.min180 !== 1.1e-8 || fx.expect.dLastPruned.min300 !== 1.1e-8) throw new Error('wf dLastPruned 异常');
    // 200 组随机 reference 对拍
    const batchOp = decode(fx.ops).find((o) => o.op === 'callWindowFloorBatch');
    if (!batchOp || batchOp.cases.length !== 200) throw new Error('wf random200 cases 数异常');
    const out = decode(fx.expect.random200);
    if (out.length !== 200) throw new Error('wf random200 输出数异常');
    const ref = (arr, lp, now, winSec) => {
        const cut = now - winSec * 1000;
        const valid = arr.filter((p) => p.ts <= now && p.price > 0);
        const inWin = valid.filter((p) => p.ts > cut);
        const before = valid.filter((p) => p.ts <= cut);
        let anchor = before.length ? before[before.length - 1] : null;
        if (!anchor && lp && lp.ts <= cut && lp.price > 0) anchor = lp;
        if (!anchor) return { minPrice: null, relTrades: inWin.length };
        let mn = anchor.price;
        for (const p of inWin) if (p.price < mn) mn = p.price;
        return { minPrice: mn, relTrades: inWin.length };
    };
    for (let i = 0; i < 200; i++) {
        const c = batchOp.cases[i];
        const r180 = ref(c.arr, c.lastPruned, c.now, 180);
        const r300 = ref(c.arr, c.lastPruned, c.now, 300);
        assertEq(out[i].w, r180, `wf random w ${i}`);
        if (out[i].dual.min180 !== r180.minPrice || out[i].dual.cnt180 !== r180.relTrades || out[i].dual.min300 !== r300.minPrice || out[i].dual.cnt300 !== r300.relTrades) {
            throw new Error(`wf random dual ${i} 不等`);
        }
    }
    const early = getSnap(fx, 'snapEarly');
    if (early.minMcap180s !== null || early.minMcap300s !== null || early.relTrades180s !== 1 || early.priceVsMean180Pct !== 0) throw new Error('wf early 异常');
    const s181 = getSnap(fx, 'snap181');
    if (Math.abs(s181.minMcap180s - 11.5) > 1e-9 || s181.minMcap300s !== null || s181.relTrades180s !== 8 || s181.minCurVs180sPct !== 107.34) throw new Error(`wf 181 异常: ${s181.minMcap180s}/${s181.relTrades180s}/${s181.minCurVs180sPct}`);
    const post = getSnap(fx, 'snapPostPrune');
    if (post.minMcap180s !== 13 || post.minMcap300s !== 13 || post.relTrades180s !== 1 || post.priceVsMean180Pct !== 0) throw new Error('wf postPrune 异常');
    if (fx.expect.stPrune._relPriceTrend.length !== 1 || fx.expect.stPrune._relPriceTrendLastPruned.price !== 1.3e-8) throw new Error('wf stPrune 异常');
    const md = getSnap(fx, 'snapMeanDiv');
    if (md.priceVsMean180Pct !== 50 || fx.expect.stMeanDiv._relPriceBnb !== 1e-8 || fx.expect.stMeanDiv.currentPriceBnb !== 1.5e-8) throw new Error('wf meanDiv 异常');
    const dd = getSnap(fx, 'snapDirect'), ds = getSnap(fx, 'snapShuf');
    for (const k of ['minMcap180s', 'minMcap300s', 'minCurVs180sPct', 'minCurVs300sPct', 'relTrades180s', 'relTrades60s', 'priceVsMean180Pct']) {
        if (JSON.stringify(dd[k]) !== JSON.stringify(ds[k])) throw new Error(`wf defer 差 ${k}`);
    }
}

function checkTrenddet(fx) {
    const d = fx.expect.detDefaults;
    if (d._trendDetector.minDataPoints !== 6 || d._trendDetector.maxDataPoints.$jsNumber !== 'Infinity' || d._trendDetector.cvThreshold !== 0.005 || d._trendDetector.scoreThreshold !== 30 || d._trendDetector.totalReturnThreshold !== 5 || d._trendDetector.riseRatioThreshold !== 0.5 || d._trendDetector.minSlopeThreshold !== 0.02) throw new Error('trenddet Trend defaults 异常');
    if (d._holderTrendDetector.cvThreshold !== 0.02 || d._holderTrendDetector.growthRatioThreshold !== 3 || d._holderTrendDetector.minSlopeThreshold !== 0.01) throw new Error('trenddet Holder defaults 异常');
    if (fx.expect.tdCv6 !== 0.48795003647426655) throw new Error('tdCv6 异常');
    if (fx.expect.tdSlope6 !== 1 || fx.expect.tdSlopeOne !== 0 || fx.expect.tdMedianEven !== 2.5 || fx.expect.tdMedianOdd !== 2) throw new Error('trenddet slope/median 异常');
    assertEq(fx.expect.tdConfirm6, { trendPriceUp: 1, trendMedianUp: 1, relativeSlope: 0.2857142857142857 }, 'tdConfirm6');
    if (fx.expect.tdStrength6.score !== 80) throw new Error('tdStrength6 异常');
    for (const id of ['tdDetect8', 'tdDetect6']) {
        const r = fx.expect[id];
        if (!r.passed || r.firstPassPoint !== 6 || r.score !== 80 || r.totalReturn !== 500 || r.riseRatio !== 1 || r.cv !== 0.48795003647426655 || r.direction.$jsUndefined !== true) throw new Error(`trenddet ${id} 异常`);
    }
    assertEq(fx.expect.tdDetectFlat, { passed: false, reason: 'not_passed', dataPoints: 6, lastStep: 1, score: 0, totalReturn: 0, riseRatio: 0, cv: 0, direction: 0 }, 'tdDetectFlat');
    assertEq(fx.expect.tdDetectShort, { passed: false, reason: 'insufficient_data', dataPoints: 3 }, 'tdDetectShort');
    assertEq(fx.expect.tdDetectNull, { passed: false, reason: 'insufficient_data', dataPoints: 0 }, 'tdDetectNull');
    if (fx.expect.tdFourStepPass.passed !== true || fx.expect.tdFourStepFlat.step !== 1) throw new Error('tdFourStep 异常');
    assertEq(fx.expect.hdDecreaseStats, { decreaseCount: 3, decreaseRatio: 0.6, consecutiveDecreases: 3, recentDecreaseCount: 3, recentDecreaseRatio: 0.75 }, 'hdDecreaseStats');
    const u = fx.expect.detTrendAfterUpdate._trendDetector;
    if (u.minDataPoints !== null || u.maxDataPoints !== 8 || u.cvThreshold !== 0 || u.scoreThreshold !== 30 || u.riseRatioThreshold !== 0.25 || u.minSlopeThreshold !== 0.02) throw new Error('trenddet updateConfig 异常');
    const u2 = fx.expect.detTrendAfterUpdate2._trendDetector;
    if (u2.minDataPoints !== 6 || u2.maxDataPoints.$jsNumber !== 'Infinity') throw new Error('trenddet updateConfig2 异常');
    const uh = fx.expect.detHolderAfterUpdate._holderTrendDetector;
    if (uh.minDataPoints !== null || uh.cvThreshold !== 0 || uh.growthRatioThreshold !== 7 || uh.minSlopeThreshold !== 0.01) throw new Error('trenddet holder update 异常');
    const fz = fx.expect.detTrendFalsy._trendDetector;
    if (fz.minDataPoints !== 6 || fz.maxDataPoints.$jsNumber !== 'Infinity' || fz.cvThreshold !== 0.005 || fz.scoreThreshold !== 0 || fz.totalReturnThreshold !== 0 || fz.riseRatioThreshold !== 0 || fz.minSlopeThreshold !== 0) throw new Error('trenddet falsy 异常');
    const kz = fx.expect.detTrendKeepZero._trendDetector;
    if (kz.minDataPoints !== 2 || kz.maxDataPoints !== -3 || kz.cvThreshold !== 0 || kz.minSlopeThreshold !== 5) throw new Error('trenddet keepZero 异常');
    const nz = fx.expect.detTrendNaN._trendDetector;
    if (nz.minDataPoints !== 6 || nz.maxDataPoints.$jsNumber !== 'Infinity' || nz.cvThreshold.$jsNumber !== 'NaN') throw new Error('trenddet NaN 异常');
    const negz = fx.expect.detTrendNegZero._trendDetector;
    if (negz.minSlopeThreshold.$jsNumber !== '-0' || negz.scoreThreshold.$jsNumber !== '-0') throw new Error(`trenddet -0 编码异常: ${JSON.stringify(negz)}`);
    if (fx.expect.tdCvEqBlocks.step !== 1) throw new Error('tdCvEqBlocks 应 step1');
    if (fx.expect.tdCvJustBelow.passed !== true) throw new Error('tdCvJustBelow 应通过');
    if (!fx.expect.tdScoreEqPass.passed || fx.expect.tdScoreJustAbove.lastStep !== 3) throw new Error('trenddet score 边界异常');
    if (fx.expect.tdReturnEqBlocks.lastStep !== 4 || !fx.expect.tdReturnJustBelow.passed) throw new Error('trenddet return 边界异常');
    if (fx.expect.tdRiseEqBlocks.lastStep !== 4 || !fx.expect.tdRiseJustBelow.passed) throw new Error('trenddet riseRatio 边界异常');
    if (fx.expect.tdMaxLessMin.lastStep !== 3 || fx.expect.tdMaxLessMin.dataPoints !== 3) throw new Error('trenddet maxLessMin 异常');
    if (!fx.expect.hdDetect8.passed || fx.expect.hdDetect8.firstPassPoint !== 6 || fx.expect.hdDetect8.growthRatio !== 500) throw new Error('hdDetect8 异常');
    if (fx.expect.hdGrowthEqBlocks.passed || !fx.expect.hdGrowthJustBelow.passed || fx.expect.hdRiseEqBlocks.passed) throw new Error('holder 阈值边界异常');
}

function checkTrend(fx) {
    const s6 = getSnap(fx, 'snap6');
    const exp6 = { trendCV: 0.13662601021279464, trendConsecutiveDowns: 0, trendDataPoints: 6, trendDrawdownFromWindowHigh: 0, trendMedianUp: 1, trendPriceUp: 1, trendRecentDownCount: 0, trendRecentDownRatio: 0, trendRiseRatio: 1, trendSlope: 0.08000000000000007, trendStrengthScore: 80, trendTotalReturn: 50.000000000000014 };
    for (const [k, v] of Object.entries(exp6)) assertEq(s6[k], v, `trend snap6 ${k}`);
    const s9 = getSnap(fx, 'snap9');
    if (s9.trendDataPoints !== 8 || s9.trendTotalReturn !== 63.636363636363626 || s9.trendCV !== 0.15801985155020132 || s9.trendSlope !== 0.0689655172413792 || s9.trendStrengthScore !== 80) throw new Error('trend snap9 异常');
    const ssb = getSnap(fx, 'snapSameBucket');
    if (ssb.trendDataPoints !== 1 || T4C_GRADUAL_KEYS.some((k) => k.startsWith('trend') && k in ssb)) throw new Error('trend sameBucket 异常');
    const sss = getSnap(fx, 'snapSameSec');
    if (sss.trendDataPoints !== 1 || Object.keys(sss).filter((k) => k.startsWith('trend')).length !== 1) throw new Error('trend sameSec 异常');
    const s2 = getSnap(fx, 'snap2');
    for (const k of ['trendCV', 'trendConsecutiveDowns', 'trendDrawdownFromWindowHigh', 'trendRecentDownCount', 'trendRecentDownRatio', 'trendRiseRatio', 'trendTotalReturn']) {
        if (!(k in s2)) throw new Error(`trend snap2 缺 ${k}`);
    }
    for (const k of ['trendMedianUp', 'trendPriceUp', 'trendSlope', 'trendStrengthScore']) {
        if (k in s2) throw new Error(`trend snap2 不应有 ${k}`);
    }
    const flat4 = getSnap(fx, 'snapFlat4');
    if (flat4.trendCV !== 0 || flat4.trendRiseRatio !== 1 || flat4.trendTotalReturn !== 0 || flat4.trendStrengthScore !== 2 || flat4.trendPriceUp !== 0 || flat4.trendMedianUp !== 0) throw new Error('trend flat4 异常');
    const zp = getSnap(fx, 'snapZeroPrice');
    if (zp.trendCV !== 0 || zp.trendStrengthScore.$jsNumber !== 'NaN' || zp.trendTotalReturn !== 0 || zp.trendSlope !== 0) throw new Error('trend zeroPrice 异常');
    const stf = fx.expect.stFilter;
    if (stf._priceSeries.length !== 1 || stf._priceSeries[0].price !== 1.2e-6 || stf._relPriceTrend.length !== 3 || stf._relPriceBnb !== 1e-6 || stf.currentPriceBnb !== 1.2e-6) throw new Error('trend stFilter 异常');
    assertHasT4cKeys(fx, 'snap6', false);
    if (Object.keys(getSnap(fx, 'snap6')).filter((k) => k.startsWith('trend') || k.startsWith('holderTrend')).length < 12) throw new Error('trend snap6 键不足');
}

function checkPullback(fx) {
    const sA2 = fx.expect.stA2;
    if (sA2._trendRunMaxPrice !== 1.2e-6 || sA2._trendPullbackN !== 0 || sA2._trendMaxPullbackPct !== 0) throw new Error('pullback A2 异常');
    const sA3 = fx.expect.stA3;
    if (sA3._trendRunMaxPrice !== 1.2e-6 || sA3._trendPullbackN !== 0 || sA3._trendMaxPullbackPct !== 0) throw new Error('pullback A3 4.7% 浅回调不应计');
    const sA4 = fx.expect.stA4;
    if (sA4._trendRunMaxPrice !== 1.08e-6 || sA4._trendPullbackN !== 1 || sA4._trendMaxPullbackPct !== 10) throw new Error('pullback A4 异常');
    const sB1 = fx.expect.stB1;
    if (sB1._trendPullbackN !== 0 || sB1._trendMaxPullbackPct !== 0) throw new Error('pullback B1 4.99% 不应计');
    const sB2 = fx.expect.stB2;
    if (sB2._trendPullbackN !== 1 || sB2._trendMaxPullbackPct !== 5) throw new Error('pullback B2 5% 恰界应计');
    const sB3 = fx.expect.stB3;
    if (sB3._trendPullbackN !== 1 || sB3._trendMaxPullbackPct !== 13.63) throw new Error(`pullback B3 Math.round 实测 13.63 得 ${sB3._trendMaxPullbackPct}`);
    const sC1 = fx.expect.stC1;
    if (sC1._trendPullbackN !== 4 || sC1._trendMaxPullbackPct !== 13.64) throw new Error('pullback C1 异常');
    const fC1 = getSnap(fx, 'snapC1');
    if (fC1.launchPullbackN !== 4 || fC1.launchMaxPullbackPct !== 13.64 || fC1.swingDirSwitchN !== 4 || fC1.riseLegSec !== 4 || fC1.surgeStartSec !== null) throw new Error('pullback snapC1 异常');
    const fC3 = getSnap(fx, 'snapC3');
    if (fC3.swingDirSwitchN !== 0) throw new Error('pullback snapC3 switchN 应 0');
    const sDry = fx.expect.stDry;
    if (sDry._trendRunMaxPrice !== 100e-8 || sDry._trendPullbackN !== 0 || sDry._trendMaxPullbackPct !== 0) throw new Error(`pullback dry 非 reliable 不应更新: ${JSON.stringify(sDry)}`);
    const e1 = getSnap(fx, 'snapEarly1');
    if (e1.launchPullbackN !== 2 || e1.launchMaxPullbackPct !== 7.5) throw new Error('pullback early1 异常');
    const e2 = getSnap(fx, 'snapEarlyDown');
    if (e2.launchPullbackN !== 3 || e2.launchMaxPullbackPct !== 9.25) throw new Error('pullback earlyDown 异常');
}

function checkHoldertrend(fx) {
    assertEq(fx.expect.stA1._holderSeries, [{ block: 100, count: 2 }], 'ht stA1');
    if (fx.expect.stA1._holderDistinctBlocks !== 1 || fx.expect.stA1._holderExSniperStartBlock !== null) throw new Error('ht stA1 计数异常');
    const sA2 = fx.expect.stA2;
    if (sA2._holderSeries.length !== 8 || sA2._holderSeries[0].block !== 101 || sA2._holderSeries[7].block !== 108 || sA2._holderSeries[7].count !== 10) throw new Error('ht stA2 series 异常');
    if (sA2._holderDistinctBlocks !== 9 || sA2._holderExSniperStartBlock !== 104) throw new Error('ht stA2 distinct/startBlock 异常');
    if (fx.expect.stA1._holderSeries.some((p) => Object.keys(p).sort().join(',') !== 'block,count')) throw new Error('ht 点形状异常');
    if (fx.expect.stNullBlk._holderSeries.length !== 1 || fx.expect.stZeroPrice._priceSeries.length !== 0 || fx.expect.stZeroPrice._holderSeries.length !== 1) throw new Error('ht nullBlk/zeroPrice 异常');
    if (fx.expect.stPrice10s._priceSeries.length !== 2 || fx.expect.stPrice10s._priceSeries[0].price !== 2e-5 || fx.expect.stPrice10s._priceSeries[1].price !== 3e-5) throw new Error('ht price10s 异常');
    const b1 = getSnap(fx, 'snapB1');
    if (b1.holderTrendDataPoints !== 1 || b1.holderTrendDataPointsExSniper !== 0 || 'holderTrendSlope' in b1 || 'holderTrendGrowthRatio' in b1) throw new Error('ht B1 异常');
    const b2 = getSnap(fx, 'snapB2');
    if (b2.holderTrendGrowthRatio !== 200 || !('holderTrendRiseRatio' in b2) || 'holderTrendSlope' in b2) throw new Error('ht B2 异常');
    const b3 = getSnap(fx, 'snapB3');
    if (b3.holderTrendDataPoints !== 4 || b3.holderTrendGrowthRatio !== 300 || b3.holderTrendRiseRatio !== 1 || b3.holderTrendCV !== 0.447213595499958 || b3.holderTrendSlope !== 0.4 || b3.holderTrendStrengthScore !== 80 || b3.holderTrendHolderCountUp !== 1 || b3.holderTrendMedianUp !== 1 || b3.holderTrendRecent4RiseCount !== null || b3.holderTrendDataPointsExSniper !== 0 || 'holderTrendSlopeExSniper' in b3) throw new Error('ht B3 异常');
    const b4 = getSnap(fx, 'snapB4');
    if (!(b4.holderTrendSlope < 0) || b4.holderTrendHolderCountUp !== 0 || b4.holderTrendConsecutiveDecreases !== 3 || b4.holderTrendRecent4RiseCount !== 1) throw new Error('ht B4 异常');
    const e1 = getSnap(fx, 'snapE1');
    if (e1.holderTrendDataPointsExSniper !== 0 || 'holderTrendSlopeExSniper' in e1 || e1.holderTrendSlope <= 0) throw new Error('ht E1 异常');
    if (fx.expect.stE2._holderExSniperStartBlock !== null || fx.expect.stE2b._holderExSniperStartBlock !== 600) throw new Error('ht E2 异常');
    const e3 = getSnap(fx, 'snapE3');
    if (e3.holderTrendDataPointsExSniper !== 4 || Math.abs(e3.holderTrendSlopeExSniper - 1 / 6.5) > 1e-12 || e3.holderTrendDataPoints !== 8) throw new Error('ht E3 异常');
    if (e3.holderTrendSlope === e3.holderTrendSlopeExSniper) throw new Error('ht E3 旧键应与 ExSniper 不同');
    const e4 = getSnap(fx, 'snapE4');
    if (e4.holderTrendDataPointsExSniper !== 4 || e4.holderTrendSlopeExSniper !== 0 || e4.holderTrendSlope <= 0) throw new Error('ht E4 异常');
    const e5 = getSnap(fx, 'snapE5');
    if (e5.holderTrendDataPointsExSniper !== 8 || e5.holderTrendSlopeExSniper !== e5.holderTrendSlope) throw new Error('ht E5 异常');
    const ed = getSnap(fx, 'snapE6Direct'), ef = getSnap(fx, 'snapE6Defer');
    for (const k of H.T4C_KEYS.filter((x) => x.startsWith('holderTrend'))) {
        if (JSON.stringify(ed[k]) !== JSON.stringify(ef[k])) throw new Error(`ht E6 defer 差 ${k}`);
    }
    if (JSON.stringify(fx.expect.stE6Direct._holderSeries) !== JSON.stringify(fx.expect.stE6Defer._holderSeries) || fx.expect.stE6Defer._holderExSniperStartBlock !== 404) throw new Error('ht E6 状态不一致');
    if (getSnap(fx, 'snapRecent4Flat2').holderTrendRecent4RiseCount !== 2 || getSnap(fx, 'snapRecent4One').holderTrendRecent4RiseCount !== 1) throw new Error('ht recent4 异常');
    if (getSnap(fx, 'snapRecent4DeferD').holderTrendRecent4RiseCount !== 4 || getSnap(fx, 'snapRecent4DeferF').holderTrendRecent4RiseCount !== 4) throw new Error('ht recent4 defer 异常');
    if (JSON.stringify(getSnap(fx, 'snapRecent4DeferD')) !== JSON.stringify(getSnap(fx, 'snapRecent4DeferF'))) throw new Error('ht recent4 direct vs defer 不一致');
    // Q1 裁剪 quirk
    if (fx.expect.stTrimSame._holderEvents.length !== 0 || fx.expect.stTrim5._holderEvents.length !== 0) throw new Error('ht Q1 >64 且 ≤10 块应清空');
    if (fx.expect.stTrim11BeforeBuild._holderEvents.length !== 60 || fx.expect.stTrim11._holderEvents.length !== 60) throw new Error('ht Q1 11 块应保留 60');
    if (fx.expect.stTrim11._holderExSniperStartBlock !== 105 || fx.expect.stTrim11._holderSeries.length !== 8) throw new Error('ht Q1 rebuild 异常');
}

function checkHolderhist(fx) {
    if (fx.expect.a1_4pts.holderRecent4BlockNetChange !== null || fx.expect.a1_5pts.holderRecent4BlockNetChange !== 5 || fx.expect.a1_9pts.holderRecent4BlockNetChange !== 4 || fx.expect.a1_flat.holderRecent4BlockNetChange !== 0 || fx.expect.a1_down.holderRecent4BlockNetChange !== -4) throw new Error('hh A1 异常');
    if (fx.expect.a2_empty.holderFastDrawdownHit !== null || fx.expect.a2_one.holderFastDrawdownHit !== null) throw new Error('hh A2 异常');
    const b1 = fx.expect.b1;
    if (b1.holderFastDrawdownHit !== 1 || b1.holderFastDrawdownAbs !== 3 || b1.holderFastDrawdownDropBlocks !== 2 || b1.holderFastDrawdownRecoveryBlocks !== 4 || b1.holderFastDrawdownRecoveryMs !== 2000 || b1.holderFastDrawdownReboundJump !== 7) throw new Error('hh B1 异常');
    const b2 = fx.expect.b2;
    if (b2.holderFastDrawdownHit !== 1 || b2.holderFastDrawdownAbs !== 3 || b2.holderFastDrawdownDropBlocks !== 3 || b2.holderFastDrawdownRecoveryBlocks !== 2 || b2.holderFastDrawdownRecoveryMs !== 1000 || b2.holderFastDrawdownReboundJump !== 10) throw new Error('hh B2 异常');
    const b3 = fx.expect.b3;
    if (b3.holderFastDrawdownHit !== 0 || b3.holderFastDrawdownAbs !== 3 || b3.holderFastDrawdownReboundJump !== 3) throw new Error('hh B3 异常');
    if (fx.expect.b4_slow1.holderFastDrawdownAbs !== null || fx.expect.b4_slow2.holderFastDrawdownAbs !== null) throw new Error('hh B4 异常');
    const b5 = fx.expect.b5;
    if (b5.holderFastDrawdownHit !== 1 || b5.holderFastDrawdownAbs !== 5 || b5.holderFastDrawdownDropBlocks !== 1 || b5.holderFastDrawdownRecoveryBlocks !== 1 || b5.holderFastDrawdownReboundJump !== 6) throw new Error('hh B5 异常');
    for (const k of ['b6_abs2', 'b6_jump4', 'b6_jump3', 'b6_drop4', 'b6_rec5', 'b6_2001ms', 'b6_afterrec']) {
        if (fx.expect[k].holderFastDrawdownHit !== 0) throw new Error(`hh ${k} 应 hit0`);
    }
    for (const k of ['b6_jump5line', 'b6_line1', 'b6_line2']) {
        if (fx.expect[k].holderFastDrawdownHit !== 1) throw new Error(`hh ${k} 应 hit1`);
    }
    const b7 = fx.expect.b7;
    if (b7.holderFastDrawdownHit !== 1 || b7.holderFastDrawdownAbs !== 3 || b7.holderFastDrawdownReboundJump !== 5) throw new Error('hh B7 异常');
    const c1 = getSnap(fx, 'snapC1');
    if (c1.holderRecent4BlockNetChange !== 5 || c1.holderFastDrawdownHit !== 0) throw new Error('hh C1 异常');
    const c1d = fx.expect.stC1;
    if (c1d._holderHistorySnapshots.length !== 6 || c1d._holderHistorySnapshots[0].count !== 2 || c1d._holderHistorySnapshots[5].count !== 8) throw new Error('hh stC1 异常');
    for (const [k, stKey] of [['snapC2Rev', 'stC2Rev'], ['snapC2Inter', 'stC2Inter']]) {
        if (JSON.stringify(fx.expect[stKey]._holderHistorySnapshots) !== JSON.stringify(c1d._holderHistorySnapshots)) throw new Error(`hh ${stKey} 快照不一致`);
        for (const key of ['holderRecent4BlockNetChange', 'holderFastDrawdownHit', 'holderFastDrawdownAbs', 'holderFastDrawdownDropBlocks', 'holderFastDrawdownRecoveryBlocks', 'holderFastDrawdownRecoveryMs', 'holderFastDrawdownReboundJump']) {
            if (JSON.stringify(getSnap(fx, k)[key]) !== JSON.stringify(c1[key])) throw new Error(`hh ${k} 差 ${key}`);
        }
    }
    assertEq(fx.expect.stOops._holderHistorySnapshots, [{ block: 104, count: 2, ts: T0 + 4000 }, { block: 105, count: 1, ts: T0 + 5000 }], 'hh stOops 乱序 quirk');
    assertEq(fx.expect.stMinTs._holderHistorySnapshots, [{ block: 105, count: 2, ts: T0 + 4000 }], 'hh stMinTs');
    const before = fx.expect.stDefAggBefore;
    if (!before._holderHistoryDirty || !before._holderHistoryDeferred) throw new Error('hh defAgg before 异常');
    const mapArr = before._holderHistoryBlocksMap.$jsMap;
    if (mapArr.length !== 2) throw new Error('hh defAgg map 长度异常');
    const rec100 = mapArr.find((p) => p[0] === 100)[1];
    if (rec100.ts !== T0 + 4000) throw new Error('hh defAgg min ts 异常');
    const deltas100 = rec100.deltas.$jsMap;
    if (!deltas100.some((p) => p[0] === '0xA' && p[1] === 150) || !deltas100.some((p) => p[0] === '0xB' && p[1] === -20)) throw new Error('hh defAgg delta 异常');
    assertEq(fx.expect.stDefAggAfter._holderHistorySnapshots, [{ block: 100, count: 1, ts: T0 + 4000 }, { block: 101, count: 2, ts: T0 + 7000 }], 'hh defAgg rebuild');
}

function checkRsi(fx) {
    if (fx.expect.rsi_up15 !== 100 || fx.expect.rsi_down15 !== 0 || fx.expect.rsi_flat15 !== 100 || fx.expect.rsi_len14 !== null || fx.expect.rsi_mixed !== 86.66666666666667 || fx.expect.rsi_up10 !== 100 || fx.expect.rsi_len9 !== null || fx.expect.rsi_empty !== null || fx.expect.rsi_one !== null) throw new Error('rsi 直调异常');
    const r80 = getSnap(fx, 'snapRsi80');
    if (typeof r80.rsi14Sec !== 'number' || r80.rsi9Bar5mRt !== null) throw new Error('rsi snapRsi80 异常');
    const st = fx.expect.stRsi80;
    if (st._secCloses.length !== 60 || st._bar5mCloses.length !== 0) throw new Error(`rsi stRsi80 长度异常 ${st._secCloses.length}/${st._bar5mCloses.length}`);
    // 用 FA._rsi 对录得的已闭合秒序列重算对拍
    const FA = require(H.FA_PATH);
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    if (fa._rsi(st._secCloses, 14) !== r80.rsi14Sec) throw new Error('rsi scenario 与 _rsi 重算不符');
    if (getSnap(fx, 'snapWarm').rsi14Sec !== null) throw new Error('rsi warmup 应 null');
    if (getSnap(fx, 'snapBarNull').rsi9Bar5mRt !== null || getSnap(fx, 'snapBarVal').rsi9Bar5mRt !== 100) throw new Error('rsi 5m bar 边界异常');
    if (fx.expect.stBarNull._bar5mCloses.length !== 8 || fx.expect.stBarVal._bar5mCloses.length !== 9) throw new Error('rsi bar closes 长度异常');
    assertEq(fx.expect.stBarSame._bar5mCurrent, { bar: 5666667, close: 200 }, 'rsi stBarSame current');
    assertEq(fx.expect.stBarSame._bar5mCloses, [], 'rsi stBarSame closes');
    assertEq(fx.expect.stSec._secCurrent, { sec: 1700000012, close: 2 }, 'rsi stSec current');
    assertEq(fx.expect.stSec._secCloses, [1.5], 'rsi stSec closes');
    assertEq(fx.expect.stSec._bar5mCurrent, { bar: 5666666, close: 3 }, 'rsi stSec bar current quirk');
    if (fx.expect.stCap._secCloses.length !== 5 || fx.expect.stCap._bar5mCloses.length !== 3) throw new Error('rsi cap 环形上限异常');
    if (getSnap(fx, 'snapPatch14').rsi14Sec !== null || getSnap(fx, 'snapPatch14').rsi9Bar5mRt !== null) throw new Error('rsi patch14 应 null');
    if (getSnap(fx, 'snapPatch15').rsi14Sec !== 100 || getSnap(fx, 'snapPatch15').rsi9Bar5mRt !== 100) throw new Error('rsi patch15 异常');
}

function checkBlockchg(fx) {
    const a1 = getSnap(fx, 'snapA1');
    if (a1.tradedBlkCount !== 3 || a1.tradedBlkChg5Pct !== null || a1.minMaxBlockSpan !== 3 || a1.tradedBlkConcPct !== 25) throw new Error('bc A1 异常');
    if (fx.expect.stA1._tradedBlockPrices.length !== 3 || fx.expect.stA1._tradedBlockPrices[0].price !== 2e-6 || fx.expect.stA2._tradedBlockPrices.length !== 49 || fx.expect.stA2._tradedBlockCount !== 70) throw new Error('bc chain 异常');
    const b1 = getSnap(fx, 'snapB1');
    if (b1.tradedBlkChg5Pct !== 61.05 || b1.tradedBlkChg10Pct !== 159.37 || b1.tradedBlkChg20Pct !== 572.75 || b1.tradedBlkCount !== 22) throw new Error('bc B1 异常');
    if (getSnap(fx, 'snapB2_5').tradedBlkChg5Pct !== null || getSnap(fx, 'snapB2_6').tradedBlkChg5Pct !== 61.05 || getSnap(fx, 'snapB2_6').tradedBlkChg10Pct !== null || getSnap(fx, 'snapB2_21').tradedBlkChg20Pct !== 572.75) throw new Error('bc B2 异常');
    const b3e = getSnap(fx, 'snapB3Empty');
    if (b3e.tradedBlkCount !== 0 || b3e.tradedBlkChg5Pct !== null || b3e.minMaxBlockSpan !== null || b3e.tradedBlkConcPct !== null) throw new Error('bc B3Empty 异常');
    if (getSnap(fx, 'snapB3Zero').tradedBlkCount !== 1 || getSnap(fx, 'snapB4').tradedBlkCount !== 4 || getSnap(fx, 'snapB4').tradedBlkChg5Pct !== null) throw new Error('bc B3/B4 异常');
    const c1 = getSnap(fx, 'snapC1');
    if (c1.tradedBlkConcPct !== 25.62 || c1.tradedBlkChg5Pct !== 31.46 || c1.tradedBlkCount !== 9) throw new Error('bc C1 异常');
    if (getSnap(fx, 'snapC2').tradedBlkConcPct !== 100 || getSnap(fx, 'snapC3').tradedBlkConcPct !== null || getSnap(fx, 'snapC4').tradedBlkConcPct !== 100) throw new Error('bc C2-C4 异常');
    if (getSnap(fx, 'snapSpanNull').minMaxBlockSpan !== null || getSnap(fx, 'snapSpan5').minMaxBlockSpan !== 5 || getSnap(fx, 'snapSpan2').minMaxBlockSpan !== 2 || getSnap(fx, 'snapSpan3').minMaxBlockSpan !== 3) throw new Error('bc minMaxBlockSpan 异常');
    if (!(fx.expect.pruned >= 1) || fx.expect.stAfterPrune !== null) throw new Error('bc prune 异常');
    if (getSnap(fx, 'snapSurviveA1').tradedBlkCount !== 4 || getSnap(fx, 'snapSurviveA3').tradedBlkCount !== 4 || getSnap(fx, 'snapSurviveA4').tradedBlkCount !== 9 || getSnap(fx, 'snapSurviveA4').tradedBlkChg5Pct !== 361.54) throw new Error('bc prune survival 异常');
    const i1 = getSnap(fx, 'snapIso_di1'), i2 = getSnap(fx, 'snapIso_di2');
    for (const k of ['tradedBlkCount', 'tradedBlkChg5Pct', 'tradedBlkChg10Pct', 'tradedBlkChg20Pct']) {
        if (JSON.stringify(i1[k]) !== JSON.stringify(i2[k])) throw new Error(`bc 双实例差 ${k}`);
    }
}

function checkLegGap(fx) {
    const a1 = getSnap(fx, 'snapA1');
    if (a1.legMaxGapSec !== 96 || a1.legGapRatioPct !== 95.05 || a1.legPreGapBuyBnb !== 1.2 || a1.legPostGapBuyBnb !== 0.2 || a1.legPrePostBuyRatioPct !== 600) throw new Error('lg A1 异常');
    const a2 = getSnap(fx, 'snapA2');
    if (a2.legMaxGapSec !== 1 || a2.legGapRatioPct !== 50 || a2.legPreGapBuyBnb !== 0.3 || a2.legPostGapBuyBnb !== 0.6 || a2.legPrePostBuyRatioPct !== 50) throw new Error('lg A2 异常');
    const a3 = getSnap(fx, 'snapA3');
    if (a3.legMaxGapSec !== null || a3.legGapRatioPct !== null || a3.legPreGapBuyBnb !== 0 || a3.legPostGapBuyBnb !== 0 || a3.legPrePostBuyRatioPct !== null) throw new Error('lg A3 异常');
    const a4 = getSnap(fx, 'snapA4');
    if (a4.legMaxGapSec !== 0 || a4.legGapRatioPct !== 0 || a4.legPreGapBuyBnb !== 0 || a4.legPostGapBuyBnb !== 0 || a4.legPrePostBuyRatioPct !== null) throw new Error('lg A4 异常');
    const bd = getSnap(fx, 'snapBoundary');
    if (bd.legMaxGapSec !== 1 || bd.legGapRatioPct !== 50.05 || bd.legPreGapBuyBnb !== 0.2 || bd.legPostGapBuyBnb !== 0.5 || bd.legPrePostBuyRatioPct !== 40) throw new Error(`lg boundary 异常: ${JSON.stringify(bd)}`);
    const ob = getSnap(fx, 'snapOneBlock'), ld = getSnap(fx, 'snapLegDur0');
    if (ob.legMaxGapSec !== null || ob.legPreGapBuyBnb !== 0 || ld.legMaxGapSec !== null || ld.legPrePostBuyRatioPct !== null) throw new Error('lg oneBlock/legDur0 异常');
    const hg = fx.expect.helperNeedGap, hn = fx.expect.helperNeedNone;
    if (hg.legMaxGapSec !== 96 || hg.riseConcentrationPct !== null || hn.legMaxGapSec !== null || hn.riseLegSec !== 101 || hn.riseLegAmplPct !== 31.58) throw new Error('lg neededKeys 门控异常');
}

function checkFlex(fx) {
    const a1 = getSnap(fx, 'snapA1');
    if (a1.fallLegSecFlex !== 14 || a1.fallLegDepthPctFlex !== 50.5 || a1.fallLegSecFlexAfterEntry !== 14 || a1.fallLegDepthPctFlexAfterEntry !== 50.5) throw new Error('flex A1 异常');
    if (!(a1.fallLegSecAfterEntry <= 3 && a1.fallLegDepthPctAfterEntry < 12)) throw new Error('flex A1 原腿应被夹子重置');
    const bp = getSnap(fx, 'snapB1Pre');
    if (bp.fallLegSecFlex !== 12 || bp.fallLegDepthPctFlex !== 51 || bp.fallLegSecFlexAfterEntry !== 12 || bp.fallLegDepthPctFlexAfterEntry !== 51) throw new Error('flex B1Pre 异常');
    const bpost = getSnap(fx, 'snapB1Post');
    if (bpost.fallLegSecFlex !== 0 || bpost.fallLegDepthPctFlex !== null || bpost.fallLegSecFlexAfterEntry !== 0 || bpost.fallLegDepthPctFlexAfterEntry !== null) throw new Error('flex B1Post 异常');
    const b2 = getSnap(fx, 'snapB2');
    if (b2.fallLegSecFlex !== 10 || b2.fallLegDepthPctFlex !== 45 || b2.fallLegSecFlexAfterEntry !== 10 || b2.fallLegDepthPctFlexAfterEntry !== 45) throw new Error('flex B2 异常');
    const cp = getSnap(fx, 'snapC1Pre'), cq = getSnap(fx, 'snapC1Post');
    if (cp.fallLegSecFlex !== 4 || cp.fallLegDepthPctFlex !== 20 || cp.fallLegSecFlexAfterEntry !== null || cp.fallLegDepthPctFlexAfterEntry !== null) throw new Error('flex C1Pre 异常');
    if (cq.fallLegSecFlex !== 9 || cq.fallLegDepthPctFlex !== 30 || cq.fallLegSecFlexAfterEntry !== 5 || cq.fallLegDepthPctFlexAfterEntry !== 10) throw new Error('flex C1Post 异常');
    for (const name of ['zero', 'neg', 'nan', 'inf', 'null']) {
        const v = fx.expect[`helperBad_${name}`];
        if (v.fallLegSecFlex !== 0 || v.fallLegDepthPctFlex !== null) throw new Error(`flex 非法参数回落8 ${name} 异常`);
    }
    const v12 = fx.expect.helperBad_valid12;
    if (v12.fallLegSecFlex !== 10 || v12.fallLegDepthPctFlex !== 45) throw new Error('flex valid12 异常');
    if (fx.expect.helperSameBlockMerge.fallLegSecFlex !== 3 || fx.expect.helperSameBlockMerge.fallLegDepthPctFlex !== 20) throw new Error('flex 同块归并异常');
    if (fx.expect.helperNullBlk.fallLegSecFlex !== 6 || fx.expect.helperNullBlk.fallLegDepthPctFlex !== 20) throw new Error('flex nullBlk 异常');
    const st = fx.expect.stA1;
    if (!st._positions.$jsMap.some((p) => p[0] === 'default' && p[1].buyTime === T0 + 1000 && p[1].buyPriceBnb === 1.6e-8)) throw new Error('flex stA1 positions 编码异常');
}

function checkSwings(fx) {
    const a1 = getSnap(fx, 'snapA1');
    for (const k of ['riseLegSec', 'surgeStartSec', 'riseLegAmplPct', 'riseConcentrationPct', 'swingDirSwitchN', 'fallLegSec', 'fallLegDepthPct', 'fallLegMaxDrop3sPct']) {
        if (a1[k] !== null) throw new Error(`sw A1 ${k} 应 null`);
    }
    if (a1.launchPullbackN !== 0 || a1.launchMaxPullbackPct !== 0) throw new Error('sw A1 pull 应 0');
    const a2 = getSnap(fx, 'snapA2');
    if (a2.riseLegSec !== 15 || a2.riseLegAmplPct !== 20 || a2.surgeStartSec !== 15 || a2.launchPullbackN !== 0 || a2.launchMaxPullbackPct !== 0 || a2.riseLegStartVsFirstPct !== 0 || a2.swingDirSwitchN !== 0) throw new Error('sw A2 异常');
    if (getSnap(fx, 'snapA2b').riseLegSec !== 19 || getSnap(fx, 'snapA2b').surgeStartSec !== 19) throw new Error('sw A2b 异常');
    if (getSnap(fx, 'snapA3').riseLegSec !== 20 || getSnap(fx, 'snapA3').launchPullbackN !== 0) throw new Error('sw A3 异常');
    const a4 = getSnap(fx, 'snapA4');
    if (a4.riseLegSec !== 0 || a4.riseLegAmplPct !== null || a4.launchPullbackN !== 1 || a4.launchMaxPullbackPct !== 10 || a4.fallLegSec !== 5 || a4.fallLegDepthPct !== 10) throw new Error('sw A4 异常');
    const a5 = getSnap(fx, 'snapA5');
    if (a5.riseLegSec !== null || a5.fallLegSec !== 10 || a5.fallLegDepthPct !== 2) throw new Error('sw A5 异常');
    if (getSnap(fx, 'snapA6').surgeStartSec !== 19 || getSnap(fx, 'snapA6b').surgeStartSec !== 38) throw new Error('sw A6 surge 异常');
    if (getSnap(fx, 'snapB1').riseConcentrationPct !== 100 || getSnap(fx, 'snapB2').riseConcentrationPct !== 47.62 || getSnap(fx, 'snapB3').riseConcentrationPct !== null || getSnap(fx, 'snapB4').riseConcentrationPct !== 100) throw new Error('sw B 浓度异常');
    if (getSnap(fx, 'snapThrOver5').fallLegSec !== 2 || getSnap(fx, 'snapThrOver5').fallLegDepthPct !== 5 || getSnap(fx, 'snapThrUnder5').riseLegSec !== 3 || getSnap(fx, 'snapThrUnder5').fallLegSec !== null) throw new Error('sw zigzag 阈值边界异常');
    const c1 = getSnap(fx, 'snapC1');
    if (c1.launchPullbackN !== 4 || c1.launchMaxPullbackPct !== 13.64 || c1.swingDirSwitchN !== 4 || c1.riseLegSec !== 4 || c1.riseLegAmplPct !== 6.82 || c1.riseLegStartVsFirstPct !== -12) throw new Error('sw C1 异常');
    if (getSnap(fx, 'snapC3').swingDirSwitchN !== 0) throw new Error('sw C3 switchN 应 0');
    const d1 = getSnap(fx, 'snapD1');
    if (d1.fallLegSec !== 4 || d1.fallLegDepthPct !== 10 || d1.riseLegSec !== 0) throw new Error('sw D1 异常');
    if (getSnap(fx, 'snapD2').fallLegSec !== 0 || getSnap(fx, 'snapD2').fallLegDepthPct !== null || !(getSnap(fx, 'snapD2').riseLegSec > 0)) throw new Error('sw D2 异常');
    if (getSnap(fx, 'snapD3').fallLegSec !== 3 || getSnap(fx, 'snapD3').fallLegDepthPct !== 10) throw new Error('sw D3 异常');
    if (getSnap(fx, 'snapD4').fallLegSec !== null || getSnap(fx, 'snapD4').fallLegDepthPct !== null) throw new Error('sw D4 异常');
    if (getSnap(fx, 'snapD5').fallLegSec !== 0 || getSnap(fx, 'snapD5').fallLegDepthPct !== null || getSnap(fx, 'snapD5b').fallLegSec !== 0) throw new Error('sw D5 异常');
    const e1 = getSnap(fx, 'snapE1'), e2 = getSnap(fx, 'snapE2');
    if (e1.fallLegSec !== 4 || e1.fallLegDepthPct !== 27.5 || e1.fallLegMaxDrop3sPct !== 27.5) throw new Error('sw E1 异常');
    if (e2.fallLegSec !== 14 || e2.fallLegDepthPct !== 33.33 || e2.fallLegMaxDrop3sPct !== 27.5) throw new Error('sw E2 异常');
    if (getSnap(fx, 'snapE3').fallLegMaxDrop3sPct !== 5.08 || getSnap(fx, 'snapE4').fallLegMaxDrop3sPct !== 0 || getSnap(fx, 'snapE5a').fallLegMaxDrop3sPct !== 8.33 || getSnap(fx, 'snapE5b').fallLegMaxDrop3sPct !== 25) throw new Error('sw E3-E5 异常');
    if (getSnap(fx, 'snapE7').fallLegMaxDrop3sPct !== 30 || getSnap(fx, 'snapE7b').fallLegMaxDrop3sPct !== 27.66 || getSnap(fx, 'snapE7b').fallLegDepthPct !== 27.97) throw new Error('sw E7 异常');
    // E7c 朴素 O(n²) 参考对拍
    const { detectSwings } = require(path.join(ROOT, 'src', 'market-analysis', 'buy-point-snapshot.js'));
    let curArr = null;
    const opsDecoded = decode(fx.ops);
    for (const op of opsDecoded) {
        if (op.op === 'patchTokenState' && op.fields && op.fields._relPriceTrend) curArr = op.fields._relPriceTrend;
        if (op.op === 'callTrendCognitionFactors' && op.expectId && op.expectId.startsWith('snapE7c_')) {
            const exp = fx.expect[op.expectId];
            const rel = curArr.map((c) => ({ dt: c.ts, priceBnb: c.price }));
            const sw = detectSwings(rel, 5);
            let startTs = null;
            if (sw.lastDir === -1) startTs = sw.points[sw.points.length - 1].dt;
            else if (sw.lastDir === 0 && !(rel[rel.length - 1].priceBnb > rel[0].priceBnb)) {
                let mx = rel[0]; for (const q of rel) if (q.priceBnb > mx.priceBnb) mx = q;
                startTs = mx.dt;
            }
            if (startTs === null) {
                if (exp.fallLegMaxDrop3sPct !== null && sw.lastDir !== 0) throw new Error(`sw E7c ${op.expectId} 应 null`);
                continue;
            }
            const legPts = rel.filter((q) => q.dt >= startTs);
            let naive = 0;
            for (let i = 0; i < legPts.length; i++) for (let j = i + 1; j < legPts.length && legPts[j].dt - legPts[i].dt <= 3000; j++) {
                const d = (1 - legPts[j].priceBnb / legPts[i].priceBnb) * 100; if (d > naive) naive = d;
            }
            if (typeof exp.fallLegMaxDrop3sPct !== 'number' || Math.abs(exp.fallLegMaxDrop3sPct - naive) > 0.011) throw new Error(`sw E7c ${op.expectId} 朴素对拍失败 got=${exp.fallLegMaxDrop3sPct} naive=${naive}`);
        }
    }
    // N AfterEntry
    const n0 = getSnap(fx, 'snapN0'), n1 = getSnap(fx, 'snapN1'), n2 = getSnap(fx, 'snapN2'), n3 = getSnap(fx, 'snapN3');
    if (n0.fallLegSec !== 7 || n0.fallLegDepthPct !== 10 || n0.fallLegSecAfterEntry !== null || n0.fallLegDepthPctAfterEntry !== null) throw new Error('sw N0 异常');
    if (n1.fallLegSec !== 9 || n1.fallLegSecAfterEntry !== 2 || n1.fallLegDepthPctAfterEntry !== 0) throw new Error('sw N1 异常');
    if (n2.fallLegSec !== 14 || n2.fallLegDepthPct !== 16.67 || n2.fallLegSecAfterEntry !== 7 || n2.fallLegDepthPctAfterEntry !== 6.67) throw new Error('sw N2 异常');
    if (n3.fallLegSec !== 0 || n3.fallLegDepthPct !== null || n3.fallLegSecAfterEntry !== 0 || n3.fallLegDepthPctAfterEntry !== null) throw new Error('sw N3 异常');
    const n4 = getSnap(fx, 'snapN4'), n5 = getSnap(fx, 'snapN5'), n6 = getSnap(fx, 'snapN6'), n7 = getSnap(fx, 'snapN7');
    if (n4.fallLegSec !== 5 || n4.fallLegDepthPct !== 7.69 || n4.fallLegSecAfterEntry !== 5 || n4.fallLegDepthPctAfterEntry !== 7.69) throw new Error('sw N4 异常');
    if (n5.fallLegSecAfterEntry !== 7 || n5.fallLegDepthPctAfterEntry !== null) throw new Error('sw N5 异常');
    if (n6.fallLegSecAfterEntry !== 5 || n6.fallLegDepthPctAfterEntry !== 6.67) throw new Error('sw N6 异常');
    if (n7.fallLegSecAfterEntry !== 5 || n7.fallLegDepthPctAfterEntry !== 10) throw new Error('sw N7 异常');
    // O tail jump
    if (getSnap(fx, 'snapO0Single').riseLegTailJumpSharePct !== null || getSnap(fx, 'snapO0Down').riseLegTailJumpSharePct !== null) throw new Error('sw O0 异常');
    if (getSnap(fx, 'snapO1').riseLegTailJumpSharePct !== 0 || getSnap(fx, 'snapO2').riseLegTailJumpSharePct !== 58.33 || getSnap(fx, 'snapO6').riseLegTailJumpSharePct !== 58.33 || getSnap(fx, 'snapO3').riseLegTailJumpSharePct !== 0 || getSnap(fx, 'snapO4').riseLegTailJumpSharePct !== 100 || getSnap(fx, 'snapO5').riseLegTailJumpSharePct !== 33.33) throw new Error('sw O 异常');
    // P concentration end
    for (const id of ['snapP0Single', 'snapP0Down', 'snapP0Low', 'snapP0SameTs']) {
        if (getSnap(fx, id).riseConcentrationEndPct !== null) throw new Error(`sw ${id} endPct 应 null`);
    }
    const p1 = getSnap(fx, 'snapP1_103');
    if (p1.riseLegSec !== 42.2 || p1.riseLegAmplPct !== 50.3 || p1.surgeStartSec !== 9.2 || p1.riseConcentrationPct !== 77.83 || p1.riseConcentrationEndPct !== 100) throw new Error('sw P1_103 异常');
    const p1b = getSnap(fx, 'snapP1_102');
    if (p1b.riseLegAmplPct !== 40.15 || p1b.riseConcentrationPct !== 97.51 || p1b.riseConcentrationEndPct !== 100) throw new Error('sw P1_102 异常');
    if (getSnap(fx, 'snapP2_d1').riseConcentrationEndPct !== 100 || getSnap(fx, 'snapP2_d2').riseConcentrationEndPct !== 100 || getSnap(fx, 'snapP2_d11').riseConcentrationEndPct !== 100) throw new Error('sw P2 endPct 应恒 100');
    if (getSnap(fx, 'snapP2_d1').riseConcentrationPct === getSnap(fx, 'snapP2_d2').riseConcentrationPct) throw new Error('sw P2 起点切相位应摆动');
    const p3 = getSnap(fx, 'snapP3');
    if (p3.riseConcentrationPct !== p3.riseConcentrationEndPct || p3.riseConcentrationPct !== 100) throw new Error('sw P3 对称异常');
    const p4 = getSnap(fx, 'snapP4');
    if (p4.riseConcentrationPct !== p4.riseConcentrationEndPct) throw new Error('sw P4 异常');
    const hns = fx.expect.helperNeedSwitch, hnc = fx.expect.helperNeedConc, hnn = fx.expect.helperNeedNone, hall = fx.expect.helperAll;
    if (hns.swingDirSwitchN !== 4 || hns.riseConcentrationPct !== null || hns.riseConcentrationEndPct !== null) throw new Error('sw helperNeedSwitch 异常');
    if (hnc.riseConcentrationPct !== 100 || hnc.riseConcentrationEndPct !== null || hnc.swingDirSwitchN !== null) throw new Error('sw helperNeedConc 异常');
    if (hnn.swingDirSwitchN !== null || hnn.riseConcentrationPct !== null || hnn.riseLegSec !== 4 || hnn.launchPullbackN !== 4) throw new Error('sw helperNeedNone 异常');
    for (const k of Object.keys(hall)) {
        if (JSON.stringify(hall[k]) !== JSON.stringify(c1[k])) throw new Error(`sw helperAll 与 build 差 ${k}`);
    }
}

function checkFlexNonnumber(fx) {
    const names = ['str12', 'true', 'arr1', 'obj', 'false', 'arrStr12'];
    const expect = {
        noRebound: { fallLegSecFlex: 12, fallLegDepthPctFlex: 51 },
        rebound10: { fallLegSecFlex: 0, fallLegDepthPctFlex: null },
        rebound5: { fallLegSecFlex: 10, fallLegDepthPctFlex: 47.5 },
    };
    for (const name of names) {
        for (const seqKey of ['noRebound', 'rebound10', 'rebound5']) {
            const h = fx.expect[`helper_${name}_${seqKey}`];
            const s = getSnap(fx, `snap_${name}_${seqKey}`);
            const e = expect[seqKey];
            if (h.fallLegSecFlex !== e.fallLegSecFlex || h.fallLegDepthPctFlex !== e.fallLegDepthPctFlex) {
                throw new Error(`flex-nonnumber ${name}/${seqKey} helper 回落8 异常: ${JSON.stringify(h)}`);
            }
            for (const k of ['fallLegSecFlex', 'fallLegDepthPctFlex', 'fallLegSecFlexAfterEntry', 'fallLegDepthPctFlexAfterEntry']) {
                if (JSON.stringify(s[k]) !== JSON.stringify(h[k])) throw new Error(`flex-nonnumber ${name}/${seqKey} build 与 helper 差 ${k}`);
            }
            if (h.fallLegSecFlexAfterEntry !== null || h.fallLegDepthPctFlexAfterEntry !== null) throw new Error(`flex-nonnumber ${name}/${seqKey} AfterEntry 应 null`);
        }
    }
    // 各 newFa ops 的 config 确认非 number 类型仍在（未被编码/解码改型）
    const decodedOps = decode(fx.ops);
    const valByName = {
        str12: '12', true: true, arr1: [1], obj: {}, false: false, arrStr12: ['12'],
    };
    for (const name of names) {
        const op = decodedOps.find((o) => o.op === 'newFa' && o.instance === `flexNN_${name}`);
        if (!op) throw new Error(`flex-nonnumber 缺 newFa 实例 flexNN_${name}`);
        const v = op.config.fourmemeWs.factorParams.flexFallSwingPct;
        if (JSON.stringify(v) !== JSON.stringify(valByName[name])) {
            throw new Error(`flex-nonnumber config 类型/值异常 ${name}: ${JSON.stringify(v)}`);
        }
    }
}

function checkDeferOrder(fx) {
    const arms = ['snapDirect', 'snapSame', 'snapShuf', 'snapInter'];
    const present = arms.every((k) => T4C_KEYS.every((x) => x in getSnap(fx, k)));
    if (!present) throw new Error('defer-order 四臂应 80 键全在');
    const d = getSnap(fx, 'snapDirect');
    for (const k of ['snapSame', 'snapInter']) {
        const s = getSnap(fx, k);
        for (const key of T4C_KEYS) {
            if (JSON.stringify(d[key]) !== JSON.stringify(s[key])) throw new Error(`defer-order ${k} T4c 键差 ${key}`);
        }
    }
    const sh = getSnap(fx, 'snapShuf');
    for (const key of T4C_KEYS) {
        if (JSON.stringify(d[key]) !== JSON.stringify(sh[key])) throw new Error(`defer-order shuf T4c 键差 ${key}`);
    }
    if (JSON.stringify(fx.expect.stDirect._holderSeries) !== JSON.stringify(fx.expect.stShuf._holderSeries)) throw new Error('defer-order holderSeries 不一致');
    if (JSON.stringify(fx.expect.stDirect._holderHistorySnapshots) !== JSON.stringify(fx.expect.stShuf._holderHistorySnapshots)) throw new Error('defer-order holderHistory snapshots 不一致');
    if (fx.events.length !== 2) throw new Error('defer-order events 应 2');
    const e0 = fx.events[0], e1 = fx.events[1];
    if (e0.factors.holderTrendDataPoints >= e1.factors.holderTrendDataPoints) throw new Error('defer-order 价格段 holderTrend 应滞后');
    if (e0.factors.holderRecent4BlockNetChange !== null || e1.factors.holderRecent4BlockNetChange !== 3) throw new Error('defer-order holderHistory 滞后异常');
    if (e0.factors.trendDataPoints !== e1.factors.trendDataPoints) throw new Error('defer-order 价格段 trend 应已定值（两段一致）');
}

function checkLiveTrend(fx) {
    for (const id of ['snapMatureRise', 'snapMatureFall', 'snapMaturePos']) {
        assertHasT4cKeys(fx, id, true);
    }
    const r = getSnap(fx, 'snapMatureRise');
    if (r.trendDataPoints !== 8 || r.trendStrengthScore !== 80 || r.rsi14Sec !== 100 || r.rsi9Bar5mRt !== 100 || r.holderTrendDataPoints !== 8 || r.holderTrendRecent4RiseCount !== 4 || r.holderRecent4BlockNetChange !== 4 || r.tradedBlkCount !== 16) throw new Error(`live-trend rise 异常: ${JSON.stringify({ t: r.trendDataPoints, rsi: r.rsi14Sec, b5: r.rsi9Bar5mRt, h: r.holderTrendDataPoints, h4: r.holderTrendRecent4RiseCount, net: r.holderRecent4BlockNetChange, bc: r.tradedBlkCount })}`);
    if (fx.expect.stRise._secCloses.length !== 15 || fx.expect.stRise._bar5mCloses.length !== 15) throw new Error(`live-trend 闭环数异常 ${fx.expect.stRise._secCloses.length}/${fx.expect.stRise._bar5mCloses.length}`);
    const f = getSnap(fx, 'snapMatureFall');
    if (f.fallLegSec !== 300 || f.fallLegDepthPct !== 10 || f.fallLegMaxDrop3sPct !== 0) throw new Error('live-trend fall 异常');
    const p = getSnap(fx, 'snapMaturePos');
    if (p.fallLegSecAfterEntry !== 300 || p.fallLegDepthPctAfterEntry !== 10 || p.fallLegSecFlexAfterEntry !== 300) throw new Error('live-trend AfterEntry 异常');
}

function checkRandom(fx) {
    if (!fx.seed) throw new Error('random fixture 缺 seed');
    for (const k of ['directFinal', 'shufFinal']) assertHasT4cKeys(fx, k, true);
    for (const k of Object.keys(fx.expect)) {
        if (k.startsWith('direct_')) assertHasT4cKeys(fx, k, true);
    }
    const d = fx.expect.directFinal;
    if (d.trendDataPoints !== 8 || d.holderTrendDataPoints !== 8) throw new Error(`random ${fx.fixtureId} 成熟度不足`);
}

// ───────────────────────── main ─────────────────────────

function main() {
    if (T4C_KEY_HASH !== EXPECTED_T4C_KEY_HASH) throw new Error(`80 键 sha256 不符: ${T4C_KEY_HASH}`);
    if (T4C_PROJECTION_KEYS.length !== 200) throw new Error(`T4c 投影应 200 键，得 ${T4C_PROJECTION_KEYS.length}`);
    const args = process.argv.slice(2);
    let outDir = OUT_DIR;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('用法: node scripts/rust-parity/record-fa-t4c-fixtures.cjs [--out <dir>]');
            process.exit(0);
        }
    }
    fs.mkdirSync(outDir, { recursive: true });
    for (const f of fs.readdirSync(outDir)) if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f));

    const builders = [
        buildDefault001, buildAnchors001, buildMcap001, buildWindowFloor001,
        buildTrenddet001, buildTrend001, buildPullback001,
        buildHoldertrend001, buildHolderhist001, buildRsi001,
        buildBlockchg001, buildLegGap001, buildFlexFall001,
        buildSwings001, buildDeferOrder001, buildLiveTrend001,
        buildRandom001, buildRandom002, buildRandom003,
        buildFlexNonnumber001,
    ];
    const defs = [];
    for (const b of builders) defs.push(b());

    const ids = new Set();
    const summary = [];
    const fixtures = [];
    for (const def of defs) {
        if (!def.id || ids.has(def.id)) throw new Error(`fixture id 重复/缺失: ${def.id}`);
        ids.add(def.id);
        const fixture = finalizeFixture(def);
        const file = path.join(outDir, fixture.fixtureId + '.json');
        fs.writeFileSync(file, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
        const info = selfCheck(fixture, file);
        summary.push(info);
        fixtures.push(fixture);
    }
    const byId = (id) => {
        const f = fixtures.find((x) => x.fixtureId === id);
        if (!f) throw new Error(`缺 fixture ${id}`);
        return f;
    };
    for (const fx of fixtures) checkAllProjections(fx);
    checkDefault001(byId('fa-t4c-default-001'));
    checkAnchors(byId('fa-t4c-anchors-001'));
    checkMcap(byId('fa-t4c-mcap-001'));
    checkWindowFloor(byId('fa-t4c-windowfloor-001'));
    checkTrenddet(byId('fa-t4c-trenddet-001'));
    checkTrend(byId('fa-t4c-trend-001'));
    checkPullback(byId('fa-t4c-pullback-001'));
    checkHoldertrend(byId('fa-t4c-holdertrend-001'));
    checkHolderhist(byId('fa-t4c-holderhist-001'));
    checkRsi(byId('fa-t4c-rsi-001'));
    checkBlockchg(byId('fa-t4c-blockchg-001'));
    checkLegGap(byId('fa-t4c-leg-gap-001'));
    checkFlex(byId('fa-t4c-flex-fall-001'));
    checkSwings(byId('fa-t4c-swings-001'));
    checkDeferOrder(byId('fa-t4c-defer-order-001'));
    checkLiveTrend(byId('fa-t4c-live-trend-001'));
    for (const rid of ['fa-t4c-random-001', 'fa-t4c-random-002', 'fa-t4c-random-003']) checkRandom(byId(rid));
    checkFlexNonnumber(byId('fa-t4c-flex-nonnumber-001'));

    console.log(`M1-T4c fixtures 录制完成：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`80 键 sha256 = ${T4C_KEY_HASH}（与 spec 一致）`);
    let totalOps = 0, totalExpect = 0, totalEvents = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events;
        console.log(`  ${s.id}: ops=${s.ops} expectIds=${s.expectIds} events=${s.events}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events`);
}

if (require.main === module) main();

module.exports = {
    T0, FM, FL, cfg, sharedInit, tick, mulberry32, mkDef, baseT4cFields, seedTrendState,
};
