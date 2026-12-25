#!/usr/bin/env node
'use strict';
/**
 * M2-T9 backtest JS oracle recorder (backtest-engine.md §7.3 / §10 T9 / §11).
 *
 * Zero DB / zero network / zero host paths / deterministic clock + random.
 * Every expected value below is produced by executing the real JS module
 * (require repo sources with in-memory stubs only):
 *   - chain-order / token-filter / scope-key / ensureTicksBlockTime /
 *     memPullTicksFromIndex: real exports from `BacktestEngine.js`
 *   - block clock: real `src/trading-engine/core/block-clock.js`
 *   - tick object/axes: real `BacktestEngine.prototype._loadWssTicks`
 *   - main loop stage order / registration / graduation / failure / stop:
 *     real `BacktestEngine.prototype._runMainLoop` / `_registerToken` /
 *     `_consumeGraduationEvents` / `stop` with injected stubs (FA/pool/sink)
 *     and a frozen real Date (clock sites recorded by call stack).
 *
 * Usage:
 *   node scripts/rust-parity/record-backtest.cjs [--out <dir>]
 *        [--only <id|prefix>] [--check]
 *   --check: recompute in memory and compare byte-for-byte with files on disk
 *            (fixtures + index); writes nothing.
 *
 * Independent coverage fixtures (bt-pt-*, bt-spt-*, bt-arm-*, bt-key-*) are
 * built by `record-backtest-coverage.cjs` (required below) from the real JS
 * oracle modules and appended to the same index.
 *
 * Output: `<out>/<fixtureId>.json` + `<out>/index.json` (sha256).
 * Default out: `rust/fixtures/backtest/M2-T9`.
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'backtest', 'M2-T9');
const GENERATED_BY = 'scripts/rust-parity/record-backtest.cjs';
const BASELINE_COMMIT = '093732b3';
const FROZEN_NOW_MS = Date.UTC(2026, 11, 24, 8, 37, 40, 316);
const FROZEN_NOW_ISO = new Date(FROZEN_NOW_MS).toISOString();
const VERSIONS = { PT: 'PT333', SPT: 'SPT8', FP: 'FP183', CF: 'CF1', AF: 'AF3', BPF: 'BPF3' };
const T0 = 1_700_000_000_000;

// ───────────────────────────── args ─────────────────────────────

function parseArgs(argv) {
    const out = { out: DEFAULT_OUT, check: false, only: null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--check') out.check = true;
        else if (a === '--out') out.out = path.resolve(argv[++i]);
        else if (a === '--only') out.only = argv[++i];
        else if (a === '--help' || a === '-h') {
            console.log('usage: node scripts/rust-parity/record-backtest.cjs [--out <dir>] [--only <id|prefix>] [--check]');
            process.exit(0);
        } else {
            console.error(`unknown argument: ${a}`);
            process.exit(2);
        }
    }
    return out;
}
const ARGS = parseArgs(process.argv.slice(2));

// ───────────────────────────── helpers ─────────────────────────────

function sha256(buf) {
    return nodeCrypto.createHash('sha256').update(buf).digest('hex');
}
function jsonText(v) {
    return JSON.stringify(v, null, 2) + '\n';
}
function sortKeys(obj) {
    const out = {};
    for (const k of Object.keys(obj).sort()) out[k] = obj[k];
    return out;
}
function cloneJson(v) {
    return v === undefined ? null : JSON.parse(JSON.stringify(v));
}
function emptyCoverage() {
    return { pointTypes: {}, sellPointTypes: {}, gateArms: {}, factorKeys: {} };
}
function baseDoc(fixtureId, input, expected, opts = {}) {
    return {
        fixtureId,
        slice: 'M2-T9',
        baselineCommit: BASELINE_COMMIT,
        locale: 'C.UTF-8',
        tz: 'UTC',
        versions: { ...VERSIONS },
        coverage: opts.coverage || emptyCoverage(),
        clockScript: opts.clockScript || {},
        idScript: opts.idScript || {},
        input,
        expected,
        expectMode: 'exact',
    };
}

// ───────────────────────────── deterministic env ─────────────────────────────

/**
 * Install a deterministic Date / Math.random / crypto.randomUUID environment.
 * `new Date()` (no args) and `Date.now()` return FROZEN_NOW_MS and are mapped to
 * a ClockSite by call stack; `new Date(arg)` keeps real argument semantics.
 */
function createDeterministicEnv() {
    const RealDate = global.Date;
    const clockEvents = [];
    let statusCtx = null;
    let randomCalls = 0;
    let idCalls = 0;
    const origRandom = Math.random;
    const origRandomUUID = nodeCrypto.randomUUID;
    const origGetRandomValues = nodeCrypto.getRandomValues;
    const origModuleLoad = Module._load;

    function classifyNoArgCall(stack) {
        if (statusCtx) {
            statusCtx.dateCalls++;
            if (statusCtx.dateCalls === 1) return 'ExperimentStatusUpdatedAt';
            if (statusCtx.status === 'running') return 'ExperimentStatusStartedAt';
            if (statusCtx.status === 'stopped' || statusCtx.status === 'completed' || statusCtx.status === 'error') {
                return 'ExperimentStatusStoppedAt';
            }
            return 'ObservationOnly';
        }
        if (stack.includes('_createPortfolioSnapshot')) return 'StopSnapshotTime';
        if (stack.includes('calculateExperimentStats')) return 'StatsCalculatedAt';
        // Explicitly allowed ObservationOnly call sites (spec §7.2 A: _perf/duration
        // /replayYield/logger timestamps). Anything else is an unmapped clock site
        // and must fail fast rather than silently becoming ObservationOnly.
        if (stack.includes('_runMainLoop') || stack.includes('replay-yield.js')) return 'ObservationOnly';
        throw new Error(
            'record-backtest: unmapped no-arg Date/clock call site (spec §7.2 A fail-fast; ' +
            'only ObservationOnly sites may be wildcarded):\n' + stack
        );
    }
    function recordNoArg(where) {
        const site = classifyNoArgCall(new Error().stack || '');
        clockEvents.push({ site, iso: FROZEN_NOW_ISO });
        return where === 'date' ? FROZEN_NOW_MS : FROZEN_NOW_ISO;
    }
    class FrozenDate extends RealDate {
        constructor(...args) {
            if (args.length === 0) {
                recordNoArg('date');
                super(FROZEN_NOW_MS);
            } else {
                super(...args);
            }
        }
        static now() {
            return recordNoArg('now');
        }
    }
    function deterministicUUID() {
        idCalls++;
        const h = idCalls.toString(16).padStart(12, '0');
        return `00000000-0000-4000-8000-${h}`;
    }
    return {
        install() {
            global.Date = FrozenDate;
            Math.random = () => {
                randomCalls++;
                return ((randomCalls * 9301 + 49297) % 233280) / 233280;
            };
            try {
                Object.defineProperty(nodeCrypto, 'randomUUID', { value: deterministicUUID, configurable: true, writable: true });
            } catch (_) { /* ESM namespace fallback below */ }
            Module._load = function (request) {
                if (request === 'uuid') return { v4: deterministicUUID };
                return origModuleLoad.apply(this, arguments);
            };
            try {
                if (nodeCrypto.getRandomValues) {
                    nodeCrypto.getRandomValues = (arr) => {
                        for (let i = 0; i < arr.length; i++) arr[i] = i & 0xff;
                        return arr;
                    };
                }
            } catch (_) { /* ignore */ }
        },
        uninstall() {
            global.Date = RealDate;
            Math.random = origRandom;
            Module._load = origModuleLoad;
            try {
                Object.defineProperty(nodeCrypto, 'randomUUID', { value: origRandomUUID, configurable: true, writable: true });
            } catch (_) { /* ignore */ }
            try { nodeCrypto.getRandomValues = origGetRandomValues; } catch (_) { /* ignore */ }
        },
        setStatusCtx(ctx) { statusCtx = ctx; },
        clockEvents,
        buildClockScriptFrom(list) {
            const sites = {};
            let hasObservation = false;
            for (const e of list) {
                if (e.site === 'ObservationOnly') { hasObservation = true; continue; }
                if (!sites[e.site]) sites[e.site] = [];
                sites[e.site].push(e.iso);
            }
            const out = sortKeys(sites);
            if (hasObservation) out.ObservationOnly = '*';
            return out;
        },
        buildClockScript() {
            return this.buildClockScriptFrom(clockEvents);
        },
        getRandomCalls() { return randomCalls; },
        getIdCalls() { return idCalls; },
    };
}

async function withDeterministicEnv(fn) {
    const env = createDeterministicEnv();
    env.install();
    try {
        const result = await fn(env);
        if (env.getRandomCalls() !== 0 || env.getIdCalls() !== 0) {
            throw new Error(
                `record-backtest: random/UUID call(s) occurred (Math.random=${env.getRandomCalls()}, uuid=${env.getIdCalls()}); ` +
                'IdKind/idScript recording is not part of the M2-T9 small-fixture recorder (fixtures must declare idScript={})'
            );
        }
        return result;
    } finally {
        env.uninstall();
    }
}

