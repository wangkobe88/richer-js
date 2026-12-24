'use strict';
// M1-T2 StrategyEngine fixture 用例表（raw 输入声明；全部期望由 JS oracle 真实运行得出）。
// 产物：invalid-cases.json 与 eval-sort-cases.json 的 cases 数组来源。

const H = require('./strategy-engine-fixtures-harness.cjs');

const { PACK_DEFINITION, ENTRY_NAME } = H.DEPLOY;

const KEYS_MIN = { fa: 'minimal', preBuy: 'minimal', gmgn: 'minimal' };
const KEYS_NONE = { fa: null, preBuy: null, gmgn: null };

function clone(v) {
    return JSON.parse(JSON.stringify(v));
}

function withFields(base, set, remove) {
    const o = Object.assign({}, base);
    for (const k of remove || []) delete o[k];
    for (const k of Object.keys(set || {})) o[k] = set[k];
    return o;
}

function legBase(over, remove) {
    return withFields({
        id: 'L', name: 'leg', action: 'buy', priority: 1, condition: 'x > 1',
    }, over, remove);
}

function sellLegBase(over, remove) {
    return withFields({
        id: 'S', name: 'sell', action: 'sell', priority: 1, condition: 'x > 1',
        cards: 1, bypassDebounce: true,
    }, over, remove);
}

function makeCase(op, keySets, input, opts = {}) {
    return {
        id: opts.id,
        group: opts.group,
        op,
        keySets,
        input,
        intent: opts.intent || 'any',
        jsOnly: opts.jsOnly || false,
        jsOnlyFields: opts.jsOnlyFields || null,
        note: opts.note || null,
        assertExpect: opts.assertExpect || null,
    };
}

function loadCase(id, group, strategyConfigs, opts = {}) {
    const keySets = opts.keySets || KEYS_MIN;
    const input = {
        keySets,
        strategyConfigs: Array.isArray(strategyConfigs) ? strategyConfigs : [strategyConfigs],
    };
    if (opts.capturePartialState) input.capturePartialState = true;
    return makeCase('loadStrategies', keySets, input, Object.assign({ id, group, intent: opts.intent || 'any' }, opts.inputOpts || {}));
}

// ---------------------------------------------------------------------------
// invalid-cases：A 必填/形状，B 退役字段
// ---------------------------------------------------------------------------

