#!/usr/bin/env node
// M1-T2 StrategyEngine JS oracle fixture 录制器（零 DB 零网络）。
// 产物：rust/fixtures/strategy/engine/
//   - pack-v185-load.json   主包 PACK_DEFINITION（历史文件名 pack-v185-load；P-20261224-1530-sell-f-order 起录制 v186 次序：22 buy / 40 sell）真实 loadStrategies
//                           （live/backtest 组装 × 全量/默认 PT 注册表过滤）+ validatePack/
//                           validateLegs/_resolveStrategyPack（纯内存桩）/validateExperimentPointTypes
//   - invalid-cases.json    合成非法/边界配置（必填、退役字段、三分集未知因子、互斥、去抖、
//                           sellKind、归一化真值表、validateLegs/validatePack/EPT、_resolveStrategyPack）
//   - eval-sort-cases.json  priority 排序边界（含混合类型/NaN）、evaluate/mayTrigger/
//                           evaluateCondition、状态方法（含 getStrategy missing $jsUndefined）、constructor
//
// 所有期望值由真实 require(src/...) 运行 JS oracle 得出，不手写猜测。
// 用法：node scripts/rust-parity/record-strategy-engine-fixtures.cjs [--out-dir <dir>]
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const enc = require('./strategy-fixtures-encoding.cjs');
const H = require('./strategy-engine-fixtures-harness.cjs');
const C = require('./strategy-engine-fixtures-cases.cjs');

const ROOT = H.ROOT;
const DEFAULT_OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'strategy', 'engine');
const MODULE_NAME = 'richer-strategy.strategy-engine';
const ENCODING_SCHEMA_NOTE = {
    $jsNumber: '{"$jsNumber":"NaN"|"Infinity"|"-Infinity"|"-0"}',
    $jsUndefined: '{"$jsUndefined":true}',
    $jsMap: '{"$jsMap":[[key,value],...]}（按插入序构造 Map；键/值递归解码）',
    $jsSet: '{"$jsSet":[value,...]}（Set；input.keySets 标签解析见 keySetDefinitions）',
    $jsThrow: '{"$jsThrow":{"name":"Error"|"TypeError","message":"<exact JS Error.message>"}}（仅期望输出）',
};

function gitHead() {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
        return null;
    }
}

function loadMatrix() {
    const p = path.join(ROOT, 'docs/rust-migration/pointtype-arm-matrix.json');
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function sourceDigests() {
    const files = [
        'src/strategies/StrategyEngine.js',
        'src/strategies/ConditionEvaluator.js',
        'src/web/services/StrategyLibraryService.js',
        'src/trading-engine/core/FactorBuilder.js',
        'src/services/FourMemeFactorAggregator.js',
        'src/trading-engine/pre-check/PreBuyCheckService.js',
        'src/trading-engine/pre-check/GmgnRiskCheckService.js',
        'src/trading-engine/core/AbstractTradingEngine.js',
        'src/trading-engine/core/entry-premise.js',
        'src/trading-engine/core/sell-gate-layer.js',
        'src/market-analysis/module-registry.js',
        'src/market-analysis/point-type-router.js',
        'src/market-analysis/sell-point-type-router.js',
        'src/market-analysis/factor-pre-buy-check.js',
        'src/market-analysis/factor-responders.js',
        'scripts/deploy-trading-strategy.cjs',
        'scripts/rust-parity/strategy-fixtures-encoding.cjs',
        'scripts/rust-parity/strategy-engine-fixtures-harness.cjs',
        'scripts/rust-parity/strategy-engine-fixtures-cases.cjs',
        'scripts/rust-parity/record-strategy-engine-fixtures.cjs',
        'docs/rust-migration/pointtype-arm-matrix.json',
    ];
    const out = {};
    for (const f of files) {
        const p = path.join(ROOT, f);
        if (fs.existsSync(p)) out[f] = enc.fileSha256(p);
    }
    return out;
}

function parseArgs(argv) {
    const o = { outDir: DEFAULT_OUT_DIR };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const take = () => {
            if (i + 1 >= argv.length) throw new Error(`${a} 缺少参数`);
            return argv[++i];
        };
        if (a === '--out-dir') o.outDir = path.resolve(take());
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error(`未知参数: ${a}`);
    }
    return o;
}

function usage() {
    console.log('用法: node scripts/rust-parity/record-strategy-engine-fixtures.cjs [--out-dir <dir>]');
    console.log('零 DB 零网络；默认输出 rust/fixtures/strategy/engine/{pack-v185-load,invalid-cases,eval-sort-cases}.json');
}