function makeLogger() {
    const entries = [];
    const push = (level) => (...args) => {
        const parts = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a)));
        entries.push({ level, msg: parts.join(' | '), args });
    };
    return {
        entries,
        info: push('info'),
        warn: push('warn'),
        error: push('error'),
        debug: push('debug'),
        log: push('log'),
    };
}

function makeFakeDb() {
    const writes = [];
    function builder(table) {
        const b = {};
        b.update = (payload) => { writes.push({ table, op: 'update', payload: cloneJson(payload) }); return b; };
        b.select = () => b;
        b.eq = () => b;
        b.order = () => b;
        b.range = () => b;
        b.limit = () => b;
        b.then = (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject);
        return b;
    }
    return { client: { from: (table) => builder(table) }, writes };
}

function fmtNum(x) {
    if (typeof x !== 'number') return String(x);
    if (Number.isInteger(x)) return String(x);
    return String(x);
}

// ───────────────────────────── shared fixtures inputs ─────────────────────────────

function tickRow(addr, ts, block, logIdx, bnb, extra = {}) {
    return Object.assign({
        token_address: addr,
        trade_type: 'buy',
        trader_address: '0xtrader',
        sender_address: '0xsender',
        price_bnb: 1.5e-9,
        price_usd: 9e-7,
        bnb_amount: bnb,
        token_amount: 1000,
        block_number: block,
        timestamp: ts,
        tx_hash: '0x' + String(block).padStart(64, '0') + String(logIdx),
        log_index: logIdx,
        price_outlier: false,
        platform: 'fourmeme',
        quote_token: null,
    }, extra);
}

function metaFull(symbol, extra = {}) {
    return Object.assign({
        symbol,
        name: 'Name ' + symbol,
        platform: 'fourmeme',
        createdAtSec: 1699999900,
        totalSupply: 1000000,
        creator: '0xcreator',
        graduationThresholdBnb: 15,
        createTxHash: '0xcreate' + symbol,
        launchPriceBnb: 0.0029,
    }, extra);
}

// ───────────────────────────── 1. pure functions ─────────────────────────────

function buildPureFixture(env) {
    const BE = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));
    const { compareByChainOrder, filterTokenMetaByAddresses, filterTickRowsByTokenSet,
        buildWindowCacheScopeKey, buildCaseCacheScopeKey, memPullTicksFromIndex, ensureTicksBlockTime } = BE;

    // A. compareByChainOrder pairwise + sort cases (JS oracle)
    const pairCases = [
        { name: 'block_major', a: { block_number: 100, log_index: 5, id: 9 }, b: { block_number: 101, log_index: 0, id: 1 } },
        { name: 'log_minor', a: { block_number: 100, log_index: 7, id: 9 }, b: { block_number: 100, log_index: 3, id: 1 } },
        { name: 'id_tie', a: { block_number: 100, log_index: 5, id: 2 }, b: { block_number: 100, log_index: 5, id: 8 } },
        { name: 'all_equal', a: { block_number: 100, log_index: 5, id: 1 }, b: { block_number: 100, log_index: 5, id: 1 } },
    ];
    const compareResults = pairCases.map((c) => {
        const raw = compareByChainOrder(c.a, c.b);
        return { name: c.name, value: raw, sign: raw < 0 ? -1 : (raw > 0 ? 1 : 0) };
    });
    const concui = [
        { id: 3412232, block_number: 125638570, log_index: 210, block_time: '2026-10-04T07:45:37+00:00', price_usd: 6.392e-6 },
        { id: 3412243, block_number: 125638573, log_index: 180, block_time: '2026-10-04T07:45:38+00:00', price_usd: 9.723e-6 },
        { id: 3412245, block_number: 125638573, log_index: 182, block_time: '2026-10-04T07:45:38+00:00', price_usd: 9.704e-6 },
        { id: 3412246, block_number: 125638571, log_index: 90, block_time: '2026-10-04T07:45:35+00:00', price_usd: 6.302e-6 },
        { id: 3412248, block_number: 125638575, log_index: 10, block_time: '2026-10-04T07:45:39+00:00', price_usd: 1.056e-5 },
    ];
    const mixed = [
        { id: 10, token: 'B', block_number: 200, log_index: 50 },
        { id: 11, token: 'A', block_number: 199, log_index: 99 },
        { id: 12, token: 'A', block_number: 200, log_index: 49 },
        { id: 13, token: 'B', block_number: 200, log_index: 51 },
        { id: 14, token: 'A', block_number: 198, log_index: 1 },
    ];
    const tieRows = [
        { id: 8, block_number: 100, log_index: 5 },
        { id: 2, block_number: 100, log_index: 5 },
        { id: 3, block_number: 100, log_index: 5 },
    ];
    const sortCases = [
        { name: 'concui_case', rows: concui, expectedIds: concui.slice().sort(compareByChainOrder).map((r) => r.id) },
        { name: 'mixed_tokens', rows: mixed, expectedIds: mixed.slice().sort(compareByChainOrder).map((r) => r.id) },
        { name: 'all_tie_stable', rows: tieRows, expectedIds: tieRows.slice().sort(compareByChainOrder).map((r) => r.id) },
    ];

    // B. filterTokenMetaByAddresses cases
    const filterTokenMetaCases = [];
    {
        const metaMap = new Map([['0xaaa', { symbol: 'A' }], ['0xbbb', { symbol: 'B' }], ['0xCCC', { symbol: 'C' }], ['0xddd', { symbol: 'D' }]]);
        const want = ['0xDDD', '0xaaa', '0xzzz', '0xY'];
        const res = filterTokenMetaByAddresses(metaMap, want);
        filterTokenMetaCases.push({
            name: 'mixed_case_and_missing',
            keys: ['0xaaa', '0xbbb', '0xCCC', '0xddd'],
            addresses: want,
            expected: { ...res, remainingKeys: [...metaMap.keys()] },
        });
    }
    {
        const metaMap = new Map([['0xAAA', { symbol: 'U' }], ['0xBBB', { symbol: 'V' }]]);
        const res = filterTokenMetaByAddresses(metaMap, ['0xaaa']);
        filterTokenMetaCases.push({
            name: 'uppercase_key_normalized',
            keys: ['0xAAA', '0xBBB'],
            addresses: ['0xaaa'],
            expected: { ...res, remainingKeys: [...metaMap.keys()] },
        });
    }
    {
        const metaMap = new Map([['0xaaa', { symbol: 'A' }]]);
        const res = filterTokenMetaByAddresses(metaMap, []);
        filterTokenMetaCases.push({
            name: 'empty_addresses_filters_all',
            keys: ['0xaaa'],
            addresses: [],
            expected: { ...res, remainingKeys: [...metaMap.keys()] },
        });
    }

    // C. filterTickRowsByTokenSet cases
    const rowSet = [
        { id: 1, token_address: '0xAAA', tag: 'a' },
        { id: 2, token_address: '0xbbb', tag: 'b' },
        { id: 3, token_address: null, tag: 'null' },
        { id: 4, tag: 'missing' },
        { id: 5, token_address: '0xAaa', tag: 'a2' },
    ];
    const filterTickCases = [
        { name: 'match_lowercase', filter: ['0xaAa'], expectedIds: filterTickRowsByTokenSet(rowSet, ['0xaAa']).map((r) => r.id) },
        { name: 'empty_filter_returns_all', filter: [], expectedIds: filterTickRowsByTokenSet(rowSet, []).map((r) => r.id) },
        { name: 'no_match', filter: ['0xzzz'], expectedIds: filterTickRowsByTokenSet(rowSet, ['0xzzz']).map((r) => r.id) },
    ];

    // D. scope keys
    const windowScopeCases = [
        { startMs: Date.UTC(2026, 11, 5, 3, 19, 14), endMs: Date.UTC(2026, 11, 7, 0, 0, 0), expected: null },
        { startMs: Date.UTC(2026, 10, 14, 0, 0, 0), endMs: Date.UTC(2026, 10, 15, 0, 0, 0), expected: null },
        { startMs: Date.UTC(2026, 11, 1, 12, 34, 56, 789), endMs: Date.UTC(2026, 11, 1, 12, 34, 57, 1), expected: null },
    ];
    for (const c of windowScopeCases) c.expected = buildWindowCacheScopeKey(c.startMs, c.endMs);
    const caseScopeCases = [
        { id: 'ABCD-1234', expected: null },
        { id: 'b052ea7e-7659-4600-967a-a69faa899e63', expected: null },
        { id: 'MiXeD_Case.Id', expected: null },
    ];
    for (const c of caseScopeCases) c.expected = buildCaseCacheScopeKey(c.id);

    // E. ensureTicksBlockTime + memPullTicksFromIndex
    const ensureInput = [
        { timestamp: 0 },
        { timestamp: 1700000000123, block_time: 'x' },
        { timestamp: 1700000000000 },
        { timestamp: null },
        { block_time: '2020' },
        { timestamp: 123 },
    ];
    const ensureInputBefore = cloneJson(ensureInput);
    const ensureCount = ensureTicksBlockTime(ensureInput);
    const ensureCases = [{ name: 'mixed_truthiness', ticks: ensureInputBefore, expectedCount: ensureCount }];
    const ensureExpectedCases = [{ name: 'mixed_truthiness', expectedCount: ensureCount, expectedTicks: cloneJson(ensureInput) }];

    // monotonic time-key rows (vt/timestamp non-decreasing) so the as-of binary
    // search is well-defined.
    const memBase = [
        { id: 1, block_number: 100, log_index: 1, timestamp: 1000, vt: 1000, amount: 1 },
        { id: 2, block_number: 100, log_index: 2, timestamp: 1000, vt: 1200, amount: 2 },
        { id: 3, block_number: 100, log_index: 3, timestamp: 1200, amount: 3 },
        { id: 4, block_number: 100, log_index: 4, timestamp: 1500, block_time: '2026-01-01T00:00:01.500Z', amount: 4 },
        { id: 5, block_number: 100, log_index: 5, timestamp: 2000, amount: 5 },
    ];
    const memCases = [];
    for (const anchor of [null, 1000, 1200, 1500, 0, -5]) {
        const index = new Map([['0xt', memBase.map((r) => cloneJson(r))]]);
        const res = memPullTicksFromIndex(index, '0XT', anchor);
        memCases.push({
            name: `anchor_${anchor === null ? 'null' : anchor}`,
            token: '0XT',
            anchorMs: anchor,
            rows: memBase,
            expected: {
                rows: cloneJson(res.rows),
                anchorTickCount: res.anchorTickCount,
                capped: res.capped,
                indexBlockTimes: index.get('0xt').map((r) => (r.block_time === undefined ? null : r.block_time)),
            },
        });
    }
    // spec §3.7 T148c vt same-second probe (vt wins over timestamp; missing vt falls back to timestamp)
    const vtProbeRows = [
        { id: 1, block_number: 100, log_index: 1, timestamp: 1000, vt: 1000 },
        { id: 2, block_number: 100, log_index: 2, timestamp: 1000, vt: 1450 },
        { id: 3, block_number: 100, log_index: 3, timestamp: 1000 },
    ];
    for (const anchor of [1000, 1449, 1450]) {
        const index = new Map([['0xt', vtProbeRows.map((r) => cloneJson(r))]]);
        const res = memPullTicksFromIndex(index, '0xt', anchor);
        memCases.push({
            name: `vt_probe_anchor_${anchor}`,
            token: '0xt',
            anchorMs: anchor,
            rows: vtProbeRows,
            expected: {
                rows: cloneJson(res.rows),
                anchorTickCount: res.anchorTickCount,
                capped: res.capped,
                indexBlockTimes: index.get('0xt').map((r) => (r.block_time === undefined ? null : r.block_time)),
            },
        });
    }
    const cappedRule = { count: 3100, blockNumberStart: 100, logIndex: 1, timestampStart: 1000, timestampStep: 10 };
    const cappedRows = Array.from({ length: cappedRule.count }, (_, i) => ({
        id: i + 1, block_number: cappedRule.blockNumberStart + i, log_index: cappedRule.logIndex,
        timestamp: cappedRule.timestampStart + i * cappedRule.timestampStep,
    }));
    const cappedIndex = new Map([['0xt', cappedRows.map((r) => cloneJson(r))]]);
    const cappedRes = memPullTicksFromIndex(cappedIndex, '0xt', null);
    const cappedExpected = {
        rowCount: cappedRes.rows.length,
        anchorTickCount: cappedRes.anchorTickCount,
        capped: cappedRes.capped,
        firstIds: cappedRes.rows.slice(0, 3).map((r) => r.id),
        lastIds: cappedRes.rows.slice(-3).map((r) => r.id),
        firstBlockTimes: cappedRes.rows.slice(0, 3).map((r) => r.block_time || null),
        row300BlockNumber: cappedRes.rows[300].block_number,
        row300Id: cappedRes.rows[300].id,
    };

    const input = {
        comparePairs: pairCases,
        sortCases: sortCases.map((c) => ({ name: c.name, rows: c.rows })),
        filterTokenMetaCases: filterTokenMetaCases.map((c) => ({ name: c.name, keys: c.keys, addresses: c.addresses })),
        filterTickRows: { rows: rowSet, cases: filterTickCases },
        windowScopeCases: windowScopeCases.map((c) => ({ startMs: c.startMs, endMs: c.endMs })),
        caseScopeCases: caseScopeCases.map((c) => ({ id: c.id })),
        ensureCases,
        memPullBase: { token: '0xt', rows: memBase },
        memPullCases: memCases.map((c) => ({ name: c.name, token: c.token, anchorMs: c.anchorMs, rows: c.rows })),
        memPullCappedRule: cappedRule,
    };
    const expected = {
        compareResults,
        sortCases: sortCases.map((c) => ({ name: c.name, expectedIds: c.expectedIds })),
        filterTokenMetaCases: filterTokenMetaCases.map((c) => ({ name: c.name, expected: c.expected })),
        filterTickCases,
        windowScopeCases: windowScopeCases.map((c) => ({ startMs: c.startMs, endMs: c.endMs, expected: c.expected })),
        caseScopeCases: caseScopeCases.map((c) => ({ id: c.id, expected: c.expected })),
        ensureCases: ensureExpectedCases,
        memPullCases: memCases.map((c) => ({
            name: c.name,
            rows: c.expected.rows || null,
            anchorTickCount: c.expected.anchorTickCount,
            capped: c.expected.capped,
            indexBlockTimes: c.expected.indexBlockTimes || null,
        })),
        memPullCapped: cappedExpected,
    };
    return baseDoc('bt-t9-pure-chain-order-scope-001', input, expected, {
        clockScript: {}, idScript: {},
    });
}

