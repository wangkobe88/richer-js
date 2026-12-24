'use strict';
/**
 * M1-T4h FourMemeFactorAggregator fixture harness（零 DB 零网络零外部文件）。
 *
 * 对照 docs/rust-migration/specs/richer-fa/M1-T4h-spec.md（QA PASS）：
 *   - T4h 67 键（spec §1.2 表序；sha256 8246f95e…0a00）。
 *   - 投影键集 = projection.sliceKeys(67) ∪ projection.integrationKeys（缺省 []；
 *     仅 fa-t4h-projections-001 / fa-t4h-cheat-anchor-001 显式 ["priceBackToAlmostLaunch"]）。
 *   - fullFactorsProjected=true：projectFactors 对投影键逐个 hasOwnProperty 断言（缺键 throw），
 *     undefined 值编码为 {"$jsUndefined":true}（不折 null、不删键）。
 *   - 跨切片键 priceBackToAlmostLaunch 只经 integrationKeys 进入期望（不进 sliceKeys/sha）。
 *   - gmgnEntry* 5 键归 T4d 单一实现：本 harness 不提供 set/get/clearGmgnEntryFactors 与投影；
 *     投影键集/期望/事件中恒不含 gmgnEntry* 键（recorder selfCheck 另行递归断言）。
 *
 * 新增 ops（spec §7.2；全部真实 JS 静态入口 rec.ctor.<method>）：
 *   set/get/clearNarrativeFactors、set/get/clearAccountHealthFactors、
 *   set/get/clearCheatFactors、set/get/clearFactorPreBuyFactors、
 *   markCheatGateEvaluated / getCheatGatePriceAnchor / clearCheatGatePriceAnchor、
 *   setNarrativeFactorConfig / getNarrativeFactorDefaults。
 * 沿用 ops：registerToken / processTick / applyWalletTick / buildFactorMap /
 *   buildTriggerFactorMap / getFactorKeys / getStats / getTokenState /
 *   patchTokenState / pruneStaleTokens / newFa / useInstance / resetShared /
 *   setPreFilter / getPreFilter / getPreFilterSkipped / shouldSkipTickBuild。
 *
 * 约定：
 *   - op.expectKeys：可选数组，仅对该 op 输出做显式键集投影（T4i 子集路径 ['age'] /
 *     jsOnly 原型 quirk 排除不可编码函数键）；缺省严格投影 projectionKeys。
 *   - op.jsOnly=true：Rust harness 跳过该 op（无 expectId 的 setup/无副作用 op 亦允许）；
 *     带 expectId 者必须同时登记在 fixture 顶层 jsOnlyExpectIds。JS 侧仍真实执行并记录。
 *   - resetShared：沿用 T4a/T4g 语义（清旧模块共享面 + reload 新模块）。T4h 额外做 epoch
 *     隔离：resetShared 之前创建的实例视为 stale，后续 _target/useInstance 引用即 throw
 *     （防 JS 旧闭包 Map 与 Rust reset_for_test 语义漂移；需新实例必须重新 newFa）。
 *   - getFactorKeys：oracle 记录 JS 全量 490/sha；preFilter 出窗（23 键）原样返回；
 *     其余断言 490/sha 且含 T4h 67 键，返回 sorted T4h 67 Set（slice 投影）。
 */
const H = require('./fa-t4a-fixture-harness.cjs');
const G = require('./fa-t4g-fixture-harness.cjs');
const {
    loadFreshFA, encode, decode, validateEncoded, sha256,
} = H;

const ALL_STATE_FIELDS = G.ALL_STATE_FIELDS;
const DEFAULT_STATE_FIELDS = G.DEFAULT_STATE_FIELDS;
const ROSTER_SETTERS = H.ROSTER_SETTERS;

