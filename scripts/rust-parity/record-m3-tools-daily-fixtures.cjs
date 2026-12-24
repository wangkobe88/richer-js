#!/usr/bin/env node
'use strict';
/**
 * M3 analysis-tools T13 daily/roster JS oracle recorder.
 *
 * Produces (all zero DB / zero network, deterministic fixed clock):
 *   - copy_scan_pure.json: pass1/pass2/report pure functions extracted from
 *     scripts/scan-copy-trade-clusters.cjs source (vm harness).
 *   - scan_copy_trade_clusters_cli.json: real scan-copy-trade-clusters.cjs
 *     under m3-tools-daily-sandbox.cjs (virtual fs + fake PostgREST).
 *   - build_sybil_clusters_cli.json: real build-sybil-clusters.cjs copied into
 *     a temp root (real fs writes captured afterwards).
 *   - build_machine_wallets_roster_cli.json: real build-machine-wallets-roster.cjs
 *     copied into a temp root with fake gmgn_wallet_profiles tables.
 *
 * Usage:
 *   node scripts/rust-parity/record-m3-tools-daily-fixtures.cjs
 *   node scripts/rust-parity/record-m3-tools-daily-fixtures.cjs --check
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'rust', 'fixtures', 'analysis', 'tools');
const SANDBOX = path.join(ROOT, 'scripts', 'rust-parity', 'm3-tools-daily-sandbox.cjs');
const SCAN_JS = path.join(ROOT, 'scripts', 'scan-copy-trade-clusters.cjs');
const SPEC_REL = 'docs/rust-migration/specs/tools/analysis-tools.md';
const BASELINE_COMMIT = '093732b3';
const GENERATED_BY = 'scripts/rust-parity/record-m3-tools-daily-fixtures.cjs';
const FROZEN_NOW = 1767225600000; // 2026-01-01T00:00:00.000Z
const ROOT_PLACEHOLDER = '__ROOT__';

const codec = require('./core-fixture-codec.cjs');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const ABS_PATH_RE = /(?:\/(?:Users|private|var\/folders|tmp|home)\/|[A-Za-z]:[\\/])/;

const A = '0x' + 'aa'.repeat(20);
const B = '0x' + 'bb'.repeat(20);
const C = '0x' + 'cc'.repeat(20);
const D = '0x' + 'dd'.repeat(20);
const E = '0x' + 'ee'.repeat(20);
const ANCH1 = '0xbf004bff64725914ee36d03b87d6965b0ced4903';
const ANCH2 = '0xa83b73f5644cde337b61da79589f10ea15548811';
const ANCH3 = '0xd6ab395c3aa21499e50e13bc87d134f2c54e0244';
const MEM1 = '0x' + '11'.repeat(20);
const MEM2 = '0x' + '22'.repeat(20);
const MEM3 = '0x' + '33'.repeat(20);
const FLY = '0x4ec2c14230a818fcb8947c3999f7a4a872437777';

function rootsFor(...extra) {
  const out = new Set([ROOT]);
  try { out.add(fs.realpathSync(ROOT)); } catch (_) { /* ignore */ }
  for (const e of extra) {
    if (!e) continue;
    out.add(e);
    try { out.add(fs.realpathSync(e)); } catch (_) { /* ignore */ }
  }
  return [...out].sort((a, b) => b.length - a.length);
}
function demask(text, roots) {
  let out = String(text);
  for (const r of roots) out = out.split(r).join(ROOT_PLACEHOLDER);
  return out;
}
function assertNoAbs(obj, where) {
  const strings = [];
  const walk = (v) => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, val] of Object.entries(v)) { strings.push(k); walk(val); }
  };
  walk(obj);
  for (const s of strings) {
    const m = s.match(ABS_PATH_RE);
    if (m) throw new Error(`absolute path leak in ${where}: ${JSON.stringify(m[0])} inside ${JSON.stringify(s).slice(0, 200)}`);
  }
}
function linesToText(lines, roots) {
  if (!lines || !lines.length) return '';
  return lines.map((l) => demask(l, roots)).join('\n') + '\n';
}

