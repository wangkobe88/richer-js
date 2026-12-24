'use strict';
/**
 * M1-T4f FourMemeFactorAggregator fixture harness（零 DB 零网络）。
 *
 * 在 T4a/T4b/T4c/T4d/T4e 既有 harness 基础上新增 T4f slice（不改动既有 harness 与既有 fixtures）：
 *   - T4f 36 键（spec §1.1；sha 212e9eda…）：
 *       buildFactorMap / processTick / applyWalletTick 的 factors 投影 = T4A(38) ∪ T4F(36) = 74 键
 *       （T4A/T4F 严格 own-property 在场，缺即 throw；不投影 T4B/T4C/T4D/T4E 键）。
 *       projection header: sliceKeys = T4F_KEYS(36) / fullFactorsProjected:false；
 *       getFactorKeys 期望 = T4A∪T4F∪GRADUAL(23) = 97 键集合（JS oracle 记录 490 键/sha）。
 *   - 状态白名单 ALL_STATE_FIELDS = 既有 T4a..T4e 全部字段 ∪ D.ALL_STATE_FIELDS ∪ T4f 字段
 *     （含惰性 `_bcRing/_bcArm`、`_entrySmallSellBundlePruneAt` 等）。
 *   - 新 ops（全部真实 JS 可达入口 + 两个只读 probe）：
 *       setBuyState/clearBuyState/clearBuyFire/markBuyFire/markBoughtByPointType/
 *       markEntryActivity/markEntryWeakZhuang/setEntryPremise/markEntryPremiseFailed/
 *       getEntryPremise/markEntryPremiseChecking/releaseEntryPremiseChecking/
 *       confirmEntryPremise/revertEntryAnchors/markLastExitKind/markLastExitWeakZhuang/
 *       markRebought/getSlamNoCoverExit/noteSlamEvent/getFirstBlockBuyerExit/
 *       clearFirstBlockBuyerExit/getPostFillBuyStats/getPostFillWashStats/
 *       getPostFillRtWaveStats/getHolderFactors/getOpenPositions/armBurstCooldown/
 *       getBurstCooldownView/clearBurstCooldown
 *     + 只读 probe：probeEntryPremiseCopy / probeSlamRingMeta / probeBcRingMeta（仅读真实 state，
 *       用于 5000/2000 上限截断断言与 getEntryPremise 副本隔离断言，不改变任何状态）。
 *   - patchTokenState 的四态槽（Missing/Undefined/Null/Value）由 core-fixture-codec 原生解出：
 *       缺键 = 对象无该键（Missing）；`{"$jsUndefined":true}` → 自有键值 undefined；null → Null；
 *       嵌套 `$jsMap`/`$jsSet` → Map/Set（`_positions` 仅输出已种键，不补默认）。
 *   - events tick 投影沿用 T4a/T4e 8 字段（不含 vt）；factors 走 T4A∪T4F 74 键投影。
 *
 * 所有期望由真实 require JS 运行得出，不手写数值。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const H = require('./fa-t4a-fixture-harness.cjs');
const B = require('./fa-t4b-fixture-harness.cjs');
const C = require('./fa-t4c-fixture-harness.cjs');
const D = require('./fa-t4d-fixture-harness.cjs');
const E = require('./fa-t4e-fixture-harness.cjs');
const {
    ROOT, FA_PATH, T4A_KEYS, T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH, GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS, ROSTER_SETTERS, loadFreshFA, encode, decode, validateEncoded, sha256,
} = H;

// spec §1.1 T4f 36 键（顺序=spec 编号）
const T4F_KEYS = Object.freeze([
    'buyPrice', 'buyPriceBnb', 'buySignalAt', 'buyExecutedAt', 'buyExecutedPriceBnb',
    'holdDuration', 'realHoldDuration', 'profitPercent', 'highestPriceSinceLastBuy',
    'drawdownFromHighestSinceLastBuy', 'peakMarketCapSinceLastBuy', 'entryMarketCap',
    'highestHolderCountSinceLastBuy', 'holderDrawdownFromHighestSinceLastBuy',
    'peakProfitPct', 'secSincePeak', 'mcapPeakBnb', 'secSinceMcapPeak', 'mcapRiseHalfSec',
    'tokenAgeAtMcap40Sec', 'sinceEntryEqualBundleWallets',
    'sinceEntryFamousLaunchZoneBuyBnb', 'sinceEntryFamousLaunchZoneNetBnb',
    'sinceEntryFamousLaunchZoneSellBnb', 'sinceEntryFamousNearLaunchBuyBnb',
    'sinceEntryFamousNearLaunchBuys', 'secSinceEntrySmallSellBundle',
    'entrySmallSellBundleWallets', 'entryActTotalBnb30s', 'entryWeakZhuangShape',
    'entryPremiseFailed', 'boughtByPointType', 'lastExitKind', 'secSinceLastExit',
    'lastExitWeakZhuang', 'rebought',
]);
const T4F_KEY_HASH = sha256([...T4F_KEYS].sort().join('\n'));
const EXPECTED_T4F_KEY_HASH = '212e9eda0ffb03fb51d73d9d29ae2d46f2303c06265c6fee52fb01edf4eb87e7';

// spec §4.1 空态默认：7 零 / 29 null
const T4F_EMPTY_ZERO_KEYS = Object.freeze([
    'buyPrice', 'buyPriceBnb', 'holdDuration', 'realHoldDuration', 'profitPercent',
    'entrySmallSellBundleWallets', 'entryPremiseFailed',
]);
const T4F_EMPTY_NULL_KEYS = Object.freeze([
    'buySignalAt', 'buyExecutedAt', 'buyExecutedPriceBnb', 'highestPriceSinceLastBuy',
    'drawdownFromHighestSinceLastBuy', 'peakMarketCapSinceLastBuy', 'entryMarketCap',
    'highestHolderCountSinceLastBuy', 'holderDrawdownFromHighestSinceLastBuy', 'peakProfitPct',
    'secSincePeak', 'mcapPeakBnb', 'secSinceMcapPeak', 'mcapRiseHalfSec', 'tokenAgeAtMcap40Sec',
    'sinceEntryEqualBundleWallets', 'sinceEntryFamousLaunchZoneBuyBnb',
    'sinceEntryFamousLaunchZoneNetBnb', 'sinceEntryFamousLaunchZoneSellBnb',
    'sinceEntryFamousNearLaunchBuyBnb', 'sinceEntryFamousNearLaunchBuys',
    'secSinceEntrySmallSellBundle', 'entryActTotalBnb30s', 'entryWeakZhuangShape',
    'boughtByPointType', 'lastExitKind', 'secSinceLastExit', 'lastExitWeakZhuang', 'rebought',
]);

// T4f 状态字段（spec §9.2.2）
const T4F_EXTRA_STATE_FIELDS = Object.freeze([
    '_positions', '_lastPositionKey', '_firstBlockBuyerBnb', '_slamRing', '_pendingBuyFire',
    '_boughtByPointType', '_entryActTotalBnb30s', '_entryWeakZhuangShape', '_entryPremise',
    '_lastExitKind', '_lastExitAt', '_rebought', '_lastExitWeakZhuang', '_bcRing', '_bcArm',
    '_maxEqualBundleWallets', '_bundleCountingSince', '_entryBundleBuyClusters',
    '_entryBundlePairMinGapSec', '_bundleClusterTs', '_walletEvents', '_activityEvents',
    '_walletNetTokens', '_rtWalletBuyTok', '_rtWalletSellTok', '_sbEqBnbPairCount',
    '_famousNearLaunchBuys', '_famousNearLaunchBuyBnb', '_famousLaunchZoneBuyBnb',
    '_famousLaunchZoneSellBnb', '_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks',
    '_walletFirstBuyBlock', '_entrySmallSellBundlePruneAt',
    'holderCount', 'currentPriceBnb', 'lastImpliedBnbUsd', '_relPriceBnb',
    'createdAtMs', 'totalSupply', 'firstBlockNumber',
]);

const ALL_STATE_FIELDS = new Set([
    ...H.ALL_STATE_FIELDS,
    ...B.ALL_STATE_FIELDS,
    ...C.ALL_STATE_FIELDS,
    ...D.ALL_STATE_FIELDS,
    ...E.ALL_STATE_FIELDS,
    ...T4F_EXTRA_STATE_FIELDS,
]);

// getTokenState 无 fields 参数时的默认快照字段（T4a 默认 ∪ T4f 字段）
const T4F_DEFAULT_STATE_FIELDS = Object.freeze(
    [...new Set([...DEFAULT_STATE_FIELDS, ...T4F_EXTRA_STATE_FIELDS])],
);

// 投影：T4A(38) ∪ T4F(36) = 74（需全部 own 在场）
const T4F_PROJECTION_KEYS = Object.freeze([...T4A_KEYS, ...T4F_KEYS]);
// getFactorKeys 期望键集：T4a ∪ T4f ∪ GRADUAL = 97（spec §9.1/§12 Q6）
const T4F_FACTOR_KEYS_UNION = Object.freeze(
    [...new Set([...T4A_KEYS, ...T4F_KEYS, ...GRADUAL_KEYS])].sort(),
);

const SLICE_CONFIG = Object.freeze({
    'M1-T4f': {
        sliceKeys: T4F_KEYS,
        projectionKeys: T4F_PROJECTION_KEYS,
        factorKeysProjection: 'T4a∪T4f∪GRADUAL(97)',
        getFactorKeysSliceCount: T4F_FACTOR_KEYS_UNION.length,
    },
});

function normalizeSlice(slice) {
    const s = slice || 'M1-T4f';
    if (!SLICE_CONFIG[s]) throw new Error(`[harness] 未知 slice: ${s}`);
    return s;
}

function hasOwn(obj, k) {
    return Object.prototype.hasOwnProperty.call(obj, k);
}

function projectFactors(factors, sliceCfg) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object') throw new Error(`projectFactors: factors 非对象 (${typeof factors})`);
    const cfg = sliceCfg || SLICE_CONFIG['M1-T4f'];
    const out = {};
    for (const k of cfg.projectionKeys) {
        if (!hasOwn(factors, k)) {
            throw new Error(`projectFactors: JS factors 缺少 T4f 投影键 ${k}`);
        }
        out[k] = factors[k];
    }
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

class FaT4fFixtureRunner {
    constructor(def, options = {}) {
        this.def = def;
        this.slice = normalizeSlice(options.slice || def.slice);
        this.sliceCfg = SLICE_CONFIG[this.slice];
        this.FA = loadFreshFA();
        this.instances = new Map();
        this.nameOf = new Map();
        this.active = null;
        this.clockTarget = null;
        this.nowOverride = null;
        this.events = [];
        this.expect = {};
        this.oracleGetFactorKeys = [];
        this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-t4f-'));
        this._origDateNow = Date.now;

        this._createInstance('default', def.config, def.clock && def.clock.nowMs);
        this._applyShared(def.shared || {});
    }

    _createInstance(name, cfg, clockNowMs) {
        const rec = {
            fa: null, ctor: this.FA,
            clockNowMs: clockNowMs !== undefined ? clockNowMs : (this.def.clock && this.def.clock.nowMs),
            warnings: [],
        };
        const logger = {
            info() {}, error() {},
            warn: (m) => { rec.warnings.push(String(m)); },
            debug() {},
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
                factors: projectFactors(payload.factors, this.sliceCfg),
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
        return { name, rec };
    }

    _currentNow() {
        if (this.nowOverride !== null) return this.nowOverride;
        const name = this.clockTarget || this.active;
        const rec = this.instances.get(name);
        if (rec && typeof rec.clockNowMs === 'number') return rec.clockNowMs;
        return (this.def.clock && this.def.clock.nowMs) || 0;
    }

    _resolveTmp(p) {
        if (typeof p !== 'string') return p;
        return p.replace(/^__TMP__/, this.tmpDir);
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
            if (!this.instances.has(op.instance)) throw new Error(`[harness] useInstance 不存在: ${op.instance}`);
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
            return undefined;
        }

        const prevClockTarget = this.clockTarget;
        const prevNowOverride = this.nowOverride;
        try {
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
        const now = op.now !== undefined ? op.now
            : (typeof rec.clockNowMs === 'number' ? rec.clockNowMs : ((this.def.clock && this.def.clock.nowMs) || 0));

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
                rec.ctor.setMarketFeedEnabled(op.on);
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
                rec.ctor.setSybilClustersForTest(op.wallets === null || op.wallets === undefined ? null : new Set(op.wallets));
                return undefined;

            case 'setSmartBotWalletsForTest':
            case 'setSniperWalletsForTest': {
                const v = op.wallets === null || op.wallets === undefined ? null
                    : (op.wallets instanceof Set ? op.wallets : new Set(op.wallets));
                rec.ctor[kind](v);
                return undefined;
            }

            case 'setCopyWalletsForTest':
            case 'setFamousCopyWalletsForTest':
            case 'setNotoriousWalletsForTest':
            case 'setSmartMoneyWalletsForTest':
            case 'setMachineWalletsForTest':
            case 'setGmgnProfiledWalletsForTest':
            case 'setCheatCrewWalletsForTest': {
                const v = op.wallets === null || op.wallets === undefined ? null
                    : (op.wallets instanceof Set ? op.wallets : new Set(op.wallets));
                rec.ctor[kind](v);
                return undefined;
            }

            case 'setFamousBehaviorGroupsForTest': {
                if (op.groups === undefined) return rec.ctor.setFamousBehaviorGroupsForTest(undefined);
                if (op.groups === null) return rec.ctor.setFamousBehaviorGroupsForTest(null);
                let map;
                if (op.groups instanceof Map) map = op.groups;
                else if (Array.isArray(op.groups)) map = new Map(op.groups);
                else map = new Map(Object.entries(op.groups));
                return rec.ctor.setFamousBehaviorGroupsForTest(map);
            }

            case 'pruneStaleTokens': {
                const held = op.heldTokens === undefined || op.heldTokens === null ? new Set()
                    : new Set(op.heldTokens);
                return fa.pruneStaleTokens(op.maxAgeMs, held, op.nowMs !== undefined ? op.nowMs : undefined);
            }

            case 'processTick': {
                const r = fa.processTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null || r === undefined) return null;
                return {
                    factors: projectFactors(r.factors, this.sliceCfg),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null || r === undefined) return null;
                return projectFactors(r, this.sliceCfg);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, op.now !== undefined ? op.now : now);
                return projectFactors(r, this.sliceCfg);
            }

            case 'getFactorKeys': {
                const set = fa.getFactorKeys();
                const fullSorted = [...set].sort();
                const fullKeysSha256 = sha256(fullSorted.join('\n'));
                const oracle = {
                    expectId: op.expectId !== undefined ? op.expectId : null,
                    fullKeyCount: fullSorted.length,
                    fullKeysSha256,
                };
                if (this.def.includeFullFactorKeys) oracle.fullKeys = fullSorted;
                this.oracleGetFactorKeys.push(oracle);
                if (fullSorted.length !== 490) {
                    throw new Error(`[harness] T4f JS getFactorKeys 全量应 490 键，得 ${fullSorted.length}`);
                }
                if (fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') {
                    throw new Error(`[harness] T4f JS getFactorKeys sha 异常: ${fullKeysSha256}`);
                }
                for (const k of T4F_FACTOR_KEYS_UNION) {
                    if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺 M1-T4f 键 ${k}`);
                }
                return new Set(T4F_FACTOR_KEYS_UNION);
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
                for (const f of T4F_DEFAULT_STATE_FIELDS) snap[f] = state[f];
                return snap;
            }

            case 'getInstanceState':
                return {
                    stats: fa.getStats(),
                    trackedTokens: fa.getTrackedTokens(),
                    preFilter: fa._preFilter === null ? null : fa._preFilter.map((r) => ({
                        minAgeMinutes: r.minAgeMinutes, maxAgeMinutes: r.maxAgeMinutes,
                    })),
                    preFilterSkipped: fa._preFilterSkipped,
                    bcRingEnabled: fa._bcRingEnabled,
                    substantialTickBnb: fa._substantialTickBnb,
                    maxTrackedTokens: fa._maxTrackedTokens,
                };

            case 'getStats':
                return fa.getStats();

            case 'getTrackedTokens':
                return fa.getTrackedTokens();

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

            // ── T4f 持仓 / 入场 / 离场 / 硬出口 API ──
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

            case 'markEntryActivity':
                return fa.markEntryActivity(op.token, op.asOfMs);

            case 'markEntryWeakZhuang':
                return fa.markEntryWeakZhuang(op.token, op.isWeak);

            case 'setEntryPremise':
                return fa.setEntryPremise(op.token, op.premise);

            case 'markEntryPremiseFailed':
                return fa.markEntryPremiseFailed(op.token);

            case 'getEntryPremise':
                return fa.getEntryPremise(op.token);

            case 'markEntryPremiseChecking':
                return fa.markEntryPremiseChecking(op.token);

            case 'releaseEntryPremiseChecking':
                return fa.releaseEntryPremiseChecking(op.token);

            case 'confirmEntryPremise':
                return fa.confirmEntryPremise(op.token, op.atMs);

            case 'revertEntryAnchors':
                return fa.revertEntryAnchors(op.token);

            case 'markLastExitKind':
                return fa.markLastExitKind(op.token, op.kind, op.atMs);

            case 'markLastExitWeakZhuang':
                return fa.markLastExitWeakZhuang(op.token, op.hit);

            case 'markRebought':
                return fa.markRebought(op.token);

            case 'getSlamNoCoverExit':
                return fa.getSlamNoCoverExit(op.token, op.nowMs);

            case 'noteSlamEvent': {
                const state = fa.getTokenState(op.token);
                return fa._noteSlamEvent(state, op.ts, op.bn, op.li, op.isBuy, op.bnb, op.wallet, op.priceAcceptedBnb);
            }

            case 'getFirstBlockBuyerExit':
                return fa.getFirstBlockBuyerExit(op.token, op.positionKey);

            case 'clearFirstBlockBuyerExit':
                return fa.clearFirstBlockBuyerExit(op.token, op.positionKey);

            case 'getPostFillBuyStats':
                return fa.getPostFillBuyStats(op.token, op.positionKey);

            case 'getPostFillWashStats':
                return fa.getPostFillWashStats(op.token, op.positionKey);

            case 'getPostFillRtWaveStats':
                return fa.getPostFillRtWaveStats(op.token, op.positionKey, op.nowMs);

            case 'getHolderFactors':
                return fa.getHolderFactors(op.token, op.positionKey, op.now);

            case 'getOpenPositions':
                return fa.getOpenPositions(op.token);

            case 'armBurstCooldown':
                return fa.armBurstCooldown(op.token, op.t0Ms, op.ownWallets);

            case 'getBurstCooldownView':
                return fa.getBurstCooldownView(op.token, op.cfg);

            case 'clearBurstCooldown':
                return fa.clearBurstCooldown(op.token);

            // ── 只读 probe（不改状态；真实 JS state 读数）──
            case 'probeEntryPremiseCopy': {
                const copy = fa.getEntryPremise(op.token);
                if (copy) {
                    copy.confirmed = true;
                    copy.confirmTypeId = '__mutated__';
                }
                return { mutatedCopy: copy, fresh: fa.getEntryPremise(op.token) };
            }

            case 'probeSlamRingMeta': {
                const state = fa.getTokenState(op.token);
                if (!state || state._slamRing === null || state._slamRing === undefined) {
                    return { isNull: true, length: 0 };
                }
                const ring = state._slamRing;
                const first = ring[0] || null;
                const last = ring[ring.length - 1] || null;
                return {
                    isNull: false,
                    length: ring.length,
                    firstTs: first ? first.ts : null,
                    firstBn: first ? first.bn : null,
                    firstLi: first ? first.li : null,
                    lastTs: last ? last.ts : null,
                    lastBn: last ? last.bn : null,
                    lastLi: last ? last.li : null,
                };
            }

            case 'probeBcRingMeta': {
                const state = fa.getTokenState(op.token);
                if (!state) return { noState: true };
                const ring = state._bcRing;
                if (ring === undefined || ring === null) {
                    return { isUndefined: ring === undefined, isNull: ring === null, length: 0 };
                }
                const first = ring[0] || null;
                const last = ring[ring.length - 1] || null;
                return {
                    isUndefined: false,
                    isNull: false,
                    length: ring.length,
                    firstMs: first ? first.ms : null,
                    firstW: first ? first.w : null,
                    firstSide: first ? first.side : null,
                    firstBnb: first ? first.bnb : null,
                    lastMs: last ? last.ms : null,
                    lastW: last ? last.w : null,
                    lastSide: last ? last.side : null,
                    lastBnb: last ? last.bnb : null,
                };
            }

            case 'pruneRecentTicks': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] pruneRecentTicks: token ${op.token} 无 state`);
                fa._pruneRecentTicks(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneActivityEvents': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] pruneActivityEvents: token ${op.token} 无 state`);
                fa._pruneActivityEvents(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneBundleEvents': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] pruneBundleEvents: token ${op.token} 无 state`);
                fa._pruneBundleEvents(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneRelPriceTrend': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] pruneRelPriceTrend: token ${op.token} 无 state`);
                fa._pruneRelPriceTrend(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            default:
                throw new Error(`[harness] 未知 op: ${kind}`);
        }
    }

    cleanup() {
        try { fs.rmSync(this.tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
}

function cloneValue(v) {
    if (typeof structuredClone === 'function') return structuredClone(v);
    return decode(encode(v));
}

/**
 * 执行已解码 fixture 定义（def.ops 为解码后 JS 值），返回 { expect, events, jsOracle? }。
 * options: { slice?, expectIds? }
 */
function executeFixture(def, options = {}) {
    const slice = normalizeSlice(options.slice || def.slice);
    const runner = new FaT4fFixtureRunner(def, { slice });
    try {
        runner.run();
        const out = { expect: runner.expect, events: runner.events };
        if (runner.oracleGetFactorKeys.length > 0) {
            out.jsOracle = { getFactorKeys: runner.oracleGetFactorKeys };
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
    ROOT, FA_PATH,
    T4A_KEYS, T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH,
    T4F_KEYS, T4F_KEY_HASH, EXPECTED_T4F_KEY_HASH,
    T4F_EMPTY_ZERO_KEYS, T4F_EMPTY_NULL_KEYS,
    T4F_EXTRA_STATE_FIELDS, T4F_PROJECTION_KEYS, T4F_FACTOR_KEYS_UNION,
    T4F_DEFAULT_STATE_FIELDS,
    GRADUAL_KEYS, DEFAULT_STATE_FIELDS, ALL_STATE_FIELDS, ROSTER_SETTERS,
    SLICE_CONFIG, loadFreshFA, encode, decode, validateEncoded, sha256,
    projectFactors, projectEventTick,
    executeFixture,
};