// ───────────────────────────── 2. block clock ─────────────────────────────

function buildBlockClockFixture(env) {
    const { BlockClock } = require(path.join(ROOT, 'src/trading-engine/core/block-clock.js'));
    const S = T0;

    function runSequence(intervalOpts, calls) {
        const bc = intervalOpts === undefined ? new BlockClock() : new BlockClock(intervalOpts);
        const vts = calls.map((c) => bc.timeOf(c.blockNumber === undefined ? null : c.blockNumber, c.blockTimeMs));
        return {
            vts,
            stats: { ...bc.stats },
            cadence: bc.checkCadence(),
        };
    }

    const sequences = [
        {
            name: 'same_second_clamp_and_boundary',
            intervalOpts: undefined,
            calls: [
                { blockNumber: 100, blockTimeMs: S },
                { blockNumber: 100, blockTimeMs: S },
                { blockNumber: 101, blockTimeMs: S },
                { blockNumber: 102, blockTimeMs: S },
                { blockNumber: 103, blockTimeMs: S },
                { blockNumber: 104, blockTimeMs: S + 1000 },
            ],
        },
        {
            name: 'clamp_up_reanchor_regress',
            intervalOpts: undefined,
            calls: [
                { blockNumber: 200, blockTimeMs: S },
                { blockNumber: 201, blockTimeMs: S },
                { blockNumber: 202, blockTimeMs: S + 1000 },
                { blockNumber: 203, blockTimeMs: S + 1000 },
                { blockNumber: 299, blockTimeMs: S + 5000 },
                { blockNumber: 400, blockTimeMs: S + 3000 },
            ],
        },
        {
            name: 'numeric_string_and_noblock',
            intervalOpts: undefined,
            calls: [
                { blockNumber: '101', blockTimeMs: S },
                { blockNumber: '102', blockTimeMs: S },
                { blockNumber: null, blockTimeMs: S + 123 },
                { blockNumber: 'abc', blockTimeMs: S + 456 },
                { blockNumber: 103, blockTimeMs: S + 1000 },
            ],
        },
        {
            name: 'interval_250',
            intervalOpts: { blockIntervalMs: 250 },
            calls: [
                { blockNumber: 1, blockTimeMs: S },
                { blockNumber: 2, blockTimeMs: S },
                { blockNumber: 3, blockTimeMs: S },
                { blockNumber: 4, blockTimeMs: S },
                { blockNumber: 5, blockTimeMs: S },
            ],
        },
        {
            name: 'interval_1000_via_string',
            intervalOpts: { blockIntervalMs: '600' },
            calls: [
                { blockNumber: 10, blockTimeMs: S },
                { blockNumber: 11, blockTimeMs: S },
                { blockNumber: 12, blockTimeMs: S + 1000 },
            ],
        },
    ];
    const sequenceResults = sequences.map((s) => {
        const r = runSequence(s.intervalOpts, s.calls);
        return {
            name: s.name,
            expected: {
                vts: r.vts,
                stats: r.stats,
                cadence: r.cadence,
                blockIntervalMs: (s.intervalOpts === undefined ? new BlockClock() : new BlockClock(s.intervalOpts)).blockIntervalMs,
            },
        };
    });

    // annotate cases
    const annotateInputs = [
        {
            name: 'basic_and_missing',
            intervalOpts: undefined,
            ticks: [
                { block_number: 100, timestamp: S },
                { block_number: 100, timestamp: S },
                { block_number: 101, timestamp: S },
                { block_number: 102, timestamp: S },
                { block_number: null, timestamp: S + 123 },
                { block_number: 103, timestamp: null },
                { timestamp: S + 2000 },
                { block_number: 104, timestamp: 0 },
            ],
        },
    ];
    const annotateResults = annotateInputs.map((c) => {
        const ticks = cloneJson(c.ticks);
        const bc = c.intervalOpts === undefined ? new BlockClock() : new BlockClock(c.intervalOpts);
        const written = bc.annotate(ticks);
        return {
            name: c.name,
            expected: { written, ticks, stats: { ...bc.stats }, cadence: bc.checkCadence() },
        };
    });

    // constructor guard cases
    const constructCases = [
        { name: 'default', opts: undefined },
        { name: 'string_250', opts: { blockIntervalMs: '250' } },
        { name: 'number_999', opts: { blockIntervalMs: 999 } },
        { name: 'zero', opts: { blockIntervalMs: 0 } },
        { name: 'thousand', opts: { blockIntervalMs: 1000 } },
        { name: 'nan_string', opts: { blockIntervalMs: 'abc' } },
    ];
    const constructResults = constructCases.map((c) => {
        try {
            const bc = c.opts === undefined ? new BlockClock() : new BlockClock(c.opts);
            return { name: c.name, ok: true, blockIntervalMsNumeric: Number(bc.blockIntervalMs), blockIntervalMsRaw: bc.blockIntervalMs };
        } catch (e) {
            return { name: c.name, ok: false, errorMessage: e.message };
        }
    });

    const input = {
        sequences: sequences.map((s) => ({ name: s.name, intervalOpts: s.intervalOpts, calls: s.calls })),
        annotateInputs: annotateInputs.map((c) => ({ name: c.name, intervalOpts: c.intervalOpts, ticks: c.ticks })),
        constructCases: constructCases.map((c) => ({ name: c.name, opts: c.opts })),
        defaultIntervalMs: require(path.join(ROOT, 'src/trading-engine/core/block-clock.js')).DEFAULT_BLOCK_INTERVAL_MS,
    };
    const expected = {
        sequences: sequenceResults,
        annotateResults,
        constructResults,
        notes: 'JS BlockClock retains raw blockIntervalMs property (e.g. "250"); Rust typed BlockClock stores f64 250. Numeric value is asserted (blockIntervalMsNumeric); raw property retention is recorded as blockIntervalMsRaw and not asserted (non-behavioral internal type quirk noted for Lead).',
    };
    return baseDoc('bt-t9-block-clock-001', input, expected, { clockScript: {}, idScript: {} });
}

