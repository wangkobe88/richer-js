#!/usr/bin/env node
'use strict';
/**
 * M1-T4g FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：node scripts/rust-parity/record-fa-t4g-fixtures.cjs [--out <dir>] [--only <id,...>]
 * 输出：rust/fixtures/fa/t4g/<fixtureId>.json（spec M1-T4g §9；schema 沿用 T4a..T4f + scope/requires）
 *   - slice="M1-T4g"；31 键 sha 90bbeb…；factors 投影 31 键按 own-property（slow/subset 缺席省略）
 *   - buildFactorMap/processTick/applyWalletTick 投影 = T4g 31 键
 *   - getFactorKeys 独立 = T4G 31 sorted Set（JS oracle 记 490/sha 或 preFilter 出窗 23）；
 *     集成 = T4A∪T4B∪T4C∪T4G = 231 sorted Set
 *   - 每 fixture 顶层 expectIds/eventsExpectCount/scope/requires/sourceSha256/baselineCommit；jsOnly 记 jsOnlyExpectIds
 *   - phase 分层：scope=independent（Phase 1）/both（含 Phase 1b 或 Phase 2 段）/integration（Phase 2 必过）
 *
 * 所有期望由真实 JS 执行产生，不手写数值（check* 仅做事后断言/事故反证）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4g');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4g-fixtures.cjs';

const H = require('./fa-t4g-fixture-harness.cjs');
const {
    T4A_KEYS, T4B_KEYS, T4C_KEYS, T4G_KEYS, T4G_KEY_HASH, EXPECTED_T4G_KEY_HASH,
    T4G_EMPTY_ZERO_KEYS, T4G_EMPTY_NULL_KEYS, T4G_EXTRA_STATE_FIELDS,
    T4G_ORGANIC_DEPENDENCY_KEYS, T4G_FACTOR_KEYS_UNION, ALL_STATE_FIELDS, FULL_KEYS_SHA256,
    encode, decode, validateEncoded, sha256,
} = H;

const T0 = 1700000000000;
const TM = 1758900000000; // 分钟对齐（/60000 整除）
const MIN = 60 * 1000;
const ROUTER = '0x9689992f5b5c09447f15906d8d11214944488341';

const SOURCE_PATHS = [
    'src/services/FourMemeFactorAggregator.js',
    'src/market-analysis/mm-shape-monitor.js',
];
const SOURCE_SHA256 = Object.fromEntries(SOURCE_PATHS.map((rel) => [
    rel,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'),
]));

function roundtripJson(v) {
    return JSON.parse(JSON.stringify(v));
}

// ───────────────────────── 通用构造辅助 ─────────────────────────

function cfg(factorParams = {}, extra = {}) {
    return {
        fourmemeWs: {
            maxTrackedTokens: 400,
            factorParams: { ...factorParams },
        },
        maintainClassifierTracks: true,
        ignoreLaunchPriceBnb: false,
        flapP0CachePath: null,
        ...extra,
    };
}

function sharedInit(marketFeedEnabled = false) {
    return {
        marketFeedEnabled,
        freshWalletProfiles: null,
        sybilClusters: null,
        rosters: {
            smartBot: null, sniper: null, copy: null, gmgnProfiled: null, famousCopy: null,
            notorious: null, smartMoney: null, famousBehavior: null, machine: null, cheatCrew: null,
        },
    };
}

let _txSeq = 0;
function nextTx(prefix = 't4g') {
    _txSeq++;
    return `0x${prefix}${_txSeq.toString(16)}`;
}

let _liSeq = 0;
function tickOf(token, o = {}) {
    const wallet = o.wallet !== undefined ? o.wallet : null;
    const price = o.price !== undefined ? o.price : 1e-8;
    const t = {
        token_address: token,
        trade_type: o.type !== undefined ? o.type : 'buy',
        trader_address: o.trader_address !== undefined ? o.trader_address : wallet,
        sender_address: o.sender_address !== undefined ? o.sender_address : wallet,
        price_bnb: price,
        price_usd: o.priceUsd !== undefined ? o.priceUsd : price * 745,
        bnb_amount: o.bnb !== undefined ? o.bnb : 0.1,
        token_amount: o.tok !== undefined ? o.tok : 1e7,
        offers: 0,
        funds_bnb: 0,
        block_number: o.blk !== undefined ? o.blk : 100,
        timestamp: o.ts !== undefined ? o.ts : T0 + 1000,
        tx_hash: o.tx !== undefined ? o.tx : nextTx(),
        log_index: o.li !== undefined ? o.li : (++_liSeq),
    };
    if (o.platform !== undefined) t.platform = o.platform;
    if (o.price_outlier !== undefined) t.price_outlier = o.price_outlier;
    if (o.price_accepted !== undefined) t.price_accepted = o.price_accepted;
    return t;
}

function reg(ops, token, info = {}, inst) {
    const op = {
        op: 'registerToken',
        token,
        info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T4G', ...info },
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

function ptTick(ops, tick, opts, inst) {
    const op = { op: 'processTick', tick, opts: opts === undefined ? { emitFactors: false } : opts };
    if (inst) op.instance = inst;
    ops.push(op);
}

function ptDefer(ops, token, o, inst, opts) {
    const tick = tickOf(token, { ...o, sender_address: o.sender_address === undefined ? null : o.sender_address });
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

function awtTick(ops, tick, opts, inst) {
    const op = { op: 'applyWalletTick', tick, opts: opts === undefined ? { emitFactors: false } : opts };
    if (inst) op.instance = inst;
    ops.push(op);
}

function build(ops, token, now, expectId, inst) {
    const op = { op: 'buildFactorMap', token, now, expectId };
    if (inst) op.instance = inst;
    ops.push(op);
}

function buildTrig(ops, token, now, neededKeys, expectId, inst) {
    const op = { op: 'buildTriggerFactorMap', token, now, neededKeys, expectId };
    if (inst) op.instance = inst;
    ops.push(op);
}

function state(ops, token, fields, expectId, inst) {
    const op = { op: 'getTokenState', token, fields, expectId };
    if (inst) op.instance = inst;
    ops.push(op);
}

function call(ops, kind, fields, expectId, inst) {
    const op = Object.assign({ op: kind }, fields);
    if (expectId !== undefined) op.expectId = expectId;
    if (inst) op.instance = inst;
    ops.push(op);
}

function newFa(ops, inst, config, clockNowMs = T0) {
    ops.push({ op: 'newFa', instance: inst, config, clockNowMs });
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
        scope: def.scope || 'independent',
        requires: def.requires || [],
        description: def.description,
        config: def.config || cfg(),
        clock: def.clock || { nowMs: T0 },
        shared: def.shared || sharedInit(),
        ops: def.ops,
        seed: def.seed,
        notes: def.notes,
        expectIds,
        jsOnlyExpectIds,
        eventsExpectCount: def.eventsExpectCount === undefined ? 0 : def.eventsExpectCount,
        pathDependent: def.pathDependent === true,
        getFactorKeysMode: def.getFactorKeysMode,
        includeFullFactorKeys: def.includeFullFactorKeys,
    };
}

const MARKET_KEYS = Object.freeze([
    'marketActiveBuyers10m', 'marketActiveSellers10m', 'marketActiveWallets10m',
    'marketAvgTradeBnb10m', 'marketBnbPerWallet10m', 'marketBuyBnb10m', 'marketDeathRate30m',
    'marketFlowBsRatio10m', 'marketNewbornCount1h', 'marketRocketRate30m', 'marketSellBnb10m',
    'marketTotalBnb10m', 'marketTradeCount10m', 'marketYoungMeanRet30m',
]);
const EPR_STATE_FIELDS = Object.freeze([
    '_eprHasPeak', '_eprPeakPrice', '_eprPeakAt', '_eprPeakSeq', '_eprPeakKey',
    '_eprPostPeakLow', '_eprPostPeakLowAt', '_eprRowSeq', '_eprCumBuy', '_eprCumSell',
    '_eprRelDeque', '_eprUpLegNetBnb', '_eprPendingWallet', '_eprPendingCount',
    '_eprWalletNet', '_eprWalletFirstBuyKey', '_eprWaveMembers', '_eprWaveBuyerCount',
    '_eprWaveStillLongCount', '_eprPendingHeap',
]);
const DIP_STATE_FIELDS = Object.freeze(['_dipHighDeque', '_dipState', '_dipLastTriggerTs', '_shakeoutState']);
const POSTPEAK_STATE_FIELDS = Object.freeze([
    '_secVol', '_postPeakBuyBnb', '_postPeakBuyCnt', '_postPeakSmallBuyBnb08', '_postPeakSmallBuyCnt10',
]);
const CLS_STATE_FIELDS = Object.freeze([
    '_clsTicks', '_relHighestPriceUsd', '_afterFirst9sPeakPriceBnb', '_runningMinAfterFirst9sBnb',
    '_beforeFirst9sPeakMinBnb', '_afterFirst9sReliableCount', '_lastBigTickAt',
]);
const MM_STATE_FIELDS = Object.freeze([
    '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs', '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs',
]);
const ORGANIC_STATE_FIELDS = Object.freeze(['_organicShapeLastMs', '_organicShapeLastEvalMs']);
const T4G_OBSERVE_FIELDS = Object.freeze([...new Set([
    ...T4G_EXTRA_STATE_FIELDS,
    'firstTickAt', 'createdAtMs', 'totalSupply', '_relHighestPriceBnb', '_relHighestAt', '_relPriceBnb',
])]);

const MM_ALIVE_LOOSE = Object.freeze({
    blockGapLe1Pct16: 80, tradesPerSecSinceLaunch: 1.5, actTotalBnb: 2.5,
    bundle2WalletBnbSharePct: 60, bundle2WalletBnbShareWinPct: 60, currentVsLaunchPct: 80,
});
const MM_ALIVE_STRICT = Object.freeze({
    blockGapLe1Pct16: 75, tradesPerSecSinceLaunch: 1.25, actTotalBnb: 1.0,
    bundle2WalletBnbSharePct: 50, bundle2WalletBnbShareWinPct: 50, currentVsLaunchPct: 75,
});
const ORG_GOOD = Object.freeze({
    tokenAgeSec: 3, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 40,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5,
    gmgnRouterBuySharePct: 60, riseSpeed: 450,
});
const ORG_BAD = Object.freeze({ ...ORG_GOOD, riseSpeed: 449.99 });

// ───────────────────────── 1. fa-t4g-default-001 ─────────────────────────

function buildDefault001() {
    const ops = [];
    const token = '0xdefault';
    reg(ops, token, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'DEF' });
    call(ops, 'buildFactorMap', { token, now: T0 + 60000 }, 'empty');
    call(ops, 'buildFactorMap', { token, now: T0 + 60000.5 }, 'emptyFrac');
    call(ops, 'buildFactorMap', { token: '0xmissing', now: T0 + 60000 }, 'missing');
    state(ops, token, T4G_OBSERVE_FIELDS, 'stateEmpty');
    call(ops, 'getMarketRegistrySize', {}, 'regSize0');
    call(ops, 'computeMarketSnapshot', { now: T0 + 60000 }, 'snapOff');
    call(ops, 'getFactorKeys', {}, 'keys');
    call(ops, 'getStats', {}, 'stats');
    call(ops, 'getTrackedTokens', {}, 'tracked');

    // 多实例隔离：新实例同名 token 为空态
    newFa(ops, 'iso', cfg(), T0);
    ops.push({ op: 'registerToken', token, instance: 'iso', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' }, expectId: 'isoReg' });
    call(ops, 'buildFactorMap', { token, now: T0 + 60000 }, 'isoEmpty', 'iso');
    ops.push({ op: 'useInstance', instance: 'default' });

    return mkDef('fa-t4g-default-001', {
        scope: 'independent',
        requires: [],
        description: '空态 registerToken 后 buildFactorMap（整数/小数 now）：31 键默认全表（7 零 + 24 null 精确清单）；T4g 42 状态字段初值（Infinity/$jsMap/$jsSet）；feed off 市场 14 键全 null；getFactorKeys oracle 490/sha + T4g 31 子集；多实例隔离',
        ops,
        notes: '空态默认：7 个 0 = dipActive/dipTriggerDropPct/dipReboundPct/shakeoutReclaim/mmShapeBrokenSec/mmShapeBrokenStrictSec/postPeakBuyBnb；其余 24 个 null（含 14 market）。',
    });
}

function checkDefault001(fx) {
    const e = dec(fx, 'empty');
    assertHasAllT4g(e, 'default.empty');
    for (const k of T4G_EMPTY_ZERO_KEYS) assertEq(e[k], 0, `default.empty.${k}`);
    for (const k of T4G_EMPTY_NULL_KEYS) assertEq(e[k], null, `default.empty.${k}`);
    const st = dec(fx, 'stateEmpty');
    assertEq(st._secVol.length, 0, 'state._secVol');
    assertEq(st._dipState, null, 'state._dipState');
    assertEq(st._eprHasPeak, false, 'state._eprHasPeak');
    assertEq(st._eprPeakSeq, -1, 'state._eprPeakSeq');
    assertEq(st._eprPeakKey, null, 'state._eprPeakKey');
    assertEq(st._eprUpLegNetBnb, null, 'state._eprUpLegNetBnb');
    assertEq(Object.prototype.hasOwnProperty.call(st, '_runningMinAfterFirst9sBnb'), true, 'state runningMin key');
    assertEq(st._runningMinAfterFirst9sBnb, Infinity, 'state runningMin');
    assertEq(st._beforeFirst9sPeakMinBnb, Infinity, 'state beforeMin');
    assertEq(st._eprWaveMembers instanceof Set, true, 'state waveMembers Set');
    assertEq(st._eprPendingWallet instanceof Map, true, 'state pendingWallet Map');
    assertEq(dec(fx, 'missing'), null, 'default.missing');
    assertEq(dec(fx, 'snapOff'), null, 'default.snapOff');
    assertEq(dec(fx, 'regSize0'), 0, 'default.regSize0');
    const keysSet = dec(fx, 'keys');
    assertEq(keysSet instanceof Set, true, 'keys Set');
    assertEq(keysSet.size, 31, 'keys size');
    for (const k of T4G_KEYS) assertEq(keysSet.has(k), true, `keys has ${k}`);
    checkOracle490(fx, 1);
}

// ───────────────────────── 2. fa-t4g-dip-001 ─────────────────────────

function buildDip001() {
    const ops = [];

    // A. 触发 / trough / rebound / 15s 边界 / NaN now 读点
    reg(ops, '0xdip1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xdip1', { ts: T0, price: 1.1e-7, bnb: 0.1, blk: 100, wallet: '0xa', platform: 'flap' });
    build(ops, '0xdip1', T0, 'd0');
    pt(ops, '0xdip1', { ts: T0 + 1000, price: 9.6e-8, bnb: 0.1, blk: 101, wallet: '0xa', platform: 'flap' });
    build(ops, '0xdip1', T0 + 1000, 'dTrig');
    state(ops, '0xdip1', DIP_STATE_FIELDS, 'dTrigState');
    pt(ops, '0xdip1', { ts: T0 + 2000, price: 9e-8, bnb: 0.1, blk: 102, wallet: '0xa', platform: 'flap' });
    build(ops, '0xdip1', T0 + 2000, 'dTrough');
    pt(ops, '0xdip1', { ts: T0 + 3000, price: 9.9e-8, bnb: 0.1, blk: 103, wallet: '0xa', platform: 'flap' });
    build(ops, '0xdip1', T0 + 3000, 'dRebound');
    state(ops, '0xdip1', DIP_STATE_FIELDS, 'dReboundState');
    build(ops, '0xdip1', T0 + 1000 + 15000, 'dAliveExact');
    build(ops, '0xdip1', T0 + 1000 + 15001, 'dExpired');
    state(ops, '0xdip1', DIP_STATE_FIELDS, 'dExpiredState');
    build(ops, '0xdip1', NaN, 'dNowNaN');
    build(ops, '0xdip1', Infinity, 'dNowInf');
    state(ops, '0xdip1', DIP_STATE_FIELDS, 'dNaNState');

    // B. -12 恰线 + totalSupply=0 → dipPreHighMcap null + 事件 15s 存活界
    reg(ops, '0xdip2', { createdAtMs: T0, totalSupply: 0, platform: 'flap' });
    call(ops, 'callUpdateDipState', { token: '0xdip2', ts: T0, priceBnb: 100 }, 'd2Call0');
    call(ops, 'callUpdateDipState', { token: '0xdip2', ts: T0 + 1000, priceBnb: 88 }, 'd2CallTrig');
    build(ops, '0xdip2', T0 + 1000, 'd2Trig');
    build(ops, '0xdip2', T0 + 16000, 'd2AliveExact');
    build(ops, '0xdip2', T0 + 16001, 'd2Expired');
    state(ops, '0xdip2', DIP_STATE_FIELDS, 'd2State');

    // C. 60s 冷却严格 >（恰 60000 不触发；60001 触发）+ 旧 shakeout 覆盖
    reg(ops, '0xdip3', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    call(ops, 'callUpdateDipState', { token: '0xdip3', ts: T0, priceBnb: 100 }, 'd3c0');
    call(ops, 'callUpdateDipState', { token: '0xdip3', ts: T0 + 1000, priceBnb: 87 }, 'd3c1');
    build(ops, '0xdip3', T0 + 1000, 'd3Trig');
    call(ops, 'callUpdateDipState', { token: '0xdip3', ts: T0 + 61000, priceBnb: 100 }, 'd3c2');
    build(ops, '0xdip3', T0 + 61000, 'd3CooldownExact');
    state(ops, '0xdip3', DIP_STATE_FIELDS, 'd3CooldownState');
    call(ops, 'callUpdateDipState', { token: '0xdip3', ts: T0 + 61001, priceBnb: 87 }, 'd3c3');
    build(ops, '0xdip3', T0 + 61001, 'd3AfterCooldown');
    state(ops, '0xdip3', DIP_STATE_FIELDS, 'd3AfterCooldownState');

    // D. shakeout：收复 / 恰 holdUntil / 过期 / 回落后反弹再现
    reg(ops, '0xshk1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    call(ops, 'callUpdateDipState', { token: '0xshk1', ts: T0, priceBnb: 100 }, 's1c0');
    call(ops, 'callUpdateDipState', { token: '0xshk1', ts: T0 + 1000, priceBnb: 80 }, 's1c1');
    build(ops, '0xshk1', T0 + 2000, 's1BeforeReclaim');
    call(ops, 'callUpdateDipState', { token: '0xshk1', ts: T0 + 2000, priceBnb: 100 }, 's1c2');
    build(ops, '0xshk1', T0 + 2000, 's1Reclaimed');
    build(ops, '0xshk1', T0 + 62000, 's1HoldExact');
    build(ops, '0xshk1', T0 + 62001, 's1HoldExpiredRead');
    state(ops, '0xshk1', DIP_STATE_FIELDS, 's1StateAtHoldExpiredRead');

    reg(ops, '0xshk2', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    call(ops, 'callUpdateDipState', { token: '0xshk2', ts: T0, priceBnb: 100 }, 's2c0');
    call(ops, 'callUpdateDipState', { token: '0xshk2', ts: T0 + 1000, priceBnb: 80 }, 's2c1');
    call(ops, 'callUpdateDipState', { token: '0xshk2', ts: T0 + 2000, priceBnb: 100 }, 's2c2');
    call(ops, 'callUpdateDipState', { token: '0xshk2', ts: T0 + 3000, priceBnb: 90 }, 's2c3');
    build(ops, '0xshk2', T0 + 3000, 's2Fallback');
    state(ops, '0xshk2', DIP_STATE_FIELDS, 's2FallbackState');
    call(ops, 'callUpdateDipState', { token: '0xshk2', ts: T0 + 4000, priceBnb: 100 }, 's2c4');
    build(ops, '0xshk2', T0 + 4000, 's2ReclaimAgain');

    // 5min 未收复窗严格 >（恰 300000 存活、300001 清除）
    reg(ops, '0xshk5', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    call(ops, 'callUpdateDipState', { token: '0xshk5', ts: T0, priceBnb: 100 }, 's5c0');
    call(ops, 'callUpdateDipState', { token: '0xshk5', ts: T0 + 1000, priceBnb: 80 }, 's5c1');
    call(ops, 'callUpdateDipState', { token: '0xshk5', ts: T0 + 301000, priceBnb: 80 }, 's5c2');
    build(ops, '0xshk5', T0 + 301000, 's5AliveExact');
    state(ops, '0xshk5', DIP_STATE_FIELDS, 's5AliveState');
    call(ops, 'callUpdateDipState', { token: '0xshk5', ts: T0 + 301001, priceBnb: 80 }, 's5c3');
    build(ops, '0xshk5', T0 + 301001, 's5Expired');
    state(ops, '0xshk5', DIP_STATE_FIELDS, 's5ExpiredState');

    // 5min 过期清除后再触发? 已在 dip3 覆盖旧 shakeout 覆盖；此处 tick 15s 窗口边界
    reg(ops, '0xdipw1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xdipw1', { ts: T0, price: 1e-8, bnb: 0.1, blk: 100, wallet: '0xa', platform: 'flap' });
    pt(ops, '0xdipw1', { ts: T0 + 15000, price: 8e-9, bnb: 0.1, blk: 101, wallet: '0xa', platform: 'flap' });
    build(ops, '0xdipw1', T0 + 15000, 'dWindowExact');
    state(ops, '0xdipw1', DIP_STATE_FIELDS, 'dWindowExactState');
    reg(ops, '0xdipw2', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xdipw2', { ts: T0, price: 1e-8, bnb: 0.1, blk: 100, wallet: '0xa', platform: 'flap' });
    pt(ops, '0xdipw2', { ts: T0 + 15001, price: 8e-9, bnb: 0.1, blk: 101, wallet: '0xa', platform: 'flap' });
    build(ops, '0xdipw2', T0 + 15001, 'dWindowPlus1');
    state(ops, '0xdipw2', DIP_STATE_FIELDS, 'dWindowPlus1State');

    // F. 非可靠 tick（chainLate / dust）不进 dip
    reg(ops, '0xdipl', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xdipl', { ts: T0, price: 1e-8, bnb: 0.1, blk: 100, wallet: '0xa', platform: 'flap' });
    pt(ops, '0xdipl', { ts: T0 + 1000, price: 1e-8, bnb: 0.1, blk: 101, wallet: '0xa', platform: 'flap' });
    pt(ops, '0xdipl', { ts: T0 + 2000, price: 7e-9, bnb: 0.1, blk: 100, wallet: '0xa', platform: 'flap' }); // chainLate
    build(ops, '0xdipl', T0 + 2000, 'dChainLate');
    pt(ops, '0xdipl', { ts: T0 + 3000, price: 6e-9, bnb: 0.001, blk: 102, wallet: '0xa', platform: 'flap' }); // dust
    build(ops, '0xdipl', T0 + 3000, 'dDust');
    state(ops, '0xdipl', DIP_STATE_FIELDS, 'dNonReliableState');

    // G. patch 负 rebound / drop 舍入 / shakeout 读点
    reg(ops, '0xdippatch', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xdippatch', {
        _dipState: { trigTs: T0, preHighPrice: 1.1e-7, dropPct: -12.345, troughPrice: 8e-8, reboundPct: -3.456 },
        _dipLastTriggerTs: T0,
        _shakeoutState: { trigTs: T0, preHighPrice: 1.1e-7, reclaimedAt: T0 + 5000, holdUntil: T0 + 65000, lastPrice: 1.2e-7 },
    });
    build(ops, '0xdippatch', T0 + 10000, 'dPatchNegRebound');
    state(ops, '0xdippatch', DIP_STATE_FIELDS, 'dPatchState');

    return mkDef('fa-t4g-dip-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: 'dip/shakeout 状态机（-12.73 触发 / -12 恰线 / 15s 窗口与事件严格 > 边界 / 60s 冷却严格 > / trough+rebound / shakeout 收复-恰 holdUntil-回落-反弹-5min 严格 > / totalSupply=0 null / 现在非有限读点 quirk / 读点不改 state / chainLate/dust 不进 / patch 负 rebound 舍入）',
        ops,
        notes: '读点 now 非有限（NaN/Inf）时 _dipSt 视为不过期（保留事件），shakeoutReclaim 需 finite now → 0；所有事件均由真实 JS 录制。',
    });
}

function checkDip001(fx) {
    const trig = dec(fx, 'dTrig');
    assertHasAllT4g(trig, 'dip.dTrig');
    assertEq(trig.dipActive, 1, 'dTrig.dipActive');
    assertEq(trig.shakeoutReclaim, 0, 'dTrig.shakeoutReclaim');
    assertClose(trig.dipTriggerDropPct, -12.73, 'dTrig.drop', 1e-9);
    const rb = dec(fx, 'dRebound');
    assertEq(rb.dipActive, 1, 'dRebound.dipActive');
    assertClose(rb.dipReboundPct, 10, 'dRebound.rebound', 1e-9);
    assertEq(dec(fx, 'dAliveExact').dipActive, 1, 'dAliveExact');
    assertEq(dec(fx, 'dExpired').dipActive, 0, 'dExpired');
    assertEq(dec(fx, 'dExpired').dipPreHighMcap, null, 'dExpired.preHigh');
    assertEq(dec(fx, 'dNowNaN').dipActive, 1, 'dNowNaN quirk active');
    assertEq(dec(fx, 'dExpiredState')._dipState === null, false, 'read point 不修改 state');
    const d2 = dec(fx, 'd2Trig');
    assertEq(d2.dipActive, 1, 'd2Trig active');
    assertEq(d2.dipPreHighMcap, null, 'totalSupply=0 → null');
    assertClose(d2.dipTriggerDropPct, -12, 'd2 exact -12', 1e-9);
    assertEq(dec(fx, 'd2AliveExact').dipActive, 1, 'd2AliveExact');
    assertEq(dec(fx, 'd2Expired').dipActive, 0, 'd2Expired');
    const cd = dec(fx, 'd3CooldownExact');
    assertEq(cd.dipActive, 0, 'd3 cooldown exact 60000 不触发');
    assertEq(cd.shakeoutReclaim, 1, 'd3 cooldown exact reclaim');
    const cd2 = dec(fx, 'd3AfterCooldown');
    assertEq(cd2.dipActive, 1, 'd3 60001 触发');
    assertEq(cd2.shakeoutReclaim, 0, 'd3 新 shakeout 未收复');
    assertEq(dec(fx, 's1Reclaimed').shakeoutReclaim, 1, 's1Reclaimed');
    assertEq(dec(fx, 's1HoldExact').shakeoutReclaim, 1, 's1HoldExact');
    assertEq(dec(fx, 's1HoldExpiredRead').shakeoutReclaim, 0, 's1HoldExpiredRead');
    assertEq(dec(fx, 's2Fallback').shakeoutReclaim, 0, 's2Fallback lastPrice<preHigh');
    assertEq(dec(fx, 's2ReclaimAgain').shakeoutReclaim, 1, 's2ReclaimAgain');
    assertEq(dec(fx, 's5AliveExact').shakeoutReclaim, 0, 's5 alive un-reclaimed');
    assertEq(dec(fx, 's5AliveState')._shakeoutState === null, false, 's5 300000 survives');
    assertEq(dec(fx, 's5ExpiredState')._shakeoutState, null, 's5 300001 clears');
    assertEq(dec(fx, 'dWindowExact').dipActive, 1, 'dWindowExact');
    assertEq(dec(fx, 'dWindowPlus1').dipActive, 0, 'dWindowPlus1');
    assertEq(dec(fx, 'dChainLate').dipActive, 0, 'chainLate 不进 dip');
    assertEq(dec(fx, 'dDust').dipActive, 0, 'dust 不进 dip');
    const pat = dec(fx, 'dPatchNegRebound');
    assertEq(pat.dipActive, 1, 'patch active');
    assertClose(pat.dipReboundPct, -3.46, 'patch neg rebound round2', 1e-9);
    assertEq(pat.shakeoutReclaim, 1, 'patch shakeout reclaim');
}

// ───────────────────────── 3. fa-t4g-epr-001 ─────────────────────────

function buildEpr001() {
    const ops = [];
    const P = { platform: 'flap' };

    // A. §7.5 基础序列（首峰 / 更低低点 / 新峰 / 卖半仓 / asOf / 非有限 now）
    reg(ops, '0xepr1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xepr1', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 100, li: 0, tx: '0xe1a', ...P });
    build(ops, '0xepr1', T0, 'e1a');
    state(ops, '0xepr1', EPR_STATE_FIELDS, 'e1aState');
    pt(ops, '0xepr1', { wallet: '0xB', ts: T0 + 5000, price: 8e-9, bnb: 0.2, tok: 200, blk: 101, li: 0, tx: '0xe1b', ...P });
    build(ops, '0xepr1', T0 + 5000, 'e1b');
    state(ops, '0xepr1', EPR_STATE_FIELDS, 'e1bState');
    pt(ops, '0xepr1', { wallet: '0xC', ts: T0 + 10000, price: 1.2e-8, bnb: 0.3, tok: 300, blk: 102, li: 0, tx: '0xe1c', ...P });
    build(ops, '0xepr1', T0 + 10000, 'e1c');
    state(ops, '0xepr1', EPR_STATE_FIELDS, 'e1cState');
    pt(ops, '0xepr1', { wallet: '0xA', type: 'sell', ts: T0 + 11000, price: 1e-8, bnb: 0.05, tok: 100, blk: 103, li: 0, tx: '0xe1d', ...P });
    build(ops, '0xepr1', T0 + 11000, 'e1d');
    state(ops, '0xepr1', EPR_STATE_FIELDS, 'e1dState');
    build(ops, '0xepr1', T0 + 26500, 'e1AsOf');
    build(ops, '0xepr1', T0 + 10999, 'e1NegAge');
    build(ops, '0xepr1', NaN, 'e1NaN');
    build(ops, '0xepr1', Infinity, 'e1Inf');
    state(ops, '0xepr1', EPR_STATE_FIELDS, 'e1AfterNow');
    call(ops, 'callEarlyPullbackHoldFactors', { token: '0xepr1', now: T0 + 11000 }, 'e1Direct');
    call(ops, 'callEarlyPullbackHoldFactors', { token: '0xepr1', now: T0 + 26500 }, 'e1DirectAsOf');
    call(ops, 'callEarlyPullbackHoldFactors', { token: '0xepr1', now: T0 + 10999 }, 'e1DirectNegAge');
    call(ops, 'callEarlyPullbackHoldFactors', { token: '0xepr1', now: NaN }, 'e1DirectNaN');
    call(ops, 'callEarlyPullbackHoldFactors', { token: '0xepr1', now: Infinity }, 'e1DirectInf');

    // B. 相等高/相等低/严格低/新峰（§7.4 A2）
    reg(ops, '0xepr2', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xepr2', { wallet: '0xw', ts: T0, price: 1e-8, bnb: 0.3, tok: 30, blk: 200, li: 1, ...P });
    pt(ops, '0xepr2', { wallet: '0xw', ts: T0 + 2000, price: 0.8e-8, bnb: 0.05, tok: 5, blk: 201, li: 1, ...P });
    pt(ops, '0xepr2', { wallet: '0xw', ts: T0 + 4000, price: 0.8e-8, bnb: 0.05, tok: 5, blk: 202, li: 1, ...P });
    pt(ops, '0xepr2', { wallet: '0xw', ts: T0 + 6000, price: 1e-8, bnb: 0.05, tok: 5, blk: 203, li: 1, ...P });
    build(ops, '0xepr2', T0 + 6000, 'e2a');
    pt(ops, '0xepr2', { wallet: '0xw', ts: T0 + 8000, price: 0.7e-8, bnb: 0.05, tok: 5, blk: 204, li: 1, ...P });
    build(ops, '0xepr2', T0 + 10000, 'e2b');
    pt(ops, '0xepr2', { wallet: '0xw', ts: T0 + 12000, price: 1.2e-8, bnb: 0.4, tok: 40, blk: 205, li: 1, ...P });
    build(ops, '0xepr2', T0 + 12000, 'e2c');
    state(ops, '0xepr2', EPR_STATE_FIELDS, 'e2State');

    // C. 180s deque 边界（恰 180000 保留 / 180001 淘汰）+ 并列最低取最晚
    reg(ops, '0xepr180', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xepr180', { wallet: '0xw', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 300, li: 1, ...P });
    pt(ops, '0xepr180', { wallet: '0xw', ts: T0 + 180000, price: 0.9e-8, bnb: 0.2, tok: 20, blk: 301, li: 1, ...P });
    pt(ops, '0xepr180', { wallet: '0xw', ts: T0 + 180001, price: 1.1e-8, bnb: 0.3, tok: 30, blk: 302, li: 1, ...P });
    build(ops, '0xepr180', T0 + 180001, 'e180a');
    state(ops, '0xepr180', EPR_STATE_FIELDS, 'e180aState');

    reg(ops, '0xepr180eq', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xepr180eq', { wallet: '0xw', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 310, li: 1, ...P });
    pt(ops, '0xepr180eq', { wallet: '0xw', ts: T0 + 180000, price: 1.1e-8, bnb: 0.2, tok: 20, blk: 311, li: 1, ...P });
    build(ops, '0xepr180eq', T0 + 180000, 'e180eq');
    state(ops, '0xepr180eq', EPR_STATE_FIELDS, 'e180eqState');

    reg(ops, '0xepreq', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xepreq', { wallet: '0xw', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 320, li: 1, ...P });
    pt(ops, '0xepreq', { wallet: '0xw', ts: T0 + 1000, price: 0.8e-8, bnb: 0.1, tok: 10, blk: 321, li: 1, ...P });
    pt(ops, '0xepreq', { wallet: '0xw', ts: T0 + 2000, price: 0.8e-8, bnb: 0.1, tok: 10, blk: 322, li: 1, ...P });
    pt(ops, '0xepreq', { wallet: '0xw', ts: T0 + 3000, price: 1.1e-8, bnb: 0.2, tok: 20, blk: 323, li: 1, ...P });
    build(ops, '0xepreq', T0 + 3000, 'eEqLow');
    state(ops, '0xepreq', EPR_STATE_FIELDS, 'eEqLowState');

    // D. 数据面四子场景（§7.5#7）
    reg(ops, '0xepra', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xepra', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 400, li: 0, tx: '0xea1', ...P });
    build(ops, '0xepra', T0, 'eA0');
    state(ops, '0xepra', EPR_STATE_FIELDS, 'eA0State');
    pt(ops, '0xepra', { wallet: '0xB', ts: T0 + 1000, price: 1e-8, bnb: 0.0005, tok: 5, blk: 401, li: 0, tx: '0xea2', ...P });
    build(ops, '0xepra', T0 + 1000, 'eADust');
    state(ops, '0xepra', EPR_STATE_FIELDS, 'eADustState');
    pt(ops, '0xepra', { wallet: '0xC', ts: T0 + 2000, price: 1e-8, bnb: 0.1, tok: 10, blk: 402, li: 0, tx: '0xea3', price_outlier: true, ...P });
    build(ops, '0xepra', T0 + 2000, 'eAOutlier');
    state(ops, '0xepra', EPR_STATE_FIELDS, 'eAOutlierState');
    ptDefer(ops, '0xepra', { wallet: '0xD', ts: T0 + 3000, price: 1e-8, bnb: 0.0005, tok: 5, blk: 403, li: 0, tx: '0xea4', ...P });
    build(ops, '0xepra', T0 + 3000, 'eADustDefer');
    state(ops, '0xepra', EPR_STATE_FIELDS, 'eADustDeferState');

    reg(ops, '0xeprb', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprb', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.001, tok: 10, blk: 410, li: 1, ...P });
    build(ops, '0xeprb', T0, 'eB');
    state(ops, '0xeprb', EPR_STATE_FIELDS, 'eBState');
    call(ops, 'callEarlyPullbackHoldFactors', { token: '0xeprb', now: T0 }, 'eDirectNoPeak');

    reg(ops, '0xeprc', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprc', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 420, li: 1, ...P });
    pt(ops, '0xeprc', { wallet: '0xB', ts: T0 + 1000, price: 1e-8, bnb: 0.001, tok: 10, blk: 421, li: 1, ...P });
    build(ops, '0xeprc', T0 + 1000, 'eC');
    state(ops, '0xeprc', EPR_STATE_FIELDS, 'eCState');

    reg(ops, '0xeprd', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprd', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 430, li: 1, price_outlier: true, ...P });
    build(ops, '0xeprd', T0, 'eD');
    state(ops, '0xeprd', EPR_STATE_FIELDS, 'eDState');

    reg(ops, '0xepre', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xepre', { wallet: '0xA', ts: T0, price: 0, bnb: 0.1, tok: 10, blk: 440, li: 1, ...P });
    build(ops, '0xepre', T0, 'eE');
    state(ops, '0xepre', EPR_STATE_FIELDS, 'eEState');

    // 非可靠 0.0015/0.0012 入数据面
    reg(ops, '0xeprnr', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprnr', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.3, tok: 30, blk: 450, li: 1, ...P });
    pt(ops, '0xeprnr', { wallet: '0xA', ts: T0 + 1000, price: 1.05e-8, bnb: 0.0015, tok: 15, blk: 451, li: 1, ...P });
    pt(ops, '0xeprnr', { wallet: '0xA', type: 'sell', ts: T0 + 2000, price: 1.05e-8, bnb: 0.0012, tok: 12, blk: 452, li: 1, ...P });
    pt(ops, '0xeprnr', { wallet: '0xA', ts: T0 + 3000, price: 1.2e-8, bnb: 0.1, tok: 10, blk: 453, li: 1, ...P });
    build(ops, '0xeprnr', T0 + 3000, 'eNR');
    state(ops, '0xeprnr', EPR_STATE_FIELDS, 'eNRState');

    // DB price_outlier:false + 引擎 acceptPrice 拒绝行入数据面不入可靠链
    reg(ops, '0xeprrowfalse', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprrowfalse', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 500, li: 1, ...P });
    pt(ops, '0xeprrowfalse', { wallet: '0xA', ts: T0 + 500, price: 1e-8, bnb: 0.1, tok: 10, blk: 501, li: 1, ...P });
    pt(ops, '0xeprrowfalse', { wallet: '0xA', ts: T0 + 1000, price: 1e-8, bnb: 0.1, tok: 10, blk: 502, li: 1, ...P });
    pt(ops, '0xeprrowfalse', { wallet: '0xD', ts: T0 + 1500, price: 2e-5, bnb: 0.05, tok: 10, blk: 503, li: 1, price_outlier: false, ...P });
    build(ops, '0xeprrowfalse', T0 + 1500, 'eRowFalse');
    state(ops, '0xeprrowfalse', EPR_STATE_FIELDS, 'eRowFalseState');

    // chainLate 数据面照计、不入可靠链
    reg(ops, '0xeprlate', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprlate', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 600, li: 1, ...P });
    pt(ops, '0xeprlate', { wallet: '0xB', ts: T0 + 1000, price: 1.2e-8, bnb: 0.2, tok: 200, blk: 601, li: 1, ...P });
    pt(ops, '0xeprlate', { wallet: '0xA', type: 'sell', ts: T0 + 2000, price: 0.9e-8, bnb: 0.05, tok: 50, blk: 600, li: 2, ...P });
    build(ops, '0xeprlate', T0 + 2000, 'eLate');
    state(ops, '0xeprlate', EPR_STATE_FIELDS, 'eLateState');

    // outlier 行 walletNet 排除
    reg(ops, '0xeprout', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprout', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 700, li: 1, ...P });
    pt(ops, '0xeprout', { wallet: '0xB', ts: T0 + 1000, price: 1e-8, bnb: 0.5, tok: 500, blk: 701, li: 1, price_outlier: true, ...P });
    build(ops, '0xeprout', T0 + 1000, 'eOutWallet');
    state(ops, '0xeprout', EPR_STATE_FIELDS, 'eOutWalletState');

    // 重复 tickKey 去重（同 tx/li 两条价格行只登记 1 次 pending；两次 apply 仅第一次命中）
    reg(ops, '0xeprdup', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    {
        const tk1 = tickOf('0xeprdup', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 800, li: 3, tx: '0xdup', ...P });
        const tk2 = tickOf('0xeprdup', { wallet: '0xB', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 800, li: 3, tx: '0xdup', ...P });
        ptTick(ops, tk1, { emitFactors: false, deferWallet: true });
        ptTick(ops, tk2, { emitFactors: false, deferWallet: true });
        build(ops, '0xeprdup', T0, 'eDupPrice');
        state(ops, '0xeprdup', EPR_STATE_FIELDS, 'eDupPriceState');
        awtTick(ops, tk1, { emitFactors: false });
        build(ops, '0xeprdup', T0, 'eDupApply1');
        state(ops, '0xeprdup', EPR_STATE_FIELDS, 'eDupApply1State');
        awtTick(ops, tk1, { emitFactors: false });
        build(ops, '0xeprdup', T0, 'eDupApply2');
        state(ops, '0xeprdup', EPR_STATE_FIELDS, 'eDupApply2State');
    }

    // defer pending 乱序 apply / pendingCount>0 wave=null
    reg(ops, '0xeprd1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    {
        const t1 = tickOf('0xeprd1', { wallet: '0xA', ts: T0 + 1000, price: 1e-8, bnb: 0.1, tok: 100, blk: 200, li: 0, tx: '0xd1a', ...P });
        const t2 = tickOf('0xeprd1', { wallet: '0xB', ts: T0 + 2000, price: 1e-8, bnb: 0.1, tok: 100, blk: 201, li: 0, tx: '0xd1b', ...P });
        ptDefer(ops, '0xeprd1', { wallet: '0xA', ts: T0 + 1000, price: 1e-8, bnb: 0.1, tok: 100, blk: 200, li: 0, tx: '0xd1a', ...P });
        ptDefer(ops, '0xeprd1', { wallet: '0xB', ts: T0 + 2000, price: 1e-8, bnb: 0.1, tok: 100, blk: 201, li: 0, tx: '0xd1b', ...P });
        build(ops, '0xeprd1', T0 + 2000, 'ePendingBoth');
        state(ops, '0xeprd1', EPR_STATE_FIELDS, 'ePendingBothState');
        awtTick(ops, t2, { emitFactors: false });
        build(ops, '0xeprd1', T0 + 2000, 'ePendingT2');
        state(ops, '0xeprd1', EPR_STATE_FIELDS, 'ePendingT2State');
        awtTick(ops, t1, { emitFactors: false });
        build(ops, '0xeprd1', T0 + 2000, 'ePendingT1');
        state(ops, '0xeprd1', EPR_STATE_FIELDS, 'ePendingT1State');
    }

    // heap 晋升 / 惰性跳过 / 新峰 sync（r3 先于 r4 apply 形成 stale heap entry）
    reg(ops, '0xeprheap', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    {
        const rows = [
            tickOf('0xeprheap', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 100, li: 1, tx: '0xh1', ...P }),
            tickOf('0xeprheap', { wallet: '0xB', ts: T0 + 1000, price: 1e-8, bnb: 0.1, tok: 100, blk: 110, li: 1, tx: '0xh2', ...P }),
            tickOf('0xeprheap', { wallet: '0xC', ts: T0 + 2000, price: 1e-8, bnb: 0.1, tok: 100, blk: 120, li: 1, tx: '0xh3', ...P }),
            tickOf('0xeprheap', { wallet: '0xC', ts: T0 + 2500, price: 1e-8, bnb: 0.05, tok: 50, blk: 115, li: 1, tx: '0xh4', ...P }),
            tickOf('0xeprheap', { wallet: '0xD', ts: T0 + 3000, price: 1e-8, bnb: 0.1, tok: 100, blk: 130, li: 1, tx: '0xh5', ...P }),
        ];
        for (const r of rows) ptTick(ops, r, { emitFactors: false, deferWallet: true });
        build(ops, '0xeprheap', T0 + 3000, 'eHeapPrice');
        state(ops, '0xeprheap', EPR_STATE_FIELDS, 'eHeapPriceState');
        awtTick(ops, rows[0], { emitFactors: false });
        state(ops, '0xeprheap', EPR_STATE_FIELDS, 'eHeapApplyA');
        awtTick(ops, rows[1], { emitFactors: false });
        state(ops, '0xeprheap', EPR_STATE_FIELDS, 'eHeapApplyB');
        awtTick(ops, rows[2], { emitFactors: false });
        state(ops, '0xeprheap', EPR_STATE_FIELDS, 'eHeapApplyC120');
        awtTick(ops, rows[3], { emitFactors: false });
        state(ops, '0xeprheap', EPR_STATE_FIELDS, 'eHeapApplyC115');
        awtTick(ops, rows[4], { emitFactors: false });
        state(ops, '0xeprheap', EPR_STATE_FIELDS, 'eHeapApplyD');
        build(ops, '0xeprheap', T0 + 3000, 'eHeapAppliedAll');
        const r6 = tickOf('0xeprheap', { wallet: '0xE', ts: T0 + 5000, price: 1.5e-8, bnb: 0.2, tok: 200, blk: 200, li: 1, tx: '0xh6', ...P });
        ptTick(ops, r6, { emitFactors: false, deferWallet: true });
        build(ops, '0xeprheap', T0 + 5000, 'eHeapAfterPeak');
        state(ops, '0xeprheap', EPR_STATE_FIELDS, 'eHeapAfterPeakState');
        awtTick(ops, r6, { emitFactors: false });
        build(ops, '0xeprheap', T0 + 5000, 'eHeapAfterE');
        state(ops, '0xeprheap', EPR_STATE_FIELDS, 'eHeapAfterEState');
    }

    // -0：新峰净额 parseFloat((-0.00006).toFixed(4)) = -0
    reg(ops, '0xeprneg0', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprneg0', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.004, tok: 1, blk: 900, li: 1, ...P });
    pt(ops, '0xeprneg0', { wallet: '0xA', type: 'sell', ts: T0 + 1000, price: 2e-8, bnb: 0.00400006, tok: 1, blk: 901, li: 1, ...P });
    build(ops, '0xeprneg0', T0 + 1000, 'eNegZero');
    state(ops, '0xeprneg0', EPR_STATE_FIELDS, 'eNegZeroState');

    // prune 后复流：新 state 从空态起（非可靠 dust 行不建峰）
    reg(ops, '0xeprprune', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xeprprune', { wallet: '0xA', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 950, li: 1, ...P });
    build(ops, '0xeprprune', T0, 'ePruneBefore');
    state(ops, '0xeprprune', EPR_STATE_FIELDS, 'ePruneBeforeState');
    call(ops, 'pruneStaleTokens', { maxAgeMs: 1000, heldTokens: [], nowMs: T0 + 100000 }, 'ePruneCall');
    call(ops, 'getTokenState', { token: '0xeprprune', fields: ['_eprHasPeak'] }, 'ePruneGone');
    pt(ops, '0xeprprune', { wallet: '0xA', ts: T0 + 200000, price: 1e-8, bnb: 0.0005, tok: 5, blk: 960, li: 1, ...P });
    build(ops, '0xeprprune', T0 + 200000, 'ePruneRefeed');
    state(ops, '0xeprprune', EPR_STATE_FIELDS, 'ePruneRefeedState');

    // 纯函数：_eprTickKey / _eprKeyCmp
    call(ops, 'callEprTickKey', { tick: { tx_hash: '0xabc', log_index: 3, block_number: 5, timestamp: T0, trade_type: 'buy', bnb_amount: 0.1, token_amount: 5 } }, 'tickKey1');
    call(ops, 'callEprTickKey', { tick: { tx_hash: '0xabc', log_index: null, block_number: 5, timestamp: T0 } }, 'tickKey2');
    call(ops, 'callEprTickKey', { tick: { tx_hash: '', log_index: 3, block_number: 5, timestamp: T0 } }, 'tickKey3');
    call(ops, 'callEprTickKey', { tick: { tx_hash: null, log_index: null, block_number: null, timestamp: T0, trade_type: 'sell', bnb_amount: 0.5, token_amount: 0 } }, 'tickKey4');
    call(ops, 'callEprTickKey', { tick: { tx_hash: null, log_index: 0, block_number: 0, timestamp: T0 } }, 'tickKey5');
    const K1 = { bn: 10, li: 0, ts: 100, seq: 0 };
    const K2 = { bn: 9, li: 0, ts: 200, seq: 0 };
    const K3 = { bn: null, li: null, ts: 150, seq: 0 };
    const K4 = { bn: 1, li: 1, ts: 100, seq: 0 };
    const K5 = { bn: null, li: null, ts: 100, seq: 0 };
    call(ops, 'callEprKeyCmp', { a: K1, b: K2 }, 'cmp1');
    call(ops, 'callEprKeyCmp', { a: K2, b: K3 }, 'cmp2');
    call(ops, 'callEprKeyCmp', { a: null, b: K1 }, 'cmp3');
    call(ops, 'callEprKeyCmp', { a: null, b: null }, 'cmp4');
    call(ops, 'callEprKeyCmp', { a: K4, b: K5 }, 'cmp5');
    call(ops, 'callEprKeyCmp', { a: { bn: null, li: 5, ts: 100, seq: 0 }, b: K4 }, 'cmp6');
    call(ops, 'callEprKeyCmp', { a: { bn: 1, li: 1, ts: 100, seq: 2 }, b: { bn: 1, li: 1, ts: 100, seq: 1 } }, 'cmp7');

    return mkDef('fa-t4g-epr-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: 'EPR 五键 + 20 状态字段：首峰/相等高低/严格新峰/180s 边界/并列最低取最晚/数据面四子场景/outlier+price_outlier:false/chainLate/非可靠行/重复 tickKey 去重/defer pending 乱序/heap 晋升与惰性跳过/-0 upLegNetBnb/asOf 走钟+NaN/Inf/prune 复流/_eprTickKey/_eprKeyCmp',
        ops,
        notes: 'Rust 堆惰性判定按结构相等；fixture 不含 patch 同时种结构相同 firstBuyKey/pendingHeap（禁止组合）。-0 经 $jsNumber:"-0" 编码。',
    });
}

function checkEpr001(fx) {
    const e1a = dec(fx, 'e1a');
    assertHasAllT4g(e1a, 'epr.e1a');
    assertClose(e1a.upLegNetBnb, 0.1, 'e1a upLeg', 1e-9);
    assertEq(e1a.waveBuyerStillLongPct, 100, 'e1a wave');
    const e1b = dec(fx, 'e1b');
    assertClose(e1b.maxDrawdownFromPeakPct, 20, 'e1b mdd', 1e-9);
    assertClose(e1b.upLegNetBnb, 0.1, 'e1b upLeg latched', 1e-9);
    const e1c = dec(fx, 'e1c');
    assertClose(e1c.upLegNetBnb, 0.5, 'e1c upLeg new peak', 1e-9);
    assertClose(e1c.maxDrawdownFromPeakPct, 0, 'e1c mdd 0', 1e-9);
    const e1d = dec(fx, 'e1d');
    assertClose(e1d.maxDrawdownFromPeakPct, 16.67, 'e1d mdd', 1e-9);
    assertClose(e1d.waveBuyerStillLongPct, 66.7, 'e1d wave', 1e-9);
    assertClose(dec(fx, 'e1AsOf').postPeakLowAgeSec, 15.5, 'e1 asOf age', 1e-9);
    assertEq(dec(fx, 'e1NegAge').postPeakLowAgeSec, 0, 'e1 neg age clamp');
    assertEq(Number.isNaN(dec(fx, 'e1NaN').postPeakLowAgeSec), true, 'e1 NaN age');
    assertEq(dec(fx, 'e1Inf').postPeakLowAgeSec, Infinity, 'e1 Inf age');
    const e2a = dec(fx, 'e2a');
    assertClose(e2a.postPeakLowAgeSec, 4, 'e2a age', 1e-9);
    assertClose(e2a.reboundFromPostPeakLowPct, 25, 'e2a rebound', 1e-9);
    assertClose(e2a.upLegNetBnb, 0.3, 'e2a upLeg', 1e-9);
    const e2b = dec(fx, 'e2b');
    assertClose(e2b.postPeakLowAgeSec, 2, 'e2b age', 1e-9);
    assertClose(e2b.maxDrawdownFromPeakPct, 30, 'e2b mdd', 1e-9);
    const e2c = dec(fx, 'e2c');
    assertClose(e2c.upLegNetBnb, 0.45, 'e2c upLeg', 1e-9);
    const e180 = dec(fx, 'e180a');
    assertClose(e180.upLegNetBnb, 0.5, 'e180 180001 drops t0', 1e-9);
    const st180 = dec(fx, 'e180aState');
    assertEq(st180._eprRelDeque.length, 2, 'e180 deque len');
    const e180eq = dec(fx, 'e180eq');
    assertClose(e180eq.upLegNetBnb, 0.3, 'e180eq keeps t0', 1e-9);
    const eEq = dec(fx, 'eEqLow');
    assertClose(eEq.upLegNetBnb, 0.3, 'eEqLow equal-low keeps latest', 1e-9);
    const stEq = dec(fx, 'eEqLowState');
    assertEq(stEq._eprRelDeque[0].ts, T0 + 2000, 'eEqLow deque latest ts');
    // 数据面场景
    const eADust = dec(fx, 'eADustState');
    assertEq(eADust._eprRowSeq, 1, 'dust seq unchanged');
    assertClose(eADust._eprCumBuy, 0.1, 'dust cumBuy', 1e-12);
    assertEq(eADust._eprWalletNet.has('0xb'), false, 'dust wallet excluded');
    const eAOut = dec(fx, 'eAOutlierState');
    assertEq(eAOut._eprRowSeq, 1, 'outlier seq unchanged');
    assertClose(eAOut._eprCumBuy, 0.1, 'outlier cumBuy', 1e-12);
    assertEq(eAOut._eprWalletNet.has('0xc'), false, 'outlier wallet excluded');
    assertEq(dec(fx, 'eADustDeferState')._eprPendingCount, 0, 'dust defer no pending');
    const eB = dec(fx, 'eBState');
    assertEq(eB._eprRowSeq, 1, 'eB rowSeq 1');
    assertClose(eB._eprCumBuy, 0.001, 'eB cumBuy', 1e-12);
    assertEq(eB._eprHasPeak, false, 'eB no peak');
    assertEq(eB._eprWalletNet.get('0xa'), 10, 'eB walletNet');
    const eC = dec(fx, 'eCState');
    assertEq(eC._eprRowSeq, 2, 'eC rowSeq 2');
    assertClose(eC._eprCumBuy, 0.101, 'eC cumBuy', 1e-12);
    assertEq(dec(fx, 'eDState')._eprRowSeq, 0, 'eD outlier first seq0');
    assertEq(dec(fx, 'eDState')._eprHasPeak, false, 'eD no peak');
    assertEq(dec(fx, 'eEState')._eprRowSeq, 0, 'eE price0 seq0');
    assertClose(dec(fx, 'eNR').upLegNetBnb, 0.4003, 'eNR upLeg', 1e-9);
    const eRF = dec(fx, 'eRowFalseState');
    assertEq(eRF._eprRowSeq, 4, 'rowfalse seq4');
    assertClose(eRF._eprCumBuy, 0.35, 'rowfalse cumBuy', 1e-9);
    assertEq(eRF._eprPeakPrice, 1e-8, 'rowfalse peak unchanged');
    const eLate = dec(fx, 'eLateState');
    assertClose(eLate._eprPeakPrice, 1.2e-8, 'late peak', 1e-18);
    assertClose(eLate._eprCumSell, 0.05, 'late cumSell', 1e-12);
    assertEq(eLate._eprRowSeq, 3, 'late seq3');
    assertEq(dec(fx, 'eOutWalletState')._eprWalletNet.has('0xb'), false, 'out wallet excluded');
    // dup tickKey
    const dupP = dec(fx, 'eDupPriceState');
    assertEq(dupP._eprPendingCount, 1, 'dup pending 1');
    assertEq(dupP._eprRowSeq, 2, 'dup rowSeq 2');
    assertEq(dec(fx, 'eDupApply1').waveBuyerStillLongPct, 100, 'dup apply1 wave');
    assertEq(dec(fx, 'eDupApply2').waveBuyerStillLongPct, 100, 'dup apply2 wave unchanged');
    assertEq(dec(fx, 'eDupApply2State')._eprPendingCount, 0, 'dup pending 0');
    // pending
    assertEq(dec(fx, 'ePendingBoth').waveBuyerStillLongPct, null, 'pending wave null');
    assertEq(dec(fx, 'ePendingT2').waveBuyerStillLongPct, null, 'pending t2 wave null');
    assertEq(dec(fx, 'ePendingT1').waveBuyerStillLongPct, 100, 'pending t1 wave');
    // heap
    assertEq(dec(fx, 'eHeapAfterPeak').waveBuyerStillLongPct, null, 'heap after peak pending→null');
    const hp = dec(fx, 'eHeapAfterPeakState');
    assertEq(hp._eprWaveBuyerCount, 4, 'heap promotions + lazy skip buyers=4');
    assertEq(hp._eprPendingHeap.length, 0, 'heap empty after sync');
    assertEq(dec(fx, 'eHeapAfterE').waveBuyerStillLongPct, 100, 'heap after E wave');
    const he = dec(fx, 'eHeapAfterEState');
    assertEq(he._eprWaveBuyerCount, 5, 'heap buyers 5');
    // -0
    assertEq(Object.is(dec(fx, 'eNegZero').upLegNetBnb, -0), true, 'upLegNetBnb -0');
    assertEq(Object.is(dec(fx, 'eNegZeroState')._eprUpLegNetBnb, -0), true, 'state upLegNetBnb -0');
    // prune
    assertEq(dec(fx, 'ePruneGone'), null, 'prune gone');
    const pr = dec(fx, 'ePruneRefeedState');
    assertEq(pr._eprHasPeak, false, 'prune refeed no peak');
    assertEq(pr._eprRowSeq, 0, 'prune refeed rowSeq0');
    // direct helper
    const ed = dec(fx, 'e1Direct');
    const e1dBuild = dec(fx, 'e1d');
    for (const k of ['postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct', 'upLegNetBnb', 'waveBuyerStillLongPct']) {
        assertEq(ed[k], e1dBuild[k], `e1Direct ${k}`);
    }
    assertEq(Object.keys(ed).length, 5, 'e1Direct 5 keys');
    assertClose(dec(fx, 'e1DirectAsOf').postPeakLowAgeSec, 15.5, 'e1DirectAsOf', 1e-9);
    assertEq(dec(fx, 'e1DirectNegAge').postPeakLowAgeSec, 0, 'e1DirectNegAge');
    assertEq(Number.isNaN(dec(fx, 'e1DirectNaN').postPeakLowAgeSec), true, 'e1DirectNaN');
    assertEq(dec(fx, 'e1DirectInf').postPeakLowAgeSec, Infinity, 'e1DirectInf');
    const enp = dec(fx, 'eDirectNoPeak');
    assertEq(enp.postPeakLowAgeSec, null, 'eDirectNoPeak null');
    assertEq(enp.upLegNetBnb, null, 'eDirectNoPeak upLeg null');
    // pure funcs
    assertEq(dec(fx, 'tickKey1'), 't|0xabc|3', 'tickKey1');
    assertEq(dec(fx, 'tickKey2'), 't|0xabc|', 'tickKey2');
    assertEq(dec(fx, 'tickKey3'), 'b|5|3', 'tickKey3');
    assertEq(dec(fx, 'tickKey4'), 'f|||1700000000000|sell|0.5|0', 'tickKey4');
    assertEq(dec(fx, 'tickKey5'), 'b|0|0', 'tickKey5');
    assertEq(dec(fx, 'cmp1'), 1, 'cmp1');
    assertEq(dec(fx, 'cmp2'), 50, 'cmp2');
    assertEq(dec(fx, 'cmp3'), -1, 'cmp3');
    assertEq(dec(fx, 'cmp4'), 0, 'cmp4');
    assertEq(dec(fx, 'cmp5'), 0, 'cmp5');
    assertEq(dec(fx, 'cmp7'), 1, 'cmp7 seq');
}

// ───────────────────────── 4. fa-t4g-postpeak-001 ─────────────────────────

function buildPostpeak001() {
    const ops = [];
    const P = { platform: 'flap' };

    // 独立段 A：patch _relHighestPriceBnb=1.0 隔离 T4c 峰链（_postPeakReset 恒 false）
    // 首 tick 用卖单设 firstTickAt（不计 postPeakBuy），随后买卖/小单恰线/chainLate/600s 恰线
    reg(ops, '0xpp1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xpp1', { _relHighestPriceBnb: 1.0 });
    pt(ops, '0xpp1', { type: 'sell', wallet: '0xa', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 100, ...P });
    pt(ops, '0xpp1', { type: 'buy', wallet: '0xa', ts: T0 + 1000, price: 0.9e-8, bnb: 0.079, tok: 8, blk: 101, ...P });
    pt(ops, '0xpp1', { type: 'sell', wallet: '0xa', ts: T0 + 2000, price: 0.9e-8, bnb: 0.5, tok: 50, blk: 102, ...P });
    pt(ops, '0xpp1', { type: 'buy', wallet: '0xa', ts: T0 + 3000, price: 0.9e-8, bnb: 0.08, tok: 8, blk: 103, ...P });
    pt(ops, '0xpp1', { type: 'buy', wallet: '0xa', ts: T0 + 4000, price: 0.9e-8, bnb: 0.1, tok: 10, blk: 104, ...P });
    pt(ops, '0xpp1', { type: 'buy', wallet: '0xa', ts: T0 + 5000, price: 0.9e-8, bnb: 0.2, tok: 20, blk: 1, ...P }); // chainLate
    build(ops, '0xpp1', T0 + 5000, 'ppMid');
    state(ops, '0xpp1', POSTPEAK_STATE_FIELDS, 'ppMidState');
    pt(ops, '0xpp1', { type: 'buy', wallet: '0xa', ts: T0 + 600000, price: 0.9e-8, bnb: 0.5, tok: 50, blk: 200, ...P });
    pt(ops, '0xpp1', { type: 'buy', wallet: '0xa', ts: T0 + 601000, price: 0.9e-8, bnb: 0.2, tok: 20, blk: 201, ...P });
    build(ops, '0xpp1', T0 + 601000, 'pp600');
    state(ops, '0xpp1', POSTPEAK_STATE_FIELDS, 'pp600State');

    // 小单 0.08/0.1 恰线 + 份额 null 规则 + 非可靠/离群照计
    reg(ops, '0xppdust', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xppdust', { _relHighestPriceBnb: 1.0 });
    pt(ops, '0xppdust', { type: 'sell', ts: T0, price: 1e-8, bnb: 0.1, blk: 100, ...P });
    pt(ops, '0xppdust', { type: 'buy', wallet: '0xb', ts: T0 + 1000, price: 2e-8, bnb: 0.0005, tok: 5, blk: 101, ...P });
    build(ops, '0xppdust', T0 + 1000, 'ppDust');
    state(ops, '0xppdust', POSTPEAK_STATE_FIELDS, 'ppDustState');

    reg(ops, '0xppout', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xppout', { _relHighestPriceBnb: 1.0 });
    pt(ops, '0xppout', { type: 'sell', ts: T0, price: 1e-8, bnb: 0.1, blk: 110, ...P });
    pt(ops, '0xppout', { type: 'buy', ts: T0 + 1000, price: 1e-8, bnb: 0.1, tok: 10, blk: 111, ...P });
    pt(ops, '0xppout', { type: 'buy', ts: T0 + 2000, price: 1e-8, bnb: 0.1, tok: 10, blk: 112, ...P });
    pt(ops, '0xppout', { type: 'buy', ts: T0 + 3000, price: 2e-5, bnb: 0.05, tok: 10, blk: 113, ...P });
    build(ops, '0xppout', T0 + 3000, 'ppOutlier');
    state(ops, '0xppout', POSTPEAK_STATE_FIELDS, 'ppOutlierState');

    // 份额不对称守卫（patch state）
    reg(ops, '0xppnull', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    build(ops, '0xppnull', T0 + 1000, 'ppNull');
    reg(ops, '0xppasym1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xppasym1', { _postPeakBuyBnb: 0, _postPeakBuyCnt: 1, _postPeakSmallBuyBnb08: 0, _postPeakSmallBuyCnt10: 0 });
    build(ops, '0xppasym1', T0 + 1000, 'ppAsym1');
    reg(ops, '0xppasym2', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xppasym2', { _postPeakBuyBnb: 0.5, _postPeakBuyCnt: 1, _postPeakSmallBuyBnb08: 0, _postPeakSmallBuyCnt10: 0 });
    build(ops, '0xppasym2', T0 + 1000, 'ppAsym2');
    reg(ops, '0xppasym3', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xppasym3', { _postPeakBuyBnb: 0.5, _postPeakBuyCnt: 0, _postPeakSmallBuyBnb08: 0, _postPeakSmallBuyCnt10: 0 });
    build(ops, '0xppasym3', T0 + 1000, 'ppAsym3');

    // 纯函数 postPeakLiqPctOf 全表 + 稀疏洞/undefined/非数组
    const secTables = [
        [10, 4, 2, 2], [10], [10, 0, 0], [], null,
        [1, 2, 3, 4, 8, 0, 2, 6], [5, 5, 1], [3, 3],
        [null, 10, null, 4, null, 2, 2, null],
        [undefined, 10, undefined, 4, undefined, 2, 2],
        undefined,
        { 0: 10 },
    ];
    secTables.forEach((arr, i) => {
        const fields = {};
        if (arr !== undefined) fields.secVol = arr;
        else fields.secVol = undefined;
        call(ops, 'callPostPeakLiqPctOf', fields, `ppLiqOf${i}`);
    });

    // 集成段（requires T4c）：真实首峰 reset / 新峰清零 / 等价位照计 / chainLate 排除 / dust 照计 / defer 直推
    reg(ops, '0xppint1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xppint1', { wallet: '0xa', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 100, ...P });
    build(ops, '0xppint1', T0, 'ppIntFirstPeak');
    state(ops, '0xppint1', POSTPEAK_STATE_FIELDS, 'ppIntFirstPeakState');
    pt(ops, '0xppint1', { wallet: '0xa', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 5, blk: 101, ...P });
    build(ops, '0xppint1', T0 + 1000, 'ppIntCount');
    pt(ops, '0xppint1', { wallet: '0xa', ts: T0 + 2000, price: 1.2e-8, bnb: 0.3, tok: 30, blk: 102, ...P });
    build(ops, '0xppint1', T0 + 2000, 'ppIntNewPeakReset');
    state(ops, '0xppint1', POSTPEAK_STATE_FIELDS, 'ppIntNewPeakState');
    pt(ops, '0xppint1', { wallet: '0xa', ts: T0 + 3000, price: 1.2e-8, bnb: 0.02, tok: 2, blk: 103, ...P }); // 等价位照计
    build(ops, '0xppint1', T0 + 3000, 'ppIntEqualPrice');

    reg(ops, '0xppint2', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xppint2', { wallet: '0xa', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 110, ...P });
    pt(ops, '0xppint2', { wallet: '0xa', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 5, blk: 111, ...P });
    pt(ops, '0xppint2', { wallet: '0xa', ts: T0 + 2000, price: 0.9e-8, bnb: 0.5, tok: 50, blk: 1, ...P }); // chainLate
    build(ops, '0xppint2', T0 + 2000, 'ppIntChainLate');

    reg(ops, '0xppint3', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xppint3', { wallet: '0xa', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 120, ...P });
    pt(ops, '0xppint3', { wallet: '0xa', ts: T0 + 1000, price: 0.9e-8, bnb: 0.0005, tok: 5, blk: 121, ...P });
    build(ops, '0xppint3', T0 + 1000, 'ppIntDust');

    // defer vs direct（给定同 T4c reset 序列）
    for (const [tok, mode] of [['0xppintD', 'direct'], ['0xppintF', 'defer']]) {
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
        const seq = [
            { wallet: '0xa', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 130, tx: `${tok}1`, li: 1 },
            { wallet: '0xa', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 5, blk: 131, tx: `${tok}2`, li: 1 },
            { wallet: '0xa', type: 'sell', ts: T0 + 2000, price: 0.9e-8, bnb: 0.02, tok: 2, blk: 132, tx: `${tok}3`, li: 1 },
            { wallet: '0xa', ts: T0 + 3000, price: 0.9e-8, bnb: 0.08, tok: 8, blk: 133, tx: `${tok}4`, li: 1 },
        ];
        if (mode === 'direct') {
            for (const r of seq) ptTick(ops, tickOf(tok, { ...r, ...P }), { emitFactors: false });
        } else {
            for (const r of seq) ptTick(ops, tickOf(tok, { ...r, ...P }), { emitFactors: false, deferWallet: true });
            for (const r of seq) awtTick(ops, tickOf(tok, { ...r, ...P }), { emitFactors: false });
        }
        build(ops, tok, T0 + 3000, `ppInt${mode}`);
        state(ops, tok, POSTPEAK_STATE_FIELDS, `ppInt${mode}State`);
    }

    // events：direct 1 条 + defer 价格段/钱包段各 1 条
    reg(ops, '0xppevt', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    ptTick(ops, tickOf('0xppevt', { wallet: '0xa', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 140, tx: '0xpe1', li: 1, ...P }), {});
    ptTick(ops, tickOf('0xppevt', { wallet: '0xa', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 5, blk: 141, tx: '0xpe2', li: 1, ...P }), { deferWallet: true });
    awtTick(ops, tickOf('0xppevt', { wallet: '0xa', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 5, blk: 141, tx: '0xpe2', li: 1, ...P }), {});

    return mkDef('fa-t4g-postpeak-001', {
        scope: 'both',
        requires: ['T4c'],
        description: '峰后流动性/峰后买入：independent 段 patch _relHighestPriceBnb=1.0 隔离 T4c（_secVol 买卖/尘/chainLate/600s 恰线/负 sec 与 >600 不写；postPeak 累计 0.08/0.1 恰线、chainLate 排除、尘/离群照计、600s 恰线；份额不对称守卫 null；postPeakLiqPctOf 全表+稀疏洞/undefined/非数组）；integration 段（T4c）首峰不计/新峰清零/等价位照计/chainLate 排除/dust 照计/defer≡direct + events',
        ops,
        eventsExpectCount: 3,
        notes: 'scope both：independent 段不依赖 T4c reset 信号（patch _relHighestPriceBnb 隔离）；integration 段需 T4c 峰链（requires ["T4c"]）。',
    });
}

function checkPostpeak001(fx) {
    const mid = dec(fx, 'ppMid');
    assertHasAllT4g(mid, 'postpeak.ppMid');
    assertClose(mid.postPeakBuyBnb, 0.259, 'ppMid buyBnb', 1e-9);
    assertClose(mid.postPeakSmallBuyShareBnbPct, 30.5, 'ppMid smallBnbPct', 1e-9);
    assertClose(mid.postPeakSmallBuyShareCntPct, 66.67, 'ppMid smallCntPct', 1e-9);
    assertClose(mid.postPeakLiqPct, 20, 'ppMid liqPct', 1e-9);
    const midSt = dec(fx, 'ppMidState');
    assertEq(midSt._secVol.length, 6, 'ppMid secVol len6');
    assertClose(midSt._secVol[5], 0.2, 'ppMid chainLate in secVol', 1e-12);
    const p600 = dec(fx, 'pp600');
    assertClose(p600.postPeakBuyBnb, 0.759, 'pp600 buyBnb', 1e-9);
    assertClose(p600.postPeakSmallBuyShareBnbPct, 10.41, 'pp600 bnbPct', 1e-9);
    assertClose(p600.postPeakSmallBuyShareCntPct, 50, 'pp600 cntPct', 1e-9);
    assertClose(p600.postPeakLiqPct, 30, 'pp600 liqPct', 1e-9);
    const p600st = dec(fx, 'pp600State');
    assertEq(p600st._secVol.length, 601, 'pp600 secVol len601');
    assertEq(p600st._secVol[6], null, 'pp600 hole→null');
    assertClose(p600st._secVol[600], 0.5, 'pp600 sec600', 1e-12);
    assertClose(dec(fx, 'ppDust').postPeakBuyBnb, 0.0005, 'ppDust buy', 1e-9);
    assertClose(dec(fx, 'ppDust').postPeakSmallBuyShareBnbPct, 100, 'ppDust bnbPct', 1e-9);
    assertClose(dec(fx, 'ppOutlier').postPeakBuyBnb, 0.25, 'ppOutlier buy', 1e-9);
    const pn = dec(fx, 'ppNull');
    assertEq(pn.postPeakBuyBnb, 0, 'ppNull buy0');
    assertEq(pn.postPeakSmallBuyShareBnbPct, null, 'ppNull bnbPct null');
    assertEq(pn.postPeakSmallBuyShareCntPct, null, 'ppNull cntPct null');
    assertEq(pn.postPeakLiqPct, null, 'ppNull liqPct null');
    assertEq(dec(fx, 'ppAsym1').postPeakSmallBuyShareBnbPct, null, 'ppAsym1 bnbPct null (double guard)');
    assertEq(dec(fx, 'ppAsym1').postPeakSmallBuyShareCntPct, 0, 'ppAsym1 cntPct 0');
    assertEq(dec(fx, 'ppAsym2').postPeakSmallBuyShareBnbPct, 0, 'ppAsym2 bnbPct 0');
    assertEq(dec(fx, 'ppAsym3').postPeakSmallBuyShareBnbPct, null, 'ppAsym3 bnbPct null');
    assertEq(dec(fx, 'ppAsym3').postPeakSmallBuyShareCntPct, null, 'ppAsym3 cntPct null');
    // postPeakLiqPctOf
    const expectLiqOf = [20, null, null, null, null, 50, 60, 100, 20, 20, null, null];
    expectLiqOf.forEach((v, i) => assertEq(dec(fx, `ppLiqOf${i}`), v, `ppLiqOf${i}`));
    // integration (T4c)
    assertEq(dec(fx, 'ppIntFirstPeak').postPeakBuyBnb, 0, 'int first peak excluded');
    assertClose(dec(fx, 'ppIntCount').postPeakBuyBnb, 0.05, 'int count', 1e-9);
    assertEq(dec(fx, 'ppIntNewPeakReset').postPeakBuyBnb, 0, 'int new peak reset');
    const nst = dec(fx, 'ppIntNewPeakState');
    assertEq(nst._postPeakBuyBnb, 0, 'int counters reset bnb');
    assertEq(nst._postPeakBuyCnt, 0, 'int counters reset cnt');
    assertClose(dec(fx, 'ppIntEqualPrice').postPeakBuyBnb, 0.02, 'int equal price counts', 1e-9);
    assertClose(dec(fx, 'ppIntChainLate').postPeakBuyBnb, 0.05, 'int chainLate excluded', 1e-9);
    assertClose(dec(fx, 'ppIntDust').postPeakBuyBnb, 0.0005, 'int dust counts', 1e-9);
    const d = dec(fx, 'ppIntdirect');
    const f = dec(fx, 'ppIntdefer');
    for (const k of ['postPeakBuyBnb', 'postPeakSmallBuyShareBnbPct', 'postPeakSmallBuyShareCntPct']) {
        assertEq(d[k], f[k], `defer vs direct ${k}`);
    }
    // events
    assertEq(fx.events.length, 3, 'events len3');
    const evs = fx.events.map((e) => decode(e));
    assertEq(evs[0].factors.postPeakBuyBnb, 0, 'event0 first peak excluded');
    assertClose(evs[1].factors.postPeakBuyBnb, 0.05, 'event1 defer price stage', 1e-9);
    assertClose(evs[2].factors.postPeakBuyBnb, 0.05, 'event2 defer wallet stage', 1e-9);
}

// ───────────────────────── 5. fa-t4g-market-001 ─────────────────────────

function buildMarket001() {
    const ops = [];
    const P = { platform: 'flap' };
    const mc = (fp) => cfg({ marketMinCohort: 1, ...fp });

    // S0 feed off
    call(ops, 'getMarketRegistrySize', {}, 'regOff0');
    reg(ops, 'MK0', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'MK0', { ts: TM, price: 1e-8, bnb: 0.01, blk: 100, wallet: '0xwx', ...P });
    build(ops, 'MK0', TM, 'offBuild');
    call(ops, 'computeMarketSnapshot', { now: TM }, 'offSnap');
    call(ops, 'getMarketRegistrySize', {}, 'regOff1');

    // feed on 无 tick 快照
    call(ops, 'setMarketFeedEnabled', { on: true });
    call(ops, 'getMarketRegistrySize', {}, 'regOn0');
    call(ops, 'computeMarketSnapshot', { now: TM }, 'noTickSnap');
    reg(ops, 'MKempty', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    build(ops, 'MKempty', TM, 'noTickBuild');

    // 基本流量 + 钱包 mask + 同分钟 memo + 下分钟解冻 + 跨实例冻结
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'a', { createdAtMs: TM - 1000, totalSupply: 1e9, platform: 'flap' });
    reg(ops, 'b', { createdAtMs: TM - 1000, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'a', { ts: TM + 1000, price: 1e-8, bnb: 0.3, blk: 10, wallet: 'Wa', ...P });
    pt(ops, 'a', { ts: TM + 2000, price: 1.2e-8, bnb: 0.5, blk: 11, wallet: 'Wb', ...P });
    pt(ops, 'a', { ts: TM + 3000, price: 0.9e-8, bnb: 0.2, blk: 12, type: 'sell', wallet: 'Wa', ...P });
    pt(ops, 'b', { ts: TM + 4000, price: 1e-8, bnb: 0.6, blk: 13, wallet: 'Wc', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 5000 }, 'basicSnap');
    build(ops, 'a', TM + 5000, 'basicBuild');
    pt(ops, 'a', { ts: TM + 6000, price: 1e-8, bnb: 9, blk: 14, wallet: 'Wd', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 7000 }, 'sameMinuteSnap');
    build(ops, 'a', TM + 7000, 'sameMinuteBuild');
    call(ops, 'computeMarketSnapshot', { now: TM + MIN + 1000 }, 'nextMin');
    newFa(ops, 'other', mc(), TM);
    reg(ops, 'c', { createdAtMs: TM + MIN + 1000, totalSupply: 1e9, platform: 'flap' }, 'other');
    pt(ops, 'c', { ts: TM + MIN + 2000, price: 1e-8, bnb: 0.5, blk: 20, wallet: 'We', ...P }, 'other');
    call(ops, 'computeMarketSnapshot', { now: TM + MIN + 3000 }, 'otherSameMinuteSnap', 'other');
    call(ops, 'getMarketRegistrySize', {}, 'otherRegSize', 'other');
    call(ops, 'computeMarketSnapshot', { now: TM + 2 * MIN + 1000 }, 'next2Snap', 'other');

    // 11 分钟环滑窗 + 窗内旧分钟累加 + 窗外旧分钟丢弃 + lastTs 回拨
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'ring', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    for (let k = 0; k <= 12; k++) {
        pt(ops, 'ring', { ts: TM + k * MIN + 1000, price: 1e-8, bnb: 0.1, blk: 1000 + k, wallet: `w${k}`, tx: `0xrg${k}`, li: 1, ...P });
    }
    call(ops, 'computeMarketSnapshot', { now: TM + 12 * MIN + 30000 }, 'ring12');
    pt(ops, 'ring', { ts: TM + 5 * MIN + 20000, price: 1e-8, bnb: 5.0, blk: 1100, wallet: 'w5', tx: '0xrgLate5', li: 1, ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 13 * MIN + 30000 }, 'ring13');
    pt(ops, 'ring', { ts: TM + 1 * MIN + 20000, price: 1e-8, bnb: 7.0, blk: 1101, wallet: 'w1', tx: '0xrgOld1', li: 1, ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 14 * MIN + 30000 }, 'ring14');

    // newborn 60m 恰 / 60m+1（fresh feed 隔离，避免分钟 memo）
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'nb1', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'nb1', { ts: TM, price: 1e-8, bnb: 0.1, blk: 30, wallet: 'wnb', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 60 * MIN }, 'nb60');
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'nb2', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'nb2', { ts: TM, price: 1e-8, bnb: 0.1, blk: 31, wallet: 'wnb', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 60 * MIN + 1 }, 'nb60p1');

    // cohort 10m/40m 边界（fresh 隔离）
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'co1', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'co1', { ts: TM, price: 1e-8, bnb: 0.1, blk: 40, wallet: 'wco', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 10 * MIN - 1 }, 'cohortBefore10m');
    call(ops, 'computeMarketSnapshot', { now: TM + 10 * MIN }, 'cohortAt10m');
    call(ops, 'computeMarketSnapshot', { now: TM + 40 * MIN }, 'cohortAt40m');
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'co2', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'co2', { ts: TM, price: 1e-8, bnb: 0.1, blk: 41, wallet: 'wco', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 40 * MIN + 1 }, 'cohortAt40mP1');

    // death 540s 边界（birth TM-20m，首 tick TM 注册）
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'd1', { createdAtMs: TM - 20 * MIN, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'd1', { ts: TM, price: 1e-8, bnb: 0.1, blk: 50, wallet: 'wd', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 539999 }, 'deathBefore');
    call(ops, 'computeMarketSnapshot', { now: TM + 540000 }, 'deathExact');
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'd2', { createdAtMs: TM - 20 * MIN, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'd2', { ts: TM, price: 1e-8, bnb: 0.1, blk: 51, wallet: 'wd', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 540001 }, 'deathPlus1');

    // rocket / youngMean（3 成熟票，mc3 minCohort=3）
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    newFa(ops, 'mc3', mc({ marketMinCohort: 3, marketMatureMs: 10 * MIN, marketCohortWinMs: 40 * MIN }), TM);
    for (const [tok, p2] of [['m1', 2e-8], ['m2', 1.5e-8], ['m3', null]]) {
        reg(ops, tok, { createdAtMs: TM - 11 * MIN, totalSupply: 1e9, platform: 'flap' });
        pt(ops, tok, { ts: TM, price: 1e-8, bnb: 0.1, blk: 60 + (tok === 'm2' ? 5 : tok === 'm3' ? 9 : 0), wallet: `w${tok}`, ...P });
        if (p2 !== null) {
            pt(ops, tok, { ts: TM + 1000, price: p2, bnb: 0.1, blk: 61 + (tok === 'm2' ? 5 : 0), wallet: `w${tok}`, ...P });
        }
    }
    call(ops, 'computeMarketSnapshot', { now: TM + 6000 }, 'rocketSnap', 'mc3');

    // minCohort 门槛（1<2 null → 2>=2 有证据零值）
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    newFa(ops, 'mc2', mc({ marketMinCohort: 2, marketMatureMs: 10 * MIN, marketCohortWinMs: 40 * MIN }), TM);
    reg(ops, 'g1', { createdAtMs: TM - 11 * MIN, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'g1', { ts: TM, price: 1e-8, bnb: 0.1, blk: 70, wallet: 'wg1', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 6000 }, 'minCohortShort', 'mc2');
    reg(ops, 'g2', { createdAtMs: TM - 11 * MIN, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'g2', { ts: TM, price: 1e-8, bnb: 0.1, blk: 71, wallet: 'wg2', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + MIN + 6000 }, 'minCohortEnough', 'mc2');

    // flowBsRatio 边界 + bnb=0 tick
    for (const sc of [
        { tok: 'fr1', tick: { type: 'sell', bnb: 0.99 }, id: 'flowSell099' },
        { tok: 'fr2', tick: { type: 'sell', bnb: 1.0 }, id: 'flowSell1' },
        { tok: 'fr3', tick: { type: 'buy', bnb: 0.3 }, id: 'flowBuy03' },
    ]) {
        call(ops, 'setMarketFeedEnabled', { on: false });
        call(ops, 'setMarketFeedEnabled', { on: true });
        reg(ops, sc.tok, { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
        pt(ops, sc.tok, { ts: TM + 1000, price: 1e-8, bnb: sc.tick.bnb, type: sc.tick.type, blk: 80, wallet: 'wfr', ...P });
        if (sc.tok === 'fr3') pt(ops, 'fr3', { ts: TM + 1500, price: 1e-8, bnb: 1.0, type: 'sell', blk: 81, wallet: 'wfr', ...P });
        call(ops, 'computeMarketSnapshot', { now: TM + 2000 }, sc.id);
    }
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'fr4', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'fr4', { ts: TM + 1000, price: 1e-8, bnb: 0, type: 'buy', blk: 82, wallet: 'wz', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 2000 }, 'flowBnbZero');

    // TTL 65m 恰 / +1
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'ttl1', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'ttl1', { ts: TM, price: 1e-8, bnb: 0.1, blk: 90, wallet: 'wt', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'ttlReg1');
    pt(ops, 'ttl1', { ts: TM + 65 * MIN, price: 1e-8, bnb: 0.1, blk: 91, wallet: 'wt', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'ttl65mExact');
    pt(ops, 'ttl1', { ts: TM + 65 * MIN + 1, price: 1e-8, bnb: 0.1, blk: 92, wallet: 'wt', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'ttl65mPlus1');

    // 出生注册门 40m 恰/41m + 老票 startedAt
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'bg1', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'bg1', { ts: TM + 40 * MIN, price: 1e-8, bnb: 0.1, blk: 95, wallet: 'wb', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'birth40mExact');
    reg(ops, 'bg2', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'bg2', { ts: TM + 41 * MIN, price: 1e-8, bnb: 0.1, blk: 96, wallet: 'wb', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'birth41m');
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'old1', { createdAtMs: TM - 50 * MIN, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'old1', { ts: TM, price: 1e-8, bnb: 0.1, blk: 97, wallet: 'wo', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'oldTicketSize');
    call(ops, 'computeMarketSnapshot', { now: TM + 1000 }, 'oldTicketSnap');
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'zero', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    patch(ops, 'zero', { createdAtMs: 0 });
    pt(ops, 'zero', { ts: TM, price: 1e-8, bnb: 0.1, blk: 98, wallet: 'wz0', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'birthZeroPatch');

    // feed off 首 tick → 再 on 同 token 不入册
    call(ops, 'setMarketFeedEnabled', { on: false });
    reg(ops, 'late', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'late', { ts: TM, price: 1e-8, bnb: 0.1, blk: 99, wallet: 'wl', ...P });
    call(ops, 'setMarketFeedEnabled', { on: true });
    pt(ops, 'late', { ts: TM + 1000, price: 1e-8, bnb: 0.1, blk: 100, wallet: 'wl', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'feedOffFirstTickNoReg');

    // prune 复活不重计（write-once）
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'rev', { createdAtMs: TM, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'rev', { ts: TM, price: 1e-8, bnb: 0.1, blk: 105, wallet: 'wrv', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'revReg1');
    call(ops, 'pruneStaleTokens', { maxAgeMs: 1000, heldTokens: [], nowMs: TM + 100000 }, 'revPrune');
    call(ops, 'getTokenState', { token: 'rev', fields: ['firstTickAt'] }, 'revGone');
    pt(ops, 'rev', { ts: TM + 2000, price: 1e-8, bnb: 0.1, blk: 106, wallet: 'wrv', ...P });
    call(ops, 'getMarketRegistrySize', {}, 'revAfterPrune');
    call(ops, 'getTokenState', { token: 'rev', fields: ['firstTickAt'] }, 'revReborn');

    // defer + memo 冻结 quirk（events 2 条）与 direct 对照
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'z', { createdAtMs: TM - 11 * MIN, totalSupply: 1e9, platform: 'flap' });
    {
        const t = tickOf('z', { wallet: '0xwallet', ts: TM + 1000, price: 1e-8, bnb: 0.3, tok: 30, blk: 115, tx: '0xz1', li: 1, ...P });
        ptTick(ops, t, { deferWallet: true });
        awtTick(ops, t, {});
    }
    build(ops, 'z', TM + 2000, 'deferBuild');
    build(ops, 'z', TM + MIN + 1000, 'deferBuildNextMin');
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'zd', { createdAtMs: TM - 11 * MIN, totalSupply: 1e9, platform: 'flap' });
    pt(ops, 'zd', { wallet: '0xRealA', ts: TM + 1000, price: 1e-8, bnb: 0.4, tok: 40, blk: 120, ...P });
    pt(ops, 'zd', { wallet: '0xreala', type: 'sell', ts: TM + 2000, price: 0.9e-8, bnb: 0.1, tok: 10, blk: 121, ...P });
    build(ops, 'zd', TM + 2000, 'directBuild');

    // callMarketOnTick 负 mk TypeError（jsOnly）+ mk=0 quirk
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    call(ops, 'callMarketOnTick', { token: 'x', ts: -1, isBuy: true, bnbAmount: 0.1, priceBnb: 1e-8, priceReliable: true, wallet: 'w' }, 'negMkThrow');
    call(ops, 'setMarketFeedEnabled', { on: false });
    call(ops, 'setMarketFeedEnabled', { on: true });
    call(ops, 'callMarketOnTick', { token: 'x', ts: 1000, isBuy: true, bnbAmount: 0.1, priceBnb: 1e-8, priceReliable: true, wallet: 'w' }, 'mk0Call');
    call(ops, 'computeMarketSnapshot', { now: 1000 }, 'mk0Snap');
    call(ops, 'computeMarketSnapshot', { now: NaN }, 'snapNaN');
    call(ops, 'computeMarketSnapshot', { now: Infinity }, 'snapInf');
    call(ops, 'computeMarketSnapshot', { now: 0 }, 'snapZero');
    call(ops, 'computeMarketSnapshot', {}, 'snapOmittedNow');
    call(ops, 'computeMarketSnapshot', { now: null }, 'snapNullNow');

    return mkDef('fa-t4g-market-001', {
        scope: 'independent',
        requires: ['T4a'],
        clock: { nowMs: TM },
        config: mc(),
        description: '市场截面 14 键 + 模块单例：feed off 全 null / on 无 tick / 基本流量钱包 mask / 同分钟 memo 冻结+下分钟解冻+跨实例 / 11 槽环滑窗+窗内旧分钟累加+窗外丢弃+lastTs 回拨 / newborn 60m / cohort 10m·40m / death 540s / rocket·youngMean / minCohort 门槛 / flowBsRatio 0.99·1.0 恰线 / bnb=0 / TTL 65m / birth 40m 注册门+old startedAt+patch zero / feed off 首 tick 不补注册 / prune 复活 write-once / defer+memo 冻结 quirk / 负 mk TypeError(jsOnly) / mk=0 quirk / NaN·Inf·0·null·省略 now',
        ops,
        eventsExpectCount: 2,
        notes: '负 mk（slot 越界）JS 抛 TypeError 逐字录制，标 jsOnly；mk=0 写入但不计 quirk。defer 价格段 emit 冻结该分钟空钱包快照（同分钟 apply/build 仍 0，下分钟解冻=1）。',
        jsOnlyExpectIds: ['negMkThrow'],
    });
}

function checkMarket001(fx) {
    const off = dec(fx, 'offBuild');
    assertHasAllT4g(off, 'market.offBuild');
    for (const k of MARKET_KEYS) assertEq(off[k], null, `offBuild.${k}`);
    assertEq(dec(fx, 'offSnap'), null, 'offSnap');
    assertEq(dec(fx, 'regOff0'), 0, 'regOff0');
    const nt = dec(fx, 'noTickSnap');
    assertEq(nt !== null, true, 'noTickSnap non-null');
    for (const k of ['flowBuyBnb', 'flowSellBnb', 'totalBnb', 'tradeCount', 'activeWallets', 'activeBuyers', 'activeSellers']) {
        assertEq(nt[k], 0, `noTickSnap.${k}`);
    }
    for (const k of ['rocketRate', 'youngMeanRetPct', 'deathRate', 'flowBsRatio', 'avgTradeBnb', 'bnbPerWallet']) {
        assertEq(nt[k], null, `noTickSnap.${k}`);
    }
    const ntB = dec(fx, 'noTickBuild');
    for (const k of MARKET_KEYS) {
        if (['marketNewbornCount1h', 'marketBuyBnb10m', 'marketSellBnb10m', 'marketTotalBnb10m', 'marketTradeCount10m', 'marketActiveWallets10m', 'marketActiveBuyers10m', 'marketActiveSellers10m'].includes(k)) {
            assertEq(ntB[k], 0, `noTickBuild.${k}`);
        } else {
            assertEq(ntB[k], null, `noTickBuild.${k}`);
        }
    }
    const bs = dec(fx, 'basicSnap');
    assertEq(bs.newborn1h, 2, 'basic newborn');
    assertEq(bs.cohortN, 0, 'basic cohortN');
    assertEq(bs.tradeCount, 4, 'basic tradeCount');
    assertEq(bs.activeWallets, 3, 'basic wallets');
    assertEq(bs.activeBuyers, 3, 'basic buyers');
    assertEq(bs.activeSellers, 1, 'basic sellers');
    assertEq(bs.flowBuyBnb, 1.4, 'basic flowBuy');
    assertEq(bs.flowSellBnb, 0.2, 'basic flowSell');
    assertEq(bs.totalBnb, 1.5999999999999999, 'basic total raw');
    assertEq(bs.fedAgeMs, 4000, 'basic fedAge');
    assertEq(bs.flowBsRatio, null, 'basic bsRatio null');
    const bb = dec(fx, 'basicBuild');
    assertEq(bb.marketBuyBnb10m, 1.4, 'basicBuild buy');
    assertEq(bb.marketActiveWallets10m, 3, 'basicBuild wallets');
    const sm = dec(fx, 'sameMinuteSnap');
    assertEq(sm.tradeCount, 4, 'sameMinute frozen tradeCount');
    assertEq(sm.flowBuyBnb, 1.4, 'sameMinute frozen buy');
    const nm = dec(fx, 'nextMin');
    assertEq(nm.tradeCount, 5, 'nextMin tradeCount');
    assertEq(nm.flowBuyBnb, 10.4, 'nextMin buy 10.4');
    assertEq(nm.activeWallets, 4, 'nextMin wallets4');
    const om = dec(fx, 'otherSameMinuteSnap');
    assertEq(om.flowBuyBnb, 10.4, 'other same minute memo frozen');
    assertEq(dec(fx, 'otherRegSize'), 3, 'cross-instance shared registry');
    const n2 = dec(fx, 'next2Snap');
    assertEq(n2.flowBuyBnb, 10.9, 'next2 buy 10.9');
    assertEq(n2.tradeCount, 6, 'next2 tradeCount6');
    assertEq(n2.activeWallets, 5, 'next2 wallets5');
    assertEq(n2.newborn1h, 3, 'next2 newborn3');
    const r12 = dec(fx, 'ring12');
    assertClose(r12.flowBuyBnb, 1.1, 'ring12 buy', 1e-9);
    assertEq(r12.tradeCount, 11, 'ring12 n11');
    assertEq(r12.activeWallets, 11, 'ring12 wallets11');
    const r13 = dec(fx, 'ring13');
    assertClose(r13.flowBuyBnb, 6.0, 'ring13 buy', 1e-9);
    assertEq(r13.tradeCount, 11, 'ring13 n11');
    const r14 = dec(fx, 'ring14');
    assertClose(r14.flowBuyBnb, 5.9, 'ring14 buy', 1e-9);
    assertEq(r14.tradeCount, 10, 'ring14 n10');
    assertEq(dec(fx, 'nb60').newborn1h, 1, 'nb60');
    assertEq(dec(fx, 'nb60p1').newborn1h, 0, 'nb60p1');
    assertEq(dec(fx, 'cohortBefore10m').cohortN, 0, 'cohortBefore10m');
    assertEq(dec(fx, 'cohortAt10m').cohortN, 1, 'cohortAt10m');
    assertEq(dec(fx, 'cohortAt40m').cohortN, 1, 'cohortAt40m');
    assertEq(dec(fx, 'cohortAt40mP1').cohortN, 0, 'cohortAt40mP1');
    assertEq(dec(fx, 'deathBefore').deathRate, 0, 'deathBefore');
    assertEq(dec(fx, 'deathExact').deathRate, 1, 'deathExact');
    assertEq(dec(fx, 'deathPlus1').deathRate, 1, 'deathPlus1');
    const rk = dec(fx, 'rocketSnap');
    assertEq(rk.cohortN, 3, 'rocket cohort3');
    assertClose(rk.rocketRate, 1 / 3, 'rocketRate', 1e-12);
    assertClose(rk.youngMeanRetPct, 50, 'youngMean', 1e-9);
    assertEq(rk.deathRate, 0, 'rocket death0');
    assertEq(dec(fx, 'minCohortShort').rocketRate, null, 'minCohortShort null');
    assertEq(dec(fx, 'minCohortShort').youngMeanRetPct, null, 'minCohortShort mean null');
    assertEq(dec(fx, 'minCohortShort').deathRate, null, 'minCohortShort death null');
    const me = dec(fx, 'minCohortEnough');
    assertEq(me.cohortN, 2, 'minCohortEnough cohort2');
    assertEq(me.rocketRate, 0, 'minCohortEnough rocket 0');
    assertEq(me.youngMeanRetPct, 0, 'minCohortEnough mean 0');
    assertEq(me.deathRate, 0, 'minCohortEnough death 0');
    assertEq(dec(fx, 'flowSell099').flowBsRatio, null, 'flowSell099 null');
    assertEq(dec(fx, 'flowSell1').flowBsRatio, 0, 'flowSell1 ratio 0');
    assertClose(dec(fx, 'flowBuy03').flowBsRatio, 0.3, 'flowBuy03 ratio', 1e-12);
    const fz = dec(fx, 'flowBnbZero');
    assertEq(fz.tradeCount, 1, 'flowBnbZero n1');
    assertEq(fz.activeWallets, 1, 'flowBnbZero wallets1');
    assertEq(fz.avgTradeBnb, 0, 'flowBnbZero avg0');
    assertEq(fz.bnbPerWallet, 0, 'flowBnbZero bpw0');
    assertEq(fz.flowBsRatio, null, 'flowBnbZero ratio null');
    assertEq(dec(fx, 'ttl65mExact'), 1, 'ttl65mExact');
    assertEq(dec(fx, 'ttl65mPlus1'), 0, 'ttl65mPlus1');
    assertEq(dec(fx, 'birth40mExact'), 1, 'birth40mExact');
    assertEq(dec(fx, 'birth41m'), 1, 'birth41m');
    assertEq(dec(fx, 'oldTicketSize'), 0, 'oldTicketSize');
    assertEq(dec(fx, 'birthZeroPatch'), 0, 'birthZeroPatch');
    assertEq(dec(fx, 'feedOffFirstTickNoReg'), 0, 'feedOffFirstTickNoReg');
    assertEq(dec(fx, 'revReg1'), 1, 'revReg1');
    assertEq(dec(fx, 'revGone'), null, 'revGone');
    assertEq(dec(fx, 'revAfterPrune'), 1, 'revAfterPrune write-once');
    assertEq(dec(fx, 'revReborn').firstTickAt === null, false, 'revReborn firstTickAt');
    // defer memo quirk
    const db = dec(fx, 'deferBuild');
    assertEq(db.marketActiveWallets10m, 0, 'deferBuild wallets frozen 0');
    assertEq(db.marketBuyBnb10m, 0.3, 'deferBuild buy0.3');
    assertEq(db.marketTradeCount10m, 1, 'deferBuild n1');
    const dbn = dec(fx, 'deferBuildNextMin');
    assertEq(dbn.marketActiveWallets10m, 1, 'deferBuildNextMin wallets1');
    const dr = dec(fx, 'directBuild');
    assertEq(dr.marketActiveWallets10m, 1, 'direct wallets1');
    assertEq(dr.marketActiveBuyers10m, 1, 'direct buyers1');
    assertEq(dr.marketActiveSellers10m, 1, 'direct sellers1');
    assertEq(dr.marketTradeCount10m, 2, 'direct n2');
    assertEq(dr.marketTotalBnb10m, 0.5, 'direct total0.5');
    // neg mk jsOnly throw
    const thr = dec(fx, 'negMkThrow');
    assertEq(thr instanceof Error, true, 'negMkThrow Error');
    assertEq(thr.name, 'TypeError', 'negMkThrow name');
    const mk0 = dec(fx, 'mk0Snap');
    assertEq(mk0.minuteKey, 0, 'mk0 minuteKey');
    assertEq(mk0.totalBnb, 0, 'mk0 total0');
    assertEq(mk0.tradeCount, 0, 'mk0 n0');
    assertEq(mk0.activeWallets, 0, 'mk0 wallets0');
    const sn = dec(fx, 'snapNaN');
    assertEq(Number.isNaN(sn.minuteKey), true, 'snapNaN minuteKey');
    assertEq(sn.tradeCount, 0, 'snapNaN n0');
    const si = dec(fx, 'snapInf');
    assertEq(si.minuteKey, Infinity, 'snapInf minuteKey');
    assertEq(dec(fx, 'snapZero').minuteKey, 0, 'snapZero minuteKey');
    assertEq(dec(fx, 'snapNullNow').minuteKey, Math.floor(TM / 60000), 'snapNullNow uses fixed Date.now clock');
    // events
    assertEq(fx.events.length, 2, 'market events 2');
    const evs = fx.events.map((e) => decode(e));
    assertEq(evs[0].factors.marketActiveWallets10m, 0, 'defer event0 wallets0');
    assertEq(evs[0].factors.marketBuyBnb10m, 0.3, 'defer event0 buy0.3');
    assertEq(evs[1].factors.marketActiveWallets10m, 0, 'defer event1 wallets still0 (memo)');
    assertEq(evs[1].factors.marketBuyBnb10m, 0.3, 'defer event1 buy0.3');
}

// ───────────────────────── 6. fa-t4g-cls-001 ─────────────────────────

function buildCls001() {
    const ops = [];
    const P = { platform: 'flap' };

    // 独立段：patch _relHighestPriceBnb=1.0 / _relHighestAt=0 → 隔离 T4c 峰链
    reg(ops, '0xcls1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xcls1', { _relHighestPriceBnb: 1.0, _relHighestAt: 0 });
    pt(ops, '0xcls1', { wallet: 'w', ts: T0, price: 1e-8, bnb: 0.05, tok: 10, blk: 100, li: 1, priceUsd: 1e-3, ...P });
    state(ops, '0xcls1', CLS_STATE_FIELDS, 'clsAfterT0');
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 8999, price: 0.9e-8, bnb: 0.04, tok: 10, blk: 101, li: 1, priceUsd: 0, ...P });
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 9000, price: 0.8e-8, bnb: 0.04, tok: 10, blk: 102, li: 1, priceUsd: 0.5e-3, ...P });
    state(ops, '0xcls1', CLS_STATE_FIELDS, 'clsAfter9000');
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 10000, price: 1.2e-8, bnb: 0.04, tok: 10, blk: 103, li: 1, priceUsd: 0.9e-3, ...P });
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 11000, price: 0.7e-8, bnb: 0.04, tok: 10, blk: 104, li: 1, ...P });
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 12000, price: 0.7e-8, bnb: 0.0005, tok: 1, blk: 105, li: 1, ...P }); // dust non-reliable
    state(ops, '0xcls1', CLS_STATE_FIELDS, 'clsAfterNonRel');
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 13000, price: 2e-5, bnb: 0.04, tok: 10, blk: 106, li: 1, priceUsd: -5, ...P }); // outlier
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 14000, price: 1e-8, bnb: 0.04, tok: 10, blk: 50, li: 1, priceUsd: 2e-3, ...P }); // chainLate
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 15000, price: 0, bnb: 0.04, tok: 10, blk: 107, li: 1, priceUsd: 0, ...P }); // price 0
    state(ops, '0xcls1', CLS_STATE_FIELDS, 'clsMultiTicks');
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 20000, price: 0.8e-8, bnb: 0.05, tok: 10, blk: 108, li: 1, ...P });
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 16000, price: 0.75e-8, bnb: 0.06, tok: 10, blk: 109, li: 1, ...P }); // older ts big tick → 无 max 回拨
    state(ops, '0xcls1', CLS_STATE_FIELDS, 'clsBigTickRollback');
    pt(ops, '0xcls1', { wallet: 'w', ts: T0 + 70000, price: 0.8e-8, bnb: 0.04, tok: 10, blk: 110, li: 1, ...P });
    state(ops, '0xcls1', CLS_STATE_FIELDS, 'clsPrune60');
    call(ops, 'callPruneClsTicks', { token: '0xcls1', now: T0 + 80000 }, 'clsPruneCall');
    state(ops, '0xcls1', CLS_STATE_FIELDS, 'clsPruneCallState');

    // 1500 上限（patch 1502 条；callPruneClsTicks 保末 1500）
    reg(ops, '0xcls1500', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    {
        const arr = [];
        for (let i = 0; i < 1502; i++) {
            arr.push({ ts: T0 + 50000 + i, isBuy: true, bnbAmount: 0.01, priceBnb: 1e-8, priceUsd: null, blockNumber: i, priceReliable: true });
        }
        patch(ops, '0xcls1500', { _clsTicks: arr, _relHighestAt: 0 });
    }
    call(ops, 'callPruneClsTicks', { token: '0xcls1500', now: T0 + 100000 }, 'clsCapCall');
    state(ops, '0xcls1500', ['_clsTicks'], 'clsCapState');

    // maintainClassifierTracks:false 对照实例
    newFa(ops, 'off', cfg({}, { maintainClassifierTracks: false }), T0);
    reg(ops, '0xclscmp', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    reg(ops, '0xclscmp', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' }, 'off');
    patch(ops, '0xclscmp', { _relHighestPriceBnb: 1.0, _relHighestAt: 0 });
    patch(ops, '0xclscmp', { _relHighestPriceBnb: 1.0, _relHighestAt: 0 }, 'off');
    const cmpTicks = [
        { ts: T0, price: 1e-8, bnb: 0.05, blk: 200, priceUsd: 1e-3 },
        { ts: T0 + 8999, price: 0.9e-8, bnb: 0.04, blk: 201, priceUsd: 0 },
        { ts: T0 + 9000, price: 0.8e-8, bnb: 0.04, blk: 202, priceUsd: 0.5e-3 },
        { ts: T0 + 10000, price: 1.2e-8, bnb: 0.04, blk: 203, priceUsd: 0.9e-3 },
        { ts: T0 + 11000, price: 0.7e-8, bnb: 0.04, blk: 204, priceUsd: 0.2e-3 },
    ];
    for (const t of cmpTicks) pt(ops, '0xclscmp', { wallet: 'w', tok: 10, li: 1, ...t, ...P });
    build(ops, '0xclscmp', T0 + 11000, 'cmpOnBuild');
    state(ops, '0xclscmp', CLS_STATE_FIELDS, 'cmpOnState');
    ops.push({ op: 'useInstance', instance: 'off' });
    for (const t of cmpTicks) pt(ops, '0xclscmp', { wallet: 'w', tok: 10, li: 1, ...t, ...P }, 'off');
    build(ops, '0xclscmp', T0 + 11000, 'cmpOffBuild', 'off');
    state(ops, '0xclscmp', CLS_STATE_FIELDS, 'cmpOffState', 'off');
    ops.push({ op: 'useInstance', instance: 'default' });

    // Phase 1b 集成段（requires T4a+T4c）：真实 T4c 峰链
    reg(ops, '0xclsint', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xclsint', { wallet: 'w', ts: T0, price: 1e-8, bnb: 0.05, tok: 10, blk: 300, li: 1, priceUsd: 1.0, ...P });
    state(ops, '0xclsint', [...CLS_STATE_FIELDS, '_relHighestPriceBnb', '_relHighestAt'], 'clsIntAfterT0');
    pt(ops, '0xclsint', { wallet: 'w', ts: T0 + 1000, price: 0.8e-8, bnb: 0.04, tok: 5, blk: 301, li: 1, priceUsd: 0.8, ...P });
    state(ops, '0xclsint', [...CLS_STATE_FIELDS, '_relHighestPriceBnb', '_relHighestAt'], 'clsIntAfterT1');
    pt(ops, '0xclsint', { wallet: 'w', ts: T0 + 70000, price: 0.7e-8, bnb: 0.04, tok: 5, blk: 302, li: 1, priceUsd: 0.7, ...P });
    state(ops, '0xclsint', [...CLS_STATE_FIELDS, '_relHighestPriceBnb', '_relHighestAt'], 'clsIntPeakKeep');

    reg(ops, '0xclsint2', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xclsint2', { wallet: 'w', ts: T0, price: 1e-8, bnb: 0.05, tok: 10, blk: 310, li: 1, priceUsd: 1.0, ...P });
    pt(ops, '0xclsint2', { wallet: 'w', ts: T0 + 1000, price: 2e-8, bnb: 0.05, tok: 5, blk: 311, li: 1, priceUsd: 0, ...P });
    state(ops, '0xclsint2', [...CLS_STATE_FIELDS, '_relHighestPriceBnb', '_relHighestAt'], 'clsIntUsdZero');
    pt(ops, '0xclsint2', { wallet: 'w', ts: T0 + 2000, price: 1.5e-8, bnb: 0.05, tok: 5, blk: 312, li: 1, priceUsd: 5, ...P });
    state(ops, '0xclsint2', [...CLS_STATE_FIELDS, '_relHighestPriceBnb', '_relHighestAt'], 'clsIntNoBackfill');

    // false 实例同样跑真实 T4c 峰链：T4c 字段仍更新，cls 字段保持初值，31 因子相同
    newFa(ops, 'intoff', cfg({}, { maintainClassifierTracks: false }), T0);
    reg(ops, '0xclsint', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' }, 'intoff');
    const intTicks = [
        { wallet: 'w', ts: T0, price: 1e-8, bnb: 0.05, tok: 10, blk: 300, li: 1, priceUsd: 1.0 },
        { wallet: 'w', ts: T0 + 1000, price: 0.8e-8, bnb: 0.04, tok: 5, blk: 301, li: 1, priceUsd: 0.8 },
        { wallet: 'w', ts: T0 + 70000, price: 0.7e-8, bnb: 0.04, tok: 5, blk: 302, li: 1, priceUsd: 0.7 },
    ];
    for (const t of intTicks) pt(ops, '0xclsint', { ...t, ...P }, 'intoff');
    build(ops, '0xclsint', T0 + 70000, 'clsIntOnBuild');
    build(ops, '0xclsint', T0 + 70000, 'clsIntOffBuild', 'intoff');
    state(ops, '0xclsint', [...CLS_STATE_FIELDS, '_relHighestPriceBnb', '_relHighestAt'], 'clsIntOffState', 'intoff');

    return mkDef('fa-t4g-cls-001', {
        scope: 'both',
        requires: ['T4a', 'T4c'],
        description: '分类器轨迹 _maintainCls（OPB 专用，非因子键）：独立段 patch _relHighestPriceBnb=1.0/_relHighestAt=0 隔离峰链（afterFirst9s 恰 9000/peak/runningMin/beforeMin、_clsTicks 全量字段含非可靠/outlier/chainLate/price0、_lastBigTickAt 0.05 恰线无 max 回拨、60s 头部裁剪、1500 上限、false 跳过量与 31 键逐位相同）；Phase 1b 集成段（T4c）真实峰链下 _relHighestPriceUsd 首峰/缺 USD→0/非峰不回填、peakCutoff=min(now-60s,_relHighestAt) 峰前全留、false 不影响 T4c 峰链更新',
        ops,
        notes: 'Phase 1b 特例：requires ["T4a","T4c"]；independent 子段仅 patch 固定初值测非峰耦合行为，不构成 cls 验收（R1 反例见 spec §4.7）。',
    });
}

function checkCls001(fx) {
    const t0 = dec(fx, 'clsAfterT0');
    assertEq(t0._clsTicks.length, 1, 'clsT0 ticks1');
    assertEq(t0._lastBigTickAt, T0, 'clsT0 bigTick');
    assertEq(t0._afterFirst9sPeakPriceBnb, 0, 'clsT0 peak0');
    assertEq(t0._afterFirst9sReliableCount, 0, 'clsT0 count0');
    assertEq(t0._relHighestPriceUsd, 0, 'clsT0 usd isolated 0');
    const t9 = dec(fx, 'clsAfter9000');
    assertEq(t9._afterFirst9sReliableCount, 1, 'cls9000 count1');
    assertClose(t9._afterFirst9sPeakPriceBnb, 0.8e-8, 'cls9000 peak', 1e-18);
    assertClose(t9._runningMinAfterFirst9sBnb, 0.8e-8, 'cls9000 min', 1e-18);
    assertClose(t9._beforeFirst9sPeakMinBnb, 0.8e-8, 'cls9000 beforePeakMin', 1e-18);
    const multi = dec(fx, 'clsMultiTicks');
    assertEq(multi._afterFirst9sReliableCount, 3, 'clsMulti afterFirst count only reliable');
    assertClose(multi._runningMinAfterFirst9sBnb, 0.7e-8, 'clsMulti runningMin', 1e-18);
    assertClose(multi._afterFirst9sPeakPriceBnb, 1.2e-8, 'clsMulti peak', 1e-18);
    assertEq(multi._clsTicks.length, 9, 'clsMulti all ticks recorded');
    const lastCls = multi._clsTicks[8];
    assertEq(lastCls.priceBnb, 0, 'cls price0 recorded');
    assertEq(lastCls.priceUsd, null, 'cls priceUsd0→null');
    const outTick = multi._clsTicks[6];
    assertEq(outTick.priceUsd, null, 'cls negative usd→null');
    const lateTick = multi._clsTicks[7];
    assertEq(lateTick.priceReliable, false, 'cls chainLate priceReliable false');
    assertEq(lateTick.priceUsd, 2e-3, 'cls chainLate still records priceUsd');
    assertEq(dec(fx, 'clsBigTickRollback')._lastBigTickAt, T0 + 16000, 'cls bigTick rollback no max');
    const pr = dec(fx, 'clsPrune60');
    assertEq(pr._clsTicks[0].ts, T0 + 10000, 'cls prune60 head ts10000 kept');
    assertEq(pr._clsTicks.some((x) => x.ts === T0 + 20000), true, 'cls out-of-order tail stays');
    const cap = dec(fx, 'clsCapState');
    assertEq(cap._clsTicks.length, 1500, 'cls cap 1500');
    assertEq(cap._clsTicks[0].ts, T0 + 50002, 'cls cap keeps last 1500');
    const onBuild = dec(fx, 'cmpOnBuild');
    const offBuild = dec(fx, 'cmpOffBuild');
    assertHasAllT4g(onBuild, 'cls.cmpOnBuild');
    for (const k of T4G_KEYS) assertEq(onBuild[k], offBuild[k], `cls maintainClassifierTracks false factor equal ${k}`);
    const offState = dec(fx, 'cmpOffState');
    assertEq(offState._clsTicks.length, 0, 'cls off ticks empty');
    assertEq(offState._lastBigTickAt, null, 'cls off bigTick null');
    assertEq(offState._relHighestPriceUsd, 0, 'cls off usd 0');
    assertEq(offState._afterFirst9sReliableCount, 0, 'cls off count0');
    assertEq(offState._runningMinAfterFirst9sBnb, Infinity, 'cls off runningMin Infinity');
    // integration
    const i1 = dec(fx, 'clsIntAfterT0');
    assertEq(i1._relHighestPriceBnb, 1e-8, 'int T4c peak updated at T0');
    assertEq(i1._relHighestAt, T0, 'int T4c relHighestAt');
    assertEq(i1._relHighestPriceUsd, 1.0, 'int first peak usd 1');
    const i2 = dec(fx, 'clsIntAfterT1');
    assertEq(i2._relHighestPriceUsd, 1.0, 'int non-peak no backfill');
    assertEq(i2._relHighestAt, T0, 'int relHighestAt stays T0');
    const i3 = dec(fx, 'clsIntPeakKeep');
    assertEq(i3._clsTicks.length, 3, 'int peakCutoff keeps all 3');
    assertEq(i3._clsTicks[0].ts, T0, 'int peak tick kept');
    const uz = dec(fx, 'clsIntUsdZero');
    assertEq(uz._relHighestPriceUsd, 0, 'int new peak missing usd → 0');
    assertEq(uz._relHighestPriceBnb, 2e-8, 'int new peak bnb');
    assertEq(dec(fx, 'clsIntNoBackfill')._relHighestPriceUsd, 0, 'int usd no backfill after 0');
    const ion = dec(fx, 'clsIntOnBuild');
    const ioff = dec(fx, 'clsIntOffBuild');
    for (const k of T4G_KEYS) assertEq(ion[k], ioff[k], `cls int false factor equal ${k}`);
    const ioffSt = dec(fx, 'clsIntOffState');
    assertEq(ioffSt._relHighestPriceBnb, 1e-8, 'false still T4c peak');
    assertEq(ioffSt._relHighestAt, T0, 'false still T4c peakAt');
    assertEq(ioffSt._clsTicks.length, 0, 'false no clsTicks');
    assertEq(ioffSt._relHighestPriceUsd, 0, 'false usd 0');
}

// ───────────────────────── 7. fa-t4g-mmshape-001 ─────────────────────────

function buildMmShape001() {
    const ops = [];
    const P = { platform: 'flap' };

    // 独立段 A：纯函数三态 + 恰线
    const aliveKeys = Object.keys(MM_ALIVE_LOOSE);
    call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE } }, 'looseAlive');
    call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: null }, 'looseNull');
    call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: {} }, 'looseEmpty');
    const looseBounds = [
        ['blockGapLe1Pct16', 60, 59.99], ['tradesPerSecSinceLaunch', 1.0, 0.99],
        ['actTotalBnb', 0.29, 0.28], ['bundle2WalletBnbSharePct', 40, 39.99],
        ['bundle2WalletBnbShareWinPct', 40, 39.99], ['currentVsLaunchPct', 70, 69.99],
    ];
    looseBounds.forEach(([k, yes, no], i) => {
        call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE, [k]: yes } }, `looseYes${i}`);
        call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE, [k]: no } }, `looseNo${i}`);
    });
    call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 100000 } }, 'looseHighCur');
    call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: -50 } }, 'looseNegCur');
    aliveKeys.forEach((k, i) => {
        call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE, [k]: null } }, `looseNullK${i}`);
        call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE, [k]: NaN } }, `looseNaN${i}`);
        call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE, [k]: Infinity } }, `looseInf${i}`);
        call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: { ...MM_ALIVE_LOOSE, [k]: '5' } }, `looseStr${i}`);
        const missing = { ...MM_ALIVE_LOOSE };
        delete missing[k];
        call(ops, 'callIsMmShapeAlive', { mode: 'loose', factors: missing }, `looseMissing${i}`);
    });
    const strictBounds = [
        ['blockGapLe1Pct16', 75, 74.99], ['tradesPerSecSinceLaunch', 1.25, 1.24],
        ['actTotalBnb', 1.0, 0.99], ['bundle2WalletBnbSharePct', 50, 49.99],
        ['bundle2WalletBnbShareWinPct', 50, 49.99], ['currentVsLaunchPct', 75, 74.9],
    ];
    call(ops, 'callIsMmShapeAlive', { mode: 'strict', factors: { ...MM_ALIVE_STRICT } }, 'strictAlive');
    strictBounds.forEach(([k, yes, no], i) => {
        call(ops, 'callIsMmShapeAlive', { mode: 'strict', factors: { ...MM_ALIVE_STRICT, [k]: yes } }, `strictYes${i}`);
        call(ops, 'callIsMmShapeAlive', { mode: 'strict', factors: { ...MM_ALIVE_STRICT, [k]: no } }, `strictNo${i}`);
    });
    call(ops, 'callIsMmShapeAlive', { mode: 'strict', factors: { ...MM_ALIVE_STRICT, actTotalBnb: NaN } }, 'strictNaN');
    call(ops, 'callIsMmShapeAlive', { mode: 'strict', factors: null }, 'strictNull');

    // 独立段 B：状态机直调
    reg(ops, '0xmm1', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1State0');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0, factors: { ...MM_ALIVE_LOOSE } }, 'mmNote1');
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1State1');
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm1', now: T0 }, 'mm1Sec0');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 1000, factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 70 } }, 'mmNote2');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 2000, factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 69.999 } }, 'mmNote3');
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1State3');
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm1', now: T0 + 2000 }, 'mm1Sec3a');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 3000, factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 65 } }, 'mmNote4');
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm1', now: T0 + 3000 }, 'mm1Sec3b');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 4000, factors: { ...MM_ALIVE_LOOSE, blockGapLe1Pct16: 60, currentVsLaunchPct: 85 } }, 'mmNote5');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 6000, factors: { ...MM_ALIVE_LOOSE, blockGapLe1Pct16: 59, currentVsLaunchPct: 85 } }, 'mmNote6');
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1State6');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 6000, factors: { ...MM_ALIVE_LOOSE, actTotalBnb: NaN } }, 'mmNote7');
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1State7');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 7000, factors: { ...MM_ALIVE_LOOSE, actTotalBnb: 0.29 } }, 'mmNote8');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 8000, factors: { ...MM_ALIVE_LOOSE, actTotalBnb: 0.28 } }, 'mmNote9');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 9000, factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 30 } }, 'mmNote10');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 10000, factors: { ...MM_ALIVE_LOOSE } }, 'mmNote11');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 11000, factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 30 } }, 'mmNote12');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 5000, factors: { ...MM_ALIVE_LOOSE } }, 'mmNote13Backdate');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 5000, factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 10 } }, 'mmNote14Backdate2');
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1StateBackdate');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 11000, factors: { ...MM_ALIVE_LOOSE } }, 'mmNote15SameNowAlive');
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1State15');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: T0 + 11000, factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 30 } }, 'mmNote16SameNowBroken');
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1State16');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: NaN, factors: { ...MM_ALIVE_LOOSE } }, 'mmNote17NaN');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: Infinity, factors: { ...MM_ALIVE_LOOSE } }, 'mmNote18Inf');
    call(ops, 'callNoteMmShapeState', { token: '0xmm1', now: undefined, factors: { ...MM_ALIVE_LOOSE } }, 'mmNote19Undef');
    state(ops, '0xmm1', MM_STATE_FIELDS, 'mm1State19');
    // brokenSecAt toFixed quirks（since = T0+11000）
    const S = T0 + 11000;
    for (const [dt, id] of [[349, 'mmSec349'], [350, 'mmSec350'], [250, 'mmSec250'], [70050, 'mmSec70050'], [-1000, 'mmSecBefore']]) {
        call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm1', now: S + dt }, id);
    }
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm1', now: NaN }, 'mmSecNaN');
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm1', now: Infinity }, 'mmSecInf');
    // idle token since=null
    reg(ops, '0xmmidle', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmmidle', now: T0 }, 'mmSecIdle');

    // 严格独立状态机 + loose/strict 互不影响
    reg(ops, '0xmm2', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    call(ops, 'callNoteMmShapeState', { token: '0xmm2', now: T0, strict: true, factors: { ...MM_ALIVE_STRICT } }, 'st1');
    call(ops, 'callNoteMmShapeState', { token: '0xmm2', now: T0 + 1000, strict: true, factors: { ...MM_ALIVE_STRICT, currentVsLaunchPct: 74.9 } }, 'st2');
    state(ops, '0xmm2', MM_STATE_FIELDS, 'stState2');
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm2', now: T0 + 2000, strict: true }, 'stSec2');
    call(ops, 'callNoteMmShapeState', { token: '0xmm2', now: T0 + 2000, strict: true, factors: { ...MM_ALIVE_STRICT } }, 'st3');
    call(ops, 'callNoteMmShapeState', { token: '0xmm2', now: T0 + 3000, strict: true, factors: { ...MM_ALIVE_STRICT } }, 'st4');
    call(ops, 'callNoteMmShapeState', { token: '0xmm2', now: T0 + 4000, strict: true, factors: { ...MM_ALIVE_STRICT, blockGapLe1Pct16: 74.99 } }, 'st5');
    call(ops, 'callNoteMmShapeState', { token: '0xmm2', now: T0 + 4000, strict: true, factors: { ...MM_ALIVE_STRICT } }, 'st6');
    call(ops, 'callNoteMmShapeState', { token: '0xmm2', now: T0 + 5000, strict: false, factors: { ...MM_ALIVE_LOOSE, currentVsLaunchPct: 30 } }, 'looseOnStrictTok');
    state(ops, '0xmm2', MM_STATE_FIELDS, 'stStateAfterLoose');
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm2', now: T0 + 7000, strict: true }, 'stSec7');
    call(ops, 'callMmShapeBrokenSecAt', { token: '0xmm2', now: T0 + 7000, strict: false }, 'looseSec7');

    // patch state 读键（lastEval 未来 → 完整 build 只读不推进）
    reg(ops, '0xmm3', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xmm3', {
        _mmShapeBrokenSinceMs: T0, _mmShapeLastEvalMs: T0 + 999999,
        _mmShapeStrictBrokenSinceMs: T0 + 5000, _mmShapeStrictLastEvalMs: T0 + 999999,
    });
    build(ops, '0xmm3', T0 + 30000, 'mmPatchedRead');
    state(ops, '0xmm3', MM_STATE_FIELDS, 'mmPatchedReadState');

    // 集成段（真实 tick 全量 build 推进；E2–E5）
    reg(ops, '0xmmint', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    const mkE = (bn, ts, addr, price, bnb) => tickOf('0xmmint', {
        wallet: addr, ts, price, bnb, tok: 1e8, blk: bn, li: 1, tx: '0xe' + bn + addr.slice(-2),
    });
    ptTick(ops, mkE(100, T0, '0xaaa1', 1e-8, 0.2), { emitFactors: false });
    ptTick(ops, mkE(101, T0 + 1000, '0xaaa1', 1e-8, 0.2), { emitFactors: false });
    ptTick(ops, mkE(120, T0 + 10000, '0xbbb2', 2e-8, 0.2), { emitFactors: false });
    build(ops, '0xmmint', T0 + 10000, 'mmE2');
    state(ops, '0xmmint', MM_STATE_FIELDS, 'mmE3');
    build(ops, '0xmmint', T0 + 14000, 'mmE4');
    buildTrig(ops, '0xmmint', T0 + 15000, ['mmShapeBrokenSec'], 'mmE5');
    state(ops, '0xmmint', MM_STATE_FIELDS, 'mmE5State');

    // defer 三臂（direct / defer 正序 / defer 逆序）；emit 默认开 → events 20
    for (const [tok, mode] of [['0xmmD', 'direct'], ['0xmmF', 'deferF'], ['0xmmR', 'deferR']]) {
        reg(ops, tok, { createdAtMs: T0 - 60000, totalSupply: 1e9, platform: 'flap' });
        const ticks = [
            tickOf(tok, { wallet: '0xw', ts: T0, price: 1e-8, bnb: 0.05, tok: 1e8, blk: 100, tx: tok + '1', li: 1, ...P }),
            tickOf(tok, { wallet: '0xw', ts: T0 + 500, price: 1.05e-8, bnb: 0.05, tok: 1e8, blk: 101, tx: tok + '2', li: 1, ...P }),
            tickOf(tok, { wallet: '0xw', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 1e8, blk: 102, tx: tok + '3', li: 1, ...P }),
            tickOf(tok, { wallet: '0xw', ts: T0 + 1500, price: 0.85e-8, bnb: 0.05, tok: 1e8, blk: 103, tx: tok + '4', li: 1, ...P }),
        ];
        if (mode === 'direct') {
            for (const t of ticks) ptTick(ops, t, {});
        } else {
            for (const t of ticks) ptTick(ops, t, { deferWallet: true });
            const order = mode === 'deferF' ? ticks : ticks.slice().reverse();
            for (const t of order) awtTick(ops, t, {});
        }
        build(ops, tok, T0 + 2000, `mmArm_${mode}`);
        state(ops, tok, MM_STATE_FIELDS, `mmArmState_${mode}`);
    }

    return mkDef('fa-t4g-mmshape-001', {
        scope: 'both',
        requires: ['T4b', 'T4c', 'T4e', 'T4i'],
        description: 'mmShape：独立段 isMmShapeAliveLoose/Strict 六键三态+恰线+null/NaN/Inf/字符串/缺键；callNote 状态机锁存/持续/恢复/缺证据清零/now 回退/同 now last-wins/非有限 now；brokenSecAt toFixed quirks（349/350/250/70050ms）与严格字段独立；patch 读键；集成段真实 tick 全量 build 推进（E2–E5：lock/4s/slow 只读）+ defer 三臂（direct=1 / deferF=0.5 / deferR=0，B7 不跨臂断言等价）',
        ops,
        eventsExpectCount: 20,
        pathDependent: true,
        notes: 'defer 三臂独立 JS 期望（终态路径相关，禁止直推≡defer 断言）；events 20 = 4 + 4*2 + 4*2。',
    });
}

function checkMmShape001(fx) {
    assertEq(dec(fx, 'looseAlive'), true, 'looseAlive');
    assertEq(dec(fx, 'looseNull'), null, 'looseNull');
    assertEq(dec(fx, 'looseEmpty'), null, 'looseEmpty');
    looseBoundsCheck(fx);
    for (const i of Array.from({ length: 6 }, (_, x) => x)) {
        assertEq(dec(fx, `looseYes${i}`), true, `looseYes${i}`);
        assertEq(dec(fx, `looseNo${i}`), false, `looseNo${i}`);
        assertEq(dec(fx, `strictYes${i}`), true, `strictYes${i}`);
        assertEq(dec(fx, `strictNo${i}`), false, `strictNo${i}`);
    }
    assertEq(dec(fx, 'looseHighCur'), true, 'looseHighCur');
    assertEq(dec(fx, 'looseNegCur'), false, 'looseNegCur');
    for (const i of Array.from({ length: 6 }, (_, x) => x)) {
        assertEq(dec(fx, `looseNullK${i}`), null, `looseNullK${i}`);
        assertEq(dec(fx, `looseNaN${i}`), null, `looseNaN${i}`);
        assertEq(dec(fx, `looseInf${i}`), null, `looseInf${i}`);
        assertEq(dec(fx, `looseStr${i}`), null, `looseStr${i}`);
        assertEq(dec(fx, `looseMissing${i}`), null, `looseMissing${i}`);
    }
    assertEq(dec(fx, 'strictNaN'), null, 'strictNaN');
    assertEq(dec(fx, 'strictNull'), null, 'strictNull');
    const s1 = dec(fx, 'mm1State1');
    assertEq(s1._mmShapeBrokenSinceMs, null, 'mm1 alive no since');
    assertEq(s1._mmShapeLastEvalMs, T0, 'mm1 lastEval T0');
    const s3 = dec(fx, 'mm1State3');
    assertEq(s3._mmShapeBrokenSinceMs, T0 + 2000, 'mm1 since T0+2000');
    assertEq(dec(fx, 'mm1Sec3a'), 0, 'mm1 sec at first frame');
    assertClose(dec(fx, 'mm1Sec3b'), 1, 'mm1 sec 1s', 1e-9);
    assertEq(dec(fx, 'mm1State6')._mmShapeBrokenSinceMs, T0 + 6000, 'mm1 since T0+6000');
    assertEq(dec(fx, 'mm1State7')._mmShapeBrokenSinceMs, null, 'mm1 NaN evidence clears');
    const sb = dec(fx, 'mm1StateBackdate');
    assertEq(sb._mmShapeBrokenSinceMs, T0 + 11000, 'mm1 backdate ignored');
    assertEq(sb._mmShapeLastEvalMs, T0 + 11000, 'mm1 lastEval unchanged');
    assertEq(dec(fx, 'mm1State15')._mmShapeBrokenSinceMs, null, 'mm1 same now alive clears');
    assertEq(dec(fx, 'mm1State16')._mmShapeBrokenSinceMs, T0 + 11000, 'mm1 same now broken latches');
    const s19 = dec(fx, 'mm1State19');
    assertEq(s19._mmShapeBrokenSinceMs, T0 + 11000, 'mm1 nonfinite now no change');
    assertEq(s19._mmShapeLastEvalMs, T0 + 11000, 'mm1 nonfinite now lastEval unchanged');
    assertEq(dec(fx, 'mmSec349'), 0.3, 'mmSec349');
    assertEq(dec(fx, 'mmSec350'), 0.3, 'mmSec350 quirk');
    assertEq(dec(fx, 'mmSec250'), 0.3, 'mmSec250');
    assertEq(dec(fx, 'mmSec70050'), 70, 'mmSec70050 quirk');
    assertEq(dec(fx, 'mmSecBefore'), 0, 'mmSecBefore');
    assertEq(dec(fx, 'mmSecNaN'), 0, 'mmSecNaN');
    assertEq(dec(fx, 'mmSecInf'), 0, 'mmSecInf');
    assertEq(dec(fx, 'mmSecIdle'), 0, 'mmSecIdle');
    // strict
    assertEq(dec(fx, 'stState2')._mmShapeStrictBrokenSinceMs, T0 + 1000, 'strict since');
    assertEq(dec(fx, 'stSec2'), 1, 'strict sec 1');
    const stL = dec(fx, 'stStateAfterLoose');
    assertEq(stL._mmShapeStrictBrokenSinceMs, null, 'strict alive cleared');
    assertEq(stL._mmShapeBrokenSinceMs, T0 + 5000, 'loose independently set');
    assertEq(stL._mmShapeStrictLastEvalMs, T0 + 4000, 'strict lastEval untouched by loose');
    assertEq(dec(fx, 'stSec7'), 0, 'strict sec0');
    assertClose(dec(fx, 'looseSec7'), 2, 'loose sec2', 1e-9);
    // patch read
    const pr = dec(fx, 'mmPatchedRead');
    assertEq(pr.mmShapeBrokenSec, 30, 'patched read loose 30');
    assertEq(pr.mmShapeBrokenStrictSec, 25, 'patched read strict 25');
    assertEq(dec(fx, 'mmPatchedReadState')._mmShapeLastEvalMs, T0 + 999999, 'patch read state unchanged');
    // integration
    assertEq(dec(fx, 'mmE2').mmShapeBrokenSec, 0, 'mmE2 broken first frame 0');
    assertEq(dec(fx, 'mmE3')._mmShapeBrokenSinceMs, T0 + 10000, 'mmE3 since latched');
    assertEq(dec(fx, 'mmE4').mmShapeBrokenSec, 4, 'mmE4 4s');
    assertEq(dec(fx, 'mmE5').mmShapeBrokenSec, 5, 'mmE5 slow read 5');
    assertEq(dec(fx, 'mmE5State')._mmShapeLastEvalMs, T0 + 14000, 'mmE5 slow not advance');
    // arms
    assertEq(dec(fx, 'mmArm_direct').mmShapeBrokenSec, 1, 'arm direct 1');
    assertEq(dec(fx, 'mmArm_deferF').mmShapeBrokenSec, 0.5, 'arm deferF 0.5');
    assertEq(dec(fx, 'mmArm_deferR').mmShapeBrokenSec, 0, 'arm deferR 0');
    assertEq(dec(fx, 'mmArmState_direct')._mmShapeBrokenSinceMs, T0 + 1000, 'arm direct since');
    assertEq(dec(fx, 'mmArmState_deferF')._mmShapeBrokenSinceMs, T0 + 1500, 'arm deferF since');
    assertEq(dec(fx, 'mmArmState_deferR')._mmShapeBrokenSinceMs, T0 + 2000, 'arm deferR since');
}
function looseBoundsCheck(fx) {
    // placeholder to keep checkCls/checkMm independent; actual assertions above cover looseYes/No indices
    void fx;
}

// ───────────────────────── 8. fa-t4g-organic-001 ─────────────────────────

function makeOrganicTicks(token, prefix) {
    let seq = 0;
    const out = [];
    const mk = (o) => {
        seq++;
        return tickOf(token, {
            type: o.buy ? 'buy' : 'sell',
            trader_address: ROUTER,
            sender_address: o.wallet,
            price: o.price,
            priceUsd: o.price * 600,
            bnb: o.bnb,
            tok: o.bnb / o.price,
            blk: o.blk,
            log_index: seq,
            ts: o.ts,
            tx: `0x${prefix}${seq.toString(16).padStart(8, '0')}`,
            platform: 'flap',
        });
    };
    let blk = 100;
    let price = 4e-9;
    for (let b = 0; b < 8; b++) {
        const t = T0 + 600 + b * 450;
        const p1 = price * 1.07;
        const p2 = p1 * 1.07;
        out.push(mk({ buy: true, wallet: `0xw${b}a`, price: p1, bnb: 0.35, blk, ts: t + 50 }));
        out.push(mk({ buy: true, wallet: `0xw${b}b`, price: p1, bnb: 0.35, blk, ts: t + 150 }));
        out.push(mk({ buy: true, wallet: `0xw${b}c`, price: p2, bnb: 0.35, blk, ts: t + 250 }));
        out.push(mk({ buy: false, wallet: `0xw${b}a`, price: p2, bnb: 0.05, blk, ts: t + 350 }));
        price = p2;
        blk++;
    }
    return out;
}

function buildOrganic001() {
    const ops = [];

    // 独立段 A：谓词 14 子句/12 键逐边界
    call(ops, 'callIsOrganicShapeMatched', { factors: { ...ORG_GOOD } }, 'orgGood');
    call(ops, 'callIsOrganicShapeMatched', { factors: { ...ORG_BAD } }, 'orgBad');
    call(ops, 'callIsOrganicShapeMatched', { factors: null }, 'orgNull');
    call(ops, 'callIsOrganicShapeMatched', { factors: {} }, 'orgEmpty');
    const orgCases = [
        ['tokenAgeSec', 2.999, 3], ['actTotalBnb', 2.09999, 2.1],
        ['tradesPerSecSinceLaunch', 1.4999, 1.5], ['blockGapLe1Pct16', 79.99, 80],
        ['bundle2WalletBnbSharePct', 59.99, 60], ['firstBlockBuySupplyPct', 25, 24.999],
        ['firstBlockBuySupplyPct', 26, 24.99], ['launchBundleClusterSharePct', 40.01, 40],
        ['currentVsLaunchPct', 79.99, 80], ['currentVsLaunchPct', 300.01, 300],
        ['tradedBlkCount', 4, 5], ['tradedBlkCount', 71, 70],
        ['minMaxBlockSpan', 4, 5], ['gmgnRouterBuySharePct', 60.01, 60],
        ['riseSpeed', 449.99, 450],
    ];
    orgCases.forEach(([k, no, yes], i) => {
        call(ops, 'callIsOrganicShapeMatched', { factors: { ...ORG_GOOD, [k]: no } }, `orgCaseNo${i}`);
        call(ops, 'callIsOrganicShapeMatched', { factors: { ...ORG_GOOD, [k]: yes } }, `orgCaseYes${i}`);
    });
    const orgDeps = [...T4G_ORGANIC_DEPENDENCY_KEYS];
    orgDeps.forEach((k, i) => {
        for (const [tag, v] of [['Null', null], ['NaN', NaN], ['Inf', Infinity], ['Str', '5'], ['Undef', undefined]]) {
            call(ops, 'callIsOrganicShapeMatched', { factors: { ...ORG_GOOD, [k]: v } }, `orgKey${tag}${i}`);
        }
        const missing = { ...ORG_GOOD };
        delete missing[k];
        call(ops, 'callIsOrganicShapeMatched', { factors: missing }, `orgKeyMissing${i}`);
    });

    // 独立段 B：latch / 单调 / 非有限 now / 舍入 / 同 ts
    const regOrg = (tok) => reg(ops, tok, { createdAtMs: T0, totalSupply: 2e9, platform: 'flap' });
    regOrg('0xorg1');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg1', now: T0, factors: { ...ORG_GOOD } }, 'orgN1');
    state(ops, '0xorg1', ORGANIC_STATE_FIELDS, 'org1S1');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg1', now: T0 + 29994, factors: { ...ORG_GOOD } }, 'orgN2');
    state(ops, '0xorg1', ORGANIC_STATE_FIELDS, 'org1S2');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg1', now: T0 + 30005, factors: { ...ORG_BAD } }, 'orgN3');
    state(ops, '0xorg1', ORGANIC_STATE_FIELDS, 'org1S3');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg1', now: T0 - 1, factors: { ...ORG_GOOD } }, 'orgN4Backdate');
    state(ops, '0xorg1', ORGANIC_STATE_FIELDS, 'org1S4');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg1', now: Infinity, factors: { ...ORG_GOOD } }, 'orgN5Inf');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg1', now: NaN, factors: { ...ORG_GOOD } }, 'orgN6NaN');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg1', now: undefined, factors: { ...ORG_GOOD } }, 'orgN7Undef');
    state(ops, '0xorg1', ORGANIC_STATE_FIELDS, 'org1S7');

    regOrg('0xorg2');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg2', now: T0, factors: null }, 'org2NullFactors');
    state(ops, '0xorg2', ORGANIC_STATE_FIELDS, 'org2S1');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg2', now: T0, factors: { ...ORG_GOOD } }, 'org2SameNowGood');
    state(ops, '0xorg2', ORGANIC_STATE_FIELDS, 'org2S2');

    regOrg('0xorg3');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg3', now: T0, factors: { ...ORG_GOOD } }, 'org3a');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg3', now: T0 + 29990, factors: { ...ORG_BAD } }, 'org3b');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg3', now: T0 + 30010, factors: { ...ORG_BAD } }, 'org3c');
    state(ops, '0xorg3', ORGANIC_STATE_FIELDS, 'org3S');

    regOrg('0xorg4');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg4', now: T0, factors: { ...ORG_BAD } }, 'org4a');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg4', now: T0 + 5000, factors: { ...ORG_BAD } }, 'org4b');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg4', now: T0 + 6000, factors: { ...ORG_GOOD } }, 'org4c');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg4', now: T0 + 36000, factors: { ...ORG_BAD } }, 'org4d');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg4', now: T0 + 36600, factors: { ...ORG_BAD } }, 'org4e');
    state(ops, '0xorg4', ORGANIC_STATE_FIELDS, 'org4S');

    regOrg('0xorg5');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg5', now: T0, factors: { ...ORG_GOOD } }, 'org5a');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg5', now: T0 + 10000, factors: { ...ORG_BAD } }, 'org5b');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg5', now: T0 + 20000, factors: { ...ORG_GOOD } }, 'org5c');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg5', now: T0 + 25000, factors: { ...ORG_BAD } }, 'org5d');
    state(ops, '0xorg5', ORGANIC_STATE_FIELDS, 'org5S');

    regOrg('0xorg6');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg6', now: T0, factors: { ...ORG_GOOD } }, 'org6a');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg6', now: T0 - 1000, factors: { ...ORG_GOOD } }, 'org6back');
    state(ops, '0xorg6', ORGANIC_STATE_FIELDS, 'org6S1');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg6', now: T0 + 5000, factors: { ...ORG_BAD } }, 'org6b');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg6', now: T0 + 4000, factors: { ...ORG_GOOD } }, 'org6lateMatch');
    state(ops, '0xorg6', ORGANIC_STATE_FIELDS, 'org6S2');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorg6', now: T0 + 5000, factors: { ...ORG_GOOD } }, 'org6sameNowMatch');
    state(ops, '0xorg6', ORGANIC_STATE_FIELDS, 'org6S3');

    for (const [tok, dt, id] of [['0xorgr1', 1234, 'orgRound1234'], ['0xorgr2', 5655, 'orgRound5655'], ['0xorgr3', 1005, 'orgRound1005']]) {
        regOrg(tok);
        call(ops, 'callNoteOrganicShapeState', { token: tok, now: T0, factors: { ...ORG_GOOD } }, `${id}Match`);
        call(ops, 'callNoteOrganicShapeState', { token: tok, now: T0 + dt, factors: { ...ORG_BAD } }, id);
    }

    regOrg('0xorgf1');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorgf1', now: T0 + 1234, factors: { ...ORG_BAD } }, 'orgf1a');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorgf1', now: T0 + 1234, factors: { ...ORG_GOOD } }, 'orgf1b');
    state(ops, '0xorgf1', ORGANIC_STATE_FIELDS, 'orgf1S');
    regOrg('0xorgf2');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorgf2', now: T0 + 1234, factors: { ...ORG_GOOD } }, 'orgf2a');
    call(ops, 'callNoteOrganicShapeState', { token: '0xorgf2', now: T0 + 1234, factors: { ...ORG_BAD } }, 'orgf2b');
    state(ops, '0xorgf2', ORGANIC_STATE_FIELDS, 'orgf2S');

    // 集成段：8 块真实 tick 流三臂（emit 默认开 → 160 events）+ live 混时钟 + subset/slow
    for (const [tok, mode, pref] of [['0xorgD', 'direct', 'd'], ['0xorgF', 'deferF', 'f'], ['0xorgR', 'deferR', 'r']]) {
        reg(ops, tok, { createdAtMs: T0, totalSupply: 2e9, symbol: 'ORG', platform: 'flap' });
        const ticks = makeOrganicTicks(tok, pref);
        if (mode === 'direct') {
            for (const t of ticks) ptTick(ops, t, {});
        } else {
            for (const t of ticks) ptTick(ops, t, { deferWallet: true });
            const order = mode === 'deferF' ? ticks : ticks.slice().reverse();
            for (const t of order) awtTick(ops, t, {});
        }
        build(ops, tok, T0 + 20000, `orgArm_${mode}`);
        state(ops, tok, ORGANIC_STATE_FIELDS, `orgArmState_${mode}`);
    }

    // live 混时钟（墙钟 build 推前水位 → 后续 tick-ts 更早 build 跳过推进）
    reg(ops, '0xorgJ', { createdAtMs: T0, totalSupply: 2e9, symbol: 'ORG', platform: 'flap' });
    {
        const ticks = makeOrganicTicks('0xorgJ', 'j');
        for (const t of ticks) ptTick(ops, t, { emitFactors: false });
        build(ops, '0xorgJ', T0 + 4600, 'orgLiveB1');
        state(ops, '0xorgJ', ORGANIC_STATE_FIELDS, 'orgLiveS1');
        build(ops, '0xorgJ', T0 + 50000, 'orgLiveWall');
        state(ops, '0xorgJ', ORGANIC_STATE_FIELDS, 'orgLiveS2');
        build(ops, '0xorgJ', T0 + 9000, 'orgLiveBack');
        state(ops, '0xorgJ', ORGANIC_STATE_FIELDS, 'orgLiveS3');
    }

    // subset / slow organic（0xorgD 已 latch；now 20000 同刻）
    buildTrig(ops, '0xorgD', T0 + 20000, ['secSinceOrganicShape'], 'orgSubset');
    buildTrig(ops, '0xorgD', T0 + 20000, ['secSinceOrganicShape', 'mmShapeBrokenSec'], 'orgSlowWith');
    buildTrig(ops, '0xorgD', T0 + 20000, ['tokenAgeSec', 'mmShapeBrokenSec'], 'orgSlowWithout');
    state(ops, '0xorgD', ORGANIC_STATE_FIELDS, 'orgSubsetState');

    return mkDef('fa-t4g-organic-001', {
        scope: 'both',
        requires: ['T4b', 'T4c', 'T4e', 'T4i'],
        description: 'organic secSinceOrganicShape：independent 段 isOrganicShapeMatched 14 子句/12 键逐边界+null/NaN/Inf/字符串/缺键；latch 只写最近匹配/单调/非有限 now/舍入 1234·5655·1005ms/同 ts；integration 段 8 块真实 tick 三臂（direct/defer 正序/defer 逆序，B7 不跨臂等价）；live 混时钟守卫；subset/slow 含/不含键',
        ops,
        eventsExpectCount: 160,
        pathDependent: true,
        notes: 'B7：defer 逆序被 now<lastEval 守卫跳过匹配帧（lastMs=null）；三臂独立期望。events 160 = 32 + 64 + 64。organic 12 依赖键不在 T4g 31 键投影内（键存在性/值比较由 recorder 自检与既有 JS 测试覆盖）。',
    });
}

function checkOrganic001(fx) {
    assertEq(dec(fx, 'orgGood'), true, 'orgGood');
    assertEq(dec(fx, 'orgBad'), false, 'orgBad');
    assertEq(dec(fx, 'orgNull'), false, 'orgNull');
    assertEq(dec(fx, 'orgEmpty'), false, 'orgEmpty');
    for (let i = 0; i < 15; i++) {
        assertEq(dec(fx, `orgCaseNo${i}`), false, `orgCaseNo${i}`);
        assertEq(dec(fx, `orgCaseYes${i}`), true, `orgCaseYes${i}`);
    }
    for (let i = 0; i < 12; i++) {
        for (const tag of ['Null', 'NaN', 'Inf', 'Str', 'Undef', 'Missing']) {
            assertEq(dec(fx, `orgKey${tag}${i}`), false, `orgKey${tag}${i}`);
        }
    }
    assertEq(dec(fx, 'orgN1'), 0, 'orgN1');
    const s2 = dec(fx, 'org1S2');
    assertEq(s2._organicShapeLastMs, T0 + 29994, 'org1S2 lastMs reset');
    assertClose(dec(fx, 'orgN3'), 0.01, 'orgN3 11ms', 1e-12);
    const s4 = dec(fx, 'org1S4');
    assertEq(s4._organicShapeLastMs, T0 + 29994, 'backdate null keeps lastMs');
    assertEq(s4._organicShapeLastEvalMs, T0 + 30005, 'backdate keeps lastEval');
    assertEq(dec(fx, 'orgN4Backdate'), null, 'backdate null');
    assertEq(dec(fx, 'orgN5Inf'), null, 'Inf null');
    assertEq(dec(fx, 'orgN6NaN'), null, 'NaN null');
    assertEq(dec(fx, 'orgN7Undef'), null, 'undefined now null');
    const s7 = dec(fx, 'org1S7');
    assertEq(s7._organicShapeLastEvalMs, T0 + 30005, 'nonfinite now no state change');
    const o2 = dec(fx, 'org2S1');
    assertEq(o2._organicShapeLastMs, null, 'factors null lastMs null');
    assertEq(o2._organicShapeLastEvalMs, T0, 'factors null still advances lastEval');
    assertEq(dec(fx, 'org2SameNowGood'), 0, 'same now match 0');
    assertClose(dec(fx, 'org3b'), 29.99, 'org3b', 1e-12);
    assertClose(dec(fx, 'org3c'), 30.01, 'org3c', 1e-12);
    assertEq(dec(fx, 'org4a'), null, 'org4a null');
    assertEq(dec(fx, 'org4b'), null, 'org4b null');
    assertEq(dec(fx, 'org4c'), 0, 'org4c match 0');
    assertEq(dec(fx, 'org4d'), 30, 'org4d 30');
    assertClose(dec(fx, 'org4e'), 30.6, 'org4e 30.6', 1e-12);
    assertEq(dec(fx, 'org5a'), 0, 'org5a');
    assertEq(dec(fx, 'org5b'), 10, 'org5b');
    assertEq(dec(fx, 'org5c'), 0, 'org5c reset 0');
    assertEq(dec(fx, 'org5d'), 5, 'org5d 5');
    assertEq(dec(fx, 'org6back'), null, 'org6back');
    assertEq(dec(fx, 'org6lateMatch'), 4, 'org6lateMatch computes from lastMs');
    assertEq(dec(fx, 'org6sameNowMatch'), 0, 'org6sameNowMatch');
    assertClose(dec(fx, 'orgRound1234'), 1.23, 'orgRound1234', 1e-12);
    assertClose(dec(fx, 'orgRound5655'), 5.66, 'orgRound5655', 1e-12);
    assertEq(dec(fx, 'orgRound1005'), 1, 'orgRound1005');
    assertEq(dec(fx, 'orgf1a'), null, 'orgf1a');
    assertEq(dec(fx, 'orgf1b'), 0, 'orgf1b same ts match');
    assertEq(dec(fx, 'orgf2a'), 0, 'orgf2a');
    assertEq(dec(fx, 'orgf2b'), 0, 'orgf2b true/false same ts keeps latch');
    assertEq(dec(fx, 'orgf2S')._organicShapeLastMs, T0 + 1234, 'orgf2 latch kept');
    // arms
    for (const [mode, expLast, expVal] of [['direct', T0 + 4100, 15.9], ['deferF', T0 + 4100, 15.9], ['deferR', null, null]]) {
        const st = dec(fx, `orgArmState_${mode}`);
        assertHasAllT4g(dec(fx, `orgArm_${mode}`), `orgArm_${mode}`);
        assertEq(st._organicShapeLastMs, expLast, `orgArmState_${mode} lastMs`);
        assertEq(dec(fx, `orgArm_${mode}`).secSinceOrganicShape, expVal, `orgArm_${mode} sec`);
    }
    // live clock
    assertEq(dec(fx, 'orgLiveB1').secSinceOrganicShape, 0, 'orgLiveB1 matched 0');
    assertClose(dec(fx, 'orgLiveWall').secSinceOrganicShape, 45.4, 'orgLiveWall 45.4', 1e-12);
    assertClose(dec(fx, 'orgLiveBack').secSinceOrganicShape, 4.4, 'orgLiveBack 4.4', 1e-12);
    const ls3 = dec(fx, 'orgLiveS3');
    assertEq(ls3._organicShapeLastEvalMs, T0 + 50000, 'orgLive lastEval stays wall');
    assertEq(ls3._organicShapeLastMs, T0 + 4600, 'orgLive lastMs stays');
    // subset/slow
    const sub = dec(fx, 'orgSubset');
    assertHasAllT4gAbsentOk(sub);
    assertEq(sub.secSinceOrganicShape, 15.9, 'orgSubset value');
    assertEq(Object.keys(sub).length, 1, 'orgSubset projection only sec key');
    const sw = dec(fx, 'orgSlowWith');
    assertHasAllT4g(sw, 'orgSlowWith');
    assertEq(sw.secSinceOrganicShape, 15.9, 'orgSlowWith value');
    const swo = dec(fx, 'orgSlowWithout');
    assertEq(Object.prototype.hasOwnProperty.call(swo, 'secSinceOrganicShape'), false, 'orgSlowWithout absent');
    assertEq(Object.keys(swo).length, 30, 'orgSlowWithout 30 T4g keys');
}
function assertHasAllT4gAbsentOk(v) {
    if (v === null || typeof v !== 'object') throw new Error('projection not object');
}

// ───────────────────────── 9. fa-t4g-slow-groups-001 ─────────────────────────

function buildSlowGroups001() {
    const ops = [];
    const P = { platform: 'flap' };
    const mc = cfg({ marketMinCohort: 1 });

    // 准备活跃状态：dip / EPR peak / postPeak / market / organic(patch)
    reg(ops, '0xslowd', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xslowd', { wallet: '0xa', ts: T0, price: 1e-7, bnb: 0.1, tok: 10, blk: 100, ...P });
    pt(ops, '0xslowd', { wallet: '0xa', ts: T0 + 1000, price: 0.86e-7, bnb: 0.1, tok: 10, blk: 101, ...P });
    build(ops, '0xslowd', T0 + 2000, 'sgDipFull');
    patch(ops, '0xslowd', { _mmShapeBrokenSinceMs: T0, _mmShapeLastEvalMs: T0 + 999999 });

    reg(ops, '0xslowe', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xslowe', { wallet: '0xb', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 110, li: 1, ...P });
    pt(ops, '0xslowe', { wallet: '0xb', ts: T0 + 5000, price: 8e-9, bnb: 0.05, tok: 50, blk: 111, li: 1, ...P });
    build(ops, '0xslowe', T0 + 5000, 'sgEprFull');

    reg(ops, '0xslowp', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xslowp', { wallet: '0xc', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 120, ...P });
    pt(ops, '0xslowp', { wallet: '0xc', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 5, blk: 121, ...P });
    build(ops, '0xslowp', T0 + 3000, 'sgPostFull');

    reg(ops, '0xorgslow', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    patch(ops, '0xorgslow', { _organicShapeLastMs: T0, _organicShapeLastEvalMs: T0 + 999999 });

    // 慢路径 neededKeys（含 non-fast mmShapeBrokenSec 强制回落）
    buildTrig(ops, '0xslowd', T0 + 4000, ['dipActive', 'mmShapeBrokenSec'], 'sgDipReq');
    state(ops, '0xslowd', [...DIP_STATE_FIELDS, ...MM_STATE_FIELDS], 'sgDipStateAfterSlow');
    buildTrig(ops, '0xslowd', T0 + 4000, ['tokenAgeSec', 'mmShapeBrokenSec'], 'sgDipNoReq');
    buildTrig(ops, '0xslowe', T0 + 6000, ['upLegNetBnb', 'mmShapeBrokenSec'], 'sgEprReq');
    buildTrig(ops, '0xslowe', T0 + 6000, ['tokenAgeSec', 'mmShapeBrokenSec'], 'sgEprNoReq');
    build(ops, '0xslowd', T0 + 3000, 'sgMarketFull');
    buildTrig(ops, '0xslowd', T0 + 3000, ['marketNewbornCount1h', 'mmShapeBrokenSec'], 'sgMarketReq');
    buildTrig(ops, '0xslowd', T0 + 3000, ['tokenAgeSec', 'mmShapeBrokenSec'], 'sgMarketNoReq');
    buildTrig(ops, '0xslowp', T0 + 3000, ['postPeakLiqPct', 'mmShapeBrokenSec'], 'sgPostReq');
    buildTrig(ops, '0xslowp', T0 + 3000, ['tokenAgeSec', 'mmShapeBrokenSec'], 'sgPostNoReq');
    buildTrig(ops, '0xorgslow', T0 + 3000, ['secSinceOrganicShape', 'mmShapeBrokenSec'], 'sgOrgReq');
    buildTrig(ops, '0xorgslow', T0 + 3000, ['tokenAgeSec', 'mmShapeBrokenSec'], 'sgOrgNoReq');
    state(ops, '0xorgslow', ORGANIC_STATE_FIELDS, 'sgOrgState');

    // subset 逐键（fast 路径只返回 requested）
    buildTrig(ops, '0xslowd', T0 + 4000, ['dipActive', 'marketNewbornCount1h'], 'sgSubset2');
    buildTrig(ops, '0xslowd', T0 + 4000, ['dipActive', 'dipTriggerDropPct'], 'sgSubsetDip2');
    buildTrig(ops, '0xslowd', T0 + 4000, ['postPeakLiqPct'], 'sgPostSlowOnly');
    state(ops, '0xslowd', DIP_STATE_FIELDS, 'sgFinalState');

    return mkDef('fa-t4g-slow-groups-001', {
        scope: 'integration',
        requires: ['T4i'],
        shared: sharedInit(true),
        config: mc,
        ops,
        description: '慢路径 neededKeys（_buildFactorMap opts.neededKeys / buildTriggerFactorMap 非 fast 键回落）组级 all-or-nothing：dip/EPR/market 任一请求→整组实值（带活跃状态）、整组未请求→默认/null；postPeakLiqPct 单键 _need；postPeakBuy3 无条件；organic 含键→发射、不含→缺席；subset 逐键只返回 requested',
        eventsExpectCount: 0,
        notes: 'spec §2.3/§9.2 B2：慢路径 31 键中 secSinceOrganicShape 仅请求时发射；dip/EPR/market 组级 all-or-nothing；subset 才逐键 need 过滤。',
    });
}

function checkSlowGroups001(fx) {
    const fFull = dec(fx, 'sgDipFull');
    assertHasAllT4g(fFull, 'slow.sgDipFull');
    assertEq(fFull.dipActive, 1, 'sgDipFull active');
    const dipReq = dec(fx, 'sgDipReq');
    assertEq(dipReq.dipActive, 1, 'sgDipReq dipActive');
    assertEq(dipReq.dipPreHighMcap, 100, 'sgDipReq preHighMcap');
    assertClose(dipReq.dipTriggerDropPct, -14, 'sgDipReq drop', 1e-9);
    assertEq(dipReq.dipReboundPct, 0, 'sgDipReq rebound');
    assertEq(dipReq.shakeoutReclaim, 0, 'sgDipReq reclaim');
    const dipNo = dec(fx, 'sgDipNoReq');
    assertEq(dipNo.dipActive, 0, 'sgDipNoReq default');
    assertEq(dipNo.dipPreHighMcap, null, 'sgDipNoReq preHigh null');
    assertEq(dipNo.dipTriggerDropPct, 0, 'sgDipNoReq drop0');
    const dipSt = dec(fx, 'sgDipStateAfterSlow');
    assertEq(dipSt._mmShapeBrokenSinceMs, T0, 'slow mmShape state untouched');
    const eprReq = dec(fx, 'sgEprReq');
    assertEq(eprReq.postPeakLowAgeSec !== null, true, 'sgEprReq age present');
    assertEq(eprReq.reboundFromPostPeakLowPct !== null, true, 'sgEprReq rebound present');
    assertEq(eprReq.maxDrawdownFromPeakPct !== null, true, 'sgEprReq mdd present');
    assertEq(eprReq.upLegNetBnb !== null, true, 'sgEprReq upLeg present');
    assertEq(eprReq.waveBuyerStillLongPct !== null, true, 'sgEprReq wave present');
    const eprNo = dec(fx, 'sgEprNoReq');
    for (const k of ['postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct', 'upLegNetBnb', 'waveBuyerStillLongPct']) {
        assertEq(eprNo[k], null, `sgEprNoReq null ${k}`);
    }
    // market
    const mFull = dec(fx, 'sgMarketFull');
    const mReq = dec(fx, 'sgMarketReq');
    for (const k of MARKET_KEYS) assertEq(mReq[k], mFull[k], `sgMarketReq equals full ${k}`);
    assertEq(mReq.marketNewbornCount1h !== null, true, 'sgMarketReq newborn non-null');
    const mNo = dec(fx, 'sgMarketNoReq');
    for (const k of MARKET_KEYS) assertEq(mNo[k], null, `sgMarketNoReq null ${k}`);
    // postPeak
    const pReq = dec(fx, 'sgPostReq');
    assertEq(pReq.postPeakLiqPct, 50, 'sgPostReq liqPct 50');
    const pNo = dec(fx, 'sgPostNoReq');
    assertEq(pNo.postPeakLiqPct, null, 'sgPostNoReq null');
    assertEq(pNo.postPeakBuyBnb, pReq.postPeakBuyBnb, 'sgPostBuyBnb unconditional');
    assertEq(pNo.postPeakSmallBuyShareBnbPct, pReq.postPeakSmallBuyShareBnbPct, 'sgPostBnbPct unconditional');
    // organic slow
    const oReq = dec(fx, 'sgOrgReq');
    assertEq(Object.prototype.hasOwnProperty.call(oReq, 'secSinceOrganicShape'), true, 'sgOrgReq present');
    assertEq(oReq.secSinceOrganicShape, 3, 'sgOrgReq value 3');
    const oNo = dec(fx, 'sgOrgNoReq');
    assertEq(Object.prototype.hasOwnProperty.call(oNo, 'secSinceOrganicShape'), false, 'sgOrgNoReq absent');
    assertEq(dec(fx, 'sgOrgState')._organicShapeLastEvalMs, T0 + 999999, 'slow organic state untouched (backdate guard)');
    // subset
    const s2 = dec(fx, 'sgSubset2');
    assertEq(Object.keys(s2).sort().join(','), 'dipActive,marketNewbornCount1h', 'sgSubset2 keys');
    assertEq(s2.dipActive, 1, 'sgSubset2 dip');
    assertEq(s2.marketNewbornCount1h, mFull.marketNewbornCount1h, 'sgSubset2 market value');
    const sDip2 = dec(fx, 'sgSubsetDip2');
    assertEq(Object.keys(sDip2).sort().join(','), 'dipActive,dipTriggerDropPct', 'sgSubsetDip2 keys');
    const postSlow = dec(fx, 'sgPostSlowOnly');
    assertEq(Object.prototype.hasOwnProperty.call(postSlow, 'postPeakLiqPct'), true, 'postPeakLiqPct non-fast slow present');
    assertEq(Object.keys(postSlow).length, 30, 'postPeakLiqPct non-fast slow 30 keys');
}

// ───────────────────────── 10. fa-t4g-neededkeys-001 ─────────────────────────

const T4G_SUBSET_FAST_KEYS = Object.freeze([
    'dipActive', 'dipPreHighMcap', 'dipReboundPct', 'dipTriggerDropPct', 'shakeoutReclaim',
    'postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct', 'upLegNetBnb',
    'waveBuyerStillLongPct', ...MARKET_KEYS, 'secSinceOrganicShape',
]);
const T4G_NON_FAST_KEYS = Object.freeze([
    'mmShapeBrokenSec', 'mmShapeBrokenStrictSec', 'postPeakBuyBnb', 'postPeakLiqPct',
    'postPeakSmallBuyShareBnbPct', 'postPeakSmallBuyShareCntPct',
]);

function buildNeededKeys001() {
    const ops = [];
    const P = { platform: 'flap' };
    const mc = cfg({ marketMinCohort: 1 });

    // 准备状态
    reg(ops, '0xnkd', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xnkd', { wallet: '0xa', ts: T0, price: 1e-7, bnb: 0.1, tok: 10, blk: 100, ...P });
    pt(ops, '0xnkd', { wallet: '0xa', ts: T0 + 1000, price: 0.86e-7, bnb: 0.1, tok: 10, blk: 101, ...P });
    build(ops, '0xnkd', T0 + 2000, 'nkFull');
    buildTrig(ops, '0xnkd', T0 + 2000, null, 'nkTriggerNull');
    state(ops, '0xnkd', DIP_STATE_FIELDS.concat(MM_STATE_FIELDS), 'nkBaseState');
    patch(ops, '0xnkd', { _mmShapeBrokenSinceMs: T0, _mmShapeLastEvalMs: T0 + 999999 });

    reg(ops, '0xnke', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xnke', { wallet: '0xb', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 110, li: 1, ...P });
    pt(ops, '0xnke', { wallet: '0xb', ts: T0 + 5000, price: 8e-9, bnb: 0.05, tok: 50, blk: 111, li: 1, ...P });
    build(ops, '0xnke', T0 + 5000, 'nkEprFull');

    reg(ops, '0xnkp', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xnkp', { wallet: '0xc', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 120, ...P });
    pt(ops, '0xnkp', { wallet: '0xc', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 5, blk: 121, ...P });
    build(ops, '0xnkp', T0 + 3000, 'nkPostFull');

    // organic 真实 8 块流 emit false + 4600 build latch
    reg(ops, '0xnko', { createdAtMs: T0, totalSupply: 2e9, symbol: 'ORG', platform: 'flap' });
    for (const t of makeOrganicTicks('0xnko', 'nk')) ptTick(ops, t, { emitFactors: false });
    build(ops, '0xnko', T0 + 4600, 'nkOrgFull');
    state(ops, '0xnko', ORGANIC_STATE_FIELDS, 'nkOrgState0');

    // 25 fast 键逐键 subset
    T4G_SUBSET_FAST_KEYS.forEach((k, i) => {
        buildTrig(ops, '0xnkd', T0 + 4000, [k], `nkFast_${k}`, undefined, k);
    });
    // 6 非 fast 键回落 slow（各返回 30 键投影）
    T4G_NON_FAST_KEYS.forEach((k) => {
        buildTrig(ops, '0xnkd', T0 + 4000, [k], `nkSlow_${k}`, undefined, k);
    });
    // fast list 外键（platform）subset 返回不在 T4G 投影 → 空对象
    buildTrig(ops, '0xnkd', T0 + 4000, ['platform'], 'nkOutside');
    // 非 fast 组合慢路径：dip/EPR/postPeak 组值
    buildTrig(ops, '0xnkd', T0 + 4000, ['dipActive', 'mmShapeBrokenSec'], 'nkSlowDip');
    buildTrig(ops, '0xnke', T0 + 6000, ['upLegNetBnb', 'mmShapeBrokenSec'], 'nkSlowEpr');
    buildTrig(ops, '0xnkp', T0 + 3000, ['postPeakLiqPct', 'mmShapeBrokenSec'], 'nkSlowPost');
    // mmShape slow 只读
    buildTrig(ops, '0xnkd', T0 + 4000, ['mmShapeBrokenSec', 'tokenAgeSec'], 'nkMmSlowRead');
    state(ops, '0xnkd', MM_STATE_FIELDS, 'nkMmSlowState');
    // organic subset / slow 含/不含键 + 状态推进
    buildTrig(ops, '0xnko', T0 + 4600, ['secSinceOrganicShape'], 'nkOrgSubset');
    state(ops, '0xnko', ORGANIC_STATE_FIELDS, 'nkOrgState1');
    buildTrig(ops, '0xnko', T0 + 5000, ['secSinceOrganicShape'], 'nkOrgSubset2');
    state(ops, '0xnko', ORGANIC_STATE_FIELDS, 'nkOrgState2');
    buildTrig(ops, '0xnko', T0 + 4600, ['secSinceOrganicShape', 'mmShapeBrokenSec'], 'nkOrgSlowWith');
    buildTrig(ops, '0xnko', T0 + 4600, ['tokenAgeSec', 'mmShapeBrokenSec'], 'nkOrgSlowWithout');
    // 完整 vs trigger null 逐位一致（新 token 避免状态差）
    reg(ops, '0xnkcmp', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xnkcmp', { wallet: '0xd', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 130, ...P });
    pt(ops, '0xnkcmp', { wallet: '0xd', ts: T0 + 1000, price: 0.9e-8, bnb: 0.05, tok: 5, blk: 131, ...P });
    build(ops, '0xnkcmp', T0 + 2000, 'nkCmpFull');
    buildTrig(ops, '0xnkcmp', T0 + 2000, null, 'nkCmpTriggerNull');
    // postPeakLiqPct 单键慢路径
    buildTrig(ops, '0xnkp', T0 + 3000, ['postPeakLiqPct'], 'nkPostLiqSlow');

    return mkDef('fa-t4g-neededkeys-001', {
        scope: 'integration',
        requires: ['T4b', 'T4c', 'T4e', 'T4i'],
        shared: sharedInit(true),
        config: mc,
        ops,
        description: 'neededKeys 三路径矩阵：完整 vs buildTriggerFactorMap(null) 逐位；25 fast 键逐键 subset（仅 requested 在场）；6 非 fast 键回落 slow（30 键投影）；fast 外键返回形状；slow dip/EPR/postPeak 组值；mmShape slow 只读不推进；organic subset/slow 含键发射+推进、不含键缺席；postPeakLiqPct 非 fast 慢路径',
        eventsExpectCount: 0,
        notes: 'subset 路径返回 requested ∪ (organic 12 deps)；12 deps 不在 T4g 31 键投影内（逐键 Object.is 由既有 JS 测试/recorder 自检覆盖）。',
    });
}

function checkNeededKeys001(fx) {
    const full = dec(fx, 'nkFull');
    const trigNull = dec(fx, 'nkTriggerNull');
    assertHasAllT4g(full, 'nkFull');
    assertHasAllT4g(trigNull, 'nkTriggerNull');
    for (const k of T4G_KEYS) assertEq(full[k], trigNull[k], `nk full vs triggerNull ${k}`);
    // fast 25
    for (const k of T4G_SUBSET_FAST_KEYS) {
        const r = dec(fx, `nkFast_${k}`);
        assertEq(Object.keys(r).length, 1, `nkFast_${k} single key`);
        assertEq(Object.prototype.hasOwnProperty.call(r, k), true, `nkFast_${k} has key`);
    }
    // slow 6
    for (const k of T4G_NON_FAST_KEYS) {
        const r = dec(fx, `nkSlow_${k}`);
        assertEq(Object.keys(r).length, 30, `nkSlow_${k} 30 keys`);
        assertEq(Object.prototype.hasOwnProperty.call(r, k), true, `nkSlow_${k} has key`);
    }
    assertEq(Object.keys(dec(fx, 'nkOutside')).length, 0, 'nkOutside empty projection');
    const sd = dec(fx, 'nkSlowDip');
    assertEq(sd.dipActive, 1, 'nkSlowDip active');
    assertEq(sd.dipPreHighMcap, 100, 'nkSlowDip preHigh');
    const se = dec(fx, 'nkSlowEpr');
    assertEq(se.postPeakLowAgeSec !== null, true, 'nkSlowEpr age');
    assertEq(se.waveBuyerStillLongPct !== null, true, 'nkSlowEpr wave');
    const sp = dec(fx, 'nkSlowPost');
    assertEq(sp.postPeakLiqPct, 50, 'nkSlowPost liq 50');
    const mmSlow = dec(fx, 'nkMmSlowRead');
    assertEq(mmSlow.mmShapeBrokenSec, 4, 'nkMmSlowRead 4');
    const mmSt = dec(fx, 'nkMmSlowState');
    assertEq(mmSt._mmShapeLastEvalMs, T0 + 999999, 'slow mmShape not advance');
    // organic
    const orgSub = dec(fx, 'nkOrgSubset');
    assertEq(Object.keys(orgSub).length, 1, 'nkOrgSubset projection 1');
    assertEq(orgSub.secSinceOrganicShape, 0, 'nkOrgSubset matched now →0');
    const os1 = dec(fx, 'nkOrgState1');
    assertEq(os1._organicShapeLastMs, T0 + 4600, 'nkOrgState1 lastMs');
    assertEq(os1._organicShapeLastEvalMs, T0 + 4600, 'nkOrgState1 lastEval');
    const os2 = dec(fx, 'nkOrgState2');
    assertEq(os2._organicShapeLastMs, T0 + 5000, 'nkOrgSubset2 advances latch 5000');
    assertEq(os2._organicShapeLastEvalMs, T0 + 5000, 'nkOrgState2 lastEval 5000');
    const osw = dec(fx, 'nkOrgSlowWith');
    assertEq(Object.prototype.hasOwnProperty.call(osw, 'secSinceOrganicShape'), true, 'nkOrgSlowWith present');
    const oswo = dec(fx, 'nkOrgSlowWithout');
    assertEq(Object.prototype.hasOwnProperty.call(oswo, 'secSinceOrganicShape'), false, 'nkOrgSlowWithout absent');
    // cmp full vs trigger null
    const cf = dec(fx, 'nkCmpFull');
    const ct = dec(fx, 'nkCmpTriggerNull');
    checkLastDiff('nkCmp', cf, ct);
    // post slow
    const pls = dec(fx, 'nkPostLiqSlow');
    assertEq(pls.postPeakLiqPct, 50, 'nkPostLiqSlow 50');
    assertEq(Object.keys(pls).length, 30, 'nkPostLiqSlow 30 keys');
}

function checkLastDiff(label, a, b) {
    for (const k of T4G_KEYS) assertEq(a[k], b[k], `${label} diff ${k}`);
}

// ───────────────────────── 11. fa-t4g-keys-independent-001 ─────────────────────────

function buildKeysIndependent001() {
    const ops = [];
    call(ops, 'getFactorKeys', {}, 'keysFull');
    call(ops, 'getPreFilterSkipped', {}, 'skip0');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 100, maxAgeMinutes: 200 }] }, 'setPreOut');
    call(ops, 'getFactorKeys', {}, 'keysOut');
    call(ops, 'getPreFilterSkipped', {}, 'skip1');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 0, maxAgeMinutes: 1 }] }, 'setPreIn');
    call(ops, 'getFactorKeys', {}, 'keysIn');
    call(ops, 'getPreFilterSkipped', {}, 'skipStill1');
    call(ops, 'setPreFilter', { ranges: null }, 'setPreNull');
    call(ops, 'getFactorKeys', {}, 'keysBack');
    return mkDef('fa-t4g-keys-independent-001', {
        scope: 'independent',
        requires: [],
        description: 'getFactorKeys 严格探针：独立模式 JS 全量 490/sha 07d95b + 返回 sorted T4g 31 Set；preFilter 出窗 23 键/skipped+1；区间含 0 回 490 键（skipped 不增）；清除后回 31',
        ops,
        notes: '不做纯函数化（严格探针路径）；JS oracle 全量键数/sha 记录于 jsOracle。',
    });
}

function checkKeysIndependent001(fx) {
    const full = dec(fx, 'keysFull');
    assertEq(full.size, 31, 'keysFull 31');
    for (const k of T4G_KEYS) assertEq(full.has(k), true, `keysFull has ${k}`);
    const out = dec(fx, 'keysOut');
    assertEq(out.size, 23, 'keysOut 23');
    assertEq(dec(fx, 'skip0'), 0, 'skip0');
    assertEq(dec(fx, 'skip1'), 1, 'skip1');
    const inn = dec(fx, 'keysIn');
    assertEq(inn.size, 31, 'keysIn 31');
    assertEq(dec(fx, 'skipStill1'), 1, 'skipStill1');
    assertEq(dec(fx, 'keysBack').size, 31, 'keysBack 31');
    const oracle = decode(fx.jsOracle);
    assertEq(oracle.getFactorKeys.length, 4, 'oracle 4 calls');
    assertEq(oracle.getFactorKeys[0].fullKeyCount, 490, 'oracle full 490');
    assertEq(oracle.getFactorKeys[0].fullKeysSha256, FULL_KEYS_SHA256, 'oracle sha');
    assertEq(oracle.getFactorKeys[1].fullKeyCount, 23, 'oracle out 23');
    assertEq(oracle.getFactorKeys[2].fullKeyCount, 490, 'oracle in 490');
    assertEq(oracle.getFactorKeys[3].fullKeyCount, 490, 'oracle back 490');
}

// ───────────────────────── 12. fa-t4g-keys-feedon-001 ─────────────────────────

function buildKeysFeedon001() {
    const ops = [];
    const P = { platform: 'flap' };
    call(ops, 'getFactorKeys', {}, 'keysFeed');
    call(ops, 'getMarketRegistrySize', {}, 'reg0');
    reg(ops, '0xkf', { createdAtMs: TM - 1000, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xkf', { ts: TM + 1000, price: 1e-8, bnb: 0.3, tok: 30, blk: 100, wallet: 'wk', ...P });
    call(ops, 'computeMarketSnapshot', { now: TM + 2000 }, 'snapFrozen');
    build(ops, '0xkf', TM + 2000, 'buildFrozen');
    call(ops, 'computeMarketSnapshot', { now: TM + MIN + 1000 }, 'snapNext');
    build(ops, '0xkf', TM + MIN + 1000, 'buildNext');
    return mkDef('fa-t4g-keys-feedon-001', {
        scope: 'independent',
        requires: ['T4a'],
        clock: { nowMs: TM },
        shared: sharedInit(true),
        config: cfg({ marketMinCohort: 1 }),
        description: 'getFactorKeys 探针在 feed on 下写 _marketRegime.snapMinute/snap 副作用：先 getFactorKeys(now=TM) 冻结空快照 → 同分钟 tick → computeMarketSnapshot/build 仍读冻结空快照（newborn0/buy0/tradeCount0/wallets0）；下一分钟解冻见 0.3/1/1',
        ops,
        eventsExpectCount: 0,
        notes: '严格复刻探针路径（不做纯函数化）：探针完整 build 调 _getMarketSnapshot(Date.now=固定钟) 冻结分钟快照。',
    });
}

function checkKeysFeedon001(fx) {
    const k = dec(fx, 'keysFeed');
    assertEq(k.size, 31, 'keysFeed 31');
    const sf = dec(fx, 'snapFrozen');
    assertEq(sf.minuteKey, Math.floor(TM / 60000), 'snapFrozen minuteKey');
    assertEq(sf.newborn1h, 0, 'snapFrozen newborn0');
    assertEq(sf.flowBuyBnb, 0, 'snapFrozen buy0');
    assertEq(sf.tradeCount, 0, 'snapFrozen n0');
    assertEq(sf.activeWallets, 0, 'snapFrozen wallets0');
    const bf = dec(fx, 'buildFrozen');
    assertEq(bf.marketNewbornCount1h, 0, 'buildFrozen newborn0');
    assertEq(bf.marketBuyBnb10m, 0, 'buildFrozen buy0');
    assertEq(bf.marketTradeCount10m, 0, 'buildFrozen n0');
    assertEq(bf.marketActiveWallets10m, 0, 'buildFrozen wallets0');
    const sn = dec(fx, 'snapNext');
    assertEq(sn.newborn1h, 1, 'snapNext newborn1');
    assertEq(sn.flowBuyBnb, 0.3, 'snapNext buy0.3');
    assertEq(sn.tradeCount, 1, 'snapNext n1');
    assertEq(sn.activeWallets, 1, 'snapNext wallets1');
    assertEq(sn.fedAgeMs, 60000, 'snapNext fedAge 60000');
    const bn = dec(fx, 'buildNext');
    assertEq(bn.marketBuyBnb10m, 0.3, 'buildNext buy');
    assertEq(bn.marketActiveWallets10m, 1, 'buildNext wallets');
}

// ───────────────────────── 13. fa-t4g-keys-integration-001 ─────────────────────────

function buildKeysIntegration001() {
    const ops = [];
    call(ops, 'getFactorKeys', { mode: 'integration' }, 'keys231');
    return mkDef('fa-t4g-keys-integration-001', {
        scope: 'integration',
        requires: ['T4b', 'T4c'],
        description: 'getFactorKeys 集成中间态：T4A∪T4B∪T4C∪T4G = 231 键 sorted Set 精确集合（T4i 终态 490 另由 fa-t4i-keys-001 锁定）；JS oracle 记 490/sha',
        ops,
        eventsExpectCount: 0,
        getFactorKeysMode: 'integration',
        notes: 'Rust 中间门禁恰 231 键（T4d/T4e/T4f/T4h 键不在此集合）；T4i 终态 490 由 T4i fixture 锁定。',
    });
}

function checkKeysIntegration001(fx) {
    const s = dec(fx, 'keys231');
    assertEq(s.size, 231, 'keys231 size');
    for (const k of T4G_KEYS) assertEq(s.has(k), true, `keys231 has T4g ${k}`);
    const expected = [...new Set([...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS, ...T4G_KEYS])].sort();
    assertEq(expected.length, 231, 'union 231');
    assertEq([...s].join('\n'), expected.join('\n'), 'keys231 exact order');
    const oracle = decode(fx.jsOracle);
    assertEq(oracle.getFactorKeys[0].fullKeyCount, 490, 'oracle 490');
    assertEq(oracle.getFactorKeys[0].fullKeysSha256, FULL_KEYS_SHA256, 'oracle sha');
}

// ───────────────────────── 14. fa-t4g-state-encode-001 ─────────────────────────

function buildStateEncode001() {
    const ops = [];
    const P = { platform: 'flap' };
    reg(ops, '0xenc', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    state(ops, '0xenc', T4G_EXTRA_STATE_FIELDS, 'encInitial');
    const keyA = { bn: 100, li: 1, ts: T0, seq: 7 };
    const keyB = { bn: 10, li: 2, ts: T0 + 5, seq: 1 };
    const patched = {
        _secVol: [0.1, null, null, 2.5, 1.25],
        _postPeakBuyBnb: 0.1234, _postPeakBuyCnt: 3,
        _postPeakSmallBuyBnb08: 0.025, _postPeakSmallBuyCnt10: 2,
        _dipHighDeque: [{ ts: T0, price: 1e-8 }, { ts: T0 + 1000, price: 2e-8 }],
        _dipState: { trigTs: T0, preHighPrice: 1e-7, dropPct: -12.5, troughPrice: 8e-8, reboundPct: 5.5 },
        _dipLastTriggerTs: T0,
        _shakeoutState: { trigTs: T0, preHighPrice: 1e-7, reclaimedAt: T0 + 1000, holdUntil: T0 + 61000, lastPrice: 1.1e-7 },
        _mmShapeBrokenSinceMs: T0, _mmShapeLastEvalMs: T0 + 999999,
        _mmShapeStrictBrokenSinceMs: T0, _mmShapeStrictLastEvalMs: T0 + 999999,
        _organicShapeLastMs: T0, _organicShapeLastEvalMs: T0 + 10,
        _eprHasPeak: true, _eprPeakPrice: 1e-8, _eprPeakAt: T0 + 123.5, _eprPeakSeq: 7, _eprPeakKey: keyA,
        _eprPostPeakLow: 8e-9, _eprPostPeakLowAt: T0, _eprRowSeq: 9,
        _eprCumBuy: 0.5, _eprCumSell: 0.25,
        _eprRelDeque: [{ ts: T0, price: 1e-8, seq: 7, cumBuyBefore: 0.1, cumSellBefore: 0.05, key: keyA }],
        _eprUpLegNetBnb: -0,
        _eprPendingWallet: new Map([['t|a|1', 3], ['b|1|1', 4]]),
        _eprPendingCount: 2,
        _eprWalletNet: new Map([['0xabc', 12.5], ['0xdef', -3]]),
        _eprWalletFirstBuyKey: new Map([['0xabc', keyB]]),
        _eprWaveMembers: new Set(['0xabc', '0xdef']),
        _eprWaveBuyerCount: 2, _eprWaveStillLongCount: 1,
        _eprPendingHeap: [
            { w: '0xabc', key: { bn: 11, li: 1, ts: T0, seq: 2 } },
            { w: '0xdef', key: { bn: 9, li: 0, ts: T0, seq: 0 } },
        ],
        _clsTicks: [
            { ts: T0, isBuy: true, bnbAmount: 0.05, priceBnb: 1e-8, priceUsd: 7.45e-6, blockNumber: 5, priceReliable: true },
            { ts: T0 + 1000, isBuy: false, bnbAmount: 0.01, priceBnb: 0, priceUsd: null, blockNumber: null, priceReliable: false },
        ],
        _relHighestPriceUsd: 7.45e-6,
        _afterFirst9sPeakPriceBnb: 2e-8, _runningMinAfterFirst9sBnb: 1e-8, _beforeFirst9sPeakMinBnb: 5e-9,
        _afterFirst9sReliableCount: 4,
        _lastBigTickAt: T0 + 1500.5,
        _relPriceBnb: 1e-8,
    };
    patch(ops, '0xenc', patched);
    state(ops, '0xenc', T4G_EXTRA_STATE_FIELDS, 'encPatched');
    build(ops, '0xenc', T0 + 5000, 'encBuild');
    state(ops, '0xenc', T4G_EXTRA_STATE_FIELDS, 'encAfterBuild');

    // 真实 JS 稀疏 _secVol：t0 sec0 与 t+3s sec3 写入 → 洞→null 且长度保真
    reg(ops, '0xencvol', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xencvol', { wallet: '0xa', ts: T0, price: 1e-8, bnb: 0.1, tok: 10, blk: 100, type: 'sell', ...P });
    pt(ops, '0xencvol', { wallet: '0xa', ts: T0 + 3000, price: 1e-8, bnb: 0.2, tok: 10, blk: 101, ...P });
    state(ops, '0xencvol', ['_secVol'], 'encVolSparse');
    build(ops, '0xencvol', T0 + 3000, 'encVolBuild');

    return mkDef('fa-t4g-state-encode-001', {
        scope: 'independent',
        requires: ['T4a'],
        config: cfg({}, { maintainClassifierTracks: true }),
        description: 'state 白名单 42 字段：初值（Infinity/$jsMap/$jsSet/空数组）；patch 42 字段往返（Map/Set 保序、heap 物理序、-0 经 $jsNumber、fractional 时间、null 字段）；build 读点（upLegNetBnb=-0 / 峰后/EPR/dip/shakeout）；真实 JS 稀疏 _secVol 洞→null 且长度保真',
        ops,
        eventsExpectCount: 0,
        notes: '禁止 patch 结构相同 firstBuyKey/heap key（jsOnly）；_secVol 洞统一 JSON roundtrip→null（不新增 $jsSparseArray）。',
    });
}

function checkStateEncode001(fx) {
    const init = dec(fx, 'encInitial');
    assertEq(init._secVol.length, 0, 'encInitial secVol');
    assertEq(init._eprHasPeak, false, 'encInitial hasPeak');
    assertEq(init._eprPeakSeq, -1, 'encInitial peakSeq');
    assertEq(init._eprWaveMembers instanceof Set, true, 'encInitial waveMembers Set');
    assertEq(init._eprWaveMembers.size, 0, 'encInitial waveMembers empty');
    assertEq(init._runningMinAfterFirst9sBnb, Infinity, 'encInitial runningMin');
    assertEq(init._beforeFirst9sPeakMinBnb, Infinity, 'encInitial beforeMin');
    const pat = dec(fx, 'encPatched');
    assertEq(pat._secVol.length, 5, 'encPatched secVol len5');
    assertEq(pat._secVol[1], null, 'encPatched secVol hole null');
    assertClose(pat._secVol[3], 2.5, 'encPatched secVol[3]', 1e-12);
    assertEq(Object.is(pat._eprUpLegNetBnb, -0), true, 'encPatched -0');
    assertEq(pat._eprPendingWallet instanceof Map, true, 'encPatched map');
    assertEq([...pat._eprPendingWallet.keys()].join(','), 't|a|1,b|1|1', 'encPatched pending order');
    assertEq([...pat._eprWalletNet.keys()].join(','), '0xabc,0xdef', 'encPatched walletNet order');
    assertEq([...pat._eprWaveMembers].join(','), '0xabc,0xdef', 'encPatched waveMembers order');
    assertEq(pat._eprPendingHeap.length, 2, 'encPatched heap len2');
    assertEq(pat._eprPendingHeap[0].w, '0xabc', 'encPatched heap physical order0');
    assertEq(pat._eprPendingHeap[1].w, '0xdef', 'encPatched heap physical order1');
    assertEq(pat._eprPeakAt, T0 + 123.5, 'encPatched fractional peakAt');
    assertEq(pat._lastBigTickAt, T0 + 1500.5, 'encPatched fractional lastBigTickAt');
    assertEq(pat._clsTicks.length, 2, 'encPatched clsTicks');
    assertEq(pat._clsTicks[1].priceUsd, null, 'encPatched cls null usd');
    assertEq(pat._clsTicks[1].blockNumber, null, 'encPatched cls null block');
    const b = dec(fx, 'encBuild');
    assertHasAllT4g(b, 'encBuild');
    assertEq(Object.is(b.upLegNetBnb, -0), true, 'encBuild upLegNetBnb -0');
    assertClose(b.postPeakBuyBnb, 0.1234, 'encBuild postPeakBuyBnb', 1e-9);
    assertEq(b.postPeakLiqPct, 50, 'encBuild liqPct 50');
    assertClose(b.maxDrawdownFromPeakPct, 20, 'encBuild mdd', 1e-9);
    assertClose(b.reboundFromPostPeakLowPct, 25, 'encBuild rebound', 1e-9);
    assertClose(b.postPeakLowAgeSec, 5, 'encBuild age', 1e-9);
    assertEq(b.waveBuyerStillLongPct, null, 'encBuild pending>0 wave null');
    assertEq(b.dipActive, 1, 'encBuild dipActive');
    assertEq(b.shakeoutReclaim, 1, 'encBuild reclaim');
    assertEq(b.mmShapeBrokenSec, 5, 'encBuild mmShape 5 (future lastEval early return)');
    const ab = dec(fx, 'encAfterBuild');
    assertEq(Object.is(ab._eprUpLegNetBnb, -0), true, 'encAfterBuild -0 preserved');
    assertEq(ab._eprPendingHeap[0].w, '0xabc', 'encAfterBuild heap order preserved');
    const sv = dec(fx, 'encVolSparse');
    assertEq(sv._secVol.length, 4, 'encVolSparse len4');
    assertEq(sv._secVol[0], 0.1, 'encVolSparse [0]');
    assertEq(sv._secVol[1], null, 'encVolSparse hole1 null');
    assertEq(sv._secVol[2], null, 'encVolSparse hole2 null');
    assertEq(sv._secVol[3], 0.2, 'encVolSparse [3]');
    assertEq(dec(fx, 'encVolBuild').postPeakLiqPct, null, 'encVolBuild liq null (peak last no after)');
}

// ───────────────────────── 15. fa-t4g-defer-order-001 ─────────────────────────

function deferArmTicks(token, prefix) {
    const P = { platform: 'flap' };
    return [
        tickOf(token, { wallet: '0xa', tx: `${prefix}1`, li: 0, ts: T0 + 1000, type: 'buy', price: 1e-8, bnb: 0.1, tok: 100, blk: 100, ...P }),
        tickOf(token, { wallet: '0xb', tx: `${prefix}2`, li: 0, ts: T0 + 2000, type: 'buy', price: 1e-8, bnb: 0.1, tok: 100, blk: 110, ...P }),
        tickOf(token, { wallet: '0xc', tx: `${prefix}3`, li: 0, ts: T0 + 3000, type: 'buy', price: 1e-8, bnb: 0.1, tok: 100, blk: 120, ...P }),
        tickOf(token, { wallet: '0xc', tx: `${prefix}4`, li: 0, ts: T0 + 3500, type: 'buy', price: 0.9e-8, bnb: 0.05, tok: 50, blk: 115, ...P }),
        tickOf(token, { wallet: '0xd', tx: `${prefix}5`, li: 0, ts: T0 + 4000, type: 'buy', price: 1e-8, bnb: 0.1, tok: 100, blk: 130, ...P }),
        tickOf(token, { wallet: '0xa', tx: `${prefix}6`, li: 0, ts: T0 + 5000, type: 'sell', price: 0.5e-8, bnb: 0.05, tok: 50, blk: 140, ...P }),
        tickOf(token, { wallet: '0xe', tx: `${prefix}7`, li: 0, ts: T0 + 6000, type: 'buy', price: 1.5e-8, bnb: 0.2, tok: 200, blk: 200, ...P }),
        tickOf(token, { wallet: '0xf', tx: `${prefix}8`, li: 0, ts: T0 + 7000, type: 'buy', price: 0.8e-8, bnb: 0.1, tok: 100, blk: 210, ...P }),
    ];
}

function buildDeferOrder001() {
    const ops = [];
    const P = { platform: 'flap' };
    for (const [tok, mode, pref] of [['0xdefD', 'direct', 'd'], ['0xdefF', 'deferF', 'f'], ['0xdefR', 'deferR', 'r']]) {
        reg(ops, tok, { createdAtMs: T0 - 60000, totalSupply: 1e9, platform: 'flap' });
        const ticks = deferArmTicks(tok, pref);
        if (mode === 'direct') {
            for (const t of ticks) ptTick(ops, t, {});
        } else {
            for (const t of ticks) ptTick(ops, t, { deferWallet: true });
            const order = mode === 'deferF' ? ticks : ticks.slice().reverse();
            for (const t of order) awtTick(ops, t, {});
        }
        build(ops, tok, T0 + 8000, `doArm_${mode}`);
        state(ops, tok, [...new Set([...DIP_STATE_FIELDS, ...EPR_STATE_FIELDS, ...MM_STATE_FIELDS, ...ORGANIC_STATE_FIELDS, '_clsTicks', ...POSTPEAK_STATE_FIELDS])], `doArmState_${mode}`);
    }

    // market defer + memo quirk（events +2 → 总 42）
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, 'z', { createdAtMs: T0 - 11 * MIN, totalSupply: 1e9, platform: 'flap' });
    {
        const t = tickOf('z', { wallet: '0xwallet', ts: T0 + 1000, price: 1e-8, bnb: 0.3, tok: 30, blk: 300, tx: '0xdz1', li: 1, ...P });
        ptTick(ops, t, { deferWallet: true });
        awtTick(ops, t, {});
    }
    build(ops, 'z', T0 + 2000, 'doMarketSameMin');
    build(ops, 'z', T0 + 40001, 'doMarketNextMin');
    state(ops, 'z', ['_secVol'], 'doMarketState');

    return mkDef('fa-t4g-defer-order-001', {
        scope: 'integration',
        requires: ['T4b', 'T4c', 'T4e', 'T4i'],
        description: '直接 / defer 正序 / defer 逆序三臂各自录制（含 events 逐条）：dip/EPR 价格侧/postPeak 可断言组跨臂一致，mmShape/organic/market 钱包三键路径相关不做跨臂等价断言；EPR pending 乱序/heap 晋升；market defer+memo 冻结 quirk',
        ops,
        eventsExpectCount: 42,
        pathDependent: true,
        notes: 'B7：三臂独立期望，禁止被禁的终态等价断言；events 42 = 8 + 16 + 16 + 2。',
    });
}

function checkDeferOrder001(fx) {
    const f = {};
    for (const mode of ['direct', 'deferF', 'deferR']) {
        f[mode] = dec(fx, `doArm_${mode}`);
        assertHasAllT4g(f[mode], `doArm_${mode}`);
    }
    // 可断言集合：dip 5 键、_secVol/postPeakLiqPct、postPeakBuy3、EPR 价格侧 4、wave(全 apply pending=0)
    const assertKeys = [
        'dipActive', 'dipPreHighMcap', 'dipReboundPct', 'dipTriggerDropPct', 'shakeoutReclaim',
        'postPeakLiqPct', 'postPeakBuyBnb', 'postPeakSmallBuyShareBnbPct', 'postPeakSmallBuyShareCntPct',
        'postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct', 'upLegNetBnb',
        'waveBuyerStillLongPct',
    ];
    for (const k of assertKeys) {
        assertEq(f.direct[k], f.deferF[k], `deferOrder direct vs deferF ${k}`);
        assertEq(f.direct[k], f.deferR[k], `deferOrder direct vs deferR ${k}`);
    }
    const dSt = dec(fx, 'doArmState_direct');
    const fSt = dec(fx, 'doArmState_deferF');
    const rSt = dec(fx, 'doArmState_deferR');
    assertEq(fSt._eprPendingCount === 0, true, 'deferF pending 0');
    assertEq(rSt._eprPendingCount === 0, true, 'deferR pending 0');
    assertEq(fSt._eprWaveBuyerCount, dSt._eprWaveBuyerCount, 'wave buyers converge');
    assertEq(fSt._eprWaveStillLongCount, dSt._eprWaveStillLongCount, 'wave stillLong converge');
    // dip trigger observed
    assertEq(f.direct.dipActive, 1, 'deferOrder dip active');
    // market memo
    const ms = dec(fx, 'doMarketSameMin');
    assertEq(ms.marketActiveWallets10m, 0, 'doMarketSameMin wallets frozen 0');
    assertEq(ms.marketBuyBnb10m, 0.3, 'doMarketSameMin buy0.3');
    const mn = dec(fx, 'doMarketNextMin');
    assertEq(mn.marketActiveWallets10m, 1, 'doMarketNextMin wallets1');
    // events
    assertEq(fx.events.length, 42, 'events 42');
}

// ───────────────────────── 16. fa-t4g-prune-001 ─────────────────────────

function buildPrune001() {
    const ops = [];
    const P = { platform: 'flap' };
    // 独立段：feed off，prune 删 state 后复流各项 T4g 状态从空态起
    reg(ops, '0xprune', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xprune', { wallet: '0xa', ts: T0, price: 1e-8, bnb: 0.1, tok: 100, blk: 100, li: 1, ...P });
    pt(ops, '0xprune', { wallet: '0xa', ts: T0 + 600, price: 0.8e-8, bnb: 0.2, tok: 100, blk: 101, li: 1, ...P }); // dip trigger
    pt(ops, '0xprune', { wallet: '0xa', ts: T0 + 1200, price: 1.5e-8, bnb: 0.3, tok: 100, blk: 102, li: 1, ...P }); // EPR new peak
    patch(ops, '0xprune', { _organicShapeLastMs: T0, _mmShapeBrokenSinceMs: T0 });
    build(ops, '0xprune', T0 + 2000, 'pruneBefore');
    state(ops, '0xprune', [...new Set([...DIP_STATE_FIELDS, ...EPR_STATE_FIELDS, ...POSTPEAK_STATE_FIELDS, ...MM_STATE_FIELDS, ...ORGANIC_STATE_FIELDS, '_clsTicks'])], 'pruneBeforeState');
    call(ops, 'pruneStaleTokens', { maxAgeMs: 1000, heldTokens: [], nowMs: T0 + 100000 }, 'pruneCall');
    call(ops, 'getTokenState', { token: '0xprune', fields: ['firstTickAt'] }, 'pruneGone');
    pt(ops, '0xprune', { wallet: '0xb', ts: T0 + 200000, price: 0.9e-8, bnb: 0.0005, tok: 5, blk: 110, li: 1, ...P });
    build(ops, '0xprune', T0 + 200000, 'pruneAfter');
    state(ops, '0xprune', [...new Set([...DIP_STATE_FIELDS, ...EPR_STATE_FIELDS, ...POSTPEAK_STATE_FIELDS, ...MM_STATE_FIELDS, ...ORGANIC_STATE_FIELDS, '_clsTicks'])], 'pruneAfterState');

    // 集成段：feed on，prune 复活不重计 + FIFO 老票裁剪
    call(ops, 'setMarketFeedEnabled', { on: true });
    reg(ops, '0xprev', { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    pt(ops, '0xprev', { wallet: '0xa', ts: T0 + 1000, price: 1e-8, bnb: 0.1, tok: 10, blk: 200, ...P });
    call(ops, 'getMarketRegistrySize', {}, 'pruneReg1');
    call(ops, 'pruneStaleTokens', { maxAgeMs: 1000, heldTokens: [], nowMs: T0 + 100000 }, 'pruneRegCall');
    call(ops, 'getTokenState', { token: '0xprev', fields: ['firstTickAt'] }, 'pruneRegGone');
    pt(ops, '0xprev', { wallet: '0xa', ts: T0 + 2000, price: 1e-8, bnb: 0.1, tok: 10, blk: 201, ...P });
    call(ops, 'getMarketRegistrySize', {}, 'pruneRegAfterRevive');
    build(ops, '0xprev', T0 + 2000, 'pruneRegBuild');
    // FIFO 老票：65m 后写时裁剪
    pt(ops, '0xprev', { wallet: '0xa', ts: T0 + 65 * MIN, price: 1e-8, bnb: 0.1, tok: 10, blk: 300, ...P });
    call(ops, 'getMarketRegistrySize', {}, 'pruneTtlExact');
    pt(ops, '0xprev', { wallet: '0xa', ts: T0 + 65 * MIN + 1, price: 1e-8, bnb: 0.1, tok: 10, blk: 301, ...P });
    call(ops, 'getMarketRegistrySize', {}, 'pruneTtlPlus1');

    return mkDef('fa-t4g-prune-001', {
        scope: 'both',
        requires: ['T4b', 'T4c', 'T4e', 'T4i'],
        description: 'prune 删 state 后复流：_secVol/EPR/dip/mmShape/organic/cls 从空态起无残留；market registry 复活不重计（write-once）+ FIFO 65m 写时裁剪',
        ops,
        eventsExpectCount: 0,
        notes: 'scope both：independent 段验证 T4g 状态无跨 prune 残留；integration 段验证 market 单例 write-once/TTL。',
    });
}

function checkPrune001(fx) {
    const before = dec(fx, 'pruneBefore');
    assertHasAllT4g(before, 'pruneBefore');
    assertEq(before.dipActive, 1, 'pruneBefore dip');
    const bs = dec(fx, 'pruneBeforeState');
    assertEq(bs._secVol.length > 0, true, 'pruneBefore secVol nonempty');
    assertEq(bs._eprHasPeak, true, 'pruneBefore hasPeak');
    assertEq(bs._clsTicks.length, 3, 'pruneBefore clsTicks3');
    assertEq(dec(fx, 'pruneGone'), null, 'pruneGone');
    const after = dec(fx, 'pruneAfter');
    assertHasAllT4g(after, 'pruneAfter');
    assertEq(after.dipActive, 0, 'pruneAfter dip reset');
    assertEq(after.postPeakLowAgeSec, null, 'pruneAfter epr null');
    assertEq(after.upLegNetBnb, null, 'pruneAfter upLeg null');
    assertEq(after.secSinceOrganicShape, null, 'pruneAfter organic null');
    assertEq(after.mmShapeBrokenSec, 0, 'pruneAfter mmShape 0');
    const as = dec(fx, 'pruneAfterState');
    assertEq(as._secVol.length, 1, 'pruneAfter secVol new only');
    assertEq(as._eprHasPeak, false, 'pruneAfter dust non-reliable no peak');
    assertEq(as._clsTicks.length, 1, 'pruneAfter clsTicks new only');
    assertEq(as._organicShapeLastMs, null, 'pruneAfter organic lastMs cleared');
    assertEq(dec(fx, 'pruneReg1'), 1, 'pruneReg1');
    assertEq(dec(fx, 'pruneRegGone'), null, 'pruneRegGone');
    assertEq(dec(fx, 'pruneRegAfterRevive'), 1, 'pruneRegAfterRevive write-once');
    assertEq(dec(fx, 'pruneTtlExact'), 1, 'pruneTtlExact');
    assertEq(dec(fx, 'pruneTtlPlus1'), 0, 'pruneTtlPlus1');
}

// ───────────────────────── 17. fa-t4g-random-001..003 ─────────────────────────

const RANDOM_STATE_FIELDS = Object.freeze([...new Set([
    ...DIP_STATE_FIELDS, ...EPR_STATE_FIELDS, ...POSTPEAK_STATE_FIELDS,
    ...CLS_STATE_FIELDS, ...MM_STATE_FIELDS, ...ORGANIC_STATE_FIELDS,
])]);

function buildRandomT4g(id, seed, stepsDirect, stepsDefer, factorParams, feedOn) {
    const ops = [];
    const rnd = mulberry32(seed);
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    let ts = T0;
    let blk = 100;
    let price = 4e-9;
    let seq = 0;
    const genTick = (token) => {
        seq++;
        const roll = rnd();
        let dt = 200 + Math.floor(rnd() * 1300);
        if (roll < 0.03) dt = 16001 + Math.floor(rnd() * 500);
        else if (roll < 0.05) dt = 60001 + Math.floor(rnd() * 1000);
        else if (roll < 0.065) dt = 181000 + Math.floor(rnd() * 2000);
        else if (roll < 0.075) dt = 540000 + Math.floor(rnd() * 5000);
        ts += dt;
        const br = rnd();
        if (br < 0.05) { /* same block */ }
        else if (br < 0.10) blk += 1 + Math.floor(rnd() * 3);
        else blk += 1;
        let blkUse = blk;
        if (rnd() < 0.05 && blk > 5) blkUse = blk - 5;
        let mult = 0.6 + rnd() * 0.8;
        price *= mult;
        if (price < 1e-11) price = 1e-11;
        if (price > 1e-4) price = 1e-4;
        let pUse = price;
        const pr = rnd();
        if (pr < 0.02) pUse = 0;
        else if (pr < 0.06) pUse = price * 1e5;
        const bnb = pick([0, 0.0005, 0.001, 0.0015, 0.005, 0.01, 0.0499, 0.05, 0.079, 0.08, 0.1, 0.29, 0.5, 1.0]);
        const type = rnd() < 0.58 ? 'buy' : 'sell';
        const wallets = ['0xw1', '0xw2', '0xw3', '0xw4', '0xW5'];
        const wallet = pick(wallets);
        let sender = wallet;
        let trader = wallet;
        const wr = rnd();
        if (wr < 0.03) { sender = null; trader = null; }
        else if (wr < 0.06) { sender = null; }
        const t = tickOf(token, {
            type, trader_address: trader, sender_address: sender,
            price: pUse, priceUsd: pUse * 745, bnb, tok: 100 + Math.floor(rnd() * 1000),
            blk: rnd() < 0.03 ? null : blkUse,
            ts,
            tx: `0x${id.replace(/[^a-z0-9]/g, '')}${seq.toString(16)}`,
            li: rnd() < 0.03 ? null : seq,
            platform: 'flap',
        });
        const or = rnd();
        if (or < 0.03) t.price_outlier = true;
        else if (or < 0.05) t.price_outlier = false;
        return t;
    };

    const toggleFeed = (i) => {
        if (i > 0 && i % 45 === 0) call(ops, 'setMarketFeedEnabled', { on: false });
        if (i > 0 && i % 45 === 1) call(ops, 'setMarketFeedEnabled', { on: true });
    };

    const tokD = `0x${id.replace(/[^a-z0-9]/g, '')}A`;
    reg(ops, tokD, { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    for (let i = 0; i < stepsDirect; i++) {
        toggleFeed(i);
        const t = genTick(tokD);
        ptTick(ops, t, { emitFactors: false });
        if (i % 25 === 24 || i === stepsDirect - 1) {
            build(ops, tokD, t.timestamp, `rndD_${i}`);
            state(ops, tokD, RANDOM_STATE_FIELDS, `rndDs_${i}`);
            if (i % 50 === 49) {
                call(ops, 'computeMarketSnapshot', { now: t.timestamp + 500 }, `rndSnap_${i}`);
            }
        }
    }

    const tokF = `0x${id.replace(/[^a-z0-9]/g, '')}F`;
    reg(ops, tokF, { createdAtMs: T0, totalSupply: 1e9, platform: 'flap' });
    let done = 0;
    let batch = 0;
    while (done < stepsDefer) {
        toggleFeed(done);
        const n = Math.min(10, stepsDefer - done);
        const ticks = [];
        for (let j = 0; j < n; j++) {
            const t = genTick(tokF);
            ptTick(ops, t, { emitFactors: false, deferWallet: true });
            ticks.push(t);
        }
        // 确定性乱序 apply（Fisher-Yates）
        const order = ticks.slice();
        for (let k = order.length - 1; k > 0; k--) {
            const j = Math.floor(rnd() * (k + 1));
            const tmp = order[k]; order[k] = order[j]; order[j] = tmp;
        }
        for (const t of order) awtTick(ops, t, { emitFactors: false });
        done += n;
        batch++;
        const lastTs = ticks[ticks.length - 1].timestamp;
        build(ops, tokF, lastTs, `rndF_${batch}`);
        state(ops, tokF, RANDOM_STATE_FIELDS, `rndFs_${batch}`);
        if (batch % 4 === 0) call(ops, 'computeMarketSnapshot', { now: lastTs + 500 }, `rndFsnap_${batch}`);
    }

    return mkDef(id, {
        scope: 'integration',
        requires: ['T4b', 'T4c', 'T4e', 'T4i'],
        seed,
        shared: sharedInit(feedOn),
        config: cfg(factorParams),
        description: `确定性 PRNG（seed=${seed}）${stepsDirect} direct + ${stepsDefer} defer 乱序 apply：随机 ts 跳跃（16s/60s/181s/540s）、块号/缺 block/li、chainLate、dust/零/小额、price 0/离群、随机 feed 开关、cls 裁剪；每检查点 31 键投影 + 非因子状态快照`,
        ops,
        eventsExpectCount: 0,
        pathDependent: true,
        notes: '随机流；B7 不可断言组不做跨臂终态相等；避免浮点十进制 tie。',
    });
}

function buildRandom001() {
    return buildRandomT4g('fa-t4g-random-001', 20261224, 120, 120, {
        marketMinCohort: 1, marketMatureMs: 10000, marketCohortWinMs: 30000,
        clsFirstWindowMs: 2000, clsBigTickBnb: 0.03, clsTicksWindowMs: 5000,
        clsTicksMaxPerToken: 30, minPriceUpdateBnb: 0.002, substantialTickBnb: 0.01,
    }, true);
}
function buildRandom002() {
    return buildRandomT4g('fa-t4g-random-002', 987654321, 100, 100, {
        marketMinCohort: 2, marketMatureMs: 60000, marketCohortWinMs: 240000,
        clsFirstWindowMs: 9000, clsBigTickBnb: 0.05, clsTicksWindowMs: 60000,
        clsTicksMaxPerToken: 50, minPriceUpdateBnb: 0.002, substantialTickBnb: 0.01,
    }, false);
}
function buildRandom003() {
    return buildRandomT4g('fa-t4g-random-003', 314159265, 100, 100, {
        marketMinCohort: 3, marketMatureMs: 5000, marketCohortWinMs: 15000,
        clsFirstWindowMs: 0, clsBigTickBnb: 0.01, clsTicksWindowMs: 1000,
        clsTicksMaxPerToken: 30, minPriceUpdateBnb: 0.002, substantialTickBnb: 0.01,
    }, true);
}

function checkRandomT4g(fx) {
    // 所有 build 检查点 31 键全在场；state 字段齐全
    const buildIds = Object.keys(fx.expect).filter((id) => id.startsWith('rndD_') || id.startsWith('rndF_'));
    if (buildIds.length === 0) throw new Error(`${fx.fixtureId}: 无 build 检查点`);
    for (const id of buildIds) {
        const v = dec(fx, id);
        assertHasAllT4g(v, `${fx.fixtureId}.${id}`);
    }
    const stateIds = Object.keys(fx.expect).filter((id) => id.startsWith('rndDs_') || id.startsWith('rndFs_'));
    for (const id of stateIds) {
        const st = dec(fx, id);
        for (const f of RANDOM_STATE_FIELDS) {
            if (!Object.prototype.hasOwnProperty.call(st, f)) throw new Error(`${fx.fixtureId}.${id}: state 缺 ${f}`);
        }
    }
    if (stateIds.length < 5) throw new Error(`${fx.fixtureId}: state 检查点不足 ${stateIds.length}`);
}

// ───────────────────────── 执行/落盘/自检 ─────────────────────────


function segmentExpectIdsFor(def) {
    const ids = def.expectIds;
    let split;
    if (def.scope === 'independent') {
        split = { independent: ids.slice(), integration: [] };
    } else if (def.scope === 'integration') {
        split = { independent: [], integration: ids.slice() };
    } else if (def.id === 'fa-t4g-postpeak-001') {
        split = {
            independent: ids.filter((x) => !/^ppInt/.test(x)),
            integration: ids.filter((x) => /^ppInt/.test(x)),
        };
    } else if (def.id === 'fa-t4g-cls-001') {
        split = {
            independent: ids.filter((x) => !/^clsInt/.test(x)),
            integration: ids.filter((x) => /^clsInt/.test(x)),
        };
    } else if (def.id === 'fa-t4g-mmshape-001') {
        split = {
            independent: ids.filter((x) => !/^mm(E2|E3|E4|E5|E5State|Arm|ArmState_)/.test(x)),
            integration: ids.filter((x) => /^mm(E2|E3|E4|E5|E5State|Arm|ArmState_)/.test(x)),
        };
    } else if (def.id === 'fa-t4g-organic-001') {
        split = {
            independent: ids.filter((x) => !/^org(Arm|Live|Subset|Slow)/.test(x)),
            integration: ids.filter((x) => /^org(Arm|Live|Subset|Slow)/.test(x)),
        };
    } else if (def.id === 'fa-t4g-prune-001') {
        split = {
            independent: ids.filter((x) => !/^prune(Reg|Ttl)/.test(x)),
            integration: ids.filter((x) => /^prune(Reg|Ttl)/.test(x)),
        };
    } else {
        throw new Error(`both fixture 缺分段规则: ${def.id}`);
    }
    const all = [...split.independent, ...split.integration];
    if (all.length !== ids.length || new Set(all).size !== ids.length) {
        throw new Error(`${def.id}: segmentExpectIds 划分不完整`);
    }
    return split;
}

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
    const out = H.executeFixture(decodedDef, { slice: 'M1-T4g', expectIds: def.expectIds });
    const actualEvents = out.events.length;
    if (def.eventsExpectCount !== undefined && actualEvents !== def.eventsExpectCount) {
        throw new Error(`${id}: eventsExpectCount 预测 ${def.eventsExpectCount} 实际 ${actualEvents}`);
    }
    const projection = {
        slice: 'M1-T4g',
        mode: 'slice',
        sliceKeys: [...T4G_KEYS],
        sliceKeyCount: T4G_KEYS.length,
        sliceKeySha256: T4G_KEY_HASH,
        fullFactorsProjected: false,
        projectionKeys: [...T4G_KEYS],
        projectionKeyCount: T4G_KEYS.length,
        factorKeysProjection: 'T4g(31)',
        getFactorKeysMode: def.getFactorKeysMode || 'subset',
        expectIds: def.expectIds,
    };
    const segmentExpectIds = segmentExpectIdsFor(def);
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4g',
        scope: def.scope,
        requires: def.requires,
        segmentExpectIds,
        file: id + '.json',
        module: 'richer-fa::t4g',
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
    if (def.notes) fixture.notes = def.notes;
    if (def.pathDependent === true) fixture.pathDependent = true;
    fixture.jsOnlyExpectIds = def.jsOnlyExpectIds && def.jsOnlyExpectIds.length > 0 ? def.jsOnlyExpectIds.slice() : [];
    fixture.ops = encodedOps;
    fixture.expect = out.expect;
    fixture.events = roundtripJson(encode(out.events));
    if (out.jsOracle) fixture.jsOracle = roundtripJson(encode(out.jsOracle));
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
    if (text !== JSON.stringify(fixture, null, 2) + '\n') {
        throw new Error(`${fixture.fixtureId}: 落盘字节与规范序列化不一致（字节稳定性）`);
    }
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
    if (!Array.isArray(fixture.requires)) throw new Error(`${fixture.fixtureId}: requires 须数组`);
    if (!['independent', 'both', 'integration'].includes(fixture.scope)) {
        throw new Error(`${fixture.fixtureId}: scope 非法 ${fixture.scope}`);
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
    // spec §9.1 item 6：禁止 patchTokenState 同时种结构相同的 firstBuyKey 与 pendingHeap key
    for (const op of def.ops) {
        if (op.op !== 'patchTokenState' || !op.fields) continue;
        const fb = op.fields._eprWalletFirstBuyKey;
        const hp = op.fields._eprPendingHeap;
        if (!fb || !hp) continue;
        const mapKeys = fb instanceof Map ? [...fb.values()] : [];
        const heapKeys = hp.map((e) => e && e.key ? e.key : null);
        const sameKey = (a, b) => a && b && ['bn', 'li', 'ts', 'seq'].every((k) => {
            const av = a[k] === undefined ? null : a[k];
            const bv = b[k] === undefined ? null : b[k];
            return Object.is(av, bv);
        });
        for (const mk of mapKeys) {
            for (const hk of heapKeys) {
                if (sameKey(mk, hk)) throw new Error(`${fixture.fixtureId}: 违反禁用 patch 组合（firstBuyKey 与 pendingHeap 结构相同 key）`);
            }
        }
    }
    const out = H.executeFixture(def, { slice: 'M1-T4g', expectIds: fixture.expectIds });
    if (JSON.stringify(out.expect) !== JSON.stringify(fixture.expect)) throw new Error(`${fixture.fixtureId}: 重放 expect 不确定`);
    const evEnc = JSON.stringify(roundtripJson(encode(out.events)));
    if (evEnc !== JSON.stringify(fixture.events)) throw new Error(`${fixture.fixtureId}: 重放 events 不确定`);
    if (out.jsOracle && JSON.stringify(encode(out.jsOracle)) !== JSON.stringify(fixture.jsOracle)) {
        throw new Error(`${fixture.fixtureId}: 重放 jsOracle 不确定`);
    }
    // 确定性二次重放（从编码态重新解码，独立临时目录）
    const def2 = {
        ...fixture,
        ops: decode(fixture.ops),
        config: decode(fixture.config),
        clock: decode(fixture.clock),
        shared: decode(fixture.shared),
    };
    const out2 = H.executeFixture(def2, { slice: 'M1-T4g', expectIds: fixture.expectIds });
    if (JSON.stringify(out2.expect) !== JSON.stringify(fixture.expect)) throw new Error(`${fixture.fixtureId}: 二次重放 expect 不确定`);
    if (JSON.stringify(roundtripJson(encode(out2.events))) !== JSON.stringify(fixture.events)) {
        throw new Error(`${fixture.fixtureId}: 二次重放 events 不确定`);
    }
    if ((out2.jsOracle ? JSON.stringify(encode(out2.jsOracle)) : undefined) !== (fixture.jsOracle ? JSON.stringify(fixture.jsOracle) : undefined)) {
        throw new Error(`${fixture.fixtureId}: 二次重放 jsOracle 不确定`);
    }
    return { id: fixture.fixtureId, scope: fixture.scope, requires: fixture.requires, ops: fixture.ops.length, expectIds: actual.size, events: fixture.events.length };
}

// 自检辅助
function dec(fx, id) {
    if (!Object.prototype.hasOwnProperty.call(fx.expect, id)) throw new Error(`${fx.fixtureId}: 无 expect ${id}`);
    return decode(fx.expect[id]);
}
function assertEq(a, b, label) {
    if (!Object.is(a, b)) throw new Error(`${label}: 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
}
function assertClose(a, b, label, tol = 1e-9) {
    if (typeof a !== 'number' || typeof b !== 'number' || Math.abs(a - b) > tol) {
        throw new Error(`${label}: 期望≈${b}(±${tol}) 实际 ${a}`);
    }
}
function assertHasAllT4g(v, label) {
    for (const k of T4G_KEYS) if (!Object.prototype.hasOwnProperty.call(v, k)) throw new Error(`${label}: 缺 T4g 键 ${k}`);
}
function checkOracle490(fx, expectedCalls) {
    const oracle = decode(fx.jsOracle);
    if (!oracle || !Array.isArray(oracle.getFactorKeys)) throw new Error(`${fx.fixtureId}: 缺 jsOracle.getFactorKeys`);
    if (expectedCalls !== undefined && oracle.getFactorKeys.length !== expectedCalls) {
        throw new Error(`${fx.fixtureId}: oracle 调用数 ${oracle.getFactorKeys.length} != ${expectedCalls}`);
    }
    const first = oracle.getFactorKeys[0];
    if (first.fullKeyCount !== 490) throw new Error(`${fx.fixtureId}: oracle fullKeyCount=${first.fullKeyCount}`);
    if (first.fullKeysSha256 !== FULL_KEYS_SHA256) throw new Error(`${fx.fixtureId}: oracle sha 异常`);
}

function checkProjections(fx) {
    const opById = new Map();
    for (const op of fx.ops) if (op.expectId !== undefined) opById.set(op.expectId, op);
    for (const [id, encoded] of Object.entries(fx.expect)) {
        if (fx.jsOnlyExpectIds && fx.jsOnlyExpectIds.includes(id)) continue;
        const op = opById.get(id);
        if (!op) throw new Error(`${fx.fixtureId}: expectId ${id} 无对应 op`);
        const isFull = op.op === 'buildFactorMap' || op.op === 'processTick' || op.op === 'applyWalletTick'
            || (op.op === 'buildTriggerFactorMap' && (op.neededKeys === undefined || op.neededKeys === null));
        const v = decode(encoded);
        if (isFull && looksLikeFactors(v)) assertHasAllT4g(v, `${fx.fixtureId}.${id}`);
        if (isFull && v && typeof v === 'object' && v.factors && looksLikeFactors(v.factors)) {
            assertHasAllT4g(v.factors, `${fx.fixtureId}.${id}.factors`);
        }
    }
    for (const e of fx.events) {
        const ev = decode(e);
        assertHasAllT4g(ev.factors, `${fx.fixtureId}.event`);
    }
}
function looksLikeFactors(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    return Object.prototype.hasOwnProperty.call(v, 'dipActive')
        && Object.prototype.hasOwnProperty.call(v, 'mmShapeBrokenSec')
        && Object.prototype.hasOwnProperty.call(v, 'postPeakBuyBnb')
        && Object.prototype.hasOwnProperty.call(v, 'marketNewbornCount1h');
}

// ───────────────────────── main ─────────────────────────

function main() {
    if (T4G_KEY_HASH !== EXPECTED_T4G_KEY_HASH) throw new Error(`31 键 sha256 不符: ${T4G_KEY_HASH}`);
    if (T4G_EMPTY_ZERO_KEYS.length !== 7 || T4G_EMPTY_NULL_KEYS.length !== 24) throw new Error('空态 7/24 分组长度异常');
    {
        const zs = new Set(T4G_EMPTY_ZERO_KEYS), ns = new Set(T4G_EMPTY_NULL_KEYS);
        if (zs.size !== 7 || ns.size !== 24) throw new Error('空态分组有重复键');
        for (const k of zs) if (ns.has(k)) throw new Error(`空态键同时出现 0 与 null 组: ${k}`);
        const us = new Set([...zs, ...ns]);
        if (us.size !== 31 || T4G_KEYS.some((k) => !us.has(k))) throw new Error('空态 7+24 != 31 键全集');
    }
    if (T4G_FACTOR_KEYS_UNION.length !== 231) throw new Error(`T4g 集成并集应 231 键，得 ${T4G_FACTOR_KEYS_UNION.length}`);
    if (T4G_SUBSET_FAST_KEYS.length !== 25) throw new Error(`T4g fast 键应 25，得 ${T4G_SUBSET_FAST_KEYS.length}`);
    if (T4G_NON_FAST_KEYS.length !== 6) throw new Error(`T4g 非 fast 键应 6，得 ${T4G_NON_FAST_KEYS.length}`);

    const args = process.argv.slice(2);
    let outDir = OUT_DIR;
    let only = null;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
        else if (args[i] === '--only' && args[i + 1]) only = new Set(args[++i].split(',').map((s) => s.trim()).filter(Boolean));
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('用法: node scripts/rust-parity/record-fa-t4g-fixtures.cjs [--out <dir>] [--only <id,...>]');
            process.exit(0);
        }
    }
    fs.mkdirSync(outDir, { recursive: true });
    if (only === null) for (const f of fs.readdirSync(outDir)) if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f));

    const builders = [
        buildDefault001, buildDip001, buildEpr001, buildPostpeak001, buildMarket001,
        buildCls001, buildMmShape001, buildOrganic001, buildSlowGroups001, buildNeededKeys001,
        buildKeysIndependent001, buildKeysFeedon001, buildKeysIntegration001, buildStateEncode001,
        buildDeferOrder001, buildPrune001, buildRandom001, buildRandom002, buildRandom003,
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

    for (const fx of fixtures) checkProjections(fx);
    if (ids.has('fa-t4g-default-001')) checkDefault001(byId('fa-t4g-default-001'));
    if (ids.has('fa-t4g-dip-001')) checkDip001(byId('fa-t4g-dip-001'));
    if (ids.has('fa-t4g-epr-001')) checkEpr001(byId('fa-t4g-epr-001'));
    if (ids.has('fa-t4g-postpeak-001')) checkPostpeak001(byId('fa-t4g-postpeak-001'));
    if (ids.has('fa-t4g-market-001')) checkMarket001(byId('fa-t4g-market-001'));
    if (ids.has('fa-t4g-cls-001')) checkCls001(byId('fa-t4g-cls-001'));
    if (ids.has('fa-t4g-mmshape-001')) checkMmShape001(byId('fa-t4g-mmshape-001'));
    if (ids.has('fa-t4g-organic-001')) checkOrganic001(byId('fa-t4g-organic-001'));
    if (ids.has('fa-t4g-slow-groups-001')) checkSlowGroups001(byId('fa-t4g-slow-groups-001'));
    if (ids.has('fa-t4g-neededkeys-001')) checkNeededKeys001(byId('fa-t4g-neededkeys-001'));
    if (ids.has('fa-t4g-keys-independent-001')) checkKeysIndependent001(byId('fa-t4g-keys-independent-001'));
    if (ids.has('fa-t4g-keys-feedon-001')) checkKeysFeedon001(byId('fa-t4g-keys-feedon-001'));
    if (ids.has('fa-t4g-keys-integration-001')) checkKeysIntegration001(byId('fa-t4g-keys-integration-001'));
    if (ids.has('fa-t4g-state-encode-001')) checkStateEncode001(byId('fa-t4g-state-encode-001'));
    if (ids.has('fa-t4g-defer-order-001')) checkDeferOrder001(byId('fa-t4g-defer-order-001'));
    if (ids.has('fa-t4g-prune-001')) checkPrune001(byId('fa-t4g-prune-001'));
    for (const rid of ['fa-t4g-random-001', 'fa-t4g-random-002', 'fa-t4g-random-003']) {
        if (ids.has(rid)) checkRandomT4g(byId(rid));
    }

    // 投影并集检查：独立/full 路径覆盖 T4G 31 键
    const union = new Set();
    for (const fx of fixtures) {
        for (const [id, enc] of Object.entries(fx.expect)) {
            const v = decode(enc);
            if (looksLikeFactors(v)) for (const k of T4G_KEYS) if (Object.prototype.hasOwnProperty.call(v, k)) union.add(k);
        }
        for (const e of fx.events) {
            const ev = decode(e);
            for (const k of T4G_KEYS) if (Object.prototype.hasOwnProperty.call(ev.factors, k)) union.add(k);
        }
    }
    if (only === null) {
        for (const k of T4G_KEYS) if (!union.has(k)) throw new Error(`T4g 投影并集缺 ${k}`);
    }

    console.log(`M1-T4g fixtures 录制完成：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`31 键 sha256 = ${T4G_KEY_HASH}（与 spec 一致）`);
    let totalOps = 0, totalExpect = 0, totalEvents = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events;
        console.log(`  ${s.id}: scope=${s.scope} requires=[${s.requires.join(',')}] ops=${s.ops} expectIds=${s.expectIds} events=${s.events}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events`);
}

if (require.main === module) main();

module.exports = {
    T0, TM, MIN, cfg, sharedInit, tickOf, mkDef,
};
