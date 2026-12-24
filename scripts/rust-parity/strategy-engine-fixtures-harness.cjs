'use strict';
// M1-T2 StrategyEngine fixture 录制的 JS oracle harness（零 DB 零网络）。
// - 键集构造（FA/PreBuy/GMGN 真实来源）
// - 组装层镜像（live/backtest 白名单；仅用于构造 loadStrategies 输入；源码行锁定见
//   docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md §4.4.6）
// - _resolveStrategyPack 纯内存桩（dbManager/ExperimentFactory/Date 临时打桩，调用后必还原）
// - runOp：按 op 真实运行 JS oracle，返回已编码的 expect（编码协议见 strategy-fixtures-encoding.cjs）。

const path = require('path');
const enc = require('./strategy-fixtures-encoding.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const SE = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { getAvailableFactorIds } = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));
const { PreBuyCheckService } = require(path.join(ROOT, 'src/trading-engine/pre-check/PreBuyCheckService.js'));
const { GmgnRiskCheckService } = require(path.join(ROOT, 'src/trading-engine/pre-check/GmgnRiskCheckService.js'));
const SL = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const DEPLOY = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const PT_ROUTER = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const SPT_ROUTER = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const FPB = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const FR = require(path.join(ROOT, 'src/market-analysis/factor-responders.js'));

const STRATEGY_KEYS = [
    'id', 'name', 'description', 'action', 'priority', 'condition', 'conditionText', 'enabled',
    'maxExecutions', 'buyPhase', 'preBuyCheckCondition', 'repeatBuyCheckCondition',
    'gmgnCheckCondition', 'cheatCheckCondition', 'signalGate', 'narrativeCallCondition',
    'narrativePrefetchCondition', 'narrativeTriggerCondition', 'bypassDebounce', 'sellDebounce',
    'sellDebounceByType', 'lockTokenAfterSell', 'cumulativeLossLockPct', 'cards', 'cooldownSec',
    'stalledScanAfterSec', 'sellKind', 'passGate',
];

const MINIMAL_KEY_SETS = {
    fa: [
        'x', 'y', 'buyVolumeBnb', 'holderTrendGrowthRatio', 'platform', 'preCheatResult',
        'priceBackToAlmostLaunch', 'cheatGrade', 'tokenAgeSec', 'tradeCount', 'profitPercent',
        'fallLegSec', 'fallLegSecAfterEntry', 'idleSecSinceLastSubstantialTick', 'boughtByPointType',
    ],
    preBuy: ['narrativeRating', 'platform', 'earlyTradesRouterPct'],
    gmgn: ['gmgnRiskCovered', 'gmgnBundlerWalletRatio'],
};

function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

function buildKeySets() {
    const faOrder = Array.from(getAvailableFactorIds());
    const preBuyOrder = PreBuyCheckService.getConditionFactorKeys().slice();
    const gmgnOrder = GmgnRiskCheckService.getConditionFactorKeys().slice();
    const defs = {
        baseline: { fa: faOrder, preBuy: preBuyOrder, gmgn: gmgnOrder },
        minimal: {
            fa: MINIMAL_KEY_SETS.fa.slice(),
            preBuy: MINIMAL_KEY_SETS.preBuy.slice(),
            gmgn: MINIMAL_KEY_SETS.gmgn.slice(),
        },
        empty: { fa: [], preBuy: [], gmgn: [] },
    };
    const sorted = (a) => a.slice().sort();
    const setDigest = (a) => enc.sha256(JSON.stringify(sorted(a)));
    const meta = {
        sources: {
            fa: 'FactorBuilder.getAvailableFactorIds() = 59 硬编码 ∪ new FourMemeFactorAggregator({}).getFactorKeys()',
            preBuy: 'PreBuyCheckService.getConditionFactorKeys()',
            gmgn: 'GmgnRiskCheckService.getConditionFactorKeys()',
        },
        baseline: {
            fa: { count: faOrder.length, sha256Sorted: setDigest(faOrder), order: faOrder },
            preBuy: { count: preBuyOrder.length, sha256Sorted: setDigest(preBuyOrder), order: preBuyOrder },
            gmgn: { count: gmgnOrder.length, sha256Sorted: setDigest(gmgnOrder), order: gmgnOrder },
        },
        minimal: {
            fa: MINIMAL_KEY_SETS.fa.slice(),
            preBuy: MINIMAL_KEY_SETS.preBuy.slice(),
            gmgn: MINIMAL_KEY_SETS.gmgn.slice(),
        },
        checks: {
            gmgnRiskCoveredInFA: faOrder.includes('gmgnRiskCovered'),
            gmgnRiskCoveredInPreBuy: preBuyOrder.includes('gmgnRiskCovered'),
            gmgnRiskCoveredInGMGN: gmgnOrder.includes('gmgnRiskCovered'),
        },
    };
    return { defs, meta };
}

function encodeKeySetDefinitions(defs) {
    const out = {};
    for (const name of Object.keys(defs)) {
        out[name] = {
            fa: enc.encodeValue(new Set(defs[name].fa)),
            preBuy: enc.encodeValue(new Set(defs[name].preBuy)),
            gmgn: enc.encodeValue(new Set(defs[name].gmgn)),
        };
    }
    return out;
}

function resolveSets(keySets, ctx) {
    if (!keySets) return { fa: null, preBuy: null, gmgn: null };
    const conv = (label, kind) => {
        if (label === null || label === undefined) return null;
        const def = ctx.keySetDefs[label];
        if (!def) throw new Error(`未知 keySets 标签: ${label}`);
        return new Set(def[kind]);
    };
    return {
        fa: conv(keySets.fa, 'fa'),
        preBuy: conv(keySets.preBuy, 'preBuy'),
        gmgn: conv(keySets.gmgn, 'gmgn'),
    };
}

// ---------------------------------------------------------------------------
// 组装层镜像（live FourMemeWssTradingEngine init L857-955 / backtest BacktestEngine L658-729）
// 仅用于生成 loadStrategies 的输入 strategyArray；输出记录在 fixture 的 input.strategyConfigs 里。
// ---------------------------------------------------------------------------

function liveAssemble(strategiesConfig) {
    const strategyArray = [];
    if (strategiesConfig.buyStrategies && Array.isArray(strategiesConfig.buyStrategies)) {
        strategiesConfig.buyStrategies.forEach((s, idx) => {
            strategyArray.push({
                id: `buy_${idx}_${s.priority || 0}`,
                name: `买入策略 P${s.priority || 0}${s.buyPhase === 'first' ? '·首买' : s.buyPhase === 'repeat' ? '·再买' : ''}`,
                description: s.description || '',
                action: 'buy',
                condition: s.condition,
                priority: s.priority || 0,
                maxExecutions: s.maxExecutions || null,
                buyPhase: s.buyPhase || null,
                preBuyCheckCondition: s.preBuyCheckCondition || null,
                repeatBuyCheckCondition: s.repeatBuyCheckCondition || null,
                gmgnCheckCondition: s.gmgnCheckCondition || null,
                narrativeCallCondition: s.narrativeCallCondition || null,
                narrativePrefetchCondition: s.narrativePrefetchCondition || null,
                narrativeTriggerCondition: s.narrativeTriggerCondition || null,
                cheatCheckCondition: s.cheatCheckCondition || null,
                signalGate: s.signalGate || null,
                cards: s.cards,
                cooldownSec: s.cooldownSec,
                groups: s.groups,
                cycle: s.cycle,
                enabled: true,
            });
        });
    }
    if (strategiesConfig.sellStrategies && Array.isArray(strategiesConfig.sellStrategies)) {
        strategiesConfig.sellStrategies.forEach((s, idx) => {
            strategyArray.push({
                id: `sell_${idx}_${s.priority || 0}`,
                name: `卖出策略 P${s.priority || 0}`,
                description: s.description || '',
                action: 'sell',
                condition: s.condition,
                priority: s.priority || 0,
                maxExecutions: s.maxExecutions || null,
                bypassDebounce: !!s.bypassDebounce,
                lockTokenAfterSell: !!s.lockTokenAfterSell,
                cumulativeLossLockPct: typeof s.cumulativeLossLockPct === 'number' ? s.cumulativeLossLockPct : null,
                sellDebounce: s.sellDebounce,
                sellPercentage: s.sellPercentage,
                cards: s.cards,
                cooldownSec: s.cooldownSec,
                sellKind: s.sellKind || null,
                passGate: s.passGate || null,
                groups: s.groups,
                cycle: s.cycle,
                enabled: true,
            });
        });
    }
    return strategyArray;
}

function backtestAssemble(strategiesConfig) {
    const strategyArray = [];
    for (const [kind, list] of [['buy', strategiesConfig.buyStrategies], ['sell', strategiesConfig.sellStrategies]]) {
        if (!Array.isArray(list)) continue;
        list.forEach((s, idx) => {
            strategyArray.push({
                id: `${kind}_${idx}_${s.priority || 0}`,
                name: s.name || `${kind === 'buy' ? '买入' : '卖出'}策略 P${s.priority || 0}${kind === 'buy' && s.buyPhase === 'first' ? '·首买' : kind === 'buy' && s.buyPhase === 'repeat' ? '·再买' : ''}`,
                description: s.description || '',
                action: kind,
                condition: s.condition,
                priority: s.priority || 0,
                maxExecutions: s.maxExecutions || null,
                buyPhase: s.buyPhase || null,
                preBuyCheckCondition: s.preBuyCheckCondition || null,
                repeatBuyCheckCondition: s.repeatBuyCheckCondition || null,
                gmgnCheckCondition: s.gmgnCheckCondition || null,
                cheatCheckCondition: s.cheatCheckCondition || null,
                signalGate: s.signalGate || null,
                narrativeCallCondition: s.narrativeCallCondition || null,
                narrativeTriggerCondition: s.narrativeTriggerCondition || null,
                bypassDebounce: !!s.bypassDebounce,
                lockTokenAfterSell: !!s.lockTokenAfterSell,
                cumulativeLossLockPct: typeof s.cumulativeLossLockPct === 'number' ? s.cumulativeLossLockPct : null,
                sellDebounce: s.sellDebounce,
                sellPercentage: s.sellPercentage,
                cards: s.cards,
                cooldownSec: s.cooldownSec,
                sellKind: s.sellKind || null,
                passGate: s.passGate || null,
                groups: s.groups,
                cycle: s.cycle,
                enabled: true,
            });
        });
    }
    return strategyArray;
}

function loadEngine(strategyConfigs, keySets, ctx) {
    const sets = resolveSets(keySets, ctx);
    const engine = new SE.StrategyEngine();
    engine.loadStrategies(strategyConfigs, sets.fa, sets.preBuy, sets.gmgn);
    return engine;
}

// ---------------------------------------------------------------------------
// op 实现
// ---------------------------------------------------------------------------

function opLoadStrategies(input, ctx) {
    const sets = resolveSets(input.keySets, ctx);
    const engine = new SE.StrategyEngine();
    try {
        engine.loadStrategies(input.strategyConfigs, sets.fa, sets.preBuy, sets.gmgn);
    } catch (e) {
        const out = enc.encodeThrow(e);
        if (input.capturePartialState) {
            out.partialStrategyIds = enc.encodeValue(engine.getAllStrategies().map((s) => s.id));
        }
        return out;
    }
    const strategies = engine.getAllStrategies();
    const sell = strategies.filter((s) => s.action === 'sell');
    return {
        count: strategies.length,
        order: enc.encodeValue(strategies.map((s) => s.id)),
        strategies: enc.encodeValue(strategies),
        sellOrder: enc.encodeValue(sell.map((s) => s.id)),
        sellCooldownSec: enc.encodeValue(sell.map((s) => s.cooldownSec)),
    };
}

function opLoadStrategiesOrder(input, ctx) {
    const sets = resolveSets(input.keySets, ctx);
    const engine = new SE.StrategyEngine();
    try {
        engine.loadStrategies(input.strategyConfigs, sets.fa, sets.preBuy, sets.gmgn);
    } catch (e) {
        return enc.encodeThrow(e);
    }
    const strategies = engine.getAllStrategies();
    return {
        count: strategies.length,
        order: enc.encodeValue(strategies.map((s) => s.id)),
        priorities: enc.encodeValue(strategies.map((s) => s.priority)),
        actions: enc.encodeValue(strategies.map((s) => s.action)),
    };
}

function opEvaluate(input, ctx, method) {
    const sets = resolveSets(input.keySets, ctx);
    const engine = new SE.StrategyEngine();
    try {
        engine.loadStrategies(input.strategyConfigs, sets.fa, sets.preBuy, sets.gmgn);
    } catch (e) {
        return enc.encodeThrow(e);
    }
    let res;
    try {
        if (method === 'evaluate') {
            res = engine.evaluate(
                input.factorResults,
                input.tokenAddress,
                input.timestamp,
                input.tokenData,
                input.actionFilter,
                input.opts
            );
        } else {
            res = engine.mayTrigger(
                input.factorResults,
                input.tokenAddress,
                input.timestamp,
                input.tokenData,
                input.actionFilter,
                input.opts,
                input.knownKeys
            );
        }
    } catch (e) {
        return enc.encodeThrow(e);
    }
    return enc.encodeValue(res);
}

function opEvaluateCondition(input) {
    const engine = new SE.StrategyEngine();
    const result = engine.evaluateCondition(input.condition, input.factorResults);
    return enc.encodeValue(result);
}

function opConstructorStrategies(input) {
    try {
        const engine = new SE.StrategyEngine(
            hasOwn(input, 'strategies') ? { strategies: input.strategies } : {}
        );
        const strategies = engine.getAllStrategies();
        return {
            count: engine.getStrategyCount(),
            order: enc.encodeValue(strategies.map((s) => s.id)),
            strategies: enc.encodeValue(strategies),
        };
    } catch (e) {
        return enc.encodeThrow(e);
    }
}

function opStatMethods(input, ctx) {
    const engine = loadEngine(input.strategyConfigs, input.keySets, ctx);
    const all0 = engine.getAllStrategies();
    const existingId = hasOwn(input, 'probeId') && input.probeId != null
        ? input.probeId
        : (all0[0] ? all0[0].id : null);
    const missing = engine.getStrategy('missing');
    const setValue = hasOwn(input, 'setEnabledValue') ? input.setEnabledValue : false;
    const all = engine.getAllStrategies();
    const before = {
        getAllStrategiesStatus: enc.encodeValue(engine.getAllStrategiesStatus('0xdeadbeef', 12345)),
        summary: enc.encodeValue(engine.getStatusSummary()),
        existing: undefined,
        statusExisting: undefined,
        statusExistingKeys: undefined,
    };
    if (existingId != null) {
        before.existing = enc.encodeValue(engine.getStrategy(existingId));
        const st = engine.getStrategyStatus(existingId, '0xdeadbeef', 12345);
        before.statusExisting = enc.encodeValue(st);
        before.statusExistingKeys = enc.encodeValue(st ? Object.keys(st) : null);
    }
    let setExistingResult;
    if (existingId != null) setExistingResult = engine.setStrategyEnabled(existingId, setValue);
    const out = {
        getStrategyMissing: enc.encodeValue(missing),
        getStrategyMissingIsUndefined: missing === undefined,
        getStrategyMissingIsNull: missing === null,
        getStrategyStatusMissing: enc.encodeValue(engine.getStrategyStatus('missing')),
        getStrategyExisting: before.existing === undefined ? enc.encodeValue(undefined) : before.existing,
        getStrategyStatusExisting: before.statusExisting === undefined ? enc.encodeValue(undefined) : before.statusExisting,
        getStrategyStatusExistingKeys: before.statusExistingKeys === undefined ? enc.encodeValue(null) : before.statusExistingKeys,
        getAllStrategiesStatus: before.getAllStrategiesStatus,
        getStrategyCount: engine.getStrategyCount(),
        getAllStrategiesIds: enc.encodeValue(all.map((s) => s.id)),
        getAllStrategiesIsCopy: all !== engine._strategies,
        getAllStrategiesElementsSameRefs: all.length === engine._strategies.length
            && all.every((s, i) => s === engine._strategies[i]),
        setStrategyEnabledExisting: enc.encodeValue(setExistingResult),
        setStrategyEnabledMissing: enc.encodeValue(engine.setStrategyEnabled('missing', true)),
        strategyEnabledAfterSet: enc.encodeValue(existingId != null && engine.getStrategy(existingId)
            ? engine.getStrategy(existingId).enabled : undefined),
        statusAfterSet: enc.encodeValue(existingId != null ? engine.getStrategyStatus(existingId) : undefined),
        summaryBeforeSet: before.summary,
    };
    return out;
}

// ---------------------------------------------------------------------------
// _resolveStrategyPack 纯内存 oracle（打桩 dbManager / ExperimentFactory / Date）
// ---------------------------------------------------------------------------

async function runResolvePackRaw(input) {
    const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
    const EF = require(path.join(ROOT, 'src/trading-engine/factories/ExperimentFactory.js'));
    const { AbstractTradingEngine } = require(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'));

    const behavior = input.updateConfigBehavior || 'success';
    const fixedIso = input.fixedClockIso || '2026-12-24T00:00:00.000Z';
    const experimentId = input.experimentId || 'exp-fixture';
    const config = input.config || {};
    const packReturn = hasOwn(input, 'packReturn') ? input.packReturn : { data: null, error: null };
    const originalConfigObject = config;

    let updateConfigCalls = 0;
    let updateConfigMerged = null;
    const fakeInstance = {
        updateConfig: async (_id, cfg) => {
            updateConfigCalls += 1;
            updateConfigMerged = cfg;
            if (behavior === 'success') return { success: true };
            if (behavior === 'successFalse') return { success: false, error: 'fixture-fail' };
            if (behavior === 'undefined') return undefined;
            if (behavior === 'null') return null;
            if (behavior === 'throw') throw new Error('fixture-throw');
            throw new Error(`未知 updateConfigBehavior: ${behavior}`);
        },
    };
    const fakeClient = {
        from() {
            return {
                select() {
                    return {
                        eq() {
                            return {
                                single: async () => packReturn,
                            };
                        },
                    };
                },
            };
        },
    };

    const origGetClient = dbManager.getClient;
    const origGetInstance = EF.ExperimentFactory.getInstance;
    const origDate = global.Date;
    class FixedDate extends origDate {
        constructor(...args) {
            if (args.length === 0) super(fixedIso);
            else super(...args);
        }
        static now() { return origDate.parse(fixedIso); }
    }

    dbManager.getClient = () => fakeClient;
    EF.ExperimentFactory.getInstance = () => fakeInstance;
    global.Date = FixedDate;

    try {
        const engine = Object.create(AbstractTradingEngine.prototype);
        engine._experimentId = experimentId;
        engine._experiment = { id: experimentId, config };
        engine._logger = { info() {}, warn() {}, error() {}, debug() {} };
        engine._strategyDefinition = null;
        engine._strategyResolved = null;
        if (input.prePopulatedState) {
            engine._pointTypeActiveById = { stale_type: true };
            engine._pointTypeDisabledLegs = [999];
            engine._premiseEnabled = true;
            engine._premiseFailExitActive = true;
            engine._sellPointTypeActiveById = { stale_sell: true };
            engine._sellPointTypePolicyById = { stale: true };
        }
        try {
            await engine._resolveStrategyPack();
        } catch (e) {
            return { threw: e };
        }

        let build = null;
        try {
            const built = engine._buildStrategyConfig();
            const buyLegs = built.buyStrategies;
            const sellLegs = built.sellStrategies;
            const liveAssembled = liveAssemble(built);
            const btAssembled = backtestAssemble(built);
            build = {
                buyCount: buyLegs.length,
                sellCount: sellLegs.length,
                buySameAsDefinitionBuyLegs: engine._strategyDefinition
                    ? buyLegs === engine._strategyDefinition.buyLegs : null,
                sellSameAsDefinitionSellLegs: engine._strategyDefinition
                    ? sellLegs === engine._strategyDefinition.sellLegs : null,
                buyPriorities: enc.encodeValue(buyLegs.map((l) => l.priority)),
                buyPointTypes: enc.encodeValue(buyLegs.map((l) => (l.pointType == null ? null : l.pointType))),
                sellLegIds: enc.encodeValue(sellLegs.map((l) => (l.id == null ? null : l.id))),
                liveBuyIds: enc.encodeValue(liveAssembled.filter((l) => l.action === 'buy').map((l) => l.id)),
                liveSellIds: enc.encodeValue(liveAssembled.filter((l) => l.action === 'sell').map((l) => l.id)),
                backtestBuyIds: enc.encodeValue(btAssembled.filter((l) => l.action === 'buy').map((l) => l.id)),
                backtestSellIds: enc.encodeValue(btAssembled.filter((l) => l.action === 'sell').map((l) => l.id)),
            };
        } catch (e) {
            build = { buildError: enc.encodeThrow(e) };
        }
        return {
            engine,
            out: {
                strategyResolved: enc.encodeValue(engine._strategyResolved),
                pointTypeDisabledLegs: enc.encodeValue(engine._pointTypeDisabledLegs),
                pointTypeActiveById: enc.encodeValue(engine._pointTypeActiveById),
                sellPointTypeActiveById: enc.encodeValue(engine._sellPointTypeActiveById),
                sellPointTypePolicyById: enc.encodeValue(engine._sellPointTypePolicyById),
                premiseEnabled: engine._premiseEnabled,
                premiseFailExitActive: engine._premiseFailExitActive,
                premiseByType: enc.encodeValue(engine._premiseByType),
                premiseLegIds: enc.encodeValue(Array.from(engine._premiseLegIds || [])),
                buildStrategyConfig: build,
                updateConfigCalled: updateConfigCalls > 0,
                updateConfigMergedHasResolved: !!(updateConfigMerged
                    && Object.prototype.hasOwnProperty.call(updateConfigMerged, 'strategyResolved')),
                memoryConfigHasResolved: !!(engine._experiment.config
                    && Object.prototype.hasOwnProperty.call(engine._experiment.config, 'strategyResolved')),
                memoryConfigObjectReplaced: engine._experiment.config !== originalConfigObject,
            },
            built: engine._strategyDefinition ? engine._buildStrategyConfig() : null,
        };
    } finally {
        global.Date = origDate;
        dbManager.getClient = origGetClient;
        EF.ExperimentFactory.getInstance = origGetInstance;
    }
}

async function opResolveStrategyPack(input) {
    try {
        const res = await runResolvePackRaw(input);
        if (res.threw) return enc.encodeThrow(res.threw);
        return res.out;
    } catch (e) {
        return enc.encodeThrow(e);
    }
}

// 供录制器构造默认注册表过滤后的 loadStrategies 输入
async function resolvePackForAssembly(input) {
    const res = await runResolvePackRaw(input);
    if (res.threw) throw res.threw;
    return { out: res.out, built: res.built };
}

function opAssertLegPointTypeBindings(input) {
    try {
        return enc.encodeValue(PT_ROUTER.assertLegPointTypeBindings(input.buyLegs, input.moduleEnabled));
    } catch (e) {
        return enc.encodeThrow(e);
    }
}

async function runOp(op, encodedInput, ctx) {
    const input = enc.decodeValue(encodedInput);
    switch (op) {
        case 'loadStrategies': return opLoadStrategies(input, ctx);
        case 'loadStrategiesOrder': return opLoadStrategiesOrder(input, ctx);
        case 'normalizeSellDebounce': return enc.encodeValue(SE.normalizeSellDebounce(input.raw));
        case 'normalizeSellLegDebounce': return enc.encodeValue(SE.normalizeSellLegDebounce(input.leg));
        case 'normalizeSellDebounceByType': return enc.encodeValue(SE.normalizeSellDebounceByType(input.raw));
        case 'normalizeSellKind': return enc.encodeValue(SE.normalizeSellKind(input.leg, input.action));
        case 'normalizeSignalGate': return enc.encodeValue(SE.normalizeSignalGate(input.raw));
        case 'validateLegs': return enc.encodeValue(SL.validateLegs(input.side, input.legs));
        case 'validatePack': return enc.encodeValue(SL.validatePack(input.definition));
        case 'validateExperimentPointTypes':
            return enc.encodeValue(SL.validateExperimentPointTypes(input.pointTypes, input.packDefinition));
        case 'assertLegPointTypeBindings': return opAssertLegPointTypeBindings(input);
        case 'strategyPackResolve': return opResolveStrategyPack(input);
        case 'evaluate': return opEvaluate(input, ctx, 'evaluate');
        case 'mayTrigger': return opEvaluate(input, ctx, 'mayTrigger');
        case 'evaluateCondition': return opEvaluateCondition(input);
        case 'constructorStrategies': return opConstructorStrategies(input);
        case 'statMethods': return opStatMethods(input, ctx);
        default:
            throw new Error(`未知 op: ${op}`);
    }
}

function fmtArg(a) {
    if (typeof a === 'string') return a;
    if (a && typeof a === 'object' && typeof a.message === 'string') return a.message;
    return String(a);
}

async function invokeOp(op, encodedInput, ctx) {
    const cap = { logs: [], errors: [], warns: [] };
    const orig = { log: console.log, error: console.error, warn: console.warn };
    console.log = (...a) => cap.logs.push(a.map(fmtArg).join(' '));
    console.error = (...a) => cap.errors.push(a.map(fmtArg).join(' '));
    console.warn = (...a) => cap.warns.push(a.map(fmtArg).join(' '));
    try {
        const expect = await runOp(op, encodedInput, ctx);
        return { expect, warns: cap.warns, errors: cap.errors };
    } finally {
        console.log = orig.log;
        console.error = orig.error;
        console.warn = orig.warn;
    }
}

module.exports = {
    ROOT,
    enc,
    SE,
    ConditionEvaluator,
    SL,
    DEPLOY,
    PT_ROUTER,
    SPT_ROUTER,
    FPB,
    FR,
    STRATEGY_KEYS,
    MINIMAL_KEY_SETS,
    hasOwn,
    buildKeySets,
    encodeKeySetDefinitions,
    resolveSets,
    liveAssemble,
    backtestAssemble,
    loadEngine,
    runOp,
    invokeOp,
    runResolvePackRaw,
    resolvePackForAssembly,
};
