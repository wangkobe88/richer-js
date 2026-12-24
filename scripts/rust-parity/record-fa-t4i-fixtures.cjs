#!/usr/bin/env node
'use strict';
/**
 * M1-T4i FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络）。
 *
 * 用法：
 *   node scripts/rust-parity/record-fa-t4i-fixtures.cjs [--out <dir>] [--only <id,...>]
 *   node scripts/rust-parity/record-fa-t4i-fixtures.cjs --check [--only <id,...>]
 *     --check：不写盘；重录并逐字节比对 rust/fixtures/fa/t4i/<id>.json（缺文件/字节差异即失败）。
 *
 * 产出：rust/fixtures/fa/t4i/<fixtureId>.json（spec M1-T4i §7/§9/§10；既有 T4a..T4h schema 延续）：
 *   - slice="M1-T4i"（0 新键）；projection.projectionKeys = JS getFactorKeys 排序 490 键全集，
 *     projectionKeySha256 = 07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039。
 *   - 结果投影：全部自有键 + keySetSorted（见 harness）；空表 => {keySetSorted: []}；null => null。
 *   - 示例期望全部来自真实 JS 执行；check* 仅做事后 JS 断言/事故反证/规格计数锁。
 *   - 顶层元数据：schemaVersion/fixtureId/slice/scope/requires/segmentExpectIds/expectIds/
 *     jsOnlyExpectIds/sourceSha256/baselineCommit/generatedBy/projection/fixtureSha256。
 *   - 自检：编码合法性、字节稳定、fixtureSha256 回读、expectIds/eventsExpectCount、分段完整性、
 *     路径泄漏扫描、keySetSorted 与自有键集一致、jsOracle 键集 sha、两次独立重放（fresh module）一致。
 *   - 命名指针：spec §7.2 的 fa-t4i-trigger-keys-001 即本录制器 fa-t4i-cheap-001 的
 *     deriveTriggerKeys 段（85/53）；cheap-001 顶层 aliases 标注该指针。
 *
 * spec §10.3 必含：fa-t4i-keys-001 / subset-001 / organic-001 / neededkeys-001 / cheap-001 /
 *   prefilter-001 / emit-off-001 / errors-001 / random-001..003；另加跨切片 T4h 投影集成
 *   fa-t4i-cross-slice-001（requires T4h；T4h harness/fixtures/Rust parity 已落盘，以真实 JS 真值录）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4i');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4i-fixtures.cjs';

const H = require('./fa-t4i-fixture-harness.cjs');
const {
    FULL_KEYS_SHA256, EMPTY_KEYS_SHA256, T4H_KEYS, T4H_KEY_HASH,
    encode, decode, validateEncoded, sha256,
} = H;

const T0 = 1700000000000;
const STREAM_T0 = 1758500000000;
const MIN = 60 * 1000;
const FM = 4496173469e-18; // FOURMEME_LAUNCH_PRICE_BNB
const ROUTER = '0x9689992f5b5c09447f15906d8d11214944488341';
const EXPLICIT_PROBE_TOKEN = '__FACTOR_KEY_PROBE__';

const SOURCE_PATHS = [
    'src/services/FourMemeFactorAggregator.js',
    'src/strategies/ConditionEvaluator.js',
    'src/strategies/StrategyEngine.js',
    'src/trading-engine/implementations/BacktestEngine.js',
    'src/market-analysis/point-type-router.js',
    'src/market-analysis/sell-point-type-router.js',
    'scripts/deploy-trading-strategy.cjs',
];
// 语义基线 093732b3 的各源文件 sha（当前树与基线无差；漂移即拒绝录制/校验）
const EXPECTED_SOURCE_SHA256 = Object.freeze({
    'src/services/FourMemeFactorAggregator.js': '46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f',
    'src/strategies/ConditionEvaluator.js': 'b1c3576be271ba6f0b08d55ea0737b5c46ec453c9be8b2b349562c53b18cd639',
    'src/strategies/StrategyEngine.js': 'caef728431bb4d3dfd9501c6545253d8dc0891f366fc4cfc5b2d375cbcd4994a',
    'src/trading-engine/implementations/BacktestEngine.js': 'f64add1ab9ce0f25e5c003d27eee739097280201d8e210270f9fd200bb82f504',
    'src/market-analysis/point-type-router.js': '93d3e96d88a9755c494498f9d9e91fcacbf4633fea43d586b9a94a0726b3f537',
    'src/market-analysis/sell-point-type-router.js': '08d7bc9834b8990b9bdb149f405f49c653c93b5953f1cbad324d5ccc6497bce7',
    'scripts/deploy-trading-strategy.cjs': '32272ff4d15143b7db05a3d7e12a983bf55ffe8d826dd02c57de01bc386ef673',
});
const SOURCE_SHA256 = Object.fromEntries(SOURCE_PATHS.map((rel) => [
    rel,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'),
]));

// JS 实时导出的键常量（全部来自真实 JS，不手写清单）
const ALL_KEYS = H.getAllFactorKeys();
const ALL_KEY_SET = new Set(ALL_KEYS);
const FAST_KEYS = H.readSubsetFastKeysFromSource();
const FAST_KEY_SET = new Set(FAST_KEYS);
const EXPORT_KEYS = H.getExportKeys();
const CHEAP_KEYS = EXPORT_KEYS.triggerCheapKeys;
const ORGANIC_KEYS = EXPORT_KEYS.organicDependencyKeys;

const KNOWN_PREREQS = Object.freeze(['T4a', 'T4b', 'T4c', 'T4d', 'T4e', 'T4f', 'T4g', 'T4h', 'T4i']);
const PREREQS_ALL_PRIOR = Object.freeze(['T4a', 'T4b', 'T4c', 'T4d', 'T4e', 'T4f', 'T4g', 'T4h']);

function roundtripJson(v) {
    return JSON.parse(JSON.stringify(v));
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

function sharedInit(rosters = null, opts = {}) {
    return {
        marketFeedEnabled: opts.marketFeedEnabled === true,
        freshWalletProfiles: opts.freshWalletProfiles !== undefined ? opts.freshWalletProfiles : null,
        sybilClusters: opts.sybilClusters !== undefined ? opts.sybilClusters : null,
        rosters: {
            smartBot: null, sniper: null, copy: null, gmgnProfiled: null, famousCopy: null,
            notorious: null, smartMoney: null, famousBehavior: null, machine: null, cheatCrew: null,
            ...(rosters || {}),
        },
    };
}

function tickOf(token, o = {}) {
    const wallet = o.wallet !== undefined ? o.wallet : '0xw';
    const price = o.price !== undefined ? o.price : 1e-8;
    const blk = o.blk !== undefined ? o.blk : 100;
    const li = o.li !== undefined ? o.li : 0;
    const ts = o.ts !== undefined ? o.ts : T0 + 1000;
    const t = {
        token_address: token,
        trade_type: o.type !== undefined ? o.type : 'buy',
        trader_address: o.trader_address !== undefined ? o.trader_address : wallet,
        sender_address: o.sender_address !== undefined ? o.sender_address : wallet,
        price_bnb: price,
        price_usd: o.priceUsd !== undefined ? o.priceUsd : (price > 0 ? price * 745 : null),
        bnb_amount: o.bnb !== undefined ? o.bnb : 0.1,
        token_amount: o.tok !== undefined ? o.tok : 1e6,
        offers: 0,
        funds_bnb: 0,
        block_number: blk,
        timestamp: ts,
        tx_hash: o.tx !== undefined ? o.tx : `0xtx_${token}_${blk}_${li}_${ts}`,
        log_index: li,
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
        info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T4I', ...info },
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

function ptTick(ops, tick, opts, inst, expectId) {
    const op = { op: 'processTick', tick, opts: opts === undefined ? { emitFactors: false } : opts };
    if (inst) op.instance = inst;
    if (expectId !== undefined && expectId !== null) op.expectId = expectId;
    ops.push(op);
}

function awt(ops, token, o, inst, opts) {
    const tick = tickOf(token, o);
    const op = { op: 'applyWalletTick', tick, opts: opts === undefined ? { emitFactors: false } : opts };
    if (inst) op.instance = inst;
    ops.push(op);
}

function awtTick(ops, tick, opts, inst, expectId) {
    const op = { op: 'applyWalletTick', tick, opts: opts === undefined ? { emitFactors: false } : opts };
    if (inst) op.instance = inst;
    if (expectId !== undefined && expectId !== null) op.expectId = expectId;
    ops.push(op);
}

function build(ops, token, now, expectId, inst) {
    const op = { op: 'buildFactorMap', token, now };
    if (expectId !== undefined) op.expectId = expectId;
    if (inst) op.instance = inst;
    ops.push(op);
}

function buildTrig(ops, token, now, neededKeys, expectId, inst, extra) {
    const op = { op: 'buildTriggerFactorMap', token, now, neededKeys };
    if (expectId !== undefined) op.expectId = expectId;
    if (inst) op.instance = inst;
    if (extra) Object.assign(op, extra);
    ops.push(op);
}

function state(ops, token, fields, expectId, inst) {
    const op = { op: 'getTokenState', token, fields };
    if (expectId !== undefined) op.expectId = expectId;
    if (inst) op.instance = inst;
    ops.push(op);
}

function call(ops, kind, fields, expectId, inst, extra) {
    const op = Object.assign({ op: kind }, fields || {});
    if (expectId !== undefined && expectId !== null) op.expectId = expectId;
    if (inst) op.instance = inst;
    if (extra) Object.assign(op, extra);
    ops.push(op);
}

function newFa(ops, inst, config, clockNowMs = T0) {
    ops.push({ op: 'newFa', instance: inst, config, clockNowMs });
}

// ───────────────────────── mkDef / 分段 / finalize ─────────────────────────

function mkDef(id, def) {
    const expectIds = [];
    const seen = new Set();
    for (const op of def.ops) {
        if (op.expectId === undefined) continue;
        if (seen.has(op.expectId)) throw new Error(`${id}: expectId 重复 ${op.expectId}`);
        seen.add(op.expectId);
        expectIds.push(op.expectId);
    }
    const jsOnlyExpectIds = def.jsOnlyExpectIds !== undefined ? def.jsOnlyExpectIds.slice() : [];
    if (new Set(jsOnlyExpectIds).size !== jsOnlyExpectIds.length) throw new Error(`${id}: jsOnlyExpectIds 重复`);
    for (const id2 of jsOnlyExpectIds) {
        if (!seen.has(id2)) throw new Error(`${id}: jsOnlyExpectIds 含未声明 ${id2}`);
    }
    for (const op of def.ops) {
        if (op.jsOnly === true) {
            if (op.expectId !== undefined && !jsOnlyExpectIds.includes(op.expectId)) {
                throw new Error(`${id}: op ${op.expectId} 标 jsOnly 但不在 jsOnlyExpectIds`);
            }
        } else if (op.expectId !== undefined && jsOnlyExpectIds.includes(op.expectId)) {
            throw new Error(`${id}: expectId ${op.expectId} 在 jsOnlyExpectIds 但 op 未标 jsOnly`);
        }
    }
    const requires = def.requires || [];
    if (!Array.isArray(requires)) throw new Error(`${id}: requires 须数组`);
    for (const r of requires) if (!KNOWN_PREREQS.includes(r)) throw new Error(`${id}: 未知 requires ${r}`);
    if (new Set(requires).size !== requires.length) throw new Error(`${id}: requires 重复`);
    return {
        id,
        scope: def.scope || 'independent',
        requires,
        description: def.description,
        config: def.config || cfg(),
        clock: def.clock || { nowMs: T0 },
        shared: def.shared || sharedInit(),
        ops: def.ops,
        seed: def.seed,
        notes: def.notes,
        aliases: def.aliases,
        crossSliceSlices: def.crossSliceSlices,
        expectIds,
        jsOnlyExpectIds,
        segmentExpectIds: def.segmentExpectIds,
        eventsExpectCount: def.eventsExpectCount === undefined ? 0 : def.eventsExpectCount,
        includeFullFactorKeys: def.includeFullFactorKeys === true,
        pathDependent: def.pathDependent === true,
    };
}

function segmentExpectIdsFor(def) {
    const ids = def.expectIds;
    let split;
    if (def.segmentExpectIds !== undefined) {
        const seg = def.segmentExpectIds;
        if (!seg || typeof seg !== 'object') throw new Error(`${def.id}: segmentExpectIds 须对象`);
        for (const k of Object.keys(seg)) {
            if (k !== 'independent' && k !== 'integration') throw new Error(`${def.id}: segmentExpectIds 未知键 ${k}`);
        }
        split = {
            independent: (seg.independent || []).slice(),
            integration: (seg.integration || []).slice(),
        };
    } else if (def.scope === 'independent') {
        split = { independent: ids.slice(), integration: [] };
    } else if (def.scope === 'integration') {
        split = { independent: [], integration: ids.slice() };
    } else {
        throw new Error(`${def.id}: scope both 必须显式提供 segmentExpectIds`);
    }
    const all = [...split.independent, ...split.integration];
    if (all.length !== ids.length || new Set(all).size !== ids.length) {
        throw new Error(`${def.id}: segmentExpectIds 划分不完整`);
    }
    const idSet = new Set(ids);
    for (const x of all) if (!idSet.has(x)) throw new Error(`${def.id}: segmentExpectIds 含未声明 ${x}`);
    if (def.scope === 'independent' && split.integration.length > 0) {
        throw new Error(`${def.id}: scope independent 但 integration 段非空`);
    }
    if (def.scope === 'integration' && split.independent.length > 0) {
        throw new Error(`${def.id}: scope integration 但 independent 段非空`);
    }
    if (def.scope === 'both' && (split.independent.length === 0 || split.integration.length === 0)) {
        throw new Error(`${def.id}: scope both 需 independent/integration 两段非空`);
    }
    return split;
}

// ───────────────────────── 派生 analysis（由 JS oracle 期望/JS 导出常量计算） ─────────────────────────

function factorMapParts(v, label) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${label}: 非因子对象`);
    if (!Array.isArray(v.keySetSorted)) throw new Error(`${label}: 缺 keySetSorted`);
    const keys = Object.keys(v).filter((k) => k !== 'keySetSorted').sort();
    if (keys.length !== v.keySetSorted.length || keys.some((k, i) => k !== v.keySetSorted[i])) {
        throw new Error(`${label}: keySetSorted 与自有键集不一致`);
    }
    return { keys, values: v };
}

function neededKeysAnalysis(expect) {
    const full = decode(expect.nkNull);
    const base = decode(expect.nkNotAKey);
    const fp = factorMapParts(full, 'nkNull');
    const bp = factorMapParts(base, 'nkNotAKey');
    const fullSet = new Set(fp.keys);
    const baseSet = new Set(bp.keys);
    const diffKeys = bp.keys.filter((k) => !Object.is(full[k], base[k]));
    const equalKeys = bp.keys.filter((k) => Object.is(full[k], base[k]));
    return {
        fullExpectId: 'nkNull',
        baseExpectId: 'nkNotAKey',
        fullKeyCount: fp.keys.length,
        baseKeyCount: bp.keys.length,
        missingInBase: fp.keys.filter((k) => !baseSet.has(k)),
        extraInBase: bp.keys.filter((k) => !fullSet.has(k)),
        diffKeyCount: diffKeys.length,
        equalKeyCount: equalKeys.length,
        diffKeysSorted: diffKeys,
        equalKeysCountCheck: equalKeys.length + diffKeys.length === bp.keys.length,
        heldPositionsStatePresent: true,
    };
}

function cheapAnalysis(expect) {
    const packDerive = decode(expect.packDerive);
    const cheapSet = new Set(CHEAP_KEYS);
    const organicSet = new Set(ORGANIC_KEYS);
    const fastSet = new Set(FAST_KEYS);
    return {
        subsetFastKeyCount: FAST_KEYS.length,
        subsetFastKeySha256: sha256([...FAST_KEYS].sort().join('\n')),
        triggerCheapKeyCount: CHEAP_KEYS.length,
        triggerCheapKeySha256: EXPORT_KEYS.triggerCheapKeySha256,
        organicDependencyKeyCount: ORGANIC_KEYS.length,
        organicDependencyKeySha256: EXPORT_KEYS.organicDependencyKeySha256,
        cheapAllInFast: CHEAP_KEYS.every((k) => fastSet.has(k)),
        organicAllInFast: ORGANIC_KEYS.every((k) => fastSet.has(k)),
        cheapUnionOrganicCount: new Set([...CHEAP_KEYS, ...ORGANIC_KEYS]).size,
        fastUnionCheapOrganicCount: new Set([...FAST_KEYS, ...CHEAP_KEYS, ...ORGANIC_KEYS]).size,
        cheapOrganicIntersectionCount: [...cheapSet].filter((k) => organicSet.has(k)).length,
        allThreeInAll490: [...FAST_KEYS, ...CHEAP_KEYS, ...ORGANIC_KEYS].every((k) => ALL_KEY_SET.has(k)),
        packBuyTriggerKeyCount: packDerive.buyTriggerKeys ? packDerive.buyTriggerKeys.length : 0,
        packTriggerCheapKeyCount: packDerive.triggerCheapKeys ? packDerive.triggerCheapKeys.length : 0,
        packBuyTriggersAllFast: packDerive.buyTriggerKeys ? packDerive.buyTriggerKeys.every((k) => fastSet.has(k)) : false,
    };
}

function crossSliceAnalysis(expect) {
    const full = decode(expect.t4hFull);
    const slow = decode(expect.t4hSlowNeeded);
    const fp = factorMapParts(full, 't4hFull');
    const sp = factorMapParts(slow, 't4hSlowNeeded');
    const fullSet = new Set(fp.keys);
    const slowSet = new Set(sp.keys);
    return {
        t4hSliceKeyCount: T4H_KEYS.length,
        t4hSliceKeySha256: T4H_KEY_HASH,
        fullKeyCount: fp.keys.length,
        slowNeededKeyCount: sp.keys.length,
        t4hAllPresentInFull: T4H_KEYS.every((k) => fullSet.has(k)),
        t4hAllPresentInSlowNeeded: T4H_KEYS.every((k) => slowSet.has(k)),
        t4hKeysEqualFullVsSlow: T4H_KEYS.every((k) => Object.is(full[k], slow[k])),
        fullSubsetFastKeyCount: 2,
    };
}

function computeAnalysis(fixtureId, expect) {
    if (fixtureId === 'fa-t4i-neededkeys-001') return neededKeysAnalysis(expect);
    if (fixtureId === 'fa-t4i-cheap-001') return cheapAnalysis(expect);
    if (fixtureId === 'fa-t4i-cross-slice-001') return crossSliceAnalysis(expect);
    return null;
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
    const out = H.executeFixture(decodedDef, { slice: 'M1-T4i', expectIds: def.expectIds });
    const actualEvents = out.events.length;
    if (def.eventsExpectCount !== undefined && actualEvents !== def.eventsExpectCount) {
        throw new Error(`${id}: eventsExpectCount 预测 ${def.eventsExpectCount} 实际 ${actualEvents}`);
    }
    const projection = {
        slice: 'M1-T4i',
        mode: 'cross-slice',
        sliceKeys: [],
        sliceKeyCount: 0,
        sliceKeySha256: EMPTY_KEYS_SHA256,
        fullFactorsProjected: true,
        resultProjection: 'all-own-keys+keySetSorted',
        keyUniverse: 'ALL_FACTOR_KEYS(490)',
        projectionKeys: [...ALL_KEYS],
        projectionKeyCount: ALL_KEYS.length,
        projectionKeySha256: FULL_KEYS_SHA256,
        factorKeysProjection: 'all(490)',
        expectKeysPolicy: 'all-own-keys(no missing throw; undefined => $jsUndefined) + keySetSorted aux array',
        expectIds: def.expectIds,
    };
    if (def.aliases) projection.aliases = def.aliases.slice();
    if (def.crossSliceSlices) projection.crossSliceSlices = def.crossSliceSlices;
    const segmentExpectIds = segmentExpectIdsFor(def);
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4i',
        scope: def.scope,
        requires: def.requires,
        segmentExpectIds,
        file: id + '.json',
        module: 'richer-fa::t4i',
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
    if (def.aliases) fixture.aliases = def.aliases.slice();
    if (def.crossSliceSlices) fixture.crossSliceSlices = def.crossSliceSlices;
    if (def.seed !== undefined) fixture.seed = def.seed;
    if (def.notes) fixture.notes = def.notes;
    if (def.pathDependent === true) fixture.pathDependent = true;
    fixture.jsOnlyExpectIds = def.jsOnlyExpectIds.slice();
    fixture.ops = encodedOps;
    fixture.expect = out.expect;
    fixture.events = roundtripJson(encode(out.events));
    if (out.jsOracle) fixture.jsOracle = roundtripJson(encode(out.jsOracle));
    const analysis = computeAnalysis(id, fixture.expect);
    if (analysis !== null) fixture.analysis = analysis;
    const body = JSON.stringify(fixture, null, 2);
    fixture.fixtureSha256 = sha256(body);
    return fixture;
}

// ───────────────────────── selfCheck ─────────────────────────

function sameKeySet(obj, keys) {
    const a = Object.keys(obj).sort();
    const b = [...keys].sort();
    return a.length === b.length && a.every((k, i) => k === b[i]);
}

function validateFlatFactorMap(v, label) {
    if (v === null) return;
    if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`${label}: 因子输出非对象或 null`);
    if (!Array.isArray(v.keySetSorted)) throw new Error(`${label}: 缺 keySetSorted`);
    const ks = v.keySetSorted;
    for (let i = 1; i < ks.length; i++) if (!(ks[i - 1] < ks[i])) throw new Error(`${label}: keySetSorted 非严格升序/有重复`);
    const own = Object.keys(v).filter((k) => k !== 'keySetSorted').sort();
    if (own.length !== ks.length || own.some((k, i) => k !== ks[i])) {
        throw new Error(`${label}: keySetSorted 与自有键集不一致 (${own.length} vs ${ks.length})`);
    }
}

function selfCheck(fixture, filePath) {
    const id = fixture.fixtureId;
    const copy = Object.assign({}, fixture);
    const recorded = copy.fixtureSha256;
    delete copy.fixtureSha256;
    if (sha256(JSON.stringify(copy, null, 2)) !== recorded) throw new Error(`${id}: fixtureSha256 不匹配`);
    validateEncoded(fixture.ops, `ops[${id}]`);
    validateEncoded(fixture.expect, `expect[${id}]`);
    validateEncoded(fixture.events, `events[${id}]`);
    validateEncoded(fixture.config, `config[${id}]`);
    validateEncoded(fixture.clock, `clock[${id}]`);
    validateEncoded(fixture.shared, `shared[${id}]`);
    validateEncoded(fixture.projection, `projection[${id}]`);
    if (fixture.jsOracle) validateEncoded(fixture.jsOracle, `jsOracle[${id}]`);
    if (fixture.analysis) validateEncoded(fixture.analysis, `analysis[${id}]`);
    const text = fs.readFileSync(filePath, 'utf8');
    if (text !== JSON.stringify(fixture, null, 2) + '\n') {
        throw new Error(`${id}: 落盘字节与规范序列化不一致（字节稳定性）`);
    }
    const parsed = JSON.parse(text);
    const parsedCopy = Object.assign({}, parsed);
    const parsedSha = parsedCopy.fixtureSha256;
    delete parsedCopy.fixtureSha256;
    if (sha256(JSON.stringify(parsedCopy, null, 2)) !== parsedSha) throw new Error(`${id}: 文件重算 sha 不符`);
    if (parsed.fixtureId !== id) throw new Error(`${id}: 回读 fixtureId 不符`);

    // 元数据
    if (fixture.schemaVersion !== 1) throw new Error(`${id}: schemaVersion 非 1`);
    if (fixture.slice !== 'M1-T4i') throw new Error(`${id}: slice 非 M1-T4i`);
    if (fixture.baselineCommit !== BASELINE_COMMIT) throw new Error(`${id}: baselineCommit 不符`);
    if (fixture.generatedBy !== GENERATED_BY) throw new Error(`${id}: generatedBy 不符`);
    if (JSON.stringify(fixture.sourceSha256) !== JSON.stringify(SOURCE_SHA256)) {
        throw new Error(`${id}: sourceSha256 不符`);
    }
    if (JSON.stringify(EXPECTED_SOURCE_SHA256) !== JSON.stringify(SOURCE_SHA256)) {
        throw new Error(`${id}: 基线源文件 sha 漂移`);
    }
    if (!Array.isArray(fixture.requires)) throw new Error(`${id}: requires 须数组`);
    for (const r of fixture.requires) if (!KNOWN_PREREQS.includes(r)) throw new Error(`${id}: 未知 requires ${r}`);
    if (!['independent', 'both', 'integration'].includes(fixture.scope)) {
        throw new Error(`${id}: scope 非法 ${fixture.scope}`);
    }

    // 投影元数据
    const proj = fixture.projection;
    if (!proj || typeof proj !== 'object') throw new Error(`${id}: 缺 projection`);
    if (proj.slice !== 'M1-T4i' || proj.mode !== 'cross-slice') throw new Error(`${id}: projection.slice/mode 非法`);
    if (JSON.stringify(proj.sliceKeys) !== '[]') throw new Error(`${id}: T4i sliceKeys 须空数组`);
    if (proj.sliceKeyCount !== 0) throw new Error(`${id}: sliceKeyCount 须 0`);
    if (proj.sliceKeySha256 !== EMPTY_KEYS_SHA256) throw new Error(`${id}: sliceKeySha256 非空集 sha`);
    if (proj.fullFactorsProjected !== true) throw new Error(`${id}: fullFactorsProjected 须 true`);
    if (proj.resultProjection !== 'all-own-keys+keySetSorted') throw new Error(`${id}: resultProjection 不符`);
    if (proj.projectionKeyCount !== 490) throw new Error(`${id}: projectionKeyCount 非 490`);
    if (proj.projectionKeySha256 !== FULL_KEYS_SHA256) throw new Error(`${id}: projectionKeySha256 不符`);
    if (JSON.stringify(proj.projectionKeys) !== JSON.stringify(ALL_KEYS)) {
        throw new Error(`${id}: projectionKeys 非 JS 排序 490 键全集`);
    }
    if (proj.factorKeysProjection !== 'all(490)') throw new Error(`${id}: factorKeysProjection 不符`);
    if (JSON.stringify(proj.expectIds) !== JSON.stringify(fixture.expectIds)) {
        throw new Error(`${id}: projection.expectIds 与顶层不一致`);
    }

    // expectIds / events
    const declared = new Set(fixture.expectIds);
    if (declared.size !== fixture.expectIds.length) throw new Error(`${id}: expectIds 有重复`);
    const fromOps = new Set();
    for (const op of fixture.ops) if (op.expectId !== undefined) fromOps.add(op.expectId);
    if (declared.size !== fromOps.size) throw new Error(`${id}: expectIds 长度不符`);
    for (const x of fixture.expectIds) if (!fromOps.has(x)) throw new Error(`${id}: expectIds 含未声明 ${x}`);
    const actual = new Set(Object.keys(fixture.expect));
    for (const x of fromOps) if (!actual.has(x)) throw new Error(`${id}: expect 缺 ${x}`);
    for (const x of actual) if (!declared.has(x)) throw new Error(`${id}: expect 多 ${x}`);
    if (!Array.isArray(fixture.events) || fixture.events.length !== fixture.eventsExpectCount) {
        throw new Error(`${id}: events 长度不符 eventsExpectCount`);
    }

    // jsOnly 约定
    const jsOnlySet = new Set(fixture.jsOnlyExpectIds);
    if (jsOnlySet.size !== fixture.jsOnlyExpectIds.length) throw new Error(`${id}: jsOnlyExpectIds 重复`);
    for (const x of jsOnlySet) if (!declared.has(x)) throw new Error(`${id}: jsOnlyExpectIds 含未声明 ${x}`);
    for (const op of fixture.ops) {
        if (op.jsOnly === true && op.expectId !== undefined && !jsOnlySet.has(op.expectId)) {
            throw new Error(`${id}: op ${op.expectId} jsOnly 但不在 jsOnlyExpectIds`);
        }
        if (op.jsOnly !== true && op.expectId !== undefined && jsOnlySet.has(op.expectId)) {
            throw new Error(`${id}: expectId ${op.expectId} 在 jsOnlyExpectIds 但 op 未标 jsOnly`);
        }
    }

    // 分段
    const seg = fixture.segmentExpectIds;
    if (!seg || typeof seg !== 'object') throw new Error(`${id}: 缺 segmentExpectIds`);
    for (const k of Object.keys(seg)) {
        if (k !== 'independent' && k !== 'integration') throw new Error(`${id}: segmentExpectIds 未知键 ${k}`);
    }
    const segInd = seg.independent || [];
    const segInt = seg.integration || [];
    const segAll = [...segInd, ...segInt];
    if (segAll.length !== fixture.expectIds.length || new Set(segAll).size !== fixture.expectIds.length) {
        throw new Error(`${id}: segmentExpectIds 划分不完整`);
    }
    for (const x of segAll) if (!declared.has(x)) throw new Error(`${id}: segmentExpectIds 含未声明 ${x}`);
    if (fixture.scope === 'independent' && segInt.length > 0) throw new Error(`${id}: independent scope 的 integration 段非空`);
    if (fixture.scope === 'integration' && segInd.length > 0) throw new Error(`${id}: integration scope 的 independent 段非空`);
    if (fixture.scope === 'both' && (segInd.length === 0 || segInt.length === 0)) {
        throw new Error(`${id}: both scope 需两段非空`);
    }

    // 路径泄漏
    for (const bad of ['/Users/', '/var/folders', '/home/', os.tmpdir(), '__TMP__', ROOT]) {
        if (bad && text.includes(bad)) throw new Error(`${id}: 泄漏路径 ${bad}`);
    }

    // 事件形状
    for (let i = 0; i < fixture.events.length; i++) {
        const ev = decode(fixture.events[i]);
        if (!ev || ev.name !== 'factorsUpdated') throw new Error(`${id}: event[${i}] 形状异常`);
        validateFlatFactorMap(ev.factors, `${id}.event[${i}].factors`);
        if (!Number.isInteger(ev.factorsKeyCount)) throw new Error(`${id}: event[${i}] 缺 factorsKeyCount`);
        if (ev.keySetSorted !== undefined) throw new Error(`${id}: event[${i}] 顶层不应有 keySetSorted`);
        const ownCount = Object.keys(ev.factors).filter((k) => k !== 'keySetSorted').length;
        if (ownCount !== ev.factorsKeyCount) throw new Error(`${id}: event[${i}] factorsKeyCount 不符`);
    }

    // 期望形状校验
    const def = {
        ...fixture,
        ops: decode(fixture.ops),
        config: decode(fixture.config),
        clock: decode(fixture.clock),
        shared: decode(fixture.shared),
    };
    const opById = new Map();
    for (const op of def.ops) if (op.expectId !== undefined) opById.set(op.expectId, op);
    for (const [eid, encodedVal] of Object.entries(fixture.expect)) {
        const op = opById.get(eid);
        if (!op) throw new Error(`${id}: expectId ${eid} 无 op`);
        const v = decode(encodedVal);
        if (v instanceof Error) continue; // $jsThrow 期望（如 applyWalletTick 无 state / jsOnly TypeError）
        if (op.op === 'buildFactorMap' || op.op === 'buildTriggerFactorMap' || op.op === 'applyWalletTick') {
            validateFlatFactorMap(v, `${id}.${eid}`);
            if (v && typeof v === 'object') {
                const unusual = Object.keys(v).filter((k) => k.startsWith('$js'));
                if (unusual.length) throw new Error(`${id}.${eid}: 意外 $js 键 ${unusual[0]}`);
            }
        } else if (op.op === 'processTick') {
            if (v !== null) {
                if (typeof v !== 'object' || Array.isArray(v) || !sameKeySet(v, ['factors', 'priceAccepted', 'priceOutlier'])) {
                    throw new Error(`${id}.${eid}: processTick 返回形状异常`);
                }
                if (v.factors !== null) validateFlatFactorMap(v.factors, `${id}.${eid}.factors`);
            }
        } else if (op.op === 'getFactorKeys') {
            if (!(v instanceof Set)) throw new Error(`${id}.${eid}: getFactorKeys 期望须为 Set`);
            const arr = [...v];
            if (arr.some((k, i) => i > 0 && !(arr[i - 1] < k))) throw new Error(`${id}.${eid}: getFactorKeys 期望未排序/有重复`);
        }
    }

    // jsOracle 校验
    if (fixture.jsOracle) {
        const oracle = decode(fixture.jsOracle);
        if (!oracle || !Array.isArray(oracle.getFactorKeys)) throw new Error(`${id}: jsOracle 形状异常`);
        for (const o of oracle.getFactorKeys) {
            if (typeof o.fullKeyCount !== 'number' || typeof o.fullKeysSha256 !== 'string') {
                throw new Error(`${id}: jsOracle 条目缺字段`);
            }
            if (o.fullKeysSorted) {
                if (o.fullKeysSorted.length !== o.fullKeyCount) throw new Error(`${id}: fullKeysSorted 长度不符`);
                if (sha256(o.fullKeysSorted.join('\n')) !== o.fullKeysSha256) throw new Error(`${id}: fullKeysSorted sha 不符`);
            }
            if (o.fullKeysInsertionOrder) {
                if (o.fullKeysInsertionOrder.length !== o.fullKeyCount) throw new Error(`${id}: insertionOrder 长度不符`);
                const s = [...o.fullKeysInsertionOrder].sort();
                if (sha256(s.join('\n')) !== o.fullKeysSha256) throw new Error(`${id}: insertionOrder 集合 sha 不符`);
            }
        }
    } else if (fixture.fixtureId === 'fa-t4i-keys-001') {
        throw new Error(`${id}: 缺 jsOracle`);
    }

    // analysis 校验（由 JS oracle 期望/JS 导出常量推导）
    const recomputedAnalysis = computeAnalysis(id, fixture.expect);
    if (recomputedAnalysis !== null) {
        if (JSON.stringify(fixture.analysis) !== JSON.stringify(recomputedAnalysis)) {
            throw new Error(`${id}: analysis 与 JS 期望重算不符`);
        }
    } else if (fixture.analysis !== undefined) {
        throw new Error(`${id}: 不应含 analysis`);
    }

    // 两次独立重放（fresh module）
    const out = H.executeFixture(def, { slice: 'M1-T4i', expectIds: fixture.expectIds });
    if (JSON.stringify(out.expect) !== JSON.stringify(fixture.expect)) throw new Error(`${id}: 重放 expect 不确定`);
    if (JSON.stringify(roundtripJson(encode(out.events))) !== JSON.stringify(fixture.events)) {
        throw new Error(`${id}: 重放 events 不确定`);
    }
    if ((out.jsOracle ? JSON.stringify(encode(out.jsOracle)) : undefined)
        !== (fixture.jsOracle ? JSON.stringify(fixture.jsOracle) : undefined)) {
        throw new Error(`${id}: 重放 jsOracle 不确定`);
    }
    const def2 = {
        ...fixture,
        ops: decode(fixture.ops),
        config: decode(fixture.config),
        clock: decode(fixture.clock),
        shared: decode(fixture.shared),
    };
    const out2 = H.executeFixture(def2, { slice: 'M1-T4i', expectIds: fixture.expectIds });
    if (JSON.stringify(out2.expect) !== JSON.stringify(fixture.expect)) throw new Error(`${id}: 二次重放 expect 不确定`);
    if (JSON.stringify(roundtripJson(encode(out2.events))) !== JSON.stringify(fixture.events)) {
        throw new Error(`${id}: 二次重放 events 不确定`);
    }
    if ((out2.jsOracle ? JSON.stringify(encode(out2.jsOracle)) : undefined)
        !== (fixture.jsOracle ? JSON.stringify(fixture.jsOracle) : undefined)) {
        throw new Error(`${id}: 二次重放 jsOracle 不确定`);
    }

    return {
        id,
        scope: fixture.scope,
        requires: fixture.requires,
        ops: fixture.ops.length,
        expectIds: actual.size,
        events: fixture.events.length,
        jsOnly: fixture.jsOnlyExpectIds.length,
        oracleCalls: fixture.jsOracle ? decode(fixture.jsOracle).getFactorKeys.length : 0,
    };
}

// ───────────────────────── 自检辅助 ─────────────────────────

function dec(fx, id) {
    if (!Object.prototype.hasOwnProperty.call(fx.expect, id)) throw new Error(`${fx.fixtureId}: 无 expect ${id}`);
    return decode(fx.expect[id]);
}
function assertEq(a, b, label) {
    if (!Object.is(a, b)) throw new Error(`${label}: 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
}
function assertTrue(v, label) {
    if (v !== true) throw new Error(`${label}: 期望 true 实际 ${JSON.stringify(v)}`);
}
function assertFalse(v, label) {
    if (v !== false) throw new Error(`${label}: 期望 false 实际 ${JSON.stringify(v)}`);
}
function deepEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        return a.every((x, i) => deepEqual(x, b[i]));
    }
    if (a instanceof Set || b instanceof Set) {
        if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
        const aa = [...a], bb = [...b];
        return aa.every((x, i) => deepEqual(x, bb[i]));
    }
    if (a instanceof Map || b instanceof Map) {
        if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
        const aa = [...a.entries()], bb = [...b.entries()];
        return aa.every((x, i) => deepEqual(x, bb[i]));
    }
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
        if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
        if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
}
function assertDeepEq(a, b, label) {
    if (!deepEqual(a, b)) throw new Error(`${label}: 深比较失败\n  实际=${JSON.stringify(a)}\n  期望=${JSON.stringify(b)}`);
}
function keysOf(v) {
    if (!v || typeof v !== 'object') throw new Error('keysOf: 非对象');
    if (!Array.isArray(v.keySetSorted)) throw new Error('keysOf: 缺 keySetSorted');
    const own = Object.keys(v).filter((k) => k !== 'keySetSorted').sort();
    if (own.length !== v.keySetSorted.length || own.some((k, i) => k !== v.keySetSorted[i])) {
        throw new Error('keysOf: keySetSorted 与自有键不一致');
    }
    return v.keySetSorted;
}
function assertKeysEq(v, expectedKeys, label) {
    const actual = keysOf(v);
    const exp = [...new Set(expectedKeys)].sort();
    if (actual.length !== exp.length || actual.some((k, i) => k !== exp[i])) {
        const missing = exp.filter((k) => !actual.includes(k));
        const extra = actual.filter((k) => !exp.includes(k));
        throw new Error(`${label}: 键集不符 (实 ${actual.length} vs 期 ${exp.length}) missing=${missing.slice(0, 5)} extra=${extra.slice(0, 5)}`);
    }
}

function loadExportsVerify() {
    if (ALL_KEYS.length !== 490) throw new Error(`ALL_KEYS 应 490，得 ${ALL_KEYS.length}`);
    if (ALL_KEYS.some((k, i) => i > 0 && !(ALL_KEYS[i - 1] < k))) throw new Error('ALL_KEYS 非严格升序');
    if (sha256(ALL_KEYS.join('\n')) !== FULL_KEYS_SHA256) throw new Error('ALL_KEYS sha 不符');
    if (FAST_KEYS.length !== 176) throw new Error(`FAST_KEYS 应 176，得 ${FAST_KEYS.length}`);
    if (new Set(FAST_KEYS).size !== FAST_KEYS.length) throw new Error('FAST_KEYS 有重复');
    if (sha256([...FAST_KEYS].sort().join('\n')) !== 'f3d25d08708d3286f99d015948e776273ee7f8cb288cfc736906322caac1a27b') {
        throw new Error('FAST_KEYS sorted sha 不符');
    }
    if (CHEAP_KEYS.length !== 108 || new Set(CHEAP_KEYS).size !== 108) throw new Error('CHEAP_KEYS 应 108 唯一');
    if (EXPORT_KEYS.triggerCheapKeySha256 !== '7a1558dacc1645550531d99e8a57cab97bc3de5d7f6665f786c7214211e4a2cd') {
        throw new Error('CHEAP_KEYS sha 不符');
    }
    if (ORGANIC_KEYS.length !== 12 || new Set(ORGANIC_KEYS).size !== 12) throw new Error('ORGANIC_KEYS 应 12 唯一');
    if (EXPORT_KEYS.organicDependencyKeySha256 !== '2cd95ac873601d6e88d30b433f32833fb1e12f4ef0b564991f7dddac398cd8ab') {
        throw new Error('ORGANIC_KEYS sha 不符');
    }
    for (const k of CHEAP_KEYS) if (!FAST_KEY_SET.has(k)) throw new Error(`CHEAP_KEYS 不在 fast: ${k}`);
    for (const k of ORGANIC_KEYS) if (!FAST_KEY_SET.has(k)) throw new Error(`ORGANIC_KEYS 不在 fast: ${k}`);
    if (new Set([...CHEAP_KEYS, ...ORGANIC_KEYS]).size !== 110) throw new Error('cheap∪organic 应 110');
    if (new Set([...FAST_KEYS, ...CHEAP_KEYS, ...ORGANIC_KEYS]).size !== 176) throw new Error('fast∪cheap∪organic 应 176');
    for (const k of FAST_KEYS) if (!ALL_KEY_SET.has(k)) throw new Error(`FAST_KEYS 不在 490: ${k}`);
    if (T4H_KEYS.length !== 67 || T4H_KEY_HASH !== '8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00') {
        throw new Error('T4H 67 键清单/sha 不符');
    }
    for (const k of T4H_KEYS) if (!ALL_KEY_SET.has(k)) throw new Error(`T4H 键不在 490: ${k}`);
}

// ───────────────────────── 1. fa-t4i-keys-001 ─────────────────────────

function buildKeys001() {
    const ops = [];
    call(ops, 'getStats', {}, 'statsBefore');
    call(ops, 'getTrackedTokens', {}, 'trackedBefore');
    call(ops, 'getPreFilter', {}, 'preFilterDefault');
    call(ops, 'getPreFilterSkipped', {}, 'skippedDefault');
    call(ops, 'getFactorKeys', { includeFullKeys: true }, 'keys490');
    call(ops, 'getStats', {}, 'statsAfter');
    call(ops, 'getTrackedTokens', {}, 'trackedAfter');
    call(ops, 'getTokenState', { token: EXPLICIT_PROBE_TOKEN, fields: ['tokenAddress', 'registered'] }, 'probeState');
    call(ops, 'getPreFilterSkipped', {}, 'skippedAfterKeys');

    // 跨路径键完整性：空态 token 下 full / subset / trigger(cheap) / trigger(null)
    reg(ops, '0xempty', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'EMPTY' });
    build(ops, '0xempty', T0 + 60000, 'emptyFull');
    buildTrig(ops, '0xempty', T0 + 60000, ['age'], 'emptySubsetAge');
    buildTrig(ops, '0xempty', T0 + 60000, CHEAP_KEYS, 'emptyTriggerCheap');
    buildTrig(ops, '0xempty', T0 + 60000, null, 'emptyTriggerNull');

    // preFilter 实例：getFactorKeys 出窗 23 / 含 0 490；跨路径出窗 null
    newFa(ops, 'pf', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'pf' });
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 5, maxAgeMinutes: 10 }] });
    call(ops, 'getPreFilter', {}, 'pfNorm1');
    call(ops, 'getFactorKeys', { includeFullKeys: true }, 'pfOutKeys');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkip1');
    call(ops, 'getTrackedTokens', {}, 'pfTracked');
    call(ops, 'getStats', {}, 'pfStats');
    call(ops, 'getTokenState', { token: EXPLICIT_PROBE_TOKEN, fields: ['tokenAddress'] }, 'pfProbeState');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: -1, maxAgeMinutes: 10 }] });
    call(ops, 'getPreFilter', {}, 'pfNorm2');
    call(ops, 'getFactorKeys', { includeFullKeys: true }, 'pfInKeys');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkip2');
    newFa(ops, 'pfx', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'pfx' });
    reg(ops, '0xpfx', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'PFX' }, 'pfx');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 5, maxAgeMinutes: 10 }] }, null, 'pfx');
    call(ops, 'shouldSkipTickBuild', { token: '0xpfx', now: T0 + 60000 }, 'pfxSkip', 'pfx');
    build(ops, '0xpfx', T0 + 60000, 'pfxFull', 'pfx');
    buildTrig(ops, '0xpfx', T0 + 60000, ['age'], 'pfxTriggerAge', 'pfx');
    call(ops, 'getPreFilterSkipped', {}, 'pfxSkippedAfter3', 'pfx');

    return mkDef('fa-t4i-keys-001', {
        scope: 'independent',
        requires: PREREQS_ALL_PRIOR.slice(),
        includeFullFactorKeys: true,
        description: '490 键完整性：空实例 getFactorKeys 排序 490 + sha + 插入序；preFilter [5,10] 出窗 23/skipped1；[-1,10] 含 0 490/skipped 不增；探针不入 _states；stats/trackedTokens 不变；跨路径空态 full 467 / subset age 1 / trigger cheap 110 / trigger null 467；preFilter 出窗 shouldSkip/build/trigger 三路 null/true 且各计 1',
        ops,
        notes: 'T4i 0 新键：projectionKeys = getFactorKeys 排序 490 全集（sha 07d95b…）；jsOracle.top fullKeysSorted/fullKeysInsertionOrder 同时锁键名单与 JS Set 插入序；preFilter 出窗期望 23（仅 23 渐进键）；T4i 无 sliceKeys。',
    });
}

function checkKeys001(fx) {
    const keys = dec(fx, 'keys490');
    if (!(keys instanceof Set)) throw new Error('keys490 非 Set');
    const arr = [...keys];
    assertEq(arr.length, 490, 'keys490 length');
    assertEq(sha256(arr.join('\n')), FULL_KEYS_SHA256, 'keys490 sha');
    assertEq(arr.join('\n'), ALL_KEYS.join('\n'), 'keys490 == ALL_KEYS sorted');
    assertDeepEq(dec(fx, 'statsBefore'), dec(fx, 'statsAfter'), 'stats 不变');
    assertDeepEq(dec(fx, 'trackedBefore'), dec(fx, 'trackedAfter'), 'tracked 不变');
    assertDeepEq(dec(fx, 'trackedAfter'), [], 'tracked 空');
    assertEq(dec(fx, 'preFilterDefault'), null, 'preFilterDefault');
    assertEq(dec(fx, 'skippedDefault'), 0, 'skippedDefault');
    assertEq(dec(fx, 'skippedAfterKeys'), 0, 'skippedAfterKeys');
    assertEq(dec(fx, 'probeState'), null, 'probeState null');
    const oracle = decode(fx.jsOracle);
    assertEq(oracle.getFactorKeys.length, 3, 'oracle calls');
    const o0 = oracle.getFactorKeys[0];
    assertEq(o0.fullKeyCount, 490, 'oracle[0] 490');
    assertEq(o0.fullKeysSha256, FULL_KEYS_SHA256, 'oracle[0] sha');
    assertDeepEq(o0.fullKeysSorted, ALL_KEYS, 'oracle[0] sorted list');
    assertEq(new Set(o0.fullKeysInsertionOrder).size, 490, 'oracle[0] insertion size');
    assertEq(new Set(o0.fullKeysInsertionOrder.slice(0, 467)).size, 467, 'insertion 467 literal/base');
    assertDeepEq([...o0.fullKeysInsertionOrder.slice(467)].sort(), GRADUAL_KEYS_SORTED, 'last 23 == explicit gradual keys');
    for (const k of GRADUAL_KEYS_SORTED) assertTrue(!o0.fullKeysInsertionOrder.slice(0, 467).includes(k), `gradual not in base: ${k}`);
    assertEq(o0.fullKeysInsertionOrder.length, 490, 'insertion length 490');
    const o1 = oracle.getFactorKeys[1];
    assertEq(o1.fullKeyCount, 23, 'oracle[1] 23');
    assertDeepEq(o1.fullKeysSorted, GRADUAL_KEYS_SORTED, 'oracle[1] 23 list');
    const o2 = oracle.getFactorKeys[2];
    assertEq(o2.fullKeyCount, 490, 'oracle[2] 490');
    // Cross-path
    const emptyFull = dec(fx, 'emptyFull');
    assertEq(keysOf(emptyFull).length, 467, 'emptyFull 467');
    assertKeysEq(dec(fx, 'emptySubsetAge'), ['age'], 'emptySubsetAge');
    const emptyCheap = dec(fx, 'emptyTriggerCheap');
    assertKeysEq(emptyCheap, [...new Set([...CHEAP_KEYS, ...ORGANIC_KEYS])], 'emptyTriggerCheap');
    const emptyNull = dec(fx, 'emptyTriggerNull');
    assertEq(keysOf(emptyNull).length, 467, 'emptyTriggerNull 467');
    // preFilter instance
    const pfOut = dec(fx, 'pfOutKeys');
    assertEq([...pfOut].length, 23, 'pfOutKeys 23');
    assertDeepEq([...pfOut], GRADUAL_KEYS_SORTED, 'pfOutKeys == 23 gradual sorted');
    assertEq(dec(fx, 'pfSkip1'), 1, 'pfSkip1');
    assertDeepEq(dec(fx, 'pfNorm1'), [{ minAgeMinutes: 5, maxAgeMinutes: 10 }], 'pfNorm1');
    assertDeepEq(dec(fx, 'pfTracked'), [], 'pfTracked');
    assertEq(dec(fx, 'pfProbeState'), null, 'pfProbeState');
    assertEq(dec(fx, 'pfStats').trackedTokens, 0, 'pfStats trackedTokens');
    const pfIn = dec(fx, 'pfInKeys');
    assertEq([...pfIn].length, 490, 'pfInKeys 490');
    assertEq(dec(fx, 'pfSkip2'), 1, 'pfSkip2 skipped not reset');
    assertDeepEq(dec(fx, 'pfNorm2'), [{ minAgeMinutes: -1, maxAgeMinutes: 10 }], 'pfNorm2');
    assertEq(dec(fx, 'pfxSkip'), true, 'pfxSkip');
    assertEq(dec(fx, 'pfxFull'), null, 'pfxFull null');
    assertEq(dec(fx, 'pfxTriggerAge'), null, 'pfxTriggerAge null');
    assertEq(dec(fx, 'pfxSkippedAfter3'), 3, 'pfxSkippedAfter3');
}

const GRADUAL_KEYS_LIST = Object.freeze([
    'trendTotalReturn', 'trendRiseRatio', 'trendCV', 'trendRecentDownCount', 'trendRecentDownRatio',
    'trendConsecutiveDowns', 'trendDrawdownFromWindowHigh',
    'trendPriceUp', 'trendMedianUp', 'trendSlope', 'trendStrengthScore',
    'holderTrendGrowthRatio', 'holderTrendRiseRatio', 'holderTrendCV',
    'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio', 'holderTrendConsecutiveDecreases',
    'holderTrendHolderCountUp', 'holderTrendMedianUp', 'holderTrendSlope', 'holderTrendStrengthScore',
    'holderTrendSlopeExSniper', 'holderTrendRecent4RiseCount',
]);
const GRADUAL_KEYS_SORTED = Object.freeze([...GRADUAL_KEYS_LIST].sort());

// ───────────────────────── 2. fa-t4i-neededkeys-001 ─────────────────────────

const NK_TOKEN = '0xt4i_nk';

function makeNkTicks() {
    const wallets = ['0xw1', '0xw2', '0xw3'];
    const ticks = [];
    for (let i = 0; i < 10; i++) {
        const price = 5e-9 * (1 + i * 0.05);
        ticks.push({
            token_address: NK_TOKEN,
            trade_type: i < 7 ? 'buy' : 'sell',
            trader_address: wallets[i % 3],
            sender_address: wallets[i % 3],
            price_bnb: price,
            price_usd: price * 600,
            bnb_amount: 0.1 + i * 0.02,
            token_amount: 1e6,
            offers: 0,
            funds_bnb: 0,
            block_number: 100 + i,
            timestamp: T0 + 1000 + i * 1000,
            tx_hash: `0xnk${i}`,
            log_index: i,
            price_outlier: false,
        });
    }
    return ticks;
}

function buildNeededKeys001() {
    const ops = [];
    const ticks = makeNkTicks();
    reg(ops, NK_TOKEN, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'NK' });
    for (const t of ticks) ptTick(ops, t, { emitFactors: false });
    const now = T0 + 20000;
    buildTrig(ops, NK_TOKEN, now, null, 'nkNull');
    buildTrig(ops, NK_TOKEN, now, [], 'nkEmptyArr');
    buildTrig(ops, NK_TOKEN, now, new Set(), 'nkEmptySet');
    buildTrig(ops, NK_TOKEN, now, ['age'], 'nkAge');
    buildTrig(ops, NK_TOKEN, now, ['notAKey'], 'nkNotAKey');
    buildTrig(ops, NK_TOKEN, now, ['age', 'trendSlope', 'cheatGrade'], 'nkMixed');
    buildTrig(ops, NK_TOKEN, now, ['trendDataPoints'], 'nkTrendDP');
    buildTrig(ops, NK_TOKEN, now, ['holderTrendDataPoints'], 'nkHolderTrendDP');
    buildTrig(ops, NK_TOKEN, now, ['tokenAgeSecSinceFirstBigBuy05'], 'nkFbb05');
    buildTrig(ops, NK_TOKEN, now, ['holderRecent4BlockNetChange'], 'nkHh');
    buildTrig(ops, NK_TOKEN, now, ['secSinceOrganicShape', 'notAKey'], 'nkOrgSlow');
    buildTrig(ops, NK_TOKEN, now, ['minVsFirstPricePct'], 'nkMinVsFirst');
    buildTrig(ops, NK_TOKEN, now, ALL_KEYS, 'nkAll490');
    state(ops, NK_TOKEN, [
        '_organicShapeLastMs', '_organicShapeLastEvalMs',
        '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs',
        '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs',
    ], 'nkState');

    // 独立持仓实例（T4f PositionState：setBuyState 全键仓，不手写 PositionState 字段）
    newFa(ops, 'held', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'held' });
    reg(ops, NK_TOKEN, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'NK' });
    for (const t of ticks) ptTick(ops, t, { emitFactors: false });
    call(ops, 'setBuyState', {
        token: NK_TOKEN,
        buyState: { buyPriceBnb: 1e-8, buyPriceUsd: 7.45e-6, buyTime: T0 + 2000, buySignalAt: T0 + 1000 },
    }, 'heldSetBuy');
    state(ops, NK_TOKEN, ['_positions', '_lastPositionKey'], 'heldPosState');
    buildTrig(ops, NK_TOKEN, now, [], 'heldEmptyArr');
    buildTrig(ops, NK_TOKEN, now, ['age'], 'heldAge');
    buildTrig(ops, NK_TOKEN, now, ['notAKey'], 'heldNotAKey');
    // 副作用矩阵（独立实例，避免前序 full 推进污染）：neededKeys 不推进 mmShape/organic；all490 推进 organic 不推进 mmShape
    newFa(ops, 'sideA', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'sideA' });
    reg(ops, NK_TOKEN, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'NK' }, 'sideA');
    for (const t of ticks) ptTick(ops, t, { emitFactors: false }, 'sideA');
    state(ops, NK_TOKEN, ['_organicShapeLastMs', '_organicShapeLastEvalMs', '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs', '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs'], 'sideABefore', 'sideA');
    buildTrig(ops, NK_TOKEN, now, ['notAKey'], 'sideABase', 'sideA');
    state(ops, NK_TOKEN, ['_organicShapeLastMs', '_organicShapeLastEvalMs', '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs', '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs'], 'sideAAfterBase', 'sideA');

    newFa(ops, 'sideB', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'sideB' });
    reg(ops, NK_TOKEN, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'NK' }, 'sideB');
    for (const t of ticks) ptTick(ops, t, { emitFactors: false }, 'sideB');
    buildTrig(ops, NK_TOKEN, now, ALL_KEYS, 'sideBAll490', 'sideB');
    state(ops, NK_TOKEN, ['_organicShapeLastMs', '_organicShapeLastEvalMs', '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs', '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs'], 'sideBAfterAll490', 'sideB');
    ops.push({ op: 'useInstance', instance: 'default' });

    return mkDef('fa-t4i-neededkeys-001', {
        scope: 'independent',
        requires: PREREQS_ALL_PRIOR.slice(),
        description: '固定 10-tick 序列（2 个 10s price bucket → priceSeries 2 点；10 个块 → holderSeries 8 点/exSniper 6 点）+ 固定时钟 T0+20000：neededKeys 全序列 null/[]/Set()/age/notAKey/mixed/trendDP/holderTrendDP/fbb05/hh/orgSlow/minVsFirst/all490；持仓实例（T4f setBuyState 全键 PositionState）[]/age/notAKey',
        ops,
        notes: '键集长度 486/0/0/1/445/452/452/459/446/446/446/445/486；持仓 445；base 445 与 full 486 逐键值与差值清单由 JS oracle 录制（analysis，不写死差值个数）；mmShape/organic 状态推进差异由调用顺序真实录制，nkState 锁推进后状态。',
    });
}

function checkNeededKeys001(fx) {
    const expected = {
        nkNull: 486, nkEmptyArr: 0, nkEmptySet: 0, nkAge: 1,
        nkNotAKey: 445, nkMixed: 452, nkTrendDP: 452, nkHolderTrendDP: 459,
        nkFbb05: 446, nkHh: 446, nkOrgSlow: 446, nkMinVsFirst: 445,
        nkAll490: 486, heldEmptyArr: 445, heldAge: 445, heldNotAKey: 445,
    };
    for (const [id, n] of Object.entries(expected)) {
        const v = dec(fx, id);
        assertEq(keysOf(v).length, n, `${id} key count`);
    }
    assertKeysEq(dec(fx, 'nkEmptyArr'), [], 'nkEmptyArr keys');
    assertKeysEq(dec(fx, 'nkEmptySet'), [], 'nkEmptySet keys');
    assertKeysEq(dec(fx, 'nkAge'), ['age'], 'nkAge keys');

    const full = dec(fx, 'nkNull');
    const base = dec(fx, 'nkNotAKey');
    const fullKeys = keysOf(full);
    const baseKeys = keysOf(base);
    const fullSet = new Set(fullKeys);
    const baseSet = new Set(baseKeys);
    for (const k of baseKeys) if (!fullSet.has(k)) throw new Error(`nk base key not in full: ${k}`);
    assertEq(fullKeys.filter((k) => !baseSet.has(k)).length, 41, 'full-base condition group keys 41');

    // mixed: 7 trend keys emitted (prices=2 < 4)
    const mixed = dec(fx, 'nkMixed');
    const mixedKeys = keysOf(mixed);
    for (const k of ['trendTotalReturn', 'trendRiseRatio', 'trendCV', 'trendRecentDownCount',
        'trendRecentDownRatio', 'trendConsecutiveDowns', 'trendDrawdownFromWindowHigh']) {
        assertTrue(mixedKeys.includes(k), `mixed has ${k}`);
    }
    for (const k of ['trendPriceUp', 'trendMedianUp', 'trendSlope', 'trendStrengthScore']) {
        assertFalse(mixedKeys.includes(k), `mixed lacks ${k}`);
    }
    assertEq(mixed.cheatGrade, full.cheatGrade, 'mixed cheatGrade equals full');
    assertEq(mixed.age, full.age, 'mixed age equals full');

    const trendDP = dec(fx, 'nkTrendDP');
    assertKeysEq(trendDP, mixedKeys, 'nkTrendDP same keys as mixed');
    assertEq(trendDP.trendDataPoints, 2, 'trendDataPoints=2');

    const holder = dec(fx, 'nkHolderTrendDP');
    const holderKeys = keysOf(holder);
    for (const k of ['holderTrendDataPoints', 'holderTrendGrowthRatio', 'holderTrendRiseRatio',
        'holderTrendCV', 'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio',
        'holderTrendConsecutiveDecreases', 'holderTrendHolderCountUp', 'holderTrendMedianUp',
        'holderTrendSlope', 'holderTrendStrengthScore', 'holderTrendDataPointsExSniper',
        'holderTrendSlopeExSniper', 'holderTrendRecent4RiseCount']) {
        assertTrue(holderKeys.includes(k), `holderTrend has ${k}`);
    }
    assertEq(holder.holderTrendDataPoints, 8, 'holderTrendDataPoints=8');
    assertEq(holder.holderTrendDataPointsExSniper, 6, 'holderTrendDataPointsExSniper=6');

    const fbb = dec(fx, 'nkFbb05');
    const fbbKeys = keysOf(fbb);
    assertTrue(fbbKeys.includes('tokenAgeSecSinceFirstBigBuy05'), 'fbb05 request key');
    assertFalse(fbbKeys.includes('tokenAgeSecSinceFirstBigBuy08'), 'fbb05 excludes 08 key');
    assertFalse(fbbKeys.includes('tokenAgeSecSinceFirstBigBuy05') && fbbKeys.includes('tradedBlkCountSinceFirstBigBuy05'), 'fbb single-key filter');

    const hh = dec(fx, 'nkHh');
    const hhKeys = keysOf(hh);
    assertTrue(hhKeys.includes('holderRecent4BlockNetChange'), 'hh request key');
    assertFalse(hhKeys.includes('holderFastDrawdownHit'), 'hh single-key filter');

    const orgSlow = dec(fx, 'nkOrgSlow');
    const orgKeys = keysOf(orgSlow);
    assertTrue(orgKeys.includes('secSinceOrganicShape'), 'orgSlow has secSinceOrganicShape');
    assertTrue(orgKeys.includes('tokenAgeSec'), 'orgSlow deps present');
    assertEq(baseKeys.length + 1, orgKeys.length, 'orgSlow = base + organic');

    // analysis 字段与真实期望一致
    const a = fx.analysis;
    assertEq(a.fullKeyCount, 486, 'analysis.fullKeyCount');
    assertEq(a.baseKeyCount, 445, 'analysis.baseKeyCount');
    assertEq(a.missingInBase.length, 41, 'analysis.missingInBase 41');
    assertEq(a.diffKeyCount + a.equalKeyCount, 445, 'analysis diff+equal=445');
    assertEq(a.diffKeysSorted.length, a.diffKeyCount, 'analysis diffKeysSorted len');
    assertTrue(a.equalKeysCountCheck, 'analysis equalKeysCountCheck');

    // all490 vs full 逐键 Object.is
    const all490 = dec(fx, 'nkAll490');
    assertEq(keysOf(all490).length, keysOf(full).length, 'all490 keys == full keys');
    assertDeepEq(keysOf(all490), fullKeys, 'all490 key list == full key list');
    for (const k of fullKeys) {
        if (!Object.is(full[k], all490[k])) throw new Error(`all490 vs full differ at ${k}: ${String(full[k])} vs ${String(all490[k])}`);
    }

    // 持仓 PositionState 编码（T4f 规则）
    const posState = dec(fx, 'heldPosState');
    assertTrue(posState._positions instanceof Map, 'heldPosState._positions Map');
    assertEq(posState._lastPositionKey, 'default', 'heldPosState lastKey');
    const pos = posState._positions.get('default');
    assertTrue(!!pos && typeof pos === 'object', 'held pos object');
    assertEq(pos.buyPriceBnb, 1e-8, 'pos.buyPriceBnb');
    assertEq(pos.buyTime, T0 + 2000, 'pos.buyTime');
    assertEq(pos.buySignalAt, T0 + 1000, 'pos.buySignalAt');
    assertTrue(Object.keys(pos).length >= 20, 'pos full PositionState keys >=20');
    for (const k of ['buyPriceBnb', 'buyPriceUsd', 'buyTime', 'buySignalAt', 'highestPriceSinceBuyBnb', 'peakProfitPct']) {
        assertTrue(Object.prototype.hasOwnProperty.call(pos, k), `pos has ${k}`);
    }
    assertEq(dec(fx, 'heldSetBuy'), undefined, 'heldSetBuy undefined');
    // held neededKeys [] / ['age'] / ['notAKey'] 均走完整路径 base 445
    for (const id of ['heldEmptyArr', 'heldAge', 'heldNotAKey']) {
        assertEq(dec(fx, id).age, full.age, `${id}.age == full.age`);
        assertKeysEq(dec(fx, id), baseKeys, `${id} == base key set`);
    }
    const ns = dec(fx, 'nkState');
    for (const k of ['_organicShapeLastMs', '_organicShapeLastEvalMs', '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs', '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs']) {
        assertTrue(Object.prototype.hasOwnProperty.call(ns, k), `nkState has ${k}`);
    }
    // 副作用矩阵：neededKeys 不推进 mmShape/organic；all490 推进 organic、不推进 mmShape
    const sa0 = dec(fx, 'sideABefore');
    const sa1 = dec(fx, 'sideAAfterBase');
    assertDeepEq(sa1, sa0, 'sideAAfterBase state unchanged');
    assertEq(sa1._organicShapeLastEvalMs, null, 'sideA organic not advanced');
    assertEq(sa1._mmShapeLastEvalMs, null, 'sideA mmShape not advanced');
    const sb = dec(fx, 'sideBAfterAll490');
    assertEq(sb._organicShapeLastEvalMs, T0 + 20000, 'sideB organic advanced');
    assertEq(sb._mmShapeLastEvalMs, null, 'sideB mmShape not advanced (neededKeys)');
    assertEq(sb._mmShapeStrictLastEvalMs, null, 'sideB mmShapeStrict not advanced');
    const sbAll = dec(fx, 'sideBAll490');
    assertEq(keysOf(sbAll).length, 486, 'sideBAll490 486');
    for (const k of keysOf(sbAll)) {
        if (!Object.is(full[k], sbAll[k])) throw new Error(`sideBAll490 ${k} differs from full`);
    }
}

// ───────────────────────── 3. fa-t4i-cheap-001 ─────────────────────────

const ORG_GOOD = Object.freeze({
    tokenAgeSec: 3, actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.5, blockGapLe1Pct16: 80,
    bundle2WalletBnbSharePct: 60, firstBlockBuySupplyPct: 24.99, launchBundleClusterSharePct: 40,
    currentVsLaunchPct: 80, tradedBlkCount: 5, minMaxBlockSpan: 5, gmgnRouterBuySharePct: 60,
    riseSpeed: 450,
});

function buildCheap001() {
    const ops = [];
    call(ops, 'getTriggerCheapKeys', {}, 'cheapKeys');
    call(ops, 'getOrganicDependencyKeys', {}, 'organicKeys');
    call(ops, 'readSubsetFastKeys', {}, 'fastKeys');

    // isOrganicShapeMatched 14 子句边界 + 缺键/非有限/非 number
    const orgCases = [
        ['good', ORG_GOOD, true],
        ['badRise', { ...ORG_GOOD, riseSpeed: 449.99 }, false],
        ['empty', {}, false],
        ['null', null, false],
        ['badTokenAge', { ...ORG_GOOD, tokenAgeSec: 2.999 }, false],
        ['badAct', { ...ORG_GOOD, actTotalBnb: 2.0999 }, false],
        ['badTps', { ...ORG_GOOD, tradesPerSecSinceLaunch: 1.4999 }, false],
        ['badBlockGap', { ...ORG_GOOD, blockGapLe1Pct16: 79.999 }, false],
        ['badBundle2', { ...ORG_GOOD, bundle2WalletBnbSharePct: 59.999 }, false],
        ['boundFirstBlock25', { ...ORG_GOOD, firstBlockBuySupplyPct: 25 }, false],
        ['badLaunchCluster', { ...ORG_GOOD, launchBundleClusterSharePct: 40.001 }, false],
        ['badCurVsLow', { ...ORG_GOOD, currentVsLaunchPct: 79.999 }, false],
        ['okCurVs300', { ...ORG_GOOD, currentVsLaunchPct: 300 }, true],
        ['badCurVsHigh', { ...ORG_GOOD, currentVsLaunchPct: 300.001 }, false],
        ['badTraded4', { ...ORG_GOOD, tradedBlkCount: 4 }, false],
        ['okTraded70', { ...ORG_GOOD, tradedBlkCount: 70 }, true],
        ['badTraded71', { ...ORG_GOOD, tradedBlkCount: 71 }, false],
        ['badSpan', { ...ORG_GOOD, minMaxBlockSpan: 4.999 }, false],
        ['okGmgn60', { ...ORG_GOOD, gmgnRouterBuySharePct: 60 }, true],
        ['badGmgnHigh', { ...ORG_GOOD, gmgnRouterBuySharePct: 60.001 }, false],
        ['badRise449999', { ...ORG_GOOD, riseSpeed: 449.999 }, false],
        ['missingRise', (() => { const f = { ...ORG_GOOD }; delete f.riseSpeed; return f; })(), false],
        ['nullRise', { ...ORG_GOOD, riseSpeed: null }, false],
        ['nanRise', { ...ORG_GOOD, riseSpeed: NaN }, false],
        ['infRise', { ...ORG_GOOD, riseSpeed: Infinity }, false],
        ['negInfTps', { ...ORG_GOOD, tradesPerSecSinceLaunch: -Infinity }, false],
        ['strRise', { ...ORG_GOOD, riseSpeed: '450' }, false],
        ['boolRise', { ...ORG_GOOD, riseSpeed: true }, false],
    ];
    for (const [name, factors] of orgCases) {
        call(ops, 'isOrganicShapeMatched', { factors }, `org_${name}`);
    }

    // collectFactorKeys A1/A2
    const A1 = "a >= 1 AND (b IS NULL OR c != 'flap') AND d == 2 AND e IS NOT NULL AND f > -0.5 AND g == h";
    call(ops, 'collectFactorKeys', { cond: A1 }, 'collectA1');
    call(ops, 'collectFactorKeys', { cond: A1, asAst: true }, 'collectA1Ast');
    call(ops, 'collectFactorKeys', { cond: 'tokenAgeSec >= 15 AND actTotalBnb >= 2.5' }, 'collectA2Str');
    call(ops, 'collectFactorKeys', { cond: 'tokenAgeSec >= 15 AND actTotalBnb >= 2.5', asAst: true }, 'collectA2Ast');

    // extractBuyRangeFromCondition 矩阵（spec §6.3）
    const rangeCases = [
        ['min12', 'age > 1.2'],
        ['max3', 'age <= 3'],
        ['both133_30', 'age >= 1.33 AND age <= 30 AND volume > 5'],
        ['andNested', '(age > 1 AND x < 2) AND age < 5'],
        ['orWithNonAge', 'age > 1 OR volume > 5'],
        ['orBothNonAge', '(age > 1 AND x < 2) OR y > 3'],
        ['badRight', 'age > abc'],
        ['tokOrAnd', 'tokenAgeSec < 90 OR (tradeCount >= 25 AND tokenAgeSec < 600)'],
        ['tokOrBare', 'tokenAgeSec < 90 OR tradeCount >= 25'],
        ['orEnvelope', '(age >= 1 AND age <= 5) OR (age >= 10 AND age <= 20)'],
        ['empty', ''],
        ['syntaxErr', 'age > ('],
        ['noAgeOrNullArm', 'holderTrendGrowthRatio >= 55 OR holderTrendGrowthRatio IS NULL'],
    ];
    for (const [name, cond] of rangeCases) {
        call(ops, 'extractBuyRangeFromCondition', { cond }, `range_${name}`);
    }
    call(ops, 'extractBuyRangeFromCondition', { cond: 'age >= 1.33 AND age <= 30', asAst: true }, 'range_ast');
    call(ops, 'extractBuyRangeFromCondition', { cond: 'tokenAgeSec >= 90' }, 'range_tokMin');
    call(ops, 'extractBuyRangeFromCondition', { cond: 'tokenAgeSec <= 90' }, 'range_tokMax');

    // evaluateTri A3 真值表 + null knownKeys / known-but-missing
    const F = { a: 1, b: 2, c: null, n: 5, platform: 'flap' };
    const KNOWN = ['a', 'b', 'c', 'platform', 'n'];
    const triCases = [
        ['aGe1', 'a >= 1', F, KNOWN],
        ['aLt0', 'a < 0', F, KNOWN],
        ['missGt1', 'missing > 1', F, KNOWN],
        ['missIsNull', 'missing IS NULL', F, KNOWN],
        ['missIsNotNull', 'missing IS NOT NULL', F, KNOWN],
        ['missAndFalse', 'missing > 1 AND a < 0', F, KNOWN],
        ['falseAndMiss', 'a < 0 AND missing > 1', F, KNOWN],
        ['missAndTrue', 'missing > 1 AND a >= 1', F, KNOWN],
        ['missOrTrue', 'missing > 1 OR a >= 1', F, KNOWN],
        ['trueOrMiss', 'a >= 1 OR missing > 1', F, KNOWN],
        ['missOrFalse', 'missing > 1 OR a < 0', F, KNOWN],
        ['paren', '(missing > 1 OR a < 0) AND b == 2', F, KNOWN],
        ['cGt1', 'c > 1', F, KNOWN],
        ['cIsNull', 'c IS NULL', F, KNOWN],
        ['cIsNotNull', 'c IS NOT NULL', F, KNOWN],
        ['platformNeq', "platform != 'flap'", F, KNOWN],
        ['platformEq', "platform == 'flap'", F, KNOWN],
        ['platformGtStr', "platform > 'a'", F, KNOWN],
        ['unknownNoKnownAndFalse', 'missing > 1 AND a < 0', F, null],
        ['unknownNoKnownOrTrue', 'missing > 1 OR a >= 1', F, null],
        ['unknownNoKnownBare', 'missing > 1', F, null],
        ['unknownNoKnownIsNull', 'missing IS NULL', F, null],
        ['knownMissingIsNull', 'zzz IS NULL', { a: 1 }, ['a', 'zzz']],
        ['knownMissingGt', 'zzz > 1', { a: 1 }, ['a', 'zzz']],
        ['astParse', 'a >= 1 AND b < 3 OR c IS NULL', F, KNOWN],
    ];
    for (const [name, cond, factors, known] of triCases) {
        call(ops, 'evaluateTri', { cond, factors, knownKeys: known }, `tri_${name}`);
    }
    call(ops, 'evaluateTri', { cond: 'a >= 1 AND b < 3 OR c IS NULL', factors: F, knownKeys: KNOWN, asAst: true }, 'tri_ast');

    // deriveTriggerKeys：主包全部买腿（85/53）+ 忽略非法/非 buy 腿
    const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
    const packLegs = PACK_DEFINITION.buyLegs.map((l) => ({ action: l.action, condition: l.condition }));
    call(ops, 'deriveTriggerKeys', { legs: packLegs }, 'packDerive');
    call(ops, 'deriveTriggerKeys', {
        legs: [
            { action: 'sell', condition: 'tokenAgeSec >= 1' },
            { action: 'buy', condition: 'a > (' },
        ],
    }, 'deriveIgnore');
    call(ops, 'deriveTriggerKeys', { legs: [] }, 'deriveEmpty');

    return mkDef('fa-t4i-cheap-001', {
        scope: 'independent',
        requires: ['T4a'],
        aliases: ['fa-t4i-trigger-keys-001'],
        description: '常量导出（TRIGGER_CHEAP_KEYS 108 / ORGANIC_SHAPE_DEPENDENCY_KEYS 12 / 源 _SUBSET_FAST_KEY_LIST 176）；isOrganicShapeMatched 14 子句边界/缺键/非有限/非 number；collectFactorKeys A1/A2 字符串+AST；extractBuyRangeFromCondition 矩阵+AST；evaluateTri 真值表（KNOWN/null known/known-but-missing）；deriveTriggerKeys 主包 85/53 + 非法/非 buy 忽略',
        ops,
        notes: 'spec §7.2 的 fa-t4i-trigger-keys-001 指针 = 本 fixture 的 deriveTriggerKeys 段（aliases 字段）；mayTrigger 不新增 op，复用 rust/fixtures/strategy/engine/eval-sort-cases.json（54 处 mayTrigger）。analysis 记录三清单 sha/包含关系/主包 85-53。',
    });
}

function checkCheap001(fx) {
    const cheap = dec(fx, 'cheapKeys');
    assertDeepEq(cheap, CHEAP_KEYS, 'cheapKeys export exact source order');
    const organic = dec(fx, 'organicKeys');
    assertDeepEq(organic, ORGANIC_KEYS, 'organicKeys export exact source order');
    const fast = dec(fx, 'fastKeys');
    assertDeepEq(fast, FAST_KEYS, 'fastKeys source order');
    assertEq(fast.length, 176, 'fast 176');
    assertEq(sha256([...fast].sort().join('\n')), 'f3d25d08708d3286f99d015948e776273ee7f8cb288cfc736906322caac1a27b', 'fast sha');

    const orgCases = {
        good: true, badRise: false, empty: false, null: false,
        badTokenAge: false, badAct: false, badTps: false, badBlockGap: false, badBundle2: false,
        boundFirstBlock25: false, badLaunchCluster: false, badCurVsLow: false, okCurVs300: true,
        badCurVsHigh: false, badTraded4: false, okTraded70: true, badTraded71: false,
        badSpan: false, okGmgn60: true, badGmgnHigh: false, badRise449999: false,
        missingRise: false, nullRise: false, nanRise: false, infRise: false, negInfTps: false,
        strRise: false, boolRise: false,
    };
    for (const [name, exp] of Object.entries(orgCases)) {
        assertEq(dec(fx, `org_${name}`), exp, `org_${name}`);
    }
    assertDeepEq(dec(fx, 'collectA1'), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], 'collectA1');
    assertDeepEq(dec(fx, 'collectA1Ast'), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], 'collectA1Ast');
    assertDeepEq(dec(fx, 'collectA2Str'), ['actTotalBnb', 'tokenAgeSec'], 'collectA2Str');
    assertDeepEq(dec(fx, 'collectA2Ast'), ['actTotalBnb', 'tokenAgeSec'], 'collectA2Ast');

    const rangeExp = {
        range_min12: { minAgeMinutes: 1.2 },
        range_max3: { maxAgeMinutes: 3 },
        range_both133_30: { minAgeMinutes: 1.33, maxAgeMinutes: 30 },
        range_andNested: { minAgeMinutes: 1, maxAgeMinutes: 5 },
        range_orWithNonAge: null,
        range_orBothNonAge: null,
        range_badRight: null,
        range_tokOrAnd: { maxAgeMinutes: 10 },
        range_tokOrBare: null,
        range_orEnvelope: { minAgeMinutes: 1, maxAgeMinutes: 20 },
        range_empty: null,
        range_syntaxErr: null,
        range_noAgeOrNullArm: null,
        range_ast: { minAgeMinutes: 1.33, maxAgeMinutes: 30 },
        range_tokMin: { minAgeMinutes: 1.5 },
        range_tokMax: { maxAgeMinutes: 1.5 },
    };
    for (const [id, exp] of Object.entries(rangeExp)) assertDeepEq(dec(fx, id), exp, id);

    const triExp = {
        tri_aGe1: true, tri_aLt0: false, tri_missGt1: null, tri_missIsNull: null,
        tri_missIsNotNull: null, tri_missAndFalse: false, tri_falseAndMiss: false,
        tri_missAndTrue: null, tri_missOrTrue: true, tri_trueOrMiss: true, tri_missOrFalse: null,
        tri_paren: null, tri_cGt1: false, tri_cIsNull: true, tri_cIsNotNull: false,
        tri_platformNeq: false, tri_platformEq: true, tri_platformGtStr: false,
        tri_unknownNoKnownAndFalse: false, tri_unknownNoKnownOrTrue: true,
        tri_unknownNoKnownBare: false, tri_unknownNoKnownIsNull: true,
        tri_knownMissingIsNull: true, tri_knownMissingGt: false,
        tri_astParse: true,
    };
    for (const [id, exp] of Object.entries(triExp)) assertEq(dec(fx, id), exp, id);

    const derive = dec(fx, 'packDerive');
    assertEq(derive.buyTriggerKeys.length, 85, 'packDerive buyTriggerKeys 85');
    assertEq(derive.triggerCheapKeys.length, 53, 'packDerive triggerCheapKeys 53');
    const fastSet = new Set(FAST_KEYS);
    for (const k of derive.buyTriggerKeys) assertTrue(fastSet.has(k), `pack trigger key fast: ${k}`);
    const cheapSet = new Set(CHEAP_KEYS);
    for (const k of derive.triggerCheapKeys) assertTrue(cheapSet.has(k), `pack cheap key cheap: ${k}`);
    assertEq(derive.buyTriggerKeys.filter((k) => cheapSet.has(k)).length, 53, 'intersection 53');
    const ign = dec(fx, 'deriveIgnore');
    assertEq(ign.buyTriggerKeys, null, 'deriveIgnore buy null');
    assertEq(ign.triggerCheapKeys, null, 'deriveIgnore cheap null');
    const emp = dec(fx, 'deriveEmpty');
    assertEq(emp.buyTriggerKeys, null, 'deriveEmpty buy null');
    assertEq(emp.triggerCheapKeys, null, 'deriveEmpty cheap null');
    assertEq(fx.aliases && fx.aliases[0], 'fa-t4i-trigger-keys-001', 'alias pointer');
    const a = fx.analysis;
    assertEq(a.subsetFastKeyCount, 176, 'analysis fast count');
    assertEq(a.triggerCheapKeyCount, 108, 'analysis cheap count');
    assertEq(a.organicDependencyKeyCount, 12, 'analysis organic count');
    assertEq(a.cheapUnionOrganicCount, 110, 'analysis union 110');
    assertEq(a.packBuyTriggerKeyCount, 85, 'analysis pack 85');
    assertEq(a.packTriggerCheapKeyCount, 53, 'analysis pack 53');
    assertTrue(a.cheapAllInFast && a.organicAllInFast && a.allThreeInAll490 && a.packBuyTriggersAllFast, 'analysis includes');
}

// ───────────────────────── 4. fa-t4i-prefilter-001 ─────────────────────────

function buildPrefilter001() {
    const ops = [];
    // 归一化
    call(ops, 'setPreFilter', { ranges: null });
    call(ops, 'getPreFilter', {}, 'normNull');
    call(ops, 'setPreFilter', { ranges: [] });
    call(ops, 'getPreFilter', {}, 'normEmptyArr');
    call(ops, 'setPreFilter', { ranges: { minAgeMinutes: 2 } });
    call(ops, 'getPreFilter', {}, 'normSingleObj');
    call(ops, 'setPreFilter', { ranges: [{ maxAgeMinutes: '10' }] });
    call(ops, 'getPreFilter', {}, 'normStrMax');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 0 }] });
    call(ops, 'getPreFilter', {}, 'normZeroMin');
    call(ops, 'setPreFilter', { ranges: [{}] });
    call(ops, 'getPreFilter', {}, 'normEmptyObj');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: NaN, maxAgeMinutes: NaN }] });
    call(ops, 'getPreFilter', {}, 'normNaN');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: null, maxAgeMinutes: undefined }] });
    call(ops, 'getPreFilter', {}, 'normNullUndefBounds');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 2, maxAgeMinutes: 4 }, { minAgeMinutes: 6, maxAgeMinutes: 8 }] });
    call(ops, 'getPreFilter', {}, 'normMulti');
    call(ops, 'setPreFilter', { ranges: null });
    call(ops, 'getPreFilter', {}, 'normCleared');

    // 边界 [2,10] + 三路同结果/计数
    reg(ops, '0xpf', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'PF' });
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 2, maxAgeMinutes: 10 }] });
    const bNow = (m) => T0 + m * MIN;
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(1.999) }, 'b1999Skip');
    call(ops, 'getPreFilterSkipped', {}, 'b1999Sk1');
    build(ops, '0xpf', bNow(1.999), 'b1999Build');
    call(ops, 'getPreFilterSkipped', {}, 'b1999Sk2');
    buildTrig(ops, '0xpf', bNow(1.999), ['age'], 'b1999Trig');
    call(ops, 'getPreFilterSkipped', {}, 'b1999Sk3');

    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(2) }, 'b2Skip');
    buildTrig(ops, '0xpf', bNow(2), ['age'], 'b2Trig');
    build(ops, '0xpf', bNow(2), 'b2Build');
    call(ops, 'getPreFilterSkipped', {}, 'b2Sk');

    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(10) }, 'b10Skip');
    buildTrig(ops, '0xpf', bNow(10), ['age'], 'b10Trig');
    call(ops, 'getPreFilterSkipped', {}, 'b10Sk');

    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(10.001) }, 'b10001Skip');
    call(ops, 'getPreFilterSkipped', {}, 'b10001Sk1');
    build(ops, '0xpf', bNow(10.001), 'b10001Build');
    buildTrig(ops, '0xpf', bNow(10.001), ['age'], 'b10001Trig');
    call(ops, 'getPreFilterSkipped', {}, 'b10001Sk2');

    // NaN 界永不跳
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: NaN, maxAgeMinutes: NaN }] });
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(1) }, 'nanSkip');
    buildTrig(ops, '0xpf', bNow(1), ['age'], 'nanTrig');
    call(ops, 'getPreFilterSkipped', {}, 'nanSk');

    // 字符串界 ToNumber 等效
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: '2', maxAgeMinutes: '10' }] });
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(1.999) }, 'str1999Skip');
    call(ops, 'getPreFilterSkipped', {}, 'str1999Sk');
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(2) }, 'str2Skip');
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(10) }, 'str10Skip');
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(10.001) }, 'str10001Skip');
    call(ops, 'getPreFilterSkipped', {}, 'str10001Sk');

    // 缺省下界 -∞ / 负 age
    call(ops, 'setPreFilter', { ranges: [{ maxAgeMinutes: 1 }] });
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: T0 - MIN }, 'negAgeMax1Skip');
    buildTrig(ops, '0xpf', T0 - MIN, ['age'], 'negAgeMax1Trig');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 1 }] });
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: T0 - MIN }, 'negAgeMin1Skip');
    call(ops, 'getPreFilterSkipped', {}, 'negAgeMin1Sk');

    // 清除恢复 + 计数不清零
    call(ops, 'setPreFilter', { ranges: null });
    call(ops, 'getPreFilter', {}, 'clearedAfter');
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: bNow(1.999) }, 'clearedSkip');
    buildTrig(ops, '0xpf', bNow(1.999), ['age'], 'clearedTrig');
    call(ops, 'getPreFilterSkipped', {}, 'clearedSk');

    // 持仓豁免（T4f setBuyState 全键 PositionState）+ 清仓恢复跳过
    reg(ops, '0xfh', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'FH' });
    call(ops, 'setBuyState', {
        token: '0xfh',
        buyState: { buyPriceBnb: 1e-8, buyPriceUsd: 7.45e-6, buyTime: T0 + 2000, buySignalAt: T0 + 1000 },
    }, 'fhSetBuy');
    state(ops, '0xfh', ['_positions', '_lastPositionKey'], 'fhPos');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 5, maxAgeMinutes: 10 }] });
    call(ops, 'shouldSkipTickBuild', { token: '0xfh', now: bNow(1.999) }, 'heldOutSkip');
    build(ops, '0xfh', bNow(1.999), 'heldOutBuild');
    buildTrig(ops, '0xfh', bNow(1.999), ['age'], 'heldOutTrig');
    call(ops, 'getPreFilterSkipped', {}, 'heldOutSk');
    call(ops, 'clearBuyState', { token: '0xfh' }, 'fhClear');
    call(ops, 'shouldSkipTickBuild', { token: '0xfh', now: bNow(1.999) }, 'clearedHeldSkip');
    buildTrig(ops, '0xfh', bNow(1.999), ['age'], 'clearedHeldTrig');
    call(ops, 'getPreFilterSkipped', {}, 'clearedHeldSk');

    // 单次计数防双计（subset 出窗只 +1）
    reg(ops, '0xpf2', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'PF2' });
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 5, maxAgeMinutes: 10 }] });
    call(ops, 'getPreFilterSkipped', {}, 'pf2SkBefore');
    buildTrig(ops, '0xpf2', bNow(1), ['age'], 'pf2Trig');
    call(ops, 'getPreFilterSkipped', {}, 'pf2SkAfter');

    // createdAtMs=NaN（JS falsy → age=0）：preFilter [2,10] 出窗 skip/build/trigger 三路一致；
    // 换成 [-1,1] 后 age=0 在窗，不跳过（计数不变）。
    reg(ops, '0xnan', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'NAN' });
    patch(ops, '0xnan', { createdAtMs: NaN });
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 2, maxAgeMinutes: 10 }] });
    call(ops, 'shouldSkipTickBuild', { token: '0xnan', now: bNow(1) }, 'nanCreatedSkip');
    build(ops, '0xnan', bNow(1), 'nanCreatedBuild');
    buildTrig(ops, '0xnan', bNow(1), ['age'], 'nanCreatedTrig');
    call(ops, 'getPreFilterSkipped', {}, 'nanCreatedSk');
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: -1, maxAgeMinutes: 1 }] });
    call(ops, 'shouldSkipTickBuild', { token: '0xnan', now: bNow(1) }, 'nanInSkip');
    call(ops, 'getPreFilterSkipped', {}, 'nanInSk');
    buildTrig(ops, '0xnan', bNow(1), ['age']);
    call(ops, 'getPreFilterSkipped', {}, 'nanInSk2');

    return mkDef('fa-t4i-prefilter-001', {
        scope: 'independent',
        requires: ['T4a', 'T4f'],
        description: 'setPreFilter 归一化（null/[]/单对象/缺省 -Inf/0 保留/NaN/字符串界/多区间/清除）；[2,10] 边界 1.999/2/10/10.001 三路同结果同计数；NaN 界永不跳；字符串界 ToNumber；负 age 缺省下界 -∞；清除恢复且计数不清零；持仓豁免（T4f setBuyState 全键 PositionState）与清仓恢复；subset 出窗单计；createdAtMs=NaN falsy age=0 在窗/出窗一致',
        ops,
        notes: 'preFilter [null] TypeError 属 jsOnly（QA N11）公共 fixture 不收录；getPreFilter 保留原值（字符串界原样、缺省 ±Infinity 编码 $jsNumber）；计数逐次真实累加。',
    });
}

function checkPrefilter001(fx) {
    assertEq(dec(fx, 'normNull'), null, 'normNull');
    assertEq(dec(fx, 'normEmptyArr'), null, 'normEmptyArr');
    assertDeepEq(dec(fx, 'normSingleObj'), [{ minAgeMinutes: 2, maxAgeMinutes: Infinity }], 'normSingleObj');
    assertDeepEq(dec(fx, 'normStrMax'), [{ minAgeMinutes: -Infinity, maxAgeMinutes: '10' }], 'normStrMax');
    assertDeepEq(dec(fx, 'normZeroMin'), [{ minAgeMinutes: 0, maxAgeMinutes: Infinity }], 'normZeroMin');
    assertDeepEq(dec(fx, 'normEmptyObj'), [{ minAgeMinutes: -Infinity, maxAgeMinutes: Infinity }], 'normEmptyObj');
    const nanNorm = dec(fx, 'normNaN');
    assertTrue(Number.isNaN(nanNorm[0].minAgeMinutes) && Number.isNaN(nanNorm[0].maxAgeMinutes), 'normNaN');
    assertDeepEq(dec(fx, 'normNullUndefBounds'), [{ minAgeMinutes: -Infinity, maxAgeMinutes: Infinity }], 'normNullUndefBounds');
    assertDeepEq(dec(fx, 'normMulti'), [
        { minAgeMinutes: 2, maxAgeMinutes: 4 }, { minAgeMinutes: 6, maxAgeMinutes: 8 },
    ], 'normMulti');
    assertEq(dec(fx, 'normCleared'), null, 'normCleared');

    assertEq(dec(fx, 'b1999Skip'), true, 'b1999Skip');
    assertEq(dec(fx, 'b1999Sk1'), 1, 'b1999Sk1');
    assertEq(dec(fx, 'b1999Build'), null, 'b1999Build null');
    assertEq(dec(fx, 'b1999Sk2'), 2, 'b1999Sk2');
    assertEq(dec(fx, 'b1999Trig'), null, 'b1999Trig null');
    assertEq(dec(fx, 'b1999Sk3'), 3, 'b1999Sk3');
    assertEq(dec(fx, 'b2Skip'), false, 'b2Skip');
    assertKeysEq(dec(fx, 'b2Trig'), ['age'], 'b2Trig');
    const b2b = dec(fx, 'b2Build');
    assertEq(keysOf(b2b).length, 467, 'b2Build 467');
    assertEq(dec(fx, 'b2Sk'), 3, 'b2Sk');
    assertEq(dec(fx, 'b10Skip'), false, 'b10Skip');
    assertKeysEq(dec(fx, 'b10Trig'), ['age'], 'b10Trig');
    assertEq(dec(fx, 'b10Sk'), 3, 'b10Sk');
    assertEq(dec(fx, 'b10001Skip'), true, 'b10001Skip');
    assertEq(dec(fx, 'b10001Sk1'), 4, 'b10001Sk1');
    assertEq(dec(fx, 'b10001Build'), null, 'b10001Build');
    assertEq(dec(fx, 'b10001Trig'), null, 'b10001Trig');
    assertEq(dec(fx, 'b10001Sk2'), 6, 'b10001Sk2');

    assertEq(dec(fx, 'nanSkip'), false, 'nanSkip');
    assertKeysEq(dec(fx, 'nanTrig'), ['age'], 'nanTrig');
    assertEq(dec(fx, 'nanSk'), 6, 'nanSk');
    assertEq(dec(fx, 'str1999Skip'), true, 'str1999Skip');
    assertEq(dec(fx, 'str1999Sk'), 7, 'str1999Sk');
    assertEq(dec(fx, 'str2Skip'), false, 'str2Skip');
    assertEq(dec(fx, 'str10Skip'), false, 'str10Skip');
    assertEq(dec(fx, 'str10001Skip'), true, 'str10001Skip');
    assertEq(dec(fx, 'str10001Sk'), 8, 'str10001Sk');
    assertEq(dec(fx, 'negAgeMax1Skip'), false, 'negAgeMax1Skip');
    assertKeysEq(dec(fx, 'negAgeMax1Trig'), ['age'], 'negAgeMax1Trig');
    assertEq(dec(fx, 'negAgeMin1Skip'), true, 'negAgeMin1Skip');
    assertEq(dec(fx, 'negAgeMin1Sk'), 9, 'negAgeMin1Sk');
    assertEq(dec(fx, 'clearedAfter'), null, 'clearedAfter');
    assertEq(dec(fx, 'clearedSkip'), false, 'clearedSkip');
    assertKeysEq(dec(fx, 'clearedTrig'), ['age'], 'clearedTrig');
    assertEq(dec(fx, 'clearedSk'), 9, 'clearedSk count preserved');

    // held
    const fhPos = dec(fx, 'fhPos');
    assertTrue(fhPos._positions instanceof Map && fhPos._positions.has('default'), 'fhPos positions default');
    assertEq(dec(fx, 'heldOutSkip'), false, 'heldOutSkip');
    const heldBuild = dec(fx, 'heldOutBuild');
    assertEq(keysOf(heldBuild).length, 467, 'heldOutBuild 467');
    assertEq(dec(fx, 'heldOutSk'), 9, 'heldOutSk unchanged');
    const heldTrig = dec(fx, 'heldOutTrig');
    assertEq(keysOf(heldTrig).length, 445, 'heldOutTrig 445 base (full path)');
    assertEq(dec(fx, 'clearedHeldSkip'), true, 'clearedHeldSkip');
    assertEq(dec(fx, 'clearedHeldTrig'), null, 'clearedHeldTrig null');
    assertEq(dec(fx, 'clearedHeldSk'), 11, 'clearedHeldSk');
    assertEq(dec(fx, 'pf2SkBefore'), 11, 'pf2SkBefore');
    assertEq(dec(fx, 'pf2Trig'), null, 'pf2Trig null');
    assertEq(dec(fx, 'pf2SkAfter'), 12, 'pf2SkAfter single count');

    // createdAtMs=NaN (falsy -> age=0): out-of-window [2,10] + in-window [-1,1].
    assertEq(dec(fx, 'nanCreatedSkip'), true, 'nanCreatedSkip');
    assertEq(dec(fx, 'nanCreatedBuild'), null, 'nanCreatedBuild null');
    assertEq(dec(fx, 'nanCreatedTrig'), null, 'nanCreatedTrig null');
    assertEq(dec(fx, 'nanCreatedSk'), 15, 'nanCreatedSk +3');
    assertEq(dec(fx, 'nanInSkip'), false, 'nanInSkip false');
    assertEq(dec(fx, 'nanInSk'), 15, 'nanInSk unchanged');
    assertEq(dec(fx, 'nanInSk2'), 15, 'nanInSk2 unchanged');
}

// ───────────────────────── 5. fa-t4i-subset-001 ─────────────────────────

function makeSubsetSequence() {
    const rng = mulberry32(20261215);
    const token = '0x' + 'a'.repeat(40);
    const wallets = Array.from({ length: 8 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
    const ticks = [];
    let ts = STREAM_T0, block = 100000, price = 5.5e-9, seq = 0;
    for (let i = 0; i < 260; i++) {
        if (i === 120) ts += 35000;
        const drift = (rng() - 0.45) * 0.09;
        price = Math.max(price * (1 + drift), 1e-10);
        const bnb = Math.round((0.002 + rng() * 1.2) * 1e6) / 1e6;
        const isBuy = rng() < 0.58;
        const w = wallets[Math.floor(rng() * wallets.length)];
        const amt = Math.round(bnb / Math.max(price, 1e-12) * 1e6) / 1e6;
        seq++;
        const tx = '0x' + seq.toString(16).padStart(12, '0');
        ticks.push({
            token_address: token, trade_type: isBuy ? 'buy' : 'sell',
            trader_address: w, sender_address: w,
            price_bnb: price, price_usd: price > 0 ? price * 600 : null,
            bnb_amount: bnb, token_amount: amt, block_number: block,
            timestamp: ts, tx_hash: tx, log_index: seq, price_outlier: false,
        });
        ts += Math.round(rng() < 0.2 ? rng() * 800 : 300 + rng() * 1600);
        if (rng() < 0.45) block++;
    }
    return { token, ticks, wallets };
}

const SUBSET_SINGLE_KEYS = Object.freeze([
    'actTotalBnb', 'maxBlockBuyCircPct', 'quietExitVsLaunchPct', 'quietExitBigBuyers',
    'quietExitOthersBuyBnb', 'quietExitTailBuyBnbEx', 'quietExitEndWithSell',
    'quietExitLatchHoldPct', 'marketNewbornCount1h', 'marketActiveWallets10m', 'chg5Pct', 'fallLegSec',
]);

function buildSubset001() {
    const ops = [];
    const { token, ticks, wallets } = makeSubsetSequence();
    const rosters = {
        smartBot: [wallets[0]],
        sniper: [wallets[1]],
        copy: [wallets[0], wallets[2]],
        famousCopy: [wallets[0], wallets[1], wallets[2]],
        notorious: [wallets[1]],
        smartMoney: [wallets[0], wallets[3]],
        machine: [wallets[2]],
        cheatCrew: [wallets[4]],
        famousBehavior: [[wallets[0], 'scalper'], [wallets[1], 'swing'], [wallets[2], 'holder'], [wallets[3], 'partial']],
    };
    reg(ops, token, { createdAtMs: STREAM_T0 - 5000, totalSupply: 1e9, symbol: 'SUB', creatorAddress: wallets[0] });
    const cps = [40, 90, 130, 180, 230, 259];
    for (let i = 0; i < ticks.length; i++) {
        ptTick(ops, ticks[i], { emitFactors: false });
        if (cps.includes(i)) {
            const now = ticks[i].timestamp;
            build(ops, token, now, `cp${i}_full`);
            buildTrig(ops, token, now, FAST_KEYS, `cp${i}_fast`);
            buildTrig(ops, token, now, CHEAP_KEYS, `cp${i}_cheap`);
            for (const k of SUBSET_SINGLE_KEYS) {
                buildTrig(ops, token, now, [k], `cp${i}_s_${k}`);
            }
            if (i === 259) buildTrig(ops, token, now, ALL_KEYS, `cp${i}_all490`);
        }
    }
    return mkDef('fa-t4i-subset-001', {
        scope: 'independent',
        requires: PREREQS_ALL_PRIOR.slice(),
        seed: 20261215,
        shared: sharedInit(rosters, { sybilClusters: [wallets[1], wallets[2], wallets[3]] }),
        description: '确定性 260 tick 流（seed 20261215，同 _test_backtest_trigger_factor_subset）+ 全名单/behavior 注入；检查点 40/90/130/180/230/259：full vs 全 176 fast、cheap 108→110、12 单键；末点另加 all490 neededKeys',
        ops,
        notes: '未持仓；每个检查点先 buildFactorMap 再 buildTriggerFactorMap（真实调用序）；full 均 490 键；fast 176 键逐键 Object.is；cheap 输出 cheap∪organic=110；all490 触发路径回退完整路径且与 full 逐键 Object.is。',
    });
}

function checkSubset001(fx) {
    const cps = [40, 90, 130, 180, 230, 259];
    const cheapUnionOrganic = [...new Set([...CHEAP_KEYS, ...ORGANIC_KEYS])].sort();
    for (const cp of cps) {
        const full = dec(fx, `cp${cp}_full`);
        const fullKeys = keysOf(full);
        assertEq(fullKeys.length, 490, `cp${cp} full 490`);
        const fast = dec(fx, `cp${cp}_fast`);
        assertKeysEq(fast, FAST_KEYS, `cp${cp} fast keys`);
        for (const k of FAST_KEYS) {
            if (!Object.is(full[k], fast[k])) throw new Error(`cp${cp} fast ${k}: ${String(full[k])} vs ${String(fast[k])}`);
        }
        const cheap = dec(fx, `cp${cp}_cheap`);
        assertKeysEq(cheap, cheapUnionOrganic, `cp${cp} cheap keys`);
        for (const k of cheapUnionOrganic) {
            if (!Object.is(full[k], cheap[k])) throw new Error(`cp${cp} cheap ${k}: ${String(full[k])} vs ${String(cheap[k])}`);
        }
        for (const k of SUBSET_SINGLE_KEYS) {
            const one = dec(fx, `cp${cp}_s_${k}`);
            assertKeysEq(one, [k], `cp${cp} single ${k} keys`);
            if (!Object.is(full[k], one[k])) throw new Error(`cp${cp} single ${k} value differs`);
        }
    }
    const fullLast = dec(fx, 'cp259_full');
    const all490 = dec(fx, 'cp259_all490');
    assertDeepEq(keysOf(all490), keysOf(fullLast), 'cp259 all490 key list == full');
    for (const k of keysOf(fullLast)) {
        if (!Object.is(fullLast[k], all490[k])) throw new Error(`cp259 all490 key ${k} differs`);
    }
}

// ───────────────────────── 6. fa-t4i-organic-001 ─────────────────────────

const ORG_TOKEN = '0x' + 'cc'.repeat(20);
const ORG_TICKS_AT_MS = 4600;
const ORG_NOW = T0 + ORG_TICKS_AT_MS;
const ORG_LATER = ORG_NOW + 12000;
const ORG_CAND_KEYS = Object.freeze([
    'secSinceOrganicShape', 'tokenAgeSec', 'sellStreakBlocks',
    'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump',
]);
const ORG_STATE_FIELDS = Object.freeze([
    '_organicShapeLastMs', '_organicShapeLastEvalMs',
    '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs',
    '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs',
]);

function makeOrganicTicks() {
    let seq = 0;
    const out = [];
    const mk = (o) => {
        seq++;
        return {
            token_address: ORG_TOKEN,
            trade_type: o.buy ? 'buy' : 'sell',
            trader_address: ROUTER,
            sender_address: o.wallet,
            price_bnb: o.price,
            price_usd: o.price * 600,
            bnb_amount: o.bnb,
            token_amount: o.bnb / o.price,
            block_number: o.blk,
            log_index: seq,
            timestamp: o.ts,
            tx_hash: '0x' + seq.toString(16).padStart(8, '0'),
            platform: 'flap',
        };
    };
    let blk = 100, price = 4e-9;
    for (let b = 0; b < 8; b++) {
        const t = T0 + 600 + b * 450;
        const p1 = price * 1.07;
        const p2 = p1 * 1.07;
        out.push(mk({ buy: true, wallet: '0xw' + b + 'a', price: p1, bnb: 0.35, blk, ts: t + 50 }));
        out.push(mk({ buy: true, wallet: '0xw' + b + 'b', price: p1, bnb: 0.35, blk, ts: t + 150 }));
        out.push(mk({ buy: true, wallet: '0xw' + b + 'c', price: p2, bnb: 0.35, blk, ts: t + 250 }));
        out.push(mk({ buy: false, wallet: '0xw' + b + 'a', price: p2, bnb: 0.05, blk, ts: t + 350 }));
        price = p2;
        blk++;
    }
    return out;
}

function buildOrganic001() {
    const ops = [];
    const ticks = makeOrganicTicks();
    const cheapCand = ORG_CAND_KEYS.filter((k) => CHEAP_KEYS.includes(k));
    const ctlKeys = ['tokenAgeSec', 'sellStreakBlocks', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump'];
    const feed = (inst) => {
        reg(ops, ORG_TOKEN, { createdAtMs: T0, totalSupply: 2e9, symbol: 'ORG', platform: 'flap' }, inst);
        for (const tk of ticks) ptTick(ops, tk, { emitFactors: false }, inst);
    };
    const shared = sharedInit();

    // full 实例
    feed(null);
    build(ops, ORG_TOKEN, ORG_NOW, 'h1Full');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'h1FullState');
    build(ops, ORG_TOKEN, ORG_LATER, 'h2Full');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'h2FullState');

    // subset 实例（H1/H2）
    newFa(ops, 'sub', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'sub' });
    feed('sub');
    buildTrig(ops, ORG_TOKEN, ORG_NOW, ORG_CAND_KEYS, 'h1Sub', 'sub');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'h1SubState', 'sub');
    buildTrig(ops, ORG_TOKEN, ORG_LATER, ORG_CAND_KEYS, 'h2Sub', 'sub');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'h2SubState', 'sub');

    // cheap 实例（I1/I2）
    newFa(ops, 'cheap', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'cheap' });
    feed('cheap');
    buildTrig(ops, ORG_TOKEN, ORG_NOW, cheapCand, 'i1Cheap', 'cheap');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'i1CheapState', 'cheap');
    buildTrig(ops, ORG_TOKEN, ORG_NOW, ORG_CAND_KEYS, 'i2SubSameNow', 'cheap');
    buildTrig(ops, ORG_TOKEN, ORG_LATER, cheapCand, 'i2LaterCheap', 'cheap');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'i2LaterState', 'cheap');

    // ctl 实例（I3：不含新键 → 零额外键/零状态变化）
    newFa(ops, 'ctl', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'ctl' });
    feed('ctl');
    buildTrig(ops, ORG_TOKEN, ORG_NOW, ctlKeys, 'i3Ctl', 'ctl');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'i3CtlState1', 'ctl');
    buildTrig(ops, ORG_TOKEN, ORG_NOW, ['tokenAgeSec', 'mmShapeBrokenSec'], 'i3SlowCtl', 'ctl');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'i3CtlState2', 'ctl');

    // slow 实例（I4：清单外键 → 慢路径，含新键）
    newFa(ops, 'slow', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'slow' });
    feed('slow');
    buildTrig(ops, ORG_TOKEN, ORG_NOW, ['secSinceOrganicShape', 'sbEqBnbPairCount'], 'i4Slow', 'slow');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'i4SlowState', 'slow');

    // 空态（subset 13 键 / full null）
    newFa(ops, 'empty', cfg(), T0);
    ops.push({ op: 'useInstance', instance: 'empty' });
    reg(ops, ORG_TOKEN, { createdAtMs: T0, totalSupply: 2e9, symbol: 'ORG', platform: 'flap' }, 'empty');
    buildTrig(ops, ORG_TOKEN, T0 + 3000, ['secSinceOrganicShape'], 'emptySub', 'empty');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'emptySubState', 'empty');
    build(ops, ORG_TOKEN, T0 + 3000, 'emptyFull', 'empty');
    state(ops, ORG_TOKEN, ORG_STATE_FIELDS, 'emptyFullState', 'empty');

    ops.push({ op: 'useInstance', instance: 'default' });

    return mkDef('fa-t4i-organic-001', {
        scope: 'independent',
        requires: ['T4a', 'T4b', 'T4c', 'T4g'],
        description: '有机形状记忆 H1/H2/I1/I2/I3/I4：真实 tick 序列（8 块 32 tick）；secSinceOrganicShape±5 条件键（6）→ subset 输出 6∪12 deps 逐键 Object.is full；later 非匹配帧 12；cheap 形状（同 6 键）deps 物化/latch 一致；同 now 幂等；ctl 形状零额外键零 latch；慢路径含新键强制 12 deps 并推进；空态 subset 13 键/full null',
        ops,
        notes: 'T4g organic 单一实现（ORGANIC_SHAPE_DEPENDENCY_KEYS/isOrganicShapeMatched/_noteOrganicShapeState）；mmShape 状态在 subset 路径不推进（h1SubState/h1FullState 对比）；依赖键值逐键 Object.is 由 check 锁定。',
    });
}

function checkOrganic001(fx) {
    const depKeys = [...ORGANIC_KEYS].sort();
    const unionKeys = [...new Set([...ORG_CAND_KEYS, ...ORGANIC_KEYS])].sort();
    const full = dec(fx, 'h1Full');
    const sub = dec(fx, 'h1Sub');
    assertKeysEq(sub, unionKeys, 'h1Sub keys union');
    for (const k of unionKeys) {
        if (!Object.is(full[k], sub[k])) throw new Error(`h1 ${k}: full=${String(full[k])} sub=${String(sub[k])}`);
    }
    assertEq(full.secSinceOrganicShape, 0, 'h1 full organic 0');
    assertEq(sub.secSinceOrganicShape, 0, 'h1 sub organic 0');
    assertEq(dec(fx, 'h1FullState')._organicShapeLastMs, ORG_NOW, 'h1Full latch');
    assertEq(dec(fx, 'h1SubState')._organicShapeLastMs, ORG_NOW, 'h1Sub latch');
    assertEq(dec(fx, 'h1SubState')._organicShapeLastEvalMs, dec(fx, 'h1FullState')._organicShapeLastEvalMs, 'h1 latch eval equal');
    assertEq(dec(fx, 'h1SubState')._mmShapeLastEvalMs, null, 'h1Sub mmShape not advanced');
    assertTrue(dec(fx, 'h1FullState')._mmShapeLastEvalMs !== null, 'h1Full mmShape advanced');

    const full2 = dec(fx, 'h2Full');
    const sub2 = dec(fx, 'h2Sub');
    assertKeysEq(sub2, unionKeys, 'h2Sub keys');
    for (const k of unionKeys) {
        if (!Object.is(full2[k], sub2[k])) throw new Error(`h2 ${k} differs`);
    }
    assertEq(sub2.secSinceOrganicShape, 12, 'h2 organic 12');
    assertEq(full2.secSinceOrganicShape, 12, 'h2 full organic 12');
    assertEq(dec(fx, 'h2SubState')._organicShapeLastMs, ORG_NOW, 'h2Sub lastMs preserves');
    assertEq(dec(fx, 'h2SubState')._organicShapeLastEvalMs, ORG_LATER, 'h2Sub lastEval later');

    const i1 = dec(fx, 'i1Cheap');
    assertKeysEq(i1, unionKeys, 'i1Cheap keys');
    for (const k of unionKeys) {
        if (!Object.is(full[k], i1[k])) throw new Error(`i1 ${k} differs`);
    }
    assertEq(dec(fx, 'i1CheapState')._organicShapeLastMs, ORG_NOW, 'i1 latch');
    const i2 = dec(fx, 'i2SubSameNow');
    assertEq(i2.secSinceOrganicShape, 0, 'i2 same now 0');
    assertEq(dec(fx, 'i2LaterState')._organicShapeLastMs, ORG_NOW, 'i2 lastMs preserved');
    assertEq(dec(fx, 'i2LaterState')._organicShapeLastEvalMs, ORG_LATER, 'i2 lastEval later');
    const i2Later = dec(fx, 'i2LaterCheap');
    assertKeysEq(i2Later, unionKeys, 'i2LaterCheap keys');
    assertEq(i2Later.secSinceOrganicShape, 12, 'i2Later 12');

    const ctl = dec(fx, 'i3Ctl');
    assertKeysEq(ctl, ORG_CAND_KEYS.filter((k) => k !== 'secSinceOrganicShape'), 'i3Ctl exact requested only');
    assertEq(dec(fx, 'i3CtlState1')._organicShapeLastMs, null, 'i3 latch null');
    assertEq(dec(fx, 'i3CtlState1')._organicShapeLastEvalMs, null, 'i3 eval null');
    const slowCtl = dec(fx, 'i3SlowCtl');
    assertFalse(keysOf(slowCtl).includes('secSinceOrganicShape'), 'i3SlowCtl no organic key');
    assertEq(keysOf(slowCtl).length, 445, 'i3SlowCtl base 445');
    const ctlSt2 = dec(fx, 'i3CtlState2');
    assertEq(ctlSt2._organicShapeLastMs, null, 'i3 st2 lastMs null');
    assertEq(ctlSt2._organicShapeLastEvalMs, null, 'i3 st2 lastEval null');

    const i4 = dec(fx, 'i4Slow');
    assertTrue(keysOf(i4).includes('secSinceOrganicShape'), 'i4 has organic');
    assertEq(i4.secSinceOrganicShape, 0, 'i4 organic 0');
    for (const k of depKeys) {
        if (!Object.is(full[k], i4[k])) throw new Error(`i4 dep ${k} differs`);
    }
    assertEq(dec(fx, 'i4SlowState')._organicShapeLastMs, ORG_NOW, 'i4 latch');
    assertEq(dec(fx, 'i4SlowState')._organicShapeLastEvalMs, ORG_NOW, 'i4 eval');

    const emptySub = dec(fx, 'emptySub');
    assertKeysEq(emptySub, [...new Set(['secSinceOrganicShape', ...ORGANIC_KEYS])].sort(), 'emptySub 13 keys');
    assertEq(emptySub.secSinceOrganicShape, null, 'emptySub organic null');
    const emptyFull = dec(fx, 'emptyFull');
    assertEq(emptyFull.secSinceOrganicShape, null, 'emptyFull organic null');
    assertEq(dec(fx, 'emptySubState')._organicShapeLastEvalMs, T0 + 3000, 'emptySub eval');
    assertEq(dec(fx, 'emptySubState')._organicShapeLastMs, null, 'emptySub lastMs');
    assertEq(dec(fx, 'emptyFullState')._organicShapeLastEvalMs, T0 + 3000, 'emptyFull eval');
}

// ───────────────────────── 7. fa-t4i-emit-off-001 ─────────────────────────

function buildEmitOff001() {
    const ops = [];
    const tok = '0xemit';
    reg(ops, tok, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'EMIT' });
    const mk = (o) => ({
        token_address: tok,
        trade_type: o.type || 'buy',
        trader_address: '0xw1',
        sender_address: o.sender !== undefined ? o.sender : '0xw1',
        price_bnb: o.price,
        price_usd: o.priceUsd !== undefined ? o.priceUsd : null,
        bnb_amount: o.bnb,
        token_amount: 1e6,
        offers: 0,
        funds_bnb: 0,
        block_number: o.blk,
        timestamp: o.ts,
        tx_hash: o.tx,
        log_index: o.li,
    });
    const t1 = mk({ price: 1e-8, bnb: 0.1, blk: 100, ts: T0 + 1000, tx: '0xemit1', li: 1 });
    ptTick(ops, t1, { emitFactors: false }, null, 'ptOff');
    call(ops, 'getInstanceState', {}, 'instAfterOff');
    call(ops, 'getPreFilterSkipped', {}, 'skAfterOff');

    const t2 = mk({ price: 1.1e-8, bnb: 0.2, blk: 101, ts: T0 + 2000, tx: '0xemit2', li: 2, sender: null, priceUsd: null });
    ptTick(ops, t2, { emitFactors: true, deferWallet: true }, null, 'ptOnDefer');
    call(ops, 'getInstanceState', {}, 'instAfterPtOnDefer');
    const t2w = { ...t2, sender_address: '0xw1' };
    awtTick(ops, t2w, { emitFactors: false }, null, 'awtOff');
    call(ops, 'getInstanceState', {}, 'instAfterAwtOff');

    const t3 = mk({ price: 1.2e-8, bnb: 0.15, blk: 102, ts: T0 + 3000, tx: '', li: null, sender: null, type: 'sell', priceUsd: 1.2e-8 * 745 });
    ptTick(ops, t3, { emitFactors: false, deferWallet: true }, null, 'ptOffDefer');
    const t3w = { ...t3, sender_address: '0xw2' };
    awtTick(ops, t3w, { emitFactors: true }, null, 'awtOn');
    call(ops, 'getInstanceState', {}, 'instAfterAwtOn');
    call(ops, 'getPreFilterSkipped', {}, 'skAfterAwtOn');

    // preFilter 出窗 + emit true / emit false
    const tok2 = '0xemitpf';
    reg(ops, tok2, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'EPF' });
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 5, maxAgeMinutes: 10 }] });
    const t4 = {
        token_address: tok2, trade_type: 'buy', trader_address: '0xw3', sender_address: '0xw3',
        price_bnb: 1e-8, price_usd: null, bnb_amount: 0.1, token_amount: 1e6,
        offers: 0, funds_bnb: 0, block_number: 200, timestamp: T0 + 60000,
        tx_hash: '0xemit4', log_index: 4,
    };
    ptTick(ops, t4, { emitFactors: false }, null, 'pfOff');
    call(ops, 'getPreFilterSkipped', {}, 'skPfOff');
    ptTick(ops, t4, { emitFactors: true }, null, 'pfOn');
    call(ops, 'getPreFilterSkipped', {}, 'skPfOn');
    call(ops, 'getInstanceState', {}, 'instEnd');

    return mkDef('fa-t4i-emit-off-001', {
        scope: 'independent',
        requires: ['T4a', 'T4b', 'T4f'],
        description: 'emitFactors：processTick emit false（factors null/0 event/不 build）；deferWallet emit true（factors 真/1 event/tick 字段 price_usd||null 等）；applyWalletTick emit false（null/不增 event/walletDeferredApplied+1）与 emit true（factors 真/1 event/as-of tick ts）；preFilter 出窗 emit false 不增 skipped、emit true 返回 factors null 且 skipped+1 无事件',
        ops,
        eventsExpectCount: 2,
        notes: 'events[].factors = 全自有键+keySetSorted；eventsExpectCount=2（ptOnDefer + awtOn）；emit false 不调用 _buildFactorMap（preFilterSkipped 不增）。',
    });
}

function checkEmitOff001(fx) {
    const off = dec(fx, 'ptOff');
    assertEq(off.factors, null, 'ptOff factors null');
    assertEq(off.priceAccepted, true, 'ptOff priceAccepted');
    assertEq(off.priceOutlier, false, 'ptOff priceOutlier');
    const i1 = dec(fx, 'instAfterOff');
    assertEq(i1.stats.ticksProcessed, 1, 'off ticksProcessed');
    assertEq(i1.stats.factorsEmitted, 0, 'off factorsEmitted 0');
    assertEq(dec(fx, 'skAfterOff'), 0, 'skAfterOff 0');

    const on = dec(fx, 'ptOnDefer');
    assertTrue(on.factors !== null && typeof on.factors === 'object', 'ptOnDefer factors object');
    assertTrue(keysOf(on.factors).length > 400, 'ptOnDefer full keys');
    assertEq(dec(fx, 'instAfterPtOnDefer').stats.factorsEmitted, 1, 'after ptOn factorsEmitted 1');
    assertEq(dec(fx, 'instAfterPtOnDefer').stats.ticksProcessed, 2, 'after ptOn ticksProcessed 2');

    assertEq(dec(fx, 'awtOff'), null, 'awtOff null');
    const i2 = dec(fx, 'instAfterAwtOff');
    assertEq(i2.stats.factorsEmitted, 1, 'awtOff factorsEmitted unchanged');
    assertEq(i2.stats.walletDeferredApplied, 1, 'awtOff walletDeferredApplied 1');

    const awtOn = dec(fx, 'awtOn');
    assertTrue(awtOn !== null && typeof awtOn === 'object', 'awtOn factors object');
    const i3 = dec(fx, 'instAfterAwtOn');
    assertEq(i3.stats.factorsEmitted, 2, 'awtOn factorsEmitted 2');
    assertEq(i3.stats.walletDeferredApplied, 2, 'awtOn walletDeferredApplied 2');
    assertEq(i3.stats.ticksProcessed, 3, 'ticksProcessed 3 (t1,t2,t3)');
    // events
    assertEq(fx.events.length, 2, 'events length 2');
    const ev0 = decode(fx.events[0]);
    assertEq(ev0.tick.timestamp, T0 + 2000, 'ev0 ts');
    assertEq(ev0.tick.price_usd, null, 'ev0 price_usd || null');
    assertEq(ev0.tick.tx_hash, '0xemit2', 'ev0 tx');
    assertEq(ev0.tick.log_index, 2, 'ev0 log_index');
    assertEq(ev0.factorsKeyCount, keysOf(ev0.factors).length, 'ev0 factorsKeyCount');
    assertEq(ev0.tick.log_index != null ? ev0.tick.log_index : null, 2, 'ev0 log_index nonnull');
    const ev1 = decode(fx.events[1]);
    assertEq(ev1.tick.timestamp, T0 + 3000, 'ev1 ts');
    assertEq(ev1.tick.trade_type, 'sell', 'ev1 sell');
    assertEq(ev1.tick.price_usd, 1.2e-8 * 745, 'ev1 price_usd');
    assertEq(ev1.tick.tx_hash, null, 'ev1 tx_hash || null');
    assertEq(ev1.tick.log_index, null, 'ev1 log_index null');
    assertEq(ev1.tick.block_number, 102, 'ev1 block_number');
    assertEq(ev1.factorsKeyCount, keysOf(ev1.factors).length, 'ev1 factorsKeyCount');

    assertEq(dec(fx, 'pfOff').factors, null, 'pfOff factors');
    assertEq(dec(fx, 'skPfOff'), 0, 'skPfOff no skip on emit false');
    const pfOn = dec(fx, 'pfOn');
    assertEq(pfOn.factors, null, 'pfOn factors null');
    assertEq(dec(fx, 'skPfOn'), 1, 'skPfOn +1');
    const end = dec(fx, 'instEnd');
    assertEq(end.stats.factorsEmitted, 2, 'end factorsEmitted');
    assertEq(end.stats.ticksProcessed, 5, 'end ticksProcessed 5');
    assertEq(end.stats.walletDeferredApplied, 2, 'end walletDeferredApplied');
    assertEq(end.preFilterSkipped, 1, 'end preFilterSkipped');
}

// ───────────────────────── 8. fa-t4i-errors-001 ─────────────────────────

function buildErrors001() {
    const ops = [];
    // 无 state（preFilter 关）
    build(ops, '0xunknown', T0, 'noStateBuild');
    buildTrig(ops, '0xunknown', T0, null, 'noStateTrigNull');
    buildTrig(ops, '0xunknown', T0, [], 'noStateTrigEmptyArr');
    buildTrig(ops, '0xunknown', T0, new Set(), 'noStateTrigEmptySet');
    call(ops, 'shouldSkipTickBuild', { token: '0xunknown', now: T0 }, 'noStateSkip');
    buildTrig(ops, '0xunknown', T0, 5, 'noStateTrigNum', null, { rawNeededKeys: true, jsOnly: true });
    const ghostTick = {
        token_address: '0xghost', trade_type: 'buy', trader_address: '0xw', sender_address: '0xw',
        price_bnb: 1e-8, price_usd: 1e-8 * 745, bnb_amount: 0.1, token_amount: 1e6,
        offers: 0, funds_bnb: 0, block_number: 1, timestamp: T0, tx_hash: '0xghost', log_index: 0,
    };
    call(ops, 'applyWalletTick', { tick: ghostTick, opts: { emitFactors: false } }, 'noStateApplyThrow');
    call(ops, 'getPreFilterSkipped', {}, 'skNoFilter');
    call(ops, 'getTrackedTokens', {}, 'trackedNoState');
    call(ops, 'getStats', {}, 'statsNoState');

    // 无 state（preFilter 开）
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 5, maxAgeMinutes: 10 }] });
    call(ops, 'shouldSkipTickBuild', { token: '0xunknown', now: T0 }, 'noStatePfSkip');
    build(ops, '0xunknown', T0, 'noStatePfBuild');
    buildTrig(ops, '0xunknown', T0, ['age'], 'noStatePfTrig');
    buildTrig(ops, '0xunknown', T0, 5, 'noStatePfTrigNum', null, { rawNeededKeys: true, jsOnly: true });
    call(ops, 'getPreFilterSkipped', {}, 'skPfNoState');

    // 有 state：重复数组/空数组/非可迭代 jsOnly/字符串 quirk
    call(ops, 'setPreFilter', { ranges: null });
    reg(ops, '0xerr', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'ERR' });
    const now = T0 + 60000;
    buildTrig(ops, '0xerr', now, ['age', 'age'], 'dupAge');
    buildTrig(ops, '0xerr', now, [], 'emptyArr');
    buildTrig(ops, '0xerr', now, new Set(), 'emptySet');
    buildTrig(ops, '0xerr', now, ['age'], 'oneAge');
    buildTrig(ops, '0xerr', now, 5, 'numNeededThrow', null, { rawNeededKeys: true, jsOnly: true });
    buildTrig(ops, '0xerr', now, 'abc', 'strNeededQuirk', null, { rawNeededKeys: true, jsOnly: true });
    buildTrig(ops, '0xerr', now, true, 'boolNeededThrow', null, { rawNeededKeys: true, jsOnly: true });
    call(ops, 'getPreFilterSkipped', {}, 'skEnd');
    call(ops, 'getStats', {}, 'statsEnd');

    return mkDef('fa-t4i-errors-001', {
        scope: 'independent',
        requires: ['T4a', 'T4f'],
        description: '无 state：build/trigger(null/[]/Set/数字) 均 null 不抛；shouldSkip false；skipped 不增；applyWalletTick 无 state 抛 T4a 逐字；preFilter 开/关同；有 state：重复数组去重 1 键、空数组/空 Set 0 键、数字/布尔非可迭代 TypeError、字符串按字符集合回落完整路径 445',
        ops,
        jsOnlyExpectIds: ['noStateTrigNum', 'noStatePfTrigNum', 'numNeededThrow', 'strNeededQuirk', 'boolNeededThrow'],
        notes: 'jsOnly = Rust typed API 不可表达的非字符串/非可迭代 neededKeys 边界（V8 TypeError 文案 / 字符串逐字符 Set quirk）；Rust harness 跳过这些 expectId；未知 token 三断言（skip=false/build=None/trigger=None/数字不抛/skipped 不增）为非 jsOnly。',
    });
}

function checkErrors001(fx) {
    assertEq(dec(fx, 'noStateBuild'), null, 'noStateBuild');
    assertEq(dec(fx, 'noStateTrigNull'), null, 'noStateTrigNull');
    assertEq(dec(fx, 'noStateTrigEmptyArr'), null, 'noStateTrigEmptyArr');
    assertEq(dec(fx, 'noStateTrigEmptySet'), null, 'noStateTrigEmptySet');
    assertEq(dec(fx, 'noStateSkip'), false, 'noStateSkip');
    assertEq(dec(fx, 'noStateTrigNum'), null, 'noStateTrigNum null (state check first)');
    const thrown = dec(fx, 'noStateApplyThrow');
    assertTrue(thrown instanceof Error, 'noStateApplyThrow Error');
    assertEq(thrown.message, '[FA] applyWalletTick: token 0xghost 无 state——价格段必须先行（processTick deferWallet）', 'apply throw message');
    assertEq(dec(fx, 'skNoFilter'), 0, 'skNoFilter');
    assertDeepEq(dec(fx, 'trackedNoState'), [], 'trackedNoState');
    assertEq(dec(fx, 'noStatePfSkip'), false, 'noStatePfSkip');
    assertEq(dec(fx, 'noStatePfBuild'), null, 'noStatePfBuild');
    assertEq(dec(fx, 'noStatePfTrig'), null, 'noStatePfTrig');
    assertEq(dec(fx, 'noStatePfTrigNum'), null, 'noStatePfTrigNum');
    assertEq(dec(fx, 'skPfNoState'), 0, 'skPfNoState');

    assertKeysEq(dec(fx, 'dupAge'), ['age'], 'dupAge dedup');
    assertKeysEq(dec(fx, 'emptyArr'), [], 'emptyArr {}');
    assertKeysEq(dec(fx, 'emptySet'), [], 'emptySet {}');
    assertKeysEq(dec(fx, 'oneAge'), ['age'], 'oneAge');
    const numThrow = dec(fx, 'numNeededThrow');
    assertTrue(numThrow instanceof Error, 'numNeededThrow Error');
    assertTrue(/not iterable/.test(numThrow.message), `numNeededThrow message: ${numThrow.message}`);
    const boolThrow = dec(fx, 'boolNeededThrow');
    assertTrue(boolThrow instanceof Error && /not iterable/.test(boolThrow.message), 'boolNeededThrow');
    const strQuirk = dec(fx, 'strNeededQuirk');
    assertEq(keysOf(strQuirk).length, 445, 'strNeededQuirk 445 full path');
    assertEq(dec(fx, 'skEnd'), 0, 'skEnd');
    const st = dec(fx, 'statsEnd');
    assertEq(st.trackedTokens, 1, 'statsEnd trackedTokens');
    assertEq(st.ticksProcessed, 0, 'statsEnd ticksProcessed 0');
}

// ───────────────────────── 9. fa-t4i-cross-slice-001（T4h 投影集成） ─────────────────────────

const T4H_FULL_LEVELS = Object.freeze({
    equalAmountSplit: 2, coordinatedSellBack: null, creatorFrontRun: 1, sellDispersion: 0,
    stallBurstWave: 1, amountTiering: null, sameBlockBuyWave: 3, insiderSupplySell: null,
    slowGrindPump: 2, washPair: 3, activityLevel: 0, bundledDominance: 2,
    holdingsBalance: 3, abnormalBehavior: 2, burstSpikeConcentration: 3,
    strongBackerPressure: 3,
});
const T4H_FULL_ANCHORS = Object.freeze({
    sameBlockHoldPct: 66.1, equalBandHoldPct: 57.2, sameBlockHoldCircPct: 12, equalBandHoldCircPct: 7,
    buyerWalletCount: 12, washPairCount: 10, washPairSellPct: 95.1, washPairBuyPct: 27.3,
    top1HoldSupplyPct: 25.6, top1HoldCircPct: 53.4, top2HoldSupplyPct: 9.4,
    top1Top2HoldSupplyPct: 35.0, top1Top2FirstBuyGapSec: 1, posHolderCount: 23,
    top1Top2HoldCircPct: 76.1, top3HoldCircPct: 78.5, clusterHoldSupplyPct: 14.5,
    t1PlusClusterSupplyPct: 40.1, burstMaxGapSec: 65, burstWaveBuyBnb: 1.02,
    burstWaveWallets: 5, noBuySellPct: 63.3, insiderSellPct: 12.5, insiderSellBuyPct: 2.5,
    insiderSellWallets: 3, noBuySellWalletsExCreator: 4, noBuySellVolumePctExCreator: 33.3,
    maxBlockBuyCount: 8, maxBlockBuyPct: 58.8, maxBlockPreGapSec: 412, sameAmountWalletPct: 66.7,
    creatorPeakHoldSupplyPct: 35.2, spikeBuyPctInBurst: 99.3, spikeHoldPctAll: 96.7,
    anchorBuySellRatio: 4.74, routerEntryBuyPct: 42.9, exactEqualBlockBuyPct: 18.2,
});
const T4H_FULL_NARRATIVE = Object.freeze({
    rating: 2, rounds: 1, completedAt: T0 + 1500, accountOnly: false, corpusEmpty: false,
    inFlight: false, category: 'project', superIp: 1, recognizedEntitySlogan: 0,
});

function buildCrossSlice001() {
    const ops = [];
    const token = '0xt4hx';
    const ticks = makeNkTicks().map((t) => ({ ...t, token_address: token, tx_hash: t.tx_hash.replace('nk', 't4h') }));
    reg(ops, token, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T4HX' });
    for (const t of ticks) ptTick(ops, t, { emitFactors: false });
    call(ops, 'setNarrativeFactors', { token, snapshot: { ...T4H_FULL_NARRATIVE } }, 'setNar');
    call(ops, 'setAccountHealthFactors', { token, snapshot: { state: 'active', checkedAt: T0 + 1600 } }, 'setAh');
    call(ops, 'setCheatFactors', {
        token,
        snapshot: {
            levels: { ...T4H_FULL_LEVELS },
            anchors: { ...T4H_FULL_ANCHORS },
            grade: 'unhealthy', unhealthyGrades: 2, blocked: false, strongbackerLike: 1,
            codeLevels: { washPair: { level: 3 }, insiderSupplySell: { level: 1 } },
        },
    }, 'setCheat');
    call(ops, 'setFactorPreBuyFactors', { token, snapshot: { blocked: 1, reason: 'fam_holding_thin' } }, 'setFp');
    call(ops, 'markCheatGateEvaluated', { token, vsLaunchPct: 60 }, 'markAnchor');
    const now = T0 + 20000;
    build(ops, token, now, 't4hFull');
    call(ops, 'getCheatGatePriceAnchor', { token }, 't4hAnchor');
    buildTrig(ops, token, now, ['cheatGrade', 'narrativeRating', 'issuerAccountState', 'bpHolderConcentration', 'priceBackToAlmostLaunch', 'age'], 't4hSlowNeeded');
    buildTrig(ops, token, now, ['age', 'maxBlockBuyCircPct'], 't4hSubset');
    call(ops, 'getFactorKeys', {}, 'keys');
    return mkDef('fa-t4i-cross-slice-001', {
        scope: 'independent',
        requires: PREREQS_ALL_PRIOR.slice(),
        crossSliceSlices: [{ slice: 'M1-T4h', keyCount: T4H_KEYS.length, keySha256: T4H_KEY_HASH, integration: 'full-build base 445 + neededKeys unconditional' }],
        description: '跨切片 T4h 投影集成：10-tick 状态 + T4h 四通道注入（叙事/账号/cheat 全 LV+AN+codeLevels+SB1/FP/anchor mark 60）；full build 含全部 67 T4h 键且值生效；neededKeys 含非 fast T4h 键走完整 445 base 且 T4h 值逐键等于 full；fast subset 2 键不受注入影响；getFactorKeys 490',
        ops,
        notes: 'requires T4h（T4h harness/fixtures/Rust parity 已落盘；以真实 JS 真值录，无双份 T4h 投影实现）；T4h 67 键 ∈ base 445 无条件追加；projection.crossSliceSlices 记 T4h 键数/sha。',
    });
}

function checkCrossSlice001(fx) {
    const full = dec(fx, 't4hFull');
    const fullKeys = keysOf(full);
    assertEq(fullKeys.length, 486, 't4hFull 486');
    for (const k of T4H_KEYS) assertTrue(fullKeys.includes(k), `t4hFull has ${k}`);
    assertEq(full.narrativeRating, 2, 'narrativeRating');
    assertEq(full.narrativeRounds, 1, 'narrativeRounds');
    assertEq(full.narrativeCategory, 'project', 'narrativeCategory');
    assertEq(full.narrativeSuperIp, 1, 'narrativeSuperIp');
    assertEq(full.narrativeSuperIpSlogan, 0, 'narrativeSuperIpSlogan');
    assertEq(full.narrativeRetryDue, 0, 'narrativeRetryDue');
    assertEq(full.issuerAccountState, 'active', 'issuerAccountState');
    assertEq(full.cheatGrade, 1, 'cheatGrade');
    assertEq(full.cheatUnhealthyGrades, 2, 'cheatUnhealthyGrades');
    assertEq(full.cheatBlocked, 0, 'cheatBlocked');
    assertEq(full.cheatWashPairCodeLevel, 3, 'washPair code level');
    assertEq(full.cheatInsiderSupplyCodeLevel, 1, 'insider supply code level');
    assertEq(full.preCheatResult, 'unhealthy', 'preCheatResult');
    assertEq(full.bpHolderConcentration, 3, 'bpHolderConcentration');
    assertEq(full.factorPreBuyBlocked, 1, 'factorPreBuyBlocked');
    assertEq(full.factorPreBuyReason, 'fam_holding_thin', 'factorPreBuyReason');
    assertEq(full.cheatSameBlockHoldPct, 66.1, 'cheatSameBlockHoldPct');
    assertEq(full.cheatRouterEntryBuyPct, 42.9, 'cheatRouterEntryBuyPct');
    const slow = dec(fx, 't4hSlowNeeded');
    assertEq(keysOf(slow).length, 445, 't4hSlowNeeded 445');
    for (const k of T4H_KEYS) {
        assertTrue(keysOf(slow).includes(k), `t4hSlowNeeded has ${k}`);
        if (!Object.is(full[k], slow[k])) throw new Error(`t4h full vs slow ${k} differ: ${String(full[k])} vs ${String(slow[k])}`);
    }
    const sub = dec(fx, 't4hSubset');
    assertKeysEq(sub, ['age', 'maxBlockBuyCircPct'], 't4hSubset keys');
    assertEq(sub.age, full.age, 't4hSubset age');
    assertEq(sub.maxBlockBuyCircPct, full.maxBlockBuyCircPct, 't4hSubset maxBlockBuyCircPct');
    const keys = dec(fx, 'keys');
    assertEq(keys.size, 490, 'cross keys 490');
    assertEq(sha256([...keys].join('\n')), FULL_KEYS_SHA256, 'cross keys sha');
    const a = fx.analysis;
    assertEq(a.t4hSliceKeyCount, 67, 'analysis T4h count');
    assertEq(a.t4hSliceKeySha256, T4H_KEY_HASH, 'analysis T4h sha');
    assertTrue(a.t4hAllPresentInFull && a.t4hAllPresentInSlowNeeded && a.t4hKeysEqualFullVsSlow, 'analysis T4h checks');
    assertEq(a.fullKeyCount, 486, 'analysis full count');
    assertEq(a.slowNeededKeyCount, 445, 'analysis slow count');
}

// ───────────────────────── 10. random 生成器（001..003） ─────────────────────────

const RANDOM_STATE_FIELDS = Object.freeze([
    '_organicShapeLastMs', '_organicShapeLastEvalMs',
    '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs',
    '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs',
    '_holderExSniperStartBlock', '_holderSeries',
]);

function randomRoster(rng, wallets, n) {
    const out = [];
    for (let i = 0; i < n; i++) out.push(wallets[Math.floor(rng() * wallets.length)]);
    return [...new Set(out)];
}

function makeRandomTick(rng, token, seedTag, state, opts) {
    const walletPool = opts.wallets;
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    let dt = 200 + Math.floor(rng() * 1300);
    const roll = rng();
    if (roll < 0.03) dt = 16001 + Math.floor(rng() * 500);
    else if (roll < 0.05) dt = 60001 + Math.floor(rng() * 1000);
    else if (roll < 0.065) dt = 181000 + Math.floor(rng() * 2000);
    else if (roll < 0.075) dt = 540000 + Math.floor(rng() * 5000);
    state.ts += dt;
    const br = rng();
    if (br < 0.05) { /* same block */ }
    else if (br < 0.10) state.blk += 1 + Math.floor(rng() * 3);
    else state.blk += 1;
    let blkUse = state.blk;
    if (opts.chainLate && rng() < 0.08 && state.blk > 6) blkUse = state.blk - (2 + Math.floor(rng() * 8));
    let mult = 0.6 + rng() * 0.8;
    state.price *= mult;
    if (state.price < 1e-11) state.price = 1e-11;
    if (state.price > 1e-4) state.price = 1e-4;
    let pUse = state.price;
    const pr = rng();
    if (pr < 0.02) pUse = 0;
    else if (pr < 0.06) pUse = state.price * 1e5;
    const bnb = pick([0, 0.0005, 0.001, 0.0015, 0.005, 0.01, 0.0499, 0.05, 0.079, 0.08, 0.1, 0.29, 0.5, 1.0]);
    const type = rng() < 0.58 ? 'buy' : 'sell';
    const wallet = pick(walletPool);
    let sender = wallet;
    let trader = wallet;
    const wr = rng();
    if (wr < 0.03) { sender = null; trader = null; }
    else if (wr < 0.06) { sender = null; }
    state.seq++;
    const idTag = seedTag.replace(/[^a-z0-9]/g, '');
    const t = tickOf(token, {
        type, trader_address: trader, sender_address: sender,
        price: pUse, priceUsd: pUse * 745, bnb,
        tok: 100 + Math.floor(rng() * 1000),
        blk: rng() < 0.03 ? null : blkUse,
        ts: state.ts,
        tx: `0x${idTag}${state.seq.toString(16)}`,
        li: rng() < 0.03 ? null : state.seq,
        platform: 'flap',
    });
    const or = rng();
    if (or < 0.03) t.price_outlier = true;
    else if (or < 0.05) t.price_outlier = false;
    return t;
}

