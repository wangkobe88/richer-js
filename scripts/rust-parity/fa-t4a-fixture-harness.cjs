'use strict';
/**
 * M1-T4a FourMemeFactorAggregator fixture harness（零 DB 零网络）。
 *
 * 执行 T4a spec §9.1 的 ops 剧本：
 *   - 每个 fixture 重新 require FA 模块（重置模块级名单/fresh/market 状态）
 *   - Date.now 固定为 fixture clock（可被 op.now / instance clockNowMs 覆盖）
 *   - flapP0CachePath 支持 "__TMP__" 占位符（每 fixture 独立临时目录，结束清理）
 *   - factors 期望投影到 T4a 38 键（JS 全量 38 键逐键存在断言）
 *   - events 记录 {instance, name, tokenAddress, tick, factors(38 键投影)}（不序列化 tokenState）
 *   - getFactorKeys 记录 JS 全量键数/sha256 到 jsOracle，期望按 T4a 投影
 *     （空实例/区间含 0：38 literal + 23 渐进 = 61；preFilter 出窗：JS 实测 23 键）
 *
 * 所有期望由真实 require JS 运行得出，不手写数值。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const FA_PATH = path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js');

const codec = require('./core-fixture-codec.cjs');
const { encode, decode, validateEncoded, sha256 } = codec;

// spec §1.1 38 键（顺序=spec 表序）
const T4A_KEYS = Object.freeze([
    'platform', 'age', 'tokenAgeSec', 'sinceFirstTradeSec', 'currentPrice', 'currentPriceBnb',
    'firstPrice', 'firstPriceBnb', 'highestPrice', 'highestPriceTimestamp', 'drawdownFromHighest',
    'earlyReturn', 'riseSpeed', 'collectionPrice', 'launchPrice', 'marketCap', 'fdv',
    'txVolumeU24h', 'tvl', 'tradeCount', 'buyCount', 'sellCount', 'uniqueTraderCount',
    'buyVolumeBnb', 'buyWallets', 'lifetimeBuyVolumeBnb', 'lifetimeTradeVolumeBnb',
    'freshWalletHoldPct', 'holders', 'holdersExDust', 'holdersExSybil', 'graduationProgress',
    'tweetAuthorType', 'dataCollectionRound', 'buyCountRatioPct', 'washWalletCount',
    'sinceLaunchTrades', 'tradesPerSecSinceLaunch',
]);
const T4A_KEY_HASH = sha256([...T4A_KEYS].sort().join('\n'));
const EXPECTED_T4A_KEY_HASH = '241ae4193ef1fb1c104a6c97b99f105d0b265a8f433208b9add3af69ade605ba';

const GRADUAL_KEYS = Object.freeze([
    'trendTotalReturn', 'trendRiseRatio', 'trendCV', 'trendRecentDownCount', 'trendRecentDownRatio',
    'trendConsecutiveDowns', 'trendDrawdownFromWindowHigh',
    'trendPriceUp', 'trendMedianUp', 'trendSlope', 'trendStrengthScore',
    'holderTrendGrowthRatio', 'holderTrendRiseRatio', 'holderTrendCV',
    'holderTrendRecentDecreaseCount', 'holderTrendRecentDecreaseRatio', 'holderTrendConsecutiveDecreases',
    'holderTrendHolderCountUp', 'holderTrendMedianUp', 'holderTrendSlope', 'holderTrendStrengthScore',
    'holderTrendSlopeExSniper', 'holderTrendRecent4RiseCount',
]);

// spec §9.1 getTokenState 默认白名单
const DEFAULT_STATE_FIELDS = Object.freeze([
    'tokenAddress', 'registered', 'createdAtMs', 'totalSupply', 'name', 'symbol', 'creatorAddress',
    'createTxHash', '_devSelfBuyTokens', '_devWallets', 'platform', 'graduated', 'quoteToken',
    'launchPriceBnb', '_launchFitTicks', 'poolInflowBnb', 'graduationThresholdBnb',
    'firstTickAt', 'firstBlockNumber', 'lastTickAt', 'tickCount',
    'firstPriceBnb', 'currentPriceBnb', 'highestPriceBnb', 'highestPriceAt', 'lastPriceAt',
    'lastImpliedBnbUsd', 'lastFundsBnb', 'lastOffers', '_recentPrices',
    'tradeCount', 'buyCount', 'sellCount', 'totalBuyBnb', 'totalSellBnb', 'totalBuyTokens', 'totalSellTokens',
    'uniqueTraders', '_walletNetTokens', '_washDirs', 'holderCount', '_holderDustTokens', 'holderCountExDust',
    '_totalTrades', '_buyerAddresses', '_buyerVolume', '_sellerAddresses', '_sellerVolume',
    '_allHoldTokens', '_freshHoldTokens', '_tradedBlockPrices', '_tradedBlockCount', '_circTokens',
    '_relPriceBnb', '_relFirstPriceBnb', '_firstBuyPriceBnb', '_firstTradeAtMs', '_minRelPriceBnb',
    '_relHighestPriceBnb', '_relHighestAt', '_firstBuyAt', '_firstBlockBuyBnb', '_firstBlockBuyTokens',
    '_firstBlockBuyBnbAmount', '_firstBlockLastRelPriceBnb',
    '_recentCumBnb', '_recentCumStartTs', '_rtArrivalSeq', '_bcRing', '_bcArm',
    '_lastChainBlock', '_lastChainLogIdx', 'dataCollectionRound',
]);

// T4a 额外可 patch/观察字段（prune helpers 原料；均在 §3.3 状态全清单内）
const EXTRA_STATE_FIELDS = Object.freeze([
    '_recentTicks', '_activityEvents', '_bundleEvents', '_blockBuyAgg',
]);
const ALL_STATE_FIELDS = new Set([...DEFAULT_STATE_FIELDS, ...EXTRA_STATE_FIELDS]);
const DEFAULT_STATE_FIELD_SET = new Set(DEFAULT_STATE_FIELDS);

const ROSTER_SETTERS = Object.freeze({
    smartBot: 'setSmartBotWalletsForTest',
    sniper: 'setSniperWalletsForTest',
    copy: 'setCopyWalletsForTest',
    gmgnProfiled: 'setGmgnProfiledWalletsForTest',
    famousCopy: 'setFamousCopyWalletsForTest',
    notorious: 'setNotoriousWalletsForTest',
    smartMoney: 'setSmartMoneyWalletsForTest',
    famousBehavior: 'setFamousBehaviorGroupsForTest',
    machine: 'setMachineWalletsForTest',
    cheatCrew: 'setCheatCrewWalletsForTest',
});

function loadFreshFA() {
    delete require.cache[require.resolve(FA_PATH)];
    return require(FA_PATH);
}

function cloneValue(v) {
    if (typeof structuredClone === 'function') return structuredClone(v);
    return decode(encode(v));
}

function projectFactors(factors) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object') throw new Error(`projectFactors: factors 非对象 (${typeof factors})`);
    const out = {};
    for (const k of T4A_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(factors, k)) {
            throw new Error(`projectFactors: JS factors 缺少 T4a 键 ${k}`);
        }
        out[k] = factors[k];
    }
    return out;
}

class FaT4aFixtureRunner {
    constructor(def) {
        this.def = def;
        this.FA = loadFreshFA();
        this.instances = new Map(); // name -> { fa, ctor, clockNowMs, warnings }
        this.nameOf = new Map();    // fa -> name
        this.active = null;
        this.clockTarget = null;
        this.nowOverride = null;
        this.events = [];
        this.expect = {};
        this.oracleGetFactorKeys = [];
        this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-t4a-'));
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
        // flapP0CachePath 占位符 "__TMP__" 在构造前解析到本 fixture 独立临时目录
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
                factors: projectFactors(payload.factors),
            });
        });
        this.instances.set(name, rec);
        this.nameOf.set(fa, name);
        this.active = name;
        return rec;
    }

    _applyShared(shared) {
        const defRec = this.instances.get('default');
        // freshWalletProfiles: null/缺省=不注入（保持 JS 默认未注入）；数组 pairs / Map → 注入
        if (shared.freshWalletProfiles !== null && shared.freshWalletProfiles !== undefined) {
            let wr;
            if (shared.freshWalletProfiles instanceof Map) wr = shared.freshWalletProfiles;
            else if (Array.isArray(shared.freshWalletProfiles)) wr = new Map(shared.freshWalletProfiles);
            else throw new Error('shared.freshWalletProfiles 须为 null / Map / pairs 数组');
            defRec.fa.setFreshWalletProfiles(wr);
        }
        if (shared.sybilClusters !== null && shared.sybilClusters !== undefined) {
            const list = shared.sybilClusters instanceof Set ? shared.sybilClusters : shared.sybilClusters;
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
        // 非实例目标 op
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
            // JS 无统一 reset API：先通过公开 setter 清旧模块共享面；
            // 再 reload 模块——后续 newFa 实例拿到未注入 fresh/sybil 默认态。
            const old = this.FA;
            const probe = new old({}, { info() {}, warn() {}, error() {} });
            probe.setFreshWalletProfiles(null); // 旧模块 fresh 清空（注：JS 无 un-inject API，置 injected=true 空集）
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
                    factors: projectFactors(r.factors),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null) return null;
                return projectFactors(r);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, op.now !== undefined ? op.now : now);
                return projectFactors(r);
            }

            case 'buildTriggerFactorMap': {
                const needed = op.neededKeys === undefined ? null : op.neededKeys;
                if (needed !== null && !(needed === undefined)) {
                    throw new Error('[harness] buildTriggerFactorMap 非 null neededKeys 属 M1-T4i，不进 T4a 运行集');
                }
                const r = fa.buildTriggerFactorMap(op.token, op.now !== undefined ? op.now : now, null);
                return projectFactors(r);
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

                const union = new Set([...T4A_KEYS, ...GRADUAL_KEYS]);
                let expectedSorted;
                if (fullSorted.length >= T4A_KEYS.length) {
                    for (const k of T4A_KEYS) {
                        if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺 T4a 键 ${k}`);
                    }
                    for (const k of GRADUAL_KEYS) {
                        if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺渐进键 ${k}`);
                    }
                    expectedSorted = [...union].sort();
                    if (expectedSorted.length !== 61) throw new Error(`[harness] T4a 键投影应 61 键，得 ${expectedSorted.length}`);
                } else {
                    expectedSorted = fullSorted.slice();
                    if (fullSorted.length !== 23) {
                        throw new Error(`[harness] getFactorKeys 非全量路径键数异常: ${fullSorted.length}`);
                    }
                }
                return new Set(expectedSorted); // 排序数组编码为 $jsSet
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

            default:
                throw new Error(`[harness] 未知 op: ${kind}`);
        }
    }

    cleanup() {
        try { fs.rmSync(this.tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
}

/**
 * 执行一个已解码的 fixture 定义（def.ops 为解码后 JS 值），返回期望对象：
 *   { expect, events, jsOracle? }
 * 若 def.ops 仍是编码后 JSON，可先经 decodeOps。
 */
function executeFixture(def) {
    const runner = new FaT4aFixtureRunner(def);
    try {
        runner.run();
        const out = { expect: runner.expect, events: runner.events };
        if (runner.oracleGetFactorKeys.length > 0) {
            out.jsOracle = { getFactorKeys: runner.oracleGetFactorKeys };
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
    GRADUAL_KEYS,
    DEFAULT_STATE_FIELDS,
    ALL_STATE_FIELDS,
    ROSTER_SETTERS,
    loadFreshFA,
    encode,
    decode,
    validateEncoded,
    sha256,
    projectFactors,
    executeFixture,
};
