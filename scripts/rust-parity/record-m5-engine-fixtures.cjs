#!/usr/bin/env node
'use strict';
/**
 * M5-T9 engine fixture recorder (JS oracle; zero DB / zero network).
 *
 * Writes `rust/fixtures/engine/fixtures/eng-*.json` (schema `m5-engine-case/v1`,
 * abstract-engine-mechanisms.md §13.3) + `index.json` (sha256) + `coverage.json`.
 *
 * Every expected value in this file is produced by executing the real JS module
 * (require repo source with in-memory stubs, never DB/network/wall-clock):
 *   - pointType / sellPointType classification: real PT333 / SPT8 registries
 *     (`src/market-analysis/point-type-router.js`, `sell-point-type-router.js`)
 *   - 119 gate arms: real `evaluateFactorPreBuy` (`factor-pre-buy-check.js`)
 *   - 490 factor keys: real `FourMemeFactorAggregator#getFactorKeys()` +
 *     `buildFactorValuesForTimeSeries` (`FactorBuilder.js`)
 *   - trader/support pure slices: real assertMinOut / BaseTrader gas / Flap tax /
 *     PCS V2 pure helpers / FourMeme ABI (ethers Interface) / decimal.js /
 *     ObservationSignalService.evaluateCore / CryptoUtils / isEvmPlainPrivateKey
 *   - engine scenarios: real FourMemeWssTradingEngine methods with stubs
 *     (`_liveRecordTrade` + real PortfolioManager; `_consumeManualTrades` with a
 *     fake dbManager client) — clock/Date frozen to a fixed virtual instant.
 *
 * Usage:
 *   node scripts/rust-parity/record-m5-engine-fixtures.cjs [--out <dir>]
 *        [--only <id|prefix|area>] [--check]
 *   --check: recompute everything in memory and compare byte-for-byte with the
 *            files on disk (fixtures + index + coverage); writes nothing.
 *
 * Determinism rules: TZ=UTC, frozen Date during scenarios, fixed salt/iv for
 * crypto encrypt vectors, no host paths in fixture payloads.
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'engine');
const GENERATED_BY = 'scripts/rust-parity/record-m5-engine-fixtures.cjs';
const SCHEMA = 'm5-engine-case/v1';

// ───────────────────────────── args ─────────────────────────────

function parseArgs(argv) {
    const out = { out: DEFAULT_OUT, check: false, only: null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--check') out.check = true;
        else if (a === '--out') out.out = path.resolve(argv[++i]);
        else if (a === '--only') out.only = argv[++i];
        else if (a === '--help' || a === '-h') {
            console.log('usage: node scripts/rust-parity/record-m5-engine-fixtures.cjs [--out <dir>] [--only <id|prefix|area>] [--check]');
            process.exit(0);
        } else {
            console.error(`unknown argument: ${a}`);
            process.exit(2);
        }
    }
    return out;
}

const ARGS = parseArgs(process.argv.slice(2));
const OUT_DIR = ARGS.out;
const FIX_DIR = path.join(OUT_DIR, 'fixtures');

// ───────────────────────────── helpers ─────────────────────────────

function sha256(buf) {
    return nodeCrypto.createHash('sha256').update(buf).digest('hex');
}
function readJson(p) {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}
function jsonText(v) {
    return JSON.stringify(v, null, 2) + '\n';
}
function sortedKeys(obj) {
    const out = {};
    for (const k of Object.keys(obj).sort()) out[k] = obj[k];
    return out;
}
function normCoverage(c = {}) {
    return {
        pointTypes: (c.pointTypes || []).slice(),
        sellPointTypes: (c.sellPointTypes || []).slice(),
        gateArms: (c.gateArms || []).slice(),
        factorKeys: (c.factorKeys || []).slice(),
    };
}
function emptyCoverage() {
    return normCoverage();
}

/** Run `fn` with a frozen Date (Date.now + new Date() with no args). */
async function withFrozenDate(ms, fn) {
    const RealDate = global.Date;
    class FrozenDate extends RealDate {
        constructor(...args) {
            if (args.length === 0) super(ms);
            else super(...args);
        }
        static now() { return ms; }
    }
    global.Date = FrozenDate;
    try {
        return await fn();
    } finally {
        global.Date = RealDate;
    }
}

/** Stub dbManager before requiring engine modules; fail loud on accidental DB use. */
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
function setDbClient(client) {
    dbManager.isInitialized = true;
    dbManager.client = client;
    dbManager.getClient = () => dbManager.client;
}
setDbClient({
    from(table) {
        throw new Error(`recorder: unexpected DB access on table ${table}`);
    },
});

// ───────────────────────────── fixture loaders ─────────────────────────────

const codec = require('./core-fixture-codec.cjs');

const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'));
const { assertMinOut } = require(path.join(ROOT, 'src/trading-engine/traders/core/preTradeCheck'));
const BaseTrader = require(path.join(ROOT, 'src/trading-engine/traders/core/BaseTrader'));
const FlapPortalTrader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/FlapPortalTrader'));
const PancakeSwapV2Trader = require(path.join(ROOT, 'src/trading-engine/traders/implementations/PancakeSwapV2Trader'));
const { ethers } = require('ethers');
const Decimal = require(path.join(ROOT, 'node_modules/decimal.js'));
const { ObservationSignalService } = require(path.join(ROOT, 'src/trading-engine/core/ObservationSignalService'));
const { CryptoUtils } = require(path.join(ROOT, 'src/utils/CryptoUtils'));
const { isEvmPlainPrivateKey } = require(path.join(ROOT, 'src/web/services/ExecutorService'));

const MATRIX = readJson(path.join(ROOT, 'docs/rust-migration/pointtype-arm-matrix.json'));
const PT_TRUTH = readJson(path.join(ROOT, 'rust/fixtures/analysis/point-type/classify_point_truth.json'));
const SPT_TRUTH = readJson(path.join(ROOT, 'rust/fixtures/analysis/point-type/classify_sell_truth.json'));
const FACTOR_CHECK_DIR = path.join(ROOT, 'rust/fixtures/analysis/factor-checks');

const T0 = Date.UTC(2023, 10, 14, 22, 13, 20); // 1700000000000
const iso = (ms) => new Date(ms).toISOString();

function fixtureDoc({ id, description, areas, tags, kind, oracle = 'js', input, script, expect, coverage, sourceTest }) {
    const doc = {
        schema: SCHEMA,
        id,
        description,
    };
    if (sourceTest) doc.sourceTest = sourceTest;
    if (kind) doc.kind = kind;
    doc.areas = areas.slice();
    doc.oracle = oracle;
    doc.input = input;
    doc.script = script;
    doc.expect = expect;
    doc.coverage = normCoverage(coverage);
    doc.tags = (tags || []).slice();
    return doc;
}

function moduleFixture({ id, description, target, calls, coverage, tags, areas, sourceTest }) {
    const script = [];
    const outputs = {};
    for (const c of calls) {
        script.push({ op: 'module_call', id: c.id, target: target, args: c.args });
        outputs[c.id] = c.expected;
    }
    return fixtureDoc({
        id,
        description,
        areas: areas || ['module_contract'],
        tags: tags || ['module-contract'],
        kind: 'module_contract',
        sourceTest,
        input: { module_calls: calls.map((c) => ({ id: c.id, target, args: c.args })) },
        script,
        expect: { exit: 'ok', outputs },
        coverage,
    });
}

// ───────────────────────────── 1. pointType fixtures (29) ─────────────────────────────

function genPointTypeFixtures() {
    const out = [];
    for (const pt of PTR.POINT_TYPES) {
        const id = pt.id;
        const op = PT_TRUTH.ops.find((o) => o.targetType === id && o.kind === 'hit');
        if (!op) throw new Error(`no hit op for pointType ${id}`);
        const activeById = op.activeByIdRef
            ? PT_TRUTH.activeTables[op.activeByIdRef]
            : (op.activeById || null);
        if (op.activeByIdRef && !activeById) throw new Error(`missing active table ${op.activeByIdRef}`);
        const factors = op.factors;
        const expected = PTR.classifyPointType(factors, activeById);
        if (!expected || expected.type !== id) {
            throw new Error(`pointType oracle mismatch for ${id}: got ${expected && expected.type}`);
        }
        const fid = `eng-pt-${id}-001`;
        out.push(fixtureDoc({
            id: fid,
            description: `pointType ${id} classification (real JS PT333 classifyPointType; active table ${op.activeByIdRef || 'default'})`,
            areas: ['point_type'],
            tags: ['point-type', 'pt333', 'coverage'],
            kind: 'point_type_classify',
            sourceTest: 'rust/fixtures/analysis/point-type/classify_point_truth.json + _test_point_type_router',
            input: { active_by_id: activeById, factors },
            script: [{ op: 'classify_point_type', id: 'pt', factors, active_by_id: activeById }],
            expect: { exit: 'ok', outputs: { pt: expected } },
            coverage: { pointTypes: [id] },
        }));
    }
    return out;
}

// ───────────────────────────── 2. sellPointType fixtures (7) ─────────────────────────────

function genSellPointTypeFixtures() {
    const out = [];
    for (const spt of SPTR.SELL_POINT_TYPES) {
        const id = spt.id;
        // Prefer a plain-object factor op whose real JS classification is `id`.
        let picked = null;
        for (const op of SPT_TRUTH.ops) {
            const factors = codec.decode(op.factors);
            if (!factors || typeof factors !== 'object' || Array.isArray(factors)) continue;
            let rt;
            try { rt = JSON.parse(JSON.stringify(factors)); } catch { continue; }
            if (rt === null || typeof rt !== 'object' || JSON.stringify(rt) !== JSON.stringify(factors)) continue;
            const res = SPTR.classifySellPointType(rt);
            if (res && res.type === id) { picked = { factors: rt, expected: res }; break; }
        }
        if (!picked) throw new Error(`no plain-object SPT fixture factors for ${id}`);
        const fid = `eng-spt-${id}-001`;
        out.push(fixtureDoc({
            id: fid,
            description: `sellPointType ${id} classification (real JS SPT8 classifySellPointType)`,
            areas: ['sell_point_type'],
            tags: ['sell-point-type', 'spt8', 'coverage'],
            kind: 'sell_point_type_classify',
            sourceTest: 'rust/fixtures/analysis/point-type/classify_sell_truth.json + _test_sell_point_type_router',
            input: { factors: picked.factors },
            script: [{ op: 'classify_sell_point_type', id: 'spt', factors: picked.factors }],
            expect: { exit: 'ok', outputs: { spt: picked.expected } },
            coverage: { sellPointTypes: [id] },
        }));
    }
    return out;
}