// ───────────────────────────── 3. tick object / axes ─────────────────────────────

async function buildTickObjectFixture(env) {
    const { BacktestEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));
    const { BlockClock } = require(path.join(ROOT, 'src/trading-engine/core/block-clock.js'));
    const base = Date.UTC(2023, 10, 14, 22, 13, 20); // 1700000000000
    const iso = (ms) => new Date(ms).toISOString();
    const rawRows = [
        {
            id: 10, token_address: '0xaaa', trade_type: 'buy', trader_address: '0xtrader1', sender_address: '0xsender1',
            price_bnb: '1.5e-9', price_usd: '0.000001', bnb_amount: '0.1', token_amount: '100000',
            block_number: 100, block_time: iso(base), tx_hash: '0x' + '1'.repeat(64), log_index: 5,
            price_outlier: false, platform: 'fourmeme', quote_token: null,
        },
        {
            id: 11, token_address: '0xaaa', trade_type: 'sell', trader_address: '0xtrader2', sender_address: null,
            price_bnb: '2e-9', price_usd: null, bnb_amount: '0.2', token_amount: '100000',
            block_number: 100, block_time: iso(base), tx_hash: '0x' + '2'.repeat(64), log_index: 2,
            price_outlier: true, platform: 'fourmeme', quote_token: '0xquote',
        },
        {
            id: 12, token_address: '0xaaa', trade_type: 'buy', trader_address: '0xtrader3', sender_address: '0xsender3',
            price_bnb: 3e-9, price_usd: 0.000002, bnb_amount: 0.3, token_amount: 300000,
            block_number: 99, block_time: iso(base - 500), tx_hash: '0x' + '3'.repeat(64), log_index: 9,
            price_outlier: 'yes', platform: 'fourmeme', quote_token: null,
        },
        {
            id: 13, token_address: '0xbbb', trade_type: 'buy', trader_address: '0xtrader4', sender_address: '0xsender4',
            price_bnb: '4e-9', price_usd: '0.000003', bnb_amount: '0.4', token_amount: '400000',
            block_number: 101, block_time: iso(base + 1500), tx_hash: '0x' + '4'.repeat(64), log_index: 1,
            price_outlier: false, platform: 'flap', quote_token: null,
        },
        {
            id: 14, token_address: '0xbbb', trade_type: 'sell', trader_address: '0xtrader5', sender_address: '0xsender5',
            price_bnb: '5e-9', price_usd: '0.000004', bnb_amount: '0.5', token_amount: '500000',
            block_number: 101, block_time: iso(base + 2000), tx_hash: '0x' + '5'.repeat(64), log_index: 2,
            price_outlier: false, platform: 'flap', quote_token: null,
        },
        {
            id: 15, token_address: '0xbbb', trade_type: 'buy', trader_address: '0xtrader6', sender_address: '0xsender6',
            price_bnb: '6e-9', price_usd: '0.000005', bnb_amount: '0.6', token_amount: '600000',
            block_number: 102, block_time: iso(base + 500), tx_hash: '0x' + '6'.repeat(64), log_index: 1,
            price_outlier: false, platform: 'flap', quote_token: null,
        },
    ];

    async function runLoadCase(name, opts) {
        const logger = makeLogger();
        const eng = Object.create(BacktestEngine.prototype);
        Object.assign(eng, {
            _experimentId: 'exp-bt-t9-tick',
            _experiment: { config: { backtest: { stripSenderAddress: opts.stripSenderAddress === true } } },
            _tokenMeta: new Map([['0xaaa', { symbol: 'A' }], ['0xbbb', { symbol: 'B' }]]),
            _ticks: [],
            _startTimeFilter: opts.startTimeFilter ?? null,
            _endTimeFilter: opts.endTimeFilter ?? null,
            _platforms: ['fourmeme', 'flap'],
            _getClient: () => ({}),
            _loadRawTickRows: async () => rawRows.map((r) => cloneJson(r)),
            logger,
        });
        await BacktestEngine.prototype._loadWssTicks.call(eng);
        return {
            ticks: cloneJson(eng._ticks),
            warnMessages: logger.entries.filter((e) => e.level === 'warn').map((e) => (e.args.length >= 3 && typeof e.args[2] === 'string' ? e.args[2] : e.msg)),
        };
    }

    const loadCases = [
        { name: 'full_chain_order', opts: { stripSenderAddress: false } },
        { name: 'strip_sender', opts: { stripSenderAddress: true } },
        { name: 'window_filter', opts: { stripSenderAddress: false, startTimeFilter: base + 1000, endTimeFilter: base + 2000 } },
        { name: 'zero_window_filter_falsy', opts: { stripSenderAddress: false, startTimeFilter: 0, endTimeFilter: 0 } },
    ];
    const caseResults = [];
    for (const c of loadCases) {
        const out = await runLoadCase(c.name, c.opts);
        caseResults.push({
            name: c.name,
            expected: {
                ticks: out.ticks,
                tickCount: out.ticks.length,
                tsRegressions: out.warnMessages.filter((m) => m.includes('链上真序下 block_time 倒退')).length === 0
                    ? 0
                    : Number((out.warnMessages.find((m) => m.includes('链上真序下 block_time 倒退')) || '').match(/倒退 (\d+) 行/)?.[1] || 0),
                warnMessages: out.warnMessages,
            },
        });
    }

    // axes: block-clock annotate + ensureTicksBlockTime + memPull on loaded full ticks
    const fullTicks = cloneJson(caseResults[0].expected.ticks);
    const bc = new BlockClock();
    const annotated = cloneJson(fullTicks);
    const written = bc.annotate(annotated);
    const ensureInput = cloneJson(fullTicks);
    const { ensureTicksBlockTime, memPullTicksFromIndex } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));
    const ensureCount = ensureTicksBlockTime(ensureInput);
    const byToken = new Map();
    for (const t of cloneJson(fullTicks)) {
        const k = t.token_address.toLowerCase();
        if (!byToken.has(k)) byToken.set(k, []);
        byToken.get(k).push(t);
    }
    const memResult = memPullTicksFromIndex(byToken, '0xAAA', base + 1500);

    const input = {
        rawRows,
        tokenMetaKeys: ['0xaaa', '0xbbb'],
        platforms: ['fourmeme', 'flap'],
        addresses: ['0xaaa', '0xbbb'],
        loadCases: loadCases.map((c) => ({ name: c.name, stripSenderAddress: c.opts.stripSenderAddress === true, startTimeFilter: c.opts.startTimeFilter ?? null, endTimeFilter: c.opts.endTimeFilter ?? null })),
        annotateIntervalOpts: undefined,
        ensureCase: { name: 'loaded_ticks' },
        memPullCase: { token: '0xAAA', anchorMs: base + 1500 },
    };
    const expected = {
        notes: 'Rust load_wss_ticks fake TickQueryClient (cacheEnabled=false) replays the same raw rows; processedDataPoints is not compared here (owned by M2-T4/perf).',
        loadCases: caseResults,
        annotate: {
            written,
            ticks: annotated,
            stats: { ...bc.stats },
            cadence: bc.checkCadence(),
        },
        ensure: {
            expectedCount: ensureCount,
            ticks: ensureInput,
        },
        memPull: {
            rows: cloneJson(memResult.rows),
            anchorTickCount: memResult.anchorTickCount,
            capped: memResult.capped,
            rowIds: memResult.rows.map((r) => r.id ?? null),
        },
    };
    return baseDoc('bt-t9-tick-object-axes-001', input, expected, { clockScript: {}, idScript: {} });
}

