#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools CLI JS oracle fixture 录制器（golden-dog-miss）。
 * 直接以真实 `scripts/golden-dog-miss/run.mjs` 在 sandbox preload（固定 Date、
 * 内存 PostgREST fake、截获 stdout/stderr/写文件）下执行；零 DB 零网络零仓库写入。
 * 编码统一 core-fixture-codec.cjs。
 *
 * 用法：
 *   node scripts/rust-parity/record-m3-tools-cli-fixtures.cjs          # 录制
 *   node scripts/rust-parity/record-m3-tools-cli-fixtures.cjs --check  # 重算并逐字节比对
 * 输出：rust/fixtures/analysis/tools/golden_dog_cli.json
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-golden-dog-sandbox.cjs');
const RUN_MJS = path.join(ROOT, 'scripts', 'golden-dog-miss', 'run.mjs');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-m3-tools-cli-fixtures.cjs';
const FROZEN_NOW = 1767225600000; // 2026-01-01T00:00:00.000Z

const codec = require('./core-fixture-codec.cjs');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const ROOT_PLACEHOLDER = '__ROOT__';

function rootVariants() {
  const out = new Set([ROOT]);
  try { out.add(fs.realpathSync(ROOT)); } catch (_) { /* ignore */ }
  return [...out].sort((a, b) => b.length - a.length);
}

/** Normalize the checkout root path to a stable placeholder so the fixture is portable. */
function demaskText(text) {
  let out = String(text);
  for (const r of rootVariants()) out = out.split(r).join(ROOT_PLACEHOLDER);
  return out;
}

const ABS_PATH_RE = /(?:\/(?:Users|private|home|tmp|var|root)\/|[A-Za-z]:[\\/])/;

function collectStrings(value, out, seen) {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, out, seen);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    out.push(k);
    collectStrings(v, out, seen);
  }
}

/**
 * Scan decoded strings (never JSON.stringify'd text: stringify turns a real newline into
 * `\\n`, which would make `Require stack:\n` look like a Windows drive path `k:\`).
 * Accepts a single string or any nested structure.
 */
function assertNoAbsolutePaths(value, where) {
  const strings = [];
  collectStrings(value, strings, new Set());
  for (const s of strings) {
    const m = s.match(ABS_PATH_RE);
    if (m) {
      throw new Error(`absolute path leak in ${where}: ${JSON.stringify(m[0])}`);
    }
  }
}

/** Negative/positive self-test for the absolute-path guard (runs on every invocation). */
function selfTestAbsolutePathGuard() {
  const leaks = [
    '/Users/alice/project/src/x.js',
    'stdout /private/tmp/qa-rec-deps/node_modules/ws',
    'prefix /home/ubuntu/richer-js/out',
    '/var/folders/ab/cd/T/x.json',
    '/tmp/gd-oracle-123/cap.json',
    '/root/.ssh/id_ed25519',
    'C:\\Users\\alice\\project\\x.json',
    'D:/work/richer-js/x.json',
    { files: { 'report.md': 'saved to /Users/alice/report.md' } },
  ];
  for (const s of leaks) {
    let threw = false;
    try { assertNoAbsolutePaths(s, 'self-test'); } catch (_) { threw = true; }
    if (!threw) throw new Error(`absolute-path guard self-test missed leak: ${JSON.stringify(s)}`);
  }
  const clean = [
    'Require stack:\n- node:internal/modules/cjs/loader:1234\n- node:internal/main/run_main_module:36',
    'Require stack:\n',
    '__ROOT__/scripts/golden-dog-miss/data/golden-dogs.json',
    'tradeCount >= 1',
  ];
  for (const s of clean) assertNoAbsolutePaths(s, 'self-test-clean');
}

const TOK_A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOK_B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TOK_C = '0xcccccccccccccccccccccccccccccccccccccccc';
const TOK_D = '0xdddddddddddddddddddddddddddddddddddddddd';
const TOK_E = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const PACK_ID = '11111111-1111-1111-1111-111111111111';

function iso(ms) { return new Date(ms).toISOString(); }
const T0 = Date.parse('2026-01-01T00:00:00.000Z');
function ticksFor(tok, n, over) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      token_address: tok,
      trade_type: i % 2 === 0 ? 'buy' : 'sell',
      trader_address: '0xW' + (i % 2),
      sender_address: null,
      price_bnb: 1 + i * 0.05,
      bnb_amount: 0.02,
      token_amount: 100,
      block_number: 100 + i,
      block_time: iso(T0 + i * 500),
      tx_hash: '0x' + ((i + 1) % 1000).toString(16).padStart(64, '0'),
      log_index: 0,
      price_outlier: false,
      platform: 'fourmeme',
      ...(over || {}),
    });
  }
  return out;
}