// ───────────────────────────── 3. gate arm fixtures (119) ─────────────────────────────

function loadFactorCheckFixtures() {
    const out = [];
    for (const file of fs.readdirSync(FACTOR_CHECK_DIR).filter((f) => f.endsWith('.json') && f !== 'index.json').sort()) {
        const d = readJson(path.join(FACTOR_CHECK_DIR, file));
        for (const fx of d.fixtures || []) {
            out.push({ file, fixtureId: fx.id, ops: fx.ops || [], expect: fx.expect || {} });
        }
    }
    return out;
}

function armSummary(res) {
    const gates = Array.isArray(res.gates) ? res.gates : [];
    const uniq = [];
    for (const g of gates) if (g && typeof g.id === 'string' && !uniq.includes(g.id)) uniq.push(g.id);
    return {
        pass: res.pass === true,
        reason: res.reason === undefined ? null : res.reason,
        arms: (res.arms || []).slice(),
        rawHits: (res.rawHits || []).slice(),
        gateIds: uniq,
    };
}

function genArmFixtures() {
    const all = loadFactorCheckFixtures();
    const out = [];
    for (const code of MATRIX.gateArms.codes) {
        let picked = null;
        for (const fx of all) {
            for (const o of fx.ops) {
                if (o.op !== 'fp.evaluateSummary') continue;
                const exp = fx.expect[o.expectId];
                if (!exp) continue;
                const rowId = exp.row && exp.row.id;
                const ids = new Set([...(exp.arms || []), ...(exp.rawHits || [])]);
                if (rowId) ids.add(rowId);
                if (exp.row && exp.row.code) ids.add(exp.row.code);
                if (!ids.has(code)) continue;
                const input = codec.decode(o.input);
                const args = input.args || [];
                if (args.length < 2) continue;
                const snapshot = args[0];
                const opts = args[1];
                if (o.input && JSON.stringify(o.input).includes('$js')) continue; // keep plain JSON
                const res = FP.evaluateFactorPreBuy(snapshot, opts);
                const summary = armSummary(res);
                const related = summary.gateIds.includes(code)
                    || summary.arms.includes(code)
                    || summary.rawHits.includes(code);
                if (!related) continue;
                picked = { file: fx.file, fixtureId: fx.fixtureId, expectId: o.expectId, snapshot, opts, summary };
                break;
            }
            if (picked) break;
        }
        if (!picked) throw new Error(`no representative JS op for arm ${code}`);
        const fid = `eng-arm-${code}-001`;
        out.push(fixtureDoc({
            id: fid,
            description: `gate arm ${code} evaluation (real JS evaluateFactorPreBuy; ${picked.file} ${picked.expectId})`,
            areas: ['gate_arm'],
            tags: ['gate-arm', 'fp183', 'coverage'],
            kind: 'arm_evaluate',
            sourceTest: `rust/fixtures/analysis/factor-checks/${picked.file}#${picked.expectId}`,
            input: { snapshot: picked.snapshot, opts: picked.opts },
            script: [{ op: 'arm_evaluate', id: 'arm', snapshot: picked.snapshot, opts: picked.opts }],
            expect: { exit: 'ok', outputs: { arm: picked.summary } },
            coverage: { gateArms: [code] },
        }));
    }
    return out;
}

// ───────────────────────────── 4. factor key fixture (490) ─────────────────────────────

function genKeyFixture() {
    const keys = [...new FA({}).getFactorKeys()].sort();
    const matrixKeys = MATRIX.factorKeys.keys.slice().sort();
    if (keys.length !== 490 || JSON.stringify(keys) !== JSON.stringify(matrixKeys)) {
        throw new Error(`getFactorKeys mismatch: len=${keys.length}`);
    }
    // Deterministic fire-map-like input carrying every FA key plus the two
    // shadow keys explicitly emitted by buildFactorValuesForTimeSeries.
    const input = {};
    const baseVal = (i) => (i % 2 === 0 ? i : (i % 3)); // mix integers
    keys.forEach((k, i) => { input[k] = baseVal(i); });
    const shadows = ['cheatFamousDominancePct', 'cheatFamousDominance'];
    for (const s of shadows) input[s] = null;
    // Explicit mappings in FactorBuilder copy firstPrice into collectionPrice/launchPrice.
    input.firstPrice = 1e-6;
    input.collectionPrice = 1e-6;
    input.launchPrice = 1e-6;
    input.age = 2;
    input.currentPrice = 2e-6;
    // Put input keys in the real FactorBuilder output order so passthrough
    // preserves order and values on both sides.
    const firstPass = JSON.parse(JSON.stringify(FactorBuilder.buildFactorValuesForTimeSeries(input)));
    const ordered = {};
    for (const k of Object.keys(firstPass)) ordered[k] = k in input ? input[k] : firstPass[k];
    const out = JSON.parse(JSON.stringify(FactorBuilder.buildFactorValuesForTimeSeries(ordered)));
    for (const k of keys) {
        if (!(k in out)) throw new Error(`trendFactors lost key ${k}`);
    }
    for (const k of Object.keys(ordered)) {
        if (!Object.is(ordered[k], out[k])) throw new Error(`trendFactors value drift for ${k}`);
    }
    return [fixtureDoc({
        id: 'eng-key-trend-factors-001',
        description: 'trendFactors full pass-through for all 490 FA factor keys + 2 explicit shadow keys (real JS FactorBuilder)',
        areas: ['factor_keys'],
        tags: ['factor-keys', 'trend-factors', 'coverage'],
        kind: 'module_contract',
        sourceTest: 'rust/fixtures/fa/t4e/fa-t4e-keys-001.json + FactorBuilder.buildFactorValuesForTimeSeries',
        input: { module_calls: [{ id: 'tf', target: 'engine.trend_factors', args: { factors: ordered } }] },
        script: [{ op: 'module_call', id: 'tf', target: 'engine.trend_factors', args: { factors: ordered } }],
        expect: { exit: 'ok', outputs: { tf: out } },
        coverage: { factorKeys: keys },
    })];
}

// ───────────────────────────── 5. module contract fixtures ─────────────────────────────

function genPreTradeCheckFixture() {
    const Q = (s) => {
        // ethers.parseUnits(s, 18) as a decimal string (no BigInt in fixture JSON).
        return ethers.parseUnits(String(s), 18).toString();
    };
    const rawCases = [
        { name: 'pass_ratio_0_6', args: { expectedOut: '100', decimals: 18, quoteOutRaw: Q('60'), minOutRatio: 0.5, context: 't' } },
        { name: 'boundary_ratio_0_5', args: { expectedOut: '100', decimals: 18, quoteOutRaw: Q('50'), minOutRatio: 0.5, context: 't' } },
        { name: 'reject_ratio_0_499', args: { expectedOut: '100', decimals: 18, quoteOutRaw: Q('49.9'), minOutRatio: 0.5, context: 't' } },
        { name: 'burnie_ratio_0_001410', args: { expectedOut: '98855', decimals: 18, quoteOutRaw: Q('139.34'), minOutRatio: 0.5, context: 'sellToken 0xabc' } },
        { name: 'missing_expected_out', args: { decimals: 18, quoteOutRaw: Q('50'), minOutRatio: 0.5, context: 't' } },
        { name: 'null_expected_out', args: { expectedOut: null, decimals: 18, quoteOutRaw: Q('50'), minOutRatio: 0.5, context: 't' } },
        { name: 'invalid_expected_out', args: { expectedOut: '0', decimals: 18, quoteOutRaw: Q('50'), minOutRatio: 0.5, context: 't' } },
        { name: 'invalid_decimals', args: { expectedOut: '100', decimals: 19, quoteOutRaw: Q('50'), minOutRatio: 0.5, context: 't' } },
        { name: 'invalid_min_out_ratio', args: { expectedOut: '100', decimals: 18, quoteOutRaw: Q('50'), minOutRatio: 0, context: 't' } },
        { name: 'zero_quote', args: { expectedOut: '100', decimals: 18, quoteOutRaw: '0', minOutRatio: 0.5, context: 't' } },
    ];
    const calls = rawCases.map((c, i) => {
        let expected;
        try {
            const r = assertMinOut({ ...c.args });
            expected = { ok: true, ratio: r.ratio, quoteOutUi: r.quoteOutUi };
        } catch (e) {
            expected = { ok: false, error: e.message };
        }
        return { id: `c${i + 1}`, args: c.args, expected };
    });
    return [moduleFixture({
        id: 'eng-live-pre-trade-check-001',
        description: 'assertMinOut pure L1 pre-trade guard (pass/boundary/reject/BURNIE/error branches; real JS preTradeCheck)',
        target: 'traders.assert_min_out',
        calls,
        tags: ['live', 'pre-trade-check'],
        sourceTest: 'test/_test_live_hardening.cjs [1]',
    })];
}

function mkGasTrader({ feeDataGasPrice = null, feeDataThrows = false, estimate = null, estimateThrows = false, gasStrategy, maxGasPrice = 10, multiplier, minGwei }) {
    const t = Object.create(BaseTrader.prototype);
    t.log = () => {};
    t.gasStrategy = gasStrategy || 'dynamic';
    t.tradingConfig = { maxGasPrice };
    t.wallet = { address: '0x' + 'ab'.repeat(20) };
    if (multiplier !== undefined) t.gasBidMultiplier = multiplier;
    if (minGwei !== undefined) t.gasBidMinGwei = minGwei;
    t.provider = {
        getFeeData: async () => {
            if (feeDataThrows) throw new Error('fee rpc down');
            return { gasPrice: feeDataGasPrice, maxFeePerGas: null, maxPriorityFeePerGas: null };
        },
        estimateGas: async () => {
            if (estimateThrows) throw new Error('estimate rpc down');
            return estimate;
        },
    };
    return t;
}