// ─────────────────── scan-copy synthetic tables ───────────────────
function mkTickRow(id, tf, buy, w, senderMode, bnb, blk, time, extraTrader) {
  let sender = w;
  let trader = extraTrader || '0x' + 'de'.repeat(20);
  if (senderMode === 'null') { sender = null; trader = w.toUpperCase().replace('0X', '0X'); }
  else if (senderMode === 'upper') { sender = w.toUpperCase().replace('0X', '0X'); }
  return {
    id,
    token_address: tf.token,
    trade_type: buy ? 'buy' : 'sell',
    trader_address: trader,
    sender_address: sender,
    bnb_amount: bnb,
    block_number: blk,
    block_time: time || '2025-12-20T12:00:00.000Z',
  };
}
const MAIN_TOKENS = [FLY, '0x' + 'aa'.repeat(20), '0x' + 'bb'.repeat(20), '0x' + 'cc'.repeat(20), '0x' + 'dd'.repeat(20)];
function mainScanTables(extraRows) {
  const rows = [];
  let id = 1;
  const wallets = [
    { w: ANCH1, buyOff: 0, sellOff: 20, bnb: '1.0', mode: 'upper' },
    { w: ANCH2, buyOff: 1, sellOff: 22, bnb: '1.0', mode: 'null' },
    { w: ANCH3, buyOff: 3, sellOff: 120, bnb: '1.25', mode: 'self' },
    { w: MEM1, buyOff: 4, sellOff: 24, bnb: '0.5', mode: 'router' },
  ];
  for (let ti = 0; ti < MAIN_TOKENS.length; ti++) {
    const base = 100 + ti * 10;
    const tf = { token: MAIN_TOKENS[ti] };
    for (const w of wallets) {
      rows.push(mkTickRow(id++, tf, true, w.w, w.mode, w.bnb, base + w.buyOff));
    }
    for (const w of wallets) {
      rows.push(mkTickRow(id++, tf, false, w.w, w.mode, w.bnb, base + w.sellOff));
    }
  }
  // dust row (ignored) + empty-wallet row + exact MIN_TICK_BNB row on a 6th token
  rows.push(mkTickRow(id++, { token: MAIN_TOKENS[1] }, true, ANCH1, 'self', '0.0005', 190));
  rows.push(mkTickRow(id++, { token: MAIN_TOKENS[1] }, true, ANCH1, 'self', '1.0', 191, null, null));
  rows.rows = rows;
  // empty wallet row: both sender/trader null
  rows.push({
    id: id++, token_address: MAIN_TOKENS[1], trade_type: 'buy', trader_address: null,
    sender_address: null, bnb_amount: '1.0', block_number: 192, block_time: '2025-12-20T12:00:00.000Z',
  });
  rows.push(mkTickRow(id++, { token: '0x' + '55'.repeat(20) }, true, ANCH1, 'self', '0.001', 193));
  if (extraRows) rows.push(...extraRows);
  return rows;
}
function oldWindowRow() {
  return {
    id: 9001, token_address: MAIN_TOKENS[2], trade_type: 'buy', trader_address: MEM1,
    sender_address: MEM1, bnb_amount: '1.0', block_number: 50,
    block_time: '2025-01-01T00:00:00.000Z',
  };
}
function noAnchorTables() {
  const rows = [];
  let id = 1;
  const tokens = [FLY, '0x' + 'a1'.repeat(20), '0x' + 'b1'.repeat(20), '0x' + 'c1'.repeat(20), '0x' + 'd1'.repeat(20)];
  const ws = [MEM1, MEM2, MEM3];
  for (let ti = 0; ti < tokens.length; ti++) {
    const base = 100 + ti * 10;
    for (const w of ws) rows.push(mkTickRow(id++, { token: tokens[ti] }, true, w, 'self', '1.0', base));
    for (const w of ws) rows.push(mkTickRow(id++, { token: tokens[ti] }, false, w, 'self', '1.0', 200 + ti * 10));
  }
  return rows;
}
function matrix50Tables() {
  const rows = [];
  let id = 1;
  const tokens = [];
  for (let i = 0; i < 50; i++) tokens.push('0x' + i.toString(16).padStart(40, '0'));
  for (let ti = 0; ti < tokens.length; ti++) {
    const base = 100 + ti * 10;
    for (const w of [ANCH1, ANCH2, ANCH3]) {
      rows.push(mkTickRow(id++, { token: tokens[ti] }, true, w, 'self', '1.0', base));
    }
  }
  return rows;
}
function emptyDustTables() {
  return [
    {
      id: 1, token_address: MAIN_TOKENS[1], trade_type: 'buy', trader_address: ANCH1,
      sender_address: ANCH1, bnb_amount: '0.0005', block_number: 100,
      block_time: '2025-12-20T12:00:00.000Z',
    },
  ];
}