// spec §1.2 表序（固定编号 1..67）
const T4H_KEYS = Object.freeze([
    'cheatAbnormalBehaviorRatio', 'cheatActivityLevel', 'cheatAmountTiering',
    'cheatAnchorBuySellRatio', 'cheatBlocked', 'cheatBundledDominance',
    'cheatBurstMaxGapSec', 'cheatBurstSpikeConcentration', 'cheatBurstWaveBuyBnb',
    'cheatBurstWaveWallets', 'cheatBuyerWalletCount', 'cheatClusterHoldSupplyPct',
    'cheatCoordinatedSellBack', 'cheatCreatorFrontRun', 'cheatCreatorPeakHoldSupplyPct',
    'cheatEqualAmountSplit', 'cheatEqualBandHoldCircPct', 'cheatEqualBandHoldPct',
    'cheatExactEqualBlockBuyPct', 'cheatGrade', 'cheatHoldingsBalance',
    'cheatInsiderSellBuyPct', 'cheatInsiderSellPct', 'cheatInsiderSellWallets',
    'cheatInsiderSupplyCodeLevel', 'cheatInsiderSupplySell', 'cheatMaxBlockBuyCount',
    'cheatMaxBlockBuyPct', 'cheatMaxBlockPreGapSec', 'cheatNoBuySellPct',
    'cheatNoBuySellVolumePctExCreator', 'cheatNoBuySellWalletsExCreator',
    'cheatRouterEntryBuyPct', 'cheatSameAmountWalletPct', 'cheatSameBlockBuyWave',
    'cheatSameBlockHoldCircPct', 'cheatSameBlockHoldPct', 'cheatSellDispersion',
    'cheatSlowGrindPump', 'cheatSpikeBuyPctInBurst', 'cheatSpikeHoldPctAll',
    'cheatStallBurstWave', 'cheatStrongBackerPressure', 'cheatStrongbackerLike',
    'cheatT1PlusClusterSupplyPct', 'cheatTop1HoldCircPct', 'cheatTop1HoldSupplyPct',
    'cheatTop1Top2FirstBuyGapSec', 'cheatTop1Top2HoldSupplyPct', 'cheatTop2HoldSupplyPct',
    'cheatUnhealthyGrades', 'cheatWashPair', 'cheatWashPairBuyPct',
    'cheatWashPairCodeLevel', 'cheatWashPairCount', 'cheatWashPairSellPct',
    'preCheatResult', 'bpHolderConcentration', 'factorPreBuyBlocked',
    'factorPreBuyReason', 'narrativeCategory', 'narrativeRating',
    'narrativeRetryDue', 'narrativeRounds', 'narrativeSuperIp',
    'narrativeSuperIpSlogan', 'issuerAccountState',
]);
const T4H_KEY_HASH = sha256([...T4H_KEYS].sort().join('\n'));
const EXPECTED_T4H_KEY_HASH = '8246f95ea1b2cb47a359ec7d2eb49e2fb628fabf269287a53861ada01cbd8a00';
if (T4H_KEY_HASH !== EXPECTED_T4H_KEY_HASH) throw new Error(`T4h 67 键 sha256 不符: ${T4H_KEY_HASH}`);

const GMGN_ENTRY_KEYS = Object.freeze([
    'gmgnEntryChecked', 'gmgnEntryPresent', 'gmgnEntrySmartWallets',
    'gmgnEntryWhaleWallets', 'gmgnEntryRenownedWallets',
]);
for (const k of GMGN_ENTRY_KEYS) {
    if (T4H_KEYS.includes(k)) throw new Error(`T4h 键集不得包含 gmgnEntry 键 ${k}`);
}

const ALLOWED_INTEGRATION_KEYS = Object.freeze(['priceBackToAlmostLaunch']);
const FULL_KEYS_SHA256 = '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039';

function normalizeIntegrationKeys(def) {
    const raw = def.integrationKeys;
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error('[harness] integrationKeys 须为数组');
    const out = [];
    for (const k of raw) {
        if (typeof k !== 'string' || !ALLOWED_INTEGRATION_KEYS.includes(k)) {
            throw new Error(`[harness] 非法 integrationKeys 项: ${JSON.stringify(k)}`);
        }
        if (T4H_KEYS.includes(k)) throw new Error(`[harness] integrationKeys 与 sliceKeys 冲突: ${k}`);
        if (out.includes(k)) throw new Error(`[harness] integrationKeys 重复: ${k}`);
        out.push(k);
    }
    return out;
}

function projectionKeysFor(def) {
    return [...T4H_KEYS, ...normalizeIntegrationKeys(def)];
}

function hasOwn(obj, k) {
    return Object.prototype.hasOwnProperty.call(obj, k);
}

/**
 * 严格投影：factors null/undefined → null；否则对 keys 每个键要求 own-property
 * （fullFactorsProjected=true），值原样保留（含 undefined → 后续 encode 为 $jsUndefined）。
 */
