'use strict';
/**
 * M1-T4i FourMemeFactorAggregator cross-slice fixture harness（零 DB 零网络）。
 *
 * 对照 docs/rust-migration/specs/richer-fa/M1-T4i-spec.md（QA PASS r2）与
 * docs/rust-migration/gates/qa-m1-spec-review-T4i.md §6：
 *   - T4i 0 新键：校验 490 键全集完整性、neededKeys 完整/子集路径、buildTriggerFactorMap、
 *     getFactorKeys（含 preFilter 出窗 23）、preFilter/shouldSkipTickBuild/emitFactors、
 *     消费侧 collectFactorKeys/extractBuyRangeFromCondition/evaluateTri/deriveTriggerKeys。
 *   - 结果投影（spec §10.2 item 1）：缺省输出结果对象的全部自有键（不因键缺失 throw；
 *     undefined 值经 codec 编码为 $jsUndefined），并额外输出 keySetSorted（排序键数组）。
 *     空因子表 => { keySetSorted: [] }；null => null。
 *   - 事件：{instance,name,tokenAddress,tick,factors:<同一 all-own+keySetSorted>,factorsKeyCount}
 *   - getFactorKeys：记录 JS 实际 fullKeyCount/fullKeysSha256 到 jsOracle；可选
 *     fullKeysSorted/fullKeysInsertionOrder（includeFullFactorKeys 或 op.includeFullKeys）；
 *     期望为 sorted $jsSet（490 / preFilter 出窗 23）。
 *   - ops：newFa/useInstance/resetShared + T4i 清单（见 _runInstanceOp switch）。
 *     全部真实 JS 入口；jsOnly 边界由 recorder 标记 jsOnlyExpectIds（Rust harness 跳过）。
 *
 * 复用既有 harness 工具（只读 require，不改动既有文件）：
 *   fa-t4a-fixture-harness.cjs（loadFreshFA/encode/decode/validateEncoded/sha256/ROSTER_SETTERS）
 *   fa-t4f-fixture-harness.cjs（ALL_STATE_FIELDS/DEFAULT_STATE_FIELDS 起点）
 *   fa-t4h-fixture-harness.cjs（T4H_KEYS/T4H_KEY_HASH 跨切片投影）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const H = require('./fa-t4a-fixture-harness.cjs');
const F = require('./fa-t4f-fixture-harness.cjs');
const TH = require('./fa-t4h-fixture-harness.cjs');
const {
    ROOT, FA_PATH, ROSTER_SETTERS, loadFreshFA, encode, decode, validateEncoded, sha256,
} = H;

const CONDITION_EVALUATOR_PATH = path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js');

const FULL_KEYS_SHA256 = '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039';
const EMPTY_KEYS_SHA256 = sha256('');

const T4I_SLICE_KEYS = Object.freeze([]);
const T4H_KEYS = TH.T4H_KEYS;
const T4H_KEY_HASH = TH.T4H_KEY_HASH;

const T4I_EXTRA_STATE_FIELDS = Object.freeze([
    '_organicShapeLastMs', '_organicShapeLastEvalMs',
    '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs',
    '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs',
    '_priceSeries', '_holderSeries', '_holderExSniperStartBlock',
    '_holderHistorySnapshots', '_dipState', '_shakeoutState', '_blockLiqMap',
    '_entrySmallSellBlocks', '_walletNetTokens', '_buyerVolume',
    '_blockBuyWalletsAll', '_blockBuyBnbAll', '_maxBuyBlockWallets',
    '_famousSellEvents', '_smartSellEvents', '_positions', '_lastPositionKey',
]);

const ALL_STATE_FIELDS = new Set([
    ...F.ALL_STATE_FIELDS,
    ...T4I_EXTRA_STATE_FIELDS,
]);

const DEFAULT_STATE_FIELDS = Object.freeze(
    [...new Set([...F.T4F_DEFAULT_STATE_FIELDS, ...T4I_EXTRA_STATE_FIELDS])],
);

function hasOwn(obj, k) {
    return Object.prototype.hasOwnProperty.call(obj, k);
}

/** T4i 投影：全部自有键 + keySetSorted（辅助键，不参与 factor 键集）。 */
function projectAllWithKeySet(factors, label) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object' || Array.isArray(factors)) {
        throw new Error(`projectAllWithKeySet${label ? `(${label})` : ''}: factors 非对象 (${typeof factors})`);
    }
    const keys = Object.keys(factors);
    const out = {};
    for (const k of keys) out[k] = factors[k];
    out.keySetSorted = keys.slice().sort();
    return out;
}

