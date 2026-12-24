#!/usr/bin/env node
'use strict';
/**
 * M1-T4b FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：node scripts/rust-parity/record-fa-t4b-fixtures.cjs [--out <dir>]
 * 输出：rust/fixtures/fa/t4b/<fixtureId>.json（spec M1-T4b §8；schema 沿用 T4a §9.1，
 *       projection 投影 T4A∪T4B=120 键；每个 fixture 落 sourceSha256 / baselineCommit /
 *       projection.expectIds / 顶层 expectIds / eventsExpectCount / pathDependent）
 *
 * 说明：
 *   - 所有期望由真实 require 当前 JS 源码运行得出（经 fa-t4b-fixture-harness.cjs；每 fixture 重新 require FA）。
 *   - 不定义 JS 不存在的 computePriceBackToAlmostLaunch oracle op（r3 §8.1）；
 *     priceBack 只录真实 JS buildFactorMap 可达 null 用例 + 真实 JS static API 契约。
 *   - 跨路径分类按 r3 §2.5 单类表（(c)>(b)>(a) 优先级；47+22+13=82）。
 *   - 两阶段 defer 类场景遵守 T4b 可对拍边界：quiet 触发的实例要么先 patchTokenState 种子钱包态
 *     且之前/当笔 tick 的 walletAddr 不写入 T4d/T4f 字段，要么全 defer（价格段 quiet 定格时空态），
 *     避免依赖尚未实现的 T4f `_walletEvents`/`_firstBigBuyer` 生产写点。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4b');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4b-fixtures.cjs';

const H = require('./fa-t4b-fixture-harness.cjs');
const {
    T4A_KEYS, T4B_KEYS, T4B_KEY_HASH, EXPECTED_T4B_KEY_HASH, GRADUAL_KEYS,
    T4B_PROJECTION_KEYS, DEFAULT_STATE_FIELDS, encode, decode, validateEncoded, sha256,
} = H;

const T0 = 1700000000000;

const SOURCE_PATHS = [
    'src/services/FourMemeFactorAggregator.js',
    'src/market-analysis/launch-price.js',
    'src/trading-engine/pre-check/aggregator-routers.js',
    'src/market-analysis/cheat-grade.js',
    'src/market-analysis/buy-point-snapshot.js',
    'src/market-analysis/sell-point-type-router.js',
    'src/market-analysis/mm-shape-monitor.js',
    'src/market-analysis/entry-small-sell-bundle-exit.js',
    'src/trading-engine/core/burst-cooldown-exit.js',
    'src/trading-engine/TrendDetector.js',
    'src/trading-engine/HolderTrendDetector.js',
];
const SOURCE_SHA256 = Object.fromEntries(SOURCE_PATHS.map((rel) => [
    rel,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'),
]));

// r3 §2.5 跨路径单类表（(c)>(b)>(a)；每键唯一归类；47+22+13=82）
const CLASS_A = Object.freeze([
    'actTrades', 'actTraders', 'actBuyers', 'actSellers', 'actNewTraders', 'actTradesPerSec',
    'actTradesPerSec30s', 'splitBuyWallets90', 'anchor15sMaxBuyBnb', 'buyCount60s', 'crowdWallets30s',
    'tradesRouterPct', 'gmgnRouterBuySharePct', 'max5sRisePct', 'max10sDropPct', 'chg3Pct', 'chg5Pct',
    'chg10Pct', 'chg30Pct', 'chg60Pct', 'chg300Pct', 'priceMa60SlopePct', 'reboundFromLow5sPct',
    'crashSpeedPctPerSec', 'risePct5m', 'riseVel5m', 'maxBlockDropPct', 'maxBlockRisePct',
    'recentMaxBlockRisePct', 'recentBlockDropPct', 'quietSpanMs', 'quietSurgeBuyBnb', 'quietSurgeSellBnb',
    'quietSurgeSec', 'burstStallMs', 'burstWaveBuyBnb', 'burstWaveBuyN', 'burstWaveSec', 'burstWaveSellBnb',
    'quietExitVsLaunchPct', 'idleSecSinceLastSubstantialTick', 'idleSecSinceLastTick',
    'maxTickGapAfter20TradesSec', 'maxTickGapSec', 'prevTickGapBlocks', 'prevTickGapSec',
    'secSinceLastLongTickGap',
]);
const CLASS_B = Object.freeze([
    'actBuyBnb', 'actSellBnb', 'actNetBnb', 'actTotalBnb', 'actTotalBnb15s', 'actTotalBnb300s',
    'actTotalBnb30s', 'actTotalBnb60Ex15', 'actTotalBnb60Ex15Buy', 'actTotalBnb60s', 'actTotalBnb90Ex60',
    'actTotalBnb90Ex60Buy', 'actTotalBnb90s', 'actAvgTradeBnb', 'actTradersPerBnb', 'actNewTradersRatio',
    'tailBuyBnb4s', 'tailBuyBnb6s', 'splitBuyBnb90', 'splitBuySharePct90', 'tinyBuySharePct60s',
    'blkNetBuyRatioPct',
]);
const CLASS_C = Object.freeze([
    'tradesNetBuyRatioLongWin', 'tradesNetBuyRatioShortWin', 'tradesNetBuyShortWinBnb',
    'quietExitBigBuyers', 'quietExitEndWithSell', 'quietExitLatchHoldPct', 'quietExitOthersBuyBnb',
    'quietExitTailBuyBnbEx', 'anchorTickIsBuy', 'buyTickBnb', 'tradedBlkWin30s', 'tradedBlkWin60s',
    'priceBackToAlmostLaunch',
]);
const PATH_CLASSES = Object.freeze({ a: CLASS_A, b: CLASS_B, c: CLASS_C });
const PATH_DEPENDENT_KEYS = Object.freeze([...CLASS_C]);
// 允许跨臂（直推 vs 乱序 defer）差异的 key 集合（(c) 类 13 键；b 类容差 1e-9）
const CLASS_A_SET = new Set(CLASS_A);
const CLASS_B_SET = new Set(CLASS_B);
const CLASS_C_SET = new Set(CLASS_C);

// 常用 state 字段快照集合
const ST_T4B_FIELDS = Object.freeze([
    'lastTickAt', 'lastSubstantialTickAt', '_recentCumBnb', '_recentCumStartTs',
    '_blockGapRing', '_blockGapLast', '_lastTickGapBlocks', '_maxTickGapSec',
    '_maxTickGapAfter20TradesSec', '_lastLongTickGapEndAt', '_lastTickGapSec',
    '_quietSpanMs', '_quietSurgeStartTs', '_quietSurgeBuyBnb', '_quietSurgeSellBnb',
    '_quietExitPriceBnb', '_quietExitSnap', '_burstStallMs', '_burstWaveStartTs',
    '_burstWaveBuyBnb', '_burstWaveSellBnb', '_burstWaveBuyN', '_blkFlow', '_blkFlowMax',
    '_actBlockTs', '_walletFirstSeenTs', '_relPriceTrend', '_relPriceTrendLastPruned',
    '_max5sRisePct', '_max10sDropPct', '_curBlock', '_curBlockClose', '_curBlockHigh',
    '_prevBlockClose', '_maxBlockDropPct', '_maxBlockRisePct', '_blockRiseRing',
    '_blockCloseRing', 'totalRouterBuyBnb', 'gmgnRouterBuyBnb', '_walletEvents',
    '_firstBigBuyer', '_positions', '_lastPositionKey',
]);
const ST_T4B_QUIET_FIELDS = Object.freeze([
    'lastTickAt', '_quietSpanMs', '_quietSurgeStartTs', '_quietSurgeBuyBnb', '_quietSurgeSellBnb',
    '_quietExitPriceBnb', '_quietExitSnap', '_burstStallMs', '_burstWaveStartTs',
    '_burstWaveBuyBnb', '_burstWaveSellBnb', '_burstWaveBuyN',
]);
const ST_T4B_REL_FIELDS = Object.freeze([
    '_relPriceTrend', '_relPriceTrendLastPruned', '_max5sRisePct', '_max10sDropPct',
    '_recentTicks', '_positions', '_lastPositionKey',
]);
const ST_T4B_BLOCK_FIELDS = Object.freeze([
    '_curBlock', '_curBlockClose', '_curBlockHigh', '_prevBlockClose', '_maxBlockDropPct',
    '_maxBlockRisePct', '_blockRiseRing', '_blockCloseRing',
]);
const ST_T4B_BLKWIN_FIELDS = Object.freeze([
    '_actBlockTs', '_blkFlow', '_blkFlowMax', '_blockGapRing', '_blockGapLast', '_lastTickGapBlocks',
]);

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

function tick(token, o = {}) {
    return Object.assign({
        token_address: token,
        trade_type: 'buy',
        trader_address: '0xtraderA',
        sender_address: '0xsenderA',
        price_bnb: 0.00001,
        price_usd: 0.006,
        bnb_amount: 0.01,
        token_amount: 1000,
        offers: 0,
        funds_bnb: 0,
        block_number: 100,
        timestamp: T0 + 1000,
        tx_hash: '0xtx1',
        log_index: 1,
    }, o);
}

function walletNull(o = {}) {
    return Object.assign({ trader_address: null, sender_address: null }, o);
}

function without(obj, keys) {
    const out = Object.assign({}, obj);
    for (const k of keys) delete out[k];
    return out;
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
        includeFullFactorKeys: def.includeFullFactorKeys === true,
        expectIds,
        eventsExpectCount,
        pathDependent: def.pathDependent === true,
        pathDependence: def.pathDependence,
    };
}

// ───────────────────────── 各 fixture 定义 ─────────────────────────

/* 1. fa-t4b-default-001：空态 82 键默认值（41 null + 41 zero）+ 状态 + getFactorKeys(143) */
function buildDefault001() {
    const token = '0xdefault';
    const ops = [
        {
            op: 'registerToken', token,
            info: { createdAtMs: T0, totalSupply: 1e9, symbol: 'DEF' },
            expectId: 'reg',
        },
        { op: 'buildFactorMap', token, now: T0 + 60000, expectId: 'snap' },
        { op: 'buildFactorMap', token: '0xmissing', now: T0 + 60000, expectId: 'missing' },
        { op: 'getTokenState', token, fields: ['platform', 'quoteToken', 'launchPriceBnb', 'totalSupply', 'createdAtMs', ...ST_T4B_QUIET_FIELDS, '_blockGapRing', '_blockGapLast', '_lastTickGapBlocks', '_maxTickGapSec', '_maxTickGapAfter20TradesSec', '_lastLongTickGapEndAt', '_lastTickGapSec', 'lastSubstantialTickAt', '_blkFlow', '_blkFlowMax', '_actBlockTs', '_walletFirstSeenTs', '_relPriceTrend', '_relPriceTrendLastPruned', '_max5sRisePct', '_max10sDropPct', '_curBlock', '_curBlockClose', '_curBlockHigh', '_prevBlockClose', '_maxBlockDropPct', '_maxBlockRisePct', '_blockRiseRing', '_blockCloseRing', 'totalRouterBuyBnb', 'gmgnRouterBuyBnb', '_walletEvents', '_firstBigBuyer', '_positions', '_lastPositionKey'], expectId: 'state' },
        { op: 'getFactorKeys', expectId: 'keys' },
        { op: 'getStats', expectId: 'stats' },
    ];
    return mkDef('fa-t4b-default-001', {
        description: '仅 registerToken 后 buildFactorMap(now=T0+60000) 无 tick：82 键空态默认值（41 null + 41 zero）+ 空态 state + getFactorKeys 143 键',
        ops,
        notes: '空态默认值分组按 spec §8.2：null 41（actAvgTradeBnb/actNewTradersRatio/actTradersPerBnb/splitBuySharePct90/buyTickBnb/quietExit 六键/quietSurgeSec/burstWaveSec/idleSec 两键/gap 四键/secSinceLastLongTickGap/tinyBuySharePct60s/crowdWallets30s/tradesNetBuyRatio 两键/blkNetBuyRatioPct/gmgnRouterBuySharePct/maxBlock 四键/chg 六键/priceMa60SlopePct/reboundFromLow5sPct/rise 两键/priceBackToAlmostLaunch）；其余 41 键为 0。state 空态 _quietExitSnap/_quietExitPriceBnb=null 等',
    });
}

/* 2. fa-t4b-window-001：10s 活动窗边界 + 直推/同序 defer/乱序 defer/双 emit */
function buildWindow001() {
    const now = T0 + 60000;
    const baseTicks = [
        // ts, bn, li, type, sender, bnb, price
        [T0 + 5000, 100, 1, 'buy', '0xa', 0.5, 1.0e-9],
        [T0 + 20000, 101, 1, 'buy', '0xs', 0.1, 1.1e-9],
        [T0 + 30000, 102, 1, 'buy', '0xs', 0.1, 1.2e-9],
        [T0 + 40000, 103, 1, 'buy', '0xs', 0.1, 1.3e-9],
        [T0 + 49999, 104, 1, 'buy', '0xc', 0.3, 1.4e-9],
        [T0 + 50000, 105, 1, 'buy', '0xb', 0.2, 1.5e-9],
        [T0 + 50001, 106, 1, 'sell', '0xa', 0.1, 1.45e-9],
        [T0 + 58000, 107, 1, 'buy', '0xd', 0.15, 1.5e-9],
        [T0 + 59500, 108, 1, 'sell', null, 0.25, 1.4e-9], // wallet null
        [T0 + 61000, 109, 1, 'buy', '0xe', 0.4, 1.6e-9], // future > now：窗闭下界无上界
    ];
    const mk = (token, arr, idx) => {
        const [ts, bn, li, type, sender, bnb, price] = arr;
        return tick(token, walletNull({
            timestamp: ts, block_number: bn, log_index: li, trade_type: type,
            sender_address: sender, trader_address: sender ? sender + 't' : null,
            bnb_amount: bnb, price_bnb: price, tx_hash: '0xtx' + idx,
        }));
    };

    const ops = [];
    const tokens = { direct: '0xwin_direct', same: '0xwin_same', shuf: '0xwin_shuf' };
    for (const [arm, token] of Object.entries(tokens)) {
        ops.push({ op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'W' } });
    }
    // 直推 arm（emit 全开）
    for (let i = 0; i < baseTicks.length; i++) {
        const op = { op: 'processTick', instance: 'default', tick: mk(tokens.direct, baseTicks[i], i) };
        if (i === 5 || i === 8) op.expectId = 'direct_pt_' + i;
        ops.push(op);
    }
    ops.push({ op: 'buildFactorMap', token: tokens.direct, now, expectId: 'snapDirect' });
    ops.push({ op: 'getTokenState', token: tokens.direct, fields: ['lastTickAt', '_activityEvents', '_walletFirstSeenTs', '_blockGapRing', '_lastTickGapBlocks', '_quietSpanMs', '_burstStallMs', 'totalRouterBuyBnb', '_quietExitSnap'], expectId: 'stDirect' });

    // 同序 defer + apply（emit 全开：双 emit events），独立实例
    ops.push({ op: 'newFa', instance: 'same', clockNowMs: now });
    ops.push({ op: 'registerToken', instance: 'same', token: tokens.same, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'W' } });
    const sameTicks = baseTicks.map((r, i) => mk(tokens.same, r, i));
    for (let i = 0; i < sameTicks.length; i++) {
        ops.push({ op: 'processTick', instance: 'same', tick: sameTicks[i], opts: { deferWallet: true, emitFactors: true } });
    }
    for (let i = 0; i < sameTicks.length; i++) {
        ops.push({ op: 'applyWalletTick', instance: 'same', tick: sameTicks[i], opts: { emitFactors: true } });
    }
    ops.push({ op: 'buildFactorMap', instance: 'same', token: tokens.same, now, expectId: 'snapSame' });
    ops.push({ op: 'getTokenState', instance: 'same', token: tokens.same, fields: ['lastTickAt', '_activityEvents', '_walletFirstSeenTs', '_blockGapRing', '_lastTickGapBlocks', '_quietSpanMs', '_burstStallMs', 'totalRouterBuyBnb', '_quietExitSnap'], expectId: 'stSame' });

    // 乱序 defer apply（emit off 控制体量，最终 build 检查）
    ops.push({ op: 'newFa', instance: 'shuf', clockNowMs: now });
    ops.push({ op: 'registerToken', instance: 'shuf', token: tokens.shuf, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'W' } });
    const shufTicks = baseTicks.map((r, i) => mk(tokens.shuf, r, i));
    for (let i = 0; i < shufTicks.length; i++) {
        ops.push({ op: 'processTick', instance: 'shuf', tick: shufTicks[i], opts: { deferWallet: true, emitFactors: false } });
    }
    const shufOrder = [2, 0, 7, 5, 1, 9, 3, 8, 4, 6];
    for (const i of shufOrder) {
        ops.push({ op: 'applyWalletTick', instance: 'shuf', tick: shufTicks[i], opts: { emitFactors: false } });
    }
    ops.push({ op: 'buildFactorMap', instance: 'shuf', token: tokens.shuf, now, expectId: 'snapShuf' });
    ops.push({ op: 'getTokenState', instance: 'shuf', token: tokens.shuf, fields: ['lastTickAt', '_activityEvents', '_walletFirstSeenTs', '_blockGapRing', '_lastTickGapBlocks', '_quietSpanMs', '_burstStallMs', 'totalRouterBuyBnb', '_quietExitSnap'], expectId: 'stShuf' });

    return mkDef('fa-t4b-window-001', {
        description: '10s 活动窗边界（now-W 计入 / -1 排除 / 窗闭下界无上界）+ wallet null + 直推 vs 同序 defer 双 emit vs 乱序 defer apply',
        ops,
        pathDependent: true,
        pathDependence: {
            classes: PATH_CLASSES,
            note: 'r3 §2.5 单类表；本 fixture 同事件集/完整坐标/无 quiet 触发：a/b 类跨臂应一致（b 容差 1e-9），c 类逐臂录 JS 期望且不要求互等',
        },
        notes: '直推 10 tick 全 emit；同序 defer 双 emit（价格段+钱包段各 10 条 events）；乱序 apply 臂 emit off 仅终态 build。events 逐条按 JS 实录（deferred apply emit 用该 tick 自身旧 timestamp 作 now）',
    });
}