function basePack(buyLegs) {
  return {
    id: PACK_ID, name: 'trading-standard-v1', version: 7, updated_at: '2026-01-01T00:00:00Z',
    definition: {
      modules: { cheatCheck: 'v2', buyPointCheck: 'v2' },
      buyLegs,
      sellLegs: [],
    },
  };
}

function baseTables(over = {}) {
  const t = {
    experiments: [{
      id: 'exp-12345678', experiment_name: 'exp', status: 'stopped',
      stopped_at: '2026-01-02T00:00:00Z',
      config: { strategyId: PACK_ID },
    }],
    experiment_tokens: [
      { experiment_id: 'exp-12345678', token_address: TOK_A, token_symbol: 'AAA', platform: 'fourmeme', status: 'sold', discovered_at: iso(T0) },
      { experiment_id: 'exp-12345678', token_address: TOK_B, token_symbol: 'BBB', platform: 'flap', status: 'discovered', discovered_at: iso(T0) },
      { experiment_id: 'exp-12345678', token_address: TOK_C, token_symbol: 'CCC', platform: 'flap', status: 'discovered', discovered_at: iso(T0 + 3600000) },
      { experiment_id: 'exp-12345678', token_address: TOK_D, token_symbol: 'DDD', platform: 'fourmeme', status: 'discovered', discovered_at: iso(T0 + 7200000) },
      { experiment_id: 'exp-12345678', token_address: TOK_E, token_symbol: null, platform: 'fourmeme', status: 'discovered', discovered_at: iso(T0 + 10800000) },
    ],
    token_profiles: [
      { token_address: TOK_A, category: 'quality', peak_mcap_usd: 9000, max_change_percent: 900, final_change_percent: 800, classifier_version: 'bsc-v3' },
      { token_address: TOK_B, category: 'wash', peak_mcap_usd: 9000, max_change_percent: 2000, final_change_percent: 1, classifier_version: 'bsc-v3' },
      { token_address: TOK_C, category: 'quality', peak_mcap_usd: null, max_change_percent: 900, final_change_percent: null, classifier_version: 'bsc-v3' },
      { token_address: TOK_D, category: 'quality', peak_mcap_usd: 5000, max_change_percent: 700, final_change_percent: 100, classifier_version: 'bsc-v3' },
      { token_address: TOK_E, category: 'quality', peak_mcap_usd: null, max_change_percent: 600, final_change_percent: null, classifier_version: 'bsc-v3' },
    ],
    wss_events: [
      { token_address: TOK_A, kind: 'token_create', platform: 'fourmeme', block_time: iso(T0), payload: { blockNumber: 100, symbol: 'AAA', totalSupply: 1000 } },
      { token_address: TOK_C, kind: 'token_create', platform: 'flap', block_time: iso(T0 + 3600000), payload: { blockNumber: 200, symbol: 'CCC' } },
      { token_address: TOK_D, kind: 'token_create', platform: 'fourmeme', block_time: iso(T0 + 7200000), payload: { blockNumber: 500, symbol: 'DDD', totalSupply: 1000 } },
      { token_address: TOK_D, kind: 'graduation', platform: 'fourmeme', block_time: iso(T0 + 7201000), payload: { blockNumber: 502 } },
    ],
    strategy_library: [basePack([
      { id: 'P1', priority: 1, condition: 'tradeCount >= 1' },
      { id: 'P2', priority: 2, condition: 'tradeCount >= 999' },
    ])],
    strategy_signals: [],
    wss_price_ticks: [...ticksFor(TOK_A, 5), ...ticksFor(TOK_C, 5), ...ticksFor(TOK_E, 5)],
  };
  for (const k of Object.keys(over)) t[k] = over[k];
  return t;
}