function projectEventTick(t) {
    return {
        token_address: t.token_address,
        trade_type: t.trade_type,
        price_bnb: t.price_bnb,
        price_usd: t.price_usd,
        block_number: t.block_number,
        timestamp: t.timestamp,
        tx_hash: t.tx_hash,
        log_index: t.log_index,
    };
}

function roundtripJson(v) {
    return JSON.parse(JSON.stringify(v));
}

function cloneValue(v) {
    if (typeof structuredClone === 'function') return structuredClone(v);
    return decode(encode(v));
}

/** 读取 FA 源码私有常量 `_SUBSET_FAST_KEY_LIST`（仅录制 oracle/元数据，不是 JS API）。 */
function readSubsetFastKeysFromSource() {
    const src = fs.readFileSync(FA_PATH, 'utf8');
    const m = src.match(/const _SUBSET_FAST_KEY_LIST = \[([\s\S]*?)\n\];/);
    if (!m) throw new Error('readSubsetFastKeysFromSource: 找不到 _SUBSET_FAST_KEY_LIST');
    const keys = [];
    for (const line of m[1].split('\n')) {
        const code = line.replace(/\/\/.*$/, '');
        for (const mm of code.matchAll(/'([^']*)'/g)) keys.push(mm[1]);
    }
    return keys;
}

/** JS oracle：空实例 getFactorKeys 排序全集（实时调用 FA，不手写清单）。 */
function getAllFactorKeys() {
    const FA = loadFreshFA();
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    return [...fa.getFactorKeys()].sort();
}

/** JS 静态导出常量（TRIGGER_CHEAP_KEYS / ORGANIC_SHAPE_DEPENDENCY_KEYS）。 */
function getExportKeys() {
    const FA = loadFreshFA();
    const cheap = [...FA.TRIGGER_CHEAP_KEYS];
    const organic = [...FA.ORGANIC_SHAPE_DEPENDENCY_KEYS];
    return {
        triggerCheapKeys: cheap,
        organicDependencyKeys: organic,
        triggerCheapKeyCount: cheap.length,
        triggerCheapKeySha256: sha256([...cheap].sort().join('\n')),
        organicDependencyKeyCount: organic.length,
        organicDependencyKeySha256: sha256([...organic].sort().join('\n')),
    };
}

function conditionArg(op) {
    if (op.asAst === true) {
        if (typeof op.cond !== 'string') throw new Error('[harness] asAst 需 op.cond 为字符串');
        const { ConditionEvaluator } = require(CONDITION_EVALUATOR_PATH);
        return new ConditionEvaluator().parseCondition(op.cond);
    }
    if (op.condAst !== undefined) return op.condAst;
    return op.cond;
}

class FaT4iFixtureRunner {
    constructor(def, options = {}) {
        this.def = def;
        this.slice = options.slice || def.slice || 'M1-T4i';
        if (this.slice !== 'M1-T4i') throw new Error(`[harness] 未知 slice: ${this.slice}`);
        this.FA = loadFreshFA();
        const sharedFeed = !!(def.shared && def.shared.marketFeedEnabled);
        this.FA.setMarketFeedEnabled(sharedFeed);
        this.instances = new Map();
        this.nameOf = new Map();
        this.active = null;
        this.clockTarget = null;
        this.nowOverride = null;
        this.events = [];
        this.expect = {};
        this.oracleGetFactorKeys = [];
        this.epoch = 1;
        this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-t4i-'));
        this._origDateNow = Date.now;

        this._createInstance('default', def.config, def.clock && def.clock.nowMs);
        this._applyShared(def.shared || {});
    }

    _resolveTmp(p) {
        if (typeof p !== 'string') return p;
        return p.replace(/^__TMP__/, this.tmpDir);
    }

