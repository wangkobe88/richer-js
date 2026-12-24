#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools T13 roster pure-function JS oracle recorder.
 * Zero DB / zero network / deterministic: requires the shared pure modules
 * (build-sybil-clusters.cjs exports, sybil-roster-utils.cjs, copy-roster-build.js).
 * Encoding: scripts/rust-parity/core-fixture-codec.cjs.
 *
 * Usage:
 *   node scripts/rust-parity/m3-tools-roster-fixtures.cjs          # record
 *   node scripts/rust-parity/m3-tools-roster-fixtures.cjs --check  # byte compare
 * Output: rust/fixtures/analysis/tools/roster_pure.json
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/m3-tools-roster-fixtures.cjs';
const codec = require('./core-fixture-codec.cjs');
const { encode } = codec;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const SY = require(path.join(ROOT, 'scripts', 'build-sybil-clusters.cjs'));
const SU = require(path.join(ROOT, 'scripts', 'shared', 'sybil-roster-utils.cjs'));
const CR = require(path.join(ROOT, 'scripts', 'shared', 'copy-roster-build.js'));

const A = '0x' + 'aa'.repeat(20);
const B = '0x' + 'bb'.repeat(20);
const C = '0x' + 'cc'.repeat(20);
const D = '0x' + 'dd'.repeat(20);
const E = '0x' + 'ee'.repeat(20);
const F = '0x' + 'ff'.repeat(20);
const pk = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
const pair = (a, b, co, sellSync, even) => ({ k: pk(a, b), co, sellSync, even });

function expectOf(fn) {
  try { return encode(fn()); }
  catch (e) { return encode(e); }
}