function checkIntent(spec, expect) {
    const intent = spec.intent || 'any';
    if (intent === 'throw') {
        if (!expect || !expect.$jsThrow) {
            throw new Error(`[${spec.id}] 期望抛错，实际 ${JSON.stringify(expect).slice(0, 300)}`);
        }
    } else if (intent === 'success') {
        if (expect && expect.$jsThrow) {
            throw new Error(`[${spec.id}] 期望成功，实际抛错 ${JSON.stringify(expect.$jsThrow)}`);
        }
        if (expect && Object.prototype.hasOwnProperty.call(expect, 'valid') && expect.valid === false) {
            throw new Error(`[${spec.id}] 期望 valid:true，实际 errors=${JSON.stringify(expect.errors)}`);
        }
    } else if (intent === 'valid') {
        if (!expect || expect.valid !== true) {
            throw new Error(`[${spec.id}] 期望 valid:true，实际 ${JSON.stringify(expect)}`);
        }
    } else if (intent === 'invalid') {
        if (!expect || expect.valid !== false || !Array.isArray(expect.errors) || expect.errors.length === 0) {
            throw new Error(`[${spec.id}] 期望 valid:false+errors，实际 ${JSON.stringify(expect)}`);
        }
    }
}

async function runCases(specs, ctx, globalIdSet) {
    const out = [];
    for (const spec of specs) {
        if (!spec.id) throw new Error('用例缺少 id');
        if (globalIdSet.has(spec.id)) throw new Error(`用例 id 重复（跨文件全局检查）: ${spec.id}`);
        globalIdSet.add(spec.id);
        const encodedInput = enc.encodeValue(spec.input);
        // 输入 round-trip 自检：encode -> decode -> encode 必须逐位一致（保证 fixture 输入可回放）
        const reencoded = enc.encodeValue(enc.decodeValue(encodedInput));
        if (!enc.encodedEqual(encodedInput, reencoded)) {
            throw new Error(`[${spec.id}] 输入编码 round-trip 不一致`);
        }
        const { expect, warns } = await H.invokeOp(spec.op, encodedInput, ctx);
        checkIntent(spec, expect);
        if (spec.assertExpect) {
            try {
                spec.assertExpect(expect);
            } catch (e) {
                throw new Error(`[${spec.id}] assertExpect 失败: ${e.message}`);
            }
        }
        const item = {
            id: spec.id,
            group: spec.group,
            op: spec.op,
            keySets: spec.keySets,
        };
        if (spec.jsOnly) item.jsOnly = true;
        if (spec.jsOnlyFields) item.jsOnlyFields = spec.jsOnlyFields;
        if (spec.note) item.note = spec.note;
        item.input = encodedInput;
        item.expect = expect;
        if (warns.length > 0) item.consoleWarns = enc.encodeValue(warns);
        if (item.keySets === undefined) throw new Error(`[${spec.id}] keySets 字段缺失`);
        out.push(item);
    }
    return out;
}

function groupCounts(cases) {
    const counts = {};
    for (const c of cases) {
        const has = Object.prototype.hasOwnProperty.call(counts, c.group);
        counts[c.group] = (has ? counts[c.group] : 0) + 1;
    }
    return counts;
}

function assertStrategyShape(cases, idOfCase) {
    let keysSorted = null;
    let count = 0;
    for (const c of cases) {
        if (!Array.isArray(c.expect) && c.expect && Array.isArray(c.expect.strategies)) {
            for (const s of c.expect.strategies) {
                const keys = Object.keys(s).sort();
                if (!keysSorted) keysSorted = keys;
                else if (JSON.stringify(keys) !== JSON.stringify(keysSorted)) {
                    throw new Error(`[${c.id}] Strategy 键集不一致: ${JSON.stringify(keys)}`);
                }
                if (keys.length !== 28) throw new Error(`[${c.id}] Strategy 键数 ${keys.length} != 28`);
                for (const banned of ['pointType', 'sellPercentage', 'groups', 'cycle', 'factorSellFilter']) {
                    if (Object.prototype.hasOwnProperty.call(s, banned)) {
                        throw new Error(`[${c.id}] Strategy 不应含键 ${banned}`);
                    }
                }
                count += 1;
            }
        }
    }
    if (!keysSorted) throw new Error('未找到任何成功 loadStrategies 输出，无法锁定 Strategy 形状');
    const expectedSorted = H.STRATEGY_KEYS.slice().sort();
    if (JSON.stringify(keysSorted) !== JSON.stringify(expectedSorted)) {
        throw new Error(`Strategy 28 键不符: ${JSON.stringify(keysSorted)}`);
    }
    return { keyCount: 28, keysSorted, strategiesChecked: count };
}

// ---------------------------------------------------------------------------
// pack-v185-load 用例
// ---------------------------------------------------------------------------