function sampleKeys(rng, keys, n) {
    const pool = keys.slice();
    const out = [];
    for (let i = 0; i < n && pool.length > 0; i++) {
        const idx = Math.floor(rng() * pool.length);
        out.push(pool.splice(idx, 1)[0]);
    }
    return out;
}

function randomCheckpoint(ops, token, now, prefix, rng, withSlow) {
    build(ops, token, now, `${prefix}_full`);
    buildTrig(ops, token, now, [], `${prefix}_empty`);
    buildTrig(ops, token, now, FAST_KEYS, `${prefix}_fast`);
    let sub = sampleKeys(rng, FAST_KEYS, 6 + Math.floor(rng() * 6));
    if (rng() < 0.5) sub.push('secSinceOrganicShape');
    sub = [...new Set(sub)];
    buildTrig(ops, token, now, sub, `${prefix}_sub`);
    const orgReq = [...new Set([...sampleKeys(rng, FAST_KEYS, 4), 'secSinceOrganicShape'])];
    buildTrig(ops, token, now, orgReq, `${prefix}_org`);
    buildTrig(ops, token, now, CHEAP_KEYS, `${prefix}_cheap`);
    let nk = null;
    if (withSlow) {
        nk = [...new Set([...sampleKeys(rng, FAST_KEYS, 4), 'cheatGrade', 'narrativeRating'])];
        buildTrig(ops, token, now, nk, `${prefix}_slow`);
    }
    state(ops, token, RANDOM_STATE_FIELDS, `${prefix}_state`);
    return { sub, nk, orgReq };
}

