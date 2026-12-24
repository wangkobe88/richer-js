#!/usr/bin/env node
'use strict';
/**
 * M1-T4h FourMemeFactorAggregator JS oracle fixture 录制器（零 DB 零网络零外部文件）。
 *
 * 用法：
 *   node scripts/rust-parity/record-fa-t4h-fixtures.cjs [--out <dir>] [--only <id,...>]
 *   node scripts/rust-parity/record-fa-t4h-fixtures.cjs --check [--only <id,...>]
 *     --check：不写盘；重录并逐字节比对 rust/fixtures/fa/t4h/<id>.json（缺文件/字节差异即失败）。
 *
 * 产出：rust/fixtures/fa/t4h/<fixtureId>.json（spec M1-T4h §7；schema 沿用 T4g + integrationKeys）。
 *   - slice="M1-T4h"；67 键 sha 8246f95e…0a00；projection.fullFactorsProjected=true（逐键
 *     own-property 断言，缺键 throw）；undefined 值编码 {"$jsUndefined":true}。
 *   - projection.integrationKeys 缺省 []（投影 67 键）；仅 fa-t4h-projections-001 /
 *     fa-t4h-cheat-anchor-001 为 ["priceBackToAlmostLaunch"]（投影 68 键，跨切片键不进 sliceKeys/sha）。
 *   - gmgnEntry* 5 键归 T4d 单一实现：本片 fixture/ops/期望/投影恒不含 gmgnEntry*（selfCheck 递归断言）。
 *   - 顶层元数据：schemaVersion/fixtureId/slice/scope/requires/segmentExpectIds/expectIds/
 *     jsOnlyExpectIds/sourceSha256/baselineCommit/generatedBy/projection/fixtureSha256。
 *   - 自检：编码合法性、字节稳定、fixtureSha256 回读、expectIds/eventsExpectCount、分段完整性、
 *     路径泄漏扫描、禁止 patch 组合、gmgnEntry 排除、全量期望键集恰等于投影键集、
 *     两次独立重放（fresh module）字节一致。
 *
 * 所有期望由真实 JS 执行产生，不手写数值（check* 仅做事后断言/事故反证）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'fa', 't4h');
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-fa-t4h-fixtures.cjs';

const H = require('./fa-t4h-fixture-harness.cjs');
const {
    T4H_KEYS, T4H_KEY_HASH, EXPECTED_T4H_KEY_HASH,
    GMGN_ENTRY_KEYS, FULL_KEYS_SHA256,
    encode, decode, validateEncoded, sha256,
} = H;

const T0 = 1700000000000;
const FM = 4496173469e-18; // FOURMEME_LAUNCH_PRICE_BNB

const EXPECTED_SOURCE_SHA256 = Object.freeze({
    'src/services/FourMemeFactorAggregator.js': '46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f',
    'src/market-analysis/cheat-grade.js': '1b305b4c37ce4729e0523b176f983fb88cd3faada5b9c79daec358946c6387bd',
    'src/market-analysis/holder-concentration-factor.js': '1a88f1d2882588f6576347f0b26948aaa2f1dfc6fe4f87afea2f359f0471a227',
    'src/market-analysis/cheat-shadow-judge.js': '5f2fe79fa2e6b90b273dc3f4b8f0e381c78d23aa066224c6f801925011abf0ae',
    'src/market-analysis/CheatCheckService.js': 'f4e3d83e42daa30fd6e3a57763d8358a8c43147b14025f87162e3b9144236fa9',
});
const SOURCE_PATHS = Object.keys(EXPECTED_SOURCE_SHA256);
const SOURCE_SHA256 = Object.fromEntries(SOURCE_PATHS.map((rel) => [
    rel,
    crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex'),
]));

const KNOWN_PREREQS = Object.freeze(['T4a', 'T4b', 'T4c', 'T4d', 'T4e', 'T4f', 'T4g', 'T4h', 'T4i']);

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

function sharedInit() {
    return {
        marketFeedEnabled: false,
        freshWalletProfiles: null,
        sybilClusters: null,
        rosters: {
            smartBot: null, sniper: null, copy: null, gmgnProfiled: null, famousCopy: null,
            notorious: null, smartMoney: null, famousBehavior: null, machine: null, cheatCrew: null,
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
        price_usd: o.priceUsd !== undefined ? o.priceUsd : price * 745,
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
        info: { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'T4H', ...info },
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

function build(ops, token, now, expectId, inst, extra) {
    const op = { op: 'buildFactorMap', token, now };
    if (expectId !== undefined) op.expectId = expectId;
    if (inst) op.instance = inst;
    if (extra) Object.assign(op, extra);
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

function call(ops, kind, fields, expectId, inst) {
    const op = Object.assign({ op: kind }, fields || {});
    if (expectId !== undefined) op.expectId = expectId;
    if (inst) op.instance = inst;
    ops.push(op);
}

function newFa(ops, inst, config, clockNowMs = T0) {
    ops.push({ op: 'newFa', instance: inst, config, clockNowMs });
}

function patchPriceState(vsLaunchPct, platform = 'fourmeme') {
    const fields = {
        _minRelPriceBnb: FM,
        _firstBuyPriceBnb: FM,
        _relFirstPriceBnb: FM,
    };
    if (vsLaunchPct === null) fields._relPriceBnb = 0;
    else fields._relPriceBnb = FM * (1 + vsLaunchPct / 100);
    fields.platform = platform;
    return fields;
}

// 通用 §5.4 典型 LV/AN/codeLevels/SB1 快照（spec §5.4 原值）
const FULL_LEVELS = Object.freeze({
    equalAmountSplit: 2, coordinatedSellBack: null, creatorFrontRun: 1, sellDispersion: 0,
    stallBurstWave: 1, amountTiering: null, sameBlockBuyWave: 3, insiderSupplySell: null,
    slowGrindPump: 2, washPair: 3, activityLevel: 0, bundledDominance: 2,
    holdingsBalance: 3, abnormalBehavior: 2, burstSpikeConcentration: 3,
    strongBackerPressure: 3,
});
const FULL_ANCHORS = Object.freeze({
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
function fullCheatSnapshot() {
    return {
        levels: { ...FULL_LEVELS },
        anchors: { ...FULL_ANCHORS },
        grade: 'unhealthy',
        unhealthyGrades: 2,
        blocked: false,
        strongbackerLike: 1,
        codeLevels: { washPair: { level: 3 }, insiderSupplySell: { level: 1 } },
    };
}
const FULL_NARRATIVE_SNAPSHOT = Object.freeze({
    rating: 2, rounds: 1, completedAt: T0 + 1500, accountOnly: false, corpusEmpty: false,
    inFlight: false, category: 'project', superIp: 1, recognizedEntitySlogan: 0,
});

const DEFAULT_ZERO_KEYS = Object.freeze([
    'cheatBlocked', 'cheatStrongbackerLike', 'cheatUnhealthyGrades',
    'narrativeRetryDue', 'narrativeRounds',
]);
const DEFAULT_NULL_KEYS = Object.freeze(T4H_KEYS.filter((k) => !DEFAULT_ZERO_KEYS.includes(k)));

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
        dependsOn: def.dependsOn,
        integrationKeys: def.integrationKeys,
        expectIds,
        jsOnlyExpectIds,
        segmentExpectIds: def.segmentExpectIds,
        eventsExpectCount: def.eventsExpectCount === undefined ? 0 : def.eventsExpectCount,
        getFactorKeysMode: def.getFactorKeysMode,
        includeFullFactorKeys: def.includeFullFactorKeys,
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
    const out = H.executeFixture(decodedDef, { slice: 'M1-T4h', expectIds: def.expectIds });
    const actualEvents = out.events.length;
    if (def.eventsExpectCount !== undefined && actualEvents !== def.eventsExpectCount) {
        throw new Error(`${id}: eventsExpectCount 预测 ${def.eventsExpectCount} 实际 ${actualEvents}`);
    }
    const integrationKeys = H.normalizeIntegrationKeys(def);
    const projectionKeys = [...T4H_KEYS, ...integrationKeys];
    const projection = {
        slice: 'M1-T4h',
        mode: 'slice',
        sliceKeys: [...T4H_KEYS],
        sliceKeyCount: T4H_KEYS.length,
        sliceKeySha256: T4H_KEY_HASH,
        fullFactorsProjected: true,
        integrationKeys,
        projectionKeys,
        projectionKeyCount: projectionKeys.length,
        factorKeysProjection: integrationKeys.length > 0 ? 'T4h(67)+priceBackToAlmostLaunch' : 'T4h(67)',
        expectIds: def.expectIds,
    };
    const segmentExpectIds = segmentExpectIdsFor(def);
    const fixture = {
        schemaVersion: 1,
        fixtureId: id,
        slice: 'M1-T4h',
        scope: def.scope,
        requires: def.requires,
        segmentExpectIds,
        file: id + '.json',
        module: 'richer-fa::t4h',
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: process.version,
        generatedBy: GENERATED_BY,
        sourceSha256: SOURCE_SHA256,
        description: def.description,
        projection,
        integrationKeys,
        expectIds: def.expectIds,
        eventsExpectCount: actualEvents,
        config: encode(def.config),
        clock: encode(def.clock),
        shared: encode(def.shared),
    };
    if (def.dependsOn !== undefined) fixture.dependsOn = def.dependsOn;
    if (def.seed !== undefined) fixture.seed = def.seed;
    if (def.notes) fixture.notes = def.notes;
    fixture.jsOnlyExpectIds = def.jsOnlyExpectIds.slice();
    fixture.ops = encodedOps;
    fixture.expect = out.expect;
    fixture.events = roundtripJson(encode(out.events));
    if (out.jsOracle) fixture.jsOracle = roundtripJson(encode(out.jsOracle));
    const body = JSON.stringify(fixture, null, 2);
    fixture.fixtureSha256 = sha256(body);
    return fixture;
}

// ───────────────────────── selfCheck ─────────────────────────

function walkFindGmgnKeys(v, label, issues) {
    if (v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) {
        v.forEach((x, i) => walkFindGmgnKeys(x, `${label}[${i}]`, issues));
        return;
    }
    for (const k of Object.keys(v)) {
        if (k.startsWith('gmgnEntry')) issues.push(`${label}.${k}`);
        walkFindGmgnKeys(v[k], `${label}.${k}`, issues);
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
    if (fixture.slice !== 'M1-T4h') throw new Error(`${id}: slice 非 M1-T4h`);
    if (fixture.baselineCommit !== BASELINE_COMMIT) throw new Error(`${id}: baselineCommit 不符`);
    if (fixture.generatedBy !== GENERATED_BY) throw new Error(`${id}: generatedBy 不符`);
    if (JSON.stringify(fixture.sourceSha256) !== JSON.stringify(SOURCE_SHA256)) {
        throw new Error(`${id}: sourceSha256 不符`);
    }
    if (!Array.isArray(fixture.requires)) throw new Error(`${id}: requires 须数组`);
    for (const r of fixture.requires) if (!KNOWN_PREREQS.includes(r)) throw new Error(`${id}: 未知 requires ${r}`);
    if (!['independent', 'both', 'integration'].includes(fixture.scope)) {
        throw new Error(`${id}: scope 非法 ${fixture.scope}`);
    }

    // 投影元数据
    const proj = fixture.projection;
    if (!proj || typeof proj !== 'object') throw new Error(`${id}: 缺 projection`);
    if (proj.slice !== 'M1-T4h' || proj.mode !== 'slice') throw new Error(`${id}: projection.slice/mode 非法`);
    if (JSON.stringify(proj.sliceKeys) !== JSON.stringify(T4H_KEYS)) throw new Error(`${id}: projection.sliceKeys 非 67 键清单`);
    if (proj.sliceKeyCount !== 67) throw new Error(`${id}: sliceKeyCount 非 67`);
    if (proj.sliceKeySha256 !== T4H_KEY_HASH || proj.sliceKeySha256 !== EXPECTED_T4H_KEY_HASH) {
        throw new Error(`${id}: sliceKeySha256 不符`);
    }
    if (proj.fullFactorsProjected !== true) throw new Error(`${id}: fullFactorsProjected 须 true`);
    const integrationKeys = H.normalizeIntegrationKeys(fixture);
    if (JSON.stringify(proj.integrationKeys) !== JSON.stringify(integrationKeys)) {
        throw new Error(`${id}: projection.integrationKeys 与顶层不一致`);
    }
    if (JSON.stringify(fixture.integrationKeys) !== JSON.stringify(integrationKeys)) {
        throw new Error(`${id}: 顶层 integrationKeys 不符`);
    }
    const projectionKeys = [...T4H_KEYS, ...integrationKeys];
    if (JSON.stringify(proj.projectionKeys) !== JSON.stringify(projectionKeys)) {
        throw new Error(`${id}: projection.projectionKeys 非 sliceKeys∪integrationKeys`);
    }
    if (proj.projectionKeyCount !== projectionKeys.length) throw new Error(`${id}: projectionKeyCount 不符`);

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

    // gmgnEntry 排除（ops/expect/events/projectionKeys）
    const gmgnIssues = [];
    for (const k of projectionKeys) if (k.startsWith('gmgnEntry')) gmgnIssues.push(`projectionKeys:${k}`);
    for (const op of fixture.ops) {
        if (op.op === 'setGmgnEntryFactors' || op.op === 'getGmgnEntryFactors' || op.op === 'clearGmgnEntryFactors') {
            gmgnIssues.push(`op:${op.op}`);
        }
        if (typeof op.op === 'string' && /gmgnentry/i.test(op.op)) gmgnIssues.push(`op-name:${op.op}`);
    }
    walkFindGmgnKeys(fixture.ops, 'ops', gmgnIssues);
    walkFindGmgnKeys(fixture.expect, 'expect', gmgnIssues);
    walkFindGmgnKeys(fixture.events, 'events', gmgnIssues);
    if (gmgnIssues.length > 0) throw new Error(`${id}: T4h 含 gmgnEntry 键/op: ${gmgnIssues.slice(0, 5).join(',')}`);

    // 禁止 patch 组合（沿用 T4g：firstBuyKey 与 pendingHeap 不得种结构相同 key）
    const def = {
        ...fixture,
        ops: decode(fixture.ops),
        config: decode(fixture.config),
        clock: decode(fixture.clock),
        shared: decode(fixture.shared),
    };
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
                if (sameKey(mk, hk)) throw new Error(`${id}: 违反禁用 patch 组合（firstBuyKey 与 pendingHeap 结构相同 key）`);
            }
        }
    }

    // 期望键集严格检查
    const opById = new Map();
    for (const op of def.ops) if (op.expectId !== undefined) opById.set(op.expectId, op);
    const sameKeySet = (obj, keys) => {
        const a = Object.keys(obj).sort();
        const b = [...keys].sort();
        return a.length === b.length && a.every((k, i) => k === b[i]);
    };
    for (const [eid, encodedVal] of Object.entries(fixture.expect)) {
        if (jsOnlySet.has(eid)) continue;
        const op = opById.get(eid);
        if (!op) throw new Error(`${id}: expectId ${eid} 无 op`);
        const decodedVal = decode(encodedVal);
        const expectKeys = Array.isArray(op.expectKeys) ? op.expectKeys : projectionKeys;
        if (op.op === 'buildFactorMap' || op.op === 'buildTriggerFactorMap' || op.op === 'applyWalletTick') {
            if (decodedVal !== null && decodedVal !== undefined) {
                if (typeof decodedVal !== 'object' || Array.isArray(decodedVal)) {
                    throw new Error(`${id}.${eid}: 因子投影输出非对象`);
                }
                if (!sameKeySet(decodedVal, expectKeys)) {
                    throw new Error(`${id}.${eid}: expect 键集 ≠ 投影键集 (${Object.keys(decodedVal).length} vs ${expectKeys.length})`);
                }
            }
        } else if (op.op === 'processTick') {
            if (decodedVal !== null && decodedVal !== undefined) {
                if (!sameKeySet(decodedVal, ['factors', 'priceAccepted', 'priceOutlier'])) {
                    throw new Error(`${id}.${eid}: processTick 返回形状异常`);
                }
                if (decodedVal.factors !== null && decodedVal.factors !== undefined) {
                    if (!sameKeySet(decodedVal.factors, expectKeys)) throw new Error(`${id}.${eid}.factors 键集 ≠ 投影键集`);
                }
            }
        }
    }
    for (let i = 0; i < fixture.events.length; i++) {
        const ev = decode(fixture.events[i]);
        if (!ev || ev.name !== 'factorsUpdated') throw new Error(`${id}: event[${i}] 形状异常`);
        if (!ev.factors || typeof ev.factors !== 'object' || !sameKeySet(ev.factors, projectionKeys)) {
            throw new Error(`${id}: event[${i}].factors 键集 ≠ 投影键集`);
        }
    }

    // getFactorKeys oracle 检查
    if (fixture.jsOracle) {
        const oracle = decode(fixture.jsOracle);
        if (!oracle || !Array.isArray(oracle.getFactorKeys)) throw new Error(`${id}: jsOracle 形状异常`);
        for (const o of oracle.getFactorKeys) {
            if (typeof o.fullKeyCount !== 'number' || typeof o.fullKeysSha256 !== 'string') {
                throw new Error(`${id}: jsOracle 条目缺字段`);
            }
        }
    }

    // 两次独立重放（fresh module）字节一致
    const out = H.executeFixture(def, { slice: 'M1-T4h', expectIds: fixture.expectIds });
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
    const out2 = H.executeFixture(def2, { slice: 'M1-T4h', expectIds: fixture.expectIds });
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
        projectionKeys: projectionKeys.length,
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
function assertClose(a, b, label, tol = 1e-9) {
    if (typeof a !== 'number' || typeof b !== 'number' || Math.abs(a - b) > tol) {
        throw new Error(`${label}: 期望≈${b}(±${tol}) 实际 ${a}`);
    }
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
    if (!deepEqual(a, b)) {
        throw new Error(`${label}: 深比较失败\n  实际=${JSON.stringify(a)}\n  期望=${JSON.stringify(b)}`);
    }
}
function assertHasProjectionKeys(v, fx, label) {
    const keys = [...T4H_KEYS, ...(fx.integrationKeys || [])];
    if (v === null || typeof v !== 'object') throw new Error(`${label}: 非对象`);
    for (const k of keys) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) throw new Error(`${label}: 缺投影键 ${k}`);
    }
    const n = Object.keys(v).length;
    if (n !== keys.length) throw new Error(`${label}: 投影键数 ${n} != ${keys.length}`);
}
function checkOracle(fx, expectedCalls) {
    const oracle = decode(fx.jsOracle);
    if (!oracle || !Array.isArray(oracle.getFactorKeys)) throw new Error(`${fx.fixtureId}: 缺 jsOracle.getFactorKeys`);
    if (expectedCalls !== undefined && oracle.getFactorKeys.length !== expectedCalls) {
        throw new Error(`${fx.fixtureId}: oracle 调用数 ${oracle.getFactorKeys.length} != ${expectedCalls}`);
    }
    const first490 = oracle.getFactorKeys.find((o) => o.fullKeyCount === 490);
    if (!first490) throw new Error(`${fx.fixtureId}: oracle 缺 490 调用`);
    if (first490.fullKeysSha256 !== FULL_KEYS_SHA256) throw new Error(`${fx.fixtureId}: oracle 490 sha 异常`);
}

// ───────────────────────── 1. fa-t4h-default-001 ─────────────────────────

function buildDefault001() {
    const ops = [];
    const token = '0xdef';
    reg(ops, token, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'DEF' });
    call(ops, 'buildFactorMap', { token, now: T0 + 60000 }, 'empty');
    call(ops, 'buildFactorMap', { token: '0xmissing', now: T0 + 60000 }, 'missing');
    // 有 tick 无注入对照（T4c currentVsLaunchPct 非 null，但 T4h 无注入键值不变）
    reg(ops, '0xdeft', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'DEFT' });
    pt(ops, '0xdeft', { price: FM, ts: T0 + 1000, blk: 100, tx: '0xdef_t1' });
    pt(ops, '0xdeft', { price: FM * 1.6, ts: T0 + 2000, blk: 101, tx: '0xdef_t2' });
    call(ops, 'buildFactorMap', { token: '0xdeft', now: T0 + 2100 }, 'hasTickNoInjection');
    call(ops, 'getFactorKeys', {}, 'keys');
    call(ops, 'getStats', {}, 'stats');
    call(ops, 'getTrackedTokens', {}, 'tracked');

    // 空实例（独立实例、未注册）getFactorKeys 也在此验证一次（keys-001 另设空实例）
    newFa(ops, 'iso', cfg(), T0);
    call(ops, 'getFactorKeys', {}, 'isoKeys', 'iso');
    ops.push({ op: 'useInstance', instance: 'default' });

    return mkDef('fa-t4h-default-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: '全停用默认快照 golden：仅 registerToken 后 buildFactorMap(T0+60000) 67 键全表（62 null + 5 zero 精确清单）；有 tick 无注入对照逐键相同；missing token build null；getFactorKeys oracle 490/sha + T4h 67 子集；空实例 getFactorKeys 同 oracle',
        ops,
        notes: '空态默认 5 个 0 = cheatBlocked/cheatStrongbackerLike/cheatUnhealthyGrades/narrativeRetryDue/narrativeRounds；其余 62 个 null。停用服务（叙事/AccountHealth/GmgnEntry(T4d)/Cheat/FP）默认字段逐键锁定。投影 67 键（integrationKeys=[]）。',
    });
}

function checkDefault001(fx) {
    const e = dec(fx, 'empty');
    assertHasProjectionKeys(e, fx, 'default.empty');
    for (const k of DEFAULT_ZERO_KEYS) assertEq(e[k], 0, `default.empty.${k}`);
    for (const k of DEFAULT_NULL_KEYS) assertEq(e[k], null, `default.empty.${k}`);
    const t = dec(fx, 'hasTickNoInjection');
    assertHasProjectionKeys(t, fx, 'default.hasTick');
    assertDeepEq(t, e, 'default.hasTick == empty');
    assertEq(dec(fx, 'missing'), null, 'default.missing');
    const keysSet = dec(fx, 'keys');
    assertEq(keysSet instanceof Set, true, 'keys Set');
    assertEq(keysSet.size, 67, 'keys size');
    for (const k of T4H_KEYS) assertEq(keysSet.has(k), true, `keys has ${k}`);
    const isoKeys = dec(fx, 'isoKeys');
    assertEq(isoKeys instanceof Set, true, 'isoKeys Set');
    assertEq(isoKeys.size, 67, 'isoKeys size');
    assertDeepEq([...isoKeys].sort(), [...keysSet].sort(), 'isoKeys == keys');
    checkOracle(fx, 2);
}

// ───────────────────────── 2. fa-t4h-projections-001 ─────────────────────────

function buildProjections001() {
    const ops = [];
    const token = '0xfull';
    reg(ops, token, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme', symbol: 'FULL' });
    pt(ops, token, { price: FM, ts: T0 + 1000, blk: 100, tx: '0xfull_t1' });
    pt(ops, token, { price: FM * 1.6, ts: T0 + 2000, blk: 101, tx: '0xfull_t2' });
    call(ops, 'setNarrativeFactors', { token, snapshot: { ...FULL_NARRATIVE_SNAPSHOT } }, 'setNar');
    call(ops, 'setAccountHealthFactors', { token, snapshot: { state: 'active', checkedAt: T0 + 1600 } }, 'setAh');
    call(ops, 'setCheatFactors', { token, snapshot: fullCheatSnapshot() }, 'setCheat');
    call(ops, 'setFactorPreBuyFactors', { token, snapshot: { blocked: 1, reason: 'fam_holding_thin' } }, 'setFp');
    call(ops, 'markCheatGateEvaluated', { token, vsLaunchPct: 60 }, 'markAnchor');
    // 事件：注入/mark 后一笔 tick emitFactors → 68 键投影（含 priceBack）
    pt(ops, token, { price: FM * 1.6, ts: T0 + 2600, blk: 102, tx: '0xfull_t3' }, null, { emitFactors: true });
    call(ops, 'buildFactorMap', { token, now: T0 + 3000 }, 'full68');
    call(ops, 'getCheatGatePriceAnchor', { token }, 'anchorAfter');
    call(ops, 'getFactorKeys', {}, 'keys');
    return mkDef('fa-t4h-projections-001', {
        scope: 'integration',
        requires: ['T4a', 'T4b', 'T4c'],
        dependsOn: ['M1-T4c'],
        integrationKeys: ['priceBackToAlmostLaunch'],
        description: '单 token 0xfull 全 68 键投影（T4h 67 + 集成键 priceBackToAlmostLaunch）：tick FM/1.6FM 使 currentVsLaunchPct=60、markCheatGateEvaluated(60) 作 setup；叙事/账号/cheat §5.4 全 LV+AN+codeLevels+SB1/FP 注入；事件 factors 同一 68 键投影；不注入/不期望 gmgnEntry 5 键（归 T4d）',
        ops,
        eventsExpectCount: 1,
        notes: '投影槽位按 QA 建议 + spec §4.4/§7.1/§7.2/§7.4：sliceKeys 恒 67 键（sha 不变），跨切片键 priceBackToAlmostLaunch 经 integrationKeys 加入 projectionKeys=68；gmgnEntry* 5 键归 T4d，不在本片 ops/期望/投影（JS 全量 factors 仍含 gmgnEntry 5 键默认值，仅不投影）。事件 tick 在 mark 之后 emit，event.factors 与 build 68 键逐键相等（narrativeRetryDue=0/priceBack=0）。',
    });
}

function checkProjections001(fx) {
    const f = dec(fx, 'full68');
    assertHasProjectionKeys(f, fx, 'projections.full68');
    assertEq(f.narrativeRating, 2, 'proj.narrativeRating');
    assertEq(f.narrativeRounds, 1, 'proj.narrativeRounds');
    assertEq(f.narrativeCategory, 'project', 'proj.narrativeCategory');
    assertEq(f.narrativeSuperIp, 1, 'proj.narrativeSuperIp');
    assertEq(f.narrativeSuperIpSlogan, 0, 'proj.narrativeSuperIpSlogan');
    assertEq(f.narrativeRetryDue, 0, 'proj.narrativeRetryDue');
    assertEq(f.issuerAccountState, 'active', 'proj.issuerAccountState');
    assertEq(f.cheatGrade, 1, 'proj.cheatGrade');
    assertEq(f.cheatUnhealthyGrades, 2, 'proj.cheatUnhealthyGrades');
    assertEq(f.cheatBlocked, 0, 'proj.cheatBlocked');
    assertEq(f.cheatWashPairCodeLevel, 3, 'proj.washPairCodeLevel');
    assertEq(f.cheatInsiderSupplyCodeLevel, 1, 'proj.insiderSupplyCodeLevel');
    assertEq(f.cheatStrongbackerLike, 1, 'proj.strongbackerLike');
    assertEq(f.cheatEqualAmountSplit, 2, 'proj.equalAmountSplit');
    assertEq(f.cheatCoordinatedSellBack, null, 'proj.coordinatedSellBack');
    assertEq(f.cheatCreatorFrontRun, 1, 'proj.creatorFrontRun');
    assertEq(f.cheatSellDispersion, 0, 'proj.sellDispersion');
    assertEq(f.cheatStallBurstWave, 1, 'proj.stallBurstWave');
    assertEq(f.cheatAmountTiering, null, 'proj.amountTiering');
    assertEq(f.cheatSameBlockBuyWave, 3, 'proj.sameBlockBuyWave');
    assertEq(f.cheatInsiderSupplySell, null, 'proj.insiderSupplySell');
    assertEq(f.cheatSlowGrindPump, 2, 'proj.slowGrindPump');
    assertEq(f.cheatWashPair, 3, 'proj.washPair');
    assertEq(f.cheatHoldingsBalance, 3, 'proj.holdingsBalance');
    assertEq(f.cheatBurstSpikeConcentration, 3, 'proj.burstSpikeConcentration');
    assertEq(f.cheatStrongBackerPressure, 3, 'proj.strongBackerPressure');
    assertEq(f.cheatActivityLevel, 0, 'proj.activityLevel');
    assertEq(f.cheatBundledDominance, 2, 'proj.bundledDominance');
    assertEq(f.cheatAbnormalBehaviorRatio, 2, 'proj.abnormalBehaviorRatio');
    assertEq(f.cheatSameBlockHoldPct, 66.1, 'proj.sameBlockHoldPct');
    assertEq(f.cheatEqualBandHoldPct, 57.2, 'proj.equalBandHoldPct');
    assertEq(f.cheatSameBlockHoldCircPct, 12, 'proj.sameBlockHoldCircPct');
    assertEq(f.cheatEqualBandHoldCircPct, 7, 'proj.equalBandHoldCircPct');
    assertEq(f.cheatBuyerWalletCount, 12, 'proj.buyerWalletCount');
    assertEq(f.cheatWashPairCount, 10, 'proj.washPairCount');
    assertEq(f.cheatWashPairSellPct, 95.1, 'proj.washPairSellPct');
    assertEq(f.cheatWashPairBuyPct, 27.3, 'proj.washPairBuyPct');
    assertEq(f.cheatTop1HoldSupplyPct, 25.6, 'proj.top1HoldSupplyPct');
    assertEq(f.cheatTop1HoldCircPct, 53.4, 'proj.top1HoldCircPct');
    assertEq(f.cheatTop2HoldSupplyPct, 9.4, 'proj.top2HoldSupplyPct');
    assertEq(f.cheatTop1Top2HoldSupplyPct, 35.0, 'proj.top1Top2HoldSupplyPct');
    assertEq(f.cheatTop1Top2FirstBuyGapSec, 1, 'proj.top1Top2FirstBuyGapSec');
    assertEq(f.cheatClusterHoldSupplyPct, 14.5, 'proj.clusterHoldSupplyPct');
    assertEq(f.cheatT1PlusClusterSupplyPct, 40.1, 'proj.t1PlusClusterSupplyPct');
    assertEq(f.cheatBurstMaxGapSec, 65, 'proj.burstMaxGapSec');
    assertEq(f.cheatBurstWaveBuyBnb, 1.02, 'proj.burstWaveBuyBnb');
    assertEq(f.cheatBurstWaveWallets, 5, 'proj.burstWaveWallets');
    assertEq(f.cheatNoBuySellPct, 63.3, 'proj.noBuySellPct');
    assertEq(f.cheatInsiderSellPct, 12.5, 'proj.insiderSellPct');
    assertEq(f.cheatInsiderSellBuyPct, 2.5, 'proj.insiderSellBuyPct');
    assertEq(f.cheatInsiderSellWallets, 3, 'proj.insiderSellWallets');
    assertEq(f.cheatNoBuySellWalletsExCreator, 4, 'proj.noBuySellWalletsExCreator');
    assertEq(f.cheatNoBuySellVolumePctExCreator, 33.3, 'proj.noBuySellVolumePctExCreator');
    assertEq(f.cheatMaxBlockBuyCount, 8, 'proj.maxBlockBuyCount');
    assertEq(f.cheatMaxBlockBuyPct, 58.8, 'proj.maxBlockBuyPct');
    assertEq(f.cheatMaxBlockPreGapSec, 412, 'proj.maxBlockPreGapSec');
    assertEq(f.cheatSameAmountWalletPct, 66.7, 'proj.sameAmountWalletPct');
    assertEq(f.cheatCreatorPeakHoldSupplyPct, 35.2, 'proj.creatorPeakHoldSupplyPct');
    assertEq(f.cheatSpikeBuyPctInBurst, 99.3, 'proj.spikeBuyPctInBurst');
    assertEq(f.cheatSpikeHoldPctAll, 96.7, 'proj.spikeHoldPctAll');
    assertEq(f.cheatAnchorBuySellRatio, 4.74, 'proj.anchorBuySellRatio');
    assertEq(f.cheatExactEqualBlockBuyPct, 18.2, 'proj.exactEqualBlockBuyPct');
    assertEq(f.cheatRouterEntryBuyPct, 42.9, 'proj.routerEntryBuyPct');
    assertEq(f.preCheatResult, 'unhealthy', 'proj.preCheatResult');
    assertEq(f.bpHolderConcentration, 3, 'proj.bpHolderConcentration');
    assertEq(f.factorPreBuyBlocked, 1, 'proj.factorPreBuyBlocked');
    assertEq(f.factorPreBuyReason, 'fam_holding_thin', 'proj.factorPreBuyReason');
    assertEq(f.priceBackToAlmostLaunch, 0, 'proj.priceBack');
    assertEq(dec(fx, 'markAnchor'), true, 'proj.markAnchor');
    assertDeepEq(dec(fx, 'anchorAfter'), { minVsLaunch: 60 }, 'proj.anchorAfter');
    // 事件 68 键投影与 build 逐键一致
    const ev = decode(fx.events[0]);
    assertHasProjectionKeys(ev.factors, fx, 'projections.event');
    assertDeepEq(ev.factors, f, 'projections.event == build');
    checkOracle(fx, 1);
}

// __MORE_BUILDERS__

// ───────────────────────── 14. fa-t4h-random-001 / 002（确定性 PRNG） ─────────────────────────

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
function rpick(rnd, arr) {
    return arr[Math.floor(rnd() * arr.length)];
}

const RAND_GRADES = Object.freeze(['healthy', 'unhealthy', 'cheat', 'bogus', null, '']);
const RAND_BOOLISH = Object.freeze([true, false, 1, 0, 'true', null]);
const RAND_SB = Object.freeze([1, 0, true, 2, '1', null]);
const RAND_UNH = Object.freeze([0, 1, 2, 3, null, '2', -0, NaN, Infinity]);
const RAND_LEVEL_VAL = Object.freeze([0, 1, 2, 3, null, false, 'x', NaN, -0, Infinity, -Infinity, '', 2.5, true]);
const RAND_STATE = Object.freeze(['active', 'deleted', 'tweets_gone', 'unknown', null, '']);
const RAND_FP_BLOCKED = Object.freeze([0, 1, false, null, '0', true]);

function randomNarrative(rnd) {
    const snap = {};
    if (rnd() < 0.9) snap.rating = rpick(rnd, [1, 2, 3, 9, null, '1', NaN, 0]);
    if (rnd() < 0.9) snap.rounds = rpick(rnd, [0, 1, 2, 3, 9, null, undefined, '', '2', false, -0, NaN]);
    if (rnd() < 0.9) snap.completedAt = rpick(rnd, [T0, T0 + 1500, T0 + 20000, null, NaN, Infinity, '1700000000000']);
    if (rnd() < 0.9) snap.accountOnly = rpick(rnd, [true, false, null, 1, undefined]);
    if (rnd() < 0.9) snap.corpusEmpty = rpick(rnd, [true, false, null, undefined]);
    if (rnd() < 0.9) snap.inFlight = rpick(rnd, [true, false, null, 0, 'false', undefined]);
    if (rnd() < 0.9) snap.category = rpick(rnd, ['project', null, 'event:W', 'x', 0, undefined, NaN]);
    if (rnd() < 0.9) snap.superIp = rpick(rnd, [0, 1, null, undefined, '1']);
    if (rnd() < 0.9) snap.recognizedEntitySlogan = rpick(rnd, [0, 1, null, undefined]);
    return snap;
}
function randomCheat(rnd) {
    const snap = {};
    if (rnd() < 0.9) snap.grade = rpick(rnd, RAND_GRADES);
    if (rnd() < 0.9) snap.blocked = rpick(rnd, RAND_BOOLISH);
    if (rnd() < 0.9) snap.strongbackerLike = rpick(rnd, RAND_SB);
    if (rnd() < 0.9) snap.unhealthyGrades = rpick(rnd, RAND_UNH);
    if (rnd() < 0.85) {
        const lv = {};
        const fields = Object.values(CHEAT_LEVEL_FIELD_MAP);
        for (const f of fields) if (rnd() < 0.5) lv[f] = rpick(rnd, RAND_LEVEL_VAL);
        snap.levels = lv;
    }
    if (rnd() < 0.85) {
        const an = {};
        const fields = Object.values(CHEAT_ANCHOR_FIELD_MAP);
        for (const f of fields) if (rnd() < 0.5) an[f] = rpick(rnd, RAND_LEVEL_VAL);
        if (rnd() < 0.5) an.posHolderCount = rpick(rnd, [23, 10, 7, 3, 2, 1, null, NaN, '23']);
        if (rnd() < 0.4) an.top1Top2HoldCircPct = rpick(rnd, [76.1, 55, 56, null, 'x']);
        if (rnd() < 0.4) an.top3HoldCircPct = rpick(rnd, [78.5, 70, 71, null]);
        snap.anchors = an;
    }
    if (rnd() < 0.5) {
        snap.codeLevels = {
            washPair: rnd() < 0.8 ? { level: rpick(rnd, [0, 1, 2, 3, null, '2', -0]) } : {},
            insiderSupplySell: rnd() < 0.8 ? { level: rpick(rnd, [0, 1, 2, 3, null, NaN]) } : {},
        };
    }
    return snap;
}
function randomFp(rnd) {
    const snap = {};
    if (rnd() < 0.85) snap.blocked = rpick(rnd, RAND_FP_BLOCKED);
    if (rnd() < 0.85) snap.reason = rpick(rnd, ['fam_holding_thin', null, '', 'x', undefined, 0, 7]);
    return snap;
}

function buildRandomT4h(id, seed, steps) {
    const ops = [];
    const tokens = ['0xr1', '0xr2', '0xr3'];
    for (const t of tokens) reg(ops, t, { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    const rnd = mulberry32(seed);
    let buildCount = 0;
    for (let step = 0; step < steps; step++) {
        const token = rpick(rnd, tokens);
        const action = Math.floor(rnd() * 7);
        const now = T0 + 1000 + step * 1000;
        if (action === 0) {
            call(ops, 'setNarrativeFactors', { token, snapshot: randomNarrative(rnd) }, `r${step}_setNar`);
        } else if (action === 1) {
            call(ops, 'setAccountHealthFactors', { token, snapshot: { state: rpick(rnd, RAND_STATE) } }, `r${step}_setAh`);
        } else if (action === 2) {
            call(ops, 'setCheatFactors', { token, snapshot: randomCheat(rnd) }, `r${step}_setCheat`);
        } else if (action === 3) {
            call(ops, 'setFactorPreBuyFactors', { token, snapshot: randomFp(rnd) }, `r${step}_setFp`);
        } else if (action === 4) {
            const which = Math.floor(rnd() * 4);
            const kinds = [
                ['clearNarrativeFactors', `r${step}_clearNar`],
                ['clearAccountHealthFactors', `r${step}_clearAh`],
                ['clearCheatFactors', `r${step}_clearCheat`],
                ['clearFactorPreBuyFactors', `r${step}_clearFp`],
            ];
            call(ops, kinds[which][0], { token }, kinds[which][1]);
        } else if (action === 5) {
            const which = Math.floor(rnd() * 4);
            const kinds = [
                ['getNarrativeFactors', `r${step}_getNar`],
                ['getAccountHealthFactors', `r${step}_getAh`],
                ['getCheatFactors', `r${step}_getCheat`],
                ['getFactorPreBuyFactors', `r${step}_getFp`],
            ];
            call(ops, kinds[which][0], { token }, kinds[which][1]);
        }
        if (action === 6 || step % 2 === 0) {
            call(ops, 'buildFactorMap', { token, now }, `r${step}_build`);
            buildCount++;
        }
    }
    return mkDef(id, {
        scope: 'independent',
        requires: ['T4a', 'T4c'],
        seed,
        description: `确定性 PRNG(seed=${seed}) 注入快照 + build 交错（${steps} 步）：narrative/accountHealth/cheat(16 档位+34 锚+codeLevels)/FP 随机边界值（0/-0/NaN/Infinity/-Infinity/字符串/boolean/null/undefined/缺字段）+ clear/get + build；覆盖多 token；排除非规范对象字段与原型 quirk（jsOnly 不进入随机）`,
        ops,
        notes: '固定种子 mulberry32（无 Math.random / 无墙钟）：同输入两次重放字节一致；均无 tick → currentVsLaunchPct=null（bp 由 cheat anchors 7 输入 + vsLaunch null 计算）。',
    });
}

function buildRandom001() { return buildRandomT4h('fa-t4h-random-001', 241001, 32); }
function buildRandom002() { return buildRandomT4h('fa-t4h-random-002', 241002, 32); }

function checkRandomT4h(fx) {
    const ops = decode(fx.ops);
    const buildOps = ops.filter((o) => o.op === 'buildFactorMap');
    if (buildOps.length < 10) throw new Error(`${fx.fixtureId}: build 检查点过少 ${buildOps.length}`);
    for (const op of buildOps) {
        const v = dec(fx, op.expectId);
        assertHasProjectionKeys(v, fx, `${fx.fixtureId}.${op.expectId}`);
    }
    const setTouch = new Set(ops.filter((o) => /^set/.test(o.op)).map((o) => o.op));
    for (const k of ['setNarrativeFactors', 'setAccountHealthFactors', 'setCheatFactors', 'setFactorPreBuyFactors']) {
        if (!setTouch.has(k)) throw new Error(`${fx.fixtureId}: 随机未覆盖 ${k}`);
    }
}


// ───────────────────────── 12. fa-t4h-keys-001 ─────────────────────────

function buildKeys001() {
    const ops = [];
    call(ops, 'getFactorKeys', {}, 'keysEmpty');
    return mkDef('fa-t4h-keys-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: '空实例 getFactorKeys()（preFilter=null / feed off）：oracle 记录 JS 全量 490 / sha 07d95b…；断言含 T4h 67 键并返回 sorted T4h 67 Set（slice 投影）',
        ops,
        notes: 'T4h getFactorKeys 用例限空实例（spec §7.2）；不硬断言其它切片并集键数。',
    });
}

function checkKeys001(fx) {
    const s = dec(fx, 'keysEmpty');
    assertEq(s instanceof Set, true, 'keysEmpty Set');
    assertEq(s.size, 67, 'keysEmpty size');
    for (const k of T4H_KEYS) assertEq(s.has(k), true, `keysEmpty has ${k}`);
    assertDeepEq([...s].sort(), [...T4H_KEYS].sort(), 'keysEmpty == T4H_KEYS sorted');
    checkOracle(fx, 1);
}

// ───────────────────────── 13. fa-t4h-prefilter-001 ─────────────────────────

function buildPrefilter001() {
    const ops = [];
    // Phase independent（scope both 的 independent 段；ops 位于最前）
    reg(ops, '0xpf', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 1, maxAgeMinutes: 10 }] }, 'pfSetRet');
    call(ops, 'getPreFilter', {}, 'pfGetRanges');
    call(ops, 'buildFactorMap', { token: '0xpf', now: T0 + 3600000 }, 'pfOut');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkipped1');
    call(ops, 'shouldSkipTickBuild', { token: '0xpf', now: T0 + 3600000 }, 'pfShouldSkipOut');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkipped2');
    patch(ops, '0xpf', patchPriceState(8));
    call(ops, 'buildFactorMap', { token: '0xpf', now: T0 + 300000 }, 'pfIn');
    call(ops, 'getPreFilterSkipped', {}, 'pfSkipped3');
    call(ops, 'setPreFilter', { ranges: null }, 'pfClearRet');
    call(ops, 'getPreFilter', {}, 'pfGetCleared');
    call(ops, 'buildFactorMap', { token: '0xpf', now: T0 + 3600000 }, 'pfNoFilterOut');

    // Phase integration（锚在册 + 出窗 build null 不推进 min；入窗 build 推进 min）
    reg(ops, '0xpfa', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setPreFilter', { ranges: [{ minAgeMinutes: 1, maxAgeMinutes: 10 }] });
    patch(ops, '0xpfa', patchPriceState(8));
    call(ops, 'markCheatGateEvaluated', { token: '0xpfa', vsLaunchPct: 60 }, 'pfAMark');
    call(ops, 'buildFactorMap', { token: '0xpfa', now: T0 + 3600000 }, 'pfAOut');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xpfa' }, 'pfAAnchor1');
    call(ops, 'getPreFilterSkipped', {}, 'pfASkipped');
    call(ops, 'buildFactorMap', { token: '0xpfa', now: T0 + 300000 }, 'pfAIn');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xpfa' }, 'pfAAnchor2');

    return mkDef('fa-t4h-prefilter-001', {
        scope: 'both',
        requires: ['T4a', 'T4b', 'T4c'],
        dependsOn: ['M1-T4c'],
        description: 'preFilter 出窗：未持仓出窗 buildFactorMap 返回 null 并计 preFilterSkipped / shouldSkipTickBuild 同判并计数；入窗 build 正常 67 键；setPreFilter(null) 清除；集成段：锚在册时出窗 build null 不推进 anchor.minVsLaunch（保持 60），入窗 build 推进 min→8',
        ops,
        segmentExpectIds: {
            independent: ['pfSetRet', 'pfGetRanges', 'pfOut', 'pfSkipped1', 'pfShouldSkipOut', 'pfSkipped2', 'pfIn', 'pfSkipped3', 'pfClearRet', 'pfGetCleared', 'pfNoFilterOut'],
            integration: ['pfAMark', 'pfAOut', 'pfAAnchor1', 'pfASkipped', 'pfAIn', 'pfAAnchor2'],
        },
        notes: 'scope both：independent 段（preFilter 跳过/计数/清除，无锚）在前，integration 段（T4b 锚 API + T4c currentVsLaunchPct 耦合：出窗返回 null 不投影不推进锚；入窗推进 min）在后；Phase1 截断于最后一个 independent expect op（pfNoFilterOut），后续 ops 仅集成段使用。',
    });
}

function checkPrefilter001(fx) {
    assertEq(dec(fx, 'pfSetRet'), undefined, 'pfSetRet');
    assertDeepEq(dec(fx, 'pfGetRanges'), [{ minAgeMinutes: 1, maxAgeMinutes: 10 }], 'pfGetRanges');
    assertEq(dec(fx, 'pfOut'), null, 'pfOut');
    assertEq(dec(fx, 'pfSkipped1'), 1, 'pfSkipped1');
    assertEq(dec(fx, 'pfShouldSkipOut'), true, 'pfShouldSkipOut');
    assertEq(dec(fx, 'pfSkipped2'), 2, 'pfSkipped2');
    const inw = dec(fx, 'pfIn');
    assertHasProjectionKeys(inw, fx, 'pfIn');
    assertEq(inw.narrativeRating, null, 'pfIn.rating');
    assertEq(inw.cheatGrade, null, 'pfIn.grade');
    assertEq(inw.issuerAccountState, null, 'pfIn.issuer');
    assertEq(dec(fx, 'pfSkipped3'), 2, 'pfSkipped3');
    assertEq(dec(fx, 'pfClearRet'), undefined, 'pfClearRet');
    assertEq(dec(fx, 'pfGetCleared'), null, 'pfGetCleared');
    const nfo = dec(fx, 'pfNoFilterOut');
    assertHasProjectionKeys(nfo, fx, 'pfNoFilterOut');
    // integration
    assertEq(dec(fx, 'pfAMark'), true, 'pfAMark');
    assertEq(dec(fx, 'pfAOut'), null, 'pfAOut');
    assertDeepEq(dec(fx, 'pfAAnchor1'), { minVsLaunch: 60 }, 'pfAAnchor1 (out-of-window not advance)');
    assertEq(dec(fx, 'pfASkipped'), 3, 'pfASkipped (累计 pfOut+shouldSkip+pfAOut)');
    const ain = dec(fx, 'pfAIn');
    assertHasProjectionKeys(ain, fx, 'pfAIn');
    assertDeepEq(dec(fx, 'pfAAnchor2'), { minVsLaunch: 8 }, 'pfAAnchor2 (in-window advance)');
}


// ───────────────────────── 11. fa-t4h-neededkeys-001 ─────────────────────────

function buildNeededKeys001() {
    const ops = [];
    reg(ops, '0xnk', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setNarrativeFactors', { token: '0xnk', snapshot: { rating: 2, rounds: 1, completedAt: T0, category: 'nk' } });
    call(ops, 'setAccountHealthFactors', { token: '0xnk', snapshot: { state: 'active' } });
    call(ops, 'setCheatFactors', { token: '0xnk', snapshot: {
        grade: 'unhealthy', unhealthyGrades: 1,
        levels: { washPair: 2 },
        anchors: { posHolderCount: 23, top1HoldCircPct: 53.4, top1Top2HoldCircPct: 76.1, top3HoldCircPct: 78.5 },
    } });
    call(ops, 'setFactorPreBuyFactors', { token: '0xnk', snapshot: { blocked: 1, reason: 'nk_fp' } });

    call(ops, 'buildFactorMap', { token: '0xnk', now: T0 + 1000 }, 'nkFullBefore');
    call(ops, 'buildTriggerFactorMap', { token: '0xnk', now: T0 + 1000, neededKeys: ['cheatGrade'] }, 'nkNeededBefore');
    call(ops, 'buildTriggerFactorMap', { token: '0xnk', now: T0 + 1000, neededKeys: null }, 'nkTriggerNull');

    pt(ops, '0xnk', { price: FM, ts: T0 + 1100, blk: 100, tx: '0xnk_t1' });
    pt(ops, '0xnk', { price: FM * 1.6, ts: T0 + 2000, blk: 101, tx: '0xnk_t2' });
    call(ops, 'buildFactorMap', { token: '0xnk', now: T0 + 2100 }, 'nkFullAfter');
    call(ops, 'buildTriggerFactorMap', { token: '0xnk', now: T0 + 2100, neededKeys: ['cheatGrade'] }, 'nkNeededAfter');

    call(ops, 'markCheatGateEvaluated', { token: '0xnk', vsLaunchPct: 60 }, 'nkMark');
    call(ops, 'buildTriggerFactorMap', { token: '0xnk', now: T0 + 2200, neededKeys: ['age'], expectKeys: ['age'] }, 'nkSubsetAge60');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xnk' }, 'nkAnchorAfterSubset60');

    pt(ops, '0xnk', { price: FM * 1.08, ts: T0 + 3000, blk: 102, tx: '0xnk_t3' });
    call(ops, 'buildTriggerFactorMap', { token: '0xnk', now: T0 + 3100, neededKeys: ['age'], expectKeys: ['age'] }, 'nkSubsetAge8');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xnk' }, 'nkAnchorAfterSubset8');
    call(ops, 'buildFactorMap', { token: '0xnk', now: T0 + 3100 }, 'nkFullAfterLow');

    return mkDef('fa-t4h-neededkeys-001', {
        scope: 'integration',
        requires: ['T4a', 'T4b', 'T4c', 'T4i'],
        dependsOn: ['M1-T4c', 'M1-T4i'],
        description: 'neededKeys 完整路径 vs 子集路径（T4i 联调）：buildTriggerFactorMap([cheatGrade]) / (null) 完整路径 67 键全在且与 buildFactorMap 逐键相同（注入后/加 tick 后）；未持仓 subset [age] 返回恰 [age] 无 T4h 键；锚在册时 subset 路径仍推进 min（getCheatGatePriceAnchor 60→8），随后 full build bpHolder=2（vsLaunch=8 price_exempt）',
        ops,
        notes: 'integrationKeys=[]（仅 67 键投影，避免子集路径无 priceBackToAlmostLaunch 的键集歧义；spec §7.4）。T4i 负责子集快路径实现；本 fixture 验收 T4h 完整路径 67 键不被 neededKeys 裁剪 + 子集路径锚推进副作用（§4.8/#7）。subset op 用 expectKeys=["age"] 精确投影。',
    });
}

function checkNeededKeys001(fx) {
    const fullBefore = dec(fx, 'nkFullBefore');
    assertHasProjectionKeys(fullBefore, fx, 'nkFullBefore');
    assertEq(fullBefore.narrativeRating, 2, 'nkFullBefore.rating');
    assertEq(fullBefore.issuerAccountState, 'active', 'nkFullBefore.issuer');
    assertEq(fullBefore.cheatGrade, 1, 'nkFullBefore.grade');
    assertEq(fullBefore.cheatWashPair, 2, 'nkFullBefore.washPair');
    assertEq(fullBefore.factorPreBuyBlocked, 1, 'nkFullBefore.fpBlocked');
    assertEq(fullBefore.factorPreBuyReason, 'nk_fp', 'nkFullBefore.fpReason');
    assertEq(fullBefore.bpHolderConcentration, 3, 'nkFullBefore.bp');
    const neededBefore = dec(fx, 'nkNeededBefore');
    assertDeepEq(neededBefore, fullBefore, 'nkNeededBefore == nkFullBefore');
    const trigNull = dec(fx, 'nkTriggerNull');
    assertDeepEq(trigNull, fullBefore, 'nkTriggerNull == nkFullBefore');

    const fullAfter = dec(fx, 'nkFullAfter');
    assertHasProjectionKeys(fullAfter, fx, 'nkFullAfter');
    assertEq(fullAfter.cheatGrade, 1, 'nkFullAfter.grade');
    assertEq(fullAfter.bpHolderConcentration, 3, 'nkFullAfter.bp (vsLaunch=60)');
    const neededAfter = dec(fx, 'nkNeededAfter');
    assertDeepEq(neededAfter, fullAfter, 'nkNeededAfter == nkFullAfter');

    assertEq(dec(fx, 'nkMark'), true, 'nkMark');
    const sub60 = dec(fx, 'nkSubsetAge60');
    assertDeepEq(Object.keys(sub60), ['age'], 'nkSubsetAge60 keys');
    assertEq(typeof sub60.age, 'number', 'nkSubsetAge60.age');
    assertDeepEq(dec(fx, 'nkAnchorAfterSubset60'), { minVsLaunch: 60 }, 'nkAnchorAfterSubset60');
    const sub8 = dec(fx, 'nkSubsetAge8');
    assertDeepEq(Object.keys(sub8), ['age'], 'nkSubsetAge8 keys');
    assertEq(typeof sub8.age, 'number', 'nkSubsetAge8.age');
    assertDeepEq(dec(fx, 'nkAnchorAfterSubset8'), { minVsLaunch: 8 }, 'nkAnchorAfterSubset8 (subset 推进 min)');
    const low = dec(fx, 'nkFullAfterLow');
    assertHasProjectionKeys(low, fx, 'nkFullAfterLow');
    assertEq(low.bpHolderConcentration, 2, 'nkFullAfterLow.bp price_exempt at vsLaunch=8');
    assertEq(low.cheatGrade, 1, 'nkFullAfterLow.grade');
}


// ───────────────────────── 10. fa-t4h-shared-lifecycle-001 ─────────────────────────

function buildSharedLifecycle001() {
    const ops = [];
    // A. 四通道 clear 返回矩阵（fresh module：map null；set 后 map 空）
    const channels = [
        ['Nar', 'setNarrativeFactors', 'getNarrativeFactors', 'clearNarrativeFactors', { rating: 2 }],
        ['Ah', 'setAccountHealthFactors', 'getAccountHealthFactors', 'clearAccountHealthFactors', { state: 'active' }],
        ['Cheat', 'setCheatFactors', 'getCheatFactors', 'clearCheatFactors', { grade: 'healthy' }],
        ['Fp', 'setFactorPreBuyFactors', 'getFactorPreBuyFactors', 'clearFactorPreBuyFactors', { blocked: 1 }],
    ];
    for (const [key, setM, getM, clearM, snap] of channels) {
        call(ops, clearM, { token: '0xnone' }, `s${key}ClearNullMap`);
        call(ops, getM, { token: '0xnone' }, `s${key}GetNullMap`);
        call(ops, setM, { token: '', snapshot: snap }, `s${key}SetEmptyTok`);
        call(ops, setM, { token: '0xtmp', snapshot: snap }, `s${key}SetTmp`);
        call(ops, clearM, { token: '0xtmp' }, `s${key}ClearTmp`);
        call(ops, clearM, { token: '0xnone' }, `s${key}ClearUnknownEmptyMap`);
        call(ops, clearM, { token: '0xtmp' }, `s${key}ClearAgain`);
    }

    // B. newFa faB 共享模块级快照通道
    newFa(ops, 'faB', cfg(), T0);
    reg(ops, '0xsh', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    reg(ops, '0xsh', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' }, 'faB');

    call(ops, 'setNarrativeFactors', { token: '0xsh', snapshot: { rating: 2, rounds: 1, completedAt: T0, accountOnly: false, inFlight: false, category: 'shared' } }, 'sSetNarA');
    call(ops, 'getNarrativeFactors', { token: '0xsh' }, 'sGetNarB', 'faB');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildNarA');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildNarB', 'faB');
    call(ops, 'setAccountHealthFactors', { token: '0xsh', snapshot: { state: 'deleted' } }, 'sSetAhB', 'faB');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildAhA');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildAhB', 'faB');
    call(ops, 'setCheatFactors', { token: '0xsh', snapshot: { grade: 'cheat', blocked: true } }, 'sSetCheatA');
    call(ops, 'getCheatFactors', { token: '0xsh' }, 'sGetCheatB', 'faB');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildCheatA');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildCheatB', 'faB');
    call(ops, 'setCheatFactors', { token: '0xsh', snapshot: { grade: 'healthy' } }, 'sSetCheatOverwriteB', 'faB');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildCheatOverwriteA');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildCheatOverwriteB', 'faB');
    call(ops, 'setNarrativeFactors', { token: '0xsh', snapshot: { rating: 2, rounds: 1, completedAt: T0, category: 'old' } });
    call(ops, 'setNarrativeFactors', { token: '0xsh', snapshot: { rating: 3, rounds: 3, completedAt: T0 } }, 'sSetNarOverwriteB', 'faB');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildNarOverwrite');
    call(ops, 'setFactorPreBuyFactors', { token: '0xsh', snapshot: { blocked: 1, reason: 'a' } }, 'sSetFpB', 'faB');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildFpB');
    call(ops, 'setFactorPreBuyFactors', { token: '0xsh', snapshot: { blocked: 0, reason: null } }, 'sSetFpOverwriteB', 'faB');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 1000 }, 'sBuildFpOverwrite');

    // C. config 跨实例共享
    call(ops, 'getNarrativeFactorDefaults', {}, 'sDefaultsBefore');
    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: 5000 } }, 'sSetCfg');
    call(ops, 'setNarrativeFactors', { token: '0xsh', snapshot: { rating: 1, rounds: 1, completedAt: T0, accountOnly: true, inFlight: false } }, 'sSetNarCfg');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 4999 }, 'sCfgShared4999', 'faB');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 5000 }, 'sCfgShared5000', 'faB');
    call(ops, 'getNarrativeFactorDefaults', {}, 'sDefaultsAfter');
    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: 10000, maxAnalyses: 3, noCorpusIntervalMs: 10000, noCorpusMaxAnalyses: 10 } });

    // D. prune 不清 override（重新 register 后仍得旧值；无锚测试）
    reg(ops, '0xpr', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setNarrativeFactors', { token: '0xpr', snapshot: { rating: 3, rounds: 2, completedAt: T0 } });
    call(ops, 'setAccountHealthFactors', { token: '0xpr', snapshot: { state: 'active' } });
    call(ops, 'setCheatFactors', { token: '0xpr', snapshot: { grade: 'unhealthy', unhealthyGrades: 2 } });
    call(ops, 'setFactorPreBuyFactors', { token: '0xpr', snapshot: { blocked: 1, reason: 'fp' } });
    call(ops, 'buildFactorMap', { token: '0xpr', now: T0 + 4000 }, 'sPruneBefore');
    call(ops, 'pruneStaleTokens', { maxAgeMs: 1000, heldTokens: [], nowMs: T0 + 5000 }, 'sPruneCall');
    call(ops, 'getTokenState', { token: '0xpr', fields: ['tokenAddress', 'tickCount'] }, 'sPruneState');
    call(ops, 'buildFactorMap', { token: '0xpr', now: T0 + 6000 }, 'sPruneGoneBuild');
    reg(ops, '0xpr', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'buildFactorMap', { token: '0xpr', now: T0 + 7000 }, 'sPruneReReg');

    // E. resetShared（新模块；旧实例 stale 不再使用；须 newFa 新实例）
    call(ops, 'setCheatFactors', { token: '0xrs', snapshot: { grade: 'cheat', blocked: true } }, 'sRsSetCheat');
    call(ops, 'setNarrativeFactors', { token: '0xrs', snapshot: { rating: 2, rounds: 1, completedAt: T0 } }, 'sRsSetNar');
    ops.push({ op: 'resetShared' });
    newFa(ops, 'faR', cfg(), T0);
    reg(ops, '0xrs', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'buildFactorMap', { token: '0xrs', now: T0 + 1000 }, 'sRsAfterReset');
    call(ops, 'clearCheatFactors', { token: '0xrs' }, 'sRsClearAfterReset');

    return mkDef('fa-t4h-shared-lifecycle-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: '跨实例共享与生命周期：newFa faB 共用模块级四通道（set 可见于两实例/build 同值）；整包替换（cheat/narrative/FP）；getter truthy 过滤；四通道 clear 返回矩阵（null map vs empty map）；pruneStaleTokens 后 build null、re-register 保留 narrative/accountHealth/cheat/FP override；setNarrativeFactorConfig 跨实例共享；resetShared + newFa 新实例回到默认（旧实例 stale 拒绝复用）',
        ops,
        notes: '不含 gmgnEntry（归 T4d）与锚测试（锚生命周期见 fa-t4h-cheat-anchor-001）。resetShared 沿用 T4a/T4g reload 语义；T4h harness 额外 epoch 隔离（reset 后旧实例引用即 throw，需 newFa），等价 Rust reset_for_test + 新实例默认态；本 fixture reset 后只用 faR。getter 返回活引用/外部 mutation 影响 build 属 spec OPEN-Q5（Rust 按值拥有；不设 mutable op，不录制引用 identity），本 fixture 只锁 getter truthy 过滤与值相等。',
    });
}

function checkSharedLifecycle001(fx) {
    for (const key of ['Nar', 'Ah', 'Cheat', 'Fp']) {
        assertEq(dec(fx, `s${key}ClearNullMap`), false, `s${key}ClearNullMap`);
        assertEq(dec(fx, `s${key}GetNullMap`), null, `s${key}GetNullMap`);
        assertEq(dec(fx, `s${key}SetEmptyTok`), false, `s${key}SetEmptyTok`);
        assertEq(dec(fx, `s${key}SetTmp`), true, `s${key}SetTmp`);
        assertEq(dec(fx, `s${key}ClearTmp`), true, `s${key}ClearTmp`);
        assertEq(dec(fx, `s${key}ClearUnknownEmptyMap`), false, `s${key}ClearUnknownEmptyMap`);
        assertEq(dec(fx, `s${key}ClearAgain`), false, `s${key}ClearAgain`);
    }
    assertEq(dec(fx, 'sSetNarA'), true, 'sSetNarA');
    assertDeepEq(dec(fx, 'sGetNarB'), { rating: 2, rounds: 1, completedAt: T0, accountOnly: false, inFlight: false, category: 'shared' }, 'sGetNarB');
    const na = dec(fx, 'sBuildNarA');
    const nb = dec(fx, 'sBuildNarB');
    assertHasProjectionKeys(na, fx, 'sBuildNarA');
    assertDeepEq(nb, na, 'sBuildNarB == A');
    assertEq(na.narrativeRating, 2, 'sBuildNarA.rating');
    assertEq(na.narrativeCategory, 'shared', 'sBuildNarA.category');
    assertEq(dec(fx, 'sSetAhB'), true, 'sSetAhB');
    assertEq(dec(fx, 'sBuildAhA').issuerAccountState, 'deleted', 'sBuildAhA.state');
    assertEq(dec(fx, 'sBuildAhB').issuerAccountState, 'deleted', 'sBuildAhB.state');
    assertEq(dec(fx, 'sSetCheatA'), true, 'sSetCheatA');
    assertDeepEq(dec(fx, 'sGetCheatB'), { grade: 'cheat', blocked: true }, 'sGetCheatB');
    for (const id of ['sBuildCheatA', 'sBuildCheatB']) {
        const v = dec(fx, id);
        assertEq(v.cheatGrade, 2, `${id}.grade`);
        assertEq(v.cheatBlocked, 1, `${id}.blocked`);
    }
    assertEq(dec(fx, 'sSetCheatOverwriteB'), true, 'sSetCheatOverwriteB');
    for (const id of ['sBuildCheatOverwriteA', 'sBuildCheatOverwriteB']) {
        const v = dec(fx, id);
        assertEq(v.cheatGrade, 0, `${id}.grade`);
        assertEq(v.cheatBlocked, 0, `${id}.blocked`);
        assertEq(v.cheatUnhealthyGrades, 0, `${id}.unh`);
    }
    const now = dec(fx, 'sBuildNarOverwrite');
    assertEq(now.narrativeRating, 3, 'sBuildNarOverwrite.rating');
    assertEq(now.narrativeRounds, 3, 'sBuildNarOverwrite.rounds');
    assertEq(now.narrativeCategory, null, 'sBuildNarOverwrite.category');
    const fb = dec(fx, 'sBuildFpB');
    assertEq(fb.factorPreBuyBlocked, 1, 'sBuildFpB.blocked');
    assertEq(fb.factorPreBuyReason, 'a', 'sBuildFpB.reason');
    const fo = dec(fx, 'sBuildFpOverwrite');
    assertEq(fo.factorPreBuyBlocked, 0, 'sBuildFpOverwrite.blocked');
    assertEq(fo.factorPreBuyReason, null, 'sBuildFpOverwrite.reason');
    const defs = { intervalMs: 10000, maxAnalyses: 3, noCorpusIntervalMs: 10000, noCorpusMaxAnalyses: 10 };
    assertDeepEq(dec(fx, 'sDefaultsBefore'), defs, 'sDefaultsBefore');
    assertDeepEq(dec(fx, 'sDefaultsAfter'), defs, 'sDefaultsAfter');
    assertEq(dec(fx, 'sSetCfg'), undefined, 'sSetCfg');
    assertEq(dec(fx, 'sCfgShared4999').narrativeRetryDue, 0, 'sCfgShared4999');
    assertEq(dec(fx, 'sCfgShared5000').narrativeRetryDue, 1, 'sCfgShared5000');

    const pb = dec(fx, 'sPruneBefore');
    assertEq(pb.narrativeRating, 3, 'sPruneBefore.rating');
    assertEq(pb.issuerAccountState, 'active', 'sPruneBefore.issuer');
    assertEq(pb.cheatGrade, 1, 'sPruneBefore.cheat');
    assertEq(pb.factorPreBuyBlocked, 1, 'sPruneBefore.fp');
    assertEq(dec(fx, 'sPruneCall'), 2, 'sPruneCall (0xsh + 0xpr 均超过 maxAgeMs)');
    assertEq(dec(fx, 'sPruneState'), null, 'sPruneState');
    assertEq(dec(fx, 'sPruneGoneBuild'), null, 'sPruneGoneBuild');
    const pr = dec(fx, 'sPruneReReg');
    assertHasProjectionKeys(pr, fx, 'sPruneReReg');
    assertEq(pr.narrativeRating, 3, 'sPruneReReg.rating');
    assertEq(pr.narrativeRounds, 2, 'sPruneReReg.rounds');
    assertEq(pr.issuerAccountState, 'active', 'sPruneReReg.issuer');
    assertEq(pr.cheatGrade, 1, 'sPruneReReg.cheat');
    assertEq(pr.cheatUnhealthyGrades, 2, 'sPruneReReg.unh');
    assertEq(pr.factorPreBuyBlocked, 1, 'sPruneReReg.fpBlocked');
    assertEq(pr.factorPreBuyReason, 'fp', 'sPruneReReg.fpReason');

    assertEq(dec(fx, 'sRsSetCheat'), true, 'sRsSetCheat');
    assertEq(dec(fx, 'sRsSetNar'), true, 'sRsSetNar');
    const rs = dec(fx, 'sRsAfterReset');
    assertHasProjectionKeys(rs, fx, 'sRsAfterReset');
    assertEq(rs.cheatGrade, null, 'sRsAfterReset.grade');
    assertEq(rs.cheatBlocked, 0, 'sRsAfterReset.blocked');
    assertEq(rs.narrativeRating, null, 'sRsAfterReset.rating');
    assertEq(rs.narrativeRounds, 0, 'sRsAfterReset.rounds');
    assertEq(dec(fx, 'sRsClearAfterReset'), false, 'sRsClearAfterReset');
}


// ───────────────────────── 9. fa-t4h-malformed-001 ─────────────────────────

const MALFORMED_FALSY = Object.freeze([
    ['Null', null],
    ['False', false],
    ['Zero', 0],
    ['EmptyStr', ''],
    ['NaN', NaN],
]);
const MALFORMED_CHANNELS = Object.freeze([
    { key: 'Nar', set: 'setNarrativeFactors', get: 'getNarrativeFactors', clear: 'clearNarrativeFactors', buildVals: ['Null', 'False', 'Zero', 'EmptyStr', 'NaN'] },
    { key: 'Ah', set: 'setAccountHealthFactors', get: 'getAccountHealthFactors', clear: 'clearAccountHealthFactors', buildVals: ['Null', 'NaN'] },
    { key: 'Cheat', set: 'setCheatFactors', get: 'getCheatFactors', clear: 'clearCheatFactors', buildVals: ['Null', 'NaN'] },
    { key: 'Fp', set: 'setFactorPreBuyFactors', get: 'getFactorPreBuyFactors', clear: 'clearFactorPreBuyFactors', buildVals: ['Null', 'NaN'] },
]);

function buildMalformed001() {
    const ops = [];
    reg(ops, '0xmal', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });

    // A. 整体 falsy snapshot × 四通道（set true / get null / build 默认 / clear true）
    for (const ch of MALFORMED_CHANNELS) {
        const buildSet = new Set(ch.buildVals);
        for (const [vname, val] of MALFORMED_FALSY) {
            call(ops, ch.set, { token: '0xmal', snapshot: val }, `g${ch.key}Set${vname}`);
            call(ops, ch.get, { token: '0xmal' }, `g${ch.key}Get${vname}`);
            if (buildSet.has(vname)) {
                call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, `g${ch.key}Build${vname}`);
            }
            call(ops, ch.clear, { token: '0xmal' }, `g${ch.key}Clear${vname}`);
        }
    }

    // B. 整体 truthy 非对象（'str'）
    call(ops, 'setNarrativeFactors', { token: '0xmal', snapshot: 'str' }, 'gNarSetStr');
    call(ops, 'getNarrativeFactors', { token: '0xmal' }, 'gNarGetStr');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gNarBuildStr');
    call(ops, 'clearNarrativeFactors', { token: '0xmal' });
    call(ops, 'setAccountHealthFactors', { token: '0xmal', snapshot: 'str' }, 'gAhSetStr');
    call(ops, 'getAccountHealthFactors', { token: '0xmal' }, 'gAhGetStr');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gAhBuildStr');
    call(ops, 'clearAccountHealthFactors', { token: '0xmal' });
    call(ops, 'setCheatFactors', { token: '0xmal', snapshot: 'str' }, 'gCheatSetStr');
    call(ops, 'getCheatFactors', { token: '0xmal' }, 'gCheatGetStr');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gCheatBuildStr');
    call(ops, 'clearCheatFactors', { token: '0xmal' });
    call(ops, 'setFactorPreBuyFactors', { token: '0xmal', snapshot: 'str' }, 'gFpSetStr');
    call(ops, 'getFactorPreBuyFactors', { token: '0xmal' }, 'gFpGetStr');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gFpBuildStr');
    call(ops, 'clearFactorPreBuyFactors', { token: '0xmal' });

    // C. $jsUndefined 字段
    call(ops, 'setNarrativeFactors', { token: '0xmal', snapshot: {
        rating: undefined, rounds: undefined, completedAt: undefined, accountOnly: undefined,
        corpusEmpty: undefined, inFlight: undefined, category: undefined, superIp: undefined,
        recognizedEntitySlogan: undefined,
    } }, 'gNarSetAllUndef');
    call(ops, 'getNarrativeFactors', { token: '0xmal' }, 'gNarGetAllUndef');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gNarBuildAllUndef');
    call(ops, 'clearNarrativeFactors', { token: '0xmal' });

    call(ops, 'setAccountHealthFactors', { token: '0xmal', snapshot: { state: undefined } }, 'gAhSetStateUndef');
    call(ops, 'getAccountHealthFactors', { token: '0xmal' }, 'gAhGetStateUndef');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gAhBuildStateUndef');
    call(ops, 'clearAccountHealthFactors', { token: '0xmal' });

    call(ops, 'setFactorPreBuyFactors', { token: '0xmal', snapshot: { blocked: undefined, reason: undefined } }, 'gFpSetUndef');
    call(ops, 'getFactorPreBuyFactors', { token: '0xmal' }, 'gFpGetUndef');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gFpBuildUndef');
    call(ops, 'clearFactorPreBuyFactors', { token: '0xmal' });

    call(ops, 'setCheatFactors', { token: '0xmal', snapshot: {
        grade: undefined, unhealthyGrades: undefined, blocked: undefined, strongbackerLike: undefined,
        levels: { equalAmountSplit: undefined }, anchors: { top1HoldSupplyPct: undefined },
        codeLevels: { washPair: { level: undefined } },
    } }, 'gCheatSetUndef');
    call(ops, 'getCheatFactors', { token: '0xmal' }, 'gCheatGetUndef');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gCheatBuildUndef');
    call(ops, 'clearCheatFactors', { token: '0xmal' });

    // D. levels/anchors 非对象 truthy
    call(ops, 'setCheatFactors', { token: '0xmal', snapshot: { levels: 1, anchors: 'x' } }, 'gCheatSetShapes');
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 1000 }, 'gCheatBuildShapes');
    call(ops, 'clearCheatFactors', { token: '0xmal' });

    // E. rounds null/''/false + completedAt NaN/Inf/字符串（§5.8 汇总表）
    call(ops, 'setNarrativeFactors', { token: '0xmal', snapshot: { rating: 1, rounds: null, completedAt: T0, accountOnly: true } });
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 10000 }, 'gRoundsNull');
    call(ops, 'setNarrativeFactors', { token: '0xmal', snapshot: { rating: 1, rounds: '', completedAt: T0, accountOnly: true } });
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 10000 }, 'gRoundsStrEmpty');
    call(ops, 'setNarrativeFactors', { token: '0xmal', snapshot: { rating: 1, rounds: false, completedAt: T0, accountOnly: true } });
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 10000 }, 'gRoundsFalse');
    call(ops, 'setNarrativeFactors', { token: '0xmal', snapshot: { rating: 1, rounds: 1, completedAt: NaN, accountOnly: true } });
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 50000 }, 'gCompletedNaN');
    call(ops, 'setNarrativeFactors', { token: '0xmal', snapshot: { rating: 1, rounds: 1, completedAt: Infinity, accountOnly: true } });
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 50000 }, 'gCompletedInf');
    call(ops, 'setNarrativeFactors', { token: '0xmal', snapshot: { rating: 1, rounds: 1, completedAt: '1700000000000', accountOnly: true } });
    call(ops, 'buildFactorMap', { token: '0xmal', now: T0 + 50000 }, 'gCompletedStr');
    call(ops, 'clearNarrativeFactors', { token: '0xmal' });

    // F. jsOnly：非规范对象/数组字段值（spec OPEN-Q6；隔离 token 0xmalObj，全部 op jsOnly=true）
    reg(ops, '0xmalObj', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setCheatFactors', { token: '0xmalObj', snapshot: {
        levels: { washPair: { a: 1 } },
        anchors: { top1HoldSupplyPct: [1, 2] },
        codeLevels: { washPair: { level: { x: 1 } } },
    }, jsOnly: true });
    call(ops, 'buildFactorMap', { token: '0xmalObj', now: T0 + 1000, jsOnly: true }, 'gJsBuildCheatObj');
    call(ops, 'setNarrativeFactors', { token: '0xmalObj', snapshot: { rating: 2, rounds: 1, category: { k: 1 }, superIp: { z: 0 } }, jsOnly: true });
    call(ops, 'buildFactorMap', { token: '0xmalObj', now: T0 + 1000, jsOnly: true }, 'gJsBuildNarObj');
    call(ops, 'setAccountHealthFactors', { token: '0xmalObj', snapshot: { state: { s: 'active' } }, jsOnly: true });
    call(ops, 'buildFactorMap', { token: '0xmalObj', now: T0 + 1000, jsOnly: true }, 'gJsBuildAhObj');
    call(ops, 'setFactorPreBuyFactors', { token: '0xmalObj', snapshot: { blocked: { b: 1 }, reason: ['r'] }, jsOnly: true });
    call(ops, 'buildFactorMap', { token: '0xmalObj', now: T0 + 1000, jsOnly: true }, 'gJsBuildFpObj');

    return mkDef('fa-t4h-malformed-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: '畸形输入汇总（spec §5.8）：四通道整体 falsy snapshot（null/false/0/空串/NaN：set true/get null/build 默认/clear true）；整体 truthy 非对象 str（各通道默认/undefined）；$jsUndefined 字段（全字段 undefined→默认或 own-property undefined）；levels/anchors 非对象 truthy；rounds null/空串/false；completedAt NaN/Infinity/字符串；jsOnly 非规范对象/数组字段透传',
        ops,
        jsOnlyExpectIds: ['gJsBuildCheatObj', 'gJsBuildNarObj', 'gJsBuildAhObj', 'gJsBuildFpObj'],
        notes: 'own-property undefined 输出编码 $jsUndefined（不折 null/不删键）；整体 truthy 非对象快照字段读取 undefined。jsOnly 隔离 token 0xmalObj 全部 op 标 jsOnly=true（Rust 跳过整段）：非规范对象/数组字段值（levels.washPair={a:1}、anchors.top1HoldSupplyPct=[1,2]、codeLevels.washPair.level={x:1}、category/superIp object、issuer state object、FP blocked object/reason array）——JS 原样透传对象/数组（JSON 可表示），typed FactorValue 不扩 Json 变体，按 spec OPEN-Q6 记 jsOnly。',
    });
}

function checkMalformed001(fx) {
    // A. 整体 falsy
    for (const ch of MALFORMED_CHANNELS) {
        for (const [vname] of MALFORMED_FALSY) {
            assertEq(dec(fx, `g${ch.key}Set${vname}`), true, `g${ch.key}Set${vname}`);
            assertEq(dec(fx, `g${ch.key}Get${vname}`), null, `g${ch.key}Get${vname}`);
            assertEq(dec(fx, `g${ch.key}Clear${vname}`), true, `g${ch.key}Clear${vname}`);
        }
        for (const vname of ch.buildVals) {
            const v = dec(fx, `g${ch.key}Build${vname}`);
            assertHasProjectionKeys(v, fx, `g${ch.key}Build${vname}`);
            if (ch.key === 'Nar') {
                assertEq(v.narrativeRating, null, `gNarBuild${vname}.rating`);
                assertEq(v.narrativeRounds, 0, `gNarBuild${vname}.rounds`);
                assertEq(v.narrativeCategory, null, `gNarBuild${vname}.category`);
                assertEq(v.narrativeSuperIp, null, `gNarBuild${vname}.superIp`);
                assertEq(v.narrativeSuperIpSlogan, null, `gNarBuild${vname}.slogan`);
                assertEq(v.narrativeRetryDue, 0, `gNarBuild${vname}.retryDue`);
            } else if (ch.key === 'Ah') {
                assertEq(v.issuerAccountState, null, `gAhBuild${vname}.state`);
            } else if (ch.key === 'Cheat') {
                assertEq(v.cheatGrade, null, `gCheatBuild${vname}.grade`);
                assertEq(v.cheatUnhealthyGrades, 0, `gCheatBuild${vname}.unh`);
                assertEq(v.cheatBlocked, 0, `gCheatBuild${vname}.blocked`);
                assertEq(v.cheatStrongbackerLike, 0, `gCheatBuild${vname}.sb`);
                assertEq(v.preCheatResult, null, `gCheatBuild${vname}.pre`);
                assertEq(v.bpHolderConcentration, null, `gCheatBuild${vname}.bp`);
                for (const [k] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) assertEq(v[k], null, `gCheatBuild${vname}.${k}`);
                for (const [k] of Object.entries(CHEAT_ANCHOR_FIELD_MAP)) assertEq(v[k], null, `gCheatBuild${vname}.${k}`);
            } else if (ch.key === 'Fp') {
                assertEq(v.factorPreBuyBlocked, null, `gFpBuild${vname}.blocked`);
                assertEq(v.factorPreBuyReason, null, `gFpBuild${vname}.reason`);
            }
        }
    }

    // B. truthy non-object str
    assertEq(dec(fx, 'gNarSetStr'), true, 'gNarSetStr');
    assertEq(dec(fx, 'gNarGetStr'), 'str', 'gNarGetStr');
    const gns = dec(fx, 'gNarBuildStr');
    assertEq(gns.narrativeRating, null, 'gNarBuildStr.rating');
    assertEq(gns.narrativeRounds, 0, 'gNarBuildStr.rounds');
    assertEq(gns.narrativeCategory, null, 'gNarBuildStr.category');
    assertEq(gns.narrativeSuperIp, null, 'gNarBuildStr.superIp');
    assertEq(gns.narrativeSuperIpSlogan, null, 'gNarBuildStr.slogan');
    assertEq(gns.narrativeRetryDue, 0, 'gNarBuildStr.retryDue');
    assertEq(dec(fx, 'gAhSetStr'), true, 'gAhSetStr');
    assertEq(dec(fx, 'gAhGetStr'), 'str', 'gAhGetStr');
    const gas = dec(fx, 'gAhBuildStr');
    assertEq(Object.prototype.hasOwnProperty.call(gas, 'issuerAccountState'), true, 'gAhBuildStr own');
    assertEq(gas.issuerAccountState, undefined, 'gAhBuildStr.state');
    assertEq(dec(fx, 'gCheatSetStr'), true, 'gCheatSetStr');
    assertEq(dec(fx, 'gCheatGetStr'), 'str', 'gCheatGetStr');
    const gcs = dec(fx, 'gCheatBuildStr');
    assertEq(gcs.cheatGrade, null, 'gCheatBuildStr.grade');
    assertEq(gcs.cheatUnhealthyGrades, 0, 'gCheatBuildStr.unh');
    assertEq(gcs.cheatBlocked, 0, 'gCheatBuildStr.blocked');
    assertEq(gcs.cheatStrongbackerLike, 0, 'gCheatBuildStr.sb');
    assertEq(gcs.preCheatResult, null, 'gCheatBuildStr.pre');
    assertEq(gcs.bpHolderConcentration, null, 'gCheatBuildStr.bp');
    assertEq(dec(fx, 'gFpSetStr'), true, 'gFpSetStr');
    assertEq(dec(fx, 'gFpGetStr'), 'str', 'gFpGetStr');
    const gfs = dec(fx, 'gFpBuildStr');
    assertEq(Object.prototype.hasOwnProperty.call(gfs, 'factorPreBuyBlocked'), true, 'gFpBuildStr own blocked');
    assertEq(gfs.factorPreBuyBlocked, undefined, 'gFpBuildStr.blocked');
    assertEq(Object.prototype.hasOwnProperty.call(gfs, 'factorPreBuyReason'), true, 'gFpBuildStr own reason');
    assertEq(gfs.factorPreBuyReason, undefined, 'gFpBuildStr.reason');

    // C. $jsUndefined fields
    assertEq(dec(fx, 'gNarSetAllUndef'), true, 'gNarSetAllUndef');
    const gng = dec(fx, 'gNarGetAllUndef');
    for (const k of ['rating', 'rounds', 'completedAt', 'accountOnly', 'corpusEmpty', 'inFlight', 'category', 'superIp', 'recognizedEntitySlogan']) {
        assertEq(Object.prototype.hasOwnProperty.call(gng, k), true, `gNarGetAllUndef own ${k}`);
        assertEq(gng[k], undefined, `gNarGetAllUndef.${k}`);
    }
    const gnb = dec(fx, 'gNarBuildAllUndef');
    assertEq(gnb.narrativeRating, null, 'gNarBuildAllUndef.rating');
    assertEq(gnb.narrativeRounds, 0, 'gNarBuildAllUndef.rounds');
    assertEq(gnb.narrativeCategory, null, 'gNarBuildAllUndef.category');
    assertEq(gnb.narrativeSuperIp, null, 'gNarBuildAllUndef.superIp');
    assertEq(gnb.narrativeSuperIpSlogan, null, 'gNarBuildAllUndef.slogan');
    assertEq(gnb.narrativeRetryDue, 0, 'gNarBuildAllUndef.retryDue');
    assertEq(dec(fx, 'gAhSetStateUndef'), true, 'gAhSetStateUndef');
    const gag = dec(fx, 'gAhGetStateUndef');
    assertEq(Object.prototype.hasOwnProperty.call(gag, 'state'), true, 'gAhGetStateUndef own state');
    assertEq(gag.state, undefined, 'gAhGetStateUndef.state');
    const gab = dec(fx, 'gAhBuildStateUndef');
    assertEq(Object.prototype.hasOwnProperty.call(gab, 'issuerAccountState'), true, 'gAhBuildStateUndef own');
    assertEq(gab.issuerAccountState, undefined, 'gAhBuildStateUndef.state');
    assertEq(dec(fx, 'gFpSetUndef'), true, 'gFpSetUndef');
    const gfg = dec(fx, 'gFpGetUndef');
    assertEq(Object.prototype.hasOwnProperty.call(gfg, 'blocked'), true, 'gFpGetUndef own blocked');
    assertEq(gfg.blocked, undefined, 'gFpGetUndef.blocked');
    assertEq(Object.prototype.hasOwnProperty.call(gfg, 'reason'), true, 'gFpGetUndef own reason');
    assertEq(gfg.reason, undefined, 'gFpGetUndef.reason');
    const gfb = dec(fx, 'gFpBuildUndef');
    assertEq(Object.prototype.hasOwnProperty.call(gfb, 'factorPreBuyBlocked'), true, 'gFpBuildUndef own blocked');
    assertEq(gfb.factorPreBuyBlocked, undefined, 'gFpBuildUndef.blocked');
    assertEq(Object.prototype.hasOwnProperty.call(gfb, 'factorPreBuyReason'), true, 'gFpBuildUndef own reason');
    assertEq(gfb.factorPreBuyReason, undefined, 'gFpBuildUndef.reason');
    assertEq(dec(fx, 'gCheatSetUndef'), true, 'gCheatSetUndef');
    assertEq(dec(fx, 'gCheatGetUndef').grade, undefined, 'gCheatGetUndef.grade');
    const gcb = dec(fx, 'gCheatBuildUndef');
    assertEq(gcb.cheatGrade, null, 'gCheatBuildUndef.grade');
    assertEq(gcb.cheatUnhealthyGrades, 0, 'gCheatBuildUndef.unh');
    assertEq(gcb.cheatBlocked, 0, 'gCheatBuildUndef.blocked');
    assertEq(gcb.cheatStrongbackerLike, 0, 'gCheatBuildUndef.sb');
    assertEq(gcb.cheatEqualAmountSplit, null, 'gCheatBuildUndef.level');
    assertEq(gcb.cheatTop1HoldSupplyPct, null, 'gCheatBuildUndef.anchor');
    assertEq(gcb.cheatWashPairCodeLevel, null, 'gCheatBuildUndef.codeLevel');
    assertEq(gcb.bpHolderConcentration, null, 'gCheatBuildUndef.bp');

    // D. levels/anchors nonobject truthy
    assertEq(dec(fx, 'gCheatSetShapes'), true, 'gCheatSetShapes');
    const gsh = dec(fx, 'gCheatBuildShapes');
    for (const [k] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) assertEq(gsh[k], null, `gCheatBuildShapes.${k}`);
    for (const [k] of Object.entries(CHEAT_ANCHOR_FIELD_MAP)) assertEq(gsh[k], null, `gCheatBuildShapes.${k}`);
    assertEq(gsh.bpHolderConcentration, null, 'gCheatBuildShapes.bp');

    // E. rounds/completedAt malformed
    const rn = dec(fx, 'gRoundsNull');
    assertEq(rn.narrativeRounds, 0, 'gRoundsNull.rounds');
    assertEq(rn.narrativeRetryDue, 1, 'gRoundsNull.retryDue');
    const rs = dec(fx, 'gRoundsStrEmpty');
    assertEq(rs.narrativeRounds, '', 'gRoundsStrEmpty.rounds');
    assertEq(rs.narrativeRetryDue, 1, 'gRoundsStrEmpty.retryDue');
    const rf = dec(fx, 'gRoundsFalse');
    assertEq(rf.narrativeRounds, false, 'gRoundsFalse.rounds');
    assertEq(rf.narrativeRetryDue, 1, 'gRoundsFalse.retryDue');
    assertEq(dec(fx, 'gCompletedNaN').narrativeRetryDue, 0, 'gCompletedNaN.retryDue');
    assertEq(dec(fx, 'gCompletedInf').narrativeRetryDue, 0, 'gCompletedInf.retryDue');
    assertEq(dec(fx, 'gCompletedStr').narrativeRetryDue, 0, 'gCompletedStr.retryDue');

    // F. jsOnly JS 真值
    const jsc = dec(fx, 'gJsBuildCheatObj');
    assertDeepEq(jsc.cheatWashPair, { a: 1 }, 'gJsBuildCheatObj.washPair');
    assertDeepEq(jsc.cheatTop1HoldSupplyPct, [1, 2], 'gJsBuildCheatObj.top1HoldSupplyPct');
    assertDeepEq(jsc.cheatWashPairCodeLevel, { x: 1 }, 'gJsBuildCheatObj.washPairCodeLevel');
    assertEq(jsc.bpHolderConcentration, null, 'gJsBuildCheatObj.bp');
    const jsn = dec(fx, 'gJsBuildNarObj');
    assertEq(jsn.narrativeRating, 2, 'gJsBuildNarObj.rating');
    assertDeepEq(jsn.narrativeCategory, { k: 1 }, 'gJsBuildNarObj.category');
    assertDeepEq(jsn.narrativeSuperIp, { z: 0 }, 'gJsBuildNarObj.superIp');
    const jsa = dec(fx, 'gJsBuildAhObj');
    assertDeepEq(jsa.issuerAccountState, { s: 'active' }, 'gJsBuildAhObj.state');
    const jsf = dec(fx, 'gJsBuildFpObj');
    assertDeepEq(jsf.factorPreBuyBlocked, { b: 1 }, 'gJsBuildFpObj.blocked');
    assertDeepEq(jsf.factorPreBuyReason, ['r'], 'gJsBuildFpObj.reason');
}


// ───────────────────────── 8. fa-t4h-factorprebuy-001 ─────────────────────────

function buildFactorPreBuy001() {
    const ops = [];
    call(ops, 'clearFactorPreBuyFactors', { token: '0xnope' }, 'fClearNever');
    call(ops, 'getFactorPreBuyFactors', { token: '0xnope' }, 'fGetNever');
    call(ops, 'setFactorPreBuyFactors', { token: '', snapshot: { blocked: 1 } }, 'fSetEmptyTok');
    call(ops, 'getFactorPreBuyFactors', { token: '' }, 'fGetEmptyTok');
    call(ops, 'clearFactorPreBuyFactors', { token: '' }, 'fClearEmptyTok');

    reg(ops, '0xfp', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    const set = (snap, id) => call(ops, 'setFactorPreBuyFactors', { token: '0xfp', snapshot: snap }, id);
    const get = (id) => call(ops, 'getFactorPreBuyFactors', { token: '0xfp' }, id);
    const bld = (id) => call(ops, 'buildFactorMap', { token: '0xfp', now: T0 + 1000 }, id);

    set({ blocked: 1, reason: 'fam_holding_thin' }, 'fSetBlocked');
    get('fGetBlocked');
    bld('fBuildBlocked');
    set({ blocked: 0, reason: null }, 'fSetPass');
    get('fGetPass');
    bld('fBuildPass');
    set({}, 'fSetEmptyObj');
    get('fGetEmptyObj');
    bld('fBuildEmptyObj');
    set({ reason: 'x' }, 'fSetReasonOnly');
    bld('fBuildReasonOnly');
    set({ blocked: 1 }, 'fSetBlockedOnly');
    bld('fBuildBlockedOnly');
    set({ blocked: false, reason: '' }, 'fSetFalseEmpty');
    bld('fBuildFalseEmpty');
    set({ blocked: null, reason: undefined }, 'fSetNullUndef');
    bld('fBuildNullUndef');
    set('x', 'fSetNonObjStr');
    get('fGetNonObjStr');
    bld('fBuildNonObjStr');
    set(5, 'fSetNonObjNum');
    get('fGetNonObjNum');
    bld('fBuildNonObjNum');

    // 整体 falsy snapshot
    for (const [name, snap] of [['Null', null], ['False', false], ['Zero', 0], ['EmptyStr', ''], ['NaN', NaN]]) {
        set(snap, `fSet${name}Snap`);
        get(`fGet${name}Snap`);
        call(ops, 'clearFactorPreBuyFactors', { token: '0xfp' }, `fClear${name}Snap`);
    }
    set(null);
    bld('fBuildAfterFalsy');
    call(ops, 'clearFactorPreBuyFactors', { token: '0xfp' });

    // 与 cheat 通道独立（互不覆盖）
    call(ops, 'setCheatFactors', { token: '0xfp', snapshot: { grade: 'healthy', unhealthyGrades: 1 } }, 'fSetCheat1');
    set({ blocked: 1, reason: 'fp_code' }, 'fSetFp1');
    bld('fIndepBoth');
    call(ops, 'setCheatFactors', { token: '0xfp', snapshot: { grade: 'cheat', blocked: true } }, 'fSetCheat2');
    bld('fIndepCheatOverwrite');
    call(ops, 'clearCheatFactors', { token: '0xfp' }, 'fClearCheat');
    bld('fIndepCheatCleared');
    call(ops, 'setCheatFactors', { token: '0xfp', snapshot: { grade: 'healthy' } }, 'fSetCheat3');
    set({ blocked: 0, reason: null }, 'fSetFp2');
    bld('fIndepFpOverwrite');
    call(ops, 'clearFactorPreBuyFactors', { token: '0xfp' }, 'fClearFp');
    bld('fIndepFpCleared');

    // token 精确大小写
    reg(ops, '0xFPcase', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setFactorPreBuyFactors', { token: '0xfpcase', snapshot: { blocked: 1, reason: 'lower' } }, 'fCaseSetLower');
    call(ops, 'buildFactorMap', { token: '0xFPcase', now: T0 + 1000 }, 'fCaseMiss');
    call(ops, 'setFactorPreBuyFactors', { token: '0xFPcase', snapshot: { blocked: 1, reason: 'exact' } }, 'fCaseSetExact');
    call(ops, 'getFactorPreBuyFactors', { token: '0xFPcase' }, 'fCaseGet');
    call(ops, 'buildFactorMap', { token: '0xFPcase', now: T0 + 1000 }, 'fCaseHit');

    return mkDef('fa-t4h-factorprebuy-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: 'factorPreBuyBlocked/Reason 全值 + 缺失/undefined：{blocked:1,reason} / {blocked:0,reason:null} / {}→$jsUndefined×2 / 缺字段 / {blocked:false,reason:""} / {blocked:null,reason:undefined} / 非对象 truthy / 整体 falsy snapshot / set-get-clear；与 cheat 通道互不覆盖（四向）；token 精确大小写',
        ops,
        notes: 'FP 快照 truthy 但缺字段/非对象 truthy → 属性读取 undefined（own-property $jsUndefined，不折 null）；falsy snapshot → getter null / build null/null。独立通道性：setCheatFactors/clearCheatFactors 不动 FP，反向亦然。',
    });
}

function checkFactorPreBuy001(fx) {
    assertEq(dec(fx, 'fClearNever'), false, 'fClearNever');
    assertEq(dec(fx, 'fGetNever'), null, 'fGetNever');
    assertEq(dec(fx, 'fSetEmptyTok'), false, 'fSetEmptyTok');
    assertEq(dec(fx, 'fGetEmptyTok'), null, 'fGetEmptyTok');
    assertEq(dec(fx, 'fClearEmptyTok'), false, 'fClearEmptyTok');
    assertEq(dec(fx, 'fSetBlocked'), true, 'fSetBlocked');
    assertDeepEq(dec(fx, 'fGetBlocked'), { blocked: 1, reason: 'fam_holding_thin' }, 'fGetBlocked');
    const bb = dec(fx, 'fBuildBlocked');
    assertHasProjectionKeys(bb, fx, 'fBuildBlocked');
    assertEq(bb.factorPreBuyBlocked, 1, 'fBuildBlocked.blocked');
    assertEq(bb.factorPreBuyReason, 'fam_holding_thin', 'fBuildBlocked.reason');
    assertEq(dec(fx, 'fSetPass'), true, 'fSetPass');
    assertDeepEq(dec(fx, 'fGetPass'), { blocked: 0, reason: null }, 'fGetPass');
    const bp = dec(fx, 'fBuildPass');
    assertEq(bp.factorPreBuyBlocked, 0, 'fBuildPass.blocked');
    assertEq(bp.factorPreBuyReason, null, 'fBuildPass.reason');
    assertEq(dec(fx, 'fSetEmptyObj'), true, 'fSetEmptyObj');
    assertDeepEq(dec(fx, 'fGetEmptyObj'), {}, 'fGetEmptyObj');
    const be = dec(fx, 'fBuildEmptyObj');
    assertEq(Object.prototype.hasOwnProperty.call(be, 'factorPreBuyBlocked'), true, 'fBuildEmptyObj own blocked');
    assertEq(be.factorPreBuyBlocked, undefined, 'fBuildEmptyObj.blocked');
    assertEq(Object.prototype.hasOwnProperty.call(be, 'factorPreBuyReason'), true, 'fBuildEmptyObj own reason');
    assertEq(be.factorPreBuyReason, undefined, 'fBuildEmptyObj.reason');
    const bro = dec(fx, 'fBuildReasonOnly');
    assertEq(bro.factorPreBuyBlocked, undefined, 'fBuildReasonOnly.blocked');
    assertEq(bro.factorPreBuyReason, 'x', 'fBuildReasonOnly.reason');
    const bbo = dec(fx, 'fBuildBlockedOnly');
    assertEq(bbo.factorPreBuyBlocked, 1, 'fBuildBlockedOnly.blocked');
    assertEq(bbo.factorPreBuyReason, undefined, 'fBuildBlockedOnly.reason');
    const bfe = dec(fx, 'fBuildFalseEmpty');
    assertEq(bfe.factorPreBuyBlocked, false, 'fBuildFalseEmpty.blocked');
    assertEq(bfe.factorPreBuyReason, '', 'fBuildFalseEmpty.reason');
    const bnu = dec(fx, 'fBuildNullUndef');
    assertEq(bnu.factorPreBuyBlocked, null, 'fBuildNullUndef.blocked');
    assertEq(bnu.factorPreBuyReason, undefined, 'fBuildNullUndef.reason');
    assertEq(dec(fx, 'fSetNonObjStr'), true, 'fSetNonObjStr');
    assertEq(dec(fx, 'fGetNonObjStr'), 'x', 'fGetNonObjStr');
    const bns = dec(fx, 'fBuildNonObjStr');
    assertEq(bns.factorPreBuyBlocked, undefined, 'fBuildNonObjStr.blocked');
    assertEq(bns.factorPreBuyReason, undefined, 'fBuildNonObjStr.reason');
    assertEq(dec(fx, 'fGetNonObjNum'), 5, 'fGetNonObjNum');
    const bnn = dec(fx, 'fBuildNonObjNum');
    assertEq(bnn.factorPreBuyBlocked, undefined, 'fBuildNonObjNum.blocked');
    assertEq(bnn.factorPreBuyReason, undefined, 'fBuildNonObjNum.reason');
    for (const name of ['Null', 'False', 'Zero', 'EmptyStr', 'NaN']) {
        assertEq(dec(fx, `fSet${name}Snap`), true, `fSet${name}Snap`);
        assertEq(dec(fx, `fGet${name}Snap`), null, `fGet${name}Snap`);
        assertEq(dec(fx, `fClear${name}Snap`), true, `fClear${name}Snap`);
    }
    const baf = dec(fx, 'fBuildAfterFalsy');
    assertEq(baf.factorPreBuyBlocked, null, 'fBuildAfterFalsy.blocked');
    assertEq(baf.factorPreBuyReason, null, 'fBuildAfterFalsy.reason');

    // 独立通道
    assertEq(dec(fx, 'fSetCheat1'), true, 'fSetCheat1');
    assertEq(dec(fx, 'fSetFp1'), true, 'fSetFp1');
    const ib = dec(fx, 'fIndepBoth');
    assertEq(ib.cheatGrade, 0, 'fIndepBoth.grade');
    assertEq(ib.cheatUnhealthyGrades, 1, 'fIndepBoth.unh');
    assertEq(ib.factorPreBuyBlocked, 1, 'fIndepBoth.fpBlocked');
    assertEq(ib.factorPreBuyReason, 'fp_code', 'fIndepBoth.fpReason');
    const ic = dec(fx, 'fIndepCheatOverwrite');
    assertEq(ic.cheatGrade, 2, 'fIndepCheatOverwrite.grade');
    assertEq(ic.cheatBlocked, 1, 'fIndepCheatOverwrite.blocked');
    assertEq(ic.factorPreBuyBlocked, 1, 'fIndepCheatOverwrite.fpBlocked');
    assertEq(ic.factorPreBuyReason, 'fp_code', 'fIndepCheatOverwrite.fpReason');
    assertEq(dec(fx, 'fClearCheat'), true, 'fClearCheat');
    const cc = dec(fx, 'fIndepCheatCleared');
    assertEq(cc.cheatGrade, null, 'fIndepCheatCleared.grade');
    assertEq(cc.factorPreBuyBlocked, 1, 'fIndepCheatCleared.fpBlocked');
    assertEq(cc.factorPreBuyReason, 'fp_code', 'fIndepCheatCleared.fpReason');
    assertEq(dec(fx, 'fSetCheat3'), true, 'fSetCheat3');
    assertEq(dec(fx, 'fSetFp2'), true, 'fSetFp2');
    const fo = dec(fx, 'fIndepFpOverwrite');
    assertEq(fo.cheatGrade, 0, 'fIndepFpOverwrite.grade');
    assertEq(fo.factorPreBuyBlocked, 0, 'fIndepFpOverwrite.fpBlocked');
    assertEq(fo.factorPreBuyReason, null, 'fIndepFpOverwrite.fpReason');
    assertEq(dec(fx, 'fClearFp'), true, 'fClearFp');
    const fc = dec(fx, 'fIndepFpCleared');
    assertEq(fc.cheatGrade, 0, 'fIndepFpCleared.grade');
    assertEq(fc.factorPreBuyBlocked, null, 'fIndepFpCleared.fpBlocked');
    assertEq(fc.factorPreBuyReason, null, 'fIndepFpCleared.fpReason');

    // token case
    assertEq(dec(fx, 'fCaseSetLower'), true, 'fCaseSetLower');
    const cm = dec(fx, 'fCaseMiss');
    assertEq(cm.factorPreBuyBlocked, null, 'fCaseMiss.blocked');
    assertEq(cm.factorPreBuyReason, null, 'fCaseMiss.reason');
    assertEq(dec(fx, 'fCaseSetExact'), true, 'fCaseSetExact');
    assertDeepEq(dec(fx, 'fCaseGet'), { blocked: 1, reason: 'exact' }, 'fCaseGet');
    const ch = dec(fx, 'fCaseHit');
    assertEq(ch.factorPreBuyBlocked, 1, 'fCaseHit.blocked');
    assertEq(ch.factorPreBuyReason, 'exact', 'fCaseHit.reason');
}


// ───────────────────────── 7. fa-t4h-cheat-anchor-001 ─────────────────────────

function buildCheatAnchor001() {
    const ops = [];
    // A. 空 map / falsy token 矩阵（fresh module）
    call(ops, 'clearCheatGatePriceAnchor', { token: '0xnope' }, 'aClearNever');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xnope' }, 'aGetNever');
    call(ops, 'markCheatGateEvaluated', { token: '', vsLaunchPct: 5 }, 'aMarkEmptyTok');
    call(ops, 'markCheatGateEvaluated', { token: null, vsLaunchPct: 5 }, 'aMarkNullTok');
    call(ops, 'markCheatGateEvaluated', { vsLaunchPct: 5 }, 'aMarkUndefTok');
    call(ops, 'getCheatGatePriceAnchor', { token: null }, 'aGetNullTok');
    call(ops, 'clearCheatGatePriceAnchor', { token: null }, 'aClearNullTok');

    // B. §5.6 主轨迹（0xrl2，fourmeme，tick FM -> 1.6FM -> 1.08FM -> 1.6FM）
    reg(ops, '0xrl2', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    pt(ops, '0xrl2', { price: FM, ts: T0 + 1000, blk: 100, tx: '0xrl2_t1' });
    pt(ops, '0xrl2', { price: FM * 1.6, ts: T0 + 2000, blk: 101, tx: '0xrl2_t2' });
    call(ops, 'buildFactorMap', { token: '0xrl2', now: T0 + 2100 }, 'a1_build');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl2' }, 'a1_get');
    call(ops, 'markCheatGateEvaluated', { token: '0xrl2', vsLaunchPct: 60 }, 'a2_mark');
    call(ops, 'buildFactorMap', { token: '0xrl2', now: T0 + 2200 }, 'a2_build');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl2' }, 'a2_get');
    pt(ops, '0xrl2', { price: FM * 1.08, ts: T0 + 3000, blk: 102, tx: '0xrl2_t3' });
    call(ops, 'buildFactorMap', { token: '0xrl2', now: T0 + 3100 }, 'a3_build');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl2' }, 'a3_get');
    pt(ops, '0xrl2', { price: FM * 1.6, ts: T0 + 4000, blk: 103, tx: '0xrl2_t4' });
    call(ops, 'buildFactorMap', { token: '0xrl2', now: T0 + 4100 }, 'a4_build');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl2' }, 'a4_get');
    call(ops, 'markCheatGateEvaluated', { token: '0xrl2', vsLaunchPct: 60 }, 'a5_mark');
    call(ops, 'buildFactorMap', { token: '0xrl2', now: T0 + 4200 }, 'a5_build');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl2' }, 'a5_get');
    call(ops, 'markCheatGateEvaluated', { token: '0xrl2', vsLaunchPct: null }, 'a6_mark');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl2' }, 'a6_get');
    call(ops, 'buildFactorMap', { token: '0xrl2', now: T0 + 4300 }, 'a6_build');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl2' }, 'a6_get_after');
    call(ops, 'clearCheatGatePriceAnchor', { token: '0xrl2' }, 'a7_clear');
    call(ops, 'buildFactorMap', { token: '0xrl2', now: T0 + 4400 }, 'a7_build');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl2' }, 'a7_get');
    call(ops, 'clearCheatGatePriceAnchor', { token: '0xrl2' }, 'a7_clear_again');

    // C. 无 tick token：mark(null) 恒 null / mark(60) → 0
    reg(ops, '0xrlnew', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'markCheatGateEvaluated', { token: '0xrlnew', vsLaunchPct: null }, 'a8_mark');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrlnew' }, 'a8_get');
    call(ops, 'buildFactorMap', { token: '0xrlnew', now: T0 + 5000 }, 'a8_build');
    call(ops, 'markCheatGateEvaluated', { token: '0xrlnew', vsLaunchPct: 60 }, 'a9_mark');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrlnew' }, 'a9_get');
    call(ops, 'buildFactorMap', { token: '0xrlnew', now: T0 + 5100 }, 'a9_build');

    // D. 边界 10 / 10.000001 / -3 / 0 / -0 + 非 finite vs（NaN/±Inf/字符串/null/缺省/boolean）
    reg(ops, '0xrl67', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    pt(ops, '0xrl67', { price: FM, ts: T0 + 1000, blk: 200, tx: '0xrl67_t1' });
    pt(ops, '0xrl67', { price: FM * 1.6, ts: T0 + 2000, blk: 201, tx: '0xrl67_t2' });
    const marks = [
        ['10', 10],
        ['10000001', 10.000001],
        ['Neg3', -3],
        ['0', 0],
    ];
    let mk = 0;
    for (const [name, vs] of marks) {
        mk++;
        call(ops, 'markCheatGateEvaluated', { token: '0xrl67', vsLaunchPct: vs }, `b_mark${name}`);
        call(ops, 'buildFactorMap', { token: '0xrl67', now: T0 + 2100 + mk * 100 }, `b_build${name}`);
        call(ops, 'getCheatGatePriceAnchor', { token: '0xrl67' }, `b_get${name}`);
    }
    call(ops, 'markCheatGateEvaluated', { token: '0xrl67', vsLaunchPct: -0 }, 'b_markNeg0');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl67' }, 'b_getNeg0');
    call(ops, 'buildFactorMap', { token: '0xrl67', now: T0 + 2800 }, 'b_buildNeg0');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl67' }, 'b_getNeg0_after');
    const badVs = [
        ['Str5', '5'],
        ['NaN', NaN],
        ['Inf', Infinity],
        ['NegInf', -Infinity],
        ['Null', null],
        ['True', true],
        ['Undef', undefined],
    ];
    for (const [name, vs] of badVs) {
        call(ops, 'markCheatGateEvaluated', { token: '0xrl67', vsLaunchPct: vs }, `b_mark${name}`);
        call(ops, 'getCheatGatePriceAnchor', { token: '0xrl67' }, `b_get${name}`);
    }
    // vsLaunchPct 字段缺省（undefined）等价 non-finite
    call(ops, 'markCheatGateEvaluated', { token: '0xrl67' }, 'b_markOmit');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xrl67' }, 'b_getOmit');

    // E. 大写 token raw lookup quirk（锚 API lowercase；build 用 raw state.tokenAddress）
    reg(ops, '0xAbC', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    pt(ops, '0xAbC', { price: FM, ts: T0 + 1000, blk: 300, tx: '0xAbC_t1' });
    pt(ops, '0xAbC', { price: FM * 1.6, ts: T0 + 2000, blk: 301, tx: '0xAbC_t2' });
    call(ops, 'markCheatGateEvaluated', { token: '0xAbC', vsLaunchPct: 60 }, 'u_mark');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xAbC' }, 'u_getUpper');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xabc' }, 'u_getLower');
    call(ops, 'buildFactorMap', { token: '0xAbC', now: T0 + 2100 }, 'u_build');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xAbC' }, 'u_getAfter');
    call(ops, 'clearCheatGatePriceAnchor', { token: '0xAbC' }, 'u_clear');

    // F. 共享实例（newFa faB 与 default 共用模块级锚 Map）
    reg(ops, '0xsh', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    pt(ops, '0xsh', { price: FM, ts: T0 + 1000, blk: 400, tx: '0xsh_a1' });
    pt(ops, '0xsh', { price: FM * 1.6, ts: T0 + 2000, blk: 401, tx: '0xsh_a2' });
    newFa(ops, 'b', cfg(), T0);
    reg(ops, '0xsh', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' }, 'b');
    pt(ops, '0xsh', { price: FM, ts: T0 + 1000, blk: 400, tx: '0xsh_b1' }, 'b');
    pt(ops, '0xsh', { price: FM * 1.6, ts: T0 + 2000, blk: 401, tx: '0xsh_b2' }, 'b');
    call(ops, 'markCheatGateEvaluated', { token: '0xsh', vsLaunchPct: 60 }, 's_markB', 'b');
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 2100 }, 's_buildB', 'b');
    ops.push({ op: 'useInstance', instance: 'default' });
    call(ops, 'buildFactorMap', { token: '0xsh', now: T0 + 2100 }, 's_buildA');
    call(ops, 'getCheatGatePriceAnchor', { token: '0xsh' }, 's_getA');

    // G. jsOnly：非字符串 truthy/falsy 数字 token（typed Option<&str> 不可表达）
    call(ops, 'markCheatGateEvaluated', { token: 0, vsLaunchPct: 5, jsOnly: true }, 'aMarkZeroTok');
    call(ops, 'markCheatGateEvaluated', { token: 123, vsLaunchPct: 5, jsOnly: true }, 'aMarkNumTok');
    call(ops, 'getCheatGatePriceAnchor', { token: '123', jsOnly: true }, 'aGetNumTok');

    return mkDef('fa-t4h-cheat-anchor-001', {
        scope: 'integration',
        requires: ['T4a', 'T4b', 'T4c'],
        dependsOn: ['M1-T4c'],
        integrationKeys: ['priceBackToAlmostLaunch'],
        description: 'T4h full build 集成验收（68 键投影=T4h 67+priceBackToAlmostLaunch）：§5.6 全轨迹（无锚 null / mark60→0 / 回落 +8→1 / 回到 +60 min 单调→1 / 重锚 mark60→0 / mark(null) 首个可靠价接管→0 / clear→null / 无 tick mark(null)→null + mark(60)→0 / 边界 10 含等 / 10.000001 / -3 / 0 / -0 保留 / 非 finite NaN·±Inf·字符串·null·缺省·boolean / 大写 raw lookup miss / 共享实例）；锚 API mark/get/clear 仅作 setup/观察',
        ops,
        jsOnlyExpectIds: ['aMarkZeroTok', 'aMarkNumTok', 'aGetNumTok'],
        notes: '按 T4b r3 分片：锚 API 与纯 helper 真值归 T4b（fa-t4b-priceback-001）；本 fixture 只验收 full build 级 0/1/null 与 min 推进副作用；头部 dependsOn ["M1-T4c"]。投影槽位按 QA 建议 + spec §4.4/§7.1/§7.2/§7.4：sliceKeys 恒 67 键，priceBackToAlmostLaunch 走 integrationKeys（68 键投影）。-0 保留（Object.is；codec $jsNumber:"-0"），Math.min(-0, 60)=-0；build 输出 min<=10 → 1。非字符串数字 token（0/123）typed Option<&str> 不可表达 → jsOnly；mark(null/undefined/"") 返回 false、get(null)/clear(null) 走 key "" 为正常语义。',
    });
}

function checkCheatAnchor001(fx) {
    const pb = (id) => dec(fx, id).priceBackToAlmostLaunch;
    assertEq(dec(fx, 'aClearNever'), false, 'aClearNever');
    assertEq(dec(fx, 'aGetNever'), null, 'aGetNever');
    assertEq(dec(fx, 'aMarkEmptyTok'), false, 'aMarkEmptyTok');
    assertEq(dec(fx, 'aMarkNullTok'), false, 'aMarkNullTok');
    assertEq(dec(fx, 'aMarkUndefTok'), false, 'aMarkUndefTok');
    assertEq(dec(fx, 'aGetNullTok'), null, 'aGetNullTok');
    assertEq(dec(fx, 'aClearNullTok'), false, 'aClearNullTok');

    assertHasProjectionKeys(dec(fx, 'a1_build'), fx, 'a1_build');
    assertEq(pb('a1_build'), null, 'a1.priceBack');
    assertEq(dec(fx, 'a1_get'), null, 'a1.get');
    assertEq(dec(fx, 'a2_mark'), true, 'a2.mark');
    assertEq(pb('a2_build'), 0, 'a2.priceBack');
    assertDeepEq(dec(fx, 'a2_get'), { minVsLaunch: 60 }, 'a2.get');
    assertEq(pb('a3_build'), 1, 'a3.priceBack');
    assertDeepEq(dec(fx, 'a3_get'), { minVsLaunch: 8 }, 'a3.get');
    assertEq(pb('a4_build'), 1, 'a4.priceBack');
    assertDeepEq(dec(fx, 'a4_get'), { minVsLaunch: 8 }, 'a4.get');
    assertEq(dec(fx, 'a5_mark'), true, 'a5.mark');
    assertEq(pb('a5_build'), 0, 'a5.priceBack');
    assertDeepEq(dec(fx, 'a5_get'), { minVsLaunch: 60 }, 'a5.get');
    assertEq(dec(fx, 'a6_mark'), true, 'a6.mark');
    assertDeepEq(dec(fx, 'a6_get'), { minVsLaunch: null }, 'a6.get');
    assertEq(pb('a6_build'), 0, 'a6.priceBack');
    assertDeepEq(dec(fx, 'a6_get_after'), { minVsLaunch: 60 }, 'a6.getAfter');
    assertEq(dec(fx, 'a7_clear'), true, 'a7.clear');
    assertEq(pb('a7_build'), null, 'a7.priceBack');
    assertEq(dec(fx, 'a7_get'), null, 'a7.get');
    assertEq(dec(fx, 'a7_clear_again'), false, 'a7.clearAgain');

    assertEq(dec(fx, 'a8_mark'), true, 'a8.mark');
    assertDeepEq(dec(fx, 'a8_get'), { minVsLaunch: null }, 'a8.get');
    assertEq(pb('a8_build'), null, 'a8.priceBack');
    assertEq(dec(fx, 'a9_mark'), true, 'a9.mark');
    assertDeepEq(dec(fx, 'a9_get'), { minVsLaunch: 60 }, 'a9.get');
    assertEq(pb('a9_build'), 0, 'a9.priceBack');

    assertEq(pb('b_build10'), 1, 'b10.priceBack');
    assertDeepEq(dec(fx, 'b_get10'), { minVsLaunch: 10 }, 'b10.get');
    assertEq(pb('b_build10000001'), 0, 'b10.000001.priceBack');
    assertDeepEq(dec(fx, 'b_get10000001'), { minVsLaunch: 10.000001 }, 'b10.000001.get');
    assertEq(pb('b_buildNeg3'), 1, 'bNeg3.priceBack');
    assertDeepEq(dec(fx, 'b_getNeg3'), { minVsLaunch: -3 }, 'bNeg3.get');
    assertEq(pb('b_build0'), 1, 'b0.priceBack');
    const g0 = dec(fx, 'b_get0');
    assertEq(Object.is(g0.minVsLaunch, 0), true, 'b0.get 0');
    assertEq(pb('b_buildNeg0'), 1, 'bNeg0.priceBack');
    const gn0 = dec(fx, 'b_getNeg0');
    assertEq(Object.is(gn0.minVsLaunch, -0), true, 'bNeg0.get -0');
    const gn0a = dec(fx, 'b_getNeg0_after');
    assertEq(Object.is(gn0a.minVsLaunch, -0), true, 'bNeg0.getAfter -0');
    for (const name of ['Str5', 'NaN', 'Inf', 'NegInf', 'Null', 'True', 'Undef']) {
        assertEq(dec(fx, `b_mark${name}`), true, `b_mark${name}`);
        assertDeepEq(dec(fx, `b_get${name}`), { minVsLaunch: null }, `b_get${name}`);
    }
    assertEq(dec(fx, 'b_markOmit'), true, 'b_markOmit');
    assertDeepEq(dec(fx, 'b_getOmit'), { minVsLaunch: null }, 'b_getOmit');

    assertEq(dec(fx, 'u_mark'), true, 'u_mark');
    assertDeepEq(dec(fx, 'u_getUpper'), { minVsLaunch: 60 }, 'u_getUpper');
    assertDeepEq(dec(fx, 'u_getLower'), { minVsLaunch: 60 }, 'u_getLower');
    assertHasProjectionKeys(dec(fx, 'u_build'), fx, 'u_build');
    assertEq(pb('u_build'), null, 'u_build.priceBack (raw lookup miss)');
    assertDeepEq(dec(fx, 'u_getAfter'), { minVsLaunch: 60 }, 'u_getAfter');
    assertEq(dec(fx, 'u_clear'), true, 'u_clear');

    assertEq(dec(fx, 's_markB'), true, 's_markB');
    assertEq(pb('s_buildB'), 0, 's_buildB');
    assertEq(pb('s_buildA'), 0, 's_buildA (shared anchor)');
    assertDeepEq(dec(fx, 's_getA'), { minVsLaunch: 60 }, 's_getA');

    assertEq(dec(fx, 'aMarkZeroTok'), false, 'aMarkZeroTok');
    assertEq(dec(fx, 'aMarkNumTok'), true, 'aMarkNumTok');
    assertDeepEq(dec(fx, 'aGetNumTok'), { minVsLaunch: 5 }, 'aGetNumTok');
}


// ───────────────────────── 6. fa-t4h-bpholder-001 ─────────────────────────

const BP_FULL_AN = Object.freeze({ posHolderCount: 23, top1HoldCircPct: 53.4, top1Top2HoldCircPct: 76.1, top3HoldCircPct: 78.5 });
const BP_CASES = Object.freeze([
    ['full60', BP_FULL_AN, 60, 3],
    ['full5', BP_FULL_AN, 5, 2],
    ['full0', BP_FULL_AN, 0, 2],
    ['full10', BP_FULL_AN, 10, 2],
    ['full105', BP_FULL_AN, 10.5, 3],
    ['fullNull', BP_FULL_AN, null, 3],
    ['soloNull', { posHolderCount: 2, top1HoldCircPct: 95, buyerWalletCount: 12 }, null, 3],
    ['solo60', { posHolderCount: 2, top1HoldCircPct: 95, buyerWalletCount: 12 }, 60, 3],
    ['solo5', { posHolderCount: 2, top1HoldCircPct: 95, buyerWalletCount: 12 }, 5, 2],
    ['smallOver60', { posHolderCount: 3, top1HoldCircPct: 95, buyerWalletCount: 5 }, 60, 2],
    ['midCluster60', { posHolderCount: 7, top1HoldCircPct: 50, sameBlockHoldCircPct: 55 }, 60, 3],
    ['midUnsup60', { posHolderCount: 7, top1HoldCircPct: 50 }, 60, 2],
    ['top1Only60', { posHolderCount: 20 }, 60, null],
    ['boundWeak45', { posHolderCount: 10, top1HoldCircPct: 45 }, 60, 1],
    ['boundOver46', { posHolderCount: 10, top1HoldCircPct: 46 }, 60, 3],
    ['boundWeakTop2', { posHolderCount: 10, top1Top2HoldCircPct: 55 }, 60, 1],
    ['boundOverTop2', { posHolderCount: 10, top1Top2HoldCircPct: 56 }, 60, 3],
    ['boundScatteredTop3_70', { posHolderCount: 10, top3HoldCircPct: 70 }, 60, 0],
    ['boundOverTop3', { posHolderCount: 10, top3HoldCircPct: 71 }, 60, 3],
    ['boundWeak15', { posHolderCount: 10, top1HoldCircPct: 15 }, 60, 1],
    ['boundScattered1499', { posHolderCount: 10, top1HoldCircPct: 14.99 }, 60, 0],
    ['eqCluster50', { posHolderCount: 7, top1HoldCircPct: 50, equalBandHoldCircPct: 50 }, 60, 3],
    ['eqCluster49999', { posHolderCount: 7, top1HoldCircPct: 50, equalBandHoldCircPct: 49.999 }, 60, 2],
    ['solo90', { posHolderCount: 2, top1HoldCircPct: 90, buyerWalletCount: 10 }, 60, 2],
    ['solo9001', { posHolderCount: 2, top1HoldCircPct: 90.01, buyerWalletCount: 10 }, 60, 3],
    ['soloBuyers9', { posHolderCount: 2, top1HoldCircPct: 90.01, buyerWalletCount: 9 }, 60, 2],
    ['smallPoolHolders3', { posHolderCount: 3, top1HoldCircPct: 95, buyerWalletCount: 12 }, 60, 2],
    ['top2Only56', { posHolderCount: 0, top1Top2HoldCircPct: 56 }, 60, 2],
    ['noncanonHoldersStr', { posHolderCount: '23', top1HoldCircPct: '53.4', top1Top2HoldCircPct: 76.1, top3HoldCircPct: 78.5 }, 60, null],
    ['noncanonTop1Str', { posHolderCount: 23, top1HoldCircPct: '53.4', top1Top2HoldCircPct: 76.1, top3HoldCircPct: 78.5 }, 60, 3],
    ['noncanonTopBool', { posHolderCount: 23, top1HoldCircPct: true, buyerWalletCount: 12 }, 60, null],
    ['noncanonHoldersNaN', { posHolderCount: NaN, top1HoldCircPct: 53.4 }, 60, null],
    ['noncanonInf', { posHolderCount: 23, top1HoldCircPct: Infinity }, 60, null],
    ['noncanonNeg0', { posHolderCount: 23, top1HoldCircPct: -0 }, 60, 0],
]);

function buildBpHolder001() {
    const ops = [];
    reg(ops, '0xbp', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    for (const [label, an, vs] of BP_CASES) {
        patch(ops, '0xbp', patchPriceState(vs));
        call(ops, 'setCheatFactors', { token: '0xbp', snapshot: { anchors: { ...an } } });
        call(ops, 'buildFactorMap', { token: '0xbp', now: T0 + 1000 }, `bp_${label}`);
    }
    // anchors 形状：{} / null / 非对象 truthy
    patch(ops, '0xbp', patchPriceState(60));
    call(ops, 'setCheatFactors', { token: '0xbp', snapshot: { anchors: {} } });
    call(ops, 'buildFactorMap', { token: '0xbp', now: T0 + 1000 }, 'bp_emptyAnchors60');
    call(ops, 'setCheatFactors', { token: '0xbp', snapshot: { anchors: null } });
    call(ops, 'buildFactorMap', { token: '0xbp', now: T0 + 1000 }, 'bp_nullAnchors60');
    call(ops, 'setCheatFactors', { token: '0xbp', snapshot: { anchors: 5 } });
    call(ops, 'buildFactorMap', { token: '0xbp', now: T0 + 1000 }, 'bp_nonObjAnchors60');

    return mkDef('fa-t4h-bpholder-001', {
        scope: 'integration',
        requires: ['T4a', 'T4c'],
        dependsOn: ['M1-T4c'],
        description: 'bpHolderConcentration 端到端：_an 7 锚在/缺/{}/null/非对象；vsLaunch（T4c currentVsLaunchPct，经 patch 状态 construct）=60/5/0/10/10.5/null + solo/small_pool/mid_cluster/mid_unsupported/各严格边界线（>45/>55/>70 / >=15/>=35 / >=50 / >90 && >=10 / >=10 && >=6 && <=2）与非规范输入（字符串/boolean/NaN/Infinity/-0）；仅消费不发射 cheatPosHolderCount/cheatTop1Top2HoldCircPct/cheatTop3HoldCircPct',
        ops,
        notes: 'judge 全表（31 例含 trace）唯一录制在 core fixture `rust/fixtures/core/fa-shared-constants.json`（holder_concentration_constants_exact / holder_concentration_judge_table）；本片不重复录制，仅验 FA 取 .level 与 currentVsLaunchPct 耦合 + 关键分支/边界。负值 vsLaunch 豁免分支由 core fixture D2_price_exempt_negative_5 覆盖（fourmeme 平台 floorLaunchPriceBnb 取滚动最低价，回落 tick 的 currentVsLaunchPct 不为负，故本片不构造负值；fourmeme 0/正值 + null 为合法端到端）。',
    });
}

function checkBpHolder001(fx) {
    for (const [label, , , expected] of BP_CASES) {
        const v = dec(fx, `bp_${label}`);
        assertHasProjectionKeys(v, fx, `bp_${label}`);
        assertEq(v.bpHolderConcentration, expected, `bp_${label}`);
    }
    for (const id of ['bp_emptyAnchors60', 'bp_nullAnchors60', 'bp_nonObjAnchors60']) {
        assertEq(dec(fx, id).bpHolderConcentration, null, id);
    }
    // 仅消费不发射三锚
    const sample = dec(fx, 'bp_full60');
    for (const k of ['cheatPosHolderCount', 'cheatTop1Top2HoldCircPct', 'cheatTop3HoldCircPct']) {
        assertEq(Object.prototype.hasOwnProperty.call(sample, k), false, `no emitted ${k}`);
    }
}


// ───────────────────────── 5. fa-t4h-cheat-001 ─────────────────────────

const CHEAT_LEVEL_FIELD_MAP = Object.freeze({
    cheatEqualAmountSplit: 'equalAmountSplit',
    cheatCoordinatedSellBack: 'coordinatedSellBack',
    cheatCreatorFrontRun: 'creatorFrontRun',
    cheatSellDispersion: 'sellDispersion',
    cheatStallBurstWave: 'stallBurstWave',
    cheatAmountTiering: 'amountTiering',
    cheatSameBlockBuyWave: 'sameBlockBuyWave',
    cheatInsiderSupplySell: 'insiderSupplySell',
    cheatSlowGrindPump: 'slowGrindPump',
    cheatWashPair: 'washPair',
    cheatHoldingsBalance: 'holdingsBalance',
    cheatBurstSpikeConcentration: 'burstSpikeConcentration',
    cheatStrongBackerPressure: 'strongBackerPressure',
    cheatActivityLevel: 'activityLevel',
    cheatBundledDominance: 'bundledDominance',
    cheatAbnormalBehaviorRatio: 'abnormalBehavior',
});
const CHEAT_ANCHOR_FIELD_MAP = Object.freeze({
    cheatSameBlockHoldPct: 'sameBlockHoldPct',
    cheatEqualBandHoldPct: 'equalBandHoldPct',
    cheatSameBlockHoldCircPct: 'sameBlockHoldCircPct',
    cheatEqualBandHoldCircPct: 'equalBandHoldCircPct',
    cheatBuyerWalletCount: 'buyerWalletCount',
    cheatWashPairCount: 'washPairCount',
    cheatWashPairSellPct: 'washPairSellPct',
    cheatWashPairBuyPct: 'washPairBuyPct',
    cheatTop1HoldSupplyPct: 'top1HoldSupplyPct',
    cheatTop1HoldCircPct: 'top1HoldCircPct',
    cheatTop2HoldSupplyPct: 'top2HoldSupplyPct',
    cheatTop1Top2HoldSupplyPct: 'top1Top2HoldSupplyPct',
    cheatTop1Top2FirstBuyGapSec: 'top1Top2FirstBuyGapSec',
    cheatClusterHoldSupplyPct: 'clusterHoldSupplyPct',
    cheatT1PlusClusterSupplyPct: 't1PlusClusterSupplyPct',
    cheatBurstMaxGapSec: 'burstMaxGapSec',
    cheatBurstWaveBuyBnb: 'burstWaveBuyBnb',
    cheatBurstWaveWallets: 'burstWaveWallets',
    cheatNoBuySellPct: 'noBuySellPct',
    cheatInsiderSellPct: 'insiderSellPct',
    cheatInsiderSellBuyPct: 'insiderSellBuyPct',
    cheatInsiderSellWallets: 'insiderSellWallets',
    cheatNoBuySellWalletsExCreator: 'noBuySellWalletsExCreator',
    cheatNoBuySellVolumePctExCreator: 'noBuySellVolumePctExCreator',
    cheatMaxBlockBuyCount: 'maxBlockBuyCount',
    cheatMaxBlockBuyPct: 'maxBlockBuyPct',
    cheatMaxBlockPreGapSec: 'maxBlockPreGapSec',
    cheatSameAmountWalletPct: 'sameAmountWalletPct',
    cheatCreatorPeakHoldSupplyPct: 'creatorPeakHoldSupplyPct',
    cheatSpikeBuyPctInBurst: 'spikeBuyPctInBurst',
    cheatSpikeHoldPctAll: 'spikeHoldPctAll',
    cheatAnchorBuySellRatio: 'anchorBuySellRatio',
    cheatRouterEntryBuyPct: 'routerEntryBuyPct',
    cheatExactEqualBlockBuyPct: 'exactEqualBlockBuyPct',
});

const LEVELS_EDGE = Object.freeze({
    equalAmountSplit: 0,
    coordinatedSellBack: -0,
    creatorFrontRun: NaN,
    sellDispersion: '3',
    stallBurstWave: true,
    amountTiering: false,
    sameBlockBuyWave: '',
    insiderSupplySell: null,
    slowGrindPump: Infinity,
    washPair: -Infinity,
    holdingsBalance: 2.5,
    burstSpikeConcentration: 'x',
    strongBackerPressure: undefined,
    activityLevel: 3,
    bundledDominance: 1,
    // abnormalBehavior 缺席
});
const LEVELS_VALS = Object.freeze({
    equalAmountSplit: 3, coordinatedSellBack: 1, creatorFrontRun: 0, sellDispersion: 2,
    stallBurstWave: 0, amountTiering: 1, sameBlockBuyWave: 2, insiderSupplySell: 0,
    slowGrindPump: 1, washPair: 0, holdingsBalance: 1, burstSpikeConcentration: 2,
    strongBackerPressure: 0, activityLevel: 1, bundledDominance: 0, abnormalBehavior: 3,
});
const ANCHORS_EDGE = Object.freeze({
    sameBlockHoldPct: 0,
    equalBandHoldPct: -0,
    sameBlockHoldCircPct: NaN,
    equalBandHoldCircPct: Infinity,
    buyerWalletCount: '12',
    washPairCount: true,
    washPairSellPct: false,
    washPairBuyPct: '',
    top1HoldSupplyPct: null,
    top1HoldCircPct: undefined,
    top2HoldSupplyPct: -Infinity,
    top1Top2HoldSupplyPct: NaN,
    top1Top2FirstBuyGapSec: -0,
    clusterHoldSupplyPct: 'x',
    t1PlusClusterSupplyPct: true,
    burstMaxGapSec: false,
    burstWaveBuyBnb: '',
    burstWaveWallets: null,
    noBuySellPct: undefined,
    insiderSellPct: Infinity,
    insiderSellBuyPct: -Infinity,
    insiderSellWallets: NaN,
    noBuySellWalletsExCreator: 0,
    noBuySellVolumePctExCreator: -0,
    maxBlockBuyCount: '8',
    maxBlockBuyPct: true,
    maxBlockPreGapSec: false,
    sameAmountWalletPct: '',
    creatorPeakHoldSupplyPct: null,
    spikeBuyPctInBurst: undefined,
    spikeHoldPctAll: 96.7,
    anchorBuySellRatio: 4.74,
    routerEntryBuyPct: 42.9,
    exactEqualBlockBuyPct: 18.2,
    // 仅 judge 消费、不发射为 FA 键的三锚
    posHolderCount: 23,
    top1Top2HoldCircPct: null,
    top3HoldCircPct: '',
});
const T4H_PROJECTION_EXCL_PROTO_GRADE = Object.freeze(T4H_KEYS.filter((k) => k !== 'cheatGrade'));

function buildCheat001() {
    const ops = [];
    call(ops, 'clearCheatFactors', { token: '0xnope' }, 'cClearNever');
    call(ops, 'getCheatFactors', { token: '0xnope' }, 'cGetNever');
    call(ops, 'setCheatFactors', { token: '', snapshot: { grade: 'healthy' } }, 'cSetEmptyTok');
    call(ops, 'getCheatFactors', { token: '' }, 'cGetEmptyTok');
    call(ops, 'clearCheatFactors', { token: '' }, 'cClearEmptyTok');

    reg(ops, '0xcheat', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    const set = (snap, id, extra) => call(ops, 'setCheatFactors', Object.assign({ token: '0xcheat', snapshot: snap }, extra || {}), id);
    const get = (id) => call(ops, 'getCheatFactors', { token: '0xcheat' }, id);
    const bld = (id, extra) => call(ops, 'buildFactorMap', Object.assign({ token: '0xcheat', now: T0 + 1000 }, extra || {}), id);

    // A. 典型全量（§5.4）+ 清态
    set(fullCheatSnapshot(), 'cSetFull');
    get('cGetFull');
    bld('cFullNoPrice');
    call(ops, 'clearCheatFactors', { token: '0xcheat' }, 'cClearFull');
    get('cGetCleared');
    call(ops, 'clearCheatFactors', { token: '0xcheat' }, 'cClearAgain');
    bld('cBuildCleared');

    // B. grade 映射/退化
    set({ grade: 'healthy' }); bld('cGradeHealthy');
    set({ grade: 'unhealthy' }); bld('cGradeUnhealthy');
    set({ grade: 'cheat', blocked: true, unhealthyGrades: 3, strongbackerLike: 1 }); bld('cGradeCheat');
    set({ grade: null }); bld('cGradeNull');
    set({ grade: '' }); bld('cGradeEmptyStr');
    set({ grade: 0 }); bld('cGradeZero');
    set({ grade: false }); bld('cGradeFalse');
    set({}); bld('cGradeMissing');
    set({ grade: 'bogus' }); bld('cGradeBogus');
    set({ grade: 'unknown' }); bld('cGradeUnknownStr');
    set({ grade: 1 }); bld('cGradeNum');
    set({ grade: true }); bld('cGradeTrue');
    set({ grade: undefined }); bld('cGradeUndef');

    // C. blocked / strongbackerLike / unhealthyGrades 严格判定与边界
    set({ grade: 'unhealthy', blocked: true, strongbackerLike: 1, unhealthyGrades: 0 }); bld('cStrictTrue');
    set({ blocked: 1, strongbackerLike: true, unhealthyGrades: null }); bld('cStrictInt');
    set({ blocked: 'true', strongbackerLike: '1', unhealthyGrades: '2' }); bld('cStrictStr');
    set({ blocked: false, strongbackerLike: 0, unhealthyGrades: -0 }); bld('cStrictFalse');
    set({ blocked: undefined, strongbackerLike: undefined, unhealthyGrades: undefined }); bld('cStrictUndef');
    set({ blocked: null, strongbackerLike: 2, unhealthyGrades: NaN }); bld('cStrictNull');
    set({ blocked: 1, strongbackerLike: 1, unhealthyGrades: Infinity }); bld('cStrictInf');

    // D1. levels / anchors 形状
    set({}); bld('cEmptySnap');
    set({ levels: null, anchors: null }); bld('cNulls');
    set({ levels: {}, anchors: {} }); bld('cEmptyObjs');
    set({ levels: 1 }); bld('cLevelsNum');
    set({ levels: 'x' }); bld('cLevelsStr');
    set({ levels: false }); bld('cLevelsFalse');
    set({ anchors: 5 }); bld('cAnchorsNum');
    set({ anchors: 'x' }); bld('cAnchorsStr');
    set({ anchors: [] }); bld('cAnchorsArr');

    // D2. 16 档位边界 + 全值
    set({ levels: { ...LEVELS_EDGE } }); bld('cLevelsEdge');
    set({ levels: { ...LEVELS_VALS } }); bld('cLevelsVals');

    // D3. 34 锚边界（含仅 judge 消费三锚）
    set({ anchors: { ...ANCHORS_EDGE } }); bld('cAnchorsEdge');

    // D4. codeLevels 变体
    set({ codeLevels: { washPair: { level: 3 }, insiderSupplySell: { level: 0 } } }); bld('cCodeVals');
    set({ codeLevels: { washPair: { level: null }, insiderSupplySell: { level: '2' } } }); bld('cCodeNullStr');
    set({ codeLevels: { washPair: { level: undefined }, insiderSupplySell: {} } }); bld('cCodeUndefEmpty');
    set({ codeLevels: { washPair: {}, insiderSupplySell: { level: -0 } } }); bld('cCodeEmptyNeg0');
    set({ codeLevels: { washPair: 1, insiderSupplySell: 'x' } }); bld('cCodeNonObjTruthy');
    set({ codeLevels: { washPair: 0, insiderSupplySell: { level: NaN } } }); bld('cCodeFalsySub');
    set({ codeLevels: null }); bld('cCodeNull');
    set({ codeLevels: 1 }); bld('cCodeNum');
    set({ codeLevels: {} }); bld('cCodeEmpty');

    // E. 整体 falsy snapshot（getter truthy 过滤 / clear）
    set(null, 'cSetSnapNull');
    get('cGetSnapNull');
    bld('cBuildSnapNull');
    call(ops, 'clearCheatFactors', { token: '0xcheat' }, 'cClearSnapNull');
    set(false, 'cSetSnapFalse');
    get('cGetSnapFalse');
    call(ops, 'clearCheatFactors', { token: '0xcheat' }, 'cClearSnapFalse');

    // F. token 精确大小写
    reg(ops, '0xCheatCase', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setCheatFactors', { token: '0xcheatcase', snapshot: { grade: 'healthy' } }, 'cCaseSetLower');
    call(ops, 'buildFactorMap', { token: '0xCheatCase', now: T0 + 1000 }, 'cCaseMiss');
    call(ops, 'setCheatFactors', { token: '0xCheatCase', snapshot: { grade: 'healthy' } }, 'cCaseSetExact');
    call(ops, 'buildFactorMap', { token: '0xCheatCase', now: T0 + 1000 }, 'cCaseHit');
    call(ops, 'clearCheatFactors', { token: '0xCheatCase' });

    // G. jsOnly：grade 原型链 quirk（spec P17 / OPEN-Q1）
    reg(ops, '0xproto', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setCheatFactors', { token: '0xproto', snapshot: { grade: '__proto__' }, jsOnly: true }, 'cProtoSetP');
    call(ops, 'getCheatFactors', { token: '0xproto', jsOnly: true }, 'cProtoGetP');
    call(ops, 'buildFactorMap', { token: '0xproto', now: T0 + 1000, jsOnly: true }, 'cProtoBuildP');
    call(ops, 'setCheatFactors', { token: '0xproto', snapshot: { grade: 'constructor' }, jsOnly: true }, 'cProtoSetC');
    call(ops, 'getCheatFactors', { token: '0xproto', jsOnly: true }, 'cProtoGetC');
    call(ops, 'buildFactorMap', { token: '0xproto', now: T0 + 1000, jsOnly: true, expectKeys: [...T4H_PROJECTION_EXCL_PROTO_GRADE] }, 'cProtoBuildC');
    call(ops, 'setCheatFactors', { token: '0xproto', snapshot: { grade: 'toString' }, jsOnly: true }, 'cProtoSetT');
    call(ops, 'getCheatFactors', { token: '0xproto', jsOnly: true }, 'cProtoGetT');
    call(ops, 'buildFactorMap', { token: '0xproto', now: T0 + 1000, jsOnly: true, expectKeys: [...T4H_PROJECTION_EXCL_PROTO_GRADE] }, 'cProtoBuildT');

    return mkDef('fa-t4h-cheat-001', {
        scope: 'independent',
        requires: ['T4a', 'T4c'],
        description: '作弊 56 键全量/边界/退化：§5.4 典型 LV/AN/codeLevels/SB1；grade 三档+未知/null/空串/0/false/数字/true/undefined；blocked===true 严格；strongbackerLike===1 严格；unhealthyGrades -0/NaN/Infinity/字符串/undefined；levels/anchors null/空对象/非对象 truthy/数组；16 档位与 34 锚 NaN/-0/±Infinity/字符串/boolean/null/undefined/缺字段透传；codeLevels 9 变体；整体 falsy snapshot；token 精确大小写；prototype quirk(__proto__/constructor/toString) jsOnly',
        ops,
        jsOnlyExpectIds: ['cProtoSetP', 'cProtoGetP', 'cProtoBuildP', 'cProtoSetC', 'cProtoGetC', 'cProtoBuildC', 'cProtoSetT', 'cProtoGetT', 'cProtoBuildT'],
        notes: '16 档位/34 锚值一律原样透传（?? null，不做 scoreLevel 映射）；cheatGrade 是唯一走 CHEAT_LEVEL_SCORES.grade 映射的键（healthy=0/unhealthy=1/cheat=2；非 canonical/未知→null；preCheatResult 走 truthy 原始串透传）。proto quirk：__proto__→Object.prototype（编码 {}）、constructor/toString→函数（codec 不可编码；该两 case 用 expectKeys 排除 cheatGrade，仅断言其余 66 键/preCheatResult 原串），全部 jsOnly/op.jsOnly=true。bpHolderConcentration 端到端另见 fa-t4h-bpholder-001；本 fixture 无 tick → currentVsLaunchPct=null。',
    });
}

function checkCheat001(fx) {
    assertEq(dec(fx, 'cClearNever'), false, 'cClearNever');
    assertEq(dec(fx, 'cGetNever'), null, 'cGetNever');
    assertEq(dec(fx, 'cSetEmptyTok'), false, 'cSetEmptyTok');
    assertEq(dec(fx, 'cGetEmptyTok'), null, 'cGetEmptyTok');
    assertEq(dec(fx, 'cClearEmptyTok'), false, 'cClearEmptyTok');
    assertEq(dec(fx, 'cSetFull'), true, 'cSetFull');
    assertDeepEq(dec(fx, 'cGetFull'), fullCheatSnapshot(), 'cGetFull');
    const full = dec(fx, 'cFullNoPrice');
    assertHasProjectionKeys(full, fx, 'cFullNoPrice');
    assertEq(full.cheatGrade, 1, 'full.cheatGrade');
    assertEq(full.cheatUnhealthyGrades, 2, 'full.unhealthyGrades');
    assertEq(full.cheatBlocked, 0, 'full.blocked');
    assertEq(full.cheatWashPairCodeLevel, 3, 'full.washPairCodeLevel');
    assertEq(full.cheatInsiderSupplyCodeLevel, 1, 'full.insiderSupplyCodeLevel');
    assertEq(full.cheatStrongbackerLike, 1, 'full.strongbackerLike');
    for (const [k, field] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) assertEq(full[k], FULL_LEVELS[field], `full.${k}`);
    for (const [k, field] of Object.entries(CHEAT_ANCHOR_FIELD_MAP)) assertEq(full[k], FULL_ANCHORS[field], `full.${k}`);
    assertEq(full.preCheatResult, 'unhealthy', 'full.preCheatResult');
    assertEq(full.bpHolderConcentration, 3, 'full.bpHolderConcentration');
    assertEq(dec(fx, 'cClearFull'), true, 'cClearFull');
    assertEq(dec(fx, 'cGetCleared'), null, 'cGetCleared');
    assertEq(dec(fx, 'cClearAgain'), false, 'cClearAgain');
    const cl = dec(fx, 'cBuildCleared');
    for (const k of DEFAULT_ZERO_KEYS) if (k.startsWith('cheat')) assertEq(cl[k], 0, `cleared.${k}`);
    assertEq(cl.cheatGrade, null, 'cleared.cheatGrade');
    assertEq(cl.cheatWashPairCodeLevel, null, 'cleared.codeLevel');
    assertEq(cl.preCheatResult, null, 'cleared.preCheatResult');
    assertEq(cl.bpHolderConcentration, null, 'cleared.bp');
    for (const [k] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) assertEq(cl[k], null, `cleared.${k}`);
    for (const [k] of Object.entries(CHEAT_ANCHOR_FIELD_MAP)) assertEq(cl[k], null, `cleared.${k}`);

    // grade
    const g = (id) => dec(fx, id);
    assertEq(g('cGradeHealthy').cheatGrade, 0, 'cGradeHealthy.grade');
    assertEq(g('cGradeHealthy').preCheatResult, 'healthy', 'cGradeHealthy.pre');
    assertEq(g('cGradeUnhealthy').cheatGrade, 1, 'cGradeUnhealthy.grade');
    assertEq(g('cGradeUnhealthy').preCheatResult, 'unhealthy', 'cGradeUnhealthy.pre');
    assertEq(g('cGradeCheat').cheatGrade, 2, 'cGradeCheat.grade');
    assertEq(g('cGradeCheat').cheatBlocked, 1, 'cGradeCheat.blocked');
    assertEq(g('cGradeCheat').cheatUnhealthyGrades, 3, 'cGradeCheat.unh');
    assertEq(g('cGradeCheat').cheatStrongbackerLike, 1, 'cGradeCheat.sb');
    assertEq(g('cGradeCheat').preCheatResult, 'cheat', 'cGradeCheat.pre');
    for (const id of ['cGradeNull', 'cGradeEmptyStr', 'cGradeZero', 'cGradeFalse', 'cGradeMissing', 'cGradeUndef']) {
        assertEq(g(id).cheatGrade, null, `${id}.grade`);
        assertEq(g(id).preCheatResult, null, `${id}.pre`);
    }
    assertEq(g('cGradeBogus').cheatGrade, null, 'cGradeBogus.grade');
    assertEq(g('cGradeBogus').preCheatResult, 'bogus', 'cGradeBogus.pre');
    assertEq(g('cGradeUnknownStr').cheatGrade, null, 'cGradeUnknownStr.grade');
    assertEq(g('cGradeUnknownStr').preCheatResult, 'unknown', 'cGradeUnknownStr.pre');
    assertEq(g('cGradeNum').cheatGrade, null, 'cGradeNum.grade');
    assertEq(g('cGradeNum').preCheatResult, 1, 'cGradeNum.pre');
    assertEq(g('cGradeTrue').cheatGrade, null, 'cGradeTrue.grade');
    assertEq(g('cGradeTrue').preCheatResult, true, 'cGradeTrue.pre');

    // strict
    const st = g('cStrictTrue');
    assertEq(st.cheatBlocked, 1, 'cStrictTrue.blocked');
    assertEq(st.cheatStrongbackerLike, 1, 'cStrictTrue.sb');
    assertEq(st.cheatUnhealthyGrades, 0, 'cStrictTrue.unh');
    const si = g('cStrictInt');
    assertEq(si.cheatBlocked, 0, 'cStrictInt.blocked');
    assertEq(si.cheatStrongbackerLike, 0, 'cStrictInt.sb');
    assertEq(si.cheatUnhealthyGrades, 0, 'cStrictInt.unh');
    const ss = g('cStrictStr');
    assertEq(ss.cheatBlocked, 0, 'cStrictStr.blocked');
    assertEq(ss.cheatStrongbackerLike, 0, 'cStrictStr.sb');
    assertEq(ss.cheatUnhealthyGrades, '2', 'cStrictStr.unh');
    const sf = g('cStrictFalse');
    assertEq(sf.cheatBlocked, 0, 'cStrictFalse.blocked');
    assertEq(sf.cheatStrongbackerLike, 0, 'cStrictFalse.sb');
    assertEq(Object.is(sf.cheatUnhealthyGrades, -0), true, 'cStrictFalse.unh -0');
    const su = g('cStrictUndef');
    assertEq(su.cheatBlocked, 0, 'cStrictUndef.blocked');
    assertEq(su.cheatStrongbackerLike, 0, 'cStrictUndef.sb');
    assertEq(su.cheatUnhealthyGrades, 0, 'cStrictUndef.unh');
    const sn = g('cStrictNull');
    assertEq(sn.cheatBlocked, 0, 'cStrictNull.blocked');
    assertEq(sn.cheatStrongbackerLike, 0, 'cStrictNull.sb');
    assertEq(Number.isNaN(sn.cheatUnhealthyGrades), true, 'cStrictNull.unh NaN');
    const sinf = g('cStrictInf');
    assertEq(sinf.cheatBlocked, 0, 'cStrictInf.blocked');
    assertEq(sinf.cheatStrongbackerLike, 1, 'cStrictInf.sb');
    assertEq(sinf.cheatUnhealthyGrades, Infinity, 'cStrictInf.unh');

    // shapes
    for (const id of ['cEmptySnap', 'cNulls']) {
        const v = g(id);
        assertEq(v.cheatGrade, null, `${id}.grade`);
        assertEq(v.cheatUnhealthyGrades, 0, `${id}.unh`);
        assertEq(v.cheatBlocked, 0, `${id}.blocked`);
        assertEq(v.cheatStrongbackerLike, 0, `${id}.sb`);
        assertEq(v.preCheatResult, null, `${id}.pre`);
        assertEq(v.bpHolderConcentration, null, `${id}.bp`);
        for (const [k] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) assertEq(v[k], null, `${id}.${k}`);
        for (const [k] of Object.entries(CHEAT_ANCHOR_FIELD_MAP)) assertEq(v[k], null, `${id}.${k}`);
    }
    const eo = g('cEmptyObjs');
    assertEq(eo.bpHolderConcentration, null, 'cEmptyObjs.bp');
    for (const [k] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) assertEq(eo[k], null, `cEmptyObjs.${k}`);
    for (const [k] of Object.entries(CHEAT_ANCHOR_FIELD_MAP)) assertEq(eo[k], null, `cEmptyObjs.${k}`);
    for (const id of ['cLevelsNum', 'cLevelsStr', 'cLevelsFalse']) {
        const v = g(id);
        for (const [k] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) assertEq(v[k], null, `${id}.${k}`);
    }
    for (const id of ['cAnchorsNum', 'cAnchorsStr', 'cAnchorsArr']) {
        const v = g(id);
        for (const [k] of Object.entries(CHEAT_ANCHOR_FIELD_MAP)) assertEq(v[k], null, `${id}.${k}`);
        assertEq(v.bpHolderConcentration, null, `${id}.bp`);
    }

    // levels edge & vals
    const le = g('cLevelsEdge');
    for (const [k, field] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) {
        const raw = LEVELS_EDGE[field];
        const expected = raw === undefined ? null : raw;
        if (typeof expected === 'number' && Number.isNaN(expected)) {
            assertEq(Number.isNaN(le[k]), true, `cLevelsEdge.${k} NaN`);
        } else {
            assertEq(le[k], expected, `cLevelsEdge.${k}`);
        }
        if (Object.is(expected, -0)) assertEq(Object.is(le[k], -0), true, `cLevelsEdge.${k} -0`);
    }
    const lv = g('cLevelsVals');
    for (const [k, field] of Object.entries(CHEAT_LEVEL_FIELD_MAP)) assertEq(lv[k], LEVELS_VALS[field], `cLevelsVals.${k}`);

    // anchors edge
    const ae = g('cAnchorsEdge');
    for (const [k, field] of Object.entries(CHEAT_ANCHOR_FIELD_MAP)) {
        const raw = ANCHORS_EDGE[field];
        const expected = raw === undefined ? null : raw;
        if (typeof expected === 'number' && Number.isNaN(expected)) {
            assertEq(Number.isNaN(ae[k]), true, `cAnchorsEdge.${k} NaN`);
        } else {
            assertEq(ae[k], expected, `cAnchorsEdge.${k}`);
        }
        if (Object.is(expected, -0)) assertEq(Object.is(ae[k], -0), true, `cAnchorsEdge.${k} -0`);
    }
    assertEq(ae.bpHolderConcentration, null, 'cAnchorsEdge.bp');
    // 仅 judge 消费三锚不发射
    for (const k of ['cheatPosHolderCount', 'cheatTop1Top2HoldCircPct', 'cheatTop3HoldCircPct']) {
        assertEq(Object.prototype.hasOwnProperty.call(ae, k), false, `no key ${k}`);
    }

    // codeLevels
    const cv = g('cCodeVals');
    assertEq(cv.cheatWashPairCodeLevel, 3, 'cCodeVals.wp');
    assertEq(cv.cheatInsiderSupplyCodeLevel, 0, 'cCodeVals.is');
    const cns = g('cCodeNullStr');
    assertEq(cns.cheatWashPairCodeLevel, null, 'cCodeNullStr.wp');
    assertEq(cns.cheatInsiderSupplyCodeLevel, '2', 'cCodeNullStr.is');
    const cue = g('cCodeUndefEmpty');
    assertEq(cue.cheatWashPairCodeLevel, null, 'cCodeUndefEmpty.wp');
    assertEq(cue.cheatInsiderSupplyCodeLevel, null, 'cCodeUndefEmpty.is');
    const cen = g('cCodeEmptyNeg0');
    assertEq(cen.cheatWashPairCodeLevel, null, 'cCodeEmptyNeg0.wp');
    assertEq(Object.is(cen.cheatInsiderSupplyCodeLevel, -0), true, 'cCodeEmptyNeg0.is -0');
    const cno = g('cCodeNonObjTruthy');
    assertEq(cno.cheatWashPairCodeLevel, null, 'cCodeNonObjTruthy.wp');
    assertEq(cno.cheatInsiderSupplyCodeLevel, null, 'cCodeNonObjTruthy.is');
    const cfs = g('cCodeFalsySub');
    assertEq(cfs.cheatWashPairCodeLevel, null, 'cCodeFalsySub.wp');
    assertEq(Number.isNaN(cfs.cheatInsiderSupplyCodeLevel), true, 'cCodeFalsySub.is NaN');
    for (const id of ['cCodeNull', 'cCodeNum', 'cCodeEmpty']) {
        assertEq(g(id).cheatWashPairCodeLevel, null, `${id}.wp`);
        assertEq(g(id).cheatInsiderSupplyCodeLevel, null, `${id}.is`);
    }

    // falsy snapshot / clear
    assertEq(dec(fx, 'cSetSnapNull'), true, 'cSetSnapNull');
    assertEq(dec(fx, 'cGetSnapNull'), null, 'cGetSnapNull');
    const bsn = g('cBuildSnapNull');
    assertEq(bsn.cheatGrade, null, 'cBuildSnapNull.grade');
    assertEq(bsn.cheatBlocked, 0, 'cBuildSnapNull.blocked');
    assertEq(dec(fx, 'cClearSnapNull'), true, 'cClearSnapNull');
    assertEq(dec(fx, 'cSetSnapFalse'), true, 'cSetSnapFalse');
    assertEq(dec(fx, 'cGetSnapFalse'), null, 'cGetSnapFalse');
    assertEq(dec(fx, 'cClearSnapFalse'), true, 'cClearSnapFalse');

    // token case
    assertEq(dec(fx, 'cCaseSetLower'), true, 'cCaseSetLower');
    assertEq(g('cCaseMiss').cheatGrade, null, 'cCaseMiss');
    assertEq(dec(fx, 'cCaseSetExact'), true, 'cCaseSetExact');
    assertEq(g('cCaseHit').cheatGrade, 0, 'cCaseHit');

    // proto jsOnly JS 真值
    assertEq(dec(fx, 'cProtoSetP'), true, 'cProtoSetP');
    assertDeepEq(dec(fx, 'cProtoGetP'), { grade: '__proto__' }, 'cProtoGetP');
    const pb = g('cProtoBuildP');
    assertDeepEq(pb.cheatGrade, {}, 'cProtoBuildP.cheatGrade {}');
    assertEq(pb.preCheatResult, '__proto__', 'cProtoBuildP.pre');
    assertEq(dec(fx, 'cProtoSetC'), true, 'cProtoSetC');
    assertDeepEq(dec(fx, 'cProtoGetC'), { grade: 'constructor' }, 'cProtoGetC');
    const pcb = g('cProtoBuildC');
    assertEq(Object.prototype.hasOwnProperty.call(pcb, 'cheatGrade'), false, 'cProtoBuildC omit cheatGrade');
    assertEq(Object.keys(pcb).length, 66, 'cProtoBuildC 66 keys');
    assertEq(pcb.preCheatResult, 'constructor', 'cProtoBuildC.pre');
    assertEq(dec(fx, 'cProtoSetT'), true, 'cProtoSetT');
    assertDeepEq(dec(fx, 'cProtoGetT'), { grade: 'toString' }, 'cProtoGetT');
    const ptb = g('cProtoBuildT');
    assertEq(Object.keys(ptb).length, 66, 'cProtoBuildT 66 keys');
    assertEq(ptb.preCheatResult, 'toString', 'cProtoBuildT.pre');
}


// ───────────────────────── 4. fa-t4h-issuer-001 ─────────────────────────

function buildIssuer001() {
    const ops = [];
    call(ops, 'clearAccountHealthFactors', { token: '0xnope' }, 'iClearNever');
    call(ops, 'getAccountHealthFactors', { token: '0xnope' }, 'iGetNever');
    call(ops, 'setAccountHealthFactors', { token: '', snapshot: { state: 'active' } }, 'iSetEmptyTok');
    call(ops, 'getAccountHealthFactors', { token: '' }, 'iGetEmptyTok');
    call(ops, 'clearAccountHealthFactors', { token: '' }, 'iClearEmptyTok');

    reg(ops, '0xiss', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    const set = (snap, id) => call(ops, 'setAccountHealthFactors', { token: '0xiss', snapshot: snap }, id);
    const get = (id) => call(ops, 'getAccountHealthFactors', { token: '0xiss' }, id);
    const bld = (id) => call(ops, 'buildFactorMap', { token: '0xiss', now: T0 + 1000 }, id);

    set({ state: 'active', checkedAt: T0 + 1 }, 'iSetActive');
    get('iGetActive');
    bld('iBuildActive');
    set({ state: 'deleted' }, 'iSetDeleted');
    get('iGetDeleted');
    bld('iBuildDeleted');
    set({ state: 'tweets_gone' }, 'iSetTweetsGone');
    get('iGetTweetsGone');
    bld('iBuildTweetsGone');
    set({ state: 'unknown' }, 'iSetUnknown');
    get('iGetUnknown');
    bld('iBuildUnknown');
    set({ state: null }, 'iSetNullState');
    get('iGetNullState');
    bld('iBuildNullState');
    set({}, 'iSetEmptyObj');
    get('iGetEmptyObj');
    bld('iBuildEmptyObj');
    set({ state: '' }, 'iSetEmptyStr');
    bld('iBuildEmptyStr');
    set({ state: 'weird_string' }, 'iSetWeirdStr');
    bld('iBuildWeirdStr');
    set('deleted', 'iSetNonObjStr');
    get('iGetNonObjStr');
    bld('iBuildNonObjStr');
    set(5, 'iSetNonObjNum');
    get('iGetNonObjNum');
    bld('iBuildNonObjNum');

    // 整体 falsy snapshot：set true / get null / build 默认 null / clear true
    for (const [name, snap] of [['Null', null], ['False', false], ['Zero', 0], ['EmptyStr', ''], ['NaN', NaN]]) {
        set(snap, `iSet${name}Snap`);
        get(`iGet${name}Snap`);
        bld(`iBuild${name}Snap`);
        call(ops, 'clearAccountHealthFactors', { token: '0xiss' }, `iClear${name}Snap`);
    }

    // clear 返回矩阵
    set({ state: 'active' });
    call(ops, 'clearAccountHealthFactors', { token: '0xiss' }, 'iClearActive');
    get('iGetAfterClear');
    call(ops, 'clearAccountHealthFactors', { token: '0xiss' }, 'iClearAgain');
    call(ops, 'clearAccountHealthFactors', { token: '0xunknown' }, 'iClearUnknown');
    bld('iBuildAfterClear');

    // token 精确大小写（raw key）
    reg(ops, '0xIssCase', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setAccountHealthFactors', { token: '0xisscase', snapshot: { state: 'deleted' } }, 'iCaseSetLower');
    call(ops, 'buildFactorMap', { token: '0xIssCase', now: T0 + 1000 }, 'iCaseMiss');
    call(ops, 'setAccountHealthFactors', { token: '0xIssCase', snapshot: { state: 'deleted' } }, 'iCaseSetExact');
    call(ops, 'getAccountHealthFactors', { token: '0xIssCase' }, 'iCaseGet');
    call(ops, 'buildFactorMap', { token: '0xIssCase', now: T0 + 1000 }, 'iCaseHit');

    // jsOnly：非规范数值/boolean state（spec §4.3 typed 主路径只保证 string/null/undefined）
    reg(ops, '0xissNum', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    call(ops, 'setAccountHealthFactors', { token: '0xissNum', snapshot: { state: 123 }, jsOnly: true }, 'iJsSetNum');
    call(ops, 'getAccountHealthFactors', { token: '0xissNum', jsOnly: true }, 'iJsGetNum');
    call(ops, 'buildFactorMap', { token: '0xissNum', now: T0 + 1000, jsOnly: true }, 'iJsBuildNum');
    call(ops, 'setAccountHealthFactors', { token: '0xissNum', snapshot: { state: -0 }, jsOnly: true }, 'iJsSetNeg0');
    call(ops, 'buildFactorMap', { token: '0xissNum', now: T0 + 1000, jsOnly: true }, 'iJsBuildNeg0');
    call(ops, 'setAccountHealthFactors', { token: '0xissNum', snapshot: { state: true }, jsOnly: true }, 'iJsSetTrue');
    call(ops, 'buildFactorMap', { token: '0xissNum', now: T0 + 1000, jsOnly: true }, 'iJsBuildTrue');

    return mkDef('fa-t4h-issuer-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: 'issuerAccountState 全值 + 缺失/null/undefined：active/deleted/tweets_gone/unknown→null/state null/{}→own-property $jsUndefined/空串/任意串/非对象 truthy/整体 falsy snapshot；getter 保留 unknown 原值；clear 返回矩阵；token 精确大小写；jsOnly 非规范数值/boolean state',
        ops,
        jsOnlyExpectIds: ['iJsSetNum', 'iJsGetNum', 'iJsBuildNum', 'iJsSetNeg0', 'iJsBuildNeg0', 'iJsSetTrue', 'iJsBuildTrue'],
        notes: 'issuer 非对象 truthy 快照（字符串/数字）读取 .state → undefined（own-property $jsUndefined）为 JS 真值且 typed 可表达（Undefined），非 jsOnly；jsOnly 仅限数值/boolean 非规范 state 透传（spec §4.3）。getAccountHealthFactors 对 unknown 返回原快照供审计，build 投影 unknown→null。',
    });
}

function checkIssuer001(fx) {
    assertEq(dec(fx, 'iClearNever'), false, 'iClearNever');
    assertEq(dec(fx, 'iGetNever'), null, 'iGetNever');
    assertEq(dec(fx, 'iSetEmptyTok'), false, 'iSetEmptyTok');
    assertEq(dec(fx, 'iGetEmptyTok'), null, 'iGetEmptyTok');
    assertEq(dec(fx, 'iClearEmptyTok'), false, 'iClearEmptyTok');
    assertEq(dec(fx, 'iSetActive'), true, 'iSetActive');
    assertDeepEq(dec(fx, 'iGetActive'), { state: 'active', checkedAt: T0 + 1 }, 'iGetActive');
    const ba = dec(fx, 'iBuildActive');
    assertHasProjectionKeys(ba, fx, 'iBuildActive');
    assertEq(ba.issuerAccountState, 'active', 'iBuildActive.state');
    assertEq(dec(fx, 'iBuildDeleted').issuerAccountState, 'deleted', 'iBuildDeleted.state');
    assertEq(dec(fx, 'iBuildTweetsGone').issuerAccountState, 'tweets_gone', 'iBuildTweetsGone.state');
    assertDeepEq(dec(fx, 'iGetUnknown'), { state: 'unknown' }, 'iGetUnknown');
    assertEq(dec(fx, 'iBuildUnknown').issuerAccountState, null, 'iBuildUnknown.state');
    assertDeepEq(dec(fx, 'iGetNullState'), { state: null }, 'iGetNullState');
    assertEq(dec(fx, 'iBuildNullState').issuerAccountState, null, 'iBuildNullState.state');
    assertDeepEq(dec(fx, 'iGetEmptyObj'), {}, 'iGetEmptyObj');
    const beo = dec(fx, 'iBuildEmptyObj');
    assertEq(Object.prototype.hasOwnProperty.call(beo, 'issuerAccountState'), true, 'iBuildEmptyObj own property');
    assertEq(beo.issuerAccountState, undefined, 'iBuildEmptyObj.state undefined');
    assertEq(dec(fx, 'iBuildEmptyStr').issuerAccountState, '', 'iBuildEmptyStr.state');
    assertEq(dec(fx, 'iBuildWeirdStr').issuerAccountState, 'weird_string', 'iBuildWeirdStr.state');
    assertEq(dec(fx, 'iGetNonObjStr'), 'deleted', 'iGetNonObjStr');
    assertEq(dec(fx, 'iBuildNonObjStr').issuerAccountState, undefined, 'iBuildNonObjStr.state');
    assertEq(dec(fx, 'iGetNonObjNum'), 5, 'iGetNonObjNum');
    assertEq(dec(fx, 'iBuildNonObjNum').issuerAccountState, undefined, 'iBuildNonObjNum.state');
    for (const name of ['Null', 'False', 'Zero', 'EmptyStr', 'NaN']) {
        assertEq(dec(fx, `iSet${name}Snap`), true, `iSet${name}Snap`);
        assertEq(dec(fx, `iGet${name}Snap`), null, `iGet${name}Snap`);
        assertEq(dec(fx, `iBuild${name}Snap`).issuerAccountState, null, `iBuild${name}Snap`);
        assertEq(dec(fx, `iClear${name}Snap`), true, `iClear${name}Snap`);
    }
    assertEq(dec(fx, 'iClearActive'), true, 'iClearActive');
    assertEq(dec(fx, 'iGetAfterClear'), null, 'iGetAfterClear');
    assertEq(dec(fx, 'iClearAgain'), false, 'iClearAgain');
    assertEq(dec(fx, 'iClearUnknown'), false, 'iClearUnknown');
    assertEq(dec(fx, 'iBuildAfterClear').issuerAccountState, null, 'iBuildAfterClear');
    assertEq(dec(fx, 'iCaseSetLower'), true, 'iCaseSetLower');
    assertEq(dec(fx, 'iCaseMiss').issuerAccountState, null, 'iCaseMiss');
    assertEq(dec(fx, 'iCaseSetExact'), true, 'iCaseSetExact');
    assertDeepEq(dec(fx, 'iCaseGet'), { state: 'deleted' }, 'iCaseGet');
    assertEq(dec(fx, 'iCaseHit').issuerAccountState, 'deleted', 'iCaseHit');
    // jsOnly JS 真值
    assertEq(dec(fx, 'iJsSetNum'), true, 'iJsSetNum');
    assertDeepEq(dec(fx, 'iJsGetNum'), { state: 123 }, 'iJsGetNum');
    assertEq(dec(fx, 'iJsBuildNum').issuerAccountState, 123, 'iJsBuildNum');
    assertEq(dec(fx, 'iJsSetNeg0'), true, 'iJsSetNeg0');
    assertEq(Object.is(dec(fx, 'iJsBuildNeg0').issuerAccountState, -0), true, 'iJsBuildNeg0 -0');
    assertEq(dec(fx, 'iJsBuildTrue').issuerAccountState, true, 'iJsBuildTrue');
}


// ───────────────────────── 3. fa-t4h-narrative-001 ─────────────────────────

function buildNarrative001() {
    const ops = [];
    // A. 生命周期 / clear 返回矩阵（map null）
    call(ops, 'clearNarrativeFactors', { token: '0xnever' }, 'nClearNever');
    call(ops, 'getNarrativeFactors', { token: '0xnever' }, 'nGetNever');
    call(ops, 'setNarrativeFactors', { token: '', snapshot: { rating: 2 } }, 'nSetEmptyTok');
    call(ops, 'getNarrativeFactors', { token: '' }, 'nGetEmptyTok');
    call(ops, 'clearNarrativeFactors', { token: '' }, 'nClearEmptyTok');

    reg(ops, '0xnar', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    reg(ops, '0xev', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    reg(ops, '0xret', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    reg(ops, '0xNaR', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });
    reg(ops, '0xcfg', { createdAtMs: T0, totalSupply: 1e9, platform: 'fourmeme' });

    // B. set/get/build/clear 整包覆盖
    const p2 = { ...FULL_NARRATIVE_SNAPSHOT };
    call(ops, 'setNarrativeFactors', { token: '0xnar', snapshot: p2 }, 'nSetP2');
    call(ops, 'getNarrativeFactors', { token: '0xnar' }, 'nGetP2');
    call(ops, 'buildFactorMap', { token: '0xnar', now: T0 + 2000 }, 'nBuildP2');
    call(ops, 'setNarrativeFactors', { token: '0xnar', snapshot: null }, 'nSetNull');
    call(ops, 'getNarrativeFactors', { token: '0xnar' }, 'nGetNull');
    call(ops, 'buildFactorMap', { token: '0xnar', now: T0 + 2000 }, 'nBuildNull');
    call(ops, 'clearNarrativeFactors', { token: '0xnar' }, 'nClearNull');
    call(ops, 'clearNarrativeFactors', { token: '0xnar' }, 'nClearAgain');
    call(ops, 'getNarrativeFactors', { token: '0xnar' }, 'nGetAfterClear');
    call(ops, 'setNarrativeFactors', { token: '0xnar', snapshot: false }, 'nSetFalse');
    call(ops, 'getNarrativeFactors', { token: '0xnar' }, 'nGetFalse');
    call(ops, 'buildFactorMap', { token: '0xnar', now: T0 + 2000 }, 'nBuildFalse');
    call(ops, 'clearNarrativeFactors', { token: '0xnar' }, 'nClearFalse');

    // 整包替换：先 rating2 后 rating1（旧 category/superIp 不残留）
    call(ops, 'setNarrativeFactors', { token: '0xnar', snapshot: { ...FULL_NARRATIVE_SNAPSHOT } });
    call(ops, 'setNarrativeFactors', { token: '0xnar', snapshot: { rating: 1, rounds: 2, completedAt: T0, accountOnly: true, inFlight: false } });
    call(ops, 'getNarrativeFactors', { token: '0xnar' }, 'nGetReplaced');
    call(ops, 'buildFactorMap', { token: '0xnar', now: T0 + 50000 }, 'nBuildReplaced');

    // C. token 键精确大小写（raw key，不 lowercase）
    call(ops, 'setNarrativeFactors', { token: '0xnar', snapshot: { rating: 3, rounds: 1, completedAt: T0 } });
    call(ops, 'buildFactorMap', { token: '0xNaR', now: T0 + 50000 }, 'nCaseMiss');
    call(ops, 'setNarrativeFactors', { token: '0xNaR', snapshot: { rating: 3, rounds: 2, completedAt: T0, category: 'case' } });
    call(ops, 'getNarrativeFactors', { token: '0xNaR' }, 'nCaseGet');
    call(ops, 'buildFactorMap', { token: '0xNaR', now: T0 + 50000 }, 'nCaseHit');
    call(ops, 'clearNarrativeFactors', { token: '0xNaR' });

    // D. retryDue 真值表（§5.2 / P3 / P15 / P16）
    const A = { accountOnly: true };
    const cases = [
        ['noSnap', null, T0 + 50000],
        ['p2', { rating: 2, rounds: 1, completedAt: T0 + 1500, accountOnly: false, corpusEmpty: false, inFlight: false, category: 'project', superIp: 1, recognizedEntitySlogan: 0 }, T0 + 2000],
        ['retry1', { rating: 1, rounds: 1, completedAt: T0, accountOnly: true, inFlight: false }, T0 + 50000],
        ['inflightTrue', { rating: 1, rounds: 1, completedAt: T0, accountOnly: true, inFlight: true }, T0 + 50000],
        ['inflightFalseStr', { rating: 1, rounds: 1, completedAt: T0, accountOnly: true, inFlight: 'false' }, T0 + 50000],
        ['inflightNull', { rating: 1, rounds: 1, completedAt: T0, accountOnly: true, inFlight: null }, T0 + 50000],
        ['inflightZero', { rating: 1, rounds: 1, completedAt: T0, accountOnly: true, inFlight: 0 }, T0 + 50000],
        ['inflightMissing', { rating: 1, rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['armsFalse', { rating: 1, rounds: 1, completedAt: T0, accountOnly: false, corpusEmpty: false, inFlight: false }, T0 + 50000],
        ['rating3', { rating: 3, rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['rating9', { rating: 9, rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['ratingStr1', { rating: '1', rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['ratingNull', { rating: null, rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['ratingMissing', { rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['ratingNaN', { rating: NaN, rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['ratingInf', { rating: Infinity, rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['rating0', { rating: 0, rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['ratingTrue', { rating: true, rounds: 1, completedAt: T0, accountOnly: true }, T0 + 50000],
        ['boundary9999', { rating: 1, rounds: 2, completedAt: T0, accountOnly: true }, T0 + 9999],
        ['boundary10000', { rating: 1, rounds: 2, completedAt: T0, accountOnly: true }, T0 + 10000],
        ['noCorpus9999', { rating: 1, rounds: 9, accountOnly: false, corpusEmpty: true, completedAt: T0 }, T0 + 9999],
        ['noCorpus10000', { rating: 1, rounds: 9, accountOnly: false, corpusEmpty: true, completedAt: T0 }, T0 + 10000],
        ['noCorpus10', { rating: 1, rounds: 10, accountOnly: false, corpusEmpty: true, completedAt: T0 }, T0 + 10000],
        ['bothArmsR2', { rating: 1, rounds: 2, accountOnly: true, corpusEmpty: true, completedAt: T0 }, T0 + 10000],
        ['bothArmsR3', { rating: 1, rounds: 3, accountOnly: true, corpusEmpty: true, completedAt: T0 }, T0 + 10000],
        ['accountOnlyNum1', { rating: 1, rounds: 9, accountOnly: 1, corpusEmpty: true, completedAt: T0 }, T0 + 10000],
        ['completedNull', { rating: 1, rounds: 1, completedAt: null, accountOnly: true }, T0 + 50000],
        ['completedNaN', { rating: 1, rounds: 1, completedAt: NaN, accountOnly: true }, T0 + 50000],
        ['completedInf', { rating: 1, rounds: 1, completedAt: Infinity, accountOnly: true }, T0 + 50000],
        ['completedStr', { rating: 1, rounds: 1, completedAt: '1700000000000', accountOnly: true }, T0 + 50000],
        ['completedFuture', { rating: 1, rounds: 1, completedAt: T0 + 100000, accountOnly: true }, T0 + 50000],
        ['roundsNull', { rating: 1, rounds: null, completedAt: T0, accountOnly: true }, T0 + 10000],
        ['roundsUndef', { rating: 1, rounds: undefined, completedAt: T0, accountOnly: true }, T0 + 10000],
        ['roundsMissing', { rating: 1, completedAt: T0, accountOnly: true }, T0 + 10000],
        ['roundsStrEmpty', { rating: 1, rounds: '', completedAt: T0, accountOnly: true }, T0 + 10000],
        ['roundsFalse', { rating: 1, rounds: false, completedAt: T0, accountOnly: true }, T0 + 10000],
        ['roundsNeg0', { rating: 1, rounds: -0, completedAt: T0, accountOnly: true }, T0 + 10000],
        ['roundsNaN', { rating: 1, rounds: NaN, completedAt: T0, accountOnly: true }, T0 + 10000],
        ['roundsStr2', { rating: 1, rounds: '2', completedAt: T0, accountOnly: true }, T0 + 10000],
        ['categoryZero', { rating: 2, rounds: 1, category: 0, superIp: false, recognizedEntitySlogan: '' }, T0 + 50000],
        ['categoryMissing', { rating: 2, rounds: 1 }, T0 + 50000],
        ['categoryNaN', { rating: 2, rounds: 1, category: NaN, superIp: '1', recognizedEntitySlogan: 1 }, T0 + 50000],
        ['nowNaN', { rating: 1, rounds: 1, completedAt: T0, accountOnly: true }, NaN],
        ['nowInf', { rating: 1, rounds: 1, completedAt: T0, accountOnly: true }, Infinity],
    ];
    for (const [name, snap, now] of cases) {
        call(ops, 'setNarrativeFactors', { token: '0xret', snapshot: snap });
        call(ops, 'buildFactorMap', { token: '0xret', now }, `nRet_${name}`);
    }
    call(ops, 'clearNarrativeFactors', { token: '0xret' });

    // E. 事件（67 键投影；retryDue=1）
    call(ops, 'setNarrativeFactors', { token: '0xev', snapshot: { rating: 1, rounds: 1, completedAt: T0, accountOnly: true, inFlight: false } }, 'nEvSet');
    pt(ops, '0xev', { price: 1e-8, ts: T0 + 20000, blk: 100, tx: '0xev_t1' }, null, { emitFactors: true });

    // F. config 四键校验 / defaults / partial / invalid
    call(ops, 'getNarrativeFactorDefaults', {}, 'nDefaults1');
    const cfgBase = { rating: 1, rounds: 1, completedAt: T0, accountOnly: true, inFlight: false };
    const cfgNoCorpus = { rating: 1, rounds: 9, completedAt: T0, accountOnly: false, corpusEmpty: true, inFlight: false };
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgBase });
    call(ops, 'setNarrativeFactorConfig', { cfg: null }, 'nCfgNull');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 9999 }, 'nCfgNull9999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgNull10000');

    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: Infinity, maxAnalyses: 0, noCorpusIntervalMs: Infinity, noCorpusMaxAnalyses: 0 } }, 'nCfgLock');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 1e9 }, 'nCfgLockBuild');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgNoCorpus });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 1e9 }, 'nCfgLockNoCorpus');

    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: 10000, maxAnalyses: 3, noCorpusIntervalMs: 10000, noCorpusMaxAnalyses: 10 } }, 'nCfgRestore');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgBase });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgRestoreCheck');
    call(ops, 'getNarrativeFactorDefaults', {}, 'nDefaultsAfter');

    call(ops, 'setNarrativeFactorConfig', { cfg: { unknownKey: 123, intervalMs: 5000 } }, 'nCfgPartial');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 4999 }, 'nCfgPartial4999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 5000 }, 'nCfgPartial5000');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: { rating: 1, rounds: 2, completedAt: T0, accountOnly: true, inFlight: false } });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 5000 }, 'nCfgPartialR2');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: { rating: 1, rounds: 3, completedAt: T0, accountOnly: true, inFlight: false } });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 5000 }, 'nCfgPartialR3');

    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: 0.5 } }, 'nCfgHalf');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgBase });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 }, 'nCfgHalf0');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 1 }, 'nCfgHalf1');

    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: 10000, maxAnalyses: 3, noCorpusIntervalMs: 10000, noCorpusMaxAnalyses: 10 } }, 'nCfgRestore2');

    // invalid 批 1：0 / 负数 / -Infinity / 小数
    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: 0, maxAnalyses: -1, noCorpusIntervalMs: -Infinity, noCorpusMaxAnalyses: 1.5 } }, 'nCfgInv1');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 9999 }, 'nCfgInv1_9999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv1_10000');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: { rating: 1, rounds: 2, completedAt: T0, accountOnly: true, inFlight: false } });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv1_r2');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: { rating: 1, rounds: 3, completedAt: T0, accountOnly: true, inFlight: false } });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv1_r3');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgNoCorpus });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 9999 }, 'nCfgInv1_nc9999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv1_nc10000');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: { rating: 1, rounds: 10, completedAt: T0, accountOnly: false, corpusEmpty: true, inFlight: false } });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv1_nc10');

    // invalid 批 2：NaN / 小数 / 字符串
    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: NaN, maxAnalyses: 1.5, noCorpusIntervalMs: 'x', noCorpusMaxAnalyses: '2' } }, 'nCfgInv2');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgBase });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 9999 }, 'nCfgInv2_9999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv2_10000');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: { rating: 1, rounds: 2, completedAt: T0, accountOnly: true, inFlight: false } });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv2_r2');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgNoCorpus });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 9999 }, 'nCfgInv2_nc9999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv2_nc10000');

    // invalid 批 3：负 interval / max Infinity / noCorpus 0 / 负 max
    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: -5, maxAnalyses: Infinity, noCorpusIntervalMs: 0, noCorpusMaxAnalyses: -1 } }, 'nCfgInv3');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgBase });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 9999 }, 'nCfgInv3_9999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv3_10000');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: { rating: 1, rounds: 1000, completedAt: T0, accountOnly: true, inFlight: false } });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv3_r1000');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgNoCorpus });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 9999 }, 'nCfgInv3_nc9999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv3_nc10000');

    // invalid 批 4：boolean / null 类型
    call(ops, 'setNarrativeFactorConfig', { cfg: { intervalMs: true, maxAnalyses: true, noCorpusIntervalMs: null, noCorpusMaxAnalyses: null } }, 'nCfgInv4');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgBase });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 9999 }, 'nCfgInv4_9999');
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv4_10000');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgNoCorpus });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgInv4_nc10000');

    // falsy cfg no-op + 缺省 cfg（op 无 cfg 字段）
    call(ops, 'setNarrativeFactorConfig', { cfg: 0 }, 'nCfgZero');
    call(ops, 'setNarrativeFactorConfig', {}, 'nCfgMissing');
    call(ops, 'setNarrativeFactors', { token: '0xcfg', snapshot: cfgBase });
    call(ops, 'buildFactorMap', { token: '0xcfg', now: T0 + 10000 }, 'nCfgZeroCheck');
    call(ops, 'getNarrativeFactorDefaults', {}, 'nDefaultsEnd');

    return mkDef('fa-t4h-narrative-001', {
        scope: 'independent',
        requires: ['T4a'],
        description: '叙事 6 键全值 + 生命周期：set/get/clear/整包替换/精确大小写 token；retryDue 真值表（rating 严格===1、inFlight 非 true、accountOnly/corpusEmpty 严格 true、双臂优先、rounds null/undefined/空串/false/-0/NaN/字符串、completedAt 非 finite、9999/10000 边界、future、now NaN/Inf、$jsNumber/$jsUndefined 编码）；config 四键独立校验（默认值/Infinity 锁死/0.5 小数/部分注入/未知键忽略/四组非法拒绝/默认值副本）；事件 67 键投影',
        ops,
        eventsExpectCount: 1,
        notes: '叙事 6 键投影公式逐字按 spec §4.2；rounds 比较用 snapshot 原始值（null→0 可<；undefined→NaN 恒 false），输出用 ?? 0（null/undefined→0，其余保留含 -0/空串/false）。config 为模块级且跨 fixture 重新加载：本 fixture 顺序为 默认→锁死→恢复→部分→0.5→恢复→四组非法→falsy；getNarrativeFactorDefaults 在配置变更前后多次调用均回默认对象（值不变锁默认真相源；返回浅拷贝的外部 mutation 语义因 spec §7.2 无对应 mutation op 未单列，Rust 值返回天然为副本）。事件经 processTick emitFactors=true 录制（retryDue=1）。',
    });
}

function checkNarrative001(fx) {
    // 生命周期
    assertEq(dec(fx, 'nClearNever'), false, 'nClearNever');
    assertEq(dec(fx, 'nGetNever'), null, 'nGetNever');
    assertEq(dec(fx, 'nSetEmptyTok'), false, 'nSetEmptyTok');
    assertEq(dec(fx, 'nGetEmptyTok'), null, 'nGetEmptyTok');
    assertEq(dec(fx, 'nClearEmptyTok'), false, 'nClearEmptyTok');
    assertEq(dec(fx, 'nSetP2'), true, 'nSetP2');
    const getP2 = dec(fx, 'nGetP2');
    assertDeepEq(getP2, FULL_NARRATIVE_SNAPSHOT, 'nGetP2');
    const bP2 = dec(fx, 'nBuildP2');
    assertHasProjectionKeys(bP2, fx, 'nBuildP2');
    assertEq(bP2.narrativeRating, 2, 'nBuildP2.rating');
    assertEq(bP2.narrativeRounds, 1, 'nBuildP2.rounds');
    assertEq(bP2.narrativeCategory, 'project', 'nBuildP2.category');
    assertEq(bP2.narrativeSuperIp, 1, 'nBuildP2.superIp');
    assertEq(bP2.narrativeSuperIpSlogan, 0, 'nBuildP2.slogan');
    assertEq(bP2.narrativeRetryDue, 0, 'nBuildP2.retryDue');
    assertEq(dec(fx, 'nSetNull'), true, 'nSetNull');
    assertEq(dec(fx, 'nGetNull'), null, 'nGetNull');
    const bNull = dec(fx, 'nBuildNull');
    assertEq(bNull.narrativeRating, null, 'nBuildNull.rating');
    assertEq(bNull.narrativeRounds, 0, 'nBuildNull.rounds');
    assertEq(bNull.narrativeCategory, null, 'nBuildNull.category');
    assertEq(bNull.narrativeSuperIp, null, 'nBuildNull.superIp');
    assertEq(bNull.narrativeSuperIpSlogan, null, 'nBuildNull.slogan');
    assertEq(bNull.narrativeRetryDue, 0, 'nBuildNull.retryDue');
    assertEq(dec(fx, 'nClearNull'), true, 'nClearNull');
    assertEq(dec(fx, 'nClearAgain'), false, 'nClearAgain');
    assertEq(dec(fx, 'nGetAfterClear'), null, 'nGetAfterClear');
    assertEq(dec(fx, 'nSetFalse'), true, 'nSetFalse');
    assertEq(dec(fx, 'nGetFalse'), null, 'nGetFalse');
    assertEq(dec(fx, 'nBuildFalse').narrativeRating, null, 'nBuildFalse.rating');
    assertEq(dec(fx, 'nClearFalse'), true, 'nClearFalse');
    assertDeepEq(dec(fx, 'nGetReplaced'), { rating: 1, rounds: 2, completedAt: T0, accountOnly: true, inFlight: false }, 'nGetReplaced');
    const bRepl = dec(fx, 'nBuildReplaced');
    assertEq(bRepl.narrativeRating, 1, 'nBuildReplaced.rating');
    assertEq(bRepl.narrativeRounds, 2, 'nBuildReplaced.rounds');
    assertEq(bRepl.narrativeCategory, null, 'nBuildReplaced.category');
    assertEq(bRepl.narrativeSuperIp, null, 'nBuildReplaced.superIp');
    assertEq(bRepl.narrativeRetryDue, 1, 'nBuildReplaced.retryDue');
    // 大小写
    assertEq(dec(fx, 'nCaseMiss').narrativeRating, null, 'nCaseMiss');
    assertDeepEq(dec(fx, 'nCaseGet'), { rating: 3, rounds: 2, completedAt: T0, category: 'case' }, 'nCaseGet');
    const caseHit = dec(fx, 'nCaseHit');
    assertEq(caseHit.narrativeRating, 3, 'nCaseHit.rating');
    assertEq(caseHit.narrativeRounds, 2, 'nCaseHit.rounds');
    assertEq(caseHit.narrativeCategory, 'case', 'nCaseHit.category');
    // retryDue 表期望：[rating, rounds, retryDue]（rounds 用 Object.is 支持 -0）
    const S = (k) => dec(fx, `nRet_${k}`);
    const expectCase = (k, rating, rounds, retry) => {
        const v = S(k);
        assertEq(v.narrativeRating, rating, `nRet_${k}.rating`);
        if (typeof rounds === 'number' && Number.isNaN(rounds)) assertEq(Number.isNaN(v.narrativeRounds), true, `nRet_${k}.rounds NaN`);
        else assertEq(v.narrativeRounds, rounds, `nRet_${k}.rounds`);
        assertEq(v.narrativeRetryDue, retry, `nRet_${k}.retryDue`);
    };
    expectCase('noSnap', null, 0, 0);
    expectCase('p2', 2, 1, 0);
    expectCase('retry1', 1, 1, 1);
    expectCase('inflightTrue', 1, 1, 0);
    expectCase('inflightFalseStr', 1, 1, 1);
    expectCase('inflightNull', 1, 1, 1);
    expectCase('inflightZero', 1, 1, 1);
    expectCase('inflightMissing', 1, 1, 1);
    expectCase('armsFalse', 1, 1, 0);
    expectCase('rating3', 3, 1, 0);
    expectCase('rating9', 9, 1, 0);
    expectCase('ratingStr1', '1', 1, 0);
    expectCase('ratingNull', null, 1, 0);
    expectCase('ratingMissing', null, 1, 0);
    expectCase('ratingNaN', NaN, 1, 0);
    expectCase('ratingInf', Infinity, 1, 0);
    expectCase('rating0', 0, 1, 0);
    expectCase('ratingTrue', true, 1, 0);
    expectCase('boundary9999', 1, 2, 0);
    expectCase('boundary10000', 1, 2, 1);
    expectCase('noCorpus9999', 1, 9, 0);
    expectCase('noCorpus10000', 1, 9, 1);
    expectCase('noCorpus10', 1, 10, 0);
    expectCase('bothArmsR2', 1, 2, 1);
    expectCase('bothArmsR3', 1, 3, 0);
    expectCase('accountOnlyNum1', 1, 9, 1);
    expectCase('completedNull', 1, 1, 0);
    expectCase('completedNaN', 1, 1, 0);
    expectCase('completedInf', 1, 1, 0);
    expectCase('completedStr', 1, 1, 0);
    expectCase('completedFuture', 1, 1, 0);
    expectCase('roundsNull', 1, 0, 1);
    expectCase('roundsUndef', 1, 0, 0);
    expectCase('roundsMissing', 1, 0, 0);
    expectCase('roundsStrEmpty', 1, '', 1);
    expectCase('roundsFalse', 1, false, 1);
    expectCase('roundsNeg0', 1, -0, 1);
    assertEq(Object.is(S('roundsNeg0').narrativeRounds, -0), true, 'roundsNeg0 -0');
    expectCase('roundsNaN', 1, NaN, 0);
    expectCase('roundsStr2', 1, '2', 1);
    const cz = S('categoryZero');
    assertEq(cz.narrativeRating, 2, 'categoryZero.rating');
    assertEq(cz.narrativeCategory, 0, 'categoryZero.category');
    assertEq(cz.narrativeSuperIp, false, 'categoryZero.superIp');
    assertEq(cz.narrativeSuperIpSlogan, '', 'categoryZero.slogan');
    const cm = S('categoryMissing');
    assertEq(cm.narrativeCategory, null, 'categoryMissing.category');
    assertEq(cm.narrativeSuperIp, null, 'categoryMissing.superIp');
    assertEq(cm.narrativeSuperIpSlogan, null, 'categoryMissing.slogan');
    const cn = S('categoryNaN');
    assertEq(Number.isNaN(cn.narrativeCategory), true, 'categoryNaN.category');
    assertEq(cn.narrativeSuperIp, '1', 'categoryNaN.superIp');
    assertEq(cn.narrativeSuperIpSlogan, 1, 'categoryNaN.slogan');
    expectCase('nowNaN', 1, 1, 0);
    expectCase('nowInf', 1, 1, 1);

    // 事件
    assertEq(fx.events.length, 1, 'narrative events');
    const ev = decode(fx.events[0]);
    assertHasProjectionKeys(ev.factors, fx, 'narrative event');
    assertEq(ev.factors.narrativeRating, 1, 'narrative event.rating');
    assertEq(ev.factors.narrativeRounds, 1, 'narrative event.rounds');
    assertEq(ev.factors.narrativeRetryDue, 1, 'narrative event.retryDue');

    // defaults
    const defs = { intervalMs: 10000, maxAnalyses: 3, noCorpusIntervalMs: 10000, noCorpusMaxAnalyses: 10 };
    assertDeepEq(dec(fx, 'nDefaults1'), defs, 'nDefaults1');
    assertDeepEq(dec(fx, 'nDefaultsAfter'), defs, 'nDefaultsAfter');
    assertDeepEq(dec(fx, 'nDefaultsEnd'), defs, 'nDefaultsEnd');
    assertEq(dec(fx, 'nCfgNull'), undefined, 'nCfgNull');
    assertEq(dec(fx, 'nCfgNull9999').narrativeRetryDue, 0, 'nCfgNull9999');
    assertEq(dec(fx, 'nCfgNull10000').narrativeRetryDue, 1, 'nCfgNull10000');
    assertEq(dec(fx, 'nCfgLock'), undefined, 'nCfgLock');
    assertEq(dec(fx, 'nCfgLockBuild').narrativeRetryDue, 0, 'nCfgLockBuild');
    assertEq(dec(fx, 'nCfgLockNoCorpus').narrativeRetryDue, 0, 'nCfgLockNoCorpus');
    assertEq(dec(fx, 'nCfgRestore'), undefined, 'nCfgRestore');
    assertEq(dec(fx, 'nCfgRestoreCheck').narrativeRetryDue, 1, 'nCfgRestoreCheck');
    assertEq(dec(fx, 'nCfgPartial'), undefined, 'nCfgPartial');
    assertEq(dec(fx, 'nCfgPartial4999').narrativeRetryDue, 0, 'nCfgPartial4999');
    assertEq(dec(fx, 'nCfgPartial5000').narrativeRetryDue, 1, 'nCfgPartial5000');
    assertEq(dec(fx, 'nCfgPartialR2').narrativeRetryDue, 1, 'nCfgPartialR2');
    assertEq(dec(fx, 'nCfgPartialR3').narrativeRetryDue, 0, 'nCfgPartialR3');
    assertEq(dec(fx, 'nCfgHalf'), undefined, 'nCfgHalf');
    assertEq(dec(fx, 'nCfgHalf0').narrativeRetryDue, 0, 'nCfgHalf0');
    assertEq(dec(fx, 'nCfgHalf1').narrativeRetryDue, 1, 'nCfgHalf1');
    assertEq(dec(fx, 'nCfgRestore2'), undefined, 'nCfgRestore2');
    assertEq(dec(fx, 'nCfgInv1'), undefined, 'nCfgInv1');
    assertEq(dec(fx, 'nCfgInv1_9999').narrativeRetryDue, 0, 'nCfgInv1_9999');
    assertEq(dec(fx, 'nCfgInv1_10000').narrativeRetryDue, 1, 'nCfgInv1_10000');
    assertEq(dec(fx, 'nCfgInv1_r2').narrativeRetryDue, 1, 'nCfgInv1_r2');
    assertEq(dec(fx, 'nCfgInv1_r3').narrativeRetryDue, 0, 'nCfgInv1_r3');
    assertEq(dec(fx, 'nCfgInv1_nc9999').narrativeRetryDue, 0, 'nCfgInv1_nc9999');
    assertEq(dec(fx, 'nCfgInv1_nc10000').narrativeRetryDue, 1, 'nCfgInv1_nc10000');
    assertEq(dec(fx, 'nCfgInv1_nc10').narrativeRetryDue, 0, 'nCfgInv1_nc10');
    assertEq(dec(fx, 'nCfgInv2'), undefined, 'nCfgInv2');
    assertEq(dec(fx, 'nCfgInv2_9999').narrativeRetryDue, 0, 'nCfgInv2_9999');
    assertEq(dec(fx, 'nCfgInv2_10000').narrativeRetryDue, 1, 'nCfgInv2_10000');
    assertEq(dec(fx, 'nCfgInv2_r2').narrativeRetryDue, 1, 'nCfgInv2_r2');
    assertEq(dec(fx, 'nCfgInv2_nc9999').narrativeRetryDue, 0, 'nCfgInv2_nc9999');
    assertEq(dec(fx, 'nCfgInv2_nc10000').narrativeRetryDue, 1, 'nCfgInv2_nc10000');
    assertEq(dec(fx, 'nCfgInv3'), undefined, 'nCfgInv3');
    assertEq(dec(fx, 'nCfgInv3_9999').narrativeRetryDue, 0, 'nCfgInv3_9999');
    assertEq(dec(fx, 'nCfgInv3_10000').narrativeRetryDue, 1, 'nCfgInv3_10000');
    assertEq(dec(fx, 'nCfgInv3_r1000').narrativeRetryDue, 0, 'nCfgInv3_r1000');
    assertEq(dec(fx, 'nCfgInv3_nc9999').narrativeRetryDue, 0, 'nCfgInv3_nc9999');
    assertEq(dec(fx, 'nCfgInv3_nc10000').narrativeRetryDue, 1, 'nCfgInv3_nc10000');
    assertEq(dec(fx, 'nCfgInv4'), undefined, 'nCfgInv4');
    assertEq(dec(fx, 'nCfgInv4_9999').narrativeRetryDue, 0, 'nCfgInv4_9999');
    assertEq(dec(fx, 'nCfgInv4_10000').narrativeRetryDue, 1, 'nCfgInv4_10000');
    assertEq(dec(fx, 'nCfgInv4_nc10000').narrativeRetryDue, 1, 'nCfgInv4_nc10000');
    assertEq(dec(fx, 'nCfgZero'), undefined, 'nCfgZero');
    assertEq(dec(fx, 'nCfgMissing'), undefined, 'nCfgMissing');
    assertEq(dec(fx, 'nCfgZeroCheck').narrativeRetryDue, 1, 'nCfgZeroCheck');
}


const BUILDERS = [
    buildDefault001,
    buildProjections001,
    buildNarrative001,
    buildIssuer001,
    buildCheat001,
    buildBpHolder001,
    buildCheatAnchor001,
    buildFactorPreBuy001,
    buildMalformed001,
    buildSharedLifecycle001,
    buildNeededKeys001,
    buildKeys001,
    buildPrefilter001,
    buildRandom001,
    buildRandom002,
];

const CHECKS = {
    'fa-t4h-default-001': checkDefault001,
    'fa-t4h-projections-001': checkProjections001,
    'fa-t4h-narrative-001': checkNarrative001,
    'fa-t4h-issuer-001': checkIssuer001,
    'fa-t4h-cheat-001': checkCheat001,
    'fa-t4h-bpholder-001': checkBpHolder001,
    'fa-t4h-cheat-anchor-001': checkCheatAnchor001,
    'fa-t4h-factorprebuy-001': checkFactorPreBuy001,
    'fa-t4h-malformed-001': checkMalformed001,
    'fa-t4h-shared-lifecycle-001': checkSharedLifecycle001,
    'fa-t4h-neededkeys-001': checkNeededKeys001,
    'fa-t4h-keys-001': checkKeys001,
    'fa-t4h-prefilter-001': checkPrefilter001,
    'fa-t4h-random-001': checkRandomT4h,
    'fa-t4h-random-002': checkRandomT4h,
};

// ───────────────────────── main ─────────────────────────

function main() {
    if (T4H_KEY_HASH !== EXPECTED_T4H_KEY_HASH) throw new Error(`67 键 sha256 不符: ${T4H_KEY_HASH}`);
    if (DEFAULT_ZERO_KEYS.length !== 5 || DEFAULT_NULL_KEYS.length !== 62) {
        throw new Error('默认 golden 5/62 分组长度异常');
    }
    for (const k of DEFAULT_ZERO_KEYS) {
        if (!T4H_KEYS.includes(k)) throw new Error(`默认 0 组键不在 67 键清单: ${k}`);
    }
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
            console.log('用法: node scripts/rust-parity/record-fa-t4h-fixtures.cjs [--out <dir>] [--only <id,...>] [--check]');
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

    const byId = (id) => {
        const f = fixtures.find((x) => x.fixtureId === id);
        if (!f) throw new Error(`缺 fixture ${id}`);
        return f;
    };
    for (const fx of fixtures) {
        const chk = CHECKS[fx.fixtureId];
        if (chk) chk(fx);
    }

    if (only === null) {
        // 投影并集覆盖 67 键
        const union = new Set();
        for (const fx of fixtures) {
            for (const [eid, enc] of Object.entries(fx.expect)) {
                if (fx.jsOnlyExpectIds.includes(eid)) continue;
                const op = decode(fx.ops).find((o) => o.expectId === eid);
                let v = decode(enc);
                if (op && op.op === 'processTick' && v && v.factors) v = v.factors;
                if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Set)) {
                    for (const k of T4H_KEYS) if (Object.prototype.hasOwnProperty.call(v, k)) union.add(k);
                }
            }
            for (const evEnc of fx.events) {
                const ev = decode(evEnc);
                for (const k of T4H_KEYS) if (Object.prototype.hasOwnProperty.call(ev.factors, k)) union.add(k);
            }
        }
        for (const k of T4H_KEYS) {
            if (!union.has(k)) throw new Error(`T4h 投影并集缺 ${k}`);
        }
    }

    const verb = checkMode ? '校验一致' : '录制完成';
    console.log(`M1-T4h fixtures ${verb}：${fixtures.length} 个文件 -> ${path.relative(ROOT, outDir)}/`);
    console.log(`67 键 sha256 = ${T4H_KEY_HASH}（与 spec 一致）`);
    let totalOps = 0, totalExpect = 0, totalEvents = 0, totalJsOnly = 0;
    for (const s of summary) {
        totalOps += s.ops; totalExpect += s.expectIds; totalEvents += s.events; totalJsOnly += s.jsOnly;
        console.log(`  ${s.id}: scope=${s.scope} requires=[${s.requires.join(',')}] ops=${s.ops} expectIds=${s.expectIds} events=${s.events} projKeys=${s.projectionKeys} jsOnly=${s.jsOnly} oracleCalls=${s.oracleCalls}`);
    }
    console.log(`合计：${fixtures.length} fixtures / ${totalOps} ops / ${totalExpect} expectIds / ${totalEvents} events / ${totalJsOnly} jsOnlyExpectIds`);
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
    T0, FM, cfg, sharedInit, tickOf, mkDef,
};