// ───────────────────────────── main loop JS harness ─────────────────────────────

function makeMainLoopEngine(input, env) {
    const BE_PATH = path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js');
    const BE = require(BE_PATH);
    const { BacktestEngine } = BE;
    const { TickDebouncer } = require(path.join(ROOT, 'src/trading-engine/core/TickDebouncer.js'));
    const { SellConfirmDebouncer } = require(path.join(ROOT, 'src/trading-engine/core/SellConfirmDebouncer.js'));
    const { sellDebouncerCtorParams } = require(path.join(ROOT, 'src/trading-engine/core/sell-debounce.js'));
    const { createReplayYielder } = require(path.join(ROOT, 'src/trading-engine/core/replay-yield.js'));
    const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
    const flags = input.flags || {};
    const events = [];
    const logger = makeLogger();
    const fakeDb = makeFakeDb();

    // Patch fake DB client so experiment writes emit deterministic stage events.
    const rawFrom = fakeDb.client.from;
    fakeDb.client.from = function (table) {
        const b = rawFrom(table);
        const rawUpdate = b.update.bind(b);
        b.update = (payload) => {
            if (table === 'experiments') {
                if (payload && Object.prototype.hasOwnProperty.call(payload, 'stats')) {
                    events.push('statsWrite');
                } else if (payload && Object.prototype.hasOwnProperty.call(payload, 'status')) {
                    events.push(`status@${payload.status}`);
                }
            }
            return rawUpdate(payload);
        };
        return b;
    };
    dbManager.isInitialized = true;
    dbManager.client = fakeDb.client;
    dbManager.getClient = () => fakeDb.client;

    const faRegisters = [];
    const noteGradCalls = [];
    const emitSuccessQueue = (input.emitSellSuccess || []).slice();
    const factors = input.fa?.factors || {};
    const skipSet = new Set(input.fa?.skipBuild || []);
    const failProcessTick = input.fa?.failProcessTick || null;

    const fa = {
        registerToken(token, info) {
            faRegisters.push({ token, info: cloneJson(info) });
        },
        processTick(tick) {
            if (failProcessTick && tick.token_address === failProcessTick) {
                throw new Error('simulated processTick failure');
            }
            events.push(`processTick@${tick.token_address}`);
        },
        buildFactorMap(addr, ts) {
            events.push(`build@${addr}@${fmtNum(ts)}`);
            if (!Object.prototype.hasOwnProperty.call(factors, addr)) return null;
            return cloneJson(factors[addr]);
        },
        shouldSkipTickBuild(addr, ts) {
            events.push(`skip@${addr}@${fmtNum(ts)}`);
            return skipSet.has(addr);
        },
        getTokenState() { return {}; },
        pruneStaleTokens() { return 0; },
        noteGraduation(evt) {
            noteGradCalls.push({ token: evt.token, fundsBnb: evt.fundsBnb ?? null, quoteToken: evt.quoteToken ?? null });
            events.push(`noteGrad@${evt.token}`);
        },
        getPreFilterSkipped() { return 0; },
        getStats() { return {}; },
        setMarketFeedEnabled() {},
    };

    const pool = new Map();
    for (const p of input.presetPool || []) {
        pool.set(p.token, {
            token: p.token,
            chain: p.chain || 'bsc',
            platform: p.platform || 'fourmeme',
            name: p.name ?? p.symbol ?? '',
            symbol: p.symbol ?? '',
            created_at: p.created_at ?? 0,
            creator_address: p.creator_address ?? null,
            status: p.status || 'monitoring',
        });
    }
    const registeredPool = [];
    const tokenPool = {
        addToken(rec) {
            const addr = rec.token;
            const stored = {
                token: addr,
                chain: rec.chain || 'bsc',
                platform: rec.platform,
                name: rec.name ?? '',
                symbol: rec.symbol ?? '',
                created_at: rec.created_at ?? 0,
                creator_address: rec.creator_address ?? null,
                status: 'monitoring',
            };
            if (!pool.has(addr)) pool.set(addr, stored);
            registeredPool.push({ ...stored });
        },
        getToken(addr) {
            return pool.get(addr) || null;
        },
    };

    const buffer = {
        pendingCount: 0,
        snapshotRows: [],
        tokenRows: [],
        addSnapshotInsert(row) {
            buffer.snapshotRows.push(cloneJson(row));
            buffer.pendingCount++;
            events.push(`snapshot@${row.snapshot_time}`);
        },
        addTokenInsert(row) {
            buffer.tokenRows.push(cloneJson(row));
            buffer.pendingCount++;
        },
        flush: async (expId) => {
            events.push(`flush@${expId}`);
            buffer.pendingCount = 0;
        },
    };

    const eng = Object.create(BacktestEngine.prototype);
    Object.assign(eng, {
        _experimentId: input.experimentId || 'exp-bt-t9',
        _experiment: { config: { backtest: {} } },
        _platforms: input.platforms || ['fourmeme'],
        logger,
        _logger: logger,
        _ticks: (input.ticks || []).map((t) => cloneJson(t)),
        _tokenMeta: new Map(Object.entries(input.meta || {})),
        _seenTokens: new Set(input.preSeen || []),
        _buyingTokens: new Set(input.buyingTokens || []),
        _sellingTokens: new Set(),
        _tokenLocks: new Set(),
        _tokenBlacklist: new Map(),
        _inflightEvals: new Set(),
        _factorAggregator: fa,
        _tokenPool: tokenPool,
        _dataService: { saveToken: async () => true, updateTokenStatus: async () => true },
        _writeBufferEnabled: flags.writeBufferEnabled !== false,
        _writeBuffer: buffer,
        _lastSnapshotTs: null,
        _loopCount: input.loopCount ?? 0,
        _faPruneMaxAgeMs: flags.faPruneMaxAgeMs ?? 0,
        _faPruneIntervalMs: flags.faPruneIntervalMs ?? 300000,
        _lastFaPruneTs: null,
        _faPrunedTotal: 0,
        _tickBuildSkip: flags.tickBuildSkip !== false,
        _dustTickGate: flags.dustTickGate !== false,
        _minTickBnb: flags.minTickBnb ?? 0.001,
        _dustTicksSkipped: 0,
        _stalledSellLegScanEnabled: flags.stalledSellLegScanEnabled === true,
        _stalledScanAfterSec: flags.stalledScanAfterSec ?? 45,
        _lastStalledSellLegScanTs: null,
        _burstCooldown: flags.burstCooldownEnabled === true ? {} : null,
        _lastBurstCdScanTs: null,
        _premiseEnabled: flags.premiseEnabled === true,
        _lastPremiseScanTs: null,
        _premiseFailExitActive: false,
        _stopLossEnabled: flags.stopLossEnabled === true,
        _stopLossScanMs: flags.stopLossScanMs ?? null,
        _lastStopLossScanTs: null,
        _sellDebounceMs: 0,
        _maxSellDebounceMs: flags.maxSellDebounceMs ?? 3500,
        _sellHardExitsEnabled: true,
        _strategyEngine: { getStrategyCount: () => 0, getAllStrategies: () => [] },
        _replayYield: createReplayYielder(),
        _portfolioManager: { getPortfolio: () => ({ totalValue: 100, cashBalance: 100, positions: new Map() }) },
        _portfolioId: 'portfolio_0',
        initialBalance: input.initialBalance ?? 100,
        _narrativeBlockedTokens: new Set(),
        _narrativeCaller: { getMemoryCacheHits: () => 0, getCallStats: () => ({ calls: 0, ms: 0 }) },
        _preBuyCheckService: {
            getPerfStats: () => ({ calls: 0, ms: 0, shortCircuits: 0, earlyMs: 0, parallelMs: 0, evalMs: 0, parHolder: 0, parCluster: 0, parCreator: 0, parStrong: 0, parSameName: 0, labelMs: 0 }),
            earlyParticipantService: {
                getPerfStats: () => ({ calls: 0, ms: 0, fetchMs: 0, replayHits: 0, sniper: { queryMs: 0, batches: 0, queriedAddrs: 0, failures: 0, cached: 0, fullyLoaded: false, preloadedRows: 0 } }),
                getReplayHits: () => 0,
            },
            sameNameTokenService: { getSnapshotStats: () => ({}) },
        },
        _tpaGateService: null,
        _tokenPositionAnalyzer: null,
        _buySignalThrottle: { clear() {} },
        metrics: {
            totalTrades: 0, successfulTrades: 0, failedTrades: 0, totalSignals: 0, executedSignals: 0,
            processedDataPoints: input.processedDataPoints ?? 0,
            debounceFired: 0, debounceSuppressed: 0,
        },
        _isStopped: false,
        _status: 'running',
        _finalStatusSet: false,
        _getClient: () => fakeDb.client,
        _graduationEvents: (input.graduationEvents || []).map((e) => cloneJson(e)),
        _gradEvtIdx: 0,
        _graduatedTokens: new Set(),
        _graduationSoldTokens: new Set(),
    });

    const baseUpdateStatus = BacktestEngine.prototype._updateExperimentStatus;
    eng._updateExperimentStatus = async function (status) {
        env.setStatusCtx({ status, dateCalls: 0 });
        try {
            return await baseUpdateStatus.call(this, status);
        } finally {
            env.setStatusCtx(null);
        }
    };

    eng._registerToken = async function (tick) {
        events.push(`register@${tick.token_address}`);
        return BacktestEngine.prototype._registerToken.call(this, tick);
    };
    eng._scanStalledSellLegs = async (ts) => { events.push(`stall@${fmtNum(ts)}`); };
    eng._scanBurstCooldown = async (ts) => { events.push(`burst@${fmtNum(ts)}`); };
    eng._scanPremiseExit = async (ts) => { events.push(`premise@${fmtNum(ts)}`); };
    eng._scanHoldingsStopLoss = async (ts) => { events.push(`stopLossScan@${fmtNum(ts)}`); };
    eng._premiseObserve = (addr) => { events.push(`premiseObserve@${addr}`); return 'none'; };
    eng._premiseConfirmGate = async () => 'pass';
    eng._firstBlockExitHit = () => null;
    eng._noBuyExitHit = () => null;
    eng._slamNoCoverExitHit = () => null;
    eng._postFillWashExitHit = () => null;
    eng._postFillRtWaveExitHit = () => null;
    eng._stopLossHit = () => null;
    eng._evaluateSellPath = async (token, factors2, tick) => {
        events.push(`sellPath@${token.token}@${fmtNum(tick.timestamp)}`);
        return { success: false };
    };
    eng._emitSellSignal = async (token, strategy, factors2, nowTs) => {
        const next = emitSuccessQueue.length ? emitSuccessQueue.shift() : true;
        const ok = next !== false;
        events.push(`emitSell@${token.token}@${strategy.id}@${fmtNum(nowTs)}@${ok ? 'ok' : 'fail'}`);
        return ok ? { success: true } : { success: false, reason: 'stub sell fail' };
    };
    eng._forceSellAllRemaining = async () => {};
    eng._buyDebouncer = new TickDebouncer({
        debounceMs: flags.signalDebounceMs ?? 200,
        maxWaitMs: flags.signalDebounceMaxWaitMs ?? 1000,
        mode: 'virtual',
        onFire: (tokenAddress, tick, fireTs) => {
            eng.metrics.debounceFired++;
            events.push(`buyFire@${tokenAddress}@${fmtNum(fireTs)}`);
        },
    });
    eng._sellConfirmDebouncer = new SellConfirmDebouncer(sellDebouncerCtorParams('virtual', (tokenAddress, tick, fireTs) => {
        events.push(`sellConfirmFire@${tokenAddress}@${fmtNum(fireTs)}`);
    }));

    return { eng, events, logger, fakeDb, buffer, faRegisters, noteGradCalls, registeredPool, pool };
}