function buildRandom001() {
    const id = 'fa-t4i-random-001';
    const seed = 20261224;
    const rng = mulberry32(seed);
    const wallets = Array.from({ length: 12 }, (_, i) => '0x' + (0x200 + i).toString(16).padStart(40, '0'));
    const rosters = {
        smartBot: randomRoster(rng, wallets, 2),
        sniper: randomRoster(rng, wallets, 2),
        copy: randomRoster(rng, wallets, 3),
        famousCopy: randomRoster(rng, wallets, 3),
        notorious: randomRoster(rng, wallets, 2),
        smartMoney: randomRoster(rng, wallets, 3),
        machine: randomRoster(rng, wallets, 2),
        cheatCrew: randomRoster(rng, wallets, 2),
        famousBehavior: [[wallets[0], 'scalper'], [wallets[1], 'swing'], [wallets[2], 'holder'], [wallets[3], 'partial']],
    };
    const shared = sharedInit(rosters, { sybilClusters: randomRoster(rng, wallets, 3) });
    const params = { activityWinMs: 8000, activityWinLongMs: 120000, quietThresholdMs: 45000, holderDustBnb: 0.02 };
    const ops = [];
    const token = '0x' + '1'.repeat(39) + '1';
    reg(ops, token, { createdAtMs: T0 - 30000, totalSupply: 1e9, platform: 'flap', symbol: 'R1' });
    const st = { ts: T0, blk: 1000, price: 4e-9, seq: 0 };
    const cps = [60, 140, 219];
    for (let i = 0; i < 220; i++) {
        const t = makeRandomTick(rng, token, id, st, { wallets, chainLate: false });
        ptTick(ops, t, { emitFactors: false });
        if (cps.includes(i)) randomCheckpoint(ops, token, t.timestamp, `r1_${i}`, rng, i === 219);
    }
    return mkDef(id, {
        scope: 'independent',
        requires: PREREQS_ALL_PRIOR.slice(),
        seed,
        config: cfg(params),
        shared,
        description: `确定性 PRNG seed=${seed} 220 direct tick（随机 ts/块/chainLate 否/dust/零价/离群/缺 sender/随机名单+fresh?+sybil+behavior/随机 factorParams）；检查点 60/140/219：full + 随机 fast 子集(含/不含 organic) + cheap + 末点慢路径 neededKeys + state 字段`,
        ops,
        notes: '随机流：每检查点 full 与 subset requested∪(organic?12deps) 逐键 Object.is；cheap 输出 110；慢路径 base 445 在场且请求键等于 full；seed/state 落盘可复现。',
    });
}