function buildLoadBasics() {
    const c = [];
    c.push(loadCase('SE-LOAD-001', 'load-required', omitLeg('id'), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-002a', 'load-required', legBase({ id: '' }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-002b', 'load-required', legBase({ id: 0 }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-003a', 'load-required', omitLeg('name'), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-003b', 'load-required', legBase({ name: '' }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-004', 'load-required', omitLeg('action'), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-005a', 'load-required', legBase({ condition: '' }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-005b', 'load-required', legBase({ condition: null }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-006', 'load-required', omitLeg('priority'), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-007', 'load-required', legBase({ action: 'hold' }), { intent: 'throw', assertExpect: (e) => assertThrowMessage(e, `策略[L]的action必须是 'buy' 或 'sell'`) }));
    c.push(loadCase('SE-LOAD-008', 'load-required', [legBase({ id: 'L0' }), omitLeg('id')], {
        intent: 'throw', capturePartialState: true, jsOnly: true,
        note: 'loadStrategies 半失败保留已 push 的前 i 条（Q10/Q18：Rust 返回 Result 不暴露半状态，partialStrategyIds 为 jsOnly 观察）',
    }));
    c.push(loadCase('SE-LOAD-009', 'load-required', legBase({ condition: 'x >= ' }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-010', 'load-required', legBase({ priority: null }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-011', 'load-required', legBase({ priority: '5' }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-012a', 'load-required', legBase({ enabled: 0 }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-012b', 'load-required', legBase({ enabled: null }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-012c', 'load-required', legBase({ enabled: '' }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-012d', 'load-required', legBase({ enabled: false }), { intent: 'success' }));
    c.push(makeCase('loadStrategies', KEYS_MIN, { keySets: KEYS_MIN, strategyConfigs: [null] }, {
        id: 'SE-LOAD-013', group: 'load-required', intent: 'throw', jsOnlyFields: ['$jsThrow.message'],
        note: '元素非对象在取 config.id 时 TypeError（V8 message 非契约，只要求 TypeError 类名）',
    }));
    c.push(makeCase('loadStrategies', KEYS_MIN, { keySets: KEYS_MIN, strategyConfigs: null }, {
        id: 'SE-LOAD-014', group: 'load-required', intent: 'throw', jsOnlyFields: ['$jsThrow.message'],
        note: 'strategyConfigs=null 读 .length 抛 TypeError（V8 message 非契约）',
    }));
    return c;
}

function omitLeg(key) {
    return withFields({ id: 'L', name: 'leg', action: 'buy', priority: 1, condition: 'x > 1' }, {}, [key]);
}

function assertThrowMessage(expect, msg) {
    if (!expect || !expect.$jsThrow) throw new Error(`期望 throw，实际 ${JSON.stringify(expect)}`);
    if (expect.$jsThrow.message !== msg) throw new Error(`消息不符: 期望 ${JSON.stringify(msg)} 实际 ${JSON.stringify(expect.$jsThrow.message)}`);
}

function buildLegacyFields() {
    const c = [];
    c.push(loadCase('SE-LOAD-020', 'load-legacy', legBase({ groups: 'cycle==3' }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-021a', 'load-legacy', legBase({ groups: '   ' }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-021b', 'load-legacy', legBase({ groups: null }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-022', 'load-legacy', legBase({ groups: 0 }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-023a', 'load-legacy', legBase({ cycle: 3 }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-023b', 'load-legacy', legBase({ cycle: '' }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-023c', 'load-legacy', legBase({ cycle: false }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-024a', 'load-legacy', sellLegBase({ sellPercentage: 0.5 }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-024b', 'load-legacy', sellLegBase({ sellPercentage: 0 }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-025', 'load-legacy', legBase({ sellPercentage: 0.5 }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-026', 'load-legacy', sellLegBase({ groups: 'g', cycle: 1, sellPercentage: 0.1 }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-027a', 'load-legacy', legBase({ factorSellFilter: false }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-027b', 'load-legacy', sellLegBase({ factorSellFilter: 'x' }), { intent: 'throw' }));
    c.push(loadCase('SE-LOAD-028a', 'load-legacy', legBase({ factorSellFilter: null }), { intent: 'success' }));
    c.push(loadCase('SE-LOAD-028b', 'load-legacy', legBase(), { intent: 'success' }));
    return c;
}

// ---------------------------------------------------------------------------
// invalid-cases：C 未知因子三分集
// ---------------------------------------------------------------------------

function buildUnknownFactor() {
    const c = [];
    c.push(loadCase('SE-UNK-001', 'unknown-factor', legBase({ condition: 'holderTrendGrowth >= 55' }), {
        intent: 'throw',
        assertExpect: (e) => assertThrowMessage(e, '策略[L] condition 引用未知因子: 未知因子: holderTrendGrowth——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动'),
    }));
    c.push(loadCase('SE-UNK-002', 'unknown-factor', legBase({ condition: 'buyVolumeBnb >= 1 AND (holderTrendGrowth >= 55 OR holderTrendGrowth IS NULL)' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-003', 'unknown-factor', legBase({ preBuyCheckCondition: 'narrativeRatings == 2' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-004', 'unknown-factor', legBase({ repeatBuyCheckCondition: 'fooBar > 1' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-005', 'unknown-factor', legBase({ narrativeCallCondition: 'tokenAgeSecs < 90' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-006', 'unknown-factor', legBase({ narrativePrefetchCondition: 'nope > 1' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-007', 'unknown-factor', legBase({ narrativeTriggerCondition: 'notAFactor >= 1' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-008', 'unknown-factor', legBase({ cheatCheckCondition: 'zzFakeCheatKey >= 1' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-009', 'unknown-factor', legBase({ gmgnCheckCondition: 'bundlerRatio <= 75' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-010', 'unknown-factor', legBase({ signalGate: { recheckCondition: 'preCheatReslt == 1' } }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-011', 'unknown-factor', legBase({ preBuyCheckCondition: 'narrativeRating == 2' }), {
        keySets: { fa: 'minimal', preBuy: null, gmgn: null }, intent: 'success',
    }));
    c.push(loadCase('SE-UNK-012', 'unknown-factor', legBase({ condition: 'totallyUnknown > 1' }), {
        keySets: KEYS_NONE, intent: 'success',
    }));
    c.push(loadCase('SE-UNK-013', 'unknown-factor', legBase({ condition: 'x > 1' }), {
        keySets: { fa: 'empty', preBuy: null, gmgn: null }, intent: 'throw',
    }));
    c.push(loadCase('SE-UNK-014', 'unknown-factor', legBase({ preBuyCheckCondition: 'tokenAgeSec < 90' }), {
        keySets: { fa: 'minimal', preBuy: 'minimal', gmgn: null }, intent: 'throw',
    }));
    c.push(loadCase('SE-UNK-015', 'unknown-factor', legBase({ condition: "platform != 'flap'" }), { intent: 'success' }));
    c.push(loadCase('SE-UNK-016', 'unknown-factor', legBase({ condition: '(holderTrendGrowth >= 55 OR holderTrendGrowth IS NULL)' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-017', 'unknown-factor', legBase({
        condition: 'x > 1', narrativeTriggerCondition: 'x > 1', narrativeCallCondition: 'y > 1',
    }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-018', 'unknown-factor', legBase({
        condition: 'x > 1', narrativeTriggerCondition: 'zz > 1', narrativeCallCondition: 'y > 1',
    }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-019', 'unknown-factor', sellLegBase({ signalGate: { recheckCondition: 'preCheatReslt == 1' } }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-020', 'unknown-factor', sellLegBase({ gmgnCheckCondition: 'zzFakeGmgnKey >= 1' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-021', 'unknown-factor', legBase({ preBuyCheckCondition: 'tokenAgeSec <' }), { intent: 'throw' }));
    c.push(loadCase('SE-UNK-022', 'unknown-factor', legBase({ gmgnCheckCondition: 'gmgnRiskCovered >' }), { intent: 'throw' }));
    return c;
}

// ---------------------------------------------------------------------------
// invalid-cases：D 字段互斥 / 仅侧 / 值域
// ---------------------------------------------------------------------------

function buildRules() {
    const c = [];
    const long501 = 'x'.repeat(501);
    const long545 = Array.from({ length: 61 }, () => 'x > 1').join(' OR ');
    c.push(loadCase('SE-RULE-001', 'rule', legBase({ narrativeTriggerCondition: 'x > 1', narrativeCallCondition: 'y > 1' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-002', 'rule', legBase({ buyPhase: 'always' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-003', 'rule', sellLegBase({ buyPhase: 'first' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-004', 'rule', sellLegBase({ cheatCheckCondition: 'cheatGrade == 0' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-005', 'rule', legBase({ cheatCheckCondition: 5 }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-006', 'rule', sellLegBase({ cheatCheckCondition: 5 }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-007', 'rule', legBase({ signalGate: 'x' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-008', 'rule', legBase({ signalGate: { foo: 1 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-009a', 'rule', legBase({ signalGate: { maxTriggers: 0 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-009b', 'rule', legBase({ signalGate: { maxTriggers: 1.5 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-009c', 'rule', legBase({ signalGate: { maxTriggers: 101 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-010', 'rule', legBase({ signalGate: { cheatRecheck: 'yes' } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-011a1', 'rule', legBase({ signalGate: { recheckCondition: 5 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-011a2', 'rule', legBase({ signalGate: { recheckCondition: '  ' } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-011a3', 'rule', legBase({ signalGate: { recheckCondition: '' } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-011b', 'rule', legBase({ signalGate: { recheckCondition: long501 } }), { keySets: KEYS_NONE, intent: 'throw' }));
    c.push(loadCase('SE-RULE-011c', 'rule', legBase({ signalGate: { recheckCondition: long501 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-011d', 'rule', legBase({ signalGate: { recheckCondition: long545 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-011e1', 'rule', legBase({ signalGate: { recheckCondition: 'zz >' } }), { keySets: KEYS_NONE, intent: 'success' }));
    c.push(loadCase('SE-RULE-011e2', 'rule', legBase({ signalGate: { recheckCondition: 'zz >' } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-011f', 'rule', legBase({ signalGate: { recheckCondition: '  x > 1  ' } }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-012a', 'rule', legBase({ signalGate: { bpPassLevels: [] } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-012b', 'rule', legBase({ signalGate: { bpPassLevels: ['excellent'] } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-013', 'rule', legBase({ signalGate: { bpPassLevels: 'good' } }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-014a', 'rule', legBase({ signalGate: { triggerCooldownSec: 0 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-014b', 'rule', legBase({ signalGate: { triggerCooldownSec: -1 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-014c', 'rule', legBase({ signalGate: { triggerCooldownSec: 3601 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-014d', 'rule', legBase({ signalGate: {} }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-014e', 'rule', legBase({ signalGate: { triggerCooldownSec: 0.5 } }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-014f', 'rule', legBase({ signalGate: { triggerCooldownSec: '15' } }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-015a', 'rule', legBase({ signalGate: { fpRetry: -1 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-015b', 'rule', legBase({ signalGate: { fpRetry: 11 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-015c', 'rule', legBase({ signalGate: { fpRetry: 1.5 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-015d', 'rule', legBase({ signalGate: { fpRetry: '2' } }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-016', 'rule', sellLegBase({ signalGate: {} }), { intent: 'throw' }));
    const conflictFields = [
        ['a', 'narrativeTriggerCondition', 'x > 1'],
        ['b', 'narrativeCallCondition', 'y > 1'],
        ['c', 'narrativePrefetchCondition', 'x > 1'],
        ['d', 'preBuyCheckCondition', 'narrativeRating == 2'],
        ['e', 'repeatBuyCheckCondition', "platform != 'flap'"],
        ['f', 'gmgnCheckCondition', 'gmgnRiskCovered == 1'],
        ['g', 'cheatCheckCondition', 'cheatGrade == 0'],
    ];
    for (const [suffix, field, cond] of conflictFields) {
        c.push(loadCase(`SE-RULE-017${suffix}`, 'rule', legBase({ signalGate: {}, [field]: cond }), { intent: 'throw' }));
    }
    c.push(loadCase('SE-RULE-018', 'rule', legBase({
        signalGate: {}, narrativeCallCondition: 'y > 1', cheatCheckCondition: 'cheatGrade == 0',
    }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-019', 'rule', sellLegBase({}, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-020a', 'rule', sellLegBase({ sellDebounce: {} }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-020b', 'rule', sellLegBase({ sellDebounce: { minTicks: 8 } }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-020c', 'rule', sellLegBase({ sellDebounce: { debounceMs: 2000, minTicks: 2 } }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-020d', 'rule', sellLegBase({ sellDebounce: { debounceMs: 3500, minTicks: null, maxWaitMs: 120000 } }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-020e', 'rule', sellLegBase({ sellDebounce: { debounceMs: null, minTicks: 1, maxWaitMs: 1000 } }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-021a', 'rule', sellLegBase({ sellDebounce: { debounceMs: 0, minTicks: 0, maxWaitMs: 0 } }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-021b', 'rule', sellLegBase({ sellDebounce: { debounceMs: [], minTicks: 1, maxWaitMs: 1000 } }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-021c', 'rule', sellLegBase({ sellDebounce: { debounceMs: true, minTicks: 1, maxWaitMs: 1000 } }, ['bypassDebounce']), { intent: 'success' }));
    c.push(loadCase('SE-RULE-022', 'rule', sellLegBase({ bypassDebounce: true, sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-023', 'rule', sellLegBase({ bypassDebounce: true, sellDebounce: {} }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-024a', 'rule', sellLegBase({ bypassDebounce: false }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-024b', 'rule', sellLegBase({ bypassDebounce: 'true' }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-025a', 'rule', sellLegBase({
        sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, foo: 1 },
    }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-026a', 'rule', sellLegBase({
        sellDebounce: { minTicks: 1.5, debounceMs: 3500, maxWaitMs: 120000 },
    }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-026b', 'rule', sellLegBase({
        sellDebounce: { minTicks: 5, debounceMs: 999999, maxWaitMs: 120000 },
    }, ['bypassDebounce']), { intent: 'throw' }));
    const W = { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 };
    const sdWithType = (byType) => ({ debounceMs: 2500, minTicks: 3, maxWaitMs: 60000, byType });
    c.push(loadCase('SE-RULE-027a', 'rule', sellLegBase({ sellDebounce: sdWithType({ midcap: W }) }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-027b', 'rule', sellLegBase({ sellDebounce: sdWithType('x') }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-027c', 'rule', sellLegBase({ sellDebounce: sdWithType({ mid_cap: 8000 }) }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-027d', 'rule', sellLegBase({ sellDebounce: sdWithType({ mid_cap: { debounceMs: 8000, minTicks: 5 } }) }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-027e', 'rule', sellLegBase({ sellDebounce: sdWithType({ mid_cap: { debounceMs: 0, minTicks: 5, maxWaitMs: 60000 } }) }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-027f', 'rule', sellLegBase({ sellDebounce: sdWithType({ mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000, foo: 1 } }) }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-027g', 'rule', sellLegBase({ sellDebounce: sdWithType({ mid_cap: { debounceMs: 8000, minTicks: 1.5, maxWaitMs: 60000 } }) }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-027h', 'rule', sellLegBase({ sellDebounce: sdWithType({ mid_cap: null }) }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-028', 'rule', sellLegBase({ sellDebounce: { byType: { mid_cap: W } } }, ['bypassDebounce']), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-029a', 'rule', legBase({ sellDebounce: { minTicks: 5 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-029b', 'rule', legBase({ sellDebounce: 'minTicks=5' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-030', 'rule', legBase({ sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 } }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-031a', 'rule', legBase({ sellDebounce: {} }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-031b', 'rule', legBase({ sellDebounce: null }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-031c', 'rule', legBase(), { intent: 'success' }));
    c.push(loadCase('SE-RULE-032a', 'rule', sellLegBase({ sellKind: 'nope' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-032b', 'rule', sellLegBase({ sellKind: ' ' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-032c', 'rule', sellLegBase({ sellKind: 5 }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-033', 'rule', sellLegBase({ sellKind: 'detection' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-034', 'rule', sellLegBase({ sellKind: 'detection', passGate: 'nope' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-035', 'rule', sellLegBase({ sellKind: 'proactive', passGate: 'weak_zhuang' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-036a', 'rule', legBase({ sellKind: 'proactive' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-036b', 'rule', legBase({ sellKind: 'detection' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-036c', 'rule', legBase({ passGate: 'x' }), { intent: 'throw' }));
    c.push(loadCase('SE-RULE-037a', 'rule', legBase({ sellKind: '' }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-037b', 'rule', legBase({ passGate: '' }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-038', 'rule', sellLegBase({ bypassDebounce: true, sellDebounce: null }), { intent: 'success' }));
    c.push(loadCase('SE-RULE-039', 'rule', sellLegBase({ bypassDebounce: 1 }, ['bypassDebounce']), { intent: 'throw' }));
    return c;
}

// ---------------------------------------------------------------------------
// invalid-cases：E 归一化真值表（cards/cooldown/stalled/cumLock/lock/maxExec/desc/buyPhase）
// ---------------------------------------------------------------------------

function buildNormalizationLoadCases() {
    const c = [];
    const cardsBuy = [
        ['8', '8'], ['  8  ', '8'], ['all', null], [4, 4], ['4', 4], [2.5, null], [0, null],
        [-1, null], ['', null], [null, null], [true, null], ['0x10', 16], ['1e2', 100],
        ['1.0', 1], ['Infinity', null], ['  ', null], ['abc', null], [[], null],
    ];
    cardsBuy.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-CARDS-${String(i + 1).padStart(3, '0')}`, 'normalize-cards', legBase({ cards: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('cards', want),
        }));
    });
    const cardsSell = [[' ALL ', 'all'], ['all', 'all'], ['  8  ', 8]];
    cardsSell.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-CARDS-S${String(i + 1).padStart(3, '0')}`, 'normalize-cards', sellLegBase({ cards: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('cards', want),
        }));
    });
    const cooldown = [['600', 600], [30.5, 30.5], [0, null], [-5, null], ['0', null], ['', null], [null, null], ['abc', null], [NaN, null]];
    cooldown.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-COOLDOWN-${String(i + 1).padStart(3, '0')}`, 'normalize-cooldown', legBase({ cooldownSec: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('cooldownSec', want, { allowNaN: true }),
        }));
    });
    const stalled = [[45, 45], ['45', 45], [0, null], [-1, null], ['x', null], [null, null], [' 45 ', 45]];
    stalled.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-STALLED-${String(i + 1).padStart(3, '0')}`, 'normalize-stalled', legBase({ stalledScanAfterSec: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('stalledScanAfterSec', want),
        }));
    });
    const cumlock = [[-30, -30], ['bad-value', null], [NaN, NaN], [Infinity, Infinity], [-Infinity, -Infinity], [null, null], [0, 0]];
    cumlock.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-CUMLOCK-${String(i + 1).padStart(3, '0')}`, 'normalize-cumlock', legBase({ cumulativeLossLockPct: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('cumulativeLossLockPct', want, { allowNaN: true }),
        }));
    });
    const lock = [[true, true], [false, false], [1, true], [0, false], ['yes', true], ['', false], [null, false]];
    lock.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-LOCK-${String(i + 1).padStart(3, '0')}`, 'normalize-lock', legBase({ lockTokenAfterSell: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('lockTokenAfterSell', want),
        }));
    });
    const maxExec = [[0, null], [false, null], ['', null], [3, 3], ['2', '2'], [-1, -1], [null, null]];
    maxExec.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-MAXEXEC-${String(i + 1).padStart(3, '0')}`, 'normalize-maxExecutions', legBase({ maxExecutions: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('maxExecutions', want),
        }));
    });
    const desc = [[undefined, ''], [null, ''], [0, ''], ['d', 'd']];
    desc.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-DESC-${String(i + 1).padStart(3, '0')}`, 'normalize-description', legBase({ description: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('description', want),
        }));
    });
    const phases = [[null, null], ['', null], ['first', 'first'], ['repeat', 'repeat']];
    phases.forEach(([raw, want], i) => {
        c.push(loadCase(`SE-NORM-BUYPHASE-${String(i + 1).padStart(3, '0')}`, 'normalize-buyPhase', legBase({ buyPhase: raw }), {
            intent: 'success',
            assertExpect: expectStrategyField('buyPhase', want),
        }));
    });
    c.push(loadCase('SE-NORM-SELLKIND-OK-DETECTION', 'normalize-load-output', sellLegBase({ sellKind: 'detection', passGate: 'weak_zhuang' }), {
        intent: 'success', assertExpect: expectStrategyField('sellKind', 'detection'),
    }));
    c.push(loadCase('SE-NORM-SELLKIND-OK-PROACTIVE', 'normalize-load-output', sellLegBase({ sellKind: 'proactive' }), {
        intent: 'success', assertExpect: expectStrategyField('sellKind', 'proactive'),
    }));
    c.push(loadCase('SE-NORM-BYTYPE-ALL7', 'normalize-load-output', sellLegBase({
        sellDebounce: {
            debounceMs: 2500, minTicks: 3, maxWaitMs: 60000,
            byType: {
                market_maker_loss: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
                mega_cap: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
                ultra_cap: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
                high_cap: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
                mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 },
                low_cap: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
                normal: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
            },
        },
    }, ['bypassDebounce']), { intent: 'success' }));
    return c;
}

function expectStrategyField(field, want, opts = {}) {
    return (expect) => {
        if (!expect || !Array.isArray(expect.strategies) || expect.strategies.length !== 1) {
            throw new Error(`期望单策略输出，实际 ${JSON.stringify(expect)}`);
        }
        const got = expect.strategies[0][field];
        const norm = (v) => (typeof v === 'number' && Number.isNaN(v) ? '__NaN__'
            : (v === Infinity ? '__Inf__' : (v === -Infinity ? '__-Inf__' : v)));
        if (norm(got) !== norm(want)) throw new Error(`字段 ${field} 期望 ${JSON.stringify(want)} 实际 ${JSON.stringify(got)}`);
    };
}

// ---------------------------------------------------------------------------
// invalid-cases：F 归一化函数直接真值表（SE-NORM-PURE-*）
// ---------------------------------------------------------------------------

function buildNormalizationPureCases() {
    const c = [];
    const add = (id, op, input, opts = {}) => {
        c.push(makeCase(op, null, input, Object.assign({ id, group: opts.group || 'normalize-pure', intent: 'any' }, opts)));
    };
    const sdCases = [
        ['null', { raw: null }],
        ['undefined', { raw: undefined }],
        ['empty-obj', { raw: {} }],
        ['minTicks-only', { raw: { minTicks: 5 } }],
        ['string-coerce', { raw: { debounceMs: '3500', minTicks: '5', maxWaitMs: '120000' } }],
        ['weird-true-false-array', { raw: { debounceMs: true, minTicks: false, maxWaitMs: [] } }],
        ['unknown-key', { raw: { minTicks: 10, dummy: 1 } }],
        ['debounceMs-over', { raw: { debounceMs: 600001 } }],
        ['minTicks-float', { raw: { minTicks: 1.5 } }],
        ['maxWaitMs-NaN', { raw: { maxWaitMs: 'abc' } }],
        ['shape-string', { raw: 'x' }],
        ['shape-array', { raw: [] }],
        ['null-undefined-values', { raw: { minTicks: null, debounceMs: undefined } }],
        ['byType-empty', { raw: { byType: {} } }],
        ['byType-valid', { raw: { byType: { mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 } } } }],
        ['byType-shape', { raw: { minTicks: 5, byType: 'x' } }],
        ['byType-entry-shape', { raw: { byType: { mid_cap: 8000 } } }],
    ];
    sdCases.forEach(([suffix, input], i) => add(`SE-NORM-SD-${String(i + 1).padStart(3, '0')}-${suffix}`, 'normalizeSellDebounce', input));

    const btCases = [
        ['null', { raw: null }],
        ['undefined', { raw: undefined }],
        ['empty', { raw: {} }],
        ['all7', { raw: {
            market_maker_loss: { debounceMs: 1000, minTicks: 0, maxWaitMs: 60000 },
            mega_cap: { debounceMs: 1000, minTicks: 0, maxWaitMs: 60000 },
            ultra_cap: { debounceMs: 1000, minTicks: 0, maxWaitMs: 60000 },
            high_cap: { debounceMs: 1000, minTicks: 0, maxWaitMs: 60000 },
            mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 },
            low_cap: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
            normal: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 },
        } }],
        ['coerce', { raw: { normal: { debounceMs: true, minTicks: '0', maxWaitMs: 60000 } } }],
        ['unknown-type', { raw: { midcap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 } } }],
        ['entry-null', { raw: { mid_cap: null } }],
        ['entry-array', { raw: { mid_cap: [] } }],
        ['missing-keys', { raw: { mid_cap: { debounceMs: 8000, minTicks: 5 } } }],
        ['debounceMs-zero', { raw: { mid_cap: { debounceMs: 0, minTicks: 5, maxWaitMs: 60000 } } }],
        ['debounceMs-nonnum', { raw: { mid_cap: { debounceMs: 'x', minTicks: 5, maxWaitMs: 60000 } } }],
        ['unknown-key', { raw: { mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000, foo: 1 } } }],
        ['minTicks-float', { raw: { mid_cap: { debounceMs: 8000, minTicks: 1.5, maxWaitMs: 60000 } } }],
        ['maxWaitMs-over', { raw: { mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 600001 } } }],
        ['shape-string', { raw: 'x' }],
        ['shape-array', { raw: [] }],
    ];
    btCases.forEach(([suffix, input], i) => add(`SE-NORM-BT-${String(i + 1).padStart(3, '0')}-${suffix}`, 'normalizeSellDebounceByType', input));

    const full = { debounceMs: 1000, minTicks: 2, maxWaitMs: 5000 };
    const legCases = [
        ['null', { leg: null }],
        ['empty', { leg: {} }],
        ['bypass', { leg: { bypassDebounce: true } }],
        ['bypass-sd-null', { leg: { bypassDebounce: true, sellDebounce: null } }],
        ['bypass-sd-empty', { leg: { bypassDebounce: true, sellDebounce: {} } }],
        ['bypass-conflict', { leg: { bypassDebounce: true, sellDebounce: full } }],
        ['bypass-sd-shape-error', { leg: { bypassDebounce: true, sellDebounce: 'x' } }],
        ['window', { leg: { bypassDebounce: false, sellDebounce: full } }],
        ['window-byType', { leg: { sellDebounce: { ...full, byType: { normal: { debounceMs: 100, minTicks: 0, maxWaitMs: 1000 } } } } }],
        ['missing-two', { leg: { buyother: 1, sellDebounce: { minTicks: 1 } } }],
        ['debounceMs-zero', { leg: { sellDebounce: { debounceMs: 0, minTicks: 0, maxWaitMs: 0 } } }],
        ['debounceMs-true', { leg: { sellDebounce: { debounceMs: true, minTicks: 0, maxWaitMs: 0 } } }],
        ['debounceMs-array', { leg: { sellDebounce: { debounceMs: [], minTicks: 0, maxWaitMs: 0 } } }],
        ['bypass-string-not-true', { leg: { bypassDebounce: 'true', sellDebounce: full } }],
        ['bypass-one-not-true', { leg: { bypassDebounce: 1, sellDebounce: full } }],
        ['byType-error', { leg: { sellDebounce: { ...full, byType: { bad: { debounceMs: 1, minTicks: 1, maxWaitMs: 1 } } } } }],
    ];
    legCases.forEach(([suffix, input], i) => add(`SE-NORM-LD-${String(i + 1).padStart(3, '0')}-${suffix}`, 'normalizeSellLegDebounce', input));

    const kindCases = [
        ['buy-none', { leg: {}, action: 'buy' }],
        ['buy-empty-markers', { leg: { sellKind: '', passGate: '' }, action: 'buy' }],
        ['buy-sellKind', { leg: { sellKind: 'proactive' }, action: 'buy' }],
        ['buy-passGate', { leg: { passGate: 'weak_zhuang' }, action: 'buy' }],
        ['hold-none', { leg: {}, action: 'hold' }],
        ['hold-marker', { leg: { sellKind: 'proactive' }, action: 'hold' }],
        ['sell-none', { leg: {}, action: 'sell' }],
        ['sell-empty-kind', { leg: { sellKind: '' }, action: 'sell' }],
        ['sell-proactive', { leg: { sellKind: 'proactive' }, action: 'sell' }],
        ['sell-detection-ok', { leg: { sellKind: 'detection', passGate: 'weak_zhuang' }, action: 'sell' }],
        ['sell-detection-no-pass', { leg: { sellKind: 'detection' }, action: 'sell' }],
        ['sell-detection-unknown-pass', { leg: { sellKind: 'detection', passGate: 'nope' }, action: 'sell' }],
        ['sell-proactive-pass', { leg: { sellKind: 'proactive', passGate: 'weak_zhuang' }, action: 'sell' }],
        ['sell-illegal', { leg: { sellKind: 'nope' }, action: 'sell' }],
        ['sell-space', { leg: { sellKind: ' ' }, action: 'sell' }],
        ['sell-number', { leg: { sellKind: 5 }, action: 'sell' }],
        ['sell-null-leg', { leg: null, action: 'sell' }],
        ['buy-null-leg', { leg: null, action: 'buy' }],
    ];
    kindCases.forEach(([suffix, input], i) => add(`SE-NORM-SK-${String(i + 1).padStart(3, '0')}-${suffix}`, 'normalizeSellKind', input));

    const sgCases = [
        ['null', { raw: null }],
        ['undefined', { raw: undefined }],
        ['empty', { raw: {} }],
        ['full-valid', { raw: { maxTriggers: 5, cheatRecheck: true, recheckCondition: '  preCheatResult == 1  ', bpPassLevels: ['poor'], triggerCooldownSec: '15', fpRetry: '2' } }],
        ['recheck-501', { raw: { recheckCondition: 'x'.repeat(501) } }],
        ['recheck-empty', { raw: { recheckCondition: '' } }],
        ['recheck-blank', { raw: { recheckCondition: '  ' } }],
        ['recheck-number', { raw: { recheckCondition: 5 } }],
        ['unknown-key-first', { raw: { foo: 1, maxTriggers: 0 } }],
        ['maxTriggers-0', { raw: { maxTriggers: '0' } }],
        ['maxTriggers-float', { raw: { maxTriggers: 1.5 } }],
        ['maxTriggers-101', { raw: { maxTriggers: 101 } }],
        ['maxTriggers-10', { raw: { maxTriggers: '10' } }],
        ['cheatRecheck-number', { raw: { cheatRecheck: 1 } }],
        ['bpPassLevels-empty', { raw: { bpPassLevels: [] } }],
        ['bpPassLevels-bad', { raw: { bpPassLevels: ['good', 'excellent'] } }],
        ['bpPassLevels-scalar', { raw: { bpPassLevels: 'good' } }],
        ['bpPassLevels-dup', { raw: { bpPassLevels: ['good', 'good'] } }],
        ['bpPassLevels-obj', { raw: { bpPassLevels: { 0: 'good' } } }],
        ['triggerCooldown-0', { raw: { triggerCooldownSec: 0 } }],
        ['triggerCooldown-neg', { raw: { triggerCooldownSec: -1 } }],
        ['triggerCooldown-over', { raw: { triggerCooldownSec: 3601 } }],
        ['triggerCooldown-nonnumeric', { raw: { triggerCooldownSec: 'x' } }],
        ['triggerCooldown-0.5', { raw: { triggerCooldownSec: 0.5 } }],
        ['triggerCooldown-3600', { raw: { triggerCooldownSec: 3600 } }],
        ['fpRetry-neg', { raw: { fpRetry: -1 } }],
        ['fpRetry-over', { raw: { fpRetry: 11 } }],
        ['fpRetry-float', { raw: { fpRetry: 1.5 } }],
        ['fpRetry-nonnumeric', { raw: { fpRetry: 'x' } }],
        ['fpRetry-2', { raw: { fpRetry: '2' } }],
        ['fpRetry-0', { raw: { fpRetry: 0 } }],
        ['fpRetry-10', { raw: { fpRetry: 10 } }],
        ['shape-string', { raw: 'x' }],
        ['shape-array', { raw: [] }],
        ['shape-number', { raw: 5 }],
        ['shape-bool', { raw: true }],
    ];
    sgCases.forEach(([suffix, input], i) => add(`SE-NORM-SG-${String(i + 1).padStart(3, '0')}-${suffix}`, 'normalizeSignalGate', input));
    return c;
}

// ---------------------------------------------------------------------------
// invalid-cases：G validateLegs / validatePack / validateExperimentPointTypes / assertLegPointTypeBindings
// ---------------------------------------------------------------------------

function vlBuy(over, remove) {
    return withFields({ condition: 'tradeCount >= 8' }, over, remove);
}

function vlSell(over, remove) {
    return withFields({ condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true }, over, remove);
}

function smallPack(over = {}) {
    return withFields({
        buyLegs: [vlBuy()],
        sellLegs: [vlSell()],
    }, over, []);
}

function packOf(buyLegs, sellLegs, extra = {}) {
    return Object.assign({ buyLegs, sellLegs }, extra);
}

function buildValidateLegsAndPack() {
    const c = [];
    const vl = (id, side, legs, intent, opts = {}) => {
        c.push(makeCase('validateLegs', 'baseline', { side, legs }, Object.assign({
            id, group: opts.group || 'validate-legs', intent,
        }, opts)));
    };
    const vp = (id, definition, intent, opts = {}) => {
        c.push(makeCase('validatePack', 'baseline', { definition }, Object.assign({
            id, group: opts.group || 'validate-pack', intent,
        }, opts)));
    };
    const ept = (id, pointTypes, packDefinition, intent, opts = {}) => {
        c.push(makeCase('validateExperimentPointTypes', 'baseline', { pointTypes, packDefinition }, Object.assign({
            id, group: opts.group || 'validate-experiment-point-types', intent,
        }, opts)));
    };
    const bind = (id, buyLegs, moduleEnabled, intent, opts = {}) => {
        c.push(makeCase('assertLegPointTypeBindings', null, { buyLegs, moduleEnabled }, Object.assign({
            id, group: 'point-type-bindings', intent,
        }, opts)));
    };

    vl('SE-VL-001', 'sell', [vlSell()], 'valid');
    vl('SE-VL-002', 'hold', [vlSell()], 'invalid');
    vl('SE-VL-003a', 'buy', [], 'invalid');
    vl('SE-VL-003b', 'buy', null, 'invalid');
    vl('SE-VL-004a', 'buy', [null], 'invalid');
    vl('SE-VL-004b', 'buy', [5], 'invalid');
    vl('SE-VL-004c', 'buy', ['x'], 'invalid');
    vl('SE-VL-005', 'buy', [{}, {}], 'invalid');
    vl('SE-VL-006a', 'sell', [vlSell({}, ['cards'])], 'invalid');
    vl('SE-VL-006b', 'sell', [vlSell({ cards: 1.5 })], 'invalid');
    vl('SE-VL-006c', 'sell', [vlSell({ cards: 0 })], 'invalid');
    vl('SE-VL-006d', 'sell', [vlSell({ cards: 'all' })], 'valid');
    vl('SE-VL-006e', 'sell', [vlSell({ cards: 1 })], 'valid');
    vl('SE-VL-006f', 'sell', [vlSell({ cards: '2' })], 'invalid');
    vl('SE-VL-007', 'sell', [vlSell({ sellPercentage: 0.5 })], 'invalid');
    vl('SE-VL-008a', 'sell', [vlSell({ pointType: 'steady_trend_climb' })], 'invalid');
    vl('SE-VL-008b', 'buy', [vlBuy({ pointType: 'normal' })], 'invalid');
    vl('SE-VL-008c', 'buy', [vlBuy({ pointType: 'nope' })], 'invalid');
    vl('SE-VL-008d', 'buy', [vlBuy({ pointType: 16 })], 'invalid');
    vl('SE-VL-008e', 'buy', [vlBuy({ pointType: 'high_hold_retail' })], 'valid');
    const allNonNormal = H.PT_ROUTER.POINT_TYPES.filter((t) => t.id !== 'normal').map((t) => t.id);
    vl('SE-VL-008f', 'buy', allNonNormal.map((id, i) => vlBuy({ pointType: id, priority: i + 1 })), 'valid', {
        note: `注册表全部 ${allNonNormal.length} 个非 normal pointType id（含 active:false）在 validateLegs 均合法`,
    });
    bind('SE-VL-008g', [{ priority: 5, pointType: 'nope' }], true, 'throw');
    bind('SE-VL-008h', [{ priority: 5, pointType: 'high_hold_retail' }], false, 'throw');
    bind('SE-VL-008i', allNonNormal.map((id, i) => ({ priority: i + 1, pointType: id })), true, 'success');
    bind('SE-VL-008j', [{ pointType: 'nope' }], true, 'throw');
    bind('SE-VL-008k', null, true, 'success');
    bind('SE-VL-008l', [{ priority: 5 }], true, 'success');

    vp('SE-VL-010', Object.assign(smallPack(), { side: 1 }), 'invalid');
    vp('SE-VL-011a', { sellLegs: [vlSell()] }, 'invalid');
    vp('SE-VL-011b', { buyLegs: [], sellLegs: [vlSell()] }, 'invalid');
    vp('SE-VL-011c', { buyLegs: [vlBuy()] }, 'invalid');
    vp('SE-VL-011d', { buyLegs: [vlBuy()], sellLegs: [] }, 'invalid');
    vp('SE-VL-012a', smallPack({ stallClose: {} }), 'invalid');
    vp('SE-VL-012b', smallPack({ stallClose: 'x' }), 'invalid');
    vp('SE-VL-012c', smallPack({ gatePolicy: {} }), 'invalid');
    vp('SE-VL-013a', smallPack({ burstCooldown: {} }), 'valid');
    vp('SE-VL-013b', smallPack({ burstCooldown: 'x' }), 'invalid');
    vp('SE-VL-013c', smallPack({ burstCooldown: [] }), 'invalid');
    vp('SE-VL-013d', smallPack({ burstCooldown: { check1Sec: 15, check2Sec: 15 } }), 'invalid');
    vp('SE-VL-013e', smallPack({ burstCooldown: { check1MinAbsorbBnb: 999 } }), 'invalid');
    vp('SE-VL-013f', smallPack({ burstCooldown: { check1Sec: null } }), 'invalid');
    vp('SE-VL-013g', smallPack({ burstCooldown: { check1MinAbsorbBnb: '5' } }), 'invalid');
    vp('SE-VL-013h', smallPack({ burstCooldown: { check2ConfirmSec: 0 } }), 'invalid');
    vp('SE-VL-013i', smallPack({ burstCooldown: { check2Sec: 3601 } }), 'invalid');
    vp('SE-VL-013j', smallPack({ burstCooldown: { check2MinAbsorbBnb: -1 } }), 'invalid');
    vp('SE-VL-013k', smallPack({ burstCooldown: { check1Sec: 0, check2Sec: 0, check1MinAbsorbBnb: 101 } }), 'invalid');
    vp('SE-VL-013l', smallPack({ burstCooldown: { check1Sec: 601 } }), 'invalid');
    vp('SE-VL-013m', smallPack({ burstCooldown: { check2Sec: 1 } }), 'invalid');
    vp('SE-VL-013n', smallPack({ burstCooldown: null }), 'valid');
    vp('SE-VL-014a', smallPack({ modules: { factorCheck: 'v9' } }), 'invalid');
    vp('SE-VL-014b', smallPack({ modules: { nope: 'v1' } }), 'invalid');
    vp('SE-VL-014c', smallPack({ modules: [] }), 'invalid');
    vp('SE-VL-014d', smallPack({ modules: { factorCheck: 'v1' } }), 'valid');
    vp('SE-VL-014e', smallPack({ modules: { cheatCheck: 'v3' } }), 'invalid');
    vp('SE-VL-014f', smallPack({ modules: 'v1' }), 'invalid');
    vp('SE-VL-014g', smallPack({ modules: { factorCheck: 'v1', nope: 'v1', cheatCheck: 'v3' } }), 'invalid');
    vp('SE-VL-015a', packOf([vlBuy({ pointType: 'high_hold_retail' })], [vlSell()]), 'invalid');
    vp('SE-VL-015b', smallPack({ modules: { cheatCheck: 'v2' } }), 'valid');
    vp('SE-VL-015c', packOf([vlBuy({ pointType: 'high_hold_retail' })], [vlSell()], { modules: { pointType: null } }), 'invalid');

    // validateLegs 其他规则
    vl('SE-VL-020', 'buy', [vlBuy({ condition: 5 })], 'invalid');
    vl('SE-VL-021a', 'buy', [vlBuy({ condition: null })], 'invalid');
    vl('SE-VL-021b', 'buy', [vlBuy({ condition: '   ' })], 'invalid');
    vl('SE-VL-022', 'buy', [vlBuy({ narrativeTriggerCondition: 'tradeCount > 1', narrativeCallCondition: 'tradeCount > 2' })], 'invalid');
    vl('SE-VL-023a', 'buy', [vlBuy({ buyPhase: 'always' })], 'invalid');
    vl('SE-VL-023b', 'sell', [vlSell({ buyPhase: 'first' })], 'invalid');
    vl('SE-VL-024a', 'sell', [vlSell({}, ['bypassDebounce'])], 'invalid');
    vl('SE-VL-024b', 'buy', [vlBuy({ sellDebounce: { minTicks: 5 } })], 'invalid');
    vl('SE-VL-024c', 'buy', [vlBuy({ sellDebounce: 'x' })], 'invalid');
    vl('SE-VL-024d', 'sell', [vlSell({ bypassDebounce: true, sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 5000 } })], 'invalid');
    vl('SE-VL-024e', 'sell', [vlSell({ bypassDebounce: false, sellDebounce: { minTicks: 1, foo: 2 } }, ['bypassDebounce'])], 'invalid');
    vl('SE-VL-025a', 'buy', [vlBuy({ factorSellFilter: false })], 'invalid');
    vl('SE-VL-025b', 'sell', [vlSell({ factorSellFilter: 'x' })], 'invalid');
    vl('SE-VL-026a', 'sell', [vlSell({ sellKind: 'detection' })], 'invalid');
    vl('SE-VL-026b', 'sell', [vlSell({ sellKind: 'detection', passGate: 'nope' })], 'invalid');
    vl('SE-VL-026c', 'sell', [vlSell({ sellKind: 'proactive', passGate: 'weak_zhuang' })], 'invalid');
    vl('SE-VL-027', 'sell', [vlSell({ cheatCheckCondition: 'cheatGrade == 0' })], 'invalid');
    vl('SE-VL-028', 'sell', [vlSell({ pointType: 'high_hold_retail' })], 'invalid');
    vl('SE-VL-029a', 'buy', [vlBuy({ signalGate: 'x' })], 'invalid');
    vl('SE-VL-029b', 'sell', [vlSell({ signalGate: {} })], 'invalid');
    vl('SE-VL-029c', 'buy', [vlBuy({ signalGate: { recheckCondition: 'zzFake >= 1' } })], 'invalid');
    vl('SE-VL-029d', 'buy', [vlBuy({ signalGate: { recheckCondition: 'x >=' } })], 'invalid');
    vl('SE-VL-029e', 'buy', [vlBuy({
        signalGate: {}, cheatCheckCondition: 'cheatGrade == 0', narrativeCallCondition: 'tradeCount >= 8',
    })], 'invalid');
    vl('SE-VL-029f', 'buy', [vlBuy({
        signalGate: { recheckCondition: 'zzFake >= 1' }, narrativeCallCondition: 'tradeCount >= 8',
    })], 'invalid');
    vl('SE-VL-029g', 'sell', [vlSell({ signalGate: { recheckCondition: 'zzFake >= 1' } })], 'invalid');
    vl('SE-VL-029h', 'buy', [vlBuy({ signalGate: { recheckCondition: 'tokenAgeSec > 1' } })], 'valid');
    vl('SE-VL-030', 'buy', [vlBuy({
        condition: 'zz1 > 1',
        narrativeCallCondition: 'zz2 > 1',
        narrativePrefetchCondition: 'zz3 > 1',
        narrativeTriggerCondition: 'zz4 > 1',
        cheatCheckCondition: 'zz5 > 1',
        preBuyCheckCondition: 'zz6 > 1',
        repeatBuyCheckCondition: 'zz7 > 1',
        gmgnCheckCondition: 'zz8 > 1',
    })], 'invalid', { note: 'C84 互斥错误先收集（trigger+call 均非空），随后 CONDITION_FIELDS 全字段收集顺序：condition, narrativeCall, narrativePrefetch, narrativeTrigger, cheatCheck, preBuy, repeatBuy, gmgn' });
    vl('SE-VL-031', 'buy', [vlBuy({
        condition: 'tradeCount >',
        narrativeCallCondition: 'tradeCount >=',
        cheatCheckCondition: 'tradeCount >',
        preBuyCheckCondition: 'tradeCount >=',
        gmgnCheckCondition: 'tradeCount >',
    })], 'invalid');
    vl('SE-VL-032a', 'sell', [vlSell({
        groups: 'g', cycle: 3, preBuyCheckCondition: 'narrativeRating == 2',
    })], 'valid', { note: 'validateLegs 放行 groups/cycle 与侧错配 preBuy（引擎 loadStrategies 才拒 groups/cycle）' });
    vl('SE-VL-032b', 'buy', [vlBuy({
        sellPercentage: 0.5, groups: 'g', cycle: 1,
    })], 'valid');
    vl('SE-VL-033', 'sell', [vlSell({
        cooldownSec: 'weird', maxExecutions: -5, stalledScanAfterSec: 'x', lockTokenAfterSell: 'yes', cumulativeLossLockPct: 'bad',
    })], 'valid', { note: 'validateLegs 不校验 cooldown/maxExecutions/stalled/lockToken/cumLoss 值（Q22 保持 JS 现状）' });
    vl('SE-VL-034', 'buy', [vlBuy({ signalGate: { maxTriggers: 0 } })], 'invalid');

    // EPT
    ept('SE-EPT-001', { active: { normal: true, high_hold_retail: false } }, { modules: { pointType: 'v1' } }, 'valid');
    ept('SE-EPT-002a', { active: { normal: true } }, { modules: {} }, 'invalid');
    ept('SE-EPT-002b', { active: { normal: true } }, {}, 'invalid');
    ept('SE-EPT-002c', { active: { normal: true } }, undefined, 'invalid');
    ept('SE-EPT-002d', { active: { normal: true } }, { modules: { pointType: null } }, 'invalid');
    ept('SE-EPT-003', { active: { normal: false } }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004a', [], { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004b', { active: { normal: true }, foo: 1 }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004c', { active: { nope: false } }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004d', { active: { normal: 'true' } }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004e', { active: { normal: false } }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004f', { active: {} }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004g', { active: null }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004h', { active: [] }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004i', { active: { normal: true }, foo: 1, bar: 2 }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004j', { active: { normal: true }, cardQuota: {} }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004k', { active: { normal: true }, cardQuota: 'x' }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004l', { active: { normal: true }, cardQuota: { nope: 0.5 } }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004m', { active: { normal: true }, cardQuota: { normal: 0 } }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004n', { active: { normal: true }, cardQuota: { normal: 1.5 } }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004o', { active: { normal: true }, cardQuota: { normal: 'x' } }, { modules: { pointType: 'v1' } }, 'invalid');
    ept('SE-EPT-004p', { active: { normal: true }, cardQuota: { normal: 0.5 } }, { modules: { pointType: 'v1' } }, 'valid');
    ept('SE-EPT-005', { active: {} }, {}, 'invalid');
    ept('SE-EPT-006a', null, { modules: { pointType: 'v1' } }, 'valid');
    ept('SE-EPT-006b', undefined, { modules: { pointType: 'v1' } }, 'valid');
    ept('SE-EPT-006c', undefined, {}, 'invalid');
    ept('SE-EPT-007', { active: { normal: true } }, { modules: { pointType: 'v1', nope: 'v1' } }, 'valid');
    return c;
}

// ---------------------------------------------------------------------------
// invalid-cases：H _resolveStrategyPack（monkeypatch 纯内存桩；输出记录 harness）
// ---------------------------------------------------------------------------

const PT_SYNTH_PACK = () => ({
    buyLegs: [
        { priority: 5, condition: 'x > 1', pointType: 'high_hold_retail', cards: 4 },
        { priority: 10, condition: 'x > 1', pointType: 'market_maker_rhythm_pit', cards: 4 },
    ],
    sellLegs: [
        { id: 's', name: 'sell', action: 'sell', priority: 1, condition: 'x > 1', cards: 1, bypassDebounce: true },
    ],
    modules: { pointType: 'v1' },
});

const PLAIN_SMALL_PACK = () => ({
    buyLegs: [{ priority: 5, condition: 'x > 1', cards: 4 }],
    sellLegs: [{ id: 's', name: 'sell', action: 'sell', priority: 1, condition: 'x > 1', cards: 1, bypassDebounce: true }],
    modules: {},
});

function buildResolvePackCases() {
    const c = [];
    const add = (id, config, packRow, opts = {}) => {
        const input = {
            experimentId: opts.experimentId || 'exp-fixture',
            config,
            packReturn: hasOwnOpt(opts, 'packReturn') ? opts.packReturn : { data: packRow, error: null },
            fixedClockIso: opts.fixedClockIso || '2026-12-24T00:00:00.000Z',
            updateConfigBehavior: opts.updateConfigBehavior || 'success',
        };
        if (opts.prePopulatedState) input.prePopulatedState = true;
        c.push(makeCase('strategyPackResolve', 'baseline', input, {
            id, group: opts.group || 'resolve-strategy-pack', intent: opts.intent || 'any',
            note: opts.note || null,
        }));
    };
    const mainRow = (definition) => ({
        id: '00000000-0000-0000-0000-000000000185',
        name: ENTRY_NAME,
        version: 185,
        definition,
    });

    add('SE-PK-001', {
        strategiesConfig: { buyStrategies: [{ priority: 1, condition: 'x > 1' }] },
    }, null, { intent: 'throw', packReturn: { data: null, error: null } });
    add('SE-PK-002', { platform: 'both' }, null, {
        intent: 'success', note: '_resolveStrategyPack 正常 return（不设 _strategyDefinition）；buildStrategyConfig 抛「没有配置交易策略」',
    });
    add('SE-PK-003a', { strategyId: 'missing-id' }, null, {
        intent: 'throw', packReturn: { data: null, error: null },
    });
    add('SE-PK-003b', { strategyId: 'missing-id' }, null, {
        intent: 'throw', packReturn: { data: null, error: { message: 'boom' } },
    });
    add('SE-PK-004', { strategyId: 'p-bad' }, {
        id: 'p-bad', name: '坏包', version: 1, definition: { buyLegs: [{ condition: 'x > 1' }], sellLegs: [] },
    }, { intent: 'throw' });
    add('SE-PK-005a', { strategyId: 'p-mod' }, {
        id: 'p-mod', name: 'mod-pack', version: 1, definition: Object.assign(PLAIN_SMALL_PACK(), { modules: { factorCheck: 'v9' } }),
    }, { intent: 'throw' });
    add('SE-PK-005b', { strategyId: 'p-mod' }, {
        id: 'p-mod', name: 'mod-pack', version: 1, definition: Object.assign(PLAIN_SMALL_PACK(), { modules: { nope: 'v1' } }),
    }, { intent: 'throw' });
    add('SE-PK-005c', { strategyId: 'p-mod' }, {
        id: 'p-mod', name: 'mod-pack', version: 1, definition: Object.assign(PLAIN_SMALL_PACK(), { modules: [] }),
    }, { intent: 'throw' });

    const badDebouncePack = clone(PACK_DEFINITION);
    delete badDebouncePack.sellLegs[0].bypassDebounce;
    delete badDebouncePack.sellLegs[0].sellDebounce;
    delete badDebouncePack.sellLegs[1].bypassDebounce;
    delete badDebouncePack.sellLegs[1].sellDebounce;
    add('SE-PK-006', { strategyId: 'main-v185-t263' }, mainRow(badDebouncePack), {
        intent: 'throw', note: '主包 40 卖腿中 2 条剥离去抖配置 → T263 逐腿点名（2/40）',
    });

    add('SE-PK-007', { strategyId: 'p-t29x' }, {
        id: 'p-t29x', name: 't29x-pack', version: 1, definition: {
            buyLegs: [{ priority: 5, condition: 'x > 1', cards: 4 }],
            sellLegs: [{ id: 'bad', name: 'bad', action: 'sell', priority: 1, condition: 'x > 1', cards: 1, bypassDebounce: true, sellKind: 'detection' }],
            modules: {},
        },
    }, { intent: 'throw' });

    // pointType 激活 / 覆盖场景（合成包）
    add('SE-PK-008a', { strategyId: 'p-pt', pointTypes: { active: { high_hold_retail: true } } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'success' });
    add('SE-PK-008b', { strategyId: 'p-pt', pointTypes: { active: { high_hold_retail: true, market_maker_rhythm_pit: false } } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'success' });
    add('SE-PK-008c', { strategyId: 'p-pt', pointTypes: { active: { high_hold_retail: false, market_maker_rhythm_pit: false } } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'throw', note: '覆盖使买腿清空拒启' });
    add('SE-PK-008d', { strategyId: 'p-pt', pointTypes: { active: { nope: true } } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'throw' });
    add('SE-PK-008e', { strategyId: 'p-pt', pointTypes: { active: {} } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'throw' });
    add('SE-PK-008f', { strategyId: 'p-pt', pointTypes: { active: { normal: false } } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'throw' });
    add('SE-PK-008g', { strategyId: 'p-pt', pointTypes: { active: { high_hold_retail: true }, cardQuota: { high_hold_retail: 0.5 } } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'success' });
    add('SE-PK-008h', { strategyId: 'p-pt', pointTypes: { active: { high_hold_retail: true }, cardQuota: { high_hold_retail: 0 } } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'throw' });
    add('SE-PK-008i', { strategyId: 'p-plain', pointTypes: { active: { normal: true } } }, {
        id: 'p-plain', name: 'plain-pack', version: 1, definition: PLAIN_SMALL_PACK(),
    }, { intent: 'throw', note: 'config.pointTypes 在场但包未启用 modules.pointType' });
    add('SE-PK-008j', { strategyId: 'p-ptbad' }, {
        id: 'p-ptbad', name: 'pt-bad-bind', version: 1,
        definition: {
            buyLegs: [
                { priority: 5, condition: 'x > 1', pointType: 'nope', cards: 4 },
                { priority: 10, condition: 'x > 1', pointType: 'market_maker_rhythm_pit', cards: 4 },
            ],
            sellLegs: [{ id: 's', name: 'sell', action: 'sell', priority: 1, condition: 'x > 1', cards: 1, bypassDebounce: true }],
            modules: { pointType: 'v1' },
        },
    }, { intent: 'throw', note: 'assertLegPointTypeBindings 29 项全表消息（含 /normal）' });
    add('SE-PK-008k', { strategyId: 'p-ptnomod' }, {
        id: 'p-ptnomod', name: 'pt-nomod', version: 1,
        definition: {
            buyLegs: [{ priority: 5, condition: 'x > 1', pointType: 'high_hold_retail', cards: 4 }],
            sellLegs: [{ id: 's', name: 'sell', action: 'sell', priority: 1, condition: 'x > 1', cards: 1, bypassDebounce: true }],
            modules: {},
        },
    }, { intent: 'throw', note: '买腿绑定 pointType 但包未启用 modules.pointType' });
    const noPtPack = PLAIN_SMALL_PACK();
    noPtPack.sellLegs[0].condition = 'entryPremiseFailed == 1';
    add('SE-PK-012', { strategyId: 'p-nopt' }, {
        id: 'p-nopt', name: 'no-pt-pack', version: 1, definition: noPtPack,
    }, {
        intent: 'success',
        note: '包无 modules.pointType：premise 解析不启用（_premiseEnabled=false），_premiseFailExitActive 仍按卖腿条件计算=true；strategyResolved 无 pointTypes 键',
    });
    add('SE-PK-014', { platform: 'both' }, null, {
        intent: 'success', prePopulatedState: true,
        note: '无 strategyId 早退归零：_pointTypeActiveById/_pointTypeDisabledLegs/_premise* 等全部重置（E6）',
    });
    add('SE-PK-015', { strategyId: 'p-pt', sellPointTypes: { active: { nope: true } } }, {
        id: 'p-pt', name: 'pt-pack', version: 1, definition: PT_SYNTH_PACK(),
    }, { intent: 'throw', note: 'SPT 覆盖先于 strategyId 分支解析（脏覆盖 throw）' });

    // updateConfig 写回行为（SE-PK-010 / SE-PK-013）
    const small = () => plainRow('p-io');
    add('SE-PK-010a', { strategyId: 'p-io' }, small(), { intent: 'success', updateConfigBehavior: 'success' });
    add('SE-PK-010b', { strategyId: 'p-io' }, small(), { intent: 'success', updateConfigBehavior: 'successFalse', note: 'success:false 不更新内存 config' });
    add('SE-PK-013a', { strategyId: 'p-io' }, small(), { intent: 'success', updateConfigBehavior: 'undefined', note: 'updateConfig 返回 undefined 视为成功，更新内存' });
    add('SE-PK-013b', { strategyId: 'p-io' }, small(), { intent: 'success', updateConfigBehavior: 'null', note: '返回 null 视为成功，更新内存' });
    add('SE-PK-013c', { strategyId: 'p-io' }, small(), { intent: 'success', updateConfigBehavior: 'throw', note: 'updateConfig 抛异常：catch warn 不抛，不更新内存' });
    return c;

    function plainRow(id) {
        return { id, name: 'io-pack', version: 7, definition: PLAIN_SMALL_PACK() };
    }
    function hasOwnOpt(o, k) {
        return Object.prototype.hasOwnProperty.call(o, k);
    }
}

// ---------------------------------------------------------------------------
// eval-sort-cases：priority 排序 / evaluate / mayTrigger / evaluateCondition / stat / constructor
// ---------------------------------------------------------------------------

function engLeg(id, priority, extra = {}, base = {}) {
    const leg = Object.assign({
        id, name: id, action: 'buy', priority, condition: 'x > 1',
    }, base, extra);
    if (leg.action === 'sell' && !Object.prototype.hasOwnProperty.call(extra, 'bypassDebounce')
        && !Object.prototype.hasOwnProperty.call(extra, 'sellDebounce')) {
        leg.bypassDebounce = true;
    }
    return leg;
}

function buildPrioritySortCases() {
    const c = [];
    const add = (id, priorities, opts = {}) => {
        const strategyConfigs = priorities.map((p, i) => engLeg(`L${i}`, p));
        c.push(makeCase('loadStrategiesOrder', KEYS_MIN, {
            keySets: KEYS_MIN, strategyConfigs,
        }, Object.assign({ id, group: 'priority-sort', intent: 'success' }, opts)));
    };
    add('SE-EVAL-003a', ['abc', 1, 0, '5'], {
        assertExpect: (e) => assertOrder(e, ['L0', 'L2', 'L1', 'L3'], ['abc', 0, 1, '5']),
    });
    add('SE-EVAL-003b', ['5', 3, 'abc', 1], {
        assertExpect: (e) => assertOrder(e, ['L3', 'L1', 'L0', 'L2'], [1, 3, '5', 'abc']),
        note: 'NaN→0 键排序会得 [abc,1,3,5]，此例区分 comparator 语义（B-T2-3）',
    });
    add('SE-EVAL-003c', [3, NaN, 1], {
        assertExpect: (e) => assertOrder(e, ['L0', 'L1', 'L2'], [3, NaN, 1]),
    });
    add('SE-EVAL-003d', [null, 2, NaN, 1], {
        assertExpect: (e) => assertOrder(e, ['L0', 'L1', 'L2', 'L3'], [null, 2, NaN, 1]),
    });
    add('SE-EVAL-003e', [true, '0', 2, 'abc', -1], {
        assertExpect: (e) => assertOrder(e, ['L4', 'L1', 'L0', 'L2', 'L3'], [-1, '0', true, 2, 'abc']),
    });
    add('SE-EVAL-003f', [null, '5', true], {
        assertExpect: (e) => assertOrder(e, ['L0', 'L2', 'L1'], [null, true, '5']),
    });
    add('SE-EVAL-003g', [5, 'abc', 2, 'def', 1]);
    add('SE-EVAL-003h', ['abc', 'def', 1]);
    add('SE-EVAL-003i', ['10', 2, '1', 20]);
    add('SE-EVAL-003j', [NaN, 3, 1, 2]);
    return c;
}

function assertOrder(expect, ids, priorities) {
    if (!expect || expect.$jsThrow) throw new Error(`排序用例意外抛错: ${JSON.stringify(expect)}`);
    if (JSON.stringify(expect.order) !== JSON.stringify(ids)) {
        throw new Error(`排序 order 不符: 期望 ${JSON.stringify(ids)} 实际 ${JSON.stringify(expect.order)}`);
    }
    const encP = JSON.parse(JSON.stringify(expect.priorities));
    const expectedEnc = JSON.parse(JSON.stringify(priorities.map((p) => {
        if (typeof p === 'number' && Number.isNaN(p)) return { $jsNumber: 'NaN' };
        return p;
    })));
    if (JSON.stringify(encP) !== JSON.stringify(expectedEnc)) {
        throw new Error(`排序 priorities 不符: 期望 ${JSON.stringify(expectedEnc)} 实际 ${JSON.stringify(encP)}`);
    }
}

function evalCase(id, group, op, input, opts = {}) {
    const keySets = Object.prototype.hasOwnProperty.call(opts, 'keySets')
        ? opts.keySets
        : (input.keySets || KEYS_MIN);
    return makeCase(op, keySets, input, Object.assign({ id, group, intent: opts.intent || 'any' }, opts));
}

function buildEvaluateCases() {
    const c = [];
    const baseEval = (over = {}) => Object.assign({
        keySets: KEYS_MIN,
        factorResults: { x: 2 },
        tokenAddress: '0x0000000000000000000000000000000000000001',
        timestamp: 1000,
        tokenData: null,
        actionFilter: null,
        opts: null,
    }, over);

    c.push(evalCase('SE-EVAL-001', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('A', 1), engLeg('B', 1)],
    }), { assertExpect: expectResultId('A') }));
    c.push(evalCase('SE-EVAL-002', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('A', 2), engLeg('B', 1)],
    }), { assertExpect: expectResultId('B') }));
    c.push(evalCase('SE-EVAL-004a', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('S', 1, { action: 'sell' })],
        actionFilter: 'buy',
    }), { assertExpect: expectResultId(null) }));
    c.push(evalCase('SE-EVAL-004b', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('S', 1, { action: 'sell' })],
        actionFilter: null,
    }), { assertExpect: expectResultId('S') }));
    c.push(evalCase('SE-EVAL-004c', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('S', 1, { action: 'sell' })],
        actionFilter: '',
    }), { assertExpect: expectResultId('S') }));
    c.push(evalCase('SE-EVAL-004d', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('B', 1, { action: 'buy' }), engLeg('S', 2, { action: 'sell' })],
        actionFilter: 'buy',
    }), { assertExpect: expectResultId('B') }));
    c.push(evalCase('SE-EVAL-005a', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1), engLeg('N', 2)],
        opts: { excludeStrategyIds: new Set(['M']) },
    }), { assertExpect: expectResultId('N') }));
    c.push(evalCase('SE-EVAL-005b', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1), engLeg('N', 2)],
        opts: { excludeStrategyIds: new Set() },
    }), { assertExpect: expectResultId('M') }));
    c.push(evalCase('SE-EVAL-005c', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1), engLeg('N', 2)],
        opts: { excludeStrategyIds: new Set(['N']) },
    }), { assertExpect: expectResultId('M') }));
    c.push(evalCase('SE-EVAL-005d', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1), engLeg('N', 2)],
        opts: { excludeStrategyIds: new Set(['M', 'N']) },
    }), { assertExpect: expectResultId(null) }));
    c.push(evalCase('SE-EVAL-006a', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('D', 1, { enabled: false })],
    }), { assertExpect: expectResultId(null) }));
    c.push(evalCase('SE-EVAL-006b', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('D', 1, { enabled: false }), engLeg('E', 2)],
    }), { assertExpect: expectResultId('E') }));

    const phase = (tokenData) => baseEval({
        strategyConfigs: [
            engLeg('F', 1, { buyPhase: 'first' }),
            engLeg('R', 2, { buyPhase: 'repeat' }),
        ],
        tokenData,
    });
    c.push(evalCase('SE-EVAL-007a', 'evaluate', 'evaluate', phase({ completedPairs: [] }), { assertExpect: expectResultId('F') }));
    c.push(evalCase('SE-EVAL-007b', 'evaluate', 'evaluate', phase(null), { assertExpect: expectResultId('F') }));
    c.push(evalCase('SE-EVAL-007c', 'evaluate', 'evaluate', phase({ completedPairs: [{}] }), { assertExpect: expectResultId('R') }));
    c.push(evalCase('SE-EVAL-007d', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('F', 1, { buyPhase: 'first' })],
        tokenData: { completedPairs: [{}] },
    }), { assertExpect: expectResultId(null) }));
    c.push(evalCase('SE-EVAL-007e', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('R', 1, { buyPhase: 'repeat' })],
        tokenData: null,
    }), { assertExpect: expectResultId(null) }));
    c.push(evalCase('SE-EVAL-007f', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('F', 1, { buyPhase: 'first' })],
        tokenData: { completedPairs: 'notarray' },
    }), { assertExpect: expectResultId('F') }));

    c.push(evalCase('SE-EVAL-008a', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1, { maxExecutions: 1 })],
        tokenData: { strategyExecutions: { M: { count: 1 } } },
    }), { assertExpect: expectResultId(null) }));
    c.push(evalCase('SE-EVAL-008b', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1, { maxExecutions: 1 })],
        tokenData: { strategyExecutions: { M: { count: 0 } } },
    }), { assertExpect: expectResultId('M') }));
    c.push(evalCase('SE-EVAL-008c', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1, { maxExecutions: 1 })],
        tokenData: { strategyExecutions: { M: {} } },
    }), { assertExpect: expectResultId('M') }));
    c.push(evalCase('SE-EVAL-008d', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1, { maxExecutions: null })],
        tokenData: { strategyExecutions: { M: { count: 99 } } },
    }), { assertExpect: expectResultId('M') }));
    c.push(evalCase('SE-EVAL-008e', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('M', 1, { maxExecutions: 1 })],
        tokenData: {},
    }), { assertExpect: expectResultId('M') }));

    const cd = (timestamp, tokenData) => baseEval({
        strategyConfigs: [engLeg('C', 1, { cooldownSec: 600 })],
        tokenData,
        timestamp,
    });
    c.push(evalCase('SE-EVAL-009a', 'evaluate', 'evaluate', cd(599000, { strategyExecutions: { C: { lastExecuted: 0 } } }), { assertExpect: expectResultId(null) }));
    c.push(evalCase('SE-EVAL-009b', 'evaluate', 'evaluate', cd(600000, { strategyExecutions: { C: { lastExecuted: 0 } } }), { assertExpect: expectResultId('C') }));
    c.push(evalCase('SE-EVAL-009c', 'evaluate', 'evaluate', cd(1, { strategyExecutions: { C: { lastExecuted: null } } }), { assertExpect: expectResultId('C') }));
    c.push(evalCase('SE-EVAL-009d', 'evaluate', 'evaluate', cd(599999, { strategyExecutions: { C: { lastExecuted: 0 } } }), { assertExpect: expectResultId(null) }));
    c.push(evalCase('SE-EVAL-009e', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('C', 1, { cooldownSec: 600 })],
        tokenData: { strategyExecutions: { C: { lastExecuted: 0 } } },
        timestamp: -1,
    }), { assertExpect: expectResultId(null), note: '时钟回拨差为负仍 < cooldown → 冷却中' }));

    c.push(evalCase('SE-EVAL-010a', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('X', 1)],
        factorResults: null,
    }), { intent: 'throw', jsOnlyFields: ['$jsThrow.message'], note: 'evaluate 无 catch，factorResults=null 抛 TypeError（Q15：Rust 只要求 TypeError 类名）' }));
    c.push(evalCase('SE-EVAL-010b', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('X', 1)],
        factorResults: undefined,
    }), { intent: 'throw', jsOnlyFields: ['$jsThrow.message'], note: 'factorResults=undefined 同样 TypeError' }));
    c.push(evalCase('SE-EVAL-010c', 'evaluate', 'evaluate', baseEval({
        strategyConfigs: [engLeg('X', 1)],
        factorResults: { x: 0 },
    }), { assertExpect: expectResultId(null) }));

    // mayTrigger
    const mayBase = (over = {}) => Object.assign({
        keySets: KEYS_MIN,
        factorResults: { tokenAgeSec: 5 },
        tokenAddress: '0x0000000000000000000000000000000000000001',
        timestamp: 1000,
        tokenData: null,
        actionFilter: null,
        opts: null,
        knownKeys: new Set(['tokenAgeSec']),
    }, over);
    const mayLegs = () => [
        engLeg('s1', 1, { condition: 'buyVolumeBnb >= 1' }),
        engLeg('s2', 2, { condition: 'tokenAgeSec >= 15' }),
    ];
    c.push(evalCase('SE-MAY-001a', 'mayTrigger', 'mayTrigger', mayBase({ strategyConfigs: mayLegs() }), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-001b', 'mayTrigger', 'mayTrigger', mayBase({
        strategyConfigs: mayLegs(), opts: { excludeStrategyIds: new Set(['s1']) },
    }), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-001c', 'mayTrigger', 'mayTrigger', mayBase({
        strategyConfigs: mayLegs(), opts: { excludeStrategyIds: new Set(['s2']) },
    }), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-002a', 'mayTrigger', 'mayTrigger', {
        keySets: KEYS_MIN,
        strategyConfigs: [engLeg('s1', 1)],
        factorResults: { x: 2 },
        tokenAddress: '0x01', timestamp: 1, tokenData: null, actionFilter: null, opts: null,
        knownKeys: {},
    }, { assertExpect: expectBool(true), jsOnly: true, note: 'knownKeys 非 Set → evaluateTri 抛 TypeError，mayTrigger catch → true（安全侧；Rust 强类型 API 无法表达非 Set，仅作 JS 行为记录）' }));
    c.push(evalCase('SE-MAY-002b', 'mayTrigger', 'mayTrigger', {
        keySets: KEYS_MIN,
        strategyConfigs: [engLeg('s1', 1)],
        factorResults: { x: 2 },
        tokenAddress: '0x01', timestamp: 1, tokenData: null, actionFilter: null, opts: null,
        knownKeys: 5,
    }, { assertExpect: expectBool(true), jsOnly: true, note: 'knownKeys=5 非 Set → catch → true（jsOnly）' }));
    const mayTri = (cond, factors, known) => ({
        keySets: KEYS_MIN,
        strategyConfigs: [engLeg('s1', 1, { condition: cond })],
        factorResults: factors,
        tokenAddress: '0x01', timestamp: 1, tokenData: null, actionFilter: null, opts: null,
        knownKeys: known,
    });
    c.push(evalCase('SE-MAY-003a', 'mayTrigger', 'mayTrigger', mayTri('x > 1', { x: 2 }, null), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-003b', 'mayTrigger', 'mayTrigger', mayTri('x > 1', { x: 2 }, new Set()), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-003c', 'mayTrigger', 'mayTrigger', mayTri('1 > 2', {}, null), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-003d', 'mayTrigger', 'mayTrigger', mayTri('1 > 2', {}, new Set()), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-003e', 'mayTrigger', 'mayTrigger', mayTri('x > 1 AND 1 > 2', { x: 2 }, new Set()), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-003f', 'mayTrigger', 'mayTrigger', mayTri('x > 1 AND y > 1', { x: 0, y: 0 }, new Set(['x', 'y'])), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-003g', 'mayTrigger', 'mayTrigger', mayTri('x > 1 AND y > 1', { x: 2, y: 0 }, new Set(['x'])), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-003h', 'mayTrigger', 'mayTrigger', mayTri('x > 1 OR y > 1', { x: 0, y: 0 }, new Set(['x'])), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-003i', 'mayTrigger', 'mayTrigger', mayTri('x > 1', { x: 0 }, new Set(['x'])), { assertExpect: expectBool(false) }));
    const mayElig = (configs, over = {}) => Object.assign({
        keySets: KEYS_MIN,
        strategyConfigs: configs,
        factorResults: { x: 2 },
        tokenAddress: '0x01', timestamp: 1000, tokenData: null, actionFilter: null, opts: null,
        knownKeys: null,
    }, over);
    c.push(evalCase('SE-MAY-004a', 'mayTrigger', 'mayTrigger', mayElig([engLeg('S', 1, { action: 'sell', condition: '1 == 1' })], { actionFilter: 'buy' }), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-004b', 'mayTrigger', 'mayTrigger', mayElig([engLeg('S', 1, { action: 'sell', condition: '1 == 1' })], { actionFilter: null }), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-004c', 'mayTrigger', 'mayTrigger', mayElig([engLeg('R', 1, { buyPhase: 'repeat' })], { tokenData: null }), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-004d', 'mayTrigger', 'mayTrigger', mayElig([engLeg('R', 1, { buyPhase: 'repeat' })], { tokenData: { completedPairs: [{}] } }), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-004e', 'mayTrigger', 'mayTrigger', mayElig([engLeg('M', 1, { maxExecutions: 1 })], { tokenData: { strategyExecutions: { M: { count: 1 } } } }), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-004f', 'mayTrigger', 'mayTrigger', mayElig([engLeg('M', 1, { maxExecutions: 1 })], { tokenData: { strategyExecutions: { M: { count: 0 } } } }), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-004g', 'mayTrigger', 'mayTrigger', mayElig([engLeg('C', 1, { cooldownSec: 10 })], { tokenData: { strategyExecutions: { C: { lastExecuted: 0 } } }, timestamp: 1000 }), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-004h', 'mayTrigger', 'mayTrigger', mayElig([engLeg('C', 1, { cooldownSec: 10 })], { tokenData: { strategyExecutions: { C: { lastExecuted: 0 } } }, timestamp: 20000 }), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-004i', 'mayTrigger', 'mayTrigger', mayElig([engLeg('C', 1, { cooldownSec: 10 })], { tokenData: { strategyExecutions: { C: { lastExecuted: 0 } } }, timestamp: 10000 }), { assertExpect: expectBool(true) }));
    c.push(evalCase('SE-MAY-004j', 'mayTrigger', 'mayTrigger', mayElig([engLeg('D', 1, { enabled: false })], {}), { assertExpect: expectBool(false) }));
    c.push(evalCase('SE-MAY-004k', 'mayTrigger', 'mayTrigger', mayElig([], {}), { assertExpect: expectBool(false), note: '空策略列表 → false' }));

    // evaluateCondition
    const ec = (id, condition, factorResults, opts = {}) => c.push(evalCase(id, 'evaluateCondition', 'evaluateCondition', { condition, factorResults }, Object.assign({
        keySets: null, intent: 'success',
    }, opts)));
    ec('SE-EVAL-011a', 'nope > 1', {}, { assertExpect: expectBool(false) });
    ec('SE-EVAL-011b', 'a >= &&&', {}, { assertExpect: expectBool(false), note: '语法错 → false + console.warn（warns 记录在 case.consoleWarns，不参与 expect 对拍）' });
    ec('SE-EVAL-011c', 'x > 1', null, { assertExpect: expectBool(false), note: 'evaluateCondition catch → false（与 evaluate 抛错方向相反）' });
    ec('SE-EVAL-011d', null, {}, { assertExpect: expectBool(false) });
    ec('SE-EVAL-011e', 123, {}, { assertExpect: expectBool(false) });
    ec('SE-EVAL-012a', inAst('x > 1'), { x: 2 }, { assertExpect: expectBool(true), note: 'evaluateCondition 传 AST（ConditionEvaluator.parseCondition 产物）' });
    ec('SE-EVAL-012b', inAst('x > 1'), { x: 0 }, { assertExpect: expectBool(false) });
    ec('SE-EVAL-012c', 'x IS NULL', { x: null }, { assertExpect: expectBool(true) });
    ec('SE-EVAL-012d', 'x IS NULL', {}, { assertExpect: expectBool(true) });
    ec('SE-EVAL-012e', "platform == 'flap'", { platform: 'flap' }, { assertExpect: expectBool(true) });
    return c;
}

