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



// ───────────────────────────── telegram / event / nonce recovery module fixtures ─────────────────────────────

function withEnvVars(env, fn) {
    const keys = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'ENCRYPTION_KEY', 'WEB_BASE_URL'];
    const saved = {};
    for (const k of keys) saved[k] = process.env[k];
    for (const k of keys) delete process.env[k];
    for (const [k, v] of Object.entries(env || {})) process.env[k] = v;
    try {
        return fn();
    } finally {
        for (const k of keys) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
    }
}

async function genTelegramEventFixtures() {
    const TelegramNotifier = require(path.join(ROOT, 'src/services/TelegramNotifier.js'));
    const ExperimentEventService = require(path.join(ROOT, 'src/web/services/ExperimentEventService.js'));
    const out = [];

    // 1) Telegram scenario: disabled v.s. enabled, payload, retry backoff, errors, testConnection
    {
        const scenarios = [
            {
                id: 'c1',
                config: { enabled: 'true' },
                env: { TELEGRAM_BOT_TOKEN: 'TOK', TELEGRAM_CHAT_ID: 'CHAT' },
                responses: [],
                operations: [{ op: 'send', message: 'hi' }],
            },
            {
                id: 'c2',
                config: { enabled: true },
                env: { TELEGRAM_BOT_TOKEN: 'TOK', TELEGRAM_CHAT_ID: 'CHAT' },
                responses: [
                    { status: 200, status_text: 'OK', body: '{"ok":true,"result":{"message_id":1}}' },
                    { status: 500, status_text: 'Internal', body: '{"description":"bad"}' },
                    { status: 200, status_text: 'OK', body: '{"ok":true,"result":7}' },
                    { status: 400, status_text: 'Bad Request', body: '{"description":"chat not found"}' },
                    { status: 200, status_text: 'OK', body: '{"ok":false}' },
                ],
                operations: [
                    { op: 'send', message: 'hello' },
                    { op: 'sendWithRetry', message: 'm', maxRetries: 3 },
                    { op: 'send', message: 'x' },
                    { op: 'send', message: 'x2' },
                ],
            },
            {
                id: 'c2b',
                config: { enabled: true },
                env: { TELEGRAM_BOT_TOKEN: 'TOK', TELEGRAM_CHAT_ID: 'CHAT' },
                responses: [
                    { status: 200, status_text: 'OK', body: '{"ok":true,"result":true}' },
                ],
                operations: [{ op: 'testConnection' }],
            },
            {
                id: 'c3',
                config: { enabled: true },
                env: {},
                responses: [],
                operations: [{ op: 'send', message: 'hi' }],
            },
            {
                id: 'c4',
                config: { enabled: true },
                env: { TELEGRAM_BOT_TOKEN: 'TOK', TELEGRAM_CHAT_ID: 'CHAT' },
                responses: [
                    { throw: 'net1' },
                    { status: 500, status_text: 'Internal', body: '{"description":"bad"}' },
                    { throw: 'net2' },
                ],
                operations: [{ op: 'sendWithRetry', message: 'm', maxRetries: 3 }],
            },
        ];
        const calls = [];
        for (const sc of scenarios) {
            const expected = await withFrozenDate(T0, async () => {
                const realWarn = console.warn;
                const realLog = console.log;
                const realErr = console.error;
                const warns = [];
                console.warn = (...a) => warns.push(a.join(' '));
                console.log = () => {};
                console.error = () => {};
                const queue = sc.responses.map((r) => ({ ...r }));
                const requests = [];
                const realFetch = global.fetch;
                global.fetch = async (url, init) => {
                    requests.push({ url, payload: JSON.parse(init.body) });
                    const r = queue.shift() || { status: 200, status_text: 'OK', body: '{"ok":true,"result":{"message_id":1}}' };
                    if (r.throw) throw new Error(r.throw);
                    return {
                        ok: r.status >= 200 && r.status < 300,
                        status: r.status,
                        statusText: r.status_text,
                        json: async () => JSON.parse(r.body),
                    };
                };
                try {
                    const res = withEnvVars(sc.env, () => {
                        const n = new TelegramNotifier(sc.config || {});
                        const sleeps = [];
                        n.sleep = async (ms) => { sleeps.push(ms); };
                        return { n, sleeps };
                    });
                    const { n, sleeps } = res;
                    const ops = [];
                    const opsRes = await (async () => {
                        const arr = [];
                        for (const op of sc.operations) {
                            const before = sleeps.length;
                            let r;
                            if (op.op === 'send') {
                                try { r = { ok: true, value: await n.sendMessage(op.message) }; }
                                catch (e) { r = { ok: false, error: e.message }; }
                            } else if (op.op === 'sendWithRetry') {
                                try { r = { ok: true, value: await n.sendWithRetry(op.message, op.maxRetries) }; }
                                catch (e) { r = { ok: false, error: e.message }; }
                            } else if (op.op === 'testConnection') {
                                try { r = { ok: true, value: await n.testConnection() }; }
                                catch (e) { r = { ok: false, error: e.message }; }
                            } else {
                                r = { ok: false, error: `unsupported telegram op ${op.op}` };
                            }
                            r.sleeps = sleeps.slice(before);
                            arr.push(r);
                        }
                        return arr;
                    })();
                    return {
                        enabled: n.enabled,
                        apiUrl: n.apiUrl,
                        warnedNoCreds: n._warnedNoCreds === true,
                        warns,
                        ops: opsRes,
                        requests,
                    };
                } finally {
                    global.fetch = realFetch;
                    console.warn = realWarn;
                    console.log = realLog;
                    console.error = realErr;
                }
            });
            calls.push({
                id: sc.id,
                target: 'support.telegram.scenario',
                args: { config: sc.config, env: sc.env, responses: sc.responses, operations: sc.operations },
                expected,
            });
        }
        out.push(moduleFixture({
            id: 'eng-live-telegram-events-001',
            description: 'TelegramNotifier constructor/sendMessage/sendWithRetry backoff/testConnection (real JS, stub fetch; zero network)',
            target: 'support.telegram.scenario',
            calls,
            tags: ['module-contract', 'live', 'telegram'],
            sourceTest: 'traders-live §4.10.4; m5_traders_support telegram_notifier_contract',
        }));
    }

    // 2) Telegram utils (pure formatting/url helpers)
    {
        const n = new TelegramNotifier({});
        const gmgn = [
            { token: '0xabc', chain: 'ethereum' },
            { token: '0xabc', chain: '' },
            { token: '0xabc', chain: 'flap' },
            { token: '0xabc', chain: 'unknown-chain' },
        ].map((c) => ({ ...c, expected: n.buildGMGNUrl(c.token, c.chain) }));
        const shorten = ['0x1111111111111111111111111111111111111111', '0x1234', ''].map((a) => ({ address: a, expected: n.shortenAddress(a) }));
        const formatNumber = [{ num: 0, md: 2 }, { num: 1500000, md: 2 }, { num: 12.345, md: 2 }, { num: 0.005, md: 2 }, { num: 0.0000005, md: 2 }, { num: 999, md: 2 }, { num: null, md: 2 }]
            .map(({ num, md }) => ({ num, maxDecimals: md, expected: n.formatNumber(num, md) }));
        const formatPercent = [12.34, -1.25, 0, null].map((v) => ({ value: v, expected: n.formatPercent(v) }));
        const formatDate = [0, T0, T0 + 123].map((ms) => ({ ms, expected: n.formatDate(new Date(ms)) }));
        const args = {
            gmgn: gmgn.map(({ token, chain }) => ({ token, chain })),
            shorten: shorten.map((x) => x.address),
            formatNumber: formatNumber.map(({ num, maxDecimals }) => ({ num, maxDecimals })),
            formatPercent: formatPercent.map(({ value }) => ({ value })),
            formatDate: formatDate.map(({ ms }) => ({ ms })),
        };
        const expected = {
            gmgn: gmgn.map((x) => ({ value: x.expected })),
            shorten: shorten.map((x) => ({ value: x.expected })),
            formatNumber: formatNumber.map((x) => ({ value: x.expected })),
            formatPercent: formatPercent.map((x) => ({ value: x.expected })),
            formatDate: formatDate.map((x) => ({ value: x.expected })),
        };
        out.push(moduleFixture({
            id: 'eng-live-telegram-events-002',
            description: 'TelegramNotifier buildGMGNUrl/shortenAddress/formatNumber/formatPercent/formatDate (real JS; TZ=UTC offset 0)',
            target: 'support.telegram.utils',
            calls: [{ id: 'u', args, expected }],
            tags: ['module-contract', 'live', 'telegram'],
            sourceTest: 'src/services/TelegramNotifier.js utility methods',
        }));
    }

    // 3) ExperimentEventService.createEvent row shape
    {
        const buySignal = {
            experiment_id: 'exp1', token_address: '0xabc', token_symbol: 'TOK',
            action: 'buy', executed: false, chain: 'bsc', created_at: '2026-12-24T00:00:00Z',
            metadata: {
                trendFactors: { fdv: 10, earlyReturn: 5 },
                regularFactors: { fdv: 20 },
                execution_reason: '',
                preBuyCheckResult: { reason: 'r1', checkReason: 'r2' },
            },
        };
        const sellSignal = {
            experiment_id: 'exp1', token_address: '0xtok', token_symbol: 'T',
            action: 'sell', executed: false,
            metadata: {
                execution_reason: 'why',
                cards: 'all',
                trendFactors: {
                    currentPrice: 2.5, buyPrice: 1.0, highestPrice: 3.0,
                    drawdownFromHighest: -16.7, profitPercent: 150.0, holdDuration: 60,
                    fdv: 99, earlyReturn: 7,
                },
                regularFactors: {},
            },
        };
        const okSell = {
            token_address: '0xtok', action: 'sell', executed: true,
            metadata: { trendFactors: { currentPrice: 2.5 }, execution_reason: 'ignored' },
        };
        const minimal = { token_address: '0xmin', action: 'unknown', chain: 'bsc' };
        const events = [
            { signal: buySignal, experimentInfo: { id: 'exp1', name: 'Exp One', mode: 'live', blockchain: 'bsc' } },
            { signal: sellSignal, experimentInfo: { id: 'exp1', mode: 'live', blockchain: 'all' } },
            { signal: okSell, experimentInfo: { id: 'e2', name: 'N', mode: 'backtest', blockchain: 'eth' } },
            { signal: minimal, experimentInfo: { id: 'e3', blockchain: 'bsc' } },
            { signal: buySignal, experimentInfo: null },
        ];
        const rows = [];
        const logs = [];
        const mockClient = {
            from(table) {
                if (table === 'strategy_signals') {
                    const chain = {
                        select: () => chain,
                        eq: () => chain,
                        lte: async () => ({ count: 4, error: null }),
                    };
                    return chain;
                }
                if (table === 'experiment_events') {
                    return {
                        insert: async (row) => { rows.push(JSON.parse(JSON.stringify(row))); return { error: null }; },
                    };
                }
                throw new Error(`unexpected table ${table}`);
            },
        };
        dbManager.isInitialized = true;
        dbManager.client = mockClient;
        dbManager.getClient = () => dbManager.client;
        const svc = new ExperimentEventService();
        svc._logger = {
            error: (module, message, meta) => logs.push({ module, message, error: String((meta && meta.error) || '') }),
            info: () => {}, warn: () => {},
        };
        for (const ev of events) {
            // `createEvent(signal, experimentInfo)` — null experimentInfo throws inside catch
            try {
                await svc.createEvent(ev.signal, ev.experimentInfo);
            } catch (e) {
                svc._logger.error('EventService', '创建事件异常', { error: e.message });
            }
        }
        setDbClient({ from(t) { throw new Error(`recorder: unexpected DB access on table ${t}`); } });
        out.push(moduleFixture({
            id: 'eng-live-telegram-events-003',
            description: 'ExperimentEventService.createEvent row shape (buy/sell/minimal/null experimentInfo; real JS + stub db)',
            target: 'support.event.scenario',
            calls: [{ id: 'ev', args: { env: {}, buyCount: 4, events }, expected: { rows, logs } }],
            tags: ['module-contract', 'live', 'telegram', 'event'],
            sourceTest: 'traders-live §4.10.4; m5_traders_support experiment_event_service_contract',
        }));
    }

    return out;
}

