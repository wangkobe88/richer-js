'use strict';
/**
 * M1-T4c FourMemeFactorAggregator fixture harness（零 DB 零网络）。
 *
 * 在 T4a/T4b harness 基础上参数化支持三个 slice（不改动 T4a/T4b harness，既有
 * 32+20 fixtures 字节不变）：
 *   - M1-T4a：投影 T4A 38 键 / getFactorKeys 空实例 61（或 preFilter 出窗 23）
 *   - M1-T4b：投影 T4A∪T4B = 120 键 / getFactorKeys 空实例 143
 *   - M1-T4c：投影 T4A∪T4B∪T4C = 200 键 / getFactorKeys 空实例 200（JS oracle 490/sha）
 *     ★T4c 投影规则（spec §9.1）：T4A/T4B 键必须存在；T4C 键按 JS factors
 *       `hasOwnProperty` 条件写入——23 个渐进键不足门槛时省略（不得补 null），
 *       缺失 vs null 严格。
 *
 * T4c 新增 ops（全部真实 JS 可达入口）：
 *   callWindowFloorStats / callDualWindowFloorStats / callWindowFloorBatch / callRsi /
 *   callFlexFallLegFactors / callTrendCognitionFactors / callHolderHistoryFactors /
 *   callBlockRiseLegFactors / callTradedBlockChgFactors / getDetectors / callDetector
 * 另沿用 T4b ops（pruneRelPriceTrend 等）。
 *
 * 所有期望由真实 require JS 运行得出，不手写数值。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const H = require('./fa-t4a-fixture-harness.cjs');
const B = require('./fa-t4b-fixture-harness.cjs');
const {
    ROOT, FA_PATH, T4A_KEYS, T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH, GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS, ROSTER_SETTERS, loadFreshFA, encode, decode, validateEncoded, sha256,
} = H;
const {
    T4B_KEYS, T4B_KEY_HASH, EXPECTED_T4B_KEY_HASH, T4B_PROJECTION_KEYS,
    T4B_FACTOR_KEYS_UNION, T4B_EXTRA_STATE_FIELDS,
} = B;

const TREND_DETECTOR_PATH = path.join(ROOT, 'src', 'trading-engine', 'TrendDetector.js');
const HOLDER_TREND_DETECTOR_PATH = path.join(ROOT, 'src', 'trading-engine', 'HolderTrendDetector.js');

// T4c spec §1.1 80 键（顺序=spec 表序，编号 1..80）
const T4C_KEYS = Object.freeze([
    'athVsFloorPct', 'athVsLaunchPct', 'currentVsFloorPct', 'currentVsLaunchPct',
    'launchConstVsPct', 'launchMinVsFloorPct', 'minVsFirstPricePct', 'mcapFromPeakPct',
    'launchMaxPullbackPct', 'launchPullbackN',
    'minMcap180s', 'minMcap300s', 'minCurVs180sPct', 'minCurVs300sPct',
    'relTrades180s', 'relTrades60s', 'priceVsMean180Pct',
    'trendCV', 'trendConsecutiveDowns', 'trendDataPoints', 'trendDrawdownFromWindowHigh',
    'trendMedianUp', 'trendPriceUp', 'trendRecentDownCount', 'trendRecentDownRatio',
    'trendRiseRatio', 'trendSlope', 'trendStrengthScore', 'trendTotalReturn',
    'holderTrendCV', 'holderTrendConsecutiveDecreases', 'holderTrendDataPoints',
    'holderTrendDataPointsExSniper', 'holderTrendGrowthRatio', 'holderTrendHolderCountUp',
    'holderTrendMedianUp', 'holderTrendRecent4RiseCount', 'holderTrendRecentDecreaseCount',
    'holderTrendRecentDecreaseRatio', 'holderTrendRiseRatio', 'holderTrendSlope',
    'holderTrendSlopeExSniper', 'holderTrendStrengthScore',
    'holderFastDrawdownAbs', 'holderFastDrawdownDropBlocks', 'holderFastDrawdownHit',
    'holderFastDrawdownReboundJump', 'holderFastDrawdownRecoveryBlocks',
    'holderFastDrawdownRecoveryMs', 'holderRecent4BlockNetChange',
    'rsi14Sec', 'rsi9Bar5mRt',
    'riseConcentrationEndPct', 'riseConcentrationPct', 'riseLegAmplPct', 'riseLegSec',
    'riseLegStartVsFirstPct', 'riseLegTailJumpSharePct', 'surgeStartSec', 'swingDirSwitchN',
    'tradedBlkConcPct',
    'fallLegDepthPct', 'fallLegDepthPctAfterEntry', 'fallLegDepthPctFlex',
    'fallLegDepthPctFlexAfterEntry', 'fallLegMaxDrop3sPct', 'fallLegSec', 'fallLegSecAfterEntry',
    'fallLegSecFlex', 'fallLegSecFlexAfterEntry',
    'legGapRatioPct', 'legMaxGapSec', 'legPostGapBuyBnb', 'legPreGapBuyBnb', 'legPrePostBuyRatioPct',
    'tradedBlkChg10Pct', 'tradedBlkChg20Pct', 'tradedBlkChg5Pct', 'tradedBlkCount', 'minMaxBlockSpan',
]);
const T4C_KEY_HASH = sha256([...T4C_KEYS].sort().join('\n'));
const EXPECTED_T4C_KEY_HASH = '62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86';

// T4c 23 个渐进键（与 T4A GRADUAL_KEYS 同集合；数据不足时缺席）
const T4C_GRADUAL_KEYS = Object.freeze([
    'trendCV', 'trendConsecutiveDowns', 'trendDrawdownFromWindowHigh', 'trendMedianUp',
    'trendPriceUp', 'trendRecentDownCount', 'trendRecentDownRatio', 'trendRiseRatio',
    'trendSlope', 'trendStrengthScore', 'trendTotalReturn',
    'holderTrendCV', 'holderTrendConsecutiveDecreases', 'holderTrendGrowthRatio',
    'holderTrendHolderCountUp', 'holderTrendMedianUp', 'holderTrendRecent4RiseCount',
    'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio', 'holderTrendRiseRatio',
    'holderTrendSlope', 'holderTrendSlopeExSniper', 'holderTrendStrengthScore',
]);

// T4c spec §9.1 状态白名单扩展（30 字段；与 T4a/T4b 白名单合并去重）
const T4C_EXTRA_STATE_FIELDS = Object.freeze([
    '_priceSeries', '_relPriceTrend', '_relPriceTrendLastPruned',
    '_trendRunMaxPrice', '_trendPullbackN', '_trendMaxPullbackPct',
    '_relHighestPriceBnb', '_relHighestAt',
    '_postPeakBuyBnb', '_postPeakBuyCnt', '_postPeakSmallBuyBnb08', '_postPeakSmallBuyCnt10',
    '_secCurrent', '_secCloses', '_bar5mCurrent', '_bar5mCloses',
    '_holderSeries', '_holderExSniperStartBlock', '_holderDistinctBlocks',
    '_holderEvents', '_holderSeriesDirty',
    '_holderHistorySnapshots', '_holderHistoryBlocksMap', '_holderHistoryDirty', '_holderHistoryDeferred',
    '_blockBuyAgg', '_tradedBlockPrices', '_tradedBlockCount', '_positions', '_lastPositionKey',
]);

const ALL_STATE_FIELDS = new Set([...H.ALL_STATE_FIELDS, ...B.ALL_STATE_FIELDS, ...T4C_EXTRA_STATE_FIELDS]);

const T4C_PROJECTION_KEYS = Object.freeze([...new Set([...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS])]);
const T4C_FACTOR_KEYS_UNION = Object.freeze(
    [...new Set([...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS])].sort(),
);
const T4B_KEYS_UNION = T4B_FACTOR_KEYS_UNION;
const T4A_KEYS_UNION = Object.freeze([...new Set([...T4A_KEYS, ...GRADUAL_KEYS])]);

const T4C_PROJECTION_STRICT = T4C_PROJECTION_KEYS.filter((k) => !T4C_KEYS.includes(k));

const SLICE_CONFIG = Object.freeze({
    'M1-T4a': {
        sliceKeys: T4A_KEYS,
        projectionKeys: T4A_KEYS,
        projectMode: 'strict',
        factorKeysProjection: 'T4a(38)',
        getFactorKeysEmptyCount: 61,
        getFactorKeysEmptyUnion: T4A_KEYS_UNION,
    },
    'M1-T4b': {
        sliceKeys: T4B_KEYS,
        projectionKeys: T4B_PROJECTION_KEYS,
        projectMode: 'strict',
        factorKeysProjection: 'T4a∪T4b(120)',
        getFactorKeysEmptyCount: 143,
        getFactorKeysEmptyUnion: T4B_KEYS_UNION,
    },
    'M1-T4c': {
        sliceKeys: T4C_KEYS,
        projectionKeys: T4C_PROJECTION_KEYS,
        projectMode: 't4c',
        factorKeysProjection: 'T4a∪T4b∪T4c(200)',
        getFactorKeysEmptyCount: 200,
        getFactorKeysEmptyUnion: T4C_FACTOR_KEYS_UNION,
    },
});

function normalizeSlice(slice) {
    const s = slice || 'M1-T4c';
    if (!SLICE_CONFIG[s]) throw new Error(`[harness] 未知 slice: ${s}`);
    return s;
}

function projectFactorsForMode(factors, sliceCfg) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object') throw new Error(`projectFactors: factors 非对象 (${typeof factors})`);
    const out = {};
    if (sliceCfg.projectMode === 't4c') {
        for (const k of T4C_PROJECTION_STRICT) {
            if (!Object.prototype.hasOwnProperty.call(factors, k)) {
                throw new Error(`projectFactors: JS factors 缺少投影键 ${k}`);
            }
            out[k] = factors[k];
        }
        for (const k of T4C_KEYS) {
            if (Object.prototype.hasOwnProperty.call(factors, k)) out[k] = factors[k];
            // 缺席省略（不得补 null）
        }
        return out;
    }
    const keys = sliceCfg.projectionKeys;
    for (const k of keys) {
        if (!Object.prototype.hasOwnProperty.call(factors, k)) {
            throw new Error(`projectFactors: JS factors 缺少投影键 ${k}`);
        }
        out[k] = factors[k];
    }
    return out;
}

function projectFactors(factors, projectionKeysOrSliceCfg) {
    if (typeof projectionKeysOrSliceCfg === 'string' && SLICE_CONFIG[projectionKeysOrSliceCfg]) {
        return projectFactorsForMode(factors, SLICE_CONFIG[projectionKeysOrSliceCfg]);
    }
    if (Array.isArray(projectionKeysOrSliceCfg)) {
        const out = {};
        for (const k of projectionKeysOrSliceCfg) {
            if (!Object.prototype.hasOwnProperty.call(factors, k)) {
                throw new Error(`projectFactors: JS factors 缺少投影键 ${k}`);
            }
            out[k] = factors[k];
        }
        return out;
    }
    return projectFactorsForMode(factors, SLICE_CONFIG['M1-T4c']);
}

function loadFreshDetector(which) {
    const p = which === 'holderTrend' ? HOLDER_TREND_DETECTOR_PATH : TREND_DETECTOR_PATH;
    delete require.cache[require.resolve(p)];
    return require(p);
}

class FaFixtureRunner {
    constructor(def, options = {}) {
        this.def = def;
        this.slice = normalizeSlice(options.slice || def.slice);
        this.sliceCfg = SLICE_CONFIG[this.slice];
        this.projectionKeys = this.sliceCfg.projectionKeys;
        this.FA = loadFreshFA();
        this.instances = new Map(); // name -> { fa, ctor, clockNowMs, warnings }
        this.nameOf = new Map();
        this.active = null;
        this.clockTarget = null;
        this.nowOverride = null;
        this.events = [];
        this.expect = {};
        this.oracleGetFactorKeys = [];
        this.detectors = { trend: null, holderTrend: null };
        this.detectorCtors = { trend: null, holderTrend: null };
        this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-t4c-'));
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
                tick: {
                    token_address: payload.tick.token_address,
                    trade_type: payload.tick.trade_type,
                    price_bnb: payload.tick.price_bnb,
                    price_usd: payload.tick.price_usd,
                    block_number: payload.tick.block_number,
                    timestamp: payload.tick.timestamp,
                    tx_hash: payload.tick.tx_hash,
                    log_index: payload.tick.log_index,
                },
                factors: projectFactorsForMode(payload.factors, this.sliceCfg),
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
            const list = shared.sybilClusters;
            this.FA.setSybilClustersForTest(new Set(list));
        }
        const rosters = shared.rosters || {};
        for (const [key, setterName] of Object.entries(ROSTER_SETTERS)) {
            if (!Object.prototype.hasOwnProperty.call(rosters, key)) continue;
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

    _ensureDetector(which, config, forceFresh) {
        if (which !== 'trend' && which !== 'holderTrend') throw new Error(`[harness] 未知 detector: ${which}`);
        if (!this.detectorCtors[which]) this.detectorCtors[which] = loadFreshDetector(which);
        if (forceFresh || this.detectors[which] === null) {
            const Ctor = this.detectorCtors[which];
            const cfg = config === undefined ? {} : config;
            this.detectors[which] = new Ctor(cloneValue(cfg));
        }
        return this.detectors[which];
    }

    _detectorSnapshot(det, kind) {
        const base = {
            minDataPoints: det.minDataPoints,
            maxDataPoints: det.maxDataPoints,
            cvThreshold: det.cvThreshold,
            scoreThreshold: det.scoreThreshold,
        };
        if (kind === 'trend') base.totalReturnThreshold = det.totalReturnThreshold;
        else base.growthRatioThreshold = det.growthRatioThreshold;
        base.riseRatioThreshold = det.riseRatioThreshold;
        base.minSlopeThreshold = det.minSlopeThreshold;
        return base;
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
            const probe = new old({}, { info() {}, warn() {}, error() {} });
            probe.setFreshWalletProfiles(null);
            old.setMarketFeedEnabled(false);
            old.setSybilClustersForTest(null);
            for (const setterName of Object.values(ROSTER_SETTERS)) old[setterName](null);
            this.FA = loadFreshFA();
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
        // detector ops 不依赖 FA 实例状态（仍走 active 实例以重用 detector 表）
        if (kind === 'getDetectors' || kind === 'callDetector') {
            this.clockTarget = this.active;
            // 先创建/确保 FA 实例存在（不计副作用）
            return this._runDetectorOp(op, kind);
        }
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
                const setter = kind;
                const v = op.wallets === null || op.wallets === undefined ? null
                    : (op.wallets instanceof Set ? op.wallets : new Set(op.wallets));
                rec.ctor[setter](v);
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
                if (Object.prototype.hasOwnProperty.call(op, 'fundsBnb')) arg.fundsBnb = op.fundsBnb;
                if (Object.prototype.hasOwnProperty.call(op, 'quoteToken')) arg.quoteToken = op.quoteToken;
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
                if (r === null) return null;
                return {
                    factors: projectFactorsForMode(r.factors, this.sliceCfg),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null) return null;
                return projectFactorsForMode(r, this.sliceCfg);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, op.now !== undefined ? op.now : now);
                return projectFactorsForMode(r, this.sliceCfg);
            }

            case 'buildTriggerFactorMap': {
                const needed = op.neededKeys === undefined ? null : op.neededKeys;
                if (needed !== null && !(needed === undefined)) {
                    throw new Error('[harness] buildTriggerFactorMap 非 null neededKeys 属 M1-T4i，不进 T4c 运行集');
                }
                const r = fa.buildTriggerFactorMap(op.token, op.now !== undefined ? op.now : now, null);
                return projectFactorsForMode(r, this.sliceCfg);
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

                const cfg = this.sliceCfg;
                let expectedSorted;
                if (fullSorted.length === 23) {
                    expectedSorted = fullSorted.slice();
                } else {
                    for (const k of cfg.getFactorKeysEmptyUnion) {
                        if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺 ${this.slice} 键 ${k}`);
                    }
                    expectedSorted = [...cfg.getFactorKeysEmptyUnion].sort();
                    if (expectedSorted.length !== cfg.getFactorKeysEmptyCount) {
                        throw new Error(`[harness] ${this.slice} 键投影应 ${cfg.getFactorKeysEmptyCount} 键，得 ${expectedSorted.length}`);
                    }
                    if (this.slice === 'M1-T4c') {
                        if (fullSorted.length !== 490) {
                            throw new Error(`[harness] T4c JS getFactorKeys 全量应 490 键，得 ${fullSorted.length}`);
                        }
                        if (fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') {
                            throw new Error(`[harness] T4c JS getFactorKeys sha 异常: ${fullKeysSha256}`);
                        }
                    }
                }
                return new Set(expectedSorted);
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

            case 'getInstanceState': {
                return {
                    stats: fa.getStats(),
                    trackedTokens: fa.getTrackedTokens(),
                    preFilter: fa._preFilter === null ? null : fa._preFilter.map((r) => ({
                        minAgeMinutes: r.minAgeMinutes, maxAgeMinutes: r.maxAgeMinutes,
                    })),
                    preFilterSkipped: fa._preFilterSkipped,
                    lifetimeVolumes: new Map([...fa._lifetimeVolumes.entries()].map(([k, v]) => [k, { buy: v.buy, sell: v.sell }])),
                    tradedBlockChainsByToken: new Map([...fa._tradedBlockChainsByToken.entries()].map(([k, arr]) => [k, arr.map((e) => ({ blockNumber: e.blockNumber, ts: e.ts, price: e.price }))])),
                    tradedBlockCountsByToken: new Map(fa._tradedBlockCountsByToken),
                    gradFundsThresholds: [...fa._gradFundsThresholds.entries()],
                    flapP0Cache: fa._flapP0Cache === null ? null : new Map(fa._flapP0Cache),
                    bcRingEnabled: fa._bcRingEnabled,
                    substantialTickBnb: fa._substantialTickBnb,
                    maxTrackedTokens: fa._maxTrackedTokens,
                };
            }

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

            case 'fitFlapP0':
                return fa._fitFlapP0(op.ticks || []);

            case 'perTokenLaunch': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] perTokenLaunch: token ${op.token} 无 state`);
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
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] pruneRecentTicks: token ${op.token} 无 state`);
                const n = op.now !== undefined ? op.now : now;
                fa._pruneRecentTicks(state, n);
                return undefined;
            }

            case 'pruneActivityEvents': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] pruneActivityEvents: token ${op.token} 无 state`);
                const n = op.now !== undefined ? op.now : now;
                fa._pruneActivityEvents(state, n);
                return undefined;
            }

            case 'pruneBundleEvents': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] pruneBundleEvents: token ${op.token} 无 state`);
                const n = op.now !== undefined ? op.now : now;
                fa._pruneBundleEvents(state, n);
                return undefined;
            }

            case 'pruneRelPriceTrend': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] pruneRelPriceTrend: token ${op.token} 无 state`);
                const n = op.now !== undefined ? op.now : now;
                fa._pruneRelPriceTrend(state, n);
                return undefined;
            }

            case 'markCheatGateEvaluated':
                return rec.ctor.markCheatGateEvaluated(op.token, op.vsLaunchPct);

            case 'getCheatGatePriceAnchor':
                return rec.ctor.getCheatGatePriceAnchor(op.token);

            case 'clearCheatGatePriceAnchor':
                return rec.ctor.clearCheatGatePriceAnchor(op.token);

            // ── T4c 新增 ops ──
            case 'callWindowFloorStats': {
                const W = rec.ctor.windowFloorStats;
                const args = op.args !== undefined ? op.args : [
                    op.arr === undefined ? null : op.arr,
                    op.lastPruned === undefined ? null : op.lastPruned,
                    op.now !== undefined ? op.now : now,
                    op.winSec,
                ];
                return W(...args);
            }

            case 'callDualWindowFloorStats': {
                const D = rec.ctor._dualWindowFloorStats;
                const args = op.args !== undefined ? op.args : [
                    op.arr === undefined ? null : op.arr,
                    op.lastPruned === undefined ? null : op.lastPruned,
                    op.now !== undefined ? op.now : now,
                ];
                return D(...args);
            }

            case 'callWindowFloorBatch': {
                const W = rec.ctor.windowFloorStats;
                const D = rec.ctor._dualWindowFloorStats;
                const cases = op.cases || [];
                const out = [];
                for (const c of cases) {
                    const arr = c.arr === undefined ? null : c.arr;
                    const lp = c.lastPruned === undefined ? null : c.lastPruned;
                    const nowMs = c.now;
                    const winSec = c.winSec !== undefined ? c.winSec : 180;
                    out.push({
                        w: W(arr, lp, nowMs, winSec),
                        dual: D(arr, lp, nowMs),
                    });
                }
                return out;
            }

            case 'callRsi':
                return fa._rsi(op.closes, op.period);

            case 'callFlexFallLegFactors': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] callFlexFallLegFactors: token ${op.token} 无 state`);
                return fa._flexFallLegFactors(state, op.now !== undefined ? op.now : now);
            }

            case 'callTrendCognitionFactors': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] callTrendCognitionFactors: token ${op.token} 无 state`);
                let needed = null;
                if (op.neededKeys !== undefined && op.neededKeys !== null) {
                    if (op.neededKeys instanceof Set) needed = op.neededKeys;
                    else if (Array.isArray(op.neededKeys)) needed = new Set(op.neededKeys);
                    else throw new Error('[harness] callTrendCognitionFactors.neededKeys 须为 null/数组/Set');
                }
                return fa._trendCognitionFactors(state, op.now !== undefined ? op.now : now, needed);
            }

            case 'callHolderHistoryFactors': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] callHolderHistoryFactors: token ${op.token} 无 state`);
                return fa._holderHistoryFactors(state);
            }

            case 'callBlockRiseLegFactors': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] callBlockRiseLegFactors: token ${op.token} 无 state`);
                return fa._blockRiseLegFactors(state);
            }

            case 'callTradedBlockChgFactors': {
                const state = fa.getTokenState(op.token);
                if (!state) throw new Error(`[harness] callTradedBlockChgFactors: token ${op.token} 无 state`);
                return fa._tradedBlockChgFactors(state);
            }

            default:
                throw new Error(`[harness] 未知 op: ${kind}`);
        }
    }

    _runDetectorOp(op, kind) {
        if (kind === 'getDetectors') {
            const trend = this._ensureDetector('trend', undefined, false);
            const holder = this._ensureDetector('holderTrend', undefined, false);
            return {
                _trendDetector: this._detectorSnapshot(trend, 'trend'),
                _holderTrendDetector: this._detectorSnapshot(holder, 'holderTrend'),
            };
        }
        // callDetector
        const which = op.which;
        const method = op.method;
        const det = this._ensureDetector(which, op.config, op.config !== undefined);
        const input = op.input;
        switch (method) {
            case 'detect': return det.detect(input);
            case 'calculateCV': return det._calculateCV(input);
            case 'confirmDirection': return det._confirmDirection(input);
            case 'calculateTrendStrength': return det._calculateTrendStrength(input);
            case 'calculateDecreaseStats': return det.calculateDecreaseStats(input);
            case 'linearRegressionSlope': return det._calculateLinearRegressionSlope(input);
            case 'median': return det._median(input);
            case 'updateConfig': return det.updateConfig(input);
            case 'fourStepMethod': return det._fourStepMethod(input);
            default: throw new Error(`[harness] 未知 detector method: ${method}`);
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
 * 执行一个已解码的 fixture 定义（def.ops 为解码后 JS 值），返回期望对象：
 *   { expect, events, jsOracle? }
 * options: { slice?, expectIds? }
 */
function executeFixture(def, options = {}) {
    const slice = normalizeSlice(options.slice || def.slice);
    const runner = new FaFixtureRunner(def, { slice });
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
    T4B_KEYS, T4B_KEY_HASH, EXPECTED_T4B_KEY_HASH,
    T4C_KEYS, T4C_KEY_HASH, EXPECTED_T4C_KEY_HASH, T4C_GRADUAL_KEYS,
    T4C_PROJECTION_KEYS, T4C_FACTOR_KEYS_UNION, T4C_EXTRA_STATE_FIELDS,
    T4B_PROJECTION_KEYS, T4B_FACTOR_KEYS_UNION, GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS, ALL_STATE_FIELDS, ROSTER_SETTERS,
    SLICE_CONFIG, loadFreshFA, encode, decode, validateEncoded, sha256,
    projectFactors, executeFixture,
};
