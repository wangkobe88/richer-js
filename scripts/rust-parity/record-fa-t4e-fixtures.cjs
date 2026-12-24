#!/usr/bin/env node
'use strict';
/**
 * M1-T4e FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：node scripts/rust-parity/record-fa-t4e-fixtures.cjs [--out <dir>] [--only <id,...>]
 * 输出：rust/fixtures/fa/t4e/<fixtureId>.json（spec M1-T4e §12；schema 沿用 T4a/T4b/T4c §9.1）
 *   - slice="M1-T4e"；完整投影 T4A(38) ∪ T4B(82) ∪ T4C(80，渐进缺席省略) ∪ T4E(81) = 281 键
 *   - 三投影模式：full（81 全在）/ neededKeys（presentKeys+absentKeys+values）/
 *     subset（requestedKeys+actualKeys+values，仅请求键）；neededKeys/subset 不套 81 全在断言
 *   - getFactorKeys 空实例期望 281 键（JS oracle 记录 490/sha）
 *   - 每 fixture 顶层 expectIds/eventsExpectCount/sourceSha256/baselineCommit；jsOnly op 记 jsOnlyExpectIds
 *
 * 跨切片隔离（T4e 独立验收，不依赖未实现的 T4d/T4f/T4g/T4h/T4i 写点/投影）：
 *   - `_evenBuyBuckets`（T4d 写点）：每次 build 前 patchTokenState 空 Map 或显式种子；
 *   - `_slowDevBuyRing`（T4d 写点）：每次 build 前 patchTokenState 空 [] 或显式种子；
 *   - `_firstBlockBuyerBnb`（T4f 写点）：每次 build 前 patchTokenState 空 Map 或显式种子；
 *   - `_bundleCountingSince`（T4f setBuyState 写点，tick 不写）：需要时在 ticks 前显式 patch；
 *   - `_positions`（T4f）：rt-wave 场景 patchTokenState 种 inert 哨兵 pos（highestPriceSinceBuyBnb=1e9 /
 *     mcap40TokenAgeSec=0 / highestHoldersSinceBuy=1e9 / peakProfitPct=1e9 使非 T4e pos 写点不触发），
 *     T4e `_roundTripNoteTick` 写 `_pwRtWaveGroups/_pwRtWaveMax` 两侧同源；
 *   - `emitFactors:true` 的 event 场景只用「中性 tick」（卖出带钱包 / 买入钱包 null），使 JS T4d/T4f
 *     写点（slowDevBuyRing/evenBuyBuckets/firstBlockBuyerBnb）不发生，事件因子与 T4e-only 实现可对拍；
 *   - T4a/T4b/T4c 写点（两者均已实现）真实运行：`_activityEvents/_blockGapRing/_tradedBlockPrices/
 *     _relHighestPriceBnb/firstBlock 字段/_circTokens/_walletNetTokens/_buyerAddresses` 等。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4e');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4e-fixtures.cjs';

const H = require('./fa-t4e-fixture-harness.cjs');
const {
    T4A_KEYS, T4B_KEYS, T4C_KEYS, T4C_GRADUAL_KEYS, T4E_KEYS,
    T4E_KEY_HASH, EXPECTED_T4E_KEY_HASH,
    T4E_EMPTY_ZERO_KEYS, T4E_EMPTY_NULL_KEYS, T4E_EMPTY_OTHER,
    T4E_SUBSET_FAST_KEYS, T4E_BUNDLE_CLUSTER_11_KEYS,
    T4E_STATE_FIELDS_67, T4E_EXTRA_STATE_FIELDS,
    T4E_PROJECTION_KEYS, T4E_FACTOR_KEYS_UNION, ALL_STATE_FIELDS,
    encode, decode, validateEncoded, sha256,
} = H;

const T0 = 1700000000000;
const LAUNCH_15_KEYS = Object.freeze(T4E_KEYS.slice(0, 15));
const BUNDLE_CLUSTER_5_KEYS = Object.freeze([
    'bundleClusterSize', 'bundleClusterSharePct', 'bundleClusterAmountRatio',
    'bundleClusterEvenGap', 'bundleClusterSameTrader',
]);

const SOURCE_PATHS = [
    'src/services/FourMemeFactorAggregator.js',
    'src/market-analysis/entry-small-sell-bundle-exit.js',
    'src/market-analysis/launch-price.js',
];
const SOURCE_SHA256 = Object.fromEntries(SOURCE_PATHS.map((rel) => [
    rel,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'),
]));

// ───────────────────────── 通用构造辅助 ─────────────────────────

function cfg(factorParams = {}, extra = {}) {
    return {
        fourmemeWs: {
            maxTrackedTokens: 300,
            factorParams: { ...factorParams },
        },
        maintainClassifierTracks: true,
        ignoreLaunchPriceBnb: false,
        flapP0CachePath: null,
        ...extra,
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
function nextTx(prefix = 't4e') {
    _txSeq++;
    return `0x${prefix}${_txSeq}`;
}

/** 构造 tick（默认同 spec §8.0 mk：price 1e-8 / bnb .1 / tok 1e7 / blk 100 / ts T0+1000 / li 1） */
function tickOf(token, o = {}) {
    const wallet = o.wallet !== undefined ? o.wallet : null;
    const t = {
        token_address: token,
        trade_type: o.type !== undefined ? o.type : 'buy',
        trader_address: o.trader_address !== undefined ? o.trader_address : wallet,
        sender_address: o.sender_address !== undefined ? o.sender_address : wallet,
        price_bnb: o.price !== undefined ? o.price : 1e-8,
        price_usd: o.priceUsd !== undefined ? o.priceUsd : 6e-6,
        bnb_amount: o.bnb !== undefined ? o.bnb : 0.1,
        token_amount: o.tok !== undefined ? o.tok : 1e7,
        offers: 0,
        funds_bnb: 0,
        block_number: o.blk !== undefined ? o.blk : 100,
        timestamp: o.ts !== undefined ? o.ts : T0 + 1000,
        tx_hash: o.tx !== undefined ? o.tx : nextTx(),
        log_index: o.li !== undefined ? o.li : 1,
    };
    if (o.vt !== undefined) t.vt = o.vt;
    return t;
}

/** 中性 event tick：卖出带钱包 / 买入钱包 null（不触发 JS T4d/T4f 写点，保证事件因子 T4e-only 可对拍） */
function neutralTick(token, o = {}) {
    if ((o.type || 'buy') === 'buy') {
        return tickOf(token, { ...o, wallet: null, trader_address: null, sender_address: null });
    }
    return tickOf(token, { ...o, wallet: o.wallet !== undefined ? o.wallet : '0xnsell' });
}

function reg(ops, token, info = {}, inst) {
    const op = {
        op: 'registerToken',
        token,
        info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T4E', ...info },
    };
    if (inst) op.instance = inst;
    ops.push(op);
}

function patch(ops, token, fields, inst) {
    const op = { op: 'patchTokenState', token, fields };
    if (inst) op.instance = inst;
    ops.push(op);
}

function pt(ops, token, o, inst, opts) {
    const op = { op: 'processTick', tick: tickOf(token, o), opts: opts === undefined ? { emitFactors: false } : opts };
    if (inst) op.instance = inst;
    ops.push(op);
}

function ptDefer(ops, token, o, inst, opts) {
    const tick = tickOf(token, { ...o, sender_address: null });
    const op = { op: 'processTick', tick, opts: { emitFactors: false, deferWallet: true, ...(opts || {}) } };
    if (inst) op.instance = inst;
    ops.push(op);
}

function awt(ops, token, o, inst, opts) {
    const tick = tickOf(token, o);
    const op = { op: 'applyWalletTick', tick, opts: opts === undefined ? { emitFactors: false } : opts };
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

function newFa(ops, inst, config, clockNowMs = T0) {
    ops.push({ op: 'newFa', instance: inst, config, clockNowMs });
}

/** T4e 独立隔离补丁：每次 build 前覆写 T4d/T4f 写点字段（避免 JS 真实 ticks 写入值进入期望） */
function isoFields(overrides = {}) {
    return {
        _evenBuyBuckets: new Map(),
        _slowDevBuyRing: [],
        _firstBlockBuyerBnb: new Map(),
        ...overrides,
    };
}

function snapBuild(ops, token, now, expectId, isoOverrides, inst) {
    patch(ops, token, isoFields(isoOverrides), inst);
    build(ops, token, now, expectId, inst);
}

function isoEven(bucketPairs) {
    return new Map(bucketPairs.map(([k, ws]) => [k, new Set(ws)]));
}

function inertPos({ buyTime, buySignalAt, buyPriceBnb = 1e-8, groups = new Map(), waveMax = 0 }) {
    return {
        buyTime,
        buySignalAt,
        buyPriceBnb,
        highestPriceSinceBuyBnb: 1e9,
        highestPriceSinceBuyAt: 0,
        mcap40TokenAgeSec: 0,
        highestHoldersSinceBuy: 1e9,
        highestHoldersSinceBuyAt: 0,
        peakProfitPct: 1e9,
        _pwRtWaveGroups: groups,
        _pwRtWaveMax: waveMax,
    };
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

function mkDef(id, def) {
    const expectIds = [];
    const seen = new Set();
    for (const op of def.ops) {
        if (op.expectId === undefined) continue;
        if (seen.has(op.expectId)) throw new Error(`${id}: expectId 重复 ${op.expectId}`);
        seen.add(op.expectId);
        expectIds.push(op.expectId);
    }
    const jsOnlyExpectIds = def.jsOnlyExpectIds !== undefined ? def.jsOnlyExpectIds : [];
    for (const id2 of jsOnlyExpectIds) if (!seen.has(id2)) throw new Error(`${id}: jsOnlyExpectIds 含未声明 ${id2}`);
    return {
        id,
        description: def.description,
        config: def.config || cfg(),
        clock: def.clock || { nowMs: T0 },
        shared: def.shared || sharedInit(),
        ops: def.ops,
        seed: def.seed,
        notes: def.notes,
        projectionMode: def.projectionMode || 'full',
        expectIds,
        jsOnlyExpectIds,
        eventsExpectCount: def.eventsExpectCount,
        pathDependent: def.pathDependent === true,
    };
}

// ───────────────────────── 1. fa-t4e-default-001 ─────────────────────────

function buildDefault001() {
    const token = '0xdefault';
    const stFields = [
        ...T4E_STATE_FIELDS_67,
        '_evenBuyBuckets', '_slowDevBuyRing', '_firstBlockBuyerBnb',
        '_blockGapRing', '_relHighestPriceBnb', '_activityEvents',
        '_tradedBlockPrices', '_tradedBlockCount', '_positions', '_lastPositionKey',
        '_circTokens', '_walletNetTokens', '_buyerAddresses',
        'firstTickAt', 'firstBlockNumber', '_firstBuyAt', '_firstBlockBuyBnb',
        '_firstBlockBuyTokens', '_firstBlockBuyBnbAmount', '_firstBlockLastRelPriceBnb',
        'totalBuyBnb', 'totalSupply', '_minRelPriceBnb', '_firstBuyPriceBnb', '_relFirstPriceBnb',
    ];
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'DEF', platform: 'fourmeme' }, expectId: 'reg' },
        { op: 'buildFactorMap', token, now: T0 + 60000, expectId: 'snap' },
        { op: 'buildFactorMap', token, now: T0 + 60000.5, expectId: 'snapFrac' },
        { op: 'buildFactorMap', token: '0xmissing', now: T0 + 60000, expectId: 'missing' },
        { op: 'getTokenState', token, fields: stFields, expectId: 'state' },
        { op: 'getFactorKeys', expectId: 'keys' },
        { op: 'getStats', expectId: 'stats' },
        { op: 'getTrackedTokens', expectId: 'tracked' },
    ];
    return mkDef('fa-t4e-default-001', {
        description: '仅 registerToken 后 buildFactorMap(now=T0+60000 整数 / T0+60000.5 小数)：T4e 81 键全在、空态 38 零 + 42 null + bundledEffBuyers300=1；空态 state（_blkCur/_bundleBlocks/_pendingBundleBlock/_launchFrozen=null、_launchWindowClosed=false、_rtArrivalSeq undefined、_evenBuyBuckets/_slowDevBuyRing/_firstBlockBuyerBnb 空容器）；getFactorKeys 281 键投影（JS oracle 490/sha）',
        ops,
        notes: '小数 now 不截断（T4e 键与整数 now 逐键相同）；getFactorKeys JS 全量 490/sha 记 jsOracle。',
    });
}

// ───────────────────────── 2. fa-t4e-bundle-001 ─────────────────────────

function buildBundle001() {
    const ops = [];
    const baseCfg = cfg({ bundleWinMs: 10000 });

    // S1 P2 BITCAT 形状
    const t1 = '0xbundle1';
    reg(ops, t1);
    pt(ops, t1, { wallet: '0xw1', bnb: 0.3, blk: 100, ts: T0 + 1000, li: 1 });
    pt(ops, t1, { wallet: '0xw2', bnb: 0.2, blk: 100, ts: T0 + 1500, li: 2 });
    pt(ops, t1, { wallet: '0xw3', bnb: 0.1, blk: 101, ts: T0 + 2000, li: 3 });
    snapBuild(ops, t1, T0 + 2500, 'snapP2');
    call(ops, 'callBundleClusterFactors', { token: t1, now: T0 + 2500 }, 'callP2');
    state(ops, t1, [
        '_bundleEvents', '_walletFirstBuyTs', '_blockBuyAgg', '_maxBlockBuyTokens', '_maxBlockBuyBlk',
        '_blockBuyWalletsAll', '_blockBuyBnbAll', '_multiWalletBlockBuyers', '_blockBuyWalletBnbAll',
        '_maxBuyBlockWallets', '_buyBlocks', '_buyMaxBlock', '_buyBlockWinRing', '_buyBlockCount',
        '_bundleBlockCount', '_bundle2WalletBnb', '_totalBuyBlockBnb',
    ], 'stateP2');

    // S2 P3 even（patch _evenBuyBuckets —— T4d 写点，T4e 只读）
    const t2 = '0xeven1';
    reg(ops, t2);
    ['0xwa', '0xwb', '0xwc'].forEach((w, i) => pt(ops, t2, { wallet: w, bnb: 0.05, blk: 200 + i, ts: T0 + 1000 + i * 100, li: i + 1 }));
    snapBuild(ops, t2, T0 + 2000, 'snapP3Even', {
        _evenBuyBuckets: isoEven([['0.0500', ['0xwa', '0xwb', '0xwc']]]),
    });
    call(ops, 'callBundleClusterFactors', { token: t2, now: T0 + 2000 }, 'callP3Even');

    // S2b even 多桶并集去重 / 清仓 / size<3 桶 / circDen cap（patch-only）
    const tEven2 = '0xeven2';
    reg(ops, tEven2);
    const evenPatchBase = {
        _walletNetTokens: new Map([
            ['0xw1', 100], ['0xw2', 60], ['0xw3', 40], ['0xw4', 20],
            ['0xw5', 0], ['0xw6', -10], ['0xw7', -5], ['0xw8', 5],
        ]),
        _circTokens: 300,
        _evenBuyBuckets: isoEven([
            ['0.0200', ['0xw1', '0xw2', '0xw3']],
            ['0.0300', ['0xw3', '0xw4', '0xw5', '0xw6']],
            ['0.0400', ['0xw7', '0xw8']],
        ]),
    };
    patch(ops, tEven2, evenPatchBase);
    snapBuild(ops, tEven2, T0 + 2000, 'snapEven2', {
        _walletNetTokens: evenPatchBase._walletNetTokens,
        _circTokens: 300,
        _evenBuyBuckets: evenPatchBase._evenBuyBuckets,
    });
    snapBuild(ops, tEven2, T0 + 2000, 'snapEven2Cap', {
        _walletNetTokens: evenPatchBase._walletNetTokens,
        _circTokens: 200,
        _evenBuyBuckets: evenPatchBase._evenBuyBuckets,
    });
    call(ops, 'callBundleClusterFactors', { token: tEven2, now: T0 + 2000, circDen: 300 }, 'callEven2');

    // S3 窗边界：恰 cutoff 留 / cutoff-0.25 出（bundleWinMs 10000, now T0+12000 → cutoff T0+2000）
    const t3 = '0xcut1';
    reg(ops, t3);
    pt(ops, t3, { wallet: '0xw1', bnb: 0.3, blk: 100, ts: T0 + 2000, li: 1 });
    pt(ops, t3, { wallet: '0xw2', bnb: 0.2, blk: 100, ts: T0 + 1999, li: 2 });
    pt(ops, t3, { wallet: '0xw3', bnb: 0.1, blk: 101, ts: T0 + 2500, li: 3 });
    snapBuild(ops, t3, T0 + 12000, 'snapCut');
    state(ops, t3, ['_bundleEvents', '_activityEvents'], 'stateCut');

    // S4 非首买只计分母 / 复买 / trader 模态
    const t4 = '0xden1';
    reg(ops, t4);
    pt(ops, t4, { wallet: '0xw1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1 });
    pt(ops, t4, { wallet: '0xw2', bnb: 0.05, blk: 100, ts: T0 + 1100, li: 2 });
    pt(ops, t4, { wallet: '0xw1', bnb: 0.5, blk: 101, ts: T0 + 1200, li: 3 });
    snapBuild(ops, t4, T0 + 3000, 'snapDen');

    // S4b _activityEvents 含 null wallet / 无上界（patch 显式）
    const t4b = '0xden2';
    reg(ops, t4b);
    snapBuild(ops, t4b, T0 + 10000, 'snapNoUpper', {
        _bundleEvents: [{ ts: T0 + 5000, blk: 100, li: 1, w: 'w1', bnb: 0.2, trader: null }],
        _activityEvents: [
            { ts: T0 + 5000, buy: true, bnb: 0.5, wallet: 'w1' },
            { ts: T0 + 999999999, buy: true, bnb: 0.5, wallet: null },
            { ts: T0 + 5000, buy: false, bnb: 100, wallet: null },
        ],
    });

    // S5 负首买金额 → sharePct Math.round(-0.04...)/10 = -0（codec $jsNumber "-0"）
    const tNeg = '0xneg1';
    reg(ops, tNeg);
    snapBuild(ops, tNeg, T0 + 12000, 'snapNegShare', {
        _bundleEvents: [{ ts: T0 + 5000, blk: 100, li: 1, w: 'w1', bnb: -0.02, trader: null }],
        _activityEvents: [{ ts: T0 + 5000, buy: true, bnb: 500, wallet: 'w1' }],
    });

    // S6 circDen cap / 清仓（w1 卖 20 tok → 净 -10；w2 净 +10；_circTokens=0）
    const tCirc = '0xcirc1';
    reg(ops, tCirc);
    pt(ops, tCirc, { wallet: '0xw1', bnb: 0.1, tok: 10, blk: 100, ts: T0 + 1000, li: 1 });
    pt(ops, tCirc, { wallet: '0xw2', bnb: 0.1, tok: 10, blk: 100, ts: T0 + 1100, li: 2 });
    pt(ops, tCirc, { wallet: '0xw1', type: 'sell', bnb: 0.1, tok: 20, blk: 101, ts: T0 + 2000, li: 3 });
    snapBuild(ops, tCirc, T0 + 3000, 'snapCirc');
    state(ops, tCirc, ['_circTokens', '_walletNetTokens', '_blockBuyWalletsAll', '_maxBuyBlockWallets'], 'stateCirc');
    snapBuild(ops, tCirc, T0 + 3000, 'snapCircPatch', { _circTokens: 20 });

    // S7 有序/逆序 defer 无跨 cutoff 多 push（bit 一致）
    const defTicks = [
        { wallet: '0xw1', bnb: 0.25, blk: 100, ts: T0 + 1000, li: 1 },
        { wallet: '0xw2', bnb: 0.125, blk: 100, ts: T0 + 1000, li: 2 },
        { wallet: '0xw3', bnb: 0.0625, blk: 101, ts: T0 + 1500, li: 3 },
    ];
    for (const [tok, mode] of [['0xdefd', 'direct'], ['0xdefo', 'ordered'], ['0xdefr', 'reverse']]) {
        reg(ops, tok);
        if (mode === 'direct') {
            defTicks.forEach((o) => pt(ops, tok, o));
        } else {
            defTicks.forEach((o) => ptDefer(ops, tok, o));
            const order = mode === 'ordered' ? defTicks.map((_, i) => i) : defTicks.map((_, i) => defTicks.length - 1 - i);
            for (const i of order) awt(ops, tok, defTicks[i]);
        }
        snapBuild(ops, tok, T0 + 2000, mode === 'direct' ? 'snapDefDirect' : mode === 'ordered' ? 'snapDefOrdered' : 'snapDefReverse');
    }

    // S8 `_bundleEvents` >64 裁剪形状（放到 prune 已覆盖；此处锁 _walletFirstBuyTs 同 ts tie）
    const tTie = '0xtie1';
    reg(ops, tTie);
    pt(ops, tTie, { wallet: '0xw1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 5, trader_address: '0xR1' });
    pt(ops, tTie, { wallet: '0xw2', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 3, trader_address: '0xR1' });
    snapBuild(ops, tTie, T0 + 2000, 'snapTraderTie');

    return mkDef('fa-t4e-bundle-001', {
        config: baseCfg,
        description: 'bundleCluster 11 键：BITCAT 形状/even 并集去重与清仓（_evenBuyBuckets patch）/窗边界恰 cutoff 留与 -0.25 出/非首买只计分母/_activityEvents null wallet 与无上界/负首买 -0/share -0/circDen cap/有序 defer≡直推≡逆序（无跨 cutoff 多 push）/trader tie',
        ops,
        notes: '每次 build 前 patch 隔离 T4d `_evenBuyBuckets` 与 T4f `_firstBlockBuyerBnb`/T4d `_slowDevBuyRing`；even 场景用 patchTokenState 种 `_evenBuyBuckets`；`maxBlockBuyCircPct` 属 T4d helper，不在 T4e 投影断言；P24 无序反例单列 fa-t4e-bundle-defer-unordered-001。',
    });
}

// ───────────────────────── 3. fa-t4e-launch-001 ─────────────────────────

function buildLaunch001() {
    const ops = [];
    const mainCfg = cfg({ launchBundleWinMs: 5000, holderDustBnb: 0.015, earlyUniformDustBnb: 0.01 });
    const bigCfg = cfg({ launchBundleWinMs: 100000, holderDustBnb: 0.015, earlyUniformDustBnb: 0.01 });
    const rawCfg = cfg({ launchBundleWinMs: 5000, holderDustBnb: 0, earlyUniformDustBnb: 0.01 });
    newFa(ops, 'big', bigCfg);
    newFa(ops, 'raw', rawCfg);
    ops.push({ op: 'useInstance', instance: 'default' });

    // L1 P4 形状
    const t1 = '0xlaunch4';
    reg(ops, t1);
    let li = 0;
    for (let i = 1; i <= 5; i++) pt(ops, t1, { wallet: '0xa' + i, bnb: 0.02, blk: 100, ts: T0 + 1000, li: ++li });
    for (let i = 1; i <= 5; i++) pt(ops, t1, { wallet: '0xb' + i, bnb: 0.03, blk: 101, ts: T0 + 1500, li: ++li });
    pt(ops, t1, { wallet: '0xz', bnb: 0.05, blk: 102, ts: T0 + 6100, li: ++li });
    snapBuild(ops, t1, T0 + 7000, 'snapP4');
    state(ops, t1, [
        '_launchWindowClosed', '_launchFrozen', '_launchFirstBuys', '_launchBuyBnb', '_launchBlkFirstTs',
        '_launchWalletBuys', '_launchWalletSells', '_launchBlockSellWallets', '_launchBlockBuys',
        '_walletFirstBuyTs', '_bundleEvents',
    ], 'stateP4');

    // L2 P17 T172 大户合并
    const t172 = '0xt172';
    reg(ops, t172, {}, 'big');
    pt(ops, t172, { wallet: '0xbig', bnb: 0.846, blk: 300, ts: T0 + 1100, li: 1 }, 'big');
    pt(ops, t172, { wallet: '0xa', bnb: 0.1358, blk: 300, ts: T0 + 1200, li: 2 }, 'big');
    pt(ops, t172, { wallet: '0xb', bnb: 0.1358, blk: 300, ts: T0 + 1300, li: 3 }, 'big');
    snapBuild(ops, t172, T0 + 5000, 'snapT172', undefined, 'big');

    // L2b T172 四位 round 相等合并边界 / 0.19 线 / 0.0099 尘以下不入组
    const t172r = '0xt172r';
    reg(ops, t172r, {}, 'big');
    pt(ops, t172r, { wallet: '0xbig2', bnb: 0.5, blk: 300, ts: T0 + 1100, li: 1 }, 'big');
    pt(ops, t172r, { wallet: '0xa1', bnb: 0.095, blk: 300, ts: T0 + 1200, li: 2 }, 'big');
    pt(ops, t172r, { wallet: '0xa2', bnb: 0.0950004, blk: 300, ts: T0 + 1300, li: 3 }, 'big');
    pt(ops, t172r, { wallet: '0xb1', bnb: 0.0949, blk: 301, ts: T0 + 1400, li: 4 }, 'big');
    pt(ops, t172r, { wallet: '0xb2', bnb: 0.0949, blk: 301, ts: T0 + 1500, li: 5 }, 'big');
    pt(ops, t172r, { wallet: '0xc1', bnb: 0.0099, blk: 302, ts: T0 + 1600, li: 6 }, 'big');
    pt(ops, t172r, { wallet: '0xc2', bnb: 0.0099, blk: 302, ts: T0 + 1700, li: 7 }, 'big');
    snapBuild(ops, t172r, T0 + 5000, 'snapT172Round', undefined, 'big');

    // L3 窗边界 恰等不关 + 小数 ts；出窗行不入窗
    const tB = '0xlb';
    reg(ops, tB);
    const bTicks = [
        { wallet: 'w1', bnb: 0.02, blk: 100, ts: T0 + 1000.25, li: 1 },
        { wallet: 'w2', bnb: 0.02, blk: 100, ts: T0 + 1000.25, li: 2 },
        { wallet: 'w3', bnb: 0.02, blk: 100, ts: T0 + 1000.25, li: 3 },
        { wallet: 'w4', bnb: 0.02, blk: 101, ts: T0 + 3000.25, li: 4 },
        { wallet: 'w5', bnb: 0.02, blk: 102, ts: T0 + 3000.5, li: 5 },
        { wallet: 'w6', bnb: 0.02, blk: 103, ts: T0 + 1999.25, li: 6 },
        { wallet: 'w7', bnb: 0.02, blk: 104, ts: T0 + 6000.25, li: 7 },
    ];
    bTicks.forEach((o) => pt(ops, tB, o));
    snapBuild(ops, tB, T0 + 7000.5, 'snapBoundary');
    state(ops, tB, ['firstTickAt', 'firstBlockNumber', '_launchWindowClosed', '_launchFrozen', '_launchFirstBuys', '_launchBlkFirstTs', '_launchWalletBuys', '_launchBuyBnb'], 'stateBoundary');

    // L4 +0.5ms 出窗关窗；触发行不入窗；关窗后 _walletFirstBuyTs/_bundleEvents 仍推进
    const tC = '0xlc';
    reg(ops, tC);
    bTicks.forEach((o) => pt(ops, tC, o));
    pt(ops, tC, { wallet: 'wz', bnb: 0.05, blk: 105, ts: T0 + 6000.7505, li: 8 });
    pt(ops, tC, { wallet: 'w1', bnb: 0.01, blk: 106, ts: T0 + 6200.25, li: 9 });
    snapBuild(ops, tC, T0 + 7000.5, 'snapClosed');
    state(ops, tC, [
        'firstTickAt', '_launchWindowClosed', '_launchFrozen', '_launchFirstBuys',
        '_launchBlkFirstTs', '_launchWalletBuys', '_launchBuyBnb', '_walletFirstBuyTs', '_bundleEvents',
    ], 'stateClosed');

    // L5 同块簇钱包数优先（非金额优先）
    const tP = '0xprio';
    reg(ops, tP);
    pt(ops, tP, { wallet: 'pa', bnb: 0.2, blk: 200, ts: T0 + 1000, li: 1 });
    pt(ops, tP, { wallet: 'pb', bnb: 0.2, blk: 200, ts: T0 + 1010, li: 2 });
    pt(ops, tP, { wallet: 'pc', bnb: 0.1, blk: 201, ts: T0 + 1100, li: 3 });
    pt(ops, tP, { wallet: 'pd', bnb: 0.1, blk: 201, ts: T0 + 1110, li: 4 });
    pt(ops, tP, { wallet: 'pe', bnb: 0.1, blk: 201, ts: T0 + 1120, li: 5 });
    snapBuild(ops, tP, T0 + 3000, 'snapPrio');

    // L6 等额簇：跨块 <1e-5 链式 3 钱包；2 钱包归 0；尘以下（earlyUniformDustBnb）
    const tEq = '0xeqcl';
    reg(ops, tEq);
    pt(ops, tEq, { wallet: 'ea', bnb: 0.1, blk: 300, ts: T0 + 1000, li: 1 });
    pt(ops, tEq, { wallet: 'eb', bnb: 0.1000004, blk: 301, ts: T0 + 1100, li: 2 });
    pt(ops, tEq, { wallet: 'ec', bnb: 0.1000008, blk: 302, ts: T0 + 1200, li: 3 });
    pt(ops, tEq, { wallet: 'ed', bnb: 0.2, blk: 303, ts: T0 + 1300, li: 4 });
    snapBuild(ops, tEq, T0 + 3000, 'snapEq3');
    const tEq2 = '0xeq2';
    reg(ops, tEq2);
    pt(ops, tEq2, { wallet: 'e1', bnb: 0.1, blk: 300, ts: T0 + 1000, li: 1 });
    pt(ops, tEq2, { wallet: 'e2', bnb: 0.1, blk: 301, ts: T0 + 1100, li: 2 });
    snapBuild(ops, tEq2, T0 + 3000, 'snapEq2');
    const tEqDust = '0xeqdust';
    reg(ops, tEqDust);
    for (const [i, w] of ['d1', 'd2', 'd3'].entries()) pt(ops, tEqDust, { wallet: w, bnb: 0.0099, blk: 300 + i, ts: T0 + 1000 + i * 100, li: i + 1 });
    snapBuild(ops, tEqDust, T0 + 3000, 'snapEqDust');
    // holderDustBnb=0 raw 人头（instance raw）
    reg(ops, '0xraw1', {}, 'raw');
    ['r1', 'r2', 'r3'].forEach((w, i) => pt(ops, '0xraw1', { wallet: w, bnb: 0.005, blk: 100, ts: T0 + 1000, li: i + 1 }, 'raw'));
    snapBuild(ops, '0xraw1', T0 + 3000, 'snapRawDust0', undefined, 'raw');

    // L8 尘线累计判 sized 但 e.bnb 用首买额；waves 跨块累计过线；sell cluster 累计 + 尘线
    const tDust = '0xdustw';
    reg(ops, tDust);
    pt(ops, tDust, { wallet: 'da', bnb: 0.014, blk: 400, ts: T0 + 1000, li: 1 });
    pt(ops, tDust, { wallet: 'da', bnb: 0.001, blk: 401, ts: T0 + 1100, li: 2 });
    snapBuild(ops, tDust, T0 + 3000, 'snapCumDust');
    const tW = '0xwaves';
    reg(ops, tW);
    let liW = 0;
    for (let i = 1; i <= 5; i++) pt(ops, tW, { wallet: 'wa' + i, bnb: 0.005, blk: 200, ts: T0 + 1000, li: ++liW });
    for (let i = 1; i <= 5; i++) pt(ops, tW, { wallet: 'wa' + i, bnb: 0.01, blk: 201, ts: T0 + 1200, li: ++liW });
    snapBuild(ops, tW, T0 + 3000, 'snapWaveCum');
    // sell cluster + null-wallet
    const tS = '0xsellcl';
    reg(ops, tS);
    pt(ops, tS, { wallet: 'x1', type: 'sell', bnb: 0.01, blk: 500, ts: T0 + 1000, li: 1 });
    for (let i = 1; i <= 3; i++) pt(ops, tS, { wallet: 'x1', type: 'sell', bnb: 0.01, blk: 500 + i, ts: T0 + 1000 + i * 50, li: 1 + i });
    pt(ops, tS, { wallet: 'x2', type: 'sell', bnb: 0.02, blk: 500, ts: T0 + 1010, li: 10 });
    pt(ops, tS, { wallet: 'x3', type: 'sell', bnb: 0.02, blk: 500, ts: T0 + 1020, li: 11 });
    pt(ops, tS, { wallet: 'x4', type: 'sell', bnb: 0.02, blk: 500, ts: T0 + 1030, li: 12 });
    pt(ops, tS, { wallet: 'x5', type: 'sell', bnb: 0.02, blk: 501, ts: T0 + 1040, li: 13 });
    pt(ops, tS, { wallet: null, type: 'sell', bnb: 0.5, blk: 500, ts: T0 + 1050, li: 14 });
    snapBuild(ops, tS, T0 + 3000, 'snapSellCluster');

    // L9 null-wallet 买：计入 _launchBuyBnb 分母但不入 blockBuys/walletBuys/firstBuys
    const tN = '0xnullw';
    reg(ops, tN);
    for (let i = 1; i <= 5; i++) pt(ops, tN, { wallet: 'na' + i, bnb: 0.02, blk: 600, ts: T0 + 1000, li: i });
    pt(ops, tN, { wallet: null, bnb: 0.5, blk: 600, ts: T0 + 1100, li: 10 });
    snapBuild(ops, tN, T0 + 3000, 'snapNullWallet');
    state(ops, tN, ['_launchBlockBuys', '_launchWalletBuys', '_launchFirstBuys', '_launchBuyBnb'], 'stateNullWallet');

    // L10 firstTickAt=null（patch 无 firstTickAt 状态 + applyWalletTick sell 触发关闭：ts - null = ts）
    const tFtn = '0xftn';
    reg(ops, tFtn);
    awt(ops, tFtn, { wallet: 's1', type: 'sell', bnb: 0.1, blk: 200, ts: T0 + 1000, li: 1 });
    snapBuild(ops, tFtn, T0 + 2000, 'snapFirstTickNull');
    state(ops, tFtn, ['firstTickAt', '_launchWindowClosed', '_launchFrozen', '_launchFirstBuys', '_launchBlockSellWallets'], 'stateFirstTickNull');

    return mkDef('fa-t4e-launch-001', {
        config: mainCfg,
        description: 'launch 15 键：P4 全键/窗冻结恰等与 +0.5ms/触发行不入窗/关窗后 _walletFirstBuyTs/_bundleEvents 仍推/T172 大户合并与四位等额+0.19 线/钱包数优先/等额跨块链与 2 钱包归 0 与尘门/holderDustBnb=0 raw/累计过尘线与首买额口径/两波跨块累计/sell cluster 跨块累计+尘线/nulls/ordered 与 firstTickAt=null 立即冻结',
        ops,
        notes: '`_LAUNCH_MAX_WALLETS=5000` 为模块级常量不可经 factorParams/patch 缩小——本 fixture 不测 5000 帽，由 Rust 参数化单测覆盖；小数 ts 用 .25/.5（T0 附近 ulp≈0.000244ms，避免更小增量被 f64 吞掉）。',
    });
}


// ───────────────────────── 4. fa-t4e-launch-defer-001 ─────────────────────────

function buildLaunchDefer001() {
    const ops = [];
    const mainCfg = cfg({ launchBundleWinMs: 5000, holderDustBnb: 0.015 });
    const arr = [];
    let li = 0;
    for (let i = 1; i <= 5; i++) arr.push({ wallet: '0xw' + i, bnb: 0.02, blk: 100, ts: T0 + 1000, li: ++li });
    for (let i = 6; i <= 7; i++) arr.push({ wallet: '0xw' + i, bnb: 0.02, blk: 101, ts: T0 + 1500, li: ++li });
    arr.push({ wallet: '0xw8', bnb: 0.04, blk: 102, ts: T0 + 1900, li: ++li });
    arr.push({ wallet: '0xw9', bnb: 0.03, blk: 103, ts: T0 + 6100, li: ++li });

    const runArm = (tok, mode, id) => {
        reg(ops, tok);
        if (mode === 'direct') {
            arr.forEach((o) => pt(ops, tok, o));
        } else {
            arr.forEach((o) => ptDefer(ops, tok, o));
            const order = mode === 'chain' ? arr.map((_, i) => i)
                : mode === 'lateFirst' ? [arr.length - 1, ...arr.keys()].slice(0, arr.length)
                : arr.map((_, i) => arr.length - 1 - i);
            for (const i of order) awt(ops, tok, arr[i]);
        }
        snapBuild(ops, tok, T0 + 7000, id);
    };
    runArm('0xldd', 'direct', 'snapDirect');
    runArm('0xldc', 'chain', 'snapChain');
    runArm('0xldl', 'lateFirst', 'snapLateFirst');
    runArm('0xldr', 'reverse', 'snapReverse');
    state(ops, '0xldd', ['_launchWindowClosed', '_launchFrozen', '_launchFirstBuys', '_walletFirstBuyTs', '_bundleEvents', '_launchBlkFirstTs'], 'stateDirect');
    state(ops, '0xldl', ['_launchWindowClosed', '_launchFrozen', '_launchFirstBuys', '_walletFirstBuyTs', '_bundleEvents', '_launchBlkFirstTs'], 'stateLateFirst');

    // 两段 emit（价格段滞后 vs 钱包段）：只用中性 tick（sell 带钱包 / buy 钱包 null）
    const tE = '0xldev';
    reg(ops, tE);
    const eTicks = [
        { wallet: '0xs1', type: 'sell', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1 },
        { wallet: null, type: 'buy', bnb: 0.05, blk: 101, ts: T0 + 1300, li: 2 },
        { wallet: '0xs2', type: 'sell', bnb: 0.1, blk: 102, ts: T0 + 2000, li: 3 },
    ];
    eTicks.forEach((o) => ptDefer(ops, tE, o, undefined, { emitFactors: true }));
    eTicks.forEach((o) => awt(ops, tE, o, undefined, { emitFactors: true }));

    return mkDef('fa-t4e-launch-defer-001', {
        config: mainCfg,
        eventsExpectCount: 6,
        pathDependent: true,
        description: 'launch 有序 defer（链序 apply）≡ direct；无序 defer 冻结 quirk（lateFirst 出窗行先 apply → 全 0 冻结；reverse 同）；两段 emit 价格段滞后（sell 钱包段写前后 launchSellBundleClusterSize 0→1）',
        ops,
        notes: '无序 defer 逐臂录 JS 期望（禁止断言 launch* 收敛）；两段 emit 用中性 tick（sell 带钱包 / buy 钱包 null）避开 JS T4d/T4f 写点与 T4e-only 实现的分歧。',
    });
}

// ───────────────────────── 5. fa-t4e-blocktables-001 ─────────────────────────

function buildBlocktables001() {
    const ops = [];

    // B1 P23 密度阈值 4
    const tD = '0xdensity';
    reg(ops, tD);
    let li = 0;
    for (const [blk, n] of [[600, 6], [601, 6], [602, 3], [603, 6], [604, 6]]) {
        for (let i = 0; i < n; i++) {
            li++;
            pt(ops, tD, { wallet: `0xw${blk}_${i}`, bnb: 0.05, blk, ts: T0 + 1000 + li * 100, li });
        }
    }
    snapBuild(ops, tD, T0 + 10000, 'snapP23');
    state(ops, tD, [
        '_buyBlockCount', '_bundleBlockCount', '_buyBlockWinRing', '_buyBlocks', '_buyMaxBlock',
        '_totalBuyBlockBnb', '_bundle2WalletBnb', '_smallBundle5BlockQualified',
        '_smallBundle5WalletBlockCount', '_multiWalletBlockBuyers', '_maxSingleBuyTickBnb',
        '_buyAmountsAll', '_blockBuyWalletBnbAll', '_blockBuyWalletsAll',
    ], 'stateP23');

    // B2 <4 闭合块 null vs 恰 4 出值
    const t3 = '0xdens3';
    reg(ops, t3);
    for (let i = 0; i < 4; i++) pt(ops, t3, { wallet: 'w', bnb: 0.05, blk: 700 + i, ts: T0 + 1000 + i * 100, li: i + 1 });
    snapBuild(ops, t3, T0 + 3000, 'snapDens3');
    const t4 = '0xdens4';
    reg(ops, t4);
    for (let i = 0; i < 5; i++) pt(ops, t4, { wallet: 'w', bnb: 0.05, blk: 700 + i, ts: T0 + 1000 + i * 100, li: i + 1 });
    snapBuild(ops, t4, T0 + 3000, 'snapDens4');

    // B3 large 单笔阈值 >=0.3（块合计 0.4 由两笔 0.2 不置 large）
    const tL = '0xlarge';
    reg(ops, tL);
    pt(ops, tL, { wallet: 'wA', bnb: 0.2, blk: 800, ts: T0 + 1000, li: 1 });
    pt(ops, tL, { wallet: 'wB', bnb: 0.2, blk: 800, ts: T0 + 1010, li: 2 });
    pt(ops, tL, { wallet: 'wC', bnb: 0.3, blk: 801, ts: T0 + 1100, li: 3 });
    pt(ops, tL, { wallet: 'wD', bnb: 0.15, blk: 802, ts: T0 + 1200, li: 4 });
    pt(ops, tL, { wallet: 'wD', bnb: 0.15, blk: 802, ts: T0 + 1210, li: 5 });
    pt(ops, tL, { wallet: 'wE', bnb: 0.01, blk: 803, ts: T0 + 1300, li: 6 });
    snapBuild(ops, tL, T0 + 3000, 'snapLarge');
    state(ops, tL, ['_buyBlockCount', '_bundleBlockCount', '_buyBlocks', '_buyBlockWinRing', '_totalBuyBlockBnb', '_bundle2WalletBnb'], 'stateLarge');

    // B4 尘门：<0.01 不进 _buyBlocks 但进 _blockBuy*All/_blockBuyAgg
    const tDu = '0xdustbt';
    reg(ops, tDu);
    pt(ops, tDu, { wallet: 'w1', bnb: 0.0099, blk: 900, ts: T0 + 1000, li: 1 });
    pt(ops, tDu, { wallet: 'w2', bnb: 0.02, blk: 900, ts: T0 + 1010, li: 2 });
    pt(ops, tDu, { wallet: 'w1', bnb: 0.02, blk: 901, ts: T0 + 1200, li: 3 });
    snapBuild(ops, tDu, T0 + 3000, 'snapDustBt');
    state(ops, tDu, ['_buyBlocks', '_blockBuyWalletBnbAll', '_blockBuyWalletsAll', '_blockBuyBnbAll', '_blockBuyAgg', '_buyBlockCount', '_buyBlockWinRing'], 'stateDustBt');

    // B5 Win 16/32 + 32 环
    const tW = '0xwin';
    reg(ops, tW);
    li = 0;
    for (let blk = 1000; blk <= 1009; blk++) {
        li++;
        pt(ops, tW, { wallet: `win${blk}_0`, bnb: 0.05, blk, ts: T0 + 1000 + li * 100, li });
    }
    for (let blk = 1010; blk <= 1034; blk++) {
        li++;
        pt(ops, tW, { wallet: `win${blk}_0`, bnb: 0.05, blk, ts: T0 + 1000 + li * 100, li });
        if (blk <= 1033) {
            li++;
            pt(ops, tW, { wallet: `win${blk}_1`, bnb: 0.05, blk, ts: T0 + 1000 + li * 100, li });
        }
    }
    snapBuild(ops, tW, T0 + 50000, 'snapWin');
    state(ops, tW, ['_buyBlockWinRing', '_buyBlockCount', '_bundleBlockCount'], 'stateWin');

    // B6 bundle4 多钱包块并集/中位
    const tB4 = '0xb4';
    reg(ops, tB4);
    li = 0;
    const b4t = [
        ['a', 0.1, 100], ['b', 0.1, 100], ['c', 0.1, 100],
        ['a', 0.1, 101], ['b', 0.1, 101], ['c', 0.1, 101], ['d', 0.1, 101],
        ['e', 0.2, 102], ['f', 0.2, 102], ['g', 0.2, 102], ['h', 0.2, 102], ['i', 0.2, 102],
        ['a', 0.05, 103], ['b', 0.05, 103], ['j', 0.15, 103], ['k', 0.15, 103],
    ];
    for (const [w, bnb, blk] of b4t) pt(ops, tB4, { wallet: '0x' + w, bnb, blk, ts: T0 + 1000 + (++li) * 50, li });
    snapBuild(ops, tB4, T0 + 5000, 'snapB4');
    state(ops, tB4, ['_multiWalletBlockBuyers', '_blockBuyWalletBnbAll', '_buyerAddresses'], 'stateB4');

    // B7 smallBundle5 边界/跨线/掉线/补钱包/重复不双计
    const tS5 = '0xsm5';
    reg(ops, tS5);
    li = 0;
    for (let i = 0; i < 5; i++) pt(ops, tS5, { wallet: 'w' + i, bnb: 0.2, blk: 500, ts: T0 + 1000, li: ++li });
    pt(ops, tS5, { wallet: 'w5', bnb: 0.0001, blk: 500, ts: T0 + 1100, li: ++li });
    snapBuild(ops, tS5, T0 + 2000, 'snapS5Mid', undefined);
    // block501: w0 两笔 .05（wasInBlock 不双计）+ w1..w5 .1
    pt(ops, tS5, { wallet: 'w0', bnb: 0.05, blk: 501, ts: T0 + 2000, li: ++li });
    pt(ops, tS5, { wallet: 'w0', bnb: 0.05, blk: 501, ts: T0 + 2010, li: ++li });
    for (let i = 1; i <= 5; i++) pt(ops, tS5, { wallet: 'w' + i, bnb: 0.1, blk: 501, ts: T0 + 2000 + i * 10, li: ++li });
    // block503: 5 wallets avg .2 → 不合格（空块脱离）
    for (let i = 0; i < 5; i++) pt(ops, tS5, { wallet: 's' + i, bnb: 0.2, blk: 503, ts: T0 + 2500 + i * 10, li: ++li });
    snapBuild(ops, tS5, T0 + 3000, 'snapS5Qual');
    // 掉线：block500 加 w6 买 2 → avg 3.0001/7=.4286>=.2 → 500 取消；w0..w5 count 2→1；w6 删
    pt(ops, tS5, { wallet: 'w6', bnb: 2, blk: 500, ts: T0 + 4000, li: ++li });
    snapBuild(ops, tS5, T0 + 5000, 'snapS5Drop');
    state(ops, tS5, ['_smallBundle5BlockQualified', '_smallBundle5WalletBlockCount', '_buyerAddresses'], 'stateS5');

    // B8 microBundle streak（块号严格差 1）/中位 <=.08/块 5 钱包不计
    const tM = '0xmicro';
    reg(ops, tM);
    li = 0;
    const microBlocks = [
        [600, [0.05, 0.05, 0.05, 0.05, 0.05, 0.05]],
        [601, [0.05, 0.05, 0.05, 0.05, 0.05, 0.05]],
        [602, [0.05, 0.05, 0.2, 0.2, 0.2, 0.2]],
        [603, [0.05, 0.05, 0.05, 0.05, 0.05, 0.05]],
        [604, [0.05, 0.05, 0.05, 0.05, 0.05, 0.05]],
        [605, [0.08, 0.08, 0.08, 0.08, 0.08, 0.08]],
        [606, [0.05, 0.05, 0.05, 0.05, 0.05]],
    ];
    for (const [blk, vals] of microBlocks) {
        for (let i = 0; i < vals.length; i++) pt(ops, tM, { wallet: `m${blk}_${i}`, bnb: vals[i], blk, ts: T0 + 1000 + (++li) * 50, li });
    }
    snapBuild(ops, tM, T0 + 5000, 'snapMicro');

    // B9 buyAmountCore
    const tC = '0xcore';
    reg(ops, tC);
    li = 0;
    for (const [w, bnb, blk] of [['w1', 0.005, 100], ['w2', 0.02, 100], ['w3', 0.04, 100], ['w4', 0.1, 100], ['w5', 0.2, 100]]) {
        pt(ops, tC, { wallet: w, bnb, blk, ts: T0 + 1000 + (++li) * 10, li });
    }
    pt(ops, tC, { wallet: 'w6', bnb: 0, blk: 100, ts: T0 + 1100, li: ++li });
    pt(ops, tC, { wallet: 'w7', type: 'sell', bnb: 0.1, blk: 100, ts: T0 + 1110, li: ++li });
    pt(ops, tC, { wallet: 'w8', bnb: -0.1, blk: 100, ts: T0 + 1120, li: ++li });
    pt(ops, tC, { wallet: 'w9', bnb: 0.05, blk: null, ts: T0 + 1130, li: ++li });
    snapBuild(ops, tC, T0 + 3000, 'snapCore');
    state(ops, tC, ['_buyAmountsAll', '_maxSingleBuyTickBnb'], 'stateCore');
    const tC0 = '0xcore0';
    reg(ops, tC0);
    snapBuild(ops, tC0, T0 + 1000, 'snapCore0');
    const tC1 = '0xcore1';
    reg(ops, tC1);
    pt(ops, tC1, { wallet: 'w1', bnb: 0.02, blk: 100, ts: T0 + 1000, li: 1 });
    snapBuild(ops, tC1, T0 + 2000, 'snapCore1');

    // B10 maxSingleBuyTickBnb（wallet null 也计，先于 wallet 门）
    const tMS = '0xms';
    reg(ops, tMS);
    pt(ops, tMS, { wallet: 'w1', bnb: 0.05, blk: null, ts: T0 + 1000, li: 1 });
    pt(ops, tMS, { wallet: 'w2', bnb: 0.2, blk: 100, ts: T0 + 1100, li: 2 });
    pt(ops, tMS, { wallet: 'w3', bnb: 0.1, blk: 100, ts: T0 + 1200, li: 3 });
    pt(ops, tMS, { wallet: 'w4', type: 'sell', bnb: 0.9, blk: 100, ts: T0 + 1300, li: 4 });
    pt(ops, tMS, { wallet: null, bnb: 0.25, blk: null, ts: T0 + 1400, li: 5 });
    snapBuild(ops, tMS, T0 + 2000, 'snapMaxSingle');
    state(ops, tMS, ['_maxSingleBuyTickBnb', '_buyAmountsAll'], 'stateMaxSingle');

    // B11 block-null P22 写入门
    const tBN = '0xbn';
    reg(ops, tBN);
    for (let i = 0; i < 3; i++) pt(ops, tBN, { wallet: 'w' + i, bnb: 0.05, blk: null, ts: T0 + 1000 + i, li: i + 1 });
    snapBuild(ops, tBN, T0 + 2000, 'snapBlockNull');
    state(ops, tBN, [
        '_buyAmountsAll', '_blockBuyAgg', '_launchFirstBuys', '_launchBlockBuys', '_launchWalletBuys',
        '_blockBuyWalletsAll', '_blockBuyBnbAll', '_blockBuyWalletBnbAll', '_buyBlocks', '_bundleBlocks',
        '_blockLiqMap', '_maxSingleBuyTickBnb', '_walletFirstBuyTs', '_bundleEvents',
    ], 'stateBlockNull');

    // B12 直推/有序 defer/逆序 defer 块表收敛（binary-exact 金额）
    const btTicks = [
        { wallet: 'w1', bnb: 0.125, blk: 100, ts: T0 + 1000, li: 1 },
        { wallet: 'w2', bnb: 0.0625, blk: 100, ts: T0 + 1100, li: 2 },
        { wallet: 'w3', bnb: 0.25, blk: 101, ts: T0 + 2000, li: 3 },
        { wallet: 'w4', bnb: 0.0625, blk: 101, ts: T0 + 2100, li: 4 },
        { wallet: 'w5', bnb: 0.1875, blk: 102, ts: T0 + 3000, li: 5 },
        { wallet: 'w6', bnb: 0.0625, blk: 103, ts: T0 + 4000, li: 6 },
    ];
    for (const [tok, mode, id] of [['0xbtd', 'direct', 'snapBtDirect'], ['0xbto', 'ordered', 'snapBtOrdered'], ['0xbtr', 'reverse', 'snapBtReverse']]) {
        reg(ops, tok);
        if (mode === 'direct') btTicks.forEach((o) => pt(ops, tok, o));
        else {
            btTicks.forEach((o) => ptDefer(ops, tok, o));
            const order = mode === 'ordered' ? btTicks.map((_, i) => i) : btTicks.map((_, i) => btTicks.length - 1 - i);
            for (const i of order) awt(ops, tok, btTicks[i]);
        }
        snapBuild(ops, tok, T0 + 5000, id);
    }

    return mkDef('fa-t4e-blocktables-001', {
        description: '块表/买表：P23 密度阈值 4 与 micro streak；<4 null；large 单笔 >=0.3 vs 两笔 0.2；尘门 <0.01 不进 _buyBlocks 但进 _blockBuy*All/_blockBuyAgg；Win16/32 与 32 环；bundle4 并集/中位；smallBundle5 恰 avg=.2 与跨线/掉线/补钱包/重复不双计；micro 中位 <=.08 与 5 钱包不计；buyAmountCore 尘线/中位/ratio null；maxSingle 含 wallet null；block-null 写入门；直推=有序 defer=逆序 defer',
        ops,
        notes: '每次 build 前 patch 隔离 T4d `_evenBuyBuckets`/`_slowDevBuyRing` 与 T4f `_firstBlockBuyerBnb`；P22 evenGroups 归 T4d 不在此断言（block-null 的 T4e 写点已单独锁定）。',
    });
}


// ───────────────────────── 6. fa-t4e-firstblock-001 ─────────────────────────

function buildFirstblock001() {
    const ops = [];
    const winCfg = cfg({ firstBlockWindowMs: 2000 });
    newFa(ops, 'win2k', winCfg);
    ops.push({ op: 'useInstance', instance: 'default' });

    // F1 P12 early/late
    const t1 = '0xfb12';
    reg(ops, t1);
    pt(ops, t1, { wallet: '0xw1', bnb: 0.1, tok: 1e8, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, t1, { wallet: '0xw2', bnb: 0.2, tok: 2e8, blk: 100, ts: T0 + 2000, li: 2, price: 1e-8 });
    const fbbP12 = new Map([['0xw1', 0.1], ['0xw2', 0.2]]);
    snapBuild(ops, t1, T0 + 3000, 'snapEarly', { _firstBlockBuyerBnb: fbbP12 });
    pt(ops, t1, { wallet: '0xw3', bnb: 0.4, tok: 4e8, blk: 101, ts: T0 + 5000, li: 3, price: 1.1e-8 });
    snapBuild(ops, t1, T0 + 6000, 'snapLate', { _firstBlockBuyerBnb: fbbP12 });
    state(ops, t1, [
        'firstBlockNumber', '_firstBuyAt', '_firstBlockBuyBnb', '_firstBlockBuyTokens',
        '_firstBlockBuyBnbAmount', '_firstBlockLastRelPriceBnb', 'totalBuyBnb', '_minRelPriceBnb',
        '_firstBuyPriceBnb', '_relFirstPriceBnb', '_relHighestPriceBnb',
    ], 'stateP12');

    // F2 bnb=0 首买建锚 + 窗外买 totalBuyBnb>0 → share 0
    const t0 = '0xfb0';
    reg(ops, t0);
    pt(ops, t0, { wallet: 'w1', bnb: 0, tok: 1e7, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, t0, { wallet: 'w2', bnb: 0.2, tok: 1e7, blk: 101, ts: T0 + 5000, li: 2, price: 1e-8 });
    snapBuild(ops, t0, T0 + 6000, 'snapBnb0', { _firstBlockBuyerBnb: new Map() });

    // F3 首块全卖 → 0 值；后续买
    const tS = '0xfbs';
    reg(ops, tS);
    pt(ops, tS, { wallet: 'w1', type: 'sell', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    snapBuild(ops, tS, T0 + 6000, 'snapSellFirst', { _firstBlockBuyerBnb: new Map() });
    pt(ops, tS, { wallet: 'w2', bnb: 0.2, blk: 101, ts: T0 + 2000, li: 2, price: 1e-8 });
    snapBuild(ops, tS, T0 + 6000, 'snapSellThenBuy', { _firstBlockBuyerBnb: new Map() });

    // F4 firstBlockWindowMs=2000 小数 now 边界（win2k instance）
    const tW = '0xfbw2k';
    reg(ops, tW, {}, 'win2k');
    pt(ops, tW, { wallet: 'w1', bnb: 0.3, tok: 1e7, blk: 100, ts: T0 + 1000.5, li: 1, price: 1e-8 }, 'win2k');
    pt(ops, tW, { wallet: 'w2', bnb: 0.2, tok: 1e7, blk: 101, ts: T0 + 2500.25, li: 2, price: 1e-8 }, 'win2k');
    snapBuild(ops, tW, T0 + 3000.25, 'snapWinEarly', { _firstBlockBuyerBnb: new Map([['w1', 0.3]]) }, 'win2k');
    snapBuild(ops, tW, T0 + 3000.5, 'snapWinLate', { _firstBlockBuyerBnb: new Map([['w1', 0.3]]) }, 'win2k');
    state(ops, tW, ['_firstBuyAt', 'totalBuyBnb', '_firstBlockBuyBnb'], 'stateWin2k', 'win2k');

    // F5 maxWallet patch 边界
    const tMW = '0xfbmw';
    reg(ops, tMW);
    pt(ops, tMW, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    snapBuild(ops, tMW, T0 + 6000, 'snapMaxW1', { _firstBlockBuyerBnb: new Map([['w1', 0.2], ['w2', 0.35], ['w3', 0]]) });
    snapBuild(ops, tMW, T0 + 6000, 'snapMaxWNeg', { _firstBlockBuyerBnb: new Map([['w1', -1]]) });
    snapBuild(ops, tMW, T0 + 6000, 'snapMaxWZero', { _firstBlockBuyerBnb: new Map([['w1', 0]]) });
    snapBuild(ops, tMW, T0 + 6000, 'snapMaxWEmpty', { _firstBlockBuyerBnb: new Map() });

    // F6 floor 常量 vs 滚动最低 / 未知平台 fallback
    const tFl = '0xfbfloor';
    reg(ops, tFl);
    pt(ops, tFl, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 2e-9 });
    pt(ops, tFl, { wallet: 'w2', bnb: 0.1, blk: 100, ts: T0 + 1100, li: 2, price: 4e-9 });
    snapBuild(ops, tFl, T0 + 6000, 'snapFloor', { _firstBlockBuyerBnb: new Map() });
    state(ops, tFl, ['_minRelPriceBnb', '_firstBuyPriceBnb', '_firstBlockLastRelPriceBnb', '_relFirstPriceBnb'], 'stateFloor');
    const tUnk = '0xfbunk';
    reg(ops, tUnk, { platform: 'unknown' });
    pt(ops, tUnk, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tUnk, { wallet: 'w2', bnb: 0.1, blk: 100, ts: T0 + 1100, li: 2, price: 1.5e-8 });
    snapBuild(ops, tUnk, T0 + 6000, 'snapUnknown', { _firstBlockBuyerBnb: new Map() });
    state(ops, tUnk, ['_relFirstPriceBnb', '_firstBlockLastRelPriceBnb'], 'stateUnknown');

    // F7 supply=0 / 无块
    const tNoSup = '0xfbnosup';
    reg(ops, tNoSup, { totalSupply: 0 });
    pt(ops, tNoSup, { wallet: 'w1', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    snapBuild(ops, tNoSup, T0 + 6000, 'snapNoSupply', { _firstBlockBuyerBnb: new Map() });
    const tNoBlk = '0xfbnoBlk';
    reg(ops, tNoBlk);
    pt(ops, tNoBlk, { wallet: 'w1', bnb: 0.1, tok: 1e7, blk: null, ts: T0 + 1000, li: 1, price: 1e-8 });
    snapBuild(ops, tNoBlk, T0 + 6000, 'snapNoBlock', { _firstBlockBuyerBnb: new Map() });

    // F8 小数 now / tick.timestamp
    const tFr = '0xfbfrac';
    reg(ops, tFr);
    pt(ops, tFr, { wallet: 'w1', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000.25, li: 1, price: 1e-8 });
    snapBuild(ops, tFr, T0 + 4000.25, 'snapFracExact', { _firstBlockBuyerBnb: new Map([['w1', 0.1]]) });
    snapBuild(ops, tFr, T0 + 4000.0, 'snapFracBefore', { _firstBlockBuyerBnb: new Map([['w1', 0.1]]) });
    state(ops, tFr, ['_firstBuyAt', '_firstBlockBuyBnb', 'totalBuyBnb'], 'stateFrac');

    return mkDef('fa-t4e-firstblock-001', {
        description: 'firstBlock 6 键：P12 early/late（share null→raw 比值、supplyPct、rise floor 常量、amountShare、totalBnb、maxWallet patch T4f 字段）；bnb=0 首买建锚 + 窗外买 → share 0；首块全卖 → 0 值；firstBlockWindowMs=2000 小数 now 恰等/前一刻；maxWallet 全负→null/0→0/空→null；floor 取 min(常量,滚动最低) 与未知平台 fallback；supply=0/无块；小数 now 边界',
        ops,
        notes: '`_firstBlockBuyerBnb` 属 T4f 写点，本 fixture 每次 build 前 patchTokenState 显式种子（P12 种子=JS 真实 tick 累计值；其余 0/边界场景显式构造）；首块锚字段由 T4a 真实 tick 写。',
    });
}

// ───────────────────────── 7. fa-t4e-curblock-001 ─────────────────────────

function buildCurblock001() {
    const ops = [];

    // C1 P6
    const t6 = '0xcb6';
    reg(ops, t6);
    const p6seq = [
        { wallet: '0xw1', type: 'buy', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 },
        { wallet: '0xw2', type: 'sell', bnb: 0.1, blk: 100, ts: T0 + 1500, li: 2, price: 8e-9 },
        { wallet: '0xw1', type: 'buy', bnb: 0.2, blk: 101, ts: T0 + 2000, li: 3, price: 1e-8 },
        { wallet: '0xw1', type: 'buy', bnb: 0.3, blk: 102, ts: T0 + 3000, li: 4, price: 1.2e-8 },
        { wallet: '0xw1', type: 'buy', bnb: 0.1, blk: 99, ts: T0 + 3100, li: 5, price: 5e-9 },
    ];
    p6seq.forEach((o) => pt(ops, t6, o));
    snapBuild(ops, t6, T0 + 3500, 'snapP6', { _relHighestPriceBnb: 1.2e-8 });
    call(ops, 'callCurBlockPriceFactors', { token: t6 }, 'callP6Cur');
    call(ops, 'callPrevBlockPriceFactors', { token: t6 }, 'callP6Prev');
    call(ops, 'callPeakMcapFactor', { token: t6 }, 'callP6Peak');
    call(ops, 'callCurBlockSellBundleDump', { token: t6 }, 'callP6Dump');
    state(ops, t6, ['_blkCur', '_prevClosedBlkClose', '_prevBlockStat', '_sellStreakBlocks', '_blockLiqMap', '_blockFirstTsAll', '_blockTickCountAll'], 'stateP6');

    // C2 P21 streak 舍入 / carry
    const t21 = '0xcb21';
    reg(ops, t21);
    pt(ops, t21, { wallet: '0xb', bnb: 0.50004, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, t21, { wallet: '0xs', type: 'sell', bnb: 0.49996, blk: 100, ts: T0 + 1100, li: 2, price: 1e-8 });
    pt(ops, t21, { wallet: '0xb', bnb: 0.1, blk: 101, ts: T0 + 2000, li: 3, price: 2e-8 });
    snapBuild(ops, t21, T0 + 2500, 'snapP21a', { _relHighestPriceBnb: 2e-8 });
    pt(ops, t21, { wallet: '0xb', bnb: 0.1, blk: 102, ts: T0 + 3000, li: 4, price: 1.5e-8 });
    snapBuild(ops, t21, T0 + 3500, 'snapP21b', { _relHighestPriceBnb: 2e-8 });
    state(ops, t21, ['_blkCur', '_prevClosedBlkClose', '_prevBlockStat', '_sellStreakBlocks'], 'stateP21');

    // C3 空 / 无块 tick
    const tE = '0xcbnone';
    reg(ops, tE);
    pt(ops, tE, { wallet: 'w1', bnb: 0.1, blk: null, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tE, { wallet: 'w2', type: 'sell', bnb: 0.1, blk: null, ts: T0 + 1100, li: 2, price: 1e-8 });
    snapBuild(ops, tE, T0 + 2000, 'snapNoBlock', { _relHighestPriceBnb: 0 });
    state(ops, tE, ['_blkCur', '_prevBlockStat', '_prevClosedBlkClose', '_sellStreakBlocks'], 'stateNoBlock');

    // C4 carry-forward
    const tC = '0xcbcarry';
    reg(ops, tC);
    pt(ops, tC, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tC, { wallet: 'w1', bnb: 0.001, blk: 101, ts: T0 + 2000, li: 2, price: 1.1e-8 });
    snapBuild(ops, tC, T0 + 2500, 'snapCarryA', { _relHighestPriceBnb: 1.1e-8 });
    state(ops, tC, ['_blkCur', '_prevClosedBlkClose', '_prevBlockStat', '_sellStreakBlocks'], 'stateCarryA');
    pt(ops, tC, { wallet: 'w1', bnb: 0.2, blk: 102, ts: T0 + 3000, li: 3, price: 1.5e-8 });
    snapBuild(ops, tC, T0 + 3500, 'snapCarryB', { _relHighestPriceBnb: 1.5e-8 });
    state(ops, tC, ['_blkCur', '_prevClosedBlkClose', '_prevBlockStat', '_sellStreakBlocks'], 'stateCarryB');

    // C5 迟到旧块忽略（但流量表/块表仍计）
    const tL = '0xcblate';
    reg(ops, tL);
    pt(ops, tL, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tL, { wallet: 'w1', bnb: 0.2, blk: 101, ts: T0 + 2000, li: 2, price: 2e-8 });
    pt(ops, tL, { wallet: 'w1', bnb: 0.5, blk: 99, ts: T0 + 2500, li: 3, price: 5e-9 });
    snapBuild(ops, tL, T0 + 3000, 'snapLate', { _relHighestPriceBnb: 2e-8 });
    state(ops, tL, ['_blkCur', '_blockLiqMap', '_blockFirstTsAll', '_blockTickCountAll', '_prevClosedBlkClose'], 'stateLate');

    // C6 chainLate 同块：流量计、收盘不改
    const tCl = '0xcbcl';
    reg(ops, tCl);
    pt(ops, tCl, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 2, price: 1e-8 });
    pt(ops, tCl, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1100, li: 1, price: 5e-8 });
    snapBuild(ops, tCl, T0 + 2000, 'snapChainLate', { _relHighestPriceBnb: 1e-8 });
    state(ops, tCl, ['_blkCur'], 'stateChainLate');

    // C7 outlier / dust 不改收盘但计流量
    const tOd = '0xcbout';
    reg(ops, tOd);
    pt(ops, tOd, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tOd, { wallet: 'w1', bnb: 0.1, blk: 101, ts: T0 + 2000, li: 2, price: 1e-8 });
    pt(ops, tOd, { wallet: 'w1', bnb: 0.1, blk: 102, ts: T0 + 3000, li: 3, price: 1e-8 });
    pt(ops, tOd, { wallet: 'w1', bnb: 0.1, blk: 103, ts: T0 + 4000, li: 4, price: 1e-4 });
    snapBuild(ops, tOd, T0 + 4500, 'snapOutlier', { _relHighestPriceBnb: 1e-8 });
    state(ops, tOd, ['_blkCur', '_prevBlockStat'], 'stateOutlier');

    // C8 同块可靠价后到胜
    const tR = '0xcbrel';
    reg(ops, tR);
    pt(ops, tR, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tR, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1010, li: 2, price: 1.2e-8 });
    snapBuild(ops, tR, T0 + 2000, 'snapRelLater', { _relHighestPriceBnb: 1.2e-8 });
    state(ops, tR, ['_blkCur'], 'stateRelLater');

    // C9 round2 -8.5 / -8.49 与 round4 边界
    for (const [tok, curPrice, id] of [['0xcbr1', 91.5e-9, 'snapChg85'], ['0xcbr2', 91.51e-9, 'snapChg849']]) {
        reg(ops, tok);
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 100e-9 });
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, blk: 101, ts: T0 + 2000, li: 2, price: curPrice });
        snapBuild(ops, tok, T0 + 2500, id, { _relHighestPriceBnb: 100e-9 });
    }
    const tR4 = '0xcbr4';
    reg(ops, tR4);
    pt(ops, tR4, { wallet: 'w1', bnb: 0.12345, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tR4, { wallet: 'w2', type: 'sell', bnb: 0.00006, blk: 100, ts: T0 + 1100, li: 2, price: 1e-8 });
    snapBuild(ops, tR4, T0 + 2000, 'snapRound4a', { _relHighestPriceBnb: 1e-8 });
    pt(ops, tR4, { wallet: 'w1', bnb: 0.99996, blk: 101, ts: T0 + 3000, li: 3, price: 1e-8 });
    snapBuild(ops, tR4, T0 + 3500, 'snapRound4b', { _relHighestPriceBnb: 1e-8 });

    // C10 小数 now / tick.timestamp
    const tF = '0xcbfrac';
    reg(ops, tF);
    pt(ops, tF, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000.25, li: 1, price: 1e-8 });
    pt(ops, tF, { wallet: 'w1', bnb: 0.2, blk: 101, ts: T0 + 2000.5, li: 2, price: 1.25e-8 });
    snapBuild(ops, tF, T0 + 2500.5, 'snapFrac', { _relHighestPriceBnb: 1.25e-8 });
    state(ops, tF, ['_blkCur', '_prevBlockStat', '_prevClosedBlkClose'], 'stateFrac');

    return mkDef('fa-t4e-curblock-001', {
        description: 'curBlock/prev/peak/streak：P6 全键；P21 舍入后 sellShare 49.996→50 计 streak 与 carry-forward prevChg；空/无块；块切换同块可靠价后到胜；迟到旧块忽略但流量表照记；chainLate 同块流量计收盘不改；dust/outlier 不改收盘；同块可靠价后到胜；-8.5/-8.49 舍入边界；round4 .12351→.1235 / .99996→1；小数 now/ts',
        ops,
        notes: '`peakMcapBnb` 读 T4c `_relHighestPriceBnb`，每次 build 用 patchTokenState 显式种子锁定（不依赖 T4c 写点）；三读点 helper 直接 op 联测。',
    });
}

// ───────────────────────── 8. fa-t4e-firstbigbuy-001 ─────────────────────────

function buildFirstbigbuy001() {
    const ops = [];

    // FB1 P13
    const t13 = '0xfbb13';
    reg(ops, t13);
    const p13 = [
        [700, 1000, '0xw1', 'buy', 0.2, 1e-8],
        [701, 4000, '0xw2', 'buy', 0.6, 1e-8],
        [701, 4200, '0xw3', 'buy', 0.1, 1e-8],
        [702, 5000, '0xw1', 'buy', 0.9, 1.5e-8],
        [703, 6000, '0xw2', 'sell', 0.1, 1.2e-8],
        [704, 7000, '0xw4', 'buy', 0.15, 1.8e-8],
    ];
    p13.forEach(([blk, ts, w, type, bnb, price], i) => pt(ops, t13, { wallet: w, type, bnb, blk, ts: T0 + ts, li: i + 1, price }));
    snapBuild(ops, t13, T0 + 11000, 'snapP13');
    state(ops, t13, ['_blockBuyBnbAll', '_blockFirstTsAll', '_blockTickCountAll', '_tradedBlockPrices', 'firstTickAt'], 'stateP13');

    // FB2 0.5/0.8 恰线 + 负 buy 计入 buySince
    const tEx = '0xfbexact';
    reg(ops, tEx);
    const exTicks = [
        [200, 1000, 0.5, 1e-8],
        [201, 2000, 0.8, 1.1e-8],
        [202, 3000, 0.4, 1.2e-8],
        [203, 4000, 0.9, 1.3e-8],
        [204, 5000, -0.2, 1.4e-8],
    ];
    exTicks.forEach(([blk, ts, bnb, price], i) => pt(ops, tEx, { wallet: 'w' + i, bnb, blk, ts: T0 + ts, li: i + 1, price }));
    snapBuild(ops, tEx, T0 + 7000, 'snapExact');

    // FB3 仅 05 / 无锚 / 纯卖
    const t05 = '0xfbo5';
    reg(ops, t05);
    pt(ops, t05, { wallet: 'w1', bnb: 0.6, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    snapBuild(ops, t05, T0 + 5000, 'snapOnly05');
    const tNone = '0xfbnone';
    reg(ops, tNone);
    pt(ops, tNone, { wallet: 'w1', bnb: 0.4, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tNone, { wallet: 'w2', bnb: 0.3, blk: 101, ts: T0 + 2000, li: 2, price: 1.1e-8 });
    snapBuild(ops, tNone, T0 + 5000, 'snapNoAnchor');
    const tSell = '0xfbsell';
    reg(ops, tSell);
    pt(ops, tSell, { wallet: 'w1', type: 'sell', bnb: 0.6, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    snapBuild(ops, tSell, T0 + 5000, 'snapSellOnly');

    // FB4 patch 边界场景
    const p1 = '0xfbp1';
    reg(ops, p1);
    patch(ops, p1, {
        _blockBuyBnbAll: new Map([[100, 0.6], [101, 0.4]]),
        _blockFirstTsAll: new Map([[100, T0 + 1000], [101, T0 + 2000]]),
        _blockTickCountAll: new Map([[100, 2], [101, 3]]),
        _tradedBlockPrices: [
            { blockNumber: 101, ts: T0 + 2000, price: 1e-8 },
            { blockNumber: 102, ts: T0 + 3000, price: 1.2e-8 },
        ],
        firstTickAt: T0 + 500,
    });
    snapBuild(ops, p1, T0 + 6000, 'snapAnchorOffChain');
    const p2 = '0xfbp2';
    reg(ops, p2);
    patch(ops, p2, {
        _blockBuyBnbAll: new Map([[100, 0.6]]),
        _blockFirstTsAll: new Map(),
        _blockTickCountAll: new Map(),
        _tradedBlockPrices: [
            { blockNumber: 100, ts: T0 + 1000, price: 1e-8 },
            { blockNumber: 101, ts: T0 + 2000, price: 1.2e-8 },
        ],
        firstTickAt: T0 + 500,
    });
    snapBuild(ops, p2, T0 + 6000, 'snapNoFirstTs');
    const p3 = '0xfbp3';
    reg(ops, p3);
    patch(ops, p3, {
        _blockBuyBnbAll: new Map([[100, 0.6]]),
        _blockFirstTsAll: new Map([[100, T0 + 1000]]),
        _blockTickCountAll: new Map([[100, 3]]),
        _tradedBlockPrices: [{ blockNumber: 100, ts: T0 + 1000, price: 1e-8 }],
        firstTickAt: T0 + 500,
    });
    snapBuild(ops, p3, T0 + 6000, 'snapSpanNull');

    // FB4b 块 0 + null blockNumber chain（自然 ticks：null >= 0 true quirk）
    const tNC = '0xfbnullchain';
    reg(ops, tNC);
    pt(ops, tNC, { wallet: 'w1', bnb: 0.6, blk: null, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tNC, { wallet: 'w2', bnb: 0.6, blk: 0, ts: T0 + 1500, li: 2, price: 1e-8 });
    snapBuild(ops, tNC, T0 + 5000, 'snapNullChain0');
    state(ops, tNC, ['_tradedBlockPrices', '_blockBuyBnbAll', '_blockFirstTsAll', '_blockTickCountAll'], 'stateNullChain0');

    // FB4c age=0 / now<firstTs
    const p5 = '0xfbp5';
    reg(ops, p5);
    patch(ops, p5, {
        _blockBuyBnbAll: new Map([[100, 0.6]]),
        _blockFirstTsAll: new Map([[100, T0 + 5000]]),
        _blockTickCountAll: new Map([[100, 3]]),
        _tradedBlockPrices: [{ blockNumber: 100, ts: T0 + 5000, price: 1e-8 }],
        firstTickAt: T0 + 1000,
    });
    snapBuild(ops, p5, T0 + 5000, 'snapAgeZero');
    snapBuild(ops, p5, T0 + 4000, 'snapNowBeforeFirstTs');

    // FB4d span tie / all equal
    const p6 = '0xfbp6';
    reg(ops, p6);
    patch(ops, p6, {
        _blockBuyBnbAll: new Map([[100, 0.6]]),
        _blockFirstTsAll: new Map([[100, T0 + 1000]]),
        _blockTickCountAll: new Map([[100, 1]]),
        _tradedBlockPrices: [
            { blockNumber: 100, ts: T0 + 1000, price: 1e-8 },
            { blockNumber: 101, ts: T0 + 1100, price: 2e-8 },
            { blockNumber: 102, ts: T0 + 1200, price: 1e-8 },
            { blockNumber: 103, ts: T0 + 1300, price: 3e-8 },
        ],
        firstTickAt: T0 + 500,
    });
    snapBuild(ops, p6, T0 + 2000, 'snapSpanTie');
    const p7 = '0xfbp7';
    reg(ops, p7);
    patch(ops, p7, {
        _blockBuyBnbAll: new Map([[100, 0.6]]),
        _blockFirstTsAll: new Map([[100, T0 + 1000]]),
        _blockTickCountAll: new Map([[100, 1]]),
        _tradedBlockPrices: [
            { blockNumber: 100, ts: T0 + 1000, price: 1e-8 },
            { blockNumber: 101, ts: T0 + 1100, price: 1e-8 },
            { blockNumber: 102, ts: T0 + 1200, price: 1e-8 },
        ],
        firstTickAt: T0 + 500,
    });
    snapBuild(ops, p7, T0 + 2000, 'snapSpanAllEqual');

    // FB5 defer arms（binary-exact 金额）
    const armTicks = [
        { wallet: 'w1', bnb: 0.25, blk: 700, ts: T0 + 1000, li: 1, price: 1e-8 },
        { wallet: 'w2', bnb: 0.5, blk: 701, ts: T0 + 2000, li: 2, price: 1.1e-8 },
        { wallet: 'w3', bnb: 0.125, blk: 701, ts: T0 + 2100, li: 3, price: 1.1e-8 },
        { wallet: 'w4', bnb: 1.0, blk: 702, ts: T0 + 3000, li: 4, price: 1.2e-8 },
        { wallet: 'w5', type: 'sell', bnb: 0.1, blk: 703, ts: T0 + 4000, li: 5, price: 1.1e-8 },
        { wallet: 'w6', bnb: 0.125, blk: 704, ts: T0 + 5000, li: 6, price: 1.3e-8 },
    ];
    for (const [tok, mode, id] of [['0xfbdd', 'direct', 'snapArmsDirect'], ['0xfbdo', 'ordered', 'snapArmsOrdered'], ['0xfbdu', 'unordered', 'snapArmsUnordered']]) {
        reg(ops, tok);
        if (mode === 'direct') armTicks.forEach((o) => pt(ops, tok, o));
        else {
            armTicks.forEach((o) => ptDefer(ops, tok, o));
            const order = mode === 'ordered' ? armTicks.map((_, i) => i) : armTicks.map((_, i) => armTicks.length - 1 - i);
            for (const i of order) awt(ops, tok, armTicks[i]);
        }
        snapBuild(ops, tok, T0 + 11000, id);
    }

    // FB6 小数 now/firstTs 与整数对照
    for (const [tok, frac] of [['0xfbfrac', true], ['0xfbfrac_i', false]]) {
        reg(ops, tok);
        const ts = (base) => (frac ? T0 + base + 0.25 : T0 + base);
        pt(ops, tok, { wallet: 'w1', bnb: 0.6, blk: 300, ts: ts(4000), li: 1, price: 1e-8 });
        pt(ops, tok, { wallet: 'w2', bnb: 0.8, blk: 301, ts: frac ? T0 + 5000.5 : T0 + 5000, li: 2, price: 1.1e-8 });
        pt(ops, tok, { wallet: 'w3', bnb: 0.1, blk: 302, ts: frac ? T0 + 6000.5 : T0 + 6000, li: 3, price: 1.2e-8 });
        pt(ops, tok, { wallet: 'w4', type: 'sell', bnb: 0.01, blk: 302, ts: frac ? T0 + 6100.5 : T0 + 6100, li: 4, price: 1.2e-8 });
        pt(ops, tok, { wallet: 'w5', bnb: 0.05, blk: 303, ts: frac ? T0 + 6200.5 : T0 + 6200, li: 5, price: 1.3e-8 });
        snapBuild(ops, tok, frac ? T0 + 10994.25 : T0 + 10994, frac ? 'snapFracA' : 'snapIntA');
        snapBuild(ops, tok, frac ? T0 + 11000.25 : T0 + 11000, frac ? 'snapFracB' : 'snapIntB');
        if (frac) state(ops, tok, ['_blockFirstTsAll', '_blockBuyBnbAll', '_blockTickCountAll'], 'stateFrac');
    }

    return mkDef('fa-t4e-firstbigbuy-001', {
        description: 'firstBigBuySince 12 键：P13；0.5/0.8 恰线 + 负 buy 计入 buySince；仅 05/无锚/纯卖全 null；anchor 滑出链/无 firstTs/span len1 null；块 0 + null blockNumber chain 比较 quirk；age=0/now<firstTs；span tie 取先出现与全等 span1；直推/有序 defer/乱序 defer（浮点容差）；小数 now/firstTs 与整数对照 age/tps 精度',
        ops,
        notes: '每次 build 前 patch 隔离 T4d/T4f 写点字段；patch 场景直接 patchTokenState 种 `_blockBuyBnbAll/_blockFirstTsAll/_blockTickCountAll/_tradedBlockPrices/firstTickAt`；`firstBigBuy` 读点纯读。',
    });
}


// ───────────────────────── 9. fa-t4e-eqbnb-001 ─────────────────────────

function buildEqbnb001() {
    const ops = [];

    // E1 P8
    const p8 = '0xeqp8';
    reg(ops, p8);
    const p8seq = [
        ['0xs1', 'sell', 0.1, 1000, 200, 1, 1],
        ['0xb1', 'buy', 0.10000005, 1000, 200, 2, 2],
        ['0xb2', 'buy', 0.1, 1000, 200, 3, 3],
        ['0xs2', 'sell', 0.2, 500, 201, 4, 4],
        ['0xs3', 'sell', 0.2, 500, 201, 5, 5],
        ['0xb3', 'buy', 0.2, 500, 201, 6, 6],
        ['0xb4', 'buy', 0.3, 250, 202, 7, 7],
        ['0xs4', 'sell', 0.3, 250, 202, 8, 8],
    ];
    for (const [w, type, bnb, tok, blk, off, li] of p8seq) {
        pt(ops, p8, { wallet: w, type, bnb, tok, blk, ts: T0 + 1000 + off * 100, li });
    }
    snapBuild(ops, p8, T0 + 4000, 'snapP8');
    state(ops, p8, ['_sbEqBnbPairCount', '_sbEqBnbSellCount', '_sbEqBnbBlockSells', '_sbEqBnbArrivalSeq'], 'stateP8');

    // E2 P19 到达顺序
    const tN = '0xeqn';
    reg(ops, tN);
    pt(ops, tN, { wallet: 'w', type: 'sell', bnb: 0.2, blk: 300, ts: T0 + 1000, li: 1 });
    pt(ops, tN, { wallet: 'w', type: 'buy', bnb: 0.2, blk: 300, ts: T0 + 1100, li: 2 });
    snapBuild(ops, tN, T0 + 2000, 'snapPairNormal');
    const tR = '0xeqr';
    reg(ops, tR);
    pt(ops, tR, { wallet: 'w', type: 'buy', bnb: 0.2, blk: 300, ts: T0 + 1000, li: 2 });
    pt(ops, tR, { wallet: 'w', type: 'sell', bnb: 0.2, blk: 300, ts: T0 + 1100, li: 1 });
    snapBuild(ops, tR, T0 + 2000, 'snapPairBuyFirst');

    // E3 |ln| 边界
    for (const [tok, mult, id] of [
        ['0xeql1', Math.exp(1e-6), 'snapLnExactLow'],
        ['0xeql2', Math.exp(1.1e-6), 'snapLnOut'],
        ['0xeql3', Math.exp(0.9e-6), 'snapLnIn'],
        ['0xeql0', 1, 'snapLnZero'],
    ]) {
        reg(ops, tok);
        pt(ops, tok, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 400, ts: T0 + 1000, li: 1 });
        pt(ops, tok, { wallet: 'wb', type: 'buy', bnb: 0.1 * mult, blk: 400, ts: T0 + 1100, li: 2 });
        snapBuild(ops, tok, T0 + 2000, id);
    }

    // E4 每卖至多一次 / 最小 li / used
    const tM = '0xeqm';
    reg(ops, tM);
    pt(ops, tM, { wallet: 'ws1', type: 'sell', bnb: 0.1, blk: 400, ts: T0 + 1000, li: 1 });
    pt(ops, tM, { wallet: 'ws2', type: 'sell', bnb: 0.1, blk: 400, ts: T0 + 1010, li: 2 });
    pt(ops, tM, { wallet: 'wb1', type: 'buy', bnb: 0.1, blk: 400, ts: T0 + 1020, li: 3 });
    pt(ops, tM, { wallet: 'wb2', type: 'buy', bnb: 0.1, blk: 400, ts: T0 + 1030, li: 4 });
    snapBuild(ops, tM, T0 + 2000, 'snapMulti');
    state(ops, tM, ['_sbEqBnbBlockSells', '_sbEqBnbPairCount', '_sbEqBnbSellCount'], 'stateMulti');
    const tMin = '0xeqmin';
    reg(ops, tMin);
    pt(ops, tMin, { wallet: 'ws1', type: 'sell', bnb: 0.1, blk: 401, ts: T0 + 1000, li: 5 });
    pt(ops, tMin, { wallet: 'ws2', type: 'sell', bnb: 0.1, blk: 401, ts: T0 + 1010, li: 1 });
    pt(ops, tMin, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 401, ts: T0 + 1020, li: 3 });
    snapBuild(ops, tMin, T0 + 2000, 'snapMinLi');
    state(ops, tMin, ['_sbEqBnbBlockSells'], 'stateMinLi');
    const tUsed = '0xeqused';
    reg(ops, tUsed);
    pt(ops, tUsed, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 402, ts: T0 + 1000, li: 1 });
    pt(ops, tUsed, { wallet: 'wb1', type: 'buy', bnb: 0.1, blk: 402, ts: T0 + 1010, li: 2 });
    pt(ops, tUsed, { wallet: 'wb2', type: 'buy', bnb: 0.1, blk: 402, ts: T0 + 1020, li: 3 });
    snapBuild(ops, tUsed, T0 + 2000, 'snapUsed');

    // E5 跨块不配
    const tX = '0xeqxb';
    reg(ops, tX);
    pt(ops, tX, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 500, ts: T0 + 1000, li: 1 });
    pt(ops, tX, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 501, ts: T0 + 1100, li: 1 });
    snapBuild(ops, tX, T0 + 2000, 'snapCrossBlock');

    // E6 bnb<=0 不入表、不计卖单
    const tZ = '0xeqz';
    reg(ops, tZ);
    pt(ops, tZ, { wallet: 'ws', type: 'sell', bnb: 0, blk: 600, ts: T0 + 1000, li: 1 });
    pt(ops, tZ, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 600, ts: T0 + 1010, li: 2 });
    pt(ops, tZ, { wallet: 'ws', type: 'sell', bnb: -0.1, blk: 600, ts: T0 + 1020, li: 3 });
    pt(ops, tZ, { wallet: 'wb', type: 'buy', bnb: 0, blk: 600, ts: T0 + 1030, li: 4 });
    snapBuild(ops, tZ, T0 + 2000, 'snapZeroBnb');
    state(ops, tZ, ['_sbEqBnbBlockSells', '_sbEqBnbPairCount', '_sbEqBnbSellCount', '_sbEqBnbArrivalSeq'], 'stateZeroBnb');

    // E7 li null 合成到达序
    const tLA = '0xeqlia';
    reg(ops, tLA);
    pt(ops, tLA, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 700, ts: T0 + 1000, li: null });
    pt(ops, tLA, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 700, ts: T0 + 1010, li: null });
    snapBuild(ops, tLA, T0 + 2000, 'snapLiNullPair');
    state(ops, tLA, ['_sbEqBnbBlockSells', '_sbEqBnbArrivalSeq'], 'stateLiNullPair');
    const tLB = '0xeqlib';
    reg(ops, tLB);
    pt(ops, tLB, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 701, ts: T0 + 1000, li: null });
    pt(ops, tLB, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 701, ts: T0 + 1010, li: null });
    snapBuild(ops, tLB, T0 + 2000, 'snapLiNullBuyFirst');
    state(ops, tLB, ['_sbEqBnbBlockSells', '_sbEqBnbArrivalSeq'], 'stateLiNullBuyFirst');

    // E8 KEEP16 稀疏保留 17 块 / 稀疏跳块清空
    const tKeep = '0xeqkeep';
    reg(ops, tKeep);
    for (let b = 0; b <= 20; b++) pt(ops, tKeep, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: b, ts: T0 + 1000 + b * 10, li: 1 });
    snapBuild(ops, tKeep, T0 + 3000, 'snapKeepDense');
    state(ops, tKeep, ['_sbEqBnbBlockSells', '_sbEqBnbSellCount', '_sbEqBnbPairCount'], 'stateKeepDense');
    const tSparse = '0xeqsparse';
    reg(ops, tSparse);
    for (let b = 0; b <= 15; b++) pt(ops, tSparse, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: b, ts: T0 + 1000 + b * 10, li: 1 });
    pt(ops, tSparse, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 100, ts: T0 + 2000, li: 1 });
    snapBuild(ops, tSparse, T0 + 3000, 'snapKeepSparse');
    state(ops, tSparse, ['_sbEqBnbBlockSells', '_sbEqBnbSellCount'], 'stateKeepSparse');

    // E9 反向到达不回补 / chainLate 旧卖先到仍可配
    const tBack = '0xeqback';
    reg(ops, tBack);
    pt(ops, tBack, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 800, ts: T0 + 1000, li: 2 });
    pt(ops, tBack, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 800, ts: T0 + 1100, li: 1 });
    snapBuild(ops, tBack, T0 + 2000, 'snapBackfillNo');
    const tCl = '0xeqcl';
    reg(ops, tCl);
    pt(ops, tCl, { wallet: 'wb0', type: 'buy', bnb: 0.1, blk: 800, ts: T0 + 1000, li: 5 });
    pt(ops, tCl, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 799, ts: T0 + 1100, li: 1 });
    pt(ops, tCl, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 799, ts: T0 + 1200, li: 2 });
    snapBuild(ops, tCl, T0 + 2000, 'snapChainLatePair');

    // E10 defer 价格段同源
    const tDef = '0xeqdef';
    reg(ops, tDef);
    ptDefer(ops, tDef, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 900, ts: T0 + 1000, li: 1 });
    ptDefer(ops, tDef, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 900, ts: T0 + 1100, li: 2 });
    awt(ops, tDef, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 900, ts: T0 + 1000, li: 1 });
    awt(ops, tDef, { wallet: 'wb', type: 'buy', bnb: 0.1, blk: 900, ts: T0 + 1100, li: 2 });
    snapBuild(ops, tDef, T0 + 2000, 'snapDefer');

    return mkDef('fa-t4e-eqbnb-001', {
        description: 'sbEqBnb：P8（pair2/share50/|ln| 5e-7 配对 + roundtrip 键）；P19 到达序正常 1 / 先买后卖 0；|ln| 恰 1e-6 命中 1.1e-6 不配 0.9e-6 命中 1 命中；多卖多买最小 li/每卖一次/used；跨块不配；bnb<=0 不入表不计卖单；li null 合成 1e12+seq；KEEP16 密块 17 保留稀疏跳块清空；buy-first 不回补 / chainLate 旧卖先到可配；defer 价格段同源',
        ops,
        notes: 'sbEqBnb 为价格段写点（`_noteSameBlockEqBnbPair`），defer 下仍在 processTick 价格段执行；`_sbEqBnbBlockSells` 嵌套 Map→数组观察。',
    });
}

// ───────────────────────── 10. fa-t4e-roundtrip-001 ─────────────────────────

function buildRoundtrip001() {
    const ops = [];

    // R1 P9
    const p9 = '0xrtp9';
    reg(ops, p9);
    const p9seq = [
        ['0xw1', 'buy', 1000, 300, 1],
        ['0xw2', 'buy', 500, 300, 2],
        ['0xw3', 'sell', 1000, 300, 3],
        ['0xw4', 'sell', 500, 301, 4],
        ['0xw1', 'sell', 1000, 301, 5],
        ['0xw2', 'sell', 500, 302, 6],
    ];
    p9seq.forEach(([w, type, tok, blk, li]) => pt(ops, p9, { wallet: w, type, tok, blk, ts: T0 + 1000 + li * 100, li }));
    snapBuild(ops, p9, T0 + 4000, 'snapP9');
    state(ops, p9, [
        '_rtWalletBuyTok', '_rtWalletSellTok', '_rtWalletExactCount', '_rtAmtBook',
        '_rtTotalSells', '_rtExactSellCount', '_rtCrossExactSellCount', '_rtArrivalSeq', '_buyerAddresses',
    ], 'stateP9');

    // R2 toPrecision(10) 桶键形状（buy-only 桶 maxSellOrd=-Infinity）
    const tP = '0xrtp';
    reg(ops, tP);
    const toks = [1000, 500, 1e9, 1e-7, 1234567890.12, 0.000123456789];
    toks.forEach((tok, i) => pt(ops, tP, { wallet: 'w1', tok, blk: 100 + i, ts: T0 + 1000 + i * 10, li: i + 1 }));
    snapBuild(ops, tP, T0 + 5000, 'snapPrec');
    state(ops, tP, ['_rtAmtBook', '_rtTotalSells', '_rtArrivalSeq'], 'statePrec');

    // R3 block 0 合法 ord
    const tB0 = '0xrtb0';
    reg(ops, tB0);
    pt(ops, tB0, { wallet: 'w1', tok: 1000, blk: 0, ts: T0 + 1000, li: 1 });
    pt(ops, tB0, { wallet: 'w1', type: 'sell', tok: 1000, blk: 0, ts: T0 + 1100, li: 2 });
    snapBuild(ops, tB0, T0 + 2000, 'snapBlock0');
    state(ops, tB0, ['_rtAmtBook', '_rtTotalSells', '_rtExactSellCount'], 'stateBlock0');

    // R4 无 block 到达序
    const tNB = '0xrtnb';
    reg(ops, tNB);
    pt(ops, tNB, { wallet: 'w1', tok: 100, blk: null, ts: T0 + 1000, li: 1 });
    pt(ops, tNB, { wallet: 'w1', type: 'sell', tok: 100, blk: null, ts: T0 + 1100, li: 2 });
    pt(ops, tNB, { wallet: 'w2', tok: 200, blk: null, ts: T0 + 1200, li: 3 });
    pt(ops, tNB, { wallet: 'w2', type: 'sell', tok: 200, blk: null, ts: T0 + 1300, li: 4 });
    snapBuild(ops, tNB, T0 + 3000, 'snapNoBlock');
    state(ops, tNB, ['_rtArrivalSeq', '_rtAmtBook', '_rtTotalSells', '_rtExactSellCount'], 'stateNoBlock');

    // R5 defer 卖先到 → 全量重算收敛
    const tOrd = '0xrtord';
    reg(ops, tOrd);
    ptDefer(ops, tOrd, { wallet: 'w1', tok: 1000, blk: 300, ts: T0 + 1100, li: 1 });
    ptDefer(ops, tOrd, { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 1200, li: 2 });
    awt(ops, tOrd, { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 1200, li: 2 });
    awt(ops, tOrd, { wallet: 'w1', tok: 1000, blk: 300, ts: T0 + 1100, li: 1 });
    snapBuild(ops, tOrd, T0 + 3000, 'snapDeferRev');
    state(ops, tOrd, ['_rtAmtBook', '_rtExactSellCount', '_rtWalletExactCount', '_rtTotalSells'], 'stateDeferRev');
    const tOrdD = '0xrtordd';
    reg(ops, tOrdD);
    pt(ops, tOrdD, { wallet: 'w1', tok: 1000, blk: 300, ts: T0 + 1100, li: 1 });
    pt(ops, tOrdD, { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 1200, li: 2 });
    snapBuild(ops, tOrdD, T0 + 3000, 'snapDirectOrd');

    // R6 tokenAmount 0 / wallet null 跳过
    const tSkip = '0xrtskip';
    reg(ops, tSkip);
    pt(ops, tSkip, { wallet: 'w1', type: 'sell', tok: 0, blk: 300, ts: T0 + 1000, li: 1 });
    pt(ops, tSkip, { wallet: 'w2', tok: 0, blk: 300, ts: T0 + 1010, li: 2 });
    pt(ops, tSkip, { wallet: null, tok: 100, blk: 300, ts: T0 + 1020, li: 3 });
    pt(ops, tSkip, { wallet: 'w3', type: 'sell', tok: 100, blk: 300, ts: T0 + 1030, li: 4 });
    pt(ops, tSkip, { wallet: 'w4', tok: 100, blk: 300, ts: T0 + 1040, li: 5 });
    snapBuild(ops, tSkip, T0 + 2000, 'snapSkip');
    state(ops, tSkip, ['_rtAmtBook', '_rtTotalSells', '_rtExactSellCount', '_rtWalletExactCount', '_rtArrivalSeq', '_buyerAddresses'], 'stateSkip');

    // R7 pos _pwRtWave
    const tWd = '0xrtwd';
    reg(ops, tWd);
    patch(ops, tWd, {
        _positions: new Map([['p1', inertPos({ buyTime: T0 + 1200.25, buySignalAt: T0 + 1200.75 })]]),
        _lastPositionKey: 'p1',
    });
    pt(ops, tWd, { wallet: 'w1', tok: 1000, blk: 300, ts: T0 + 1500, li: 1 });
    pt(ops, tWd, { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 2000, li: 2, vt: T0 + 2200.25 });
    snapBuild(ops, tWd, T0 + 3000, 'snapWaveDirect');
    state(ops, tWd, ['_positions'], 'stateWaveDirect');

    const tWo = '0xrtwo';
    reg(ops, tWo);
    patch(ops, tWo, {
        _positions: new Map([['p1', inertPos({ buyTime: T0 + 1200.25, buySignalAt: T0 + 1200.75 })]]),
        _lastPositionKey: 'p1',
    });
    ptDefer(ops, tWo, { wallet: 'w1', tok: 1000, blk: 300, ts: T0 + 1500, li: 1 });
    ptDefer(ops, tWo, { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 2000, li: 2, vt: T0 + 2200.25 });
    awt(ops, tWo, { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 2000, li: 2, vt: T0 + 2200.25 });
    awt(ops, tWo, { wallet: 'w1', tok: 1000, blk: 300, ts: T0 + 1500, li: 1 });
    snapBuild(ops, tWo, T0 + 3000, 'snapWaveDefer');
    state(ops, tWo, ['_positions'], 'stateWaveDefer');

    const tWb = '0xrtwb';
    reg(ops, tWb);
    patch(ops, tWb, {
        _positions: new Map([['p1', inertPos({ buyTime: T0 + 1200.25, buySignalAt: T0 + 1200.25 })]]),
        _lastPositionKey: 'p1',
    });
    const wbTicks = [
        { wallet: 'w1', tok: 1000, blk: 300, ts: T0 + 1000, li: 1 },
        { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 1100, li: 2, vt: T0 + 1200.25 },
        { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 1200, li: 3, vt: T0 + 1200.5 },
        { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 1300, li: 4, vt: T0 + 11200.25 },
        { wallet: 'w1', tok: 2000, blk: 301, ts: T0 + 1400, li: 5 },
        { wallet: 'w1', type: 'sell', tok: 2000, blk: 301, ts: T0 + 1500, li: 6, vt: T0 + 11200.5 },
        { wallet: 'w1', tok: 3000, blk: 302, ts: T0 + 1600, li: 7 },
        { wallet: 'w1', type: 'sell', tok: 3000, blk: 302, ts: T0 + 1700, li: 8, vt: T0 + 1199.75 },
        { wallet: 'w1', tok: 4000, blk: 303, ts: T0 + 1800, li: 9 },
        { wallet: 'w1', type: 'sell', tok: 4000, blk: 303, ts: T0 + 8200.25, li: 10 },
    ];
    wbTicks.forEach((o) => pt(ops, tWb, o));
    snapBuild(ops, tWb, T0 + 10000, 'snapWaveBoundary');
    state(ops, tWb, ['_positions'], 'stateWaveBoundary');

    const tWm = '0xrtwm';
    reg(ops, tWm);
    const p4 = inertPos({ buyTime: T0 + 1000, buySignalAt: T0 + 1000 });
    delete p4._pwRtWaveGroups;
    patch(ops, tWm, {
        _positions: new Map([
            ['p1', inertPos({ buyTime: T0 + 1000, buySignalAt: T0 + 1000 })],
            ['p2', inertPos({ buyTime: T0 + 9000, buySignalAt: T0 + 9000 })],
            ['p3', inertPos({ buyTime: null, buySignalAt: null })],
            ['p4', p4],
        ]),
        _lastPositionKey: 'p1',
    });
    pt(ops, tWm, { wallet: 'w1', tok: 100, blk: 300, ts: T0 + 1000, li: 1 });
    pt(ops, tWm, { wallet: 'w1', type: 'sell', tok: 100, blk: 300, ts: T0 + 2000, li: 2, vt: T0 + 2000 });
    snapBuild(ops, tWm, T0 + 3000, 'snapWaveMulti');
    state(ops, tWm, ['_positions'], 'stateWaveMulti');

    // R8 卖单桶（无买）/ 买-only 到达序
    const tSell = '0xrtsell';
    reg(ops, tSell);
    pt(ops, tSell, { wallet: 'w1', type: 'sell', tok: 77, blk: 400, ts: T0 + 1000, li: 1 });
    snapBuild(ops, tSell, T0 + 2000, 'snapSellOnlyBucket');
    state(ops, tSell, ['_rtAmtBook'], 'stateSellOnlyBucket');
    const tArr = '0xrtarr';
    reg(ops, tArr);
    pt(ops, tArr, { wallet: 'w1', tok: 50, blk: null, ts: T0 + 1000, li: 1 });
    snapBuild(ops, tArr, T0 + 2000, 'snapArrivalBuyOnly');
    state(ops, tArr, ['_rtArrivalSeq', '_rtAmtBook'], 'stateArrivalBuyOnly');

    // R9 已有钱包更早 ord 覆盖 → refresh min
    const tOv = '0xrtov';
    reg(ops, tOv);
    pt(ops, tOv, { wallet: 'w1', tok: 100, blk: 101, ts: T0 + 1000, li: 1 });
    pt(ops, tOv, { wallet: 'w2', tok: 100, blk: 100, ts: T0 + 1100, li: 2 });
    pt(ops, tOv, { wallet: 'w1', tok: 100, blk: 100, ts: T0 + 1200, li: 1 });
    pt(ops, tOv, { wallet: 'w3', type: 'sell', tok: 100, blk: 102, ts: T0 + 1300, li: 1 });
    snapBuild(ops, tOv, T0 + 3000, 'snapEarlierOrd');
    state(ops, tOv, ['_rtAmtBook', '_rtExactSellCount', '_rtCrossExactSellCount'], 'stateEarlierOrd');

    return mkDef('fa-t4e-roundtrip-001', {
        pathDependent: true,
        description: '原数往返/跨地址同额：P9（wallet/sell share 100、cross 2、桶状态）；toPrecision(10) 桶键 6 形状（含 buy-only -Infinity/Infinity 编码）；block 0 ord 合法；无 block 到达序 _rtArrivalSeq；defer 卖先到全量重算收敛 vs direct；tokenAmount 0/wallet null 跳过；pos `_pwRtWave` direct vs 卖先买后 quirk；vt elapsed 边界 0/10000/>10000/-；vt 优先 timestamp；多仓/无 groups 跳过；卖-only 桶/买-only 到达序；更早 ord 覆盖 refresh min',
        ops,
        notes: '`_positions` 属 T4f，rt-wave 场景 patchTokenState 种 inert 哨兵 pos（sentinel 字段阻断非 T4e pos 写点）；T4e `_roundTripNoteTick` 写 `_pwRtWaveGroups/_pwRtWaveMax`。',
    });
}


// ───────────────────────── 11. fa-t4e-entrysmall-001 ─────────────────────────

function buildEntrysmall001() {
    const ops = [];
    const sellMany = (tok, blk, wallets, bnb, ts0, li0 = 1) => {
        wallets.forEach((w, i) => pt(ops, tok, { wallet: w, type: 'sell', bnb, blk, ts: ts0 + i, li: li0 + i }));
    };
    const wallets10 = Array.from({ length: 10 }, (_, i) => 'ws' + (i + 1));

    // ES1 P10 fresh10
    const t1 = '0xes1';
    reg(ops, t1);
    pt(ops, t1, { wallet: '0xzbuy', bnb: 0.05, blk: 399, ts: T0 + 1000, li: 1 });
    sellMany(t1, 400, wallets10, 0.02, T0 + 2001, 2);
    snapBuild(ops, t1, T0 + 3000, 'snapFresh10');
    state(ops, t1, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_entrySmallSellBundlePruneAt', '_walletFirstBuyBlock', '_blkCur'], 'stateFresh10');

    // ES2 prior3
    const t2 = '0xes2';
    reg(ops, t2);
    ['ws1', 'ws2', 'ws3'].forEach((w, i) => pt(ops, t2, { wallet: w, bnb: 0.05, blk: 399, ts: T0 + 1000 + i, li: i + 1 }));
    sellMany(t2, 400, wallets10, 0.02, T0 + 2001, 10);
    snapBuild(ops, t2, T0 + 3000, 'snapPrior3');
    state(ops, t2, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_walletFirstBuyBlock'], 'statePrior3');

    // ES3 loose5 / ES4 medfail
    const t3 = '0xes3';
    reg(ops, t3);
    sellMany(t3, 400, wallets10.slice(0, 5), 0.02, T0 + 2001, 1);
    snapBuild(ops, t3, T0 + 3000, 'snapLoose5');
    state(ops, t3, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_walletFirstBuyBlock'], 'stateLoose5');
    const t4 = '0xes4';
    reg(ops, t4);
    sellMany(t4, 400, wallets10.slice(0, 5), 0.06, T0 + 2001, 1);
    snapBuild(ops, t4, T0 + 3000, 'snapMedFail');
    state(ops, t4, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks'], 'stateMedFail');

    // ES5 empty
    const t5 = '0xes5';
    reg(ops, t5);
    snapBuild(ops, t5, T0 + 3000, 'snapEmpty');
    state(ops, t5, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_entrySmallSellBundlePruneAt', '_walletFirstBuyBlock'], 'stateEmpty');

    // ES6 bnb=0 gate
    const t6 = '0xes6';
    reg(ops, t6);
    pt(ops, t6, { wallet: 'w1', type: 'sell', bnb: 0, blk: 400, ts: T0 + 1000, li: 1 });
    pt(ops, t6, { wallet: 'w2', bnb: 0, blk: 400, ts: T0 + 1100, li: 2 });
    snapBuild(ops, t6, T0 + 2000, 'snapBnb0');
    state(ops, t6, ['_entrySmallSellBlocks', '_walletFirstBuyBlock', '_blkCur'], 'stateBnb0');

    // ES7 block missing
    const t7 = '0xes7';
    reg(ops, t7);
    pt(ops, t7, { wallet: 'w1', type: 'sell', bnb: 0.02, blk: null, ts: T0 + 1000, li: 1 });
    pt(ops, t7, { wallet: 'w2', bnb: 0.05, blk: null, ts: T0 + 1100, li: 2 });
    pt(ops, t7, { wallet: 'w1', type: 'sell', bnb: 0.02, blk: null, ts: T0 + 1200, li: 3 });
    snapBuild(ops, t7, T0 + 2000, 'snapBlockNull');
    state(ops, t7, ['_entrySmallSellBlocks', '_walletFirstBuyBlock', '_blkCur'], 'stateBlockNull');

    // ES8 边界金额
    for (const [tok, bnb, id, sid] of [
        ['0xesB1', 0.0149, 'snapB0149', 'stateB1'],
        ['0xesB2', 0.015, 'snapB015', 'stateB2'],
        ['0xesB3', 0.15, 'snapB15', 'stateB3'],
        ['0xesB4', 0.150000001, 'snapB150000001', 'stateB4'],
        ['0xesB5', 0.150000002, 'snapB150000002', 'stateB5'],
    ]) {
        reg(ops, tok);
        sellMany(tok, 400, wallets10, bnb, T0 + 2001, 1);
        snapBuild(ops, tok, T0 + 3000, id);
        state(ops, tok, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks'], sid);
    }

    // ES9 同钱包累计跨线/掉线
    const tC = '0xesC';
    reg(ops, tC);
    sellMany(tC, 400, wallets10, 0.01, T0 + 2001, 1);
    snapBuild(ops, tC, T0 + 3000, 'snapCum0');
    sellMany(tC, 400, wallets10, 0.01, T0 + 3001, 20);
    snapBuild(ops, tC, T0 + 4000, 'snapCum10');
    state(ops, tC, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_entrySmallSellBundlePruneAt'], 'stateCum10');
    pt(ops, tC, { wallet: 'ws1', type: 'sell', bnb: 0.14, blk: 400, ts: T0 + 4000, li: 50 });
    snapBuild(ops, tC, T0 + 5000, 'snapCum9');
    state(ops, tC, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks'], 'stateCum9');

    // ES10 prior 边界 / 同块前买
    const tP2 = '0xesP2';
    reg(ops, tP2);
    ['ws1', 'ws2'].forEach((w, i) => pt(ops, tP2, { wallet: w, bnb: 0.05, blk: 399, ts: T0 + 1000 + i, li: i + 1 }));
    sellMany(tP2, 400, wallets10, 0.02, T0 + 2001, 5);
    snapBuild(ops, tP2, T0 + 3000, 'snapPrior20pct');
    const tP3 = '0xesP3';
    reg(ops, tP3);
    ['ws1', 'ws2', 'ws3'].forEach((w, i) => pt(ops, tP3, { wallet: w, bnb: 0.05, blk: 399, ts: T0 + 1000 + i, li: i + 1 }));
    sellMany(tP3, 400, wallets10, 0.02, T0 + 2001, 5);
    snapBuild(ops, tP3, T0 + 3000, 'snapPrior30pct');
    const tP0 = '0xesP0';
    reg(ops, tP0);
    pt(ops, tP0, { wallet: 'ws1', bnb: 0.05, blk: 400, ts: T0 + 1500, li: 1 });
    sellMany(tP0, 400, wallets10, 0.02, T0 + 2001, 2);
    snapBuild(ops, tP0, T0 + 3000, 'snapSameBlockBuyFirst');
    state(ops, tP0, ['_walletFirstBuyBlock'], 'stateSameBlockBuyFirst');
    const tP0b = '0xesP0b';
    reg(ops, tP0b);
    sellMany(tP0b, 400, wallets10, 0.02, T0 + 2001, 1);
    pt(ops, tP0b, { wallet: 'ws1', bnb: 0.05, blk: 400, ts: T0 + 3000, li: 20 });
    snapBuild(ops, tP0b, T0 + 4000, 'snapSameBlockSellThenBuy');
    state(ops, tP0b, ['_walletFirstBuyBlock'], 'stateSameBlockSellThenBuy');

    // ES10b 后块买不算前买 / 多事件取 cur 块
    const tLater = '0xesLater';
    reg(ops, tLater);
    sellMany(tLater, 400, wallets10, 0.02, T0 + 2001, 1);
    snapBuild(ops, tLater, T0 + 3000, 'snapBeforeLater');
    pt(ops, tLater, { wallet: 'ws1', bnb: 0.05, blk: 401, ts: T0 + 4000, li: 30 });
    snapBuild(ops, tLater, T0 + 5000, 'snapAfterLater');
    state(ops, tLater, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_walletFirstBuyBlock'], 'stateLater');

    const tMinB = '0xesMinBlk';
    reg(ops, tMinB);
    pt(ops, tMinB, { wallet: 'ws1', bnb: 0.05, blk: 401, ts: T0 + 1000, li: 1 });
    pt(ops, tMinB, { wallet: 'ws1', bnb: 0.05, blk: 400, ts: T0 + 1100, li: 2 });
    state(ops, tMinB, ['_walletFirstBuyBlock'], 'stateMinBlk');

    // ES11 loose05 边界
    const tL80 = '0xesL80';
    reg(ops, tL80);
    pt(ops, tL80, { wallet: 'ws1', bnb: 0.05, blk: 399, ts: T0 + 1000, li: 1 });
    sellMany(tL80, 400, wallets10.slice(0, 5), 0.02, T0 + 2001, 2);
    snapBuild(ops, tL80, T0 + 3000, 'snapLoose80');
    const tL60 = '0xesL60';
    reg(ops, tL60);
    ['ws1', 'ws2'].forEach((w, i) => pt(ops, tL60, { wallet: w, bnb: 0.05, blk: 399, ts: T0 + 1000 + i, li: i + 1 }));
    sellMany(tL60, 400, wallets10.slice(0, 5), 0.02, T0 + 2001, 5);
    snapBuild(ops, tL60, T0 + 3000, 'snapLoose60');
    const tMed = '0xesLmed';
    reg(ops, tMed);
    sellMany(tMed, 400, wallets10.slice(0, 5), 0.055, T0 + 2001, 1);
    snapBuild(ops, tMed, T0 + 3000, 'snapMed055');
    const tMed2 = '0xesLmed2';
    reg(ops, tMed2);
    sellMany(tMed2, 400, wallets10.slice(0, 5), 0.0550001, T0 + 2001, 1);
    snapBuild(ops, tMed2, T0 + 3000, 'snapMed0550001');
    const tBE = '0xesLbuyEq';
    reg(ops, tBE);
    pt(ops, tBE, { wallet: 'wbuy', bnb: 0.1, blk: 400, ts: T0 + 1500, li: 1 });
    sellMany(tBE, 400, wallets10.slice(0, 5), 0.02, T0 + 2001, 2);
    snapBuild(ops, tBE, T0 + 3000, 'snapLooseBuyEq');
    const tBG = '0xesLbuyGt';
    reg(ops, tBG);
    pt(ops, tBG, { wallet: 'wbuy', bnb: 0.09, blk: 400, ts: T0 + 1500, li: 1 });
    sellMany(tBG, 400, wallets10.slice(0, 5), 0.02, T0 + 2001, 2);
    snapBuild(ops, tBG, T0 + 3000, 'snapLooseBuyGt');

    // ES12 ts min 更新
    const tTs = '0xesMinTs';
    reg(ops, tTs);
    pt(ops, tTs, { wallet: 'w1', type: 'sell', bnb: 0.02, blk: 400, ts: T0 + 3000, li: 1 });
    pt(ops, tTs, { wallet: 'w2', type: 'sell', bnb: 0.02, blk: 400, ts: T0 + 2000, li: 2 });
    snapBuild(ops, tTs, T0 + 5000, 'snapTsMin');
    state(ops, tTs, ['_entrySmallSellBlocks', '_entrySmallSellBundlePruneAt'], 'stateTsMin');

    // ES13 defer 直推/有序/无序（写点状态）
    const defRows = wallets10.map((w, i) => ({ wallet: w, type: 'sell', bnb: 0.02, blk: 400, ts: T0 + 2001 + i, li: i + 1 }));
    const tDef = '0xesDef';
    reg(ops, tDef);
    defRows.forEach((o) => pt(ops, tDef, o));
    snapBuild(ops, tDef, T0 + 3000, 'snapDefDirect');
    state(ops, tDef, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_entrySmallSellBundlePruneAt'], 'stateDefDirect');
    const tDefO = '0xesDefO';
    reg(ops, tDefO);
    defRows.forEach((o) => ptDefer(ops, tDefO, o));
    defRows.forEach((o) => awt(ops, tDefO, o));
    snapBuild(ops, tDefO, T0 + 3000, 'snapDefOrdered');
    const tDefR = '0xesDefRev';
    reg(ops, tDefR);
    defRows.forEach((o) => ptDefer(ops, tDefR, o));
    [...defRows].reverse().forEach((o) => awt(ops, tDefR, o));
    snapBuild(ops, tDefR, T0 + 3000, 'snapDefReverse');
    state(ops, tDefR, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_entrySmallSellBundlePruneAt'], 'stateDefReverse');

    return mkDef('fa-t4e-entrysmall-001', {
        pathDependent: true,
        description: 'entrySmallSell 事件写点 + curBlockSellBundleDump：P10 fresh10/prior3/loose5/medfail/empty；bnb=0 门；block 缺失不记；0.0149/0.015/0.15/0.15+1e-9/0.15+2e-9 边界；同钱包累计跨线 10/掉线 9 与 candidate 加删；前买 20% 恰线 / 30% 拒；同块先买后卖保守算前买；后块买不算前买；walletFirstBuyBlock min；loose noPrior 80%/60%、median .055/.0550001、sellBnb>buyBnb 严格；e.ts min；直推/有序 defer/无序 defer（pruneAt 首卖到达 ts 差异）',
        ops,
        notes: '`_entrySmallSellBundleFactors` reader 与两键归 T4f，本 fixture 不调用/不验收；本片只验写点状态（四字段）+ `curBlockSellBundleDump`。',
    });
}

// ───────────────────────── 12. fa-t4e-entrysmall-prune-order-001 ─────────────────────────

function buildEntrysmallPruneOrder001() {
    const ops = [];

    // P1 30s 节流
    const t30 = '0xepr30';
    reg(ops, t30);
    pt(ops, t30, { wallet: 'w1', type: 'sell', bnb: 0.02, blk: 10, ts: T0 + 1000, li: 1 });
    pt(ops, t30, { wallet: 'w2', type: 'sell', bnb: 0.02, blk: 11, ts: T0 + 30999, li: 2 });
    pt(ops, t30, { wallet: 'w3', type: 'sell', bnb: 0.02, blk: 12, ts: T0 + 31000, li: 3 });
    snapBuild(ops, t30, T0 + 40000, 'snap30s');
    state(ops, t30, ['_entrySmallSellBlocks', '_entrySmallSellBundlePruneAt'], 'state30s');

    // P2 direct / P3 ordered / P4 unordered (66 blocks)
    const rows = [];
    for (let i = 1; i <= 65; i++) rows.push({ wallet: 'w' + i, type: 'sell', bnb: 0.02, blk: i, ts: T0 + 1000 + i * 100, li: i });
    rows.push({ wallet: 'w0', type: 'sell', bnb: 0.02, blk: 66, ts: T0 + 200000, li: 66 });
    for (const [tok, mode, id, sid] of [
        ['0xepr64', 'direct', 'snapPrune64', 'statePrune64'],
        ['0xepr64o', 'ordered', 'snapPrune64Ordered', 'statePrune64Ordered'],
        ['0xepr64u', 'oldLast', 'snapPrune64Unordered', 'statePrune64Unordered'],
    ]) {
        reg(ops, tok);
        if (mode === 'direct') rows.forEach((o) => pt(ops, tok, o));
        else {
            rows.forEach((o) => ptDefer(ops, tok, o));
            const order = mode === 'ordered' ? rows.map((_, i) => i) : [rows.length - 1, ...rows.slice(0, rows.length - 1).map((_, i) => i)];
            for (const i of order) awt(ops, tok, rows[i]);
        }
        snapBuild(ops, tok, T0 + 210000, id);
        state(ops, tok, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_entrySmallSellBundlePruneAt'], sid);
    }

    // P5 candidate 被 prune / P6 节流不 prune
    const mkCand = (tok) => {
        reg(ops, tok);
        let li = 0;
        for (let i = 1; i <= 64; i++) pt(ops, tok, { wallet: 'w' + i, type: 'sell', bnb: 0.02, blk: i, ts: T0 + 1000 + i * 100, li: ++li });
        for (let j = 1; j <= 10; j++) pt(ops, tok, { wallet: 'a' + j, type: 'sell', bnb: 0.02, blk: 100, ts: T0 + 8000 + j, li: ++li });
    };
    const tCand = '0xeprcand';
    mkCand(tCand);
    pt(ops, tCand, { wallet: 'w99', type: 'sell', bnb: 0.02, blk: 101, ts: T0 + 150000, li: 500 });
    snapBuild(ops, tCand, T0 + 160000, 'snapCandPruned');
    state(ops, tCand, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_entrySmallSellBundlePruneAt'], 'stateCandPruned');
    const tCand2 = '0xeprcand2';
    mkCand(tCand2);
    pt(ops, tCand2, { wallet: 'w99', type: 'sell', bnb: 0.02, blk: 101, ts: T0 + 8100, li: 500 });
    snapBuild(ops, tCand2, T0 + 9000, 'snapCandNoPrune');
    state(ops, tCand2, ['_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks', '_entrySmallSellBundlePruneAt'], 'stateCandNoPrune');

    // P7 ent.ts min 更新
    const tMin = '0xeprmin';
    reg(ops, tMin);
    pt(ops, tMin, { wallet: 'w1', type: 'sell', bnb: 0.02, blk: 10, ts: T0 + 150000, li: 1 });
    pt(ops, tMin, { wallet: 'w2', type: 'sell', bnb: 0.02, blk: 11, ts: T0 + 1000, li: 2 });
    pt(ops, tMin, { wallet: 'w3', type: 'sell', bnb: 0.02, blk: 12, ts: T0 + 180000, li: 3 });
    snapBuild(ops, tMin, T0 + 190000, 'snapTsMin');
    state(ops, tMin, ['_entrySmallSellBlocks', '_entrySmallSellBundlePruneAt'], 'stateTsMin');

    return mkDef('fa-t4e-entrysmall-prune-order-001', {
        pathDependent: true,
        description: 'entrySmallSell prune 顺序依赖：30s 节流（未到 30s 不扫 / 恰 30s 扫）；66 块 direct/ordered 剪到 [66]；unordered 旧 ts 后到不触发剪（66 块全留）且 pruneAt=首卖到达 ts；candidate 随块被删；节流不剪时 candidate 保留；乱序旧卖使 ent.ts 取 min',
        ops,
        notes: '每 arm 逐臂录 JS 期望（prune 依赖到达 ts 序，不得断言无序收敛）；写点状态字段 `_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_entrySmallSellBundlePruneAt`。',
    });
}

// ───────────────────────── 13. fa-t4e-equalbundle-001 ─────────────────────────

function buildEqualbundle001() {
    const ops = [];
    const ROUTER = '0x1de460f363af910f51726def188f9004276bf4bc';
    const stFields = ['_pendingBundleBlock', '_maxEqualBundleWallets'];
    const wallets8 = Array.from({ length: 8 }, (_, i) => '0xw' + (i + 1));

    // Q1 P11
    const q1 = '0xeqb11';
    reg(ops, q1);
    wallets8.forEach((w, i) => pt(ops, q1, { wallet: w, bnb: 0.02, blk: 500, ts: T0 + 1000 + i, li: i + 1 }));
    state(ops, q1, stFields, 'stPending500');
    pt(ops, q1, { wallet: '0xw9', bnb: 0.05, blk: 501, ts: T0 + 2000, li: 9 });
    state(ops, q1, stFields, 'stSettled501');

    // Q2 blockNumber 0 falsy
    const q2 = '0xeqb0';
    reg(ops, q2);
    wallets8.forEach((w, i) => pt(ops, q2, { wallet: w, bnb: 0.02, blk: 0, ts: T0 + 1000 + i, li: i + 1 }));
    state(ops, q2, stFields, 'stBlock0');

    // Q3 dust / toFixed(4) 桶 / 负/零跳过
    const q3 = '0xeqbuck';
    reg(ops, q3);
    const buck = [
        ['0xw1', 0.02], ['0xw2', 0.02001], ['0xw3', 0.0099], ['0xw4', 0.01],
        ['0xw5', 0.02499], ['0xw6', 0.0250001], ['0xw7', 0], ['0xw8', -0.5],
    ];
    buck.forEach(([w, bnb], i) => pt(ops, q3, { wallet: w, bnb, blk: 600, ts: T0 + 1000 + i, li: i + 1 }));
    state(ops, q3, stFields, 'stBucketPending');
    pt(ops, q3, { wallet: '0xw9', bnb: 0.05, blk: 601, ts: T0 + 2000, li: 20 });
    state(ops, q3, stFields, 'stBucketSettled');

    // Q4 聚合路由排除（大小写）
    const q4 = '0xeqrouter';
    reg(ops, q4);
    for (let i = 0; i < 8; i++) pt(ops, q4, { wallet: i % 2 === 0 ? ROUTER : ROUTER.toUpperCase(), bnb: 0.02, blk: 700, ts: T0 + 1000 + i, li: i + 1 });
    pt(ops, q4, { wallet: '0xnormal1', bnb: 0.02, blk: 700, ts: T0 + 1100, li: 10 });
    pt(ops, q4, { wallet: '0xw2', bnb: 0.05, blk: 701, ts: T0 + 2000, li: 11 });
    state(ops, q4, stFields, 'stRouter');

    // Q5 钱包大小写同桶
    const q5 = '0xeqcase';
    reg(ops, q5);
    pt(ops, q5, { wallet: '0xAbC', bnb: 0.02, blk: 800, ts: T0 + 1000, li: 1 });
    pt(ops, q5, { wallet: '0xabc', bnb: 0.02, blk: 800, ts: T0 + 1010, li: 2 });
    state(ops, q5, stFields, 'stCasePending');
    pt(ops, q5, { wallet: '0xdef', bnb: 0.05, blk: 801, ts: T0 + 2000, li: 3 });
    state(ops, q5, stFields, 'stCaseSettled');

    // Q6 P18 直推/链序/乱序/逆序
    const eqTicks = wallets8.map((w, i) => ({ wallet: w, bnb: 0.02, blk: 500, ts: T0 + 1000 + i, li: i + 1 }));
    eqTicks.push({ wallet: '0xw9', bnb: 0.05, blk: 501, ts: T0 + 2000, li: 9 });
    for (const [tok, mode, sid] of [
        ['0xeqdd', 'direct', 'stEqDirect'],
        ['0xeqdc', 'chain', 'stEqChain'],
        ['0xeqds', 'shuffle', 'stEqShuffle'],
        ['0xeqdr', 'reverse', 'stEqReverse'],
    ]) {
        reg(ops, tok);
        if (mode === 'direct') eqTicks.forEach((o) => pt(ops, tok, o));
        else {
            eqTicks.forEach((o) => ptDefer(ops, tok, o));
            const order = mode === 'chain' ? eqTicks.map((_, i) => i)
                : mode === 'shuffle' ? [8, 0, 1, 2, 3, 4, 5, 6, 7]
                : eqTicks.map((_, i) => eqTicks.length - 1 - i);
            for (const i of order) awt(ops, tok, eqTicks[i]);
        }
        state(ops, tok, stFields, sid);
    }

    return mkDef('fa-t4e-equalbundle-001', {
        pathDependent: true,
        description: 'equalBundle 状态：P11 8 钱包同块 0.02 pending/max→块切换结算 8；blockNumber 0 falsy 跳过；尘 0.0099 跳/0.01 入；toFixed(4) 桶 0.02001→0.0200、0.02499→0.0250；路由地址（含大写）排除；钱包 lowercase 同桶；直推/链序=8 vs 乱序/逆序=1（pending 块被切碎不结算 quirk）',
        ops,
        notes: '`_maxEqualBundleWallets` 与 `_pendingBundleBlock` 属 T4e 写点（T4f 卖臂/清零读）；状态观察不依赖 T4d/T4f 写。',
    });
}


// ───────────────────────── 14. fa-t4e-misc-001 ─────────────────────────

function buildMisc001() {
    const ops = [];
    const bp3Cfg = cfg({ bundlePumpMinWallets: 3 });
    newFa(ops, 'bp3', bp3Cfg);
    ops.push({ op: 'useInstance', instance: 'default' });

    // M1 blockGapLe1
    const tGap = '0xgap15';
    reg(ops, tGap);
    const blks = [100];
    for (let i = 1; i <= 11; i++) blks.push(blks[blks.length - 1] + 5);
    for (let i = 1; i <= 6; i++) blks.push(blks[blks.length - 1] + 1);
    blks.forEach((b, i) => pt(ops, tGap, { wallet: 'w', bnb: 0.05, blk: b, ts: T0 + 1000 + i * 100, li: i + 1 }));
    snapBuild(ops, tGap, T0 + 20000, 'snapGap15');
    state(ops, tGap, ['_blockGapRing'], 'stateGap15');

    const tGapP = '0xgapP';
    reg(ops, tGapP);
    const gapCases = [
        [[], 'snapGapEmpty'],
        [[1], 'snapGapLen1'],
        [[0, 1, 4, 1], 'snapGapMix'],
        [[5, 5, 5, 5, ...Array(16).fill(1)], 'snapGapWin16'],
    ];
    for (const [ring, id] of gapCases) {
        snapBuild(ops, tGapP, T0 + 1000, id, { _blockGapRing: ring });
    }
    const tGapN = '0xgapneg';
    reg(ops, tGapN);
    pt(ops, tGapN, { wallet: 'w', bnb: 0.05, blk: 200, ts: T0 + 1000, li: 1 });
    pt(ops, tGapN, { wallet: 'w', bnb: 0.05, blk: 150, ts: T0 + 1100, li: 2 });
    pt(ops, tGapN, { wallet: 'w', bnb: 0.05, blk: 151, ts: T0 + 1200, li: 3 });
    snapBuild(ops, tGapN, T0 + 2000, 'snapGapNeg');
    state(ops, tGapN, ['_blockGapRing'], 'stateGapNeg');

    // M2 blockLiquidity
    const tLiq = '0xliq7';
    reg(ops, tLiq);
    const p7seq = [
        ['0xw1', 'buy', 0.2, 100, 1000, 1],
        ['0xw2', 'sell', 0.2, 100, 1100, 2],
        ['0xw1', 'buy', 0.50004, 101, 2000, 3],
        ['0xw3', 'sell', 0.49996, 101, 2100, 4],
        ['0xw1', 'buy', 0.8, 102, 3000, 5],
        ['0xw4', 'sell', 0.3, 102, 3100, 6],
        ['0xw5', 'sell', 0.1, 102, 3200, 7],
        [null, 'sell', 0.5, 103, 4000, 8],
        ['0xw6', 'sell', 0.25, 103, 4100, 9],
        ['0xw1', 'buy', 0.1, 104, 5000, 10],
    ];
    p7seq.forEach(([w, type, bnb, blk, ts, li]) => pt(ops, tLiq, { wallet: w, type, bnb, blk, ts: T0 + ts, li }));
    snapBuild(ops, tLiq, T0 + 5500, 'snapP7');
    state(ops, tLiq, ['_blockLiqMap', '_sellBlockMap'], 'stateP7');
    const tL1 = '0xliq1';
    reg(ops, tL1);
    pt(ops, tL1, { wallet: 'w1', bnb: 0.2, blk: 100, ts: T0 + 1000, li: 1 });
    snapBuild(ops, tL1, T0 + 2000, 'snapLiq1');
    state(ops, tL1, ['_blockLiqMap'], 'stateLiq1');
    const tL0 = '0xliq0';
    reg(ops, tL0);
    pt(ops, tL0, { wallet: 'w1', bnb: 0.2, blk: 0, ts: T0 + 1000, li: 1 });
    snapBuild(ops, tL0, T0 + 2000, 'snapLiqBlock0');
    state(ops, tL0, ['_blockLiqMap'], 'stateLiqBlock0');
    const tLE = '0xliqE';
    reg(ops, tLE);
    snapBuild(ops, tLE, T0 + 1000, 'snapLiqEmpty');
    const tLCV = '0xliqCV';
    reg(ops, tLCV);
    patch(ops, tLCV, { _blockLiqMap: new Map([[100, 1], [101, 0.4]]) });
    snapBuild(ops, tLCV, T0 + 1000, 'snapLiqCV');

    // M3 singleSeller
    const tSS1 = '0xss1';
    reg(ops, tSS1);
    pt(ops, tSS1, { wallet: null, type: 'sell', bnb: 0.5, blk: 100, ts: T0 + 1000, li: 1 });
    pt(ops, tSS1, { wallet: 'w1', type: 'sell', bnb: 0.25, blk: 101, ts: T0 + 1100, li: 2 });
    snapBuild(ops, tSS1, T0 + 2000, 'snapSell1');
    state(ops, tSS1, ['_sellBlockMap'], 'stateSell1');
    const tSSC = '0xsscase';
    reg(ops, tSSC);
    pt(ops, tSSC, { wallet: '0xAbC', type: 'sell', bnb: 0.2, blk: 200, ts: T0 + 1000, li: 1 });
    pt(ops, tSSC, { wallet: '0xabc', type: 'sell', bnb: 0.3, blk: 200, ts: T0 + 1100, li: 2 });
    snapBuild(ops, tSSC, T0 + 2000, 'snapSellCase');
    state(ops, tSSC, ['_sellBlockMap'], 'stateSellCase');
    const tSS2 = '0xss2';
    reg(ops, tSS2);
    pt(ops, tSS2, { wallet: 'w1', type: 'sell', bnb: 0.2, blk: 100, ts: T0 + 1000, li: 1 });
    pt(ops, tSS2, { wallet: 'w2', type: 'sell', bnb: 0.3, blk: 100, ts: T0 + 1100, li: 2 });
    pt(ops, tSS2, { wallet: 'w3', type: 'sell', bnb: 0.4, blk: 101, ts: T0 + 1200, li: 3 });
    snapBuild(ops, tSS2, T0 + 2000, 'snapSell2');
    const tSSZ = '0xsszero';
    reg(ops, tSSZ);
    pt(ops, tSSZ, { wallet: 'w4', type: 'sell', bnb: 0, blk: 102, ts: T0 + 1000, li: 1 });
    pt(ops, tSSZ, { wallet: 'w5', type: 'sell', bnb: 0.5, blk: 102, ts: T0 + 1100, li: 2 });
    pt(ops, tSSZ, { wallet: 'w6', type: 'sell', bnb: 0.7, blk: null, ts: T0 + 1200, li: 3 });
    pt(ops, tSSZ, { wallet: 'w7', type: 'sell', bnb: 0.3, blk: 0, ts: T0 + 1300, li: 4 });
    snapBuild(ops, tSSZ, T0 + 2000, 'snapSellZero');
    state(ops, tSSZ, ['_sellBlockMap'], 'stateSellZero');

    // M4 entryBundle
    const tEB = '0xeb1';
    reg(ops, tEB);
    patch(ops, tEB, { _bundleCountingSince: T0 + 500 });
    let li = 0;
    for (let i = 1; i <= 5; i++) pt(ops, tEB, { wallet: 'w' + i, bnb: 0.05, blk: 100, ts: T0 + 1000, li: ++li });
    pt(ops, tEB, { wallet: 'wcl', bnb: 0.01, blk: 101, ts: T0 + 2000, li: ++li });
    for (let i = 1; i <= 5; i++) pt(ops, tEB, { wallet: 'v' + i, bnb: 0.05, blk: 102, ts: T0 + 3000, li: ++li });
    pt(ops, tEB, { wallet: 'wcl', bnb: 0.01, blk: 103, ts: T0 + 4000, li: ++li });
    snapBuild(ops, tEB, T0 + 5000, 'snapEB');
    state(ops, tEB, ['_bundleBlocks', '_bundleClusterTs', '_entryBundlePairMinGapSec', '_entryBundleBuyClusters', '_bundleCountingSince'], 'stateEB');

    const tEB2 = '0xeb2';
    reg(ops, tEB2);
    patch(ops, tEB2, { _bundleCountingSince: T0 + 500 });
    li = 0;
    for (let i = 1; i <= 4; i++) pt(ops, tEB2, { wallet: 'a' + i, bnb: 0.08, blk: 100, ts: T0 + 1000, li: ++li });
    pt(ops, tEB2, { wallet: 'z', bnb: 0.01, blk: 101, ts: T0 + 2000, li: ++li });
    snapBuild(ops, tEB2, T0 + 3000, 'snapEBWallets4');
    const tEB3 = '0xeb3';
    reg(ops, tEB3);
    patch(ops, tEB3, { _bundleCountingSince: T0 + 500 });
    li = 0;
    for (let i = 1; i <= 5; i++) pt(ops, tEB3, { wallet: 'a' + i, bnb: 0.03, blk: 100, ts: T0 + 1000, li: ++li });
    pt(ops, tEB3, { wallet: 'z', bnb: 0.01, blk: 101, ts: T0 + 2000, li: ++li });
    snapBuild(ops, tEB3, T0 + 3000, 'snapEBTotalLow');
    const tEBS = '0xebsince';
    reg(ops, tEBS);
    patch(ops, tEBS, { _bundleCountingSince: T0 + 1500 });
    li = 0;
    for (let i = 1; i <= 5; i++) pt(ops, tEBS, { wallet: 'a' + i, bnb: 0.05, blk: 100, ts: T0 + 1000, li: ++li });
    pt(ops, tEBS, { wallet: 'z', bnb: 0.01, blk: 101, ts: T0 + 1500, li: ++li });
    for (let i = 1; i <= 5; i++) pt(ops, tEBS, { wallet: 'b' + i, bnb: 0.05, blk: 102, ts: T0 + 2000, li: ++li });
    pt(ops, tEBS, { wallet: 'z', bnb: 0.01, blk: 103, ts: T0 + 2500, li: ++li });
    snapBuild(ops, tEBS, T0 + 3000, 'snapEBSince');
    state(ops, tEBS, ['_bundleClusterTs', '_entryBundleBuyClusters'], 'stateEBSince');
    const tEBE = '0xebeq';
    reg(ops, tEBE);
    patch(ops, tEBE, { _bundleCountingSince: T0 + 1000 });
    li = 0;
    for (let i = 1; i <= 5; i++) pt(ops, tEBE, { wallet: 'a' + i, bnb: 0.05, blk: 100, ts: T0 + 1000, li: ++li });
    pt(ops, tEBE, { wallet: 'z', bnb: 0.01, blk: 101, ts: T0 + 1500, li: ++li });
    snapBuild(ops, tEBE, T0 + 2000, 'snapEBEqualSince');

    // bp3 实例覆盖 bundlePumpMinWallets=3
    const tBP = '0xebbp3';
    reg(ops, tBP, {}, 'bp3');
    patch(ops, tBP, { _bundleCountingSince: T0 + 500 }, 'bp3');
    li = 0;
    for (let i = 1; i <= 3; i++) pt(ops, tBP, { wallet: 'a' + i, bnb: 0.08, blk: 100, ts: T0 + 1000, li: ++li }, 'bp3');
    pt(ops, tBP, { wallet: 'z', bnb: 0.01, blk: 101, ts: T0 + 2000, li: ++li }, 'bp3');
    snapBuild(ops, tBP, T0 + 3000, 'snapEBbp3', undefined, 'bp3');

    // defer 晚到钱包段补计（closed block wallets 后续补齐）
    const tEBD = '0xebdf';
    reg(ops, tEBD);
    patch(ops, tEBD, { _bundleCountingSince: T0 + 500 });
    const ebD = [];
    for (let i = 1; i <= 5; i++) ebD.push({ wallet: 'a' + i, bnb: 0.05, blk: 100, ts: T0 + 1000, li: i });
    ebD.push({ wallet: 'z', bnb: 0.01, blk: 101, ts: T0 + 2000, li: 6 });
    ebD.forEach((o) => ptDefer(ops, tEBD, o));
    const order = [5, 0, 1, 2, 3, 4];
    for (const i of order) awt(ops, tEBD, ebD[i]);
    snapBuild(ops, tEBD, T0 + 3000, 'snapEBDeferLate');
    state(ops, tEBD, ['_bundleBlocks', '_entryBundleBuyClusters', '_bundleClusterTs'], 'stateEBDeferLate');

    // 64 簇 ts 上限 shift / minGap
    const tCap = '0xebcap';
    reg(ops, tCap);
    const arr64 = [];
    for (let i = 1; i <= 64; i++) arr64.push(T0 + i * 1000);
    patch(ops, tCap, {
        _bundleClusterTs: arr64,
        _entryBundleBuyClusters: 64,
        _entryBundlePairMinGapSec: 1,
        _bundleBlocks: new Map([[500, { firstTs: T0 + 100000, wallets: new Set(['w1', 'w2', 'w3', 'w4', 'w5']), total: 0.25, counted: false }]]),
        _bundleMaxBuyBlock: 500,
        _bundleCountingSince: T0 + 500,
    });
    pt(ops, tCap, { wallet: 'w9', bnb: 0.01, blk: 501, ts: T0 + 101000, li: 1 });
    snapBuild(ops, tCap, T0 + 102000, 'snapEBCap64');
    state(ops, tCap, ['_bundleClusterTs', '_entryBundlePairMinGapSec', '_entryBundleBuyClusters', '_bundleBlocks'], 'stateEBCap64');

    // minGap 更新（插入中间）
    const tMin = '0xebmin';
    reg(ops, tMin);
    patch(ops, tMin, {
        _bundleClusterTs: [T0 + 5000, T0 + 12000],
        _entryBundleBuyClusters: 2,
        _entryBundlePairMinGapSec: 7,
        _bundleBlocks: new Map([[100, { firstTs: T0 + 8000, wallets: new Set(['w1', 'w2', 'w3', 'w4', 'w5']), total: 0.25, counted: false }]]),
        _bundleMaxBuyBlock: 100,
        _bundleCountingSince: T0 + 500,
    });
    pt(ops, tMin, { wallet: 'w9', bnb: 0.01, blk: 101, ts: T0 + 9000, li: 1 });
    snapBuild(ops, tMin, T0 + 10000, 'snapEBMinGap');
    state(ops, tMin, ['_bundleClusterTs', '_entryBundlePairMinGapSec', '_entryBundleBuyClusters'], 'stateEBMinGap');

    // 256 块上限
    const t256 = '0xeb256';
    reg(ops, t256);
    const blocks257 = new Map();
    for (let b = 1; b <= 257; b++) blocks257.set(b, { firstTs: T0 + 1000 + b, wallets: new Set(), total: 0, counted: false });
    patch(ops, t256, { _bundleBlocks: blocks257, _bundleMaxBuyBlock: 257, _bundleCountingSince: null, _entryBundleBuyClusters: 0 });
    pt(ops, t256, { wallet: 'w1', bnb: 0.01, blk: 258, ts: T0 + 5000, li: 1 });
    state(ops, t256, ['_bundleBlocks'], 'stateEB256');

    // M5 bundledAvg
    const P14ROWS = [
        { ts: T0 + 1000, blk: 800, li: 1, w: '0xw1', bnb: 0.05 },
        { ts: T0 + 1100, blk: 800, li: 2, w: '0xw2', bnb: 0.05 },
        { ts: T0 + 2000, blk: 801, li: 3, w: '0xw3', bnb: 0.05 },
        { ts: T0 + 3000, blk: 802, li: 4, w: '0xw1', bnb: 0.05 },
        { ts: T0 + 3100, blk: 802, li: 5, w: '0xw4', bnb: 0.0005 },
    ];
    const tBA = '0xba14';
    reg(ops, tBA);
    snapBuild(ops, tBA, T0 + 5000, 'snapBA14', { _slowDevBuyRing: P14ROWS });
    call(ops, 'callBundledAvgTradeFactors', { token: tBA, now: T0 + 5000 }, 'callBA14');

    const tCut = '0xbaCut';
    reg(ops, tCut);
    const cutRows = [
        { ts: T0 + 0, blk: 100, li: 1, w: 'w1', bnb: 0.1 },
        { ts: T0 - 0.25, blk: 101, li: 1, w: 'w2', bnb: 0.2 },
        { ts: T0 + 100, blk: 102, li: 1, w: 'w3', bnb: 0.2 },
    ];
    snapBuild(ops, tCut, T0 + 300000, 'snapBACut', { _slowDevBuyRing: cutRows });
    call(ops, 'callBundledAvgTradeFactors', { token: tCut, now: T0 + 300000 }, 'callBACut');
    const tFrac = '0xbaFrac';
    reg(ops, tFrac);
    const fracRows = [
        { ts: T0 + 0.5, blk: 100, li: 1, w: 'w1', bnb: 0.1 },
        { ts: T0 + 0.25, blk: 101, li: 1, w: 'w2', bnb: 0.2 },
        { ts: T0 + 100, blk: 102, li: 1, w: 'w3', bnb: 0.2 },
    ];
    snapBuild(ops, tFrac, T0 + 300000.25, 'snapBAFrac', { _slowDevBuyRing: fracRows });
    call(ops, 'callBundledAvgTradeFactors', { token: tFrac, now: T0 + 300000.25 }, 'callBAFrac');

    const tThr = '0xbaT';
    reg(ops, tThr);
    snapBuild(ops, tThr, T0 + 5000, 'snapBAThr', {
        _slowDevBuyRing: [
            { ts: T0 + 1000, blk: 100, li: 1, w: 'w1', bnb: 0.001 },
            { ts: T0 + 1100, blk: 100, li: 2, w: 'w2', bnb: 0.001 },
            { ts: T0 + 1200, blk: 100, li: 3, w: 'w3', bnb: 0.000999 },
            { ts: T0 + 1300, blk: 101, li: 4, w: 'w4', bnb: 0.002 },
        ],
    });
    call(ops, 'callBundledAvgTradeFactors', { token: tThr, now: T0 + 5000 }, 'callBAThr');

    const tGr = '0xbaGreedy';
    reg(ops, tGr);
    snapBuild(ops, tGr, T0 + 5000, 'snapBAGreedy', {
        _slowDevBuyRing: [
            { ts: T0 + 1000, blk: 200, li: 1, w: 'w1', bnb: 0.1 },
            { ts: T0 + 1100, blk: 200, li: 2, w: 'w2', bnb: 0.102 },
            { ts: T0 + 1200, blk: 200, li: 3, w: 'w3', bnb: 0.104 },
        ],
    });
    call(ops, 'callBundledAvgTradeFactors', { token: tGr, now: T0 + 5000 }, 'callBAGreedy');

    const tRe = '0xbaRe';
    reg(ops, tRe);
    snapBuild(ops, tRe, T0 + 5000, 'snapBARe', {
        _slowDevBuyRing: [
            { ts: T0 + 1000, blk: 300, li: 1, w: 'w1', bnb: 0.1 },
            { ts: T0 + 2000, blk: 301, li: 2, w: 'w1', bnb: 0.1 },
            { ts: T0 + 1500, blk: 300, li: 3, w: 'w2', bnb: 0.1 },
        ],
    });
    call(ops, 'callBundledAvgTradeFactors', { token: tRe, now: T0 + 5000 }, 'callBARe');

    const tTie = '0xbaTie';
    reg(ops, tTie);
    snapBuild(ops, tTie, T0 + 5000, 'snapBATie', {
        _slowDevBuyRing: [
            { ts: T0 + 1400, blk: 302, li: 9, w: 'w1', bnb: 0.1 },
            { ts: T0 + 1400, blk: 301, li: 5, w: 'w1', bnb: 0.2 },
            { ts: T0 + 1500, blk: 301, li: 1, w: 'w2', bnb: 0.2 },
        ],
    });
    call(ops, 'callBundledAvgTradeFactors', { token: tTie, now: T0 + 5000 }, 'callBATie');

    const tEmp = '0xbaEmpty';
    reg(ops, tEmp);
    snapBuild(ops, tEmp, T0 + 5000, 'snapBAEmpty');
    call(ops, 'callBundledAvgTradeFactors', { token: tEmp, now: T0 + 5000 }, 'callBAEmpty');

    return mkDef('fa-t4e-misc-001', {
        description: 'blockGap 16/64（P15 真 tick + patch 空/1/混合/16 窗 + 负 gap 钳 0）；blockLiquidity med/CV（P7/单块/块 0/空/patch CV .429）；singleSeller（null wallet 金额/同钱包大小写合并/2 卖方排除/0 币跳过/块 0/块 null）；entryBundle（两簇 gap2/钱包数 4 拒/合计 .15 拒/首买 <since 拒/==since 计/fp bundlePumpMinWallets=3/defer 晚到钱包段补计/64 簇 shift/minGap 更新/256 块裁剪）；bundledAvg（P14/窗边界小数/patch 阈值 .001 与 0.02/% 贪心/复买/时间 tie 选 blk 小/空态）',
        ops,
        notes: '`_evenBuyBuckets/_slowDevBuyRing/_firstBlockBuyerBnb` 每次 build 前 patch 隔离/种子（T4d/T4f 写点）；entryBundle 的 `_bundleCountingSince`（T4f setBuyState 写点）在 ticks 前显式 patch；`bundlePumpMinWallets` 覆盖用 bp3 独立实例；模块级常量边界（_LAUNCH_MAX_WALLETS 等）交 Rust 单测。',
    });
}


// ───────────────────────── 15. fa-t4e-defer-order-001 ─────────────────────────

function genStream(seed, n, opts = {}) {
    const rnd = mulberry32(seed);
    const wallets = opts.wallets || 10;
    const bnbChoices = opts.bnbChoices || [0, 0.0005, 0.0005, 0.005, 0.01, 0.02, 0.02, 0.05, 0.05, 0.1, 0.1, 0.2, 0.3, 0.5, -0.02];
    const tokChoices = opts.tokChoices || [0, 100, 500, 500, 1000, 1000, 2000, 1e7];
    const blockNullIndices = new Set(opts.blockNullIndices || [17, 88]);
    const ticks = [];
    let blk = opts.startBlock !== undefined ? opts.startBlock : 100;
    let ts = T0 + 1000;
    for (let i = 0; i < n; i++) {
        if (i > 0) {
            // 确定性块节拍：每 5 tick 进 1 块 + 每 37 tick 偶发 +1 跳块 → 220 tick 约 50 块（<64，
            // 避免 `_blockBuyAgg` >64 成员阈值将无关的 prune 到达序耦合进 random 收敛断言）
            if (i % 5 === 0) blk += 1;
            if (i % 37 === 19) blk += 1;
            rnd(); // 保持与旧流同 rng 消耗节拍（确定性）
        }
        let inc = 100 + Math.floor(rnd() * 300);
        if (i % 5 === 1) inc += 0.25;
        if (i % 7 === 3) inc += 0.5;
        ts += inc;
        const isSell = rnd() < 0.28;
        const wR = rnd();
        let wallet;
        if (wR < 0.08) wallet = null;
        else wallet = (opts.walletPrefix || '0xr') + Math.floor(rnd() * wallets);
        const bnb = bnbChoices[Math.floor(rnd() * bnbChoices.length)];
        const tok = tokChoices[Math.floor(rnd() * tokChoices.length)];
        const price = 1e-8 * (1 + (i % 4) * 0.03);
        const b = blockNullIndices.has(i) ? null : blk;
        ticks.push({
            token: null, i,
            tick: {
                token_address: null,
                trade_type: isSell ? 'sell' : 'buy',
                trader_address: wallet,
                sender_address: wallet,
                price_bnb: price,
                price_usd: 6e-6,
                bnb_amount: bnb,
                token_amount: tok,
                offers: 0,
                funds_bnb: 0,
                block_number: b,
                timestamp: ts,
                tx_hash: `0x${opts.txPrefix || 'rnd'}${seed}_${i}`,
                log_index: i + 1,
            },
        });
    }
    return ticks;
}

function randomSeedFields(ticks, params) {
    const evenSeed = () => new Map([
        ['0.0500', new Set(['0xr0', '0xr1', '0xr2'])],
        ['0.1000', new Set(['0xr0', '0xr3', '0xr4', '0xr5'])],
    ]);
    const buyRows = ticks.filter((t) => t.tick.trade_type === 'buy' && t.tick.sender_address !== null);
    const slowDevSeed = () => buyRows.slice(-16).map((t) => ({
        ts: t.tick.timestamp,
        blk: t.tick.block_number,
        li: t.tick.log_index,
        w: t.tick.sender_address,
        bnb: t.tick.bnb_amount,
    }));
    const fbbSeed = () => new Map([['0xr0', 0.12], ['0xr1', 0.4], ['0xr2', 0.05]]);
    return { evenSeed, slowDevSeed, fbbSeed };
}

function applyArm(ops, tok, ticks, mode, countingSince) {
    reg(ops, tok);
    patch(ops, tok, {
        _bundleCountingSince: countingSince !== undefined ? countingSince : T0 + 500,
        _positions: new Map([['p1', inertPos({ buyTime: T0 + 1000.25, buySignalAt: T0 + 1000.5 })]]),
        _lastPositionKey: 'p1',
    });
    if (mode === 'direct') {
        for (const t of ticks) {
            const tick = { ...t.tick, token_address: tok };
            ops.push({ op: 'processTick', tick, opts: { emitFactors: false } });
        }
    } else {
        for (const t of ticks) {
            const priceTick = { ...t.tick, token_address: tok, sender_address: null };
            ops.push({ op: 'processTick', tick: priceTick, opts: { emitFactors: false, deferWallet: true } });
        }
        let order;
        if (mode === 'ordered') order = ticks.map((_, i) => i);
        else {
            const r = mulberry32(20261224 + 999);
            order = ticks.map((_, i) => i);
            for (let i = order.length - 1; i > 0; i--) {
                const j = Math.floor(r() * (i + 1));
                [order[i], order[j]] = [order[j], order[i]];
            }
        }
        for (const idx of order) {
            const t = ticks[idx];
            const tick = { ...t.tick, token_address: tok, sender_address: t.tick.sender_address };
            ops.push({ op: 'applyWalletTick', tick, opts: { emitFactors: false } });
        }
    }
}

function snapWithSeeds(ops, tok, now, expectId, seeds) {
    patch(ops, tok, isoFields({
        _evenBuyBuckets: seeds.evenSeed(),
        _slowDevBuyRing: seeds.slowDevSeed(),
        _firstBlockBuyerBnb: seeds.fbbSeed(),
    }));
    build(ops, tok, now, expectId);
}

function buildDeferOrder001() {
    const ops = [];
    const params = {
        bundleWinMs: 10000, bundlePumpMinWallets: 3, launchBundleWinMs: 30000,
        holderDustBnb: 0.015, earlyUniformDustBnb: 0.01, slowDevAvgWinMs: 60000,
    };
    const ticks = genStream(20261224, 200, { startBlock: 100, blockNullIndices: [17, 88] });
    const seeds = randomSeedFields(ticks, params);
    const lastTs = ticks[ticks.length - 1].tick.timestamp;
    const finalNow = lastTs + 2500.25;

    // Direct arm + 检查点
    reg(ops, '0xrndd');
    patch(ops, '0xrndd', {
        _bundleCountingSince: T0 + 500,
        _positions: new Map([['p1', inertPos({ buyTime: T0 + 1000.25, buySignalAt: T0 + 1000.5 })]]),
        _lastPositionKey: 'p1',
    });
    for (let i = 0; i < ticks.length; i++) {
        ops.push({ op: 'processTick', tick: { ...ticks[i].tick, token_address: '0xrndd' }, opts: { emitFactors: false } });
        if ([50, 100, 150, 200].includes(i + 1)) {
            const now = ticks[i].tick.timestamp + 2500.25;
            const id = i + 1 === 200 ? 'directFinal' : `directCp${i + 1}`;
            snapWithSeeds(ops, '0xrndd', now, id, seeds);
        }
    }
    state(ops, '0xrndd', ['_positions', '_pendingBundleBlock', '_maxEqualBundleWallets', '_launchWindowClosed', '_blkCur'], 'stateDirect');

    // Ordered arm
    applyArm(ops, '0xrndo', ticks, 'ordered', T0 + 500);
    snapWithSeeds(ops, '0xrndo', finalNow, 'orderedFinal', seeds);
    state(ops, '0xrndo', ['_positions', '_pendingBundleBlock', '_maxEqualBundleWallets', '_launchWindowClosed', '_blkCur'], 'stateOrdered');

    // Unordered arm
    applyArm(ops, '0xrndu', ticks, 'unordered', T0 + 500);
    snapWithSeeds(ops, '0xrndu', finalNow, 'unorderedFinal', seeds);
    state(ops, '0xrndu', ['_positions', '_pendingBundleBlock', '_maxEqualBundleWallets', '_launchWindowClosed', '_blkCur'], 'stateUnordered');

    // 两段 emit（中性 tick）
    const tE = '0xrnde';
    reg(ops, tE);
    const eTicks = [
        { type: 'sell', wallet: '0xsell1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1 },
        { type: 'buy', wallet: null, bnb: 0.05, blk: 101, ts: T0 + 1500, li: 2 },
        { type: 'sell', wallet: '0xsell2', bnb: 0.1, blk: 102, ts: T0 + 2000, li: 3 },
    ];
    eTicks.forEach((o) => ptDefer(ops, tE, o, undefined, { emitFactors: true }));
    eTicks.forEach((o) => awt(ops, tE, o, undefined, { emitFactors: true }));

    return mkDef('fa-t4e-defer-order-001', {
        config: cfg(params),
        seed: 20261224,
        eventsExpectCount: 6,
        pathDependent: true,
        description: '随机 tick 流（seed=20261224，200 tick，10 钱包，含 block null/0.0005 尘/0/负 bnb/tokenAmount 0/小数 ts/随机 factorParams）：direct 多检查点 full 81；ordered defer ≡ direct 全 81；unordered defer 逐臂录 JS 期望（launch*/bundleCluster 5 键结构性不收敛，其余按 §2.5 收敛类断言）；events 两段价格段滞后',
        ops,
        notes: '每次 build 前 patchTokenState 隔离/种子 T4d `_evenBuyBuckets`/`_slowDevBuyRing` 与 T4f `_firstBlockBuyerBnb`；`_bundleCountingSince`/`_positions` 在 ticks 前 patch；direct 中间检查点 build 是纯读（不推进 T4e 状态）。',
    });
}

// ───────────────────────── 16. fa-t4e-bundle-defer-unordered-001 ─────────────────────────

function buildBundleDeferUnordered001() {
    const ops = [];
    const ticks = [
        { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1 },
        { wallet: 'w1', bnb: 0.2, blk: 110, ts: T0 + 9000, li: 2 },
        { wallet: 'w2', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 3 },
        { wallet: 'w2', bnb: 0.2, blk: 110, ts: T0 + 9000, li: 4 },
    ];
    for (const [tok, mode, id, sid] of [
        ['0xp24d', 'direct', 'snapDirect', 'stDirect'],
        ['0xp24o', 'ordered', 'snapOrdered', 'stOrdered'],
        ['0xp24r', 'reverse', 'snapReverse', 'stReverse'],
        ['0xp24x', 'other', 'snapOther', 'stOther'],
    ]) {
        reg(ops, tok);
        if (mode === 'direct') ticks.forEach((o) => pt(ops, tok, o));
        else {
            ticks.forEach((o) => ptDefer(ops, tok, o));
            const order = mode === 'ordered' ? [0, 1, 2, 3]
                : mode === 'reverse' ? [3, 2, 1, 0]
                : [1, 0, 3, 2];
            for (const i of order) awt(ops, tok, ticks[i]);
        }
        snapBuild(ops, tok, T0 + 12000, id);
        state(ops, tok, ['_bundleEvents', '_walletFirstBuyTs', '_blockBuyAgg', '_blockBuyWalletsAll'], sid);
    }
    return mkDef('fa-t4e-bundle-defer-unordered-001', {
        config: cfg({ bundleWinMs: 10000 }),
        pathDependent: true,
        description: '§8.17 P24 bundleCluster* 无序 defer 最小反例（4 tick <64 事件，非裁剪/非浮点）：w1/w2 各 blk100 ts+1000 0.1 与 blk110 ts+9000 0.2；direct/ordered 全 0（_bundleEvents 2 行）；reverse/other 多 push 4 行 → size2/share100/ratio1/evenGap1/sameTrader50',
        ops,
        notes: '每 arm 独立 JS 期望（禁止断言 bundleCluster* 无序收敛）；状态观察 `_bundleEvents` 行数与精确行。',
    });
}

// ───────────────────────── 17-18. fa-t4e-random-001/002 ─────────────────────────

function buildRandomT4e(seed, opts) {
    const ops = [];
    const ticks = genStream(seed, opts.n, {
        startBlock: opts.startBlock,
        blockNullIndices: opts.blockNullIndices,
        walletPrefix: opts.walletPrefix,
        txPrefix: opts.txPrefix,
        bnbChoices: opts.bnbChoices,
        tokChoices: opts.tokChoices,
    });
    const seeds = randomSeedFields(ticks, opts.params);
    const lastTs = ticks[ticks.length - 1].tick.timestamp;
    const finalNow = lastTs + 2000.5;
    const tokD = opts.tokens.direct, tokO = opts.tokens.ordered, tokU = opts.tokens.unordered;
    const cps = opts.checkpoints || [55, 110, 165];

    reg(ops, tokD);
    patch(ops, tokD, {
        _bundleCountingSince: opts.countingSince,
        _positions: new Map([['p1', inertPos({ buyTime: T0 + 1200.25, buySignalAt: T0 + 1200.5 })]]),
        _lastPositionKey: 'p1',
    });
    for (let i = 0; i < ticks.length; i++) {
        ops.push({ op: 'processTick', tick: { ...ticks[i].tick, token_address: tokD }, opts: { emitFactors: false } });
        if (cps.includes(i + 1)) snapWithSeeds(ops, tokD, ticks[i].tick.timestamp + 2000.5, `directCp${i + 1}`, seeds);
    }
    snapWithSeeds(ops, tokD, finalNow, 'directFinal', seeds);
    state(ops, tokD, ['_positions', '_pendingBundleBlock', '_maxEqualBundleWallets', '_launchWindowClosed', '_blkCur'], 'stateDirect');

    applyArm(ops, tokO, ticks, 'ordered', opts.countingSince);
    snapWithSeeds(ops, tokO, finalNow, 'orderedFinal', seeds);
    state(ops, tokO, ['_positions', '_pendingBundleBlock', '_maxEqualBundleWallets', '_launchWindowClosed', '_blkCur'], 'stateOrdered');

    applyArm(ops, tokU, ticks, 'unordered', opts.countingSince);
    snapWithSeeds(ops, tokU, finalNow, 'unorderedFinal', seeds);
    state(ops, tokU, ['_positions', '_pendingBundleBlock', '_maxEqualBundleWallets', '_launchWindowClosed', '_blkCur'], 'stateUnordered');

    return mkDef(opts.fixtureId, {
        config: cfg(opts.params),
        seed,
        pathDependent: true,
        description: `随机流 seed=${seed}（${opts.n} tick，钱包 ${opts.walletPrefix}0..9，block null/0、尘/0/负 bnb、tokenAmount 0、整数+小数 ts、随机 factorParams=${JSON.stringify(opts.params)}）：direct 检查点 full 81；ordered defer ≡ direct；unordered 逐臂期望；seed patch（_evenBuyBuckets/_slowDevBuyRing/_firstBlockBuyerBnb/_bundleCountingSince/_positions）`,
        ops,
        notes: '每次 build 前 patchTokenState 隔离/种子 T4d/T4f 写点字段；unordered 不假设 bundleCluster*/launch* 收敛。',
    });
}

function buildRandom001() {
    return buildRandomT4e(901, {
        fixtureId: 'fa-t4e-random-001',
        n: 220, startBlock: 0, blockNullIndices: [13, 71], walletPrefix: '0xr', txPrefix: 'rnd1',
        params: {
            bundleWinMs: 10000, bundlePumpMinWallets: 3, launchBundleWinMs: 30000,
            holderDustBnb: 0.015, earlyUniformDustBnb: 0.01, slowDevAvgWinMs: 60000,
        },
        countingSince: T0 + 500.25,
        tokens: { direct: '0xrd1', ordered: '0xro1', unordered: '0xru1' },
        checkpoints: [55, 110, 165],
    });
}

function buildRandom002() {
    return buildRandomT4e(902, {
        fixtureId: 'fa-t4e-random-002',
        n: 220, startBlock: 500, blockNullIndices: [20, 99, 160], walletPrefix: '0xq', txPrefix: 'rnd2',
        bnbChoices: [0, 0.0004, 0.001, 0.002, 0.0049, 0.01, 0.03, 0.08, 0.15, 0.25, 0.4, 0.6, -0.05],
        tokChoices: [0, 50, 77, 123, 1000, 1000, 1e9, 0.5],
        params: {
            bundleWinMs: 5000, bundlePumpMinWallets: 5, launchBundleWinMs: 15000,
            holderDustBnb: 0.02, earlyUniformDustBnb: 0.005, slowDevAvgWinMs: 30000,
            firstBlockWindowMs: 2000,
        },
        countingSince: T0 + 400,
        tokens: { direct: '0xrd2', ordered: '0xro2', unordered: '0xru2' },
        checkpoints: [60, 120, 180],
    });
}


// ───────────────────────── 19. fa-t4e-prune-001 ─────────────────────────

function buildPrune001() {
    const ops = [];
    const mkAggEntry = (t) => ({ t, b: 1e7, bnbB: 0.1, wallets: new Set() });

    // PR1 _bundleEvents 头部连续裁剪 / 头部未出局即停 / 尾部滞留
    const t1 = '0xpr1';
    reg(ops, t1);
    const ev70 = [];
    for (let i = 0; i < 6; i++) ev70.push({ ts: T0 + 1000 + i * 1000, blk: 10 + i, li: 1, w: 'w' + i, bnb: 0.05, trader: null });
    for (let i = 0; i < 64; i++) ev70.push({ ts: T0 + 10000 + i * 100, blk: 100 + i, li: 1, w: 'n' + i, bnb: 0.05, trader: null });
    patch(ops, t1, { _bundleEvents: ev70 });
    call(ops, 'pruneBundleEvents', { token: t1, now: T0 + 30000 }, 'prune1');
    state(ops, t1, ['_bundleEvents'], 'statePrune1');

    const t2 = '0xpr2';
    reg(ops, t2);
    const evStop = [{ ts: T0 + 15000, blk: 2, li: 1, w: 'w2', bnb: 0.1, trader: null }];
    for (let i = 0; i < 64; i++) evStop.push({ ts: T0 + 100 + i, blk: 100 + i, li: 1, w: 'n' + i, bnb: 0.05, trader: null });
    patch(ops, t2, { _bundleEvents: evStop });
    call(ops, 'pruneBundleEvents', { token: t2, now: T0 + 20000 }, 'prune2');
    state(ops, t2, ['_bundleEvents'], 'statePrune2');

    // PR1b _blockBuyAgg >64 按 t 删；<=64 不删
    const t3 = '0xpr3';
    reg(ops, t3);
    const agg71 = new Map();
    for (let b = 1; b <= 71; b++) agg71.set(b, mkAggEntry(b <= 10 ? T0 + 100 : T0 + 25000 + b * 10));
    patch(ops, t3, { _blockBuyAgg: agg71 });
    call(ops, 'pruneBundleEvents', { token: t3, now: T0 + 40000 }, 'prune3');
    state(ops, t3, ['_blockBuyAgg'], 'statePrune3');
    const t4 = '0xpr4';
    reg(ops, t4);
    const agg64 = new Map();
    for (let b = 1; b <= 64; b++) agg64.set(b, mkAggEntry(T0 + 100));
    patch(ops, t4, { _blockBuyAgg: agg64 });
    call(ops, 'pruneBundleEvents', { token: t4, now: T0 + 40000 }, 'prune4');
    state(ops, t4, ['_blockBuyAgg'], 'statePrune4');

    // PR1c 真实 tick 调用点（wallet 段末尾 _pruneBundleEvents(tick.timestamp)）
    const tPt = '0xprtick';
    reg(ops, tPt);
    const evPt = [];
    for (let i = 0; i < 10; i++) evPt.push({ ts: T0 + 1000 + i * 1000, blk: 10 + i, li: 1, w: 'o' + i, bnb: 0.05, trader: null });
    for (let i = 0; i < 55; i++) evPt.push({ ts: T0 + 31000 + i * 100, blk: 100 + i, li: 1, w: 'n' + i, bnb: 0.05, trader: null });
    patch(ops, tPt, { _bundleEvents: evPt });
    pt(ops, tPt, { wallet: 'w1', type: 'sell', bnb: 0.1, blk: 1, ts: T0 + 50000, li: 1 });
    state(ops, tPt, ['_bundleEvents'], 'statePruneTick');

    // PR2 _bundleBlocks >256
    const t256 = '0xpr256';
    reg(ops, t256);
    const blocks257 = new Map();
    for (let b = 1; b <= 257; b++) blocks257.set(b, { firstTs: T0 + 1000 + b, wallets: new Set(), total: 0, counted: false });
    patch(ops, t256, { _bundleBlocks: blocks257, _bundleMaxBuyBlock: 257, _bundleCountingSince: null });
    pt(ops, t256, { wallet: 'w1', bnb: 0.01, blk: 258, ts: T0 + 5000, li: 1 });
    state(ops, t256, ['_bundleBlocks'], 'statePrune256');

    // PR3 _bundleClusterTs >64 shift
    const tC64 = '0xprc64';
    reg(ops, tC64);
    const arr64 = [];
    for (let i = 1; i <= 64; i++) arr64.push(T0 + i * 1000);
    patch(ops, tC64, {
        _bundleClusterTs: arr64,
        _entryBundleBuyClusters: 64,
        _entryBundlePairMinGapSec: 1,
        _bundleBlocks: new Map([[500, { firstTs: T0 + 100000, wallets: new Set(['w1', 'w2', 'w3', 'w4', 'w5']), total: 0.25, counted: false }]]),
        _bundleMaxBuyBlock: 500,
        _bundleCountingSince: T0 + 500,
    });
    pt(ops, tC64, { wallet: 'w9', bnb: 0.01, blk: 501, ts: T0 + 101000, li: 1 });
    state(ops, tC64, ['_bundleClusterTs', '_entryBundlePairMinGapSec', '_entryBundleBuyClusters'], 'statePruneClusterTs');

    // PR4 sbEq KEEP16 密/稀疏
    const tKd = '0xprsbD';
    reg(ops, tKd);
    for (let b = 0; b <= 20; b++) pt(ops, tKd, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: b, ts: T0 + 1000 + b * 10, li: 1 });
    state(ops, tKd, ['_sbEqBnbBlockSells', '_sbEqBnbSellCount'], 'statePruneSbDense');
    const tKs = '0xprsbS';
    reg(ops, tKs);
    for (let b = 0; b <= 15; b++) pt(ops, tKs, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: b, ts: T0 + 1000 + b * 10, li: 1 });
    pt(ops, tKs, { wallet: 'ws', type: 'sell', bnb: 0.1, blk: 100, ts: T0 + 2000, li: 1 });
    state(ops, tKs, ['_sbEqBnbBlockSells'], 'statePruneSbSparse');

    // PR5 entrySmall 30s throttle
    const tEs = '0xprpro';
    reg(ops, tEs);
    pt(ops, tEs, { wallet: 'w1', type: 'sell', bnb: 0.02, blk: 1, ts: T0 + 1000, li: 1 });
    pt(ops, tEs, { wallet: 'w2', type: 'sell', bnb: 0.02, blk: 2, ts: T0 + 15000, li: 2 });
    pt(ops, tEs, { wallet: 'w3', type: 'sell', bnb: 0.02, blk: 3, ts: T0 + 31000, li: 3 });
    state(ops, tEs, ['_entrySmallSellBlocks', '_entrySmallSellBundlePruneAt'], 'statePruneEntrySmall30s');

    return mkDef('fa-t4e-prune-001', {
        description: '裁剪：_bundleEvents >64 头部连续滑出 splice（70→64 保留首 ts=cutoff）/ 头部未滑出即停（65 不变）/ 真实 tick 调用点 pruneBundleEvents(tick.ts)；_blockBuyAgg >64 按 t 删（71→61）/ <=64 不删；_bundleBlocks >256 删最小 2 块；_bundleClusterTs >64 insert 后 shift 最旧；sbEq KEEP16 密块保留 17/稀疏跳块清空；entrySmall 30s throttle',
        ops,
        notes: 'entrySmall 64 块 prune 与乱序顺序依赖单列 fa-t4e-entrysmall-prune-order-001；本 fixture 聚焦 prune helper 与状态观察。',
    });
}

// ───────────────────────── 20. fa-t4e-errors-001 ─────────────────────────

function buildErrors001() {
    const ops = [];
    // applyWalletTick 无 state throw
    ops.push({
        op: 'applyWalletTick',
        tick: tickOf('0xmissing', { wallet: 'w1', blk: 100, ts: T0 + 1000, li: 1 }),
        opts: { emitFactors: false },
        expectId: 'errApplyNoState',
    });
    // 无效 tick 返回 null 不计数
    const tOk = '0xok';
    reg(ops, tOk);
    ops.push({ op: 'processTick', tick: tickOf('', { wallet: 'w1', blk: 100, ts: T0 + 1000, li: 1 }), opts: { emitFactors: false }, expectId: 'nullPtNoToken' });
    ops.push({ op: 'processTick', tick: tickOf(tOk, { wallet: 'w1', blk: 100, ts: 0, li: 1 }), opts: { emitFactors: false }, expectId: 'nullPtTs0' });
    ops.push({ op: 'applyWalletTick', tick: tickOf('', { wallet: 'w1', blk: 100, ts: T0 + 1000, li: 1 }), opts: { emitFactors: false }, expectId: 'nullAwtNoToken' });
    ops.push({ op: 'applyWalletTick', tick: tickOf(tOk, { wallet: 'w1', blk: 100, ts: 0, li: 1 }), opts: { emitFactors: false }, expectId: 'nullAwtTs0' });
    ops.push({ op: 'getStats', expectId: 'statsAfterInvalid' });

    // emitFactors:false 状态仍更新、无事件
    const tOff = '0xemitoff';
    reg(ops, tOff);
    pt(ops, tOff, { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1 });
    pt(ops, tOff, { wallet: 'w2', type: 'sell', bnb: 0.1, blk: 100, ts: T0 + 1100, li: 2 });
    state(ops, tOff, ['_blkCur', '_buyAmountsAll', '_bundleEvents', '_sellBlockMap'], 'stateEmitOff');
    ops.push({ op: 'getStats', expectId: 'statsEmitOff' });

    // bundle 缺块表 throw（钱包段先于价格段）
    const tNB = '0xnoblk';
    reg(ops, tNB);
    patch(ops, tNB, { _bundleBlocks: new Map() });
    ops.push({
        op: 'applyWalletTick',
        tick: tickOf(tNB, { wallet: 'w1', bnb: 0.1, blk: 999, ts: T0 + 1000, li: 1 }),
        opts: { emitFactors: false },
        expectId: 'errBundleNoBlock',
    });

    // tokenAmount 字符串 TypeError（jsOnly）
    const tStr = '0xstrtok';
    reg(ops, tStr);
    ops.push({
        op: 'processTick',
        tick: tickOf(tStr, { wallet: 'w1', bnb: 0.1, tok: '100000000', blk: 100, ts: T0 + 1000, li: 1 }),
        opts: { emitFactors: false },
        expectId: 'errStrTokenAmount',
        jsOnly: true,
    });

    // 无 state build 读点
    ops.push({ op: 'buildFactorMap', token: '0xmissing', now: T0 + 1000, expectId: 'nullBuild' });
    ops.push({ op: 'buildNeededFactorMap', token: '0xmissing', now: T0 + 1000, neededKeys: ['age'], expectId: 'nullNeeded' });
    ops.push({ op: 'buildSubsetFactorMap', token: '0xmissing', now: T0 + 1000, requestedKeys: ['blockLiquidityMedBnb'], expectId: 'nullSubset' });

    return mkDef('fa-t4e-errors-001', {
        eventsExpectCount: 0,
        jsOnlyExpectIds: ['errStrTokenAmount'],
        description: '错误/无效输入：applyWalletTick 无 state throw 逐字；无效 token/timestamp processTick/applyWalletTick 返回 null；emitFactors:false 状态更新零事件；钱包段缺 _bundleBlocks throw 逐字；tokenAmount 字符串 TypeError（jsOnly）；无 state 三个 build 读点 null',
        ops,
        notes: '`errStrTokenAmount` 为 jsOnly（Rust typed tick 不接字符串，Rust parity harness 跳过 jsOnlyExpectIds 对应 op/期望）；其余错误文案逐字断言。',
    });
}

// ───────────────────────── 21. fa-t4e-keys-001 ─────────────────────────

function buildKeys001() {
    const ops = [
        { op: 'getFactorKeys', expectId: 'keys' },
        { op: 'registerToken', token: '0xkeys', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'K' }, expectId: 'reg' },
        { op: 'getFactorKeys', expectId: 'keysAfterReg' },
    ];
    return mkDef('fa-t4e-keys-001', {
        description: 'getFactorKeys JS oracle：空实例全量 490 键 / sha 07d95b…；T4e slice 期望 281 键投影（T4a∪T4b∪T4c∪T4e）且 81 T4e 键 ⊆；registerToken 后不变',
        ops,
        notes: 'jsOracle 记录全量键数/sha；Rust 侧 get_factor_keys 期望按已实现切片集合参数化（281，若含 T4d 则按实际并集）。',
    });
}


// ───────────────────────── 22. fa-t4e-neededkeys-001 ─────────────────────────

function buildNeededkeys001() {
    const ops = [];
    const cfgNk = cfg({
        bundleWinMs: 10000, slowDevAvgWinMs: 60000, launchBundleWinMs: 5000,
        holderDustBnb: 0.015, earlyUniformDustBnb: 0.01, firstBlockWindowMs: 3000,
    });
    const nk1 = '0xnk1';
    reg(ops, nk1);
    const nkTicks = [
        { wallet: 'w1', bnb: 0.1, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 },
        { wallet: 'w2', bnb: 0.2, blk: 100, ts: T0 + 1100, li: 2, price: 1e-8 },
        { wallet: 'w3', bnb: 0.3, blk: 101, ts: T0 + 2000, li: 3, price: 1.1e-8 },
        { wallet: 'w4', bnb: 0.4, blk: 101, ts: T0 + 2100, li: 4, price: 1.1e-8 },
        { wallet: 'w5', bnb: 0.5, blk: 102, ts: T0 + 3000, li: 5, price: 1.3e-8 },
        { wallet: 'w6', bnb: 0.6, blk: 102, ts: T0 + 3100, li: 6, price: 1.3e-8 },
        { wallet: 'w7', bnb: 0.7, blk: 103, ts: T0 + 4000, li: 7, price: 1.2e-8 },
        { wallet: 'w8', type: 'sell', bnb: 0.1, blk: 103, ts: T0 + 4100, li: 8, price: 1.2e-8 },
        { wallet: null, type: 'sell', bnb: 0.05, blk: 103, ts: T0 + 4200, li: 9, price: 1.2e-8 },
        { wallet: 'w9', bnb: 0.3, blk: 104, ts: T0 + 4500, li: 10, price: 1.4e-8 },
    ];
    nkTicks.forEach((o) => pt(ops, nk1, o));
    const isoNk = () => ({
        _evenBuyBuckets: isoEven([['0.0500', ['w1', 'w2', 'w3']], ['0.1000', ['w3', 'w4', 'w5']]]),
        _slowDevBuyRing: [
            { ts: T0 + 1000, blk: 100, li: 1, w: 'w1', bnb: 0.1 },
            { ts: T0 + 1100, blk: 100, li: 2, w: 'w2', bnb: 0.1 },
            { ts: T0 + 2000, blk: 101, li: 3, w: 'w3', bnb: 0.2 },
        ],
        _firstBlockBuyerBnb: new Map([['w1', 0.1], ['w2', 0.25]]),
        _relHighestPriceBnb: 1.4e-8,
    });
    const now = T0 + 9000;
    const isoThen = (kind, fields, expectId) => {
        patch(ops, nk1, isoNk());
        const op = Object.assign({ op: kind, token: nk1, now, expectId }, fields);
        ops.push(op);
    };
    // full + 三投影模式
    patch(ops, nk1, isoNk());
    build(ops, nk1, now, 'nkFull');
    isoThen('buildNeededFactorMap', { neededKeys: ['age'] }, 'nkAge');
    isoThen('buildNeededFactorMap', { neededKeys: [...T4E_SUBSET_FAST_KEYS] }, 'nkFast32');
    isoThen('buildSubsetFactorMap', { requestedKeys: [...T4E_SUBSET_FAST_KEYS] }, 'nkSubset32');
    // 各单组请求
    isoThen('buildNeededFactorMap', { neededKeys: ['bundleClusterSize'] }, 'nkBundle');
    isoThen('buildNeededFactorMap', { neededKeys: ['launchBundleClusterSize'] }, 'nkLaunch');
    isoThen('buildNeededFactorMap', { neededKeys: ['bundledAvgTradeBnb300'] }, 'nkAvg');
    isoThen('buildNeededFactorMap', { neededKeys: ['curBlockBuyBnb'] }, 'nkCur');
    isoThen('buildNeededFactorMap', { neededKeys: ['peakMcapBnb'] }, 'nkPeak');
    isoThen('buildNeededFactorMap', { neededKeys: ['bundle2WalletBnbShareWinPct'] }, 'nkWin');
    isoThen('buildNeededFactorMap', { neededKeys: ['firstBlockBuyTotalBnb'] }, 'nkFbTotal');
    isoThen('buildNeededFactorMap', { neededKeys: ['buyAmountCoreCount'] }, 'nkCore');
    isoThen('buildNeededFactorMap', { neededKeys: ['singleSellerBlockSellBnb'] }, 'nkSingle');
    call(ops, 'callBundleClusterFactors', { token: nk1, now }, 'nkCallBundle');

    // blockLiquidity 两键共享 _needAny 门 + subset 逐键
    const nkL = '0xnkliq';
    reg(ops, nkL);
    pt(ops, nkL, { wallet: 'a', bnb: 0.5, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, nkL, { wallet: 'b', type: 'sell', bnb: 0.5, blk: 100, ts: T0 + 1100, li: 2, price: 1e-8 });
    pt(ops, nkL, { wallet: 'a', bnb: 0.4, blk: 101, ts: T0 + 2000, li: 3, price: 1.1e-8 });
    const isoL = () => ({
        _evenBuyBuckets: new Map(), _slowDevBuyRing: [], _firstBlockBuyerBnb: new Map(), _relHighestPriceBnb: 1.1e-8,
    });
    patch(ops, nkL, isoL());
    ops.push({ op: 'buildNeededFactorMap', token: nkL, now: T0 + 3000, neededKeys: ['blockLiquidityMedBnb'], expectId: 'nkLiqMed' });
    patch(ops, nkL, isoL());
    ops.push({ op: 'buildSubsetFactorMap', token: nkL, now: T0 + 3000, requestedKeys: ['blockLiquidityMedBnb'], expectId: 'nkSubLiqMed' });
    patch(ops, nkL, isoL());
    ops.push({ op: 'buildSubsetFactorMap', token: nkL, now: T0 + 3000, requestedKeys: ['blockLiquidityCv'], expectId: 'nkSubLiqCv' });
    patch(ops, nkL, isoL());
    ops.push({ op: 'buildSubsetFactorMap', token: nkL, now: T0 + 3000, requestedKeys: ['blockLiquidityCv', 'blockLiquidityMedBnb'], expectId: 'nkSubLiqBoth' });
    patch(ops, nkL, isoL());
    ops.push({ op: 'buildNeededFactorMap', token: nkL, now: T0 + 3000, neededKeys: ['age'], expectId: 'nkLiqAge' });

    return mkDef('fa-t4e-neededkeys-001', {
        config: cfgNk,
        projectionMode: 'mixed',
        description: '三投影模式：full（nkFull 81 全在）；neededKeys 慢路径（age→present 69/absent 12；32 fast keys；单组请求 bundle/launch/bundledAvg/curBlock/peak/WinPct/firstBlockTotal/core/singleSeller/blockLiquidityMedBnb 共享门；未请求占位/缺席键）；subset 快路径（32 fast 恰 32 请求键 + 单键 blockLiquidityMed/Cv/两者），与 full 同键值 Object.is',
        ops,
        notes: 'neededKeys/subset 按 §12.1 各自记录 presentKeys/absentKeys/values 或 requestedKeys/actualKeys/values，不套 81 全在断言；`projection.mode="mixed"`，各 op 的 op 名区分模式；每次 needed/subset 前 patch iso（T4d/T4f 字段）保证与 T4e-only 实现可对拍。',
    });
}

// ───────────────────────── 23. fa-t4e-vt-fractional-001 ─────────────────────────

function buildVtFractional001() {
    const ops = [];
    const cfgVt = cfg({ bundleWinMs: 10000, slowDevAvgWinMs: 60000 });

    // V1 bundleCluster cutoff 小数/整数
    const tb = '0xvtb';
    reg(ops, tb);
    pt(ops, tb, { wallet: 'w1', bnb: 0.25, blk: 100, ts: T0 + 2000.5, li: 1 });
    pt(ops, tb, { wallet: 'w2', bnb: 0.125, blk: 100, ts: T0 + 2000.25, li: 2 });
    pt(ops, tb, { wallet: 'w3', bnb: 0.125, blk: 100, ts: T0 + 2500.75, li: 3 });
    snapBuild(ops, tb, T0 + 12000.25, 'snapFracAtQuarter');
    snapBuild(ops, tb, T0 + 12000.5, 'snapFracAtHalf');
    state(ops, tb, ['_bundleEvents', '_activityEvents'], 'stateFracV1');
    const tbi = '0xvtbi';
    reg(ops, tbi);
    pt(ops, tbi, { wallet: 'w1', bnb: 0.25, blk: 100, ts: T0 + 2000, li: 1 });
    pt(ops, tbi, { wallet: 'w2', bnb: 0.125, blk: 100, ts: T0 + 1999, li: 2 });
    pt(ops, tbi, { wallet: 'w3', bnb: 0.125, blk: 100, ts: T0 + 2500, li: 3 });
    snapBuild(ops, tbi, T0 + 12000, 'snapIntV1');

    // V2 bundledAvg cutoff 小数/整数
    const ta = '0xvta';
    reg(ops, ta);
    const rowsF = [
        { ts: T0 + 0.5, blk: 100, li: 1, w: 'w1', bnb: 0.1 },
        { ts: T0 + 0.25, blk: 101, li: 1, w: 'w2', bnb: 0.2 },
        { ts: T0 + 100, blk: 102, li: 1, w: 'w3', bnb: 0.2 },
    ];
    snapBuild(ops, ta, T0 + 60000.5, 'snapFracAvg', { _slowDevBuyRing: rowsF });
    snapBuild(ops, ta, T0 + 60000.25, 'snapFracAvgMid', { _slowDevBuyRing: rowsF });
    const tai = '0xvtai';
    reg(ops, tai);
    const rowsI = [
        { ts: T0 + 0, blk: 100, li: 1, w: 'w1', bnb: 0.1 },
        { ts: T0 - 1, blk: 101, li: 1, w: 'w2', bnb: 0.2 },
        { ts: T0 + 100, blk: 102, li: 1, w: 'w3', bnb: 0.2 },
    ];
    snapBuild(ops, tai, T0 + 60000, 'snapIntAvg', { _slowDevBuyRing: rowsI });

    // V3 firstBigBuy age/tps 小数 now/firstTs
    for (const [tok, frac] of [['0xvtfbb', true], ['0xvtfbbi', false]]) {
        reg(ops, tok);
        pt(ops, tok, { wallet: 'w1', bnb: 0.5, blk: 300, ts: frac ? T0 + 4000.25 : T0 + 4000, li: 1, price: 1e-8 });
        pt(ops, tok, { wallet: 'w2', bnb: 0.8, blk: 301, ts: frac ? T0 + 5000.5 : T0 + 5000, li: 2, price: 1.1e-8 });
        pt(ops, tok, { wallet: 'w3', type: 'sell', bnb: 0.01, blk: 301, ts: frac ? T0 + 5050.5 : T0 + 5050, li: 3, price: 1.1e-8 });
        pt(ops, tok, { wallet: 'w4', bnb: 0.2, blk: 302, ts: frac ? T0 + 6000.5 : T0 + 6000, li: 4, price: 1.2e-8 });
        pt(ops, tok, { wallet: 'w5', type: 'sell', bnb: 0.01, blk: 302, ts: frac ? T0 + 6050.5 : T0 + 6050, li: 5, price: 1.2e-8 });
        snapBuild(ops, tok, frac ? T0 + 10995.0 : T0 + 10994, frac ? 'snapFbbFracA' : 'snapFbbIntA');
        snapBuild(ops, tok, frac ? T0 + 11000.25 : T0 + 11000, frac ? 'snapFbbFracB' : 'snapFbbIntB');
        if (frac) state(ops, tok, ['_blockFirstTsAll'], 'stateFbbFrac');
    }

    // V4 firstBlockBuyShare 窗口边界小数/整数
    const tfb = '0xvtfb';
    reg(ops, tfb);
    pt(ops, tfb, { wallet: 'w1', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000.5, li: 1, price: 1e-8 });
    pt(ops, tfb, { wallet: 'w2', bnb: 0.2, tok: 1e7, blk: 101, ts: T0 + 2000.5, li: 2, price: 1.1e-8 });
    const fbbP = new Map([['w1', 0.1], ['w2', 0.2]]);
    snapBuild(ops, tfb, T0 + 4000.5, 'snapFbFracExact', { _firstBlockBuyerBnb: fbbP });
    snapBuild(ops, tfb, T0 + 4000.25, 'snapFbFracBefore', { _firstBlockBuyerBnb: fbbP });
    snapBuild(ops, tfb, T0 + 4000.0, 'snapFbFracBefore2', { _firstBlockBuyerBnb: fbbP });
    const tfbi = '0xvtfbi';
    reg(ops, tfbi);
    pt(ops, tfbi, { wallet: 'w1', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000, li: 1, price: 1e-8 });
    pt(ops, tfbi, { wallet: 'w2', bnb: 0.2, tok: 1e7, blk: 101, ts: T0 + 2000, li: 2, price: 1.1e-8 });
    snapBuild(ops, tfbi, T0 + 4000, 'snapFbIntExact', { _firstBlockBuyerBnb: fbbP });
    snapBuild(ops, tfbi, T0 + 3999, 'snapFbIntBefore', { _firstBlockBuyerBnb: fbbP });

    // V5 vt / buyTime / buySignalAt 小数 → _pwRtWave elapsed 边界
    const tvw = '0xvtvw';
    reg(ops, tvw);
    patch(ops, tvw, {
        _positions: new Map([['p1', inertPos({ buyTime: T0 + 1200.25, buySignalAt: T0 + 1200.75 })]]),
        _lastPositionKey: 'p1',
    });
    const vwTicks = [
        { wallet: 'w1', tok: 1000, blk: 300, ts: T0 + 1500, li: 1 },
        { wallet: 'w1', type: 'sell', tok: 1000, blk: 300, ts: T0 + 2000, li: 2, vt: T0 + 2200.25 },
        { wallet: 'w1', tok: 2000, blk: 301, ts: T0 + 2100, li: 3 },
        { wallet: 'w1', type: 'sell', tok: 2000, blk: 301, ts: T0 + 2200, li: 4, vt: T0 + 11200.25 },
        { wallet: 'w1', tok: 3000, blk: 302, ts: T0 + 2300, li: 5 },
        { wallet: 'w1', type: 'sell', tok: 3000, blk: 302, ts: T0 + 2400, li: 6, vt: T0 + 11200.5 },
        { wallet: 'w1', tok: 4000, blk: 303, ts: T0 + 2500, li: 7 },
        { wallet: 'w1', type: 'sell', tok: 4000, blk: 303, ts: T0 + 2600, li: 8, vt: T0 + 1199.75 },
        { wallet: 'w1', tok: 5000, blk: 304, ts: T0 + 2700, li: 9 },
        { wallet: 'w1', type: 'sell', tok: 5000, blk: 304, ts: T0 + 8200.25, li: 10 },
        { wallet: 'w1', tok: 6000, blk: 305, ts: T0 + 2800, li: 11 },
        { wallet: 'w1', type: 'sell', tok: 6000, blk: 305, ts: T0 + 3000, li: 12, vt: T0 + 20000 },
        // 恰 elapsed=0 与 0.25ms（小数 buyTime/vt 边界）
        { wallet: 'w1', tok: 7000, blk: 306, ts: T0 + 2900, li: 13 },
        { wallet: 'w1', type: 'sell', tok: 7000, blk: 306, ts: T0 + 2950, li: 14, vt: T0 + 1200.25 },
        { wallet: 'w1', tok: 8000, blk: 307, ts: T0 + 3000, li: 15 },
        { wallet: 'w1', type: 'sell', tok: 8000, blk: 307, ts: T0 + 3050, li: 16, vt: T0 + 1200.5 },
    ];
    vwTicks.forEach((o) => pt(ops, tvw, o));
    snapBuild(ops, tvw, T0 + 10000, 'snapVtWave');
    state(ops, tvw, ['_positions'], 'stateVtWave');

    // V6 _bundleCountingSince 小数 vs firstTs（整数/小数）
    const tbc = '0xvtbc';
    reg(ops, tbc);
    patch(ops, tbc, { _bundleCountingSince: T0 + 500.5 });
    let li = 0;
    for (let i = 1; i <= 5; i++) pt(ops, tbc, { wallet: 'a' + i, bnb: 0.05, blk: 100, ts: T0 + 500.5, li: ++li });
    pt(ops, tbc, { wallet: 'z', bnb: 0.01, blk: 101, ts: T0 + 1500, li: ++li });
    for (let i = 1; i <= 5; i++) pt(ops, tbc, { wallet: 'b' + i, bnb: 0.05, blk: 200, ts: T0 + 500.25, li: ++li });
    pt(ops, tbc, { wallet: 'z', bnb: 0.01, blk: 201, ts: T0 + 2500, li: ++li });
    for (let i = 1; i <= 5; i++) pt(ops, tbc, { wallet: 'c' + i, bnb: 0.05, blk: 300, ts: T0 + 750.5, li: ++li });
    pt(ops, tbc, { wallet: 'z', bnb: 0.01, blk: 301, ts: T0 + 3500, li: ++li });
    snapBuild(ops, tbc, T0 + 4000, 'snapSinceFrac');
    state(ops, tbc, ['_bundleClusterTs', '_entryBundleBuyClusters', '_entryBundlePairMinGapSec'], 'stateSinceFrac');
    const tbci = '0xvtbci';
    reg(ops, tbci);
    patch(ops, tbci, { _bundleCountingSince: T0 + 500 });
    li = 0;
    for (let i = 1; i <= 5; i++) pt(ops, tbci, { wallet: 'a' + i, bnb: 0.05, blk: 100, ts: T0 + 500, li: ++li });
    pt(ops, tbci, { wallet: 'z', bnb: 0.01, blk: 101, ts: T0 + 1500, li: ++li });
    for (let i = 1; i <= 5; i++) pt(ops, tbci, { wallet: 'b' + i, bnb: 0.05, blk: 200, ts: T0 + 499, li: ++li });
    pt(ops, tbci, { wallet: 'z', bnb: 0.01, blk: 201, ts: T0 + 2500, li: ++li });
    snapBuild(ops, tbci, T0 + 3000, 'snapSinceInt');

    return mkDef('fa-t4e-vt-fractional-001', {
        config: cfgVt,
        description: 'TimeMs=f64 全链无截断（整数+小数各一套）：小数 now 对 `_bundleClusterFactors` cutoff 恰等留/-偏出；`bundledAvg` cutoff 小数；`_firstBigBuySinceFactors` age/tps 小数 now/firstTs；`firstBlockBuyShare` 窗口边界小数 now；vt/buyTime/buySignalAt 小数对 `_pwRtWave` elapsed 边界 0/10000/>10000/负/vt 优先/无 vt 回退 timestamp；`_bundleCountingSince` 小数与小数/整数 firstTs 比较（恰等计/<拒）',
        ops,
        notes: '必含 fixture；不得标 jsOnly。小数取 .25/.5/.75（T0 附近 f64 ulp≈0.000244ms）。',
    });
}

function buildRandom003() {
    return buildRandomT4e(903, {
        fixtureId: 'fa-t4e-random-003',
        n: 240, startBlock: 900, blockNullIndices: [25, 110, 190], walletPrefix: '0xj', txPrefix: 'rnd3',
        bnbChoices: [0, 0.0004, 0.002, 0.0049, 0.0099, 0.01, 0.02, 0.06, 0.09, 0.12, 0.22, 0.33, 0.55, 0.81],
        tokChoices: [0, 200, 500, 500, 1000, 1500, 2500, 1e7, 1e7],
        params: {
            bundleWinMs: 15000, bundlePumpMinWallets: 4, launchBundleWinMs: 20000,
            holderDustBnb: 0.01, earlyUniformDustBnb: 0.015, slowDevAvgWinMs: 45000,
            firstBlockWindowMs: 2500,
        },
        countingSince: T0 + 250.25,
        tokens: { direct: '0xrd3', ordered: '0xro3', unordered: '0xru3' },
        checkpoints: [60, 120, 180],
    });
}

// __MORE_BUILDERS__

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
    const out = H.executeFixture(decodedDef, { slice: 'M1-T4e', expectIds: def.expectIds });
    const actualEvents = out.events.length;
    if (def.eventsExpectCount !== undefined && actualEvents !== def.eventsExpectCount) {
        throw new Error(`${id}: eventsExpectCount 预测 ${def.eventsExpectCount} 实际 ${actualEvents}`);
    }
    const mode = def.projectionMode || 'full';
    const projection = {
        slice: 'M1-T4e',
        mode,
        sliceKeys: T4E_KEYS,
        sliceKeyCount: T4E_KEYS.length,
        sliceKeySha256: T4E_KEY_HASH,
        fullFactorsProjected: mode === 'full',
        projectionKeys: T4E_PROJECTION_KEYS,
        projectionKeyCount: T4E_PROJECTION_KEYS.length,
        factorKeysProjection: 'T4a∪T4b∪T4c∪T4e(281)',
        getFactorKeysSliceCount: 281,
        expectIds: def.expectIds,
    };
    if (mode === 'mixed') projection.modes = ['neededKeys', 'subset'];
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4e',
        file: id + '.json',
        module: 'richer-fa::t4e',
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        sourceSha256: SOURCE_SHA256,
        description: def.description,
        projection,
        expectIds: def.expectIds,
        eventsExpectCount: actualEvents,
        config: encode(def.config),
        clock: encode(def.clock),
        shared: encode(def.shared),
    };
    if (def.seed !== undefined) fixture.seed = def.seed;
    let notes = def.notes || '';
    const isoKeys = new Set();
    for (const op of def.ops) {
        if (op.op === 'patchTokenState' && op.fields) {
            for (const k of ['_evenBuyBuckets', '_slowDevBuyRing', '_firstBlockBuyerBnb']) {
                if (Object.prototype.hasOwnProperty.call(op.fields, k)) isoKeys.add(k);
            }
        }
    }
    if (isoKeys.size > 0) {
        notes += `${notes ? ' ' : ''}注：本 fixture 各 build 前 patchTokenState 隔离/种子 ${[...isoKeys].map((k) => '`' + k + '`').join('/')}（T4d/T4f 写点；T4e 独立验收不依赖这些写点）。`;
    }
    if (notes) fixture.notes = notes;
    if (def.pathDependent === true) fixture.pathDependent = true;
    if (def.jsOnlyExpectIds && def.jsOnlyExpectIds.length > 0) fixture.jsOnlyExpectIds = def.jsOnlyExpectIds;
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
    validateEncoded(fixture.projection, `projection[${fixture.fixtureId}]`);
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
    if (fixture.expectIds.length !== declared.size) throw new Error(`${fixture.fixtureId}: expectIds 长度不符`);
    for (const id of fixture.expectIds) if (!declared.has(id)) throw new Error(`${fixture.fixtureId}: expectIds 含未声明 ${id}`);
    const actual = new Set(Object.keys(fixture.expect));
    for (const id of declared) if (!actual.has(id)) throw new Error(`${fixture.fixtureId}: expect 缺 ${id}`);
    for (const id of actual) if (!declared.has(id)) throw new Error(`${fixture.fixtureId}: expect 多 ${id}`);
    if (!Array.isArray(fixture.events) || fixture.events.length !== fixture.eventsExpectCount) {
        throw new Error(`${fixture.fixtureId}: events 长度不符 eventsExpectCount`);
    }
    for (const bad of ['/Users/', '/var/folders', '/home/', os.tmpdir(), '__TMP__']) {
        if (text.includes(bad)) throw new Error(`${fixture.fixtureId}: 泄漏路径 ${bad}`);
    }
    const def = {
        ...fixture,
        ops: decode(fixture.ops),
        config: decode(fixture.config),
        clock: decode(fixture.clock),
        shared: decode(fixture.shared),
    };
    const out = H.executeFixture(def, { slice: 'M1-T4e', expectIds: fixture.expectIds });
    if (JSON.stringify(out.expect) !== JSON.stringify(fixture.expect)) throw new Error(`${fixture.fixtureId}: 重放 expect 不确定`);
    if (JSON.stringify(encode(out.events)) !== JSON.stringify(fixture.events)) throw new Error(`${fixture.fixtureId}: 重放 events 不确定`);
    if (out.jsOracle && JSON.stringify(encode(out.jsOracle)) !== JSON.stringify(fixture.jsOracle)) {
        throw new Error(`${fixture.fixtureId}: 重放 jsOracle 不确定`);
    }
    return { id: fixture.fixtureId, ops: fixture.ops.length, expectIds: actual.size, events: fixture.events.length };
}

// 自检辅助
function dec(fx, id) {
    if (!Object.prototype.hasOwnProperty.call(fx.expect, id)) throw new Error(`${fx.fixtureId}: 无 expect ${id}`);
    return decode(fx.expect[id]);
}
function snapDec(fx, id) {
    const v = dec(fx, id);
    if (v && typeof v === 'object' && v.factors && typeof v.factors === 'object') return v.factors;
    return v;
}
function assertEq(a, b, label) {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${label}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}
function assertClose(a, b, label, tol = 1e-9) {
    if (typeof a === 'number' && typeof b === 'number') {
        if (Number.isFinite(a) && Number.isFinite(b)) {
            if (!(Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)))) throw new Error(`${label}: ${a} != ${b}`);
            return;
        }
    }
    if (!Object.is(a, b)) throw new Error(`${label}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}
function assertHasAllT4e(f, label) {
    if (!f || typeof f !== 'object') throw new Error(`${label}: 非对象`);
    for (const k of T4E_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(f, k)) throw new Error(`${label}: 缺 T4e 键 ${k}`);
    }
    const allowed = new Set(T4E_PROJECTION_KEYS);
    for (const k of Object.keys(f)) if (!allowed.has(k)) throw new Error(`${label}: 非投影键 ${k}`);
}
function assertEmptyDefaults(f, label) {
    assertHasAllT4e(f, label);
    for (const k of T4E_EMPTY_ZERO_KEYS) if (!Object.is(f[k], 0)) throw new Error(`${label}: ${k} 应 0 得 ${JSON.stringify(f[k])}`);
    for (const k of T4E_EMPTY_NULL_KEYS) if (f[k] !== null) throw new Error(`${label}: ${k} 应 null 得 ${JSON.stringify(f[k])}`);
    if (f.bundledEffBuyers300 !== 1) throw new Error(`${label}: bundledEffBuyers300 应 1 得 ${f.bundledEffBuyers300}`);
}
function approxDeepEq(a, b, label, tol = 1e-9, skipKeys = new Set()) {
    if (typeof a === 'number' && typeof b === 'number') {
        if (Number.isFinite(a) && Number.isFinite(b)) {
            if (!(Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)))) {
                throw new Error(`${label}: 数值差 ${a} vs ${b}`);
            }
            return;
        }
        if (!Object.is(a, b)) throw new Error(`${label}: 非有限值差 ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
        return;
    }
    const ta = a === null ? 'null' : Array.isArray(a) ? 'array' : typeof a;
    const tb = b === null ? 'null' : Array.isArray(b) ? 'array' : typeof b;
    if (ta !== tb) throw new Error(`${label}: 类型差 ${ta} vs ${tb}`);
    if (ta === 'array') {
        if (a.length !== b.length) throw new Error(`${label}: 数组长度差 ${a.length} vs ${b.length}`);
        for (let i = 0; i < a.length; i++) approxDeepEq(a[i], b[i], `${label}[${i}]`, tol, skipKeys);
        return;
    }
    if (ta === 'object') {
        const ka = Object.keys(a).filter((k) => !skipKeys.has(k)).sort();
        const kb = Object.keys(b).filter((k) => !skipKeys.has(k)).sort();
        if (JSON.stringify(ka) !== JSON.stringify(kb)) throw new Error(`${label}: 键集差 ${ka} vs ${kb}`);
        for (const k of ka) approxDeepEq(a[k], b[k], `${label}.${k}`, tol, skipKeys);
        return;
    }
    if (!Object.is(a, b)) throw new Error(`${label}: 值差 ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

function checkDefault001(fx) {
    const s = snapDec(fx, 'snap');
    assertEmptyDefaults(s, 'default.snap');
    const sf = snapDec(fx, 'snapFrac');
    assertEmptyDefaults(sf, 'default.snapFrac');
    for (const k of T4E_KEYS) {
        if (!Object.is(s[k], sf[k])) throw new Error(`default: 小数 now 改变 T4e 键 ${k}: ${s[k]} vs ${sf[k]}`);
    }
    if (dec(fx, 'missing') !== null) throw new Error('default: missing 应 null');
    const st = dec(fx, 'state');
    for (const k of T4E_STATE_FIELDS_67) {
        if (!Object.prototype.hasOwnProperty.call(st, k)) throw new Error(`default.state 缺字段 ${k}`);
    }
    assertEq(st._blkCur, null, 'st._blkCur');
    assertEq(st._bundleBlocks, null, 'st._bundleBlocks');
    assertEq(st._pendingBundleBlock, null, 'st._pendingBundleBlock');
    assertEq(st._launchFrozen, null, 'st._launchFrozen');
    assertEq(st._launchWindowClosed, false, 'st._launchWindowClosed');
    assertEq(st._bundleCountingSince, null, 'st._bundleCountingSince');
    assertEq(st._entrySmallSellBundlePruneAt, 0, 'st._entrySmallSellBundlePruneAt');
    if (st._rtArrivalSeq !== undefined) throw new Error('default.state._rtArrivalSeq 应 undefined');
    assertEq(st._rtAmtBook, new Map(), 'st._rtAmtBook');
    assertEq(st._evenBuyBuckets, new Map(), 'st._evenBuyBuckets');
    assertEq(st._slowDevBuyRing, [], 'st._slowDevBuyRing');
    assertEq(st._firstBlockBuyerBnb, new Map(), 'st._firstBlockBuyerBnb');
    assertEq(st._rtTotalSells, 0, 'st._rtTotalSells');
    assertEq(st._sbEqBnbBlockSells, new Map(), 'st._sbEqBnbBlockSells');
    assertEq(st._walletFirstBuyTs, new Map(), 'st._walletFirstBuyTs');
    assertEq(st._positions, new Map(), 'st._positions');
    // keys
    const keys = dec(fx, 'keys');
    if (!(keys instanceof Set) || keys.size !== 281) throw new Error(`default.keys 应 281 Set 得 ${keys && keys.size}`);
    assertEq([...keys].sort(), T4E_FACTOR_KEYS_UNION, 'default.keys');
    for (const k of T4E_KEYS) if (!keys.has(k)) throw new Error(`default.keys 缺 T4e ${k}`);
    const o = decode(fx.jsOracle);
    const oracle = o.getFactorKeys[0];
    if (oracle.fullKeyCount !== 490) throw new Error(`default oracle 490 得 ${oracle.fullKeyCount}`);
    if (oracle.fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') throw new Error('default oracle sha 异常');
    const stats = dec(fx, 'stats');
    if (stats.ticksProcessed !== 0 || stats.factorsEmitted !== 0) throw new Error('default stats 异常');
    assertEq(dec(fx, 'tracked'), ['0xdefault'], 'default.tracked');
}

function checkBundle001(fx) {
    const p2 = snapDec(fx, 'snapP2');
    assertHasAllT4e(p2, 'bundle.snapP2');
    if (p2.bundleClusterSize !== 2 || p2.bundleClusterSharePct !== 83.3) throw new Error('bundle P2 size/share 异常');
    if (p2.bundleClusterAmountRatio !== 1.4999999999999998) throw new Error(`bundle P2 ratio 异常 ${p2.bundleClusterAmountRatio}`);
    if (p2.bundleClusterEvenGap !== 1 || p2.bundleClusterSameTrader !== 50) throw new Error('bundle P2 evenGap/sameTrader 异常');
    if (p2.bundleClusterHoldCircPct !== 66.7 || p2.top2BundleClusterHoldCircPct !== 100 || p2.top3BundleClusterHoldCircPct !== 100) throw new Error('bundle P2 hold 异常');
    if (p2.evenClusterGroups !== 0 || p2.evenClusterWallets !== 0 || p2.evenClusterHoldCircPct !== 0) throw new Error('bundle P2 even 应 0');
    const callP2 = dec(fx, 'callP2');
    if (callP2.factors.bundleClusterSize !== 2 || callP2.out.blk !== 100) throw new Error('bundle callP2 异常');
    assertEq(callP2.out.wallets, ['0xw1', '0xw2'], 'bundle callP2 wallets');
    assertEq(callP2.out.windowBuyBnb, 0.6, 'bundle callP2 windowBuyBnb');
    for (const k of T4E_BUNDLE_CLUSTER_11_KEYS) if (!Object.prototype.hasOwnProperty.call(callP2.factors, k)) throw new Error(`callP2 缺 ${k}`);
    if (Object.prototype.hasOwnProperty.call(callP2.factors, 'maxBlockBuyCircPct')) throw new Error('callP2 不应含 T4d maxBlockBuyCircPct');
    if (Object.prototype.hasOwnProperty.call(callP2.out, 'maxBlockBuyHoldTokens')) throw new Error('callP2 out 不应含 T4d maxBlockBuyHoldTokens');
    const stP2 = dec(fx, 'stateP2');
    assertEq(stP2._bundleEvents.length, 3, 'stateP2 bundleEvents');
    assertEq([...stP2._walletFirstBuyTs.keys()], ['0xw1', '0xw2', '0xw3'], 'stateP2 walletFirstBuyTs');
    assertEq(stP2._blockBuyAgg.get(100), { t: T0 + 1000, b: 2e7, bnbB: 0.5, wallets: new Set(['0xw1', '0xw2']) }, 'stateP2 blockBuyAgg[100]');
    assertEq(stP2._blockBuyAgg.get(101), { t: T0 + 2000, b: 1e7, bnbB: 0.1, wallets: new Set(['0xw3']) }, 'stateP2 blockBuyAgg[101]');

    const p3 = snapDec(fx, 'snapP3Even');
    if (p3.evenClusterHoldCircPct !== 100 || p3.evenClusterWallets !== 3 || p3.evenClusterGroups !== 1) throw new Error('bundle P3 even 异常');
    if (p3.bundleClusterSize !== 1 || p3.bundleClusterSharePct !== 33.3) throw new Error('bundle P3 cluster 异常');

    const e2 = snapDec(fx, 'snapEven2');
    // union = w1,w2,w3,w4,w5,w6；正净 = 100+60+40+20 = 220；circDen=300 → 73.333→73.3
    if (e2.evenClusterGroups !== 2 || e2.evenClusterWallets !== 6 || e2.evenClusterHoldCircPct !== 73.3) {
        throw new Error(`bundle even2 异常: ${JSON.stringify({ g: e2.evenClusterGroups, w: e2.evenClusterWallets, h: e2.evenClusterHoldCircPct })}`);
    }
    assertHasAllT4e(e2, 'bundle.snapEven2');
    const e2c = snapDec(fx, 'snapEven2Cap');
    // circDen = max(200, 225)=225 → 220/225*100=97.777→97.8
    if (e2c.evenClusterHoldCircPct !== 97.8) throw new Error(`bundle even2Cap 异常 ${e2c.evenClusterHoldCircPct}`);

    const cut = snapDec(fx, 'snapCut');
    if (cut.bundleClusterSize !== 1 || cut.bundleClusterSharePct !== 75) throw new Error(`bundle cut 异常 ${JSON.stringify({ s: cut.bundleClusterSize, sh: cut.bundleClusterSharePct })}`);
    const stCut = dec(fx, 'stateCut');
    assertEq(stCut._bundleEvents.map((e) => e.w), ['0xw1', '0xw2', '0xw3'], 'stateCut bundleEvents 保留全部到达行');
    const evCut = stCut._activityEvents.filter((e) => e.ts >= T0 + 2000).map((e) => e.bnb);
    assertEq(evCut, [0.3, 0.1], 'stateCut activity 窗内');

    const den = snapDec(fx, 'snapDen');
    // best block100 .15 rows2; winBuy .65; share 23.0769→23.1; ratio .1/.05=2; evenGap li [1,2]=1; sameTrader 50
    if (den.bundleClusterSize !== 2 || den.bundleClusterSharePct !== 23.1 || den.bundleClusterAmountRatio !== 2) {
        throw new Error(`bundle den 异常 ${JSON.stringify({ s: den.bundleClusterSize, sh: den.bundleClusterSharePct, r: den.bundleClusterAmountRatio })}`);
    }
    if (den.bundleClusterEvenGap !== 1 || den.bundleClusterSameTrader !== 50) throw new Error('bundle den evenGap/sameTrader 异常');

    const nu = snapDec(fx, 'snapNoUpper');
    // bundle best .2; winBuy = .5 + .5(future) = 1.0 → share 20
    if (nu.bundleClusterSize !== 1 || nu.bundleClusterSharePct !== 20) throw new Error(`bundle noUpper 异常 ${JSON.stringify({ s: nu.bundleClusterSize, sh: nu.bundleClusterSharePct })}`);

    const neg = snapDec(fx, 'snapNegShare');
    if (neg.bundleClusterSize !== 1 || !Object.is(neg.bundleClusterSharePct, -0)) throw new Error(`bundle negShare 异常 ${Object.is(neg.bundleClusterSharePct, -0)} ${neg.bundleClusterSharePct}`);
    if (neg.bundleClusterSameTrader !== 100) throw new Error('bundle negShare sameTrader 应 100');

    const circ = snapDec(fx, 'snapCirc');
    // 块100 buyers w1(-10),w2(+10) → hold 10; circTokens=0, Σ正=10 → circDen10 → 100
    if (circ.bundleClusterSize !== 2 || circ.bundleClusterHoldCircPct !== 100 || circ.top2BundleClusterHoldCircPct !== 100 || circ.top3BundleClusterHoldCircPct !== 100) {
        throw new Error(`bundle circ 异常 ${JSON.stringify({ hold: circ.bundleClusterHoldCircPct, t2: circ.top2BundleClusterHoldCircPct, t3: circ.top3BundleClusterHoldCircPct })}`);
    }
    const stCirc = dec(fx, 'stateCirc');
    if (stCirc._circTokens !== 0) throw new Error('stateCirc circTokens 应 0');
    assertEq(stCirc._walletNetTokens, new Map([['0xw1', -10], ['0xw2', 10]]), 'stateCirc walletNet');
    const circCap = snapDec(fx, 'snapCircPatch');
    if (circCap.bundleClusterHoldCircPct !== 50) throw new Error(`bundle circCap 应 50 得 ${circCap.bundleClusterHoldCircPct}`);

    const d = snapDec(fx, 'snapDefDirect');
    const o = snapDec(fx, 'snapDefOrdered');
    const r = snapDec(fx, 'snapDefReverse');
    for (const k of [...T4E_BUNDLE_CLUSTER_11_KEYS, 'evenClusterHoldCircPct', 'evenClusterWallets', 'evenClusterGroups']) {
        assertEq(o[k], d[k], `bundle ordered ${k}`);
        assertEq(r[k], d[k], `bundle reverse ${k}`);
    }
    if (d.bundleClusterSize !== 2 || d.bundleClusterSharePct !== 85.7 || d.bundleClusterAmountRatio !== 2) throw new Error(`bundle defDirect 异常 ${JSON.stringify({ s: d.bundleClusterSize, sh: d.bundleClusterSharePct, r: d.bundleClusterAmountRatio })}`);

    const tie = snapDec(fx, 'snapTraderTie');
    if (tie.bundleClusterSameTrader !== 100) throw new Error(`bundle traderTie sameTrader 应 100 得 ${tie.bundleClusterSameTrader}`);
}

function checkLaunch001(fx) {
    const p4 = snapDec(fx, 'snapP4');
    assertHasAllT4e(p4, 'launch.snapP4');
    const expP4 = {
        launchBundleClusterSize: 5, launchBundleClusterSharePct: 60, launchEqualClusterWallets: 5,
        launchEqualClusterBnb: 0.15, launchBigBuyBnb: 0, launchFirstBlockWallets: 5,
        launchFirstWaveWallets: 10, launchSellBundleClusterSize: 0, launchBuyBundleWaves: 2,
        launchBuyBundleDominancePct: 100, launchBundleWaveMinWallets: 5, launchBundleWaveMaxBnb: 0.15,
        launchBundleWaveMaxWalletBnb: 0.03, launchFirstSecondBuyBnb: 0.25,
        launchPostFirstSecondMaxWalletBuyBnb: 0,
    };
    for (const [k, v] of Object.entries(expP4)) assertEq(p4[k], v, `launch P4 ${k}`);
    const stP4 = dec(fx, 'stateP4');
    if (stP4._launchWindowClosed !== true) throw new Error('launch P4 应关窗');
    if (!stP4._launchFrozen || typeof stP4._launchFrozen !== 'object') throw new Error('launch P4 _launchFrozen 应冻结对象');
    if (stP4._launchFirstBuys.size !== 10) throw new Error(`launch P4 firstBuys 应 10 得 ${stP4._launchFirstBuys.size}`);
    if (stP4._launchFirstBuys.has('0xz')) throw new Error('launch P4 出窗触发行不应入 launchFirstBuys');
    if (!stP4._walletFirstBuyTs.has('0xz')) throw new Error('launch P4 出窗行 _walletFirstBuyTs 仍应推进');
    if (stP4._launchBlkFirstTs.has(102)) throw new Error('launch P4 出窗行块 102 不应入 _launchBlkFirstTs');
    assertEq(Object.keys(stP4._launchFrozen), [
        'launchBundleClusterSize', 'launchBundleClusterSharePct', 'launchEqualClusterWallets',
        'launchEqualClusterBnb', 'launchFirstBlockWallets', 'launchFirstWaveWallets',
        'launchBigBuyBnb', 'launchSellBundleClusterSize', 'launchBuyBundleWaves',
        'launchBuyBundleDominancePct', 'launchBundleWaveMinWallets', 'launchBundleWaveMaxBnb',
        'launchBundleWaveMaxWalletBnb', 'launchFirstSecondBuyBnb', 'launchPostFirstSecondMaxWalletBuyBnb',
    ], 'launch P4 frozen keys');

    const t172 = snapDec(fx, 'snapT172');
    if (t172.launchBigBuyBnb !== 1.1176 || t172.launchEqualClusterWallets !== 0 || t172.launchEqualClusterBnb !== 0) {
        throw new Error(`launch T172 异常 ${JSON.stringify({ big: t172.launchBigBuyBnb, eqW: t172.launchEqualClusterWallets, eqB: t172.launchEqualClusterBnb })}`);
    }
    const t172r = snapDec(fx, 'snapT172Round');
    if (t172r.launchBigBuyBnb !== 0.69) throw new Error(`launch T172Round 异常 ${t172r.launchBigBuyBnb}`);

    const b = snapDec(fx, 'snapBoundary');
    assertHasAllT4e(b, 'launch.snapBoundary');
    if (b.launchFirstBlockWallets !== 3) throw new Error(`launch boundary f0 应 3 得 ${b.launchFirstBlockWallets}`);
    if (b.launchBundleClusterSize !== 3 || b.launchBundleClusterSharePct !== 42.9) throw new Error(`launch boundary size/share 异常 ${b.launchBundleClusterSize}/${b.launchBundleClusterSharePct}`);
    if (b.launchEqualClusterWallets !== 7 || b.launchEqualClusterBnb !== 0.14) throw new Error(`launch boundary eq 异常 ${b.launchEqualClusterWallets}/${b.launchEqualClusterBnb}`);
    if (b.launchFirstSecondBuyBnb !== 0.08 || b.launchPostFirstSecondMaxWalletBuyBnb !== 0.02) throw new Error(`launch boundary firstSecond 异常 ${b.launchFirstSecondBuyBnb}/${b.launchPostFirstSecondMaxWalletBuyBnb}`);
    if (b.launchBuyBundleWaves !== 0 || b.launchBundleWaveMinWallets !== 0 || b.launchBundleWaveMaxBnb !== 0) throw new Error('launch boundary 不足 2 波三键应 0');
    const stB = dec(fx, 'stateBoundary');
    if (stB._launchWindowClosed !== false) throw new Error('launch boundary 恰等应不关窗');
    if (stB.firstTickAt !== T0 + 1000.25) throw new Error(`launch boundary firstTickAt 精度丢失 ${stB.firstTickAt}`);
    if (stB._launchBlkFirstTs.get(104) !== T0 + 6000.25) throw new Error('launch boundary blkFirstTs 小数丢失');

    const c = snapDec(fx, 'snapClosed');
    assertHasAllT4e(c, 'launch.snapClosed');
    // 关窗时快照=boundary 窗内数据（不含触发行 105 及之后）
    for (const k of LAUNCH_15_KEYS) assertEq(c[k], b[k], `launch closed ${k} 应等于关窗前快照`);
    const stC = dec(fx, 'stateClosed');
    if (stC._launchWindowClosed !== true || !stC._launchFrozen) throw new Error('launch closed 应已冻结');
    if (stC._launchFirstBuys.has('wz')) throw new Error('launch closed 触发行 wz 不入 firstBuys');
    if (stC._launchFirstBuys.size !== 7) throw new Error(`launch closed firstBuys 应 7 得 ${stC._launchFirstBuys.size}`);
    if (!stC._walletFirstBuyTs.has('wz')) throw new Error('launch closed 关窗后 walletFirstBuyTs 仍应推进');
    if (stC._bundleEvents.length !== 8) throw new Error(`launch closed bundleEvents 应 8 得 ${stC._bundleEvents.length}`); // 7 窗内首买 + wz 首次 + w1 不重复
    if (stC._launchBlkFirstTs.has(105)) throw new Error('launch closed 触发行块 105 不入 blkFirstTs');
    if (stC._launchWalletBuys.has('wz')) throw new Error('launch closed wz 不入 launchWalletBuys');

    const prio = snapDec(fx, 'snapPrio');
    if (prio.launchBundleClusterSize !== 3 || prio.launchFirstBlockWallets !== 2) throw new Error(`launch prio 异常 ${prio.launchBundleClusterSize}/${prio.launchFirstBlockWallets}`);
    if (prio.launchBundleClusterSharePct !== 42.9) throw new Error(`launch prio share 异常 ${prio.launchBundleClusterSharePct}`);

    const eq3 = snapDec(fx, 'snapEq3');
    if (eq3.launchEqualClusterWallets !== 3 || eq3.launchEqualClusterBnb !== 0.3) throw new Error(`launch eq3 异常 ${eq3.launchEqualClusterWallets}/${eq3.launchEqualClusterBnb}`);
    const eq2 = snapDec(fx, 'snapEq2');
    if (eq2.launchEqualClusterWallets !== 0 || eq2.launchEqualClusterBnb !== 0) throw new Error('launch eq2 应归 0');
    const eqDust = snapDec(fx, 'snapEqDust');
    if (eqDust.launchEqualClusterWallets !== 0 || eqDust.launchBundleClusterSize !== 0 || eqDust.launchFirstBlockWallets !== 0) throw new Error('launch eqDust 应 0');
    const raw = snapDec(fx, 'snapRawDust0');
    if (raw.launchBundleClusterSize !== 3 || raw.launchFirstBlockWallets !== 3 || raw.launchEqualClusterWallets !== 0) throw new Error(`launch rawDust0 异常 ${raw.launchBundleClusterSize}/${raw.launchFirstBlockWallets}/${raw.launchEqualClusterWallets}`);

    const cum = snapDec(fx, 'snapCumDust');
    // 单钱包累计 .015 过 holderDustBnb(.015) → sized 计；e.bnb 用首买 .014；cluster size1 share 100
    if (cum.launchBundleClusterSize !== 1 || cum.launchBundleClusterSharePct !== 93.3 || cum.launchFirstBlockWallets !== 1) throw new Error(`launch cumDust 异常 ${JSON.stringify({ s: cum.launchBundleClusterSize, sh: cum.launchBundleClusterSharePct, f0: cum.launchFirstBlockWallets })}`);

    const wc = snapDec(fx, 'snapWaveCum');
    // 块200 每钱包 .005 累计 .015 过 waveDust；block200 n=5 bnb .025; block201 n=5 bnb .05 → waves 2
    if (wc.launchBuyBundleWaves !== 2 || wc.launchBundleWaveMinWallets !== 5 || wc.launchBundleWaveMaxBnb !== 0.05 || wc.launchBundleWaveMaxWalletBnb !== 0.01) {
        throw new Error(`launch waveCum 异常 ${JSON.stringify({ w: wc.launchBuyBundleWaves, min: wc.launchBundleWaveMinWallets, max: wc.launchBundleWaveMaxBnb, mw: wc.launchBundleWaveMaxWalletBnb })}`);
    }
    if (wc.launchBuyBundleDominancePct !== 100 || wc.launchBundleClusterSize !== 5 || wc.launchBundleClusterSharePct !== 33.3) throw new Error(`launch waveCum dominance/share 异常 ${wc.launchBuyBundleDominancePct}/${wc.launchBundleClusterSize}/${wc.launchBundleClusterSharePct}`);

    const sc = snapDec(fx, 'snapSellCluster');
    if (sc.launchSellBundleClusterSize !== 4) throw new Error(`launch sellCluster 应 4 得 ${sc.launchSellBundleClusterSize}`);

    const nw = snapDec(fx, 'snapNullWallet');
    if (nw.launchBundleClusterSize !== 5 || nw.launchBundleClusterSharePct !== 16.7 || nw.launchEqualClusterWallets !== 5 || nw.launchEqualClusterBnb !== 0.1) throw new Error(`launch nullWallet 异常 ${nw.launchBundleClusterSize}/${nw.launchBundleClusterSharePct}/${nw.launchEqualClusterWallets}/${nw.launchEqualClusterBnb}`);
    const stN = dec(fx, 'stateNullWallet');
    if (stN._launchBuyBnb !== 0.6) throw new Error(`launch nullWallet _launchBuyBnb 应 .6 得 ${stN._launchBuyBnb}`);
    if (stN._launchWalletBuys.size !== 5) throw new Error('launch nullWallet walletBuys 应 5');
    assertEq([...stN._launchBlockBuys.get(600).keys()].length, 5, 'launch nullWallet blockBuys 应 5 钱包');

    const ftn = snapDec(fx, 'snapFirstTickNull');
    assertHasAllT4e(ftn, 'launch.snapFirstTickNull');
    if (ftn.launchBundleClusterSize !== 0 || ftn.launchSellBundleClusterSize !== 0) throw new Error('launch firstTickNull 应全 0 冻结');
    const stF = dec(fx, 'stateFirstTickNull');
    if (stF.firstTickAt !== null) throw new Error('stateFirstTickNull firstTickAt 应 null');
    if (stF._launchWindowClosed !== true) throw new Error('stateFirstTickNull 应立即冻结');
    if (!stF._launchFrozen || stF._launchFrozen.launchBundleClusterSize !== 0) throw new Error('stateFirstTickNull frozen 应全 0');
}


function checkLaunchDefer001(fx) {
    const d = snapDec(fx, 'snapDirect');
    const c = snapDec(fx, 'snapChain');
    const l = snapDec(fx, 'snapLateFirst');
    const r = snapDec(fx, 'snapReverse');
    for (const s of [d, c, l, r]) assertHasAllT4e(s, 'launch-defer');
    for (const k of LAUNCH_15_KEYS) assertEq(c[k], d[k], `launch-defer chain ${k}`);
    if (d.launchBundleClusterSize !== 5 || d.launchFirstBlockWallets !== 5 || d.launchFirstWaveWallets !== 8 || d.launchEqualClusterWallets !== 7) {
        throw new Error(`launch-defer direct 异常 ${JSON.stringify({ s: d.launchBundleClusterSize, f0: d.launchFirstBlockWallets, w: d.launchFirstWaveWallets, eq: d.launchEqualClusterWallets })}`);
    }
    for (const [name, s] of [['lateFirst', l], ['reverse', r]]) {
        for (const k of LAUNCH_15_KEYS) if (s[k] !== 0) throw new Error(`launch-defer ${name} ${k} 应 0 得 ${s[k]}`);
    }
    const stD = dec(fx, 'stateDirect');
    if (stD._launchWindowClosed !== true || !stD._launchFrozen) throw new Error('launch-defer direct 应关窗冻结');
    if (stD._launchFirstBuys.size !== 8) throw new Error(`launch-defer direct firstBuys 应 8 得 ${stD._launchFirstBuys.size}`);
    if (stD._walletFirstBuyTs.size !== 9 || stD._bundleEvents.length !== 9) throw new Error('launch-defer direct 关窗后 walletFirstBuyTs/bundleEvents 应 9');
    if (stD._launchBlkFirstTs.has(103)) throw new Error('launch-defer direct 触发行块 103 不入 blkFirstTs');
    if (stD._launchBlkFirstTs.size !== 3) throw new Error(`launch-defer direct blkFirstTs 应 3 得 ${stD._launchBlkFirstTs.size}`);
    const stL = dec(fx, 'stateLateFirst');
    if (stL._launchWindowClosed !== true || !stL._launchFrozen) throw new Error('launch-defer lateFirst 应关窗冻结');
    if (stL._launchFirstBuys.size !== 0) throw new Error(`launch-defer lateFirst firstBuys 应 0 得 ${stL._launchFirstBuys.size}`);
    if (stL._walletFirstBuyTs.size !== 9 || stL._bundleEvents.length !== 9) throw new Error('launch-defer lateFirst 关窗后 walletFirstBuyTs/bundleEvents 应 9');
    if (stL._launchBlkFirstTs.size !== 0) throw new Error(`launch-defer lateFirst blkFirstTs 应 0 得 ${stL._launchBlkFirstTs.size}`);
    // 事件两段
    for (const e of fx.events) assertHasAllT4e(e.factors, `launch-defer.event.${e.tokenAddress}`);
    if (fx.events.length !== 6) throw new Error(`launch-defer events 应 6 得 ${fx.events.length}`);
    const e0 = fx.events[0].factors, e3 = fx.events[3].factors;
    if (e0.launchSellBundleClusterSize !== 0) throw new Error(`launch-defer 价格段 emit launchSellCluster 应 0 得 ${e0.launchSellBundleClusterSize}`);
    if (e3.launchSellBundleClusterSize !== 1) throw new Error(`launch-defer 钱包段 emit launchSellCluster 应 1 得 ${e3.launchSellBundleClusterSize}`);
}

function checkBlocktables001(fx) {
    const p23 = snapDec(fx, 'snapP23');
    assertHasAllT4e(p23, 'bt.snapP23');
    if (p23.bundleBlockDensityPct !== 100 || p23.bundle2WalletBnbSharePct !== 100) throw new Error('bt P23 density/bundle2 异常');
    if (p23.microBundleBlockCount !== 4 || p23.microBundleBlockStreak !== 2) throw new Error(`bt P23 micro 异常 ${p23.microBundleBlockCount}/${p23.microBundleBlockStreak}`);
    if (p23.smallBundle5WalletBuyerSharePct !== 88.89) throw new Error(`bt P23 small5 应 88.89 得 ${p23.smallBundle5WalletBuyerSharePct}`);
    if (p23.buyAmountCoreCount !== 27 || p23.buyAmountCoreRatio !== 1) throw new Error(`bt P23 core 异常 ${p23.buyAmountCoreCount}/${p23.buyAmountCoreRatio}`);
    const stP23 = dec(fx, 'stateP23');
    if (stP23._buyBlockCount !== 4 || stP23._bundleBlockCount !== 4) throw new Error('bt stateP23 closed 计数异常');
    assertEq(stP23._buyBlockWinRing, [600, 601, 602, 603], 'bt stateP23 ring');
    assertEq(stP23._buyBlocks.get(602).wallets.size, 3, 'bt stateP23 block602 wallets');

    const d3 = snapDec(fx, 'snapDens3');
    if (d3.bundleBlockDensityPct !== null) throw new Error(`bt dens3 density 应 null 得 ${d3.bundleBlockDensityPct}`);
    if (d3.bundle2WalletBnbSharePct !== 0) throw new Error('bt dens3 bundle2 应 0');
    const d4 = snapDec(fx, 'snapDens4');
    if (d4.bundleBlockDensityPct !== 0) throw new Error(`bt dens4 density 应 0 得 ${d4.bundleBlockDensityPct}`);

    const lg = snapDec(fx, 'snapLarge');
    if (lg.bundle2WalletBnbSharePct !== 40) throw new Error(`bt large bundle2 应 40 得 ${lg.bundle2WalletBnbSharePct}`);
    const stLg = dec(fx, 'stateLarge');
    if (stLg._buyBlockCount !== 3) throw new Error(`bt large closed 应 3 得 ${stLg._buyBlockCount}`);
    const b800 = stLg._buyBlocks.get(800), b801 = stLg._buyBlocks.get(801), b802 = stLg._buyBlocks.get(802);
    if (!b800 || b800.large !== false || b800.bundle !== false || b800.two !== true || b800.bnb !== 0.4) throw new Error(`bt large b800 异常 ${JSON.stringify({ l: b800 && b800.large, b: b800 && b800.bundle, t: b800 && b800.two, n: b800 && b800.bnb })}`);
    if (!b801 || b801.large !== true || b801.bundle !== true || b801.two !== false) throw new Error('bt large b801 异常');
    if (!b802 || b802.large !== false || b802.bundle !== false || b802.two !== false || b802.bnb !== 0.3) throw new Error('bt large b802 异常');

    const du = snapDec(fx, 'snapDustBt');
    const stDu = dec(fx, 'stateDustBt');
    const b900 = stDu._buyBlocks.get(900);
    if (!b900 || b900.bnb !== 0.02 || b900.wallets.size !== 1 || !b900.wallets.has('w2')) throw new Error('bt dust b900 异常');
    if (stDu._buyBlocks.has(901) === false) throw new Error('bt dust b901 应存在');
    assertEq(stDu._blockBuyWalletBnbAll.get(900), new Map([['w1', 0.0099], ['w2', 0.02]]), 'bt dust walletBnbAll[900]');
    assertEq(stDu._blockBuyWalletsAll.get(900), new Set(['w1', 'w2']), 'bt dust walletsAll[900]');
    assertClose(stDu._blockBuyBnbAll.get(900), 0.0299, 'bt dust bnbAll[900]', 1e-12);
    const agg900 = stDu._blockBuyAgg.get(900);
    if (!agg900 || agg900.t !== T0 + 1000 || agg900.b !== 2e7) throw new Error('bt dust blockBuyAgg[900] 异常');
    assertClose(agg900.bnbB, 0.0299, 'bt dust blockBuyAgg bnbB', 1e-12);
    if (stDu._buyBlockCount !== 1) throw new Error('bt dust closed 应 1');

    const win = snapDec(fx, 'snapWin');
    if (win.bundle2WalletBnbShareWinPct !== 100 || win.bundle2WalletBnbShareWin32Pct !== 85.71) throw new Error(`bt win Win 异常 ${win.bundle2WalletBnbShareWinPct}/${win.bundle2WalletBnbShareWin32Pct}`);
    if (win.bundle2WalletBnbSharePct !== 82.76 || win.bundleBlockDensityPct !== 0) throw new Error(`bt win share/density 异常 ${win.bundle2WalletBnbSharePct}/${win.bundleBlockDensityPct}`);
    if (win.maxBlockBuyBnb !== 0.1 || win.top2BlockBuyBnb !== 0.2) throw new Error('bt win max/top2 异常');
    if (win.buyAmountCoreCount !== 59 || win.buyAmountCoreRatio !== 1) throw new Error(`bt win core 异常 ${win.buyAmountCoreCount}/${win.buyAmountCoreRatio}`);
    if (win.smallBundle5WalletBuyerSharePct !== 0 || win.bundle4WalletBuyerSharePct !== 0 || win.bundle4WalletPerWalletMedianBnb !== null) throw new Error('bt win bundle4/small5 异常');
    const stWin = dec(fx, 'stateWin');
    if (stWin._buyBlockWinRing.length !== 32 || stWin._buyBlockWinRing[0] !== 1002 || stWin._buyBlockWinRing[31] !== 1033) throw new Error('bt win ring 异常');
    if (stWin._buyBlockCount !== 34) throw new Error(`bt win closed 应 34 得 ${stWin._buyBlockCount}`);

    const b4 = snapDec(fx, 'snapB4');
    if (b4.bundle4WalletBuyerSharePct !== 100 || b4.bundle4WalletPerWalletMedianBnb !== 0.15) throw new Error(`bt b4 异常 ${b4.bundle4WalletBuyerSharePct}/${b4.bundle4WalletPerWalletMedianBnb}`);
    const stB4 = dec(fx, 'stateB4');
    if (stB4._multiWalletBlockBuyers.size !== 11 || stB4._buyerAddresses.size !== 11) throw new Error('bt b4 state 集大小异常');

    const s5m = snapDec(fx, 'snapS5Mid');
    if (s5m.smallBundle5WalletBuyerSharePct !== 100) throw new Error(`bt S5Mid 应 100 得 ${s5m.smallBundle5WalletBuyerSharePct}`);
    const s5q = snapDec(fx, 'snapS5Qual');
    if (s5q.smallBundle5WalletBuyerSharePct !== 54.55) throw new Error(`bt S5Qual 应 54.55 得 ${s5q.smallBundle5WalletBuyerSharePct}`);
    const s5d = snapDec(fx, 'snapS5Drop');
    if (s5d.smallBundle5WalletBuyerSharePct !== 50) throw new Error(`bt S5Drop 应 50 得 ${s5d.smallBundle5WalletBuyerSharePct}`);
    const stS5 = dec(fx, 'stateS5');
    assertEq([...stS5._smallBundle5BlockQualified], [501], 'bt S5 qualified');
    if (stS5._smallBundle5WalletBlockCount.size !== 6) throw new Error(`bt S5 counts size 应 6 得 ${stS5._smallBundle5WalletBlockCount.size}`);
    for (const v of stS5._smallBundle5WalletBlockCount.values()) if (v !== 1) throw new Error('bt S5 counts 应全 1');
    if (stS5._buyerAddresses.size !== 12) throw new Error(`bt S5 buyers 应 12 得 ${stS5._buyerAddresses.size}`);

    const mi = snapDec(fx, 'snapMicro');
    if (mi.microBundleBlockCount !== 5 || mi.microBundleBlockStreak !== 3) throw new Error(`bt micro 异常 ${mi.microBundleBlockCount}/${mi.microBundleBlockStreak}`);

    const co = snapDec(fx, 'snapCore');
    if (co.buyAmountCoreCount !== 4 || co.buyAmountCoreRatio !== 5) throw new Error(`bt core 异常 ${co.buyAmountCoreCount}/${co.buyAmountCoreRatio}`);
    const stCo = dec(fx, 'stateCore');
    assertEq(stCo._buyAmountsAll, [0.005, 0.02, 0.04, 0.1, 0.2, 0.05], 'bt stateCore amounts');
    if (stCo._maxSingleBuyTickBnb !== 0.2) throw new Error('bt stateCore maxSingle 应 0.2');
    const co0 = snapDec(fx, 'snapCore0');
    if (co0.buyAmountCoreCount !== 0 || co0.buyAmountCoreRatio !== null) throw new Error('bt core0 异常');
    const co1 = snapDec(fx, 'snapCore1');
    if (co1.buyAmountCoreCount !== 1 || co1.buyAmountCoreRatio !== null) throw new Error('bt core1 异常');

    const ms = snapDec(fx, 'snapMaxSingle');
    if (ms.maxSingleBuyTickBnb !== 0.25) throw new Error(`bt maxSingle 应 0.25 得 ${ms.maxSingleBuyTickBnb}`);
    const stMs = dec(fx, 'stateMaxSingle');
    if (stMs._maxSingleBuyTickBnb !== 0.25) throw new Error('bt stateMaxSingle 异常');

    const bn = snapDec(fx, 'snapBlockNull');
    if (bn.curBlockTotalBnb !== null || bn.curBlockBuyBnb !== null || bn.curBlockSellSharePct !== null || bn.curBlockChgPct !== null) throw new Error('bt blockNull curBlock 应全 null');
    if (bn.launchEqualClusterWallets !== 3 || bn.launchEqualClusterBnb !== 0.15) throw new Error(`bt blockNull launchEqual 异常 ${bn.launchEqualClusterWallets}/${bn.launchEqualClusterBnb}`);
    if (bn.launchFirstBlockWallets !== 0 || bn.launchFirstWaveWallets !== 0 || bn.launchBundleClusterSize !== 0) throw new Error('bt blockNull launch 应 0');
    if (bn.bundleClusterSize !== 0 || bn.evenClusterGroups !== 0 || bn.entryBundleBuyClusters !== 0) throw new Error('bt blockNull cluster 应 0');
    if (bn.blockLiquidityMedBnb !== null || bn.blockLiquidityCv !== null || bn.singleSellerBlockSellBnb !== 0) throw new Error('bt blockNull liq 异常');
    if (bn.maxSingleBuyTickBnb !== 0.05) throw new Error('bt blockNull maxSingle 异常');
    if (bn.buyAmountCoreCount !== 3 || bn.buyAmountCoreRatio !== 1) throw new Error('bt blockNull core 异常');
    const stBn = dec(fx, 'stateBlockNull');
    assertEq(stBn._buyAmountsAll, [0.05, 0.05, 0.05], 'bt blockNull amounts');
    if (stBn._blockBuyAgg.size !== 0 || stBn._blockBuyWalletsAll.size !== 0 || stBn._blockBuyBnbAll.size !== 0 || stBn._blockBuyWalletBnbAll.size !== 0) throw new Error('bt blockNull block maps 应空');
    if (stBn._launchFirstBuys.size !== 3 || stBn._launchBlockBuys.size !== 0 || stBn._launchWalletBuys.size !== 3) throw new Error('bt blockNull launch maps 异常');
    if (stBn._buyBlocks !== null || stBn._bundleBlocks !== null || stBn._blockLiqMap !== null) throw new Error('bt blockNull lazy maps 应 null');
    if (stBn._maxSingleBuyTickBnb !== 0.05 || stBn._walletFirstBuyTs.size !== 3 || stBn._bundleEvents.length !== 3) throw new Error('bt blockNull misc 异常');

    const d = snapDec(fx, 'snapBtDirect');
    const o = snapDec(fx, 'snapBtOrdered');
    const r = snapDec(fx, 'snapBtReverse');
    approxDeepEq(d, o, 'bt ordered vs direct');
    approxDeepEq(d, r, 'bt reverse vs direct');
    if (d.curBlockTotalBnb !== 0.0625 || d.blockLiquidityMedBnb === null) throw new Error('bt direct 基本值异常');
}


function checkFirstblock001(fx) {
    const early = snapDec(fx, 'snapEarly');
    assertHasAllT4e(early, 'fb.snapEarly');
    if (early.firstBlockBuyShare !== null) throw new Error('fb early share 应 null');
    if (early.firstBlockBuySupplyPct !== 30) throw new Error(`fb early supply 应 30 得 ${early.firstBlockBuySupplyPct}`);
    if (early.firstBlockRiseFromLaunchPct !== 122.41) throw new Error(`fb early rise 应 122.41 得 ${early.firstBlockRiseFromLaunchPct}`);
    if (early.firstBlockBuyAmountSharePct !== 100 || early.firstBlockBuyTotalBnb !== 0.3 || early.firstBlockBuyMaxWalletBnb !== 0.2) throw new Error('fb early 其余异常');
    const late = snapDec(fx, 'snapLate');
    if (late.firstBlockBuyShare !== 0.4285714285714286) throw new Error(`fb late share 异常 ${late.firstBlockBuyShare}`);
    if (late.firstBlockBuySupplyPct !== 30 || late.firstBlockRiseFromLaunchPct !== 122.41 || late.firstBlockBuyAmountSharePct !== 42.86) throw new Error('fb late 异常');
    if (late.firstBlockBuyTotalBnb !== 0.3 || late.firstBlockBuyMaxWalletBnb !== 0.2) throw new Error('fb late total/max 异常');
    const stP12 = dec(fx, 'stateP12');
    if (stP12.firstBlockNumber !== 100 || stP12._firstBuyAt !== T0 + 1000) throw new Error('fb stateP12 锚异常');
    assertClose(stP12._firstBlockBuyBnb, 0.3, 'fb stateP12 firstBlockBuyBnb', 1e-12);
    if (stP12._firstBlockBuyTokens !== 3e8 || stP12._firstBlockLastRelPriceBnb !== 1e-8) throw new Error('fb stateP12 首块累计异常');
    assertClose(stP12._firstBlockBuyBnbAmount, 0.3, 'fb stateP12 firstBlockBuyBnbAmount', 1e-12);
    assertClose(stP12.totalBuyBnb, 0.7, 'fb stateP12 totalBuyBnb', 1e-12);

    const b0 = snapDec(fx, 'snapBnb0');
    if (b0.firstBlockBuyShare !== 0) throw new Error(`fb bnb0 share 应 0 得 ${b0.firstBlockBuyShare}`);
    if (b0.firstBlockBuySupplyPct !== 1) throw new Error(`fb bnb0 supply 应 1 得 ${b0.firstBlockBuySupplyPct}`);
    if (b0.firstBlockBuyAmountSharePct !== 0 || b0.firstBlockBuyTotalBnb !== 0) throw new Error('fb bnb0 amount 异常');
    if (b0.firstBlockBuyMaxWalletBnb !== null) throw new Error('fb bnb0 maxWallet 应 null');
    if (b0.firstBlockRiseFromLaunchPct !== null) throw new Error(`fb bnb0 rise 应 null（首 tick bnb=0 非可靠价）得 ${b0.firstBlockRiseFromLaunchPct}`);

    const sf = snapDec(fx, 'snapSellFirst');
    if (sf.firstBlockBuySupplyPct !== 0 || sf.firstBlockBuyTotalBnb !== 0 || sf.firstBlockBuyAmountSharePct !== null || sf.firstBlockBuyShare !== null) throw new Error('fb sellFirst 异常');
    if (sf.firstBlockRiseFromLaunchPct !== 122.41 || sf.firstBlockBuyMaxWalletBnb !== null) throw new Error('fb sellFirst rise/max 异常');
    const st2 = snapDec(fx, 'snapSellThenBuy');
    if (st2.firstBlockBuyShare !== 1 || st2.firstBlockBuyAmountSharePct !== 0 || st2.firstBlockBuySupplyPct !== 0 || st2.firstBlockBuyTotalBnb !== 0) throw new Error(`fb sellThenBuy 异常 ${JSON.stringify({ sh: st2.firstBlockBuyShare, a: st2.firstBlockBuyAmountSharePct, s: st2.firstBlockBuySupplyPct, t: st2.firstBlockBuyTotalBnb })}`);
    if (st2.firstBlockRiseFromLaunchPct !== 122.41) throw new Error('fb sellThenBuy rise 异常');

    const wE = snapDec(fx, 'snapWinEarly');
    const wL = snapDec(fx, 'snapWinLate');
    if (wE.firstBlockBuyShare !== null) throw new Error('fb winEarly share 应 null');
    if (wL.firstBlockBuyShare !== 1) throw new Error(`fb winLate share 应 1 得 ${wL.firstBlockBuyShare}`);
    const stW = dec(fx, 'stateWin2k');
    if (stW._firstBuyAt !== T0 + 1000.5) throw new Error('fb stateWin2k firstBuyAt 精度丢失');
    assertClose(stW.totalBuyBnb, 0.5, 'fb stateWin2k totalBuyBnb', 1e-12);
    assertClose(stW._firstBlockBuyBnb, 0.5, 'fb stateWin2k firstBlockBuyBnb', 1e-12);

    const m1 = snapDec(fx, 'snapMaxW1'), m2 = snapDec(fx, 'snapMaxWNeg'), m3 = snapDec(fx, 'snapMaxWZero'), m4 = snapDec(fx, 'snapMaxWEmpty');
    if (m1.firstBlockBuyMaxWalletBnb !== 0.35) throw new Error('fb maxW1 应 .35');
    if (m2.firstBlockBuyMaxWalletBnb !== null) throw new Error('fb maxWNeg 应 null');
    if (m3.firstBlockBuyMaxWalletBnb !== 0) throw new Error('fb maxWZero 应 0');
    if (m4.firstBlockBuyMaxWalletBnb !== null) throw new Error('fb maxWEmpty 应 null');

    const fl = snapDec(fx, 'snapFloor');
    if (fl.firstBlockRiseFromLaunchPct !== 100) throw new Error(`fb floor rise 应 100 得 ${fl.firstBlockRiseFromLaunchPct}`);
    const stFl = dec(fx, 'stateFloor');
    if (stFl._minRelPriceBnb !== 2e-9 || stFl._firstBuyPriceBnb !== 2e-9 || stFl._firstBlockLastRelPriceBnb !== 4e-9) throw new Error('fb stateFloor 异常');
    const unk = snapDec(fx, 'snapUnknown');
    if (unk.firstBlockRiseFromLaunchPct !== 50) throw new Error(`fb unknown rise 应 50 得 ${unk.firstBlockRiseFromLaunchPct}`);

    const ns = snapDec(fx, 'snapNoSupply');
    if (ns.firstBlockBuySupplyPct !== null || ns.firstBlockBuyTotalBnb !== 0.1 || ns.firstBlockBuyAmountSharePct !== 100 || ns.firstBlockBuyShare !== 1) throw new Error('fb noSupply 异常');
    const nb = snapDec(fx, 'snapNoBlock');
    if (nb.firstBlockBuySupplyPct !== null || nb.firstBlockBuyTotalBnb !== null || nb.firstBlockBuyAmountSharePct !== null || nb.firstBlockBuyShare !== 1 || nb.firstBlockRiseFromLaunchPct !== null) throw new Error('fb noBlock 异常');

    const fEx = snapDec(fx, 'snapFracExact');
    const fBf = snapDec(fx, 'snapFracBefore');
    if (fEx.firstBlockBuyShare !== 1) throw new Error('fb fracExact share 应 1');
    if (fBf.firstBlockBuyShare !== null) throw new Error('fb fracBefore share 应 null');
    const stF = dec(fx, 'stateFrac');
    if (stF._firstBuyAt !== T0 + 1000.25) throw new Error('fb stateFrac firstBuyAt 精度丢失');
}

function checkCurblock001(fx) {
    const p6 = snapDec(fx, 'snapP6');
    assertHasAllT4e(p6, 'cb.snapP6');
    const expP6 = {
        curBlockBuyBnb: 0.3, curBlockChgPct: 20, curBlockSellBundleDump: 0, curBlockSellSharePct: 0,
        curBlockTotalBnb: 0.3, peakMcapBnb: 12, prevBlockChgPct: 25, prevBlockSellSharePct: 0, sellStreakBlocks: 0,
    };
    for (const [k, v] of Object.entries(expP6)) assertEq(p6[k], v, `cb P6 ${k}`);
    assertEq(dec(fx, 'callP6Cur'), { curBlockChgPct: 20, curBlockTotalBnb: 0.3, curBlockSellSharePct: 0, curBlockBuyBnb: 0.3 }, 'cb callP6Cur');
    assertEq(dec(fx, 'callP6Prev'), { prevBlockSellSharePct: 0, prevBlockChgPct: 25, sellStreakBlocks: 0 }, 'cb callP6Prev');
    if (dec(fx, 'callP6Peak') !== 12) throw new Error('cb callP6Peak 应 12');
    if (dec(fx, 'callP6Dump') !== 0) throw new Error('cb callP6Dump 应 0');
    const stP6 = dec(fx, 'stateP6');
    assertEq(stP6._prevBlockStat, { bn: 101, sellSharePct: 0, chgPct: 25, sellStreakBlocks: 0 }, 'cb P6 prevBlockStat');
    if (stP6._prevClosedBlkClose !== 1e-8 || stP6._sellStreakBlocks !== 0) throw new Error('cb P6 state 异常');
    if (!stP6._blockLiqMap.has(99) || stP6._blockLiqMap.get(102) !== 0.3) throw new Error('cb P6 blockLiqMap 异常');
    if (stP6._blockFirstTsAll.get(99) !== T0 + 3100 || stP6._blockTickCountAll.get(99) !== 1) throw new Error('cb P6 迟到块表异常');

    const a = snapDec(fx, 'snapP21a');
    if (a.prevBlockSellSharePct !== 50 || a.prevBlockChgPct !== null || a.sellStreakBlocks !== 1 || a.curBlockChgPct !== 100 || a.curBlockTotalBnb !== 0.1) throw new Error('cb P21a 异常');
    const b = snapDec(fx, 'snapP21b');
    if (b.prevBlockSellSharePct !== 0 || b.prevBlockChgPct !== 100 || b.sellStreakBlocks !== 0 || b.curBlockChgPct !== -25) throw new Error('cb P21b 异常');
    const st21 = dec(fx, 'stateP21');
    assertEq(st21._prevBlockStat, { bn: 101, sellSharePct: 0, chgPct: 100, sellStreakBlocks: 0 }, 'cb P21 prevBlockStat');

    const nb = snapDec(fx, 'snapNoBlock');
    if (nb.curBlockBuyBnb !== null || nb.curBlockChgPct !== null || nb.curBlockTotalBnb !== null || nb.curBlockSellSharePct !== null || nb.curBlockSellBundleDump !== null || nb.prevBlockChgPct !== null || nb.prevBlockSellSharePct !== null || nb.peakMcapBnb !== null || nb.sellStreakBlocks !== 0) throw new Error('cb noBlock 应全 null');
    const stNb = dec(fx, 'stateNoBlock');
    if (stNb._blkCur !== null || stNb._prevBlockStat !== null || stNb._prevClosedBlkClose !== null || stNb._sellStreakBlocks !== 0) throw new Error('cb stateNoBlock 应空');

    const ca = snapDec(fx, 'snapCarryA');
    if (ca.prevBlockSellSharePct !== 0 || ca.prevBlockChgPct !== null || ca.curBlockChgPct !== null || ca.curBlockTotalBnb !== 0.001) throw new Error(`cb carryA 异常 ${JSON.stringify({ ps: ca.prevBlockSellSharePct, pc: ca.prevBlockChgPct, cc: ca.curBlockChgPct, t: ca.curBlockTotalBnb })}`);
    const stCa = dec(fx, 'stateCarryA');
    assertEq(stCa._prevBlockStat, { bn: 100, sellSharePct: 0, chgPct: null, sellStreakBlocks: 0 }, 'cb carryA stat');
    if (stCa._prevClosedBlkClose !== 1e-8 || stCa._blkCur.relClose !== null) throw new Error('cb carryA state 异常');
    const cb = snapDec(fx, 'snapCarryB');
    if (cb.prevBlockSellSharePct !== 0 || cb.prevBlockChgPct !== 0 || cb.curBlockChgPct !== 50 || cb.curBlockTotalBnb !== 0.2) throw new Error(`cb carryB 异常 ${JSON.stringify({ ps: cb.prevBlockSellSharePct, pc: cb.prevBlockChgPct, cc: cb.curBlockChgPct, t: cb.curBlockTotalBnb })}`);
    const stCb = dec(fx, 'stateCarryB');
    assertEq(stCb._prevBlockStat, { bn: 101, sellSharePct: 0, chgPct: 0, sellStreakBlocks: 0 }, 'cb carryB stat');
    if (stCb._prevClosedBlkClose !== 1e-8 || stCb._blkCur.relClose !== 1.5e-8) throw new Error('cb carryB state 异常');

    const lt = snapDec(fx, 'snapLate');
    if (lt.curBlockBuyBnb !== 0.2 || lt.curBlockChgPct !== 100 || lt.curBlockTotalBnb !== 0.2 || lt.curBlockSellSharePct !== 0) throw new Error('cb late 异常');
    const stLt = dec(fx, 'stateLate');
    if (stLt._blkCur.bn !== 101 || stLt._blockLiqMap.get(99) !== 0.5 || !stLt._blockFirstTsAll.has(99) || stLt._blockTickCountAll.get(99) !== 1) throw new Error('cb late state 异常');

    const cl = snapDec(fx, 'snapChainLate');
    if (cl.curBlockBuyBnb !== 0.2 || cl.curBlockTotalBnb !== 0.2 || cl.curBlockChgPct !== null) throw new Error('cb chainLate 异常');
    const stCl = dec(fx, 'stateChainLate');
    assertEq(stCl._blkCur, { bn: 100, buyBnb: 0.2, sellBnb: 0, buyTrades: 2, sellTrades: 0, relClose: 1e-8, relLogIdx: 2, lastTs: T0 + 1100 }, 'cb chainLate blkCur');

    const od = snapDec(fx, 'snapOutlier');
    if (od.curBlockBuyBnb !== 0.1 || od.curBlockTotalBnb !== 0.1 || od.curBlockSellSharePct !== 0 || od.curBlockChgPct !== null || od.prevBlockChgPct !== 0 || od.prevBlockSellSharePct !== 0) throw new Error(`cb outlier 异常 ${JSON.stringify({ b: od.curBlockBuyBnb, c: od.curBlockChgPct, pc: od.prevBlockChgPct })}`);
    const stOd = dec(fx, 'stateOutlier');
    if (stOd._blkCur.relClose !== null) throw new Error('cb outlier relClose 应 null');

    const rel = snapDec(fx, 'snapRelLater');
    if (rel.curBlockTotalBnb !== 0.2 || rel.curBlockBuyBnb !== 0.2) throw new Error('cb relLater 异常');
    const stRel = dec(fx, 'stateRelLater');
    assertEq(stRel._blkCur, { bn: 100, buyBnb: 0.2, sellBnb: 0, buyTrades: 2, sellTrades: 0, relClose: 1.2e-8, relLogIdx: 2, lastTs: T0 + 1010 }, 'cb relLater blkCur');

    if (snapDec(fx, 'snapChg85').curBlockChgPct !== -8.5) throw new Error(`cb chg85 应 -8.5 得 ${snapDec(fx, 'snapChg85').curBlockChgPct}`);
    if (snapDec(fx, 'snapChg849').curBlockChgPct !== -8.49) throw new Error(`cb chg849 应 -8.49 得 ${snapDec(fx, 'snapChg849').curBlockChgPct}`);
    const r4a = snapDec(fx, 'snapRound4a');
    const r4b = snapDec(fx, 'snapRound4b');
    if (r4a.curBlockTotalBnb !== 0.1235 || r4a.curBlockSellSharePct !== 0.05) throw new Error(`cb round4a 异常 ${r4a.curBlockTotalBnb}/${r4a.curBlockSellSharePct}`);
    if (r4b.curBlockTotalBnb !== 1 || r4b.curBlockBuyBnb !== 1 || r4b.curBlockSellSharePct !== 0) throw new Error(`cb round4b 异常 ${r4b.curBlockTotalBnb}/${r4b.curBlockBuyBnb}/${r4b.curBlockSellSharePct}`);

    const fr = snapDec(fx, 'snapFrac');
    if (fr.curBlockChgPct !== 25 || fr.curBlockTotalBnb !== 0.2 || fr.curBlockBuyBnb !== 0.2) throw new Error(`cb frac 异常 ${JSON.stringify({ c: fr.curBlockChgPct, t: fr.curBlockTotalBnb })}`);
    const stFr = dec(fx, 'stateFrac');
    if (stFr._blkCur.lastTs !== T0 + 2000.5 || stFr._blkCur.relClose !== 1.25e-8) throw new Error('cb frac state 精度丢失');
    assertEq(stFr._prevBlockStat, { bn: 100, sellSharePct: 0, chgPct: null, sellStreakBlocks: 0 }, 'cb frac prevStat');
}

function checkFirstbigbuy001(fx) {
    const exp = (v, o25, o8, tag) => {
        const m = {
            '05': { age: o25[0], blk: o25[1], tps: o25[2], span: o25[3], launch: o25[4], vol: o25[5] },
            '08': { age: o8[0], blk: o8[1], tps: o8[2], span: o8[3], launch: o8[4], vol: o8[5] },
        };
        for (const [k, a] of Object.entries(m)) {
            const map = {
                age: `tokenAgeSecSinceFirstBigBuy${k}`, blk: `tradedBlkCountSinceFirstBigBuy${k}`,
                tps: `tradesPerSecSinceFirstBigBuy${k}`, span: `minMaxBlockSpanSinceFirstBigBuy${k}`,
                launch: `launchToFirstBigBuy${k}Sec`, vol: `buyVolumeBnbSinceFirstBigBuy${k}`,
            };
            for (const [f, key] of Object.entries(map)) {
                if (JSON.stringify(v[key]) !== JSON.stringify(a[f])) throw new Error(`${tag}.${key}: ${JSON.stringify(v[key])} != ${JSON.stringify(a[f])}`);
            }
        }
    };
    const p13 = snapDec(fx, 'snapP13');
    assertHasAllT4e(p13, 'fbb.snapP13');
    exp(p13, [7, 4, 0.714, 4, 3, 1.75], [6, 3, 0.5, 2, 4, 1.05], 'fbb P13');
    const st13 = dec(fx, 'stateP13');
    if (st13._blockBuyBnbAll.get(701) !== 0.7 || st13._blockFirstTsAll.get(701) !== T0 + 4000 || st13._blockTickCountAll.get(701) !== 2) throw new Error('fbb stateP13 异常');
    if (st13._tradedBlockPrices.length !== 5 || st13._tradedBlockPrices[0].blockNumber !== 700) throw new Error('fbb stateP13 chain 异常');

    const ex = snapDec(fx, 'snapExact');
    exp(ex, [6, 4, 0.833, 4, 0, 2.4], [5, 3, 0.8, 3, 1, 1.9], 'fbb exact');

    const o5 = snapDec(fx, 'snapOnly05');
    exp(o5, [4, 1, 0.25, null, 0, 0.6], [null, null, null, null, null, null], 'fbb only05');
    const none = snapDec(fx, 'snapNoAnchor');
    for (const k of T4E_KEYS) if (k.includes('FirstBigBuy')) { if (none[k] !== null) throw new Error(`fbb noAnchor ${k} 应 null`); }
    const sell = snapDec(fx, 'snapSellOnly');
    for (const k of T4E_KEYS) if (k.includes('FirstBigBuy')) { if (sell[k] !== null) throw new Error(`fbb sellOnly ${k} 应 null`); }

    exp(snapDec(fx, 'snapAnchorOffChain'), [5, 2, 1, 2, 0.5, 1], [null, null, null, null, null, null], 'fbb p1');
    exp(snapDec(fx, 'snapNoFirstTs'), [null, 2, null, 2, null, 0.6], [null, null, null, null, null, null], 'fbb p2');
    exp(snapDec(fx, 'snapSpanNull'), [5, 1, 0.6, null, 0.5, 0.6], [null, null, null, null, null, null], 'fbb p3');
    exp(snapDec(fx, 'snapAgeZero'), [0, 1, null, null, 4, 0.6], [null, null, null, null, null, null], 'fbb p5a');
    exp(snapDec(fx, 'snapNowBeforeFirstTs'), [0, 1, null, null, 4, 0.6], [null, null, null, null, null, null], 'fbb p5b');
    exp(snapDec(fx, 'snapSpanTie'), [1, 4, 1, 4, 0.5, 0.6], [null, null, null, null, null, null], 'fbb p6');
    exp(snapDec(fx, 'snapSpanAllEqual'), [1, 3, 1, 1, 0.5, 0.6], [null, null, null, null, null, null], 'fbb p7');

    const nc = snapDec(fx, 'snapNullChain0');
    const stNc = dec(fx, 'stateNullChain0');
    // 块 0 anchor；null>=0 为真 → since 含 null 行（链长 2，价格全等 → span1）
    exp(nc, [3.5, 2, 0.286, 1, 0.5, 0.6], [null, null, null, null, null, null], 'fbb nullChain0');
    if (stNc._tradedBlockPrices[0].blockNumber !== null || stNc._tradedBlockPrices.length !== 2) throw new Error(`fbb nullChain0 chain 异常 ${JSON.stringify(stNc._tradedBlockPrices)}`);

    const d = snapDec(fx, 'snapArmsDirect');
    const o = snapDec(fx, 'snapArmsOrdered');
    const u = snapDec(fx, 'snapArmsUnordered');
    exp(d, [9, 4, 0.556, 4, 1, 1.75], [8, 3, 0.375, 2, 2, 1.125], 'fbb arms direct');
    for (const k of T4E_KEYS) if (k.includes('FirstBigBuy')) {
        assertEq(o[k], d[k], `fbb ordered ${k}`);
        assertClose(u[k], d[k], `fbb unordered ${k}`, 1e-9);
    }

    const fA = snapDec(fx, 'snapFracA'), fB = snapDec(fx, 'snapFracB');
    const iA = snapDec(fx, 'snapIntA'), iB = snapDec(fx, 'snapIntB');
    exp(fA, [6.99, 4, 0.715, 4, 0, 1.55], [5.99, 3, 0.668, 3, 1, 0.95], 'fbb fracA');
    exp(fB, [7, 4, 0.714, 4, 0, 1.55], [6, 3, 0.667, 3, 1, 0.95], 'fbb fracB');
    exp(iA, [6.99, 4, 0.715, 4, 0, 1.55], [5.99, 3, 0.668, 3, 1, 0.95], 'fbb intA');
    exp(iB, [7, 4, 0.714, 4, 0, 1.55], [6, 3, 0.667, 3, 1, 0.95], 'fbb intB');
    const stFrac = dec(fx, 'stateFrac');
    if (stFrac._blockFirstTsAll.get(300) !== T0 + 4000.25 || stFrac._blockFirstTsAll.get(301) !== T0 + 5000.5) throw new Error('fbb stateFrac 时间精度丢失');
}


function checkEqbnb001(fx) {
    const p8 = snapDec(fx, 'snapP8');
    assertHasAllT4e(p8, 'eq.snapP8');
    if (p8.sbEqBnbPairCount !== 2 || p8.sbEqBnbPairSellSharePct !== 50) throw new Error(`eq P8 pair 异常 ${p8.sbEqBnbPairCount}/${p8.sbEqBnbPairSellSharePct}`);
    if (p8.exactRoundTripWalletSharePct !== 0 || p8.exactRoundTripSellSharePct !== 25 || p8.crossWalletExactSellCount !== 1) {
        throw new Error(`eq P8 roundtrip 异常 ${p8.exactRoundTripWalletSharePct}/${p8.exactRoundTripSellSharePct}/${p8.crossWalletExactSellCount}`);
    }
    const stP8 = dec(fx, 'stateP8');
    if (stP8._sbEqBnbPairCount !== 2 || stP8._sbEqBnbSellCount !== 4 || stP8._sbEqBnbArrivalSeq !== 0) throw new Error('eq stateP8 异常');
    assertEq(stP8._sbEqBnbBlockSells.get(200), [{ li: 1, bnb: 0.1, used: true }], 'eq stateP8 block200');
    assertEq(stP8._sbEqBnbBlockSells.get(201), [{ li: 4, bnb: 0.2, used: true }, { li: 5, bnb: 0.2, used: false }], 'eq stateP8 block201');
    assertEq(stP8._sbEqBnbBlockSells.get(202), [{ li: 8, bnb: 0.3, used: false }], 'eq stateP8 block202');

    const pn = snapDec(fx, 'snapPairNormal'), pb = snapDec(fx, 'snapPairBuyFirst');
    if (pn.sbEqBnbPairCount !== 1 || pn.sbEqBnbPairSellSharePct !== 100) throw new Error('eq pairNormal 异常');
    if (pb.sbEqBnbPairCount !== 0 || pb.sbEqBnbPairSellSharePct !== 0) throw new Error('eq pairBuyFirst 异常');

    const l1 = snapDec(fx, 'snapLnExactLow'), l2 = snapDec(fx, 'snapLnOut'), l3 = snapDec(fx, 'snapLnIn'), l0 = snapDec(fx, 'snapLnZero');
    if (l1.sbEqBnbPairCount !== 1 || l2.sbEqBnbPairCount !== 0 || l3.sbEqBnbPairCount !== 1 || l0.sbEqBnbPairCount !== 1) throw new Error('eq ln 边界异常');
    if (l2.sbEqBnbPairSellSharePct !== 0 || l1.sbEqBnbPairSellSharePct !== 100) throw new Error('eq ln share 异常');

    const mu = snapDec(fx, 'snapMulti'), mn = snapDec(fx, 'snapMinLi'), us = snapDec(fx, 'snapUsed');
    if (mu.sbEqBnbPairCount !== 2 || mu.sbEqBnbPairSellSharePct !== 100) throw new Error('eq multi 异常');
    if (mn.sbEqBnbPairCount !== 1 || mn.sbEqBnbPairSellSharePct !== 50) throw new Error('eq minLi 异常');
    if (us.sbEqBnbPairCount !== 1 || us.sbEqBnbPairSellSharePct !== 100) throw new Error('eq used 异常');
    const stMu = dec(fx, 'stateMulti');
    assertEq(stMu._sbEqBnbBlockSells.get(400), [{ li: 1, bnb: 0.1, used: true }, { li: 2, bnb: 0.1, used: true }], 'eq stateMulti');
    const stMn = dec(fx, 'stateMinLi');
    assertEq(stMn._sbEqBnbBlockSells.get(401), [{ li: 5, bnb: 0.1, used: false }, { li: 1, bnb: 0.1, used: true }], 'eq stateMinLi');

    const xb = snapDec(fx, 'snapCrossBlock');
    if (xb.sbEqBnbPairCount !== 0 || xb.sbEqBnbPairSellSharePct !== 0) throw new Error('eq crossBlock 异常');
    const z = snapDec(fx, 'snapZeroBnb');
    if (z.sbEqBnbPairCount !== 0 || z.sbEqBnbPairSellSharePct !== null) throw new Error('eq zeroBnb 异常');
    const stZ = dec(fx, 'stateZeroBnb');
    assertEq(stZ._sbEqBnbBlockSells, new Map([[600, []]]), 'eq stateZeroBnb blockSells（有 bnb>0 买即建空桶）');
    if (stZ._sbEqBnbSellCount !== 0 || stZ._sbEqBnbArrivalSeq !== 0) throw new Error('eq stateZeroBnb 异常');

    const lp = snapDec(fx, 'snapLiNullPair');
    if (lp.sbEqBnbPairCount !== 1 || lp.sbEqBnbPairSellSharePct !== 100) throw new Error('eq liNullPair 异常');
    const stLp = dec(fx, 'stateLiNullPair');
    if (stLp._sbEqBnbArrivalSeq !== 2) throw new Error(`eq liNullPair arrivalSeq 应 2 得 ${stLp._sbEqBnbArrivalSeq}`);
    assertEq(stLp._sbEqBnbBlockSells.get(700), [{ li: 1e12 + 1, bnb: 0.1, used: true }], 'eq liNullPair table');
    const lb = snapDec(fx, 'snapLiNullBuyFirst');
    if (lb.sbEqBnbPairCount !== 0 || lb.sbEqBnbPairSellSharePct !== 0) throw new Error('eq liNullBuyFirst 异常');
    const stLb = dec(fx, 'stateLiNullBuyFirst');
    assertEq(stLb._sbEqBnbBlockSells.get(701), [{ li: 1e12 + 2, bnb: 0.1, used: false }], 'eq liNullBuyFirst table');

    const kd = snapDec(fx, 'snapKeepDense');
    if (kd.sbEqBnbPairCount !== 0 || kd.sbEqBnbPairSellSharePct !== 0) throw new Error('eq keepDense 异常');
    const stKd = dec(fx, 'stateKeepDense');
    const kdKeys = [...stKd._sbEqBnbBlockSells.keys()].sort((a, b) => a - b);
    const expKd = Array.from({ length: 17 }, (_, i) => 4 + i);
    assertEq(kdKeys, expKd, 'eq keepDense keys');
    if (stKd._sbEqBnbSellCount !== 21) throw new Error('eq keepDense sellCount 应 21');
    const stSp = dec(fx, 'stateKeepSparse');
    assertEq([...stSp._sbEqBnbBlockSells.keys()].sort((a, b) => a - b), [100], 'eq keepSparse keys');

    const bf = snapDec(fx, 'snapBackfillNo');
    if (bf.sbEqBnbPairCount !== 0 || bf.sbEqBnbPairSellSharePct !== 0) throw new Error('eq backfillNo 异常');
    const cl = snapDec(fx, 'snapChainLatePair');
    if (cl.sbEqBnbPairCount !== 1 || cl.sbEqBnbPairSellSharePct !== 100) throw new Error('eq chainLatePair 异常');
    const df = snapDec(fx, 'snapDefer');
    if (df.sbEqBnbPairCount !== 1 || df.sbEqBnbPairSellSharePct !== 100) throw new Error('eq defer 异常');
}

function checkRoundtrip001(fx) {
    const p9 = snapDec(fx, 'snapP9');
    assertHasAllT4e(p9, 'rt.snapP9');
    if (p9.exactRoundTripWalletSharePct !== 100 || p9.exactRoundTripSellSharePct !== 100 || p9.crossWalletExactSellCount !== 2 || p9.sbEqBnbPairSellSharePct !== 0) {
        throw new Error(`rt P9 异常 ${p9.exactRoundTripWalletSharePct}/${p9.exactRoundTripSellSharePct}/${p9.crossWalletExactSellCount}/${p9.sbEqBnbPairSellSharePct}`);
    }
    const stP9 = dec(fx, 'stateP9');
    assertEq(stP9._rtWalletBuyTok, new Map([['0xw1', 1000], ['0xw2', 500]]), 'rt stateP9 buyTok');
    assertEq(stP9._rtWalletSellTok, new Map([['0xw3', 1000], ['0xw4', 500], ['0xw1', 1000], ['0xw2', 500]]), 'rt stateP9 sellTok');
    if (stP9._rtWalletExactCount !== 2 || stP9._rtTotalSells !== 4 || stP9._rtExactSellCount !== 4 || stP9._rtCrossExactSellCount !== 2) throw new Error('rt stateP9 计数异常');
    if (stP9._rtArrivalSeq !== undefined) throw new Error('rt stateP9 arrivalSeq 应 undefined');
    assertEq(stP9._buyerAddresses, new Set(['0xw1', '0xw2']), 'rt stateP9 buyers');
    const b1000 = stP9._rtAmtBook.get('1000.000000');
    if (!b1000) throw new Error('rt stateP9 缺 1000 桶');
    assertEq(b1000.buyMin, new Map([['0xw1', 3000000001]]), 'rt bucket1000 buyMin');
    assertEq(b1000.sells, [{ w: '0xw3', ord: 3000000003 }, { w: '0xw1', ord: 3010000005 }], 'rt bucket1000 sells');
    assertEq(b1000.c, { same: 1, cross: 1, exact: 2 }, 'rt bucket1000 c');
    if (b1000.min1 !== 3000000001 || b1000.min2 !== Infinity || b1000.w1 !== '0xw1' || b1000.maxSellOrd !== 3010000005) throw new Error('rt bucket1000 min/max 异常');
    const b500 = stP9._rtAmtBook.get('500.0000000');
    assertEq(b500.buyMin, new Map([['0xw2', 3000000002]]), 'rt bucket500 buyMin');
    assertEq(b500.sells, [{ w: '0xw4', ord: 3010000004 }, { w: '0xw2', ord: 3020000006 }], 'rt bucket500 sells');
    assertEq(b500.c, { same: 1, cross: 1, exact: 2 }, 'rt bucket500 c');

    const stPrec = dec(fx, 'statePrec');
    assertEq([...stPrec._rtAmtBook.keys()].sort(), [
        '0.0001234567890', '1.000000000e-7', '1000.000000', '1000000000', '1234567890', '500.0000000',
    ], 'rt precision keys');
    for (const [k, bk] of stPrec._rtAmtBook) {
        if (!Object.is(bk.maxSellOrd, -Infinity) || bk.min2 !== Infinity || bk.sells.length !== 0 || bk.c.exact !== 0) throw new Error(`rt prec 桶 ${k} buy-only 形状异常`);
        if (typeof bk.min1 !== 'number' || !Number.isFinite(bk.min1) || bk.w1 !== 'w1') throw new Error(`rt prec 桶 ${k} min1 异常`);
    }

    const b0 = snapDec(fx, 'snapBlock0');
    if (b0.exactRoundTripWalletSharePct !== 100 || b0.exactRoundTripSellSharePct !== 100 || b0.crossWalletExactSellCount !== 0) throw new Error('rt block0 异常');
    const stB0 = dec(fx, 'stateBlock0');
    const bk0 = stB0._rtAmtBook.get('1000.000000');
    assertEq(bk0.buyMin, new Map([['w1', 1]]), 'rt block0 buyMin');
    assertEq(bk0.sells, [{ w: 'w1', ord: 2 }], 'rt block0 sells');
    assertEq(bk0.c, { same: 1, cross: 0, exact: 1 }, 'rt block0 c');

    const nb = snapDec(fx, 'snapNoBlock');
    if (nb.exactRoundTripWalletSharePct !== 100 || nb.exactRoundTripSellSharePct !== 100) throw new Error('rt noBlock 异常');
    const stNb = dec(fx, 'stateNoBlock');
    if (stNb._rtArrivalSeq !== 4) throw new Error(`rt noBlock arrivalSeq 应 4 得 ${stNb._rtArrivalSeq}`);
    assertEq(stNb._rtAmtBook.get('100.0000000').sells, [{ w: 'w1', ord: 2 }], 'rt noBlock tok100 sells');
    assertEq(stNb._rtAmtBook.get('200.0000000').sells, [{ w: 'w2', ord: 4 }], 'rt noBlock tok200 sells');

    const dr = snapDec(fx, 'snapDeferRev'), dd = snapDec(fx, 'snapDirectOrd');
    if (dr.exactRoundTripSellSharePct !== 100 || dr.exactRoundTripWalletSharePct !== 100 || dd.exactRoundTripSellSharePct !== 100) throw new Error(`rt deferRev 异常 ${dr.exactRoundTripSellSharePct}/${dr.exactRoundTripWalletSharePct}/${dd.exactRoundTripSellSharePct}`);
    const stDr = dec(fx, 'stateDeferRev');
    const bkDr = stDr._rtAmtBook.get('1000.000000');
    assertEq(bkDr.c, { same: 1, cross: 0, exact: 1 }, 'rt deferRev c');
    if (stDr._rtExactSellCount !== 1 || stDr._rtWalletExactCount !== 1 || stDr._rtTotalSells !== 1) throw new Error('rt deferRev 计数异常');

    const sk = snapDec(fx, 'snapSkip');
    if (sk.exactRoundTripWalletSharePct !== 0 || sk.exactRoundTripSellSharePct !== 0 || sk.crossWalletExactSellCount !== 0) throw new Error(`rt skip 异常 ${sk.exactRoundTripWalletSharePct}/${sk.exactRoundTripSellSharePct}`);
    const stSk = dec(fx, 'stateSkip');
    if (stSk._rtTotalSells !== 1 || stSk._rtExactSellCount !== 0 || stSk._rtWalletExactCount !== 0 || stSk._rtArrivalSeq !== undefined) throw new Error('rt stateSkip 异常');
    assertEq([...stSk._rtAmtBook.keys()], ['100.0000000'], 'rt skip 桶键集');
    const bkSk = stSk._rtAmtBook.get('100.0000000');
    assertEq(bkSk.buyMin, new Map([['w4', 3000000005]]), 'rt skip buyMin');
    assertEq(bkSk.sells, [{ w: 'w3', ord: 3000000004 }], 'rt skip sells');
    assertEq(bkSk.c, { same: 0, cross: 0, exact: 0 }, 'rt skip c');

    // pos wave
    const wd = snapDec(fx, 'snapWaveDirect');
    if (wd.exactRoundTripSellSharePct !== 100 || wd.exactRoundTripWalletSharePct !== 100) throw new Error('rt waveDirect roundtrip 异常');
    const stWd = dec(fx, 'stateWaveDirect');
    const p1d = stWd._positions.get('p1');
    assertEq(p1d._pwRtWaveGroups, new Map([['300|300', 1]]), 'rt waveDirect groups');
    if (p1d._pwRtWaveMax !== 1) throw new Error('rt waveDirect max 应 1');
    if (p1d.highestPriceSinceBuyBnb !== 1e9 || p1d.peakProfitPct !== 1e9 || p1d.mcap40TokenAgeSec !== 0 || p1d.highestHoldersSinceBuy !== 1e9) throw new Error('rt inert pos 哨兵被改写（非 T4e pos 写点泄漏）');

    const wo = snapDec(fx, 'snapWaveDefer');
    if (wo.exactRoundTripSellSharePct !== 100 || wo.exactRoundTripWalletSharePct !== 100) throw new Error('rt waveDefer roundtrip 异常');
    const stWo = dec(fx, 'stateWaveDefer');
    const p1o = stWo._positions.get('p1');
    assertEq(p1o._pwRtWaveGroups, new Map(), 'rt waveDefer groups 应空');
    if (p1o._pwRtWaveMax !== 0) throw new Error('rt waveDefer max 应 0');

    const wb = snapDec(fx, 'snapWaveBoundary');
    const stWb = dec(fx, 'stateWaveBoundary');
    const p1b = stWb._positions.get('p1');
    assertEq(p1b._pwRtWaveGroups, new Map([['300|300', 3], ['303|303', 1]]), 'rt waveBoundary groups');
    if (p1b._pwRtWaveMax !== 3) throw new Error(`rt waveBoundary max 应 3 得 ${p1b._pwRtWaveMax}`);
    if (!wb) throw new Error('rt waveBoundary 缺 snap');

    const stWm = dec(fx, 'stateWaveMulti');
    const pm1 = stWm._positions.get('p1'), pm2 = stWm._positions.get('p2'), pm3 = stWm._positions.get('p3'), pm4 = stWm._positions.get('p4');
    assertEq(pm1._pwRtWaveGroups, new Map([['300|300', 1]]), 'rt waveMulti p1 groups');
    if (pm1._pwRtWaveMax !== 1) throw new Error('rt waveMulti p1 max 应 1');
    assertEq(pm2._pwRtWaveGroups, new Map(), 'rt waveMulti p2 groups 空');
    if (pm2._pwRtWaveMax !== 0) throw new Error('rt waveMulti p2 max 应 0');
    assertEq(pm3._pwRtWaveGroups, new Map(), 'rt waveMulti p3 groups 空');
    if (Object.prototype.hasOwnProperty.call(pm4, '_pwRtWaveGroups')) throw new Error('rt waveMulti p4 不应有 _pwRtWaveGroups');

    const sOb = dec(fx, 'stateSellOnlyBucket');
    const bkS = sOb._rtAmtBook.get('77.00000000');
    if (!bkS) throw new Error(`rt sellOnly 桶键异常 ${[...sOb._rtAmtBook.keys()].join(',')}`);
    assertEq(bkS.buyMin, new Map(), 'rt sellOnly buyMin 空');
    assertEq(bkS.sells, [{ w: 'w1', ord: 4000000001 }], 'rt sellOnly sells');
    assertEq(bkS.c, { same: 0, cross: 0, exact: 0 }, 'rt sellOnly c');
    if (bkS.min1 !== Infinity || bkS.min2 !== Infinity || bkS.w1 !== null || bkS.maxSellOrd !== 4000000001) throw new Error('rt sellOnly 初值异常');

    const stArr = dec(fx, 'stateArrivalBuyOnly');
    if (stArr._rtArrivalSeq !== 1) throw new Error(`rt arrivalBuyOnly seq 应 1 得 ${stArr._rtArrivalSeq}`);
    const bkA = stArr._rtAmtBook.get('50.00000000');
    if (!bkA || !Object.is(bkA.maxSellOrd, -Infinity)) throw new Error('rt arrivalBuyOnly 桶异常');

    const ov = snapDec(fx, 'snapEarlierOrd');
    if (ov.exactRoundTripSellSharePct !== 100) throw new Error(`rt earlierOrd exactSell 应 100 得 ${ov.exactRoundTripSellSharePct}`);
    const stOv = dec(fx, 'stateEarlierOrd');
    const bkOv = stOv._rtAmtBook.get('100.0000000');
    assertEq(bkOv.buyMin, new Map([['w1', 1000000001], ['w2', 1000000002]]), 'rt earlierOrd buyMin');
    if (bkOv.min1 !== 1000000001 || bkOv.min2 !== 1000000002 || bkOv.w1 !== 'w1') throw new Error(`rt earlierOrd min 异常 ${bkOv.min1}/${bkOv.min2}/${bkOv.w1}`);
    assertEq(bkOv.sells, [{ w: 'w3', ord: 1020000001 }], 'rt earlierOrd sells');
    assertEq(bkOv.c, { same: 0, cross: 1, exact: 1 }, 'rt earlierOrd c');
    if (stOv._rtExactSellCount !== 1 || stOv._rtCrossExactSellCount !== 1) throw new Error('rt earlierOrd 计数异常');
}


function checkEntrysmall001(fx) {
    const t10 = Array.from({ length: 10 }, (_, i) => 'ws' + (i + 1));
    const fresh = dec(fx, 'snapFresh10');
    assertHasAllT4e(fresh, 'es.snapFresh10');
    if (fresh.curBlockSellBundleDump !== 1) throw new Error(`es fresh10 dump 应 1 得 ${fresh.curBlockSellBundleDump}`);
    const st1 = dec(fx, 'stateFresh10');
    const e1 = st1._entrySmallSellBlocks.get(400);
    if (!e1 || e1.bn !== 400 || e1.ts !== T0 + 2001 || e1.qualCount !== 10 || e1.perW.size !== 10) throw new Error('es stateFresh10 entry 异常');
    for (const v of e1.perW.values()) if (v !== 0.02) throw new Error('es fresh10 perW 应 .02');
    assertEq([...st1._entrySmallSellBundleCandidateBlocks], [400], 'es fresh candidate');
    if (st1._entrySmallSellBundlePruneAt !== T0 + 2001) throw new Error(`es fresh pruneAt 应 ${T0 + 2001} 得 ${st1._entrySmallSellBundlePruneAt}`);
    assertEq(st1._walletFirstBuyBlock, new Map([['0xzbuy', 399]]), 'es fresh walletFirstBuyBlock');
    if (st1._blkCur.bn !== 400) throw new Error('es fresh blkCur 异常');

    if (dec(fx, 'snapPrior3').curBlockSellBundleDump !== 0) throw new Error('es prior3 dump 应 0');
    const st2 = dec(fx, 'statePrior3');
    assertEq([...st2._entrySmallSellBundleCandidateBlocks], [400], 'es prior3 candidate（qualCount>=10 即加）');
    if (st2._entrySmallSellBlocks.get(400).qualCount !== 10) throw new Error('es prior3 qual 应 10');
    assertEq([...st2._walletFirstBuyBlock.keys()].sort(), ['ws1', 'ws2', 'ws3'], 'es prior3 fb keys');

    if (dec(fx, 'snapLoose5').curBlockSellBundleDump !== 1) throw new Error('es loose5 dump 应 1');
    const st3 = dec(fx, 'stateLoose5');
    if (st3._entrySmallSellBlocks.get(400).qualCount !== 5) throw new Error('es loose5 qual 应 5');
    if (st3._entrySmallSellBundleCandidateBlocks !== null) throw new Error('es loose5 candidate 应 null（qual<10）');
    if (st3._walletFirstBuyBlock !== null) throw new Error('es loose5 walletFirstBuyBlock 应 null');

    if (dec(fx, 'snapMedFail').curBlockSellBundleDump !== 0) throw new Error('es medfail dump 应 0');
    const st4 = dec(fx, 'stateMedFail');
    if (st4._entrySmallSellBlocks.get(400).qualCount !== 5 || st4._entrySmallSellBundleCandidateBlocks !== null) throw new Error('es medfail state 异常');

    if (dec(fx, 'snapEmpty').curBlockSellBundleDump !== null) throw new Error('es empty dump 应 null');
    const st5 = dec(fx, 'stateEmpty');
    if (st5._entrySmallSellBlocks !== null || st5._entrySmallSellBundleCandidateBlocks !== null || st5._entrySmallSellBundlePruneAt !== 0 || st5._walletFirstBuyBlock !== null) throw new Error('es stateEmpty 应空');

    if (dec(fx, 'snapBnb0').curBlockSellBundleDump !== 0) throw new Error('es bnb0 dump 应 0');
    const st6 = dec(fx, 'stateBnb0');
    if (st6._entrySmallSellBlocks !== null || st6._walletFirstBuyBlock !== null) throw new Error('es stateBnb0 写点应全否');
    if (!st6._blkCur || st6._blkCur.bn !== 400 || st6._blkCur.buyTrades !== 1 || st6._blkCur.sellTrades !== 1 || st6._blkCur.sellBnb !== 0) throw new Error('es stateBnb0 blkCur 异常');

    if (dec(fx, 'snapBlockNull').curBlockSellBundleDump !== null) throw new Error('es blockNull dump 应 null');
    const st7 = dec(fx, 'stateBlockNull');
    if (st7._entrySmallSellBlocks !== null || st7._walletFirstBuyBlock !== null || st7._blkCur !== null) throw new Error('es stateBlockNull 应空');

    const bCases = [
        ['snapB0149', 1, 'stateB1', 0, 0, null],
        ['snapB015', 1, 'stateB2', 10, 10, [400]],
        ['snapB15', 1, 'stateB3', 10, 10, [400]],
        ['snapB150000001', 1, 'stateB4', 10, 10, [400]],
        ['snapB150000002', 0, 'stateB5', 0, 0, null],
    ];
    for (const [sid, dump, stid, qual, candN, cand] of bCases) {
        const v = dec(fx, sid);
        if (v.curBlockSellBundleDump !== dump) throw new Error(`es ${sid} dump 应 ${dump} 得 ${v.curBlockSellBundleDump}`);
        const st = dec(fx, stid);
        const e = st._entrySmallSellBlocks.get(400);
        if (!e || e.qualCount !== qual) throw new Error(`es ${stid} qualCount 应 ${qual} 得 ${e && e.qualCount}`);
        const cs = st._entrySmallSellBundleCandidateBlocks;
        if (cand === null) { if (cs !== null) throw new Error(`es ${stid} candidate 应 null`); }
        else assertEq([...cs], cand, `es ${stid} candidate`);
    }

    if (dec(fx, 'snapCum0').curBlockSellBundleDump !== 1) throw new Error('es cum0 dump 应 1（loose 含 0.01）');
    if (dec(fx, 'snapCum10').curBlockSellBundleDump !== 1) throw new Error('es cum10 dump 应 1');
    const stC10 = dec(fx, 'stateCum10');
    if (stC10._entrySmallSellBlocks.get(400).qualCount !== 10) throw new Error('es cum10 qual 应 10');
    assertEq([...stC10._entrySmallSellBundleCandidateBlocks], [400], 'es cum10 candidate');
    if (stC10._entrySmallSellBundlePruneAt !== T0 + 2001) throw new Error('es cum10 pruneAt 异常');
    if (dec(fx, 'snapCum9').curBlockSellBundleDump !== 1) throw new Error('es cum9 dump 应 1（loose）');
    const stC9 = dec(fx, 'stateCum9');
    if (stC9._entrySmallSellBlocks.get(400).qualCount !== 9) throw new Error('es cum9 qual 应 9');
    if (!stC9._entrySmallSellBundleCandidateBlocks || stC9._entrySmallSellBundleCandidateBlocks.size !== 0) throw new Error('es cum9 candidate 应空 Set');

    if (dec(fx, 'snapPrior20pct').curBlockSellBundleDump !== 1) throw new Error('es prior20% dump 应 1');
    if (dec(fx, 'snapPrior30pct').curBlockSellBundleDump !== 0) throw new Error('es prior30% dump 应 0');
    if (dec(fx, 'snapSameBlockBuyFirst').curBlockSellBundleDump !== 1) throw new Error('es sameBlockBuyFirst dump 应 1');
    assertEq(dec(fx, 'stateSameBlockBuyFirst')._walletFirstBuyBlock, new Map([['ws1', 400]]), 'es sameBlockBuyFirst fb');
    if (dec(fx, 'snapSameBlockSellThenBuy').curBlockSellBundleDump !== 1) throw new Error('es sameBlockSellThenBuy dump 应 1');
    assertEq(dec(fx, 'stateSameBlockSellThenBuy')._walletFirstBuyBlock, new Map([['ws1', 400]]), 'es sameBlockSellThenBuy fb');

    if (dec(fx, 'snapBeforeLater').curBlockSellBundleDump !== 1) throw new Error('es beforeLater dump 应 1');
    if (dec(fx, 'snapAfterLater').curBlockSellBundleDump !== 0) throw new Error('es afterLater dump 应 0（cur 块 401 无 entry）');
    const stL = dec(fx, 'stateLater');
    assertEq(stL._walletFirstBuyBlock, new Map([['ws1', 401]]), 'es later fb');
    if (!stL._entrySmallSellBlocks.has(400)) throw new Error('es later 应保留 block400 entry');
    assertEq(dec(fx, 'stateMinBlk')._walletFirstBuyBlock, new Map([['ws1', 400]]), 'es minBlk fb 应 min 400');

    if (dec(fx, 'snapLoose80').curBlockSellBundleDump !== 1) throw new Error('es loose80 dump 应 1');
    if (dec(fx, 'snapLoose60').curBlockSellBundleDump !== 0) throw new Error('es loose60 dump 应 0');
    if (dec(fx, 'snapMed055').curBlockSellBundleDump !== 1) throw new Error('es med055 dump 应 1');
    if (dec(fx, 'snapMed0550001').curBlockSellBundleDump !== 0) throw new Error('es med0550001 dump 应 0');
    if (dec(fx, 'snapLooseBuyEq').curBlockSellBundleDump !== 0) throw new Error('es looseBuyEq dump 应 0');
    if (dec(fx, 'snapLooseBuyGt').curBlockSellBundleDump !== 1) throw new Error('es looseBuyGt dump 应 1');

    if (dec(fx, 'snapTsMin').curBlockSellBundleDump !== 0) throw new Error('es tsMin dump 应 0');
    const stTs = dec(fx, 'stateTsMin');
    if (stTs._entrySmallSellBlocks.get(400).ts !== T0 + 2000) throw new Error(`es tsMin ent.ts 应 ${T0 + 2000} 得 ${stTs._entrySmallSellBlocks.get(400).ts}`);
    if (stTs._entrySmallSellBundlePruneAt !== T0 + 3000) throw new Error('es tsMin pruneAt 应首卖 3000');

    if (dec(fx, 'snapDefDirect').curBlockSellBundleDump !== 1) throw new Error('es defDirect dump 应 1');
    if (dec(fx, 'snapDefOrdered').curBlockSellBundleDump !== 1) throw new Error('es defOrdered dump 应 1');
    if (dec(fx, 'snapDefReverse').curBlockSellBundleDump !== 1) throw new Error('es defReverse dump 应 1');
    const stDd = dec(fx, 'stateDefDirect');
    const eDd = stDd._entrySmallSellBlocks.get(400);
    if (eDd.qualCount !== 10 || eDd.ts !== T0 + 2001 || eDd.perW.size !== 10) throw new Error('es defDirect state 异常');
    assertEq([...stDd._entrySmallSellBundleCandidateBlocks], [400], 'es defDirect candidate');
    if (stDd._entrySmallSellBundlePruneAt !== T0 + 2001) throw new Error('es defDirect pruneAt 异常');
    const stDr = dec(fx, 'stateDefReverse');
    const eDr = stDr._entrySmallSellBlocks.get(400);
    if (eDr.qualCount !== 10 || eDr.ts !== T0 + 2001 || eDr.perW.size !== 10) throw new Error('es defReverse state 异常');
    if (stDr._entrySmallSellBundlePruneAt !== T0 + 2010) throw new Error(`es defReverse pruneAt 应首卖到达 ts ${T0 + 2010} 得 ${stDr._entrySmallSellBundlePruneAt}`);
    assertEq([...stDr._entrySmallSellBundleCandidateBlocks], [400], 'es defReverse candidate');
}

function checkPruneOrder001(fx) {
    const s30 = dec(fx, 'state30s');
    assertEq([...s30._entrySmallSellBlocks.keys()].sort((a, b) => a - b), [10, 11, 12], 'prune 30s blocks');
    if (s30._entrySmallSellBundlePruneAt !== T0 + 31000) throw new Error(`prune 30s pruneAt 应 31000 得 ${s30._entrySmallSellBundlePruneAt}`);

    const stD = dec(fx, 'statePrune64');
    assertEq([...stD._entrySmallSellBlocks.keys()], [66], 'prune direct blocks');
    if (stD._entrySmallSellBundlePruneAt !== T0 + 200000 || stD._entrySmallSellBundleCandidateBlocks !== null) throw new Error('prune direct state 异常');
    if (dec(fx, 'snapPrune64').curBlockSellBundleDump !== 0) throw new Error('prune direct dump 应 0');
    const stO = dec(fx, 'statePrune64Ordered');
    assertEq([...stO._entrySmallSellBlocks.keys()], [66], 'prune ordered blocks');
    if (stO._entrySmallSellBundlePruneAt !== T0 + 200000) throw new Error('prune ordered pruneAt 异常');
    const stU = dec(fx, 'statePrune64Unordered');
    const uk = [...stU._entrySmallSellBlocks.keys()];
    if (uk.length !== 66 || !uk.includes(66) || !uk.includes(65)) throw new Error(`prune unordered blocks 应 66 个 得 ${uk.length}`);
    if (stU._entrySmallSellBundlePruneAt !== T0 + 200000) throw new Error('prune unordered pruneAt 应首卖 200000');
    if (dec(fx, 'snapPrune64Unordered').curBlockSellBundleDump !== 0) throw new Error('prune unordered dump 异常');

    const stCp = dec(fx, 'stateCandPruned');
    assertEq([...stCp._entrySmallSellBlocks.keys()], [101], 'prune cand blocks');
    if (!stCp._entrySmallSellBundleCandidateBlocks || stCp._entrySmallSellBundleCandidateBlocks.size !== 0) throw new Error('prune cand candidate 应被清空');
    if (stCp._entrySmallSellBundlePruneAt !== T0 + 150000) throw new Error('prune cand pruneAt 异常');
    const stCn = dec(fx, 'stateCandNoPrune');
    if (stCn._entrySmallSellBlocks.size !== 66) throw new Error(`prune candNoPrune blocks 应 66 得 ${stCn._entrySmallSellBlocks.size}`);
    assertEq([...stCn._entrySmallSellBundleCandidateBlocks], [100], 'prune candNoPrune candidate');
    if (stCn._entrySmallSellBundlePruneAt !== T0 + 1100) throw new Error(`prune candNoPrune pruneAt 应 1100 得 ${stCn._entrySmallSellBundlePruneAt}`);

    const stTs = dec(fx, 'stateTsMin');
    if (stTs._entrySmallSellBlocks.get(11).ts !== T0 + 1000) throw new Error('prune tsMin block11 ts 应 min 1000');
    if (stTs._entrySmallSellBlocks.get(10).ts !== T0 + 150000 || stTs._entrySmallSellBlocks.size !== 3) throw new Error('prune tsMin blocks 异常');
    if (stTs._entrySmallSellBundlePruneAt !== T0 + 180000) throw new Error('prune tsMin pruneAt 异常');
}

function checkEqualbundle001(fx) {
    const p = dec(fx, 'stPending500');
    if (p._maxEqualBundleWallets !== 0 || !p._pendingBundleBlock || p._pendingBundleBlock.block !== 500) throw new Error('eqb P11 pending 异常');
    assertEq(p._pendingBundleBlock.buckets.get('0.0200'), new Set(['0xw1', '0xw2', '0xw3', '0xw4', '0xw5', '0xw6', '0xw7', '0xw8']), 'eqb P11 pending bucket');
    if (p._pendingBundleBlock.buckets.size !== 1) throw new Error('eqb P11 pending buckets size 应 1');
    const s = dec(fx, 'stSettled501');
    if (s._maxEqualBundleWallets !== 8 || !s._pendingBundleBlock || s._pendingBundleBlock.block !== 501) throw new Error('eqb P11 settled 异常');
    assertEq(s._pendingBundleBlock.buckets.get('0.0500'), new Set(['0xw9']), 'eqb P11 settled bucket');

    const b0 = dec(fx, 'stBlock0');
    if (b0._maxEqualBundleWallets !== 0 || b0._pendingBundleBlock !== null) throw new Error('eqb block0 falsy 应跳过');

    const bp = dec(fx, 'stBucketPending');
    if (!bp._pendingBundleBlock || bp._pendingBundleBlock.block !== 600) throw new Error('eqb bucket pending 异常');
    const bb = bp._pendingBundleBlock.buckets;
    assertEq([...bb.keys()].sort(), ['0.0100', '0.0200', '0.0250'], 'eqb bucket keys');
    assertEq(bb.get('0.0200'), new Set(['0xw1', '0xw2']), 'eqb bucket 0.0200');
    assertEq(bb.get('0.0100'), new Set(['0xw4']), 'eqb bucket 0.0100');
    assertEq(bb.get('0.0250'), new Set(['0xw5', '0xw6']), 'eqb bucket 0.0250');
    const bs = dec(fx, 'stBucketSettled');
    if (bs._maxEqualBundleWallets !== 2 || bs._pendingBundleBlock.block !== 601) throw new Error('eqb bucket settled 异常');

    const rt = dec(fx, 'stRouter');
    if (rt._maxEqualBundleWallets !== 1 || rt._pendingBundleBlock.block !== 701) throw new Error('eqb router 排除异常');
    assertEq(rt._pendingBundleBlock.buckets.get('0.0500'), new Set(['0xw2']), 'eqb router pending');
    if (rt._pendingBundleBlock.buckets.size !== 1) throw new Error('eqb router 桶数异常');

    const cp = dec(fx, 'stCasePending');
    assertEq(cp._pendingBundleBlock.buckets.get('0.0200'), new Set(['0xabc']), 'eqb case 同桶');
    if (cp._pendingBundleBlock.buckets.get('0.0200').size !== 1) throw new Error('eqb case lowercase 应去重为 1');
    const cs = dec(fx, 'stCaseSettled');
    if (cs._maxEqualBundleWallets !== 1) throw new Error('eqb case settled max 应 1');

    const d = dec(fx, 'stEqDirect'), c = dec(fx, 'stEqChain'), sh = dec(fx, 'stEqShuffle'), rv = dec(fx, 'stEqReverse');
    if (d._maxEqualBundleWallets !== 8 || c._maxEqualBundleWallets !== 8) throw new Error('eqb P18 direct/chain 应 8');
    if (sh._maxEqualBundleWallets !== 1 || rv._maxEqualBundleWallets !== 1) throw new Error('eqb P18 shuffle/reverse 应 1');
    if (d._pendingBundleBlock.block !== 501 || c._pendingBundleBlock.block !== 501) throw new Error('eqb P18 direct/chain pending 应 501');
    if (sh._pendingBundleBlock.block !== 500 || rv._pendingBundleBlock.block !== 500) throw new Error('eqb P18 shuffle/reverse pending 应 500');
    if (sh._pendingBundleBlock.buckets.get('0.0200').size !== 8 || rv._pendingBundleBlock.buckets.get('0.0200').size !== 8) throw new Error('eqb P18 shuffle/reverse pending500 应 8 钱包未结算');
}


function checkMisc001(fx) {
    // M1 blockGap
    const g15 = snapDec(fx, 'snapGap15');
    assertHasAllT4e(g15, 'misc.snapGap15');
    if (g15.blockGapLe1Pct16 !== 37.5 || g15.blockGapLe1Pct64 !== 35.29) throw new Error(`misc gap15 异常 ${g15.blockGapLe1Pct16}/${g15.blockGapLe1Pct64}`);
    assertEq(dec(fx, 'stateGap15')._blockGapRing, [...Array(11).fill(5), ...Array(6).fill(1)], 'misc gap15 ring');
    const ge = snapDec(fx, 'snapGapEmpty'), g1 = snapDec(fx, 'snapGapLen1'), gm = snapDec(fx, 'snapGapMix'), gw = snapDec(fx, 'snapGapWin16');
    if (ge.blockGapLe1Pct16 !== null || ge.blockGapLe1Pct64 !== null) throw new Error('misc gapEmpty 应 null');
    if (g1.blockGapLe1Pct16 !== null || g1.blockGapLe1Pct64 !== null) throw new Error('misc gapLen1 应 null');
    if (gm.blockGapLe1Pct16 !== 75 || gm.blockGapLe1Pct64 !== 75) throw new Error('misc gapMix 应 75');
    if (gw.blockGapLe1Pct16 !== 100 || gw.blockGapLe1Pct64 !== 80) throw new Error(`misc gapWin16 异常 ${gw.blockGapLe1Pct16}/${gw.blockGapLe1Pct64}`);
    const gn = snapDec(fx, 'snapGapNeg');
    if (gn.blockGapLe1Pct16 !== 100 || gn.blockGapLe1Pct64 !== 100) throw new Error('misc gapNeg 应 100');
    assertEq(dec(fx, 'stateGapNeg')._blockGapRing, [0, 1], 'misc gapNeg ring 负 gap 钳 0');

    // M2 blockLiquidity
    const p7 = snapDec(fx, 'snapP7');
    const expP7 = {
        blockLiquidityMedBnb: 0.75, blockLiquidityCv: 0.577, singleSellerBlockSellBnb: 1.45,
        bundleBlockDensityPct: null, bundle2WalletBnbSharePct: 0, maxBlockBuyBnb: 0.8, top2BlockBuyBnb: 1.3,
        prevBlockSellSharePct: 100, prevBlockChgPct: 0, sellStreakBlocks: 1, curBlockTotalBnb: 0.1,
    };
    for (const [k, v] of Object.entries(expP7)) assertEq(p7[k], v, `misc P7 ${k}`);
    const stP7 = dec(fx, 'stateP7');
    if (stP7._blockLiqMap.size !== 5) throw new Error('misc P7 blockLiqMap 大小异常');
    assertClose(stP7._blockLiqMap.get(102), 1.2, 'misc P7 blockLiqMap[102]', 1e-12);
    assertClose(stP7._blockLiqMap.get(103), 0.75, 'misc P7 blockLiqMap[103]', 1e-12);
    assertEq(stP7._sellBlockMap.get(103), { bnb: 0.75, wallets: new Set(['0xw6']) }, 'misc P7 sellBlockMap[103]');
    assertEq(stP7._sellBlockMap.get(102), { bnb: 0.4, wallets: new Set(['0xw4', '0xw5']) }, 'misc P7 sellBlockMap[102]');
    const l1 = snapDec(fx, 'snapLiq1'), l0 = snapDec(fx, 'snapLiqBlock0'), le = snapDec(fx, 'snapLiqEmpty'), lcv = snapDec(fx, 'snapLiqCV');
    if (l1.blockLiquidityMedBnb !== 0.2 || l1.blockLiquidityCv !== null) throw new Error('misc liq1 异常');
    assertEq(dec(fx, 'stateLiq1')._blockLiqMap, new Map([[100, 0.2]]), 'misc liq1 map');
    if (l0.blockLiquidityMedBnb !== 0.2 || l0.blockLiquidityCv !== null) throw new Error('misc liqBlock0 异常');
    assertEq(dec(fx, 'stateLiqBlock0')._blockLiqMap, new Map([[0, 0.2]]), 'misc liqBlock0 map');
    if (le.blockLiquidityMedBnb !== null || le.blockLiquidityCv !== null) throw new Error('misc liqEmpty 应 null');
    if (lcv.blockLiquidityMedBnb !== 1 || lcv.blockLiquidityCv !== 0.429) throw new Error(`misc liqCV 异常 ${lcv.blockLiquidityMedBnb}/${lcv.blockLiquidityCv}`);

    // M3 singleSeller
    const s1 = snapDec(fx, 'snapSell1');
    if (s1.singleSellerBlockSellBnb !== 0.25) throw new Error(`misc sell1 应 .25 得 ${s1.singleSellerBlockSellBnb}`);
    const stS1 = dec(fx, 'stateSell1');
    assertEq(stS1._sellBlockMap.get(100), { bnb: 0.5, wallets: new Set() }, 'misc sell1 block100');
    assertEq(stS1._sellBlockMap.get(101), { bnb: 0.25, wallets: new Set(['w1']) }, 'misc sell1 block101');
    if (snapDec(fx, 'snapSellCase').singleSellerBlockSellBnb !== 0.5) throw new Error('misc sellCase 应 .5');
    assertEq(dec(fx, 'stateSellCase')._sellBlockMap.get(200), { bnb: 0.5, wallets: new Set(['0xabc']) }, 'misc sellCase block200');
    if (snapDec(fx, 'snapSell2').singleSellerBlockSellBnb !== 0.4) throw new Error('misc sell2 应 .4');
    if (snapDec(fx, 'snapSellZero').singleSellerBlockSellBnb !== 0.8) throw new Error(`misc sellZero 应 .8 得 ${snapDec(fx, 'snapSellZero').singleSellerBlockSellBnb}`);
    const stSz = dec(fx, 'stateSellZero');
    assertEq([...stSz._sellBlockMap.keys()].sort((a, b) => a - b), [0, 102], 'misc sellZero keys');
    assertEq(stSz._sellBlockMap.get(102), { bnb: 0.5, wallets: new Set(['w5']) }, 'misc sellZero block102');

    // M4 entryBundle
    const eb = snapDec(fx, 'snapEB');
    if (eb.entryBundleBuyClusters !== 2 || eb.entryBundlePairGapSec !== 2) throw new Error(`misc EB 异常 ${eb.entryBundleBuyClusters}/${eb.entryBundlePairGapSec}`);
    const stEb = dec(fx, 'stateEB');
    if (stEb._entryBundleBuyClusters !== 2 || stEb._entryBundlePairMinGapSec !== 2 || stEb._bundleCountingSince !== T0 + 500) throw new Error('misc stateEB 异常');
    assertEq(stEb._bundleClusterTs, [T0 + 1000, T0 + 3000], 'misc stateEB clusterTs');
    const eb100 = stEb._bundleBlocks.get(100);
    if (!eb100 || eb100.counted !== true || eb100.wallets.size !== 5 || eb100.total !== 0.25 || eb100.firstTs !== T0 + 1000) throw new Error('misc stateEB block100 异常');
    if (stEb._bundleBlocks.get(101).counted !== false || stEb._bundleBlocks.get(102).counted !== true || stEb._bundleBlocks.get(103).counted !== false) throw new Error('misc stateEB counted flags 异常');
    if (snapDec(fx, 'snapEBWallets4').entryBundleBuyClusters !== 0) throw new Error('misc EB wallets4 应 0');
    if (snapDec(fx, 'snapEBTotalLow').entryBundleBuyClusters !== 0) throw new Error('misc EB totalLow 应 0');
    const ebS = snapDec(fx, 'snapEBSince');
    if (ebS.entryBundleBuyClusters !== 1) throw new Error(`misc EBSince 应 1 得 ${ebS.entryBundleBuyClusters}`);
    assertEq(dec(fx, 'stateEBSince')._bundleClusterTs, [T0 + 2000], 'misc EBSince clusterTs');
    if (snapDec(fx, 'snapEBEqualSince').entryBundleBuyClusters !== 1) throw new Error('misc EBEqualSince 应 1');
    if (snapDec(fx, 'snapEBbp3').entryBundleBuyClusters !== 1) throw new Error('misc EBbp3 应 1');
    const ebD = snapDec(fx, 'snapEBDeferLate');
    if (ebD.entryBundleBuyClusters !== 1 || ebD.entryBundlePairGapSec !== null) throw new Error(`misc EBdefer 异常 ${ebD.entryBundleBuyClusters}/${ebD.entryBundlePairGapSec}`);
    const stEbd = dec(fx, 'stateEBDeferLate');
    if (!stEbd._bundleBlocks.get(100).counted || stEbd._bundleBlocks.get(101).counted) throw new Error('misc stateEBDeferLate counted 异常');
    assertEq(stEbd._bundleClusterTs, [T0 + 1000], 'misc EBDeferLate clusterTs');

    const cap = snapDec(fx, 'snapEBCap64');
    if (cap.entryBundleBuyClusters !== 65 || cap.entryBundlePairGapSec !== 1) throw new Error(`misc EBCap64 异常 ${cap.entryBundleBuyClusters}/${cap.entryBundlePairGapSec}`);
    const stCap = dec(fx, 'stateEBCap64');
    assertEq(stCap._bundleClusterTs.length, 64, 'misc EBCap64 arr len');
    if (stCap._bundleClusterTs[0] !== T0 + 2000 || stCap._bundleClusterTs[63] !== T0 + 100000) throw new Error(`misc EBCap64 arr 首尾异常 ${stCap._bundleClusterTs[0]}/${stCap._bundleClusterTs[63]}`);
    if (stCap._entryBundlePairMinGapSec !== 1 || stCap._entryBundleBuyClusters !== 65) throw new Error('misc EBCap64 counters 异常');
    const mg = snapDec(fx, 'snapEBMinGap');
    if (mg.entryBundleBuyClusters !== 3 || mg.entryBundlePairGapSec !== 3) throw new Error(`misc EBMinGap 异常 ${mg.entryBundleBuyClusters}/${mg.entryBundlePairGapSec}`);
    const stMg = dec(fx, 'stateEBMinGap');
    assertEq(stMg._bundleClusterTs, [T0 + 5000, T0 + 8000, T0 + 12000], 'misc EBMinGap arr');
    if (stMg._entryBundlePairMinGapSec !== 3) throw new Error('misc EBMinGap min 应 3');

    const st256 = dec(fx, 'stateEB256');
    if (st256._bundleBlocks.size !== 256) throw new Error(`misc EB256 blocks 应 256 得 ${st256._bundleBlocks.size}`);
    const keys256 = [...st256._bundleBlocks.keys()].sort((a, b) => a - b);
    if (keys256[0] !== 3 || keys256[255] !== 258) throw new Error(`misc EB256 keys 异常 ${keys256[0]}..${keys256[255]}`);
    const b258 = st256._bundleBlocks.get(258);
    if (!b258 || b258.total !== 0.01 || !b258.wallets.has('w1')) throw new Error('misc EB256 block258 异常');

    // M5 bundledAvg
    const ba = snapDec(fx, 'snapBA14');
    if (ba.bundledAvgTradeBnb300 !== 0.0668 || ba.bundledEffBuyers300 !== 3) throw new Error(`misc BA14 异常 ${ba.bundledAvgTradeBnb300}/${ba.bundledEffBuyers300}`);
    const c14 = dec(fx, 'callBA14');
    assertClose(c14.winBuyBnb, 0.2005, 'misc callBA14 win','1e-12');
    if (c14.nBuyers !== 4 || c14.bundleEntities !== 1 || c14.effBuyers !== 3) throw new Error('misc callBA14 异常');

    const bc = snapDec(fx, 'snapBACut');
    if (bc.bundledAvgTradeBnb300 !== 0.15 || bc.bundledEffBuyers300 !== 2) throw new Error(`misc BACut 异常 ${bc.bundledAvgTradeBnb300}/${bc.bundledEffBuyers300}`);
    const cc = dec(fx, 'callBACut');
    assertClose(cc.winBuyBnb, 0.3, 'misc callBACut win');
    if (cc.nBuyers !== 2 || cc.effBuyers !== 2) throw new Error('misc callBACut 异常');
    const bf = snapDec(fx, 'snapBAFrac');
    if (bf.bundledAvgTradeBnb300 !== 0.1667 || bf.bundledEffBuyers300 !== 3) throw new Error(`misc BAFrac 异常 ${bf.bundledAvgTradeBnb300}/${bf.bundledEffBuyers300}`);

    const bt = snapDec(fx, 'snapBAThr');
    if (bt.bundledAvgTradeBnb300 !== 0.0017 || bt.bundledEffBuyers300 !== 3) throw new Error(`misc BAThr 异常 ${bt.bundledAvgTradeBnb300}/${bt.bundledEffBuyers300}`);
    const ct = dec(fx, 'callBAThr');
    assertClose(ct.winBuyBnb, 0.004999, 'misc callBAThr win', 1e-12);
    if (ct.nBuyers !== 4 || ct.bundleEntities !== 1 || ct.effBuyers !== 3) throw new Error('misc callBAThr 异常');
    const bg = snapDec(fx, 'snapBAGreedy');
    if (bg.bundledAvgTradeBnb300 !== 0.153 || bg.bundledEffBuyers300 !== 2) throw new Error(`misc BAGreedy 异常 ${bg.bundledAvgTradeBnb300}/${bg.bundledEffBuyers300}`);
    const cg = dec(fx, 'callBAGreedy');
    assertClose(cg.winBuyBnb, 0.306, 'misc callBAGreedy win', 1e-12);
    if (cg.nBuyers !== 3 || cg.bundleEntities !== 1 || cg.effBuyers !== 2) throw new Error('misc callBAGreedy 异常');
    const br = snapDec(fx, 'snapBARe');
    if (br.bundledAvgTradeBnb300 !== 0.3 || br.bundledEffBuyers300 !== 1) throw new Error(`misc BARe 异常 ${br.bundledAvgTradeBnb300}/${br.bundledEffBuyers300}`);
    const cr = dec(fx, 'callBARe');
    if (cr.nBuyers !== 2 || cr.bundleEntities !== 1 || cr.effBuyers !== 1) throw new Error('misc callBARe 异常');
    const bti = snapDec(fx, 'snapBATie');
    if (bti.bundledAvgTradeBnb300 !== 0.5 || bti.bundledEffBuyers300 !== 1) throw new Error(`misc BATie 异常 ${bti.bundledAvgTradeBnb300}/${bti.bundledEffBuyers300}`);
    const cti = dec(fx, 'callBATie');
    assertClose(cti.winBuyBnb, 0.5, 'misc callBATie win');
    if (cti.nBuyers !== 2 || cti.effBuyers !== 1) throw new Error('misc callBATie 异常');
    const be = snapDec(fx, 'snapBAEmpty');
    if (be.bundledAvgTradeBnb300 !== 0 || be.bundledEffBuyers300 !== 1) throw new Error('misc BAEmpty 异常');
    const ce = dec(fx, 'callBAEmpty');
    if (ce.winBuyBnb !== 0 || ce.nBuyers !== 0 || ce.bundleEntities !== 0 || ce.effBuyers !== 1) throw new Error('misc callBAEmpty 异常');
}


const NON_CONVERGENT_UNORDERED_KEYS = new Set([
    ...LAUNCH_15_KEYS, ...BUNDLE_CLUSTER_5_KEYS, 'curBlockSellBundleDump',
]);

function checkDeferOrder001(fx) {
    const d = snapDec(fx, 'directFinal');
    const o = snapDec(fx, 'orderedFinal');
    const u = snapDec(fx, 'unorderedFinal');
    for (const id of ['directCp50', 'directCp100', 'directCp150', 'directFinal', 'orderedFinal', 'unorderedFinal']) {
        assertHasAllT4e(snapDec(fx, id), `defer-order.${id}`);
    }
    for (const k of T4E_KEYS) {
        assertClose(o[k], d[k], `defer-order ordered ${k}`, 1e-9);
        if (!NON_CONVERGENT_UNORDERED_KEYS.has(k)) {
            assertClose(u[k], d[k], `defer-order unordered 收敛键 ${k}`, 1e-9);
        }
    }
    // 两阶段事件
    if (fx.events.length !== 6) throw new Error(`defer-order events 应 6 得 ${fx.events.length}`);
    for (const e of fx.events) assertHasAllT4e(e.factors, 'defer-order.event');
    if (fx.events[0].factors.launchSellBundleClusterSize !== 0) throw new Error('defer-order e0 价格段 launchSellCluster 应 0');
    if (fx.events[3].factors.launchSellBundleClusterSize !== 1) throw new Error('defer-order e3 钱包段 launchSellCluster 应 1');
    // 状态：inert pos 哨兵未被非 T4e 写点改写
    for (const sid of ['stateDirect', 'stateOrdered', 'stateUnordered']) {
        const st = dec(fx, sid);
        const p1 = st._positions.get('p1');
        if (!p1) throw new Error(`defer-order ${sid} 缺 pos p1`);
        if (p1.highestPriceSinceBuyBnb !== 1e9 || p1.peakProfitPct !== 1e9 || p1.mcap40TokenAgeSec !== 0 || p1.highestHoldersSinceBuy !== 1e9) {
            throw new Error(`defer-order ${sid} inert pos 哨兵被改写`);
        }
    }
    const sd = dec(fx, 'stateDirect'), so = dec(fx, 'stateOrdered');
    if (sd._launchWindowClosed !== so._launchWindowClosed) throw new Error('defer-order direct/ordered launchWindowClosed 不一致');
    if (sd._maxEqualBundleWallets !== so._maxEqualBundleWallets) throw new Error('defer-order direct/ordered maxEqualBundleWallets 不一致');
    assertEq(sd._pendingBundleBlock, so._pendingBundleBlock, 'defer-order direct/ordered pendingBundleBlock');
    assertEq(sd._blkCur, so._blkCur, 'defer-order direct/ordered blkCur');
}

function checkBundleDeferUnordered001(fx) {
    const d = snapDec(fx, 'snapDirect');
    const o = snapDec(fx, 'snapOrdered');
    const r = snapDec(fx, 'snapReverse');
    const x = snapDec(fx, 'snapOther');
    for (const [name, v] of [['direct', d], ['ordered', o], ['reverse', r], ['other', x]]) {
        assertHasAllT4e(v, `b24.${name}`);
    }
    for (const k of BUNDLE_CLUSTER_5_KEYS) {
        for (const [name, v] of [['direct', d], ['ordered', o]]) {
            if (v[k] !== 0) throw new Error(`b24 ${name} ${k} 应 0 得 ${v[k]}`);
        }
    }
    for (const [name, v, sid, evLen, order] of [
        ['reverse', r, 'stReverse', 4, [110, 100, 110, 100]],
        ['other', x, 'stOther', 4, [110, 100, 110, 100]],
    ]) {
        if (v.bundleClusterSize !== 2 || v.bundleClusterSharePct !== 100 || v.bundleClusterAmountRatio !== 1 || v.bundleClusterEvenGap !== 1 || v.bundleClusterSameTrader !== 50) {
            throw new Error(`b24 ${name} 5 键异常 ${JSON.stringify({ s: v.bundleClusterSize, sh: v.bundleClusterSharePct, r: v.bundleClusterAmountRatio, g: v.bundleClusterEvenGap, t: v.bundleClusterSameTrader })}`);
        }
        const st = dec(fx, sid);
        if (st._bundleEvents.length !== evLen) throw new Error(`b24 ${name} bundleEvents 应 ${evLen} 得 ${st._bundleEvents.length}`);
        assertEq(st._bundleEvents.map((e) => e.blk), order, `b24 ${name} bundleEvents blk 序`);
        assertEq(st._walletFirstBuyTs, new Map([['w1', T0 + 1000], ['w2', T0 + 1000]]), `b24 ${name} walletFirstBuyTs min`);
    }
    for (const sid of ['stDirect', 'stOrdered']) {
        const st = dec(fx, sid);
        if (st._bundleEvents.length !== 2) throw new Error(`b24 ${sid} bundleEvents 应 2 得 ${st._bundleEvents.length}`);
        assertEq(st._bundleEvents.map((e) => e.w), ['w1', 'w2'], `b24 ${sid} bundleEvents w 序`);
        assertEq(st._bundleEvents.map((e) => e.ts), [T0 + 1000, T0 + 1000], `b24 ${sid} bundleEvents ts`);
        assertEq([...st._blockBuyWalletsAll.keys()], [100, 110], `b24 ${sid} blockBuyWalletsAll keys`);
    }
}

function checkRandomT4e(fx) {
    const d = snapDec(fx, 'directFinal');
    const o = snapDec(fx, 'orderedFinal');
    const u = snapDec(fx, 'unorderedFinal');
    assertHasAllT4e(d, `${fx.fixtureId}.directFinal`);
    assertHasAllT4e(o, `${fx.fixtureId}.orderedFinal`);
    assertHasAllT4e(u, `${fx.fixtureId}.unorderedFinal`);
    for (const k of T4E_KEYS) {
        assertClose(o[k], d[k], `${fx.fixtureId} ordered ${k}`, 1e-9);
        if (!NON_CONVERGENT_UNORDERED_KEYS.has(k)) {
            assertClose(u[k], d[k], `${fx.fixtureId} unordered 收敛键 ${k}`, 1e-9);
        }
    }
    for (const sid of ['stateDirect', 'stateOrdered', 'stateUnordered']) {
        const st = dec(fx, sid);
        const p1 = st._positions.get('p1');
        if (!p1) throw new Error(`${fx.fixtureId} ${sid} 缺 pos p1`);
        if (p1.highestPriceSinceBuyBnb !== 1e9 || p1.peakProfitPct !== 1e9 || p1.mcap40TokenAgeSec !== 0 || p1.highestHoldersSinceBuy !== 1e9) {
            throw new Error(`${fx.fixtureId} ${sid} inert pos 哨兵被改写`);
        }
    }
    for (const [id, encoded] of Object.entries(fx.expect)) {
        if (id.startsWith('directCp')) {
            assertHasAllT4e(decode(encoded), `${fx.fixtureId}.${id}`);
        }
    }
}


function checkPrune001(fx) {
    const s1 = dec(fx, 'statePrune1');
    if (s1._bundleEvents.length !== 64) throw new Error(`prune1 events 应 64 得 ${s1._bundleEvents.length}`);
    if (s1._bundleEvents[0].ts !== T0 + 10000 || s1._bundleEvents[63].ts !== T0 + 16300) throw new Error('prune1 首尾 ts 异常');
    const s2 = dec(fx, 'statePrune2');
    if (s2._bundleEvents.length !== 65 || s2._bundleEvents[0].ts !== T0 + 15000) throw new Error(`prune2 应保留 65 行（头部未滑出即停）得 ${s2._bundleEvents.length}`);
    const s3 = dec(fx, 'statePrune3');
    if (s3._blockBuyAgg.size !== 61) throw new Error(`prune3 agg 应 61 得 ${s3._blockBuyAgg.size}`);
    const k3 = [...s3._blockBuyAgg.keys()].sort((a, b) => a - b);
    if (k3[0] !== 11 || k3[60] !== 71) throw new Error(`prune3 keys 异常 ${k3[0]}..${k3[60]}`);
    const s4 = dec(fx, 'statePrune4');
    if (s4._blockBuyAgg.size !== 64) throw new Error(`prune4 应 64 不删 得 ${s4._blockBuyAgg.size}`);
    const sPt = dec(fx, 'statePruneTick');
    if (sPt._bundleEvents.length !== 55 || sPt._bundleEvents[0].ts !== T0 + 31000) throw new Error(`pruneTick 异常 len=${sPt._bundleEvents.length} first=${sPt._bundleEvents[0].ts}`);

    const s256 = dec(fx, 'statePrune256');
    if (s256._bundleBlocks.size !== 256) throw new Error(`prune256 应 256 得 ${s256._bundleBlocks.size}`);
    const keys = [...s256._bundleBlocks.keys()].sort((a, b) => a - b);
    if (keys[0] !== 3 || keys[255] !== 258) throw new Error(`prune256 keys 异常 ${keys[0]}..${keys[255]}`);

    const sC = dec(fx, 'statePruneClusterTs');
    if (sC._bundleClusterTs.length !== 64 || sC._bundleClusterTs[0] !== T0 + 2000 || sC._bundleClusterTs[63] !== T0 + 100000) throw new Error('prune clusterTs 异常');
    if (sC._entryBundleBuyClusters !== 65 || sC._entryBundlePairMinGapSec !== 1) throw new Error('prune cluster counters 异常');

    const sd = dec(fx, 'statePruneSbDense');
    assertEq([...sd._sbEqBnbBlockSells.keys()].sort((a, b) => a - b), Array.from({ length: 17 }, (_, i) => 4 + i), 'prune sb dense keys');
    if (sd._sbEqBnbSellCount !== 21) throw new Error('prune sb dense sellCount 应 21');
    const ss = dec(fx, 'statePruneSbSparse');
    assertEq([...ss._sbEqBnbBlockSells.keys()].sort((a, b) => a - b), [100], 'prune sb sparse keys');

    const se = dec(fx, 'statePruneEntrySmall30s');
    assertEq([...se._entrySmallSellBlocks.keys()].sort((a, b) => a - b), [1, 2, 3], 'prune entrySmall blocks');
    if (se._entrySmallSellBundlePruneAt !== T0 + 31000) throw new Error('prune entrySmall pruneAt 异常');
}

function checkErrors001(fx) {
    const thr = (id) => {
        const raw = fx.expect[id];
        if (!raw || !raw.$jsThrow) throw new Error(`${id} 应 $jsThrow 得 ${JSON.stringify(raw)}`);
        return raw.$jsThrow;
    };
    const t1 = thr('errApplyNoState');
    if (t1.name !== 'Error' || t1.message !== '[FA] applyWalletTick: token 0xmissing 无 state——价格段必须先行（processTick deferWallet）') throw new Error(`errApplyNoState 文案异常 ${JSON.stringify(t1)}`);
    const t2 = thr('errBundleNoBlock');
    if (t2.name !== 'Error' || t2.message !== '[FA] 捆绑拉盘簇：钱包段先于价格段登记（token 0xnoblk 块 999 不在块表）——两阶段喂食契约被破坏') throw new Error(`errBundleNoBlock 文案异常 ${JSON.stringify(t2)}`);
    const t3 = thr('errStrTokenAmount');
    if (t3.name !== 'TypeError' || t3.message !== 'tokenAmount.toPrecision is not a function') throw new Error(`errStrTokenAmount 异常 ${JSON.stringify(t3)}`);
    for (const id of ['nullPtNoToken', 'nullPtTs0', 'nullAwtNoToken', 'nullAwtTs0', 'nullBuild', 'nullNeeded', 'nullSubset']) {
        if (dec(fx, id) !== null) throw new Error(`errors ${id} 应 null`);
    }
    const st = dec(fx, 'statsAfterInvalid');
    if (st.ticksProcessed !== 0 || st.factorsEmitted !== 0 || st.tokensRegistered !== 1 || st.trackedTokens !== 1) throw new Error(`errors statsAfterInvalid 异常 ${JSON.stringify(st)}`);
    const so = dec(fx, 'stateEmitOff');
    assertEq(so._blkCur, { bn: 100, buyBnb: 0.1, sellBnb: 0.1, buyTrades: 1, sellTrades: 1, relClose: 1e-8, relLogIdx: 2, lastTs: T0 + 1100 }, 'errors stateEmitOff blkCur');
    assertEq(so._buyAmountsAll, [0.1], 'errors stateEmitOff amounts');
    if (so._bundleEvents.length !== 1) throw new Error('errors stateEmitOff bundleEvents 应 1');
    assertEq(so._sellBlockMap.get(100), { bnb: 0.1, wallets: new Set(['w2']) }, 'errors stateEmitOff sellBlock');
    const stE = dec(fx, 'statsEmitOff');
    if (stE.ticksProcessed !== 2 || stE.factorsEmitted !== 0) throw new Error('errors statsEmitOff 异常');
    if (fx.events.length !== 0) throw new Error('errors events 应 0');
}

function checkKeys001(fx) {
    for (const id of ['keys', 'keysAfterReg']) {
        const s = dec(fx, id);
        if (!(s instanceof Set) || s.size !== 281) throw new Error(`${id} 应 281 Set 得 ${s && s.size}`);
        assertEq([...s].sort(), T4E_FACTOR_KEYS_UNION, `${id} 键集`);
        for (const k of T4E_KEYS) if (!s.has(k)) throw new Error(`${id} 缺 ${k}`);
    }
    const o = decode(fx.jsOracle);
    if (o.getFactorKeys.length !== 2) throw new Error('keys oracle 应 2 条');
    for (const e of o.getFactorKeys) {
        if (e.fullKeyCount !== 490 || e.fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') throw new Error('keys oracle 全量异常');
    }
}


function nkGet(res, key, label) {
    if (!res || !res.values || !Object.prototype.hasOwnProperty.call(res.values, key)) {
        throw new Error(`${label}: values 缺 ${key}`);
    }
    return res.values[key];
}
function nkAssertFull(res, full, keys, label) {
    for (const k of keys) {
        const a = nkGet(res, k, label);
        assertClose(a, full[k], `${label}.${k}`, 1e-9);
    }
}

function checkNeededkeys001(fx) {
    const full = dec(fx, 'nkFull');
    assertHasAllT4e(full, 'nk.nkFull');
    // full  spot
    const fullExp = {
        bundleClusterSize: 2, bundleClusterSharePct: 35.5, bundleClusterAmountRatio: 1.2,
        bundleClusterEvenGap: 1, bundleClusterSameTrader: 50, bundleClusterHoldCircPct: 25,
        top2BundleClusterHoldCircPct: 50, top3BundleClusterHoldCircPct: 75,
        evenClusterHoldCircPct: 62.5, evenClusterWallets: 5, evenClusterGroups: 2,
        launchBundleClusterSize: 2, launchBundleClusterSharePct: 35.5, launchEqualClusterWallets: 0,
        launchEqualClusterBnb: 0, launchFirstBlockWallets: 2, launchFirstWaveWallets: 6,
        launchBigBuyBnb: 3, launchSellBundleClusterSize: 1, launchBuyBundleWaves: 0,
        launchBuyBundleDominancePct: 0, launchBundleWaveMinWallets: 0, launchBundleWaveMaxBnb: 0,
        launchBundleWaveMaxWalletBnb: 0, launchFirstSecondBuyBnb: 0.3, launchPostFirstSecondMaxWalletBuyBnb: 0.7,
        bundledAvgTradeBnb300: 0.2, bundledEffBuyers300: 2,
        firstBlockBuyShare: 2.1 / 3.1, firstBlockBuySupplyPct: 2, firstBlockRiseFromLaunchPct: 122.41,
        firstBlockBuyTotalBnb: 0.3, firstBlockBuyMaxWalletBnb: 0.25, firstBlockBuyAmountSharePct: 9.68,
        tokenAgeSecSinceFirstBigBuy05: 7, tradedBlkCountSinceFirstBigBuy05: 4,
        tradesPerSecSinceFirstBigBuy05: 1.143, minMaxBlockSpanSinceFirstBigBuy05: 4,
        launchToFirstBigBuy05Sec: 1, buyVolumeBnbSinceFirstBigBuy05: 2.8,
        tokenAgeSecSinceFirstBigBuy08: 6, tradedBlkCountSinceFirstBigBuy08: 3,
        tradesPerSecSinceFirstBigBuy08: 1, minMaxBlockSpanSinceFirstBigBuy08: 2,
        launchToFirstBigBuy08Sec: 2, buyVolumeBnbSinceFirstBigBuy08: 2.1,
        curBlockBuyBnb: 0.3, curBlockChgPct: 16.67, curBlockSellBundleDump: 0, curBlockSellSharePct: 0,
        curBlockTotalBnb: 0.3, peakMcapBnb: 14, prevBlockChgPct: -7.69, prevBlockSellSharePct: 17.65,
        sellStreakBlocks: 0, blockGapLe1Pct16: 100, blockGapLe1Pct64: 100,
        blockLiquidityMedBnb: 0.7, blockLiquidityCv: 0.482,
        singleSellerBlockSellBnb: 0.15, sbEqBnbPairCount: 0, sbEqBnbPairSellSharePct: 0,
        exactRoundTripWalletSharePct: 0, exactRoundTripSellSharePct: 100, crossWalletExactSellCount: 1,
        maxBlockBuyBnb: 1.1, top2BlockBuyBnb: 1.8, maxSingleBuyTickBnb: 0.7,
        bundleBlockDensityPct: 75, bundle2WalletBnbSharePct: 75, bundle2WalletBnbShareWinPct: 75,
        bundle2WalletBnbShareWin32Pct: 75, bundle4WalletBuyerSharePct: 0,
        bundle4WalletPerWalletMedianBnb: null, smallBundle5WalletBuyerSharePct: 0,
        microBundleBlockCount: 0, microBundleBlockStreak: 0, buyAmountCoreCount: 7, buyAmountCoreRatio: 3.5,
        entryBundleBuyClusters: 0, entryBundlePairGapSec: null,
    };
    for (const [k, v] of Object.entries(fullExp)) {
        if (typeof v === 'number') assertClose(full[k], v, `nk full ${k}`, 1e-9);
        else assertEq(full[k], v, `nk full ${k}`);
    }

    // neededKeys ['age'] → 69 present / 12 absent
    const age = dec(fx, 'nkAge');
    if (age.presentKeys.length !== 69 || age.absentKeys.length !== 12) throw new Error(`nk age present/absent 异常 ${age.presentKeys.length}/${age.absentKeys.length}`);
    const expAbsent = [...age.absentKeys].sort();
    const expectedAbsent12 = [
        'buyVolumeBnbSinceFirstBigBuy05', 'buyVolumeBnbSinceFirstBigBuy08',
        'launchToFirstBigBuy05Sec', 'launchToFirstBigBuy08Sec',
        'minMaxBlockSpanSinceFirstBigBuy05', 'minMaxBlockSpanSinceFirstBigBuy08',
        'tokenAgeSecSinceFirstBigBuy05', 'tokenAgeSecSinceFirstBigBuy08',
        'tradedBlkCountSinceFirstBigBuy05', 'tradedBlkCountSinceFirstBigBuy08',
        'tradesPerSecSinceFirstBigBuy05', 'tradesPerSecSinceFirstBigBuy08',
    ].sort();
    assertEq(expAbsent, expectedAbsent12, 'nk age absent 12');
    for (const k of [...BUNDLE_CLUSTER_5_KEYS, ...T4E_BUNDLE_CLUSTER_11_KEYS.filter((x) => !BUNDLE_CLUSTER_5_KEYS.includes(x))]) {
        if (nkGet(age, k, 'nkAge') !== 0) throw new Error(`nk age ${k} 应占位 0 得 ${nkGet(age, k, 'nkAge')}`);
    }
    for (const k of LAUNCH_15_KEYS) if (nkGet(age, k, 'nkAge') !== 0) throw new Error(`nk age ${k} 应 0`);
    if (nkGet(age, 'bundledAvgTradeBnb300', 'nkAge') !== 0 || nkGet(age, 'bundledEffBuyers300', 'nkAge') !== 1) throw new Error('nk age bundledAvg 占位 0/1');
    for (const k of ['curBlockBuyBnb', 'curBlockChgPct', 'curBlockSellBundleDump', 'curBlockSellSharePct', 'curBlockTotalBnb', 'peakMcapBnb', 'prevBlockChgPct', 'prevBlockSellSharePct', 'blockLiquidityCv', 'blockLiquidityMedBnb', 'firstBlockBuyTotalBnb', 'firstBlockBuyMaxWalletBnb', 'firstBlockRiseFromLaunchPct', 'firstBlockBuyAmountSharePct', 'bundle4WalletPerWalletMedianBnb', 'buyAmountCoreRatio']) {
        if (nkGet(age, k, 'nkAge') !== null) throw new Error(`nk age ${k} 应 null 得 ${JSON.stringify(nkGet(age, k, 'nkAge'))}`);
    }
    if (nkGet(age, 'sellStreakBlocks', 'nkAge') !== 0 || nkGet(age, 'singleSellerBlockSellBnb', 'nkAge') !== 0 || nkGet(age, 'microBundleBlockCount', 'nkAge') !== 0 || nkGet(age, 'buyAmountCoreCount', 'nkAge') !== 0) throw new Error('nk age gated zero 异常');
    // 无条件键照常计算
    nkAssertFull(age, full, ['firstBlockBuyShare', 'firstBlockBuySupplyPct', 'bundle2WalletBnbSharePct', 'bundleBlockDensityPct', 'maxBlockBuyBnb', 'top2BlockBuyBnb', 'blockGapLe1Pct16', 'blockGapLe1Pct64', 'bundle4WalletBuyerSharePct', 'smallBundle5WalletBuyerSharePct', 'maxSingleBuyTickBnb', 'exactRoundTripWalletSharePct', 'exactRoundTripSellSharePct', 'crossWalletExactSellCount', 'sbEqBnbPairCount', 'sbEqBnbPairSellSharePct', 'entryBundleBuyClusters'], 'nkAge');
    if (nkGet(age, 'bundle2WalletBnbShareWinPct', 'nkAge') !== null || nkGet(age, 'bundle2WalletBnbShareWin32Pct', 'nkAge') !== null) throw new Error('nk age Win 未请求应 null');

    // neededKeys 32 fast keys
    const fast32 = dec(fx, 'nkFast32');
    if (fast32.presentKeys.length + fast32.absentKeys.length !== 81) throw new Error('nk fast32 非 81 划分');
    if (fast32.presentKeys.length !== 69 || fast32.absentKeys.length !== 12) throw new Error(`nk fast32 present/absent 异常 ${fast32.presentKeys.length}/${fast32.absentKeys.length}`);
    for (const k of T4E_SUBSET_FAST_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(fast32.values, k)) throw new Error(`nk fast32 values 缺 ${k}`);
        assertClose(fast32.values[k], full[k], `nk fast32 ${k}`, 1e-9);
    }
    // subset 32
    const sub32 = dec(fx, 'nkSubset32');
    assertEq(sub32.requestedKeys, [...T4E_SUBSET_FAST_KEYS].sort(), 'nk subset32 requested');
    assertEq(sub32.actualKeys, [...T4E_SUBSET_FAST_KEYS].sort(), 'nk subset32 actual');
    for (const k of T4E_SUBSET_FAST_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(sub32.values, k)) throw new Error(`nk subset32 缺 ${k}`);
        assertClose(sub32.values[k], full[k], `nk subset32 ${k}`, 1e-9);
    }

    // 单组请求
    const bnd = dec(fx, 'nkBundle');
    nkAssertFull(bnd, full, T4E_BUNDLE_CLUSTER_11_KEYS, 'nkBundle');
    for (const k of LAUNCH_15_KEYS) if (nkGet(bnd, k, 'nkBundle') !== 0) throw new Error(`nkBundle ${k} 应 0`);
    if (nkGet(bnd, 'bundledAvgTradeBnb300', 'nkBundle') !== 0 || nkGet(bnd, 'bundledEffBuyers300', 'nkBundle') !== 1) throw new Error('nkBundle bundledAvg 占位异常');
    if (nkGet(bnd, 'curBlockBuyBnb', 'nkBundle') !== null || nkGet(bnd, 'firstBlockBuyTotalBnb', 'nkBundle') !== null || nkGet(bnd, 'firstBlockRiseFromLaunchPct', 'nkBundle') !== null) throw new Error('nkBundle 未请求组应 null');
    if (!bnd.absentKeys.includes('tokenAgeSecSinceFirstBigBuy05')) throw new Error('nkBundle 应仍缺 firstBigBuy');

    const ln = dec(fx, 'nkLaunch');
    nkAssertFull(ln, full, LAUNCH_15_KEYS, 'nkLaunch');
    for (const k of T4E_BUNDLE_CLUSTER_11_KEYS) if (nkGet(ln, k, 'nkLaunch') !== 0) throw new Error(`nkLaunch ${k} 应 0`);
    if (nkGet(ln, 'bundledAvgTradeBnb300', 'nkLaunch') !== 0 || nkGet(ln, 'bundledEffBuyers300', 'nkLaunch') !== 1) throw new Error('nkLaunch bundledAvg 占位异常');

    const avg = dec(fx, 'nkAvg');
    assertClose(nkGet(avg, 'bundledAvgTradeBnb300', 'nkAvg'), 0.2, 'nkAvg avg');
    if (nkGet(avg, 'bundledEffBuyers300', 'nkAvg') !== 2) throw new Error('nkAvg eff 应 2');
    for (const k of LAUNCH_15_KEYS) if (nkGet(avg, k, 'nkAvg') !== 0) throw new Error(`nkAvg ${k} 应 0`);

    const cur = dec(fx, 'nkCur');
    if (nkGet(cur, 'curBlockBuyBnb', 'nkCur') !== 0.3) throw new Error(`nkCur curBlockBuyBnb 应 .3 得 ${nkGet(cur, 'curBlockBuyBnb', 'nkCur')}`);
    for (const k of ['curBlockChgPct', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump']) {
        if (nkGet(cur, k, 'nkCur') !== null) throw new Error(`nkCur ${k} 未请求应 null 得 ${JSON.stringify(nkGet(cur, k, 'nkCur'))}`);
    }

    const peak = dec(fx, 'nkPeak');
    if (nkGet(peak, 'peakMcapBnb', 'nkPeak') !== 14) throw new Error(`nkPeak peakMcapBnb 应 14 得 ${nkGet(peak, 'peakMcapBnb', 'nkPeak')}`);
    if (nkGet(peak, 'prevBlockSellSharePct', 'nkPeak') !== null || nkGet(peak, 'prevBlockChgPct', 'nkPeak') !== null || nkGet(peak, 'sellStreakBlocks', 'nkPeak') !== 0) throw new Error('nkPeak 未请求 prev/streak 异常');

    const win = dec(fx, 'nkWin');
    assertClose(nkGet(win, 'bundle2WalletBnbShareWinPct', 'nkWin'), 75, 'nkWin WinPct');
    if (nkGet(win, 'bundle2WalletBnbShareWin32Pct', 'nkWin') !== null) throw new Error('nkWin Win32Pct 未请求应 null');
    assertClose(nkGet(win, 'bundle2WalletBnbSharePct', 'nkWin'), 75, 'nkWin sharePct');

    const fbt = dec(fx, 'nkFbTotal');
    if (nkGet(fbt, 'firstBlockBuyTotalBnb', 'nkFbTotal') !== 0.3) throw new Error(`nkFbTotal total 应 .3 得 ${nkGet(fbt, 'firstBlockBuyTotalBnb', 'nkFbTotal')}`);
    for (const k of ['firstBlockBuyMaxWalletBnb', 'firstBlockRiseFromLaunchPct', 'firstBlockBuyAmountSharePct']) {
        if (nkGet(fbt, k, 'nkFbTotal') !== null) throw new Error(`nkFbTotal ${k} 未请求应 null`);
    }
    assertClose(nkGet(fbt, 'firstBlockBuyShare', 'nkFbTotal'), full.firstBlockBuyShare, 'nkFbTotal share');
    if (nkGet(fbt, 'firstBlockBuySupplyPct', 'nkFbTotal') !== 2) throw new Error('nkFbTotal supply 应 2');

    const core = dec(fx, 'nkCore');
    if (nkGet(core, 'buyAmountCoreCount', 'nkCore') !== 7) throw new Error('nkCore count 应 7');
    assertClose(nkGet(core, 'buyAmountCoreRatio', 'nkCore'), 3.5, 'nkCore ratio');

    const single = dec(fx, 'nkSingle');
    if (nkGet(single, 'singleSellerBlockSellBnb', 'nkSingle') !== 0.15) throw new Error(`nkSingle 应 .15 得 ${nkGet(single, 'singleSellerBlockSellBnb', 'nkSingle')}`);

    const callB = dec(fx, 'nkCallBundle');
    for (const k of T4E_BUNDLE_CLUSTER_11_KEYS) assertClose(callB.factors[k], full[k], `nkCallBundle ${k}`, 1e-9);
    if (callB.out.blk !== 102) throw new Error(`nkCallBundle out.blk 应 102 得 ${callB.out.blk}`);
    assertEq(callB.out.wallets, ['w5', 'w6'], 'nkCallBundle out.wallets');
    assertClose(callB.out.windowBuyBnb, 3.1, 'nkCallBundle out.windowBuyBnb');

    const liqMed = dec(fx, 'nkLiqMed');
    if (nkGet(liqMed, 'blockLiquidityMedBnb', 'nkLiqMed') !== 1) throw new Error(`nkLiqMed med 应 1 得 ${nkGet(liqMed, 'blockLiquidityMedBnb', 'nkLiqMed')}`);
    assertClose(nkGet(liqMed, 'blockLiquidityCv', 'nkLiqMed'), 0.429, 'nkLiqMed cv', 1e-9);
    const sMed = dec(fx, 'nkSubLiqMed');
    assertEq(sMed.requestedKeys, ['blockLiquidityMedBnb'], 'nkSubLiqMed keys');
    assertEq(sMed.actualKeys, ['blockLiquidityMedBnb'], 'nkSubLiqMed actual');
    assertEq(Object.keys(sMed.values), ['blockLiquidityMedBnb'], 'nkSubLiqMed values keys');
    if (sMed.values.blockLiquidityMedBnb !== 1) throw new Error('nkSubLiqMed 值异常');
    const sCv = dec(fx, 'nkSubLiqCv');
    assertEq(sCv.actualKeys, ['blockLiquidityCv'], 'nkSubLiqCv keys');
    assertClose(Object.values(sCv.values)[0], 0.429, 'nkSubLiqCv 值');
    const sBoth = dec(fx, 'nkSubLiqBoth');
    assertEq(sBoth.actualKeys, ['blockLiquidityCv', 'blockLiquidityMedBnb'], 'nkSubLiqBoth keys');
    if (sBoth.values.blockLiquidityMedBnb !== 1) throw new Error('nkSubLiqBoth med');
    assertClose(sBoth.values.blockLiquidityCv, 0.429, 'nkSubLiqBoth cv');
    const liqAge = dec(fx, 'nkLiqAge');
    if (nkGet(liqAge, 'blockLiquidityMedBnb', 'nkLiqAge') !== null || nkGet(liqAge, 'blockLiquidityCv', 'nkLiqAge') !== null || nkGet(liqAge, 'singleSellerBlockSellBnb', 'nkLiqAge') !== 0) throw new Error('nkLiqAge 未请求应 null/0');
}

function checkVtFractional001(fx) {
    const fq = snapDec(fx, 'snapFracAtQuarter');
    const fh = snapDec(fx, 'snapFracAtHalf');
    const ii = snapDec(fx, 'snapIntV1');
    assertHasAllT4e(fq, 'vt.snapFracAtQuarter');
    if (fq.bundleClusterSize !== 3 || fq.bundleClusterSharePct !== 100 || fq.bundleClusterAmountRatio !== 2 || fq.bundleClusterEvenGap !== 1 || fq.bundleClusterSameTrader !== 33.3) {
        throw new Error(`vt fracAtQuarter 异常 ${JSON.stringify({ s: fq.bundleClusterSize, sh: fq.bundleClusterSharePct, r: fq.bundleClusterAmountRatio, g: fq.bundleClusterEvenGap, t: fq.bundleClusterSameTrader })}`);
    }
    if (fh.bundleClusterSize !== 2 || fh.bundleClusterSharePct !== 100 || fh.bundleClusterAmountRatio !== 2 || fh.bundleClusterEvenGap !== 1 || fh.bundleClusterSameTrader !== 50) {
        throw new Error(`vt fracAtHalf 异常 ${JSON.stringify({ s: fh.bundleClusterSize, sh: fh.bundleClusterSharePct, r: fh.bundleClusterAmountRatio, g: fh.bundleClusterEvenGap, t: fh.bundleClusterSameTrader })}`);
    }
    for (const k of ['bundleClusterSize', 'bundleClusterSharePct', 'bundleClusterAmountRatio', 'bundleClusterEvenGap', 'bundleClusterSameTrader']) {
        assertEq(ii[k], fh[k], `vt intV1 ${k} 与小数对照`);
    }

    const fa = snapDec(fx, 'snapFracAvg'), fam = snapDec(fx, 'snapFracAvgMid'), ia = snapDec(fx, 'snapIntAvg');
    if (fa.bundledAvgTradeBnb300 !== 0.15 || fa.bundledEffBuyers300 !== 2) throw new Error(`vt fracAvg 异常 ${fa.bundledAvgTradeBnb300}/${fa.bundledEffBuyers300}`);
    if (fam.bundledAvgTradeBnb300 !== 0.1667 || fam.bundledEffBuyers300 !== 3) throw new Error(`vt fracAvgMid 异常 ${fam.bundledAvgTradeBnb300}/${fam.bundledEffBuyers300}`);
    if (ia.bundledAvgTradeBnb300 !== 0.15 || ia.bundledEffBuyers300 !== 2) throw new Error('vt intAvg 异常');

    const fA = snapDec(fx, 'snapFbbFracA'), fB = snapDec(fx, 'snapFbbFracB');
    const iA = snapDec(fx, 'snapFbbIntA'), iB = snapDec(fx, 'snapFbbIntB');
    const fbbExp = (v, age05, tps05, age08, tps08, tag) => {
        const exp = {
            tokenAgeSecSinceFirstBigBuy05: age05, tradesPerSecSinceFirstBigBuy05: tps05,
            tokenAgeSecSinceFirstBigBuy08: age08, tradesPerSecSinceFirstBigBuy08: tps08,
            tradedBlkCountSinceFirstBigBuy05: 3, tradedBlkCountSinceFirstBigBuy08: 2,
            minMaxBlockSpanSinceFirstBigBuy05: 3, minMaxBlockSpanSinceFirstBigBuy08: 2,
            launchToFirstBigBuy05Sec: 0, launchToFirstBigBuy08Sec: 1,
            buyVolumeBnbSinceFirstBigBuy05: 1.5, buyVolumeBnbSinceFirstBigBuy08: 1.0,
        };
        for (const [k, e] of Object.entries(exp)) assertClose(v[k], e, `${tag}.${k}`, 1e-9);
    };
    fbbExp(fA, 6.99, 0.715, 5.99, 0.668, 'vt fbbFracA');
    fbbExp(fB, 7, 0.714, 6, 0.667, 'vt fbbFracB');
    fbbExp(iA, 6.99, 0.715, 5.99, 0.668, 'vt fbbIntA');
    fbbExp(iB, 7, 0.714, 6, 0.667, 'vt fbbIntB');
    const stFbb = dec(fx, 'stateFbbFrac');
    if (stFbb._blockFirstTsAll.get(300) !== T0 + 4000.25 || stFbb._blockFirstTsAll.get(301) !== T0 + 5000.5 || stFbb._blockFirstTsAll.get(302) !== T0 + 6000.5) {
        throw new Error('vt stateFbbFrac 时间精度丢失');
    }

    if (snapDec(fx, 'snapFbFracExact').firstBlockBuyShare !== 1) throw new Error('vt fbFracExact share 应 1');
    if (snapDec(fx, 'snapFbFracBefore').firstBlockBuyShare !== null || snapDec(fx, 'snapFbFracBefore2').firstBlockBuyShare !== null) throw new Error('vt fbFracBefore share 应 null');
    if (snapDec(fx, 'snapFbIntExact').firstBlockBuyShare !== 1 || snapDec(fx, 'snapFbIntBefore').firstBlockBuyShare !== null) throw new Error('vt fbInt 边界异常');

    const stVw = dec(fx, 'stateVtWave');
    const p1 = stVw._positions.get('p1');
    assertEq(p1._pwRtWaveGroups, new Map([['300|300', 1], ['301|301', 1], ['304|304', 1], ['306|306', 1], ['307|307', 1]]), 'vt wave groups');
    if (p1._pwRtWaveMax !== 1) throw new Error(`vt wave max 应 1 得 ${p1._pwRtWaveMax}`);
    for (const g of ['302|302', '303|303', '305|305']) if (p1._pwRtWaveGroups.has(g)) throw new Error(`vt wave 不应含 ${g}`);

    const sf = snapDec(fx, 'snapSinceFrac');
    if (sf.entryBundleBuyClusters !== 2 || sf.entryBundlePairGapSec !== 0.25) throw new Error(`vt sinceFrac 异常 ${sf.entryBundleBuyClusters}/${sf.entryBundlePairGapSec}`);
    const stSf = dec(fx, 'stateSinceFrac');
    assertEq(stSf._bundleClusterTs, [T0 + 500.5, T0 + 750.5], 'vt sinceFrac clusterTs');
    if (stSf._entryBundlePairMinGapSec !== 0.25) throw new Error(`vt sinceFrac minGap 应 .25 得 ${stSf._entryBundlePairMinGapSec}`);
    const si = snapDec(fx, 'snapSinceInt');
    if (si.entryBundleBuyClusters !== 1 || si.entryBundlePairGapSec !== null) throw new Error(`vt sinceInt 异常 ${si.entryBundleBuyClusters}/${si.entryBundlePairGapSec}`);
}

// __MORE_CHECKS__

// ───────────────────────── main ─────────────────────────

function main() {
    if (T4E_KEY_HASH !== EXPECTED_T4E_KEY_HASH) throw new Error(`81 键 sha256 不符: ${T4E_KEY_HASH}`);
    if (T4E_EMPTY_ZERO_KEYS.length !== 38 || T4E_EMPTY_NULL_KEYS.length !== 42) throw new Error('空态 38/42 分组长度异常');
    {
        const zs = new Set(T4E_EMPTY_ZERO_KEYS), ns = new Set(T4E_EMPTY_NULL_KEYS);
        if (zs.size !== 38 || ns.size !== 42) throw new Error('空态分组有重复键');
        for (const k of zs) if (ns.has(k)) throw new Error(`空态键同时出现在 0 与 null 组: ${k}`);
        const us = new Set([...zs, ...ns, ...Object.keys(T4E_EMPTY_OTHER)]);
        if (us.size !== 81 || T4E_KEYS.some((k) => !us.has(k))) throw new Error('空态 38+42+1 != 81 键全集');
    }
    if (T4E_PROJECTION_KEYS.length !== 281) throw new Error(`T4e 投影应 281 键，得 ${T4E_PROJECTION_KEYS.length}`);
    if (T4E_SUBSET_FAST_KEYS.length !== 32) throw new Error('T4e 子集快键应 32');
    const args = process.argv.slice(2);
    let outDir = OUT_DIR;
    let only = null;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
        else if (args[i] === '--only' && args[i + 1]) only = new Set(args[++i].split(',').map((s) => s.trim()).filter(Boolean));
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('用法: node scripts/rust-parity/record-fa-t4e-fixtures.cjs [--out <dir>] [--only <id,...>]');
            process.exit(0);
        }
    }
    fs.mkdirSync(outDir, { recursive: true });
    if (only === null) for (const f of fs.readdirSync(outDir)) if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f));

    const builders = [
        buildDefault001, buildBundle001, buildLaunch001, buildLaunchDefer001, buildBlocktables001,
        buildFirstblock001, buildCurblock001, buildFirstbigbuy001,
        buildEqbnb001, buildRoundtrip001,
        buildEntrysmall001, buildEntrysmallPruneOrder001, buildEqualbundle001, buildMisc001,
        buildDeferOrder001, buildBundleDeferUnordered001, buildRandom001, buildRandom002, buildRandom003,
        buildPrune001, buildErrors001, buildKeys001, buildNeededkeys001, buildVtFractional001,
        // __MORE_BUILDER_LIST__
    ];
    const defs = [];
    for (const b of builders) {
        const def = b();
        if (only !== null && !only.has(def.id)) continue;
        defs.push(def);
    }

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

    // 投影/键集全局检查
    for (const fx of fixtures) checkProjections(fx);
    if (ids.has('fa-t4e-default-001')) checkDefault001(byId('fa-t4e-default-001'));
    if (ids.has('fa-t4e-bundle-001')) checkBundle001(byId('fa-t4e-bundle-001'));
    if (ids.has('fa-t4e-launch-001')) checkLaunch001(byId('fa-t4e-launch-001'));
    if (ids.has('fa-t4e-launch-defer-001')) checkLaunchDefer001(byId('fa-t4e-launch-defer-001'));
    if (ids.has('fa-t4e-blocktables-001')) checkBlocktables001(byId('fa-t4e-blocktables-001'));
    if (ids.has('fa-t4e-firstblock-001')) checkFirstblock001(byId('fa-t4e-firstblock-001'));
    if (ids.has('fa-t4e-curblock-001')) checkCurblock001(byId('fa-t4e-curblock-001'));
    if (ids.has('fa-t4e-firstbigbuy-001')) checkFirstbigbuy001(byId('fa-t4e-firstbigbuy-001'));
    if (ids.has('fa-t4e-eqbnb-001')) checkEqbnb001(byId('fa-t4e-eqbnb-001'));
    if (ids.has('fa-t4e-roundtrip-001')) checkRoundtrip001(byId('fa-t4e-roundtrip-001'));
    if (ids.has('fa-t4e-entrysmall-001')) checkEntrysmall001(byId('fa-t4e-entrysmall-001'));
    if (ids.has('fa-t4e-entrysmall-prune-order-001')) checkPruneOrder001(byId('fa-t4e-entrysmall-prune-order-001'));
    if (ids.has('fa-t4e-equalbundle-001')) checkEqualbundle001(byId('fa-t4e-equalbundle-001'));
    if (ids.has('fa-t4e-misc-001')) checkMisc001(byId('fa-t4e-misc-001'));
    if (ids.has('fa-t4e-defer-order-001')) checkDeferOrder001(byId('fa-t4e-defer-order-001'));
    if (ids.has('fa-t4e-bundle-defer-unordered-001')) checkBundleDeferUnordered001(byId('fa-t4e-bundle-defer-unordered-001'));
    if (ids.has('fa-t4e-random-001')) checkRandomT4e(byId('fa-t4e-random-001'));
    if (ids.has('fa-t4e-random-002')) checkRandomT4e(byId('fa-t4e-random-002'));
    if (ids.has('fa-t4e-random-003')) checkRandomT4e(byId('fa-t4e-random-003'));
    if (ids.has('fa-t4e-prune-001')) checkPrune001(byId('fa-t4e-prune-001'));
    if (ids.has('fa-t4e-errors-001')) checkErrors001(byId('fa-t4e-errors-001'));
    if (ids.has('fa-t4e-keys-001')) checkKeys001(byId('fa-t4e-keys-001'));
    if (ids.has('fa-t4e-neededkeys-001')) checkNeededkeys001(byId('fa-t4e-neededkeys-001'));
    if (ids.has('fa-t4e-vt-fractional-001')) checkVtFractional001(byId('fa-t4e-vt-fractional-001'));
    // __MORE_CHECK_LIST__

    // full 模式投影并集 == 81
    const union = new Set();
    for (const fx of fixtures) {
        if (fx.projection.mode !== 'full') continue;
        for (const v of Object.values(fx.expect)) collectFullProjectionKeys(v, union);
        for (const e of fx.events) collectFullProjectionKeys(e.factors, union);
    }
    for (const k of T4E_KEYS) {
        if (only === null && !union.has(k)) throw new Error(`full 模式 81 键投影并集缺 ${k}`);
    }
    if (only === null && union.size !== 81) throw new Error(`full 模式投影并集应恰 81 键，得 ${union.size}`);

    console.log(`M1-T4e fixtures 录制完成：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`81 键 sha256 = ${T4E_KEY_HASH}（与 spec 一致）`);
    let totalOps = 0, totalExpect = 0, totalEvents = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events;
        console.log(`  ${s.id}: ops=${s.ops} expectIds=${s.expectIds} events=${s.events}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events`);
}

function looksLikeFullProjection(v) {
    return v && typeof v === 'object' && !Array.isArray(v)
        && Object.prototype.hasOwnProperty.call(v, 'platform')
        && Object.prototype.hasOwnProperty.call(v, 'tokenAgeSec');
}
function collectFullProjectionKeys(v, set) {
    if (looksLikeFullProjection(v)) {
        for (const k of T4E_KEYS) if (Object.prototype.hasOwnProperty.call(v, k)) set.add(k);
    } else if (v && typeof v === 'object' && !Array.isArray(v) && v.factors && looksLikeFullProjection(v.factors)) {
        for (const k of T4E_KEYS) if (Object.prototype.hasOwnProperty.call(v.factors, k)) set.add(k);
    }
}

function checkProjections(fx) {
    const mode = fx.projection.mode;
    for (const [id, encoded] of Object.entries(fx.expect)) {
        if (fx.jsOnlyExpectIds && fx.jsOnlyExpectIds.includes(id)) continue;
        const v = decode(encoded);
        if (mode === 'full') {
            if (looksLikeFullProjection(v)) assertHasAllT4e(v, `${fx.fixtureId}.${id}`);
            if (v && typeof v === 'object' && v.factors && looksLikeFullProjection(v.factors)) {
                assertHasAllT4e(v.factors, `${fx.fixtureId}.${id}.factors`);
            }
            // processTick 返回 {factors:null|obj, priceAccepted, priceOutlier} 的 null factors 放行
            if (v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'priceAccepted') && v.factors === null) {
                // emitFactors:false 无 factors
            } else if (v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'priceAccepted') && v.factors) {
                assertHasAllT4e(v.factors, `${fx.fixtureId}.${id}.factors`);
            }
        } else if (mode === 'mixed') {
            if (v && typeof v === 'object' && Array.isArray(v.presentKeys) && Array.isArray(v.absentKeys)) {
                const union = new Set([...v.presentKeys, ...v.absentKeys]);
                if (union.size !== 81 || union.size !== v.presentKeys.length + v.absentKeys.length) {
                    throw new Error(`${fx.fixtureId}.${id}: present/absent 非 81 划分`);
                }
                for (const k of T4E_KEYS) if (!union.has(k)) throw new Error(`${fx.fixtureId}.${id}: present/absent 缺 ${k}`);
                assertEq(Object.keys(v.values), v.presentKeys, `${fx.fixtureId}.${id}.values keys`);
            }
            if (v && typeof v === 'object' && Array.isArray(v.requestedKeys) && Array.isArray(v.actualKeys)) {
                assertEq(v.actualKeys, v.requestedKeys, `${fx.fixtureId}.${id}.actual==requested`);
                assertEq(Object.keys(v.values).sort(), v.requestedKeys.slice().sort(), `${fx.fixtureId}.${id}.values keys`);
            }
        }
    }
    for (const e of fx.events) {
        if (mode === 'full') assertHasAllT4e(e.factors, `${fx.fixtureId}.event.${e.tokenAddress}`);
    }
}

if (require.main === module) main();

module.exports = {
    T0, cfg, sharedInit, tickOf, neutralTick, mkDef, isoFields, isoEven, inertPos, mulberry32,
};
