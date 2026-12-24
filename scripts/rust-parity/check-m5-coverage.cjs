#!/usr/bin/env node
'use strict';
/**
 * M5-T9 coverage gate (abstract-engine-mechanisms.md §13.3.3 / §13.4 / §16.2).
 *
 * Reads:
 *   - docs/rust-migration/pointtype-arm-matrix.json   (universe: 29 / 7 / 119 / 490)
 *   - JS registries (PT333 / SPT8 / FP183 / FA getFactorKeys — real source exports)
 *   - rust/fixtures/engine/index.json + coverage.json (+ every indexed fixture)
 *   - M1/M3 recorded fixtures (cross-reference for arms / keys / pt / spt)
 *
 * Verifies registry↔matrix equality, engine index/coverage/fixture consistency,
 * and computes the coverage difference per section. PASS only when every diff is
 * empty (29 pointTypes / 7 sellPointTypes / 119 gateArms / 490 factorKeys).
 * Writes docs/rust-migration/gates/m5-coverage-report.json.
 *
 * Usage: node scripts/rust-parity/check-m5-coverage.cjs [--report <path>] [--quiet]
 * Exit: 0 = PASS (all diffs empty), 1 = FAIL, 2 = usage/IO error.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');

function parseArgs(argv) {
    const out = { report: path.join(ROOT, 'docs/rust-migration/gates/m5-coverage-report.json'), quiet: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--report') out.report = path.resolve(argv[++i]);
        else if (a === '--quiet') out.quiet = true;
        else if (a === '--help' || a === '-h') {
            console.log('usage: node scripts/rust-parity/check-m5-coverage.cjs [--report <path>] [--quiet]');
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
function sorted(a) {
    return a.slice().sort();
}
function union(...lists) {
    const s = new Set();
    for (const l of lists) for (const x of l) s.add(x);
    return [...s].sort();
}

// ───────────────────────────── universe + JS registries ─────────────────────────────

const MATRIX_PATH = path.join(ROOT, 'docs/rust-migration/pointtype-arm-matrix.json');
const ENGINE_DIR = path.join(ROOT, 'rust/fixtures/engine');
const MATRIX = readJson(MATRIX_PATH);

const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const FR = require(path.join(ROOT, 'src/market-analysis/factor-responders.js'));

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

const EXPECTED_COUNTS = { pointTypes: 29, sellPointTypes: 7, gateArms: 119, factorKeys: 490 };
const registryCheck = { pass: true, sections: {}, versions: {} };
for (const sec of ['pointTypes', 'sellPointTypes', 'gateArms', 'factorKeys']) {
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
// Registry constants fixture cross-check when present (M3 recorded real exports).
const REGISTRY_FIXTURE = path.join(ROOT, 'rust/fixtures/analysis/factor-checks/registry_constants.json');
let registryFixtureCheck = { present: false };
if (fs.existsSync(REGISTRY_FIXTURE)) {
    const d = readJson(REGISTRY_FIXTURE);
    const rc = (d.fixtures || []).flatMap((f) => f.ops || []).find((o) => o.expectId === 'fp_version_constants');
    const exp = rc ? ((d.fixtures || []).find((f) => (f.expect || {})[rc.expectId]) || {}).expect?.[rc.expectId] : null;
    const intersect = exp ? Object.keys(registry.versions).filter((k) => Object.prototype.hasOwnProperty.call(exp, k)) : [];
    const mismatches = intersect.filter((k) => exp[k] !== registry.versions[k]);
    registryFixtureCheck = {
        present: true,
        file: 'rust/fixtures/analysis/factor-checks/registry_constants.json',
        expectedConstants: exp,
        checkedKeys: intersect,
        mismatches,
        matches: exp ? mismatches.length === 0 : false,
    };
    if (exp && !registryFixtureCheck.matches) registryCheck.pass = false;
}

// ───────────────────────────── engine fixtures coverage ─────────────────────────────

const indexPath = path.join(ENGINE_DIR, 'index.json');
const coveragePath = path.join(ENGINE_DIR, 'coverage.json');
let index, engineCov;
try {
    index = readJson(indexPath);
} catch (e) {
    console.error(`cannot read ${indexPath}: ${e.message}`);
    process.exit(2);
}
try {
    engineCov = readJson(coveragePath);
} catch (e) {
    console.error(`cannot read ${coveragePath}: ${e.message}`);
    process.exit(2);
}
const indexArr = Array.isArray(index) ? index : (index.cases || []);
const engineErrors = [];
const seenIds = new Set();
const merged = { pointTypes: {}, sellPointTypes: {}, gateArms: {}, factorKeys: {} };
const engineCovered = { pointTypes: new Set(), sellPointTypes: new Set(), gateArms: new Set(), factorKeys: new Set() };
for (const e of indexArr) {
    if (seenIds.has(e.id)) engineErrors.push(`duplicate index id ${e.id}`);
    seenIds.add(e.id);
    const fpath = path.join(ENGINE_DIR, e.file);
    let bytes;
    try { bytes = fs.readFileSync(fpath); } catch (err) {
        engineErrors.push(`missing fixture file ${e.file}`);
        continue;
    }
    const actualSha = sha256(bytes);
    if (actualSha !== e.sha256) engineErrors.push(`sha256 mismatch for ${e.id}: index=${e.sha256} actual=${actualSha}`);
    let doc;
    try { doc = JSON.parse(bytes.toString('utf8')); } catch (err) {
        engineErrors.push(`invalid JSON ${e.file}: ${err.message}`);
        continue;
    }
    if (doc.schema !== 'm5-engine-case/v1') engineErrors.push(`schema mismatch ${e.id}`);
    if (doc.id !== e.id) engineErrors.push(`id mismatch ${e.id} != ${doc.id}`);
    const docAreas = doc.areas || [];
    if (JSON.stringify(docAreas) !== JSON.stringify(e.areas || [])) engineErrors.push(`areas mismatch ${e.id}`);
    const docCov = {
        pointTypes: (doc.coverage && doc.coverage.pointTypes) || [],
        sellPointTypes: (doc.coverage && doc.coverage.sellPointTypes) || [],
        gateArms: (doc.coverage && doc.coverage.gateArms) || [],
        factorKeys: (doc.coverage && doc.coverage.factorKeys) || [],
    };
    if (JSON.stringify(docCov) !== JSON.stringify(e.coverage || {})) engineErrors.push(`coverage mismatch ${e.id}`);
    if ((doc.oracle || null) !== (e.oracle || null)) engineErrors.push(`oracle mismatch ${e.id}`);
    for (const sec of ['pointTypes', 'sellPointTypes', 'gateArms', 'factorKeys']) {
        for (const item of docCov[sec]) {
            if (!merged[sec][item]) merged[sec][item] = [];
            merged[sec][item].push(e.id);
            engineCovered[sec].add(item);
            if (!universe[sec].includes(item)) engineErrors.push(`unknown coverage item ${sec}.${item} in ${e.id}`);
        }
    }
}
for (const sec of ['pointTypes', 'sellPointTypes', 'gateArms', 'factorKeys']) {
    const got = engineCov[sec] || {};
    const exp = merged[sec];
    const gotKeys = Object.keys(got).sort();
    const expKeys = Object.keys(exp).sort();
    if (JSON.stringify(gotKeys) !== JSON.stringify(expKeys)) {
        engineErrors.push(`coverage.json.${sec} keys != merged fixture coverage`);
    } else {
        for (const k of expKeys) {
            if (JSON.stringify(got[k]) !== JSON.stringify(exp[k])) {
                engineErrors.push(`coverage.json.${sec}.${k} != merged fixture coverage`);
            }
        }
    }
}
const engineConsistency = { pass: engineErrors.length === 0, errors: engineErrors };

// ───────────────────────────── M1/M3 fixture coverage (cross-reference) ─────────────────────────────

const m1m3 = { pointTypes: new Set(), sellPointTypes: new Set(), gateArms: new Set(), factorKeys: new Set() };
const m1m3Sources = { pointTypes: [], sellPointTypes: [], gateArms: [], factorKeys: [] };

// PT: classify_point_truth ops targetType
try {
    const truthP = path.join(ROOT, 'rust/fixtures/analysis/point-type/classify_point_truth.json');
    if (fs.existsSync(truthP)) {
        const d = readJson(truthP);
        for (const o of d.ops || []) if (o.targetType && universe.pointTypes.includes(o.targetType)) m1m3.pointTypes.add(o.targetType);
        m1m3Sources.pointTypes.push('rust/fixtures/analysis/point-type/classify_point_truth.json');
    }
} catch { /* optional cross-reference */ }

