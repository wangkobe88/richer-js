'use strict';
/**
 * M1-T4g FourMemeFactorAggregator fixture harness（零 DB 零网络）。
 *
 * 基于 T4a/T4b 既有 harness 参数化复用（不改动既有 harness/fixtures）：
 *   - T4g 31 键（spec §1.1；sha 90bbeb…）；factors 投影 = 31 键按 own-property 投影
 *     （full 路径 31 全在；slow/subset 仅请求/依赖键在场 → 缺席绝不补 null）。
 *   - 状态白名单 ALL_STATE_FIELDS = T4a..T4f 既有并集 ∪ T4g 42 字段（35 core + 7 cls）。
 *   - getFactorKeys：
 *       * 独立模式（缺省）：JS 严格探针（全量 490/sha 07d95b…）断言含 T4g 31 键，返回 sorted T4g 31 Set；
 *         preFilter 出窗（JS 23 键）返回 sorted 23 Set。
 *       * 集成模式（op.mode='integration' 或 def.getFactorKeysMode='integration'）：断言 JS 探针含
 *         T4A∪T4B∪T4C∪T4G = 231 键，返回 sorted 231 Set（JS oracle 仍记 490/sha）。
 *   - 新 ops（全部真实 JS 入口 + 静态导出；负 mk 的 TypeError 自然经 $jsThrow 编码）：
 *       computeMarketSnapshot / getMarketRegistrySize / callPostPeakLiqPctOf /
 *       callIsOrganicShapeMatched / callIsMmShapeAlive / callNoteMmShapeState /
 *       callMmShapeBrokenSecAt / callNoteOrganicShapeState / callEprTickKey / callEprKeyCmp /
 *       callUpdateDipState / callEarlyPullbackHoldFactors / callPruneClsTicks / callMarketOnTick
 *   - market feed：fixture 启动按 shared.marketFeedEnabled 设置；resetShared/cleanup 清 false；
 *     同一 fixture 内 newFa 共享模块级 market 单例（跨实例共享语义）。
 *   - `_secVol` 稀疏数组：encode 后数组洞由 JSON roundtrip 变 null（落盘/比较前统一 roundtrip）。
 *
 * 所有期望由真实 require JS 运行得出，不手写数值。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const H = require('./fa-t4a-fixture-harness.cjs');
const B = require('./fa-t4b-fixture-harness.cjs');
const C = require('./fa-t4c-fixture-harness.cjs');
const F = require('./fa-t4f-fixture-harness.cjs');
const {
    ROOT, FA_PATH, T4A_KEYS, T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH, GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS, ROSTER_SETTERS, loadFreshFA, encode, decode, validateEncoded, sha256,
} = H;

const MM_MONITOR_PATH = path.join(ROOT, 'src', 'market-analysis', 'mm-shape-monitor.js');
const MM_MONITOR = require(MM_MONITOR_PATH);

// spec §1.1 T4g 31 键（顺序=spec 编号）
const T4G_KEYS = Object.freeze([
    'dipActive', 'dipPreHighMcap', 'dipReboundPct', 'dipTriggerDropPct', 'shakeoutReclaim',
    'mmShapeBrokenSec', 'mmShapeBrokenStrictSec', 'secSinceOrganicShape',
    'postPeakBuyBnb', 'postPeakLiqPct', 'postPeakLowAgeSec',
    'postPeakSmallBuyShareBnbPct', 'postPeakSmallBuyShareCntPct',
    'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct', 'upLegNetBnb', 'waveBuyerStillLongPct',
    'marketActiveBuyers10m', 'marketActiveSellers10m', 'marketActiveWallets10m',
    'marketAvgTradeBnb10m', 'marketBnbPerWallet10m', 'marketBuyBnb10m', 'marketDeathRate30m',
    'marketFlowBsRatio10m', 'marketNewbornCount1h', 'marketRocketRate30m', 'marketSellBnb10m',
    'marketTotalBnb10m', 'marketTradeCount10m', 'marketYoungMeanRet30m',
]);
const T4G_KEY_HASH = sha256([...T4G_KEYS].sort().join('\n'));
const EXPECTED_T4G_KEY_HASH = '90bbeb6b5eab24a41cab49a43eddf0119caa22f1c1d7a51f4ed45b1898e39fbf';

// spec §5 空态默认：7 零 / 24 null
const T4G_EMPTY_ZERO_KEYS = Object.freeze([
    'dipActive', 'dipTriggerDropPct', 'dipReboundPct', 'shakeoutReclaim',
    'mmShapeBrokenSec', 'mmShapeBrokenStrictSec', 'postPeakBuyBnb',
]);
const T4G_EMPTY_NULL_KEYS = Object.freeze([
    'dipPreHighMcap', 'secSinceOrganicShape', 'postPeakLiqPct', 'postPeakLowAgeSec',
    'postPeakSmallBuyShareBnbPct', 'postPeakSmallBuyShareCntPct', 'reboundFromPostPeakLowPct',
    'maxDrawdownFromPeakPct', 'upLegNetBnb', 'waveBuyerStillLongPct',
    'marketActiveBuyers10m', 'marketActiveSellers10m', 'marketActiveWallets10m',
    'marketAvgTradeBnb10m', 'marketBnbPerWallet10m', 'marketBuyBnb10m', 'marketDeathRate30m',
    'marketFlowBsRatio10m', 'marketNewbornCount1h', 'marketRocketRate30m', 'marketSellBnb10m',
    'marketTotalBnb10m', 'marketTradeCount10m', 'marketYoungMeanRet30m',
]);

// T4g 状态字段 42（35 core + 7 cls；spec §9.1）
const T4G_EXTRA_STATE_FIELDS = Object.freeze([
    '_secVol', '_postPeakBuyBnb', '_postPeakBuyCnt', '_postPeakSmallBuyBnb08',
    '_postPeakSmallBuyCnt10', '_dipHighDeque', '_dipState', '_dipLastTriggerTs',
    '_shakeoutState', '_mmShapeBrokenSinceMs', '_mmShapeLastEvalMs',
    '_mmShapeStrictBrokenSinceMs', '_mmShapeStrictLastEvalMs',
    '_organicShapeLastMs', '_organicShapeLastEvalMs',
    '_eprHasPeak', '_eprPeakPrice', '_eprPeakAt', '_eprPeakSeq', '_eprPeakKey',
    '_eprPostPeakLow', '_eprPostPeakLowAt', '_eprRowSeq', '_eprCumBuy', '_eprCumSell',
    '_eprRelDeque', '_eprUpLegNetBnb', '_eprPendingWallet', '_eprPendingCount',
    '_eprWalletNet', '_eprWalletFirstBuyKey', '_eprWaveMembers', '_eprWaveBuyerCount',
    '_eprWaveStillLongCount', '_eprPendingHeap',
    '_clsTicks', '_relHighestPriceUsd', '_afterFirst9sPeakPriceBnb',
    '_runningMinAfterFirst9sBnb', '_beforeFirst9sPeakMinBnb', '_afterFirst9sReliableCount',
    '_lastBigTickAt',
]);

const T4G_ORGANIC_DEPENDENCY_KEYS = Object.freeze([
    'tokenAgeSec', 'actTotalBnb', 'tradesPerSecSinceLaunch', 'blockGapLe1Pct16',
    'bundle2WalletBnbSharePct', 'firstBlockBuySupplyPct', 'launchBundleClusterSharePct',
    'currentVsLaunchPct', 'tradedBlkCount', 'minMaxBlockSpan', 'gmgnRouterBuySharePct',
    'riseSpeed',
]);

const ALL_STATE_FIELDS = new Set([
    ...H.ALL_STATE_FIELDS,
    ...B.ALL_STATE_FIELDS,
    ...C.ALL_STATE_FIELDS,
    ...F.ALL_STATE_FIELDS,
    ...T4G_EXTRA_STATE_FIELDS,
]);

const T4G_DEFAULT_STATE_FIELDS = Object.freeze(
    [...new Set([...DEFAULT_STATE_FIELDS, ...T4G_EXTRA_STATE_FIELDS])],
);

const T4G_FACTOR_KEYS_UNION = Object.freeze(
    [...new Set([...T4A_KEYS, ...B.T4B_KEYS, ...C.T4C_KEYS, ...T4G_KEYS])].sort(),
);

const FULL_KEYS_SHA256 = '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039';

const SLICE_CONFIG = Object.freeze({
    'M1-T4g': {
        sliceKeys: T4G_KEYS,
        projectionKeys: T4G_KEYS,
        factorKeysProjection: 'T4g(31)',
        getFactorKeysMode: 'subset',
        getFactorKeysSubset: T4G_KEYS,
        getFactorKeysEmptyCount: 231,
        getFactorKeysEmptyUnion: T4G_FACTOR_KEYS_UNION,
    },
});

function normalizeSlice(slice) {
    const s = slice || 'M1-T4g';
    if (!SLICE_CONFIG[s]) throw new Error(`[harness] 未知 slice: ${s}`);
    return s;
}

function hasOwn(obj, k) {
    return Object.prototype.hasOwnProperty.call(obj, k);
}

/**
 * T4g 投影：对 31 键 hasOwnProperty 才写入（slow/subset 缺席键省略，绝不补 null）。
 */
