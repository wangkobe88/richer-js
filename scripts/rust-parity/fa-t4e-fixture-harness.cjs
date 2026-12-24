'use strict';
/**
 * M1-T4e FourMemeFactorAggregator fixture harness（零 DB 零网络）。
 *
 * 在 T4a/T4b/T4c harness 基础上扩展 M1-T4e slice（不改动 T4a/T4b/T4c harness 与既有 fixtures）：
 *   - M1-T4e 投影：T4A(38) ∪ T4B(82) ∪ T4C(80，渐进键缺席省略) ∪ T4E(81) = 281 键；
 *     T4A/T4B/T4E 严格全在；T4C 中 23 个渐进键按 JS factors hasOwnProperty 决定在场/缺席（缺席不得补 null）。
 *   - 三投影模式（spec §12.1）：full（81 全在）/ neededKeys（presentKeys+absentKeys+values）/
 *     subset（requestedKeys+actualKeys+values，actualKeys 集合必须等于 requestedKeys 集合）。
 *     neededKeys/subset 不套 81 全在断言。
 *   - 新增 T4e state 字段白名单（67 字段 + `_slowDevBuyRing`/`_firstBlockBuyerBnb`；与 Rust encode.rs 同步）。
 *   - T4e 专用 ops（全部真实 JS 可达入口）：
 *       buildNeededFactorMap / buildSubsetFactorMap / callBundleClusterFactors /
 *       callFirstBigBuySinceFactors / callBundledAvgTradeFactors /
 *       callCurBlockPriceFactors / callPrevBlockPriceFactors / callPeakMcapFactor /
 *       callCurBlockSellBundleDump
 *     另沿用 T4a/T4b/T4c 通用 ops（processTick/applyWalletTick/buildFactorMap/getTokenState/
 *     patchTokenState/getFactorKeys/prune helpers 等）。
 *   - events tick 字段沿用 T4a/T4b/T4c 8 字段（payload.tick）；factors 走 T4e 完整投影。
 *
 * 所有期望由真实 require JS 运行得出，不手写数值。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const H = require('./fa-t4a-fixture-harness.cjs');
const B = require('./fa-t4b-fixture-harness.cjs');
const C = require('./fa-t4c-fixture-harness.cjs');
const {
    ROOT, FA_PATH, T4A_KEYS, T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH, GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS, ROSTER_SETTERS, loadFreshFA, encode, decode, validateEncoded, sha256,
} = H;
const {
    T4B_KEYS, T4B_KEY_HASH, EXPECTED_T4B_KEY_HASH,
} = B;
const {
    T4C_KEYS, T4C_KEY_HASH, EXPECTED_T4C_KEY_HASH, T4C_GRADUAL_KEYS,
} = C;

// spec §1.1 T4e 81 键（顺序固定）
const T4E_KEYS = Object.freeze([
    'launchBigBuyBnb', 'launchBundleClusterSharePct', 'launchBundleClusterSize',
    'launchBundleWaveMaxBnb', 'launchBundleWaveMaxWalletBnb', 'launchBundleWaveMinWallets',
    'launchBuyBundleDominancePct', 'launchBuyBundleWaves', 'launchEqualClusterBnb',
    'launchEqualClusterWallets', 'launchFirstBlockWallets', 'launchFirstSecondBuyBnb',
    'launchFirstWaveWallets', 'launchPostFirstSecondMaxWalletBuyBnb', 'launchSellBundleClusterSize',
    'bundle2WalletBnbSharePct', 'bundle2WalletBnbShareWin32Pct', 'bundle2WalletBnbShareWinPct',
    'bundle4WalletBuyerSharePct', 'bundle4WalletPerWalletMedianBnb', 'bundleBlockDensityPct',
    'bundleClusterAmountRatio', 'bundleClusterEvenGap', 'bundleClusterHoldCircPct',
    'bundleClusterSameTrader', 'bundleClusterSharePct', 'bundleClusterSize',
    'maxBlockBuyBnb', 'top2BlockBuyBnb', 'evenClusterGroups', 'evenClusterHoldCircPct',
    'evenClusterWallets', 'top2BundleClusterHoldCircPct', 'top3BundleClusterHoldCircPct',
    'firstBlockBuyAmountSharePct', 'firstBlockBuyMaxWalletBnb', 'firstBlockBuyShare',
    'firstBlockBuySupplyPct', 'firstBlockBuyTotalBnb', 'firstBlockRiseFromLaunchPct',
    'microBundleBlockCount', 'microBundleBlockStreak', 'smallBundle5WalletBuyerSharePct',
    'maxSingleBuyTickBnb', 'singleSellerBlockSellBnb', 'sbEqBnbPairCount',
    'sbEqBnbPairSellSharePct', 'exactRoundTripSellSharePct', 'exactRoundTripWalletSharePct',
    'crossWalletExactSellCount', 'entryBundleBuyClusters', 'entryBundlePairGapSec',
    'buyAmountCoreCount', 'buyAmountCoreRatio', 'bundledAvgTradeBnb300', 'bundledEffBuyers300',
    'buyVolumeBnbSinceFirstBigBuy05', 'buyVolumeBnbSinceFirstBigBuy08',
    'tokenAgeSecSinceFirstBigBuy05', 'tokenAgeSecSinceFirstBigBuy08',
    'tradedBlkCountSinceFirstBigBuy05', 'tradedBlkCountSinceFirstBigBuy08',
    'tradesPerSecSinceFirstBigBuy05', 'tradesPerSecSinceFirstBigBuy08',
    'minMaxBlockSpanSinceFirstBigBuy05', 'minMaxBlockSpanSinceFirstBigBuy08',
    'launchToFirstBigBuy05Sec', 'launchToFirstBigBuy08Sec',
    'curBlockBuyBnb', 'curBlockChgPct', 'curBlockSellBundleDump', 'curBlockSellSharePct',
    'curBlockTotalBnb', 'peakMcapBnb', 'prevBlockChgPct', 'prevBlockSellSharePct',
    'sellStreakBlocks', 'blockGapLe1Pct16', 'blockGapLe1Pct64',
    'blockLiquidityCv', 'blockLiquidityMedBnb',
]);
const T4E_KEY_HASH = sha256([...T4E_KEYS].sort().join('\n'));
const EXPECTED_T4E_KEY_HASH = 'c70a58e144f003a044eb76be4a1358df3ef8e15a3bace6b33a02e00c996aed72';

// spec §2.3 空态默认：38 零 / 42 null（唯一其它 bundledEffBuyers300=1）
const T4E_EMPTY_ZERO_KEYS = Object.freeze([
    'launchBigBuyBnb', 'launchBundleClusterSharePct', 'launchBundleClusterSize',
    'launchBundleWaveMaxBnb', 'launchBundleWaveMaxWalletBnb', 'launchBundleWaveMinWallets',
    'launchBuyBundleDominancePct', 'launchBuyBundleWaves', 'launchEqualClusterBnb',
    'launchEqualClusterWallets', 'launchFirstBlockWallets', 'launchFirstSecondBuyBnb',
    'launchFirstWaveWallets', 'launchPostFirstSecondMaxWalletBuyBnb', 'launchSellBundleClusterSize',
    'bundleClusterAmountRatio', 'bundleClusterEvenGap', 'bundleClusterHoldCircPct',
    'bundleClusterSameTrader', 'bundleClusterSharePct', 'bundleClusterSize',
    'maxBlockBuyBnb', 'top2BlockBuyBnb', 'evenClusterGroups', 'evenClusterHoldCircPct',
    'evenClusterWallets', 'top2BundleClusterHoldCircPct', 'top3BundleClusterHoldCircPct',
    'microBundleBlockCount', 'microBundleBlockStreak', 'maxSingleBuyTickBnb',
    'singleSellerBlockSellBnb', 'sbEqBnbPairCount', 'crossWalletExactSellCount',
    'entryBundleBuyClusters', 'buyAmountCoreCount', 'bundledAvgTradeBnb300', 'sellStreakBlocks',
]);
const T4E_EMPTY_NULL_KEYS = Object.freeze([
    'bundle2WalletBnbSharePct', 'bundle2WalletBnbShareWin32Pct', 'bundle2WalletBnbShareWinPct',
    'bundle4WalletBuyerSharePct', 'bundle4WalletPerWalletMedianBnb', 'bundleBlockDensityPct',
    'firstBlockBuyAmountSharePct', 'firstBlockBuyMaxWalletBnb', 'firstBlockBuyShare',
    'firstBlockBuySupplyPct', 'firstBlockBuyTotalBnb', 'firstBlockRiseFromLaunchPct',
    'smallBundle5WalletBuyerSharePct', 'sbEqBnbPairSellSharePct', 'exactRoundTripSellSharePct',
    'exactRoundTripWalletSharePct', 'entryBundlePairGapSec', 'buyAmountCoreRatio',
    'buyVolumeBnbSinceFirstBigBuy05', 'buyVolumeBnbSinceFirstBigBuy08',
    'tokenAgeSecSinceFirstBigBuy05', 'tokenAgeSecSinceFirstBigBuy08',
    'tradedBlkCountSinceFirstBigBuy05', 'tradedBlkCountSinceFirstBigBuy08',
    'tradesPerSecSinceFirstBigBuy05', 'tradesPerSecSinceFirstBigBuy08',
    'minMaxBlockSpanSinceFirstBigBuy05', 'minMaxBlockSpanSinceFirstBigBuy08',
    'launchToFirstBigBuy05Sec', 'launchToFirstBigBuy08Sec',
    'curBlockBuyBnb', 'curBlockChgPct', 'curBlockSellBundleDump', 'curBlockSellSharePct',
    'curBlockTotalBnb', 'peakMcapBnb', 'prevBlockChgPct', 'prevBlockSellSharePct',
    'blockGapLe1Pct16', 'blockGapLe1Pct64', 'blockLiquidityCv', 'blockLiquidityMedBnb',
]);
const T4E_EMPTY_OTHER = Object.freeze({ bundledEffBuyers300: 1 });

// spec §4.3 T4e 在 _SUBSET_FAST_KEY_LIST 的 32 键
const T4E_SUBSET_FAST_KEYS = Object.freeze([
    'blockGapLe1Pct16', 'blockGapLe1Pct64', 'blockLiquidityCv', 'blockLiquidityMedBnb',
    'bundle2WalletBnbSharePct', 'bundle2WalletBnbShareWinPct', 'bundle2WalletBnbShareWin32Pct',
    'bundleBlockDensityPct', 'entryBundleBuyClusters', 'entryBundlePairGapSec',
    'firstBlockBuyAmountSharePct', 'firstBlockBuyShare', 'firstBlockBuySupplyPct',
    'firstBlockRiseFromLaunchPct', 'launchBundleClusterSharePct', 'launchBundleClusterSize',
    'launchBuyBundleDominancePct', 'launchBuyBundleWaves', 'launchFirstBlockWallets',
    'launchFirstWaveWallets', 'launchSellBundleClusterSize', 'maxBlockBuyBnb', 'top2BlockBuyBnb',
    'curBlockChgPct', 'curBlockTotalBnb', 'curBlockSellSharePct', 'curBlockSellBundleDump',
    'curBlockBuyBnb', 'peakMcapBnb', 'prevBlockSellSharePct', 'prevBlockChgPct', 'sellStreakBlocks',
]);

// T4e 11 键（bundleCluster helper 输出，不含 T4d maxBlockBuyCircPct）
const T4E_BUNDLE_CLUSTER_11_KEYS = Object.freeze([
    'bundleClusterSize', 'bundleClusterSharePct', 'bundleClusterAmountRatio',
    'bundleClusterEvenGap', 'bundleClusterSameTrader', 'bundleClusterHoldCircPct',
    'top2BundleClusterHoldCircPct', 'top3BundleClusterHoldCircPct',
    'evenClusterHoldCircPct', 'evenClusterWallets', 'evenClusterGroups',
]);
const T4E_BUNDLE_OUT_FIELDS = Object.freeze([
    'blk', 'wallets', 'windowBuyBnb', 'circTokens', 'maxBlockBuyTokens', 'maxBlockBuyBlk',
    'maxAllBlockHoldTokens', 'top2UnionHoldTokens', 'top3UnionHoldTokens', 'evenUnionHoldTokens',
]);

// spec §12.2 T4e 67 字段（全部可 getTokenState 观察/patchTokenState 种状态）
const T4E_STATE_FIELDS_67 = Object.freeze([
    '_bundleEvents', '_walletFirstBuyTs', '_blockBuyAgg', '_maxBlockBuyTokens',
    '_maxBlockBuyBlk', '_maxBlockBuyBnb', '_maxBlockBuyBnbBlk', '_secondBlockBuyBnb',
    '_secondBlockBuyBlk', '_maxBuyBlockWallets', '_blockBuyWalletsAll', '_blockBuyBnbAll',
    '_blockFirstTsAll', '_blockTickCountAll', '_multiWalletBlockBuyers',
    '_blockBuyWalletBnbAll', '_smallBundle5BlockQualified', '_smallBundle5WalletBlockCount',
    '_maxSingleBuyTickBnb', '_buyAmountsAll', '_rtWalletBuyTok', '_rtWalletSellTok',
    '_rtWalletExactCount', '_rtAmtBook', '_rtTotalSells', '_rtExactSellCount',
    '_rtCrossExactSellCount', '_rtArrivalSeq', '_sbEqBnbPairCount', '_sbEqBnbSellCount',
    '_sbEqBnbBlockSells', '_sbEqBnbArrivalSeq', '_evenBuyBuckets', '_buyBlockCount',
    '_bundleBlockCount', '_buyBlocks', '_buyMaxBlock', '_buyBlockWinRing',
    '_bundle2WalletBnb', '_totalBuyBlockBnb', '_blockLiqMap', '_sellBlockMap',
    '_entrySmallSellBlocks', '_entrySmallSellBundleCandidateBlocks',
    '_entrySmallSellBundlePruneAt', '_walletFirstBuyBlock', '_blkCur', '_prevClosedBlkClose',
    '_prevBlockStat', '_sellStreakBlocks', '_bundleBlocks', '_bundleMaxBuyBlock',
    '_bundleCountingSince', '_entryBundleBuyClusters', '_entryBundlePairMinGapSec',
    '_bundleClusterTs', '_pendingBundleBlock', '_maxEqualBundleWallets', '_launchWindowClosed',
    '_launchFrozen', '_launchWalletBuys', '_launchFirstBuys', '_launchBuyBnb',
    '_launchBlkFirstTs', '_launchWalletSells', '_launchBlockSellWallets', '_launchBlockBuys',
]);
// T4e 额外读取的上游字段（T4d/T4f 写点；独立 fixture 以 patchTokenState 种/隔离）
const T4E_EXTRA_STATE_FIELDS = Object.freeze([
    ...T4E_STATE_FIELDS_67,
    '_slowDevBuyRing',        // T4d 写 / T4e _bundledAvgTradeFactors 读
    '_firstBlockBuyerBnb',    // T4f 写 / T4e firstBlockBuyMaxWalletBnb 读
    '_blockGapRing',          // T4b 写 / T4e blockGapLe1 读（已在 T4b 白名单）
    '_relHighestPriceBnb',    // T4c 写 / T4e peakMcapBnb 读（已在 T4c 白名单）
]);

const ALL_STATE_FIELDS = new Set([...C.ALL_STATE_FIELDS, ...T4E_EXTRA_STATE_FIELDS]);
const DEFAULT_STATE_FIELD_SET = new Set(DEFAULT_STATE_FIELDS);

const T4E_PROJECTION_KEYS = Object.freeze([...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS, ...T4E_KEYS]);
const T4E_FACTOR_KEYS_UNION = Object.freeze(
    [...new Set([...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS, ...T4E_KEYS])].sort(),
);

const SLICE_CONFIG = Object.freeze({
    'M1-T4a': { getFactorKeysEmptyCount: 61, getFactorKeysEmptyUnion: [...new Set([...T4A_KEYS, ...GRADUAL_KEYS])].sort() },
    'M1-T4b': { getFactorKeysEmptyCount: 143, getFactorKeysEmptyUnion: [...new Set([...T4A_KEYS, ...T4B_KEYS, ...GRADUAL_KEYS])].sort() },
    'M1-T4c': { getFactorKeysEmptyCount: 200, getFactorKeysEmptyUnion: [...new Set([...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS])].sort() },
    'M1-T4e': { getFactorKeysEmptyCount: 281, getFactorKeysEmptyUnion: T4E_FACTOR_KEYS_UNION },
});

function normalizeSlice(slice) {
    const s = slice || 'M1-T4e';
    if (!SLICE_CONFIG[s]) throw new Error(`[harness] 未知 slice: ${s}`);
    return s;
}

function hasOwn(obj, k) {
    return Object.prototype.hasOwnProperty.call(obj, k);
}

/**
 * T4e 完整投影（full 模式）：
 *   - T4A 38 / T4B 82 / T4E 81 必须全部 own 存在（缺即 throw）；
 *   - T4C 57 非渐进键必须存在；23 个渐进键按 JS factors hasOwnProperty 条件在场（缺席省略，不补 null）。
 */