/* 3. fa-t4b-window-multi-001：15/30/60/90/300s 窗边界 + 参数覆盖 + 老事件裁剪 */
function buildWindowMulti001() {
    const now = T0 + 400000;
    const token = '0xmulti';
    const rows = [
        // ts, bn, li, type, sender, bnb, price
        [T0 + 99999, 90, 1, 'buy', '0xold', 9.0, 1.0e-9],       // now-300001 窗外
        [T0 + 100000, 91, 1, 'buy', '0xa', 0.5, 1.0e-9],       // 恰 now-300000
        [T0 + 310000, 92, 1, 'buy', '0xb', 0.7, 1.1e-9],       // 恰 now-90000
        [T0 + 315000, 93, 1, 'buy', '0xs', 0.1, 1.15e-9],
        [T0 + 340000, 94, 1, 'buy', '0xc', 0.8, 1.2e-9],       // 恰 now-60000
        [T0 + 350000, 95, 1, 'buy', '0xs', 0.1, 1.25e-9],
        [T0 + 370000, 96, 1, 'sell', '0xa', 0.2, 1.2e-9],      // 恰 now-30000
        [T0 + 384999, 97, 1, 'sell', '0xb', 0.25, 1.18e-9],    // now-15001 排除
        [T0 + 385000, 98, 1, 'buy', '0xd', 0.4, 1.2e-9],       // 恰 now-15000 计入
        [T0 + 395000, 99, 1, 'buy', '0xs', 0.1, 1.22e-9],
        [T0 + 399999, 100, 1, 'buy', '0xe', 0.3, 1.23e-9],
        [T0 + 400000, 101, 1, 'buy', '0xf', 0.1, 1.24e-9],
        [T0 + 400001, 102, 1, 'buy', '0xg', 0.05, 1.25e-9],    // future 无上界
    ];
    const mk = (tkToken, row, i) => tick(tkToken, walletNull({
        timestamp: row[0], block_number: row[1], log_index: row[2], trade_type: row[3],
        sender_address: row[4], trader_address: row[4] + 't',
        bnb_amount: row[5], price_bnb: row[6], tx_hash: '0xmt' + i,
    }));

    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'M' } },
    ];
    for (let i = 0; i < rows.length; i++) {
        ops.push({ op: 'processTick', tick: mk(token, rows[i], i), opts: { emitFactors: false } });
    }
    ops.push({ op: 'buildFactorMap', token, now, expectId: 'snapDefault' });
    ops.push({ op: 'getTokenState', token, fields: ['_activityEvents', '_walletFirstSeenTs'], expectId: 'stDefault' });

    // 参数覆盖实例：activityWinMs=20000 / activityWinLongMs=120000
    ops.push({ op: 'newFa', instance: 'custom', config: cfg({ fourmemeWs: { factorParams: { activityWinMs: 20000, activityWinLongMs: 120000 } } }), clockNowMs: now });
    ops.push({ op: 'registerToken', instance: 'custom', token: '0xmultiC', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'MC' } });
    for (let i = 0; i < rows.length; i++) {
        ops.push({ op: 'processTick', instance: 'custom', tick: mk('0xmultiC', rows[i], i), opts: { emitFactors: false } });
    }
    ops.push({ op: 'buildFactorMap', instance: 'custom', token: '0xmultiC', now, expectId: 'snapCustom' });

    // 裁剪实例 A：patch 70 条事件（floor=max(2,4,32)=32 → 阈值 >64）+ 恰 cutoff 保留
    const cutoff = now - 60000; // activityWinMs=10000 → max(20000,60000)=60000
    const evsA = [];
    for (let i = 0; i < 5; i++) evsA.push({ ts: cutoff - 5000 + i * 500, w: '0xo' + i, buy: true, bnb: 0.01, bn: 1 + i, li: i });
    evsA.push({ ts: cutoff, w: '0xedge', buy: true, bnb: 0.02, bn: 20, li: 1 }); // 恰 cutoff 严格 < 不裁
    for (let i = 0; i < 64; i++) evsA.push({ ts: cutoff + 1 + i, w: '0xr' + (i % 5), buy: i % 2 === 0, bnb: 0.03, bn: 30 + i, li: i });
    ops.push({ op: 'newFa', instance: 'pruneA', config: cfg({ fourmemeWs: { factorParams: { activityWinMs: 10000, activityWinLongMs: 60000, netBuyWinTrades: 2, netBuyWinLongTrades: 4 } } }), clockNowMs: now });
    ops.push({ op: 'registerToken', instance: 'pruneA', token: '0xpruneA', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' } });
    ops.push({ op: 'patchTokenState', instance: 'pruneA', token: '0xpruneA', fields: { _activityEvents: evsA } });
    ops.push({ op: 'pruneActivityEvents', instance: 'pruneA', token: '0xpruneA', now, expectId: 'prA' });
    ops.push({ op: 'getTokenState', instance: 'pruneA', token: '0xpruneA', fields: ['_activityEvents'], expectId: 'stPruneA' });
    ops.push({ op: 'buildFactorMap', instance: 'pruneA', token: '0xpruneA', now, expectId: 'snapPruneA' });

    // 裁剪实例 B：旧行插尾（到达序裁剪差异：遇首个 recent 即停，尾旧行滞留）
    const evsB = [];
    for (let i = 0; i < 64; i++) evsB.push({ ts: cutoff + 10000 + i * 10, w: '0xr' + (i % 3), buy: true, bnb: 0.02, bn: 50 + i, li: i });
    for (let i = 0; i < 6; i++) evsB.push({ ts: cutoff - 100000 - i * 1000, w: '0xlate' + i, buy: true, bnb: 0.05, bn: 2 + i, li: i });
    ops.push({ op: 'newFa', instance: 'pruneB', config: cfg({ fourmemeWs: { factorParams: { activityWinMs: 10000, activityWinLongMs: 60000, netBuyWinTrades: 2, netBuyWinLongTrades: 4 } } }), clockNowMs: now });
    ops.push({ op: 'registerToken', instance: 'pruneB', token: '0xpruneB', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' } });
    ops.push({ op: 'patchTokenState', instance: 'pruneB', token: '0xpruneB', fields: { _activityEvents: evsB } });
    ops.push({ op: 'pruneActivityEvents', instance: 'pruneB', token: '0xpruneB', now, expectId: 'prB' });
    ops.push({ op: 'getTokenState', instance: 'pruneB', token: '0xpruneB', fields: ['_activityEvents'], expectId: 'stPruneB' });
    ops.push({ op: 'buildFactorMap', instance: 'pruneB', token: '0xpruneB', now, expectId: 'snapPruneB' });

    return mkDef('fa-t4b-window-multi-001', {
        description: '15/30/60/90/300s 窗边界（now-W 计入 / now-W-1 排除）+ activityWinMs/LongMs 覆盖 + _pruneActivityEvents（>floor+32 / 恰 cutoff 保留 / floor 保尾 / 到达序旧行插尾滞留）',
        ops,
        notes: '多窗键按 §4.1 #10-#18/#27-#31；prune floor=max(netBuyWinTrades=2, netBuyWinLongTrades=4, 32)=32，阈值 >64',
    });
}

/* 4. fa-t4b-anchor-001：同秒 (ts,bn,li) 定序/全排列/无坐标/边界 bnb */
function buildAnchor001() {
    const ops = [];
    const now = T0 + 30000;
    const reg = (inst, token) => ops.push({
        op: 'registerToken', instance: inst, token,
        info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'A' },
    });
    const pt = (inst, token, o, emit = false) => ops.push({
        op: 'processTick', instance: inst, tick: tick(token, walletNull({
            timestamp: T0 + 1000, price_bnb: 1e-9, bnb_amount: 0.02, tx_hash: '0xa' + ops.length,
            ...o,
        })), opts: { emitFactors: emit },
    });

    // 无行空态
    reg('default', '0xancEmpty');
    ops.push({ op: 'buildFactorMap', token: '0xancEmpty', now: T0 + 1000, expectId: 'snapEmpty' });

    // 同秒多笔：买(131253818,154) → 卖(131253819,144) → anchorTickIsBuy=0
    reg('default', '0xanc1');
    pt('default', '0xanc1', { timestamp: T0 + 1000, block_number: 131253818, log_index: 154, trade_type: 'buy', bnb_amount: 0.05 });
    pt('default', '0xanc1', { timestamp: T0 + 1000, block_number: 131253819, log_index: 144, trade_type: 'sell', bnb_amount: 0.08 });
    ops.push({ op: 'buildFactorMap', token: '0xanc1', now, expectId: 'snapSameSec' });

    // 同块卖 li5 → 买 li9 → 1
    reg('default', '0xanc2');
    pt('default', '0xanc2', { timestamp: T0 + 1000, block_number: 500, log_index: 5, trade_type: 'sell', bnb_amount: 0.02 });
    pt('default', '0xanc2', { timestamp: T0 + 1000, block_number: 500, log_index: 9, trade_type: 'buy', bnb_amount: 0.03 });
    ops.push({ op: 'buildFactorMap', token: '0xanc2', now, expectId: 'snapSameBlock' });

    // 全排列：3 笔同 ts 不同 (bn,li)；直推各排列
    const permTicks = [
        { block_number: 10, log_index: 1, trade_type: 'buy', bnb_amount: 0.01 },
        { block_number: 11, log_index: 2, trade_type: 'sell', bnb_amount: 0.02 },
        { block_number: 11, log_index: 3, trade_type: 'buy', bnb_amount: 0.04 },
    ];
    const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    for (let pi = 0; pi < perms.length; pi++) {
        const token = '0xancP' + pi;
        reg('default', token);
        for (const idx of perms[pi]) {
            pt('default', token, { timestamp: T0 + 1000, ...permTicks[idx] });
        }
        ops.push({ op: 'buildFactorMap', token, now, expectId: 'snapPerm' + pi });
    }
    // defer 乱序回推：链序 process 后逆序 apply（独立实例）
    ops.push({ op: 'newFa', instance: 'ancDef', clockNowMs: now });
    reg('ancDef', '0xancPdef');
    for (const t of permTicks) {
        ops.push({ op: 'processTick', instance: 'ancDef', tick: tick('0xancPdef', walletNull({ timestamp: T0 + 1000, price_bnb: 1e-9, bnb_amount: 0.02, tx_hash: '0xd' + ops.length, ...t })), opts: { deferWallet: true, emitFactors: false } });
    }
    for (const t of [...permTicks].reverse()) {
        ops.push({ op: 'applyWalletTick', instance: 'ancDef', tick: tick('0xancPdef', walletNull({ timestamp: T0 + 1000, price_bnb: 1e-9, bnb_amount: 0.02, tx_hash: '0xd' + ops.length, ...t })), opts: { emitFactors: false } });
    }
    ops.push({ op: 'buildFactorMap', instance: 'ancDef', token: '0xancPdef', now, expectId: 'snapDefRev' });
    ops.push({ op: 'useInstance', instance: 'default' });

    // 无坐标裸 tick：同秒买→卖 → 后入环胜（0）；卖→买 → 1
    reg('default', '0xancNo1');
    pt('default', '0xancNo1', { timestamp: T0 + 1000, block_number: null, log_index: null, trade_type: 'buy', bnb_amount: 0.09 });
    pt('default', '0xancNo1', { timestamp: T0 + 1000, block_number: null, log_index: null, trade_type: 'sell', bnb_amount: 0.01 });
    ops.push({ op: 'buildFactorMap', token: '0xancNo1', now, expectId: 'snapNoCoord1' });

    reg('default', '0xancNo2');
    pt('default', '0xancNo2', { timestamp: T0 + 1000, block_number: null, log_index: null, trade_type: 'sell', bnb_amount: 0.05 });
    pt('default', '0xancNo2', { timestamp: T0 + 1000, block_number: null, log_index: null, trade_type: 'buy', bnb_amount: 0.06 });
    ops.push({ op: 'buildFactorMap', token: '0xancNo2', now, expectId: 'snapNoCoord2' });

    // 无坐标不抢带坐标（两种到达序）
    reg('default', '0xancMixA');
    pt('default', '0xancMixA', { timestamp: T0 + 1000, block_number: 7, log_index: 1, trade_type: 'buy', bnb_amount: 0.10 });
    pt('default', '0xancMixA', { timestamp: T0 + 1000, block_number: null, log_index: null, trade_type: 'sell', bnb_amount: 0.02 });
    ops.push({ op: 'buildFactorMap', token: '0xancMixA', now, expectId: 'snapMixA' });
    reg('default', '0xancMixB');
    pt('default', '0xancMixB', { timestamp: T0 + 1000, block_number: null, log_index: null, trade_type: 'sell', bnb_amount: 0.02 });
    pt('default', '0xancMixB', { timestamp: T0 + 1000, block_number: 7, log_index: 1, trade_type: 'buy', bnb_amount: 0.10 });
    ops.push({ op: 'buildFactorMap', token: '0xancMixB', now, expectId: 'snapMixB' });

    // buyTickBnb 边界：0.09995 / 0.1 / bnb=0 / 非买；15s max buy
    reg('default', '0xancB1');
    pt('default', '0xancB1', { timestamp: T0 + 1000, block_number: 20, log_index: 1, trade_type: 'buy', bnb_amount: 0.09995 });
    ops.push({ op: 'buildFactorMap', token: '0xancB1', now, expectId: 'snapB1' });
    reg('default', '0xancB2');
    pt('default', '0xancB2', { timestamp: T0 + 1000, block_number: 20, log_index: 1, trade_type: 'buy', bnb_amount: 0.1 });
    ops.push({ op: 'buildFactorMap', token: '0xancB2', now, expectId: 'snapB2' });
    reg('default', '0xancB3');
    pt('default', '0xancB3', { timestamp: T0 + 1000, block_number: 20, log_index: 1, trade_type: 'buy', bnb_amount: 0 });
    ops.push({ op: 'buildFactorMap', token: '0xancB3', now, expectId: 'snapB3' });
    reg('default', '0xancB4');
    pt('default', '0xancB4', { timestamp: T0 + 1000, block_number: 20, log_index: 1, trade_type: 'sell', bnb_amount: 0.1 });
    ops.push({ op: 'buildFactorMap', token: '0xancB4', now, expectId: 'snapB4' });
    reg('default', '0xancB5');
    pt('default', '0xancB5', { timestamp: T0 + 1000, block_number: 20, log_index: 1, trade_type: 'buy', bnb_amount: 0.05 });
    pt('default', '0xancB5', { timestamp: T0 + 2000, block_number: 21, log_index: 1, trade_type: 'buy', bnb_amount: 0.08 });
    pt('default', '0xancB5', { timestamp: T0 + 3000, block_number: 22, log_index: 1, trade_type: 'sell', bnb_amount: 0.1 });
    ops.push({ op: 'buildFactorMap', token: '0xancB5', now: T0 + 16000, expectId: 'snapB5' });

    return mkDef('fa-t4b-anchor-001', {
        description: '锚 tick 定序：同秒 (ts,bn,li) 全排列/同块 li/无坐标裸 tick 后入环胜/无坐标不抢带坐标/空态；buyTickBnb 0.09995·0.1·0·非买；15s max buy',
        ops,
        pathDependent: true,
        pathDependence: {
            classes: PATH_CLASSES,
            note: 'anchorTickIsBuy/buyTickBnb 归 (c)3（无坐标时到达序相关）；完整坐标时与到达序无关；本 fixture 无坐标用例直推/defer 分别录期望',
        },
        notes: '无坐标用例按 §2.5(c)3 属路径相关，逐臂录 JS 期望；defer 反序回推臂与直推完整坐标终态一致',
    });
}

/* 5. fa-t4b-tiny-001：案源 15 笔转写 + 边界 + crowdWallets30s */
function buildTiny001() {
    const now = T0 + 700000;
    const CASE_TICKS = [
        [71.2, 0.0330], [63.2, 0.0194], [58.2, 0.0327], [54.2, 0.0396], [50.2, 0.0209], [50.2, 0.0750], [45.2, 0.0248],
        [32.2, 0.0149], [26.2, 0.0127], [21.2, 0.0162], [15.2, 0.0052], [11.2, 0.0223], [5.2, 0.0208], [0.2, 0.1426], [0.2, 0.0137],
    ];
    const ops = [];
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T' } });
    const pt = (inst, token, o) => ops.push({ op: 'processTick', instance: inst, tick: tick(token, walletNull({ price_bnb: 1e-9, tx_hash: '0xt' + ops.length, ...o })), opts: { emitFactors: false } });

    // 案源 15 笔：now=700s（T0+700000）只取前 60s → 13/84.62 需要 now 使前 7 笔（63.2s/71.2s）窗外
    reg('default', '0xtinyCase');
    let li = 0;
    for (const [ago, b] of CASE_TICKS) {
        pt('default', '0xtinyCase', { timestamp: T0 + 700000 - ago * 1000, bnb_amount: b, block_number: 100 + Math.floor(li / 2), log_index: li++ });
    }
    ops.push({ op: 'buildFactorMap', token: '0xtinyCase', now: T0 + 700000, expectId: 'snapCase' });

    // 窗下界闭 + 无上界（A3：恰 60000 计入 / 60001 不计 / 59999 计入 / future 计入 → 3 笔 100%）
    reg('default', '0xtinyWin');
    li = 0;
    for (const [ts, b] of [[T0 + 640000, 0.03], [T0 + 639999, 0.03], [T0 + 659999, 0.03], [T0 + 700700, 0.03]]) {
        pt('default', '0xtinyWin', { timestamp: ts, bnb_amount: b, block_number: 300 + li, log_index: li++ });
    }
    ops.push({ op: 'buildFactorMap', token: '0xtinyWin', now: T0 + 700000, expectId: 'snapWin' });

    // 尘线/小额线边界（A4）
    reg('default', '0xtinyEdge');
    const LINES = { dust: 0.0029, tiny: 0.049 };
    const edge = [
        [1000, LINES.dust, 'buy', null], [2000, LINES.dust - 0.00001, 'buy', null], [3000, 0.00099, 'buy', null],
        [4000, 0, 'buy', null], [5000, NaN, 'buy', null], [6000, LINES.tiny, 'buy', null],
        [7000, LINES.tiny - 0.00001, 'buy', null], [8000, 0.03, 'sell', null],
    ];
    li = 0;
    for (const [ago, b, type] of edge) {
        pt('default', '0xtinyEdge', { timestamp: T0 + 700000 - ago, bnb_amount: b, trade_type: type, block_number: 200 + li, log_index: li++ });
    }
    ops.push({ op: 'buildFactorMap', token: '0xtinyEdge', now: T0 + 700000, expectId: 'snapEdge' });

    // 原始笔数 vs crowdWallets30s：同块同额 5 钱包+跨块；以及上界 now/bn=null
    reg('default', '0xtinyCrowd');
    for (let i = 0; i < 5; i++) {
        pt('default', '0xtinyCrowd', { timestamp: T0 + 695000, bnb_amount: 0.03, block_number: 777, log_index: i, sender_address: '0xw' + i, trader_address: '0xw' + i });
    }
    pt('default', '0xtinyCrowd', { timestamp: T0 + 696000, bnb_amount: 0.03, block_number: 778, log_index: 0, sender_address: '0xw0', trader_address: '0xw0' });
    // bn=null 跳过 crowd 但计入 buyCount? bn null buy
    pt('default', '0xtinyCrowd', { timestamp: T0 + 698000, bnb_amount: 0.03, block_number: null, log_index: 1, sender_address: '0xw2', trader_address: '0xw2' });
    // 窗外（now-30001）
    pt('default', '0xtinyCrowd', { timestamp: T0 + 700000 - 30001, bnb_amount: 0.03, block_number: 800, log_index: 0, sender_address: '0xw3', trader_address: '0xw3' });
    // 未来 ts > now（crowd 排除，buyCount 无上界计入）
    pt('default', '0xtinyCrowd', { timestamp: T0 + 700001, bnb_amount: 0.03, block_number: 801, log_index: 0, sender_address: '0xw4', trader_address: '0xw4' });
    ops.push({ op: 'buildFactorMap', token: '0xtinyCrowd', now: T0 + 700000, expectId: 'snapCrowd' });
    ops.push({ op: 'getTokenState', token: '0xtinyCrowd', fields: ['_activityEvents'], expectId: 'stCrowd' });

    // 空窗：0/null
    reg('default', '0xtinyEmpty');
    ops.push({ op: 'buildFactorMap', token: '0xtinyEmpty', now: T0 + 1000, expectId: 'snapEmpty' });

    return mkDef('fa-t4b-tiny-001', {
        description: 'tiny/crowd：案源 15 笔转写（13/84.62）、60.2s/60.001s 边界、尘线 0.0029/小额 0.049/NaN/0/未来 ts 无上界、同块同额 5 钱包+跨块 crowd 分组、bn=null/上界 now',
        ops,
        notes: '案源帧：now=T0+700000，前 60s 13 笔其中 11 笔 <0.049 → 84.62；尘 tick <minPriceUpdateBnb 0.002 不进可靠价但进 _activityEvents',
    });
}

/* 6. fa-t4b-netbuy-router-001：尾窗净买（直推 vs 乱序 defer）+ router 9 址 + blkNetBuyRatioPct */
const ROUTER_GMGN = '0x1de460f363af910f51726def188f9004276bf4bc';
const ROUTER_OTHER1 = '0x9689992f5b5c09447f15906d8d11214944488341';
const ROUTER_OTHER2 = '0x3508dca95a64c9378cb07ef6f40553a50905372a';

function buildNetbuyRouter001() {
    const now = T0 + 100000;
    const ops = [];
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'N' } });
    const mktick = (token, o) => tick(token, walletNull({
        timestamp: T0 + 1000, price_bnb: 1e-9, bnb_amount: 0.1, block_number: 100, tx_hash: '0xn' + ops.length, ...o,
    }));
    const pt = (inst, token, o, emit = false) => ops.push({ op: 'processTick', instance: inst, tick: mktick(token, o), opts: { emitFactors: emit } });

    // 空环 null/0/null
    reg('default', '0xnbEmpty');
    ops.push({ op: 'buildFactorMap', token: '0xnbEmpty', now, expectId: 'snapEmpty' });

    // 全卖 → -100 / 0
    reg('default', '0xnbSell');
    pt('default', '0xnbSell', { timestamp: T0 + 1000, trade_type: 'sell', bnb_amount: 0.5, log_index: 1 });
    pt('default', '0xnbSell', { timestamp: T0 + 2000, trade_type: 'sell', bnb_amount: 0.3, log_index: 2 });
    ops.push({ op: 'buildFactorMap', token: '0xnbSell', now, expectId: 'snapSell' });

    // 尾 2 / 尾 100 参数：3 笔买1.0/买0.5/卖2.0
    const tailTicks = [
        { timestamp: T0 + 1000, trade_type: 'buy', bnb_amount: 1.0, log_index: 1 },
        { timestamp: T0 + 2000, trade_type: 'buy', bnb_amount: 0.5, log_index: 2 },
        { timestamp: T0 + 3000, trade_type: 'sell', bnb_amount: 2.0, log_index: 3 },
    ];
    ops.push({ op: 'newFa', instance: 'nb2', config: cfg({ fourmemeWs: { factorParams: { netBuyWinTrades: 2 } } }), clockNowMs: now });
    reg('nb2', '0xnb2');
    for (const t of tailTicks) ops.push({ op: 'processTick', instance: 'nb2', tick: mktick('0xnb2', t), opts: { emitFactors: false } });
    ops.push({ op: 'buildFactorMap', instance: 'nb2', token: '0xnb2', now, expectId: 'snapTail2' });
    ops.push({ op: 'getTokenState', instance: 'nb2', token: '0xnb2', fields: ['_activityEvents'], expectId: 'stTail2' });

    // 乱序 defer apply（sell 先入环）：短窗 100 / 1.5，长窗 -33.33
    ops.push({ op: 'newFa', instance: 'nb2shuf', config: cfg({ fourmemeWs: { factorParams: { netBuyWinTrades: 2 } } }), clockNowMs: now });
    reg('nb2shuf', '0xnb2s');
    const tailTok = '0xnb2s';
    const shufSrc = tailTicks.map((t, i) => mktick(tailTok, { ...t, tx_hash: '0xnbs' + i }));
    for (const t of shufSrc) ops.push({ op: 'processTick', instance: 'nb2shuf', tick: t, opts: { deferWallet: true, emitFactors: false } });
    for (const i of [2, 0, 1]) ops.push({ op: 'applyWalletTick', instance: 'nb2shuf', tick: shufSrc[i], opts: { emitFactors: false } });
    ops.push({ op: 'buildFactorMap', instance: 'nb2shuf', token: tailTok, now, expectId: 'snapTail2Shuf' });
    ops.push({ op: 'getTokenState', instance: 'nb2shuf', token: tailTok, fields: ['_activityEvents'], expectId: 'stTail2Shuf' });
    ops.push({ op: 'useInstance', instance: 'default' });

    // 25 笔：前 5 笔出短窗（20）
    reg('default', '0xnb25');
    for (let i = 0; i < 5; i++) pt('default', '0xnb25', { timestamp: T0 + 1000 + i * 10, trade_type: 'sell', bnb_amount: 0.2, log_index: i + 1 });
    for (let i = 0; i < 20; i++) pt('default', '0xnb25', { timestamp: T0 + 2000 + i * 10, trade_type: 'buy', bnb_amount: 0.05, log_index: 10 + i });
    ops.push({ op: 'buildFactorMap', token: '0xnb25', now, expectId: 'snap25' });

    // 150 笔：长窗默认 100
    reg('default', '0xnb150');
    for (let i = 0; i < 50; i++) pt('default', '0xnb150', { timestamp: T0 + 1000 + i, trade_type: 'sell', bnb_amount: 1.0, log_index: i + 1 });
    for (let i = 0; i < 100; i++) pt('default', '0xnb150', { timestamp: T0 + 2000 + i, trade_type: i % 4 === 0 ? 'sell' : 'buy', bnb_amount: 0.05, log_index: 100 + i });
    ops.push({ op: 'buildFactorMap', token: '0xnb150', now, expectId: 'snap150' });

    // router 9 址：GMGN / 其它路由 / 非路由 / 卖 / 大小写
    reg('default', '0xrt1');
    pt('default', '0xrt1', { timestamp: T0 + 1000, price_bnb: 1e-9, bnb_amount: 0.6, trader_address: '0xdev', sender_address: '0xdev', trade_type: 'buy', log_index: 1 });
    pt('default', '0xrt1', { timestamp: T0 + 2000, bnb_amount: 0.6, trader_address: ROUTER_GMGN.toUpperCase(), sender_address: '0xs1', trade_type: 'buy', log_index: 2 });
    pt('default', '0xrt1', { timestamp: T0 + 3000, bnb_amount: 0.5, trader_address: ROUTER_OTHER1, sender_address: '0xs2', trade_type: 'buy', log_index: 3 });
    pt('default', '0xrt1', { timestamp: T0 + 4000, bnb_amount: 0.6, trader_address: '0xnormal', sender_address: '0xnormal', trade_type: 'buy', log_index: 4 });
    pt('default', '0xrt1', { timestamp: T0 + 5000, bnb_amount: 1.0, trader_address: ROUTER_GMGN, sender_address: '0xs3', trade_type: 'sell', log_index: 5 });
    ops.push({ op: 'buildFactorMap', token: '0xrt1', now, expectId: 'snapRouter' });

    reg('default', '0xrtGmgn');
    pt('default', '0xrtGmgn', { timestamp: T0 + 1000, bnb_amount: 0.3, trader_address: ROUTER_GMGN, sender_address: '0xa1', trade_type: 'buy', log_index: 1 });
    pt('default', '0xrtGmgn', { timestamp: T0 + 2000, bnb_amount: 0.2, trader_address: ROUTER_GMGN, sender_address: '0xa2', trade_type: 'buy', log_index: 2 });
    ops.push({ op: 'buildFactorMap', token: '0xrtGmgn', now, expectId: 'snapGmgn' });

    reg('default', '0xrtOther');
    pt('default', '0xrtOther', { timestamp: T0 + 1000, bnb_amount: 0.3, trader_address: ROUTER_OTHER2, sender_address: '0xa1', trade_type: 'buy', log_index: 1 });
    ops.push({ op: 'buildFactorMap', token: '0xrtOther', now, expectId: 'snapOtherRouter' });

    reg('default', '0xrtNone');
    pt('default', '0xrtNone', { timestamp: T0 + 1000, bnb_amount: 0.3, trader_address: '0xnormal', sender_address: '0xnormal', trade_type: 'buy', log_index: 1 });
    ops.push({ op: 'buildFactorMap', token: '0xrtNone', now, expectId: 'snapNoRouter' });

    // blkNetBuyRatioPct N=20 / N=5 / 空块 / 无块号 / 旧块
    const blkRows = [
        [100, 100, 'buy', 9.0, 0],
        [105, 105, 'buy', 0.6, 0],
        [110, 110, 'sell', 0.8, 0],
        [116, 116, 'buy', 0.4, 0],
        [117, 117, 'sell', 0.6, 0],
        [120, 120, 'sell', 0.4, 0],
    ];
    const feedBlk = (inst, token, rows, walletNul = true) => {
        for (let i = 0; i < rows.length; i++) {
            pt(inst, token, walletNull({
                timestamp: T0 + 1000 + i * 1000, block_number: rows[i][0], trade_type: rows[i][2],
                bnb_amount: rows[i][3], price_bnb: 1e-9, log_index: i + 1,
            }));
        }
    };
    reg('default', '0xblk20');
    feedBlk('default', '0xblk20', blkRows);
    ops.push({ op: 'buildFactorMap', token: '0xblk20', now, expectId: 'snapBlk20' });
    ops.push({ op: 'getTokenState', token: '0xblk20', fields: ['_blkFlow', '_blkFlowMax'], expectId: 'stBlk20' });

    ops.push({ op: 'newFa', instance: 'blk5', config: cfg({ fourmemeWs: { factorParams: { netBuyWinBlocks: 5 } } }), clockNowMs: now });
    reg('blk5', '0xblk5');
    feedBlk('blk5', '0xblk5', blkRows);
    ops.push({ op: 'buildFactorMap', instance: 'blk5', token: '0xblk5', now, expectId: 'snapBlk5' });
    ops.push({ op: 'useInstance', instance: 'default' });

    // 无块号 → null
    reg('default', '0xblkNull');
    pt('default', '0xblkNull', { timestamp: T0 + 1000, block_number: null, trade_type: 'buy', bnb_amount: 0.5, log_index: 1 });
    ops.push({ op: 'buildFactorMap', token: '0xblkNull', now, expectId: 'snapBlkNull' });

    // 仅卖/仅买块
    reg('default', '0xblkOnlySell');
    pt('default', '0xblkOnlySell', { timestamp: T0 + 1000, block_number: 10, trade_type: 'sell', bnb_amount: 0.5, log_index: 1 });
    ops.push({ op: 'buildFactorMap', token: '0xblkOnlySell', now, expectId: 'snapOnlySell' });
    reg('default', '0xblkOnlyBuy');
    pt('default', '0xblkOnlyBuy', { timestamp: T0 + 1000, block_number: 10, trade_type: 'buy', bnb_amount: 0.5, log_index: 1 });
    ops.push({ op: 'buildFactorMap', token: '0xblkOnlyBuy', now, expectId: 'snapOnlyBuy' });

    // 迟到旧块不回拨 max
    reg('default', '0xblkLate');
    pt('default', '0xblkLate', { timestamp: T0 + 1000, block_number: 120, trade_type: 'buy', bnb_amount: 0.6, log_index: 1 });
    pt('default', '0xblkLate', { timestamp: T0 + 2000, block_number: 100, trade_type: 'sell', bnb_amount: 5.0, log_index: 2 });
    ops.push({ op: 'buildFactorMap', token: '0xblkLate', now, expectId: 'snapBlkLate' });
    ops.push({ op: 'getTokenState', token: '0xblkLate', fields: ['_blkFlow', '_blkFlowMax'], expectId: 'stBlkLate' });

    // defer blkNet（乱序 apply）
    ops.push({ op: 'newFa', instance: 'blkDef', clockNowMs: now });
    reg('blkDef', '0xblkDef');
    const blkDefTicks = blkRows.map((r, i) => mktick('0xblkDef', walletNull({
        timestamp: T0 + 1000 + i * 1000, block_number: r[0], trade_type: r[2], bnb_amount: r[3], price_bnb: 1e-9, log_index: i + 1, tx_hash: '0xbd' + i,
    })));
    for (const t of blkDefTicks) ops.push({ op: 'processTick', instance: 'blkDef', tick: t, opts: { deferWallet: true, emitFactors: false } });
    for (const i of [5, 3, 1, 4, 0, 2]) ops.push({ op: 'applyWalletTick', instance: 'blkDef', tick: blkDefTicks[i], opts: { emitFactors: false } });
    ops.push({ op: 'buildFactorMap', instance: 'blkDef', token: '0xblkDef', now, expectId: 'snapBlkDef' });

    return mkDef('fa-t4b-netbuy-router-001', {
        description: '尾 20/100 笔净买边界（25/150 笔）、全卖 -100、空环 null/0/null、参数覆盖、直推 vs 乱序 defer 分别录期望；router 9 址（GMGN/其它/非路由/卖/大小写）；blkNetBuyRatioPct 块窗 N=20/5/空块/无块号/迟到旧块/defer',
        ops,
        pathDependent: true,
        pathDependence: {
            classes: PATH_CLASSES,
            note: 'tradesNetBuy* 归 (c)1 到达序尾窗：直推 -300/0.5 vs 乱序 apply 100/1.5（LongWin 均 -33.33）；blkNetBuyRatioPct 归 (b)',
        },
        notes: 'netBuyWinTrades=2 场景：直推事件 [买1.0@1s,买0.5@2s,卖2.0@3s] 尾2=[买0.5,卖2.0] → ShortWin=-300; 乱序 apply(sell 先入环) 尾2=[买1.0,买0.5] → 100；LongWin 全史 -33.33 两路一致',
    });
}

