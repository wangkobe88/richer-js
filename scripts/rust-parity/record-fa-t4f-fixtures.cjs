#!/usr/bin/env node
'use strict';
/**
 * M1-T4f FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：node scripts/rust-parity/record-fa-t4f-fixtures.cjs [--out <dir>] [--only <id,...>]
 * 输出：rust/fixtures/fa/t4f/<fixtureId>.json（spec M1-T4f §9；schema 沿用 T4a..T4e）
 *   - slice="M1-T4f"；sliceKeys=36 键（sha 212e9eda…）、fullFactorsProjected:false
 *   - buildFactorMap/processTick/applyWalletTick 投影 = T4A(38) ∪ T4F(36) = 74 键
 *   - getFactorKeys 期望 = T4A∪T4F∪GRADUAL = 97 键集合；JS oracle 记录 490 键/sha
 *   - 每 fixture 顶层 expectIds/eventsExpectCount/sourceSha256/baselineCommit；jsOnly 记 jsOnlyExpectIds
 *
 * 跨切片约定（与 spec §1.3/§9.2/Lead 裁定一致）：
 *   - T4f 可依赖 T4b/T4c/T4d/T4e 已落写点（真实 processTick/applyWalletTick 驱动）；
 *     T4g/T4h/T4i 不依赖（不涉及）。
 *   - `_roundTripNoteTick`（T4e）会写 pos `_pwRtWaveGroups/_pwRtWaveMax`：rtWave 场景显式为
 *     被测路径；其它 position 场景的卖出 tick 尽量安排在 buyTime+10s 窗外/不同额，避免意外写入；
 *     若某处被写，fixture notes/state 快照显式留档。
 *   - 种子种 `_positions` 用四态槽：缺键=Missing、`{"$jsUndefined":true}`=Undefined、null=Null；
 *     期望编码保留 undefined/NaN/$jsThrow。
 *
 * 所有期望由真实 JS 执行产生，不手写数值（check* 仅做事后断言/事故反证）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4f');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4f-fixtures.cjs';

const H = require('./fa-t4f-fixture-harness.cjs');
const {
    T4A_KEYS, T4F_KEYS, T4F_KEY_HASH, EXPECTED_T4F_KEY_HASH,
    T4F_EMPTY_ZERO_KEYS, T4F_EMPTY_NULL_KEYS, T4F_EXTRA_STATE_FIELDS,
    T4F_PROJECTION_KEYS, T4F_FACTOR_KEYS_UNION, ALL_STATE_FIELDS,
    encode, decode, validateEncoded, sha256,
} = H;

const T0 = 1700000000000;
const ENTRY = T0 + 10000;

const SOURCE_PATHS = [
    'src/services/FourMemeFactorAggregator.js',
    'src/trading-engine/core/burst-cooldown-exit.js',
    'src/market-analysis/entry-small-sell-bundle-exit.js',
    'src/market-analysis/sell-point-type-router.js',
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
function nextTx(prefix = 't4f') {
    _txSeq++;
    return `0x${prefix}${_txSeq}`;
}

let _liSeq = 0;
/** 构造 tick（默认 price 1e-8 / priceUsd=price*745 / bnb .1 / tok 1e7 / blk 100 / ts T0+1000 / li 自增） */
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
    if (o.vt !== undefined) t.vt = o.vt;
    if (o.price_accepted !== undefined) t.price_accepted = o.price_accepted;
    return t;
}

function reg(ops, token, info = {}, inst) {
    const op = {
        op: 'registerToken',
        token,
        info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T4F', ...info },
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
    const op = Object.assign({ op: kind }, fields);
    if (expectId !== undefined) op.expectId = expectId;
    if (inst) op.instance = inst;
    ops.push(op);
}

function newFa(ops, inst, config, clockNowMs = T0) {
    ops.push({ op: 'newFa', instance: inst, config, clockNowMs });
}

/** 用 patch 种 `_positions`（单个 pos 键） */
function seedPos(ops, token, pos, key = 'default') {
    patch(ops, token, {
        _positions: new Map([[key, pos]]),
        _lastPositionKey: key,
    });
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
        expectIds,
        jsOnlyExpectIds,
        eventsExpectCount: def.eventsExpectCount,
        pathDependent: def.pathDependent === true,
    };
}

const POS_STATE_FIELDS = Object.freeze(['_positions', '_lastPositionKey']);
const LATCH_STATE_FIELDS = Object.freeze([
    '_positions', '_lastPositionKey', '_boughtByPointType', '_entryActTotalBnb30s',
    '_entryWeakZhuangShape', '_entryPremise', '_lastExitKind', '_lastExitAt',
    '_lastExitWeakZhuang', '_rebought',
]);

// ───────────────────────── 1. fa-t4f-default-001 ─────────────────────────

function buildDefault001() {
    const token = '0xdefault';
    const latchTok = '0xlatchonly';
    const stFields = [...new Set([...T4F_EXTRA_STATE_FIELDS])];
    const ops = [
        { op: 'registerToken', token, info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'DEF' }, expectId: 'reg' },
    ];
    call(ops, 'buildFactorMap', { token, now: T0 + 60000 }, 'empty');
    call(ops, 'buildFactorMap', { token, now: T0 + 60000.5 }, 'emptyFrac');
    call(ops, 'buildFactorMap', { token: '0xmissing', now: T0 + 60000 }, 'missing');
    call(ops, 'getHolderFactors', { token, now: T0 + 60000 }, 'holderNull');
    call(ops, 'getOpenPositions', { token, now: T0 + 60000 }, 'openEmpty');
    call(ops, 'getEntryPremise', { token }, 'premiseNull');
    call(ops, 'getFirstBlockBuyerExit', { token }, 'fbExitNull');
    call(ops, 'getPostFillBuyStats', { token }, 'postBuyNull');
    call(ops, 'getPostFillWashStats', { token }, 'postWashNull');
    call(ops, 'getPostFillRtWaveStats', { token }, 'postRtNull');
    call(ops, 'getPostFillRtWaveStats', { token, nowMs: null }, 'postRtNullNow');
    call(ops, 'getPostFillRtWaveStats', { token, nowMs: T0 + 60000 }, 'postRtNullNow2');
    call(ops, 'getSlamNoCoverExit', { token, nowMs: T0 + 60000 }, 'slamNull');
    call(ops, 'getBurstCooldownView', { token }, 'burstNull');
    state(ops, token, stFields, 'stateEmpty');
    call(ops, 'getFactorKeys', {}, 'keys');
    call(ops, 'getStats', {}, 'stats');
    call(ops, 'getTrackedTokens', {}, 'tracked');

    // 多实例隔离：新实例同名 token 为空态、不影响/不受 default 影响
    newFa(ops, 'iso', cfg(), T0);
    ops.push({ op: 'registerToken', token, instance: 'iso', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' }, expectId: 'isoReg' });
    call(ops, 'buildFactorMap', { token, now: T0 + 60000 }, 'isoEmpty', 'iso');
    ops.push({ op: 'useInstance', instance: 'default' });

    // 空 `_positions` 但 latch 已写（state 直发 8 键照常发射）
    reg(ops, latchTok);
    patch(ops, latchTok, {
        _activityEvents: [
            { ts: T0 + 10000, buy: true, bnb: 1, wallet: 'w' },
            { ts: T0 + 15000, buy: true, bnb: 2, wallet: 'w2' },
            { ts: T0 + 45000, buy: true, bnb: 4, wallet: 'w3' },
            { ts: T0 + 45001, buy: true, bnb: 8, wallet: 'w4' },
        ],
    });
    call(ops, 'markEntryActivity', { token: latchTok, asOfMs: T0 + 45000 }, 'latchActRet');
    call(ops, 'markEntryWeakZhuang', { token: latchTok, isWeak: false }, 'latchWeakRet');
    call(ops, 'setEntryPremise', { token: latchTok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 1000, timeoutMs: 3000 } }, 'latchPremiseRet');
    call(ops, 'markEntryPremiseFailed', { token: latchTok }, 'latchFailedRet');
    call(ops, 'markBoughtByPointType', { token: latchTok, pointType: 'mmm' }, 'latchTypeRet');
    call(ops, 'markLastExitKind', { token: latchTok, kind: 'other', atMs: T0 + 45000 }, 'latchExitRet');
    call(ops, 'markLastExitWeakZhuang', { token: latchTok, hit: false }, 'latchExitWeakRet');
    call(ops, 'markRebought', { token: latchTok }, 'latchReboughtRet');
    call(ops, 'buildFactorMap', { token: latchTok, now: T0 + 45000 }, 'latchBuild');
    state(ops, latchTok, LATCH_STATE_FIELDS, 'latchState');

    return mkDef('fa-t4f-default-001', {
        description: '空态 registerToken 后 buildFactorMap（整数/小数 now）：36 键默认全表（7 零 + 29 null）；空态 getters null/[]；惰性 _bcRing/_bcArm $jsUndefined；getFactorKeys 97 键投影（JS oracle 490/sha）；多实例隔离；空 _positions 但 8 个 latch 已写仍照常发射',
        ops,
        notes: 'latch 无仓：entryActTotalBnb30s=6（双闭窗 asOf=T0+45000 含 T0+15000 与 T0+45000）、entryWeakZhuangShape=0、entryPremiseFailed=1（failed=true）、boughtByPointType=mmm、lastExitKind=other、secSinceLastExit=0、lastExitWeakZhuang=0、rebought=1；位置键保持空仓默认。「latchAct」等 mark* 返回 undefined（$jsUndefined）。',
    });
}

// ───────────────────────── 2. fa-t4f-position-001 ─────────────────────────

function buildPosition001() {
    const ops = [];

    // A. 基本持仓（§0.2 探针）+ 后续涨幅
    {
        const tok = '0xpos1';
        reg(ops, tok);
        pt(ops, tok, { wallet: '0xw0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000, price: 1e-8, priceUsd: 1e-8 * 745 });
        call(ops, 'setBuyState', {
            token: tok,
            buyState: { buyPriceBnb: 1e-8, buyPriceUsd: 7.45e-6, buyTime: T0 + 2000, buySignalAt: T0 + 1000, buyExecutedPriceBnb: 1.1e-8 },
        }, 'basicSetRet');
        build(ops, tok, T0 + 62000, 'basic');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 62000 }, 'basicHolder');
        call(ops, 'getOpenPositions', { token: tok, now: T0 + 62000 }, 'basicOpen');
        state(ops, tok, [...POS_STATE_FIELDS, '_firstBlockBuyerBnb', '_bundleCountingSince', '_maxEqualBundleWallets'], 'basicState');
        // 后续可靠价 1.5e-8 @ T0+30000
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 101, ts: T0 + 30000, price: 1.5e-8, priceUsd: 1.5e-8 * 745 });
        build(ops, tok, T0 + 40000, 'afterRise');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 40000 }, 'afterRiseHolder');
        state(ops, tok, ['_positions', '_lastPositionKey'], 'afterRiseState');
        call(ops, 'clearBuyState', { token: tok }, 'basicClearRet');
        build(ops, tok, T0 + 40000, 'afterClear');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 40000 }, 'afterClearHolder');
        call(ops, 'getOpenPositions', { token: tok, now: T0 + 40000 }, 'afterClearOpen');
        state(ops, tok, ['_positions', '_lastPositionKey'], 'afterClearState');
    }

    // B. buyPrice / buySignalAt / buyExecutedPrice 边界
    {
        const tok = '0xv1';
        reg(ops, tok);
        call(ops, 'setBuyState', {
            token: tok,
            buyState: { buyPriceBnb: 1e-8, buyPriceUsd: 0, buyTime: T0 + 2000, buySignalAt: 0, buyExecutedPriceBnb: 0 },
        }, 'v1SetRet');
        build(ops, tok, T0 + 5000, 'v1Build');
        state(ops, tok, ['_positions'], 'v1State');
    }
    {
        const tok = '0xv2';
        reg(ops, tok);
        call(ops, 'setBuyState', {
            token: tok,
            buyState: { buyPriceBnb: 0, buyPriceUsd: null, buyTime: T0 + 2000 },
        }, 'v2SetRet');
        build(ops, tok, T0 + 5000, 'v2Build');
        state(ops, tok, ['_positions'], 'v2State');
    }
    {
        const tok = '0xv3';
        reg(ops, tok);
        // buyTime=0 显式 0 → buyTime 取 now；buySignalAt 缺省回落原始 buyState.buyTime 的 0
        call(ops, 'setBuyState', {
            token: tok,
            buyState: { buyPriceBnb: 1e-8, buyTime: 0 },
            now: T0 + 5000,
        }, 'v3SetRet');
        state(ops, tok, ['_positions'], 'v3State');
        build(ops, tok, T0 + 9000, 'v3Build');
    }
    {
        const tok = '0xv4';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: {}, now: T0 + 5000 }, 'v4SetRet');
        state(ops, tok, ['_positions'], 'v4State');
        build(ops, tok, T0 + 5000, 'v4Build');
    }

    // C. tokenAgeAtMcap40Sec：入场即 ≥40（当刻锁存不回退）
    {
        const tok = '0xm40a';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 5e-8, buyTime: T0 + 5000 } }, 'm40aSetRet');
        state(ops, tok, ['_positions'], 'm40aInitState');
        build(ops, tok, T0 + 6000, 'm40aInit');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 101, ts: T0 + 10000, price: 2e-8 });
        build(ops, tok, T0 + 11000, 'm40a20');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 102, ts: T0 + 61000, price: 4e-8 });
        build(ops, tok, T0 + 62000, 'm40a40');
        state(ops, tok, ['_positions'], 'm40aEndState');
    }
    // D. 入场 <40 → null → 首达 40 @ T0+61000 → 61 → 回落再涨仍 61
    {
        const tok = '0xm40b';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000 } }, 'm40bSetRet');
        build(ops, tok, T0 + 2000, 'm40bInit');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 101, ts: T0 + 10000, price: 2e-8 });
        build(ops, tok, T0 + 11000, 'm40b20');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 102, ts: T0 + 61000, price: 4e-8 });
        build(ops, tok, T0 + 62000, 'm40b40');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 103, ts: T0 + 63000, price: 1e-8 });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 104, ts: T0 + 64000, price: 5e-8 });
        build(ops, tok, T0 + 65000, 'm40bAfter');
        state(ops, tok, ['_positions'], 'm40bState');
    }
    // E. mcap40 门槛边界（39.9999999 null / 40.0000001 锁存）
    {
        const tok = '0xm40c';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000 } }, 'm40cSetRet');
        build(ops, tok, T0 + 2000, 'm40cInit');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 101, ts: T0 + 5000, price: 3.99999999e-8 });
        build(ops, tok, T0 + 6000, 'm40cBelow');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 102, ts: T0 + 7000, price: 4.00000001e-8 });
        build(ops, tok, T0 + 8000, 'm40cAbove');
        state(ops, tok, ['_positions'], 'm40cState');
    }

    // F. 最高持有人峰 / 回撤（direct；3 → 1 → 0）
    {
        const tok = '0xh1';
        reg(ops, tok);
        pt(ops, tok, { wallet: '0xw0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000, buySignalAt: T0 + 2000 } }, 'h1SetRet');
        state(ops, tok, ['_positions'], 'h1InitState');
        pt(ops, tok, { wallet: '0xw1', bnb: 0.1, tok: 1e7, blk: 101, ts: T0 + 3000 });
        pt(ops, tok, { wallet: '0xw2', bnb: 0.1, tok: 1e7, blk: 101, ts: T0 + 3100 });
        build(ops, tok, T0 + 4000, 'h1Peak');
        state(ops, tok, ['holderCount', '_positions'], 'h1PeakState');
        pt(ops, tok, { wallet: '0xw1', type: 'sell', bnb: 0.1, tok: 1e7, blk: 102, ts: T0 + 20000 });
        pt(ops, tok, { wallet: '0xw2', type: 'sell', bnb: 0.1, tok: 1e7, blk: 102, ts: T0 + 21000 });
        build(ops, tok, T0 + 22000, 'h1AfterSell');
        state(ops, tok, ['holderCount', '_positions'], 'h1AfterSellState');
        pt(ops, tok, { wallet: '0xw0', type: 'sell', bnb: 0.1, tok: 1e7, blk: 103, ts: T0 + 23000 });
        build(ops, tok, T0 + 24000, 'h1Zero');
        state(ops, tok, ['holderCount'], 'h1ZeroState');
    }

    // G. totalSupply=0
    {
        const tok = '0xnos';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 0 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000 } }, 'nosSetRet');
        build(ops, tok, T0 + 5000, 'nosBuild');
        state(ops, tok, ['_positions'], 'nosState');
    }

    // H. 多仓 p1/p2、clear 回退、全清清 arm/premise
    {
        const tok = '0xmulti';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyPriceUsd: 2e-8, buyTime: T0 + 2000, buySignalAt: T0 + 1000 }, positionKey: 'p1' }, 'multiSetP1Ret');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 2e-8, buyTime: T0 + 3000, buySignalAt: T0 + 2000 }, positionKey: 'p2' }, 'multiSetP2Ret');
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: T0 + 3000, ownWallets: ['0xOwn'] }, 'multiArmRet');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 3000, timeoutMs: 3000 } }, 'multiPremRet');
        build(ops, tok, T0 + 10000, 'multiTop');
        call(ops, 'getHolderFactors', { token: tok, positionKey: 'p1', now: T0 + 10000 }, 'multiP1');
        call(ops, 'getHolderFactors', { token: tok, positionKey: 'default', now: T0 + 10000 }, 'multiDefaultNull');
        call(ops, 'getOpenPositions', { token: tok, now: T0 + 10000 }, 'multiOpen');
        state(ops, tok, ['_positions', '_lastPositionKey', '_bcArm', '_entryPremise'], 'multiState');
        call(ops, 'clearBuyState', { token: tok, positionKey: 'p2' }, 'clearP2Ret');
        build(ops, tok, T0 + 10000, 'afterClearP2');
        state(ops, tok, ['_positions', '_lastPositionKey', '_bcArm', '_entryPremise'], 'afterClearP2State');
        call(ops, 'getOpenPositions', { token: tok, now: T0 + 10000 }, 'afterClearP2Open');
        call(ops, 'clearBuyState', { token: tok, positionKey: 'p1' }, 'clearP1Ret');
        build(ops, tok, T0 + 10000, 'afterClearAll');
        state(ops, tok, ['_positions', '_lastPositionKey', '_bcArm', '_entryPremise'], 'afterClearAllState');
        call(ops, 'getBurstCooldownView', { token: tok }, 'afterClearAllBurst');
        call(ops, 'getEntryPremise', { token: tok }, 'afterClearAllPremise');
    }
    // H2. 清仓后再买 entryMarketCap 重置（不保留）
    {
        const tok = '0xreem';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000 } }, 'reemSet1Ret');
        state(ops, tok, ['_positions'], 'reemState1');
        call(ops, 'clearBuyState', { token: tok }, 'reemClearRet');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 2e-8, buyTime: T0 + 3000 } }, 'reemSet2Ret');
        state(ops, tok, ['_positions'], 'reemState2');
        build(ops, tok, T0 + 4000, 'reemBuild2');
    }

    // I. 同 key 覆写：entryMarketCap 保留、famous 重锚、_maxEqualBundleWallets 清零、_bundleCountingSince 保持
    {
        const tok = '0xover';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000, buySignalAt: T0 + 2000 } }, 'overSet1Ret');
        patch(ops, tok, {
            _famousNearLaunchBuys: 2, _famousNearLaunchBuyBnb: 0.2,
            _famousLaunchZoneBuyBnb: 0.3, _famousLaunchZoneSellBnb: 0.1,
            _maxEqualBundleWallets: 9, _sbEqBnbPairCount: 4,
        });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 2e-8, buyTime: T0 + 3000, buySignalAt: T0 + 3000 } }, 'overSet2Ret');
        state(ops, tok, ['_positions', '_lastPositionKey', '_maxEqualBundleWallets', '_bundleCountingSince'], 'overState');
        patch(ops, tok, {
            _famousNearLaunchBuys: 5, _famousNearLaunchBuyBnb: 0.6,
            _famousLaunchZoneBuyBnb: 0.9, _famousLaunchZoneSellBnb: 1.3,
            _maxEqualBundleWallets: 5,
        });
        build(ops, tok, T0 + 10000, 'overBuild');
        patch(ops, tok, {
            _famousNearLaunchBuys: 1, _famousNearLaunchBuyBnb: 0.05,
            _famousLaunchZoneBuyBnb: 0.01, _famousLaunchZoneSellBnb: 0,
            _maxEqualBundleWallets: 0,
        });
        build(ops, tok, T0 + 10000, 'overBuildClamp');
    }

    // J. getHolderFactors/getOpenPositions 不推进 peakProfitPct；build 推进 running max
    {
        const tok = '0xgeth';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'gethSetRet');
        patch(ops, tok, { _relPriceBnb: 3e-8 });
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 5000 }, 'gethHolderBefore');
        build(ops, tok, T0 + 5000, 'gethBuild200');
        patch(ops, tok, { _relPriceBnb: 2e-8 });
        build(ops, tok, T0 + 6000, 'gethBuildStill200');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 6000 }, 'gethHolderAfter');
        call(ops, 'getOpenPositions', { token: tok, now: T0 + 6000 }, 'gethOpen');
    }

    return mkDef('fa-t4f-position-001', {
        description: 'setBuyState 基础/执行口径（buyTime=0/buySignalAt=0/priceUsd 0/缺省）、后续涨幅、mcap40 两场景+门槛边界、最高持有人峰/回撤（3→1→0）、totalSupply=0、多仓/清仓回退/全清清 arm+premise、同 key 覆写（entryMarketCap 保留/famous 重锚/maxEqual 清零/bundleCountingSince 保持/差值钳 0）、peakProfitPct 仅 build 推进',
        ops,
        notes: '卖出 tick 均安排在 buyTime+10s 窗外（避免 T4e `_roundTripNoteTick` 意外写 pos 波次字段）；`0xover` 覆写后 `_bundleCountingSince` 保持首次 set 的 T0+2000。',
    });
}

// ───────────────────────── 3. fa-t4f-firebackfill-001 ─────────────────────────

function buildFirebackfill001() {
    const ops = [];

    // A. 0xc7fe 比例（fire 100 / 冲高 123.6 @ T0+5000 / 成交回落 83.9 @ T0+12000）
    {
        const tok = '0xfire1';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 1, ts: T0, price: 100, priceUsd: 100 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 100 }, 'fireMarkRet');
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 2, ts: T0 + 5000, price: 123.6, priceUsd: 123.6 });
        state(ops, tok, ['_pendingBuyFire'], 'firePending');
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 3, ts: T0 + 12000, price: 83.9, priceUsd: 83.9 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 100, buyPriceUsd: 100, buyTime: T0 + 12000, buySignalAt: T0 } }, 'fireSetRet');
        state(ops, tok, ['_pendingBuyFire', '_positions'], 'fireAfterSet');
        build(ops, tok, T0 + 15000, 'fireBuild');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 15000 }, 'fireHolder');
    }

    // B. outlier 不推进 peakAny/peakRel/highest
    {
        const tok = '0xfire2';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 1, ts: T0, price: 100, priceUsd: 100 });
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 2, ts: T0 + 1000, price: 100, priceUsd: 100 });
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 3, ts: T0 + 2000, price: 100, priceUsd: 100 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 100 }, 'fireOutlierMarkRet');
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 4, ts: T0 + 3000, price: 200000, priceUsd: 200000 });
        state(ops, tok, ['_pendingBuyFire'], 'fireOutlierPending');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 100, buyPriceUsd: 100, buyTime: T0 + 4000 } }, 'fireOutlierSetRet');
        build(ops, tok, T0 + 5000, 'fireOutlierBuild');
    }

    // C. chainLate 不推进
    {
        const tok = '0xfire3';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 5, li: 10, ts: T0, price: 100, priceUsd: 100 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 100 }, 'fireLateMarkRet');
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 4, li: 10, ts: T0 + 1000, price: 150, priceUsd: 150 });
        state(ops, tok, ['_pendingBuyFire'], 'fireLatePending');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 100, buyPriceUsd: 100, buyTime: T0 + 2000 } }, 'fireLateSetRet');
        build(ops, tok, T0 + 3000, 'fireLateBuild');
    }

    // D. 尘 tick 双轨：peakAny 吃 / peakRel 不吃
    {
        const tok = '0xfire4';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 1, ts: T0, price: 100, priceUsd: 100 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 100 }, 'fireDustMarkRet');
        pt(ops, tok, { wallet: null, bnb: 0.001, tok: 5e6, blk: 2, ts: T0 + 1000, price: 150, priceUsd: 150 });
        state(ops, tok, ['_pendingBuyFire'], 'fireDustPending');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 100, buyPriceUsd: 100, buyTime: T0 + 2000 } }, 'fireDustSetRet');
        state(ops, tok, ['_positions'], 'fireDustState');
        build(ops, tok, T0 + 3000, 'fireDustBuild');
    }

    // E. clearBuyFire vs 未 clear（build running max 隔离）
    for (const [tok, cleared] of [['0xfire5', true], ['0xfire5c', false]]) {
        const p = cleared ? 'clr' : 'unc';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 1, ts: T0, price: 100, priceUsd: 100 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 100 }, `fire5${p}MarkRet`);
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 2, ts: T0 + 1000, price: 150, priceUsd: 150 });
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 3, ts: T0 + 1500, price: 120, priceUsd: 120 });
        if (cleared) call(ops, 'clearBuyFire', { token: tok }, `fire5${p}ClearRet`);
        state(ops, tok, ['_pendingBuyFire'], `fire5${p}PreState`);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 100, buyPriceUsd: 100, buyTime: T0 + 2000 } }, `fire5${p}SetRet`);
        state(ops, tok, ['_pendingBuyFire', '_positions'], `fire5${p}State`);
        build(ops, tok, T0 + 2500, `fire5${p}Build`);
    }

    // F. 无 mark 退化（pend=null）
    {
        const tok = '0xfire6';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 1, ts: T0, price: 100, priceUsd: 100 });
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 2, ts: T0 + 1000, price: 150, priceUsd: 150 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 100, buyPriceUsd: 100, buyTime: T0 + 1500, buySignalAt: T0 } }, 'fireNoMarkSetRet');
        state(ops, tok, ['_pendingBuyFire', '_positions'], 'fireNoMarkState');
        build(ops, tok, T0 + 2000, 'fireNoMarkBuild');
    }

    // G. markBuyFire(NaN)/Infinity/覆盖写/clear
    {
        const tok = '0xfire7';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 1, ts: T0, price: 1e-8, priceUsd: 1e-8 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: NaN }, 'fireNaNMarkRet');
        state(ops, tok, ['_pendingBuyFire'], 'fireNaN');
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: Infinity }, 'fireInfMarkRet');
        state(ops, tok, ['_pendingBuyFire'], 'fireInf');
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 0.5 }, 'fireOv1MarkRet');
        state(ops, tok, ['_pendingBuyFire'], 'fireOverwrite1');
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 2, ts: T0 + 1000, price: 0.6, priceUsd: 0.6 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 2 }, 'fireOv2MarkRet');
        state(ops, tok, ['_pendingBuyFire'], 'fireOverwrite2');
        call(ops, 'clearBuyFire', { token: tok }, 'fireClearRet');
        state(ops, tok, ['_pendingBuyFire'], 'fireCleared');
    }
    {
        const tok = '0xfire8';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: NaN }, 'fire8NaNMarkRet');
        state(ops, tok, ['_pendingBuyFire'], 'fire8NaN');
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: Infinity }, 'fire8InfMarkRet');
        state(ops, tok, ['_pendingBuyFire'], 'fire8Inf');
    }

    // H. pend.peakAnyAt=null 回退 initBuyTime（mcap40 / highestPriceSinceBuyAt / mcapRiseHalfSec）
    {
        const tok = '0xfire9';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 1, ts: T0, price: 1e-8, priceUsd: 1e-8 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 5e-8 }, 'fire9MarkRet');
        state(ops, tok, ['_pendingBuyFire'], 'fire9Pending');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 5000 } }, 'fire9SetRet');
        state(ops, tok, ['_pendingBuyFire', '_positions'], 'fire9State');
        build(ops, tok, T0 + 6000, 'fire9Build');
    }

    return mkDef('fa-t4f-firebackfill-001', {
        description: 'markBuyFire/clearBuyFire 与 fire→成交窗峰值回填：0xc7fe 比例案、outlier/chainLate 不推进、尘双轨（peakAny 吃/peakRel 不吃）、clear vs 未 clear、无 mark 退化、markBuyFire(NaN/Infinity)（|| 语义非 NaN 传播）、覆盖写、pend.peakAnyAt=null 回退、mcap40 初值用 peakAnyAt',
        ops,
        notes: 'markBuyFire(NaN) 严格复刻：NaN||0=0 → peakAnyBnb=max(0,currentPriceBnb)；markBuyFire(Infinity) → $jsNumber Infinity（非 jsOnly）。',
    });
}

// ───────────────────────── 4. fa-t4f-premise-001 ─────────────────────────

function buildPremise001() {
    const ops = [];

    // A. setEntryPremise 合法/非法/清 + get 副本
    {
        const tok = '0xprem';
        reg(ops, tok);
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 1500, timeoutMs: 3000 } }, 'premSet1');
        call(ops, 'getEntryPremise', { token: tok }, 'premGet1');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: NaN, timeoutMs: 3000 } }, 'premBadSinceNaN');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: Infinity, timeoutMs: 3000 } }, 'premBadSinceInf');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 0 } }, 'premBadTimeout0');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: -1 } }, 'premBadTimeoutNeg');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: NaN } }, 'premBadTimeoutNaN');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: '', sinceMs: T0, timeoutMs: 3000 } }, 'premBadTypeEmpty');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000, confirmCondition: '   ' } }, 'premBadCondBlank');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000, confirmCondition: '' } }, 'premBadCondEmpty');
        call(ops, 'getEntryPremise', { token: tok }, 'premGetAfterBad');
        call(ops, 'probeEntryPremiseCopy', { token: tok }, 'premCopyProbe');
        call(ops, 'setEntryPremise', {
            token: tok,
            premise: { confirmTypeId: 'mm', sinceMs: T0 + 2000, timeoutMs: 3000, confirmGate: false, confirmCondition: '  actTotalBnb >= 2.5  ' },
        }, 'premSetGateFalse');
        call(ops, 'getEntryPremise', { token: tok }, 'premGetGateFalse');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: ' ', sinceMs: T0 + 2500, timeoutMs: 3000 } }, 'premSetWhitespaceType');
        call(ops, 'getEntryPremise', { token: tok }, 'premGetWhitespaceType');
        call(ops, 'setEntryPremise', { token: tok, premise: null }, 'premSetNull');
        call(ops, 'getEntryPremise', { token: tok }, 'premGetNull');
        call(ops, 'setEntryPremise', { token: tok, premise: undefined }, 'premSetUndef');
        call(ops, 'getEntryPremise', { token: tok }, 'premGetUndef');
        // 非对象 premise（原始值）→ false 且清不写；typed PremiseArg 不可表达 → jsOnly
        call(ops, 'setEntryPremise', { token: tok, premise: 'mm' }, 'premNonObject');
    }
    {
        // confirmGate 非 false（缺省/null 均 true）
        const tok = '0xpremGate';
        reg(ops, tok);
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000, confirmGate: null } }, 'premGateNullRet');
        call(ops, 'getEntryPremise', { token: tok }, 'premGateNullGet');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000, confirmGate: false } }, 'premGateFalseRet');
        call(ops, 'getEntryPremise', { token: tok }, 'premGateFalseGet');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000, confirmGate: true } }, 'premGateTrueRet');
        call(ops, 'getEntryPremise', { token: tok }, 'premGateTrueGet');
    }

    // B. entryPremiseFailed 严格 > 边界 / confirm 覆盖 / failed 终态
    {
        const tok = '0xpremFail';
        reg(ops, tok);
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 1500, timeoutMs: 3000 } }, 'premFailSetRet');
        build(ops, tok, NaN, 'premFailNowNaN');
        build(ops, tok, Infinity, 'premFailNowInf');
        build(ops, tok, T0 + 4500, 'premFailAtEq');
        build(ops, tok, T0 + 4501, 'premFailAtPlus1');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: T0 + 1800 }, 'premFailConfirmRet');
        call(ops, 'getEntryPremise', { token: tok }, 'premFailConfirmGet');
        build(ops, tok, T0 + 9999, 'premFailConfirmedFactor');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: T0 + 1900 }, 'premFailConfirmAgainRet');
        call(ops, 'getEntryPremise', { token: tok }, 'premFailConfirmAgainGet');
        call(ops, 'setEntryPremise', { token: tok, premise: null }, 'premFailClearRet');
        build(ops, tok, T0 + 5000, 'premFailAfterClear');
    }
    {
        const tok = '0xpremFail2';
        reg(ops, tok);
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 1500, timeoutMs: 3000 } }, 'premFail2SetRet');
        call(ops, 'markEntryPremiseFailed', { token: tok }, 'premFail2MarkFail');
        call(ops, 'markEntryPremiseFailed', { token: tok }, 'premFail2MarkFailAgain');
        call(ops, 'getEntryPremise', { token: tok }, 'premFail2GetFailed');
        build(ops, tok, T0 + 2000, 'premFail2FactorFailed');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: T0 + 2500 }, 'premFail2ConfirmAfterFail');
        call(ops, 'getEntryPremise', { token: tok }, 'premFail2GetConfirmed');
        build(ops, tok, T0 + 2000, 'premFail2FactorConfirmed');
        call(ops, 'markEntryPremiseFailed', { token: tok }, 'premFail2MarkFailAfterConfirm');
    }
    {
        // confirm atMs 非有限 → confirmedAtMs null；覆盖写重置 confirmed
        const tok = '0xpremAt';
        reg(ops, tok);
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 } }, 'premAtSet1');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: NaN }, 'premAtConfirmNaN');
        call(ops, 'getEntryPremise', { token: tok }, 'premAtGetNaN');
        call(ops, 'markEntryPremiseFailed', { token: tok }, 'premAtFailedAfterConfirm');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 } }, 'premAtSet2');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: Infinity }, 'premAtConfirmInf');
        call(ops, 'getEntryPremise', { token: tok }, 'premAtGetInf');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 } }, 'premAtSet3');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: T0 + 1234.5 }, 'premAtConfirmFrac');
        call(ops, 'getEntryPremise', { token: tok }, 'premAtGetFrac');
    }

    // C. checking / release 状态机
    {
        const tok = '0xpremChk';
        reg(ops, tok);
        call(ops, 'markEntryPremiseChecking', { token: tok }, 'chkNoPremise');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 } }, 'chkSetRet');
        call(ops, 'markEntryPremiseChecking', { token: tok }, 'chk1');
        call(ops, 'getEntryPremise', { token: tok }, 'chkGet1');
        call(ops, 'markEntryPremiseChecking', { token: tok }, 'chk2');
        call(ops, 'releaseEntryPremiseChecking', { token: tok }, 'chkRelease1');
        call(ops, 'getEntryPremise', { token: tok }, 'chkGet2');
        call(ops, 'markEntryPremiseFailed', { token: tok }, 'chkMarkFailed');
        call(ops, 'markEntryPremiseChecking', { token: tok }, 'chkAfterFailed');
        call(ops, 'getEntryPremise', { token: tok }, 'chkGetAfterFailed');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: T0 + 1000 }, 'chkConfirm');
        call(ops, 'markEntryPremiseChecking', { token: tok }, 'chkAfterConfirm');
        call(ops, 'releaseEntryPremiseChecking', { token: tok }, 'chkRelease2');
        call(ops, 'getEntryPremise', { token: tok }, 'chkGet3');
    }

    // D. clearBuyState 清 premise/arm 语义
    {
        const tok = '0xpremClr';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000 }, positionKey: 'p1' }, 'premClrSetP1');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000 }, positionKey: 'p2' }, 'premClrSetP2');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 1000, timeoutMs: 3000 } }, 'premClrSetPrem');
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: T0 + 1000, ownWallets: [] }, 'premClrArm');
        call(ops, 'clearBuyState', { token: tok, positionKey: 'p2' }, 'premClrClearP2');
        state(ops, tok, ['_positions', '_lastPositionKey', '_bcArm', '_entryPremise'], 'premClrStateAfterP2');
        call(ops, 'clearBuyState', { token: tok, positionKey: 'p1' }, 'premClrClearP1');
        state(ops, tok, ['_positions', '_lastPositionKey', '_bcArm', '_entryPremise'], 'premClrStateAfterAll');
        call(ops, 'getEntryPremise', { token: tok }, 'premClrGetPremise');
        call(ops, 'getBurstCooldownView', { token: tok }, 'premClrBurstView');
    }
    {
        // 空仓位 + 删不存在 key → 仍执行步骤4（arm/premise 置 null）
        const tok = '0xpremEmpty';
        reg(ops, tok);
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 } }, 'premEmptySetPrem');
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: T0, ownWallets: [] }, 'premEmptyArm');
        call(ops, 'clearBuyState', { token: tok, positionKey: 'nonexistent' }, 'premEmptyClear');
        state(ops, tok, ['_positions', '_lastPositionKey', '_bcArm', '_entryPremise'], 'premEmptyState');
    }
    {
        // 有仓买→清仓→premise 清→entryPremiseFailed=0
        const tok = '0xpremBuyClear';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000 } }, 'premBuyClearSet');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 1000, timeoutMs: 3000 } }, 'premBuyClearSetPrem');
        call(ops, 'clearBuyState', { token: tok }, 'premBuyClearClear');
        build(ops, tok, T0 + 9000, 'premBuyClearFactor');
    }

    // E. revertEntryAnchors 精确 7 字段 + 保留字段
    {
        const tok = '0xrevert';
        reg(ops, tok);
        const pos = { buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8 };
        patch(ops, tok, {
            _bundleCountingSince: T0 + 1000, _entryBundleBuyClusters: 2,
            _entryBundlePairMinGapSec: 5, _bundleClusterTs: T0 + 2000,
            _boughtByPointType: 'mmm', _entryActTotalBnb30s: 0.1, _entryWeakZhuangShape: 0,
            _lastExitKind: 'stall', _lastExitAt: T0 + 1000, _lastExitWeakZhuang: 1, _rebought: 1,
            _entryPremise: {
                confirmTypeId: 'mm', sinceMs: T0 + 1500, timeoutMs: 3000, confirmGate: true,
                confirmCondition: null, failed: false, confirmed: false, confirmedAtMs: null, checking: false,
            },
            _positions: new Map([['default', pos]]), _lastPositionKey: 'default',
            _slamRing: [{ ts: T0 + 500, bn: 1, li: 1, buy: true, bnb: 0.1, w: 'w', p: 1e-8 }],
        });
        call(ops, 'revertEntryAnchors', { token: tok }, 'revertRet');
        state(ops, tok, [
            '_bundleCountingSince', '_entryBundleBuyClusters', '_entryBundlePairMinGapSec', '_bundleClusterTs',
            '_boughtByPointType', '_entryActTotalBnb30s', '_entryWeakZhuangShape',
            '_lastExitKind', '_lastExitAt', '_lastExitWeakZhuang', '_rebought', '_entryPremise',
            '_slamRing', '_positions', '_lastPositionKey',
        ], 'revertState');
        build(ops, tok, T0 + 2000, 'revertBuild');
        call(ops, 'markBoughtByPointType', { token: tok, pointType: 'newType' }, 'revertRewriteTypeRet');
        call(ops, 'markEntryActivity', { token: tok, asOfMs: T0 + 40000 }, 'revertRewriteActivityRet');
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: true }, 'revertRewriteWeakRet');
        state(ops, tok, ['_boughtByPointType', '_entryActTotalBnb30s', '_entryWeakZhuangShape'], 'revertRewriteState');
        build(ops, tok, T0 + 2000, 'revertRewriteBuild');
        call(ops, 'revertEntryAnchors', { token: '0xunknown' }, 'revertUnknownRet');
    }

    return mkDef('fa-t4f-premise-001', {
        description: 'entry premise 状态机全 API：setEntryPremise 合法/非法/null/undefined/confirmGate/confirmCondition；getEntryPremise 副本隔离；markEntryPremiseFailed/confirm/checking/release 交互；entryPremiseFailed 严格 > 超时/failed 终态/confirmed 覆盖；clearBuyState 清 premise+arm（多仓清一个保留、清空清、空仓位删不存在 key 也清）；revertEntryAnchors 精确 7 字段+保留字段+重写',
        ops,
        notes: '`premNonObject`（setEntryPremise 传字符串）为 jsOnly：typed API `PremiseArg` 只接受 Clear/Set 结构，生产路径不传原始值；JS 返回 false 且不写。',
        jsOnlyExpectIds: ['premNonObject'],
    });
}

// ───────────────────────── 5. fa-t4f-entry-latches-001 ─────────────────────────

function buildEntryLatches001() {
    const ops = [];

    // A. markBoughtByPointType
    {
        const tok = '0xlatch';
        reg(ops, tok);
        call(ops, 'markBoughtByPointType', { token: tok, pointType: 123 }, 'bptNumRet');
        call(ops, 'markBoughtByPointType', { token: tok, pointType: '' }, 'bptEmptyRet');
        call(ops, 'markBoughtByPointType', { token: tok, pointType: null }, 'bptNullRet');
        build(ops, tok, T0 + 1000, 'bptNoneBuild');
        call(ops, 'markBoughtByPointType', { token: tok, pointType: 'mm_early_confirm' }, 'bptSetRet');
        call(ops, 'markBoughtByPointType', { token: tok, pointType: 'other' }, 'bptSecondRet');
        build(ops, tok, T0 + 1000, 'bptSetBuild');
        state(ops, tok, ['_boughtByPointType'], 'bptState');
        call(ops, 'revertEntryAnchors', { token: tok }, 'bptRevertRet');
        build(ops, tok, T0 + 1000, 'bptAfterRevertBuild');
        call(ops, 'markBoughtByPointType', { token: tok, pointType: 'after_revert' }, 'bptRewriteRet');
        state(ops, tok, ['_boughtByPointType'], 'bptRewriteState');
        // 空白串仅 !pointType 判空 → 接受
        const tokSp = '0xspace';
        reg(ops, tokSp);
        call(ops, 'markBoughtByPointType', { token: tokSp, pointType: ' ' }, 'bptSpaceRet');
        build(ops, tokSp, T0 + 1000, 'bptSpaceBuild');
    }

    // B. markEntryActivity（双闭边界 / 写一次 / 0 / 负值 / 非有限）
    {
        const tok = '0xact';
        reg(ops, tok);
        patch(ops, tok, {
            _activityEvents: [
                { ts: T0 + 10000, buy: true, bnb: 1, wallet: 'w1' },
                { ts: T0 + 15000, buy: true, bnb: 2, wallet: 'w2' },
                { ts: T0 + 45000, buy: true, bnb: 4, wallet: 'w3' },
                { ts: T0 + 45001, buy: true, bnb: 8, wallet: 'w4' },
            ],
        });
        call(ops, 'markEntryActivity', { token: tok, asOfMs: T0 + 45000 }, 'actRet');
        build(ops, tok, T0 + 45000, 'actBuild');
        state(ops, tok, ['_entryActTotalBnb30s'], 'actState');
        call(ops, 'markEntryActivity', { token: tok, asOfMs: T0 + 100000 }, 'actSecondRet');
        build(ops, tok, T0 + 45000, 'actSecondBuild');
        call(ops, 'clearBuyState', { token: tok }, 'actClearRet');
        build(ops, tok, T0 + 45000, 'actAfterClearBuild');
        call(ops, 'revertEntryAnchors', { token: tok }, 'actRevertRet');
        build(ops, tok, T0 + 45000, 'actAfterRevertBuild');
        call(ops, 'markEntryActivity', { token: tok, asOfMs: T0 + 45000 }, 'actRelockRet');
        build(ops, tok, T0 + 45000, 'actRelockBuild');
    }
    {
        const tok = '0xact0';
        reg(ops, tok);
        patch(ops, tok, { _activityEvents: [] });
        call(ops, 'markEntryActivity', { token: tok, asOfMs: T0 + 45000 }, 'act0Ret');
        build(ops, tok, T0 + 45000, 'act0Build');
        state(ops, tok, ['_entryActTotalBnb30s'], 'act0State');
    }
    {
        const tok = '0xactneg';
        reg(ops, tok);
        patch(ops, tok, {
            _activityEvents: [
                { ts: T0 + 20000, buy: true, bnb: 0, wallet: 'w1' },
                { ts: T0 + 21000, buy: true, bnb: -0.5, wallet: 'w2' },
                { ts: T0 + 22000, buy: true, bnb: 2, wallet: 'w3' },
            ],
        });
        call(ops, 'markEntryActivity', { token: tok, asOfMs: T0 + 30000 }, 'actNegRet');
        build(ops, tok, T0 + 30000, 'actNegBuild');
    }
    {
        const tok = '0xactNaN';
        reg(ops, tok);
        patch(ops, tok, { _activityEvents: [{ ts: T0 + 10000, buy: true, bnb: 0.5, wallet: 'w' }] });
        call(ops, 'markEntryActivity', { token: tok, asOfMs: NaN }, 'actNaNRet');
        call(ops, 'markEntryActivity', { token: tok, asOfMs: Infinity }, 'actInfRet');
        call(ops, 'markEntryActivity', { token: tok, asOfMs: -Infinity }, 'actNegInfRet');
        state(ops, tok, ['_entryActTotalBnb30s'], 'actNaNState');
        build(ops, tok, T0 + 30000, 'actNaNBuild');
    }

    // C. markEntryWeakZhuang
    {
        const tok = '0xweak1';
        reg(ops, tok);
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: true }, 'weak1SetRet');
        build(ops, tok, T0 + 1000, 'weak1Build');
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: false }, 'weak1SecondRet');
        build(ops, tok, T0 + 1000, 'weak1SecondBuild');
        call(ops, 'clearBuyState', { token: tok }, 'weak1ClearRet');
        build(ops, tok, T0 + 1000, 'weak1AfterClearBuild');
        call(ops, 'revertEntryAnchors', { token: tok }, 'weak1RevertRet');
        build(ops, tok, T0 + 1000, 'weak1AfterRevertBuild');
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: false }, 'weak1RewriteRet');
        build(ops, tok, T0 + 1000, 'weak1RewriteBuild');
    }
    {
        const tok = '0xweak0';
        reg(ops, tok);
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: false }, 'weak0SetRet');
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: true }, 'weak0SecondRet');
        build(ops, tok, T0 + 1000, 'weak0Build');
        state(ops, tok, ['_entryWeakZhuangShape'], 'weak0State');
    }
    {
        // 非 boolean isWeak → no-op；typed API bool 不可表达 → jsOnly
        const tok = '0xweakbad';
        reg(ops, tok);
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: 'yes' }, 'weakBadStr');
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: 1 }, 'weakBadNum');
        build(ops, tok, T0 + 1000, 'weakBadBuild');
    }

    // D. markLastExitKind / secSinceLastExit
    {
        const tok = '0xexit';
        reg(ops, tok);
        call(ops, 'markLastExitKind', { token: tok, kind: 'stall', atMs: T0 + 1000 }, 'exitStallRet');
        build(ops, tok, T0 + 1900, 'exitStall1900');
        build(ops, tok, T0 + 2234, 'exitStall2234');
        build(ops, tok, T0 + 500, 'exitStall500');
        build(ops, tok, NaN, 'exitStallNaN');
        build(ops, tok, Infinity, 'exitStallInf');
        call(ops, 'markLastExitKind', { token: tok, kind: 'downtrend' }, 'exitDownRet');
        state(ops, tok, ['_lastExitKind', '_lastExitAt'], 'exitDownState');
        build(ops, tok, T0 + 2234, 'exitDownBuild');
        call(ops, 'markLastExitKind', { token: tok, kind: 'weak_zhuang', atMs: T0 + 2000 }, 'exitWeakRet');
        build(ops, tok, T0 + 2234, 'exitWeakBuild');
        call(ops, 'markLastExitKind', { token: tok, kind: 'mm_exit', atMs: T0 + 2500 }, 'exitMmRet');
        build(ops, tok, T0 + 2600, 'exitMmBuild');
        call(ops, 'markLastExitKind', { token: tok, kind: 'other', atMs: T0 + 3000 }, 'exitOtherRet');
        build(ops, tok, T0 + 3000, 'exitOtherBuild');
        call(ops, 'markLastExitKind', { token: tok, kind: 'bad', atMs: T0 + 9999 }, 'exitBadRet');
        state(ops, tok, ['_lastExitKind', '_lastExitAt'], 'exitBadState');
        build(ops, tok, T0 + 3000, 'exitBadBuild');
        call(ops, 'markLastExitKind', { token: tok, kind: 'stall', atMs: NaN }, 'exitStallAtNaNRet');
        state(ops, tok, ['_lastExitKind', '_lastExitAt'], 'exitStallAtNaNState');
        call(ops, 'markLastExitKind', { token: tok, kind: 'other', atMs: Infinity }, 'exitOtherAtInfRet');
        state(ops, tok, ['_lastExitKind', '_lastExitAt'], 'exitOtherAtInfState');
        call(ops, 'markLastExitKind', { token: tok, kind: null, atMs: T0 + 1000 }, 'exitNullKindRet');
        state(ops, tok, ['_lastExitKind', '_lastExitAt'], 'exitNullKindState');
        call(ops, 'markLastExitKind', { token: tok, kind: 'stall', atMs: null }, 'exitStallAtNullRet');
        state(ops, tok, ['_lastExitKind', '_lastExitAt'], 'exitStallAtNullState');
        call(ops, 'clearBuyState', { token: tok }, 'exitClearRet');
        build(ops, tok, T0 + 3000, 'exitAfterClearBuild');
    }

    // E. markLastExitWeakZhuang
    {
        const tok = '0xexitweak';
        reg(ops, tok);
        call(ops, 'markLastExitWeakZhuang', { token: tok, hit: true }, 'exitWeakTrueRet');
        state(ops, tok, ['_lastExitWeakZhuang'], 'exitWeakTrueState');
        build(ops, tok, T0 + 1000, 'exitWeakTrueBuild');
        call(ops, 'markLastExitWeakZhuang', { token: tok, hit: false }, 'exitWeakFalseRet');
        build(ops, tok, T0 + 1000, 'exitWeakFalseBuild');
        call(ops, 'markLastExitWeakZhuang', { token: tok, hit: true }, 'exitWeakTrue2Ret');
        state(ops, tok, ['_lastExitWeakZhuang'], 'exitWeakTrue2State');
        call(ops, 'clearBuyState', { token: tok }, 'exitWeakClearRet');
        call(ops, 'revertEntryAnchors', { token: tok }, 'exitWeakRevertRet');
        state(ops, tok, ['_lastExitWeakZhuang'], 'exitWeakAfterRevertState');
        build(ops, tok, T0 + 1000, 'exitWeakAfterRevertBuild');
    }
    {
        // 初始 null 基线（正常；与后面 jsOnly 隔离 token 分开）
        const tok = '0xexitweakbad';
        reg(ops, tok);
        state(ops, tok, ['_lastExitWeakZhuang'], 'exitWeakBadState');
        build(ops, tok, T0 + 1000, 'exitWeakBadBuild');
    }
    {
        // 非 boolean hit（'yes'/undefined）→ JS truthy/falsy，typed bool 不可表达 → jsOnly 隔离 token
        const tok = '0xexitweakbad2';
        reg(ops, tok);
        call(ops, 'markLastExitWeakZhuang', { token: tok, hit: 'yes' }, 'exitWeakBadStr');
        state(ops, tok, ['_lastExitWeakZhuang'], 'exitWeakBadStrState');
        build(ops, tok, T0 + 1000, 'exitWeakBadStrBuild');
    }
    {
        const tok = '0xexitweakbad3';
        reg(ops, tok);
        call(ops, 'markLastExitWeakZhuang', { token: tok, hit: undefined }, 'exitWeakBadUndef');
        state(ops, tok, ['_lastExitWeakZhuang'], 'exitWeakBadUndefState');
        build(ops, tok, T0 + 1000, 'exitWeakBadUndefBuild');
    }

    // F. markRebought
    {
        const tok = '0xreb';
        reg(ops, tok);
        call(ops, 'markRebought', { token: tok }, 'rebRet1');
        call(ops, 'markRebought', { token: tok }, 'rebRet2');
        state(ops, tok, ['_rebought'], 'rebState1');
        call(ops, 'clearBuyState', { token: tok }, 'rebClearRet');
        call(ops, 'revertEntryAnchors', { token: tok }, 'rebRevertRet');
        state(ops, tok, ['_rebought'], 'rebState2');
        build(ops, tok, T0 + 1000, 'rebBuild');
    }

    // G. 全 latch 组合（无仓）
    {
        const tok = '0xlatches';
        reg(ops, tok);
        patch(ops, tok, { _activityEvents: [{ ts: T0 + 10000, buy: true, bnb: 0.1, wallet: 'w' }] });
        call(ops, 'markEntryActivity', { token: tok, asOfMs: T0 + 40000 }, 'latchAllAct');
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: false }, 'latchAllWeak');
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 1000, timeoutMs: 3000 } }, 'latchAllPrem');
        call(ops, 'markEntryPremiseFailed', { token: tok }, 'latchAllFail');
        call(ops, 'markBoughtByPointType', { token: tok, pointType: 'mmm' }, 'latchAllType');
        call(ops, 'markLastExitKind', { token: tok, kind: 'other', atMs: T0 + 5000 }, 'latchAllExit');
        call(ops, 'markLastExitWeakZhuang', { token: tok, hit: false }, 'latchAllExitWeak');
        call(ops, 'markRebought', { token: tok }, 'latchAllReb');
        build(ops, tok, T0 + 5000, 'latchAllBuild');
        state(ops, tok, LATCH_STATE_FIELDS, 'latchAllState');
    }

    // H. 无 state 调用（全部静默/默认）
    for (const [kind, fields] of [
        ['markBoughtByPointType', { token: '0xunknown', pointType: 'x' }],
        ['markEntryActivity', { token: '0xunknown', asOfMs: T0 }],
        ['markEntryWeakZhuang', { token: '0xunknown', isWeak: true }],
        ['markLastExitKind', { token: '0xunknown', kind: 'stall', atMs: T0 }],
        ['markLastExitWeakZhuang', { token: '0xunknown', hit: true }],
        ['markRebought', { token: '0xunknown' }],
        ['markBuyFire', { token: '0xunknown', firePriceBnb: 1 }],
        ['clearBuyFire', { token: '0xunknown' }],
        ['clearBuyState', { token: '0xunknown' }],
        ['clearBurstCooldown', { token: '0xunknown' }],
        ['armBurstCooldown', { token: '0xunknown', t0Ms: T0, ownWallets: [] }],
    ]) {
        call(ops, kind, fields, `noState_${kind}_${fields.token}`);
    }

    return mkDef('fa-t4f-entry-latches-001', {
        description: '入场/离场 latch API：markBoughtByPointType 写一次/空/非字符串/空白串/revert；markEntryActivity 双闭窗边界/写一次/零值/负值/NaN·Inf no-op/清仓不清/revert 清/无事件写 0；markEntryWeakZhuang bool 写一次/非 bool no-op(jsOnly)；markLastExitKind 5 白名单覆盖/非法 no-op/atMs 缺省/有限/NaN·Inf/负差钳 0/非有限 now null；markLastExitWeakZhuang 覆盖/非 bool(jsOnly)；markRebought 写一次/revert+清仓不清；全 latch 无仓；无 state 调用',
        ops,
        notes: 'jsOnly：`weakBadStr`/`weakBadNum`（markEntryWeakZhuang 非 bool）、`exitWeakBadStr`/`exitWeakBadStrState`/`exitWeakBadStrBuild`/`exitWeakBadUndef`/`exitWeakBadUndefState`/`exitWeakBadUndefBuild`（markLastExitWeakZhuang 非 bool，隔离 token，全部 op/期望均 jsOnly）、`bptNumRet`（markBoughtByPointType 传数字——typed Option<&str> 不可表达；JS no-op）、`exitNullKindRet`（markLastExitKind kind=null——typed &str 不可表达；JS no-op）——typed API 生产引擎恒传 boolean/合法 string；JS 真值：weak 非 bool no-op，exitWeak truthy→1 / undefined→0。',
        jsOnlyExpectIds: ['weakBadStr', 'weakBadNum', 'exitWeakBadStr', 'exitWeakBadStrState', 'exitWeakBadStrBuild',
            'exitWeakBadUndef', 'exitWeakBadUndefState', 'exitWeakBadUndefBuild', 'bptNumRet', 'exitNullKindRet'],
    });
}

// ───────────────────────── 6. fa-t4f-partial-seed-001 ─────────────────────────

function buildPartialSeed001() {
    const ops = [];
    const SEL_FIELDS = ['_positions', '_lastPositionKey'];

    // A. T4b 最小种子 {buyTime}
    {
        const tok = '0xseedb';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1200 });
        state(ops, tok, ['_positions'], 'seedBState');
        build(ops, tok, T0 + 62000, 'seedBBuild');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 62000 }, 'seedBHolder');
        call(ops, 'getOpenPositions', { token: tok, now: T0 + 62000 }, 'seedBOpen');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'seedBFb');
        call(ops, 'getPostFillBuyStats', { token: tok }, 'seedBPostBuy');
        call(ops, 'getPostFillWashStats', { token: tok }, 'seedBPostWash');
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'seedBPostRt');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: T0 + 5000 }, 'seedBPostRtNow');
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 5000 }, 'seedBSlam');
    }
    {
        // 部分种子 {buyTime} + clearFirstBlockBuyerExit → 新增两 present null 键
        const tok = '0xseedbclear';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1200 });
        call(ops, 'clearFirstBlockBuyerExit', { token: tok }, 'seedBClearRet');
        state(ops, tok, ['_positions'], 'seedBClearState');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'seedBClearFbGet');
    }

    // B. T4c 最小种子 {buyTime,buySignalAt,buyPriceBnb}
    {
        const tok = '0xseedc';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1200, buySignalAt: T0 + 1200, buyPriceBnb: 1e-8 });
        state(ops, tok, ['_positions'], 'seedCState');
        build(ops, tok, T0 + 62000, 'seedCBuild');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 62000 }, 'seedCHolder');
        call(ops, 'getOpenPositions', { token: tok, now: T0 + 62000 }, 'seedCOpen');
        // patch 后 price tick 2e-8：profit 100、peakProfitPct 0、highest NaN、pos 仍 3 键
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 2e-8, priceUsd: 2e-8 });
        state(ops, tok, ['_positions'], 'seedCTickState');
        build(ops, tok, T0 + 62000, 'seedCTickBuild');
    }
    {
        // T4c 缺 peakProfitPct + 2e-8 tick → build 不推进（p > undefined false）
        const tok = '0xseedpeakmiss';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8 });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 2e-8, priceUsd: 2e-8 });
        build(ops, tok, T0 + 62000, 'seedPeakMissBuild');
    }
    {
        // 显式 Null peakProfitPct + 2e-8 tick → build 写入 100
        const tok = '0xseedpeaknull';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8, peakProfitPct: null });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 2e-8, priceUsd: 2e-8 });
        state(ops, tok, ['_positions'], 'seedPeakNullState');
        build(ops, tok, T0 + 62000, 'seedPeakNullBuild');
    }

    // C. T4e 五项种子（含 _pwRtWaveGroups/_pwRtWaveMax）
    {
        const tok = '0xseede';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1200, buySignalAt: T0 + 1200, buyPriceBnb: 1e-8,
            _pwRtWaveGroups: new Map([['300|300', 2]]), _pwRtWaveMax: 2,
        });
        state(ops, tok, ['_positions'], 'seedEState');
        build(ops, tok, T0 + 62000, 'seedEBuild');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 62000 }, 'seedEHolder');
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'seedERt');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: T0 + 11200 }, 'seedERtAt10000');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: T0 + 11200.5 }, 'seedERtOver');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: T0 + 1199 }, 'seedERtBefore');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: null }, 'seedERtNull');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: NaN }, 'seedERtNaN');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: Infinity }, 'seedERtInf');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: -Infinity }, 'seedERtNegInf');
        call(ops, 'getPostFillRtWaveStats', { token: tok, positionKey: 'other' }, 'seedERtFallback');
    }

    // D. 显式 Null 槽 + ≥40 BNB tick（4 键 → 6 键，新增 highestPriceSinceBuyAt/mcap40TokenAgeSec）
    {
        const tok = '0xseednull';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            highestPriceSinceBuyBnb: null,
        });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 5e-8, priceUsd: 5e-8 });
        state(ops, tok, ['_positions'], 'seedNullState');
        build(ops, tok, T0 + 62000, 'seedNullBuild');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 62000 }, 'seedNullHolder');
    }
    {
        // 种子已显式含 highestPriceSinceBuyAt/mcap40TokenAgeSec=null → 同键覆写（键数不变 6）
        const tok = '0xseednull2';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            highestPriceSinceBuyBnb: null, highestPriceSinceBuyAt: null, mcap40TokenAgeSec: null,
        });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 5e-8, priceUsd: 5e-8 });
        state(ops, tok, ['_positions'], 'seedNull2State');
    }
    {
        // 显式 Null 槽 + 2e-8（20 BNB）：highest/highestAt 更新，mcap40 不锁存（缺键仍缺）
        const tok = '0xseedlow';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            highestPriceSinceBuyBnb: null,
        });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 2e-8, priceUsd: 2e-8 });
        state(ops, tok, ['_positions'], 'seedLowState');
        build(ops, tok, T0 + 62000, 'seedLowBuild');
    }
    {
        // 显式三 Null 槽 + 2e-8：mcap40 仍 null（键数 6）
        const tok = '0xseedlow2';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            highestPriceSinceBuyBnb: null, highestPriceSinceBuyAt: null, mcap40TokenAgeSec: null,
        });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 2e-8, priceUsd: 2e-8 });
        state(ops, tok, ['_positions'], 'seedLow2State');
    }
    {
        // Missing/Undefined 槽：不写、不新增键（Undefined own 键保留 $jsUndefined）
        const tok = '0xseedundef';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            highestPriceSinceBuyBnb: undefined,
        });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 5e-8, priceUsd: 5e-8 });
        state(ops, tok, ['_positions'], 'seedUndefState');
        build(ops, tok, T0 + 62000, 'seedUndefBuild');
    }
    // D2. 持有人峰：显式 Null 槽被更新 + 新增 highestHoldersSinceBuyAt / Missing 不写
    {
        const tok = '0xseedhnull';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            highestHoldersSinceBuy: null,
        });
        patch(ops, tok, { holderCount: 5 });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 1e-8, priceUsd: 1e-8 });
        state(ops, tok, ['_positions'], 'seedHNullState');
        build(ops, tok, T0 + 62000, 'seedHNullBuild');
    }
    {
        const tok = '0xseedhmiss';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8 });
        patch(ops, tok, { holderCount: 5 });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 100, ts: T0 + 2200, price: 1e-8, priceUsd: 1e-8 });
        state(ops, tok, ['_positions'], 'seedHMissState');
        build(ops, tok, T0 + 62000, 'seedHMissBuild');
    }
    // D3. 显式 Null buyPriceUsd → buyPrice 回落 BNB
    {
        const tok = '0xseedusd';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8, buyPriceUsd: null,
        });
        build(ops, tok, T0 + 62000, 'seedUsdBuild');
        state(ops, tok, ['_positions'], 'seedUsdState');
    }
    // D4. 显式 Null 硬出口槽
    {
        const tok = '0xseedgetnull';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            _fbExitAt: null, _fbExitWallet: null,
            _nbAnchorMs: null, _pwPairCountAtFill: null, _pwRtWaveMax: null,
        });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'seedGetNullFb');
        call(ops, 'getPostFillBuyStats', { token: tok }, 'seedGetNullPostBuy');
        call(ops, 'getPostFillWashStats', { token: tok }, 'seedGetNullPostWash');
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'seedGetNullPostRt');
    }

    return mkDef('fa-t4f-partial-seed-001', {
        description: 'patchTokenState `_positions` 部分种子（T4b {buyTime} / T4c 3 键 / T4e 5 键）：只输出已种键（Missing 不补/不写、Undefined own $jsUndefined 不写、显式 Null 槽可被 accepted price loop 更新并新增伴随键）；`highestPriceSinceLastBuy=NaN`/`highestHolderCount=$jsUndefined`/getHolderFactors 30 键/getOpenPositions 31 键；`clearFirstBlockBuyerExit` 于 {buyTime} 新增两 present null 键；显式 Null + ≥40 BNB tick (4→6 键) / 20 BNB 不锁存 / 三 Null 覆写；peakProfitPct null vs missing；holder null vs missing',
        ops,
        notes: '显式 Undefined 槽由 `{"$jsUndefined":true}` 编码为自有键 undefined（非缺键）；期望编码原样保留 $jsUndefined/NaN。`seedGetNullPostRt` 因 buyTime 存在返回 {anchorMs:T0+1000,rtWaveMax:0}（`_pwRtWaveMax:null || 0`）。',
    });
}

// ───────────────────────── 7. fa-t4f-hardexit-fb-001 ─────────────────────────

function fbFeedTick(ops, tok, o, mode) {
    if (mode === 'defer') {
        ptDefer(ops, tok, o);
        awt(ops, tok, { ...o });
    } else {
        pt(ops, tok, o);
    }
}

function fbSetupFull(ops, tok, mode = 'direct') {
    reg(ops, tok);
    const base = { price: 1e-9, priceUsd: 1e-9 * 745, blk: 100 };
    fbFeedTick(ops, tok, { ...base, wallet: 'wDev', bnb: 0.2, tok: 1000, ts: T0 + 1000 }, mode);
    fbFeedTick(ops, tok, { ...base, wallet: 'wDev2', bnb: 0.2, tok: 1000, ts: T0 + 1050 }, mode);
    fbFeedTick(ops, tok, { ...base, wallet: 'wDev3', bnb: 0.15, tok: 1000, ts: T0 + 1075 }, mode);
    fbFeedTick(ops, tok, { ...base, wallet: 'wSmall', bnb: 0.05, tok: 250, ts: T0 + 1100 }, mode);
    fbFeedTick(ops, tok, { ...base, wallet: 'wSoldPre', bnb: 0.2, tok: 1000, ts: T0 + 1200 }, mode);
    fbFeedTick(ops, tok, { ...base, wallet: 'wSoldPre', type: 'sell', bnb: 0.1, tok: 1000, ts: T0 + 1250 }, mode);
    fbFeedTick(ops, tok, { price: 1e-9, priceUsd: 1e-9 * 745, blk: 101, wallet: 'wLate', bnb: 0.3, tok: 1500, ts: T0 + 2000 }, mode);
}

function fbSetupMin(ops, tok, o = {}, mode = 'direct') {
    reg(ops, tok);
    const base = { price: 1e-9, priceUsd: 1e-9 * 745, blk: 100 };
    fbFeedTick(ops, tok, {
        ...base, wallet: o.wallet !== undefined ? o.wallet : 'wDev',
        bnb: o.bnb !== undefined ? o.bnb : 0.2, tok: o.tok !== undefined ? o.tok : 1000, ts: T0 + 1000,
    }, mode);
}

function buildHardexitFb001() {
    const ops = [];
    const FIRE = T0 + 5000;

    // A. 全形状：首块累计/watch 资格/部分卖/写一次/clear 重锁/clearBuyState 再买
    {
        const tok = '0xfb1';
        fbSetupFull(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyPriceUsd: null, buyTime: FIRE, buySignalAt: FIRE } }, 'fb1ArmRet');
        state(ops, tok, ['_firstBlockBuyerBnb', '_positions'], 'fb1InitState');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1InitGet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 400, blk: 110, ts: FIRE + 1000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1PartialGet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 600, blk: 110, ts: FIRE + 2000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1HitGet');
        state(ops, tok, ['_positions'], 'fb1HitState');
        // 写一次：另一 watch 钱包清仓不覆盖
        fbFeedTick(ops, tok, { wallet: 'wDev2', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 2200, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1WriteOnceGet');
        call(ops, 'clearFirstBlockBuyerExit', { token: tok }, 'fb1ClearRet');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1AfterClearGet');
        state(ops, tok, ['_positions'], 'fb1AfterClearState');
        // 若 wDev2 在此之前已清仓（_fbExitAt 已清）？删掉上面的 wDev2 卖，改为 clear 后 wDev2 卖触发重锁
        // 注：上面 wDev2 卖在 clear 前 → 未锁存；下面改用 wDev3 作为 clear 后重锁钱包? wDev3 仍在仓
        // 为确定性，下面用 wDev3 清仓在 clear 后重锁。
        fbFeedTick(ops, tok, { wallet: 'wDev3', type: 'sell', bnb: 0.15, tok: 1000, blk: 110, ts: FIRE + 2500, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1RelockGet');
        state(ops, tok, ['_positions'], 'fb1RelockState');
        // clearBuyState 清事件；再买 watch 仅剩仍持仓首块钱包（wDev/wDev2/wDev3 均已清仓 → watch 空）
        call(ops, 'clearBuyState', { token: tok }, 'fb1ClearPosRet');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1AfterClearPosGet');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE + 5000, buySignalAt: FIRE + 5000 } }, 'fb1RebackRet');
        state(ops, tok, ['_positions'], 'fb1RebackState');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1RebackGet');
    }
    // A2. clear 后重锁 + 再买后 watch 仍含未清仓首块钱包并触发
    {
        const tok = '0xfb1b';
        const F2 = T0 + 5000;
        fbSetupMin(ops, tok, { wallet: 'wDev', bnb: 0.2, tok: 1000 });
        // 第二个首块钱包 wKeep
        fbFeedTick(ops, tok, { price: 1e-9, priceUsd: 1e-9 * 745, blk: 100, wallet: 'wKeep', bnb: 0.2, tok: 1000, ts: T0 + 1100 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: F2, buySignalAt: F2 } }, 'fb1bArmRet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: F2 + 1000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1bHitGet');
        call(ops, 'clearFirstBlockBuyerExit', { token: tok }, 'fb1bClearRet');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1bAfterClearGet');
        // clearBuyState 再买：wDev net 0 不入 watch，wKeep 仍持仓入 watch
        call(ops, 'clearBuyState', { token: tok }, 'fb1bClearPosRet');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: F2 + 5000, buySignalAt: F2 + 5000 } }, 'fb1bRebackRet');
        state(ops, tok, ['_positions'], 'fb1bRebackState');
        fbFeedTick(ops, tok, { wallet: 'wKeep', type: 'sell', bnb: 0.2, tok: 1000, blk: 111, ts: F2 + 6000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb1bRebackHitGet');
    }
    // B. 时间窗边界（dt=3000 / 3001 / 早于入场 / buySignalAt 优先）
    {
        const tok = '0xfb2';
        fbSetupMin(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fb2ArmRet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 3000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb2HitGet');
    }
    {
        const tok = '0xfb3';
        fbSetupMin(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fb3ArmRet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 3001, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb3Get');
    }
    {
        const tok = '0xfb4';
        fbSetupMin(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fb4ArmRet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE - 1000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb4Get');
    }
    {
        const tok = '0xfb5';
        fbSetupMin(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE - 2000 } }, 'fb5ArmRet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 1000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb5Get');
    }
    {
        const tok = '0xfb6';
        fbSetupMin(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE - 2000 } }, 'fb6ArmRet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 1001, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb6Get');
    }
    // C. rtApproxEq 边界
    {
        const tok = '0xfb7a';
        fbSetupMin(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fb7aArmRet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000.0000009, blk: 110, ts: FIRE + 1000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb7aGet');
    }
    {
        const tok = '0xfb7b';
        fbSetupMin(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fb7bArmRet');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000.000002, blk: 110, ts: FIRE + 1000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fb7bGet');
    }
    // D. raw 大小写 / 0.1 边界 / 部分卖完整清仓
    {
        const tok = '0xfbraw';
        fbSetupMin(ops, tok, { wallet: '0xAbC', bnb: 0.1, tok: 1000 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fbrawArmRet');
        state(ops, tok, ['_firstBlockBuyerBnb', '_positions'], 'fbrawState');
        fbFeedTick(ops, tok, { wallet: '0xabc', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 1000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbrawLowerGet');
        fbFeedTick(ops, tok, { wallet: '0xAbC', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 1500, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbrawUpperGet');
    }
    {
        const tok = '0xfbmin';
        fbSetupMin(ops, tok, { wallet: 'wSmall', bnb: 0.099, tok: 1000 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fbminArmRet');
        state(ops, tok, ['_positions'], 'fbminState');
        fbFeedTick(ops, tok, { wallet: 'wSmall', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 1000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbminGet');
    }
    {
        const tok = '0xfbpart';
        fbSetupMin(ops, tok, { wallet: 'wA', bnb: 0.2, tok: 1000 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fbpartArmRet');
        fbFeedTick(ops, tok, { wallet: 'wA', type: 'sell', bnb: 0.1, tok: 500, blk: 110, ts: FIRE + 500, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbpartHalfGet');
        fbFeedTick(ops, tok, { wallet: 'wA', type: 'sell', bnb: 0.1, tok: 500, blk: 110, ts: FIRE + 1500, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbpartFullGet');
    }
    // E. defer ≡ direct
    {
        const tokD = '0xfbdirect';
        const tokE = '0xfbdefer';
        fbSetupMin(ops, tokD);
        call(ops, 'setBuyState', { token: tokD, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fbDirArmRet');
        fbFeedTick(ops, tokD, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 2000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tokD }, 'fbDirHit');

        fbSetupMin(ops, tokE, {}, 'defer');
        call(ops, 'setBuyState', { token: tokE, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fbDefArmRet');
        state(ops, tokE, ['_firstBlockBuyerBnb', '_positions'], 'fbDefStateBefore');
        fbFeedTick(ops, tokE, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: FIRE + 2000, price: 1e-9, priceUsd: 1e-9 * 745 }, 'defer');
        call(ops, 'getFirstBlockBuyerExit', { token: tokE }, 'fbDefHit');
        state(ops, tokE, ['_firstBlockBuyerBnb', '_positions'], 'fbDefStateAfter');
    }
    // E2. 只买 / bnb=0 不累计；卖单不累计
    {
        const tok = '0xfbbnb0';
        reg(ops, tok);
        fbFeedTick(ops, tok, { price: 1e-9, priceUsd: 1e-9 * 745, blk: 100, wallet: 'wDev', bnb: 0, tok: 1000, ts: T0 + 1000 });
        fbFeedTick(ops, tok, { price: 1e-9, priceUsd: 1e-9 * 745, blk: 100, wallet: 'wSell', type: 'sell', bnb: 0.2, tok: 1000, ts: T0 + 1100 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: FIRE, buySignalAt: FIRE } }, 'fbBnb0ArmRet');
        state(ops, tok, ['_firstBlockBuyerBnb', '_positions'], 'fbBnb0State');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbBnb0Get');
    }
    // F. default/last fallback（get/clear）
    {
        const tok = '0xfbfallback';
        reg(ops, tok);
        fbFeedTick(ops, tok, { price: 1e-9, priceUsd: 1e-9 * 745, blk: 100, wallet: 'wDev', bnb: 0.2, tok: 1000, ts: T0 + 1000 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: T0 + 3000, buySignalAt: T0 + 3000 } }, 'fbFbSetP1');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: T0 + 5000, buySignalAt: T0 + 5000 }, positionKey: 'p2' }, 'fbFbSetP2');
        fbFeedTick(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: T0 + 6000, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbFbDefaultGet');
        call(ops, 'getFirstBlockBuyerExit', { token: tok, positionKey: 'p2' }, 'fbFbP2Get');
        call(ops, 'getFirstBlockBuyerExit', { token: tok, positionKey: 'unknown' }, 'fbFbUnknownGet');
        state(ops, tok, ['_positions'], 'fbFbState');
        call(ops, 'clearFirstBlockBuyerExit', { token: tok, positionKey: 'unknown' }, 'fbFbClearUnknownRet');
        call(ops, 'getFirstBlockBuyerExit', { token: tok, positionKey: 'p2' }, 'fbFbP2AfterClearGet');
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbFbDefaultAfterClearGet');
    }

    return mkDef('fa-t4f-hardexit-fb-001', {
        description: '首块买入钱包清仓硬出口：首块累计/watch 资格（0.1 边界/净>0/买前已清仓/非首块）、锁存窗口 [entryAt, +3000] 含端点、entryAt 优先 buySignalAt、ts<entry、rtApproxEq 1e-9 边界、raw 钱包大小写、部分卖完整清仓、写一次、clear 后重锁、clearBuyState 再买 watch 重算、defer≡direct、default/last fallback',
        ops,
        notes: '`0xfb1` 中 wDev2 在 clear 前清仓（被写一次挡下未锁存），clear 后用 wDev3 重锁；`0xfbraw` 同时验证 ring/watch 用例大小写敏感（lower 卖不触发、raw 卖触发）。⚠️ 注：首块清仓触发必然满足「同钱包同额卖回 ∧ 距 buyTime ≤10s（3s 窗 ⊂ 10s 窗）」，故 T4e `_roundTripNoteTick` 会同步写该仓 `_pwRtWaveGroups/_pwRtWaveMax`——相关 `_positions` 快照（`fb1HitState/fb1RelockState/fbFbState/fbFracState` 等）原样录制该真实 JS 状态（T4e 已落）。',
    });
}

// ───────────────────────── 8. fa-t4f-hardexit-postfill-001 ─────────────────────────

function buildHardexitPostfill001() {
    const ops = [];

    // A. _nbCumBnb / getPostFillBuyStats（成交秒+1000 起点）
    {
        const tok = '0xnb';
        reg(ops, tok);
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 1, ts: T0 + 1000, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 19300, buySignalAt: T0 + 19300 } }, 'nbSetRet');
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nb0');
        pt(ops, tok, { wallet: null, bnb: 0.1188, tok: 0, blk: 2, ts: T0 + 19300 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nbSameSec');
        pt(ops, tok, { wallet: null, bnb: 0.05, tok: 0, blk: 3, ts: T0 + 19999 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nbBeforeAnchorSec');
        pt(ops, tok, { wallet: null, bnb: 0.2, tok: 0, blk: 4, ts: T0 + 20000 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nbAfterFirst');
        pt(ops, tok, { wallet: null, type: 'sell', bnb: 0.5, tok: 0, blk: 5, ts: T0 + 20500 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nbAfterSell');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 6, ts: T0 + 20500 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nbAccum');
        pt(ops, tok, { wallet: null, bnb: 0, tok: 0, blk: 7, ts: T0 + 21000 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nbZeroBuy');
        state(ops, tok, ['_positions'], 'nbState');
    }
    // B. 多仓/fallback/clear
    {
        const tok = '0xnb2';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 }, positionKey: 'p1' }, 'nb2SetP1');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 5000, buySignalAt: T0 + 5000 }, positionKey: 'p2' }, 'nb2SetP2');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 1, ts: T0 + 6000 });
        call(ops, 'getPostFillBuyStats', { token: tok, positionKey: 'p1' }, 'nb2P1');
        call(ops, 'getPostFillBuyStats', { token: tok, positionKey: 'p2' }, 'nb2P2');
        call(ops, 'getPostFillBuyStats', { token: tok, positionKey: 'default' }, 'nb2DefaultFallback');
        call(ops, 'clearBuyState', { token: tok, positionKey: 'p2' }, 'nb2ClearP2');
        call(ops, 'getPostFillBuyStats', { token: tok, positionKey: 'p2' }, 'nb2P2AfterClearFallback');
        call(ops, 'getPostFillBuyStats', { token: tok, positionKey: 'default' }, 'nb2DefaultAfterClear');
        state(ops, tok, ['_positions', '_lastPositionKey'], 'nb2State');
    }
    // C. 同 key 再 set 重置锚与累计
    {
        const tok = '0xnb3';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'nb3Set1');
        pt(ops, tok, { wallet: null, bnb: 0.2, tok: 0, blk: 1, ts: T0 + 2000 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nb3BeforeReset');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 5000, buySignalAt: T0 + 5000 } }, 'nb3Set2');
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nb3AfterReset');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 2, ts: T0 + 5000 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nb3SameSecAfterReset');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 3, ts: T0 + 6000 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nb3AfterNextSec');
    }
    // D. defer 与 direct 等价（不双计）
    for (const [tok, mode] of [['0xnbdirect', 'direct'], ['0xnbdefer', 'defer']]) {
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, `nb${mode}Set`);
        const t1 = { wallet: null, bnb: 0.1, tok: 0, blk: 1, ts: T0 + 2000 };
        const t2 = { wallet: null, bnb: 0.2, tok: 0, blk: 2, ts: T0 + 3000 };
        const t3 = { wallet: null, type: 'sell', bnb: 0.5, tok: 0, blk: 3, ts: T0 + 3500 };
        if (mode === 'direct') { pt(ops, tok, t1); pt(ops, tok, t2); pt(ops, tok, t3); }
        else {
            for (const t of [t1, t2, t3]) { ptDefer(ops, tok, t); awt(ops, tok, t); }
        }
        call(ops, 'getPostFillBuyStats', { token: tok }, `nb${mode}Stats`);
        state(ops, tok, ['_positions'], `nb${mode}State`);
    }
    // E. 非有限 cum (||0) 与 anchorMs=0
    {
        const tok = '0xnbnan';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            _nbAnchorMs: T0 + 1000, _nbCumBnb: NaN,
        });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nbNaNStats');
    }
    {
        const tok = '0xnbzero';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            _nbAnchorMs: 0, _nbCumBnb: 0.5,
        });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'nbZeroAnchorStats');
    }

    // F. Wash stats
    {
        const tok = '0xwash';
        reg(ops, tok);
        patch(ops, tok, { _sbEqBnbPairCount: 2 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000, buySignalAt: T0 + 2000 } }, 'washSetRet');
        state(ops, tok, ['_positions'], 'washState');
        call(ops, 'getPostFillWashStats', { token: tok }, 'wash0');
        patch(ops, tok, { _sbEqBnbPairCount: 5 });
        call(ops, 'getPostFillWashStats', { token: tok }, 'washDelta');
        patch(ops, tok, { _sbEqBnbPairCount: 1 });
        call(ops, 'getPostFillWashStats', { token: tok }, 'washClamp');
    }
    {
        const tok = '0xwash2';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 }, positionKey: 'p1' }, 'wash2SetP1');
        patch(ops, tok, { _sbEqBnbPairCount: 2 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000, buySignalAt: T0 + 2000 }, positionKey: 'p2' }, 'wash2SetP2');
        patch(ops, tok, { _sbEqBnbPairCount: 4 });
        call(ops, 'getPostFillWashStats', { token: tok, positionKey: 'p2' }, 'wash2P2');
        call(ops, 'getPostFillWashStats', { token: tok, positionKey: 'p1' }, 'wash2P1');
        call(ops, 'getPostFillWashStats', { token: tok, positionKey: 'default' }, 'wash2DefaultFallback');
        call(ops, 'clearBuyState', { token: tok, positionKey: 'p2' }, 'wash2ClearP2');
        call(ops, 'getPostFillWashStats', { token: tok, positionKey: 'p2' }, 'wash2P2AfterClearFallback');
    }
    {
        const tok = '0xwash3';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'wash3Set1');
        patch(ops, tok, { _sbEqBnbPairCount: 3 });
        call(ops, 'clearBuyState', { token: tok }, 'wash3ClearRet');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 5000, buySignalAt: T0 + 5000 } }, 'wash3Set2');
        call(ops, 'getPostFillWashStats', { token: tok }, 'wash3Reentry');
        patch(ops, tok, { _sbEqBnbPairCount: 5 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 6000, buySignalAt: T0 + 6000 } }, 'wash3Set3');
        call(ops, 'getPostFillWashStats', { token: tok }, 'wash3SameKeyReset');
        patch(ops, tok, { _sbEqBnbPairCount: 7 });
        call(ops, 'getPostFillWashStats', { token: tok }, 'wash3Delta');
    }
    {
        const tok = '0xwashmiss';
        reg(ops, tok);
        patch(ops, tok, { _sbEqBnbPairCount: 5 });
        seedPos(ops, tok, { _pwPairCountAtFill: 2 });
        call(ops, 'getPostFillWashStats', { token: tok }, 'washMissStats');
    }
    {
        const tok = '0xwashnull';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8, _pwPairCountAtFill: null });
        call(ops, 'getPostFillWashStats', { token: tok }, 'washNullStats');
    }

    // G. RtWave reader（patch 三态 nowMs + elapsed 边界）
    {
        const tok = '0xrtread';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8,
            _pwRtWaveGroups: new Map([['300|300', 3]]), _pwRtWaveMax: 3,
        });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtReadOmitted');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: undefined }, 'rtReadUndef');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: null }, 'rtReadNull');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: NaN }, 'rtReadNaN');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: Infinity }, 'rtReadInf');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: -Infinity }, 'rtReadNegInf');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: T0 + 1000 }, 'rtReadAt0');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: T0 + 11000 }, 'rtReadAt10000');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: T0 + 11000.5 }, 'rtReadOver');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: T0 + 999 }, 'rtReadBefore');
        call(ops, 'getPostFillRtWaveStats', { token: tok, positionKey: 'other' }, 'rtReadFallback');
        state(ops, tok, ['_positions'], 'rtReadState');
    }
    {
        const tok = '0xrtreadmiss';
        reg(ops, tok);
        seedPos(ops, tok, {
            buyTime: null, buySignalAt: null, buyPriceBnb: 1e-8,
            _pwRtWaveGroups: new Map(), _pwRtWaveMax: 3,
        });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtReadBuyTimeNull');
    }
    {
        const tok = '0xrtreadundef';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtReadMissingMax');
    }

    // H. RtWave 真实写点（T4e `_roundTripNoteTick` 写 T4f pos 字段）
    {
        const tok = '0xrtreal';
        reg(ops, tok);
        pt(ops, tok, { wallet: 'w0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 500, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'rtRealSetRet');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1200, price: 1e-8 });
        state(ops, tok, ['_positions'], 'rtRealAfterBuy');
        for (let i = 0; i < 4; i++) {
            pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2 + i, ts: T0 + 1300 + i * 100, price: 1e-8 });
            if (i === 0) call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtRealAfter1');
            if (i === 1) call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtRealAfter2');
        }
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtRealAfter4');
        state(ops, tok, ['_positions'], 'rtRealState4');
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 301, li: 6, ts: T0 + 1700, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtRealAfterNextBlock');
        state(ops, tok, ['_positions'], 'rtRealStateNext');
    }
    {
        const tok = '0xrtcross';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'rtCrossSetRet');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1200, price: 1e-8 });
        pt(ops, tok, { wallet: 'w2', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 1300, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtCrossStats');
        state(ops, tok, ['_positions'], 'rtCrossState');
    }
    {
        const tok = '0xrtvt';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'rtVtSetRet');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1200, vt: T0 + 1200, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 12000, vt: T0 + 3000.5, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtVtStats');
        state(ops, tok, ['_positions'], 'rtVtState');
    }
    {
        const tok = '0xrtvt2';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'rtVt2SetRet');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1200, vt: T0 + 1200, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 2000, vt: T0 + 12000.5, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtVt2Stats');
        state(ops, tok, ['_positions'], 'rtVt2State');
    }
    {
        const tok = '0xrtts';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'rtTsSetRet');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1200, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 1400, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtTsStats');
    }
    {
        const tok = '0xrtwin';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'rtWinSetRet');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1000, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 1000, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 3, ts: T0 + 11000, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 4, ts: T0 + 11000.5, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 5, ts: T0 + 999.5, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtWinStats');
        state(ops, tok, ['_positions'], 'rtWinState');
    }
    {
        const tok = '0xrtmulti';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 }, positionKey: 'p1' }, 'rtMultiSetP1');
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 50000, buySignalAt: T0 + 50000 }, positionKey: 'p2' }, 'rtMultiSetP2');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 2100, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 2200, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok, positionKey: 'p1' }, 'rtMultiP1');
        call(ops, 'getPostFillRtWaveStats', { token: tok, positionKey: 'p2' }, 'rtMultiP2');
        state(ops, tok, ['_positions'], 'rtMultiState');
    }
    {
        const tok = '0xrtnob';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'rtNoBSetRet');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: null, li: 1, ts: T0 + 1200, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: null, li: 2, ts: T0 + 1400, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtNoBStats');
        state(ops, tok, ['_positions'], 'rtNoBState');
    }
    {
        const tok = '0xrtclear';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'rtClearSetRet');
        call(ops, 'clearBuyState', { token: tok }, 'rtClearRet');
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtClearStats');
    }

    return mkDef('fa-t4f-hardexit-postfill-001', {
        description: '成交后硬出口读点：_nbCumBnb 成交秒+1000 边界（同秒不计/次秒计/早于锚秒不计/卖不计/零额不计/仅 lastPositionKey/fallback/重置锚/多仓/NaN||0/anchor=0）；Wash 锚快照+delta 钳 0+多仓 fallback+清仓重入+同 key 重锚+缺 buyTime anchorMs null+null 锚；RtWave 读点 nowMs 三态（省略/undefined/null/NaN/±Inf/边界/fallback）与真实写点（_roundTripNoteTick 分组/own-cross/vt 优先/窗 [0,10000]/无块号/多仓/清仓）',
        ops,
        notes: 'rtWave 真实写点依赖 T4e `_roundTripNoteTick`（已落）；`0xrtread`/`0xrtreadmiss`/`0xrtreadundef` 用 patch 种子覆盖部分键；`0xrtnob` 无块号 ord<1e7 不分组。',
    });
}

// ───────────────────────── 9. fa-t4f-early-slam-001 ─────────────────────────

function slamPre(ops, tok, { mode = 'direct' } = {}) {
    reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
    const feed = (o) => fbFeedTick(ops, tok, { price: 1e-8, priceUsd: 1e-8 * 745, ...o }, mode);
    feed({ wallet: 'wPre1', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1000 });
    feed({ wallet: 'wPre2', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1100 });
    feed({ wallet: 'wPre3', bnb: 1.0, tok: 1000, blk: 101, ts: T0 + 2000 });
    return feed;
}

function buildEarlySlam001() {
    const ops = [];
    const ENTRY = T0 + 3000;

    function fullScenario(tok, {
        mode = 'direct', entry = true, preVol = null, slamTicks = null, obsTicks = null,
        slamPrice = 8e-9, sellBnb = 0.9, feedOpts = {}, expectPrefix,
    }) {
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        const feed = (o) => fbFeedTick(ops, tok, { price: 1e-8, priceUsd: 1e-8 * 745, ...feedOpts, ...o }, mode);
        if (preVol !== null) {
            feed({ wallet: 'wPre1', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1000 });
            feed({ wallet: 'wPre2', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1100 });
            feed({ wallet: 'wPre3', bnb: preVol - 1.0, tok: 1000, blk: 101, ts: T0 + 2000 });
        } else {
            feed({ wallet: 'wPre1', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1000 });
            feed({ wallet: 'wPre2', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1100 });
            feed({ wallet: 'wPre3', bnb: 1.0, tok: 1000, blk: 101, ts: T0 + 2000 });
        }
        if (entry) {
            call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyPriceUsd: null, buyTime: ENTRY, buySignalAt: ENTRY } }, `${expectPrefix}ArmRet`);
        }
        // 入场后基线
        feed({ wallet: 'wSmall', bnb: 0.1, tok: 1000, blk: 110, ts: T0 + 4000, price: 1e-8 });
        const slams = slamTicks || [
            { wallet: 'wBig', type: 'sell', bnb: sellBnb, tok: 1000, blk: 111, ts: T0 + 5000, price: slamPrice },
        ];
        for (const s of slams) feed(s);
        return feed;
    }

    // A. 主命中（A1–A4 + nowMs 不参与 + 字段）
    {
        const tok = '0xslam';
        const feed = fullScenario(tok, { expectPrefix: 'slam' });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 5000 }, 'slamWinAt5');
        state(ops, tok, ['_slamRing'], 'slamRingAt5');
        feed({ wallet: 'wMid', bnb: 0.3, tok: 1000, blk: 112, ts: T0 + 6999, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 6999 }, 'slamAt6999');
        feed({ wallet: 'wMid2', bnb: 0.1, tok: 1000, blk: 113, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamHit');
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 999999 }, 'slamHitOtherNow');
        state(ops, tok, ['_slamRing'], 'slamRingAfterHit');
        feed({ wallet: 'wMid3', bnb: 0.01, tok: 1000, blk: 114, ts: T0 + 7200, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7200 }, 'slamStaleHit');
    }
    // A5/A6 承接恰 50% 取消 + 取消后新 slam 命中
    {
        const tok = '0xslamA56';
        const feed = fullScenario(tok, { expectPrefix: 'slamA5' });
        state(ops, tok, ['_slamRing'], 'slamA5RingPre');
        feed({ wallet: 'wMid', bnb: 0.45, tok: 1000, blk: 112, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamA5Cancel');
        feed({ wallet: 'wBig2', type: 'sell', bnb: 0.9, tok: 1000, blk: 115, ts: T0 + 8000, price: 7e-9 });
        feed({ wallet: 'wMid2', bnb: 0.1, tok: 1000, blk: 116, ts: T0 + 10000, price: 7.1e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 10000 }, 'slamA6Hit');
    }
    // 阈值边界 A7–A11
    {
        const tok = '0xslamA7';
        fullScenario(tok, { expectPrefix: 'slamA7', sellBnb: 0.79 });
        fbFeedTick(ops, tok, { wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 120, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamA7Get');
    }
    {
        const tok = '0xslamA8';
        fullScenario(tok, {
            expectPrefix: 'slamA8',
            slamTicks: ['wa', 'wb', 'wc', 'wd'].map((w) => ({
                wallet: w, type: 'sell', bnb: 0.25, tok: 1000, blk: 111, ts: T0 + 5000, price: 8e-9,
            })),
        });
        fbFeedTick(ops, tok, { wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 120, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamA8Get');
    }
    {
        const tok = '0xslamA9';
        fullScenario(tok, { expectPrefix: 'slamA9', slamPrice: 8.51e-9 });
        fbFeedTick(ops, tok, { wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 120, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamA9Get');
    }
    {
        const tok = '0xslamA10';
        fullScenario(tok, { expectPrefix: 'slamA10', slamPrice: 8.5e-9 });
        fbFeedTick(ops, tok, { wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 120, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamA10Get');
    }
    {
        const tok = '0xslamA11';
        fullScenario(tok, { expectPrefix: 'slamA11', preVol: 21 });
        fbFeedTick(ops, tok, { wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 120, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamA11Get');
    }
    // A12 入场前不追溯
    {
        const tok = '0xslamA12';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        const feed = (o) => fbFeedTick(ops, tok, { price: 1e-8, priceUsd: 1e-8 * 745, ...o });
        feed({ wallet: 'wPre1', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1000 });
        feed({ wallet: 'wPre2', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1100 });
        feed({ wallet: 'wPre3', bnb: 1.0, tok: 1000, blk: 101, ts: T0 + 2000 });
        feed({ wallet: 'wBig', type: 'sell', bnb: 0.9, tok: 1000, blk: 105, ts: T0 + 2500, price: 8e-9 });
        feed({ wallet: 'wMid', bnb: 0.01, tok: 1000, blk: 106, ts: T0 + 2999, price: 8e-9 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: ENTRY, buySignalAt: ENTRY } }, 'slamA12ArmRet');
        feed({ wallet: 'wMid2', bnb: 0.1, tok: 1000, blk: 110, ts: T0 + 4000, price: 8.5e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 4000 }, 'slamA12Get');
    }
    // B. 无持仓：环内同序列仍命中（Lead 裁定严格复刻）
    {
        const tok = '0xslamnopos';
        fullScenario(tok, { entry: false, expectPrefix: 'slamNoPos' });
        fbFeedTick(ops, tok, { wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 113, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamNoPosHit');
        state(ops, tok, ['_positions', '_slamRing'], 'slamNoPosState');
    }
    // C. null-bn TypeError（经正常 processTick(block_number:null) 两笔）
    {
        const tok = '0xslamnullbn';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: ENTRY, buySignalAt: ENTRY } }, 'slamNullBnArmRet');
        pt(ops, tok, { wallet: 'wB', bnb: 0.1, tok: 1000, blk: null, ts: T0 + 4000, price: 1e-8, priceUsd: 1e-8 });
        pt(ops, tok, { wallet: 'wS', type: 'sell', bnb: 0.9, tok: 1000, blk: null, ts: T0 + 5000, price: 8e-9, priceUsd: 8e-9 });
        state(ops, tok, ['_slamRing'], 'slamNullBnRing');
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 5000 }, 'slamNullBnThrow');
    }
    // D. dust 边界（0.0009 尘 vs 0.001 非尘累积达 0.8）
    {
        const tok = '0xslamdust1';
        fullScenario(tok, {
            expectPrefix: 'slamDust1',
            slamTicks: [
                { wallet: 'wBig', type: 'sell', bnb: 0.799, tok: 1000, blk: 111, ts: T0 + 5000, price: 8e-9 },
                { wallet: 'wD', type: 'sell', bnb: 0.0009, tok: 1000, blk: 111, ts: T0 + 5000, price: 8e-9 },
            ],
        });
        fbFeedTick(ops, tok, { wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 120, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamDust1Get');
    }
    {
        const tok = '0xslamdust2';
        fullScenario(tok, {
            expectPrefix: 'slamDust2',
            slamTicks: [
                { wallet: 'wBig', type: 'sell', bnb: 0.799, tok: 1000, blk: 111, ts: T0 + 5000, price: 8e-9 },
                { wallet: 'wD', type: 'sell', bnb: 0.001, tok: 1000, blk: 111, ts: T0 + 5000, price: 8e-9 },
            ],
        });
        fbFeedTick(ops, tok, { wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 120, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamDust2Get');
    }
    // E. entry 含等（ts==entryMs 进入而非跳过）
    {
        const tok = '0xslamEq';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } }, 'slamEqArmRet');
        const feed = (o) => fbFeedTick(ops, tok, { price: 1e-8, priceUsd: 1e-8 * 745, ...o });
        feed({ wallet: 'wA', bnb: 0.1, tok: 1000, blk: 1, ts: T0 + 1000 });
        feed({ wallet: 'wB', bnb: 0.1, tok: 1000, blk: 2, ts: T0 + 1500 });
        feed({ wallet: 'wBig', type: 'sell', bnb: 0.9, tok: 1000, blk: 3, ts: T0 + 2000, price: 8e-9 });
        feed({ wallet: 'wMid', bnb: 0.1, tok: 1000, blk: 4, ts: T0 + 4000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 4000 }, 'slamEqGet');
        state(ops, tok, ['_slamRing'], 'slamEqRing');
    }
    // F. defer ≡ direct & defer 缺 price_accepted 差异
    {
        const tok = '0xslamdef';
        const feed = fullScenario(tok, { mode: 'defer', expectPrefix: 'slamDef', feedOpts: {} });
        // 对 defer 需要 apply tick 带 price_accepted:true；用自定义重做：先删掉不行的？改用下方显式构造
        // 注：fullScenario 的 awt 未传 price_accepted；因此本臂等价于「缺 price_accepted」场景。
        void feed;
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 5000 }, 'slamDefNoAccAt5');
    }
    // F2. 显式 price_accepted:true defer（手工构造）
    {
        const tok = '0xslamdef2';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        const dFeed = (o) => {
            const t = { price: 1e-8, priceUsd: 1e-8 * 745, ...o };
            ptDefer(ops, tok, t);
            awt(ops, tok, { ...t, price_accepted: true });
        };
        dFeed({ wallet: 'wPre1', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1000 });
        dFeed({ wallet: 'wPre2', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1100 });
        dFeed({ wallet: 'wPre3', bnb: 1.0, tok: 1000, blk: 101, ts: T0 + 2000 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: ENTRY, buySignalAt: ENTRY } }, 'slamDef2ArmRet');
        dFeed({ wallet: 'wSmall', bnb: 0.1, tok: 1000, blk: 110, ts: T0 + 4000, price: 1e-8 });
        dFeed({ wallet: 'wBig', type: 'sell', bnb: 0.9, tok: 1000, blk: 111, ts: T0 + 5000, price: 8e-9 });
        dFeed({ wallet: 'wMid', bnb: 0.3, tok: 1000, blk: 112, ts: T0 + 6999, price: 8.6e-9 });
        dFeed({ wallet: 'wMid2', bnb: 0.1, tok: 1000, blk: 113, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamDef2Hit');
        state(ops, tok, ['_slamRing'], 'slamDef2Ring');
    }
    // F3. defer price_accepted=false（与缺省同：p=null 不命中）
    {
        const tok = '0xslamdefF';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        const dFeed = (o) => {
            const t = { price: 1e-8, priceUsd: 1e-8 * 745, ...o };
            ptDefer(ops, tok, t);
            awt(ops, tok, { ...t, price_accepted: false });
        };
        dFeed({ wallet: 'wPre1', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1000 });
        dFeed({ wallet: 'wPre2', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1100 });
        dFeed({ wallet: 'wPre3', bnb: 1.0, tok: 1000, blk: 101, ts: T0 + 2000 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: ENTRY, buySignalAt: ENTRY } });
        dFeed({ wallet: 'wSmall', bnb: 0.1, tok: 1000, blk: 110, ts: T0 + 4000, price: 1e-8 });
        dFeed({ wallet: 'wBig', type: 'sell', bnb: 0.9, tok: 1000, blk: 111, ts: T0 + 5000, price: 8e-9 });
        dFeed({ wallet: 'wMid', bnb: 0.3, tok: 1000, blk: 112, ts: T0 + 6999, price: 8.6e-9 });
        dFeed({ wallet: 'wMid2', bnb: 0.1, tok: 1000, blk: 113, ts: T0 + 7000, price: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, 'slamDefFHit');
        state(ops, tok, ['_slamRing'], 'slamDefFRing');
    }
    // G. noteSlamEvent 边界（age 65000/65001 / createdAtMs=0 / firstTickAt fallback / ts 非有限 / bn·li null / wallet 小写 / bnb·p 边界 / ringMax 5000）
    {
        const tok = '0xslamage';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 64999, bn: 1, li: 1, isBuy: true, bnb: 0.1, wallet: '0xAbC', priceAcceptedBnb: 1e-8 }, 'noteAge1');
        call(ops, 'probeSlamRingMeta', { token: tok }, 'ageMeta1');
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 65000, bn: 2, li: 2, isBuy: true, bnb: 0.1, wallet: '0xAbC', priceAcceptedBnb: 1e-8 }, 'noteAge2');
        call(ops, 'probeSlamRingMeta', { token: tok }, 'ageMeta2');
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 65001, bn: 3, li: 3, isBuy: true, bnb: 0.1, wallet: '0xAbC', priceAcceptedBnb: 1e-8 }, 'noteAge3');
        call(ops, 'probeSlamRingMeta', { token: tok }, 'ageMeta3');
    }
    {
        const tok = '0xslamc0';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        patch(ops, tok, { createdAtMs: 0, firstTickAt: 500 });
        call(ops, 'noteSlamEvent', { token: tok, ts: 65000, bn: 1, li: 1, isBuy: true, bnb: 0.1, wallet: null, priceAcceptedBnb: null }, 'noteC0Keep');
        call(ops, 'probeSlamRingMeta', { token: tok }, 'c0MetaKeep');
        call(ops, 'noteSlamEvent', { token: tok, ts: 65001, bn: 2, li: 2, isBuy: true, bnb: 0.1, wallet: null, priceAcceptedBnb: null }, 'noteC0Clear');
        call(ops, 'probeSlamRingMeta', { token: tok }, 'c0MetaClear');
    }
    {
        const tok = '0xslamft';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        patch(ops, tok, { createdAtMs: null, firstTickAt: 1000 });
        call(ops, 'noteSlamEvent', { token: tok, ts: 66000, bn: 1, li: 1, isBuy: true, bnb: 0.1, wallet: 'W', priceAcceptedBnb: 0 }, 'noteFtKeep');
        state(ops, tok, ['_slamRing'], 'ftStateKeep');
        call(ops, 'noteSlamEvent', { token: tok, ts: 66000.5, bn: 2, li: 2, isBuy: true, bnb: 0.1, wallet: 'W', priceAcceptedBnb: 0 }, 'noteFtClear');
        call(ops, 'probeSlamRingMeta', { token: tok }, 'ftMetaClear');
    }
    {
        const tok = '0xslamtsnan';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'noteSlamEvent', { token: tok, ts: NaN, bn: 1, li: 1, isBuy: true, bnb: 0.1, wallet: 'w', priceAcceptedBnb: 1e-8 }, 'noteTsNaN');
        call(ops, 'noteSlamEvent', { token: tok, ts: Infinity, bn: 1, li: 1, isBuy: true, bnb: 0.1, wallet: 'w', priceAcceptedBnb: 1e-8 }, 'noteTsInf');
        call(ops, 'probeSlamRingMeta', { token: tok }, 'tsNaNMeta');
    }
    {
        const tok = '0xslamedges';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 1000, bn: null, li: null, isBuy: true, bnb: 0, wallet: '0xAbC', priceAcceptedBnb: 0 }, 'edge1');
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 1100, bn: 2, li: 3, isBuy: false, bnb: -0.5, wallet: null, priceAcceptedBnb: -1 }, 'edge2');
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 1200, bn: 123, li: null, isBuy: true, bnb: 0.1, wallet: 'W2', priceAcceptedBnb: NaN }, 'edge3');
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 1300, bn: 124, li: 7, isBuy: true, bnb: NaN, wallet: null, priceAcceptedBnb: 1e-8 }, 'edge4');
        state(ops, tok, ['_slamRing'], 'edgeRing');
    }
    {
        const tok = '0xslamringmax';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        const ring = [];
        for (let i = 0; i < 5000; i++) {
            ring.push({ ts: T0 + i, bn: 1, li: i + 1, buy: false, bnb: 0, w: null, p: null });
        }
        patch(ops, tok, { _slamRing: ring });
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 5000, bn: 2, li: 9999, isBuy: true, bnb: 0.1, wallet: 'new', priceAcceptedBnb: 1e-8 }, 'ringMaxNote');
        call(ops, 'probeSlamRingMeta', { token: tok }, 'ringMaxMeta');
    }
    {
        const tok = '0xslamlt2';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 1000, bn: 1, li: 1, isBuy: true, bnb: 0.1, wallet: 'w', priceAcceptedBnb: 1e-8 }, 'lt2Note');
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 5000 }, 'lt2Get');
        patch(ops, tok, { _slamRing: [] });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 5000 }, 'lt2EmptyGet');
    }

    return mkDef('fa-t4f-early-slam-001', {
        description: '早期单块砸盘无承接硬出口：ring 写入（age 65000/65001、createdAtMs=0、firstTickAt fallback、ts NaN/Inf、bn/li null、wallet 小写、bnb<=0/NaN、p<=0/NaN、5000 截断）；重放（A1–A12：观察 2000/1999、cover 0.5 严格、取消+新 slam、0.8/0.3/-15%/20/0.5 边界、入场前不追溯、entry 含等、dust 0.0009 vs 0.001）；as-of 只认最后事件；无仓命中真值；null-bn 经正常 processTick 两笔抛 TypeError 逐字文案；defer price_accepted:true ≡ direct / 缺标志 p=null 差异',
        ops,
        notes: '`slamNullBnThrow` 期望 $jsThrow TypeError 逐字（非 jsOnly，Rust 返回 Result<Option<SlamHit>, FaError>，FaError::JsTypeError name=TypeError/message 同文）；`0xslamdef` 为 defer 缺 price_accepted 臂（p=null → 不命中）；`0xslamdef2` 为显式 price_accepted:true 臂（命中字段与 direct 对等）。probeSlamRingMeta 为只读 state 元信息 probe（仅读 _slamRing，不改状态）。',
    });
}

// ───────────────────────── 10. fa-t4f-esb-001 ─────────────────────────

function esbWallets(vals, prefix = 'ws') {
    return vals.map((v, i) => [`${prefix}${i}`, v]);
}
const ESB_10 = () => esbWallets([0.0658, 0.0716, 0.0672, 0.0677, 0.0611, 0.0635, 0.0647, 0.0664, 0.0676, 0.0675]);
const ESB_NORM10 = () => esbWallets(Array(10).fill(0.06));

function esbFields(o) {
    const bn = o.bn !== undefined ? o.bn : 200;
    const wallets = o.wallets;
    const entry = {
        bn,
        ts: o.ts !== undefined ? o.ts : ENTRY + 20000,
        perW: new Map(wallets),
        qualCount: o.qualCount !== undefined ? o.qualCount : wallets.length,
    };
    const blocks = o.blocks || new Map([[bn, entry]]);
    return {
        _entrySmallSellBlocks: blocks,
        _entrySmallSellBundleCandidateBlocks: new Set(o.cands !== undefined ? o.cands : [bn]),
        _walletFirstBuyBlock: o.priorNull ? null : new Map(o.fbPairs || []),
    };
}

function esbSetup(ops, tok, fields, o = {}) {
    reg(ops, tok);
    if (o.patchPos) {
        seedPos(ops, tok, o.patchPos);
    } else {
        call(ops, 'setBuyState', {
            token: tok,
            buyState: {
                buyPriceBnb: 1e-8,
                buyTime: o.buyTime !== undefined ? o.buyTime : ENTRY,
                buySignalAt: o.buySignalAt !== undefined ? o.buySignalAt : ENTRY,
            },
        });
    }
    patch(ops, tok, fields);
}

function buildEsb001() {
    const ops = [];

    // B1 案源形状 + 舍入间隔
    {
        const tok = '0xesb1';
        esbSetup(ops, tok, esbFields({ ts: ENTRY + 20000, wallets: ESB_10(), fbPairs: [['ws0', 150]] }));
        build(ops, tok, ENTRY + 19999.9, 'esbBefore');
        build(ops, tok, ENTRY + 20000, 'esbAt0');
        build(ops, tok, ENTRY + 20005, 'esbDt5');
        build(ops, tok, ENTRY + 20010, 'esbDt10');
        build(ops, tok, ENTRY + 20015, 'esbDt15');
        build(ops, tok, ENTRY + 30000, 'esbDt10000');
        build(ops, tok, ENTRY + 50000, 'esbDt30000');
        build(ops, tok, ENTRY + 50005, 'esbDt30005');
        build(ops, tok, ENTRY + 50010, 'esbDt30010');
        build(ops, tok, ENTRY + 50015, 'esbDt30015');
        build(ops, tok, ENTRY + 20000.5, 'esbHalfMs');
        state(ops, tok, ['_positions'], 'esb1State');
    }
    // 锚边界 / 优先
    {
        const tok = '0xesbAnchorEq';
        esbSetup(ops, tok, esbFields({ ts: ENTRY, wallets: ESB_NORM10() }), { buyTime: ENTRY, buySignalAt: ENTRY });
        build(ops, tok, ENTRY, 'esbAnchorEqAt');
        build(ops, tok, ENTRY - 1, 'esbAnchorEqBefore');
    }
    {
        const tok = '0xesbBuySignalAt';
        esbSetup(ops, tok, esbFields({ ts: ENTRY + 1000, wallets: ESB_NORM10() }), { buyTime: ENTRY + 5000, buySignalAt: ENTRY });
        build(ops, tok, ENTRY + 6000, 'esbBuySignalAtBuild');
    }
    {
        const tok = '0xesbEventBeforeAnchor';
        esbSetup(ops, tok, esbFields({ ts: ENTRY - 1000, wallets: ESB_NORM10() }), { buyTime: ENTRY - 5000, buySignalAt: ENTRY });
        build(ops, tok, ENTRY + 6000, 'esbEventBeforeAnchorBuild');
    }
    // 钱包数 / 金额边界 / 候选 / qualCount
    {
        const tok = '0xesb9';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10().slice(0, 9) }));
        build(ops, tok, ENTRY + 20000, 'esb9Build');
    }
    {
        const tok = '0xesbBounds';
        esbSetup(ops, tok, esbFields({ wallets: esbWallets([0.015, 0.15, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06]) }));
        build(ops, tok, ENTRY + 20000, 'esbBoundsBuild');
    }
    {
        const tok = '0xesbHiTol';
        esbSetup(ops, tok, esbFields({ wallets: esbWallets([0.1500000005, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06]) }));
        build(ops, tok, ENTRY + 20000, 'esbHiTolBuild');
    }
    {
        const tok = '0xesbOut1';
        esbSetup(ops, tok, esbFields({ wallets: esbWallets([0.0149, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06]) }));
        build(ops, tok, ENTRY + 20000, 'esbOut1Build');
    }
    {
        const tok = '0xesbOut2';
        esbSetup(ops, tok, esbFields({ wallets: esbWallets([0.1501, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06, 0.06]) }));
        build(ops, tok, ENTRY + 20000, 'esbOut2Build');
    }
    {
        const tok = '0xesbQual';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10(), qualCount: 9 }));
        build(ops, tok, ENTRY + 20000, 'esbQualBuild');
    }
    {
        const tok = '0xesbRecount';
        esbSetup(ops, tok, esbFields({ wallets: ESB_10().slice(0, 9), qualCount: 10 }));
        build(ops, tok, ENTRY + 20000, 'esbRecountBuild');
    }
    // prior share
    {
        const tok = '0xesbPrior2';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10(), fbPairs: [['ws0', 150], ['ws1', 150]] }));
        build(ops, tok, ENTRY + 20000, 'esbPrior2Build');
    }
    {
        const tok = '0xesbPrior3';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10(), fbPairs: [['ws0', 150], ['ws1', 150], ['ws2', 150]] }));
        build(ops, tok, ENTRY + 20000, 'esbPrior3Build');
    }
    {
        const tok = '0xesbPriorAll';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10(), fbPairs: ESB_NORM10().map(([w]) => [w, 150]) }));
        build(ops, tok, ENTRY + 20000, 'esbPriorAllBuild');
    }
    {
        const tok = '0xesbFbEq';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10(), fbPairs: [['ws0', 200], ['ws1', 200]] }));
        build(ops, tok, ENTRY + 20000, 'esbFbEqBuild');
    }
    {
        const tok = '0xesbFbLate';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10(), fbPairs: [['ws0', 250], ['ws1', 250]] }));
        build(ops, tok, ENTRY + 20000, 'esbFbLateBuild');
    }
    {
        const tok = '0xesbFbNull';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10(), priorNull: true }));
        build(ops, tok, ENTRY + 20000, 'esbFbNullBuild');
    }
    // 候选/块表缺失 / ts NaN
    {
        const tok = '0xesbNoCand';
        const f = esbFields({ wallets: ESB_NORM10() });
        f._entrySmallSellBundleCandidateBlocks = new Set();
        esbSetup(ops, tok, f);
        build(ops, tok, ENTRY + 20000, 'esbNoCandBuild');
    }
    {
        const tok = '0xesbNoBlocks';
        const f = esbFields({ wallets: ESB_NORM10() });
        f._entrySmallSellBlocks = null;
        esbSetup(ops, tok, f);
        build(ops, tok, ENTRY + 20000, 'esbNoBlocksBuild');
    }
    {
        const tok = '0xesbNoEntry';
        const seen = {
            _entrySmallSellBlocks: new Map([[999, { bn: 999, ts: ENTRY + 20000, perW: new Map(ESB_NORM10()), qualCount: 10 }]]),
            _entrySmallSellBundleCandidateBlocks: new Set([200]),
            _walletFirstBuyBlock: new Map(),
        };
        esbSetup(ops, tok, seen);
        build(ops, tok, ENTRY + 20000, 'esbNoEntryBuild');
    }
    {
        const tok = '0xesbTsNaN';
        esbSetup(ops, tok, esbFields({ ts: NaN, wallets: ESB_NORM10() }));
        build(ops, tok, ENTRY + 20000, 'esbTsNaNBuild');
    }
    // 多次事件：latestTs / maxW
    {
        const tok = '0xesbMulti';
        const blocks = new Map([
            [200, { bn: 200, ts: ENTRY + 20000, perW: new Map(ESB_NORM10()), qualCount: 10 }],
            [201, { bn: 201, ts: ENTRY + 30000, perW: new Map(esbWallets(Array(11).fill(0.06), 'w11_')), qualCount: 11 }],
            [202, { bn: 202, ts: ENTRY + 40000, perW: new Map(esbWallets(Array(10).fill(0.06), 'w22_')), qualCount: 10 }],
            [203, { bn: 203, ts: ENTRY + 42000, perW: new Map(esbWallets(Array(10).fill(0.06), 'w33_')), qualCount: 10 }],
        ]);
        const fb = new Map([['w22_0', 150], ['w22_1', 150], ['w22_2', 150]]);
        esbSetup(ops, tok, {
            _entrySmallSellBlocks: blocks,
            _entrySmallSellBundleCandidateBlocks: new Set([200, 201, 202, 203]),
            _walletFirstBuyBlock: fb,
        });
        build(ops, tok, ENTRY + 35000, 'esbMulti35');
        build(ops, tok, ENTRY + 45000, 'esbMulti45');
    }
    // 锚缺失
    {
        const tok = '0xesbNullAnchor';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10() }), { patchPos: { buyPriceBnb: 1e-8 } });
        build(ops, tok, ENTRY + 20000, 'esbNullAnchorBuild');
    }
    // 真实 T4e tracker 路径（端到端）
    {
        const tok = '0xesbreal';
        reg(ops, tok);
        pt(ops, tok, { wallet: 'w0', bnb: 0.1, tok: 1000, blk: 50, ts: T0 + 1000, price: 1e-8 });
        pt(ops, tok, { wallet: 'wEntry', bnb: 0.1, tok: 1000, blk: 100, ts: ENTRY, price: 1e-8 });
        pt(ops, tok, { wallet: 'wPeak', bnb: 0.1, tok: 1000, blk: 101, ts: ENTRY + 5000, price: 1.2e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyPriceUsd: 5e-6, buyTime: ENTRY, buySignalAt: ENTRY } });
        pt(ops, tok, { wallet: 'wPrior', bnb: 0.1, tok: 1000, blk: 150, ts: ENTRY + 10000, price: 1e-8 });
        const amounts = [0.0658, 0.0716, 0.0672, 0.0677, 0.0611, 0.0635, 0.0647, 0.0664, 0.0676, 0.0675];
        amounts.forEach((a, i) => pt(ops, tok, {
            wallet: `wS${i}`, type: 'sell', bnb: a, tok: 1000, blk: 200, ts: ENTRY + 20000, price: 1.1e-8,
        }));
        build(ops, tok, ENTRY + 20000, 'esbRealAt0');
        build(ops, tok, ENTRY + 25000, 'esbRealAt5');
        state(ops, tok, ['_positions'], 'esbRealState');
    }
    // clearBuyState → 无仓默认
    {
        const tok = '0xesbClear';
        esbSetup(ops, tok, esbFields({ wallets: ESB_NORM10() }));
        call(ops, 'clearBuyState', { token: tok });
        build(ops, tok, ENTRY + 20000, 'esbClearBuild');
    }

    return mkDef('fa-t4f-esb-001', {
        description: '买入后小额捆绑砸盘 reader `_entrySmallSellBundleFactors`：10/9 钱包、[0.015,0.15+1e-9] 边界、qualCount<10/q 重数、priorShare 2/10 vs 3/10 vs 10/10、fb===bn 算前买 / fb>bn 后块买入不算 / fb 缺失、锚 buySignalAt 优先/buyTime/缺失、e.ts ∈[anchor,now] 两端闭与 now 外/NaN、多次事件 latestTs/maxW、toFixed(2) 舍入（0.005→0.01、30.015→30.02）、候选/块表缺失、真实 T4e tracker 端到端',
        ops,
        notes: 'reader 独立用 patch 种 T4e 三字段（`_entrySmallSellBlocks/_entrySmallSellBundleCandidateBlocks/_walletFirstBuyBlock`）；`0xesbreal` 另经真实 processTick 走 T4e tracker 写点端到端。',
    });
}

// ───────────────────────── 11. fa-t4f-burst-001 ─────────────────────────

function buildBurst001() {
    const ops = [];
    const BASE = T0 + 100000;
    const rows = (arr) => arr.map(([dms, side, w, bnb]) => ({ ms: BASE + dms, side, w, bnb }));

    // A. 577c 端到端（ring/arm/view/cfg 归一）
    {
        const tok = '0xburst1';
        reg(ops, tok);
        call(ops, 'setBurstCrewRingEnabled', { value: true });
        const tk = (dms, side, w, bnb, blk) => pt(ops, tok, { wallet: w, type: side, bnb, tok: 1000, blk, ts: BASE + dms, price: 1e-8 });
        tk(-90000, 'sell', 'w_early', 0.288, 1);
        tk(-1000, 'buy', 'w_c1', 0.1485, 2);
        tk(-1000, 'buy', 'w_c2', 0.1485, 3);
        tk(-500, 'buy', 'w_b1', 0.10, 4);
        tk(-500, 'buy', 'w_b2', 0.15, 5);
        tk(-500, 'buy', 'w_b3', 0.0594, 6);
        tk(-500, 'buy', 'w_b4', 0.13, 7);
        tk(1000, 'buy', 'w_top', 0.177, 8);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 6.9e-9, buyTime: BASE, buySignalAt: BASE } });
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: [] }, 'burst1ArmRet');
        tk(4000, 'sell', 'w_top', 0.17, 9);
        tk(5000, 'buy', 'w_late', 0.069, 10);
        state(ops, tok, ['_bcRing', '_bcArm'], 'burst1State');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst1View');
        call(ops, 'getBurstCooldownView', { token: tok, cfg: {} }, 'burst1ViewEmptyCfg');
        call(ops, 'getBurstCooldownView', { token: tok, cfg: null }, 'burst1ViewNullCfg');
        call(ops, 'getBurstCooldownView', { token: tok, cfg: { check1Sec: 0, check2Sec: 0 } }, 'burst1ViewZeroCfg');
        call(ops, 'getBurstCooldownView', { token: tok, cfg: { check1Sec: 5, check2Sec: 10 } }, 'burst1ViewCustomCfg');
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst1Meta');
    }
    // B. ownWallets 归一/大小写 quirk/覆盖/clear
    {
        const tok = '0xburst2';
        reg(ops, tok);
        call(ops, 'setBurstCrewRingEnabled', { value: true });
        pt(ops, tok, { wallet: 'w_crew', type: 'buy', bnb: 0.5, tok: 1000, blk: 1, ts: BASE - 1000, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 5e-9, buyTime: BASE, buySignalAt: BASE } });
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: ['0xABC', '', '0xabc'] }, 'burst2ArmRet');
        state(ops, tok, ['_bcArm'], 'burst2ArmState');
        pt(ops, tok, { wallet: '0xABC', type: 'buy', bnb: 0.2, tok: 1000, blk: 2, ts: BASE + 10000, price: 1e-8 });
        pt(ops, tok, { wallet: '0xabc', type: 'buy', bnb: 0.2, tok: 1000, blk: 3, ts: BASE + 11000, price: 1e-8 });
        state(ops, tok, ['_bcRing'], 'burst2RingState');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst2ViewCaseQuirk');
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE + 1000, ownWallets: ['0xDef'] }, 'burst2ArmOverwriteRet');
        state(ops, tok, ['_bcArm'], 'burst2ArmOverwriteState');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst2ViewOverwrite');
        call(ops, 'clearBurstCooldown', { token: tok }, 'burst2ClearRet');
        state(ops, tok, ['_bcArm'], 'burst2ClearedState');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst2ClearedView');
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst2ClearedMeta');
        call(ops, 'clearBurstCooldown', { token: tok }, 'burst2ClearAgainRet');
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: [] }, 'burst2ArmAgainRet');
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: NaN, ownWallets: [] }, 'burst2ArmNaN');
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: Infinity, ownWallets: [] }, 'burst2ArmInf');
        call(ops, 'armBurstCooldown', { token: '0xunknown', t0Ms: BASE, ownWallets: [] }, 'burst2ArmNoState');
    }
    // C. ring enabled strict true（隔离新实例：jsOnly 非 bool 调用被 Rust 跳过时默认 false 与 JS 结果一致）
    {
        const tok = '0xburst3';
        newFa(ops, 'ringstrict1', cfg(), T0);
        ops.push({ op: 'useInstance', instance: 'ringstrict1' });
        ops.push({ op: 'registerToken', token: tok, instance: 'ringstrict1', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' } });
        call(ops, 'setBurstCrewRingEnabled', { value: 1 }, 'burst3En1Ret', 'ringstrict1');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 1, ts: BASE, price: 1e-8 }, 'ringstrict1');
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst3MetaEn1', 'ringstrict1');
        call(ops, 'setBurstCrewRingEnabled', { value: true }, 'burst3EnTrueRet', 'ringstrict1');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 2, ts: BASE + 1, price: 1e-8 }, 'ringstrict1');
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst3MetaEnTrue', 'ringstrict1');

        newFa(ops, 'ringstrict2', cfg(), T0);
        ops.push({ op: 'useInstance', instance: 'ringstrict2' });
        ops.push({ op: 'registerToken', token: tok, instance: 'ringstrict2', info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' } });
        call(ops, 'setBurstCrewRingEnabled', { value: 'true' }, 'burst3EnStrRet', 'ringstrict2');
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 1, ts: BASE, price: 1e-8 }, 'ringstrict2');
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst3MetaEnStr', 'ringstrict2');
        ops.push({ op: 'useInstance', instance: 'default' });
    }
    // D. ring push 字段（w 原始/可 null、bnb 0/负、side）
    {
        const tok = '0xburst4';
        reg(ops, tok);
        pt(ops, tok, { wallet: null, type: 'buy', bnb: 0, tok: 0, blk: 1, ts: BASE, price: 1e-8 });
        pt(ops, tok, { wallet: null, type: 'sell', bnb: 0.5, tok: 0, blk: 2, ts: BASE + 1, price: 1e-8 });
        pt(ops, tok, { wallet: '0xLow', type: 'sell', bnb: -0.05, tok: 0, blk: 3, ts: BASE + 2, price: 1e-8 });
        pt(ops, tok, { wallet: '0xUp', type: 'buy', bnb: 0.25, tok: 0, blk: 4, ts: BASE + 3, price: 1e-8 });
        state(ops, tok, ['_bcRing'], 'burst4Ring');
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst4Meta');
    }
    // E. ring 2000 FIFO 截断
    {
        const tok = '0xburst5';
        reg(ops, tok);
        const ring = [];
        for (let i = 0; i < 2000; i++) ring.push({ ms: T0 + i, side: 'buy', w: 'w' + i, bnb: 0.001 });
        patch(ops, tok, { _bcRing: ring });
        pt(ops, tok, { wallet: 'w_new', bnb: 0.5, tok: 1000, blk: 1, ts: BASE, price: 1e-8 });
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst5Meta');
    }
    // F. defer 两段喂食：ring 挂 wallet 段（sender 真值）
    {
        const tok = '0xburst6';
        reg(ops, tok);
        const tickT = tickOf(tok, { wallet: 'w_real', trader_address: 'agg_router', sender_address: null, bnb: 0.4, tok: 1000, blk: 1, ts: BASE - 1000, price: 1e-8 });
        call(ops, 'processTick', { tick: tickT, opts: { emitFactors: false, deferWallet: true } });
        const tickA = tickOf(tok, { wallet: 'w_real', trader_address: 'agg_router', bnb: 0.4, tok: 1000, blk: 1, ts: BASE - 1000, price: 1e-8 });
        call(ops, 'applyWalletTick', { tick: tickA, opts: { emitFactors: false } });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 5e-9, buyTime: BASE, buySignalAt: BASE } });
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: [] }, 'burst6ArmRet');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst6View');
        state(ops, tok, ['_bcRing'], 'burst6Ring');
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst6Meta');
    }
    // G. clearBuyState 全清 arm / clearBurstCooldown 不清 ring / 幂等
    {
        const tok = '0xburst7';
        reg(ops, tok);
        pt(ops, tok, { wallet: 'w_crew', bnb: 0.5, tok: 1000, blk: 1, ts: BASE - 1000, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 5e-9, buyTime: BASE, buySignalAt: BASE } });
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: [] }, 'burst7ArmRet');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst7ViewBefore');
        call(ops, 'clearBuyState', { token: tok }, 'burst7ClearRet');
        state(ops, tok, ['_bcArm', '_bcRing'], 'burst7StateAfterClear');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst7ViewAfterClear');
        call(ops, 'probeBcRingMeta', { token: tok }, 'burst7MetaAfterClear');
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: [] }, 'burst7ArmAgainRet');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst7ViewRearm');
        call(ops, 'clearBurstCooldown', { token: tok }, 'burst7ClearBurstRet');
        state(ops, tok, ['_bcArm', '_bcRing'], 'burst7StateAfterClearBurst');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst7ViewAfterClearBurst');
    }
    // H. T199c 平手破除（patch ring）
    {
        const tok = '0xburst8';
        reg(ops, tok);
        const B = (dms, w, bnb) => [dms, 'buy', w, bnb];
        const S = (dms, w, bnb) => [dms, 'sell', w, bnb];
        patch(ops, tok, {
            _bcRing: rows([
                S(-47000, 'w_old1', 0.1185), S(-47000, 'w_old2', 0.1321),
                B(-42000, 'w_old1', 0.0494), B(-42000, 'w_old2', 0.0494),
                B(-38000, 'w_old1', 0.0247), B(-38000, 'w_old2', 0.0247),
                B(-1000, 'w_c1', 0.0988), B(-1000, 'w_c2', 0.0989),
                B(0, 'w_c3', 0.1292), B(0, 'w_c4', 0.0890),
            ]),
        });
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: [] });
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst8View');
    }
    // I. 窗口边界 / 4 位舍入 / lastAbs
    {
        const tok = '0xburst9';
        reg(ops, tok);
        const B = (dms, w, bnb) => [dms, 'buy', w, bnb];
        const S = (dms, w, bnb) => [dms, 'sell', w, bnb];
        patch(ops, tok, {
            _bcRing: rows([
                B(-60001, 'w7', 0.5),
                S(-1, 'w_old', 0.3),
                S(1000, 'w5', 0.5),
                B(2000, null, 0.2),
                B(14999, 'w1', 0.12345),
                B(15000, 'w2', 0.23456),
                B(29999, 'w3', 0.34567),
                B(30000, 'w4', 0.1),
            ]),
        });
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: [] });
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst9View');
    }
    // J. own 集合大小写 quirk（ring raw vs own lower，仅 crewSet 收录时排除）
    {
        const tok = '0xburst10';
        reg(ops, tok);
        patch(ops, tok, {
            _bcRing: rows([
                [10000, 'buy', '0xabc', 0.1],
                [12000, 'buy', '0xAbC', 0.2],
            ]),
        });
        call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: ['0xABC'] });
        state(ops, tok, ['_bcArm'], 'burst10Arm');
        call(ops, 'getBurstCooldownView', { token: tok }, 'burst10View');
    }
    // K. lookback 60000 含 / 60001 不含
    {
        for (const [tok, oldDms, id] of [['0xburst11', -60000, 'burst11'], ['0xburst12', -60001, 'burst12']]) {
            reg(ops, tok);
            patch(ops, tok, {
                _bcRing: [
                    { ms: BASE + oldDms, side: 'buy', w: 'w_old', bnb: 0.3 },
                    { ms: BASE + 10000, side: 'buy', w: 'w_after', bnb: 0.1 },
                ],
            });
            call(ops, 'armBurstCooldown', { token: tok, t0Ms: BASE, ownWallets: [] });
            call(ops, 'getBurstCooldownView', { token: tok }, `${id}View`);
        }
    }

    return mkDef('fa-t4f-burst-001', {
        description: 'burst 承接冷盘 FA 接线：ring 开关严格 true/关闭不记录、push 字段（w raw/null、side、bnb 0/负）、5000? 2000 FIFO 截断；arm ownWallets 小写/去重/空串过滤/覆盖写/NaN·Inf/无 state false；view 577c 夹具 crewSize=7/w1Bnb=0.069、cfg 部分/空/null/0 归一、T199c 平手破除、窗口边界与 4 位舍入、own 大小写 quirk；defer 两段 ring 挂 wallet 段；clearBuyState 全清 arm、clearBurstCooldown 不清 ring/幂等；`_bcRing` 初始 $jsUndefined vs 清后 null',
        ops,
        notes: 'ring 上限 `BURST_CREW_RING_MAX=2000`（spec §8）；`0xburst1` 与 `0xburst8`/`0xburst9` 用 patch ring 精确构造边界；`probeBcRingMeta` 只读 `_bcRing` 元信息（首末行+长度）。jsOnly：`burst3En1Ret`（setBurstCrewRingEnabled(1)）与 `burst3EnStrRet`（setBurstCrewRingEnabled("true")）——typed API 取 bool，JS `v === true` 严格；两者在隔离新实例上执行（默认 false），Rust 跳过时结果与 JS 一致（均未启用）。',
        jsOnlyExpectIds: ['burst3En1Ret', 'burst3EnStrRet'],
    });
}

// ───────────────────────── 12. fa-t4f-defer-order-001 ─────────────────────────

function buildDeferOrder001() {
    const ops = [];

    // A. direct vs defer：highestHolderCountSinceLastBuy 路径差
    {
        const tokD = '0xdefd';
        reg(ops, tokD);
        pt(ops, tokD, { wallet: 'w0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000 });
        call(ops, 'setBuyState', { token: tokD, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000, buySignalAt: T0 + 2000 } });
        pt(ops, tokD, { wallet: 'w1', bnb: 0.1, tok: 1e7, blk: 101, ts: T0 + 3000 });
        build(ops, tokD, T0 + 4000, 'defdBuild');
        state(ops, tokD, ['_positions', 'holderCount'], 'defdState');

        const tokE = '0xdefe';
        reg(ops, tokE);
        ptDefer(ops, tokE, { wallet: 'w0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000 });
        awt(ops, tokE, { wallet: 'w0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 1000 });
        call(ops, 'setBuyState', { token: tokE, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 2000, buySignalAt: T0 + 2000 } });
        ptDefer(ops, tokE, { wallet: 'w1', bnb: 0.1, tok: 1e7, blk: 101, ts: T0 + 3000 });
        build(ops, tokE, T0 + 3500, 'defePriceOnly');
        state(ops, tokE, ['_positions', 'holderCount'], 'defePriceOnlyState');
        awt(ops, tokE, { wallet: 'w1', bnb: 0.1, tok: 1e7, blk: 101, ts: T0 + 3000 });
        build(ops, tokE, T0 + 4000, 'defeAfterApply');
        state(ops, tokE, ['_positions', 'holderCount'], 'defeAfterApplyState');
        pt(ops, tokE, { wallet: 'w2', bnb: 0.1, tok: 1e7, blk: 102, ts: T0 + 5000 });
        build(ops, tokE, T0 + 6000, 'defeNextAccepted');
        state(ops, tokE, ['_positions', 'holderCount'], 'defeNextAcceptedState');
    }

    // B. slam：direct vs defer(price_accepted:true) ≡ vs defer(缺标志) 差异
    {
        function slamRun(prefix, mode) {
            const tok = `0xdefs_${prefix}`;
            reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
            const feed = (o) => {
                const t = { price: 1e-8, priceUsd: 1e-8 * 745, ...o };
                if (mode === 'deferAcc') {
                    ptDefer(ops, tok, t);
                    awt(ops, tok, { ...t, price_accepted: true });
                } else if (mode === 'deferNoAcc') {
                    ptDefer(ops, tok, t);
                    awt(ops, tok, { ...t });
                } else {
                    pt(ops, tok, t);
                }
            };
            feed({ wallet: 'wPre1', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1000 });
            feed({ wallet: 'wPre2', bnb: 0.5, tok: 1000, blk: 100, ts: T0 + 1100 });
            feed({ wallet: 'wPre3', bnb: 1.0, tok: 1000, blk: 101, ts: T0 + 2000 });
            const ENTRY2 = T0 + 3000;
            call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: ENTRY2, buySignalAt: ENTRY2 } });
            feed({ wallet: 'wSmall', bnb: 0.1, tok: 1000, blk: 110, ts: T0 + 4000 });
            feed({ wallet: 'wBig', type: 'sell', bnb: 0.9, tok: 1000, blk: 111, ts: T0 + 5000, price: 8e-9 });
            feed({ wallet: 'wMid', bnb: 0.3, tok: 1000, blk: 112, ts: T0 + 6999, price: 8.6e-9 });
            feed({ wallet: 'wMid2', bnb: 0.1, tok: 1000, blk: 113, ts: T0 + 7000, price: 8.6e-9 });
            call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 7000 }, `defs_${prefix}Hit`);
            state(ops, tok, ['_slamRing'], `defs_${prefix}Ring`);
        }
        slamRun('direct', 'direct');
        slamRun('deferAcc', 'deferAcc');
        slamRun('deferNoAcc', 'deferNoAcc');
    }

    // C. rtWave defer ≡ direct（同块分组）
    for (const [tok, mode] of [['0xrtdir', 'direct'], ['0xrtdef', 'defer']]) {
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000, buySignalAt: T0 + 1000 } });
        const bt = { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1200, vt: T0 + 1200, price: 1e-8 };
        const st = { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 1400, vt: T0 + 1400, price: 1e-8 };
        if (mode === 'direct') { pt(ops, tok, bt); pt(ops, tok, st); }
        else {
            ptDefer(ops, tok, bt); awt(ops, tok, { ...bt, price_accepted: true });
            ptDefer(ops, tok, st); awt(ops, tok, { ...st, price_accepted: true });
        }
        call(ops, 'getPostFillRtWaveStats', { token: tok }, `rt_${mode}Stats`);
        state(ops, tok, ['_positions'], `rt_${mode}State`);
    }

    // C2. defer 乱序 apply（逆序回推）
    {
        const tok = '0xdefu';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 500, buySignalAt: T0 + 500 } });
        const ticks = [
            { wallet: 'wu1', bnb: 0.1, tok: 1000, blk: 100, ts: T0 + 1000, price: 1e-8 },
            { wallet: 'wu2', bnb: 0.2, tok: 1000, blk: 101, ts: T0 + 2000, price: 1e-8 },
            { wallet: 'wu3', bnb: 0.3, tok: 1000, blk: 102, ts: T0 + 3000, price: 1e-8 },
        ];
        const full = ticks.map((o) => tickOf(tok, o));
        for (const t of full) {
            call(ops, 'processTick', { tick: { ...t, sender_address: null }, opts: { emitFactors: false, deferWallet: true } });
        }
        for (const t of full.slice().reverse()) {
            call(ops, 'applyWalletTick', { tick: { ...t, price_accepted: true }, opts: { emitFactors: false } });
        }
        build(ops, tok, T0 + 4000, 'defuBuild');
        state(ops, tok, ['_positions', 'holderCount'], 'defuState');
    }

    // D. events 两段形状（直接 1 + defer 2 = 3 事件）
    {
        const tok = '0xevt';
        reg(ops, tok);
        pt(ops, tok, { wallet: 'w0', bnb: 0.1, tok: 1000, blk: 1, ts: T0 + 1000, price: 1e-8 }, undefined, { emitFactors: true });
        ptDefer(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 2, ts: T0 + 2000, price: 1e-8 }, undefined, { emitFactors: true });
        awt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 2, ts: T0 + 2000, price: 1e-8 }, undefined, { emitFactors: true });
    }

    return mkDef('fa-t4f-defer-order-001', {
        description: '两阶段 defer vs direct：highestHolderCountSinceLastBuy 路径差（direct 价格段见当前 holderCount；defer 价格段见旧值且 apply 不回补直到下一 accepted tick）；slam direct ≡ defer(price_accepted:true)，defer 缺 price_accepted 时 p=null；rtWave 同块分组直推≡defer；events 两段形状（processTick direct 1 条 + defer price/wallet 各 1 条）',
        ops,
        eventsExpectCount: 3,
        notes: 'events tick 投影沿用 T4a/T4e 8 字段（不含 vt）；`defs_deferNoAcc` 为 defer 缺 price_accepted 臂（逐臂录制结果，不写「直推≡defer」断言）。',
    });
}

// ───────────────────────── 13. fa-t4f-errors-001 ─────────────────────────

function buildErrors001() {
    const ops = [];
    const UNK = '0xmissing';

    // A. 无 state getters / 写 API no-op
    call(ops, 'buildFactorMap', { token: UNK, now: T0 + 1000 }, 'errBuild');
    call(ops, 'getHolderFactors', { token: UNK, now: T0 + 1000 }, 'errHolder');
    call(ops, 'getOpenPositions', { token: UNK }, 'errOpen');
    call(ops, 'getEntryPremise', { token: UNK }, 'errPremise');
    call(ops, 'getFirstBlockBuyerExit', { token: UNK }, 'errFbGet');
    call(ops, 'clearFirstBlockBuyerExit', { token: UNK }, 'errFbClear');
    call(ops, 'getPostFillBuyStats', { token: UNK }, 'errPostBuy');
    call(ops, 'getPostFillWashStats', { token: UNK }, 'errPostWash');
    call(ops, 'getPostFillRtWaveStats', { token: UNK }, 'errPostRt0');
    call(ops, 'getPostFillRtWaveStats', { token: UNK, nowMs: null }, 'errPostRtNull');
    call(ops, 'getPostFillRtWaveStats', { token: UNK, nowMs: NaN }, 'errPostRtNaN');
    call(ops, 'getSlamNoCoverExit', { token: UNK, nowMs: T0 }, 'errSlam');
    call(ops, 'getBurstCooldownView', { token: UNK }, 'errBurstView');
    call(ops, 'armBurstCooldown', { token: UNK, t0Ms: T0, ownWallets: [] }, 'errArm');
    call(ops, 'setEntryPremise', { token: UNK, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 1 } }, 'errSetPremise');
    call(ops, 'markEntryPremiseFailed', { token: UNK }, 'errMarkFailed');
    call(ops, 'markEntryPremiseChecking', { token: UNK }, 'errMarkChecking');
    call(ops, 'releaseEntryPremiseChecking', { token: UNK }, 'errReleaseChecking');
    call(ops, 'confirmEntryPremise', { token: UNK, atMs: T0 }, 'errConfirm');
    call(ops, 'revertEntryAnchors', { token: UNK }, 'errRevert');
    call(ops, 'setBuyState', { token: UNK, buyState: null }, 'errSetBuyNoState');
    call(ops, 'clearBuyState', { token: UNK }, 'errClearBuy');

    // B. 有 state 的 setBuyState(null/undefined/missing) TypeError 逐字 + {} 合法
    {
        const tok = '0xerrstate';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: null }, 'setBuyNullThrow');
        call(ops, 'setBuyState', { token: tok, buyState: undefined }, 'setBuyUndefThrow');
        call(ops, 'setBuyState', { token: tok }, 'setBuyMissingThrow');
        state(ops, tok, ['_positions'], 'errAfterThrowsState');
        call(ops, 'setBuyState', { token: tok, buyState: {}, now: T0 + 5000 }, 'setBuyEmptyRet');
        state(ops, tok, ['_positions'], 'errEmptyState');
        build(ops, tok, T0 + 5000, 'errEmptyBuild');
    }
    // C. applyWalletTick 无 state 抛错（T4a 复用）
    {
        const tick = tickOf(UNK, { wallet: 'w', bnb: 0.1, tok: 1000, blk: 1, ts: T0 + 1000 });
        call(ops, 'applyWalletTick', { tick, opts: { emitFactors: false } }, 'applyNoStateThrow');
    }
    // D. getSlamNoCoverExit ring<2
    {
        const tok = '0xerrslam';
        reg(ops, tok);
        patch(ops, tok, { _slamRing: [] });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 }, 'errSlamRing0');
        patch(ops, tok, { _slamRing: [{ ts: T0 + 1000, bn: 1, li: 1, buy: true, bnb: 0.1, w: 'w', p: 1e-8 }] });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 }, 'errSlamRing1');
    }
    // E. getPostFillRtWaveStats nowMs 三态（含字符串 jsOnly）
    {
        const tok = '0xerrrt';
        reg(ops, tok);
        seedPos(ops, tok, { buyTime: T0 + 1000, buySignalAt: T0 + 1000, buyPriceBnb: 1e-8, _pwRtWaveMax: 3 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'errRtOmitted');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: undefined }, 'errRtUndef');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: null }, 'errRtNull');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: NaN }, 'errRtNaN');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: Infinity }, 'errRtInf');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: -Infinity }, 'errRtNegInf');
        call(ops, 'getPostFillRtWaveStats', { token: tok, nowMs: '1000' }, 'errRtStringNow');
    }
    // F. getEntryPremise 副本隔离
    {
        const tok = '0xerrcopy';
        reg(ops, tok);
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 } });
        call(ops, 'probeEntryPremiseCopy', { token: tok }, 'errPremiseCopyProbe');
    }
    // G. jsOnly 合成输入（typed API 不可表达；独立 token，无后续影响）
    {
        const tok = '0xerrjs1';
        reg(ops, tok);
        call(ops, 'markEntryActivity', { token: tok, asOfMs: '123' }, 'errActStr');
        call(ops, 'markEntryActivity', { token: tok, asOfMs: null }, 'errActNull');
        call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: 'yes' }, 'errWeakStr');
        call(ops, 'markLastExitWeakZhuang', { token: tok, hit: 'yes' }, 'errExitWeakStr');
        call(ops, 'markLastExitKind', { token: tok, kind: 'stall', atMs: '123' }, 'errExitKindAtStr');
        call(ops, 'markLastExitKind', { token: tok, kind: 'bad', atMs: T0 }, 'errExitKindBad');
        call(ops, 'setBuyState', { token: tok, buyState: 5 }, 'errSetBuyPrimitive');
        call(ops, 'setEntryPremise', { token: tok, premise: 'mm' }, 'errPremiseStr');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: '123' }, 'errConfirmStr');
    }

    return mkDef('fa-t4f-errors-001', {
        description: '错误/空值契约：无 state getters null/[] 与写 API no-op；有 state `setBuyState(null/undefined/missing)` TypeError 逐字 `$jsThrow` + 无 state `setBuyState(null)` 不抛；`setBuyState({})` 合法（buyTime=now）；applyWalletTick 无 state 抛错（T4a）；getSlamNoCoverExit ring<2；getPostFillRtWaveStats nowMs 省略/undefined/null/NaN/±Inf；getEntryPremise 副本隔离；jsOnly 清单（非 bool/非字符串 token 等）',
        ops,
        notes: '`setBuyNullThrow`/`setBuyUndefThrow`/`setBuyMissingThrow` 严格复刻（非 jsOnly）：Value 适配层返回 FaError::JsTypeError 同文案；`applyNoStateThrow` 复用 T4a 错误。jsOnly：`errActStr`/`errActNull`（typed as_of_ms f64）、`errWeakStr`（typed bool）、`errExitWeakStr`（typed bool）、`errExitKindAtStr`（typed Option<TimeMs>）、`errSetBuyPrimitive`（typed &BuyState）、`errPremiseStr`（typed PremiseArg）、`errConfirmStr`（typed Option<TimeMs>）、`errRtStringNow`（typed JsOptF64）。tick 字符串 bn/li/timestamp 强转为 typed tick 不可表达，本 fixture 不录 op（见 spec §12 Q4/Q7）。',
        jsOnlyExpectIds: ['errActStr', 'errActNull', 'errWeakStr', 'errExitWeakStr', 'errExitKindAtStr',
            'errSetBuyPrimitive', 'errPremiseStr', 'errConfirmStr', 'errRtStringNow'],
    });
}

// ───────────────────────── 14. fa-t4f-fractional-time-001 ─────────────────────────

function buildFractionalTime001() {
    const ops = [];

    // A. 小数 buyTime/buySignalAt/now + _nbAnchorMs 整秒边界
    {
        const tok = '0xfrac';
        reg(ops, tok);
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 1, ts: T0 + 1000.5, price: 1e-8, priceUsd: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000.5, buySignalAt: T0 + 1000.5 } }, 'fracSetRet');
        state(ops, tok, ['_positions'], 'fracState');
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 2, ts: T0 + 1999.5 });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 3, ts: T0 + 2000 });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 4, ts: T0 + 2000.5 });
        call(ops, 'getPostFillBuyStats', { token: tok }, 'fracPostBuy');
        state(ops, tok, ['_positions'], 'fracPostState');
        call(ops, 'getHolderFactors', { token: tok, now: T0 + 62000.5 }, 'fracHolder');
        call(ops, 'getOpenPositions', { token: tok, now: T0 + 62000.5 }, 'fracOpen');
        build(ops, tok, T0 + 62000.5, 'fracBuild');
    }
    // B. 小数 mcap40 ts
    {
        const tok = '0xfracm40';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000.5, buySignalAt: T0 + 1000.5 } });
        pt(ops, tok, { wallet: null, bnb: 0.1, tok: 0, blk: 2, ts: T0 + 61000.5, price: 4e-8, priceUsd: 4e-8 });
        build(ops, tok, T0 + 62000, 'fracM40Build');
        state(ops, tok, ['_positions'], 'fracM40State');
    }
    // C. slam 小数 ts（noteSlamEvent）
    {
        const tok = '0xslamfrac';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000.5, buySignalAt: T0 + 1000.5 } });
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 900.5, bn: 1, li: 1, isBuy: true, bnb: 0.5, wallet: 'wPre', priceAcceptedBnb: 1e-8 });
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 1100.5, bn: 2, li: 1, isBuy: true, bnb: 0.1, wallet: 'wA', priceAcceptedBnb: 1e-8 });
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 1500.5, bn: 3, li: 1, isBuy: false, bnb: 0.9, wallet: 'wBig', priceAcceptedBnb: 8e-9 });
        state(ops, tok, ['_slamRing'], 'slamFracRing');
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 3500.5 }, 'slamFracMid');
        call(ops, 'noteSlamEvent', { token: tok, ts: T0 + 3500.5, bn: 4, li: 1, isBuy: true, bnb: 0.1, wallet: 'wMid', priceAcceptedBnb: 8.6e-9 });
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: T0 + 3500.5 }, 'slamFracHit');
    }
    // D. rtWave vt/timestamp 小数与窗边界
    {
        const tok = '0xrtfrac';
        reg(ops, tok);
        pt(ops, tok, { wallet: 'w0', bnb: 0.1, tok: 1e7, blk: 100, ts: T0 + 500, price: 1e-8 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000.5, buySignalAt: T0 + 1000.5 } });
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1000.5, vt: T0 + 1000.5, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 12000.5, vt: T0 + 3000.5, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 3, ts: T0 + 11000.5, vt: T0 + 11000.5, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 4, ts: T0 + 11000.6, vt: T0 + 11000.6, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtFracStats');
        state(ops, tok, ['_positions'], 'rtFracState');
    }
    {
        const tok = '0xrtfrac2';
        reg(ops, tok);
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 1000.5, buySignalAt: T0 + 1000.5 } });
        pt(ops, tok, { wallet: 'w1', bnb: 0.1, tok: 1000, blk: 300, li: 1, ts: T0 + 1000.5, vt: T0 + 1000.5, price: 1e-8 });
        pt(ops, tok, { wallet: 'w1', type: 'sell', bnb: 0.1, tok: 1000, blk: 300, li: 2, ts: T0 + 2000.5, vt: T0 + 11001, price: 1e-8 });
        call(ops, 'getPostFillRtWaveStats', { token: tok }, 'rtFrac2Stats');
        state(ops, tok, ['_positions'], 'rtFrac2State');
    }
    // E. `_fbExitAt` dt=3000 触发 / 3000.5 超窗
    {
        const tok = '0xfbfrac1';
        reg(ops, tok);
        pt(ops, tok, { wallet: 'wDev', bnb: 0.2, tok: 1000, blk: 100, ts: T0 + 1000.5, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: T0 + 5000.5, buySignalAt: T0 + 5000.5 } });
        pt(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: T0 + 8000.5, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbFracHit');
        state(ops, tok, ['_positions'], 'fbFracState');
    }
    {
        const tok = '0xfbfrac2';
        reg(ops, tok);
        pt(ops, tok, { wallet: 'wDev', bnb: 0.2, tok: 1000, blk: 100, ts: T0 + 1000.5, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-9, buyTime: T0 + 5000.5, buySignalAt: T0 + 5000.5 } });
        pt(ops, tok, { wallet: 'wDev', type: 'sell', bnb: 0.2, tok: 1000, blk: 110, ts: T0 + 8001, price: 1e-9, priceUsd: 1e-9 * 745 });
        call(ops, 'getFirstBlockBuyerExit', { token: tok }, 'fbFracOver');
    }
    // F. entry premise 小数 sinceMs / confirmedAtMs / 严格 >
    {
        const tok = '0xpremfrac';
        reg(ops, tok);
        call(ops, 'setEntryPremise', { token: tok, premise: { confirmTypeId: 'mm', sinceMs: T0 + 1500.5, timeoutMs: 3000 } }, 'premFracSetRet');
        build(ops, tok, T0 + 4500.5, 'premFracAtEq');
        build(ops, tok, T0 + 4500.6, 'premFracAfter');
        call(ops, 'confirmEntryPremise', { token: tok, atMs: T0 + 1800.5 }, 'premFracConfirmRet');
        call(ops, 'getEntryPremise', { token: tok }, 'premFracGet');
        build(ops, tok, T0 + 9999, 'premFracConfirmedBuild');
        state(ops, tok, ['_entryPremise'], 'premFracState');
    }
    // G. _lastExitAt 小数 → secSinceLastExit toFixed 精确
    {
        const tok = '0xexitfrac';
        reg(ops, tok);
        call(ops, 'markLastExitKind', { token: tok, kind: 'stall', atMs: T0 + 1000.5 }, 'exitFracMarkRet');
        state(ops, tok, ['_lastExitKind', '_lastExitAt'], 'exitFracState');
        build(ops, tok, T0 + 2235, 'exitFrac12345');
        build(ops, tok, T0 + 2235.5, 'exitFrac12355');
        build(ops, tok, T0 + 1000.5, 'exitFracZero');
        build(ops, tok, T0 + 1000, 'exitFracClamp');
        build(ops, tok, NaN, 'exitFracNaN');
    }
    // H. markEntryActivity 小数 asOf
    {
        const tok = '0xactfrac';
        reg(ops, tok);
        patch(ops, tok, {
            _activityEvents: [
                { ts: T0 + 10000.5, buy: true, bnb: 0.1, wallet: 'w1' },
                { ts: T0 + 40000.5, buy: true, bnb: 0.2, wallet: 'w2' },
            ],
        });
        call(ops, 'markEntryActivity', { token: tok, asOfMs: T0 + 40000.5 }, 'actFracRet');
        build(ops, tok, T0 + 40000.5, 'actFracBuild');
    }
    // I. 小数 fire 峰（peakAnyAt / mcap40）
    {
        const tok = '0xfirefrac';
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        pt(ops, tok, { wallet: 'w0', bnb: 0.5, tok: 5e6, blk: 1, ts: T0, price: 100, priceUsd: 100 });
        call(ops, 'markBuyFire', { token: tok, firePriceBnb: 100 });
        pt(ops, tok, { wallet: null, bnb: 0.5, tok: 5e6, blk: 2, ts: T0 + 5000.5, price: 123.6, priceUsd: 123.6 });
        call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 100, buyPriceUsd: 100, buyTime: T0 + 12000.5, buySignalAt: T0 } });
        build(ops, tok, T0 + 15000.5, 'fireFracBuild');
        state(ops, tok, ['_positions'], 'fireFracState');
    }

    return mkDef('fa-t4f-fractional-time-001', {
        description: 'TimeMs=f64 小数不截断：tick.timestamp/buyTime/buySignalAt/vt/now 小数在 pos 状态与因子原样保留；_nbAnchorMs 整秒边界（1000.5 所在整秒 → 次秒 T0+2000 起算）；mcap40 小数 ts 票龄；slam 小数 ts；rtWave vt 小数与 elapsed=10000/10000.5 边界；_fbExitAt dt=3000 含等 / 3000.5 超窗；premise sinceMs/confirmedAtMs 小数 + 严格 >；secSinceLastExit toFixed 小数；markEntryActivity 小数 asOf；fire peakAnyAt 小数',
        ops,
        notes: '0.5/0.6 等分数字面量以 JSON number 原样编码（f64 精确往返）；`exitFrac12345`/`exitFrac12355` 期望为 JS toFixed(2) 二进制浮点行为实测值；`fbFracState` 的 pos 波次两字段为 T4e `_roundTripNoteTick` 真实写入（同钱包同额卖回 ∧ ≤10s 窗）一并录制。',
    });
}

// ───────────────────────── 15. fa-t4f-prefilter-pos-001 ─────────────────────────

function buildPrefilterPos001() {
    const tok = '0xpf';
    const ops = [];
    reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 1, maxAgeMinutes: 10 }] }, 'pfSetRet');
    call(ops, 'getPreFilter', {}, 'pfGetRanges');
    build(ops, tok, T0 + 11 * 60000, 'pfSkipOut');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkipped1');
    call(ops, 'shouldSkipTickBuild', { token: tok, now: T0 + 11 * 60000 }, 'pfShouldSkipOut');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkipped2');
    build(ops, tok, T0 + 5 * 60000, 'pfInWindow');
    call(ops, 'setBuyState', { token: tok, buyState: { buyPriceBnb: 1e-8, buyTime: T0 + 5 * 60000, buySignalAt: T0 + 5 * 60000 } }, 'pfSetBuyRet');
    call(ops, 'shouldSkipTickBuild', { token: tok, now: T0 + 11 * 60000 }, 'pfShouldSkipHeld');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkipped3');
    build(ops, tok, T0 + 11 * 60000, 'pfHeldOut');
    state(ops, tok, ['_positions', '_lastPositionKey'], 'pfHeldState');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkipped4');
    call(ops, 'clearBuyState', { token: tok }, 'pfClearRet');
    call(ops, 'shouldSkipTickBuild', { token: tok, now: T0 + 11 * 60000 }, 'pfShouldSkipAfterClear');
    build(ops, tok, T0 + 11 * 60000, 'pfSkipAgain');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkipped5');
    call(ops, 'setPreFilter', { ranges: null }, 'pfClearFilterRet');
    call(ops, 'getPreFilter', {}, 'pfGetCleared');
    build(ops, tok, T0 + 11 * 60000, 'pfNoFilterOut');
    state(ops, tok, ['_positions'], 'pfEmptyState');

    return mkDef('fa-t4f-prefilter-pos-001', {
        description: 'preFilter + 持仓豁免（T4a 预留用例）：未持仓出窗 build null 并计数；持仓出窗 build 非 null（36 键全在）且 shouldSkipTickBuild=false 不计数；clearBuyState 后恢复跳过并计数；setPreFilter(null) 清除过滤后出窗正常构建',
        ops,
        notes: 'preFilter 区间 [1,10]min（下界/上界语义见 T4a）；`_preFilterSkipped` 逐节点核对。',
    });
}

// ───────────────────────── 16. fa-t4f-random-001..N ─────────────────────────

function buildRandomT4f(id, seed, steps) {
    const rnd = mulberry32(seed);
    const ri = (n) => Math.floor(rnd() * n);
    const pick = (arr) => arr[ri(arr.length)];
    const rand = (a, b) => a + rnd() * (b - a);
    const round6 = (x) => Math.round(x * 1e6) / 1e6;

    const ops = [];
    const tokens = [`0xr${seed}a`, `0xr${seed}b`];
    const TS = {};
    for (const tok of tokens) {
        reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9 });
        TS[tok] = { blk: 100, li: 0, ts: T0 + 1000, chainBlk: 100, chainLi: 0 };
    }
    call(ops, 'setBurstCrewRingEnabled', { value: true });

    const pending = [];
    function nextTick(tok) {
        const st = TS[tok];
        let blk = st.blk + 1 + ri(2);
        let li = st.li + 1 + ri(3);
        let ts = Math.round(st.ts + 100 + ri(1200));
        if (rnd() < 0.25) ts += 0.5;
        const type = rnd() < 0.55 ? 'buy' : 'sell';
        const wallet = rnd() < 0.12 ? null : pick(['0xw1', '0xw2', '0xw3', '0xw4']);
        let bnb;
        const mr = rnd();
        if (mr < 0.10) bnb = 0.0005;
        else if (mr < 0.15) bnb = 0;
        else bnb = round6(0.001 + rnd() * 1.2);
        let price = 1e-8 * (0.5 + rnd() * 4);
        if (rnd() < 0.08) price = 1e-3;
        let chainLate = false;
        if (rnd() < 0.08 && st.chainBlk > 1) {
            blk = Math.max(1, st.chainBlk - 1 - ri(2));
            li = 1;
            chainLate = true;
        }
        if (!chainLate) { st.chainBlk = blk; st.chainLi = li; }
        st.blk = Math.max(st.blk, blk);
        st.li = li;
        st.ts = ts;
        const t = tickOf(tok, {
            wallet, type, bnb, tok: 1000 + ri(100000), blk, li,
            ts, price, priceUsd: price * 745,
        });
        if (rnd() < 0.3) t.vt = ts + (rnd() < 0.5 ? 0.5 : 0);
        return t;
    }
    function directTick(tok, emitFactors = false) {
        const t = nextTick(tok);
        call(ops, 'processTick', { tick: t, opts: { emitFactors } });
    }
    function deferTick(tok) {
        if (pending.length >= 6) flushOne();
        const t = nextTick(tok);
        const priceTick = { ...t, sender_address: null };
        call(ops, 'processTick', { tick: priceTick, opts: { emitFactors: false, deferWallet: true } });
        pending.push({ tok, tick: t });
    }
    function flushOne() {
        if (pending.length === 0) return;
        const i = rnd() < 0.5 ? 0 : ri(pending.length);
        const entry = pending.splice(i, 1)[0];
        const t = { ...entry.tick };
        if (rnd() < 0.8) t.price_accepted = true;
        call(ops, 'applyWalletTick', { tick: t, opts: { emitFactors: false } });
    }

    const stateFields = [
        '_positions', '_lastPositionKey', '_pendingBuyFire', '_boughtByPointType',
        '_entryActTotalBnb30s', '_entryWeakZhuangShape', '_entryPremise', '_lastExitKind',
        '_lastExitAt', '_rebought', '_lastExitWeakZhuang', '_maxEqualBundleWallets',
        '_bundleCountingSince', '_bcArm',
    ];
    const posKeys = ['default', 'p1', 'p2'];
    let ck = 0;
    function checkpoint() {
        const tag = `ck${ck++}`;
        for (const tok of tokens) {
            const st = TS[tok];
            const now = st.ts + ri(5000) + (rnd() < 0.3 ? 0.5 : 0);
            build(ops, tok, now, `${tag}_b_${tok.slice(-1)}`);
            const key = pick(posKeys);
            call(ops, 'getHolderFactors', { token: tok, positionKey: key, now }, `${tag}_h_${tok.slice(-1)}`);
            call(ops, 'getOpenPositions', { token: tok, now }, `${tag}_o_${tok.slice(-1)}`);
        }
        const tok = tokens[0];
        const st = TS[tok];
        const now = st.ts + ri(5000) + (rnd() < 0.3 ? 0.5 : 0);
        call(ops, 'getFirstBlockBuyerExit', { token: tok, positionKey: pick(posKeys) }, `${tag}_fb`);
        call(ops, 'getPostFillBuyStats', { token: tok, positionKey: pick(posKeys) }, `${tag}_pb`);
        call(ops, 'getPostFillWashStats', { token: tok, positionKey: pick(posKeys) }, `${tag}_pw`);
        const m = ri(5);
        const nowMsField = m === 0 ? undefined : m === 1 ? null : m === 2 ? NaN : m === 3 ? now : now + 10000.5;
        call(ops, 'getPostFillRtWaveStats', { token: tok, positionKey: pick(posKeys), nowMs: nowMsField }, `${tag}_pr`);
        call(ops, 'getSlamNoCoverExit', { token: tok, nowMs: now }, `${tag}_sl`);
        call(ops, 'getEntryPremise', { token: tok }, `${tag}_ep`);
        call(ops, 'getBurstCooldownView', { token: tok }, `${tag}_bc`);
        state(ops, tok, stateFields, `${tag}_st`);
        call(ops, 'probeSlamRingMeta', { token: tok }, `${tag}_sm`);
        call(ops, 'probeBcRingMeta', { token: tok }, `${tag}_bm`);
    }

    for (let s = 0; s < steps; s++) {
        const r = rnd();
        const tok = rnd() < 0.7 ? tokens[0] : tokens[1];
        if (r < 0.30) {
            directTick(tok);
        } else if (r < 0.46) {
            deferTick(tok);
        } else if (r < 0.54) {
            if (pending.length > 0) flushOne(); else deferTick(tok);
        } else if (r < 0.63) {
            if (rnd() < 0.25) {
                call(ops, 'clearBuyState', { token: tok, positionKey: pick(posKeys) });
            } else {
                const bs = {
                    buyPriceBnb: rnd() < 0.1 ? 0 : round6(rand(1e-9, 5e-8) * 1e8) / 1e8,
                    buyTime: Math.round(TS[tok].ts + ri(500)),
                };
                if (rnd() < 0.6) bs.buySignalAt = rnd() < 0.15 ? 0 : Math.round(TS[tok].ts - ri(1000));
                if (rnd() < 0.5) bs.buyPriceUsd = rnd() < 0.2 ? 0 : 1e-5;
                if (rnd() < 0.5) bs.buyExecutedPriceBnb = rnd() < 0.2 ? 0 : null;
                call(ops, 'setBuyState', { token: tok, buyState: bs, positionKey: pick(posKeys) });
            }
        } else if (r < 0.68) {
            if (rnd() < 0.3) call(ops, 'clearBuyFire', { token: tok });
            else {
                const fp = rnd() < 0.1 ? NaN : rnd() < 0.05 ? Infinity : round6(rand(1e-9, 5e-8) * 1e8) / 1e8;
                call(ops, 'markBuyFire', { token: tok, firePriceBnb: fp });
            }
        } else if (r < 0.73) {
            const asOf = rnd() < 0.1 ? NaN : Math.round(TS[tok].ts + ri(2000));
            call(ops, 'markEntryActivity', { token: tok, asOfMs: asOf });
        } else if (r < 0.78) {
            call(ops, 'markBoughtByPointType', { token: tok, pointType: pick(['market_maker_regular_pit', 'mm_early_confirm', ' ', '', null]) });
        } else if (r < 0.83) {
            const sub = ri(4);
            if (sub === 0) call(ops, 'markEntryWeakZhuang', { token: tok, isWeak: rnd() < 0.5 });
            else if (sub === 1) call(ops, 'markLastExitWeakZhuang', { token: tok, hit: rnd() < 0.5 });
            else if (sub === 2) call(ops, 'markRebought', { token: tok });
            else {
                call(ops, 'markLastExitKind', {
                    token: tok,
                    kind: pick(['stall', 'downtrend', 'weak_zhuang', 'mm_exit', 'other', 'bad']),
                    atMs: rnd() < 0.2 ? undefined : rnd() < 0.1 ? NaN : Math.round(TS[tok].ts - ri(5000)),
                });
            }
        } else if (r < 0.90) {
            const sub = ri(7);
            if (sub === 0) {
                call(ops, 'setEntryPremise', {
                    token: tok,
                    premise: rnd() < 0.2 ? null : {
                        confirmTypeId: pick(['mm_early_confirm', 'market_maker_regular_pit', 'bad', '']),
                        sinceMs: Math.round(TS[tok].ts) + (rnd() < 0.2 ? -500 : 0),
                        timeoutMs: pick([1000, 3000, 5000, 0, -1]),
                        confirmGate: rnd() < 0.5,
                        confirmCondition: rnd() < 0.3 ? null : rnd() < 0.2 ? '   ' : 'actTotalBnb >= 2.5',
                    },
                }, `s${s}_prem`);
            } else if (sub === 1) call(ops, 'confirmEntryPremise', { token: tok, atMs: rnd() < 0.15 ? NaN : Math.round(TS[tok].ts) }, `s${s}_conf`);
            else if (sub === 2) call(ops, 'markEntryPremiseFailed', { token: tok }, `s${s}_pfail`);
            else if (sub === 3) call(ops, 'markEntryPremiseChecking', { token: tok }, `s${s}_pchk`);
            else if (sub === 4) call(ops, 'releaseEntryPremiseChecking', { token: tok });
            else if (sub === 5) call(ops, 'armBurstCooldown', { token: tok, t0Ms: Math.round(TS[tok].ts), ownWallets: rnd() < 0.4 ? ['0xW1', '0xw2'] : [] }, `s${s}_arm`);
            else call(ops, 'clearBurstCooldown', { token: tok });
        } else if (r < 0.94) {
            const kind = ri(4);
            if (kind === 0) {
                const n = rnd() < 0.25 ? 9 : 10;
                const wallets = [];
                for (let i = 0; i < n; i++) wallets.push([`rw${i}`, round6(rand(0.014, 0.151))]);
                const fb = [];
                for (let i = 0; i < ri(4); i++) fb.push([`rw${i}`, 150 + ri(100)]);
                const bn = 500 + ri(50);
                const tsEv = TS[tok].ts - 30000 + ri(60000);
                patch(ops, tok, {
                    _entrySmallSellBlocks: new Map([[bn, { bn, ts: tsEv, perW: new Map(wallets), qualCount: n }]]),
                    _entrySmallSellBundleCandidateBlocks: new Set([bn]),
                    _walletFirstBuyBlock: new Map(fb),
                });
            } else if (kind === 1) {
                patch(ops, tok, {
                    _famousNearLaunchBuys: ri(6), _famousNearLaunchBuyBnb: round6(rnd() * 2),
                    _famousLaunchZoneBuyBnb: round6(rnd() * 2), _famousLaunchZoneSellBnb: round6(rnd() * 2),
                });
            } else if (kind === 2) {
                patch(ops, tok, { _maxEqualBundleWallets: ri(12), _sbEqBnbPairCount: ri(8) });
            } else {
                patch(ops, tok, { _activityEvents: [
                    { ts: Math.round(TS[tok].ts) - ri(40000), buy: true, bnb: round6(rnd()), wallet: 'rw0' },
                    { ts: Math.round(TS[tok].ts), buy: false, bnb: round6(rnd()), wallet: 'rw1' },
                ] });
            }
        } else {
            checkpoint();
        }
    }
    // 收尾：随机顺序冲完所有 pending apply + 最终 checkpoint
    while (pending.length > 0) flushOne();
    checkpoint();
    // 补一个最终事件发射检查（直接 emitFactors true）
    directTick(tokens[0], true);

    return mkDef(id, {
        description: `确定性 PRNG 随机流（seed=${seed}，${steps} 步 + 收尾）：tick 直接/defer 乱序 apply/chainLate/outlier/dust、setBuyState/clearBuyState 多仓、mark*、premise 状态机、arm/clear burst、patch esb/famous/maxEqual/sbEq/activityEvents；周期检查点 build 36 键（T4A∪T4F 投影）+ 硬出口 getters + state 快照 + ring 元信息`,
        ops,
        seed,
        eventsExpectCount: 1,
        notes: `seed=${seed}（mulberry32）；确定性生成器见 record-fa-t4f-fixtures.cjs::buildRandomT4f。checkpoint/build 的 expect 为真实 JS 状态；round 后 36 键由投影断言 + 重放确定性自检锁定。`,
    });
}

function buildRandom001() { return buildRandomT4f('fa-t4f-random-001', 20261224, 160); }
function buildRandom002() { return buildRandomT4f('fa-t4f-random-002', 424242, 200); }
function buildRandom003() { return buildRandomT4f('fa-t4f-random-003', 987654321, 240); }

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
    const out = H.executeFixture(decodedDef, { slice: 'M1-T4f', expectIds: def.expectIds });
    const actualEvents = out.events.length;
    if (def.eventsExpectCount !== undefined && actualEvents !== def.eventsExpectCount) {
        throw new Error(`${id}: eventsExpectCount 预测 ${def.eventsExpectCount} 实际 ${actualEvents}`);
    }
    const projection = {
        slice: 'M1-T4f',
        mode: 'slice',
        sliceKeys: T4F_KEYS,
        sliceKeyCount: T4F_KEYS.length,
        sliceKeySha256: T4F_KEY_HASH,
        fullFactorsProjected: false,
        projectionKeys: T4F_PROJECTION_KEYS,
        projectionKeyCount: T4F_PROJECTION_KEYS.length,
        factorKeysProjection: 'T4a∪T4f∪GRADUAL(97)',
        getFactorKeysSliceCount: T4F_FACTOR_KEYS_UNION.length,
        expectIds: def.expectIds,
    };
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4f',
        file: id + '.json',
        module: 'richer-fa::t4f',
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
    if (def.pathDependent === true) fixture.pathDependent = true;
    if (notes) fixture.notes = notes;
    fixture.jsOnlyExpectIds = def.jsOnlyExpectIds && def.jsOnlyExpectIds.length > 0 ? def.jsOnlyExpectIds.slice() : [];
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
    const out = H.executeFixture(def, { slice: 'M1-T4f', expectIds: fixture.expectIds });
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
function encField(fx, id, k) {
    if (!Object.prototype.hasOwnProperty.call(fx.expect, id)) throw new Error(`${fx.fixtureId}: 无 expect ${id}`);
    return fx.expect[id][k];
}
function assertEq(a, b, label) {
    if (!Object.is(a, b)) throw new Error(`${label}: 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
}
function assertClose(a, b, label, tol = 1e-9) {
    if (typeof a !== 'number' || typeof b !== 'number' || Math.abs(a - b) > tol) {
        throw new Error(`${label}: 期望≈${b}(±${tol}) 实际 ${a}`);
    }
}
function assertHasAllT4f(v, label) {
    for (const k of T4F_KEYS) if (!Object.prototype.hasOwnProperty.call(v, k)) throw new Error(`${label}: 缺 T4f 键 ${k}`);
}
function assertEmptyDefaults(f, label) {
    for (const k of T4F_EMPTY_ZERO_KEYS) if (!Object.is(f[k], 0)) throw new Error(`${label}: ${k} 期望 0 实际 ${JSON.stringify(f[k])}`);
    for (const k of T4F_EMPTY_NULL_KEYS) if (f[k] !== null) throw new Error(`${label}: ${k} 期望 null 实际 ${JSON.stringify(f[k])}`);
}
function fieldOf(obj, k, label) {
    if (!obj || typeof obj !== 'object' || !Object.prototype.hasOwnProperty.call(obj, k)) {
        throw new Error(`${label}: 字段 ${k} 不存在/非对象`);
    }
    return obj[k];
}
function assertOwnUndef(obj, k, label) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) throw new Error(`${label}: 缺键 ${k}（应为 own undefined）`);
    if (obj[k] !== undefined) throw new Error(`${label}: ${k} 期望 undefined 实际 ${JSON.stringify(obj[k])}`);
}
function assertNaN(obj, k, label) {
    if (!obj || !Object.prototype.hasOwnProperty.call(obj, k) || !Number.isNaN(obj[k])) {
        throw new Error(`${label}: ${k} 期望 NaN 实际 ${JSON.stringify(obj ? obj[k] : undefined)}`);
    }
}

// ───────────────────────── 检查函数 ─────────────────────────

function checkDefault001(fx) {
    const empty = dec(fx, 'empty');
    assertHasAllT4f(empty, 'default.empty');
    assertEmptyDefaults(empty, 'default.empty');
    const emptyFrac = dec(fx, 'emptyFrac');
    assertEmptyDefaults(emptyFrac, 'default.emptyFrac');
    for (const k of T4F_KEYS) {
        if (!Object.is(empty[k], emptyFrac[k])) throw new Error(`default: 小数 now T4f 键 ${k} 应与整数一致`);
    }
    assertEq(dec(fx, 'missing'), null, 'default.missing');
    assertEq(dec(fx, 'holderNull'), null, 'default.holderNull');
    assertEq(JSON.stringify(dec(fx, 'openEmpty')), '[]', 'default.openEmpty');
    assertEq(dec(fx, 'premiseNull'), null, 'default.premiseNull');
    assertEq(dec(fx, 'fbExitNull'), null, 'default.fbExitNull');
    assertEq(dec(fx, 'postBuyNull'), null, 'default.postBuyNull');
    assertEq(dec(fx, 'postWashNull'), null, 'default.postWashNull');
    assertEq(dec(fx, 'postRtNull'), null, 'default.postRtNull');
    assertEq(dec(fx, 'slamNull'), null, 'default.slamNull');
    assertEq(dec(fx, 'burstNull'), null, 'default.burstNull');
    const st = dec(fx, 'stateEmpty');
    assertEq(st._positions.size, 0, 'default.state._positions.size');
    assertEq(st._lastPositionKey, null, 'default.state._lastPositionKey');
    assertEq(st._firstBlockBuyerBnb.size, 0, 'default.state._firstBlockBuyerBnb.size');
    assertEq(st._slamRing, null, 'default.state._slamRing');
    assertEq(st._pendingBuyFire, null, 'default.state._pendingBuyFire');
    assertEq(st._boughtByPointType, null, 'default.state._boughtByPointType');
    assertEq(st._entryActTotalBnb30s, null, 'default.state._entryActTotalBnb30s');
    assertEq(st._entryWeakZhuangShape, null, 'default.state._entryWeakZhuangShape');
    assertEq(st._entryPremise, null, 'default.state._entryPremise');
    assertEq(st._lastExitKind, null, 'default.state._lastExitKind');
    assertEq(st._lastExitAt, null, 'default.state._lastExitAt');
    assertEq(st._rebought, null, 'default.state._rebought');
    assertEq(st._lastExitWeakZhuang, null, 'default.state._lastExitWeakZhuang');
    assertEq(st._bcRing, undefined, 'default.state._bcRing');
    assertEq(st._bcArm, undefined, 'default.state._bcArm');
    assertEq(encField(fx, 'stateEmpty', '_bcRing').$jsUndefined, true, 'default.state._bcRing 编码');
    assertEq(encField(fx, 'stateEmpty', '_bcArm').$jsUndefined, true, 'default.state._bcArm 编码');
    assertEq(encField(fx, 'stateEmpty', '_positions').$jsMap.length, 0, 'default.state._positions 编码');
    const keys = dec(fx, 'keys');
    if (!(keys instanceof Set)) throw new Error('default.keys 不是 Set');
    assertEq(keys.size, 97, 'default.keys.size');
    for (const k of T4F_KEYS) if (!keys.has(k)) throw new Error(`default.keys 缺 ${k}`);
    const oracle = fx.jsOracle.getFactorKeys.find((x) => x.expectId === 'keys');
    assertEq(oracle.fullKeyCount, 490, 'default.keys oracle count');
    assertEq(oracle.fullKeysSha256, '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039', 'default.keys oracle sha');
    const iso = dec(fx, 'isoEmpty');
    assertEmptyDefaults(iso, 'default.isoEmpty');

    const lb = dec(fx, 'latchBuild');
    assertHasAllT4f(lb, 'default.latchBuild');
    assertEq(lb.buyPrice, 0, 'default.latch.buyPrice');
    assertEq(lb.profitPercent, 0, 'default.latch.profitPercent');
    assertEq(lb.peakProfitPct, null, 'default.latch.peakProfitPct');
    assertClose(lb.entryActTotalBnb30s, 6, 'default.latch.entryActTotalBnb30s');
    assertEq(lb.entryWeakZhuangShape, 0, 'default.latch.entryWeakZhuangShape');
    assertEq(lb.entryPremiseFailed, 1, 'default.latch.entryPremiseFailed');
    assertEq(lb.boughtByPointType, 'mmm', 'default.latch.boughtByPointType');
    assertEq(lb.lastExitKind, 'other', 'default.latch.lastExitKind');
    assertEq(lb.secSinceLastExit, 0, 'default.latch.secSinceLastExit');
    assertEq(lb.lastExitWeakZhuang, 0, 'default.latch.lastExitWeakZhuang');
    assertEq(lb.rebought, 1, 'default.latch.rebought');
    const ls = dec(fx, 'latchState');
    assertEq(ls._positions.size, 0, 'default.latchState._positions');
}

function checkPosition001(fx) {
    const basic = dec(fx, 'basic');
    assertHasAllT4f(basic, 'position.basic');
    assertEq(basic.buyPrice, 7.45e-6, 'position.basic.buyPrice');
    assertEq(basic.buyPriceBnb, 1e-8, 'position.basic.buyPriceBnb');
    assertEq(basic.buySignalAt, T0 + 1000, 'position.basic.buySignalAt');
    assertEq(basic.buyExecutedAt, T0 + 2000, 'position.basic.buyExecutedAt');
    assertEq(basic.buyExecutedPriceBnb, 1.1e-8, 'position.basic.buyExecutedPriceBnb');
    assertEq(basic.holdDuration, 61, 'position.basic.holdDuration');
    assertEq(basic.realHoldDuration, 60, 'position.basic.realHoldDuration');
    assertEq(basic.profitPercent, 0, 'position.basic.profitPercent');
    assertEq(basic.highestPriceSinceLastBuy, 7.45e-6, 'position.basic.highestPriceSinceLastBuy');
    assertEq(basic.drawdownFromHighestSinceLastBuy, 0, 'position.basic.drawdown');
    assertEq(basic.peakMarketCapSinceLastBuy, 10, 'position.basic.peakMarketCap');
    assertEq(basic.entryMarketCap, 10, 'position.basic.entryMarketCap');
    assertEq(basic.highestHolderCountSinceLastBuy, 1, 'position.basic.highestHolderCount');
    assertEq(basic.holderDrawdownFromHighestSinceLastBuy, 0, 'position.basic.holderDrawdown');
    assertEq(basic.peakProfitPct, 0, 'position.basic.peakProfitPct');
    assertEq(basic.secSincePeak, 60, 'position.basic.secSincePeak');
    assertEq(basic.mcapPeakBnb, 10, 'position.basic.mcapPeakBnb');
    assertEq(basic.secSinceMcapPeak, 60, 'position.basic.secSinceMcapPeak');
    assertEq(basic.mcapRiseHalfSec, 0, 'position.basic.mcapRiseHalfSec');
    assertEq(basic.tokenAgeAtMcap40Sec, null, 'position.basic.tokenAgeAtMcap40Sec');
    assertEq(basic.sinceEntryEqualBundleWallets, 0, 'position.basic.sinceEntryEqualBundle');
    assertEq(basic.sinceEntryFamousNearLaunchBuys, 0, 'position.basic.sinceEntryFamousNearLaunchBuys');
    assertEq(basic.sinceEntryFamousLaunchZoneNetBnb, 0, 'position.basic.sinceEntryFamousLaunchZoneNetBnb');
    assertEq(basic.secSinceEntrySmallSellBundle, null, 'position.basic.secSinceEntrySmallSellBundle');
    assertEq(basic.entrySmallSellBundleWallets, 0, 'position.basic.entrySmallSellBundleWallets');
    assertEq(basic.entryPremiseFailed, 0, 'position.basic.entryPremiseFailed');

    const bh = dec(fx, 'basicHolder');
    if (!bh || typeof bh !== 'object') throw new Error('position.basicHolder 非对象');
    assertEq(Object.keys(bh).length, 30, 'position.basicHolder 30 键');
    if (!Object.prototype.hasOwnProperty.call(bh, 'buyTime')) throw new Error('position.basicHolder 缺 buyTime');
    if (!Object.prototype.hasOwnProperty.call(bh, 'highestPriceSinceLastBuyBnb')) throw new Error('position.basicHolder 缺 highestPriceSinceLastBuyBnb');
    assertEq(bh.buyTime, T0 + 2000, 'position.basicHolder.buyTime');
    assertEq(bh.holdDuration, 61, 'position.basicHolder.holdDuration');
    const bo = dec(fx, 'basicOpen');
    if (!Array.isArray(bo) || bo.length !== 1) throw new Error('position.basicOpen 应 1 项');
    assertEq(bo[0].positionKey, 'default', 'position.basicOpen.positionKey');
    assertEq(Object.keys(bo[0]).length, 31, 'position.basicOpen 31 键');
    assertEq(bo[0].holdDuration, 61, 'position.basicOpen.holdDuration');
    const bst = dec(fx, 'basicState');
    const pos = bst._positions.get('default');
    assertEq(Object.keys(pos).length, 25, 'position.basicState pos 25 键');
    assertEq(pos._fbExitWatch.size, 1, 'position.basicState _fbExitWatch 含首块 w0');
    if (!pos._fbExitWatch.has('0xw0')) throw new Error('position.basicState _fbExitWatch 缺 0xw0');
    assertEq(bst._firstBlockBuyerBnb.get('0xw0'), 0.1, 'position.basicState _firstBlockBuyerBnb');
    assertEq(pos._pwRtWaveGroups.size, 0, 'position.basicState _pwRtWaveGroups 空');
    assertEq(pos._pwRtWaveMax, 0, 'position.basicState _pwRtWaveMax');
    assertEq(pos._pwPairCountAtFill, 0, 'position.basicState _pwPairCountAtFill');
    assertEq(bst._bundleCountingSince, T0 + 2000, 'position.basicState _bundleCountingSince');
    assertEq(bst._maxEqualBundleWallets, 0, 'position.basicState _maxEqualBundleWallets');

    const ar = dec(fx, 'afterRise');
    assertClose(ar.profitPercent, 49.999999999999986, 'position.afterRise.profitPercent', 1e-12);
    assertClose(ar.peakProfitPct, 49.999999999999986, 'position.afterRise.peakProfitPct', 1e-12);
    assertEq(ar.drawdownFromHighestSinceLastBuy, 0, 'position.afterRise.drawdown');
    assertEq(ar.secSincePeak, 10, 'position.afterRise.secSincePeak');
    assertEq(ar.secSinceMcapPeak, 10, 'position.afterRise.secSinceMcapPeak');
    assertEq(ar.mcapRiseHalfSec, 14, 'position.afterRise.mcapRiseHalfSec');
    assertClose(ar.mcapPeakBnb, 14.999999999999998, 'position.afterRise.mcapPeakBnb', 1e-12);
    assertClose(ar.peakMarketCapSinceLastBuy, 14.999999999999998, 'position.afterRise.peakMarketCap', 1e-12);
    assertClose(ar.highestPriceSinceLastBuy, 0.000011174999999999999, 'position.afterRise.highestPrice', 1e-18);
    const ah = dec(fx, 'afterRiseHolder');
    assertClose(ah.peakProfitPct, 49.999999999999986, 'position.afterRiseHolder.peakProfitPct', 1e-12);

    const ac = dec(fx, 'afterClear');
    assertEmptyDefaults(ac, 'position.afterClear');
    assertEq(dec(fx, 'afterClearHolder'), null, 'position.afterClearHolder');
    assertEq(JSON.stringify(dec(fx, 'afterClearOpen')), '[]', 'position.afterClearOpen');
    const acs = dec(fx, 'afterClearState');
    assertEq(acs._positions.size, 0, 'position.afterClearState._positions');
    assertEq(acs._lastPositionKey, null, 'position.afterClearState._lastPositionKey');

    // B 边界
    const v1 = dec(fx, 'v1Build');
    assertEq(v1.buyPrice, 1e-8, 'position.v1.buyPrice');
    assertEq(v1.buySignalAt, 0, 'position.v1.buySignalAt');
    assertEq(v1.buyExecutedPriceBnb, 0, 'position.v1.buyExecutedPriceBnb');
    assertEq(v1.holdDuration, 0, 'position.v1.holdDuration');
    assertEq(v1.realHoldDuration, 3, 'position.v1.realHoldDuration');
    const v1p = dec(fx, 'v1State')._positions.get('default');
    assertEq(v1p.buyPriceUsd, null, 'position.v1 state buyPriceUsd');
    const v2 = dec(fx, 'v2Build');
    assertEq(v2.buyPrice, 0, 'position.v2.buyPrice');
    assertEq(v2.entryMarketCap, null, 'position.v2.entryMarketCap');
    assertEq(v2.profitPercent, 0, 'position.v2.profitPercent');
    assertEq(v2.buySignalAt, T0 + 2000, 'position.v2.buySignalAt');
    assertEq(v2.highestPriceSinceLastBuy, 0, 'position.v2.highestPriceSinceLastBuy');
    const v3 = dec(fx, 'v3Build');
    assertEq(v3.buyExecutedAt, T0 + 5000, 'position.v3.buyExecutedAt');
    assertEq(v3.buySignalAt, 0, 'position.v3.buySignalAt');
    assertEq(v3.holdDuration, 0, 'position.v3.holdDuration');
    assertEq(v3.realHoldDuration, 4, 'position.v3.realHoldDuration');
    const v3p = dec(fx, 'v3State')._positions.get('default');
    assertEq(v3p.buyTime, T0 + 5000, 'position.v3 state buyTime');
    assertEq(v3p.buySignalAt, 0, 'position.v3 state buySignalAt');
    const v4 = dec(fx, 'v4Build');
    assertEq(v4.buyPriceBnb, 0, 'position.v4.buyPriceBnb');
    assertEq(v4.buySignalAt, T0 + 5000, 'position.v4.buySignalAt 回落 buyTime');
    assertEq(v4.buyExecutedAt, T0 + 5000, 'position.v4.buyExecutedAt');

    // C/D/E mcap40
    assertEq(dec(fx, 'm40aInit').tokenAgeAtMcap40Sec, 5, 'position.m40a.init');
    assertEq(dec(fx, 'm40a20').tokenAgeAtMcap40Sec, 5, 'position.m40a.20');
    assertEq(dec(fx, 'm40a40').tokenAgeAtMcap40Sec, 5, 'position.m40a.40');
    assertEq(dec(fx, 'm40bInit').tokenAgeAtMcap40Sec, null, 'position.m40b.init');
    assertEq(dec(fx, 'm40b20').tokenAgeAtMcap40Sec, null, 'position.m40b.20');
    assertEq(dec(fx, 'm40b40').tokenAgeAtMcap40Sec, 61, 'position.m40b.40');
    assertEq(dec(fx, 'm40bAfter').tokenAgeAtMcap40Sec, 61, 'position.m40b.after');
    assertEq(dec(fx, 'm40cInit').tokenAgeAtMcap40Sec, null, 'position.m40c.init');
    assertEq(dec(fx, 'm40cBelow').tokenAgeAtMcap40Sec, null, 'position.m40c.below');
    assertEq(dec(fx, 'm40cAbove').tokenAgeAtMcap40Sec, 7, 'position.m40c.above');

    // F holders
    const hp = dec(fx, 'h1Peak');
    assertEq(hp.highestHolderCountSinceLastBuy, 3, 'position.h1.peak');
    assertEq(hp.holderDrawdownFromHighestSinceLastBuy, 0, 'position.h1.peak.dd');
    assertEq(dec(fx, 'h1PeakState').holderCount, 3, 'position.h1.peak.holderCount');
    const hs = dec(fx, 'h1AfterSell');
    assertEq(hs.highestHolderCountSinceLastBuy, 3, 'position.h1.sell.highest');
    assertClose(hs.holderDrawdownFromHighestSinceLastBuy, -66.66666666666666, 'position.h1.sell.dd', 1e-12);
    const hz = dec(fx, 'h1Zero');
    assertClose(hz.holderDrawdownFromHighestSinceLastBuy, -100, 'position.h1.zero.dd', 1e-12);
    assertEq(dec(fx, 'h1ZeroState').holderCount, 0, 'position.h1.zero.holderCount');

    // G totalSupply=0
    const nos = dec(fx, 'nosBuild');
    assertEq(nos.entryMarketCap, null, 'position.nos.entryMarketCap');
    assertEq(nos.peakMarketCapSinceLastBuy, null, 'position.nos.peakMarketCap');
    assertEq(nos.mcapPeakBnb, null, 'position.nos.mcapPeakBnb');
    assertEq(nos.tokenAgeAtMcap40Sec, null, 'position.nos.tokenAge');

    // H multi
    const mt = dec(fx, 'multiTop');
    assertEq(mt.buyPriceBnb, 2e-8, 'position.multi.top');
    const mp1 = dec(fx, 'multiP1');
    assertEq(Object.keys(mp1).length, 30, 'position.multiP1 30 键');
    assertEq(mp1.buyPriceBnb, 1e-8, 'position.multiP1.buyPriceBnb');
    assertEq(dec(fx, 'multiDefaultNull'), null, 'position.multiDefaultNull');
    const mo = dec(fx, 'multiOpen');
    assertEq(mo.length, 2, 'position.multiOpen len');
    assertEq(mo[0].positionKey, 'p1', 'position.multiOpen[0]');
    assertEq(mo[1].positionKey, 'p2', 'position.multiOpen[1]');
    const ms = dec(fx, 'multiState');
    assertEq(ms._lastPositionKey, 'p2', 'position.multiState last');
    assertEq(ms._positions.size, 2, 'position.multiState size');
    const acp2 = dec(fx, 'afterClearP2');
    assertEq(acp2.buyPriceBnb, 1e-8, 'position.afterClearP2 top');
    const acp2s = dec(fx, 'afterClearP2State');
    assertEq(acp2s._lastPositionKey, 'p1', 'position.afterClearP2State last');
    assertEq(acp2s._positions.size, 1, 'position.afterClearP2State size');
    if (!acp2s._bcArm || typeof acp2s._bcArm !== 'object') throw new Error('position.afterClearP2State _bcArm 应保留');
    if (!acp2s._entryPremise || typeof acp2s._entryPremise !== 'object') throw new Error('position.afterClearP2State _entryPremise 应保留');
    const aco = dec(fx, 'afterClearP2Open');
    assertEq(aco.length, 1, 'position.afterClearP2Open len');
    assertEq(aco[0].positionKey, 'p1', 'position.afterClearP2Open key');
    assertEmptyDefaults(dec(fx, 'afterClearAll'), 'position.afterClearAll');
    const acsAll = dec(fx, 'afterClearAllState');
    assertEq(acsAll._positions.size, 0, 'position.afterClearAllState _positions');
    assertEq(acsAll._lastPositionKey, null, 'position.afterClearAllState last');
    assertEq(acsAll._bcArm, null, 'position.afterClearAllState _bcArm');
    assertEq(acsAll._entryPremise, null, 'position.afterClearAllState _entryPremise');
    assertEq(dec(fx, 'afterClearAllBurst'), null, 'position.afterClearAllBurst');
    assertEq(dec(fx, 'afterClearAllPremise'), null, 'position.afterClearAllPremise');

    // H2 re-buy entryMarketCap reset
    assertEq(dec(fx, 'reemState1')._positions.get('default').entryMarketCapBnb, 10, 'position.reem.state1');
    assertEq(dec(fx, 'reemState2')._positions.get('default').entryMarketCapBnb, 20, 'position.reem.state2');
    assertEq(dec(fx, 'reemBuild2').entryMarketCap, 20, 'position.reem.build2');

    // I overwrite
    const os = dec(fx, 'overState');
    const op = os._positions.get('default');
    assertEq(op.entryMarketCapBnb, 10, 'position.over.entryMarketCap kept');
    assertEq(op.entryFamousNearLaunchBuys, 2, 'position.over.famousNearBuys anchor');
    assertEq(op.entryFamousNearLaunchBuyBnb, 0.2, 'position.over.famousNearBnb anchor');
    assertEq(op.entryFamousLaunchZoneBuyBnb, 0.3, 'position.over.launchBuy anchor');
    assertEq(op.entryFamousLaunchZoneSellBnb, 0.1, 'position.over.launchSell anchor');
    assertEq(op.entryMaxEqualBundleWallets, 9, 'position.over.entryMaxEqual');
    assertEq(os._maxEqualBundleWallets, 0, 'position.over.state.maxEqual reset');
    assertEq(os._bundleCountingSince, T0 + 2000, 'position.over.bundleCountingSince kept');
    assertEq(op._pwPairCountAtFill, 4, 'position.over._pwPairCountAtFill');
    assertEq(op._nbAnchorMs, T0 + 3000, 'position.over._nbAnchorMs');
    assertEq(op._nbCumBnb, 0, 'position.over._nbCumBnb');
    const ob = dec(fx, 'overBuild');
    assertEq(ob.entryMarketCap, 10, 'position.overBuild.entryMarketCap');
    assertEq(ob.buyPriceBnb, 2e-8, 'position.overBuild.buyPriceBnb');
    assertEq(ob.sinceEntryFamousNearLaunchBuys, 3, 'position.overBuild.nearBuys');
    assertClose(ob.sinceEntryFamousNearLaunchBuyBnb, 0.4, 'position.overBuild.nearBnb', 1e-12);
    assertClose(ob.sinceEntryFamousLaunchZoneBuyBnb, 0.6, 'position.overBuild.launchBuy', 1e-12);
    assertClose(ob.sinceEntryFamousLaunchZoneSellBnb, 1.2, 'position.overBuild.launchSell', 1e-12);
    assertClose(ob.sinceEntryFamousLaunchZoneNetBnb, -0.6, 'position.overBuild.net', 1e-12);
    assertEq(ob.sinceEntryEqualBundleWallets, 5, 'position.overBuild.equalBundle');
    const obc = dec(fx, 'overBuildClamp');
    assertEq(obc.sinceEntryFamousNearLaunchBuys, 0, 'position.overBuildClamp.nearBuys');
    assertEq(obc.sinceEntryFamousNearLaunchBuyBnb, 0, 'position.overBuildClamp.nearBnb');
    assertEq(obc.sinceEntryFamousLaunchZoneBuyBnb, 0, 'position.overBuildClamp.launchBuy');
    assertEq(obc.sinceEntryFamousLaunchZoneSellBnb, 0, 'position.overBuildClamp.launchSell');
    assertEq(obc.sinceEntryFamousLaunchZoneNetBnb, 0, 'position.overBuildClamp.net');
    assertEq(obc.sinceEntryEqualBundleWallets, 0, 'position.overBuildClamp.equalBundle');

    // J peakProfitPct advance only on build
    assertEq(dec(fx, 'gethHolderBefore').peakProfitPct, 0, 'position.geth.holderBefore');
    assertClose(dec(fx, 'gethBuild200').peakProfitPct, 199.99999999999997, 'position.geth.build200', 1e-12);
    assertClose(dec(fx, 'gethBuildStill200').peakProfitPct, 199.99999999999997, 'position.geth.still200', 1e-12);
    assertClose(dec(fx, 'gethHolderAfter').peakProfitPct, 199.99999999999997, 'position.geth.holderAfter', 1e-12);
    assertClose(dec(fx, 'gethOpen')[0].peakProfitPct, 199.99999999999997, 'position.geth.open', 1e-12);
}

function checkFirebackfill001(fx) {
    const fb = dec(fx, 'fireBuild');
    assertHasAllT4f(fb, 'fire.backfill');
    assertClose(fb.peakProfitPct, 23.599999999999998, 'fire.peakProfitPct', 1e-12);
    assertClose(fb.drawdownFromHighestSinceLastBuy, -32.119741100323616, 'fire.drawdown', 1e-12);
    assertClose(fb.profitPercent, -16.099999999999994, 'fire.profitPercent', 1e-12);
    assertEq(fb.highestPriceSinceLastBuy, 123.6, 'fire.highestPriceSinceLastBuy');
    assertEq(fb.peakMarketCapSinceLastBuy, 123600000000, 'fire.peakMarketCap');
    assertEq(fb.mcapPeakBnb, 123600000000, 'fire.mcapPeakBnb');
    assertEq(fb.secSincePeak, 10, 'fire.secSincePeak');
    assertEq(fb.mcapRiseHalfSec, 0, 'fire.mcapRiseHalfSec');
    assertEq(fb.tokenAgeAtMcap40Sec, 5, 'fire.tokenAgeAtMcap40Sec');
    const fp = dec(fx, 'firePending')._pendingBuyFire;
    assertEq(fp.peakAnyBnb, 123.6, 'fire.pending.peakAnyBnb');
    assertEq(fp.peakAnyAt, T0 + 5000, 'fire.pending.peakAnyAt');
    assertEq(fp.peakRelBnb, 123.6, 'fire.pending.peakRelBnb');
    const fas = dec(fx, 'fireAfterSet');
    assertEq(fas._pendingBuyFire, null, 'fire.afterSet pending null');
    assertEq(fas._positions.get('default').highestPriceSinceBuyBnb, 123.6, 'fire.afterSet pos highest');
    assertEq(fas._positions.get('default').highestPriceSinceBuyAt, T0 + 5000, 'fire.afterSet pos highestAt');
    assertEq(fas._positions.get('default').mcap40TokenAgeSec, 5, 'fire.afterSet pos mcap40');

    const ofp = dec(fx, 'fireOutlierPending')._pendingBuyFire;
    assertEq(ofp.peakAnyBnb, 100, 'fire.outlier pending peakAny');
    assertEq(ofp.peakAnyAt, null, 'fire.outlier pending peakAnyAt');
    assertEq(ofp.peakRelBnb, 0, 'fire.outlier pending peakRel');
    const ofb = dec(fx, 'fireOutlierBuild');
    assertEq(ofb.highestPriceSinceLastBuy, 100, 'fire.outlier highest');
    assertEq(ofb.peakProfitPct, 0, 'fire.outlier peakProfitPct');
    assertEq(ofb.profitPercent, 0, 'fire.outlier profitPercent');

    const lp = dec(fx, 'fireLatePending')._pendingBuyFire;
    assertEq(lp.peakAnyBnb, 100, 'fire.late pending peakAny');
    assertEq(lp.peakRelBnb, 0, 'fire.late pending peakRel');
    const lb = dec(fx, 'fireLateBuild');
    assertEq(lb.highestPriceSinceLastBuy, 100, 'fire.late highest');
    assertEq(lb.peakProfitPct, 0, 'fire.late peakProfitPct');

    const dp = dec(fx, 'fireDustPending')._pendingBuyFire;
    assertEq(dp.peakAnyBnb, 150, 'fire.dust pending peakAny');
    assertEq(dp.peakAnyAt, T0 + 1000, 'fire.dust pending peakAnyAt');
    assertEq(dp.peakRelBnb, 0, 'fire.dust pending peakRel');
    const db = dec(fx, 'fireDustBuild');
    assertEq(db.highestPriceSinceLastBuy, 150, 'fire.dust highest');
    assertEq(db.profitPercent, 50, 'fire.dust profitPercent');
    assertEq(db.peakProfitPct, 0, 'fire.dust peakProfitPct');
    assertEq(db.secSincePeak, 2, 'fire.dust secSincePeak');
    assertEq(db.mcapRiseHalfSec, 0, 'fire.dust mcapRiseHalfSec');

    for (const [p, cleared] of [['clr', true], ['unc', false]]) {
        const b = dec(fx, `fire5${p}Build`);
        const stBefore = dec(fx, `fire5${p}PreState`);
        const st = dec(fx, `fire5${p}State`);
        assertEq(st._pendingBuyFire, null, `fire.5${p} afterSet pending null`);
        if (cleared) {
            assertEq(stBefore._pendingBuyFire, null, `fire.5${p} cleared pending null`);
            assertEq(b.peakProfitPct, 20, `fire.5${p} peakProfitPct`);
            assertEq(b.highestPriceSinceLastBuy, 120, `fire.5${p} highest`);
            assertEq(b.secSincePeak, 0.5, `fire.5${p} secSincePeak`);
        } else {
            assertEq(stBefore._pendingBuyFire.peakRelBnb, 150, `fire.5${p} pending peakRel`);
            assertEq(b.peakProfitPct, 50, `fire.5${p} peakProfitPct`);
            assertEq(b.highestPriceSinceLastBuy, 150, `fire.5${p} highest`);
            assertEq(b.secSincePeak, 1.5, `fire.5${p} secSincePeak`);
        }
    }

    const nm = dec(fx, 'fireNoMarkBuild');
    assertEq(nm.highestPriceSinceLastBuy, 150, 'fire.noMark highest');
    assertEq(nm.secSincePeak, 0.5, 'fire.noMark secSincePeak');
    assertEq(dec(fx, 'fireNoMarkState')._pendingBuyFire, null, 'fire.noMark pending');
    assertEq(nm.peakProfitPct, 50, 'fire.noMark peakProfitPct (build running max)');

    const fn = dec(fx, 'fireNaN')._pendingBuyFire;
    assertEq(fn.peakAnyBnb, 1e-8, 'fire.NaN peakAny');
    assertEq(fn.peakAnyAt, null, 'fire.NaN peakAnyAt');
    assertEq(fn.peakRelBnb, 0, 'fire.NaN peakRel');
    const fi = dec(fx, 'fireInf')._pendingBuyFire;
    assertEq(fi.peakAnyBnb, Infinity, 'fire.Inf peakAny');
    assertEq(encField(fx, 'fireInf', '_pendingBuyFire').peakAnyBnb.$jsNumber, 'Infinity', 'fire.Inf 编码');
    const fo1 = dec(fx, 'fireOverwrite1')._pendingBuyFire;
    assertEq(fo1.peakAnyBnb, 0.5, 'fire.overwrite1');
    assertEq(fo1.peakAnyAt, null, 'fire.overwrite1 at');
    const fo2 = dec(fx, 'fireOverwrite2')._pendingBuyFire;
    assertEq(fo2.peakAnyBnb, 2, 'fire.overwrite2');
    assertEq(fo2.peakRelBnb, 0, 'fire.overwrite2 peakRel');
    assertEq(dec(fx, 'fireCleared')._pendingBuyFire, null, 'fire.cleared');
    const f8n = dec(fx, 'fire8NaN')._pendingBuyFire;
    assertEq(f8n.peakAnyBnb, 0, 'fire8.NaN peakAny');
    assertEq(dec(fx, 'fire8Inf')._pendingBuyFire.peakAnyBnb, Infinity, 'fire8.Inf');

    const fp9 = dec(fx, 'fire9Pending')._pendingBuyFire;
    assertEq(fp9.peakAnyBnb, 5e-8, 'fire9.pending peakAny');
    assertEq(fp9.peakAnyAt, null, 'fire9.pending peakAnyAt');
    const f9b = dec(fx, 'fire9Build');
    assertEq(f9b.highestPriceSinceLastBuy, 5e-8, 'fire9.highestPrice');
    assertEq(f9b.mcapPeakBnb, 50, 'fire9.mcapPeak');
    assertEq(f9b.tokenAgeAtMcap40Sec, 5, 'fire9.tokenAgeAtMcap40Sec');
    assertEq(f9b.mcapRiseHalfSec, 0, 'fire9.mcapRiseHalfSec');
    assertEq(f9b.secSincePeak, 1, 'fire9.secSincePeak');
    const f9st = dec(fx, 'fire9State')._positions.get('default');
    assertEq(f9st.highestPriceSinceBuyAt, T0 + 5000, 'fire9.pos highestAt');
}

function checkPremise001(fx) {
    assertEq(dec(fx, 'premSet1'), true, 'premise.set1');
    const g1 = dec(fx, 'premGet1');
    assertEq(g1.confirmTypeId, 'mm', 'premise.get1.type');
    assertEq(g1.sinceMs, T0 + 1500, 'premise.get1.since');
    assertEq(g1.timeoutMs, 3000, 'premise.get1.timeout');
    assertEq(g1.confirmGate, true, 'premise.get1.gate');
    assertEq(g1.confirmCondition, null, 'premise.get1.cond');
    assertEq(g1.failed, false, 'premise.get1.failed');
    assertEq(g1.confirmed, false, 'premise.get1.confirmed');
    assertEq(g1.confirmedAtMs, null, 'premise.get1.confirmedAt');
    assertEq(g1.checking, false, 'premise.get1.checking');
    for (const id of ['premBadSinceNaN', 'premBadSinceInf', 'premBadTimeout0', 'premBadTimeoutNeg',
        'premBadTimeoutNaN', 'premBadTypeEmpty', 'premBadCondBlank', 'premBadCondEmpty']) {
        assertEq(dec(fx, id), false, `premise.${id}`);
    }
    assertEq(JSON.stringify(dec(fx, 'premGetAfterBad')), JSON.stringify(g1), 'premise.getAfterBad 原值保留');
    const cp = dec(fx, 'premCopyProbe');
    assertEq(cp.mutatedCopy.confirmed, true, 'premise.copy.mutated');
    assertEq(cp.mutatedCopy.confirmTypeId, '__mutated__', 'premise.copy.mutatedType');
    assertEq(cp.fresh.confirmed, false, 'premise.copy.fresh.confirmed');
    assertEq(cp.fresh.confirmTypeId, 'mm', 'premise.copy.fresh.type');
    assertEq(dec(fx, 'premSetGateFalse'), true, 'premise.setGateFalse');
    const gf = dec(fx, 'premGetGateFalse');
    assertEq(gf.confirmGate, false, 'premise.gateFalse.gate');
    assertEq(gf.confirmCondition, '  actTotalBnb >= 2.5  ', 'premise.gateFalse.cond 原样');
    assertEq(dec(fx, 'premSetWhitespaceType'), true, 'premise.setWhitespaceType');
    assertEq(dec(fx, 'premGetWhitespaceType').confirmTypeId, ' ', 'premise.whitespaceType');
    assertEq(dec(fx, 'premSetNull'), true, 'premise.setNull');
    assertEq(dec(fx, 'premGetNull'), null, 'premise.getNull');
    assertEq(dec(fx, 'premSetUndef'), true, 'premise.setUndef');
    assertEq(dec(fx, 'premGetUndef'), null, 'premise.getUndef');
    assertEq(dec(fx, 'premNonObject'), false, 'premise.nonObject');

    assertEq(dec(fx, 'premGateNullRet'), true, 'premise.gateNullRet');
    assertEq(dec(fx, 'premGateNullGet').confirmGate, true, 'premise.gateNull true');
    assertEq(dec(fx, 'premGateFalseRet'), true, 'premise.gateFalseRet');
    assertEq(dec(fx, 'premGateFalseGet').confirmGate, false, 'premise.gateFalse false');
    assertEq(dec(fx, 'premGateTrueRet'), true, 'premise.gateTrueRet');
    assertEq(dec(fx, 'premGateTrueGet').confirmGate, true, 'premise.gateTrue true');

    assertEq(dec(fx, 'premFailNowNaN').entryPremiseFailed, 0, 'premise.failNowNaN');
    assertEq(dec(fx, 'premFailNowInf').entryPremiseFailed, 0, 'premise.failNowInf（isFinite 门）');
    assertEq(dec(fx, 'premFailAtEq').entryPremiseFailed, 0, 'premise.failEq');
    assertEq(dec(fx, 'premFailAtPlus1').entryPremiseFailed, 1, 'premise.failPlus1');
    assertEq(dec(fx, 'premFailConfirmRet'), true, 'premise.failConfirmRet');
    const fcg = dec(fx, 'premFailConfirmGet');
    assertEq(fcg.confirmed, true, 'premise.failConfirmGet.confirmed');
    assertEq(fcg.confirmedAtMs, T0 + 1800, 'premise.failConfirmGet.at');
    assertEq(dec(fx, 'premFailConfirmedFactor').entryPremiseFailed, 0, 'premise.confirmedFactor');
    assertEq(dec(fx, 'premFailConfirmAgainRet'), false, 'premise.confirmAgain');
    assertEq(dec(fx, 'premFailConfirmAgainGet').confirmedAtMs, T0 + 1800, 'premise.confirmAgain at unchanged');
    assertEq(dec(fx, 'premFailAfterClear').entryPremiseFailed, 0, 'premise.afterClearFactor');

    assertEq(dec(fx, 'premFail2MarkFail'), true, 'premise.fail2.mark');
    assertEq(dec(fx, 'premFail2MarkFailAgain'), false, 'premise.fail2.markAgain');
    assertEq(dec(fx, 'premFail2GetFailed').failed, true, 'premise.fail2.getFailed');
    assertEq(dec(fx, 'premFail2FactorFailed').entryPremiseFailed, 1, 'premise.fail2.factorFailed');
    assertEq(dec(fx, 'premFail2ConfirmAfterFail'), true, 'premise.fail2.confirmAfterFail');
    const f2c = dec(fx, 'premFail2GetConfirmed');
    assertEq(f2c.confirmed, true, 'premise.fail2.confirmed');
    assertEq(f2c.failed, true, 'premise.fail2.failed retained');
    assertEq(dec(fx, 'premFail2FactorConfirmed').entryPremiseFailed, 0, 'premise.fail2.factorConfirmed');
    assertEq(dec(fx, 'premFail2MarkFailAfterConfirm'), false, 'premise.fail2.markAfterConfirm');

    assertEq(dec(fx, 'premAtConfirmNaN'), true, 'premise.atNaN.ret');
    assertEq(dec(fx, 'premAtGetNaN').confirmedAtMs, null, 'premise.atNaN.at');
    assertEq(dec(fx, 'premAtFailedAfterConfirm'), false, 'premise.atFailedAfterConfirm');
    assertEq(dec(fx, 'premAtConfirmInf'), true, 'premise.atInf.ret');
    assertEq(dec(fx, 'premAtGetInf').confirmedAtMs, null, 'premise.atInf.at');
    assertEq(dec(fx, 'premAtConfirmFrac'), true, 'premise.atFrac.ret');
    assertEq(dec(fx, 'premAtGetFrac').confirmedAtMs, T0 + 1234.5, 'premise.atFrac.at');

    assertEq(dec(fx, 'chkNoPremise'), false, 'premise.chk.noPremise');
    assertEq(dec(fx, 'chk1'), true, 'premise.chk.1');
    assertEq(dec(fx, 'chkGet1').checking, true, 'premise.chk.get1');
    assertEq(dec(fx, 'chk2'), false, 'premise.chk.2');
    assertEq(dec(fx, 'chkRelease1'), undefined, 'premise.chk.release undefined');
    assertEq(dec(fx, 'chkGet2').checking, false, 'premise.chk.get2');
    assertEq(dec(fx, 'chkMarkFailed'), true, 'premise.chk.markFailed');
    assertEq(dec(fx, 'chkAfterFailed'), true, 'premise.chk.afterFailed 不检查 failed');
    assertEq(dec(fx, 'chkGetAfterFailed').checking, true, 'premise.chk.getAfterFailed.checking');
    assertEq(dec(fx, 'chkGetAfterFailed').failed, true, 'premise.chk.getAfterFailed.failed');
    assertEq(dec(fx, 'chkConfirm'), true, 'premise.chk.confirm');
    assertEq(dec(fx, 'chkAfterConfirm'), false, 'premise.chk.afterConfirm');
    assertEq(dec(fx, 'chkRelease2'), undefined, 'premise.chk.release2 undefined');
    const cg3 = dec(fx, 'chkGet3');
    assertEq(cg3.checking, false, 'premise.chk.get3.checking');
    assertEq(cg3.confirmed, true, 'premise.chk.get3.confirmed');
    assertEq(cg3.failed, true, 'premise.chk.get3.failed');

    const clrAfterP2 = dec(fx, 'premClrStateAfterP2');
    assertEq(clrAfterP2._positions.size, 1, 'premise.clr.afterP2 positions');
    assertEq(clrAfterP2._lastPositionKey, 'p1', 'premise.clr.afterP2 last');
    if (!clrAfterP2._entryPremise) throw new Error('premise.clr.afterP2 premise 应保留');
    if (!clrAfterP2._bcArm) throw new Error('premise.clr.afterP2 arm 应保留');
    const clrAfterAll = dec(fx, 'premClrStateAfterAll');
    assertEq(clrAfterAll._positions.size, 0, 'premise.clr.afterAll positions');
    assertEq(clrAfterAll._entryPremise, null, 'premise.clr.afterAll premise');
    assertEq(clrAfterAll._bcArm, null, 'premise.clr.afterAll arm');
    assertEq(dec(fx, 'premClrGetPremise'), null, 'premise.clr.get');
    assertEq(dec(fx, 'premClrBurstView'), null, 'premise.clr.burst');
    const pe = dec(fx, 'premEmptyState');
    assertEq(pe._entryPremise, null, 'premise.empty.entryPremise');
    assertEq(pe._bcArm, null, 'premise.empty.bcArm');
    assertEq(dec(fx, 'premBuyClearFactor').entryPremiseFailed, 0, 'premise.buyClearFactor');

    assertEq(dec(fx, 'revertRet'), true, 'premise.revert.ret');
    const rs = dec(fx, 'revertState');
    assertEq(rs._bundleCountingSince, null, 'premise.revert.bundleCountingSince');
    assertEq(rs._entryBundleBuyClusters, 0, 'premise.revert.entryBundleBuyClusters');
    assertEq(rs._entryBundlePairMinGapSec, null, 'premise.revert.entryBundlePairMinGapSec');
    assertEq(rs._bundleClusterTs, null, 'premise.revert.bundleClusterTs');
    assertEq(rs._boughtByPointType, null, 'premise.revert.boughtByPointType');
    assertEq(rs._entryActTotalBnb30s, null, 'premise.revert.entryActTotalBnb30s');
    assertEq(rs._entryWeakZhuangShape, null, 'premise.revert.entryWeakZhuangShape');
    assertEq(rs._lastExitKind, 'stall', 'premise.revert keep lastExitKind');
    assertEq(rs._lastExitAt, T0 + 1000, 'premise.revert keep lastExitAt');
    assertEq(rs._lastExitWeakZhuang, 1, 'premise.revert keep lastExitWeakZhuang');
    assertEq(rs._rebought, 1, 'premise.revert keep rebought');
    if (!rs._entryPremise || rs._entryPremise.confirmTypeId !== 'mm') throw new Error('premise.revert keep premise');
    assertEq(rs._slamRing.length, 1, 'premise.revert keep slamRing');
    assertEq(rs._positions.size, 1, 'premise.revert keep positions');
    assertEq(rs._lastPositionKey, 'default', 'premise.revert keep lastPositionKey');
    const rb = dec(fx, 'revertBuild');
    assertEq(rb.boughtByPointType, null, 'premise.revertBuild.boughtByPointType');
    assertEq(rb.entryActTotalBnb30s, null, 'premise.revertBuild.entryActTotalBnb30s');
    assertEq(rb.entryWeakZhuangShape, null, 'premise.revertBuild.entryWeakZhuangShape');
    assertEq(rb.entryPremiseFailed, 0, 'premise.revertBuild.entryPremiseFailed');
    assertEq(rb.lastExitKind, 'stall', 'premise.revertBuild.lastExitKind');
    assertEq(rb.secSinceLastExit, 1, 'premise.revertBuild.secSinceLastExit');
    assertEq(rb.lastExitWeakZhuang, 1, 'premise.revertBuild.lastExitWeakZhuang');
    assertEq(rb.rebought, 1, 'premise.revertBuild.rebought');
    const rws = dec(fx, 'revertRewriteState');
    assertEq(rws._boughtByPointType, 'newType', 'premise.revert.rewriteType');
    assertEq(rws._entryActTotalBnb30s, 0, 'premise.revert.rewriteActivity 0（空事件环）');
    assertEq(rws._entryWeakZhuangShape, 1, 'premise.revert.rewriteWeak');
    const rwb = dec(fx, 'revertRewriteBuild');
    assertEq(rwb.boughtByPointType, 'newType', 'premise.revertRewriteBuild.type');
    assertEq(rwb.entryActTotalBnb30s, 0, 'premise.revertRewriteBuild.act');
    assertEq(rwb.entryWeakZhuangShape, 1, 'premise.revertRewriteBuild.weak');
    assertEq(dec(fx, 'revertUnknownRet'), false, 'premise.revert.unknown');
}

function checkEntryLatches001(fx) {
    assertEq(dec(fx, 'bptNoneBuild').boughtByPointType, null, 'latches.bptNone');
    assertEq(dec(fx, 'bptSetRet'), undefined, 'latches.bptSetRet');
    assertEq(dec(fx, 'bptSetBuild').boughtByPointType, 'mm_early_confirm', 'latches.bptSet');
    assertEq(dec(fx, 'bptSecondRet'), undefined, 'latches.bptSecondRet');
    assertEq(dec(fx, 'bptState')._boughtByPointType, 'mm_early_confirm', 'latches.bptState');
    assertEq(dec(fx, 'bptAfterRevertBuild').boughtByPointType, null, 'latches.bptAfterRevert');
    assertEq(dec(fx, 'bptRewriteState')._boughtByPointType, 'after_revert', 'latches.bptRewrite');
    assertEq(dec(fx, 'bptSpaceBuild').boughtByPointType, ' ', 'latches.bptSpace');

    assertEq(dec(fx, 'actRet'), undefined, 'latches.actRet');
    assertClose(dec(fx, 'actBuild').entryActTotalBnb30s, 6, 'latches.actBuild');
    assertClose(dec(fx, 'actState')._entryActTotalBnb30s, 6, 'latches.actState');
    assertClose(dec(fx, 'actSecondBuild').entryActTotalBnb30s, 6, 'latches.actSecond（写一次）');
    assertClose(dec(fx, 'actAfterClearBuild').entryActTotalBnb30s, 6, 'latches.actAfterClear');
    assertEq(dec(fx, 'actAfterRevertBuild').entryActTotalBnb30s, null, 'latches.actAfterRevert');
    assertClose(dec(fx, 'actRelockBuild').entryActTotalBnb30s, 6, 'latches.actRelock');
    assertEq(dec(fx, 'act0Build').entryActTotalBnb30s, 0, 'latches.act0（有证据零值）');
    assertEq(dec(fx, 'act0State')._entryActTotalBnb30s, 0, 'latches.act0State');
    assertClose(dec(fx, 'actNegBuild').entryActTotalBnb30s, 1.5, 'latches.actNeg');
    assertEq(dec(fx, 'actNaNState')._entryActTotalBnb30s, null, 'latches.actNaNState');
    assertEq(dec(fx, 'actNaNBuild').entryActTotalBnb30s, null, 'latches.actNaNBuild');
    assertEq(dec(fx, 'actInfRet'), undefined, 'latches.actInfRet');

    assertEq(dec(fx, 'weak1Build').entryWeakZhuangShape, 1, 'latches.weakTrue');
    assertEq(dec(fx, 'weak1SecondBuild').entryWeakZhuangShape, 1, 'latches.weakSecondIgnored');
    assertEq(dec(fx, 'weak1AfterClearBuild').entryWeakZhuangShape, 1, 'latches.weakAfterClear');
    assertEq(dec(fx, 'weak1AfterRevertBuild').entryWeakZhuangShape, null, 'latches.weakAfterRevert');
    assertEq(dec(fx, 'weak1RewriteBuild').entryWeakZhuangShape, 0, 'latches.weakRewrite');
    assertEq(dec(fx, 'weak0Build').entryWeakZhuangShape, 0, 'latches.weakFalse');
    assertEq(dec(fx, 'weak0State')._entryWeakZhuangShape, 0, 'latches.weakFalseState');
    assertEq(dec(fx, 'weakBadBuild').entryWeakZhuangShape, null, 'latches.weakBad');

    assertEq(dec(fx, 'exitStallRet'), undefined, 'latches.exitStallRet');
    assertEq(dec(fx, 'exitStall1900').secSinceLastExit, 0.9, 'latches.exitStall1900');
    assertEq(dec(fx, 'exitStall2234').secSinceLastExit, 1.23, 'latches.exitStall2234');
    assertEq(dec(fx, 'exitStall500').secSinceLastExit, 0, 'latches.exitStall500 clamp');
    assertEq(dec(fx, 'exitStallNaN').secSinceLastExit, null, 'latches.exitStallNaN');
    assertEq(dec(fx, 'exitStallInf').secSinceLastExit, null, 'latches.exitStallInf');
    const ds = dec(fx, 'exitDownState');
    assertEq(ds._lastExitKind, 'downtrend', 'latches.exitDownKind');
    assertEq(ds._lastExitAt, T0 + 1000, 'latches.exitDownAt 保持');
    assertEq(dec(fx, 'exitDownBuild').secSinceLastExit, 1.23, 'latches.exitDownBuild');
    assertEq(dec(fx, 'exitWeakBuild').secSinceLastExit, 0.23, 'latches.exitWeakBuild');
    assertEq(dec(fx, 'exitMmBuild').secSinceLastExit, 0.1, 'latches.exitMmBuild');
    assertEq(dec(fx, 'exitOtherBuild').secSinceLastExit, 0, 'latches.exitOtherBuild');
    const bs = dec(fx, 'exitBadState');
    assertEq(bs._lastExitKind, 'other', 'latches.exitBadKind no-op');
    assertEq(bs._lastExitAt, T0 + 3000, 'latches.exitBadAt no-op');
    assertEq(dec(fx, 'exitBadBuild').secSinceLastExit, 0, 'latches.exitBadBuild');
    const nanSt = dec(fx, 'exitStallAtNaNState');
    assertEq(nanSt._lastExitKind, 'stall', 'latches.exitStallAtNaN kind 覆盖');
    assertEq(nanSt._lastExitAt, T0 + 3000, 'latches.exitStallAtNaN at 保持');
    const infSt = dec(fx, 'exitOtherAtInfState');
    assertEq(infSt._lastExitKind, 'other', 'latches.exitOtherAtInf kind');
    assertEq(infSt._lastExitAt, T0 + 3000, 'latches.exitOtherAtInf at 保持');
    const nullKindSt = dec(fx, 'exitNullKindState');
    assertEq(nullKindSt._lastExitKind, 'other', 'latches.exitNullKind no-op');
    assertEq(nullKindSt._lastExitAt, T0 + 3000, 'latches.exitNullKind at');
    const nullAtSt = dec(fx, 'exitStallAtNullState');
    assertEq(nullAtSt._lastExitKind, 'stall', 'latches.exitStallAtNull kind');
    assertEq(nullAtSt._lastExitAt, T0 + 3000, 'latches.exitStallAtNull at 保持');
    assertEq(dec(fx, 'exitAfterClearBuild').lastExitKind, 'stall', 'latches.exitAfterClear kind');
    assertEq(dec(fx, 'exitAfterClearBuild').secSinceLastExit, 0, 'latches.exitAfterClear sec');

    assertEq(dec(fx, 'exitWeakTrueBuild').lastExitWeakZhuang, 1, 'latches.exitWeakTrue');
    assertEq(dec(fx, 'exitWeakFalseBuild').lastExitWeakZhuang, 0, 'latches.exitWeakFalse');
    assertEq(dec(fx, 'exitWeakTrue2State')._lastExitWeakZhuang, 1, 'latches.exitWeakTrue2');
    assertEq(dec(fx, 'exitWeakAfterRevertState')._lastExitWeakZhuang, 1, 'latches.exitWeakRevert 不清');
    assertEq(dec(fx, 'exitWeakAfterRevertBuild').lastExitWeakZhuang, 1, 'latches.exitWeakAfterRevertBuild');
    assertEq(dec(fx, 'exitWeakBadState')._lastExitWeakZhuang, null, 'latches.exitWeakBadState 初始 null');
    assertEq(dec(fx, 'exitWeakBadBuild').lastExitWeakZhuang, null, 'latches.exitWeakBadBuild 初始 null');
    assertEq(dec(fx, 'exitWeakBadStrState')._lastExitWeakZhuang, 1, 'latches.exitWeakBadStr JS 真值 truthy→1');
    assertEq(dec(fx, 'exitWeakBadStrBuild').lastExitWeakZhuang, 1, 'latches.exitWeakBadStrBuild JS 真值');
    assertEq(dec(fx, 'exitWeakBadUndefState')._lastExitWeakZhuang, 0, 'latches.exitWeakBadUndef JS 真值 undefined→0');
    assertEq(dec(fx, 'exitWeakBadUndefBuild').lastExitWeakZhuang, 0, 'latches.exitWeakBadUndefBuild JS 真值');
    assertEq(dec(fx, 'bptNumRet'), undefined, 'latches.bptNum JS no-op');
    assertEq(dec(fx, 'exitNullKindRet'), undefined, 'latches.exitNullKind JS no-op');

    assertEq(dec(fx, 'rebState1')._rebought, 1, 'latches.rebounded');
    assertEq(dec(fx, 'rebState2')._rebought, 1, 'latches.rebClearRevert 不清');
    assertEq(dec(fx, 'rebBuild').rebought, 1, 'latches.rebBuild');

    const la = dec(fx, 'latchAllBuild');
    assertClose(la.entryActTotalBnb30s, 0.1, 'latches.all.act');
    assertEq(la.entryWeakZhuangShape, 0, 'latches.all.weak');
    assertEq(la.entryPremiseFailed, 1, 'latches.all.fail');
    assertEq(la.boughtByPointType, 'mmm', 'latches.all.type');
    assertEq(la.lastExitKind, 'other', 'latches.all.exit');
    assertEq(la.secSinceLastExit, 0, 'latches.all.sec');
    assertEq(la.lastExitWeakZhuang, 0, 'latches.all.exitWeak');
    assertEq(la.rebought, 1, 'latches.all.reb');
    const las = dec(fx, 'latchAllState');
    assertEq(las._boughtByPointType, 'mmm', 'latches.all.state.type');
    assertEq(las._rebought, 1, 'latches.all.state.reb');

    for (const kind of ['markBoughtByPointType', 'markEntryActivity', 'markEntryWeakZhuang', 'markLastExitKind',
        'markLastExitWeakZhuang', 'markRebought', 'markBuyFire', 'clearBuyFire', 'clearBuyState', 'clearBurstCooldown']) {
        assertEq(dec(fx, `noState_${kind}_0xunknown`), undefined, `latches.noState.${kind}`);
    }
    assertEq(dec(fx, 'noState_armBurstCooldown_0xunknown'), false, 'latches.noState.arm');
}

function checkPartialSeed001(fx) {
    const bst = dec(fx, 'seedBState');
    assertEq(bst._positions.get('default') && Object.keys(bst._positions.get('default')).join(','), 'buyTime', 'partial.seedBState 仅 1 键');
    const bb = dec(fx, 'seedBBuild');
    assertHasAllT4f(bb, 'partial.seedBBuild');
    assertOwnUndef(bb, 'buyPrice', 'partial.seedB.buyPrice');
    assertOwnUndef(bb, 'buyPriceBnb', 'partial.seedB.buyPriceBnb');
    assertEq(bb.buySignalAt, T0 + 1200, 'partial.seedB.buySignalAt');
    assertEq(bb.buyExecutedAt, T0 + 1200, 'partial.seedB.buyExecutedAt');
    assertEq(bb.buyExecutedPriceBnb, null, 'partial.seedB.buyExecutedPriceBnb');
    assertEq(bb.holdDuration, 60.8, 'partial.seedB.holdDuration');
    assertEq(bb.realHoldDuration, 60.8, 'partial.seedB.realHoldDuration');
    assertEq(bb.profitPercent, 0, 'partial.seedB.profitPercent');
    assertNaN(bb, 'highestPriceSinceLastBuy', 'partial.seedB.highestPriceSinceLastBuy');
    assertEq(bb.drawdownFromHighestSinceLastBuy, null, 'partial.seedB.drawdown');
    assertEq(bb.peakMarketCapSinceLastBuy, null, 'partial.seedB.peakMarketCap');
    assertEq(bb.entryMarketCap, null, 'partial.seedB.entryMarketCap');
    assertOwnUndef(bb, 'highestHolderCountSinceLastBuy', 'partial.seedB.highestHolderCount');
    assertEq(bb.holderDrawdownFromHighestSinceLastBuy, null, 'partial.seedB.holderDrawdown');
    assertEq(bb.peakProfitPct, 0, 'partial.seedB.peakProfitPct');
    assertEq(bb.secSincePeak, null, 'partial.seedB.secSincePeak');
    assertEq(bb.mcapPeakBnb, null, 'partial.seedB.mcapPeakBnb');
    assertEq(bb.secSinceMcapPeak, null, 'partial.seedB.secSinceMcapPeak');
    assertEq(bb.mcapRiseHalfSec, null, 'partial.seedB.mcapRiseHalfSec');
    assertEq(bb.tokenAgeAtMcap40Sec, null, 'partial.seedB.tokenAge');
    assertEq(bb.sinceEntryEqualBundleWallets, 0, 'partial.seedB.sinceEntryEqual');
    assertEq(bb.sinceEntryFamousNearLaunchBuys, 0, 'partial.seedB.sinceEntryNear');
    assertEq(bb.secSinceEntrySmallSellBundle, null, 'partial.seedB.secESB');
    assertEq(bb.entrySmallSellBundleWallets, 0, 'partial.seedB.esbWallets');

    const bh = dec(fx, 'seedBHolder');
    assertEq(Object.keys(bh).length, 30, 'partial.seedBHolder 30 键');
    assertOwnUndef(bh, 'buyPrice', 'partial.seedBHolder.buyPrice');
    assertOwnUndef(bh, 'buyPriceBnb', 'partial.seedBHolder.buyPriceBnb');
    assertOwnUndef(bh, 'highestPriceSinceLastBuyBnb', 'partial.seedBHolder.highestBnb');
    assertOwnUndef(bh, 'highestHolderCountSinceLastBuy', 'partial.seedBHolder.highestHolders');
    assertNaN(bh, 'highestPriceSinceLastBuy', 'partial.seedBHolder.highestPrice');
    const bo = dec(fx, 'seedBOpen');
    assertEq(bo.length, 1, 'partial.seedBOpen len');
    assertEq(bo[0].positionKey, 'default', 'partial.seedBOpen key');
    assertEq(Object.keys(bo[0]).length, 31, 'partial.seedBOpen 31 键');
    assertOwnUndef(bo[0], 'buyPrice', 'partial.seedBOpen.buyPrice');
    assertNaN(bo[0], 'highestPriceSinceLastBuy', 'partial.seedBOpen.highestPrice');
    assertEq(bo[0].holdDuration, 60.8, 'partial.seedBOpen.holdDuration');
    assertEq(dec(fx, 'seedBFb'), null, 'partial.seedBFb');
    assertEq(dec(fx, 'seedBPostBuy'), null, 'partial.seedBPostBuy');
    assertEq(dec(fx, 'seedBPostWash'), null, 'partial.seedBPostWash');
    assertEq(JSON.stringify(dec(fx, 'seedBPostRt')), JSON.stringify({ anchorMs: T0 + 1200, rtWaveMax: 0 }), 'partial.seedBPostRt');
    assertEq(JSON.stringify(dec(fx, 'seedBPostRtNow')), JSON.stringify({ anchorMs: T0 + 1200, rtWaveMax: 0 }), 'partial.seedBPostRtNow');
    assertEq(dec(fx, 'seedBSlam'), null, 'partial.seedBSlam');

    const bcs = dec(fx, 'seedBClearState')._positions.get('default');
    assertEq(Object.keys(bcs).length, 3, 'partial.seedBClearState 键数 3');
    if (!('buyTime' in bcs) || bcs._fbExitAt !== null || bcs._fbExitWallet !== null) {
        throw new Error(`partial.seedBClearState 键/值异常 ${JSON.stringify(bcs)}`);
    }
    assertEq(encField(fx, 'seedBClearState', '_positions').$jsMap[0][1]._fbExitAt, null, 'partial.seedBClearState _fbExitAt present null');
    assertEq(encField(fx, 'seedBClearState', '_positions').$jsMap[0][1]._fbExitWallet, null, 'partial.seedBClearState _fbExitWallet present null');
    assertEq(dec(fx, 'seedBClearFbGet'), null, 'partial.seedBClearFbGet');

    const cst = dec(fx, 'seedCState')._positions.get('default');
    assertEq(Object.keys(cst).join(','), 'buyTime,buySignalAt,buyPriceBnb', 'partial.seedCState 3 键');
    const cb = dec(fx, 'seedCBuild');
    assertEq(cb.buyPrice, 1e-8, 'partial.seedC.buyPrice');
    assertEq(cb.buyPriceBnb, 1e-8, 'partial.seedC.buyPriceBnb');
    assertEq(cb.holdDuration, 60.8, 'partial.seedC.holdDuration');
    assertEq(cb.realHoldDuration, 60.8, 'partial.seedC.realHoldDuration');
    assertEq(cb.profitPercent, 0, 'partial.seedC.profitPercent');
    assertNaN(cb, 'highestPriceSinceLastBuy', 'partial.seedC.highestPrice');
    assertEq(cb.drawdownFromHighestSinceLastBuy, null, 'partial.seedC.drawdown');
    assertEq(cb.peakMarketCapSinceLastBuy, null, 'partial.seedC.peakMarketCap');
    assertEq(cb.entryMarketCap, null, 'partial.seedC.entryMarketCap');
    assertOwnUndef(cb, 'highestHolderCountSinceLastBuy', 'partial.seedC.highestHolder');
    assertEq(cb.peakProfitPct, 0, 'partial.seedC.peakProfitPct');
    assertEq(cb.tokenAgeAtMcap40Sec, null, 'partial.seedC.tokenAge');
    assertEq(dec(fx, 'seedCHolder').highestPriceSinceLastBuyBnb, undefined, 'partial.seedCHolder.highestBnb');
    assertEq(Object.keys(dec(fx, 'seedCOpen')[0]).length, 31, 'partial.seedCOpen 31 键');
    const cts = dec(fx, 'seedCTickState')._positions.get('default');
    assertEq(Object.keys(cts).join(','), 'buyTime,buySignalAt,buyPriceBnb', 'partial.seedCTickState 仍 3 键');
    const ctb = dec(fx, 'seedCTickBuild');
    assertEq(ctb.profitPercent, 100, 'partial.seedC.tick.profit');
    assertEq(ctb.peakProfitPct, 0, 'partial.seedC.tick.peakProfitPct（undefined 不推进）');
    assertNaN(ctb, 'highestPriceSinceLastBuy', 'partial.seedC.tick.highest');
    assertEq(ctb.drawdownFromHighestSinceLastBuy, null, 'partial.seedC.tick.drawdown');
    assertOwnUndef(ctb, 'highestHolderCountSinceLastBuy', 'partial.seedC.tick.highestHolder');
    assertEq(ctb.tokenAgeAtMcap40Sec, null, 'partial.seedC.tick.tokenAge');

    assertEq(dec(fx, 'seedPeakMissBuild').peakProfitPct, 0, 'partial.peakMiss');
    assertEq(dec(fx, 'seedPeakNullBuild').peakProfitPct, 100, 'partial.peakNull（null → p>0 写）');

    const est = dec(fx, 'seedEState')._positions.get('default');
    assertEq(Object.keys(est).length, 5, 'partial.seedEState 5 键');
    assertEq(est._pwRtWaveGroups.get('300|300'), 2, 'partial.seedEState groups');
    assertEq(est._pwRtWaveMax, 2, 'partial.seedEState max');
    assertEq(dec(fx, 'seedEBuild').buyPrice, 1e-8, 'partial.seedE.build');
    assertEq(dec(fx, 'seedERt').rtWaveMax, 2, 'partial.seedE.rt');
    assertEq(dec(fx, 'seedERtAt10000').rtWaveMax, 2, 'partial.seedE.rt10000');
    assertEq(dec(fx, 'seedERtOver').rtWaveMax, 0, 'partial.seedE.rtOver');
    assertEq(dec(fx, 'seedERtBefore').rtWaveMax, 0, 'partial.seedE.rtBefore');
    assertEq(dec(fx, 'seedERtNull'), null, 'partial.seedE.rtNull');
    assertEq(dec(fx, 'seedERtNaN'), null, 'partial.seedE.rtNaN');
    assertEq(dec(fx, 'seedERtInf'), null, 'partial.seedE.rtInf');
    assertEq(dec(fx, 'seedERtNegInf'), null, 'partial.seedE.rtNegInf');
    assertEq(dec(fx, 'seedERtFallback').rtWaveMax, 2, 'partial.seedE.rtFallback');

    const ns = dec(fx, 'seedNullState')._positions.get('default');
    const nsKeys = Object.keys(ns).join(',');
    assertEq(Object.keys(ns).length, 6, 'partial.seedNullState 6 键');
    if (nsKeys !== 'buyTime,buySignalAt,buyPriceBnb,highestPriceSinceBuyBnb,highestPriceSinceBuyAt,mcap40TokenAgeSec') {
        throw new Error(`partial.seedNullState 键序异常: ${nsKeys}`);
    }
    assertEq(ns.highestPriceSinceBuyBnb, 5e-8, 'partial.seedNullState highest');
    assertEq(ns.highestPriceSinceBuyAt, T0 + 2200, 'partial.seedNullState highestAt');
    assertEq(ns.mcap40TokenAgeSec, 2.2, 'partial.seedNullState mcap40');
    assertEq(dec(fx, 'seedNullBuild').tokenAgeAtMcap40Sec, 2.2, 'partial.seedNullBuild.tokenAge');
    const ns2 = dec(fx, 'seedNull2State')._positions.get('default');
    assertEq(Object.keys(ns2).length, 6, 'partial.seedNull2State 6 键');
    assertEq(ns2.highestPriceSinceBuyBnb, 5e-8, 'partial.seedNull2State highest');
    assertEq(ns2.highestPriceSinceBuyAt, T0 + 2200, 'partial.seedNull2State highestAt');
    assertEq(ns2.mcap40TokenAgeSec, 2.2, 'partial.seedNull2State mcap40');
    const ls = dec(fx, 'seedLowState')._positions.get('default');
    assertEq(Object.keys(ls).length, 5, 'partial.seedLowState 5 键');
    assertEq(ls.highestPriceSinceBuyBnb, 2e-8, 'partial.seedLowState highest');
    assertEq(ls.highestPriceSinceBuyAt, T0 + 2200, 'partial.seedLowState highestAt');
    if ('mcap40TokenAgeSec' in ls) throw new Error('partial.seedLowState 不应新增 mcap40');
    assertEq(dec(fx, 'seedLowBuild').tokenAgeAtMcap40Sec, null, 'partial.seedLowBuild.tokenAge');
    assertClose(dec(fx, 'seedLowBuild').highestPriceSinceLastBuy, 2e-8 * 1, 'partial.seedLowBuild.highestPrice', 1e-15);
    const ls2 = dec(fx, 'seedLow2State')._positions.get('default');
    assertEq(Object.keys(ls2).length, 6, 'partial.seedLow2State 6 键');
    assertEq(ls2.mcap40TokenAgeSec, null, 'partial.seedLow2State mcap40 null');

    const us = dec(fx, 'seedUndefState')._positions.get('default');
    assertEq(Object.keys(us).length, 4, 'partial.seedUndefState 4 键');
    assertOwnUndef(us, 'highestPriceSinceBuyBnb', 'partial.seedUndefState.highest');
    if ('highestPriceSinceBuyAt' in us || 'mcap40TokenAgeSec' in us) throw new Error('partial.seedUndefState 不应新增键');
    assertEq(encField(fx, 'seedUndefState', '_positions').$jsMap[0][1].highestPriceSinceBuyBnb.$jsUndefined, true, 'partial.seedUndefState 编码 $jsUndefined');
    assertEq(dec(fx, 'seedUndefBuild').tokenAgeAtMcap40Sec, null, 'partial.seedUndefBuild.tokenAge');
    assertNaN(dec(fx, 'seedUndefBuild'), 'highestPriceSinceLastBuy', 'partial.seedUndefBuild.highest');

    const hn = dec(fx, 'seedHNullState')._positions.get('default');
    assertEq(Object.keys(hn).length, 5, 'partial.seedHNullState 5 键');
    assertEq(hn.highestHoldersSinceBuy, 5, 'partial.seedHNullState highest');
    assertEq(hn.highestHoldersSinceBuyAt, T0 + 2200, 'partial.seedHNullState highestAt');
    const hnb = dec(fx, 'seedHNullBuild');
    assertEq(hnb.highestHolderCountSinceLastBuy, 5, 'partial.seedHNullBuild.highest');
    assertEq(hnb.holderDrawdownFromHighestSinceLastBuy, 0, 'partial.seedHNullBuild.dd');
    const hm = dec(fx, 'seedHMissState')._positions.get('default');
    assertEq(Object.keys(hm).length, 3, 'partial.seedHMissState 3 键');
    const hmb = dec(fx, 'seedHMissBuild');
    assertOwnUndef(hmb, 'highestHolderCountSinceLastBuy', 'partial.seedHMissBuild.highest');
    assertEq(hmb.holderDrawdownFromHighestSinceLastBuy, null, 'partial.seedHMissBuild.dd');

    assertEq(dec(fx, 'seedUsdBuild').buyPrice, 1e-8, 'partial.seedUsd.buyPrice');
    assertEq(Object.keys(dec(fx, 'seedUsdState')._positions.get('default')).length, 4, 'partial.seedUsdState 4 键');
    assertEq(dec(fx, 'seedGetNullFb'), null, 'partial.seedGetNullFb');
    assertEq(dec(fx, 'seedGetNullPostBuy'), null, 'partial.seedGetNullPostBuy');
    assertEq(dec(fx, 'seedGetNullPostWash'), null, 'partial.seedGetNullPostWash');
    assertEq(JSON.stringify(dec(fx, 'seedGetNullPostRt')), JSON.stringify({ anchorMs: T0 + 1000, rtWaveMax: 0 }), 'partial.seedGetNullPostRt');
}

function checkHardexitFb001(fx) {
    const FIRE = T0 + 5000;
    const init = dec(fx, 'fb1InitState');
    assertEq(init._firstBlockBuyerBnb.size, 5, 'fb1.init map size');
    assertEq([...init._firstBlockBuyerBnb.keys()].join(','), 'wDev,wDev2,wDev3,wSmall,wSoldPre', 'fb1.init map 顺序');
    assertEq(init._firstBlockBuyerBnb.get('wDev'), 0.2, 'fb1.init wDev');
    assertEq(init._firstBlockBuyerBnb.get('wSoldPre'), 0.2, 'fb1.init wSoldPre 累计（无门槛）');
    const p0 = init._positions.get('default');
    assertEq([...p0._fbExitWatch].join(','), 'wDev,wDev2,wDev3', 'fb1.init watch');
    assertEq(dec(fx, 'fb1InitGet'), null, 'fb1.initGet');
    assertEq(dec(fx, 'fb1PartialGet'), null, 'fb1.partialGet');
    assertEq(JSON.stringify(dec(fx, 'fb1HitGet')), JSON.stringify({ atMs: FIRE + 2000, wallet: 'wDev' }), 'fb1.hit');
    assertEq(dec(fx, 'fb1HitState')._positions.get('default')._fbExitAt, FIRE + 2000, 'fb1.hitState at');
    assertEq(dec(fx, 'fb1HitState')._positions.get('default')._fbExitWallet, 'wDev', 'fb1.hitState wallet');
    assertEq(JSON.stringify(dec(fx, 'fb1WriteOnceGet')), JSON.stringify({ atMs: FIRE + 2000, wallet: 'wDev' }), 'fb1.writeOnce');
    assertEq(dec(fx, 'fb1ClearRet'), undefined, 'fb1.clearRet');
    assertEq(dec(fx, 'fb1AfterClearGet'), null, 'fb1.afterClearGet');
    const acs = dec(fx, 'fb1AfterClearState')._positions.get('default');
    assertEq(acs._fbExitAt, null, 'fb1.afterClearState at');
    assertEq(acs._fbExitWallet, null, 'fb1.afterClearState wallet');
    assertEq(JSON.stringify(dec(fx, 'fb1RelockGet')), JSON.stringify({ atMs: FIRE + 2500, wallet: 'wDev3' }), 'fb1.relock');
    assertEq(dec(fx, 'fb1ClearPosRet'), undefined, 'fb1.clearPosRet');
    assertEq(dec(fx, 'fb1AfterClearPosGet'), null, 'fb1.afterClearPosGet');
    assertEq(dec(fx, 'fb1RebackState')._positions.get('default')._fbExitWatch.size, 0, 'fb1.reback watch 空');
    assertEq(dec(fx, 'fb1RebackGet'), null, 'fb1.rebackGet');

    const F2 = T0 + 5000;
    assertEq(JSON.stringify(dec(fx, 'fb1bHitGet')), JSON.stringify({ atMs: F2 + 1000, wallet: 'wDev' }), 'fb1b.hit');
    assertEq(dec(fx, 'fb1bAfterClearGet'), null, 'fb1b.afterClearGet');
    assertEq([...dec(fx, 'fb1bRebackState')._positions.get('default')._fbExitWatch].join(','), 'wKeep', 'fb1b.reback watch');
    assertEq(JSON.stringify(dec(fx, 'fb1bRebackHitGet')), JSON.stringify({ atMs: F2 + 6000, wallet: 'wKeep' }), 'fb1b.rebackHit');

    assertEq(dec(fx, 'fb2HitGet').atMs, FIRE + 3000, 'fb2.dt3000 触发');
    assertEq(dec(fx, 'fb3Get'), null, 'fb3.dt3001 不触发');
    assertEq(dec(fx, 'fb4Get'), null, 'fb4.ts<entry 不触发');
    assertEq(dec(fx, 'fb5Get').atMs, FIRE + 1000, 'fb5.buySignalAt 优先触发');
    assertEq(dec(fx, 'fb6Get'), null, 'fb6.buySignalAt 优先超窗');
    assertEq(dec(fx, 'fb7aGet').wallet, 'wDev', 'fb7a.rtApproxEq 命中');
    assertEq(dec(fx, 'fb7bGet'), null, 'fb7b.rtApproxEq 出界不触发');

    const rawSt = dec(fx, 'fbrawState');
    assertEq([...rawSt._firstBlockBuyerBnb.keys()].join(','), '0xAbC', 'fbraw.map raw key');
    assertEq(rawSt._firstBlockBuyerBnb.get('0xAbC'), 0.1, 'fbraw.0.1 边界');
    assertEq([...rawSt._positions.get('default')._fbExitWatch].join(','), '0xAbC', 'fbraw.watch raw');
    assertEq(dec(fx, 'fbrawLowerGet'), null, 'fbraw.lower 不触发');
    assertEq(JSON.stringify(dec(fx, 'fbrawUpperGet')), JSON.stringify({ atMs: FIRE + 1500, wallet: '0xAbC' }), 'fbraw.upper 触发');
    assertEq(dec(fx, 'fbminState')._positions.get('default')._fbExitWatch.size, 0, 'fbmin.watch 空');
    assertEq(dec(fx, 'fbminGet'), null, 'fbmin.get');
    assertEq(dec(fx, 'fbpartHalfGet'), null, 'fbpart.half');
    assertEq(dec(fx, 'fbpartFullGet').atMs, FIRE + 1500, 'fbpart.full');

    assertEq(JSON.stringify(dec(fx, 'fbDefHit')), JSON.stringify(dec(fx, 'fbDirHit')), 'fbdefer≡direct hit');
    assertEq(dec(fx, 'fbBnb0State')._firstBlockBuyerBnb.size, 0, 'fbbnb0 map 空（bnb=0/卖单不累计）');
    assertEq(dec(fx, 'fbBnb0State')._positions.get('default')._fbExitWatch.size, 0, 'fbbnb0 watch 空');
    assertEq(dec(fx, 'fbBnb0Get'), null, 'fbbnb0.get');
    assertEq(dec(fx, 'fbDefHit').wallet, 'wDev', 'fbDefHit.wallet');
    assertEq(dec(fx, 'fbDefHit').atMs, FIRE + 2000, 'fbDefHit.atMs');
    const defBefore = dec(fx, 'fbDefStateBefore');
    assertEq(defBefore._firstBlockBuyerBnb.get('wDev'), 0.2, 'fbdefer.before map');
    assertEq([...defBefore._positions.get('default')._fbExitWatch].join(','), 'wDev', 'fbdefer.before watch');

    assertEq(dec(fx, 'fbFbDefaultGet'), null, 'fbfb.default 优先 default（p1 未锁）');
    assertEq(dec(fx, 'fbFbP2Get').wallet, 'wDev', 'fbfb.p2');
    assertEq(dec(fx, 'fbFbUnknownGet').atMs, T0 + 6000, 'fbfb.unknown fallback last');
    const fbState = dec(fx, 'fbFbState')._positions;
    assertEq(fbState.get('default')._fbExitAt, null, 'fbfb.p1 未锁');
    assertEq(fbState.get('p2')._fbExitAt, T0 + 6000, 'fbfb.p2 锁');
    assertEq(dec(fx, 'fbFbClearUnknownRet'), undefined, 'fbfb.clearUnknownRet');
    assertEq(dec(fx, 'fbFbP2AfterClearGet'), null, 'fbfb.p2 after clear');
    assertEq(dec(fx, 'fbFbDefaultAfterClearGet'), null, 'fbfb.default after clear');
}

function checkHardexitPostfill001(fx) {
    const eqObj = (a, b, label) => {
        const cmp = (x, y, path) => {
            if (typeof x === 'number' && typeof y === 'number') {
                if (!(Object.is(x, y) || Math.abs(x - y) <= 1e-9)) {
                    throw new Error(`${label}${path}: 期望≈${y} 实际 ${x}`);
                }
                return;
            }
            if (x === null || y === null || typeof x !== 'object' || typeof y !== 'object') {
                if (!Object.is(x, y)) throw new Error(`${label}${path}: 期望 ${JSON.stringify(y)} 实际 ${JSON.stringify(x)}`);
                return;
            }
            if (Array.isArray(x) !== Array.isArray(y)) throw new Error(`${label}${path}: 数组类型不符`);
            const kx = Object.keys(x), ky = Object.keys(y);
            if (kx.length !== ky.length) throw new Error(`${label}${path}: 键数不符 ${kx} vs ${ky}`);
            for (let i = 0; i < kx.length; i++) {
                if (kx[i] !== ky[i]) throw new Error(`${label}${path}: 键序不符 ${kx[i]} vs ${ky[i]}`);
                cmp(x[kx[i]], y[ky[i]], `${path}.${kx[i]}`);
            }
        };
        cmp(a, b, '');
    };
    eqObj(dec(fx, 'nb0'), { anchorMs: T0 + 19300, cumBuyBnb: 0 }, 'postfill.nb0');
    eqObj(dec(fx, 'nbSameSec'), { anchorMs: T0 + 19300, cumBuyBnb: 0 }, 'postfill.nbSameSec');
    eqObj(dec(fx, 'nbBeforeAnchorSec'), { anchorMs: T0 + 19300, cumBuyBnb: 0 }, 'postfill.nbBeforeAnchorSec');
    eqObj(dec(fx, 'nbAfterFirst'), { anchorMs: T0 + 19300, cumBuyBnb: 0.2 }, 'postfill.nbAfterFirst');
    eqObj(dec(fx, 'nbAfterSell'), { anchorMs: T0 + 19300, cumBuyBnb: 0.2 }, 'postfill.nbAfterSell');
    eqObj(dec(fx, 'nbAccum'), { anchorMs: T0 + 19300, cumBuyBnb: 0.3 }, 'postfill.nbAccum');
    eqObj(dec(fx, 'nbZeroBuy'), { anchorMs: T0 + 19300, cumBuyBnb: 0.3 }, 'postfill.nbZeroBuy');
    const nbs = dec(fx, 'nbState')._positions.get('default');
    assertEq(nbs._nbAnchorMs, T0 + 19300, 'postfill.nb.state anchor');
    assertClose(nbs._nbCumBnb, 0.3, 'postfill.nb.state cum', 1e-12);

    eqObj(dec(fx, 'nb2P1'), { anchorMs: T0 + 1000, cumBuyBnb: 0 }, 'postfill.nb2.p1');
    eqObj(dec(fx, 'nb2P2'), { anchorMs: T0 + 5000, cumBuyBnb: 0.1 }, 'postfill.nb2.p2');
    eqObj(dec(fx, 'nb2DefaultFallback'), { anchorMs: T0 + 5000, cumBuyBnb: 0.1 }, 'postfill.nb2.default fallback');
    eqObj(dec(fx, 'nb2P2AfterClearFallback'), { anchorMs: T0 + 1000, cumBuyBnb: 0 }, 'postfill.nb2.p2 fallback after clear');
    eqObj(dec(fx, 'nb2DefaultAfterClear'), { anchorMs: T0 + 1000, cumBuyBnb: 0 }, 'postfill.nb2.default after clear');
    assertEq(dec(fx, 'nb2State')._lastPositionKey, 'p1', 'postfill.nb2.last');

    eqObj(dec(fx, 'nb3BeforeReset'), { anchorMs: T0 + 1000, cumBuyBnb: 0.2 }, 'postfill.nb3.before');
    eqObj(dec(fx, 'nb3AfterReset'), { anchorMs: T0 + 5000, cumBuyBnb: 0 }, 'postfill.nb3.reset');
    eqObj(dec(fx, 'nb3SameSecAfterReset'), { anchorMs: T0 + 5000, cumBuyBnb: 0 }, 'postfill.nb3.sameSec');
    eqObj(dec(fx, 'nb3AfterNextSec'), { anchorMs: T0 + 5000, cumBuyBnb: 0.1 }, 'postfill.nb3.nextSec');

    const nbDir = dec(fx, 'nbdirectStats');
    const nbDef = dec(fx, 'nbdeferStats');
    eqObj(nbDir, { anchorMs: T0 + 1000, cumBuyBnb: 0.3 }, 'postfill.nbdirect');
    eqObj(nbDef, nbDir, 'postfill.nbdefer≡direct');
    assertClose(dec(fx, 'nbdeferState')._positions.get('default')._nbCumBnb, 0.3, 'postfill.nbdefer state cum', 1e-12);
    eqObj(dec(fx, 'nbNaNStats'), { anchorMs: T0 + 1000, cumBuyBnb: 0 }, 'postfill.nbNaN');
    eqObj(dec(fx, 'nbZeroAnchorStats'), { anchorMs: 0, cumBuyBnb: 0.5 }, 'postfill.nbZeroAnchor');

    eqObj(dec(fx, 'wash0'), { anchorMs: T0 + 2000, pairCountDelta: 0 }, 'postfill.wash0');
    eqObj(dec(fx, 'washDelta'), { anchorMs: T0 + 2000, pairCountDelta: 3 }, 'postfill.washDelta');
    eqObj(dec(fx, 'washClamp'), { anchorMs: T0 + 2000, pairCountDelta: 0 }, 'postfill.washClamp');
    assertEq(dec(fx, 'washState')._positions.get('default')._pwPairCountAtFill, 2, 'postfill.wash.state');
    eqObj(dec(fx, 'wash2P2'), { anchorMs: T0 + 2000, pairCountDelta: 2 }, 'postfill.wash2.p2');
    eqObj(dec(fx, 'wash2P1'), { anchorMs: T0 + 1000, pairCountDelta: 4 }, 'postfill.wash2.p1');
    eqObj(dec(fx, 'wash2DefaultFallback'), { anchorMs: T0 + 2000, pairCountDelta: 2 }, 'postfill.wash2.default');
    eqObj(dec(fx, 'wash2P2AfterClearFallback'), { anchorMs: T0 + 1000, pairCountDelta: 4 }, 'postfill.wash2.p2 fallback');
    eqObj(dec(fx, 'wash3Reentry'), { anchorMs: T0 + 5000, pairCountDelta: 0 }, 'postfill.wash3.reentry');
    eqObj(dec(fx, 'wash3SameKeyReset'), { anchorMs: T0 + 6000, pairCountDelta: 0 }, 'postfill.wash3.sameKeyReset');
    eqObj(dec(fx, 'wash3Delta'), { anchorMs: T0 + 6000, pairCountDelta: 2 }, 'postfill.wash3.delta');
    eqObj(dec(fx, 'washMissStats'), { anchorMs: null, pairCountDelta: 3 }, 'postfill.washMiss');
    assertEq(dec(fx, 'washNullStats'), null, 'postfill.washNull');

    eqObj(dec(fx, 'rtReadOmitted'), { anchorMs: T0 + 1000, rtWaveMax: 3 }, 'postfill.rtRead.omitted');
    eqObj(dec(fx, 'rtReadUndef'), { anchorMs: T0 + 1000, rtWaveMax: 3 }, 'postfill.rtRead.undef');
    assertEq(dec(fx, 'rtReadNull'), null, 'postfill.rtRead.null');
    assertEq(dec(fx, 'rtReadNaN'), null, 'postfill.rtRead.NaN');
    assertEq(dec(fx, 'rtReadInf'), null, 'postfill.rtRead.Inf');
    assertEq(dec(fx, 'rtReadNegInf'), null, 'postfill.rtRead.NegInf');
    eqObj(dec(fx, 'rtReadAt0'), { anchorMs: T0 + 1000, rtWaveMax: 3 }, 'postfill.rtRead.at0');
    eqObj(dec(fx, 'rtReadAt10000'), { anchorMs: T0 + 1000, rtWaveMax: 3 }, 'postfill.rtRead.at10000');
    eqObj(dec(fx, 'rtReadOver'), { anchorMs: T0 + 1000, rtWaveMax: 0 }, 'postfill.rtRead.over');
    eqObj(dec(fx, 'rtReadBefore'), { anchorMs: T0 + 1000, rtWaveMax: 0 }, 'postfill.rtRead.before');
    eqObj(dec(fx, 'rtReadFallback'), { anchorMs: T0 + 1000, rtWaveMax: 3 }, 'postfill.rtRead.fallback');
    const rrs = dec(fx, 'rtReadState')._positions.get('default');
    assertEq(rrs._pwRtWaveGroups.get('300|300'), 3, 'postfill.rtRead.state groups');
    assertEq(rrs._pwRtWaveMax, 3, 'postfill.rtRead.state max');
    assertEq(dec(fx, 'rtReadBuyTimeNull'), null, 'postfill.rtRead.buyTimeNull');
    eqObj(dec(fx, 'rtReadMissingMax'), { anchorMs: T0 + 1000, rtWaveMax: 0 }, 'postfill.rtRead.missingMax');

    const rrAfterBuy = dec(fx, 'rtRealAfterBuy')._positions.get('default');
    assertEq(rrAfterBuy._pwRtWaveGroups.size, 0, 'postfill.rtReal.afterBuy groups');
    eqObj(dec(fx, 'rtRealAfter1'), { anchorMs: T0 + 1000, rtWaveMax: 1 }, 'postfill.rtReal.after1');
    eqObj(dec(fx, 'rtRealAfter2'), { anchorMs: T0 + 1000, rtWaveMax: 2 }, 'postfill.rtReal.after2');
    eqObj(dec(fx, 'rtRealAfter4'), { anchorMs: T0 + 1000, rtWaveMax: 4 }, 'postfill.rtReal.after4');
    const rr4 = dec(fx, 'rtRealState4')._positions.get('default');
    eqObj([...rr4._pwRtWaveGroups.entries()], [['300|300', 4]], 'postfill.rtReal.state4 groups');
    assertEq(rr4._pwRtWaveMax, 4, 'postfill.rtReal.state4 max');
    eqObj(dec(fx, 'rtRealAfterNextBlock'), { anchorMs: T0 + 1000, rtWaveMax: 4 }, 'postfill.rtReal.nextBlock');
    const rrN = dec(fx, 'rtRealStateNext')._positions.get('default');
    eqObj([...rrN._pwRtWaveGroups.entries()], [['300|300', 4], ['300|301', 1]], 'postfill.rtReal.stateNext groups');
    assertEq(rrN._pwRtWaveMax, 4, 'postfill.rtReal.stateNext max');

    eqObj(dec(fx, 'rtCrossStats'), { anchorMs: T0 + 1000, rtWaveMax: 0 }, 'postfill.rtCross');
    assertEq(dec(fx, 'rtCrossState')._positions.get('default')._pwRtWaveGroups.size, 0, 'postfill.rtCross groups');
    eqObj(dec(fx, 'rtVtStats'), { anchorMs: T0 + 1000, rtWaveMax: 1 }, 'postfill.rtVt');
    assertEq(dec(fx, 'rtVtState')._positions.get('default')._pwRtWaveGroups.get('300|300'), 1, 'postfill.rtVt group');
    eqObj(dec(fx, 'rtVt2Stats'), { anchorMs: T0 + 1000, rtWaveMax: 0 }, 'postfill.rtVt2');
    assertEq(dec(fx, 'rtVt2State')._positions.get('default')._pwRtWaveGroups.size, 0, 'postfill.rtVt2 groups');
    eqObj(dec(fx, 'rtTsStats'), { anchorMs: T0 + 1000, rtWaveMax: 1 }, 'postfill.rtTs');
    eqObj(dec(fx, 'rtWinStats'), { anchorMs: T0 + 1000, rtWaveMax: 2 }, 'postfill.rtWin');
    assertEq(dec(fx, 'rtWinState')._positions.get('default')._pwRtWaveMax, 2, 'postfill.rtWin state');
    eqObj(dec(fx, 'rtMultiP1'), { anchorMs: T0 + 1000, rtWaveMax: 1 }, 'postfill.rtMulti.p1');
    eqObj(dec(fx, 'rtMultiP2'), { anchorMs: T0 + 50000, rtWaveMax: 0 }, 'postfill.rtMulti.p2');
    const rtm = dec(fx, 'rtMultiState')._positions;
    assertEq(rtm.get('p1')._pwRtWaveMax, 1, 'postfill.rtMulti.state p1');
    assertEq(rtm.get('p2')._pwRtWaveGroups.size, 0, 'postfill.rtMulti.state p2 groups');
    eqObj(dec(fx, 'rtNoBStats'), { anchorMs: T0 + 1000, rtWaveMax: 0 }, 'postfill.rtNoB');
    assertEq(dec(fx, 'rtNoBState')._positions.get('default')._pwRtWaveGroups.size, 0, 'postfill.rtNoB groups');
    assertEq(dec(fx, 'rtClearStats'), null, 'postfill.rtClear');
}

function checkEarlySlam001(fx) {
    const hit = dec(fx, 'slamHit');
    const hit2 = dec(fx, 'slamHitOtherNow');
    if (!hit) throw new Error('slam.hit 应命中');
    assertEq(hit.hitMs, T0 + 7000, 'slam.hit.hitMs');
    assertEq(hit.hitBn, 113, 'slam.hit.hitBn');
    assertEq(hit.price, 8.6e-9, 'slam.hit.price');
    assertEq(hit.sellBnb, 0.9, 'slam.hit.sellBnb');
    assertEq(hit.topSellerBnb, 0.9, 'slam.hit.topSellerBnb');
    assertClose(hit.dropPct, -19.999999999999996, 'slam.hit.dropPct', 1e-12);
    assertClose(hit.volBefore, 2.1, 'slam.hit.volBefore', 1e-12);
    assertClose(hit.cumBuyBnb, 0.4, 'slam.hit.cumBuyBnb', 1e-12);
    assertClose(hit.cover, 0.4444444444444445, 'slam.hit.cover', 1e-12);
    assertEq(hit.delayMs, 2000, 'slam.hit.delayMs');
    assertEq(hit.slamBlock, 111, 'slam.hit.slamBlock');
    assertEq(JSON.stringify(hit2), JSON.stringify(hit), 'slam.nowMs 不参与计算');
    assertEq(dec(fx, 'slamWinAt5'), null, 'slam.A1');
    assertEq(dec(fx, 'slamAt6999'), null, 'slam.A2');
    assertEq(dec(fx, 'slamStaleHit'), null, 'slam.A4 as-of');
    assertEq(dec(fx, 'slamRingAt5')._slamRing.length, 5, 'slam.ringAt5 len');
    assertEq(dec(fx, 'slamRingAfterHit')._slamRing.length, 7, 'slam.ringAfterHit len');
    assertEq(dec(fx, 'slamA5Cancel'), null, 'slam.A5 cover 0.5 严格');
    assertEq(dec(fx, 'slamA6Hit').hitMs, T0 + 10000, 'slam.A6 取消后新 slam');
    assertEq(dec(fx, 'slamA7Get'), null, 'slam.A7 0.79');
    assertEq(dec(fx, 'slamA8Get'), null, 'slam.A8 max seller 0.25');
    assertEq(dec(fx, 'slamA9Get'), null, 'slam.A9 -14.9%');
    if (!dec(fx, 'slamA10Get')) throw new Error('slam.A10 -15% 应命中');
    assertEq(dec(fx, 'slamA11Get'), null, 'slam.A11 volBefore 21');

    assertEq(dec(fx, 'slamA12Get'), null, 'slam.A12 入场前不追溯');
    const np = dec(fx, 'slamNoPosHit');
    if (!np) throw new Error('slam.noPos 应命中（无仓严格复刻）');
    assertEq(np.hitMs, T0 + 7000, 'slam.noPos.hitMs');
    assertEq(dec(fx, 'slamNoPosState')._positions.size, 0, 'slam.noPos positions 空');

    const nullRing = dec(fx, 'slamNullBnRing')._slamRing;
    assertEq(nullRing.length, 2, 'slam.nullBn ring len');
    assertEq(nullRing[0].bn, null, 'slam.nullBn[0].bn');
    assertEq(nullRing[1].bn, null, 'slam.nullBn[1].bn');
    const thr = fx.expect.slamNullBnThrow;
    if (!thr || !thr.$jsThrow) throw new Error(`slam.nullBn 应抛 TypeError: ${JSON.stringify(thr)}`);
    assertEq(thr.$jsThrow.name, 'TypeError', 'slam.nullBn name');
    assertEq(thr.$jsThrow.message, "Cannot read properties of null (reading 'sellBnb')", 'slam.nullBn message');

    assertEq(dec(fx, 'slamDust1Get'), null, 'slam.dust1 0.799+0.0009 不触发');
    if (!dec(fx, 'slamDust2Get')) throw new Error('slam.dust2 0.799+0.001 应触发');
    if (!dec(fx, 'slamEqGet')) throw new Error('slam.entry 含等应命中');
    assertEq(dec(fx, 'slamEqGet').hitMs, T0 + 4000, 'slam.eq.hitMs');
    assertEq(dec(fx, 'slamEqRing')._slamRing.length, 4, 'slam.eq.ring len');

    assertEq(dec(fx, 'slamDefNoAccAt5'), null, 'slam.defer 缺 price_accepted 不命中');
    const d2 = dec(fx, 'slamDef2Hit');
    if (!d2) throw new Error('slam.defer2 price_accepted:true 应命中');
    assertEq(d2.hitMs, T0 + 7000, 'slam.def2.hitMs');
    assertEq(d2.sellBnb, 0.9, 'slam.def2.sellBnb');
    assertEq(d2.price, 8.6e-9, 'slam.def2.price');
    assertClose(d2.cover, 0.4444444444444445, 'slam.def2.cover', 1e-12);
    assertEq(dec(fx, 'slamDefFHit'), null, 'slam.defer price_accepted:false 不命中');
    if (!dec(fx, 'slamDefFRing')._slamRing.every((e) => e.p === null)) throw new Error('slam.defer false ring p 应全 null');

    assertEq(dec(fx, 'ageMeta1').length, 1, 'slam.age1');
    assertEq(dec(fx, 'ageMeta2').length, 2, 'slam.age2（65000 保留）');
    assertEq(dec(fx, 'ageMeta3').isNull, true, 'slam.age3（65001 清环）');
    assertEq(dec(fx, 'c0MetaKeep').length, 1, 'slam.c0 keep');
    assertEq(dec(fx, 'c0MetaClear').isNull, true, 'slam.c0 clear');
    const ftRing = dec(fx, 'ftStateKeep')._slamRing;
    assertEq(ftRing.length, 1, 'slam.ft len');
    assertEq(ftRing[0].w, 'w', 'slam.ft w lower');
    assertEq(ftRing[0].p, null, 'slam.ft p 0→null');
    assertEq(dec(fx, 'ftMetaClear').isNull, true, 'slam.ft clear（66000.5-1000=65000.5）');
    assertEq(dec(fx, 'tsNaNMeta').isNull, true, 'slam.tsNaN 丢弃');

    const er = dec(fx, 'edgeRing')._slamRing;
    assertEq(er.length, 4, 'slam.edge len');
    assertEq(er[0].bn, null, 'slam.edge0 bn null');
    assertEq(er[0].li, null, 'slam.edge0 li null');
    assertEq(er[0].bnb, 0, 'slam.edge0 bnb 0');
    assertEq(er[0].w, '0xabc', 'slam.edge0 wallet lower');
    assertEq(er[0].p, null, 'slam.edge0 p null');
    assertEq(er[1].bnb, 0, 'slam.edge1 负 bnb→0');
    assertEq(er[1].p, null, 'slam.edge1 负 p→null');
    assertEq(er[1].w, null, 'slam.edge1 w null');
    assertEq(er[2].bn, 123, 'slam.edge2 bn');
    assertEq(er[2].li, null, 'slam.edge2 li null');
    assertEq(er[2].w, 'w2', 'slam.edge2 w lower');
    assertEq(er[2].p, null, 'slam.edge2 NaN p→null');
    assertEq(er[3].bnb, 0, 'slam.edge3 NaN bnb→0');
    assertEq(er[3].p, 1e-8, 'slam.edge3 p');

    const rmax = dec(fx, 'ringMaxMeta');
    assertEq(rmax.length, 5000, 'slam.ringMax len');
    assertEq(rmax.firstTs, T0 + 1, 'slam.ringMax firstTs');
    assertEq(rmax.firstBn, 1, 'slam.ringMax firstBn');
    assertEq(rmax.firstLi, 2, 'slam.ringMax firstLi');
    assertEq(rmax.lastTs, T0 + 5000, 'slam.ringMax lastTs');
    assertEq(rmax.lastBn, 2, 'slam.ringMax lastBn');
    assertEq(rmax.lastLi, 9999, 'slam.ringMax lastLi');
    assertEq(dec(fx, 'lt2Get'), null, 'slam.lt2');
    assertEq(dec(fx, 'lt2EmptyGet'), null, 'slam.lt2 empty');
}

function checkEsb001(fx) {
    assertEq(dec(fx, 'esbBefore').secSinceEntrySmallSellBundle, null, 'esb.before sec');
    assertEq(dec(fx, 'esbBefore').entrySmallSellBundleWallets, 0, 'esb.before wallets');
    const at0 = dec(fx, 'esbAt0');
    assertEq(at0.secSinceEntrySmallSellBundle, 0, 'esb.at0 sec');
    assertEq(at0.entrySmallSellBundleWallets, 10, 'esb.at0 wallets');
    assertEq(dec(fx, 'esbDt5').secSinceEntrySmallSellBundle, 0.01, 'esb.dt5');
    assertEq(dec(fx, 'esbDt10').secSinceEntrySmallSellBundle, 0.01, 'esb.dt10');
    assertEq(dec(fx, 'esbDt15').secSinceEntrySmallSellBundle, 0.01, 'esb.dt15');
    assertEq(dec(fx, 'esbDt10000').secSinceEntrySmallSellBundle, 10, 'esb.dt10000');
    assertEq(dec(fx, 'esbDt30000').secSinceEntrySmallSellBundle, 30, 'esb.dt30000');
    assertEq(dec(fx, 'esbDt30005').secSinceEntrySmallSellBundle, 30, 'esb.dt30005（30.005→30.00）');
    assertEq(dec(fx, 'esbDt30010').secSinceEntrySmallSellBundle, 30.01, 'esb.dt30010');
    assertEq(dec(fx, 'esbDt30015').secSinceEntrySmallSellBundle, 30.02, 'esb.dt30015');
    assertEq(dec(fx, 'esbHalfMs').secSinceEntrySmallSellBundle, 0, 'esb.halfMs sec');
    assertEq(dec(fx, 'esbHalfMs').entrySmallSellBundleWallets, 10, 'esb.halfMs wallets');
    assertEq(dec(fx, 'esb1State')._positions.get('default')._pwRtWaveGroups.size, 0, 'esb1State pos 未污染');
    assertEq(dec(fx, 'esbAnchorEqAt').secSinceEntrySmallSellBundle, 0, 'esb.anchorEq');
    assertEq(dec(fx, 'esbAnchorEqBefore').secSinceEntrySmallSellBundle, null, 'esb.anchorEqBefore');
    assertEq(dec(fx, 'esbAnchorEqBefore').entrySmallSellBundleWallets, 0, 'esb.anchorEqBefore wallets');
    assertEq(dec(fx, 'esbBuySignalAtBuild').secSinceEntrySmallSellBundle, 5, 'esb.buySignalAt 锚优先');
    assertEq(dec(fx, 'esbBuySignalAtBuild').entrySmallSellBundleWallets, 10, 'esb.buySignalAt wallets');
    assertEq(dec(fx, 'esbEventBeforeAnchorBuild').secSinceEntrySmallSellBundle, null, 'esb.eventBeforeAnchor');
    assertEq(dec(fx, 'esb9Build').secSinceEntrySmallSellBundle, null, 'esb.9 wallets');
    assertEq(dec(fx, 'esb9Build').entrySmallSellBundleWallets, 0, 'esb.9 wallets count');
    assertEq(dec(fx, 'esbBoundsBuild').entrySmallSellBundleWallets, 10, 'esb.bounds 0.015/0.15');
    assertEq(dec(fx, 'esbHiTolBuild').entrySmallSellBundleWallets, 10, 'esb.hiTol +1e-9');
    assertEq(dec(fx, 'esbOut1Build').secSinceEntrySmallSellBundle, null, 'esb.out1 0.0149');
    assertEq(dec(fx, 'esbOut1Build').entrySmallSellBundleWallets, 0, 'esb.out1 wallets');
    assertEq(dec(fx, 'esbOut2Build').secSinceEntrySmallSellBundle, null, 'esb.out2 0.1501');
    assertEq(dec(fx, 'esbOut2Build').entrySmallSellBundleWallets, 0, 'esb.out2 wallets');
    assertEq(dec(fx, 'esbQualBuild').secSinceEntrySmallSellBundle, null, 'esb.qualCount 9');
    assertEq(dec(fx, 'esbRecountBuild').secSinceEntrySmallSellBundle, null, 'esb.recount 9');
    assertEq(dec(fx, 'esbPrior2Build').entrySmallSellBundleWallets, 10, 'esb.prior2');
    assertEq(dec(fx, 'esbPrior3Build').secSinceEntrySmallSellBundle, null, 'esb.prior3');
    assertEq(dec(fx, 'esbPrior3Build').entrySmallSellBundleWallets, 0, 'esb.prior3 wallets');
    assertEq(dec(fx, 'esbPriorAllBuild').secSinceEntrySmallSellBundle, null, 'esb.priorAll');
    assertEq(dec(fx, 'esbFbEqBuild').entrySmallSellBundleWallets, 10, 'esb.fbEq 同块算前买');
    assertEq(dec(fx, 'esbFbLateBuild').entrySmallSellBundleWallets, 10, 'esb.fbLate 后块不算前买');
    assertEq(dec(fx, 'esbFbNullBuild').entrySmallSellBundleWallets, 10, 'esb.fbNull');
    assertEq(dec(fx, 'esbNoCandBuild').secSinceEntrySmallSellBundle, null, 'esb.noCand');
    assertEq(dec(fx, 'esbNoBlocksBuild').secSinceEntrySmallSellBundle, null, 'esb.noBlocks');
    assertEq(dec(fx, 'esbNoEntryBuild').secSinceEntrySmallSellBundle, null, 'esb.noEntry');
    assertEq(dec(fx, 'esbTsNaNBuild').secSinceEntrySmallSellBundle, null, 'esb.tsNaN');
    const m35 = dec(fx, 'esbMulti35');
    assertEq(m35.secSinceEntrySmallSellBundle, 5, 'esb.multi35 sec');
    assertEq(m35.entrySmallSellBundleWallets, 11, 'esb.multi35 wallets');
    const m45 = dec(fx, 'esbMulti45');
    assertEq(m45.secSinceEntrySmallSellBundle, 3, 'esb.multi45 sec');
    assertEq(m45.entrySmallSellBundleWallets, 11, 'esb.multi45 wallets');
    assertEq(dec(fx, 'esbNullAnchorBuild').secSinceEntrySmallSellBundle, null, 'esb.nullAnchor');
    assertEq(dec(fx, 'esbNullAnchorBuild').entrySmallSellBundleWallets, 0, 'esb.nullAnchor wallets');
    const real0 = dec(fx, 'esbRealAt0');
    assertEq(real0.secSinceEntrySmallSellBundle, 0, 'esb.real sec0');
    assertEq(real0.entrySmallSellBundleWallets, 10, 'esb.real wallets0');
    const real5 = dec(fx, 'esbRealAt5');
    assertEq(real5.secSinceEntrySmallSellBundle, 5, 'esb.real sec5');
    assertEq(real5.entrySmallSellBundleWallets, 10, 'esb.real wallets5');
    const clear = dec(fx, 'esbClearBuild');
    assertEq(clear.secSinceEntrySmallSellBundle, null, 'esb.clear sec');
    assertEq(clear.entrySmallSellBundleWallets, 0, 'esb.clear wallets');
}

function checkBurst001(fx) {
    const BASE = T0 + 100000;
    assertEq(dec(fx, 'burst1ArmRet'), true, 'burst1.armRet');
    const b1st = dec(fx, 'burst1State');
    assertEq(b1st._bcRing.length, 10, 'burst1.ring len');
    assertEq(b1st._bcRing[0].ms, BASE - 90000, 'burst1.ring[0].ms');
    assertEq(b1st._bcRing[0].side, 'sell', 'burst1.ring[0].side');
    assertEq(b1st._bcRing[0].w, 'w_early', 'burst1.ring[0].w');
    assertEq(b1st._bcRing[9].ms, BASE + 5000, 'burst1.ring[9].ms');
    assertEq(b1st._bcRing[9].w, 'w_late', 'burst1.ring[9].w');
    assertEq(b1st._bcArm.t0Ms, BASE, 'burst1.arm.t0');
    assertEq(b1st._bcArm.ownWallets.size, 0, 'burst1.arm.own size');
    const v1 = dec(fx, 'burst1View');
    assertEq(v1.t0Ms, BASE, 'burst1.view.t0');
    assertEq(v1.crewSize, 7, 'burst1.view.crewSize');
    assertClose(v1.crewBnb, 0.9134, 'burst1.view.crewBnb', 1e-12);
    assertEq(v1.w1Bnb, 0.069, 'burst1.view.w1Bnb');
    assertEq(v1.w2Bnb, 0, 'burst1.view.w2Bnb');
    assertEq(v1.w2SoFarBnb, 0, 'burst1.view.w2SoFarBnb');
    assertEq(v1.lastAbs1Ms, BASE + 5000, 'burst1.view.lastAbs1Ms');
    assertEq(v1.lastAbs2Ms, null, 'burst1.view.lastAbs2Ms');
    assertEq(JSON.stringify(dec(fx, 'burst1ViewEmptyCfg')), JSON.stringify(v1), 'burst1.view {} 归一');
    assertEq(JSON.stringify(dec(fx, 'burst1ViewNullCfg')), JSON.stringify(v1), 'burst1.view null 归一');
    assertEq(JSON.stringify(dec(fx, 'burst1ViewZeroCfg')), JSON.stringify(v1), 'burst1.view 0 归一');
    const v1c = dec(fx, 'burst1ViewCustomCfg');
    assertEq(v1c.w1Bnb, 0, 'burst1.customCfg.w1Bnb');
    assertClose(v1c.w2Bnb, 0.069, 'burst1.customCfg.w2Bnb', 1e-12);
    assertEq(v1c.lastAbs1Ms, null, 'burst1.customCfg.lastAbs1');
    assertEq(v1c.lastAbs2Ms, BASE + 5000, 'burst1.customCfg.lastAbs2');
    const m1 = dec(fx, 'burst1Meta');
    assertEq(m1.length, 10, 'burst1.meta len');
    assertEq(m1.firstMs, BASE - 90000, 'burst1.meta firstMs');
    assertEq(m1.lastMs, BASE + 5000, 'burst1.meta lastMs');

    assertEq(dec(fx, 'burst2ArmRet'), true, 'burst2.armRet');
    const arm2 = dec(fx, 'burst2ArmState')._bcArm;
    assertEq([...arm2.ownWallets].join(','), '0xabc', 'burst2.ownWallets 归一');
    assertEq(dec(fx, 'burst2RingState')._bcRing.length, 3, 'burst2.ring len');
    const v2 = dec(fx, 'burst2ViewCaseQuirk');
    assertEq(v2.crewSize, 1, 'burst2.view.crewSize');
    assertEq(v2.w1Bnb, 0.2, 'burst2.view.w1Bnb（raw 大写计入/小写 own 剔除）');
    assertEq(v2.lastAbs1Ms, BASE + 10000, 'burst2.view.lastAbs1Ms');
    assertEq(dec(fx, 'burst2ArmOverwriteRet'), true, 'burst2.armOverwriteRet');
    const arm2b = dec(fx, 'burst2ArmOverwriteState')._bcArm;
    assertEq(arm2b.t0Ms, BASE + 1000, 'burst2.armOverwrite.t0');
    assertEq([...arm2b.ownWallets].join(','), '0xdef', 'burst2.armOverwrite.own');
    const v2b = dec(fx, 'burst2ViewOverwrite');
    assertEq(v2b.crewSize, 1, 'burst2.viewOverwrite.crewSize');
    assertClose(v2b.w1Bnb, 0.4, 'burst2.viewOverwrite.w1Bnb', 1e-12);
    assertEq(v2b.lastAbs1Ms, BASE + 11000, 'burst2.viewOverwrite.lastAbs1Ms');
    assertEq(dec(fx, 'burst2ClearRet'), undefined, 'burst2.clearRet');
    assertEq(dec(fx, 'burst2ClearedState')._bcArm, null, 'burst2.cleared arm null');
    assertEq(dec(fx, 'burst2ClearedView'), null, 'burst2.cleared view');
    assertEq(dec(fx, 'burst2ClearedMeta').length, 3, 'burst2.cleared ring 保留');
    assertEq(dec(fx, 'burst2ClearAgainRet'), undefined, 'burst2.clearAgain');
    assertEq(dec(fx, 'burst2ArmAgainRet'), true, 'burst2.armAgain');
    assertEq(dec(fx, 'burst2ArmNaN'), false, 'burst2.armNaN');
    assertEq(dec(fx, 'burst2ArmInf'), false, 'burst2.armInf');
    assertEq(dec(fx, 'burst2ArmNoState'), false, 'burst2.armNoState');

    assertEq(dec(fx, 'burst3MetaEn1').isUndefined, true, 'burst3.en1 未启用');
    assertEq(dec(fx, 'burst3MetaEnTrue').length, 1, 'burst3.enTrue');
    assertEq(dec(fx, 'burst3MetaEnStr').isUndefined, true, 'burst3.enStr 未启用');

    const r4 = dec(fx, 'burst4Ring')._bcRing;
    assertEq(r4.length, 4, 'burst4.ring len');
    assertEq(r4[0].side, 'buy', 'burst4[0].side');
    assertEq(r4[0].w, null, 'burst4[0].w null');
    assertEq(r4[0].bnb, 0, 'burst4[0].bnb 0');
    assertEq(r4[1].side, 'sell', 'burst4[1].side');
    assertEq(r4[1].w, null, 'burst4[1].w null');
    assertEq(r4[2].w, '0xLow', 'burst4[2].w raw');
    assertEq(r4[2].bnb, -0.05, 'burst4[2].bnb 负');
    assertEq(r4[3].w, '0xUp', 'burst4[3].w');
    assertEq(r4[3].bnb, 0.25, 'burst4[3].bnb');
    assertEq(dec(fx, 'burst4Meta').firstW, null, 'burst4.meta.firstW');
    assertEq(dec(fx, 'burst4Meta').lastW, '0xUp', 'burst4.meta.lastW');

    const m5 = dec(fx, 'burst5Meta');
    assertEq(m5.length, 2000, 'burst5.meta len');
    assertEq(m5.firstMs, T0 + 1, 'burst5.meta firstMs');
    assertEq(m5.firstW, 'w1', 'burst5.meta firstW');
    assertEq(m5.lastMs, BASE, 'burst5.meta lastMs');
    assertEq(m5.lastW, 'w_new', 'burst5.meta lastW');

    assertEq(dec(fx, 'burst6ArmRet'), true, 'burst6.armRet');
    const r6 = dec(fx, 'burst6Ring')._bcRing;
    assertEq(r6.length, 1, 'burst6.ring len');
    assertEq(r6[0].w, 'w_real', 'burst6.ring sender 真值');
    const v6 = dec(fx, 'burst6View');
    assertEq(v6.crewSize, 1, 'burst6.crewSize');
    assertClose(v6.crewBnb, 0.4, 'burst6.crewBnb', 1e-12);

    assertEq(dec(fx, 'burst7ArmRet'), true, 'burst7.armRet');
    assertEq(dec(fx, 'burst7ViewBefore').crewSize, 1, 'burst7.viewBefore');
    assertEq(dec(fx, 'burst7ClearRet'), undefined, 'burst7.clearRet');
    const b7 = dec(fx, 'burst7StateAfterClear');
    assertEq(b7._bcArm, null, 'burst7.afterClear arm null');
    assertEq(b7._bcRing.length, 1, 'burst7.afterClear ring 保留');
    assertEq(dec(fx, 'burst7ViewAfterClear'), null, 'burst7.viewAfterClear');
    assertEq(dec(fx, 'burst7MetaAfterClear').length, 1, 'burst7.metaAfterClear');
    assertEq(dec(fx, 'burst7ArmAgainRet'), true, 'burst7.armAgain');
    if (!dec(fx, 'burst7ViewRearm')) throw new Error('burst7.viewRearm 应非 null');
    assertEq(dec(fx, 'burst7ClearBurstRet'), undefined, 'burst7.clearBurstRet');
    const b7b = dec(fx, 'burst7StateAfterClearBurst');
    assertEq(b7b._bcArm, null, 'burst7.afterClearBurst arm null');
    assertEq(b7b._bcRing.length, 1, 'burst7.afterClearBurst ring 保留');
    assertEq(dec(fx, 'burst7ViewAfterClearBurst'), null, 'burst7.viewAfterClearBurst');

    const v8 = dec(fx, 'burst8View');
    assertEq(v8.crewSize, 4, 'burst8.crewSize');
    assertClose(v8.crewBnb, 0.4159, 'burst8.crewBnb', 1e-12);
    assertEq(v8.w1Bnb, 0, 'burst8.w1Bnb');

    const v9 = dec(fx, 'burst9View');
    assertEq(v9.crewSize, 0, 'burst9.crewSize');
    assertEq(v9.crewBnb, 0, 'burst9.crewBnb');
    assertEq(v9.w1Bnb, +(0.12345).toFixed(4), 'burst9.w1Bnb 4 位舍入');
    assertEq(v9.w2Bnb, +((0.23456 + 0.34567).toFixed(4)), 'burst9.w2Bnb 4 位舍入');
    assertEq(v9.w2SoFarBnb, v9.w2Bnb, 'burst9.w2SoFarBnb');
    assertEq(v9.lastAbs1Ms, BASE + 14999, 'burst9.lastAbs1Ms');
    assertEq(v9.lastAbs2Ms, BASE + 29999, 'burst9.lastAbs2Ms');

    assertEq([...dec(fx, 'burst10Arm')._bcArm.ownWallets].join(','), '0xabc', 'burst10.arm own');
    const v10 = dec(fx, 'burst10View');
    assertEq(v10.crewSize, 0, 'burst10.crewSize');
    assertEq(v10.w1Bnb, 0.2, 'burst10.view（raw 大小写 quirk）');
    assertEq(v10.lastAbs1Ms, BASE + 12000, 'burst10.lastAbs1Ms');

    const v11 = dec(fx, 'burst11View');
    assertEq(v11.crewSize, 1, 'burst11.lookback 60000 含');
    assertClose(v11.crewBnb, 0.3, 'burst11.crewBnb', 1e-12);
    assertEq(v11.w1Bnb, 0.1, 'burst11.w1Bnb');
    assertEq(v11.lastAbs1Ms, BASE + 10000, 'burst11.lastAbs1Ms');
    const v12 = dec(fx, 'burst12View');
    assertEq(v12.crewSize, 0, 'burst12.lookback 60001 不含');
    assertEq(v12.crewBnb, 0, 'burst12.crewBnb');
    assertEq(v12.w1Bnb, 0.1, 'burst12.w1Bnb');
    assertEq(v12.lastAbs1Ms, BASE + 10000, 'burst12.lastAbs1Ms');
}

function checkDeferOrder001(fx) {
    const dd = dec(fx, 'defdBuild');
    assertEq(dd.highestHolderCountSinceLastBuy, 2, 'defer.direct.peak');
    assertEq(dec(fx, 'defdState').holderCount, 2, 'defer.direct.holderCount');
    const ep = dec(fx, 'defePriceOnly');
    assertEq(ep.highestHolderCountSinceLastBuy, 1, 'defer.priceOnly.peak');
    assertEq(dec(fx, 'defePriceOnlyState').holderCount, 1, 'defer.priceOnly.holderCount');
    const ea = dec(fx, 'defeAfterApply');
    assertEq(ea.highestHolderCountSinceLastBuy, 1, 'defer.afterApply.peak 不回补');
    assertEq(dec(fx, 'defeAfterApplyState').holderCount, 2, 'defer.afterApply.holderCount');
    const en = dec(fx, 'defeNextAccepted');
    assertEq(en.highestHolderCountSinceLastBuy, 3, 'defer.nextAccepted.peak');
    assertEq(dec(fx, 'defeNextAcceptedState').holderCount, 3, 'defer.nextAccepted.holderCount');

    const hd = dec(fx, 'defs_directHit');
    const hda = dec(fx, 'defs_deferAccHit');
    const hdn = dec(fx, 'defs_deferNoAccHit');
    if (!hd) throw new Error('defer.slam direct 应命中');
    if (!hda) throw new Error('defer.slam deferAcc 应命中');
    assertEq(hdn, null, 'defer.slam deferNoAcc 不命中');
    for (const k of ['hitMs', 'hitBn', 'price', 'sellBnb', 'topSellerBnb', 'dropPct', 'volBefore', 'cumBuyBnb', 'cover', 'delayMs', 'slamBlock']) {
        if (typeof hd[k] === 'number') assertClose(hda[k], hd[k], `defer.slam.${k}`, 1e-12);
        else assertEq(hda[k], hd[k], `defer.slam.${k}`);
    }
    const ringN = dec(fx, 'defs_deferNoAccRing')._slamRing;
    if (!ringN.every((e) => e.p === null)) throw new Error('defer.slam deferNoAcc ring p 应全 null');

    assertEq(JSON.stringify(dec(fx, 'rt_directStats')), JSON.stringify({ anchorMs: T0 + 1000, rtWaveMax: 1 }), 'defer.rt.direct');
    assertEq(JSON.stringify(dec(fx, 'rt_deferStats')), JSON.stringify(dec(fx, 'rt_directStats')), 'defer.rt.defer≡direct');
    const rtd = dec(fx, 'rt_directState')._positions.get('default');
    const rte = dec(fx, 'rt_deferState')._positions.get('default');
    assertEq(rtd._pwRtWaveMax, 1, 'defer.rt.direct state');
    assertEq(rte._pwRtWaveMax, 1, 'defer.rt.defer state');
    assertEq(rte._pwRtWaveGroups.get('300|300'), 1, 'defer.rt.defer group');
    assertEq(dec(fx, 'defuState').holderCount, 3, 'defer.unordered holderCount');
    assertEq(dec(fx, 'defuBuild').highestHolderCountSinceLastBuy, 0, 'defer.unordered peak（价格段先于钱包段）');

    assertEq(fx.events.length, 3, 'defer.events count');
    for (const e of fx.events) {
        assertEq(e.tokenAddress, '0xevt', 'defer.events token');
        assertEq(e.name, 'factorsUpdated', 'defer.events name');
        assertEq(Object.keys(e.tick).join(','), 'token_address,trade_type,price_bnb,price_usd,block_number,timestamp,tx_hash,log_index', 'defer.events tick shape');
    }
}

function checkErrors001(fx) {
    assertEq(dec(fx, 'errBuild'), null, 'errors.build');
    assertEq(dec(fx, 'errHolder'), null, 'errors.holder');
    assertEq(JSON.stringify(dec(fx, 'errOpen')), '[]', 'errors.open');
    assertEq(dec(fx, 'errPremise'), null, 'errors.premise');
    assertEq(dec(fx, 'errFbGet'), null, 'errors.fbGet');
    assertEq(dec(fx, 'errFbClear'), undefined, 'errors.fbClear');
    assertEq(dec(fx, 'errPostBuy'), null, 'errors.postBuy');
    assertEq(dec(fx, 'errPostWash'), null, 'errors.postWash');
    assertEq(dec(fx, 'errPostRt0'), null, 'errors.postRt0');
    assertEq(dec(fx, 'errPostRtNull'), null, 'errors.postRtNull');
    assertEq(dec(fx, 'errPostRtNaN'), null, 'errors.postRtNaN');
    assertEq(dec(fx, 'errSlam'), null, 'errors.slam');
    assertEq(dec(fx, 'errBurstView'), null, 'errors.burstView');
    assertEq(dec(fx, 'errArm'), false, 'errors.arm');
    assertEq(dec(fx, 'errSetPremise'), false, 'errors.setPremise');
    assertEq(dec(fx, 'errMarkFailed'), false, 'errors.markFailed');
    assertEq(dec(fx, 'errMarkChecking'), false, 'errors.markChecking');
    assertEq(dec(fx, 'errReleaseChecking'), undefined, 'errors.releaseChecking');
    assertEq(dec(fx, 'errConfirm'), false, 'errors.confirm');
    assertEq(dec(fx, 'errRevert'), false, 'errors.revert');
    assertEq(dec(fx, 'errSetBuyNoState'), undefined, 'errors.setBuyNoState 不抛');
    assertEq(dec(fx, 'errClearBuy'), undefined, 'errors.clearBuy');

    const thrNull = fx.expect.setBuyNullThrow;
    assertEq(thrNull.$jsThrow && thrNull.$jsThrow.name, 'TypeError', 'errors.setBuyNull name');
    assertEq(thrNull.$jsThrow.message, "Cannot read properties of null (reading 'buyPriceBnb')", 'errors.setBuyNull message');
    const thrUndef = fx.expect.setBuyUndefThrow;
    assertEq(thrUndef.$jsThrow && thrUndef.$jsThrow.name, 'TypeError', 'errors.setBuyUndef name');
    assertEq(thrUndef.$jsThrow.message, "Cannot read properties of undefined (reading 'buyPriceBnb')", 'errors.setBuyUndef message');
    const thrMiss = fx.expect.setBuyMissingThrow;
    assertEq(thrMiss.$jsThrow && thrMiss.$jsThrow.name, 'TypeError', 'errors.setBuyMissing name');
    assertEq(thrMiss.$jsThrow.message, "Cannot read properties of undefined (reading 'buyPriceBnb')", 'errors.setBuyMissing message');
    assertEq(dec(fx, 'errAfterThrowsState')._positions.size, 0, 'errors.afterThrows positions 空');
    assertEq(dec(fx, 'setBuyEmptyRet'), undefined, 'errors.setBuyEmptyRet');
    assertEq(Object.keys(dec(fx, 'errEmptyState')._positions.get('default')).length, 25, 'errors.emptyState 25 键');
    const eb = dec(fx, 'errEmptyBuild');
    assertEq(eb.buyPriceBnb, 0, 'errors.emptyBuild.buyPriceBnb');
    assertEq(eb.buySignalAt, T0 + 5000, 'errors.emptyBuild.buySignalAt');
    assertEq(eb.buyExecutedAt, T0 + 5000, 'errors.emptyBuild.buyExecutedAt');

    const thrAwt = fx.expect.applyNoStateThrow;
    assertEq(thrAwt.$jsThrow && thrAwt.$jsThrow.name, 'Error', 'errors.applyNoState name');
    assertEq(thrAwt.$jsThrow.message, '[FA] applyWalletTick: token 0xmissing 无 state——价格段必须先行（processTick deferWallet）', 'errors.applyNoState message');

    assertEq(dec(fx, 'errSlamRing0'), null, 'errors.slamRing0');
    assertEq(dec(fx, 'errSlamRing1'), null, 'errors.slamRing1');

    assertEq(JSON.stringify(dec(fx, 'errRtOmitted')), JSON.stringify({ anchorMs: T0 + 1000, rtWaveMax: 3 }), 'errors.rtOmitted');
    assertEq(JSON.stringify(dec(fx, 'errRtUndef')), JSON.stringify({ anchorMs: T0 + 1000, rtWaveMax: 3 }), 'errors.rtUndef');
    assertEq(dec(fx, 'errRtNull'), null, 'errors.rtNull');
    assertEq(dec(fx, 'errRtNaN'), null, 'errors.rtNaN');
    assertEq(dec(fx, 'errRtInf'), null, 'errors.rtInf');
    assertEq(dec(fx, 'errRtNegInf'), null, 'errors.rtNegInf');
    assertEq(dec(fx, 'errRtStringNow'), null, 'errors.rtStringNow JS 真值 null');

    const cp = dec(fx, 'errPremiseCopyProbe');
    assertEq(cp.mutatedCopy.confirmed, true, 'errors.copy.mutated');
    assertEq(cp.fresh.confirmed, false, 'errors.copy.fresh');

    // jsOnly 的 JS 真值（Rust 侧跳过；此处锁 JS 行为与 fixture 自洽）
    assertEq(dec(fx, 'errActStr'), undefined, 'errors.jsOnly.actStr');
    assertEq(dec(fx, 'errActNull'), undefined, 'errors.jsOnly.actNull');
    assertEq(dec(fx, 'errWeakStr'), undefined, 'errors.jsOnly.weakStr');
    assertEq(dec(fx, 'errExitWeakStr'), undefined, 'errors.jsOnly.exitWeakStr');
    assertEq(dec(fx, 'errExitKindAtStr'), undefined, 'errors.jsOnly.exitKindAtStr');
    assertEq(dec(fx, 'errSetBuyPrimitive'), undefined, 'errors.jsOnly.setBuyPrimitive');
    assertEq(dec(fx, 'errPremiseStr'), false, 'errors.jsOnly.premiseStr');
    assertEq(dec(fx, 'errConfirmStr'), false, 'errors.jsOnly.confirmStr');
}

function checkFractionalTime001(fx) {
    const fst = dec(fx, 'fracState')._positions.get('default');
    assertEq(fst.buyTime, T0 + 1000.5, 'frac.state.buyTime');
    assertEq(fst.buySignalAt, T0 + 1000.5, 'frac.state.buySignalAt');
    assertEq(fst._nbAnchorMs, T0 + 1000.5, 'frac.state._nbAnchorMs');
    assertEq(JSON.stringify(dec(fx, 'fracPostBuy')), JSON.stringify({ anchorMs: T0 + 1000.5, cumBuyBnb: 0.2 }), 'frac.postBuy');
    assertEq(dec(fx, 'fracPostState')._positions.get('default')._nbCumBnb, 0.2, 'frac.postState.cum');
    const fh = dec(fx, 'fracHolder');
    assertEq(fh.buyTime, T0 + 1000.5, 'frac.holder.buyTime');
    assertEq(fh.buySignalAt, T0 + 1000.5, 'frac.holder.buySignalAt');
    assertEq(fh.holdDuration, 61, 'frac.holder.holdDuration');
    assertEq(fh.realHoldDuration, 61, 'frac.holder.realHoldDuration');
    const fo = dec(fx, 'fracOpen')[0];
    assertEq(fo.buyTime, T0 + 1000.5, 'frac.open.buyTime');
    assertEq(fo.holdDuration, 61, 'frac.open.holdDuration');
    assertEq(dec(fx, 'fracBuild').buyExecutedAt, T0 + 1000.5, 'frac.build.buyExecutedAt');

    assertEq(dec(fx, 'fracM40Build').tokenAgeAtMcap40Sec, 61.0005, 'frac.m40');
    assertEq(dec(fx, 'fracM40State')._positions.get('default').mcap40TokenAgeSec, 61.0005, 'frac.m40.state');

    const sf = dec(fx, 'slamFracRing')._slamRing;
    assertEq(sf.length, 3, 'slamFrac.ring len');
    assertEq(sf[0].ts, T0 + 900.5, 'slamFrac.ring0 ts');
    assertEq(sf[2].ts, T0 + 1500.5, 'slamFrac.ring2 ts');
    assertEq(dec(fx, 'slamFracMid'), null, 'slamFrac.mid');
    const sfh = dec(fx, 'slamFracHit');
    if (!sfh) throw new Error('slamFrac 应命中');
    assertEq(sfh.hitMs, T0 + 3500.5, 'slamFrac.hitMs');
    assertEq(sfh.delayMs, 2000, 'slamFrac.delayMs');
    assertEq(sfh.price, 8.6e-9, 'slamFrac.price');

    assertEq(JSON.stringify(dec(fx, 'rtFracStats')), JSON.stringify({ anchorMs: T0 + 1000.5, rtWaveMax: 2 }), 'frac.rt');
    const rf = dec(fx, 'rtFracState')._positions.get('default');
    assertEq(rf._pwRtWaveMax, 2, 'frac.rt.state.max');
    assertEq(rf._pwRtWaveGroups.get('300|300'), 2, 'frac.rt.state.groups');
    assertEq(dec(fx, 'rtFrac2Stats').rtWaveMax, 0, 'frac.rt2');
    assertEq(dec(fx, 'rtFrac2State')._positions.get('default')._pwRtWaveGroups.size, 0, 'frac.rt2 groups');

    assertEq(JSON.stringify(dec(fx, 'fbFracHit')), JSON.stringify({ atMs: T0 + 8000.5, wallet: 'wDev' }), 'frac.fbHit');
    assertEq(dec(fx, 'fbFracState')._positions.get('default')._fbExitAt, T0 + 8000.5, 'frac.fbState.at');
    assertEq(dec(fx, 'fbFracOver'), null, 'frac.fbOver');

    assertEq(dec(fx, 'premFracSetRet'), true, 'frac.premSet');
    assertEq(dec(fx, 'premFracAtEq').entryPremiseFailed, 0, 'frac.premEq');
    assertEq(dec(fx, 'premFracAfter').entryPremiseFailed, 1, 'frac.premAfter');
    assertEq(dec(fx, 'premFracConfirmRet'), true, 'frac.premConfirm');
    assertEq(dec(fx, 'premFracGet').confirmedAtMs, T0 + 1800.5, 'frac.premGet.at');
    assertEq(dec(fx, 'premFracConfirmedBuild').entryPremiseFailed, 0, 'frac.premConfirmed');
    assertEq(dec(fx, 'premFracState')._entryPremise.sinceMs, T0 + 1500.5, 'frac.premState.since');

    assertEq(dec(fx, 'exitFracState')._lastExitAt, T0 + 1000.5, 'frac.exitAt');
    const exp12345 = parseFloat(((T0 + 2235 - (T0 + 1000.5)) / 1000).toFixed(2));
    const exp12355 = parseFloat(((T0 + 2235.5 - (T0 + 1000.5)) / 1000).toFixed(2));
    assertEq(dec(fx, 'exitFrac12345').secSinceLastExit, exp12345, 'frac.exit12345');
    assertEq(dec(fx, 'exitFrac12355').secSinceLastExit, exp12355, 'frac.exit12355');
    assertEq(dec(fx, 'exitFracZero').secSinceLastExit, 0, 'frac.exitZero');
    assertEq(dec(fx, 'exitFracClamp').secSinceLastExit, 0, 'frac.exitClamp');
    assertEq(dec(fx, 'exitFracNaN').secSinceLastExit, null, 'frac.exitNaN');

    assertClose(dec(fx, 'actFracBuild').entryActTotalBnb30s, 0.3, 'frac.act', 1e-12);

    const ffb = dec(fx, 'fireFracBuild');
    assertClose(ffb.peakProfitPct, 23.599999999999998, 'frac.fire.peakProfitPct', 1e-12);
    assertEq(ffb.secSincePeak, 10, 'frac.fire.secSincePeak');
    assertEq(ffb.mcapRiseHalfSec, 0, 'frac.fire.mcapRiseHalfSec');
    assertEq(ffb.tokenAgeAtMcap40Sec, 5.0005, 'frac.fire.tokenAge');
    assertEq(dec(fx, 'fireFracState')._positions.get('default').highestPriceSinceBuyAt, T0 + 5000.5, 'frac.fire.pos.at');
}

function checkPrefilterPos001(fx) {
    assertEq(dec(fx, 'pfSetRet'), undefined, 'prefilter.setRet');
    const ranges = dec(fx, 'pfGetRanges');
    assertEq(JSON.stringify(ranges), JSON.stringify([{ minAgeMinutes: 1, maxAgeMinutes: 10 }]), 'prefilter.ranges');
    assertEq(dec(fx, 'pfSkipOut'), null, 'prefilter.skipOut');
    assertEq(dec(fx, 'pfSkipped1'), 1, 'prefilter.skipped1');
    assertEq(dec(fx, 'pfShouldSkipOut'), true, 'prefilter.shouldSkipOut');
    assertEq(dec(fx, 'pfSkipped2'), 2, 'prefilter.skipped2');
    const inWin = dec(fx, 'pfInWindow');
    if (!inWin) throw new Error('prefilter.inWindow 应非 null');
    assertHasAllT4f(inWin, 'prefilter.inWindow');
    assertEq(dec(fx, 'pfSetBuyRet'), undefined, 'prefilter.setBuyRet');
    assertEq(dec(fx, 'pfShouldSkipHeld'), false, 'prefilter.shouldSkipHeld');
    assertEq(dec(fx, 'pfSkipped3'), 2, 'prefilter.skipped3 不计数');
    const heldOut = dec(fx, 'pfHeldOut');
    if (!heldOut) throw new Error('prefilter.heldOut 应非 null（持仓豁免）');
    assertHasAllT4f(heldOut, 'prefilter.heldOut');
    assertEq(dec(fx, 'pfHeldState')._positions.size, 1, 'prefilter.heldState');
    assertEq(dec(fx, 'pfSkipped4'), 2, 'prefilter.skipped4');
    assertEq(dec(fx, 'pfClearRet'), undefined, 'prefilter.clearRet');
    assertEq(dec(fx, 'pfShouldSkipAfterClear'), true, 'prefilter.shouldSkipAfterClear');
    assertEq(dec(fx, 'pfSkipAgain'), null, 'prefilter.skipAgain');
    assertEq(dec(fx, 'pfSkipped5'), 4, 'prefilter.skipped5');
    assertEq(dec(fx, 'pfClearFilterRet'), undefined, 'prefilter.clearFilterRet');
    assertEq(dec(fx, 'pfGetCleared'), null, 'prefilter.getCleared');
    const nf = dec(fx, 'pfNoFilterOut');
    if (!nf) throw new Error('prefilter.noFilterOut 应非 null');
    assertHasAllT4f(nf, 'prefilter.noFilterOut');
    assertEq(dec(fx, 'pfEmptyState')._positions.size, 0, 'prefilter.emptyState');
}

function checkRandomT4f(fx) {
    if (typeof fx.seed !== 'number') throw new Error(`${fx.fixtureId}: 缺 seed`);
    let builds = 0, states = 0, premises = 0, slamMetas = 0, bcMetas = 0;
    for (const [id, enc] of Object.entries(fx.expect)) {
        if (/_b_[ab]$/.test(id)) {
            const v = decode(enc);
            assertHasAllT4f(v, `${fx.fixtureId}.${id}`);
            builds++;
        }
        if (/_st$/.test(id)) {
            const v = decode(enc);
            if (!v || typeof v !== 'object') throw new Error(`${fx.fixtureId}.${id}: state 快照非对象`);
            if (!(v._positions instanceof Map)) throw new Error(`${fx.fixtureId}.${id}: _positions 非 Map`);
            states++;
        }
        if (/_ep$/.test(id)) premises++;
        if (/_sm$/.test(id)) {
            const v = decode(enc);
            if (typeof v.length !== 'number') throw new Error(`${fx.fixtureId}.${id}: slam meta 非法`);
            slamMetas++;
        }
        if (/_bm$/.test(id)) {
            const v = decode(enc);
            if (typeof v.length !== 'number') throw new Error(`${fx.fixtureId}.${id}: bc meta 非法`);
            bcMetas++;
        }
    }
    if (builds < 8 || states < 4 || premises < 4 || slamMetas < 4 || bcMetas < 4) {
        throw new Error(`${fx.fixtureId}: 检查点覆盖不足 builds=${builds} states=${states} premises=${premises} slam=${slamMetas} bc=${bcMetas}`);
    }
    if (fx.events.length !== 1) throw new Error(`${fx.fixtureId}: 应 1 条 emitFactors:true 事件`);
    assertHasAllT4f(fx.events[0].factors, `${fx.fixtureId}.event`);
}

// __MORE_CHECKS__

// ───────────────────────── main ─────────────────────────

function main() {
    if (T4F_KEY_HASH !== EXPECTED_T4F_KEY_HASH) throw new Error(`36 键 sha256 不符: ${T4F_KEY_HASH}`);
    if (T4F_EMPTY_ZERO_KEYS.length !== 7 || T4F_EMPTY_NULL_KEYS.length !== 29) throw new Error('空态 7/29 分组长度异常');
    {
        const zs = new Set(T4F_EMPTY_ZERO_KEYS), ns = new Set(T4F_EMPTY_NULL_KEYS);
        if (zs.size !== 7 || ns.size !== 29) throw new Error('空态分组有重复键');
        for (const k of zs) if (ns.has(k)) throw new Error(`空态键同时出现 0 与 null 组: ${k}`);
        const us = new Set([...zs, ...ns]);
        if (us.size !== 36 || T4F_KEYS.some((k) => !us.has(k))) throw new Error('空态 7+29 != 36 键全集');
    }
    if (T4F_PROJECTION_KEYS.length !== 74) throw new Error(`T4f 投影应 74 键，得 ${T4F_PROJECTION_KEYS.length}`);
    if (T4F_FACTOR_KEYS_UNION.length !== 97) throw new Error(`T4f getFactorKeys 投影应 97 键，得 ${T4F_FACTOR_KEYS_UNION.length}`);
    const args = process.argv.slice(2);
    let outDir = OUT_DIR;
    let only = null;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
        else if (args[i] === '--only' && args[i + 1]) only = new Set(args[++i].split(',').map((s) => s.trim()).filter(Boolean));
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('用法: node scripts/rust-parity/record-fa-t4f-fixtures.cjs [--out <dir>] [--only <id,...>]');
            process.exit(0);
        }
    }
    fs.mkdirSync(outDir, { recursive: true });
    if (only === null) for (const f of fs.readdirSync(outDir)) if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f));

    const builders = [
        buildDefault001, buildPosition001, buildFirebackfill001, buildPremise001,
        buildEntryLatches001, buildPartialSeed001, buildHardexitFb001,
        buildHardexitPostfill001, buildEarlySlam001,
        buildEsb001, buildBurst001, buildDeferOrder001, buildErrors001,
        buildFractionalTime001, buildPrefilterPos001,
        buildRandom001, buildRandom002, buildRandom003,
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

    for (const fx of fixtures) checkProjections(fx);
    if (ids.has('fa-t4f-default-001')) checkDefault001(byId('fa-t4f-default-001'));
    if (ids.has('fa-t4f-position-001')) checkPosition001(byId('fa-t4f-position-001'));
    if (ids.has('fa-t4f-firebackfill-001')) checkFirebackfill001(byId('fa-t4f-firebackfill-001'));
    if (ids.has('fa-t4f-premise-001')) checkPremise001(byId('fa-t4f-premise-001'));
    if (ids.has('fa-t4f-entry-latches-001')) checkEntryLatches001(byId('fa-t4f-entry-latches-001'));
    if (ids.has('fa-t4f-partial-seed-001')) checkPartialSeed001(byId('fa-t4f-partial-seed-001'));
    if (ids.has('fa-t4f-hardexit-fb-001')) checkHardexitFb001(byId('fa-t4f-hardexit-fb-001'));
    if (ids.has('fa-t4f-hardexit-postfill-001')) checkHardexitPostfill001(byId('fa-t4f-hardexit-postfill-001'));
    if (ids.has('fa-t4f-early-slam-001')) checkEarlySlam001(byId('fa-t4f-early-slam-001'));
    if (ids.has('fa-t4f-esb-001')) checkEsb001(byId('fa-t4f-esb-001'));
    if (ids.has('fa-t4f-burst-001')) checkBurst001(byId('fa-t4f-burst-001'));
    if (ids.has('fa-t4f-defer-order-001')) checkDeferOrder001(byId('fa-t4f-defer-order-001'));
    if (ids.has('fa-t4f-errors-001')) checkErrors001(byId('fa-t4f-errors-001'));
    if (ids.has('fa-t4f-fractional-time-001')) checkFractionalTime001(byId('fa-t4f-fractional-time-001'));
    if (ids.has('fa-t4f-prefilter-pos-001')) checkPrefilterPos001(byId('fa-t4f-prefilter-pos-001'));
    for (const rid of ['fa-t4f-random-001', 'fa-t4f-random-002', 'fa-t4f-random-003']) {
        if (ids.has(rid)) checkRandomT4f(byId(rid));
    }
    // __MORE_CHECK_LIST__

    // 投影并集检查：full 模式（slice 投影）全部应覆盖 T4F 36 键
    const union = new Set();
    for (const fx of fixtures) {
        for (const v of Object.values(fx.expect)) collectProjectionKeys(v, union);
        for (const e of fx.events) collectProjectionKeys(e.factors, union);
    }
    if (only === null) {
        for (const k of T4F_KEYS) if (!union.has(k)) throw new Error(`T4f 投影并集缺 ${k}`);
        if (union.size !== 74) throw new Error(`T4f 投影并集应恰 74 键，得 ${union.size}`);
    }

    console.log(`M1-T4f fixtures 录制完成：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`36 键 sha256 = ${T4F_KEY_HASH}（与 spec 一致）`);
    let totalOps = 0, totalExpect = 0, totalEvents = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events;
        console.log(`  ${s.id}: ops=${s.ops} expectIds=${s.expectIds} events=${s.events}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events`);
}

function looksLikeProjection(v) {
    return v && typeof v === 'object' && !Array.isArray(v)
        && Object.prototype.hasOwnProperty.call(v, 'platform')
        && Object.prototype.hasOwnProperty.call(v, 'tokenAgeSec')
        && Object.prototype.hasOwnProperty.call(v, 'buyPrice')
        && Object.prototype.hasOwnProperty.call(v, 'entryPremiseFailed');
}
function collectProjectionKeys(v, set) {
    if (looksLikeProjection(v)) {
        for (const k of T4F_PROJECTION_KEYS) if (Object.prototype.hasOwnProperty.call(v, k)) set.add(k);
    } else if (v && typeof v === 'object' && !Array.isArray(v) && v.factors && looksLikeProjection(v.factors)) {
        for (const k of T4F_PROJECTION_KEYS) if (Object.prototype.hasOwnProperty.call(v.factors, k)) set.add(k);
    }
}
function checkProjections(fx) {
    for (const [id, encoded] of Object.entries(fx.expect)) {
        if (fx.jsOnlyExpectIds && fx.jsOnlyExpectIds.includes(id)) continue;
        const v = decode(encoded);
        if (looksLikeProjection(v)) assertHasAllT4f(v, `${fx.fixtureId}.${id}`);
        if (v && typeof v === 'object' && v.factors && looksLikeProjection(v.factors)) {
            assertHasAllT4f(v.factors, `${fx.fixtureId}.${id}.factors`);
        }
        if (v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'priceAccepted') && v.factors) {
            assertHasAllT4f(v.factors, `${fx.fixtureId}.${id}.factors`);
        }
    }
    for (const e of fx.events) assertHasAllT4f(e.factors, `${fx.fixtureId}.event.${e.tokenAddress}`);
}

if (require.main === module) main();

module.exports = {
    T0, ENTRY, cfg, sharedInit, tickOf, mkDef, posFields: POS_STATE_FIELDS,
};
