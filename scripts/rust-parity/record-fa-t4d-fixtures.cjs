#!/usr/bin/env node
'use strict';
/**
 * M1-T4d FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络，async）。
 *
 * 用法：node scripts/rust-parity/record-fa-t4d-fixtures.cjs [--out <dir>]
 * 输出：rust/fixtures/fa/t4d/<fixtureId>.json（spec M1-T4d §10；schema 沿用 T4a/T4b/T4c）
 *   - slice="M1-T4d"；75 键 sha 5d975f90…；投影 = T4A(strict)⊕T4B(strict)⊕T4C(条件)⊕T4D(strict)=275 键
 *   - getFactorKeys 空实例期望 275 键（T4A∪T4B∪T4C∪T4D∪GRADUAL；GRADUAL 23 已含于 T4C；
 *     JS oracle 记录 490 键/sha 07d95b24…）；spec 文中 298 为重复计入 GRADUAL，已在报告记录
 *   - 每 fixture 顶层 expectIds/eventsExpectCount/sourceSha256/rosterSha256/baselineCommit
 *
 * 跨切片隔离：
 *   - T4d 可依赖已落的 T4a/T4b/T4c 写点；`_walletEvents/_firstBigBuyer` 写点归 T4b；
 *     fixture 通过真实 tick 或 patchTokenState 产生/种子；不依赖 T4e/T4f/T4g/T4h/T4i 写点：
 *     每次 build 前用 patchTokenState 把 T4e 只读表（_maxBuyBlockWallets/_blockBuyWalletsAll/
 *     _blockBuyBnbAll/_blockBuyAgg）显式置空或种受控值，使 maxBlockBuyCircPct/maxBlockBuyWallets/
 *     postSweepMedBlockBuyBnb 与 T4e 写点解耦。
 *   - `_evenBuyBuckets` 写点归 T4d（真实 tick 验证）；`_buyBlockTrack` 钩子调用无 T4e 实现时不可观测。
 *   - T4f/T4g/T4h/T4i 键不进投影（T4A/T4B/T4C/T4D 共 275 键）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4d');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4d-fixtures.cjs';

const H = require('./fa-t4d-fixture-harness.cjs');
const {
    T4A_KEYS, T4B_KEYS, T4C_KEYS, T4D_KEYS, T4D_KEY_HASH, EXPECTED_T4D_KEY_HASH,
    T4D_PROJECTION_KEYS, T4D_FACTOR_KEYS_UNION, T4D_EXTRA_STATE_FIELDS,
    T4C_GRADUAL_KEYS, GRADUAL_KEYS, ALL_STATE_FIELDS, ROSTER_SETTERS_T4D,
    encode, decode, validateEncoded, sha256, executeFixtureAsync, loadFreshFA,
} = H;

const T0 = 1700000000000;
const FM = 4496173469e-18;
const ROUTER = '0x1de460f363af910f51726def188f9004276bf4bc';

const SOURCE_PATHS = [
    'src/services/FourMemeFactorAggregator.js',
    'src/market-analysis/launch-price.js',
    'src/trading-engine/pre-check/aggregator-routers.js',
];
const SOURCE_SHA256 = Object.fromEntries(SOURCE_PATHS.map((rel) => [
    rel,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'),
]));
const EXPECTED_SOURCE_SHA256 = {
    'src/services/FourMemeFactorAggregator.js': '46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f',
    'src/market-analysis/launch-price.js': 'c15c8272247b9db34743aac35e2cb6df119b63c2b5cd37d7c6542b7b7e264e5b',
    'src/trading-engine/pre-check/aggregator-routers.js': 'b062327742c84bf65e435240b7754eabbc5f0120e92380ff1856f29c25b4104f',
};

const ROSTER_PATHS = [
    'copy-wallet-roster.json', 'famous-copy-wallets.json', 'notorious-wallets.json',
    'smartmoney-accum.json', 'machine-wallets.json', 'gmgn-profiled-wallets.json',
    'sybil-clusters.json', 'sybil-clusters-manual.json', 'cheat-crew-wallets.json',
];
const ROSTER_SHA256 = Object.fromEntries(ROSTER_PATHS.map((f) => [
    `config/rosters/${f}`,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'config', 'rosters', f))).digest('hex'),
]));

// 23 fast subset 键（spec §5.5；buildTriggerFactorMap 快速路径 T4d∩_SUBSET_FAST_KEY_LIST）
const T4D_FAST23_KEYS = Object.freeze([
    'top1HolderSupplyPct', 'top2HolderCircPct', 'maxBlockBuyCircPct', 'maxBlockBuyWallets',
    'postSweepMedBlockBuyBnb', 'famousBuySharePct', 'famousCopyWalletCircPct',
    'famousEarlyBuySharePct', 'famousFollowSlotMaxWallets', 'famousHoldSharePct',
    'famousLifetimeBuyBnb', 'famousLifetimeBuyN', 'famousParticipantWallets',
    'sinceLastFamousBigBuySec', 'recentFamousSellBnb', 'smartLifetimeBuyN',
    'notoriousWalletCircPct', 'notoriousWalletSupplyPct', 'cheatCrewBuyBnb',
    'devHoldSupplyPct', 'devSelfBuySupplyPct', 'bigBuyersCount', 'bigBuyersHeldDust',
]);
const T4D_FAST23_SHA = sha256([...T4D_FAST23_KEYS].sort().join('\n'));

// 全量 T4D 状态字段快照列表（T4d 写点 + 读依赖原料）
const ST_T4D_FIELDS = [
    ...new Set([
        ...T4D_EXTRA_STATE_FIELDS,
        '_devSelfBuyTokens', '_walletNetTokens', '_circTokens', '_holderDustTokens',
        'totalBuyBnb', 'holderCount', 'creatorAddress', 'createTxHash', 'platform', 'quoteToken',
        'launchPriceBnb', 'totalSupply', 'createdAtMs', 'tokenAddress', '_relFirstPriceBnb',
        '_firstBuyPriceBnb', '_minRelPriceBnb',
    ]),
];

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
            notorious: null, smartMoney: null, famousBehavior: null, machine: null,
            cheatCrew: null, sybil: null,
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
    const block = o.block_number === undefined ? 100 : o.block_number;
    const base = {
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
        block_number: block,
        timestamp: ts,
        tx_hash: o.tx_hash !== undefined ? o.tx_hash : `0x${token.slice(-6)}_${ts}_${block === null ? 'n' : block}_${_txSeq++}`,
        log_index: o.log_index !== undefined ? o.log_index : 1,
    };
    return Object.assign(base, o);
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
        subsetExpectIds: def.subsetExpectIds,
        t4ePatched: def.t4ePatched,
    };
}

function reg(ops, token, info = {}, inst) {
    const op = {
        op: 'registerToken', token,
        info: Object.assign({ createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T' }, info),
    };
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

function buildNeeded(ops, token, now, neededKeys, expectId, inst, expectKeys) {
    const op = { op: 'buildFactorMapNeeded', token, now, neededKeys, expectId };
    if (expectKeys) op.expectKeys = expectKeys;
    if (inst) op.instance = inst;
    ops.push(op);
}

function buildTrigger(ops, token, now, neededKeys, expectId, inst, expectKeys) {
    const op = { op: 'buildTriggerFactorMap', token, now, neededKeys, expectId };
    if (expectKeys) op.expectKeys = expectKeys;
    if (inst) op.instance = inst;
    ops.push(op);
}

function state(ops, token, fields, expectId, inst) {
    const op = { op: 'getTokenState', token, fields, expectId };
    if (inst) op.instance = inst;
    ops.push(op);
}

function call(ops, kind, fields, expectId, inst) {
    const op = Object.assign({ op: kind }, fields, expectId === undefined ? {} : { expectId });
    if (inst) op.instance = inst;
    ops.push(op);
}

function newFa(ops, inst, config, clockNowMs) {
    ops.push({ op: 'newFa', instance: inst, config, clockNowMs: clockNowMs === undefined ? T0 : clockNowMs });
}

const ROSTER_OP = {
    smartBot: 'setSmartBotWalletsForTest',
    sniper: 'setSniperWalletsForTest',
    copy: 'setCopyWalletsForTest',
    famousCopy: 'setFamousCopyWalletsForTest',
    famousBehavior: 'setFamousBehaviorGroupsForTest',
    notorious: 'setNotoriousWalletsForTest',
    smartMoney: 'setSmartMoneyWalletsForTest',
    machine: 'setMachineWalletsForTest',
    gmgnProfiled: 'setGmgnProfiledWalletsForTest',
    cheatCrew: 'setCheatCrewWalletsForTest',
    sybil: 'setSybilClustersForTest',
};
function setRoster(ops, key, value, inst) {
    const op = { op: ROSTER_OP[key] };
    if (key === 'famousBehavior') op.groups = value;
    else op.wallets = value;
    if (inst) op.instance = inst;
    ops.push(op);
}
function setRosters(ops, map, inst) {
    for (const [k, v] of Object.entries(map)) setRoster(ops, k, v, inst);
}
function clearAllRosters(ops, inst) {
    for (const k of Object.keys(ROSTER_OP)) setRoster(ops, k, null, inst);
}

function patchSweepEmpty(ops, token, inst) {
    patch(ops, token, {
        _maxBuyBlockWallets: null,
        _blockBuyWalletsAll: new Map(),
        _blockBuyBnbAll: new Map(),
        _blockBuyAgg: new Map(),
    }, inst);
}
function patchSweep(ops, token, { maxWallets = null, walletsAll = [], bnbAll = [] }, inst) {
    patch(ops, token, {
        _maxBuyBlockWallets: maxWallets,
        _blockBuyWalletsAll: new Map(walletsAll.map(([bn, arr]) => [bn, new Set(arr)])),
        _blockBuyBnbAll: new Map(bnbAll),
        _blockBuyAgg: new Map(),
    }, inst);
}

// ───────────────────────── 自检辅助 ─────────────────────────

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
function assertTrue(cond, label) {
    if (!cond) throw new Error(label);
}
function getFactorSnap(fx, key) {
    const v = fx.expect[key];
    if (v && typeof v === 'object' && v.factors && typeof v.factors === 'object') return v.factors;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, 'top1HolderCircPct')) return v;
    throw new Error(`${fx.fixtureId}.${key}: 非因子快照`);
}
function assertHasT4DKeys(f, label) {
    if (!f || typeof f !== 'object') throw new Error(`${label}: 非对象`);
    for (const k of T4D_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(f, k)) throw new Error(`${label}: 缺 T4d 键 ${k}`);
    }
}

// ───────────────────────── 1. fa-t4d-default-001 ─────────────────────────

function buildDefault001() {
    const tok = '0xdefault';
    const ops = [];
    reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'DEF' });
    build(ops, tok, T0 + 60000, 'snap');
    build(ops, '0xmissing', T0 + 60000, 'missing');
    state(ops, tok, ST_T4D_FIELDS, 'state');
    call(ops, 'getFactorKeys', {}, 'keys');
    call(ops, 'countFactorKeys', { token: tok, now: T0 + 60000, mode: 'full' }, 'countFull');
    buildNeeded(ops, tok, T0 + 60000, ['age'], 'neededAge');
    call(ops, 'countFactorKeys', { token: tok, now: T0 + 60000, mode: 'needed', neededKeys: ['age'] }, 'countNeededAge');
    call(ops, 'getStats', {}, 'stats');
    return mkDef('fa-t4d-default-001', {
        ops,
        description: '仅 registerToken(createdAtMs=T0,totalSupply=1e9) 后 buildFactorMap(T0+60000)：T4d 75 键全在场（55 零 / 20 null 逐键）+ 空态 state + getFactorKeys 275 键投影（JS oracle 490/sha）+ neededKeys=[age] base 445 键（75 键全在场）+ 空态 full 467 键计数',
    });
}

const EMPTY_ZERO_KEYS = [
    'top1HolderCircPct', 'top1HolderSupplyPct', 'top2HolderCircPct', 'top2HolderSupplyPct',
    'top3HolderShare', 'top5HolderShare', 'maxBlockBuyCircPct', 'maxBlockBuyWallets',
    'bigHolderPresent', 'bigHolderShare', 'bigHolderTotal', 'counterpartyOverlapRate',
    'counterpartyOverlapVolume', 'smartBotCount', 'gmgnUserPct', 'famousBuySharePct',
    'famousCopyWalletCircPct', 'famousCopyWalletSupplyPct', 'famousEarlyBuySharePct',
    'famousFollowSlotMaxWallets', 'famousHoldSharePct', 'famousLifetimeBuyBnb',
    'famousLifetimeBuyN', 'famousParticipantWallets', 'recentFamousSellBnb',
    'famousHolderBuyBnb', 'famousHolderBuyN', 'famousHolderHoldSharePct',
    'famousPartialBuyBnb', 'famousPartialBuyN', 'famousPartialHoldSharePct',
    'famousScalperBuyBnb', 'famousScalperBuyN', 'famousScalperHoldSharePct',
    'famousSwingBuyBnb', 'famousSwingBuyN', 'famousSwingHoldSharePct',
    'smartBigPosWallets', 'smartCopyWalletCircPct', 'smartLifetimeBuyN', 'recentSmartSellBnb',
    'notoriousWalletCircPct', 'notoriousWalletSupplyPct', 'cheatCrewBuyBnb', 'cheatCrewWallets',
    'sybilClusterHolderCircPct', 'buyVolumeBnbExSybil', 'devHoldSupplyPct', 'devSelfBuySupplyPct',
    'dumpingBuyerMaxBuyBnb', 'machineNetBuy180', 'smartInflowReady', 'gmgnEntryChecked',
    'bigBuyersCount', 'bigBuyersHeldDust',
];
const EMPTY_NULL_KEYS = [
    'postSweepMedBlockBuyBnb', 'sniperHolderShare', 'gmgnProfiledBuyerPct',
    'maxCopyWalletHolderCircPct', 'famousSellPendingSec', 'sinceLastFamousAnyBuySec',
    'sinceLastFamousBigBuySec', 'famousHolderSinceBuySec', 'famousPartialSinceBuySec',
    'famousScalperSinceBuySec', 'famousSwingSinceBuySec', 'smartBigPosRemainPct',
    'sinceLastSmartAnyBuySec', 'sinceLastSmartBigBuySec', 'dumpingBuyerLastSellSec',
    'firstBigBuyerHoldPct', 'gmgnEntryPresent', 'gmgnEntryRenownedWallets',
    'gmgnEntrySmartWallets', 'gmgnEntryWhaleWallets',
];

function checkDefault001(fx) {
    const s = getFactorSnap(fx, 'snap');
    assertHasT4DKeys(s, 'default-001 snap');
    if (Object.keys(s).length < 75) throw new Error('default-001 snap 键数异常');
    assertEq(EMPTY_ZERO_KEYS.length, 55, 'EMPTY_ZERO_KEYS len');
    assertEq(EMPTY_NULL_KEYS.length, 20, 'EMPTY_NULL_KEYS len');
    for (const k of EMPTY_ZERO_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(s, k)) throw new Error(`default-001 缺 ${k}`);
        if (!Object.is(s[k], 0)) throw new Error(`default-001: ${k} 应 0 得 ${JSON.stringify(s[k])}`);
    }
    for (const k of EMPTY_NULL_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(s, k)) throw new Error(`default-001 缺 ${k}`);
        if (s[k] !== null) throw new Error(`default-001: ${k} 应 null 得 ${JSON.stringify(s[k])}`);
    }
    for (const k of T4D_KEYS) {
        if (!EMPTY_ZERO_KEYS.includes(k) && !EMPTY_NULL_KEYS.includes(k)) throw new Error(`default-001: ${k} 未归类`);
    }
    const st = fx.expect.state;
    assertEq(st._devSelfBuyTokens, 0, 'st._devSelfBuyTokens');
    assertEq(st._devWallets, { $jsSet: [] }, 'st._devWallets');
    assertEq(st._earlyBuyBnb, 0, 'st._earlyBuyBnb');
    assertEq(st._earlyFamousBuyBnb, 0, 'st._earlyFamousBuyBnb');
    assertEq(st._walletRoutedBuyBnb, { $jsMap: [] }, 'st._walletRoutedBuyBnb');
    assertEq(st._smartBotBuyBnb, { $jsMap: [] }, 'st._smartBotBuyBnb');
    assertEq(st._bigBuyerCohort, { $jsSet: [] }, 'st._bigBuyerCohort');
    assertEq(st.bigBuyersCount, 0, 'st.bigBuyersCount');
    assertEq(st.bigBuyersHeldDust, 0, 'st.bigBuyersHeldDust');
    assertEq(st._gmgnBuyerSeen, { $jsSet: [] }, 'st._gmgnBuyerSeen');
    assertEq(st._gmgnBuyerProfiled, 0, 'st._gmgnBuyerProfiled');
    assertEq(st._walletDump, { $jsMap: [] }, 'st._walletDump');
    assertEq(st._dumpArrivalSeq, 0, 'st._dumpArrivalSeq');
    assertEq(st._dumpBest, null, 'st._dumpBest');
    assertEq(st._famousNearLaunchBuys, 0, 'st._famousNearLaunchBuys');
    assertEq(st._famousNearLaunchBuyBnb, 0, 'st._famousNearLaunchBuyBnb');
    assertEq(st._famousLaunchZoneBuyBnb, 0, 'st._famousLaunchZoneBuyBnb');
    assertEq(st._famousLaunchZoneSellBnb, 0, 'st._famousLaunchZoneSellBnb');
    assertEq(st._famousBigBuyLastAt, null, 'st._famousBigBuyLastAt');
    assertEq(st._famousAnyBuyLastAt, null, 'st._famousAnyBuyLastAt');
    assertEq(st._famousSellEvents, [], 'st._famousSellEvents');
    assertEq(st._famousSellPendAt, null, 'st._famousSellPendAt');
    assertEq(st._famousFollowMaxWallets, 0, 'st._famousFollowMaxWallets');
    assertEq(st._famousFollowAnchors, [], 'st._famousFollowAnchors');
    assertEq(st._famousLifetimeBuyBnb, 0, 'st._famousLifetimeBuyBnb');
    assertEq(st._famousLifetimeBuyWallets, { $jsSet: [] }, 'st._famousLifetimeBuyWallets');
    assertEq(st._famousBuyWalletsExNotorious, { $jsSet: [] }, 'st._famousBuyWalletsExNotorious');
    assertEq(st._famousGrpBuyWallets, null, 'st._famousGrpBuyWallets');
    assertEq(st._famousGrpBuyBnb, null, 'st._famousGrpBuyBnb');
    assertEq(st._famousGrpLastBuyAt, null, 'st._famousGrpLastBuyAt');
    assertEq(st._famousGrpPosNet, null, 'st._famousGrpPosNet');
    assertEq(st._smartLifetimeBuyWallets, { $jsSet: [] }, 'st._smartLifetimeBuyWallets');
    assertEq(st._smartPosPeak, { $jsMap: [] }, 'st._smartPosPeak');
    assertEq(st._smartPosArrivalSeq, 0, 'st._smartPosArrivalSeq');
    assertEq(st._smartBigBuyLastAt, null, 'st._smartBigBuyLastAt');
    assertEq(st._smartSellEvents, [], 'st._smartSellEvents');
    assertEq(st._smartAnyBuyLastAt, null, 'st._smartAnyBuyLastAt');
    assertEq(st._machineFlowRing, [], 'st._machineFlowRing');
    assertEq(st._inflowEntities, { $jsMap: [] }, 'st._inflowEntities');
    assertEq(st._inflowEventAt, null, 'st._inflowEventAt');
    assertEq(st._firstBigBuyer, null, 'st._firstBigBuyer');
    assertEq(st._slowDevBuyRing, [], 'st._slowDevBuyRing');
    assertEq(st._evenBuyBuckets, { $jsMap: [] }, 'st._evenBuyBuckets');
    assertEq(st._maxBuyBlockWallets, null, 'st._maxBuyBlockWallets');
    assertEq(st._blockBuyWalletsAll, { $jsMap: [] }, 'st._blockBuyWalletsAll');
    assertEq(st._blockBuyBnbAll, { $jsMap: [] }, 'st._blockBuyBnbAll');
    assertEq(st._maxBlockBuyTokens, 0, 'st._maxBlockBuyTokens');
    assertEq(st._maxBlockBuyBlk, null, 'st._maxBlockBuyBlk');
    assertEq(st._walletNetTokens, { $jsMap: [] }, 'st._walletNetTokens');
    assertEq(st._circTokens, 0, 'st._circTokens');
    assertEq(st.totalBuyBnb, 0, 'st.totalBuyBnb');
    assertEq(st.holderCount, 0, 'st.holderCount');
    // keys 期望 275（T4A∪T4B∪T4C∪T4D∪GRADUAL；GRADUAL⊂T4C）
    const keys = fx.expect.keys.$jsSet;
    assertEq(keys.length, 275, 'default-001 keys len');
    assertEq(keys, T4D_FACTOR_KEYS_UNION, 'default-001 keys 集');
    const o = fx.jsOracle.getFactorKeys[0];
    assertEq(o.fullKeyCount, 490, 'oracle fullKeyCount');
    assertEq(o.fullKeysSha256, '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039', 'oracle sha');
    assertEq(fx.expect.missing, null, 'missing');
    assertEq(fx.expect.countFull, { count: 467 }, 'countFull');
    assertEq(fx.expect.countNeededAge, { count: 445 }, 'countNeededAge');
    const na = fx.expect.neededAge;
    assertHasT4DKeys(na, 'default-001 neededAge');
    if (Object.keys(na).length !== 48 + 75 + 0 && Object.keys(na).length > 445) {
        throw new Error('default-001 neededAge 键数异常');
    }
    for (const k of EMPTY_ZERO_KEYS) assertEq(na[k], 0, `neededAge.${k}`);
    for (const k of EMPTY_NULL_KEYS) assertEq(na[k], null, `neededAge.${k}`);
}

// ───────────────────────── 2. fa-t4d-concentration-001 ─────────────────────────

function buildConcentration001() {
    const ops = [];
    // P2 集中度基线
    reg(ops, '0xp2', { createdAtMs: T0, totalSupply: 1e8, symbol: 'P2' });
    const buys = [
        ['0xw1', 30e6, 1.1, 100], ['0xw2', 20e6, 1.1, 101], ['0xw3', 25e6, 1.1, 102],
        ['0xw4', 15e6, 1.1, 103], ['0xw5', 10e6, 1.1, 104],
    ];
    for (const [w, tok, bnb, blk] of buys) {
        pt(ops, '0xp2', { sender_address: w, token_amount: tok, bnb_amount: bnb, block_number: blk, timestamp: T0 + blk, log_index: 1 });
    }
    pt(ops, '0xp2', { trade_type: 'sell', sender_address: '0xw5', token_amount: 10e6, bnb_amount: 0.5, block_number: 105, timestamp: T0 + 105, log_index: 1 });
    pt(ops, '0xp2', { trade_type: 'sell', sender_address: '0xwSell', token_amount: 5e6, bnb_amount: 0.5, block_number: 106, timestamp: T0 + 106, log_index: 1 });
    pt(ops, '0xp2', { sender_address: null, trader_address: null, token_amount: 50e6, bnb_amount: 2.0, block_number: 107, timestamp: T0 + 107, log_index: 1 });
    patchSweepEmpty(ops, '0xp2');
    build(ops, '0xp2', T0 + 20000, 'p2');
    state(ops, '0xp2', ['_walletNetTokens', '_circTokens', 'holderCount'], 'p2State');

    // top20 截断 + 等值 tie（21 钱包等额；sniper w1 计入 top20，w21 被截断）+ creator 豁免
    // 单 token '0xtop'：21 钱包等额 1e6
    reg(ops, '0xtop', { createdAtMs: T0, totalSupply: 1e9, symbol: 'TOP' });
    for (let i = 1; i <= 21; i++) {
        pt(ops, '0xtop', { sender_address: `0xw${i}`, token_amount: 1e6, bnb_amount: 0.01, block_number: 200 + i, timestamp: T0 + 200 + i, log_index: 1 });
    }
    patchSweepEmpty(ops, '0xtop');
    setRoster(ops, 'sniper', ['0xw1', '0xw21']);
    build(ops, '0xtop', T0 + 50000, 'top');

    // creator 豁免：sniper 含 creator w1（不扣），w2 非 sniper
    reg(ops, '0xcreator', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xw1', symbol: 'CR' });
    pt(ops, '0xcreator', { sender_address: '0xw1', token_amount: 10e6, bnb_amount: 0.1, block_number: 301, timestamp: T0 + 301, log_index: 1 });
    pt(ops, '0xcreator', { sender_address: '0xw2', token_amount: 5e6, bnb_amount: 0.1, block_number: 302, timestamp: T0 + 302, log_index: 1 });
    patchSweepEmpty(ops, '0xcreator');
    build(ops, '0xcreator', T0 + 50000, 'creator');

    // 负净出局 + 纯卖（wB 卖 10M → net -5M）+ top2 退化
    reg(ops, '0xneg', { createdAtMs: T0, totalSupply: 1e9, symbol: 'NEG' });
    pt(ops, '0xneg', { sender_address: '0xwA', token_amount: 10e6, bnb_amount: 1.0, block_number: 401, timestamp: T0 + 401, log_index: 1 });
    pt(ops, '0xneg', { sender_address: '0xwB', token_amount: 5e6, bnb_amount: 0.5, block_number: 402, timestamp: T0 + 402, log_index: 1 });
    pt(ops, '0xneg', { trade_type: 'sell', sender_address: '0xwB', token_amount: 10e6, bnb_amount: 0.5, block_number: 403, timestamp: T0 + 403, log_index: 1 });
    patchSweepEmpty(ops, '0xneg');
    build(ops, '0xneg', T0 + 50000, 'neg');

    // sniper 空 Set vs null
    reg(ops, '0xsn', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SN' });
    pt(ops, '0xsn', { sender_address: '0xw1', token_amount: 10e6, bnb_amount: 0.1, block_number: 501, timestamp: T0 + 501, log_index: 1 });
    patchSweepEmpty(ops, '0xsn');
    setRoster(ops, 'sniper', []);
    build(ops, '0xsn', T0 + 50000, 'snEmpty');
    setRoster(ops, 'sniper', null);
    build(ops, '0xsn', T0 + 50000, 'snNull');
    setRoster(ops, 'sniper', null);

    // bigHolder 恰线/净 0/present
    reg(ops, '0xbh', { createdAtMs: T0, totalSupply: 1e9, symbol: 'BH' });
    pt(ops, '0xbh', { sender_address: '0xbh1', token_amount: 5e6, bnb_amount: 1.0, block_number: 601, timestamp: T0 + 601, log_index: 1 });
    pt(ops, '0xbh', { sender_address: '0xbh2', token_amount: 5e6, bnb_amount: 0.999999, block_number: 602, timestamp: T0 + 602, log_index: 1 });
    pt(ops, '0xbh', { trade_type: 'sell', sender_address: '0xbh1', token_amount: 5e6, bnb_amount: 0.1, block_number: 603, timestamp: T0 + 603, log_index: 1 });
    patchSweepEmpty(ops, '0xbh');
    build(ops, '0xbh', T0 + 50000, 'bh');

    return mkDef('fa-t4d-concentration-001', {
        ops,
        description: '集中度/大户/K 组/#1–#18：P2 基线（22.222…/40.74…/55.00000000000001/0.75/0.9/4/0.9/5/1/6/0.246153846…/7.5）+ top20 21 钱包等值截断（sniper w1=5、w21 截断）+ creator 豁免 + 负净出局 + sniper 空 Set/null + bigHolder 恰线 1.0 与净 0 出局',
    });
}

function checkConcentration001(fx) {
    const p2 = getFactorSnap(fx, 'p2');
    assertHasT4DKeys(p2, 'p2');
    assertClose(p2.top1HolderCircPct, 22.22222222222222, 'p2 top1Circ');
    assertClose(p2.top1HolderSupplyPct, 30, 'p2 top1Supply');
    assertClose(p2.top2HolderCircPct, 40.74074074074074, 'p2 top2Circ');
    assertClose(p2.top2HolderSupplyPct, 55.00000000000001, 'p2 top2Supply');
    assertClose(p2.top3HolderShare, 0.75, 'p2 top3');
    assertClose(p2.top5HolderShare, 0.9, 'p2 top5');
    assertEq(p2.bigHolderPresent, 4, 'p2 bhPresent');
    assertClose(p2.bigHolderShare, 0.9, 'p2 bhShare');
    assertEq(p2.bigHolderTotal, 5, 'p2 bhTotal');
    assertClose(p2.counterpartyOverlapRate, 1 / 6, 'p2 overlapRate');
    assertClose(p2.counterpartyOverlapVolume, 0.24615384615384617, 'p2 overlapVol');
    assertEq(p2.gmgnUserPct, 0, 'p2 gmgnUser');
    assertClose(p2.buyVolumeBnbExSybil, 7.5, 'p2 buyVolEx');
    const p2s = fx.expect.p2State;
    assertEq(p2s._circTokens, 135000000, 'p2 _circTokens');
    assertEq(p2s.holderCount, 4, 'p2 holderCount');
    const wn = p2s._walletNetTokens.$jsMap;
    assertEq(wn.map((e) => e[0]), ['0xw1', '0xw2', '0xw3', '0xw4', '0xw5', '0xwSell'], 'p2 net keys 序');
    assertEq(wn.map((e) => e[1]), [30e6, 20e6, 25e6, 15e6, 0, -5e6], 'p2 net vals');
    const top = getFactorSnap(fx, 'top');
    assertClose(top.sniperHolderShare, 5, 'top sniper 5%');
    assertClose(top.top1HolderCircPct, 100 / 21, 'top top1Circ');
    assertClose(top.top2HolderCircPct, 200 / 21, 'top top2Circ');
    assertClose(top.top3HolderShare, 0.003, 'top top3');
    assertClose(top.top5HolderShare, 0.005, 'top top5');
    assertClose(top.top1HolderSupplyPct, 0.1, 'top top1Supply');
    assertClose(top.top2HolderSupplyPct, 0.2, 'top top2Supply');
    const cr = getFactorSnap(fx, 'creator');
    assertEq(cr.sniperHolderShare, 0, 'creator sniper exempt');
    const neg = getFactorSnap(fx, 'neg');
    assertClose(neg.top1HolderCircPct, 100, 'neg top1Circ');
    assertClose(neg.top1HolderSupplyPct, 1, 'neg top1Supply');
    assertClose(neg.top2HolderCircPct, 100, 'neg top2Circ(退化)');
    assertClose(neg.top2HolderSupplyPct, 1, 'neg top2Supply');
    assertClose(neg.top3HolderShare, 0.01, 'neg top3');
    assertEq(getFactorSnap(fx, 'snEmpty').sniperHolderShare, 0, 'snEmpty');
    assertEq(getFactorSnap(fx, 'snNull').sniperHolderShare, null, 'snNull');
    const bh = getFactorSnap(fx, 'bh');
    assertEq(bh.bigHolderTotal, 1, 'bh total 仅 1.0 线');
    assertEq(bh.bigHolderPresent, 0, 'bh present 净0出局');
    assertClose(bh.bigHolderShare, 0, 'bh share 0');
}

// ───────────────────────── 3. fa-t4d-no-supply-001 ─────────────────────────

function buildNoSupply001() {
    const ops = [];
    setRoster(ops, 'notorious', ['0xn1']);
    setRoster(ops, 'famousCopy', ['0xf1']);
    reg(ops, '0xnosup', { createdAtMs: T0, totalSupply: 0, symbol: 'NS' });
    pt(ops, '0xnosup', { sender_address: '0xw1', token_amount: 30e6, bnb_amount: 1.1, block_number: 100, timestamp: T0 + 100, log_index: 1 });
    patchSweepEmpty(ops, '0xnosup');
    build(ops, '0xnosup', T0 + 50000, 'nosup');

    // supply>0 对照
    reg(ops, '0xwithsup', { createdAtMs: T0, totalSupply: 1e9, symbol: 'WS' });
    pt(ops, '0xwithsup', { sender_address: '0xw1', token_amount: 30e6, bnb_amount: 1.1, block_number: 101, timestamp: T0 + 101, log_index: 1 });
    patchSweepEmpty(ops, '0xwithsup');
    build(ops, '0xwithsup', T0 + 50000, 'withsup');

    // notorious 名单未激活 supply=0 → notoriousWalletSupplyPct=0（不是 null）
    setRoster(ops, 'notorious', null);
    reg(ops, '0xnosup2', { createdAtMs: T0, totalSupply: 0, symbol: 'N2' });
    pt(ops, '0xnosup2', { sender_address: '0xw1', token_amount: 30e6, bnb_amount: 1.1, block_number: 102, timestamp: T0 + 102, log_index: 1 });
    patchSweepEmpty(ops, '0xnosup2');
    build(ops, '0xnosup2', T0 + 50000, 'nosupNoRoster');
    // notorious 名单空 Set → 同 0
    setRoster(ops, 'notorious', []);
    build(ops, '0xnosup2', T0 + 50000, 'nosupEmptyRoster');
    setRoster(ops, 'notorious', null);
    setRoster(ops, 'famousCopy', null);
    setRoster(ops, 'notorious', null);
    return mkDef('fa-t4d-no-supply-001', {
        ops,
        description: 'supply=0 边界（notorious/famousCopy 名单激活）：top1/2Supply=null、top3/5Share=null、bigHolderShare=null、famousCopySupply=0、notoriousSupply=null、dev*=null；supply>0 对照；notorious 未激活/空集 supply=0 → notoriousSupply=0',
    });
}

function checkNoSupply001(fx) {
    const n = getFactorSnap(fx, 'nosup');
    assertHasT4DKeys(n, 'nosup');
    assertClose(n.top1HolderCircPct, 100, 'nosup top1Circ');
    assertEq(n.top1HolderSupplyPct, null, 'nosup top1Supply');
    assertEq(n.top2HolderSupplyPct, null, 'nosup top2Supply');
    assertEq(n.top3HolderShare, null, 'nosup top3');
    assertEq(n.top5HolderShare, null, 'nosup top5');
    assertEq(n.bigHolderShare, null, 'nosup bhShare');
    assertEq(n.bigHolderTotal, 1, 'nosup bhTotal');
    assertEq(n.bigHolderPresent, 1, 'nosup bhPresent');
    assertEq(n.famousCopyWalletSupplyPct, 0, 'nosup famousCopySupply=0');
    assertEq(n.notoriousWalletSupplyPct, null, 'nosup notoriousSupply=null(active)');
    assertEq(n.notoriousWalletCircPct, 0, 'nosup notoriousCirc=0');
    assertEq(n.devSelfBuySupplyPct, null, 'nosup devSelf null');
    assertEq(n.devHoldSupplyPct, null, 'nosup devHold null');
    const w = getFactorSnap(fx, 'withsup');
    assertClose(w.top1HolderSupplyPct, 3, 'withsup top1Supply');
    assertClose(w.top2HolderSupplyPct, 3, 'withsup top2Supply');
    assertClose(w.top3HolderShare, 0.03, 'withsup top3');
    assertClose(w.top5HolderShare, 0.03, 'withsup top5');
    assertClose(w.bigHolderShare, 0.03, 'withsup bhShare');
    assertEq(w.devSelfBuySupplyPct, 0, 'withsup devSelf 0');
    assertEq(w.devHoldSupplyPct, 0, 'withsup devHold 0');
    assertEq(w.famousCopyWalletSupplyPct, 0, 'withsup famousCopySupply 0');
    assertEq(w.notoriousWalletSupplyPct, 0, 'withsup notoriousSupply 0');
    assertEq(getFactorSnap(fx, 'nosupNoRoster').notoriousWalletSupplyPct, 0, 'nosupNoRoster supply 0');
    assertEq(getFactorSnap(fx, 'nosupEmptyRoster').notoriousWalletSupplyPct, 0, 'nosupEmptyRoster supply 0');
}

// ───────────────────────── 4. fa-t4d-sweep-001 ─────────────────────────

function buildSweep001() {
    const ops = [];
    const M = (pairs) => new Map(pairs);
    const S = (arr) => new Set(arr);
    // helper 纯函数用例
    call(ops, 'callSweepBlockStats', {
        walletsByBlk: M([[10, S(['a', 'b'])], [20, S(['c', 'd'])], [30, S(['e', 'f'])]]),
        bnbByBlk: M([[10, 5], [20, 7], [30, 7]]),
    }, 'swTieWallets');
    call(ops, 'callSweepBlockStats', {
        walletsByBlk: M([[20, S(['c', 'd'])], [10, S(['a', 'b'])]]),
        bnbByBlk: M([[20, 7], [10, 7]]),
    }, 'swTieBnb');
    call(ops, 'callSweepBlockStats', {
        walletsByBlk: M([[10, S(['a', 'b'])]]),
        bnbByBlk: M([[10, 1]]),
    }, 'swNoPost');
    call(ops, 'callSweepBlockStats', {
        walletsByBlk: M([[1, S(['a', 'b', 'c'])]]),
        bnbByBlk: M([[1, 1], [2, 0.1], [3, 0.2], [4, -0.5], [5, 0.3], [6, 0]]),
    }, 'swOddMedian');
    call(ops, 'callSweepBlockStats', {
        walletsByBlk: M([[1, S(['a', 'b', 'c'])]]),
        bnbByBlk: M([[1, 1], [2, 0.1], [3, 0.2], [4, -0.5], [5, 0.3], [6, 0], [7, 0.4]]),
    }, 'swEvenMedian');
    call(ops, 'callSweepBlockStats', { walletsByBlk: null, bnbByBlk: null }, 'swNull');
    call(ops, 'callSweepBlockStats', { walletsByBlk: M([]), bnbByBlk: M([]) }, 'swEmpty');
    call(ops, 'callSweepBlockStats', { walletsByBlk: M([[1, S([])]]), bnbByBlk: M([[1, 5]]) }, 'swEmptyWallets');
    call(ops, 'callSweepBlockStats', {
        walletsByBlk: M([[10, S(['a', 'b'])], [20, S(['c', 'd'])]]),
        bnbByBlk: M([[10, 0.5]]),
    }, 'swMissingBnb');
    call(ops, 'callSweepBlockStats', {
        walletsByBlk: M([[1, S(['a', 'b'])]]),
        bnbByBlk: M([[1, 1], [2, 0.00015], [3, 0.12345]]),
    }, 'swRounding');

    // P11 场景（真实 tick + patch T4e 只读表）
    reg(ops, '0xp11', { createdAtMs: T0, totalSupply: 1e8, symbol: 'P11' });
    pt(ops, '0xp11', { sender_address: '0xw1', token_amount: 12345678, bnb_amount: 1.0, block_number: 100, timestamp: T0 + 100, log_index: 1 });
    pt(ops, '0xp11', { sender_address: '0xw2', token_amount: 87654322, bnb_amount: 8.0, block_number: 101, timestamp: T0 + 101, log_index: 1 });
    patchSweep(ops, '0xp11', {
        maxWallets: S(['0xw2']),
        walletsAll: [[100, ['0xw1']], [101, ['0xw2']]],
        bnbAll: [[100, 1.0], [101, 8.0]],
    });
    build(ops, '0xp11', T0 + 50000, 'p11');
    buildNeeded(ops, '0xp11', T0 + 50000, ['maxBlockBuyCircPct'], 'p11NeedMax');
    buildNeeded(ops, '0xp11', T0 + 50000, ['age'], 'p11NeedAge');
    buildNeeded(ops, '0xp11', T0 + 50000, ['bundleClusterSize'], 'p11NeedBundle');
    buildNeeded(ops, '0xp11', T0 + 50000, ['maxBlockBuyWallets'], 'p11NeedSweep');

    // E1 shape（空钱包块 quirk：_maxBuyBlockWallets 空 Set）
    reg(ops, '0xe1sweep', { createdAtMs: T0, totalSupply: 1e9, symbol: 'E1' });
    patchSweep(ops, '0xe1sweep', {
        maxWallets: S([]),
        walletsAll: [[1, ['w1']], [2, ['w2']], [3, ['w3']], [4, ['w4']], [5, ['w5']], [8, []]],
        bnbAll: [[1, 0.5], [2, 0.2], [3, 0.15], [4, 0.1], [5, 0.12], [8, 2.0]],
    });
    build(ops, '0xe1sweep', T0 + 50000, 'e1sweep');
    patchSweep(ops, '0xe1sweep', {
        maxWallets: null,
        walletsAll: [[1, ['w1']], [2, ['w2']], [3, ['w3']], [4, ['w4']], [5, ['w5']], [8, []]],
        bnbAll: [[1, 0.5], [2, 0.2], [3, 0.15], [4, 0.1], [5, 0.12], [8, 2.0]],
    });
    build(ops, '0xe1sweep', T0 + 50000, 'e1sweepNullMax');

    // 负净/零净不进 maxBlockBuyCircPct 分子
    reg(ops, '0xnegblk', { createdAtMs: T0, totalSupply: 1e9, symbol: 'NB' });
    patch(ops, '0xnegblk', {
        _walletNetTokens: new Map([['0xn1', -5e6], ['0xn2', 0]]),
        _circTokens: 100e6,
        _maxBuyBlockWallets: new Set(['0xn1', '0xn2']),
        _blockBuyWalletsAll: new Map(),
        _blockBuyBnbAll: new Map(),
        _blockBuyAgg: new Map(),
    });
    build(ops, '0xnegblk', T0 + 50000, 'negblk');

    return mkDef('fa-t4d-sweep-001', {
        ops,
        description: 'sweep/maxBlockBuyCircPct 族：_sweepBlockStats helper 10 组（tie 钱包数/金额/块号、post 空/负/0/奇偶中位/toFixed(4)、空/缺失 bnb）+ P11（87.7/1/null）+ E1 空钱包块 quirk（0/1/0.15；maxWallets null 对照）+ neededKeys 四组（maxBlockBuyCircPct/age/bundleClusterSize/maxBlockBuyWallets）+ 负净零净分子 0',
        t4ePatched: true,
    });
}

function checkSweep001(fx) {
    const e = fx.expect;
    assertEq(e.swTieWallets, { maxWallets: 2, sweepBlk: 20, postBlkN: 1, medPostBuyBnb: 7 }, 'swTieWallets');
    assertEq(e.swTieBnb, { maxWallets: 2, sweepBlk: 10, postBlkN: 1, medPostBuyBnb: 7 }, 'swTieBnb');
    assertEq(e.swNoPost, { maxWallets: 2, sweepBlk: 10, postBlkN: 0, medPostBuyBnb: null }, 'swNoPost');
    assertEq(e.swOddMedian, { maxWallets: 3, sweepBlk: 1, postBlkN: 3, medPostBuyBnb: 0.2 }, 'swOddMedian');
    assertEq(e.swEvenMedian, { maxWallets: 3, sweepBlk: 1, postBlkN: 4, medPostBuyBnb: 0.3 }, 'swEvenMedian');
    assertEq(e.swNull, { maxWallets: 0, sweepBlk: null, postBlkN: 0, medPostBuyBnb: null }, 'swNull');
    assertEq(e.swEmpty, { maxWallets: 0, sweepBlk: null, postBlkN: 0, medPostBuyBnb: null }, 'swEmpty');
    assertEq(e.swEmptyWallets, { maxWallets: 0, sweepBlk: null, postBlkN: 0, medPostBuyBnb: null }, 'swEmptyWallets');
    assertEq(e.swMissingBnb, { maxWallets: 2, sweepBlk: 10, postBlkN: 0, medPostBuyBnb: null }, 'swMissingBnb');
    assertEq(e.swRounding, { maxWallets: 2, sweepBlk: 1, postBlkN: 2, medPostBuyBnb: parseFloat((0.12345).toFixed(4)) }, 'swRounding');

    const p11 = getFactorSnap(fx, 'p11');
    assertHasT4DKeys(p11, 'p11');
    assertEq(p11.maxBlockBuyCircPct, 87.7, 'p11 maxBlockBuyCircPct 87.7');
    assertEq(p11.maxBlockBuyWallets, 1, 'p11 maxBlockBuyWallets 1');
    assertEq(p11.postSweepMedBlockBuyBnb, null, 'p11 postSweep null');
    assertEq(getFactorSnap(fx, 'p11NeedMax').maxBlockBuyCircPct, 87.7, 'p11NeedMax circ');
    assertEq(getFactorSnap(fx, 'p11NeedMax').maxBlockBuyWallets, 0, 'p11NeedMax sweep 0');
    const age = getFactorSnap(fx, 'p11NeedAge');
    assertEq(age.maxBlockBuyCircPct, 0, 'p11NeedAge circ 0');
    assertEq(age.maxBlockBuyWallets, 0, 'p11NeedAge wallets 0');
    assertEq(age.postSweepMedBlockBuyBnb, null, 'p11NeedAge med null');
    const bun = getFactorSnap(fx, 'p11NeedBundle');
    assertEq(bun.maxBlockBuyCircPct, 87.7, 'p11NeedBundle circ(兄弟键触发 bundle)');
    assertEq(bun.maxBlockBuyWallets, 0, 'p11NeedBundle sweep 0');
    const sw = getFactorSnap(fx, 'p11NeedSweep');
    assertEq(sw.maxBlockBuyWallets, 1, 'p11NeedSweep wallets 1');
    assertEq(sw.maxBlockBuyCircPct, 0, 'p11NeedSweep circ 0');
    const e1 = getFactorSnap(fx, 'e1sweep');
    assertEq(e1.maxBlockBuyCircPct, 0, 'e1sweep circ 0 (空块 quirk)');
    assertEq(e1.maxBlockBuyWallets, 1, 'e1sweep wallets 1');
    assertEq(e1.postSweepMedBlockBuyBnb, 0.15, 'e1sweep med 0.15');
    assertEq(getFactorSnap(fx, 'e1sweepNullMax').maxBlockBuyCircPct, 0, 'e1sweepNullMax circ 0');
    assertEq(getFactorSnap(fx, 'negblk').maxBlockBuyCircPct, 0, 'negblk circ 0');
}

// ───────────────────────── 5. fa-t4d-even-buckets-001 ─────────────────────────

function buildEvenBuckets001() {
    const ops = [];
    const ek = (x) => (Math.round(x * 1e4) / 1e4).toFixed(4);
    reg(ops, '0xeb', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EB' });
    pt(ops, '0xeb', { sender_address: '0xwA', bnb_amount: 0.01, token_amount: 1000, block_number: 100, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: '0xwB', bnb_amount: 0.01004, token_amount: 1000, block_number: 101, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: '0xwC', bnb_amount: 0.01005, token_amount: 1000, block_number: 102, timestamp: T0 + 3000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: '0xwD', bnb_amount: 0.00999, token_amount: 1000, block_number: 103, timestamp: T0 + 4000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: '0xwE', bnb_amount: 0.05, token_amount: 1000, block_number: null, timestamp: T0 + 5000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: '0xwA', bnb_amount: 0.01, token_amount: 1000, block_number: 0, timestamp: T0 + 6000, log_index: 1 });
    pt(ops, '0xeb', { trade_type: 'sell', sender_address: '0xwA', bnb_amount: 0.05, token_amount: 1000, block_number: 105, timestamp: T0 + 7000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: null, trader_address: null, bnb_amount: 0.08, token_amount: 1000, block_number: 106, timestamp: T0 + 8000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: '0xwG', bnb_amount: 0.01005, token_amount: 1000, block_number: 107, timestamp: T0 + 9000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: '0xAbC', bnb_amount: 0.02, token_amount: 1000, block_number: 108, timestamp: T0 + 10000, log_index: 1 });
    pt(ops, '0xeb', { sender_address: '0xabc', bnb_amount: 0.02, token_amount: 1000, block_number: 109, timestamp: T0 + 11000, log_index: 1 });
    state(ops, '0xeb', ['_evenBuyBuckets'], 'ebState');

    // block=0 单独 token（验证 block 0 非 null 入桶）
    reg(ops, '0xeb0', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EB0' });
    pt(ops, '0xeb0', { sender_address: '0xw0', bnb_amount: 0.04, token_amount: 1000, block_number: 0, timestamp: T0 + 1000, log_index: 1 });
    state(ops, '0xeb0', ['_evenBuyBuckets'], 'ebZeroBlock');

    // defer 路径（applyWalletTick price_accepted:true）
    reg(ops, '0xebd', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EBD' });
    pt(ops, '0xebd', { sender_address: '0xwX', bnb_amount: 0.03, token_amount: 1000, block_number: 110, timestamp: T0 + 1000, log_index: 1 }, null, false, true);
    awt(ops, '0xebd', { sender_address: '0xwX', bnb_amount: 0.03, token_amount: 1000, block_number: 110, timestamp: T0 + 1000, log_index: 1, price_accepted: true }, null, false);
    state(ops, '0xebd', ['_evenBuyBuckets'], 'ebDefer');

    // patchTokenState roundtrip + 后续写入
    reg(ops, '0xebp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EBP' });
    patch(ops, '0xebp', { _evenBuyBuckets: new Map([['0.0500', new Set(['0xraw'])]]) });
    state(ops, '0xebp', ['_evenBuyBuckets'], 'ebPatch');
    pt(ops, '0xebp', { sender_address: '0xraw', bnb_amount: 0.05, token_amount: 1000, block_number: 120, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xebp', { sender_address: '0xNew', bnb_amount: 0.05, token_amount: 1000, block_number: 121, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xebp', ['_evenBuyBuckets'], 'ebAfterPatch');

    return mkDef('fa-t4d-even-buckets-001', {
        ops,
        description: `_evenBuyBuckets 写点（T4d §4.2.12）：条件 isBuy∧walletAddr∧bnb≥0.01（恰线/尘下/卖/无钱包不写）、四位舍入键 (0.01/0.01004→${ek(0.01)}, 0.01005→${ek(0.01005)})、跨块同额合并、raw 大小写、block=null 入桶、block=0 入桶、同 key 多钱包 Set 去重、defer 路径恰写一次、patchTokenState roundtrip（Map→Set）`,
        notes: '_buyBlockTrack 调用归 T4e；T4d 仅挂钩调用，因 T4e 未落本 fixture 不观测调用次数（由 T4e 集成/单测桩验收）',
    });
}

function mapFromEncoded(v) {
    const out = {};
    if (!v || !v.$jsMap) throw new Error('期望 $jsMap');
    for (const [k, val] of v.$jsMap) {
        if (val && val.$jsSet) out[k] = val.$jsSet.slice();
        else out[k] = val;
    }
    return out;
}

function checkEvenBuckets001(fx) {
    const m = mapFromEncoded(fx.expect.ebState._evenBuyBuckets);
    const k01 = '0.0100';
    const k0105 = (Math.round(0.01005 * 1e4) / 1e4).toFixed(4);
    const k02 = '0.0200';
    const k05 = '0.0500';
    assertTrue(m[k01] && m[k01].includes('0xwA') && m[k01].includes('0xwB'), 'eb 0.0100 应含 wA/wB');
    assertTrue(m[k0105] && m[k0105].includes('0xwC') && m[k0105].includes('0xwG'), 'eb 0.01005 键应含 wC/wG');
    assertTrue(m[k05] && m[k05].includes('0xwE') && !m[k05].includes('0xwA'), 'eb 0.0500 仅 wE（卖不写）');
    assertTrue(m[k02] && m[k02].includes('0xAbC') && m[k02].includes('0xabc') && m[k02].length === 2, 'eb 0.0200 raw 大小写两钱包');
    assertTrue(!m['0.0099'], 'eb 尘下不入桶');
    assertTrue(!m['0.0800'], 'eb 无钱包不入桶');
    const z = mapFromEncoded(fx.expect.ebZeroBlock._evenBuyBuckets);
    assertTrue(z['0.0400'] && z['0.0400'].includes('0xw0'), 'ebZeroBlock block=0 入桶');
    const d = mapFromEncoded(fx.expect.ebDefer._evenBuyBuckets);
    assertTrue(d['0.0300'] && d['0.0300'].includes('0xwX'), 'ebDefer 0.0300 含 wX');
    const p = fx.expect.ebPatch._evenBuyBuckets;
    assertEq(p, { $jsMap: [['0.0500', { $jsSet: ['0xraw'] }]] }, 'ebPatch roundtrip');
    const pa = mapFromEncoded(fx.expect.ebAfterPatch._evenBuyBuckets);
    assertTrue(pa['0.0500'] && pa['0.0500'].length === 2 && pa['0.0500'].includes('0xraw') && pa['0.0500'].includes('0xNew'), 'ebAfterPatch 追加两钱包');
}

// ───────────────────────── 6. fa-t4d-timems-001 ─────────────────────────

function buildTimems001() {
    const ops = [];
    const F = '0xf1';
    const F2 = '0xf2';
    const SM = '0xsm1';
    const M = '0xm1';
    setRoster(ops, 'famousCopy', [F, F2]);
    setRoster(ops, 'famousBehavior', { [F]: 'swing', [F2]: 'holder' });
    setRoster(ops, 'smartMoney', [SM]);
    setRoster(ops, 'machine', [M]);

    const tok = '0xtm';
    reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'TM' });
    pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000.25, log_index: 1 });
    pt(ops, tok, { sender_address: '0xfol', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 3000.25, log_index: 1 });
    pt(ops, tok, { sender_address: '0xfol2', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000.26, log_index: 1 });
    pt(ops, tok, { sender_address: M, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 1500.5, log_index: 1 });
    pt(ops, tok, { sender_address: SM, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 2000.75, log_index: 1 });
    pt(ops, tok, { trade_type: 'sell', sender_address: M, bnb_amount: 0.04, token_amount: 4e5, price_bnb: 1e-6, block_number: 6, timestamp: T0 + 2500.75, log_index: 1 });
    pt(ops, tok, { trade_type: 'sell', sender_address: F, bnb_amount: 0.05, token_amount: 5e5, price_bnb: 1e-6, block_number: 7, timestamp: T0 + 4000.5, log_index: 1 });
    pt(ops, tok, { sender_address: F2, bnb_amount: 0.05, token_amount: 1e6, price_bnb: 1e-6, block_number: 8, timestamp: T0 + 3500.75, log_index: 1 });
    // dump 钱包 D（分数 ts）
    pt(ops, tok, { sender_address: '0xdump', bnb_amount: 4.0, token_amount: 4e6, price_bnb: 1e-6, block_number: 101, timestamp: T0 + 1000.25, log_index: 1 });
    pt(ops, tok, { trade_type: 'sell', sender_address: '0xdump', bnb_amount: 0.5, token_amount: 5e5, price_bnb: 1e-6, block_number: 102, timestamp: T0 + 1900.5, log_index: 1 });
    pt(ops, tok, { trade_type: 'sell', sender_address: '0xdump', bnb_amount: 0.6, token_amount: 6e5, price_bnb: 1e-6, block_number: 103, timestamp: T0 + 4200.5, log_index: 1 });
    patchSweepEmpty(ops, tok);

    // 多个 now 构建：famous 卖窗严格 > 边界（事件 ts=4000.5；now=64000.5 → cutoff=4000.5 不计；now=64000.49 → cutoff=4000.49 计入）
    build(ops, tok, T0 + 61000.25, 'tmBase');
    build(ops, tok, T0 + 64000.5, 'tmSellExact');
    build(ops, tok, T0 + 64000.49, 'tmSellInside');
    build(ops, tok, T0 + 500.25, 'tmNegSince');
    build(ops, tok, T0 + 181500.5, 'tmMachineClosed');
    build(ops, tok, T0 + 181500.51, 'tmMachineOut');
    build(ops, tok, T0 + 182500.75, 'tmMachineSellClosed');
    build(ops, tok, T0 + 182500.76, 'tmMachineNone');
    build(ops, tok, T0 + 63500.75, 'tmInflowExact');
    build(ops, tok, T0 + 63500.76, 'tmInflowOut');
    build(ops, tok, T0 + 3500.75, 'tmInflowZero');
    build(ops, tok, T0 + 3499.75, 'tmInflowNeg');
    build(ops, tok, T0 + 4800.25, 'tmDump');
    build(ops, tok, T0 + 4200.5, 'tmDumpZero');
    build(ops, tok, T0 + 1800.5, 'tmDumpNeg');
    state(ops, tok, ST_T4D_FIELDS, 'tmState');

    // early 10s 边界（T0+10000 含恰线；10000.01 排除）
    reg(ops, '0xtm2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'TM2' });
    pt(ops, '0xtm2', { sender_address: '0xearly', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 10000, log_index: 1 });
    pt(ops, '0xtm2', { sender_address: '0xearly', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 10000.01, log_index: 1 });
    pt(ops, '0xtm2', { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 10000, log_index: 1 });
    patchSweepEmpty(ops, '0xtm2');
    state(ops, '0xtm2', ['_earlyBuyBnb', '_earlyFamousBuyBnb', '_famousNearLaunchBuys', '_famousLaunchZoneBuyBnb', '_famousLaunchZoneSellBnb'], 'tmEarlyState');
    build(ops, '0xtm2', T0 + 60000, 'tmEarly');

    // patch 小数时间字段 + 往返保留
    reg(ops, '0xtmp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'TMP' });
    patch(ops, '0xtmp', {
        _famousBigBuyLastAt: T0 + 1000.75,
        _famousAnyBuyLastAt: T0 + 1000.75,
        _famousSellPendAt: T0 + 2000.25,
        _famousSellEvents: [{ ts: T0 + 2000.25, bnb: 0.1 }],
        _smartBigBuyLastAt: T0 + 1200.5,
        _smartAnyBuyLastAt: T0 + 1200.5,
        _inflowEventAt: T0 + 3000.25,
        _famousGrpBuyWallets: { swing: new Set(['0xf1']) },
        _famousGrpBuyBnb: { swing: 0.3 },
        _famousGrpLastBuyAt: { swing: T0 + 1300.75 },
        _famousGrpPosNet: { swing: 5e6 },
        _machineFlowRing: [{ ts: T0 + 1000.25, b: 0.5 }],
        _dumpBest: { wallet: '0xd', mb: 4, lastSellTs: T0 + 4200.5 },
        _slowDevBuyRing: [{ ts: T0 + 1000.25, blk: 1, li: 1, w: '0xw', bnb: 0.1 }],
    });
    state(ops, '0xtmp', ['_famousBigBuyLastAt', '_famousAnyBuyLastAt', '_famousSellPendAt', '_famousSellEvents',
        '_smartBigBuyLastAt', '_smartAnyBuyLastAt', '_inflowEventAt', '_famousGrpLastBuyAt',
        '_machineFlowRing', '_dumpBest', '_slowDevBuyRing'], 'tmpState');
    build(ops, '0xtmp', T0 + 63000.25, 'tmpExact');
    build(ops, '0xtmp', T0 + 63000.26, 'tmpOut');
    build(ops, '0xtmp', T0 + 62000.25, 'tmpSellExact');
    build(ops, '0xtmp', T0 + 62000.24, 'tmpSellInside');
    build(ops, '0xtmp', T0 + 181000.25, 'tmpMachineExact');
    build(ops, '0xtmp', T0 + 181000.26, 'tmpMachineOut');
    build(ops, '0xtmp', T0 + 2250.25, 'tmpSince');
    build(ops, '0xtmp', T0 + 4800.25, 'tmpDump');
    patchSweepEmpty(ops, '0xtmp');

    return mkDef('fa-t4d-timems-001', {
        ops,
        description: 'TimeMs=f64 小数毫秒：famous sell 窗严格 > 边界（64000.5/64000.49）、since 负值、machineNetBuy180 闭下界（181500.5/181500.51/182500.75/.76）、smartInflowReady ≤60000（63500.75/.76/3500.75/3499.75）、dumpingBuyerLastSellSec 钳 0 与小数（4800.25/4200.5/1800.5）、early 10s 恰线（10000/10000.01）、famous follow 2s 闭窗（3000.25/3000.26）、patch/state 保留小数 ts 不截断',
        notes: 'T4d 全部时间字段/事件 ts/now 统一 TimeMs=f64；禁止 i64 截断/取整（R4）',
    });
}

function checkTimems001(fx) {
    const tm = fx.expect.tmState;
    assertEq(tm._famousAnyBuyLastAt, T0 + 3500.75, 'tm _famousAnyBuyLastAt 小数保留');
    assertEq(tm._famousBigBuyLastAt, T0 + 1000.25, 'tm _famousBigBuyLastAt 小数保留');
    assertEq(tm._famousSellPendAt, T0 + 4000.5, 'tm _famousSellPendAt 小数保留');
    assertEq(tm._famousSellEvents, [{ ts: T0 + 4000.5, bnb: 0.05 }], 'tm sell event ts 小数');
    assertEq(tm._smartAnyBuyLastAt, T0 + 2000.75, 'tm _smartAnyBuyLastAt 小数');
    assertEq(tm._machineFlowRing, [{ ts: T0 + 1500.5, b: 0.1 }, { ts: T0 + 2500.75, b: -0.04 }], 'tm machine ring 小数');
    const wd = tm._walletDump.$jsMap;
    const dumpRec = wd.find((e) => e[0] === '0xdump')[1];
    assertEq(dumpRec.mb, 4, 'tm dump mb');
    assertEq(dumpRec.s1, { seq: 103 * 1e7 + 1, ts: T0 + 4200.5 }, 'tm dump s1 小数 ts');
    assertEq(dumpRec.s2, { seq: 102 * 1e7 + 1, ts: T0 + 1900.5 }, 'tm dump s2');
    const sp = tm._inflowEntities.$jsMap;
    assertEq(sp.length, 3, 'tm inflow 3 实体');
    const evAt = sp[2][1].ts;
    assertEq(evAt, T0 + 3500.75, 'tm inflow 链尾实体 ts 小数');
    assertEq(fx.expect.tmBase.famousFollowSlotMaxWallets, 4, 'tm follow 2s 闭窗（含恰 2000ms 的 fol，排除 2000.01ms 的 fol2）');
    assertClose(fx.expect.tmBase.sinceLastFamousAnyBuySec, 57.5, 'tmBase sinceAny');
    assertClose(fx.expect.tmBase.sinceLastFamousBigBuySec, 60.0, 'tmBase sinceBig');
    assertEq(fx.expect.tmBase.recentFamousSellBnb, 0.05, 'tmBase recentFamousSell');
    assertEq(fx.expect.tmBase.famousSellPendingSec, 57.0, 'tmBase pend 57.0');
    assertEq(fx.expect.tmSellExact.recentFamousSellBnb, 0, 'tmSellExact 严格 > 出窗');
    assertEq(fx.expect.tmSellInside.recentFamousSellBnb, 0.05, 'tmSellInside 计入');
    assertEq(fx.expect.tmNegSince.sinceLastFamousAnyBuySec, -3.0, 'tmNegSince 无 clamp');
    assertEq(fx.expect.tmMachineClosed.machineNetBuy180, 0.06, 'tmMachineClosed 闭下界');
    assertEq(fx.expect.tmMachineOut.machineNetBuy180, -0.04, 'tmMachineOut 买出窗仅卖');
    assertEq(fx.expect.tmMachineSellClosed.machineNetBuy180, -0.04, 'tmMachineSellClosed');
    assertEq(fx.expect.tmMachineNone.machineNetBuy180, 0, 'tmMachineNone');
    assertEq(fx.expect.tmInflowExact.smartInflowReady, 1, 'tmInflowExact ≤60000');
    assertEq(fx.expect.tmInflowOut.smartInflowReady, 0, 'tmInflowOut 出窗');
    assertEq(fx.expect.tmInflowZero.smartInflowReady, 1, 'tmInflowZero diff0');
    assertEq(fx.expect.tmInflowNeg.smartInflowReady, 1, 'tmInflowNeg 负差仍1');
    assertEq(fx.expect.tmDump.dumpingBuyerMaxBuyBnb, 4, 'tmDump max');
    assertEq(fx.expect.tmDump.dumpingBuyerLastSellSec, 0.6, 'tmDump sec 0.6');
    assertEq(fx.expect.tmDumpZero.dumpingBuyerLastSellSec, 0, 'tmDumpZero 钳/恰0');
    assertEq(fx.expect.tmDumpNeg.dumpingBuyerLastSellSec, 0, 'tmDumpNeg now<last 钳0');
    const es = fx.expect.tmEarlyState;
    assertEq(es._earlyBuyBnb, 0.2, 'tmEarly earlyBuyBnb 0.2');
    assertEq(es._earlyFamousBuyBnb, 0.1, 'tmEarly earlyFamous 0.1');
    assertClose(fx.expect.tmEarly.famousEarlyBuySharePct, 50, 'tmEarly share 50');
    assertEq(es._famousNearLaunchBuys, 0, 'tmEarly near 0(price 1e-6 超 60%)');
    const ts = fx.expect.tmpState;
    assertEq(ts._famousBigBuyLastAt, T0 + 1000.75, 'tmp _famousBigBuyLastAt');
    assertEq(ts._famousAnyBuyLastAt, T0 + 1000.75, 'tmp _famousAnyBuyLastAt');
    assertEq(ts._famousSellPendAt, T0 + 2000.25, 'tmp _famousSellPendAt');
    assertEq(ts._famousSellEvents, [{ ts: T0 + 2000.25, bnb: 0.1 }], 'tmp sell events');
    assertEq(ts._smartBigBuyLastAt, T0 + 1200.5, 'tmp smartBig');
    assertEq(ts._smartAnyBuyLastAt, T0 + 1200.5, 'tmp smartAny');
    assertEq(ts._inflowEventAt, T0 + 3000.25, 'tmp inflowEventAt');
    assertEq(ts._famousGrpLastBuyAt, { swing: T0 + 1300.75 }, 'tmp grp last');
    assertEq(ts._machineFlowRing, [{ ts: T0 + 1000.25, b: 0.5 }], 'tmp machine ring');
    assertEq(ts._dumpBest, { wallet: '0xd', mb: 4, lastSellTs: T0 + 4200.5 }, 'tmp dumpBest');
    assertEq(ts._slowDevBuyRing, [{ ts: T0 + 1000.25, blk: 1, li: 1, w: '0xw', bnb: 0.1 }], 'tmp slowDev ring');
    assertEq(fx.expect.tmpExact.smartInflowReady, 1, 'tmpExact ready');
    assertEq(fx.expect.tmpOut.smartInflowReady, 0, 'tmpOut ready');
    assertEq(fx.expect.tmpSellExact.recentFamousSellBnb, 0, 'tmpSellExact 0');
    assertEq(fx.expect.tmpSellInside.recentFamousSellBnb, 0.1, 'tmpSellInside 0.1');
    assertEq(fx.expect.tmpMachineExact.machineNetBuy180, 0.5, 'tmpMachineExact');
    assertEq(fx.expect.tmpMachineOut.machineNetBuy180, 0, 'tmpMachineOut');
    assertClose(fx.expect.tmpSince.sinceLastFamousAnyBuySec, 1.2, 'tmpSince 1.2(1249.5ms 不截断)');
    assertClose(fx.expect.tmpSince.famousSwingSinceBuySec, 0.9, 'tmpSince swing group 0.9(949.5ms 不截断)');
    assertEq(fx.expect.tmpDump.dumpingBuyerLastSellSec, 0.6, 'tmpDump 0.6');
}

// ───────────────────────── 7. fa-t4d-rosters-loader-001 ─────────────────────────

function buildRostersLoader001() {
    const ops = [];
    // A. fresh profiles 注入（注入前/后/空/非数值/Infinity/大写/空串）
    call(ops, 'callIsFreshWallet', { wallet: '0xA' }, 'freshUninjected');
    call(ops, 'setFreshWalletProfiles', { winrates: null }, 'freshSetNull');
    call(ops, 'callIsFreshWallet', { wallet: '0xA' }, 'freshNullA');
    call(ops, 'callIsFreshWallet', { wallet: '' }, 'freshNullEmpty');
    call(ops, 'callIsFreshWallet', { wallet: null }, 'freshNullNull');
    call(ops, 'setFreshWalletProfiles', {
        winrates: [['0xA', 0], ['0xB', 0.5], ['0xC', NaN], ['0xD', Infinity], ['0xE', 'abc'], ['0xF', -0]],
    }, 'freshSetMap');
    for (const [w, tag] of [['0xa', 'a'], ['0XA', 'Aupper'], ['0xb', 'b'], ['0xc', 'c'], ['0xd', 'd'], ['0xe', 'e'], ['0xf', 'f'], ['', 'empty'], [null, 'null']]) {
        call(ops, 'callIsFreshWallet', { wallet: w }, `freshMap_${tag}`);
    }
    call(ops, 'setFreshWalletProfiles', { winrates: [] }, 'freshSetEmpty');
    call(ops, 'callIsFreshWallet', { wallet: '0xZ' }, 'freshEmptyZ');

    // B. loader stubs / schema / corrupt / ENOENT / idempotent / 失败重试
    call(ops, 'setRosterPathOverride', { dir: '/__roster__' });
    // copy
    call(ops, 'fsStub', { target: 'copy-wallet-roster.json', kind: 'json', data: { wallets: 'nope' } });
    call(ops, 'callLoader', { which: 'copy' }, 'copySchema');
    call(ops, 'fsStub', { target: 'copy-wallet-roster.json', kind: 'corrupt', data: '' });
    call(ops, 'callLoader', { which: 'copy' }, 'copyCorruptEmpty');
    call(ops, 'fsStub', { target: 'copy-wallet-roster.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'copy' }, 'copyEnoent');
    call(ops, 'fsStub', { target: 'copy-wallet-roster.json', kind: 'json', data: { wallets: [{ address: '0xAA' }, { address: '0xBB' }, { bad: 1 }, 'str', { address: '' }] } });
    call(ops, 'callLoader', { which: 'copy' }, 'copyOk');
    call(ops, 'fsStub', { target: 'copy-wallet-roster.json', kind: 'corrupt', data: 'not json' });
    call(ops, 'callLoader', { which: 'copy' }, 'copyCached');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // famousCopy + pathOverride + 失败重试
    call(ops, 'fsStub', { target: 'famous-copy-wallets.json', kind: 'json', data: { wallets: 'nope' } });
    call(ops, 'callLoader', { which: 'famousCopy', pathOverride: { file: 'famous-copy-wallets.json', path: '/__rostero__/famous-copy-wallets.json' } }, 'famousCopyPathOverrideSchema');
    call(ops, 'callLoader', { which: 'famousCopy' }, 'famousCopySchema');
    call(ops, 'fsStub', { target: 'famous-copy-wallets.json', kind: 'corrupt', data: '{bad}' });
    call(ops, 'callLoader', { which: 'famousCopy' }, 'famousCopyCorrupt');
    call(ops, 'fsStub', { target: 'famous-copy-wallets.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'famousCopy' }, 'famousCopyEnoent');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'famous-copy-wallets.json', kind: 'json', data: { wallets: [1, '0xAb', '', '0xCd'] } });
    call(ops, 'callLoader', { which: 'famousCopy' }, 'famousCopyOk');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // famousBehavior
    call(ops, 'fsStub', { target: 'famous-copy-wallets.json', kind: 'json', data: { wallets: ['0xAb', '0xCd'], behavior: { '0xAb': 'swing', '0xCd': 'Holder' } } });
    call(ops, 'callLoader', { which: 'famousCopy' }, 'fbFamousLoad1');
    call(ops, 'callLoader', { which: 'famousBehavior' }, 'famousBehaviorInvalidGroup');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'famous-copy-wallets.json', kind: 'json', data: { wallets: ['0xAb', '0xCd'], behavior: [] } });
    call(ops, 'callLoader', { which: 'famousBehavior' }, 'famousBehaviorSchemaArray');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'famous-copy-wallets.json', kind: 'json', data: { wallets: ['0xAb', '0xCd'], behavior: { '0xAB': 'swing', '0xCd': 'unknown', '0xXx': 'partial' } } });
    call(ops, 'callLoader', { which: 'famousCopy' }, 'fbFamousLoad2');
    call(ops, 'callLoader', { which: 'famousBehavior' }, 'famousBehaviorOk');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'famous-copy-wallets.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'famousBehavior' }, 'famousBehaviorEnoent');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // notorious
    call(ops, 'fsStub', { target: 'notorious-wallets.json', kind: 'json', data: { wallets: 'x' } });
    call(ops, 'callLoader', { which: 'notorious' }, 'notoriousSchema');
    call(ops, 'fsStub', { target: 'notorious-wallets.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'notorious' }, 'notoriousEnoent');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'notorious-wallets.json', kind: 'json', data: { wallets: [1, '0xN1', '', '0xN2'] } });
    call(ops, 'callLoader', { which: 'notorious' }, 'notoriousOk');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // smartMoney
    call(ops, 'fsStub', { target: 'smartmoney-accum.json', kind: 'json', data: {} });
    call(ops, 'callLoader', { which: 'smartMoney' }, 'smartMoneyNoSources');
    call(ops, 'fsStub', { target: 'smartmoney-accum.json', kind: 'json', data: { sources: {} } });
    call(ops, 'callLoader', { which: 'smartMoney' }, 'smartMoneyEmptySources');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'smartmoney-accum.json', kind: 'corrupt', data: 'not json' });
    call(ops, 'callLoader', { which: 'smartMoney' }, 'smartMoneyCorrupt');
    call(ops, 'fsStub', { target: 'smartmoney-accum.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'smartMoney' }, 'smartMoneyEnoent');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'smartmoney-accum.json', kind: 'json', data: { sources: { smartmoney: { '0xS1': 1, '0xS2': {}, '': 3 }, kol: { '0xK': 1 } } } });
    call(ops, 'callLoader', { which: 'smartMoney' }, 'smartMoneyOk');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // machine
    call(ops, 'fsStub', { target: 'machine-wallets.json', kind: 'json', data: { wallets: 'x' } });
    call(ops, 'callLoader', { which: 'machine' }, 'machineSchema');
    call(ops, 'fsStub', { target: 'machine-wallets.json', kind: 'corrupt', data: '{"wallets": [}' });
    call(ops, 'callLoader', { which: 'machine' }, 'machineCorrupt');
    call(ops, 'fsStub', { target: 'machine-wallets.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'machine' }, 'machineEnoent');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'machine-wallets.json', kind: 'json', data: { wallets: [1, '0xM1', ''] } });
    call(ops, 'callLoader', { which: 'machine' }, 'machineOk');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // gmgnProfiled
    call(ops, 'fsStub', { target: 'gmgn-profiled-wallets.json', kind: 'json', data: { wallets: 'x' } });
    call(ops, 'callLoader', { which: 'gmgnProfiled' }, 'gmgnProfiledSchema');
    call(ops, 'fsStub', { target: 'gmgn-profiled-wallets.json', kind: 'json', data: { wallets: ['0xStr'] } });
    call(ops, 'callLoader', { which: 'gmgnProfiled' }, 'gmgnProfiledStringsEmpty');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'gmgn-profiled-wallets.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'gmgnProfiled' }, 'gmgnProfiledEnoent');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'gmgn-profiled-wallets.json', kind: 'json', data: { wallets: [{ address: '0xG1' }, { address: '' }, { nope: 1 }, 'x'] } });
    call(ops, 'callLoader', { which: 'gmgnProfiled' }, 'gmgnProfiledOk');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // sybil
    call(ops, 'fsStub', { target: 'sybil-clusters.json', kind: 'json', data: { wallets: 'x' } });
    call(ops, 'callLoader', { which: 'sybil' }, 'sybilMainSchema');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'sybil-clusters.json', kind: 'enoent' });
    call(ops, 'fsStub', { target: 'sybil-clusters-manual.json', kind: 'corrupt', data: 'not json' });
    call(ops, 'callLoader', { which: 'sybil' }, 'sybilMainEnoentNoManualRead');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'sybil-clusters.json', kind: 'json', data: { wallets: ['0xS1'] } });
    call(ops, 'fsStub', { target: 'sybil-clusters-manual.json', kind: 'corrupt', data: 'not json' });
    call(ops, 'callLoader', { which: 'sybil' }, 'sybilManualCorrupt');
    call(ops, 'fsStubClear', {});
    call(ops, 'callLoader', { which: 'sybil' }, 'sybilRetryAfterManualError');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'sybil-clusters.json', kind: 'json', data: { wallets: ['0xS1', ''] } });
    call(ops, 'fsStub', { target: 'sybil-clusters-manual.json', kind: 'json', data: { wallets: ['0xM1', '0xS1'] } });
    call(ops, 'callLoader', { which: 'sybil' }, 'sybilMergeOk');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'sybil-clusters.json', kind: 'json', data: { wallets: ['0xS1'] } });
    call(ops, 'fsStub', { target: 'sybil-clusters-manual.json', kind: 'json', data: { wallets: 'x' } });
    call(ops, 'callLoader', { which: 'sybil' }, 'sybilManualSchema');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'sybil-clusters.json', kind: 'json', data: { wallets: ['0xS1'] } });
    call(ops, 'fsStub', { target: 'sybil-clusters-manual.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'sybil' }, 'sybilManualEnoent');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // cheatCrew
    call(ops, 'fsStub', { target: 'cheat-crew-wallets.json', kind: 'json', data: { wallets: 'x' } });
    call(ops, 'callLoader', { which: 'cheatCrew' }, 'cheatCrewSchema');
    call(ops, 'fsStub', { target: 'cheat-crew-wallets.json', kind: 'json', data: { wallets: [42] } });
    call(ops, 'callLoader', { which: 'cheatCrew' }, 'cheatCrewBadElement');
    call(ops, 'fsStub', { target: 'cheat-crew-wallets.json', kind: 'corrupt', data: '{"wallets": [1,}' });
    call(ops, 'callLoader', { which: 'cheatCrew' }, 'cheatCrewCorrupt');
    call(ops, 'fsStub', { target: 'cheat-crew-wallets.json', kind: 'enoent' });
    call(ops, 'callLoader', { which: 'cheatCrew' }, 'cheatCrewEnoent');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'cheat-crew-wallets.json', kind: 'json', data: { wallets: ['', { address: '' }] } });
    call(ops, 'callLoader', { which: 'cheatCrew' }, 'cheatCrewEmptyStrings');
    call(ops, 'resetShared', {});
    call(ops, 'fsStub', { target: 'cheat-crew-wallets.json', kind: 'json', data: { wallets: ['0xC1', { address: '0xC2', role: 'r' }] } });
    call(ops, 'callLoader', { which: 'cheatCrew' }, 'cheatCrewOk');
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});

    // _parseFamousBehaviorSection 纯函数
    call(ops, 'callParseFamousBehaviorSection', { raw: null }, 'parseNull');
    call(ops, 'callParseFamousBehaviorSection', { raw: [], rosterPath: '/__roster__/famous-copy-wallets.json' }, 'parseArraySchema');
    call(ops, 'callParseFamousBehaviorSection', { raw: { '0xAb': 'Holder' }, rosterPath: '/__roster__/famous-copy-wallets.json' }, 'parseInvalidGroup');
    call(ops, 'callParseFamousBehaviorSection', { raw: { '0xAb': 'swing', '0xCd': 'holder', '0xEf': 'unknown' }, famousWallets: ['0xab'], rosterPath: '/__roster__/famous-copy-wallets.json' }, 'parseOutOfRosterWarn');
    call(ops, 'callParseFamousBehaviorSection', { raw: { '0xAb': 'unknown' }, famousWallets: null, rosterPath: '/__roster__/famous-copy-wallets.json' }, 'parseUnknownSkip');
    call(ops, 'callParseFamousBehaviorSection', { raw: { '0xAb': 'partial' }, famousWallets: [], rosterPath: '/__roster__/famous-copy-wallets.json' }, 'parseEmptyWalletsNoFilter');

    // C. 真实 9 文件 + behavior loader（async await）
    call(ops, 'setRosterPathOverride', { dir: null });
    call(ops, 'fsStubClear', {});
    call(ops, 'resetShared', {});
    for (const [which, id] of [
        ['copy', 'realCopy'], ['famousCopy', 'realFamousCopy'], ['famousBehavior', 'realFamousBehavior'],
        ['notorious', 'realNotorious'], ['smartMoney', 'realSmartMoney'], ['machine', 'realMachine'],
        ['gmgnProfiled', 'realGmgnProfiled'], ['sybil', 'realSybil'], ['cheatCrew', 'realCheatCrew'],
    ]) {
        call(ops, 'callLoader', { which }, id);
    }
    call(ops, 'callLoader', { which: 'copy' }, 'realCopyAgain');
    call(ops, 'fsStub', { target: 'copy-wallet-roster.json', kind: 'corrupt', data: 'not json' });
    call(ops, 'callLoader', { which: 'copy' }, 'realCopyCacheAfterCorrupt');
    call(ops, 'fsStubClear', {});

    return mkDef('fa-t4d-rosters-loader-001', {
        ops,
        description: '名单 loader（async await）：9 文件真实加载（sha 见 rosterSha256）+ behavior 真实 41 键 + fresh 注入（null/空/NaN/Infinity/大写/空串/空数组）+ 每 loader schema/ENOENT/corrupt 固定 payload 文案 + pathOverride 注入路径 + 失败重试/幂等缓存（空 Set truthy 不重试、失败可重试）+ sybil main 缺不读 manual/manual 错已落主集/manual 合并 + smartmoney {} 无 sources throw vs {"sources":{}} 空集 + cheatCrew 两形状/空串/非法元素 + _parseFamousBehaviorSection 纯函数',
        notes: 'DB loaders（loadSmartBotWallets/loadSniperWallets）按 spec §10.3.3 不进 JS fixture（Rust 契约单测/config-engine 层验收）；异常文案逐字（schema 模板含注入 roster 路径 /__roster__/…；corrupt 用 Node v23.4.0 固定 payload）',
    });
}

function checkThrowMsg(v, name, msg, label) {
    if (!v || !v.$jsThrow) throw new Error(`${label}: 期望 $jsThrow 得 ${JSON.stringify(v)}`);
    assertEq(v.$jsThrow.name, name, `${label} name`);
    assertEq(v.$jsThrow.message, msg, `${label} message`);
}
function checkLoaderSet(v, expectedArr, label) {
    if (!v || v.isNull || v.kind !== 'Set') throw new Error(`${label}: 期望 Set 结果得 ${JSON.stringify(v && v.kind)}`);
    assertEq(v.size, expectedArr.length, `${label} size`);
    assertEq(v.sorted, expectedArr, `${label} sorted`);
}
function checkLoaderMapEntries(v, expectedEntries, label) {
    if (!v || v.isNull || v.kind !== 'Map') throw new Error(`${label}: 期望 Map 结果`);
    assertEq(v.size, expectedEntries.length, `${label} size`);
    assertEq(v.entries, expectedEntries, `${label} entries`);
}

function checkRostersLoader001(fx) {
    const e = fx.expect;
    assertEq(e.freshUninjected, false, 'fresh uninjected');
    assertEq(e.freshSetNull, { $jsUndefined: true }, 'freshSetNull return undefined');
    assertEq(e.freshNullA, true, 'fresh null 注入后全 fresh');
    assertEq(e.freshNullEmpty, false, 'fresh 空串 false');
    assertEq(e.freshNullNull, false, 'fresh null false');
    assertEq(e.freshMap_a, true, '0xa winrate 0 fresh');
    assertEq(e.freshMap_Aupper, true, '0XA 不在 map(小写键) → fresh');
    assertEq(e.freshMap_b, false, '0xb 0.5 not fresh');
    assertEq(e.freshMap_c, true, 'NaN→0 fresh');
    assertEq(e.freshMap_d, false, 'Infinity truthy not fresh');
    assertEq(e.freshMap_e, true, 'abc→0 fresh');
    assertEq(e.freshMap_f, true, '-0→0 fresh');
    assertEq(e.freshMap_empty, false, '空串 false');
    assertEq(e.freshMap_null, false, 'null false');
    assertEq(e.freshEmptyZ, true, '空数组注入后全 fresh');

    checkThrowMsg(e.copySchema, 'Error', '[FourMemeFA] loadCopyWalletRoster: 名单 schema 不符（/__roster__/copy-wallet-roster.json）', 'copySchema');
    checkThrowMsg(e.copyCorruptEmpty, 'SyntaxError', 'Unexpected end of JSON input', 'copyCorruptEmpty');
    checkThrowMsg(e.copyEnoent, 'Error', "ENOENT: no such file or directory, open '/__roster__/copy-wallet-roster.json'", 'copyEnoent');
    checkLoaderSet(e.copyOk, ['0xaa', '0xbb'], 'copyOk');
    checkLoaderSet(e.copyCached, ['0xaa', '0xbb'], 'copyCached');
    checkThrowMsg(e.famousCopyPathOverrideSchema, 'Error',
        '[FourMemeFA] loadFamousCopyWallets: 名单 schema 不符（/__rostero__/famous-copy-wallets.json）', 'famousCopyPathOverrideSchema');
    checkThrowMsg(e.famousCopySchema, 'Error',
        '[FourMemeFA] loadFamousCopyWallets: 名单 schema 不符（/__roster__/famous-copy-wallets.json）', 'famousCopySchema');
    checkThrowMsg(e.famousCopyCorrupt, 'SyntaxError',
        "Expected property name or '}' in JSON at position 1 (line 1 column 2)", 'famousCopyCorrupt');
    checkLoaderSet(e.famousCopyEnoent, [], 'famousCopyEnoent 空 Set');
    checkLoaderSet(e.famousCopyOk, ['0xab', '0xcd'], 'famousCopyOk');
    checkLoaderSet(e.fbFamousLoad1, ['0xab', '0xcd'], 'fbFamousLoad1');
    checkThrowMsg(e.famousBehaviorInvalidGroup, 'Error',
        '[FourMemeFA] loadFamousBehaviorGroups: 钱包 0xCd 的分组 "Holder" 不在定义里（/__roster__/famous-copy-wallets.json；已定义：scalper/swing/holder/partial/unknown）', 'famousBehaviorInvalidGroup');
    checkThrowMsg(e.famousBehaviorSchemaArray, 'Error',
        '[FourMemeFA] loadFamousBehaviorGroups: behavior 段 schema 不符（须为 {钱包: 分组id}，/__roster__/famous-copy-wallets.json）', 'famousBehaviorSchemaArray');
    checkLoaderSet(e.fbFamousLoad2, ['0xab', '0xcd'], 'fbFamousLoad2');
    checkLoaderMapEntries(e.famousBehaviorOk, [['0xab', 'swing']], 'famousBehaviorOk(unknown 跳过/名单外 warn 跳过/大小写归一小写)');
    if (!e.famousBehaviorOk.entries || e.famousBehaviorOk.entries.length !== 1) throw new Error('famousBehaviorOk entries');
    // 注：callLoader 对 Map 结果返回 {isNull,kind,size,entries}，warns 不属 loader 返回
    checkLoaderMapEntries(e.famousBehaviorEnoent, [], 'famousBehaviorEnoent 空 Map');
    checkThrowMsg(e.notoriousSchema, 'Error', '[FourMemeFA] loadNotoriousWallets: 名单 schema 不符（/__roster__/notorious-wallets.json）', 'notoriousSchema');
    checkLoaderSet(e.notoriousEnoent, [], 'notoriousEnoent');
    checkLoaderSet(e.notoriousOk, ['0xn1', '0xn2'], 'notoriousOk');
    checkThrowMsg(e.smartMoneyNoSources, 'Error', '[FourMemeFA] loadSmartMoneyWallets: 名单 schema 不符（/__roster__/smartmoney-accum.json 无 sources 段）', 'smartMoneyNoSources');
    checkLoaderSet(e.smartMoneyEmptySources, [], 'smartMoneyEmptySources 空 Set 不抛');
    checkThrowMsg(e.smartMoneyCorrupt, 'SyntaxError', "Unexpected token 'o', \"not json\" is not valid JSON", 'smartMoneyCorrupt');
    checkLoaderSet(e.smartMoneyEnoent, [], 'smartMoneyEnoent');
    checkLoaderSet(e.smartMoneyOk, ['0xs1', '0xs2'], 'smartMoneyOk(kol 不读)');
    checkThrowMsg(e.machineSchema, 'Error', '[FourMemeFA] loadMachineWallets: 名单 schema 不符（/__roster__/machine-wallets.json 无 wallets 数组）', 'machineSchema');
    checkThrowMsg(e.machineCorrupt, 'SyntaxError', "Unexpected token '}', \"{\"wallets\": [}\" is not valid JSON", 'machineCorrupt');
    checkLoaderSet(e.machineEnoent, [], 'machineEnoent');
    checkLoaderSet(e.machineOk, ['0xm1'], 'machineOk');
    checkThrowMsg(e.gmgnProfiledSchema, 'Error', '[FourMemeFA] loadGmgnProfiledWallets: 名单 schema 不符（/__roster__/gmgn-profiled-wallets.json 无 wallets 数组）', 'gmgnProfiledSchema');
    checkLoaderSet(e.gmgnProfiledStringsEmpty, [], 'gmgnProfiledStringsEmpty(对象数组形状)');
    checkLoaderSet(e.gmgnProfiledEnoent, [], 'gmgnProfiledEnoent');
    checkLoaderSet(e.gmgnProfiledOk, ['0xg1'], 'gmgnProfiledOk');
    checkThrowMsg(e.sybilMainSchema, 'Error', '[FourMemeFA] loadSybilClusters: 名单 schema 不符（/__roster__/sybil-clusters.json）', 'sybilMainSchema');
    checkLoaderSet(e.sybilMainEnoentNoManualRead, [], 'sybilMainEnoent 不读 manual');
    checkThrowMsg(e.sybilManualCorrupt, 'SyntaxError', "Unexpected token 'o', \"not json\" is not valid JSON", 'sybilManualCorrupt');
    checkLoaderSet(e.sybilRetryAfterManualError, ['0xs1'], 'sybilRetryAfterManualError 主集已落幂等');
    checkLoaderSet(e.sybilMergeOk, ['0xm1', '0xs1'], 'sybilMergeOk 主+manual 合并');
    checkThrowMsg(e.sybilManualSchema, 'Error', '[FourMemeFA] loadSybilClusters: manual 名单 schema 不符（/__roster__/sybil-clusters-manual.json）', 'sybilManualSchema');
    checkLoaderSet(e.sybilManualEnoent, ['0xs1'], 'sybilManualEnoent 忽略');
    checkThrowMsg(e.cheatCrewSchema, 'Error', '[FourMemeFA] loadCheatCrewWallets: 名单 schema 不符（/__roster__/cheat-crew-wallets.json）', 'cheatCrewSchema');
    checkThrowMsg(e.cheatCrewBadElement, 'Error', '[FourMemeFA] loadCheatCrewWallets: 名单元素形状非法（42，须 string 或 {address, role}）', 'cheatCrewBadElement');
    checkThrowMsg(e.cheatCrewCorrupt, 'SyntaxError', "Unexpected token '}', \"{\"wallets\": [1,}\" is not valid JSON", 'cheatCrewCorrupt');
    checkLoaderSet(e.cheatCrewEnoent, [], 'cheatCrewEnoent');
    checkLoaderSet(e.cheatCrewEmptyStrings, [''], 'cheatCrewEmptyStrings 空串接受');
    checkLoaderSet(e.cheatCrewOk, ['0xc1', '0xc2'], 'cheatCrewOk');

    // _parseFamousBehaviorSection
    assertEq(e.parseNull, { entries: [], warns: [] }, 'parseNull');
    checkThrowMsg(e.parseArraySchema, 'Error',
        '[FourMemeFA] loadFamousBehaviorGroups: behavior 段 schema 不符（须为 {钱包: 分组id}，/__roster__/famous-copy-wallets.json）', 'parseArraySchema');
    checkThrowMsg(e.parseInvalidGroup, 'Error',
        '[FourMemeFA] loadFamousBehaviorGroups: 钱包 0xAb 的分组 "Holder" 不在定义里（/__roster__/famous-copy-wallets.json；已定义：scalper/swing/holder/partial/unknown）', 'parseInvalidGroup');
    assertEq(e.parseOutOfRosterWarn.entries, [['0xab', 'swing']], 'parseOutOfRosterWarn entries');
    assertEq(e.parseOutOfRosterWarn.warns, ['famous 行为分组：behavior 段里的 0xcd 不在名单 wallets 里（忽略）'], 'parseOutOfRosterWarn warns');
    assertEq(e.parseUnknownSkip, { entries: [], warns: [] }, 'parseUnknownSkip');
    assertEq(e.parseEmptyWalletsNoFilter, { entries: [['0xab', 'partial']], warns: [] }, 'parseEmptyWalletsNoFilter');

    // 真实文件 loader 内容与磁盘文件独立解析一致
    const rd = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', f), 'utf8'));
    const uniqSorted = (arr) => [...new Set(arr)].sort();
    const copyRaw = rd('copy-wallet-roster.json');
    checkLoaderSet(e.realCopy, uniqSorted(copyRaw.wallets.filter((w) => w && typeof w.address === 'string' && w.address).map((w) => w.address.toLowerCase())), 'realCopy');
    assertEq(e.realCopy.size, 351, 'realCopy size 351');
    const famousRaw = rd('famous-copy-wallets.json');
    checkLoaderSet(e.realFamousCopy, uniqSorted(famousRaw.wallets.filter((w) => typeof w === 'string' && w).map((w) => w.toLowerCase())), 'realFamousCopy');
    assertEq(e.realFamousCopy.size, 51, 'realFamousCopy size 51');
    const expBehavior = [];
    for (const [addr, g] of Object.entries(famousRaw.behavior || {})) {
        if (g === 'unknown') continue;
        expBehavior.push([String(addr).toLowerCase(), g]);
    }
    checkLoaderMapEntries(e.realFamousBehavior, expBehavior, 'realFamousBehavior');
    assertEq(e.realFamousBehavior.size, 41, 'realFamousBehavior size 41');
    const notoRaw = rd('notorious-wallets.json');
    checkLoaderSet(e.realNotorious, uniqSorted(notoRaw.wallets.filter((w) => typeof w === 'string' && w).map((w) => w.toLowerCase())), 'realNotorious');
    assertEq(e.realNotorious.size, 5, 'realNotorious size 5');
    const smRaw = rd('smartmoney-accum.json');
    checkLoaderSet(e.realSmartMoney, uniqSorted(Object.keys(smRaw.sources.smartmoney || {}).filter((w) => typeof w === 'string' && w).map((w) => w.toLowerCase())), 'realSmartMoney');
    assertEq(e.realSmartMoney.size, 213, 'realSmartMoney size 213');
    const machRaw = rd('machine-wallets.json');
    checkLoaderSet(e.realMachine, uniqSorted(machRaw.wallets.filter((w) => typeof w === 'string' && w).map((w) => w.toLowerCase())), 'realMachine');
    assertEq(e.realMachine.size, 1734, 'realMachine size 1734');
    const gmgnRaw = rd('gmgn-profiled-wallets.json');
    checkLoaderSet(e.realGmgnProfiled, uniqSorted(gmgnRaw.wallets.filter((w) => w && typeof w.address === 'string' && w.address).map((w) => w.address.toLowerCase())), 'realGmgnProfiled');
    assertEq(e.realGmgnProfiled.size, gmgnRaw.wallets.filter((w) => w && typeof w.address === 'string' && w.address).length, 'realGmgnProfiled size 与文件一致');
    const sybRaw = rd('sybil-clusters.json');
    const manRaw = rd('sybil-clusters-manual.json');
    const sybExp = uniqSorted([
        ...sybRaw.wallets.filter((w) => typeof w === 'string' && w).map((w) => w.toLowerCase()),
        ...manRaw.wallets.filter((w) => typeof w === 'string' && w).map((w) => w.toLowerCase()),
    ]);
    checkLoaderSet(e.realSybil, sybExp, 'realSybil');
    assertEq(e.realSybil.size, 831, 'realSybil size 831（含 daily 2026-12-25 roster 更新）');
    const ccRaw = rd('cheat-crew-wallets.json');
    const ccExp = uniqSorted(ccRaw.wallets.map((w) => (typeof w === 'string' ? w : w.address).toLowerCase()));
    checkLoaderSet(e.realCheatCrew, ccExp, 'realCheatCrew');
    assertEq(e.realCheatCrew.size, 6, 'realCheatCrew size 6');
    assertEq(e.realCopyAgain, e.realCopy, 'realCopyAgain 幂等');
    assertEq(e.realCopyCacheAfterCorrupt, e.realCopy, 'realCopyCacheAfterCorrupt 缓存不重读');
}

// ───────────────────────── 8. fa-t4d-rosters-filter-001 ─────────────────────────

function buildRostersFilter001() {
    const ops = [];
    const E1_ROSTERS = {
        famousCopy: ['0xw1', '0xw2'],
        famousBehavior: { '0xw1': 'swing', '0xw2': 'scalper' },
        notorious: ['0xw2'],
        smartMoney: ['0xw1'],
        copy: ['0xw1', '0xw3'],
        sybil: ['0xw1', '0xw3'],
        cheatCrew: ['0xw4'],
        gmgnProfiled: ['0xw1'],
        machine: ['0xw1'],
        smartBot: ['0xw1', '0xw2'],
        sniper: ['0xw1', '0xw2'],
    };
    setRosters(ops, E1_ROSTERS);
    reg(ops, '0xe1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'E1' });
    pt(ops, '0xe1', { sender_address: '0xw2', bnb_amount: 0.2, token_amount: 20e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xe1', { sender_address: '0xw3', bnb_amount: 0.15, token_amount: 25e6, block_number: 2, timestamp: T0 + 1500, log_index: 1 });
    pt(ops, '0xe1', { sender_address: '0xw1', trader_address: ROUTER, bnb_amount: 0.5, token_amount: 30e6, block_number: 3, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xe1', { sender_address: '0xw4', bnb_amount: 0.1, token_amount: 15e6, block_number: 4, timestamp: T0 + 2500, log_index: 1 });
    pt(ops, '0xe1', { sender_address: '0xw5', bnb_amount: 0.12, token_amount: 10e6, block_number: 5, timestamp: T0 + 4500, log_index: 1 });
    pt(ops, '0xe1', { trade_type: 'sell', sender_address: '0xwSell', bnb_amount: 0.05, token_amount: 5e6, block_number: 6, timestamp: T0 + 4800, log_index: 1 });
    pt(ops, '0xe1', { trade_type: 'sell', sender_address: '0xw5', bnb_amount: 0.05, token_amount: 10e6, block_number: 7, timestamp: T0 + 5000, log_index: 1 });
    pt(ops, '0xe1', { sender_address: null, trader_address: null, bnb_amount: 2.0, token_amount: 50e6, block_number: 8, timestamp: T0 + 5500, log_index: 1 });
    patchSweep(ops, '0xe1', {
        maxWallets: new Set([]),
        walletsAll: [[1, ['0xw2']], [2, ['0xw3']], [3, ['0xw1']], [4, ['0xw4']], [5, ['0xw5']], [8, []]],
        bnbAll: [[1, 0.5], [2, 0.2], [3, 0.15], [4, 0.1], [5, 0.12], [8, 2.0]],
    });
    build(ops, '0xe1', T0 + 9500, 'e1');
    state(ops, '0xe1', ['_circTokens', 'totalBuyBnb', 'holderCount', '_walletNetTokens', '_famousNearLaunchBuys', '_famousLaunchZoneBuyBnb'], 'e1State');
    // 清空全部名单后读门 vs 状态驱动（P13）
    clearAllRosters(ops);
    build(ops, '0xe1', T0 + 9500, 'e1After');

    // null / 空 Set / 无命中
    reg(ops, '0xempty', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EM' });
    pt(ops, '0xempty', { sender_address: '0xw1', bnb_amount: 0.5, token_amount: 10e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xempty');
    // 名单独占测试 token：先全 null → 空 Set → 无命中 Set
    build(ops, '0xempty', T0 + 5000, 'rostersNull');
    for (const k of Object.keys(ROSTER_OP)) {
        if (k === 'famousBehavior') setRoster(ops, k, {});
        else setRoster(ops, k, []);
    }
    build(ops, '0xempty', T0 + 5000, 'rostersEmpty');
    for (const k of Object.keys(ROSTER_OP)) {
        if (k === 'famousBehavior') setRoster(ops, k, { '0xnotany': 'swing' });
        else setRoster(ops, k, ['0xnotany']);
    }
    build(ops, '0xempty', T0 + 5000, 'rostersNoHit');
    clearAllRosters(ops);
    // 无买家 token → gmgnProfiledBuyerPct null
    reg(ops, '0xnobuyers', { createdAtMs: T0, totalSupply: 1e9, symbol: 'NB' });
    setRoster(ops, 'gmgnProfiled', ['0xg1']);
    patchSweepEmpty(ops, '0xnobuyers');
    build(ops, '0xnobuyers', T0 + 5000, 'nobuyers');
    setRoster(ops, 'gmgnProfiled', null);

    // P18 精准名单值
    // copy FLY：5×10M + bf00 25M + mirror 22M + outsider 25M，copy={bf00} → 25/122×100
    reg(ops, '0xfly', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FLY' });
    const flyW = ['0xret1', '0xret2', '0xret3', '0xret4', '0xret5', '0xbf00', '0xmirror', '0xoutsider'];
    const flyTok = [10e6, 10e6, 10e6, 10e6, 10e6, 25e6, 22e6, 25e6];
    flyW.forEach((w, i) => pt(ops, '0xfly', { sender_address: w, bnb_amount: 0.1, token_amount: flyTok[i], block_number: 10 + i, timestamp: T0 + 1000 + i, log_index: 1 }));
    patchSweepEmpty(ops, '0xfly');
    setRoster(ops, 'copy', ['0xbf00']);
    build(ops, '0xfly', T0 + 5000, 'fly');

    // sybil 乌龟：10×5M + 4×20M = 130M；簇 4×20M → 80/130 → 61.5
    reg(ops, '0xturtle', { createdAtMs: T0, totalSupply: 1e9, symbol: 'TUR' });
    const turW = [];
    for (let i = 0; i < 10; i++) turW.push([`0xsmall${i}`, 5e6]);
    for (let i = 0; i < 4; i++) turW.push([`0xbig${i}`, 20e6]);
    turW.forEach(([w, t], i) => pt(ops, '0xturtle', { sender_address: w, bnb_amount: 0.1, token_amount: t, block_number: 10 + i, timestamp: T0 + 1000 + i, log_index: 1 }));
    patchSweepEmpty(ops, '0xturtle');
    setRoster(ops, 'sybil', ['0xbig0', '0xbig1', '0xbig2', '0xbig3']);
    build(ops, '0xturtle', T0 + 5000, 'turtle');

    // notorious 50/50 与 75/30
    reg(ops, '0xnot1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'N1' });
    pt(ops, '0xnot1', { sender_address: '0xn1', bnb_amount: 0.1, token_amount: 300e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xnot1', { sender_address: '0xn2', bnb_amount: 0.1, token_amount: 200e6, block_number: 2, timestamp: T0 + 1001, log_index: 1 });
    pt(ops, '0xnot1', { sender_address: '0xwx', bnb_amount: 0.1, token_amount: 500e6, block_number: 3, timestamp: T0 + 1002, log_index: 1 });
    patchSweepEmpty(ops, '0xnot1');
    setRoster(ops, 'notorious', ['0xn1', '0xn2']);
    build(ops, '0xnot1', T0 + 5000, 'not1');
    reg(ops, '0xnot2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'N2' });
    pt(ops, '0xnot2', { sender_address: '0xn1', bnb_amount: 0.1, token_amount: 300e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xnot2', { sender_address: '0xwx', bnb_amount: 0.1, token_amount: 100e6, block_number: 2, timestamp: T0 + 1001, log_index: 1 });
    patchSweepEmpty(ops, '0xnot2');
    setRoster(ops, 'notorious', ['0xn1']);
    build(ops, '0xnot2', T0 + 5000, 'not2');

    // cheatCrew 0.296+0.2491+0.0592=0.6043 / 3
    reg(ops, '0xcc', { createdAtMs: T0, totalSupply: 1e9, symbol: 'CC' });
    const ccW = [['0xcc1', 0.296], ['0xcc2', 0.2491], ['0xcc3', 0.0592]];
    ccW.forEach(([w, b], i) => pt(ops, '0xcc', { sender_address: w, bnb_amount: b, token_amount: 1e6, block_number: 1 + i, timestamp: T0 + 1000 + i, log_index: 1 }));
    patchSweepEmpty(ops, '0xcc');
    setRoster(ops, 'cheatCrew', ['0xcc1', '0xcc2', '0xcc3']);
    build(ops, '0xcc', T0 + 5000, 'cc');

    // gmgnUser P20：A 直连 100、B 路由 50 → 33.33；B 清仓 → 0；A 清仓 → 0；fallback 25 → 20%
    reg(ops, '0xgu', { createdAtMs: T0, totalSupply: 1e9, symbol: 'GU' });
    pt(ops, '0xgu', { sender_address: '0xA', bnb_amount: 0.1, token_amount: 100, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xgu', { sender_address: '0xB', trader_address: ROUTER, bnb_amount: 0.05, token_amount: 50, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xgu');
    build(ops, '0xgu', T0 + 5000, 'gu1');
    pt(ops, '0xgu', { trade_type: 'sell', sender_address: '0xB', bnb_amount: 0.05, token_amount: 50, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    build(ops, '0xgu', T0 + 5000, 'gu2');
    pt(ops, '0xgu', { trade_type: 'sell', sender_address: '0xA', bnb_amount: 0.1, token_amount: 100, block_number: 4, timestamp: T0 + 4000, log_index: 1 });
    build(ops, '0xgu', T0 + 5000, 'gu3');
    reg(ops, '0xgu2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'GU2' });
    pt(ops, '0xgu2', { sender_address: '0xA', bnb_amount: 0.1, token_amount: 100, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xgu2', { sender_address: null, trader_address: ROUTER, bnb_amount: 0.025, token_amount: 25, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xgu2');
    build(ops, '0xgu2', T0 + 5000, 'guFallback');
    pt(ops, '0xgu2', { trade_type: 'sell', sender_address: '0xA', bnb_amount: 0.1, token_amount: 100, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    build(ops, '0xgu2', T0 + 5000, 'guFallback2');

    // gmgnProfiled 1→50→66.67
    reg(ops, '0xgp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'GP' });
    setRoster(ops, 'gmgnProfiled', ['0xp1', '0xp2']);
    pt(ops, '0xgp', { sender_address: '0xp1', bnb_amount: 0.1, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xgp');
    build(ops, '0xgp', T0 + 5000, 'gp1');
    pt(ops, '0xgp', { sender_address: '0xother', bnb_amount: 0.1, token_amount: 1e6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    build(ops, '0xgp', T0 + 5000, 'gp2');
    pt(ops, '0xgp', { sender_address: '0xp2', bnb_amount: 0.1, token_amount: 1e6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    build(ops, '0xgp', T0 + 5000, 'gp3');

    // exNotorious 写时快照
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xf1', '0xf2']);
    setRoster(ops, 'notorious', ['0xf2']);
    reg(ops, '0xexnot', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EX' });
    pt(ops, '0xexnot', { sender_address: '0xf2', bnb_amount: 0.1, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xexnot', { sender_address: '0xf1', bnb_amount: 0.1, token_amount: 1e6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xexnot');
    build(ops, '0xexnot', T0 + 5000, 'exnotBefore');
    setRoster(ops, 'notorious', null);
    build(ops, '0xexnot', T0 + 5000, 'exnotCleared');
    pt(ops, '0xexnot', { sender_address: '0xf2', bnb_amount: 0.1, token_amount: 1e6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    build(ops, '0xexnot', T0 + 5000, 'exnotAfterBuy');
    setRoster(ops, 'notorious', ['0xf1']);
    build(ops, '0xexnot', T0 + 5000, 'exnotRosterChanged');
    return mkDef('fa-t4d-rosters-filter-001', {
        ops,
        description: '名单读门 vs 状态驱动：E1 全名单基线（§8.2 关键值：famousHold 55.56/follow 2/early 65.42/groups/smartBigPos 100×1/notorious 14.81×2/cheatCrew .1×1/sybil 40.7/buyVolEx 2.42/gmgnUser 33.33/gmgnProfiled 20/sniper 55.555/smartBot 2/firstBigBuyer 100/sweep 0×1×0.15）→ 清空名单后 P13 映射（读门归 0/null，状态驱动残留）+ null/空 Set/无命中 + 无买家 gmgnProfiled null + P18 精确值（copy FLY 20.491803…/sybil 61.5/notorious 50×50 与 75×30/cheatCrew 0.6043×3/gmgnUser 33.33/fallback 20%/gmgnProfiled 50 与 66.67）+ exNotorious 写时快照',
        t4ePatched: true,
    });
}

function checkRostersFilter001(fx) {
    const e1 = getFactorSnap(fx, 'e1');
    assertHasT4DKeys(e1, 'e1');
    assertClose(e1.top1HolderCircPct, 22.22222222222222, 'e1 top1Circ');
    assertClose(e1.top1HolderSupplyPct, 3, 'e1 top1Supply');
    assertClose(e1.top2HolderCircPct, 40.74074074074074, 'e1 top2Circ');
    assertClose(e1.top2HolderSupplyPct, 5.5, 'e1 top2Supply');
    assertClose(e1.top3HolderShare, 0.075, 'e1 top3');
    assertClose(e1.top5HolderShare, 0.09, 'e1 top5');
    assertEq(e1.maxBlockBuyCircPct, 0, 'e1 maxBlockBuyCircPct 空块 quirk 0');
    assertEq(e1.maxBlockBuyWallets, 1, 'e1 maxBlockBuyWallets 1');
    assertEq(e1.postSweepMedBlockBuyBnb, 0.15, 'e1 postSweep 0.15');
    assertEq(e1.bigHolderPresent, 0, 'e1 bhPresent');
    assertEq(e1.bigHolderTotal, 0, 'e1 bhTotal');
    assertClose(e1.counterpartyOverlapRate, 1 / 6, 'e1 cpRate');
    assertClose(e1.counterpartyOverlapVolume, 0.14529914529914528, 'e1 cpVol');
    assertClose(e1.sniperHolderShare, 55.55555555555556, 'e1 sniper');
    assertEq(e1.smartBotCount, 2, 'e1 smartBot');
    assertEq(e1.gmgnUserPct, 33.33, 'e1 gmgnUser');
    assertEq(e1.gmgnProfiledBuyerPct, 20, 'e1 gmgnProfiled');
    assertClose(e1.maxCopyWalletHolderCircPct, 22.22222222222222, 'e1 maxCopy');
    assertEq(e1.famousBuySharePct, 22.8, 'e1 famousBuyShare');
    assertClose(e1.famousCopyWalletCircPct, 22.22222222222222, 'e1 famousCopyCirc');
    assertClose(e1.famousCopyWalletSupplyPct, 3, 'e1 famousCopySupply');
    assertEq(e1.famousEarlyBuySharePct, 65.42, 'e1 famousEarly');
    assertEq(e1.famousFollowSlotMaxWallets, 2, 'e1 famousFollow');
    assertEq(e1.famousHoldSharePct, 55.56, 'e1 famousHoldShare');
    assertClose(e1.famousLifetimeBuyBnb, 0.7, 'e1 famousLifetimeBnb');
    assertEq(e1.famousLifetimeBuyN, 2, 'e1 famousLifetimeN');
    assertEq(e1.famousParticipantWallets, 1, 'e1 famousParticipant');
    assertEq(e1.recentFamousSellBnb, 0, 'e1 recentFamousSell');
    assertEq(e1.famousSellPendingSec, null, 'e1 pend null');
    assertEq(e1.sinceLastFamousAnyBuySec, 7.5, 'e1 sinceFamousAny');
    assertEq(e1.sinceLastFamousBigBuySec, 7.5, 'e1 sinceFamousBig');
    assertEq(e1.famousScalperBuyN, 1, 'e1 scalperBuyN');
    assertClose(e1.famousScalperBuyBnb, 0.2, 'e1 scalperBuyBnb');
    assertEq(e1.famousScalperHoldSharePct, 22.22, 'e1 scalperHold');
    assertEq(e1.famousScalperSinceBuySec, 8.5, 'e1 scalperSince');
    assertEq(e1.famousSwingBuyN, 1, 'e1 swingBuyN');
    assertClose(e1.famousSwingBuyBnb, 0.5, 'e1 swingBuyBnb');
    assertEq(e1.famousSwingHoldSharePct, 33.33, 'e1 swingHold');
    assertEq(e1.famousSwingSinceBuySec, 7.5, 'e1 swingSince');
    assertEq(e1.famousHolderBuyN, 0, 'e1 holderBuyN');
    assertEq(e1.famousPartialBuyN, 0, 'e1 partialBuyN');
    assertEq(e1.smartBigPosRemainPct, 100, 'e1 smartBigPosRemain');
    assertEq(e1.smartBigPosWallets, 1, 'e1 smartBigPosWallets');
    assertClose(e1.smartCopyWalletCircPct, 22.22222222222222, 'e1 smartCopy');
    assertEq(e1.smartLifetimeBuyN, 1, 'e1 smartLifetime');
    assertEq(e1.sinceLastSmartAnyBuySec, 7.5, 'e1 sinceSmartAny');
    assertEq(e1.sinceLastSmartBigBuySec, 7.5, 'e1 sinceSmartBig');
    assertEq(e1.recentSmartSellBnb, 0, 'e1 recentSmartSell');
    assertClose(e1.notoriousWalletCircPct, 14.814814814814813, 'e1 notoriousCirc');
    assertClose(e1.notoriousWalletSupplyPct, 2, 'e1 notoriousSupply');
    assertEq(e1.cheatCrewBuyBnb, 0.1, 'e1 cheatCrewBnb');
    assertEq(e1.cheatCrewWallets, 1, 'e1 cheatCrewWallets');
    assertEq(e1.sybilClusterHolderCircPct, 40.7, 'e1 sybil');
    assertClose(e1.buyVolumeBnbExSybil, 2.42, 'e1 buyVolExSybil');
    assertEq(e1.devHoldSupplyPct, 0, 'e1 devHold');
    assertEq(e1.devSelfBuySupplyPct, 0, 'e1 devSelf');
    assertEq(e1.dumpingBuyerMaxBuyBnb, 0, 'e1 dumpMax');
    assertEq(e1.dumpingBuyerLastSellSec, null, 'e1 dumpSec');
    assertEq(e1.firstBigBuyerHoldPct, 100, 'e1 firstBigBuyer');
    assertEq(e1.machineNetBuy180, 0.5, 'e1 machineNet');
    assertEq(e1.smartInflowReady, 0, 'e1 inflowReady');
    assertEq(e1.bigBuyersCount, 2, 'e1 bigBuyersCount');
    assertEq(e1.bigBuyersHeldDust, 2, 'e1 bigBuyersHeld');
    const es = fx.expect.e1State;
    assertEq(es._circTokens, 135000000, 'e1 circTokens');
    assertEq(es.totalBuyBnb, 3.07, 'e1 totalBuyBnb');
    assertEq(es.holderCount, 4, 'e1 holderCount');

    const ea = getFactorSnap(fx, 'e1After');
    // P13：清空名单后读门归 0/null，状态驱动保持
    assertEq(ea.smartBotCount, 2, 'after smartBotCount 保持');
    assertEq(ea.sniperHolderShare, null, 'after sniper null');
    assertEq(ea.maxCopyWalletHolderCircPct, null, 'after maxCopy null');
    assertEq(ea.famousCopyWalletCircPct, 0, 'after famousCopyCirc 0');
    assertEq(ea.famousCopyWalletSupplyPct, 0, 'after famousCopySupply 0');
    assertEq(ea.famousBuySharePct, 0, 'after famousBuyShare 0');
    assertEq(ea.famousHoldSharePct, 0, 'after famousHoldShare 0');
    assertEq(ea.famousEarlyBuySharePct, 65.42, 'after famousEarly 残留');
    assertEq(ea.famousFollowSlotMaxWallets, 2, 'after famousFollow 残留');
    assertEq(ea.famousLifetimeBuyN, 2, 'after famousLifetimeN 残留');
    assertEq(ea.famousSellPendingSec, null, 'after pend');
    assertEq(ea.famousScalperBuyN, 1, 'after scalperBuyN 残留');
    assertClose(ea.famousLifetimeBuyBnb, 0.7, 'after lifetimeBnb 残留');
    assertEq(ea.famousParticipantWallets, 1, 'after participant 残留');
    assertClose(ea.notoriousWalletCircPct, 0, 'after notoriousCirc 0');
    assertClose(ea.notoriousWalletSupplyPct, 0, 'after notoriousSupply 0');
    assertEq(ea.cheatCrewBuyBnb, 0, 'after cheatCrewBnb 0');
    assertEq(ea.cheatCrewWallets, 0, 'after cheatCrewWallets 0');
    assertClose(ea.smartCopyWalletCircPct, 0, 'after smartCopy 0');
    assertEq(ea.smartBigPosRemainPct, null, 'after smartBigPosRemain null');
    assertEq(ea.smartBigPosWallets, 0, 'after smartBigPosWallets 0');
    assertEq(ea.smartLifetimeBuyN, 1, 'after smartLifetime 残留');
    assertEq(ea.sinceLastSmartAnyBuySec, 7.5, 'after sinceSmartAny 残留');
    assertEq(ea.recentSmartSellBnb, 0, 'after recentSmartSell');
    assertEq(ea.machineNetBuy180, 0.5, 'after machineNet 残留');
    assertEq(ea.gmgnProfiledBuyerPct, 20, 'after gmgnProfiled 残留');
    assertEq(ea.sybilClusterHolderCircPct, 0, 'after sybil 0');
    assertClose(ea.buyVolumeBnbExSybil, 3.07, 'after buyVolEx 回退 totalBuy');
    assertEq(ea.holdersExSybil, 4, 'after holdersExSybil 回 holderCount');

    const rn = getFactorSnap(fx, 'rostersNull');
    assertEq(rn.maxCopyWalletHolderCircPct, null, 'rostersNull maxCopy null');
    assertEq(rn.sniperHolderShare, null, 'rostersNull sniper null');
    assertEq(rn.famousCopyWalletCircPct, 0, 'rostersNull famousCopyCirc 0');
    assertEq(rn.notoriousWalletCircPct, 0, 'rostersNull notoriousCirc 0');
    assertEq(rn.notoriousWalletSupplyPct, 0, 'rostersNull notoriousSupply 0');
    assertEq(rn.cheatCrewBuyBnb, 0, 'rostersNull cheatCrew 0');
    assertEq(rn.sybilClusterHolderCircPct, 0, 'rostersNull sybil 0');
    assertClose(rn.buyVolumeBnbExSybil, 0.5, 'rostersNull buyVolEx 原值');
    assertEq(rn.smartBigPosRemainPct, null, 'rostersNull smartBigPosRemain null');
    assertEq(rn.smartBigPosWallets, 0, 'rostersNull smartBigPosWallets 0');
    assertEq(rn.gmgnProfiledBuyerPct, 0, 'rostersNull gmgnProfiled 0');
    const re = getFactorSnap(fx, 'rostersEmpty');
    assertEq(re.maxCopyWalletHolderCircPct, 0, 'rostersEmpty maxCopy 0');
    assertEq(re.sniperHolderShare, 0, 'rostersEmpty sniper 0');
    assertEq(re.famousCopyWalletCircPct, 0, 'rostersEmpty famousCopyCirc 0');
    assertEq(re.smartBigPosRemainPct, null, 'rostersEmpty smartBigPos null');
    const rnh = getFactorSnap(fx, 'rostersNoHit');
    assertEq(rnh.maxCopyWalletHolderCircPct, 0, 'rostersNoHit maxCopy 0');
    assertEq(rnh.sniperHolderShare, 0, 'rostersNoHit sniper 0');
    assertEq(rnh.notoriousWalletCircPct, 0, 'rostersNoHit notoriousCirc 0');
    assertEq(getFactorSnap(fx, 'nobuyers').gmgnProfiledBuyerPct, null, 'nobuyers gmgnProfiled null');

    assertClose(getFactorSnap(fx, 'fly').maxCopyWalletHolderCircPct, 20.491803278688526, 'fly maxCopy');
    assertEq(getFactorSnap(fx, 'turtle').sybilClusterHolderCircPct, 61.5, 'turtle sybil 61.5');
    assertClose(getFactorSnap(fx, 'not1').notoriousWalletCircPct, 50, 'not1 circ 50');
    assertClose(getFactorSnap(fx, 'not1').notoriousWalletSupplyPct, 50, 'not1 supply 50');
    assertClose(getFactorSnap(fx, 'not2').notoriousWalletCircPct, 75, 'not2 circ 75');
    assertClose(getFactorSnap(fx, 'not2').notoriousWalletSupplyPct, 30, 'not2 supply 30');
    assertEq(getFactorSnap(fx, 'cc').cheatCrewBuyBnb, 0.6043, 'cc bnb 0.6043');
    assertEq(getFactorSnap(fx, 'cc').cheatCrewWallets, 3, 'cc wallets 3');
    assertEq(getFactorSnap(fx, 'gu1').gmgnUserPct, 33.33, 'gu1 33.33');
    assertEq(getFactorSnap(fx, 'gu2').gmgnUserPct, 0, 'gu2 0');
    assertEq(getFactorSnap(fx, 'gu3').gmgnUserPct, 0, 'gu3 0');
    assertEq(getFactorSnap(fx, 'guFallback').gmgnUserPct, 20, 'guFallback 20');
    assertEq(getFactorSnap(fx, 'guFallback2').gmgnUserPct, 100, 'guFallback2 100');
    assertEq(getFactorSnap(fx, 'gp1').gmgnProfiledBuyerPct, 100, 'gp1 100');
    assertEq(getFactorSnap(fx, 'gp2').gmgnProfiledBuyerPct, 50, 'gp2 50');
    assertEq(getFactorSnap(fx, 'gp3').gmgnProfiledBuyerPct, 66.67, 'gp3 66.67');

    assertEq(getFactorSnap(fx, 'exnotBefore').famousParticipantWallets, 1, 'exnotBefore 1');
    assertEq(getFactorSnap(fx, 'exnotCleared').famousParticipantWallets, 1, 'exnotCleared 1(状态残留)');
    assertEq(getFactorSnap(fx, 'exnotAfterBuy').famousParticipantWallets, 2, 'exnotAfterBuy 2');
    assertEq(getFactorSnap(fx, 'exnotRosterChanged').famousParticipantWallets, 2, 'exnotRosterChanged 2(不回溯)');
}

// ───────────────────────── 9. fa-t4d-famous-001 ─────────────────────────

function buildFamous001() {
    const ops = [];
    const F = '0xf1';
    setRoster(ops, 'famousCopy', [F]);
    setRoster(ops, 'famousBehavior', { [F]: 'swing' });

    // P19 near/zone 边界（fourmeme 常量 FM，单买 0.1；curVs 10/10.01/40/40.01/60/60.01）
    const cases = [
        ['near10', 1.1, 'buy'], ['near1001', 1.1001, 'buy'], ['near40', 1.4, 'buy'],
        ['near4001', 1.4001, 'buy'], ['near60', 1.6, 'buy'], ['near6001', 1.6001, 'buy'],
        ['zoneSell4001', 1.4001, 'sell'],
    ];
    for (const [tag, factor, side] of cases) {
        const tok = `0x${tag}`;
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: tag });
        pt(ops, tok, { trade_type: side, sender_address: F, bnb_amount: 0.1, token_amount: 1e6, price_bnb: FM * factor, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
        patchSweepEmpty(ops, tok);
        state(ops, tok, ['_famousNearLaunchBuys', '_famousNearLaunchBuyBnb', '_famousLaunchZoneBuyBnb', '_famousLaunchZoneSellBnb'], `st_${tag}`);
    }
    // helper bnb=0 边界（near 计次不加额；zone bnb=0 不计数）
    call(ops, 'callCountFamousNearLaunchBuy', { token: '0xnear1001', priceBnb: FM * 1.4, bnbAmount: 0 }, undefined);
    call(ops, 'callNoteFamousLaunchZoneFlow', { token: '0xnear1001', priceBnb: FM * 1.4, isBuy: true, bnbAmount: 0 }, undefined);
    state(ops, '0xnear1001', ['_famousNearLaunchBuys', '_famousNearLaunchBuyBnb', '_famousLaunchZoneBuyBnb', '_famousLaunchZoneSellBnb'], 'stNearZeroBnb');
    call(ops, 'callNoteFamousLaunchZoneFlow', { token: '0xnear1001', priceBnb: 0, isBuy: true, bnbAmount: 0.1 }, undefined);
    call(ops, 'callNoteFamousLaunchZoneFlow', { token: '0xnear1001', priceBnb: FM * 1.4, isBuy: false, bnbAmount: 0 }, undefined);
    state(ops, '0xnear1001', ['_famousNearLaunchBuys', '_famousNearLaunchBuyBnb', '_famousLaunchZoneBuyBnb', '_famousLaunchZoneSellBnb'], 'stNearGuards');

    // famous flow helper 边界
    reg(ops, '0xflow', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FL' });
    const fl = (fields) => call(ops, 'callNoteFamousFlow', Object.assign({ token: '0xflow' }, fields), undefined);
    fl({ isBuy: true, bnbAmount: 0.05, ts: T0 + 1000 });
    state(ops, '0xflow', ['_famousAnyBuyLastAt', '_famousBigBuyLastAt', '_famousSellPendAt', '_famousSellEvents'], 'fl1');
    fl({ isBuy: true, bnbAmount: 0.09, ts: T0 + 2000 });
    fl({ isBuy: true, bnbAmount: 0.05, ts: T0 + 1500 }); // 旧 ts 不回拨
    state(ops, '0xflow', ['_famousAnyBuyLastAt', '_famousBigBuyLastAt', '_famousSellPendAt', '_famousSellEvents'], 'fl2');
    fl({ isBuy: false, bnbAmount: 0, ts: T0 + 3000 }); // 设 pend 不 push
    fl({ isBuy: false, bnbAmount: 0.1, ts: T0 + 4000 });
    fl({ isBuy: false, bnbAmount: 0.2, ts: T0 + 3500 }); // pend 单调不回拨；events push
    fl({ isBuy: false, bnbAmount: 0.1, ts: T0 + 5000 });
    state(ops, '0xflow', ['_famousAnyBuyLastAt', '_famousBigBuyLastAt', '_famousSellPendAt', '_famousSellEvents'], 'fl3');
    fl({ isBuy: true, bnbAmount: 0.05, ts: T0 + 5000 }); // ts===pend 清除
    state(ops, '0xflow', ['_famousAnyBuyLastAt', '_famousBigBuyLastAt', '_famousSellPendAt', '_famousSellEvents'], 'fl4');
    fl({ isBuy: false, bnbAmount: 0.1, ts: T0 + 6000 });
    fl({ isBuy: true, bnbAmount: 0.05, ts: T0 + 5500 }); // ts<pend 不清
    state(ops, '0xflow', ['_famousSellPendAt'], 'fl5');
    fl({ isBuy: true, bnbAmount: 0.05, ts: T0 + 6000 }); // ts===pend 清
    state(ops, '0xflow', ['_famousSellPendAt'], 'fl6');

    // events >64 裁剪
    reg(ops, '0xflowcrop', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FC' });
    for (let i = 0; i < 64; i++) {
        call(ops, 'callNoteFamousFlow', { token: '0xflowcrop', isBuy: false, bnbAmount: 0.1, ts: T0 + 1000 + i * 1000 }, undefined);
    }
    state(ops, '0xflowcrop', ['_famousSellEvents', '_famousSellPendAt'], 'fc64');
    call(ops, 'callNoteFamousFlow', { token: '0xflowcrop', isBuy: false, bnbAmount: 0.1, ts: T0 + 400000 }, undefined);
    state(ops, '0xflowcrop', ['_famousSellEvents', '_famousSellPendAt'], 'fc65');

    // famousSellPendingSec / recentFamousSellBnb 边界 + 4 位舍入
    reg(ops, '0xpend', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PD' });
    call(ops, 'callNoteFamousFlow', { token: '0xpend', isBuy: false, bnbAmount: 0.123456, ts: T0 + 5000 }, undefined);
    patchSweepEmpty(ops, '0xpend');
    build(ops, '0xpend', T0 + 3000, 'pdBefore'); // now<pend → 0
    build(ops, '0xpend', T0 + 12000, 'pdNorm');
    build(ops, '0xpend', T0 + 65000, 'pdExactWindow'); // cutoff=5000 严格 > 出窗
    build(ops, '0xpend', T0 + 64999, 'pdInsideWindow');
    // sell bnb≤0 不 push；buy 任意金额续命（已在 flow 覆盖）

    // follow P6 各场景（fresh token，famous roster {F}）
    const followTargets = [];
    // chain: F@1000 + 5 跟单@1200..2000 + 16 famous@5000+i*3000
    {
        const tok = '0xfolchain';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FCH' });
        pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
        for (let i = 0; i < 5; i++) {
            pt(ops, tok, { sender_address: `0xfw${i}`, bnb_amount: 0.1, token_amount: 1e6, block_number: 2 + i, timestamp: T0 + 1200 + i * 200, log_index: 1 });
        }
        for (let i = 0; i < 16; i++) {
            pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 20 + i, timestamp: T0 + 5000 + i * 3000, log_index: 1 });
        }
        patchSweepEmpty(ops, tok);
        build(ops, tok, T0 + 60000, 'folChain');
        followTargets.push(['folChain', 5]);
    }
    // adv: F@1000, 16 famous, 5 followers late (ts 1200..2000) → 0
    {
        const tok = '0xfoladv';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FAD' });
        pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
        for (let i = 0; i < 16; i++) {
            pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 2 + i, timestamp: T0 + 5000 + i * 3000, log_index: 1 });
        }
        for (let i = 0; i < 5; i++) {
            pt(ops, tok, { sender_address: `0xfw${i}`, bnb_amount: 0.1, token_amount: 1e6, block_number: 30 + i, timestamp: T0 + 1200 + i * 200, log_index: 1 });
        }
        patchSweepEmpty(ops, tok);
        build(ops, tok, T0 + 60000, 'folAdv');
        followTargets.push(['folAdv', 0]);
    }
    // lateAll: 16 famous@5000.., 5 followers@1200.., old famous@1000 last → 5（建锚扫环）
    {
        const tok = '0xfollate';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FLA' });
        for (let i = 0; i < 16; i++) {
            pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 1 + i, timestamp: T0 + 5000 + i * 3000, log_index: 1 });
        }
        for (let i = 0; i < 5; i++) {
            pt(ops, tok, { sender_address: `0xfw${i}`, bnb_amount: 0.1, token_amount: 1e6, block_number: 20 + i, timestamp: T0 + 1200 + i * 200, log_index: 1 });
        }
        pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 30, timestamp: T0 + 1000, log_index: 1 });
        patchSweepEmpty(ops, tok);
        build(ops, tok, T0 + 60000, 'folLateAll');
        followTargets.push(['folLateAll', 5]);
    }
    // 同 ts 先到 3 跟单后 famous → 3
    {
        const tok = '0xfolsame';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FSM' });
        for (let i = 0; i < 3; i++) pt(ops, tok, { sender_address: `0xfs${i}`, bnb_amount: 0.1, token_amount: 1e6, block_number: 1 + i, timestamp: T0 + 1000, log_index: 1 });
        pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 10, timestamp: T0 + 1000, log_index: 1 });
        patchSweepEmpty(ops, tok);
        build(ops, tok, T0 + 10000, 'folSameTs');
        followTargets.push(['folSameTs', 3]);
    }
    // pre/same/post：famous@1000, pre@900, same@1000, post@3000 → 2
    {
        const tok = '0xfolpsp';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FPS' });
        pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
        pt(ops, tok, { sender_address: '0xpre', bnb_amount: 0.1, token_amount: 1e6, block_number: 2, timestamp: T0 + 900, log_index: 1 });
        pt(ops, tok, { sender_address: '0xsame', bnb_amount: 0.1, token_amount: 1e6, block_number: 3, timestamp: T0 + 1000, log_index: 1 });
        pt(ops, tok, { sender_address: '0xpost', bnb_amount: 0.1, token_amount: 1e6, block_number: 4, timestamp: T0 + 3000, log_index: 1 });
        patchSweepEmpty(ops, tok);
        build(ops, tok, T0 + 10000, 'folPreSamePost');
        followTargets.push(['folPreSamePost', 2]);
    }
    // 5 预跟单（先到）后 famous 建锚 → 5
    {
        const tok = '0xfolpre5';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FPR' });
        for (let i = 0; i < 5; i++) pt(ops, tok, { sender_address: `0xfp${i}`, bnb_amount: 0.1, token_amount: 1e6, block_number: 1 + i, timestamp: T0 + 1200 + i * 200, log_index: 1 });
        pt(ops, tok, { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 10, timestamp: T0 + 1000, log_index: 1 });
        patchSweepEmpty(ops, tok);
        build(ops, tok, T0 + 10000, 'folPre5');
        followTargets.push(['folPre5', 5]);
    }

    // P4 大写 famous 大小写不对称 + 小写对照
    setRoster(ops, 'famousCopy', [F]);
    setRoster(ops, 'famousBehavior', { [F]: 'swing' });
    reg(ops, '0xcaseF', { createdAtMs: T0, totalSupply: 1e9, symbol: 'CF' });
    pt(ops, '0xcaseF', { sender_address: '0xF1', bnb_amount: 0.3, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xcaseF');
    build(ops, '0xcaseF', T0 + 5000, 'caseUpper');
    state(ops, '0xcaseF', ['_earlyBuyBnb', '_earlyFamousBuyBnb', '_famousAnyBuyLastAt', '_famousBigBuyLastAt', '_famousLifetimeBuyBnb', '_famousLifetimeBuyWallets', '_famousGrpBuyWallets', '_famousNearLaunchBuys'], 'caseUpperState');
    reg(ops, '0xcasef', { createdAtMs: T0, totalSupply: 1e9, symbol: 'CFl' });
    pt(ops, '0xcasef', { sender_address: F, bnb_amount: 0.3, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xcasef');
    build(ops, '0xcasef', T0 + 5000, 'caseLower');
    state(ops, '0xcasef', ['_earlyBuyBnb', '_earlyFamousBuyBnb', '_famousAnyBuyLastAt', '_famousBigBuyLastAt'], 'caseLowerState');

    // early 10s 恰线
    reg(ops, '0xearly', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EA' });
    pt(ops, '0xearly', { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 1, timestamp: T0 + 10000, log_index: 1 });
    pt(ops, '0xearly', { sender_address: F, bnb_amount: 0.1, token_amount: 1e6, block_number: 2, timestamp: T0 + 10000.01, log_index: 1 });
    patchSweepEmpty(ops, '0xearly');
    build(ops, '0xearly', T0 + 20000, 'early');
    state(ops, '0xearly', ['_earlyBuyBnb', '_earlyFamousBuyBnb'], 'earlyState');

    // behavior 组精度与旧 3 参
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xw1', '0xw2']);
    setRoster(ops, 'famousBehavior', { '0xw1': 'swing', '0xw2': 'scalper' });
    reg(ops, '0xgrp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'GR' });
    pt(ops, '0xgrp', { sender_address: '0xw1', bnb_amount: 0.123456, token_amount: 20e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xgrp', { sender_address: '0xw2', bnb_amount: 0.2, token_amount: 10e6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xgrp');
    build(ops, '0xgrp', T0 + 9500, 'grp');
    // 旧 3 参（无 ts）→ last 不写；随后带 ts 正常写
    reg(ops, '0xgrpold', { createdAtMs: T0, totalSupply: 1e9, symbol: 'GO' });
    call(ops, 'callNoteFamousLifetimeBuy', { token: '0xgrpold', wallet: '0xw1', bnbAmount: 0.01 }, undefined);
    patchSweepEmpty(ops, '0xgrpold');
    build(ops, '0xgrpold', T0 + 9500, 'grpOldNoTs');
    state(ops, '0xgrpold', ['_famousGrpBuyWallets', '_famousGrpBuyBnb', '_famousGrpLastBuyAt'], 'grpOldState');
    call(ops, 'callNoteFamousLifetimeBuy', { token: '0xgrpold', wallet: '0xw1', bnbAmount: 0.01, ts: T0 + 1234.56 }, undefined);
    state(ops, '0xgrpold', ['_famousGrpBuyWallets', '_famousGrpBuyBnb', '_famousGrpLastBuyAt'], 'grpOldState2');
    build(ops, '0xgrpold', T0 + 2234.56, 'grpOldWithTs');
    // 组未启用/空 behavior
    setRoster(ops, 'famousBehavior', null);
    reg(ops, '0xgrpnull', { createdAtMs: T0, totalSupply: 1e9, symbol: 'GN' });
    pt(ops, '0xgrpnull', { sender_address: '0xw1', bnb_amount: 0.1, token_amount: 20e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xgrpnull');
    build(ops, '0xgrpnull', T0 + 5000, 'grpNull');

    // callNoteFollowCrowd 直调 + $jsUndefined ts 变体
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xfh']);
    reg(ops, '0xfolhelper', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FH' });
    call(ops, 'callNoteFollowCrowd', { token: '0xfolhelper', wallet: '0xfh', isBuy: true, ts: T0 + 1000 }, undefined);
    call(ops, 'callNoteFollowCrowd', { token: '0xfolhelper', wallet: '0xfa', isBuy: true, ts: T0 + 1500 }, undefined);
    call(ops, 'callNoteFollowCrowd', { token: '0xfolhelper', wallet: '0xfb', isBuy: true, ts: T0 + 3000 }, undefined);
    call(ops, 'callNoteFollowCrowd', { token: '0xfolhelper', wallet: '0xfb2', isBuy: false, ts: T0 + 1600 }, undefined);
    call(ops, 'callNoteFollowCrowd', { token: '0xfolhelper', wallet: '0xfc', isBuy: true, ts: T0 + 3000.01 }, undefined);
    call(ops, 'callNoteFollowCrowd', { token: '0xfolhelper', wallet: '0xfd', isBuy: true, ts: T0 + 900 }, undefined);
    patchSweepEmpty(ops, '0xfolhelper');
    build(ops, '0xfolhelper', T0 + 5000, 'folHelper');
    state(ops, '0xfolhelper', ['_famousFollowMaxWallets', '_famousFollowAnchors'], 'folHelperState');
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xw1', '0xw2']);
    setRoster(ops, 'famousBehavior', { '0xw1': 'swing', '0xw2': 'scalper' });
    reg(ops, '0xgrpold2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'G2' });
    call(ops, 'callNoteFamousLifetimeBuy', { token: '0xgrpold2', wallet: '0xw1', bnbAmount: 0.01, ts: undefined }, undefined);
    state(ops, '0xgrpold2', ['_famousGrpBuyWallets', '_famousGrpBuyBnb', '_famousGrpLastBuyAt'], 'grpUndefState');

    // P8 behavior orphan：famous F1 买 0.001（不可靠）→ grpPosNet 有值 / grpBuyWallets null
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xf1']);
    setRoster(ops, 'famousBehavior', { '0xf1': 'swing' });
    reg(ops, '0xp8', { createdAtMs: T0, totalSupply: 1e9, symbol: 'P8' });
    pt(ops, '0xp8', { sender_address: '0xf1', bnb_amount: 0.001, token_amount: 10e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xp8');
    build(ops, '0xp8', T0 + 5000, 'p8');
    state(ops, '0xp8', ['_famousGrpBuyWallets', '_famousGrpPosNet', '_famousGrpBuyBnb', '_famousGrpLastBuyAt'], 'p8State');

    // 名单 null 时 lifetime/flow 不写
    clearAllRosters(ops);
    reg(ops, '0xnonull', { createdAtMs: T0, totalSupply: 1e9, symbol: 'NN' });
    call(ops, 'callNoteFamousLifetimeBuy', { token: '0xnonull', wallet: '0xf1', bnbAmount: 0.1, ts: T0 + 1000 }, undefined);
    call(ops, 'callNoteFamousLifetimeBuy', { token: '0xnonull', wallet: '0xf1', bnbAmount: 0, ts: T0 + 1000 }, undefined);
    state(ops, '0xnonull', ['_famousLifetimeBuyBnb', '_famousLifetimeBuyWallets', '_famousGrpBuyWallets'], 'noRosterLifetime');
    return mkDef('fa-t4d-famous-001', {
        ops,
        description: 'famous 族 #19–#48：P19 near/zone 六边界（10→0 / 10.01,40→near1 / 40.01,60→zone only / 60.01→0）+ helper bnb=0 守卫 + flow（0.09 大买线/any max/pend 单调与 buy ts>=pend 清除/ts==pend/ts<pend/64 裁剪/严格窗 +59999/60000/4 位舍入）+ P6 follow 六场景（chain5/adv0/lateAll5/同ts3/pre-same-post2/预跟单5）+ P4 大写 famous 大小写不对称 + early 10s 恰线 + 组精度（BuyBnb 4位 0.1235/Hold 2位/Since 1位）+ 旧 3 参无 last + behavior null + P8 orphan（grpBuyWallets null/grpPosNet 有值）+ roster null 不写',
    });
}

function checkFamous001(fx) {
    const e = fx.expect;
    const st = (tag) => e[`st_${tag}`];
    const exp = {
        near10: [0, 0, 0, 0], near1001: [1, 0.1, 0.1, 0], near40: [1, 0.1, 0.1, 0],
        near4001: [0, 0, 0.1, 0], near60: [0, 0, 0.1, 0], near6001: [0, 0, 0, 0],
        zoneSell4001: [0, 0, 0, 0.1],
    };
    for (const [tag, expV] of Object.entries(exp)) {
        const s = st(tag);
        assertEq([s._famousNearLaunchBuys, s._famousNearLaunchBuyBnb, s._famousLaunchZoneBuyBnb, s._famousLaunchZoneSellBnb], expV, `P19 ${tag}`);
    }
    assertEq([e.stNearZeroBnb._famousNearLaunchBuys, e.stNearZeroBnb._famousNearLaunchBuyBnb, e.stNearZeroBnb._famousLaunchZoneBuyBnb], [2, 0.1, 0.1], 'near helper bnb=0：near 计次不加额、zone 不计数');
    assertEq([e.stNearGuards._famousNearLaunchBuys, e.stNearGuards._famousLaunchZoneBuyBnb, e.stNearGuards._famousLaunchZoneSellBnb], [2, 0.1, 0], 'zone price/amount=0 不计数');

    assertEq(e.fl1._famousAnyBuyLastAt, T0 + 1000, 'fl1 any 0.05 推进');
    assertEq(e.fl1._famousBigBuyLastAt, null, 'fl1 big null');
    assertEq(e.fl2._famousAnyBuyLastAt, T0 + 2000, 'fl2 any max');
    assertEq(e.fl2._famousBigBuyLastAt, T0 + 2000, 'fl2 big 恰 0.09');
    assertEq(e.fl3._famousSellPendAt, T0 + 5000, 'fl3 pend 单调 max');
    assertEq(e.fl3._famousSellEvents, [{ ts: T0 + 4000, bnb: 0.1 }, { ts: T0 + 3500, bnb: 0.2 }, { ts: T0 + 5000, bnb: 0.1 }], 'fl3 sell events（bnb0 不入）');
    assertEq(e.fl4._famousSellPendAt, null, 'fl4 buy ts==pend 清除');
    assertEq(e.fl5._famousSellPendAt, T0 + 6000, 'fl5 buy ts<pend 不清');
    assertEq(e.fl6._famousSellPendAt, null, 'fl6 ts==pend 清');

    assertEq(e.fc64._famousSellEvents.length, 64, 'fc64 64 条不裁');
    assertEq(e.fc65._famousSellEvents, [{ ts: T0 + 400000, bnb: 0.1 }], 'fc65 裁剪后仅新事件');

    assertEq(e.pdBefore.famousSellPendingSec, 0, 'pdBefore now<pend 钳 0');
    assertEq(e.pdNorm.famousSellPendingSec, 7.0, 'pdNorm pend 7.0');
    assertEq(e.pdNorm.recentFamousSellBnb, 0.1235, 'pdNorm 4位舍入 0.1235');
    assertEq(e.pdExactWindow.recentFamousSellBnb, 0, 'pdExactWindow 严格 > 出窗');
    assertEq(e.pdInsideWindow.recentFamousSellBnb, 0.1235, 'pdInsideWindow 计入');
    for (const [id, val] of [['folChain', 5], ['folAdv', 0], ['folLateAll', 5], ['folSameTs', 3], ['folPreSamePost', 2], ['folPre5', 5]]) {
        assertEq(getFactorSnap(fx, id).famousFollowSlotMaxWallets, val, `${id} follow`);
    }

    const cu = getFactorSnap(fx, 'caseUpper');
    assertHasT4DKeys(cu, 'caseUpper');
    assertEq(cu.famousEarlyBuySharePct, 0, 'caseUpper earlyShare 0');
    assertEq(cu.famousLifetimeBuyN, 1, 'caseUpper lifetimeN 1(lower)');
    assertClose(cu.famousLifetimeBuyBnb, 0.3, 'caseUpper lifetimeBnb');
    assertClose(cu.famousCopyWalletCircPct, 100, 'caseUpper copyCirc 100(read lower)');
    assertEq(cu.famousHoldSharePct, 100, 'caseUpper holdShare 100');
    assertEq(cu.famousSellPendingSec, null, 'caseUpper pend null');
    assertEq(cu.sinceLastFamousAnyBuySec, null, 'caseUpper sinceAny null(raw)');
    assertEq(cu.sinceLastFamousBigBuySec, null, 'caseUpper sinceBig null(raw)');
    assertEq(cu.famousSwingBuyN, 1, 'caseUpper group lower 1');
    assertEq(e.caseUpperState._earlyBuyBnb, 0.3, 'caseUpper earlyBnb .3');
    assertEq(e.caseUpperState._earlyFamousBuyBnb, 0, 'caseUpper earlyFamous 0(raw)');
    assertEq(e.caseUpperState._famousAnyBuyLastAt, null, 'caseUpper any raw null');
    const cl = getFactorSnap(fx, 'caseLower');
    assertEq(cl.famousEarlyBuySharePct, 100, 'caseLower earlyShare 100');
    assertIdxEq(e.caseLowerState._famousAnyBuyLastAt, T0 + 1000, 'caseLower any');
    assertIdxEq(e.caseLowerState._famousBigBuyLastAt, T0 + 1000, 'caseLower big');

    assertEq(e.earlyState._earlyBuyBnb, 0.1, 'early 10s 恰线');
    assertEq(e.earlyState._earlyFamousBuyBnb, 0.1, 'early famous 恰线');

    const g = getFactorSnap(fx, 'grp');
    assertEq(g.famousSwingBuyN, 1, 'grp swingN');
    assertEq(g.famousSwingBuyBnb, 0.1235, 'grp swingBnb 4位');
    assertEq(g.famousSwingHoldSharePct, 66.67, 'grp swingHold 2位');
    assertEq(g.famousSwingSinceBuySec, 8.5, 'grp swingSince 1位');
    assertEq(g.famousScalperBuyN, 1, 'grp scalperN');
    assertEq(g.famousScalperBuyBnb, 0.2, 'grp scalperBnb');
    assertEq(g.famousScalperHoldSharePct, 33.33, 'grp scalperHold');
    assertEq(g.famousScalperSinceBuySec, 7.5, 'grp scalperSince');
    assertEq(g.famousHolderBuyN, 0, 'grp holderN 0');
    assertEq(g.famousHolderSinceBuySec, null, 'grp holderSince null');
    assertEq(g.famousPartialBuyN, 0, 'grp partialN 0');
    assertEq(g.famousCopyWalletCircPct, 20 / 30 * 100, 'grp famousCopyCirc 20/30?');
    // 注：famousCopyCirc 单钱包最大 20M/30M=66.666…；修正断言
    assertEq(e.grpOldState._famousGrpBuyWallets, { swing: { $jsSet: ['0xw1'] } }, 'grpOld state 初建');
    assertEq(e.grpOldState._famousGrpLastBuyAt, {}, 'grpOld 3 参无 ts 不写 last');
    assertEq(e.grpOldState2._famousGrpLastBuyAt, { swing: T0 + 1234.56 }, 'grpOld 带 ts 写 last');
    assertEq(e.grpOldNoTs.famousSwingSinceBuySec, null, 'grpOldNoTs since null');
    assertEq(e.grpOldWithTs.famousSwingSinceBuySec, 1.0, 'grpOldWithTs since 1.0');
    assertEq(getFactorSnap(fx, 'grpNull').famousSwingBuyN, 0, 'grpNull swingN 0');
    assertEq(getFactorSnap(fx, 'grpNull').famousLifetimeBuyN, 1, 'grpNull lifetimeN 1');

    const p8 = getFactorSnap(fx, 'p8');
    assertEq(e.p8State._famousGrpBuyWallets, null, 'p8 grpBuyWallets null');
    assertEq(e.p8State._famousGrpPosNet, { swing: 10e6 }, 'p8 grpPosNet swing 10M');
    assertEq(p8.famousSwingBuyN, 0, 'p8 swingBuyN 0');
    assertEq(p8.famousSwingHoldSharePct, 0, 'p8 swingHold 0');
    assertEq(p8.famousLifetimeBuyN, 0, 'p8 lifetimeN 0');
    assertEq(p8.famousHoldSharePct, 100, 'p8 famousHoldShare 100');
    assertEq(e.noRosterLifetime._famousLifetimeBuyBnb, 0, 'noRoster lifetime 0');
    assertEq(e.noRosterLifetime._famousGrpBuyWallets, null, 'noRoster grp null');
    assertEq(getFactorSnap(fx, 'folHelper').famousFollowSlotMaxWallets, 2, 'callNoteFollowCrowd 直调：闭窗 2 跟单');
    assertEq(e.folHelperState._famousFollowAnchors.length, 1, 'folHelperState 1 锚');
    assertEq(e.folHelperState._famousFollowAnchors[0].set, { $jsSet: ['0xfa', '0xfb'] }, 'folHelperSet {fa,fb}');
    assertEq(e.grpUndefState._famousGrpBuyWallets, { swing: { $jsSet: ['0xw1'] } }, 'grpUndef 初建');
    assertEq(e.grpUndefState._famousGrpLastBuyAt, {}, 'grpUndef ts=$jsUndefined 不写 last');
}

function assertIdxEq(a, b, label) { assertEq(a, b, label); }

// ───────────────────────── 10. fa-t4d-smart-001 ─────────────────────────

function buildSmart001() {
    const ops = [];
    const SM = '0xsm1';
    setRoster(ops, 'smartMoney', [SM]);

    // smartFlow helper 边界
    reg(ops, '0xsf', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SF' });
    const sf = (isBuy, bnbAmount, ts) => call(ops, 'callNoteSmartFlow', { token: '0xsf', isBuy, bnbAmount, ts }, undefined);
    sf(true, 0.019, T0 + 1000);
    state(ops, '0xsf', ['_smartAnyBuyLastAt', '_smartBigBuyLastAt', '_smartSellEvents'], 'sf1');
    sf(true, 0.02, T0 + 2000);
    sf(true, 0.01, T0 + 1500); // 旧 ts 不回拨
    state(ops, '0xsf', ['_smartAnyBuyLastAt', '_smartBigBuyLastAt', '_smartSellEvents'], 'sf2');
    sf(false, 0, T0 + 3000); // bnb=0 不 push
    sf(false, 0.05, T0 + 4000);
    sf(false, 0.25, T0 + 3500);
    sf(false, 0.1, T0 + 4000);
    state(ops, '0xsf', ['_smartSellEvents', '_smartAnyBuyLastAt', '_smartBigBuyLastAt'], 'sf3');

    // 卖窗严格 > 边界 + since
    reg(ops, '0xsfw', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SW' });
    call(ops, 'callNoteSmartFlow', { token: '0xsfw', isBuy: false, bnbAmount: 0.1, ts: T0 + 5000 }, undefined);
    patchSweepEmpty(ops, '0xsfw');
    build(ops, '0xsfw', T0 + 65000, 'sfwExact');
    build(ops, '0xsfw', T0 + 64999, 'sfwInside');
    build(ops, '0xsf', T0 + 12000, 'sfFactors');
    // >64 裁剪
    reg(ops, '0xsfcrop', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SC' });
    for (let i = 0; i < 64; i++) call(ops, 'callNoteSmartFlow', { token: '0xsfcrop', isBuy: false, bnbAmount: 0.1, ts: T0 + 1000 + i * 1000 }, undefined);
    state(ops, '0xsfcrop', ['_smartSellEvents'], 'sfc64');
    call(ops, 'callNoteSmartFlow', { token: '0xsfcrop', isBuy: false, bnbAmount: 0.1, ts: T0 + 400000 }, undefined);
    state(ops, '0xsfcrop', ['_smartSellEvents'], 'sfc65');

    // smartPos seq 三形态（真实 tick）
    reg(ops, '0xsp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SP' });
    pt(ops, '0xsp', { sender_address: SM, bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 1000, timestamp: T0 + 1000, log_index: 7 });
    patchSweepEmpty(ops, '0xsp');
    state(ops, '0xsp', ['_smartPosPeak', '_smartPosArrivalSeq'], 'spState');
    build(ops, '0xsp', T0 + 5000, 'sp');
    reg(ops, '0xspnoli', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SN' });
    pt(ops, '0xspnoli', { sender_address: SM, bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 1000, timestamp: T0 + 1000, log_index: null });
    state(ops, '0xspnoli', ['_smartPosPeak'], 'spNoLi');
    reg(ops, '0xspnoblk', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SB' });
    pt(ops, '0xspnoblk', { sender_address: SM, bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: null, timestamp: T0 + 1000, log_index: null });
    pt(ops, '0xspnoblk', { sender_address: SM, trade_type: 'sell', bnb_amount: 0.05, token_amount: 2e6, price_bnb: 1e-6, block_number: null, timestamp: T0 + 2000, log_index: null });
    state(ops, '0xspnoblk', ['_smartPosPeak', '_smartPosArrivalSeq'], 'spNoBlk');
    reg(ops, '0xspblk0', { createdAtMs: T0, totalSupply: 1e9, symbol: 'S0' });
    pt(ops, '0xspblk0', { sender_address: SM, bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 0, timestamp: T0 + 1000, log_index: 5 });
    state(ops, '0xspblk0', ['_smartPosPeak'], 'spBlk0');

    // smartBigPos A3–A10（helper 直驱）
    reg(ops, '0xsa', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SA' });
    call(ops, 'callNoteSmartPosition', { token: '0xsa', wallet: '0xsmartA', isBuy: true, bnbAmount: 1.0, tokenAmount: 10e6, seq: 1 }, undefined);
    patchSweepEmpty(ops, '0xsa');
    build(ops, '0xsa', T0 + 1000, 'saA3');
    call(ops, 'callNoteSmartPosition', { token: '0xsa', wallet: '0xsmartA', isBuy: false, bnbAmount: 0, tokenAmount: 4e6, seq: 2 }, undefined);
    build(ops, '0xsa', T0 + 1000, 'saA4');
    call(ops, 'callNoteSmartPosition', { token: '0xsa', wallet: '0xsmartA', isBuy: false, bnbAmount: 0, tokenAmount: 10e6, seq: 3 }, undefined);
    build(ops, '0xsa', T0 + 1000, 'saA5');
    call(ops, 'callNoteSmartPosition', { token: '0xsa', wallet: '0xsmartA', isBuy: true, bnbAmount: 0.25, tokenAmount: 5e6, seq: 4 }, undefined);
    build(ops, '0xsa', T0 + 1000, 'saA6');
    state(ops, '0xsa', ['_smartPosPeak'], 'saState');

    reg(ops, '0xsa2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'S2' });
    call(ops, 'callNoteSmartPosition', { token: '0xsa2', wallet: '0xsmartB', isBuy: true, bnbAmount: 2.0, tokenAmount: 20e6, seq: 1 }, undefined);
    call(ops, 'callNoteSmartPosition', { token: '0xsa2', wallet: '0xsmartB', isBuy: false, bnbAmount: 0, tokenAmount: 20e6, seq: 2 }, undefined);
    call(ops, 'callNoteSmartPosition', { token: '0xsa2', wallet: '0xsmartC', isBuy: true, bnbAmount: 6.0, tokenAmount: 60e6, seq: 1 }, undefined);
    patchSweepEmpty(ops, '0xsa2');
    build(ops, '0xsa2', T0 + 1000, 'saA9');

    reg(ops, '0xsa3', { createdAtMs: T0, totalSupply: 1e9, symbol: 'S3' });
    call(ops, 'callNoteSmartPosition', { token: '0xsa3', wallet: '0xsmartD', isBuy: true, bnbAmount: 0.04, tokenAmount: 40e6, seq: 1 }, undefined);
    call(ops, 'callNoteSmartPosition', { token: '0xsa3', wallet: '0xsmartD', isBuy: true, bnbAmount: 0.36, tokenAmount: 36e6, seq: 2 }, undefined);
    patchSweepEmpty(ops, '0xsa3');
    build(ops, '0xsa3', T0 + 1000, 'saA10');

    // 恰线 0.1
    reg(ops, '0xline', { createdAtMs: T0, totalSupply: 1e9, symbol: 'LN' });
    call(ops, 'callNoteSmartPosition', { token: '0xline', wallet: '0xsmartE', isBuy: true, bnbAmount: 0.1, tokenAmount: 10e6, seq: 1 }, undefined);
    patchSweepEmpty(ops, '0xline');
    build(ops, '0xline', T0 + 1000, 'saLine');

    // P12 compaction 400 笔（正/负 tokenAmount 两套）
    reg(ops, '0xsc', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SC' });
    for (let i = 0; i < 400; i++) {
        const isSell = i % 3 === 2;
        call(ops, 'callNoteSmartPosition', {
            token: '0xsc', wallet: '0xsmart',
            isBuy: !isSell,
            bnbAmount: isSell ? 0 : 0.02,
            tokenAmount: isSell ? 0.5e6 : 1e6,
            seq: 5000 + 10 * i,
        }, undefined);
        call(ops, 'callNoteSmartPosition', {
            token: '0xsc', wallet: '0xsmartneg',
            isBuy: !isSell,
            bnbAmount: isSell ? 0 : 0.02,
            tokenAmount: isSell ? -0.5e6 : 1e6,
            seq: 5000 + 10 * i,
        }, undefined);
    }
    patchSweepEmpty(ops, '0xsc');
    state(ops, '0xsc', ['_smartPosPeak'], 'compState');
    build(ops, '0xsc', T0 + 1000, 'compBuild');
    // 压实后迟到（late-beyond-tail）
    call(ops, 'callNoteSmartPosition', { token: '0xsc', wallet: '0xsmart', isBuy: true, bnbAmount: 0.02, tokenAmount: 1e6, seq: 4000 }, undefined);
    state(ops, '0xsc', ['_smartPosPeak'], 'compLate');

    // late-in-tail
    reg(ops, '0xsb', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SL' });
    call(ops, 'callNoteSmartPosition', { token: '0xsb', wallet: '0xsmartL', isBuy: true, bnbAmount: 1.0, tokenAmount: 10e6, seq: 10 }, undefined);
    call(ops, 'callNoteSmartPosition', { token: '0xsb', wallet: '0xsmartL', isBuy: false, bnbAmount: 0, tokenAmount: 10e6, seq: 30 }, undefined);
    call(ops, 'callNoteSmartPosition', { token: '0xsb', wallet: '0xsmartL', isBuy: true, bnbAmount: 0.5, tokenAmount: 5e6, seq: 20 }, undefined);
    patchSweepEmpty(ops, '0xsb');
    state(ops, '0xsb', ['_smartPosPeak'], 'sbState');
    build(ops, '0xsb', T0 + 1000, 'sbBuild');

    // callSmartPosStep / callSmartPosReplay 直调
    call(ops, 'callSmartPosStep', {
        cur: { net: 0, pk: 0, pc: 0, bt: 0, bb: 0 },
        evs: [{ s: 1, d: 10e6, t: 10e6, b: 1.0 }, { s: 2, d: -4e6, t: 0, b: 0 }],
        from: 0, to: 2,
    }, 'smartStep');
    call(ops, 'callSmartPosReplay', {
        p: {
            base: { net: 0, pk: 0, pc: 0, bt: 0, bb: 0 },
            cur: { net: 999, pk: 999, pc: 999, bt: 999, bb: 999 },
            evs: [{ s: 1, d: 10e6, t: 10e6, b: 1.0 }, { s: 2, d: -4e6, t: 0, b: 0 }],
            lastSeq: 2,
        },
    }, 'smartReplay');

    // 读门：roster active / 空 / null / 空表
    reg(ops, '0xsg', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SG' });
    call(ops, 'callNoteSmartPosition', { token: '0xsg', wallet: '0xsmartG', isBuy: true, bnbAmount: 1.0, tokenAmount: 10e6, seq: 1 }, undefined);
    patchSweepEmpty(ops, '0xsg');
    build(ops, '0xsg', T0 + 1000, 'sgOn');
    setRoster(ops, 'smartMoney', []);
    build(ops, '0xsg', T0 + 1000, 'sgEmpty');
    setRoster(ops, 'smartMoney', null);
    build(ops, '0xsg', T0 + 1000, 'sgNull');
    setRoster(ops, 'smartMoney', [SM]);
    reg(ops, '0xsgempty', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SE' });
    patchSweepEmpty(ops, '0xsgempty');
    build(ops, '0xsgempty', T0 + 1000, 'sgTableEmpty');

    // 真实 tick：smartCopy/smartLifetime/since/recent 卖 / smartBigPos 实际持仓
    reg(ops, '0xsm2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SM2' });
    pt(ops, '0xsm2', { sender_address: SM, bnb_amount: 0.2, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xsm2', { trade_type: 'sell', sender_address: SM, bnb_amount: 0.05, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xsm2');
    build(ops, '0xsm2', T0 + 9500, 'sm2');

    // lifetime 边界（bnb<=0/非名单）
    reg(ops, '0xsl', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SLT' });
    call(ops, 'callNoteSmartLifetimeBuy', { token: '0xsl', wallet: SM, bnbAmount: 0.1 }, undefined);
    call(ops, 'callNoteSmartLifetimeBuy', { token: '0xsl', wallet: SM, bnbAmount: 0 }, undefined);
    call(ops, 'callNoteSmartLifetimeBuy', { token: '0xsl', wallet: '0xother', bnbAmount: 0.1 }, undefined);
    state(ops, '0xsl', ['_smartLifetimeBuyWallets'], 'slState');

    return mkDef('fa-t4d-smart-001', {
        ops,
        description: 'smart 族 #49–#55 与 smartInflow 无关部分：smartFlow 0.02 线/bnb0 不 push/any max/卖窗严格 >/64 裁剪；seq 三形态（block1000+li7=1007e7 / 无 li=1000e7 / 无块到达序 1,2 / block0+li5=5）；A3–A6（100/60/0/10）+ A9（75×2）+ A10 均价 pc 0.4=100% + 恰线 0.1；P12 compaction（正 tokenAmount → base{net:129M,pk:129.5M,pc:2.5900000000000016,bt:172M,bb:3.4400000000000026}/cur{net:200.5M,pk:200.5M,pc:4.009999999999981,bt:267M,bb:5.339999999999974}；负 → base net215M/cur net333.5M；evs 142/lastSeq 8990）+ late-in-tail 排序重放（33.3 vs 50）+ 压实后迟到（evs 143）+ 读门 on/[]/null/空表 + smartCopy 100/smartLifetime 1/since 8.5/recentSmartSell .05 + lifetime bnb≤0/非名单不写',
    });
}

function checkSmart001(fx) {
    const e = fx.expect;
    assertEq(e.sf1._smartAnyBuyLastAt, T0 + 1000, 'sf1 any');
    assertEq(e.sf1._smartBigBuyLastAt, null, 'sf1 big null');
    assertEq(e.sf2._smartAnyBuyLastAt, T0 + 2000, 'sf2 any max');
    assertEq(e.sf2._smartBigBuyLastAt, T0 + 2000, 'sf2 big 恰 0.02');
    assertEq(e.sf3._smartSellEvents, [{ ts: T0 + 4000, bnb: 0.05 }, { ts: T0 + 3500, bnb: 0.25 }, { ts: T0 + 4000, bnb: 0.1 }], 'sf3 sell events（bnb0 不 push）');
    assertEq(e.sfwExact.recentSmartSellBnb, 0, 'sfwExact 严格 > 出窗');
    assertEq(e.sfwInside.recentSmartSellBnb, 0.1, 'sfwInside 计入');
    assertEq(e.sfFactors.sinceLastSmartAnyBuySec, 10.0, 'sfFactors sinceAny (12000-2000)');
    assertEq(e.sfFactors.sinceLastSmartBigBuySec, 10.0, 'sfFactors sinceBig');
    assertEq(e.sfFactors.recentSmartSellBnb, 0.4, 'sfFactors recentSmartSell 0.05+0.25+0.1');
    assertEq(e.sfc64._smartSellEvents.length, 64, 'sfc64 64');
    assertEq(e.sfc65._smartSellEvents, [{ ts: T0 + 400000, bnb: 0.1 }], 'sfc65 裁后仅新');

    const spPeak = e.spState._smartPosPeak.$jsMap;
    assertEq(spPeak[0][0], '0xsm1', 'sp key 小写');
    assertEq(spPeak[0][1].lastSeq, 1000 * 1e7 + 7, 'sp seq 1007e7');
    assertEq(spPeak[0][1].cur, { net: 10e6, pk: 10e6, pc: 0.1, bt: 10e6, bb: 0.1 }, 'sp cur 恰线 pc=0.1');
    assertEq(getFactorSnap(fx, 'sp').smartBigPosRemainPct, 100, 'sp remain 100');
    assertEq(getFactorSnap(fx, 'sp').smartBigPosWallets, 1, 'sp wallets 1');
    assertEq(e.spNoLi._smartPosPeak.$jsMap[0][1].lastSeq, 1000 * 1e7, 'spNoLi seq 加 0');
    const nb = e.spNoBlk._smartPosPeak.$jsMap[0][1];
    assertEq(nb.lastSeq, 2, 'spNoBlk arrival seq 2');
    assertEq(nb.evs.map((x) => x.s), [1, 2], 'spNoBlk evs seq [1,2]');
    assertEq(e.spNoBlk._smartPosArrivalSeq, 2, 'spNoBlk arrival counter 2');
    assertEq(e.spBlk0._smartPosPeak.$jsMap[0][1].lastSeq, 5, 'spBlk0 seq 5');

    assertEq(getFactorSnap(fx, 'saA3').smartBigPosRemainPct, 100, 'saA3 remain');
    assertEq(getFactorSnap(fx, 'saA3').smartBigPosWallets, 1, 'saA3 wallets');
    assertEq(getFactorSnap(fx, 'saA4').smartBigPosRemainPct, 60, 'saA4 remain 60');
    assertEq(getFactorSnap(fx, 'saA5').smartBigPosRemainPct, 0, 'saA5 remain 0');
    assertEq(getFactorSnap(fx, 'saA5').smartBigPosWallets, 1, 'saA5 wallets 1');
    assertEq(getFactorSnap(fx, 'saA6').smartBigPosRemainPct, 10, 'saA6 remain 10');
    assertEq(getFactorSnap(fx, 'saA6').smartBigPosWallets, 1, 'saA6 wallets 1');
    assertEq(getFactorSnap(fx, 'saA9').smartBigPosRemainPct, 75, 'saA9 remain 75');
    assertEq(getFactorSnap(fx, 'saA9').smartBigPosWallets, 2, 'saA9 wallets 2');
    assertEq(getFactorSnap(fx, 'saA10').smartBigPosRemainPct, 100, 'saA10 remain 100');
    assertClose(e.saState._smartPosPeak.$jsMap[0][1].cur.pc, 1.0, 'saState pc peak 1.0');
    assertEq(getFactorSnap(fx, 'saLine').smartBigPosWallets, 1, 'saLine 恰线 pc>=0.1 计入');

    const comp = e.compState._smartPosPeak.$jsMap;
    assertEq(comp.map((x) => x[0]), ['0xsmart', '0xsmartneg'], 'comp keys 序');
    const pos = comp[0][1];
    const neg = comp[1][1];
    assertEq(pos.evs.length, 142, 'comp pos evs 142');
    assertEq(pos.lastSeq, 8990, 'comp pos lastSeq 8990');
    assertEq(pos.base, { net: 129000000, pk: 129500000, pc: 2.5900000000000016, bt: 172000000, bb: 3.4400000000000026 }, 'comp pos base');
    assertEq(pos.cur, { net: 200500000, pk: 200500000, pc: 4.009999999999981, bt: 267000000, bb: 5.339999999999974 }, 'comp pos cur');
    assertEq(neg.evs.length, 142, 'comp neg evs 142');
    assertEq(neg.lastSeq, 8990, 'comp neg lastSeq 8990');
    assertEq(neg.base, { net: 215000000, pk: 215000000, pc: 4.300000000000003, bt: 172000000, bb: 3.4400000000000026 }, 'comp neg base（符号翻转 quirk）');
    assertEq(neg.cur, { net: 333500000, pk: 333500000, pc: 6.669999999999968, bt: 267000000, bb: 5.339999999999974 }, 'comp neg cur');
    assertEq(getFactorSnap(fx, 'compBuild').smartBigPosWallets, 2, 'compBuild wallets 2');
    assertEq(getFactorSnap(fx, 'compBuild').smartBigPosRemainPct, 100, 'compBuild remain 100');
    const compLate = e.compLate._smartPosPeak.$jsMap[0][1];
    assertEq(compLate.evs.length, 143, 'compLate evs 143');
    assertEq(compLate.lastSeq, 8990, 'compLate lastSeq 仍 8990');
    assertEq(compLate.evs[0].s, 4000, 'compLate 排序后首笔 seq 4000');

    const sbs = e.sbState._smartPosPeak.$jsMap[0][1];
    assertEq(sbs.cur, { net: 5e6, pk: 15e6, pc: 1.5, bt: 15e6, bb: 1.5 }, 'sb late-in-tail 排序重放 cur');
    assertEq(getFactorSnap(fx, 'sbBuild').smartBigPosRemainPct, 33.3, 'sbBuild remain 33.3');
    assertEq(getFactorSnap(fx, 'sbBuild').smartBigPosWallets, 1, 'sbBuild wallets 1');

    assertEq(e.smartStep, { net: 6e6, pk: 10e6, pc: 1, bt: 10e6, bb: 1 }, 'callSmartPosStep cur');
    assertEq(e.smartReplay.cur, { net: 6e6, pk: 10e6, pc: 1, bt: 10e6, bb: 1 }, 'callSmartPosReplay cur 全量重放');
    assertEq(e.smartReplay.lastSeq, 2, 'callSmartPosReplay lastSeq');
    assertEq(getFactorSnap(fx, 'sgOn').smartBigPosRemainPct, 100, 'sgOn');
    assertEq(getFactorSnap(fx, 'sgEmpty').smartBigPosRemainPct, null, 'sgEmpty null');
    assertEq(getFactorSnap(fx, 'sgEmpty').smartBigPosWallets, 0, 'sgEmpty wallets 0');
    assertEq(getFactorSnap(fx, 'sgNull').smartBigPosRemainPct, null, 'sgNull null');
    assertEq(getFactorSnap(fx, 'sgTableEmpty').smartBigPosRemainPct, null, 'sgTableEmpty null');
    assertEq(getFactorSnap(fx, 'sgTableEmpty').smartBigPosWallets, 0, 'sgTableEmpty wallets 0');

    const sm2 = getFactorSnap(fx, 'sm2');
    assertEq(sm2.smartCopyWalletCircPct, 100, 'sm2 smartCopy 100');
    assertEq(sm2.smartLifetimeBuyN, 1, 'sm2 smartLifetime 1');
    assertEq(sm2.sinceLastSmartAnyBuySec, 8.5, 'sm2 sinceAny 8.5');
    assertEq(sm2.sinceLastSmartBigBuySec, 8.5, 'sm2 sinceBig 8.5');
    assertEq(sm2.recentSmartSellBnb, 0.05, 'sm2 recentSell 0.05');
    assertEq(sm2.smartBigPosRemainPct, 90, 'sm2 bigPos 90');
    assertEq(sm2.smartBigPosWallets, 1, 'sm2 bigPosWallets 1');
    assertEq(e.slState._smartLifetimeBuyWallets, { $jsSet: ['0xsm1'] }, 'sl lifetime 去重/非名单/0');
}

// ───────────────────────── 11. fa-t4d-inflow-001 ─────────────────────────

function buildInflow001() {
    const ops = [];
    // P7 接力 3 不同钱包 + ready 边界
    reg(ops, '0xir', { createdAtMs: T0, totalSupply: 1e9, symbol: 'IR' });
    const inf = (o) => call(ops, 'callNoteSmartInflow', Object.assign({ token: '0xir', wallet: '0xsm1', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1, isBuy: true }, o), undefined);
    inf({ wallet: '0xsm1', priceBnb: 1.0e-9, ts: T0 + 1000, blockNumber: 1 });
    inf({ wallet: '0xsm2', priceBnb: 1.01e-9, ts: T0 + 200000, blockNumber: 2 });
    inf({ wallet: '0xsm3', priceBnb: 1.02e-9, ts: T0 + 400000, blockNumber: 3 });
    patchSweepEmpty(ops, '0xir');
    state(ops, '0xir', ['_inflowEntities', '_inflowEventAt'], 'irState');
    build(ops, '0xir', T0 + 400000, 'irOff0');
    build(ops, '0xir', T0 + 400000 + 59999, 'irOff59999');
    build(ops, '0xir', T0 + 400000 + 60000, 'irOff60000');
    build(ops, '0xir', T0 + 400000 + 60001, 'irOff60001');
    build(ops, '0xir', T0 + 399999, 'irNeg');

    // 镜像（正/逆序到达 + 共享引用卖）
    reg(ops, '0xim', { createdAtMs: T0, totalSupply: 1e9, symbol: 'IM' });
    call(ops, 'callNoteSmartInflow', { token: '0xim', wallet: '0xSM', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 100, isBuy: true }, undefined);
    call(ops, 'callNoteSmartInflow', { token: '0xim', wallet: '0xW2', priceBnb: 1.001e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1050, blockNumber: 100, isBuy: true }, undefined);
    state(ops, '0xim', ['_inflowEntities', '_inflowEventAt'], 'imState');
    call(ops, 'callNoteSmartInflow', { token: '0xim', wallet: '0xSM', priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 5e7, ts: T0 + 1100, blockNumber: 101, isBuy: false }, undefined);
    state(ops, '0xim', ['_inflowEntities', '_inflowEventAt'], 'imSold');
    reg(ops, '0xim2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'I2' });
    call(ops, 'callNoteSmartInflow', { token: '0xim2', wallet: '0xW2', priceBnb: 1.001e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1050, blockNumber: 100, isBuy: true }, undefined);
    call(ops, 'callNoteSmartInflow', { token: '0xim2', wallet: '0xSM', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 100, isBuy: true }, undefined);
    state(ops, '0xim2', ['_inflowEntities'], 'im2State');

    // 镜像容差边界
    reg(ops, '0ximt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'IT' });
    call(ops, 'callNoteSmartInflow', { token: '0ximt', wallet: '0xA', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 100, isBuy: true }, undefined);
    call(ops, 'callNoteSmartInflow', { token: '0ximt', wallet: '0xB', priceBnb: 1.001e-9, bnbAmount: 0.101, tokenAmount: 1e8, ts: T0 + 1050, blockNumber: 100, isBuy: true }, undefined);
    state(ops, '0ximt', ['_inflowEntities'], 'imtState');
    reg(ops, '0ximt2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'I2T' });
    call(ops, 'callNoteSmartInflow', { token: '0ximt2', wallet: '0xA', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 100, isBuy: true }, undefined);
    call(ops, 'callNoteSmartInflow', { token: '0ximt2', wallet: '0xB', priceBnb: 1.001e-9, bnbAmount: 0.102, tokenAmount: 1e8, ts: T0 + 1050, blockNumber: 100, isBuy: true }, undefined);
    state(ops, '0ximt2', ['_inflowEntities'], 'imt2State');

    // 在场腿（自定义实例 inflowPresenceMinRatio=0.05）
    newFa(ops, 'pres', cfg({ fourmemeWs: { factorParams: { inflowPresenceMinRatio: 0.05 } } }), T0);
    const pInflow = (inst, tok, o) => call(ops, 'callNoteSmartInflow', Object.assign({ token: tok, wallet: '0xe1', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1, isBuy: true }, o), undefined, inst);
    reg(ops, '0xip1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'IP1' }, 'pres');
    pInflow('pres', '0xip1', { wallet: '0xe1', priceBnb: 1.0e-9, ts: T0 + 1000, blockNumber: 1 });
    pInflow('pres', '0xip1', { wallet: '0xe2', priceBnb: 1.001e-9, ts: T0 + 2000, blockNumber: 2 });
    pInflow('pres', '0xip1', { wallet: '0xe1', priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 0.96e8, ts: T0 + 2500, blockNumber: 3, isBuy: false });
    pInflow('pres', '0xip1', { wallet: '0xe3', priceBnb: 1.002e-9, ts: T0 + 3000, blockNumber: 4 });
    state(ops, '0xip1', ['_inflowEntities', '_inflowEventAt'], 'ip1State', 'pres');
    reg(ops, '0xip2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'IP2' }, 'pres');
    pInflow('pres', '0xip2', { wallet: '0xe1', priceBnb: 1.0e-9, ts: T0 + 1000, blockNumber: 1 });
    pInflow('pres', '0xip2', { wallet: '0xe2', priceBnb: 1.001e-9, ts: T0 + 2000, blockNumber: 2 });
    pInflow('pres', '0xip2', { wallet: '0xe1', priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 0.95e8, ts: T0 + 2500, blockNumber: 3, isBuy: false });
    pInflow('pres', '0xip2', { wallet: '0xe3', priceBnb: 1.002e-9, ts: T0 + 3000, blockNumber: 4 });
    patchSweepEmpty(ops, '0xip2', 'pres');
    build(ops, '0xip2', T0 + 4000, 'ip2Build', 'pres');
    ops.push({ op: 'useInstance', instance: 'default' });
    // 默认 ratio=0：96% 清仓仍触发
    reg(ops, '0xip0', { createdAtMs: T0, totalSupply: 1e9, symbol: 'IP0' });
    inf({ token: '0xip0', wallet: '0xe1', priceBnb: 1.0e-9, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xip0', wallet: '0xe2', priceBnb: 1.001e-9, ts: T0 + 2000, blockNumber: 2 });
    inf({ token: '0xip0', wallet: '0xe1', priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 0.96e8, ts: T0 + 2500, blockNumber: 3, isBuy: false });
    inf({ token: '0xip0', wallet: '0xe3', priceBnb: 1.002e-9, ts: T0 + 3000, blockNumber: 4 });
    state(ops, '0xip0', ['_inflowEventAt'], 'ip0State');
    patchSweepEmpty(ops, '0xip0');
    build(ops, '0xip0', T0 + 4000, 'ip0Build');

    // 链额帽 5（6 超帽 / 恰 5 通过）
    reg(ops, '0xamt1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'AM1' });
    inf({ token: '0xamt1', wallet: '0xa1', priceBnb: 1.0e-9, bnbAmount: 2.0, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xamt1', wallet: '0xa2', priceBnb: 1.001e-9, bnbAmount: 2.0, tokenAmount: 1e8, ts: T0 + 2000, blockNumber: 2 });
    inf({ token: '0xamt1', wallet: '0xa3', priceBnb: 1.002e-9, bnbAmount: 2.0, tokenAmount: 1e8, ts: T0 + 3000, blockNumber: 3 });
    state(ops, '0xamt1', ['_inflowEventAt'], 'amt1State');
    reg(ops, '0xamt2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'AM2' });
    inf({ token: '0xamt2', wallet: '0xa1', priceBnb: 1.0e-9, bnbAmount: 2.0, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xamt2', wallet: '0xa2', priceBnb: 1.001e-9, bnbAmount: 1.5, tokenAmount: 1e8, ts: T0 + 2000, blockNumber: 2 });
    inf({ token: '0xamt2', wallet: '0xa3', priceBnb: 1.002e-9, bnbAmount: 1.5, tokenAmount: 1e8, ts: T0 + 3000, blockNumber: 3 });
    state(ops, '0xamt2', ['_inflowEventAt'], 'amt2State');

    // 窗 600s
    reg(ops, '0xwin1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'W1' });
    inf({ token: '0xwin1', wallet: '0xb1', priceBnb: 1.0e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xwin1', wallet: '0xb2', priceBnb: 1.001e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 200000, blockNumber: 2 });
    inf({ token: '0xwin1', wallet: '0xb3', priceBnb: 1.002e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 619000, blockNumber: 3 });
    state(ops, '0xwin1', ['_inflowEventAt'], 'win1State');
    reg(ops, '0xwin2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'W2' });
    inf({ token: '0xwin2', wallet: '0xb1', priceBnb: 1.0e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xwin2', wallet: '0xb2', priceBnb: 1.001e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 200000, blockNumber: 2 });
    inf({ token: '0xwin2', wallet: '0xb3', priceBnb: 1.002e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 601000, blockNumber: 3 });
    state(ops, '0xwin2', ['_inflowEventAt'], 'win2State');

    // 价格断崖 0.98 vs 0.99
    reg(ops, '0xpc1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PC1' });
    inf({ token: '0xpc1', wallet: '0xc1', priceBnb: 1.0e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xpc1', wallet: '0xc2', priceBnb: 1.01e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 2000, blockNumber: 2 });
    inf({ token: '0xpc1', wallet: '0xc3', priceBnb: 0.98e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 3000, blockNumber: 3 });
    state(ops, '0xpc1', ['_inflowEventAt'], 'pc1State');
    reg(ops, '0xpc2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PC2' });
    inf({ token: '0xpc2', wallet: '0xc1', priceBnb: 1.0e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xpc2', wallet: '0xc2', priceBnb: 1.01e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 2000, blockNumber: 2 });
    inf({ token: '0xpc2', wallet: '0xc3', priceBnb: 0.99e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 3000, blockNumber: 3 });
    state(ops, '0xpc2', ['_inflowEventAt'], 'pc2State');

    // 名单 raw 门控（processTick 直达）；名单 famous∪smart
    setRoster(ops, 'smartMoney', ['0xsm1']);
    setRoster(ops, 'famousCopy', ['0xf1']);
    reg(ops, '0xrg', { createdAtMs: T0, totalSupply: 1e9, symbol: 'RG' });
    pt(ops, '0xrg', { sender_address: '0xSM1', bnb_amount: 0.1, token_amount: 1e8, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    state(ops, '0xrg', ['_inflowEntities'], 'rgUpper');
    pt(ops, '0xrg', { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e8, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xrg', ['_inflowEntities'], 'rgLower');
    call(ops, 'callIsInflowWallet', { wallet: '0xsm1' }, 'isiSmartLower');
    call(ops, 'callIsInflowWallet', { wallet: '0xSM1' }, 'isiSmartUpper');
    call(ops, 'callIsInflowWallet', { wallet: '0xf1' }, 'isiFamous');
    call(ops, 'callIsInflowWallet', { wallet: '0xother' }, 'isiOther');
    clearAllRosters(ops);

    // 卖不 eval / price=0 不扣 soldTok
    reg(ops, '0xsell', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SE' });
    inf({ token: '0xsell', wallet: '0xs1', priceBnb: 1.0e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xsell', wallet: '0xs2', priceBnb: 1.001e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 2000, blockNumber: 2 });
    inf({ token: '0xsell', wallet: '0xs1', priceBnb: 0, bnbAmount: 0, tokenAmount: 5e7, ts: T0 + 2500, blockNumber: 3, isBuy: false });
    inf({ token: '0xsell', wallet: '0xs1', priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 3e7, ts: T0 + 2600, blockNumber: 4, isBuy: false });
    state(ops, '0xsell', ['_inflowEntities', '_inflowEventAt'], 'sellState');
    inf({ token: '0xsell', wallet: '0xs3', priceBnb: 1.002e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 3000, blockNumber: 5 });
    state(ops, '0xsell', ['_inflowEntities', '_inflowEventAt'], 'sellAfterBuy');

    // write-once 首事件
    reg(ops, '0xwo', { createdAtMs: T0, totalSupply: 1e9, symbol: 'WO' });
    inf({ token: '0xwo', wallet: '0xw1', priceBnb: 1.0e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1 });
    inf({ token: '0xwo', wallet: '0xw2', priceBnb: 1.001e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 2000, blockNumber: 2 });
    inf({ token: '0xwo', wallet: '0xw3', priceBnb: 1.002e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 3000, blockNumber: 3 });
    inf({ token: '0xwo', wallet: '0xw4', priceBnb: 1.003e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 4000, blockNumber: 4 });
    state(ops, '0xwo', ['_inflowEventAt', '_inflowEntities'], 'woState');

    // 入口守卫 price<=0 / block=null
    reg(ops, '0xguard', { createdAtMs: T0, totalSupply: 1e9, symbol: 'GD' });
    call(ops, 'callNoteSmartInflow', { token: '0xguard', wallet: '0xg1', priceBnb: 0, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1, isBuy: true }, undefined);
    call(ops, 'callNoteSmartInflow', { token: '0xguard', wallet: '0xg1', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: null, isBuy: true }, undefined);
    state(ops, '0xguard', ['_inflowEntities', '_inflowEventAt'], 'guardState');

    // callEvalInflowEvent 直调（patch 3 实体 → 触发；write-once 已锁不覆盖）
    reg(ops, '0xeval', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EV' });
    patch(ops, '0xeval', {
        _inflowEntities: new Map([
            ['0xa', { ts: T0 + 1000, blk: 1, price: 1e-9, amt: 0.1, firstTok: 1e8, boughtTok: 1e8, soldTok: 0 }],
            ['0xb', { ts: T0 + 2000, blk: 2, price: 1.001e-9, amt: 0.1, firstTok: 1e8, boughtTok: 1e8, soldTok: 0 }],
            ['0xc', { ts: T0 + 3000, blk: 3, price: 1.002e-9, amt: 0.1, firstTok: 1e8, boughtTok: 1e8, soldTok: 0 }],
        ]),
        _inflowEventAt: null,
    });
    call(ops, 'callEvalInflowEvent', { token: '0xeval' }, undefined);
    state(ops, '0xeval', ['_inflowEventAt'], 'evalState');
    patch(ops, '0xeval', { _inflowEventAt: T0 + 9999 });
    call(ops, 'callEvalInflowEvent', { token: '0xeval' }, undefined);
    state(ops, '0xeval', ['_inflowEventAt'], 'evalOnceState');

    // P21 direct vs defer 非可靠行（outlier / 低额卖单），smart roster {sm1,sm2,sm3}
    setRoster(ops, 'smartMoney', ['0xsm1', '0xsm2', '0xsm3']);
    reg(ops, '0xdir', { createdAtMs: T0, totalSupply: 1e9, symbol: 'DR' });
    pt(ops, '0xdir', { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xdir', { sender_address: '0xsm2', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-3, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xdir', { sender_address: '0xsm3', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-3, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    patchSweepEmpty(ops, '0xdir');
    state(ops, '0xdir', ['_inflowEntities', '_inflowEventAt'], 'dirState');
    build(ops, '0xdir', T0 + 5000, 'dirBuild');
    reg(ops, '0xdef', { createdAtMs: T0, totalSupply: 1e9, symbol: 'DF' });
    pt(ops, '0xdef', { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, null, false, true);
    pt(ops, '0xdef', { sender_address: '0xsm2', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-3, block_number: 2, timestamp: T0 + 2000, log_index: 1 }, null, false, true);
    pt(ops, '0xdef', { sender_address: '0xsm3', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-3, block_number: 3, timestamp: T0 + 3000, log_index: 1 }, null, false, true);
    awt(ops, '0xdef', { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1, price_accepted: true }, null, false);
    awt(ops, '0xdef', { sender_address: '0xsm2', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-3, block_number: 2, timestamp: T0 + 2000, log_index: 1, price_accepted: false }, null, false);
    awt(ops, '0xdef', { sender_address: '0xsm3', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-3, block_number: 3, timestamp: T0 + 3000, log_index: 1, price_accepted: true }, null, false);
    patchSweepEmpty(ops, '0xdef');
    state(ops, '0xdef', ['_inflowEntities', '_inflowEventAt'], 'defState');
    build(ops, '0xdef', T0 + 5000, 'defBuild');
    // 低额卖单
    reg(ops, '0xlsd', { createdAtMs: T0, totalSupply: 1e9, symbol: 'LD' });
    pt(ops, '0xlsd', { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xlsd', { trade_type: 'sell', sender_address: '0xsm1', bnb_amount: 0.001, token_amount: 0.5e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xlsd', ['_inflowEntities', '_inflowEventAt'], 'lsdState');
    reg(ops, '0xlsf', { createdAtMs: T0, totalSupply: 1e9, symbol: 'LF' });
    pt(ops, '0xlsf', { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, null, false, true);
    pt(ops, '0xlsf', { trade_type: 'sell', sender_address: '0xsm1', bnb_amount: 0.001, token_amount: 0.5e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 }, null, false, true);
    awt(ops, '0xlsf', { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1, price_accepted: true }, null, false);
    awt(ops, '0xlsf', { trade_type: 'sell', sender_address: '0xsm1', bnb_amount: 0.001, token_amount: 0.5e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1, price_accepted: false }, null, false);
    state(ops, '0xlsf', ['_inflowEntities', '_inflowEventAt'], 'lsfState');
    clearAllRosters(ops);

    return mkDef('fa-t4d-inflow-001', {
        ops,
        description: 'smartInflow #68：P7 接力 3 钱包（eventAt=T0+400000；ready offsets 0/59999/60000/60001=[1,1,1,0]；负差 1）+ 镜像正/逆序首见（共享实体 soldTok 后续卖两 key 同步）+ 镜像容差 0.101 并/0.102 不并 + 在场腿 0.05（残 4% 不触发/5% 恰线触发）+ 默认 ratio0 96% 清仓仍触发 + 链额 6 超帽/5 恰线 + 窗 619s 不触发/600s 恰线 + 价断崖 0.98 不触发/0.99 触发 + 名单 raw 门控（uppercase 不入）+ 卖不 eval / price=0 不扣 + write-once + price<=0/block=null 守卫 + P21 direct vs defer（outlier：direct ents 3/eventAt/ready1 vs defer ents [sm1,sm3]/null/0；低额卖单 direct soldTok 500000 vs defer 0）',
        notes: 'B1/P21：_noteSmartInflow 直推 price 段 B 无 outlier/chainLate/minBnb 门，defer 16.10 需 smartBotEligible（price_accepted && bnb>=0.002）；两路径分别录制不要求相等',
    });
}

function mapEntries(encMap) {
    if (!encMap || !encMap.$jsMap) throw new Error('期望 $jsMap');
    return new Map(encMap.$jsMap.map(([k, v]) => [k, v]));
}
function checkInflow001(fx) {
    const e = fx.expect;
    const ir = mapEntries(e.irState._inflowEntities);
    assertEq([...ir.keys()], ['0xsm1', '0xsm2', '0xsm3'], 'ir keys');
    assertEq(e.irState._inflowEventAt, T0 + 400000, 'ir eventAt');
    assertEq(ir.get('0xsm1'), { ts: T0 + 1000, blk: 1, price: 1e-9, amt: 0.1, firstTok: 1e8, boughtTok: 1e8, soldTok: 0 }, 'ir e1');
    assertEq(e.irOff0.smartInflowReady, 1, 'irOff0');
    assertEq(e.irOff59999.smartInflowReady, 1, 'irOff59999');
    assertEq(e.irOff60000.smartInflowReady, 1, 'irOff60000 闭');
    assertEq(e.irOff60001.smartInflowReady, 0, 'irOff60001 出窗');
    assertEq(e.irNeg.smartInflowReady, 1, 'irNeg');

    const im = mapEntries(e.imState._inflowEntities);
    assertEq([...im.keys()], ['0xSM', '0xW2'], 'im keys 到达序');
    assertEq(im.get('0xSM'), { ts: T0 + 1000, blk: 100, price: 1e-9, amt: 0.2, firstTok: 2e8, boughtTok: 2e8, soldTok: 0 }, 'im 镜像实体 首见 SM');
    assertEq(im.get('0xW2'), im.get('0xSM'), 'im 共享实体同值');
    const ims = mapEntries(e.imSold._inflowEntities);
    assertEq(ims.get('0xSM').soldTok, 5e7, 'imSold SM soldTok');
    assertEq(ims.get('0xW2').soldTok, 5e7, 'imSold W2 soldTok 共享引用');
    const im2 = mapEntries(e.im2State._inflowEntities);
    assertEq([...im2.keys()], ['0xW2', '0xSM'], 'im2 keys 到达序');
    assertEq(im2.get('0xW2').ts, T0 + 1050, 'im2 首见 W2 ts');
    assertEq(im2.get('0xW2').price, 1.001e-9, 'im2 首见 W2 price');
    assertEq(im2.get('0xSM'), im2.get('0xW2'), 'im2 共享同值');
    const imt = mapEntries(e.imtState._inflowEntities);
    assertEq([...imt.keys()], ['0xA', '0xB'], 'imt keys');
    assertEq(imt.get('0xA').amt, 0.201, 'imt 0.101 镜像合并 amt .201');
    assertEq(imt.get('0xB'), imt.get('0xA'), 'imt 共享');
    const imt2 = mapEntries(e.imt2State._inflowEntities);
    assertEq([...imt2.keys()], ['0xA', '0xB'], 'imt2 keys');
    assertEq(imt2.get('0xA').amt, 0.1, 'imt2 0.102 不并 A');
    assertEq(imt2.get('0xB').amt, 0.102, 'imt2 0.102 不并 B');
    assertEq(e.ip1State._inflowEventAt, null, 'ip1 残 4% 不触发');
    assertEq(e.ip2Build.smartInflowReady, 1, 'ip2 残 5% 恰线触发');
    assertEq(e.ip0State._inflowEventAt, T0 + 3000, 'ip0 默认 ratio 触发');
    assertEq(e.amt1State._inflowEventAt, null, 'amt1 6 超帽');
    assertEq(e.amt2State._inflowEventAt, T0 + 3000, 'amt2 恰 5 通过');
    assertEq(e.win1State._inflowEventAt, null, 'win1 619s 不触发');
    assertEq(e.win2State._inflowEventAt, T0 + 601000, 'win2 600s 恰线');
    assertEq(e.pc1State._inflowEventAt, null, 'pc1 0.98 断崖');
    assertEq(e.pc2State._inflowEventAt, T0 + 3000, 'pc2 0.99 通过');

    assertEq(e.rgUpper._inflowEntities, { $jsMap: [] }, 'rgUpper raw 门控不入');
    assertEq(mapEntries(e.rgLower._inflowEntities).size, 1, 'rgLower 入');
    assertEq(e.isiSmartLower, true, 'isiSmartLower');
    assertEq(e.isiSmartUpper, false, 'isiSmartUpper raw');
    assertEq(e.isiFamous, true, 'isiFamous');
    assertEq(e.isiOther, false, 'isiOther');

    assertEq(e.sellState._inflowEventAt, null, 'sell 不 eval');
    const sellE = mapEntries(e.sellState._inflowEntities);
    assertEq(sellE.get('0xs1').soldTok, 3e7, 'price=0 不扣，仅 3e7 扣');
    assertEq(e.sellAfterBuy._inflowEventAt, T0 + 3000, 'sellAfterBuy 触发');
    assertEq(e.woState._inflowEventAt, T0 + 3000, 'wo write-once 首事件');
    assertEq(mapEntries(e.woState._inflowEntities).size, 4, 'wo 4 实体');
    assertEq(e.guardState._inflowEntities, { $jsMap: [] }, 'guard 入口守卫');

    // P21 direct vs defer
    const dirE = mapEntries(e.dirState._inflowEntities);
    assertEq([...dirE.keys()], ['0xsm1', '0xsm2', '0xsm3'], 'P21 direct ents 3');
    assertEq(e.dirState._inflowEventAt, T0 + 3000, 'P21 direct eventAt +3000');
    assertEq(e.dirBuild.smartInflowReady, 1, 'P21 direct ready 1');
    assertEq(dirE.get('0xsm2').price, 1e-3, 'P21 direct sm2 outlier 仍建实体');
    const defE = mapEntries(e.defState._inflowEntities);
    assertEq([...defE.keys()], ['0xsm1', '0xsm3'], 'P21 defer ents [sm1,sm3]');
    assertEq(e.defState._inflowEventAt, null, 'P21 defer eventAt null');
    assertEq(e.defBuild.smartInflowReady, 0, 'P21 defer ready 0');
    assertEq(e.evalState._inflowEventAt, T0 + 3000, 'callEvalInflowEvent 直调触发 T0+3000');
    assertEq(e.evalOnceState._inflowEventAt, T0 + 9999, 'callEvalInflowEvent write-once 不覆盖');
    assertEq(mapEntries(e.lsdState._inflowEntities).get('0xsm1').soldTok, 500000, '低额卖单 direct soldTok 500000');
    assertEq(e.lsfState._inflowEntities.$jsMap[0][1].soldTok, 0, '低额卖单 defer soldTok 0');
}

// ───────────────────────── 12. fa-t4d-machine-001 ─────────────────────────

function buildMachine001() {
    const ops = [];
    const M = '0xm1';
    setRoster(ops, 'machine', [M]);
    reg(ops, '0xm', { createdAtMs: T0, totalSupply: 1e9, symbol: 'MC' });
    pt(ops, '0xm', { sender_address: M, bnb_amount: 0.2, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xm', { trade_type: 'sell', sender_address: M, bnb_amount: 0.05, token_amount: 5e5, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 1200, log_index: 1 });
    state(ops, '0xm', ['_machineFlowRing'], 'mState');
    patchSweepEmpty(ops, '0xm');
    build(ops, '0xm', T0 + 181000, 'mClosedBuy');
    build(ops, '0xm', T0 + 181200, 'mClosedSell');
    build(ops, '0xm', T0 + 181201, 'mOut');
    // neededKeys 占位
    buildNeeded(ops, '0xm', T0 + 181000, ['age'], 'mNeedAge');
    buildNeeded(ops, '0xm', T0 + 181000, ['machineNetBuy180'], 'mNeedSelf');

    // 裁剪 240s（ts < cutoff 严格）
    reg(ops, '0xm2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'M2' });
    pt(ops, '0xm2', { sender_address: M, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xm2', { sender_address: M, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 241001, log_index: 1 });
    state(ops, '0xm2', ['_machineFlowRing'], 'm2State');
    reg(ops, '0xm3', { createdAtMs: T0, totalSupply: 1e9, symbol: 'M3' });
    pt(ops, '0xm3', { sender_address: M, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xm3', { sender_address: M, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 241000, log_index: 1 });
    state(ops, '0xm3', ['_machineFlowRing'], 'm3State');

    // raw 大小写
    reg(ops, '0xmc', { createdAtMs: T0, totalSupply: 1e9, symbol: 'MC2' });
    pt(ops, '0xmc', { sender_address: '0xM1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xmc', { sender_address: '0xm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xmc', ['_machineFlowRing'], 'mcState');

    // 名单清空后值残留（状态驱动）；名单 null/空新建不写
    setRoster(ops, 'machine', null);
    patchSweepEmpty(ops, '0xm');
    build(ops, '0xm', T0 + 181000, 'mAfterClear');
    setRoster(ops, 'machine', []);
    build(ops, '0xm', T0 + 181000, 'mAfterEmpty');
    reg(ops, '0xm0', { createdAtMs: T0, totalSupply: 1e9, symbol: 'M0' });
    pt(ops, '0xm0', { sender_address: M, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    state(ops, '0xm0', ['_machineFlowRing'], 'm0State');
    patchSweepEmpty(ops, '0xm0');
    build(ops, '0xm0', T0 + 5000, 'm0Build');
    setRoster(ops, 'machine', null);

    return mkDef('fa-t4d-machine-001', {
        ops,
        description: 'machineNetBuy180 族：闭下界 180000（buy@1000 sell@1200：181000→0.15、181200→-0.05、181201→0）+ 环裁剪 240s（241001 删首行 vs 241000 保留）+ raw 名单写门（0xM1 不入/0xm1 入）+ 清空名单值残留 .15 + 空/未加载名单环空 0 + neededKeys 占位（[age]→0 / [machineNetBuy180]→.15）',
    });
}

function checkMachine001(fx) {
    const e = fx.expect;
    assertEq(e.mState._machineFlowRing, [{ ts: T0 + 1000, b: 0.2 }, { ts: T0 + 1200, b: -0.05 }], 'mState ring');
    assertEq(e.mClosedBuy.machineNetBuy180, 0.15, 'mClosedBuy 闭下界 .15');
    assertEq(e.mClosedSell.machineNetBuy180, -0.05, 'mClosedSell 仅卖 -.05');
    assertEq(e.mOut.machineNetBuy180, 0, 'mOut 0');
    assertEq(e.mNeedAge.machineNetBuy180, 0, 'mNeedAge 未请求 0');
    assertEq(e.mNeedSelf.machineNetBuy180, 0.15, 'mNeedSelf .15');
    assertEq(e.m2State._machineFlowRing, [{ ts: T0 + 241001, b: 0.1 }], 'm2State 241001 裁首行');
    assertEq(e.m3State._machineFlowRing.length, 2, 'm3State 241000 恰线保留');
    assertEq(e.mcState._machineFlowRing, [{ ts: T0 + 2000, b: 0.1 }], 'mcState raw 大写不入');
    assertEq(e.mAfterClear.machineNetBuy180, 0.15, 'mAfterClear 残留 .15');
    assertEq(e.mAfterEmpty.machineNetBuy180, 0.15, 'mAfterEmpty 残留 .15');
    assertEq(e.m0State._machineFlowRing, [], 'm0State 未加载不写');
    assertEq(e.m0Build.machineNetBuy180, 0, 'm0Build 0');
}

// ───────────────────────── 13. fa-t4d-dump-001 ─────────────────────────

function buildDump001() {
    const ops = [];
    // SAFUPILL 形状
    reg(ops, '0xsafu', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SAF' });
    pt(ops, '0xsafu', { sender_address: '0xf715', bnb_amount: 1.9702, token_amount: 1e6, price_bnb: 1e-6, block_number: 101, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xsafu', { sender_address: '0xf91a', bnb_amount: 4.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 101, timestamp: T0 + 1000, log_index: 2 });
    pt(ops, '0xsafu', { trade_type: 'sell', sender_address: '0xf91a', bnb_amount: 0.6166, token_amount: 3e5, price_bnb: 1e-6, block_number: 103, timestamp: T0 + 1900, log_index: 1 });
    pt(ops, '0xsafu', { trade_type: 'sell', sender_address: '0xf91a', bnb_amount: 0.7547, token_amount: 3e5, price_bnb: 1e-6, block_number: 108, timestamp: T0 + 4200, log_index: 1 });
    patchSweepEmpty(ops, '0xsafu');
    build(ops, '0xsafu', T0 + 4800, 'safu1');
    build(ops, '0xsafu', T0 + 11000, 'safu2');
    call(ops, 'callDumpScan', { token: '0xsafu' }, 'safuScan');
    state(ops, '0xsafu', ['_dumpBest', '_walletDump'], 'safuState');

    // tie 地址升序（0xa < 0xb），两种到达序
    for (const [tok, order] of [['0xtie1', [['0xb', 1], ['0xa', 2]]], ['0xtie2', [['0xa', 1], ['0xb', 2]]]]) {
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'TIE' });
        for (const [w, li] of order) {
            pt(ops, tok, { sender_address: w, bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: li });
        }
        pt(ops, tok, { trade_type: 'sell', sender_address: '0xa', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 4000, log_index: 1 });
        pt(ops, tok, { trade_type: 'sell', sender_address: '0xa', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 6, timestamp: T0 + 5000, log_index: 1 });
        pt(ops, tok, { trade_type: 'sell', sender_address: '0xb', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 2000, log_index: 1 });
        pt(ops, tok, { trade_type: 'sell', sender_address: '0xb', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 3000, log_index: 1 });
        patchSweepEmpty(ops, tok);
        build(ops, tok, T0 + 10000, tok === '0xtie1' ? 'tie1' : 'tie2');
        call(ops, 'callDumpScan', { token: tok }, tok === '0xtie1' ? 'tie1Scan' : 'tie2Scan');
        state(ops, tok, ['_dumpBest'], tok === '0xtie1' ? 'tie1State' : 'tie2State');
    }

    // 等额并列取链上序更早
    reg(ops, '0xearly', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EAR' });
    pt(ops, '0xearly', { sender_address: '0xw', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 10, timestamp: T0 + 1000, log_index: 5 });
    pt(ops, '0xearly', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 11, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xearly', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 12, timestamp: T0 + 3000, log_index: 1 });
    pt(ops, '0xearly', { sender_address: '0xw', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 9, timestamp: T0 + 900, log_index: 1 });
    patchSweepEmpty(ops, '0xearly');
    build(ops, '0xearly', T0 + 10000, 'early');
    state(ops, '0xearly', ['_walletDump', '_dumpBest'], 'earlyState');

    // 卖在大买之前 / 只卖 1 笔 / 更大买使旧卖失效
    reg(ops, '0xbefore', { createdAtMs: T0, totalSupply: 1e9, symbol: 'BEF' });
    pt(ops, '0xbefore', { sender_address: '0xw', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xbefore', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xbefore', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    pt(ops, '0xbefore', { sender_address: '0xw', bnb_amount: 3.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4000, log_index: 1 });
    patchSweepEmpty(ops, '0xbefore');
    build(ops, '0xbefore', T0 + 10000, 'before');
    call(ops, 'callDumpScan', { token: '0xbefore' }, 'beforeScan');
    reg(ops, '0xone', { createdAtMs: T0, totalSupply: 1e9, symbol: 'ONE' });
    pt(ops, '0xone', { sender_address: '0xw', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xone', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xone');
    build(ops, '0xone', T0 + 10000, 'one');
    reg(ops, '0xinvalid', { createdAtMs: T0, totalSupply: 1e9, symbol: 'INV' });
    pt(ops, '0xinvalid', { sender_address: '0xw', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xinvalid', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xinvalid', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    pt(ops, '0xinvalid', { sender_address: '0xw', bnb_amount: 2.5, token_amount: 1e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4000, log_index: 1 });
    patchSweepEmpty(ops, '0xinvalid');
    build(ops, '0xinvalid', T0 + 10000, 'invalid');

    // 无块号回退到达序
    reg(ops, '0xnb', { createdAtMs: T0, totalSupply: 1e9, symbol: 'NB' });
    pt(ops, '0xnb', { sender_address: '0xw', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: null, timestamp: T0 + 1000, log_index: null });
    pt(ops, '0xnb', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: null, timestamp: T0 + 2000, log_index: null });
    pt(ops, '0xnb', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: null, timestamp: T0 + 3000, log_index: null });
    patchSweepEmpty(ops, '0xnb');
    state(ops, '0xnb', ['_walletDump', '_dumpArrivalSeq', '_dumpBest'], 'nbState');
    build(ops, '0xnb', T0 + 10000, 'nb');

    // callDumpTouch 顶替/重扫（patch 种子）
    reg(ops, '0xdt', { createdAtMs: T0, totalSupply: 1e9, symbol: 'DT' });
    patch(ops, '0xdt', {
        _walletDump: new Map([
            ['0xa', { mb: 2, ms: 0, s1: { seq: 2, ts: T0 + 2000 }, s2: { seq: 1, ts: T0 + 1000 } }],
            ['0xb', { mb: 2, ms: 0, s1: { seq: 4, ts: T0 + 4000 }, s2: { seq: 3, ts: T0 + 3000 } }],
        ]),
        _dumpBest: null,
    });
    call(ops, 'callDumpTouch', { token: '0xdt', addr: '0xb' }, undefined);
    state(ops, '0xdt', ['_dumpBest'], 'dtAfterB');
    call(ops, 'callDumpTouch', { token: '0xdt', addr: '0xa' }, undefined);
    state(ops, '0xdt', ['_dumpBest'], 'dtAfterA');
    reg(ops, '0xdt2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'D2' });
    patch(ops, '0xdt2', {
        _walletDump: new Map([
            ['0xa', { mb: 2, ms: 0, s1: { seq: 2, ts: T0 + 2000 }, s2: { seq: 1, ts: T0 + 1000 } }],
            ['0xb', { mb: 0, ms: -Infinity, s1: null, s2: null }],
        ]),
        _dumpBest: { wallet: '0xb', mb: 2, lastSellTs: T0 + 3000 },
    });
    call(ops, 'callDumpTouch', { token: '0xdt2', addr: '0xb' }, undefined);
    state(ops, '0xdt2', ['_dumpBest'], 'dt2Rescan');

    // 确定性 150 事件：direct / two-phase / 4 乱序
    const rnd = mulberry32(0x5a5a);
    const wallets = ['0xdw0', '0xdw1', '0xdw2', '0xdw3', '0xdw4', '0xdw5'];
    const events = [];
    for (let i = 0; i < 150; i++) {
        let isBuy, bnb, tok;
        if (i < wallets.length) {
            isBuy = true; bnb = 2.5 + i * 0.1; tok = 1e6;
        } else {
            const r = rnd();
            isBuy = r < 0.5;
            bnb = isBuy ? (rnd() < 0.25 ? 2.0 : +((0.05 + rnd() * 1.5).toFixed(4))) : +((0.02 + rnd() * 0.5).toFixed(4));
            tok = Math.floor(1000 + rnd() * 1e6);
        }
        events.push({
            sender_address: wallets[i % wallets.length],
            trade_type: isBuy ? 'buy' : 'sell',
            bnb_amount: bnb,
            token_amount: tok,
            price_bnb: 1e-6,
            block_number: 100 + i,
            log_index: 1 + (i % 3),
            timestamp: T0 + 1000 + i * 1000,
            tx_hash: `0xranddump${i}`,
        });
    }
    const randTokens = [['0xrd', 'direct'], ['0xrf', 'twophase'], ['0xo0', 'perm'], ['0xo1', 'perm'], ['0xo2', 'perm'], ['0xo3', 'perm']];
    for (const [tok] of randTokens) {
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'RND' });
    }
    // direct
    for (const ev of events) pt(ops, '0xrd', ev);
    // two-phase（链序 apply）
    for (const ev of events) pt(ops, '0xrf', Object.assign({}, ev), null, false, true);
    for (const ev of events) awt(ops, '0xrf', Object.assign({}, ev, { price_accepted: true }));
    // 4 乱序排列
    for (let p = 0; p < 4; p++) {
        const tok = `0xo${p}`;
        for (const ev of events) pt(ops, tok, Object.assign({}, ev), null, false, true);
        const idx = events.map((_, i) => i);
        const pr = mulberry32(0x100 + p);
        for (let i = idx.length - 1; i > 0; i--) {
            const j = Math.floor(pr() * (i + 1));
            [idx[i], idx[j]] = [idx[j], idx[i]];
        }
        for (const i of idx) awt(ops, tok, Object.assign({}, events[i], { price_accepted: true }));
    }
    for (const [tok, tag] of [['0xrd', 'randDirect'], ['0xrf', 'randDefer'], ['0xo0', 'randO0'], ['0xo1', 'randO1'], ['0xo2', 'randO2'], ['0xo3', 'randO3']]) {
        patchSweepEmpty(ops, tok);
        build(ops, tok, T0 + 200000, tag);
        call(ops, 'callDumpScan', { token: tok }, `${tag}Scan`);
        state(ops, tok, ['_dumpBest'], `${tag}State`);
    }
    return mkDef('fa-t4d-dump-001', {
        ops,
        description: 'dump 族 #64–#65：SAFUPILL（4/0.6 与 6.8、firstBigBuyerHoldPct 100）+ tie 地址升序（0xa<0xb，正/倒序）+ 等额并列取链序更早（块9 li1 先于块10 li5）+ 卖在大买之前 null / 仅 1 卖 null / 更大买使旧卖失效 0 + 无块号到达序（arrival seq 1/2/3，sec 7.0）+ callDumpTouch 顶替（b→a tie）/重扫（当前最佳失格→_dumpScan 得 a）+ 150 事件 direct/two-phase/4 乱序：全部 _dumpBest≡_dumpScan 且 dumpingBuyer* 跨路径相等',
    });
}

function checkDump001(fx) {
    const e = fx.expect;
    const safu1 = getFactorSnap(fx, 'safu1');
    assertHasT4DKeys(safu1, 'safu1');
    assertEq(safu1.dumpingBuyerMaxBuyBnb, 4, 'safu1 max 4');
    assertEq(safu1.dumpingBuyerLastSellSec, 0.6, 'safu1 sec 0.6');
    assertEq(safu1.firstBigBuyerHoldPct, 100, 'safu1 firstBigBuyer 100');
    assertEq(e.safuState._dumpBest, { wallet: '0xf91a', mb: 4, lastSellTs: T0 + 4200 }, 'safuState best');
    assertEq(e.safuScan, { wallet: '0xf91a', mb: 4, lastSellTs: T0 + 4200 }, 'safuScan 等价');
    assertEq(getFactorSnap(fx, 'safu2').dumpingBuyerLastSellSec, 6.8, 'safu2 sec 6.8');

    for (const id of ['tie1', 'tie2']) {
        assertEq(getFactorSnap(fx, id).dumpingBuyerMaxBuyBnb, 2, `${id} max 2`);
        assertEq(getFactorSnap(fx, id).dumpingBuyerLastSellSec, 5, `${id} sec 5`);
        assertEq(e[`${id}State`]._dumpBest, { wallet: '0xa', mb: 2, lastSellTs: T0 + 5000 }, `${id} best 0xa`);
        assertEq(e[`${id}Scan`], e[`${id}State`]._dumpBest, `${id} scan==best`);
    }
    const er = e.earlyState._walletDump.$jsMap.find((x) => x[0] === '0xw')[1];
    assertEq(er.ms, 9 * 1e7 + 1, 'early 等额同额取更早 seq（9e7+1）');
    assertEq(getFactorSnap(fx, 'early').dumpingBuyerLastSellSec, 7, 'early sec 7');
    assertEq(getFactorSnap(fx, 'before').dumpingBuyerMaxBuyBnb, 0, 'before 0');
    assertEq(e.beforeScan, null, 'beforeScan null');
    assertEq(getFactorSnap(fx, 'one').dumpingBuyerMaxBuyBnb, 0, 'one 0');
    assertEq(getFactorSnap(fx, 'one').dumpingBuyerLastSellSec, null, 'one sec null');
    assertEq(getFactorSnap(fx, 'invalid').dumpingBuyerMaxBuyBnb, 0, 'invalid 0');
    assertEq(e.nbState._dumpArrivalSeq, 3, 'nb arrival seq 3');
    assertEq(e.nbState._dumpBest, { wallet: '0xw', mb: 2, lastSellTs: T0 + 3000 }, 'nb best');
    assertEq(getFactorSnap(fx, 'nb').dumpingBuyerLastSellSec, 7, 'nb sec 7');
    assertEq(e.dtAfterB._dumpBest, { wallet: '0xb', mb: 2, lastSellTs: T0 + 4000 }, 'dtAfterB');
    assertEq(e.dtAfterA._dumpBest, { wallet: '0xa', mb: 2, lastSellTs: T0 + 2000 }, 'dtAfterA 地址升序顶替');
    assertEq(e.dt2Rescan._dumpBest, { wallet: '0xa', mb: 2, lastSellTs: T0 + 2000 }, 'dt2Rescan 重扫');

    const d = getFactorSnap(fx, 'randDirect');
    assertHasT4DKeys(d, 'randDirect');
    for (const id of ['randDefer', 'randO0', 'randO1', 'randO2', 'randO3']) {
        const s = getFactorSnap(fx, id);
        assertEq(s.dumpingBuyerMaxBuyBnb, d.dumpingBuyerMaxBuyBnb, `${id} dumpMax 与 direct 相等（链序键无关到达序）`);
        assertEq(s.dumpingBuyerLastSellSec, d.dumpingBuyerLastSellSec, `${id} dumpSec 与 direct 相等`);
        assertEq(e[`${id}Scan`], e[`${id}State`]._dumpBest, `${id} scan==best`);
    }
    assertEq(e.randDirectScan, e.randDirectState._dumpBest, 'randDirect scan==best');
}

// ───────────────────────── 14. fa-t4d-misc-001 ─────────────────────────

function buildMisc001() {
    const ops = [];
    // dev P17
    reg(ops, '0xdev', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xcreator', createTxHash: '0xcreate', symbol: 'DEV' });
    pt(ops, '0xdev', { sender_address: '0xdev', bnb_amount: 1.0, token_amount: 90e6, tx_hash: '0xcreate', block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xdev', { sender_address: '0xbuddy', bnb_amount: 0.2, token_amount: 20e6, tx_hash: '0xcreate', block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xdev', { sender_address: '0xretail', bnb_amount: 0.3, token_amount: 30e6, tx_hash: '0xother', block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    patchSweepEmpty(ops, '0xdev');
    build(ops, '0xdev', T0 + 5000, 'dev1');
    pt(ops, '0xdev', { trade_type: 'sell', sender_address: '0xbuddy', bnb_amount: 0.1, token_amount: 20e6, tx_hash: '0xsell', block_number: 4, timestamp: T0 + 4000, log_index: 1 });
    build(ops, '0xdev', T0 + 5000, 'dev2');
    pt(ops, '0xdev', { sender_address: '0xdev', bnb_amount: 0.1, token_amount: 10e6, tx_hash: '0xother', block_number: 5, timestamp: T0 + 5000, log_index: 1 });
    build(ops, '0xdev', T0 + 5000, 'dev3');
    pt(ops, '0xdev', { trade_type: 'sell', sender_address: '0xdev', bnb_amount: 0.1, token_amount: 100e6, tx_hash: '0xsell2', block_number: 6, timestamp: T0 + 6000, log_index: 1 });
    build(ops, '0xdev', T0 + 5000, 'dev4');
    state(ops, '0xdev', ['_devSelfBuyTokens', '_devWallets', '_walletNetTokens'], 'devState');

    reg(ops, '0xdev2', { createdAtMs: T0, totalSupply: 0, creatorAddress: '0xcr2', createTxHash: '0xc2', symbol: 'D2' });
    pt(ops, '0xdev2', { sender_address: '0xd2', bnb_amount: 0.1, token_amount: 10e6, tx_hash: '0xc2', block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xdev2');
    build(ops, '0xdev2', T0 + 5000, 'devSup0');

    reg(ops, '0xdev3', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xcr3', symbol: 'D3' });
    pt(ops, '0xdev3', { sender_address: '0xcr3', bnb_amount: 0.1, token_amount: 90e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xdev3');
    build(ops, '0xdev3', T0 + 5000, 'devNoCreateTx');

    reg(ops, '0xdev5', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xcr5', createTxHash: '0xCreate', symbol: 'D5' });
    pt(ops, '0xdev5', { sender_address: '0xd5', bnb_amount: 0.1, token_amount: 10e6, tx_hash: '0xcreate', block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xdev5');
    build(ops, '0xdev5', T0 + 5000, 'devCaseTx');

    // prune + 重注册（自买从 0 起）
    reg(ops, '0xdev4', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xcr4', createTxHash: '0xcreate4', symbol: 'D4' });
    pt(ops, '0xdev4', { sender_address: '0xd4', bnb_amount: 0.1, token_amount: 10e6, tx_hash: '0xcreate4', block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xdev4');
    build(ops, '0xdev4', T0 + 5000, 'dev4BeforePrune');
    call(ops, 'pruneStaleTokens', { maxAgeMs: 1000, heldTokens: [], nowMs: T0 + 100000 }, 'dev4Pruned');
    reg(ops, '0xdev4', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xcr4', createTxHash: '0xcreate4', symbol: 'D4' });
    pt(ops, '0xdev4', { sender_address: '0xcr4', bnb_amount: 0.1, token_amount: 10e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xdev4');
    build(ops, '0xdev4', T0 + 5000, 'dev4AfterPrune');

    // firstBigBuyer P9（T4b 写点集成 + patch 只读公式）
    reg(ops, '0xfb', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FB' });
    pt(ops, '0xfb', { sender_address: '0xA', bnb_amount: 0.299, token_amount: 50e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xfb');
    build(ops, '0xfb', T0 + 5000, 'fb1');
    pt(ops, '0xfb', { sender_address: '0xB', bnb_amount: 0.3, token_amount: 0, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    build(ops, '0xfb', T0 + 5000, 'fb2');
    pt(ops, '0xfb', { sender_address: '0xC', bnb_amount: 0.3, token_amount: 50e6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    build(ops, '0xfb', T0 + 5000, 'fb3');
    state(ops, '0xfb', ['_firstBigBuyer'], 'fbState3');
    pt(ops, '0xfb', { trade_type: 'sell', sender_address: '0xC', bnb_amount: 0.1, token_amount: 40e6, block_number: 4, timestamp: T0 + 4000, log_index: 1 });
    build(ops, '0xfb', T0 + 5000, 'fb4');

    reg(ops, '0xfbA', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FA' });
    pt(ops, '0xfbA', { sender_address: '0xA', bnb_amount: 0.5, token_amount: 50e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xfbA', { sender_address: '0xB', bnb_amount: 0.4, token_amount: 40e6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xfbA', ['_firstBigBuyer'], 'fbOrderA');
    reg(ops, '0xfbb', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FBB' });
    pt(ops, '0xfbb', { sender_address: '0xB', bnb_amount: 0.4, token_amount: 40e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xfbb', { sender_address: '0xA', bnb_amount: 0.5, token_amount: 50e6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xfbb', ['_firstBigBuyer'], 'fbOrderB');

    reg(ops, '0xfp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FP' });
    patch(ops, '0xfp', {
        _walletNetTokens: new Map([['0xW', 10e6], ['0xw', 5e6], ['0xneg', -10e6], ['0xbig', 80e6]]),
        _firstBigBuyer: { wallet: '0xW', tokens: 50e6 },
    });
    patchSweepEmpty(ops, '0xfp');
    build(ops, '0xfp', T0 + 5000, 'fp1');
    patch(ops, '0xfp', { _firstBigBuyer: { wallet: '0xw', tokens: 10e6 } });
    build(ops, '0xfp', T0 + 5000, 'fp2');
    patch(ops, '0xfp', { _firstBigBuyer: { wallet: '0xneg', tokens: 50e6 } });
    build(ops, '0xfp', T0 + 5000, 'fp3');
    patch(ops, '0xfp', { _firstBigBuyer: { wallet: '0xbig', tokens: 50e6 } });
    build(ops, '0xfp', T0 + 5000, 'fp4');
    patch(ops, '0xfp', { _firstBigBuyer: { wallet: '0xW', tokens: 0 } });
    build(ops, '0xfp', T0 + 5000, 'fp5');
    patch(ops, '0xfp', { _firstBigBuyer: { wallet: '0xW', tokens: -5 } });
    build(ops, '0xfp', T0 + 5000, 'fp6');
    patch(ops, '0xfp', { _firstBigBuyer: { wallet: '0xmissing', tokens: 50e6 } });
    build(ops, '0xfp', T0 + 5000, 'fp7');
    patch(ops, '0xfp', { _firstBigBuyer: null });
    build(ops, '0xfp', T0 + 5000, 'fp8');

    // bigBuyers P10
    reg(ops, '0xbb', { createdAtMs: T0, totalSupply: 1e9, symbol: 'BB' });
    pt(ops, '0xbb', { sender_address: '0xA', bnb_amount: 0.19, token_amount: 20000, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xbb');
    build(ops, '0xbb', T0 + 5000, 'bb1');
    pt(ops, '0xbb', { trade_type: 'sell', sender_address: '0xA', bnb_amount: 0.01, token_amount: 10000, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    build(ops, '0xbb', T0 + 5000, 'bb2');
    pt(ops, '0xbb', { trade_type: 'sell', sender_address: '0xA', bnb_amount: 0.01, token_amount: 5000, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    build(ops, '0xbb', T0 + 5000, 'bb3');
    pt(ops, '0xbb', { sender_address: '0xA', bnb_amount: 0.01, token_amount: 20000, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4000, log_index: 1 });
    build(ops, '0xbb', T0 + 5000, 'bb4');
    reg(ops, '0xbb2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'B2' });
    pt(ops, '0xbb2', { sender_address: '0xB', bnb_amount: 0.189, token_amount: 20000, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xbb2');
    build(ops, '0xbb2', T0 + 5000, 'bb5');
    pt(ops, '0xbb2', { sender_address: '0xB', bnb_amount: 0.001, token_amount: 20000, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    build(ops, '0xbb2', T0 + 5000, 'bb6');

    // bigBuyers 参数覆盖实例（min 0.2 / holderDust 0.5）
    newFa(ops, 'bbp', cfg({ fourmemeWs: { factorParams: { bigBuyerCohortMinBnb: 0.2, holderDustBnb: 0.5 } } }), T0);
    reg(ops, '0xbbp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'BP' }, 'bbp');
    pt(ops, '0xbbp', { sender_address: '0xA', bnb_amount: 0.19, token_amount: 100000, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, 'bbp');
    patchSweepEmpty(ops, '0xbbp', 'bbp');
    build(ops, '0xbbp', T0 + 5000, 'bbp1', 'bbp');
    pt(ops, '0xbbp', { sender_address: '0xA', bnb_amount: 0.02, token_amount: 110000, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 }, 'bbp');
    build(ops, '0xbbp', T0 + 5000, 'bbp2', 'bbp');
    // bigBuyers G 段（holderDust 15 → 15M tokens）
    newFa(ops, 'bbg', cfg({ fourmemeWs: { factorParams: { holderDustBnb: 15 } } }), T0);
    reg(ops, '0xbbg', { createdAtMs: T0, totalSupply: 1e9, symbol: 'BG' }, 'bbg');
    pt(ops, '0xbbg', { sender_address: '0xB', bnb_amount: 0.15, token_amount: 20e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, 'bbg');
    pt(ops, '0xbbg', { sender_address: '0xB', bnb_amount: 0.30, token_amount: 20e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 }, 'bbg');
    pt(ops, '0xbbg', { sender_address: '0xA', bnb_amount: 0.10, token_amount: 20e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 }, 'bbg');
    pt(ops, '0xbbg', { sender_address: '0xA', bnb_amount: 0.15, token_amount: 20e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4000, log_index: 1 }, 'bbg');
    patchSweepEmpty(ops, '0xbbg', 'bbg');
    build(ops, '0xbbg', T0 + 5000, 'bbg1', 'bbg');
    pt(ops, '0xbbg', { trade_type: 'sell', sender_address: '0xB', bnb_amount: 0.05, token_amount: 30e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 5000, log_index: 1 }, 'bbg');
    build(ops, '0xbbg', T0 + 5000, 'bbg2', 'bbg');
    pt(ops, '0xbbg', { sender_address: '0xB', bnb_amount: 0.05, token_amount: 110e6, price_bnb: 1e-6, block_number: 6, timestamp: T0 + 6000, log_index: 1 }, 'bbg');
    build(ops, '0xbbg', T0 + 5000, 'bbg3', 'bbg');
    ops.push({ op: 'useInstance', instance: 'default' });

    // P18 smartBot / sniper
    setRoster(ops, 'smartBot', ['0xSbA', '0xSbB']); // raw 原样（大写保留）
    reg(ops, '0xsb1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SB1' });
    pt(ops, '0xsb1', { sender_address: '0xSbA', bnb_amount: 0.019, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xsb1');
    build(ops, '0xsb1', T0 + 5000, 'sb1');
    pt(ops, '0xsb1', { sender_address: '0xSbA', bnb_amount: 0.001, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    build(ops, '0xsb1', T0 + 5000, 'sb2');
    pt(ops, '0xsb1', { sender_address: '0xSbA', bnb_amount: 0.002, token_amount: 1e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    build(ops, '0xsb1', T0 + 5000, 'sb3');
    reg(ops, '0xsb2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SB2' });
    pt(ops, '0xsb2', { sender_address: '0xSbA', bnb_amount: 0.01, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xsb2', { sender_address: '0xSbA', bnb_amount: 0.01, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xsb2', { sender_address: '0xSbB', bnb_amount: 0.02, token_amount: 1e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    patchSweepEmpty(ops, '0xsb2');
    build(ops, '0xsb2', T0 + 5000, 'sb4');

    reg(ops, '0xsn20', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SN20' });
    for (let i = 0; i < 20; i++) {
        pt(ops, '0xsn20', { sender_address: `0xw${i}`, bnb_amount: 0.1, token_amount: (30 - i) * 1e6, price_bnb: 1e-6, block_number: 1 + i, timestamp: T0 + 1000 + i, log_index: 1 });
    }
    patchSweepEmpty(ops, '0xsn20');
    setRoster(ops, 'sniper', ['0xw1']);
    build(ops, '0xsn20', T0 + 50000, 'sn20');

    // gmgnEntry 全分支
    reg(ops, '0xge', { createdAtMs: T0, totalSupply: 1e9, symbol: 'GE' });
    patchSweepEmpty(ops, '0xge');
    build(ops, '0xge', T0 + 5000, 'geDefault');
    call(ops, 'setGmgnEntryFactors', { token: '0xge', snapshot: { state: 'entered', smartWallets: 2, whaleWallets: 1, renownedWallets: 0 } }, 'geSetEntered');
    call(ops, 'getGmgnEntryFactors', { token: '0xge' }, 'geGetEntered');
    build(ops, '0xge', T0 + 5000, 'geEntered');
    call(ops, 'setGmgnEntryFactors', { token: '0xge', snapshot: { state: 'none', smartWallets: 0, whaleWallets: 0, renownedWallets: 0 } }, 'geSetNone');
    build(ops, '0xge', T0 + 5000, 'geNone');
    call(ops, 'setGmgnEntryFactors', { token: '0xge', snapshot: { state: 'unknown' } }, 'geSetUnknown');
    build(ops, '0xge', T0 + 5000, 'geUnknown');
    call(ops, 'setGmgnEntryFactors', { token: '0xge', snapshot: { state: 'unknown', smartWallets: 5, whaleWallets: 6, renownedWallets: 7 } }, 'geSetUnknownCounts');
    build(ops, '0xge', T0 + 5000, 'geUnknownCounts');
    call(ops, 'setGmgnEntryFactors', { token: '0xge', snapshot: {} }, 'geSetEmptyObj');
    build(ops, '0xge', T0 + 5000, 'geEmptyObj');
    call(ops, 'clearGmgnEntryFactors', { token: '0xge' }, 'geClearBeforeUpper');
    call(ops, 'setGmgnEntryFactors', { token: '0xGE', snapshot: { state: 'entered', smartWallets: 1, whaleWallets: 1, renownedWallets: 1 } }, 'geSetUpperToken');
    build(ops, '0xge', T0 + 5000, 'geUpperToken');
    call(ops, 'clearGmgnEntryFactors', { token: '0xGE' }, 'geClearUpper');
    call(ops, 'setGmgnEntryFactors', { token: '0xge', snapshot: { state: 'entered', smartWallets: 2, whaleWallets: 1, renownedWallets: 0 } }, 'geSetAgain');
    patch(ops, '0xge', { tokenAddress: null });
    build(ops, '0xge', T0 + 5000, 'geNoAddr');
    patch(ops, '0xge', { tokenAddress: '0xge' });
    build(ops, '0xge', T0 + 5000, 'geAltKeyIgnored');
    call(ops, 'clearGmgnEntryFactors', { token: '0xge' }, 'geClear');
    call(ops, 'getGmgnEntryFactors', { token: '0xge' }, 'geGetCleared');
    build(ops, '0xge', T0 + 5000, 'geCleared');
    call(ops, 'clearGmgnEntryFactors', { token: '0xge' }, 'geClearAgain');
    call(ops, 'setGmgnEntryFactors', { token: '', snapshot: { state: 'entered', smartWallets: 1, whaleWallets: 1, renownedWallets: 1 } }, 'geSetEmptyToken');

    return mkDef('fa-t4d-misc-001', {
        ops,
        description: 'misc：dev P17（createTx 自买 11/11→Buddy 卖 9→Dev 买 10→Dev 卖 0；supply0 null/null；无 createTx 0/9；case 严格 tx_hash 不匹配；prune+重注册 self 0）; firstBigBuyer P9（T4b 写点集成：0.299 null / 0.3 tokenAmount0 null / 0.3 50M→100 / 卖 40M→20；到达序 A/B latch 不同；patch 只读公式 20/50/-20/160/tokens0 null/tokens-5 null/缺 net 0/无 latch null）; bigBuyers P10（0.19 入队 held1→卖 10k held0→卖 5k held0→买 0.01 held1；0.189 不入/0.19 恰线入；参数覆盖 0.2/0.5→held0；G 段 2/2→1→2）; smartBot P18（0.019→0；.001 不可靠不累；+.002→1；两钱包 2）; sniper top20 7.0731707…; gmgnEntry 全分支（默认/entered/none/unknown/unknown+counts/{}/大写 token 不匹配/tokenAddress null/clear/再 clear false/空 token false；{} 三计数 $jsUndefined 为 jsOnly 约定 Q2）',
        notes: 'gmgnEntry {} 快照三计数为 JS undefined（$jsUndefined，spec §10.6 Q2 jsOnly 约定；Rust typed snapshot 可用 Option 或对该 expectId 跳过）；gmgnEntry 5 键与 set/get/clear API 归 T4d 单一实现',
    });
}

function checkMisc001(fx) {
    const e = fx.expect;
    assertEq(getFactorSnap(fx, 'dev1').devSelfBuySupplyPct, 11, 'dev1 self 11');
    assertEq(getFactorSnap(fx, 'dev1').devHoldSupplyPct, 11, 'dev1 hold 11');
    assertEq(getFactorSnap(fx, 'dev2').devSelfBuySupplyPct, 11, 'dev2 self 11');
    assertEq(getFactorSnap(fx, 'dev2').devHoldSupplyPct, 9, 'dev2 hold 9');
    assertEq(getFactorSnap(fx, 'dev3').devSelfBuySupplyPct, 11, 'dev3 self 11');
    assertEq(getFactorSnap(fx, 'dev3').devHoldSupplyPct, 10, 'dev3 hold 10');
    assertEq(getFactorSnap(fx, 'dev4').devSelfBuySupplyPct, 11, 'dev4 self 11');
    assertEq(getFactorSnap(fx, 'dev4').devHoldSupplyPct, 0, 'dev4 hold 0');
    assertEq(e.devState._devSelfBuyTokens, 110e6, 'devState self tokens 110M');
    assertEq(e.devState._devWallets, { $jsSet: ['0xcreator', '0xdev', '0xbuddy'] }, 'devState devWallets lower');
    assertEq(getFactorSnap(fx, 'devSup0').devSelfBuySupplyPct, null, 'devSup0 self null');
    assertEq(getFactorSnap(fx, 'devSup0').devHoldSupplyPct, null, 'devSup0 hold null');
    assertEq(getFactorSnap(fx, 'devNoCreateTx').devSelfBuySupplyPct, 0, 'devNoCreateTx self 0');
    assertEq(getFactorSnap(fx, 'devNoCreateTx').devHoldSupplyPct, 9, 'devNoCreateTx hold 9');
    assertEq(getFactorSnap(fx, 'devCaseTx').devSelfBuySupplyPct, 0, 'devCaseTx tx_hash 严格不等');
    assertEq(getFactorSnap(fx, 'dev4BeforePrune').devSelfBuySupplyPct, 1, 'dev4BeforePrune self 1');
    assertEq(e.dev4Pruned, 5, 'dev4Pruned 5（前 5 个未持仓 token 全部过期）');
    assertEq(getFactorSnap(fx, 'dev4AfterPrune').devSelfBuySupplyPct, 0, 'dev4AfterPrune self 0');
    assertEq(getFactorSnap(fx, 'dev4AfterPrune').devHoldSupplyPct, 1, 'dev4AfterPrune hold 1');

    assertEq(getFactorSnap(fx, 'fb1').firstBigBuyerHoldPct, null, 'fb1 null');
    assertEq(getFactorSnap(fx, 'fb2').firstBigBuyerHoldPct, null, 'fb2 tokenAmount0 null');
    assertEq(getFactorSnap(fx, 'fb3').firstBigBuyerHoldPct, 100, 'fb3 100');
    assertEq(e.fbState3._firstBigBuyer, { wallet: '0xC', tokens: 50e6 }, 'fbState3 latch C');
    assertEq(getFactorSnap(fx, 'fb4').firstBigBuyerHoldPct, 20, 'fb4 20');
    assertEq(e.fbOrderA._firstBigBuyer.wallet, '0xA', 'fbOrderA A');
    assertEq(e.fbOrderB._firstBigBuyer.wallet, '0xB', 'fbOrderB B');
    const fpHold = { fp1: 20, fp2: 50, fp3: -20, fp4: 160, fp5: null, fp6: null, fp7: 0, fp8: null };
    for (const [id, v] of Object.entries(fpHold)) assertEq(getFactorSnap(fx, id).firstBigBuyerHoldPct, v, `${id} hold ${v}`);

    assertEq(getFactorSnap(fx, 'bb1').bigBuyersCount, 1, 'bb1 count1');
    assertEq(getFactorSnap(fx, 'bb1').bigBuyersHeldDust, 1, 'bb1 held1');
    assertEq(getFactorSnap(fx, 'bb2').bigBuyersHeldDust, 0, 'bb2 held0');
    assertEq(getFactorSnap(fx, 'bb3').bigBuyersHeldDust, 0, 'bb3 held0');
    assertEq(getFactorSnap(fx, 'bb4').bigBuyersHeldDust, 1, 'bb4 held1');
    assertEq(getFactorSnap(fx, 'bb4').bigBuyersCount, 1, 'bb4 count1');
    assertEq(getFactorSnap(fx, 'bb5').bigBuyersCount, 0, 'bb5 0.189 不入');
    assertEq(getFactorSnap(fx, 'bb6').bigBuyersCount, 1, 'bb6 0.19 恰线入');
    assertEq(getFactorSnap(fx, 'bbp1').bigBuyersCount, 0, 'bbp1 count0');
    assertEq(getFactorSnap(fx, 'bbp2').bigBuyersCount, 1, 'bbp2 count1');
    assertEq(getFactorSnap(fx, 'bbp2').bigBuyersHeldDust, 0, 'bbp2 held0（210k<500k dust）');
    assertEq(getFactorSnap(fx, 'bbg1').bigBuyersCount, 2, 'bbg1 count2');
    assertEq(getFactorSnap(fx, 'bbg1').bigBuyersHeldDust, 2, 'bbg1 held2');
    assertEq(getFactorSnap(fx, 'bbg2').bigBuyersHeldDust, 1, 'bbg2 held1');
    assertEq(getFactorSnap(fx, 'bbg3').bigBuyersHeldDust, 2, 'bbg3 held2');

    assertEq(getFactorSnap(fx, 'sb1').smartBotCount, 0, 'sb1 0.019 alone 0');
    assertEq(getFactorSnap(fx, 'sb2').smartBotCount, 0, 'sb2 .001 不可靠');
    assertEq(getFactorSnap(fx, 'sb3').smartBotCount, 1, 'sb3 .021→1');
    assertEq(getFactorSnap(fx, 'sb4').smartBotCount, 2, 'sb4 2');
    assertClose(getFactorSnap(fx, 'sn20').sniperHolderShare, 2900 / 410, 'sn20 sniper 7.073170731707317');
    assertEq(e.sn20.sniperHolderShare, 7.073170731707316, 'sn20 原值不舍入（spec P18 7.073170731707316）');

    // gmgnEntry 五键
    const geCheck = (id, checked, present, smart, whale, renowned) => {
        const f = getFactorSnap(fx, id);
        assertEq(f.gmgnEntryChecked, checked, `${id}.checked`);
        assertEq(f.gmgnEntryPresent, present, `${id}.present`);
        assertEq(f.gmgnEntrySmartWallets, smart, `${id}.smart`);
        assertEq(f.gmgnEntryWhaleWallets, whale, `${id}.whale`);
        assertEq(f.gmgnEntryRenownedWallets, renowned, `${id}.renowned`);
    };
    geCheck('geDefault', 0, null, null, null, null);
    assertEq(e.geSetEntered, true, 'geSetEntered true');
    assertEq(e.geGetEntered, { state: 'entered', smartWallets: 2, whaleWallets: 1, renownedWallets: 0 }, 'geGetEntered');
    geCheck('geEntered', 1, 1, 2, 1, 0);
    geCheck('geNone', 1, 0, 0, 0, 0);
    geCheck('geUnknown', 1, null, null, null, null);
    geCheck('geUnknownCounts', 1, null, null, null, null);
    assertEq(e.geSetEmptyObj, true, 'geSetEmptyObj true');
    assertEq(e.geClearBeforeUpper, true, 'geClearBeforeUpper true');
    geCheck('geEmptyObj', 1, null, { $jsUndefined: true }, { $jsUndefined: true }, { $jsUndefined: true });
    assertEq(e.geSetUpperToken, true, 'geSetUpperToken true');
    geCheck('geUpperToken', 0, null, null, null, null);
    assertEq(e.geClearUpper, true, 'geClearUpper true');
    assertEq(e.geSetAgain, true, 'geSetAgain true');
    geCheck('geNoAddr', 0, null, null, null, null);
    geCheck('geAltKeyIgnored', 1, 1, 2, 1, 0);
    assertEq(e.geClear, true, 'geClear true');
    assertEq(e.geGetCleared, null, 'geGetCleared null');
    geCheck('geCleared', 0, null, null, null, null);
    assertEq(e.geClearAgain, false, 'geClearAgain false');
    assertEq(e.geSetEmptyToken, false, 'geSetEmptyToken false');
}

// ───────────────────────── 15. fa-t4d-case-001 ─────────────────────────

function buildCase001() {
    const ops = [];
    // A smartBot raw（不 lowercase 名单，写点 raw）
    clearAllRosters(ops);
    setRoster(ops, 'smartBot', ['0xSmartBot']);
    reg(ops, '0xc1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C1' });
    pt(ops, '0xc1', { sender_address: '0xSmartBot', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc1', { sender_address: '0xsmartbot', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xc1');
    build(ops, '0xc1', T0 + 5000, 'c1');

    // B sniper raw
    clearAllRosters(ops);
    setRoster(ops, 'sniper', ['0xSniper']);
    reg(ops, '0xc2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C2' });
    pt(ops, '0xc2', { sender_address: '0xSniper', bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc2', { sender_address: '0xsniper', bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xc2');
    build(ops, '0xc2', T0 + 5000, 'c2');

    // C gmgnProfiled：名单 lowercase，写点 raw
    clearAllRosters(ops);
    setRoster(ops, 'gmgnProfiled', ['0xProfiled']);
    reg(ops, '0xc3', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C3' });
    pt(ops, '0xc3', { sender_address: '0xprofiled', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc3', { sender_address: '0xProfiled', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xc3');
    build(ops, '0xc3', T0 + 5000, 'c3');

    // D machine raw
    clearAllRosters(ops);
    setRoster(ops, 'machine', ['0xMachine']);
    reg(ops, '0xc4', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C4' });
    pt(ops, '0xc4', { sender_address: '0xMachine', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc4', { sender_address: '0xmachine', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xc4', ['_machineFlowRing'], 'c4State');
    patchSweepEmpty(ops, '0xc4');
    build(ops, '0xc4', T0 + 5000, 'c4');

    // E inflow raw
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xfamous']);
    setRoster(ops, 'smartMoney', ['0xsmart']);
    reg(ops, '0xc5', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C5' });
    pt(ops, '0xc5', { sender_address: '0xFamous', bnb_amount: 0.1, token_amount: 1e8, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc5', { sender_address: '0xfamous', bnb_amount: 0.1, token_amount: 1e8, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xc5', ['_inflowEntities'], 'c5State');
    patchSweepEmpty(ops, '0xc5');
    build(ops, '0xc5', T0 + 5000, 'c5');
    call(ops, 'callIsInflowWallet', { wallet: '0xFamous' }, 'c5iUpper');
    call(ops, 'callIsInflowWallet', { wallet: '0xfamous' }, 'c5iLower');

    // F famous 混合（raw: any/big/near/zone/earlyFam；lower: lifetime/participant/group/read）
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xfamous']);
    setRoster(ops, 'famousBehavior', { '0xFAMOUS': 'swing' });
    reg(ops, '0xc6', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C6' });
    pt(ops, '0xc6', { sender_address: '0xFamous', bnb_amount: 0.3, token_amount: 1e6, price_bnb: FM * 1.2, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xc6');
    build(ops, '0xc6', T0 + 5000, 'c6');
    state(ops, '0xc6', ['_earlyBuyBnb', '_earlyFamousBuyBnb', '_famousLifetimeBuyBnb', '_famousLifetimeBuyWallets',
        '_famousGrpBuyWallets', '_famousGrpPosNet', '_famousNearLaunchBuys', '_famousLaunchZoneBuyBnb',
        '_famousAnyBuyLastAt', '_famousBigBuyLastAt'], 'c6State');

    // G follow lowercase（大小写不敏感）
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xfamous']);
    reg(ops, '0xc7', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C7' });
    pt(ops, '0xc7', { sender_address: '0xFamous', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc7', { sender_address: '0xFollower', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 1500, log_index: 1 });
    patchSweepEmpty(ops, '0xc7');
    build(ops, '0xc7', T0 + 5000, 'c7');

    // H smartPos lowercase
    clearAllRosters(ops);
    setRoster(ops, 'smartMoney', ['0xsmart']);
    reg(ops, '0xc8', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C8' });
    pt(ops, '0xc8', { sender_address: '0xSmart', bnb_amount: 1.0, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    state(ops, '0xc8', ['_smartPosPeak'], 'c8State');
    patchSweepEmpty(ops, '0xc8');
    build(ops, '0xc8', T0 + 5000, 'c8');

    // I famousGrpPosNet lowercase + behavior setter lowercase keys
    clearAllRosters(ops);
    setRoster(ops, 'famousCopy', ['0xfamous']);
    setRoster(ops, 'famousBehavior', { '0xFAMOUS': 'swing' });
    reg(ops, '0xc9', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C9' });
    pt(ops, '0xc9', { sender_address: '0xFamous', bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    state(ops, '0xc9', ['_famousGrpPosNet', '_famousGrpBuyWallets'], 'c9State');
    patchSweepEmpty(ops, '0xc9');
    build(ops, '0xc9', T0 + 5000, 'c9');

    // J 读点名单 lower vs walletNet raw uppercase
    clearAllRosters(ops);
    setRosters(ops, {
        copy: ['0xw1'], famousCopy: ['0xw1'], notorious: ['0xw1'], cheatCrew: ['0xw1'],
        sybil: ['0xw1'], smartMoney: ['0xw1'],
    });
    reg(ops, '0xc10', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C10' });
    pt(ops, '0xc10', { sender_address: '0xW1', bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xc10');
    build(ops, '0xc10', T0 + 5000, 'c10');

    // K dev lowercase
    clearAllRosters(ops);
    reg(ops, '0xc11', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xCreator', createTxHash: '0xCreaTe', symbol: 'C11' });
    pt(ops, '0xc11', { sender_address: '0xDev', bnb_amount: 0.1, token_amount: 10e6, tx_hash: '0xCreaTe', price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc11', { sender_address: '0xCreator', bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xc11', { sender_address: '0xDev', bnb_amount: 0.05, token_amount: 5e6, tx_hash: '0xcreate', price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    state(ops, '0xc11', ['_devWallets', '_devSelfBuyTokens'], 'c11State');
    patchSweepEmpty(ops, '0xc11');
    build(ops, '0xc11', T0 + 5000, 'c11');

    // L firstBigBuyer raw
    reg(ops, '0xc12', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C12' });
    pt(ops, '0xc12', { sender_address: '0xW', bnb_amount: 0.5, token_amount: 50e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc12', { sender_address: '0xw', bnb_amount: 0.4, token_amount: 40e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    state(ops, '0xc12', ['_firstBigBuyer'], 'c12State');
    patchSweepEmpty(ops, '0xc12');
    build(ops, '0xc12', T0 + 5000, 'c12');

    // M dump raw/tie
    reg(ops, '0xc13', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C13' });
    pt(ops, '0xc13', { sender_address: '0xW', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xc13', { sender_address: '0xw', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 2 });
    pt(ops, '0xc13', { trade_type: 'sell', sender_address: '0xW', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xc13', { trade_type: 'sell', sender_address: '0xW', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    pt(ops, '0xc13', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4000, log_index: 1 });
    pt(ops, '0xc13', { trade_type: 'sell', sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 5000, log_index: 1 });
    state(ops, '0xc13', ['_walletDump', '_dumpBest'], 'c13State');
    patchSweepEmpty(ops, '0xc13');
    build(ops, '0xc13', T0 + 10000, 'c13');

    // N inflow helper raw key
    reg(ops, '0xc14', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C14' });
    call(ops, 'callNoteSmartInflow', { token: '0xc14', wallet: '0xSM', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1, isBuy: true }, undefined);
    call(ops, 'callNoteSmartInflow', { token: '0xc14', wallet: '0xsm', priceBnb: 1e-9, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 1000, blockNumber: 1, isBuy: true }, undefined);
    state(ops, '0xc14', ['_inflowEntities'], 'c14State');

    // O routed raw key + router trader 大小写不敏感
    clearAllRosters(ops);
    reg(ops, '0xc15', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C15' });
    pt(ops, '0xc15', { sender_address: '0xRouteW', trader_address: ROUTER.toUpperCase(), bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    state(ops, '0xc15', ['_walletRoutedBuyBnb'], 'c15State');
    patchSweepEmpty(ops, '0xc15');
    build(ops, '0xc15', T0 + 5000, 'c15');

    return mkDef('fa-t4d-case-001', {
        ops,
        description: '§2.6 大小写矩阵逐行：smartBot raw 精确（0xSmartBot 计/0xsmartbot 漏）；sniper raw（0xSniper 计 → 50%）；gmgnProfiled 名单 lower/写 raw（0xprofiled 计、0xProfiled 漏 → 50%）；machine raw 写门（仅 0xmachine 入环）；inflow raw 门（0xFamous 不入/0xfamous 入）+ _isInflowWallet raw；famous 混合（大写 famous：any/big/near/zone/earlyFam 漏，lifetime/participant/group/read 命中）+ behavior setter lower 键；follow lower 计；smartPos lower 追踪；famousGrpPosNet lower；read 点 lower（walletNet raw 大写 0xW1 被 copy/famous/notorious/cheatCrew/sybil/smart 全命中）；dev lower（0xDev/0xCreator 集合与读 lower，tx_hash 严格 case）；firstBigBuyer raw（latch 0xW 只读 net 0xW → 100 非 180）；dump raw key 分离 + tie ASCII 0xW<0xw；inflow 实体 key raw + 镜像；routed map key raw + trader lower 判据',
    });
}

function checkCase001(fx) {
    const e = fx.expect;
    assertEq(getFactorSnap(fx, 'c1').smartBotCount, 1, 'c1 smartBot raw 计数 1');
    assertClose(getFactorSnap(fx, 'c2').sniperHolderShare, 50, 'c2 sniper raw 50%');
    assertEq(getFactorSnap(fx, 'c3').gmgnProfiledBuyerPct, 50, 'c3 gmgnProfiled raw 50%');
    assertEq(e.c4State._machineFlowRing, [{ ts: T0 + 2000, b: 0.1 }], 'c4 machine 仅 lowercase');
    assertEq(getFactorSnap(fx, 'c4').machineNetBuy180, 0.1, 'c4 machineNet 0.1');
    const c5 = mapEntries(e.c5State._inflowEntities);
    assertEq([...c5.keys()], ['0xfamous'], 'c5 inflow raw 仅 lowercase');
    assertEq(e.c5iUpper, false, 'c5iUpper false');
    assertEq(e.c5iLower, true, 'c5iLower true');

    const c6 = getFactorSnap(fx, 'c6');
    assertHasT4DKeys(c6, 'c6');
    assertEq(c6.famousEarlyBuySharePct, 0, 'c6 earlyShare 0(raw)');
    assertEq(c6.famousLifetimeBuyN, 1, 'c6 lifetimeN 1(lower)');
    assertClose(c6.famousLifetimeBuyBnb, 0.3, 'c6 lifetimeBnb .3');
    assertClose(c6.famousCopyWalletCircPct, 100, 'c6 famousCopyCirc 100(read lower)');
    assertClose(c6.famousCopyWalletSupplyPct, 0.1, 'c6 famousCopySupply 0.1');
    assertEq(c6.famousHoldSharePct, 100, 'c6 famousHold 100');
    assertEq(c6.famousSwingBuyN, 1, 'c6 group lower 1');
    assertEq(c6.famousSwingSinceBuySec, 4.0, 'c6 group since 4.0');
    assertEq(c6.sinceLastFamousAnyBuySec, null, 'c6 sinceAny null(raw)');
    assertEq(c6.sinceLastFamousBigBuySec, null, 'c6 sinceBig null(raw)');
    assertEq(c6.famousSellPendingSec, null, 'c6 pend null');
    assertEq(e.c6State._earlyBuyBnb, 0.3, 'c6 earlyBnb .3');
    assertEq(e.c6State._earlyFamousBuyBnb, 0, 'c6 earlyFam 0(raw)');
    assertEq(e.c6State._famousLifetimeBuyBnb, 0.3, 'c6 lifetimeBnb state');
    assertEq(e.c6State._famousLifetimeBuyWallets, { $jsSet: ['0xfamous'] }, 'c6 lifetime wallets lower');
    assertEq(e.c6State._famousGrpBuyWallets, { swing: { $jsSet: ['0xfamous'] } }, 'c6 grp wallets lower');
    assertEq(e.c6State._famousGrpPosNet, { swing: 1e6 }, 'c6 grpPosNet lower');
    assertEq(e.c6State._famousNearLaunchBuys, 0, 'c6 near 0(raw)');
    assertEq(e.c6State._famousLaunchZoneBuyBnb, 0, 'c6 zone 0(raw)');
    assertEq(e.c6State._famousAnyBuyLastAt, null, 'c6 any raw null');
    assertEq(e.c6State._famousBigBuyLastAt, null, 'c6 big raw null');

    assertEq(getFactorSnap(fx, 'c7').famousFollowSlotMaxWallets, 1, 'c7 follow lower 1');
    const c8 = e.c8State._smartPosPeak.$jsMap;
    assertEq(c8[0][0], '0xsmart', 'c8 smartPos key lower');
    assertEq(getFactorSnap(fx, 'c8').smartBigPosRemainPct, 100, 'c8 remain 100');
    assertEq(getFactorSnap(fx, 'c8').smartBigPosWallets, 1, 'c8 wallets 1');
    assertEq(e.c9State._famousGrpPosNet, { swing: 10e6 }, 'c9 grpPosNet lower');
    assertEq(e.c9State._famousGrpBuyWallets, { swing: { $jsSet: ['0xfamous'] } }, 'c9 behavior setter lower 键');
    assertEq(getFactorSnap(fx, 'c9').famousSwingHoldSharePct, 100, 'c9 swingHold 100');

    const c10 = getFactorSnap(fx, 'c10');
    assertClose(c10.maxCopyWalletHolderCircPct, 100, 'c10 maxCopy 100');
    assertClose(c10.famousCopyWalletCircPct, 100, 'c10 famousCopyCirc 100');
    assertClose(c10.notoriousWalletCircPct, 100, 'c10 notoriousCirc 100');
    assertEq(c10.cheatCrewBuyBnb, 0.1, 'c10 cheatCrew .1');
    assertEq(c10.cheatCrewWallets, 1, 'c10 cheatCrew wallets 1');
    assertEq(c10.sybilClusterHolderCircPct, 100, 'c10 sybil 100');
    assertClose(c10.smartCopyWalletCircPct, 100, 'c10 smartCopy 100');
    assertEq(c10.famousHoldSharePct, 100, 'c10 famousHold 100');

    const c11 = getFactorSnap(fx, 'c11');
    assertEq(c11.devSelfBuySupplyPct, 1, 'c11 devSelf 1');
    assertEq(c11.devHoldSupplyPct, 2.5, 'c11 devHold 2.5');
    assertEq(e.c11State._devWallets, { $jsSet: ['0xcreator', '0xdev'] }, 'c11 devWallets lower');
    assertEq(e.c11State._devSelfBuyTokens, 10e6, 'c11 self tokens 10M(case mismatch 不累)');

    assertEq(getFactorSnap(fx, 'c12').firstBigBuyerHoldPct, 100, 'c12 firstBigBuyer raw 100');
    assertEq(e.c12State._firstBigBuyer, { wallet: '0xW', tokens: 50e6 }, 'c12 latch raw');

    const c13 = getFactorSnap(fx, 'c13');
    assertEq(c13.dumpingBuyerMaxBuyBnb, 2, 'c13 dumpMax 2');
    assertEq(c13.dumpingBuyerLastSellSec, 7, 'c13 dumpSec 7');
    assertEq(e.c13State._dumpBest, { wallet: '0xW', mb: 2, lastSellTs: T0 + 3000 }, 'c13 tie ASCII 0xW<0xw');
    assertEq(e.c13State._walletDump.$jsMap.map((x) => x[0]), ['0xW', '0xw'], 'c13 dump raw key 分离');

    const c14 = mapEntries(e.c14State._inflowEntities);
    assertEq([...c14.keys()], ['0xSM', '0xsm'], 'c14 inflow raw key 分离');
    assertEq(c14.get('0xSM'), c14.get('0xsm'), 'c14 同块同额镜像共享实体');
    assertEq(c14.get('0xSM').amt, 0.2, 'c14 镜像 amt .2');

    assertEq(e.c15State._walletRoutedBuyBnb.$jsMap, [['0xRouteW', 0.1]], 'c15 routed key raw');
    assertEq(getFactorSnap(fx, 'c15').gmgnUserPct, 100, 'c15 gmgnUser 100（router 大小写不敏感）');
}

// ───────────────────────── 16. fa-t4d-defer-order-001 ─────────────────────────

function buildDeferOrder001() {
    const ops = [];
    // (i) 全可靠行 direct vs defer 同链序
    setRosters(ops, {
        famousCopy: ['0xf1'], smartMoney: ['0xs1'], machine: ['0xm1'], smartBot: ['0xbot1'],
    });
    const relEvents = [
        { sender_address: '0xf1', trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, log_index: 1 },
        { sender_address: '0xs1', trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e6, block_number: 2, timestamp: T0 + 2000, log_index: 1 },
        { sender_address: '0xm1', trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e6, block_number: 3, timestamp: T0 + 3000, log_index: 1 },
        { sender_address: '0xbot1', trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e6, block_number: 4, timestamp: T0 + 3500, log_index: 1 },
        { sender_address: '0xf1', trade_type: 'sell', bnb_amount: 0.05, token_amount: 5e5, block_number: 5, timestamp: T0 + 4000, log_index: 1 },
        { sender_address: '0xs1', trade_type: 'sell', bnb_amount: 0.04, token_amount: 4e5, block_number: 6, timestamp: T0 + 5000, log_index: 1 },
        { sender_address: '0xfol', trade_type: 'buy', bnb_amount: 0.1, token_amount: 1e6, block_number: 7, timestamp: T0 + 5000, log_index: 1 },
        { sender_address: '0xf1', trade_type: 'buy', bnb_amount: 0.09, token_amount: 1e6, block_number: 8, timestamp: T0 + 6000, log_index: 1 },
    ];
    for (const tok of ['0xrelD', '0xrelF']) {
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'REL' });
    }
    for (const e of relEvents) pt(ops, '0xrelD', Object.assign({ price_bnb: 1e-6 }, e));
    for (const e of relEvents) pt(ops, '0xrelF', Object.assign({ price_bnb: 1e-6 }, e), null, false, true);
    for (const e of relEvents) awt(ops, '0xrelF', Object.assign({ price_bnb: 1e-6, price_accepted: true }, e));
    patchSweepEmpty(ops, '0xrelD');
    patchSweepEmpty(ops, '0xrelF');
    build(ops, '0xrelD', T0 + 9500, 'relDirect');
    build(ops, '0xrelF', T0 + 9500, 'relDefer');

    // (ii) outlier 行
    setRoster(ops, 'smartMoney', ['0xsm1', '0xsm2', '0xsm3']);
    for (const tok of ['0xoutD', '0xoutF']) reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'OUT' });
    const outEvents = [
        { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 },
        { sender_address: '0xsm2', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-3, block_number: 2, timestamp: T0 + 2000, log_index: 1 },
        { sender_address: '0xsm3', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-3, block_number: 3, timestamp: T0 + 3000, log_index: 1 },
    ];
    for (const e of outEvents) pt(ops, '0xoutD', e);
    for (const e of outEvents) pt(ops, '0xoutF', e, null, false, true);
    const outFlags = [true, false, true];
    outEvents.forEach((e, i) => awt(ops, '0xoutF', Object.assign({ price_accepted: outFlags[i] }, e)));
    patchSweepEmpty(ops, '0xoutD');
    patchSweepEmpty(ops, '0xoutF');
    state(ops, '0xoutD', ['_inflowEntities', '_inflowEventAt'], 'outDirectState');
    state(ops, '0xoutF', ['_inflowEntities', '_inflowEventAt'], 'outDeferState');
    build(ops, '0xoutD', T0 + 5000, 'outDirect');
    build(ops, '0xoutF', T0 + 5000, 'outDefer');

    // (iii) chainLate 行
    for (const tok of ['0xclD', '0xclF']) reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'CL' });
    const clEvents = [
        { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 10, timestamp: T0 + 1000, log_index: 1 },
        { sender_address: '0xsm2', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 2000, log_index: 1 },
        { sender_address: '0xsm3', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 11, timestamp: T0 + 3000, log_index: 1 },
    ];
    for (const e of clEvents) pt(ops, '0xclD', e);
    for (const e of clEvents) pt(ops, '0xclF', e, null, false, true);
    const clFlags = [true, false, true];
    clEvents.forEach((e, i) => awt(ops, '0xclF', Object.assign({ price_accepted: clFlags[i] }, e)));
    patchSweepEmpty(ops, '0xclD');
    patchSweepEmpty(ops, '0xclF');
    state(ops, '0xclD', ['_inflowEntities', '_inflowEventAt'], 'clDirectState');
    state(ops, '0xclF', ['_inflowEntities', '_inflowEventAt'], 'clDeferState');
    build(ops, '0xclD', T0 + 5000, 'clDirect');
    build(ops, '0xclF', T0 + 5000, 'clDefer');

    // (iv) 低额卖单 0<bnb<0.002
    setRoster(ops, 'smartMoney', ['0xsm1']);
    for (const tok of ['0xlsD', '0xlsF']) reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'LS' });
    const lsEvents = [
        { sender_address: '0xsm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 },
        { sender_address: '0xsm1', trade_type: 'sell', bnb_amount: 0.001, token_amount: 0.5e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 },
    ];
    for (const e of lsEvents) pt(ops, '0xlsD', e);
    for (const e of lsEvents) pt(ops, '0xlsF', e, null, false, true);
    awt(ops, '0xlsF', Object.assign({ price_accepted: true }, lsEvents[0]));
    awt(ops, '0xlsF', Object.assign({ price_accepted: false }, lsEvents[1]));
    patchSweepEmpty(ops, '0xlsD');
    patchSweepEmpty(ops, '0xlsF');
    state(ops, '0xlsD', ['_inflowEntities'], 'lsDirectState');
    state(ops, '0xlsF', ['_inflowEntities'], 'lsDeferState');

    // (v) near/zone 锚时机（defer 锚取 apply 时刻全局 min）
    setRoster(ops, 'smartMoney', null);
    setRoster(ops, 'famousCopy', ['0xf1']);
    for (const tok of ['0xnzD', '0xnzF']) reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'NZ' });
    const nzEvents = [
        { sender_address: '0xf1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: FM * 1.4, block_number: 1, timestamp: T0 + 1000, log_index: 1 },
        { sender_address: '0xf1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: FM * 0.9, block_number: 2, timestamp: T0 + 2000, log_index: 1 },
    ];
    for (const e of nzEvents) pt(ops, '0xnzD', e);
    for (const e of nzEvents) pt(ops, '0xnzF', e, null, false, true);
    nzEvents.forEach((e) => awt(ops, '0xnzF', Object.assign({ price_accepted: true }, e)));
    patchSweepEmpty(ops, '0xnzD');
    patchSweepEmpty(ops, '0xnzF');
    state(ops, '0xnzD', ['_famousNearLaunchBuys', '_famousNearLaunchBuyBnb', '_famousLaunchZoneBuyBnb', '_famousLaunchZoneSellBnb'], 'nzDirectState');
    state(ops, '0xnzF', ['_famousNearLaunchBuys', '_famousNearLaunchBuyBnb', '_famousLaunchZoneBuyBnb', '_famousLaunchZoneSellBnb'], 'nzDeferState');

    // defer price_accepted 缺失/非 true：名单流缺失键集合
    clearAllRosters(ops);
    setRosters(ops, { famousCopy: ['0xf1'], smartMoney: ['0xs1'], machine: ['0xm1'], smartBot: ['0xbot1'] });
    reg(ops, '0xmiss', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xdev', createTxHash: '0xcreate', symbol: 'MIS' });
    const missEvents = [
        { sender_address: '0xf1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 },
        { sender_address: '0xfol', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 1500, log_index: 1 },
        { sender_address: '0xs1', bnb_amount: 1.0, token_amount: 10e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 2000, log_index: 1 },
        { sender_address: '0xm1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 3000, log_index: 1 },
        { sender_address: '0xbot1', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 3500, log_index: 1 },
        { sender_address: '0xdev', bnb_amount: 0.1, token_amount: 10e6, tx_hash: '0xcreate', price_bnb: 1e-6, block_number: 6, timestamp: T0 + 4000, log_index: 1 },
        { sender_address: '0xdmp', bnb_amount: 4.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 7, timestamp: T0 + 5000, log_index: 1 },
        { sender_address: '0xdmp', trade_type: 'sell', bnb_amount: 0.5, token_amount: 3e5, price_bnb: 1e-6, block_number: 8, timestamp: T0 + 6000, log_index: 1 },
        { sender_address: '0xdmp', trade_type: 'sell', bnb_amount: 0.5, token_amount: 3e5, price_bnb: 1e-6, block_number: 9, timestamp: T0 + 7000, log_index: 1 },
    ];
    for (const e of missEvents) pt(ops, '0xmiss', e, null, false, true);
    for (const e of missEvents) awt(ops, '0xmiss', Object.assign({}, e)); // price_accepted 缺失
    patchSweepEmpty(ops, '0xmiss');
    state(ops, '0xmiss', ST_T4D_FIELDS, 'missState');
    build(ops, '0xmiss', T0 + 9500, 'missBuild');

    // 乱序 apply 排列（P5 pend + firstBigBuyer latch 到达序敏感；收敛键相等）
    clearAllRosters(ops);
    setRosters(ops, { famousCopy: ['0xf1'], smartMoney: ['0xs1'] });
    const ordEvents = [
        { sender_address: '0xf1', trade_type: 'sell', bnb_amount: 0.05, token_amount: 0.05e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 2000, log_index: 1 },
        { sender_address: '0xf1', trade_type: 'buy', bnb_amount: 0.1, token_amount: 0.1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 3000, log_index: 1 },
        { sender_address: '0xA', trade_type: 'buy', bnb_amount: 0.5, token_amount: 50e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 4000, log_index: 1 },
        { sender_address: '0xB', trade_type: 'buy', bnb_amount: 0.4, token_amount: 40e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4500, log_index: 1 },
        { sender_address: '0xA', trade_type: 'sell', bnb_amount: 0.2, token_amount: 25e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 5000, log_index: 1 },
        { sender_address: '0xs1', trade_type: 'buy', bnb_amount: 0.1, token_amount: 0.1e6, price_bnb: 1e-6, block_number: 6, timestamp: T0 + 5500, log_index: 1 },
        { sender_address: '0xdmp', trade_type: 'buy', bnb_amount: 2.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 7, timestamp: T0 + 6000, log_index: 1 },
        { sender_address: '0xdmp', trade_type: 'sell', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 8, timestamp: T0 + 6500, log_index: 1 },
        { sender_address: '0xdmp', trade_type: 'sell', bnb_amount: 0.1, token_amount: 1e5, price_bnb: 1e-6, block_number: 9, timestamp: T0 + 7000, log_index: 1 },
    ];
    for (const tok of ['0xordC', '0xordR']) reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'ORD' });
    for (const e of ordEvents) pt(ops, '0xordC', e, null, false, true);
    for (const e of ordEvents) awt(ops, '0xordC', Object.assign({ price_accepted: true }, e));
    for (const e of ordEvents) pt(ops, '0xordR', e, null, false, true);
    for (const e of ordEvents.slice().reverse()) awt(ops, '0xordR', Object.assign({ price_accepted: true }, e));
    patchSweepEmpty(ops, '0xordC');
    patchSweepEmpty(ops, '0xordR');
    build(ops, '0xordC', T0 + 9500, 'ordChain');
    build(ops, '0xordR', T0 + 9500, 'ordRev');

    // 双 emit 形状/时刻 + applyWalletTick 无 state throw
    reg(ops, '0xemit', { createdAtMs: T0, totalSupply: 1e9, symbol: 'EM' });
    const emitTick = { sender_address: '0xem', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 };
    pt(ops, '0xemit', emitTick, null, true, true);
    awt(ops, '0xemit', Object.assign({ price_accepted: true }, emitTick), null, true);
    patchSweepEmpty(ops, '0xemit');
    build(ops, '0xemit', T0 + 5000, 'emitBuild');
    const noStateTick = tick('0xnostate', { timestamp: T0 + 1000, sender_address: '0xX', bnb_amount: 0.1, token_amount: 1e6, block_number: 1, log_index: 1 });
    ops.push({ op: 'applyWalletTick', tick: noStateTick, opts: { emitFactors: false }, expectId: 'awtNoState' });
    call(ops, 'getStats', {}, 'statsEnd');

    return mkDef('fa-t4d-defer-order-001', {
        ops,
        description: '两阶段/乱序：全可靠行 direct≡defer 全 75 键（差集空）；outlier 行 direct ents 3/eventAt/ready1 vs defer [sm1,sm3]/null/0；chainLate 行（blk10→blk5 迟到）同上；低额卖单 direct soldTok 500000 vs defer 0；near/zone 锚时机 direct near=1/defer 0（zone 同 .1）；defer price_accepted 缺失：名单门写点缺（famousLifetimeN0/smartLifetimeN0/smartBot0/inflow0/early0/near0/zone0/big null）而非门写点照跑（any raw since 8.5/7.5、smartPos 100×1、dev 1%、dump 4/2.5、machine .1、bigBuyers 1×1、firstBigBuyer 100）；乱序 apply：收敛键相等 + pend chain null vs rev 7.5 + firstBigBuyer chain 50(A) vs rev 80(dmp)；双 emit 2 条（价段+钱包段，now=tick.timestamp）+ applyWalletTick 无 state throw 文案 + stats.walletDeferredApplied 不计 throw',
        notes: 'B1/P21：不得断言 direct≡defer 全键相等；§2.5 例外：(a) near/zone 锚时机 (b) _noteSmartInflow 非可靠行；非收敛键按路径/顺序分别录制',
    });
}

function checkDeferOrder001(fx) {
    const e = fx.expect;
    // (i) 全可靠行 direct ≡ defer（75 键逐键）
    const rd = getFactorSnap(fx, 'relDirect');
    const rf = getFactorSnap(fx, 'relDefer');
    for (const k of T4D_KEYS) assertClose(rd[k], rf[k], `rel 全键 direct≡defer ${k}`, 1e-9);
    assertEq(getFactorSnap(fx, 'relDirect').smartBotCount, 1, 'rel smartBot 1');
    assertEq(getFactorSnap(fx, 'relDirect').famousLifetimeBuyN, 1, 'rel famousLifetime 1');
    assertEq(getFactorSnap(fx, 'relDirect').smartLifetimeBuyN, 1, 'rel smartLifetime 1');
    assertEq(getFactorSnap(fx, 'relDirect').machineNetBuy180, 0.1, 'rel machine .1');

    // (ii) outlier
    const od = mapEntries(e.outDirectState._inflowEntities);
    assertEq([...od.keys()], ['0xsm1', '0xsm2', '0xsm3'], 'outlier direct 3 实体');
    assertEq(e.outDirectState._inflowEventAt, T0 + 3000, 'outlier direct eventAt');
    assertEq(getFactorSnap(fx, 'outDirect').smartInflowReady, 1, 'outlier direct ready1');
    const of = mapEntries(e.outDeferState._inflowEntities);
    assertEq([...of.keys()], ['0xsm1', '0xsm3'], 'outlier defer [sm1,sm3]');
    assertEq(e.outDeferState._inflowEventAt, null, 'outlier defer eventAt null');
    assertEq(getFactorSnap(fx, 'outDefer').smartInflowReady, 0, 'outlier defer ready0');

    // (iii) chainLate
    const cd = mapEntries(e.clDirectState._inflowEntities);
    assertEq([...cd.keys()], ['0xsm1', '0xsm2', '0xsm3'], 'chainLate direct 3 实体');
    assertEq(e.clDirectState._inflowEventAt, T0 + 3000, 'chainLate direct eventAt');
    const cf = mapEntries(e.clDeferState._inflowEntities);
    assertEq([...cf.keys()], ['0xsm1', '0xsm3'], 'chainLate defer [sm1,sm3]');
    assertEq(e.clDeferState._inflowEventAt, null, 'chainLate defer eventAt null');

    // (iv) 低额卖单
    assertEq(mapEntries(e.lsDirectState._inflowEntities).get('0xsm1').soldTok, 500000, '低额卖 direct soldTok');
    assertEq(e.lsDeferState._inflowEntities.$jsMap[0][1].soldTok, 0, '低额卖 defer soldTok');

    // (v) near/zone 锚时机
    assertEq(e.nzDirectState._famousNearLaunchBuys, 1, 'nz direct near 1');
    assertEq(e.nzDeferState._famousNearLaunchBuys, 0, 'nz defer near 0（全局 min 锚）');
    assertClose(e.nzDirectState._famousLaunchZoneBuyBnb, 0.1, 'nz direct zone .1');
    assertClose(e.nzDeferState._famousLaunchZoneBuyBnb, 0.1, 'nz defer zone .1');

    // missing price_accepted
    const ms = e.missState;
    const mf = getFactorSnap(fx, 'missBuild');
    assertEq(mf.smartBotCount, 0, 'miss smartBot 0');
    assertEq(mf.famousLifetimeBuyN, 0, 'miss famousLifetime 0');
    assertEq(ms._famousLifetimeBuyBnb, 0, 'miss lifetimeBnb 0');
    assertEq(ms._earlyBuyBnb, 0, 'miss earlyBuy 0');
    assertEq(ms._famousNearLaunchBuys, 0, 'miss near 0');
    assertEq(ms._famousLaunchZoneBuyBnb, 0, 'miss zone 0');
    assertEq(mf.sinceLastFamousBigBuySec, null, 'miss famousBig null');
    assertEq(mf.sinceLastFamousAnyBuySec, 8.5, 'miss famousAny raw 8.5');
    assertEq(mf.smartLifetimeBuyN, 0, 'miss smartLifetime 0');
    assertEq(mf.sinceLastSmartBigBuySec, null, 'miss smartBig null');
    assertEq(mf.sinceLastSmartAnyBuySec, 7.5, 'miss smartAny raw 7.5');
    assertEq(mf.smartBigPosRemainPct, 100, 'miss smartPos 照跑 100');
    assertEq(mf.smartBigPosWallets, 1, 'miss smartPos wallets1');
    assertEq(mf.smartInflowReady, 0, 'miss inflow 0');
    assertEq(mf.dumpingBuyerMaxBuyBnb, 4, 'miss dump 4（非门照跑）');
    assertEq(mf.dumpingBuyerLastSellSec, 2.5, 'miss dump sec 2.5');
    assertEq(mf.machineNetBuy180, 0.1, 'miss machine .1（非门照跑）');
    assertEq(mf.bigBuyersCount, 2, 'miss bigBuyers count2（s1 1.0 + dmp 4.0）');
    assertEq(mf.bigBuyersHeldDust, 2, 'miss bigBuyers held2');
    assertEq(mf.firstBigBuyerHoldPct, 100, 'miss firstBigBuyer 100（T4b 非门）');
    assertEq(mf.devSelfBuySupplyPct, 1, 'miss devSelf 1（非门照跑）');
    assertTrue(mf.famousHoldSharePct > 0, 'miss famousHold read >0（net 命中）');
    assertTrue(mf.famousCopyWalletCircPct > 0, 'miss famousCopyCirc >0（net 命中）');

    // 乱序 apply
    const oc = getFactorSnap(fx, 'ordChain');
    const orv = getFactorSnap(fx, 'ordRev');
    assertEq(oc.famousSellPendingSec, null, 'ord chain pend null（sell 后 buy ts>=pend 清）');
    assertEq(orv.famousSellPendingSec, 7.5, 'ord rev pend 7.5（buy 先到后 sell 设 pend）');
    assertEq(oc.firstBigBuyerHoldPct, 50, 'ord chain latch A → 50%');
    assertEq(orv.firstBigBuyerHoldPct, 80, 'ord rev latch dmp（倒序首个 ≥0.3，卖后净 0.8M/1M）→ 80%');
    for (const k of ['top1HolderCircPct', 'top2HolderCircPct', 'top3HolderShare', 'top5HolderShare',
        'dumpingBuyerMaxBuyBnb', 'dumpingBuyerLastSellSec', 'machineNetBuy180', 'smartLifetimeBuyN',
        'famousLifetimeBuyN', 'famousLifetimeBuyBnb', 'famousHoldSharePct', 'famousCopyWalletCircPct',
        'bigHolderPresent', 'bigHolderTotal', 'smartBigPosRemainPct', 'smartBigPosWallets']) {
        assertClose(oc[k], orv[k], `ord 收敛键相等 ${k}`, 1e-9);
    }

    // 双 emit + throw + stats
    assertEq(fx.events.length, 2, 'emit events 2 条');
    assertEq(fx.events[0].tick.timestamp, T0 + 1000, 'emit event0 ts');
    assertEq(fx.events[1].tick.timestamp, T0 + 1000, 'emit event1 ts');
    assertEq(fx.events[0].name, 'factorsUpdated', 'emit event0 name');
    assertEq(fx.events[1].name, 'factorsUpdated', 'emit event1 name');
    checkThrowMsg(e.awtNoState, 'Error', '[FA] applyWalletTick: token 0xnostate 无 state——价格段必须先行（processTick deferWallet）', 'awtNoState');
    const applied = fx.ops.filter((op) => op.op === 'applyWalletTick' && op.expectId !== 'awtNoState').length;
    assertEq(e.statsEnd.walletDeferredApplied, applied, 'walletDeferredApplied 不计 throw');
}

// ───────────────────────── 17. fa-t4d-params-001 ─────────────────────────

function buildParams001() {
    const ops = [];
    const PA = 'pA';
    newFa(ops, PA, cfg({
        fourmemeWs: {
            factorParams: {
                bigHolderMinCumBuyBnb: 0.5,
                smartBotMinBuyBnb: 0.05,
                famousBigBuyBnb: 0.5,
                bigBuyerCohortMinBnb: 0.2,
                famousSellWinMs: 1000,
                smartBigBuyBnb: 0.5,
                smartSellWinMs: 1000,
                smartUnwindBigPosBnb: 0.6,
                inflowMinFirstBnb: 0.2,
                inflowWindowMs: 1000,
                inflowPriceTol: 0.1,
                inflowMaxChainBnb: 1,
                inflowReadyHoldMs: 5000,
                inflowMirrorAmtTol: 0.1,
                inflowPresenceMinRatio: 0.5,
                machineFlowWinMs: 1000,
                machineFlowMarginMs: 500,
                firstBigBuyerMinBnb: 1.0,
                holderDustBnb: 0.05,
                slowDevAvgWinMs: 1000,
                minPriceUpdateBnb: 0.01,
            },
        },
    }), T0);
    setRosters(ops, {
        smartBot: ['0xbot'], famousCopy: ['0xfam'], smartMoney: ['0xsm'], machine: ['0xm'],
        famousBehavior: { '0xfam': 'swing' },
    }, PA);

    // pa1：bigHolder 0.5 / smartBot 0.05 / bigBuyer 0.2 / holderDust 0.05 / machine window 1000 / minPrice 0.01
    reg(ops, '0xpa1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PA1' }, PA);
    pt(ops, '0xpa1', { sender_address: '0xbot', bnb_amount: 0.049, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PA);
    pt(ops, '0xpa1', { sender_address: '0xfam', bnb_amount: 0.3, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 }, PA);
    pt(ops, '0xpa1', { sender_address: '0xsm', bnb_amount: 0.3, token_amount: 1e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 }, PA);
    pt(ops, '0xpa1', { sender_address: '0xm', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4000, log_index: 1 }, PA);
    pt(ops, '0xpa1', { sender_address: '0xwbig', bnb_amount: 0.5, token_amount: 1e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 4500, log_index: 1 }, PA);
    pt(ops, '0xpa1', { sender_address: '0xmid', bnb_amount: 0.25, token_amount: 30000, price_bnb: 1e-6, block_number: 6, timestamp: T0 + 4600, log_index: 1 }, PA);
    patchSweepEmpty(ops, '0xpa1', PA);
    build(ops, '0xpa1', T0 + 5000, 'pa1', PA);

    // pa2：unreliable .001 不计 + 可靠累计 .05；famous/smart big 0.5 线
    reg(ops, '0xpa2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PA2' }, PA);
    pt(ops, '0xpa2', { sender_address: '0xbot', bnb_amount: 0.001, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PA);
    pt(ops, '0xpa2', { sender_address: '0xbot', bnb_amount: 0.01, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 }, PA);
    pt(ops, '0xpa2', { sender_address: '0xbot', bnb_amount: 0.04, token_amount: 1e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 }, PA);
    pt(ops, '0xpa2', { sender_address: '0xfam', bnb_amount: 0.5, token_amount: 1e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4000, log_index: 1 }, PA);
    pt(ops, '0xpa2', { sender_address: '0xsm', bnb_amount: 0.5, token_amount: 1e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 4500, log_index: 1 }, PA);
    patchSweepEmpty(ops, '0xpa2', PA);
    build(ops, '0xpa2', T0 + 5000, 'pa2', PA);

    // pa3：famousSellWinMs / smartSellWinMs 1000
    reg(ops, '0xpa3', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PA3' }, PA);
    call(ops, 'callNoteFamousFlow', { token: '0xpa3', isBuy: false, bnbAmount: 0.1, ts: T0 + 5000 }, undefined, PA);
    call(ops, 'callNoteSmartFlow', { token: '0xpa3', isBuy: false, bnbAmount: 0.1, ts: T0 + 5000 }, undefined, PA);
    patchSweepEmpty(ops, '0xpa3', PA);
    build(ops, '0xpa3', T0 + 5500, 'pa3In', PA);
    build(ops, '0xpa3', T0 + 5999, 'pa3In2', PA);
    build(ops, '0xpa3', T0 + 6000, 'pa3Out', PA);

    // pa4：smartUnwindBigPosBnb 0.6
    reg(ops, '0xpa4', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PA4' }, PA);
    call(ops, 'callNoteSmartPosition', { token: '0xpa4', wallet: '0xsA', isBuy: true, bnbAmount: 0.5, tokenAmount: 10e6, seq: 1 }, undefined, PA);
    patchSweepEmpty(ops, '0xpa4', PA);
    build(ops, '0xpa4', T0 + 1000, 'pa4a', PA);
    call(ops, 'callNoteSmartPosition', { token: '0xpa4', wallet: '0xsB', isBuy: true, bnbAmount: 1.0, tokenAmount: 10e6, seq: 1 }, undefined, PA);
    build(ops, '0xpa4', T0 + 1000, 'pa4b', PA);

    // pa5：firstBigBuyerMinBnb 1.0
    reg(ops, '0xpa5', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PA5' }, PA);
    pt(ops, '0xpa5', { sender_address: '0xA', bnb_amount: 0.6, token_amount: 50e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PA);
    patchSweepEmpty(ops, '0xpa5', PA);
    build(ops, '0xpa5', T0 + 2000, 'pa5a', PA);
    pt(ops, '0xpa5', { sender_address: '0xB', bnb_amount: 1.0, token_amount: 50e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 1500, log_index: 1 }, PA);
    build(ops, '0xpa5', T0 + 2000, 'pa5b', PA);
    state(ops, '0xpa5', ['_firstBigBuyer'], 'pa5State', PA);

    // pa6：machineFlowWinMs 1000 + margin 500
    reg(ops, '0xpa6', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PA6' }, PA);
    pt(ops, '0xpa6', { sender_address: '0xm', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PA);
    pt(ops, '0xpa6', { sender_address: '0xm', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 3001, log_index: 1 }, PA);
    state(ops, '0xpa6', ['_machineFlowRing'], 'pa6State', PA);
    patchSweepEmpty(ops, '0xpa6', PA);
    build(ops, '0xpa6', T0 + 4001, 'pa6Closed', PA);
    build(ops, '0xpa6', T0 + 4002, 'pa6Out', PA);

    // inflow 参数：pa pi（presence .5 残 4 -> 不触发；readyHold 5000 / window 1000 / priceTol .1 / maxChain 1 / mirror .1 / minFirst .2）
    reg(ops, '0xpi', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PI' }, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpi', wallet: '0xpe1', priceBnb: 1.0e-9, bnbAmount: 0.2, tokenAmount: 100, ts: T0 + 1000, blockNumber: 1, isBuy: true }, undefined, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpi', wallet: '0xpe2', priceBnb: 1.05e-9, bnbAmount: 0.2, tokenAmount: 100, ts: T0 + 1500, blockNumber: 2, isBuy: true }, undefined, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpi', wallet: '0xpe1', priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 60, ts: T0 + 1600, blockNumber: 3, isBuy: false }, undefined, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpi', wallet: '0xpe3', priceBnb: 1.1e-9, bnbAmount: 0.2, tokenAmount: 100, ts: T0 + 2000, blockNumber: 4, isBuy: true }, undefined, PA);
    state(ops, '0xpi', ['_inflowEntities', '_inflowEventAt'], 'piState', PA);
    reg(ops, '0xpi2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PI2' }, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpi2', wallet: '0xpe1', priceBnb: 1.0e-9, bnbAmount: 0.2, tokenAmount: 100, ts: T0 + 1000, blockNumber: 1, isBuy: true }, undefined, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpi2', wallet: '0xpe2', priceBnb: 1.05e-9, bnbAmount: 0.2, tokenAmount: 100, ts: T0 + 1500, blockNumber: 2, isBuy: true }, undefined, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpi2', wallet: '0xpe1', priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 50, ts: T0 + 1600, blockNumber: 3, isBuy: false }, undefined, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpi2', wallet: '0xpe3', priceBnb: 1.1e-9, bnbAmount: 0.2, tokenAmount: 100, ts: T0 + 2000, blockNumber: 4, isBuy: true }, undefined, PA);
    state(ops, '0xpi2', ['_inflowEventAt'], 'pi2State', PA);
    patchSweepEmpty(ops, '0xpi2', PA);
    build(ops, '0xpi2', T0 + 7000, 'pi2Exact', PA);
    build(ops, '0xpi2', T0 + 7001, 'pi2Out', PA);
    reg(ops, '0xpim', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PIM' }, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpim', wallet: '0xpm1', priceBnb: 1.0e-9, bnbAmount: 0.2, tokenAmount: 100, ts: T0 + 1000, blockNumber: 1, isBuy: true }, undefined, PA);
    call(ops, 'callNoteSmartInflow', { token: '0xpim', wallet: '0xpm2', priceBnb: 1.001e-9, bnbAmount: 0.22, tokenAmount: 100, ts: T0 + 1050, blockNumber: 1, isBuy: true }, undefined, PA);
    state(ops, '0xpim', ['_inflowEntities'], 'pimState', PA);
    reg(ops, '0xpit', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PIT' }, PA);
    pt(ops, '0xpit', { sender_address: '0xsm', bnb_amount: 0.1, token_amount: 1e8, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PA);
    pt(ops, '0xpit', { sender_address: '0xsm', bnb_amount: 0.2, token_amount: 1e8, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 }, PA);
    state(ops, '0xpit', ['_inflowEntities'], 'pitState', PA);

    // pa7：slowDevAvgWinMs 1000 裁剪（129 笔触发，cutoff=ts-2000）
    reg(ops, '0xpa7', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PA7' }, PA);
    pt(ops, '0xpa7', { sender_address: '0xw', bnb_amount: 0.02, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PA);
    for (let i = 0; i < 128; i++) {
        pt(ops, '0xpa7', { sender_address: '0xw', bnb_amount: 0.02, token_amount: 1e6, price_bnb: 1e-6, block_number: 2 + i, timestamp: T0 + 50000 + i * 10, log_index: 1 }, PA);
    }
    state(ops, '0xpa7', ['_slowDevBuyRing'], 'pa7State', PA);

    // pB 全 0/极小值
    const PB = 'pB';
    newFa(ops, PB, cfg({
        fourmemeWs: {
            factorParams: {
                bigHolderMinCumBuyBnb: 0, smartBotMinBuyBnb: 0, famousBigBuyBnb: 0,
                bigBuyerCohortMinBnb: 0, famousSellWinMs: 0, smartBigBuyBnb: 0, smartSellWinMs: 0,
                smartUnwindBigPosBnb: 0, inflowMinFirstBnb: 0, inflowWindowMs: 0, inflowPriceTol: 0,
                inflowMaxChainBnb: 0, inflowReadyHoldMs: 0, inflowMirrorAmtTol: 0, inflowPresenceMinRatio: 0,
                machineFlowWinMs: 0, machineFlowMarginMs: 0, firstBigBuyerMinBnb: 0, holderDustBnb: 0,
                slowDevAvgWinMs: 0, minPriceUpdateBnb: 0,
            },
        },
    }), T0);
    setRosters(ops, { smartBot: ['0xw'], famousCopy: ['0xw'], smartMoney: ['0xw'], machine: ['0xw'] }, PB);
    reg(ops, '0xpb1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PB1' }, PB);
    pt(ops, '0xpb1', { sender_address: '0xw', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PB);
    patchSweepEmpty(ops, '0xpb1', PB);
    build(ops, '0xpb1', T0 + 1000, 'pb1', PB);
    build(ops, '0xpb1', T0 + 1001, 'pb1Next', PB);
    reg(ops, '0xpb2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PB2' }, PB);
    call(ops, 'callNoteFamousFlow', { token: '0xpb2', isBuy: false, bnbAmount: 0.1, ts: T0 + 5000 }, undefined, PB);
    call(ops, 'callNoteSmartFlow', { token: '0xpb2', isBuy: false, bnbAmount: 0.1, ts: T0 + 5000 }, undefined, PB);
    patchSweepEmpty(ops, '0xpb2', PB);
    build(ops, '0xpb2', T0 + 5000, 'pb2Now', PB);
    build(ops, '0xpb2', T0 + 4999, 'pb2Before', PB);
    reg(ops, '0xpb3', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PB3' }, PB);
    for (const [i, w] of [['0xa', 1], ['0xb', 2], ['0xc', 3]]) {
        call(ops, 'callNoteSmartInflow', { token: '0xpb3', wallet: w, priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 0, ts: T0 + 1000, blockNumber: i, isBuy: true }, undefined, PB);
    }
    state(ops, '0xpb3', ['_inflowEntities', '_inflowEventAt'], 'pb3State', PB);
    patchSweepEmpty(ops, '0xpb3', PB);
    build(ops, '0xpb3', T0 + 1000, 'pb3Ready', PB);
    build(ops, '0xpb3', T0 + 1001, 'pb3Out', PB);
    reg(ops, '0xpb4', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PB4' }, PB);
    for (let i = 0; i < 129; i++) {
        pt(ops, '0xpb4', { sender_address: '0xw', bnb_amount: 0.01, token_amount: 1e6, price_bnb: 1e-6, block_number: 1 + i, timestamp: T0 + 1000 + i * 10, log_index: 1 }, PB);
    }
    state(ops, '0xpb4', ['_slowDevBuyRing'], 'pb4State', PB);

    // pC 负值/极大
    const PC = 'pC';
    newFa(ops, PC, cfg({
        fourmemeWs: {
            factorParams: {
                smartUnwindBigPosBnb: -1, bigBuyerCohortMinBnb: -1, famousBigBuyBnb: -1, smartBigBuyBnb: -1,
                inflowMaxChainBnb: -1, inflowPresenceMinRatio: -1, holderDustBnb: -1,
                firstBigBuyerMinBnb: -1, inflowMinFirstBnb: -1, smartBotMinBuyBnb: -1,
                bigHolderMinCumBuyBnb: -1, inflowWindowMs: -1, machineFlowWinMs: -1,
            },
        },
    }), T0);
    setRosters(ops, { smartBot: ['0xw'], famousCopy: ['0xw'], smartMoney: ['0xw'] }, PC);
    reg(ops, '0xpc', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PC' }, PC);
    pt(ops, '0xpc', { sender_address: '0xw', bnb_amount: 0.01, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PC);
    patchSweepEmpty(ops, '0xpc', PC);
    build(ops, '0xpc', T0 + 2000, 'pc1', PC);
    reg(ops, '0xpc2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PC2' }, PC);
    for (const [i, w] of [[1, '0xa'], [2, '0xb'], [3, '0xc']]) {
        call(ops, 'callNoteSmartInflow', { token: '0xpc2', wallet: w, priceBnb: 1e-9, bnbAmount: 0, tokenAmount: 0, ts: T0 + 1000, blockNumber: i, isBuy: true }, undefined, PC);
    }
    state(ops, '0xpc2', ['_inflowEntities', '_inflowEventAt'], 'pc2State', PC);

    // pD 部分覆盖（仅 famousBigBuyBnb 0.05，其余缺省）
    const PD = 'pD';
    newFa(ops, PD, cfg({ fourmemeWs: { factorParams: { famousBigBuyBnb: 0.05 } } }), T0);
    setRosters(ops, { famousCopy: ['0xf'], smartBot: ['0xsb'] }, PD);
    reg(ops, '0xpd', { createdAtMs: T0, totalSupply: 1e9, symbol: 'PD' }, PD);
    pt(ops, '0xpd', { sender_address: '0xf', bnb_amount: 0.06, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 }, PD);
    pt(ops, '0xpd', { sender_address: '0xsb', bnb_amount: 0.02, token_amount: 1e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 }, PD);
    pt(ops, '0xpd', { sender_address: '0xbigb', bnb_amount: 0.18, token_amount: 1e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 }, PD);
    patchSweepEmpty(ops, '0xpd', PD);
    build(ops, '0xpd', T0 + 5000, 'pd1', PD);
    pt(ops, '0xpd', { sender_address: '0xbigb', bnb_amount: 0.01, token_amount: 1e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 4000, log_index: 1 }, PD);
    build(ops, '0xpd', T0 + 5000, 'pd2', PD);
    ops.push({ op: 'useInstance', instance: 'default' });

    return mkDef('fa-t4d-params-001', {
        ops,
        description: '18 项 T4d factorParams + T4a holderDustBnb/slowDevAvgWinMs/minPriceUpdateBnb：pA 全量自定义（bigHolder .5/smartBot .05/famousBig .5/bigBuyer .2/famousSellWin 1000/smartBig .5/smartSellWin 1000/smartUnwind .6/inflow 全套自定义/machine 1000+500/firstBig 1.0/holderDust .05/slowDev 1000/minPrice .01）；pB 全 0（bigHolder 0/smartBot 0/famousBig 0/bigBuyer 0/卖窗 0/smartUnwind 0/inflow 0 边界/machine 0/firstBig 0/holderDust 0/slowDev 0）；pC 负值/负窗；pD 部分覆盖默认合并（覆盖 famousBig .05 生效/默认 smartBot .02 与 bigBuyer .19 保持）',
    });
}

function checkParams001(fx) {
    const e = fx.expect;
    const pa1 = getFactorSnap(fx, 'pa1');
    assertHasT4DKeys(pa1, 'pa1');
    assertEq(pa1.smartBotCount, 0, 'pa1 smartBot .049<.05 →0');
    assertEq(pa1.bigHolderTotal, 1, 'pa1 bigHolder .5 恰线 →1');
    assertEq(pa1.bigHolderPresent, 1, 'pa1 bigHolder present1');
    assertEq(pa1.bigBuyersCount, 4, 'pa1 bigBuyers count4（.2 线）');
    assertEq(pa1.bigBuyersHeldDust, 3, 'pa1 held3（dust .05→50000 tokens，mid 30000 不计）');
    assertEq(pa1.famousSellPendingSec, null, 'pa1 pend null');
    assertEq(pa1.sinceLastFamousBigBuySec, null, 'pa1 famousBig .3<.5 null');
    assertEq(pa1.sinceLastFamousAnyBuySec, 3.0, 'pa1 sinceFamousAny 3.0');
    assertEq(pa1.sinceLastSmartBigBuySec, null, 'pa1 smartBig .3<.5 null');
    assertEq(pa1.sinceLastSmartAnyBuySec, 2.0, 'pa1 sinceSmartAny 2.0');
    assertEq(pa1.machineNetBuy180, 0.1, 'pa1 machine closed 1000 window .1');
    const pa2 = getFactorSnap(fx, 'pa2');
    assertEq(pa2.smartBotCount, 1, 'pa2 smartBot .001 unreliable + .01 + .04 = .05 →1');
    assertEq(pa2.sinceLastFamousBigBuySec, 1.0, 'pa2 famousBig .5 恰线 → since 1.0');
    assertEq(pa2.sinceLastSmartBigBuySec, 0.5, 'pa2 smartBig .5 恰线 → since .5');
    assertEq(getFactorSnap(fx, 'pa3In').recentFamousSellBnb, 0.1, 'pa3In famous .1');
    assertEq(getFactorSnap(fx, 'pa3In').recentSmartSellBnb, 0.1, 'pa3In smart .1');
    assertEq(getFactorSnap(fx, 'pa3In2').recentFamousSellBnb, 0.1, 'pa3In2 5999 内 .1');
    assertEq(getFactorSnap(fx, 'pa3In2').recentSmartSellBnb, 0.1, 'pa3In2 smart .1');
    assertEq(getFactorSnap(fx, 'pa3Out').recentFamousSellBnb, 0, 'pa3Out 6000 严格 > 出窗 0');
    assertEq(getFactorSnap(fx, 'pa3Out').recentSmartSellBnb, 0, 'pa3Out smart 0');
    assertEq(getFactorSnap(fx, 'pa4a').smartBigPosRemainPct, null, 'pa4a pc .5 < .6 null');
    assertEq(getFactorSnap(fx, 'pa4a').smartBigPosWallets, 0, 'pa4a wallets0');
    assertEq(getFactorSnap(fx, 'pa4b').smartBigPosRemainPct, 100, 'pa4b pc1.0≥.6 100');
    assertEq(getFactorSnap(fx, 'pa4b').smartBigPosWallets, 1, 'pa4b wallets1');
    assertEq(getFactorSnap(fx, 'pa5a').firstBigBuyerHoldPct, null, 'pa5a .6<1.0 null');
    assertEq(getFactorSnap(fx, 'pa5b').firstBigBuyerHoldPct, 100, 'pa5b 1.0 恰线 latch B→100');
    assertEq(e.pa5State._firstBigBuyer, { wallet: '0xB', tokens: 50e6 }, 'pa5State latch B');
    assertEq(e.pa6State._machineFlowRing, [{ ts: T0 + 3001, b: 0.1 }], 'pa6 裁剪（win+margin=1500）');
    assertEq(getFactorSnap(fx, 'pa6Closed').machineNetBuy180, 0.1, 'pa6Closed');
    assertEq(getFactorSnap(fx, 'pa6Out').machineNetBuy180, 0, 'pa6Out');
    assertEq(e.piState._inflowEventAt, null, 'pi 残 40<50 不触发');
    assertEq(e.pi2State._inflowEventAt, T0 + 2000, 'pi2 残 50 恰线触发');
    assertEq(getFactorSnap(fx, 'pi2Exact').smartInflowReady, 1, 'pi2Exact ready 5000');
    assertEq(getFactorSnap(fx, 'pi2Out').smartInflowReady, 0, 'pi2Out');
    const pim = mapEntries(e.pimState._inflowEntities);
    assertClose(pim.get('0xpm1').amt, 0.42, 'pim mirrorTol .1 合并 .42');
    assertEq(pim.get('0xpm2'), pim.get('0xpm1'), 'pim 共享实体');
    const pit = mapEntries(e.pitState._inflowEntities);
    assertEq(pit.size, 1, 'pit minFirst .2 只 0.2 入');
    assertEq(pit.has('0xsm'), true, 'pit sm');
    assertEq(e.pa7State._slowDevBuyRing.length, 128, 'pa7 crop 后 128');
    assertEq(e.pa7State._slowDevBuyRing[0].ts, T0 + 50000, 'pa7 首条为 50000');

    const pb1 = getFactorSnap(fx, 'pb1');
    assertEq(pb1.bigHolderTotal, 1, 'pb1 bigHolder 0 线 total1');
    assertEq(pb1.bigHolderPresent, 1, 'pb1 present1');
    assertClose(pb1.bigHolderShare, 0.001, 'pb1 share 1e6/1e9');
    assertEq(pb1.smartBotCount, 1, 'pb1 smartBot 0 线 1');
    assertEq(pb1.bigBuyersCount, 1, 'pb1 bigBuyers 0 线 1');
    assertEq(pb1.bigBuyersHeldDust, 1, 'pb1 held1');
    assertEq(pb1.firstBigBuyerHoldPct, 100, 'pb1 firstBig 0 线 100');
    assertEq(pb1.smartBigPosRemainPct, 100, 'pb1 smartUnwind 0 线 100');
    assertEq(pb1.smartBigPosWallets, 1, 'pb1 smartUnwind wallets1');
    assertEq(pb1.machineNetBuy180, 0.1, 'pb1 machine 0 窗 closed .1');
    assertEq(pb1.sinceLastFamousBigBuySec, 0, 'pb1 famousBig 0 线 since0');
    assertEq(pb1.sinceLastSmartBigBuySec, 0, 'pb1 smartBig 0 线 since0');
    assertEq(getFactorSnap(fx, 'pb1Next').machineNetBuy180, 0, 'pb1Next machine 0 窗 next 0');
    assertEq(getFactorSnap(fx, 'pb2Now').recentFamousSellBnb, 0, 'pb2Now famous win0 0');
    assertEq(getFactorSnap(fx, 'pb2Now').recentSmartSellBnb, 0, 'pb2Now smart win0 0');
    assertEq(getFactorSnap(fx, 'pb2Before').recentFamousSellBnb, 0.1, 'pb2Before famous .1');
    assertEq(getFactorSnap(fx, 'pb2Before').recentSmartSellBnb, 0.1, 'pb2Before smart .1');
    const pb3 = mapEntries(e.pb3State._inflowEntities);
    assertEq(pb3.size, 3, 'pb3 3 实体（mirrorTol0 不镜像）');
    assertEq(e.pb3State._inflowEventAt, T0 + 1000, 'pb3 同 ts 窗0/链额0/priceTol0 触发');
    assertEq(getFactorSnap(fx, 'pb3Ready').smartInflowReady, 1, 'pb3Ready hold0');
    assertEq(getFactorSnap(fx, 'pb3Out').smartInflowReady, 0, 'pb3Out');
    assertEq(e.pb4State._slowDevBuyRing.length, 1, 'pb4 slowDev 0 窗每次仅当前 1 条');
    assertEq(e.pb4State._slowDevBuyRing[0].ts, T0 + 2280, 'pb4 ring ts 最后一条');

    const pc1 = getFactorSnap(fx, 'pc1');
    assertEq(pc1.bigBuyersCount, 1, 'pc1 bigBuyer neg 线 1');
    assertEq(pc1.bigBuyersHeldDust, 1, 'pc1 held1（holderDust -1 不固化 dust 0）');
    assertEq(pc1.smartBotCount, 1, 'pc1 smartBot neg 线 1');
    assertEq(pc1.smartBigPosWallets, 1, 'pc1 smartUnwind -1 wallets1');
    assertEq(pc1.smartBigPosRemainPct, 100, 'pc1 remain100');
    assertEq(pc1.firstBigBuyerHoldPct, 100, 'pc1 firstBig -1 latch 100');
    assertEq(pc1.sinceLastFamousBigBuySec, 1.0, 'pc1 famousBig -1 set → since1.0');
    assertEq(pc1.sinceLastSmartBigBuySec, 1.0, 'pc1 smartBig -1 set → since1.0');
    assertEq(e.pc2State._inflowEventAt, null, 'pc2 maxChain -1：0 > -1 不触发');
    assertEq(mapEntries(e.pc2State._inflowEntities).size, 3, 'pc2 3 实体');

    const pd1 = getFactorSnap(fx, 'pd1');
    assertEq(pd1.sinceLastFamousBigBuySec, 4.0, 'pd1 famousBig 覆盖 .05 生效 since4.0');
    assertEq(pd1.smartBotCount, 1, 'pd1 默认 smartBotMin .02 保持');
    assertEq(pd1.bigBuyersCount, 0, 'pd1 默认 bigBuyer .19 未达 0');
    assertEq(getFactorSnap(fx, 'pd2').bigBuyersCount, 1, 'pd2 默认 .19 恰线入 1');
}

// ───────────────────────── 18. fa-t4d-prune-multi-001 ─────────────────────────

function buildPruneMulti001() {
    const ops = [];
    setRosters(ops, {
        famousCopy: ['0xf1'], famousBehavior: { '0xf1': 'swing' }, smartMoney: ['0xsm'],
        smartBot: ['0xsb'], machine: ['0xm'],
    });
    reg(ops, '0xpr', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xcr', createTxHash: '0xcreate', symbol: 'PR' });
    pt(ops, '0xpr', { sender_address: '0xdev', bnb_amount: 0.1, token_amount: 10e6, tx_hash: '0xcreate', price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xpr', { sender_address: '0xf1', bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    pt(ops, '0xpr', { sender_address: '0xsm', bnb_amount: 1.0, token_amount: 10e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 3000, log_index: 1 });
    pt(ops, '0xpr', { sender_address: '0xm', bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 3500, log_index: 1 });
    pt(ops, '0xpr', { sender_address: '0xdmp', bnb_amount: 4.0, token_amount: 1e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 4000, log_index: 1 });
    pt(ops, '0xpr', { trade_type: 'sell', sender_address: '0xdmp', bnb_amount: 0.5, token_amount: 3e5, price_bnb: 1e-6, block_number: 6, timestamp: T0 + 5000, log_index: 1 });
    pt(ops, '0xpr', { trade_type: 'sell', sender_address: '0xdmp', bnb_amount: 0.5, token_amount: 3e5, price_bnb: 1e-6, block_number: 7, timestamp: T0 + 6000, log_index: 1 });
    for (const [w, li] of [['0xie1', 10], ['0xie2', 11], ['0xie3', 12]]) {
        call(ops, 'callNoteSmartInflow', { token: '0xpr', wallet: w, priceBnb: 1e-6, bnbAmount: 0.1, tokenAmount: 1e8, ts: T0 + 7000 + (li - 10) * 100, blockNumber: li, isBuy: true }, undefined);
    }
    patchSweepEmpty(ops, '0xpr');
    build(ops, '0xpr', T0 + 9500, 'beforePrune');
    state(ops, '0xpr', ST_T4D_FIELDS, 'beforePruneState');
    call(ops, 'pruneStaleTokens', { maxAgeMs: 1000, heldTokens: [], nowMs: T0 + 100000 }, 'pruned');
    build(ops, '0xpr', T0 + 100000, 'afterPruneBuild');
    reg(ops, '0xpr', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xcr', createTxHash: '0xcreate', symbol: 'PR' });
    state(ops, '0xpr', ST_T4D_FIELDS, 'reRegState');
    pt(ops, '0xpr', { sender_address: '0xcr', bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xpr', { sender_address: '0xsm', bnb_amount: 1.0, token_amount: 10e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xpr');
    build(ops, '0xpr', T0 + 5000, 'afterReBuy');
    state(ops, '0xpr', ['_smartPosPeak', '_devSelfBuyTokens', '_devWallets'], 'afterReBuyState');

    // 两实例共享 roster + 各自 state 隔离；resetShared 只清共享面
    newFa(ops, 'inst2', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'default' });
    reg(ops, '0xiso', { createdAtMs: T0, totalSupply: 1e9, symbol: 'ISO' });
    pt(ops, '0xiso', { sender_address: '0xf1', bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xiso');
    build(ops, '0xiso', T0 + 5000, 'isoDefault');
    ops.push({ op: 'useInstance', instance: 'inst2' });
    reg(ops, '0xiso', { createdAtMs: T0, totalSupply: 1e9, symbol: 'ISO' });
    patchSweepEmpty(ops, '0xiso');
    build(ops, '0xiso', T0 + 5000, 'isoInst2Empty');
    pt(ops, '0xiso', { sender_address: '0xf1', bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    build(ops, '0xiso', T0 + 5000, 'isoInst2After');
    ops.push({ op: 'useInstance', instance: 'default' });
    build(ops, '0xiso', T0 + 5000, 'isoDefaultAgain');
    call(ops, 'resetShared', {});
    build(ops, '0xiso', T0 + 5000, 'afterResetOld');
    newFa(ops, 'inst3', cfg(), T0);
    reg(ops, '0xiso3', { createdAtMs: T0, totalSupply: 1e9, symbol: 'IS3' });
    pt(ops, '0xiso3', { sender_address: '0xf1', bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xiso3');
    build(ops, '0xiso3', T0 + 5000, 'inst3NoRoster');
    ops.push({ op: 'useInstance', instance: 'default' });

    return mkDef('fa-t4d-prune-multi-001', {
        ops,
        description: 'prune 删 state 后复流：dev/smartPos/famousGrp/inflow/dump/wallet/evenBuckets 全部从空起（重注册 T4d 字段默认；重买 smartPos 新峰 100 不释放）+ 两实例共享 roster（inst2 见 f1 famous）且 state 隔离（inst2 空态 0 vs default 1）+ resetShared 只清共享面（已有 state 残留 famousLifetimeN1 但读门 famousCopyCirc 0；新实例 inst3 未注入 roster → 0）',
    });
}

function checkPruneMulti001(fx) {
    const e = fx.expect;
    const bs = e.beforePruneState;
    assertEq(bs._devSelfBuyTokens, 10e6, 'before devSelf tokens 10M');
    assertEq(bs._devWallets, { $jsSet: ['0xcr', '0xdev'] }, 'before devWallets');
    assertEq(bs._famousLifetimeBuyBnb, 0.3, 'before famousLifetimeBnb');
    assertEq(bs._famousLifetimeBuyWallets, { $jsSet: ['0xf1'] }, 'before famousLifetimeWallets');
    assertEq(bs._famousGrpPosNet, { swing: 10e6 }, 'before grpPosNet swing');
    assertEq(bs._inflowEventAt, T0 + 7000, 'before inflowEventAt（f1/sm/ie1 链尾 7000）');
    assertEq(bs._dumpBest, { wallet: '0xdmp', mb: 4, lastSellTs: T0 + 6000 }, 'before dumpBest');
    assertTrue(bs._smartPosPeak.$jsMap.length === 1, 'before smartPosPeak 1');
    assertTrue(bs._evenBuyBuckets.$jsMap.length >= 1, 'before evenBuyBuckets 非空');
    assertEq(bs._machineFlowRing.length, 1, 'before machineFlowRing 1');
    assertTrue(bs._famousFollowAnchors.length >= 1, 'before famousFollowAnchors 非空');
    assertTrue(bs._slowDevBuyRing.length >= 1, 'before slowDevBuyRing 非空');
    assertEq(getFactorSnap(fx, 'beforePrune').devSelfBuySupplyPct, 1, 'before devSelf 1');
    assertEq(e.pruned, 1, 'pruned 1');
    assertEq(e.afterPruneBuild, null, 'afterPruneBuild null');
    const rr = e.reRegState;
    assertEq(rr._devSelfBuyTokens, 0, 'reReg self tokens 0');
    assertEq(rr._devWallets, { $jsSet: ['0xcr'] }, 'reReg devWallets 仅 creator');
    assertEq(rr._famousLifetimeBuyBnb, 0, 'reReg famousLifetime 0');
    assertEq(rr._famousLifetimeBuyWallets, { $jsSet: [] }, 'reReg lifetimeWallets empty');
    assertEq(rr._famousGrpBuyWallets, null, 'reReg grpBuyWallets null');
    assertEq(rr._famousGrpPosNet, null, 'reReg grpPosNet null');
    assertEq(rr._inflowEntities, { $jsMap: [] }, 'reReg inflow empty');
    assertEq(rr._inflowEventAt, null, 'reReg inflowEventAt null');
    assertEq(rr._dumpBest, null, 'reReg dumpBest null');
    assertEq(rr._walletDump, { $jsMap: [] }, 'reReg walletDump empty');
    assertEq(rr._smartPosPeak, { $jsMap: [] }, 'reReg smartPosPeak empty');
    assertEq(rr._smartLifetimeBuyWallets, { $jsSet: [] }, 'reReg smartLifetime empty');
    assertEq(rr._evenBuyBuckets, { $jsMap: [] }, 'reReg evenBuckets empty');
    assertEq(rr._firstBigBuyer, null, 'reReg firstBigBuyer null');
    assertEq(rr._machineFlowRing, [], 'reReg machine ring empty');
    assertEq(rr._slowDevBuyRing, [], 'reReg slowDev empty');
    assertEq(rr._famousSellEvents, [], 'reReg famousSellEvents empty');
    const ab = getFactorSnap(fx, 'afterReBuy');
    assertEq(ab.devSelfBuySupplyPct, 0, 'afterReBuy devSelf 0');
    assertEq(ab.devHoldSupplyPct, 1, 'afterReBuy devHold 1');
    const arb = e.afterReBuyState;
    const sp = arb._smartPosPeak.$jsMap[0][1];
    assertEq(sp.lastSeq, 2 * 1e7 + 1, 'afterReBuy smartPos new seq 2e7+1');
    assertEq(sp.cur, { net: 10e6, pk: 10e6, pc: 1, bt: 10e6, bb: 1 }, 'afterReBuy smartPos fresh peak 100');
    assertEq(ab.smartBigPosRemainPct, 100, 'afterReBuy remain 100');
    assertEq(ab.smartBigPosWallets, 1, 'afterReBuy wallets 1');
    assertEq(ab.famousLifetimeBuyN, 0, 'afterReBuy famousLifetime 0');
    assertEq(ab.dumpingBuyerMaxBuyBnb, 0, 'afterReBuy dump 0');
    assertEq(ab.smartInflowReady, 0, 'afterReBuy inflow 0');

    assertEq(getFactorSnap(fx, 'isoDefault').famousLifetimeBuyN, 1, 'isoDefault lifetime 1');
    assertEq(getFactorSnap(fx, 'isoDefault').famousSwingBuyN, 1, 'isoDefault swing 1');
    assertEq(getFactorSnap(fx, 'isoInst2Empty').famousLifetimeBuyN, 0, 'isoInst2Empty 0（state 隔离）');
    assertEq(getFactorSnap(fx, 'isoInst2After').famousLifetimeBuyN, 1, 'isoInst2After 1（roster 共享）');
    assertEq(getFactorSnap(fx, 'isoDefaultAgain').famousLifetimeBuyN, 1, 'isoDefaultAgain 1（互不串扰）');
    assertEq(getFactorSnap(fx, 'afterResetOld').famousLifetimeBuyN, 1, 'afterResetOld state 残留 1');
    assertEq(getFactorSnap(fx, 'afterResetOld').famousCopyWalletCircPct, 0, 'afterResetOld 读门 roster 已清 → 0');
    assertEq(getFactorSnap(fx, 'inst3NoRoster').famousLifetimeBuyN, 0, 'inst3NoRoster 0（reset 后新实例无 roster）');
}

// ───────────────────────── 19. fa-t4d-subset-001 ─────────────────────────

function buildSubset001() {
    const ops = [];
    // A top1/top2/_circDen 交互 + sniper 触发 top20 趟 + maxCopy/smartCopy 门 2
    setRosters(ops, { copy: ['0xA'], smartMoney: ['0xA'] });
    reg(ops, '0xchen', { createdAtMs: T0, totalSupply: 1e9, symbol: 'CH' });
    pt(ops, '0xchen', { sender_address: '0xA', bnb_amount: 0.1, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xchen', { trade_type: 'sell', sender_address: '0xB', bnb_amount: 0.05, token_amount: 5e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xchen');
    build(ops, '0xchen', T0 + 5000, 'chenFull');
    buildNeeded(ops, '0xchen', T0 + 5000, ['top1HolderSupplyPct'], 'chenN1');
    buildNeeded(ops, '0xchen', T0 + 5000, ['top2HolderSupplyPct'], 'chenN2');
    buildNeeded(ops, '0xchen', T0 + 5000, ['age'], 'chenAge');
    setRoster(ops, 'sniper', []);
    buildNeeded(ops, '0xchen', T0 + 5000, ['sniperHolderShare'], 'chenSniper');
    buildNeeded(ops, '0xchen', T0 + 5000, ['maxCopyWalletHolderCircPct'], 'chenMaxCopy');
    buildNeeded(ops, '0xchen', T0 + 5000, ['smartCopyWalletCircPct'], 'chenSmartCopy');

    // B top20 泄漏（w1 路由 + dev）
    clearAllRosters(ops);
    reg(ops, '0xleak', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xdev', symbol: 'LK' });
    pt(ops, '0xleak', { sender_address: '0xw1', trader_address: ROUTER, bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xleak', { sender_address: '0xdev', bnb_amount: 0.3, token_amount: 5e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 2000, log_index: 1 });
    patchSweepEmpty(ops, '0xleak');
    buildNeeded(ops, '0xleak', T0 + 5000, ['top2HolderSupplyPct'], 'leakNeed');
    build(ops, '0xleak', T0 + 5000, 'leakFull');

    // C famous 组 16 键共享
    setRosters(ops, { famousCopy: ['0xw1'], famousBehavior: { '0xw1': 'scalper' } });
    reg(ops, '0xfgrp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FG' });
    pt(ops, '0xfgrp', { sender_address: '0xw1', bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xfgrp');
    buildNeeded(ops, '0xfgrp', T0 + 2000, ['famousSwingBuyN'], 'fgrpNeed');

    // D notorious 共享（supply0→null / supply>0 / 无 roster→0）
    clearAllRosters(ops);
    setRoster(ops, 'notorious', ['0xn1']);
    reg(ops, '0xnot0', { createdAtMs: T0, totalSupply: 0, symbol: 'N0' });
    pt(ops, '0xnot0', { sender_address: '0xn1', bnb_amount: 0.1, token_amount: 30e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xnot0');
    buildNeeded(ops, '0xnot0', T0 + 5000, ['notoriousWalletCircPct'], 'not0Need');
    reg(ops, '0xnot1', { createdAtMs: T0, totalSupply: 1e9, symbol: 'N1' });
    pt(ops, '0xnot1', { sender_address: '0xn1', bnb_amount: 0.1, token_amount: 30e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xnot1');
    buildNeeded(ops, '0xnot1', T0 + 5000, ['notoriousWalletCircPct'], 'not1Need');
    setRoster(ops, 'notorious', null);
    reg(ops, '0xnot2', { createdAtMs: T0, totalSupply: 0, symbol: 'N2' });
    pt(ops, '0xnot2', { sender_address: '0xn1', bnb_amount: 0.1, token_amount: 30e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xnot2');
    buildNeeded(ops, '0xnot2', T0 + 5000, ['notoriousWalletCircPct'], 'not2Need');

    // E famousCopy 共享 circ/supply vs buy/hold 独立
    setRosters(ops, { famousCopy: ['0xw1'] });
    reg(ops, '0xfcp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'FC' });
    pt(ops, '0xfcp', { sender_address: '0xw1', bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xfcp');
    buildNeeded(ops, '0xfcp', T0 + 5000, ['famousCopyWalletSupplyPct'], 'fcpPairs');
    buildNeeded(ops, '0xfcp', T0 + 5000, ['famousBuySharePct'], 'fcpBuy');
    buildNeeded(ops, '0xfcp', T0 + 5000, ['famousHoldSharePct'], 'fcpHold');

    // F sybil 三键共享（holdersExSybil 为 T4a 键）
    clearAllRosters(ops);
    setRoster(ops, 'sybil', ['0xw1']);
    reg(ops, '0xsyb', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SY' });
    pt(ops, '0xsyb', { sender_address: '0xw1', bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xsyb');
    buildNeeded(ops, '0xsyb', T0 + 5000, ['holdersExSybil'], 'sybShares');
    buildNeeded(ops, '0xsyb', T0 + 5000, ['age'], 'sybAge');

    // G smartBigPos 共享
    setRoster(ops, 'sybil', null);
    setRoster(ops, 'smartMoney', ['0xsm']);
    reg(ops, '0xsbp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SP' });
    call(ops, 'callNoteSmartPosition', { token: '0xsbp', wallet: '0xsm', isBuy: true, bnbAmount: 1.0, tokenAmount: 10e6, seq: 1 }, undefined);
    patchSweepEmpty(ops, '0xsbp');
    buildNeeded(ops, '0xsbp', T0 + 1000, ['smartBigPosWallets'], 'sbpNeed');
    buildNeeded(ops, '0xsbp', T0 + 1000, ['age'], 'sbpAge');

    // H cheatCrew 共享
    setRoster(ops, 'smartMoney', null);
    setRoster(ops, 'cheatCrew', ['0xw1']);
    reg(ops, '0xccs', { createdAtMs: T0, totalSupply: 1e9, symbol: 'CS' });
    pt(ops, '0xccs', { sender_address: '0xw1', bnb_amount: 0.3, token_amount: 10e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000, log_index: 1 });
    patchSweepEmpty(ops, '0xccs');
    buildNeeded(ops, '0xccs', T0 + 5000, ['cheatCrewWallets'], 'ccsNeed');
    buildNeeded(ops, '0xccs', T0 + 5000, ['age'], 'ccsAge');

    // I sweep 共享
    setRoster(ops, 'cheatCrew', null);
    reg(ops, '0xswp', { createdAtMs: T0, totalSupply: 1e9, symbol: 'SW' });
    patchSweep(ops, '0xswp', { maxWallets: new Set(['0xw1']), walletsAll: [[1, ['0xw1']]], bnbAll: [[1, 1]] });
    buildNeeded(ops, '0xswp', T0 + 5000, ['maxBlockBuyWallets'], 'swpNeed');
    buildNeeded(ops, '0xswp', T0 + 5000, ['age'], 'swpAge');

    // J bundle 分支（5 钱包同块）
    reg(ops, '0xbun', { createdAtMs: T0, totalSupply: 1e9, symbol: 'BN' });
    for (let i = 1; i <= 5; i++) {
        pt(ops, '0xbun', { sender_address: `0xb${i}`, bnb_amount: 0.1, token_amount: 1e6, price_bnb: 1e-6, block_number: 1, timestamp: T0 + 1000 + i, log_index: i });
    }
    patchSweep(ops, '0xbun', {
        maxWallets: new Set(['0xb1', '0xb2', '0xb3', '0xb4', '0xb5']),
        walletsAll: [[1, ['0xb1', '0xb2', '0xb3', '0xb4', '0xb5']]],
        bnbAll: [[1, 0.5]],
    });
    build(ops, '0xbun', T0 + 5000, 'bunFull');
    buildNeeded(ops, '0xbun', T0 + 5000, ['bundleClusterSize'], 'bunNeedBundle');
    buildNeeded(ops, '0xbun', T0 + 5000, ['age'], 'bunNeedAge');
    buildNeeded(ops, '0xbun', T0 + 5000, ['maxBlockBuyCircPct'], 'bunNeedMax');

    // K fast23 subset vs full + 慢路径回落
    clearAllRosters(ops);
    setRosters(ops, {
        famousCopy: ['0xf1', '0xf2'], famousBehavior: { '0xf1': 'scalper', '0xf2': 'swing' },
        notorious: ['0xf2'], smartMoney: ['0xsm'], sybil: ['0xw1', '0xw3'], cheatCrew: ['0xw4'],
        copy: ['0xw1', '0xw3'], smartBot: ['0xf1'], machine: ['0xw1'], gmgnProfiled: ['0xw1'], sniper: ['0xw1'],
    });
    reg(ops, '0xfast', { createdAtMs: T0, totalSupply: 1e9, creatorAddress: '0xdev', createTxHash: '0xcreate', symbol: 'FS' });
    pt(ops, '0xfast', { sender_address: '0xdev', bnb_amount: 0.5, token_amount: 5e6, tx_hash: '0xcreate', price_bnb: 1e-6, block_number: 1, timestamp: T0 + 500, log_index: 1 });
    pt(ops, '0xfast', { sender_address: '0xf1', bnb_amount: 0.5, token_amount: 30e6, price_bnb: 1e-6, block_number: 2, timestamp: T0 + 1000, log_index: 1 });
    pt(ops, '0xfast', { sender_address: '0xf2', bnb_amount: 0.2, token_amount: 10e6, price_bnb: 1e-6, block_number: 3, timestamp: T0 + 1500, log_index: 1 });
    pt(ops, '0xfast', { sender_address: '0xw3', bnb_amount: 0.15, token_amount: 25e6, price_bnb: 1e-6, block_number: 4, timestamp: T0 + 1600, log_index: 1 });
    pt(ops, '0xfast', { sender_address: '0xw4', bnb_amount: 0.1, token_amount: 15e6, price_bnb: 1e-6, block_number: 5, timestamp: T0 + 2500, log_index: 1 });
    pt(ops, '0xfast', { sender_address: '0xw5', bnb_amount: 0.12, token_amount: 10e6, price_bnb: 1e-6, block_number: 6, timestamp: T0 + 3500, log_index: 1 });
    pt(ops, '0xfast', { sender_address: '0xw1', trader_address: ROUTER, bnb_amount: 0.5, token_amount: 35e6, price_bnb: 1e-6, block_number: 7, timestamp: T0 + 4000, log_index: 1 });
    pt(ops, '0xfast', { trade_type: 'sell', sender_address: '0xw5', bnb_amount: 0.05, token_amount: 10e6, price_bnb: 1e-6, block_number: 8, timestamp: T0 + 4200, log_index: 1 });
    pt(ops, '0xfast', { trade_type: 'sell', sender_address: '0xwSell', bnb_amount: 0.05, token_amount: 5e6, price_bnb: 1e-6, block_number: 9, timestamp: T0 + 4500, log_index: 1 });
    pt(ops, '0xfast', { trade_type: 'sell', sender_address: '0xf2', bnb_amount: 0.05, token_amount: 5e6, price_bnb: 1e-6, block_number: 10, timestamp: T0 + 5000, log_index: 1 });
    pt(ops, '0xfast', { sender_address: '0xsm', bnb_amount: 0.05, token_amount: 1e6, price_bnb: 1e-6, block_number: 11, timestamp: T0 + 6000, log_index: 1 });
    patchSweep(ops, '0xfast', {
        maxWallets: new Set(['0xf1']),
        walletsAll: [[1, ['0xdev']], [2, ['0xf1']], [3, ['0xf2']]],
        bnbAll: [[1, 0.5], [2, 0.5], [3, 0.2]],
    });
    build(ops, '0xfast', T0 + 9500, 'fastFull');
    buildTrigger(ops, '0xfast', T0 + 9500, T4D_FAST23_KEYS, 'subsetFast', null, T4D_FAST23_KEYS);
    buildTrigger(ops, '0xfast', T0 + 9500, ['top1HolderCircPct'], 'slowFallback');
    call(ops, 'countFactorKeys', { token: '0xfast', now: T0 + 9500, mode: 'needed', neededKeys: ['age'] }, 'fastNeedAgeCount');

    return mkDef('fa-t4d-subset-001', {
        ops,
        description: 'subset/fast23 + neededKeys 共享门交叉副作用（P15/P22/B3/R1）：A top1/top2 circ-den（full 100/100；[top1Supply]→top1C200；[top2Supply]→top2C200/top2S1/top3/5 .01；[sniper]→sniper0/top2C200/top2S1/top3/5 .01/gmgn0/dev0/top1C0；[maxCopy]/[smartCopy]→门2 Σ正净、maxCopy100/smartCopy100、不触 top20）；B [top2Supply] 泄漏 gmgnUser 66.67/devHold .5/top2C100/top2S1.5；C [famousSwingBuyN]→16 键整组（scalperN1/.3/100%/1.0）；D notorious 共享（supply0 [circ]→supply null / supply>0→100×3 / 无 roster→0）；E famousCopy supply 互算 vs buy/hold 独立；F sybil [holdersExSybil]→sybilCirc100/holdersEx0/buyEx0 vs [age]→0/1/.3；G smartBigPos [wallets]→100×1 vs [age]→null×0；H cheatCrew [wallets]→.3×1 vs [age]→0×0；I sweep [maxBlockBuyWallets]→1/null vs [age]→0/null；J bundle（5 钱包同块）full/maxBlockBuyCircPct/bundleClusterSize→100，[age]→0；K fast23 23 键 subset==full Object.is（sha 8ef08cf0…）+ 非快清单键回落慢路径（top1==full）+ needed age 445',
        subsetExpectIds: ['subsetFast'],
        t4ePatched: true,
    });
}

function checkSubset001(fx) {
    const e = fx.expect;
    const full = getFactorSnap(fx, 'chenFull');
    assertHasT4DKeys(full, 'chenFull');
    assertClose(full.top1HolderCircPct, 100, 'chen full top1C 100');
    assertClose(full.top1HolderSupplyPct, 1, 'chen full top1S 1');
    assertClose(full.top2HolderCircPct, 100, 'chen full top2C 100');
    assertClose(full.top2HolderSupplyPct, 1, 'chen full top2S 1');
    assertClose(full.top3HolderShare, 0.01, 'chen full top3 .01');
    assertClose(full.top5HolderShare, 0.01, 'chen full top5 .01');

    const n1 = getFactorSnap(fx, 'chenN1');
    assertHasT4DKeys(n1, 'chenN1');
    assertClose(n1.top1HolderCircPct, 200, 'chenN1 top1C 200');
    assertClose(n1.top1HolderSupplyPct, 1, 'chenN1 top1S 1');
    assertEq(n1.top2HolderCircPct, 0, 'chenN1 top2C 0');
    assertEq(n1.top2HolderSupplyPct, 0, 'chenN1 top2S 0');
    const n2 = getFactorSnap(fx, 'chenN2');
    assertEq(n2.top1HolderCircPct, 0, 'chenN2 top1C 0');
    assertEq(n2.top1HolderSupplyPct, 0, 'chenN2 top1S 0');
    assertClose(n2.top2HolderCircPct, 200, 'chenN2 top2C 200');
    assertClose(n2.top2HolderSupplyPct, 1, 'chenN2 top2S 1');
    assertClose(n2.top3HolderShare, 0.01, 'chenN2 top3 .01');
    assertClose(n2.top5HolderShare, 0.01, 'chenN2 top5 .01');
    const age = getFactorSnap(fx, 'chenAge');
    assertHasT4DKeys(age, 'chenAge');
    assertEq(age.top1HolderCircPct, 0, 'chenAge top1C 0');
    assertEq(age.top2HolderCircPct, 0, 'chenAge top2C 0');
    const sn = getFactorSnap(fx, 'chenSniper');
    assertEq(sn.sniperHolderShare, 0, 'chenSniper sniper 0');
    assertClose(sn.top2HolderCircPct, 200, 'R1 sniper 触发 top20 → top2C 200');
    assertClose(sn.top2HolderSupplyPct, 1, 'R1 top2S 1');
    assertClose(sn.top3HolderShare, 0.01, 'R1 top3 .01');
    assertClose(sn.top5HolderShare, 0.01, 'R1 top5 .01');
    assertEq(sn.gmgnUserPct, 0, 'R1 gmgn 0');
    assertEq(sn.devHoldSupplyPct, 0, 'R1 dev 0');
    assertEq(sn.top1HolderCircPct, 0, 'R1 top1C 0');
    assertEq(sn.top1HolderSupplyPct, 0, 'R1 top1S 0');
    assertClose(getFactorSnap(fx, 'chenMaxCopy').maxCopyWalletHolderCircPct, 100, 'chenMaxCopy 100');
    assertEq(getFactorSnap(fx, 'chenMaxCopy').top2HolderCircPct, 0, 'chenMaxCopy 不触 top20');
    assertClose(getFactorSnap(fx, 'chenSmartCopy').smartCopyWalletCircPct, 100, 'chenSmartCopy 100');

    const leak = getFactorSnap(fx, 'leakNeed');
    assertHasT4DKeys(leak, 'leakNeed');
    assertClose(leak.top2HolderCircPct, 100, 'leak top2C 100');
    assertClose(leak.top2HolderSupplyPct, 1.5, 'leak top2S 1.5');
    assertEq(leak.gmgnUserPct, 66.67, 'leak gmgnUser 66.67');
    assertClose(leak.devHoldSupplyPct, 0.5, 'leak devHold 0.5');
    assertEq(leak.top1HolderCircPct, 0, 'leak top1C 0');
    assertEq(leak.top1HolderSupplyPct, 0, 'leak top1S 0');
    assertClose(getFactorSnap(fx, 'leakFull').top2HolderCircPct, 100, 'leakFull top2C 100');

    const fg = getFactorSnap(fx, 'fgrpNeed');
    assertHasT4DKeys(fg, 'fgrpNeed');
    assertEq(fg.famousSwingBuyN, 0, 'fgrp swingN 0');
    assertEq(fg.famousScalperBuyN, 1, 'fgrp scalperN 1（共享门整组发射）');
    assertClose(fg.famousScalperBuyBnb, 0.3, 'fgrp scalperBnb .3');
    assertEq(fg.famousScalperHoldSharePct, 100, 'fgrp scalperHold 100');
    assertEq(fg.famousScalperSinceBuySec, 1.0, 'fgrp scalperSince 1.0');
    assertEq(fg.famousHolderBuyN, 0, 'fgrp holderN 0');
    assertEq(fg.famousPartialBuyN, 0, 'fgrp partialN 0');

    const n0 = getFactorSnap(fx, 'not0Need');
    assertHasT4DKeys(n0, 'not0Need');
    assertClose(n0.notoriousWalletCircPct, 100, 'not0 circ100');
    assertEq(n0.notoriousWalletSupplyPct, null, 'not0 supply null');
    const n1f = getFactorSnap(fx, 'not1Need');
    assertClose(n1f.notoriousWalletCircPct, 100, 'not1 circ100');
    assertClose(n1f.notoriousWalletSupplyPct, 3, 'not1 supply3');
    const n2f = getFactorSnap(fx, 'not2Need');
    assertEq(n2f.notoriousWalletCircPct, 0, 'not2 circ0');
    assertEq(n2f.notoriousWalletSupplyPct, 0, 'not2 supply0（无 roster 非 null）');

    const fcpP = getFactorSnap(fx, 'fcpPairs');
    assertClose(fcpP.famousCopyWalletCircPct, 100, 'fcpPairs circ100');
    assertClose(fcpP.famousCopyWalletSupplyPct, 1, 'fcpPairs supply1');
    assertEq(fcpP.famousBuySharePct, 0, 'fcpPairs buyShare0');
    assertEq(fcpP.famousHoldSharePct, 0, 'fcpPairs holdShare0');
    const fcpB = getFactorSnap(fx, 'fcpBuy');
    assertEq(fcpB.famousCopyWalletCircPct, 0, 'fcpBuy circ0');
    assertEq(fcpB.famousCopyWalletSupplyPct, 0, 'fcpBuy supply0');
    assertEq(fcpB.famousBuySharePct, 100, 'fcpBuy buy100');
    assertEq(fcpB.famousHoldSharePct, 0, 'fcpBuy hold0');
    const fcpH = getFactorSnap(fx, 'fcpHold');
    assertEq(fcpH.famousCopyWalletCircPct, 0, 'fcpHold circ0');
    assertEq(fcpH.famousCopyWalletSupplyPct, 0, 'fcpHold supply0');
    assertEq(fcpH.famousBuySharePct, 0, 'fcpHold buy0');
    assertEq(fcpH.famousHoldSharePct, 100, 'fcpHold hold100');

    const sybS = getFactorSnap(fx, 'sybShares');
    assertHasT4DKeys(sybS, 'sybShares');
    assertClose(sybS.sybilClusterHolderCircPct, 100, 'sybShares sybilCirc100');
    assertEq(sybS.holdersExSybil, 0, 'sybShares holdersEx0');
    assertClose(sybS.buyVolumeBnbExSybil, 0, 'sybShares buyEx0');
    const sybA = getFactorSnap(fx, 'sybAge');
    assertEq(sybA.sybilClusterHolderCircPct, 0, 'sybAge sybilCirc0');
    assertEq(sybA.holdersExSybil, 1, 'sybAge holdersEx1');
    assertClose(sybA.buyVolumeBnbExSybil, 0.3, 'sybAge buyEx .3');

    const sbpN = getFactorSnap(fx, 'sbpNeed');
    assertHasT4DKeys(sbpN, 'sbpNeed');
    assertEq(sbpN.smartBigPosRemainPct, 100, 'sbpNeed rem100');
    assertEq(sbpN.smartBigPosWallets, 1, 'sbpNeed wallets1');
    const sbpA = getFactorSnap(fx, 'sbpAge');
    assertEq(sbpA.smartBigPosRemainPct, null, 'sbpAge rem null');
    assertEq(sbpA.smartBigPosWallets, 0, 'sbpAge wallets0');

    const ccsN = getFactorSnap(fx, 'ccsNeed');
    assertClose(ccsN.cheatCrewBuyBnb, 0.3, 'ccsNeed bnb .3');
    assertEq(ccsN.cheatCrewWallets, 1, 'ccsNeed wallets1');
    assertEq(getFactorSnap(fx, 'ccsAge').cheatCrewBuyBnb, 0, 'ccsAge bnb0');
    assertEq(getFactorSnap(fx, 'ccsAge').cheatCrewWallets, 0, 'ccsAge wallets0');

    const swpN = getFactorSnap(fx, 'swpNeed');
    assertEq(swpN.maxBlockBuyWallets, 1, 'swpNeed wallets1');
    assertEq(swpN.postSweepMedBlockBuyBnb, null, 'swpNeed null');
    assertEq(getFactorSnap(fx, 'swpAge').maxBlockBuyWallets, 0, 'swpAge 0');
    assertEq(getFactorSnap(fx, 'swpAge').postSweepMedBlockBuyBnb, null, 'swpAge null');

    assertEq(getFactorSnap(fx, 'bunFull').maxBlockBuyCircPct, 100, 'bunFull maxCirc 100');
    assertEq(getFactorSnap(fx, 'bunNeedBundle').maxBlockBuyCircPct, 100, 'bunNeedBundle 兄弟键触发 bundle → maxCirc 100');
    assertEq(getFactorSnap(fx, 'bunNeedAge').maxBlockBuyCircPct, 0, 'bunNeedAge maxCirc 0');
    assertEq(getFactorSnap(fx, 'bunNeedMax').maxBlockBuyCircPct, 100, 'bunNeedMax 内联 → 100');

    const ff = getFactorSnap(fx, 'fastFull');
    assertHasT4DKeys(ff, 'fastFull');
    assertEq(ff.smartLifetimeBuyN, 1, 'fast smartLifetime 1');
    assertEq(ff.famousLifetimeBuyN, 2, 'fast famousLifetime 2');
    assertEq(ff.famousFollowSlotMaxWallets, 3, 'fast follow 3');
    assertEq(ff.cheatCrewBuyBnb, 0.1, 'fast cheatCrew .1');
    assertEq(ff.recentFamousSellBnb, 0.05, 'fast recentFamousSell .05');
    assertEq(ff.sinceLastFamousBigBuySec, 8.0, 'fast sinceFamousBig 8.0');
    assertEq(ff.devSelfBuySupplyPct, 0.5, 'fast devSelf .5');
    assertEq(ff.devHoldSupplyPct, 0.5, 'fast devHold .5');
    assertEq(ff.bigBuyersCount, 4, 'fast bigBuyers 4');
    assertEq(ff.bigBuyersHeldDust, 4, 'fast held 4');
    assertEq(ff.famousParticipantWallets, 1, 'fast participant 1');
    assertEq(ff.maxBlockBuyCircPct, 25.9, 'fast maxBlockBuyCircPct 25.9（30/116*100→round1）');
    assertEq(ff.maxBlockBuyWallets, 1, 'fast maxBlockBuyWallets 1');
    assertEq(ff.postSweepMedBlockBuyBnb, 0.5, 'fast postSweep .5（偶数取上中位 [.2,.5]→idx1）');

    const sf = e.subsetFast;
    assertTrue(sf && typeof sf === 'object', 'subsetFast 存在');
    const sfKeys = Object.keys(sf).sort();
    assertEq(sfKeys, [...T4D_FAST23_KEYS].sort(), 'subsetFast 恰 23 键集合');
    for (const k of T4D_FAST23_KEYS) {
        if (!Object.is(sf[k], ff[k])) throw new Error(`subsetFast.${k}: ${sf[k]} !== full ${ff[k]}`);
    }
    const slow = getFactorSnap(fx, 'slowFallback');
    assertHasT4DKeys(slow, 'slowFallback');
    assertClose(slow.top1HolderCircPct, ff.top1HolderCircPct, 'slowFallback top1Circ == full');
    assertEq(e.fastNeedAgeCount, { count: 445 }, 'fast neededKeys age count 445');
}

// ───────────────────────── 20. fa-t4d-random-001..003 ─────────────────────────

const RAND_PARAM_CHOICES = {
    bigHolderMinCumBuyBnb: [0.5, 1, 2],
    smartBotMinBuyBnb: [0.01, 0.02, 0.05],
    famousBigBuyBnb: [0.05, 0.09, 0.2],
    bigBuyerCohortMinBnb: [0.1, 0.19, 0.3],
    famousSellWinMs: [30000, 60000, 120000],
    smartBigBuyBnb: [0.01, 0.02, 0.05],
    smartSellWinMs: [30000, 60000, 120000],
    smartUnwindBigPosBnb: [0.1, 0.3, 0.6],
    inflowMinFirstBnb: [0.05, 0.1, 0.2],
    inflowWindowMs: [300000, 600000],
    inflowPriceTol: [0.01, 0.02, 0.05],
    inflowMaxChainBnb: [3, 5, 10],
    inflowReadyHoldMs: [30000, 60000],
    inflowMirrorAmtTol: [0.01, 0.05],
    inflowPresenceMinRatio: [0, 0.05],
    machineFlowWinMs: [90000, 180000],
    machineFlowMarginMs: [30000, 60000],
    firstBigBuyerMinBnb: [0.2, 0.3, 0.5],
    holderDustBnb: [0.01, 0.015, 0.05],
    slowDevAvgWinMs: [60000, 120000],
    minPriceUpdateBnb: [0.001, 0.002, 0.005],
};

function randomConfig(rng, includeProb) {
    const fp = {};
    for (const [k, vals] of Object.entries(RAND_PARAM_CHOICES)) {
        if (rng() < includeProb) fp[k] = vals[Math.floor(rng() * vals.length)];
    }
    return cfg({ fourmemeWs: { factorParams: fp } });
}

function randomRosters(rng, pool) {
    const shuffled = pool.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const take = (n) => shuffled.slice(0, Math.min(n, shuffled.length));
    const maybe = (minN, maxN) => {
        const r = rng();
        if (r < 0.15) return null;
        if (r < 0.25) return [];
        const n = minN + Math.floor(rng() * (maxN - minN + 1));
        return take(n);
    };
    const famous = maybe(1, 5);
    const behavior = {};
    if (famous && famous.length) {
        const groups = ['scalper', 'swing', 'holder', 'partial', 'unknown'];
        for (const w of famous) {
            if (rng() < 0.85) behavior[w.toLowerCase()] = groups[Math.floor(rng() * groups.length)];
        }
        if (rng() < 0.3) behavior[pool[Math.floor(rng() * pool.length)].toLowerCase()] = 'partial';
    }
    const rosters = {
        smartBot: maybe(1, 4),
        sniper: maybe(1, 4),
        copy: maybe(1, 4),
        gmgnProfiled: maybe(1, 4),
        famousCopy: famous,
        notorious: rng() < 0.5 && famous && famous.length ? famous.slice(0, Math.max(1, Math.floor(famous.length / 2))) : maybe(1, 3),
        smartMoney: maybe(1, 4),
        famousBehavior: famous && famous.length ? behavior : null,
        machine: maybe(1, 3),
        cheatCrew: maybe(1, 3),
        sybil: maybe(1, 4),
    };
    return rosters;
}

function seedPatchFields() {
    return {
        _evenBuyBuckets: new Map([['0.5000', new Set(['0xSeedW'])]]),
        _smartPosPeak: new Map([['0xseedw', {
            base: { net: 0, pk: 0, pc: 0, bt: 0, bb: 0 },
            cur: { net: 5e6, pk: 5e6, pc: 0.5, bt: 5e6, bb: 0.5 },
            evs: [{ s: 1, d: 5e6, t: 5e6, b: 0.5 }],
            lastSeq: 1,
        }]]),
        _famousGrpBuyWallets: { swing: new Set(['0xseedf']) },
        _famousGrpBuyBnb: { swing: 0.1 },
        _famousGrpLastBuyAt: { swing: T0 + 500 },
        _famousGrpPosNet: { swing: 5e6 },
        _firstBigBuyer: { wallet: '0xSeedW', tokens: 5e6 },
        _walletNetTokens: new Map([['0xSeedW', 2e6]]),
        _circTokens: 2e6,
        holderCount: 1,
    };
}

function randomSweep(rng, pool) {
    const shuffled = pool.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const blocks = [100 + Math.floor(rng() * 50), 200 + Math.floor(rng() * 50), 300 + Math.floor(rng() * 50)];
    const walletsAll = blocks.map((b, i) => [b, shuffled.slice(0, 1 + (i % 3)).concat(i === 0 ? ['0xSeedW'] : [])]);
    const bnbAll = blocks.map((b, i) => [b, +(0.1 + rng() * 2 + i * 0.3).toFixed(4)]);
    const maxSet = shuffled.slice(0, 1 + Math.floor(rng() * 2));
    return { maxWallets: new Set(maxSet), walletsAll, bnbAll };
}

function genRandomEvents(seed, n, pool) {
    const rng = mulberry32(seed);
    const events = [];
    let price = 1e-6;
    for (let i = 0; i < n; i++) {
        const r = rng();
        const wallet = r < 0.05 ? null : pool[Math.floor(rng() * pool.length)];
        const isBuy = rng() < 0.58;
        let bnb;
        if (isBuy) {
            const q = rng();
            if (q < 0.15) bnb = +(0.0003 + rng() * 0.0016).toFixed(6);
            else if (q < 0.85) bnb = +(0.01 + rng() * 0.4).toFixed(4);
            else bnb = +(0.4 + rng() * 1.6).toFixed(4);
        } else {
            const q = rng();
            if (q < 0.12) bnb = +(0.0005 + rng() * 0.0014).toFixed(6);
            else bnb = +(0.01 + rng() * 0.5).toFixed(4);
        }
        const tokenAmount = Math.floor(1000 + rng() * 5e6);
        let block;
        const bq = rng();
        if (bq < 0.10) block = null;
        else if (bq < 0.20) block = Math.max(1, 100 + i - 4);
        else block = 100 + i;
        const logIdx = rng() < 0.15 ? null : 1 + (i % 5);
        let priceBnb;
        const pq = rng();
        if (pq < 0.05) priceBnb = 0;
        else if (pq < 0.13) priceBnb = price * (rng() < 0.5 ? 0.05 : 20);
        else priceBnb = price * (0.97 + rng() * 0.06);
        if (priceBnb > 0) price = priceBnb;
        let ts = T0 + 1000 + i * 137 + rng() * 0.99;
        if (rng() < 0.10) ts -= 2000;
        events.push({
            token_address: '',
            trade_type: isBuy ? 'buy' : 'sell',
            trader_address: '0xtrader',
            sender_address: wallet,
            price_bnb: priceBnb,
            price_usd: 0.0006,
            bnb_amount: bnb,
            token_amount: tokenAmount,
            offers: 0,
            funds_bnb: 0,
            block_number: block,
            timestamp: ts,
            tx_hash: `0xr${seed.toString(16)}_${i}`,
            log_index: logIdx,
        });
    }
    return events;
}

function probePriceAccepted(config, info, events, tokenAddress) {
    const FA = loadFreshFA();
    const origDateNow = Date.now;
    Date.now = () => T0;
    try {
        const fa = new FA(config, { info() {}, warn() {}, error() {} });
        fa.registerToken(tokenAddress, info);
        const flags = [];
        for (const ev of events) {
            const tk = Object.assign({}, ev, { token_address: tokenAddress });
            const r = fa.processTick(tk, { deferWallet: true, emitFactors: false });
            flags.push(!!(r && r.priceAccepted === true));
        }
        return flags;
    } finally {
        Date.now = origDateNow;
    }
}

function buildRandomFixture(idx, seed, n, includeProb, rngSeedShuffle) {
    const rng = mulberry32(seed * 7 + idx);
    const config = randomConfig(rng, includeProb);
    const pool = ['0xA1', '0xa2', '0xBb3', '0xbb4', '0xC1', '0xc2', '0xD1', '0xd2', '0xE1', '0xe2'];
    const rosters = randomRosters(rng, pool);
    const events = genRandomEvents(seed, n, pool);
    const flags = probePriceAccepted(config, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' }, events, '0xprobe');
    const sweepMid = randomSweep(rng, pool);
    const sweepEnd = randomSweep(rng, pool);
    const ops = [];
    const dirTok = `0xrndDir${idx}`;
    const defTok = `0xrndDef${idx}`;
    const ordTok = `0xrndOrd${idx}`;
    const info = { createdAtMs: T0, totalSupply: 1e9, symbol: `RND${idx}` };
    for (const tok of [dirTok, defTok, ordTok]) {
        reg(ops, tok, info);
        patch(ops, tok, seedPatchFields());
    }
    setRosters(ops, rosters);
    const mid = Math.floor(n / 2);
    const nowMid = T0 + 1000 + mid * 137 + 5000;
    const nowEnd = T0 + 1000 + n * 137 + 5000;
    // Direct
    for (let i = 0; i < mid; i++) pt(ops, dirTok, Object.assign({}, events[i]));
    patchSweep(ops, dirTok, sweepMid);
    build(ops, dirTok, nowMid, `rand${idx}DirMid`);
    for (let i = mid; i < n; i++) pt(ops, dirTok, Object.assign({}, events[i]));
    patchSweep(ops, dirTok, sweepEnd);
    build(ops, dirTok, nowEnd, `rand${idx}DirEnd`);
    state(ops, dirTok, ST_T4D_FIELDS, `rand${idx}StateDir`);
    // Defer (same chain order)
    for (let i = 0; i < mid; i++) pt(ops, defTok, Object.assign({}, events[i]), null, false, true);
    for (let i = 0; i < mid; i++) awt(ops, defTok, Object.assign({}, events[i], { price_accepted: flags[i] }));
    patchSweep(ops, defTok, sweepMid);
    build(ops, defTok, nowMid, `rand${idx}DefMid`);
    for (let i = mid; i < n; i++) pt(ops, defTok, Object.assign({}, events[i]), null, false, true);
    for (let i = mid; i < n; i++) awt(ops, defTok, Object.assign({}, events[i], { price_accepted: flags[i] }));
    patchSweep(ops, defTok, sweepEnd);
    build(ops, defTok, nowEnd, `rand${idx}DefEnd`);
    state(ops, defTok, ST_T4D_FIELDS, `rand${idx}StateDef`);
    // Defer + shuffled apply order
    for (let i = 0; i < n; i++) pt(ops, ordTok, Object.assign({}, events[i]), null, false, true);
    const order = events.map((_, i) => i);
    const pr = mulberry32(rngSeedShuffle);
    for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(pr() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    for (const i of order) awt(ops, ordTok, Object.assign({}, events[i], { price_accepted: flags[i] }));
    patchSweep(ops, ordTok, sweepEnd);
    build(ops, ordTok, nowEnd, `rand${idx}OrdEnd`);
    state(ops, ordTok, ST_T4D_FIELDS, `rand${idx}StateOrd`);

    const def = mkDef(`fa-t4d-random-${String(idx).padStart(3, '0')}`, {
        ops,
        config,
        seed,
        description: `确定性 PRNG ${n} tick：随机 factorParams（includedProb=${includeProb}）、随机名单子集（含 null/空/大小写/behavior/unknown/notorious 重叠）、direct vs defer 同链序 + defer 乱序 apply、小数毫秒时间戳、block/li 缺失与 chainLate(旧块)、price 0/离群跳变、尘/低额卖单/零钱包、多钱包清仓/重复买；随机 patchTokenState 种子（_evenBuyBuckets/_smartPosPeak/_famousGrp*/_firstBigBuyer/_walletNetTokens）；每次 build 前 patch T4e 只读表（sweep/maxBlockBuyCircPct 解耦）`,
        notes: 'direct/defer 期望含 outlier/chainLate/低额卖单用例逐路径录制（§2.5(b)）；收敛键按 §4.6 容差相等，非收敛键逐路径/逐序录制',
        t4ePatched: true,
    });
    def.randomPool = pool; // for check
    return def;
}

function buildRandom001() { return buildRandomFixture(1, 0x1111, 200, 0.55, 0x9001); }
function buildRandom002() { return buildRandomFixture(2, 0x2222, 220, 0.80, 0x9002); }
function buildRandom003() { return buildRandomFixture(3, 0x3333, 240, 0.95, 0x9003); }

const RANDOM_NONCONV_DIRDEF = new Set(['smartInflowReady']);
const RANDOM_NONCONV_ORDER = new Set([
    'smartInflowReady', 'firstBigBuyerHoldPct', 'famousSellPendingSec', 'famousFollowSlotMaxWallets',
    'smartBigPosRemainPct', 'smartBigPosWallets', 'dumpingBuyerMaxBuyBnb', 'dumpingBuyerLastSellSec',
]);

function checkRandom(fx, idx, n) {
    const e = fx.expect;
    const dm = getFactorSnap(fx, `rand${idx}DirMid`);
    const fm = getFactorSnap(fx, `rand${idx}DefMid`);
    const de = getFactorSnap(fx, `rand${idx}DirEnd`);
    const fe = getFactorSnap(fx, `rand${idx}DefEnd`);
    const oe = getFactorSnap(fx, `rand${idx}OrdEnd`);
    for (const [s, label] of [[dm, 'DirMid'], [fm, 'DefMid'], [de, 'DirEnd'], [fe, 'DefEnd'], [oe, 'OrdEnd']]) {
        assertHasT4DKeys(s, `random${idx}${label}`);
    }
    for (const [a, b, label, ex] of [
        [dm, fm, 'mid direct≡defer', RANDOM_NONCONV_DIRDEF],
        [de, fe, 'end direct≡defer', RANDOM_NONCONV_DIRDEF],
        [de, oe, 'end direct≡ord', RANDOM_NONCONV_ORDER],
    ]) {
        for (const k of T4D_KEYS) {
            if (ex.has(k)) continue;
            assertClose(a[k], b[k], `random${idx} ${label} ${k}`, 1e-7);
        }
    }
}

// ───────────────────────── __BUILDERS__ ─────────────────────────

// ───────────────────────── 执行/落盘/自检 ─────────────────────────

async function finalizeFixture(def) {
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
    const out = await executeFixtureAsync(decodedDef, { slice: 'M1-T4d', expectIds: def.expectIds });
    const actualEvents = out.events.length;
    if (actualEvents !== def.eventsExpectCount) {
        throw new Error(`${id}: eventsExpectCount 预测 ${def.eventsExpectCount} 实际 ${actualEvents}`);
    }
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4d',
        file: id + '.json',
        module: 'richer-fa::t4d',
        baselineCommit: BASELINE_COMMIT,
        missingPrereq: [],
        landedSlices: ['T4a', 'T4b', 'T4c', 'T4d'],
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        sourceSha256: SOURCE_SHA256,
        rosterSha256: ROSTER_SHA256,
        description: def.description,
        projection: {
            slice: 'M1-T4d',
            sliceKeys: T4D_KEYS,
            sliceKeyCount: T4D_KEYS.length,
            sliceKeySha256: T4D_KEY_HASH,
            projectionKeys: T4D_PROJECTION_KEYS,
            projectionKeyCount: T4D_PROJECTION_KEYS.length,
            factorKeysProjection: 'T4a∪T4b∪T4c∪T4d(275)',
            fullFactorsProjected: false,
            getFactorKeysSliceCount: T4D_FACTOR_KEYS_UNION.length,
            getFactorKeysSliceKeys: T4D_FACTOR_KEYS_UNION,
            expectIds: def.expectIds,
            t4dFast23Keys: T4D_FAST23_KEYS,
            t4dFast23KeySha256: T4D_FAST23_SHA,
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
    if (def.subsetExpectIds) fixture.subsetExpectIds = def.subsetExpectIds;
    if (def.t4ePatched) fixture.t4ePatched = def.t4ePatched;
    fixture.ops = encodedOps;
    fixture.expect = out.expect;
    fixture.events = encode(out.events);
    if (out.jsOracle) fixture.jsOracle = encode(out.jsOracle);
    const body = JSON.stringify(fixture, null, 2);
    fixture.fixtureSha256 = sha256(body);
    return fixture;
}

async function selfCheck(fixture, filePath) {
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
    for (const rel of SOURCE_PATHS) {
        if (fixture.sourceSha256[rel] !== EXPECTED_SOURCE_SHA256[rel]) {
            throw new Error(`${fixture.fixtureId}: sourceSha256 漂移 ${rel}`);
        }
    }
    // 确定性重放：真实 JS 再跑一遍结果必须逐字相同
    const def = {
        ...fixture,
        ops: decode(fixture.ops),
        config: decode(fixture.config),
        clock: decode(fixture.clock),
        shared: decode(fixture.shared),
    };
    const out = await executeFixtureAsync(def, { slice: 'M1-T4d', expectIds: fixture.expectIds });
    if (JSON.stringify(out.expect) !== JSON.stringify(fixture.expect)) throw new Error(`${fixture.fixtureId}: 重放 expect 不确定`);
    if (JSON.stringify(encode(out.events)) !== JSON.stringify(fixture.events)) throw new Error(`${fixture.fixtureId}: 重放 events 不确定`);
    if (out.jsOracle && JSON.stringify(encode(out.jsOracle)) !== JSON.stringify(fixture.jsOracle)) {
        throw new Error(`${fixture.fixtureId}: 重放 jsOracle 不确定`);
    }
    return { id: fixture.fixtureId, ops: fixture.ops.length, expectIds: actual.size, events: fixture.events.length };
}

function checkAllProjections(fx) {
    const projSet = new Set(T4D_PROJECTION_KEYS);
    const subsetIds = new Set(fx.subsetExpectIds || []);
    const checkFull = (f, label) => {
        if (!f || typeof f !== 'object') throw new Error(`${label}: 非对象`);
        for (const k of T4D_KEYS) {
            if (!Object.prototype.hasOwnProperty.call(f, k)) throw new Error(`${label}: 缺 T4d 键 ${k}`);
        }
        for (const k of Object.keys(f)) {
            if (!projSet.has(k)) throw new Error(`${label}: 非投影键 ${k}`);
        }
    };
    for (const [id, v] of Object.entries(fx.expect)) {
        if (id === 'state' || id.startsWith('state')) continue;
        const checkOne = (f, label) => {
            if (!f || typeof f !== 'object') return;
            if (subsetIds.has(id)) {
                for (const k of Object.keys(f)) {
                    if (!projSet.has(k)) throw new Error(`${label}: 非投影键 ${k}`);
                }
                return;
            }
            if (Object.prototype.hasOwnProperty.call(f, 'top1HolderCircPct')) checkFull(f, label);
        };
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            if (v.factors && typeof v.factors === 'object') checkOne(v.factors, `${fx.fixtureId}.${id}.factors`);
            else checkOne(v, `${fx.fixtureId}.${id}`);
        }
    }
    for (let i = 0; i < fx.events.length; i++) {
        const ev = fx.events[i];
        if (!ev || !ev.factors) throw new Error(`${fx.fixtureId}.events[${i}]: 缺 factors`);
        checkFull(ev.factors, `${fx.fixtureId}.events[${i}].factors`);
    }
}

// ───────────────────────── main ─────────────────────────

async function main() {
    if (T4D_KEY_HASH !== EXPECTED_T4D_KEY_HASH) throw new Error(`75 键 sha256 不符: ${T4D_KEY_HASH}`);
    if (T4D_PROJECTION_KEYS.length !== 275) throw new Error(`T4d 投影应 275 键，得 ${T4D_PROJECTION_KEYS.length}`);
    if (T4D_FACTOR_KEYS_UNION.length !== 275) throw new Error(`T4d factorKeys 应 275 键，得 ${T4D_FACTOR_KEYS_UNION.length}`);
    for (const rel of SOURCE_PATHS) {
        if (SOURCE_SHA256[rel] !== EXPECTED_SOURCE_SHA256[rel]) throw new Error(`sourceSha256 漂移: ${rel}`);
    }
    const args = process.argv.slice(2);
    let outDir = OUT_DIR;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('用法: node scripts/rust-parity/record-fa-t4d-fixtures.cjs [--out <dir>]');
            process.exit(0);
        }
    }
    fs.mkdirSync(outDir, { recursive: true });
    for (const f of fs.readdirSync(outDir)) if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f));

    const defs = [];
    for (const b of BUILDERS) defs.push(await b());

    const ids = new Set();
    const summary = [];
    const fixtures = [];
    for (const def of defs) {
        if (!def.id || ids.has(def.id)) throw new Error(`fixture id 重复/缺失: ${def.id}`);
        ids.add(def.id);
        const fixture = await finalizeFixture(def);
        const file = path.join(outDir, fixture.fixtureId + '.json');
        fs.writeFileSync(file, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
        const info = await selfCheck(fixture, file);
        summary.push(info);
        fixtures.push(fixture);
    }
    const byId = (id) => {
        const f = fixtures.find((x) => x.fixtureId === id);
        if (!f) throw new Error(`缺 fixture ${id}`);
        return f;
    };
    for (const fx of fixtures) checkAllProjections(fx);
    for (const c of CHECKS) c(fixtures, byId);

    console.log(`M1-T4d fixtures 录制完成：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`75 键 sha256 = ${T4D_KEY_HASH}（与 spec 一致）`);
    console.log(`投影 275 键 / getFactorKeys 空实例 275 键（JS oracle 490/sha 07d95b24…）/ fast23 sha ${T4D_FAST23_SHA}`);
    let totalOps = 0, totalExpect = 0, totalEvents = 0, totalBytes = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events;
        totalBytes += fs.statSync(path.join(outDir, s.id + '.json')).size;
        console.log(`  ${s.id}: ops=${s.ops} expectIds=${s.expectIds} events=${s.events}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events / ${(totalBytes / 1024).toFixed(1)} KiB`);
}

const BUILDERS = [
    buildDefault001,
    buildConcentration001,
    buildNoSupply001,
    buildSweep001,
    buildEvenBuckets001,
    buildTimems001,
    buildRostersLoader001,
    buildRostersFilter001,
    buildFamous001,
    buildSmart001,
    buildInflow001,
    buildMachine001,
    buildDump001,
    buildMisc001,
    buildCase001,
    buildDeferOrder001,
    buildParams001,
    buildPruneMulti001,
    buildSubset001,
    buildRandom001,
    buildRandom002,
    buildRandom003,
];
const CHECKS = [
    (fixtures, byId) => checkDefault001(byId('fa-t4d-default-001')),
    (fixtures, byId) => checkConcentration001(byId('fa-t4d-concentration-001')),
    (fixtures, byId) => checkNoSupply001(byId('fa-t4d-no-supply-001')),
    (fixtures, byId) => checkSweep001(byId('fa-t4d-sweep-001')),
    (fixtures, byId) => checkEvenBuckets001(byId('fa-t4d-even-buckets-001')),
    (fixtures, byId) => checkTimems001(byId('fa-t4d-timems-001')),
    (fixtures, byId) => checkRostersLoader001(byId('fa-t4d-rosters-loader-001')),
    (fixtures, byId) => checkRostersFilter001(byId('fa-t4d-rosters-filter-001')),
    (fixtures, byId) => checkFamous001(byId('fa-t4d-famous-001')),
    (fixtures, byId) => checkSmart001(byId('fa-t4d-smart-001')),
    (fixtures, byId) => checkInflow001(byId('fa-t4d-inflow-001')),
    (fixtures, byId) => checkMachine001(byId('fa-t4d-machine-001')),
    (fixtures, byId) => checkDump001(byId('fa-t4d-dump-001')),
    (fixtures, byId) => checkMisc001(byId('fa-t4d-misc-001')),
    (fixtures, byId) => checkCase001(byId('fa-t4d-case-001')),
    (fixtures, byId) => checkDeferOrder001(byId('fa-t4d-defer-order-001')),
    (fixtures, byId) => checkParams001(byId('fa-t4d-params-001')),
    (fixtures, byId) => checkPruneMulti001(byId('fa-t4d-prune-multi-001')),
    (fixtures, byId) => checkSubset001(byId('fa-t4d-subset-001')),
    (fixtures, byId) => checkRandom(byId('fa-t4d-random-001'), 1, 200),
    (fixtures, byId) => checkRandom(byId('fa-t4d-random-002'), 2, 220),
    (fixtures, byId) => checkRandom(byId('fa-t4d-random-003'), 3, 240),
];

if (require.main === module) {
    main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
}

module.exports = {
    T0, FM, ROUTER, T4D_FAST23_KEYS, T4D_FAST23_SHA, ST_T4D_FIELDS,
    cfg, sharedInit, tick, mulberry32, mkDef, reg, pt, awt, patch, build, buildNeeded,
    buildTrigger, state, call, newFa, setRoster, setRosters, clearAllRosters,
    patchSweepEmpty, patchSweep, getSnap, numVal, assertEq, assertClose, assertTrue,
    getFactorSnap, assertHasT4DKeys,
};