    _createInstance(name, cfg, clockNowMs) {
        const rec = {
            fa: null,
            ctor: this.FA,
            clockNowMs: clockNowMs !== undefined ? clockNowMs : (this.def.clock && this.def.clock.nowMs),
            warnings: [],
            epoch: this.epoch,
        };
        const logger = {
            info() {}, error() {}, debug() {},
            warn: (m) => { rec.warnings.push(String(m)); },
        };
        const rawCfg = cfg === undefined ? cloneValue(this.def.config) : cloneValue(cfg);
        if (rawCfg && typeof rawCfg.flapP0CachePath === 'string') {
            rawCfg.flapP0CachePath = this._resolveTmp(rawCfg.flapP0CachePath);
        }
        const fa = new this.FA(rawCfg, logger);
        rec.fa = fa;
        fa.on('factorsUpdated', (payload) => {
            this.events.push({
                instance: name,
                name: 'factorsUpdated',
                tokenAddress: payload.tokenAddress,
                tick: projectEventTick(payload.tick),
                factors: projectAllWithKeySet(payload.factors, `event:${name}`),
                factorsKeyCount: Object.keys(payload.factors || {}).length,
            });
        });
        this.instances.set(name, rec);
        this.nameOf.set(fa, name);
        this.active = name;
        return rec;
    }

    _applyShared(shared) {
        const defRec = this.instances.get('default');
        if (shared.freshWalletProfiles !== null && shared.freshWalletProfiles !== undefined) {
            let wr;
            if (shared.freshWalletProfiles instanceof Map) wr = shared.freshWalletProfiles;
            else if (Array.isArray(shared.freshWalletProfiles)) wr = new Map(shared.freshWalletProfiles);
            else throw new Error('shared.freshWalletProfiles 须为 null / Map / pairs 数组');
            defRec.fa.setFreshWalletProfiles(wr);
        }
        if (shared.sybilClusters !== null && shared.sybilClusters !== undefined) {
            this.FA.setSybilClustersForTest(new Set(shared.sybilClusters));
        }
        const rosters = shared.rosters || {};
        for (const [key, setterName] of Object.entries(ROSTER_SETTERS)) {
            if (!hasOwn(rosters, key)) continue;
            const v = rosters[key];
            if (v === null || v === undefined) continue;
            if (key === 'famousBehavior') {
                let map;
                if (v instanceof Map) map = v;
                else if (Array.isArray(v)) map = new Map(v);
                else map = new Map(Object.entries(v));
                this.FA[setterName](map);
            } else {
                this.FA[setterName](new Set(v));
            }
        }
    }

    _target(op) {
        const name = op.instance || this.active;
        const rec = this.instances.get(name);
        if (!rec) throw new Error(`[harness] 实例不存在: ${name}`);
        if (rec.epoch !== this.epoch) {
            throw new Error(`[harness] resetShared 后禁止复用旧实例 ${name}（须重新 newFa）`);
        }
        return { name, rec };
    }

    _currentNow() {
        if (this.nowOverride !== null) return this.nowOverride;
        const name = this.clockTarget || this.active;
        const rec = this.instances.get(name);
        if (rec && typeof rec.clockNowMs === 'number') return rec.clockNowMs;
        return (this.def.clock && this.def.clock.nowMs) || 0;
    }

    _effectiveNow(op, rec) {
        if (op.now !== undefined) return op.now;
        if (typeof rec.clockNowMs === 'number') return rec.clockNowMs;
        return (this.def.clock && this.def.clock.nowMs) || 0;
    }

    run() {
        const origDateNow = Date.now;
        Date.now = () => this._currentNow();
        try {
            for (let i = 0; i < this.def.ops.length; i++) {
                const op = this.def.ops[i];
                if (!op || typeof op.op !== 'string') throw new Error(`[harness] ops[${i}] 非法`);
                let result;
                let thrown = null;
                try {
                    result = this._runOp(op);
                } catch (e) {
                    thrown = e;
                }
                if (op.expectId !== undefined) {
                    if (thrown) {
                        this.expect[op.expectId] = encode(thrown instanceof Error ? thrown : new Error(String(thrown)));
                    } else {
                        this.expect[op.expectId] = encode(result);
                    }
                } else if (thrown) {
                    throw new Error(`[harness] op[${i}] ${op.op} 未声明 expectId 但抛错: ${thrown && thrown.message}`);
                }
            }
        } finally {
            Date.now = origDateNow;
        }
        return this;
    }