/* 7. fa-t4b-quiet-burst-001：quiet/burst 状态机阈值/边界/负阈值 quirk */
function buildQuietBurst001() {
    const ops = [];
    const reg = (inst, token, info = {}) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'Q', ...info } });
    const wnullTick = (token, o) => tick(token, walletNull({ price_bnb: 1e-9, bnb_amount: 0.1, block_number: 100, tx_hash: '0xq' + ops.length, ...o }));
    const pt = (inst, token, o) => ops.push({ op: 'processTick', instance: inst, tick: wnullTick(token, o), opts: { emitFactors: false } });
    const bm = (inst, token, now, expectId) => ops.push({ op: 'buildFactorMap', instance: inst, token, now, expectId });
    const stq = (inst, token, expectId) => ops.push({ op: 'getTokenState', instance: inst, token, fields: ST_T4B_QUIET_FIELDS, expectId });

    // 默认参数流：59999 不触发 quiet 但触发 burst（阈值独立）；60000 触发 quiet+burst；小 gap 不覆盖；卖苏醒笔；旧行 guard；二次 quiet
    reg('default', '0xqb1');
    pt('default', '0xqb1', { timestamp: T0 + 1000, bnb_amount: 0.5, block_number: 100, log_index: 1 });
    pt('default', '0xqb1', { timestamp: T0 + 1000 + 59999, bnb_amount: 0.1, block_number: 101, log_index: 2 }); // gap 59999：burst 开（>=30s），quiet 不开
    bm('default', '0xqb1', T0 + 1000 + 59999, 'snap59999');
    stq('default', '0xqb1', 'st59999');

    pt('default', '0xqb1', { timestamp: T0 + 1000 + 119999, bnb_amount: 0.05, block_number: 102, log_index: 3 }); // gap 60000：quiet+burst 均触发
    bm('default', '0xqb1', T0 + 1000 + 119999 + 1000, 'snap60000');
    stq('default', '0xqb1', 'st60000');

    pt('default', '0xqb1', { timestamp: T0 + 1000 + 121000, trade_type: 'sell', bnb_amount: 0.2, block_number: 103, log_index: 4 }); // 小 gap 1001
    bm('default', '0xqb1', T0 + 1000 + 121000, 'snapSmallGap');
    stq('default', '0xqb1', 'stSmallGap');

    pt('default', '0xqb1', { timestamp: T0 + 1000 + 100000, bnb_amount: 5.0, block_number: 99, log_index: 5 }); // 旧行 ts<波起点（乱序到达）
    bm('default', '0xqb1', T0 + 1000 + 121000, 'snapOldRow');
    stq('default', '0xqb1', 'stOldRow');

    pt('default', '0xqb1', { timestamp: T0 + 1000 + 181000, bnb_amount: 0.3, block_number: 104, log_index: 6 }); // 二次 quiet gap 60000
    bm('default', '0xqb1', T0 + 1000 + 181000, 'snapSecond');
    stq('default', '0xqb1', 'stSecond');

    // burst 专属阈值流：29999 不触发、30000 恰触发、短 gap 不覆盖、二次
    ops.push({ op: 'newFa', instance: 'burst', clockNowMs: T0 + 500000 });
    reg('burst', '0xqbB');
    pt('burst', '0xqbB', { timestamp: T0 + 1000, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    pt('burst', '0xqbB', { timestamp: T0 + 1000 + 29999, bnb_amount: 0.1, block_number: 101, log_index: 2 }); // gap 29999 不触发
    bm('burst', '0xqbB', T0 + 1000 + 29999, 'snap29999');
    stq('burst', '0xqbB', 'st29999');
    pt('burst', '0xqbB', { timestamp: T0 + 1000 + 59999, bnb_amount: 0.1, block_number: 102, log_index: 3 }); // gap 30000 恰触发
    bm('burst', '0xqbB', T0 + 1000 + 60499, 'snap30000');
    stq('burst', '0xqbB', 'st30000');
    pt('burst', '0xqbB', { timestamp: T0 + 1000 + 62999, trade_type: 'sell', bnb_amount: 0.3, block_number: 103, log_index: 4 }); // 短 gap 3s
    bm('burst', '0xqbB', T0 + 1000 + 62999, 'snapShort');
    stq('burst', '0xqbB', 'stShort');
    pt('burst', '0xqbB', { timestamp: T0 + 1000 + 100000, bnb_amount: 0.12, block_number: 104, log_index: 5 }); // 37.001s 二次
    bm('burst', '0xqbB', T0 + 1000 + 104000, 'snapSecondBurst');
    stq('burst', '0xqbB', 'stSecondBurst');

    // 负阈值 quirk：quietThresholdMs=-10000，先 T0+100s 再旧 tick T0+95s → 负 gap 触发 quiet，span=-5000，snap 创建
    ops.push({ op: 'newFa', instance: 'neg', config: cfg({ fourmemeWs: { factorParams: { quietThresholdMs: -10000 } } }), clockNowMs: T0 + 100000 });
    reg('neg', '0xqbNeg');
    ops.push({ op: 'patchTokenState', instance: 'neg', token: '0xqbNeg', fields: {
        _walletEvents: [
            { ts: T0 + 94000, w: '0xa', buy: true, bnb: 0.2 },
            { ts: T0 + 99000, w: '0xb', buy: true, bnb: 0.05 },
        ],
    } });
    pt('neg', '0xqbNeg', walletNull({ timestamp: T0 + 100000, price_bnb: 4.9e-9, bnb_amount: 0.1, block_number: null, log_index: null }));
    pt('neg', '0xqbNeg', walletNull({ timestamp: T0 + 95000, price_bnb: 5.0e-9, bnb_amount: 0.2, block_number: null, log_index: null })); // 负 gap（无链证据→priceReliable 可信）
    bm('neg', '0xqbNeg', T0 + 100000, 'snapNeg');
    stq('neg', '0xqbNeg', 'stNeg');

    // 零阈值：gap=0 满足 >=0 → 触发 quiet，span=0，snap 创建
    ops.push({ op: 'newFa', instance: 'zero', config: cfg({ fourmemeWs: { factorParams: { quietThresholdMs: 0 } } }), clockNowMs: T0 + 100000 });
    reg('zero', '0xqbZero');
    pt('zero', '0xqbZero', walletNull({ timestamp: T0 + 100000, price_bnb: 5.0e-9, bnb_amount: 0.1, block_number: 100, log_index: 1 }));
    pt('zero', '0xqbZero', walletNull({ timestamp: T0 + 100000, price_bnb: 5.0e-9, bnb_amount: 0.11, block_number: 101, log_index: 2 }));
    bm('zero', '0xqbZero', T0 + 100000, 'snapZero');
    stq('zero', '0xqbZero', 'stZero');

    // quietThresholdMs 覆盖不影响 burst（quiet 阈 1000：2s 触发 quiet，不触发 burst）
    ops.push({ op: 'newFa', instance: 'indep', config: cfg({ fourmemeWs: { factorParams: { quietThresholdMs: 1000 } } }), clockNowMs: T0 + 100000 });
    reg('indep', '0xqbIndep');
    pt('indep', '0xqbIndep', { timestamp: T0 + 1000, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    pt('indep', '0xqbIndep', { timestamp: T0 + 3000, bnb_amount: 0.1, block_number: 101, log_index: 2 });
    bm('indep', '0xqbIndep', T0 + 3000, 'snapIndep');
    stq('indep', '0xqbIndep', 'stIndep');

    return mkDef('fa-t4b-quiet-burst-001', {
        description: 'quiet 59999/60000、二次静默、小 gap 不覆盖、卖苏醒笔、旧行 ts guard、quietThresholdMs 负/零 quirk；burst 29999/30000、短 gap、二次、卖不计 BuyN、旧行、两族独立',
        ops,
        notes: '负阈值 quirk：判定 gap >= threshold 无正数前提；负阈值下负 gap 触发、_quietSpanMs 可为负、snap 创建（e.ts<=hi 纳入旧行）。burst 固定 30000ms 不受 quietThresholdMs 影响',
    });
}

/* 8. fa-t4b-quietexit-001：快照五键定格/时序三路/quietExitVsLaunchPct 边界 */
function buildQuietExit001() {
    const ops = [];
    const now = T0 + 76000;
    const register = (inst, token, info = {}) => ops.push({
        op: 'registerToken', instance: inst, token,
        info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'QE', ...info },
    });
    const bm = (inst, token, nowMs, expectId) => ops.push({ op: 'buildFactorMap', instance: inst, token, now: nowMs, expectId });
    const stq = (inst, token, expectId) => ops.push({ op: 'getTokenState', instance: inst, token, fields: ST_T4B_QUIET_FIELDS, expectId });
    const seed = (inst, token, fields) => ops.push({ op: 'patchTokenState', instance: inst, token, fields });
    const wnullTrigger = (inst, token, ts, { price = 5.0e-9, bnb = 0.45, type = 'buy', bn = 200, li = 1 } = {}) => ops.push({
        op: 'processTick', instance: inst,
        tick: tick(token, walletNull({ timestamp: ts, price_bnb: price, bnb_amount: bnb, trade_type: type, block_number: bn, log_index: li, tx_hash: '0xqe' + ops.length })),
        opts: { emitFactors: false },
    });

    const seedEvents = [
        { ts: T0 + 1000, w: '0big', buy: true, bnb: 0.5 },
        { ts: T0 + 2000, w: '0small', buy: true, bnb: 0.1 },
        { ts: T0 + 3000, w: '0small', buy: false, bnb: 0.05 },
        { ts: T0 + 4000, w: '0big', buy: false, bnb: 0.1 },
    ];
    const seedNet = new Map([['0big', 640000], ['0small', 75000]]);
    const seedLatch = { wallet: '0big', tokens: 800000 };

    // A. 直推 LAB 种子 + wallet-null 触发 tick → 1/1/80/0.1/0.1；vs 11.21 / span 71000 / surge 0.45 / sec 1
    register('default', '0xqeDirect');
    seed('default', '0xqeDirect', {
        lastTickAt: T0 + 4000, _walletEvents: seedEvents, _firstBigBuyer: seedLatch, _walletNetTokens: seedNet,
    });
    wnullTrigger('default', '0xqeDirect', T0 + 75000);
    bm('default', '0xqeDirect', now, 'snapDirect');
    stq('default', '0xqeDirect', 'stDirect');
    ops.push({ op: 'getTokenState', token: '0xqeDirect', fields: ['_quietExitSnap'], expectId: 'snapObj' });

    // B. defer-all（先跑完所有 processTick(deferWallet) 再 apply 全部）：价格段 quiet 定格空钱包态 → 0/0/null/0/0
    ops.push({ op: 'newFa', instance: 'defAll', clockNowMs: now });
    register('defAll', '0xqeDefAll');
    const defTicks = [
        [T0 + 1000, 'buy', 0.5, 5.00e-9, '0big', 800000, 100, 1],
        [T0 + 2000, 'buy', 0.1, 5.05e-9, '0small', 150000, 101, 2],
        [T0 + 3000, 'sell', 0.05, 5.04e-9, '0small', 75000, 102, 3],
        [T0 + 4000, 'sell', 0.1, 5.03e-9, '0big', 160000, 103, 4],
        [T0 + 75000, 'buy', 0.45, 5.00e-9, '0new', 60000, 104, 5],
    ].map((r, i) => tick('0xqeDefAll', {
        timestamp: r[0], trade_type: r[1], bnb_amount: r[2], price_bnb: r[3],
        sender_address: r[4], trader_address: r[4], token_amount: r[5], block_number: r[6], log_index: r[7],
        tx_hash: '0xqeD' + i,
    }));
    for (const t of defTicks) ops.push({ op: 'processTick', instance: 'defAll', tick: t, opts: { deferWallet: true, emitFactors: false } });
    for (const t of defTicks) ops.push({ op: 'applyWalletTick', instance: 'defAll', tick: t, opts: { emitFactors: false } });
    // build 用 T0+76000（注意 deff 实例触发 ts 也是 T0+75000）
    bm('defAll', '0xqeDefAll', T0 + 76000, 'snapDeferAll');
    stq('defAll', '0xqeDefAll', 'stDeferAll');

    // C. 直推 vs 交错 defer（每 tick process 后立即 apply）：触发笔来自 latch 钱包加买 0.6B/300k tokens → 117.5 vs 80
    ops.push({ op: 'newFa', instance: 'qiDirect', clockNowMs: now });
    register('qiDirect', '0xqiDirect');
    seed('qiDirect', '0xqiDirect', { lastTickAt: T0 + 4000, _walletEvents: seedEvents, _firstBigBuyer: seedLatch, _walletNetTokens: seedNet });
    ops.push({ op: 'processTick', instance: 'qiDirect', tick: tick('0xqiDirect', {
        timestamp: T0 + 75000, trade_type: 'buy', bnb_amount: 0.6, price_bnb: 5.0e-9, token_amount: 300000,
        sender_address: '0big', trader_address: '0big', block_number: 200, log_index: 1, tx_hash: '0xqiD',
    }), opts: { emitFactors: false } });
    bm('qiDirect', '0xqiDirect', now, 'snapQiDirect');

    ops.push({ op: 'newFa', instance: 'qiInter', clockNowMs: now });
    register('qiInter', '0xqiInter');
    seed('qiInter', '0xqiInter', { lastTickAt: T0 + 4000, _walletEvents: seedEvents, _firstBigBuyer: seedLatch, _walletNetTokens: seedNet });
    const qiTrig = tick('0xqiInter', {
        timestamp: T0 + 75000, trade_type: 'buy', bnb_amount: 0.6, price_bnb: 5.0e-9, token_amount: 300000,
        sender_address: '0big', trader_address: '0big', block_number: 200, log_index: 1, tx_hash: '0xqiI',
    });
    ops.push({ op: 'processTick', instance: 'qiInter', tick: qiTrig, opts: { deferWallet: true, emitFactors: false } });
    ops.push({ op: 'applyWalletTick', instance: 'qiInter', tick: qiTrig, opts: { emitFactors: false } });
    bm('qiInter', '0xqiInter', now, 'snapQiInter');

    // D. 出口价不可靠（尘 tick）→ vs null；二次静默可靠出口价覆盖 → 6.76
    ops.push({ op: 'newFa', instance: 'dust', config: cfg({ fourmemeWs: { factorParams: { quietThresholdMs: 5000 } } }), clockNowMs: T0 + 100000 });
    register('dust', '0xqeDust');
    wnullTrigger('dust', '0xqeDust', T0 + 1000, { price: 5.0e-9, bnb: 0.5, bn: 100, li: 1 });
    wnullTrigger('dust', '0xqeDust', T0 + 15000, { price: 9.9e-9, bnb: 0.0005, bn: 101, li: 2 }); // 尘不可靠出口
    bm('dust', '0xqeDust', T0 + 16000, 'snapDust');
    wnullTrigger('dust', '0xqeDust', T0 + 22000, { price: 4.8e-9, bnb: 0.1, bn: 102, li: 3 }); // 二次静默可靠
    bm('dust', '0xqeDust', T0 + 23000, 'snapDust2');

    // E. 高开票 4.53（首买 5e-9 > 常量，出口 4.7e-9）；wallet-null ticks
    ops.push({ op: 'newFa', instance: 'high', config: cfg({ fourmemeWs: { factorParams: { quietThresholdMs: 5000 } } }), clockNowMs: T0 + 20000 });
    register('high', '0xqeHigh');
    wnullTrigger('high', '0xqeHigh', T0 + 1000, { price: 5.0e-9, bnb: 0.5, bn: 100, li: 1 });
    wnullTrigger('high', '0xqeHigh', T0 + 15000, { price: 4.7e-9, bnb: 0.25, bn: 101, li: 2 });
    bm('high', '0xqeHigh', T0 + 16000, 'snapHigh');

    // F. 低开票 5.00（首买 4e-9 < 常量，砸 3.5e-9 滚动最低不进分母，出口 4.2e-9）
    ops.push({ op: 'newFa', instance: 'low', config: cfg({ fourmemeWs: { factorParams: { quietThresholdMs: 5000 } } }), clockNowMs: T0 + 20000 });
    register('low', '0xqeLow');
    wnullTrigger('low', '0xqeLow', T0 + 1000, { price: 4.0e-9, bnb: 0.5, bn: 100, li: 1 });
    wnullTrigger('low', '0xqeLow', T0 + 2000, { price: 3.5e-9, bnb: 0.3, type: 'sell', bn: 101, li: 2 });
    wnullTrigger('low', '0xqeLow', T0 + 15000, { price: 4.2e-9, bnb: 0.25, bn: 102, li: 3 });
    bm('low', '0xqeLow', T0 + 16000, 'snapLow');

    // G. 未知平台 + 首买价非零 → null；注入 launchPriceBnb=6e-9 → -6
    ops.push({ op: 'newFa', instance: 'unk', clockNowMs: T0 + 80000 });
    register('unk', '0xqeUnk', { platform: null });
    wnullTrigger('unk', '0xqeUnk', T0 + 1000, { price: 5.0e-9, bnb: 0.5, bn: 100, li: 1 });
    wnullTrigger('unk', '0xqeUnk', T0 + 75000, { price: 4.7e-9, bnb: 0.25, bn: 101, li: 2 });
    bm('unk', '0xqeUnk', T0 + 76000, 'snapUnknown');

    ops.push({ op: 'newFa', instance: 'inj', clockNowMs: T0 + 80000 });
    register('inj', '0xqeInj', { platform: null });
    seed('inj', '0xqeInj', { launchPriceBnb: 6.0e-9 });
    wnullTrigger('inj', '0xqeInj', T0 + 1000, { price: 5.0e-9, bnb: 0.5, bn: 100, li: 1 });
    wnullTrigger('inj', '0xqeInj', T0 + 75000, { price: 4.7e-9, bnb: 0.25, bn: 101, li: 2 });
    bm('inj', '0xqeInj', T0 + 76000, 'snapInjectLaunch');

    // H. 从未 quiet → 六键全 null
    ops.push({ op: 'newFa', instance: 'never', clockNowMs: T0 + 10000 });
    register('never', '0xqeNever');
    wnullTrigger('never', '0xqeNever', T0 + 1000, { price: 5.0e-9, bnb: 0.5, bn: 100, li: 1 });
    wnullTrigger('never', '0xqeNever', T0 + 5000, { price: 5.1e-9, bnb: 0.2, bn: 101, li: 2 });
    bm('never', '0xqeNever', T0 + 6000, 'snapNever');

    // I. 快照变体（seed + wallet-null trigger）
    const variant = (inst, token, seedFields, triggerOpts, nowMs, expectId, stId, extra = {}) => {
        ops.push({ op: 'newFa', instance: inst, config: cfg(extra.config || {}), clockNowMs: nowMs });
        register(inst, token, extra.info || {});
        seed(inst, token, { lastTickAt: extra.lastTickAt !== undefined ? extra.lastTickAt : T0 + 4000, ...seedFields });
        const ts = extra.triggerTs !== undefined ? extra.triggerTs : T0 + 75000;
        wnullTrigger(inst, token, ts, triggerOpts || {});
        bm(inst, token, nowMs, expectId);
        if (stId) stq(inst, token, stId);
    };
    // I1 卖收尾 + latch 未建（latchHold null, othersBuy 全部计入）
    variant('vSellEnd', '0xqeSellEnd', {
        _walletEvents: [
            { ts: T0 + 1000, w: '0xa', buy: true, bnb: 0.3 },
            { ts: T0 + 2000, w: '0xb', buy: true, bnb: 0.1 },
            { ts: T0 + 3000, w: '0xb', buy: false, bnb: 0.05 },
        ],
        _firstBigBuyer: null, _walletNetTokens: new Map(),
    }, {}, now, 'snapSellEnd', 'stSellEnd');
    // I2 买收尾（最后动作买）→ endSell 0
    variant('vBuyEnd', '0xqeBuyEnd', {
        _walletEvents: [
            { ts: T0 + 1000, w: '0xa', buy: true, bnb: 0.5 },
            { ts: T0 + 2000, w: '0xb', buy: false, bnb: 0.05 },
            { ts: T0 + 3000, w: '0xb', buy: true, bnb: 0.25 },
        ],
        _firstBigBuyer: { wallet: '0xa', tokens: 800000 }, _walletNetTokens: new Map([['0xa', 800000]]),
    }, {}, now, 'snapBuyEnd', 'stBuyEnd');
    // I3 买卖同 ts tie → endSell 0（严格 >）
    variant('vTie', '0xqeTie', {
        _walletEvents: [
            { ts: T0 + 1000, w: '0xa', buy: true, bnb: 0.5 },
            { ts: T0 + 3000, w: '0xb', buy: false, bnb: 0.2 },
            { ts: T0 + 3000, w: '0xb', buy: true, bnb: 0.1 },
        ],
        _firstBigBuyer: null, _walletNetTokens: new Map(),
    }, {}, now, 'snapTie', null);
    // I4 latch tokens=0 → latchHold null
    variant('vZeroTok', '0xqeZeroTok', {
        _walletEvents: [{ ts: T0 + 1000, w: '0xa', buy: true, bnb: 0.4 }],
        _firstBigBuyer: { wallet: '0xa', tokens: 0 }, _walletNetTokens: new Map([['0xa', 500000]]),
    }, {}, now, 'snapZeroTok', null);
    // I5 Math.round(-0.5) → -0 编码
    variant('vNegZero', '0xqeNegZero', {
        _walletEvents: [{ ts: T0 + 1000, w: '0xa', buy: true, bnb: 0.4 }],
        _firstBigBuyer: { wallet: '0xa', tokens: 1000000 }, _walletNetTokens: new Map([['0xa', -50]]),
    }, {}, now, 'snapNegZero', null);
    // I6 尾窗 180s 内外（trigger ts=T0+270000；seed lastTickAt=T0+200000；tailCut=T0+90000）
    variant('vTail', '0xqeTail', {
        _walletEvents: [
            { ts: T0 + 1000, w: '0xs', buy: true, bnb: 0.1 },       // 活跃窗内、尾窗外
            { ts: T0 + 100000, w: '0xf', buy: true, bnb: 0.25 },    // 尾窗内
            { ts: T0 + 200000, w: '0xa', buy: true, bnb: 0.5 },     // latch 自买（尾窗内但剔除）
        ],
        _firstBigBuyer: { wallet: '0xa', tokens: 800000 }, _walletNetTokens: new Map([['0xa', 800000]]),
    }, {}, T0 + 271000, 'snapTail', null, { lastTickAt: T0 + 200000, triggerTs: T0 + 270000 });
    // I7 二次 quiet 覆盖（改种子 + 新出口价 4.8e-9）
    ops.push({ op: 'newFa', instance: 'vSecond', clockNowMs: T0 + 160000 });
    register('vSecond', '0xqeSecond');
    seed('vSecond', '0xqeSecond', { lastTickAt: T0 + 4000, _walletEvents: seedEvents, _firstBigBuyer: seedLatch, _walletNetTokens: seedNet });
    wnullTrigger('vSecond', '0xqeSecond', T0 + 75000, { price: 5.0e-9, bnb: 0.45, bn: 200, li: 1 });
    bm('vSecond', '0xqeSecond', T0 + 76000, 'snapSecond1');
    seed('vSecond', '0xqeSecond', {
        _firstBigBuyer: { wallet: '0xb', tokens: 1000000 },
        _walletNetTokens: new Map([['0xb', 500000]]),
        _walletEvents: [{ ts: T0 + 80000, w: '0xc', buy: true, bnb: 0.4 }],
    });
    wnullTrigger('vSecond', '0xqeSecond', T0 + 155000, { price: 4.8e-9, bnb: 0.1, bn: 201, li: 2 });
    bm('vSecond', '0xqeSecond', T0 + 156000, 'snapSecond2');

    return mkDef('fa-t4b-quietexit-001', {
        description: 'quietExit 快照五键定格与时序（直推/defer-all/交错 defer 分别录期望）、quietExitVsLaunchPct（4.53 高开/5.00 低开/滚动最低不垫低/未知平台+首买非零 null/launchPriceBnb 注入）、出口不可靠 null/二次覆盖、尾窗 180s 内外、卖/买收尾/同 ts tie、latch 未建/0 仓/Math.round(-0.5) −0、_firstBigBuyer 两分支',
        ops,
        pathDependent: true,
        pathDependence: {
            classes: PATH_CLASSES,
            note: 'quietExit 快照五键归 (c)2：直推=1/1/80/0.1/0.1、defer-all=0/0/null/0/0；quietExitVsLaunchPct/quietSpanMs/quietSurge* 归 (a) 两路一致',
        },
        notes: '快照变体经 patchTokenState 种 _walletEvents/_firstBigBuyer/_walletNetTokens（T4b 对拍不依赖 T4f/T4d 生产写点）；触发 tick walletAddr=null（不写钱包事件且触发行 e.ts>hi 本就不入快照）；交错 defer 臂触发笔来自 latch 钱包（直推 117.5 vs 交错 80）',
    });
}

/* 9. fa-t4b-gap-idle-001：idle/gap 统计 + prevTickGapBlocks/Sec + secSinceLastLongTickGap + after20 */
function buildGapIdle001() {
    const ops = [];
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'G' } });
    const pt = (inst, token, o) => ops.push({
        op: 'processTick', instance: inst,
        tick: tick(token, walletNull({ price_bnb: 1e-9, bnb_amount: 0.02, tx_hash: '0xg' + ops.length, ...o })),
        opts: { emitFactors: false },
    });
    const bm = (inst, token, now, expectId) => ops.push({ op: 'buildFactorMap', instance: inst, token, now, expectId });
    const stg = (inst, token, expectId) => ops.push({ op: 'getTokenState', instance: inst, token, fields: ['lastTickAt', '_lastTickGapSec', '_maxTickGapSec', '_maxTickGapAfter20TradesSec', '_lastLongTickGapEndAt', '_blockGapRing', '_blockGapLast', '_lastTickGapBlocks'], expectId });

    reg('default', '0xgap1');
    // 无 tick → null
    ops.push({ op: 'getTokenState', token: '0xgap1', fields: ['lastTickAt', '_lastTickGapSec', '_maxTickGapSec', '_maxTickGapAfter20TradesSec', '_lastLongTickGapEndAt', '_blockGapRing', '_blockGapLast', '_lastTickGapBlocks'], expectId: 'stEmpty' });
    bm('default', '0xgap1', T0 + 5000, 'snapEmpty');

    pt('default', '0xgap1', { timestamp: T0 + 1000, block_number: 100, log_index: 1 });
    bm('default', '0xgap1', T0 + 1000, 'snapFirst');
    stg('default', '0xgap1', 'stFirst');

    pt('default', '0xgap1', { timestamp: T0 + 101000, block_number: 101, log_index: 2 }); // gap 100s
    bm('default', '0xgap1', T0 + 101000, 'snap100');
    stg('default', '0xgap1', 'st100');

    pt('default', '0xgap1', { timestamp: T0 + 400000, block_number: 110, log_index: 3 }); // gap 299s, block +9
    bm('default', '0xgap1', T0 + 400000, 'snap299');
    stg('default', '0xgap1', 'st299');

    pt('default', '0xgap1', { timestamp: T0 + 700000, block_number: 110, log_index: 4 }); // gap 300s, same block 0
    bm('default', '0xgap1', T0 + 700000, 'snap300_0');
    bm('default', '0xgap1', T0 + 700000 + 599000, 'snap599');
    bm('default', '0xgap1', T0 + 700000 + 600000, 'snap600');
    stg('default', '0xgap1', 'st300');

    pt('default', '0xgap1', { timestamp: T0 + 700000 + 1047000, block_number: 99, log_index: 5 }); // gap 1047s, block 110→99 clamp0
    bm('default', '0xgap1', T0 + 700000 + 1047000, 'snap1047');
    stg('default', '0xgap1', 'st1047');

    pt('default', '0xgap1', { timestamp: T0 + 700000 + 1052000, block_number: null, log_index: 6 }); // missing block: gap5s
    bm('default', '0xgap1', T0 + 700000 + 1052000, 'snapNoBlk');
    stg('default', '0xgap1', 'stNoBlk');

    pt('default', '0xgap1', { timestamp: T0 + 700000 + 1051000, block_number: 50, log_index: 7 }); // old out-of-order ts; block 99→50 clamp0；prevTickGapSec 不更新（保留5）
    bm('default', '0xgap1', T0 + 700000 + 1052000, 'snapOld');
    stg('default', '0xgap1', 'stOld');
    // now < lastTickAt 钳 0
    bm('default', '0xgap1', T0 + 1000, 'snapClampIdle');

    // after20：前 20 笔豁免 / 第 21 笔起计入
    ops.push({ op: 'newFa', instance: 'gap20', clockNowMs: T0 + 2000000 });
    reg('gap20', '0xgap20');
    let ts = T0;
    pt('gap20', '0xgap20', { timestamp: ts, block_number: 1, log_index: 1 });
    ts += 200000; // early long gap 200s (tradeCount-1=1)
    pt('gap20', '0xgap20', { timestamp: ts, block_number: 2, log_index: 2 });
    for (let i = 0; i < 18; i++) { ts += 1000; pt('gap20', '0xgap20', { timestamp: ts, block_number: 10 + i, log_index: 10 + i }); } // total 20 ticks
    ts += 100000; // 21st tick: tradeCount-1=20 → exempt
    pt('gap20', '0xgap20', { timestamp: ts, block_number: 30, log_index: 30 });
    bm('gap20', '0xgap20', ts, 'snapExempt20');
    stg('gap20', '0xgap20', 'stExempt20');
    ts += 50000; // 22nd tick: tradeCount-1=21 → counted 50
    pt('gap20', '0xgap20', { timestamp: ts, block_number: 31, log_index: 31 });
    bm('gap20', '0xgap20', ts, 'snapAfter21');
    stg('gap20', '0xgap20', 'stAfter21');

    // 同秒 gap=0（prevTickGapSec 0 / maxTickGap 不更新）
    ops.push({ op: 'newFa', instance: 'sameSec', clockNowMs: T0 + 1000 });
    reg('sameSec', '0xgapSame');
    pt('sameSec', '0xgapSame', { timestamp: T0 + 1000, block_number: 10, log_index: 1 });
    pt('sameSec', '0xgapSame', { timestamp: T0 + 1000, block_number: 11, log_index: 2 });
    bm('sameSec', '0xgapSame', T0 + 1000, 'snapSameSec');
    stg('sameSec', '0xgapSame', 'stSameSec');

    return mkDef('fa-t4b-gap-idle-001', {
        description: 'idleSecSinceLastTick 无 tick/null/now 前推/now<lastTickAt 钳0；maxTickGapSec 299/300/1047/after20 恰20豁免·21计入/早期长空窗排除/短 gap 不覆盖；prevTickGapSec 同秒0/乱序旧 tick 不更新；prevTickGapBlocks 首块 null/同块0/空8块9/负差钳0/缺块号；secSinceLastLongTickGap 299/300/599/600',
        ops,
        notes: 'gap 统计在 lastTickAt Math.max 更新后；after20 条件 (tradeCount-1)>20（state.tradeCount 已含当前笔）；prevTickGapBlocks 在 processTick 顶部（先于 chainLate）'
    });
}