function genNonceRecoveryFixtures() {
    const BaseTrader = require(path.join(ROOT, 'src/trading-engine/traders/core/BaseTrader'));
    const proto = BaseTrader.prototype;
    const messages = [
        'nonce too low: next nonce 2, tx nonce 1',
        'nonce has already been used',
        'replacement transaction underpriced',
        'incorrect nonce',
        'gas price too low',
        'already known',
        'Already Known',
        'nonce too low', // exact phrase
        'tx already known to node',
        'insufficient funds for gas',
    ];
    const calls = messages.map((message, i) => ({
        id: `c${i + 1}`,
        target: 'traders.nonce_error_classify',
        args: { message },
        expected: {
            nonce: proto._isNonceError.call({}, { message }),
            alreadyKnown: proto._isAlreadyKnownError.call({}, { message }),
        },
    }));
    const rawCases = [
        { info: { payload: { params: ['0xdeadbeef'] } } },
        { transaction: '0xabcd' },
        { transaction: { serialized: '0x1234' } },
        {},
        { info: { payload: { params: ['not-hex'] } } },
        { transaction: 'nope', info: { payload: { params: [null] } } },
    ];
    for (const err of rawCases) {
        calls.push({
            id: `c${calls.length + 1}`,
            target: 'traders.nonce_error_raw_tx',
            args: { error: err },
            expected: { raw: proto._errorRawTx.call({}, err) },
        });
    }
    return [moduleFixture({
        id: 'eng-live-nonce-recovery-001',
        description: 'BaseTrader nonce/already-known error classification + raw-tx extraction sources (real JS BaseTrader)',
        target: null,
        calls: [],
        tags: ['module-contract', 'live', 'nonce'],
        sourceTest: 'traders-live §8.3 item 3; m5_traders_base nonce helpers',
    })].map(() => {
        const script = [];
        const outputs = {};
        for (const c of calls) {
            script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
            outputs[c.id] = c.expected;
        }
        return fixtureDoc({
            id: 'eng-live-nonce-recovery-001',
            description: 'BaseTrader nonce/already-known error classification + raw-tx extraction sources (real JS BaseTrader)',
            areas: ['live'],
            tags: ['module-contract', 'live', 'nonce'],
            kind: 'module_contract',
            sourceTest: 'traders-live §8.3 item 3; m5_traders_base nonce helpers',
            input: { module_calls: calls.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
            script,
            expect: { exit: 'ok', outputs },
            coverage: emptyCoverage(),
        });
    });
}


// ───────────────────────────── live wallet matrix (real JS engine + fake trader factory) ─────────────────────────────

function encryptDeterministicFixed(key, plain, saltHex, ivHex) {
    const nodeCrypto = require('crypto');
    const oldKey = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = key;
    const realRandom = nodeCrypto.randomBytes;
    const seq = [Buffer.from(saltHex, 'hex'), Buffer.from(ivHex, 'hex')];
    let i = 0;
    nodeCrypto.randomBytes = (n) => {
        const b = seq[i++];
        if (!b || b.length !== n) throw new Error(`unexpected randomBytes(${n})`);
        return b;
    };
    try {
        return new CryptoUtils().encrypt(plain);
    } finally {
        nodeCrypto.randomBytes = realRandom;
        if (oldKey === undefined) delete process.env.ENCRYPTION_KEY;
        else process.env.ENCRYPTION_KEY = oldKey;
    }
}

async function withLiveEnv(env, fn) {
    const keys = ['ANKR_HTTP_RPC_URL', 'ANKR_API_KEY', 'ANKR_WS_URL', 'ENCRYPTION_KEY'];
    const saved = {};
    for (const k of keys) saved[k] = process.env[k];
    for (const k of keys) delete process.env[k];
    for (const [k, v] of Object.entries(env || {})) process.env[k] = v;
    try {
        return await fn();
    } finally {
        for (const k of keys) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
    }
}

function makeExecMockClient(rows, errors) {
    return {
        from(table) {
            if (table !== 'executors') throw new Error(`recorder: unexpected DB table ${table}`);
            const eqs = {};
            const q = {
                select() { return q; },
                eq(k, v) { eqs[k] = v; return q; },
                single() {
                    const id = eqs.id;
                    if (errors && Object.prototype.hasOwnProperty.call(errors, id)) {
                        return Promise.resolve({ data: null, error: { message: errors[id] } });
                    }
                    const row = (rows || []).find((r) => r.id === id);
                    return Promise.resolve({
                        data: row ? { ...row } : null,
                        error: row ? null : { code: 'PGRST116', message: '不存在' },
                    });
                },
            };
            return q;
        },
    };
}

async function genLiveWalletMatrixFixture() {
    const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));
    const tradersModule = require(path.join(ROOT, 'src/trading-engine/traders/index.js'));
    const { ethers } = require('ethers');
    const KEY = 'fixture-wallet-matrix-key';
    const PK1 = '0x' + '22'.repeat(32);
    const ADDR1 = new ethers.Wallet(PK1).address;
    const PK2 = '0x' + '33'.repeat(32);
    const ADDR2 = new ethers.Wallet(PK2).address;
    const DEAD = '0xdeadbeef00000000000000000000000000000000';
    const CIPHER1 = encryptDeterministicFixed(KEY, PK1, '0102030405060708090a0b0c0d0e0f10', '1112131415161718191a1b1c1d1e1f20');
    const CIPHER2 = encryptDeterministicFixed(KEY, PK2, '2122232425262728292a2b2c2d2e2f30', '3132333435363738393a3b3c3d3e3f40');
    const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, setExperimentId() {} };
    const decryptMap = { [CIPHER1]: PK1, [CIPHER2]: PK2 };

    const cases = [
        { id: 'w01_missing_wallet_config', config: {} },
        { id: 'w02_mutual_exclusion', config: { wallet: { executorId: 'ex1', address: ADDR1, privateKey: CIPHER1 } } },
        { id: 'w03_config_pk_success_public_rpc', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } } },
        { id: 'w04_missing_address', config: { wallet: { privateKey: CIPHER1 } } },
        { id: 'w05_missing_private_key', config: { wallet: { address: ADDR1 } } },
        { id: 'w06_decrypt_failure', config: { wallet: { address: ADDR1, privateKey: 'corrupt' } } },
        {
            id: 'w07_executor_success_reserve',
            config: { wallet: { executorId: 'ex1' } },
            executorRows: [{ id: 'ex1', name: 'Executor One', address: ADDR2, auth_token: CIPHER2, blockchain: 'bsc', reserve_native: 0.25 }],
            primaryAddress: ADDR2,
            decryptMap: { [CIPHER2]: PK2 },
        },
        {
            id: 'w08_executor_reserve_shadowed_by_ws_live',
            config: { wallet: { executorId: 'ex1' } },
            wsLive: { reserveNative: 0.01 },
            executorRows: [{ id: 'ex1', name: 'Executor One', address: ADDR2, auth_token: CIPHER2, blockchain: 'bsc', reserve_native: 0.25 }],
            primaryAddress: ADDR2,
            decryptMap: { [CIPHER2]: PK2 },
        },
        {
            id: 'w09_executor_reserve_string',
            config: { wallet: { executorId: 'ex1' } },
            executors: { ex1: { name: 'E', address: ADDR2, auth_token: CIPHER2, blockchain: 'bsc', reserve_native: '0.4' } },
            primaryAddress: ADDR2,
            decryptMap: { [CIPHER2]: PK2 },
        },
        { id: 'w10_executor_missing', config: { wallet: { executorId: 'missing' } } },
        { id: 'w11_executor_db_error', config: { wallet: { executorId: 'ex1' } }, executorErrors: { ex1: 'db down' } },
        {
            id: 'w12_executor_blockchain_mismatch',
            config: { wallet: { executorId: 'ex1' } },
            executorRows: [{ id: 'ex1', name: 'E', address: ADDR2, auth_token: CIPHER2, blockchain: 'eth', reserve_native: 0.1 }],
            primaryAddress: ADDR2,
            decryptMap: { [CIPHER2]: PK2 },
        },
        {
            id: 'w13_executor_blockchain_null',
            config: { wallet: { executorId: 'ex1' } },
            executorRows: [{ id: 'ex1', name: 'E', address: ADDR2, auth_token: CIPHER2, blockchain: null, reserve_native: 0.1 }],
            primaryAddress: ADDR2,
            decryptMap: { [CIPHER2]: PK2 },
        },
        {
            id: 'w14_executor_decrypt_failure',
            config: { wallet: { executorId: 'ex1' } },
            executorRows: [{ id: 'ex1', name: 'E', address: ADDR2, auth_token: 'bad-token', blockchain: 'bsc', reserve_native: 0.1 }],
            primaryAddress: ADDR2,
        },
        {
            id: 'w15_config_address_mismatch',
            config: { wallet: { address: DEAD, privateKey: CIPHER1 } },
            primaryAddress: ADDR1,
            decryptMap: { [CIPHER1]: PK1 },
        },
        {
            id: 'w16_executor_address_mismatch',
            config: { wallet: { executorId: 'ex1' } },
            executorRows: [{ id: 'ex1', name: 'E', address: DEAD, auth_token: CIPHER2, blockchain: 'bsc', reserve_native: 0.1 }],
            primaryAddress: ADDR2,
            decryptMap: { [CIPHER2]: PK2 },
        },
        { id: 'w17_rpc_ankr_http_highest', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, env: { ANKR_HTTP_RPC_URL: 'https://ankr-http', ANKR_API_KEY: 'key', ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/abcdef/' }, primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w18_rpc_ankr_api_key', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, env: { ANKR_API_KEY: 'key123' }, primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w19_rpc_ankr_ws_key', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/abcdef0123/' }, primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w20_rpc_public_fallback', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w21_rpc_malformed_ws_fallback', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/XYZ/' }, primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w22_dual_platform_share_signer', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, platforms: ['fourmeme', 'flap'], primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w23_single_platform_no_share', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w24_set_wallet_error_passthrough', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, failSetWalletByPlatform: { fourmeme: 'Failed to set wallet: Invalid private key length' }, primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w25_share_signer_error_passthrough', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, platforms: ['fourmeme', 'flap'], failShareByPlatform: { flap: 'share boom' }, primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
        { id: 'w26_factory_create_error', config: { wallet: { address: ADDR1, privateKey: CIPHER1 } }, failCreate: 'factory boom', primaryAddress: ADDR1, decryptMap: { [CIPHER1]: PK1 } },
    ];

    const outputs = [];
    for (const c of cases) {
        const env = { ...(c.env || {}), ENCRYPTION_KEY: KEY };
        const rows = c.executorRows || (c.executors ? Object.entries(c.executors).map(([id, r]) => ({ id, ...r })) : []);
        setDbClient(makeExecMockClient(rows, c.executorErrors));
        const state = {
            platforms: c.platforms || ['fourmeme'],
            overrideAddress: c.walletAddressOverride || null,
            created: [],
        };
        const origCreate = tradersModule.createTrader;
        tradersModule.createTrader = (type, config) => {
            if (c.failCreate) throw new Error(c.failCreate);
            const platform = c.platforms && c.platforms.length === 2
                ? (type === 'flap' ? 'flap' : 'fourmeme')
                : (c.platforms ? c.platforms[0] : 'fourmeme');
            const rec = {
                platform,
                rpcUrl: config && config.network && config.network.rpcUrl ? config.network.rpcUrl : null,
                setWalletCalls: [],
                shareCalls: 0,
                shareFrom: [],
                walletPk: null,
                nativeBalanceCalls: 0,
                txWaitTimeoutMs: null,
                _trader: null,
            };
            const t = {
                wallet: null,
                provider: {},
                txWaitTimeoutMs: null,
                txSeenSignal: null,
                setLogger() {},
                async setWallet(pk) {
                    rec.setWalletCalls.push(pk);
                    if (c.failSetWalletByPlatform && c.failSetWalletByPlatform[platform]) {
                        throw new Error(c.failSetWalletByPlatform[platform]);
                    }
                    if (c.failSetWallet) throw new Error(c.failSetWallet);
                    rec.walletPk = pk;
                    const addr = state.overrideAddress || (pk === PK2 ? ADDR2 : ADDR1);
                    t.wallet = { privateKey: pk, address: addr };
                },
                async shareSignerFrom(other) {
                    rec.shareCalls += 1;
                    rec.shareFrom.push(other.wallet.address);
                    if (c.failShareByPlatform && c.failShareByPlatform[platform]) {
                        throw new Error(c.failShareByPlatform[platform]);
                    }
                    rec.walletPk = other.wallet.privateKey;
                    t.wallet = { ...other.wallet };
                },
                async getNativeBalance() {
                    rec.nativeBalanceCalls += 1;
                    return '1.0';
                },
            };
            rec._trader = t;
            state.created.push(rec);
            return t;
        };
        let res;
        try {
            res = await withLiveEnv(env, async () => {
                const engine = new FourMemeWssTradingEngine({ tradingMode: 'live', initialBalance: 100 });
                engine.logger = silentLogger;
                engine._logger = silentLogger;
                engine._experimentId = 'exp-1';
                engine._experiment = { config: c.config };
                engine._applyWsConfig({ live: c.wsLive || {} });
                engine._wsPlatforms = () => state.platforms.slice();
                engine._liveTraderTypeFor = (p) => (p === 'flap' ? 'flap' : 'fourmeme');
                engine._postTraderInit = async () => {};
                engine._fetchBnbUsdOnce = async () => {};
                engine._prefetchLiveNonce = () => {};
                engine._liveTraderMap = new Map();
                engine._trader = null;
                engine._walletAddress = null;
                engine._walletSource = null;
                engine._lastKnownBnbUsd = 0;
                try {
                    await engine._initializeLiveTrader();
                    return { ok: true, error: null, engine };
                } catch (e) {
                    return { ok: false, error: String(e && e.message ? e.message : e), engine };
                }
            });
        } finally {
            tradersModule.createTrader = origCreate;
        }
        if (res.ok) {
            const eng = res.engine;
            outputs.push({
                id: c.id,
                ok: true,
                error: null,
                walletAddress: eng._walletAddress,
                walletSource: eng._walletSource,
                reserveNative: eng._reserveNative.toString(),
                platforms: state.platforms.slice(),
                traders: state.created.map((r) => ({
                    platform: r.platform,
                    rpcUrl: r.rpcUrl,
                    setWalletCalls: r.setWalletCalls,
                    shareCalls: r.shareCalls,
                    shareFrom: r.shareFrom,
                    walletPk: r.walletPk,
                    nativeBalanceCalls: r.nativeBalanceCalls,
                    txWaitTimeoutMs: r._trader.txWaitTimeoutMs,
                })),
            });
        } else {
            outputs.push({ id: c.id, ok: false, error: res.error });
        }
    }
    setDbClient({
        from(table) { throw new Error(`recorder: unexpected DB access on table ${table}`); },
    });
    const rustCases = cases.map((c) => ({
        id: c.id,
        config: c.config,
        env: c.env || {},
        wsLive: c.wsLive || null,
        platforms: c.platforms || null,
        executorRows: (c.executorRows || (c.executors ? Object.entries(c.executors).map(([id, r]) => ({ id, ...r })) : [])),
        executorErrors: c.executorErrors || null,
        primaryAddress: c.primaryAddress || ADDR1,
        decryptMap: c.decryptMap || decryptMap,
        failSetWalletByPlatform: c.failSetWalletByPlatform || null,
        failShareByPlatform: c.failShareByPlatform || null,
        failCreate: c.failCreate || null,
    }));
    return [fixtureDoc({
        id: 'eng-live-wallet-matrix-001',
        description: 'live wallet/trader initialization matrix (real JS _initializeLiveTrader + fake trader factory): dual-source validation, executor load/decrypt/reserve, RPC resolution, dual-platform shareSigner, error passthrough',
        areas: ['live', 'wallet_matrix'],
        tags: ['module-contract', 'live', 'wallet-matrix'],
        kind: 'module_contract',
        sourceTest: 'traders-live §8.4 wallet_matrix; _test_live_executor_loading / _test_live_dual_platform / m5_live_wallet',
        input: { live_wallet_matrix: { cases: rustCases } },
        script: [{ op: 'module_call', id: 'matrix', target: 'support.live_wallet_matrix.scenario', args: { cases: rustCases } }],
        expect: { exit: 'ok', outputs: { matrix: outputs } },
        coverage: emptyCoverage(),
    })];
}