// SPT: classify_sell_truth expected types
try {
    const truthS = path.join(ROOT, 'rust/fixtures/analysis/point-type/classify_sell_truth.json');
    if (fs.existsSync(truthS)) {
        const d = readJson(truthS);
        for (const exp of Object.values(d.expect || {})) {
            if (exp && typeof exp.type === 'string' && universe.sellPointTypes.includes(exp.type)) m1m3.sellPointTypes.add(exp.type);
        }
        m1m3Sources.sellPointTypes.push('rust/fixtures/analysis/point-type/classify_sell_truth.json');
    }
} catch { /* optional */ }

// Arms: scan M3 factor-checks fixtures (recorded evaluateFactorPreBuy arms/rawHits/gates rows armAllow)
const ARM_SET = new Set(universe.gateArms);
try {
    const dir = path.join(ROOT, 'rust/fixtures/analysis/factor-checks');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json').sort()) {
        const d = readJson(path.join(dir, file));
        const acc = new Set();
        const walk = (v) => {
            if (Array.isArray(v)) { for (const x of v) walk(x); return; }
            if (!v || typeof v !== 'object') return;
            for (const [k, val] of Object.entries(v)) {
                if (typeof val === 'string' && ARM_SET.has(val)
                    && ['code', 'id', 'arm', 'reason'].includes(k)) acc.add(val);
                if (Array.isArray(val) && ['arms', 'rawHits', 'armAllow', 'codes', 'activeArms', 'exemptArm'].includes(k)) {
                    for (const s of val) if (typeof s === 'string' && ARM_SET.has(s)) acc.add(s);
                }
                walk(val);
            }
            for (const k of Object.keys(v)) if (ARM_SET.has(k)) acc.add(k);
        };
        walk(d);
        if (acc.size) m1m3Sources.gateArms.push({ file: `rust/fixtures/analysis/factor-checks/${file}`, items: acc.size });
        for (const a of acc) m1m3.gateArms.add(a);
    }
} catch { /* optional */ }

