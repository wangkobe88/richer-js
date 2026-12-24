#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools T12 exp-cleanup pure-function JS oracle recorder.
 *
 * Zero DB / zero network / deterministic: requires `scripts/exp-cleanup.cjs`
 * (side-effect free when required) and records `selectCandidates`, `parseArgs`,
 * `isTransientError`, `chunkArray`, `md5Hex` outputs.
 * Encoding: scripts/rust-parity/core-fixture-codec.cjs.
 *
 * Usage:
 *   node scripts/rust-parity/m3-tools-exp-cleanup-fixtures.cjs          # record
 *   node scripts/rust-parity/m3-tools-exp-cleanup-fixtures.cjs --check  # byte compare
 * Output: rust/fixtures/analysis/tools/exp_cleanup_pure.json
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/m3-tools-exp-cleanup-fixtures.cjs';
const SRC_REL = 'scripts/exp-cleanup.cjs';
const codec = require('./core-fixture-codec.cjs');
const { encode } = codec;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const EC = require(path.join(ROOT, SRC_REL));

function expectOf(fn) {
  try {
    return encode(fn());
  } catch (e) {
    return encode(e);
  }
}

function buildOps() {
  const ops = [];
  const add = (op, expectId, input, fn) => {
    ops.push({ op, expectId, input: encode(input), expect: expectOf(fn) });
  };

  const rows = [
    { id: 'a', experiment_name: 't1-w0', trading_mode: 'backtest', created_at: '2026-12-20T01:00:00+00:00' },
    { id: 'b', experiment_name: 't1-w1', trading_mode: 'backtest', created_at: '2026-12-20T02:00:00+00:00' },
    { id: 'c', experiment_name: 't1-w2', trading_mode: 'backtest', created_at: '2026-12-20T03:00:00+00:00' },
    { id: 'd', experiment_name: 't2-w0', trading_mode: 'backtest', created_at: '2026-12-20T01:30:00+00:00' },
    { id: 'e', experiment_name: 'live-x', trading_mode: 'live', created_at: '2026-12-19T00:00:00+00:00' },
    { id: 'f', experiment_name: 't1-virtual', trading_mode: 'virtual', created_at: '2026-12-20T01:00:00+00:00' },
  ];
  const selCases = [
    ['sel_before_match_keep', rows, { beforeCreatedAt: '2026-12-20T03:00:00+00:00', match: '^T1', keep: ['b', 'zzz'] }],
    ['sel_match_only', rows, { beforeCreatedAt: '2026-12-20T05:00:00+00:00', match: 't2' }],
    ['sel_no_before', rows, { match: '.' }],
    ['sel_missing_created', [{ id: 'x', experiment_name: 't', trading_mode: 'backtest', created_at: null }], { beforeCreatedAt: '2026-12-20T03:00:00+00:00' }],
    ['sel_invalid_before', rows, { beforeCreatedAt: 'not-a-date' }],
    ['sel_keep_missing_id', rows, { match: '^t2', keep: ['zzz', 'b'] }],
    ['sel_empty_match_truthiness', rows, { match: '' }],
    ['sel_null_name', [{ id: 'n1', experiment_name: null, trading_mode: 'backtest' }, { id: 'n2', experiment_name: '  T9  ', trading_mode: 'backtest' }], { match: '^t9$' }],
    ['sel_pattern_alt_class', rows, { match: '^(t1|t2)-w[01]$' }],
    ['sel_case_insensitive', rows, { match: '^LIVE' }],
    ['sel_bad_regex', rows, { match: '(' }],
    // B1 QA counterexamples & JS regex-subset parity (word boundary, hex/unicode escapes, invalid quantifier/range, dot line terminators)
    ['sel_word_boundary', [
      { id: 'wa', experiment_name: 't31b-backup', trading_mode: 'backtest' },
      { id: 'wb', experiment_name: 't31', trading_mode: 'backtest' },
      { id: 'wc', experiment_name: 'T31_', trading_mode: 'backtest' },
      { id: 'wd', experiment_name: 'x t31', trading_mode: 'backtest' },
    ], { match: '^t31\\b' }],
    ['sel_word_boundary_leading', [
      { id: 'la', experiment_name: 't1-w0', trading_mode: 'backtest' },
      { id: 'lb', experiment_name: 'xt1', trading_mode: 'backtest' },
      { id: 'lc', experiment_name: 't1', trading_mode: 'backtest' },
    ], { match: '\\bt1' }],
    ['sel_non_word_boundary', [
      { id: 'na', experiment_name: 't11', trading_mode: 'backtest' },
      { id: 'nb', experiment_name: 't1-1', trading_mode: 'backtest' },
    ], { match: '^t1\\B' }],
    ['sel_escape_hex', [
      { id: 'ha', experiment_name: 't31-a', trading_mode: 'backtest' },
      { id: 'hb', experiment_name: 'x74-b', trading_mode: 'backtest' },
    ], { match: '^\\x74' }],
    ['sel_escape_unicode', [
      { id: 'ua', experiment_name: 't31-a', trading_mode: 'backtest' },
      { id: 'ub', experiment_name: 'u0074-b', trading_mode: 'backtest' },
    ], { match: '^\\u0074' }],
    ['sel_bad_brace_order', rows, { match: 'a{2,1}' }],
    ['sel_bad_class_range', rows, { match: '[z-a]' }],
    ['sel_unmatched_paren', rows, { match: 'a)' }],
    ['sel_brace_literal', [
      { id: 'ba', experiment_name: 'a{,2}', trading_mode: 'backtest' },
      { id: 'bb', experiment_name: 'aa', trading_mode: 'backtest' },
    ], { match: '^a{,2}$' }],
    ['sel_dot_line_terminator', [
      { id: 'da', experiment_name: 'a\u2028b', trading_mode: 'backtest' },
      { id: 'db', experiment_name: 'a\nb', trading_mode: 'backtest' },
      { id: 'dc', experiment_name: 'axb', trading_mode: 'backtest' },
    ], { match: '^a.b$' }],
    ['sel_u2028_literal', [
      { id: 'da', experiment_name: 'a\u2028b', trading_mode: 'backtest' },
      { id: 'dd', experiment_name: 'a\u2029b', trading_mode: 'backtest' },
      { id: 'dc', experiment_name: 'axb', trading_mode: 'backtest' },
    ], { match: '^a\u2028b$' }],
    ['sel_class_case_variants', [
      { id: 'ca', experiment_name: 'k', trading_mode: 'backtest' },
      { id: 'cb', experiment_name: 'K', trading_mode: 'backtest' },
      { id: 'cc', experiment_name: '\u212a', trading_mode: 'backtest' },
    ], { match: '^[a-z]$' }],
    ['sel_class_escape_range', [
      { id: 'ra', experiment_name: '-', trading_mode: 'backtest' },
      { id: 'rb', experiment_name: '5', trading_mode: 'backtest' },
    ], { match: '^[a-\\d]$' }],
    // QA reverify B1: class /i membership via JS non-u Canonicalize (multi-case Unicode chars)
    ['sel_class_sigma', [
      { id: 'a', experiment_name: 'σ', trading_mode: 'backtest' },
      { id: 'b', experiment_name: 'ς', trading_mode: 'backtest' },
      { id: 'c', experiment_name: 'Σ', trading_mode: 'backtest' },
      { id: 'd', experiment_name: 'τ', trading_mode: 'backtest' },
    ], { match: '^[σ]$' }],
    ['sel_class_final_sigma', [
      { id: 'a', experiment_name: 'σ', trading_mode: 'backtest' },
      { id: 'b', experiment_name: 'ς', trading_mode: 'backtest' },
      { id: 'c', experiment_name: 'Σ', trading_mode: 'backtest' },
      { id: 'd', experiment_name: 'τ', trading_mode: 'backtest' },
    ], { match: '^[ς]$' }],
    ['sel_class_sigma_range', [
      { id: 'a', experiment_name: 'σ', trading_mode: 'backtest' },
      { id: 'b', experiment_name: 'ς', trading_mode: 'backtest' },
      { id: 'c', experiment_name: 'τ', trading_mode: 'backtest' },
      { id: 'd', experiment_name: 'ω', trading_mode: 'backtest' },
      { id: 'e', experiment_name: 'Ω', trading_mode: 'backtest' },
      { id: 'f', experiment_name: 'a', trading_mode: 'backtest' },
    ], { match: '^[σ-ω]$' }],
    ['sel_class_sharp_s', [
      { id: 'a', experiment_name: 'ß', trading_mode: 'backtest' },
      { id: 'b', experiment_name: 'ẞ', trading_mode: 'backtest' },
      { id: 'c', experiment_name: 'ss', trading_mode: 'backtest' },
    ], { match: '^[ß]$' }],
    ['sel_class_dz', [
      { id: 'a', experiment_name: 'ǅ', trading_mode: 'backtest' },
      { id: 'b', experiment_name: 'ǆ', trading_mode: 'backtest' },
      { id: 'c', experiment_name: 'Ǆ', trading_mode: 'backtest' },
      { id: 'd', experiment_name: 'Ǉ', trading_mode: 'backtest' },
    ], { match: '^[ǅ]$' }],
    ['sel_literal_sigma', [
      { id: 'a', experiment_name: 'σ', trading_mode: 'backtest' },
      { id: 'b', experiment_name: 'ς', trading_mode: 'backtest' },
      { id: 'c', experiment_name: 'Σ', trading_mode: 'backtest' },
      { id: 'd', experiment_name: 'τ', trading_mode: 'backtest' },
    ], { match: '^σ$' }],
  ];
  // QA reverify2: rustc Unicode table is newer than Node 23.4.0 / V8 12.9
  // (Unicode 16.0); these 7 pairs must NOT fold under JS non-u /i Canonicalize.
  const u16Pairs = [
    ['\u0277', '\uA7DD'], ['\u027C', '\uA7E2'], ['\uA7CE', '\uA7CF'],
    ['\uA7D2', '\uA7D3'], ['\uA7D4', '\uA7D5'], ['\uAB4B', '\uAB6C'],
    ['\uAB4C', '\uAB6D'],
  ];
  u16Pairs.forEach(([a, b], i) => {
    const pairRows = [
      { id: 'a', experiment_name: a, trading_mode: 'backtest' },
      { id: 'b', experiment_name: b, trading_mode: 'backtest' },
    ];
    selCases.push(
      [`sel_u16_pair${i}_lit_a`, pairRows, { match: `^${a}$` }],
      [`sel_u16_pair${i}_lit_b`, pairRows, { match: `^${b}$` }],
      [`sel_u16_pair${i}_class_a`, pairRows, { match: `^[${a}]$` }],
      [`sel_u16_pair${i}_class_b`, pairRows, { match: `^[${b}]$` }],
      [`sel_u16_pair${i}_range_a`, pairRows, { match: `^[${a}-${a}]$` }],
      [`sel_u16_pair${i}_range_b`, pairRows, { match: `^[${b}-${b}]$` }],
      [`sel_u16_pair${i}_neg_a`, pairRows, { match: `^[^${a}]$` }],
    );
  });
  selCases.push(['sel_u16_range_multi', [
    { id: 'a', experiment_name: '\u0277', trading_mode: 'backtest' },
    { id: 'b', experiment_name: '\u026A', trading_mode: 'backtest' },
    { id: 'c', experiment_name: '\u027C', trading_mode: 'backtest' },
    { id: 'd', experiment_name: '\uA7DD', trading_mode: 'backtest' },
    { id: 'e', experiment_name: '\uA7E2', trading_mode: 'backtest' },
  ], { match: '^[\u0277-\u027C]$' }]);

  for (const [id, allRows, opts] of selCases) {
    add('ec.selectCandidates', id, { allRows, opts }, () => EC.selectCandidates(allRows, opts));
  }

  const argCases = [
    ['args_defaults', ['--before', 'exp-id', '--keep', 'k1, k2 ,', '--commit', '--skip-derived']],
    ['args_help', ['--help']],
    ['args_missing', []],
    ['args_batch_401', ['--before', 'x', '--batch', '401']],
    ['args_batch_zero', ['--before', 'x', '--batch', '0']],
    ['args_batch_float', ['--before', 'x', '--batch', '2.5']],
    ['args_batch_nan', ['--before', 'x', '--batch', 'abc']],
    ['args_concurrency_zero', ['--before', 'x', '--concurrency', '0']],
    ['args_http_zero', ['--before', 'x', '--http-concurrency', '0']],
    ['args_derived_neg', ['--before', 'x', '--derived-concurrency', '-1']],
    ['args_unknown', ['--before', 'x', '--bogus']],
    ['args_missing_value', ['--before']],
    ['args_list_only', ['--list', 'x.json']],
    ['args_list_empty_no_other', ['--list', '']],
    ['args_match_only', ['--match', '^t31']],
    ['args_all_opts', ['--before', 'b', '--match', 'm', '--keep', 'k', '--archive-dir', '/d', '--concurrency', '3', '--http-concurrency', '5', '--batch', '10', '--derived-concurrency', '2', '--skip-derived', '--list', 'l.json', '--commit']],
  ];
  for (const [id, argv] of argCases) {
    add('ec.parseArgs', id, { argv }, () => EC.parseArgs(argv));
  }

  const chunkCases = [
    ['chunk_7_3', [1, 2, 3, 4, 5, 6, 7], 3],
    ['chunk_empty', [], 400],
    ['chunk_1', [1, 2], 1],
    ['chunk_0', [1, 2], 0],
    ['chunk_2_5', [1, 2, 3, 4, 5], 2.5],
    ['chunk_neg', [1, 2], -1],
    ['chunk_null', [1, 2], null],
  ];
  for (const [id, arr, size] of chunkCases) {
    add('ec.chunkArray', id, { arr, size }, () => EC.chunkArray(arr, size));
  }

  const transientCases = [
    ['tr_fetch', 'fetch failed'],
    ['tr_timeout_cn', '请求超时（超过 72 秒）'],
    ['tr_503', '503 Service Unavailable'],
    ['tr_pgrst', 'PGRST002 Could not query the database for the schema cache'],
    ['tr_stmt_timeout', 'canceling statement due to statement timeout'],
    ['tr_deadlock', 'deadlock detected'],
    ['tr_40p01', 'ERROR: 40P01: deadlock detected'],
    ['tr_econn', 'ECONNRESET'],
    ['tr_socket', 'socket hang up'],
    ['tr_bad_request', 'Bad Request'],
    ['tr_uuid', 'invalid input syntax for type uuid'],
    ['tr_dup', 'duplicate key value violates unique constraint'],
    ['tr_perm', 'permission denied'],
    ['tr_empty', ''],
    ['tr_ws', '   '],
    ['tr_obj_empty', { message: '' }],
    ['tr_obj_msg', { message: 'fetch failed' }],
    ['tr_obj_json_empty', '{"message":""}'],
    ['tr_labeled_empty', 'experiment_tokens readback #0: {"message":""}'],
    ['tr_null', null],
    ['tr_undefined', { $jsUndefined: true }],
    ['tr_zero', 0],
  ];
  for (const [id, err] of transientCases) {
    const arg = err && typeof err === 'object' && '$jsUndefined' in err ? undefined : err;
    add('ec.isTransientError', id, { hasErr: err !== undefined, err: arg }, () => EC.isTransientError(arg));
  }

  const md5Cases = [
    ['md5_empty', ''],
    ['md5_abc', 'abc'],
    ['md5_msg', 'message digest'],
    ['md5_unicode', 'héllo'],
    ['md5_64', 'a'.repeat(64)],
  ];
  for (const [id, text] of md5Cases) {
    add('ec.md5Hex', id, { text }, () => EC.md5Hex(Buffer.from(text)));
  }
  return ops;
}

function buildDoc() {
  const ops = buildOps();
  return {
    schemaVersion: 1,
    fixtureId: 'tools.exp_cleanup_pure',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    encoding: 'core-fixture-codec.cjs',
    sourceSha256: { [SRC_REL]: sha256(fs.readFileSync(path.join(ROOT, SRC_REL))) },
    ops,
  };
}

function main() {
  const check = process.argv.includes('--check');
  const doc = buildDoc();
  const text = `${JSON.stringify(encode(doc), null, 2)}\n`;
  const outPath = path.join(OUT_DIR, 'exp_cleanup_pure.json');
  if (check) {
    const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (cur !== text) {
      console.error('MISMATCH exp_cleanup_pure.json');
      process.exit(1);
    }
    console.log(`OK --check：exp_cleanup_pure.json 字节一致（${doc.ops.length} ops）`);
    return;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote exp_cleanup_pure.json（${doc.ops.length} ops）`);
}

main();