function buildRandom002() {
    const id = 'fa-t4i-random-002';
    const seed = 987654321;
    const rng = mulberry32(seed);
    const wallets = Array.from({ length: 10 }, (_, i) => '0x' + (0x300 + i).toString(16).padStart(40, '0'));
    const rosters = {
        smartBot: randomRoster(rng, wallets, 2),
        sniper: randomRoster(rng, wallets, 2),
        copy: randomRoster(rng, wallets, 3),
        famousCopy: randomRoster(rng, wallets, 3),
        notorious: randomRoster(rng, wallets, 1),
        smartMoney: randomRoster(rng, wallets, 3),
        machine: randomRoster(rng, wallets, 2),
        cheatCrew: randomRoster(rng, wallets, 2),
        famousBehavior: [[wallets[0], 'holder'], [wallets[1], 'scalper']],
    };
    const fresh = wallets.slice(0, 4).map((w, i) => [w, i === 0 ? 0.75 : 0]);
    const shared = sharedInit(rosters, { freshWalletProfiles: fresh, sybilClusters: randomRoster(rng, wallets, 3) });
    const params = { activityWinMs: 12000, quietThresholdMs: 60000, bundlePumpMinWallets: 6 };
    const ops = [];
    const token = '0x' + '2'.repeat(39) + '2';
    reg(ops, token, { createdAtMs: T0 - 30000, totalSupply: 1e9, platform: 'flap', symbol: 'R2' });
    const st = { ts: T0, blk: 2000, price: 3.5e-9, seq: 0 };
    const batches = 8, per = 12;
    for (let b = 0; b < batches; b++) {
        const batchTicks = [];
        for (let j = 0; j < per; j++) {
            const t = makeRandomTick(rng, token, id, st, { wallets, chainLate: false });
            const priceTick = { ...t, sender_address: null };
            ptTick(ops, priceTick, { emitFactors: false, deferWallet: true });
            batchTicks.push(t);
        }
        const order = batchTicks.slice();
        for (let k = order.length - 1; k > 0; k--) {
            const j = Math.floor(rng() * (k + 1));
            const tmp = order[k]; order[k] = order[j]; order[j] = tmp;
        }
        for (const t of order) awtTick(ops, t, { emitFactors: false });
        if ([2, 5, 7].includes(b)) {
            randomCheckpoint(ops, token, batchTicks[batchTicks.length - 1].timestamp, `r2_b${b}`, rng, b === 7);
        }
    }
    return mkDef(id, {
        scope: 'independent',
        requires: PREREQS_ALL_PRIOR.slice(),
        seed,
        config: cfg(params),
        shared,
        description: `确定性 PRNG seed=${seed} 96 tick 两阶段 defer（processTick deferWallet sender=null + Fisher-Yates 乱序 applyWalletTick），8×12 批；名单+fresh(含 0 胜率)+sybil+behavior；随机 factorParams；批次 2/5/7 检查点 full/随机 fast 子集/cheap/末点慢路径/state`,
        ops,
        notes: '乱序回推收敛（holderTrend 事件缓冲重放/两阶段契约）；检查点逐键 Object.is；freshWalletProfiles 经 shared 注入 default 实例。',
    });
}

