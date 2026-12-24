'use strict';
/**
 * M1-T4d FourMemeFactorAggregator fixture harness（零 DB 零网络，async）。
 *
 * 在 T4a/T4b/T4c harness 之上做 T4d 扩展（不修改 T4a/T4b/T4c harness 与既有 fixtures）：
 *   - slice 'M1-T4d'：75 键（顺序 = T4d spec §1.1；sha 5d975f90…）；
 *     投影 = T4A(strict) ∪ T4B(strict) ∪ T4C(条件在场) ∪ T4D(strict 75) = 275 键；
 *     getFactorKeys 空实例期望 = T4A∪T4B∪T4C∪T4D∪GRADUAL = 275 键
 *     （GRADUAL 23 键已包含在 T4C 80 键内；spec 文中 298 为重复计入，见报告）。
 *     支持 buildTriggerFactorMap 快速子集路径：op.expectKeys 显式键集投影。
 *   - async 执行：executeFixtureAsync(def, options)（9 个文件 loader 均 static async）。
 *   - 新 ops：
 *       名单/loader：setRosterPathOverride, fsStub, fsStubClear, callLoader,
 *                   callParseFamousBehaviorSection
 *       构建：buildFactorMapNeeded, countFactorKeys, buildTriggerFactorMap(expectKeys)
 *       gmgnEntry：setGmgnEntryFactors, getGmgnEntryFactors, clearGmgnEntryFactors
 *       helper：callDumpScan, callDumpTouch, callNoteSmartPosition, callNoteSmartInflow,
 *               callEvalInflowEvent, callNoteFollowCrowd, callNoteFamousFlow,
 *               callNoteFamousLifetimeBuy, callNoteSmartFlow, callNoteSmartLifetimeBuy,
 *               callNoteFamousLaunchZoneFlow, callCountFamousNearLaunchBuy,
 *               callSweepBlockStats, callIsInflowWallet, callIsFreshWallet,
 *               callSmartPosStep, callSmartPosReplay
 *   - ALL_STATE_FIELDS 扩展 T4d 字段；ROSTER_SETTERS 补 sybil。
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
    T4B_KEYS, T4B_KEY_HASH, EXPECTED_T4B_KEY_HASH, T4B_PROJECTION_KEYS,
    T4B_FACTOR_KEYS_UNION,
} = B;
const {
    T4C_KEYS, T4C_KEY_HASH, EXPECTED_T4C_KEY_HASH, T4C_GRADUAL_KEYS,
    T4C_PROJECTION_KEYS, T4C_FACTOR_KEYS_UNION,
} = C;

// T4d spec §1.1 75 键（顺序 = spec 表序）
const T4D_KEYS = Object.freeze([
    'top1HolderCircPct', 'top1HolderSupplyPct', 'top2HolderCircPct', 'top2HolderSupplyPct',
    'top3HolderShare', 'top5HolderShare', 'maxBlockBuyCircPct', 'maxBlockBuyWallets',
    'postSweepMedBlockBuyBnb', 'bigHolderPresent', 'bigHolderShare', 'bigHolderTotal',
    'counterpartyOverlapRate', 'counterpartyOverlapVolume', 'sniperHolderShare', 'smartBotCount',
    'gmgnUserPct', 'gmgnProfiledBuyerPct', 'maxCopyWalletHolderCircPct', 'famousBuySharePct',
    'famousCopyWalletCircPct', 'famousCopyWalletSupplyPct', 'famousEarlyBuySharePct',
    'famousFollowSlotMaxWallets', 'famousHoldSharePct', 'famousLifetimeBuyBnb',
    'famousLifetimeBuyN', 'famousParticipantWallets', 'famousSellPendingSec',
    'sinceLastFamousAnyBuySec', 'sinceLastFamousBigBuySec', 'recentFamousSellBnb',
    'famousHolderBuyBnb', 'famousHolderBuyN', 'famousHolderHoldSharePct', 'famousHolderSinceBuySec',
    'famousPartialBuyBnb', 'famousPartialBuyN', 'famousPartialHoldSharePct', 'famousPartialSinceBuySec',
    'famousScalperBuyBnb', 'famousScalperBuyN', 'famousScalperHoldSharePct', 'famousScalperSinceBuySec',
    'famousSwingBuyBnb', 'famousSwingBuyN', 'famousSwingHoldSharePct', 'famousSwingSinceBuySec',
    'smartBigPosRemainPct', 'smartBigPosWallets', 'smartCopyWalletCircPct', 'smartLifetimeBuyN',
    'sinceLastSmartAnyBuySec', 'sinceLastSmartBigBuySec', 'recentSmartSellBnb',
    'notoriousWalletCircPct', 'notoriousWalletSupplyPct', 'cheatCrewBuyBnb', 'cheatCrewWallets',
    'sybilClusterHolderCircPct', 'buyVolumeBnbExSybil', 'devHoldSupplyPct', 'devSelfBuySupplyPct',
    'dumpingBuyerLastSellSec', 'dumpingBuyerMaxBuyBnb', 'firstBigBuyerHoldPct', 'machineNetBuy180',
    'smartInflowReady', 'gmgnEntryChecked', 'gmgnEntryPresent', 'gmgnEntryRenownedWallets',
    'gmgnEntrySmartWallets', 'gmgnEntryWhaleWallets', 'bigBuyersCount', 'bigBuyersHeldDust',
]);
const T4D_KEY_HASH = sha256([...T4D_KEYS].sort().join('\n'));
const EXPECTED_T4D_KEY_HASH = '5d975f90de513a000ca92c94e39ace191b724db36e50a43264a7475356d462dc';

// T4d spec §10.3.2 状态白名单扩展
const T4D_EXTRA_STATE_FIELDS = Object.freeze([
    '_devWallets', '_earlyBuyBnb', '_earlyFamousBuyBnb', '_walletRoutedBuyBnb',
    '_smartBotBuyBnb', '_bigBuyerCohort', 'bigBuyersCount', 'bigBuyersHeldDust',
    '_gmgnBuyerSeen', '_gmgnBuyerProfiled', '_walletDump', '_dumpArrivalSeq', '_dumpBest',
    '_famousNearLaunchBuys', '_famousNearLaunchBuyBnb', '_famousLaunchZoneBuyBnb',
    '_famousLaunchZoneSellBnb', '_famousBigBuyLastAt', '_famousAnyBuyLastAt',
    '_famousSellEvents', '_famousSellPendAt', '_famousFollowMaxWallets', '_famousFollowAnchors',
    '_famousLifetimeBuyBnb', '_famousLifetimeBuyWallets', '_famousBuyWalletsExNotorious',
    '_famousGrpBuyWallets', '_famousGrpBuyBnb', '_famousGrpLastBuyAt', '_famousGrpPosNet',
    '_smartLifetimeBuyWallets', '_smartPosPeak', '_smartPosArrivalSeq', '_smartBigBuyLastAt',
    '_smartSellEvents', '_smartAnyBuyLastAt', '_machineFlowRing', '_inflowEntities',
    '_inflowEventAt', '_firstBigBuyer', '_slowDevBuyRing', '_evenBuyBuckets',
    '_maxBuyBlockWallets', '_blockBuyWalletsAll', '_blockBuyBnbAll', '_maxBlockBuyTokens',
    '_maxBlockBuyBlk',
]);

const ALL_STATE_FIELDS = new Set([
    ...H.ALL_STATE_FIELDS, ...B.ALL_STATE_FIELDS, ...C.ALL_STATE_FIELDS, ...T4D_EXTRA_STATE_FIELDS,
]);

const ROSTER_SETTERS_T4D = Object.freeze({
    ...ROSTER_SETTERS,
    sybil: 'setSybilClustersForTest',
});

const ROSTER_FILES = Object.freeze([
    'copy-wallet-roster.json', 'famous-copy-wallets.json', 'notorious-wallets.json',
    'smartmoney-accum.json', 'machine-wallets.json', 'gmgn-profiled-wallets.json',
    'sybil-clusters.json', 'sybil-clusters-manual.json', 'cheat-crew-wallets.json',
]);

const LOADER_METHODS = Object.freeze({
    copy: 'loadCopyWalletRoster',
    famousCopy: 'loadFamousCopyWallets',
    famousBehavior: 'loadFamousBehaviorGroups',
    notorious: 'loadNotoriousWallets',
    smartMoney: 'loadSmartMoneyWallets',
    machine: 'loadMachineWallets',
    gmgnProfiled: 'loadGmgnProfiledWallets',
    sybil: 'loadSybilClusters',
    cheatCrew: 'loadCheatCrewWallets',
});

const T4D_PROJECTION_KEYS = Object.freeze([...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS, ...T4D_KEYS]);
const T4D_FACTOR_KEYS_UNION = Object.freeze(
    [...new Set([...T4A_KEYS, ...T4B_KEYS, ...T4C_KEYS, ...T4D_KEYS, ...GRADUAL_KEYS])].sort(),
);
const T4D_STRICT_KEYS = Object.freeze([...T4A_KEYS, ...T4B_KEYS, ...T4D_KEYS]);

const SLICE_CONFIG = Object.freeze({
    'M1-T4a': {
        sliceKeys: T4A_KEYS,
        projectionMode: 'strict',
        projectionKeys: T4A_KEYS,
        getFactorKeysEmptyCount: 61,
        getFactorKeysEmptyUnion: Object.freeze([...new Set([...T4A_KEYS, ...GRADUAL_KEYS])]),
    },
    'M1-T4b': {
        sliceKeys: T4B_KEYS,
        projectionMode: 'strict',
        projectionKeys: T4B_PROJECTION_KEYS,
        getFactorKeysEmptyCount: 143,
        getFactorKeysEmptyUnion: T4B_FACTOR_KEYS_UNION,
    },
    'M1-T4c': {
        sliceKeys: T4C_KEYS,
        projectionMode: 't4c',
        projectionKeys: T4C_PROJECTION_KEYS,
        getFactorKeysEmptyCount: 200,
        getFactorKeysEmptyUnion: T4C_FACTOR_KEYS_UNION,
    },
    'M1-T4d': {
        sliceKeys: T4D_KEYS,
        projectionMode: 't4d',
        projectionKeys: T4D_PROJECTION_KEYS,
        getFactorKeysEmptyCount: T4D_FACTOR_KEYS_UNION.length,
        getFactorKeysEmptyUnion: T4D_FACTOR_KEYS_UNION,
    },
});

function normalizeSlice(slice) {
    const s = slice || 'M1-T4d';
    if (!SLICE_CONFIG[s]) throw new Error(`[harness] 未知 slice: ${s}`);
    return s;
}

function getFactorKeysExpected(landedSlices) {
    const slices = landedSlices || ['T4a', 'T4b', 'T4c', 'T4d'];
    const keys = new Set();
    const add = (arr) => arr.forEach((k) => keys.add(k));
    if (slices.includes('T4a')) add(T4A_KEYS);
    if (slices.includes('T4b')) add(T4B_KEYS);
    if (slices.includes('T4c')) add(T4C_KEYS);
    if (slices.includes('T4d')) add(T4D_KEYS);
    add(GRADUAL_KEYS);
    return [...keys].sort();
}

function projectFactorsForMode(factors, cfg, expectKeys) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object') throw new Error(`projectFactors: factors 非对象 (${typeof factors})`);
    const out = {};
    if (Array.isArray(expectKeys)) {
        for (const k of expectKeys) {
            if (!Object.prototype.hasOwnProperty.call(factors, k)) {
                throw new Error(`projectFactors: JS factors 缺少 expectKeys 键 ${k}`);
            }
            out[k] = factors[k];
        }
        return out;
    }
    if (cfg.projectionMode === 't4d' || cfg.projectionMode === 't4c') {
        for (const k of T4A_KEYS) {
            if (!Object.prototype.hasOwnProperty.call(factors, k)) {
                throw new Error(`projectFactors: JS factors 缺少投影键 ${k}`);
            }
            out[k] = factors[k];
        }
        for (const k of T4B_KEYS) {
            if (!Object.prototype.hasOwnProperty.call(factors, k)) {
                throw new Error(`projectFactors: JS factors 缺少投影键 ${k}`);
            }
            out[k] = factors[k];
        }
        for (const k of T4C_KEYS) {
            if (Object.prototype.hasOwnProperty.call(factors, k)) out[k] = factors[k];
        }
        if (cfg.projectionMode === 't4d') {
            for (const k of T4D_KEYS) {
                if (!Object.prototype.hasOwnProperty.call(factors, k)) {
                    throw new Error(`projectFactors: JS factors 缺少 T4d 键 ${k}`);
                }
                out[k] = factors[k];
            }
        }
        return out;
    }
    for (const k of cfg.projectionKeys) {
        if (!Object.prototype.hasOwnProperty.call(factors, k)) {
            throw new Error(`projectFactors: JS factors 缺少投影键 ${k}`);
        }
        out[k] = factors[k];
    }
    return out;
}

function projectFactors(factors, projectionKeysOrSliceCfg) {
    if (typeof projectionKeysOrSliceCfg === 'string' && SLICE_CONFIG[projectionKeysOrSliceCfg]) {
        return projectFactorsForMode(factors, SLICE_CONFIG[projectionKeysOrSliceCfg], null);
    }
    if (Array.isArray(projectionKeysOrSliceCfg)) {
        return projectFactorsForMode(factors, SLICE_CONFIG['M1-T4d'], projectionKeysOrSliceCfg);
    }
    return projectFactorsForMode(factors, SLICE_CONFIG['M1-T4d'], null);
}

function makeEnoent(p) {
    const e = new Error(`ENOENT: no such file or directory, open '${p}'`);
    e.code = 'ENOENT';
    return e;
}

class FaT4dFixtureRunner {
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
        this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-t4d-'));
        this.fakeRosterDir = null;
        this.callPathOverride = null;
        this.fsStubs = new Map(); // basename -> {kind, data}
        this._origDateNow = Date.now;
        this._patchingIo = false;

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
                factors: projectFactorsForMode(payload.factors, this.sliceCfg, null),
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
        for (const [key, setterName] of Object.entries(ROSTER_SETTERS_T4D)) {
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

    _state(fa, token, label) {
        const state = fa.getTokenState(token);
        if (!state) throw new Error(`[harness] ${label}: token ${token} 无 state`);
        return state;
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

    _installIoPatches() {
        if (this._patchingIo) return;
        this._patchingIo = true;
        this._origPathResolve = path.resolve;
        this._origReadFileSync = fs.readFileSync;
        const self = this;
        path.resolve = function patchedResolve(...args) {
            const last = args[args.length - 1];
            if (typeof last === 'string' && ROSTER_FILES.includes(last)) {
                if (self.callPathOverride && self.callPathOverride.file === last) {
                    return self.callPathOverride.path;
                }
                if (self.fakeRosterDir !== null && self.fakeRosterDir !== undefined) {
                    return path.posix.join(String(self.fakeRosterDir).replace(/\\/g, '/'), last);
                }
            }
            return self._origPathResolve.apply(path, args);
        };
        fs.readFileSync = function patchedReadFileSync(p, ...rest) {
            const base = typeof p === 'string' ? path.basename(p) : '';
            if (base && self.fsStubs.has(base)) {
                const stub = self.fsStubs.get(base);
                if (stub.kind === 'enoent') throw makeEnoent(String(p));
                if (stub.kind === 'corrupt') return String(stub.data);
                if (stub.kind === 'json') return JSON.stringify(stub.data);
                throw new Error(`[harness] 未知 fsStub kind: ${stub.kind}`);
            }
            return self._origReadFileSync.call(fs, p, ...rest);
        };
    }

    _restoreIoPatches() {
        if (!this._patchingIo) return;
        path.resolve = this._origPathResolve;
        fs.readFileSync = this._origReadFileSync;
        this._patchingIo = false;
    }

    async run() {
        const origDateNow = Date.now;
        Date.now = () => this._currentNow();
        this._installIoPatches();
        try {
            for (let i = 0; i < this.def.ops.length; i++) {
                const op = this.def.ops[i];
                if (!op || typeof op.op !== 'string') throw new Error(`[harness] ops[${i}] 非法`);
                let result;
                let thrown = null;
                try {
                    result = await this._runOpAsync(op);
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
            this._restoreIoPatches();
        }
        return this;
    }

    async _runOpAsync(op) {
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
            for (const setterName of Object.values(ROSTER_SETTERS_T4D)) old[setterName](null);
            this.FA = loadFreshFA();
            return undefined;
        }
        if (kind === 'fsStub') {
            if (!op.target) throw new Error('[harness] fsStub.target 必填');
            const base = path.basename(String(op.target));
            if (!ROSTER_FILES.includes(base)) throw new Error(`[harness] fsStub 未知 roster 文件: ${op.target}`);
            this.fsStubs.set(base, { kind: op.kind, data: op.data });
            return undefined;
        }
        if (kind === 'fsStubClear') {
            if (op.target) {
                this.fsStubs.delete(path.basename(String(op.target)));
            } else {
                this.fsStubs.clear();
            }
            return undefined;
        }
        if (kind === 'setRosterPathOverride') {
            this.fakeRosterDir = op.dir === undefined ? null : op.dir;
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
            return await this._runInstanceOpAsync(op, kind);
        } finally {
            this.clockTarget = prevClockTarget;
            this.nowOverride = prevNowOverride;
        }
    }

    async _runInstanceOpAsync(op, kind) {
        if (kind === 'callLoader') return this._runCallLoader(op);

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
                    factors: projectFactorsForMode(r.factors, this.sliceCfg, null),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null) return null;
                return projectFactorsForMode(r, this.sliceCfg, null);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, op.now !== undefined ? op.now : now);
                return projectFactorsForMode(r, this.sliceCfg, op.expectKeys);
            }

            case 'buildFactorMapNeeded': {
                const state = this._state(fa, op.token, 'buildFactorMapNeeded');
                const nk = op.neededKeys === undefined || op.neededKeys === null ? null
                    : (op.neededKeys instanceof Set ? op.neededKeys : new Set(op.neededKeys));
                if (nk === null) throw new Error('[harness] buildFactorMapNeeded.neededKeys 不能为 null');
                const r = fa._buildFactorMap(state, op.now !== undefined ? op.now : now, { neededKeys: nk });
                return projectFactorsForMode(r, this.sliceCfg, op.expectKeys);
            }

            case 'countFactorKeys': {
                const state = this._state(fa, op.token, 'countFactorKeys');
                const nk = op.neededKeys === undefined || op.neededKeys === null ? null
                    : (op.neededKeys instanceof Set ? op.neededKeys : new Set(op.neededKeys));
                let r;
                if (op.mode === 'trigger') {
                    r = fa.buildTriggerFactorMap(op.token, op.now !== undefined ? op.now : now, nk);
                } else if (nk !== null) {
                    r = fa._buildFactorMap(state, op.now !== undefined ? op.now : now, { neededKeys: nk });
                } else {
                    r = fa._buildFactorMap(state, op.now !== undefined ? op.now : now);
                }
                if (r === null) return null;
                return { count: Object.keys(r).length };
            }

            case 'buildTriggerFactorMap': {
                const needed = op.neededKeys === undefined ? null : op.neededKeys;
                if (needed !== null && needed instanceof Set) {
                    // ok
                } else if (needed !== null && !Array.isArray(needed)) {
                    throw new Error('[harness] buildTriggerFactorMap.neededKeys 须为 null/数组/Set');
                }
                const r = fa.buildTriggerFactorMap(op.token, op.now !== undefined ? op.now : now, needed);
                return projectFactorsForMode(r, this.sliceCfg, op.expectKeys);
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
                    if (this.slice === 'M1-T4d') {
                        if (fullSorted.length !== 490) {
                            throw new Error(`[harness] T4d JS getFactorKeys 全量应 490 键，得 ${fullSorted.length}`);
                        }
                        if (fullKeysSha256 !== '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039') {
                            throw new Error(`[harness] T4d JS getFactorKeys sha 异常: ${fullKeysSha256}`);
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
                const state = this._state(fa, op.token, 'perTokenLaunch');
                return fa._perTokenLaunch(state);
            }

            case 'readCacheFile': {
                const p = this._resolveTmp(op.path);
                return this._origReadFileSync.call(fs, p, 'utf8');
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
                const state = this._state(fa, op.token, 'pruneRecentTicks');
                fa._pruneRecentTicks(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneActivityEvents': {
                const state = this._state(fa, op.token, 'pruneActivityEvents');
                fa._pruneActivityEvents(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneBundleEvents': {
                const state = this._state(fa, op.token, 'pruneBundleEvents');
                fa._pruneBundleEvents(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'pruneRelPriceTrend': {
                const state = this._state(fa, op.token, 'pruneRelPriceTrend');
                fa._pruneRelPriceTrend(state, op.now !== undefined ? op.now : now);
                return undefined;
            }

            case 'markCheatGateEvaluated':
                return rec.ctor.markCheatGateEvaluated(op.token, op.vsLaunchPct);

            case 'getCheatGatePriceAnchor':
                return rec.ctor.getCheatGatePriceAnchor(op.token);

            case 'clearCheatGatePriceAnchor':
                return rec.ctor.clearCheatGatePriceAnchor(op.token);

            // ── T4c ops（沿用，便于未来组合）──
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

            case 'callRsi':
                return fa._rsi(op.closes, op.period);

            case 'callFlexFallLegFactors': {
                const state = this._state(fa, op.token, 'callFlexFallLegFactors');
                return fa._flexFallLegFactors(state, op.now !== undefined ? op.now : now);
            }

            case 'callTrendCognitionFactors': {
                const state = this._state(fa, op.token, 'callTrendCognitionFactors');
                let needed = null;
                if (op.neededKeys !== undefined && op.neededKeys !== null) {
                    if (op.neededKeys instanceof Set) needed = op.neededKeys;
                    else if (Array.isArray(op.neededKeys)) needed = new Set(op.neededKeys);
                    else throw new Error('[harness] callTrendCognitionFactors.neededKeys 须为 null/数组/Set');
                }
                return fa._trendCognitionFactors(state, op.now !== undefined ? op.now : now, needed);
            }

            case 'callHolderHistoryFactors': {
                const state = this._state(fa, op.token, 'callHolderHistoryFactors');
                return fa._holderHistoryFactors(state);
            }

            case 'callBlockRiseLegFactors': {
                const state = this._state(fa, op.token, 'callBlockRiseLegFactors');
                return fa._blockRiseLegFactors(state);
            }

            case 'callTradedBlockChgFactors': {
                const state = this._state(fa, op.token, 'callTradedBlockChgFactors');
                return fa._tradedBlockChgFactors(state);
            }

            // ── T4d 新增 ops ──
            case 'setGmgnEntryFactors':
                return this.FA.setGmgnEntryFactors(op.token, op.snapshot);

            case 'getGmgnEntryFactors':
                return this.FA.getGmgnEntryFactors(op.token);

            case 'clearGmgnEntryFactors':
                return this.FA.clearGmgnEntryFactors(op.token);

            case 'callParseFamousBehaviorSection': {
                const rosterPath = op.rosterPath !== undefined ? op.rosterPath
                    : '/__roster__/famous-copy-wallets.json';
                let fw = null;
                if (op.famousWallets !== undefined && op.famousWallets !== null) {
                    fw = op.famousWallets instanceof Set ? op.famousWallets : new Set(op.famousWallets);
                }
                const warns = [];
                const m = this.FA._parseFamousBehaviorSection(op.raw, {
                    rosterPath,
                    famousWallets: fw,
                    log: () => {},
                    warn: (msg) => warns.push(String(msg)),
                });
                return { entries: [...m.entries()], warns };
            }

            case 'callDumpScan': {
                const state = this._state(fa, op.token, 'callDumpScan');
                return fa._dumpScan(state);
            }

            case 'callDumpTouch': {
                const state = this._state(fa, op.token, 'callDumpTouch');
                fa._dumpTouch(state, op.addr);
                return undefined;
            }

            case 'callNoteSmartPosition': {
                const state = this._state(fa, op.token, 'callNoteSmartPosition');
                fa._noteSmartPosition(state, op.wallet, op.isBuy, op.bnbAmount, op.tokenAmount, op.seq);
                return undefined;
            }

            case 'callNoteSmartInflow': {
                const state = this._state(fa, op.token, 'callNoteSmartInflow');
                fa._noteSmartInflow(state, op.wallet, op.priceBnb, op.bnbAmount, op.tokenAmount,
                    op.ts, op.blockNumber, op.isBuy);
                return undefined;
            }

            case 'callEvalInflowEvent': {
                const state = this._state(fa, op.token, 'callEvalInflowEvent');
                fa._evalInflowEvent(state);
                return undefined;
            }

            case 'callNoteFollowCrowd': {
                const state = this._state(fa, op.token, 'callNoteFollowCrowd');
                fa._noteFollowCrowd(state, op.wallet, op.isBuy, op.ts);
                return undefined;
            }

            case 'callNoteFamousFlow': {
                const state = this._state(fa, op.token, 'callNoteFamousFlow');
                fa._noteFamousFlow(state, op.isBuy, op.bnbAmount, op.ts);
                return undefined;
            }

            case 'callNoteFamousLifetimeBuy': {
                const state = this._state(fa, op.token, 'callNoteFamousLifetimeBuy');
                if (Object.prototype.hasOwnProperty.call(op, 'ts')) {
                    fa._noteFamousLifetimeBuy(state, op.wallet, op.bnbAmount, op.ts);
                } else {
                    fa._noteFamousLifetimeBuy(state, op.wallet, op.bnbAmount);
                }
                return undefined;
            }

            case 'callNoteSmartFlow': {
                const state = this._state(fa, op.token, 'callNoteSmartFlow');
                fa._noteSmartFlow(state, op.isBuy, op.bnbAmount, op.ts);
                return undefined;
            }

            case 'callNoteSmartLifetimeBuy': {
                const state = this._state(fa, op.token, 'callNoteSmartLifetimeBuy');
                fa._noteSmartLifetimeBuy(state, op.wallet, op.bnbAmount);
                return undefined;
            }

            case 'callNoteFamousLaunchZoneFlow': {
                const state = this._state(fa, op.token, 'callNoteFamousLaunchZoneFlow');
                fa._noteFamousLaunchZoneFlow(state, op.priceBnb, op.isBuy, op.bnbAmount);
                return undefined;
            }

            case 'callCountFamousNearLaunchBuy': {
                const state = this._state(fa, op.token, 'callCountFamousNearLaunchBuy');
                fa._countFamousNearLaunchBuy(state, op.priceBnb, op.bnbAmount);
                return undefined;
            }

            case 'callSweepBlockStats': {
                const fn = this.FA.sweepBlockStats;
                if (typeof fn !== 'function') throw new Error('[harness] FA.sweepBlockStats 缺失');
                const wb = op.walletsByBlk === undefined || op.walletsByBlk === null ? null
                    : (op.walletsByBlk instanceof Map ? op.walletsByBlk : new Map(Object.entries(op.walletsByBlk)));
                const bb = op.bnbByBlk === undefined || op.bnbByBlk === null ? null
                    : (op.bnbByBlk instanceof Map ? op.bnbByBlk : new Map(Object.entries(op.bnbByBlk)));
                return fn(wb, bb);
            }

            case 'callIsInflowWallet':
                return fa._isInflowWallet(op.wallet);

            case 'callIsFreshWallet':
                return fa._isFreshWallet(op.wallet);

            case 'callSmartPosStep': {
                const cur = op.cur;
                const evs = op.evs || [];
                fa._smartPosStep(cur, evs, op.from, op.to);
                return cur;
            }

            case 'callSmartPosReplay': {
                const p = op.p;
                fa._smartPosReplay(p);
                return p;
            }

            default:
                throw new Error(`[harness] 未知 op: ${kind}`);
        }
    }

    async _runCallLoader(op) {
        const which = op.which;
        const method = LOADER_METHODS[which];
        if (!method) throw new Error(`[harness] 未知 loader: ${which}`);
        if (op.pathOverride !== undefined && op.pathOverride !== null) {
            const file = op.pathOverride.file;
            this.callPathOverride = { file, path: op.pathOverride.path };
        }
        try {
            const fn = this.FA[method];
            if (typeof fn !== 'function') throw new Error(`[harness] FA.${method} 缺失`);
            const res = await fn.call(this.FA);
            if (res === null || res === undefined) {
                return { isNull: true, kind: null, size: 0 };
            }
            if (res instanceof Set) {
                return { isNull: false, kind: 'Set', size: res.size, sorted: [...res].sort() };
            }
            if (res instanceof Map) {
                return { isNull: false, kind: 'Map', size: res.size, entries: [...res.entries()] };
            }
            throw new Error(`[harness] loader 返回非 Set/Map: ${typeof res}`);
        } finally {
            this.callPathOverride = null;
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
 * 执行一个已解码的 fixture 定义（def.ops 为解码后 JS 值），返回 Promise<{expect, events, jsOracle?}>。
 * options: { slice?, expectIds? }
 */
async function executeFixtureAsync(def, options = {}) {
    const slice = normalizeSlice(options.slice || def.slice);
    const runner = new FaT4dFixtureRunner(def, { slice });
    try {
        await runner.run();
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
    T4D_KEYS, T4D_KEY_HASH, EXPECTED_T4D_KEY_HASH,
    T4D_EXTRA_STATE_FIELDS, T4D_PROJECTION_KEYS, T4D_FACTOR_KEYS_UNION, T4D_STRICT_KEYS,
    T4B_PROJECTION_KEYS, T4B_FACTOR_KEYS_UNION, T4C_PROJECTION_KEYS, T4C_FACTOR_KEYS_UNION,
    GRADUAL_KEYS, DEFAULT_STATE_FIELDS, ALL_STATE_FIELDS,
    ROSTER_SETTERS_T4D, LOADER_METHODS, ROSTER_FILES,
    SLICE_CONFIG, loadFreshFA, encode, decode, validateEncoded, sha256,
    getFactorKeysExpected, projectFactors, executeFixtureAsync,
};