/* 10. fa-t4b-substantial-001：足额水位阈值/累计/55s 窗/关闭/Math.max 防回拨 */
function buildSubstantial001() {
    const ops = [];
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'S' } });
    const pt = (inst, token, o) => ops.push({
        op: 'processTick', instance: inst,
        tick: tick(token, walletNull({ price_bnb: 1e-9, bnb_amount: 0.01, tx_hash: '0xs' + ops.length, ...o })),
        opts: { emitFactors: false },
    });
    const bm = (inst, token, now, expectId) => ops.push({ op: 'buildFactorMap', instance: inst, token, now, expectId });
    const sts = (inst, token, expectId) => ops.push({ op: 'getTokenState', instance: inst, token, fields: ['lastTickAt', 'lastSubstantialTickAt', '_recentCumBnb', '_recentCumStartTs'], expectId });

    // 默认阈值 0.01：两笔 0.006 累计；卖向累计；55s 恰不重置；55001 重置
    reg('default', '0xsub1');
    pt('default', '0xsub1', { timestamp: T0 + 1000, bnb_amount: 0.006, block_number: 100, log_index: 1 });
    sts('default', '0xsub1', 'stCum1');
    bm('default', '0xsub1', T0 + 1000, 'snapNoSub');
    pt('default', '0xsub1', { timestamp: T0 + 20000, bnb_amount: 0.006, block_number: 101, log_index: 2 }); // 累计 0.012 触发
    sts('default', '0xsub1', 'stTrig');
    bm('default', '0xsub1', T0 + 26000, 'snapIdle6');
    // 卖向累计 + 恰 55000 不重置 → 触发
    pt('default', '0xsub1', { timestamp: T0 + 30000, trade_type: 'sell', bnb_amount: 0.006, block_number: 102, log_index: 3 });
    pt('default', '0xsub1', { timestamp: T0 + 85000, bnb_amount: 0.004, block_number: 103, log_index: 4 }); // ts - start(30000)=55000 不重置
    sts('default', '0xsub1', 'stExact55000');
    bm('default', '0xsub1', T0 + 85000, 'snapExact55000');
    // 55001 重置：start=85000；下一笔 +55001
    pt('default', '0xsub1', { timestamp: T0 + 85000 + 55001, bnb_amount: 0.003, block_number: 104, log_index: 5 });
    sts('default', '0xsub1', 'st55001');
    bm('default', '0xsub1', T0 + 85000 + 55001, 'snap55001');

    // 阈值 1 多笔累计；now 推进 idleSec；Math.max 防回拨
    ops.push({ op: 'newFa', instance: 'sub1', clockNowMs: T0 + 10000 });
    reg('sub1', '0xsubT1');
    ops.push({ op: 'setSubstantialTickBnb', instance: 'sub1', value: 1 });
    pt('sub1', '0xsubT1', { timestamp: T0 + 1000, bnb_amount: 0.4, block_number: 100, log_index: 1 });
    sts('sub1', '0xsubT1', 'stT1a');
    bm('sub1', '0xsubT1', T0 + 1000, 'snapT1a');
    pt('sub1', '0xsubT1', { timestamp: T0 + 2000, bnb_amount: 0.7, block_number: 101, log_index: 2 });
    sts('sub1', '0xsubT1', 'stT1b');
    bm('sub1', '0xsubT1', T0 + 2500, 'snapT1b');
    pt('sub1', '0xsubT1', { timestamp: T0 + 1500, bnb_amount: 0.5, block_number: 99, log_index: 3 }); // 旧 ts 回拨：last 保持 T0+2000
    sts('sub1', '0xsubT1', 'stNoRollback');
    bm('sub1', '0xsubT1', T0 + 4000, 'snapNoRollback');

    // 关闭：setSubstantialTickBnb(null/0/负/NaN) → null；旧水位保留
    ops.push({ op: 'newFa', instance: 'off', clockNowMs: T0 + 100000 });
    reg('off', '0xsubOff');
    pt('off', '0xsubOff', { timestamp: T0 + 1000, bnb_amount: 0.5, block_number: 100, log_index: 1 }); // 默认 0.01 触发 last=T0+1000
    ops.push({ op: 'setSubstantialTickBnb', instance: 'off', value: null });
    ops.push({ op: 'getInstanceState', instance: 'off', expectId: 'instNull' });
    pt('off', '0xsubOff', { timestamp: T0 + 10000, bnb_amount: 0.5, block_number: 101, log_index: 2 });
    sts('off', '0xsubOff', 'stOffNull');
    bm('off', '0xsubOff', T0 + 16000, 'snapOffNull');
    ops.push({ op: 'setSubstantialTickBnb', instance: 'off', value: 0 });
    ops.push({ op: 'getInstanceState', instance: 'off', expectId: 'instZero' });
    ops.push({ op: 'setSubstantialTickBnb', instance: 'off', value: -1 });
    ops.push({ op: 'getInstanceState', instance: 'off', expectId: 'instNeg' });
    ops.push({ op: 'setSubstantialTickBnb', instance: 'off', value: NaN });
    ops.push({ op: 'getInstanceState', instance: 'off', expectId: 'instNaN' });
    ops.push({ op: 'setSubstantialTickBnb', instance: 'off', value: Infinity });
    ops.push({ op: 'getInstanceState', instance: 'off', expectId: 'instInf' });

    return mkDef('fa-t4b-substantial-001', {
        description: '足额水位 lastSubstantialTickAt：默认 0.01 单笔/累计、setSubstantialTickBnb(1) 多笔累计跨阈、55s 窗（恰 55000 不重置/55001 重置）、卖计累计、负/0、关闭(null/0/负/NaN/Inf)不清旧水位、Math.max 防回拨、idleSecSinceLastSubstantialTick',
        ops,
        notes: '默认阈值由构造器 setSubstantialTickBnb(fp.substantialTickBnb=0.01)；_recentCum* 初始 $jsUndefined（见 stEmpty/空态快照）'
    });
}



/* 11. fa-t4b-block-001：块收盘/涨跌链 */
function buildBlock001() {
    const ops = [];
    const reg = (token, info = {}) => ops.push({ op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'B', ...info } });
    const pt = (token, o) => ops.push({
        op: 'processTick',
        tick: tick(token, walletNull({ bnb_amount: 0.01, price_usd: 0.005, tx_hash: '0xbl' + ops.length, ...o })),
        opts: { emitFactors: false },
    });
    const bm = (token, now, expectId) => ops.push({ op: 'buildFactorMap', token, now, expectId });
    const st = (token, expectId) => ops.push({ op: 'getTokenState', token, fields: ST_T4B_BLOCK_FIELDS, expectId });

    // 主链：块内回落 9.0909；相邻对 45.4545；相邻涨 50/60；最近涨窗边界；迟到/缺块号
    reg('0xblkA');
    pt('0xblkA', { timestamp: T0 + 1000, block_number: 700, log_index: 1, price_bnb: 110e-9 });
    pt('0xblkA', { timestamp: T0 + 2000, block_number: 701, log_index: 1, price_bnb: 66e-9 });
    pt('0xblkA', { timestamp: T0 + 2100, block_number: 701, log_index: 2, price_bnb: 60e-9 });
    bm('0xblkA', T0 + 2100, 'snapIntra');
    st('0xblkA', 'stIntra');
    pt('0xblkA', { timestamp: T0 + 3000, block_number: 702, log_index: 1, price_bnb: 60e-9 });
    bm('0xblkA', T0 + 3000, 'snapAdjDrop');
    st('0xblkA', 'stAdjDrop');
    pt('0xblkA', { timestamp: T0 + 4000, block_number: 703, log_index: 1, price_bnb: 90e-9 });
    pt('0xblkA', { timestamp: T0 + 100000, block_number: 704, log_index: 1, price_bnb: 135e-9 });
    bm('0xblkA', T0 + 100000, 'snapRise50');
    bm('0xblkA', T0 + 100000 + 30000, 'snapRiseExact30');
    bm('0xblkA', T0 + 100000 + 30001, 'snapRiseOut30');
    pt('0xblkA', { timestamp: T0 + 140000, block_number: 705, log_index: 1, price_bnb: 216e-9 });
    pt('0xblkA', { timestamp: T0 + 150000, block_number: 706, log_index: 1, price_bnb: 216e-9 });
    bm('0xblkA', T0 + 150000, 'snapRise60');
    st('0xblkA', 'stRise60');
    // 迟到/回退块号忽略
    pt('0xblkA', { timestamp: T0 + 160000, block_number: 705, log_index: 1, price_bnb: 1e-9 });
    bm('0xblkA', T0 + 160000, 'snapLateBlock');
    // 缺块号不更新块链
    pt('0xblkA', { timestamp: T0 + 170000, block_number: null, log_index: 1, price_bnb: 50e-9 });
    bm('0xblkA', T0 + 170000, 'snapNoBlock');
    st('0xblkA', 'stNoBlock');

    // 同块等值可靠价 intra=0 → null 置 0 quirk
    reg('0xblkSame');
    pt('0xblkSame', { timestamp: T0 + 1000, block_number: 200, log_index: 1, price_bnb: 1e-9 });
    pt('0xblkSame', { timestamp: T0 + 1100, block_number: 200, log_index: 2, price_bnb: 1e-9 });
    bm('0xblkSame', T0 + 1100, 'snapSameEq');
    st('0xblkSame', 'stSameEq');

    // 收盘环滑出（4 闭合）与 recentBlockDropPct
    reg('0xblkRing');
    const prices = [1.0, 0.9, 0.72, 0.6, 0.594, 0.588];
    for (let i = 0; i < prices.length; i++) {
        pt('0xblkRing', { timestamp: T0 + 1000 + i * 1000, block_number: 100 + i, log_index: 1, price_bnb: prices[i] * 1e-9 });
        if (i === 3) { bm('0xblkRing', T0 + 4000, 'snapRing4'); st('0xblkRing', 'stRing4'); }
        if (i === 4) bm('0xblkRing', T0 + 5000, 'snapRing5');
        if (i === 5) { bm('0xblkRing', T0 + 6000, 'snapRingSlide'); st('0xblkRing', 'stRingSlide'); }
    }
    // 上涨序列 recentBlockDropPct=0，单时点 null
    reg('0xblkUp');
    pt('0xblkUp', { timestamp: T0 + 1000, block_number: 300, log_index: 1, price_bnb: 1.0e-9 });
    pt('0xblkUp', { timestamp: T0 + 2000, block_number: 301, log_index: 1, price_bnb: 1.2e-9 });
    bm('0xblkUp', T0 + 2000, 'snapUp');
    reg('0xblkOne');
    pt('0xblkOne', { timestamp: T0 + 1000, block_number: 400, log_index: 1, price_bnb: 1.0e-9 });
    bm('0xblkOne', T0 + 1000, 'snapOne');

    return mkDef('fa-t4b-block-001', {
        description: '块收盘/涨跌链：块内回落 9.0909 raw、相邻对 45.4545、相邻涨 50/60、maxBlockRisePct 2位 vs maxBlockDropPct raw、同块等值 intra=0 null→0 quirk、迟到/缺块号忽略、recentBlockDropPct 环滑出与 w=1..3、recentMaxBlockRisePct 恰 30s 计入/30.001 出窗',
        ops,
        notes: '仅 priceReliable && blockNumber!==null 进块链；迟到旧块（blockNumber<_curBlock）忽略；_blockCloseRing≤4；环内 ts=结算时刻',
    });
}

/* 12. fa-t4b-blockwin-gap-001：_actBlockTs/_blkFlow/tradedBlkWin + 裁剪 */
function buildBlockwinGap001() {
    const ops = [];
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'BW' } });
    const pt = (inst, token, o) => ops.push({
        op: 'processTick', instance: inst,
        tick: tick(token, walletNull({ price_bnb: 1e-9, bnb_amount: 0.1, tx_hash: '0xbw' + ops.length, ...o })),
        opts: { emitFactors: false },
    });
    const bm = (inst, token, now, expectId) => ops.push({ op: 'buildFactorMap', instance: inst, token, now, expectId });
    const st = (inst, token, expectId) => ops.push({ op: 'getTokenState', instance: inst, token, fields: ST_T4B_BLKWIN_FIELDS, expectId });

    reg('default', '0xbw1');
    pt('default', '0xbw1', { timestamp: T0 + 1000, block_number: 100, log_index: 1, trade_type: 'buy', bnb_amount: 0.1 });
    pt('default', '0xbw1', { timestamp: T0 + 2000, block_number: 100, log_index: 2, trade_type: 'buy', bnb_amount: 0.2 });
    pt('default', '0xbw1', { timestamp: T0 + 5000, block_number: 101, log_index: 1, trade_type: 'buy', bnb_amount: 0.3 });
    pt('default', '0xbw1', { timestamp: T0 + 1500, block_number: 100, log_index: 2, trade_type: 'sell', bnb_amount: 0.05 }); // 晚到旧块/旧 ts
    bm('default', '0xbw1', T0 + 32000, 'snap32_30');
    bm('default', '0xbw1', T0 + 32001, 'snap32_30p1');
    bm('default', '0xbw1', T0 + 62000, 'snap62_60');
    bm('default', '0xbw1', T0 + 62001, 'snap62_60p1');
    st('default', '0xbw1', 'st1');
    pt('default', '0xbw1', { timestamp: T0 + 3000, block_number: null, log_index: 3, trade_type: 'buy', bnb_amount: 0.2 });
    bm('default', '0xbw1', T0 + 3000, 'snapNoBlock');
    st('default', '0xbw1', 'stNoBlock');
    // 迟到旧块不回拨 max（block 99 < max 101）
    pt('default', '0xbw1', { timestamp: T0 + 6000, block_number: 99, log_index: 1, trade_type: 'sell', bnb_amount: 0.4 });
    st('default', '0xbw1', 'stOldBlock');
    ops.push({ op: 'buildFactorMap', token: '0xbw1', now: T0 + 6000, expectId: 'snapOldBlock' });

    // _blkFlow >96 裁剪：<= max-64 删除
    ops.push({ op: 'newFa', instance: 'flow', clockNowMs: T0 + 200000 });
    reg('flow', '0xbwFlow');
    const flowMap = new Map();
    for (let b = 1; b <= 96; b++) flowMap.set(b, { b: 1, s: 0 });
    ops.push({ op: 'patchTokenState', instance: 'flow', token: '0xbwFlow', fields: { _blkFlow: flowMap, _blkFlowMax: 96 } });
    pt('flow', '0xbwFlow', { timestamp: T0 + 1000, block_number: 200, log_index: 1, trade_type: 'buy', bnb_amount: 0.1 });
    st('flow', '0xbwFlow', 'stFlowPruned');
    pt('flow', '0xbwFlow', { timestamp: T0 + 2000, block_number: 150, log_index: 1, trade_type: 'sell', bnb_amount: 0.2 });
    st('flow', '0xbwFlow', 'stFlowLate');
    bm('flow', '0xbwFlow', T0 + 2000, 'snapFlow');

    // _actBlockTs >64 裁剪 60000 边界：直推 vs 乱序 defer
    const mkSeedBlockTs = () => {
        const m = new Map();
        for (let b = 1; b <= 64; b++) m.set(b, b % 2 === 0 ? T0 + 30000 : T0 - 45000);
        return m;
    };
    ops.push({ op: 'newFa', instance: 'tsDir', config: cfg({ fourmemeWs: { factorParams: {} } }), clockNowMs: T0 + 120000 });
    reg('tsDir', '0xbwTsDir');
    ops.push({ op: 'patchTokenState', instance: 'tsDir', token: '0xbwTsDir', fields: { _actBlockTs: mkSeedBlockTs(), lastTickAt: T0 } });
    pt('tsDir', '0xbwTsDir', { timestamp: T0 + 10000, block_number: 100, log_index: 1, trade_type: 'buy', bnb_amount: 0.1 });
    pt('tsDir', '0xbwTsDir', { timestamp: T0 + 100000, block_number: 101, log_index: 1, trade_type: 'buy', bnb_amount: 0.1 });
    st('tsDir', '0xbwTsDir', 'stTsDir');
    bm('tsDir', '0xbwTsDir', T0 + 100000, 'snapTsDir');

    ops.push({ op: 'newFa', instance: 'tsDef', clockNowMs: T0 + 120000 });
    reg('tsDef', '0xbwTsDef');
    ops.push({ op: 'patchTokenState', instance: 'tsDef', token: '0xbwTsDef', fields: { _actBlockTs: mkSeedBlockTs(), lastTickAt: T0 } });
    const tsDefA = tick('0xbwTsDef', walletNull({ timestamp: T0 + 10000, block_number: 100, log_index: 1, trade_type: 'buy', bnb_amount: 0.1, price_bnb: 1e-9, tx_hash: '0xtdA' }));
    const tsDefB = tick('0xbwTsDef', walletNull({ timestamp: T0 + 100000, block_number: 101, log_index: 1, trade_type: 'buy', bnb_amount: 0.1, price_bnb: 1e-9, tx_hash: '0xtdB' }));
    ops.push({ op: 'processTick', instance: 'tsDef', tick: tsDefA, opts: { deferWallet: true, emitFactors: false } });
    ops.push({ op: 'processTick', instance: 'tsDef', tick: tsDefB, opts: { deferWallet: true, emitFactors: false } });
    ops.push({ op: 'applyWalletTick', instance: 'tsDef', tick: tsDefB, opts: { emitFactors: false } });
    ops.push({ op: 'applyWalletTick', instance: 'tsDef', tick: tsDefA, opts: { emitFactors: false } });
    st('tsDef', '0xbwTsDef', 'stTsDef');
    bm('tsDef', '0xbwTsDef', T0 + 100000, 'snapTsDef');

    return mkDef('fa-t4b-blockwin-gap-001', {
        description: '_actBlockTs 同块多笔算1/新 ts 刷新/晚到旧 ts 不覆盖/缺块号；_blkFlow 同块乱序和/_blkFlowMax 不回拨/size>96 删 <=max-64；tradedBlkWin30s/60s 恰 30s/60s 边界与 as-of 推进；_actBlockTs >64 裁剪 60000 边界（直推 vs 乱序 defer 分别录）',
        ops,
        notes: 'tradedBlkWin 闭下界 >= cutoff；裁剪严格 < cut；_actBlockTs 惰性 Map 初值 null（空态见 default-001）；_blkFlow 删除不改变剩余插入序',
    });
}