function verifyLogAnchors(loggerEntries, mustContain, mustNotContain) {
    const all = loggerEntries.map((e) => e.msg).join('\n');
    for (const s of mustContain) {
        if (!all.includes(s)) throw new Error(`JS log anchor missing: ${s}`);
    }
    for (const s of mustNotContain) {
        if (all.includes(s)) throw new Error(`JS log anchor unexpectedly present: ${s}`);
    }
}

async function runMainLoopFixture(input, env) {
    const h = makeMainLoopEngine(input, env);
    await require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'))
        .BacktestEngine.prototype._runMainLoop.call(h.eng);
    const eng = h.eng;
    const metrics = {
        totalTrades: eng.metrics.totalTrades,
        successfulTrades: eng.metrics.successfulTrades,
        failedTrades: eng.metrics.failedTrades,
        totalSignals: eng.metrics.totalSignals,
        executedSignals: eng.metrics.executedSignals,
        processedDataPoints: eng.metrics.processedDataPoints,
        debounceFired: eng.metrics.debounceFired,
        debounceSuppressed: eng.metrics.debounceSuppressed,
    };
    return {
        events: h.events.slice(),
        metrics,
        counters: {
            dustTicksSkipped: eng._dustTicksSkipped,
            faPruned: eng._faPrunedTotal,
            preFilterSkipped: eng._factorAggregator.getPreFilterSkipped(),
        },
        faRegisterCalls: cloneJson(h.faRegisters),
        registeredPool: cloneJson(h.registeredPool),
        tokenRows: cloneJson(h.buffer.tokenRows),
        snapshots: cloneJson(h.buffer.snapshotRows),
        experimentsWrites: h.fakeDb.writes.filter((w) => w.table === 'experiments').map((w) => cloneJson(w.payload)),
        finalPendingCount: h.buffer.pendingCount,
        finalStatus: (() => {
            const statuses = h.fakeDb.writes.filter((w) => w.table === 'experiments' && w.payload && w.payload.status).map((w) => w.payload.status);
            return statuses.length ? statuses[statuses.length - 1] : null;
        })(),
        finalStatusSet: eng._finalStatusSet,
        graduatedTokens: [...eng._graduatedTokens],
        graduationSoldTokens: [...eng._graduationSoldTokens],
        gradEvtIdx: eng._gradEvtIdx,
        noteGradCalls: cloneJson(h.noteGradCalls),
        experimentId: eng._experimentId,
        logs: h.logger.entries.map((e) => e.msg),
    };
}

function buildMainLoopStagesInput() {
    const ticks = [
        tickRow('0xaaa', T0 + 100, 1, 1, 0.5),
        tickRow('0xaaa', T0 + 150, 1, 2, 0.0005),
        tickRow('0xaaa', T0 + 400, 2, 1, 0.02),
        tickRow('0xddd', T0 + 500, 3, 1, 0.1),
        tickRow('0xeee', T0 + 600, 4, 1, 0.1),
        tickRow('0xfff', T0 + 700, 5, 1, 0.1),
        tickRow('0xbbb', T0 + 1200, 6, 1, 0.1, { platform: 'flap' }),
        tickRow('0xccc', T0 + 1300, 7, 1, 0.1),
        tickRow('0xaaa', T0 + 31000, 8, 1, 0.1),
    ];
    return {
        experimentId: 'exp-bt-t9-stages',
        initialBalance: 100,
        platforms: ['fourmeme', 'flap'],
        processedDataPoints: 9,
        ticks,
        meta: {
            '0xaaa': metaFull('A'),
            '0xccc': {
                symbol: 'C', name: 'Zero C', platform: 'fourmeme', createdAtSec: 0,
                totalSupply: 500, creator: '0xcreatorC', graduationThresholdBnb: null,
                createTxHash: null, launchPriceBnb: null,
            },
        },
        presetPool: [
            { token: '0xddd', symbol: 'D', name: 'Held D', platform: 'fourmeme', status: 'bought', chain: 'bsc', created_at: 1699999900, creator_address: '0xcreator' },
            { token: '0xeee', symbol: 'E', name: 'Skip E', platform: 'fourmeme', status: 'monitoring', chain: 'bsc' },
            { token: '0xfff', symbol: 'F', name: 'In F', platform: 'fourmeme', status: 'monitoring', chain: 'bsc' },
        ],
        preSeen: ['0xddd', '0xeee', '0xfff'],
        buyingTokens: [],
        fa: {
            factors: {
                '0xddd': { currentPrice: 1.5e-9, profitPercent: 5, holdDuration: 60, graduationProgress: 0.5 },
            },
            skipBuild: ['0xeee'],
            failProcessTick: null,
        },
        graduationEvents: [],
        emitSellSuccess: [],
        flags: {
            signalDebounceMs: 200,
            signalDebounceMaxWaitMs: 1000,
            dustTickGate: true,
            minTickBnb: 0.001,
            tickBuildSkip: true,
            stalledSellLegScanEnabled: true,
            stalledScanAfterSec: 45,
            burstCooldownEnabled: true,
            premiseEnabled: true,
            stopLossEnabled: true,
            stopLossScanMs: 1000,
            faPruneMaxAgeMs: 0,
            faPruneIntervalMs: 300000,
            writeBufferEnabled: true,
            maxSellDebounceMs: 3500,
        },
    };
}

