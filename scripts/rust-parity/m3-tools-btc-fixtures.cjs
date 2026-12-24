#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools T11 `backtest-token-case` CLI JS oracle recorder.
 * Runs the real `scripts/backtest-token-case.cjs` under a sandbox preload
 * (fake dbManager/ExperimentFactory/child_process/fixed Date/intercepted fs).
 * Zero DB / zero network / deterministic.
 *
 * Usage:
 *   node scripts/rust-parity/m3-tools-btc-fixtures.cjs          # record
 *   node scripts/rust-parity/m3-tools-btc-fixtures.cjs --check  # byte compare
 * Output: rust/fixtures/analysis/tools/backtest_token_case.json
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/m3-tools-btc-fixtures.cjs';
const FROZEN_NOW = 1767225600000;
const SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-btc-sandbox.cjs');
const SCRIPT = path.join(ROOT, 'scripts', 'backtest-token-case.cjs');
const codec = require('./core-fixture-codec.cjs');
const { encode } = codec;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const TOKEN_A = '0x' + 'aa'.repeat(20);
const TOKEN_B = '0x' + 'bb'.repeat(20);
const TOKEN_UP = '0x' + 'AA'.repeat(20);
const PACK_ID = '11111111-1111-1111-1111-111111111111';

function basePack(over = {}) {
  const def = {
    modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' },
    buyLegs: [
      { id: 'P1', priority: 1, condition: 'tokenAgeSec >= 15 AND tradeCount >= 1', cards: 4 },
      { priority: 2, condition: 'A'.repeat(60) + ' AND ' + 'B'.repeat(60) },
    ],
    sellLegs: [
      { id: 'S1', priority: 0, condition: 'idleSecSinceLastSubstantialTick >= 55', cards: 'all' },
    ],
    stallClose: { enabled: true },
    burstCooldown: { batchMinBnb: 0.1 },
    ...(over.definition || {}),
  };
  return {
    id: PACK_ID, name: 'trading-standard-v1', version: 7, definition: def,
    updated_at: '2026-01-01T00:00:00Z',
    ...over.row,
  };
}

function baseCfg(over = {}) {
  return {
    strategyId: PACK_ID,
    name: 'base-name',
    strategyResolved: { x: 1 },
    strategiesConfig: { buyStrategies: [1], sellStrategies: [2], libraryRefs: ['a'], keepMe: true },
    backtest: {
      signalGateReal: true,
      sourceExperimentId: 'old-src',
      maxTickRows: 500000,
      startTime: 'old-start',
      endTime: 'old-end',
    },
    fourmemeWs: { buySignalMaxPerToken: 1, other: 'keep' },
    pointTypes: { active: { normal: true } },
    ...over,
  };
}

function createTables(over = {}) {
  const t = {
    experiments: [
      { id: 'exp-src', experiment_name: 'base-exp', config: baseCfg() },
    ],
    wss_events: [
      { kind: 'token_create', token_address: TOKEN_A, block_time: '2026-01-01T00:00:00.000Z' },
    ],
    strategy_library: [basePack()],
  };
  for (const k of Object.keys(over)) t[k] = over[k];
  return t;
}