/* 13. fa-t4b-momentum-001：_relPriceTrend/动量/涨跌/MA/反弹/crash/rise/裁剪 */
function buildMomentum001() {
    const ops = [];
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'MO' } });
    const pt = (inst, token, o) => ops.push({
        op: 'processTick', instance: inst,
        tick: tick(token, walletNull({ price_bnb: 1e-9, bnb_amount: 0.01, price_usd: 0.005, tx_hash: '0xmo' + ops.length, ...o })),
        opts: { emitFactors: false },
    });
    const bm = (inst, token, now, expectId) => ops.push({ op: 'buildFactorMap', instance: inst, token, now, expectId });
    const st = (inst, token, expectId) => ops.push({ op: 'getTokenState', instance: inst, token, fields: ['_relPriceTrend', '_relPriceTrendLastPruned', '_max5sRisePct', '_max10sDropPct', '_recentTicks'], expectId });

    // T185 时间线 + 尘/outlier 隔离
    reg('default', '0xmomT185');
    const t185 = [[0, 100e-9], [4000, 110e-9], [9000, 121e-9], [12000, 109e-9], [16000, 120e-9], [21000, 132e-9]];
    for (let i = 0; i < t185.length; i++) pt('default', '0xmomT185', { timestamp: T0 + t185[i][0], price_bnb: t185[i][1], block_number: 100 + i, log_index: 1 });
    pt('default', '0xmomT185', { timestamp: T0 + 18000, price_bnb: 150e-9, bnb_amount: 0.001, block_number: 200, log_index: 1 }); // 尘
    pt('default', '0xmomT185', { timestamp: T0 + 19000, price_bnb: 999999e-9, bnb_amount: 0.01, block_number: 201, log_index: 1 }); // outlier
    bm('default', '0xmomT185', T0 + 21000, 'snapT185');
    st('default', '0xmomT185', 'stT185');

    // chg3/5/10/30/60/300 边界（恰 cutoff 计入 / 无更早用首价 / 空→null）
    reg('default', '0xmomChg');
    const chgTicks = [[T0 + 100000, 1.0e-9, 100], [T0 + 340000, 2.0e-9, 101], [T0 + 350000, 999e-9, 102, 0.001], [T0 + 360000, 9999e-9, 103], [T0 + 397000, 3.0e-9, 104], [T0 + 400000, 4.0e-9, 105]];
    for (let i = 0; i < chgTicks.length; i++) {
        const [ts, p, bn, dust] = chgTicks[i];
        pt('default', '0xmomChg', { timestamp: ts, price_bnb: p, block_number: bn, log_index: 1, ...(dust !== undefined ? { bnb_amount: dust } : {}) });
    }
    bm('default', '0xmomChg', T0 + 400000, 'snapChg');
    bm('default', '0xmomChg', T0 + 400000 + 500000, 'snapChgStale'); // 断流 now 推进基准仍是序列末 ts
    reg('default', '0xmomChgEmpty');
    bm('default', '0xmomChgEmpty', T0 + 1000, 'snapChgEmpty');

    // priceMa60SlopePct：精确 45.45、边界 t-60000 归前窗 -50、前窗空 null、断流冻结、outlier/尘/chainLate 隔离
    reg('default', '0xmomMa');
    for (const [t, p] of [[10000, 1.0e-9], [20000, 1.1e-9], [30000, 1.2e-9], [70000, 1.5e-9], [80000, 1.6e-9], [90000, 1.7e-9]]) {
        pt('default', '0xmomMa', { timestamp: T0 + t, price_bnb: p, block_number: 300 + t / 1000, log_index: 1 });
    }
    bm('default', '0xmomMa', T0 + 90000, 'snapMa');
    bm('default', '0xmomMa', T0 + 990000, 'snapMaStale');
    reg('default', '0xmomMaEdge');
    pt('default', '0xmomMaEdge', { timestamp: T0 + 30000, price_bnb: 2.0e-9, block_number: 10, log_index: 1 });
    pt('default', '0xmomMaEdge', { timestamp: T0 + 90000, price_bnb: 1.0e-9, block_number: 11, log_index: 1 });
    bm('default', '0xmomMaEdge', T0 + 90000, 'snapMaEdge');
    reg('default', '0xmomMaNoPrev');
    pt('default', '0xmomMaNoPrev', { timestamp: T0 + 30100, price_bnb: 2.0e-9, block_number: 10, log_index: 1 });
    pt('default', '0xmomMaNoPrev', { timestamp: T0 + 90000, price_bnb: 1.0e-9, block_number: 11, log_index: 1 });
    bm('default', '0xmomMaNoPrev', T0 + 90000, 'snapMaNoPrev');
    // outlier/尘/chainLate
    reg('default', '0xmomMaIso');
    for (const [t, p, bn] of [[10000, 1.0e-9, 10], [20000, 1.1e-9, 11], [30000, 1.2e-9, 12]]) {
        pt('default', '0xmomMaIso', { timestamp: T0 + t, price_bnb: p, block_number: bn, log_index: 1 });
    }
    pt('default', '0xmomMaIso', { timestamp: T0 + 70000, price_bnb: 9999e-9, block_number: 13, log_index: 1 }); // outlier
    pt('default', '0xmomMaIso', { timestamp: T0 + 75000, price_bnb: 99e-9, bnb_amount: 0.001, block_number: 14, log_index: 1 }); // 尘
    pt('default', '0xmomMaIso', { timestamp: T0 + 80000, price_bnb: 1.6e-9, block_number: 15, log_index: 1 });
    pt('default', '0xmomMaIso', { timestamp: T0 + 85000, price_bnb: 99e-9, block_number: 5, log_index: 1 }); // chainLate
    pt('default', '0xmomMaIso', { timestamp: T0 + 90000, price_bnb: 1.7e-9, block_number: 16, log_index: 1 });
    bm('default', '0xmomMaIso', T0 + 90000, 'snapMaIso');

    // reboundFromLow5sPct：5000/5001 边界、末即低 0
    reg('default', '0xmomReb');
    for (const [t, p] of [[1000000, 100e-9], [1001000, 50e-9], [1005000, 75e-9], [1006000, 70e-9]]) {
        pt('default', '0xmomReb', { timestamp: t, price_bnb: p, block_number: 1 + Math.floor(t / 1000), log_index: 1 });
    }
    bm('default', '0xmomReb', 1006000, 'snapReb5000');
    pt('default', '0xmomReb', { timestamp: 1006001, price_bnb: 70e-9, block_number: 2000, log_index: 1 });
    bm('default', '0xmomReb', 1006001, 'snapReb5001');
    reg('default', '0xmomRebLow');
    pt('default', '0xmomRebLow', { timestamp: T0 + 1000, price_bnb: 100e-9, block_number: 1, log_index: 1 });
    pt('default', '0xmomRebLow', { timestamp: T0 + 2000, price_bnb: 80e-9, block_number: 2, log_index: 1 });
    pt('default', '0xmomRebLow', { timestamp: T0 + 3000, price_bnb: 60e-9, block_number: 3, log_index: 1 });
    bm('default', '0xmomRebLow', T0 + 3000, 'snapRebLow');

    // max5sRisePct：5s 边界/单调不回退/裁剪后不回退；max10sDropPct：10s 边界/70@11s→30/64→36/慢跌/0
    reg('default', '0xmom5s');
    pt('default', '0xmom5s', { timestamp: T0 + 1000, price_bnb: 0.8e-9, block_number: 1, log_index: 1 });
    pt('default', '0xmom5s', { timestamp: T0 + 6000, price_bnb: 1.1e-9, block_number: 2, log_index: 1 });
    bm('default', '0xmom5s', T0 + 6000, 'snap5s');
    pt('default', '0xmom5s', { timestamp: T0 + 7000, price_bnb: 0.5e-9, block_number: 3, log_index: 1 });
    bm('default', '0xmom5s', T0 + 7000, 'snap5sNoRollback');
    reg('default', '0xmom10s');
    pt('default', '0xmom10s', { timestamp: T0 + 1000, price_bnb: 100e-9, block_number: 1, log_index: 1 });
    pt('default', '0xmom10s', { timestamp: T0 + 11000, price_bnb: 70e-9, block_number: 2, log_index: 1 });
    bm('default', '0xmom10s', T0 + 11000, 'snap10s_30');
    reg('default', '0xmom10s64');
    pt('default', '0xmom10s64', { timestamp: T0 + 1000, price_bnb: 100e-9, block_number: 1, log_index: 1 });
    pt('default', '0xmom10s64', { timestamp: T0 + 11000, price_bnb: 64e-9, block_number: 2, log_index: 1 });
    bm('default', '0xmom10s64', T0 + 11000, 'snap10s_36');
    reg('default', '0xmom10sSlow');
    pt('default', '0xmom10sSlow', { timestamp: T0 + 1000, price_bnb: 100e-9, block_number: 1, log_index: 1 });
    pt('default', '0xmom10sSlow', { timestamp: T0 + 11001, price_bnb: 64e-9, block_number: 2, log_index: 1 });
    bm('default', '0xmom10sSlow', T0 + 11001, 'snap10sSlow0');

    // crashSpeedPctPerSec：窗口高点首达/分母钳 3s/无暴跌 0
    reg('default', '0xmomCrash');
    pt('default', '0xmomCrash', { timestamp: T0 + 1000, price_bnb: 100e-9, block_number: 1, log_index: 1 });
    pt('default', '0xmomCrash', { timestamp: T0 + 11000, price_bnb: 25e-9, block_number: 2, log_index: 1 });
    bm('default', '0xmomCrash', T0 + 11000, 'snapCrash');
    reg('default', '0xmomCrashClamp');
    pt('default', '0xmomCrashClamp', { timestamp: T0 + 1000, price_bnb: 100e-9, block_number: 1, log_index: 1 });
    pt('default', '0xmomCrashClamp', { timestamp: T0 + 2000, price_bnb: 25e-9, block_number: 2, log_index: 1 });
    bm('default', '0xmomCrashClamp', T0 + 2000, 'snapCrashClamp');
    reg('default', '0xmomCrashUp');
    pt('default', '0xmomCrashUp', { timestamp: T0 + 1000, price_bnb: 100e-9, block_number: 1, log_index: 1 });
    pt('default', '0xmomCrashUp', { timestamp: T0 + 2000, price_bnb: 120e-9, block_number: 2, log_index: 1 });
    bm('default', '0xmomCrashUp', T0 + 2000, 'snapCrashUp0');

    // risePct5m/riseVel5m：_positions/_lastPositionKey 最小 {buyTime} 种子 → 37.5/375；无仓 null；样本<8 null
    reg('default', '0xmomRise');
    ops.push({ op: 'patchTokenState', token: '0xmomRise', fields: {
        _positions: new Map([['pos1', { buyTime: T0 + 1000 }]]), _lastPositionKey: 'pos1',
    } });
    const risePrices = [1.0, 0.9, 0.8, 0.85, 0.9, 0.95, 1.0, 1.1];
    for (let i = 0; i < risePrices.length; i++) {
        pt('default', '0xmomRise', { timestamp: T0 + 1000 + i * 1000, price_bnb: risePrices[i] * 1e-8, block_number: 500 + i, log_index: 1 });
    }
    bm('default', '0xmomRise', T0 + 8000, 'snapRiseSeed');
    st('default', '0xmomRise', 'stRiseSeed');
    reg('default', '0xmomRiseNoPos');
    for (let i = 0; i < risePrices.length; i++) {
        pt('default', '0xmomRiseNoPos', { timestamp: T0 + 1000 + i * 1000, price_bnb: risePrices[i] * 1e-8, block_number: 500 + i, log_index: 1 });
    }
    bm('default', '0xmomRiseNoPos', T0 + 8000, 'snapRiseNoPos');
    reg('default', '0xmomRiseFew');
    ops.push({ op: 'patchTokenState', token: '0xmomRiseFew', fields: { _positions: new Map([['p', { buyTime: T0 }]]), _lastPositionKey: 'p' } });
    for (let i = 0; i < 4; i++) pt('default', '0xmomRiseFew', { timestamp: T0 + 1000 + i * 1000, price_bnb: 1e-8, block_number: 600 + i, log_index: 1 });
    bm('default', '0xmomRiseFew', T0 + 5000, 'snapRiseFew');

    // rebound outlier/尘 隔离
    reg('default', '0xmomRebIso');
    const RB0 = T0 + 1000000;
    for (const [t, p, b] of [[0, 100e-9, 0.01], [1000, 50e-9, 0.01], [2000, 999999e-9, 0.01], [5000, 75e-9, 0.01], [6000, 70e-9, 0.01]]) {
        pt('default', '0xmomRebIso', { timestamp: RB0 + t, price_bnb: p, bnb_amount: b, block_number: 700 + Math.floor(t / 1000), log_index: 1 });
    }
    bm('default', '0xmomRebIso', RB0 + 6000, 'snapRebIso');

    // _pruneRelPriceTrend：64 阈值 / 600s / lastPruned；<=64 no-op；_pruneRecentTicks 64/300s 边界
    ops.push({ op: 'newFa', instance: 'prune', config: cfg({ fourmemeWs: { factorParams: {} } }), clockNowMs: T0 + 1000000 });
    reg('prune', '0xmomPrune');
    {
        const nowMs = T0 + 1000000;
        const rel = [];
        for (let i = 0; i < 5; i++) rel.push({ ts: nowMs - 700000 + i * 1000, price: (1 + i * 0.1) * 1e-9, blk: 1 + i });
        for (let i = 0; i < 60; i++) rel.push({ ts: nowMs - 100000 + i * 1000, price: (2 + i * 0.01) * 1e-9, blk: 10 + i });
        ops.push({ op: 'patchTokenState', instance: 'prune', token: '0xmomPrune', fields: { _relPriceTrend: rel, _max5sRisePct: 0.5, _max10sDropPct: 25 } });
        ops.push({ op: 'pruneRelPriceTrend', instance: 'prune', token: '0xmomPrune', now: nowMs, expectId: 'prRel' });
        ops.push({ op: 'getTokenState', instance: 'prune', token: '0xmomPrune', fields: ['_relPriceTrend', '_relPriceTrendLastPruned'], expectId: 'stPruneRel' });
        ops.push({ op: 'buildFactorMap', instance: 'prune', token: '0xmomPrune', now: nowMs, expectId: 'snapPruneKeep' });
        // <=64 no-op
        const rel64 = rel.slice(0, 64);
        ops.push({ op: 'patchTokenState', instance: 'prune', token: '0xmomPrune', fields: { _relPriceTrend: rel64, _relPriceTrendLastPruned: null } });
        ops.push({ op: 'pruneRelPriceTrend', instance: 'prune', token: '0xmomPrune', now: nowMs, expectId: 'prRel64' });
        ops.push({ op: 'getTokenState', instance: 'prune', token: '0xmomPrune', fields: ['_relPriceTrend', '_relPriceTrendLastPruned'], expectId: 'stPruneRel64' });
        // _pruneRecentTicks：65 条，恰 300000 保留 / 300001 删
        const rt = [];
        for (let i = 0; i < 2; i++) rt.push({ ts: nowMs - 300001 + i * 1000, priceBnb: 1e-9, priceReliable: true, ts_skip: true });
        rt.length = 0;
        rt.push({ ts: nowMs - 300001, isBuy: true, bnb: 0.1, priceBnb: 1e-9, priceReliable: true, blockNumber: 1 });
        rt.push({ ts: nowMs - 300000, isBuy: true, bnb: 0.1, priceBnb: 1e-9, priceReliable: true, blockNumber: 2 });
        for (let i = 0; i < 63; i++) rt.push({ ts: nowMs - 299000 + i * 100, isBuy: true, bnb: 0.1, priceBnb: 1e-9, priceReliable: true, blockNumber: 10 + i });
        ops.push({ op: 'patchTokenState', instance: 'prune', token: '0xmomPrune', fields: { _recentTicks: rt } });
        ops.push({ op: 'pruneRecentTicks', instance: 'prune', token: '0xmomPrune', now: nowMs, expectId: 'prRt' });
        ops.push({ op: 'getTokenState', instance: 'prune', token: '0xmomPrune', fields: ['_recentTicks'], expectId: 'stPruneRt' });
    }

    return mkDef('fa-t4b-momentum-001', {
        description: '_relPriceTrend 仅可靠价（outlier/尘/chainLate 不进）；chg3/5/10/30/60/300 边界/断流冻结/空 null；priceMa60SlopePct 窗边界/前窗空/断流冻结/隔离；reboundFromLow5sPct 5000/5001/末即低/低点；max5sRisePct/max10sDropPct 边界/单调不回退/慢跌；crashSpeed 窗高点/分母钳3s/0；risePct5m/riseVel5m patch positions {buyTime} 种子 → 37.5/375 与无仓/样本<8；_pruneRelPriceTrend 64/600s/lastPruned；_pruneRecentTicks 64/300s 边界',
        ops,
        notes: 'rise 种子经 patchTokenState $jsMap _positions {buyTime} + _lastPositionKey；aligned to spec §4.4 #80-#81 / §8.6 Q4；_pruneRelPriceTrend 使用 2×CHG_LONG_TREND_WINDOW_MS=600000ms',
    });
}

/* 14. fa-t4b-priceback-001：锚 API 契约 + 真实 JS buildFactorMap 可达 null/0/1（r3：无 computePriceBackToAlmostLaunch op） */
function buildPriceback001() {
    const ops = [];
    const bm = (inst, token, now, expectId) => ops.push({ op: 'buildFactorMap', instance: inst, token, now, expectId });
    // 默认实例：无锚 null
    ops.push({ op: 'registerToken', token: '0xpb', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'PB' } });
    bm('default', '0xpb', T0 + 1000, 'snapNoAnchor');
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0xnothing', expectId: 'getMissing' });
    ops.push({ op: 'markCheatGateEvaluated', token: null, vsLaunchPct: 60, expectId: 'markNullToken' });
    ops.push({ op: 'markCheatGateEvaluated', token: '', vsLaunchPct: 60, expectId: 'markEmptyToken' });
    ops.push({ op: 'markCheatGateEvaluated', token: '0xPb', vsLaunchPct: NaN, expectId: 'markNaN' });
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0xpb', expectId: 'getAfterNaN' });
    ops.push({ op: 'markCheatGateEvaluated', token: '0xPB', vsLaunchPct: undefined, expectId: 'markUndef' });
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0XPB', expectId: 'getAfterUndef' });
    ops.push({ op: 'markCheatGateEvaluated', token: '0xPb', vsLaunchPct: 60, expectId: 'mark60' });
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0xpb', expectId: 'getLower' });
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0XPB', expectId: 'getUpper' });
    ops.push({ op: 'clearCheatGatePriceAnchor', token: '0XPB', expectId: 'clearUpper' });
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0xpb', expectId: 'getAfterClear' });
    ops.push({ op: 'clearCheatGatePriceAnchor', token: '0xpb', expectId: 'clearAgain' });

    // 大写 token raw lookup miss：mark('0xAbC') 写 lowercase，build raw '0xAbC' 未命中 → null
    ops.push({ op: 'registerToken', token: '0xAbC', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'UP' } });
    ops.push({ op: 'markCheatGateEvaluated', token: '0xAbC', vsLaunchPct: 60, expectId: 'markUpper' });
    bm('default', '0xAbC', T0 + 1000, 'snapUpperMiss');
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0xabc', expectId: 'getUpperStoredLower' });
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0xAbC', expectId: 'getUpperArgLower' });
    ops.push({ op: 'clearCheatGatePriceAnchor', token: '0xAbC', expectId: 'clearUpperTok' });

    // 小写 token + 大写 mark → raw lookup 命中（lowercase state token）→ min 60 → 0
    ops.push({ op: 'registerToken', token: '0xpb67', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'P67' } });
    ops.push({ op: 'markCheatGateEvaluated', token: '0xPB67', vsLaunchPct: 60, expectId: 'mark67' });
    bm('default', '0xpb67', T0 + 1000, 'snapAnchorNoPrice60');
    ops.push({ op: 'markCheatGateEvaluated', token: '0xpb67', vsLaunchPct: 8, expectId: 'mark67low' });
    bm('default', '0xpb67', T0 + 1000, 'snapAnchorNoPrice8');
    ops.push({ op: 'markCheatGateEvaluated', token: '0xpb67', vsLaunchPct: 10, expectId: 'mark67eq10' });
    bm('default', '0xpb67', T0 + 1000, 'snapAnchorNoPrice10');
    ops.push({ op: 'markCheatGateEvaluated', token: '0xpb67', vsLaunchPct: 10.01, expectId: 'mark67gt10' });
    bm('default', '0xpb67', T0 + 1000, 'snapAnchorNoPrice1001');

    // mark(null) + 无可靠价 → min null → priceBack null
    ops.push({ op: 'registerToken', token: '0xpb2', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'PB2' } });
    ops.push({ op: 'markCheatGateEvaluated', token: '0xpb2', vsLaunchPct: null, expectId: 'markNullVs' });
    bm('default', '0xpb2', T0 + 1000, 'snapMarkNullNoPrice');
    ops.push({ op: 'getCheatGatePriceAnchor', token: '0xpb2', expectId: 'getMarkNull' });

    // 清锚 → null
    ops.push({ op: 'registerToken', token: '0xpb3', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'PB3' } });
    ops.push({ op: 'markCheatGateEvaluated', token: '0xpb3', vsLaunchPct: 60, expectId: 'markPB3' });
    ops.push({ op: 'clearCheatGatePriceAnchor', token: '0xpb3', expectId: 'clearPB3' });
    bm('default', '0xpb3', T0 + 1000, 'snapCleared');

    // 空态无锚默认 null（与 default-001 一致）
    ops.push({ op: 'registerToken', token: '0xpbEmpty', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'PBE' } });
    bm('default', '0xpbEmpty', T0 + 60000, 'snapEmpty');

    return mkDef('fa-t4b-priceback-001', {
        description: '锚 API 契约（mark/get/clear、lowercase 写/get、!token→false、mark(null/NaN/undefined)→minVsLaunch null、大小写命中、清锚） + 真实 JS buildFactorMap 可达用例（无锚 null、大写 token raw lookup miss null、mark(null)+无可靠价 null、清锚 null、锚 min 60/8/10/10.01 无现价出 0/1/1/0）',
        ops,
        notes: 'r3 §8.1/§5.15：不定义 JS 不存在的 computePriceBackToAlmostLaunch oracle op；helper 0/1 真值表归 Rust 单测；完整 build 级 vs=NaN/currentVsLaunchPct 接线归 T4h fa-t4h-cheat-anchor-001',
    });
}