function buildCases() {
  return [
    {
      id: 'gd_exp_deep_dry',
      description: 'exp --deep --dry：null 报告字段（最终/峰值市值）、无 pointType 的 D4 摘要、快出内盘剔除、banner 单次',
      args: ['--exp', 'exp-12345678', '--deep', '--dry'],
      tables: baseTables(),
    },
    {
      id: 'gd_exp_deep_write_files',
      description: 'exp --deep 非 dry：golden-dogs.json / golden-dogs.csv / report.md / excluded-fast-graduation.json 逐字节',
      args: ['--exp', 'exp-12345678', '--deep'],
      tables: baseTables(),
    },
    {
      id: 'gd_window_list',
      description: 'window --list：仅圈金狗 + excluded-fast-graduation.json',
      args: ['--window', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '--list'],
      tables: baseTables({
        wss_events: [
          { token_address: TOK_C, kind: 'token_create', platform: 'flap', block_time: iso(T0 + 3600000), payload: { blockNumber: 200, symbol: 'CCC' } },
          { token_address: TOK_D, kind: 'token_create', platform: 'fourmeme', block_time: iso(T0 + 7200000), payload: { blockNumber: 500, symbol: 'DDD', totalSupply: 1000 } },
          { token_address: TOK_D, kind: 'graduation', platform: 'fourmeme', block_time: iso(T0 + 7201000), payload: { blockNumber: 502 } },
        ],
      }),
    },
    {
      id: 'gd_window_deep_partial_fail',
      description: 'window --deep --dry：坏腿条件 → partialFail>0 仍 exit 0（JS async main quirk）+ stderr ⚠ 深挖失败',
      args: ['--window', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '--deep', '--dry'],
      tables: baseTables({
        wss_events: [
          { token_address: TOK_C, kind: 'token_create', platform: 'flap', block_time: iso(T0 + 3600000), payload: { blockNumber: 200, symbol: 'CCC' } },
        ],
        strategy_library: [basePack([{ id: 'bad', priority: 1, condition: 'tradeCount >=' }])],
      }),
    },
    {
      id: 'gd_exp_signals_bucket_b_dry',
      description: 'exp --dry：signals 被统一门层拒 → bucket B + report 门行（不 deep）；含 observe/blocked 信号',
      args: ['--exp', 'exp-12345678', '--dry'],
      tables: baseTables({
        strategy_signals: [
          {
            id: 1, experiment_id: 'exp-12345678', signal_type: 'BUY', token_address: TOK_C, created_at: iso(T0 + 3700000),
            metadata: {
              gateLayer: { pass: false, primary: { code: 'c1', gate: 'g1' }, pointType: { type: 'normal' } },
              factorCheck: { gates: [{ id: 'g', label: '门A', hit: true, activated: true, blocked: true, value: 12 }] },
              signalGate: { legId: 'buy_3_20', triggerNo: 1 },
              execution_status: 'blocked', execution_reason: '门拒',
            },
            executed: false,
          },
        ],
      }),
    },
    {
      id: 'gd_empty_exp_usage',
      description: '空串 --exp "" 视为 falsy → usage exit 1（N8）',
      args: ['--exp', '', '--min-gain', '', '--exclude-cat', '', '--pack', ''],
      tables: baseTables(),
    },
  ];
}

function runCase(c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-oracle-'));
  const specPath = path.join(tmp, 'spec.json');
  const capPath = path.join(tmp, 'cap.json');
  fs.writeFileSync(specPath, JSON.stringify({ clock: FROZEN_NOW, tables: c.tables }));
  const res = spawnSync(process.execPath, [RUN_MJS, ...c.args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...process.env,
      TZ: 'UTC',
      NODE_OPTIONS: `--require ${SANDBOX}`,
      GD_SANDBOX_SPEC: specPath,
      GD_SANDBOX_CAPTURE: capPath,
    },
  });
  let capture = { stdout: [], stderr: [], files: {} };
  if (fs.existsSync(capPath)) {
    capture = codec.decode(JSON.parse(fs.readFileSync(capPath, 'utf8')));
  } else {
    capture.stderr.push('NO_CAPTURE:' + String(res.stderr || '') + String(res.stdout || ''));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  const stdout = (capture.stdout || []).map((l) => demaskText(l));
  const stderr = (capture.stderr || []).map((l) => demaskText(l));
  const files = {};
  for (const [k, v] of Object.entries(capture.files || {})) files[k] = demaskText(v);
  // Self-check: the captured streams must not leak this machine's checkout root.
  assertNoAbsolutePaths({ stdout, stderr, files }, c.id);
  return {
    exitCode: res.status == null ? -1 : res.status,
    stdout,
    stderr,
    files,
  };
}