function inAst(condition) {
    const ce = new H.ConditionEvaluator();
    return ce.parseCondition(condition);
}

function expectResultId(id) {
    return (expect) => {
        if (expect && expect.$jsThrow) throw new Error(`evaluate 意外抛错: ${JSON.stringify(expect)}`);
        const got = expect === null ? null : expect.id;
        if (got !== id) throw new Error(`evaluate 返回不符: 期望 ${JSON.stringify(id)} 实际 ${JSON.stringify(got)}`);
    };
}

function expectBool(want) {
    return (expect) => {
        if (expect !== want) throw new Error(`布尔值不符: 期望 ${JSON.stringify(want)} 实际 ${JSON.stringify(expect)}`);
    };
}

function buildStatAndConstructorCases() {
    const c = [];
    const statConfigs = () => [
        engLeg('p1', 1, { name: 'N1' }),
        engLeg('p2', 2, { name: 'N2', action: 'sell', condition: 'y > 1' }),
    ];
    const stat = (id, input, opts = {}) => c.push(makeCase('statMethods', KEYS_MIN, Object.assign({
        keySets: KEYS_MIN, strategyConfigs: statConfigs(), probeId: 'p1', setEnabledValue: false,
    }, input), Object.assign({ id, group: 'stat-methods', intent: 'success' }, opts)));
    stat('SE-STAT-001', {});
    stat('SE-STAT-001b', { probeId: 'no-such-id' });
    stat('SE-STAT-002', {
        strategyConfigs: [
            engLeg('dup', 1, { name: 'First' }),
            engLeg('dup', 2, { name: 'Second' }),
        ],
        probeId: 'dup',
    }, { assertExpect: (e) => {
        if (!Array.isArray(e.getAllStrategiesStatus) || e.getAllStrategiesStatus.length !== 2) throw new Error('重复 id getAllStrategiesStatus 长度应为 2');
        if (e.getAllStrategiesStatus[0].name !== 'First' || e.getAllStrategiesStatus[1].name !== 'First') {
            throw new Error(`重复 id 两条均返回首个匹配状态（L848-852）：${JSON.stringify(e.getAllStrategiesStatus)}`);
        }
    } });
    stat('SE-STAT-003', { setEnabledValue: 'false' }, {
        assertExpect: (e) => {
            if (e.strategyEnabledAfterSet !== 'false') throw new Error(`setStrategyEnabled 不做布尔归一，期望 'false' 实际 ${JSON.stringify(e.strategyEnabledAfterSet)}`);
        },
    });
    stat('SE-STAT-004', {
        strategyConfigs: statConfigs().map((l, i) => (i === 0 ? Object.assign({}, l, { enabled: false }) : l)),
    });

    const ctor = (id, input, opts = {}) => c.push(makeCase('constructorStrategies', null, input, Object.assign({
        id, group: 'constructor', intent: 'any',
    }, opts)));
    ctor('SE-CONSTRUCT-001', {
        strategies: [{ id: 'C1', name: 'c', action: 'buy', priority: 1, condition: 'totallyUnknown > 1' }],
    }, { intent: 'success', note: 'new StrategyEngine({strategies}) 只传 1 参 → 三键集全 null，跳过未知因子校验' });
    ctor('SE-CONSTRUCT-002', {
        strategies: [{ name: 'c', action: 'buy', priority: 1, condition: 'x > 1' }],
    }, { intent: 'throw' });
    ctor('SE-CONSTRUCT-003', {}, { intent: 'success' });
    ctor('SE-CONSTRUCT-004', {
        strategies: {
            buyStrategies: [{ priority: 1, condition: 'x > 1' }],
            sellStrategies: [{ priority: 1, condition: 'y > 1' }],
        },
    }, { intent: 'success', note: '引擎组装层实际调用 new StrategyEngine({strategies: {buyStrategies, sellStrategies}}) → loadStrategies 收到非数组对象，length=undefined → 0 条；随后显式 loadStrategies 覆盖（src 现状）' });
    return c;
}

function buildInvalidCases() {
    return [
        ...buildLoadBasics(),
        ...buildLegacyFields(),
        ...buildUnknownFactor(),
        ...buildRules(),
        ...buildNormalizationLoadCases(),
        ...buildNormalizationPureCases(),
        ...buildValidateLegsAndPack(),
        ...buildResolvePackCases(),
    ];
}

function buildEvalSortCases() {
    return [
        ...buildPrioritySortCases(),
        ...buildEvaluateCases(),
        ...buildStatAndConstructorCases(),
    ];
}

module.exports = {
    buildInvalidCases,
    buildEvalSortCases,
    PT_SYNTH_PACK,
    PLAIN_SMALL_PACK,
};
