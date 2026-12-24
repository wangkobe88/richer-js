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
  ];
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