// ───────────────────────────── flap conversion error shape matrix ─────────────────────────────

function genFlapConversionFixtures() {
    const trader = Object.create(FlapPortalTrader.prototype);
    const errors = [
        { id: 'f01_string_selector', error: '0x6a855977' },
        { id: 'f02_data_exact', error: { data: '0x6a855977' } },
        { id: 'f03_data_uppercase', error: { data: '0X6A855977' } },
        { id: 'f04_nested_error_data', error: { error: { data: '0x6a855977' } } },
        { id: 'f05_info_error_data', error: { info: { error: { data: '0x6a855977' } } } },
        { id: 'f06_revert_object_data', error: { revert: { data: '0x6a855977' } } },
        { id: 'f07_revert_string', error: { revert: '0x6a855977' } },
        { id: 'f08_message_contains_selector', error: { message: 'execution reverted data="0x6a855977"' } },
        { id: 'f09_message_without_0x_false', error: { message: 'revert 6a855977' } },
        { id: 'f10_other_selector_false', error: { data: '0xdeadbeef', message: 'execution reverted' } },
        { id: 'f11_null_false', error: null },
        { id: 'f12_number_false', error: 123 },
        { id: 'f13_non_string_data_false', error: { data: 123, message: 'reverted' } },
        { id: 'f14_dead_data_message_selector_true', error: { data: '0xdeadbeef', message: '0x6a855977' } },
        { id: 'f15_nested_info_missing_false', error: { info: { error: {} }, message: 'execution reverted' } },
    ];
    const calls = errors.map(({ id, error }) => ({
        id,
        target: 'traders.flap_native_quote_error',
        args: { error },
        expected: { hit: trader._isNativeToQuoteSwapNotSupported(error) },
    }));
    const script = [];
    const outputs = {};
    for (const c of calls) {
        script.push({ op: 'module_call', id: c.id, target: c.target, args: c.args });
        outputs[c.id] = c.expected;
    }
    return [fixtureDoc({
        id: 'eng-live-flap-conversion-001',
        description: 'Flap NativeToQuoteSwapNotSupported (0x6a855977) nested revert error candidate matrix (real JS FlapPortalTrader._isNativeToQuoteSwapNotSupported)',
        areas: ['module_contract', 'live', 'flap_conversion'],
        tags: ['module-contract', 'live', 'flap-conversion'],
        kind: 'module_contract',
        sourceTest: 'traders-live §8.4 flap_conversion; _test_flap_quote_conversion A; T425',
        input: { module_calls: calls.map((c) => ({ id: c.id, target: c.target, args: c.args })) },
        script,
        expect: { exit: 'ok', outputs },
        coverage: emptyCoverage(),
    })];
}


// ───────────────────────────── live buy execution matrix ─────────────────────────────

function normJsTradeRow(t) {
    if (!t) return null;
    const m = t.metadata || {};
    return {
        direction: t.tradeDirection ?? null,
        inputAmount: t.inputAmount != null ? String(t.inputAmount) : null,
        outputAmount: t.outputAmount != null ? String(t.outputAmount) : null,
        unitPrice: t.unitPrice != null ? String(t.unitPrice) : null,
        success: t.success ?? null,
        isVirtualTrade: t.isVirtualTrade ?? null,
        txHash: t.txHash ?? null,
        metadata: {
            pointType: m.pointType ?? null,
            pointTypeCardQuota: m.pointTypeCardQuota ?? null,
            cardTrade: m.cardTrade ?? null,
            amountInBnb: m.amountInBnb ?? null,
            bnbUsd: m.bnbUsd ?? null,
            protocol: m.protocol ?? null,
            method: m.method ?? null,
        },
    };
}