function buildRandom003() {
    const id = 'fa-t4i-random-003';
    const seed = 314159265;
    const rng = mulberry32(seed);
    const wallets = Array.from({ length: 14 }, (_, i) => '0x' + (0x400 + i).toString(16).padStart(40, '0'));
    const rosters = {
        smartBot: randomRoster(rng, wallets, 3),
        sniper: randomRoster(rng, wallets, 2),
        copy: randomRoster(rng, wallets, 3),
        famousCopy: randomRoster(rng, wallets, 4),
        notorious: randomRoster(rng, wallets, 2),
        smartMoney: randomRoster(rng, wallets, 4),
        machine: randomRoster(rng, wallets, 3),
        cheatCrew: randomRoster(rng, wallets, 2),
        famousBehavior: [[wallets[0], 'scalper'], [wallets[1], 'swing'], [wallets[2], 'holder'], [wallets[3], 'partial']],
    };
    const shared = sharedInit(rosters, { sybilClusters: randomRoster(rng, wallets, 4), marketFeedEnabled: false });
    const params = { activityWinMs: 15000, quietThresholdMs: 30000, substantialTickBnb: 0.02, minPriceUpdateBnb: 0.003 };
    const ops = [];
    const token = '0x' + '3'.repeat(39) + '3';
    reg(ops, token, { createdAtMs: T0 - 30000, totalSupply: 1e9, platform: 'flap', symbol: 'R3' });
    const st = { ts: T0, blk: 3000, price: 2.5e-9, seq: 0 };
    const cps = [80, 170, 259];
    for (let i = 0; i < 260; i++) {
        const t = makeRandomTick(rng, token, id, st, { wallets, chainLate: true });
        ptTick(ops, t, { emitFactors: false });
        if (cps.includes(i)) randomCheckpoint(ops, token, t.timestamp, `r3_${i}`, rng, i === 259);
    }
    return mkDef(id, {
        scope: 'independent',
        requires: PREREQS_ALL_PRIOR.slice(),
        seed,
        config: cfg(params),
        shared,
        description: `确定性 PRNG seed=${seed} 260 direct tick（chainLate 块号回退 8%/dust/零价/离群/缺 sender/随机名单+sybil/behavior/随机 factorParams）；检查点 80/170/259：full/随机 fast 子集/cheap/末点慢路径/state`,
        ops,
        notes: 'chainLate 旧价拦截 + 乱序块号；full/subset Object.is；慢路径 base 445 + 请求键等于 full；state 字段含 holderSeries。',
    });
}