function projectFactors(factors, projectionKeys, label) {
    if (factors === null || factors === undefined) return null;
    if (typeof factors !== 'object' || Array.isArray(factors)) {
        throw new Error(`projectFactors${label ? `(${label})` : ''}: factors 非对象 (${typeof factors})`);
    }
    const keys = projectionKeys || T4H_KEYS;
    const out = {};
    for (const k of keys) {
        if (!hasOwn(factors, k)) {
            throw new Error(`projectFactors${label ? `(${label})` : ''}: JS factors 缺少投影键 ${k}`);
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

function roundtripJson(v) {
    return JSON.parse(JSON.stringify(v));
}

function cloneValue(v) {
    if (typeof structuredClone === 'function') return structuredClone(v);
    return decode(encode(v));
}

class FaT4hFixtureRunner {
    constructor(def, options = {}) {
        this.def = def;
        this.slice = options.slice || def.slice || 'M1-T4h';
        if (this.slice !== 'M1-T4h') throw new Error(`[harness] 未知 slice: ${this.slice}`);
        this.integrationKeys = normalizeIntegrationKeys(def);
        this.projectionKeys = [...T4H_KEYS, ...this.integrationKeys];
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
        this._origDateNow = Date.now;

        this._createInstance('default', def.config, def.clock && def.clock.nowMs);
        this._applyShared(def.shared || {});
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
        if (rawCfg && typeof rawCfg.flapP0CachePath === 'string' && rawCfg.flapP0CachePath.length > 0) {
            throw new Error('[harness] T4h 禁止外部文件：flapP0CachePath 必须为 null');
        }
        const fa = new this.FA(rawCfg, logger);
        rec.fa = fa;
        fa.on('factorsUpdated', (payload) => {
            this.events.push({
                instance: name,
                name: 'factorsUpdated',
                tokenAddress: payload.tokenAddress,
                tick: projectEventTick(payload.tick),
                factors: projectFactors(payload.factors, this.projectionKeys, `event:${name}`),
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

    _projectionForOp(op) {
        if (op.expectKeys !== undefined) {
            if (!Array.isArray(op.expectKeys)) throw new Error('[harness] op.expectKeys 须为数组');
            return op.expectKeys;
        }
        return this.projectionKeys;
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
            const probe = new old({}, { info() {}, warn() {}, error() {}, debug() {} });
            probe.setFreshWalletProfiles(null);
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
                    factors: projectFactors(r.factors, this._projectionForOp(op), `processTick:${op.expectId || ''}`),
                    priceAccepted: r.priceAccepted,
                    priceOutlier: r.priceOutlier,
                };
            }

            case 'applyWalletTick': {
                const r = fa.applyWalletTick(op.tick, op.opts === undefined ? {} : op.opts);
                if (r === null || r === undefined) return null;
                return projectFactors(r, this._projectionForOp(op), `applyWalletTick:${op.expectId || ''}`);
            }

            case 'buildFactorMap': {
                const r = fa.buildFactorMap(op.token, op.now !== undefined ? op.now : now);
                return projectFactors(r, this._projectionForOp(op), `buildFactorMap:${op.expectId || ''}`);
            }

            case 'buildTriggerFactorMap': {
                const needed = op.neededKeys === undefined ? null : op.neededKeys;
                if (needed !== null && !Array.isArray(needed) && !(needed instanceof Set)) {
                    throw new Error('[harness] buildTriggerFactorMap.neededKeys 须为 null/数组/Set');
                }
                const r = fa.buildTriggerFactorMap(op.token, op.now !== undefined ? op.now : now, needed);
                return projectFactors(r, this._projectionForOp(op), `buildTriggerFactorMap:${op.expectId || ''}`);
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
                    // preFilter 出窗实例（T4a/T4g 实测 23 键）；T4h getFactorKeys 用例限空实例
                    return new Set(fullSorted);
                }
                if (fullSorted.length !== 490) {
                    throw new Error(`[harness] T4h JS getFactorKeys 全量应 490 键，得 ${fullSorted.length}`);
                }
                if (fullKeysSha256 !== FULL_KEYS_SHA256) {
                    throw new Error(`[harness] T4h JS getFactorKeys sha 异常: ${fullKeysSha256}`);
                }
                for (const k of T4H_KEYS) {
                    if (!set.has(k)) throw new Error(`[harness] JS getFactorKeys 缺 T4h 键 ${k}`);
                }
                return new Set([...T4H_KEYS].sort());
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

            case 'getStats':
                return fa.getStats();

            case 'getTrackedTokens':
                return fa.getTrackedTokens();

            case 'getLoggerWarnCount':
                return rec.warnings.length;

            // ── T4h 四快照通道静态 API（spec §3.2.1；gmgnEntry 3 API 归 T4d，不在此）──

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

            // ── T4b 锚 API（T4h fixture 仅 setup/集成；语义见 spec §3.2.2）──

            case 'markCheatGateEvaluated':
                return ctor.markCheatGateEvaluated(op.token, op.vsLaunchPct);

            case 'getCheatGatePriceAnchor':
                return ctor.getCheatGatePriceAnchor(op.token);

            case 'clearCheatGatePriceAnchor':
                return ctor.clearCheatGatePriceAnchor(op.token);

            // ── 叙事 config（spec §3.2.3）──

            case 'setNarrativeFactorConfig': {
                const r = ctor.setNarrativeFactorConfig(op.cfg);
                return r;
            }

            case 'getNarrativeFactorDefaults':
                return ctor.getNarrativeFactorDefaults();

            default:
                throw new Error(`[harness] 未知 op: ${kind}`);
        }
    }

    cleanup() { /* 零外部文件，无临时目录 */ }
}

/**
 * 执行已解码 fixture 定义，返回 { expect, events, jsOracle? }。
 * expect/events 出参前统一 JSON roundtrip（codec 编码结果/稀疏数组归一）。
 */
function executeFixture(def, options = {}) {
    const runner = new FaT4hFixtureRunner(def, { slice: options.slice || def.slice });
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

module.exports = {
    T4H_KEYS, T4H_KEY_HASH, EXPECTED_T4H_KEY_HASH,
    GMGN_ENTRY_KEYS, ALLOWED_INTEGRATION_KEYS, FULL_KEYS_SHA256,
    ALL_STATE_FIELDS, DEFAULT_STATE_FIELDS, ROSTER_SETTERS,
    loadFreshFA, encode, decode, validateEncoded, sha256,
    normalizeIntegrationKeys, projectionKeysFor, projectFactors, projectEventTick,
    executeFixture,
};
