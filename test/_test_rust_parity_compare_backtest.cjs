#!/usr/bin/env node
// scripts/rust-parity/compare.cjs --module backtest 零 DB 零网络单测。
// 覆盖：非浮点逐位 / 浮点边界 / 缺失≠null / 键序无关+数组顺序敏感 / 行匹配键对齐 /
// 门层三元组与拒绝码 / 信号-成交引用关系 / 逐票对账 / stats / 忽略规则 / tamper 反证 / CLI。
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
    compareBacktest,
    formatSummary,
    VOLATILE_IGNORE_PATTERNS,
    DEFAULT_MATCH_KEYS,
    getAtPath,
    patternToRegex,
    _internal,
} = require(path.join(__dirname, '..', 'scripts', 'rust-parity', 'compare-backtest.cjs'));
const { compareJson } = require(path.join(__dirname, '..', 'scripts', 'rust-parity', 'compare.cjs'));
process.exitCode = 1;

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function reverseKeys(v) {
    if (Array.isArray(v)) return v.map(reverseKeys);
    if (v && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).reverse()) out[k] = reverseKeys(v[k]);
        return out;
    }
    return v;
}

function makeBase() {
    const mkSignal = (id, type, action, strategyId, createdAt, extraMeta = {}) => ({
        id,
        experiment_id: 'exp-bt-test',
        token_address: '0xaaa',
        token_symbol: 'A',
        chain: 'bsc',
        signal_type: type,
        action,
        confidence: 80,
        reason: strategyId,
        metadata: {
            price: 0.0001,
            strategyId,
            strategyName: strategyId,
            trendFactors: { actTotalBnb: 2.5, currentVsLaunchPct: 105 },
            signalGate: {
                legId: strategyId, triggerNo: 1, maxTriggers: 1,
                cheatRecheck: false, recheckCondition: null, bpPassLevels: ['good', 'neutral'],
            },
            pointType: { type: 'market_maker_regular_pit', version: 'PT333', snapshot: { actTotalBnb: 2.5 } },
            factorCheck: { pass: true, reason: null, activated: ['confirm_age_stale'], computed: {} },
            actFrontGate: { pass: true, stage: 'mid_full' },
            cheatCheck: { pass: true, grade: 'healthy', code: null },
            buyPoint: { pass: true, bucket: 'neutral', level: 'neutral' },
            gateLayer: {
                pass: true,
                pointType: 'market_maker_regular_pit',
                gates: [
                    { gate: 'factorCheck', hit: true, activated: true, blocked: false, reason: null },
                    { gate: 'actFrontGate', hit: true, activated: true, blocked: false, reason: null },
                    { gate: 'cheatCheck', hit: true, activated: true, blocked: false, reason: null },
                    { gate: 'buyPoint', hit: true, activated: true, blocked: false, reason: null },
                ],
            },
            execution_status: 'executed',
            ...extraMeta,
        },
        gmgn_security_raw_data: null,
        gmgn_token_info_raw_data: null,
        executed: true,
        created_at: createdAt,
    });
    const mkTrade = (id, signalId, direction, createdAt, extra = {}) => ({
        id,
        experiment_id: 'exp-bt-test',
        signal_id: signalId,
        token_address: '0xaaa',
        token_symbol: 'A',
        token_id: null,
        chain: 'bsc',
        trade_direction: direction,
        trade_status: 'success',
        input_currency: direction === 'buy' ? 'BNB' : 'A',
        output_currency: direction === 'buy' ? 'A' : 'BNB',
        input_amount: direction === 'buy' ? '0.1' : '1000',
        output_amount: direction === 'buy' ? '1000' : '0.125',
        unit_price: direction === 'buy' ? '0.0001' : '0.000125',
        success: true,
        is_virtual_trade: true,
        created_at: createdAt,
        executed_at: createdAt,
        metadata: { signalId, loopCount: direction === 'buy' ? 1 : 2, timestamp: createdAt, ...extra },
    });
    return {
        signals: [
            mkSignal('sig-1', 'BUY', 'buy', 'buy_1', '2023-11-14T22:13:20.500Z'),
            mkSignal('sig-2', 'SELL', 'sell', 'sell_1', '2023-11-14T22:14:20.500Z', {
                buyPrice: 0.0001,
                profitPercent: 25,
                holdDuration: 60,
                sellPointType: { type: 'normal', version: 'SPT8', snapshot: { marketCap: 1500000 } },
                sellGateLayer: {
                    pass: true,
                    pointType: 'normal',
                    gates: [
                        { gate: 'famous_hold', hit: false, activated: true, blocked: false },
                        { gate: 'smart_hold', hit: false, activated: true, blocked: false },
                        { gate: 'machine_hold', hit: false, activated: true, blocked: false },
                        { gate: 'recovery_hold', hit: false, activated: true, blocked: false },
                    ],
                },
                sellDebounce: {
                    mode: 'window', debounceMs: 1500, minTicks: 3, maxWaitMs: 60000, waitMs: 1500, ticks: 3,
                },
            }),
        ],
        trades: [
            mkTrade('trd-1', 'sig-1', 'buy', '2023-11-14T22:13:20.500Z'),
            mkTrade('trd-2', 'sig-2', 'sell', '2023-11-14T22:14:20.500Z', {
                buyPrice: 0.0001, profitPercent: 25, holdDuration: 60, sellPercentage: 1,
            }),
        ],
        perToken: [
            { tokenAddress: '0xaaa', returnRate: 25, totalSpent: 0.1, totalReceived: 0.125, remainingCost: 0 },
        ],
        experimentStats: {
            tokenCount: 1, profitCount: 1, lossCount: 0, winRate: 100, totalReturn: 25,
            bnbChange: 0.025, totalSpent: 0.1, totalReceived: 0.125,
            calculatedAt: '2026-12-24T08:37:40.316Z',
        },
        metrics: {
            totalTrades: 2, successfulTrades: 2, failedTrades: 0, totalSignals: 2,
            executedSignals: 2, processedDataPoints: 12, debounceFired: 2, debounceSuppressed: 0,
        },
        counters: { dustTicksSkipped: 0, faPruned: 0, preFilterSkipped: 1 },
    };
}

function diffAt(res, p, reason) {
    return res.diffs.find((d) => d.path === p && (reason === undefined || d.reason === reason));
}
function remapIds(doc, prefix) {
    const map = new Map();
    doc.signals.forEach((s, i) => {
        const next = `${prefix}-sig-${i}`;
        map.set(s.id, next);
        s.id = next;
    });
    doc.trades.forEach((t, i) => {
        t.id = `${prefix}-trd-${i}`;
        if (map.has(t.signal_id)) t.signal_id = map.get(t.signal_id);
        if (t.metadata && map.has(t.metadata.signalId)) t.metadata.signalId = map.get(t.metadata.signalId);
    });
}

const checks = [];
function step(name, fn) { fn(); checks.push(name); }

// ───────────────────────── 1. 相同输入 / 键序无关 / 门层三元组 ─────────────────────────

