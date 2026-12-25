#!/usr/bin/env node
'use strict';
/**
 * M2 backtest coverage / differential gate (backtest-engine.md §6.3 / §11.3 / §10 T9).
 *
 * Universe = `docs/rust-migration/pointtype-arm-matrix.json`
 *   (29 pointTypes / 7 sellPointTypes / 119 gateArms / 490 factorKeys),
 * cross-checked against live JS registries (PT333 / SPT8 / FP183 / FA490).
 *
 * Report distinguishes:
 *   - m2T9Independent: only M2-T9 fixtures (independent backtest fixtures)
 *   - m2BacktestAll:   all M2 backtest fixtures (M2-T2/T3/T4/T9, ...)
 *   - indirectM1M3M5:  real M1/M3 fixture cross-reference + M5 engine fixtures
 *   - union:           M2 backtest ∪ indirect M1/M3/M5
 *
 * It NEVER fakes a full PASS: the top-level `pass` is true only when the M2
 * independent diff, the all-M2 diff and the union diff are all empty AND
 * registry/index consistency is clean. The actual missing lists are emitted in
 * full under `diff`.
 *
 * Writes docs/rust-migration/gates/m2-coverage-report.json (override `--report`).
 * Usage: node scripts/rust-parity/check-m2-coverage.cjs [--report <path>] [--quiet]
 * Exit: 0 = PASS, 1 = incomplete diff / consistency failure, 2 = usage/IO error.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
    const out = {
        report: path.join(ROOT, 'docs/rust-migration/gates/m2-coverage-report.json'),
        quiet: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--report') out.report = path.resolve(argv[++i]);
        else if (a === '--quiet') out.quiet = true;
        else if (a === '--help' || a === '-h') {
            console.log('usage: node scripts/rust-parity/check-m2-coverage.cjs [--report <path>] [--quiet]');
            process.exit(0);
        } else {
            console.error(`unknown argument: ${a}`);
            process.exit(2);
        }
    }
    return out;
}
const ARGS = parseArgs(process.argv.slice(2));
const log = (...a) => { if (!ARGS.quiet) console.log(...a); };

function readJson(p) {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}
function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}
function union(...lists) {
    const s = new Set();
    for (const l of lists || []) for (const x of l) s.add(x);
    return [...s].sort();
}
function emptyByFixture() {
    return { pointTypes: {}, sellPointTypes: {}, gateArms: {}, factorKeys: {} };
}
const SECTIONS = ['pointTypes', 'sellPointTypes', 'gateArms', 'factorKeys'];
const EXPECTED_COUNTS = { pointTypes: 29, sellPointTypes: 7, gateArms: 119, factorKeys: 490 };

// ───────────────────────────── universe + JS registries ─────────────────────────────

const MATRIX_PATH = path.join(ROOT, 'docs/rust-migration/pointtype-arm-matrix.json');
const MATRIX = readJson(MATRIX_PATH);

function safeRequire(rel) {
    return require(path.join(ROOT, rel));
}
const PTR = safeRequire('src/market-analysis/point-type-router.js');
const SPTR = safeRequire('src/market-analysis/sell-point-type-router.js');
const FP = safeRequire('src/market-analysis/factor-pre-buy-check.js');
const FA = safeRequire('src/services/FourMemeFactorAggregator.js');
const FR = safeRequire('src/market-analysis/factor-responders.js');

const universe = {
    pointTypes: MATRIX.pointTypes.map((x) => x.id).sort(),
    sellPointTypes: MATRIX.sellPointTypes.map((x) => x.id).sort(),
    gateArms: MATRIX.gateArms.codes.slice().sort(),
    factorKeys: MATRIX.factorKeys.keys.slice().sort(),
};
const registry = {
    pointTypes: PTR.POINT_TYPES.map((x) => x.id).sort(),
    sellPointTypes: SPTR.SELL_POINT_TYPES.map((x) => x.id).sort(),
    gateArms: Object.keys(FP.GATE_ARM_CODES || {}).sort(),
    factorKeys: [...new FA({}).getFactorKeys()].sort(),
    versions: {
        POINT_TYPE_VERSION: PTR.POINT_TYPE_VERSION,
        SELL_POINT_TYPE_VERSION: SPTR.SELL_POINT_TYPE_VERSION,
        FACTOR_PREBUY_VERSION: FP.FACTOR_PREBUY_VERSION,
        CHEAT_FACTOR_VERSION: FR.CHEAT_FACTOR_VERSION,
        ACT_FRONT_FACTOR_VERSION: FR.ACT_FRONT_FACTOR_VERSION,
        BUY_POINT_FACTOR_VERSION: FR.BUY_POINT_FACTOR_VERSION,
    },
};

const registryCheck = { pass: true, sections: {}, versions: {} };
for (const sec of SECTIONS) {
    const u = universe[sec];
    const r = registry[sec];
    const missingFromRegistry = u.filter((x) => !r.includes(x));
    const extraInRegistry = r.filter((x) => !u.includes(x));
    const ok = u.length === EXPECTED_COUNTS[sec]
        && r.length === EXPECTED_COUNTS[sec]
        && missingFromRegistry.length === 0
        && extraInRegistry.length === 0;
    registryCheck.sections[sec] = {
        ok,
        matrixCount: u.length,
        registryCount: r.length,
        expected: EXPECTED_COUNTS[sec],
        missingFromRegistry,
        extraInRegistry,
    };
    if (!ok) registryCheck.pass = false;
}
for (const [k, want] of Object.entries(MATRIX.versions || {})) {
    if (typeof want === 'string' && registry.versions[k] !== undefined) {
        const ok = registry.versions[k] === want;
        registryCheck.versions[k] = { matrix: want, registry: registry.versions[k], ok };
        if (!ok) registryCheck.pass = false;
    }
}
const universeSet = Object.fromEntries(SECTIONS.map((sec) => [sec, new Set(universe[sec])]));

// ───────────────────────────── M2 backtest fixtures ─────────────────────────────

const BACKTEST_DIR = path.join(ROOT, 'rust/fixtures/backtest');
const parentIndex = readJson(path.join(BACKTEST_DIR, 'fixture-index.json'));
const indexEntries = parentIndex.fixtures || [];
const m2IndexEntries = indexEntries.filter(
    (e) => (e.slice || '').startsWith('M2-') || String(e.file || '').startsWith('M2-')
);
const indexById = new Map(m2IndexEntries.map((e) => [e.id, e]));

const m2ConsistencyErrors = [];
const m2Fixtures = [];
const seenM2Ids = new Set();
function mergeCoverage(byFixture, cov, fixtureId, errors) {
    if (!cov || typeof cov !== 'object') {
        errors.push(`fixture ${fixtureId}: coverage must be an object`);
        return;
    }
    for (const sec of SECTIONS) {
        if (!cov[sec] || typeof cov[sec] !== 'object' || Array.isArray(cov[sec])) {
            errors.push(`fixture ${fixtureId}: coverage.${sec} must be object`);
            continue;
        }
        for (const [item, ids] of Object.entries(cov[sec])) {
            if (!universeSet[sec].has(item)) {
                errors.push(`fixture ${fixtureId}: unknown coverage item ${sec}.${item}`);
                continue;
            }
            if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !x)) {
                errors.push(`fixture ${fixtureId}: coverage.${sec}.${item} must be fixtureId string[]`);
                continue;
            }
            for (const ref of ids) {
                if (!byFixture[sec][item]) byFixture[sec][item] = [];
                if (!byFixture[sec][item].includes(ref)) byFixture[sec][item].push(ref);
            }
        }
    }
}

// Indexed M2 backtest fixtures + scan M2-T* dirs for unindexed files.
const m2Files = new Map(); // relPath -> { id, indexed }
for (const e of m2IndexEntries) {
    m2Files.set(String(e.file), { id: e.id, indexed: e });
}
for (const dirName of fs.readdirSync(BACKTEST_DIR).filter((d) => /^M2-T/.test(d) && fs.statSync(path.join(BACKTEST_DIR, d)).isDirectory()).sort()) {
    for (const f of fs.readdirSync(path.join(BACKTEST_DIR, dirName)).filter((x) => x.endsWith('.json') && x !== 'index.json').sort()) {
        const rel = `${dirName}/${f}`;
        if (!m2Files.has(rel)) {
            m2Files.set(rel, { id: f.replace(/\.json$/, ''), indexed: null });
            m2ConsistencyErrors.push(`unindexed M2 fixture file: ${rel}`);
        }
    }
}

const m2ByAll = emptyByFixture();
const m2ByT9 = emptyByFixture();
for (const [rel, info] of [...m2Files.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const abs = path.join(BACKTEST_DIR, rel);
    if (!fs.existsSync(abs)) {
        m2ConsistencyErrors.push(`missing M2 fixture file: ${rel}`);
        continue;
    }
    const bytes = fs.readFileSync(abs);
    const actualSha = sha256(bytes);
    let doc;
    try {
        doc = JSON.parse(bytes.toString('utf8'));
    } catch (err) {
        m2ConsistencyErrors.push(`invalid JSON ${rel}: ${err.message}`);
        continue;
    }
    const id = doc.fixtureId || info.id;
    if (seenM2Ids.has(id)) m2ConsistencyErrors.push(`duplicate M2 fixture id: ${id}`);
    seenM2Ids.add(id);
    const indexed = info.indexed;
    if (indexed) {
        if (indexed.sha256 !== actualSha) m2ConsistencyErrors.push(`sha256 mismatch ${rel}: index=${indexed.sha256} actual=${actualSha}`);
        if (indexed.id !== id) m2ConsistencyErrors.push(`id mismatch ${rel}: index=${indexed.id} doc=${id}`);
        if ((indexed.slice || '') !== (doc.slice || '')) m2ConsistencyErrors.push(`slice mismatch ${rel}`);
    }
    // N6: explicit lightweight-vs-full schema check. M2-T2/T3/T4/T9 small
    // fixtures use the lightweight `input`/`expected` envelope; full §7.3
    // skeleton fields are required only for fixtures that declare the full shape.
    const isFullSkeleton = doc.expect != null || doc.dbScript != null || doc.config != null;
    const schemaMode = isFullSkeleton ? 'full' : 'lightweight';
    const requiredKeys = isFullSkeleton
        ? ['fixtureId', 'slice', 'baselineCommit', 'locale', 'tz', 'versions', 'coverage',
           'clockScript', 'idScript', 'config', 'dbScript', 'settleScript', 'expect', 'expectMode']
        : ['fixtureId', 'slice', 'baselineCommit', 'locale', 'tz', 'versions', 'coverage',
           'clockScript', 'idScript', 'input', 'expected', 'expectMode'];
    const schemaGaps = [];
    for (const key of requiredKeys) {
        if (doc[key] == null) schemaGaps.push(`missing ${key}`);
    }
    if (doc.expectMode !== 'exact') schemaGaps.push('expectMode!=exact');
    if (doc.clockScript != null && (typeof doc.clockScript !== 'object' || Array.isArray(doc.clockScript))) {
        schemaGaps.push('clockScript not object');
    }
    if (doc.idScript != null && (typeof doc.idScript !== 'object' || Array.isArray(doc.idScript))) {
        schemaGaps.push('idScript not object');
    }
    mergeCoverage(m2ByAll, doc.coverage, id, m2ConsistencyErrors);
    if ((doc.slice || '').startsWith('M2-T9')) {
        mergeCoverage(m2ByT9, doc.coverage, id, m2ConsistencyErrors);
    }
    m2Fixtures.push({
        id,
        file: rel,
        slice: doc.slice || null,
        sha256: actualSha,
        expectMode: doc.expectMode || null,
        schemaMode,
        indexed: !!indexed,
        schemaOk: schemaGaps.length === 0,
        schemaGaps,
        coverageCounts: Object.fromEntries(SECTIONS.map((sec) => [sec, Object.keys((doc.coverage || {})[sec] || {}).length])),
    });
}
// Every coverage reference must point to a real M2 fixture id.
for (const sec of SECTIONS) {
    for (const [item, ids] of Object.entries(m2ByAll[sec])) {
        for (const ref of ids) {
            if (!seenM2Ids.has(ref)) m2ConsistencyErrors.push(`coverage.${sec}.${item} references unknown fixture ${ref}`);
        }
    }
}
const m2IndexConsistency = { pass: m2ConsistencyErrors.length === 0, errors: m2ConsistencyErrors };
const m2SchemaGaps = m2Fixtures.filter((f) => !f.schemaOk);
const m2T9Fixtures = m2Fixtures.filter((f) => (f.slice || '') === 'M2-T9');

// ───────────────────────────── indirect M1/M3 fixtures ─────────────────────────────

const m1m3 = { pointTypes: new Set(), sellPointTypes: new Set(), gateArms: new Set(), factorKeys: new Set() };
const m1m3Sources = { pointTypes: [], sellPointTypes: [], gateArms: [], factorKeys: [] };
const indirectErrors = [];

try {
    const truthP = path.join(ROOT, 'rust/fixtures/analysis/point-type/classify_point_truth.json');
    if (fs.existsSync(truthP)) {
        const d = readJson(truthP);
        for (const o of d.ops || []) if (o.targetType && universeSet.pointTypes.has(o.targetType)) m1m3.pointTypes.add(o.targetType);
        m1m3Sources.pointTypes.push('rust/fixtures/analysis/point-type/classify_point_truth.json');
    }
} catch (e) { indirectErrors.push(`point-type truth: ${e.message}`); }

try {
    const truthS = path.join(ROOT, 'rust/fixtures/analysis/point-type/classify_sell_truth.json');
    if (fs.existsSync(truthS)) {
        const d = readJson(truthS);
        for (const exp of Object.values(d.expect || {})) {
            if (exp && typeof exp.type === 'string' && universeSet.sellPointTypes.has(exp.type)) m1m3.sellPointTypes.add(exp.type);
        }
        m1m3Sources.sellPointTypes.push('rust/fixtures/analysis/point-type/classify_sell_truth.json');
    }
} catch (e) { indirectErrors.push(`sell-point truth: ${e.message}`); }

try {
    const dir = path.join(ROOT, 'rust/fixtures/analysis/factor-checks');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json').sort()) {
        const d = readJson(path.join(dir, file));
        const acc = new Set();
        const walk = (v) => {
            if (Array.isArray(v)) { for (const x of v) walk(x); return; }
            if (!v || typeof v !== 'object') return;
            for (const [k, val] of Object.entries(v)) {
                if (typeof val === 'string' && universeSet.gateArms.has(val)
                    && ['code', 'id', 'arm', 'reason'].includes(k)) acc.add(val);
                if (Array.isArray(val) && ['arms', 'rawHits', 'armAllow', 'codes', 'activeArms', 'exemptArm'].includes(k)) {
                    for (const s of val) if (typeof s === 'string' && universeSet.gateArms.has(s)) acc.add(s);
                }
                walk(val);
            }
            for (const k of Object.keys(v)) if (universeSet.gateArms.has(k)) acc.add(k);
        };
        walk(d);
        if (acc.size) m1m3Sources.gateArms.push({ file: `rust/fixtures/analysis/factor-checks/${file}`, items: acc.size });
        for (const a of acc) m1m3.gateArms.add(a);
    }
} catch (e) { indirectErrors.push(`factor-checks: ${e.message}`); }

try {
    const kf = path.join(ROOT, 'rust/fixtures/fa/t4e/fa-t4e-keys-001.json');
    if (fs.existsSync(kf)) {
        const d = readJson(kf);
        const set = d.expect && d.expect.keys && d.expect.keys.$jsSet;
        const liveSha = sha256([...new FA({}).getFactorKeys()].sort().join('\n'));
        const oracle = (d.jsOracle && d.jsOracle.getFactorKeys && d.jsOracle.getFactorKeys[0]) || {};
        const fullMatch = oracle.fullKeyCount === 490 && oracle.fullKeysSha256 === liveSha;
        if (fullMatch) {
            for (const k of universe.factorKeys) m1m3.factorKeys.add(k);
            m1m3Sources.factorKeys.push({
                file: 'rust/fixtures/fa/t4e/fa-t4e-keys-001.json',
                sliceKeys: Array.isArray(set) ? set.length : 0,
                fullKeyCount: oracle.fullKeyCount,
                fullKeysSha256: oracle.fullKeysSha256,
                fullMatch,
            });
        } else if (Array.isArray(set)) {
            for (const k of set) if (universeSet.factorKeys.has(k)) m1m3.factorKeys.add(k);
            m1m3Sources.factorKeys.push({ file: 'rust/fixtures/fa/t4e/fa-t4e-keys-001.json', sliceKeys: set.length, fullMatch });
        }
    }
} catch (e) { indirectErrors.push(`fa keys: ${e.message}`); }

// ───────────────────────────── indirect M5 engine fixtures ─────────────────────────────

const m5 = { pointTypes: new Set(), sellPointTypes: new Set(), gateArms: new Set(), factorKeys: new Set() };
const m5Errors = [];
let m5IndexCount = 0;
try {
    const EPS = path.join(ROOT, 'rust/fixtures/engine');
    const idxPath = path.join(EPS, 'index.json');
    const idxArr = readJson(idxPath);
    m5IndexCount = idxArr.length;
    for (const e of idxArr) {
        const p = path.join(EPS, e.file);
        if (!fs.existsSync(p)) { m5Errors.push(`missing engine fixture ${e.file}`); continue; }
        const bytes = fs.readFileSync(p);
        if (sha256(bytes) !== e.sha256) m5Errors.push(`engine fixture sha mismatch ${e.id}`);
        let doc;
        try { doc = JSON.parse(bytes.toString('utf8')); } catch (err) { m5Errors.push(`invalid engine fixture ${e.file}`); continue; }
        const cov = doc.coverage || (doc.expect && doc.expect.coverage) || {};
        for (const sec of SECTIONS) {
            for (const item of cov[sec] || []) {
                if (!universeSet[sec].has(item)) { m5Errors.push(`engine fixture ${e.id}: unknown ${sec}.${item}`); continue; }
                m5[sec].add(item);
            }
        }
    }
} catch (e) {
    m5Errors.push(`engine index: ${e.message}`);
}
const m5Consistency = { pass: m5Errors.length === 0, indexCount: m5IndexCount, errors: m5Errors };
const indirectM1M3M5 = {
    pointTypes: union([...m1m3.pointTypes], [...m5.pointTypes]),
    sellPointTypes: union([...m1m3.sellPointTypes], [...m5.sellPointTypes]),
    gateArms: union([...m1m3.gateArms], [...m5.gateArms]),
    factorKeys: union([...m1m3.factorKeys], [...m5.factorKeys]),
};

// ───────────────────────────── diff computation ─────────────────────────────

function coveredKeys(byFixture, sec) {
    return Object.keys(byFixture[sec]).sort();
}
function sectionReport(coveredSet, byFixture, sec) {
    const missing = universe[sec].filter((x) => !coveredSet.has(x));
    return {
        universe: universe[sec].length,
        covered: universe[sec].length - missing.length,
        missing,
        byFixture: byFixture ? byFixture[sec] : undefined,
    };
}
function coverageBlock(coveredSets, byFixture) {
    const out = {};
    for (const sec of SECTIONS) out[sec] = sectionReport(coveredSets[sec], byFixture, sec);
    return out;
}
function diffBlock(coverage) {
    const out = {};
    for (const sec of SECTIONS) out[sec] = coverage[sec].missing;
    return out;
}
function missingTotal(diff) {
    return SECTIONS.reduce((n, sec) => n + diff[sec].length, 0);
}

const m2AllSets = Object.fromEntries(SECTIONS.map((sec) => [sec, new Set(coveredKeys(m2ByAll, sec))]));
const m2T9Sets = Object.fromEntries(SECTIONS.map((sec) => [sec, new Set(coveredKeys(m2ByT9, sec))]));
const indirectSets = Object.fromEntries(SECTIONS.map((sec) => [sec, new Set(indirectM1M3M5[sec])]));
const unionSets = Object.fromEntries(SECTIONS.map((sec) => [
    sec,
    new Set(union([...m2AllSets[sec]], [...indirectSets[sec]])),
]));

const m2AllCoverage = coverageBlock(m2AllSets, m2ByAll);
const m2T9Coverage = coverageBlock(m2T9Sets, m2ByT9);
const indirectCoverage = {};
for (const sec of SECTIONS) {
    const missing = universe[sec].filter((x) => !indirectSets[sec].has(x));
    indirectCoverage[sec] = { universe: universe[sec].length, covered: universe[sec].length - missing.length, missing };
}
const m1m3CoverageOut = {};
const m5CoverageOut = {};
for (const sec of SECTIONS) {
    const m13Missing = universe[sec].filter((x) => !m1m3[sec].has(x));
    m1m3CoverageOut[sec] = {
        universe: universe[sec].length,
        covered: universe[sec].length - m13Missing.length,
        missing: m13Missing,
        sources: m1m3Sources[sec],
    };
    const m5Missing = universe[sec].filter((x) => !m5[sec].has(x));
    m5CoverageOut[sec] = { universe: universe[sec].length, covered: universe[sec].length - m5Missing.length, missing: m5Missing };
}
const unionCoverage = coverageBlock(unionSets, null);

const diffs = {
    m2T9Independent: diffBlock(m2T9Coverage),
    m2BacktestAll: diffBlock(m2AllCoverage),
    indirectM1M3M5: diffBlock(indirectCoverage),
    union: diffBlock(unionCoverage),
};
const m2T9GatePass = missingTotal(diffs.m2T9Independent) === 0;
const m2AllGatePass = missingTotal(diffs.m2BacktestAll) === 0;
const indirectGatePass = missingTotal(diffs.indirectM1M3M5) === 0;
const unionGatePass = missingTotal(diffs.union) === 0;
const consistencyPass = registryCheck.pass && m2IndexConsistency.pass && m5Consistency.pass && indirectErrors.length === 0;
const coveragePass = consistencyPass && m2T9GatePass && m2AllGatePass && unionGatePass;

// Independent M2-T9 fixture kinds (coverage gate only; does not claim full Gate acceptance).
const m2T9KindBreakdown = {
    pointTypeFixtures: m2T9Fixtures.filter((f) => f.id.startsWith('bt-pt-')).length,
    sellPointTypeFixtures: m2T9Fixtures.filter((f) => f.id.startsWith('bt-spt-')).length,
    gateArmFixtures: m2T9Fixtures.filter((f) => f.id.startsWith('bt-arm-')).length,
    factorKeyFixtures: m2T9Fixtures.filter((f) => f.id.startsWith('bt-key-')).length,
    baseT9Fixtures: m2T9Fixtures.filter((f) => f.id.startsWith('bt-t9-') || f.id.startsWith('bt-quirk-')).length,
    other: m2T9Fixtures.filter((f) => !/^(bt-pt-|bt-spt-|bt-arm-|bt-key-|bt-t9-|bt-quirk-)/.test(f.id)).length,
};
const m2T9IndependentScope = {
    pointTypes: 'bt-pt-<id>-001 (29): real JS classifyPointType + resolveGateActivation/gateUsage oracle; Rust replays richer_strategy::classify_point_type (the M2 backtest buy-path classifier) + M3 gate_layer activation/usage over hit+near-miss cases (171 cases).',
    sellPointTypes: 'bt-spt-<id>-001 (7) + bt-spt-active-fallback-001: real JS classifySellPointType / policy override / judgeSellGateLayer oracle; Rust replays both pure classification/policy validation and the real M2 ReplayEngine+BacktestRuntime buy->sell path asserting sell signal metadata.sellPointType/sellGateLayer.',
    gateArms: 'bt-arm-<code>-001 (119): each fixture has hit (arm activated+hit+blocked) and inactive (FP pruned, no gate row, pass) cases recorded from real JS evaluateFactorPreBuy (assessed wrap) + decideGateLayer/buildGateLayerSection. Rust replays through the M2 gate-layer seam evaluate_gate_layer_pure + FactorChecksGateKernel + real BuyPointCheckService(prebuilt) + FactorChecksPreBuyJudge; asserts five sections/gateLayer/rows/metaUpdate/activation/usage and zero AF/cheat/TPA/BP calls for pruned gates. Scope limitation: prebuilt snapshot seam, not full ReplayEngine tick->snapshot rebuild for each arm.',
    factorKeys: 'bt-key-full-490-001 + bt-key-types-001: all 490 FA keys (+2 shadow keys) recorded from real JS FactorBuilder.buildFactorValuesForTimeSeries; Rust builds richer_fa::FactorMap, runs the M2 adapter chain adapter_for_frame -> factor_results_to_jsval -> build_factor_values_for_time_series and asserts ordered 492 keys, exact values/types and 490-key set sha 07d95b...5039.',
    baseT9Fixtures: 'Existing 7 M2-T9 infrastructure fixtures (pure/block-clock/tick-object/mainloop/graduation/failed/stop) — no coverage claims.',
    notClaimed: 'This fixture coverage gate does NOT claim full M2-T9 Gate acceptance: 182 representative windows (w1~w4/golden-dog) warm+frozen large fixtures, full ReplayEngine tick replay for all 119 arms/29 pointTypes, real M1-T4+M3+M5 end-to-end Gate, IdKind/idScript full-site recording and compare.cjs backtest support remain open.',
};
const remainingFullGateGaps = [
    '182 representative windows (w1~w4/golden-dog) warm+frozen large fixtures and js-vs-rust full output diff are not done',
    'Full ReplayEngine tick->snapshot rebuild per pointType/arm (bt-pt classifications are classifier-stage; bt-arm fixtures use the gate-layer prebuilt-snapshot seam) is not done',
    'Real M1-T4 FA + M3 analysis/gate + M5 shared-module end-to-end Gate (non-oracle-stub) is not run',
    'IdKind/idScript full site recording not implemented (recorder fail-fasts on random/UUID; idScript={} asserted); compare.cjs backtest-fixture support not landed',
    'Standalone row-exact T5/T6/T7 scenario fixtures (full signals/trades/snapshots/stats per scenario with scripted ids/clock) are not recorded beyond the bt-spt runtime metadata scenarios',
];
const coverageComplete = coveragePass;
const fullGateComplete = false; // full M2-T9 Gate acceptance still open (see remainingFullGateGaps)
const pass = coveragePass; // pass == fixture coverage differential gate

const report = {
    schemaVersion: 1,
    generator: 'scripts/rust-parity/check-m2-coverage.cjs',
    spec: 'docs/rust-migration/specs/richer-backtest/backtest-engine.md §6.3 / §11.3 / §10 T9',
    matrix: 'docs/rust-migration/pointtype-arm-matrix.json',
    matrixBaselineCommit: MATRIX.baselineCommit || null,
    expectedCounts: EXPECTED_COUNTS,
    pass,
    coverageComplete,
    complete: coverageComplete && fullGateComplete,
    fullGateComplete,
    fullGateStatus: fullGateComplete ? 'PASS' : 'INCOMPLETE',
    status: pass ? 'COVERAGE_PASS_FULL_T9_INCOMPLETE' : 'INCOMPLETE_DIFF',
    honestDiffNote: 'pass/coverageComplete refer ONLY to the fixture coverage differential gate (M2-T9 independent / all-M2 / union diffs empty + registry/index consistency). complete/fullGateComplete stay false while 182 large windows, full ReplayEngine per-arm/pointType replay and the real M1-T4+M3+M5 end-to-end Gate remain open (see remainingFullGateGaps/knownGaps).',
    remainingFullGateGaps,
    registryCrossCheck: registryCheck,
    m2Fixtures: {
        index: 'rust/fixtures/backtest/fixture-index.json',
        count: m2Fixtures.length,
        m2T9Count: m2T9Fixtures.length,
        consistency: m2IndexConsistency,
        schemaConvention: 'M2 small-slice fixtures (M2-T2/T3/T4/T9) use the lightweight input/expected envelope: fixtureId, slice, baselineCommit, locale, tz, versions, coverage, clockScript, idScript, input, expected, expectMode. Full §7.3 skeleton fields (config/dbScript/settleScript/windowCreateTrace/graduationTrace/promiseAllFailureWinner/rosters/statsTradesPages/expect/observation) are required only for fixtures declaring the full shape (see scenario-spec §7.3 lightweight schema note).',
        schemaGaps: m2SchemaGaps,
        fixtures: m2Fixtures,
    },
    knownDifferences: [
        {
            id: 'M2-T9-KD-STATUS',
            area: 'engine internal status after replay',
            jsBehavior: 'AbstractTradingEngine.start() sets _status=RUNNING; _runMainLoop writes DB completed/failed in finally but leaves _status=RUNNING; getStats().engine.status reports running',
            rustBehavior: 'ReplayEngine::run() sets self.status=completed/failed (get_stats().engine.status reports final status)',
            observableSurface: 'DB experimentsWrites payloads and logs match exactly; only internal getStats().engine.status differs',
            fixtures: ['bt-t9-mainloop-stages-001', 'bt-t9-mainloop-graduation-001', 'bt-t9-mainloop-failed-001'],
            handling: 'not compared in fixtures; documented in fixture expected.notes and spec §10 T9; pending Lead decision/divergence registration (NOT self-registered; production Rust untouched)',
        },
        {
            id: 'M2-T9-KD-BLOCKCLOCK-RAW',
            area: 'BlockClock.blockIntervalMs raw property type',
            jsBehavior: 'constructor stores raw value (numeric string stays string, e.g. "250")',
            rustBehavior: 'from_value coerces via ToNumber and stores f64',
            observableSurface: 'numeric behavior, cadence, error messages and log text identical; raw property type differs (not exposed by Rust API)',
            fixtures: ['bt-t9-block-clock-001'],
            handling: 'fixture records blockIntervalMsNumeric + blockIntervalMsRaw; Rust test asserts exact numeric and raw-string numeric coercion; raw-string type retention noted only',
        },
        {
            id: 'M2-T9-KD-IDSCRIPT',
            area: 'IdKind/idScript recording',
            jsBehavior: 'Math.random/uuid/crypto.randomUUID patched deterministically by recorder; no calls in the 7 small fixtures',
            rustBehavior: 'n/a (no IDs generated in these fixtures)',
            observableSurface: 'all fixtures have idScript={} and Rust tests assert idScript is an empty object',
            fixtures: ['all M2-T9 fixtures'],
            handling: 'recorder fail-fasts if random/UUID calls occur (no silent drop); full site-mapped IdKind/idScript recording remains an M2-T9 gap',
        },
    ],
    knownGaps: [
        'Full M2-T9 Gate remains INCOMPLETE despite coverage diff=0: 182 representative windows (w1~w4/golden-dog) warm+frozen large fixtures and js-vs-rust full output diff are not done',
        'bt-arm-* fixtures replay the M2 gate-layer prebuilt-snapshot seam (evaluate_gate_layer_pure + real BuyPointCheckService prebuilt + FactorChecksPreBuyJudge), not full ReplayEngine tick->snapshot rebuild per arm; bt-pt-* are classifier-stage, bt-key-* are factor-adapter-stage',
        'Real M1-T4 FA + M3 analysis/gate + M5 shared-module end-to-end Gate (non-oracle-stub) is not run',
        'Standalone row-exact T5/T6/T7 scenario fixtures (full signals/trades/snapshots/stats with scripted ids/clock) are not recorded beyond the bt-spt buy->sell runtime metadata scenarios',
        'rust/fixtures/backtest compare.cjs backtest-fixture extension is not landed; T9 fixtures are replayed by Rust m2_t9_fixtures.rs only',
        'Full §7.3 skeleton fields are not used by M2 small-slice lightweight fixtures (config/dbScript/settleScript/traces/expect/observation)',
        'IdKind/idScript full site recording not exercised; random/UUID calls fail-fast; idScript={} asserted',
    ],
    backtestCoverage: {
        m2T9Independent: {
            fixtures: m2T9Fixtures.map((f) => f.id),
            kindBreakdown: m2T9KindBreakdown,
            scope: m2T9IndependentScope,
            executedBy: 'rust/crates/richer-backtest/tests/m2_t9_fixtures.rs (m2_t9_independent_* tests: point_types/replay, gate_arms/replay, factor_keys/replay, sell_point_types classify/policy + runtime replay, coverage tamper negative controls)',
            coveredCounts: {
                pointTypes: m2T9Coverage.pointTypes.covered,
                sellPointTypes: m2T9Coverage.sellPointTypes.covered,
                gateArms: m2T9Coverage.gateArms.covered,
                factorKeys: m2T9Coverage.factorKeys.covered,
            },
            coverage: m2T9Coverage,
            missingTotal: missingTotal(diffs.m2T9Independent),
            gatePass: m2T9GatePass,
        },
        m2BacktestAll: {
            fixtures: m2Fixtures.map((f) => f.id),
            coverage: m2AllCoverage,
            missingTotal: missingTotal(diffs.m2BacktestAll),
            gatePass: m2AllGatePass,
        },
        indirectM1M3M5: {
            note: 'Real M1/M3/M5 fixtures only — supplementary indirect coverage; NOT counted as M2-T9 independent coverage.',
            coverage: indirectCoverage,
            missingTotal: missingTotal(diffs.indirectM1M3M5),
            gatePass: indirectGatePass,
            m1m3: {
                consistency: { pass: indirectErrors.length === 0, errors: indirectErrors },
                coverage: m1m3CoverageOut,
            },
            m5: {
                consistency: m5Consistency,
                coverage: m5CoverageOut,
            },
        },
        union: {
            note: 'M2 backtest fixtures ∪ M1/M3/M5 real fixtures (indirect).',
            coverage: unionCoverage,
            missingTotal: missingTotal(diffs.union),
            gatePass: unionGatePass,
        },
    },
    diff: diffs,
    diffCounts: Object.fromEntries(Object.entries(diffs).map(([k, d]) => [
        k,
        Object.fromEntries(SECTIONS.map((sec) => [sec, d[sec].length])),
    ])),
    summary: pass
        ? `COVERAGE PASS (diff=0 for M2-T9 independent, all-M2 and union; registry/index consistency OK); FULL M2-T9 GATE ${fullGateComplete ? 'PASS' : 'INCOMPLETE'} (remaining gaps: ${remainingFullGateGaps.length})`
        : `INCOMPLETE (honest diff): m2T9Independent missing pt=${diffs.m2T9Independent.pointTypes.length}/spt=${diffs.m2T9Independent.sellPointTypes.length}/arms=${diffs.m2T9Independent.gateArms.length}/keys=${diffs.m2T9Independent.factorKeys.length}; `
          + `m2BacktestAll missing ${diffs.m2BacktestAll.pointTypes.length}/${diffs.m2BacktestAll.sellPointTypes.length}/${diffs.m2BacktestAll.gateArms.length}/${diffs.m2BacktestAll.factorKeys.length}; `
          + `indirect(M1/M3/M5) covered ${indirectCoverage.pointTypes.covered}/${indirectCoverage.sellPointTypes.covered}/${indirectCoverage.gateArms.covered}/${indirectCoverage.factorKeys.covered} (missing ${diffs.indirectM1M3M5.pointTypes.length}/${diffs.indirectM1M3M5.sellPointTypes.length}/${diffs.indirectM1M3M5.gateArms.length}/${diffs.indirectM1M3M5.factorKeys.length}); `
          + `union missing ${diffs.union.pointTypes.length}/${diffs.union.sellPointTypes.length}/${diffs.union.gateArms.length}/${diffs.union.factorKeys.length}`,
};

fs.mkdirSync(path.dirname(ARGS.report), { recursive: true });
fs.writeFileSync(ARGS.report, JSON.stringify(report, null, 2) + '\n', 'utf8');

log(`[check-m2-coverage] registry cross-check: ${registryCheck.pass ? 'OK' : 'FAIL'}`);
log(`  matrix ${universe.pointTypes.length}/${universe.sellPointTypes.length}/${universe.gateArms.length}/${universe.factorKeys.length}`);
log(`  registry ${registry.pointTypes.length}/${registry.sellPointTypes.length}/${registry.gateArms.length}/${registry.factorKeys.length}`);
log(`[check-m2-coverage] M2 fixtures: ${m2Fixtures.length} (M2-T9 ${m2T9Fixtures.length}), consistency=${m2IndexConsistency.pass ? 'OK' : 'FAIL'}, schemaGaps=${m2SchemaGaps.length}`);
if (!m2IndexConsistency.pass) for (const e of m2IndexConsistency.errors.slice(0, 10)) log(`  - ${e}`);
log(`[check-m2-coverage] m2T9Independent coverage: ${m2T9Coverage.pointTypes.covered}/${m2T9Coverage.sellPointTypes.covered}/${m2T9Coverage.gateArms.covered}/${m2T9Coverage.factorKeys.covered} (missing ${report.backtestCoverage.m2T9Independent.missingTotal})`);
log(`[check-m2-coverage] m2BacktestAll coverage:   ${m2AllCoverage.pointTypes.covered}/${m2AllCoverage.sellPointTypes.covered}/${m2AllCoverage.gateArms.covered}/${m2AllCoverage.factorKeys.covered}`);
log(`[check-m2-coverage] indirect M1/M3/M5:       ${indirectCoverage.pointTypes.covered}/${indirectCoverage.sellPointTypes.covered}/${indirectCoverage.gateArms.covered}/${indirectCoverage.factorKeys.covered}`);
log(`[check-m2-coverage] union coverage:          ${unionCoverage.pointTypes.covered}/${unionCoverage.sellPointTypes.covered}/${unionCoverage.gateArms.covered}/${unionCoverage.factorKeys.covered}`);
for (const sec of SECTIONS) {
    if (diffs.m2T9Independent[sec].length) {
        log(`  m2T9Independent missing ${sec} (${diffs.m2T9Independent[sec].length}): ${diffs.m2T9Independent[sec].slice(0, 12).join(', ')}${diffs.m2T9Independent[sec].length > 12 ? ' …' : ''}`);
    }
}
log(`[check-m2-coverage] report → ${path.relative(ROOT, ARGS.report)}`);
log(`[check-m2-coverage] ${report.summary}`);
process.exit(pass ? 0 : 1);