async function runLiveBuyCase(c) {
    const { PortfolioManager } = require(path.join(ROOT, 'src/portfolio/core/PortfolioManager'));
    const Decimal = require(path.join(ROOT, 'node_modules/decimal.js'));
    const entities = require(path.join(ROOT, 'src/trading-engine/entities'));
    const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));
    const ADDR = '0xaaa0000000000000000000000000000000000001';
    const OTHER = '0xbbb0000000000000000000000000000000000002';
    const buyCalls = [];
    const alerts = [];
    const logs = [];
    const savedTrades = [];
    const buyResults = (c.buyResults || []).slice();
    const balances = (c.nativeBalances || []).slice();
    const trader = {
        wallet: { address: '0xmain' },
        async getNativeBalance() {
            if (balances.length > 0) return balances.shift();
            return '1.0';
        },
        async buyToken(token, amountInWei, options) {
            buyCalls.push({
                token,
                amountWei: amountInWei.toString(),
                slippageTolerance: options.slippageTolerance ?? null,
                maxGasPrice: options.maxGasPrice ?? null,
                minOutRatio: options.minOutRatio ?? null,
                expectedTokenOut: options.expectedTokenOut === undefined ? null : options.expectedTokenOut,
            });
            const r = buyResults.length > 0 ? buyResults.shift() : { success: true, actualAmountOut: '100', transactionHash: '0xtx-buy', gasUsed: '210000', gasPrice: '1000000000', protocol: 'FourMeme TokenManager2', method: 'buyTokenAMAP' };
            if (r && r.throw) throw new Error(r.throw);
            return {
                success: r.success !== false,
                actualAmountOut: r.actualAmountOut !== undefined ? r.actualAmountOut : '100',
                transactionHash: r.transactionHash !== undefined ? r.transactionHash : (r.success === false ? null : '0xtx-buy'),
                gasUsed: r.gasUsed ?? '210000',
                gasPrice: r.gasPrice ?? '1000000000',
                protocol: r.protocol ?? 'FourMeme TokenManager2',
                method: r.method ?? 'buyTokenAMAP',
                error: r.error ?? null,
                preflightReject: r.preflightReject === true,
            };
        },
    };
    const logger = {
        info: (exp, mod, msg) => logs.push({ level: 'info', mod, msg: String(msg) }),
        warn: (exp, mod, msg) => logs.push({ level: 'warn', mod, msg: String(msg) }),
        error: (exp, mod, msg) => logs.push({ level: 'error', mod, msg: String(msg) }),
        debug: (exp, mod, msg) => logs.push({ level: 'debug', mod, msg: String(msg) }),
    };
    const pm = new PortfolioManager();
    const pid = await pm.createPortfolio(1000, { blockchain: 'bsc' });
    if (c.seedHolding) {
        await pm.executeTrade(pid, c.seedHolding, 'buy', '1', 1, 0);
    }
    const self = Object.create(FourMemeWssTradingEngine.prototype);
    const reserve = c.reserveNative === undefined ? 0.01 : c.reserveNative;
    Object.assign(self, {
        _experimentId: 'exp-1',
        _isLive: true,
        logger,
        _logger: logger,
        _portfolioManager: pm,
        _portfolioId: pid,
        _trader: trader,
        _liveTraderMap: null,
        _liveTraderFor: () => trader,
        _tokenCards: new Map(),
        _roundLedger: new Map(),
        _buyFailStreak: new Map(),
        _buyBlockedTokens: new Set(),
        _buyCbFailures: 3,
        _nativeBalanceEpoch: 0,
        _nativeBalancePrefetch: null,
        _tradeAmount: c.tradeAmount === undefined ? 0.1 : c.tradeAmount,
        _cardsEnabled: c.cardsEnabled === true,
        _perCardBNB: c.perCard === undefined ? null : c.perCard,
        _pointTypeCardQuota: c.cardQuota || null,
        _liveMaxPositionTokens: c.maxPositionTokens || 0,
        _reserveNative: new Decimal(reserve),
        _liveSlippagePct: 5,
        _liveMaxGasPriceGwei: 10,
        _liveMinOutRatio: 0.5,
        _getBnbUsd: () => (c.bnbUsd === undefined ? 300 : c.bnbUsd),
        _notifyLiveAlert: (title, message) => { alerts.push({ title, message }); },
        _reconcileLiveCash: async () => {},
    });
    const RealTrade = entities.Trade;
    entities.Trade = class {
        constructor(d) { Object.assign(this, d); savedTrades.push(this); }
        async save() { return `trade-${savedTrades.length}`; }
    };
    const runs = [];
    try {
        for (let i = 0; i < (c.runs || 1); i++) {
            const signal = {
                tokenAddress: c.signalToken || ADDR,
                symbol: 'AAA',
                chain: 'bsc',
                price: c.price === undefined ? 1.5 : c.price,
                cards: c.cards === undefined ? null : c.cards,
                manualAmountBnb: c.manualAmountBnb === undefined ? null : c.manualAmountBnb,
                metadata: c.pointType ? { pointType: { type: c.pointType } } : {},
            };
            const res = await withFrozenDate(T0, () => self._executeBuyLive(signal, c.signalId || null, c.metadata || {}));
            runs.push({
                success: !!(res && res.success),
                reason: res && res.reason !== undefined ? res.reason : null,
                error: res && res.error !== undefined ? res.error : null,
                txHash: res && res.txHash !== undefined ? res.txHash : null,
                priceUsd: res && res.priceUsd !== undefined ? res.priceUsd : null,
                priceBnb: res && res.priceBnb !== undefined ? res.priceBnb : null,
            });
        }
    } finally {
        entities.Trade = RealTrade;
    }
    const streak = {};
    for (const [k, v] of [...self._buyFailStreak.entries()].sort((a, b) => a[0].localeCompare(b[0]))) streak[k] = v;
    const cards = {};
    for (const [k, v] of [...self._tokenCards.entries()].sort((a, b) => a[0].localeCompare(b[0]))) cards[k] = v;
    const ledger = {};
    for (const [k, v] of [...self._roundLedger.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        ledger[k] = { buyUsd: v.buyUsd, sellUsdGross: v.sellUsdGross, legCount: v.legCount };
    }
    return {
        id: c.id,
        runs,
        buyCalls,
        alerts: alerts.map((a) => a.title),
        buyFailStreak: streak,
        buyBlocked: [...self._buyBlockedTokens].sort(),
        tokenCards: cards,
        roundLedger: ledger,
        tradeRows: savedTrades.map(normJsTradeRow),
    };
}

async function genLiveBuyExecutionFixture() {
    const cases = [
        { id: 'b01_amount_zero', tradeAmount: -1 },
        { id: 'b02_cards_quota_math_success', tradeAmount: 0.1, cardsEnabled: true, perCard: 0.05, cards: 4, cardQuota: { market_maker_regular_pit: 0.5 }, pointType: 'market_maker_regular_pit', signalId: 'sig-cards', metadata: { loopCount: 1 } },
        { id: 'b03_manual_amount_overrides_cards', tradeAmount: 0.1, cardsEnabled: true, perCard: 0.05, cards: 4, manualAmountBnb: 0.3 },
        { id: 'b04_new_open_blocked_by_max_positions', tradeAmount: 0.1, maxPositionTokens: 1, seedHolding: '0xbbb0000000000000000000000000000000000002' },
        { id: 'b05_add_existing_allowed_by_max_positions', tradeAmount: 0.1, maxPositionTokens: 1, seedHolding: '0xaaa0000000000000000000000000000000000001', signalToken: '0xaaa0000000000000000000000000000000000001' },
        { id: 'b06_native_balance_insufficient_reserve', tradeAmount: 0.1, reserveNative: 0.02, nativeBalances: ['0.11'] },
        { id: 'b07_preflight_reject_no_breaker', tradeAmount: 0.1, buyResults: [{ success: false, error: 'tax too high', preflightReject: true }] },
        { id: 'b08_failure_streak_trips_breaker', tradeAmount: 0.1, runs: 3, buyResults: [{ success: false, error: 'first fail' }, { success: false, error: 'second fail' }, { success: false, error: 'third fail' }] },
        { id: 'b09_success_resets_streak', tradeAmount: 0.1, runs: 3, buyResults: [{ success: false, error: 'f1' }, { success: false, error: 'f2' }, { success: true, actualAmountOut: '100', transactionHash: '0xtx1' }] },
        { id: 'b10_actual_fill_estimate_fallback', tradeAmount: 0.1, price: 1.5, buyResults: [{ success: true, actualAmountOut: 'not-a-number', transactionHash: '0xtx1' }] },
        { id: 'b11_invalid_quantity_early_return', tradeAmount: 0.1, price: 0, bnbUsd: 0, buyResults: [{ success: true, actualAmountOut: '0', transactionHash: '0xtx1' }] },
        { id: 'b12_trader_exception_counts_failure', tradeAmount: 0.1, buyResults: [{ throw: 'rpc exploded' }] },
        { id: 'b13_bnbusd_zero_expected_null', tradeAmount: 0.1, price: 1.5, bnbUsd: 0 },
    ];
    const outputs = [];
    for (const c of cases) outputs.push(await runLiveBuyCase(c));
    return [fixtureDoc({
        id: 'eng-live-buy-execution-001',
        description: '_executeBuyLive branch matrix (real JS engine + fake trader/PM): amount zero, card quota, manual amount, max positions, reserve balance gate, preflightReject, streak/breaker, fill estimate fallback, invalid qty, trader exception, bnbUsd zero',
        areas: ['live', 'buy_execution'],
        tags: ['module-contract', 'live', 'buy-execution'],
        kind: 'module_contract',
        sourceTest: 'traders-live §8.4 buy_execution; m5_live_buy / _test_live_buy_amount_denomination',
        input: { live_buy_execution: { cases } },
        script: [{ op: 'module_call', id: 'buy', target: 'support.live_buy_execution.scenario', args: { cases } }],
        expect: { exit: 'ok', outputs: { buy: outputs } },
        coverage: emptyCoverage(),
    })];
}


// ───────────────────────────── live sell execution matrix ─────────────────────────────