function checkRandom(fx) {
    const allOps = decode(fx.ops);
    const fullIds = Object.keys(fx.expect).filter((id) => id.endsWith('_full'));
    if (fullIds.length === 0) throw new Error(`${fx.fixtureId}: 无检查点`);
    const prefixes = fullIds.map((id) => id.slice(0, -'_full'.length));
    for (const prefix of prefixes) {
        const full = dec(fx, `${prefix}_full`);
        const fullKeys = keysOf(full);
        assertTrue(fullKeys.length > 400, `${prefix} full keys >400 (${fullKeys.length})`);
        const empty = dec(fx, `${prefix}_empty`);
        assertKeysEq(empty, [], `${prefix}_empty keys`);
        const fast = dec(fx, `${prefix}_fast`);
        assertKeysEq(fast, FAST_KEYS, `${prefix}_fast keys`);
        for (const k of FAST_KEYS) {
            if (!Object.is(full[k], fast[k])) throw new Error(`${prefix}_fast ${k}: full=${String(full[k])} fast=${String(fast[k])}`);
        }
        const sub = dec(fx, `${prefix}_sub`);
        const subId = allOps.find((o) => o.expectId === `${prefix}_sub`);
        const requested = [...subId.neededKeys];
        const eff = subId.neededKeys.includes('secSinceOrganicShape')
            ? [...new Set([...requested, ...ORGANIC_KEYS])] : [...new Set(requested)];
        assertKeysEq(sub, eff, `${prefix}_sub keys`);
        for (const k of eff) {
            if (!Object.is(full[k], sub[k])) throw new Error(`${prefix}_sub ${k}: full=${String(full[k])} sub=${String(sub[k])}`);
        }
        const org = dec(fx, `${prefix}_org`);
        const orgId = allOps.find((o) => o.expectId === `${prefix}_org`);
        const orgEff = [...new Set([...orgId.neededKeys, ...ORGANIC_KEYS])];
        assertKeysEq(org, orgEff, `${prefix}_org keys`);
        for (const k of orgEff) {
            if (!Object.is(full[k], org[k])) throw new Error(`${prefix}_org ${k}: full=${String(full[k])} org=${String(org[k])}`);
        }
        const cheap = dec(fx, `${prefix}_cheap`);
        const cheapUnionOrganic = [...new Set([...CHEAP_KEYS, ...ORGANIC_KEYS])].sort();
        assertKeysEq(cheap, cheapUnionOrganic, `${prefix}_cheap keys`);
        for (const k of cheapUnionOrganic) {
            if (!Object.is(full[k], cheap[k])) throw new Error(`${prefix}_cheap ${k} differs`);
        }
        const slowId = allOps.find((o) => o.expectId === `${prefix}_slow`);
        if (slowId) {
            const slow = dec(fx, `${prefix}_slow`);
            const effSlow = slowId.neededKeys.includes('secSinceOrganicShape')
                ? [...new Set([...slowId.neededKeys, ...ORGANIC_KEYS])] : [...new Set(slowId.neededKeys)];
            const slowKeys = keysOf(slow);
            assertTrue(slowKeys.length >= 445, `${prefix}_slow base 445 present`);
            for (const k of effSlow) {
                assertTrue(slowKeys.includes(k), `${prefix}_slow has requested ${k}`);
                if (!Object.is(full[k], slow[k])) throw new Error(`${prefix}_slow requested ${k} differs`);
            }
        }
        const st = dec(fx, `${prefix}_state`);
        for (const f of RANDOM_STATE_FIELDS) {
            assertTrue(Object.prototype.hasOwnProperty.call(st, f), `${prefix}_state missing ${f}`);
        }
    }
}