function buildPackRawSpecs(mainState) {
    const { PACK_DEFINITION, ENTRY_NAME } = H.DEPLOY;
    const specs = [];
    const mainSha = mainState.sha256;
    const add = (id, group, op, input, opts = {}) => {
        specs.push(Object.assign({
            id, group, op, keySets: opts.keySets, input, intent: opts.intent || 'any',
            jsOnly: opts.jsOnly || false, jsOnlyFields: opts.jsOnlyFields || null,
            note: opts.note || null, assertExpect: opts.assertExpect || null,
        }, opts.extra || {}));
    };

    add('SE-PACK-001', 'pack-v185-validate', 'validatePack', { definition: PACK_DEFINITION }, {
        keySets: 'baseline', intent: 'valid',
        note: 'validatePack(PACK_DEFINITION) 全过（22 买腿 + 40 卖腿）',
    });
    add('SE-PACK-002', 'pack-v185-validate', 'validateLegs', { side: 'buy', legs: PACK_DEFINITION.buyLegs }, {
        keySets: 'baseline', intent: 'valid',
        note: 'validateLegs(buy, PACK_DEFINITION.buyLegs) 全过（含 signalGate.recheckCondition FA 校验）',
    });
    add('SE-PACK-003', 'pack-v185-validate', 'validateLegs', { side: 'sell', legs: PACK_DEFINITION.sellLegs }, {
        keySets: 'baseline', intent: 'valid',
        note: 'validateLegs(sell, PACK_DEFINITION.sellLegs) 全过（含 T263 去抖 / T29X sellKind / cards）',
    });
    const mainRow = {
        id: mainState.packId,
        name: ENTRY_NAME,
        version: 186,
        definition: PACK_DEFINITION,
    };
    add('SE-PACK-004', 'pack-v185-resolve', 'strategyPackResolve', {
        experimentId: 'exp-fixture-v185',
        config: { strategyId: mainState.packId, platform: 'both' },
        packReturn: { data: mainRow, error: null },
        fixedClockIso: mainState.fixedClockIso,
        updateConfigBehavior: 'success',
    }, {
        keySets: 'baseline', intent: 'success',
        note: '_resolveStrategyPack 纯内存桩（dbManager/ExperimentFactory/Date 打桩，无 DB/网络）默认 PT 注册表：disabledLegs/premise/strategyResolved/_buildStrategyConfig 过滤产物',
    });

    const baselineKeys = { fa: 'baseline', preBuy: 'baseline', gmgn: 'baseline' };
    const loadSpec = (id, variant, assembly, filter, assembled, experimentConfig, note) => {
        add(id, 'pack-v185-load', 'loadStrategies', {
            variant,
            assembly,
            filter,
            sourcePack: { ref: 'mainPack', sha256: mainSha },
            experimentConfig: experimentConfig || null,
            keySets: baselineKeys,
            strategyConfigs: assembled,
        }, { keySets: baselineKeys, intent: 'success', note });
    };
    loadSpec('SE-PACK-006', 'live-full', 'live', 'none', mainState.liveFull, null,
        'live 组装全量 62 腿（22 buy + 40 sell，不经 PT 激活过滤；含 18 inactive 类型专属腿）');
    loadSpec('SE-PACK-007', 'live-default-registry', 'live', 'pointTypeDefaultRegistry', mainState.liveDefault,
        { strategyId: mainState.packId, platform: 'both' },
        'live 组装默认 PT 注册表过滤后 10 buy + 40 sell（disabledLegs 12 项，位置 id 重排）');
    loadSpec('SE-PACK-008', 'backtest-full', 'backtest', 'none', mainState.backtestFull, null,
        'backtest 组装全量 62 腿（与 live 差异：买腿含 bypassDebounce/sellDebounce/sellPercentage/sellKind/passGate 键；卖腿 name 用 s.name 且多 8 个旧门字段；无 narrativePrefetchCondition）');
    loadSpec('SE-PACK-009', 'backtest-default-registry', 'backtest', 'pointTypeDefaultRegistry', mainState.backtestDefault,
        { strategyId: mainState.packId, platform: 'both' },
        'backtest 组装默认 PT 注册表过滤后 10 buy + 40 sell');

    // 组装层契约（§4.4.6 B-T2-4 / Q21 / Q3）
    const sellPreBuy = {
        id: 'sPre', name: 'S-Pre', action: 'sell', priority: 1, condition: 'tradeCount >= 8',
        cards: 1, bypassDebounce: true, preBuyCheckCondition: 'narrativeRating == 2',
    };
    const sellCheat = {
        id: 'sCheat', name: 'S-Cheat', action: 'sell', priority: 1, condition: 'tradeCount >= 8',
        cards: 1, bypassDebounce: true, cheatCheckCondition: 'cheatGrade == 0',
    };
    const buyCustom = {
        id: 'bCustom', name: 'CustomName', action: 'buy', priority: 5, condition: 'tradeCount >= 8',
        buyPhase: 'repeat', cards: 4,
    };
    const contractCase = (id, assembly, assembled, opts) => add(id, 'assembly-contract', 'loadStrategies', {
        assembly,
        keySets: baselineKeys,
        strategyConfigs: assembled,
    }, Object.assign({ keySets: baselineKeys }, opts));

    contractCase('SE-PACK-013', 'live', H.liveAssemble({ sellStrategies: [sellPreBuy] }), {
        intent: 'success',
        note: 'live sell 白名单不透传 preBuyCheckCondition → 装载结果恒 null',
        assertExpect: (e) => {
            if (e.strategies[0].preBuyCheckCondition !== null) throw new Error(`期望 live sell preBuyCheckCondition=null，实际 ${JSON.stringify(e.strategies[0].preBuyCheckCondition)}`);
        },
    });
    contractCase('SE-PACK-014', 'backtest', H.backtestAssemble({ sellStrategies: [sellPreBuy] }), {
        intent: 'success',
        note: 'backtest 买卖共用同一对象字面量（B-T2-4）→ sell 腿透传 preBuyCheckCondition',
        assertExpect: (e) => {
            if (e.strategies[0].preBuyCheckCondition !== 'narrativeRating == 2') throw new Error('backtest sell preBuyCheckCondition 应透传');
        },
    });
    contractCase('SE-PACK-015', 'backtest', H.backtestAssemble({ sellStrategies: [sellCheat] }), {
        intent: 'throw',
        note: 'backtest 组装透传卖腿 cheatCheckCondition → loadStrategies 步骤 15 拒启（非买腿携带）',
    });
    contractCase('SE-PACK-016', 'live', H.liveAssemble({ sellStrategies: [sellCheat] }), {
        intent: 'success',
        note: 'live sell 白名单丢弃 cheatCheckCondition → 正常通过（与 backtest 差异）',
        assertExpect: (e) => {
            if (e.strategies[0].cheatCheckCondition !== null) throw new Error('live sell cheatCheckCondition 应为 null');
        },
    });
    contractCase('SE-PACK-017', 'live', H.liveAssemble({ buyStrategies: [buyCustom] }), {
        intent: 'success',
        note: 'live buy name 恒模板（忽略包腿 name）：买入策略 P5·再买',
        assertExpect: (e) => {
            if (e.strategies[0].name !== '买入策略 P5·再买') throw new Error(`live buy name 不符: ${JSON.stringify(e.strategies[0].name)}`);
        },
    });
    contractCase('SE-PACK-018', 'backtest', H.backtestAssemble({ buyStrategies: [buyCustom] }), {
        intent: 'success',
        note: 'backtest 组装 name = s.name || 模板 → 保留包腿 name（Q21 差异）',
        assertExpect: (e) => {
            if (e.strategies[0].name !== 'CustomName') throw new Error(`backtest buy name 不符: ${JSON.stringify(e.strategies[0].name)}`);
        },
    });

    add('SE-PACK-011', 'pack-v185-validate', 'validateExperimentPointTypes', {
        pointTypes: { active: { normal: true, high_hold_retail: false } },
        packDefinition: { modules: PACK_DEFINITION.modules },
    }, { keySets: 'baseline', intent: 'valid', note: '主包 modules 启用 pointType → 合法覆盖通过（E1）' });
    add('SE-PACK-012', 'pack-v185-validate', 'validateExperimentPointTypes', {
        pointTypes: null,
        packDefinition: { modules: PACK_DEFINITION.modules },
    }, { keySets: 'baseline', intent: 'valid', note: 'pointTypes=null 无需 modules.pointType 也通过（resolvePointTypeOverride(null)=null）' });

    return specs;
}