function reportTables() {
  const metaBase = (over) => over;
  return {
    experiments: [
      { id: 'exp1', experiment_name: 'btc-one' },
      { id: 'base1', experiment_name: '' },
      { id: 'exp2', experiment_name: 'empty-exp' },
    ],
    strategy_signals: [
      {
        id: 1, experiment_id: 'exp1', token_address: TOKEN_A, created_at: '2026-01-01T00:00:01Z', signal_type: 'BUY',
        reason: 'r',
        metadata: metaBase({
          signalGate: { legId: 'buy_1_20', triggerNo: 2 },
          cheatCheck: { grade: 'unhealthy', levels: { slowGrindPump: 3, washPair: 2, holdingsBalance: 4 } },
          buyPoint: { status: 'pass', assessment: { bucket: 'good', rule: 'r1', prob: 0.72 } },
          execution_status: 'executed',
          execution_reason: 'bought very long reason ' + 'x'.repeat(80),
        }),
      },
      {
        id: 2, experiment_id: 'exp1', token_address: TOKEN_A, created_at: '2026-01-01T00:00:01Z', signal_type: 'BUY',
        reason: 'dup',
        metadata: {
          signalGate: { legId: 'buy_1_20', triggerNo: 2 },
          cheatCheck: { status: 'healthy' },
          execution_status: 'blocked',
        },
      },
      {
        id: 3, experiment_id: 'exp1', token_address: TOKEN_A, created_at: '2026-01-01T00:00:02Z', signal_type: 'BUY',
        reason: 'r3',
        metadata: {
          signalGate: {}, cheatCheck: {
            status: 'healthy',
            exempt: { code: 'high', originalGrade: 'unhealthy' },
            exemptDenied: 'wash_pair',
            marketReset: { minVsLaunchPct: 35 },
          },
          buyPoint: { assessment: { rule: 'r2' } },
          execution_status: 'blocked', execution_reason: '',
        },
      },
      {
        id: 4, experiment_id: 'exp1', token_address: TOKEN_B, created_at: '2026-01-01T00:00:02Z', signal_type: 'BUY',
        reason: 'r4', metadata: null,
      },
      {
        id: 5, experiment_id: 'exp1', token_address: TOKEN_A, created_at: '2026-01-01T00:00:03Z', signal_type: 'BUY',
        reason: 'r5',
        metadata: {
          cheatCheck: { marketReset: true, levels: { slowGrindPump: '3' } },
          execution_status: 'failed',
        },
      },
      {
        id: 6, experiment_id: 'base1', token_address: TOKEN_A, created_at: '2026-01-01T00:00:01Z', signal_type: 'BUY',
        reason: 'base', metadata: { signalGate: { legId: 'L', triggerNo: 1 }, cheatCheck: { grade: 'healthy' }, execution_status: 'executed' },
      },
      {
        id: 7, experiment_id: 'exp1', token_address: TOKEN_A, created_at: '2026-01-01T00:00:01Z', signal_type: 'SELL',
        reason: 'sell', metadata: {},
      },
    ],
    trades: [
      { id: 't1', experiment_id: 'exp1', token_address: TOKEN_A, trade_direction: 'buy', input_currency: 'BNB', input_amount: 0.1, output_currency: TOKEN_A, output_amount: 100, success: true, sold_cards: null },
      { id: 't2', experiment_id: 'exp1', token_address: TOKEN_A, trade_direction: 'buy', input_currency: 'BNB', input_amount: 0.5, output_currency: TOKEN_A, output_amount: 100, success: false, sold_cards: null },
      { id: 't3', experiment_id: 'exp1', token_address: TOKEN_A, trade_direction: 'sell', input_currency: TOKEN_A, input_amount: 100, output_currency: 'BNB', output_amount: 0.12, success: true, sold_cards: 4 },
      { id: 't4', experiment_id: 'exp1', token_address: TOKEN_A, trade_direction: 'buy', input_currency: 'X', input_amount: 1, output_currency: 'BNB', output_amount: 0.03, success: true, sold_cards: null },
      { id: 't5', experiment_id: 'exp1', token_address: TOKEN_A, trade_direction: 'sell', input_currency: 'BNB', input_amount: 0.02, output_currency: 'X', output_amount: 1, success: true, sold_cards: 4 },
      { id: 't6', experiment_id: 'exp1', token_address: TOKEN_B, trade_direction: 'hold', input_currency: 'X', input_amount: 1, output_currency: 'X', output_amount: 1, success: null, sold_cards: null },
      { id: 't7', experiment_id: 'base1', token_address: TOKEN_A, trade_direction: 'buy', input_currency: 'BNB', input_amount: 0.2, output_currency: TOKEN_A, output_amount: 10, success: true, sold_cards: null },
      { id: 't8', experiment_id: 'base1', token_address: TOKEN_B, trade_direction: 'buy', input_currency: 'BNB', input_amount: 0.9, output_currency: TOKEN_B, output_amount: 10, success: true, sold_cards: null },
    ],
  };
}