    _runOp(op) {
        const kind = op.op;
        if (kind === 'newFa') {
            const name = op.instance || 'default';
            this._createInstance(name, op.config, op.clockNowMs);
            return undefined;
        }
        if (kind === 'useInstance') {
            const rec = this.instances.get(op.instance);
            if (!rec) throw new Error(`[harness] useInstance 不存在: ${op.instance}`);
            if (rec.epoch !== this.epoch) {
                throw new Error(`[harness] resetShared 后禁止复用旧实例 ${op.instance}`);
            }
            this.active = op.instance;
            return undefined;
        }
        if (kind === 'resetShared') {
            const old = this.FA;
            old.setFreshWalletProfiles(null);
            old.setMarketFeedEnabled(false);
            old.setSybilClustersForTest(null);
            for (const setterName of Object.values(ROSTER_SETTERS)) old[setterName](null);
            this.FA = loadFreshFA();
            this.FA.setMarketFeedEnabled(false);
            this.epoch++;
            return undefined;
        }

        const prevClockTarget = this.clockTarget;
        const prevNowOverride = this.nowOverride;
        try {
            if (kind === 'getFactorKeys' && op.instance) {
                this.clockTarget = op.instance;
                if (op.now !== undefined) this.nowOverride = op.now;
            }
            return this._runInstanceOp(op, kind);
        } finally {
            this.clockTarget = prevClockTarget;
            this.nowOverride = prevNowOverride;
        }
    }

    _runInstanceOp(op, kind) {
        const { name, rec } = this._target(op);
        const fa = rec.fa;
        this.clockTarget = name;
        if (op.now !== undefined) this.nowOverride = op.now;
        const now = this._effectiveNow(op, rec);
        const ctor = rec.ctor;
        const callNow = op.now !== undefined ? op.now : now;

        switch (kind) {
            case 'registerToken':
                return fa.registerToken(op.token, op.info === undefined ? {} : op.info);

            case 'setPreFilter':
                return fa.setPreFilter(op.ranges);

            case 'getPreFilter':
                return fa._preFilter === null ? null : fa._preFilter.map((r) => ({
                    minAgeMinutes: r.minAgeMinutes, maxAgeMinutes: r.maxAgeMinutes,
                }));

            case 'getPreFilterSkipped':
                return fa.getPreFilterSkipped();

            case 'shouldSkipTickBuild':
                return fa.shouldSkipTickBuild(op.token, op.now !== undefined ? op.now : now);

            case 'setSubstantialTickBnb':
                return fa.setSubstantialTickBnb(op.value);

            case 'setBurstCrewRingEnabled':
                return fa.setBurstCrewRingEnabled(op.value);

            case 'setMarketFeedEnabled':
                ctor.setMarketFeedEnabled(op.on);
                return undefined;

            case 'setFreshWalletProfiles': {
                const w = op.winrates;
                if (w === null || w === undefined) fa.setFreshWalletProfiles(null);
                else if (w instanceof Map) fa.setFreshWalletProfiles(w);
                else if (Array.isArray(w)) fa.setFreshWalletProfiles(new Map(w));
                else throw new Error('setFreshWalletProfiles.winrates 须为 null / Map / pairs 数组');
                return undefined;
            }

            case 'setSybilClustersForTest':
                ctor.setSybilClustersForTest(op.wallets === null || op.wallets === undefined ? null : new Set(op.wallets));
                return undefined;

            case 'setSmartBotWalletsForTest':
            case 'setSniperWalletsForTest':
            case 'setCopyWalletsForTest':
            case 'setFamousCopyWalletsForTest':
            case 'setNotoriousWalletsForTest':
            case 'setSmartMoneyWalletsForTest':
            case 'setMachineWalletsForTest':
            case 'setGmgnProfiledWalletsForTest':
            case 'setCheatCrewWalletsForTest': {
                const v = op.wallets === null || op.wallets === undefined ? null
                    : (op.wallets instanceof Set ? op.wallets : new Set(op.wallets));
                ctor[kind](v);
                return undefined;
            }

            case 'setFamousBehaviorGroupsForTest': {
                if (op.groups === undefined) return ctor.setFamousBehaviorGroupsForTest(undefined);
                if (op.groups === null) return ctor.setFamousBehaviorGroupsForTest(null);
                let map;
                if (op.groups instanceof Map) map = op.groups;
                else if (Array.isArray(op.groups)) map = new Map(op.groups);
                else map = new Map(Object.entries(op.groups));
                return ctor.setFamousBehaviorGroupsForTest(map);
            }

            case 'setLaunchPriceBnb':
                return fa.setLaunchPriceBnb(op.token, op.p0Bnb);

            case 'processTick': {
                const r = fa.processTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null || r === undefined) return null;
                return {
                    factors: projectAllWithKeySet(r.factors, `processTick:${op.expectId || ''}`),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null || r === undefined) return null;
                return projectAllWithKeySet(r, `applyWalletTick:${op.expectId || ''}`);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, callNow);
                return projectAllWithKeySet(r, `buildFactorMap:${op.expectId || ''}`);
            }