/* 15. fa-t4b-params-001：T4b 相关 factorParams 覆盖/默认合并/负阈值域 */
function buildParams001() {
    const ops = [];
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'P' } });
    const pt = (inst, token, o) => ops.push({
        op: 'processTick', instance: inst,
        tick: tick(token, walletNull({ price_bnb: 1e-9, bnb_amount: 0.01, price_usd: 0.005, tx_hash: '0xpm' + ops.length, ...o })),
        opts: { emitFactors: false },
    });
    const bm = (inst, token, now, expectId) => ops.push({ op: 'buildFactorMap', instance: inst, token, now, expectId });

    // 缺省（空 factorParams）与 null factorParams 合并一致
    ops.push({ op: 'getInstanceState', expectId: 'instDefault' }); // 初始 default 实例
    ops.push({ op: 'newFa', instance: 'pnull', config: cfg({ fourmemeWs: { factorParams: null } }), clockNowMs: T0 + 60000 });
    ops.push({ op: 'getInstanceState', instance: 'pnull', expectId: 'instNullCfg' });

    // 自定义全量覆盖
    const customFp = {
        activityWinMs: 5000, activityWinLongMs: 120000, quietThresholdMs: 15000,
        quietExitActiveWinMs: 60000, quietExitTailWinMs: 30000, firstBigBuyerMinBnb: 0.1,
        substantialTickBnb: 0.5, netBuyWinBlocks: 5, netBuyWinTrades: 3, netBuyWinLongTrades: 10,
        crashSpeedWindowMs: 5000, crashSpeedMinDtMs: 1000, riseMinTicks: 3, riseMinElapsedMin: 0.5,
    };
    ops.push({ op: 'newFa', instance: 'pcustom', config: cfg({ fourmemeWs: { factorParams: customFp } }), clockNowMs: T0 + 31000 });
    reg('pcustom', '0xpCustom');
    const trigTs = T0 + 21000;
    ops.push({ op: 'patchTokenState', instance: 'pcustom', token: '0xpCustom', fields: {
        lastTickAt: trigTs - 15000, // gap 恰 15000 触发 quiet；hi=trig-15s
        _firstBigBuyer: { wallet: '0xb', tokens: 100 },
        _walletNetTokens: new Map([['0xb', 50], ['0xc', 10]]),
        _walletEvents: [
            { ts: trigTs - 45000, w: '0xa', buy: true, bnb: 0.15 }, // 活跃窗内(60s)、尾窗外(30s)；0.15>=0.1 计 big
            { ts: trigTs - 20000, w: '0xc', buy: true, bnb: 0.08 }, // 活跃窗+尾窗内（<=hi=trig-15s）；<0.1
        ],
        _positions: new Map([['pos', { buyTime: T0 + 1000 }]]), _lastPositionKey: 'pos',
    } });
    // 触发 quiet（gap 20000 >= 15000）wallet-null tick；价 5e-9 buy 0.1
    pt('pcustom', '0xpCustom', { timestamp: trigTs, price_bnb: 5.0e-9, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    bm('pcustom', '0xpCustom', T0 + 31000, 'snapCustom');
    ops.push({ op: 'getTokenState', instance: 'pcustom', token: '0xpCustom', fields: ['_quietExitSnap', '_quietSpanMs', '_quietSurgeStartTs', 'lastSubstantialTickAt', '_recentCumBnb', '_recentCumStartTs'], expectId: 'stCustom' });

    // pNet：netBuyWinTrades=3/Long=10/Blocks=5
    ops.push({ op: 'newFa', instance: 'pnet', config: cfg({ fourmemeWs: { factorParams: { netBuyWinTrades: 3, netBuyWinLongTrades: 10, netBuyWinBlocks: 5 } } }), clockNowMs: T0 + 100000 });
    reg('pnet', '0xpNet');
    for (let i = 0; i < 12; i++) {
        pt('pnet', '0xpNet', {
            timestamp: T0 + 1000 + i * 1000, trade_type: i % 3 === 2 ? 'sell' : 'buy', bnb_amount: 0.1 + i * 0.01,
            block_number: i < 5 ? 100 + i : 110 + (i % 4), log_index: i + 1,
        });
    }
    bm('pnet', '0xpNet', T0 + 20000, 'snapNet');

    // pCrash：crashSpeedWindowMs=5000 / crashSpeedMinDtMs=1000
    ops.push({ op: 'newFa', instance: 'pcrash', config: cfg({ fourmemeWs: { factorParams: { crashSpeedWindowMs: 5000, crashSpeedMinDtMs: 1000 } } }), clockNowMs: T0 + 5000 });
    reg('pcrash', '0xpCrash');
    pt('pcrash', '0xpCrash', { timestamp: T0 + 1000, price_bnb: 100e-9, block_number: 1, log_index: 1 });
    pt('pcrash', '0xpCrash', { timestamp: T0 + 2000, price_bnb: 25e-9, block_number: 2, log_index: 1 });
    bm('pcrash', '0xpCrash', T0 + 2000, 'snapCrashParam');

    // pRise：riseMinTicks=3 / riseMinElapsedMin=0.5
    ops.push({ op: 'newFa', instance: 'prise', config: cfg({ fourmemeWs: { factorParams: { riseMinTicks: 3, riseMinElapsedMin: 0.5 } } }), clockNowMs: T0 + 4000 });
    reg('prise', '0xpRise');
    ops.push({ op: 'patchTokenState', instance: 'prise', token: '0xpRise', fields: { _positions: new Map([['p', { buyTime: T0 + 1000 }]]), _lastPositionKey: 'p' } });
    pt('prise', '0xpRise', { timestamp: T0 + 1000, price_bnb: 1.0e-8, block_number: 1, log_index: 1 });
    pt('prise', '0xpRise', { timestamp: T0 + 2000, price_bnb: 0.8e-8, block_number: 2, log_index: 1 });
    pt('prise', '0xpRise', { timestamp: T0 + 3000, price_bnb: 1.0e-8, block_number: 3, log_index: 1 });
    bm('prise', '0xpRise', T0 + 3000, 'snapRiseParam');

    // pActivity：activityWinMs=2000 / activityWinLongMs=120000
    ops.push({ op: 'newFa', instance: 'pact', config: cfg({ fourmemeWs: { factorParams: { activityWinMs: 2000, activityWinLongMs: 120000 } } }), clockNowMs: T0 + 120000 });
    reg('pact', '0xpAct');
    pt('pact', '0xpAct', { timestamp: T0 + 120000 - 2001, bnb_amount: 0.2, block_number: 1, log_index: 1 });
    pt('pact', '0xpAct', { timestamp: T0 + 120000 - 2000, bnb_amount: 0.3, block_number: 2, log_index: 1 });
    pt('pact', '0xpAct', { timestamp: T0 + 120000 - 1000, bnb_amount: 0.1, block_number: 3, log_index: 1 });
    bm('pact', '0xpAct', T0 + 120000, 'snapActParam');

    // pSub：substantialTickBnb=0.5 经 factorParams 注入
    ops.push({ op: 'newFa', instance: 'psub', config: cfg({ fourmemeWs: { factorParams: { substantialTickBnb: 0.5 } } }), clockNowMs: T0 + 3000 });
    reg('psub', '0xpSub');
    pt('psub', '0xpSub', { timestamp: T0 + 1000, bnb_amount: 0.3, block_number: 1, log_index: 1 });
    pt('psub', '0xpSub', { timestamp: T0 + 2000, bnb_amount: 0.3, block_number: 2, log_index: 1 });
    bm('psub', '0xpSub', T0 + 3000, 'snapSubParam');
    ops.push({ op: 'getTokenState', instance: 'psub', token: '0xpSub', fields: ['lastSubstantialTickAt', '_recentCumBnb'], expectId: 'stSubParam' });

    // pNeg：随机/参数域含 quietThresholdMs<=0 负 gap quirk
    ops.push({ op: 'newFa', instance: 'pneg', config: cfg({ fourmemeWs: { factorParams: { quietThresholdMs: -10000, quietExitActiveWinMs: 60000, quietExitTailWinMs: 30000, firstBigBuyerMinBnb: 0.1 } } }), clockNowMs: T0 + 100000 });
    reg('pneg', '0xpNeg');
    ops.push({ op: 'patchTokenState', instance: 'pneg', token: '0xpNeg', fields: {
        _walletEvents: [{ ts: T0 + 94000, w: '0xa', buy: true, bnb: 0.15 }, { ts: T0 + 99000, w: '0xb', buy: true, bnb: 0.08 }],
    } });
    pt('pneg', '0xpNeg', { timestamp: T0 + 100000, price_bnb: 4.9e-9, bnb_amount: 0.1, block_number: 100, log_index: 1 });
    pt('pneg', '0xpNeg', { timestamp: T0 + 95000, price_bnb: 5.0e-9, bnb_amount: 0.2, block_number: 99, log_index: 2 });
    bm('pneg', '0xpNeg', T0 + 100000, 'snapNegQuirk');

    return mkDef('fa-t4b-params-001', {
        description: '全 T4b 相关 factorParams 覆盖（activityWinMs/LongMs、quietThresholdMs、quietExitActive/TailWinMs、firstBigBuyerMinBnb、substantialTickBnb、netBuyWinBlocks/Trades/LongTrades、crashSpeedWindowMs/MinDtMs、riseMinTicks/riseMinElapsedMin）；缺省/部分/null 合并；quietThresholdMs<=0 负 gap quirk',
        ops,
        notes: 'factorParams 采用 Object.assign(FACTOR_PARAM_DEFAULTS, config.factorParams||{})；Custom 场景 firstBigBuyerMinBnb=0.1 让 0.15 计入 big、quietExit 窗口 60s/30s 与默认 600s/180s 区分；负阈值按 §4.2 #38 quirk 录期望',
    });
}

/* 16. fa-t4b-defer-order-001：固定 seed 流 直推/同序 defer/乱序 defer/交错 apply + 事件旧 ts now + quietExit 臂差 */
function buildDeferOrder001() {
    const now = T0 + 120000;
    const ops = [];
    const fp = { quietThresholdMs: 1000000000, netBuyWinTrades: 3, netBuyWinLongTrades: 6, activityWinMs: 10000, activityWinLongMs: 60000 };
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'DO' } });
    const seedRand = 20261224;
    const R = mulberry32(seedRand);
    const wallets = ['0xwA', '0xwB', '0xwC', '0xwD', '0xwE', '0xwF', null];
    const routers = ['0xdev', ROUTER_GMGN, ROUTER_OTHER1, '0xnormal'];
    const stream = [];
    let ts = T0 + 1000, bn = 100, li = 0, price = 1e-9;
    const Tq = T0 + 110000;
    for (let i = 0; i < 12; i++) {
        let t = i < 10 ? T0 + 1000 + i * 8000 : Tq;
        if (i < 10) t = Math.min(t, T0 + 90000);
        price = price * (0.92 + R() * 0.16);
        const buy = R() < 0.6;
        const w = i === 5 ? null : wallets[Math.floor(R() * (wallets.length - 1))];
        const trader = routers[Math.floor(R() * routers.length)];
        const bnb = i === 8 ? 0.0005 : (0.02 + R() * 0.5); // i8 尘
        const blockNumber = i >= 10 ? null : (i === 6 ? bn - 1 : bn++); // i6 chainLate-ish
        stream.push(tick('TOKEN', {
            timestamp: t, trade_type: buy ? 'buy' : 'sell', bnb_amount: bnb, price_bnb: price,
            token_amount: Math.max(1, Math.floor(bnb / Math.max(price, 1e-12))),
            sender_address: w, trader_address: w ? w + 't' : trader,
            block_number: blockNumber, log_index: i >= 10 ? null : ++li,
            tx_hash: '0xdo' + i, price_usd: 0.005,
        }));
    }
    // 末两笔同 ts 无坐标：直推 [.., sell, buy] → 后入环 buy 胜；乱序 apply 反序 → sell 胜
    stream[10].trade_type = 'sell'; stream[10].bnb_amount = 0.07;
    stream[11].trade_type = 'buy'; stream[10].sender_address = '0xwZ'; stream[10].trader_address = '0xwZ';
    stream[11].sender_address = '0xwY'; stream[11].trader_address = '0xwY';

    const tokens = { direct: '0xdoDirect', same: '0xdoSame', shuf: '0xdoShuf', inter: '0xdoInter' };
    const cfgDo = cfg({ fourmemeWs: { factorParams: fp } });

    // 直推臂
    reg('default', tokens.direct);
    for (const t of stream) ops.push({ op: 'processTick', tick: { ...t, token_address: tokens.direct }, opts: { emitFactors: false } });
    ops.push({ op: 'buildFactorMap', token: tokens.direct, now, expectId: 'snapDirect' });
    ops.push({ op: 'getTokenState', token: tokens.direct, fields: ['_activityEvents', '_blkFlow', '_relPriceTrend', '_quietExitSnap'], expectId: 'stDirect' });

    // 同序 defer + apply
    ops.push({ op: 'newFa', instance: 'same', config: cfgDo, clockNowMs: now });
    reg('same', tokens.same);
    for (const t of stream) ops.push({ op: 'processTick', instance: 'same', tick: { ...t, token_address: tokens.same }, opts: { deferWallet: true, emitFactors: false } });
    for (const t of stream) ops.push({ op: 'applyWalletTick', instance: 'same', tick: { ...t, token_address: tokens.same }, opts: { emitFactors: false } });
    ops.push({ op: 'buildFactorMap', instance: 'same', token: tokens.same, now, expectId: 'snapSame' });
    ops.push({ op: 'getTokenState', instance: 'same', token: tokens.same, fields: ['_activityEvents', '_blkFlow', '_relPriceTrend', '_quietExitSnap'], expectId: 'stSame' });

    // 乱序 defer apply（反序）
    ops.push({ op: 'newFa', instance: 'shuf', config: cfgDo, clockNowMs: now });
    reg('shuf', tokens.shuf);
    for (const t of stream) ops.push({ op: 'processTick', instance: 'shuf', tick: { ...t, token_address: tokens.shuf }, opts: { deferWallet: true, emitFactors: false } });
    for (let i = stream.length - 1; i >= 0; i--) ops.push({ op: 'applyWalletTick', instance: 'shuf', tick: { ...stream[i], token_address: tokens.shuf }, opts: { emitFactors: false } });
    ops.push({ op: 'buildFactorMap', instance: 'shuf', token: tokens.shuf, now, expectId: 'snapShuf' });
    ops.push({ op: 'getTokenState', instance: 'shuf', token: tokens.shuf, fields: ['_activityEvents', '_blkFlow', '_relPriceTrend', '_quietExitSnap'], expectId: 'stShuf' });

    // 交错 apply（每 tick process 后立即 apply）
    ops.push({ op: 'newFa', instance: 'inter', config: cfgDo, clockNowMs: now });
    reg('inter', tokens.inter);
    for (const t of stream) {
        const tk = { ...t, token_address: tokens.inter };
        ops.push({ op: 'processTick', instance: 'inter', tick: tk, opts: { deferWallet: true, emitFactors: false } });
        ops.push({ op: 'applyWalletTick', instance: 'inter', tick: tk, opts: { emitFactors: false } });
    }
    ops.push({ op: 'buildFactorMap', instance: 'inter', token: tokens.inter, now, expectId: 'snapInterleaved' });

    // 事件旧 ts now 对比：3 tick defer 双 emit + 乱序 apply
    ops.push({ op: 'newFa', instance: 'ev', config: cfgDo, clockNowMs: now });
    reg('ev', '0xdoEv');
    const evTicks = [
        tick('0xdoEv', { timestamp: T0 + 1000, trade_type: 'buy', bnb_amount: 0.1, price_bnb: 1e-9, block_number: 100, log_index: 1, sender_address: '0xe1', trader_address: '0xe1', tx_hash: '0xev1' }),
        tick('0xdoEv', { timestamp: T0 + 5000, trade_type: 'sell', bnb_amount: 0.2, price_bnb: 1.1e-9, block_number: 101, log_index: 1, sender_address: '0xe2', trader_address: '0xe2', tx_hash: '0xev2' }),
        tick('0xdoEv', { timestamp: T0 + 9000, trade_type: 'buy', bnb_amount: 0.3, price_bnb: 1.2e-9, block_number: 102, log_index: 1, sender_address: '0xe3', trader_address: '0xe3', tx_hash: '0xev3' }),
    ];
    for (const t of evTicks) ops.push({ op: 'processTick', instance: 'ev', tick: t, opts: { deferWallet: true, emitFactors: true } });
    for (const i of [2, 0, 1]) ops.push({ op: 'applyWalletTick', instance: 'ev', tick: evTicks[i], opts: { emitFactors: true } });
    ops.push({ op: 'buildFactorMap', instance: 'ev', token: '0xdoEv', now, expectId: 'snapEv' });

    // quietExit 臂差（T4b 安全时序）：wallet-null 流 + 种子；直推 vs defer-all 分别录
    const qTs = T0 + 75000;
    const seedEv = [
        { ts: T0 + 1000, w: '0big', buy: true, bnb: 0.5 },
        { ts: T0 + 2000, w: '0small', buy: true, bnb: 0.1 },
        { ts: T0 + 3000, w: '0small', buy: false, bnb: 0.05 },
        { ts: T0 + 4000, w: '0big', buy: false, bnb: 0.1 },
    ];
    const cfgQ = cfg({ fourmemeWs: { factorParams: { quietThresholdMs: 20000, netBuyWinTrades: 3, netBuyWinLongTrades: 6 } } });
    ops.push({ op: 'newFa', instance: 'qDirect', config: cfgQ, clockNowMs: now });
    reg('qDirect', '0xdoQDirect');
    ops.push({ op: 'patchTokenState', instance: 'qDirect', token: '0xdoQDirect', fields: {
        lastTickAt: T0 + 4000, _walletEvents: seedEv,
        _firstBigBuyer: { wallet: '0big', tokens: 800000 }, _walletNetTokens: new Map([['0big', 640000]]),
    } });
    ops.push({ op: 'processTick', instance: 'qDirect', tick: tick('0xdoQDirect', walletNull({ timestamp: qTs, trade_type: 'buy', bnb_amount: 0.45, price_bnb: 5e-9, block_number: 110, log_index: 1, tx_hash: '0xqD' })), opts: { emitFactors: false } });
    ops.push({ op: 'buildFactorMap', instance: 'qDirect', token: '0xdoQDirect', now: T0 + 76000, expectId: 'snapQDirect' });

    ops.push({ op: 'newFa', instance: 'qDef', config: cfgQ, clockNowMs: now });
    reg('qDef', '0xdoQDef');
    const qTicks = [
        [T0 + 1000, 'buy', 0.5, 5.00e-9, '0big', 100],
        [T0 + 2000, 'buy', 0.1, 5.05e-9, '0small', 101],
        [T0 + 3000, 'sell', 0.05, 5.04e-9, '0small', 102],
        [T0 + 4000, 'sell', 0.1, 5.03e-9, '0big', 103],
        [qTs, 'buy', 0.45, 5.00e-9, '0new', 104],
    ].map((r, i) => tick('0xdoQDef', {
        timestamp: r[0], trade_type: r[1], bnb_amount: r[2], price_bnb: r[3],
        sender_address: r[4], trader_address: r[4], token_amount: 1000, block_number: r[5], log_index: i + 1, tx_hash: '0xqF' + i,
    }));
    for (const t of qTicks) ops.push({ op: 'processTick', instance: 'qDef', tick: t, opts: { deferWallet: true, emitFactors: false } });
    for (const t of qTicks) ops.push({ op: 'applyWalletTick', instance: 'qDef', tick: t, opts: { emitFactors: false } });
    ops.push({ op: 'buildFactorMap', instance: 'qDef', token: '0xdoQDef', now: T0 + 76000, expectId: 'snapQDef' });

    return mkDef('fa-t4b-defer-order-001', {
        description: '固定 seed tick 流四种时序（直推/defer 全跑同序 apply/defer 全跑乱序 apply/每 tick process+apply）：a/b/c 三类按 §2.5 单类表逐臂录 JS 期望；含 tradesNetBuy 尾窗到达序差、无坐标 anchor 后入环胜、quietExit 五键直推 vs defer-all 差；另 3 tick defer 双 emit 验证旧 tick.timestamp as-of now',
        ops,
        config: cfgDo,
        seed: seedRand,
        pathDependent: true,
        pathDependence: {
            classes: PATH_CLASSES,
            note: '§2.5 单类表 (c)>(b)>(a)：tradesNetBuy* 归 (c)1 逐臂不同；anchorTickIsBuy/buyTickBnb 无坐标归 (c)3；quietExit 五键归 (c)2 直推 vs defer-all 不同；a 类跨臂相等、b 类容差 1e-9',
        },
        notes: '主臂 quietThresholdMs=1e9（不触发 quiet，规避 T4a/T4b 未实现的 T4f 写点）；quietExit 臂用 wallet-null tick + patchTokenState 种子保证 T4b 独立可对拍；defer events 臂同 tick 触发 2 条事件（价格段/钱包段），乱序 apply 时以各自旧 tick.timestamp 作 as-of now',
    });
}

/* 17. fa-t4b-emit-errors-001：emit off / applyWalletTick 无 state 抛错 / 无效 tick */
function buildEmitErrors001() {
    const ops = [
        { op: 'registerToken', token: '0xee', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'EE' } },
        { op: 'processTick', tick: tick('0xee', { timestamp: T0 + 1000, bnb_amount: 0.1, price_bnb: 1e-9, block_number: 100, log_index: 1, sender_address: '0xa', trader_address: '0xa', tx_hash: '0xee1' }), opts: { emitFactors: false }, expectId: 'ptOff' },
        { op: 'processTick', tick: tick('0xee', { timestamp: T0 + 2000, trade_type: 'sell', bnb_amount: 0.05, price_bnb: 1e-9, block_number: 101, log_index: 1, sender_address: '0xb', trader_address: '0xb', tx_hash: '0xee2' }), opts: { deferWallet: true, emitFactors: false }, expectId: 'ptDefOff' },
        { op: 'applyWalletTick', tick: tick('0xee', { timestamp: T0 + 2000, trade_type: 'sell', bnb_amount: 0.05, price_bnb: 1e-9, block_number: 101, log_index: 1, sender_address: '0xb', trader_address: '0xb', tx_hash: '0xee2' }), opts: { emitFactors: false }, expectId: 'awOff' },
        { op: 'getStats', expectId: 'statsBefore' },
        { op: 'applyWalletTick', tick: tick('0xmissing', { timestamp: T0 + 3000, tx_hash: '0xee3' }), expectId: 'awThrow' },
        { op: 'processTick', tick: tick('', { timestamp: T0 + 3000, tx_hash: '0xee4' }), opts: { emitFactors: false }, expectId: 'ptBadToken' },
        { op: 'processTick', tick: tick('0xee', { timestamp: 0, tx_hash: '0xee5' }), opts: { emitFactors: false }, expectId: 'ptBadTs' },
        { op: 'getStats', expectId: 'stats' },
        { op: 'buildFactorMap', token: '0xee', now: T0 + 5000, expectId: 'snapAfterOff' },
    ];
    return mkDef('fa-t4b-emit-errors-001', {
        description: 'emitFactors:false 不构建不 emit（无 events，processTick/applyWalletTick 返回 factors null）；applyWalletTick 无 state 抛 T4a 文案且不增 walletDeferredApplied；无效 token/timestamp 返回 null；status 键缺席；T4b 键在 off 后 build 正常',
        ops,
        eventsExpectCount: 0,
        notes: 'eventsExpectCount 显式 0（awThrow 的 tick 合法但缺 state 抛错不 emit）；getStats 无 walletDeferredApplied 键 = 未见字段缺席语义',
    });
}


/* 18. fa-t4b-random-001..003：确定性 PRNG 流（200-220 tick） */
function genRandomStream(seed, n, opts) {
    const R = mulberry32(seed);
    const {
        walletNullOnly = false, quietGap = false, longGap = false,
        routerMix = true, noQuiet = true,
    } = opts || {};
    const wallets = ['0xrA', '0xrB', '0xrC', '0xrD', '0xrE', '0xrF', '0xrG', '0xrH', '0xrI', '0xrJ'];
    const routers = [ROUTER_GMGN, ROUTER_OTHER1, ROUTER_OTHER2, '0x9e698d361bb2375bd335dad156accbbad45bf364', '0xdev', '0xnormal'];
    const out = [];
    let ts = T0 + 1000;
    let bn = 1000;
    let li = 0;
    let price = 100e-9;
    for (let i = 0; i < n; i++) {
        let dt = 150 + Math.floor(R() * 700);
        if (quietGap && i > 0 && i % 37 === 0) dt += 32000 + Math.floor(R() * 20000);
        if (longGap && i === Math.floor(n * 0.55)) dt += 305000;
        if (quietGap && i % 23 === 0 && i > 0) dt = -Math.floor(R() * 3000); // 负 gap（负阈值 quirk）
        ts += dt;
        const prevBn = bn;
        const blockDrop = i % 29 === 0 && i > 0;
        const bnStep = Math.floor(R() * 3);
        if (blockDrop) bn = Math.max(1, bn - 3);
        else bn += bnStep;
        li += 1 + Math.floor(R() * 3);
        const missingBlock = i % 19 === 0;
        const missingLi = i % 17 === 0;
        price *= 0.88 + R() * 0.26;
        if (price < 2e-11) price = 2e-11;
        if (price > 5e-7) price = 5e-7;
        let pB = price;
        const rp = R();
        if (rp < 0.03) pB = price * 6000; // outlier
        else if (rp < 0.05) pB = 0;
        else if (rp < 0.06) pB = null;
        let bnb = 0.003 + R() * 0.4;
        const rb = R();
        if (rb < 0.08) bnb = 0.0004 + R() * 0.0012; // 尘
        else if (rb < 0.11) bnb = 0;
        else if (rb < 0.14) bnb = -(0.001 + R() * 0.05);
        else if (rb < 0.16) bnb = NaN;
        const isBuy = R() < 0.62;
        let sender = null, trader = null;
        if (!walletNullOnly) {
            const w = R() < 0.08 ? null : wallets[Math.floor(R() * wallets.length)];
            sender = w;
            if (routerMix && R() < 0.24) trader = routers[Math.floor(R() * routers.length)];
            else trader = w ? w + 't' : (R() < 0.5 ? null : routers[Math.floor(R() * routers.length)]);
            if (w === null && R() < 0.3) sender = null; // wallet null via both null
            if (sender === null && R() < 0.5) trader = null;
        }
        if (!opts.keepCoords && (missingBlock || missingLi)) {
            // 保留 block 时仍可缺 li；两坐标全缺仅在有同秒候选时影响 anchor
        }
        const tk = tick('TOKEN', {
            timestamp: ts, trade_type: isBuy ? 'buy' : 'sell', bnb_amount: bnb,
            price_bnb: pB === null ? null : pB, price_usd: pB ? pB * 600 : 0,
            token_amount: bnb > 0 && pB > 0 ? Math.max(1, bnb / pB) : 0,
            sender_address: sender, trader_address: trader,
            block_number: missingBlock ? null : bn,
            log_index: missingLi ? null : li,
            tx_hash: '0xrnd' + i,
        });
        out.push(tk);
    }
    return { ticks: out, info: { startBn: 1000, endBn: bn, endTs: ts } };
}

function buildRandomFixture(index, seed, opts) {
    const n = opts.n || 200;
    const { ticks: stream, info } = genRandomStream(seed, n, opts.streamOpts);
    const fp = opts.factorParams;
    const ops = [];
    const cfgR = cfg({ fourmemeWs: { factorParams: fp } });
    const tokDirect = '0xrndD' + index;
    const tokShuf = '0xrndS' + index;
    const reg = (inst, token) => ops.push({ op: 'registerToken', instance: inst, token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'R' + index } });
    const toArm = (t, token) => ({ ...t, token_address: token });
    const nowEnd = info.endTs + 1000;

    // 种子 patch（positions / walletEvents / firstBigBuyer / walletNetTokens）
    const seedFields = opts.seedFields || null;
    // 直推臂（default 实例）
    reg('default', tokDirect);
    if (seedFields) ops.push({ op: 'patchTokenState', token: tokDirect, fields: seedFields });
    const checkpoints = opts.checkpoints || [];
    for (let i = 0; i < stream.length; i++) {
        ops.push({ op: 'processTick', tick: toArm(stream[i], tokDirect), opts: { emitFactors: false } });
        if (checkpoints.includes(i + 1)) {
            ops.push({ op: 'buildFactorMap', token: tokDirect, now: stream[i].timestamp + 1000, expectId: 'direct_' + (i + 1) });
        }
    }
    ops.push({ op: 'buildFactorMap', token: tokDirect, now: nowEnd, expectId: 'directFinal' });
    ops.push({ op: 'getTokenState', token: tokDirect, fields: opts.stateFields, expectId: 'stDirect' });

    // 乱序 defer 臂
    ops.push({ op: 'newFa', instance: 'rshuf', config: cfgR, clockNowMs: nowEnd });
    reg('rshuf', tokShuf);
    if (seedFields) ops.push({ op: 'patchTokenState', instance: 'rshuf', token: tokShuf, fields: seedFields });
    for (const t of stream) {
        ops.push({ op: 'processTick', instance: 'rshuf', tick: toArm(t, tokShuf), opts: { deferWallet: true, emitFactors: false } });
    }
    // 逆序 apply
    for (let i = stream.length - 1; i >= 0; i--) {
        ops.push({ op: 'applyWalletTick', instance: 'rshuf', tick: toArm(stream[i], tokShuf), opts: { emitFactors: false } });
    }
    ops.push({ op: 'buildFactorMap', instance: 'rshuf', token: tokShuf, now: nowEnd, expectId: 'shufFinal' });
    ops.push({ op: 'getTokenState', instance: 'rshuf', token: tokShuf, fields: opts.stateFields, expectId: 'stShuf' });

    return mkDef('fa-t4b-random-00' + index, {
        description: `确定性 PRNG ${n} tick 流（seed=${seed}）：直推 vs 乱序 defer，含 chainLate/outlier/尘/缺 block·li/0·负·NaN bnb/随机 factorParams；每检查点投影 ${T4B_KEYS.length} 键全量`,
        ops,
        config: cfgR,
        seed,
        pathDependent: true,
        pathDependence: {
            classes: PATH_CLASSES,
            note: '随机长流按 (c)>(b)>(a)：c 类逐臂录 JS 期望（tradesNetBuy* 尾窗/quietExit 五键/无坐标 anchor/tradedBlkWin 裁剪/priceBack）；b 类容差 1e-9；a 类一致',
        },
        notes: opts.notes,
    });
}

function buildRandom001() {
    const seed = 20261224;
    const stateFields = ['_blkFlowMax', '_max5sRisePct', '_max10sDropPct', '_maxBlockDropPct', '_maxBlockRisePct', '_quietExitSnap', '_quietSpanMs', '_burstStallMs', 'totalRouterBuyBnb', 'gmgnRouterBuyBnb', '_positions', '_lastPositionKey'];
    return buildRandomFixture(1, seed, {
        n: 200,
        factorParams: {
            activityWinMs: 8000, activityWinLongMs: 180000, quietThresholdMs: 1000000000,
            quietExitActiveWinMs: 600000, quietExitTailWinMs: 180000, firstBigBuyerMinBnb: 0.3,
            substantialTickBnb: 0.05, netBuyWinBlocks: 10, netBuyWinTrades: 12, netBuyWinLongTrades: 40,
            crashSpeedWindowMs: 8000, crashSpeedMinDtMs: 2000, riseMinTicks: 5, riseMinElapsedMin: 0.2,
        },
        streamOpts: { walletNullOnly: false, quietGap: false, longGap: true, routerMix: true },
        seedFields: {
            _positions: new Map([['posR', { buyTime: T0 + 1000 }]]), _lastPositionKey: 'posR',
        },
        checkpoints: [60, 120, 200],
        stateFields,
        notes: '实钱包流；quietThresholdMs=1e9 防 quiet 触发（规避 T4a/T4b 未实现的 T4f 写点）；patch positions {buyTime} 验 risePct5m/riseVel5m；240s 级长 gap 触发 secSinceLastLongTickGap 与 _pruneRecentTicks',
    });
}

function buildRandom002() {
    const seed = 20261225;
    const stateFields = ['_quietExitSnap', '_quietExitPriceBnb', '_quietSpanMs', '_quietSurgeStartTs', '_quietSurgeBuyBnb', '_quietSurgeSellBnb', '_burstStallMs', '_burstWaveBuyBnb', '_burstWaveBuyN', '_burstWaveSellBnb', '_max5sRisePct', '_max10sDropPct'];
    const seedFields = {
        _walletEvents: [
            { ts: T0 + 500, w: '0xbig', buy: true, bnb: 0.35 },
            { ts: T0 + 1500, w: '0xsmall', buy: true, bnb: 0.12 },
            { ts: T0 + 2500, w: '0xsmall', buy: false, bnb: 0.08 },
            { ts: T0 + 3500, w: '0xfoll', buy: true, bnb: 0.22 },
            { ts: T0 + 4000, w: '0xbig', buy: false, bnb: 0.1 },
        ],
        _firstBigBuyer: { wallet: '0xbig', tokens: 1000 },
        _walletNetTokens: new Map([['0xbig', 600], ['0xsmall', 50]]),
    };
    return buildRandomFixture(2, seed, {
        n: 200,
        factorParams: {
            activityWinMs: 10000, activityWinLongMs: 300000, quietThresholdMs: -5000,
            quietExitActiveWinMs: 600000, quietExitTailWinMs: 180000, firstBigBuyerMinBnb: 0.2,
            substantialTickBnb: 0.02, netBuyWinBlocks: 8, netBuyWinTrades: 5, netBuyWinLongTrades: 15,
            crashSpeedWindowMs: 10000, crashSpeedMinDtMs: 1500, riseMinTicks: 4, riseMinElapsedMin: 0.25,
        },
        streamOpts: { walletNullOnly: true, quietGap: true, longGap: false, routerMix: false },
        seedFields,
        checkpoints: [100, 200],
        stateFields,
        notes: '全 wallet-null 流 + quietThresholdMs=-5000 负阈值 quirk（负 gap 可触发 quiet；_quietExitSnap 由 patchTokenState 种子 _walletEvents/_firstBigBuyer/_walletNetTokens 定格，不依赖 T4f 写点）；随机含负/零/NaN bnb 与 32-52s burst 长 gap',
    });
}