async function buildMainState() {
    const { PACK_DEFINITION } = H.DEPLOY;
    const packId = '00000000-0000-0000-0000-000000000185';
    const fixedClockIso = '2026-12-24T00:00:00.000Z';
    const mainRow = {
        id: packId,
        name: H.DEPLOY.ENTRY_NAME,
        version: 185,
        definition: PACK_DEFINITION,
    };
    const resolved = await H.resolvePackForAssembly({
        experimentId: 'exp-fixture-v185',
        config: { strategyId: packId, platform: 'both' },
        packReturn: { data: mainRow, error: null },
        fixedClockIso,
        updateConfigBehavior: 'success',
    });
    const built = resolved.built;
    if (!built || !Array.isArray(built.buyStrategies) || !Array.isArray(built.sellStrategies)) {
        throw new Error('主包默认注册表 _buildStrategyConfig 产物缺失');
    }
    if (built.buyStrategies.length !== 10 || built.sellStrategies.length !== 40) {
        throw new Error(`主包默认组装买/卖腿数不符: ${built.buyStrategies.length}/${built.sellStrategies.length}`);
    }
    const liveFull = H.liveAssemble({ buyStrategies: PACK_DEFINITION.buyLegs, sellStrategies: PACK_DEFINITION.sellLegs });
    const liveDefault = H.liveAssemble(built);
    const backtestFull = H.backtestAssemble({ buyStrategies: PACK_DEFINITION.buyLegs, sellStrategies: PACK_DEFINITION.sellLegs });
    const backtestDefault = H.backtestAssemble(built);
    return {
        packId,
        fixedClockIso,
        sha256: enc.sha256(JSON.stringify(enc.encodeValue(PACK_DEFINITION))),
        liveFull,
        liveDefault,
        backtestFull,
        backtestDefault,
        built,
        resolved: resolved.out,
    };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main() {
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    } catch (e) {
        console.error('FATAL ' + e.message);
        return 2;
    }
    if (args.help) {
        usage();
        return 0;
    }
    const matrix = loadMatrix();
    const keySets = H.buildKeySets();
    const ctx = { keySetDefs: keySets.defs };
    const versions = {
        POINT_TYPE_VERSION: H.PT_ROUTER.POINT_TYPE_VERSION,
        SELL_POINT_TYPE_VERSION: H.SPT_ROUTER.SELL_POINT_TYPE_VERSION,
        FACTOR_PREBUY_VERSION: H.FPB.FACTOR_PREBUY_VERSION,
        CHEAT_FACTOR_VERSION: H.FR.CHEAT_FACTOR_VERSION,
        ACT_FRONT_FACTOR_VERSION: H.FR.ACT_FRONT_FACTOR_VERSION,
        BUY_POINT_FACTOR_VERSION: H.FR.BUY_POINT_FACTOR_VERSION,
    };
    const baseMeta = {
        schemaVersion: 1,
        module: MODULE_NAME,
        baselineCommit: matrix.baselineCommit || null,
        recordedAtGitHead: gitHead(),
        nodeVersion: process.version,
        generator: 'scripts/rust-parity/record-strategy-engine-fixtures.cjs',
        sourceDigests: sourceDigests(),
        versions,
    };
    const keySetSection = {
        keySetDefinitions: H.encodeKeySetDefinitions(keySets.defs),
        keySetMeta: keySets.meta,
    };
    const globalIds = new Set();

    // --- 主包状态（live/backtest 全量 + 默认注册表）---
    const mainState = await buildMainState();
    const packRawSpecs = buildPackRawSpecs(mainState);
    const packCases = await runCases(packRawSpecs, ctx, globalIds);

    // 主包断言：F24b 卖腿排序 / cooldown 数组 / 默认组装买腿顺序 / Strategy 28 键形状
    // v186（P-20261224-1530-sell-f-order）：F×5 前置到 A×5 前 → 位置 id 重编号
    //   F=sell_2_1..6_1 / A=sell_7_1..11_1 / B=sell_12_1..16_1 / hardStop=sell_17_2 / grad=sell_18_3 /
    //   spike=sell_19_5 / profitTP=sell_20_7，index≥21 不变。
    const expectedSellOrder = [
        'sell_0_0', 'sell_29_0', 'sell_30_0', 'sell_31_0', 'sell_32_0', 'sell_33_0', 'sell_34_0',
        'sell_35_0', 'sell_38_0', 'sell_1_1', 'sell_2_1', 'sell_3_1', 'sell_4_1', 'sell_5_1',
        'sell_6_1', 'sell_7_1', 'sell_8_1', 'sell_9_1', 'sell_10_1', 'sell_11_1', 'sell_12_1',
        'sell_13_1', 'sell_14_1', 'sell_15_1', 'sell_16_1', 'sell_25_1', 'sell_26_1', 'sell_28_1',
        'sell_36_1', 'sell_37_1', 'sell_17_2', 'sell_21_2', 'sell_22_2', 'sell_23_2', 'sell_24_2',
        'sell_27_2', 'sell_39_2', 'sell_18_3', 'sell_19_5', 'sell_20_7',
    ];
    const expectedSellCooldown = [
        10, null, null, null, null, null, null, null, 10, null, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
        3, 3, 3, 3, 3, 3, 3, 10, 10, 10, null, 3600, 3600, 3600, 3600, 10, 10, null, 60, 60,
    ];
    const expectedDefaultBuyOrder = [
        'buy_0_20', 'buy_4_24', 'buy_5_25', 'buy_1_26', 'buy_2_29', 'buy_9_30', 'buy_3_31',
        'buy_6_33', 'buy_7_34', 'buy_8_40',
    ];
    const byId = new Map(packCases.map((c) => [c.id, c]));
    for (const cid of ['SE-PACK-006', 'SE-PACK-007', 'SE-PACK-008', 'SE-PACK-009']) {
        const c = byId.get(cid);
        const sellOrder = c.expect.sellOrder;
        const sellCd = c.expect.sellCooldownSec;
        if (JSON.stringify(sellOrder) !== JSON.stringify(expectedSellOrder)) {
            throw new Error(`[${cid}] 主包卖腿排序 F24b 不符: ${JSON.stringify(sellOrder)}`);
        }
        if (JSON.stringify(sellCd) !== JSON.stringify(expectedSellCooldown)) {
            throw new Error(`[${cid}] 主包卖腿 cooldownSec 数组不符: ${JSON.stringify(sellCd)}`);
        }
    }
    for (const cid of ['SE-PACK-007', 'SE-PACK-009']) {
        const c = byId.get(cid);
        const buys = c.expect.order.filter((id) => id.startsWith('buy_'));
        if (JSON.stringify(buys) !== JSON.stringify(expectedDefaultBuyOrder)) {
            throw new Error(`[${cid}] 默认注册表组装买腿顺序不符: ${JSON.stringify(buys)}`);
        }
    }
    const resolveCase = byId.get('SE-PACK-004');
    if (JSON.stringify(resolveCase.expect.pointTypeDisabledLegs) !== JSON.stringify([22, 23, 27, 32, 21, 28, 35, 36, 37, 38, 39, 41])) {
        throw new Error(`默认 disabledLegs 不符: ${JSON.stringify(resolveCase.expect.pointTypeDisabledLegs)}`);
    }
    if (resolveCase.expect.premiseEnabled !== true || resolveCase.expect.premiseFailExitActive !== true) {
        throw new Error('主包 premise 标志不符');
    }
    if (resolveCase.expect.strategyResolved.modules.factorCheck !== 'FP183'
        || resolveCase.expect.strategyResolved.modules.pointType !== 'PT333') {
        throw new Error(`主包 modules 解析不符: ${JSON.stringify(resolveCase.expect.strategyResolved.modules)}`);
    }
    const strategyShape = assertStrategyShape(packCases);

    const derived = {
        f24bSellOrder: expectedSellOrder,
        f24bSellCooldownSec: expectedSellCooldown,
        defaultRegistryBuyOrder: expectedDefaultBuyOrder,
        defaultDisabledLegs: resolveCase.expect.pointTypeDisabledLegs,
        defaultPointTypesAudit: {
            source: resolveCase.expect.strategyResolved.pointTypes.source,
            active: resolveCase.expect.strategyResolved.pointTypes.active,
            inactive: resolveCase.expect.strategyResolved.pointTypes.inactive,
            disabledLegs: resolveCase.expect.strategyResolved.pointTypes.disabledLegs,
            cardQuota: resolveCase.expect.strategyResolved.pointTypes.cardQuota,
        },
        defaultSellPointTypesAudit: resolveCase.expect.strategyResolved.sellPointTypes,
        strategyShape,
    };

    const packData = {
        ...baseMeta,
        fixture: 'pack-v185-load',
        encoding: ENCODING_SCHEMA_NOTE,
        schemaNotes: {
            mainPack: 'PACK_DEFINITION（scripts/deploy-trading-strategy.cjs 导出，v186〔P-20261224-1530-sell-f-order：downtrendStopF×5 前置到 A×5 前〕：22 buy / 40 sell；顶层键 buyLegs/sellLegs/modules）经 encoding 编码；packSha256 为 encodeValue(PACK_DEFINITION) 的 sha256。文件名 pack-v185-load 为路径兼容保留（Rust 迁移期既有路径约定）；v185 基线静态 fixture 见 rust/crates/richer-strategy/tests/fixtures/main_pack_v185.json（显式钉 v185）。',
            keySets: 'keySetDefinitions.baseline = FA 490 / PreBuy 82 / GMGN 28 真实键集（$jsSet）；case.input.keySets 用标签引用。',
            resolveStrategyPackHarness: '_resolveStrategyPack 用例在录制期对 dbManager.getClient() / ExperimentFactory.getInstance() / global.Date 做纯内存打桩（调用后 finally 还原）；fixedClockIso 固定 resolvedAt；无 DB/网络访问。expected 的 strategyResolved 即 JS 真实产物。',
            assemblyNote: 'case.input.strategyConfigs 按 docs/rust-migration/specs/richer-strategy/strategy-engine-legs.md §4.4.6 白名单组装（harness liveAssemble 镜像 FourMemeWssTradingEngine L857-955；backtestAssemble 镜像 BacktestEngine L658-729）后原样传入真实 StrategyEngine.loadStrategies。variant 标明组装/过滤来源。',
            loadExpectShape: '{count, order(按 priority 排序后的 id 数组), strategies(全 28 键 Strategy 对象，condition 为 AST), sellOrder, sellCooldownSec}；抛错为 {$jsThrow:{name,message}}。',
            jsOnlyFieldsNote: 'jsOnlyFields 指定非严格契约字段（如 V8 TypeError message 文案，Q15 只要求 TypeError 类名）。',
            sellOrderNote: 'sellOrder/sellCooldownSec 对应 spec §4.1 F24b 实测（_test_sell_debounce_leg_config F24b）。',
        },
        mainPack: {
            name: H.DEPLOY.ENTRY_NAME,
            version: 185,
            sha256: mainState.sha256,
            counts: { buyLegs: H.DEPLOY.PACK_DEFINITION.buyLegs.length, sellLegs: H.DEPLOY.PACK_DEFINITION.sellLegs.length },
            topKeys: Object.keys(H.DEPLOY.PACK_DEFINITION),
            definition: enc.encodeValue(H.DEPLOY.PACK_DEFINITION),
        },
        ...keySetSection,
        derived,
        counts: { total: packCases.length, byGroup: groupCounts(packCases) },
        cases: packCases,
    };

    // --- invalid-cases ---
    const invalidRawSpecs = C.buildInvalidCases();
    const invalidCases = await runCases(invalidRawSpecs, ctx, globalIds);
    // key invariant: 三分集检查（spec §2.2 / §5.5）
    if (keySets.meta.checks.gmgnRiskCoveredInFA !== false) throw new Error('自检失败: FA 490 不应含 gmgnRiskCovered');
    if (keySets.meta.checks.gmgnRiskCoveredInPreBuy !== true || keySets.meta.checks.gmgnRiskCoveredInGMGN !== true) {
        throw new Error('自检失败: gmgnRiskCovered 应在 PreBuy/GMGN 集内');
    }
    if (keySets.meta.baseline.fa.count !== 490 || keySets.meta.baseline.preBuy.count !== 82 || keySets.meta.baseline.gmgn.count !== 28) {
        throw new Error(`基线键数不符: FA=${keySets.meta.baseline.fa.count} PreBuy=${keySets.meta.baseline.preBuy.count} GMGN=${keySets.meta.baseline.gmgn.count}`);
    }
    // 关键规则消息抽查
    const invById = new Map(invalidCases.map((c) => [c.id, c]));
    const mustThrow = ['SE-LOAD-001', 'SE-LOAD-020', 'SE-UNK-001', 'SE-UNK-011', 'SE-UNK-012', 'SE-UNK-013',
        'SE-RULE-001', 'SE-RULE-011d', 'SE-RULE-022', 'SE-RULE-029a', 'SE-RULE-036a', 'SE-PK-006', 'SE-PK-007'];
    for (const id of mustThrow) {
        const c = invById.get(id);
        const isLoadSuccessCase = id === 'SE-UNK-011' || id === 'SE-UNK-012';
        if (isLoadSuccessCase) {
            if (!c || !Array.isArray(c.expect.strategies)) throw new Error(`自检失败: ${id} 应成功`);
        } else if (!c || !c.expect.$jsThrow) {
            throw new Error(`自检失败: ${id} 应抛错，实际 ${JSON.stringify(c && c.expect)}`);
        }
    }
    const invalidData = {
        ...baseMeta,
        fixture: 'invalid-cases',
        encoding: ENCODING_SCHEMA_NOTE,
        schemaNotes: {
            keySets: "case.keySets 显式声明：loadStrategies 系列为 {fa, preBuy, gmgn} 标签对象（标签值：'baseline'|'minimal'|'empty'|null）；null=不传该集（跳过校验）；validateLegs/validatePack/validateExperimentPointTypes 固定 'baseline'（JS 内部恒取完整三集）；纯归一化/绑定/oracle 内部不使用键集时为 null。",
            op: 'loadStrategies / normalizeSellDebounce / normalizeSellLegDebounce / normalizeSellDebounceByType / normalizeSellKind / normalizeSignalGate / validateLegs / validatePack / validateExperimentPointTypes / assertLegPointTypeBindings / strategyPackResolve（异步）。',
            expect: '抛错：{$jsThrow:{name,message}}（精确类名+message）；loadStrategies 成功：{count,order,strategies,sellOrder,sellCooldownSec}；validateLegs/Pack/EPT：{valid,errors}；归一化函数：函数真实返回对象；strategyPackResolve 成功：{strategyResolved,pointTypeDisabledLegs,pointTypeActiveById,sellPointTypeActiveById,sellPointTypePolicyById,premiseEnabled,premiseFailExitActive,premiseByType,premiseLegIds,buildStrategyConfig,updateConfigCalled,updateConfigMergedHasResolved,memoryConfigHasResolved,memoryConfigObjectReplaced}。',
            resolveStrategyPackHarness: 'strategyPackResolve 用例以纯内存桩替换 dbManager.getClient()（返回 packRow）、ExperimentFactory.getInstance().updateConfig（按 updateConfigBehavior: success/successFalse/undefined/null/throw）与 global.Date（fixedClockIso），调用真实 AbstractTradingEngine.prototype._resolveStrategyPack/_buildStrategyConfig；零 DB 零网络。',
            jsOnly: 'jsOnly:true 的用例依赖 JS 弱类型/半初始化状态（如 loadStrategies 抛错后半状态、非 Set knownKeys、非对象 strategyConfigs 的 V8 TypeError 文案）——仅行为记录。',
            validationOrder: 'loadStrategies 每步只报首个错误；validateLegs 聚合全部错误（顺序见 SE-VL-030）。',
        },
        ...keySetSection,
        counts: { total: invalidCases.length, byGroup: groupCounts(invalidCases) },
        cases: invalidCases,
    };

    // --- eval-sort-cases ---
    const evalRawSpecs = C.buildEvalSortCases();
    const evalCases = await runCases(evalRawSpecs, ctx, globalIds);
    const evalData = {
        ...baseMeta,
        fixture: 'eval-sort-cases',
        encoding: ENCODING_SCHEMA_NOTE,
        schemaNotes: {
            keySets: "同 invalid-cases：loadStrategies/loadStrategiesOrder/evaluate/mayTrigger/statMethods 用 {fa,preBuy,gmgn} 标签；evaluateCondition/constructorStrategies 为 null；baseline minimal 集见 keySetDefinitions.minimal（含 x/y 等）。",
            op: 'loadStrategiesOrder（排序用例：{count,order,priorities,actions}）/ evaluate（返回 Strategy 全对象或 null，抛错 $jsThrow）/ mayTrigger（boolean）/ evaluateCondition（boolean；console.warn 观测记录在 case.consoleWarns 不参与 expect 对拍）/ statMethods / constructorStrategies。',
            prioritySortNote: 'priority 排序按 JS Array.prototype.sort 稳定排序 + comparator (a,b)=>a.priority-b.priority（NaN diff 视为 Equal；非传递，依赖 V8 TimSort 比较序列；B-T2-3/Q7/Q25）。',
            statMethodsNote: 'getStrategy(\'missing\') 返回 undefined → 编码 {"$jsUndefined":true}；getStrategyStatus(\'missing\') 返回 null（Q24/Q28）。getAllStrategiesIsCopy=true 表示返回新数组且元素同引用；getAllStrategiesElementsSameRefs 校验元素引用一致。',
            constructorNote: 'new StrategyEngine({strategies}) 只传 1 参 → 三键集全 null 跳过因子校验（生产禁用的兼容路径）；引擎组装层 new StrategyEngine({strategies:{buyStrategies,sellStrategies}}) 属构造器 quirks（loadStrategies 收到非数组对象 → 0 条，随后显式 loadStrategies 覆盖），SE-CONSTRUCT-004 锁。',
            evaluateThrowNote: 'SE-EVAL-010a/010b 的 TypeError message 为 V8 文案（jsOnlyFields:[$jsThrow.message]；Q15 只要求 TypeError 类名）。',
        },
        ...keySetSection,
        counts: { total: evalCases.length, byGroup: groupCounts(evalCases) },
        cases: evalCases,
    };

    // --- 写盘 + 独立回读自检 ---
    fs.mkdirSync(args.outDir, { recursive: true });
    const written = [];
    function writeFixture(file, data) {
        const text = enc.canonicalStringify(data, false) + '\n';
        const sha = enc.sha256(text);
        const outPath = path.join(args.outDir, file);
        fs.writeFileSync(outPath, text, 'utf8');
        const reread = fs.readFileSync(outPath, 'utf8');
        if (enc.sha256(reread) !== sha) throw new Error(`自检失败: ${file} 回读 sha256 不一致`);
        const parsed = JSON.parse(reread);
        if (!Array.isArray(parsed.cases) || parsed.cases.length !== data.cases.length) {
            throw new Error(`自检失败: ${file} 回读用例数不一致`);
        }
        const seen = new Set();
        for (const c of parsed.cases) {
            if (!c.id || !c.op || !('input' in c) || !('expect' in c)) {
                throw new Error(`自检失败: ${file} 用例结构不完整 ${c.id}`);
            }
            if (seen.has(c.id)) throw new Error(`自检失败: ${file} 用例 id 重复 ${c.id}`);
            seen.add(c.id);
            if (!Object.prototype.hasOwnProperty.call(c, 'keySets')) {
                throw new Error(`自检失败: ${file} 用例 ${c.id} 缺 keySets`);
            }
        }
        const info = { file, outPath, cases: data.cases.length, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha };
        written.push(info);
        return info;
    }
    const pInfo = writeFixture('pack-v185-load.json', packData);
    const iInfo = writeFixture('invalid-cases.json', invalidData);
    const eInfo = writeFixture('eval-sort-cases.json', evalData);
    console.log(`[pack-v185-load] ${pInfo.file}: cases=${pInfo.cases} bytes=${pInfo.bytes} sha256=${pInfo.sha256}`);
    console.log(`                groups=${JSON.stringify(packData.counts.byGroup)}`);
    console.log(`[invalid-cases] ${iInfo.file}: cases=${iInfo.cases} bytes=${iInfo.bytes} sha256=${iInfo.sha256}`);
    console.log(`                groups=${JSON.stringify(invalidData.counts.byGroup)}`);
    console.log(`[eval-sort-cases] ${eInfo.file}: cases=${eInfo.cases} bytes=${eInfo.bytes} sha256=${eInfo.sha256}`);
    console.log(`                groups=${JSON.stringify(evalData.counts.byGroup)}`);
    console.log(`DONE total_cases=${pInfo.cases + iInfo.cases + eInfo.cases} files=3`);
    return 0;
}

if (require.main === module) {
    main().then((code) => {
        process.exitCode = code;
    }).catch((e) => {
        console.error('FATAL', e && e.stack || e);
        process.exitCode = 1;
    });
}

module.exports = { main };