            case 'buildTriggerFactorMap': {
                let neededArg;
                if (op.rawNeededKeys === true) {
                    neededArg = op.neededKeys;
                } else if (op.neededKeys === undefined || op.neededKeys === null) {
                    neededArg = null;
                } else if (op.neededKeys instanceof Set) {
                    neededArg = op.neededKeys;
                } else if (Array.isArray(op.neededKeys)) {
                    neededArg = op.neededKeys;
                } else {
                    throw new Error('[harness] buildTriggerFactorMap.neededKeys 须为 null/数组/Set（jsOnly 用 rawNeededKeys）');
                }
                const r = fa.buildTriggerFactorMap(op.token, callNow, neededArg);
                return projectAllWithKeySet(r, `buildTriggerFactorMap:${op.expectId || ''}`);
            }

            case 'getFactorKeys': {
                const set = fa.getFactorKeys();
                const fullSorted = [...set].sort();
                const insertionOrder = [...set];
                const fullKeysSha256 = sha256(fullSorted.join('\n'));
                const oracle = {
                    expectId: op.expectId !== undefined ? op.expectId : null,
                    fullKeyCount: fullSorted.length,
                    fullKeysSha256,
                };
                if (op.includeFullKeys === true || this.def.includeFullFactorKeys === true) {
                    oracle.fullKeysSorted = fullSorted;
                    oracle.fullKeysInsertionOrder = insertionOrder;
                }
                this.oracleGetFactorKeys.push(oracle);
                return new Set(fullSorted);
            }

            case 'getTokenState': {
                const state = fa.getTokenState(op.token);
                if (op.fields !== undefined) {
                    if (!Array.isArray(op.fields)) throw new Error('[harness] getTokenState.fields 须为数组');
                    for (const f of op.fields) {
                        if (!ALL_STATE_FIELDS.has(f)) throw new Error(`[harness] getTokenState 非白名单字段: ${f}`);
                    }
                    if (state === null) return null;
                    const snap = {};
                    for (const f of op.fields) snap[f] = state[f];
                    return snap;
                }
                if (state === null) return null;
                const snap = {};
                for (const f of DEFAULT_STATE_FIELDS) snap[f] = state[f];
                return snap;
            }