function buildRandom003() {
    const seed = 20261226;
    const stateFields = ['_blkFlowMax', '_max5sRisePct', '_max10sDropPct', '_maxBlockDropPct', '_maxBlockRisePct', '_recentTicks', '_relPriceTrendLastPruned', '_quietExitSnap', '_quietSpanMs', '_burstStallMs', '_lastLongTickGapEndAt', '_lastTickGapBlocks', '_positions', '_lastPositionKey'];
    return buildRandomFixture(3, seed, {
        n: 220,
        factorParams: {
            activityWinMs: 6000, activityWinLongMs: 240000, quietThresholdMs: 7200000,
            quietExitActiveWinMs: 300000, quietExitTailWinMs: 90000, firstBigBuyerMinBnb: 0.25,
            substantialTickBnb: 0.03, netBuyWinBlocks: 12, netBuyWinTrades: 8, netBuyWinLongTrades: 30,
            crashSpeedWindowMs: 12000, crashSpeedMinDtMs: 2500, riseMinTicks: 6, riseMinElapsedMin: 0.3,
        },
        streamOpts: { walletNullOnly: false, quietGap: false, longGap: true, routerMix: true },
        seedFields: {
            _positions: new Map([['posR3', { buyTime: T0 + 1000 }]]), _lastPositionKey: 'posR3',
        },
        checkpoints: [80, 160, 220],
        stateFields,
        notes: '实钱包流 + quietThresholdMs=7200000（2h 不触发 quiet）；随机 factorParams 覆盖 activity/netBuy/crashSpeed/rise/substantial/quietExit；长 gap 305s 触发 secSinceLastLongTickGap 与 _pruneRecentTicks；末态快照含 _recentTicks/_positions',
    });
}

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
    const out = H.executeFixture(decodedDef, { slice: 'M1-T4b', expectIds: def.expectIds });
    const actualEvents = out.events.length;
    if (actualEvents !== def.eventsExpectCount) {
        throw new Error(`${id}: eventsExpectCount 预测 ${def.eventsExpectCount} 实际 ${actualEvents}`);
    }
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4b',
        file: id + '.json',
        module: 'richer-fa::t4b',
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        sourceSha256: SOURCE_SHA256,
        description: def.description,
        projection: {
            slice: 'M1-T4b',
            sliceKeys: T4B_KEYS,
            sliceKeyCount: T4B_KEYS.length,
            sliceKeySha256: T4B_KEY_HASH,
            projectionKeys: T4B_PROJECTION_KEYS,
            projectionKeyCount: T4B_PROJECTION_KEYS.length,
            factorKeysProjection: 'T4a∪T4b(120)',
            getFactorKeysSliceCount: 143,
            expectIds: def.expectIds,
            pathClasses: PATH_CLASSES,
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
    if (def.pathDependence) fixture.pathDependence = def.pathDependence;
    if (def.includeFullFactorKeys) fixture.includeFullFactorKeys = true;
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
    const recomputed = sha256(JSON.stringify(copy, null, 2));
    if (recomputed !== recorded) throw new Error(`${fixture.fixtureId}: fixtureSha256 不匹配`);
    validateEncoded(fixture.ops, `ops[${fixture.fixtureId}]`);
    validateEncoded(fixture.expect, `expect[${fixture.fixtureId}]`);
    validateEncoded(fixture.events, `events[${fixture.fixtureId}]`);
    validateEncoded(fixture.config, `config[${fixture.fixtureId}]`);
    if (fixture.jsOracle) validateEncoded(fixture.jsOracle, `jsOracle[${fixture.fixtureId}]`);
    const text = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(text);
    if (parsed.fixtureId !== fixture.fixtureId) throw new Error(`${fixture.fixtureId}: 回读 fixtureId 不符`);
    const parsedCopy = Object.assign({}, parsed);
    const parsedSha = parsedCopy.fixtureSha256;
    delete parsedCopy.fixtureSha256;
    if (sha256(JSON.stringify(parsedCopy, null, 2)) !== parsedSha) throw new Error(`${fixture.fixtureId}: 文件重算 sha 不符`);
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
    return {
        id: fixture.fixtureId, ops: fixture.ops.length, expectIds: actual.size,
        events: fixture.events.length,
    };
}

// ───────────────────────── 全局自检辅助 ─────────────────────────