// Keys: fa-t4e-keys-001 records fullKeyCount=490 + fullKeysSha256 (slice lists 281);
// when the recorded full-key sha matches the live JS registry, all 490 keys are
// cross-referenced; otherwise only the recorded slice is counted.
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
                note: 'recorded full-key sha256 matches live registry (slice lists 281 keys; full catalog 490)',
            });
        } else if (Array.isArray(set)) {
            for (const k of set) if (universe.factorKeys.includes(k)) m1m3.factorKeys.add(k);
            m1m3Sources.factorKeys.push({ file: 'rust/fixtures/fa/t4e/fa-t4e-keys-001.json', sliceKeys: set.length, fullMatch });
        }
    }
} catch { /* optional */ }

// ───────────────────────────── diff computation ─────────────────────────────

const sections = ['pointTypes', 'sellPointTypes', 'gateArms', 'factorKeys'];
const engineCoverageOut = {};
const m1m3CoverageOut = {};
const unionCoverageOut = {};
const diff = {};
let pass = registryCheck.pass && engineConsistency.pass;

for (const sec of sections) {
    const u = universe[sec];
    const eng = [...engineCovered[sec]].sort();
    const ext = [...m1m3[sec]].sort();
    const all = union(eng, ext);
    const engMissing = u.filter((x) => !engineCovered[sec].has(x));
    const allMissing = u.filter((x) => !all.includes(x));
    engineCoverageOut[sec] = {
        universe: u.length,
        covered: eng.length,
        missing: engMissing,
        byFixture: engineCov[sec] || {},
    };
    m1m3CoverageOut[sec] = {
        universe: u.length,
        covered: ext.length,
        missing: u.filter((x) => !m1m3[sec].has(x)),
        sources: m1m3Sources[sec],
    };
    unionCoverageOut[sec] = { universe: u.length, covered: all.length, missing: allMissing };
    diff[sec] = allMissing;
    // Engine fixtures alone must cover the universe (union with M1/M3 cannot mask an engine gap).
    if (allMissing.length > 0 || engMissing.length > 0) pass = false;
}