            case 'patchTokenState': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] patchTokenState: token ${op.token} 无 state`);
                if (!op.fields || typeof op.fields !== 'object') throw new Error('[harness] patchTokenState.fields 须为对象');
                for (const [k, v] of Object.entries(op.fields)) {
                    if (!ALL_STATE_FIELDS.has(k)) throw new Error(`[harness] patchTokenState 非白名单字段: ${k}`);
                    state[k] = v;
                }
                return undefined;
            }

            case 'setBuyState':
                return fa.setBuyState(op.token, op.buyState, op.positionKey);

            case 'clearBuyState':
                return fa.clearBuyState(op.token, op.positionKey);

            case 'markBuyFire':
                return fa.markBuyFire(op.token, op.firePriceBnb);

            case 'clearBuyFire':
                return fa.clearBuyFire(op.token);

            case 'markBoughtByPointType':
                return fa.markBoughtByPointType(op.token, op.pointType);

            case 'getStats':
                return fa.getStats();

            case 'getTrackedTokens':
                return fa.getTrackedTokens();

            case 'getInstanceState':
                return {
                    stats: fa.getStats(),
                    trackedTokens: fa.getTrackedTokens(),
                    preFilter: fa._preFilter === null ? null : fa._preFilter.map((r) => ({
                        minAgeMinutes: r.minAgeMinutes, maxAgeMinutes: r.maxAgeMinutes,
                    })),
                    preFilterSkipped: fa._preFilterSkipped,
                    maxTrackedTokens: fa._maxTrackedTokens,
                };

            case 'getLoggerWarnCount':
                return rec.warnings.length;

            // ── T4h 四快照通道静态 API（跨切片集成） ──
            case 'setNarrativeFactors':
                return ctor.setNarrativeFactors(op.token, op.snapshot);
            case 'getNarrativeFactors':
                return ctor.getNarrativeFactors(op.token);
            case 'clearNarrativeFactors':
                return ctor.clearNarrativeFactors(op.token);
            case 'setAccountHealthFactors':
                return ctor.setAccountHealthFactors(op.token, op.snapshot);
            case 'getAccountHealthFactors':
                return ctor.getAccountHealthFactors(op.token);
            case 'clearAccountHealthFactors':
                return ctor.clearAccountHealthFactors(op.token);
            case 'setCheatFactors':
                return ctor.setCheatFactors(op.token, op.snapshot);
            case 'getCheatFactors':
                return ctor.getCheatFactors(op.token);
            case 'clearCheatFactors':
                return ctor.clearCheatFactors(op.token);
            case 'setFactorPreBuyFactors':
                return ctor.setFactorPreBuyFactors(op.token, op.snapshot);
            case 'getFactorPreBuyFactors':
                return ctor.getFactorPreBuyFactors(op.token);
            case 'clearFactorPreBuyFactors':
                return ctor.clearFactorPreBuyFactors(op.token);
            case 'markCheatGateEvaluated':
                return ctor.markCheatGateEvaluated(op.token, op.vsLaunchPct);
            case 'getCheatGatePriceAnchor':
                return ctor.getCheatGatePriceAnchor(op.token);
            case 'clearCheatGatePriceAnchor':
                return ctor.clearCheatGatePriceAnchor(op.token);

            // ── T4i 消费侧/常量 ops ──
            case 'getTriggerCheapKeys':
                return [...ctor.TRIGGER_CHEAP_KEYS];
            case 'getOrganicDependencyKeys':
                return [...ctor.ORGANIC_SHAPE_DEPENDENCY_KEYS];
            case 'isOrganicShapeMatched':
                return ctor.isOrganicShapeMatched(op.factors);
            case 'readSubsetFastKeys':
                return readSubsetFastKeysFromSource();
            case 'collectFactorKeys': {
                const { ConditionEvaluator } = require(CONDITION_EVALUATOR_PATH);
                const ks = ConditionEvaluator.collectFactorKeys(conditionArg(op));
                return [...ks].sort();
            }
            case 'extractBuyRangeFromCondition': {
                const { ConditionEvaluator } = require(CONDITION_EVALUATOR_PATH);
                return ConditionEvaluator.extractBuyRangeFromCondition(conditionArg(op));
            }
            case 'evaluateTri': {
                const { ConditionEvaluator } = require(CONDITION_EVALUATOR_PATH);
                const knownRaw = op.knownKeys === undefined ? null : op.knownKeys;
                let known = null;
                if (knownRaw !== null) {
                    if (knownRaw instanceof Set) known = knownRaw;
                    else if (Array.isArray(knownRaw)) known = new Set(knownRaw);
                    else throw new Error('[harness] evaluateTri.knownKeys 须为数组/Set/null');
                }
                const ce = new ConditionEvaluator();
                return ce.evaluateTri(conditionArg(op), op.factors, known);
            }
            case 'deriveTriggerKeys': {
                const { ConditionEvaluator } = require(CONDITION_EVALUATOR_PATH);
                const legs = Array.isArray(op.legs) ? op.legs : [];
                const buyTriggerKeySet = new Set();
                for (const s of legs) {
                    if (!s || s.action !== 'buy' || !s.condition) continue;
                    try {
                        for (const k of ConditionEvaluator.collectFactorKeys(s.condition)) buyTriggerKeySet.add(k);
                    } catch (_e) { /* BacktestEngine：非法条件已由 loadStrategies 拒启；保守忽略 */ }
                }
                const buyTriggerKeys = buyTriggerKeySet.size > 0 ? [...buyTriggerKeySet].sort() : null;
                const cheapList = ctor.TRIGGER_CHEAP_KEYS || [];
                const cheapSet = new Set();
                for (const k of cheapList) if (buyTriggerKeySet.has(k)) cheapSet.add(k);
                const triggerCheapKeys = cheapSet.size > 0 ? [...cheapSet].sort() : null;
                return { buyTriggerKeys, triggerCheapKeys };
            }

            default:
                throw new Error(`[harness] 未知 op: ${kind}`);
        }
    }

    cleanup() {
        try { this.FA.setMarketFeedEnabled(false); } catch (_) { /* ignore */ }
        try { fs.rmSync(this.tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
}

/**
 * 执行已解码 fixture 定义，返回 { expect, events, jsOracle? }。
 */
function executeFixture(def, options = {}) {
    const runner = new FaT4iFixtureRunner(def, { slice: options.slice || def.slice });
    try {
        runner.run();
        const out = {
            expect: roundtripJson(runner.expect),
            events: roundtripJson(encode(runner.events)),
        };
        if (runner.oracleGetFactorKeys.length > 0) {
            out.jsOracle = roundtripJson(encode({ getFactorKeys: runner.oracleGetFactorKeys }));
        }
        const declaredExpectIds = options.expectIds !== undefined ? options.expectIds : def.expectIds;
        if (declaredExpectIds !== undefined) {
            if (!Array.isArray(declaredExpectIds)) throw new Error('[harness] expectIds 须为数组');
            const declared = new Set(declaredExpectIds);
            if (declared.size !== declaredExpectIds.length) throw new Error('[harness] expectIds 有重复');
            const fromOps = new Set();
            for (const op of def.ops) if (op.expectId !== undefined) fromOps.add(op.expectId);
            for (const id of fromOps) if (!declared.has(id)) throw new Error(`[harness] expectIds 少声明 ops expectId: ${id}`);
            for (const id of declared) if (!fromOps.has(id)) throw new Error(`[harness] expectIds 多声明（ops 无此 expectId）: ${id}`);
            const actual = new Set(Object.keys(out.expect));
            for (const id of declared) if (!actual.has(id)) throw new Error(`[harness] expect 缺 ${id}`);
            for (const id of actual) if (!declared.has(id)) throw new Error(`[harness] expect 多 ${id}`);
        }
        if (def.eventsExpectCount !== undefined) {
            if (out.events.length !== def.eventsExpectCount) {
                throw new Error(`[harness] eventsExpectCount 不符: 期望 ${def.eventsExpectCount} 实得 ${out.events.length}`);
            }
        }
        return out;
    } finally {
        runner.cleanup();
    }
}

module.exports = {
    ROOT, FA_PATH, CONDITION_EVALUATOR_PATH,
    FULL_KEYS_SHA256, EMPTY_KEYS_SHA256,
    T4I_SLICE_KEYS, T4H_KEYS, T4H_KEY_HASH,
    T4I_EXTRA_STATE_FIELDS, ALL_STATE_FIELDS, DEFAULT_STATE_FIELDS,
    ROSTER_SETTERS, loadFreshFA, encode, decode, validateEncoded, sha256,
    projectAllWithKeySet, projectEventTick, roundtripJson,
    readSubsetFastKeysFromSource, getAllFactorKeys, getExportKeys,
    executeFixture,
};