const pk = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
function pairEntry(a, b, co, sellSync, even, laterA, laterB) {
  return { k: pk(a, b), co, sellSync, even, laterA, laterB };
}
function cachePayloadA() {
  return JSON.stringify({
    meta: {
      days: 14, minTokens: 5, blockWin: 5, sellWin: 8,
      flyBuyers: [ANCH1, MEM1], walletCount: 2,
      wallets: {
        [ANCH1]: { tokens: 5, buys: 5, sells: 5 },
        [MEM1]: { tokens: 5, buys: 5, sells: 5 },
      },
    },
    pairs: [pairEntry(ANCH1, MEM1, 5, 5, 5, 0, 5)],
  });
}
function cachePayloadB() {
  return JSON.stringify({
    meta: { days: 14 },
    pairs: [pairEntry(ANCH1, MEM1, 5, 5, 5, 0, 5)],
  });
}
function cachePayloadC() {
  return JSON.stringify({
    meta: {
      days: 14, minTokens: 5, blockWin: 5, sellWin: 8,
      flyBuyers: [ANCH1], walletCount: 3,
      wallets: {
        [ANCH1]: { tokens: 5, buys: 5, sells: 5 },
        [ANCH2]: { tokens: 5, buys: 5, sells: 5 },
        [ANCH3]: { tokens: 5, buys: 5, sells: 5 },
      },
    },
    pairs: [
      pairEntry(ANCH1, ANCH2, 5, 5, 5, 0, 5),
      pairEntry(ANCH1, ANCH3, 5, 5, 5, 0, 5),
      pairEntry(ANCH2, ANCH3, 5, 5, 5, 0, 5),
    ],
  });
}

// ─────────────────── scan-copy CLI oracle ───────────────────
function buildScanCases() {
  return [
    { id: 'sc_fresh_dry_main', description: 'fresh dry-run：pass1/pass2/cache dump/矩阵 v3/终版 dry 退出 0', args: [], tables: { wss_price_ticks: mainScanTables() } },
    { id: 'sc_fresh_commit_main', description: 'fresh --commit：写 pair cache + copy-wallet-roster.json（2 空格，无末尾换行）', args: ['--commit'], tables: { wss_price_ticks: mainScanTables() } },
    { id: 'sc_fresh_commit_rescue_flags', description: 'memberNeedsLeader + 救援参数 + sell-sync/even 阈值', args: ['--commit', '--min-followers', '4', '--member-needs-leader', '--extreme-co', '5', '--extreme-ratio', '0.8', '--rescue-hops', '1', '--sell-sync-thr', '5', '--even-thr', '5'], tables: { wss_price_ticks: mainScanTables() } },
    { id: 'sc_fresh_dry_matrix50', description: '矩阵 v3 非零行（co=50 三锚完整图）', args: [], tables: { wss_price_ticks: matrix50Tables() } },
    { id: 'sc_fresh_time_fallback', description: '探测失败退全表 id keyset + 内存时间过滤', args: [], tables: { wss_price_ticks: mainScanTables([oldWindowRow()]) }, queryErrors: { '0': 'shape-probe-timeout' } },
    { id: 'sc_fresh_no_anchor_dry', description: '锚全未命中 dry-run 仍退出 0（不检查锚）', args: [], tables: { wss_price_ticks: noAnchorTables() } },
    { id: 'sc_fresh_no_anchor_commit', description: '锚未命中 --commit 拒绝写名单 exit 1（cache 已写）', args: ['--commit'], tables: { wss_price_ticks: noAnchorTables() } },
    { id: 'sc_fresh_empty_after_dust', description: '全尘过滤后内存 0 行 → 空数据，中止 exit 1', args: [], tables: { wss_price_ticks: emptyDustTables() } },
    { id: 'sc_db_error', description: 'DB 查询错误：探测回退后主查询 FATAL exit 1', args: [], tables: {}, alwaysError: 'boom' },
    { id: 'sc_bad_days', description: '--days abc → sinceIso RangeError exit 1', args: ['--days', 'abc'], tables: { wss_price_ticks: mainScanTables() } },
    { id: 'sc_from_cache_dry', description: '--from-cache 读回缓存 dry-run（meta 含 flyBuyers 原位替换）', args: ['--from-cache'], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cachePayloadA() } } },
    { id: 'sc_from_cache_commit_anchor_fail', description: '--from-cache --commit 锚缺失拒绝写名单 exit 1', args: ['--from-cache', '--commit'], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cachePayloadA() } } },
    { id: 'sc_from_cache_old_meta', description: '--from-cache 老 meta 无 flyBuyers/wallets（undefined 个 FLY 买家）', args: ['--from-cache'], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cachePayloadB() } } },
    { id: 'sc_from_cache_commit_ok', description: '--from-cache --commit 三锚命中写名单（params 取缓存 meta）', args: ['--from-cache', '--commit'], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cachePayloadC() } } },
    { id: 'sc_from_cache_missing', description: '--from-cache 缓存缺失 → FATAL ENOENT exit 1', args: ['--from-cache'], files: {} },
  ];
}

