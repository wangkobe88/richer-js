'use strict';
/**
 * M1-T4b FourMemeFactorAggregator fixture harness（零 DB 零网络）。
 *
 * 在 T4a harness 的基础上做向后兼容参数化（复用 fa-t4a-fixture-harness.cjs 的常量/编码器/
 * ROSTER_SETTERS/loadFreshFA；不改动 T4a harness，既有 32 个 T4a fixture 字节不变）：
 *   - slice 配置表：M1-T4a（投影 38 键 / getFactorKeys 61 或 23）与
 *     M1-T4b（投影 T4A∪T4B = 120 键 / getFactorKeys 空实例 143 键）；禁止再写死单切片
 *   - expectIds 可选校验：仅当调用方或 fixture 顶层声明 expectIds 时强制
 *     （T4a 旧 fixture 顶层无 expectIds → 跳过，不打断 T4a 回放）
 *   - eventsExpectCount：fixture 顶层声明时校验 events 条数
 *   - 新 op（全部为真实 JS 可达入口，spec §8.1 r3）：
 *       pruneRelPriceTrend / markCheatGateEvaluated / clearCheatGatePriceAnchor / getCheatGatePriceAnchor
 *     （不新增 computePriceBackToAlmostLaunch：JS 基线无该 helper 导出）
 *   - ALL_STATE_FIELDS 扩展 T4b 41 字段（§8.1 清单，与 Rust encode.rs 双向一致）
 *
 * 所有期望由真实 require JS 运行得出，不手写数值。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const H = require('./fa-t4a-fixture-harness.cjs');
const {
    ROOT, FA_PATH, T4A_KEYS, T4A_KEY_HASH, EXPECTED_T4A_KEY_HASH, GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS, ROSTER_SETTERS, loadFreshFA, encode, decode, validateEncoded, sha256,
} = H;

// spec §1.1 82 键（顺序=spec 表序）
const T4B_KEYS = Object.freeze([
    'actAvgTradeBnb', 'actBuyBnb', 'actBuyers', 'actNetBnb', 'actNewTraders',
    'actNewTradersRatio', 'actSellBnb', 'actSellers', 'actTotalBnb', 'actTotalBnb15s',
    'actTotalBnb300s', 'actTotalBnb30s', 'actTotalBnb60Ex15', 'actTotalBnb60Ex15Buy',
    'actTotalBnb60s', 'actTotalBnb90Ex60', 'actTotalBnb90Ex60Buy', 'actTotalBnb90s',
    'actTraders', 'actTradersPerBnb', 'actTrades', 'actTradesPerSec', 'actTradesPerSec30s',
    'anchor15sMaxBuyBnb', 'anchorTickIsBuy', 'buyTickBnb', 'tailBuyBnb4s', 'tailBuyBnb6s',
    'splitBuyBnb90', 'splitBuySharePct90', 'splitBuyWallets90', 'quietExitBigBuyers',
    'quietExitEndWithSell', 'quietExitLatchHoldPct', 'quietExitOthersBuyBnb',
    'quietExitTailBuyBnbEx', 'quietExitVsLaunchPct', 'quietSpanMs', 'quietSurgeBuyBnb',
    'quietSurgeSec', 'quietSurgeSellBnb', 'burstStallMs', 'burstWaveBuyBnb', 'burstWaveBuyN',
    'burstWaveSec', 'burstWaveSellBnb', 'idleSecSinceLastSubstantialTick',
    'idleSecSinceLastTick', 'maxTickGapAfter20TradesSec', 'maxTickGapSec',
    'prevTickGapBlocks', 'prevTickGapSec', 'secSinceLastLongTickGap', 'tradedBlkWin30s',
    'tradedBlkWin60s', 'buyCount60s', 'tinyBuySharePct60s', 'crowdWallets30s',
    'tradesNetBuyRatioLongWin', 'tradesNetBuyRatioShortWin', 'tradesNetBuyShortWinBnb',
    'blkNetBuyRatioPct', 'tradesRouterPct', 'gmgnRouterBuySharePct', 'maxBlockDropPct',
    'maxBlockRisePct', 'recentMaxBlockRisePct', 'recentBlockDropPct', 'max5sRisePct',
    'max10sDropPct', 'chg3Pct', 'chg5Pct', 'chg10Pct', 'chg30Pct', 'chg60Pct', 'chg300Pct',
    'priceMa60SlopePct', 'reboundFromLow5sPct', 'crashSpeedPctPerSec', 'risePct5m', 'riseVel5m',
    'priceBackToAlmostLaunch',
]);
const T4B_KEY_HASH = sha256([...T4B_KEYS].sort().join('\n'));
const EXPECTED_T4B_KEY_HASH = 'e0ea6a6d230eea52bcb6805f1bde10147bdfc0da70c3407780d9a7b67cd1b1b6';

// spec §8.1 状态白名单扩展（41 字段；全部存在于 JS `_createEmptyState`）
const T4B_EXTRA_STATE_FIELDS = Object.freeze([
    '_blockGapRing', '_blockGapLast', '_lastTickGapBlocks', '_maxTickGapSec',
    '_maxTickGapAfter20TradesSec', '_lastLongTickGapEndAt', '_lastTickGapSec',
    'lastSubstantialTickAt', '_quietSpanMs', '_quietSurgeStartTs', '_quietSurgeBuyBnb',
    '_quietSurgeSellBnb', '_quietExitPriceBnb', '_quietExitSnap', '_burstStallMs',
    '_burstWaveStartTs', '_burstWaveBuyBnb', '_burstWaveSellBnb', '_burstWaveBuyN',
    '_blkFlow', '_blkFlowMax', '_actBlockTs', '_walletFirstSeenTs', '_relPriceTrend',
    '_relPriceTrendLastPruned', '_max5sRisePct', '_max10sDropPct', '_curBlock',
    '_curBlockClose', '_curBlockHigh', '_prevBlockClose', '_maxBlockDropPct',
    '_maxBlockRisePct', '_blockRiseRing', '_blockCloseRing', 'totalRouterBuyBnb',
    'gmgnRouterBuyBnb', '_walletEvents', '_firstBigBuyer', '_positions', '_lastPositionKey',
]);

// T4a harness 的 ALL_STATE_FIELDS = DEFAULT ∪ {_recentTicks,_activityEvents,_bundleEvents,_blockBuyAgg}
const ALL_STATE_FIELDS = new Set([...H.ALL_STATE_FIELDS, ...T4B_EXTRA_STATE_FIELDS]);

// 投影键：T4b 推荐 T4A ∪ T4B = 120（保 T4a 回归）
const T4B_PROJECTION_KEYS = Object.freeze([...T4A_KEYS, ...T4B_KEYS]);
const T4B_FACTOR_KEYS_UNION = Object.freeze([...new Set([...T4A_KEYS, ...T4B_KEYS, ...GRADUAL_KEYS])]);

const SLICE_CONFIG = Object.freeze({
    'M1-T4a': {
        sliceKeys: T4A_KEYS,
        projectionKeys: T4A_KEYS,
        factorKeysProjection: 'T4a(38)',
        getFactorKeysEmptyCount: 61,
        getFactorKeysEmptyUnion: Object.freeze([...new Set([...T4A_KEYS, ...GRADUAL_KEYS])]),
    },
    'M1-T4b': {
        sliceKeys: T4B_KEYS,
        projectionKeys: T4B_PROJECTION_KEYS,
        factorKeysProjection: 'T4a∪T4b(120)',
        getFactorKeysEmptyCount: 143,
        getFactorKeysEmptyUnion: T4B_FACTOR_KEYS_UNION,
    },
});

function normalizeSlice(slice) {
    const s = slice || 'M1-T4b';
    if (!SLICE_CONFIG[s]) throw new Error(`[harness] 未知 slice: ${s}`);
    return s;
}

function projectFactors(factors, projectionKeys) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object') throw new Error(`projectFactors: factors 非对象 (${typeof factors})`);
    const keys = projectionKeys || T4B_PROJECTION_KEYS;
    const out = {};
    for (const k of keys) {
        if (!Object.prototype.hasOwnProperty.call(factors, k)) {
            throw new Error(`projectFactors: JS factors 缺少投影键 ${k}`);
        }
        out[k] = factors[k];
    }
    return out;
}

class FaFixtureRunner {
    constructor(def, options = {}) {
        this.def = def;
        this.slice = normalizeSlice(options.slice || def.slice);
        this.sliceCfg = SLICE_CONFIG[this.slice];
        this.projectionKeys = this.sliceCfg.projectionKeys;
        this.FA = loadFreshFA();
        this.instances = new Map(); // name -> { fa, ctor, clockNowMs, warnings }
        this.nameOf = new Map();    // fa -> name
        this.active = null;
        this.clockTarget = null;
        this.nowOverride = null;
        this.events = [];
        this.expect = {};
        this.oracleGetFactorKeys = [];
        this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-t4b-'));
        this._origDateNow = Date.now;

        // 初始默认实例（顶层 config / clock）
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
                    factors: projectFactors(r.factors, this.projectionKeys),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null) return null;
                return projectFactors(r, this.projectionKeys);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, op.now !== undefined ? op.now : now);
                return projectFactors(r, this.projectionKeys);
            }

            case 'buildTriggerFactorMap': {
                const needed = op.neededKeys === undefined ? null : op.neededKeys;
                if (needed !== null && !(needed === undefined)) {
                    throw new Error('[harness] buildTriggerFactorMap 非 null neededKeys 属 M1-T4i，不进 T4b 运行集');
                }
                const r = fa.buildTriggerFactorMap(op.token, op.now !== undefined ? op.now : now, null);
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

                const cfg = this.sliceCfg;
                let expectedSorted;
                if (fullSorted.length === 23) {
                    // preFilter 出窗实例（T4a/T4b 实测 23 键）；T4b 用例限空实例，保留兼容路径
                    expectedSorted = fullSorted.slice();
                } else {
                    for (const k of cfg.getFactorKeysEmptyUnion) {
                        if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺 ${this.slice} 键 ${k}`);
                    }
                    expectedSorted = [...cfg.getFactorKeysEmptyUnion].sort();
                    if (expectedSorted.length !== cfg.getFactorKeysEmptyCount) {
                        throw new Error(`[harness] ${this.slice} 键投影应 ${cfg.getFactorKeysEmptyCount} 键，得 ${expectedSorted.length}`);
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

            // ── T4b 新增 ops（真实 JS 可达入口）──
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
 * 仅当 options.expectIds 或 def.expectIds 声明时校验声明集合 ≡ def.ops expectId 集合 ≡ expect 键集合。
 * def.eventsExpectCount 声明时校验 events 条数。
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
    ROOT,
    FA_PATH,
    T4A_KEYS,
    T4A_KEY_HASH,
    EXPECTED_T4A_KEY_HASH,
    T4B_KEYS,
    T4B_KEY_HASH,
    EXPECTED_T4B_KEY_HASH,
    T4B_PROJECTION_KEYS,
    T4B_FACTOR_KEYS_UNION,
    T4B_EXTRA_STATE_FIELDS,
    GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS,
    ALL_STATE_FIELDS,
    ROSTER_SETTERS,
    SLICE_CONFIG,
    loadFreshFA,
    encode,
    decode,
    validateEncoded,
    sha256,
    projectFactors,
    executeFixture,
};