function runIsolatedCheck() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-rec-isolated-'));
  try {
    const cp = (rel) => {
      const src = path.join(ROOT, rel);
      const dst = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, dst, { recursive: true });
    };
    for (const rel of [
      'src',
      'config',
      'package.json',
      'scripts/golden-dog-miss',
      'scripts/buy-point/mine-ladder.mjs',
      'scripts/rust-parity/core-fixture-codec.cjs',
      'scripts/rust-parity/m3-tools-golden-dog-sandbox.cjs',
      'scripts/rust-parity/record-m3-tools-cli-fixtures.cjs',
      'rust/fixtures/analysis/tools/golden_dog_cli.json',
      'docs/rust-migration/specs/tools/analysis-tools.md',
    ]) {
      cp(rel);
    }
    const nm = path.join(ROOT, 'node_modules');
    if (fs.existsSync(nm)) {
      fs.symlinkSync(nm, path.join(tmp, 'node_modules'), 'dir');
    }
    const env = { ...process.env, TZ: 'UTC' };
    delete env.NODE_OPTIONS;
    // Keep NODE_PATH so clean git-archive snapshots (no repo node_modules) can resolve deps.
    // Relative entries are made absolute against the source checkout before cwd changes to tmp.
    if (env.NODE_PATH) {
      env.NODE_PATH = env.NODE_PATH
        .split(path.delimiter)
        .map((p) => (p ? path.resolve(ROOT, p) : ''))
        .join(path.delimiter);
    }
    const childScript = path.join(tmp, 'scripts/rust-parity/record-m3-tools-cli-fixtures.cjs');
    const res = spawnSync(process.execPath, [childScript, '--check', '--isolated-child'], {
      cwd: tmp,
      encoding: 'utf8',
      timeout: 180000,
      env,
    });
    if (res.status !== 0) {
      throw new Error(`cross-path --check failed (rc=${res.status}):\n${res.stdout || ''}${res.stderr || ''}`);
    }
    const out = String(res.stdout || '').trim();
    if (!out.includes('OK --check')) {
      throw new Error(`cross-path --check missing OK line: ${out}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  selfTestAbsolutePathGuard();
  const check = process.argv.includes('--check');
  const isolatedChild = process.argv.includes('--isolated-child');
  const cases = buildCases();
  const recorded = cases.map((c) => ({
    id: c.id,
    description: c.description,
    args: c.args,
    tables: c.tables,
    expect: runCase(c),
  }));
  const sourceSha256 = {};
  for (const rel of [
    'scripts/golden-dog-miss/run.mjs',
    'scripts/golden-dog-miss/lib.mjs',
    'scripts/buy-point/mine-ladder.mjs',
  ].slice().sort()) {
    sourceSha256[rel] = sha256(fs.readFileSync(path.join(ROOT, rel)));
  }
  const doc = {
    schemaVersion: 1,
    fixtureId: 'tools.golden_dog_run_cli',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    sourceSha256,
    sandbox: 'scripts/rust-parity/m3-tools-golden-dog-sandbox.cjs',
    encoding: 'core-fixture-codec.cjs',
    rootPlaceholder: ROOT_PLACEHOLDER,
    cases: recorded,
  };
  const encoded = codec.encode(doc);
  const text = `${JSON.stringify(encoded, null, 2)}\n`;
  assertNoAbsolutePaths(doc, 'golden_dog_cli.json');
  assertNoAbsolutePaths(encoded, 'golden_dog_cli.json(encoded)');
  // Determinism/uniqueness structural assertions for index consumers.
  const ids = recorded.map((c) => c.id);
  if (new Set(ids).size !== ids.length) throw new Error('duplicate case ids');
  if (!text.includes(ROOT_PLACEHOLDER)) throw new Error('expected __ROOT__ placeholder in fixture');
  const outPath = path.join(OUT_DIR, 'golden_dog_cli.json');
  if (check) {
    const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
    if (cur !== text) {
      console.error('MISMATCH golden_dog_cli.json');
      process.exit(1);
    }
    if (!isolatedChild) {
      runIsolatedCheck();
      console.log(`OK cross-path --check（isolated copy）：golden_dog_cli.json 字节一致（${cases.length} cases）`);
    }
    console.log(`OK --check：golden_dog_cli.json 字节一致（${cases.length} cases）`);
    return;
  }
  fs.writeFileSync(outPath, text, 'utf8');
  console.log(`wrote golden_dog_cli.json（${cases.length} cases）`);
}

main();