function runScanCase(c, tmpRoot) {
  const spec = {
    clock: FROZEN_NOW,
    tables: c.tables || {},
    queryErrors: c.queryErrors || null,
    alwaysError: c.alwaysError || null,
    files: {},
  };
  for (const [rel, entry] of Object.entries(c.files || {})) {
    if (entry.encoding === 'cache-text') {
      const gz = zlib.gzipSync(Buffer.from(entry.data, 'utf8'));
      spec.files[rel] = { encoding: 'base64', data: gz.toString('base64') };
    } else {
      spec.files[rel] = entry;
    }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-scan-'));
  const specPath = path.join(tmp, 'spec.json');
  const capPath = path.join(tmp, 'cap.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const res = spawnSync(process.execPath, [SCAN_JS, ...c.args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      ...process.env,
      TZ: 'UTC',
      NODE_OPTIONS: `--require ${SANDBOX}`,
      DAILY_SANDBOX_SPEC: specPath,
      DAILY_SANDBOX_CAPTURE: capPath,
    },
  });
  let cap = { stdout: [], stderr: [], files: {}, queries: [] };
  if (fs.existsSync(capPath)) cap = JSON.parse(fs.readFileSync(capPath, 'utf8'));
  else cap.stderr = [`NO_CAPTURE:${res.stderr || ''}${res.stdout || ''}`];
  fs.rmSync(tmp, { recursive: true, force: true });
  const roots = rootsFor(tmpRoot);
  const files = {};
  for (const [rel, entry] of Object.entries(cap.files || {})) {
    files[rel] = { encoding: entry.encoding, data: demask(entry.data, roots) };
  }
  const out = {
    exitCode: res.status == null ? -1 : res.status,
    stdout: linesToText(cap.stdout, roots),
    stderr: linesToText(cap.stderr, roots),
    files,
  };
  assertNoAbs({ id: c.id, out }, c.id);
  return { out, queries: cap.queries || [] };
}

function buildScanFixtureDoc(tmpRoot) {
  const cases = buildScanCases();
  const recorded = cases.map((c) => {
    const r = runScanCase(c, tmpRoot);
    return {
      id: c.id,
      description: c.description,
      args: c.args,
      tables: c.tables || {},
      ...(c.queryErrors ? { queryErrors: c.queryErrors } : {}),
      ...(c.alwaysError ? { alwaysError: c.alwaysError } : {}),
      ...(c.files ? { files: c.files } : {}),
      expect: r.out,
    };
  });
  return {
    schemaVersion: 1,
    fixtureId: 'tools.scan_copy_trade_clusters_cli',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'plain-json',
    sandbox: 'scripts/rust-parity/m3-tools-daily-sandbox.cjs',
    sourceSha256: {
      'scripts/scan-copy-trade-clusters.cjs': sha256(fs.readFileSync(SCAN_JS)),
      'scripts/shared/copy-roster-build.js': sha256(fs.readFileSync(path.join(ROOT, 'scripts', 'shared', 'copy-roster-build.js'))),
    },
    cases: recorded,
  };
}