function projectFullFactors(factors) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object') throw new Error(`projectFullFactors: factors 非对象 (${typeof factors})`);
    const out = {};
    for (const k of T4A_KEYS) {
        if (!hasOwn(factors, k)) throw new Error(`projectFullFactors: 缺少 T4A 键 ${k}`);
        out[k] = factors[k];
    }
    for (const k of T4B_KEYS) {
        if (!hasOwn(factors, k)) throw new Error(`projectFullFactors: 缺少 T4B 键 ${k}`);
        out[k] = factors[k];
    }
    for (const k of T4C_KEYS) {
        if (hasOwn(factors, k)) out[k] = factors[k];
        else if (!T4C_GRADUAL_KEYS.includes(k)) throw new Error(`projectFullFactors: 缺少 T4C 非渐进键 ${k}`);
    }
    for (const k of T4E_KEYS) {
        if (!hasOwn(factors, k)) throw new Error(`projectFullFactors: 缺少 T4E 键 ${k}`);
        out[k] = factors[k];
    }
    return out;
}

function projectNeededKeysResult(rawFactors) {
    if (rawFactors === null || rawFactors === undefined) return null;
    if (typeof rawFactors !== 'object') throw new Error('projectNeededKeysResult: 非对象');
    const presentKeys = [];
    const absentKeys = [];
    const values = {};
    for (const k of T4E_KEYS) {
        if (hasOwn(rawFactors, k)) {
            presentKeys.push(k);
            values[k] = rawFactors[k];
        } else {
            absentKeys.push(k);
        }
    }
    return { presentKeys, absentKeys, values };
}