async function genGasFixture() {
    const gwei = (n) => ethers.parseUnits(String(n), 'gwei');
    const calls = [];
    let ci = 0;
    const add = (target, args, expected) => calls.push({ id: `c${++ci}`, target, args, expected });

    // _applyGasBid pure
    for (const [chain, max, mult, min] of [
        [gwei(0.05), gwei(10), 4, 0.2],
        [gwei(0.1), gwei(10), 4, 0.2],
        [gwei(3), gwei(10), 4, 0.2],
        [gwei(0.05), gwei(10), 0, 0],
        [gwei(5), gwei(3), 0, 0],
    ]) {
        const t = mkGasTrader({ multiplier: mult, minGwei: min });
        const out = t._applyGasBid(chain, max).toString();
        add('traders.apply_gas_bid', { chainPriceWei: chain.toString(), maxWei: max.toString(), multiplier: mult, minGwei: min }, { wei: out });
    }

    // _resolveGasPrice
    const priceCases = [
        { feeDataGasPrice: gwei(3) },
        { feeDataGasPrice: gwei(50) },
        { feeDataThrows: true },
        { feeDataGasPrice: gwei(0.5) },
        { feeDataGasPrice: gwei(0.005) },
        { feeDataGasPrice: null },
        { feeDataGasPrice: gwei(0.05), multiplier: 4, minGwei: 0.2 },
        { feeDataGasPrice: gwei(0.1), multiplier: 4, minGwei: 0.2 },
        { feeDataGasPrice: gwei(3), multiplier: 4, minGwei: 0.2 },
        { feeDataGasPrice: gwei(0.05), multiplier: 0, minGwei: 0 },
        { feeDataGasPrice: gwei(0.05), gasStrategy: 'pinned', multiplier: 4, minGwei: 0.2 },
    ];
    for (const pc of priceCases) {
        const t = mkGasTrader(pc);
        const out = (await t._resolveGasPrice(10)).toString();
        add('traders.resolve_gas_price', {
            feeDataGasPriceWei: pc.feeDataGasPrice == null ? null : pc.feeDataGasPrice.toString(),
            feeDataThrows: !!pc.feeDataThrows,
            maxArgGwei: 10,
            tradingMaxGwei: 10,
            gasStrategy: pc.gasStrategy || 'dynamic',
            multiplier: pc.multiplier === undefined ? 0 : pc.multiplier,
            minGwei: pc.minGwei === undefined ? 0 : pc.minGwei,
        }, { wei: out });
    }
    // maxGasPrice argument omitted → fallback tradingConfig.maxGasPrice
    {
        const t = mkGasTrader({ feeDataGasPrice: gwei(50) });
        const out = (await t._resolveGasPrice(undefined)).toString();
        add('traders.resolve_gas_price', {
            feeDataGasPriceWei: gwei(50).toString(), feeDataThrows: false, maxArgGwei: null,
            tradingMaxGwei: 10, gasStrategy: 'dynamic', multiplier: 0, minGwei: 0,
        }, { wei: out });
    }

    // _resolveGasLimit
    const limitCases = [
        { estimate: 100000n },
        { estimate: 2000000n },
        { estimateThrows: true },
        { estimate: 100000n, gasLimitStrategy: 'fixed' },
    ];
    for (const lc of limitCases) {
        const t = mkGasTrader(lc);
        t.gasLimitStrategy = lc.gasLimitStrategy || 'dynamic';
        const out = (await t._resolveGasLimit({ to: '0x' + '11'.repeat(20), data: '0x' }, 500000, 1000000)).toString();
        add('traders.resolve_gas_limit', {
            strategy: t.gasLimitStrategy,
            estimate: lc.estimate == null ? null : lc.estimate.toString(),
            estimateThrows: !!lc.estimateThrows,
            fallback: 500000,
            hardCap: 1000000,
        }, { limit: out });
    }
    {
        const t = mkGasTrader({ estimate: 999999n });
        t.gasLimitStrategy = 'fixed';
        const out = (await t._resolveGasLimit({ to: '0x' + '11'.repeat(20), data: '0x' }, 600000, 500000)).toString();
        add('traders.resolve_gas_limit', { strategy: 'fixed', estimate: null, estimateThrows: false, fallback: 600000, hardCap: 500000 }, { limit: out });
    }

    const script = [];
    const outputs = {};
    for (const c of calls) {
        script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
        outputs[c.id] = c.expected;
    }
    return [fixtureDoc({
        id: 'eng-live-gas-bid-001',
        description: 'gas bid / resolveGasPrice / resolveGasLimit (real JS BaseTrader pure logic; 4x/0.2gwei defaults, pinned, error fallbacks)',
        areas: ['module_contract'],
        tags: ['module-contract', 'live', 'gas'],
        kind: 'module_contract',
        sourceTest: 'test/_test_gas_dynamic.cjs',
        input: { module_calls: calls.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
        script,
        expect: { exit: 'ok', outputs },
        coverage: emptyCoverage(),
    })];
}


// ───────────────────────────── flap tax / keepBps ─────────────────────────────

function genFlapTaxFixture() {
    const addr = '0x' + '11'.repeat(20);
    const taxCases = [
        { tokenState: { buyTaxRate: 0, sellTaxRate: 100 }, maxTaxBps: 300 },
        { tokenState: { buyTaxRate: 300, sellTaxRate: 300 }, maxTaxBps: 300 },
        { tokenState: { buyTaxRate: 301, sellTaxRate: 0 }, maxTaxBps: 300 },
        { tokenState: { buyTaxRate: 1000, sellTaxRate: 1000 }, maxTaxBps: 300 },
        { tokenState: null, maxTaxBps: 300 },
        { tokenState: { buyTaxRate: null, sellTaxRate: 0 }, maxTaxBps: 300 },
        { tokenState: { 12: null, 13: 0 }, maxTaxBps: 300 },
        { tokenState: {}, maxTaxBps: 300 },
    ];
    const calls = [];
    let ci = 0;
    const normTax = (r) => {
        const o = {};
        for (const k of Object.keys(r)) if (r[k] !== undefined) o[k] = r[k];
        return o;
    };
    for (const tc of taxCases) {
        const raw = FlapPortalTrader.prototype._evaluateBuyTax.call({ maxTaxBps: tc.maxTaxBps }, addr, tc.tokenState);
        calls.push({
            id: `c${++ci}`,
            target: 'traders.evaluate_buy_tax',
            args: { tokenAddress: addr, tokenState: tc.tokenState, maxTaxBps: tc.maxTaxBps },
            expected: normTax(raw),
        });
    }
    const keepCases = [undefined, null, 1, 20, 0.5, 0.333, 0, -5, 100, 101];
    for (const slip of keepCases) {
        const opts = slip === undefined ? {} : { slippageTolerance: slip };
        let expected;
        try {
            expected = { bps: FlapPortalTrader.prototype._keepBps.call({}, opts).toString() };
        } catch (e) {
            expected = { error: e.message };
        }
        calls.push({
            id: `c${++ci}`,
            target: 'traders.keep_bps',
            args: { hasSlippage: slip !== undefined, slippageTolerance: slip === undefined ? null : slip },
            expected,
        });
    }
    const script = [];
    const outputs = {};
    for (const c of calls) {
        script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
        outputs[c.id] = c.expected;
    }
    return [fixtureDoc({
        id: 'eng-live-flap-tax-quote-001',
        description: 'Flap buy-tax guard (null→0 quirk, 300/301 boundary, missing fields fail-closed) + _keepBps (real JS FlapPortalTrader)',
        areas: ['module_contract'],
        tags: ['module-contract', 'live', 'flap'],
        kind: 'module_contract',
        sourceTest: 'test/_test_flap_tax_guard.cjs / test/_test_flap_minout_signal_anchor.cjs',
        input: { module_calls: calls.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
        script,
        expect: { exit: 'ok', outputs },
        coverage: emptyCoverage(),
    })];
}

// ───────────────────────────── PCS V2 pure helpers ─────────────────────────────

function genPcsRouteFixture() {
    const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
    const TOKEN = '0x' + '22'.repeat(20);
    const QUOTE = '0x55d398326f99059ff775485246999027b3197955';
    const t = Object.create(PancakeSwapV2Trader.prototype);
    const calls = [];
    let ci = 0;
    const add = (target, args, expected) => calls.push({ id: `c${++ci}`, target, args, expected });

    for (const quote of [null, undefined, WBNB, WBNB.toLowerCase(), QUOTE]) {
        const path = t.buildSellPath(TOKEN, quote);
        add('traders.pcs_build_sell_path', { token: TOKEN, quoteToken: quote === undefined ? null : quote }, { path });
    }
    for (const [amountIn, rIn, rOut] of [
        ['906610893880149131', '1114454474534715257', '1000000000000000000000'],
        ['1000000000000000000', '5000000000000000000', '2000000000000000000000'],
        ['1', '1', '1'],
    ]) {
        add('traders.pcs_amount_out', { amountIn, reserveIn: rIn, reserveOut: rOut },
            { out: t.calculateAmountOut(amountIn, rIn, rOut).toString() });
    }
    for (const [amountOut, rIn, rOut] of [
        ['1114454474534715257', '906610893880149131', '1000000000000000000000'],
        ['1', '1', '1'],
    ]) {
        let expected;
        try { expected = { out: t.calculateAmountIn(amountOut, rIn, rOut).toString() }; }
        catch (e) { expected = { error: e.message }; }
        add('traders.pcs_amount_in', { amountOut, reserveIn: rIn, reserveOut: rOut }, expected);
    }

    const script = [];
    const outputs = {};
    for (const c of calls) {
        script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
        outputs[c.id] = c.expected;
    }
    return [fixtureDoc({
        id: 'eng-live-pcs-route-001',
        description: 'PCS V2 pure helpers: buildSellPath (WBNB/quote two-hop), calculateAmountOut/In (0.3% fee; real JS PancakeSwapV2Trader)',
        areas: ['module_contract'],
        tags: ['module-contract', 'live', 'pcs'],
        kind: 'module_contract',
        sourceTest: 'test/_test_pancake_v2_sell_quote_units.cjs',
        input: { module_calls: calls.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
        script,
        expect: { exit: 'ok', outputs },
        coverage: emptyCoverage(),
    })];
}

// ───────────────────────────── FourMeme ABI encoders ─────────────────────────────

function genAbiFixture() {
    const iface = new ethers.Interface([
        'function buyTokenAMAP(address token, uint256 funds, uint256 minAmount) external payable',
        'function buyToken(address token, uint256 amount, uint256 maxFunds) external payable',
        'function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds) external',
        'function sellToken(uint256 origin, address token, address from, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient) external',
        'function approve(address spender, uint256 amount) external returns (bool)',
        'function balanceOf(address owner) view returns (uint256)',
        'function allowance(address owner, address spender) view returns (uint256)',
        'function decimals() view returns (uint8)',
        'function quoteExactInput((address inputToken, address outputToken, uint256 inputAmount) params) returns (uint256)',
        'function swapExactInput((address inputToken, address outputToken, uint256 inputAmount, uint256 minOutputAmount, bytes permitData) params) returns (uint256)',
        'function getTokenV8Safe(address token) view returns (uint256)',
        'function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)',
    ]);
    const sel = (sig) => iface.getFunction(sig).selector.toLowerCase();
    const selectorCases = [
        ['buyTokenAMAP', 'buyTokenAMAP(address,uint256,uint256)'],
        ['buyToken', 'buyToken(address,uint256,uint256)'],
        ['sellToken4', 'sellToken(uint256,address,uint256,uint256)'],
        ['sellToken7', 'sellToken(uint256,address,address,uint256,uint256,uint256,address)'],
        ['approve', 'approve(address,uint256)'],
        ['balanceOf', 'balanceOf(address)'],
        ['allowance', 'allowance(address,address)'],
        ['decimals', 'decimals()'],
        ['quoteExactInput', 'quoteExactInput((address,address,uint256))'],
        ['swapExactInput', 'swapExactInput((address,address,uint256,uint256,bytes))'],
        ['getTokenV8Safe', 'getTokenV8Safe(address)'],
        ['getAmountsOut', 'getAmountsOut(uint256,address[])'],
    ];
    const selectors = {};
    for (const [k, sig] of selectorCases) selectors[k] = sel(sig);

    const TOKEN = '0x' + '11'.repeat(20);
    const TOKEN2 = '0x' + '22'.repeat(20);
    const RECIP = '0x' + '33'.repeat(20);
    const FROM = '0x' + '44'.repeat(20);
    const MAX = '115792089237316195423570985008687907853269984665640564039457584007913129639935';
    const calls = [];
    let ci = 0;
    const add = (target, args, expected) => calls.push({ id: `c${++ci}`, target, args, expected });
    add('traders.abi_selectors', {}, { selectors });
    add('traders.abi_encode_buy_token_amap', { token: TOKEN, funds: '1000000000000000000', minAmount: '12345' },
        { data: iface.encodeFunctionData('buyTokenAMAP(address,uint256,uint256)', [TOKEN, '1000000000000000000', '12345']).toLowerCase() });
    add('traders.abi_encode_buy_token', { token: TOKEN, amount: '543210', maxFunds: '1000000000000000000' },
        { data: iface.encodeFunctionData('buyToken(address,uint256,uint256)', [TOKEN, '543210', '1000000000000000000']).toLowerCase() });
    add('traders.abi_encode_sell_token_4', { origin: '7', token: TOKEN, amount: '9912345000000000000000', minFunds: '500000000000000000' },
        { data: iface.encodeFunctionData('sellToken(uint256,address,uint256,uint256)', ['7', TOKEN, '9912345000000000000000', '500000000000000000']).toLowerCase() });
    add('traders.abi_encode_sell_token_7', { origin: '9', token: TOKEN, from: FROM, amount: '123', minFunds: '456', feeRate: '25', feeRecipient: RECIP },
        { data: iface.encodeFunctionData('sellToken(uint256,address,address,uint256,uint256,uint256,address)', ['9', TOKEN, FROM, '123', '456', '25', RECIP]).toLowerCase() });
    add('traders.abi_encode_approve', { spender: TOKEN2, amount: MAX },
        { data: iface.encodeFunctionData('approve(address,uint256)', [TOKEN2, MAX]).toLowerCase() });
    add('traders.abi_encode_get_amounts_out', { amountIn: '1000', path: [TOKEN, TOKEN2] },
        { data: iface.encodeFunctionData('getAmountsOut(uint256,address[])', ['1000', [TOKEN, TOKEN2]]).toLowerCase() });
    add('traders.abi_encode_get_token_v8_safe', { token: TOKEN },
        { data: iface.encodeFunctionData('getTokenV8Safe(address)', [TOKEN]).toLowerCase() });
    add('traders.abi_encode_quote_exact_input', { inputToken: TOKEN, outputToken: TOKEN2, inputAmount: '5000' },
        { data: iface.encodeFunctionData('quoteExactInput((address,address,uint256))', [[TOKEN, TOKEN2, '5000']]).toLowerCase() });
    add('traders.abi_encode_swap_exact_input', { inputToken: TOKEN, outputToken: TOKEN2, inputAmount: '5000', minOutputAmount: '10', permitDataHex: '0x' },
        { data: iface.encodeFunctionData('swapExactInput((address,address,uint256,uint256,bytes))', [[TOKEN, TOKEN2, '5000', '10', '0x']]).toLowerCase() });

    const script = [];
    const outputs = {};
    for (const c of calls) {
        script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
        outputs[c.id] = c.expected;
    }
    return [fixtureDoc({
        id: 'eng-live-fourmeme-abi-001',
        description: 'ABI selectors + calldata encoders vs ethers v6 Interface.encodeFunctionData (FourMeme/Flap/PCS signatures)',
        areas: ['module_contract'],
        tags: ['module-contract', 'live', 'abi'],
        kind: 'module_contract',
        sourceTest: 'traders-live.md §8.3 item 4',
        input: { module_calls: calls.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
        script,
        expect: { exit: 'ok', outputs },
        coverage: emptyCoverage(),
    })];
}

// ───────────────────────────── decimal parity ─────────────────────────────

function genDecimalFixture() {
    const calls = [];
    let ci = 0;
    const add = (target, args, expected) => calls.push({ id: `c${++ci}`, target, args, expected });
    const D = (v) => new Decimal(v);

    // M5 expressions (traders-live §8.4 / abstract §7.2)
    add('core.decimal_mul_to_number', { a: '394712.54130685417', b: 1 },
        { value: D('394712.54130685417').mul(1).toNumber() });
    add('core.decimal_mul_to_number', { a: '296034.40598014063', b: 0.25 },
        { value: D('296034.40598014063').mul(0.25).toNumber() });
    add('core.decimal_mul_to_number', { a: '162508.04552909006', b: 1 },
        { value: D('162508.04552909006').mul(1).toNumber() });
    add('core.decimal_to_string', { a: '3.33871591731095e-19' },
        { value: D('3.33871591731095e-19').toString() });
    add('core.decimal_to_string', { a: '609760.8506852507' },
        { value: D('609760.8506852507').toString() });
    add('core.decimal_to_fixed', { a: '1.005', dp: 2 }, { value: D('1.005').toFixed(2) });
    add('core.decimal_to_fixed', { a: '24.999999999999999999', dp: 0 }, { value: D('24.999999999999999999').toFixed(0) });
    add('core.decimal_to_fixed', { a: '0.4', dp: 18 }, { value: D('0.4').toFixed(18) });
    add('core.decimal_div_to_number', { a: '0.1', b: 600 },
        { value: D('0.1').div(600).toNumber() });
    add('core.decimal_mul_to_number', { a: '0.04', b: 600 },
        { value: D('0.04').mul(600).toNumber() });
    // Expected raw (BigInt(new Decimal(expectedOut).mul(1e18).toFixed(0)))
    for (const ex of ['3.33871591731095e-19', '609760.8506852507', '609757.6680599683', '0.00012345']) {
        const raw = BigInt(D(ex).mul(1e18).toFixed(0)).toString();
        add('core.decimal_expected_out_raw', { expectedOut: ex }, { raw });
    }
    const script = [];
    const outputs = {};
    for (const c of calls) {
        script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
        outputs[c.id] = c.expected;
    }
    return [fixtureDoc({
        id: 'eng-live-decimal-parity-001',
        description: 'decimal.js M5 expressions (qtySold / expectedNativeOut / toFixed / ELON2028 / expectedOutRaw) — real decimal.js oracle',
        areas: ['module_contract'],
        tags: ['module-contract', 'live', 'decimal'],
        kind: 'module_contract',
        sourceTest: 'test/_test_live_dust_close.cjs / test/_test_live_record_trade_clamp.cjs / traders-live §8.4',
        input: { module_calls: calls.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
        script,
        expect: { exit: 'ok', outputs },
        coverage: emptyCoverage(),
    })];
}

// ───────────────────────────── observation evaluateCore ─────────────────────────────

function genObservationFixture() {
    const cases = [
        { factors: { narrativeRating: 2, marketCap: 20 }, state: { count: 0, lastAt: 0 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 1000, alreadyBought: false },
        { factors: { narrativeRating: 3, marketCap: 5 }, state: { count: 0, lastAt: 0 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 1000, alreadyBought: false },
        { factors: { marketCap: 30 }, state: { count: 0, lastAt: 0 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 1000, alreadyBought: false },
        { factors: { narrativeRating: 2, marketCap: 30 }, state: { count: 0, lastAt: 0 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 1000, alreadyBought: false },
        { factors: { narrativeRating: null, marketCap: 16 }, state: { count: 0, lastAt: 0 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 1000, alreadyBought: false },
        { factors: { narrativeRating: 2, marketCap: 30 }, state: { count: 0, lastAt: 0 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 1000, alreadyBought: true },
        { factors: { narrativeRating: 2, marketCap: 30 }, state: { count: 3, lastAt: 0 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 1000, alreadyBought: false },
        { factors: { narrativeRating: 2, marketCap: 30 }, state: { count: 1, lastAt: 1000 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 60000, alreadyBought: false },
        { factors: { narrativeRating: 2, marketCap: 30 }, state: { count: 1, lastAt: 1000 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 61000, alreadyBought: false },
        { factors: { narrativeRating: '2', marketCap: 30 }, state: { count: 0, lastAt: 0 }, cfg: { maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 16 }, nowMs: 1000, alreadyBought: false },
    ];
    const calls = cases.map((c, i) => ({
        id: `c${i + 1}`,
        target: 'support.observation.evaluate_core',
        args: c,
        expected: ObservationSignalService.evaluateCore(c),
    }));
    const script = [];
    const outputs = {};
    for (const c of calls) {
        script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
        outputs[c.id] = c.expected;
    }
    return [fixtureDoc({
        id: 'eng-live-observation-001',
        description: 'ObservationSignalService.evaluateCore truth table (bought/cap/conditions/interval/triggers/strict >; real JS)',
        areas: ['module_contract'],
        tags: ['module-contract', 'live', 'observation'],
        kind: 'module_contract',
        sourceTest: 'test/_test_observation_signals.cjs',
        input: { module_calls: calls.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
        script,
        expect: { exit: 'ok', outputs },
        coverage: emptyCoverage(),
    })];
}

// ───────────────────────────── crypto vectors ─────────────────────────────

function genCryptoFixture() {
    const KEY = 'test-encryption-key-1234567890abcdef';
    const OLD_KEY = process.env.ENCRYPTION_KEY;
    const realWarn = console.warn;
    const realErr = console.error;
    console.warn = () => {};
    console.error = () => {};
    process.env.ENCRYPTION_KEY = KEY;
    try {
        const cu = new CryptoUtils();
        const PLAIN = '0x' + '11'.repeat(32);
        const cases = [];
        let ci = 0;
        const add = (target, args, expected) => cases.push({ id: `c${++ci}`, target, args, expected });

        // deterministic encrypt via real CryptoUtils.encrypt with monkeypatched randomBytes
        const salt = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
        const iv = Buffer.from('101112131415161718191a1b1c1d1e1f', 'hex');
        const realRandomBytes = nodeCrypto.randomBytes;
        let seq = [salt, iv];
        nodeCrypto.randomBytes = (n) => {
            const next = seq.shift();
            if (!next || next.length !== n) throw new Error('unexpected randomBytes sequence');
            return Buffer.from(next);
        };
        let enc;
        try { enc = cu.encrypt(PLAIN); } finally { nodeCrypto.randomBytes = realRandomBytes; }
        add('support.crypto.encrypt_salt_iv', { key: KEY, text: PLAIN, saltHex: salt.toString('hex'), ivHex: iv.toString('hex') }, { value: enc });

        // decrypt new / old / empty
        add('support.crypto.decrypt', { key: KEY, text: enc }, { ok: true, value: PLAIN });
        const oldVec = Buffer.from('101112131415161718191a1b1c1d1e1f:171502333a07888392fabbff5edc88a2').toString('base64');
        add('support.crypto.decrypt', { key: KEY, text: oldVec }, { ok: true, value: cu.decrypt(oldVec) });
        add('support.crypto.decrypt', { key: KEY, text: '' }, { ok: true, value: '' });
        for (const bad of [Buffer.from('a:b:c:d').toString('base64'), Buffer.from('zz:zz:zz').toString('base64')]) {
            let expected;
            try { expected = { ok: true, value: cu.decrypt(bad) }; }
            catch (e) { expected = { ok: false, error: e.message }; }
            add('support.crypto.decrypt', { key: KEY, text: bad }, expected);
        }
        add('support.crypto.decrypt', { key: null, text: enc }, { ok: false, error: '数据解密失败' });

        // sniff cases (real JS isEvmPlainPrivateKey)
        const sniff = ['0x' + '1'.repeat(64), '0x' + 'z'.repeat(64), '1' + '1'.repeat(64), '0x1234', null];
        for (const v of sniff) {
            add('support.crypto.is_evm_private_key', { value: v }, { result: isEvmPlainPrivateKey(v) });
        }

        const script = [];
        const outputs = {};
        for (const c of cases) {
            script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
            outputs[c.id] = c.expected;
        }
        return [fixtureDoc({
            id: 'eng-live-crypto-vectors-001',
            description: 'CryptoUtils encrypt-with-salt-iv / decrypt (new+old+bad formats) / missing key / isEvmPlainPrivateKey sniff (real JS)',
            areas: ['module_contract'],
            tags: ['module-contract', 'live', 'crypto'],
            kind: 'module_contract',
            sourceTest: 'traders-live.md §8.4 eng-live-crypto-vectors-*',
            input: { module_calls: cases.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
            script,
            expect: { exit: 'ok', outputs },
            coverage: emptyCoverage(),
        })];
    } finally {
        console.warn = realWarn;
        console.error = realErr;
        if (OLD_KEY === undefined) delete process.env.ENCRYPTION_KEY;
        else process.env.ENCRYPTION_KEY = OLD_KEY;
    }
}

// ───────────────────────────── engine scenarios (real JS engine methods + stubs) ─────────────────────────────

async function genLiveRecordTradeFixtures() {
    const { PortfolioManager } = require(path.join(ROOT, 'src/portfolio/core/PortfolioManager'));
    const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));
    const ADDR = '0x5279a679b7a703cbb9974e4abb4fdaab33ac7777';

    const cases = [
        { id: 'eng-live-record-trade-clamp-001', symbol: 'GROK', buy: '162508.04552909006', sell: '162508.04552909007', priceUsd: 0.0000152, desc: 'GROK 真实精度差钳制（…906 vs …907 相对差≤1e-9）' },
        { id: 'eng-live-record-trade-clamp-002', symbol: 'OVERS', buy: '100', sell: '150', priceUsd: 0.1, desc: '真超卖 150 vs 100 不钳 → 二次失败 null + error' },
        { id: 'eng-live-record-trade-clamp-003', symbol: 'PART', buy: '100', sell: '40', priceUsd: 0.1, desc: '部分卖正常路径（一次成功，余仓 60）' },
        { id: 'eng-live-record-trade-clamp-004', symbol: 'BOUND1', buy: '1000', sell: '1000.000001', priceUsd: 0.1, desc: '相对差恰 1e-9 → 钳制成功' },
        { id: 'eng-live-record-trade-clamp-005', symbol: 'BOUND2', buy: '1000', sell: '1000.0000011', priceUsd: 0.1, desc: '相对差 1.1e-9 → 不钳（fail-loud null）' },
    ];
    const out = [];
    for (const c of cases) {
        const pm = new PortfolioManager();
        const portfolioId = await pm.createPortfolio(1e8, { blockchain: 'bsc' });
        await pm.executeTrade(portfolioId, ADDR, 'buy', c.buy, 0.1, 0);
        const logs = { warn: [], error: [] };
        const self = {
            _portfolioManager: pm,
            _portfolioId: portfolioId,
            _experimentId: 'exp-1',
            _reconcileLiveCash: async () => {},
            logger: {
                info: () => {},
                warn: (...a) => logs.warn.push(a.join(' ')),
                error: (...a) => logs.error.push(a.join(' ')),
            },
        };
        const res = await FourMemeWssTradingEngine.prototype._liveRecordTrade.call(
            self, 'sell', { tokenAddress: ADDR }, c.sell, c.priceUsd);
        const pos = pm.getPortfolio(portfolioId)?.positions?.get(ADDR);
        const expected = {
            booked: res != null && res.success !== false,
            positionAmount: pos ? pos.amount.toString() : null,
            warnHasClamp: logs.warn.some((w) => w.includes('钳到账面持有量')),
            errorHasInsufficient: logs.error.some((e) => e.includes('Insufficient token balance')),
        };
        out.push(fixtureDoc({
            id: c.id,
            description: `_liveRecordTrade sell clamp (${c.desc}) — real JS engine + real PortfolioManager`,
            areas: ['live', 'recover'],
            tags: ['engine-scenario', 'live', 'clamp'],
            kind: 'engine_scenario',
            sourceTest: 'test/_test_live_record_trade_clamp.cjs',
            input: {
                engine: {
                    class: 'fourmeme',
                    trading_mode: 'live',
                    engine_config: { initialBalance: 100 },
                    experiment: {
                        id: 'exp-1',
                        experiment_name: 'live record trade fixture',
                        status: 'initializing',
                        trading_mode: 'live',
                        blockchain: 'bsc',
                        config: { strategyId: 'pack-pure', tradeAmount: 0.1 },
                    },
                    base_config: {},
                },
                db: {
                    strategy_library: [{
                        id: 'pack-pure', name: 'pure', version: 1,
                        definition: {
                            buyLegs: [{ condition: 'tokenAgeSec >= 3' }],
                            sellLegs: [{ condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true }],
                        },
                    }],
                },
                clock: { start_ms: T0 },
            },
            script: [
                { op: 'initialize' },
                { op: 'seed_holding', token: ADDR, symbol: c.symbol, qty: c.buy, price: 0.1 },
                { op: 'live_record_trade', id: 'lr', direction: 'sell', token: ADDR, amount: c.sell, priceUsd: c.priceUsd },
            ],
            expect: { exit: 'ok', outputs: { lr: expected } },
            coverage: emptyCoverage(),
        }));
    }
    return out;
}

// Minimal fake Supabase client for manual queue TTL scenario (no network).
class MockQuery {
    constructor(db, table) {
        this.db = db;
        this.table = table;
        this._eqs = [];
        this._ins = [];
        this._lim = null;
        this._upd = null;
        this._insertRows = null;
    }
    select() { return this; }
    eq(col, v) { this._eqs.push([col, v]); return this; }
    in(col, vals) { this._ins.push([col, vals]); return this; }
    order() { return this; }
    limit(n) { this._lim = n; return this; }
    update(payload) { this._upd = payload; return this; }
    insert(rows) { this._insertRows = Array.isArray(rows) ? rows : [rows]; return this; }
    then(resolve) { resolve(this._exec()); }
    _match() {
        let rows = this.db.tables[this.table] || [];
        for (const [c, v] of this._eqs) rows = rows.filter((r) => r[c] === v);
        for (const [c, vals] of this._ins) rows = rows.filter((r) => vals.includes(r[c]));
        if (this._lim != null) rows = rows.slice(0, this._lim);
        return rows.map((r) => ({ ...r }));
    }
    _exec() {
        if (this._insertRows) {
            for (const r of this._insertRows) {
                if (!r.id) r.id = `row-${++this.db._seq}`;
                (this.db.tables[this.table] = this.db.tables[this.table] || []).push(r);
            }
            return { data: this._insertRows, error: null };
        }
        if (this._upd) {
            let rows = this.db.tables[this.table] || [];
            for (const [c, v] of this._eqs) rows = rows.filter((r) => r[c] === v);
            for (const r of rows) Object.assign(r, this._upd);
            return { data: rows.map((r) => ({ id: r.id })), error: null };
        }
        return { data: this._match(), error: null };
    }
}
function makeFakeDb() {
    const db = { tables: { manual_trade_requests: [], strategy_signals: [], experiment_tokens: [] }, _seq: 0 };
    db.client = { from: (t) => new MockQuery(db, t) };
    return db;
}

function makeManualEngine(silentLogger, db) {
    const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));
    const calls = { buyLive: [], sell: [] };
    const engine = new FourMemeWssTradingEngine({ tradingMode: 'live', initialBalance: 100 });
    engine.logger = silentLogger;
    engine._logger = silentLogger;
    engine._eventRecordingConfig = { enabled: false };
    engine._experimentId = 'exp-1';
    engine._isStopped = false;
    engine._getBnbUsd = () => 0;
    engine._trader = { wallet: { address: '0xmain', privateKey: '0xPKMAIN' }, network: { rpcUrl: 'http://rpc.test' } };
    engine._buyingTokens = new Set();
    engine._sellingTokens = new Set();
    engine._factorAggregator = {
        buildFactorMap: () => null,
        getTokenState: () => null,
        setBuyState: () => {},
        markBoughtByPointType: () => {},
    };
    engine._tokenPool = { getToken: () => null, markAsBought: () => {} };
    engine.dataService = { updateTokenStatus: async () => {} };
    engine._executeBuyLive = async () => ({ success: true, tradeId: 't1', txHash: '0x1', priceUsd: 0.1 });
    engine._executeSell = async () => ({ success: true, tradeId: 't2', txHash: '0x2', qtySold: 1, bnbReceived: 0.1 });
    return { engine, calls };
}

async function genManualQueueFixtures() {
    const silentLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, setExperimentId: () => {} };
    const db = makeFakeDb();
    setDbClient(db.client);
    const stale = iso(T0 - 11 * 60 * 1000);
    const fresh = iso(T0);
    const TOKEN = '0xabc0000000000000000000000000000000000001';
    const rows = [
        { id: 'r-pending-stale', experiment_id: 'exp-1', token_address: TOKEN, direction: 'buy', amount_bnb: 0.05, sell_pct: 1, cards: null, status: 'pending', requested_at: stale },
        { id: 'r-exec-stale', experiment_id: 'exp-1', token_address: TOKEN, direction: 'buy', amount_bnb: 0.05, sell_pct: 1, cards: null, status: 'executing', requested_at: stale },
        { id: 'r-exec-fresh', experiment_id: 'exp-1', token_address: TOKEN, direction: 'buy', amount_bnb: 0.05, sell_pct: 1, cards: null, status: 'executing', requested_at: fresh },
    ];
    db.tables.manual_trade_requests = rows.map((r) => ({ ...r }));
    let expectedManual;
    await withFrozenDate(T0, async () => {
        const { engine } = makeManualEngine(silentLogger, db);
        await engine._consumeManualTrades();
        expectedManual = db.tables.manual_trade_requests.slice().sort((a, b) => a.id.localeCompare(b.id)).map((r) => ({
            id: r.id,
            status: r.status,
            error: r.error === undefined ? null : r.error,
            executed_at: r.executed_at === undefined ? null : r.executed_at,
        }));
    });
    setDbClient({
        from(table) { throw new Error(`recorder: unexpected DB access on table ${table}`); },
    });
    return [fixtureDoc({
        id: 'eng-live-manual-queue-001',
        description: '_consumeManualTrades TTL cleanup: pending>10min→expired, executing>10min→failed, fresh executing skipped (real JS engine + fake db)',
        areas: ['manual'],
        tags: ['engine-scenario', 'manual', 'queue'],
        kind: 'engine_scenario',
        sourceTest: 'test/_test_manual_trade_queue.cjs [1][2]',
        input: {
            engine: {
                class: 'fourmeme',
                trading_mode: 'live',
                engine_config: { initialBalance: 100 },
                experiment: {
                    id: 'exp-1',
                    experiment_name: 'manual queue fixture',
                    status: 'initializing',
                    trading_mode: 'live',
                    blockchain: 'bsc',
                    config: { strategyId: 'pack-pure', tradeAmount: 0.1 },
                },
                base_config: {},
            },
            db: {
                strategy_library: [{
                    id: 'pack-pure', name: 'pure', version: 1,
                    definition: {
                        buyLegs: [{ condition: 'tokenAgeSec >= 3' }],
                        sellLegs: [{ condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true }],
                    },
                }],
                manual_trade_requests: rows,
            },
            clock: { start_ms: T0 },
        },
        script: [
            { op: 'initialize' },
            { op: 'start' },
            { op: 'consume_manual_trades' },
            { op: 'inspect_manual_requests', id: 'manual' },
        ],
        expect: { exit: 'ok', outputs: { manual: expectedManual } },
        coverage: emptyCoverage(),
    })];
}


// ───────────────────────────── virtual execution scenarios ─────────────────────────────

function normTradeRow(row) {
    if (!row) return null;
    return {
        trade_direction: row.trade_direction,
        input_amount: row.input_amount,
        output_amount: row.output_amount,
        unit_price: row.unit_price,
        success: row.success,
        is_virtual_trade: row.is_virtual_trade,
    };
}

async function genVirtualExecutionFixtures() {
    const { PortfolioManager } = require(path.join(ROOT, 'src/portfolio/core/PortfolioManager'));
    const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));
    const entities = require(path.join(ROOT, 'src/trading-engine/entities'));
    const ADDR = '0x' + 'aa'.repeat(20);
    const silentLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

    async function runCase({ cardsEnabled, perCard, tradeAmount, cards, buyPrice, sellPrice, sellPct }) {
        const pm = new PortfolioManager();
        const pid = await pm.createPortfolio(100, { blockchain: 'bsc' });
        const tokenPool = {
            getToken: (a, c) => ({ token: a, symbol: 'AAA', chain: c || 'bsc', buyTime: T0, status: 'bought' }),
            addCompletedPair: () => {},
            markAsSold: () => {},
        };
        const self = Object.create(FourMemeWssTradingEngine.prototype);
        Object.assign(self, {
            _isLive: false,
            _experimentId: 'exp-1',
            logger: silentLogger,
            _logger: silentLogger,
            _portfolioManager: pm,
            _portfolioId: pid,
            _cardsEnabled: cardsEnabled,
            _perCardBNB: perCard,
            _tradeAmount: tradeAmount,
            _tokenCards: new Map(),
            _roundLedger: new Map(),
            _pointTypeCardQuotaFor: () => ({ configured: false, ratio: 1, type: null }),
            _tokenPool: tokenPool,
            dataService: { updateTokenStatus: async () => {} },
            _factorAggregator: { clearBuyState: () => {} },
            _externalManagedTokens: new Set(),
            _tokenStatusWriteChains: new Map(),
            _sellCooldownUntil: new Map(),
            _sellFailStreak: new Map(),
            _sellCbFailures: 5,
            _sellCbCooldownMs: 1800000,
            _sellFailureCooldownMs: 60000,
            _getHolding: (a) => {
                const p = pm.getPortfolio(pid)?.positions?.get(String(a).toLowerCase());
                return p ? { amount: Number(p.amount) } : null;
            },
            _getBnbUsd: () => 600,
        });
        const origSave = entities.Trade.prototype.save;
        const saved = [];
        entities.Trade.prototype.save = async function () {
            saved.push(this.toDatabaseFormat());
            return this.id;
        };
        let buyOut, sellOut;
        try {
            const buySig = { tokenAddress: ADDR, symbol: 'AAA', chain: 'bsc', price: buyPrice, cards, manualAmountBnb: null, metadata: {} };
            const rb = await withFrozenDate(T0, () => self._executeBuy(buySig, 'sig1', {}));
            const ledgerB = self._roundLedger.get(ADDR);
            const posB = pm.getPortfolio(pid)?.positions?.get(ADDR);
            buyOut = {
                success: rb && rb.success === true,
                trade: normTradeRow(saved[saved.length - 1]),
                cash: pm.getPortfolio(pid).cashBalance.toString(),
                positionAmount: posB ? posB.amount.toString() : null,
                cards: self._tokenCards.has(ADDR) ? self._tokenCards.get(ADDR) : null,
                roundLedger: ledgerB ? { buyUsd: ledgerB.buyUsd, sellUsdGross: ledgerB.sellUsdGross, legCount: ledgerB.legCount } : null,
            };
            const sellSig = { tokenAddress: ADDR, symbol: 'AAA', chain: 'bsc', price: sellPrice };
            if (sellPct !== undefined) sellSig.sellPercentage = sellPct;
            const rs = await withFrozenDate(T0, () => self._executeSell(sellSig, 'sig2', {}));
            const ledgerS = self._roundLedger.get(ADDR);
            const posS = pm.getPortfolio(pid)?.positions?.get(ADDR);
            sellOut = {
                success: rs && rs.success === true,
                trade: normTradeRow(saved[saved.length - 1]),
                cash: pm.getPortfolio(pid).cashBalance.toString(),
                positionAmount: posS ? posS.amount.toString() : null,
                cards: self._tokenCards.has(ADDR) ? self._tokenCards.get(ADDR) : null,
                roundLedger: ledgerS ? { buyUsd: ledgerS.buyUsd, sellUsdGross: ledgerS.sellUsdGross, legCount: ledgerS.legCount } : null,
            };
        } finally {
            entities.Trade.prototype.save = origSave;
        }
        return { buyOut, sellOut };
    }

    const cases = [
        {
            id: 'eng-virtual-execution-001',
            desc: 'virtual buy 2 cards (perCard 0.05) then full sell (cards cleared, roundLedger removed, fee 0.005)',
            opts: { cardsEnabled: true, perCard: 0.05, tradeAmount: 0.1, cards: 2, buyPrice: 2.0, sellPrice: 4.0 },
            config: { strategyId: 'pack-pure', tradeAmount: 0.1, positionManagement: { perCardBNB: 0.05 } },
        },
        {
            id: 'eng-virtual-execution-002',
            desc: 'virtual buy fixed tradeAmount (cards off) then partial sell 50% (position kept, roundLedger updated)',
            opts: { cardsEnabled: false, perCard: null, tradeAmount: 0.1, cards: null, buyPrice: 2.0, sellPrice: 4.0, sellPct: 0.5 },
            config: { strategyId: 'pack-pure', tradeAmount: 0.1 },
        },
    ];
    const out = [];
    for (const c of cases) {
        const { buyOut, sellOut } = await runCase(c.opts);
        out.push(fixtureDoc({
            id: c.id,
            description: `${c.desc} — real JS engine + real PortfolioManager`,
            areas: ['virtual', 'execution'],
            tags: ['engine-scenario', 'virtual', 'execution'],
            kind: 'engine_scenario',
            sourceTest: 'abstract §7.2; test/_test_holdings_replay_precision.cjs',
            input: {
                engine: {
                    class: 'fourmeme',
                    trading_mode: 'virtual',
                    engine_config: { initialBalance: 100 },
                    experiment: {
                        id: 'exp-1',
                        experiment_name: 'virtual execution fixture',
                        status: 'initializing',
                        trading_mode: 'virtual',
                        blockchain: 'bsc',
                        config: c.config,
                    },
                    base_config: {},
                },
                db: {
                    strategy_library: [{
                        id: 'pack-pure', name: 'pure', version: 1,
                        definition: {
                            buyLegs: [{ condition: 'tokenAgeSec >= 3' }],
                            sellLegs: [{ condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true }],
                        },
                    }],
                },
                clock: { start_ms: T0 },
            },
            script: [
                { op: 'initialize' },
                { op: 'seed_token', token: ADDR, symbol: 'AAA', price: 2.0 },
                { op: 'virtual_buy', id: 'buy', token: ADDR, symbol: 'AAA', price: 2.0, cards: c.opts.cards },
                { op: 'virtual_sell', id: 'sell', token: ADDR, symbol: 'AAA', price: 4.0, sellPercentage: c.opts.sellPct },
            ],
            expect: { exit: 'ok', outputs: { buy: buyOut, sell: sellOut } },
            coverage: emptyCoverage(),
        }));
    }
    return out;
}


// ───────────────────────────── virtual recovery (trades replay) ─────────────────────────────

async function genRecoverVirtualFixtures() {
    const { PortfolioManager } = require(path.join(ROOT, 'src/portfolio/core/PortfolioManager'));
    const TokenPool = require(path.join(ROOT, 'src/core/token-pool'));
    const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));
    const T = (dir, token, outAmt, inAmt, price, extra = {}) => ({
        success: true,
        createdAt: extra.created_at || '2026-09-29T00:00:00Z',
        tradeDirection: dir,
        tokenAddress: token,
        outputAmount: outAmt,
        inputAmount: inAmt,
        unitPrice: price,
        metadata: extra.metadata || {},
    });
    const cases = [
        {
            id: 'eng-recover-virtual-001',
            desc: 'Adventures precision clamp: two buys + full sell with ~1e-12 relative tail -> clamped retry, position deleted, no error',
            trades: [
                T('buy', '0xeee0', 62897.7087967201, 0.300022, 0.00000477),
                T('buy', '0xeee0', 5.7e-11, 0.0000000003, 0.00000477),
                T('sell', '0xeee0', 0, 62897.70879672016, 0.00000605),
            ],
        },
        {
            id: 'eng-recover-virtual-002',
            desc: 'normal replay: buy A, partial sell A 40%, buy B -> remaining positions + cash + cards metadata',
            trades: [
                T('buy', '0xaaa', 100, 100, 1, { metadata: { cardTrade: { cards: 2, before: 0, after: 2 } } }),
                T('sell', '0xaaa', 0, 40, 2, { metadata: { cardTrade: { cards: 1, before: 2, after: 2 } } }),
                T('buy', '0xbbb', 50, 75, 1.5, { metadata: { cardTrade: { cards: 3, before: 0, after: 3 } } }),
            ],
        },
        {
            id: 'eng-recover-virtual-003',
            desc: 'true oversell 150 vs 100 is NOT clamped -> single-token failure logged, position kept at 100',
            trades: [
                T('buy', '0xaaa', 100, 100, 1),
                T('sell', '0xaaa', 0, 150, 2),
            ],
        },
    ];
    const out = [];
    for (const c of cases) {
        const pm = new PortfolioManager();
        const pid = await pm.createPortfolio(1000, { blockchain: 'bsc' });
        const errorLogs = [];
        const logger = {
            debug: () => {}, info: () => {}, warn: () => {}, error: (...a) => errorLogs.push(a.join(' ')),
        };
        const tokenPool = new TokenPool(logger);
        const registered = [];
        const self = {
            _experimentId: 'exp-1',
            dataService: {
                getTrades: async () => JSON.parse(JSON.stringify(c.trades)),
                getTokensMetaForRestore: async () => [],
            },
            _portfolioManager: pm,
            _portfolioId: pid,
            _tokenCards: new Map(),
            _restoreAnchors: new Map(),
            _wsPlatforms: () => ['fourmeme'],
            _factorAggregator: { registerToken: (addr, info) => registered.push({ addr, info }) },
            _tokenPool: tokenPool,
            _restoreHeldTokenPoolState: FourMemeWssTradingEngine.prototype._restoreHeldTokenPoolState,
            logger,
        };
        await withFrozenDate(T0, () => FourMemeWssTradingEngine.prototype._loadHoldings.call(self));
        const pf = pm.getPortfolio(pid);
        const positions = {};
        if (pf) {
            for (const [addr, pos] of pf.positions) positions[addr] = pos.amount.toString();
        }
        const tokenCards = {};
        for (const [addr, n] of self._tokenCards) tokenCards[addr] = n;
        const tokenPoolStatus = {};
        for (const addr of Object.keys(positions)) {
            const t = tokenPool.getToken(addr, 'bsc');
            if (t) tokenPoolStatus[addr] = t.status;
        }
        const expected = {
            positions: sortedKeys(positions),
            cash: pf ? pf.cashBalance.toString() : null,
            tokenCards: sortedKeys(tokenCards),
            tokenPoolStatus: sortedKeys(tokenPoolStatus),
            errorLogCount: errorLogs.length,
            registeredTokens: registered.map((r) => r.addr).sort(),
        };
        out.push(fixtureDoc({
            id: c.id,
            description: `${c.desc} — real JS _loadHoldings + real PortfolioManager/TokenPool`,
            areas: ['recover', 'virtual'],
            tags: ['engine-scenario', 'recover', 'virtual'],
            kind: 'engine_scenario',
            sourceTest: 'test/_test_holdings_replay_precision.cjs',
            input: {
                engine: {
                    class: 'fourmeme',
                    trading_mode: 'virtual',
                    engine_config: { initialBalance: 1000 },
                    experiment: {
                        id: 'exp-1',
                        experiment_name: 'virtual recovery fixture',
                        status: 'initializing',
                        trading_mode: 'virtual',
                        blockchain: 'bsc',
                        config: { strategyId: 'pack-pure', tradeAmount: 0.1 },
                    },
                    base_config: {},
                },
                db: {
                    strategy_library: [{
                        id: 'pack-pure', name: 'pure', version: 1,
                        definition: {
                            buyLegs: [{ condition: 'tokenAgeSec >= 3' }],
                            sellLegs: [{ condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true }],
                        },
                    }],
                    trades: c.trades,
                },
                clock: { start_ms: T0 },
            },
            script: [
                { op: 'initialize' },
                { op: 'inspect_recovery', id: 'rec' },
            ],
            expect: { exit: 'ok', outputs: { rec: expected } },
            coverage: emptyCoverage(),
        }));
    }
    return out;
}


// ───────────────────────────── live dust-close scenarios ─────────────────────────────

async function genLiveDustCloseFixtures() {
    const { PortfolioManager } = require(path.join(ROOT, 'src/portfolio/core/PortfolioManager'));
    const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));
    const entities = require(path.join(ROOT, 'src/trading-engine/entities'));
    const ADDR = '0xf5f3f01bacbfc2a8f08451eee501712693377777';
    const silentLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

    const cases = [
        {
            id: 'eng-live-dust-close-001',
            desc: 'ELON2028 dust gate: book 3e-11 / on-chain 1.7684893e-11 / price 1.1327349e-5 -> no sell tx, dustClose trade row + alert',
            buyAmount: '3e-11',
            onChainQty: 1.7684893e-11,
            price: 1.1327349e-5,
            dustLine: 0.0001,
            traderScript: false,
            config: { strategyId: 'pack-pure', tradeAmount: 0.1, fourmemeWs: { live: { dustCloseValueBnb: 0.0001, slippageTolerance: 20, maxGasPriceGwei: 10, minOutRatio: 0.5 } } },
        },
        {
            id: 'eng-live-dust-close-002',
            desc: 'normal live sell above dust line (100 @ 0.03, bnbUsd 300 -> expected 0.01 > 0.0001) -> 1 sell tx, no dustClose, position cleared',
            buyAmount: '100',
            onChainQty: null,
            price: 0.03,
            dustLine: 0.0001,
            traderScript: true,
            config: { strategyId: 'pack-pure', tradeAmount: 0.1, fourmemeWs: { live: { dustCloseValueBnb: 0.0001, slippageTolerance: 20, maxGasPriceGwei: 10, minOutRatio: 0.5 } } },
        },
    ];
    const out = [];
    for (const c of cases) {
        const pm = new PortfolioManager();
        const pid = await pm.createPortfolio(1000, { blockchain: 'bsc' });
        await pm.executeTrade(pid, ADDR, 'buy', c.buyAmount, 0.1, 0);
        const buyTime = T0;
        let sellCalls = 0, alerts = 0;
        const trader = {
            sellToken: async () => {
                sellCalls++;
                return { success: true, actualReceived: '0.0029', transactionHash: '0xabc', gasUsed: '150000', gasPrice: '50000000' };
            },
        };
        const tokenPool = {
            getToken: (a, ch) => ({ token: a, symbol: 'ELON2028', chain: ch || 'bsc', buyTime, status: 'bought' }),
            addCompletedPair: () => {}, markAsSold: () => {},
        };
        const self = Object.create(FourMemeWssTradingEngine.prototype);
        Object.assign(self, {
            _isLive: true,
            _experimentId: 'exp-1',
            logger: silentLogger,
            _logger: silentLogger,
            _portfolioManager: pm,
            _portfolioId: pid,
            _liveRecordTrade: FourMemeWssTradingEngine.prototype._liveRecordTrade,
            _closeDustPosition: FourMemeWssTradingEngine.prototype._closeDustPosition,
            _reconcileLiveCash: async () => {},
            _dustCloseValueBnb: c.dustLine,
            _liveSlippagePct: 20,
            _liveMaxGasPriceGwei: 10,
            _liveMinOutRatio: 0.5,
            _getOnChainTokenBalance: async () => c.onChainQty,
            _getBnbUsd: () => 300,
            _liveGraduatedInfo: async () => ({ graduated: false, quoteToken: null }),
            _liveTraderFor: () => trader,
            _notifyLiveAlert: () => { alerts++; },
            _getHolding: (a) => {
                const p = pm.getPortfolio(pid)?.positions?.get(String(a).toLowerCase());
                return p ? { amount: p.amount } : null;
            },
            _tokenCards: new Map(),
            _roundLedger: new Map(),
            _tokenPool: tokenPool,
            dataService: { updateTokenStatus: async () => {} },
            _factorAggregator: { clearBuyState: () => {} },
            _externalManagedTokens: new Set(),
            _tokenStatusWriteChains: new Map(),
            _sellCooldownUntil: new Map(),
            _sellFailStreak: new Map(),
            _sellCbFailures: 5,
            _sellCbCooldownMs: 1800000,
            _sellFailureCooldownMs: 60000,
        });
        const RealTrade = entities.Trade;
        const savedTrades = [];
        entities.Trade = class {
            constructor(d) { Object.assign(this, new RealTrade(d)); savedTrades.push(this); }
            async save() { return this.id; }
        };
        let res;
        try {
            const signal = { tokenAddress: ADDR, symbol: 'ELON2028', chain: 'bsc', price: c.price };
            res = await withFrozenDate(T0, () => self._executeSell(signal, 'sig-1', {}, null));
        } finally {
            entities.Trade = RealTrade;
        }
        const pos = pm.getPortfolio(pid)?.positions?.get(ADDR);
        const row = savedTrades[savedTrades.length - 1];
        const meta = row?.metadata || {};
        const expected = {
            success: res && res.success === true,
            dustClose: !!(res && res.dustClose),
            qtySold: res && res.qtySold != null ? Number(res.qtySold) : null,
            bnbReceived: res && res.bnbReceived != null ? Number(res.bnbReceived) : null,
            positionAmount: pos ? pos.amount.toString() : null,
            sellCalls,
            alertCount: alerts,
            tradeRow: row ? {
                trade_direction: row.tradeDirection,
                input_amount: row.inputAmount,
                output_amount: row.outputAmount,
                unit_price: row.unitPrice,
                success: row.success,
                is_virtual_trade: row.isVirtualTrade,
                metadataDustClose: meta.dustClose === true,
                metadataExpectedNativeOut: meta.expectedNativeOut !== undefined ? String(meta.expectedNativeOut) : null,
            } : null,
        };
        const script = [
            { op: 'initialize' },
            { op: 'seed_holding', token: ADDR, symbol: 'ELON2028', qty: c.buyAmount, price: 0.1 },
        ];
        if (c.onChainQty !== null) {
            script.push({ op: 'chain_set_erc20', token: ADDR, value: c.onChainQty });
        }
        if (c.traderScript) {
            script.push({ op: 'live_push_sell_ok', kind: 'fourmeme', actual_received: '0.0029', tx: '0xabc' });
        }
        script.push({ op: 'execute_live_sell', id: 'sell', token: ADDR, symbol: 'ELON2028', price: c.price, sellPercentage: 1.0, sigId: 'sig-1' });
        out.push(fixtureDoc({
            id: c.id,
            description: `${c.desc} — real JS _executeSell/_executeSellLive + real PortfolioManager`,
            areas: ['live', 'hard_exit'],
            tags: ['engine-scenario', 'live', 'dust-close'],
            kind: 'engine_scenario',
            sourceTest: 'test/_test_live_dust_close.cjs',
            input: {
                engine: {
                    class: 'fourmeme',
                    trading_mode: 'live',
                    engine_config: { initialBalance: 1000 },
                    experiment: {
                        id: 'exp-1',
                        experiment_name: 'live dust close fixture',
                        status: 'initializing',
                        trading_mode: 'live',
                        blockchain: 'bsc',
                        config: c.config,
                    },
                    base_config: {},
                },
                db: {
                    strategy_library: [{
                        id: 'pack-pure', name: 'pure', version: 1,
                        definition: {
                            buyLegs: [{ condition: 'tokenAgeSec >= 3' }],
                            sellLegs: [{ condition: 'profitPercent >= 20', cards: 1, bypassDebounce: true }],
                        },
                    }],
                },
                clock: { start_ms: T0 },
            },
            script,
            expect: { exit: 'ok', outputs: { sell: expected } },
            coverage: emptyCoverage(),
        }));
    }
    return out;
}

// ───────────────────────────── assemble / write / check ─────────────────────────────

function matchesOnly(doc, only) {
    if (!only) return true;
    if (doc.id === only || doc.id.startsWith(only)) return true;
    if (doc.areas.includes(only)) return true;
    if (doc.kind === only) return true;
    if ((doc.tags || []).includes(only)) return true;
    return false;
}

function loadExistingGate0() {
    const entries = [];
    const docs = [];
    if (!fs.existsSync(FIX_DIR)) return { entries, docs };
    for (const file of fs.readdirSync(FIX_DIR).filter((f) => f.startsWith('eng-gate0-') && f.endsWith('.json')).sort()) {
        const p = path.join(FIX_DIR, file);
        const bytes = fs.readFileSync(p);
        const doc = JSON.parse(bytes.toString('utf8'));
        docs.push(doc);
        entries.push({
            id: doc.id,
            file: `fixtures/${file}`,
            sha256: sha256(bytes),
            areas: doc.areas || [],
            coverage: normCoverage(doc.coverage || {}),
            tags: doc.tags || [],
            oracle: doc.oracle || 'rust-spec',
        });
    }
    return { entries, docs };
}

function buildCoverage(entries) {
    const cov = { pointTypes: {}, sellPointTypes: {}, gateArms: {}, factorKeys: {} };
    for (const e of entries) {
        for (const sec of ['pointTypes', 'sellPointTypes', 'gateArms', 'factorKeys']) {
            for (const item of e.coverage[sec] || []) {
                if (!cov[sec][item]) cov[sec][item] = [];
                cov[sec][item].push(e.id);
            }
        }
    }
    return {
        pointTypes: sortedKeys(cov.pointTypes),
        sellPointTypes: sortedKeys(cov.sellPointTypes),
        gateArms: sortedKeys(cov.gateArms),
        factorKeys: sortedKeys(cov.factorKeys),
    };
}

async function generateAll() {
    const docs = [
        ...genPointTypeFixtures(),
        ...genSellPointTypeFixtures(),
        ...genArmFixtures(),
        ...genKeyFixture(),
        ...genPreTradeCheckFixture(),
        ...(await genGasFixture()),
        ...genFlapTaxFixture(),
        ...genPcsRouteFixture(),
        ...genAbiFixture(),
        ...genDecimalFixture(),
        ...genObservationFixture(),
        ...genCryptoFixture(),
        ...(await genLiveRecordTradeFixtures()),
        ...(await genManualQueueFixtures()),
        ...(await genVirtualExecutionFixtures()),
        ...(await genRecoverVirtualFixtures()),
        ...(await genLiveDustCloseFixtures()),
    ];
    return docs;
}

function buildArtifacts(docs, only) {
    const gate = loadExistingGate0();
    const generated = [];
    const seen = new Set();
    for (const doc of docs) {
        if (seen.has(doc.id)) throw new Error(`duplicate fixture id ${doc.id}`);
        seen.add(doc.id);
        const selected = !only || matchesOnly(doc, only);
        const filePath = path.join(FIX_DIR, `${doc.id}.json`);
        let text, bytes, entry, write;
        if (selected) {
            text = jsonText(doc);
            bytes = Buffer.from(text, 'utf8');
            entry = {
                id: doc.id,
                file: `fixtures/${doc.id}.json`,
                sha256: sha256(bytes),
                areas: doc.areas || [],
                coverage: normCoverage(doc.coverage || {}),
                tags: doc.tags || [],
                oracle: doc.oracle || 'js',
            };
            write = true;
        } else {
            if (!fs.existsSync(filePath)) {
                throw new Error(`--only: unselected fixture missing on disk: ${doc.id}.json (run full recording first)`);
            }
            bytes = fs.readFileSync(filePath);
            text = bytes.toString('utf8');
            const existing = JSON.parse(text);
            entry = {
                id: existing.id,
                file: `fixtures/${doc.id}.json`,
                sha256: sha256(bytes),
                areas: existing.areas || [],
                coverage: normCoverage(existing.coverage || {}),
                tags: existing.tags || [],
                oracle: existing.oracle || 'js',
            };
            write = false;
        }
        generated.push({ doc, text, bytes, entry, write });
    }
    const entries = gate.entries.concat(generated.map((g) => g.entry));
    // index.json sorted by id for stable ordering; fixture_runner merges coverage in index order.
    entries.sort((a, b) => a.id.localeCompare(b.id));
    const coverage = buildCoverage(entries);
    return {
        generated,
        writeSet: generated.filter((g) => g.write),
        entries,
        indexText: jsonText(entries),
        coverageText: jsonText(coverage),
        gateEntries: gate.entries,
    };
}

async function main() {
    const docsAll = await generateAll();
    const artifacts = buildArtifacts(docsAll, ARGS.only);
    if (ARGS.check) {
        const errs = [];
        for (const g of artifacts.writeSet) {
            const p = path.join(FIX_DIR, `${g.doc.id}.json`);
            if (!fs.existsSync(p)) { errs.push(`missing fixture: ${g.doc.id}.json`); continue; }
            const cur = fs.readFileSync(p, 'utf8');
            if (cur !== g.text) errs.push(`fixture drift: ${g.doc.id}.json`);
        }
        const idxP = path.join(OUT_DIR, 'index.json');
        if (!fs.existsSync(idxP) || fs.readFileSync(idxP, 'utf8') !== artifacts.indexText) errs.push('index.json drift');
        const covP = path.join(OUT_DIR, 'coverage.json');
        if (!fs.existsSync(covP) || fs.readFileSync(covP, 'utf8') !== artifacts.coverageText) errs.push('coverage.json drift');
        if (!ARGS.only && fs.existsSync(FIX_DIR)) {
            const indexed = new Set(artifacts.entries.map((e) => path.basename(e.file)));
            for (const f of fs.readdirSync(FIX_DIR).filter((x) => x.endsWith('.json'))) {
                if (!indexed.has(f)) errs.push(`unindexed fixture file: ${f}`);
            }
        }
        if (errs.length) {
            console.error('[record-m5-engine-fixtures] --check FAILED:');
            for (const e of errs) console.error(`  - ${e}`);
            process.exit(1);
        }
        console.log(`[record-m5-engine-fixtures] --check OK: ${artifacts.writeSet.length}${ARGS.only ? ' selected' : ' generated'} + ${artifacts.gateEntries.length} gate0 fixtures, index/coverage byte-identical (index ${artifacts.entries.length})`);
        return;
    }
    fs.mkdirSync(FIX_DIR, { recursive: true });
    for (const g of artifacts.writeSet) {
        fs.writeFileSync(path.join(FIX_DIR, `${g.doc.id}.json`), g.text, 'utf8');
    }
    fs.writeFileSync(path.join(OUT_DIR, 'index.json'), artifacts.indexText, 'utf8');
    fs.writeFileSync(path.join(OUT_DIR, 'coverage.json'), artifacts.coverageText, 'utf8');
    const cov = JSON.parse(artifacts.coverageText);
    console.log(`[record-m5-engine-fixtures] wrote ${artifacts.writeSet.length}${ARGS.only ? ' selected' : ' generated'} + ${artifacts.gateEntries.length} gate0 fixtures (index ${artifacts.entries.length}) → ${path.relative(ROOT, OUT_DIR)}/`);
    console.log(`  coverage: pointTypes=${Object.keys(cov.pointTypes).length} sellPointTypes=${Object.keys(cov.sellPointTypes).length} gateArms=${Object.keys(cov.gateArms).length} factorKeys=${Object.keys(cov.factorKeys).length}`);
}

main().catch((e) => {
    console.error(e && e.stack || e);
    process.exit(1);
});