// ─────────────────── scan-copy pure ops oracle ───────────────────
function loadScanPure(extraArgs) {
  const src = fs.readFileSync(SCAN_JS, 'utf8');
  const marker = '\n(async () => {';
  const idx = src.lastIndexOf(marker);
  if (idx < 0) throw new Error('scan-copy script IIFE marker missing');
  const pre = src.slice(0, idx);
  const code = `${pre}\n;globalThis.__scan_exports = { pass1, pass2, report };`;
  const logs = [];
  const req = (id) => {
    if (id === 'dotenv') return { config: () => ({}) };
    if (id === 'fs') return fs;
    if (id === 'path') return path;
    if (id === '../src/services/dbManager') return { dbManager: { getClient: () => ({}) } };
    if (id === './shared/copy-roster-build') return require(path.join(ROOT, 'scripts', 'shared', 'copy-roster-build.js'));
    throw new Error(`unexpected require ${id}`);
  };
  const ctx = {
    require: req,
    __dirname: path.dirname(SCAN_JS),
    __filename: SCAN_JS,
    process: { argv: ['node', SCAN_JS, '--from-cache', ...(extraArgs || [])] },
    console: { log: (...a) => { logs.push(a.join(' ')); }, error: (...a) => { logs.push(a.join(' ')); } },
    setTimeout, clearTimeout, Promise, Buffer, JSON, Math, Set, Map, Date, String, Number, Array, Object, RegExp, Error,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(code, ctx, { filename: SCAN_JS });
  return { exports: ctx.__scan_exports, logs };
}

function buildCopyScanPureDoc() {
  const ops = [];
  const add = (op, expectId, input, fn) => {
    let expect;
    try { expect = codec.encode(fn()); } catch (e) { expect = codec.encode(e); }
    ops.push({ op, expectId, input: codec.encode(input), expect });
  };
  const r = (w, t, buy, bnb, blk) => ({ w, t, buy, bnb, blk });

  // pass1
  const p1Rows = [
    r(A, 't1', 1, 1, 10), r(A, 't2', 0, 1, 11), r(B, 't1', 1, 1, 10), r(B, 't2', 1, 1, 12),
    r(C, 't1', 1, 1, 10), r(C, 't1', 1, 2, 13),
  ];
  for (const [id, rows, minTokens] of [
    ['p1_basic', p1Rows, 2],
    ['p1_boundary3', p1Rows, 3],
    ['p1_fractional', p1Rows, 2.5],
    ['p1_empty', [], 5],
  ]) {
    add('scan.pass1', id, { rows, minTokens }, () => {
      const { exports: SC, logs } = loadScanPure(['--min-tokens', String(minTokens)]);
      const active = SC.pass1(rows);
      return { active: [...active], log: logs[0] };
    });
  }

  // pass2
  const p2Add = (id, input) => add('scan.pass2', id, input, () => {
    const { exports: SC, logs } = loadScanPure([
      '--block-win', String(input.blockWin), '--sell-win', String(input.sellWin),
    ]);
    const rows = input.rows;
    const active = new Set(input.active);
    const res = SC.pass2(rows, active);
    return {
      tokenIndexCount: res.firstBuy.size,
      pairs: [...res.pairs.entries()].map(([k, st]) => [k, { ...st }]),
      log: logs[0],
    };
  });
  p2Add('p2_basic', {
    rows: [
      r(A, 't1', 1, 1, 10), r(B, 't1', 1, 1, 11), r(A, 't1', 0, 1, 20), r(B, 't1', 0, 1, 21),
      r(A, 't2', 1, 2, 12), r(B, 't2', 1, 2, 13),
    ], active: [A, B], blockWin: 5, sellWin: 8,
  });
  p2Add('p2_same_block_no_direction', {
    rows: [r(A, 't1', 1, 1, 10), r(B, 't1', 1, 1, 10), r(A, 't1', 0, 1, 20), r(B, 't1', 0, 1, 20)],
    active: [A, B], blockWin: 5, sellWin: 8,
  });
  p2Add('p2_block_window_boundary', {
    rows: [
      r(A, 't1', 1, 1, 10), r(B, 't1', 1, 1, 15), r(C, 't1', 1, 1, 16),
      r(A, 't2', 1, 1, 10), r(D, 't2', 1, 1, 16),
    ], active: [A, B, C, D], blockWin: 5, sellWin: 8,
  });
  p2Add('p2_even_boundary', {
    rows: [
      r(A, 't1', 1, 10, 10), r(B, 't1', 1, 12.5, 11),
      r(A, 't2', 1, 10, 10), r(B, 't2', 1, 12.51, 11),
    ], active: [A, B], blockWin: 5, sellWin: 8,
  });
  p2Add('p2_sell_sync_boundary', {
    rows: [
      r(A, 't1', 1, 1, 10), r(B, 't1', 1, 1, 11), r(A, 't1', 0, 1, 20), r(B, 't1', 0, 1, 28),
      r(A, 't2', 1, 1, 10), r(B, 't2', 1, 1, 11), r(A, 't2', 0, 1, 20), r(B, 't2', 0, 1, 29),
    ], active: [A, B], blockWin: 5, sellWin: 8,
  });
  p2Add('p2_first_buy_min_and_last_sell_max', {
    rows: [
      r(A, 't1', 1, 1, 10), r(A, 't1', 1, 2, 5), r(A, 't1', 1, 3, 5), r(B, 't1', 1, 2, 6),
      r(A, 't1', 0, 1, 20), r(A, 't1', 0, 1, 30), r(B, 't1', 0, 1, 25), r(B, 't1', 0, 1, 33),
    ], active: [A, B], blockWin: 5, sellWin: 8,
  });
  p2Add('p2_no_sells', {
    rows: [r(A, 't1', 1, 1, 10), r(B, 't1', 1, 1, 12)],
    active: [A, B], blockWin: 5, sellWin: 8,
  });
  p2Add('p2_inactive_filtered', {
    rows: [r(A, 't1', 1, 1, 10), r(B, 't1', 1, 1, 11), r(C, 't1', 1, 1, 12)],
    active: [A, B], blockWin: 5, sellWin: 8,
  });
  p2Add('p2_empty', { rows: [], active: [], blockWin: 5, sellWin: 8 });

  // report
  const wallet = (address, role) => ({ address, role });
  add('scan.report', 'rep_hits', {
    wallets: [wallet(ANCH1, 'leader'), wallet(MEM1, 'member'), wallet(ANCH2, 'member')],
    flyBuyers: [ANCH1, MEM1, '0x' + '99'.repeat(20)],
  }, () => {
    const { exports: SC } = loadScanPure();
    const rpt = SC.report([wallet(ANCH1, 'leader'), wallet(MEM1, 'member'), wallet(ANCH2, 'member')], new Set([ANCH1, MEM1, '0x' + '99'.repeat(20)]));
    return { anchorOk: rpt.anchorOk, flyBuyers: rpt.flyBuyers, flyHits: rpt.flyHits };
  });
  add('scan.report', 'rep_miss', {
    wallets: [wallet(ANCH1, 'leader'), wallet(ANCH2, 'member')],
    flyBuyers: [ANCH3, MEM1],
  }, () => {
    const { exports: SC } = loadScanPure();
    const rpt = SC.report([wallet(ANCH1, 'leader'), wallet(ANCH2, 'member')], new Set([ANCH3, MEM1]));
    return { anchorOk: rpt.anchorOk, flyBuyers: rpt.flyBuyers, flyHits: rpt.flyHits };
  });
  add('scan.report', 'rep_empty', { wallets: [], flyBuyers: [] }, () => {
    const { exports: SC } = loadScanPure();
    const rpt = SC.report([], new Set());
    return { anchorOk: rpt.anchorOk, flyBuyers: rpt.flyBuyers, flyHits: rpt.flyHits };
  });

  return {
    schemaVersion: 1,
    fixtureId: 'tools.copy_scan_pure',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    encoding: 'core-fixture-codec.cjs',
    sourceSha256: {
      'scripts/scan-copy-trade-clusters.cjs': sha256(fs.readFileSync(SCAN_JS)),
    },
    ops,
  };
}

// ─────────────────── temp-root copied script oracle (sybil/machine) ───────────────────
function runTempCase(tool, c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `daily-${tool}-`));
  try {
    const copy = (rel) => {
      const dst = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(ROOT, rel), dst);
    };
    if (tool === 'sybil') {
      copy('scripts/build-sybil-clusters.cjs');
      copy('scripts/shared/sybil-roster-utils.cjs');
    } else {
      copy('scripts/build-machine-wallets-roster.cjs');
      const dm = path.join(tmp, 'node_modules', 'dotenv');
      fs.mkdirSync(dm, { recursive: true });
      fs.writeFileSync(path.join(dm, 'package.json'), '{"name":"dotenv","version":"0.0.0","main":"index.js"}\n');
      fs.writeFileSync(path.join(dm, 'index.js'), 'module.exports={config:()=>({})};\n');
    }
    if (c.createDirs !== false) {
      fs.mkdirSync(path.join(tmp, 'config', 'rosters'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'data', 'offline-cache'), { recursive: true });
    }
    for (const [rel, entry] of Object.entries(c.files || {})) {
      const dst = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (entry.encoding === 'cache-text') {
        fs.writeFileSync(dst, zlib.gzipSync(Buffer.from(entry.data, 'utf8')));
      } else if (entry.encoding === 'base64') {
        fs.writeFileSync(dst, Buffer.from(entry.data, 'base64'));
      } else {
        fs.writeFileSync(dst, String(entry.data), 'utf8');
      }
    }
    const spec = {
      clock: FROZEN_NOW,
      tables: c.tables || {},
      queryErrors: c.queryErrors || null,
      alwaysError: c.alwaysError || null,
      files: {},
    };
    const specPath = path.join(tmp, 'spec.json');
    const capPath = path.join(tmp, 'cap.json');
    fs.writeFileSync(specPath, JSON.stringify(spec));
    const script = tool === 'sybil'
      ? path.join(tmp, 'scripts', 'build-sybil-clusters.cjs')
      : path.join(tmp, 'scripts', 'build-machine-wallets-roster.cjs');
    const res = spawnSync(process.execPath, [script, ...c.args], {
      cwd: tmp,
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...process.env,
        TZ: 'UTC',
        NODE_OPTIONS: `--require ${SANDBOX}`,
        DAILY_SANDBOX_SPEC: specPath,
        DAILY_SANDBOX_CAPTURE: capPath,
      },
    });
    let cap = { stdout: [], stderr: [] };
    if (fs.existsSync(capPath)) cap = JSON.parse(fs.readFileSync(capPath, 'utf8'));
    else cap.stderr = [`NO_CAPTURE:${res.stderr || ''}${res.stdout || ''}`];
    const files = {};
    const rels = tool === 'sybil'
      ? ['config/rosters/sybil-clusters.json']
      : ['config/rosters/machine-wallets.json'];
    for (const rel of rels) {
      const p = path.join(tmp, rel);
      if (fs.existsSync(p)) files[rel] = { encoding: 'utf8', data: fs.readFileSync(p, 'utf8') };
    }
    const roots = rootsFor(tmp);
    const out = {
      exitCode: res.status == null ? -1 : res.status,
      stdout: linesToText(cap.stdout, roots),
      stderr: linesToText(cap.stderr, roots),
      files,
    };
    assertNoAbs({ id: c.id, out }, c.id);
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// sybil cache payloads
function sybilCache(withWallets, withDays, pairs) {
  const meta = {};
  if (withDays) meta.days = 14;
  if (withWallets) {
    meta.wallets = {
      '0xaaaa': { buys: 0, sells: 3, tokens: 60 },
      '0xbbbb': { buys: 1, sells: 3, tokens: 60 },
    };
  }
  return JSON.stringify({ meta, pairs: pairs || [
    pairEntry(A, B, 116, 84, 88, 0, 0), pairEntry(A, C, 116, 84, 88, 0, 0),
    pairEntry(A, D, 116, 84, 88, 0, 0), pairEntry(B, C, 116, 84, 88, 0, 0),
    pairEntry(B, D, 116, 84, 88, 0, 0), pairEntry(C, D, 116, 84, 88, 0, 0),
  ] });
}
function sybilPrevRoster() {
  return JSON.stringify({
    version: 1,
    generatedAt: '2025-06-01T00:00:00.000Z',
    note: '旧名单',
    params: {
      edgeMode: 'and', coThr: 50, ratio: 0.5, andRatio: 0.7, minSize: 3,
      tier2Co: 20, tier2Ratio: 0.85, tier2AndRatio: 0.85, distTokens: 50,
      source: 'copy-trade-pairs.json.gz', sourceDays: 14,
    },
    clusters: [{ id: 0, size: 4, maxCo: 116, pairs: 6, wallets: [A, B, C, D] }],
    distributors: ['0xaaaa'],
    wallets: ['0xaaaa', A, B, C, D],
  });
}
function buildSybilCases() {
  const cache = sybilCache(true, true);
  return [
    { id: 'sy_dry', description: 'dry-run 默认 and 判据', args: [], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cache } } },
    { id: 'sy_commit', description: '--commit 写 sybil-clusters.json（note/params/审计字段逐字节）', args: ['--commit'], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cache } } },
    { id: 'sy_commit_stable', description: '语义未变保留旧 generatedAt', args: ['--commit'], files: {
      'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cache },
      'config/rosters/sybil-clusters.json': { encoding: 'utf8', data: sybilPrevRoster() },
    } },
    { id: 'sy_commit_or', description: '--edge-mode or 旧口径（params 变 → 新 generatedAt）', args: ['--edge-mode', 'or', '--commit'], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cache } } },
    { id: 'sy_invalid_mode', description: '非法 --edge-mode exit 1', args: ['--edge-mode', 'x'] },
    { id: 'sy_missing_cache', description: 'pair 缓存缺失 exit 1', args: [] },
    { id: 'sy_empty_pairs', description: 'pairs 为空 exit 1', args: [], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: '{"meta":{},"pairs":[]}' } } },
    { id: 'sy_old_cache', description: '老缓存无 meta.wallets 警告+跳过', args: [], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: sybilCache(false, true) } } },
    { id: 'sy_missing_days', description: 'meta 无 days → days=? / sourceDays null', args: [], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: sybilCache(false, false) } } },
    { id: 'sy_flag_missing_value', description: '--edge-mode 无值回落默认 and', args: ['--edge-mode'], files: { 'data/offline-cache/copy-trade-pairs.json.gz': { encoding: 'cache-text', data: cache } } },
  ];
}