step('identical_pass_and_object_key_order', () => {
    const base = makeBase();
    assert.strictEqual(compareBacktest(base, base).equal, true);
    const r = compareBacktest(base, reverseKeys(clone(base)));
    assert.strictEqual(r.equal, true, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(r.diffCount, 0);
    assert.strictEqual(r.module, 'backtest');
    assert.strictEqual(r.sections.rows.signals.matched, 2);
    assert.strictEqual(r.sections.rows.trades.matched, 2);
    assert.strictEqual(r.sections.rows.perToken.matched, 1);
    // document defaults are exported for docs/tests
    assert.ok(DEFAULT_MATCH_KEYS.signals[0].includes('metadata.strategyId'));
    assert.ok(VOLATILE_IGNORE_PATTERNS.includes('$.signals[*].id'));
});

step('non_float_diffs_locate_path_and_row_index', () => {
    const js = makeBase();
    const rust = clone(js);
    rust.signals[0].metadata.gateLayer.gates[1].blocked = true; // 门层三元组 bool
    rust.signals[0].metadata.cheatCheck.code = 'cheat_wash_pair'; // null vs string
    rust.signals[0].reason = 'changed_reason'; // string
    rust.signals[0].executed = false; // bool
    rust.metrics.totalSignals = 3; // int count
    rust.experimentStats.calculatedAt = '2026-12-24T08:37:41.000Z'; // string wall clock (strict by default)
    const r = compareBacktest(js, rust);
    assert.strictEqual(r.equal, false);
    const gate = diffAt(r, '$.signals[js#0/rust#0].metadata.gateLayer.gates[1].blocked', 'value-diff');
    assert.ok(gate, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(gate.section, 'signals');
    assert.strictEqual(gate.jsIndex, 0);
    assert.strictEqual(gate.rustIndex, 0);
    assert.strictEqual(gate.js, 'false');
    assert.strictEqual(gate.rust, 'true');
    assert.ok(diffAt(r, '$.signals[js#0/rust#0].metadata.cheatCheck.code', 'type-mismatch'));
    assert.ok(diffAt(r, '$.signals[js#0/rust#0].reason', 'value-diff'));
    assert.ok(diffAt(r, '$.signals[js#0/rust#0].executed', 'value-diff'));
    assert.ok(diffAt(r, '$.metrics.totalSignals', 'number-diff'));
    assert.ok(diffAt(r, '$.experimentStats.calculatedAt', 'value-diff'));
});

step('array_order_sensitive_metadata_segments', () => {
    const js = makeBase();
    const rust = clone(js);
    rust.signals[0].metadata.signalGate.bpPassLevels = ['neutral', 'good'];
    rust.signals[0].metadata.gateLayer.gates = [
        rust.signals[0].metadata.gateLayer.gates[1],
        rust.signals[0].metadata.gateLayer.gates[0],
        rust.signals[0].metadata.gateLayer.gates[2],
        rust.signals[0].metadata.gateLayer.gates[3],
    ];
    const r = compareBacktest(js, rust, { maxDiffs: 50 });
    assert.ok(diffAt(r, '$.signals[js#0/rust#0].metadata.signalGate.bpPassLevels[0]', 'value-diff'));
    assert.ok(diffAt(r, '$.signals[js#0/rust#0].metadata.gateLayer.gates[0].gate', 'value-diff'));
    // array length mismatch is reported at array path
    const r2 = compareBacktest(js, (() => {
        const x = clone(js);
        x.signals[0].metadata.signalGate.bpPassLevels.push('poor');
        return x;
    })());
    assert.ok(diffAt(r2, '$.signals[js#0/rust#0].metadata.signalGate.bpPassLevels', 'array-length'));
});

// ───────────────────────── 2. 浮点边界 / 计数精确 ─────────────────────────

step('float_boundaries_and_integer_exact', () => {
    const js = makeBase();
    // abs tolerance at scale 1: 0 vs 5e-10 passes, 0 vs 2e-9 fails
    let rust = clone(js);
    rust.perToken[0].remainingCost = 5e-10;
    assert.strictEqual(compareBacktest(js, rust).equal, true);
    rust = clone(js);
    rust.perToken[0].remainingCost = 2e-9;
    let r = compareBacktest(js, rust);
    assert.ok(diffAt(r, '$.perToken[js#0/rust#0].remainingCost', 'number-diff'), JSON.stringify(r.diffs, null, 2));
    // rel tolerance: 1e9 vs 1e9+0.5 passes (rel 1e-9 * 1e9 = 1), 1e9+5 fails
    rust = clone(js);
    rust.experimentStats.totalSpent = 1e9;
    let js2 = clone(js);
    js2.experimentStats.totalSpent = 1e9;
    rust.experimentStats.totalSpent = 1e9 + 0.5;
    assert.strictEqual(compareBacktest(js2, rust).equal, true);
    rust.experimentStats.totalSpent = 1e9 + 5;
    r = compareBacktest(js2, rust);
    assert.ok(diffAt(r, '$.experimentStats.totalSpent', 'number-diff'));
    // configurable tolerance: absTol=0 relTol=0 rejects 5e-10; absTol=1e-6 accepts
    rust = clone(js);
    rust.perToken[0].remainingCost = 5e-10;
    assert.strictEqual(compareBacktest(js, rust, { absTol: 0, relTol: 0 }).equal, false);
    assert.strictEqual(compareBacktest(js, rust, { absTol: 1e-6, relTol: 0 }).equal, true);
    // integers exact (no tolerance), counts exact
    rust = clone(js);
    rust.metrics.totalTrades = 3;
    assert.ok(diffAt(compareBacktest(js, rust), '$.metrics.totalTrades', 'number-diff'));
    rust = clone(js);
    rust.experimentStats.tokenCount = 2;
    assert.ok(diffAt(compareBacktest(js, rust), '$.experimentStats.tokenCount', 'number-diff'));
    // counts in perToken / stats: 0 vs 1e-10 is NOT a safe-int match but passes as float;
    // verify explicit int 0 vs 1 fails exactly.
    rust = clone(js);
    rust.counters.faPruned = 1;
    assert.ok(diffAt(compareBacktest(js, rust), '$.counters.faPruned', 'number-diff'));
    // -0 == 0
    rust = clone(js);
    rust.perToken[0].remainingCost = -0;
    assert.strictEqual(compareBacktest(js, rust).equal, true);
});

// ───────────────────────── 3. 缺失 ≠ null ─────────────────────────

step('missing_vs_null_distinct', () => {
    const js = makeBase();
    const rust = clone(js);
    rust.signals[0].metadata.pointType.note = null; // extra explicit null
    delete rust.perToken[0].remainingCost; // missing in rust
    const r = compareBacktest(js, rust);
    const extraNull = diffAt(r, '$.signals[js#0/rust#0].metadata.pointType.note', 'extra-in-rust');
    assert.ok(extraNull, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(extraNull.js, '<missing>');
    assert.strictEqual(extraNull.rust, 'null');
    const missingField = diffAt(r, '$.perToken[js#0/rust#0].remainingCost', 'missing-in-rust');
    assert.ok(missingField);
    assert.strictEqual(missingField.js, '0');
    assert.strictEqual(missingField.rust, '<missing>');
    // explicit null in js vs present value in rust is type-mismatch, not missing
    const jsNull = makeBase();
    jsNull.signals[0].metadata.pointType.note = null;
    const rustVal = makeBase();
    rustVal.signals[0].metadata.pointType.note = 'x';
    assert.ok(diffAt(compareBacktest(jsNull, rustVal), '$.signals[js#0/rust#0].metadata.pointType.note', 'type-mismatch'));
    // row key: missing vs null must not collapse into the same key
    const a = makeBase();
    delete a.signals[0].created_at;
    const b = makeBase();
    b.signals[0].created_at = null;
    const rk = compareBacktest(a, b);
    assert.ok(rk.diffs.some((d) => d.reason === 'missing-row-in-rust' && d.section === 'signals'));
    assert.ok(rk.diffs.some((d) => d.reason === 'extra-row-in-rust' && d.section === 'signals'));
    assert.ok(!rk.diffs.some((d) => d.path.includes('signals[js#0/rust#0]')));
    // top-level section missing vs null
    const c = makeBase();
    const d = clone(c);
    d.counters = null;
    assert.ok(diffAt(compareBacktest(c, d), '$.counters', 'type-mismatch'));
    delete d.counters;
    assert.ok(diffAt(compareBacktest(c, d), '$.counters', 'missing-in-rust'));
});

// ───────────────────────── 4. 信号/交易行匹配键与顺序 ─────────────────────────

step('row_match_keys_align_reordered_rows', () => {
    const js = makeBase();
    const rust = clone(js);
    rust.signals.reverse();
    rust.trades.reverse();
    // default: row order is sensitive
    let r = compareBacktest(js, rust);
    assert.strictEqual(r.equal, false);
    const orderSig = r.diffs.find((d) => d.path === '$.signals' && d.reason === 'row-order-diff');
    const orderTrd = r.diffs.find((d) => d.path === '$.trades' && d.reason === 'row-order-diff');
    assert.ok(orderSig, JSON.stringify(r.diffs, null, 2));
    assert.ok(orderTrd, JSON.stringify(r.diffs, null, 2));
    // no field diffs once matched by key
    assert.ok(!r.diffs.some((d) => d.path.includes('[js#')));
    // opt out of order check: rows align by stable key
    r = compareBacktest(js, rust, { requireRowOrder: false });
    assert.strictEqual(r.equal, true, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(r.sections.rows.signals.matched, 2);
    assert.strictEqual(r.sections.rows.trades.matched, 2);
    // a field diff in a reordered row still locates BOTH indices correctly
    rust.signals[0].metadata.cheatCheck.pass = false; // rust index 0 == js index 1 (SELL)
    r = compareBacktest(js, rust, { requireRowOrder: false });
    const fd = diffAt(r, '$.signals[js#1/rust#0].metadata.cheatCheck.pass', 'value-diff');
    assert.ok(fd, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(fd.jsIndex, 1);
    assert.strictEqual(fd.rustIndex, 0);
});

step('row_missing_extra_and_duplicate_ordinal', () => {
    const js = makeBase();
    const rust = clone(js);
    rust.signals.splice(1, 1);
    rust.trades.splice(1, 1);
    let r = compareBacktest(js, rust);
    const missingSig = r.diffs.find((d) => d.reason === 'missing-row-in-rust' && d.section === 'signals');
    assert.ok(missingSig, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(missingSig.path, '$.signals[js#1]');
    assert.strictEqual(missingSig.jsIndex, 1);
    assert.match(missingSig.matchKey, /metadata\.strategyId="sell_1"/);
    const missingTrd = r.diffs.find((d) => d.reason === 'missing-row-in-rust' && d.section === 'trades');
    assert.ok(missingTrd);
    assert.strictEqual(missingTrd.path, '$.trades[js#1]');
    // extra row: duplicate key gets ordinal 1 in rust
    const rust2 = clone(js);
    const dup = clone(rust2.signals[0]);
    dup.id = 'sig-dup';
    dup.reason = 'duplicate';
    rust2.signals.push(dup);
    r = compareBacktest(js, rust2);
    const extra = r.diffs.find((d) => d.reason === 'extra-row-in-rust' && d.section === 'signals');
    assert.ok(extra, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(extra.path, '$.signals[rust#2]');
    assert.strictEqual(extra.rustIndex, 2);
    // duplicate key ordinal alignment in both sides compares second row by ordinal
    const js3 = clone(js);
    js3.signals.push(clone(dup));
    const rust3 = clone(rust2);
    rust3.signals[2].reason = 'duplicate-other';
    r = compareBacktest(js3, rust3);
    assert.ok(diffAt(r, '$.signals[js#2/rust#2].reason', 'value-diff'), JSON.stringify(r.diffs, null, 2));
});

step('per_token_match_key_alternatives_and_object_map', () => {
    const js = makeBase();
    js.perToken.push({ tokenAddress: '0xbbb', returnRate: -10, totalSpent: 0.2, totalReceived: 0.18, remainingCost: 0 });
    const rust = clone(js);
    rust.perToken.reverse();
    // default order check fails, keyed alignment passes when order ignored
    assert.ok(diffAt(compareBacktest(js, rust), '$.perToken', 'row-order-diff'));
    assert.strictEqual(compareBacktest(js, rust, { requireRowOrder: false }).equal, true);
    // token key match asserts row identity when value differs
    const rust2 = clone(js);
    rust2.perToken[1].returnRate = -11;
    const r = compareBacktest(js, rust2);
    assert.ok(diffAt(r, '$.perToken[js#1/rust#1].returnRate', 'number-diff'));
    // object map keyed by token address (alias byToken -> perToken)
    const a = makeBase();
    const b = makeBase();
    a.byToken = { '0xaaa': a.perToken[0], '0xbbb': { tokenAddress: '0xbbb', returnRate: 1 } };
    delete a.perToken;
    b.byToken = { '0xaaa': b.perToken[0] };
    delete b.perToken;
    const rm = compareBacktest(a, b);
    assert.strictEqual(rm.equal, false);
    assert.ok(diffAt(rm, '$.perToken["0xbbb"]', 'missing-in-rust'), JSON.stringify(rm.diffs, null, 2));
    assert.ok(rm.sections.renamed.some((x) => x.side === 'js' && x.from === 'byToken' && x.to === 'perToken'));
    // within-tolerance float in per-token map passes
    const b2 = makeBase();
    b2.byToken = { '0xaaa': { ...b2.perToken[0], returnRate: 25 + 1e-10 } };
    delete b2.perToken;
    const a2 = makeBase();
    a2.byToken = { '0xaaa': a2.perToken[0] };
    delete a2.perToken;
    assert.strictEqual(compareBacktest(a2, b2).equal, true);
});

// ───────────────────────── 5. 统计 / 逐票 PnL ─────────────────────────

step('stats_and_per_token_pnl_numbers', () => {
    const js = makeBase();
    let rust = clone(js);
    rust.experimentStats.totalReturn = 25 + 1e-10; // within tol
    rust.experimentStats.winRate = 100 + 1e-10; // within tol
    assert.strictEqual(compareBacktest(js, rust).equal, true);
    rust = clone(js);
    rust.experimentStats.totalReturn = 25.001;
    rust.experimentStats.winRate = 100.5;
    rust.experimentStats.bnbChange = 0.0251;
    const r = compareBacktest(js, rust, { maxDiffs: 20 });
    assert.ok(diffAt(r, '$.experimentStats.totalReturn', 'number-diff'));
    assert.ok(diffAt(r, '$.experimentStats.winRate', 'number-diff'));
    assert.ok(diffAt(r, '$.experimentStats.bnbChange', 'number-diff'));
    // integer tokenCount exact (no floating tolerance)
    rust = clone(js);
    rust.experimentStats.tokenCount = 2;
    assert.ok(diffAt(compareBacktest(js, rust), '$.experimentStats.tokenCount', 'number-diff'));
    // stats float fields with negative/small numbers
    rust = clone(js);
    rust.experimentStats.totalReturn = -0.0001;
    assert.ok(diffAt(compareBacktest(js, rust), '$.experimentStats.totalReturn', 'number-diff'));
    // wall-clock calculatedAt: strict by default, ignored by volatile preset
    rust = clone(js);
    rust.experimentStats.calculatedAt = '2026-12-24T08:37:41.000Z';
    assert.ok(diffAt(compareBacktest(js, rust), '$.experimentStats.calculatedAt', 'value-diff'));
    assert.strictEqual(compareBacktest(js, rust, { ignore: VOLATILE_IGNORE_PATTERNS }).equal, true);
});

// ───────────────────────── 6. 关系对账（trade → signal） ─────────────────────────

step('trade_signal_relations_with_random_ids', () => {
    const js = makeBase();
    const rust = clone(js);
    remapIds(js, 'js-a');
    remapIds(rust, 'rs-b');
    js.observation = { durationMs: 100 };
    rust.observation = { durationMs: 250 };
    rust.trades[0].executed_at = '2023-11-14T22:13:20.999Z';
    rust.experimentStats.calculatedAt = '2026-12-24T08:37:41.000Z';
    // without volatile ignore -> id differences fail
    assert.strictEqual(compareBacktest(js, rust).equal, false);
    // with volatile ignore -> ids/times/observation skipped, relations still pass
    let r = compareBacktest(js, rust, { ignore: VOLATILE_IGNORE_PATTERNS });
    assert.strictEqual(r.equal, true, JSON.stringify(r.diffs, null, 2));
    assert.ok(r.sections.relations.tradeSignalRef.checked >= 4);
    assert.strictEqual(r.sections.relations.tradeSignalRef.diffs, 0);
    assert.ok(r.ignored.hits > 0);
    assert.ok(r.ignored.matchedPatterns.includes('$.signals[*].id'));
    assert.ok(r.ignored.matchedPatterns.includes('$.trades[*].signal_id'));
    // break trade.signal_id -> relation-diff (even though field itself is ignored)
    let broken = clone(rust);
    broken.trades[0].signal_id = broken.signals[1].id;
    r = compareBacktest(js, broken, { ignore: VOLATILE_IGNORE_PATTERNS });
    assert.strictEqual(r.equal, false);
    const rd = diffAt(r, '$.trades[js#0/rust#0].signal_id', 'relation-diff');
    assert.ok(rd, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(rd.relation, 'tradeSignalRef');
    assert.strictEqual(rd.jsTarget, 'signalPair#0');
    assert.strictEqual(rd.rustTarget, 'signalPair#1');
    // break metadata.signalId
    broken = clone(rust);
    broken.trades[1].metadata.signalId = 'deadbeef-0000-4000-8000-000000000000';
    r = compareBacktest(js, broken, { ignore: VOLATILE_IGNORE_PATTERNS });
    const rd2 = diffAt(r, '$.trades[js#1/rust#1].metadata.signalId', 'relation-diff');
    assert.ok(rd2, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(rd2.rustTarget, 'unresolved');
    // null vs non-null reference is still a relation diff
    broken = clone(rust);
    broken.trades[0].signal_id = null;
    r = compareBacktest(js, broken, { ignore: VOLATILE_IGNORE_PATTERNS });
    assert.ok(diffAt(r, '$.trades[js#0/rust#0].signal_id', 'relation-diff'), JSON.stringify(r.diffs, null, 2));
    // relations can be disabled explicitly
    r = compareBacktest(js, broken, { ignore: VOLATILE_IGNORE_PATTERNS, checkRelations: false });
    assert.strictEqual(r.equal, true, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(r.sections.relations.tradeSignalRef.diffs, 0);
    // exact mode: broken ref also produces ordinary value-diff + relation-diff
    const exactBroken = clone(js);
    exactBroken.trades[0].signal_id = exactBroken.signals[1].id;
    r = compareBacktest(js, exactBroken);
    assert.ok(diffAt(r, '$.trades[js#0/rust#0].signal_id', 'value-diff'));
    assert.ok(diffAt(r, '$.trades[js#0/rust#0].signal_id', 'relation-diff'));
});

// ───────────────────────── 7. 别名 / 忽略规则 / 配置校验 ─────────────────────────

step('section_aliases_and_ignore_patterns', () => {
    const js = makeBase();
    const rust = clone(js);
    js.strategy_signals = js.signals;
    delete js.signals;
    rust.stats = rust.experimentStats;
    delete rust.experimentStats;
    let r = compareBacktest(js, rust);
    assert.strictEqual(r.equal, true, JSON.stringify(r.diffs, null, 2));
    assert.ok(r.sections.renamed.some((x) => x.side === 'js' && x.from === 'strategy_signals' && x.to === 'signals'));
    assert.ok(r.sections.renamed.some((x) => x.side === 'rust' && x.from === 'stats' && x.to === 'experimentStats'));

    // custom ignore pattern (wildcard [*] + metadata segment) hides volatile debug only
    const a = makeBase();
    const b = clone(a);
    a.signals[0].metadata.debugVolatile = 1;
    b.signals[0].metadata.debugVolatile = 2;
    a.observation = { durationMs: 10 };
    b.observation = { durationMs: 99 };
    let ri = compareBacktest(a, b);
    assert.strictEqual(ri.equal, false);
    assert.ok(diffAt(ri, '$.signals[js#0/rust#0].metadata.debugVolatile', 'number-diff'));
    ri = compareBacktest(a, b, {
        ignore: ['signals[*].metadata.debugVolatile', '$.observation'],
    });
    assert.strictEqual(ri.equal, true, JSON.stringify(ri.diffs, null, 2));
    assert.ok(ri.ignored.hits >= 2);
    assert.ok(ri.ignored.matchedPatterns.includes('signals[*].metadata.debugVolatile'));
    // ignore does not hide unrelated real diffs
    b.signals[0].reason = 'tampered';
    ri = compareBacktest(a, b, { ignore: ['$.signals[*].metadata.debugVolatile', '$.observation'] });
    assert.ok(diffAt(ri, '$.signals[js#0/rust#0].reason', 'value-diff'));
    // wildcard single segment (metadata.* skips the whole metadata subtree)
    b.signals[0].reason = a.signals[0].reason;
    b.observation = a.observation;
    const rg = compareBacktest(a, b, { ignore: ['$.signals[*].metadata.*'] });
    assert.ok(rg.ignored.hits > 0);
    assert.strictEqual(rg.equal, true, JSON.stringify(rg.diffs, null, 2));
});

step('invalid_options_and_config_validation', () => {
    const base = makeBase();
    assert.throws(() => compareBacktest(base, base, { absTol: -1 }), /absTol/);
    assert.throws(() => compareBacktest(base, base, { maxDiffs: 0 }), /maxDiffs/);
    assert.throws(() => compareBacktest(base, base, { ignore: 'x' }), /ignore/);
    assert.throws(() => compareBacktest(base, base, { match: { signals: 'bad' } }), /match\.signals/);
    assert.throws(() => compareBacktest(base, base, { match: [] }), /match/);
    // getAtPath missing vs null
    assert.deepStrictEqual(getAtPath({ a: { b: null } }, 'a.b'), { found: true, value: null });
    assert.deepStrictEqual(getAtPath({ a: {} }, 'a.b'), { found: false, value: undefined });
    assert.deepStrictEqual(getAtPath({ '0xabc': { x: 1 } }, '["0xabc"].x'), { found: true, value: 1 });
    assert.deepStrictEqual(getAtPath([{ x: 1 }], '[0].x'), { found: true, value: 1 });
    // internal row key distinguishes missing vs null
    const idxA = _internal.buildRowIndex([{ a: undefined }], ['a']);
    const idxB = _internal.buildRowIndex([{ a: null }], ['a']);
    assert.notStrictEqual(idxA.orderSeq[0].key, idxB.orderSeq[0].key);
});

// ───────────────────────── 7b. N1/N2/N3/N6/N7/N8 硬化 ─────────────────────────

step('non_finite_numbers_fail_closed_N1', () => {
    // ±Infinity same-sign only; NaN differs from everything (incl. NaN); non-finite never equals finite.
    assert.strictEqual(compareBacktest({ x: Infinity }, { x: Infinity }).equal, true);
    assert.strictEqual(compareBacktest({ x: -Infinity }, { x: -Infinity }).equal, true);
    assert.strictEqual(compareBacktest({ x: Infinity }, { x: 5 }).equal, false);
    assert.strictEqual(compareBacktest({ x: Infinity }, { x: -Infinity }).equal, false);
    assert.strictEqual(compareBacktest({ x: -Infinity }, { x: Infinity }).equal, false);
    assert.strictEqual(compareBacktest({ x: NaN }, { x: NaN }).equal, false);
    assert.strictEqual(compareBacktest({ x: NaN }, { x: 0 }).equal, false);
    const r = compareBacktest({ x: Infinity, y: -Infinity }, { x: 100000, y: 1e999 });
    assert.strictEqual(r.equal, false);
    const dx = diffAt(r, '$.x', 'number-diff');
    const dy = diffAt(r, '$.y', 'number-diff');
    assert.ok(dx && dy, JSON.stringify(r.diffs, null, 2));
    assert.strictEqual(dx.js, 'Infinity');
    assert.strictEqual(dx.rust, '100000');
    assert.strictEqual(dy.js, '-Infinity');
    assert.strictEqual(dy.rust, 'Infinity');
    // nested inside a backtest doc
    const js = makeBase();
    const rust = clone(js);
    js.perToken[0].remainingCost = Infinity;
    rust.perToken[0].remainingCost = 5;
    assert.ok(diffAt(compareBacktest(js, rust), '$.perToken[js#0/rust#0].remainingCost', 'number-diff'));
});

step('dangling_relation_semantics_N2_N3', () => {
    // Different ghost refs on both sides: exact reports value-diff (+ relation-diff);
    // --ignore-volatile hides raw id fields but must still report relation-diff.
    const js = makeBase();
    const rust = clone(js);
    js.trades[0].signal_id = 'ghost-js';
    rust.trades[0].signal_id = 'ghost-rs';
    js.trades[0].metadata.signalId = 'ghost-js';
    rust.trades[0].metadata.signalId = 'ghost-rs';
    const rExact = compareBacktest(js, rust, { maxDiffs: 50 });
    assert.strictEqual(rExact.equal, false);
    assert.ok(diffAt(rExact, '$.trades[js#0/rust#0].signal_id', 'value-diff'));
    assert.ok(diffAt(rExact, '$.trades[js#0/rust#0].signal_id', 'relation-diff'));
    assert.ok(diffAt(rExact, '$.trades[js#0/rust#0].metadata.signalId', 'value-diff'));
    assert.ok(diffAt(rExact, '$.trades[js#0/rust#0].metadata.signalId', 'relation-diff'));
    const rVol = compareBacktest(js, rust, { ignore: VOLATILE_IGNORE_PATTERNS, maxDiffs: 50 });
    assert.strictEqual(rVol.equal, false, JSON.stringify(rVol.diffs, null, 2));
    const rd = diffAt(rVol, '$.trades[js#0/rust#0].signal_id', 'relation-diff');
    assert.ok(rd, JSON.stringify(rVol.diffs, null, 2));
    assert.strictEqual(rd.jsTarget, 'unresolved');
    assert.strictEqual(rd.rustTarget, 'unresolved');
    assert.strictEqual(rd.js, '"ghost-js"');
    assert.strictEqual(rd.rust, '"ghost-rs"');
    assert.ok(diffAt(rVol, '$.trades[js#0/rust#0].metadata.signalId', 'relation-diff'));
    assert.strictEqual(rVol.sections.relations.tradeSignalRef.diffs, 2);
    // Identical dangling id on both sides is still referentially consistent.
    const sameVol = compareBacktest(js, clone(js), { ignore: VOLATILE_IGNORE_PATTERNS });
    assert.strictEqual(sameVol.equal, true, JSON.stringify(sameVol.diffs, null, 2));
    assert.strictEqual(sameVol.sections.relations.tradeSignalRef.diffs, 0);

    // unmatched-signal kind also compares the concrete dangling id
    const docJs = {
        signals: [{
            id: 'sig-A', token_address: '0xaaa', created_at: '2023-11-14T22:13:20.500Z',
            signal_type: 'BUY', action: 'buy', metadata: { strategyId: 'buy_1' },
        }],
        trades: [{
            id: 'trd-A', signal_id: 'sig-A', token_address: '0xaaa', trade_direction: 'buy',
            created_at: '2023-11-14T22:13:20.500Z', executed_at: '2023-11-14T22:13:20.500Z',
            metadata: { signalId: 'sig-A' },
        }],
    };
    const docRust = clone(docJs);
    docRust.signals[0].id = 'sig-B';
    docRust.signals[0].signal_type = 'SELL';
    docRust.signals[0].action = 'sell';
    docRust.signals[0].metadata.strategyId = 'sell_1';
    docRust.trades[0].signal_id = 'sig-B';
    docRust.trades[0].metadata.signalId = 'sig-B';
    const rUnmatched = compareBacktest(docJs, docRust, { ignore: VOLATILE_IGNORE_PATTERNS, maxDiffs: 50 });
    const ud = rUnmatched.diffs.filter((d) => d.reason === 'relation-diff');
    assert.ok(ud.length >= 2, JSON.stringify(rUnmatched.diffs, null, 2));
    assert.ok(ud.every((d) => d.jsTarget === 'unmatched-signal' && d.rustTarget === 'unmatched-signal'));
    // same unmatched id on both sides -> no relation diff
    const docRustSame = clone(docJs);
    docRustSame.signals[0].signal_type = 'SELL';
    docRustSame.signals[0].action = 'sell';
    docRustSame.signals[0].metadata.strategyId = 'sell_1';
    const rUnmatchedSame = compareBacktest(docJs, docRustSame, { ignore: VOLATILE_IGNORE_PATTERNS, maxDiffs: 50 });
    assert.ok(!rUnmatchedSame.diffs.some((d) => d.reason === 'relation-diff'), JSON.stringify(rUnmatchedSame.diffs, null, 2));
});

step('created_at_not_volatile_and_unknown_sections_exposed_N3', () => {
    // 1) created_at is NOT in the volatile preset (list-level + regex-level)
    assert.ok(!VOLATILE_IGNORE_PATTERNS.some((p) => p.includes('created_at')),
        'created_at must never be part of VOLATILE_IGNORE_PATTERNS');
    const ims = _internal.compileIgnorePatterns(VOLATILE_IGNORE_PATTERNS);
    for (const pathStr of ['$.signals[0].created_at', '$.trades[0].created_at', '$.signals[*].created_at']) {
        assert.ok(!ims.some((im) => im.regex.test(pathStr)), `${pathStr} must not match volatile preset`);
    }
    // 2) functional: virtual replay created_at diffs still fail under --ignore-volatile.
    // Use custom match keys without created_at so rows pair and the field itself is compared.
    const js = makeBase();
    const rust = clone(js);
    rust.signals[0].created_at = '2023-11-14T22:13:20.600Z';
    rust.trades[0].created_at = '2023-11-14T22:13:20.600Z';
    const r = compareBacktest(js, rust, {
        ignore: VOLATILE_IGNORE_PATTERNS,
        match: {
            signals: ['token_address', 'signal_type', 'action', 'metadata.strategyId'],
            trades: ['token_address', 'trade_direction'],
        },
    });
    assert.strictEqual(r.equal, false);
    assert.ok(diffAt(r, '$.signals[js#0/rust#0].created_at', 'value-diff'), JSON.stringify(r.diffs, null, 2));
    assert.ok(diffAt(r, '$.trades[js#0/rust#0].created_at', 'value-diff'), JSON.stringify(r.diffs, null, 2));

    // 3) unknown top-level sections are exposed, never silently ignored
    const a = makeBase();
    const b = clone(a);
    b.futureSection = { alpha: 1 };
    let ru = compareBacktest(a, b);
    assert.ok(diffAt(ru, '$.futureSection', 'extra-in-rust'), JSON.stringify(ru.diffs, null, 2));
    b.futureSection = undefined;
    delete b.futureSection;
    a.futureSection = { alpha: 1 };
    assert.strictEqual(compareBacktest(a, clone(a)).equal, true);
    const b2 = clone(a);
    b2.futureSection.alpha = 2;
    ru = compareBacktest(a, b2);
    assert.ok(diffAt(ru, '$.futureSection.alpha', 'number-diff'), JSON.stringify(ru.diffs, null, 2));
    // unknown array section remains order-sensitive as well
    const c = makeBase();
    c.futureRows = [{ x: 1 }, { x: 2 }];
    const d = clone(c);
    d.futureRows.reverse();
    ru = compareBacktest(c, d);
    assert.ok(ru.diffs.some((x) => x.path === '$.futureRows[0].x' && x.reason === 'number-diff'),
        JSON.stringify(ru.diffs, null, 2));
});

step('tolerance_validation_rejects_non_finite_negative_nan_N7', () => {
    const base = makeBase();
    assert.throws(() => compareBacktest(base, base, { absTol: Infinity }), /absTol/);
    assert.throws(() => compareBacktest(base, base, { absTol: NaN }), /absTol/);
    assert.throws(() => compareBacktest(base, base, { absTol: -1 }), /absTol/);
    assert.throws(() => compareBacktest(base, base, { relTol: Infinity }), /relTol/);
    assert.throws(() => compareBacktest(base, base, { relTol: NaN }), /relTol/);
    assert.throws(() => compareBacktest(base, base, { relTol: -1 }), /relTol/);
    assert.throws(() => compareBacktest(base, base, { maxDiffs: 2.5 }), /maxDiffs/);
    assert.throws(() => compareBacktest(base, base, { maxDiffs: Infinity }), /maxDiffs/);
    // finite non-negative tolerances still accepted
    assert.strictEqual(compareBacktest(base, base, { absTol: 0, relTol: 0 }).equal, true);
});

step('diff_count_total_vs_shown_N6', () => {
    const js = makeBase();
    const rust = clone(js);
    rust.metrics.totalTrades = 9;
    rust.metrics.totalSignals = 9;
    rust.counters.faPruned = 9;
    rust.perToken[0].returnRate = 99;
    const r = compareBacktest(js, rust, { maxDiffs: 2 });
    assert.strictEqual(r.equal, false);
    assert.strictEqual(r.diffCount, 4);
    assert.strictEqual(r.shown, 2);
    assert.strictEqual(r.diffs.length, 2);
    assert.strictEqual(r.maxDiffs, 2);
    const full = compareBacktest(js, rust);
    assert.strictEqual(full.diffCount, 4);
    assert.strictEqual(full.shown, 4);
    assert.strictEqual(full.diffs.length, 4);
    // capped text summary reports total + shown
    const text = formatSummary(r);
    assert.match(text, /diffs=4/);
    assert.match(text, /显示 2\/4/);
});

step('ignore_star_matches_object_map_quoted_keys_N8', () => {
    // `[*]` matches numeric array indices...
    assert.ok(patternToRegex('$.perToken[*].returnRate').test('$.perToken[0].returnRate'));
    // ...and JSON-quoted object-map keys generated by childPath for non-identifier keys
    assert.ok(patternToRegex('$.perToken[*].returnRate').test('$.perToken["0xbbb"].returnRate'));
    assert.ok(!patternToRegex('$.perToken[*].returnRate').test('$.perToken.returnRate'));
    // identifier map keys are rendered as `.key` (single-segment wildcard `*`)
    assert.ok(patternToRegex('$.perToken.*.returnRate').test('$.perToken.alpha.returnRate'));

    const a = makeBase();
    delete a.perToken;
    a.byToken = {
        '0xaaa': { tokenAddress: '0xaaa', returnRate: 25 },
        '0xbbb': { tokenAddress: '0xbbb', returnRate: -5 },
    };
    const b = clone(a);
    b.byToken['0xbbb'].returnRate = -6;
    let r = compareBacktest(a, b);
    assert.ok(diffAt(r, '$.perToken["0xbbb"].returnRate', 'number-diff'), JSON.stringify(r.diffs, null, 2));
    r = compareBacktest(a, b, { ignore: ['$.perToken[*].returnRate'] });
    assert.strictEqual(r.equal, true, JSON.stringify(r.diffs, null, 2));
    assert.ok(r.ignored.hits > 0);
    assert.ok(r.ignored.matchedPatterns.includes('$.perToken[*].returnRate'));
    // unrelated real diff in the same map is not hidden
    b.byToken['0xaaa'].returnRate = 26;
    r = compareBacktest(a, b, { ignore: ['$.perToken["0xbbb"].returnRate'] });
    assert.ok(diffAt(r, '$.perToken["0xaaa"].returnRate', 'number-diff'), JSON.stringify(r.diffs, null, 2));
});

// ───────────────────────── 8. tamper 反证 ─────────────────────────

step('tamper_reverse_proof', () => {
    const baseline = makeBase();
    assert.strictEqual(compareBacktest(baseline, clone(baseline)).equal, true);
    const tampered = clone(baseline);
    tampered.signals[1].metadata.sellDebounce.ticks = 4;
    tampered.perToken[0].returnRate = 25.000001;
    tampered.experimentStats.bnbChange = 0.025001;
    const r = compareBacktest(baseline, tampered);
    assert.strictEqual(r.equal, false);
    assert.ok(diffAt(r, '$.signals[js#1/rust#1].metadata.sellDebounce.ticks', 'number-diff'));
    assert.ok(diffAt(r, '$.perToken[js#0/rust#0].returnRate', 'number-diff'));
    assert.ok(diffAt(r, '$.experimentStats.bnbChange', 'number-diff'));
    // revert -> PASS (proves diff came from tamper, not environment/state)
    tampered.signals[1].metadata.sellDebounce.ticks = 3;
    tampered.perToken[0].returnRate = 25;
    tampered.experimentStats.bnbChange = 0.025;
    assert.strictEqual(compareBacktest(baseline, tampered).equal, true);
    // generic comparator contract still intact
    assert.deepStrictEqual(compareJson({ x: 1 }, { x: 1 }), []);
});

// ───────────────────────── 9. 真实 CLI（spawn compare.cjs）─────────────────────────

const CLI = path.join(__dirname, '..', 'scripts', 'rust-parity', 'compare.cjs');
const SAMPLES = path.join(__dirname, '..', 'scripts', 'rust-parity', 'samples', 'backtest-compare');
const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-backtest-'));
const tmp = (name, obj) => {
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, JSON.stringify(obj, null, 2));
    return p;
};

try {
    step('cli_pass_sample', () => {
        const r = runCli(['--module', 'backtest', '--js', path.join(SAMPLES, 'pass-js.json'), '--rust', path.join(SAMPLES, 'pass-rust.json'), '--json']);
        assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        const out = JSON.parse(r.stdout);
        assert.strictEqual(out.module, 'backtest');
        assert.strictEqual(out.equal, true);
        assert.strictEqual(out.sections.rows.signals.matched, 2);
        const text = runCli(['--module', 'backtest', '--js', path.join(SAMPLES, 'pass-js.json'), '--rust', path.join(SAMPLES, 'pass-rust.json')]);
        assert.strictEqual(text.status, 0);
        assert.match(text.stdout, /PARITY_PASS module=backtest/);
    });

    step('cli_fail_sample_paths_and_exit_code', () => {
        const r = runCli(['--module', 'backtest', '--js', path.join(SAMPLES, 'fail-js.json'), '--rust', path.join(SAMPLES, 'fail-rust.json'), '--json']);
        assert.strictEqual(r.status, 1, r.stdout + r.stderr);
        const out = JSON.parse(r.stdout);
        assert.strictEqual(out.equal, false);
        const paths = out.diffs.map((d) => d.path);
        assert.ok(paths.includes('$.signals[js#0/rust#0].metadata.cheatCheck.pass'));
        assert.ok(paths.includes('$.signals[js#0/rust#0].metadata.gateLayer.gates[1].blocked'));
        assert.ok(paths.includes('$.signals[js#0/rust#0].metadata.gateLayer.gates[1].reason'));
        assert.ok(paths.includes('$.signals[js#0/rust#0].metadata.trendFactors.currentVsLaunchPct'));
        assert.ok(paths.includes('$.trades[js#0/rust#0].input_amount'));
        assert.ok(paths.includes('$.experimentStats.winRate'));
        assert.ok(paths.includes('$.perToken[js#0/rust#0].returnRate'));
        const d = out.diffs.find((x) => x.path.includes('cheatCheck.pass'));
        assert.strictEqual(d.section, 'signals');
        assert.strictEqual(d.jsIndex, 0);
        assert.strictEqual(d.reason, 'value-diff');
        const text = runCli(['--module', 'backtest', '--js', path.join(SAMPLES, 'fail-js.json'), '--rust', path.join(SAMPLES, 'fail-rust.json')]);
        assert.strictEqual(text.status, 1);
        assert.match(text.stdout, /PARITY_FAIL module=backtest/);
        assert.match(text.stdout, /cheatCheck\.pass｜value-diff/);
    });

    step('cli_volatile_preset_and_relation_tamper', () => {
        const vjs = path.join(SAMPLES, 'volatile-js.json');
        const vrust = path.join(SAMPLES, 'volatile-rust.json');
        const strict = runCli(['--module', 'backtest', '--js', vjs, '--rust', vrust, '--json']);
        assert.strictEqual(strict.status, 1);
        assert.strictEqual(JSON.parse(strict.stdout).equal, false);
        const ok = runCli(['--module', 'backtest', '--js', vjs, '--rust', vrust, '--ignore-volatile', '--json']);
        assert.strictEqual(ok.status, 0, ok.stdout + ok.stderr);
        const out = JSON.parse(ok.stdout);
        assert.strictEqual(out.equal, true);
        assert.ok(out.ignored.hits > 0);
        assert.ok(out.sections.relations.tradeSignalRef.checked >= 4);
        // tamper the volatile sample's relation (wrong signal target) -> FAIL even with preset
        const broken = JSON.parse(fs.readFileSync(vrust, 'utf8'));
        broken.trades[0].signal_id = broken.signals[1].id;
        const brokenPath = tmp('volatile-rust-broken-ref.json', broken);
        const bad = runCli(['--module', 'backtest', '--js', vjs, '--rust', brokenPath, '--ignore-volatile', '--json']);
        assert.strictEqual(bad.status, 1, bad.stdout + bad.stderr);
        const badOut = JSON.parse(bad.stdout);
        assert.ok(badOut.diffs.some((d) => d.reason === 'relation-diff' && d.path.endsWith('.signal_id')));
    });

    step('cli_fixture_js_path_and_bad_path', () => {
        const passJs = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'pass-js.json'), 'utf8'));
        const wrapped = tmp('fixture-wrap.json', { fixtureId: 'sample-wrap', expected: passJs });
        const r = runCli(['--module', 'backtest', '--js', wrapped, '--rust', path.join(SAMPLES, 'pass-rust.json'), '--js-path', 'expected']);
        assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        const bad = runCli(['--module', 'backtest', '--js', wrapped, '--rust', path.join(SAMPLES, 'pass-rust.json'), '--js-path', 'missing.key']);
        assert.strictEqual(bad.status, 2);
        assert.match(bad.stderr, /路径不存在/);
    });

    step('cli_config_override_and_errors', () => {
        const passJs = path.join(SAMPLES, 'pass-js.json');
        const passRust = path.join(SAMPLES, 'pass-rust.json');
        const cfg = tmp('cfg.json', { absTol: 1e-3, relTol: 0, ignore: ['$.observation'] });
        const r = runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, '--config', cfg]);
        assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        // config with zero tolerance rejects the tiny float difference; CLI flag overrides config
        const strictCfg = tmp('cfg-strict.json', { absTol: 0, relTol: 0 });
        assert.strictEqual(runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, '--config', strictCfg]).status, 1);
        assert.strictEqual(runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, '--config', strictCfg, '--abs-tol', '1e-3']).status, 0);
        const badCfg = tmp('cfg-bad.json', { bogusKey: 1 });
        assert.strictEqual(runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, '--config', badCfg]).status, 2);
        const badMatch = tmp('cfg-bad-match.json', { match: { signals: 'not-an-array' } });
        assert.strictEqual(runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, '--config', badMatch]).status, 2);
        assert.strictEqual(runCli(['--module', 'bogus', '--js', passJs, '--rust', passRust]).status, 2);
        assert.strictEqual(runCli(['--module', 'backtest', '--js', passJs, '--rust', path.join(tmpDir, 'nope.json')]).status, 2);
        // N7: non-finite / negative / NaN tolerances rejected via flags and config (exit 2, no silent pass)
        for (const badFlags of [
            ['--abs-tol', '1e999'],
            ['--abs-tol', '-1'],
            ['--abs-tol', 'NaN'],
            ['--rel-tol', '1e999'],
            ['--rel-tol', '-1'],
            ['--rel-tol', 'NaN'],
            ['--max-diffs', '1.5'],
        ]) {
            const rr = runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, ...badFlags]);
            assert.strictEqual(rr.status, 2, `${badFlags.join(' ')} => ${rr.stdout}${rr.stderr}`);
            assert.match(rr.stderr, /FATAL/);
        }
        const cfgInf = path.join(tmpDir, 'cfg-inf.json');
        fs.writeFileSync(cfgInf, '{"absTol":1e999}');
        assert.strictEqual(runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, '--config', cfgInf]).status, 2);
        const cfgNeg = tmp('cfg-neg.json', { relTol: -1 });
        assert.strictEqual(runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, '--config', cfgNeg]).status, 2);
        const cfgNan = path.join(tmpDir, 'cfg-nan.json');
        fs.writeFileSync(cfgNan, '{"relTol":NaN}');
        assert.strictEqual(runCli(['--module', 'backtest', '--js', passJs, '--rust', passRust, '--config', cfgNan]).status, 2);
        const help = runCli(['--help']);
        assert.strictEqual(help.status, 0);
        assert.match(help.stdout, /backtest/);
        assert.match(help.stdout, /json 模式携带即 exit 2/);
    });

    step('cli_non_finite_json_literals_fail_closed_N1', () => {
        const infA = path.join(tmpDir, 'bt-inf-a.json');
        const infB = path.join(tmpDir, 'bt-inf-b.json');
        fs.writeFileSync(infA, '{"perToken":[{"tokenAddress":"0xaaa","remainingCost":1e999}]}');
        fs.writeFileSync(infB, '{"perToken":[{"tokenAddress":"0xaaa","remainingCost":100}]}');
        const r = runCli(['--module', 'backtest', '--js', infA, '--rust', infB, '--json']);
        assert.strictEqual(r.status, 1, r.stdout + r.stderr);
        const out = JSON.parse(r.stdout);
        assert.strictEqual(out.equal, false);
        assert.strictEqual(out.diffCount, 1);
        assert.strictEqual(out.diffs[0].path, '$.perToken[js#0/rust#0].remainingCost');
        assert.strictEqual(out.diffs[0].reason, 'number-diff');
        assert.strictEqual(out.diffs[0].js, 'Infinity');
        // same-sign Infinity on both sides passes
        fs.writeFileSync(infB, '{"perToken":[{"tokenAddress":"0xaaa","remainingCost":1e999}]}');
        assert.strictEqual(runCli(['--module', 'backtest', '--js', infA, '--rust', infB]).status, 0);
        // opposite signs fail
        fs.writeFileSync(infB, '{"perToken":[{"tokenAddress":"0xaaa","remainingCost":-1e999}]}');
        assert.strictEqual(runCli(['--module', 'backtest', '--js', infA, '--rust', infB]).status, 1);
    });

    step('cli_max_diffs_and_ignore_row_order_flags', () => {
        const failJs = path.join(SAMPLES, 'fail-js.json');
        const failRust = path.join(SAMPLES, 'fail-rust.json');
        const capped = runCli(['--module', 'backtest', '--js', failJs, '--rust', failRust, '--max-diffs', '2', '--json']);
        assert.strictEqual(capped.status, 1);
        const out = JSON.parse(capped.stdout);
        assert.strictEqual(out.diffs.length, 2);
        assert.strictEqual(out.shown, 2);
        assert.strictEqual(out.diffCount, 7); // actual total, not truncated
        assert.strictEqual(out.maxDiffs, 2);
        const cappedText = runCli(['--module', 'backtest', '--js', failJs, '--rust', failRust, '--max-diffs', '2']);
        assert.strictEqual(cappedText.status, 1);
        assert.match(cappedText.stdout, /PARITY_FAIL module=backtest diffs=7/);
        assert.match(cappedText.stdout, /显示 2\/7/);
        // reordered rows: default FAIL row-order-diff; --ignore-row-order PASS
        const a = makeBase();
        const b = clone(a);
        b.signals.reverse();
        b.trades.reverse();
        const pa = tmp('order-js.json', a);
        const pb = tmp('order-rust.json', b);
        const strict = runCli(['--module', 'backtest', '--js', pa, '--rust', pb, '--json']);
        assert.strictEqual(strict.status, 1);
        assert.ok(JSON.parse(strict.stdout).diffs.some((d) => d.reason === 'row-order-diff'));
        const ignored = runCli(['--module', 'backtest', '--js', pa, '--rust', pb, '--ignore-row-order', '--json']);
        assert.strictEqual(ignored.status, 0, ignored.stdout + ignored.stderr);
        assert.strictEqual(JSON.parse(ignored.stdout).equal, true);
        // --no-relations opt-out on broken ref with volatile preset
        const vjs = path.join(SAMPLES, 'volatile-js.json');
        const broken = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'volatile-rust.json'), 'utf8'));
        broken.trades[0].signal_id = broken.signals[1].id;
        const brokenPath = tmp('volatile-broken-no-rel.json', broken);
        assert.strictEqual(runCli(['--module', 'backtest', '--js', vjs, '--rust', brokenPath, '--ignore-volatile']).status, 1);
        assert.strictEqual(runCli(['--module', 'backtest', '--js', vjs, '--rust', brokenPath, '--ignore-volatile', '--no-relations']).status, 0);
    });
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`PASS _test_rust_parity_compare_backtest (${checks.length} checks)`);
process.exitCode = 0;