function normSellTradeRow(t) {
    if (!t) return null;
    const m = t.metadata || {};
    return {
        direction: t.tradeDirection ?? null,
        inputAmount: t.inputAmount != null ? String(t.inputAmount) : null,
        outputAmount: t.outputAmount != null ? String(t.outputAmount) : null,
        unitPrice: t.unitPrice != null ? String(t.unitPrice) : null,
        success: t.success ?? null,
        isVirtualTrade: t.isVirtualTrade ?? null,
        txHash: t.txHash ?? null,
        metadata: {
            cardTrade: m.cardTrade ?? null,
            bnbReceived: m.bnbReceived != null ? String(m.bnbReceived) : null,
            sellPercentage: m.sellPercentage ?? null,
            dustClose: m.dustClose === true,
            expectedNativeOut: m.expectedNativeOut != null ? String(m.expectedNativeOut) : null,
            protocol: m.protocol ?? null,
            method: m.method ?? null,
        },
    };
}

async function runLiveSellCase(c) {
    const { PortfolioManager } = require(path.join(ROOT, 'src/portfolio/core/PortfolioManager'));
    const Decimal = require(path.join(ROOT, 'node_modules/decimal.js'));
    const entities = require(path.join(ROOT, 'src/trading-engine/entities'));
    const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine'));
    const ADDR = '0xaaa0000000000000000000000000000000000001';
    const sellCalls = [];
    const alerts = [];
    const savedTrades = [];
    let sellResults = (c.sellResults || []).slice();
    const trader = {
        wallet: { address: '0xmain' },
        async sellToken(token, amountOutWei, options) {
            sellCalls.push({
                token,
                amountWei: amountOutWei.toString(),
                slippageTolerance: options.slippageTolerance ?? null,
                maxGasPrice: options.maxGasPrice ?? null,
                minOutRatio: options.minOutRatio ?? null,
                expectedNativeOut: options.expectedNativeOut === undefined ? null : options.expectedNativeOut,
            });
            const r = sellResults.length > 0
                ? sellResults.shift()
                : { success: true, actualReceived: '0.0029', transactionHash: '0xsell', gasUsed: '150000', gasPrice: '50000000' };
            if (r && r.throw) throw new Error(r.throw);
            if (r.success === false) return { success: false, error: r.error || 'live 卖出交易失败' };
            return {
                success: true,
                actualReceived: r.actualReceived !== undefined ? r.actualReceived : '0.0029',
                transactionHash: r.transactionHash !== undefined ? r.transactionHash : '0xsell',
                gasUsed: r.gasUsed ?? '150000',
                gasPrice: r.gasPrice ?? '50000000',
                protocol: r.protocol ?? 'FourMeme TokenManager2',
                method: r.method ?? 'sellToken',
            };
        },
    };
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    const pm = new PortfolioManager();
    const pid = await pm.createPortfolio(1000, { blockchain: 'bsc' });
    if (c.seedHolding !== false) {
        await pm.executeTrade(pid, ADDR, 'buy', String(c.qty), c.buyPrice === undefined ? 0.1 : c.buyPrice, 0);
    }
    let poolStatus = c.seedHolding === false ? null : 'bought';
    const completedPairs = [];
    const tokenPool = {
        getToken: (a, ch) => ({ token: a, symbol: 'AAA', chain: ch || 'bsc', buyTime: T0, status: poolStatus }),
        addCompletedPair: (token, chain, pair) => { completedPairs.push(pair); },
        markAsSold: () => { poolStatus = 'sold'; },
    };
    const self = Object.create(FourMemeWssTradingEngine.prototype);
    const tokenCards = new Map();
    if (c.initialCards) tokenCards.set(ADDR, c.initialCards);
    const roundLedger = new Map();
    if (c.initialLedger) roundLedger.set(ADDR, { ...c.initialLedger });
    Object.assign(self, {
        _isLive: true,
        _experimentId: 'exp-1',
        logger,
        _logger: logger,
        _portfolioManager: pm,
        _portfolioId: pid,
        _liveRecordTrade: FourMemeWssTradingEngine.prototype._liveRecordTrade,
        _closeDustPosition: FourMemeWssTradingEngine.prototype._closeDustPosition,
        _reconcileLiveCash: async () => {},
        _dustCloseValueBnb: c.dustLine === undefined ? 0 : c.dustLine,
        _liveSlippagePct: 5,
        _liveMaxGasPriceGwei: 10,
        _liveMinOutRatio: 0.5,
        _getOnChainTokenBalance: async () => (c.onChainQty === undefined ? null : c.onChainQty),
        _getBnbUsd: () => 300,
        _liveGraduatedInfo: async () => ({ graduated: false, quoteToken: null }),
        _liveTraderFor: () => trader,
        _notifyLiveAlert: (title, message) => { alerts.push({ title, message }); },
        _tokenCards: tokenCards,
        _roundLedger: roundLedger,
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
    entities.Trade = class {
        constructor(d) { Object.assign(this, d); savedTrades.push(this); }
        async save() { return `trade-${savedTrades.length}`; }
    };
    const runs = [];
    try {
        for (let i = 0; i < (c.runs || 1); i++) {
            const signal = {
                tokenAddress: ADDR,
                symbol: 'AAA',
                chain: 'bsc',
                price: c.price === undefined ? 0.03 : c.price,
                sellPercentage: c.sellPct === undefined ? 1 : c.sellPct,
                cardTrade: c.cardTrade || null,
            };
            const res = await withFrozenDate(T0, () => self._executeSell(signal, `sig-${i + 1}`, {}, null));
            runs.push({
                success: !!(res && res.success),
                reason: res && res.reason !== undefined ? res.reason : null,
                error: res && res.error !== undefined ? res.error : null,
                externalDisposal: !!(res && res.externalDisposal),
                graduatedManual: !!(res && res.graduatedManual),
                dustClose: !!(res && res.dustClose),
                qtySold: res && res.qtySold !== undefined && res.qtySold !== null ? Number(res.qtySold) : null,
                bnbReceived: res && res.bnbReceived !== undefined && res.bnbReceived !== null ? Number(res.bnbReceived) : null,
                priceUsd: res && res.priceUsd !== undefined && res.priceUsd !== null ? Number(res.priceUsd) : null,
                txHash: res && res.txHash !== undefined ? res.txHash : null,
            });
        }
    } finally {
        entities.Trade = RealTrade;
    }
    const pos = pm.getPortfolio(pid)?.positions?.get(ADDR) || pm.getPortfolio(pid)?.positions?.get(ADDR.toLowerCase());
    const cards = {};
    for (const [k, v] of [...tokenCards.entries()].sort((a, b) => a[0].localeCompare(b[0]))) cards[k] = v;
    const ledger = {};
    for (const [k, v] of [...roundLedger.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        ledger[k] = { buyUsd: v.buyUsd, sellUsdGross: v.sellUsdGross, legCount: v.legCount };
    }
    const streak = {};
    for (const [k, v] of [...self._sellFailStreak.entries()].sort((a, b) => a[0].localeCompare(b[0]))) streak[k] = v;
    const cd = {};
    for (const [k, v] of [...self._sellCooldownUntil.entries()].sort((a, b) => a[0].localeCompare(b[0]))) cd[k] = v;
    return {
        id: c.id,
        runs,
        sellCalls,
        alerts: alerts.map((a) => a.title),
        tradeRows: savedTrades.map(normSellTradeRow),
        final: {
            positionAmount: pos ? pos.amount.toString() : null,
            tokenCards: cards,
            roundLedger: ledger,
            sellFailStreak: streak,
            sellCooldownUntilMs: cd,
            tokenPoolStatus: poolStatus,
            completedPairCount: completedPairs.length,
        },
    };
}

async function genLiveSellExecutionFixture() {
    const cases = [
        { id: 's01_no_holding', seedHolding: false, price: 0.03, sellPct: 1 },
        { id: 's02_partial_sell_50_with_card', qty: 100, buyPrice: 0.1, price: 0.03, sellPct: 0.5, initialCards: 2, initialLedger: { buyUsd: 30, sellUsdGross: 0, buyTime: T0, legCount: 0 }, cardTrade: { cards: 1, before: 2, after: 1 }, sellResults: [{ success: true, actualReceived: '0.00145', transactionHash: '0xsell1' }] },
        { id: 's03_full_sell_all_cards', qty: 100, buyPrice: 0.1, price: 0.03, sellPct: 1, initialCards: 2, initialLedger: { buyUsd: 30, sellUsdGross: 0, buyTime: T0, legCount: 0 }, cardTrade: { cards: 2, before: 2, after: 0 }, sellResults: [{ success: true, actualReceived: '0.0029', transactionHash: '0xsell2' }] },
        { id: 's04_trader_failure_short_cooldown', qty: 100, price: 0.03, sellPct: 1, sellResults: [{ success: false, error: 'Pancake: K' }] },
        { id: 's05_five_failures_breaker', qty: 100, price: 0.03, sellPct: 1, runs: 5, sellResults: [1, 2, 3, 4, 5].map((n) => ({ success: false, error: `fail ${n}` })) },
        { id: 's06_trader_throws', qty: 100, price: 0.03, sellPct: 1, sellResults: [{ throw: 'rpc exploded' }] },
        { id: 's07_external_disposal', qty: 100, price: 0.03, sellPct: 1, onChainQty: 0, sellResults: [] },
        { id: 's08_onchain_cap_sells_chain_qty', qty: 100, price: 0.03, sellPct: 1, onChainQty: 40, sellResults: [{ success: true, actualReceived: '0.00116', transactionHash: '0xsell3' }] },
        { id: 's09_failure_then_success_clears_state', qty: 100, price: 0.03, sellPct: 1, runs: 2, sellResults: [{ success: false, error: 'temp' }, { success: true, actualReceived: '0.0029', transactionHash: '0xok' }] },
        { id: 's10_actual_received_fallback_estimate', qty: 100, price: 0.03, sellPct: 1, sellResults: [{ success: true, actualReceived: '0', transactionHash: '0xsell4' }] },
    ];
    const outputs = [];
    for (const c of cases) outputs.push(await runLiveSellCase(c));
    return [fixtureDoc({
        id: 'eng-live-sell-execution-001',
        description: '_executeSell/_executeSellLive branch matrix (real JS engine + fake trader/PM): no holding, partial sell card ledger, full sell, failure cooldown, 5-failure breaker, trader exception, externalDisposal, on-chain cap, success clears streak/cooldown, received fallback',
        areas: ['live', 'sell_execution'],
        tags: ['module-contract', 'live', 'sell-execution'],
        kind: 'module_contract',
        sourceTest: 'traders-live §8.4 sell_execution; m5_live_sell',
        input: { live_sell_execution: { cases } },
        script: [{ op: 'module_call', id: 'sell', target: 'support.live_sell_execution.scenario', args: { cases } }],
        expect: { exit: 'ok', outputs: { sell: outputs } },
        coverage: emptyCoverage(),
    })];
}

// ───────────────────────────── default projection / zero-call ─────────────────────────────

function genDefaultProjectionFixtures() {
    const TOKEN = '0x1111111111111111111111111111111111111111';
    const createdAtMs = T0;
    const nowMs = T0 + 1000;
    const fa = new FA({});
    fa.registerToken(TOKEN, { createdAtMs, totalSupply: 1e9, name: 'T', symbol: 'T' });
    const factors = fa.buildFactorMap(TOKEN, nowMs);
    if (!factors) throw new Error('default projection: buildFactorMap returned null');
    const keys = [
        'issuerAccountState',
        'gmgnEntryChecked',
        'gmgnEntryPresent',
        'gmgnEntrySmartWallets',
        'gmgnEntryWhaleWallets',
        'gmgnEntryRenownedWallets',
    ];
    const six = {};
    for (const k of keys) six[k] = factors[k] === undefined ? null : factors[k];
    const hasMetadataKeys = {};
    for (const k of ['gmgnPreBuy', 'gmgnEntryObs', 'pointType']) {
        hasMetadataKeys[k] = Object.prototype.hasOwnProperty.call(factors, k);
    }
    const expected = { factors: six, hasMetadataKeys };
    const args = { token: TOKEN, createdAtMs, nowMs, totalSupply: 1e9, name: 'T', symbol: 'T' };
    const doc1 = fixtureDoc({
        id: 'eng-live-default-projection-zero-call-001',
        description: 'FA default projection 6 keys (issuerAccountState=null; gmgnEntryChecked=0; 4 gmgnEntry* null) + metadata marker keys absent (real JS FA)',
        areas: ['module_contract', 'live', 'default_projection'],
        tags: ['module-contract', 'live', 'default-projection'],
        kind: 'module_contract',
        sourceTest: 'traders-live §8.4 default_projection_zero_call; pointtype-arm-matrix factorKeys',
        input: { default_projection: args },
        script: [{ op: 'module_call', id: 'proj', target: 'support.default_projection.scenario', args }],
        expect: { exit: 'ok', outputs: { proj: expected } },
        coverage: emptyCoverage(),
    });
    const pack = {
        id: 'pack-dp',
        name: 'dp',
        version: 1,
        definition: {
            modules: {},
            buyLegs: [{ id: 'b1', priority: 1, condition: 'tokenAgeSec >= 5' }],
            sellLegs: [{ id: 's1', priority: 1, condition: 'profitPercent > 100', bypassDebounce: true }],
        },
    };
    const doc2 = {
        schema: SCHEMA,
        id: 'eng-live-default-projection-zero-call-002',
        description: 'default-off services zero-call: observationSignals absent -> no ObservationSignalService constructed; gate services untouched at initialize (rust-spec engine scenario)',
        kind: 'engine_scenario',
        areas: ['live', 'default_projection'],
        oracle: 'rust-spec',
        input: {
            engine: {
                class: 'fourmeme',
                trading_mode: 'virtual',
                engine_config: { initialBalance: 100 },
                experiment: {
                    id: 'exp-1',
                    experiment_name: 'default projection zero call',
                    status: 'initializing',
                    trading_mode: 'virtual',
                    blockchain: 'bsc',
                    config: { platform: 'fourmeme', strategyId: pack.id, tradeAmount: 0.1 },
                },
                base_config: { fourmemeWs: { corpusEnrich: { enabled: true }, gmgnPreBuy: { enabled: false } } },
            },
            db: { strategy_library: [pack] },
        },
        script: [{ op: 'initialize' }, { op: 'inspect_default_projection', id: 'proj' }],
        expect: {
            exit: 'ok',
            outputs: { proj: { observationService: false, liveTraders: 0 } },
            call_counts: { 'gate.prepare': 0, 'gate.fp': 0 },
        },
        coverage: emptyCoverage(),
        tags: ['engine-scenario', 'live', 'default-projection', 'rust-spec'],
    };
    return [doc1, doc2];
}

// ───────────────────────────── gate0 rust-spec fixtures (E2/E2b/E5-E11) ─────────────────────────────

const GATE0_HEADER = '[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：';
const GATE0_ZERO_CALLS = { preBuyCheck: 0, gmgn: 0, narrative: 0, opb: 0, corpus: 0 };

function gate0Leg(extra = {}) {
    return {
        id: 'b1',
        priority: 1,
        condition: 'tokenAgeSec >= 5',
        ...extra,
    };
}

function gate0SellLeg() {
    return { id: 's1', priority: 1, condition: 'profitPercent > 100', bypassDebounce: true };
}

function gate0Pack(id, modules, buyLegs, sellLegs) {
    return {
        id,
        name: id,
        version: 1,
        definition: {
            modules,
            buyLegs: buyLegs || [gate0Leg()],
            sellLegs: sellLegs || [gate0SellLeg()],
        },
    };
}

function gate0Fixture({ id, desc, config, pack, baseConfig, failFast, errorContains }) {
    const input = {
        engine: {
            class: 'fourmeme',
            trading_mode: 'virtual',
            engine_config: { initialBalance: 100 },
            experiment: {
                id: 'exp-1',
                experiment_name: id,
                status: 'initializing',
                trading_mode: 'virtual',
                blockchain: 'bsc',
                config: { platform: 'fourmeme', strategyId: pack.id, tradeAmount: 0.1, ...(config || {}) },
            },
            base_config: baseConfig || {},
        },
        db: { strategy_library: [pack] },
    };
    const expect = failFast
        ? {
            exit: 'startup_fail_fast',
            error_code: 'BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY',
            error_contains: [GATE0_HEADER, ...errorContains],
            calls: [],
            call_counts: GATE0_ZERO_CALLS,
        }
        : { exit: 'ok', error_code: null, error_contains: [], calls: [] };
    return {
        schema: SCHEMA,
        id,
        description: desc,
        areas: ['gate0'],
        oracle: 'rust-spec',
        input,
        script: [{ op: 'initialize' }],
        expect,
        coverage: emptyCoverage(),
        tags: ['gate0', 'rust-spec'],
    };
}


// ───────────────────────────── route harness (real express + fake supabase) ─────────────────────────────

const SAFE_EXECUTOR_COLS = ['id', 'name', 'address', 'blockchain', 'reserve_native', 'created_at', 'updated_at'];
const MANUAL_LIST_COLS = ['id', 'token_address', 'direction', 'amount_bnb', 'sell_pct', 'cards', 'status', 'requested_by', 'requested_at', 'executed_at', 'result', 'error'];

function projectRow(row, cols) {
    const out = {};
    for (const c of cols) out[c] = row[c] === undefined ? null : row[c];
    return out;
}

/** Minimal in-memory supabase-js query-builder emulation for route fixtures. */
function makeRouteDb(seed) {
    const state = {
        tables: {
            experiments: (seed.experiments || []).map((r) => ({ ...r })),
            experiment_tokens: (seed.experiment_tokens || []).map((r) => ({ id: r.id || `tok-${r.token_address}`, manual_sell_locked: false, manual_buy_locked: false, ...r })),
            manual_trade_requests: (seed.manual_trade_requests || []).map((r) => ({ ...r })),
            executors: (seed.executors || []).map((r) => ({ blockchain: 'bsc', reserve_native: 0.01, ...r })),
        },
        manualSeq: 0,
        executorSeq: 0,
        nowMs: T0,
    };
    function nextExecutorTimes() {
        state.executorSeq += 1;
        const t = iso(state.nowMs + state.executorSeq * 1000);
        return { created_at: t, updated_at: t };
    }
    function run(q) {
        const rows = state.tables[q.table];
        if (!rows) throw new Error(`fake route db: unknown table ${q.table}`);
        const matches = (r) => q.filters.every(([k, v]) => r[k] === v);
        if (q.op === 'select') {
            let out = rows.filter(matches).map((r) => ({ ...r }));
            if (q.count === true || q.count === 'exact') {
                return { data: null, count: out.length, error: null };
            }
            if (q.orderBy) {
                const [k, asc] = q.orderBy;
                out.sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (asc ? 1 : -1));
            }
            if (q.limit != null) out = out.slice(0, q.limit);
            if (q.cols && q.cols !== '*') {
                const cols = q.cols.split(',').map((s) => s.trim());
                out = out.map((r) => projectRow(r, cols));
            }
            if (q.single) {
                if (out.length === 0) return { data: null, error: { code: 'PGRST116', message: 'no rows' } };
                return { data: out[0], error: null };
            }
            return { data: out, error: null };
        }
        if (q.op === 'insert') {
            const inserted = [];
            for (const raw of q.insertRows) {
                if (q.table === 'executors') {
                    const dup = rows.some((r) => String(r.address).toLowerCase() === String(raw.address).toLowerCase());
                    if (dup) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
                    state.executorSeq += 1;
                    const t = iso(state.nowMs + state.executorSeq * 1000);
                    const row = { id: `exe-${state.executorSeq}`, ...raw, created_at: t, updated_at: t };
                    rows.push(row);
                    inserted.push(row);
                } else if (q.table === 'manual_trade_requests') {
                    state.manualSeq += 1;
                    const row = {
                        id: `req-${state.manualSeq}`,
                        experiment_id: raw.experiment_id,
                        token_address: raw.token_address,
                        direction: raw.direction,
                        amount_bnb: raw.amount_bnb ?? null,
                        sell_pct: raw.sell_pct ?? null,
                        cards: raw.cards ?? null,
                        status: 'pending',
                        requested_by: null,
                        requested_at: iso(state.nowMs + state.manualSeq * 1000),
                        executed_at: null,
                        result: null,
                        error: null,
                    };
                    rows.push(row);
                    inserted.push(row);
                } else {
                    const row = { ...raw };
                    rows.push(row);
                    inserted.push(row);
                }
            }
            if (q.single) return { data: inserted[0] ?? null, error: null };
            return { data: inserted, error: null };
        }
        if (q.op === 'update') {
            const updated = [];
            for (const r of rows) {
                if (!matches(r)) continue;
                Object.assign(r, q.patch);
                updated.push({ ...r });
            }
            if (q.single) {
                if (updated.length === 0) return { data: null, error: { code: 'PGRST116', message: 'no rows' } };
                return { data: updated[0], error: null };
            }
            return { data: updated, error: null };
        }
        if (q.op === 'delete') {
            const kept = [];
            for (const r of rows) {
                if (!matches(r)) kept.push(r);
            }
            state.tables[q.table] = kept;
            return { data: null, error: null };
        }
        throw new Error(`fake route db: unknown op ${q.op}`);
    }
    function makeChain(table) {
        const q = { table, op: 'select', cols: '*', filters: [], orderBy: null, limit: null, single: false, count: null, insertRows: null, patch: null };
        const chain = {
            select(cols, opts) { if (q.op === 'select') { q.cols = cols || '*'; } else if (cols && cols !== '*') { q.cols = cols; } if (opts && opts.count) q.count = opts.count; if (opts && opts.head) q.head = true; return chain; },
            insert(rows) { q.op = 'insert'; q.insertRows = Array.isArray(rows) ? rows : [rows]; return chain; },
            update(patch) { q.op = 'update'; q.patch = patch; return chain; },
            delete() { q.op = 'delete'; return chain; },
            eq(k, v) { q.filters.push([k, v]); return chain; },
            order(k, opts) { q.orderBy = [k, opts ? opts.ascending !== false : true]; return chain; },
            limit(n) { q.limit = n; return chain; },
            single() { q.single = true; return chain; },
            then(resolve, reject) {
                try {
                    let res = run(q);
                    if (q.single && !res.error && res.data && q.cols && q.cols !== '*' && q.op !== 'select') {
                        const cols = q.cols.split(',').map((s) => s.trim());
                        res = { ...res, data: projectRow(res.data, cols) };
                    }
                    resolve(res);
                } catch (e) {
                    reject(e);
                }
            },
        };
        return chain;
    }
    return {
        state,
        client: { from(table) { return makeChain(table); } },
    };
}

function purgeRouteModules(rels) {
    for (const rel of rels) {
        const p = require.resolve(path.join(ROOT, rel));
        delete require.cache[p];
    }
}

function makeExpressApp(seed, routerRel, purgeRels) {
    const db = makeRouteDb(seed);
    setDbClient(db.client);
    purgeRouteModules([routerRel, ...(purgeRels || [])]);
    const router = require(path.join(ROOT, routerRel));
    const express = require(path.join(ROOT, 'node_modules/express'));
    const app = express();
    app.use(router);
    return { app, db };
}

function invokeRoute(app, { method, path: urlPath, body }) {
    return new Promise((resolve, reject) => {
        let statusCode = 200;
        let settled = false;
        let timer = null;
        const finish = (v) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(v);
        };
        const req = {
            method: method.toUpperCase(),
            url: urlPath,
            originalUrl: urlPath,
            baseUrl: '',
            path: urlPath,
            headers: { 'content-type': 'application/json' },
            body: body === undefined ? {} : body,
            params: {},
            query: {},
            get() { return undefined; },
            on() {},
        };
        const res = {
            statusCode: 200,
            status(code) { statusCode = code; this.statusCode = code; return this; },
            json(payload) {
                const cloned = payload === undefined ? null : JSON.parse(JSON.stringify(payload));
                finish({ status: statusCode, body: cloned });
                return this;
            },
            send(payload) { return this.json(payload); },
            end() { finish({ status: statusCode, body: null }); return this; },
            set() { return this; },
            setHeader() { return this; },
            sendStatus(code) { this.status(code); this.json(null); return this; },
        };
        try {
            app(req, res);
        } catch (e) {
            if (!settled) { settled = true; if (timer) clearTimeout(timer); reject(e); }
        }
        timer = setTimeout(() => {
            if (!settled) { settled = true; reject(new Error(`route timeout: ${method} ${urlPath}`)); }
        }, 500);
    });
}

function routeScenarioToOutputs(results, ops) {
    return results.map((r, i) => ({ id: ops[i].id, status: r.status, body: r.body }));
}

async function genManualTradesRoutesFixture() {
    const ADDR1 = '0x1111111111111111111111111111111111111111';
    const ADDR2 = '0x2222222222222222222222222222222222222222';
    const ADDR3 = '0x3333333333333333333333333333333333333333';
    const seed = {
        experiments: [
            { id: 'exp-run', experiment_name: 'Run Exp', trading_mode: 'virtual', status: 'running' },
            { id: 'exp-stop', experiment_name: 'Stop Exp', trading_mode: 'virtual', status: 'stopped' },
            { id: 'exp-bt', experiment_name: 'Backtest Exp', trading_mode: 'backtest', status: 'stopped' },
        ],
        experiment_tokens: [
            { experiment_id: 'exp-run', token_address: ADDR1 },
            { experiment_id: 'exp-stop', token_address: ADDR1 },
            { experiment_id: 'exp-bt', token_address: ADDR1 },
        ],
    };
    const ops = [
        { id: 'm01_post_bad_address', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: '0x123', direction: 'buy', amountBnb: 0.5 } },
        { id: 'm02_post_bad_direction', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'hold', amountBnb: 0.5 } },
        { id: 'm03_post_bad_cards_zero', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'buy', cards: 0 } },
        { id: 'm04_post_bad_cards_fraction', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'buy', cards: 1.5 } },
        { id: 'm05_post_buy_both', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'buy', amountBnb: 0.5, cards: 2 } },
        { id: 'm06_post_buy_missing_amount', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'buy' } },
        { id: 'm07_post_buy_over_cap', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'buy', amountBnb: 100.1 } },
        { id: 'm08_post_sell_both', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'sell', cards: 2, sellPct: 0.5 } },
        { id: 'm09_post_sell_bad_pct', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'sell', sellPct: 0 } },
        { id: 'm10_post_missing_exp', op: 'manual_post', experimentId: 'exp-missing', body: { tokenAddress: ADDR1, direction: 'buy', amountBnb: 0.5 } },
        { id: 'm11_post_backtest', op: 'manual_post', experimentId: 'exp-bt', body: { tokenAddress: ADDR1, direction: 'buy', amountBnb: 0.1 } },
        { id: 'm12_post_token_not_in_pool', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR3, direction: 'buy', amountBnb: 0.5 } },
        { id: 'm13_post_buy_amount_ok', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'buy', amountBnb: 0.5 } },
        { id: 'm14_post_buy_cards_stopped_warning', op: 'manual_post', experimentId: 'exp-stop', body: { tokenAddress: ADDR1, direction: 'buy', cards: 3 } },
        { id: 'm15_post_sell_pct_ok', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'sell', sellPct: 0.5 } },
        { id: 'm16_post_sell_cards_ok', op: 'manual_post', experimentId: 'exp-run', body: { tokenAddress: ADDR1, direction: 'sell', cards: 2 } },
        { id: 'm17_get_list_run', op: 'manual_get', experimentId: 'exp-run' },
        { id: 'm18_get_list_stop', op: 'manual_get', experimentId: 'exp-stop' },
        { id: 'm19_put_sell_lock_bad_addr', op: 'manual_put_sell_lock', experimentId: 'exp-run', body: { tokenAddress: '0xbad', locked: true } },
        { id: 'm20_put_sell_lock_bad_bool', op: 'manual_put_sell_lock', experimentId: 'exp-run', body: { tokenAddress: ADDR1, locked: 'yes' } },
        { id: 'm21_put_sell_lock_not_in_pool', op: 'manual_put_sell_lock', experimentId: 'exp-run', body: { tokenAddress: ADDR2, locked: true } },
        { id: 'm22_put_sell_lock_ok', op: 'manual_put_sell_lock', experimentId: 'exp-run', body: { tokenAddress: ADDR1, locked: true } },
        { id: 'm23_put_buy_lock_bad_bool', op: 'manual_put_buy_lock', experimentId: 'exp-run', body: { tokenAddress: ADDR1, locked: 1 } },
        { id: 'm24_put_buy_lock_ok', op: 'manual_put_buy_lock', experimentId: 'exp-run', body: { tokenAddress: ADDR1, locked: false } },
    ];
    const results = await withFrozenDate(T0, async () => {
        const { app } = makeExpressApp(seed, 'src/web/routes/manual-trades.routes.js');
        const out = [];
        for (const o of ops) {
            let method, pathUrl;
            if (o.op === 'manual_post') { method = 'POST'; pathUrl = `/experiment/${o.experimentId}/manual-trade`; }
            else if (o.op === 'manual_get') { method = 'GET'; pathUrl = `/experiment/${o.experimentId}/manual-trades`; }
            else if (o.op === 'manual_put_sell_lock') { method = 'PUT'; pathUrl = `/experiment/${o.experimentId}/manual-sell-lock`; }
            else if (o.op === 'manual_put_buy_lock') { method = 'PUT'; pathUrl = `/experiment/${o.experimentId}/manual-buy-lock`; }
            else throw new Error(`unknown manual route op ${o.op}`);
            out.push(await invokeRoute(app, { method, path: pathUrl, body: o.body }));
        }
        return out;
    });
    return [fixtureDoc({
        id: 'eng-manual-trades-routes-001',
        description: 'manual-trades routes (real JS express router + in-memory DB mock): validation, backtest refusal, token pool check, 201 warning, GET history, sell/buy locks',
        areas: ['module_contract', 'manual_routes'],
        tags: ['module-contract', 'manual-trades-routes'],
        kind: 'module_contract',
        sourceTest: 'src/web/routes/manual-trades.routes.js + _test_manual_trade_queue',
        input: { route_scenario: { target: 'support.manual_routes.scenario', seed, operations: ops } },
        script: [{ op: 'module_call', id: 'routes', target: 'support.manual_routes.scenario', args: { seed, operations: ops } }],
        expect: { exit: 'ok', outputs: { routes: routeScenarioToOutputs(results, ops) } },
        coverage: { modules: ['manual-trades-routes'] },
    })];
}