// machine tables
function machineRows() {
  const w1 = '0x' + '11'.repeat(20);
  const w2 = '0x' + '22'.repeat(20);
  const w3 = '0x' + '33'.repeat(20);
  const w4 = '0x' + '44'.repeat(20);
  const w5 = '0x' + '55'.repeat(20);
  const w6 = '0x' + '66'.repeat(20);
  return [
    { address: w1.toUpperCase().replace('0X', '0x'), tags: ['arbitrager', 'other'] },
    { address: w2, tags: ['sandwich_bot'] },
    { address: w3, tags: ['wash_trader'] },
    { address: w4, tags: ['arbitrager'] },
    { address: w5, tags: null },
    { address: w6, tags: ['other', 'sandwich_bot', 'arbitrager'] },
  ];
}
function machine1001Rows() {
  const rows = [];
  for (let i = 1; i <= 1001; i++) {
    rows.push({ address: '0x' + i.toString(16).padStart(40, '0'), tags: ['arbitrager'] });
  }
  return rows;
}
function buildMachineCases() {
  const rows = machineRows();
  const w2 = '0x' + '22'.repeat(20);
  const w3 = '0x' + '33'.repeat(20);
  const prev = JSON.stringify({
    version: 1, generatedAt: '2025-01-01T00:00:00.000Z', note: 'old', wallets: [w2, w3],
  });
  return [
    { id: 'mr_dry', description: 'dry-run：过滤 tags ∪ 去重排序/lower', args: [], tables: { gmgn_wallet_profiles: rows } },
    { id: 'mr_write', description: '--write 写名单（version prev+1/added/removed）', args: ['--write'], tables: { gmgn_wallet_profiles: rows }, files: { 'config/rosters/machine-wallets.json': { encoding: 'utf8', data: prev } } },
    { id: 'mr_write_version_date', description: '--write --version 9 --date 2026-12-16', args: ['--write', '--version', '9', '--date', '2026-12-16'], tables: { gmgn_wallet_profiles: rows } },
    { id: 'mr_write_string_prev_version', description: 'prev.version 字符串 "2" → JS "2"+1=21', args: ['--write'], tables: { gmgn_wallet_profiles: rows.slice(0, 2) }, files: { 'config/rosters/machine-wallets.json': { encoding: 'utf8', data: JSON.stringify({ version: '2', wallets: [w2] }) } } },
    { id: 'mr_flags_date_no_value', description: '--date 无值 → String(true)="true"', args: ['--date'], tables: { gmgn_wallet_profiles: rows.slice(0, 2) } },
    { id: 'mr_write_false', description: '--write false → dry-run 不写文件', args: ['--write', 'false'], tables: { gmgn_wallet_profiles: rows.slice(0, 2) } },
    { id: 'mr_pagination_1001', description: 'keyset 分页 1001 行（两页）', args: [], tables: { gmgn_wallet_profiles: machine1001Rows() } },
  ];
}