function buildMainLoopGraduationInput() {
    const ticks = [
        tickRow('0xt', T0 + 1000, 1, 1, 0.1),
        tickRow('0xt', T0 + 2000, 2, 1, 0.1),
        tickRow('0xt', T0 + 3000, 3, 1, 0.1),
        tickRow('0xt', T0 + 4000, 4, 1, 0.1),
        tickRow('0xt', T0 + 5000, 5, 1, 0.1),
    ];
    return {
        experimentId: 'exp-bt-t9-grad',
        initialBalance: 100,
        platforms: ['fourmeme'],
        processedDataPoints: 5,
        ticks,
        meta: {
            '0xa': metaFull('A'), '0xb': metaFull('B'), '0xc': metaFull('C'), '0xd': metaFull('D'),
        },
        presetPool: [
            { token: '0xt', symbol: 'T', platform: 'fourmeme', status: 'monitoring', chain: 'bsc' },
            { token: '0xa', symbol: 'A', platform: 'fourmeme', status: 'bought', chain: 'bsc' },
            { token: '0xb', symbol: 'B', platform: 'fourmeme', status: 'monitoring', chain: 'bsc' },
            { token: '0xc', symbol: 'C', platform: 'fourmeme', status: 'bought', chain: 'bsc' },
            { token: '0xd', symbol: 'D', platform: 'fourmeme', status: 'bought', chain: 'bsc' },
        ],
        preSeen: ['0xt'],
        buyingTokens: [],
        fa: {
            factors: {
                '0xt': { currentPrice: 1e-9 },
                '0xa': { currentPrice: 1e-9, graduationProgress: 0.9 },
                '0xc': { currentPrice: 2e-9, graduationProgress: 0.95 },
                '0xd': { currentPrice: 3e-9, graduationProgress: 0.99 },
            },
            skipBuild: [],
            failProcessTick: null,
        },
        graduationEvents: [
            { token: '0xa', tsMs: T0 + 1500, fundsBnb: 10, quoteToken: '0xq' },
            { token: '0xb', tsMs: T0 + 2500, fundsBnb: 11, quoteToken: null },
            { token: '0xc', tsMs: T0 + 3500, fundsBnb: null, quoteToken: null },
            { token: '0xd', tsMs: T0 + 9000, fundsBnb: 12, quoteToken: null },
        ],
        emitSellSuccess: [false, true, true, true],
        flags: {
            signalDebounceMs: 99999999,
            signalDebounceMaxWaitMs: 0,
            dustTickGate: false,
            minTickBnb: 0.001,
            tickBuildSkip: false,
            stalledSellLegScanEnabled: false,
            burstCooldownEnabled: false,
            premiseEnabled: false,
            stopLossEnabled: false,
            faPruneMaxAgeMs: 0,
            writeBufferEnabled: true,
            maxSellDebounceMs: 3500,
        },
    };
}

function buildMainLoopFailedInput() {
    const ticks = [
        tickRow('0xaaa', T0 + 100, 1, 1, 0.1),
        tickRow('0xbbb', T0 + 200, 2, 1, 0.1),
        tickRow('0xaaa', T0 + 300, 3, 1, 0.1),
    ];
    return {
        experimentId: 'exp-bt-t9-failed',
        initialBalance: 100,
        platforms: ['fourmeme'],
        processedDataPoints: 3,
        ticks,
        meta: { '0xaaa': metaFull('A'), '0xbbb': metaFull('B') },
        presetPool: [],
        preSeen: [],
        buyingTokens: [],
        fa: { factors: {}, skipBuild: [], failProcessTick: '0xbbb' },
        graduationEvents: [],
        emitSellSuccess: [],
        flags: {
            signalDebounceMs: 200,
            signalDebounceMaxWaitMs: 1000,
            dustTickGate: false,
            minTickBnb: 0.001,
            tickBuildSkip: true,
            stalledSellLegScanEnabled: false,
            burstCooldownEnabled: false,
            premiseEnabled: false,
            stopLossEnabled: false,
            faPruneMaxAgeMs: 0,
            writeBufferEnabled: true,
            maxSellDebounceMs: 3500,
        },
    };
}

// ───────────────────────────── fixture builders: main loop ─────────────────────────────

async function buildMainLoopStagesFixture(env) {
    const input = buildMainLoopStagesInput();
    const out = await runMainLoopFixture(input, env);
    const logsMustContain = ['📊 开始回放', '✅ 回放完成', '📊 实验终态: completed', '📊 收益统计已写入'];
    const logsMustNotContain = ['❌ 回放执行失败', '[ERROR]', '落库失败'];
    verifyLogAnchors(out.logs.map((msg) => ({ msg })), logsMustContain, logsMustNotContain);
    const expected = {
        events: out.events,
        metrics: out.metrics,
        counters: out.counters,
        faRegisterCalls: out.faRegisterCalls,
        registeredPool: out.registeredPool,
        tokenRows: out.tokenRows,
        snapshots: out.snapshots,
        experimentsWrites: out.experimentsWrites,
        finalPendingCount: out.finalPendingCount,
        finalStatus: out.finalStatus,
        finalStatusSet: out.finalStatusSet,
        logsMustContain,
        logsMustNotContain,
        notes: 'JS oracle: real BacktestEngine._runMainLoop / _registerToken / _createPortfolioSnapshot / _updateExperimentStatus(base) + real ExperimentStatsService(empty) with injected FA/pool/sink stubs; clock frozen. Internal engine._status difference (observed for Lead, not compared): after _runMainLoop JS _status stays running (start() set RUNNING; finally writes DB status only) while Rust ReplayEngine.status becomes completed; DB experimentsWrites and logs match; pending Lead divergence registration (not self-registered).',
    };
    return baseDoc('bt-t9-mainloop-stages-001', input, expected, {
        clockScript: env.buildClockScript(), idScript: {},
    });
}

async function buildMainLoopGraduationFixture(env) {
    const input = buildMainLoopGraduationInput();
    const out = await runMainLoopFixture(input, env);
    const logsMustContain = ['毕业事件驱动全清(回放)', '✅ 回放完成', '📊 实验终态: completed', '📊 收益统计已写入'];
    const logsMustNotContain = ['❌ 回放执行失败', '[ERROR]', '落库失败'];
    verifyLogAnchors(out.logs.map((msg) => ({ msg })), logsMustContain, logsMustNotContain);
    const expected = {
        events: out.events,
        metrics: out.metrics,
        counters: out.counters,
        faRegisterCalls: out.faRegisterCalls,
        registeredPool: out.registeredPool,
        tokenRows: out.tokenRows,
        snapshots: out.snapshots,
        experimentsWrites: out.experimentsWrites,
        finalPendingCount: out.finalPendingCount,
        finalStatus: out.finalStatus,
        finalStatusSet: out.finalStatusSet,
        graduatedTokens: out.graduatedTokens,
        graduationSoldTokens: out.graduationSoldTokens,
        gradEvtIdx: out.gradEvtIdx,
        noteGradCalls: out.noteGradCalls,
        logsMustContain,
        logsMustNotContain,
        notes: 'Graduation consume: retry-on-fail (no pointer advance), monitoring token mark-only, tail drain Infinity; real JS _consumeGraduationEvents + _emitGraduationSell + per-token build/sell hooks. Internal engine._status difference same as stages fixture (not compared; DB writes match; pending Lead divergence registration).',
    };
    return baseDoc('bt-t9-mainloop-graduation-001', input, expected, {
        clockScript: env.buildClockScript(), idScript: {},
    });
}

async function buildMainLoopFailedFixture(env) {
    const input = buildMainLoopFailedInput();
    const out = await runMainLoopFixture(input, env);
    const logsMustContain = ['❌ 回放执行失败: simulated processTick failure', '📊 实验终态: failed'];
    const logsMustNotContain = ['收益统计已写入', '✅ 回放完成', '📊 实验终态: completed'];
    verifyLogAnchors(out.logs.map((msg) => ({ msg })), logsMustContain, logsMustNotContain);
    const expected = {
        events: out.events,
        metrics: out.metrics,
        counters: out.counters,
        faRegisterCalls: out.faRegisterCalls,
        registeredPool: out.registeredPool,
        tokenRows: out.tokenRows,
        snapshots: out.snapshots,
        experimentsWrites: out.experimentsWrites,
        finalPendingCount: out.finalPendingCount,
        finalStatus: out.finalStatus,
        finalStatusSet: out.finalStatusSet,
        errorMessage: 'simulated processTick failure',
        logsMustContain,
        logsMustNotContain,
        notes: 'Replay internal failure: catch swallows, finalStatus failed (payload without stopped_at), no stats write, pending buffer not flushed; JS exit semantics covered by m2_t4 tests. Internal engine._status difference same as stages fixture (not compared; DB writes match; pending Lead divergence registration).',
    };
    return baseDoc('bt-t9-mainloop-failed-001', input, expected, {
        clockScript: env.buildClockScript(), idScript: {},
    });
}

// ───────────────────────────── fixture builder: stop semantics ─────────────────────────────