function snapshotFactorMap(fixture, expectKey) {
    const v = fixture.expect[expectKey];
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${fixture.fixtureId}.${expectKey}: 非对象`);
    const map = v.factors && typeof v.factors === 'object' ? v.factors : v;
    for (const k of T4B_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(map, k)) throw new Error(`${fixture.fixtureId}.${expectKey}: 缺 T4b 键 ${k}`);
    }
    for (const k of T4A_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(map, k)) throw new Error(`${fixture.fixtureId}.${expectKey}: 缺 T4a 键 ${k}`);
    }
    return map;
}

function cDecode(v) { return decode(v); }

function getSnap(fixture, key) {
    const v = fixture.expect[key];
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

function assertClose(a, b, label, tol = 1e-9) {
    const x = numVal(a), y = numVal(b);
    if (typeof x === 'number' && typeof y === 'number') {
        if (!(Math.abs(x - y) <= tol * Math.max(1, Math.abs(x), Math.abs(y)))) {
            throw new Error(`${label}: ${x} != ${y}`);
        }
        return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${label}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

function compareArms(fx, keyA, keyB, label) {
    const a = getSnap(fx, keyA), b = getSnap(fx, keyB);
    for (const k of T4B_KEYS) {
        const va = a[k], vb = b[k];
        if (CLASS_C_SET.has(k)) continue;
        if (CLASS_B_SET.has(k)) {
            const xn = numVal(va), yn = numVal(vb);
            if (xn === null && yn === null) continue;
            assertClose(va, vb, `${label}.${k}`);
        } else {
            const sa = JSON.stringify(va), sb = JSON.stringify(vb);
            if (sa !== sb) throw new Error(`${label}.${k}: ${sa} != ${sb}`);
        }
    }
}

function checkDefault001(fx) {
    const snap = getSnap(fx, 'snap');
    const NULL_KEYS = [
        'actAvgTradeBnb', 'actNewTradersRatio', 'actTradersPerBnb', 'splitBuySharePct90', 'buyTickBnb',
        'quietExitBigBuyers', 'quietExitEndWithSell', 'quietExitLatchHoldPct', 'quietExitOthersBuyBnb',
        'quietExitTailBuyBnbEx', 'quietExitVsLaunchPct', 'quietSurgeSec', 'burstWaveSec',
        'idleSecSinceLastSubstantialTick', 'idleSecSinceLastTick', 'maxTickGapAfter20TradesSec',
        'maxTickGapSec', 'prevTickGapBlocks', 'prevTickGapSec', 'secSinceLastLongTickGap',
        'tinyBuySharePct60s', 'crowdWallets30s', 'tradesNetBuyRatioLongWin', 'tradesNetBuyRatioShortWin',
        'blkNetBuyRatioPct', 'gmgnRouterBuySharePct', 'maxBlockDropPct', 'maxBlockRisePct',
        'recentMaxBlockRisePct', 'recentBlockDropPct', 'chg3Pct', 'chg5Pct', 'chg10Pct', 'chg30Pct',
        'chg60Pct', 'chg300Pct', 'priceMa60SlopePct', 'reboundFromLow5sPct', 'risePct5m', 'riseVel5m',
        'priceBackToAlmostLaunch',
    ];
    const ZERO_KEYS = [
        'actBuyBnb', 'actBuyers', 'actNetBnb', 'actNewTraders', 'actSellBnb', 'actSellers', 'actTotalBnb',
        'actTotalBnb15s', 'actTotalBnb300s', 'actTotalBnb30s', 'actTotalBnb60Ex15', 'actTotalBnb60Ex15Buy',
        'actTotalBnb60s', 'actTotalBnb90Ex60', 'actTotalBnb90Ex60Buy', 'actTotalBnb90s', 'actTraders',
        'actTrades', 'actTradesPerSec', 'actTradesPerSec30s', 'anchor15sMaxBuyBnb', 'anchorTickIsBuy',
        'tailBuyBnb4s', 'tailBuyBnb6s', 'splitBuyBnb90', 'splitBuyWallets90', 'quietSpanMs',
        'quietSurgeBuyBnb', 'quietSurgeSellBnb', 'burstStallMs', 'burstWaveBuyBnb', 'burstWaveBuyN',
        'burstWaveSellBnb', 'tradedBlkWin30s', 'tradedBlkWin60s', 'buyCount60s', 'tradesNetBuyShortWinBnb',
        'tradesRouterPct', 'max5sRisePct', 'max10sDropPct', 'crashSpeedPctPerSec',
    ];
    if (NULL_KEYS.length !== 41 || ZERO_KEYS.length !== 41) throw new Error('default-001 分组非 41+41');
    const nullSet = new Set(NULL_KEYS), zeroSet = new Set(ZERO_KEYS);
    for (const k of T4B_KEYS) {
        if (!nullSet.has(k) && !zeroSet.has(k)) throw new Error(`default-001 键未分组: ${k}`);
        if (nullSet.has(k) && zeroSet.has(k)) throw new Error(`default-001 键重复分组: ${k}`);
        if (nullSet.has(k) && snap[k] !== null) throw new Error(`default-001 ${k} 应 null 得 ${JSON.stringify(snap[k])}`);
        if (zeroSet.has(k) && snap[k] !== 0) throw new Error(`default-001 ${k} 应 0 得 ${JSON.stringify(snap[k])}`);
    }
    const st = fx.expect.state;
    if (st._quietExitSnap !== null || st._quietExitPriceBnb !== null) throw new Error('default-001 quiet 出口态应 null');
    if (!st._blkFlow || !st._blkFlow.$jsMap || st._blkFlow.$jsMap.length !== 0) throw new Error('default-001 _blkFlow 应空 Map');
    if (st._blkFlowMax !== -1) throw new Error('default-001 _blkFlowMax 应 -1');
    if (st._positions.$jsMap.length !== 0 || st._lastPositionKey !== null) throw new Error('default-001 positions 应空');
    const keys = fx.expect.keys && fx.expect.keys.$jsSet;
    if (!Array.isArray(keys) || keys.length !== 143) throw new Error(`default-001 keys 应 143 得 ${keys && keys.length}`);
    if (!fx.jsOracle || !fx.jsOracle.getFactorKeys || fx.jsOracle.getFactorKeys[0].fullKeyCount !== 490) throw new Error('default-001 jsOracle 490 异常');
    if (fx.jsOracle.getFactorKeys[0].fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') throw new Error('default-001 jsOracle sha 异常');
}

function main() {
    if (T4B_KEY_HASH !== EXPECTED_T4B_KEY_HASH) throw new Error(`82 键 sha256 不符: ${T4B_KEY_HASH}`);
    const allClass = [...CLASS_A, ...CLASS_B, ...CLASS_C];
    const classSet = new Set(allClass);
    if (allClass.length !== 82 || classSet.size !== 82) throw new Error('跨路径类表 47+22+13 不闭合');
    for (const k of T4B_KEYS) if (!classSet.has(k)) throw new Error(`跨路径类表缺键 ${k}`);
    for (const k of classSet) if (!T4B_KEYS.includes(k)) throw new Error(`跨路径类表多键 ${k}`);
    const args = process.argv.slice(2);
    let outDir = OUT_DIR;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) { outDir = path.resolve(args[++i]); }
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('用法: node scripts/rust-parity/record-fa-t4b-fixtures.cjs [--out <dir>]');
            process.exit(0);
        }
    }
    fs.mkdirSync(outDir, { recursive: true });
    for (const f of fs.readdirSync(outDir)) if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f));

    const builders = [
        buildDefault001, buildWindow001, buildWindowMulti001, buildAnchor001, buildTiny001,
        buildNetbuyRouter001, buildQuietBurst001, buildQuietExit001, buildGapIdle001, buildSubstantial001,
        buildBlock001, buildBlockwinGap001, buildMomentum001, buildPriceback001, buildParams001,
        buildDeferOrder001, buildEmitErrors001,
        buildRandom001, buildRandom002, buildRandom003,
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
    checkDefault001(byId('fa-t4b-default-001'));
    for (const fx of fixtures) {
        for (const k of Object.keys(fx.expect)) {
            const v = fx.expect[k];
            if (v && typeof v === 'object' && v.factors) snapshotFactorMap(fx, k);
        }
        for (const e of fx.events) {
            if (e.factors) snapshotFactorMap({ fixtureId: fx.fixtureId, expect: { ev: e.factors } }, 'ev');
        }
    }
    // window-001 跨路径三类自检
    {
        const fx = byId('fa-t4b-window-001');
        compareArms(fx, 'snapDirect', 'snapSame', 'window direct-vs-deferSame');
        compareArms(fx, 'snapDirect', 'snapShuf', 'window direct-vs-deferShuf');
        if (fx.events.filter((e) => e.instance === 'same').length !== 20) throw new Error('window-001 defer 双 emit 事件数应 20');
        if (fx.events.filter((e) => e.instance === 'default').length !== 10) throw new Error('window-001 direct 事件数应 10');
    }
    // tiny-001 精确锚
    {
        const fx = byId('fa-t4b-tiny-001');
        const s = getSnap(fx, 'snapCase');
        if (s.buyCount60s !== 13 || s.tinyBuySharePct60s !== 84.62) throw new Error(`tiny-001 案源帧异常: ${s.buyCount60s}/${s.tinyBuySharePct60s}`);
        const e = getSnap(fx, 'snapEdge');
        if (e.buyCount60s !== 3 || e.tinyBuySharePct60s !== 66.67) throw new Error(`tiny-001 edge 边界异常: ${e.buyCount60s}/${e.tinyBuySharePct60s}`);
        const w = getSnap(fx, 'snapWin');
        if (w.buyCount60s !== 3 || w.tinyBuySharePct60s !== 100) throw new Error(`tiny-001 win 边界异常: ${w.buyCount60s}/${w.tinyBuySharePct60s}`);
        const c = getSnap(fx, 'snapCrowd');
        if (c.crowdWallets30s !== 2) throw new Error(`tiny-001 crowdWallets30s 应 2 得 ${c.crowdWallets30s}`);
    }
    // anchor-001 精确锚
    {
        const fx = byId('fa-t4b-anchor-001');
        if (getSnap(fx, 'snapSameSec').anchorTickIsBuy !== 0) throw new Error('anchor-001 sameSec 应 0');
        if (getSnap(fx, 'snapSameBlock').anchorTickIsBuy !== 1) throw new Error('anchor-001 sameBlock 应 1');
        if (getSnap(fx, 'snapNoCoord1').anchorTickIsBuy !== 0) throw new Error('anchor-001 noCoord1 应 0');
        if (getSnap(fx, 'snapNoCoord2').anchorTickIsBuy !== 1) throw new Error('anchor-001 noCoord2 应 1');
        if (getSnap(fx, 'snapMixA').buyTickBnb !== 0.10 || getSnap(fx, 'snapMixB').buyTickBnb !== 0.10) throw new Error('anchor-001 mix 应保留带坐标买锚');
        if (getSnap(fx, 'snapB1').buyTickBnb !== 0.09995) throw new Error('anchor-001 B1 buyTickBnb 应 0.09995');
        if (getSnap(fx, 'snapB2').buyTickBnb !== 0.1) throw new Error('anchor-001 B2 buyTickBnb 应 0.1');
        if (getSnap(fx, 'snapB3').buyTickBnb !== null) throw new Error('anchor-001 B3 buyTickBnb 应 null');
        if (getSnap(fx, 'snapB5').anchor15sMaxBuyBnb !== 0.08) throw new Error('anchor-001 B5 15s max 应 0.08');
        const p0 = getSnap(fx, 'snapPerm0'), pd = getSnap(fx, 'snapDefRev');
        if (p0.anchorTickIsBuy !== pd.anchorTickIsBuy || p0.buyTickBnb !== pd.buyTickBnb) throw new Error('anchor-001 全排列/defer 终态应一致');
    }
    // netbuy-router 自检
    {
        const fx = byId('fa-t4b-netbuy-router-001');
        const t2 = getSnap(fx, 'snapTail2'), ts = getSnap(fx, 'snapTail2Shuf');
        if (t2.tradesNetBuyRatioShortWin !== -300 || t2.tradesNetBuyShortWinBnb !== 0.5 || t2.tradesNetBuyRatioLongWin !== -33.33) {
            throw new Error(`netbuy tail 直推异常: ${t2.tradesNetBuyRatioShortWin}/${t2.tradesNetBuyShortWinBnb}/${t2.tradesNetBuyRatioLongWin}`);
        }
        if (ts.tradesNetBuyRatioShortWin !== 100 || ts.tradesNetBuyShortWinBnb !== 1.5 || ts.tradesNetBuyRatioLongWin !== -33.33) {
            throw new Error(`netbuy tail 乱序异常: ${ts.tradesNetBuyRatioShortWin}/${ts.tradesNetBuyShortWinBnb}/${ts.tradesNetBuyRatioLongWin}`);
        }
        if (getSnap(fx, 'snapSell').tradesNetBuyRatioShortWin !== -100) throw new Error('netbuy 全卖应 -100');
        if (getSnap(fx, 'snapEmpty').tradesNetBuyRatioShortWin !== null) throw new Error('netbuy 空环应 null');
        const r = getSnap(fx, 'snapRouter');
        if (r.tradesRouterPct !== 47.83 || r.gmgnRouterBuySharePct !== 54.55) throw new Error(`router 异常: ${r.tradesRouterPct}/${r.gmgnRouterBuySharePct}`);
        const g = getSnap(fx, 'snapGmgn');
        if (g.tradesRouterPct !== 100 || g.gmgnRouterBuySharePct !== 100) throw new Error('router 纯 GMGN 异常');
        const n = getSnap(fx, 'snapNoRouter');
        if (n.tradesRouterPct !== 0 || n.gmgnRouterBuySharePct !== null) throw new Error('router 无路由异常');
        const b20 = getSnap(fx, 'snapBlk20'), b5 = getSnap(fx, 'snapBlk5');
        if (b20.blkNetBuyRatioPct !== -28.57) throw new Error(`blkNet20 异常: ${b20.blkNetBuyRatioPct}`);
        if (b5.blkNetBuyRatioPct !== -42.86) throw new Error(`blkNet5 异常: ${b5.blkNetBuyRatioPct}`);
        if (getSnap(fx, 'snapBlkNull').blkNetBuyRatioPct !== null) throw new Error('blkNet 无块号应 null');
    }
    // quiet-burst 自检
    {
        const fx = byId('fa-t4b-quiet-burst-001');
        if (getSnap(fx, 'snap59999').quietSpanMs !== 0 || getSnap(fx, 'snap59999').burstStallMs !== 59999) throw new Error('quiet-burst 59999 异常');
        if (getSnap(fx, 'snap60000').quietSpanMs !== 60000 || getSnap(fx, 'snap60000').quietSurgeBuyBnb !== 0.05) throw new Error('quiet-burst 60000 异常');
        if (getSnap(fx, 'snapSmallGap').quietSpanMs !== 60000 || getSnap(fx, 'snapSmallGap').quietSurgeSellBnb !== 0.2) throw new Error('quiet-burst smallGap 异常');
        if (getSnap(fx, 'snapOldRow').quietSurgeBuyBnb !== 0.05) throw new Error('quiet-burst oldRow 污染 surge');
        if (getSnap(fx, 'snapSecond').quietSpanMs !== 60000 || getSnap(fx, 'snapSecond').quietSurgeBuyBnb !== 0.3) throw new Error('quiet-burst second 异常');
        if (getSnap(fx, 'snap29999').burstStallMs !== 0) throw new Error('burst 29999 应不触发');
        if (getSnap(fx, 'snap30000').burstStallMs !== 30000 || getSnap(fx, 'snap30000').burstWaveBuyN !== 1) throw new Error('burst 30000 异常');
        if (getSnap(fx, 'snapShort').burstStallMs !== 30000 || getSnap(fx, 'snapShort').burstWaveSellBnb !== 0.3) throw new Error('burst short 异常');
        const neg = getSnap(fx, 'snapNeg');
        if (neg.quietSpanMs !== -5000) throw new Error(`quiet-burst 负阈值 span 应 -5000 得 ${neg.quietSpanMs}`);
        if (getSnap(fx, 'snapZero').quietSpanMs !== 0) throw new Error('quiet-burst 零阈值 span 应 0');
        if (getSnap(fx, 'snapIndep').quietSpanMs !== 2000 || getSnap(fx, 'snapIndep').burstStallMs !== 0) throw new Error('quiet-burst 独立阈值异常');
    }
    // quietexit 自检
    {
        const fx = byId('fa-t4b-quietexit-001');
        const d = getSnap(fx, 'snapDirect');
        const exp = { quietExitBigBuyers: 1, quietExitEndWithSell: 1, quietExitLatchHoldPct: 80, quietExitOthersBuyBnb: 0.1, quietExitTailBuyBnbEx: 0.1, quietExitVsLaunchPct: 11.21, quietSpanMs: 71000, quietSurgeBuyBnb: 0.45, quietSurgeSec: 1 };
        for (const [k, v] of Object.entries(exp)) if (d[k] !== v) throw new Error(`quietexit direct ${k} 应 ${v} 得 ${d[k]}`);
        const da = getSnap(fx, 'snapDeferAll');
        const expDa = { quietExitBigBuyers: 0, quietExitEndWithSell: 0, quietExitLatchHoldPct: null, quietExitOthersBuyBnb: 0, quietExitTailBuyBnbEx: 0, quietExitVsLaunchPct: 11.21, quietSpanMs: 71000, quietSurgeBuyBnb: 0.45, quietSurgeSec: 1 };
        for (const [k, v] of Object.entries(expDa)) if (da[k] !== v) throw new Error(`quietexit deferAll ${k} 应 ${v} 得 ${da[k]}`);
        if (getSnap(fx, 'snapQiDirect').quietExitLatchHoldPct !== 117.5) throw new Error(`quietexit 交错直推 latchHold 应 117.5 得 ${getSnap(fx, 'snapQiDirect').quietExitLatchHoldPct}`);
        if (getSnap(fx, 'snapQiInter').quietExitLatchHoldPct !== 80) throw new Error(`quietexit 交错 defer latchHold 应 80 得 ${getSnap(fx, 'snapQiInter').quietExitLatchHoldPct}`);
        if (getSnap(fx, 'snapDust').quietExitVsLaunchPct !== null || getSnap(fx, 'snapDust').quietSpanMs !== 14000) throw new Error('quietexit dust 出口异常');
        if (getSnap(fx, 'snapDust2').quietExitVsLaunchPct !== 6.76) throw new Error(`quietexit dust2 vs 应 6.76 得 ${getSnap(fx, 'snapDust2').quietExitVsLaunchPct}`);
        if (getSnap(fx, 'snapHigh').quietExitVsLaunchPct !== 4.53) throw new Error(`quietexit 高开 vs 应 4.53 得 ${getSnap(fx, 'snapHigh').quietExitVsLaunchPct}`);
        if (getSnap(fx, 'snapLow').quietExitVsLaunchPct !== 5) throw new Error(`quietexit 低开 vs 应 5 得 ${getSnap(fx, 'snapLow').quietExitVsLaunchPct}`);
        if (getSnap(fx, 'snapUnknown').quietExitVsLaunchPct !== null) throw new Error('quietexit 未知平台应 null');
        if (getSnap(fx, 'snapInjectLaunch').quietExitVsLaunchPct !== -6) throw new Error(`quietexit 注入 launch vs 应 -6 得 ${getSnap(fx, 'snapInjectLaunch').quietExitVsLaunchPct}`);
        for (const k of ['quietExitBigBuyers', 'quietExitEndWithSell', 'quietExitLatchHoldPct', 'quietExitOthersBuyBnb', 'quietExitTailBuyBnbEx', 'quietExitVsLaunchPct']) {
            if (getSnap(fx, 'snapNever')[k] !== null) throw new Error(`quietexit never ${k} 应 null`);
        }
        const se = getSnap(fx, 'snapSellEnd');
        if (se.quietExitEndWithSell !== 1 || se.quietExitLatchHoldPct !== null || se.quietExitOthersBuyBnb !== 0.4 || se.quietExitBigBuyers !== 1) throw new Error('quietexit sellEnd 异常');
        const be = getSnap(fx, 'snapBuyEnd');
        if (be.quietExitEndWithSell !== 0 || be.quietExitLatchHoldPct !== 100 || be.quietExitTailBuyBnbEx !== 0.25) throw new Error('quietexit buyEnd 异常');
        if (getSnap(fx, 'snapTie').quietExitEndWithSell !== 0) throw new Error('quietexit tie endSell 应 0');
        if (getSnap(fx, 'snapZeroTok').quietExitLatchHoldPct !== null) throw new Error('quietexit zeroTok latchHold 应 null');
        if (fx.expect.snapNegZero.quietExitLatchHoldPct.$jsNumber !== '-0') throw new Error(`quietexit -0 编码异常: ${JSON.stringify(fx.expect.snapNegZero.quietExitLatchHoldPct)}`);
        const tl = getSnap(fx, 'snapTail');
        if (tl.quietExitTailBuyBnbEx !== 0.25 || tl.quietExitOthersBuyBnb !== 0.35 || tl.quietExitBigBuyers !== 1) throw new Error('quietexit tail 窗口异常');
        if (getSnap(fx, 'snapSecond1').quietSpanMs !== 71000 || getSnap(fx, 'snapSecond2').quietSpanMs !== 80000) throw new Error('quietexit second 覆盖异常');
    }
    // gap-idle 自检
    {
        const fx = byId('fa-t4b-gap-idle-001');
        if (getSnap(fx, 'snapEmpty').idleSecSinceLastTick !== null || getSnap(fx, 'snapEmpty').prevTickGapSec !== null) throw new Error('gap-idle empty 异常');
        if (getSnap(fx, 'snapFirst').prevTickGapBlocks !== null || getSnap(fx, 'snapFirst').prevTickGapSec !== null) throw new Error('gap-idle first 异常');
        if (getSnap(fx, 'snap299').maxTickGapSec !== 299 || getSnap(fx, 'snap299').secSinceLastLongTickGap !== null) throw new Error('gap-idle 299 异常');
        if (getSnap(fx, 'snap300_0').maxTickGapSec !== 300 || getSnap(fx, 'snap300_0').secSinceLastLongTickGap !== 0) throw new Error('gap-idle 300 异常');
        if (getSnap(fx, 'snap599').secSinceLastLongTickGap !== 599 || getSnap(fx, 'snap600').secSinceLastLongTickGap !== 600) throw new Error('gap-idle 599/600 异常');
        if (getSnap(fx, 'snap1047').maxTickGapSec !== 1047) throw new Error('gap-idle 1047 异常');
        if (getSnap(fx, 'snapExempt20').maxTickGapAfter20TradesSec !== null) throw new Error('gap-idle 恰20应豁免');
        if (getSnap(fx, 'snapAfter21').maxTickGapAfter20TradesSec !== 50) throw new Error(`gap-idle 21笔后应50 得 ${getSnap(fx, 'snapAfter21').maxTickGapAfter20TradesSec}`);
        if (getSnap(fx, 'snapClampIdle').idleSecSinceLastTick !== 0) throw new Error('gap-idle now<lastTickAt 应钳0');
        if (getSnap(fx, 'snapSameSec').prevTickGapSec !== 0 || getSnap(fx, 'snapSameSec').prevTickGapBlocks !== 1 || getSnap(fx, 'snapSameSec').maxTickGapSec !== null) throw new Error('gap-idle 同秒 gap 异常');
        if (getSnap(fx, 'snapNoBlk').maxTickGapSec !== 1047) throw new Error('gap-idle 短 gap 不应覆盖 maxTickGap');
    }
    // substantial 自检
    {
        const fx = byId('fa-t4b-substantial-001');
        if (getSnap(fx, 'snapNoSub').idleSecSinceLastSubstantialTick !== null) throw new Error('substantial 未达标应 null');
        if (getSnap(fx, 'snapIdle6').idleSecSinceLastSubstantialTick !== 6) throw new Error(`substantial idle 应6 得 ${getSnap(fx, 'snapIdle6').idleSecSinceLastSubstantialTick}`);
        if (getSnap(fx, 'snapT1b').idleSecSinceLastSubstantialTick !== 0.5) throw new Error('substantial T1b idle 应0.5');
        if (getSnap(fx, 'snapNoRollback').idleSecSinceLastSubstantialTick !== 2) throw new Error(`substantial 防回拨 idle 应2 得 ${getSnap(fx, 'snapNoRollback').idleSecSinceLastSubstantialTick}`);
        if (getSnap(fx, 'snapOffNull').idleSecSinceLastSubstantialTick !== 15) throw new Error(`substantial off idle 应15 得 ${getSnap(fx, 'snapOffNull').idleSecSinceLastSubstantialTick}`);
        for (const k of ['instNull', 'instZero', 'instNeg', 'instNaN', 'instInf']) {
            if (fx.expect[k].substantialTickBnb !== null) throw new Error(`substantial ${k} 应 null`);
        }
    }


    // window-multi 自检
    {
        const fx = byId('fa-t4b-window-multi-001');
        const d = getSnap(fx, 'snapDefault');
        assertClose(d.actTotalBnb15s, 0.95, 'wm t15');
        assertClose(d.actTotalBnb30s, 1.4, 'wm t30');
        assertClose(d.actTotalBnb60s, 2.3, 'wm t60');
        assertClose(d.actTotalBnb90s, 3.1, 'wm t90');
        assertClose(d.actTotalBnb300s, 3.6, 'wm t300');
        if (d.actTrades !== 4) throw new Error(`wm actTrades 应 4 得 ${d.actTrades}`);
        if (d.splitBuyWallets90 !== 1 || d.splitBuyBnb90 !== 0.3) throw new Error('wm split 异常');
        assertClose(d.splitBuySharePct90, 11.32, 'wm splitShare');
        const c = getSnap(fx, 'snapCustom');
        if (c.actTrades !== 6) throw new Error(`wm custom actTrades 应 6 得 ${c.actTrades}`);
        // pruneA：5 条旧事件被裁、恰 cutoff 保留 → 65；首事件 = cutoff 那笔
        const stA = fx.expect.stPruneA;
        if (stA._activityEvents.length !== 65) throw new Error(`wm pruneA 长度应 65 得 ${stA._activityEvents.length}`);
        if (stA._activityEvents[0].ts !== T0 + 400000 - 60000) throw new Error('wm pruneA 首事件应恰 cutoff');
        const stB = fx.expect.stPruneB;
        if (stB._activityEvents.length !== 70) throw new Error(`wm pruneB 长度应 70 得 ${stB._activityEvents.length}`);
        if (stB._activityEvents[69].ts >= T0 + 400000 - 100000) throw new Error('wm pruneB 尾旧行应滞留');
    }
    // quiet-burst 负阈值价格/span 自检
    {
        const fx = byId('fa-t4b-quiet-burst-001');
        const neg = getSnap(fx, 'snapNeg');
        const negSt = cDecode(fx.expect.stNeg);
        if (neg.quietSpanMs !== -5000 || negSt._quietExitPriceBnb !== 5.0e-9 || neg.quietExitVsLaunchPct !== 11.21) {
            throw new Error(`quiet-burst neg 异常: span=${neg.quietSpanMs} exit=${negSt._quietExitPriceBnb} vs=${neg.quietExitVsLaunchPct}`);
        }
        const secBurst = getSnap(fx, 'snapSecondBurst');
        if (secBurst.burstStallMs !== 37001 || secBurst.burstStallMs !== 37001) throw new Error('quiet-burst secondBurst stall 应 37001');
        if (secBurst.burstWaveBuyBnb !== 0.12 || secBurst.burstWaveSellBnb !== 0) throw new Error('quiet-burst secondBurst wave 异常');
    }
    // block 自检
    {
        const fx = byId('fa-t4b-block-001');
        const intra = getSnap(fx, 'snapIntra');
        if (intra.maxBlockDropPct !== 9.090909090909092) throw new Error(`block intra drop 异常: ${intra.maxBlockDropPct}`);
        if (intra.maxBlockRisePct !== null) throw new Error('block intra rise 应 null');
        const adj = getSnap(fx, 'snapAdjDrop');
        if (adj.maxBlockDropPct !== 45.45454545454547) throw new Error(`block adj drop 异常: ${adj.maxBlockDropPct}`);
        if (adj.maxBlockRisePct !== null) throw new Error('block adj rise 应 null');
        const r50 = getSnap(fx, 'snapRise50');
        if (r50.maxBlockRisePct !== 50 || r50.recentMaxBlockRisePct !== 50) throw new Error('block rise50 异常');
        if (getSnap(fx, 'snapRiseExact30').recentMaxBlockRisePct !== 50) throw new Error('block 恰30s 应计入');
        const out30 = getSnap(fx, 'snapRiseOut30');
        if (out30.recentMaxBlockRisePct !== null || out30.maxBlockRisePct !== 50) throw new Error('block 30.001s 应出窗且 max 保留');
        const r60 = getSnap(fx, 'snapRise60');
        if (r60.maxBlockRisePct !== 60 || r60.recentMaxBlockRisePct !== 60) throw new Error('block rise60 异常');
        if (JSON.stringify(getSnap(fx, 'snapLateBlock').maxBlockRisePct) !== JSON.stringify(r60.maxBlockRisePct)) throw new Error('block 迟到块不应改 max');
        if (getSnap(fx, 'snapNoBlock').maxBlockRisePct !== 60) throw new Error('block 缺块号不应改 max');
        if (getSnap(fx, 'snapSameEq').maxBlockDropPct !== 0) throw new Error('block 同块等值应 0 quirk');
        if (getSnap(fx, 'snapRing4').recentBlockDropPct !== 40) throw new Error('block ring4 drop 应 40');
        if (getSnap(fx, 'snapRingSlide').recentBlockDropPct !== 34) throw new Error('block ring slide 应 34');
        if (getSnap(fx, 'snapUp').recentBlockDropPct !== 0) throw new Error('block up drop 应 0');
        if (getSnap(fx, 'snapOne').recentBlockDropPct !== null) throw new Error('block one drop 应 null');
    }
    // blockwin-gap 自检
    {
        const fx = byId('fa-t4b-blockwin-gap-001');
        if (getSnap(fx, 'snap32_30').tradedBlkWin30s !== 2 || getSnap(fx, 'snap32_30').tradedBlkWin60s !== 2) throw new Error('bw 32_30 异常');
        if (getSnap(fx, 'snap32_30p1').tradedBlkWin30s !== 1 || getSnap(fx, 'snap32_30p1').tradedBlkWin60s !== 2) throw new Error('bw 32_30p1 异常');
        if (getSnap(fx, 'snap62_60').tradedBlkWin30s !== 0 || getSnap(fx, 'snap62_60').tradedBlkWin60s !== 2) throw new Error('bw 62_60 异常');
        if (getSnap(fx, 'snap62_60p1').tradedBlkWin30s !== 0 || getSnap(fx, 'snap62_60p1').tradedBlkWin60s !== 1) throw new Error('bw 62_60p1 异常');
        if (getSnap(fx, 'snapFlow').blkNetBuyRatioPct !== 100) throw new Error('bw flow blkNet 应 100');
        const stP = cDecode(fx.expect.stFlowPruned);
        const keysP = [...stP._blkFlow.keys()];
        if (keysP.length !== 1 || keysP[0] !== 200 || stP._blkFlowMax !== 200) throw new Error(`bw flow prune 异常: ${JSON.stringify(keysP)}/${stP._blkFlowMax}`);
        const stL = cDecode(fx.expect.stFlowLate);
        const keysL = [...stL._blkFlow.keys()];
        if (JSON.stringify(keysL) !== JSON.stringify([200, 150]) || stL._blkFlowMax !== 200) throw new Error(`bw flow late 异常: ${JSON.stringify(keysL)}/${stL._blkFlowMax}`);
        const stD = cDecode(fx.expect.stTsDir), stF = cDecode(fx.expect.stTsDef);
        const keysD = [...stD._actBlockTs.keys()], keysF = [...stF._actBlockTs.keys()];
        if (JSON.stringify(keysD) !== JSON.stringify([101])) throw new Error(`bw tsDir 裁剪应 [101] 得 ${JSON.stringify(keysD)}`);
        if (JSON.stringify(keysF) !== JSON.stringify([101, 100])) throw new Error(`bw tsDef 乱序 apply 应 [101,100] 得 ${JSON.stringify(keysF)}`);
        if (stD._blockGapRing.length !== 1 || stD._lastTickGapBlocks !== 1) throw new Error('bw blockGapRing 异常');
    }
    // momentum 自检
    {
        const fx = byId('fa-t4b-momentum-001');
        const t185 = getSnap(fx, 'snapT185');
        if (t185.chg5Pct !== 10 || t185.chg10Pct !== 9.09 || t185.chg30Pct !== 32) throw new Error(`mo T185 异常: ${t185.chg5Pct}/${t185.chg10Pct}/${t185.chg30Pct}`);
        const chg = getSnap(fx, 'snapChg');
        if (chg.chg3Pct !== 33.33 || chg.chg5Pct !== 100 || chg.chg300Pct !== 300) throw new Error(`mo chg 异常: ${chg.chg3Pct}/${chg.chg5Pct}/${chg.chg300Pct}`);
        if (JSON.stringify(getSnap(fx, 'snapChgStale').chg300Pct) !== JSON.stringify(chg.chg300Pct)) throw new Error('mo chg 断流冻结异常');
        const ce = getSnap(fx, 'snapChgEmpty');
        for (const k of ['chg3Pct', 'chg5Pct', 'chg10Pct', 'chg30Pct', 'chg60Pct', 'chg300Pct', 'priceMa60SlopePct', 'reboundFromLow5sPct']) {
            if (ce[k] !== null) throw new Error(`mo 空序列 ${k} 应 null`);
        }
        if (getSnap(fx, 'snapMa').priceMa60SlopePct !== 45.45 || getSnap(fx, 'snapMaStale').priceMa60SlopePct !== 45.45) throw new Error('mo ma 异常');
        if (getSnap(fx, 'snapMaEdge').priceMa60SlopePct !== -50 || getSnap(fx, 'snapMaNoPrev').priceMa60SlopePct !== null) throw new Error('mo ma 边界异常');
        if (getSnap(fx, 'snapMaIso').priceMa60SlopePct !== 50) throw new Error('mo ma 隔离异常');
        if (getSnap(fx, 'snapReb5000').reboundFromLow5sPct !== 40 || getSnap(fx, 'snapReb5001').reboundFromLow5sPct !== 0) throw new Error('mo rebound 边界异常');
        if (getSnap(fx, 'snapRebLow').reboundFromLow5sPct !== 0) throw new Error('mo rebound 末即低应 0');
        if (getSnap(fx, 'snapRebIso').reboundFromLow5sPct !== 40) throw new Error('mo rebound outlier 隔离异常');
        if (getSnap(fx, 'snap5s').max5sRisePct !== 37.5 || getSnap(fx, 'snap5sNoRollback').max5sRisePct !== 37.5) throw new Error('mo max5s 异常');
        if (getSnap(fx, 'snap10s_30').max10sDropPct !== 30 || getSnap(fx, 'snap10s_36').max10sDropPct !== 36) throw new Error('mo max10s 边界异常');
        if (getSnap(fx, 'snap10sSlow0').max10sDropPct !== 0) throw new Error('mo max10s 慢跌应 0');
        if (getSnap(fx, 'snapCrash').crashSpeedPctPerSec !== -7.5 || getSnap(fx, 'snapCrashClamp').crashSpeedPctPerSec !== -25) throw new Error('mo crashSpeed 异常');
        if (getSnap(fx, 'snapCrashUp0').crashSpeedPctPerSec !== 0) throw new Error('mo crashSpeed 无暴跌应 0');
        if (getSnap(fx, 'snapRiseSeed').risePct5m !== 37.5 || getSnap(fx, 'snapRiseSeed').riseVel5m !== 375) throw new Error('mo rise 种子异常');
        if (getSnap(fx, 'snapRiseNoPos').risePct5m !== null || getSnap(fx, 'snapRiseFew').risePct5m !== null) throw new Error('mo rise 无仓/样本<8 应 null');
        const stP = cDecode(fx.expect.stPruneRel);
        if (stP._relPriceTrend.length !== 60) throw new Error(`mo pruneRel 长度应 60 得 ${stP._relPriceTrend.length}`);
        if (stP._relPriceTrendLastPruned.ts !== T0 + 1000000 - 696000 || stP._relPriceTrendLastPruned.price !== 1.4e-9) throw new Error('mo pruneRel lastPruned 异常');
        const stP64 = cDecode(fx.expect.stPruneRel64);
        if (stP64._relPriceTrend.length !== 64 || stP64._relPriceTrendLastPruned !== null) throw new Error('mo pruneRel64 no-op 异常');
        const stRt = cDecode(fx.expect.stPruneRt);
        if (stRt._recentTicks.length !== 64 || stRt._recentTicks[0].ts !== T0 + 1000000 - 300000) throw new Error('mo pruneRecentTicks 异常');
        if (getSnap(fx, 'snapPruneKeep').max5sRisePct !== 50 || getSnap(fx, 'snapPruneKeep').max10sDropPct !== 25) throw new Error('mo 裁剪后 max5s/max10s 不应回退');
    }
    // priceback 自检
    {
        const fx = byId('fa-t4b-priceback-001');
        if (getSnap(fx, 'snapNoAnchor').priceBackToAlmostLaunch !== null) throw new Error('pb 无锚应 null');
        if (getSnap(fx, 'snapUpperMiss').priceBackToAlmostLaunch !== null) throw new Error('pb 大写 raw miss 应 null');
        if (getSnap(fx, 'snapMarkNullNoPrice').priceBackToAlmostLaunch !== null) throw new Error('pb mark(null)+无价应 null');
        if (getSnap(fx, 'snapCleared').priceBackToAlmostLaunch !== null) throw new Error('pb 清锚应 null');
        if (getSnap(fx, 'snapEmpty').priceBackToAlmostLaunch !== null) throw new Error('pb 空态应 null');
        const exp = { snapAnchorNoPrice60: 0, snapAnchorNoPrice8: 1, snapAnchorNoPrice10: 1, snapAnchorNoPrice1001: 0 };
        for (const [k, v] of Object.entries(exp)) {
            if (getSnap(fx, k).priceBackToAlmostLaunch !== v) throw new Error(`pb ${k} 应 ${v} 得 ${getSnap(fx, k).priceBackToAlmostLaunch}`);
        }
        if (fx.expect.markNullToken !== false || fx.expect.markEmptyToken !== false) throw new Error('pb !token 应 false');
        if (fx.expect.markNaN !== true || fx.expect.getAfterNaN.minVsLaunch !== null) throw new Error('pb mark NaN 异常');
        if (fx.expect.markUndef !== true || fx.expect.getAfterUndef.minVsLaunch !== null) throw new Error('pb mark undefined 异常');
        if (fx.expect.mark60 !== true || fx.expect.getLower.minVsLaunch !== 60 || fx.expect.getUpper.minVsLaunch !== 60) throw new Error('pb mark/get lowercase 异常');
        if (fx.expect.clearUpper !== true || fx.expect.getAfterClear !== null || fx.expect.clearAgain !== false) throw new Error('pb clear 异常');
        if (fx.expect.getMissing !== null) throw new Error('pb getMissing 应 null');
        if (fx.expect.getUpperStoredLower.minVsLaunch !== 60 || fx.expect.getUpperArgLower.minVsLaunch !== 60) throw new Error('pb 大写 token 存储/读取异常');
    }
    // params 自检
    {
        const fx = byId('fa-t4b-params-001');
        if (fx.expect.instDefault.substantialTickBnb !== 0.01 || fx.expect.instNullCfg.substantialTickBnb !== 0.01) throw new Error('params 默认 substantial 应 0.01');
        const cu = getSnap(fx, 'snapCustom');
        if (cu.quietExitBigBuyers !== 1 || cu.quietExitEndWithSell !== 0 || cu.quietExitLatchHoldPct !== 50 || cu.quietExitOthersBuyBnb !== 0.23 || cu.quietExitTailBuyBnbEx !== 0.08 || cu.quietExitVsLaunchPct !== 11.21 || cu.quietSpanMs !== 15000 || cu.quietSurgeSec !== 10) throw new Error('params custom quietExit 异常');
        const stC = fx.expect.stCustom;
        if (stC._quietSurgeStartTs !== T0 + 21000 || stC.lastSubstantialTickAt !== null) throw new Error('params custom state 异常');
        if (getSnap(fx, 'snapNet').tradesNetBuyRatioShortWin !== 46.15 || getSnap(fx, 'snapNet').tradesNetBuyRatioLongWin !== 33.33 || getSnap(fx, 'snapNet').blkNetBuyRatioPct !== 14.29) throw new Error('params net 异常');
        if (getSnap(fx, 'snapCrashParam').crashSpeedPctPerSec !== -75) throw new Error('params crash 异常');
        if (getSnap(fx, 'snapRiseParam').risePct5m !== 25 || getSnap(fx, 'snapRiseParam').riseVel5m !== 50) throw new Error('params rise 异常');
        if (getSnap(fx, 'snapActParam').actTrades !== 2 || getSnap(fx, 'snapActParam').actTradesPerSec !== 1) throw new Error('params act 异常');
        if (getSnap(fx, 'snapSubParam').idleSecSinceLastSubstantialTick !== 1) throw new Error('params sub 异常');
        if (fx.expect.stSubParam.lastSubstantialTickAt !== T0 + 2000) throw new Error('params sub state 异常');
        const nq = getSnap(fx, 'snapNegQuirk');
        if (nq.quietSpanMs !== -5000 || nq.quietExitBigBuyers !== 1 || nq.quietExitOthersBuyBnb !== 0.23 || nq.quietExitTailBuyBnbEx !== 0.23 || nq.quietExitVsLaunchPct !== null) throw new Error('params neg quirk 异常');
    }
    // defer-order 自检
    {
        const fx = byId('fa-t4b-defer-order-001');
        compareArms(fx, 'snapDirect', 'snapSame', 'defer direct-vs-same');
        compareArms(fx, 'snapDirect', 'snapShuf', 'defer direct-vs-shuf');
        compareArms(fx, 'snapDirect', 'snapInterleaved', 'defer direct-vs-inter');
        const d = getSnap(fx, 'snapDirect'), s = getSnap(fx, 'snapShuf');
        if (d.anchorTickIsBuy !== 1 || s.anchorTickIsBuy !== 0) throw new Error(`defer 无坐标 anchor 应 direct=1/shuf=0 得 ${d.anchorTickIsBuy}/${s.anchorTickIsBuy}`);
        if (d.tradesNetBuyRatioShortWin === s.tradesNetBuyRatioShortWin) throw new Error('defer 乱序 tradesNetBuy 短窗应不同（到达序尾窗）');
        const qd = getSnap(fx, 'snapQDirect'), qf = getSnap(fx, 'snapQDef');
        const expq = { quietExitBigBuyers: 1, quietExitEndWithSell: 1, quietExitLatchHoldPct: 80, quietExitOthersBuyBnb: 0.1, quietExitTailBuyBnbEx: 0.1, quietExitVsLaunchPct: 11.21, quietSpanMs: 71000 };
        for (const [k, v] of Object.entries(expq)) if (qd[k] !== v) throw new Error(`defer qDirect ${k} 应 ${v} 得 ${qd[k]}`);
        const expf = { quietExitBigBuyers: 0, quietExitEndWithSell: 0, quietExitLatchHoldPct: null, quietExitOthersBuyBnb: 0, quietExitTailBuyBnbEx: 0, quietExitVsLaunchPct: 11.21, quietSpanMs: 71000 };
        for (const [k, v] of Object.entries(expf)) if (qf[k] !== v) throw new Error(`defer qDef ${k} 应 ${v} 得 ${qf[k]}`);
        const evs = fx.events.filter((e) => e.instance === 'ev');
        if (evs.length !== 6) throw new Error(`defer ev 事件数应 6 得 ${evs.length}`);
        const ets = evs.map((e) => e.tick.timestamp);
        if (JSON.stringify(ets) !== JSON.stringify([T0 + 1000, T0 + 5000, T0 + 9000, T0 + 9000, T0 + 1000, T0 + 5000])) throw new Error(`defer ev 事件时间序异常: ${JSON.stringify(ets)}`);
    }
    // emit-errors 自检
    {
        const fx = byId('fa-t4b-emit-errors-001');
        if (fx.expect.ptOff.factors !== null || fx.expect.ptDefOff.factors !== null || fx.expect.awOff !== null) throw new Error('emit-errors off 返回应 factors null');
        if (!fx.expect.awThrow.$jsThrow || fx.expect.awThrow.$jsThrow.name !== 'Error' || !fx.expect.awThrow.$jsThrow.message.includes('applyWalletTick')) throw new Error('emit-errors awThrow 异常');
        if (fx.expect.ptBadToken !== null || fx.expect.ptBadTs !== null) throw new Error('emit-errors 无效 tick 应 null');
        if (fx.expect.stats.walletDeferredApplied !== 1 || fx.expect.statsBefore.walletDeferredApplied !== 1) throw new Error('emit-errors 抛错不应增 walletDeferredApplied');
        if (fx.events.length !== 0) throw new Error('emit-errors events 应 0');
        snapshotFactorMap(fx, 'snapAfterOff');
    }
    // random 自检（a/b 跨臂一致；c 逐臂实录）
    for (const rid of ['fa-t4b-random-001', 'fa-t4b-random-002', 'fa-t4b-random-003']) {
        const fx = byId(rid);
        compareArms(fx, 'directFinal', 'shufFinal', `${rid} direct-vs-shuf`);
        snapshotFactorMap(fx, 'directFinal');
        snapshotFactorMap(fx, 'shufFinal');
    }
    {
        const fx = byId('fa-t4b-random-001');
        const d = getSnap(fx, 'directFinal'), s = getSnap(fx, 'shufFinal');
        if (d.tradesNetBuyRatioShortWin === s.tradesNetBuyRatioShortWin && d.tradesNetBuyRatioLongWin === s.tradesNetBuyRatioLongWin) {
            throw new Error('random-001 长流应触发 tradesNetBuy 尾窗差');
        }
        if (d.risePct5m === null || d.riseVel5m === null) throw new Error('random-001 positions 种子应出 rise 非 null');
        const fx2 = byId('fa-t4b-random-002');
        const q = getSnap(fx2, 'directFinal');
        if (q.quietSpanMs === 0 && q._quietExitSnap !== null) throw new Error('random-002 应触发 quiet');
        if (q.quietExitBigBuyers !== 2) throw new Error(`random-002 种子 quietExitBigBuyers 应 2（0.2 阈值）得 ${q.quietExitBigBuyers}`);
        if (q.quietExitLatchHoldPct !== 60) throw new Error(`random-002 种子 latchHold 应 60 得 ${q.quietExitLatchHoldPct}`);
    }
    console.log(`M1-T4b fixtures 录制完成：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`82 键 sha256 = ${T4B_KEY_HASH}（与 spec 一致）`);
    let totalOps = 0, totalExpect = 0, totalEvents = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events;
        console.log(`  ${s.id}: ops=${s.ops} expectIds=${s.expectIds} events=${s.events}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events`);
}

if (require.main === module) main();

module.exports = {
    T0, cfg, sharedInit, tick, walletNull, without, mulberry32, mkDef,
    buildNetbuyRouter001, buildQuietBurst001, buildQuietExit001, buildGapIdle001, buildSubstantial001,
    buildBlock001, buildBlockwinGap001, buildMomentum001, buildPriceback001, buildParams001,
    buildDeferOrder001, buildEmitErrors001, buildRandom001, buildRandom002, buildRandom003,
    finalizeFixture, selfCheck, snapshotFactorMap,
};