function buildSybilFixtureDoc() {
  const cases = buildSybilCases();
  return {
    schemaVersion: 1,
    fixtureId: 'tools.build_sybil_clusters_cli',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'plain-json',
    sandbox: 'scripts/rust-parity/m3-tools-daily-sandbox.cjs',
    sourceSha256: {
      'scripts/build-sybil-clusters.cjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts', 'build-sybil-clusters.cjs'))),
      'scripts/shared/sybil-roster-utils.cjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts', 'shared', 'sybil-roster-utils.cjs'))),
    },
    cases: cases.map((c) => ({
      id: c.id,
      description: c.description,
      args: c.args,
      ...(c.files ? { files: c.files } : {}),
      expect: runTempCase('sybil', c),
    })),
  };
}
function buildMachineFixtureDoc() {
  const cases = buildMachineCases();
  return {
    schemaVersion: 1,
    fixtureId: 'tools.build_machine_wallets_roster_cli',
    generatedBy: GENERATED_BY,
    baselineCommit: BASELINE_COMMIT,
    spec: SPEC_REL,
    specSha256: sha256(fs.readFileSync(path.join(ROOT, SPEC_REL))),
    nodeVersion: process.version,
    clock: FROZEN_NOW,
    encoding: 'plain-json',
    sandbox: 'scripts/rust-parity/m3-tools-daily-sandbox.cjs',
    sourceSha256: {
      'scripts/build-machine-wallets-roster.cjs': sha256(fs.readFileSync(path.join(ROOT, 'scripts', 'build-machine-wallets-roster.cjs'))),
    },
    cases: cases.map((c) => ({
      id: c.id,
      description: c.description,
      args: c.args,
      tables: c.tables || {},
      ...(c.files ? { files: c.files } : {}),
      expect: runTempCase('machine', c),
    })),
  };
}