function projectSubsetResult(rawFactors, requestedKeys) {
    if (rawFactors === null || rawFactors === undefined) return null;
    if (typeof rawFactors !== 'object') throw new Error('projectSubsetResult: 非对象');
    const requested = [...requestedKeys].sort();
    const actual = Object.keys(rawFactors).sort();
    if (actual.length !== requested.length || actual.some((k, i) => k !== requested[i])) {
        throw new Error(`projectSubsetResult: 实际键集 (${actual.length}) != 请求键集 (${requested.length}); actual=${actual.slice(0, 5)}… requested=${requested.slice(0, 5)}…`);
    }
    const values = {};
    for (const k of requested) values[k] = rawFactors[k];
    return { requestedKeys: requested, actualKeys: actual, values };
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

class FaT4eFixtureRunner {
    constructor(def, options = {}) {
        this.def = def;
        this.slice = normalizeSlice(options.slice || def.slice);
        this.FA = loadFreshFA();
        this.instances = new Map();
        this.nameOf = new Map();
        this.active = null;
        this.clockTarget = null;
        this.nowOverride = null;
        this.events = [];
        this.expect = {};
        this.oracleGetFactorKeys = [];
        this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-t4e-'));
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
                factors: projectFullFactors(payload.factors),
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
                if (r === null) return null;
                return {
                    factors: projectFullFactors(r.factors),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null) return null;
                return projectFullFactors(r);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, op.now !== undefined ? op.now : now);
                return projectFullFactors(r);
            }

            // ── T4e 三投影模式：neededKeys 慢路径（不套 81 全在断言）──
            case 'buildNeededFactorMap': {
                const state = fa.getTokenState(op.token);
                if (state === null) return null;
                if (!Array.isArray(op.neededKeys)) throw new Error('[harness] buildNeededFactorMap.neededKeys 须为数组');
                const raw = fa._buildFactorMap(state, op.now !== undefined ? op.now : now, {
                    neededKeys: new Set(op.neededKeys),
                });
                return projectNeededKeysResult(raw);
            }

            // ── T4e 三投影模式：subset 快路径（仅 requested 集合）──
            case 'buildSubsetFactorMap': {
                if (!Array.isArray(op.requestedKeys)) throw new Error('[harness] buildSubsetFactorMap.requestedKeys 须为数组');
                const raw = fa.buildTriggerFactorMap(op.token, op.now !== undefined ? op.now : now, op.requestedKeys);
                return projectSubsetResult(raw, op.requestedKeys);
            }

            // ── T4e 直接 helper ops（真实 JS 可达入口；与 buildFactorMap 同源）──
            case 'callBundleClusterFactors': {
                const state = fa.getTokenState(op.token);
                if (state === null) return null;
                let circDen = op.circDen;
                if (circDen === undefined) {
                    let posNetSum = 0;
                    for (const v of state._walletNetTokens.values()) if (v > 0) posNetSum += v;
                    circDen = Math.max(state._circTokens, posNetSum);
                }
                const out = {};
                const raw = fa._bundleClusterFactors(state, op.now !== undefined ? op.now : now, circDen, out);
                const factors = {};
                for (const k of T4E_BUNDLE_CLUSTER_11_KEYS) factors[k] = raw[k];
                const outP = {};
                for (const k of T4E_BUNDLE_OUT_FIELDS) outP[k] = out[k];
                return { factors, out: outP };
            }

            case 'callFirstBigBuySinceFactors': {
                const state = fa.getTokenState(op.token);
                if (state === null) return null;
                return fa._firstBigBuySinceFactors(state, op.now !== undefined ? op.now : now);
            }

            case 'callBundledAvgTradeFactors': {
                const state = fa.getTokenState(op.token);
                if (state === null) return null;
                return fa._bundledAvgTradeFactors(state, op.now !== undefined ? op.now : now);
            }

            case 'callCurBlockPriceFactors': {
                const state = fa.getTokenState(op.token);
                if (state === null) return null;
                return fa._curBlockPriceFactors(state);
            }

            case 'callPrevBlockPriceFactors': {
                const state = fa.getTokenState(op.token);
                if (state === null) return null;
                return fa._prevBlockPriceFactors(state);
            }

            case 'callPeakMcapFactor': {
                const state = fa.getTokenState(op.token);
                if (state === null) return null;
                return fa._peakMcapFactor(state);
            }

            case 'callCurBlockSellBundleDump': {
                const state = fa.getTokenState(op.token);
                if (state === null) return null;
                return fa._curBlockSellBundleDump(state);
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

                if (this.slice !== 'M1-T4e') {
                    throw new Error(`[harness] fa-t4e harness 只支持 M1-T4e slice，得 ${this.slice}`);
                }
                if (fullSorted.length !== 490) {
                    throw new Error(`[harness] T4e JS getFactorKeys 全量应 490 键，得 ${fullSorted.length}`);
                }
                if (fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') {
                    throw new Error(`[harness] T4e JS getFactorKeys sha 异常: ${fullKeysSha256}`);
                }
                for (const k of T4E_FACTOR_KEYS_UNION) {
                    if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺 M1-T4e 键 ${k}`);
                }
                if (T4E_FACTOR_KEYS_UNION.length !== 281) {
                    throw new Error(`[harness] T4e 键投影应 281 键，得 ${T4E_FACTOR_KEYS_UNION.length}`);
                }
                return new Set(T4E_FACTOR_KEYS_UNION);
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
 * 执行一个已解码的 fixture 定义（def.ops 为解码后 JS 值），返回期望对象：
 *   { expect, events, jsOracle? }
 * options: { slice?, expectIds? }
 */
function executeFixture(def, options = {}) {
    const slice = normalizeSlice(options.slice || def.slice);
    const runner = new FaT4eFixtureRunner(def, { slice });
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
    T4A_KEYS, T4B_KEYS, T4C_KEYS, T4E_KEYS,
    T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH, T4B_KEY_HASH, EXPECTED_T4B_KEY_HASH,
    T4C_KEY_HASH, EXPECTED_T4C_KEY_HASH, T4C_GRADUAL_KEYS,
    T4E_KEY_HASH, EXPECTED_T4E_KEY_HASH,
    T4E_EMPTY_ZERO_KEYS, T4E_EMPTY_NULL_KEYS, T4E_EMPTY_OTHER,
    T4E_SUBSET_FAST_KEYS, T4E_BUNDLE_CLUSTER_11_KEYS, T4E_BUNDLE_OUT_FIELDS,
    T4E_STATE_FIELDS_67, T4E_EXTRA_STATE_FIELDS,
    T4E_PROJECTION_KEYS, T4E_FACTOR_KEYS_UNION,
    GRADUAL_KEYS, DEFAULT_STATE_FIELDS, ALL_STATE_FIELDS, ROSTER_SETTERS,
    SLICE_CONFIG, loadFreshFA, encode, decode, validateEncoded, sha256,
    projectFullFactors, projectNeededKeysResult, projectSubsetResult,
    executeFixture,
};