async function genExecutorRoutesFixture() {
    const ADDR1 = '0x1111111111111111111111111111111111111111';
    const ADDR2 = '0x2222222222222222222222222222222222222222';
    const seed = {
        executors: [
            { id: 'exe-seed', name: 'seed', address: ADDR2, auth_token: 'opaque-cipher', created_at: iso(T0), updated_at: iso(T0) },
        ],
        experiments: [
            { id: 'exp-live-1', experiment_name: 'Live One', trading_mode: 'live', config: { wallet: { executorId: 'exe-seed' } } },
            { id: 'exp-live-2', experiment_name: null, trading_mode: 'live', config: { wallet: { executorId: 'exe-seed' } } },
            { id: 'exp-bt-1', experiment_name: 'Backtest One', trading_mode: 'backtest', config: { wallet: { executorId: 'exe-seed' } } },
        ],
    };
    const ops = [
        { id: 'e01_list', op: 'exec_list' },
        { id: 'e02_get_seed', op: 'exec_get', idArg: 'exe-seed' },
        { id: 'e03_get_missing', op: 'exec_get', idArg: 'missing' },
        { id: 'e04_post_empty_name', op: 'exec_post', body: { name: '  ', address: ADDR1, auth_token: 'opaque' } },
        { id: 'e05_post_bad_address', op: 'exec_post', body: { name: 'main', address: '0x123', auth_token: 'opaque' } },
        { id: 'e06_post_missing_token', op: 'exec_post', body: { name: 'main', address: ADDR1 } },
        { id: 'e07_post_negative_reserve', op: 'exec_post', body: { name: 'main', address: ADDR1, auth_token: 'opaque', reserve_native: -1 } },
        { id: 'e08_post_ok', op: 'exec_post', body: { name: ' main ', address: ADDR1, auth_token: 'ciphertext-executor-key', reserve_native: 0.5 } },
        { id: 'e09_post_duplicate', op: 'exec_post', body: { name: 'dup', address: ADDR1, auth_token: 'opaque' } },
        { id: 'e10_put_no_fields', op: 'exec_put', idArg: 'exe-1', body: {} },
        { id: 'e11_put_bad_address', op: 'exec_put', idArg: 'exe-1', body: { address: '0xbad' } },
        { id: 'e12_put_negative_reserve', op: 'exec_put', idArg: 'exe-1', body: { reserve_native: -2 } },
        { id: 'e13_put_ok_rename', op: 'exec_put', idArg: 'exe-1', body: { name: 'renamed' } },
        { id: 'e14_put_missing', op: 'exec_put', idArg: 'missing', body: { name: 'x' } },
        { id: 'e15_delete_linked', op: 'exec_delete', idArg: 'exe-seed' },
        { id: 'e16_delete_ok', op: 'exec_delete', idArg: 'exe-1' },
        { id: 'e17_list_after_delete', op: 'exec_list' },
    ];
    const results = await withFrozenDate(T0, async () => {
        const { app } = makeExpressApp(seed, 'src/web/routes/executors.routes.js', ['src/web/services/ExecutorService.js']);
        const out = [];
        for (const o of ops) {
            let method, pathUrl, body;
            if (o.op === 'exec_list') { method = 'GET'; pathUrl = '/'; }
            else if (o.op === 'exec_get') { method = 'GET'; pathUrl = `/${o.idArg}`; }
            else if (o.op === 'exec_post') { method = 'POST'; pathUrl = '/'; body = o.body; }
            else if (o.op === 'exec_put') { method = 'PUT'; pathUrl = `/${o.idArg}`; body = o.body; }
            else if (o.op === 'exec_delete') { method = 'DELETE'; pathUrl = `/${o.idArg}`; }
            else throw new Error(`unknown executor route op ${o.op}`);
            out.push(await invokeRoute(app, { method, path: pathUrl, body }));
        }
        return out;
    });
    return [fixtureDoc({
        id: 'eng-manual-executors-routes-001',
        description: 'executors routes (real JS express router + ExecutorService + in-memory DB mock): CRUD validation, safe columns (auth_token never returned), linked-live-experiment delete refusal',
        areas: ['module_contract', 'manual_routes'],
        tags: ['module-contract', 'executors-routes'],
        kind: 'module_contract',
        sourceTest: 'src/web/routes/executors.routes.js + src/web/services/ExecutorService.js',
        input: { route_scenario: { target: 'support.executors.routes.scenario', seed, operations: ops } },
        script: [{ op: 'module_call', id: 'routes', target: 'support.executors.routes.scenario', args: { seed, operations: ops } }],
        expect: { exit: 'ok', outputs: { routes: routeScenarioToOutputs(results, ops) } },
        coverage: { modules: ['executors-routes'] },
    })];
}