function buildOps() {
  const ops = [];
  const add = (op, expectId, input, fn) => {
    ops.push({ op, expectId, input: encode(input), expect: expectOf(fn) });
  };

  const tri = [
    pair(A, B, 33, 29, 33), pair(A, C, 34, 30, 33), pair(B, C, 35, 30, 33),
  ];
  const turtle = [
    pair(A, B, 116, 84, 88), pair(A, C, 116, 84, 88), pair(A, D, 116, 84, 88),
    pair(B, C, 116, 84, 88), pair(B, D, 116, 84, 88), pair(C, D, 116, 84, 88),
  ];
  const syCases = [
    ['sy_turtle_and', turtle, null, {}],
    ['sy_turtle_or', turtle, null, { edgeMode: 'or' }],
    ['sy_co49_tier2', [pair(A, B, 49, 49, 49), pair(B, C, 49, 49, 49), pair(A, C, 49, 49, 49)], null, {}],
    ['sy_boundary_07', [pair(A, B, 50, 35, 35), pair(B, C, 50, 35, 35), pair(A, C, 50, 35, 35)], null, {}],
    ['sy_below_07', [pair(A, B, 50, 35, 34), pair(B, C, 50, 35, 34), pair(A, C, 50, 35, 34)], null, {}],
    ['sy_or_single', [pair(A, B, 50, 25, 0), pair(B, C, 50, 25, 0), pair(A, C, 50, 25, 0)], null, {}],
    ['sy_or_mode', [pair(A, B, 50, 25, 0), pair(B, C, 50, 25, 0), pair(A, C, 50, 25, 0)], null, { edgeMode: 'or' }],
    ['sy_min_size2_drop', [pair(A, B, 100, 100, 100)], null, {}],
    ['sy_min_size2_keep', [pair(A, B, 100, 100, 100)], null, { minSize: 2 }],
    ['sy_bad_k', [{ k: 'onlyone', co: 100, sellSync: 100, even: 100 }], null, {}],
    ['sy_distributors', [pair(A, B, 100, 100, 100), pair(B, C, 100, 100, 100), pair(A, C, 100, 100, 100)],
      { '0xAA': { buys: 0, sells: 3, tokens: 50 }, '0xBB': { buys: 1, sells: 3, tokens: 60 }, '0xCC': { buys: 0, sells: 0, tokens: 99 }, '0xDD': { buys: 0, sells: 1, tokens: 49 } }, {}],
    ['sy_same_block_tie_order', [pair(A, B, 116, 84, 88), pair(C, D, 116, 84, 88), pair(A, C, 116, 84, 88), pair(B, D, 116, 84, 88)], null, {}],
  ];
  for (const [id, pairs, wallets, opts] of syCases) {
    add('sybil.buildClustersFromPairs', id, { pairs, wallets, opts }, () => {
      const r = SY.buildClustersFromPairs(pairs, wallets, opts);
      return r;
    });
  }

  const prevRoster = {
    version: 1, generatedAt: '2026-01-01T00:00:00.000Z',
    params: { edgeMode: 'and', coThr: 50 }, clusters: [{ id: 0, size: 3, maxCo: 100, pairs: 3, wallets: [A, B, C] }],
    distributors: [], wallets: [A, B, C],
  };
  const nextSame = {
    version: 1, generatedAt: '2026-02-02T00:00:00.000Z',
    params: { coThr: 50, edgeMode: 'and' }, // different key order → semantic key differs!
    clusters: [{ id: 0, size: 3, maxCo: 100, pairs: 3, wallets: [A, B, C] }],
    distributors: [], wallets: [A, B, C],
  };
  const nextSameOrder = {
    version: 1, generatedAt: '2026-02-02T00:00:00.000Z',
    params: { edgeMode: 'and', coThr: 50 }, clusters: [{ id: 0, size: 3, maxCo: 100, pairs: 3, wallets: [A, B, C] }],
    distributors: [], wallets: [A, B, C],
  };
  const nextDiff = {
    version: 1, generatedAt: '2026-03-03T00:00:00.000Z',
    params: { edgeMode: 'and', coThr: 50 }, clusters: [{ id: 0, size: 3, maxCo: 100, pairs: 3, wallets: [A, B, D] }],
    distributors: [E], wallets: [A, B, C, D, E],
  };
  add('roster.semanticRosterKey', 'srk_basic', { obj: prevRoster }, () => SU.semanticRosterKey(prevRoster));
  add('roster.semanticRosterKey', 'srk_reordered_keys', { obj: nextSame }, () => SU.semanticRosterKey(nextSame));
  add('roster.semanticRosterKey', 'srk_missing', { obj: {} }, () => SU.semanticRosterKey({}));
  add('roster.semanticRosterKey', 'srk_null', { obj: null }, () => SU.semanticRosterKey(null));
  add('roster.withStableGeneratedAt', 'wsg_same_reordered', { prev: prevRoster, next: nextSame, nowIso: '2026-04-04T00:00:00.000Z' }, () => SU.withStableGeneratedAt(prevRoster, nextSame, '2026-04-04T00:00:00.000Z'));
  add('roster.withStableGeneratedAt', 'wsg_same_kept', { prev: prevRoster, next: nextSameOrder, nowIso: '2026-04-04T00:00:00.000Z' }, () => SU.withStableGeneratedAt(prevRoster, nextSameOrder, '2026-04-04T00:00:00.000Z'));
  add('roster.withStableGeneratedAt', 'wsg_diff', { prev: prevRoster, next: nextDiff, nowIso: '2026-04-04T00:00:00.000Z' }, () => SU.withStableGeneratedAt(prevRoster, nextDiff, '2026-04-04T00:00:00.000Z'));
  add('roster.withStableGeneratedAt', 'wsg_no_prev', { prev: null, next: nextSameOrder, nowIso: '2026-04-04T00:00:00.000Z' }, () => SU.withStableGeneratedAt(null, nextSameOrder, '2026-04-04T00:00:00.000Z'));
  add('roster.diffRosters', 'dr_same', { prev: prevRoster, next: nextSameOrder }, () => SU.diffRosters(prevRoster, nextSameOrder));
  add('roster.diffRosters', 'dr_diff', { prev: prevRoster, next: nextDiff }, () => SU.diffRosters(prevRoster, nextDiff));
  add('roster.diffRosters', 'dr_no_prev', { prev: null, next: nextDiff }, () => SU.diffRosters(null, nextDiff));

  const bigNext = {
    clusters: new Array(25).fill(null).map((_, i) => ({ id: i, size: 3 })),
    distributors: [E],
    wallets: new Array(250).fill(null).map((_, i) => '0x' + (1000 + i).toString(16).padStart(40, '0')),
  };
  add('roster.checkSanityGate', 'csg_ok_schema_error', { prev: null, next: { wallets: [] } }, () => SU.checkSanityGate({ prev: null, next: { wallets: [] } }));
  add('roster.checkSanityGate', 'csg_small_reasons', { prev: null, next: { clusters: [], distributors: [], wallets: [] } }, () => SU.checkSanityGate({ prev: null, next: { clusters: [], distributors: [], wallets: [] } }));
  add('roster.checkSanityGate', 'csg_ok_big', { prev: prevRoster, next: bigNext, scan: { pairs: 10, rows_memory: 5 }, build: { written_wallets: 250, written_clusters: 25, tier1_edges: 60, source_days: 14 } }, () => SU.checkSanityGate({ prev: prevRoster, next: bigNext, scan: { pairs: 10, rows_memory: 5 }, build: { written_wallets: 250, written_clusters: 25, tier1_edges: 60, source_days: 14 } }));
  add('roster.checkSanityGate', 'csg_churn_build', { prev: prevRoster, next: bigNext, scan: { pairs: 0, rows_memory: 0 }, build: { written_wallets: 249, written_clusters: 24, tier1_edges: 49, source_days: 7 } }, () => SU.checkSanityGate({ prev: prevRoster, next: bigNext, scan: { pairs: 0, rows_memory: 0 }, build: { written_wallets: 249, written_clusters: 24, tier1_edges: 49, source_days: 7 } }));
  add('roster.checkSanityGate', 'csg_limits_extra', { prev: null, next: bigNext, limits: { minClusters: 0, extraKey: 'keep' } }, () => SU.checkSanityGate({ prev: null, next: bigNext, limits: { minClusters: 0, extraKey: 'keep' } }));
  add('roster.checkSanityGate', 'csg_limits_types', { prev: null, next: { clusters: [], distributors: [], wallets: [] }, limits: { minClusters: null, minWallets: '1', minTier1Edges: true } }, () => SU.checkSanityGate({ prev: null, next: { clusters: [], distributors: [], wallets: [] }, limits: { minClusters: null, minWallets: '1', minTier1Edges: true } }));
  add('roster.checkSanityGate', 'csg_build_strings', { prev: prevRoster, next: bigNext, scan: { pairs: '0', rows_memory: '5' }, build: { written_wallets: '250', written_clusters: '25', tier1_edges: '60', source_days: '14' } }, () => SU.checkSanityGate({ prev: prevRoster, next: bigNext, scan: { pairs: '0', rows_memory: '5' }, build: { written_wallets: '250', written_clusters: '25', tier1_edges: '60', source_days: '14' } }));
  add('roster.semanticRosterKey', 'srk_array', { obj: [] }, () => SU.semanticRosterKey([]));
  const strPair = new Map([[pk(A, B), { co: '50', sellSync: '40', even: '40', laterA: '1', laterB: '2' }]]);
  add('roster.buildRoster', 'cr_string_stats', { pairs: [...strPair.entries()], opts: { coThr: 50, sellSyncThr: 0, evenThr: 0, minFollowers: 1, memberNeedsLeader: false, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 1 } }, () => {
    const r = CR.buildRoster(strPair, { coThr: 50, sellSyncThr: 0, evenThr: 0, minFollowers: 1, memberNeedsLeader: false, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 1 });
    return { wallets: r.wallets, rescued: [...r.rescued] };
  });

  // copy roster build (wrap to JSON-able: wallets + rescued list)
  const TGT = '0x8e0f6784f7b8fa6327943f9beaf041e3a983b086';
  const MIR = '0x77ae5eac1fddd5043a2568415c7737d42615b072';
  const LEAD = '0x' + '11'.repeat(20);
  const p = (a, b, co, sellSync, even, laterA = 0, laterB = 0) => [pk(a, b), { co, sellSync, even, laterA, laterB }];
  const incident = new Map([
    p(TGT, MIR, 1101, 1064, 1101, 0, 0),
    p(TGT, '0x' + 'aa'.repeat(20), 100, 80, 80, 3, 5),
    p(MIR, '0x' + 'bb'.repeat(20), 100, 80, 80, 2, 1),
  ]);
  const normal = new Map([
    p(LEAD, '0x' + '01'.repeat(20), 100, 80, 80, 1, 2),
    p(LEAD, '0x' + '02'.repeat(20), 100, 80, 80, 2, 1),
    p('0x' + '01'.repeat(20), '0x' + '02'.repeat(20), 100, 80, 80, 1, 1),
    p('0x' + '03'.repeat(20), '0x' + '04'.repeat(20), 100, 80, 80, 1, 1),
  ]);
  const cpCases = [
    ['cr_incident_rescue', incident, { coThr: 50, sellSyncThr: 5, evenThr: 10, minFollowers: 20, memberNeedsLeader: true, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 1 }],
    ['cr_incident_no_rescue', incident, { coThr: 50, sellSyncThr: 5, evenThr: 10, minFollowers: 20, memberNeedsLeader: true, orphanRescue: false, extremeCo: 200, extremeRatio: 0.8, rescueHops: 1 }],
    ['cr_incident_hops0', incident, { coThr: 50, sellSyncThr: 5, evenThr: 10, minFollowers: 20, memberNeedsLeader: true, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 0 }],
    ['cr_normal_no_gate', normal, { coThr: 50, sellSyncThr: 0, evenThr: 0, minFollowers: 2, memberNeedsLeader: false, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 1 }],
    ['cr_normal_leader', normal, { coThr: 50, sellSyncThr: 5, evenThr: 10, minFollowers: 2, memberNeedsLeader: true, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 1 }],
    ['cr_normal_or_edges', normal, { coThr: 50, sellSyncThr: 80, evenThr: 80, minFollowers: 1, memberNeedsLeader: false, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 1 }],
    ['cr_boundary_co199', new Map([p(TGT, MIR, 199, 199, 199)]), { coThr: 50, sellSyncThr: 5, evenThr: 10, minFollowers: 5, memberNeedsLeader: true, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 1 }],
    ['cr_boundary_co200_hops0', new Map([p(TGT, MIR, 200, 150, 160), p(TGT, '0x' + 'aa'.repeat(20), 60, 50, 50)]), { coThr: 50, sellSyncThr: 5, evenThr: 10, minFollowers: 5, memberNeedsLeader: true, orphanRescue: true, extremeCo: 200, extremeRatio: 0.8, rescueHops: 0 }],
  ];
  for (const [id, m, opts] of cpCases) {
    add('roster.buildRoster', id, { pairs: [...m.entries()], opts }, () => {
      const r = CR.buildRoster(m, opts);
      return { wallets: r.wallets, rescued: [...r.rescued] };
    });
  }
  return ops;
}

function buildDoc() {
  const ops = buildOps();
  return {
    schemaVersion: 1,
    fixtureId: 'tools.roster_pure',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    encoding: 'core-fixture-codec.cjs',
    sourceSha256: {
      'scripts/build-sybil-clusters.cjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts/build-sybil-clusters.cjs'))),
      'scripts/shared/sybil-roster-utils.cjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts/shared/sybil-roster-utils.cjs'))),
      'scripts/shared/copy-roster-build.js': sha256(fs.readFileSync(path.join(ROOT, 'scripts/shared/copy-roster-build.js'))),
    },
    ops,
  };
}

function main() {
  const check = process.argv.includes('--check');
  const doc = buildDoc();
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  const outPath = path.join(OUT_DIR, 'roster_pure.json');
  if (check) {
    const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (cur !== text) {
      console.error('MISMATCH roster_pure.json');
      process.exit(1);
    }
    console.log(`OK --check：roster_pure.json 字节一致（${doc.ops.length} ops）`);
    return;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote roster_pure.json（${doc.ops.length} ops）`);
}

main();