// ───────────────────────── 注册表 / main ─────────────────────────

const BUILDERS = [
    buildKeys001,
    buildSubset001,
    buildOrganic001,
    buildNeededKeys001,
    buildCheap001,
    buildPrefilter001,
    buildEmitOff001,
    buildErrors001,
    buildCrossSlice001,
    buildRandom001,
    buildRandom002,
    buildRandom003,
];

const CHECKS = {
    'fa-t4i-keys-001': checkKeys001,
    'fa-t4i-subset-001': checkSubset001,
    'fa-t4i-organic-001': checkOrganic001,
    'fa-t4i-neededkeys-001': checkNeededKeys001,
    'fa-t4i-cheap-001': checkCheap001,
    'fa-t4i-prefilter-001': checkPrefilter001,
    'fa-t4i-emit-off-001': checkEmitOff001,
    'fa-t4i-errors-001': checkErrors001,
    'fa-t4i-cross-slice-001': checkCrossSlice001,
    'fa-t4i-random-001': checkRandom,
    'fa-t4i-random-002': checkRandom,
    'fa-t4i-random-003': checkRandom,
};

function main() {
    loadExportsVerify();
    for (const rel of SOURCE_PATHS) {
        if (SOURCE_SHA256[rel] !== EXPECTED_SOURCE_SHA256[rel]) {
            throw new Error(`基线源文件 sha 漂移: ${rel}\n  期望 ${EXPECTED_SOURCE_SHA256[rel]}\n  实际 ${SOURCE_SHA256[rel]}`);
        }
    }
    const args = process.argv.slice(2);
    let outDir = OUT_DIR;
    let only = null;
    let checkMode = false;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(args[++i]);
        else if (args[i] === '--only' && args[i + 1]) only = new Set(args[++i].split(',').map((s) => s.trim()).filter(Boolean));
        else if (args[i] === '--check') checkMode = true;
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('用法: node scripts/rust-parity/record-fa-t4i-fixtures.cjs [--out <dir>] [--only <id,...>] [--check]');
            process.exit(0);
        } else {
            throw new Error(`未知参数: ${args[i]}`);
        }
    }
    if (checkMode) {
        if (!fs.existsSync(outDir)) throw new Error(`--check: 目录不存在 ${outDir}`);
    } else {
        fs.mkdirSync(outDir, { recursive: true });
        if (only === null) {
            for (const f of fs.readdirSync(outDir)) {
                if (f.endsWith('.json')) fs.unlinkSync(path.join(outDir, f));
            }
        }
    }

    const defs = [];
    const ids = new Set();
    for (const b of BUILDERS) {
        const def = b();
        if (only !== null && !only.has(def.id)) continue;
        if (ids.has(def.id)) throw new Error(`fixture id 重复: ${def.id}`);
        ids.add(def.id);
        defs.push(def);
    }
    if (only !== null) {
        for (const id of only) if (!ids.has(id)) throw new Error(`--only 未知 fixture: ${id}`);
    }

    const summary = [];
    const fixtures = [];
    for (const def of defs) {
        const fixture = finalizeFixture(def);
        const file = path.join(outDir, fixture.fixtureId + '.json');
        const canonical = JSON.stringify(fixture, null, 2) + '\n';
        if (checkMode) {
            if (!fs.existsSync(file)) throw new Error(`--check: 缺文件 ${file}`);
            const existing = fs.readFileSync(file, 'utf8');
            if (existing !== canonical) {
                throw new Error(`--check: 字节不一致 ${fixture.fixtureId}.json（期望 ${canonical.length} 字节，实得 ${existing.length} 字节）`);
            }
        } else {
            fs.writeFileSync(file, canonical, 'utf8');
        }
        const info = selfCheck(fixture, file);
        summary.push(info);
        fixtures.push(fixture);
    }
    if (checkMode && only === null) {
        const expectedFiles = new Set(fixtures.map((f) => f.fixtureId + '.json'));
        for (const f of fs.readdirSync(outDir)) {
            if (f.endsWith('.json') && !expectedFiles.has(f)) throw new Error(`--check: 目录含多余文件 ${f}`);
        }
    }

    for (const fx of fixtures) {
        const chk = CHECKS[fx.fixtureId];
        if (chk) chk(fx);
    }

    if (only === null) {
        // 跨 fixture 键覆盖：所有输出并集含 490 键
        const union = new Set();
        let totalBuilds = 0;
        for (const fx of fixtures) {
            for (const [eid, enc] of Object.entries(fx.expect)) {
                const op = decode(fx.ops).find((o) => o.expectId === eid);
                if (!op) continue;
                let v = decode(enc);
                if (v instanceof Error) continue;
                if (op.op === 'processTick' && v && v.factors) v = v.factors;
                if ((op.op === 'buildFactorMap' || op.op === 'buildTriggerFactorMap') && v && typeof v === 'object') {
                    totalBuilds++;
                    for (const k of Object.keys(v)) if (k !== 'keySetSorted') union.add(k);
                }
            }
            for (const evEnc of fx.events) {
                const ev = decode(evEnc);
                for (const k of Object.keys(ev.factors)) if (k !== 'keySetSorted') union.add(k);
            }
        }
        for (const k of ALL_KEYS) if (!union.has(k)) throw new Error(`跨 fixture 输出并集缺键 ${k}`);
        if (union.size !== 490) throw new Error(`跨 fixture 输出并集应 490，得 ${union.size}`);
        if (totalBuilds < 100) throw new Error(`build/trigger 期望点过少 ${totalBuilds}`);
    }

    const verb = checkMode ? '校验一致' : '录制完成';
    console.log(`M1-T4i fixtures ${verb}：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`490 键 sha256 = ${FULL_KEYS_SHA256}（与 spec 一致）`);
    console.log(`fast 176 sha256 = ${sha256([...FAST_KEYS].sort().join('\n'))}`);
    console.log(`cheap 108 sha256 = ${EXPORT_KEYS.triggerCheapKeySha256}`);
    console.log(`organic 12 sha256 = ${EXPORT_KEYS.organicDependencyKeySha256}`);
    let totalOps = 0, totalExpect = 0, totalEvents = 0, totalJsOnly = 0, totalOracle = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events;
        totalJsOnly += s.jsOnly; totalOracle += s.oracleCalls;
        console.log(`  ${s.id}: scope=${s.scope} requires=[${s.requires.join(',')}] ops=${s.ops} expectIds=${s.expectIds} events=${s.events} jsOnly=${s.jsOnly} oracleCalls=${s.oracleCalls}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events / ${totalJsOnly} jsOnlyExpectIds / ${totalOracle} oracleCalls`);
}

if (require.main === module) {
    try {
        main();
    } catch (e) {
        console.error(`FATAL: ${e && e.stack ? e.stack : e}`);
        process.exit(1);
    }
}

module.exports = {
    T0, STREAM_T0, cfg, sharedInit, tickOf, mkDef,
};