function genGate0RustSpecFixtures() {
    const unifiedModules = { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', factorCheck: 'v1' };
    const out = [];

    out.push(gate0Fixture({
        id: 'eng-gate0-e2-module-non-v2',
        desc: 'E2: strategy pack factor-gate modules non-v2 (M3 helper messages in module key order)',
        pack: gate0Pack('pack-e2', { buyPointCheck: 'v1', cheatCheck: 'v1', actFrontGate: 'v1', factorCheck: 'v1' }),
        failFast: true,
        errorContains: [
            '策略包 modules.buyPointCheck="v1" 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移',
            '策略包 modules.cheatCheck="v1" 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移',
            '策略包 modules.actFrontGate="v1" 为 Jev 代（非因子代 "v2"）—— Jev v1 不迁移',
        ],
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e2b-missing-factorcheck',
        desc: 'E2b U1: three gate modules v2 but factorCheck absent -> fail-fast',
        pack: gate0Pack('pack-e2b-fc', { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' }),
        failFast: true,
        errorContains: ['策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）'],
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e2b-signalgate-no-gates',
        desc: 'E2b U2: signalGate buy leg with no gate modules -> missing gate keys + factorCheck + signalGate reason',
        pack: gate0Pack('pack-e2b-sg', {}, [gate0Leg({ signalGate: { maxTriggers: 1 } })]),
        failFast: true,
        errorContains: [
            '策略包 modules.cheatCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 "v2"）',
            '策略包 modules.actFrontGate 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 "v2"）',
            '策略包 modules.buyPointCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 "v2"）',
            '策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）',
            '策略包含 signalGate 买腿但 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 "v2" 且 factorCheck 在场）',
        ],
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e5-experiment-prebuy',
        desc: 'E5: experiment.config.preBuyCheck present -> legacy preBuy chain fail-fast',
        config: { preBuyCheck: { foo: 1 } },
        pack: gate0Pack('pack-e5', unifiedModules),
        failFast: true,
        errorContains: ['实验配置 config.preBuyCheck 在场（={"foo":1}）—— legacy preBuy 链不迁移'],
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e5-base-prebuy-ok',
        desc: 'E5 positive: base_config root preBuyCheck object does NOT trigger (experiment own key only)',
        pack: gate0Pack('pack-e5-ok', unifiedModules),
        baseConfig: { preBuyCheck: { knownFactorShortCircuit: true } },
        failFast: false,
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e6-permanent-block',
        desc: 'E6: experiment.config.strategiesConfig.permanentBlockCondition non-empty -> fail-fast',
        config: { strategiesConfig: { permanentBlockCondition: 'block == 1' } },
        pack: gate0Pack('pack-e6', unifiedModules),
        failFast: true,
        errorContains: ['实验配置 config.strategiesConfig.permanentBlockCondition 在场（="block == 1"）—— legacy 永久阻断链不迁移'],
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e8-default-off-services',
        desc: 'E8: four default-off services explicitly enabled under fourmemeWs -> fail-fast (4 ordered items)',
        config: {
            fourmemeWs: {
                gmgnPreBuy: { enabled: true },
                gmgnWalletStats: { enabled: true },
                accountHealthCheck: { enabled: true },
                gmgnEntryCheck: { enabled: true },
            },
        },
        pack: gate0Pack('pack-e8', unifiedModules),
        failFast: true,
        errorContains: [
            '实验配置 config.fourmemeWs.gmgnPreBuy.enabled=true（gmgnPreBuy 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移',
            '实验配置 config.fourmemeWs.gmgnWalletStats.enabled=true（gmgnWalletStats 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移',
            '实验配置 config.fourmemeWs.accountHealthCheck.enabled=true（accountHealthCheck 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移',
            '实验配置 config.fourmemeWs.gmgnEntryCheck.enabled=true（gmgnEntryCheck 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移',
        ],
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e8-observation-exception-ok',
        desc: 'E8 exception: observationSignals.enabled=true does NOT fail-fast (in-scope default-off service)',
        config: { observationSignals: { enabled: true }, fourmemeWs: { observationSignals: { enabled: true } } },
        pack: gate0Pack('pack-e8-obs', unifiedModules),
        failFast: false,
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e10-corpus-enrich-ok',
        desc: 'E10: corpusEnrich base/experiment true is active config and does NOT trigger Gate 0',
        config: { fourmemeWs: { corpusEnrich: { enabled: true } }, flapWs: { corpusEnrich: { enabled: true } } },
        baseConfig: { fourmemeWs: { corpusEnrich: { enabled: true } } },
        pack: gate0Pack('pack-e10', unifiedModules),
        failFast: false,
    }));

    out.push(gate0Fixture({
        id: 'eng-gate0-e11-backtest-key-ignored-ok',
        desc: 'E11: experiment.config.backtest.knownFactorShortCircuit is ignored by M5 realtime/virtual',
        config: { backtest: { knownFactorShortCircuit: true } },
        pack: gate0Pack('pack-e11', unifiedModules),
        failFast: false,
    }));

    out.push({
        schema: SCHEMA,
        id: 'eng-e9-retired-stall-close',
        description: 'E9: strategy pack carries retired definition.stallClose -> regular fail-fast [T233] (non-Gate0 error path)',
        areas: ['failfast'],
        oracle: 'rust-spec',
        input: {
            engine: {
                class: 'fourmeme',
                trading_mode: 'virtual',
                engine_config: { initialBalance: 100 },
                experiment: {
                    id: 'exp-1',
                    experiment_name: 'e9 legacy embedded legs',
                    status: 'initializing',
                    trading_mode: 'virtual',
                    blockchain: 'bsc',
                    config: {
                        platform: 'fourmeme',
                        strategyId: 'pack-e9',
                        tradeAmount: 0.1,
                    },
                },
                base_config: {},
            },
            db: { strategy_library: [{
                ...gate0Pack('pack-e9', {}, undefined, undefined),
                definition: {
                    modules: {},
                    stallClose: { idleSec: 55 },
                    buyLegs: [gate0Leg()],
                    sellLegs: [gate0SellLeg()],
                },
            }] },
        },
        script: [{ op: 'initialize' }],
        expect: {
            exit: 'startup_fail_fast',
            error_contains: ['[T233]', '已退役段 stallClose'],
            calls: [],
            call_counts: GATE0_ZERO_CALLS,
        },
        coverage: emptyCoverage(),
        tags: ['failfast', 'rust-spec'],
    });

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
        ...genGate0RustSpecFixtures(),
        ...(await genTelegramEventFixtures()),
        ...genNonceRecoveryFixtures(),
        ...(await genManualTradesRoutesFixture()),
        ...(await genExecutorRoutesFixture()),
        ...(await genLiveWalletMatrixFixture()),
        ...genDefaultProjectionFixtures(),
        ...genFlapConversionFixtures(),
        ...(await genLiveBuyExecutionFixture()),
        ...(await genLiveSellExecutionFixture()),
    ];
    return docs;
}

function buildArtifacts(docs, only) {
    const gate = loadExistingGate0();
    const docIds = new Set(docs.map((d) => d.id));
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
    const entries = gate.entries.filter((e) => !docIds.has(e.id)).concat(generated.map((g) => g.entry));
    // index.json sorted by id for stable ordering; fixture_runner merges coverage in index order.
    entries.sort((a, b) => a.id.localeCompare(b.id));
    const coverage = buildCoverage(entries);
    return {
        generated,
        writeSet: generated.filter((g) => g.write),
        entries,
        indexText: jsonText(entries),
        coverageText: jsonText(coverage),
        gateEntries: gate.entries.filter((e) => !docIds.has(e.id)),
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