const GENERATOR = 'scripts/rust-parity/check-m5-coverage.cjs';
const report = {
    schemaVersion: 1,
    generator: GENERATOR,
    spec: 'docs/rust-migration/specs/richer-engine/abstract-engine-mechanisms.md §13.3.3 / §13.4 / §16.2',
    matrix: 'docs/rust-migration/pointtype-arm-matrix.json',
    matrixBaselineCommit: MATRIX.baselineCommit || null,
    expectedCounts: EXPECTED_COUNTS,
    registryCrossCheck: registryCheck,
    registryFixtureCheck,
    engineFixtures: {
        index: 'rust/fixtures/engine/index.json',
        coverage: 'rust/fixtures/engine/coverage.json',
        indexCount: indexArr.length,
        consistency: engineConsistency,
        coverage: engineCoverageOut,
    },
    m1m3CrossReference: {
        note: 'Supplementary real M1/M3 fixtures (recorded from JS) — engine fixtures alone already cover 29/7/119/490; these provide independent cross-reference.',
        coverage: m1m3CoverageOut,
    },
    unionCoverage: unionCoverageOut,
    diff,
    pass,
    summary: pass
        ? `PASS: coverage diff=0 (pointTypes ${unionCoverageOut.pointTypes.covered}/${EXPECTED_COUNTS.pointTypes}, sellPointTypes ${unionCoverageOut.sellPointTypes.covered}/${EXPECTED_COUNTS.sellPointTypes}, gateArms ${unionCoverageOut.gateArms.covered}/${EXPECTED_COUNTS.gateArms}, factorKeys ${unionCoverageOut.factorKeys.covered}/${EXPECTED_COUNTS.factorKeys}); registry/consistency OK`
        : (diff.pointTypes.length + diff.sellPointTypes.length + diff.gateArms.length + diff.factorKeys.length > 0
            ? `FAIL: coverage diff non-empty (pointTypes missing ${diff.pointTypes.length}, sellPointTypes missing ${diff.sellPointTypes.length}, gateArms missing ${diff.gateArms.length}, factorKeys missing ${diff.factorKeys.length})`
            : `FAIL: registry cross-check=${registryCheck.pass ? 'OK' : 'FAIL'} engineConsistency=${engineConsistency.pass ? 'OK' : 'FAIL'}`),
};

fs.mkdirSync(path.dirname(ARGS.report), { recursive: true });
fs.writeFileSync(ARGS.report, JSON.stringify(report, null, 2) + '\n', 'utf8');

log(`[check-m5-coverage] registry cross-check: ${registryCheck.pass ? 'OK' : 'FAIL'}`);
log(`  matrix ${universe.pointTypes.length}/${universe.sellPointTypes.length}/${universe.gateArms.length}/${universe.factorKeys.length}`);
log(`  registry ${registry.pointTypes.length}/${registry.sellPointTypes.length}/${registry.gateArms.length}/${registry.factorKeys.length}`);
log(`[check-m5-coverage] engine fixtures: ${indexArr.length} indexed, consistency=${engineConsistency.pass ? 'OK' : 'FAIL'}`);
if (!engineConsistency.pass) for (const e of engineErrors.slice(0, 10)) log(`  - ${e}`);
log(`[check-m5-coverage] engine coverage: ${engineCoverageOut.pointTypes.covered}/${engineCoverageOut.sellPointTypes.covered}/${engineCoverageOut.gateArms.covered}/${engineCoverageOut.factorKeys.covered}`);
log(`[check-m5-coverage] union coverage:  ${unionCoverageOut.pointTypes.covered}/${unionCoverageOut.sellPointTypes.covered}/${unionCoverageOut.gateArms.covered}/${unionCoverageOut.factorKeys.covered}`);
for (const sec of sections) {
    if (diff[sec].length) log(`  missing ${sec}: ${diff[sec].slice(0, 20).join(', ')}${diff[sec].length > 20 ? ` …(+${diff[sec].length - 20})` : ''}`);
}
log(`[check-m5-coverage] report → ${path.relative(ROOT, ARGS.report)}`);
log(`[check-m5-coverage] ${report.summary}`);
process.exit(pass ? 0 : 1);