function projectFactors(factors, projectionKeys) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object') throw new Error(`projectFactors: factors 非对象 (${typeof factors})`);
    const keys = projectionKeys || T4G_KEYS;
    const out = {};
    for (const k of keys) {
        if (hasOwn(factors, k)) out[k] = factors[k];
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

function roundtripJson(v) {
    return JSON.parse(JSON.stringify(v));
}

class FaT4gFixtureRunner {
    constructor(def, options = {}) {
        this.def = def;
        this.slice = normalizeSlice(options.slice || def.slice);
        this.sliceCfg = SLICE_CONFIG[this.slice];
        this.projectionKeys = this.sliceCfg.projectionKeys;
        this.FA = loadFreshFA();
        // spec §9.1 B8 #3：fixture 启动先按 shared.marketFeedEnabled 设置模块级 feed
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
        this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-t4g-'));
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
                factors: projectFactors(payload.factors, this.projectionKeys),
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

    _effectiveNow(op, rec) {
        if (op.now !== undefined) return op.now;
        if (typeof rec.clockNowMs === 'number') return rec.clockNowMs;
        return (this.def.clock && this.def.clock.nowMs) || 0;
    }

    _resolveTmp(p) {
        if (typeof p !== 'string') return p;
        return p.replace(/^__TMP__/, this.tmpDir);
    }

    _stateOf(fa, token, label) {
        const state = fa._states.get(token);
        if (!state) throw new Error(`[harness] ${label}: token ${token} 无 state`);
        return state;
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
            this.FA.setMarketFeedEnabled(false);
            return undefined;
        }

        const prevClockTarget = this.clockTarget;
        const prevNowOverride = this.nowOverride;
        try {
            if (kind === 'getFactorKeys' && op.instance) {
                this.clockTarget = op.instance;
                if (op.now !== undefined) this.nowOverride = op.now;
            }
        } catch (_) { /* ignore */ }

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
        const now = this._effectiveNow(op, rec);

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

            case 'setLaunchPriceBnb':
                return fa.setLaunchPriceBnb(op.token, op.p0Bnb);

            case 'noteGraduation': {
                const arg = { token: op.token };
                if (hasOwn(op, 'fundsBnb')) arg.fundsBnb = op.fundsBnb;
                if (hasOwn(op, 'quoteToken')) arg.quoteToken = op.quoteToken;
                return fa.noteGraduation(arg);
            }

            case 'pruneStaleTokens': {
                const held = op.heldTokens === undefined || op.heldTokens === null ? new Set()
                    : new Set(op.heldTokens);
                const nowMs = op.nowMs !== undefined ? op.nowMs : undefined;
                return fa.pruneStaleTokens(op.maxAgeMs, held, nowMs);
            }

            case 'processTick': {
                const r = fa.processTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null || r === undefined) return null;
                return {
                    factors: projectFactors(r.factors, this.projectionKeys),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null || r === undefined) return null;
                return projectFactors(r, this.projectionKeys);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, op.now !== undefined ? op.now : now);
                return projectFactors(r, this.projectionKeys);
            }

            case 'buildTriggerFactorMap': {
                const needed = op.neededKeys === undefined ? null : op.neededKeys;
                let neededArg = null;
                if (needed !== null) {
                    if (needed instanceof Set) neededArg = needed;
                    else if (Array.isArray(needed)) neededArg = new Set(needed);
                    else throw new Error('[harness] buildTriggerFactorMap.neededKeys 须为 null/数组/Set');
                }
                const r = fa.buildTriggerFactorMap(op.token, op.now !== undefined ? op.now : now, neededArg);
                return projectFactors(r, this.projectionKeys);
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

                if (fullSorted.length === 23) {
                    // preFilter 出窗实例（T4a/T4b/T4g 实测 23 键）
                    return new Set(fullSorted);
                }
                if (fullSorted.length !== 490) {
                    throw new Error(`[harness] T4g JS getFactorKeys 全量应 490 键，得 ${fullSorted.length}`);
                }
                if (fullKeysSha256 !== FULL_KEYS_SHA256) {
                    throw new Error(`[harness] T4g JS getFactorKeys sha 异常: ${fullKeysSha256}`);
                }
                const mode = op.mode || this.def.getFactorKeysMode || 'subset';
                if (mode === 'integration') {
                    for (const k of T4G_FACTOR_KEYS_UNION) {
                        if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺 T4g 集成并集键 ${k}`);
                    }
                    if (T4G_FACTOR_KEYS_UNION.length !== 231) {
                        throw new Error(`[harness] T4g 集成并集应 231 键，得 ${T4G_FACTOR_KEYS_UNION.length}`);
                    }
                    return new Set(T4G_FACTOR_KEYS_UNION);
                }
                for (const k of T4G_KEYS) {
                    if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺 T4g 键 ${k}`);
                }
                return new Set([...T4G_KEYS].sort());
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
                for (const f of T4G_DEFAULT_STATE_FIELDS) snap[f] = state[f];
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

            // ── T4g 新 ops ──

            case 'computeMarketSnapshot': {
                const callNow = op.now !== undefined ? op.now : now;
                return fa.computeMarketSnapshot(callNow);
            }

            case 'getMarketRegistrySize':
                return rec.ctor.getMarketRegistrySize();

            case 'callPostPeakLiqPctOf':
                return rec.ctor.postPeakLiqPctOf(op.secVol);

            case 'callIsOrganicShapeMatched':
                return rec.ctor.isOrganicShapeMatched(op.factors);

            case 'callIsMmShapeAlive': {
                const mode = op.mode === undefined ? 'loose' : op.mode;
                if (mode === 'loose') return MM_MONITOR.isMmShapeAliveLoose(op.factors);
                if (mode === 'strict') return MM_MONITOR.isMmShapeAliveStrict(op.factors);
                throw new Error(`[harness] callIsMmShapeAlive.mode 非法: ${mode}`);
            }

            case 'callNoteMmShapeState': {
                const state = this._stateOf(fa, op.token, 'callNoteMmShapeState');
                const callNow = hasOwn(op, 'now') ? op.now : now;
                if (op.strict === true) fa._noteMmShapeStrictState(state, callNow, op.factors);
                else fa._noteMmShapeState(state, callNow, op.factors);
                return undefined;
            }

            case 'callMmShapeBrokenSecAt': {
                const state = this._stateOf(fa, op.token, 'callMmShapeBrokenSecAt');
                const callNow = hasOwn(op, 'now') ? op.now : now;
                if (op.strict === true) return fa._mmShapeBrokenStrictSecAt(state, callNow);
                return fa._mmShapeBrokenSecAt(state, callNow);
            }

            case 'callNoteOrganicShapeState': {
                const state = this._stateOf(fa, op.token, 'callNoteOrganicShapeState');
                const callNow = hasOwn(op, 'now') ? op.now : now;
                return fa._noteOrganicShapeState(state, callNow, op.factors);
            }

            case 'callEprTickKey':
                return fa._eprTickKey(op.tick);

            case 'callEprKeyCmp':
                return fa._eprKeyCmp(op.a, op.b);

            case 'callUpdateDipState': {
                const state = this._stateOf(fa, op.token, 'callUpdateDipState');
                fa._updateDipState(state, op.ts, op.priceBnb);
                return undefined;
            }

            case 'callEarlyPullbackHoldFactors': {
                const state = this._stateOf(fa, op.token, 'callEarlyPullbackHoldFactors');
                const callNow = hasOwn(op, 'now') ? op.now : now;
                return fa._earlyPullbackHoldFactors(state, callNow);
            }

            case 'callPruneClsTicks': {
                const state = this._stateOf(fa, op.token, 'callPruneClsTicks');
                fa._pruneClsTicks(state, hasOwn(op, 'now') ? op.now : now);
                return undefined;
            }

            case 'callMarketOnTick': {
                fa._marketOnTick(
                    op.token, op.ts, op.isBuy, op.bnbAmount, op.priceBnb, op.priceReliable,
                    op.wallet === undefined ? null : op.wallet,
                );
                return undefined;
            }

            case 'fitFlapP0':
                return fa._fitFlapP0(op.ticks || []);

            case 'perTokenLaunch': {
                const state = this._stateOf(fa, op.token, 'perTokenLaunch');
                return fa._perTokenLaunch(state);
            }

            case 'readCacheFile': {
                const p = this._resolveTmp(op.path);
                return fs.readFileSync(p, 'utf8');
            }

            case 'writeCacheFile': {
                const p = this._resolveTmp(op.path);
                fs.mkdirSync(path.dirname(p), { recursive: true });
                fs.writeFileSync(p, op.text, 'utf8');
                return undefined;
            }

            case 'getLoggerWarnCount':
                return rec.warnings.length;

            case 'pruneRecentTicks': {
                const state = this._stateOf(fa, op.token, 'pruneRecentTicks');
                fa._pruneRecentTicks(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneActivityEvents': {
                const state = this._stateOf(fa, op.token, 'pruneActivityEvents');
                fa._pruneActivityEvents(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneBundleEvents': {
                const state = this._stateOf(fa, op.token, 'pruneBundleEvents');
                fa._pruneBundleEvents(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneRelPriceTrend': {
                const state = this._stateOf(fa, op.token, 'pruneRelPriceTrend');
                fa._pruneRelPriceTrend(state, op.now !== undefined ? op.now : now);
                return undefined;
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

function cloneValue(v) {
    if (typeof structuredClone === 'function') return structuredClone(v);
    return decode(encode(v));
}

/**
 * 执行已解码 fixture 定义，返回 { expect, events, jsOracle? }。
 * expect/events 出参前统一 JSON roundtrip（`_secVol` 稀疏洞 → null）。
 */
function executeFixture(def, options = {}) {
    const slice = normalizeSlice(options.slice || def.slice);
    const runner = new FaT4gFixtureRunner(def, { slice });
    try {
        runner.run();
        const out = {
            expect: roundtripJson(runner.expect),
            events: runner.events,
        };
        if (runner.oracleGetFactorKeys.length > 0) {
            out.jsOracle = roundtripJson({ getFactorKeys: runner.oracleGetFactorKeys });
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

if (T4G_KEY_HASH !== EXPECTED_T4G_KEY_HASH) {
    throw new Error(`T4g 31 键 sha256 不符: ${T4G_KEY_HASH}`);
}

module.exports = {
    ROOT, FA_PATH, MM_MONITOR_PATH,
    T4A_KEYS, T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH,
    T4B_KEYS: B.T4B_KEYS,
    T4C_KEYS: C.T4C_KEYS,
    T4G_KEYS, T4G_KEY_HASH, EXPECTED_T4G_KEY_HASH,
    T4G_EMPTY_ZERO_KEYS, T4G_EMPTY_NULL_KEYS,
    T4G_EXTRA_STATE_FIELDS, T4G_ORGANIC_DEPENDENCY_KEYS,
    T4G_FACTOR_KEYS_UNION, T4G_DEFAULT_STATE_FIELDS,
    GRADUAL_KEYS, DEFAULT_STATE_FIELDS, ALL_STATE_FIELDS, ROSTER_SETTERS,
    SLICE_CONFIG, FULL_KEYS_SHA256,
    loadFreshFA, encode, decode, validateEncoded, sha256,
    projectFactors, projectEventTick,
    executeFixture,
};