async function buildStopFixture(env) {
    const cases = [
        { name: 'already_final', experimentId: 'exp-bt-t9-stop-final', finalStatusSet: true, isStopped: false, pendingCount: 2, tokenMetaKeys: [], loopCount: 0 },
        { name: 'mid_run_empty', experimentId: 'exp-bt-t9-stop-mid0', finalStatusSet: false, isStopped: false, pendingCount: 0, tokenMetaKeys: ['0xa'], loopCount: 0 },
        { name: 'mid_run_pending_flush', experimentId: 'exp-bt-t9-stop-mid3', finalStatusSet: false, isStopped: false, pendingCount: 3, tokenMetaKeys: ['0xa', '0xb'], loopCount: 2 },
        { name: 'already_stopped_with_pending', experimentId: 'exp-bt-t9-stop-stopped', finalStatusSet: false, isStopped: true, pendingCount: 1, tokenMetaKeys: ['0xa'], loopCount: 1 },
    ];
    const expectedCases = [];
    for (const c of cases) {
        const input = {
            experimentId: c.experimentId,
            initialBalance: 100,
            platforms: ['fourmeme'],
            processedDataPoints: 0,
            ticks: [],
            meta: {},
            presetPool: [],
            preSeen: [],
            fa: { factors: {}, skipBuild: [], failProcessTick: null },
            graduationEvents: [],
            emitSellSuccess: [],
            flags: { writeBufferEnabled: true },
        };
        const h = makeMainLoopEngine(input, env);
        const eng = h.eng;
        eng._finalStatusSet = c.finalStatusSet;
        eng._isStopped = c.isStopped;
        eng._status = 'running';
        eng._loopCount = c.loopCount;
        eng._tokenMeta = new Map(c.tokenMetaKeys.map((k) => [k, {}]));
        h.buffer.pendingCount = c.pendingCount;
        const clockStart = env.clockEvents.length;
        await eng.stop();
        const caseClockScript = env.buildClockScriptFrom(env.clockEvents.slice(clockStart));
        const snapshots = cloneJson(h.buffer.snapshotRows);
        const experimentsWrites = h.fakeDb.writes.filter((w) => w.table === 'experiments').map((w) => cloneJson(w.payload));
        const logs = h.logger.entries.map((e) => e.msg);
        const logsMustContain = c.finalStatusSet
            ? ['回放已终态，停机信号仅置本地标志']
            : (c.isStopped ? [] : ['引擎停止']);
        const logsMustNotContain = c.finalStatusSet || c.isStopped ? ['引擎停止'] : [];
        verifyLogAnchors(h.logger.entries, logsMustContain, logsMustNotContain);
        expectedCases.push({
            name: c.name,
            experimentId: c.experimentId,
            events: h.events.slice(),
            snapshots,
            experimentsWrites,
            finalPendingCount: h.buffer.pendingCount,
            isStopped: eng._isStopped,
            status: eng._status,
            finalStatusSet: eng._finalStatusSet,
            clockScript: caseClockScript,
            logsMustContain,
            logsMustNotContain,
        });
    }
    const input = {
        cases: cases.map((c) => ({
            name: c.name,
            experimentId: c.experimentId,
            finalStatusSet: c.finalStatusSet,
            isStopped: c.isStopped,
            pendingCount: c.pendingCount,
            tokenMetaKeys: c.tokenMetaKeys,
            loopCount: c.loopCount,
        })),
    };
    return baseDoc('bt-t9-stop-semantics-001', input, { cases: expectedCases }, {
        clockScript: env.buildClockScript(), idScript: {},
        notes: 'stop() finalStatusSet early-return / mid-run flush→super.stop(snapshot+stopped) / already-stopped guard; real JS stop() with frozen clock + base _updateExperimentStatus + real _createPortfolioSnapshot. Per-case clockScript is separate (each case uses a fresh ScriptedClock in Rust); top-level clockScript is the aggregate.',
    });
}

// ───────────────────────────── generation / output ─────────────────────────────

async function generateAll() {
    const docs = [];
    docs.push(await withDeterministicEnv((env) => buildPureFixture(env)));
    docs.push(await withDeterministicEnv((env) => buildBlockClockFixture(env)));
    docs.push(await withDeterministicEnv((env) => buildTickObjectFixture(env)));
    docs.push(await withDeterministicEnv((env) => buildMainLoopStagesFixture(env)));
    docs.push(await withDeterministicEnv((env) => buildMainLoopGraduationFixture(env)));
    docs.push(await withDeterministicEnv((env) => buildMainLoopFailedFixture(env)));
    docs.push(await withDeterministicEnv((env) => buildStopFixture(env)));
    const { generateCoverageDocs } = require('./record-backtest-coverage.cjs');
    docs.push(...await withDeterministicEnv(() => generateCoverageDocs(ROOT, baseDoc)));
    return docs;
}

function matchesOnly(doc, only) {
    if (!only) return true;
    return doc.fixtureId === only || doc.fixtureId.startsWith(only);
}

function buildArtifacts(docs, only) {
    const generated = [];
    const seen = new Set();
    for (const doc of docs) {
        if (seen.has(doc.fixtureId)) throw new Error(`duplicate fixture id ${doc.fixtureId}`);
        seen.add(doc.fixtureId);
        const selected = matchesOnly(doc, only);
        const filePath = path.join(ARGS.out, `${doc.fixtureId}.json`);
        let text, bytes, entry, write;
        if (selected) {
            text = jsonText(doc);
            bytes = Buffer.from(text, 'utf8');
            entry = {
                id: doc.fixtureId,
                file: `${doc.fixtureId}.json`,
                sha256: sha256(bytes),
                slice: doc.slice,
                expectMode: doc.expectMode,
                coverage: doc.coverage,
            };
            write = true;
        } else {
            if (!fs.existsSync(filePath)) {
                throw new Error(`--only: unselected fixture missing on disk: ${filePath} (run full recording first)`);
            }
            bytes = fs.readFileSync(filePath);
            text = bytes.toString('utf8');
            const existing = JSON.parse(text);
            entry = {
                id: existing.fixtureId,
                file: `${existing.fixtureId}.json`,
                sha256: sha256(bytes),
                slice: existing.slice,
                expectMode: existing.expectMode,
                coverage: existing.coverage,
            };
            write = false;
        }
        generated.push({ doc, text, bytes, entry, write });
    }
    // Byte-order sort (locale-independent) so the index bytes are identical
    // across TZ/LANG/cwd environments.
    const entries = generated.map((g) => g.entry).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const index = {
        schemaVersion: 1,
        generatedBy: GENERATED_BY,
        slice: 'M2-T9',
        baselineCommit: BASELINE_COMMIT,
        locale: 'C.UTF-8',
        tz: 'UTC',
        versions: { ...VERSIONS },
        fixtures: entries,
    };
    return {
        generated,
        writeSet: generated.filter((g) => g.write),
        entries,
        indexText: jsonText(index),
    };
}

async function main() {
    const docsAll = await generateAll();
    if (ARGS.only && !docsAll.some((d) => matchesOnly(d, ARGS.only))) {
        console.error(`[record-backtest] --only: no fixture matches ${JSON.stringify(ARGS.only)} (known: ${docsAll.map((d) => d.fixtureId).join(', ')})`);
        process.exit(1);
    }
    const artifacts = buildArtifacts(docsAll, ARGS.only);
    if (ARGS.check) {
        const errs = [];
        for (const g of artifacts.writeSet) {
            const p = path.join(ARGS.out, `${g.doc.fixtureId}.json`);
            if (!fs.existsSync(p)) { errs.push(`missing fixture: ${g.doc.fixtureId}.json`); continue; }
            const cur = fs.readFileSync(p, 'utf8');
            if (cur !== g.text) errs.push(`fixture drift: ${g.doc.fixtureId}.json`);
        }
        const idxP = path.join(ARGS.out, 'index.json');
        if (!fs.existsSync(idxP) || fs.readFileSync(idxP, 'utf8') !== artifacts.indexText) errs.push('index.json drift');
        if (!ARGS.only && fs.existsSync(ARGS.out)) {
            const indexed = new Set(artifacts.entries.map((e) => e.file));
            for (const f of fs.readdirSync(ARGS.out).filter((x) => x.endsWith('.json'))) {
                if (f === 'index.json') continue;
                if (!indexed.has(f)) errs.push(`unindexed fixture file: ${f}`);
            }
        }
        if (errs.length) {
            console.error('[record-backtest] --check FAILED:');
            for (const e of errs) console.error(`  - ${e}`);
            process.exit(1);
        }
        console.log(`[record-backtest] --check OK: ${artifacts.writeSet.length}${ARGS.only ? ' selected' : ' generated'} fixtures, index byte-identical (index ${artifacts.entries.length})`);
        return;
    }
    fs.mkdirSync(ARGS.out, { recursive: true });
    for (const g of artifacts.writeSet) {
        fs.writeFileSync(path.join(ARGS.out, `${g.doc.fixtureId}.json`), g.text, 'utf8');
    }
    fs.writeFileSync(path.join(ARGS.out, 'index.json'), artifacts.indexText, 'utf8');
    console.log(`[record-backtest] wrote ${artifacts.writeSet.length}${ARGS.only ? ' selected' : ' generated'} fixtures + index (${artifacts.entries.length}) → ${path.relative(ROOT, ARGS.out)}/`);
}

main().catch((e) => {
    console.error(e && e.stack || e);
    process.exit(1);
});