function main() {
  const check = process.argv.includes('--check');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-rec-'));
  let docs;
  try {
    docs = [
      ['copy_scan_pure.json', buildCopyScanPureDoc()],
      ['scan_copy_trade_clusters_cli.json', buildScanFixtureDoc(tmpRoot)],
      ['build_sybil_clusters_cli.json', buildSybilFixtureDoc()],
      ['build_machine_wallets_roster_cli.json', buildMachineFixtureDoc()],
    ];
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  let bad = 0;
  const summary = [];
  for (const [name, doc] of docs) {
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    assertNoAbs(JSON.parse(text), name);
    const outPath = path.join(OUT_DIR, name);
    if (check) {
      const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
      if (cur !== text) {
        console.error(`MISMATCH ${name}`);
        bad++;
      } else {
        summary.push(`${name}(${doc.cases ? doc.cases.length + ' cases' : doc.ops.length + ' ops'})`);
      }
    } else {
      fs.writeFileSync(outPath, text, 'utf8');
      summary.push(`${name}(${doc.cases ? doc.cases.length + ' cases' : doc.ops.length + ' ops'})`);
    }
  }
  if (check) {
    if (bad) process.exit(1);
    console.log(`OK --check：${summary.join(' + ')} 字节一致`);
    return;
  }
  console.log(`wrote ${summary.join(' + ')}`);
}

main();