function buildCases() {
  return [
    { id: 'btc_create_dry', description: 'create dry-run: cfg assembly + buy leg list/stdout', tables: createTables(), args: ['--src', 'exp-src', '--token', TOKEN_UP, '--pack', 'trading-standard-v1'] },
    { id: 'btc_create_commit', description: 'create --commit: ExperimentFactory cfg compact JSON + NEW_EXP_ID', tables: createTables(), args: ['--src', 'exp-src', '--token', TOKEN_UP, '--pack', 'trading-standard-v1', '--commit'] },
    { id: 'btc_create_override', description: 'create explicit --start/--end/--pre-min/--post-min/--name + UUID pack', tables: createTables(), args: ['--src', 'exp-src', '--token', TOKEN_A, '--pack', PACK_ID, '--start', '2026-02-01T00:00:00Z', '--end', '2026-02-02T00:00:00Z', '--pre-min', '5', '--post-min', '10', '--name', 'custom-name'] },
    { id: 'btc_create_bad_shape', description: 'guard: signalGateReal !== true', tables: createTables({ experiments: [{ id: 'exp-src', experiment_name: 'bad', config: baseCfg({ backtest: { signalGateReal: false } }) }] }), args: ['--src', 'exp-src', '--token', TOKEN_A] },
    { id: 'btc_create_no_strategy', description: 'guard: missing strategyId', tables: createTables({ experiments: [{ id: 'exp-src', experiment_name: 'bad', config: baseCfg({ strategyId: null }) }] }), args: ['--src', 'exp-src', '--token', TOKEN_A] },
    { id: 'btc_pack_missing_modules', description: 'guard: pack modules missing buyPointCheck', tables: createTables({ strategy_library: [basePack({ definition: { modules: { cheatCheck: 'v2' } } })] }), args: ['--src', 'exp-src', '--token', TOKEN_A] },
    { id: 'btc_pack_empty_sell', description: 'guard: sellLegs empty', tables: createTables({ strategy_library: [basePack({ definition: { sellLegs: [] } })] }), args: ['--src', 'exp-src', '--token', TOKEN_A] },
    { id: 'btc_pack_missing', description: 'guard: pack not found', tables: createTables(), args: ['--src', 'exp-src', '--token', TOKEN_A, '--pack', 'nope-pack'] },
    { id: 'btc_token_missing_event', description: 'guard: no token_create event', tables: createTables({ wss_events: [] }), args: ['--src', 'exp-src', '--token', TOKEN_B] },
    { id: 'btc_usage_no_args', description: 'usage: missing src/token → exit 1', tables: createTables(), args: [] },
    { id: 'btc_run_terminal_reject', description: 'run guard: terminal experiment rejected (no signal doubling)', tables: { experiments: [{ id: 'exp-run', status: 'completed' }] }, args: ['--run', 'exp-run'] },
    { id: 'btc_run_success', description: 'run: spawn stub + poll running → completed + pid stub file', tables: { experiments: [{ id: 'exp-run', status: 'running', experiment_name: 'x' }] }, statusSequence: { 'exp-run': ['running', 'running', 'completed'] }, args: ['--run', 'exp-run'] },
    { id: 'btc_report_full', description: 'report: dedupe signals × cheat/BP gates × trades old PnL convention (all tokens)', tables: reportTables(), args: ['--report', 'exp1'] },
    { id: 'btc_report_baseline_token', description: 'report --baseline + --token filter', tables: reportTables(), args: ['--report', 'exp1', '--token', TOKEN_UP, '--baseline', 'base1'] },
    { id: 'btc_report_empty', description: 'report: no BUY signals/trades', tables: reportTables(), args: ['--report', 'exp2'] },
  ];
}

const ROOT_PLACEHOLDER = '__ROOT__';
function rootVariants() {
  const out = new Set([ROOT]);
  try { out.add(fs.realpathSync(ROOT)); } catch (_) { /* ignore */ }
  return [...out].sort((a, b) => b.length - a.length);
}
function demaskText(text) {
  let out = String(text);
  for (const r of rootVariants()) out = out.split(r).join(ROOT_PLACEHOLDER);
  return out;
}

function runCase(c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'btc-oracle-'));
  const specPath = path.join(tmp, 'spec.json');
  const capPath = path.join(tmp, 'cap.json');
  fs.writeFileSync(specPath, JSON.stringify({ clock: FROZEN_NOW, tables: c.tables, statusSequence: c.statusSequence || {} }));
  const res = spawnSync(process.execPath, [SCRIPT, ...c.args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, TZ: 'UTC', NODE_OPTIONS: `--require ${SANDBOX}`, BTC_SANDBOX_SPEC: specPath, BTC_SANDBOX_CAPTURE: capPath },
  });
  let capture = { stdout: [], stderr: [], files: {} };
  if (fs.existsSync(capPath)) capture = codec.decode(JSON.parse(fs.readFileSync(capPath, 'utf8')));
  else capture.stderr.push('NO_CAPTURE:' + String(res.stderr || '') + String(res.stdout || ''));
  fs.rmSync(tmp, { recursive: true, force: true });
  const stdout = (capture.stdout || []).map(demaskText);
  const stderr = (capture.stderr || []).map(demaskText);
  const files = {};
  for (const [k, v] of Object.entries(capture.files || {})) files[k] = demaskText(v);
  return {
    exitCode: res.status == null ? -1 : res.status,
    stdout,
    stderr,
    files,
  };
}

function buildDoc() {
  const cases = buildCases().map((c) => ({
    id: c.id,
    description: c.description,
    args: c.args,
    tables: c.tables,
    statusSequence: c.statusSequence || {},
    expect: runCase(c),
  }));
  return {
    schemaVersion: 1,
    fixtureId: 'tools.backtest_token_case',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'core-fixture-codec.cjs',
    sandbox: 'scripts/rust-parity/m3-tools-btc-sandbox.cjs',
    sourceSha256: { 'scripts/backtest-token-case.cjs': sha256(fs.readFileSync(SCRIPT)) },
    cases,
  };
}

function main() {
  const check = process.argv.includes('--check');
  const doc = buildDoc();
  const text = `${JSON.stringify(encode(doc), null, 2)}\n`;
  const outPath = path.join(OUT_DIR, 'backtest_token_case.json');
  if (check) {
    const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (cur !== text) {
      console.error('MISMATCH backtest_token_case.json');
      process.exit(1);
    }
    console.log(`OK --check：backtest_token_case.json 字节一致（${doc.cases.length} cases）`);
    return;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote backtest_token_case.json（${doc.cases.length} cases）`);
}

main();
