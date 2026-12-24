#!/usr/bin/env node
'use strict';
/**
 * M6 W1+W2+W3+W4 richer-web JS oracle fixture recorder (zero DB / zero external network).
 *
 * Usage:
 *   node scripts/rust-parity/record-web-fixtures.cjs [--slice w1|w2|w3|w4|w5|w6|w7|w8|all]
 *   node scripts/rust-parity/record-web-fixtures.cjs --check [--slice all]
 *   node scripts/rust-parity/record-web-fixtures.cjs --w2-oracle
 *   node scripts/rust-parity/record-web-fixtures.cjs --w3-oracle
 *   node scripts/rust-parity/record-web-fixtures.cjs --w4-oracle
 *
 * Records `rust/fixtures/web/w1/*.json`, `rust/fixtures/web/w2/*.json`,
 * `rust/fixtures/web/w3/*.json` and `rust/fixtures/web/w4/*.json`
 * (schema `web-case/v1`; W2 `fake_db.errors` values may also be arrays for
 * per-call error sequences, and `fake_db.responses` overrides upsert results)
 * from the real JS baseline (`src/web-server.js` at commit 093732b3) served on
 * ephemeral 127.0.0.1:0 inside isolated child processes. Date/uuid/randomBytes
 * are frozen per case; Supabase is replaced by an in-memory PostgREST fake.
 * W1 cases that hit DB / external services in the baseline (U routes,
 * `/api/narrative/list`) are marked `not_recorded` with the DIV-M6-002/004
 * contract expected from Rust; no response is fabricated.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const net = require('net');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE = '093732b3';
const OUT_DIR = path.join(ROOT, 'rust/fixtures/web/w1');
const FIXED_CLOCK = 1798156800000;
const CHECK_MODE = process.argv.includes('--check');
let PENDING_DOCS = [];
const FAKE_DB_BOOT = {
  SUPABASE_URL: 'http://127.0.0.1:9',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_KEY: 'svc-key',
};
const NOT_FOUND_BODY = '{"success":false,"error":"Not found"}';
const EXCLUDED_HEADERS = new Set([
  'date', 'etag', 'x-powered-by', 'connection', 'keep-alive', 'last-modified',
]);

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function git(args) {
  const res = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function assertBaselineClean() {
  const paths = [
    'src/web-server.js', 'src/web/templates', 'src/web/static', 'src/web/services',
    'src/web/routes/strategy-library.routes.js',
    'src/trading-engine/entities', 'src/trading-engine/factories/ExperimentFactory.js',
    'src/market-analysis/point-type-router.js', 'src/market-analysis/sell-point-type-router.js',
    'src/market-analysis/module-registry.js',
    'src/trading-engine/core/sell-gate-layer.js', 'src/trading-engine/core/FactorBuilder.js',
    'src/strategies/ConditionEvaluator.js', 'src/strategies/StrategyEngine.js',
    'src/trading-engine/pre-check/PreBuyCheckService.js',
    'src/trading-engine/pre-check/GmgnRiskCheckService.js',
    'src/market-analysis/market-maker-types.js',
    'src/trading-engine/core/factor-sell-filter.js',
    'src/trading-engine/core/stall-sell-leg.js',
    'src/core/ave-api',
  ];
  const diff = git(['diff', '--name-only', BASELINE, '--', ...paths]).trim();
  if (diff) throw new Error(`baseline drift vs ${BASELINE}: ${diff}`);
  const status = git(['status', '--porcelain', '--', ...paths]).trim();
  if (status) throw new Error(`worktree dirty for baseline paths: ${status}`);
}

function listBaselineFiles(dir) {
  return git(['ls-tree', '-r', '--name-only', BASELINE, dir])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Child process: boot real JS server and execute requests
// ---------------------------------------------------------------------------
async function runChild() {
  const jobPath = process.argv[process.argv.indexOf('--job') + 1];
  const outPath = process.argv[process.argv.indexOf('--out') + 1];
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));

  const clearKeys = [
    'API_TOKEN', 'ALLOWED_ORIGINS', 'SUPABASE_URL', 'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_KEY', 'WEB_PORT', 'AVE_API_KEY', 'ENCRYPTION_KEY',
    'WEB_BASE_URL', 'LOG_LEVEL',
  ];
  for (const k of clearKeys) delete process.env[k];
  for (const [k, v] of Object.entries(job.bootEnv || {})) {
    if (v !== null && v !== undefined) process.env[k] = String(v);
  }

  let fixedMs = job.cases.length ? job.cases[0].clockMs : FIXED_CLOCK;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedMs);
      else super(...args);
    }
    static now() { return fixedMs; }
  }
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  global.Date = FakeDate;

  const WebServer = require(path.join(job.root, 'src/web-server.js'));
  const srv = new WebServer();
  const server = await new Promise((resolve, reject) => {
    const s = srv.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const port = server.address().port;

  const results = [];
  try {
    for (const c of job.cases) {
      fixedMs = c.clockMs;
      for (const k of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY']) {
        const v = c.env ? c.env[k] : undefined;
        if (v === null || v === undefined) delete process.env[k];
        else process.env[k] = String(v);
      }
      const pairStr = (c.queryPairs || [])
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
      const target = pairStr ? `${c.path}?${pairStr}` : c.path;
      const bodyBuf = c.bodyRepeat
        ? Buffer.alloc(c.bodyRepeat.length, c.bodyRepeat.byte.charCodeAt(0))
        : (c.bodyBase64
          ? Buffer.from(c.bodyBase64, 'base64')
          : (c.body === null || c.body === undefined ? null : Buffer.from(String(c.body), 'utf8')));
      const headers = Object.assign({ Host: '127.0.0.1' }, c.headers || {});
      if (bodyBuf && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-length') &&
          !Object.keys(headers).some((h) => h.toLowerCase() === 'transfer-encoding')) {
        headers['Content-Length'] = String(bodyBuf.length);
      }
      let resp;
      if (c.rawPath) {
        resp = await rawSocketRequest(port, c.method, c.path, headers, bodyBuf);
      } else {
        resp = await httpRequest(port, c.method, target, headers, bodyBuf);
      }
      const headersText = JSON.stringify(resp.headers);
      const bodyText = resp.body.length <= 4096 ? resp.body.toString('utf8') : null;
      results.push({
        id: c.id,
        status: resp.status,
        headers: JSON.parse(headersText),
        body_sha256: sha256(resp.body),
        body_length: resp.body.length,
        body_text: bodyText,
      });
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.writeFileSync(outPath, JSON.stringify(results));
  process.exit(0);
}

function httpRequest(port, method, target, headers, bodyBuf) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: target, headers: Object.assign({ Connection: 'close' }, headers) },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: normalizeHeaders(res.headers),
          body: Buffer.concat(chunks),
        }));
      }
    );
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function rawSocketRequest(port, method, target, headers, bodyBuf) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      let head = `${method} ${target} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(headers)) head += `${k}: ${v}\r\n`;
      head += 'Connection: close\r\n\r\n';
      sock.write(head);
      if (bodyBuf) sock.write(bodyBuf);
    });
    const chunks = [];
    sock.on('data', (d) => chunks.push(d));
    sock.on('end', () => {
      const all = Buffer.concat(chunks);
      const sep = all.indexOf('\r\n\r\n');
      if (sep < 0) return reject(new Error('malformed raw response'));
      const headLines = all.slice(0, sep).toString('utf8').split('\r\n');
      const status = parseInt(headLines[0].split(' ')[1], 10);
      const headerObj = {};
      for (const line of headLines.slice(1)) {
        const idx = line.indexOf(':');
        if (idx < 0) continue;
        const k = line.slice(0, idx).trim().toLowerCase();
        const v = line.slice(idx + 1).trim();
        if (k === 'set-cookie') {
          if (!headerObj[k]) headerObj[k] = [];
          headerObj[k].push(v);
        } else {
          headerObj[k] = v;
        }
      }
      resolve({ status, headers: headerObj, body: all.slice(sep + 4) });
    });
    sock.on('error', reject);
  });
}

function normalizeHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.slice() : String(v);
  }
  return out;
}

function runGroup(bootEnv, cases) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'richer-web-record-'));
  const jobPath = path.join(tmpDir, 'job.json');
  const outPath = path.join(tmpDir, 'out.json');
  fs.writeFileSync(jobPath, JSON.stringify({ root: ROOT, bootEnv, cases }));
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || tmpDir,
    TMPDIR: tmpDir,
    LANG: 'en_US.UTF-8',
  };
  for (const [k, v] of Object.entries(bootEnv)) {
    if (v !== null && v !== undefined) env[k] = String(v);
  }
  const res = spawnSync(process.execPath, [__filename, '--child', '--job', jobPath, '--out', outPath], {
    cwd: tmpDir,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  });
  if (res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`child failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const byId = {};
  for (const r of parsed) byId[r.id] = r;
  return byId;
}

// ---------------------------------------------------------------------------
// Case definitions
// ---------------------------------------------------------------------------
function makeEnv(groupEnv, overrides = {}) {
  const base = {
    API_TOKEN: null,
    ALLOWED_ORIGINS: null,
    SUPABASE_URL: FAKE_DB_BOOT.SUPABASE_URL,
    SUPABASE_ANON_KEY: FAKE_DB_BOOT.SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_KEY: FAKE_DB_BOOT.SUPABASE_SERVICE_KEY,
  };
  return Object.assign(base, groupEnv, overrides);
}

function makeCase(groupEnv, def) {
  const env = makeEnv(groupEnv, def.envOverrides || {});
  const c = {
    id: def.id,
    request: {
      method: def.method || 'GET',
      path: def.path,
      headers: def.headers || {},
      query: def.query || {},
      body: def.body === undefined ? null : def.body,
    },
    env,
    clock: { now_ms: def.nowMs || FIXED_CLOCK },
    fake_db: { state: def.fakeDbState || {}, errors: def.fakeDbErrors || {}, calls: [] },
  };
  if (def.bodyRepeat) c.request.body_repeat = def.bodyRepeat;
  if (def.bodyBase64) c.request.body_base64 = def.bodyBase64;
  const child = {
    id: def.id,
    clockMs: c.clock.now_ms,
    env,
    method: c.request.method,
    path: c.request.path,
    queryPairs: def.queryPairs || [],
    headers: def.headers || {},
    body: def.bodyRepeat || def.bodyBase64 ? null : c.request.body,
    bodyRepeat: def.bodyRepeat || null,
    bodyBase64: def.bodyBase64 || null,
    rawPath: !!def.rawPath,
  };
  return { case: c, child, def };
}

function queryPairsFrom(def) {
  const pairs = [];
  for (const [k, v] of Object.entries(def.query || {})) {
    if (Array.isArray(v)) for (const item of v) pairs.push([k, String(item)]);
    else pairs.push([k, String(v)]);
  }
  return pairs;
}

function filterHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (EXCLUDED_HEADERS.has(k.toLowerCase())) continue;
    out[k.toLowerCase()] = v;
  }
  return out;
}

function buildExpectFromChild(childRes, def) {
  const expect = {
    status: childRes.status,
    headers_subset: filterHeaders(childRes.headers),
  };
  const ct = String(childRes.headers['content-type'] || '');
  if (ct.includes('application/json')) {
    try {
      expect.json = JSON.parse(childRes.body_text);
    } catch (e) {
      // non-JSON despite content-type (not expected in W1)
    }
  }
  if (def.absentKeys && def.absentKeys.length) {
    expect.json_absent_keys = def.absentKeys;
    if (expect.json) {
      for (const k of def.absentKeys) delete expect.json[k];
    }
  }
  const ctLower = ct.toLowerCase();
  const isText = ctLower === ''
    || ctLower.includes('text/')
    || ctLower.includes('json')
    || ctLower.includes('javascript')
    || ctLower.includes('xml');
  if (isText && childRes.body_text !== null && childRes.body_text !== undefined) {
    expect.raw_body = childRes.body_text;
  }
  expect.body_sha256 = childRes.body_sha256;
  expect.body_length = childRes.body_length;
  expect.db_calls = [];
  return expect;
}

function buildNotRecordedCase(def) {
  const body = NOT_FOUND_BODY;
  return {
    status: 404,
    headers_subset: {
      'content-type': 'application/json; charset=utf-8',
      vary: 'Origin',
      'access-control-allow-credentials': 'true',
      'content-length': String(body.length),
    },
    json: { success: false, error: 'Not found' },
    raw_body: body,
    body_sha256: sha256(Buffer.from(body)),
    body_length: body.length,
    db_calls: [],
  };
}

function writeFixture(file, id, description, cases) {
  const doc = { schema: 'web-case/v1', id, slice: 'w1', description, cases };
  PENDING_DOCS.push({ file, content: JSON.stringify(doc, null, 2) + '\n' });
  return cases.length;
}

// ---------------------------------------------------------------------------
// Parent orchestration
// ---------------------------------------------------------------------------
function record() {
  assertBaselineClean();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  PENDING_DOCS = [];

  const staticFiles = listBaselineFiles('src/web/static').map((p) => p.replace('src/web/static/', ''));
  const templateFiles = listBaselineFiles('src/web/templates').map((p) => p.replace('src/web/templates/', ''));
  if (staticFiles.length !== 43) throw new Error(`expected 43 static files, got ${staticFiles.length}`);
  if (templateFiles.length !== 32) throw new Error(`expected 32 templates, got ${templateFiles.length}`);

  const groupDefault = {};
  const groupAuth = { API_TOKEN: 'T' };
  const groupCors = { ALLOWED_ORIGINS: 'http://localhost:3000,http://allowed.test' };

  const pageMap = [
    ['/experiments', 'experiments.html', 'W2'],
    ['/create-experiment', 'create_experiment.html', 'W2'],
    ['/wallets', 'wallets.html', 'W5'],
    ['/wallet-analysis', 'wallet_analysis.html', 'W8'],
    ['/wallet-ave-query', 'wallet_ave_query.html', 'W8'],
    ['/token-holders', 'token-holders.html', 'W5'],
    ['/platform-tokens', 'platform_tokens.html', 'W8'],
    ['/experiment/abc/signal-stats', 'experiment_signal_stats.html', 'W2'],
    ['/experiment/abc/signals', 'experiment_signals.html', 'W2'],
    ['/experiment/abc/trades', 'experiment_trades.html', 'W2'],
    ['/experiment/abc/tokens', 'experiment_tokens.html', 'W2'],
    ['/experiment/abc/token-returns', 'experiment_token_returns.html', 'W2'],
    ['/experiment/abc/position-analysis', 'experiment_position_analysis.html', 'W2'],
    ['/experiment/abc/cheat-analysis', 'experiment_cheat_analysis.html', 'W2'],
    ['/experiment/abc/hourly-stats', 'experiment_hourly_stats.html', 'W7'],
    ['/token-detail', 'token_detail.html', 'U'],
    ['/token-ticks', 'token_ticks.html', 'W6'],
    ['/trader/0xabc', 'trader_detail.html', 'W6'],
    ['/monitor', 'monitor.html', 'W7'],
    ['/model-metrics', 'model_metrics.html', 'W7'],
    ['/strategy-library', 'strategy-library.html', 'W3'],
    ['/case-collections', 'case-collections.html', 'W4'],
    ['/executors', 'executors.html', 'W5'],
    ['/api-status', 'api-status.html', 'W7'],
    ['/experiment/abc/manual', 'experiment_manual.html', 'W5'],
    ['/experiment/abc', 'experiment_detail.html', 'W2'],
    ['/ave-tx-test', 'ave-tx-test.html', 'W8'],
  ];
  const xPages = [
    ['/experiment/abc/narrative', 'experiment_narrative.html'],
    ['/narrative-analyzer', 'narrative-analyzer.html'],
    ['/narrative-tasks', 'narrative_tasks.html'],
    ['/news-monitor', 'news-monitor.html'],
    ['/news-accounts', 'news-accounts.html'],
  ];

  // ---- group default cases ----
  const defsDefault = [];
  const addDef = (target, def) => {
    target.push(Object.assign({}, def, {
      queryPairs: def.queryPairs || queryPairsFrom(def),
    }));
  };

  addDef(defsDefault, { id: 'w1-root-redirect', fixture: 'health_api', path: '/' });
  addDef(defsDefault, { id: 'w1-root-redirect-html', fixture: 'health_api', path: '/', headers: { accept: 'text/html,application/xhtml+xml' } });
  addDef(defsDefault, { id: 'w1-root-redirect-json-empty', fixture: 'health_api', path: '/', headers: { accept: 'application/json' } });
  addDef(defsDefault, { id: 'w1-health-200', fixture: 'health_api', path: '/health' });
  addDef(defsDefault, { id: 'w1-health-200-second-clock', fixture: 'health_api', path: '/health', nowMs: 1700000000123 });
  addDef(defsDefault, { id: 'w1-api-index', fixture: 'health_api', path: '/api' });
  addDef(defsDefault, { id: 'w1-api-index-trailing-slash', fixture: 'health_api', path: '/api/' });
  addDef(defsDefault, { id: 'w1-supabase-config-present', fixture: 'health_api', path: '/api/supabase-config' });
  addDef(defsDefault, {
    id: 'w1-supabase-config-missing-env', fixture: 'health_api', path: '/api/supabase-config',
    envOverrides: { SUPABASE_URL: null, SUPABASE_ANON_KEY: null, SUPABASE_SERVICE_KEY: null },
    absentKeys: ['supabaseUrl', 'supabaseAnonKey'],
  });
  addDef(defsDefault, {
    id: 'w1-supabase-config-url-only', fixture: 'health_api', path: '/api/supabase-config',
    envOverrides: { SUPABASE_ANON_KEY: null },
    absentKeys: ['supabaseAnonKey'],
  });
  addDef(defsDefault, {
    id: 'w1-supabase-config-anon-only', fixture: 'health_api', path: '/api/supabase-config',
    envOverrides: { SUPABASE_URL: null },
    absentKeys: ['supabaseUrl'],
  });
  addDef(defsDefault, {
    id: 'w1-injection-clock-and-fake-db', fixture: 'injection', path: '/health', nowMs: 1700000000123,
    fakeDbState: { experiments: [{ id: 'x', experiment_name: 'row' }] },
    fakeDbErrors: { 'experiments.select': { message: 'boom', code: 'XX000', details: 'd' } },
  });

  // not-found + D/U/X fallthrough cases
  addDef(defsDefault, { id: 'w1-not-found-unknown-path', fixture: 'not_found', path: '/nope' });
  addDef(defsDefault, { id: 'w1-not-found-unknown-api', fixture: 'not_found', path: '/api/unknown' });
  addDef(defsDefault, { id: 'w1-not-found-wrong-method', fixture: 'not_found', method: 'POST', path: '/health' });
  addDef(defsDefault, { id: 'w1-not-found-double-slash', fixture: 'not_found', path: '/health//' });
  addDef(defsDefault, { id: 'w1-not-found-narrative-api', fixture: 'not_found', path: '/api/narrative/nonexistent' });
  addDef(defsDefault, {
    id: 'w1-div-d-route-metrics', fixture: 'not_found', path: '/api/experiment/abc/metrics',
    divergence: 'DIV-M6-004', expectedStatusOverride: 404,
  });
  const unrecordedU = [
    ['w1-div-u-backfill-material-id', 'POST', '/api/experiment/abc/backfill-material-id'],
    ['w1-div-u-narrative-rounds', 'GET', '/api/experiment/abc/narrative-rounds'],
    ['w1-div-u-narrative-get', 'GET', '/api/experiment/abc/narrative'],
    ['w1-div-u-narrative-post', 'POST', '/api/experiment/abc/narrative'],
    ['w1-div-u-token-twitter', 'GET', '/api/experiment/abc/tokens/0xabc/twitter'],
    ['w1-div-x-narrative-list', 'GET', '/api/narrative/list'],
  ];
  for (const [id, method, p] of unrecordedU) {
    defsDefault.push({
      id, fixture: 'not_found', notRecorded: true, divergence: 'DIV-M6-002',
      method, path: p, headers: {}, query: {}, body: null, queryPairs: [],
      envOverrides: {}, absentKeys: null,
    });
  }

  // body errors
  const jsonHeaders = { 'content-type': 'application/json' };
  addDef(defsDefault, { id: 'w1-body-json-invalid', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body: '{bad' });
  addDef(defsDefault, { id: 'w1-body-json-invalid-trailing-comma', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body: '{"a":1,}' });
  addDef(defsDefault, { id: 'w1-body-json-strict-string', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body: '"abc"' });
  addDef(defsDefault, { id: 'w1-body-json-strict-number', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body: '123' });
  addDef(defsDefault, { id: 'w1-body-json-strict-null', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body: 'null' });
  addDef(defsDefault, { id: 'w1-body-json-valid', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body: '{"a":1}' });
  addDef(defsDefault, { id: 'w1-body-json-empty', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body: '' });
  addDef(defsDefault, { id: 'w1-body-json-whitespace', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body: '   ' });
  addDef(defsDefault, {
    id: 'w1-body-json-unsupported-charset', fixture: 'body_errors', method: 'POST', path: '/api/nope',
    headers: { 'content-type': 'application/json; charset=latin1' }, body: '{"a":1}',
  });
  addDef(defsDefault, {
    id: 'w1-body-urlencoded-nested', fixture: 'body_errors', method: 'POST', path: '/api/nope',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'a[b]=1&a[c]=2&list[]=x&list[]=y&x=1&x=2',
  });
  addDef(defsDefault, { id: 'w1-body-text-plain', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': 'text/plain' }, body: 'hello' });
  addDef(defsDefault, { id: 'w1-body-no-content-type', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: {}, body: 'hello' });
  addDef(defsDefault, {
    id: 'w1-body-too-large-50mb', fixture: 'body_errors', method: 'POST', path: '/api/nope',
    headers: jsonHeaders, bodyRepeat: { byte: 'a', length: 50 * 1024 * 1024 + 1 },
  });

  // R2-B4a/b/c: gzip/deflate bad headers, truncations, trailing zeros, empty CE
  const jsonOneR2 = Buffer.from('{"a":1}');
  function crc32(buf) {
    let c = 0xffffffff;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  }
  const gzOne = zlib.gzipSync(jsonOneR2);
  const dfOne = zlib.deflateSync(jsonOneR2);
  function gzWithHeader(cm, flg, payloadBuf) {
    const base = zlib.gzipSync(payloadBuf || jsonOneR2);
    const head = Buffer.from(base.slice(0, 10));
    head[2] = cm;
    head[3] = flg;
    return Buffer.concat([head, base.slice(10)]);
  }
  for (const [id, cm] of [['w1-body-json-gzip-cm9', 9], ['w1-body-json-gzip-cm0', 0]]) {
    addDef(defsDefault, { id, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: gzWithHeader(cm, 0).toString('base64') });
  }
  for (const [id, flg] of [['w1-body-json-gzip-flg-reserved-20', 0x20], ['w1-body-json-gzip-flg-reserved-80', 0x80], ['w1-body-json-gzip-flg-reserved-ff', 0xff]]) {
    addDef(defsDefault, { id, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: gzWithHeader(8, flg).toString('base64') });
  }
  function gzFhcrc(good) {
    const base = zlib.gzipSync(jsonOneR2);
    const head = Buffer.from(base.slice(0, 10));
    head[3] = 0x02;
    const crc = crc32(head) & 0xffff;
    const crcBytes = Buffer.from([crc & 0xff, (crc >> 8) & 0xff]);
    if (!good) crcBytes[0] ^= 1;
    return Buffer.concat([head, crcBytes, base.slice(10)]);
  }
  const fhcrcGood = gzFhcrc(true);
  addDef(defsDefault, { id: 'w1-body-json-gzip-fhcrc-valid', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: fhcrcGood.toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-fhcrc-bad', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: gzFhcrc(false).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-fhcrc-truncated', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: fhcrcGood.slice(0, 11).toString('base64') });
  function zlibHead(cinfo, cm, fdict) {
    const cmf = ((cinfo & 0xf) << 4) | (cm & 0xf);
    for (let flg = 0; flg < 256; flg++) {
      if (((cmf << 8) | flg) % 31 === 0 && (!!(flg & 0x20) === !!fdict)) return Buffer.from([cmf, flg]);
    }
    return Buffer.from([cmf, 0]);
  }
  function dfWithHeader(cinfo, cm, fdict) {
    return Buffer.concat([zlibHead(cinfo, cm, fdict), dfOne.slice(2)]);
  }
  const deflateHeaderCases = [
    ['w1-body-json-deflate-cm9', 7, 9, false],
    ['w1-body-json-deflate-cinfo8', 8, 8, false],
    ['w1-body-json-deflate-fdict', 7, 8, true],
    ['w1-body-json-deflate-fdict-cm9', 7, 9, true],
    ['w1-body-json-deflate-fdict-cinfo8', 8, 8, true],
  ];
  for (const [id, cinfo, cm, fdict] of deflateHeaderCases) {
    addDef(defsDefault, { id, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'deflate' }, jsonHeaders), bodyBase64: dfWithHeader(cinfo, cm, fdict).toString('base64') });
  }
  const dfBadFcheck = Buffer.from(dfOne); dfBadFcheck[1] ^= 1;
  addDef(defsDefault, { id: 'w1-body-json-deflate-bad-fcheck', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'deflate' }, jsonHeaders), bodyBase64: dfBadFcheck.toString('base64') });
  for (const cut of [9, 10, 11, 12, 13, 14, 15, 16]) {
    addDef(defsDefault, { id: `w1-body-json-gzip-trunc-cut-${cut}`, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: gzOne.slice(0, -cut).toString('base64') });
  }
  for (const cut of [5, 6, 7, 8, 9, 10, 11, 12]) {
    addDef(defsDefault, { id: `w1-body-json-deflate-trunc-cut-${cut}`, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'deflate' }, jsonHeaders), bodyBase64: dfOne.slice(0, -cut).toString('base64') });
  }
  const gzA = zlib.gzipSync(Buffer.from('{"a":'));
  const gzB = zlib.gzipSync(Buffer.from('1}'));
  addDef(defsDefault, { id: 'w1-body-json-gzip-second-member-trunc', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: Buffer.concat([gzA, gzB.slice(0, -12)]).toString('base64') });
  for (const n of [1, 4, 16, 64]) {
    addDef(defsDefault, { id: `w1-body-json-gzip-trailing-zeros-${n}`, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: Buffer.concat([gzOne, Buffer.alloc(n)]).toString('base64') });
  }
  addDef(defsDefault, { id: 'w1-body-json-gzip-zeros-then-gzip', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: Buffer.concat([gzOne, Buffer.alloc(4), gzOne]).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-then-gzip-zeros', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: Buffer.concat([gzOne, gzOne, Buffer.alloc(4)]).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-zeros-then-garbage', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: Buffer.concat([gzOne, Buffer.alloc(4), Buffer.from('xxxx')]).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-deflate-trailing-data', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'deflate' }, jsonHeaders), bodyBase64: Buffer.concat([dfOne, Buffer.from('xxxx')]).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-encoding-empty', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': '' }, jsonHeaders), body: '{"a":1}' });
  addDef(defsDefault, { id: 'w1-body-json-encoding-whitespace', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': '   ' }, jsonHeaders), body: '{"a":1}' });

  // B2: V8 SyntaxError context / boundary cases
  const jsonTokenCases = [
    ['w1-body-json-token-short', '{"a":1,"b":x}'],
    ['w1-body-json-strict-long', '1234567890x'],
    ['w1-body-json-token-bracket', '{"a":1,"b":]}'],
    ['w1-body-json-token-prop', '{"abcdef":1,"g":}'],
    ['w1-body-json-token-context-start', '[x, "123456789012345678901234567890"]'],
    ['w1-body-json-token-context-trunc', '{"a":1,"b":x}xxxxxxxxx'],
    ['w1-body-json-token-context-mid', '{"a":1,"b":2,"c":x,"d":3}'],
    ['w1-body-json-token-context-mid2', '{"a":1,"b":x,"c":1,"d":2,"e":3,"f":4}'],
    ['w1-body-json-token-context-longstr', '{"a":"' + 'x'.repeat(30) + '","b":x}'],
    ['w1-body-json-token-context-p10', '[' + ' '.repeat(9) + 'x' + '0'.repeat(9) + ']'],
    ['w1-body-json-trailing', '{"a":1}x'],
    ['w1-body-json-eof-object', '{"a":'],
    ['w1-body-json-number-exponent', '{"a":1e}'],
    ['w1-body-json-string-control', '{"a":"x\ty"}'],
    ['w1-body-json-bad-escape', '{"a":"\\q"}'],
    ['w1-body-json-bad-unicode', '{"a":"\\u12"}'],
    ['w1-body-json-unterminated-string', '{"a":"abc'],
  ];
  for (const [id, body] of jsonTokenCases) {
    addDef(defsDefault, { id, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body });
  }

  // B3: +json media types skipped, UTF-8 BOM stripped, parameterLimit
  for (const [id, ct] of [
    ['w1-body-json-vendor-plus-json', 'application/vnd.api+json'],
    ['w1-body-json-patch-plus-json', 'application/json-patch+json'],
    ['w1-body-json-merge-patch-plus-json', 'application/merge-patch+json'],
  ]) {
    addDef(defsDefault, { id, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': ct }, body: '{bad' });
  }
  const bomEmpty = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('{}')]).toString('base64');
  const bomBad = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('{bad')]).toString('base64');
  addDef(defsDefault, { id: 'w1-body-json-utf8-bom', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, bodyBase64: bomEmpty });
  addDef(defsDefault, { id: 'w1-body-json-utf8-bom-bad', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, bodyBase64: bomBad });
  addDef(defsDefault, {
    id: 'w1-body-json-utf8-bom-charset', fixture: 'body_errors', method: 'POST', path: '/api/nope',
    headers: { 'content-type': 'application/json; charset=utf-8' }, bodyBase64: bomEmpty,
  });
  const form1000 = Array.from({ length: 1000 }, (_, i) => `k${i}=1`).join('&');
  const form1001 = Array.from({ length: 1001 }, (_, i) => `k${i}=1`).join('&');
  addDef(defsDefault, { id: 'w1-body-urlencoded-params-1000', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form1000 });
  addDef(defsDefault, { id: 'w1-body-urlencoded-params-1001', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form1001 });
  addDef(defsDefault, { id: 'w1-body-urlencoded-params-1000-trailing-amp', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form1000 + '&' });
  addDef(defsDefault, {
    id: 'w1-body-urlencoded-latin1', fixture: 'body_errors', method: 'POST', path: '/api/nope',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=iso-8859-1' },
    bodyBase64: Buffer.from([0x61, 0x3D, 0xE9]).toString('base64'),
  });
  addDef(defsDefault, {
    id: 'w1-body-urlencoded-utf16-charset', fixture: 'body_errors', method: 'POST', path: '/api/nope',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-16le' },
    bodyBase64: Buffer.from('a=1', 'utf16le').toString('base64'),
  });

  // B4: Content-Encoding gzip/deflate, UTF-16 charsets, extreme JSON numbers
  const jsonOne = Buffer.from('{"a":1}');
  addDef(defsDefault, { id: 'w1-body-json-gzip', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: zlib.gzipSync(jsonOne).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-deflate', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'deflate' }, jsonHeaders), bodyBase64: zlib.deflateSync(jsonOne).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-deflate-raw', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'deflate' }, jsonHeaders), bodyBase64: zlib.deflateRawSync(jsonOne).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-bad', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), body: 'notgzip' });
  addDef(defsDefault, { id: 'w1-body-json-encoding-unknown', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'compress' }, jsonHeaders), body: '{"a":1}' });
  addDef(defsDefault, { id: 'w1-body-json-encoding-identity', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'identity' }, jsonHeaders), body: '{"a":1}' });
  addDef(defsDefault, { id: 'w1-body-json-encoding-upper', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'GZIP' }, jsonHeaders), bodyBase64: zlib.gzipSync(jsonOne).toString('base64') });
  const dynJson = Buffer.from(JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ i, s: 'abcdefghij'.repeat(5) })) }));
  addDef(defsDefault, { id: 'w1-body-json-gzip-dynamic', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: zlib.gzipSync(dynJson).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-stored', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: zlib.gzipSync(jsonOne, { level: 0 }).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-deflate-stored', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'deflate' }, jsonHeaders), bodyBase64: zlib.deflateSync(jsonOne, { level: 0 }).toString('base64') });
  const gzMulti = Buffer.concat([zlib.gzipSync(Buffer.from('{"a":')), zlib.gzipSync(Buffer.from('1}'))]);
  addDef(defsDefault, { id: 'w1-body-json-gzip-multi-member', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: gzMulti.toString('base64') });
  const gzBase = zlib.gzipSync(jsonOne);
  const gzTrunc = gzBase.slice(0, -1);
  const gzCrc = Buffer.from(gzBase); gzCrc[gzCrc.length - 5] ^= 1;
  const gzIsize = Buffer.from(gzBase); gzIsize[gzIsize.length - 1] ^= 1;
  const dfBase = zlib.deflateSync(jsonOne);
  const dfAdler = Buffer.from(dfBase); dfAdler[dfAdler.length - 1] ^= 1;
  addDef(defsDefault, { id: 'w1-body-json-gzip-truncated', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: gzTrunc.toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-crc-bad', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: gzCrc.toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-isize-bad', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: gzIsize.toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-gzip-trailing-garbage', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'gzip' }, jsonHeaders), bodyBase64: Buffer.concat([gzBase, Buffer.from('xxxx')]).toString('base64') });
  addDef(defsDefault, { id: 'w1-body-json-deflate-adler-bad', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: Object.assign({ 'content-encoding': 'deflate' }, jsonHeaders), bodyBase64: dfAdler.toString('base64') });
  const utf16leBom = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('{"a":1}', 'utf16le')]).toString('base64');
  const utf16leNoBom = Buffer.from('{"a":1}', 'utf16le').toString('base64');
  const utf16beBom = Buffer.concat([Buffer.from([0xFE, 0xFF]), Buffer.from('{"a":1}', 'utf16le').swap16()]).toString('base64');
  addDef(defsDefault, { id: 'w1-body-json-utf16le-bom', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': 'application/json; charset=utf-16le' }, bodyBase64: utf16leBom });
  addDef(defsDefault, { id: 'w1-body-json-utf16le-nobom', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': 'application/json; charset=utf-16le' }, bodyBase64: utf16leNoBom });
  addDef(defsDefault, { id: 'w1-body-json-utf16be-bom', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': 'application/json; charset=utf-16be' }, bodyBase64: utf16beBom });
  addDef(defsDefault, { id: 'w1-body-json-utf16-bom', fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: { 'content-type': 'application/json; charset=utf-16' }, bodyBase64: utf16leBom });
  const extremeNumbers = [
    ['w1-body-json-1e400', '{"a":1e400}'],
    ['w1-body-json-neg-1e400', '{"a":-1e400}'],
    ['w1-body-json-1e309', '{"a":1e309}'],
    ['w1-body-json-1e308', '{"a":1e308}'],
    ['w1-body-json-1e-neg400', '{"a":1e-400}'],
    ['w1-body-json-neg-1e-neg400', '{"a":-1e-400}'],
    ['w1-body-json-bigint400', '{"a":1' + '0'.repeat(400) + '}'],
    ['w1-body-json-array-1e400', '[1e400]'],
  ];
  for (const [id, body] of extremeNumbers) {
    addDef(defsDefault, { id, fixture: 'body_errors', method: 'POST', path: '/api/nope', headers: jsonHeaders, body });
  }

  // static files (all 43 baseline assets + special cases)
  for (const rel of staticFiles) {
    addDef(defsDefault, {
      id: `w1-static-file-${rel.replace(/[^a-zA-Z0-9]+/g, '-')}`,
      fixture: 'static_headers', path: `/static/${rel}`, staticRel: rel,
    });
  }
  const staticSpecial = [
    ['w1-static-missing', '/static/missing.js', {}],
    ['w1-static-traversal-raw', '/static/../web-server.js', { rawPath: true }],
    ['w1-static-traversal-encoded', '/static/%2e%2e/web-server.js', { rawPath: true }],
    ['w1-static-traversal-encoded-slash', '/static/..%2fweb-server.js', { rawPath: true }],
    ['w1-static-inner-traversal', '/static/js/../js/simple-init.js', { rawPath: true }],
    ['w1-static-double-slash', '/static//js/simple-init.js', { rawPath: true }],
    ['w1-static-dir-root', '/static', {}],
    ['w1-static-dir-sub', '/static/js', {}],
    ['w1-static-dir-sub-query', '/static/js?x=1', {}],
    ['w1-static-dir-root-query', '/static?x=1', {}],
    ['w1-static-trailing-slash-404', '/static/js/simple-init.js/', {}],
    ['w1-static-dot-segment-dir', '/static/js/..', { rawPath: true }],
    ['w1-static-dot-dir', '/static/.', { rawPath: true }],
    ['w1-static-dir-double-slash', '/static//js', { rawPath: true }],
    ['w1-static-range-unsatisfiable', '/static/css/style.css', { headers: { range: 'bytes=999999-' } }],
    ['w1-static-range-reverse', '/static/css/style.css', { headers: { range: 'bytes=10-5' } }],
    ['w1-static-range-invalid', '/static/css/style.css', { headers: { range: 'bytes=abc' } }],
    ['w1-static-range-empty', '/static/css/style.css', { headers: { range: 'bytes=' } }],
    ['w1-static-range-suffix-too-large', '/static/css/style.css', { headers: { range: 'bytes=-999999' } }],
    ['w1-static-range-start-at-eof', '/static/css/style.css', { headers: { range: 'bytes=15502-' } }],
    ['w1-static-range-suffix-zero', '/static/css/style.css', { headers: { range: 'bytes=-0' } }],
    ['w1-static-range-multi-adjacent', '/static/css/style.css', { headers: { range: 'bytes=0-1,2-3,4-5' } }],
    ['w1-static-range-multi-nonadjacent', '/static/css/style.css', { headers: { range: 'bytes=0-1,3-4' } }],
    ['w1-static-range-multi-one-valid', '/static/css/style.css', { headers: { range: 'bytes=0-1,999999-' } }],
    ['w1-static-range-js-error', '/static/js/simple-init.js', { headers: { range: 'bytes=999999-' } }],
    ['w1-static-range-ignore-unit', '/static/css/style.css', { headers: { range: 'items=0-1' } }],
    ['w1-static-range-spaces', '/static/css/style.css', { headers: { range: 'bytes= 0-1' } }],
    ['w1-static-range-if-range-stale', '/static/css/style.css', { headers: { range: 'bytes=0-1', 'if-range': 'Wed, 21 Oct 2015 07:28:00 GMT' } }],
    ['w1-static-range-suffix', '/static/css/style.css', { headers: { range: 'bytes=-5' } }],
    ['w1-static-range-if-range-empty', '/static/css/style.css', { headers: { range: 'bytes=0-1', 'if-range': '' } }],
    ['w1-static-range-if-range-whitespace', '/static/css/style.css', { headers: { range: 'bytes=0-1', 'if-range': '   ' } }],
    ['w1-static-range-png-unsat', '/static/bsc-logo.png', { headers: { range: 'bytes=999999999-' } }],
    ['w1-static-range-png-valid', '/static/bsc-logo.png', { headers: { range: 'bytes=0-9' } }],
    ['w1-static-inm-star-ims-past', '/static/css/style.css', { headers: { 'if-none-match': '*', 'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT' } }],
    ['w1-static-inm-star-ims-future', '/static/css/style.css', { headers: { 'if-none-match': '*', 'if-modified-since': 'Wed, 21 Oct 2099 07:28:00 GMT' } }],
    ['w1-static-inm-star-ims-range', '/static/css/style.css', { headers: { 'if-none-match': '*', 'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT', range: 'bytes=0-1' } }],
    ['w1-static-inm-bad-ims-future', '/static/css/style.css', { headers: { 'if-none-match': 'W/"nope"', 'if-modified-since': 'Wed, 21 Oct 2099 07:28:00 GMT' } }],
    ['w1-static-if-match-star', '/static/css/style.css', { headers: { 'if-match': '*' } }],
    ['w1-static-if-match-bad', '/static/css/style.css', { headers: { 'if-match': 'W/"nope"' } }],
    ['w1-static-if-match-empty', '/static/css/style.css', { headers: { 'if-match': '' } }],
    ['w1-static-if-match-whitespace', '/static/css/style.css', { headers: { 'if-match': '   ' } }],
    ['w1-static-if-match-star-range', '/static/css/style.css', { headers: { 'if-match': '*', range: 'bytes=0-1' } }],
    ['w1-static-if-unmodified-past', '/static/css/style.css', { headers: { 'if-unmodified-since': 'Wed, 21 Oct 2015 07:28:00 GMT' } }],
    ['w1-static-if-unmodified-future', '/static/css/style.css', { headers: { 'if-unmodified-since': 'Wed, 21 Oct 2099 07:28:00 GMT' } }],
    ['w1-static-if-unmodified-garbage', '/static/css/style.css', { headers: { 'if-unmodified-since': 'garbage' } }],
    ['w1-static-if-unmodified-empty', '/static/css/style.css', { headers: { 'if-unmodified-since': '' } }],
    ['w1-static-range-open-end', '/static/css/style.css', { headers: { range: 'bytes=0-' } }],
    ['w1-static-dir-slash-404', '/static/', {}],
    ['w1-static-case-insensitive-mount', '/STATIC/js/simple-init.js', {}],
    ['w1-static-head', '/static/js/simple-init.js', { method: 'HEAD' }],
    ['w1-static-if-none-match-star', '/static/js/simple-init.js', { headers: { 'if-none-match': '*' } }],
    ['w1-static-range', '/static/css/style.css', { headers: { range: 'bytes=0-9' } }],
  ];
  for (const [id, p, opts] of staticSpecial) {
    addDef(defsDefault, Object.assign({ id, fixture: 'static_headers', path: p }, opts));
  }

  // pages (27 active/U + 5 X)
  for (const [p, template, slice] of pageMap) {
    addDef(defsDefault, { id: `w1-page-${template.replace(/\.html$/, '')}`, fixture: 'pages', path: p, template, slice });
  }
  for (const [p, template] of xPages) {
    addDef(defsDefault, { id: `w1-page-x-${template.replace(/\.html$/, '')}`, fixture: 'pages', path: p, template, xPage: true });
  }
  const pageExtraCases = [
    { id: 'w1-page-experiments-range-0-9', path: '/experiments', headers: { range: 'bytes=0-9' } },
    { id: 'w1-page-experiments-head-range-0-9', method: 'HEAD', path: '/experiments', headers: { range: 'bytes=0-9' } },
    { id: 'w1-page-trader-range-0-4', path: '/trader/0xabc', headers: { range: 'bytes=0-4' } },
    { id: 'w1-page-token-detail-head-range-0-19', method: 'HEAD', path: '/token-detail', headers: { range: 'bytes=0-19' } },
    { id: 'w1-page-experiments-range-unsat', path: '/experiments', headers: { range: 'bytes=999999-' } },
    { id: 'w1-page-experiments-range-invalid', path: '/experiments', headers: { range: 'bytes=abc' } },
    { id: 'w1-page-experiments-range-reverse', path: '/experiments', headers: { range: 'bytes=10-5' } },
    { id: 'w1-page-experiments-range-suffix', path: '/experiments', headers: { range: 'bytes=-5' } },
    { id: 'w1-page-experiments-range-multi-nonadj', path: '/experiments', headers: { range: 'bytes=0-1,3-4' } },
    { id: 'w1-page-experiments-range-multi-adj', path: '/experiments', headers: { range: 'bytes=0-1,2-3,4-5' } },
    { id: 'w1-page-experiments-inm-star', path: '/experiments', headers: { 'if-none-match': '*' } },
    { id: 'w1-page-experiments-inm-star-head', method: 'HEAD', path: '/experiments', headers: { 'if-none-match': '*' } },
    { id: 'w1-page-experiments-ims-future', path: '/experiments', headers: { 'if-modified-since': 'Wed, 21 Oct 2099 07:28:00 GMT' } },
    { id: 'w1-page-experiments-ims-past', path: '/experiments', headers: { 'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT' } },
    { id: 'w1-page-experiments-ims-future-range', path: '/experiments', headers: { 'if-modified-since': 'Wed, 21 Oct 2099 07:28:00 GMT', range: 'bytes=0-9' } },
    { id: 'w1-page-experiments-inm-star-range', path: '/experiments', headers: { 'if-none-match': '*', range: 'bytes=0-9' } },
    { id: 'w1-page-experiments-if-range-future', path: '/experiments', headers: { range: 'bytes=0-9', 'if-range': 'Wed, 21 Oct 2099 07:28:00 GMT' } },
    { id: 'w1-page-experiments-if-range-past', path: '/experiments', headers: { range: 'bytes=0-9', 'if-range': 'Wed, 21 Oct 2015 07:28:00 GMT' } },
    { id: 'w1-page-experiments-if-range-empty', path: '/experiments', headers: { range: 'bytes=0-9', 'if-range': '' } },
    { id: 'w1-page-experiments-if-range-garbage', path: '/experiments', headers: { range: 'bytes=0-9', 'if-range': 'garbage' } },
    { id: 'w1-page-experiments-if-match-star', path: '/experiments', headers: { 'if-match': '*' } },
    { id: 'w1-page-experiments-if-match-bad', path: '/experiments', headers: { 'if-match': 'W/"nope"' } },
    { id: 'w1-page-experiments-if-unmodified-past', path: '/experiments', headers: { 'if-unmodified-since': 'Wed, 21 Oct 2015 07:28:00 GMT' } },
    { id: 'w1-page-experiments-if-unmodified-future', path: '/experiments', headers: { 'if-unmodified-since': 'Wed, 21 Oct 2099 07:28:00 GMT' } },
    { id: 'w1-page-token-detail-inm-star', path: '/token-detail', headers: { 'if-none-match': '*' } },
    { id: 'w1-page-experiments-inm-star-ims-past', path: '/experiments', headers: { 'if-none-match': '*', 'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT' } },
    { id: 'w1-page-experiments-inm-star-ims-future', path: '/experiments', headers: { 'if-none-match': '*', 'if-modified-since': 'Wed, 21 Oct 2099 07:28:00 GMT' } },
    { id: 'w1-page-experiments-inm-bad-ims-future', path: '/experiments', headers: { 'if-none-match': 'W/"nope"', 'if-modified-since': 'Wed, 21 Oct 2099 07:28:00 GMT' } },
    { id: 'w1-page-experiments-inm-star-ims-range', path: '/experiments', headers: { 'if-none-match': '*', 'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT', range: 'bytes=0-9' } },
  ];
  for (const def of pageExtraCases) {
    addDef(defsDefault, Object.assign({ fixture: 'pages' }, def));
  }

  // ---- group auth cases ----
  const defsAuth = [];
  const addAuth = (def) => addDef(defsAuth, def);
  addAuth({ id: 'w1-auth-api-401-json', fixture: 'auth', path: '/api/x' });
  addAuth({ id: 'w1-auth-api-root-401-text', fixture: 'auth', path: '/api' });
  addAuth({ id: 'w1-auth-api-slash-401-json', fixture: 'auth', path: '/api/' });
  addAuth({ id: 'w1-auth-root-401-text', fixture: 'auth', path: '/' });
  addAuth({ id: 'w1-auth-health-401-text', fixture: 'auth', path: '/health' });
  addAuth({ id: 'w1-auth-page-401-text', fixture: 'auth', path: '/experiments' });
  addAuth({ id: 'w1-auth-supabase-config-401-json', fixture: 'auth', path: '/api/supabase-config' });
  addAuth({ id: 'w1-auth-static-bypass', fixture: 'auth', path: '/static/js/simple-init.js' });
  addAuth({ id: 'w1-auth-static-prefix-bypass', fixture: 'auth', path: '/staticky' });
  addAuth({ id: 'w1-auth-uppercase-static-no-bypass', fixture: 'auth', path: '/STATIC/js/simple-init.js' });
  addAuth({ id: 'w1-auth-empty-query-token', fixture: 'auth', path: '/api/x', query: { token: '' } });
  addAuth({ id: 'w1-auth-query-token-ok', fixture: 'auth', path: '/api/x', query: { token: 'T' } });
  addAuth({ id: 'w1-auth-query-token-wrong', fixture: 'auth', path: '/api/x', query: { token: 'bad' } });
  addAuth({ id: 'w1-auth-query-token-duplicate', fixture: 'auth', path: '/api/x', query: { token: ['T', 'T'] } });
  addAuth({ id: 'w1-auth-api-root-query-token-ok', fixture: 'auth', path: '/api', query: { token: 'T' } });
  addAuth({ id: 'w1-auth-root-query-token-ok', fixture: 'auth', path: '/', query: { token: 'T' } });
  addAuth({ id: 'w1-auth-health-query-token-ok', fixture: 'auth', path: '/health', query: { token: 'T' } });
  addAuth({ id: 'w1-auth-static-query-token-no-cookie', fixture: 'auth', path: '/static/js/simple-init.js', query: { token: 'T' } });
  addAuth({ id: 'w1-auth-cookie-ok', fixture: 'auth', path: '/api/supabase-config', headers: { cookie: 'api_token=T' } });
  addAuth({ id: 'w1-auth-cookie-multi-ok', fixture: 'auth', path: '/api/supabase-config', headers: { cookie: 'other=1; api_token=T' } });
  addAuth({ id: 'w1-auth-cookie-wrong', fixture: 'auth', path: '/api/supabase-config', headers: { cookie: 'api_token=bad' } });
  addAuth({ id: 'w1-auth-wrong-query-valid-cookie-ok', fixture: 'auth', path: '/api/x', query: { token: 'bad' }, headers: { cookie: 'api_token=T' } });
  addAuth({ id: 'w1-auth-options-preflight-shortcircuit', fixture: 'auth', method: 'OPTIONS', path: '/health', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST' } });

  // ---- group cors cases ----
  const defsCors = [];
  const addCors = (def) => addDef(defsCors, def);
  addCors({ id: 'w1-cors-allowed-localhost', fixture: 'cors', path: '/health', headers: { origin: 'http://localhost:3000' } });
  addCors({ id: 'w1-cors-allowed-second', fixture: 'cors', path: '/health', headers: { origin: 'http://allowed.test' } });
  addCors({ id: 'w1-cors-not-allowed', fixture: 'cors', path: '/health', headers: { origin: 'http://evil.test' } });
  addCors({ id: 'w1-cors-no-origin', fixture: 'cors', path: '/health' });
  addCors({ id: 'w1-cors-preflight-allowed', fixture: 'cors', method: 'OPTIONS', path: '/health', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST' } });
  addCors({ id: 'w1-cors-preflight-not-allowed', fixture: 'cors', method: 'OPTIONS', path: '/health', headers: { origin: 'http://evil.test', 'access-control-request-method': 'POST' } });
  addCors({ id: 'w1-cors-preflight-no-origin', fixture: 'cors', method: 'OPTIONS', path: '/health' });
  addCors({ id: 'w1-cors-preflight-request-headers', fixture: 'cors', method: 'OPTIONS', path: '/health', headers: { origin: 'http://allowed.test', 'access-control-request-method': 'GET', 'access-control-request-headers': 'X-Foo, Content-Type' } });
  addCors({ id: 'w1-cors-preflight-unknown-path', fixture: 'cors', method: 'OPTIONS', path: '/api/unknown', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'DELETE' } });

  // default-origin cors cases run in default group
  addDef(defsDefault, { id: 'w1-cors-default-origin', fixture: 'cors', path: '/health', headers: { origin: 'http://localhost:3000' } });
  addDef(defsDefault, { id: 'w1-cors-default-miss-other', fixture: 'cors', path: '/health', headers: { origin: 'http://allowed.test' } });

  const allGroups = [
    { key: 'default', bootEnv: Object.assign({}, FAKE_DB_BOOT), groupEnv: groupDefault, defs: defsDefault },
    { key: 'auth', bootEnv: Object.assign({}, FAKE_DB_BOOT, { API_TOKEN: 'T' }), groupEnv: groupAuth, defs: defsAuth },
    { key: 'cors', bootEnv: Object.assign({}, FAKE_DB_BOOT, { ALLOWED_ORIGINS: 'http://localhost:3000,http://allowed.test' }), groupEnv: groupCors, defs: defsCors },
  ];

  const recorded = {};
  for (const group of allGroups) {
    const built = group.defs.map((d) => makeCase(group.groupEnv, d));
    const childCases = built.filter((b) => !b.def.notRecorded).map((b) => b.child);
    const results = childCases.length ? runGroup(group.bootEnv, childCases) : {};
    for (const b of built) recorded[b.case.id] = { built: b, result: results[b.case.id] || null };
  }

  // Assemble fixtures
  const fixtureBuckets = {
    health_api: [], injection: [], not_found: [], body_errors: [],
    static_headers: [], pages: [], auth: [], cors: [],
  };
  for (const id of Object.keys(recorded)) {
    const { built, result } = recorded[id];
    const def = built.def;
    const caseObj = built.case;
    if (def.notRecorded) {
      caseObj.expect = buildNotRecordedCase(def);
      caseObj.js_baseline = { not_recorded: 'baseline handler accesses DB/external service; Rust contract per Gate 0 DIV-M6-002' };
      caseObj.divergence = def.divergence;
      fixtureBuckets[def.fixture].push(caseObj);
      continue;
    }
    if (!result) throw new Error(`missing child result for ${id}`);
    if (def.fixture === 'pages' && def.xPage) {
      const expect = buildNotRecordedCase(def);
      expect.headers_subset['content-length'] = String(NOT_FOUND_BODY.length);
      caseObj.expect = expect;
      caseObj.js_baseline = {
        status: result.status,
        content_type: result.headers['content-type'],
        body_sha256: result.body_sha256,
        body_length: result.body_length,
      };
      caseObj.divergence = 'DIV-M6-002';
      caseObj.template = def.template;
      fixtureBuckets.pages.push(caseObj);
      continue;
    }
    if (def.expectedStatusOverride && result.status !== def.expectedStatusOverride) {
      const expect = buildNotRecordedCase(def);
      caseObj.expect = expect;
      caseObj.js_baseline = {
        status: result.status,
        content_type: result.headers['content-type'],
        body_text: result.body_text,
        body_sha256: result.body_sha256,
      };
      caseObj.divergence = def.divergence;
      fixtureBuckets[def.fixture].push(caseObj);
      continue;
    }
    const expect = buildExpectFromChild(result, def);
    caseObj.expect = expect;
    if (def.template) caseObj.template = def.template;
    if (def.slice) caseObj.slice = def.slice;
    if (def.staticRel) caseObj.static_path = def.staticRel;
    fixtureBuckets[def.fixture].push(caseObj);
  }

  const counts = {};
  counts['health_api.json'] = writeFixture('health_api.json', 'w1-health-api', 'W1 core routes: / redirect, /health (injected clock), /api, /api/supabase-config env omission matrix', fixtureBuckets.health_api);
  counts['injection.json'] = writeFixture('injection.json', 'w1-injection', 'W1 injection surface: fixed Clock timestamp and FakeDb zero-call record', fixtureBuckets.injection);
  counts['not_found.json'] = writeFixture('not_found.json', 'w1-not-found', 'W1 404 fallback, method mismatch, D route (DIV-M6-004), U/X unrecorded 404 contract (DIV-M6-002)', fixtureBuckets.not_found);
  counts['body_errors.json'] = writeFixture('body_errors.json', 'w1-body-errors', 'W1 body parsing/limit errors (Express error middleware always 500 with message)', fixtureBuckets.body_errors);
  counts['static_headers.json'] = writeFixture('static_headers.json', 'w1-static-headers', 'W1 /static assets (43 baseline files) headers + sha256, traversal, redirects, HEAD, 304, Range', fixtureBuckets.static_headers);
  counts['pages.json'] = writeFixture('pages.json', 'w1-pages', 'W1 templates: 27 active/U pages byte sha256 + 5 X pages expected 404 (DIV-M6-002, js_baseline recorded)', fixtureBuckets.pages);
  counts['auth.json'] = writeFixture('auth.json', 'w1-auth', 'W1 API_TOKEN auth matrix (401 JSON/text, query token, cookie attributes, static bypass)', fixtureBuckets.auth);
  counts['cors.json'] = writeFixture('cors.json', 'w1-cors', 'W1 CORS matrix (allowed/miss/absent origin, OPTIONS preflight 204, default origin list)', fixtureBuckets.cors);

  if (CHECK_MODE) {
    let ok = true;
    for (const { file, content } of PENDING_DOCS) {
      const target = path.join(OUT_DIR, file);
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== content) {
        console.error(`fixture diff: ${file}`);
        ok = false;
      }
    }
    console.log(JSON.stringify({ ok, check: true, outDir: path.relative(ROOT, OUT_DIR), counts }));
    if (!ok) process.exit(1);
  } else {
    for (const { file, content } of PENDING_DOCS) {
      fs.writeFileSync(path.join(OUT_DIR, file), content);
    }
    console.log(JSON.stringify({ ok: true, outDir: path.relative(ROOT, OUT_DIR), counts }));
  }
}


// ===========================================================================
// W2: experiment CRUD + data read fixtures (real JS baseline + fake Supabase)
// ===========================================================================
const W2_OUT_DIR = path.join(ROOT, 'rust/fixtures/web/w2');
const W4_OUT_DIR = path.join(ROOT, 'rust/fixtures/web/w4');

function w2JsonClone(v) {
  if (v === undefined) return null;
  return JSON.parse(JSON.stringify(v));
}

function w2ToString(v) {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => (x === null || x === undefined ? '' : w2ToString(x))).join(',');
  return '[object Object]';
}

function w2IsPureNumStr(s) {
  if (typeof s !== 'string') return false;
  const t = s.trim();
  if (!t) return false;
  return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(t);
}

function w2NumCoerce(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && w2IsPureNumStr(v)) return Number(v.trim());
  return null;
}

function w2Eq(rowVal, fv) {
  if (fv === null || fv === undefined) return rowVal === null || rowVal === undefined;
  if (typeof fv === 'string') {
    if (rowVal === null || rowVal === undefined) return false;
    if (typeof rowVal === 'string') return rowVal === fv;
    if (typeof rowVal === 'boolean' || typeof rowVal === 'number') return w2ToString(rowVal) === fv;
    return false;
  }
  if (typeof fv === 'boolean') return typeof rowVal === 'boolean' && rowVal === fv;
  if (typeof fv === 'number') return typeof rowVal === 'number' && rowVal === fv;
  return JSON.stringify(rowVal) === JSON.stringify(fv);
}

function w2ResolveColumn(row, col) {
  if (!col.includes('->')) {
    if (row === null || typeof row !== 'object' || !Object.prototype.hasOwnProperty.call(row, col)) {
      return { missing: true, value: undefined };
    }
    return { missing: false, value: row[col] };
  }
  const segs = [];
  const flags = [];
  let rest = col;
  while (true) {
    const i = rest.indexOf('->');
    if (i < 0) break;
    segs.push(rest.slice(0, i));
    let after = rest.slice(i + 2);
    if (after.startsWith('>')) { flags.push(true); after = after.slice(1); }
    else flags.push(false);
    rest = after;
  }
  segs.push(rest);
  if (row === null || typeof row !== 'object' || !Object.prototype.hasOwnProperty.call(row, segs[0])) {
    return { missing: true, value: undefined };
  }
  let cur = row[segs[0]];
  for (let i = 1; i < segs.length; i++) {
    if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, segs[i])) {
      return { missing: true, value: undefined };
    }
    cur = cur[segs[i]];
    if (flags[i - 1] === true) {
      if (cur === null || cur === undefined) cur = null;
      else if (typeof cur === 'string') {}
      else if (typeof cur === 'object') cur = JSON.stringify(cur);
      else cur = String(cur);
    }
  }
  return { missing: false, value: cur };
}

function w2CompareValues(rv, fv) {
  if (rv === null || rv === undefined || fv === null || fv === undefined) return null;
  const a = w2NumCoerce(rv);
  const b = w2NumCoerce(fv);
  if (a !== null && b !== null) return a < b ? -1 : a > b ? 1 : 0;
  const sa = w2ToString(rv);
  const sb = w2ToString(fv);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function w2Ilike(value, pattern) {
  if (value === null || value === undefined) return false;
  const text = w2ToString(value).toLowerCase();
  const pat = String(pattern).toLowerCase();
  if (!pat.includes('%') && !pat.includes('_')) return text === pat;
  const parts = pat.split('%');
  let pos = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i === 0 && !pat.startsWith('%')) {
      if (!text.slice(pos).startsWith(part)) return false;
      pos += part.length;
    } else if (i === parts.length - 1 && !pat.endsWith('%')) {
      if (!text.endsWith(part)) return false;
    } else {
      const j = text.slice(pos).indexOf(part);
      if (j < 0) return false;
      pos += j + part.length;
    }
  }
  return true;
}

function w2SplitTop(expr, sep) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of expr) {
    if (ch === '(') { depth++; cur += ch; }
    else if (ch === ')') { depth--; cur += ch; }
    else if (ch === sep && depth === 0) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function w2EvalOrClause(row, clause) {
  const c = String(clause).trim();
  if (c.startsWith('and(') && c.endsWith(')')) {
    return w2SplitTop(c.slice(4, -1), ',').every((p) => w2EvalOrClause(row, p));
  }
  if (c.startsWith('or(') && c.endsWith(')')) {
    return w2SplitTop(c.slice(3, -1), ',').some((p) => w2EvalOrClause(row, p));
  }
  const i = c.indexOf('.');
  if (i < 0) return false;
  const col = c.slice(0, i);
  const rest = c.slice(i + 1);
  const j = rest.indexOf('.');
  if (j < 0) return false;
  const op = rest.slice(0, j);
  const val = rest.slice(j + 1);
  const res = w2ResolveColumn(row, col);
  const rv = res.missing ? null : res.value;
  if (op === 'eq') return w2Eq(rv, val);
  if (op === 'neq') return !w2Eq(rv, val);
  if (op === 'gt') return w2CompareValues(rv, val) === 1;
  if (op === 'gte') { const o = w2CompareValues(rv, val); return o === 1 || o === 0; }
  if (op === 'lt') return w2CompareValues(rv, val) === -1;
  if (op === 'lte') { const o = w2CompareValues(rv, val); return o === -1 || o === 0; }
  if (op === 'is') return val === 'null' ? (rv === null || rv === undefined) : (rv !== null && rv !== undefined);
  if (op === 'ilike') return w2Ilike(rv, val);
  return false;
}

function w2Passes(row, call) {
  for (const f of call.filters) {
    const op = f[0];
    const col = f[1];
    const val = f[2];
    if (op === 'order') continue;
    if (op === 'or') {
      if (!w2SplitTop(String(val), ',').some((p) => w2EvalOrClause(row, p))) return false;
      continue;
    }
    const res = w2ResolveColumn(row, col);
    const rv = res.missing ? null : res.value;
    if (op === 'eq') { if (!w2Eq(rv, val)) return false; }
    else if (op === 'neq') { if (w2Eq(rv, val)) return false; }
    else if (op === 'in') {
      if (!Array.isArray(val) || !val.some((it) => w2Eq(rv, it))) return false;
    } else if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
      const o = w2CompareValues(rv, val);
      if (o === null) return false;
      if (op === 'gt' && o !== 1) return false;
      if (op === 'gte' && o === -1) return false;
      if (op === 'lt' && o !== -1) return false;
      if (op === 'lte' && o === 1) return false;
    } else if (op === 'ilike') {
      if (!w2Ilike(rv, val)) return false;
    } else if (op === 'is') {
      const isNull = rv === null || rv === undefined;
      const wantNull = val === null || val === undefined;
      if (isNull !== wantNull) return false;
    } else if (op === 'not_is') {
      const isNull = rv === null || rv === undefined;
      const wantNull = val === null || val === undefined;
      if (wantNull ? isNull : !isNull) return false;
    } else {
      return false;
    }
  }
  return true;
}

function w2OrderCmp(a, b, desc, nullsFirst) {
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an && bn) return 0;
  if (an) return nullsFirst ? -1 : 1;
  if (bn) return nullsFirst ? 1 : -1;
  let base;
  const na = w2NumCoerce(a);
  const nb = w2NumCoerce(b);
  if (na !== null && nb !== null) base = na < nb ? -1 : na > nb ? 1 : 0;
  else {
    const sa = w2ToString(a);
    const sb = w2ToString(b);
    base = sa < sb ? -1 : sa > sb ? 1 : 0;
  }
  return desc ? -base : base;
}

function w2ApplyOrder(rows, call) {
  const orders = call.filters.filter((f) => f[0] === 'order').map((f) => {
    const dir = String(f[2]);
    const desc = dir === 'desc' || dir.startsWith('desc.');
    let nullsFirst = desc;
    if (dir.endsWith('.nullsfirst')) nullsFirst = true;
    else if (dir.endsWith('.nullslast')) nullsFirst = false;
    return [f[1], desc, nullsFirst];
  });
  if (!orders.length) return;
  rows.sort((a, b) => {
    for (const [col, desc, nullsFirst] of orders) {
      const va = w2ResolveColumn(a, col);
      const vb = w2ResolveColumn(b, col);
      const o = w2OrderCmp(va.missing ? null : va.value, vb.missing ? null : vb.value, desc, nullsFirst);
      if (o !== 0) return o;
    }
    return 0;
  });
}

function w2Project(row, columns) {
  if (columns === undefined || columns === null || String(columns).trim() === '*' || String(columns).trim() === '') {
    return w2JsonClone(row);
  }
  const out = {};
  for (const raw of String(columns).split(',')) {
    const col = raw.trim();
    if (!col) continue;
    if (col.includes('->')) {
      const res = w2ResolveColumn(row, col);
      if (!res.missing) {
        const key = col.split(/->>|->/).pop();
        out[key] = w2JsonClone(res.value);
      }
    } else {
      out[col] = Object.prototype.hasOwnProperty.call(row, col) ? w2JsonClone(row[col]) : null;
    }
  }
  return out;
}

function w2Pgrst116() {
  return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' }, count: null };
}

function w2SingleResponse(call, projected) {
  if (call.single === 'single') {
    if (projected.length !== 1) return w2Pgrst116();
    return { data: projected[0], error: null, count: null };
  }
  if (call.single === 'maybeSingle') {
    if (projected.length > 1) return w2Pgrst116();
    return { data: projected.length ? projected[0] : null, error: null, count: null };
  }
  return { data: projected, error: null, count: null };
}

function w2BuildCall(b) {
  let op = b._op || 'select';
  if (op === 'select' && b._head === true && b._count === 'exact') op = 'count_head';
  const call = { table: b.table, op };
  if (b._columns !== undefined) call.columns = b._columns;
  call.filters = b._filters.map(([o, c, v]) => [o, c, w2JsonClone(v)]);
  if (b._count !== undefined && b._count !== null) call.count = b._count;
  if (b._range) call.range = b._range.slice();
  if (b._limit !== undefined && b._limit !== null) call.limit = b._limit;
  if (b._single) call.single = b._single;
  call.body = b._body === undefined ? null : w2JsonClone(b._body);
  return call;
}

let w2Fixture = { data: {}, errors: {}, responses: {}, responseCursors: {}, calls: [] };

function r_hasOwn(obj, key) {
  return obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
}

function w2CascadeDelete(deletedTable, removed) {
  const data = w2Fixture.data;
  const dropChild = (cid, addr) => {
    for (const child of ['case_ticks', 'case_events']) {
      if (Array.isArray(data[child])) {
        data[child] = data[child].filter((r) => !(
          r_hasOwn(r, 'collection_id') && r.collection_id === cid
          && r_hasOwn(r, 'token_address') && r.token_address === addr
        ));
      }
    }
  };
  if (deletedTable === 'case_collection_tokens') {
    for (const row of removed) {
      if (r_hasOwn(row, 'collection_id') && r_hasOwn(row, 'token_address')) {
        dropChild(row.collection_id, row.token_address);
      }
    }
  } else if (deletedTable === 'case_collections') {
    const ids = removed.filter((r) => r_hasOwn(r, 'id')).map((r) => r.id);
    if (!ids.length) return;
    const removedMembers = [];
    if (Array.isArray(data.case_collection_tokens)) {
      const kept = [];
      for (const row of data.case_collection_tokens) {
        if (ids.includes(row.collection_id)) removedMembers.push(row);
        else kept.push(row);
      }
      data.case_collection_tokens = kept;
    }
    for (const row of removedMembers) {
      if (r_hasOwn(row, 'collection_id') && r_hasOwn(row, 'token_address')) {
        dropChild(row.collection_id, row.token_address);
      }
    }
  }
}

function w2MakeBuilder(table) {
  const b = {
    table,
    _op: null,
    _columns: undefined,
    _filters: [],
    _count: undefined,
    _head: undefined,
    _range: undefined,
    _limit: undefined,
    _single: undefined,
    _body: undefined,
    _upsertOpts: undefined,
    select(cols, opts) {
      if (b._op === null) b._op = 'select';
      b._columns = cols === undefined ? '*' : cols;
      if (opts && opts.count !== undefined) b._count = opts.count;
      if (opts && opts.head === true) b._head = true;
      return b;
    },
    insert(rows) { b._op = 'insert'; b._body = rows; return b; },
    upsert(rows, opts) { b._op = 'upsert'; b._body = rows; b._upsertOpts = opts || {}; return b; },
    update(patch) { b._op = 'update'; b._body = patch; return b; },
    delete() { b._op = 'delete'; return b; },
    eq(col, val) { b._filters.push(['eq', col, val]); return b; },
    neq(col, val) { b._filters.push(['neq', col, val]); return b; },
    gt(col, val) { b._filters.push(['gt', col, val]); return b; },
    gte(col, val) { b._filters.push(['gte', col, val]); return b; },
    lt(col, val) { b._filters.push(['lt', col, val]); return b; },
    lte(col, val) { b._filters.push(['lte', col, val]); return b; },
    in(col, vals) { b._filters.push(['in', col, vals]); return b; },
    ilike(col, pat) { b._filters.push(['ilike', col, pat]); return b; },
    is(col, val) {
      if (val === null || val === undefined) b._filters.push(['is', col, null]);
      else b._filters.push(['is', col, val]);
      return b;
    },
    not(col, op, val) {
      if (op === 'is' && (val === null || val === undefined)) b._filters.push(['not_is', col, null]);
      else throw new Error('fake client unsupported not op ' + op);
      return b;
    },
    or(expr) { b._filters.push(['or', '', expr]); return b; },
    order(col, opts) {
      const ascending = !opts || opts.ascending !== false;
      let dir = ascending ? 'asc' : 'desc';
      if (opts && opts.nullsFirst === true) dir += '.nullsfirst';
      else if (opts && opts.nullsFirst === false) dir += '.nullslast';
      b._filters.push(['order', col, dir]);
      return b;
    },
    range(from, to) { b._range = [from, to]; return b; },
    limit(n) { b._limit = n; return b; },
    single() { b._single = 'single'; return b; },
    maybeSingle() { b._single = 'maybeSingle'; return b; },
    then(resolve, reject) {
      try { resolve(w2ExecBuilder(b)); } catch (e) { reject(e); }
    },
  };
  return b;
}

function w2ExecBuilder(b) {
  const call = w2BuildCall(b);
  w2Fixture.calls.push(call);
  const key = `${call.table}.${call.op}`;
  if (Object.prototype.hasOwnProperty.call(w2Fixture.errors, key)) {
    const spec = w2Fixture.errors[key];
    // Array = per-call sequence (null entry = no error for that call).
    const e = Array.isArray(spec) ? spec.shift() : spec;
    if (e) {
      return {
        data: null,
        error: { message: e.message || '', code: e.code, details: e.details },
        count: null,
      };
    }
  }
  if (Object.prototype.hasOwnProperty.call(w2Fixture.responses, key)) {
    const ov = w2Fixture.responses[key];
    if (ov && typeof ov === 'object' && !Array.isArray(ov) && ov.synthetic && typeof ov.synthetic === 'object') {
      const syn = ov.synthetic;
      const sizes = Array.isArray(syn.page_sizes) ? syn.page_sizes : [];
      const cur = w2Fixture.responseCursors[key] || 0;
      w2Fixture.responseCursors[key] = cur + 1;
      const size = sizes.length ? Number(sizes[Math.min(cur, sizes.length - 1)]) || 0 : 0;
      const row = (syn.row && typeof syn.row === 'object') ? syn.row : {};
      const rawRows = Array.from({ length: size }, () => w2JsonClone(row));
      const projected = rawRows.map((r) => (call.columns !== undefined ? w2Project(r, call.columns) : w2JsonClone(r)));
      const sr = w2SingleResponse(call, projected);
      if (sr.error) return sr;
      const hasSynCount = Object.prototype.hasOwnProperty.call(syn, 'count');
      const eff = hasSynCount ? syn.count : projected.length;
      sr.count = call.count !== undefined && call.count !== null ? eff : null;
      return sr;
    }
    const hasCount = !Array.isArray(ov) && ov && typeof ov === 'object'
      && Object.prototype.hasOwnProperty.call(ov, 'count');
    const rawRows = Array.isArray(ov) ? ov : (ov && Array.isArray(ov.rows) ? ov.rows : []);
    const projected = rawRows.map((r) => (call.columns !== undefined ? w2Project(r, call.columns) : w2JsonClone(r)));
    const effectiveCount = hasCount ? ov.count : projected.length;
    if (call.op === 'count_head') {
      return { data: null, error: null, count: effectiveCount };
    }
    const sr = w2SingleResponse(call, projected);
    if (sr.error) return sr;
    sr.count = call.count !== undefined && call.count !== null ? effectiveCount : null;
    return sr;
  }
  const table = w2Fixture.data[call.table] || (w2Fixture.data[call.table] = []);
  if (call.op === 'select' || call.op === 'count_head') {
    let filtered = table.filter((row) => w2Passes(row, call)).map((r) => w2JsonClone(r));
    const total = filtered.length;
    w2ApplyOrder(filtered, call);
    let ranged;
    if (call.range) {
      const [s, e] = call.range;
      if (s < 0 || e < s) {
        return { data: null, error: { message: 'Requested range not satisfiable', code: 'PGRST103' }, count: null };
      }
      ranged = filtered.slice(s, e + 1);
    } else if (call.limit !== undefined && call.limit !== null) {
      if (call.limit < 0) {
        return { data: null, error: { message: 'LIMIT must not be negative', code: '2201W' }, count: null };
      }
      ranged = filtered.slice(0, call.limit);
    } else {
      ranged = filtered;
    }
    const projected = ranged.map((r) => w2Project(r, call.columns));
    if (call.op === 'count_head') {
      return { data: null, error: null, count: total };
    }
    const sr = w2SingleResponse(call, projected);
    if (sr.error) return sr;
    sr.count = call.count !== undefined && call.count !== null ? total : null;
    return sr;
  }
  if (call.op === 'insert') {
    const rows = Array.isArray(call.body) ? call.body : [call.body];
    const records = rows.map((r) => w2JsonClone(r));
    table.push(...records);
    const projected = records.map((r) => (call.columns !== undefined ? w2Project(r, call.columns) : w2JsonClone(r)));
    if (call.columns === undefined) return { data: null, error: null, count: null };
    const sr = w2SingleResponse(call, projected);
    return sr;
  }
  if (call.op === 'upsert') {
    const rows = Array.isArray(call.body) ? call.body : [call.body];
    const resultRows = [];
    const opts = b._upsertOpts || {};
    const ignoreDuplicates = opts.ignoreDuplicates === true;
    const conflictCols = opts.onConflict
      ? String(opts.onConflict).split(',').map((c) => c.trim()).filter(Boolean)
      : ['id'];
    for (const br of rows) {
      const row = w2JsonClone(br);
      if (ignoreDuplicates) {
        const duplicate = table.some((existing) => conflictCols.every((c) =>
          r_hasOwn(existing, c) && r_hasOwn(row, c)
          && existing[c] !== null && row[c] !== null
          && existing[c] === row[c]));
        if (duplicate) continue;
        table.push(row);
        resultRows.push(w2JsonClone(row));
        continue;
      }
      if (row && row.id !== undefined) {
        const idx = table.findIndex((r) => r.id === row.id);
        if (idx >= 0) {
          Object.assign(table[idx], row);
          resultRows.push(w2JsonClone(table[idx]));
        } else {
          table.push(row);
          resultRows.push(w2JsonClone(row));
        }
      } else {
        table.push(row);
        resultRows.push(w2JsonClone(row));
      }
    }
    if (call.columns === undefined) return { data: null, error: null, count: null };
    const projected = resultRows.map((r) => w2Project(r, call.columns));
    return w2SingleResponse(call, projected);
  }
  if (call.op === 'update') {
    const patch = (call.body && typeof call.body === 'object' && !Array.isArray(call.body)) ? call.body : {};
    const matched = [];
    for (const row of table) {
      if (w2Passes(row, call)) {
        Object.assign(row, w2JsonClone(patch));
        matched.push(w2JsonClone(row));
      }
    }
    if (call.columns === undefined) return { data: null, error: null, count: null };
    const projected = matched.map((r) => w2Project(r, call.columns));
    return w2SingleResponse(call, projected);
  }
  if (call.op === 'delete') {
    const kept = [];
    const removed = [];
    for (const row of table) {
      if (w2Passes(row, call)) removed.push(row);
      else kept.push(row);
    }
    w2Fixture.data[call.table] = kept;
    w2CascadeDelete(call.table, removed);
    if (call.columns === undefined) return { data: null, error: null, count: null };
    const projected = removed.map((r) => w2Project(r, call.columns));
    return w2SingleResponse(call, projected);
  }
  throw new Error('fake client unsupported op ' + call.op);
}

const w2FakeClient = {
  from(table) { return w2MakeBuilder(table); },
};

async function runChildW2() {
  const jobPath = process.argv[process.argv.indexOf('--job') + 1];
  const outPath = process.argv[process.argv.indexOf('--out') + 1];
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));

  const clearKeys = [
    'API_TOKEN', 'ALLOWED_ORIGINS', 'SUPABASE_URL', 'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_KEY', 'WEB_PORT', 'AVE_API_KEY', 'GMGN_API_KEY',
    'ANKR_WS_URL', 'SILICONFLOW_FALLBACK_KEY', 'TYPESAFE_API_KEY',
    'NEWS_LLM_BASE_URL', 'NEWS_LLM_API_KEY', 'NEWS_API_BASE', 'NEWS_WSS_TOKEN',
    'JUSTONEAPI_KEY', 'ENCRYPTION_KEY', 'WEB_BASE_URL', 'LOG_LEVEL',
  ];
  for (const k of clearKeys) delete process.env[k];
  for (const [k, v] of Object.entries(job.bootEnv || {})) {
    if (v !== null && v !== undefined) process.env[k] = String(v);
  }

  let fixedMs = FIXED_CLOCK;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedMs);
      else super(...args);
    }
    static now() { return fixedMs; }
  }
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  global.Date = FakeDate;

  // W7 fake fetch (w7 http fixtures; always installed so zero real network).
  let w2Http = { responses: {}, calls: [] };
  function w7NormalizeReqHeaders(h) {
    if (!h) return [];
    let entries = [];
    if (typeof h.forEach === 'function' && !Array.isArray(h)) {
      h.forEach((v, k) => entries.push([String(k).toLowerCase(), String(v)]));
    } else {
      entries = Object.entries(h).map(([k, v]) => [String(k).toLowerCase(), String(v)]);
    }
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)));
    return entries;
  }
  global.fetch = async (url, options = {}) => {
    const urlStr = String(url);
    w2Http.calls.push({ url: urlStr, headers: w7NormalizeReqHeaders(options.headers) });
    const spec = w2Http.responses[urlStr];
    if (!spec) throw new Error(`w7 fake fetch unconfigured: ${urlStr}`);
    if (spec.timeout) {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (spec.error) throw new Error(String(spec.error));
    const status = typeof spec.status === 'number' ? spec.status : 200;
    const text = spec.text !== undefined && spec.text !== null ? String(spec.text) : '';
    return { ok: status >= 200 && status < 300, status, text: async () => text };
  };

  // W6 fake filesystem overlay: redirects config/rosters + scripts/buy-point/sets
  // reads onto a synthetic root (zero host paths, deterministic mtime/entries).
  let w2FakeFs = null;
  const w2RealFs = {
    existsSync: fs.existsSync,
    statSync: fs.statSync,
    readFileSync: fs.readFileSync,
    readdirSync: fs.readdirSync,
  };
  const w2FsRoots = [
    { real: path.resolve(job.root, 'config', 'rosters'), fake: 'config/rosters' },
    { real: path.resolve(job.root, 'scripts', 'buy-point', 'sets'), fake: 'scripts/buy-point/sets' },
  ];
  function w2SetFakeFs(spec) {
    if (!spec) { w2FakeFs = null; return; }
    const root = spec.root || '/fixture-w6';
    const roots = w2FsRoots.concat(spec.root === '/fixture-w7' ? [
      { real: path.resolve(job.root, 'src', 'utils', 'twitter-validation'), fake: 'src/utils/twitter-validation' },
      { real: path.resolve(job.root, 'src', 'narrative', 'utils'), fake: 'src/narrative/utils' },
      { real: path.resolve(job.root, 'config', 'narrative-engine.json'), fake: 'config/narrative-engine.json' },
    ] : []);
    const nodes = new Map();
    const files = new Map();
    nodes.set('', 'dir');
    const addParents = (rel) => {
      const parts = rel.split('/');
      for (let i = 1; i < parts.length; i++) nodes.set(parts.slice(0, i).join('/'), 'dir');
    };
    for (const d of (spec.dirs || [])) {
      const rel = String(d).replace(/^\/+|\/+$/g, '');
      if (!rel) continue;
      nodes.set(rel, 'dir');
      addParents(rel);
    }
    for (const [rel0, f] of Object.entries(spec.files || {})) {
      const rel = String(rel0).replace(/^\/+|\/+$/g, '');
      nodes.set(rel, 'file');
      files.set(rel, {
        content: String(f && f.content !== undefined ? f.content : ''),
        mtime_ms: f && f.mtime_ms !== undefined && f.mtime_ms !== null ? f.mtime_ms : null,
      });
      addParents(rel);
    }
    w2FakeFs = { root, nodes, files, roots };
  }
  function w2FakeFsMap(p) {
    if (!w2FakeFs) return null;
    const raw = typeof p === 'string' ? p : String(p);
    const norm = path.resolve(raw);
    const fakeRoot = path.resolve(w2FakeFs.root);
    let rel = null;
    if (norm === fakeRoot) rel = '';
    else if (norm.startsWith(fakeRoot + path.sep)) rel = norm.slice(fakeRoot.length + 1).split(path.sep).join('/');
    if (rel === null) {
      for (const r of w2FakeFs.roots) {
        if (norm === r.real) { rel = r.fake; break; }
        if (norm.startsWith(r.real + path.sep)) {
          rel = r.fake + '/' + norm.slice(r.real.length + 1).split(path.sep).join('/');
          break;
        }
      }
    }
    if (rel === null) return null;
    const fakePath = fakeRoot + (rel ? '/' + rel : '');
    return {
      rel,
      node: w2FakeFs.nodes.get(rel),
      file: w2FakeFs.files.get(rel),
      fakePath,
    };
  }
  const w2FsErr = (message, code) => {
    const err = new Error(message);
    err.code = code;
    return err;
  };
  fs.existsSync = function (p) {
    const m = w2FakeFsMap(p);
    if (m) return m.node !== undefined;
    return w2RealFs.existsSync.apply(fs, arguments);
  };
  fs.statSync = function (p) {
    const m = w2FakeFsMap(p);
    if (m) {
      if (m.node === undefined) throw w2FsErr(`ENOENT: no such file or directory, stat '${m.fakePath}'`, 'ENOENT');
      const mtimeMs = m.file && m.file.mtime_ms !== null ? m.file.mtime_ms : 0;
      return { mtimeMs, mtime: new RealDate(mtimeMs), isFile: () => m.node === 'file', isDirectory: () => m.node === 'dir' };
    }
    return w2RealFs.statSync.apply(fs, arguments);
  };
  fs.readFileSync = function (p, enc) {
    const m = w2FakeFsMap(p);
    if (m) {
      if (m.node === undefined) throw w2FsErr(`ENOENT: no such file or directory, open '${m.fakePath}'`, 'ENOENT');
      if (m.node === 'dir') throw w2FsErr('EISDIR: illegal operation on a directory, read', 'EISDIR');
      const text = m.file.content;
      const wantBuf = enc && typeof enc === 'object' ? !enc.encoding : (enc !== 'utf8' && enc !== 'utf-8');
      return wantBuf ? Buffer.from(text, 'utf8') : text;
    }
    return w2RealFs.readFileSync.apply(fs, arguments);
  };
  fs.readdirSync = function (p) {
    const m = w2FakeFsMap(p);
    if (m) {
      if (m.node === undefined) throw w2FsErr(`ENOENT: no such file or directory, scandir '${m.fakePath}'`, 'ENOENT');
      if (m.node === 'file') throw w2FsErr(`ENOTDIR: not a directory, scandir '${m.fakePath}'`, 'ENOTDIR');
      const prefix = m.rel ? m.rel + '/' : '';
      const names = new Set();
      for (const k of w2FakeFs.nodes.keys()) {
        if (!k || k === m.rel) continue;
        if (prefix && !k.startsWith(prefix)) continue;
        const rest = prefix ? k.slice(prefix.length) : k;
        if (!rest) continue;
        const first = rest.split('/')[0];
        if (first) names.add(first);
      }
      return Array.from(names).sort();
    }
    return w2RealFs.readdirSync.apply(fs, arguments);
  };
  let rndCounter = 0;
  const nodeCrypto = require('crypto');
  nodeCrypto.randomBytes = (n) => {
    const buf = Buffer.alloc(n);
    for (let i = 0; i < n; i++) {
      buf[i] = rndCounter & 0xff;
      rndCounter++;
    }
    return buf;
  };
  let uuidCounter = 1;
  const Module = require('module');
  const origLoad = Module._load;
  const fakeUuid = { v4: () => `00000000-0000-4000-8000-${String(uuidCounter++).padStart(12, '0')}` };
  Module._load = function (request, parent, isMain) {
    if (request === 'uuid') return fakeUuid;
    return origLoad.apply(this, arguments);
  };

  const dbManagerMod = require(path.join(job.root, 'src/services/dbManager.js'));
  dbManagerMod.dbManager.getClient = () => w2FakeClient;
  const ccPath = require.resolve(path.join(job.root, 'src/web/services/CaseCollectionService.js'));
  const ccMod = require(ccPath);
  const OrigCCS = ccMod.CaseCollectionService;
  const trackedCc = [];
  ccMod.CaseCollectionService = class extends OrigCCS {
    constructor(...args) { super(...args); trackedCc.push(this); }
  };

  const WebServer = require(path.join(job.root, 'src/web-server.js'));
  const srv = new WebServer();
  const server = await new Promise((resolve, reject) => {
    const s = srv.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const port = server.address().port;
  const results = [];
  try {
    for (const c of job.cases) {
      fixedMs = c.clockMs;
      rndCounter = 0;
      uuidCounter = 1;
      for (const inst of trackedCc) {
        inst._swept = false;
        inst._chain = Promise.resolve();
        if (inst._running) inst._running.clear();
        if (c.bootAtMs !== undefined && c.bootAtMs !== null) {
          inst._bootAt = new RealDate(c.bootAtMs).toISOString();
        }
      }
      for (const [k, v] of Object.entries(c.env || {})) {
        if (v === null || v === undefined) delete process.env[k];
        else process.env[k] = String(v);
      }
      w2Fixture = {
        data: w2JsonClone(c.fake_db.state || {}),
        errors: w2JsonClone(c.fake_db.errors || {}),
        responses: w2JsonClone(c.fake_db.responses || {}),
        responseCursors: {},
        calls: [],
      };
      w2SetFakeFs(c.fake_fs || null);
      srv._famousRosterCache = undefined;
      srv._smartMoneyCache = undefined;
      srv._arbBotRosterCache = undefined;
      const runOne = async (step) => {
        const stepMs = step.clockMs !== undefined && step.clockMs !== null ? step.clockMs : fixedMs;
        fixedMs = stepMs;
        for (const [k, v] of Object.entries(c.env || {})) {
          if (v === null || v === undefined) delete process.env[k];
          else process.env[k] = String(v);
        }
        w2Fixture.calls = [];
        w2Http.responses = w2JsonClone((step.fake_http && step.fake_http.responses)
          || (c.fake_http && c.fake_http.responses) || {});
        w2Http.calls = [];
        const pairStr = (step.queryPairs || [])
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join('&');
        const target = pairStr ? `${step.path}?${pairStr}` : step.path;
        const bodyBuf = step.bodyBase64
          ? Buffer.from(step.bodyBase64, 'base64')
          : (step.body === null || step.body === undefined ? null : Buffer.from(step.body, 'utf8'));
        const headers = Object.assign({ Host: '127.0.0.1' }, step.headers || {});
        if (bodyBuf && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-length')) {
          headers['Content-Length'] = String(bodyBuf.length);
        }
        const resp = await httpRequest(port, step.method, target, headers, bodyBuf);
        const bodyText = resp.body.toString('utf8');
        return {
          status: resp.status,
          headers: resp.headers,
          body_text: bodyText,
          db_calls: w2Fixture.calls.slice(),
          http_calls: w2Http.calls.slice(),
        };
      };
      if (Array.isArray(c.steps) && c.steps.length > 0) {
        const stepResults = [];
        for (const step of c.steps) {
          const sr = await runOne(step);
          stepResults.push(sr);
        }
        results.push({ id: c.id, steps: stepResults });
      } else {
        const sr = await runOne(c);
        results.push(Object.assign({ id: c.id }, sr));
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.writeFileSync(outPath, JSON.stringify(results));
  process.exit(0);
}

function w2RunGroup(bootEnv, cases) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'richer-web-w2-'));
  const jobPath = path.join(tmpDir, 'job.json');
  const outPath = path.join(tmpDir, 'out.json');
  fs.writeFileSync(jobPath, JSON.stringify({ root: ROOT, bootEnv, cases }));
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || tmpDir,
    TMPDIR: tmpDir,
    LANG: 'en_US.UTF-8',
  };
  for (const [k, v] of Object.entries(bootEnv)) {
    if (v !== null && v !== undefined) env[k] = String(v);
  }
  const res = spawnSync(process.execPath, [__filename, '--child-w2', '--job', jobPath, '--out', outPath], {
    cwd: tmpDir,
    env,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    timeout: 180000,
  });
  if (res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`w2 child failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const byId = {};
  for (const r of parsed) byId[r.id] = r;
  return byId;
}

function w2QueryPairsFrom(query) {
  const pairs = [];
  for (const [k, v] of Object.entries(query || {})) {
    if (Array.isArray(v)) for (const item of v) pairs.push([k, String(item)]);
    else pairs.push([k, String(v)]);
  }
  return pairs;
}

function w2QueryStrings(query) {
  const out = {};
  for (const [k, v] of Object.entries(query || {})) {
    out[k] = Array.isArray(v) ? v.map((x) => String(x)) : String(v);
  }
  return out;
}

function w2BuildCase(def) {
  const env = Object.assign({
    API_TOKEN: null,
    ALLOWED_ORIGINS: null,
    SUPABASE_URL: FAKE_DB_BOOT.SUPABASE_URL,
    SUPABASE_ANON_KEY: FAKE_DB_BOOT.SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_KEY: FAKE_DB_BOOT.SUPABASE_SERVICE_KEY,
    ENCRYPTION_KEY: null,
  }, def.env || {});
  const hasBody = (def.body !== undefined && def.body !== null) || !!def.bodyBase64;
  const bodyStr = def.bodyBase64
    ? null
    : (def.body !== undefined && def.body !== null
      ? (typeof def.body === 'string' ? def.body : JSON.stringify(def.body)) : null);
  const headers = Object.assign({}, def.headers || {});
  if (hasBody && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json';
  }
  const caseObj = {
    id: def.id,
    request: {
      method: def.method || 'GET',
      path: def.path,
      headers,
      query: w2QueryStrings(def.query || {}),
      body: hasBody && !def.bodyBase64 ? (typeof def.body === 'string' ? def.body : def.body) : null,
    },
    env,
    clock: { now_ms: def.nowMs || FIXED_CLOCK },
    fake_db: {
      state: def.state || {},
      errors: def.errors || {},
      calls: [],
    },
  };
  if (def.bodyBase64) caseObj.request.body_base64 = def.bodyBase64;
  if (def.responses) caseObj.fake_db.responses = def.responses;
  if (def.fake_fs) caseObj.fake_fs = def.fake_fs;
  if (def.fake_http) caseObj.fake_http = def.fake_http;
  if (def.boot_at_ms !== undefined && def.boot_at_ms !== null) caseObj.boot_at_ms = def.boot_at_ms;
  const child = {
    id: def.id,
    clockMs: caseObj.clock.now_ms,
    env,
    method: caseObj.request.method,
    path: def.path,
    queryPairs: w2QueryPairsFrom(def.query || {}),
    headers,
    body: bodyStr,
    bodyBase64: def.bodyBase64 || null,
    fake_db: caseObj.fake_db,
    fake_fs: def.fake_fs || null,
    fake_http: def.fake_http || null,
    bootAtMs: def.boot_at_ms !== undefined && def.boot_at_ms !== null ? def.boot_at_ms : undefined,
  };
  if (Array.isArray(def.steps) && def.steps.length > 0) {
    // Top-level request/expect mirror the first step (kept for schema shape).
    const first = def.steps[0];
    const firstStep = Object.assign({}, def, first);
    const firstBuilt = w2BuildCase(Object.assign({}, firstStep, {
      steps: undefined,
      body: first.body !== undefined ? first.body : def.body,
      method: first.method || def.method || 'GET',
      path: first.path || def.path,
      query: first.query !== undefined ? first.query : def.query,
      headers: Object.assign({}, def.headers || {}, first.headers || {}),
      nowMs: first.nowMs || def.nowMs,
      fake_http: first.fake_http || def.fake_http || null,
    }));
    caseObj.request = firstBuilt.caseObj.request;
    caseObj.clock = firstBuilt.caseObj.clock;
    caseObj.steps = def.steps.map((st) => {
      const merged = Object.assign({}, def, st, {
        steps: undefined,
        query: st.query !== undefined ? st.query : def.query,
        headers: Object.assign({}, def.headers || {}, st.headers || {}),
        method: st.method || def.method || 'GET',
        path: st.path || def.path,
        nowMs: st.nowMs || def.nowMs,
      });
      const sb = w2BuildCase(merged);
      return {
        request: sb.caseObj.request,
        clock: sb.caseObj.clock,
        expect: sb.caseObj.expect,
      };
    });
    child.steps = def.steps.map((st) => {
      const hasBody = st.body !== undefined && st.body !== null;
      const stBodyStr = typeof st.body === 'string' ? st.body : (hasBody ? JSON.stringify(st.body) : null);
      const stHeaders = Object.assign({}, def.headers || {}, st.headers || {});
      if (hasBody && !Object.keys(stHeaders).some((h) => h.toLowerCase() === 'content-type')) {
        stHeaders['Content-Type'] = 'application/json';
      }
      return {
        clockMs: st.nowMs || def.nowMs || FIXED_CLOCK,
        method: st.method || def.method || 'GET',
        path: st.path || def.path,
        queryPairs: w2QueryPairsFrom(st.query !== undefined ? st.query : (def.query || {})),
        headers: stHeaders,
        body: stBodyStr,
        bodyBase64: st.bodyBase64 || null,
        fake_http: st.fake_http || null,
      };
    });
  }
  return { caseObj, child, def };
}

function w2ExpectFromChild(result) {
  const headers = filterHeaders(result.headers);
  let json;
  try { json = JSON.parse(result.body_text); } catch (e) { json = undefined; }
  const expect = { status: result.status, headers_subset: headers };
  if (json !== undefined) expect.json = json;
  else expect.raw_body = result.body_text;
  expect.db_calls = result.db_calls || [];
  return expect;
}

function w2ExpectFromManual(def, rustExpect) {
  const bodyStr = JSON.stringify(rustExpect.json);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(bodyStr)),
    vary: 'Origin',
    'access-control-allow-credentials': 'true',
  };
  if (def.extraHeaders) Object.assign(headers, def.extraHeaders);
  return {
    status: rustExpect.status,
    headers_subset: headers,
    json: rustExpect.json,
    db_calls: rustExpect.db_calls || [],
  };
}

function writeW2Fixture(file, id, description, cases, pending) {
  const doc = { schema: 'web-case/v1', id, slice: 'w2', description, cases };
  pending.push({ file, content: JSON.stringify(doc, null, 2) + '\n' });
  return cases.length;
}

function recordW2() {
  assertBaselineClean();
  fs.mkdirSync(W2_OUT_DIR, { recursive: true });
  const defs = W2_CASE_DEFS;
  const bucketFor = (d) => d.fixture || 'experiment_crud';
  const buckets = {};
  for (const d of defs) {
    if (!buckets[bucketFor(d)]) buckets[bucketFor(d)] = [];
    buckets[bucketFor(d)].push(d);
  }
  const recorded = {};
  for (const [fixture, list] of Object.entries(buckets)) {
    const built = list.map((d) => w2BuildCase(d));
    const children = built.map((b) => b.child);
    const results = children.length ? w2RunGroup(Object.assign({}, FAKE_DB_BOOT), children) : {};
    for (const b of built) recorded[b.child.id] = { built: b, result: results[b.child.id] || null };
  }
  const fixtureBuckets = {};
  for (const d of defs) {
    const { built, result } = recorded[d.id];
    if (!result) throw new Error(`missing w2 child result for ${d.id}`);
    const caseObj = built.caseObj;
    if (d.rustExpect) {
      caseObj.expect = w2ExpectFromManual(d, d.rustExpect);
      caseObj.js_baseline = {
        status: result.status,
        json: (() => { try { return JSON.parse(result.body_text); } catch (e) { return result.body_text; } })(),
        db_calls: result.db_calls || [],
      };
      caseObj.divergence = d.divergence;
    } else {
      caseObj.expect = w2ExpectFromChild(result);
      if (d.divergence) {
        caseObj.divergence = d.divergence;
        caseObj.js_baseline = {
          status: result.status,
          json: (() => { try { return JSON.parse(result.body_text); } catch (e) { return result.body_text; } })(),
        };
      }
    }
    if (!fixtureBuckets[bucketFor(d)]) fixtureBuckets[bucketFor(d)] = [];
    fixtureBuckets[bucketFor(d)].push(caseObj);
  }
  const pending = [];
  const counts = {};
  for (const [fixture, cases] of Object.entries(fixtureBuckets)) {
    const file = `${fixture}.json`;
    counts[file] = writeW2Fixture(file, `w2-${fixture}`, `W2 ${fixture}`, cases, pending);
  }
  if (CHECK_MODE) {
    let ok = true;
    for (const { file, content } of pending) {
      const target = path.join(W2_OUT_DIR, file);
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== content) {
        console.error(`fixture diff: w2/${file}`);
        ok = false;
      }
    }
    console.log(JSON.stringify({ ok, check: true, outDir: path.relative(ROOT, W2_OUT_DIR), counts }));
    if (!ok) process.exit(1);
  } else {
    for (const { file, content } of pending) {
      fs.writeFileSync(path.join(W2_OUT_DIR, file), content);
    }
    console.log(JSON.stringify({ ok: true, outDir: path.relative(ROOT, W2_OUT_DIR), counts }));
  }
}

// W2 case definitions are appended below by the harness.
const W2_CASE_DEFS = buildW2Cases();

function buildW2Cases() {
  const defs = [];
  const add = (d) => { defs.push(d); return d; };
  const okPack = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'pack-ok',
    description: 'test pack',
    version: 1,
    definition: {
      buyLegs: [{ condition: 'tokenAgeSec >= 0', signalGate: { maxTriggers: 1 } }],
      sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
      modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' },
    },
  };
  const ptPack = Object.assign({}, okPack, {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'pack-pt',
    definition: Object.assign({}, okPack.definition, {
      modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' },
    }),
  });
  const badPack = Object.assign({}, okPack, {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'pack-bad',
    definition: { buyLegs: [], sellLegs: [] },
  });
  const baseExp = (over = {}) => Object.assign({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    experiment_name: 'exp-a',
    experiment_description: 'desc-a',
    status: 'stopped',
    config: { name: 'exp-a', platform: 'fourmeme' },
    stats: null,
    trading_mode: 'virtual',
    strategy_type: 'fourmeme_earlyreturn',
    blockchain: 'bsc',
    kline_type: '1m',
    started_at: '2026-12-25T00:00:00.000Z',
    stopped_at: '2026-12-25T00:05:00.000Z',
    created_at: '2026-12-25T00:00:00.000Z',
    updated_at: '2026-12-25T00:00:00.000Z',
  }, over);
  const throwPack = Object.assign({}, okPack, {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'pack-throw',
    definition: {
      buyLegs: [{ condition: 'tokenAgeSec >= 0', cheatCheckCondition: { toString: 1 } }],
      sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
    },
  });
  const repo = () => ({ strategy_library: [okPack, ptPack, badPack] });
  const post = (id, body, extra = {}) => Object.assign({
    id, method: 'POST', path: '/api/experiments', fixture: 'create_experiment_validation',
    body, state: repo(),
  }, extra);
  const EXP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const EXP2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const PROBE_TABLES = [
    ['strategy_signals', 'experiment_id'], ['trades', 'experiment_id'],
    ['experiment_tokens', 'experiment_id'], ['portfolio_snapshots', 'experiment_id'],
    ['token_monitoring_pool', 'experiment_id'], ['narrative_analysis_rounds', 'experiment_id'],
    ['experiment_events', 'experiment_id'], ['token_holders', 'experiment_id'],
    ['early_participant_trades', 'experiment_id'], ['experiment_time_series_data', 'experiment_id'],
    ['token_position_analyses', 'experiment_id'], ['manual_trade_requests', 'experiment_id'],
    ['wss_price_ticks', 'experiment_id'], ['cheat_detection', 'source_experiment_id'],
  ];
  const probe = (t, c, id) => ({ table: t, op: 'count_head', columns: '*', filters: [['eq', c, id]], count: 'exact', body: null });
  const probesFor = (id) => PROBE_TABLES.map(([t, c]) => probe(t, c, id));
  const loadCall = (id) => ({ table: 'experiments', op: 'select', columns: '*', filters: [['eq', 'id', id]], single: 'single', body: null });
  const delCall = (id) => ({ table: 'experiments', op: 'delete', filters: [['eq', 'id', id]], body: null });
  const listCall = () => ({ table: 'experiments', op: 'select', columns: '*', filters: [['order', 'created_at', 'desc'], ['order', 'id', 'asc']], limit: 1000, body: null });
  const DYN = '[object Object]';
  const TRADE_BASE = {
    id: 't1', experiment_id: EXP, signal_id: 's1', token_address: '0xtokenA', token_symbol: 'TKA',
    token_id: 'tid1', chain: 'bsc', trade_direction: 'buy', trade_status: 'success',
    input_currency: 'BNB', output_currency: 'TKA', input_amount: '1.5', output_amount: '100',
    unit_price: '0.015', success: true, is_virtual_trade: true,
    error_message: 'SHOULD_DROP', tx_hash: '0xSHOULD_DROP', gas_used: 123, gas_price: '456',
    metadata: { note: 'm' }, created_at: '2026-12-25T00:00:10.000Z', executed_at: '2026-12-25T00:00:11.000Z',
  };
  const SIG_BASE = {
    id: 's1', experiment_id: EXP, token_address: '0xtokenA', token_symbol: 'TKA', chain: 'bsc',
    signal_type: 'BUY', action: 'buy', confidence: '0.8', reason: 'r',
    metadata: { execution_reason: 'negative_dev', execution_status: 'failed', executed_at: '2026-12-25T00:00:12.000Z' },
    executed: true, created_at: '2026-12-25T00:00:05.000Z',
  };

  // ===================== GET /api/experiments =====================
  add({ id: 'w2-experiments-list-basic', method: 'GET', path: '/api/experiments', query: {},
    state: { experiments: [baseExp(), baseExp({ id: EXP2, experiment_name: 'exp-b', created_at: '2026-12-24T00:00:00.000Z', status: 'running' })] } });
  add({ id: 'w2-experiments-list-filters', method: 'GET', path: '/api/experiments', query: { status: 'stopped', mode: 'virtual', blockchain: 'bsc', limit: '1', offset: '1' },
    state: { experiments: [baseExp(), baseExp({ id: EXP2, status: 'running' })] } });
  add({ id: 'w2-experiments-list-tradingMode-alias', method: 'GET', path: '/api/experiments', query: { tradingMode: 'live' },
    state: { experiments: [baseExp({ trading_mode: 'live' })] } });
  add({ id: 'w2-experiments-list-virtual-id', method: 'GET', path: '/api/experiments', query: { virtualExpId: EXP },
    state: { experiments: [baseExp(), baseExp({ id: EXP2, trading_mode: 'backtest', config: { backtest: { sourceExperimentId: EXP } } })] } });
  add({ id: 'w2-experiments-list-limit-quirks', method: 'GET', path: '/api/experiments', query: { limit: '0', offset: '-5' },
    state: { experiments: [baseExp()] } });
  add({ id: 'w2-experiments-list-virtual-invalid', method: 'GET', path: '/api/experiments', query: { virtualExpId: 'bad id' },
    state: { experiments: [] } });
  add({ id: 'w2-experiments-list-db-error', method: 'GET', path: '/api/experiments', query: {},
    state: {}, errors: { 'experiments.select': { message: 'boom-list', code: 'XX000' } } });

  // ===================== GET /api/experiment/:id =====================
  add({ id: 'w2-experiment-get-ok', method: 'GET', path: `/api/experiment/${EXP}`,
    state: { experiments: [baseExp({ config: { name: 'exp-a', wallet: { address: '0xabc', privateKey: 'secret' } } })] } });
  add({ id: 'w2-experiment-get-no-stopped', method: 'GET', path: `/api/experiment/${EXP}`,
    state: { experiments: [baseExp({ started_at: null, stopped_at: null, experiment_description: null, config: null })] } });
  add({ id: 'w2-experiment-get-not-found', method: 'GET', path: '/api/experiment/missing',
    state: { experiments: [] } });
  add({ id: 'w2-experiment-get-db-error', method: 'GET', path: '/api/experiment/x',
    state: {}, errors: { 'experiments.select': { message: 'boom-get', code: 'XX000' } } });

  // ===================== POST /api/experiments =====================
  add(post('w2-create-missing-body', null, { body: undefined, fixture: 'create_experiment_validation' }));
  add(post('w2-create-platform-gang', { platform: 'gang', trading_mode: 'virtual', experiment_name: 'g', strategy: { strategyId: okPack.id }, initial_balance: 100 },
    { rustExpect: { status: 400, json: { success: false, error: 'platform=gang 已停用且不在 Gate 0 迁移范围（可选 fourmeme / flap / both）' }, db_calls: [] }, divergence: 'DIV-M6-003' }));
  add(post('w2-create-platform-invalid', { platform: 'solana', trading_mode: 'virtual', strategy: { strategyId: okPack.id } },
    { rustExpect: { status: 400, json: { success: false, error: '不支持的 platform: solana（可选 fourmeme / flap / both）' }, db_calls: [] }, divergence: 'DIV-M6-003' }));
  add(post('w2-create-platform-falsy-default', { platform: '', trading_mode: 'virtual', experiment_name: 'n', strategy: { strategyId: okPack.id } }));
  add(post('w2-create-missing-strategy', { trading_mode: 'virtual', experiment_name: 'n' }, { state: {} }));
  add(post('w2-create-old-shape-buy', { trading_mode: 'virtual', experiment_name: 'n', strategy: { buyStrategies: [{}] } }, { state: {} }));
  add(post('w2-create-old-shape-sell', { trading_mode: 'virtual', experiment_name: 'n', strategy: { sellStrategies: [{}] } }, { state: {} }));
  add(post('w2-create-old-shape-libraryRefs', { trading_mode: 'virtual', experiment_name: 'n', strategy: { libraryRefs: [] } }, { state: {} }));
  add(post('w2-create-bad-strategy-id-type', { trading_mode: 'virtual', experiment_name: 'n', strategy: { strategyId: 123 } }, { state: {} }));
  add(post('w2-create-bad-strategy-id-shape', { trading_mode: 'virtual', experiment_name: 'n', strategy: { strategyId: 'not-uuid' } }, { state: {} }));
  add(post('w2-create-strategy-not-found', { trading_mode: 'virtual', experiment_name: 'n', strategy: { strategyId: okPack.id } }, { state: {} }));
  add(post('w2-create-strategy-db-error', { trading_mode: 'virtual', experiment_name: 'n', strategy: { strategyId: okPack.id } }, { state: {}, errors: { 'strategy_library.select': { message: 'lib-boom', code: 'XX000' } } }));
  add(post('w2-create-pack-definition-invalid', { trading_mode: 'virtual', experiment_name: 'n', strategy: { strategyId: badPack.id } }));
  add(post('w2-create-virtual-ok', { experiment_name: 'new-exp', experiment_description: 'd', trading_mode: 'virtual', initial_balance: '250', strategy: { strategyId: okPack.id, tradeAmount: 0.25 } }));
  add(post('w2-create-virtual-object-init', { experiment_name: 'v2', trading_mode: 'virtual', virtual: { initialBalance: '77' }, strategy: { strategyId: okPack.id, tradeAmount: '0.3' } }));
  add(post('w2-create-virtual-tradeAmount-zero', { experiment_name: 'v3', trading_mode: 'virtual', initial_balance: 0, strategy: { strategyId: okPack.id, tradeAmount: 0 } }));
  add(post('w2-create-save-db-error-200', { experiment_name: 'new-exp', trading_mode: 'virtual', strategy: { strategyId: okPack.id } }, { errors: { 'experiments.upsert': { message: 'save-boom', code: 'XX000' } } }));
  add(post('w2-create-save-started-at-null-epoch', { experiment_name: 'epoch-exp', trading_mode: 'virtual', strategy: { strategyId: okPack.id } },
    { responses: { 'experiments.upsert': [{
      id: '00000000-0000-4000-8000-000000000001', experiment_name: 'epoch-exp', experiment_description: 'Fourmeme virtual trading experiment',
      status: 'initializing', config: {}, stats: null, trading_mode: 'virtual', strategy_type: 'fourmeme_earlyreturn',
      blockchain: 'bsc', kline_type: '1m', started_at: null, stopped_at: null,
      created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }] } }));
  add(post('w2-create-save-stopped-at-row', { experiment_name: 'stopped-row', trading_mode: 'virtual', strategy: { strategyId: okPack.id } },
    { responses: { 'experiments.upsert': [{
      id: '00000000-0000-4000-8000-000000000001', experiment_name: 'stopped-row', experiment_description: 'Fourmeme virtual trading experiment',
      status: 'initializing', config: {}, stats: null, trading_mode: 'virtual', strategy_type: 'fourmeme_earlyreturn',
      blockchain: 'bsc', kline_type: '1m', started_at: '2026-12-25T00:00:00.000Z', stopped_at: '2026-12-25T00:01:00.000Z',
      created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }] } }));
  add(post('w2-create-missing-trading-mode-no-name', { strategy: { strategyId: okPack.id } }));
  add(post('w2-create-missing-trading-mode-with-name', { experiment_name: 'n', strategy: { strategyId: okPack.id } }));
  add(post('w2-create-trading-mode-null-with-name', { experiment_name: 'n', trading_mode: null, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-trading-mode-number-no-name', { trading_mode: 5, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-trading-mode-number-with-name', { experiment_name: 'n', trading_mode: 5, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-invalid-trading-mode-with-name', { experiment_name: 'n', trading_mode: 'foo', strategy: { strategyId: okPack.id } }));
  add(post('w2-create-bad-kline-type', { experiment_name: 'n', trading_mode: 'virtual', kline_type: '2m', strategy: { strategyId: okPack.id } }));
  add(post('w2-create-no-name-fallback', { trading_mode: 'virtual', strategy: { strategyId: okPack.id } }));
  add(post('w2-create-retired-stallclose-null', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, stallClose: null }));
  add(post('w2-create-retired-burst', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, burstCooldown: {} }));
  add(post('w2-create-adv-stopLoss-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, stopLoss: [] }));
  add(post('w2-create-adv-tpaGate-ok', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, stopLoss: { scanIntervalSec: 10 }, tpaGate: { lines: { scoreThr: 1.5 } } }));
  add(post('w2-create-gangWs-ignored', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, gangWs: { narrativeRetry: { enabled: true } } },
    { rustExpect: { status: 200, json: { success: true, data: {
      id: '00000000-0000-4000-8000-000000000001', experimentName: 'n', experimentDescription: 'Fourmeme virtual trading experiment',
      status: 'initializing', config: { name: 'n', blockchain: 'bsc', platform: 'fourmeme', kline_type: '1m',
        virtual: { initialBalance: 100, tradeAmount: 0.1 }, strategyId: okPack.id },
      stats: null, tradingMode: 'virtual', strategyType: 'fourmeme_earlyreturn', blockchain: 'bsc', klineType: '1m',
      startedAt: '2026-12-25T00:00:00.000Z', createdAt: '2026-12-25T00:00:00.000Z', duration: 0, isRunning: false, isCompleted: false } },
      db_calls: [
        { table: 'strategy_library', op: 'select', columns: 'id, name, description, definition, version, created_at, updated_at', filters: [['eq', 'id', okPack.id]], single: 'single', body: null },
        { table: 'experiments', op: 'upsert', columns: '*', filters: [], single: 'single', body: {
          id: '00000000-0000-4000-8000-000000000001', experiment_name: 'n', experiment_description: 'Fourmeme virtual trading experiment',
          status: 'initializing', config: { name: 'n', blockchain: 'bsc', platform: 'fourmeme', kline_type: '1m',
            virtual: { initialBalance: 100, tradeAmount: 0.1 }, strategyId: okPack.id },
          stats: null, trading_mode: 'virtual', strategy_type: 'fourmeme_earlyreturn', blockchain: 'bsc', kline_type: '1m',
          started_at: '2026-12-25T00:00:00.000Z', stopped_at: null, created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' } },
      ] }, divergence: 'DIV-M6-003' }));
  // ws nested validation
  add(post('w2-create-narrativeRetry-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { narrativeRetry: [] } }));
  add(post('w2-create-narrativeRetry-enabled', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { narrativeRetry: { enabled: 'yes' } } }));
  add(post('w2-create-narrativeRetry-interval', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, flapWs: { narrativeRetry: { intervalMs: 999 } } }));
  add(post('w2-create-narrativeRetry-max', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { narrativeRetry: { maxAnalyses: 0 } } }));
  add(post('w2-create-narrativeRetry-window', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { narrativeRetry: { windowSec: 10 } } }));
  add(post('w2-create-narrativeRetry-noCorpus', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { narrativeRetry: { noCorpusMaxAnalyses: 51 } } }));
  add(post('w2-create-observationSignals-enabled', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { observationSignals: { enabled: 1 } } }));
  add(post('w2-create-observationSignals-ok', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { observationSignals: { enabled: true, maxPerToken: 3, intervalMs: 60000, marketCapThreshold: 12000 } } }));
  add(post('w2-create-cheatCheck-enabled', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: { enabled: true } } }));
  add(post('w2-create-cheatCheck-actFrontGate-zero', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: { actFrontGate: 0 } } }));
  add(post('w2-create-cheatCheck-gate-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: { gate: [] } } }));
  add(post('w2-create-cheatCheck-gate-await', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: { gate: { awaitMs: 500 } } } }));
  add(post('w2-create-cheatCheck-alwaysRecheck', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: { gate: { alwaysRecheck: 'x' } } } }));
  add(post('w2-create-cheatCheck-ok-and-buySignal', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: { gate: { awaitMs: 5000, alwaysRecheck: true } }, buySignalCooldownMs: 1000 } }));
  add(post('w2-create-buySignal-bad', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: {}, buySignalCooldownMs: -1 } }));
  add(post('w2-create-buySignal-no-cheatCheck-skipped', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { buySignalCooldownMs: -1 } }));
  add(post('w2-create-bp-enabled', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: {}, buyPointCheck: { enabled: true } } }));
  add(post('w2-create-bp-factorCheck-enabled', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: {}, buyPointCheck: { factorCheck: { enabled: false } } } }));
  add(post('w2-create-bp-non-object', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: {}, buyPointCheck: 'x' } }));
  // strategy fields N7 + pointTypes
  add(post('w2-create-strategy-fields-write', { experiment_name: 'n', trading_mode: 'virtual',
    strategy: { strategyId: okPack.id, tradeAmount: '3.5', positionManagement: { perCardBNB: '0.05' }, stats: { a: 1 }, contractRiskCheck: true, eventRecording: null, permanentBlockCondition: { x: 1 } } }));
  add(post('w2-create-strategy-fields-falsy-skip', { experiment_name: 'n', trading_mode: 'virtual',
    strategy: { strategyId: okPack.id, tradeAmount: 0, positionManagement: { perCardBNB: 0 }, stats: '', contractRiskCheck: 0, eventRecording: 0, permanentBlockCondition: false } }));
  add(post('w2-create-positionManagement-bad', { experiment_name: 'n', trading_mode: 'virtual',
    strategy: { strategyId: okPack.id, positionManagement: { perCardBNB: 'abc' } } }));
  add(post('w2-create-pointTypes-ok', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: ptPack.id }, pointTypes: { active: { normal: true } } }));
  add(post('w2-create-pointTypes-invalid-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: ptPack.id }, pointTypes: [] }));
  add(post('w2-create-pointTypes-pack-no-module', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, pointTypes: { active: { normal: true } } }));
  add(post('w2-create-pointTypes-null-skipped', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, pointTypes: null }));
  // backtest channels
  add(post('w2-create-backtest-source', { experiment_name: 'bt-src', trading_mode: 'backtest', backtest: { sourceExperimentId: EXP, initialBalance: 50 }, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-backtest-window-missing', { experiment_name: 'bt-w', trading_mode: 'backtest', backtest: { startTime: '2026-12-01T00:00:00Z' }, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-backtest-window-invalid', { experiment_name: 'bt-w', trading_mode: 'backtest', backtest: { startTime: 'not-a-date', endTime: '2026-12-02T00:00:00Z' }, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-backtest-window-order', { experiment_name: 'bt-w', trading_mode: 'backtest', backtest: { startTime: '2026-12-02T00:00:00Z', endTime: '2026-12-01T00:00:00Z' }, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-backtest-window-ok', { experiment_name: 'bt-w', trading_mode: 'backtest', initial_balance: '120', backtest: { startTime: '2026-12-01T00:00:00Z', endTime: '2026-12-02T00:00:00Z' }, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-backtest-case-empty', { experiment_name: 'bt-c', trading_mode: 'backtest', backtest: { caseCollectionId: 'col-1' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { case_collections: [{ id: 'col-1', name: 'c1', description: '', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }], case_collection_tokens: [] }) }));
  add(post('w2-create-backtest-case-not-found', { experiment_name: 'bt-c', trading_mode: 'backtest', backtest: { caseCollectionId: 'col-x' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { case_collections: [] }) }));
  add(post('w2-create-backtest-case-unsynced', { experiment_name: 'bt-c', trading_mode: 'backtest', backtest: { caseCollectionId: 'col-1' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), {
      case_collections: [{ id: 'col-1', name: 'c1', description: '', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }],
      case_collection_tokens: [
        { id: '1', collection_id: 'col-1', token_address: '0xa', sync_state: 'pending', added_at: '2026-01-01T00:00:00Z' },
        { id: '2', collection_id: 'col-1', token_address: '0xb', sync_state: 'synced', added_at: '2026-01-02T00:00:00Z' },
        { id: '3', collection_id: 'col-1', token_address: '0xc', sync_state: 'failed', added_at: '2026-01-03T00:00:00Z' },
      ] }) }));
  add(post('w2-create-backtest-case-partial-ok', { experiment_name: 'bt-c', trading_mode: 'backtest', backtest: { caseCollectionId: 'col-1', allowPartialCaseSync: true, ignoreLaunchPriceBnb: true, startTime: '2026-12-01T00:00:00Z', endTime: '2026-12-02T00:00:00Z', initialBalance: 55 }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), {
      case_collections: [{ id: 'col-1', name: 'c1', description: '', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }],
      case_collection_tokens: [{ id: '1', collection_id: 'col-1', token_address: '0xa', sync_state: 'pending', added_at: '2026-01-01T00:00:00Z' }] }) }));
  add(post('w2-create-backtest-case-bad-time-ignored', { experiment_name: 'bt-c', trading_mode: 'backtest', backtest: { caseCollectionId: 'col-1', startTime: 'not-a-date', ignoreLaunchPriceBnb: 1 }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), {
      case_collections: [{ id: 'col-1', name: 'c1', description: '', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }],
      case_collection_tokens: [{ id: '1', collection_id: 'col-1', token_address: '0xa', sync_state: 'synced', added_at: '2026-01-01T00:00:00Z' }] }) }));
  add(post('w2-create-backtest-case-time-order', { experiment_name: 'bt-c', trading_mode: 'backtest', backtest: { caseCollectionId: 'col-1', startTime: '2026-12-02T00:00:00Z', endTime: '2026-12-01T00:00:00Z' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), {
      case_collections: [{ id: 'col-1', name: 'c1', description: '', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }],
      case_collection_tokens: [{ id: '1', collection_id: 'col-1', token_address: '0xa', sync_state: 'synced', added_at: '2026-01-01T00:00:00Z' }] }) }));
  // live branches
  add(post('w2-create-live-no-wallet', { experiment_name: 'lv', trading_mode: 'live', strategy: { strategyId: okPack.id } }));
  add(post('w2-create-live-address-only', { experiment_name: 'lv', trading_mode: 'live', wallet: { address: '0xabc' }, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-live-executor-not-found', { experiment_name: 'lv', trading_mode: 'live', wallet: { executorId: 'ex-1' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { executors: [] }) }));
  add(post('w2-create-live-executor-chain', { experiment_name: 'lv', trading_mode: 'live', wallet: { executorId: 'ex-1' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { executors: [{ id: 'ex-1', name: 'e', address: '0xAAA', blockchain: 'eth' }] }) }));
  add(post('w2-create-live-executor-addr-mismatch', { experiment_name: 'lv', trading_mode: 'live', wallet: { executorId: 'ex-1', address: '0xbbb' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { executors: [{ id: 'ex-1', name: 'e', address: '0xAAA', blockchain: 'bsc' }] }) }));
  add(post('w2-create-live-executor-ok', { experiment_name: 'lv', trading_mode: 'live', wallet: { executorId: 'ex-1', address: '0xaaa' }, reserveNative: '0.2', maxPositionTokens: '3', strategy: { strategyId: okPack.id, live: { slippageTolerance: 25, maxGasPrice: 12 } } },
    { state: Object.assign(repo(), { executors: [{ id: 'ex-1', name: 'e', address: '0xAAA', blockchain: 'bsc' }] }) }));
  add(post('w2-create-live-flap-ok', { experiment_name: 'lvf', platform: 'flap', trading_mode: 'live', wallet: { executorId: 'ex-1' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { executors: [{ id: 'ex-1', name: 'e', address: '0xAAA', blockchain: 'bsc' }] }) }));
  add(post('w2-create-live-reuse-no-source', { experiment_name: 'lv', trading_mode: 'live', wallet: { reuseExperimentId: EXP }, strategy: { strategyId: okPack.id } }, { state: repo() }));
  add(post('w2-create-live-reuse-no-wallet', { experiment_name: 'lv', trading_mode: 'live', wallet: { reuseExperimentId: EXP }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { experiments: [baseExp({ config: { name: 'x' } })] }) }));
  add(post('w2-create-live-reuse-mismatch', { experiment_name: 'lv', trading_mode: 'live', wallet: { reuseExperimentId: EXP, address: '0xbbb' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { experiments: [baseExp({ config: { wallet: { address: '0xAAA', privateKey: 'cipher' } } })] }) }));
  add(post('w2-create-live-reuse-ok', { experiment_name: 'lv', trading_mode: 'live', wallet: { reuseExperimentId: EXP, address: '0xaaa' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { experiments: [baseExp({ config: { wallet: { address: '0xAAA', privateKey: 'cipher' } } })] }) }));
  add(post('w2-create-live-reuse-load-error', { experiment_name: 'lv', trading_mode: 'live', wallet: { reuseExperimentId: EXP }, strategy: { strategyId: okPack.id } },
    { state: repo(), errors: { 'experiments.select': { message: 'load-boom', code: 'XX000' } } }));
  add(post('w2-create-live-privateKey-missing-env', { experiment_name: 'lv', trading_mode: 'live', wallet: { address: '0xabc', privateKey: '0x0123456789abcdef' }, strategy: { strategyId: okPack.id } },
    { rustExpect: { status: 500, json: { success: false, error: '未设置 ENCRYPTION_KEY，无法加密敏感数据（请在 config/.env 配置固定密钥）' }, db_calls: [] }, divergence: 'OQ-16' }));
  add(post('w2-create-live-privateKey-encrypted', { experiment_name: 'lv', trading_mode: 'live', wallet: { address: '0xabc', privateKey: '0x0123456789abcdef' }, strategy: { strategyId: okPack.id } },
    { env: { ENCRYPTION_KEY: 'test-encryption-key-fixed' } }));
  add(post('w2-create-live-privateKey-nonstring', { experiment_name: 'lv', trading_mode: 'live', wallet: { address: '0xabc', privateKey: 123 }, strategy: { strategyId: okPack.id } },
    { env: { ENCRYPTION_KEY: 'test-encryption-key-fixed' } }));

  // ===================== PUT /api/experiment/:id =====================
  add({ id: 'w2-put-experiment-ok-no-error', method: 'PUT', path: `/api/experiment/${EXP}`, body: { experiment_name: 'renamed', experiment_description: 'nd' },
    state: { experiments: [baseExp()] } });
  add({ id: 'w2-put-experiment-config-null-db-error', method: 'PUT', path: `/api/experiment/${EXP}`, body: { experiment_name: 'renamed', experiment_description: 'nd' },
    state: { experiments: [baseExp()] }, errors: { 'experiments.update': { message: 'null value in column "config" of relation "experiments" violates not-null constraint', code: '23502' } } });
  add({ id: 'w2-put-experiment-not-found', method: 'PUT', path: '/api/experiment/missing', body: { experiment_name: 'x' },
    state: { experiments: [] } });
  add({ id: 'w2-put-experiment-missing-body', method: 'PUT', path: `/api/experiment/${EXP}`, state: { experiments: [baseExp()] } });
  add({ id: 'w2-put-experiment-exists-db-error', method: 'PUT', path: `/api/experiment/${EXP}`, body: { experiment_name: 'x' },
    state: { experiments: [baseExp()] }, errors: { 'experiments.select': { message: 'exists-boom', code: 'XX000' } } });

  // ===================== PUT name / status =====================
  add({ id: 'w2-put-name-ok', method: 'PUT', path: `/api/experiment/${EXP}/name`, body: { experimentName: '  trimmed  ' },
    state: { experiments: [baseExp()] } });
  add({ id: 'w2-put-name-not-found', method: 'PUT', path: '/api/experiment/missing/name', body: { experimentName: 'ok' }, state: {} });
  add({ id: 'w2-put-name-invalid-type', method: 'PUT', path: `/api/experiment/${EXP}/name`, body: { experimentName: 5 }, state: {} });
  add({ id: 'w2-put-name-empty', method: 'PUT', path: `/api/experiment/${EXP}/name`, body: { experimentName: '   ' }, state: {} });
  add({ id: 'w2-put-name-too-long', method: 'PUT', path: `/api/experiment/${EXP}/name`, body: { experimentName: 'x'.repeat(101) }, state: {} });
  add({ id: 'w2-put-name-missing-body', method: 'PUT', path: `/api/experiment/${EXP}/name`, state: {} });
  add({ id: 'w2-put-name-db-error', method: 'PUT', path: `/api/experiment/${EXP}/name`, body: { experimentName: 'ok' }, state: {}, errors: { 'experiments.update': { message: 'name-boom', code: 'XX000' } } });
  add({ id: 'w2-put-status-running', method: 'PUT', path: `/api/experiment/${EXP}/status`, body: { status: 'running' }, state: { experiments: [baseExp()] } });
  add({ id: 'w2-put-status-stopped', method: 'PUT', path: `/api/experiment/${EXP}/status`, body: { status: 'stopped' }, state: { experiments: [baseExp()] } });
  add({ id: 'w2-put-status-other', method: 'PUT', path: `/api/experiment/${EXP}/status`, body: { status: 'weird' }, state: { experiments: [baseExp()] } });
  add({ id: 'w2-put-status-missing-key', method: 'PUT', path: `/api/experiment/${EXP}/status`, body: {}, state: { experiments: [baseExp()] } });
  add({ id: 'w2-put-status-missing-body', method: 'PUT', path: `/api/experiment/${EXP}/status`, state: {} });
  add({ id: 'w2-put-status-db-error', method: 'PUT', path: `/api/experiment/${EXP}/status`, body: { status: 'stopped' }, state: {}, errors: { 'experiments.update': { message: 'st-boom', code: 'XX000' } } });

  // ===================== GET /api/stats =====================
  add({ id: 'w2-system-stats', method: 'GET', path: '/api/stats', state: { experiments: [
    baseExp(), baseExp({ id: EXP2, status: 'running', trading_mode: 'live', blockchain: 'bsc' }),
  ] } });
  add({ id: 'w2-system-stats-error', method: 'GET', path: '/api/stats', state: {}, errors: { 'experiments.select': { message: 'stats-boom', code: 'XX000' } } });

  // ===================== analyze-all / PUT stats =====================
  const tradesFifo = [
    Object.assign({}, TRADE_BASE, { id: 't1', token_address: '0xA', created_at: '2026-12-25T00:00:01.000Z', trade_direction: 'buy', input_amount: '1', output_amount: '100', executed_at: '2026-12-25T00:00:01.000Z' }),
    Object.assign({}, TRADE_BASE, { id: 't2', token_address: '0xA', created_at: '2026-12-25T00:00:02.000Z', trade_direction: 'sell', input_amount: '50', output_amount: '2', executed_at: '2026-12-25T00:00:02.000Z' }),
    Object.assign({}, TRADE_BASE, { id: 't3', token_address: '0xB', created_at: '2026-12-25T00:00:03.000Z', trade_direction: 'buy', input_amount: '2', output_amount: '200', executed_at: '2026-12-25T00:00:03.000Z' }),
  ];
  add({ id: 'w2-analyze-all-mixed', method: 'POST', path: '/api/experiments/analyze-all', fixture: 'experiment_crud',
    state: { experiments: [
      baseExp({ id: EXP, status: 'stopped', stats: { tokenCount: 2 } }),
      baseExp({ id: EXP2, status: 'running' }),
      baseExp({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', experiment_name: 'exp-c', status: 'stopped' }),
    ], trades: tradesFifo } });
  add({ id: 'w2-analyze-all-update-error', method: 'POST', path: '/api/experiments/analyze-all',
    state: { experiments: [baseExp({ id: EXP, status: 'stopped' })], trades: tradesFifo },
    errors: { 'experiments.update': { message: 'upd-boom', code: 'XX000' } } });
  add({ id: 'w2-analyze-all-list-error', method: 'POST', path: '/api/experiments/analyze-all', state: {}, errors: { 'experiments.select': { message: 'list-boom', code: 'XX000' } } });
  add({ id: 'w2-put-stats-ok', method: 'PUT', path: `/api/experiment/${EXP}/stats`, state: { experiments: [baseExp()], trades: tradesFifo } });
  add({ id: 'w2-put-stats-empty', method: 'PUT', path: `/api/experiment/${EXP}/stats`, state: { experiments: [baseExp()] } });
  add({ id: 'w2-put-stats-trades-error', method: 'PUT', path: `/api/experiment/${EXP}/stats`, state: {}, errors: { 'trades.select': { message: 'tr-boom', code: 'XX000' } } });
  add({ id: 'w2-put-stats-update-error', method: 'PUT', path: `/api/experiment/${EXP}/stats`, state: { experiments: [baseExp()], trades: tradesFifo },
    errors: { 'experiments.update': { message: 'stats-save-boom', code: 'XX000' } } });

  // ===================== blacklist stats =====================
  const wallets = [
    { id: 'w1', address: '0xBBB', category: 'dev', chain: 'bsc' },
    { id: 'w2', address: '0xccc', category: 'pump_group', chain: 'bsc' },
    { id: 'w3', address: '0xddd', category: 'negative_holder', chain: 'eth' },
    { id: 'w4', address: '0xEEE', category: 'good_holder', chain: 'bsc' },
  ];
  const holders = [
    { experiment_id: EXP, token_address: '0xtok1', holder_data: { holders: [{ address: '0xbbb' }, { address: '0xccc' }, { address: '0xeee' }] } },
    { experiment_id: EXP, token_address: '0xtok1', holder_data: { holders: [{ address: '0xBBB' }] } },
    { experiment_id: EXP, token_address: '0xtok2', holder_data: { holders: [{ address: '0x999' }] } },
  ];
  add({ id: 'w2-holder-blacklist-stats', method: 'GET', path: `/api/experiment/${EXP}/holder-blacklist-stats`,
    state: { experiments: [baseExp()], wallets, token_holders: holders } });
  add({ id: 'w2-holder-blacklist-stats-all-chain', method: 'GET', path: `/api/experiment/${EXP}/holder-blacklist-stats`,
    state: { experiments: [baseExp({ blockchain: 'all' })], wallets, token_holders: holders } });
  add({ id: 'w2-holder-blacklist-stats-redirect', method: 'GET', path: `/api/experiment/${EXP}/holder-blacklist-stats`,
    state: { experiments: [baseExp({ config: { backtest: { sourceExperimentId: EXP2 } } })],
      wallets, token_holders: [{ token_address: '0xx', holder_data: { holders: [{ address: '0xeee' }] } }, { token_address: '0xs', experiment_id: EXP2, holder_data: { holders: [{ address: '0xbbb' }] } }] } });
  add({ id: 'w2-holder-blacklist-stats-whitelist-address-null', method: 'GET', path: `/api/experiment/${EXP}/holder-blacklist-stats`,
    state: { experiments: [baseExp()], wallets: [{ id: 'w1', address: null, category: 'good_holder', chain: 'bsc' }], token_holders: [] } });
  add({ id: 'w2-holder-blacklist-stats-blacklist-address-null', method: 'GET', path: `/api/experiment/${EXP}/holder-blacklist-stats`,
    state: { experiments: [baseExp()], wallets: [{ id: 'w1', address: null, category: 'dev', chain: 'bsc' }], token_holders: [] } });
  add({ id: 'w2-holder-blacklist-stats-blacklist-address-missing', method: 'GET', path: `/api/experiment/${EXP}/holder-blacklist-stats`,
    state: { experiments: [baseExp()], wallets: [{ id: 'w1', category: 'dev', chain: 'bsc' }], token_holders: [] } });
  add({ id: 'w2-holder-blacklist-stats-experiment-error', method: 'GET', path: `/api/experiment/${EXP}/holder-blacklist-stats`,
    state: { wallets, token_holders: holders }, errors: { 'experiments.select': { message: 'exp-boom', code: 'XX000' } } });

  const earlySignals = [
    { experiment_id: EXP, token_address: '0xT1', action: 'buy', metadata: { preBuyCheckFactors: { earlyTraderUniqueParticipants: 5, earlyTraderBlacklistCount: 2, earlyTraderWhitelistCount: 1 } } },
    { experiment_id: EXP, token_address: '0xT1', action: 'buy', metadata: { preBuyCheckFactors: { earlyTraderUniqueParticipants: 9, earlyTraderBlacklistCount: 5, earlyTraderWhitelistCount: 0 } } },
    { experiment_id: EXP, token_address: '0xT2', action: 'buy', metadata: { preBuyCheckFactors: { earlyTraderUniqueParticipants: 3, earlyTraderBlacklistCount: 5, earlyTraderWhitelistCount: 2 } } },
    { experiment_id: EXP, token_address: '0xT2', action: 'buy', metadata: { preBuyCheckFactors: { earlyTraderUniqueParticipants: 7, earlyTraderBlacklistCount: 2, earlyTraderWhitelistCount: 3 } } },
    { experiment_id: EXP, token_address: '0xT3', action: 'buy', metadata: {} },
    { experiment_id: EXP, token_address: '0xT4', action: 'buy', metadata: { preBuyCheckFactors: { earlyTraderBlacklistCount: 0 } } },
  ];
  add({ id: 'w2-early-trader-blacklist-b4', method: 'GET', path: `/api/experiment/${EXP}/early-trader-blacklist-stats`,
    state: { experiments: [baseExp()], wallets, strategy_signals: earlySignals } });
  add({ id: 'w2-early-trader-blacklist-redirect', method: 'GET', path: `/api/experiment/${EXP}/early-trader-blacklist-stats`,
    state: { experiments: [baseExp({ config: { backtest: { sourceExperimentId: EXP2 } } })], wallets, strategy_signals: earlySignals } });
  add({ id: 'w2-early-trader-blacklist-query-error', method: 'GET', path: `/api/experiment/${EXP}/early-trader-blacklist-stats`,
    state: { experiments: [baseExp()], wallets, strategy_signals: earlySignals }, errors: { 'strategy_signals.select': { message: 'sig-boom', code: 'XX000' } } });

  // ===================== data read endpoints =====================
  add({ id: 'w2-signals-basic', method: 'GET', path: `/api/experiment/${EXP}/signals`, fixture: 'data_read',
    state: { strategy_signals: [SIG_BASE, Object.assign({}, SIG_BASE, { id: 's2', signal_type: 'SELL', action: 'sell', created_at: '2026-12-25T00:00:06.000Z' })] } });
  const sigMissing = Object.assign({}, SIG_BASE, { id: 's-missing' });
  delete sigMissing.created_at;
  add({ id: 'w2-signals-created-at-falsy', method: 'GET', path: `/api/experiment/${EXP}/signals`, fixture: 'data_read',
    state: { strategy_signals: [
      Object.assign({}, SIG_BASE, { id: 's-null', created_at: null }),
      sigMissing,
      Object.assign({}, SIG_BASE, { id: 's-zero', created_at: 0 }),
    ] } });
  add({ id: 'w2-signals-filters', method: 'GET', path: `/api/experiment/${EXP}/signals`, query: { action: 'buy', signalType: 'BUY', excludeSignalType: 'OBSERVE', tokenAddress: '0xtokenA', limit: '1', offset: '0' }, fixture: 'data_read',
    state: { strategy_signals: [SIG_BASE] } });
  add({ id: 'w2-signals-db-error-200', method: 'GET', path: `/api/experiment/${EXP}/signals`, fixture: 'data_read',
    state: {}, errors: { 'strategy_signals.select': { message: 'sig-boom', code: 'XX000' } } });
  add({ id: 'w2-trades-b3-four-keys-omitted', method: 'GET', path: `/api/experiment/${EXP}/trades`, fixture: 'data_read',
    state: { trades: [TRADE_BASE, Object.assign({}, TRADE_BASE, { id: 't2', executed_at: null, metadata: null, success: false, trade_direction: 'sell', trade_status: 'failed' })] } });
  const tradeMissingStatus = Object.assign({}, TRADE_BASE, { id: 't-missing-status', status: 'success' });
  delete tradeMissingStatus.trade_status;
  add({ id: 'w2-trades-status-only-trade_status', method: 'GET', path: `/api/experiment/${EXP}/trades`, fixture: 'data_read',
    state: { trades: [
      Object.assign({}, TRADE_BASE, { id: 't-null-status', trade_status: null, status: 'failed' }),
      tradeMissingStatus,
    ] } });
  add({ id: 'w2-trades-filters', method: 'GET', path: `/api/experiment/${EXP}/trades`, query: { success: 'true', direction: 'buy', tokenAddress: '0xtokenA', limit: '2', offset: '0' }, fixture: 'data_read',
    state: { trades: [TRADE_BASE, Object.assign({}, TRADE_BASE, { id: 't2', success: false, token_address: '0xother' })] } });
  add({ id: 'w2-trades-success-TRUE-false-filter', method: 'GET', path: `/api/experiment/${EXP}/trades`, query: { success: 'TRUE' }, fixture: 'data_read',
    state: { trades: [TRADE_BASE, Object.assign({}, TRADE_BASE, { id: 't2', success: false })] } });
  add({ id: 'w2-trades-db-error-200', method: 'GET', path: `/api/experiment/${EXP}/trades`, fixture: 'data_read',
    state: {}, errors: { 'trades.select': { message: 'tr-boom', code: 'XX000' } } });
  add({ id: 'w2-point-types-ok', method: 'POST', path: `/api/experiment/${EXP}/signals/point-types`, fixture: 'data_read',
    body: { signalIds: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111'] },
    state: { strategy_signals: [
      { id: '11111111-1111-4111-8111-111111111111', experiment_id: EXP, token_address: '0xA', metadata: { pointType: { type: 'normal', label: '常规', policy: {}, version: 'PT1' } } },
      { id: '22222222-2222-4222-8222-222222222222', experiment_id: EXP, token_address: '0xB', metadata: {} },
    ] } });
  add({ id: 'w2-point-types-invalid', method: 'POST', path: `/api/experiment/${EXP}/signals/point-types`, fixture: 'data_read',
    body: { signalIds: ['not-a-uuid'] }, state: {} });
  add({ id: 'w2-point-types-empty', method: 'POST', path: `/api/experiment/${EXP}/signals/point-types`, fixture: 'data_read',
    body: { signalIds: [] }, state: {} });
  add({ id: 'w2-point-types-missing-body', method: 'POST', path: `/api/experiment/${EXP}/signals/point-types`, fixture: 'data_read', state: {} });
  add({ id: 'w2-point-types-db-error', method: 'POST', path: `/api/experiment/${EXP}/signals/point-types`, fixture: 'data_read',
    body: { signalIds: ['11111111-1111-4111-8111-111111111111'] }, state: {}, errors: { 'strategy_signals.select': { message: 'pt-boom', code: 'XX000' } } });
  add({ id: 'w2-cheat-detections-basic', method: 'GET', path: `/api/experiment/${EXP}/cheat-detections`, fixture: 'data_read',
    state: { cheat_detection: [
      { token_address: '0xA', source_experiment_id: EXP, platform: 'fourmeme', verdict: 'cheat', fail_reason: 'fr', analyzed_at: '2026-12-25T00:00:05.000Z',
        snapshot_digest: { grade: 'cheat', gradeReasons: ['x'], gradeVersion: 'G1', tickCount: 12, capped: true, buyBnb: 1.2, sellBnb: 3, phenomena: { a: 1 }, extLevels: { b: 2 }, activityLevel: 'high', bundledDominance: 0.5, abnormalBehavior: true, participation: 'p', anchors: { c: 3 }, activity: { d: 4 }, famous: ['f'], anchorSellCount: 2 } },
      { token_address: '0xB', source_experiment_id: EXP, platform: null, verdict: 'observed', fail_reason: null, analyzed_at: '2026-12-25T00:00:04.000Z', snapshot_digest: { capped: 'true' } },
      { token_address: '0xC', source_experiment_id: EXP, analyzed_at: '2026-12-25T00:00:03.000Z' },
    ] } });
  add({ id: 'w2-cheat-detections-token-filter', method: 'GET', path: `/api/experiment/${EXP}/cheat-detections`, query: { tokenAddress: '0xA' }, fixture: 'data_read',
    state: { cheat_detection: [{ token_address: '0xA', source_experiment_id: EXP, analyzed_at: '2026-12-25T00:00:05.000Z', snapshot_digest: null }] } });
  add({ id: 'w2-cheat-detections-error', method: 'GET', path: `/api/experiment/${EXP}/cheat-detections`, fixture: 'data_read',
    state: {}, errors: { 'cheat_detection.select': { message: 'cd-boom', code: 'XX000' } } });
  const rejectSignals = [
    { id: 's1', experiment_id: EXP, reason: 'neg', metadata: { execution_status: 'failed', execution_reason: 'negative_dev_hit' } },
    { id: 's2', experiment_id: EXP, reason: 'x', metadata: { execution_status: 'failed', execution_reason: '钱包黑名单拦截' } },
    { id: 's3', experiment_id: EXP, reason: '早期参与者 pretrader 不足', metadata: { execution_status: 'failed' } },
    { id: 's4', experiment_id: EXP, reason: 'dev持仓过高', metadata: { execution_status: 'failed' } },
    { id: 's5', experiment_id: EXP, reason: '大额持仓超标', metadata: { execution_status: 'failed' } },
    { id: 's6', experiment_id: EXP, reason: '预检查失败: x', metadata: { execution_status: 'failed' } },
    { id: 's7', experiment_id: EXP, reason: 'short reason', metadata: { execution_status: 'failed' } },
    { id: 's8', experiment_id: EXP, reason: 'this is a very long rejection reason over thirty chars', metadata: { execution_status: 'failed' } },
    { id: 's9', experiment_id: EXP, reason: 'ignored', metadata: { execution_status: 'success' } },
  ];
  add({ id: 'w2-rejection-stats', method: 'GET', path: `/api/experiment/${EXP}/rejection-stats`, fixture: 'data_read', state: { strategy_signals: rejectSignals } });
  add({ id: 'w2-rejection-stats-db-error-200', method: 'GET', path: `/api/experiment/${EXP}/rejection-stats`, fixture: 'data_read',
    state: {}, errors: { 'strategy_signals.select': { message: 'rej-boom', code: 'XX000' } } });
  add({ id: 'w2-experiment-stats', method: 'GET', path: `/api/experiment/${EXP}/stats`, fixture: 'data_read',
    state: { trades: [TRADE_BASE, Object.assign({}, TRADE_BASE, { id: 't2', success: false, created_at: '2026-12-25T00:00:12.000Z' })], strategy_signals: [SIG_BASE, Object.assign({}, SIG_BASE, { id: 's2', signal_type: 'SELL' })] } });
  add({ id: 'w2-experiment-stats-mixed-errors', method: 'GET', path: `/api/experiment/${EXP}/stats`, fixture: 'data_read',
    state: {}, errors: { 'trades.select': { message: 'x', code: 'XX000' }, 'strategy_signals.select': { message: 'y', code: 'XX000' } } });
  add({ id: 'w2-portfolio-basic', method: 'GET', path: `/api/experiment/${EXP}/portfolio`, fixture: 'data_read',
    state: { portfolio_snapshots: [
      { id: 'p2', experiment_id: EXP, snapshot_time: '2026-12-25T00:02:00Z', total_value: '2' },
      { id: 'p1', experiment_id: EXP, snapshot_time: '2026-12-25T00:01:00Z', total_value: '1' },
    ] } });
  add({ id: 'w2-portfolio-42p01', method: 'GET', path: `/api/experiment/${EXP}/portfolio`, fixture: 'data_read',
    state: {}, errors: { 'portfolio_snapshots.select': { message: 'relation does not exist', code: '42P01' } } });
  add({ id: 'w2-portfolio-other-error-200', method: 'GET', path: `/api/experiment/${EXP}/portfolio`, fixture: 'data_read',
    state: {}, errors: { 'portfolio_snapshots.select': { message: 'pf-boom', code: 'XX000' } } });
  add({ id: 'w2-tokens-with-signals-n17', method: 'GET', path: `/api/experiment/${EXP}/tokens-with-signals`, fixture: 'data_read',
    state: {
      experiments: [baseExp()],
      experiment_tokens: [
        { experiment_id: EXP, token_address: '0xa', token_symbol: 'A', status: 'bought', discovered_at: '2026-01-01T00:00:00Z', raw_api_data: { symbol: 'RA' } },
        { experiment_id: EXP, token_address: '0xb', token_symbol: '', status: 'monitoring', discovered_at: null, raw_api_data: { symbol: 'RB' } },
        { experiment_id: EXP, token_address: '0xc', token_symbol: 'C', status: 'exited', discovered_at: '2026-01-03T00:00:00Z' },
        { experiment_id: EXP, token_address: '0xd', status: 'monitoring', discovered_at: '2026-01-02T00:00:00Z' },
        { experiment_id: EXP, token_address: '0xe', status: 'bought', discovered_at: '2026-01-01T00:00:00Z' },
      ],
      strategy_signals: [
        Object.assign({}, SIG_BASE, { id: 's1', token_address: '0xa', signal_type: 'BUY' }),
        Object.assign({}, SIG_BASE, { id: 's2', token_address: '0xa', signal_type: 'SELL' }),
        Object.assign({}, SIG_BASE, { id: 's3', token_address: '0xc', signal_type: 'BUY' }),
      ],
    } });
  add({ id: 'w2-tokens-with-signals-redirect', method: 'GET', path: `/api/experiment/${EXP}/tokens-with-signals`, fixture: 'data_read',
    state: { experiments: [baseExp({ config: { backtest: { sourceExperimentId: EXP2 } } })],
      experiment_tokens: [{ experiment_id: EXP2, token_address: '0xs', token_symbol: 'S', status: 'bought', discovered_at: '2026-01-01T00:00:00Z' }, { experiment_id: EXP, token_address: '0xt', token_symbol: 'T' }],
      strategy_signals: [] } });
  add({ id: 'w2-tokens-light', method: 'GET', path: `/api/experiment/${EXP}/tokens`, query: { view: 'light', status: 'bought', limit: '2', offset: '0' }, fixture: 'data_read',
    state: { experiments: [baseExp()], experiment_tokens: [
      { experiment_id: EXP, token_address: '0xa', token_symbol: 'A', platform: 'fourmeme', data_source: null, human_judges: null, status: 'bought', manual_sell_locked: false, manual_buy_locked: false, raw_api_data: { big: 1 }, discovered_at: '2026-01-01T00:00:00Z' },
      { experiment_id: EXP, token_address: '0xb', token_symbol: 'B', status: 'monitoring', discovered_at: '2026-01-02T00:00:00Z' },
    ], token_profiles: [{ token_address: '0xa', category: 'high_mcap', peak_mcap_usd: 1000, max_change_percent: 50, final_change_percent: 20, classifier_version: 'v3' }] } });
  add({ id: 'w2-tokens-full-profiles', method: 'GET', path: `/api/experiment/${EXP}/tokens`, query: { limit: '1500' }, fixture: 'data_read',
    state: { experiments: [baseExp()], experiment_tokens: [
      { experiment_id: EXP, token_address: '0xa', token_symbol: 'A', status: 'bought', discovered_at: '2026-01-01T00:00:00Z', raw_api_data: { x: 1 } },
    ], token_profiles: [{ token_address: '0xa', category: 'wash', peak_mcap_usd: null, max_change_percent: null, final_change_percent: 5 }] } });
  add({ id: 'w2-tokens-db-error-tokens-empty', method: 'GET', path: `/api/experiment/${EXP}/tokens`, fixture: 'data_read',
    state: { experiments: [] }, errors: { 'experiment_tokens.select': { message: 'tk-boom', code: 'XX000' } } });
  const manyTokens = Array.from({ length: 1001 }, (_, i) => ({
    experiment_id: EXP, token_address: `0xt${String(i).padStart(4, '0')}`, status: 'bought', discovered_at: '2026-01-01T00:00:00Z',
  }));
  add({ id: 'w2-tokens-page2-error-retains-page1', method: 'GET', path: `/api/experiment/${EXP}/tokens`, query: { limit: '1500' }, fixture: 'data_read',
    state: { experiments: [baseExp()], experiment_tokens: manyTokens },
    errors: { 'experiment_tokens.select': [null, { message: 'page2-boom', code: 'XX000' }] } });
  add({ id: 'w2-tokens-page1-error-retains-page2', method: 'GET', path: `/api/experiment/${EXP}/tokens`, query: { limit: '1500' }, fixture: 'data_read',
    state: { experiments: [baseExp()], experiment_tokens: manyTokens },
    errors: { 'experiment_tokens.select': [{ message: 'page1-boom', code: 'XX000' }, null] } });
  add({ id: 'w2-tokens-metadata-ok', method: 'POST', path: `/api/experiment/${EXP}/tokens/metadata`, fixture: 'data_read',
    body: { addresses: ['0xa', '0xb'] },
    state: { experiments: [baseExp()], experiment_tokens: [
      { experiment_id: EXP, token_address: '0xa', platform: 'fourmeme', data_source: 'wss', raw_api_data: { s: 1 }, human_judges: null },
    ], token_profiles: [{ token_address: '0xa', category: 'high_mcap', peak_mcap_usd: 100, max_change_percent: 10, final_change_percent: 5 }] } });
  add({ id: 'w2-tokens-metadata-db-error-200-empty', method: 'POST', path: `/api/experiment/${EXP}/tokens/metadata`, fixture: 'data_read',
    body: { addresses: ['0xa'] }, state: { experiments: [baseExp()] }, errors: { 'experiment_tokens.select': { message: 'meta-boom', code: 'XX000' } } });
  add({ id: 'w2-tokens-metadata-empty-addresses', method: 'POST', path: `/api/experiment/${EXP}/tokens/metadata`, fixture: 'data_read',
    body: { addresses: [] }, state: {} });
  add({ id: 'w2-tokens-metadata-bad-type', method: 'POST', path: `/api/experiment/${EXP}/tokens/metadata`, fixture: 'data_read',
    body: { addresses: '0xa' }, state: {} });
  add({ id: 'w2-tokens-metadata-missing-body', method: 'POST', path: `/api/experiment/${EXP}/tokens/metadata`, fixture: 'data_read', state: {} });
  add({ id: 'w2-token-stats', method: 'GET', path: `/api/experiment/${EXP}/tokens/stats`, fixture: 'data_read',
    state: { experiments: [baseExp()], experiment_tokens: [
      { experiment_id: EXP, token_address: '0xa', token_symbol: 'A', status: 'bought', discovered_at: '2026-01-01T00:00:00Z' },
      { experiment_id: EXP, token_address: '0xb', token_symbol: 'B', status: 'monitoring', discovered_at: '2026-01-02T00:00:00Z' },
    ], trades: [Object.assign({}, TRADE_BASE, { token_address: '0xa' })] } });
  add({ id: 'w2-token-stats-empty', method: 'GET', path: `/api/experiment/${EXP}/tokens/stats`, fixture: 'data_read', state: {} });
  add({ id: 'w2-token-get-ok', method: 'GET', path: `/api/experiment/${EXP}/tokens/0xa`, fixture: 'data_read',
    state: { experiments: [baseExp()], experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', token_symbol: 'A', status: 'bought' }] } });
  add({ id: 'w2-token-get-not-found', method: 'GET', path: `/api/experiment/${EXP}/tokens/0xz`, fixture: 'data_read', state: { experiments: [baseExp()] } });
  add({ id: 'w2-token-get-db-error-swallowed-404', method: 'GET', path: `/api/experiment/${EXP}/tokens/0xa`, fixture: 'data_read',
    state: { experiments: [] }, errors: { 'experiment_tokens.select': { message: 'tk-boom', code: 'XX000' } } });
  add({ id: 'w2-token-put-status-ok', method: 'PUT', path: `/api/experiment/${EXP}/tokens/0xa`, fixture: 'data_read',
    body: { status: 'bought' }, state: { experiments: [] } });
  add({ id: 'w2-token-put-status-invalid', method: 'PUT', path: `/api/experiment/${EXP}/tokens/0xa`, fixture: 'data_read',
    body: { status: 'bad' }, state: {} });
  add({ id: 'w2-token-put-status-missing-body', method: 'PUT', path: `/api/experiment/${EXP}/tokens/0xa`, fixture: 'data_read', state: {} });
  add({ id: 'w2-token-put-status-db-error', method: 'PUT', path: `/api/experiment/${EXP}/tokens/0xa`, fixture: 'data_read',
    body: { status: 'exited' }, state: {}, errors: { 'experiment_tokens.update': { message: 'upd-boom', code: 'XX000' } } });
  add({ id: 'w2-judge-post-ok', method: 'POST', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read',
    body: { category: 'high_quality', note: 'good' }, state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa' }] } });
  add({ id: 'w2-judge-post-note-falsy', method: 'POST', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read',
    body: { category: 'no_user', note: '' }, state: {} });
  add({ id: 'w2-judge-post-invalid-category', method: 'POST', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read',
    body: { category: 'bad' }, state: {} });
  add({ id: 'w2-judge-post-missing-body', method: 'POST', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read', state: {} });
  add({ id: 'w2-judge-post-db-error', method: 'POST', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read',
    body: { category: 'fake_pump' }, state: {}, errors: { 'experiment_tokens.update': { message: 'judge-boom', code: 'XX000' } } });
  add({ id: 'w2-judge-delete-ok', method: 'DELETE', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read',
    state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', human_judges: { category: 'fake_pump' } }] } });
  add({ id: 'w2-judge-delete-db-error', method: 'DELETE', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read',
    state: {}, errors: { 'experiment_tokens.update': { message: 'del-boom', code: 'XX000' } } });
  add({ id: 'w2-judge-get-ok', method: 'GET', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read',
    state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', human_judges: { category: 'fake_pump', note: null } }] } });
  add({ id: 'w2-judge-get-pgrst116-null', method: 'GET', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read', state: {} });
  add({ id: 'w2-judge-get-db-error', method: 'GET', path: `/api/experiment/${EXP}/tokens/0xa/judge`, fixture: 'data_read',
    state: {}, errors: { 'experiment_tokens.select': { message: 'jget-boom', code: 'XX000' } } });

  // ===================== refresh prices =====================
  add({ id: 'w2-refresh-prices-ok', method: 'POST', path: `/api/experiment/${EXP}/tokens/refresh-prices`, fixture: 'kline_refresh',
    state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa' }, { experiment_id: EXP, token_address: '0xb' }],
      wss_price_ticks: [
        { token_address: '0xa', price_usd: '0.001', block_time: '2026-12-25T00:00:02Z', price_outlier: false },
        { token_address: '0xa', price_usd: '0.002', block_time: '2026-12-25T00:00:01Z', price_outlier: false },
        { token_address: '0xb', price_usd: '0.1', block_time: '2026-12-25T00:00:03Z', price_outlier: false },
      ] } });
  add({ id: 'w2-refresh-prices-no-tokens', method: 'POST', path: `/api/experiment/${EXP}/tokens/refresh-prices`, fixture: 'kline_refresh', state: {} });
  add({ id: 'w2-refresh-prices-no-ticks', method: 'POST', path: `/api/experiment/${EXP}/tokens/refresh-prices`, fixture: 'kline_refresh',
    state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa' }] } });
  add({ id: 'w2-refresh-prices-tokens-error', method: 'POST', path: `/api/experiment/${EXP}/tokens/refresh-prices`, fixture: 'kline_refresh',
    state: {}, errors: { 'experiment_tokens.select': { message: 'tokens-boom', code: 'XX000' } } });
  add({ id: 'w2-refresh-prices-update-failed-count', method: 'POST', path: `/api/experiment/${EXP}/tokens/refresh-prices`, fixture: 'kline_refresh',
    state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa' }, { experiment_id: EXP, token_address: '0xb' }],
      wss_price_ticks: [
        { token_address: '0xa', price_usd: '0.001', block_time: '2026-12-25T00:00:02Z', price_outlier: false },
        { token_address: '0xb', price_usd: '0.1', block_time: '2026-12-25T00:00:03Z', price_outlier: false },
      ] },
    errors: { 'experiment_tokens.update': { message: 'u-boom', code: 'XX000' } } });
  add({ id: 'w2-refresh-prices-nan-price-skips', method: 'POST', path: `/api/experiment/${EXP}/tokens/refresh-prices`, fixture: 'kline_refresh',
    state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa' }],
      wss_price_ticks: [{ token_address: '0xa', price_usd: 'abc', block_time: '2026-12-25T00:00:02Z', price_outlier: false }] } });

  // ===================== DELETE guard (DIV-M6-001) =====================
  add({ id: 'w2-delete-has-data-409-zero-delete', method: 'DELETE', path: `/api/experiment/${EXP}`, fixture: 'delete_guard',
    state: { experiments: [baseExp()], trades: [{ id: 't1', experiment_id: EXP }] },
    rustExpect: {
      status: 409,
      json: { success: false, error: `实验存在归属数据（trades），拒绝删除：绝不删有数据的实验（红线①），请只停进程并置 status=stopped 留行，是否删除须由用户裁定`, blockingTables: ['trades'] },
      db_calls: probesFor(EXP),
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-delete-multiple-hits-ordered', method: 'DELETE', path: `/api/experiment/${EXP}`, fixture: 'delete_guard',
    state: { experiments: [baseExp()], strategy_signals: [{ id: 's', experiment_id: EXP }], wss_price_ticks: [{ id: 1, experiment_id: EXP }], cheat_detection: [{ id: 'c', source_experiment_id: EXP }] },
    rustExpect: {
      status: 409,
      json: { success: false, error: '实验存在归属数据（strategy_signals,wss_price_ticks,cheat_detection），拒绝删除：绝不删有数据的实验（红线①），请只停进程并置 status=stopped 留行，是否删除须由用户裁定', blockingTables: ['strategy_signals', 'wss_price_ticks', 'cheat_detection'] },
      db_calls: probesFor(EXP),
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-delete-probe-error-500-zero-delete', method: 'DELETE', path: `/api/experiment/${EXP}`, fixture: 'delete_guard',
    state: { experiments: [baseExp()] }, errors: { 'trades.count_head': { message: 'probe-boom', code: 'XX000' } },
    rustExpect: {
      status: 500,
      json: { success: false, error: 'probe-boom' },
      db_calls: [probe('strategy_signals', 'experiment_id', EXP), probe('trades', 'experiment_id', EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-delete-running-409', method: 'DELETE', path: `/api/experiment/${EXP}`, fixture: 'delete_guard',
    state: { experiments: [baseExp({ status: 'running' })] },
    rustExpect: {
      status: 409,
      json: { success: false, error: '实验正在运行（status=running），拒绝删除：请先停止进程并置 status=stopped 留行', blockingTables: [] },
      db_calls: [...probesFor(EXP), loadCall(EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-delete-load-error-500', method: 'DELETE', path: `/api/experiment/${EXP}`, fixture: 'delete_guard',
    state: { experiments: [baseExp()] }, errors: { 'experiments.select': { message: 'load-boom', code: 'XX000' } },
    rustExpect: {
      status: 500,
      json: { success: false, error: 'load-boom' },
      db_calls: [...probesFor(EXP), loadCall(EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-delete-empty-ok', method: 'DELETE', path: `/api/experiment/${EXP}`, fixture: 'delete_guard',
    state: { experiments: [baseExp()] },
    rustExpect: {
      status: 200,
      json: { success: true },
      db_calls: [...probesFor(EXP), loadCall(EXP), delCall(EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-clear-all-one-has-data-409', method: 'DELETE', path: '/api/experiments/clear-all', fixture: 'delete_guard',
    state: { experiments: [baseExp()], trades: [{ id: 't1', experiment_id: EXP }] },
    rustExpect: {
      status: 409,
      json: { success: false, error: '存在有数据的实验（1 个），拒绝整体清空：绝不删有数据的实验（红线①）；请只停进程并置 status=stopped 留行，是否删除须由用户裁定', blockingTables: ['trades'], blockingExperimentIds: [EXP] },
      db_calls: [listCall(), ...probesFor(EXP), loadCall(EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-clear-all-running-empty-409', method: 'DELETE', path: '/api/experiments/clear-all', fixture: 'delete_guard',
    state: { experiments: [baseExp({ status: 'running' })] },
    rustExpect: {
      status: 409,
      json: { success: false, error: '存在有数据的实验（1 个），拒绝整体清空：绝不删有数据的实验（红线①）；请只停进程并置 status=stopped 留行，是否删除须由用户裁定', blockingTables: [], blockingExperimentIds: [EXP] },
      db_calls: [listCall(), ...probesFor(EXP), loadCall(EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-clear-all-empty-ok', method: 'DELETE', path: '/api/experiments/clear-all', fixture: 'delete_guard',
    state: { experiments: [baseExp()] },
    rustExpect: {
      status: 200,
      json: { success: true, message: '已清空 1 个实验' },
      db_calls: [listCall(), ...probesFor(EXP), loadCall(EXP), delCall(EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-clear-all-delete-fail-abort', method: 'DELETE', path: '/api/experiments/clear-all', fixture: 'delete_guard',
    state: { experiments: [baseExp(), baseExp({ id: EXP2, created_at: '2026-12-24T00:00:00.000Z' })] },
    errors: { 'experiments.delete': { message: 'del-boom', code: 'XX000' } },
    rustExpect: {
      status: 500,
      json: { success: false, error: `清空数据失败：删除实验 ${EXP} 失败`, cleared: 0 },
      db_calls: [listCall(), ...probesFor(EXP), loadCall(EXP), ...probesFor(EXP2), loadCall(EXP2), delCall(EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-clear-all-list-error-200-zero', method: 'DELETE', path: '/api/experiments/clear-all', fixture: 'delete_guard',
    state: {}, errors: { 'experiments.select': { message: 'list-boom', code: 'XX000' } } });

  // ===================== position analysis =====================
  const PA_ROW_A = {
    id: 'p-sig-1', experiment_id: EXP, token_address: '0xAAA',
    created_at: '2026-12-25T00:00:05.000Z',
    metadata: {
      tpaGate: { status: 'assessed', hit: true, code: 'low_score', asOfMs: 0 },
      tpaFactors: {
        TPAPre_tokenScore: 1.2, walletHoldingPct: 3, TPAPre_zhuangPct: 40,
        TPAPre_zhuangRetailRatio: 0.5, TPAPre_zhuangRetailRatioInfinite: false,
        TPAPre_zhuangHolderCount: 2, TPAPre_retailPct: 30,
      },
    },
  };
  const PA_ROW_B = {
    id: 'p-sig-2', experiment_id: EXP, token_address: '0xBBB',
    created_at: '2026-12-25T00:00:06.000Z',
    metadata: {
      tpaGate: { status: 'assessed', hit: false, asOfMs: '2026-12-25T00:00:04.000Z' },
      tpaFactors: { TPAPre_tokenScore: 4, TPAPre_zhuangRetailRatio: null, TPAPre_zhuangRetailRatioInfinite: true, TPAPre_zhuangHolderCount: 1 },
    },
  };
  const PA_PROFILES = [
    { token_address: '0xAAA', category: 'wash', source: 'offline', profile: { max_market_cap_usd: 999 }, classified_at: '2026-12-20T00:00:00Z', peak_mcap_usd: null },
    { token_address: '0xBBB', category: 'high_mcap', source: null, profile: null, classified_at: null, peak_mcap_usd: 5000 },
  ];
  const PA_EXP_ROW = baseExp({ config: { tpaGate: { lines: { scoreThr: 1.5, ratioThr: 0.4 } } } });
  add({ id: 'w2-pa-new-list-basic', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP },
    state: { experiments: [PA_EXP_ROW], strategy_signals: [PA_ROW_A, PA_ROW_B], token_profiles: PA_PROFILES } });
  add({ id: 'w2-pa-new-filter-verdict', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, verdict: 'block' },
    state: { experiments: [PA_EXP_ROW], strategy_signals: [PA_ROW_A, PA_ROW_B], token_profiles: PA_PROFILES } });
  add({ id: 'w2-pa-new-filter-search', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, search: ' aaa ' },
    state: { experiments: [PA_EXP_ROW], strategy_signals: [PA_ROW_A, PA_ROW_B], token_profiles: PA_PROFILES } });
  add({ id: 'w2-pa-new-filter-category-unclassified', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, profileCategory: '__unclassified__' },
    state: { experiments: [PA_EXP_ROW], strategy_signals: [PA_ROW_A, Object.assign({}, PA_ROW_B, { token_address: '0xCCC' })], token_profiles: PA_PROFILES } });
  add({ id: 'w2-pa-new-filter-category-high-mcap', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, profileCategory: 'high_mcap' },
    state: { experiments: [PA_EXP_ROW], strategy_signals: [PA_ROW_A, PA_ROW_B], token_profiles: PA_PROFILES } });
  add({ id: 'w2-pa-new-filter-expression', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, expression: 'TPAPre_tokenScore <= 2' },
    state: { experiments: [PA_EXP_ROW], strategy_signals: [PA_ROW_A, PA_ROW_B], token_profiles: PA_PROFILES } });
  add({ id: 'w2-pa-new-expression-syntax-error', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, expression: 'TPAPre_tokenScore <=' },
    state: { experiments: [PA_EXP_ROW], strategy_signals: [PA_ROW_A, PA_ROW_B], token_profiles: PA_PROFILES } });
  add({ id: 'w2-pa-new-pagination', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, limit: '1', offset: '1' },
    state: { experiments: [PA_EXP_ROW], strategy_signals: [PA_ROW_A, PA_ROW_B], token_profiles: PA_PROFILES } });
  add({ id: 'w2-pa-new-asOf-invalid-fallback-old', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP },
    state: { experiments: [baseExp()],
      strategy_signals: [Object.assign({}, PA_ROW_A, { metadata: { tpaGate: { status: 'assessed', asOfMs: 'not-a-date' } } })],
      token_position_analyses: [{ experiment_id: EXP, token_address: '0xOLD', trigger_no: 1, as_of: '2026-12-20T00:00:00Z', trigger_snapshot: null, verdict: 'approve', block_reasons: [], holding_factors: { TPAPre_tokenScore: 3 }, enforce: false, created_at: '2026-12-20T00:00:00Z' }] } });
  add({ id: 'w2-pa-new-fetch-error-fallback-old', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP },
    state: { experiments: [baseExp()],
      token_position_analyses: [{ experiment_id: EXP, token_address: '0xOLD', trigger_no: 1, as_of: '2026-12-20T00:00:00Z', trigger_snapshot: null, verdict: 'approve', block_reasons: [], holding_factors: {}, enforce: false, created_at: '2026-12-20T00:00:00Z' }] },
    errors: { 'strategy_signals.select': { message: 'sig-pa-boom', code: 'XX000' } } });
  add({ id: 'w2-pa-missing-experimentId', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis', state: {} });
  add({ id: 'w2-pa-verdict-condition-invalid-lines', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP },
    state: { experiments: [baseExp({ config: { tpaGate: { lines: { scoreThr: 1.5, ratioThr: 'abc' } } } })], strategy_signals: [PA_ROW_A], token_profiles: [] } });
  add({ id: 'w2-pa-verdict-condition-config-string', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP },
    state: { experiments: [baseExp({ config: JSON.stringify({ tpaGate: { lines: { scoreThr: 3, ratioThr: 0.2 } } }) })], strategy_signals: [PA_ROW_A], token_profiles: [] } });
  add({ id: 'w2-pa-verdict-condition-exp-missing', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP },
    state: { experiments: [], strategy_signals: [PA_ROW_A], token_profiles: [] } });
  add({ id: 'w2-pa-old-db-path', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, verdict: 'block', search: 'aa' },
    state: { experiments: [baseExp()],
      token_profiles: [{ token_address: '0xOLD', category: 'high_mcap', source: 'offline', profile: null, classified_at: null, peak_mcap_usd: 1000 }],
      token_position_analyses: [
        { experiment_id: EXP, token_address: '0xOLD', trigger_no: 1, as_of: '2026-12-20T00:00:00Z',
          trigger_snapshot: { ageSeconds: 10, tradeCount: 5, buyBnb: 2, currentPriceBnb: 0.1, blockDiff: 3 },
          verdict: 'block', block_reasons: ['x'], holding_factors: { tokenScore: 1, zhuangPct: 50, oldOnly: 1 }, enforce: false,
          created_at: '2026-12-20T00:00:01Z' },
        { experiment_id: EXP, token_address: '0xAAB', trigger_no: 1, as_of: '2026-12-21T00:00:00Z', trigger_snapshot: null,
          verdict: 'block', block_reasons: [], holding_factors: null, enforce: false, created_at: '2026-12-21T00:00:00Z' },
      ] } });
  add({ id: 'w2-pa-old-memory-profileCategory', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, profileCategory: '__unclassified__' },
    state: { experiments: [baseExp()], token_profiles: [],
      token_position_analyses: [
        { experiment_id: EXP, token_address: '0xB', trigger_no: 1, verdict: 'approve', holding_factors: {}, created_at: '2026-12-21T00:00:00Z' },
        { experiment_id: EXP, token_address: '0xA', trigger_no: 1, verdict: 'approve', holding_factors: {}, created_at: '2026-12-20T00:00:00Z' },
      ] } });
  add({ id: 'w2-pa-old-memory-expression', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP, expression: 'ageSeconds <= 20 AND buyBnb >= 1' },
    state: { experiments: [baseExp()], token_profiles: [],
      token_position_analyses: [
        { experiment_id: EXP, token_address: '0xA', trigger_no: 1, verdict: 'approve', holding_factors: {}, trigger_snapshot: { ageSeconds: 10, buyBnb: 2 }, created_at: '2026-12-20T00:00:00Z' },
        { experiment_id: EXP, token_address: '0xB', trigger_no: 1, verdict: 'approve', holding_factors: {}, trigger_snapshot: { ageSeconds: 30, buyBnb: 2 }, created_at: '2026-12-21T00:00:00Z' },
      ] } });
  add({ id: 'w2-pa-old-db-error', method: 'GET', path: '/api/experiment/position-analysis', fixture: 'position_analysis',
    query: { experimentId: EXP },
    state: { experiments: [baseExp()] }, errors: { 'token_position_analyses.select': { message: 'pa-boom', code: 'XX000' } } });
  add({ id: 'w2-pa-detail-new-found', method: 'GET', path: '/api/experiment/position-analysis/detail', fixture: 'position_analysis',
    query: { experimentId: EXP, tokenAddress: '0xAAA' },
    state: { strategy_signals: [PA_ROW_A], experiments: [PA_EXP_ROW] } });
  add({ id: 'w2-pa-detail-new-invalid-asOf', method: 'GET', path: '/api/experiment/position-analysis/detail', fixture: 'position_analysis',
    query: { experimentId: EXP, tokenAddress: '0xAAA' },
    state: { strategy_signals: [Object.assign({}, PA_ROW_A, { metadata: { tpaGate: { status: 'assessed', asOfMs: 'bad' } } })] } });
  add({ id: 'w2-pa-detail-new-query-error', method: 'GET', path: '/api/experiment/position-analysis/detail', fixture: 'position_analysis',
    query: { experimentId: EXP, tokenAddress: '0xAAA' },
    state: {}, errors: { 'strategy_signals.select': { message: 'det-boom', code: 'XX000' } } });
  add({ id: 'w2-pa-detail-old-found', method: 'GET', path: '/api/experiment/position-analysis/detail', fixture: 'position_analysis',
    query: { experimentId: EXP, tokenAddress: '0xOLD' },
    state: { strategy_signals: [], token_position_analyses: [{ experiment_id: EXP, token_address: '0xOLD', trigger_no: 2, verdict: 'block' }, { experiment_id: EXP, token_address: '0xOLD', trigger_no: 1, verdict: 'approve' }] } });
  add({ id: 'w2-pa-detail-old-null', method: 'GET', path: '/api/experiment/position-analysis/detail', fixture: 'position_analysis',
    query: { experimentId: EXP, tokenAddress: '0xNONE' }, state: { strategy_signals: [], token_position_analyses: [] } });
  add({ id: 'w2-pa-detail-old-error', method: 'GET', path: '/api/experiment/position-analysis/detail', fixture: 'position_analysis',
    query: { experimentId: EXP, tokenAddress: '0xOLD' },
    state: {}, errors: { 'strategy_signals.select': { message: 'sig-none', code: 'PGRST116' }, 'token_position_analyses.select': { message: 'old-boom', code: 'XX000' } } });
  add({ id: 'w2-pa-detail-missing-params', method: 'GET', path: '/api/experiment/position-analysis/detail', fixture: 'position_analysis',
    query: { experimentId: EXP }, state: {} });

  // ===================== B5/B6 regressions =====================
  add(post('w2-create-pack-validate-thrown-500', { trading_mode: 'virtual', experiment_name: 'n', strategy: { strategyId: throwPack.id } },
    { state: { strategy_library: [throwPack] } }));
  add(post('w2-create-b5-marker-objects', {
    experiment_name: 'b5-marker',
    experiment_description: { $jsUndefined: true },
    trading_mode: 'virtual',
    strategy: { strategyId: okPack.id, tradeAmount: { $jsNonFiniteNumber: 'Infinity' } },
    fourmemeWs: { observationSignals: { enabled: true, marker: { $jsNonFiniteNumber: 'Infinity' }, undef: { $jsUndefined: true } } },
  }, { state: { strategy_library: [okPack] } }));
  add({ id: 'w2-experiment-get-b5-marker-row', method: 'GET', path: `/api/experiment/${EXP}`,
    state: { experiments: [baseExp({
      experiment_description: { $jsNonFiniteNumber: 'Infinity' },
      config: { name: 'exp-a', marker: { $jsNonFiniteNumber: 'Infinity' }, undef: { $jsUndefined: true } },
    })] } });
  add({ id: 'w2-put-experiment-b5-marker-description', method: 'PUT', path: `/api/experiment/${EXP}`,
    body: { experiment_name: 'renamed', experiment_description: { $jsNonFiniteNumber: 'Infinity' } },
    state: { experiments: [baseExp()] } });

  // ===================== QA reverify3 §6: W2 checked ToPrimitive (500 outer-catch, JS call order) =====================
  add(post('w2-create-platform-tostring', { platform: { toString: 1 }, experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id } }));
  add(post('w2-create-tradeamount-tostring', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id, tradeAmount: { toString: 1 } } }));
  add(post('w2-create-initialbalance-tostring', { experiment_name: 'n', trading_mode: 'virtual', initial_balance: { toString: 1 }, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-tradingmode-tostring', { experiment_name: 'n', trading_mode: { toString: 1 }, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-percard-tostring', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id, positionManagement: { perCardBNB: { toString: 1 } } } }));
  add(post('w2-create-backtest-start-tostring', { experiment_name: 'n', trading_mode: 'backtest', backtest: { startTime: { toString: 1 }, endTime: '2026-12-02T00:00:00Z' }, strategy: { strategyId: okPack.id } }));
  const execRow = {
    id: 'ex-1', name: 'exec', address: '0xabcdef0123456789abcdef0123456789abcdef01',
    blockchain: 'bsc', reserve_native: 0.01,
  };
  add(post('w2-create-executorid-tostring', { experiment_name: 'n', trading_mode: 'live', wallet: { executorId: { toString: 1 } }, strategy: { strategyId: okPack.id } },
    { state: { strategy_library: [okPack, ptPack, badPack], executors: [execRow] } }));
  add(post('w2-create-reuseid-tostring', { experiment_name: 'n', trading_mode: 'live', wallet: { reuseExperimentId: { toString: 1 } }, strategy: { strategyId: okPack.id } }));

  // ===================== B5: JSON 1e400 → Infinity semantics (W2 create) =====================
  const PACK_JSON = JSON.stringify(okPack.id);
  add({ id: 'w2-create-inf-name', method: 'POST', path: '/api/experiments', fixture: 'create_experiment_validation',
    body: `{"experiment_name":1e400,"trading_mode":"virtual","strategy":{"strategyId":${PACK_JSON}},"initial_balance":100}`,
    state: { strategy_library: [okPack] } });
  add({ id: 'w2-create-inf-description', method: 'POST', path: '/api/experiments', fixture: 'create_experiment_validation',
    body: `{"experiment_name":"n","experiment_description":1e400,"trading_mode":"virtual","strategy":{"strategyId":${PACK_JSON}}}`,
    state: { strategy_library: [okPack] } });
  add({ id: 'w2-create-inf-trading-mode-name', method: 'POST', path: '/api/experiments', fixture: 'create_experiment_validation',
    body: `{"experiment_name":"n","trading_mode":1e400,"strategy":{"strategyId":${PACK_JSON}}}`,
    state: { strategy_library: [okPack] } });
  add({ id: 'w2-create-inf-trading-mode-no-name', method: 'POST', path: '/api/experiments', fixture: 'create_experiment_validation',
    body: `{"trading_mode":1e400,"strategy":{"strategyId":${PACK_JSON}}}`,
    state: { strategy_library: [okPack] } });
  add({ id: 'w2-create-inf-kline-type', method: 'POST', path: '/api/experiments', fixture: 'create_experiment_validation',
    body: `{"experiment_name":"n","trading_mode":"virtual","kline_type":1e400,"strategy":{"strategyId":${PACK_JSON}}}`,
    state: { strategy_library: [okPack] } });
  add({ id: 'w2-create-inf-initial-balance', method: 'POST', path: '/api/experiments', fixture: 'create_experiment_validation',
    body: `{"experiment_name":"n","trading_mode":"virtual","initial_balance":1e400,"strategy":{"strategyId":${PACK_JSON}}}`,
    state: { strategy_library: [okPack] } });
  add({ id: 'w2-create-inf-backtest-start', method: 'POST', path: '/api/experiments', fixture: 'create_experiment_validation',
    body: `{"experiment_name":"n","trading_mode":"backtest","backtest":{"startTime":1e400,"endTime":"2026-12-02T00:00:00Z"},"strategy":{"strategyId":${PACK_JSON}}}`,
    state: { strategy_library: [okPack] } });

  // ===================== kline =====================
  const KL_TICKS = [
    { token_address: '0xa', price_usd: '0.1', bnb_amount: '1', block_time: '2026-12-25T00:00:05.000Z', price_outlier: false },
    { token_address: '0xa', price_usd: '0.2', bnb_amount: '2', block_time: '2026-12-25T00:00:35.000Z', price_outlier: false },
    { token_address: '0xa', price_usd: '0.15', bnb_amount: '0.5', block_time: '2026-12-25T00:01:10.000Z', price_outlier: false },
    { token_address: '0xa', price_usd: 'abc', bnb_amount: '1', block_time: '2026-12-25T00:01:20.000Z', price_outlier: false },
    { token_address: '0xa', price_usd: '0.3', bnb_amount: '1', block_time: '2026-12-25T00:02:00.000Z', price_outlier: true },
  ];
  add({ id: 'w2-kline-token-id', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    query: { tokenId: '0xa', startTime: '1798156800000', endTime: '1798156980000' },
    state: { experiments: [baseExp()], experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', token_symbol: 'TKA' }], wss_price_ticks: KL_TICKS, strategy_signals: [SIG_BASE] } });
  add({ id: 'w2-kline-first-token-backtest', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    query: { source: 'trades' },
    state: { experiments: [baseExp({ trading_mode: 'backtest', config: { backtest: { startTime: '2026-12-25T00:00:00.000Z', endTime: '2026-12-25T00:03:00.000Z' } } })],
      experiment_tokens: [
        { experiment_id: EXP, token_address: '0xb', token_symbol: 'TKB', discovered_at: '2026-12-24T00:00:00Z' },
        { experiment_id: EXP, token_address: '0xa', token_symbol: 'TKA', discovered_at: '2026-12-23T00:00:00Z' },
      ],
      wss_price_ticks: KL_TICKS } });
  add({ id: 'w2-kline-empty-tokens', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    state: { experiments: [baseExp()], experiment_tokens: [] } });
  add({ id: 'w2-kline-experiment-not-found', method: 'GET', path: '/api/experiment/missing/kline', fixture: 'kline_refresh', state: {} });
  add({ id: 'w2-kline-invalid-time', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    query: { tokenId: '0xa', startTime: 'abc', endTime: '123' },
    state: { experiments: [baseExp()], experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', token_symbol: 'TKA' }] } });
  add({ id: 'w2-kline-started-stopped', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    query: { tokenId: '0xa' },
    state: { experiments: [baseExp()], experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', token_symbol: 'TKA' }], wss_price_ticks: KL_TICKS } });
  add({ id: 'w2-kline-ticks-db-error', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    query: { tokenId: '0xa', startTime: '1798156800000', endTime: '1798156980000' },
    state: { experiments: [baseExp()], experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', token_symbol: 'TKA' }] },
    errors: { 'wss_price_ticks.select': { message: 'tick-boom', code: 'XX000' } } });
  add({ id: 'w2-kline-signals-error-swallowed', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    query: { tokenId: '0xa', startTime: '1798156800000', endTime: '1798156980000' },
    state: { experiments: [baseExp()], experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', token_symbol: 'TKA' }], wss_price_ticks: KL_TICKS },
    errors: { 'strategy_signals.select': { message: 'sig-boom', code: 'XX000' } } });
  add({ id: 'w2-kline-token-symbol-missing', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    query: { startTime: '1798156800000', endTime: '1798156980000' },
    state: { experiments: [baseExp()], experiment_tokens: [{ experiment_id: EXP, token_address: '0xa', discovered_at: '2026-01-01T00:00:00Z' }], wss_price_ticks: [] } });

  // ===================== extra edge cases =====================
  add({ id: 'w2-experiment-get-missing-keys', method: 'GET', path: `/api/experiment/${EXP}`,
    state: { experiments: [{ id: EXP }] } });
  add({ id: 'w2-experiment-get-created-at-null', method: 'GET', path: `/api/experiment/${EXP}`,
    state: { experiments: [{ id: EXP, created_at: null, started_at: '2026-12-25T00:00:00.000Z' }] } });
  add(post('w2-create-trading-mode-null-no-name', { trading_mode: null, strategy: { strategyId: okPack.id } }));
  add(post('w2-create-body-null-json', 'null'));
  // B7 / DIV-M6-007: W2 now consumes request bodies; valid brotli JSON body.
  // JS express.json inflates br and reaches the handler; Rust body middleware
  // still rejects br explicitly (see divergence DIV-M6-007 pending Lead/spec
  // decision on brotli support vs extending the divergence to W2 routes).
  add(post('w2-create-body-br-valid', null, {
    headers: { 'content-type': 'application/json', 'content-encoding': 'br' },
    bodyBase64: zlib.brotliCompressSync(Buffer.from(JSON.stringify({
      experiment_name: 'br-ok', trading_mode: 'virtual', strategy: { strategyId: okPack.id },
    }))).toString('base64'),
    state: repo(),
    rustExpect: {
      status: 500,
      json: { success: false, error: 'unsupported content encoding "br"' },
      db_calls: [],
    },
    divergence: 'DIV-M6-007',
  }));
  add(post('w2-create-case-unsynced-many', { experiment_name: 'bt-c', trading_mode: 'backtest', backtest: { caseCollectionId: 'col-1' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), {
      case_collections: [{ id: 'col-1', name: 'c1', description: '', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }],
      case_collection_tokens: [1, 2, 3, 4, 5, 6].map((i) => ({ id: String(i), collection_id: 'col-1', token_address: `0x${i}`, sync_state: 'pending', added_at: `2026-01-0${i}T00:00:00Z` })) }) }));
  add(post('w2-create-case-start-invalid-end-valid', { experiment_name: 'bt-c', trading_mode: 'backtest', backtest: { caseCollectionId: 'col-1', startTime: 'bad', endTime: '2026-12-02T00:00:00Z' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), {
      case_collections: [{ id: 'col-1', name: 'c1', description: '', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }],
      case_collection_tokens: [{ id: '1', collection_id: 'col-1', token_address: '0xa', sync_state: 'synced', added_at: '2026-01-01T00:00:00Z' }] }) }));
  add({ id: 'w2-delete-empty-not-exists-ok', method: 'DELETE', path: `/api/experiment/${EXP}`, fixture: 'delete_guard',
    state: {},
    rustExpect: {
      status: 200,
      json: { success: true },
      db_calls: [...probesFor(EXP), loadCall(EXP), delCall(EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-clear-all-two-one-has-data-409', method: 'DELETE', path: '/api/experiments/clear-all', fixture: 'delete_guard',
    state: { experiments: [baseExp(), baseExp({ id: EXP2, created_at: '2026-12-24T00:00:00.000Z' })], trades: [{ id: 't1', experiment_id: EXP2 }] },
    rustExpect: {
      status: 409,
      json: { success: false, error: '存在有数据的实验（1 个），拒绝整体清空：绝不删有数据的实验（红线①）；请只停进程并置 status=stopped 留行，是否删除须由用户裁定', blockingTables: ['trades'], blockingExperimentIds: [EXP2] },
      db_calls: [listCall(), ...probesFor(EXP), loadCall(EXP), ...probesFor(EXP2), loadCall(EXP2)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-clear-all-probe-error-second-500', method: 'DELETE', path: '/api/experiments/clear-all', fixture: 'delete_guard',
    state: { experiments: [baseExp(), baseExp({ id: EXP2, created_at: '2026-12-24T00:00:00.000Z' })] },
    errors: { 'trades.count_head': { message: 'probe2-boom', code: 'XX000' } },
    rustExpect: {
      status: 500,
      json: { success: false, error: 'probe2-boom' },
      db_calls: [listCall(), probe('strategy_signals', 'experiment_id', EXP), probe('trades', 'experiment_id', EXP)],
    }, divergence: 'DIV-M6-001' });
  add({ id: 'w2-kline-tokenid-unknown', method: 'GET', path: `/api/experiment/${EXP}/kline`, fixture: 'kline_refresh',
    query: { tokenId: '0xunknown', startTime: '1798156800000', endTime: '1798156980000' },
    state: { experiments: [baseExp()], experiment_tokens: [], wss_price_ticks: [] } });

  // ===================== validation message coverage =====================
  add(post('w2-create-narrativeRetry-noCorpusInterval', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { narrativeRetry: { noCorpusIntervalMs: 999 } } }));
  add(post('w2-create-observationSignals-maxPerToken', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { observationSignals: { maxPerToken: 11 } } }));
  add(post('w2-create-observationSignals-interval', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { observationSignals: { intervalMs: 1000 } } }));
  add(post('w2-create-observationSignals-threshold', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { observationSignals: { marketCapThreshold: -1 } } }));
  add(post('w2-create-observationSignals-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { observationSignals: [] } }));
  add(post('w2-create-cheatCheck-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: [] } }));
  add(post('w2-create-cheatCheck-cooldownTicks', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: {}, buySignalCooldownTicks: 10001 } }));
  add(post('w2-create-cheatCheck-maxPerToken', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: { cheatCheck: {}, buySignalMaxPerToken: 101 } }));
  add(post('w2-create-adv-tpaGate-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, tpaGate: [] }));
  add(post('w2-create-adv-fourmemeWs-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, fourmemeWs: [] }));
  add(post('w2-create-adv-flapWs-shape', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: okPack.id }, flapWs: 'x' }));
  add(post('w2-create-pointTypes-bad-cardQuota', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: ptPack.id }, pointTypes: { active: { normal: true }, cardQuota: { normal: 0 } } }));
  add(post('w2-create-pointTypes-bad-id', { experiment_name: 'n', trading_mode: 'virtual', strategy: { strategyId: ptPack.id }, pointTypes: { active: { nope: true } } }));
  add(post('w2-create-live-executor-blockchain-missing', { experiment_name: 'lv', trading_mode: 'live', wallet: { executorId: 'ex-1' }, strategy: { strategyId: okPack.id } },
    { state: Object.assign(repo(), { executors: [{ id: 'ex-1', name: 'e', address: '0xAAA' }] }) }));

  return defs;
}

// Independent W2 JS oracle: runs targeted probes against the real JS baseline
// (via the same fake DB injection, but WITHOUT reference to fixture files) and
// asserts the documented JS quirks. Exit 0 = all oracle assertions hold.
function runW2Oracle() {
  const EXP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const pack = {
    id: '11111111-1111-4111-8111-111111111111', name: 'pack-ok', description: '',
    version: 1,
    definition: {
      buyLegs: [{ condition: 'tokenAgeSec >= 0', signalGate: { maxTriggers: 1 } }],
      sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
      modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' },
    },
  };
  const expRow = (over = {}) => Object.assign({
    id: EXP, experiment_name: 'exp-a', experiment_description: 'desc-a', status: 'stopped',
    config: { name: 'exp-a' }, stats: null, trading_mode: 'virtual',
    strategy_type: 'fourmeme_earlyreturn', blockchain: 'bsc', kline_type: '1m',
    started_at: '2026-12-25T00:00:00.000Z', stopped_at: '2026-12-25T00:05:00.000Z',
    created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z',
  }, over);
  const defs = [
    { id: 'o-b1-save-fail', method: 'POST', path: '/api/experiments',
      body: { experiment_name: 'e', trading_mode: 'virtual', strategy: { strategyId: pack.id } },
      state: { strategy_library: [pack] }, errors: { 'experiments.upsert': { message: 'boom' } } },
    { id: 'o-b1-validate-before-save', method: 'POST', path: '/api/experiments',
      body: { experiment_name: 'e', strategy: { strategyId: pack.id } }, state: { strategy_library: [pack] } },
    { id: 'o-b2-metadata-error-swallow', method: 'POST', path: `/api/experiment/${EXP}/tokens/metadata`,
      body: { addresses: ['0xa'] }, state: { experiments: [expRow()] },
      errors: { 'experiment_tokens.select': { message: 'boom' } } },
    { id: 'o-b3-trades-keys', method: 'GET', path: `/api/experiment/${EXP}/trades`,
      state: { trades: [{ id: 't1', experiment_id: EXP, token_address: '0xa', token_symbol: 'A', trade_direction: 'buy',
        trade_status: 'success', input_amount: '1', output_amount: '2', unit_price: '0.5', success: true, is_virtual_trade: true,
        error_message: 'drop', tx_hash: 'drop', gas_used: 1, gas_price: '2', metadata: null,
        created_at: '2026-12-25T00:00:00Z', executed_at: null }] } },
    { id: 'o-b4-early-trader', method: 'GET', path: `/api/experiment/${EXP}/early-trader-blacklist-stats`,
      state: { experiments: [expRow()], wallets: [], strategy_signals: [
        { experiment_id: EXP, token_address: '0xT', action: 'buy', metadata: { preBuyCheckFactors: { earlyTraderUniqueParticipants: 5, earlyTraderBlacklistCount: 2 } } },
        { experiment_id: EXP, token_address: '0xT', action: 'buy', metadata: { preBuyCheckFactors: { earlyTraderUniqueParticipants: 9, earlyTraderBlacklistCount: 5 } } },
      ] } },
    { id: 'o-div001-baseline-deletes', method: 'DELETE', path: `/api/experiment/${EXP}`,
      state: { experiments: [expRow()], trades: [{ id: 't1', experiment_id: EXP }] } },
    { id: 'o-div003-gang-accepted', method: 'POST', path: '/api/experiments',
      body: { platform: 'gang', experiment_name: 'g', trading_mode: 'virtual', strategy: { strategyId: pack.id } },
      state: { strategy_library: [pack] } },
    { id: 'o-error-swallow-signals', method: 'GET', path: `/api/experiment/${EXP}/signals`,
      state: {}, errors: { 'strategy_signals.select': { message: 'boom' } } },
    { id: 'o-order-signals-token', method: 'GET', path: `/api/experiment/${EXP}/signals`, query: { tokenAddress: '0xa' },
      state: { strategy_signals: [
        { id: 's1', experiment_id: EXP, token_address: '0xa', signal_type: 'BUY', action: 'buy', created_at: '2026-12-25T00:00:01Z' },
        { id: 's2', experiment_id: EXP, token_address: '0xa', signal_type: 'SELL', action: 'sell', created_at: '2026-12-25T00:00:02Z' },
      ] } },
    { id: 'o-time-started-fallback', method: 'GET', path: `/api/experiment/${EXP}`,
      state: { experiments: [{ id: EXP, status: 'stopped', config: null, started_at: null, stopped_at: null,
        created_at: null, trading_mode: 'virtual' }] } },
    { id: 'o-undefined-vs-null', method: 'GET', path: `/api/experiment/${EXP}`,
      state: { experiments: [{ id: EXP, status: 'stopped', config: null, started_at: '2026-12-25T00:00:00Z', created_at: '2026-12-25T00:00:00Z', trading_mode: 'virtual' }] } },
    { id: 'o-put-config-null-payload', method: 'PUT', path: `/api/experiment/${EXP}`,
      body: { experiment_name: 'n' }, state: { experiments: [expRow()] },
      errors: { 'experiments.update': { message: 'violates not-null constraint', code: '23502' } } },
    { id: 'o-portfolio-other-error-200', method: 'GET', path: `/api/experiment/${EXP}/portfolio`,
      state: {}, errors: { 'portfolio_snapshots.select': { message: 'boom' } } },
    // B1: corrected fixtures must exercise real case / refresh branches.
    { id: 'o-b1-case-partial-ok', method: 'POST', path: '/api/experiments',
      body: { experiment_name: 'bt-c', trading_mode: 'backtest', strategy: { strategyId: pack.id },
        backtest: { caseCollectionId: 'col-1', allowPartialCaseSync: true, ignoreLaunchPriceBnb: true,
          startTime: '2026-12-01T00:00:00Z', endTime: '2026-12-02T00:00:00Z', initialBalance: 55 } },
      state: { strategy_library: [pack],
        case_collections: [{ id: 'col-1', name: 'c1', description: '', created_at: '2026-12-25T00:00:00.000Z', updated_at: '2026-12-25T00:00:00.000Z' }],
        case_collection_tokens: [{ id: '1', collection_id: 'col-1', token_address: '0xa', sync_state: 'pending', added_at: '2026-01-01T00:00:00Z' }] } },
    { id: 'o-b1-refresh-update-fail', method: 'POST', path: `/api/experiment/${EXP}/tokens/refresh-prices`,
      state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa' }, { experiment_id: EXP, token_address: '0xb' }],
        wss_price_ticks: [
          { token_address: '0xa', price_usd: '0.001', block_time: '2026-12-25T00:00:02Z', price_outlier: false },
          { token_address: '0xb', price_usd: '0.1', block_time: '2026-12-25T00:00:03Z', price_outlier: false },
        ] },
      errors: { 'experiment_tokens.update': { message: 'u-boom', code: 'XX000' } } },
    { id: 'o-b1-refresh-nan', method: 'POST', path: `/api/experiment/${EXP}/tokens/refresh-prices`,
      state: { experiment_tokens: [{ experiment_id: EXP, token_address: '0xa' }],
        wss_price_ticks: [{ token_address: '0xa', price_usd: 'abc', block_time: '2026-12-25T00:00:02Z', price_outlier: false }] } },
  ];
  const built = defs.map((d) => w2BuildCase(d));
  const results = w2RunGroup(Object.assign({}, FAKE_DB_BOOT), built.map((b) => b.child));
  const checks = [];
  const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: cond ? undefined : detail });
  const get = (id) => {
    const r = results[id];
    let json = null;
    try { json = JSON.parse(r.body_text); } catch (e) {}
    return { r, json };
  };
  {
    const { r, json } = get('o-b1-save-fail');
    const upsert = r.db_calls.find((c) => c.table === 'experiments' && c.op === 'upsert');
    check('B1 save-fail still 200 {}', r.status === 200 && json && json.success === true, { status: r.status, json });
    check('B1 save-fail stoppedAt omitted, stats null, upsert emitted', json && !('stoppedAt' in json.data) && json.data.stats === null && !!upsert, { json, calls: r.db_calls.length });
  }
  {
    const { r, json } = get('o-b1-validate-before-save');
    const upsert = r.db_calls.find((c) => c.table === 'experiments' && c.op === 'upsert');
    check('B1 validate error text + no upsert', r.status === 500 && json && /^实验数据验证失败: tradingMode is required, tradingMode must be one of: virtual, live, backtest$/.test(json.error) && !upsert, { status: r.status, json, calls: r.db_calls.map((c) => c.op) });
  }
  {
    const { r, json } = get('o-b2-metadata-error-swallow');
    check('B2 metadata DB error → 200 empty', r.status === 200 && json && json.success === true && Array.isArray(json.data) && json.data.length === 0, { status: r.status, json });
  }
  {
    const { r, json } = get('o-b3-trades-keys');
    const row = json && json.data && json.data[0];
    const absent = row && ['error_message', 'tx_hash', 'gas_used', 'gas_price'].every((k) => !(k in row));
    check('B3 four keys absent + aliases present', r.status === 200 && absent && row && row.status === 'success' && row.direction === 'buy' && row.trade_status === 'success', { status: r.status, row });
  }
  {
    const { r, json } = get('o-b4-early-trader');
    const list = json && json.data && json.data.blacklistedTokenList;
    check('B4 uniqueParticipants first-seen 5, blacklisted max 5', r.status === 200 && list && list.length === 1 && list[0].uniqueParticipants === 5 && list[0].blacklistedTraders === 5, { status: r.status, json });
  }
  {
    const { r, json } = get('o-div001-baseline-deletes');
    const del = r.db_calls.find((c) => c.table === 'experiments' && c.op === 'delete');
    check('DIV-M6-001 JS baseline deletes directly (200 + delete call)', r.status === 200 && json && json.success === true && !!del, { status: r.status, json });
  }
  {
    const { r, json } = get('o-div003-gang-accepted');
    check('DIV-M6-003 JS baseline accepts gang platform (200)', r.status === 200 && json && json.success === true, { status: r.status, json });
  }
  {
    const { r, json } = get('o-error-swallow-signals');
    check('error-swallow signals DB error → 200 empty', r.status === 200 && json && json.success === true && json.signals.length === 0 && json.count === 0, { status: r.status, json });
  }
  {
    const { r, json } = get('o-order-signals-token');
    const ids = (json && json.signals || []).map((s) => s.id);
    check('signals tokenAddress order created_at desc', r.status === 200 && ids.join(',') === 's2,s1', { status: r.status, ids });
  }
  {
    const { r, json } = get('o-time-started-fallback');
    const d = json && json.data;
    check('DB started_at null → startedAt now; created_at null → epoch', r.status === 200 && d && d.startedAt === '2026-12-25T00:00:00.000Z' && d.createdAt === '1970-01-01T00:00:00.000Z', { status: r.status, d });
  }
  {
    const { r, json } = get('o-undefined-vs-null');
    const d = json && json.data;
    check('undefined description omitted; stoppedAt null retained', r.status === 200 && d && !('experimentDescription' in d) && d.stoppedAt === null, { status: r.status, d });
  }
  {
    const { r, json } = get('o-put-config-null-payload');
    const upd = r.db_calls.find((c) => c.table === 'experiments' && c.op === 'update');
    check('PUT experiment writes config:null (incident quirk) + 500 on DB error', r.status === 500 && upd && upd.body && upd.body.config === null && json && json.error === 'violates not-null constraint', { status: r.status, json, upd });
  }
  {
    const { r, json } = get('o-portfolio-other-error-200');
    check('portfolio non-42P01 error → HTTP 200 success:false', r.status === 200 && json && json.success === false && json.snapshots.length === 0, { status: r.status, json });
  }
  {
    const { r, json } = get('o-b1-case-partial-ok');
    const bt = json && json.data && json.data.config && json.data.config.backtest;
    check('B1 case partial-ok → 200 platform both + backtest fields',
      r.status === 200 && json && json.success === true && json.data.config.platform === 'both'
        && bt && bt.caseCollectionId === 'col-1' && bt.initialBalance === 55 && bt.ignoreLaunchPriceBnb === true
        && bt.startTime === '2026-12-01T00:00:00.000Z' && bt.endTime === '2026-12-02T00:00:00.000Z',
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-b1-refresh-update-fail');
    const upd = r.db_calls.filter((c) => c.table === 'experiment_tokens' && c.op === 'update');
    check('B1 refresh update-failed-count → 200 updated:0 failed:2 with 2 updates',
      r.status === 200 && json && json.updated === 0 && json.failed === 2
        && json.message === '成功更新 0 个代币价格' && upd.length === 2,
      { status: r.status, json, upd: upd.length });
  }
  {
    const { r, json } = get('o-b1-refresh-nan');
    const upd = r.db_calls.filter((c) => c.op === 'update');
    check('B1 refresh NaN price skips → 200 updated:0 failed:0 zero update',
      r.status === 200 && json && json.updated === 0 && json.failed === 0
        && json.message === '成功更新 0 个代币价格' && upd.length === 0,
      { status: r.status, json, upd: upd.length });
  }
  const ok = checks.every((c) => c.ok);
  console.log(JSON.stringify({ ok, mode: 'w2-oracle', total: checks.length, passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok) }, null, 2));
  if (!ok) process.exit(1);
}

// ===========================================================================
// W3: strategy library routes + registries + pure validation fixtures
// ===========================================================================
const W3_OUT_DIR = path.join(ROOT, 'rust/fixtures/web/w3');

const W3_VALID_PACK_DEF = {
  buyLegs: [{ condition: 'tokenAgeSec >= 0' }],
  sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
  modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' },
};
const W3_PT_PACK_DEF = {
  buyLegs: [{ condition: 'tokenAgeSec >= 0', pointType: 'market_maker_regular_pit' }],
  sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
  modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1' },
};

function w3LibRow(over = {}) {
  return Object.assign({
    id: 'pack-1',
    name: 'Pack One',
    description: 'first pack',
    definition: W3_VALID_PACK_DEF,
    version: 1,
    created_at: '2026-12-25T00:00:10.000Z',
    updated_at: '2026-12-25T00:00:20.000Z',
  }, over);
}

function w3ExpectFromChild(result) {
  const headers = filterHeaders(result.headers);
  let json;
  let hasJson = false;
  try {
    json = JSON.parse(result.body_text);
    hasJson = true;
  } catch (e) {
    hasJson = false;
  }
  const expect = { status: result.status, headers_subset: headers };
  if (hasJson) expect.json = json;
  else expect.raw_body = result.body_text;
  expect.body_sha256 = sha256(Buffer.from(result.body_text, 'utf8'));
  expect.body_length = Buffer.byteLength(result.body_text, 'utf8');
  expect.db_calls = result.db_calls || [];
  return expect;
}

function writeW3Fixture(file, id, description, cases, pending) {
  const doc = { schema: 'web-case/v1', id, slice: 'w3', description, cases };
  pending.push({ file, content: JSON.stringify(doc, null, 2) + '\n' });
  return cases.length;
}

function buildW3EndpointCases() {
  const defs = [];
  const add = (d) => { defs.push(d); return d; };
  const R = (body) => JSON.stringify(body);
  const okResp = (id, name, version) => ({ 'strategy_library.insert': [{ id, name, version }] });
  const lib2 = [
    w3LibRow({ id: 'pack-b', name: 'Pack B', created_at: '2026-12-25T00:02:00.000Z',
      definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }, { condition: 'tokenAgeSec >= 5' }],
        sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } }),
    w3LibRow({ id: 'pack-a', name: 'Pack A', created_at: '2026-12-25T00:01:00.000Z',
      definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }],
        sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true },
          { condition: 'profitPercent >= 200', cards: 1, bypassDebounce: true }] } }),
    w3LibRow({ id: 'pack-c', name: 'Pack C', created_at: '2026-12-25T00:03:00.000Z', definition: null, version: 2 }),
  ];
  const usageExps = [
    { id: 'e1', config: { strategyId: 'pack-a' } },
    { id: 'e2', config: { strategyId: 'pack-a' } },
    { id: 'e3', config: { strategyId: 'pack-b' } },
    { id: 'e4', config: { strategyId: '' } },
    { id: 'e5', config: { strategyId: 123 } },
    { id: 'e6', config: null },
    { id: 'e7' },
    { id: 'e8', config: { strategyId: 'pack-c' } },
    { id: 'e9', config: { strategyId: 'unknown' } },
  ];

  // ---- list ----
  add({ id: 'w3-list-basic', method: 'GET', path: '/api/strategy-library',
    state: { strategy_library: lib2, experiments: usageExps } });
  add({ id: 'w3-list-empty', method: 'GET', path: '/api/strategy-library', state: {} });
  add({ id: 'w3-list-config-shapes', method: 'GET', path: '/api/strategy-library',
    state: { strategy_library: [w3LibRow({ id: 'pack-x' })], experiments: [
      { id: 'c1', config: ['pack-x'] },
      { id: 'c2', config: 'pack-x' },
      { id: 'c3', config: 7 },
      { id: 'c4', config: true },
      { id: 'c5', config: { strategyId: 'pack-x' } },
    ] } });
  add({ id: 'w3-list-definition-shapes', method: 'GET', path: '/api/strategy-library',
    state: { strategy_library: [
      w3LibRow({ id: 'd1', definition: 'str', created_at: '2026-12-25T00:01:00.000Z' }),
      w3LibRow({ id: 'd2', definition: [], created_at: '2026-12-25T00:02:00.000Z' }),
      w3LibRow({ id: 'd3', definition: { buyLegs: 'not-array', sellLegs: [1, 2] }, created_at: '2026-12-25T00:03:00.000Z' }),
      w3LibRow({ id: 'd4', definition: { buyLegs: [], sellLegs: [] }, created_at: '2026-12-25T00:04:00.000Z' }),
    ] } });
  add({ id: 'w3-list-trailing-slash', method: 'GET', path: '/api/strategy-library/',
    state: { strategy_library: [w3LibRow()], experiments: [{ id: 'e1', config: { strategyId: 'pack-1' } }] } });
  add({ id: 'w3-list-head', method: 'HEAD', path: '/api/strategy-library',
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-list-db-error', method: 'GET', path: '/api/strategy-library',
    state: { strategy_library: [w3LibRow()] },
    errors: { 'strategy_library.select': { message: 'list-boom', code: 'XX000', details: 'd' } } });
  add({ id: 'w3-list-usage-db-error', method: 'GET', path: '/api/strategy-library',
    state: { strategy_library: [w3LibRow()] },
    errors: { 'experiments.select': { message: 'usage-boom', code: 'XX000' } } });

  // ---- get by id ----
  add({ id: 'w3-get-basic', method: 'GET', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-get-missing', method: 'GET', path: '/api/strategy-library/missing',
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-get-two-rows-same-id', method: 'GET', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow(), w3LibRow({ name: 'Dup' })] } });
  add({ id: 'w3-get-db-error', method: 'GET', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow()] },
    errors: { 'strategy_library.select': { message: 'get-boom', code: 'XX000' } } });
  add({ id: 'w3-get-usage-segment-as-id', method: 'GET', path: '/api/strategy-library/usage',
    state: { strategy_library: [w3LibRow({ id: 'usage', name: 'Usage Row' })] } });
  add({ id: 'w3-get-encoded-space-id', method: 'GET', path: '/api/strategy-library/a%20b',
    state: { strategy_library: [w3LibRow({ id: 'a b', name: 'Space Row' })] } });
  add({ id: 'w3-get-encoded-slash-id', method: 'GET', path: '/api/strategy-library/a%2Fb',
    state: { strategy_library: [w3LibRow({ id: 'a/b', name: 'Slash Row' })] } });
  add({ id: 'w3-get-trailing-slash', method: 'GET', path: '/api/strategy-library/pack-1/',
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-get-extra-segment', method: 'GET', path: '/api/strategy-library/pack-1/extra',
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-head-get', method: 'HEAD', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow()] } });

  // ---- create ----
  add({ id: 'w3-create-ok', method: 'POST', path: '/api/strategy-library',
    body: { name: '  pack-new  ', description: 'desc', definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('new-1', 'pack-new', 1) });
  add({ id: 'w3-create-ok-pt-module', method: 'POST', path: '/api/strategy-library',
    body: { name: 'pt-pack', definition: W3_PT_PACK_DEF },
    state: {}, responses: okResp('new-2', 'pt-pack', 1) });
  add({ id: 'w3-create-ok-no-modules', method: 'POST', path: '/api/strategy-library',
    body: { name: 'plain', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 1, bypassDebounce: true }] } },
    state: {}, responses: okResp('new-3', 'plain', 1) });
  add({ id: 'w3-create-modules-null', method: 'POST', path: '/api/strategy-library',
    body: { name: 'null-mod', definition: Object.assign({}, W3_VALID_PACK_DEF, { modules: null }) },
    state: {}, responses: okResp('new-4', 'null-mod', 1) });
  add({ id: 'w3-create-desc-number', method: 'POST', path: '/api/strategy-library',
    body: { name: 'd-num', description: 5, definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('new-5', 'd-num', 1) });
  add({ id: 'w3-create-desc-null', method: 'POST', path: '/api/strategy-library',
    body: { name: 'd-null', description: null, definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('new-6', 'd-null', 1) });
  add({ id: 'w3-create-desc-object', method: 'POST', path: '/api/strategy-library',
    body: { name: 'd-obj', description: { a: 1 }, definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('new-7', 'd-obj', 1) });
  add({ id: 'w3-create-desc-false', method: 'POST', path: '/api/strategy-library',
    body: { name: 'd-false', description: false, definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('new-8', 'd-false', 1) });
  add({ id: 'w3-create-desc-empty-string', method: 'POST', path: '/api/strategy-library',
    body: { name: 'd-empty', description: '', definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('new-9', 'd-empty', 1) });
  add({ id: 'w3-create-name-unicode-trim', method: 'POST', path: '/api/strategy-library',
    body: { name: '\u3000x\u00a0', description: 'u', definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('new-10', 'x', 1) });
  add({ id: 'w3-create-name-missing', method: 'POST', path: '/api/strategy-library',
    body: { definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-create-name-empty', method: 'POST', path: '/api/strategy-library',
    body: { name: '', definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-create-name-spaces', method: 'POST', path: '/api/strategy-library',
    body: { name: '   ', definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-create-name-unicode-spaces', method: 'POST', path: '/api/strategy-library',
    body: { name: '\u3000\u00a0', definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-create-name-number', method: 'POST', path: '/api/strategy-library',
    body: { name: 123, definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-create-name-null', method: 'POST', path: '/api/strategy-library',
    body: { name: null, definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-create-name-array', method: 'POST', path: '/api/strategy-library',
    body: { name: ['a'], definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-create-body-array', method: 'POST', path: '/api/strategy-library',
    body: [1, 2], state: {} });
  add({ id: 'w3-create-body-empty-object', method: 'POST', path: '/api/strategy-library',
    body: {}, state: {} });
  add({ id: 'w3-create-no-body', method: 'POST', path: '/api/strategy-library', state: {} });
  add({ id: 'w3-create-def-missing', method: 'POST', path: '/api/strategy-library',
    body: { name: 'x' }, state: {} });
  add({ id: 'w3-create-def-null', method: 'POST', path: '/api/strategy-library',
    body: { name: 'x', definition: null }, state: {} });
  add({ id: 'w3-create-def-array', method: 'POST', path: '/api/strategy-library',
    body: { name: 'x', definition: [] }, state: {} });
  add({ id: 'w3-create-def-string', method: 'POST', path: '/api/strategy-library',
    body: { name: 'x', definition: 'pack' }, state: {} });
  add({ id: 'w3-create-invalid-pack-multi', method: 'POST', path: '/api/strategy-library',
    body: { name: 'bad', definition: {
      buyLegs: [], sellLegs: [{ condition: '', cards: 0, sellPercentage: 1 }],
      stallClose: {}, burstCooldown: { check1Sec: 0, check2Sec: 1 }, gatePolicy: {},
      modules: { unknownMod: 'v1', cheatCheck: 'v9', pointType: null }, zzz: 1, aaa: 2,
    } }, state: {} });
  add({ id: 'w3-create-invalid-leg-errors', method: 'POST', path: '/api/strategy-library',
    body: { name: 'bad-leg', definition: {
      buyLegs: [
        { condition: 'tokenAgeSec >=', pointType: 'normal' },
        { condition: 'zzzUnknown > 1', preBuyCheckCondition: 'earlyTradesRouterPct >=', gmgnCheckCondition: 'gmgnNope > 1' },
      ],
      sellLegs: [
        { condition: 'profitPercent >= 1' },
        { condition: 'profitPercent >= 2', cards: 'all', bypassDebounce: true, sellPercentage: 0,
          factorSellFilter: {}, signalGate: { maxTriggers: 1 }, cheatCheckCondition: ' cheat ', pointType: 'x' },
      ],
    } }, state: {} });
  add({ id: 'w3-create-dup-23505', method: 'POST', path: '/api/strategy-library',
    body: { name: '  same  ', definition: W3_VALID_PACK_DEF }, state: {},
    errors: { 'strategy_library.insert': { code: '23505', message: 'duplicate key value violates unique constraint "strategy_library_name_key"' } } });
  add({ id: 'w3-create-db-error', method: 'POST', path: '/api/strategy-library',
    body: { name: 'err', definition: W3_VALID_PACK_DEF }, state: {},
    errors: { 'strategy_library.insert': { message: 'insert-boom', code: 'XX000' } } });
  add({ id: 'w3-create-insert-pgrst116', method: 'POST', path: '/api/strategy-library',
    body: { name: 'err116', definition: W3_VALID_PACK_DEF }, state: {},
    errors: { 'strategy_library.insert': { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } } });

  // ---- update ----
  add({ id: 'w3-update-ok', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: '  New Name  ', description: 'new desc', definition: W3_VALID_PACK_DEF, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-ok-desc-number', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', description: 7, definition: W3_VALID_PACK_DEF, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-ok-pt-module', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'pt2', definition: W3_PT_PACK_DEF, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-version-mismatch', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: 0 },
    state: { strategy_library: [w3LibRow({ version: 1 })] } });
  add({ id: 'w3-update-version-41', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n41', definition: W3_VALID_PACK_DEF, expectedVersion: 41 },
    state: { strategy_library: [w3LibRow({ version: 41 })] } });
  add({ id: 'w3-update-version-negative', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'neg', definition: W3_VALID_PACK_DEF, expectedVersion: -1 },
    state: { strategy_library: [w3LibRow({ version: -1 })] } });
  add({ id: 'w3-update-version-string', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: '1' },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-version-float', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: 1.5 },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-version-null', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: null },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-version-bool', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: true },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-name-missing', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { expectedVersion: 1, definition: W3_VALID_PACK_DEF }, state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-name-blank', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: '  ', expectedVersion: 1, definition: W3_VALID_PACK_DEF }, state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-expected-missing', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF }, state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-def-missing', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', expectedVersion: 1 }, state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-def-null', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: null, expectedVersion: 1 }, state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-invalid-pack', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: { buyLegs: [], sellLegs: [] }, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-update-row-missing', method: 'PUT', path: '/api/strategy-library/missing',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: 1 }, state: {} });
  add({ id: 'w3-update-row-missing-bad-def', method: 'PUT', path: '/api/strategy-library/missing',
    body: { name: 'n', definition: { buyLegs: [], sellLegs: [] }, expectedVersion: 1 }, state: {} });
  add({ id: 'w3-update-def-null-missing-row', method: 'PUT', path: '/api/strategy-library/missing',
    body: { name: 'n', definition: null, expectedVersion: 1 }, state: {} });
  add({ id: 'w3-update-two-rows-same-id', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow(), w3LibRow({ name: 'Dup' })] } });
  add({ id: 'w3-update-dup-23505', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: '  dup  ', definition: W3_VALID_PACK_DEF, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] },
    errors: { 'strategy_library.update': { code: '23505', message: 'duplicate key' } } });
  add({ id: 'w3-update-db-error', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] },
    errors: { 'strategy_library.update': { code: 'XX000', message: 'upd-boom' } } });
  add({ id: 'w3-update-getbyid-db-error', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] },
    errors: { 'strategy_library.select': { code: 'XX000', message: 'get-boom' } } });

  // ---- delete ----
  add({ id: 'w3-delete-basic', method: 'DELETE', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow(), w3LibRow({ id: 'pack-2', name: 'Pack Two' })],
      experiments: [
        { id: 'e1', config: { strategyId: 'pack-1' } },
        { id: 'e2', config: { strategyId: 'pack-1' } },
        { id: 'e3', config: { strategyId: 'pack-2' } },
      ] } });
  add({ id: 'w3-delete-nonexistent', method: 'DELETE', path: '/api/strategy-library/missing',
    state: { strategy_library: [], experiments: [] } });
  add({ id: 'w3-delete-usage-error', method: 'DELETE', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow()] },
    errors: { 'experiments.select': { message: 'usage-boom', code: 'XX000' } } });
  add({ id: 'w3-delete-error', method: 'DELETE', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow()] },
    errors: { 'strategy_library.delete': { message: 'del-boom', code: 'XX000' } } });
  add({ id: 'w3-delete-config-shapes', method: 'DELETE', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow()], experiments: [
      { id: 'c1', config: ['pack-1'] }, { id: 'c2', config: 'pack-1' },
      { id: 'c3', config: 1 }, { id: 'c4', config: null }, { id: 'c5' },
    ] } });
  add({ id: 'w3-delete-collection-path', method: 'DELETE', path: '/api/strategy-library', state: {} });
  add({ id: 'w3-delete-encoded-id', method: 'DELETE', path: '/api/strategy-library/a%2Fb',
    state: { strategy_library: [w3LibRow({ id: 'a/b' })], experiments: [] } });

  // ---- usage ----
  add({ id: 'w3-usage-basic', method: 'GET', path: '/api/strategy-library/pack-a/usage',
    state: { experiments: [
      { id: 'e1', config: { strategyId: 'pack-a' } },
      { id: 'e2', config: { strategyId: 'pack-a' } },
      { id: 'e3', config: { strategyId: 'pack-b' } },
      { id: 'e4', config: { strategyId: 'pack-a' } },
    ] } });
  add({ id: 'w3-usage-none', method: 'GET', path: '/api/strategy-library/pack-a/usage',
    state: { experiments: [] } });
  add({ id: 'w3-usage-error', method: 'GET', path: '/api/strategy-library/pack-a/usage',
    state: {}, errors: { 'experiments.select': { message: 'usage-err', code: 'XX000' } } });
  add({ id: 'w3-usage-strict-equality', method: 'GET', path: '/api/strategy-library/pack-a/usage',
    state: { experiments: [
      { id: 'e1', config: { strategyId: 'pack-a ' } },
      { id: 'e2', config: { strategyId: 'pack-a' } },
      { id: 'e3', config: { strategyId: 1 } },
      { id: 'e4', config: { strategyId: ['pack-a'] } },
      { id: 'e5', config: 'pack-a' },
      { id: 'e6', config: { strategyId: null } },
    ] } });
  add({ id: 'w3-usage-missing-id-row', method: 'GET', path: '/api/strategy-library/pack-a/usage',
    state: { experiments: [{ config: { strategyId: 'pack-a' } }] } });
  add({ id: 'w3-usage-trailing-slash', method: 'GET', path: '/api/strategy-library/pack-a/usage/',
    state: { experiments: [{ id: 'e1', config: { strategyId: 'pack-a' } }] } });
  add({ id: 'w3-usage-post-method', method: 'POST', path: '/api/strategy-library/pack-a/usage',
    body: {}, state: {} });
  add({ id: 'w3-usage-unknown-id', method: 'GET', path: '/api/strategy-library/unknown/usage',
    state: { experiments: [{ id: 'e1', config: { strategyId: 'pack-a' } }] } });
  add({ id: 'w3-usage-head', method: 'HEAD', path: '/api/strategy-library/pack-a/usage',
    state: { experiments: [{ id: 'e1', config: { strategyId: 'pack-a' } }] } });

  // ---- B1: mutation bodies with float definitions / int version text ----
  const DEF_FLOAT = { buyLegs: [{ condition: 'tokenAgeSec >= 0', x: 1e-6, y: 1e20, z: 1e-7, w: 0.1 }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] };
  add({ id: 'w3-float-definition-create', method: 'POST', path: '/api/strategy-library',
    body: { name: 'float-def', description: 'f', definition: DEF_FLOAT },
    state: {}, responses: okResp('float-1', 'float-def', 1) });
  add({ id: 'w3-float-definition-update', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'float-def', description: 'f', definition: DEF_FLOAT, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-version-41-float-body', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n41', description: 'd', definition: W3_VALID_PACK_DEF, expectedVersion: 41 },
    state: { strategy_library: [w3LibRow({ version: 41 })] } });

  // ---- B2: JSON number overflow (±Infinity) ----
  const DEF_JSON = JSON.stringify(W3_VALID_PACK_DEF);
  const rawInf = (fields) => `{${fields}}`;
  add({ id: 'w3-inf-description', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-desc","description":1e400,"definition":${DEF_JSON}}`,
    state: {}, responses: okResp('inf-1', 'inf-desc', 1) });
  add({ id: 'w3-inf-description-neg', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-desc-neg","description":-1e400,"definition":${DEF_JSON}}`,
    state: {}, responses: okResp('inf-2', 'inf-desc-neg', 1) });
  add({ id: 'w3-inf-description-bigint', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-big","description":1${'0'.repeat(400)},"definition":${DEF_JSON}}`,
    state: {}, responses: okResp('inf-3', 'inf-big', 1) });
  add({ id: 'w3-inf-description-array', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-arr","description":[1e400],"definition":${DEF_JSON}}`,
    state: {}, responses: okResp('inf-4', 'inf-arr', 1) });
  add({ id: 'w3-inf-description-object', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-obj","description":{"x":1e400},"definition":${DEF_JSON}}`,
    state: {}, responses: okResp('inf-5', 'inf-obj', 1) });
  add({ id: 'w3-inf-definition', method: 'POST', path: '/api/strategy-library',
    body: '{"name":"inf-def","definition":1e400}', state: {} });
  add({ id: 'w3-inf-pointType', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-pt","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","pointType":1e400}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
    state: {} });
  add({ id: 'w3-inf-buyPhase', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-bp","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","buyPhase":1e400}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
    state: {} });
  add({ id: 'w3-inf-sellPercentage', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-sp","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true,"sellPercentage":1e400}]}}`,
    state: {} });
  add({ id: 'w3-inf-factorSellFilter', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-fsf","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","factorSellFilter":1e400}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
    state: {} });
  add({ id: 'w3-inf-stallClose', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-stall","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}],"stallClose":1e400}}`,
    state: {} });
  add({ id: 'w3-inf-burst', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-burst","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}],"burstCooldown":1e400}}`,
    state: {} });
  add({ id: 'w3-inf-burst-c1', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-bc1","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}],"burstCooldown":{"check1Sec":1e400}}}`,
    state: {} });
  add({ id: 'w3-inf-burst-c2', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-bc2","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}],"burstCooldown":{"check2Sec":1e400}}}`,
    state: {} });
  add({ id: 'w3-inf-modules', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-mod","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}],"modules":1e400}}`,
    state: {} });
  add({ id: 'w3-inf-narrative', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-narr","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","narrativeTriggerCondition":1e400,"narrativeCallCondition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
    state: {} });
  add({ id: 'w3-inf-cards', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-cards","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":1e400,"bypassDebounce":true}]}}`,
    state: {} });
  add({ id: 'w3-inf-signalGate', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-sg","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","signalGate":{"maxTriggers":1e400}}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
    state: {} });
  add({ id: 'w3-inf-sellDebounce', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-sd","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","sellDebounce":{"debounceMs":1e400,"minTicks":1,"maxWaitMs":1000}}]}}`,
    state: {} });
  add({ id: 'w3-inf-cheatCheckCondition', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-cheat","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","cheatCheckCondition":1e400}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
    state: {}, responses: okResp('inf-6', 'inf-cheat', 1) });
  add({ id: 'w3-inf-extra-field-insert', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-extra","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","foo":1e400}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
    state: {}, responses: okResp('inf-7', 'inf-extra', 1) });
  add({ id: 'w3-inf-extra-field-update', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: `{"name":"inf-extra-u","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","foo":1e400}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]},"expectedVersion":1}`,
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-inf-buyLegs-element', method: 'POST', path: '/api/strategy-library',
    body: `{"name":"inf-el","definition":{"buyLegs":[1e400],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
    state: {} });
  add({ id: 'w3-inf-name', method: 'POST', path: '/api/strategy-library',
    body: `{"name":1e400,"definition":${DEF_JSON}}`, state: {} });
  add({ id: 'w3-inf-expectedVersion', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: `{"name":"n","definition":${DEF_JSON},"expectedVersion":1e400}`,
    state: { strategy_library: [w3LibRow()] } });

  // ---- B4: ToPrimitive TypeError / V8 String coercion ----
  add({ id: 'w3-b4-desc-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', description: { toString: 1 }, definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-b4-desc-toString-null', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', description: { toString: null }, definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-b4-desc-toString-valueOf-mix', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', description: { valueOf: 1, toString: 1 }, definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-b4-desc-valueOf', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b4-vo', description: { valueOf: 1 }, definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('b4-1', 'b4-vo', 1) });
  add({ id: 'w3-b4-desc-array-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', description: [{ toString: 1 }], definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-b4-desc-array-valueOf', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b4-av', description: [{ valueOf: 1 }], definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('b4-2', 'b4-av', 1) });
  add({ id: 'w3-b4-desc-toString-bad-pack', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', description: { toString: 1 }, definition: { buyLegs: [], sellLegs: [] } }, state: {} });
  add({ id: 'w3-b4-update-desc-toString', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', description: { toString: 1 }, definition: W3_VALID_PACK_DEF, expectedVersion: 1 },
    state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-b4-update-desc-toString-missing-row', method: 'PUT', path: '/api/strategy-library/missing',
    body: { name: 'n', description: { toString: 1 }, definition: W3_VALID_PACK_DEF, expectedVersion: 1 }, state: {} });
  add({ id: 'w3-b4-leg-cheat-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0', cheatCheckCondition: { toString: 1 } }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } }, state: {} });
  add({ id: 'w3-b4-leg-trigger-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0', narrativeTriggerCondition: { toString: 1 } }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } }, state: {} });
  add({ id: 'w3-b4-leg-call-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0', narrativeTriggerCondition: 'tokenAgeSec >= 0', narrativeCallCondition: { toString: 1 } }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } }, state: {} });
  add({ id: 'w3-b4-leg-call-shortcircuit', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b4-sc', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0', narrativeCallCondition: { toString: 1 } }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } },
    state: {}, responses: okResp('b4-3', 'b4-sc', 1) });
  add({ id: 'w3-b4-signalgate-conflict-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0', signalGate: { maxTriggers: 1 }, preBuyCheckCondition: { toString: 1 } }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } }, state: {} });
  add({ id: 'w3-b4-sellkind-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true, sellKind: { toString: 1 } }] } }, state: {} });
  add({ id: 'w3-b4-passgate-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true, sellKind: 'detection', passGate: { toString: 1 } }] } }, state: {} });
  add({ id: 'w3-b4-sellDebounce-value-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', sellDebounce: { debounceMs: { toString: 1 }, minTicks: 1, maxWaitMs: 1000 } }] } }, state: {} });
  add({ id: 'w3-b4-sellDebounce-byType-debounceMs-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', sellDebounce: { byType: { normal: { debounceMs: { toString: 1 }, minTicks: 1, maxWaitMs: 1000 } } } }] } }, state: {} });
  add({ id: 'w3-b4-sellDebounce-proto-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', sellDebounce: { toString: 1 } }] } }, state: {} });
  add({ id: 'w3-b4-sellDebounce-proto-constructor', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', sellDebounce: { constructor: 1 } }] } }, state: {} });
  add({ id: 'w3-b4-sellDebounce-byType-proto', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', sellDebounce: { byType: { normal: { debounceMs: 100, minTicks: 1, maxWaitMs: 1000, constructor: 1 } } } }] } }, state: {} });
  add({ id: 'w3-b4-sellDebounce-proto-null', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', sellDebounce: { toString: null } }] } }, state: {} });
  add({ id: 'w3-b4-burst-c1-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }], burstCooldown: { check1Sec: { toString: 1 } } } }, state: {} });
  add({ id: 'w3-b4-pointType-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0', pointType: { toString: 1 } }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } }, state: {} });
  add({ id: 'w3-b4-condition-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: 'n', definition: { buyLegs: [{ condition: { toString: 1 } }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } }, state: {} });
  add({ id: 'w3-b4-name-toString', method: 'POST', path: '/api/strategy-library',
    body: { name: { toString: 1 }, definition: W3_VALID_PACK_DEF }, state: {} });
  add({ id: 'w3-b4-expectedVersion-toString', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: { toString: 1 } },
    state: { strategy_library: [w3LibRow()] } });

  // ---- B3: malformed percent-encoded path params ----
  add({ id: 'w3-bad-percent-zz', method: 'GET', path: '/api/strategy-library/%ZZ',
    state: { strategy_library: [w3LibRow({ id: '%ZZ' })] } });
  add({ id: 'w3-bad-percent-incomplete', method: 'GET', path: '/api/strategy-library/%E0%A4%A',
    state: { strategy_library: [w3LibRow({ id: '%E0%A4%A' })] } });
  add({ id: 'w3-bad-percent-short', method: 'GET', path: '/api/strategy-library/a%2',
    state: { strategy_library: [w3LibRow({ id: 'a%2' })] } });
  add({ id: 'w3-bad-percent-overlong', method: 'GET', path: '/api/strategy-library/%C0%AF',
    state: {} });
  add({ id: 'w3-bad-percent-surrogate', method: 'GET', path: '/api/strategy-library/%ED%A0%80',
    state: {} });
  add({ id: 'w3-bad-percent-usage', method: 'GET', path: '/api/strategy-library/%ZZ/usage', state: {} });
  add({ id: 'w3-bad-percent-put', method: 'PUT', path: '/api/strategy-library/%ZZ',
    body: { name: 'n', definition: W3_VALID_PACK_DEF, expectedVersion: 1 }, state: {} });
  add({ id: 'w3-bad-percent-delete', method: 'DELETE', path: '/api/strategy-library/%ZZ', state: {} });
  add({ id: 'w3-bad-percent-unknown-shape', method: 'GET', path: '/api/strategy-library/point-types/%ZZ', state: {} });
  add({ id: 'w3-bad-percent-query-tolerant', method: 'GET', path: '/api/strategy-library',
    query: { include: '%ZZ' }, state: {} });
  add({ id: 'w3-valid-percent-cjk', method: 'GET', path: '/api/strategy-library/%E4%B8%AD',
    state: { strategy_library: [w3LibRow({ id: '中' })] } });
  add({ id: 'w3-valid-percent-emoji', method: 'GET', path: '/api/strategy-library/%F0%9F%98%80',
    state: { strategy_library: [w3LibRow({ id: '😀' })] } });
  add({ id: 'w3-valid-percent-plus', method: 'GET', path: '/api/strategy-library/a+b',
    state: { strategy_library: [w3LibRow({ id: 'a+b' })] } });
  add({ id: 'w3-valid-percent-plus2', method: 'GET', path: '/api/strategy-library/a%2Bb',
    state: { strategy_library: [w3LibRow({ id: 'a+b' })] } });
  add({ id: 'w3-encoded-literal-falls-to-id', method: 'GET', path: '/api/strategy-library/%6dodule-versions',
    state: { strategy_library: [w3LibRow({ id: 'module-versions' })] } });

  // ---- B5: user objects shaped like the legacy internal markers stay ordinary objects ----
  const B5_MARKER_INF = { $jsNonFiniteNumber: 'Infinity' };
  const B5_MARKER_UNDEF = { $jsUndefined: true };
  add({ id: 'w3-b5-burst-marker-object', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b5-burst', definition: Object.assign({}, W3_VALID_PACK_DEF, { burstCooldown: B5_MARKER_INF }) },
    state: {}, responses: okResp('b5-1', 'b5-burst', 1) });
  add({ id: 'w3-b5-burst-undefined-object', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b5-burst-u', definition: Object.assign({}, W3_VALID_PACK_DEF, { burstCooldown: B5_MARKER_UNDEF }) },
    state: {}, responses: okResp('b5-2', 'b5-burst-u', 1) });
  add({ id: 'w3-b5-description-marker-object', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b5-desc', description: B5_MARKER_INF, definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('b5-3', 'b5-desc', 1) });
  add({ id: 'w3-b5-description-undefined-object', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b5-desc-u', description: B5_MARKER_UNDEF, definition: W3_VALID_PACK_DEF },
    state: {}, responses: okResp('b5-4', 'b5-desc-u', 1) });
  add({ id: 'w3-b5-definition-extra-marker-objects', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b5-extra', definition: {
      buyLegs: [{ condition: 'tokenAgeSec >= 0', extra: B5_MARKER_INF, extraUndef: B5_MARKER_UNDEF }],
      sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
    } }, state: {}, responses: okResp('b5-5', 'b5-extra', 1) });
  add({ id: 'w3-b5-definition-extra-marker-update', method: 'PUT', path: '/api/strategy-library/pack-1',
    body: { name: 'b5-extra-u', definition: {
      buyLegs: [{ condition: 'tokenAgeSec >= 0', extra: B5_MARKER_INF, extraUndef: B5_MARKER_UNDEF }],
      sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
    }, expectedVersion: 1 }, state: { strategy_library: [w3LibRow()] } });
  add({ id: 'w3-b5-get-response-marker-objects', method: 'GET', path: '/api/strategy-library/pack-1',
    state: { strategy_library: [w3LibRow({
      description: B5_MARKER_INF,
      definition: {
        buyLegs: [{ condition: 'tokenAgeSec >= 0', extra: B5_MARKER_INF, extraUndef: B5_MARKER_UNDEF }],
        sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
      },
    })] } });
  add({ id: 'w3-b5-list-response-marker-objects', method: 'GET', path: '/api/strategy-library',
    state: { strategy_library: [w3LibRow({
      description: B5_MARKER_UNDEF,
      definition: {
        buyLegs: [{ condition: 'tokenAgeSec >= 0', extra: B5_MARKER_INF }],
        sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
      },
    })], experiments: [] } });
  add({ id: 'w3-b5-modules-marker-object-error', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b5-mod', definition: Object.assign({}, W3_VALID_PACK_DEF, { modules: B5_MARKER_INF }) },
    state: {} });
  add({ id: 'w3-b5-pointType-marker-object-error', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b5-pt', definition: {
      buyLegs: [{ condition: 'tokenAgeSec >= 0', pointType: B5_MARKER_INF }],
      sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
    } }, state: {} });
  add({ id: 'w3-b5-sellDebounce-marker-object-error', method: 'POST', path: '/api/strategy-library',
    body: { name: 'b5-sd', definition: {
      buyLegs: [{ condition: 'tokenAgeSec >= 0' }],
      sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', sellDebounce: B5_MARKER_INF }],
    } }, state: {} });

  // ---- method / shape guards ----
  add({ id: 'w3-patch-collection', method: 'PATCH', path: '/api/strategy-library', body: {}, state: {} });
  add({ id: 'w3-post-id', method: 'POST', path: '/api/strategy-library/pack-1', body: {}, state: {} });
  add({ id: 'w3-put-collection', method: 'PUT', path: '/api/strategy-library', body: {}, state: {} });
  add({ id: 'w3-deep-unknown', method: 'GET', path: '/api/strategy-library/a/b/c', state: {} });
  return defs;
}

function buildW3RegistryCases() {
  const defs = [];
  const add = (d) => { defs.push(d); return d; };
  const rowAsLiteral = (id) => ({ strategy_library: [w3LibRow({ id, name: 'Row ' + id })] });
  const errBoom = { 'strategy_library.select': { message: 'registry-db-boom', code: 'XX000' } };

  add({ id: 'w3-module-versions', method: 'GET', path: '/api/strategy-library/module-versions', state: {} });
  add({ id: 'w3-module-versions-trailing-slash', method: 'GET', path: '/api/strategy-library/module-versions/', state: {} });
  add({ id: 'w3-module-versions-case-insensitive', method: 'GET', path: '/api/strategy-library/MODULE-VERSIONS', state: {} });
  add({ id: 'w3-module-versions-head', method: 'HEAD', path: '/api/strategy-library/module-versions', state: {} });
  add({ id: 'w3-module-versions-precedence-db-row', method: 'GET', path: '/api/strategy-library/module-versions', state: rowAsLiteral('module-versions') });
  add({ id: 'w3-module-versions-ignore-db-error', method: 'GET', path: '/api/strategy-library/module-versions', state: rowAsLiteral('module-versions'), errors: errBoom });

  add({ id: 'w3-point-types', method: 'GET', path: '/api/strategy-library/point-types', state: {} });
  add({ id: 'w3-point-types-include-condition', method: 'GET', path: '/api/strategy-library/point-types', query: { include: 'condition' }, state: {} });
  add({ id: 'w3-point-types-include-multi', method: 'GET', path: '/api/strategy-library/point-types', query: { include: 'x,condition' }, state: {} });
  add({ id: 'w3-point-types-include-array', method: 'GET', path: '/api/strategy-library/point-types', query: { include: ['x', 'condition'] }, state: {} });
  add({ id: 'w3-point-types-include-other', method: 'GET', path: '/api/strategy-library/point-types', query: { include: 'foo' }, state: {} });
  add({ id: 'w3-point-types-include-empty', method: 'GET', path: '/api/strategy-library/point-types', query: { include: '' }, state: {} });
  add({ id: 'w3-point-types-include-trailing-comma', method: 'GET', path: '/api/strategy-library/point-types', query: { include: 'condition,' }, state: {} });
  add({ id: 'w3-point-types-trailing-slash', method: 'GET', path: '/api/strategy-library/point-types/', state: {} });
  add({ id: 'w3-point-types-case-insensitive', method: 'GET', path: '/api/strategy-library/POINT-TYPES', state: {} });
  add({ id: 'w3-point-types-head', method: 'HEAD', path: '/api/strategy-library/point-types', state: {} });
  add({ id: 'w3-point-types-precedence-db-row', method: 'GET', path: '/api/strategy-library/point-types', state: rowAsLiteral('point-types') });
  add({ id: 'w3-point-types-ignore-db-error', method: 'GET', path: '/api/strategy-library/point-types', state: rowAsLiteral('point-types'), errors: errBoom });

  add({ id: 'w3-sell-point-types', method: 'GET', path: '/api/strategy-library/sell-point-types', state: {} });
  add({ id: 'w3-sell-point-types-include-condition', method: 'GET', path: '/api/strategy-library/sell-point-types', query: { include: 'condition' }, state: {} });
  add({ id: 'w3-sell-point-types-include-multi', method: 'GET', path: '/api/strategy-library/sell-point-types', query: { include: 'x,condition' }, state: {} });
  add({ id: 'w3-sell-point-types-include-array', method: 'GET', path: '/api/strategy-library/sell-point-types', query: { include: ['condition', 'x'] }, state: {} });
  add({ id: 'w3-sell-point-types-include-other', method: 'GET', path: '/api/strategy-library/sell-point-types', query: { include: 'foo' }, state: {} });
  add({ id: 'w3-sell-point-types-trailing-slash', method: 'GET', path: '/api/strategy-library/sell-point-types/', state: {} });
  add({ id: 'w3-sell-point-types-case-insensitive', method: 'GET', path: '/api/strategy-library/SELL-POINT-TYPES', state: {} });
  add({ id: 'w3-sell-point-types-head', method: 'HEAD', path: '/api/strategy-library/sell-point-types', state: {} });
  add({ id: 'w3-sell-point-types-precedence-db-row', method: 'GET', path: '/api/strategy-library/sell-point-types', state: rowAsLiteral('sell-point-types') });
  add({ id: 'w3-sell-point-types-ignore-db-error', method: 'GET', path: '/api/strategy-library/sell-point-types', state: rowAsLiteral('sell-point-types'), errors: errBoom });
  return defs;
}

function w3EncodeValue(v) {
  if (v === undefined) return { $jsUndefined: true };
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return { $jsNumber: 'NaN' };
    if (v === Infinity) return { $jsNumber: 'Infinity' };
    if (v === -Infinity) return { $jsNumber: '-Infinity' };
    if (Object.is(v, -0)) return { $jsNumber: '-0' };
    return v;
  }
  if (Array.isArray(v)) return v.map(w3EncodeValue);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) {
      Object.defineProperty(out, k, {
        value: w3EncodeValue(v[k]), enumerable: true, writable: true, configurable: true,
      });
    }
    return out;
  }
  return v;
}

function buildW3ValidateCases() {
  const svc = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
  const cases = [];
  let seq = 0;
  const add = (slug, target, args, run) => {
    let expect;
    try {
      const result = run(args);
      if (target === 'validateBurstCooldownSection') {
        expect = { valid: result.length === 0, errors: result };
      } else {
        expect = { valid: result.valid, errors: result.errors };
      }
    } catch (e) {
      expect = { thrown: e.message };
    }
    const id = `w3-val-${String(seq++).padStart(3, '0')}-${slug}`;
    cases.push({ id, target, args: w3EncodeValue(args), expect });
  };
  const VP = (slug, definition) => add(slug, 'validatePack', { definition }, (a) => svc.validatePack(a.definition));
  const VL = (slug, side, legs) => add(slug, 'validateLegs', { side, legs }, (a) => svc.validateLegs(a.side, a.legs));
  const VB = (slug, bc) => add(slug, 'validateBurstCooldownSection', { bc }, (a) => svc.validateBurstCooldownSection(a.bc));
  const VE = (slug, pointTypes, packDefinition, omitPack) => {
    const args = omitPack ? { pointTypes } : { pointTypes, packDefinition };
    add(slug, 'validateExperimentPointTypes', args,
      () => svc.validateExperimentPointTypes(pointTypes, omitPack ? undefined : packDefinition));
  };
  const buyLeg = (over = {}) => Object.assign({ condition: 'tokenAgeSec >= 0' }, over);
  const sellLeg = (over = {}) => Object.assign({ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }, over);
  const pack = (over = {}) => Object.assign({ buyLegs: [buyLeg()], sellLegs: [sellLeg()] }, over);

  // ---- validatePack shell / top-level keys ----
  VP('pack-null', null);
  VP('pack-array', []);
  VP('pack-string', 'pack');
  VP('pack-number', 1);
  VP('pack-bool', true);
  VP('pack-empty-object', {});
  VP('pack-missing-buy', { sellLegs: [sellLeg()] });
  VP('pack-missing-sell', { buyLegs: [buyLeg()] });
  VP('pack-buy-not-array', { buyLegs: {}, sellLegs: [sellLeg()] });
  VP('pack-sell-empty', { buyLegs: [buyLeg()], sellLegs: [] });
  VP('pack-buy-empty-sell-empty', { buyLegs: [], sellLegs: [] });
  VP('pack-unknown-top-keys', { zzz: 1, aaa: 2, buyLegs: [buyLeg()], sellLegs: [sellLeg()] });
  VP('pack-valid-minimal', { buyLegs: [buyLeg()], sellLegs: [sellLeg()] });
  VP('pack-valid-with-modules', pack({ modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2', pointType: 'v1', factorCheck: 'v1' } }));
  VP('pack-modules-null', pack({ modules: null }));
  VP('pack-valid-burst-empty', pack({ burstCooldown: {} }));
  VP('pack-valid-burst-defaults', pack({ burstCooldown: { check1Sec: 15, check1MinAbsorbBnb: 0.1, check2ConfirmSec: 8, check2Sec: 30, check2MinAbsorbBnb: 0.05 } }));
  VP('pack-retired-stallClose', pack({ stallClose: { enabled: true } }));
  VP('pack-retired-gatePolicy', pack({ gatePolicy: {} }));
  VP('pack-retired-both-and-unknown', { zzz: 1, buyLegs: [buyLeg()], sellLegs: [sellLeg()], stallClose: {}, gatePolicy: {}, aaa: 2 });
  VP('pack-modules-array', pack({ modules: [] }));
  VP('pack-modules-string', pack({ modules: 'v1' }));
  VP('pack-modules-number', pack({ modules: 1 }));
  VP('pack-modules-unknown-and-bad-version', pack({ modules: { unknownMod: 'v1', cheatCheck: 'v9', actFrontGate: 'v3', pointType: 'v2' } }));
  VP('pack-modules-known-bad-version', pack({ modules: { cheatCheck: 'v3', pointType: 'v2' } }));
  VP('pack-pointtype-enabled-valid', {
    buyLegs: [buyLeg({ pointType: 'market_maker_regular_pit' })], sellLegs: [sellLeg()],
    modules: { pointType: 'v1' },
  });
  VP('pack-pointtype-disabled-binding', {
    buyLegs: [buyLeg({ pointType: 'market_maker_regular_pit' })], sellLegs: [sellLeg()],
    modules: { cheatCheck: 'v2' },
  });
  VP('pack-pointtype-module-null-binding', {
    buyLegs: [buyLeg({ pointType: 'market_maker_regular_pit' })], sellLegs: [sellLeg()],
    modules: { pointType: null },
  });
  VP('pack-pointtype-invalid-id', {
    buyLegs: [buyLeg({ pointType: 'normal' })], sellLegs: [sellLeg()],
    modules: { pointType: 'v1' },
  });
  VP('pack-burst-bad', pack({ burstCooldown: { check1Sec: 0, check2Sec: 1 } }));
  VP('pack-multi-errors-order', {
    zzz: 1, buyLegs: [], sellLegs: [{ condition: 'tokenAgeSec >=', cards: 0 }],
    stallClose: {}, burstCooldown: [], gatePolicy: { a: 1 }, modules: { pointType: null },
  });

  // ---- validateLegs shell / leg shape ----
  for (const [slug, side] of [['both', 'both'], ['upper', 'BUY'], ['null', null], ['number', 1], ['bool', true], ['spaced', ' buy ']]) {
    VL(`legs-side-${slug}`, side, [buyLeg()]);
  }
  VL('legs-null', 'buy', null);
  VL('legs-object', 'buy', {});
  VL('legs-empty', 'buy', []);
  VL('legs-null-leg', 'buy', [null]);
  VL('legs-string-leg', 'buy', ['x']);
  VL('legs-number-leg', 'buy', [1]);
  VL('legs-condition-missing', 'buy', [{}]);
  VL('legs-condition-empty', 'buy', [{ condition: '' }]);
  VL('legs-condition-space', 'buy', [{ condition: '   ' }]);
  VL('legs-condition-number', 'buy', [{ condition: 1 }]);
  VL('legs-buy-valid-minimal', 'buy', [buyLeg()]);
  VL('legs-sell-valid-minimal', 'sell', [sellLeg()]);

  // sell sizing / retired fields
  VL('legs-sell-percentage-zero', 'sell', [sellLeg({ sellPercentage: 0 })]);
  VL('legs-sell-percentage-empty', 'sell', [sellLeg({ sellPercentage: '' })]);
  VL('legs-sell-percentage-null', 'sell', [sellLeg({ sellPercentage: null })]);
  VL('legs-sell-cards-missing', 'sell', [{ condition: 'profitPercent >= 1', bypassDebounce: true }]);
  VL('legs-sell-cards-zero', 'sell', [sellLeg({ cards: 0 })]);
  VL('legs-sell-cards-negative', 'sell', [sellLeg({ cards: -1 })]);
  VL('legs-sell-cards-float', 'sell', [sellLeg({ cards: 1.5 })]);
  VL('legs-sell-cards-string', 'sell', [sellLeg({ cards: '1' })]);
  VL('legs-sell-cards-one', 'sell', [sellLeg({ cards: 1 })]);
  VL('legs-sell-cards-bool', 'sell', [sellLeg({ cards: true })]);
  VL('legs-sell-multi-shaped-errors', 'sell', [{ condition: '', cards: 0, sellPercentage: 1, narrativeTriggerCondition: 'a', narrativeCallCondition: 'b' }]);

  // C84 mutual exclusion
  VL('legs-narrative-mutex-both', 'buy', [buyLeg({ narrativeTriggerCondition: 'tokenAgeSec >= 0', narrativeCallCondition: 'tokenAgeSec >= 1' })]);
  VL('legs-narrative-mutex-trigger-only', 'buy', [buyLeg({ narrativeTriggerCondition: 'tokenAgeSec >= 0' })]);
  VL('legs-narrative-mutex-empty-call', 'buy', [buyLeg({ narrativeTriggerCondition: 'tokenAgeSec >= 0', narrativeCallCondition: '  ' })]);
  VL('legs-narrative-mutex-whitespace-trigger', 'buy', [buyLeg({ narrativeTriggerCondition: '   ', narrativeCallCondition: 'tokenAgeSec >= 1' })]);

  // buyPhase
  VL('legs-buyphase-first', 'buy', [buyLeg({ buyPhase: 'first' })]);
  VL('legs-buyphase-repeat', 'buy', [buyLeg({ buyPhase: 'repeat' })]);
  VL('legs-buyphase-invalid-upper', 'buy', [buyLeg({ buyPhase: 'FIRST' })]);
  VL('legs-buyphase-invalid-number', 'buy', [buyLeg({ buyPhase: 1 })]);
  VL('legs-buyphase-empty', 'buy', [buyLeg({ buyPhase: '' })]);
  VL('legs-buyphase-null', 'buy', [buyLeg({ buyPhase: null })]);
  VL('legs-buyphase-sell', 'sell', [sellLeg({ buyPhase: 'first' })]);

  // debounce
  VL('legs-sell-debounce-missing', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all' }]);
  VL('legs-sell-debounce-bypass-true', 'sell', [sellLeg({ bypassDebounce: true })]);
  VL('legs-sell-debounce-bypass-false', 'sell', [sellLeg({ bypassDebounce: false })]);
  VL('legs-sell-debounce-both', 'sell', [sellLeg({ bypassDebounce: true, sellDebounce: { debounceMs: 100, minTicks: 1, maxWaitMs: 1000 } })]);
  VL('legs-sell-debounce-window', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all', sellDebounce: { debounceMs: 100, minTicks: 1, maxWaitMs: 1000 } }]);
  VL('legs-sell-debounce-missing-key', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all', sellDebounce: { debounceMs: 100, minTicks: 1 } }]);
  VL('legs-sell-debounce-zero-ms', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all', sellDebounce: { debounceMs: 0, minTicks: 1, maxWaitMs: 1000 } }]);
  VL('legs-sell-debounce-zero-ticks', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all', sellDebounce: { debounceMs: 100, minTicks: 0, maxWaitMs: 1000 } }]);
  VL('legs-sell-debounce-null', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all', sellDebounce: null }]);
  VL('legs-sell-debounce-string', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all', sellDebounce: 'x' }]);
  VL('legs-buy-debounce-carried-valid', 'buy', [buyLeg({ sellDebounce: { debounceMs: 100, minTicks: 1, maxWaitMs: 1000 } })]);
  VL('legs-buy-debounce-carried-invalid', 'buy', [buyLeg({ sellDebounce: {} })]);
  VL('legs-buy-bypass-only', 'buy', [buyLeg({ bypassDebounce: true })]);

  // factorSellFilter retired
  VL('legs-fsf-null', 'buy', [buyLeg({ factorSellFilter: null })]);
  VL('legs-fsf-false', 'buy', [buyLeg({ factorSellFilter: false })]);
  VL('legs-fsf-empty-object', 'buy', [buyLeg({ factorSellFilter: {} })]);
  VL('legs-fsf-zero', 'buy', [buyLeg({ factorSellFilter: 0 })]);
  VL('legs-fsf-empty-string', 'buy', [buyLeg({ factorSellFilter: '' })]);

  // sellKind / passGate
  VL('legs-sellkind-bad', 'sell', [sellLeg({ sellKind: 'bad' })]);
  VL('legs-sellkind-detection-no-gate', 'sell', [sellLeg({ sellKind: 'detection' })]);
  VL('legs-sellkind-detection-good-gate', 'sell', [sellLeg({ sellKind: 'detection', passGate: 'weak_zhuang' })]);
  VL('legs-sellkind-detection-bad-gate', 'sell', [sellLeg({ sellKind: 'detection', passGate: 'famous_hold' })]);
  VL('legs-sellkind-proactive', 'sell', [sellLeg({ sellKind: 'proactive' })]);
  VL('legs-sellkind-buy-leg', 'buy', [buyLeg({ sellKind: 'detection' })]);

  // cheatCheckCondition only-buy
  VL('legs-cheat-sell-nonempty', 'sell', [sellLeg({ cheatCheckCondition: 'cheatGrade >= 0' })]);
  VL('legs-cheat-sell-space', 'sell', [sellLeg({ cheatCheckCondition: '   ' })]);
  VL('legs-cheat-buy-valid', 'buy', [buyLeg({ cheatCheckCondition: 'cheatGrade >= 0' })]);
  VL('legs-cheat-buy-unknown', 'buy', [buyLeg({ cheatCheckCondition: 'cheatNope >= 0' })]);

  // pointType binding
  VL('legs-pointtype-sell', 'sell', [sellLeg({ pointType: 'high_hold_retail' })]);
  VL('legs-pointtype-normal', 'buy', [buyLeg({ pointType: 'normal' })]);
  VL('legs-pointtype-unknown', 'buy', [buyLeg({ pointType: 'does_not_exist' })]);
  VL('legs-pointtype-valid', 'buy', [buyLeg({ pointType: 'market_maker_regular_pit' })]);
  VL('legs-pointtype-number', 'buy', [buyLeg({ pointType: 123 })]);
  VL('legs-pointtype-empty-string', 'buy', [buyLeg({ pointType: '' })]);
  VL('legs-pointtype-null', 'buy', [buyLeg({ pointType: null })]);

  // signalGate
  VL('legs-signalgate-string', 'buy', [buyLeg({ signalGate: 'bad' })]);
  VL('legs-signalgate-null', 'buy', [buyLeg({ signalGate: null })]);
  VL('legs-signalgate-empty', 'buy', [buyLeg({ signalGate: {} })]);
  VL('legs-signalgate-max-zero', 'buy', [buyLeg({ signalGate: { maxTriggers: 0 } })]);
  VL('legs-signalgate-valid', 'buy', [buyLeg({ signalGate: { maxTriggers: 1 } })]);
  VL('legs-signalgate-sell', 'sell', [sellLeg({ signalGate: { maxTriggers: 1 } })]);
  VL('legs-signalgate-conflict-trigger', 'buy', [buyLeg({ signalGate: { maxTriggers: 1 }, narrativeTriggerCondition: 'tokenAgeSec >= 0' })]);
  VL('legs-signalgate-conflict-all', 'buy', [buyLeg({
    signalGate: { maxTriggers: 1 },
    narrativeTriggerCondition: 'tokenAgeSec >= 0',
    narrativeCallCondition: 'tokenAgeSec >= 1',
    narrativePrefetchCondition: 'tokenAgeSec >= 2',
    preBuyCheckCondition: 'earlyTradesRouterPct >= 0',
    repeatBuyCheckCondition: 'earlyTradesRouterPct >= 0',
    gmgnCheckCondition: 'gmgnRiskCovered >= 0',
    cheatCheckCondition: 'cheatGrade >= 0',
  })]);
  VL('legs-signalgate-recheck-syntax', 'buy', [buyLeg({ signalGate: { maxTriggers: 1, recheckCondition: 'tokenAgeSec >=' } })]);
  VL('legs-signalgate-recheck-unknown', 'buy', [buyLeg({ signalGate: { maxTriggers: 1, recheckCondition: 'notAFactor > 1' } })]);
  VL('legs-signalgate-recheck-valid', 'buy', [buyLeg({ signalGate: { maxTriggers: 1, recheckCondition: 'tokenAgeSec >= 1' } })]);
  VL('legs-signalgate-recheck-empty', 'buy', [buyLeg({ signalGate: { maxTriggers: 1, recheckCondition: '' } })]);
  VL('legs-signalgate-bp-level-bad', 'buy', [buyLeg({ signalGate: { maxTriggers: 1, bpPassLevels: ['good', 'bad'] } })]);

  // CONDITION_FIELDS: eight fields × (valid / syntax / unknown)
  const fieldSpecs = [
    ['condition', 'tokenAgeSec >= 0'],
    ['narrativeCallCondition', 'tokenAgeSec >= 0'],
    ['narrativePrefetchCondition', 'tokenAgeSec >= 0'],
    ['narrativeTriggerCondition', 'tokenAgeSec >= 0'],
    ['cheatCheckCondition', 'cheatGrade >= 0'],
    ['preBuyCheckCondition', 'earlyTradesRouterPct >= 0'],
    ['repeatBuyCheckCondition', 'earlyTradesRouterPct >= 0'],
    ['gmgnCheckCondition', 'gmgnRiskCovered >= 0'],
  ];
  for (const [field, validExpr] of fieldSpecs) {
    if (field !== 'condition') {
      VL(`legs-field-${field}-valid`, 'buy', [buyLeg({ [field]: validExpr })]);
    }
    VL(`legs-field-${field}-syntax`, 'buy', [buyLeg({ [field]: 'tokenAgeSec >=' })]);
    VL(`legs-field-${field}-unknown`, 'buy', [buyLeg({ [field]: 'zzzNotAFactor >= 0' })]);
  }
  VL('legs-condition-and-operator', 'buy', [buyLeg({ condition: 'tokenAgeSec >= 0 && tokenAgeSec >= 1' })]);
  VL('legs-condition-is-null-valid', 'buy', [buyLeg({ condition: 'tokenAgeSec IS NULL OR tokenAgeSec >= 0' })]);
  VL('legs-condition-is-invalid', 'buy', [buyLeg({ condition: 'tokenAgeSec IS' })]);
  VL('legs-multi-leg-errors-order', 'buy', [buyLeg({ condition: '' }), 'x', buyLeg({ buyPhase: 'bad' })]);

  // ---- validateBurstCooldownSection ----
  VB('burst-null', null);
  VB('burst-array', []);
  VB('burst-string', 'x');
  VB('burst-number', 1);
  VB('burst-bool', true);
  VB('burst-empty', {});
  VB('burst-c1-min', { check1Sec: 1 });
  VB('burst-c1-max', { check1Sec: 600 });
  VB('burst-c1-zero', { check1Sec: 0 });
  VB('burst-c1-over', { check1Sec: 601 });
  VB('burst-c1-float', { check1Sec: 1.5 });
  VB('burst-c1-string', { check1Sec: '15' });
  VB('burst-c1-null', { check1Sec: null });
  VB('burst-c1-bool', { check1Sec: true });
  VB('burst-absorb1-min', { check1MinAbsorbBnb: 0 });
  VB('burst-absorb1-max', { check1MinAbsorbBnb: 100 });
  VB('burst-absorb1-neg', { check1MinAbsorbBnb: -0.1 });
  VB('burst-absorb1-over', { check1MinAbsorbBnb: 100.1 });
  VB('burst-absorb1-string', { check1MinAbsorbBnb: '1' });
  VB('burst-absorb1-bool', { check1MinAbsorbBnb: true });
  VB('burst-absorb1-null', { check1MinAbsorbBnb: null });
  VB('burst-confirm-min', { check2ConfirmSec: 1 });
  VB('burst-confirm-max', { check2ConfirmSec: 600 });
  VB('burst-confirm-zero', { check2ConfirmSec: 0 });
  VB('burst-confirm-over', { check2ConfirmSec: 601 });
  VB('burst-confirm-float', { check2ConfirmSec: 1.5 });
  VB('burst-c2-min', { check2Sec: 2 });
  VB('burst-c2-max', { check2Sec: 3600 });
  VB('burst-c2-low', { check2Sec: 1 });
  VB('burst-c2-over', { check2Sec: 3601 });
  VB('burst-c2-float', { check2Sec: 2.5 });
  VB('burst-absorb2-min', { check2MinAbsorbBnb: 0 });
  VB('burst-absorb2-max', { check2MinAbsorbBnb: 100 });
  VB('burst-absorb2-neg', { check2MinAbsorbBnb: -1 });
  VB('burst-absorb2-over', { check2MinAbsorbBnb: 101 });
  VB('burst-absorb2-string', { check2MinAbsorbBnb: '1' });
  VB('burst-order-default-c1', { check1Sec: 30 });
  VB('burst-order-default-c2', { check2Sec: 10 });
  VB('burst-order-equal', { check1Sec: 20, check2Sec: 20 });
  VB('burst-order-adjacent-ok', { check1Sec: 20, check2Sec: 21 });
  VB('burst-order-max-both', { check1Sec: 600, check2Sec: 600 });
  VB('burst-order-wide', { check1Sec: 600, check2Sec: 3600 });
  VB('burst-order-invalid-both', { check1Sec: 700, check2Sec: 1 });
  VB('burst-order-zero-c1', { check1Sec: 0, check2Sec: 2 });
  VB('burst-order-string-c1', { check1Sec: '5' });
  VB('burst-order-float-c2', { check1Sec: 30, check2Sec: 30.5 });

  // ---- validateExperimentPointTypes ----
  VE('pt-null-types-missing-pack', null, undefined, true);
  VE('pt-null-types-pack-null', null, null);
  VE('pt-null-types-pack-ok', null, { modules: { pointType: 'v1' } });
  VE('pt-array-types', [], { modules: { pointType: 'v1' } });
  VE('pt-empty-object', {}, { modules: { pointType: 'v1' } });
  VE('pt-empty-active', { active: {} }, { modules: { pointType: 'v1' } });
  VE('pt-array-active', { active: [] }, { modules: { pointType: 'v1' } });
  VE('pt-normal-false', { active: { normal: false } }, { modules: { pointType: 'v1' } });
  VE('pt-normal-true', { active: { normal: true } }, { modules: { pointType: 'v1' } });
  VE('pt-valid-override', { active: { normal: true, high_hold_retail: false } }, { modules: { pointType: 'v1' } });
  VE('pt-unknown-key', { active: { normal: true }, foo: 1 }, { modules: { pointType: 'v1' } });
  VE('pt-unknown-type', { active: { normal: true, nope_type: true } }, { modules: { pointType: 'v1' } });
  VE('pt-non-boolean', { active: { normal: true, high_hold_retail: 'yes' } }, { modules: { pointType: 'v1' } });
  VE('pt-pack-null', { active: { normal: true } }, null);
  VE('pt-pack-empty', { active: { normal: true } }, {});
  VE('pt-pack-modules-null', { active: { normal: true } }, { modules: null });
  VE('pt-pack-modules-array', { active: { normal: true } }, { modules: [] });
  VE('pt-pack-modules-empty', { active: { normal: true } }, { modules: {} });
  VE('pt-pack-pointtype-null', { active: { normal: true } }, { modules: { pointType: null } });
  VE('pt-pack-pointtype-v1', { active: { normal: true } }, { modules: { pointType: 'v1' } });
  VE('pt-pack-pointtype-v2', { active: { normal: true } }, { modules: { pointType: 'v2' } });
  VE('pt-both-invalid', { active: { normal: false } }, { buyLegs: [], sellLegs: [] });
  VE('pt-invalid-types-and-missing-modules', { active: { nope: true } }, { modules: { cheatCheck: 'v2' } });

  // ---- B2: JSON number overflow ±Infinity semantics ----
  VP('inf-definition', Infinity);
  VP('inf-burst-section', Object.assign({ buyLegs: [buyLeg()], sellLegs: [sellLeg()] }, { burstCooldown: Infinity }));
  VP('inf-modules', Object.assign({ buyLegs: [buyLeg()], sellLegs: [sellLeg()] }, { modules: Infinity }));
  VP('inf-stallClose', Object.assign({ buyLegs: [buyLeg()], sellLegs: [sellLeg()] }, { stallClose: Infinity }));
  VP('inf-buy-phase', { buyLegs: [buyLeg({ buyPhase: Infinity })], sellLegs: [sellLeg()] });
  VP('inf-point-type', { buyLegs: [buyLeg({ pointType: Infinity })], sellLegs: [sellLeg()] });
  VP('inf-sell-percentage', { buyLegs: [buyLeg()], sellLegs: [sellLeg({ sellPercentage: Infinity })] });
  VP('inf-factor-sell-filter', { buyLegs: [buyLeg({ factorSellFilter: Infinity })], sellLegs: [sellLeg()] });
  VP('inf-cards', { buyLegs: [buyLeg()], sellLegs: [sellLeg({ cards: Infinity })] });
  VP('inf-cheat-buy', { buyLegs: [buyLeg({ cheatCheckCondition: Infinity })], sellLegs: [sellLeg()] });
  VP('inf-trigger-call-bind', { buyLegs: [buyLeg({ narrativeTriggerCondition: Infinity, narrativeCallCondition: 'tokenAgeSec >= 0' })], sellLegs: [sellLeg()] });
  VP('inf-buy-leg-element', { buyLegs: [Infinity], sellLegs: [sellLeg()] });
  VP('neg-inf-buy-phase', { buyLegs: [buyLeg({ buyPhase: -Infinity })], sellLegs: [sellLeg()] });
  VL('legs-inf-condition', 'buy', [{ condition: Infinity }]);
  VL('legs-inf-buy-phase', 'buy', [buyLeg({ buyPhase: Infinity })]);
  VL('legs-inf-point-type', 'buy', [buyLeg({ pointType: Infinity })]);
  VL('legs-inf-cards', 'sell', [sellLeg({ cards: Infinity })]);
  VL('legs-inf-sell-debounce', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all', sellDebounce: { debounceMs: Infinity, minTicks: 1, maxWaitMs: 1000 } }]);
  VL('legs-inf-signal-gate', 'buy', [buyLeg({ signalGate: { maxTriggers: Infinity } })]);
  VB('burst-inf-c1', { check1Sec: Infinity });
  VB('burst-inf-c2', { check2Sec: Infinity });
  VB('burst-neg-inf-c1', { check1Sec: -Infinity });
  VB('burst-inf-order-string', { check1Sec: Infinity, check2Sec: '30' });
  VE('pt-inf-types', Infinity, { modules: { pointType: 'v1' } });
  VE('pt-inf-pack', { active: { normal: true } }, Infinity);

  // ---- N1: relational ToPrimitive (objects/arrays vs primitives) ----
  VB('rel-obj-empty-str30', { check1Sec: {}, check2Sec: '30' });
  VB('rel-obj-empty-empty', { check1Sec: {}, check2Sec: '' });
  VB('rel-arr-empty-empty', { check1Sec: [], check2Sec: '' });
  VB('rel-obj-empty-arr', { check1Sec: {}, check2Sec: [] });
  VB('rel-obj-empty-obj', { check1Sec: {}, check2Sec: {} });
  VB('rel-arr-str5', { check1Sec: [], check2Sec: '5' });
  VB('rel-str-arr', { check1Sec: '5', check2Sec: [] });
  VB('rel-num-obj', { check1Sec: {}, check2Sec: 30 });
  VB('rel-obj-num', { check1Sec: 30, check2Sec: {} });
  VB('rel-arr-nested-obj', { check1Sec: [1, [2]], check2Sec: '1,2' });

  // ---- B4: ToPrimitive TypeError / prototype-key quirks (validateLegs) ----
  VL('throw-trigger-toString', 'buy', [buyLeg({ narrativeTriggerCondition: { toString: 1 } })]);
  VL('throw-trigger-toString-null', 'buy', [buyLeg({ narrativeTriggerCondition: { toString: null } })]);
  VL('throw-call-toString', 'buy', [buyLeg({ narrativeTriggerCondition: 'tokenAgeSec >= 0', narrativeCallCondition: { toString: 1 } })]);
  VL('call-toString-shortcircuit', 'buy', [buyLeg({ narrativeCallCondition: { toString: 1 } })]);
  VL('throw-cheat-toString', 'buy', [buyLeg({ cheatCheckCondition: { toString: 1 } })]);
  VL('throw-cheat-toString-sell', 'sell', [sellLeg({ cheatCheckCondition: { toString: 1 } })]);
  VL('throw-conflict-toString', 'buy', [buyLeg({ signalGate: { maxTriggers: 1 }, preBuyCheckCondition: { toString: 1 } })]);
  VL('throw-sellkind-toString', 'sell', [sellLeg({ sellKind: { toString: 1 } })]);
  VL('throw-passgate-toString', 'sell', [sellLeg({ sellKind: 'detection', passGate: { toString: 1 } })]);
  VL('throw-sd-value-toString', 'sell', [sellLeg({ sellDebounce: { debounceMs: { toString: 1 }, minTicks: 1, maxWaitMs: 1000 } })]);
  VL('throw-sd-bytype-debounce-toString', 'sell', [sellLeg({ sellDebounce: { byType: { normal: { debounceMs: { toString: 1 }, minTicks: 1, maxWaitMs: 1000 } } } })]);
  VL('throw-sd-bytype-value-toString', 'sell', [sellLeg({ sellDebounce: { byType: { normal: { debounceMs: 100, minTicks: { toString: 1 }, maxWaitMs: 1000 } } } })]);
  for (const [k, v] of [
    ['toString', 1], ['valueOf', 1], ['constructor', 1], ['__proto__', 1],
    ['hasOwnProperty', 1], ['isPrototypeOf', 1], ['propertyIsEnumerable', 1],
    ['toLocaleString', 1], ['__defineGetter__', 1], ['__lookupSetter__', 1],
  ]) {
    const sd = {};
    Object.defineProperty(sd, k, { value: v, enumerable: true, writable: true, configurable: true });
    VL(`throw-sd-proto-${k}`, 'sell', [sellLeg({ sellDebounce: sd })]);
  }
  for (const k of ['toString', 'constructor', '__proto__']) {
    const entry = { debounceMs: 100, minTicks: 1, maxWaitMs: 1000 };
    Object.defineProperty(entry, k, { value: 1, enumerable: true, writable: true, configurable: true });
    VL(`throw-sd-bytype-proto-${k}`, 'sell', [sellLeg({ sellDebounce: { byType: { normal: entry } } })]);
  }
  VL('sd-proto-null-skip', 'sell', [sellLeg({ sellDebounce: { toString: null } })]);
  VL('sd-proto-null-skip-constructor', 'sell', [sellLeg({ sellDebounce: { constructor: null } })]);
  VL('burst-c1-toString-buy-control', 'buy', [buyLeg()]);
  VB('throw-burst-c1-toString', { check1Sec: { toString: 1 } });
  VB('throw-burst-c2-toString', { check2Sec: { toString: 1 } });
  VB('throw-burst-both-toString', { check1Sec: { toString: 1 }, check2Sec: { toString: 1 } });
  // ---- B5: marker-shaped user objects are ordinary objects in pure validate too ----
  VP('marker-inf-extra', { buyLegs: [buyLeg({ extra: { $jsNonFiniteNumber: 'Infinity' } })], sellLegs: [sellLeg()] });
  VP('marker-inf-burst-object', Object.assign({ buyLegs: [buyLeg()], sellLegs: [sellLeg()] }, { burstCooldown: { $jsNonFiniteNumber: 'Infinity' } }));
  VP('marker-inf-modules-object', Object.assign({ buyLegs: [buyLeg()], sellLegs: [sellLeg()] }, { modules: { $jsNonFiniteNumber: 'Infinity' } }));

  VP('throw-pack-leg-trigger-toString', { buyLegs: [buyLeg({ narrativeTriggerCondition: { toString: 1 } })], sellLegs: [sellLeg()] });
  VP('throw-pack-burst-toString', Object.assign({ buyLegs: [buyLeg()], sellLegs: [sellLeg()] }, { burstCooldown: { check1Sec: { toString: 1 } } }));
  VL('valueOf-object-no-throw', 'sell', [sellLeg({ sellKind: { valueOf: 1 } })]);
  VL('array-of-toString-throw', 'buy', [buyLeg({ narrativeTriggerCondition: [{ toString: 1 }] })]);
  VL('array-of-valueOf-no-throw', 'buy', [buyLeg({ narrativeTriggerCondition: [{ valueOf: 1 }] })]);
  VL('json-stringify-object-no-throw', 'buy', [buyLeg({ pointType: { toString: 1 } })]);
  VL('json-stringify-buyphase-no-throw', 'buy', [buyLeg({ buyPhase: { toString: 1 } })]);
  VL('condition-object-toString-no-throw', 'buy', [{ condition: { toString: 1 } }]);

  // ---- N5: sellDebounce.byType + validateExperimentPointTypes.cardQuota ----
  VL('sd-bytype-valid', 'sell', [{ condition: 'profitPercent >= 1', cards: 'all', sellDebounce: { debounceMs: 100, minTicks: 1, maxWaitMs: 1000, byType: { normal: { debounceMs: 50, minTicks: 0, maxWaitMs: 500 }, ultra_cap: { debounceMs: 200, minTicks: 2, maxWaitMs: 2000 } } } }]);
  VL('sd-bytype-unknown-type', 'sell', [sellLeg({ sellDebounce: { byType: { nope: { debounceMs: 100, minTicks: 1, maxWaitMs: 1000 } } } })]);
  VL('sd-bytype-missing-keys', 'sell', [sellLeg({ sellDebounce: { byType: { normal: { debounceMs: 100, minTicks: 1 } } } })]);
  VL('sd-bytype-unknown-key', 'sell', [sellLeg({ sellDebounce: { byType: { normal: { debounceMs: 100, minTicks: 1, maxWaitMs: 1000, extra: 1 } } } })]);
  VL('sd-bytype-debounce-zero', 'sell', [sellLeg({ sellDebounce: { byType: { normal: { debounceMs: 0, minTicks: 1, maxWaitMs: 1000 } } } })]);
  VL('sd-bytype-debounce-string', 'sell', [sellLeg({ sellDebounce: { byType: { normal: { debounceMs: '50', minTicks: '1', maxWaitMs: '1000' } } } })]);
  VL('sd-bytype-not-object', 'sell', [sellLeg({ sellDebounce: { byType: [] } })]);
  VE('pt-cardquota-valid', { active: { normal: true }, cardQuota: { high_hold_retail: 0.5, normal: 1 } }, { modules: { pointType: 'v1' } });
  VE('pt-cardquota-unknown-type', { active: { normal: true }, cardQuota: { nope: 0.5 } }, { modules: { pointType: 'v1' } });
  VE('pt-cardquota-out-of-range', { active: { normal: true }, cardQuota: { high_hold_retail: 1.5 } }, { modules: { pointType: 'v1' } });
  VE('pt-cardquota-zero', { active: { normal: true }, cardQuota: { high_hold_retail: 0 } }, { modules: { pointType: 'v1' } });
  VE('pt-cardquota-string', { active: { normal: true }, cardQuota: { high_hold_retail: '0.5' } }, { modules: { pointType: 'v1' } });
  VE('pt-cardquota-empty', { active: { normal: true }, cardQuota: {} }, { modules: { pointType: 'v1' } });
  VE('pt-cardquota-non-object', { active: { normal: true }, cardQuota: [] }, { modules: { pointType: 'v1' } });
  return cases;
}

function recordW3() {
  assertBaselineClean();
  fs.mkdirSync(W3_OUT_DIR, { recursive: true });
  const pending = [];
  const counts = {};

  const endpointDefs = buildW3EndpointCases();
  const registryDefs = buildW3RegistryCases();
  const buckets = [
    ['strategy_library_endpoints.json', 'w3-strategy-library-endpoints', 'W3 strategy library CRUD/usage/validation HTTP fixtures', endpointDefs],
    ['registries.json', 'w3-registries', 'W3 point-types / sell-point-types / module-versions registry fixtures', registryDefs],
  ];
  for (const [file, docId, desc, defs] of buckets) {
    const built = defs.map((d) => w2BuildCase(d));
    const results = w2RunGroup(Object.assign({}, FAKE_DB_BOOT), built.map((b) => b.child));
    const cases = [];
    for (const b of built) {
      const result = results[b.child.id];
      if (!result) throw new Error(`missing w3 child result for ${b.child.id}`);
      const caseObj = b.caseObj;
      caseObj.expect = w3ExpectFromChild(result);
      cases.push(caseObj);
    }
    counts[file] = writeW3Fixture(file, docId, desc, cases, pending);
  }

  const validateCases = buildW3ValidateCases();
  const validateDoc = {
    schema: 'w3-validate/v1',
    id: 'w3-validate-pack',
    slice: 'w3',
    description: 'W3 validatePack / validateLegs / validateBurstCooldownSection / validateExperimentPointTypes pure-function fixtures',
    cases: validateCases,
  };
  pending.push({ file: 'validate_pack_cases.json', content: JSON.stringify(validateDoc, null, 2) + '\n' });
  counts['validate_pack_cases.json'] = validateCases.length;

  if (CHECK_MODE) {
    let ok = true;
    for (const { file, content } of pending) {
      const target = path.join(W3_OUT_DIR, file);
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== content) {
        console.error(`fixture diff: w3/${file}`);
        ok = false;
      }
    }
    console.log(JSON.stringify({ ok, check: true, outDir: path.relative(ROOT, W3_OUT_DIR), counts }));
    if (!ok) process.exit(1);
  } else {
    for (const { file, content } of pending) {
      fs.writeFileSync(path.join(W3_OUT_DIR, file), content);
    }
    console.log(JSON.stringify({ ok: true, outDir: path.relative(ROOT, W3_OUT_DIR), counts }));
  }
}

// Independent W3 JS oracle: runs targeted probes against the real JS baseline
// (via the same fake DB injection, WITHOUT reading fixture files) and asserts
// the documented W3 quirks. Exit 0 = all oracle assertions hold.
function runW3Oracle() {
  const svc = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
  const packDef = {
    buyLegs: [{ condition: 'tokenAgeSec >= 0' }],
    sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }],
    modules: { cheatCheck: 'v2', actFrontGate: 'v2', buyPointCheck: 'v2' },
  };
  const row = (over = {}) => Object.assign({
    id: 'pack-1', name: 'Pack One', description: 'desc', definition: packDef, version: 1,
    created_at: '2026-12-25T00:00:10.000Z', updated_at: '2026-12-25T00:00:20.000Z',
  }, over);
  const defs = [
    { id: 'o-literal-precedence', method: 'GET', path: '/api/strategy-library/module-versions',
      state: { strategy_library: [row({ id: 'module-versions' })] } },
    { id: 'o-point-types', method: 'GET', path: '/api/strategy-library/point-types', state: {} },
    { id: 'o-point-types-cond', method: 'GET', path: '/api/strategy-library/point-types',
      query: { include: 'x,condition' }, state: {} },
    { id: 'o-sell-point-types', method: 'GET', path: '/api/strategy-library/sell-point-types', state: {} },
    { id: 'o-sell-point-types-cond', method: 'GET', path: '/api/strategy-library/sell-point-types',
      query: { include: 'condition' }, state: {} },
    { id: 'o-list-order', method: 'GET', path: '/api/strategy-library',
      state: { strategy_library: [
        row({ id: 'b', created_at: '2026-12-25T00:02:00.000Z', definition: { buyLegs: [1, 2], sellLegs: [1] } }),
        row({ id: 'a', created_at: '2026-12-25T00:01:00.000Z' }),
      ], experiments: [
        { id: 'e1', config: { strategyId: 'a' } },
        { id: 'e2', config: { strategyId: 'a' } },
        { id: 'e3', config: { strategyId: 'b' } },
        { id: 'e4', config: 'a' },
      ] } },
    { id: 'o-list-db-error', method: 'GET', path: '/api/strategy-library', state: {},
      errors: { 'strategy_library.select': { message: 'boom', code: 'XX000' } } },
    { id: 'o-get-missing', method: 'GET', path: '/api/strategy-library/missing', state: {} },
    { id: 'o-get-db-error', method: 'GET', path: '/api/strategy-library/pack-1', state: { strategy_library: [row()] },
      errors: { 'strategy_library.select': { message: 'get-boom', code: 'XX000' } } },
    { id: 'o-get-usage-as-id', method: 'GET', path: '/api/strategy-library/usage',
      state: { strategy_library: [row({ id: 'usage' })] } },
    { id: 'o-update-ok', method: 'PUT', path: '/api/strategy-library/pack-1',
      body: { name: '  New  ', description: 'nd', definition: packDef, expectedVersion: 1 },
      state: { strategy_library: [row()] } },
    { id: 'o-update-mismatch', method: 'PUT', path: '/api/strategy-library/pack-1',
      body: { name: 'n', definition: packDef, expectedVersion: 0 }, state: { strategy_library: [row()] } },
    { id: 'o-update-missing-row', method: 'PUT', path: '/api/strategy-library/missing',
      body: { name: 'n', definition: packDef, expectedVersion: 1 }, state: {} },
    { id: 'o-update-order-select-first', method: 'PUT', path: '/api/strategy-library/pack-1',
      body: { name: 'n', definition: { buyLegs: [], sellLegs: [] }, expectedVersion: 1 },
      state: { strategy_library: [row()] } },
    { id: 'o-update-dup', method: 'PUT', path: '/api/strategy-library/pack-1',
      body: { name: '  dup  ', definition: packDef, expectedVersion: 1 },
      state: { strategy_library: [row()] },
      errors: { 'strategy_library.update': { code: '23505', message: 'duplicate key' } } },
    { id: 'o-create-ok', method: 'POST', path: '/api/strategy-library',
      body: { name: '  new  ', description: 5, definition: packDef },
      state: {}, responses: { 'strategy_library.insert': [{ id: 'new-id', name: 'new', version: 1 }] } },
    { id: 'o-create-bad-pack', method: 'POST', path: '/api/strategy-library',
      body: { name: 'x', definition: { buyLegs: [], sellLegs: [], stallClose: {} } }, state: {} },
    { id: 'o-create-def-null', method: 'POST', path: '/api/strategy-library',
      body: { name: 'x', definition: null }, state: {} },
    { id: 'o-create-def-missing', method: 'POST', path: '/api/strategy-library',
      body: { name: 'x' }, state: {} },
    { id: 'o-create-desc-null', method: 'POST', path: '/api/strategy-library',
      body: { name: 'n', description: null, definition: packDef }, state: {},
      responses: { 'strategy_library.insert': [{ id: 'id2', name: 'n', version: 1 }] } },
    { id: 'o-create-dup', method: 'POST', path: '/api/strategy-library',
      body: { name: '  dup  ', definition: packDef }, state: {},
      errors: { 'strategy_library.insert': { code: '23505', message: 'dup' } } },
    { id: 'o-create-db-error', method: 'POST', path: '/api/strategy-library',
      body: { name: 'n', definition: packDef }, state: {},
      errors: { 'strategy_library.insert': { code: 'XX000', message: 'insert-boom' } } },
    { id: 'o-delete-basic', method: 'DELETE', path: '/api/strategy-library/pack-1',
      state: { strategy_library: [row()], experiments: [
        { id: 'e1', config: { strategyId: 'pack-1' } }, { id: 'e2', config: { strategyId: 'pack-1' } },
      ] } },
    { id: 'o-delete-missing', method: 'DELETE', path: '/api/strategy-library/missing', state: {} },
    { id: 'o-delete-usage-error', method: 'DELETE', path: '/api/strategy-library/pack-1',
      state: { strategy_library: [row()] },
      errors: { 'experiments.select': { message: 'usage-boom', code: 'XX000' } } },
    { id: 'o-delete-error', method: 'DELETE', path: '/api/strategy-library/pack-1',
      state: { strategy_library: [row()] },
      errors: { 'strategy_library.delete': { message: 'del-boom', code: 'XX000' } } },
    { id: 'o-usage-basic', method: 'GET', path: '/api/strategy-library/pack-a/usage',
      state: { experiments: [
        { id: 'e1', config: { strategyId: 'pack-a' } },
        { id: 'e2', config: { strategyId: 'pack-a ' } },
        { config: { strategyId: 'pack-a' } },
        { id: 'e4', config: 'pack-a' },
      ] } },
    { id: 'o-usage-error', method: 'GET', path: '/api/strategy-library/pack-a/usage', state: {},
      errors: { 'experiments.select': { message: 'usage-err', code: 'XX000' } } },
    { id: 'o-head-list', method: 'HEAD', path: '/api/strategy-library',
      state: { strategy_library: [row()] } },
    { id: 'o-post-id-404', method: 'POST', path: '/api/strategy-library/pack-1', body: {}, state: {} },
    { id: 'o-patch-404', method: 'PATCH', path: '/api/strategy-library', body: {}, state: {} },
    { id: 'o-b1-float-update', method: 'PUT', path: '/api/strategy-library/pack-1',
      body: { name: 'f', description: 'd', expectedVersion: 1,
        definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0', a: 1e-6, b: 1e20, c: 1e-7 }],
          sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } },
      state: { strategy_library: [row()] } },
    { id: 'o-b2-inf-desc', method: 'POST', path: '/api/strategy-library',
      body: `{"name":"n","description":1e400,"definition":${JSON.stringify(packDef)}}`,
      state: {}, responses: { 'strategy_library.insert': [{ id: 'i', name: 'n', version: 1 }] } },
    { id: 'o-b2-inf-pointtype', method: 'POST', path: '/api/strategy-library',
      body: `{"name":"n","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","pointType":1e400}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}`,
      state: {} },
    { id: 'o-b3-bad-percent', method: 'GET', path: '/api/strategy-library/%ZZ',
      state: { strategy_library: [row({ id: '%ZZ' })] } },
    { id: 'o-b4-desc-toString', method: 'POST', path: '/api/strategy-library',
      body: { name: 'n', description: { toString: 1 }, definition: packDef }, state: {} },
    { id: 'o-b4-sd-proto', method: 'POST', path: '/api/strategy-library',
      body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', sellDebounce: { toString: 1 } }] } },
      state: {} },
    { id: 'o-b4-leg-cheat-toString', method: 'POST', path: '/api/strategy-library',
      body: { name: 'n', definition: { buyLegs: [{ condition: 'tokenAgeSec >= 0', cheatCheckCondition: { toString: 1 } }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] } },
      state: {} },
  ];
  const built = defs.map((d) => w2BuildCase(d));
  const results = w2RunGroup(Object.assign({}, FAKE_DB_BOOT), built.map((b) => b.child));
  const checks = [];
  const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: cond ? undefined : detail });
  const get = (id) => {
    const r = results[id];
    let json = null;
    try { json = JSON.parse(r.body_text); } catch (e) {}
    return { r, json };
  };
  {
    const { r, json } = get('o-literal-precedence');
    check('route order: /module-versions literal wins over :id, 0 DB calls',
      r.status === 200 && json && json.data && Array.isArray(json.data.factorCheck) && r.db_calls.length === 0,
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-point-types');
    const types = json && json.data && json.data.types;
    const keys = types && Object.keys(types[0]);
    check('point-types shape: PT333 29 types {id,label,active}, no condition key',
      r.status === 200 && json.data.version === 'PT333' && types.length === 29
        && keys.join(',') === 'id,label,active' && types[28].id === 'normal' && types[28].active === true,
      { status: r.status, version: json && json.data && json.data.version, len: types && types.length, keys });
    check('point-types raw key order',
      r.body_text.startsWith('{"success":true,"data":{"version":"PT333","types":[{"id":"'),
      r.body_text.slice(0, 120));
  }
  {
    const { r, json } = get('o-point-types-cond');
    const types = json && json.data && json.data.types;
    check('point-types include=x,condition adds condition (normal null)',
      r.status === 200 && types && Object.keys(types[0]).join(',') === 'id,label,active,condition'
        && typeof types[0].condition === 'string' && types[28].condition === null,
      { status: r.status, first: types && types[0], normal: types && types[28] });
  }
  {
    const { r, json } = get('o-sell-point-types');
    const d = json && json.data;
    const types = d && d.types;
    const gates = d && d.gates;
    check('sell-point-types: SPT8 7 types no condition, gates 7, weak_zhuang pass/null',
      r.status === 200 && d.version === 'SPT8' && types.length === 7
        && Object.keys(types[0]).join(',') === 'id,label,active,policy,note'
        && gates.length === 7 && gates[0].id === 'weak_zhuang' && gates[0].policyKey === null && gates[0].kind === 'pass'
        && gates[1].kind === 'filter',
      { status: r.status, keys: types && Object.keys(types[0]), gates });
    check('sell-point-types lines/labels',
      d && d.lines.megaCapBnb === 40 && d.lines.ultraCapBnb === 27 && d.lines.highCapBnb === 13.4
        && d.lines.midCapBnb === 8.1 && d.lines.lowCapBnb === 6 && d.lines.usdPerBnb === 745
        && d.labels.exempt.mm_loss_broken && d.labels.offBy.policy_skip
        && Object.keys(d.labels.exempt).length === 9 && Object.keys(d.labels.offBy).length === 4,
      { status: r.status, d });
  }
  {
    const { r, json } = get('o-sell-point-types-cond');
    const types = json && json.data && json.data.types;
    check('sell-point-types include=condition: keys order + normal null',
      r.status === 200 && Object.keys(types[0]).join(',') === 'id,label,active,policy,note,condition'
        && typeof types[0].condition === 'string' && types[6].condition === null,
      { status: r.status, first: types && types[0], normal: types && types[6] });
  }
  {
    const { r, json } = get('o-list-order');
    const items = json && json.data;
    check('list: created_at asc + buy/sell/usage counts; key order',
      r.status === 200 && items.length === 2 && items[0].id === 'a' && items[0].usageCount === 2
        && items[1].buyLegCount === 2 && items[1].sellLegCount === 1 && items[1].usageCount === 1
        && Object.keys(items[0]).join(',') === 'id,name,description,definition,version,created_at,updated_at,buyLegCount,sellLegCount,usageCount'
        && r.db_calls.length === 2
        && r.db_calls[0].columns === 'id, name, description, definition, version, created_at, updated_at'
        && r.db_calls[0].filters.some((f) => f[0] === 'order' && f[1] === 'created_at' && f[2] === 'asc')
        && r.db_calls[1].table === 'experiments' && r.db_calls[1].columns === 'id, config',
      { status: r.status, items, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-list-db-error');
    check('list DB error → 500 策略库列表查询失败: boom',
      r.status === 500 && json && json.success === false && json.error === '策略库列表查询失败: boom' && r.db_calls.length === 1,
      { status: r.status, json, calls: r.db_calls.length });
  }
  {
    const { r, json } = get('o-get-missing');
    check('GET :id missing → 404 (fallback) 策略库条目查询失败 PGRST116',
      r.status === 404 && json && json.error === '策略库条目查询失败: JSON object requested, multiple (or no) rows returned',
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-get-db-error');
    check('GET :id DB error → 404 with 策略库条目查询失败: get-boom (fallback 404 quirk)',
      r.status === 404 && json && json.error === '策略库条目查询失败: get-boom',
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-get-usage-as-id');
    check('GET /usage resolves to :id (row id=usage returned)', r.status === 200 && json && json.data && json.data.id === 'usage',
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-update-ok');
    const upd = r.db_calls.find((c) => c.table === 'strategy_library' && c.op === 'update');
    check('update success: version+1, updated_at clock ISO, name trim, filters id+version, 200 id/name/version',
      r.status === 200 && json && json.data && json.data.id === 'pack-1' && json.data.name === 'New' && json.data.version === 2
        && Object.keys(json.data).join(',') === 'id,name,version'
        && upd && upd.body.name === 'New' && upd.body.description === 'nd' && upd.body.version === 2
        && upd.body.updated_at === '2026-12-25T00:00:00.000Z'
        && upd.filters.map((f) => f[0] + ':' + f[1] + ':' + String(f[2])).join('|') === 'eq:id:pack-1|eq:version:1'
        && r.db_calls.length === 2 && r.db_calls[0].op === 'select',
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-update-mismatch');
    check('update version mismatch → 500 PGRST116 (quirk, not 409)',
      r.status === 500 && json && json.error === '策略库条目更新失败: JSON object requested, multiple (or no) rows returned'
        && r.db_calls.length === 2,
      { status: r.status, json, calls: r.db_calls.length });
  }
  {
    const { r, json } = get('o-update-missing-row');
    check('update missing row → 500 策略库条目查询失败 (not 404)',
      r.status === 500 && json && json.error === '策略库条目查询失败: JSON object requested, multiple (or no) rows returned'
        && r.db_calls.length === 1 && r.db_calls[0].op === 'select',
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-update-order-select-first');
    check('update validates pack AFTER getById (row exists → 400, 1 select no update)',
      r.status === 400 && json && json.error === 'buyLegs 必须是非空数组; sellLegs 必须是非空数组'
        && r.db_calls.length === 1 && r.db_calls[0].op === 'select',
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-update-dup');
    check('update 23505 → 409 条目名已存在 raw name',
      r.status === 409 && json && json.error === '条目名已存在:   dup  ', { status: r.status, json });
  }
  {
    const { r, json } = get('o-create-ok');
    const ins = r.db_calls.find((c) => c.op === 'insert');
    check('create 201: trimmed name, String(desc||\'\') coercion, insert payload, response id/name/version keys',
      r.status === 201 && json && json.data && json.data.id === 'new-id'
        && Object.keys(json.data).join(',') === 'id,name,version'
        && ins && ins.body.name === 'new' && ins.body.description === '5'
        && ins.columns === 'id, name, version' && ins.single === 'single'
        && Object.keys(ins.body).join(',') === 'name,description,definition',
      { status: r.status, json, ins });
  }
  {
    const { r, json } = get('o-create-bad-pack');
    check('create validates pack BEFORE insert → 400 joined errors, 0 DB calls',
      r.status === 400 && json && json.error === 'definition 携带未知顶层键 stallClose（可用：buyLegs/sellLegs/burstCooldown/modules）; buyLegs 必须是非空数组; sellLegs 必须是非空数组; stallClose: 已退役（T233 腿化——断流卖出改为 stall 签名卖腿〔condition 含 idleSecSinceLastSubstantialTick〕，请将包升级为 stall 卖腿形态）'
        && r.db_calls.length === 0,
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-create-def-null');
    check('create definition:null → 400 object error (not definition-required), 0 calls',
      r.status === 400 && json && json.error === 'definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）'
        && r.db_calls.length === 0, { status: r.status, json });
  }
  {
    const { r, json } = get('o-create-def-missing');
    check('create definition missing → 400 definition 必填..., 0 calls',
      r.status === 400 && json && json.error === 'definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）'
        && r.db_calls.length === 0, { status: r.status, json });
  }
  {
    const { r, json } = get('o-create-desc-null');
    const ins = r.db_calls.find((c) => c.op === 'insert');
    check('create description:null → insert description "" (same as missing)',
      r.status === 201 && ins && ins.body.description === '' && json && json.data.name === 'n',
      { status: r.status, json, ins });
  }
  {
    const { r, json } = get('o-create-dup');
    check('create 23505 → 409 条目名已存在 raw name',
      r.status === 409 && json && json.error === '条目名已存在:   dup  ', { status: r.status, json });
  }
  {
    const { r, json } = get('o-create-db-error');
    check('create DB error → 500 策略库条目创建失败: insert-boom',
      r.status === 500 && json && json.error === '策略库条目创建失败: insert-boom', { status: r.status, json });
  }
  {
    const { r, json } = get('o-delete-basic');
    check('delete: experiments select BEFORE strategy_library delete; 200 usageCount 2',
      r.status === 200 && json && json.data && json.data.usageCount === 2
        && r.db_calls.length === 2 && r.db_calls[0].table === 'experiments'
        && r.db_calls[0].op === 'select' && r.db_calls[0].columns === 'id, config'
        && r.db_calls[1].table === 'strategy_library' && r.db_calls[1].op === 'delete'
        && r.db_calls[1].filters.length === 1 && r.db_calls[1].filters[0][0] === 'eq' && r.db_calls[1].filters[0][1] === 'id',
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-delete-missing');
    check('delete nonexistent → 200 usageCount 0 (no 404)',
      r.status === 200 && json && json.data && json.data.usageCount === 0, { status: r.status, json });
  }
  {
    const { r, json } = get('o-delete-usage-error');
    check('delete usage query error → 500 被引用统计查询失败, no delete call',
      r.status === 500 && json && json.error === '被引用统计查询失败: usage-boom'
        && r.db_calls.length === 1 && r.db_calls[0].op === 'select',
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-delete-error');
    check('delete DB error → 500 策略库条目删除失败: del-boom',
      r.status === 500 && json && json.error === '策略库条目删除失败: del-boom'
        && r.db_calls.length === 2 && r.db_calls[1].op === 'delete',
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-usage-basic');
    check('usage: strict config.strategyId === id, missing row id → null',
      r.status === 200 && json && json.data && json.data.usageCount === 2
        && JSON.stringify(json.data.experimentIds) === '["e1",null]'
        && Object.keys(json.data).join(',') === 'experimentIds,usageCount',
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-usage-error');
    check('usage query error → 500 被引用明细查询失败: usage-err',
      r.status === 500 && json && json.error === '被引用明细查询失败: usage-err', { status: r.status, json });
  }
  {
    const { r } = get('o-head-list');
    check('HEAD list: 200 empty body with Content-Length > 0 and 2 DB calls',
      r.status === 200 && r.body_text === '' && Number(r.headers['content-length']) > 0 && r.db_calls.length === 2,
      { status: r.status, len: r.headers['content-length'], body: r.body_text, calls: r.db_calls.length });
  }
  {
    const { r, json } = get('o-post-id-404');
    check('POST /api/strategy-library/:id → 404 Not found', r.status === 404 && json && json.error === 'Not found' && r.db_calls.length === 0,
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-patch-404');
    check('PATCH /api/strategy-library → 404 Not found', r.status === 404 && json && json.error === 'Not found',
      { status: r.status, json });
  }
  {
    const { r } = get('o-b1-float-update');
    const upd = r.db_calls.find((c) => c.op === 'update');
    const raw = JSON.stringify(upd && upd.body);
    check('B1 update body JS JSON.stringify: version:2 (no 2.0), 0.000001/1e-7 formatted',
      r.status === 200 && raw.includes('"version":2,') && !raw.includes('2.0')
        && raw.includes('"a":0.000001') && raw.includes('"c":1e-7')
        && r.db_calls[0].op === 'select' && r.db_calls.length === 2,
      { status: r.status, raw });
  }
  {
    const { r, json } = get('o-b2-inf-desc');
    const ins = r.db_calls.find((c) => c.op === 'insert');
    check('B2 description:1e400 → String(Infinity)="Infinity" inserted',
      r.status === 201 && ins && ins.body.description === 'Infinity', { status: r.status, json, ins });
  }
  {
    const { r, json } = get('o-b2-inf-pointtype');
    check('B2 pointType:1e400 → 400 invalid binding null, 0 DB',
      r.status === 400 && json && json.error.includes('pointType 绑定非法 null') && r.db_calls.length === 0,
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-b3-bad-percent');
    check('B3 malformed path %ZZ → 500 Failed to decode param, 0 DB',
      r.status === 500 && json && json.error === "Failed to decode param '%ZZ'" && r.db_calls.length === 0,
      { status: r.status, json, calls: r.db_calls });
  }
  {
    const { r, json } = get('o-b4-desc-toString');
    check('B4 description {toString:1} → 500 Cannot convert object to primitive value, 0 DB',
      r.status === 500 && json && json.error === 'Cannot convert object to primitive value' && r.db_calls.length === 0,
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-b4-sd-proto');
    check('B4 sellDebounce prototype key toString → 500 lim is not iterable, 0 DB',
      r.status === 500 && json && json.error === 'lim is not iterable' && r.db_calls.length === 0,
      { status: r.status, json });
  }
  {
    const { r, json } = get('o-b4-leg-cheat-toString');
    check('B4 buy leg cheatCheckCondition {toString:1} → 500, 0 DB',
      r.status === 500 && json && json.error === 'Cannot convert object to primitive value' && r.db_calls.length === 0,
      { status: r.status, json });
  }
  // Pure validation oracle (direct JS functions, no fixture files).
  {
    const r = svc.validatePack(null);
    check('validatePack null → object error', r.valid === false && r.errors.length === 1
      && r.errors[0] === 'definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）', r);
  }
  {
    const r = svc.validatePack({ buyLegs: [{ condition: 'tokenAgeSec >= 0' }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }], stallClose: {}, gatePolicy: {} });
    check('validatePack retired keys texts',
      r.valid === false && r.errors.length === 3
        && r.errors[0] === 'definition 携带未知顶层键 stallClose/gatePolicy（可用：buyLegs/sellLegs/burstCooldown/modules）'
        && r.errors[1].startsWith('stallClose: 已退役（T233 腿化')
        && r.errors[2].startsWith('gatePolicy: 已退役（T216'),
      r);
  }
  {
    const r = svc.validateLegs(123, [{ condition: 'tokenAgeSec >= 0' }]);
    check('validateLegs invalid side → JSON.stringify text',
      r.valid === false && r.errors[0] === "side 必须是 'buy' 或 'sell'，实际 123", r);
  }
  {
    const r = svc.validateLegs('sell', [{ condition: 'profitPercent >= 1', cards: 'all', bypassDebounce: true, sellPercentage: 0 }]);
    check('validateLegs sellPercentage retired',
      r.valid === false && r.errors[0] === '腿[0] 携带已退役字段 sellPercentage（2026-10-24：卡牌 cards 是唯一卖出 sizing）', r);
  }
  {
    const r = svc.validateLegs('sell', [{ condition: 'profitPercent >= 1', cards: 'all' }]);
    check('validateLegs sell leg missing debounce config exact text',
      r.valid === false && r.errors[0] === '腿[0] 卖腿未配置去抖（T263：卖腿去抖是卖出策略的一部分，无引擎级缺省）——二选一：bypassDebounce:true（立即卖）或 sellDebounce:{debounceMs,minTicks,maxWaitMs}（确认窗）（T109/T263 卖腿去抖）',
      r);
  }
  {
    const r = svc.validateLegs('buy', [{ condition: 'tokenAgeSec >= 0', pointType: 'normal' }]);
    check('validateLegs pointType normal rejected',
      r.valid === false && r.errors[0].startsWith('腿[0] pointType 绑定非法 "normal"（T242'), r);
  }
  {
    const r = svc.validateLegs('buy', [{ condition: 'tokenAgeSec >= 0', signalGate: { maxTriggers: 1 }, narrativeTriggerCondition: 'tokenAgeSec >= 0' }]);
    check('validateLegs signalGate conflict exact text',
      r.valid === false && r.errors[0] === '腿[0] signalGate 与 narrativeTriggerCondition 互斥（T117：纯盘面门链 vs 旧链路门字段，并存行为未定义）', r);
  }
  {
    const r = svc.validateLegs('buy', [{ condition: 'zzzNotAFactor >= 0' }]);
    check('validateLegs unknown factor message',
      r.valid === false && r.errors[0] === '腿[0] condition 未知因子: zzzNotAFactor', r);
  }
  {
    const r = svc.validateBurstCooldownSection({ check1Sec: 30 });
    check('validateBurstCooldown c2<=c1 text',
      r.length === 1 && r[0] === 'burstCooldown.check2Sec(30) 必须大于 check1Sec(30)——批2 观察段为空则快线/兜底永不可达', r);
  }
  {
    const r = svc.validateExperimentPointTypes(null, { modules: { cheatCheck: 'v2' } });
    check('validateExperimentPointTypes missing modules.pointType exact text',
      r.valid === false && r.errors.length === 1
        && r.errors[0] === '引用策略包未启用 modules.pointType——点位类型激活覆盖无消费点（请换启用 pointType 的包，或不提交 pointTypes）', r);
  }
  const throwsMsg = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
  check('B4 validateLegs trigger {toString:1} throws', throwsMsg(() => svc.validateLegs('buy', [{ condition: 'tokenAgeSec >= 0', narrativeTriggerCondition: { toString: 1 } }])) === 'Cannot convert object to primitive value', null);
  check('B4 validateBurstCooldown c1 {toString:1} throws', throwsMsg(() => svc.validateBurstCooldownSection({ check1Sec: { toString: 1 } })) === 'Cannot convert object to primitive value', null);
  check('B4 validateLegs sellDebounce prototype key throws lim', throwsMsg(() => svc.validateLegs('sell', [{ condition: 'profitPercent >= 1', cards: 'all', bypassDebounce: true, sellDebounce: { toString: 1 } }])) === 'lim is not iterable', null);
  {
    const r = svc.validateBurstCooldownSection({ check1Sec: {}, check2Sec: '30' });
    check('N1 relational ToPrimitive object vs string adds order error',
      r.length === 3 && r[2] === 'burstCooldown.check2Sec(30) 必须大于 check1Sec([object Object])——批2 观察段为空则快线/兜底永不可达', r);
  }
  {
    const r = svc.validatePack({ buyLegs: [{ condition: 'tokenAgeSec >= 0', pointType: Infinity }], sellLegs: [{ condition: 'profitPercent >= 100', cards: 'all', bypassDebounce: true }] });
    check('B2 validatePack pointType Infinity → 400 binding null', r.valid === false && r.errors[0].includes('pointType 绑定非法 null'), r);
  }
  const ok = checks.every((c) => c.ok);
  console.log(JSON.stringify({ ok, mode: 'w3-oracle', total: checks.length, passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok) }, null, 2));
  if (!ok) process.exit(1);
}


// ---------------------------------------------------------------------------
// W4: Case collections (service/pure fixtures + HTTP routes + oracle)
// ---------------------------------------------------------------------------

async function runChildW4Service() {
  const jobPath = process.argv[process.argv.indexOf('--job') + 1];
  const outPath = process.argv[process.argv.indexOf('--out') + 1];
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));

  const clearKeys = [
    'API_TOKEN', 'ALLOWED_ORIGINS', 'SUPABASE_URL', 'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_KEY', 'WEB_PORT', 'AVE_API_KEY', 'ENCRYPTION_KEY',
    'WEB_BASE_URL', 'LOG_LEVEL',
  ];
  for (const k of clearKeys) delete process.env[k];
  for (const [k, v] of Object.entries(job.bootEnv || {})) {
    if (v !== null && v !== undefined) process.env[k] = String(v);
  }

  let fixedMs = FIXED_CLOCK;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedMs);
      else super(...args);
    }
    static now() { return fixedMs; }
  }
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  global.Date = FakeDate;

  const ccMod = require(path.join(job.root, 'src/web/services/CaseCollectionService.js'));
  const out = [];
  for (const c of job.cases) {
    fixedMs = c.clock_ms !== undefined ? c.clock_ms : FIXED_CLOCK;
    w2Fixture = {
      data: w2JsonClone(c.state || {}),
      errors: w2JsonClone(c.errors || {}),
      responses: w2JsonClone(c.responses || {}),
      calls: [],
    };
    if (c.kind === 'pure') {
      let res;
      try {
        const args = c.args || [];
        let value;
        switch (c.fn) {
          case 'constants':
            value = {
              CASE_PLATFORMS: ccMod.CASE_PLATFORMS,
              SYNC_TICK_PAGE: ccMod.SYNC_TICK_PAGE,
              SYNC_EVENT_LIMIT: ccMod.SYNC_EVENT_LIMIT,
              SYNC_MAX_ROWS_PER_RUN: ccMod.SYNC_MAX_ROWS_PER_RUN,
              TAG_MAX_LEN: ccMod.TAG_MAX_LEN,
              TAG_ADDR_BATCH: ccMod.TAG_ADDR_BATCH,
            };
            break;
          case 'normalizeTokenAddress': value = ccMod.normalizeTokenAddress(args[0]); break;
          case 'validateCollectionInput': value = ccMod.validateCollectionInput(args[0]); break;
          case 'normalizeTag': value = ccMod.normalizeTag(args[0]); break;
          case 'normalizeTags': value = ccMod.normalizeTags(args[0]); break;
          case 'buildTokenMetaSnapshot': value = ccMod.buildTokenMetaSnapshot(args[0]); break;
          default: throw new Error('unknown pure fn ' + c.fn);
        }
        res = { id: c.id, ok: true, value: value === undefined ? null : value };
      } catch (err) {
        res = {
          id: c.id,
          ok: false,
          status: err && err.status !== undefined ? err.status : null,
          message: String(err && err.message !== undefined ? err.message : err),
        };
      }
      out.push(res);
      continue;
    }
    if (c.kind === 'service') {
      const bootMs = c.boot_at_ms !== undefined && c.boot_at_ms !== null
        ? c.boot_at_ms : (c.clock_ms !== undefined ? c.clock_ms : FIXED_CLOCK);
      fixedMs = bootMs;
      const svc = new ccMod.CaseCollectionService({ client: w2FakeClient });
      fixedMs = c.clock_ms !== undefined ? c.clock_ms : FIXED_CLOCK;
      const results = [];
      for (const step of c.steps || []) {
        try {
          const data = await executeServiceStep(svc, step);
          results.push({ ok: true, data: data === undefined ? null : data });
        } catch (err) {
          results.push({
            ok: false,
            status: err && err.status !== undefined ? err.status : null,
            message: String(err && err.message !== undefined ? err.message : err),
          });
        }
      }
      const res = { id: c.id, results };
      if (c.capture_state !== false) res.final_state = w2JsonClone(w2Fixture.data);
      const calls = w2JsonClone(w2Fixture.calls);
      if (c.db_calls_mode === 'summary') {
        const brief = (call) => ({
          table: call.table, op: call.op, columns: call.columns,
          filters: call.filters, limit: call.limit, single: call.single,
        });
        res.db_calls_count = calls.length;
        res.db_calls_head = calls.slice(0, 6).map(brief);
        res.db_calls_tail = calls.slice(-6).map(brief);
      } else {
        res.db_calls = calls;
      }
      out.push(res);
      continue;
    }
    throw new Error('unknown w4 case kind ' + c.kind);
  }
  fs.writeFileSync(outPath, JSON.stringify(out));
  process.exit(0);
}

async function executeServiceStep(svc, step) {
  const op = step.op;
  const a = step.args || {};
  switch (op) {
    case 'list': return await svc.list();
    case 'create': return await svc.create(a.input);
    case 'update': return await svc.update(a.id, a.input);
    case 'remove': return await svc.remove(a.id);
    case 'getDetail': return await svc.getDetail(a.id);
    case 'addToken': return await svc.addToken(a.collectionId, a.input);
    case 'updateTokenNote': return await svc.updateTokenNote(a.collectionId, a.tokenAddress, a.input);
    case 'removeToken': return await svc.removeToken(a.collectionId, a.tokenAddress);
    case 'getTagsForToken': return await svc.getTagsForToken(a.tokenAddress);
    case 'addTokenTag': return await svc.addTokenTag(a.tokenAddress, a.input);
    case 'removeTokenTag': return await svc.removeTokenTag(a.tokenAddress, a.tag);
    case 'listTags': return await svc.listTags();
    case 'findTokensByTag': return await svc.findTokensByTag(a.tag);
    case 'getCollectionTags': return await svc.getCollectionTags(a.id);
    case 'enqueueSync': return svc.enqueueSync(a.collectionId, a.tokenAddress);
    case 'enqueueSyncMany': {
      const results = [];
      for (const pair of a.items || []) results.push(svc.enqueueSync(pair[0], pair[1]));
      return { results, running: [...svc._running].sort() };
    }
    case 'runningSnapshot': return [...svc._running].sort();
    case 'enqueueSyncAll': return await svc.enqueueSyncAll(a.id);
    case 'awaitChain': await svc._chain; return { settled: true };
    case 'syncStatus': return await svc.syncStatus(a.id);
    case 'listDerivedExperiments': return await svc.listDerivedExperiments(a.id);
    default: throw new Error('unknown service op ' + op);
  }
}

function w4ServiceRunGroup(cases) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'richer-web-w4-'));
  const jobPath = path.join(tmpDir, 'job.json');
  const outPath = path.join(tmpDir, 'out.json');
  fs.writeFileSync(jobPath, JSON.stringify({ root: ROOT, bootEnv: {}, cases }));
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || tmpDir,
    TMPDIR: tmpDir,
    LANG: 'en_US.UTF-8',
  };
  const res = spawnSync(process.execPath, [__filename, '--child-w4-service', '--job', jobPath, '--out', outPath], {
    cwd: tmpDir,
    env,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    timeout: 240000,
  });
  if (res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`w4 service child failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const byId = {};
  for (const r of parsed) byId[r.id] = r;
  return byId;
}

function w4ExpectFromChild(result) {
  const headers = filterHeaders(result.headers);
  let json;
  let hasJson = false;
  try {
    json = JSON.parse(result.body_text);
    hasJson = true;
  } catch (e) {
    hasJson = false;
  }
  const expect = { status: result.status, headers_subset: headers };
  if (hasJson) expect.json = json;
  else expect.raw_body = result.body_text;
  expect.body_sha256 = sha256(Buffer.from(result.body_text, 'utf8'));
  expect.body_length = Buffer.byteLength(result.body_text, 'utf8');
  expect.db_calls = result.db_calls || [];
  return expect;
}

function writeW4Fixture(file, id, slice, description, cases, pending) {
  const doc = { schema: 'web-case/v1', id, slice, description, cases };
  pending.push({ file, content: JSON.stringify(doc, null, 2) + '\n' });
  return cases.length;
}

function w4AssembleServiceCase(def, childRes) {
  if (!childRes) throw new Error(`missing w4 child result for ${def.id}`);
  if (def.kind === 'pure') {
    const caseObj = {
      id: def.id,
      kind: 'pure',
      fn: def.fn,
      args: def.args || [],
    };
    if (childRes.ok) {
      caseObj.expect = { ok: true, value: childRes.value };
    } else {
      caseObj.expect = { ok: false, status: childRes.status, message: childRes.message };
    }
    return caseObj;
  }
  const caseObj = {
    id: def.id,
    kind: 'service',
    clock_ms: def.clock_ms !== undefined ? def.clock_ms : FIXED_CLOCK,
  };
  if (def.boot_at_ms !== undefined && def.boot_at_ms !== null) caseObj.boot_at_ms = def.boot_at_ms;
  if (def.state !== undefined) caseObj.state = def.state;
  if (def.errors !== undefined) caseObj.errors = def.errors;
  if (def.responses !== undefined) caseObj.responses = def.responses;
  caseObj.steps = def.steps || [];
  if (def.capture_state === false) caseObj.capture_state = false;
  if (def.db_calls_mode === 'summary') caseObj.db_calls_mode = 'summary';
  caseObj.expect = { results: childRes.results };
  if (def.capture_state !== false) caseObj.expect.final_state = childRes.final_state;
  if (def.db_calls_mode === 'summary') {
    caseObj.expect.db_calls_count = childRes.db_calls_count;
    caseObj.expect.db_calls_head = childRes.db_calls_head;
    caseObj.expect.db_calls_tail = childRes.db_calls_tail;
  } else {
    caseObj.expect.db_calls = childRes.db_calls;
  }
  return caseObj;
}

function w4RecordServiceDocs(docs) {
  fs.mkdirSync(W4_OUT_DIR, { recursive: true });
  const pending = [];
  const counts = {};
  for (const doc of docs) {
    const results = w4ServiceRunGroup(doc.cases);
    const cases = doc.cases.map((def) => w4AssembleServiceCase(def, results[def.id]));
    const outDoc = {
      schema: 'w4-service/v1',
      id: doc.id,
      slice: 'w4',
      description: doc.description,
      cases,
    };
    pending.push({ file: doc.file, content: JSON.stringify(outDoc, null, 2) + '\n' });
    counts[doc.file] = cases.length;
  }
  return { pending, counts };
}

function recordW4() {
  assertBaselineClean();
  fs.mkdirSync(W4_OUT_DIR, { recursive: true });
  const pending = [];
  const counts = {};

  // HTTP routes fixture (18 endpoints; recorder drives real web-server.js).
  const httpDefs = buildW4HttpCases();
  const built = httpDefs.map((d) => w2BuildCase(d));
  const results = w2RunGroup(Object.assign({}, FAKE_DB_BOOT), built.map((b) => b.child));
  const httpCases = [];
  for (const b of built) {
    const result = results[b.child.id];
    if (!result) throw new Error(`missing w4 http child result for ${b.child.id}`);
    const caseObj = b.caseObj;
    caseObj.expect = w4ExpectFromChild(result);
    httpCases.push(caseObj);
  }
  counts['case_routes_http.json'] = writeW4Fixture(
    'case_routes_http.json', 'w4-case-routes-http', 'w4',
    'W4 case-collections HTTP route fixtures (18 endpoints, strict status/headers/body/db_calls)',
    httpCases, pending,
  );

  // Service + pure fixtures. Sync state-machine scenarios (lease/guard/
  // reconcile/watermark/sweep) live in case_service_fake_db.json; the serial
  // chain file keeps FIFO order / dedupe / failure-continues scenarios.
  const allSyncCases = buildW4SyncSerialCases();
  const serviceSyncIds = new Set([
    'w4-sync-lease-conflict',
    'w4-sync-lease-future-takeover',
    'w4-sync-lease-boundary-stale-takeover',
    'w4-sync-guard-200k-rows',
    'w4-sync-event-count-mismatch',
    'w4-sync-event-over-limit',
    'w4-sync-event-insert-error',
    'w4-sync-reconcile-count-error',
    'w4-sync-reconcile-event-count-error',
    'w4-sync-watermark-resume',
    'w4-sync-upsert-ignore-duplicates',
    'w4-sync-sweep-on-boot',
    'w4-sync-sweep-error-ignored',
  ]);
  const serviceDocs = [
    {
      file: 'case_service_fake_db.json',
      id: 'w4-case-service-fake-db',
      description: 'W4 CaseCollectionService pure validators + in-memory fake DB scenarios (CRUD/tags/list/sync state machine)',
      cases: buildW4ServiceCases().concat(allSyncCases.filter((c) => serviceSyncIds.has(c.id))),
    },
    {
      file: 'case_sync_serial.json',
      id: 'w4-case-sync-serial',
      description: 'W4 sync serial queue order / _running dedupe / failure chain / enqueue-all scenarios',
      cases: allSyncCases.filter((c) => !serviceSyncIds.has(c.id)),
    },
  ];
  const svc = w4RecordServiceDocs(serviceDocs);
  for (const p of svc.pending) pending.push(p);
  for (const [k, v] of Object.entries(svc.counts)) counts[k] = v;

  if (CHECK_MODE) {
    let ok = true;
    for (const { file, content } of pending) {
      const target = path.join(W4_OUT_DIR, file);
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== content) {
        console.error(`fixture diff: w4/${file}`);
        ok = false;
      }
    }
    console.log(JSON.stringify({ ok, check: true, outDir: path.relative(ROOT, W4_OUT_DIR), counts }));
    if (!ok) process.exit(1);
  } else {
    for (const { file, content } of pending) {
      fs.writeFileSync(path.join(W4_OUT_DIR, file), content);
    }
    console.log(JSON.stringify({ ok: true, outDir: path.relative(ROOT, W4_OUT_DIR), counts }));
  }
}


// ---------------------------------------------------------------------------
// W4 case definitions
// ---------------------------------------------------------------------------

const W4_A1 = '0x0000000000000000000000000000000000000001';
const W4_A2 = '0x0000000000000000000000000000000000000002';
const W4_A3 = '0x0000000000000000000000000000000000000003';
const W4_A4 = '0x0000000000000000000000000000000000000004';
const W4_A5 = '0x0000000000000000000000000000000000000005';
const W4_A6 = '0x0000000000000000000000000000000000000006';
const W4_A7 = '0x0000000000000000000000000000000000000007';
const W4_A8 = '0x0000000000000000000000000000000000000008';
const W4_AL = '0xabcdef0123456789abcdef0123456789abcdef01';
const W4_AL_UPPER = '0xABCDEF0123456789ABCDEF0123456789ABCDEF01';
const W4_T1 = '2026-12-25T00:00:00.000Z';
const W4_T2 = '2026-12-25T00:05:00.000Z';
const FIXED_CLOCK_ISO = new Date(FIXED_CLOCK).toISOString();

function w4Col(over = {}) {
  return Object.assign({
    id: 'c1',
    name: 'Alpha',
    description: 'desc',
    created_at: '2026-12-25T00:00:00.000Z',
    updated_at: '2026-12-25T00:10:00.000Z',
  }, over);
}

function w4Member(over = {}) {
  return Object.assign({
    id: 'm1',
    collection_id: 'c1',
    token_address: W4_A1,
    platform: 'fourmeme',
    note: '',
    token_meta: { payload: { name: 'Token' }, blockTimeIso: W4_T1, sourceEventId: 1, platform: 'fourmeme' },
    sync_state: 'pending',
    sync_error: null,
    sync_started_at: null,
    tick_count: 0,
    event_count: 0,
    tick_watermark_id: 0,
    event_watermark_id: 0,
    last_synced_at: null,
    added_at: '2026-12-25T00:00:01.000Z',
  }, over);
}

function w4CreateEvent(over = {}) {
  return Object.assign({
    id: 10,
    token_address: W4_A1,
    platform: 'fourmeme',
    kind: 'token_create',
    payload: { name: 'Token', symbol: 'TKN' },
    block_time: W4_T1,
  }, over);
}

function w4Tick(over = {}) {
  return Object.assign({
    id: 100,
    token_address: W4_A1,
    tx_hash: '0xtx1',
    log_index: 0,
    trade_type: 'buy',
    trader_address: '0xtrader1',
    sender_address: '0xsender1',
    price_bnb: '0.001',
    price_usd: '0.6',
    bnb_amount: '0.01',
    token_amount: '1000',
    price_outlier: false,
    block_number: 1000,
    block_time: W4_T1,
    received_at: W4_T1,
    platform: 'fourmeme',
    quote_token: null,
  }, over);
}

function w4TagRow(over = {}) {
  return Object.assign({
    token_address: W4_A1,
    tag: 'tag-a',
    created_at: W4_T1,
  }, over);
}

function buildW4ServiceCases() {
  const cases = [];
  const pure = (id, fn, args = []) => cases.push({ id, kind: 'pure', fn, args });
  const svc = (id, def) => cases.push(Object.assign({ id, kind: 'service', clock_ms: FIXED_CLOCK }, def));

  // ── pure validators ──
  pure('w4-pure-constants', 'constants', []);
  pure('w4-pure-addr-valid-lower', 'normalizeTokenAddress', ['  0xABCDEF0123456789ABCDEF0123456789ABCDEF01  ']);
  pure('w4-pure-addr-invalid-short', 'normalizeTokenAddress', ['0x1234']);
  pure('w4-pure-addr-invalid-hex', 'normalizeTokenAddress', ['0x' + 'g'.repeat(40)]);
  pure('w4-pure-addr-undefined', 'normalizeTokenAddress', []);
  pure('w4-pure-addr-null', 'normalizeTokenAddress', [null]);
  pure('w4-pure-addr-zero', 'normalizeTokenAddress', [0]);
  pure('w4-pure-addr-array-wrap', 'normalizeTokenAddress', [[W4_A1]]);
  pure('w4-pure-addr-object', 'normalizeTokenAddress', [{ a: 1 }]);
  pure('w4-pure-input-ok', 'validateCollectionInput', [{ name: '  Name  ', description: ' desc ' }]);
  pure('w4-pure-input-desc-default', 'validateCollectionInput', [{ name: 'Name' }]);
  pure('w4-pure-input-desc-null', 'validateCollectionInput', [{ name: 'Name', description: null }]);
  pure('w4-pure-input-desc-number', 'validateCollectionInput', [{ name: 'Name', description: 12 }]);
  pure('w4-pure-input-desc-zero', 'validateCollectionInput', [{ name: 'Name', description: 0 }]);
  pure('w4-pure-input-desc-array', 'validateCollectionInput', [{ name: 'Name', description: ['a', 'b'] }]);
  pure('w4-pure-input-desc-object', 'validateCollectionInput', [{ name: 'Name', description: { x: 1 } }]);
  pure('w4-pure-input-name-missing', 'validateCollectionInput', [{}]);
  pure('w4-pure-input-name-blank', 'validateCollectionInput', [{ name: '   ' }]);
  pure('w4-pure-input-name-number', 'validateCollectionInput', [{ name: 12 }]);
  pure('w4-pure-input-name-120', 'validateCollectionInput', [{ name: 'a'.repeat(120) }]);
  pure('w4-pure-input-name-121', 'validateCollectionInput', [{ name: 'a'.repeat(121) }]);
  pure('w4-pure-input-name-emoji-60', 'validateCollectionInput', [{ name: '😀'.repeat(60) }]);
  pure('w4-pure-input-name-emoji-61', 'validateCollectionInput', [{ name: '😀'.repeat(61) }]);
  pure('w4-pure-tag-ok', 'normalizeTag', ['  hello  ']);
  pure('w4-pure-tag-empty', 'normalizeTag', ['   ']);
  pure('w4-pure-tag-undefined', 'normalizeTag', []);
  pure('w4-pure-tag-null', 'normalizeTag', [null]);
  pure('w4-pure-tag-number', 'normalizeTag', [5]);
  pure('w4-pure-tag-bool', 'normalizeTag', [true]);
  pure('w4-pure-tag-object', 'normalizeTag', [{ a: 1 }]);
  pure('w4-pure-validate-desc-marker-inf', 'validateCollectionInput', [{ name: 'N', description: { $jsNonFiniteNumber: 'Infinity' } }]);
  pure('w4-pure-validate-desc-marker-undef', 'validateCollectionInput', [{ name: 'N', description: { $jsUndefined: true } }]);
  pure('w4-pure-addr-marker-inf', 'normalizeTokenAddress', [{ $jsNonFiniteNumber: 'Infinity' }]);
  pure('w4-pure-addr-marker-undef', 'normalizeTokenAddress', [{ $jsUndefined: true }]);
  pure('w4-pure-tags-array-marker-inf', 'normalizeTags', [['a', { $jsNonFiniteNumber: 'Infinity' }]]);
  pure('w4-pure-tag-40', 'normalizeTag', ['a'.repeat(40)]);
  pure('w4-pure-tag-41', 'normalizeTag', ['a'.repeat(41)]);
  pure('w4-pure-tag-emoji-20', 'normalizeTag', ['😀'.repeat(20)]);
  pure('w4-pure-tag-emoji-21', 'normalizeTag', ['😀'.repeat(21)]);
  pure('w4-pure-tag-control-nul', 'normalizeTag', ['a\u0000b']);
  pure('w4-pure-tag-control-nl', 'normalizeTag', ['a\nb']);
  pure('w4-pure-tag-del', 'normalizeTag', ['a\u007fb']);
  pure('w4-pure-tags-array-dedupe', 'normalizeTags', [[' a ', 'b', 'a', ' b ']]);
  pure('w4-pure-tags-array-empty', 'normalizeTags', [[]]);
  pure('w4-pure-tags-string', 'normalizeTags', ['a, b ,a']);
  pure('w4-pure-tags-string-empty', 'normalizeTags', ['   ']);
  pure('w4-pure-tags-string-empty-seg', 'normalizeTags', ['a,,b']);
  pure('w4-pure-tags-null', 'normalizeTags', [null]);
  pure('w4-pure-tags-zero', 'normalizeTags', [0]);
  pure('w4-pure-tags-object', 'normalizeTags', [{ a: 1 }]);
  pure('w4-pure-tags-array-nonstring', 'normalizeTags', [['a', 1]]);
  pure('w4-pure-tags-undefined', 'normalizeTags', []);
  pure('w4-pure-meta-full', 'buildTokenMetaSnapshot', [{
    id: '12', token_address: W4_A1, platform: 'flap', payload: { name: 'P' }, block_time: W4_T2,
  }]);
  pure('w4-pure-meta-falsy', 'buildTokenMetaSnapshot', [{
    id: 0, platform: '', payload: '', block_time: '',
  }]);
  pure('w4-pure-meta-null', 'buildTokenMetaSnapshot', [{
    id: null, platform: null, payload: null, block_time: null,
  }]);
  pure('w4-pure-meta-missing', 'buildTokenMetaSnapshot', [{}]);
  pure('w4-pure-meta-id-bad', 'buildTokenMetaSnapshot', [{ id: 'abc', payload: [1, 2] }]);

  // ── list ──
  svc('w4-svc-list-empty', { state: {}, steps: [{ op: 'list' }] });
  svc('w4-svc-list-aggregate', {
    state: {
      case_collections: [
        w4Col({ id: 'c1', name: 'Alpha', created_at: '2026-12-25T00:00:00.000Z' }),
        w4Col({ id: 'c2', name: 'Beta', created_at: '2026-12-25T00:10:00.000Z' }),
        w4Col({ id: 'c3', name: 'Gamma', created_at: '2026-12-25T00:05:00.000Z' }),
      ],
      case_collection_tokens: [
        w4Member({ id: 1, collection_id: 'c1', sync_state: 'synced', tick_count: '5', event_count: 2 }),
        w4Member({ id: 2, collection_id: 'c1', sync_state: 'failed', tick_count: null, event_count: '3' }),
        w4Member({ id: 3, collection_id: 'c1', sync_state: 'pending', tick_count: -1, event_count: 0 }),
        w4Member({ id: 4, collection_id: 'c1', sync_state: 'syncing', tick_count: 'abc', event_count: 1.5 }),
        w4Member({ id: 5, collection_id: 'c1', sync_state: 'weird', tick_count: 1, event_count: 1 }),
        w4Member({ id: 6, collection_id: 'c2', sync_state: 'synced', tick_count: 10, event_count: 0 }),
      ],
    },
    steps: [{ op: 'list' }],
  });
  svc('w4-svc-list-keyset-paging-1001', {
    capture_state: false,
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: Array.from({ length: 1001 }, (_, i) => ({
        id: i + 1, collection_id: 'c1', sync_state: 'synced', tick_count: 1, event_count: 0,
      })),
    },
    steps: [{ op: 'list' }],
  });
  svc('w4-svc-list-guard-truncated-5598', {
    state: { case_collections: [w4Col({ id: 'c1' })], case_collection_tokens: [w4Member({ id: 1 })] },
    responses: { 'case_collection_tokens.select': { rows: [w4Member({ id: 1 })] .concat([w4Member({ id: 2 })]), count: 5598 } },
    steps: [{ op: 'list' }],
  });
  svc('w4-svc-list-guard-over-10000', {
    state: { case_collections: [w4Col({ id: 'c1' })], case_collection_tokens: [w4Member({ id: 1 })] },
    responses: { 'case_collection_tokens.select': { rows: [w4Member({ id: 1 })], count: 10001 } },
    steps: [{ op: 'list' }],
  });
  svc('w4-svc-list-error-cols', {
    errors: { 'case_collections.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'list' }],
  });
  svc('w4-svc-list-error-tokens', {
    state: { case_collections: [w4Col()] },
    errors: { 'case_collection_tokens.select': { message: 'mem-boom', code: 'XX000' } },
    steps: [{ op: 'list' }],
  });

  // ── create / update ──
  svc('w4-svc-create-ok', {
    state: {}, steps: [{ op: 'create', args: { input: { name: '  New Set  ', description: ' desc ' } } }],
  });
  svc('w4-svc-create-desc-marker-inf', {
    state: {}, steps: [{ op: 'create', args: { input: { name: ' Marker ', description: { $jsNonFiniteNumber: 'Infinity' } } } }],
  });
  svc('w4-svc-create-desc-marker-undef', {
    state: {}, steps: [{ op: 'create', args: { input: { name: 'Marker U', description: { $jsUndefined: true } } } }],
  });
  svc('w4-svc-create-dup-23505', {
    errors: { 'case_collections.insert': { message: 'duplicate key', code: '23505' } },
    steps: [{ op: 'create', args: { input: { name: 'Dup', description: '' } } }],
  });
  svc('w4-svc-create-db-error', {
    errors: { 'case_collections.insert': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'create', args: { input: { name: 'X' } } }],
  });
  svc('w4-svc-create-validation-no-db', {
    steps: [{ op: 'create', args: { input: { name: '   ' } } }],
  });
  svc('w4-svc-update-ok', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    steps: [{ op: 'update', args: { id: 'c1', input: { name: ' Renamed ', description: 'nd' } } }],
  });
  svc('w4-svc-update-missing-pgrst116', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    steps: [{ op: 'update', args: { id: 'missing', input: { name: 'X' } } }],
  });
  svc('w4-svc-update-dup-23505', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    errors: { 'case_collections.update': { message: 'duplicate key', code: '23505' } },
    steps: [{ op: 'update', args: { id: 'c1', input: { name: 'Dup' } } }],
  });
  svc('w4-svc-update-db-error', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    errors: { 'case_collections.update': { message: 'upd-boom', code: 'XX000' } },
    steps: [{ op: 'update', args: { id: 'c1', input: { name: 'X' } } }],
  });

  // ── remove collection ──
  svc('w4-svc-remove-cascade', {
    state: {
      case_collections: [w4Col({ id: 'c1' }), w4Col({ id: 'c2', name: 'Beta' })],
      case_collection_tokens: [
        w4Member({ id: 1, collection_id: 'c1', token_address: W4_A1, tick_count: '5', event_count: '2' }),
        w4Member({ id: 2, collection_id: 'c1', token_address: W4_A2, tick_count: null, event_count: 3 }),
        w4Member({ id: 3, collection_id: 'c2', token_address: W4_A3, tick_count: 7, event_count: 4 }),
      ],
      case_ticks: [
        { collection_id: 'c1', token_address: W4_A1, tx_hash: '0x1', log_index: 0 },
        { collection_id: 'c2', token_address: W4_A3, tx_hash: '0x2', log_index: 0 },
      ],
      case_events: [
        { collection_id: 'c1', token_address: W4_A1, kind: 'token_create' },
        { collection_id: 'c2', token_address: W4_A3, kind: 'token_create' },
      ],
    },
    steps: [{ op: 'remove', args: { id: 'c1' } }],
  });
  svc('w4-svc-remove-error-query', {
    errors: { 'case_collection_tokens.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'remove', args: { id: 'c1' } }],
  });
  svc('w4-svc-remove-error-delete', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    errors: { 'case_collections.delete': { message: 'del-boom', code: 'XX000' } },
    steps: [{ op: 'remove', args: { id: 'c1' } }],
  });

  // ── getDetail ──
  svc('w4-svc-detail-ok', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm2', token_address: W4_A2, added_at: '2026-12-25T00:00:03.000Z' }),
        w4Member({ id: 'm1', token_address: W4_A1, added_at: '2026-12-25T00:00:02.000Z' }),
        w4Member({ id: 'm3', token_address: W4_A3, added_at: '2026-12-25T00:00:01.000Z' }),
      ],
    },
    steps: [{ op: 'getDetail', args: { id: 'c1' } }],
  });
  svc('w4-svc-detail-missing', { steps: [{ op: 'getDetail', args: { id: 'missing' } }] });
  svc('w4-svc-detail-col-error-swallowed', {
    errors: { 'case_collections.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'getDetail', args: { id: 'c1' } }],
  });
  svc('w4-svc-detail-tokens-error', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    errors: { 'case_collection_tokens.select': { message: 'mem-boom', code: 'XX000' } },
    steps: [{ op: 'getDetail', args: { id: 'c1' } }],
  });

  // ── addToken ──
  svc('w4-svc-add-no-create-400', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1 } } }],
  });
  svc('w4-svc-add-bad-addr-400-after-sweep', {
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: 'bad' } } }],
  });
  svc('w4-svc-add-bad-tags-400', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1, tags: ['a,,b'] } } }],
  });
  svc('w4-svc-add-ok-tags-autosync', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      wss_events: [
        w4CreateEvent({ id: 12, block_time: W4_T2 }),
        w4CreateEvent({ id: 11, block_time: W4_T1 }),
      ],
    },
    steps: [
      {
        op: 'addToken',
        args: {
          collectionId: 'c1',
          input: { tokenAddress: '  0x' + '0'.repeat(39) + '1  ', note: '  n1 ', tags: [' a ', 'b', 'a'] },
        },
      },
      { op: 'awaitChain' },
    ],
  });
  svc('w4-svc-add-tie-keeps-first-platform', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      wss_events: [
        w4CreateEvent({ id: 20, token_address: W4_A2, platform: 'flap', block_time: W4_T1 }),
        w4CreateEvent({ id: 21, token_address: W4_A2, platform: 'fourmeme', block_time: W4_T1 }),
      ],
    },
    steps: [
      { op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A2 } } },
      { op: 'awaitChain' },
    ],
  });
  svc('w4-svc-add-platform-invalid-500', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      wss_events: [w4CreateEvent({ id: 1, platform: 'ethereum' })],
    },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1 } } }],
  });
  svc('w4-svc-add-platform-null-500', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      wss_events: [{ id: 1, token_address: W4_A1, payload: {}, block_time: W4_T1 }],
    },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1 } } }],
  });
  svc('w4-svc-add-create-over-limit', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    responses: { 'wss_events.select': { rows: [], count: 1001 } },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1 } } }],
  });
  svc('w4-svc-add-collection-missing', {
    steps: [{ op: 'addToken', args: { collectionId: 'nope', input: { tokenAddress: W4_A1 } } }],
  });
  svc('w4-svc-add-collection-db-error-swallowed', {
    errors: { 'case_collections.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1 } } }],
  });
  svc('w4-svc-add-create-query-error', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    errors: { 'wss_events.select': { message: 'wss-boom', code: 'XX000' } },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1 } } }],
  });
  svc('w4-svc-add-tags-write-error', {
    state: { case_collections: [w4Col({ id: 'c1' })], wss_events: [w4CreateEvent()] },
    errors: { 'case_token_tags.upsert': { message: 'tag-boom', code: 'XX000' } },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1, tags: ['x'] } } }],
  });
  svc('w4-svc-add-dup-409-tags-persist', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1 })],
      wss_events: [w4CreateEvent()],
    },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1, tags: ['keep'] } } }],
  });
  svc('w4-svc-add-insert-error', {
    state: { case_collections: [w4Col({ id: 'c1' })], wss_events: [w4CreateEvent()] },
    errors: { 'case_collection_tokens.insert': { message: 'ins-boom', code: 'XX000' } },
    steps: [{ op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1 } } }],
  });
  svc('w4-svc-add-dup-query-error-swallowed', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      wss_events: [w4CreateEvent()],
    },
    errors: { 'case_collection_tokens.select': [{ message: 'dup-boom', code: 'XX000' }, null] },
    steps: [
      { op: 'addToken', args: { collectionId: 'c1', input: { tokenAddress: W4_A1 } } },
      { op: 'awaitChain' },
    ],
  });

  // ── updateTokenNote / removeToken ──
  svc('w4-svc-note-ok', {
    state: { case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1 })] },
    steps: [{ op: 'updateTokenNote', args: { collectionId: 'c1', tokenAddress: W4_A1, input: { note: '  hi  ' } } }],
  });
  svc('w4-svc-note-missing-404', {
    steps: [{ op: 'updateTokenNote', args: { collectionId: 'c1', tokenAddress: W4_A1, input: { note: 'x' } } }],
  });
  svc('w4-svc-note-bad-addr', {
    steps: [{ op: 'updateTokenNote', args: { collectionId: 'c1', tokenAddress: 'nope', input: { note: 'x' } } }],
  });
  svc('w4-svc-note-db-error-404', {
    errors: { 'case_collection_tokens.update': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'updateTokenNote', args: { collectionId: 'c1', tokenAddress: W4_A1, input: { note: 'x' } } }],
  });
  svc('w4-svc-remove-token-ok', {
    state: {
      case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1, tick_count: '5', event_count: 2 })],
      case_ticks: [{ collection_id: 'c1', token_address: W4_A1, tx_hash: '0x1', log_index: 0 }],
      case_events: [{ collection_id: 'c1', token_address: W4_A1, kind: 'token_create' }],
    },
    steps: [{ op: 'removeToken', args: { collectionId: 'c1', tokenAddress: W4_A1 } }],
  });
  svc('w4-svc-remove-token-missing-404', {
    steps: [{ op: 'removeToken', args: { collectionId: 'c1', tokenAddress: W4_A1 } }],
  });
  svc('w4-svc-remove-token-delete-error', {
    state: { case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1 })] },
    errors: { 'case_collection_tokens.delete': { message: 'del-boom', code: 'XX000' } },
    steps: [{ op: 'removeToken', args: { collectionId: 'c1', tokenAddress: W4_A1 } }],
  });

  // ── tags ──
  svc('w4-svc-tags-for-token', {
    state: {
      case_token_tags: [
        w4TagRow({ token_address: W4_AL, tag: 'later', created_at: '2026-12-25T00:02:00.000Z' }),
        w4TagRow({ token_address: W4_AL, tag: 'earlier', created_at: '2026-12-25T00:01:00.000Z' }),
        w4TagRow({ token_address: W4_A2, tag: 'other', created_at: '2026-12-25T00:00:00.000Z' }),
      ],
    },
    steps: [{ op: 'getTagsForToken', args: { tokenAddress: W4_AL_UPPER } }],
  });
  svc('w4-svc-tags-for-token-bad-addr', { steps: [{ op: 'getTagsForToken', args: { tokenAddress: 'bad' } }] });
  svc('w4-svc-tags-for-token-error', {
    errors: { 'case_token_tags.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'getTagsForToken', args: { tokenAddress: W4_A1 } }],
  });
  svc('w4-svc-add-tag-idempotent', {
    state: {
      case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'old', created_at: W4_T1 })],
    },
    steps: [
      { op: 'addTokenTag', args: { tokenAddress: W4_A1, input: { tag: ' new ' } } },
      { op: 'addTokenTag', args: { tokenAddress: W4_A1, input: { tag: 'new' } } },
    ],
  });
  svc('w4-svc-add-tag-invalid', { steps: [{ op: 'addTokenTag', args: { tokenAddress: W4_A1, input: { tag: '  ' } } }] });
  svc('w4-svc-add-tag-error', {
    errors: { 'case_token_tags.upsert': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'addTokenTag', args: { tokenAddress: W4_A1, input: { tag: 'x' } } }],
  });
  svc('w4-svc-remove-tag-ok', {
    state: {
      case_token_tags: [
        w4TagRow({ token_address: W4_A1, tag: 'a', created_at: W4_T1 }),
        w4TagRow({ token_address: W4_A1, tag: 'b', created_at: W4_T2 }),
      ],
    },
    steps: [{ op: 'removeTokenTag', args: { tokenAddress: W4_A1, tag: ' a ' } }],
  });
  svc('w4-svc-remove-tag-missing-404', {
    state: { case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'a' })] },
    steps: [{ op: 'removeTokenTag', args: { tokenAddress: W4_A1, tag: 'nope' } }],
  });
  svc('w4-svc-remove-tag-invalid', { steps: [{ op: 'removeTokenTag', args: { tokenAddress: W4_A1, tag: '' } }] });
  svc('w4-svc-remove-tag-delete-error', {
    state: { case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'a' })] },
    errors: { 'case_token_tags.delete': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'removeTokenTag', args: { tokenAddress: W4_A1, tag: 'a' } }],
  });
  svc('w4-svc-list-tags-aggregate', {
    state: {
      case_token_tags: [
        w4TagRow({ token_address: W4_A1, tag: 'alpha' }),
        w4TagRow({ token_address: W4_A2, tag: 'alpha' }),
        w4TagRow({ token_address: W4_A3, tag: 'alpha' }),
        w4TagRow({ token_address: W4_A1, tag: 'beta' }),
        w4TagRow({ token_address: W4_A2, tag: 'beta' }),
        w4TagRow({ token_address: W4_A1, tag: 'gamma' }),
        w4TagRow({ token_address: W4_A1, tag: 'delta' }),
      ],
    },
    steps: [{ op: 'listTags' }],
  });
  svc('w4-svc-list-tags-over-limit', {
    responses: { 'case_token_tags.select': { rows: [w4TagRow()], count: 10001 } },
    steps: [{ op: 'listTags' }],
  });
  svc('w4-svc-list-tags-error', {
    errors: { 'case_token_tags.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'listTags' }],
  });
  svc('w4-svc-find-by-tag', {
    state: {
      case_token_tags: [
        w4TagRow({ token_address: W4_A2, tag: 'hot', created_at: '2026-12-25T00:02:00.000Z' }),
        w4TagRow({ token_address: W4_A1, tag: 'hot', created_at: '2026-12-25T00:01:00.000Z' }),
      ],
      case_collection_tokens: [
        w4Member({ collection_id: 'c1', token_address: W4_A1, sync_state: 'synced', note: 'n1' }),
        w4Member({ collection_id: 'c2', token_address: W4_A1, sync_state: 'failed', note: null }),
        w4Member({ collection_id: 'c1', token_address: W4_A3, sync_state: 'pending', note: 'n3' }),
      ],
      case_collections: [
        w4Col({ id: 'c1', name: 'Alpha' }),
        w4Col({ id: 'c2', name: '' }),
      ],
    },
    steps: [{ op: 'findTokensByTag', args: { tag: ' hot ' } }],
  });
  svc('w4-svc-find-by-tag-bad', { steps: [{ op: 'findTokensByTag', args: { tag: '' } }] });
  svc('w4-svc-find-by-tag-error-tags', {
    errors: { 'case_token_tags.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'findTokensByTag', args: { tag: 'hot' } }],
  });
  svc('w4-svc-find-by-tag-over-limit', {
    responses: { 'case_token_tags.select': { rows: [w4TagRow()], count: 10001 } },
    steps: [{ op: 'findTokensByTag', args: { tag: 'hot' } }],
  });
  svc('w4-svc-find-by-tag-error-members', {
    state: { case_token_tags: [w4TagRow({ tag: 'hot' })] },
    errors: { 'case_collection_tokens.select': { message: 'mboom', code: 'XX000' } },
    steps: [{ op: 'findTokensByTag', args: { tag: 'hot' } }],
  });
  svc('w4-svc-find-by-tag-error-cols', {
    state: {
      case_token_tags: [w4TagRow({ tag: 'hot' })],
      case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1 })],
    },
    errors: { 'case_collections.select': { message: 'cboom', code: 'XX000' } },
    steps: [{ op: 'findTokensByTag', args: { tag: 'hot' } }],
  });
  svc('w4-svc-collection-tags', {
    state: {
      case_collection_tokens: [
        w4Member({ collection_id: 'c1', token_address: W4_A2 }),
        w4Member({ collection_id: 'c1', token_address: W4_A1 }),
        w4Member({ collection_id: 'c2', token_address: W4_A3 }),
      ],
      case_token_tags: [
        w4TagRow({ token_address: W4_A1, tag: 'x' }),
        w4TagRow({ token_address: W4_A2, tag: 'x' }),
        w4TagRow({ token_address: W4_A2, tag: 'y' }),
        w4TagRow({ token_address: W4_A3, tag: 'z' }),
      ],
    },
    steps: [{ op: 'getCollectionTags', args: { id: 'c1' } }],
  });
  svc('w4-svc-collection-tags-empty', { steps: [{ op: 'getCollectionTags', args: { id: 'nope' } }] });
  svc('w4-svc-collection-tags-error', {
    errors: { 'case_collection_tokens.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'getCollectionTags', args: { id: 'c1' } }],
  });
  svc('w4-svc-collection-tags-tag-error', {
    state: { case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1 })] },
    errors: { 'case_token_tags.select': { message: 'tboom', code: 'XX000' } },
    steps: [{ op: 'getCollectionTags', args: { id: 'c1' } }],
  });

  // ── syncStatus / derived experiments ──
  svc('w4-svc-sync-status-empty', { steps: [{ op: 'syncStatus', args: { id: 'c1' } }] });
  svc('w4-svc-sync-status-rows', {
    state: {
      case_collection_tokens: [
        w4Member({ collection_id: 'c1', token_address: W4_A1, sync_state: 'synced', tick_count: '5', event_count: 2, tick_watermark_id: '100', event_watermark_id: 7, last_synced_at: W4_T2, added_at: '2026-12-25T00:00:02.000Z' }),
        w4Member({ collection_id: 'c1', token_address: W4_A2, sync_state: 'failed', sync_error: 'boom', tick_count: null, event_count: 'x', tick_watermark_id: null, event_watermark_id: -1, added_at: '2026-12-25T00:00:01.000Z' }),
        w4Member({ collection_id: 'c1', token_address: W4_A3, sync_state: 'queued', added_at: '2026-12-25T00:00:03.000Z' }),
        w4Member({ collection_id: 'c1', token_address: W4_A4, sync_state: null, added_at: '2026-12-25T00:00:04.000Z' }),
      ],
    },
    steps: [{ op: 'syncStatus', args: { id: 'c1' } }],
  });
  svc('w4-svc-sync-status-error', {
    errors: { 'case_collection_tokens.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'syncStatus', args: { id: 'c1' } }],
  });
  svc('w4-svc-derived-ok', {
    state: {
      experiments: [
        { id: 'e1', experiment_name: 'Older', status: 'stopped', trading_mode: 'backtest', created_at: '2026-12-25T00:00:01.000Z', config: { backtest: { caseCollectionId: 'c1' } } },
        { id: 'e2', experiment_name: 'Newer', status: 'running', trading_mode: 'backtest', created_at: '2026-12-25T00:00:05.000Z', config: { backtest: { caseCollectionId: 'c1' } } },
        { id: 'e3', experiment_name: 'Other', status: 'stopped', trading_mode: 'backtest', created_at: '2026-12-25T00:00:06.000Z', config: { backtest: { caseCollectionId: 'c2' } } },
        { id: 'e4', experiment_name: 'NullId', status: 'stopped', trading_mode: 'virtual', created_at: '2026-12-25T00:00:07.000Z', config: {} },
      ],
    },
    steps: [{ op: 'listDerivedExperiments', args: { id: 'c1' } }],
  });
  svc('w4-svc-derived-error', {
    errors: { 'experiments.select': { message: 'boom', code: 'XX000' } },
    steps: [{ op: 'listDerivedExperiments', args: { id: 'c1' } }],
  });

  return cases;
}

function buildW4SyncSerialCases() {
  const cases = [];
  const svc = (id, def) => cases.push(Object.assign({ id, kind: 'service', clock_ms: FIXED_CLOCK }, def));
  const tokenRows = (over = {}) => [
    w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, platform: 'fourmeme', added_at: '2026-12-25T00:00:01.000Z', ...over }),
    w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2, platform: 'fourmeme', added_at: '2026-12-25T00:00:02.000Z', ...over }),
    w4Member({ id: 'm3', collection_id: 'c1', token_address: W4_A3, platform: 'fourmeme', added_at: '2026-12-25T00:00:03.000Z', ...over }),
  ];

  // Serial FIFO order across two members + ticks/events hydrate.
  svc('w4-sync-serial-two-members', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows(),
      wss_events: [
        w4CreateEvent({ id: 5, token_address: W4_A1, kind: 'token_create' }),
        w4CreateEvent({ id: 6, token_address: W4_A1, kind: 'graduation' }),
        w4CreateEvent({ id: 7, token_address: W4_A2, kind: 'token_quote_set' }),
        w4CreateEvent({ id: 8, token_address: W4_A3, kind: 'token_create' }),
      ],
      wss_price_ticks: [
        w4Tick({ id: 1, token_address: W4_A1, tx_hash: '0xa1', platform: 'fourmeme' }),
        w4Tick({ id: 2, token_address: W4_A1, tx_hash: '0xa2', platform: 'fourmeme', trade_type: 'sell', sender_address: null }),
        w4Tick({ id: 3, token_address: W4_A1, tx_hash: '0xa3', platform: 'flap' }),
        w4Tick({ id: 4, token_address: W4_A2, tx_hash: '0xb1', platform: 'fourmeme', quote_token: '0xquote' }),
      ],
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1], ['c1', W4_A2]] } },
      { op: 'awaitChain' },
      { op: 'syncStatus', args: { id: 'c1' } },
    ],
  });

  // Dedupe: same key enqueued twice before worker/task starts → queued false.
  svc('w4-sync-dedupe-same-key', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows().slice(0, 1).concat([w4Member({ id: 'm4', collection_id: 'c1', token_address: W4_AL })]),
      wss_price_ticks: [
        w4Tick({ id: 1, token_address: W4_A1 }),
        w4Tick({ id: 2, token_address: W4_AL, tx_hash: '0xal' }),
      ],
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1], ['c1', W4_AL], ['c1', W4_AL_UPPER], ['c1', W4_A2]] } },
      { op: 'awaitChain' },
      { op: 'syncStatus', args: { id: 'c1' } },
    ],
  });

  // Failure on first member must not break chain for second (error sequence).
  svc('w4-sync-failure-chain-continues', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows().slice(0, 2),
      wss_price_ticks: [
        w4Tick({ id: 2, token_address: W4_A2, tx_hash: '0xb2' }),
      ],
    },
    errors: {
      'wss_price_ticks.select': [{ message: 'tick-boom', code: 'XX000' }, null, null, null],
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1], ['c1', W4_A2]] } },
      { op: 'awaitChain' },
      { op: 'syncStatus', args: { id: 'c1' } },
    ],
  });

  // Watermark resume: events > watermark only; ticks > watermark only; counts exact.
  svc('w4-sync-watermark-resume', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, tick_watermark_id: 1, event_watermark_id: 10 }),
      ],
      wss_events: [
        w4CreateEvent({ id: 9, token_address: W4_A1, kind: 'token_create' }),
        w4CreateEvent({ id: 11, token_address: W4_A1, kind: 'graduation' }),
      ],
      wss_price_ticks: [
        w4Tick({ id: 1, token_address: W4_A1, tx_hash: '0x1' }),
        w4Tick({ id: 2, token_address: W4_A1, tx_hash: '0x2' }),
        w4Tick({ id: 3, token_address: W4_A1, tx_hash: '0x3' }),
      ],
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });

  // Idempotent upsert ignoreDuplicates: existing case_ticks conflict row skipped.
  svc('w4-sync-upsert-ignore-duplicates', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 })],
      wss_price_ticks: [
        w4Tick({ id: 1, token_address: W4_A1, tx_hash: '0xdup', log_index: 0 }),
        w4Tick({ id: 2, token_address: W4_A1, tx_hash: '0xnew', log_index: 0 }),
      ],
      case_ticks: [
        { source_tick_id: 99, collection_id: 'c1', token_address: W4_A1, tx_hash: '0xdup', log_index: 0, trade_type: 'buy' },
      ],
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });

  // Lease conflict (fresh lease: now-5min < 600000) → yield, no status update.
  svc('w4-sync-lease-conflict', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'syncing', sync_started_at: new Date(FIXED_CLOCK - 5 * 60 * 1000).toISOString() }),
      ],
      wss_price_ticks: [w4Tick({ id: 1, token_address: W4_A1 })],
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });

  // Future sync_started_at (leaseAge < 0) → takeover (quirk).
  svc('w4-sync-lease-future-takeover', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'syncing', sync_started_at: new Date(FIXED_CLOCK + 60 * 1000).toISOString() }),
      ],
      wss_price_ticks: [w4Tick({ id: 1, token_address: W4_A1 })],
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });

  // Stale lease exactly 600000ms → takeover (strictly < threshold).
  svc('w4-sync-lease-boundary-stale-takeover', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'syncing', sync_started_at: new Date(FIXED_CLOCK - 10 * 60 * 1000).toISOString() }),
      ],
      wss_price_ticks: [w4Tick({ id: 1, token_address: W4_A1 })],
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });

  // Member removed before task runs → silent skip.
  svc('w4-sync-member-missing-silent', {
    state: { case_collections: [w4Col({ id: 'c1' })] },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });

  // Event count reconcile mismatch (count override > rows).
  svc('w4-sync-event-count-mismatch', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows().slice(0, 1),
    },
    responses: { 'wss_events.select': { rows: [w4CreateEvent({ id: 1 }), w4CreateEvent({ id: 2 })], count: 3 } },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });
  svc('w4-sync-event-over-limit', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows().slice(0, 1),
    },
    responses: { 'wss_events.select': { rows: [], count: 1001 } },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });
  svc('w4-sync-event-insert-error', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows().slice(0, 1),
      wss_events: [w4CreateEvent({ id: 1 })],
    },
    errors: { 'case_events.insert': { message: 'ev-boom', code: 'XX000' } },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });
  svc('w4-sync-reconcile-count-error', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows().slice(0, 1),
    },
    errors: { 'case_ticks.count_head': { message: 'tk-boom', code: 'XX000' } },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });
  svc('w4-sync-reconcile-event-count-error', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows().slice(0, 1),
    },
    errors: { 'case_events.count_head': { message: 'ec-boom', code: 'XX000' } },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });

  // Restart sweep: syncing row started before bootAt → failed; runs once.
  svc('w4-sync-sweep-on-boot', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'syncing', sync_started_at: '2026-12-24T23:59:00.000Z' }),
        w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2, sync_state: 'syncing', sync_started_at: FIXED_CLOCK_ISO }),
        w4Member({ id: 'm3', collection_id: 'c1', token_address: W4_A3, sync_state: 'synced' }),
      ],
    },
    steps: [{ op: 'list' }, { op: 'list' }],
  });
  // supabase-js resolves query errors ({error}) instead of throwing, so the
  // JS _ensureSweep catch block does not reset `_swept`; the sweep query error
  // is ignored and the second list() does not retry (baseline quirk).
  svc('w4-sync-sweep-error-ignored', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'syncing', sync_started_at: '2026-12-24T23:59:00.000Z' }),
      ],
    },
    errors: { 'case_collection_tokens.update': [{ message: 'sweep-boom', code: 'XX000' }, null] },
    steps: [{ op: 'list' }, { op: 'list' }],
  });

  // enqueueSyncAll only pending/failed; queued/total shape; async auto sync.
  svc('w4-sync-enqueue-all', {
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'pending' }),
        w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2, sync_state: 'failed' }),
        w4Member({ id: 'm3', collection_id: 'c1', token_address: W4_A3, sync_state: 'synced' }),
        w4Member({ id: 'm4', collection_id: 'c1', token_address: W4_A4, sync_state: 'syncing' }),
      ],
    },
    steps: [
      { op: 'enqueueSyncAll', args: { id: 'c1' } },
      { op: 'awaitChain' },
    ],
  });
  svc('w4-sync-enqueue-all-error', {
    errors: { 'case_collection_tokens.select': [{ message: 'sel-boom', code: 'XX000' }] },
    steps: [{ op: 'enqueueSyncAll', args: { id: 'c1' } }],
  });

  // 200k guard (responses override: 500 rows every page; upsert overridden to
  // avoid persisting 200k synthetic rows). Summary db_calls kept small.
  const guardRows = Array.from({ length: 500 }, (_, i) => ({ id: i + 1 }));
  svc('w4-sync-guard-200k-rows', {
    clock_ms: FIXED_CLOCK,
    capture_state: false,
    db_calls_mode: 'summary',
    state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: tokenRows().slice(0, 1),
    },
    responses: {
      'wss_price_ticks.select': { rows: guardRows },
      'case_ticks.upsert': { rows: [] },
    },
    steps: [
      { op: 'enqueueSyncMany', args: { items: [['c1', W4_A1]] } },
      { op: 'awaitChain' },
    ],
  });

  return cases;
}


function buildW4HttpCases() {
  const defs = [];
  const add = (def) => defs.push(def);
  const base = () => ({
    case_collections: [w4Col({ id: 'c1' })],
  });
  const memberState = () => ({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 })],
  });

  // ── GET /api/case-collections ──
  add({ id: 'w4-http-list-empty', path: '/api/case-collections', state: {} });
  add({ id: 'w4-http-list-aggregate', path: '/api/case-collections', state: {
    case_collections: [
      w4Col({ id: 'c1', name: 'Alpha', created_at: '2026-12-25T00:00:00.000Z' }),
      w4Col({ id: 'c2', name: 'Beta', created_at: '2026-12-25T00:10:00.000Z' }),
    ],
    case_collection_tokens: [
      w4Member({ id: 1, collection_id: 'c1', sync_state: 'synced', tick_count: '5', event_count: 2 }),
      w4Member({ id: 2, collection_id: 'c1', sync_state: 'failed', tick_count: null, event_count: 3 }),
      w4Member({ id: 3, collection_id: 'c1', sync_state: 'pending' }),
    ],
  } });
  add({ id: 'w4-http-list-marker-row', path: '/api/case-collections', state: {
    case_collections: [w4Col({ id: 'c1', description: { $jsNonFiniteNumber: 'Infinity' }, extra: { $jsUndefined: true } })],
  } });
  add({ id: 'w4-http-list-marker-undef-row', path: '/api/case-collections', state: {
    case_collections: [w4Col({ id: 'c1', description: { $jsUndefined: true } })],
  } });
  add({ id: 'w4-http-list-trailing-slash', path: '/api/case-collections/', state: base() });
  add({ id: 'w4-http-list-case-insensitive', path: '/api/CASE-COLLECTIONS', state: base() });
  add({ id: 'w4-http-list-head', method: 'HEAD', path: '/api/case-collections', state: base() });
  add({ id: 'w4-http-list-error', path: '/api/case-collections',
    errors: { 'case_collections.select': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-list-members-error', path: '/api/case-collections', state: base(),
    errors: { 'case_collection_tokens.select': { message: 'mem-boom', code: 'XX000' } } });
  add({ id: 'w4-http-list-guard-5598', path: '/api/case-collections', state: base(),
    responses: { 'case_collection_tokens.select': { rows: [w4Member({ id: 1 })], count: 5598 } } });

  // ── tags ──
  add({ id: 'w4-http-tags-list', path: '/api/case-collections/tags', state: {
    case_token_tags: [
      w4TagRow({ token_address: W4_A1, tag: 'alpha' }),
      w4TagRow({ token_address: W4_A2, tag: 'alpha' }),
      w4TagRow({ token_address: W4_A1, tag: 'beta' }),
    ],
  } });
  add({ id: 'w4-http-tags-list-error', path: '/api/case-collections/tags',
    errors: { 'case_token_tags.select': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-tags-list-over-limit', path: '/api/case-collections/tags',
    responses: { 'case_token_tags.select': { rows: [w4TagRow()], count: 10001 } } });
  add({ id: 'w4-http-tag-find', path: '/api/case-collections/tags/hot', state: {
    case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'hot' })],
    case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1 })],
    case_collections: [w4Col({ id: 'c1', name: 'Alpha' })],
  } });
  add({ id: 'w4-http-tag-find-precedence-tags-tags', path: '/api/case-collections/tags/tags', state: {
    case_token_tags: [
      w4TagRow({ token_address: W4_A2, tag: 'tags' }),
      w4TagRow({ token_address: W4_A1, tag: 'x' }),
    ],
    case_collection_tokens: [w4Member({ collection_id: 'tags', token_address: W4_A1 })],
    case_collections: [w4Col({ id: 'tags', name: 'Tags' })],
  } });
  add({ id: 'w4-http-tag-find-encoded', path: '/api/case-collections/tags/%E4%B8%AD%E6%96%87', state: {
    case_token_tags: [w4TagRow({ token_address: W4_A1, tag: '中文' })],
  } });
  add({ id: 'w4-http-tag-find-blank-param', path: '/api/case-collections/tags/%20%20', state: {} });
  add({ id: 'w4-http-tag-find-error', path: '/api/case-collections/tags/hot',
    errors: { 'case_token_tags.select': { message: 'boom', code: 'XX000' } } });

  // ── token tags ──
  add({ id: 'w4-http-token-tags-get', path: `/api/case-collections/tokens/${W4_AL_UPPER}/tags`, state: {
    case_token_tags: [
      w4TagRow({ token_address: W4_AL, tag: 'b', created_at: W4_T2 }),
      w4TagRow({ token_address: W4_AL, tag: 'a', created_at: W4_T1 }),
    ],
  } });
  add({ id: 'w4-http-token-tags-get-bad', path: '/api/case-collections/tokens/bad/tags', state: {} });
  add({ id: 'w4-http-token-tags-get-error', path: `/api/case-collections/tokens/${W4_A1}/tags`,
    errors: { 'case_token_tags.select': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-token-tags-get-trailing', path: `/api/case-collections/tokens/${W4_A1}/tags/`, state: {} });
  add({ id: 'w4-http-token-tag-post', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`,
    body: { tag: 'new' }, state: { case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'old', created_at: W4_T1 })] } });
  add({ id: 'w4-http-token-tag-post-idempotent', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`,
    body: { tag: 'old' }, state: { case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'old', created_at: W4_T1 })] } });
  add({ id: 'w4-http-token-tag-post-missing', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`, body: {} });
  add({ id: 'w4-http-token-tag-post-null-body', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`, body: 'null' });
  add({ id: 'w4-http-token-tag-post-zero', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`, body: { tag: 0 } });
  add({ id: 'w4-http-token-tag-post-blank', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`, body: { tag: '   ' } });
  add({ id: 'w4-http-token-tag-post-number', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`, body: { tag: 123 } });
  add({ id: 'w4-http-token-tag-post-bad-addr', method: 'POST', path: '/api/case-collections/tokens/bad/tags', body: { tag: 'x' } });
  add({ id: 'w4-http-token-tag-post-error', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`,
    body: { tag: 'x' }, errors: { 'case_token_tags.upsert': { message: 'up-boom', code: 'XX000' } } });
  add({ id: 'w4-http-token-tag-delete', method: 'DELETE', path: `/api/case-collections/tokens/${W4_A1}/tags/a`, state: {
    case_token_tags: [
      w4TagRow({ token_address: W4_A1, tag: 'a', created_at: W4_T1 }),
      w4TagRow({ token_address: W4_A1, tag: 'b', created_at: W4_T2 }),
    ],
  } });
  add({ id: 'w4-http-token-tag-delete-missing', method: 'DELETE', path: `/api/case-collections/tokens/${W4_A1}/tags/nope`, state: {
    case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'a' })],
  } });
  add({ id: 'w4-http-token-tag-delete-bad-addr', method: 'DELETE', path: '/api/case-collections/tokens/bad/tags/a', state: {} });
  add({ id: 'w4-http-token-tag-delete-error', method: 'DELETE', path: `/api/case-collections/tokens/${W4_A1}/tags/a`, state: {
    case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'a' })],
  }, errors: { 'case_token_tags.delete': { message: 'del-boom', code: 'XX000' } } });

  // ── collection tags / sync-status / derived / detail ──
  add({ id: 'w4-http-collection-tags', path: '/api/case-collections/c1/tags', state: {
    case_collection_tokens: [
      w4Member({ collection_id: 'c1', token_address: W4_A1 }),
      w4Member({ collection_id: 'c1', token_address: W4_A2 }),
    ],
    case_token_tags: [
      w4TagRow({ token_address: W4_A1, tag: 'x' }),
      w4TagRow({ token_address: W4_A2, tag: 'x' }),
      w4TagRow({ token_address: W4_A2, tag: 'y' }),
    ],
  } });
  add({ id: 'w4-http-collection-tags-empty', path: '/api/case-collections/nope/tags', state: {} });
  add({ id: 'w4-http-collection-tags-error', path: '/api/case-collections/c1/tags',
    errors: { 'case_collection_tokens.select': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-tokens-tags-resolves-id-tags', path: '/api/case-collections/tokens/tags', state: {
    case_collection_tokens: [w4Member({ collection_id: 'tokens', token_address: W4_A1 })],
    case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'x' })],
  } });
  add({ id: 'w4-http-sync-status', path: '/api/case-collections/c1/sync-status', state: {
    case_collection_tokens: [
      w4Member({ collection_id: 'c1', token_address: W4_A1, sync_state: 'synced', tick_count: 3, event_count: 1, tick_watermark_id: 9, event_watermark_id: 2, last_synced_at: W4_T2, added_at: '2026-12-25T00:00:02.000Z' }),
      w4Member({ collection_id: 'c1', token_address: W4_A2, sync_state: 'failed', sync_error: 'boom', added_at: '2026-12-25T00:00:01.000Z' }),
      w4Member({ collection_id: 'c1', token_address: W4_A3, sync_state: 'other', added_at: '2026-12-25T00:00:03.000Z' }),
    ],
  } });
  add({ id: 'w4-http-sync-status-empty', path: '/api/case-collections/nope/sync-status', state: {} });
  add({ id: 'w4-http-sync-status-error', path: '/api/case-collections/c1/sync-status',
    errors: { 'case_collection_tokens.select': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-derived', path: '/api/case-collections/c1/derived-experiments', state: {
    experiments: [
      { id: 'e1', experiment_name: 'Older', status: 'stopped', trading_mode: 'backtest', created_at: '2026-12-25T00:00:01.000Z', config: { backtest: { caseCollectionId: 'c1' } } },
      { id: 'e2', experiment_name: 'Newer', status: 'running', trading_mode: 'backtest', created_at: '2026-12-25T00:00:05.000Z', config: { backtest: { caseCollectionId: 'c1' } } },
      { id: 'e3', experiment_name: 'Other', status: 'stopped', trading_mode: 'backtest', created_at: '2026-12-25T00:00:06.000Z', config: { backtest: { caseCollectionId: 'c2' } } },
    ],
  } });
  add({ id: 'w4-http-derived-empty', path: '/api/case-collections/nope/derived-experiments', state: {} });
  add({ id: 'w4-http-derived-error', path: '/api/case-collections/c1/derived-experiments',
    errors: { 'experiments.select': { message: 'boom', code: 'XX000' } } });
  const detailState = {
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [
      w4Member({ id: 'm2', token_address: W4_A2, added_at: '2026-12-25T00:00:03.000Z' }),
      w4Member({ id: 'm1', token_address: W4_A1, added_at: '2026-12-25T00:00:02.000Z' }),
    ],
  };
  add({ id: 'w4-http-detail', path: '/api/case-collections/c1', state: detailState });
  add({ id: 'w4-http-detail-trailing-slash', path: '/api/case-collections/c1/', state: detailState });
  add({ id: 'w4-http-detail-missing', path: '/api/case-collections/missing', state: {} });
  add({ id: 'w4-http-detail-col-error-swallowed', path: '/api/case-collections/c1',
    errors: { 'case_collections.select': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-detail-tokens-error', path: '/api/case-collections/c1', state: base(),
    errors: { 'case_collection_tokens.select': { message: 'mem-boom', code: 'XX000' } } });

  // ── B5: JSON 1e400 → Infinity semantics (W4) ──
  add({ id: 'w4-http-create-desc-inf', method: 'POST', path: '/api/case-collections',
    body: '{"name":"Inf","description":1e400}', state: {} });
  add({ id: 'w4-http-create-name-inf', method: 'POST', path: '/api/case-collections',
    body: '{"name":1e400}', state: {} });
  add({ id: 'w4-http-add-token-addr-inf', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: '{"tokenAddress":1e400}', state: {} });
  add({ id: 'w4-http-note-inf', method: 'PUT', path: `/api/case-collections/c1/tokens/${W4_A1}`,
    body: '{"note":1e400}', state: memberState() });
  add({ id: 'w4-http-token-tag-post-inf', method: 'POST', path: `/api/case-collections/tokens/${W4_A1}/tags`,
    body: '{"tag":1e400}', state: { case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'old', created_at: W4_T1 })] } });

  // ── create / update / delete collection ──
  add({ id: 'w4-http-create-ok', method: 'POST', path: '/api/case-collections',
    body: { name: '  New Set  ', description: ' desc ' }, state: {} });
  add({ id: 'w4-http-create-desc-marker-inf', method: 'POST', path: '/api/case-collections',
    body: { name: 'Marker', description: { $jsNonFiniteNumber: 'Infinity' } }, state: {} });
  add({ id: 'w4-http-create-desc-marker-undef', method: 'POST', path: '/api/case-collections',
    body: { name: 'Marker U', description: { $jsUndefined: true } }, state: {} });
  add({ id: 'w4-http-create-missing-name', method: 'POST', path: '/api/case-collections', body: {}, state: {} });
  add({ id: 'w4-http-create-no-body', method: 'POST', path: '/api/case-collections', state: {} });
  add({ id: 'w4-http-create-null-body', method: 'POST', path: '/api/case-collections', body: 'null', state: {} });
  add({ id: 'w4-http-create-array-body', method: 'POST', path: '/api/case-collections', body: '[]', state: {} });
  add({ id: 'w4-http-create-name-long', method: 'POST', path: '/api/case-collections',
    body: { name: 'a'.repeat(121) }, state: {} });
  add({ id: 'w4-http-create-dup', method: 'POST', path: '/api/case-collections',
    body: { name: 'Dup' }, errors: { 'case_collections.insert': { message: 'duplicate key', code: '23505' } } });
  add({ id: 'w4-http-create-error', method: 'POST', path: '/api/case-collections',
    body: { name: 'X' }, errors: { 'case_collections.insert': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-update-ok', method: 'PUT', path: '/api/case-collections/c1',
    body: { name: 'Renamed', description: 'n' }, state: base() });
  add({ id: 'w4-http-update-missing', method: 'PUT', path: '/api/case-collections/missing',
    body: { name: 'X' }, state: base() });
  add({ id: 'w4-http-update-dup', method: 'PUT', path: '/api/case-collections/c1',
    body: { name: 'Dup' }, state: base(),
    errors: { 'case_collections.update': { message: 'duplicate key', code: '23505' } } });
  add({ id: 'w4-http-update-validation', method: 'PUT', path: '/api/case-collections/c1', body: {}, state: base() });
  add({ id: 'w4-http-update-error', method: 'PUT', path: '/api/case-collections/c1',
    body: { name: 'X' }, state: base(),
    errors: { 'case_collections.update': { message: 'upd-boom', code: 'XX000' } } });
  add({ id: 'w4-http-remove-ok', method: 'DELETE', path: '/api/case-collections/c1', state: {
    case_collections: [w4Col({ id: 'c1' }), w4Col({ id: 'c2', name: 'Beta' })],
    case_collection_tokens: [
      w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, tick_count: '5', event_count: '2' }),
      w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2, tick_count: null, event_count: 3 }),
      w4Member({ id: 'm3', collection_id: 'c2', token_address: W4_A3, tick_count: 7, event_count: 4 }),
    ],
    case_ticks: [{ collection_id: 'c1', token_address: W4_A1, tx_hash: '0x1', log_index: 0 }],
  } });
  add({ id: 'w4-http-remove-unknown', method: 'DELETE', path: '/api/case-collections/missing', state: {} });
  add({ id: 'w4-http-remove-query-error', method: 'DELETE', path: '/api/case-collections/c1',
    errors: { 'case_collection_tokens.select': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-remove-delete-error', method: 'DELETE', path: '/api/case-collections/c1',
    state: base(), errors: { 'case_collections.delete': { message: 'del-boom', code: 'XX000' } } });

  // ── sync all ──
  add({ id: 'w4-http-sync-all', method: 'POST', path: '/api/case-collections/c1/sync', state: {
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [
      w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'pending' }),
      w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2, sync_state: 'failed' }),
      w4Member({ id: 'm3', collection_id: 'c1', token_address: W4_A3, sync_state: 'synced' }),
    ],
    wss_price_ticks: [w4Tick({ id: 1, token_address: W4_A1 })],
  } });
  add({ id: 'w4-http-sync-all-empty', method: 'POST', path: '/api/case-collections/nope/sync', state: {} });
  add({ id: 'w4-http-sync-all-error', method: 'POST', path: '/api/case-collections/c1/sync',
    errors: { 'case_collection_tokens.select': { message: 'sel-boom', code: 'XX000' } } });

  // ── add token ──
  add({ id: 'w4-http-add-token-ok', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: W4_A1, note: ' n ', tags: [' t1 ', 't2'] },
    state: { case_collections: [w4Col({ id: 'c1' })], wss_events: [w4CreateEvent({ id: 1 })] } });
  add({ id: 'w4-http-add-token-tags-string', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: W4_A1, tags: 'a, b' },
    state: { case_collections: [w4Col({ id: 'c1' })], wss_events: [w4CreateEvent({ id: 1 })] } });
  add({ id: 'w4-http-add-token-note-marker', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: W4_A1, note: { $jsNonFiniteNumber: 'Infinity' } },
    state: { case_collections: [w4Col({ id: 'c1' })], wss_events: [w4CreateEvent({ id: 1 })] } });
  add({ id: 'w4-http-add-token-addr-marker-object', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: { $jsNonFiniteNumber: 'Infinity' } }, state: {} });
  add({ id: 'w4-http-add-token-missing', method: 'POST', path: '/api/case-collections/c1/tokens', body: {}, state: {} });
  add({ id: 'w4-http-add-token-zero', method: 'POST', path: '/api/case-collections/c1/tokens', body: { tokenAddress: 0 }, state: {} });
  add({ id: 'w4-http-add-token-null-body', method: 'POST', path: '/api/case-collections/c1/tokens', body: 'null', state: {} });
  add({ id: 'w4-http-add-token-bad-addr', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: 'bad' }, state: {} });
  add({ id: 'w4-http-add-token-bad-tags', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: W4_A1, tags: ['a,,b'] }, state: base() });
  add({ id: 'w4-http-add-token-no-create', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: W4_A1 }, state: base() });
  add({ id: 'w4-http-add-token-dup', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: W4_A1, tags: ['keep'] }, state: {
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1 })],
      wss_events: [w4CreateEvent({ id: 1 })],
    } });
  add({ id: 'w4-http-add-token-platform-bad', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: W4_A1 }, state: {
      case_collections: [w4Col({ id: 'c1' })],
      wss_events: [w4CreateEvent({ id: 1, platform: 'ethereum' })],
    } });
  add({ id: 'w4-http-add-token-collection-missing', method: 'POST', path: '/api/case-collections/nope/tokens',
    body: { tokenAddress: W4_A1 }, state: {} });
  add({ id: 'w4-http-add-token-insert-error', method: 'POST', path: '/api/case-collections/c1/tokens',
    body: { tokenAddress: W4_A1 }, state: { case_collections: [w4Col({ id: 'c1' })], wss_events: [w4CreateEvent({ id: 1 })] },
    errors: { 'case_collection_tokens.insert': { message: 'ins-boom', code: 'XX000' } } });

  // ── update note / remove token ──
  add({ id: 'w4-http-note-ok', method: 'PUT', path: `/api/case-collections/c1/tokens/${W4_A1}`,
    body: { note: ' hi ' }, state: memberState() });
  add({ id: 'w4-http-note-no-body', method: 'PUT', path: `/api/case-collections/c1/tokens/${W4_A1}`,
    state: memberState() });
  add({ id: 'w4-http-note-null', method: 'PUT', path: `/api/case-collections/c1/tokens/${W4_A1}`,
    body: { note: null }, state: memberState() });
  add({ id: 'w4-http-note-marker-undef', method: 'PUT', path: `/api/case-collections/c1/tokens/${W4_A1}`,
    body: { note: { $jsUndefined: true } }, state: memberState() });
  add({ id: 'w4-http-note-missing', method: 'PUT', path: `/api/case-collections/c1/tokens/${W4_A1}`,
    body: { note: 'x' }, state: {} });
  add({ id: 'w4-http-note-bad-addr', method: 'PUT', path: '/api/case-collections/c1/tokens/bad',
    body: { note: 'x' }, state: {} });
  add({ id: 'w4-http-note-db-error', method: 'PUT', path: `/api/case-collections/c1/tokens/${W4_A1}`,
    body: { note: 'x' }, state: memberState(),
    errors: { 'case_collection_tokens.update': { message: 'boom', code: 'XX000' } } });
  add({ id: 'w4-http-remove-token-ok', method: 'DELETE', path: `/api/case-collections/c1/tokens/${W4_A1}`, state: {
    case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1, tick_count: '5', event_count: 2 })],
    case_ticks: [{ collection_id: 'c1', token_address: W4_A1, tx_hash: '0x1', log_index: 0 }],
    case_events: [{ collection_id: 'c1', token_address: W4_A1, kind: 'token_create' }],
  } });
  add({ id: 'w4-http-remove-token-missing', method: 'DELETE', path: `/api/case-collections/c1/tokens/${W4_A1}`, state: {} });
  add({ id: 'w4-http-remove-token-bad-addr', method: 'DELETE', path: '/api/case-collections/c1/tokens/bad', state: {} });
  add({ id: 'w4-http-remove-token-delete-error', method: 'DELETE', path: `/api/case-collections/c1/tokens/${W4_A1}`,
    state: memberState(), errors: { 'case_collection_tokens.delete': { message: 'del-boom', code: 'XX000' } } });

  // ── single sync ──
  add({ id: 'w4-http-sync-token-ok', method: 'POST', path: `/api/case-collections/c1/tokens/${W4_A1}/sync`, state: {
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 })],
    wss_events: [w4CreateEvent({ id: 1 })],
    wss_price_ticks: [w4Tick({ id: 5, token_address: W4_A1 })],
  } });
  add({ id: 'w4-http-sync-token-uppercase', method: 'POST', path: `/api/case-collections/c1/tokens/${W4_AL_UPPER}/sync`, state: {
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_AL })],
  } });
  add({ id: 'w4-http-sync-token-nonmember', method: 'POST', path: `/api/case-collections/c1/tokens/${W4_A2}/sync`, state: {
    case_collections: [w4Col({ id: 'c1' })],
  } });
  add({ id: 'w4-http-sync-token-invalid-addr', method: 'POST', path: '/api/case-collections/c1/tokens/not-an-address/sync', state: {} });
  add({ id: 'w4-http-sync-token-unknown-collection', method: 'POST', path: `/api/case-collections/nope/tokens/${W4_A1}/sync`, state: {} });

  // ── routing / method mismatches ──
  add({ id: 'w4-http-method-patch', method: 'PATCH', path: '/api/case-collections/c1', body: {}, state: {} });
  add({ id: 'w4-http-post-tags-collection', method: 'POST', path: '/api/case-collections/tags', body: {}, state: {} });
  add({ id: 'w4-http-put-tokens-collection', method: 'PUT', path: '/api/case-collections/c1/tokens', body: {}, state: {} });
  add({ id: 'w4-http-delete-tokens-get', method: 'DELETE', path: `/api/case-collections/tokens/${W4_A1}`, state: {} });
  add({ id: 'w4-http-get-tokens-addr', path: `/api/case-collections/tokens/${W4_A1}`, state: {} });
  add({ id: 'w4-http-put-root', method: 'PUT', path: '/api/case-collections', body: {}, state: {} });
  add({ id: 'w4-http-deep-unknown', path: '/api/case-collections/a/b/c', state: {} });

  return defs;
}


// Independent W4 JS oracle: targeted probes against the real baseline
// CaseCollectionService with the in-memory fake client (WITHOUT reading
// fixture files). Exit 0 = every documented quirk assertion holds.
async function runW4Oracle() {
  const mod = require(path.join(ROOT, 'src/web/services/CaseCollectionService.js'));
  const RealDate = Date;
  let fixedMs = FIXED_CLOCK;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedMs);
      else super(...args);
    }
    static now() { return fixedMs; }
  }
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  global.Date = FakeDate;

  const checks = [];
  const check = (name, cond, detail) => checks.push({ name, ok: !!cond, detail: cond ? undefined : detail });
  const sampleErr = { message: 'boom', code: 'XX000' };
  const setFixture = (state = {}, errors = {}, responses = {}) => {
    w2Fixture = { data: w2JsonClone(state), errors: w2JsonClone(errors), responses: w2JsonClone(responses), calls: [] };
  };
  const mkSvc = (opts = {}) => {
    fixedMs = opts.bootMs !== undefined ? opts.bootMs : FIXED_CLOCK;
    if (opts.clockMs !== undefined) { /* boot first, then advance */ }
    const svc = new mod.CaseCollectionService({ client: w2FakeClient });
    if (opts.clockMs !== undefined) fixedMs = opts.clockMs;
    return svc;
  };
  const resetClock = () => { fixedMs = FIXED_CLOCK; };

  // ── pure validators ──
  check('addr trim/lower', mod.normalizeTokenAddress('  0xABCDEF0123456789ABCDEF0123456789ABCDEF01  ')
    === '0xabcdef0123456789abcdef0123456789abcdef01');
  {
    let e = null;
    try { mod.normalizeTokenAddress(undefined); } catch (x) { e = x; }
    check('addr undefined msg', e && e.status === 400
      && e.message === 'tokenAddress 形状非法（须 0x + 40 位 hex）: undefined', e && e.message);
    e = null;
    try { mod.normalizeTokenAddress(0); } catch (x) { e = x; }
    check('addr 0 msg uses raw 0', e && e.message.endsWith(': 0'), e && e.message);
  }
  check('validate trims/coerces', JSON.stringify(mod.validateCollectionInput({ name: '  X ', description: 12 }))
    === JSON.stringify({ name: 'X', description: '12' }));
  {
    let e = null;
    try { mod.validateCollectionInput({ name: 'a'.repeat(121) }); } catch (x) { e = x; }
    check('name 121 rejected', e && e.status === 400 && e.message === 'name 过长（≤120 字符）', e && e.message);
    e = null;
    try { mod.validateCollectionInput({ name: '   ' }); } catch (x) { e = x; }
    check('blank name rejected', e && e.status === 400 && e.message === 'name 必填（非空字符串）', e && e.message);
  }
  check('tag trims', mod.normalizeTag('  tag  ') === 'tag');
  {
    let e = null;
    try { mod.normalizeTag('a'.repeat(41)); } catch (x) { e = x; }
    check('tag 41 message prefix', e && e.message === `tag 过长（≤40 字符）: ${'a'.repeat(20)}…`, e && e.message);
    e = null;
    try { mod.normalizeTag('a\u0007b'); } catch (x) { e = x; }
    check('tag control rejected', e && e.message === 'tag 含控制字符（非法）', e && e.message);
    e = null;
    try { mod.normalizeTags(['a', 'b', 'a']); } catch (x) { e = x; }
    check('tags dedupe/order', JSON.stringify(mod.normalizeTags([' a ', 'b', 'a'])) === JSON.stringify(['a', 'b']));
    e = null;
    try { mod.normalizeTags('a,,b'); } catch (x) { e = x; }
    check('tags empty segment rejected', e && e.message === 'tag 必填（非空字符串）', e && e.message);
    e = null;
    try { mod.normalizeTags(['a', 1]); } catch (x) { e = x; }
    check('tags non-string rejected', e && e.message === 'tag 必填（字符串）', e && e.message);
    check('tags null/blank -> []', JSON.stringify(mod.normalizeTags(null)) === '[]'
      && JSON.stringify(mod.normalizeTags('   ')) === '[]');
  }
  check('meta snapshot id string/coercions', JSON.stringify(mod.buildTokenMetaSnapshot({
    id: '0', payload: null, block_time: '', platform: '',
  })) === JSON.stringify({ payload: {}, blockTimeIso: null, sourceEventId: 0, platform: 'fourmeme' }));
  check('meta snapshot null id', mod.buildTokenMetaSnapshot({ id: null }).sourceEventId === null);
  check('meta snapshot bad id -> NaN (JSON null)', Number.isNaN(mod.buildTokenMetaSnapshot({ id: 'abc' }).sourceEventId));
  check('constants exported', mod.SYNC_TICK_PAGE === 500 && mod.SYNC_EVENT_LIMIT === 1000
    && mod.SYNC_MAX_ROWS_PER_RUN === 200000 && mod.TAG_MAX_LEN === 40 && mod.TAG_ADDR_BATCH === 50
    && JSON.stringify(mod.CASE_PLATFORMS) === JSON.stringify(['fourmeme', 'flap', 'gang']));

  // ── sweep once ──
  resetClock();
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [
      w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'syncing', sync_started_at: '2026-12-24T23:59:00.000Z' }),
      w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2, sync_state: 'syncing', sync_started_at: FIXED_CLOCK_ISO }),
      w4Member({ id: 'm3', collection_id: 'c1', token_address: W4_A3, sync_state: 'synced' }),
    ],
  });
  {
    const svc = mkSvc();
    await svc.list();
    await svc.list();
    const rows = w2Fixture.data.case_collection_tokens;
    check('sweep pre-boot syncing -> failed', rows[0].sync_state === 'failed'
      && rows[0].sync_error === 'web-server 重启中断（可重试）', rows[0]);
    check('sweep boot-equal syncing kept', rows[1].sync_state === 'syncing', rows[1]);
    const sweeps = w2Fixture.calls.filter((c) => c.table === 'case_collection_tokens' && c.op === 'update'
      && c.filters.some((f) => f[0] === 'eq' && f[1] === 'sync_state' && f[2] === 'syncing'));
    check('sweep runs once', sweeps.length === 1, sweeps.length);
  }
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ id: 'm1', sync_state: 'syncing', sync_started_at: '2026-12-24T23:59:00.000Z' })],
  }, { 'case_collection_tokens.update': [{ message: 'sweep-boom', code: 'XX000' }, null] });
  {
    const svc = mkSvc();
    await svc.list();
    await svc.list();
    const sweeps = w2Fixture.calls.filter((c) => c.table === 'case_collection_tokens' && c.op === 'update'
      && c.filters.some((f) => f[0] === 'eq' && f[1] === 'sync_state' && f[2] === 'syncing'));
    check('resolved DB error does not reset _swept', sweeps.length === 1
      && w2Fixture.data.case_collection_tokens[0].sync_state === 'syncing', sweeps.length);
  }

  // ── list paging / truncation incident ──
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: Array.from({ length: 1001 }, (_, i) => ({
      id: i + 1, collection_id: 'c1', sync_state: 'synced', tick_count: 1, event_count: 0,
    })),
  });
  {
    const svc = mkSvc();
    const items = await svc.list();
    const tokenCalls = w2Fixture.calls.filter((c) => c.table === 'case_collection_tokens' && c.op === 'select');
    check('list paging 1001 -> 2 keyset pages + full count', items[0].tokenCount === 1001
      && items[0].tickTotal === 1001 && tokenCalls.length === 2
      && tokenCalls[1].filters.some((f) => f[0] === 'gt' && f[1] === 'id' && f[2] === 1000), tokenCalls.length);
  }
  setFixture({
    case_collections: [w4Col({ id: 'c1' }), w4Col({ id: 'c2', name: 'Beta' })],
  }, {}, { 'case_collection_tokens.select': { rows: [w4Member({ id: 1 })], count: 5598 } });
  {
    const svc = mkSvc();
    let e = null;
    try { await svc.list(); } catch (x) { e = x; }
    check('list 5598 truncation fail-loud', e && e.status === 500
      && e.message === '集合成员聚合被截断：取回 1 行 < count 5598（翻页期间成员有变动，fail-loud 不出残缺汇总）', e && e.message);
  }

  // ── create/update error quirks ──
  resetClock();
  setFixture({}, { 'case_collections.insert': { message: 'dup', code: '23505' } });
  {
    const svc = mkSvc();
    let e = null;
    try { await svc.create({ name: ' New ', description: '' }); } catch (x) { e = x; }
    check('create 23505 409 trimmed name', e && e.status === 409 && e.message === '集合名已存在: New', e && e.message);
  }
  setFixture({ case_collections: [w4Col({ id: 'c1' })] });
  {
    const svc = mkSvc();
    let e = null;
    try { await svc.update('missing', { name: 'X', description: '' }); } catch (x) { e = x; }
    check('update missing PGRST116 -> 500 quirk', e && e.status === 500
      && e.message.startsWith('更新集合失败: '), e && e.message);
  }

  // ── addToken early row / tie / dup / tags / platform ──
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    wss_events: [
      w4CreateEvent({ id: 30, token_address: W4_A1, block_time: W4_T2 }),
      w4CreateEvent({ id: 31, token_address: W4_A1, block_time: W4_T1 }),
    ],
  });
  {
    const svc = mkSvc();
    const token = await svc.addToken('c1', { tokenAddress: W4_A1, note: ' n ', tags: [' t ', 't'] });
    await svc._chain;
    check('addToken earliest block_time strict', token.token_meta.sourceEventId === 31
      && token.token_meta.payload.name === 'Token' && token.note === 'n', token.token_meta);
    const mem = w2Fixture.data.case_collection_tokens[0];
    check('addToken auto-sync mirrors token_create + synced', mem.sync_state === 'synced'
      && mem.event_count === 2 && mem.tick_count === 0 && mem.event_watermark_id === 31, mem);
    check('addToken tags deduped', w2Fixture.data.case_token_tags.length === 1
      && w2Fixture.data.case_token_tags[0].tag === 't', w2Fixture.data.case_token_tags);
  }
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    wss_events: [
      w4CreateEvent({ id: 40, token_address: W4_A1, platform: 'flap', block_time: W4_T1 }),
      w4CreateEvent({ id: 41, token_address: W4_A1, platform: 'fourmeme', block_time: W4_T1 }),
    ],
  });
  {
    const svc = mkSvc();
    const token = await svc.addToken('c1', { tokenAddress: W4_A1 });
    check('addToken tie keeps first row platform', token.platform === 'flap', token.platform);
  }
  setFixture({ case_collections: [w4Col({ id: 'c1' })] });
  {
    const svc = mkSvc();
    let e = null;
    try { await svc.addToken('c1', { tokenAddress: W4_A1 }); } catch (x) { e = x; }
    check('addToken no token_create 400', e && e.status === 400
      && e.message.includes('宁拒不漏，不走 experiment_tokens 兜底'), e && e.message);
  }
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ collection_id: 'c1', token_address: W4_A1 })],
    wss_events: [w4CreateEvent({ id: 1 })],
  });
  {
    const svc = mkSvc();
    let e = null;
    try { await svc.addToken('c1', { tokenAddress: W4_A1, tags: ['keep'] }); } catch (x) { e = x; }
    check('addToken dup 409 but tags persisted', e && e.status === 409
      && w2Fixture.data.case_token_tags.length === 1, { e: e && e.message, tags: w2Fixture.data.case_token_tags });
  }
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    wss_events: [w4CreateEvent({ id: 1, platform: 'ethereum' })],
  });
  {
    const svc = mkSvc();
    let e = null;
    try { await svc.addToken('c1', { tokenAddress: W4_A1 }); } catch (x) { e = x; }
    check('addToken platform abnormal suffix', e && e.status === 500
      && e.message === `token_create 行 platform 异常: ethereum（${W4_A1}）`, e && e.message);
  }

  // ── tags idempotent / aggregation / orphan ──
  setFixture({ case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'old', created_at: W4_T1 })] });
  {
    const svc = mkSvc();
    await svc.addTokenTag(W4_A1, { tag: 'old' });
    await svc.addTokenTag(W4_A1, { tag: 'old' });
    check('addTokenTag ignoreDuplicates idempotent', w2Fixture.data.case_token_tags.length === 1,
      w2Fixture.data.case_token_tags.length);
  }
  setFixture({
    case_token_tags: [
      w4TagRow({ token_address: W4_A1, tag: 'alpha' }),
      w4TagRow({ token_address: W4_A2, tag: 'alpha' }),
      w4TagRow({ token_address: W4_A1, tag: 'beta' }),
    ],
  });
  {
    const svc = mkSvc();
    const tags = await svc.listTags();
    check('listTags count desc then tag asc', JSON.stringify(tags)
      === JSON.stringify([{ tag: 'alpha', tokenCount: 2 }, { tag: 'beta', tokenCount: 1 }]), tags);
  }
  setFixture({
    case_token_tags: [w4TagRow({ token_address: W4_A1, tag: 'hot' })],
  });
  {
    const svc = mkSvc();
    const res = await svc.findTokensByTag(' hot ');
    check('findTokensByTag orphan collections []', res.tag === 'hot' && res.tokens.length === 1
      && Array.isArray(res.tokens[0].collections) && res.tokens[0].collections.length === 0
      && res.tokens[0].taggedAt === W4_T1, res);
  }

  // ── serial chain order + dedupe + failure continues ──
  resetClock();
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [
      w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 }),
      w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2 }),
    ],
    wss_price_ticks: [
      w4Tick({ id: 1, token_address: W4_A1 }),
      w4Tick({ id: 2, token_address: W4_A2, tx_hash: '0xb' }),
    ],
  });
  {
    const svc = mkSvc();
    const r1 = svc.enqueueSync('c1', W4_A1);
    const r2 = svc.enqueueSync('c1', W4_A1);
    const r3 = svc.enqueueSync('c1', W4_A2);
    check('dedupe same key before task starts', r1.queued === true && r2.queued === false
      && r3.queued === true && svc._running.size === 2, { r1, r2, r3, n: svc._running.size });
    await svc._chain;
    const tickSelects = w2Fixture.calls.filter((c) => c.table === 'wss_price_ticks' && c.op === 'select');
    const tickOrder = tickSelects.map((c) => c.filters.find((f) => f[0] === 'eq' && f[1] === 'token_address')[2]);
    check('serial chain FIFO token order', tickOrder.length === 2 && tickOrder[0] === W4_A1
      && tickOrder[1] === W4_A2, tickOrder);
    // No interleaving: all calls for token A1 precede first call for token A2.
    const callToken = (c) => {
      const eq = c.filters.find((f) => f[0] === 'eq' && f[1] === 'token_address');
      if (eq) return eq[2];
      if (c.table === 'case_ticks' && c.op === 'upsert' && Array.isArray(c.body) && c.body[0]) return c.body[0].token_address;
      return null;
    };
    const tokens = w2Fixture.calls.map(callToken).filter(Boolean);
    const firstSecond = tokens.indexOf(W4_A2);
    const lastFirst = tokens.lastIndexOf(W4_A1);
    check('serial chain no interleave', firstSecond > lastFirst && lastFirst >= 0,
      { firstSecond, lastFirst, tokens });
    check('serial chain both synced', w2Fixture.data.case_collection_tokens.every((t) => t.sync_state === 'synced'));
  }
  // Failure chain continues
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [
      w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 }),
      w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2 }),
    ],
    wss_price_ticks: [w4Tick({ id: 2, token_address: W4_A2, tx_hash: '0xb' })],
  }, { 'wss_price_ticks.select': [{ message: 'tick-boom', code: 'XX000' }, null] });
  {
    const svc = mkSvc();
    svc.enqueueSync('c1', W4_A1);
    svc.enqueueSync('c1', W4_A2);
    await svc._chain;
    const rows = w2Fixture.data.case_collection_tokens;
    check('chain failure marks failed then continues', rows[0].sync_state === 'failed'
      && rows[0].sync_error === 'ticks 拉取失败: tick-boom' && rows[1].sync_state === 'synced',
      { a: rows[0].sync_state, b: rows[1].sync_state });
  }

  // ── lease guard (conflict / future / stale boundary) ──
  resetClock();
  for (const [name, startedAt, expectTakeover] of [
    ['lease conflict yields', new RealDate(FIXED_CLOCK - 5 * 60 * 1000).toISOString(), false],
    ['lease future negative takeover', new RealDate(FIXED_CLOCK + 60 * 1000).toISOString(), true],
    ['lease exactly 10min stale takeover', new RealDate(FIXED_CLOCK - 10 * 60 * 1000).toISOString(), true],
  ]) {
    setFixture({
      case_collections: [w4Col({ id: 'c1' })],
      case_collection_tokens: [
        w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'syncing', sync_started_at: startedAt }),
      ],
      wss_price_ticks: [w4Tick({ id: 1, token_address: W4_A1 })],
    });
    const svc = mkSvc();
    svc.enqueueSync('c1', W4_A1);
    await svc._chain;
    const row = w2Fixture.data.case_collection_tokens[0];
    check(name, expectTakeover
      ? (row.sync_state === 'synced' && w2Fixture.calls.length > 1)
      : (row.sync_state === 'syncing' && w2Fixture.calls.length === 1),
      { state: row.sync_state, calls: w2Fixture.calls.length });
  }

  // ── watermark resume + upsert ignoreDuplicates ──
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [
      w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, tick_watermark_id: 1, event_watermark_id: 10 }),
    ],
    wss_events: [
      w4CreateEvent({ id: 9, token_address: W4_A1, kind: 'token_create' }),
      w4CreateEvent({ id: 11, token_address: W4_A1, kind: 'graduation' }),
    ],
    wss_price_ticks: [
      w4Tick({ id: 1, token_address: W4_A1, tx_hash: '0x1' }),
      w4Tick({ id: 2, token_address: W4_A1, tx_hash: '0x2' }),
      w4Tick({ id: 3, token_address: W4_A1, tx_hash: '0x3' }),
    ],
  });
  {
    const svc = mkSvc();
    svc.enqueueSync('c1', W4_A1);
    await svc._chain;
    const ticks = w2Fixture.data.case_ticks.map((t) => t.source_tick_id);
    const evs = w2Fixture.data.case_events.map((e) => e.source_event_id);
    const row = w2Fixture.data.case_collection_tokens[0];
    check('watermark resume copies only > watermark', JSON.stringify(ticks) === '[2,3]'
      && JSON.stringify(evs) === '[11]' && row.tick_watermark_id === 3
      && row.event_watermark_id === 11 && row.tick_count === 2 && row.event_count === 1,
      { ticks, evs, row });
  }
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 })],
    wss_price_ticks: [
      w4Tick({ id: 1, token_address: W4_A1, tx_hash: '0xdup', log_index: 0 }),
      w4Tick({ id: 2, token_address: W4_A1, tx_hash: '0xnew', log_index: 0 }),
    ],
    case_ticks: [
      { source_tick_id: 99, collection_id: 'c1', token_address: W4_A1, tx_hash: '0xdup', log_index: 0, trade_type: 'buy' },
    ],
  });
  {
    const svc = mkSvc();
    svc.enqueueSync('c1', W4_A1);
    await svc._chain;
    const rows = w2Fixture.data.case_ticks;
    check('upsert ignoreDuplicates keeps existing conflict row', rows.length === 2
      && rows[0].source_tick_id === 99 && w2Fixture.data.case_collection_tokens[0].tick_count === 2, rows);
  }

  // ── count reconcile mismatch / over-limit ──
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 })],
  }, {}, { 'wss_events.select': { rows: [w4CreateEvent({ id: 1 })], count: 3 } });
  {
    const svc = mkSvc();
    svc.enqueueSync('c1', W4_A1);
    await svc._chain;
    const row = w2Fixture.data.case_collection_tokens[0];
    check('event count mismatch fail-loud', row.sync_state === 'failed'
      && row.sync_error === '事件步对账失配（无序页 1 ≠ count 3）', row.sync_error);
  }
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 })],
  }, {}, { 'wss_events.select': { rows: [], count: 1001 } });
  {
    const svc = mkSvc();
    svc.enqueueSync('c1', W4_A1);
    await svc._chain;
    const row = w2Fixture.data.case_collection_tokens[0];
    check('event over-limit fail-loud', row.sync_state === 'failed'
      && row.sync_error === '事件行 1001 超上限 1000（数据形状异常，宁拒不漏）', row.sync_error);
  }

  // ── 200k guard ──
  const guardRows = Array.from({ length: 500 }, (_, i) => ({ id: i + 1 }));
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1 })],
  }, {}, {
    'wss_price_ticks.select': { rows: guardRows },
    'case_ticks.upsert': { rows: [] },
  });
  {
    const svc = mkSvc();
    svc.enqueueSync('c1', W4_A1);
    await svc._chain;
    const row = w2Fixture.data.case_collection_tokens[0];
    check('200k guard failed with exact message', row.sync_state === 'failed'
      && row.sync_error === '单次同步护栏 200000 行已复制 200000 行——置 failed 保留进度，再次点击同步续传',
      { state: row.sync_state, err: row.sync_error });
    check('200k guard stops after 400 pages', w2Fixture.calls.length === 1204,
      w2Fixture.calls.length);
  }

  // ── remove cascade + syncStatus dynamic summary ──
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [
      w4Member({ collection_id: 'c1', token_address: W4_A1, tick_count: '5', event_count: 2 }),
    ],
    case_ticks: [{ collection_id: 'c1', token_address: W4_A1, tx_hash: '0x1', log_index: 0 }],
    case_events: [{ collection_id: 'c1', token_address: W4_A1, kind: 'token_create' }],
  });
  {
    const svc = mkSvc();
    const res = await svc.remove('c1');
    check('remove reports scale + cascades copies', res.removed.tokens === 1 && res.removed.ticks === 5 && res.removed.events === 2
      && w2Fixture.data.case_ticks.length === 0 && w2Fixture.data.case_events.length === 0
      && w2Fixture.data.case_collection_tokens.length === 0, res);
  }
  setFixture({
    case_collection_tokens: [
      w4Member({ collection_id: 'c1', token_address: W4_A1, sync_state: 'custom' }),
      w4Member({ collection_id: 'c1', token_address: W4_A2, sync_state: null }),
    ],
  });
  {
    const svc = mkSvc();
    const status = await svc.syncStatus('c1');
    const keys = Object.keys(status.summary);
    check('syncStatus dynamic summary keys + null state key', JSON.stringify(keys)
      === JSON.stringify(['total', 'synced', 'failed', 'pending', 'syncing', 'custom', 'null'])
      && status.summary.total === 2 && status.summary.custom === 1 && status.summary.null === 1
      && status.tokens[0].running === false, { keys, summary: status.summary });
  }

  // ── enqueueSyncAll only pending/failed ──
  setFixture({
    case_collections: [w4Col({ id: 'c1' })],
    case_collection_tokens: [
      w4Member({ id: 'm1', collection_id: 'c1', token_address: W4_A1, sync_state: 'pending' }),
      w4Member({ id: 'm2', collection_id: 'c1', token_address: W4_A2, sync_state: 'failed' }),
      w4Member({ id: 'm3', collection_id: 'c1', token_address: W4_A3, sync_state: 'synced' }),
      w4Member({ id: 'm4', collection_id: 'c1', token_address: W4_A4, sync_state: 'syncing' }),
    ],
  });
  {
    const svc = mkSvc();
    const res = await svc.enqueueSyncAll('c1');
    check('enqueueSyncAll only pending/failed', JSON.stringify(res) === JSON.stringify({ queued: 2, total: 2 }), res);
    await svc._chain;
  }

  global.Date = RealDate;
  const ok = checks.every((c) => c.ok);
  return { ok, mode: 'w4-oracle', total: checks.length, passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok) };
}


// ---------------------------------------------------------------------------
// W5: wallets / token holders / executors / manual trades / live wallets / analyze
// ---------------------------------------------------------------------------

const W5_OUT_DIR = path.join(ROOT, 'rust/fixtures/web/w5');
const W5_W1 = '0x0000000000000000000000000000000000000001';
const W5_W2 = '0x0000000000000000000000000000000000000002';
const W5_W3 = '0x0000000000000000000000000000000000000003';
const W5_LP1 = '0x5c952063c7fc8610ffdb798152d69f0b9550762b';
const W5_LP1_UP = '0x5C952063C7FC8610FFDB798152D69F0B9550762B';
const W5_LP2 = '0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0';
const W5_TOKEN = '0x00000000000000000000000000000000000000aa';
const W5_EXP = 'exp-w5-1';
const W5_PK = '0x' + 'ab'.repeat(32);
const W5_PK_BADHEX = '0x' + 'z'.repeat(64);
const W5_ENC_KEY = 'w5-test-encryption-key';
const W5_NOW_ISO = new Date(FIXED_CLOCK).toISOString();
const W5_T1_ISO = new Date(FIXED_CLOCK - 3600 * 1000).toISOString();
const W5_T2_ISO = new Date(FIXED_CLOCK - 7200 * 1000).toISOString();
const W5_T3_ISO = new Date(FIXED_CLOCK - 10800 * 1000).toISOString();
function w5B64(text) { return Buffer.from(text, 'utf8').toString('base64'); }

function w5ExpectFromChild(result) {
  const headers = filterHeaders(result.headers);
  let json;
  let hasJson = false;
  try {
    json = JSON.parse(result.body_text);
    hasJson = true;
  } catch (e) {
    hasJson = false;
  }
  const expect = { status: result.status, headers_subset: headers };
  if (hasJson) expect.json = json;
  else expect.raw_body = result.body_text;
  expect.body_sha256 = sha256(Buffer.from(result.body_text, 'utf8'));
  expect.body_length = Buffer.byteLength(result.body_text, 'utf8');
  expect.db_calls = result.db_calls || [];
  return expect;
}

function w5RecordHttp(file, id, description, defs) {
  const built = defs.map((d) => w2BuildCase(d));
  const results = w2RunGroup(Object.assign({}, FAKE_DB_BOOT), built.map((b) => b.child));
  const cases = [];
  for (const b of built) {
    const result = results[b.child.id];
    if (!result) throw new Error(`missing w5 child result for ${b.child.id}`);
    b.caseObj.expect = w5ExpectFromChild(result);
    cases.push(b.caseObj);
  }
  const content = JSON.stringify({
    schema: 'web-case/v1',
    id,
    slice: 'w5',
    description,
    cases,
  }, null, 2) + '\n';
  return { file, content, count: cases.length };
}

function w5WalletRow(over = {}) {
  return Object.assign({
    id: 'w1',
    address: W5_W1,
    chain: 'bsc',
    name: 'Wallet One',
    category: 'pump_group',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  }, over);
}

function w5SnapshotRow(over = {}) {
  return Object.assign({
    id: 1,
    token_address: W5_TOKEN,
    experiment_id: 'exp-abc123456',
    holder_data: {
      holders: [
        { address: W5_W1, holder: W5_W1, balance_ratio: 0.05, balance_usd: 100, main_coin_balance: '1.5' },
        { address: W5_W2, holder: W5_W2, balance_ratio: 0, balance_usd: 0, main_coin_balance: 0 },
        { holder: W5_W3, balance_ratio: '2%', balance_usd: '5' },
      ],
    },
    snapshot_id: 's1',
    checked_at: '2026-12-24T01:00:00.000Z',
    created_at: '2026-12-24T00:00:00.000Z',
  }, over);
}

function buildW5WalletCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  add({ id: 'w5-wallets-list-ok', method: 'GET', path: '/api/wallets',
    state: { wallets: [
      w5WalletRow({ id: 'w1', address: W5_W1 }),
      w5WalletRow({ id: 'w10', address: W5_W2, name: 'Wallet Ten', category: 'dev' }),
      w5WalletRow({ id: 'w5', address: W5_W3, name: null, category: null }),
    ] } });
  add({ id: 'w5-wallets-list-db-error-empty', method: 'GET', path: '/api/wallets',
    state: { wallets: [w5WalletRow()] },
    errors: { 'wallets.select': { message: 'boom' } } });
  add({ id: 'w5-wallets-create-ok', method: 'POST', path: '/api/wallets',
    body: { address: W5_W1, name: 'Named', category: 'good_holder' }, state: { wallets: [] } });
  add({ id: 'w5-wallets-create-empty-name-category', method: 'POST', path: '/api/wallets',
    body: { address: W5_W1, name: '', category: 0 }, state: { wallets: [] } });
  add({ id: 'w5-wallets-create-missing-address', method: 'POST', path: '/api/wallets',
    body: { name: 'x' }, state: { wallets: [] } });
  add({ id: 'w5-wallets-create-zero-address', method: 'POST', path: '/api/wallets',
    body: { address: '', name: 'x' }, state: { wallets: [] } });
  add({ id: 'w5-wallets-create-array-body', method: 'POST', path: '/api/wallets',
    body: [], state: { wallets: [] } });
  add({ id: 'w5-wallets-create-no-body', method: 'POST', path: '/api/wallets',
    state: { wallets: [] } });
  add({ id: 'w5-wallets-create-null-body', method: 'POST', path: '/api/wallets',
    body: 'null', state: { wallets: [] } });
  add({ id: 'w5-wallets-create-duplicate', method: 'POST', path: '/api/wallets',
    body: { address: W5_W1, name: 'New', category: 'pump_group' },
    state: { wallets: [w5WalletRow({ address: W5_W1.toUpperCase().replace('0X', '0x'), name: 'Existing' })] },
    errors: { 'wallets.insert': { message: 'duplicate key value violates unique constraint "wallets_address_chain_key"', code: '23505' } } });
  add({ id: 'w5-wallets-create-duplicate-message-only', method: 'POST', path: '/api/wallets',
    body: { address: W5_W2, name: 'New' },
    state: { wallets: [w5WalletRow({ address: W5_W2, name: 'Existing' })] },
    errors: { 'wallets.insert': { message: 'duplicate key value violates unique constraint' } } });
  add({ id: 'w5-wallets-create-other-error', method: 'POST', path: '/api/wallets',
    body: { address: W5_W1, name: 'New' }, state: { wallets: [] },
    errors: { 'wallets.insert': { message: 'insert failed hard' } } });
  add({ id: 'w5-wallets-update-ok', method: 'PUT', path: '/api/wallets/w1',
    body: { name: 'Updated', category: 'dev' },
    state: { wallets: [w5WalletRow({ id: 'w1' })] } });
  add({ id: 'w5-wallets-update-partial-null', method: 'PUT', path: '/api/wallets/w1',
    body: { name: null }, state: { wallets: [w5WalletRow({ id: 'w1' })] } });
  add({ id: 'w5-wallets-update-not-found', method: 'PUT', path: '/api/wallets/nope',
    body: { name: 'Updated' }, state: { wallets: [] } });
  add({ id: 'w5-wallets-update-error', method: 'PUT', path: '/api/wallets/w1',
    body: { name: 'Updated' }, state: { wallets: [w5WalletRow({ id: 'w1' })] },
    errors: { 'wallets.update': { message: 'update boom' } } });
  add({ id: 'w5-wallets-update-no-body', method: 'PUT', path: '/api/wallets/w1',
    state: { wallets: [w5WalletRow({ id: 'w1' })] } });
  add({ id: 'w5-wallets-batch-delete-ok', method: 'POST', path: '/api/wallets/batch-delete',
    body: { addresses: [W5_W1, W5_W2, W5_W3] },
    state: { wallets: [
      w5WalletRow({ id: 'w1', address: W5_W1 }),
      w5WalletRow({ id: 'w2', address: W5_W2 }),
    ] } });
  add({ id: 'w5-wallets-batch-delete-delete-error', method: 'POST', path: '/api/wallets/batch-delete',
    body: { addresses: [W5_W1] },
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] },
    errors: { 'wallets.delete': { message: 'delete boom' } } });
  add({ id: 'w5-wallets-batch-delete-missing', method: 'POST', path: '/api/wallets/batch-delete',
    body: {}, state: { wallets: [] } });
  add({ id: 'w5-wallets-batch-delete-empty', method: 'POST', path: '/api/wallets/batch-delete',
    body: { addresses: [] }, state: { wallets: [] } });
  add({ id: 'w5-wallets-batch-delete-nonarray', method: 'POST', path: '/api/wallets/batch-delete',
    body: { addresses: 'x' }, state: { wallets: [] } });
  add({ id: 'w5-wallets-delete-address-ok', method: 'DELETE', path: `/api/wallets/address/${W5_W1}`,
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] } });
  add({ id: 'w5-wallets-delete-address-case-insensitive', method: 'DELETE', path: `/api/wallets/address/${W5_W1.toUpperCase().replace('0X', '0x')}`,
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] } });
  add({ id: 'w5-wallets-delete-address-not-found', method: 'DELETE', path: `/api/wallets/address/${W5_W2}`,
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] } });
  add({ id: 'w5-wallets-delete-address-select-error', method: 'DELETE', path: `/api/wallets/address/${W5_W1}`,
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] },
    errors: { 'wallets.select': { message: 'select boom' } } });
  add({ id: 'w5-wallets-delete-address-delete-error', method: 'DELETE', path: `/api/wallets/address/${W5_W1}`,
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] },
    errors: { 'wallets.delete': { message: 'delete boom' } } });
  add({ id: 'w5-wallets-delete-by-id-ok', method: 'DELETE', path: '/api/wallets/w1',
    state: { wallets: [w5WalletRow({ id: 'w1' })] } });
  add({ id: 'w5-wallets-delete-by-id-error', method: 'DELETE', path: '/api/wallets/w1',
    state: { wallets: [w5WalletRow({ id: 'w1' })] },
    errors: { 'wallets.delete': { message: 'delete boom' } } });
  // precedence: DELETE /address/:address must win over /:id
  add({ id: 'w5-wallets-delete-address-precedence', method: 'DELETE', path: '/api/wallets/address/not-an-address',
    state: { wallets: [] } });
  add({ id: 'w5-wallets-add-single-missing', method: 'POST', path: '/api/wallets/add-single',
    body: {}, state: { wallets: [] } });
  add({ id: 'w5-wallets-add-single-existing', method: 'POST', path: '/api/wallets/add-single',
    body: { address: W5_W1, name: 'Ignored' },
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1, name: 'Existing' })] } });
  add({ id: 'w5-wallets-add-single-create-default', method: 'POST', path: '/api/wallets/add-single',
    body: { address: W5_W2 }, state: { wallets: [] } });
  add({ id: 'w5-wallets-add-single-create-custom', method: 'POST', path: '/api/wallets/add-single',
    body: { address: W5_W3, name: 'Custom', category: 'dev' }, state: { wallets: [] } });
  add({ id: 'w5-wallets-add-single-create-duplicate-outcome', method: 'POST', path: '/api/wallets/add-single',
    body: { address: W5_W1 },
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1, name: 'Existing' })] },
    errors: { 'wallets.insert': [{ message: 'duplicate key value violates unique constraint', code: '23505' }] } });
  add({ id: 'w5-wallets-add-single-duplicate-branch-null-data', method: 'POST', path: '/api/wallets/add-single',
    body: { address: W5_W1 }, state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] },
    errors: {
      'wallets.select': { message: 'select boom' },
      'wallets.insert': { message: 'duplicate key value violates unique constraint', code: '23505' },
    } });
  add({ id: 'w5-wallets-method-patch-404', method: 'PATCH', path: '/api/wallets', state: {} });
  add({ id: 'w5-wallets-extra-segment-404', method: 'GET', path: `/api/wallets/${W5_W1}/extra`, state: {} });
  add({ id: 'w5-wallets-add-single-insert-fail', method: 'POST', path: '/api/wallets/add-single',
    body: { address: W5_W1 }, state: { wallets: [] },
    errors: { 'wallets.insert': { message: 'create boom' } } });
  add({ id: 'w5-wallets-add-single-insert-fail-empty-msg', method: 'POST', path: '/api/wallets/add-single',
    body: { address: W5_W1 }, state: { wallets: [] },
    errors: { 'wallets.insert': { message: '' } } });
  add({ id: 'w5-wallets-add-single-no-body', method: 'POST', path: '/api/wallets/add-single',
    state: { wallets: [] } });
  add({ id: 'w5-wallets-detail-ok', method: 'GET', path: `/api/wallets/${W5_W1}`,
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1, chain: 'bsc', name: 'A', category: 'dev' })] } });
  add({ id: 'w5-wallets-detail-exact-case-miss', method: 'GET', path: `/api/wallets/${W5_W1.toUpperCase().replace('0X', '0x')}`,
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] } });
  add({ id: 'w5-wallets-detail-empty', method: 'GET', path: `/api/wallets/${W5_W2}`, state: { wallets: [] } });
  add({ id: 'w5-wallets-detail-error', method: 'GET', path: `/api/wallets/${W5_W1}`,
    state: { wallets: [w5WalletRow()] },
    errors: { 'wallets.select': { message: 'select boom' } } });
  add({ id: 'w5-wallets-batch-delete-object-matching', method: 'POST', path: '/api/wallets/batch-delete',
    body: { addresses: [{ toString: 1 }] },
    state: { wallets: [w5WalletRow({ id: 'w1', address: '[object Object]' })] } });
  add({ id: 'w5-wallets-batch-delete-object-nomatch', method: 'POST', path: '/api/wallets/batch-delete',
    body: { addresses: [{ toString: 1 }] },
    state: { wallets: [w5WalletRow({ id: 'w1', address: W5_W1 })] } });
  return cases;
}

function w5ExpErr() {
  return { 'experiments.select': { message: 'column experiments.name does not exist', code: '42703' } };
}

function buildW5TokenHolderCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  add({ id: 'w5-holders-get-no-snapshots', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [] } });
  add({ id: 'w5-holders-get-snapshots-full', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: {
      token_holders: [
        w5SnapshotRow({ id: 2, experiment_id: 'exp-abc123456', checked_at: '2026-12-24T02:00:00.000Z' }),
        w5SnapshotRow({ id: 1, experiment_id: null, checked_at: '2026-12-24T01:00:00.000Z' }),
      ],
      experiment_tokens: [{ token_address: W5_TOKEN, raw_api_data: JSON.stringify({ creator_address: '0xCREATOR1' }) }],
      wallets: [
        { address: W5_W1.toUpperCase().replace('0X', '0x'), category: 'dev', name: 'Dev Wallet' },
        { address: W5_W2, category: 'good_holder', name: 'Good Wallet' },
        { address: W5_W3, category: null, name: null },
      ],
    },
    errors: w5ExpErr() });
  add({ id: 'w5-holders-get-exp-map-hit', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [w5SnapshotRow({ experiment_id: 'exp-abc123456' })] },
    responses: { 'experiments.select': [{ id: 'exp-abc123456', name: 'Mapped Experiment' }, { id: 'exp-other', name: '' }] } });
  add({ id: 'w5-holders-get-exp-fallback-substring', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [w5SnapshotRow({ experiment_id: 'exp-abc123456' })] },
    errors: w5ExpErr() });
  add({ id: 'w5-holders-get-creator-object-raw', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: {
      token_holders: [w5SnapshotRow()],
      experiment_tokens: [{ token_address: W5_TOKEN, raw_api_data: { creator_address: '0xOBJCREATOR' } }],
    },
    errors: w5ExpErr() });
  add({ id: 'w5-holders-get-creator-bad-json', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: {
      token_holders: [w5SnapshotRow()],
      experiment_tokens: [{ token_address: W5_TOKEN, raw_api_data: '{not json' }],
    },
    errors: w5ExpErr() });
  add({ id: 'w5-holders-get-creator-query-error', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [w5SnapshotRow()] },
    errors: Object.assign(w5ExpErr(), { 'experiment_tokens.select': { message: 'creator boom' } }) });
  add({ id: 'w5-holders-get-wallets-query-error', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: {
      token_holders: [w5SnapshotRow()],
      wallets: [{ address: W5_W1, category: 'dev', name: 'Dev Wallet' }],
    },
    errors: Object.assign(w5ExpErr(), { 'wallets.select': { message: 'wallet boom' } }) });
  add({ id: 'w5-holders-get-snapshot-query-error', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [] },
    errors: { 'token_holders.select': { message: 'snapshot boom' } } });
  add({ id: 'w5-holders-get-holder-null', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [w5SnapshotRow({ holder_data: { holders: [null] } })] } });
  add({ id: 'w5-holders-get-holders-not-array', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [w5SnapshotRow({ holder_data: { holders: 'x' } })] } });
  add({ id: 'w5-holders-get-empty-holder-data', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [w5SnapshotRow({ holder_data: null })] } });
  add({ id: 'w5-holders-list-ok', method: 'GET', path: '/api/token-holders',
    state: { token_holders: [
      { token_address: W5_TOKEN, experiment_id: 'e1', checked_at: '2026-12-24T01:00:00.000Z' },
      { token_address: W5_W1, experiment_id: 'e1', checked_at: '2026-12-24T02:00:00.000Z' },
      { token_address: W5_TOKEN, experiment_id: 'e1', checked_at: '2026-12-24T03:00:00.000Z' },
      { token_address: W5_W2, experiment_id: 'e2', checked_at: '2026-12-24T04:00:00.000Z' },
    ] } });
  add({ id: 'w5-holders-list-filter-exp', method: 'GET', path: '/api/token-holders',
    query: { experiment: 'e1' },
    state: { token_holders: [
      { token_address: W5_TOKEN, experiment_id: 'e1', checked_at: '2026-12-24T01:00:00.000Z' },
      { token_address: W5_W2, experiment_id: 'e2', checked_at: '2026-12-24T02:00:00.000Z' },
    ] } });
  add({ id: 'w5-holders-list-empty-exp-ignored', method: 'GET', path: '/api/token-holders',
    query: { experiment: '' },
    state: { token_holders: [
      { token_address: W5_TOKEN, experiment_id: 'e1', checked_at: '2026-12-24T01:00:00.000Z' },
    ] } });
  add({ id: 'w5-holders-get-add-pump-group-path-is-param', method: 'GET', path: '/api/token-holders/add-pump-group',
    state: { token_holders: [] } });
  add({ id: 'w5-holders-extra-segment-404', method: 'GET', path: `/api/token-holders/${W5_TOKEN}/extra`, state: {} });
  add({ id: 'w5-holders-list-error', method: 'GET', path: '/api/token-holders',
    state: { token_holders: [] },
    errors: { 'token_holders.select': { message: 'list boom' } } });
  add({ id: 'w5-holders-get-exp-id-number-name-hit', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [w5SnapshotRow({ experiment_id: 123 })] },
    responses: { 'experiments.select': [{ id: 123, name: 'NumName' }] } });
  add({ id: 'w5-holders-get-exp-id-number-no-map', method: 'GET', path: `/api/token-holders/${W5_TOKEN}`,
    state: { token_holders: [w5SnapshotRow({ experiment_id: 123 })] },
    errors: w5ExpErr() });
  return cases;
}

function buildW5AddHoldersCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const baseHolders = [
    { address: W5_W1, balance_ratio: 1 },
    { address: W5_W2, balance_ratio: '0.1%' },
    { address: W5_W3, balance_ratio: 0.0005 },
    { address: W5_LP1, balance_ratio: 50 },
    { address: W5_LP1_UP, balance_ratio: 50 },
    { address: W5_LP2, balance_ratio: 50 },
    { address: W5_W1, balance_ratio: null },
    { address: W5_W2, balance_ratio: undefined },
    { address: W5_W3, balance_ratio: ' 2 % ' },
    { address: W5_W1, balance_ratio: 'abc' },
    { address: W5_W1, balance_ratio: -1 },
    { address: W5_W1, balance_ratio: '50%%' },
    { address: W5_W1, balance_ratio: '0.05%' },
    { balance_ratio: 80 },
    { address: '', balance_ratio: 80 },
  ];
  // remove undefined entry for JSON serializability (undefined balance_ratio key omitted)
  const holdersJson = baseHolders.map((h) => {
    const o = {};
    for (const k of Object.keys(h)) if (h[k] !== undefined) o[k] = h[k];
    return o;
  });
  add({ id: 'w5-pump-add-filter-ok', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: holdersJson, snapshotDate: '2026-12-01T10:00:00.000Z' },
    state: { wallets: [] } });
  add({ id: 'w5-pump-add-default-date', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: [{ address: W5_W1, balance_ratio: 1 }] }, state: { wallets: [] } });
  add({ id: 'w5-pump-add-array-body', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: [], state: { wallets: [] } });
  add({ id: 'w5-pump-add-holders-not-array', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: 'x' }, state: { wallets: [] } });
  add({ id: 'w5-pump-add-holders-null', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: null }, state: { wallets: [] } });
  add({ id: 'w5-pump-add-no-body', method: 'POST', path: '/api/token-holders/add-pump-group',
    state: { wallets: [] } });
  add({ id: 'w5-pump-add-empty-targets', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: [{ address: W5_LP1, balance_ratio: 50 }, { address: W5_W1, balance_ratio: 0.0005 }] },
    state: { wallets: [] } });
  add({ id: 'w5-pump-add-invalid-date', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: [{ address: W5_W1, balance_ratio: 1 }], snapshotDate: 'not-a-date' },
    state: { wallets: [] } });
  add({ id: 'w5-pump-add-date-number', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: [{ address: W5_W1, balance_ratio: 1 }], snapshotDate: FIXED_CLOCK - 86400000 },
    state: { wallets: [] } });
  add({ id: 'w5-pump-add-mixed-duplicate', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: [
      { address: W5_W1, balance_ratio: 1 },
      { address: W5_W2, balance_ratio: 1 },
      { address: W5_W3, balance_ratio: 1 },
    ], snapshotDate: '2026-12-02T00:00:00.000Z' },
    state: { wallets: [] },
    errors: { 'wallets.insert': [
      null,
      { message: 'duplicate key value violates unique constraint "wallets_address_chain_key"', code: '23505' },
      { message: 'insert boom' },
    ] } });
  add({ id: 'w5-pump-add-holder-null-element', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: [null] }, state: { wallets: [] } });
  add({ id: 'w5-good-add-ok', method: 'POST', path: '/api/token-holders/add-good-holders',
    body: { holders: [
      { address: W5_W1, balance_ratio: 0.0005 },
      { address: W5_W2 },
      { address: W5_LP1 },
      { address: W5_LP2 },
      { address: '' },
      { holder: 'no-address' },
    ], snapshotDate: '2026-12-03T05:06:07.000Z' },
    state: { wallets: [] } });
  add({ id: 'w5-good-add-array-body', method: 'POST', path: '/api/token-holders/add-good-holders',
    body: [], state: { wallets: [] } });
  add({ id: 'w5-good-add-not-array', method: 'POST', path: '/api/token-holders/add-good-holders',
    body: { holders: {} }, state: { wallets: [] } });
  add({ id: 'w5-good-add-empty', method: 'POST', path: '/api/token-holders/add-good-holders',
    body: { holders: [{ address: W5_LP1 }] }, state: { wallets: [] } });
  add({ id: 'w5-good-add-invalid-date', method: 'POST', path: '/api/token-holders/add-good-holders',
    body: { holders: [{ address: W5_W1 }], snapshotDate: { bad: true } },
    state: { wallets: [] } });
  add({ id: 'w5-good-add-duplicate', method: 'POST', path: '/api/token-holders/add-good-holders',
    body: { holders: [{ address: W5_W1 }, { address: W5_W2 }] },
    state: { wallets: [] },
    errors: { 'wallets.insert': [
      { message: 'duplicate key value violates unique constraint', code: '23505' },
      null,
    ] } });
  add({ id: 'w5-good-add-null-element', method: 'POST', path: '/api/token-holders/add-good-holders',
    body: { holders: [null] }, state: { wallets: [] } });
  add({ id: 'w5-pump-date-tostring-object', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: [{ address: W5_W1, balance_ratio: 5 }], snapshotDate: { toString: 1 } },
    state: { wallets: [] } });
  const pumpRaw = (id, raw) => add({ id, method: 'POST', path: '/api/token-holders/add-pump-group',
    bodyBase64: w5B64(raw), state: { wallets: [] } });
  pumpRaw('w5-pump-balance-1e400', '{"holders":[{"address":"0x0000000000000000000000000000000000000001","balance_ratio":1e400}],"snapshotDate":"2026-12-03T00:00:00.000Z"}');
  pumpRaw('w5-pump-balance-neg-1e400', '{"holders":[{"address":"0x0000000000000000000000000000000000000001","balance_ratio":-1e400}],"snapshotDate":"2026-12-03T00:00:00.000Z"}');
  pumpRaw('w5-pump-balance-inf-no-address', '{"holders":[{"balance_ratio":1e400}],"snapshotDate":"2026-12-03T00:00:00.000Z"}');
  pumpRaw('w5-pump-holder-address-1e400', '{"holders":[{"address":1e400}],"snapshotDate":"2026-12-03T00:00:00.000Z"}');
  pumpRaw('w5-pump-holder-element-1e400', '{"holders":[1e400],"snapshotDate":"2026-12-03T00:00:00.000Z"}');
  pumpRaw('w5-pump-holder-element-neg-1e400', '{"holders":[-1e400],"snapshotDate":"2026-12-03T00:00:00.000Z"}');
  pumpRaw('w5-pump-date-1e400', '{"holders":[{"address":"0x0000000000000000000000000000000000000001","balance_ratio":2}],"snapshotDate":1e400}');
  add({ id: 'w5-pump-balance-1e400-string', method: 'POST', path: '/api/token-holders/add-pump-group',
    body: { holders: [{ address: W5_W1, balance_ratio: '1e400' }], snapshotDate: '2026-12-03T00:00:00.000Z' },
    state: { wallets: [] } });
  return cases;
}

function w5ExecutorRow(over = {}) {
  return Object.assign({
    id: 'ex1',
    name: 'Main',
    address: W5_W1,
    auth_token: 'cipher-stored',
    blockchain: 'bsc',
    reserve_native: 0.01,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  }, over);
}

function buildW5ExecutorCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  add({ id: 'w5-exec-list-ok', method: 'GET', path: '/api/executors',
    state: { executors: [
      w5ExecutorRow({ id: 'ex1', created_at: '2026-12-01T00:00:00.000Z' }),
      w5ExecutorRow({ id: 'ex2', address: W5_W2, created_at: '2026-12-02T00:00:00.000Z', auth_token: 'secret' }),
    ] } });
  add({ id: 'w5-exec-list-error', method: 'GET', path: '/api/executors',
    state: { executors: [] }, errors: { 'executors.select': { message: 'list boom' } } });
  add({ id: 'w5-exec-get-ok', method: 'GET', path: '/api/executors/ex1',
    state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-get-missing', method: 'GET', path: '/api/executors/nope',
    state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-get-error', method: 'GET', path: '/api/executors/ex1',
    state: { executors: [w5ExecutorRow()] }, errors: { 'executors.select': { message: 'get boom' } } });
  add({ id: 'w5-exec-create-missing-name', method: 'POST', path: '/api/executors',
    body: { address: W5_W1, auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-blank-name', method: 'POST', path: '/api/executors',
    body: { name: '   ', address: W5_W1, auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-name-empty-array', method: 'POST', path: '/api/executors',
    body: { name: [], address: W5_W1, auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-name-number-truthy', method: 'POST', path: '/api/executors',
    body: { name: 5, address: W5_W1, auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-bad-address-missing', method: 'POST', path: '/api/executors',
    body: { name: 'N', auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-bad-address-short', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: '0x1234', auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-bad-address-nonhex', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: '0x' + 'g'.repeat(40), auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-bad-address-upper-X', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: '0X' + 'a'.repeat(40), auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-missing-auth', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1 }, state: {} });
  add({ id: 'w5-exec-create-empty-auth', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: '' }, state: {} });
  add({ id: 'w5-exec-create-nonstring-auth', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 123 }, state: {} });
  add({ id: 'w5-exec-create-array-auth', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: ['x'] }, state: {} });
  add({ id: 'w5-exec-create-negative-reserve', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher', reserve_native: -1 }, state: {} });
  add({ id: 'w5-exec-create-nan-reserve', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher', reserve_native: 'abc' }, state: {} });
  add({ id: 'w5-exec-create-ok-cipher', method: 'POST', path: '/api/executors',
    body: { name: '  New Exec  ', address: W5_W1, auth_token: 'cipher-v1' }, state: {} });
  add({ id: 'w5-exec-create-ok-reserve-zero-string', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher', reserve_native: '0' }, state: {} });
  add({ id: 'w5-exec-create-ok-reserve-number-string', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher', reserve_native: '2.5' }, state: {} });
  add({ id: 'w5-exec-create-ok-reserve-false', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher', reserve_native: false }, state: {} });
  add({ id: 'w5-exec-create-ok-reserve-null', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher', reserve_native: null }, state: {} });
  add({ id: 'w5-exec-create-ok-plain-key', method: 'POST', path: '/api/executors',
    body: { name: '  Key Exec  ', address: W5_W1, auth_token: W5_PK }, state: {},
    env: { ENCRYPTION_KEY: W5_ENC_KEY } });
  add({ id: 'w5-exec-create-plain-key-nonhex-sniffed', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: W5_PK_BADHEX }, state: {},
    env: { ENCRYPTION_KEY: W5_ENC_KEY } });
  add({ id: 'w5-exec-create-duplicate', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher' }, state: {},
    errors: { 'executors.insert': { message: 'duplicate key value violates unique constraint', code: '23505' } } });
  add({ id: 'w5-exec-create-insert-error', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher' }, state: {},
    errors: { 'executors.insert': { message: 'insert boom' } } });
  add({ id: 'w5-exec-create-array-body', method: 'POST', path: '/api/executors',
    body: [], state: {} });
  add({ id: 'w5-exec-update-ok-name', method: 'PUT', path: '/api/executors/ex1',
    body: { name: '  Renamed  ' },
    state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-name-empty-string', method: 'PUT', path: '/api/executors/ex1',
    body: { name: '   ' },
    state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-ok-address-reserve', method: 'PUT', path: '/api/executors/ex1',
    body: { address: W5_W2, reserve_native: '3' },
    state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-bad-address', method: 'PUT', path: '/api/executors/ex1',
    body: { address: 'bad' }, state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-bad-reserve', method: 'PUT', path: '/api/executors/ex1',
    body: { reserve_native: -0.5 }, state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-both-bad-checks-address-first', method: 'PUT', path: '/api/executors/ex1',
    body: { address: 'bad', reserve_native: -1 }, state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-no-fields', method: 'PUT', path: '/api/executors/ex1',
    body: {}, state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-null-fields-noop', method: 'PUT', path: '/api/executors/ex1',
    body: { name: null, address: null, reserve_native: null, auth_token: '' },
    state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-auth-empty-with-name', method: 'PUT', path: '/api/executors/ex1',
    body: { name: 'N', auth_token: '' }, state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-auth-plain', method: 'PUT', path: '/api/executors/ex1',
    body: { auth_token: W5_PK }, state: { executors: [w5ExecutorRow()] },
    env: { ENCRYPTION_KEY: W5_ENC_KEY } });
  add({ id: 'w5-exec-update-auth-truthy-number', method: 'PUT', path: '/api/executors/ex1',
    body: { auth_token: 123 }, state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-update-duplicate', method: 'PUT', path: '/api/executors/ex1',
    body: { address: W5_W2 }, state: { executors: [w5ExecutorRow()] },
    errors: { 'executors.update': { message: 'dup', code: '23505' } } });
  add({ id: 'w5-exec-update-duplicate-no-address', method: 'PUT', path: '/api/executors/ex1',
    body: { name: 'x' }, state: { executors: [w5ExecutorRow()] },
    errors: { 'executors.update': { message: 'dup', code: '23505' } } });
  add({ id: 'w5-exec-update-not-found', method: 'PUT', path: '/api/executors/nope',
    body: { name: 'x' }, state: { executors: [] } });
  add({ id: 'w5-exec-update-other-error', method: 'PUT', path: '/api/executors/ex1',
    body: { name: 'x' }, state: { executors: [w5ExecutorRow()] },
    errors: { 'executors.update': { message: 'update boom' } } });
  add({ id: 'w5-exec-delete-ok', method: 'DELETE', path: '/api/executors/ex1',
    state: { executors: [w5ExecutorRow()], experiments: [] } });
  add({ id: 'w5-exec-delete-linked', method: 'DELETE', path: '/api/executors/ex1',
    state: {
      executors: [w5ExecutorRow()],
      experiments: [
        { id: 'e1', experiment_name: 'Live One', trading_mode: 'live', config: { wallet: { executorId: 'ex1' } } },
        { id: 'e2', experiment_name: null, trading_mode: 'live', config: { wallet: { executorId: 'ex1' } } },
        { id: 'e3', experiment_name: 'Virt', trading_mode: 'virtual', config: { wallet: { executorId: 'ex1' } } },
        { id: 'e4', experiment_name: 'Strict Number', trading_mode: 'live', config: { wallet: { executorId: 1 } } },
        { id: 'e5', experiment_name: 'No Wallet', trading_mode: 'live', config: null },
        { id: 'e6', experiment_name: 'Config Str', trading_mode: 'live', config: 'not-object' },
      ],
    } });
  add({ id: 'w5-exec-delete-exp-query-error', method: 'DELETE', path: '/api/executors/ex1',
    state: { executors: [w5ExecutorRow()] },
    errors: { 'experiments.select': { message: 'exp boom' } } });
  add({ id: 'w5-exec-extra-segment-404', method: 'GET', path: '/api/executors/ex1/extra', state: {} });
  add({ id: 'w5-exec-delete-db-error', method: 'DELETE', path: '/api/executors/ex1',
    state: { executors: [w5ExecutorRow()], experiments: [] },
    errors: { 'executors.delete': { message: 'delete boom' } } });
  add({ id: 'w5-exec-create-name-tostring', method: 'POST', path: '/api/executors',
    body: { name: { toString: 1 }, address: W5_W1, auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-address-tostring', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: { toString: 1 }, auth_token: 'cipher' }, state: {} });
  add({ id: 'w5-exec-create-reserve-tostring', method: 'POST', path: '/api/executors',
    body: { name: 'N', address: W5_W1, auth_token: 'cipher', reserve_native: { toString: 1 } }, state: {} });
  add({ id: 'w5-exec-put-name-tostring', method: 'PUT', path: '/api/executors/ex1',
    body: { name: { toString: 1 } }, state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-put-address-tostring', method: 'PUT', path: '/api/executors/ex1',
    body: { address: { toString: 1 } }, state: { executors: [w5ExecutorRow()] } });
  add({ id: 'w5-exec-put-reserve-tostring', method: 'PUT', path: '/api/executors/ex1',
    body: { reserve_native: { toString: 1 } }, state: { executors: [w5ExecutorRow()] } });
  return cases;
}

function buildW5LiveWalletCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const liveExp = (id, created_at, over = {}) => Object.assign({
    id,
    experiment_name: null,
    status: 'stopped',
    trading_mode: 'live',
    config: {},
    created_at,
    updated_at: created_at,
  }, over);
  add({ id: 'w5-live-wallets-dedup-skip', method: 'GET', path: '/api/live-wallets',
    state: { experiments: [
      liveExp('e-newest', '2026-12-10T00:00:00.000Z', {
        experiment_name: 'Newest',
        config: { wallet: { address: '0xAbCdEf0123456789abcdef0123456789AbCdEf01', privateKey: 'enc' } },
      }),
      liveExp('e-dup', '2026-12-09T00:00:00.000Z', {
        experiment_name: 'Dup',
        config: { wallet: { address: '0xabcdef0123456789abcdef0123456789abcdef01', privateKey: 'enc2' } },
      }),
      liveExp('e-cfgname', '2026-12-08T00:00:00.000Z', {
        config: { name: 'Cfg Name', wallet: { address: W5_W1 } },
      }),
      liveExp('e-execid', '2026-12-07T00:00:00.000Z', {
        experiment_name: 'Has executor',
        config: { wallet: { address: W5_W2, executorId: 'ex1' } },
      }),
      liveExp('e-noaddr', '2026-12-06T00:00:00.000Z', {
        config: { wallet: { privateKey: 'x' } },
      }),
      liveExp('e-nowallet', '2026-12-05T00:00:00.000Z', { config: { name: 'No Wallet' } }),
      liveExp('e-expname', '2026-12-04T00:00:00.000Z', {
        experiment_name: 'Named Exp',
        config: { name: 'cfg-lower', wallet: { address: W5_W3, privateKey: 'pk' } },
      }),
      liveExp('e-fallback-id', '2026-12-03T00:00:00.000Z', {
        experiment_name: '',
        config: { wallet: { address: '0x1234567890abcdef1234567890abcdef12345678' } },
      }),
      liveExp('e-virtual', '2026-12-02T00:00:00.000Z', {
        trading_mode: 'virtual',
        config: { wallet: { address: '0x9999999999999999999999999999999999999999' } },
      }),
    ] } });
  add({ id: 'w5-live-wallets-db-error-empty', method: 'GET', path: '/api/live-wallets',
    state: { experiments: [liveExp('e1', '2026-12-10T00:00:00.000Z', { config: { wallet: { address: W5_W1 } } })] },
    errors: { 'experiments.select': { message: 'list boom' } } });
  add({ id: 'w5-live-wallets-trailing-slash', method: 'GET', path: '/api/live-wallets/', state: { experiments: [] } });
  add({ id: 'w5-live-wallets-empty', method: 'GET', path: '/api/live-wallets',
    state: { experiments: [] } });
  add({ id: 'w5-live-wallets-bad-address-type', method: 'GET', path: '/api/live-wallets',
    state: { experiments: [liveExp('e1', '2026-12-10T00:00:00.000Z', { config: { wallet: { address: 5 } } })] } });
  return cases;
}

function buildW5ManualCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const expRow = (over = {}) => Object.assign({
    id: W5_EXP,
    experiment_name: 'Manual Exp',
    trading_mode: 'virtual',
    status: 'running',
  }, over);
  const etRow = (over = {}) => Object.assign({
    id: 'et1',
    experiment_id: W5_EXP,
    token_address: W5_TOKEN,
    manual_sell_locked: false,
    manual_buy_locked: false,
  }, over);
  const baseBody = { tokenAddress: W5_TOKEN, direction: 'buy', amountBnb: 0.5 };
  const post = (id, body, state, errors, extra = {}) => add(Object.assign({
    id, method: 'POST', path: `/api/experiment/${W5_EXP}/manual-trade`,
    body, state, errors,
  }, extra));
  post('w5-manual-post-buy-amount-ok', baseBody, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-buy-amount-string', { tokenAddress: W5_TOKEN, direction: 'buy', amountBnb: '0.75' }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-buy-running-null-warning', baseBody, { experiments: [expRow({ status: 'running' })], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-buy-stopped-warning', baseBody, { experiments: [expRow({ status: 'stopped' })], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-buy-status-null-warning', baseBody, { experiments: [expRow({ status: null })], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-buy-cards-ok', { tokenAddress: W5_TOKEN, direction: 'buy', cards: 3 }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-buy-cards-zero', { tokenAddress: W5_TOKEN, direction: 'buy', cards: 0 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-cards-too-big', { tokenAddress: W5_TOKEN, direction: 'buy', cards: 1001 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-cards-float', { tokenAddress: W5_TOKEN, direction: 'buy', cards: 1.5 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-cards-string', { tokenAddress: W5_TOKEN, direction: 'buy', cards: '1' }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-cards-and-amount', { tokenAddress: W5_TOKEN, direction: 'buy', cards: 1, amountBnb: 0.1 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-missing-amount', { tokenAddress: W5_TOKEN, direction: 'buy' }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-amount-zero', { tokenAddress: W5_TOKEN, direction: 'buy', amountBnb: 0 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-amount-negative', { tokenAddress: W5_TOKEN, direction: 'buy', amountBnb: -1 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-amount-over-cap', { tokenAddress: W5_TOKEN, direction: 'buy', amountBnb: 100.0001 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-amount-cap-equal', { tokenAddress: W5_TOKEN, direction: 'buy', amountBnb: 100 }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-buy-amount-nan', { tokenAddress: W5_TOKEN, direction: 'buy', amountBnb: 'abc' }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-buy-cards-null-falls-to-amount', { tokenAddress: W5_TOKEN, direction: 'buy', cards: null, amountBnb: 0.2 }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-sell-default-full', { tokenAddress: W5_TOKEN, direction: 'sell' }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-sell-pct-half', { tokenAddress: W5_TOKEN, direction: 'sell', sellPct: 0.5 }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-sell-pct-string', { tokenAddress: W5_TOKEN, direction: 'sell', sellPct: '1' }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-sell-pct-zero', { tokenAddress: W5_TOKEN, direction: 'sell', sellPct: 0 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-sell-pct-over-one', { tokenAddress: W5_TOKEN, direction: 'sell', sellPct: 1.01 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-sell-pct-nan', { tokenAddress: W5_TOKEN, direction: 'sell', sellPct: 'x' }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-sell-cards-ok', { tokenAddress: W5_TOKEN, direction: 'sell', cards: 2 }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-sell-cards-and-pct', { tokenAddress: W5_TOKEN, direction: 'sell', cards: 2, sellPct: 0.5 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-sell-cards-null-pct-ok', { tokenAddress: W5_TOKEN, direction: 'sell', cards: 2, sellPct: null }, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-bad-token-address', { tokenAddress: '0x1234', direction: 'buy', amountBnb: 1 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-missing-token-address', { direction: 'buy', amountBnb: 1 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-bad-direction', { tokenAddress: W5_TOKEN, direction: 'hold', amountBnb: 1 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-missing-direction', { tokenAddress: W5_TOKEN, amountBnb: 1 }, { experiments: [expRow()], experiment_tokens: [etRow()] });
  post('w5-manual-post-exp-not-found', baseBody, { experiments: [], experiment_tokens: [] });
  post('w5-manual-post-exp-query-error', baseBody, { experiments: [], experiment_tokens: [] },
    { 'experiments.select': { message: 'exp boom' } });
  post('w5-manual-post-backtest-reject', baseBody, { experiments: [expRow({ trading_mode: 'backtest' })], experiment_tokens: [etRow()] });
  post('w5-manual-post-token-not-in-pool', baseBody, { experiments: [expRow()], experiment_tokens: [] });
  post('w5-manual-post-token-count-error', baseBody, { experiments: [expRow()], experiment_tokens: [etRow()] },
    { 'experiment_tokens.count_head': { message: 'count boom' } });
  post('w5-manual-post-insert-error', baseBody, { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] },
    { 'manual_trade_requests.insert': { message: 'insert boom' } });
  post('w5-manual-post-live-exp', baseBody, { experiments: [expRow({ trading_mode: 'live' })], experiment_tokens: [etRow()], manual_trade_requests: [] });
  add({ id: 'w5-manual-extra-segment-404', method: 'POST', path: `/api/experiment/${W5_EXP}/manual-trade/extra`, body: baseBody, state: {} });
  // GET manual-trades
  add({ id: 'w5-manual-list-ok', method: 'GET', path: `/api/experiment/${W5_EXP}/manual-trades`,
    state: { manual_trade_requests: [
      { id: 'm1', experiment_id: W5_EXP, token_address: W5_TOKEN, direction: 'buy', amount_bnb: 0.5, sell_pct: null, cards: null, status: 'pending', requested_by: 'web', requested_at: '2026-12-24T01:00:00.000Z', executed_at: null, result: null, error: null },
      { id: 'm2', experiment_id: W5_EXP, token_address: W5_TOKEN, direction: 'sell', amount_bnb: null, sell_pct: 1, cards: null, status: 'success', requested_by: 'web', requested_at: '2026-12-24T02:00:00.000Z', executed_at: '2026-12-24T02:00:01.000Z', result: { tradeId: 7 }, error: null },
      { id: 'm3', experiment_id: 'other', token_address: W5_TOKEN, direction: 'sell', amount_bnb: null, sell_pct: 1, cards: null, status: 'pending', requested_by: 'web', requested_at: '2026-12-24T03:00:00.000Z', executed_at: null, result: null, error: null },
    ] } });
  add({ id: 'w5-manual-list-error', method: 'GET', path: `/api/experiment/${W5_EXP}/manual-trades`,
    state: { manual_trade_requests: [] },
    errors: { 'manual_trade_requests.select': { message: 'list boom' } } });
  // lock routes
  for (const kind of ['sell', 'buy']) {
    const col = kind === 'sell' ? 'manual_sell_locked' : 'manual_buy_locked';
    const msg = kind === 'sell'
      ? 'locked 必须是 boolean（true=停止卖出 / false=恢复卖出）'
      : 'locked 必须是 boolean（true=禁止买入 / false=恢复买入）';
    const put = (id, body, state, errors) => add(Object.assign({
      id, method: 'PUT', path: `/api/experiment/${W5_EXP}/manual-${kind}-lock`, body, state, errors,
    }));
    put(`w5-manual-${kind}-lock-ok`, { tokenAddress: W5_TOKEN, locked: true },
      { experiment_tokens: [etRow()] });
    put(`w5-manual-${kind}-lock-false`, { tokenAddress: W5_TOKEN, locked: false },
      { experiment_tokens: [etRow({ [col]: true })] });
    put(`w5-manual-${kind}-lock-bad-token`, { tokenAddress: 'bad', locked: true },
      { experiment_tokens: [etRow()] });
    put(`w5-manual-${kind}-lock-locked-string`, { tokenAddress: W5_TOKEN, locked: 'true' },
      { experiment_tokens: [etRow()] });
    put(`w5-manual-${kind}-lock-locked-missing`, { tokenAddress: W5_TOKEN },
      { experiment_tokens: [etRow()] });
    put(`w5-manual-${kind}-lock-not-in-pool`, { tokenAddress: W5_TOKEN, locked: true },
      { experiment_tokens: [] });
    put(`w5-manual-${kind}-lock-count-error`, { tokenAddress: W5_TOKEN, locked: true },
      { experiment_tokens: [etRow()] },
      { 'experiment_tokens.count_head': { message: 'count boom' } });
    put(`w5-manual-${kind}-lock-update-error`, { tokenAddress: W5_TOKEN, locked: true },
      { experiment_tokens: [etRow()] },
      { 'experiment_tokens.update': { message: 'update boom' } });
    void msg;
  }
  post('w5-manual-post-token-tostring', { tokenAddress: { toString: 1 }, direction: 'buy', amountBnb: 1 },
    { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-amount-tostring', { tokenAddress: W5_TOKEN, direction: 'buy', amountBnb: { toString: 1 } },
    { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-sell-pct-tostring', { tokenAddress: W5_TOKEN, direction: 'sell', sellPct: { toString: 1 } },
    { experiments: [expRow()], experiment_tokens: [etRow()], manual_trade_requests: [] });
  post('w5-manual-post-exp-status-tostring', baseBody,
    { experiments: [expRow({ status: { toString: 1 } })], experiment_tokens: [etRow()], manual_trade_requests: [] });
  add({ id: 'w5-manual-sell-lock-token-tostring', method: 'PUT', path: `/api/experiment/${W5_EXP}/manual-sell-lock`,
    body: { tokenAddress: { toString: 1 }, locked: true }, state: { experiment_tokens: [etRow()] } });
  add({ id: 'w5-manual-buy-lock-token-tostring', method: 'PUT', path: `/api/experiment/${W5_EXP}/manual-buy-lock`,
    body: { tokenAddress: { toString: 1 }, locked: true }, state: { experiment_tokens: [etRow()] } });
  return cases;
}

function buildW5AnalyzeCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const wallet = '0xABCDEF0123456789abcdef0123456789aBcDeF01';
  const walletLower = wallet.toLowerCase();
  const tick = (over = {}) => Object.assign({
    id: 1,
    token_address: W5_TOKEN,
    bnb_amount: '0.5',
    price_usd: '0.001',
    trade_type: 'buy',
    block_time: W5_T1_ISO,
    block_number: 1000,
    sender_address: walletLower,
    trader_address: '0xROUTER',
  }, over);
  const tokenProfile = (over = {}) => Object.assign({
    token_address: W5_TOKEN,
    category: 'good',
    profile: { first_tick_time: W5_T2_ISO, flash_crash_period: null },
    classified_at: W5_T3_ISO,
    category_visible_at: null,
  }, over);
  add({ id: 'w5-analyze-ok-profile-score-nature', method: 'POST', path: `/api/trader/${walletLower}/analyze-position`,
    state: {
      wss_price_ticks: [
        tick({ id: 1, trade_type: 'buy', bnb_amount: '1.5', price_usd: '0.001', block_time: W5_T1_ISO }),
        tick({ id: 2, trade_type: 'sell', bnb_amount: '0.4', price_usd: '0.002', block_time: W5_T2_ISO, sender_address: null, trader_address: walletLower }),
        tick({ id: 3, token_address: '0x00000000000000000000000000000000000000bb', trade_type: 'buy', bnb_amount: '0.2', price_usd: '0.003', block_time: W5_T3_ISO }),
      ],
      token_profiles: [tokenProfile()],
      wallets: [{ address: walletLower, category: 'dev', tags: ['bad_action_by_human'] }],
    } });
  add({ id: 'w5-analyze-no-ticks', method: 'POST', path: `/api/trader/${walletLower}/analyze-position`,
    state: { wss_price_ticks: [], token_profiles: [], wallets: [] } });
  add({ id: 'w5-analyze-wallets-query-error', method: 'POST', path: `/api/trader/${walletLower}/analyze-position`,
    state: {
      wss_price_ticks: [tick({ id: 1 })],
      token_profiles: [tokenProfile()],
      wallets: [{ address: walletLower, category: 'dev', tags: ['t1'] }],
    },
    errors: { 'wallets.select': { message: 'wallet boom' } } });
  add({ id: 'w5-analyze-token-profiles-error', method: 'POST', path: `/api/trader/${walletLower}/analyze-position`,
    state: {
      wss_price_ticks: [tick({ id: 1 })],
      token_profiles: [tokenProfile()],
      wallets: [],
    },
    errors: { 'token_profiles.select': { message: 'profiles boom' } } });
  add({ id: 'w5-analyze-ticks-query-error', method: 'POST', path: `/api/trader/${walletLower}/analyze-position`,
    state: { wss_price_ticks: [tick({ id: 1 })] },
    errors: { 'wss_price_ticks.select': { message: 'ticks boom' } } });
  add({ id: 'w5-analyze-existing-wallet-merge', method: 'POST', path: `/api/trader/${walletLower}/analyze-position`,
    state: {
      wss_price_ticks: [tick({ id: 1 })],
      token_profiles: [tokenProfile()],
      wallets: [{ address: walletLower, category: 'pump_group', tags: ['x', 'y'] }],
    } });
  return cases;
}

function recordW5() {
  assertBaselineClean();
  fs.mkdirSync(W5_OUT_DIR, { recursive: true });
  const docs = [
    w5RecordHttp('wallets_routes.json', 'w5-wallets-routes',
      'W5 wallets CRUD + batch-delete + add-single + detail HTTP route fixtures', buildW5WalletCases()),
    w5RecordHttp('token_holders_fake_db.json', 'w5-token-holders',
      'W5 token_holders snapshot merge / list HTTP route fixtures (experiments.name error fallback)', buildW5TokenHolderCases()),
    w5RecordHttp('add_pump_good.json', 'w5-add-pump-good',
      'W5 add-pump-group / add-good-holders filtering + bulk insert fixtures', buildW5AddHoldersCases()),
    w5RecordHttp('executors_routes.json', 'w5-executors-routes',
      'W5 executors CRUD + validation + encryption fixture cases', buildW5ExecutorCases()),
    w5RecordHttp('manual_routes.json', 'w5-manual-routes',
      'W5 manual trade queue + locks HTTP route fixtures', buildW5ManualCases()),
    w5RecordHttp('live_wallets.json', 'w5-live-wallets',
      'W5 GET /api/live-wallets dedup/skip/source fixtures', buildW5LiveWalletCases()),
    w5RecordHttp('analyze_wallet.json', 'w5-analyze-wallet',
      'W5 POST /api/trader/:address/analyze-position fixtures (fake ticks/token_profiles/wallets)', buildW5AnalyzeCases()),
  ];
  const counts = {};
  let ok = true;
  for (const doc of docs) {
    counts[doc.file] = doc.count;
    const target = path.join(W5_OUT_DIR, doc.file);
    if (CHECK_MODE) {
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== doc.content) {
        console.error(`fixture diff: w5/${doc.file}`);
        ok = false;
      }
    } else {
      fs.writeFileSync(target, doc.content);
    }
  }
  if (CHECK_MODE) {
    console.log(JSON.stringify({ ok, check: true, outDir: path.relative(ROOT, W5_OUT_DIR), counts }));
    if (!ok) process.exit(1);
  } else {
    console.log(JSON.stringify({ ok: true, outDir: path.relative(ROOT, W5_OUT_DIR), counts }));
  }
}


// ---------------------------------------------------------------------------
// W6: charts / token global reads (ticks, series, rosters, buy-point sets,
// token profiles, trader trades, gmgn wallet profiles)
// ---------------------------------------------------------------------------

const W6_OUT_DIR = path.join(ROOT, 'rust/fixtures/web/w6');
const W6_TOKEN_A = '0x00000000000000000000000000000000000000aa';
const W6_TOKEN_B = '0x00000000000000000000000000000000000000bb';
const W6_TRADER = '0x0000000000000000000000000000000000000001';
const W6_OTHER_TRADER = '0x0000000000000000000000000000000000000002';
const W6_EXP1 = 'exp-w6-1';
const W6_EXP2 = 'exp-w6-2';
const W6_BASE = FIXED_CLOCK - 3600 * 1000;
const w6Iso = (ms) => new Date(W6_BASE + ms).toISOString();

function w6ExpectFromChild(result, def) {
  const headers = filterHeaders(result.headers);
  let json;
  let hasJson = false;
  try {
    json = JSON.parse(result.body_text);
    hasJson = true;
  } catch (e) {
    hasJson = false;
  }
  const expect = { status: result.status, headers_subset: headers };
  if (hasJson) expect.json = json;
  else expect.raw_body = result.body_text;
  expect.body_sha256 = sha256(Buffer.from(result.body_text, 'utf8'));
  expect.body_length = Buffer.byteLength(result.body_text, 'utf8');
  const calls = result.db_calls || [];
  const limit = def && def.dbCallsLimit;
  if (typeof limit === 'number' && calls.length > limit) {
    expect.db_calls_prefix = calls.slice(0, limit);
  } else {
    expect.db_calls = calls;
  }
  return expect;
}

function w6RecordHttp(file, id, description, defs) {
  const built = defs.map((d) => w2BuildCase(d));
  const results = w2RunGroup(Object.assign({}, FAKE_DB_BOOT), built.map((b) => b.child));
  const cases = [];
  for (const b of built) {
    const result = results[b.child.id];
    if (!result) throw new Error(`missing w6 child result for ${b.child.id}`);
    b.caseObj.expect = w6ExpectFromChild(result, b.def);
    cases.push(b.caseObj);
  }
  const content = JSON.stringify({
    schema: 'web-case/v1',
    id,
    slice: 'w6',
    description,
    cases,
  }, null, 2) + '\n';
  return { file, content, count: cases.length };
}

function w6FakeFs(files, dirs) {
  const out = {};
  for (const [rel, spec] of Object.entries(files || {})) {
    out[rel] = typeof spec === 'string' ? { content: spec } : spec;
  }
  return { root: '/fixture-w6', dirs: dirs || [], files: out };
}

function w6Tick(over = {}) {
  return Object.assign({
    block_time: w6Iso(0),
    block_number: 100,
    log_index: 1,
    token_address: W6_TOKEN_A,
    price_usd: '0.001',
    price_bnb: '0.0000001',
    bnb_amount: '1',
    token_amount: '1000',
    trade_type: 'buy',
    trader_address: W6_TRADER,
    sender_address: W6_TRADER,
    tx_hash: '0xtx1',
    platform: 'fourmeme',
    price_outlier: false,
    experiment_id: W6_EXP1,
  }, over);
}

// ── ticks_holder_price.json ──
function buildW6TicksHolderPriceCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const baseState = {
    wss_price_ticks: [
      w6Tick({ block_time: w6Iso(0), log_index: 1, price_usd: '0.001', trade_type: 'buy', tx_hash: '0x1' }),
      w6Tick({ block_time: w6Iso(1000), log_index: 2, price_usd: '0.002', trade_type: 'sell', tx_hash: '0x2' }),
      w6Tick({ block_time: w6Iso(2000), log_index: 3, price_usd: null, tx_hash: '0x3' }),
      w6Tick({ block_time: w6Iso(3000), log_index: 4, price_usd: '0.003', price_outlier: true, tx_hash: '0x4' }),
      w6Tick({ block_time: w6Iso(4000), log_index: 5, token_address: W6_TOKEN_B, price_usd: '9', tx_hash: '0x5' }),
      w6Tick({ block_time: w6Iso(5000), log_index: 6, price_usd: '0.004', trade_type: 'buy', tx_hash: '0x6' }),
    ],
  };
  add({ id: 'w6-ticks-ok', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A, limit: '2', offset: '1' }, state: baseState });
  add({ id: 'w6-ticks-filters', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A, from: w6Iso(1000), to: w6Iso(5000), tradeType: 'buy' }, state: baseState });
  const withinRows = {
    wss_price_ticks: [
      w6Tick({ block_time: w6Iso(0), log_index: 1, tx_hash: '0x1' }),
      w6Tick({ block_time: w6Iso(1000), log_index: 2, tx_hash: '0x2' }),
      w6Tick({ block_time: w6Iso(2000), log_index: 3, tx_hash: '0x3' }),
      w6Tick({ block_time: w6Iso(2500), log_index: 4, tx_hash: '0x4' }),
    ],
  };
  add({ id: 'w6-ticks-within-seconds', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A, withinSeconds: '2' }, state: withinRows });
  add({ id: 'w6-ticks-within-seconds-invalid-date', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A, withinSeconds: '2' },
    state: { wss_price_ticks: [w6Tick({ block_time: 'garbage', log_index: 1 })] } });
  add({ id: 'w6-ticks-within-seconds-first-error', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A, withinSeconds: '2' },
    state: { wss_price_ticks: [w6Tick({ block_time: w6Iso(0), log_index: 9 })] },
    errors: { 'wss_price_ticks.select': [{ message: 'first boom' }, null] } });
  add({ id: 'w6-ticks-missing-token', method: 'GET', path: '/api/ticks', state: {} });
  add({ id: 'w6-ticks-empty-token', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: '' }, state: {} });
  add({ id: 'w6-ticks-db-error', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A }, state: baseState,
    errors: { 'wss_price_ticks.select': { message: 'ticks boom' } } });
  add({ id: 'w6-ticks-limit-zero-and-offset', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A, limit: '0', offset: '2' }, state: baseState });
  add({ id: 'w6-ticks-negative-range', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A, limit: '-1', offset: '0' }, state: baseState });
  add({ id: 'w6-ticks-limit-cap', method: 'GET', path: '/api/ticks',
    query: { tokenAddress: W6_TOKEN_A, limit: '999999' }, state: baseState });

  // Holder series: dust/COALESCE/ties/order/edge rows.
  const holderRows = [
    w6Tick({ block_time: w6Iso(300), block_number: 11, log_index: 1, sender_address: '0xW1', trader_address: null, trade_type: 'sell', token_amount: '100', tx_hash: 'h1' }),
    w6Tick({ block_time: w6Iso(301), block_number: 11, log_index: 1, sender_address: '0xW2', trader_address: null, trade_type: 'sell', token_amount: '100', tx_hash: 'h2' }),
    w6Tick({ block_time: w6Iso(0), block_number: 10, log_index: 1, sender_address: '0xW1', trader_address: null, token_amount: '100', tx_hash: 'h3' }),
    w6Tick({ block_time: w6Iso(100), block_number: 10, log_index: 2, sender_address: null, trader_address: '0xW2', token_amount: '50', tx_hash: 'h4' }),
    w6Tick({ block_time: w6Iso(200), block_number: 9, log_index: 5, sender_address: '0xW3', trader_address: null, token_amount: '200', tx_hash: 'h5' }),
    w6Tick({ block_time: w6Iso(400), block_number: 12, log_index: 1, sender_address: '0xW1', trader_address: null, bnb_amount: '0.0005', token_amount: '50', tx_hash: 'h6' }),
    w6Tick({ block_time: w6Iso(410), block_number: 12, log_index: 2, sender_address: '0xW2', trader_address: null, bnb_amount: '0.001', token_amount: '50', tx_hash: 'h7' }),
    w6Tick({ block_time: w6Iso(420), block_number: 12, log_index: 3, sender_address: '0xW1', trader_address: null, token_amount: '0', tx_hash: 'h8' }),
    w6Tick({ block_time: w6Iso(430), block_number: 12, log_index: 4, sender_address: '0xW1', trader_address: null, token_amount: '-5', tx_hash: 'h9' }),
    w6Tick({ block_time: w6Iso(440), block_number: 12, log_index: 5, sender_address: null, trader_address: null, token_amount: '10', tx_hash: 'h10' }),
    w6Tick({ block_time: w6Iso(450), block_number: 12, log_index: 6, sender_address: '', trader_address: '0xW4', token_amount: '10', tx_hash: 'h11' }),
    w6Tick({ block_time: 'garbage', block_number: 13, log_index: 1, sender_address: '0xW1', token_amount: '10', tx_hash: 'h12' }),
    w6Tick({ block_time: w6Iso(50), block_number: null, log_index: null, sender_address: '0xW5', trader_address: null, token_amount: '10', tx_hash: 'h13' }),
    w6Tick({ block_time: w6Iso(500), block_number: 13, log_index: 1, sender_address: '0xW6', trader_address: null, trade_type: 'sell', token_amount: '10', tx_hash: 'h14' }),
    w6Tick({ block_time: w6Iso(510), block_number: 13, log_index: 2, sender_address: '0xW6', trader_address: null, trade_type: 'buy', token_amount: '15', tx_hash: 'h15' }),
    w6Tick({ block_time: w6Iso(700), block_number: 14, log_index: 1, sender_address: '0xW7', trader_address: null, price_outlier: true, price_usd: null, token_amount: '10', tx_hash: 'h16' }),
    w6Tick({ block_time: w6Iso(800), block_number: 14, log_index: 2, token_address: W6_TOKEN_B, sender_address: '0xW9', trader_address: null, token_amount: '10', tx_hash: 'h17' }),
  ];
  add({ id: 'w6-holder-series-ok', method: 'GET', path: '/api/tokens/holder-series',
    query: { tokenAddress: W6_TOKEN_A }, state: { wss_price_ticks: holderRows } });
  add({ id: 'w6-holder-series-empty', method: 'GET', path: '/api/tokens/holder-series',
    query: { tokenAddress: W6_TOKEN_A }, state: { wss_price_ticks: [] } });
  add({ id: 'w6-holder-series-db-error', method: 'GET', path: '/api/tokens/holder-series',
    query: { tokenAddress: W6_TOKEN_A }, state: {},
    errors: { 'wss_price_ticks.select': { message: 'holder boom' } } });
  add({ id: 'w6-holder-series-missing', method: 'GET', path: '/api/tokens/holder-series', state: {} });

  const priceRows = [
    w6Tick({ block_time: w6Iso(0), price_usd: '0.001', tx_hash: 'p1' }),
    w6Tick({ block_time: w6Iso(100), price_usd: 0.002, tx_hash: 'p2' }),
    w6Tick({ block_time: w6Iso(200), price_usd: null, tx_hash: 'p3' }),
    w6Tick({ block_time: w6Iso(300), price_usd: '', tx_hash: 'p4' }),
    w6Tick({ block_time: w6Iso(400), price_usd: 'abc', tx_hash: 'p5' }),
    w6Tick({ block_time: w6Iso(500), price_usd: 0, tx_hash: 'p6' }),
    w6Tick({ block_time: w6Iso(600), price_usd: '  ', tx_hash: 'p7' }),
    w6Tick({ block_time: 'garbage', price_usd: 1, tx_hash: 'p8' }),
    w6Tick({ block_time: w6Iso(800), price_usd: 1, price_outlier: true, tx_hash: 'p9' }),
    w6Tick({ block_time: w6Iso(900), token_address: W6_TOKEN_B, price_usd: 1, tx_hash: 'p10' }),
  ];
  add({ id: 'w6-price-series-ok', method: 'GET', path: '/api/tokens/price-series',
    query: { tokenAddress: W6_TOKEN_A }, state: { wss_price_ticks: priceRows } });
  add({ id: 'w6-price-series-empty', method: 'GET', path: '/api/tokens/price-series',
    query: { tokenAddress: W6_TOKEN_A }, state: { wss_price_ticks: [] } });
  add({ id: 'w6-price-series-db-error', method: 'GET', path: '/api/tokens/price-series',
    query: { tokenAddress: W6_TOKEN_A }, state: {},
    errors: { 'wss_price_ticks.select': { message: 'price boom' } } });
  add({ id: 'w6-price-series-missing', method: 'GET', path: '/api/tokens/price-series', state: {} });
  return cases;
}

// ── series_guard_order.json (N4 guard ordering; synthetic paged responses) ──
function buildW6GuardOrderCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const holderRow = {
    block_time: w6Iso(0), block_number: 1, log_index: 1, trade_type: 'buy',
    token_amount: '0', bnb_amount: '0', sender_address: null, trader_address: null,
  };
  const priceRow = { block_time: w6Iso(0), price_usd: null };
  const pages = (n, size) => Array.from({ length: n }, () => size);
  add({ id: 'w6-guard-over-500k', method: 'GET', path: '/api/tokens/holder-series',
    query: { tokenAddress: W6_TOKEN_A }, state: {},
    responses: { 'wss_price_ticks.select': { synthetic: {
      page_sizes: pages(101, 5000), row: holderRow, count: 900000,
    } } }, dbCallsLimit: 2 });
  add({ id: 'w6-guard-reach-total-exact', method: 'GET', path: '/api/tokens/holder-series',
    query: { tokenAddress: W6_TOKEN_A }, state: {},
    responses: { 'wss_price_ticks.select': { synthetic: {
      page_sizes: pages(100, 5000).concat([1]), row: holderRow, count: 500001,
    } } }, dbCallsLimit: 2 });
  add({ id: 'w6-guard-count-null', method: 'GET', path: '/api/tokens/price-series',
    query: { tokenAddress: W6_TOKEN_A }, state: {},
    responses: { 'wss_price_ticks.select': { synthetic: {
      page_sizes: pages(101, 5000), row: priceRow, count: null,
    } } }, dbCallsLimit: 2 });
  add({ id: 'w6-guard-empty-page', method: 'GET', path: '/api/tokens/holder-series',
    query: { tokenAddress: W6_TOKEN_A }, state: {},
    responses: { 'wss_price_ticks.select': { synthetic: {
      page_sizes: [0], row: holderRow, count: 0,
    } } } });
  add({ id: 'w6-guard-price-multipage', method: 'GET', path: '/api/tokens/price-series',
    query: { tokenAddress: W6_TOKEN_A }, state: {},
    responses: { 'wss_price_ticks.select': { synthetic: {
      page_sizes: [2, 1], row: { block_time: w6Iso(0), price_usd: 1 }, count: 3,
    } } } });
  return cases;
}

// ── token_profiles.json (+ /api/token-ticks/info) ──
function buildW6TokenProfilesCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const tokenRow = (over = {}) => Object.assign({
    token_address: W6_TOKEN_A,
    token_symbol: 'AAA',
    creator_address: '0xcreator',
    platform: 'fourmeme',
    blockchain: 'bsc',
    discovered_at: w6Iso(0),
    experiment_id: W6_EXP1,
  }, over);
  add({ id: 'w6-token-info-ok', method: 'GET', path: '/api/token-ticks/info',
    query: { token: W6_TOKEN_A },
    state: { experiment_tokens: [
      tokenRow({ discovered_at: w6Iso(0), experiment_id: W6_EXP1, token_symbol: 'OLD' }),
      tokenRow({ discovered_at: w6Iso(1000), experiment_id: W6_EXP2, token_symbol: 'NEW', platform: 'flap' }),
    ] } });
  add({ id: 'w6-token-info-none', method: 'GET', path: '/api/token-ticks/info',
    query: { token: W6_TOKEN_A }, state: { experiment_tokens: [] } });
  add({ id: 'w6-token-info-db-error', method: 'GET', path: '/api/token-ticks/info',
    query: { token: W6_TOKEN_A }, state: {},
    errors: { 'experiment_tokens.select': { message: 'info boom' } } });
  add({ id: 'w6-token-info-missing', method: 'GET', path: '/api/token-ticks/info', state: {} });

  const profileRow = (over = {}) => Object.assign({
    token_address: W6_TOKEN_A,
    category: 'good',
    peak_mcap_usd: 5000,
    max_change_percent: '120.5',
    final_change_percent: '80',
    classifier_version: 'v3',
  }, over);
  add({ id: 'w6-profiles-ok', method: 'POST', path: '/api/tokens/profiles',
    body: { addresses: [' ', '', 123, null, W6_TOKEN_A, ' ' + W6_TOKEN_A + ' ', W6_TOKEN_B, W6_TOKEN_A] },
    state: { token_profiles: [
      profileRow(),
      profileRow({ token_address: W6_TOKEN_B, category: null, peak_mcap_usd: null, max_change_percent: null, final_change_percent: null }),
    ] } });
  add({ id: 'w6-profiles-empty', method: 'POST', path: '/api/tokens/profiles',
    body: { addresses: [] }, state: {} });
  add({ id: 'w6-profiles-no-addresses', method: 'POST', path: '/api/tokens/profiles',
    body: {}, state: {} });
  add({ id: 'w6-profiles-non-array', method: 'POST', path: '/api/tokens/profiles',
    body: { addresses: 'abc' }, state: {} });
  add({ id: 'w6-profiles-db-error', method: 'POST', path: '/api/tokens/profiles',
    body: { addresses: [W6_TOKEN_A] }, state: {},
    errors: { 'token_profiles.select': { message: 'prof boom' } } });
  const many = Array.from({ length: 201 }, (_, i) => 'a' + String(i).padStart(3, '0'));
  add({ id: 'w6-profiles-batch-200', method: 'POST', path: '/api/tokens/profiles',
    body: { addresses: many }, state: { token_profiles: [] } });
  return cases;
}

// ── rosters_famous.json ──
function buildW6RostersFamousCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const rosterPath = 'config/rosters/famous-copy-wallets.json';
  const profilesPath = 'config/rosters/famous-wallet-profiles.json';
  const rosterDoc = {
    version: 'v18',
    wallets: ['0xAbC', 123, null, '0xDEF'],
    behavior: { '0xabc': 'swing' },
    behaviorTaxonomy: { swing: { label: '中短波段' } },
    extra: 'ignored',
  };
  const profilesDoc = { profiles: { '0xabc': { twitter_username: 'kol', twitter_name: 'K' } } };
  add({ id: 'w6-famous-ok', method: 'GET', path: '/api/rosters/famous-wallets',
    state: {},
    fake_fs: w6FakeFs({
      [rosterPath]: { content: JSON.stringify(rosterDoc, null, 2), mtime_ms: 1700000001000 },
      [profilesPath]: { content: JSON.stringify(profilesDoc), mtime_ms: 1700000002000 },
    }, ['config/rosters']) });
  add({ id: 'w6-famous-no-profiles', method: 'GET', path: '/api/rosters/famous-wallets',
    state: {},
    fake_fs: w6FakeFs({
      [rosterPath]: { content: JSON.stringify({ version: 2, wallets: [], behavior: {}, behaviorTaxonomy: {} }), mtime_ms: 1700000001000 },
    }, ['config/rosters']) });
  add({ id: 'w6-famous-non-plain-behavior', method: 'GET', path: '/api/rosters/famous-wallets',
    state: {},
    fake_fs: w6FakeFs({
      [rosterPath]: { content: JSON.stringify({ version: 0, wallets: ['A'], behavior: [1], behaviorTaxonomy: 'x' }), mtime_ms: 1700000001000 },
    }, ['config/rosters']) });
  add({ id: 'w6-famous-profiles-array', method: 'GET', path: '/api/rosters/famous-wallets',
    state: {},
    fake_fs: w6FakeFs({
      [rosterPath]: { content: JSON.stringify({ wallets: ['0x1'] }), mtime_ms: 1700000001000 },
      [profilesPath]: { content: JSON.stringify({ profiles: [{ a: 1 }] }), mtime_ms: 1700000002000 },
    }, ['config/rosters']) });
  add({ id: 'w6-famous-missing-roster', method: 'GET', path: '/api/rosters/famous-wallets',
    state: {}, fake_fs: w6FakeFs({}, []) });
  add({ id: 'w6-famous-roster-null', method: 'GET', path: '/api/rosters/famous-wallets',
    state: {},
    fake_fs: w6FakeFs({ [rosterPath]: { content: 'null', mtime_ms: 1700000001000 } }, ['config/rosters']) });
  add({ id: 'w6-famous-corrupt', method: 'GET', path: '/api/rosters/famous-wallets',
    state: {},
    fake_fs: w6FakeFs({ [rosterPath]: { content: 'not-json', mtime_ms: 1700000001000 } }, ['config/rosters']) });
  return cases;
}

// ── rosters_smart_money.json ──
function buildW6RostersSmartMoneyCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const p = 'config/rosters/smartmoney-accum.json';
  const doc = {
    snapshots: '12',
    startedAt: '2026-12-01T00:00:00.000Z',
    sources: {
      smartmoney: {
        '0xBB': null,
        '0xAA': { twitter: 'tw', name: 'N', tags: ['a', 'b'], hits: '5', usd: 12.5, lastSeen: '2026-12-02' },
        '0xCC': { twitter: '', tags: 'bad', hits: 0, usd: 'abc' },
      },
      kol: { '0xK1': {}, '0xK2': {} },
      other: 1,
    },
    extra: true,
  };
  add({ id: 'w6-smart-missing', method: 'GET', path: '/api/rosters/smart-money-wallets',
    state: {}, fake_fs: w6FakeFs({}, []) });
  add({ id: 'w6-smart-ok', method: 'GET', path: '/api/rosters/smart-money-wallets',
    state: {},
    fake_fs: w6FakeFs({ [p]: { content: JSON.stringify(doc, null, 2), mtime_ms: 1700000001000 } }, ['config/rosters']) });
  add({ id: 'w6-smart-minimal', method: 'GET', path: '/api/rosters/smart-money-wallets',
    state: {},
    fake_fs: w6FakeFs({ [p]: { content: '{}', mtime_ms: 1700000001000 } }, ['config/rosters']) });
  add({ id: 'w6-smart-null', method: 'GET', path: '/api/rosters/smart-money-wallets',
    state: {},
    fake_fs: w6FakeFs({ [p]: { content: 'null', mtime_ms: 1700000001000 } }, ['config/rosters']) });
  add({ id: 'w6-smart-corrupt', method: 'GET', path: '/api/rosters/smart-money-wallets',
    state: {},
    fake_fs: w6FakeFs({ [p]: { content: 'not-json', mtime_ms: 1700000001000 } }, ['config/rosters']) });
  return cases;
}

// ── rosters_arb_bot.json ──
function buildW6RostersArbCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const arbRow = (over = {}) => Object.assign({
    address: '0xbbb', tags: ['arbitrager'],
    buy_count: 1, sell_count: 2, token_num: 3, winrate: 0.5, realized_profit: 4.5,
  }, over);
  add({ id: 'w6-arb-ok', method: 'GET', path: '/api/rosters/arb-bot-wallets',
    state: { gmgn_wallet_profiles: [
      arbRow({ address: '0xBBB', tags: ['arbitrager', 'other', 'sandwich_bot'], buy_count: '10', sell_count: 5, token_num: '3', winrate: '0.55', realized_profit: '12.5' }),
      arbRow({ address: '0xAAA', tags: ['wash_trader'], buy_count: null, sell_count: '', token_num: 'abc', winrate: null, realized_profit: null }),
      arbRow({ address: '0xCCC', tags: ['other'] }),
      arbRow({ address: '0xDDD', tags: 'arbitrager' }),
      arbRow({ address: '0xAAA', tags: ['wash_trader', 'arbitrager'], buy_count: '5', winrate: '', realized_profit: '12.5' }),
      arbRow({ address: null, tags: ['arbitrager'] }),
    ] } });
  add({ id: 'w6-arb-empty', method: 'GET', path: '/api/rosters/arb-bot-wallets',
    state: { gmgn_wallet_profiles: [] } });
  add({ id: 'w6-arb-db-error', method: 'GET', path: '/api/rosters/arb-bot-wallets',
    state: {}, errors: { 'gmgn_wallet_profiles.select': { message: 'arb boom' } } });
  add({ id: 'w6-arb-pagination', method: 'GET', path: '/api/rosters/arb-bot-wallets',
    state: {},
    responses: { 'gmgn_wallet_profiles.select': { synthetic: {
      page_sizes: [1000, 2],
      row: { address: 'a', tags: ['arbitrager'], buy_count: 1, sell_count: 2, token_num: 3, winrate: 0.5, realized_profit: 4.5 },
    } } } });
  return cases;
}

// ── buy_point_sets.json ──
function buildW6BuyPointSetsCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const base = 'scripts/buy-point/sets/';
  const files = {
    [base + 'a.json']: JSON.stringify({ builtAt: '2026-12-01T00:00:00.000Z', points: [{ tokenAddress: '0xAAA' }, { tokenAddress: '0xBBB' }], counts: { tokens: 3 }, sampleRule: { source: 'trades' } }),
    [base + 'b.json']: JSON.stringify({ builtAt: '2026-12-02T00:00:00.000Z', points: 'not-array', counts: { tokens: '7' }, sampleRule: { source: '' } }),
    [base + 'c.json']: JSON.stringify({ builtAt: null, points: [], counts: null }),
    [base + 'foo.json']: JSON.stringify({ builtAt: '2026-12-03T00:00:00.000Z', counts: { tokens: 1 } }),
    [base + 'foo-signals.json']: JSON.stringify({ marks: { '0xaaa': [{ t: 1 }] } }),
    [base + 'bar-signals.json']: JSON.stringify({ builtAt: '2026-12-04T00:00:00.000Z', points: [{ tokenAddress: '0xAAA' }], counts: { tokens: 2 }, sampleRule: { source: 'signals' } }),
    [base + 'd-ticks.json']: JSON.stringify({ builtAt: '2026-12-05T00:00:00.000Z' }),
    [base + 'corrupt.json']: 'not-json',
    [base + 'notjson.txt']: 'ignored',
  };
  add({ id: 'w6-bps-list-ok', method: 'GET', path: '/api/buy-point-sets',
    state: {}, fake_fs: w6FakeFs(files, ['scripts/buy-point/sets']) });
  add({ id: 'w6-bps-list-missing-dir', method: 'GET', path: '/api/buy-point-sets',
    state: {}, fake_fs: w6FakeFs({}, []) });
  add({ id: 'w6-bps-list-empty-dir', method: 'GET', path: '/api/buy-point-sets',
    state: {}, fake_fs: w6FakeFs({}, ['scripts/buy-point/sets']) });

  const setDoc = {
    meta: { source: 'trades' },
    points: [
      { tokenAddress: '0xAAA', id: 1 },
      { tokenAddress: '0xbbb', id: 2 },
      { tokenAddress: '0xAAA', id: 3 },
      { id: 4 },
    ],
    counts: { tokens: 2 },
    sampleRule: { source: 'trades' },
    builtAt: '2026-12-01T00:00:00.000Z',
  };
  const sigDoc = { marks: { '0xaaa': [{ anchor: 't1' }], '0xbbb': [] } };
  const setFiles = w6FakeFs({
    [base + 'set1.json']: { content: JSON.stringify(setDoc), mtime_ms: 1700000001000 },
    [base + 'set1-signals.json']: { content: JSON.stringify(sigDoc), mtime_ms: 1700000002000 },
  }, ['scripts/buy-point/sets']);
  add({ id: 'w6-bps-get-ok-token-signals', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'set1', token: '0xAaA' }, state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-no-token', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'set1' }, state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-token-no-match', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'set1', token: '0xCCC' }, state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-no-signals-file', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'set1', token: '0xbbb' }, state: {},
    fake_fs: w6FakeFs({
      [base + 'set1.json']: { content: JSON.stringify(setDoc), mtime_ms: 1700000001000 },
    }, ['scripts/buy-point/sets']) });
  add({ id: 'w6-bps-get-missing-set-param', method: 'GET', path: '/api/buy-point-set',
    state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-bad-name-traversal', method: 'GET', path: '/api/buy-point-set',
    query: { set: '../evil' }, state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-bad-name-dotdot', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'a..b' }, state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-bad-name-slash', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'a/b' }, state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-newline-name', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'ok\n' }, state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-not-found', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'nope' }, state: {}, fake_fs: setFiles });
  add({ id: 'w6-bps-get-corrupt', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'corrupt' }, state: {},
    fake_fs: w6FakeFs({ [base + 'corrupt.json']: { content: 'not-json', mtime_ms: 1700000001000 } }, ['scripts/buy-point/sets']) });
  add({ id: 'w6-bps-get-corrupt-signals', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'set1', token: '0xaaa' }, state: {},
    fake_fs: w6FakeFs({
      [base + 'set1.json']: { content: JSON.stringify(setDoc), mtime_ms: 1700000001000 },
      [base + 'set1-signals.json']: { content: 'not-json', mtime_ms: 1700000002000 },
    }, ['scripts/buy-point/sets']) });
  add({ id: 'w6-bps-get-doc-null', method: 'GET', path: '/api/buy-point-set',
    query: { set: 'nullset' }, state: {},
    fake_fs: w6FakeFs({ [base + 'nullset.json']: { content: 'null', mtime_ms: 1700000001000 } }, ['scripts/buy-point/sets']) });
  return cases;
}

// ── trader_trades.json ──
function buildW6TraderTradesCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const tTick = (over = {}) => w6Tick(Object.assign({
    block_time: w6Iso(0), log_index: 1, token_address: W6_TOKEN_A,
    trader_address: W6_TRADER, sender_address: W6_TRADER,
    experiment_id: W6_EXP1, tx_hash: '0xt', platform: 'fourmeme',
  }, over));
  const okState = {
    wss_price_ticks: [
      tTick({ block_time: w6Iso(0), log_index: 1, tx_hash: '0x1', bnb_amount: '1', price_usd: '0.001' }),
      tTick({ block_time: w6Iso(1000), log_index: 2, token_address: W6_TOKEN_B, trade_type: 'sell', tx_hash: '0x2' }),
      tTick({ block_time: w6Iso(2000), log_index: 3, tx_hash: '0x3', bnb_amount: '2' }),
      tTick({ block_time: w6Iso(3000), log_index: 4, trader_address: W6_OTHER_TRADER, sender_address: W6_OTHER_TRADER, tx_hash: '0x4' }),
      tTick({ block_time: w6Iso(4000), log_index: 5, price_outlier: true, tx_hash: '0x5' }),
      tTick({ block_time: w6Iso(5000), log_index: 6, experiment_id: W6_EXP2, platform: 'flap', tx_hash: '0x6' }),
    ],
    experiment_tokens: [
      { token_address: W6_TOKEN_A, token_symbol: 'AAA', platform: 'fourmeme', discovered_at: w6Iso(100) },
      { token_address: W6_TOKEN_A, token_symbol: null, platform: 'flap', discovered_at: w6Iso(200) },
      { token_address: W6_TOKEN_A, token_symbol: 'A2', platform: 'ignored', discovered_at: w6Iso(50) },
      { token_address: W6_TOKEN_B, token_symbol: 'BBB', platform: 'flap', discovered_at: w6Iso(10) },
    ],
    token_profiles: [
      { token_address: W6_TOKEN_A, category: 'good', source: null, profile: { max_market_cap_usd: '555' }, classified_at: null, peak_mcap_usd: null },
      { token_address: W6_TOKEN_A, category: null, source: 'x', profile: null, classified_at: null, peak_mcap_usd: 1 },
      { token_address: W6_TOKEN_B, category: 'wash', source: 'offline', profile: null, classified_at: w6Iso(0), peak_mcap_usd: '123' },
    ],
    experiments: [
      { id: W6_EXP1, experiment_name: 'Exp One', trading_mode: 'virtual' },
      { id: W6_EXP2, experiment_name: null, trading_mode: 'live' },
    ],
  };
  add({ id: 'w6-trader-ok', method: 'GET', path: `/api/trader/${W6_TRADER}/trades`,
    state: okState });
  add({ id: 'w6-trader-empty', method: 'GET', path: `/api/trader/${W6_TRADER}/trades`,
    state: { wss_price_ticks: [
      tTick({ trader_address: W6_OTHER_TRADER, sender_address: W6_OTHER_TRADER }),
      tTick({ price_outlier: true }),
    ] } });
  add({ id: 'w6-trader-main-error', method: 'GET', path: `/api/trader/${W6_TRADER}/trades`,
    state: { wss_price_ticks: [tTick()] },
    errors: { 'wss_price_ticks.select': { message: 'trader boom' } } });
  add({ id: 'w6-trader-symbol-error', method: 'GET', path: `/api/trader/${W6_TRADER}/trades`,
    state: { wss_price_ticks: [tTick({ tx_hash: '0x1' }), tTick({ token_address: W6_TOKEN_B, log_index: 2, tx_hash: '0x2' })],
      token_profiles: [], experiments: [] },
    errors: { 'experiment_tokens.select': { message: 'sym boom' } } });
  add({ id: 'w6-trader-profiles-error', method: 'GET', path: `/api/trader/${W6_TRADER}/trades`,
    state: { wss_price_ticks: [tTick({ tx_hash: '0x1' })], experiment_tokens: [], experiments: [] },
    errors: { 'token_profiles.select': { message: 'tp boom' } } });
  add({ id: 'w6-trader-experiments-error', method: 'GET', path: `/api/trader/${W6_TRADER}/trades`,
    state: { wss_price_ticks: [tTick({ tx_hash: '0x1' })], experiment_tokens: [], token_profiles: [] },
    errors: { 'experiments.select': { message: 'exp boom' } } });
  add({ id: 'w6-trader-no-evm-validation', method: 'GET', path: '/api/trader/not-an-address/trades',
    state: {} });
  add({ id: 'w6-trader-encoded-address', method: 'GET', path: '/api/trader/0xAB%2FCD/trades',
    state: {} });
  return cases;
}

// ── gmgn_profiles.json ──
function buildW6GmgnCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const A = '0x' + 'a'.repeat(40);
  const B = '0x' + 'b'.repeat(40);
  const row = (addr, over = {}) => Object.assign({
    address: addr, tags: ['arbitrager'], created_at_sec: 1700000000, stats_period: '30d',
    buy_count: 10, sell_count: 2, token_num: 3, realized_profit: '12.5', winrate: '0.55',
  }, over);
  add({ id: 'w6-gmgn-ok', method: 'GET', path: '/api/gmgn-wallet-profiles',
    query: { wallets: ` 0x${'A'.repeat(40)} ,bad,${B}` },
    state: { gmgn_wallet_profiles: [row(B), row(A)] } });
  add({ id: 'w6-gmgn-empty', method: 'GET', path: '/api/gmgn-wallet-profiles',
    state: {} });
  add({ id: 'w6-gmgn-invalid', method: 'GET', path: '/api/gmgn-wallet-profiles',
    query: { wallets: 'bad,0x123' }, state: {} });
  add({ id: 'w6-gmgn-db-error', method: 'GET', path: '/api/gmgn-wallet-profiles',
    query: { wallets: A }, state: {},
    errors: { 'gmgn_wallet_profiles.select': { message: 'gmgn boom' } } });
  return cases;
}

function recordW6() {
  assertBaselineClean();
  fs.mkdirSync(W6_OUT_DIR, { recursive: true });
  const docs = [
    w6RecordHttp('ticks_holder_price.json', 'w6-ticks-holder-price',
      'W6 /api/ticks + holder-series/price-series HTTP route fixtures (fake ticks incl. dust/ties/COALESCE)', buildW6TicksHolderPriceCases()),
    w6RecordHttp('series_guard_order.json', 'w6-series-guard-order',
      'W6 N4 series pagination guard order (500000 boundary, total-exact break, count=null, empty page, multipage)', buildW6GuardOrderCases()),
    w6RecordHttp('token_profiles.json', 'w6-token-profiles',
      'W6 token-ticks info + POST /api/tokens/profiles batch fixtures', buildW6TokenProfilesCases()),
    w6RecordHttp('rosters_famous.json', 'w6-rosters-famous',
      'W6 /api/rosters/famous-wallets file mtime cache / missing / parse fixtures (fake fs)', buildW6RostersFamousCases()),
    w6RecordHttp('rosters_smart_money.json', 'w6-rosters-smart-money',
      'W6 /api/rosters/smart-money-wallets file order / missing / parse fixtures (fake fs)', buildW6RostersSmartMoneyCases()),
    w6RecordHttp('rosters_arb_bot.json', 'w6-rosters-arb-bot',
      'W6 /api/rosters/arb-bot-wallets DB pagination / tag filter / fail-open fixtures', buildW6RostersArbCases()),
    w6RecordHttp('buy_point_sets.json', 'w6-buy-point-sets',
      'W6 buy-point sets list/get path guard / companion signals / corrupt JSON fixtures (fake fs)', buildW6BuyPointSetsCases()),
    w6RecordHttp('trader_trades.json', 'w6-trader-trades',
      'W6 /api/trader/:address/trades inline legacy baseline fixtures (OQ-5)', buildW6TraderTradesCases()),
    w6RecordHttp('gmgn_profiles.json', 'w6-gmgn-profiles',
      'W6 U read-only /api/gmgn-wallet-profiles fixtures', buildW6GmgnCases()),
  ];
  const counts = {};
  let ok = true;
  for (const doc of docs) {
    counts[doc.file] = doc.count;
    const target = path.join(W6_OUT_DIR, doc.file);
    if (CHECK_MODE) {
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== doc.content) {
        console.error(`fixture diff: w6/${doc.file}`);
        ok = false;
      }
    } else {
      fs.writeFileSync(target, doc.content);
    }
  }
  if (CHECK_MODE) {
    console.log(JSON.stringify({ ok, check: true, outDir: path.relative(ROOT, W6_OUT_DIR), counts }));
    if (!ok) process.exit(1);
  } else {
    console.log(JSON.stringify({ ok: true, outDir: path.relative(ROOT, W6_OUT_DIR), counts }));
  }
}

// ---------------------------------------------------------------------------
// W7: monitor & ops (events/purge, model-metrics, hourly-stats, api-status)
// ---------------------------------------------------------------------------

const W7_OUT_DIR = path.join(ROOT, 'rust/fixtures/web/w7');
const W7_KEY_FILE = 'src/utils/twitter-validation/new-apis.js';
const W7_NEW_APIS = "module.exports = { apiKey: 'w7testkey' };\n";
const W7_API_STATUS_URL = 'https://api.apidance.pro/key/w7testkey';
const W7_AVE_URL = 'https://prod.ave-api.com/health';

function w7Iso(ms) { return new Date(ms).toISOString(); }

function w7FakeFs(files, dirs) {
  const out = {};
  for (const [rel, spec] of Object.entries(files || {})) {
    out[rel] = typeof spec === 'string' ? { content: spec } : spec;
  }
  return { root: '/fixture-w7', dirs: dirs || [], files: out };
}

function w7ApiFs(withKey) {
  if (withKey) return w7FakeFs({ [W7_KEY_FILE]: W7_NEW_APIS }, []);
  return w7FakeFs({}, []);
}

function w7FilterHeadersNoLength(headers) {
  const h = filterHeaders(headers);
  delete h['content-length'];
  return h;
}

function w7ExpectFromResult(result, def) {
  const headers = filterHeaders(result.headers);
  let json;
  let hasJson = false;
  try { json = JSON.parse(result.body_text); hasJson = true; } catch (e) { hasJson = false; }
  const expect = { status: result.status, headers_subset: headers };
  if (!def || !def.omitJson) {
    if (hasJson) expect.json = json;
    else expect.raw_body = result.body_text;
  }
  expect.body_sha256 = sha256(Buffer.from(result.body_text, 'utf8'));
  expect.body_length = Buffer.byteLength(result.body_text, 'utf8');
  const calls = result.db_calls || [];
  if (def && typeof def.dbCallsLimit === 'number' && calls.length > def.dbCallsLimit) {
    expect.db_calls_prefix = calls.slice(0, def.dbCallsLimit);
  } else {
    expect.db_calls = calls;
  }
  if (def && def.includeHttpCalls) expect.http_calls = result.http_calls || [];
  return expect;
}

function w7TransformApiStatusResult(result, def) {
  if (def.errorPresentFull) {
    const expect = {
      status: result.status,
      headers_subset: w7FilterHeadersNoLength(result.headers),
      json: { success: false, error: '$errorPresent' },
      body_sha256: '$errorPresent',
      db_calls: result.db_calls || [],
      http_calls: result.http_calls || [],
    };
    return { expect, jsBaseline: null };
  }
  const parsed = JSON.parse(result.body_text);
  const rawProviders = parsed.providers || [];
  const byId = {};
  for (const p of rawProviders) byId[p.id] = p;
  const keep = ['apidance', 'ave', 'gmgn', 'ankr'];
  const providers = keep.map((id) => {
    const p = byId[id];
    if (!p) throw new Error(`api-status baseline missing provider ${id}`);
    const copy = JSON.parse(JSON.stringify(p));
    if (def.errorPresentProviders && def.errorPresentProviders.includes(id) && copy.error) {
      copy.error = '$errorPresent';
    }
    return copy;
  });
  const json = { success: parsed.success, cachedAt: parsed.cachedAt, fresh: parsed.fresh, providers };
  const hasMarker = providers.some((p) => p.error === '$errorPresent');
  const bodyStr = JSON.stringify(json);
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    vary: 'Origin',
    'access-control-allow-credentials': 'true',
  };
  if (!hasMarker) headers['content-length'] = String(Buffer.byteLength(bodyStr, 'utf8'));
  const expect = { status: result.status, headers_subset: headers, json, db_calls: result.db_calls || [] };
  if (hasMarker) {
    expect.body_sha256 = '$errorPresent';
  } else {
    expect.body_sha256 = sha256(Buffer.from(bodyStr, 'utf8'));
    expect.body_length = Buffer.byteLength(bodyStr, 'utf8');
  }
  expect.http_calls = result.http_calls || [];
  const jsBaseline = def.jsBaseline ? {
    status: result.status,
    providerIds: rawProviders.map((p) => p.id),
    fresh: parsed.fresh,
    cachedAt: parsed.cachedAt,
  } : undefined;
  return { expect, jsBaseline };
}

function w7BuildCaseFromResult(b, result) {
  const def = b.def;
  const useTransform = def.transform === 'api-status' && result.status !== 401;
  const transform = useTransform ? w7TransformApiStatusResult : null;
  if (Array.isArray(result.steps)) {
    for (let i = 0; i < result.steps.length; i++) {
      const sr = result.steps[i];
      const built = transform ? transform(sr, def) : { expect: w7ExpectFromResult(sr, def) };
      b.caseObj.steps[i].expect = built.expect;
    }
    b.caseObj.request = b.caseObj.steps[0].request;
    b.caseObj.clock = b.caseObj.steps[0].clock;
    b.caseObj.expect = b.caseObj.steps[0].expect;
    if (transform) {
      const firstBuilt = transform(result.steps[0], Object.assign({}, def, { jsBaseline: true }));
      if (firstBuilt.jsBaseline) b.caseObj.js_baseline = firstBuilt.jsBaseline;
    }
  } else {
    const built = transform ? transform(result, def) : { expect: w7ExpectFromResult(result, def) };
    b.caseObj.expect = built.expect;
    if (built.jsBaseline) b.caseObj.js_baseline = built.jsBaseline;
  }
  if (def.fake_http) b.caseObj.fake_http = def.fake_http;
}

function w7RecordHttp(file, id, description, defs, opts) {
  const built = defs.map((d) => w2BuildCase(d));
  const bootEnv = Object.assign({}, FAKE_DB_BOOT, (opts && opts.bootEnv) || {});
  const results = built.length ? w2RunGroup(bootEnv, built.map((b) => b.child)) : {};
  const cases = [];
  for (const b of built) {
    const result = results[b.child.id];
    if (!result) throw new Error(`missing w7 child result for ${b.child.id}`);
    w7BuildCaseFromResult(b, result);
    cases.push(b.caseObj);
  }
  const content = JSON.stringify({
    schema: 'web-case/v1',
    id,
    slice: 'w7',
    description,
    cases,
  }, null, 2) + '\n';
  return { file, content, count: cases.length };
}

function w7EventRow(over = {}) {
  return Object.assign({
    id: 'ev-1',
    experiment_id: 'exp-1',
    action: 'buy',
    chain: 'legacy-chain',
    created_at: w7Iso(FIXED_CLOCK),
    summary: 'stored summary',
    details: { note: 'stored details' },
  }, over);
}

function buildW7EventCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const baseState = {
    experiment_events: [
      w7EventRow({ id: 'ev1', experiment_id: 'exp-1', chain: 'legacy1', action: 'buy', created_at: w7Iso(FIXED_CLOCK + 1000), summary: 's1', details: { k: 1 } }),
      w7EventRow({ id: 'ev2', experiment_id: 'exp-2', chain: 'keep', action: 'sell', created_at: w7Iso(FIXED_CLOCK + 3000), summary: 's2', details: { k: 2 } }),
      w7EventRow({ id: 'ev3', experiment_id: 'exp-3', chain: 'nullchain', action: 'buy', created_at: w7Iso(FIXED_CLOCK + 2000), summary: 's3', details: null }),
      w7EventRow({ id: 'ev4', experiment_id: null, chain: 'noexp', action: 'buy', created_at: w7Iso(FIXED_CLOCK + 4000), summary: null, details: { k: 4 } }),
      w7EventRow({ id: 'ev5', experiment_id: 'exp-4', chain: 'old', action: 'deploy', created_at: w7Iso(FIXED_CLOCK + 5000), summary: 's5', details: { k: 5 } }),
      w7EventRow({ id: 'ev6', experiment_id: 'exp-1', chain: 'legacy6', action: 'buy', created_at: w7Iso(FIXED_CLOCK), summary: 's6', details: { k: 6 } }),
    ],
    experiments: [
      { id: 'exp-1', blockchain: 'bsc' },
      { id: 'exp-2', blockchain: 'all' },
      { id: 'exp-3', blockchain: null },
      { id: 'exp-4', blockchain: 'flap' },
      { id: 'exp-5', blockchain: 'other' },
    ],
  };
  add({ id: 'w7-events-default-order-chain-fix', method: 'GET', path: '/api/events', state: baseState });
  add({ id: 'w7-events-filter-pagination', method: 'GET', path: '/api/events',
    query: { experiment_id: 'exp-1', action: 'buy', limit: 1, offset: 1 }, state: baseState });
  add({ id: 'w7-events-no-experiment-ids', method: 'GET', path: '/api/events',
    state: { experiment_events: [w7EventRow({ id: 'n1', experiment_id: null, chain: 'x' }), w7EventRow({ id: 'n2', experiment_id: '', chain: 'y' })], experiments: [{ id: 'exp-1', blockchain: 'bsc' }] } });
  add({ id: 'w7-events-experiments-error-ignored', method: 'GET', path: '/api/events',
    state: baseState, errors: { 'experiments.select': { message: 'exp lookup boom' } } });
  add({ id: 'w7-events-db-error', method: 'GET', path: '/api/events',
    state: baseState, errors: { 'experiment_events.select': { message: 'events boom' } } });
  add({ id: 'w7-events-negative-offset', method: 'GET', path: '/api/events',
    query: { offset: -1 }, state: baseState });
  add({ id: 'w7-events-negative-limit', method: 'GET', path: '/api/events',
    query: { limit: -5 }, state: baseState });
  add({ id: 'w7-events-zero-limit', method: 'GET', path: '/api/events',
    query: { limit: 0 }, state: baseState });
  add({ id: 'w7-events-large-limit-unclamped', method: 'GET', path: '/api/events',
    query: { limit: 2000 }, state: baseState });
  add({ id: 'w7-events-repeated-limit-array', method: 'GET', path: '/api/events',
    query: { limit: ['2', '5'], offset: ['0', '5'] }, state: baseState });
  add({ id: 'w7-events-empty-filters', method: 'GET', path: '/api/events',
    query: { experiment_id: '', action: '' }, state: baseState });
  add({ id: 'w7-events-exponent-limit-quirk', method: 'GET', path: '/api/events',
    query: { limit: '1e2' }, state: baseState });
  add({ id: 'w7-events-empty-table', method: 'GET', path: '/api/events', state: {} });
  add({ id: 'w7-events-no-match-action', method: 'GET', path: '/api/events',
    query: { action: 'no-such-action' }, state: baseState });

  const purgeState = {
    experiment_events: [
      w7EventRow({ id: 'p1', created_at: w7Iso(FIXED_CLOCK - 48 * 3600000) }),
      w7EventRow({ id: 'p2', created_at: w7Iso(FIXED_CLOCK - 2 * 3600000) }),
    ],
  };
  add({ id: 'w7-events-purge-all', method: 'DELETE', path: '/api/events/purge',
    body: { purgeAll: true }, state: purgeState });
  add({ id: 'w7-events-purge-all-truthy-string', method: 'DELETE', path: '/api/events/purge',
    body: { purgeAll: 'yes', keepHours: 5 }, state: purgeState });
  add({ id: 'w7-events-purge-keep-24h', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: 24, purgeAll: false }, state: purgeState });
  add({ id: 'w7-events-purge-keep-string', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: '12' }, state: purgeState });
  add({ id: 'w7-events-purge-keep-fraction', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: 0.5 }, state: purgeState });
  add({ id: 'w7-events-purge-keep-zero', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: 0 }, state: purgeState });
  add({ id: 'w7-events-purge-keep-negative', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: -5 }, state: purgeState });
  add({ id: 'w7-events-purge-keep-null', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: null }, state: purgeState });
  add({ id: 'w7-events-purge-keep-missing', method: 'DELETE', path: '/api/events/purge',
    body: {}, state: purgeState });
  add({ id: 'w7-events-purge-keep-string-zero', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: '0' }, state: purgeState });
  add({ id: 'w7-events-purge-keep-bad-number', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: 'abc' }, state: purgeState });
  add({ id: 'w7-events-purge-keep-huge', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: 1e15 }, state: purgeState });
  add({ id: 'w7-events-purge-no-body', method: 'DELETE', path: '/api/events/purge',
    state: purgeState });
  add({ id: 'w7-events-purge-db-error', method: 'DELETE', path: '/api/events/purge',
    body: { purgeAll: true }, state: purgeState,
    errors: { 'experiment_events.delete': { message: 'purge boom' } } });
  add({ id: 'w7-events-purge-keep-db-error', method: 'DELETE', path: '/api/events/purge',
    body: { keepHours: 24 }, state: purgeState,
    errors: { 'experiment_events.delete': { message: 'purge keep boom' } } });
  return cases;
}

function buildW7ModelMetricsCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const row = (over = {}) => Object.assign({
    id: 'm1', iteration_no: 1, status: 'ok', metric_value: 0.5,
    created_at: w7Iso(FIXED_CLOCK),
  }, over);
  const table = [
    row({ id: 'm3', iteration_no: 3, status: 'failed' }),
    row({ id: 'mnull', iteration_no: null, status: 'ok' }),
    row({ id: 'm1', iteration_no: 1, status: 'ok' }),
    row({ id: 'm8', iteration_no: 8, status: 'ok' }),
    row({ id: 'm5', iteration_no: 5, status: 'failed' }),
  ];
  const state = { model_iteration_metrics: table };
  add({ id: 'w7-metrics-default-nulls-last', method: 'GET', path: '/api/model-metrics', state });
  add({ id: 'w7-metrics-status-filter', method: 'GET', path: '/api/model-metrics',
    query: { status: 'ok' }, state });
  add({ id: 'w7-metrics-status-empty', method: 'GET', path: '/api/model-metrics',
    query: { status: '' }, state });
  add({ id: 'w7-metrics-limit-offset', method: 'GET', path: '/api/model-metrics',
    query: { limit: 2, offset: 1 }, state });
  add({ id: 'w7-metrics-limit-cap-500', method: 'GET', path: '/api/model-metrics',
    query: { limit: 1000 }, state });
  add({ id: 'w7-metrics-limit-zero-default', method: 'GET', path: '/api/model-metrics',
    query: { limit: 0 }, state });
  add({ id: 'w7-metrics-limit-negative', method: 'GET', path: '/api/model-metrics',
    query: { limit: -3 }, state });
  add({ id: 'w7-metrics-limit-invalid', method: 'GET', path: '/api/model-metrics',
    query: { limit: 'abc' }, state });
  add({ id: 'w7-metrics-offset-negative', method: 'GET', path: '/api/model-metrics',
    query: { offset: -1 }, state });
  add({ id: 'w7-metrics-offset-invalid', method: 'GET', path: '/api/model-metrics',
    query: { offset: 'abc' }, state });
  add({ id: 'w7-metrics-repeated-limit', method: 'GET', path: '/api/model-metrics',
    query: { limit: ['2', '9'] }, state });
  add({ id: 'w7-metrics-empty', method: 'GET', path: '/api/model-metrics', state: { model_iteration_metrics: [] } });
  add({ id: 'w7-metrics-db-error', method: 'GET', path: '/api/model-metrics',
    state, errors: { 'model_iteration_metrics.select': { message: 'metrics boom' } } });
  add({ id: 'w7-metrics-get-ok', method: 'GET', path: '/api/model-metrics/m8', state });
  add({ id: 'w7-metrics-get-not-found', method: 'GET', path: '/api/model-metrics/nope', state });
  add({ id: 'w7-metrics-get-multiple', method: 'GET', path: '/api/model-metrics/dup',
    state: { model_iteration_metrics: [row({ id: 'dup' }), row({ id: 'dup', iteration_no: 2 })] } });
  add({ id: 'w7-metrics-get-db-error', method: 'GET', path: '/api/model-metrics/m8',
    state, errors: { 'model_iteration_metrics.select': { message: 'detail boom' } } });
  add({ id: 'w7-metrics-get-encoded-id', method: 'GET', path: '/api/model-metrics/a%2Fb',
    state: { model_iteration_metrics: [row({ id: 'a/b' })] } });
  add({ id: 'w7-metrics-get-bad-percent', method: 'GET', path: '/api/model-metrics/%E0%A4%A', state });
  return cases;
}

function w7DurRow(over = {}) {
  return Object.assign({
    id: 'e1',
    experiment_name: 'W7 Hourly',
    trading_mode: 'virtual',
    status: 'completed',
    started_at: '2026-11-18T00:30:00Z',
    stopped_at: '2026-11-18T12:00:00Z',
    created_at: '2026-11-18T00:20:00Z',
    config: { platform: 'both' },
  }, over);
}

function w7GradRow(platform, token, iso) {
  return { platform, token_address: token, block_time: iso, kind: 'graduation' };
}

function buildW7HourlyHttpCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const iso = (s) => new Date(s).toISOString();
  const baseTokens = [
    { experiment_id: 'exp-w7-1', token_address: '0xt1', platform: 'fourmeme', discovered_at: iso('2026-11-18T01:10:00Z') },
    { experiment_id: 'exp-w7-1', token_address: '0xt2', platform: 'fourmeme', discovered_at: iso('2026-11-18T02:20:00Z') },
    { experiment_id: 'exp-w7-1', token_address: '0xt3', platform: 'flap', discovered_at: iso('2026-11-18T03:30:00Z') },
    { experiment_id: 'exp-w7-1', token_address: '0xt4', platform: 'flap', discovered_at: null },
  ];
  const baseGrads = [
    w7GradRow('fourmeme', '0xt1', iso('2026-11-18T04:00:00Z')),
    w7GradRow('fourmeme', '0xother', iso('2026-11-18T04:30:00Z')),
    w7GradRow('flap', '0xt3', iso('2026-11-18T05:00:00Z')),
    { platform: 'fourmeme', token_address: '0xnotgrad', block_time: iso('2026-11-18T04:00:00Z'), kind: 'token_create' },
  ];
  add({ id: 'w7-hourly-ok-both', method: 'GET', path: '/api/experiment/exp-w7-1/hourly-stats',
    state: { experiments: [w7DurRow({ id: 'exp-w7-1' })], experiment_tokens: baseTokens, wss_events: baseGrads } });

  add({ id: 'w7-hourly-source-experiment', method: 'GET', path: '/api/experiment/exp-w7-2/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-2', config: { platform: 'fourmeme', backtest: { sourceExperimentId: 'SRC1' } } })],
      experiment_tokens: [],
      wss_events: [],
    } });
  add({ id: 'w7-hourly-backtest-window', method: 'GET', path: '/api/experiment/exp-w7-3/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-3', config: { platform: 'fourmeme', backtest: { startTime: '2026-11-18T02:00:00Z', endTime: '2026-11-18T05:00:00Z' } } })],
      experiment_tokens: [],
      wss_events: [],
    } });
  add({ id: 'w7-hourly-running-now', method: 'GET', path: '/api/experiment/exp-w7-4/hourly-stats',
    nowMs: FIXED_CLOCK,
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-4', config: { platform: 'fourmeme' }, started_at: w7Iso(FIXED_CLOCK - 2 * 3600000), stopped_at: null })],
      experiment_tokens: [],
      wss_events: [],
    } });
  add({ id: 'w7-hourly-created-at-fallback', method: 'GET', path: '/api/experiment/exp-w7-5/hourly-stats',
    nowMs: FIXED_CLOCK,
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-5', config: { platform: 'flap' }, started_at: null, stopped_at: null, created_at: w7Iso(FIXED_CLOCK - 3 * 3600000) })],
      experiment_tokens: [],
      wss_events: [],
    } });

  add({ id: 'w7-hourly-platform-union', method: 'GET', path: '/api/experiment/exp-w7-6/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-6', config: { platform: 'fourmeme' } })],
      experiment_tokens: [
        { experiment_id: 'exp-w7-6', token_address: '0xft', platform: 'flap', discovered_at: iso('2026-11-18T02:10:00Z') },
        { experiment_id: 'exp-w7-6', token_address: '0xgt', platform: 'gang', discovered_at: iso('2026-11-18T02:20:00Z') },
        { experiment_id: 'exp-w7-6', token_address: '0xit', platform: 'ignored', discovered_at: iso('2026-11-18T02:30:00Z') },
        { experiment_id: 'exp-w7-6', token_address: '0xnull', platform: 'flap', discovered_at: null },
      ],
      wss_events: [w7GradRow('gang', '0xgt', iso('2026-11-18T03:00:00Z'))],
    } });

  {
    const rows = [];
    const base = Date.parse('2026-11-18T01:00:00Z');
    for (let i = 0; i < 1001; i++) {
      rows.push(w7GradRow('fourmeme', `0xbulk${i}`, w7Iso(base + Math.floor(i * 900000 / 1001))));
    }
    add({ id: 'w7-hourly-binary-split', method: 'GET', path: '/api/experiment/exp-w7-7/hourly-stats',
      state: {
        experiments: [w7DurRow({ id: 'exp-w7-7', config: { platform: 'fourmeme' }, started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z' })],
        experiment_tokens: [],
        wss_events: rows,
      } });
  }
  add({ id: 'w7-hourly-mismatch', method: 'GET', path: '/api/experiment/exp-w7-8/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-8', config: { platform: 'fourmeme' }, started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z' })],
      experiment_tokens: [],
      wss_events: [],
    },
    responses: { 'wss_events.select': { rows: [{ token_address: '0xa', block_time: iso('2026-11-18T01:10:00Z') }], count: 5 } } });
  add({ id: 'w7-hourly-count-null', method: 'GET', path: '/api/experiment/exp-w7-9/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-9', config: { platform: 'fourmeme' }, started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z' })],
      experiment_tokens: [],
      wss_events: [],
    },
    responses: { 'wss_events.select': { rows: [], count: null } } });
  add({ id: 'w7-hourly-platform-fail-retry', method: 'GET', path: '/api/experiment/exp-w7-10/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-10' })],
      experiment_tokens: [],
      wss_events: [],
    },
    errors: { 'wss_events.select': [
      null, null,
      { message: 'flap boom' }, { message: 'flap boom' }, { message: 'flap boom' },
    ] } });
  add({ id: 'w7-hourly-retry-success', method: 'GET', path: '/api/experiment/exp-w7-11/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-11', config: { platform: 'fourmeme' }, started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T02:00:00Z' })],
      experiment_tokens: [],
      wss_events: [w7GradRow('fourmeme', '0xz', iso('2026-11-18T01:15:00Z'))],
    },
    errors: { 'wss_events.select': [{ message: 'transient 1' }, { message: 'transient 2' }, null] } });
  add({ id: 'w7-hourly-token-error', method: 'GET', path: '/api/experiment/exp-w7-12/hourly-stats',
    state: { experiments: [w7DurRow({ id: 'exp-w7-12' })], experiment_tokens: [], wss_events: [] },
    errors: { 'experiment_tokens.select': { message: 'token boom' } } });
  add({ id: 'w7-hourly-meta-missing', method: 'GET', path: '/api/experiment/exp-w7-missing/hourly-stats', state: {} });
  add({ id: 'w7-hourly-meta-error', method: 'GET', path: '/api/experiment/exp-w7-13/hourly-stats',
    state: {}, errors: { 'experiments.select': { message: 'meta boom' } } });
  add({ id: 'w7-hourly-dirty-window', method: 'GET', path: '/api/experiment/exp-w7-14/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-14', config: { platform: 'both' }, started_at: '2026-11-18T12:00:00Z', stopped_at: '2026-11-18T12:00:00Z', created_at: '2026-11-18T12:00:00Z' })],
      experiment_tokens: [], wss_events: [],
    } });
  add({ id: 'w7-hourly-clamp-45d', method: 'GET', path: '/api/experiment/exp-w7-15/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-15', config: { platform: 'fourmeme' }, started_at: '2026-01-01T00:00:00Z', stopped_at: '2026-04-01T00:00:00Z' })],
      experiment_tokens: [], wss_events: [],
    },
    omitJson: true, dbCallsLimit: 4 });
  add({ id: 'w7-hourly-token-truncated', method: 'GET', path: '/api/experiment/exp-w7-16/hourly-stats',
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-16', config: { platform: 'fourmeme' }, started_at: '2026-11-18T00:00:00Z', stopped_at: '2026-11-18T03:00:00Z' })],
      experiment_tokens: [], wss_events: [],
    },
    responses: { 'experiment_tokens.select': { synthetic: {
      page_sizes: Array.from({ length: 30 }, () => 1000),
      row: { token_address: '0xp', platform: 'fourmeme', discovered_at: '2026-11-18T01:10:00.000Z' },
    } } } });

  const cacheT = Date.parse('2026-11-19T00:00:00Z');
  add({
    id: 'w7-hourly-cache', method: 'GET', path: '/api/experiment/exp-w7-cache/hourly-stats',
    nowMs: cacheT,
    state: {
      experiments: [w7DurRow({ id: 'exp-w7-cache', config: { platform: 'fourmeme' }, started_at: '2026-11-18T01:00:00Z', stopped_at: '2026-11-18T03:00:00Z' })],
      experiment_tokens: [],
      wss_events: [],
    },
    steps: [
      {},
      {},
      { query: { refresh: '1' } },
      { nowMs: cacheT + 60000 },
    ],
  });
  return cases;
}

function w7ApiCase(id, extra) {
  return Object.assign({
    method: 'GET',
    path: '/api/api-status',
    transform: 'api-status',
    env: { AVE_API_KEY: null, GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_fs: w7ApiFs(false),
    fake_http: { responses: {} },
    query: { refresh: '1' },
  }, extra, { id });
}

function buildW7ApiStatusCases() {
  const cases = [];
  const add = (def) => cases.push(w7ApiCase(def.id, def));
  const aveOk = { status: 200, text: JSON.stringify({ status: 1, data: { api_version: 'v4.7.9-shared' } }) };
  const apidanceOk = (text) => ({ status: 200, text });
  add({ id: 'w7-api-status-default-env', jsBaseline: true });
  add({ id: 'w7-api-status-all-ok',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: 'gmgnkey', ANKR_WS_URL: 'wss://bsc-ws-node.nariox.org:443/ws' },
    fake_fs: w7ApiFs(true),
    fake_http: { responses: { [W7_API_STATUS_URL]: apidanceOk('92651'), [W7_AVE_URL]: aveOk } },
    jsBaseline: true });

  for (const [label, text] of [
    ['5000', '5000'], ['1000', '1000'], ['1001', '1001'], ['5001', '5001'],
    ['4999', '4999'], ['negative-1', '-1'], ['zero', '0'], ['grouped-big', '1234567'],
    ['trim-whitespace', '  4242  \n'],
  ]) {
    add({
      id: `w7-api-status-apidance-boundary-${label}`,
      fake_fs: w7ApiFs(true),
      fake_http: { responses: { [W7_API_STATUS_URL]: apidanceOk(text) } },
    });
  }
  add({ id: 'w7-api-status-apidance-nonnumeric',
    fake_fs: w7ApiFs(true),
    fake_http: { responses: { [W7_API_STATUS_URL]: apidanceOk('abc') } } });
  add({ id: 'w7-api-status-apidance-nonnumeric-slice100',
    fake_fs: w7ApiFs(true),
    fake_http: { responses: { [W7_API_STATUS_URL]: apidanceOk('x'.repeat(140)) } } });
  add({ id: 'w7-api-status-apidance-http500',
    fake_fs: w7ApiFs(true),
    fake_http: { responses: { [W7_API_STATUS_URL]: { status: 500, text: 'y'.repeat(240) } } } });
  add({ id: 'w7-api-status-apidance-timeout',
    fake_fs: w7ApiFs(true),
    fake_http: { responses: { [W7_API_STATUS_URL]: { timeout: true } } } });

  add({ id: 'w7-api-status-ave-unconfigured',
    env: { AVE_API_KEY: '', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_http: { responses: {} } });
  add({ id: 'w7-api-status-ave-status0',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_http: { responses: { [W7_AVE_URL]: { status: 200, text: '{"status":0}' } } } });
  add({ id: 'w7-api-status-ave-status-string1',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_http: { responses: { [W7_AVE_URL]: { status: 200, text: '{"status":"1"}' } } } });
  add({ id: 'w7-api-status-ave-json-string',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_http: { responses: { [W7_AVE_URL]: { status: 200, text: '"hello"' } } } });
  add({ id: 'w7-api-status-ave-http503',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_http: { responses: { [W7_AVE_URL]: { status: 503, text: 'service down' } } } });
  add({ id: 'w7-api-status-ave-ok-no-data',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_http: { responses: { [W7_AVE_URL]: { status: 200, text: '{"status":1}' } } } });
  add({ id: 'w7-api-status-ave-bad-json',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_http: { responses: { [W7_AVE_URL]: { status: 200, text: 'not-json' } } },
    errorPresentProviders: ['ave'] });
  add({ id: 'w7-api-status-ave-timeout',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_http: { responses: { [W7_AVE_URL]: { timeout: true } } } });

  add({ id: 'w7-api-status-ankr-invalid-url',
    env: { AVE_API_KEY: null, GMGN_API_KEY: null, ANKR_WS_URL: 'not a url' },
    errorPresentFull: true });
  add({ id: 'w7-api-status-ankr-https-port',
    env: { AVE_API_KEY: null, GMGN_API_KEY: null, ANKR_WS_URL: 'https://example.com:8545/x' } });
  add({ id: 'w7-api-status-ankr-default-port-stripped',
    env: { AVE_API_KEY: null, GMGN_API_KEY: null, ANKR_WS_URL: 'wss://example.com:443/x' } });

  const cacheT = Date.parse('2026-11-20T00:00:00Z');
  add({
    id: 'w7-api-status-cache-steps',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: 'gmgnkey', ANKR_WS_URL: 'wss://bsc-ws-node.nariox.org/ws' },
    fake_fs: w7ApiFs(true),
    fake_http: { responses: { [W7_API_STATUS_URL]: apidanceOk('12345'), [W7_AVE_URL]: aveOk } },
    nowMs: cacheT,
    query: {},
    steps: [
      { query: { refresh: '1' }, nowMs: cacheT },
      { nowMs: cacheT + 1000 },
      { query: { refresh: 'true' }, nowMs: cacheT + 1000 },
      { query: { refresh: '0' }, nowMs: cacheT + 1500 },
    ],
    jsBaseline: true,
  });
  add({
    id: 'w7-api-status-cache-expiry-boundary',
    env: { AVE_API_KEY: 'avekey', GMGN_API_KEY: null, ANKR_WS_URL: null },
    fake_fs: w7ApiFs(false),
    fake_http: { responses: { [W7_AVE_URL]: aveOk } },
    nowMs: cacheT + 100000,
    query: {},
    steps: [
      { query: { refresh: '1' }, nowMs: cacheT + 100000 },
      { nowMs: cacheT + 160000 },
    ],
  });
  return cases;
}

function buildW7AuthCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const tokenEnv = { API_TOKEN: 'T', AVE_API_KEY: null, GMGN_API_KEY: null, ANKR_WS_URL: null };
  add({ id: 'w7-auth-events-deny', method: 'GET', path: '/api/events', env: tokenEnv, state: {} });
  add({ id: 'w7-auth-events-allow', method: 'GET', path: '/api/events', env: tokenEnv,
    query: { token: 'T' }, state: {} });
  add({ id: 'w7-auth-events-wrong-token', method: 'GET', path: '/api/events', env: tokenEnv,
    query: { token: 'X' }, state: {} });
  add({ id: 'w7-auth-metrics-allow', method: 'GET', path: '/api/model-metrics', env: tokenEnv,
    query: { token: 'T' }, state: {} });
  add({ id: 'w7-auth-metrics-deny', method: 'GET', path: '/api/model-metrics', env: tokenEnv, state: {} });
  add({ id: 'w7-auth-api-status-allow', method: 'GET', path: '/api/api-status', env: tokenEnv,
    query: { token: 'T', refresh: '1' }, state: {},
    transform: 'api-status', fake_fs: w7ApiFs(false), fake_http: { responses: {} } });
  add({ id: 'w7-auth-api-status-deny', method: 'GET', path: '/api/api-status', env: tokenEnv,
    state: {}, transform: 'api-status', fake_fs: w7ApiFs(false), fake_http: { responses: {} } });
  add({ id: 'w7-auth-hourly-allow-404', method: 'GET', path: '/api/experiment/exp-auth/hourly-stats',
    env: tokenEnv, query: { token: 'T' }, state: {} });
  add({ id: 'w7-auth-hourly-deny', method: 'GET', path: '/api/experiment/exp-auth/hourly-stats',
    env: tokenEnv, state: {} });
  add({ id: 'w7-auth-purge-deny', method: 'DELETE', path: '/api/events/purge',
    env: tokenEnv, body: { purgeAll: true }, state: {} });
  return cases;
}

function runChildW7Pure() {
  const outPath = process.argv[process.argv.indexOf('--out') + 1];
  const svc = require(path.join(ROOT, 'src/web/services/ExperimentHourlyStatsService.js'));
  const {
    computeHeatLabel, bucketTokensByHour, bucketGraduationsByHour,
    buildHourSeries, mergeHourBuckets, buildSummary, expandPlatforms,
  } = svc;
  const encTokens = (b) => ({
    byHour: [...b.byHour.entries()].map(([h, pm]) => [h, [...pm.entries()]]),
    skippedNull: b.skippedNull,
  });
  const decTokens = (o) => ({
    byHour: new Map(o.byHour.map(([h, arr]) => [h, new Map(arr)])),
    skippedNull: o.skippedNull,
  });
  const encGrads = (b) => ({
    byHour: [...b.byHour.entries()].map(([h, pm]) => [h, [...pm.entries()].map(([p, c]) => [p, { total: c.total, discovered: c.discovered }])]),
    unplaced: b.unplaced,
  });
  const decGrads = (o) => ({
    byHour: new Map(o.byHour.map(([h, arr]) => [h, new Map(arr.map(([p, c]) => [p, { total: c.total, discovered: c.discovered }]))])),
    unplaced: o.unplaced,
  });
  const encTokensMap = (m) => [...m.entries()].map(([h, pm]) => [h, [...pm.entries()]]);
  const decTokensMap = (arr) => new Map(arr.map(([h, list]) => [h, new Map(list)]));
  const encGradsMap = (m) => [...m.entries()].map(([h, pm]) => [h, [...pm.entries()].map(([p, c]) => [p, { total: c.total, discovered: c.discovered }])]);
  const decGradsMap = (arr) => new Map(arr.map(([h, list]) => [h, new Map(list.map(([p, c]) => [p, { total: c.total, discovered: c.discovered }]))]));
  const iso = (s) => new Date(s).toISOString();
  const cases = [];
  const add = (id, fn, args, expect) => cases.push({ id, fn, args, expect });

  for (const raw of ['both', 'gang', 'flap', 'fourmeme', 'weird', '', null, 0, true]) {
    add(`expand_${String(raw)}`, 'expandPlatforms', [raw], expandPlatforms(raw));
  }

  const heatCases = [
    ['fourmeme', 150, 0], ['fourmeme', 149, 0], ['fourmeme', 60, 0], ['fourmeme', 59, 0],
    ['fourmeme', 15, 0], ['fourmeme', 14, 0], ['flap', 30, 0], ['flap', 29, 0],
    ['flap', 0, 6], ['flap', 11, 0], ['flap', 12, 0], ['flap', 3, 0], ['flap', 4, 0],
    ['gang', 15, 0], ['gang', 12, 0], ['gang', 6, 0], ['gang', 2, 0], ['gang', 1, 0],
    ['total', 180, 0], ['total', 179, 0], ['total', 70, 0], ['total', 18, 0], ['total', 0, 36],
    ['total', 0, 35], ['x', 1, 1], ['gang', 10, null], ['fourmeme', null, 0],
    ['fourmeme', 0, 1], ['fourmeme', 5, null],
  ];
  heatCases.forEach((args, idx) => {
    add(`heat_${idx}`, 'computeHeatLabel', args, computeHeatLabel(...args));
  });

  const tokenInputs = [
    [{ platform: 'fourmeme', discovered_at: iso('2026-11-18T01:10:00Z') },
     { platform: 'fourmeme', discovered_at: iso('2026-11-18T01:50:00Z') },
     { platform: 'flap', discovered_at: iso('2026-11-18T02:20:00Z') },
     { platform: 'flap', discovered_at: null }],
    [{ platform: 'flap', discovered_at: iso('2026-11-18T02:20:00Z') },
     { discovered_at: iso('2026-11-18T01:10:00Z') },
     { platform: '', discovered_at: iso('2026-11-18T01:11:00Z') },
     { platform: 'fourmeme', discovered_at: '' },
     { platform: 'fourmeme', discovered_at: 'garbage' },
     { platform: null, discovered_at: iso('2026-11-18T00:00:00Z') }],
    [{ platform: 'gang', discovered_at: iso('2026-11-17T23:59:59.999Z') }],
    [],
  ];
  tokenInputs.forEach((rows, idx) => {
    add(`tokens_${idx}`, 'bucketTokensByHour', [rows], encTokens(bucketTokensByHour(rows)));
  });

  const gradInputs = [
    {
      rows: [
        { platform: 'fourmeme', token_address: '0xt1', block_time: iso('2026-11-18T04:00:00Z') },
        { platform: 'fourmeme', token_address: '0xother', block_time: iso('2026-11-18T04:30:00Z') },
        { platform: 'flap', token_address: '0xt1', block_time: null },
      ],
      discovered: ['0xt1'],
    },
    {
      rows: [
        { platform: 'flap', token_address: 'a', block_time: iso('2026-11-18T03:00:00Z') },
        { platform: 'fourmeme', token_address: 'a', block_time: iso('2026-11-18T03:00:00Z') },
        { platform: '', token_address: 'b', block_time: iso('2026-11-18T03:10:00Z') },
        { platform: 'gang', token_address: null, block_time: iso('2026-11-18T03:20:00Z') },
        { platform: 'gang', token_address: 'c', block_time: 'bad' },
      ],
      discovered: ['a', null],
    },
    { rows: [], discovered: [] },
  ];
  gradInputs.forEach((inp, idx) => {
    const res = bucketGraduationsByHour(inp.rows, new Set(inp.discovered));
    add(`grads_${idx}`, 'bucketGraduationsByHour', [inp.rows, inp.discovered], encGrads(res));
  });

  const tByH = new Map([[Date.parse('2026-11-18T01:00:00Z'), new Map([['fourmeme', 2]])]]);
  const gByH = new Map([[Date.parse('2026-11-18T01:00:00Z'), new Map([['flap', { total: 1, discovered: 1 }]])]]);
  const seriesCases = [
    {
      start: Date.parse('2026-11-18T00:30:00Z'), end: Date.parse('2026-11-18T03:00:00Z'),
      tokens: encTokensMap(tByH), grads: encGradsMap(gByH),
      failed: ['flap'], platformList: ['fourmeme', 'flap'],
    },
    {
      start: Date.parse('2026-11-18T01:10:00Z'), end: Date.parse('2026-11-18T03:20:00Z'),
      tokens: encTokensMap(tByH), grads: encGradsMap(gByH),
      failed: ['flap'], platformList: ['fourmeme', 'flap'],
    },
    {
      start: Date.parse('2026-11-18T01:00:00Z'), end: Date.parse('2026-11-18T01:00:00Z'),
      tokens: [], grads: [], failed: [], platformList: ['fourmeme'],
    },
    {
      start: Date.parse('2026-11-18T02:00:00Z'), end: Date.parse('2026-11-18T01:00:00Z'),
      tokens: [], grads: [], failed: [], platformList: null,
    },
    {
      start: Date.parse('2026-11-18T00:00:00Z'), end: Date.parse('2026-11-18T02:00:00Z'),
      tokens: encTokensMap(new Map([[Date.parse('2026-11-18T00:00:00Z'), new Map([['flap', 3]])]])),
      grads: encGradsMap(new Map([[Date.parse('2026-11-18T01:00:00Z'), new Map([['gang', { total: 2, discovered: 0 }]])]])),
      failed: ['gang'], platformList: null,
    },
    {
      start: Date.parse('2026-11-18T00:00:00Z'), end: Date.parse('2026-11-18T01:00:00Z'),
      tokens: [], grads: [], failed: [], platformList: ['fourmeme'],
    },
  ];
  seriesCases.forEach((sc, idx) => {
    const out = buildHourSeries(
      sc.start, sc.end, decTokensMap(sc.tokens), decGradsMap(sc.grads),
      new Set(sc.failed), sc.platformList,
    );
    add(`series_${idx}`, 'buildHourSeries', [sc.start, sc.end, sc.tokens, sc.grads, sc.failed, sc.platformList], out);
  });

  const mkHour = (h, newTokens, gradTotal, over) => Object.assign({
    hourStart: iso(`2026-11-18T${String(h).padStart(2, '0')}:00:00Z`),
    platforms: { fourmeme: { newTokens, gradTotal, gradDiscovered: gradTotal } },
    total: { newTokens, gradTotal, gradDiscovered: gradTotal },
    heat: {},
  }, over || {});
  const mergeCases = [
    { hours: [mkHour(10, 3, 0), mkHour(11, 4, 0), mkHour(12, 5, 0)], gran: 4 },
    { hours: [mkHour(23, 1, 0), mkHour(1, 2, 0, { hourStart: iso('2026-11-19T01:00:00Z') })], gran: 24 },
    { hours: [mkHour(10, 8, null), mkHour(11, 8, 2)], gran: 4 },
    { hours: [mkHour(10, 35, 0), mkHour(11, 35, 0)], gran: 4 },
    { hours: [mkHour(10, 3, 2)], gran: 0 },
    { hours: [mkHour(10, 3, 2)], gran: null },
    { hours: [mkHour(10, 3, 2)], gran: '4' },
    { hours: [mkHour(10, 3, 2)], gran: -2 },
    { hours: [mkHour(10, 3, 2), { hourStart: 'bad', platforms: {}, total: null, heat: {} }], gran: 2.7 },
    { hours: [{ hourStart: iso('2026-11-18T10:00:00Z'), platforms: { flap: { newTokens: null, gradTotal: 1, gradDiscovered: 0 } }, total: null, heat: {} }, mkHour(11, 2, 0)], gran: 4 },
  ];
  mergeCases.forEach((mc, idx) => {
    add(`merge_${idx}`, 'mergeHourBuckets', [mc.hours, mc.gran], mergeHourBuckets(mc.hours, mc.gran));
  });

  const summaryHours = buildHourSeries(
    Date.parse('2026-11-18T01:10:00Z'), Date.parse('2026-11-18T03:20:00Z'),
    tByH, gByH, new Set(['flap']), ['fourmeme', 'flap'],
  );
  const summaryCases = [
    { hours: summaryHours, platforms: ['fourmeme', 'flap'] },
    { hours: [], platforms: ['fourmeme', 'flap'] },
    { hours: [], platforms: [] },
    { hours: [mkHour(0, 10, 1), mkHour(1, 10, 1)], platforms: ['fourmeme'] },
    { hours: [mkHour(0, 10, 2), mkHour(1, 12, 2)], platforms: ['fourmeme'] },
    { hours: [mkHour(0, 10, null), mkHour(1, 12, 2)], platforms: ['fourmeme'] },
  ];
  summaryCases.forEach((sc, idx) => {
    add(`summary_${idx}`, 'buildSummary', [sc.hours, sc.platforms], buildSummary(sc.hours, sc.platforms));
  });

  const doc = {
    schema: 'w7-hourly-pure/v1',
    id: 'w7-hourly-pure',
    description: 'W7 ExperimentHourlyStatsService pure-function oracle outputs',
    cases,
  };
  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2) + '\n');
}

function recordW7HourlyPure() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'richer-web-w7-pure-'));
  const outPath = path.join(tmpDir, 'pure.json');
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || tmpDir,
    TMPDIR: tmpDir,
    LANG: 'en_US.UTF-8',
  };
  const res = spawnSync(process.execPath, [__filename, '--child-w7-pure', '--out', outPath], {
    cwd: tmpDir,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  });
  if (res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`w7 pure child failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  const content = fs.readFileSync(outPath, 'utf8');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return content;
}

function recordW7() {
  assertBaselineClean();
  fs.mkdirSync(W7_OUT_DIR, { recursive: true });
  fs.mkdirSync(path.join(W7_OUT_DIR, 'hourly_stats'), { recursive: true });
  const docs = [
    w7RecordHttp('events.json', 'w7-events',
      'W7 /api/events + DELETE /api/events/purge HTTP fixtures (chain fix, narrative enrich disabled DIV-M6-002, purge branches)',
      buildW7EventCases()),
    w7RecordHttp('model_metrics.json', 'w7-model-metrics',
      'W7 /api/model-metrics + /:id HTTP fixtures (iteration_no desc nulls last, pagination/caps/errors)',
      buildW7ModelMetricsCases()),
    w7RecordHttp('auth.json', 'w7-auth',
      'W7 API_TOKEN auth matrix for events/model-metrics/api-status/hourly-stats',
      buildW7AuthCases(), { bootEnv: { API_TOKEN: 'T' } }),
    w7RecordHttp('api_status_providers.json', 'w7-api-status-providers',
      'W7 /api/api-status 4-provider matrix (OQ-17/DIV-M6-006) with fake HttpFetch + cache',
      buildW7ApiStatusCases()),
    w7RecordHttp(path.join('hourly_stats', 'http.json'), 'w7-hourly-stats-http',
      'W7 GET /api/experiment/:id/hourly-stats orchestration fixtures (query red lines, cache, clamp, errors)',
      buildW7HourlyHttpCases()),
  ];
  const pureContent = recordW7HourlyPure();
  docs.push({
    file: path.join('hourly_stats', 'pure.json'),
    content: pureContent,
    count: JSON.parse(pureContent).cases.length,
  });
  const counts = {};
  let ok = true;
  for (const doc of docs) {
    counts[doc.file] = doc.count;
    const target = path.join(W7_OUT_DIR, doc.file);
    if (CHECK_MODE) {
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== doc.content) {
        console.error(`fixture diff: w7/${doc.file}`);
        ok = false;
      }
    } else {
      fs.writeFileSync(target, doc.content);
    }
  }
  if (CHECK_MODE) {
    console.log(JSON.stringify({ ok, check: true, outDir: path.relative(ROOT, W7_OUT_DIR), counts }));
    if (!ok) process.exit(1);
  } else {
    console.log(JSON.stringify({ ok: true, outDir: path.relative(ROOT, W7_OUT_DIR), counts }));
  }
}

// ---------------------------------------------------------------------------
// W8: wallet-analysis + AVE proxy + AVE client (fake HTTP only, zero network)
// ---------------------------------------------------------------------------
const W8_OUT_DIR = path.join(ROOT, 'rust/fixtures/web/w8');
const W8_CLIENT_DIR = path.join(W8_OUT_DIR, 'ave_client');
const W8_ENV_CLEAR = [
  'API_TOKEN', 'ALLOWED_ORIGINS', 'SUPABASE_URL', 'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_KEY', 'WEB_PORT', 'AVE_API_KEY', 'ENCRYPTION_KEY',
  'WEB_BASE_URL', 'LOG_LEVEL',
];
const W8_NOW_ISO = new Date(FIXED_CLOCK).toISOString();
const W8_ALGORITHM_CONFIG = {
  pureFakePumpThreshold: 0.8,
  minFakePumpCount: 3,
  mixedFakePumpThreshold: 0.4,
  singleAttemptThreshold: 1,
};

function w8DecodeForm(s) {
  const t = String(s).replace(/\+/g, ' ');
  try { return decodeURIComponent(t); } catch (e) { return t; }
}

function w8QueryPairs(qs) {
  if (!qs) return [];
  return qs.split('&').filter(Boolean).map((part) => {
    const i = part.indexOf('=');
    const k = i < 0 ? part : part.slice(0, i);
    const v = i < 0 ? '' : part.slice(i + 1);
    return [w8DecodeForm(k), w8DecodeForm(v)];
  });
}

function w8InstallFixedDate(state) {
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(state.fixedMs);
      else super(...args);
    }
    static now() { return state.fixedMs; }
  }
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  global.Date = FakeDate;
}

function w8InstallAxios(state) {
  const axios = require('axios');
  axios.defaults.adapter = async (config) => {
    const hs = config.headers && typeof config.headers.toJSON === 'function'
      ? config.headers.toJSON()
      : (config.headers || {});
    const headersSubset = {};
    for (const [k, v] of Object.entries(hs)) {
      const lk = String(k).toLowerCase();
      if (lk === 'x-api-key') headersSubset[lk] = String(v);
      else if (lk === 'accept') { if (String(v) === '*/*') headersSubset[lk] = String(v); }
      else if (lk === 'content-type') headersSubset[lk] = String(v);
    }
    const url = axios.getUri(config);
    const qIdx = url.indexOf('?');
    const qs = qIdx >= 0 ? url.slice(qIdx + 1) : '';
    const req = {
      method: String(config.method || 'get').toUpperCase(),
      base_url: config.baseURL === undefined || config.baseURL === null ? '' : String(config.baseURL),
      path: config.url,
      url,
      query_string: qs,
      query_pairs: w8QueryPairs(qs),
      headers_subset: headersSubset,
      body_text: typeof config.data === 'string' ? config.data : (config.data === undefined ? null : JSON.stringify(config.data)),
      timeout_ms: config.timeout,
    };
    state.calls.push(req);
    let idx = -1;
    for (let i = 0; i < state.stubs.length; i++) {
      if (state.stubUsed[i]) continue;
      const st = state.stubs[i];
      const m = st.match || {};
      if (m.method && String(m.method).toUpperCase() !== req.method) continue;
      if (m.path && m.path !== req.path) continue;
      idx = i;
      break;
    }
    if (idx < 0) {
      throw new Error('no ave_http stub');
    }
    state.stubUsed[idx] = true;
    const st = state.stubs[idx];
    const kind = st.kind || 'response';
    if (kind === 'config_error') {
      throw new Error(st.message || '');
    }
    if (kind === 'transport_error') {
      const e = new Error(st.message || '');
      if (st.code !== undefined && st.code !== null) e.code = st.code;
      e.request = {};
      throw e;
    }
    if (kind === 'timeout') {
      const e = new Error(`timeout of ${config.timeout}ms exceeded`);
      e.code = 'ECONNABORTED';
      e.request = {};
      throw e;
    }
    const status = st.status === undefined || st.status === null ? 200 : st.status;
    const bodyText = st.body_text === undefined || st.body_text === null ? '' : String(st.body_text);
    if (status < 200 || status >= 300) {
      // Custom axios adapters must settle non-2xx themselves; mirror the
      // built-in adapter's reject shape (`error.response.data` transformed).
      let parsedBody;
      try { parsedBody = JSON.parse(bodyText); } catch (e) { parsedBody = bodyText; }
      const err = new Error(`Request failed with status code ${status}`);
      err.name = 'AxiosError';
      err.config = config;
      err.request = {};
      err.response = { status, statusText: 'ERROR', headers: {}, config, data: parsedBody };
      throw err;
    }
    return { status, statusText: 'OK', headers: {}, config, data: bodyText };
  };
}

function w8ClearAndSetEnv(env) {
  for (const k of W8_ENV_CLEAR) delete process.env[k];
  for (const [k, v] of Object.entries(env || {})) {
    if (v !== null && v !== undefined) process.env[k] = String(v);
  }
}

function w8ResetFixture(caseObj) {
  const fdb = caseObj.fake_db || {};
  w2Fixture = {
    data: w2JsonClone(fdb.state || {}),
    errors: w2JsonClone(fdb.errors || {}),
    responses: w2JsonClone(fdb.responses || {}),
    responseCursors: {},
    calls: [],
  };
}

async function runChildW8Routes() {
  const jobPath = process.argv[process.argv.indexOf('--job') + 1];
  const outPath = process.argv[process.argv.indexOf('--out') + 1];
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  w8ClearAndSetEnv(job.bootEnv || {});
  const state = {
    fixedMs: job.cases.length ? job.cases[0].clockMs : FIXED_CLOCK,
    stubs: [],
    stubUsed: [],
    calls: [],
  };
  w8InstallFixedDate(state);
  w8InstallAxios(state);
  const dbManagerMod = require(path.join(job.root, 'src/services/dbManager.js'));
  dbManagerMod.dbManager.getClient = () => w2FakeClient;
  let srv = null;
  const WebServer = require(path.join(job.root, 'src/web-server.js'));
  srv = new WebServer();
  const server = await new Promise((resolve, reject) => {
    const s = srv.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const port = server.address().port;
  const results = [];
  try {
    for (const c of job.cases) {
      state.fixedMs = c.clockMs;
      const stubs = (c.ave_http && c.ave_http.stubs) || [];
      state.stubs = w2JsonClone(stubs);
      state.stubUsed = state.stubs.map(() => false);
      state.calls = [];
      w8ClearAndSetEnv(c.env || {});
      w8ResetFixture(c);
      if (srv.walletAnalysisService && srv.walletAnalysisService.activeTasks) {
        srv.walletAnalysisService.activeTasks.clear();
      }
      const pairStr = (c.queryPairs || [])
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
      const target = pairStr ? `${c.path}?${pairStr}` : c.path;
      const bodyBuf = c.bodyBase64
        ? Buffer.from(c.bodyBase64, 'base64')
        : (c.body === null || c.body === undefined ? null : Buffer.from(c.body, 'utf8'));
      const headers = Object.assign({ Host: '127.0.0.1' }, c.headers || {});
      if (bodyBuf && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-length')) {
        headers['Content-Length'] = String(bodyBuf.length);
      }
      const resp = await httpRequest(port, c.method, target, headers, bodyBuf);
      const bodyText = resp.body.toString('utf8');
      results.push({
        id: c.id,
        status: resp.status,
        headers: resp.headers,
        body_text: bodyText,
        db_calls: w2Fixture.calls.slice(),
        http_calls: state.calls.slice(),
      });
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.writeFileSync(outPath, JSON.stringify(results));
  process.exit(0);
}

function w8RunGroup(bootEnv, cases) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'richer-web-w8-'));
  const jobPath = path.join(tmpDir, 'job.json');
  const outPath = path.join(tmpDir, 'out.json');
  fs.writeFileSync(jobPath, JSON.stringify({ root: ROOT, bootEnv, cases }));
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || tmpDir,
    TMPDIR: tmpDir,
    LANG: 'en_US.UTF-8',
  };
  for (const [k, v] of Object.entries(bootEnv)) {
    if (v !== null && v !== undefined) env[k] = String(v);
  }
  const res = spawnSync(process.execPath, [__filename, '--child-w8-routes', '--job', jobPath, '--out', outPath], {
    cwd: tmpDir,
    env,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    timeout: 180000,
  });
  if (res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`w8 routes child failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const byId = {};
  for (const r of parsed) byId[r.id] = r;
  return byId;
}

function w8ExpectFromChild(result, def) {
  const headers = filterHeaders(result.headers);
  let json;
  let hasJson = false;
  try {
    json = JSON.parse(result.body_text);
    hasJson = true;
  } catch (e) {
    hasJson = false;
  }
  const expect = { status: result.status, headers_subset: headers };
  if (hasJson) expect.json = json;
  else expect.raw_body = result.body_text;
  expect.body_sha256 = sha256(Buffer.from(result.body_text, 'utf8'));
  expect.body_length = Buffer.byteLength(result.body_text, 'utf8');
  const calls = result.db_calls || [];
  const limit = def && def.dbCallsLimit;
  if (typeof limit === 'number' && calls.length > limit) {
    expect.db_calls_prefix = calls.slice(0, limit);
  } else {
    expect.db_calls = calls;
  }
  expect.http_calls = result.http_calls || [];
  return expect;
}

function w8BuildRouteCase(def) {
  const env = Object.assign({ AVE_API_KEY: null }, def.env || {});
  const built = w2BuildCase(Object.assign({}, def, { env }));
  if (def.ave_http) {
    built.caseObj.ave_http = def.ave_http;
    built.child.ave_http = def.ave_http;
  }
  return built;
}

function w8RecordHttpBoot(file, id, description, bootEnv, defs) {
  const built = defs.map((d) => w8BuildRouteCase(d));
  const results = w8RunGroup(bootEnv, built.map((b) => b.child));
  const cases = [];
  for (const b of built) {
    const result = results[b.child.id];
    if (!result) throw new Error(`missing w8 child result for ${b.child.id}`);
    b.caseObj.expect = w8ExpectFromChild(result, b.def);
    cases.push(b.caseObj);
  }
  const content = JSON.stringify({
    schema: 'web-case/v1',
    id,
    slice: 'w8',
    description,
    cases,
  }, null, 2) + '\n';
  return { file, content, count: cases.length };
}

function w8RecordHttp(file, id, description, defs) {
  return w8RecordHttpBoot(file, id, description, Object.assign({}, FAKE_DB_BOOT), defs);
}

// ── AVE client child (direct class calls with stub axios adapter) ───────────
async function runChildW8Client() {
  const jobPath = process.argv[process.argv.indexOf('--job') + 1];
  const outPath = process.argv[process.argv.indexOf('--out') + 1];
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  const state = { fixedMs: FIXED_CLOCK, stubs: [], stubUsed: [], calls: [] };
  w8InstallFixedDate(state);
  w8InstallAxios(state);
  const tokenMod = require(path.join(job.root, 'src/core/ave-api/token-api.js'));
  const { BaseAveAPI, AveTokenAPI } = tokenMod;
  const { AveTxAPI } = require(path.join(job.root, 'src/core/ave-api/tx-api.js'));
  const { AveKlineAPI } = require(path.join(job.root, 'src/core/ave-api/kline-api.js'));
  const { AveWalletAPI } = require(path.join(job.root, 'src/core/ave-api/wallet-api.js'));
  const results = [];
  for (const c of job.cases) {
    state.stubs = w2JsonClone(c.stub ? [c.stub] : []);
    state.stubUsed = state.stubs.map(() => false);
    state.calls = [];
    const cfg = c.config || {};
    const base = cfg.base_url;
    const timeout = cfg.timeout_ms;
    const key = cfg.api_key === undefined ? null : cfg.api_key;
    let inst;
    if (c.class === 'token') inst = new AveTokenAPI(base, timeout, key);
    else if (c.class === 'tx') inst = new AveTxAPI(base, timeout, key);
    else if (c.class === 'kline') inst = new AveKlineAPI(base, timeout, key);
    else if (c.class === 'wallet') inst = new AveWalletAPI(base, timeout, key);
    else inst = new BaseAveAPI(base, timeout, key);
    const out = { id: c.id };
    try {
      const args = w2JsonClone(c.args || []);
      const res = await inst[c.method](...args);
      out.ok = true;
      out.has_result = res !== undefined;
      out.result = res === undefined ? null : res;
    } catch (e) {
      out.ok = false;
      out.error = {
        name: e && e.name ? String(e.name) : 'Error',
        message: e && e.message !== undefined ? String(e.message) : String(e),
      };
      if (e && Object.prototype.hasOwnProperty.call(e, 'code') && e.code !== undefined) {
        out.error.code = e.code;
      }
    }
    out.http_calls = state.calls.slice();
    results.push(out);
  }
  fs.writeFileSync(outPath, JSON.stringify(results));
  process.exit(0);
}

function w8RunClientCases(cases) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'richer-web-w8c-'));
  const jobPath = path.join(tmpDir, 'job.json');
  const outPath = path.join(tmpDir, 'out.json');
  fs.writeFileSync(jobPath, JSON.stringify({ root: ROOT, cases }));
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || tmpDir,
    TMPDIR: tmpDir,
    LANG: 'en_US.UTF-8',
  };
  const res = spawnSync(process.execPath, [__filename, '--child-w8-client', '--job', jobPath, '--out', outPath], {
    cwd: tmpDir,
    env,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    timeout: 180000,
  });
  if (res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`w8 client child failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const byId = {};
  for (const r of parsed) byId[r.id] = r;
  return byId;
}

function w8RecordClientFile(file, id, description, defs) {
  const results = w8RunClientCases(defs.map((d) => Object.assign({}, d, { stub: d.stub || null })));
  const cases = [];
  for (const def of defs) {
    const r = results[def.id];
    if (!r) throw new Error(`missing w8 client result ${def.id}`);
    if ((r.http_calls || []).length > 1) {
      throw new Error(`w8 client case ${def.id} made ${r.http_calls.length} requests (expected <=1)`);
    }
    const caseObj = {
      id: def.id,
      class: def.class,
      method: def.method,
      config: def.config,
      args: def.args || [],
      stub: def.stub || null,
      expect_request: r.http_calls.length ? r.http_calls[0] : null,
    };
    if (r.ok) {
      caseObj.expect_result = r.result;
      if (r.has_result === false) caseObj.expect_result_undefined = true;
    } else {
      caseObj.expect_throw = r.error;
      if (def.jsOnly) caseObj.expect_throw.js_only = true;
    }
    cases.push(caseObj);
  }
  const content = JSON.stringify({
    schema: 'ave-client-cases/v1',
    id,
    slice: 'w8',
    description,
    cases,
  }, null, 2) + '\n';
  return { file, content, count: cases.length };
}

// ── W8 service child (WalletAnalysisDataService direct scenarios) ───────────
async function runChildW8Service() {
  const jobPath = process.argv[process.argv.indexOf('--job') + 1];
  const outPath = process.argv[process.argv.indexOf('--out') + 1];
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  w8ClearAndSetEnv(job.bootEnv || {});
  const state = { fixedMs: FIXED_CLOCK, stubs: [], stubUsed: [], calls: [] };
  w8InstallFixedDate(state);
  w8InstallAxios(state);
  const dbManagerMod = require(path.join(job.root, 'src/services/dbManager.js'));
  dbManagerMod.dbManager.getClient = () => w2FakeClient;
  const { WalletAnalysisDataService } = require(path.join(job.root, 'src/web/services/WalletAnalysisDataService.js'));
  const snap = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  const results = [];
  for (const c of job.cases) {
    state.fixedMs = c.clock_ms !== undefined && c.clock_ms !== null ? c.clock_ms : FIXED_CLOCK;
    state.stubs = w2JsonClone(c.stubs || []);
    state.stubUsed = state.stubs.map(() => false);
    state.calls = [];
    w8ClearAndSetEnv(c.env || {});
    w8ResetFixture(c);
    const svc = new WalletAnalysisDataService();
    svc.activeTasks.clear && svc.activeTasks.clear();
    const delays = [];
    svc._delay = (ms) => {
      delays.push(ms);
      state.fixedMs += ms;
      return Promise.resolve();
    };
    const out = { id: c.id };
    const input = c.input || {};
    let gpProgress = null;
    try {
      if (c.kind === 'label') {
        const merged = Object.assign({}, W8_ALGORITHM_CONFIG, input.config === undefined ? {} : input.config);
        out.ok = true;
        out.result = snap(svc._calculateLabel(input.categories, merged));
      } else if (c.kind === 'sync') {
        const args = Object.prototype.hasOwnProperty.call(input, 'mode') ? [input.mode] : [];
        const res = await svc.syncToWallets(...args);
        out.ok = true;
        out.result = snap(res);
      } else if (c.kind === 'annotated') {
        const expId = Object.prototype.hasOwnProperty.call(input, 'experimentId') ? input.experimentId : null;
        const res = await svc.getAnnotatedTokens(expId);
        out.ok = true;
        out.result = snap(res);
      } else if (c.kind === 'experiments') {
        const res = await svc.getAvailableExperiments();
        out.ok = true;
        out.result = snap(res);
      } else if (c.kind === 'profiles') {
        const res = await svc.getProfiles(input.filters || {});
        out.ok = true;
        out.result = snap(res);
      } else if (c.kind === 'get_profile') {
        const res = Object.prototype.hasOwnProperty.call(input, 'blockchain')
          ? await svc.getProfile(input.wallet, input.blockchain)
          : await svc.getProfile(input.wallet);
        out.ok = true;
        out.result = snap(res);
      } else if (c.kind === 'stats') {
        const res = await svc.getStats();
        out.ok = true;
        out.result = snap(res);
      } else if (c.kind === 'early_traders') {
        const chain = Object.prototype.hasOwnProperty.call(input, 'chain') ? input.chain : undefined;
        const set = chain === undefined
          ? await svc.getEarlyTraders(input.token_address)
          : await svc.getEarlyTraders(input.token_address, chain);
        out.ok = true;
        out.result = Array.from(set);
      } else if (c.kind === 'generate_profiles') {
        gpProgress = [];
        const res = await svc.generateProfiles(input.taskId, (p) => {
          gpProgress.push(snap(p));
        });
        out.ok = true;
        out.result = snap(res);
        out.progress = gpProgress;
        out.final_task = snap(svc.getTaskStatus(input.taskId));
      } else {
        throw new Error(`unknown w8 service kind ${c.kind}`);
      }
    } catch (e) {
      out.ok = false;
      out.error = e && e.message !== undefined ? String(e.message) : String(e);
      if (c.kind === 'generate_profiles') {
        out.progress = gpProgress || [];
        out.final_task = snap(svc.getTaskStatus(input.taskId));
      }
    }
    if (c.kind === 'generate_profiles' && !out.progress) out.progress = [];
    out.db_calls = w2Fixture.calls.slice();
    out.http_calls = state.calls.slice();
    if (c.kind === 'annotated' || c.kind === 'generate_profiles' || c.kind === 'experiments') {
      out.delays = delays.slice();
    }
    if (c.kind === 'sync') out.final_state = w2JsonClone(w2Fixture.data);
    results.push(out);
  }
  fs.writeFileSync(outPath, JSON.stringify(results));
  process.exit(0);
}

function w8RunServiceCases(cases) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'richer-web-w8s-'));
  const jobPath = path.join(tmpDir, 'job.json');
  const outPath = path.join(tmpDir, 'out.json');
  fs.writeFileSync(jobPath, JSON.stringify({ root: ROOT, bootEnv: FAKE_DB_BOOT, cases }));
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || tmpDir,
    TMPDIR: tmpDir,
    LANG: 'en_US.UTF-8',
  };
  for (const [k, v] of Object.entries(FAKE_DB_BOOT)) env[k] = String(v);
  const res = spawnSync(process.execPath, [__filename, '--child-w8-service', '--job', jobPath, '--out', outPath], {
    cwd: tmpDir,
    env,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    timeout: 180000,
  });
  if (res.status !== 0) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`w8 service child failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  fs.rmSync(tmpDir, { recursive: true, force: true });
  const byId = {};
  for (const r of parsed) byId[r.id] = r;
  return byId;
}

function w8RecordServiceFile(defs) {
  const results = w8RunServiceCases(defs.map((d) => ({
    id: d.id,
    kind: d.kind,
    input: d.input || {},
    clock_ms: d.clock_ms !== undefined ? d.clock_ms : FIXED_CLOCK,
    env: d.env || { AVE_API_KEY: null },
    fake_db: { state: d.state || {}, errors: d.errors || {}, responses: d.responses || {} },
    stubs: d.stubs || [],
  })));
  const cases = [];
  for (const d of defs) {
    const r = results[d.id];
    if (!r) throw new Error(`missing w8 service result ${d.id}`);
    const caseObj = {
      id: d.id,
      kind: d.kind,
      input: d.input || {},
      clock_ms: d.clock_ms !== undefined ? d.clock_ms : FIXED_CLOCK,
      env: d.env || { AVE_API_KEY: null },
      fake_db: { state: d.state || {}, errors: d.errors || {}, responses: d.responses || {} },
      stubs: d.stubs || [],
    };
    const expect = { ok: r.ok };
    if (r.ok) expect.result = r.result;
    else expect.error = r.error;
    if (r.db_calls !== undefined) expect.db_calls = r.db_calls;
    if (r.http_calls !== undefined) expect.http_calls = r.http_calls;
    if (r.delays !== undefined) expect.delays = r.delays;
    if (r.final_state !== undefined) expect.final_state = r.final_state;
    if (r.progress !== undefined) expect.progress = r.progress;
    if (r.final_task !== undefined) expect.final_task = r.final_task;
    caseObj.expect = expect;
    cases.push(caseObj);
  }
  const content = JSON.stringify({
    schema: 'w8-service/v1',
    id: 'w8-wallet-analysis-service',
    slice: 'w8',
    description: 'WalletAnalysisDataService direct scenarios (labels/sync/annotated/early_traders/generate_profiles; fake DB + fake AVE + recorded delays)',
    cases,
  }, null, 2) + '\n';
  return { file: 'wallet_analysis_service.json', content, count: cases.length };
}

// ── Shared W8 fixture data ─────────────────────────────────────────────────
const W8_EXP1 = 'exp-w8-11111111';
const W8_EXP2 = 'exp-w8-22222222';
const W8_TOKA = '0x' + 'a'.repeat(40);
const W8_TOKB = '0x' + 'b'.repeat(40);
const W8_TOKC = '0x' + 'c'.repeat(40);
const W8_WA = '0x' + '11'.repeat(20);
const W8_WB = '0x' + '22'.repeat(20);
const W8_WC = '0x' + '33'.repeat(20);
const W8_AVE_KEY = 'w8-ave-key';

function w8Exp(over = {}) {
  return Object.assign({
    id: W8_EXP1,
    experiment_name: 'Exp W8 One',
    created_at: '2026-12-20T00:00:00.000Z',
    blockchain: 'bsc',
    status: 'completed',
  }, over);
}
function w8ExpTok(over = {}) {
  return Object.assign({
    experiment_id: W8_EXP1,
    token_address: W8_TOKA,
    token_symbol: 'AAA',
    blockchain: 'bsc',
    human_judges: { category: 'fake_pump', note: 'judged' },
  }, over);
}
function w8Profile(over = {}) {
  return Object.assign({
    id: 'p1',
    wallet_address: W8_WA,
    blockchain: 'bsc',
    total_participations: 4,
    early_trade_count: 4,
    categories: { fake_pump: 3, no_user: 1 },
    dominant_category: 'fake_pump',
    label: 'pump_group',
    label_confidence: 0.75,
    label_reason: '混合型重度流水盘 (3次, 75.0%)',
    synced: false,
    updated_at: '2026-12-20T01:00:00.000Z',
  }, over);
}
function w8Wallet(over = {}) {
  return Object.assign({
    id: 'w1',
    address: W8_WA,
    chain: 'bsc',
    name: 'pump_group钱包',
    category: 'pump_group',
  }, over);
}
function w8Resp(body, status = 200) {
  return {
    kind: 'response',
    status,
    body_text: typeof body === 'string' ? body : JSON.stringify(body),
  };
}
function w8TimeoutStub() { return { kind: 'timeout' }; }
function w8Transport(code, message) { return { kind: 'transport_error', code: code === undefined ? null : code, message }; }
function w8ConfigErr(message) { return { kind: 'config_error', message }; }

const W8_EMPTY_STUBS = { stubs: [] };

// ── wallet_analysis.json (HTTP routes) ─────────────────────────────────────
function buildW8WalletAnalysisCases() {
  const cases = [];
  const add = (def) => cases.push(def);

  // token-count
  add({ id: 'w8-wa-token-count-empty', method: 'GET', path: '/api/wallet-analysis/token-count', state: {} });
  add({
    id: 'w8-wa-token-count-dedup',
    method: 'GET',
    path: '/api/wallet-analysis/token-count',
    state: {
      experiments: [
        w8Exp({ created_at: '2026-12-21T00:00:00.000Z' }),
        w8Exp({ id: W8_EXP2, experiment_name: 'Exp W8 Two', created_at: '2026-12-20T00:00:00.000Z' }),
      ],
      experiment_tokens: [
        w8ExpTok({ token_address: W8_TOKA }),
        w8ExpTok({ token_address: W8_TOKA, human_judges: { category: 'low_quality' } }),
        w8ExpTok({ token_address: W8_TOKA, blockchain: null }),
        w8ExpTok({ token_address: W8_TOKB, human_judges: { category: '' } }),
        w8ExpTok({ token_address: W8_TOKB, human_judges: null }),
        w8ExpTok({ token_address: W8_TOKC, token_symbol: null, human_judges: { category: 'no_user' } }),
        w8ExpTok({ token_address: W8_TOKB, blockchain: 'polygon', human_judges: { category: 'high_quality' } }),
        w8ExpTok({ experiment_id: W8_EXP2, token_address: W8_TOKA, human_judges: { category: 'mid_quality' } }),
        w8ExpTok({ experiment_id: W8_EXP2, token_address: W8_TOKC, human_judges: { category: 'low_quality' } }),
        w8ExpTok({ experiment_id: W8_EXP2, token_address: W8_TOKB, blockchain: 'polygon', human_judges: { category: 'mid_quality' } }),
      ],
    },
  });
  add({
    id: 'w8-wa-token-count-experiments-error',
    method: 'GET',
    path: '/api/wallet-analysis/token-count',
    state: { experiments: [w8Exp()] },
    errors: { 'experiments.select': { message: 'experiments boom' } },
  });
  add({
    id: 'w8-wa-token-count-tokens-error-swallowed',
    method: 'GET',
    path: '/api/wallet-analysis/token-count',
    state: { experiments: [w8Exp()], experiment_tokens: [w8ExpTok()] },
    errors: { 'experiment_tokens.select': { message: 'tokens boom' } },
  });
  add({
    id: 'w8-wa-token-count-tokens-57014-partial',
    method: 'GET',
    path: '/api/wallet-analysis/token-count',
    state: { experiments: [w8Exp()] },
    responses: {
      'experiment_tokens.select': {
        synthetic: {
          page_sizes: [100],
          row: w8ExpTok(),
          count: 100,
        },
      },
    },
    errors: { 'experiment_tokens.select': [null, { code: '57014', message: 'statement timeout' }] },
  });

  // experiments
  add({
    id: 'w8-wa-experiments-ok',
    method: 'GET',
    path: '/api/wallet-analysis/experiments',
    state: {
      experiments: [
        w8Exp({ created_at: '2026-12-21T00:00:00.000Z' }),
        w8Exp({ id: W8_EXP2, experiment_name: 'Exp W8 Two', created_at: '2026-12-20T00:00:00.000Z' }),
      ],
      experiment_tokens: [
        w8ExpTok(),
        w8ExpTok({ token_address: W8_TOKB }),
        w8ExpTok({ experiment_id: W8_EXP2, token_address: W8_TOKC }),
      ],
    },
    errors: { 'experiment_tokens.count_head': [null, { message: 'count boom' }] },
  });
  add({
    id: 'w8-wa-experiments-empty',
    method: 'GET',
    path: '/api/wallet-analysis/experiments',
    state: {},
  });
  add({
    id: 'w8-wa-experiments-db-error',
    method: 'GET',
    path: '/api/wallet-analysis/experiments',
    state: {},
    errors: { 'experiments.select': { message: 'exp list boom' } },
  });

  // generate-profiles (async response only; service fixture covers lifecycle)
  add({
    id: 'w8-wa-generate-profiles-empty',
    method: 'POST',
    path: '/api/wallet-analysis/generate-profiles',
    state: { experiments: [] },
    dbCallsLimit: 0,
  });
  add({
    id: 'w8-wa-generate-profiles-no-body',
    method: 'POST',
    path: '/api/wallet-analysis/generate-profiles',
    state: {},
    headers: { 'Content-Type': 'application/json' },
    body: 'null',
  });

  // status
  const statusProfiles = [
    w8Profile({ wallet_address: W8_WA, label: 'pump_group', dominant_category: 'fake_pump', updated_at: '2026-12-20T01:00:00.000Z' }),
    w8Profile({ id: 'p2', wallet_address: W8_WB, label: 'good_holder', dominant_category: 'no_user', updated_at: '2026-12-20T03:00:00.000Z' }),
  ];
  add({
    id: 'w8-wa-status-unknown',
    method: 'GET',
    path: '/api/wallet-analysis/generate-profiles/unknown-task/status',
    state: { wallet_profiles: statusProfiles },
  });
  add({
    id: 'w8-wa-status-unknown-empty',
    method: 'GET',
    path: '/api/wallet-analysis/generate-profiles/no-such-task/status',
    state: {},
  });
  add({
    id: 'w8-wa-status-unknown-stats-error',
    method: 'GET',
    path: '/api/wallet-analysis/generate-profiles/unknown-task/status',
    state: { wallet_profiles: statusProfiles },
    errors: { 'wallet_profiles.select': { message: 'stats boom' } },
  });

  // generate-labels
  const labelRows = [
    w8Profile({ id: 'l1', wallet_address: W8_WA, categories: {} }),
    w8Profile({ id: 'l2', wallet_address: W8_WB, categories: { fake_pump: 1, no_user: 3 } }),
    w8Profile({ id: 'l3', wallet_address: W8_WC, categories: { fake_pump: 5, no_user: 1 } }),
    w8Profile({ id: 'l4', wallet_address: '0x' + '44'.repeat(20), categories: { fake_pump: 3, no_user: 1, low_quality: 1 } }),
    w8Profile({ id: 'l5', wallet_address: '0x' + '55'.repeat(20), categories: { fake_pump: 2, no_user: 2, mid_quality: 1 } }),
  ];
  add({
    id: 'w8-wa-labels-default',
    method: 'POST',
    path: '/api/wallet-analysis/generate-labels',
    body: {},
    state: { wallet_profiles: labelRows },
  });
  add({
    id: 'w8-wa-labels-override',
    method: 'POST',
    path: '/api/wallet-analysis/generate-labels',
    body: { algorithmConfig: { minFakePumpCount: 2 } },
    state: { wallet_profiles: [w8Profile({ id: 'l1', wallet_address: W8_WA, categories: { fake_pump: 2, no_user: 3 } })] },
  });
  add({
    id: 'w8-wa-labels-empty',
    method: 'POST',
    path: '/api/wallet-analysis/generate-labels',
    body: { algorithmConfig: { pureFakePumpThreshold: 0.9 } },
    state: {},
  });
  add({
    id: 'w8-wa-labels-update-error-ignored',
    method: 'POST',
    path: '/api/wallet-analysis/generate-labels',
    body: { algorithmConfig: null },
    state: { wallet_profiles: [labelRows[0]] },
    errors: { 'wallet_profiles.update': { message: 'upd boom' } },
  });
  add({
    id: 'w8-wa-labels-null-categories',
    method: 'POST',
    path: '/api/wallet-analysis/generate-labels',
    body: {},
    state: { wallet_profiles: [w8Profile({ categories: null })] },
  });
  add({
    id: 'w8-wa-labels-no-body',
    method: 'POST',
    path: '/api/wallet-analysis/generate-labels',
    state: {},
  });
  add({
    id: 'w8-wa-labels-select-error',
    method: 'POST',
    path: '/api/wallet-analysis/generate-labels',
    body: {},
    state: {},
    errors: { 'wallet_profiles.select': { message: 'select boom' } },
  });
  add({
    id: 'w8-wa-labels-array-body',
    method: 'POST',
    path: '/api/wallet-analysis/generate-labels',
    body: [],
    state: { wallet_profiles: [labelRows[1]] },
  });

  // W8-N1: falsy algorithmConfig overrides must win over defaults.
  const lblFalsyState = {
    state: { wallet_profiles: [w8Profile({ id: 'lf1', wallet_address: W8_WA, categories: { fake_pump: 1, no_user: 1 } })] },
  };
  for (const [tag, ac] of [
    ['pure-zero', { pureFakePumpThreshold: 0 }],
    ['pure-null', { pureFakePumpThreshold: null }],
    ['pure-false', { pureFakePumpThreshold: false }],
    ['pure-empty', { pureFakePumpThreshold: '' }],
    ['min-zero', { minFakePumpCount: 0 }],
    ['min-null', { minFakePumpCount: null }],
  ]) {
    add({
      id: `w8-wa-labels-falsy-${tag}`,
      method: 'POST',
      path: '/api/wallet-analysis/generate-labels',
      body: { algorithmConfig: ac },
      state: lblFalsyState.state,
    });
  }
  const lblFalsy2State = {
    state: { wallet_profiles: [w8Profile({ id: 'lf2', wallet_address: W8_WA, categories: { fake_pump: 2, no_user: 4 } })] },
  };
  for (const [tag, ac] of [
    ['mixed-threshold-false', { minFakePumpCount: 1, mixedFakePumpThreshold: false }],
    ['mixed-threshold-zero', { minFakePumpCount: 1, mixedFakePumpThreshold: 0 }],
    ['mixed-threshold-null', { minFakePumpCount: 1, mixedFakePumpThreshold: null }],
    ['mixed-threshold-empty', { minFakePumpCount: 1, mixedFakePumpThreshold: '' }],
  ]) {
    add({
      id: `w8-wa-labels-falsy-${tag}`,
      method: 'POST',
      path: '/api/wallet-analysis/generate-labels',
      body: { algorithmConfig: ac },
      state: lblFalsy2State.state,
    });
  }

  // sync-to-wallets
  const syncProfiles = [
    w8Profile({ wallet_address: W8_WA, label: 'pump_group' }),
    w8Profile({ id: 'p2', wallet_address: W8_WB, label: 'good_holder' }),
  ];
  add({
    id: 'w8-wa-sync-upsert-default',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    body: {},
    state: { wallet_profiles: syncProfiles, wallets: [w8Wallet({ id: 'w1', address: W8_WA })] },
  });
  add({
    id: 'w8-wa-sync-insert',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    body: { mode: 'insert' },
    state: { wallet_profiles: syncProfiles, wallets: [w8Wallet({ id: 'w1', address: W8_WA })] },
  });
  add({
    id: 'w8-wa-sync-insert-error',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    body: { mode: 'insert' },
    state: { wallet_profiles: [syncProfiles[1]], wallets: [] },
    errors: { 'wallets.insert': { message: 'ins boom' } },
  });
  add({
    id: 'w8-wa-sync-update-error-sequence',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    body: { mode: 'update' },
    state: { wallet_profiles: syncProfiles, wallets: [] },
    errors: { 'wallets.update': [null, { message: 'upd boom' }] },
  });
  add({
    id: 'w8-wa-sync-unknown-mode-upsert',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    body: { mode: 'weird' },
    state: { wallet_profiles: [syncProfiles[1]], wallets: [] },
  });
  add({
    id: 'w8-wa-sync-upsert-insert-error-counts',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    body: { mode: 'upsert' },
    state: { wallet_profiles: [syncProfiles[1]], wallets: [] },
    errors: { 'wallets.insert': { message: 'ins boom' } },
  });
  add({
    id: 'w8-wa-sync-upsert-update-error-counts',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    body: { mode: 'upsert' },
    state: { wallet_profiles: [syncProfiles[0]], wallets: [w8Wallet()] },
    errors: { 'wallets.update': { message: 'upd boom' } },
  });
  add({
    id: 'w8-wa-sync-no-body',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    state: {},
  });
  add({
    id: 'w8-wa-sync-select-error',
    method: 'POST',
    path: '/api/wallet-analysis/sync-to-wallets',
    body: { mode: 'upsert' },
    state: {},
    errors: { 'wallet_profiles.select': { message: 'sync sel boom' } },
  });

  // profiles list
  const listRows = [
    w8Profile({ id: 'p1', wallet_address: W8_WA, total_participations: 5, label: 'pump_group', dominant_category: 'fake_pump' }),
    w8Profile({ id: 'p2', wallet_address: W8_WB, total_participations: 10, label: 'good_holder', dominant_category: 'no_user' }),
    w8Profile({ id: 'p3', wallet_address: W8_WC, total_participations: 2, label: 'pump_group', dominant_category: 'low_quality' }),
  ];
  add({
    id: 'w8-wa-profiles-default',
    method: 'GET',
    path: '/api/wallet-analysis/profiles',
    state: { wallet_profiles: listRows },
  });
  add({
    id: 'w8-wa-profiles-filter-pagination',
    method: 'GET',
    path: '/api/wallet-analysis/profiles',
    query: { label: 'pump_group', dominant_category: 'fake_pump', search: '0xAB', page: '2', limit: '3' },
    state: {
      wallet_profiles: [
        w8Profile({ id: 'p1', wallet_address: '0xAB' + '01'.repeat(19), total_participations: 9, label: 'pump_group', dominant_category: 'fake_pump' }),
        w8Profile({ id: 'p2', wallet_address: '0xab' + '02'.repeat(19), total_participations: 7, label: 'pump_group', dominant_category: 'fake_pump' }),
        w8Profile({ id: 'p3', wallet_address: '0xab' + '03'.repeat(19), total_participations: 6, label: 'pump_group', dominant_category: 'fake_pump' }),
        w8Profile({ id: 'p4', wallet_address: '0xab' + '04'.repeat(19), total_participations: 5, label: 'pump_group', dominant_category: 'fake_pump' }),
        w8Profile({ id: 'p5', wallet_address: '0xab' + '05'.repeat(19), total_participations: 4, label: 'pump_group', dominant_category: 'fake_pump' }),
        w8Profile({ id: 'p6', wallet_address: '0xcd' + '06'.repeat(19), total_participations: 8, label: 'pump_group', dominant_category: 'fake_pump' }),
      ],
    },
  });
  add({
    id: 'w8-wa-profiles-invalid-page-limit-defaults',
    method: 'GET',
    path: '/api/wallet-analysis/profiles',
    query: { page: 'abc', limit: '0', label: '', search: '' },
    state: { wallet_profiles: listRows },
  });
  add({
    id: 'w8-wa-profiles-negative-limit',
    method: 'GET',
    path: '/api/wallet-analysis/profiles',
    query: { page: '1', limit: '-1' },
    state: { wallet_profiles: listRows },
  });
  add({
    id: 'w8-wa-profiles-count-error-continues',
    method: 'GET',
    path: '/api/wallet-analysis/profiles',
    state: { wallet_profiles: listRows },
    errors: { 'wallet_profiles.count_head': { message: 'count boom' } },
  });
  add({
    id: 'w8-wa-profiles-data-error',
    method: 'GET',
    path: '/api/wallet-analysis/profiles',
    state: { wallet_profiles: listRows },
    errors: { 'wallet_profiles.select': { message: 'data boom' } },
  });
  add({
    id: 'w8-wa-profiles-repeated-query',
    method: 'GET',
    path: '/api/wallet-analysis/profiles',
    query: { label: ['pump_group', 'good_holder'], page: ['2', '9'], limit: ['7', '8'] },
    state: { wallet_profiles: listRows },
  });

  // profile detail
  add({
    id: 'w8-wa-profile-found-default-chain',
    method: 'GET',
    path: `/api/wallet-analysis/profiles/${W8_WA}`,
    state: { wallet_profiles: [w8Profile({ wallet_address: W8_WA })] },
  });
  add({
    id: 'w8-wa-profile-found-query-chain',
    method: 'GET',
    path: `/api/wallet-analysis/profiles/${W8_WA}`,
    query: { blockchain: 'eth' },
    state: {
      wallet_profiles: [
        w8Profile({ wallet_address: W8_WA, blockchain: 'bsc' }),
        w8Profile({ id: 'p2', wallet_address: W8_WA, blockchain: 'eth' }),
      ],
    },
  });
  add({
    id: 'w8-wa-profile-empty-chain-defaults-bsc',
    method: 'GET',
    path: `/api/wallet-analysis/profiles/${W8_WA}`,
    query: { blockchain: '' },
    state: { wallet_profiles: [w8Profile({ wallet_address: W8_WA })] },
  });
  add({
    id: 'w8-wa-profile-not-found',
    method: 'GET',
    path: `/api/wallet-analysis/profiles/${W8_WC}`,
    state: { wallet_profiles: [w8Profile({ wallet_address: W8_WA })] },
  });
  add({
    id: 'w8-wa-profile-db-error-404',
    method: 'GET',
    path: `/api/wallet-analysis/profiles/${W8_WA}`,
    state: {},
    errors: { 'wallet_profiles.select': { message: 'profile boom' } },
  });
  add({
    id: 'w8-wa-profile-encoded-address',
    method: 'GET',
    path: '/api/wallet-analysis/profiles/0xAB%2FCD',
    state: { wallet_profiles: [w8Profile({ wallet_address: '0xAB/CD' })] },
  });
  add({
    id: 'w8-wa-profile-malformed-percent',
    method: 'GET',
    path: '/api/wallet-analysis/profiles/0x%ZZ',
    state: {},
  });

  // stats
  add({
    id: 'w8-wa-stats-ok',
    method: 'GET',
    path: '/api/wallet-analysis/stats',
    state: {
      wallet_profiles: [
        w8Profile({ wallet_address: W8_WA, label: 'pump_group', dominant_category: 'fake_pump', updated_at: '2026-12-20T01:00:00.000Z' }),
        w8Profile({ id: 'p2', wallet_address: W8_WB, label: 'pump_group', dominant_category: 'fake_pump', updated_at: '2026-12-20T03:00:00.000Z' }),
        w8Profile({ id: 'p3', wallet_address: W8_WC, label: null, dominant_category: null, updated_at: null }),
        w8Profile({ id: 'p4', wallet_address: '0x' + '44'.repeat(20), label: 'good_holder', dominant_category: '', updated_at: '2026-12-20T02:00:00.000Z' }),
      ],
    },
  });
  add({
    id: 'w8-wa-stats-empty',
    method: 'GET',
    path: '/api/wallet-analysis/stats',
    state: {},
  });
  add({
    id: 'w8-wa-stats-count-error-ignored',
    method: 'GET',
    path: '/api/wallet-analysis/stats',
    state: { wallet_profiles: [listRows[0]] },
    errors: { 'wallet_profiles.count_head': { message: 'count boom' } },
  });
  add({
    id: 'w8-wa-stats-select-error',
    method: 'GET',
    path: '/api/wallet-analysis/stats',
    state: { wallet_profiles: [listRows[0]] },
    errors: { 'wallet_profiles.select': { message: 'stats sel boom' } },
  });
  add({
    id: 'w8-wa-stats-last-update-error-ignored',
    method: 'GET',
    path: '/api/wallet-analysis/stats',
    state: {},
    errors: { 'wallet_profiles.select': [null, { message: 'last boom' }] },
  });
  add({
    id: 'w8-wa-stats-pagination-synthetic',
    method: 'GET',
    path: '/api/wallet-analysis/stats',
    state: {},
    responses: {
      'wallet_profiles.count_head': { rows: [], count: 1001 },
      'wallet_profiles.select': {
        synthetic: {
          page_sizes: [1000, 1],
          row: { label: 'pump_group', dominant_category: 'fake_pump', updated_at: '2026-12-20T05:00:00.000Z' },
        },
      },
    },
  });

  return cases;
}

function buildW8AuthCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  // W8 auth matrix under API_TOKEN=T (boot-time middleware)
  add({
    id: 'w8-wa-auth-unauth-route',
    method: 'GET',
    path: '/api/wallet-analysis/token-count',
    env: { API_TOKEN: 'T' },
    state: {},
  });
  add({
    id: 'w8-wa-auth-unauth-page',
    method: 'GET',
    path: '/wallet-analysis',
    env: { API_TOKEN: 'T' },
    state: {},
  });
  add({
    id: 'w8-wa-auth-query-token-ok',
    method: 'GET',
    path: '/api/wallet-analysis/stats',
    query: { token: 'T' },
    env: { API_TOKEN: 'T' },
    state: {},
  });
  add({
    id: 'w8-ave-auth-unauth-route',
    method: 'GET',
    path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new' },
    env: { API_TOKEN: 'T', AVE_API_KEY: 'w8-env-key' },
    state: {},
  });
  add({
    id: 'w8-ave-auth-query-token-ok',
    method: 'GET',
    path: '/api/platform/tokens',
    query: { token: 'T', tag: 'fourmeme_in_new' },
    env: { API_TOKEN: 'T', AVE_API_KEY: 'w8-env-key' },
    state: {},
    ave_http: { stubs: [w8Resp({ data: [] })] },
  });
  add({
    id: 'w8-ave-auth-cookie-ok',
    method: 'GET',
    path: '/api/ave-token/contract-risk',
    headers: { Cookie: 'api_token=T' },
    body: { tokenId: 'x' },
    env: { API_TOKEN: 'T' },
    state: {},
    ave_http: { stubs: [w8Resp({ data: {} })] },
  });
  return cases;
}

// ── ave_routes.json (AVE proxy HTTP routes) ────────────────────────────────
function buildW8AveRouteCases() {
  const cases = [];
  const add = (def) => cases.push(def);
  const ENV = { AVE_API_KEY: 'w8-env-key' };
  const CREDS = { apiKey: 'body-key', baseURL: 'https://custom.ave.test' };
  const swapTx = {
    tx_hash: '0xh1', tx_time: 1700000010, chain: 'bsc', pair_address: '0xpair',
    sender_address: '0xSender', to_address: '0xRouter', from_token_address: '0xT',
    to_token_address: '0xWBNB', from_token_symbol: 'T', to_token_symbol: 'WBNB',
    from_token_amount: '100.5', to_token_amount: '0.2', amount_usd: '12.5',
    block_number: '123', amm: 'pcs', wallet_address: '0xS', pair_liquidity_usd: '999.9',
    from_token_price_usd: '0.1', to_token_price_usd: '600', from_token_reserve: '1000',
    to_token_reserve: '2',
  };
  const swapTxWeird = {
    tx_hash: null, tx_time: '', chain: 0, pair_address: '', sender_address: null,
    amount_usd: 'abc', block_number: '--', from_token_amount: null, to_token_amount: '0',
    from_token_price_usd: true, to_token_price_usd: undefined,
  };
  const liqTx = {
    transaction: '0xh', tx_time: 0, time: 1700000005, chain: 'bsc', pair_id: '',
    pair: '0xpair', type: '', wallet_address: '', from_address: '0xFrom',
    amount0: 0, token0_amount: '12.5', amount1: '3', amount_usd: 0, usd_value: '7.5',
    block_number: '55', amm: 'pcs', sender: '0xS',
  };
  const addrTx = {
    tx_id: '0xat', time: '1700000000', chain: 'bsc', from_address: '0xF',
    to_address: '0xT', token_address: '0xTok', token_symbol: 'T', amount: '12.5',
    usd_value: '3.2', block_number: '99', type: '', gas_used: '21000', gas_price: '3',
  };
  const platformToken = {
    token: '0xaa', chain: 'bsc', name: 'Alpha', symbol: 'AAA', decimal: '18',
    holders: '5', total: '1000', launch_price: '0.001', current_price_usd: '0.002',
    market_cap: '20000', created_at: '1700000000', launch_at: '1700000001',
    main_pair: '0xaa_fo', issue_platform: 'fourmeme', twitter: '@alpha', website: 'https://a.test',
  };
  const detailToken = {
    total: '1000', launch_price: '0.001', current_price_eth: '0.0000001',
    current_price_usd: '0.002', price_change_1d: '1.5', price_change_24h: '-2',
    lock_amount: '10', burn_amount: '5', other_amount: '1', tx_amount_24h: '30',
    tx_volume_u_24h: '500', locked_percent: '50', market_cap: '20000', fdv: '30000',
    tvl: '4000', main_pair_tvl: '3500', token: '0xaa-bsc', chain: 'bsc',
    decimal: '18', name: 'Alpha', symbol: 'AAA', holders: '123', appendix: '',
    risk_level: '2', logo_url: 'https://logo', risk_info: '', risk_score: '1.2',
    launch_at: '1700000000', created_at: '1699999999', tx_count_24h: '7',
    lock_platform: 'x', is_mintable: 'false', updated_at: '1700001000', main_pair: '0xpair_fo',
  };
  const detailPair = {
    reserve0: '100', reserve1: '2', token0_price_eth: '0.1', token0_price_usd: '1',
    token1_price_eth: '0.2', token1_price_usd: '2', price_change: '1', price_change_24h: '2',
    price_change_1h: '3', volume_u: '50', low_u: '0.5', high_u: '2', fee: '0.3',
    total_supply: '1000000', tx_amount: '20', pair: '0xpair_fo', chain: 'bsc', amm: 'pcs',
    token0_address: '0xaa', token0_symbol: 'AAA', token0_decimal: '18',
    token1_address: '0xwbnb', token1_symbol: 'WBNB', token1_decimal: '18',
    target_token: '0xaa', price_change_1d: '1.5', created_at: '1700000000',
    tx_count: '9', updated_at: '1700001000', market_cap: '20000', fdv: '30000', is_fake: false,
  };
  const holderFull = {
    holder: '0xH', remark: 'whale', balance_ratio: '5%', balance_usd: '1000',
    main_coin_balance: '0.5', avg_purchase_price: '0.001', avg_sale_price: '0.002',
    realized_profit: '10', unrealized_profit: '20', total_profit: '30',
    realized_profit_ratio: '1', unrealized_profit_ratio: '2', total_profit_ratio: '3',
    transfer_in: '5', transfer_out: '2', max_single_purchase_usd: '300',
    max_single_sold_usd: '200', max_txn_usd: '500', total_transfer_in: '6',
    total_transfer_out: '3', total_transfer_in_usd: '600', last_txn_time: '1700000100',
    age: '30d', first_purchase_time: '1700000000', token_first_transfer_in_from: '0xY',
    token_first_transfer_in_time: '1700000001', sol_first_transfer_in_from: '',
    sol_first_transfer_in_time: null, address: '0xH', addr_alias: 'h',
    amount_cur: '1000', cost_cur: '1', sell_amount_cur: '10', sell_volume_cur: '20',
    buy_amount_cur: '100', buy_volume_cur: '200', buy_tx_count_cur: '3',
    sell_tx_count_cur: '1', trade_first_at: 1700000000, trade_last_at: 1700000100,
  };
  const riskFull = {
    ai_report: { score: 1, tags: ['a'] }, analysis_big_wallet: 2,
    analysis_creator_gt_5percent: 1, analysis_risk_score: 3, analysis_scam_wallet: 0,
    anti_whale_modifiable: 1, approve_gas: '50000', burn_amount: '100', buy_gas: '60000',
    buy_tax: '5', can_take_back_ownership: 1, cannot_buy: 0, cannot_sell_all: 0,
    chain: 'bsc', creator_address: '0xC', creator_balance: '10', creator_percent: '5',
    decimal: '18', dex: [{ pair: '0xpair', tvl: '1000' }], err_code: 0, err_msg: '',
    external_call: 1, has_black_method: 0, has_code: 1, has_mint_method: 1,
    has_white_method: 0, hidden_owner: 0, holder_analysis: { top10: '50%' },
    holders: '500', honeypot_with_same_creator: 0, is_anti_whale: 1, is_honeypot: 0,
    is_in_dex: 1, is_proxy: 0, lock_amount: '1000', owner: '0xO',
    owner_balance: '10000', owner_change_balance: '5', owner_percent: '10',
    pair_holders: '20', pair_holders_rank: [{ a: 1 }], pair_lock_percent: '80',
    pair_total: '1000', personal_slippage_modifiable: 0, previous_owner: '',
    query_count: '7', risk_score: '12', selfdestruct: 0, sell_gas: '70000',
    sell_tax: '6', slippage_modifiable: 1, token: '0xaa-bsc', token_holders_rank: [],
    token_lock_percent: '70', token_name: 'Alpha', token_symbol: 'AAA', total: '1000',
    trading_cooldown: 1, transfer_pausable: 0, transfer_tax: '2', version: 'v1', vote_support: 4,
  };
  const pnlData = {
    account_address: '0xAcc', token_address: '0xTokAcc',
    total_purchased_usd: '100.5', total_purchase_amount: '50', total_purchase: '3',
    average_purchase_price_usd: '2.01', max_single_purchase_usd: '60',
    total_sold_usd: '80.25', total_sold_amount: '40', total_sold: '2',
    average_sold_price_usd: '2.0', max_single_sold_usd: '50',
    first_purchase_time: '2026-12-01T00:00:00Z', first_sold_time: '',
    last_purchase_time: '2026-12-02T00:00:00Z', last_sold_time: null, profit_realized: '12.5',
  };
  const walletInfoData = {
    total_balance: '123.45', total_win_ratio: '0.6', total_profit: '50', total_profit_ratio: '0.4',
    main_token_price: '600', main_token_symbol: 'BNB', total_purchase: '10', total_sold: '4',
    wallet_age: '30', wallet_chain_info: [{ chain: 'bsc', balance: '1' }],
  };
  const walletTokenFull = {
    token: '0xaa', chain: 'bsc', logo_url: 'https://logo', symbol: 'AAA', risk_level: '2',
    risk_score: '5', last_txn_time: '1700000100', total_profit: '12.5', total_profit_ratio: '0.5',
    unrealized_profit: '3', realized_profit: '9.5', balance_amount: '100', balance_usd: '20',
    total_purchase_usd: '10', average_purchase_price_usd: '0.1', total_sold_usd: '5',
    average_sold_price_usd: '0.2', total_transfer_in_amount: '1', total_transfer_out_amount: '2',
    total_purchase: '3', total_sold: '1', main_token_price: '600', main_token_symbol: 'BNB',
    current_price_usd: '0.2',
  };
  const smartWalletFull = {
    wallet_address: '0xSW', tag: 'smart', extra_info: { a: 1 }, tag_items: ['x'],
    chain: 'bsc', total_trades: '20', buy_trades: 10, sell_trades: 10,
    token_profit_rate: '0.5', total_profit: '100.5', total_profit_rate: '0.7',
    total_volume: '1000', total_purchase: '600', total_sold: '400',
    profit_above_900_percent_num: '2', profit_300_500_percent_num: 1,
    profit_500_900_percent_num: 0, profit_300_900_percent_num: 0,
    profit_100_300_percent_num: 3, profit_10_100_percent_num: 4,
    profit_neg10_10_percent_num: 0, profit_neg50_neg10_percent_num: 0,
    profit_neg100_neg50_percent_num: 0, last_trade_time: '1700000200', remark: 'r',
  };

  // ── GET /api/platform/tokens ──
  add({ id: 'w8-ave-platform-tokens-ok-default', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [platformToken] })] } });
  add({ id: 'w8-ave-platform-tokens-limit-string', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new', limit: '50' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-platform-tokens-limit-100-string', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new', limit: '100', chain: 'eth', orderby: 'tvl' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-platform-tokens-limit-nan', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new', limit: 'abc' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-platform-tokens-empty-chain-orderby', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new', chain: '', orderby: '', limit: '5' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-platform-tokens-tag-array', method: 'GET', path: '/api/platform/tokens',
    query: { tag: ['a', 'b'] }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-platform-tokens-missing-tag', method: 'GET', path: '/api/platform/tokens',
    query: {}, env: ENV, state: {} });
  add({ id: 'w8-ave-platform-tokens-empty-tag', method: 'GET', path: '/api/platform/tokens',
    query: { tag: '' }, env: ENV, state: {} });
  add({ id: 'w8-ave-platform-tokens-no-key', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new' }, env: { AVE_API_KEY: null }, state: {} });
  add({ id: 'w8-ave-platform-tokens-http-error', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new' }, env: ENV,
    ave_http: { stubs: [w8Resp({ message: 'bad' }, 400)] } });
  add({ id: 'w8-ave-platform-tokens-malformed-data', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-platform-tokens-null-element', method: 'GET', path: '/api/platform/tokens',
    query: { tag: 'fourmeme_in_new' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [null] })] } });

  // ── POST /api/ave-tx/swap ──
  add({ id: 'w8-ave-tx-swap-ok-default', method: 'POST', path: '/api/ave-tx/swap',
    body: Object.assign({ pairId: '0xpair_fo-bsc' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: { txs: [swapTx, swapTxWeird, null] } })] } });
  add({ id: 'w8-ave-tx-swap-ok-env-key-data-array', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p2' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [swapTxWeird] })] } });
  add({ id: 'w8-ave-tx-swap-no-key-no-env', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p2', baseURL: 'https://custom.ave.test' }, env: { AVE_API_KEY: null },
    ave_http: { stubs: [w8Resp({ data: { txs: [] } })] } });
  add({ id: 'w8-ave-tx-swap-fromtime-zero-to-time-null', method: 'POST', path: '/api/ave-tx/swap',
    body: Object.assign({ pairId: 'p2', fromTime: 0, toTime: null, limit: 100, sort: '' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: { txs: [] } })] } });
  add({ id: 'w8-ave-tx-swap-fromtime-string-zero', method: 'POST', path: '/api/ave-tx/swap',
    body: Object.assign({ pairId: 'p2', fromTime: '0', toTime: '99', sort: 'desc', limit: 5 }, CREDS),
    ave_http: { stubs: [w8Resp({ data: { txs: [] } })] } });
  add({ id: 'w8-ave-tx-swap-validation-pairid-missing', method: 'POST', path: '/api/ave-tx/swap',
    body: {} , state: {} });
  add({ id: 'w8-ave-tx-swap-validation-pairid-whitespace', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: '   ' }, state: {} });
  add({ id: 'w8-ave-tx-swap-limit-301', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p', limit: 301 }, state: {} });
  add({ id: 'w8-ave-tx-swap-sort-bad', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p', sort: 'sideways' }, state: {} });
  add({ id: 'w8-ave-tx-swap-http-error-string', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p' }, ave_http: { stubs: [w8Resp('oops', 500)] } });
  add({ id: 'w8-ave-tx-swap-transport-code', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p' }, ave_http: { stubs: [w8Transport('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:443')] } });
  add({ id: 'w8-ave-tx-swap-transport-no-code', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p' }, ave_http: { stubs: [w8Transport(null, 'socket hang up')] } });
  add({ id: 'w8-ave-tx-swap-timeout', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p' }, ave_http: { stubs: [w8TimeoutStub()] } });
  add({ id: 'w8-ave-tx-swap-config-error', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p' }, ave_http: { stubs: [w8ConfigErr('bad config')] } });
  add({ id: 'w8-ave-tx-swap-body-error-object', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p' }, ave_http: { stubs: [w8Resp({ error: 'quota' })] } });
  add({ id: 'w8-ave-tx-swap-body-error-array', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p' }, ave_http: { stubs: [w8Resp({ error: ['a', 'b'] })] } });
  add({ id: 'w8-ave-tx-swap-no-body', method: 'POST', path: '/api/ave-tx/swap', state: {} });
  add({ id: 'w8-ave-tx-swap-result-null', method: 'POST', path: '/api/ave-tx/swap',
    body: { pairId: 'p' }, ave_http: { stubs: [w8Resp('null')] } });

  // ── POST /api/ave-tx/liquidity ──
  add({ id: 'w8-ave-tx-liquidity-ok-default', method: 'POST', path: '/api/ave-tx/liquidity',
    body: Object.assign({ pairId: 'p' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: { txs: [liqTx, null] } })] } });
  add({ id: 'w8-ave-tx-liquidity-type-remove', method: 'POST', path: '/api/ave-tx/liquidity',
    body: { pairId: 'p', type: 'removeLiquidity', limit: 100 },
    ave_http: { stubs: [w8Resp({ data: { txs: [] } })] } });
  add({ id: 'w8-ave-tx-liquidity-type-empty', method: 'POST', path: '/api/ave-tx/liquidity',
    body: { pairId: 'p', type: '' },
    ave_http: { stubs: [w8Resp({ data: { txs: [] } })] } });
  add({ id: 'w8-ave-tx-liquidity-type-bad', method: 'POST', path: '/api/ave-tx/liquidity',
    body: { pairId: 'p', type: 'foo' }, state: {} });
  add({ id: 'w8-ave-tx-liquidity-pairid-missing', method: 'POST', path: '/api/ave-tx/liquidity',
    body: {}, state: {} });
  add({ id: 'w8-ave-tx-liquidity-limit-301', method: 'POST', path: '/api/ave-tx/liquidity',
    body: { pairId: 'p', limit: 301 }, state: {} });
  add({ id: 'w8-ave-tx-liquidity-data-array', method: 'POST', path: '/api/ave-tx/liquidity',
    body: { pairId: 'p' }, ave_http: { stubs: [w8Resp({ data: [liqTx] })] } });

  // ── POST /api/ave-tx/address ──
  add({ id: 'w8-ave-tx-address-ok-default', method: 'POST', path: '/api/ave-tx/address',
    body: Object.assign({ walletAddress: ' 0xW ', chain: ' bsc ', tokenAddress: ' 0xT ' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: [addrTx, null], has_more: true, next_cursor: 'cur' })] } });
  add({ id: 'w8-ave-tx-address-defaults-no-pagination', method: 'POST', path: '/api/ave-tx/address',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't', pageSize: 100 },
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-tx-address-validation-wallet', method: 'POST', path: '/api/ave-tx/address',
    body: { chain: 'bsc', tokenAddress: 't' }, state: {} });
  add({ id: 'w8-ave-tx-address-validation-chain', method: 'POST', path: '/api/ave-tx/address',
    body: { walletAddress: 'w', tokenAddress: 't' }, state: {} });
  add({ id: 'w8-ave-tx-address-validation-token', method: 'POST', path: '/api/ave-tx/address',
    body: { walletAddress: 'w', chain: 'bsc' }, state: {} });
  add({ id: 'w8-ave-tx-address-pagesize-101', method: 'POST', path: '/api/ave-tx/address',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't', pageSize: 101 }, state: {} });
  add({ id: 'w8-ave-tx-address-data-object-error', method: 'POST', path: '/api/ave-tx/address',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't' },
    ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-tx-address-falsy-pagination', method: 'POST', path: '/api/ave-tx/address',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't' },
    ave_http: { stubs: [w8Resp({ data: [], has_more: 0, next_cursor: '' })] } });

  // ── POST /api/ave-token/search ──
  add({ id: 'w8-ave-token-search-missing-keyword', method: 'POST', path: '/api/ave-token/search',
    body: {}, state: {} });
  add({ id: 'w8-ave-token-search-empty-keyword', method: 'POST', path: '/api/ave-token/search',
    body: { keyword: '' }, state: {} });
  add({ id: 'w8-ave-token-search-whitespace-keyword', method: 'POST', path: '/api/ave-token/search',
    body: { keyword: '   ' }, state: {} });
  add({ id: 'w8-ave-token-search-nonstring-keyword', method: 'POST', path: '/api/ave-token/search',
    body: { keyword: 123 }, state: {} });
  add({ id: 'w8-ave-token-search-ok-default', method: 'POST', path: '/api/ave-token/search',
    body: Object.assign({ keyword: '  abc  ' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: [platformToken] })] } });
  add({ id: 'w8-ave-token-search-ok-chain-limit-orderby', method: 'POST', path: '/api/ave-token/search',
    body: { keyword: 'abc', chain: 'bsc', limit: 300, orderby: 'fdv' },
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-token-search-limit-301', method: 'POST', path: '/api/ave-token/search',
    body: { keyword: 'abc', limit: 301 }, state: {} });
  add({ id: 'w8-ave-token-search-limit-string-301', method: 'POST', path: '/api/ave-token/search',
    body: { keyword: 'abc', limit: '301' }, state: {} });
  add({ id: 'w8-ave-token-search-limit-100', method: 'POST', path: '/api/ave-token/search',
    body: { keyword: 'abc', limit: 100 },
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-token-search-http-error', method: 'POST', path: '/api/ave-token/search',
    body: { keyword: 'abc' }, ave_http: { stubs: [w8Resp('oops', 500)] } });

  // ── POST /api/ave-token/platform ──
  add({ id: 'w8-ave-token-platform-ok-default', method: 'POST', path: '/api/ave-token/platform',
    body: { tag: 'fourmeme_in_new' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [platformToken] })] } });
  add({ id: 'w8-ave-token-platform-tag-absent', method: 'POST', path: '/api/ave-token/platform',
    body: {}, env: ENV, ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-token-platform-limit-string-50', method: 'POST', path: '/api/ave-token/platform',
    body: { tag: 't', limit: '50' }, env: ENV, ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-token-platform-limit-100-string', method: 'POST', path: '/api/ave-token/platform',
    body: { tag: 't', limit: '100' }, env: ENV, ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-token-platform-limit-100-number', method: 'POST', path: '/api/ave-token/platform',
    body: { tag: 't', limit: 100 }, env: ENV, ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-token-platform-chain-empty', method: 'POST', path: '/api/ave-token/platform',
    body: { tag: 't', chain: '', orderby: '' }, env: ENV, ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-token-platform-http-error', method: 'POST', path: '/api/ave-token/platform',
    body: { tag: 't' }, env: ENV, ave_http: { stubs: [w8Resp({ message: 'bad' }, 400)] } });

  // ── POST /api/ave-token/detail ──
  add({ id: 'w8-ave-token-detail-missing-tokenid', method: 'POST', path: '/api/ave-token/detail',
    body: {}, state: {} });
  add({ id: 'w8-ave-token-detail-empty-tokenid', method: 'POST', path: '/api/ave-token/detail',
    body: { tokenId: '' }, state: {} });
  add({ id: 'w8-ave-token-detail-ok-full', method: 'POST', path: '/api/ave-token/detail',
    body: Object.assign({ tokenId: '0xaa-bsc' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: { token: detailToken, pairs: [detailPair], is_audited: '1' } })] } });
  add({ id: 'w8-ave-token-detail-defaults', method: 'POST', path: '/api/ave-token/detail',
    body: { tokenId: '0xaa-bsc' },
    ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-token-detail-parseint-and-bool', method: 'POST', path: '/api/ave-token/detail',
    body: { tokenId: '0xaa-bsc' },
    ave_http: { stubs: [w8Resp({ data: {
      token: { decimal: '12abc', holders: '5x', launch_at: '1700000000', created_at: '12.9', tx_count_24h: '0x10', updated_at: null },
      pairs: [{ is_fake: 1, reserve0: 0, token0_decimal: '3x', token1_decimal: '-2' }],
      is_audited: '7abc',
    } })] } });
  add({ id: 'w8-ave-token-detail-string-coercions', method: 'POST', path: '/api/ave-token/detail',
    body: { tokenId: '0xaa-bsc' },
    ave_http: { stubs: [w8Resp({ data: {
      token: {
        total: 0, launch_price: null, current_price_eth: -1.5, current_price_usd: true,
        price_change_1d: [1, 2], price_change_24h: { a: 1 }, lock_amount: '',
        burn_amount: 0, other_amount: '0', decimal: null, name: 'Alpha', symbol: '',
        holders: 0, risk_level: false, risk_score: 0, lock_platform: 'lp',
        is_mintable: true, main_pair: '  x  ',
      },
      pairs: [],
    } })] } });
  add({ id: 'w8-ave-token-detail-pairs-nonarray', method: 'POST', path: '/api/ave-token/detail',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: { pairs: {} } })] } });
  add({ id: 'w8-ave-token-detail-null-pair', method: 'POST', path: '/api/ave-token/detail',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: { pairs: [null] } })] } });

  // ── POST /api/ave-token/prices ──
  add({ id: 'w8-ave-token-prices-missing', method: 'POST', path: '/api/ave-token/prices',
    body: {}, state: {} });
  add({ id: 'w8-ave-token-prices-empty-array', method: 'POST', path: '/api/ave-token/prices',
    body: { tokenIds: [] }, state: {} });
  add({ id: 'w8-ave-token-prices-nonarray', method: 'POST', path: '/api/ave-token/prices',
    body: { tokenIds: 'abc' }, state: {} });
  add({ id: 'w8-ave-token-prices-object', method: 'POST', path: '/api/ave-token/prices',
    body: { tokenIds: {} }, state: {} });
  add({ id: 'w8-ave-token-prices-201', method: 'POST', path: '/api/ave-token/prices',
    body: { tokenIds: Array.from({ length: 201 }, (_, i) => 't' + i) }, state: {} });
  add({ id: 'w8-ave-token-prices-ok', method: 'POST', path: '/api/ave-token/prices',
    body: Object.assign({ tokenIds: ['a-b', 'c-b'], tvlMin: 500 }, CREDS),
    ave_http: { stubs: [w8Resp({ data: {
      'a-b': { current_price_usd: '1.2', holders: 5, updated_at: 0, tvl: null, market_cap: '100' },
      'c-b': { token_id: 'custom', market_cap: 100 },
    } })] } });
  add({ id: 'w8-ave-token-prices-data-missing', method: 'POST', path: '/api/ave-token/prices',
    body: { tokenIds: ['a'] }, ave_http: { stubs: [w8Resp({ data: null })] } });
  add({ id: 'w8-ave-token-prices-data-string', method: 'POST', path: '/api/ave-token/prices',
    body: { tokenIds: ['a'] }, ave_http: { stubs: [w8Resp({ data: 'ab' })] } });
  add({ id: 'w8-ave-token-prices-null-value', method: 'POST', path: '/api/ave-token/prices',
    body: { tokenIds: ['a'] }, ave_http: { stubs: [w8Resp({ data: { a: null } })] } });
  add({ id: 'w8-ave-token-prices-result-null', method: 'POST', path: '/api/ave-token/prices',
    body: { tokenIds: ['a'] }, ave_http: { stubs: [w8Resp('null')] } });

  // ── POST /api/ave-token/top-holders ──
  add({ id: 'w8-ave-token-holders-missing-tokenid', method: 'POST', path: '/api/ave-token/top-holders',
    body: {}, state: {} });
  add({ id: 'w8-ave-token-holders-ok-default', method: 'POST', path: '/api/ave-token/top-holders',
    body: Object.assign({ tokenId: '0xaa-bsc' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: [holderFull, {}] })] } });
  add({ id: 'w8-ave-token-holders-limit-50', method: 'POST', path: '/api/ave-token/top-holders',
    body: { tokenId: '0xaa-bsc', limit: 50 },
    ave_http: { stubs: [w8Resp({ data: { holders: [holderFull] } })] } });
  add({ id: 'w8-ave-token-holders-limit-101', method: 'POST', path: '/api/ave-token/top-holders',
    body: { tokenId: '0xaa-bsc', limit: 101 }, state: {} });
  add({ id: 'w8-ave-token-holders-empty-object', method: 'POST', path: '/api/ave-token/top-holders',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-token-holders-data-string', method: 'POST', path: '/api/ave-token/top-holders',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: 'ab' })] } });

  // ── POST /api/ave-token/contract-risk ──
  add({ id: 'w8-ave-token-risk-missing-tokenid', method: 'POST', path: '/api/ave-token/contract-risk',
    body: {}, state: {} });
  add({ id: 'w8-ave-token-risk-ok-mixed', method: 'POST', path: '/api/ave-token/contract-risk',
    body: Object.assign({ tokenId: '0xaa-bsc' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: riskFull })] } });
  add({ id: 'w8-ave-token-risk-empty-data', method: 'POST', path: '/api/ave-token/contract-risk',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-token-risk-html-200', method: 'POST', path: '/api/ave-token/contract-risk',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp('<html>')] } });
  add({ id: 'w8-ave-token-risk-result-null', method: 'POST', path: '/api/ave-token/contract-risk',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp('null')] } });

  // ── POST /api/ave-kline/data ──
  add({ id: 'w8-ave-kline-data-missing-tokenid', method: 'POST', path: '/api/ave-kline/data',
    body: {}, state: {} });
  add({ id: 'w8-ave-kline-data-ok-default', method: 'POST', path: '/api/ave-kline/data',
    body: Object.assign({ tokenId: '0xaa-bsc' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: { points: [[1, 2, 3, 4, 5, 6]], total_count: 3, interval: 5, target_token_id: 'other' } })] } });
  add({ id: 'w8-ave-kline-data-interval-5-limit-1000', method: 'POST', path: '/api/ave-kline/data',
    body: { tokenId: '0xaa-bsc', interval: 5, limit: 1000 },
    ave_http: { stubs: [w8Resp({ data: { points: [], total_count: 0, interval: 0, target_token_id: '' } })] } });
  add({ id: 'w8-ave-kline-data-interval-string-5', method: 'POST', path: '/api/ave-kline/data',
    body: { tokenId: '0xaa-bsc', interval: '5' }, state: {} });
  add({ id: 'w8-ave-kline-data-interval-2', method: 'POST', path: '/api/ave-kline/data',
    body: { tokenId: '0xaa-bsc', interval: 2 }, state: {} });
  add({ id: 'w8-ave-kline-data-limit-1001', method: 'POST', path: '/api/ave-kline/data',
    body: { tokenId: '0xaa-bsc', limit: 1001 }, state: {} });
  add({ id: 'w8-ave-kline-data-whitespace-token', method: 'POST', path: '/api/ave-kline/data',
    body: { tokenId: '   ' }, state: {} });

  // ── POST /api/ave-kline/latest-price ──
  add({ id: 'w8-ave-kline-latest-missing-tokenid', method: 'POST', path: '/api/ave-kline/latest-price',
    body: {}, state: {} });
  add({ id: 'w8-ave-kline-latest-ok', method: 'POST', path: '/api/ave-kline/latest-price',
    body: Object.assign({ tokenId: '0xaa-bsc' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: { points: [[1700000000, 1, 2, 0.5, 1.5, 100]] } })] } });
  add({ id: 'w8-ave-kline-latest-short-array', method: 'POST', path: '/api/ave-kline/latest-price',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: { points: [[100, 1]] } })] } });
  add({ id: 'w8-ave-kline-latest-empty-points', method: 'POST', path: '/api/ave-kline/latest-price',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: { points: [] } })] } });
  add({ id: 'w8-ave-kline-latest-missing-points', method: 'POST', path: '/api/ave-kline/latest-price',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-kline-latest-null-point', method: 'POST', path: '/api/ave-kline/latest-price',
    body: { tokenId: '0xaa-bsc' }, ave_http: { stubs: [w8Resp({ data: { points: [null] } })] } });

  // ── POST /api/ave-wallet/pnl ──
  add({ id: 'w8-ave-wallet-pnl-missing-wallet', method: 'POST', path: '/api/ave-wallet/pnl',
    body: {}, state: {} });
  add({ id: 'w8-ave-wallet-pnl-missing-chain', method: 'POST', path: '/api/ave-wallet/pnl',
    body: { walletAddress: 'w' }, state: {} });
  add({ id: 'w8-ave-wallet-pnl-missing-token', method: 'POST', path: '/api/ave-wallet/pnl',
    body: { walletAddress: 'w', chain: 'bsc' }, state: {} });
  add({ id: 'w8-ave-wallet-pnl-ok-defaults', method: 'POST', path: '/api/ave-wallet/pnl',
    body: Object.assign({ walletAddress: ' 0xW ', chain: ' bsc ', tokenAddress: ' 0xT ' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-wallet-pnl-fromtime-zero-to-time-null', method: 'POST', path: '/api/ave-wallet/pnl',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't', fromTime: 0, toTime: null, pageSize: 50, lastId: 'lid' },
    ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-wallet-pnl-fromtime-null-to-time-string-zero', method: 'POST', path: '/api/ave-wallet/pnl',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't', fromTime: null, toTime: '0' },
    ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-wallet-pnl-fromtime-string-minus-one', method: 'POST', path: '/api/ave-wallet/pnl',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't', fromTime: '-1', toTime: -1 },
    ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-wallet-pnl-ok-full', method: 'POST', path: '/api/ave-wallet/pnl',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't' },
    ave_http: { stubs: [w8Resp({ data: pnlData })] } });
  add({ id: 'w8-ave-wallet-pnl-data-wallet-fallback', method: 'POST', path: '/api/ave-wallet/pnl',
    body: { walletAddress: 'w', chain: 'bsc', tokenAddress: 't' },
    ave_http: { stubs: [w8Resp({ data: { wallet_address: '0xFallback', total_purchase: 'abc', total_sold: '--' } })] } });
  add({ id: 'w8-ave-wallet-pnl-number-wallet', method: 'POST', path: '/api/ave-wallet/pnl',
    body: { walletAddress: 123, chain: 'bsc', tokenAddress: 't' }, state: {} });

  // ── POST /api/ave-wallet/info ──
  add({ id: 'w8-ave-wallet-info-missing-wallet', method: 'POST', path: '/api/ave-wallet/info',
    body: {}, state: {} });
  add({ id: 'w8-ave-wallet-info-missing-chain', method: 'POST', path: '/api/ave-wallet/info',
    body: { walletAddress: 'w' }, state: {} });
  add({ id: 'w8-ave-wallet-info-ok-trim-original', method: 'POST', path: '/api/ave-wallet/info',
    body: Object.assign({ walletAddress: ' 0xW ', chain: ' bsc ' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: walletInfoData })] } });
  add({ id: 'w8-ave-wallet-info-empty-data', method: 'POST', path: '/api/ave-wallet/info',
    body: { walletAddress: 'w', chain: 'bsc' }, ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-wallet-info-number-wallet', method: 'POST', path: '/api/ave-wallet/info',
    body: { walletAddress: 123, chain: 'bsc' }, state: {} });

  // ── POST /api/ave-wallet/tokens ──
  add({ id: 'w8-ave-wallet-tokens-missing-wallet', method: 'POST', path: '/api/ave-wallet/tokens',
    body: {}, state: {} });
  add({ id: 'w8-ave-wallet-tokens-missing-chain', method: 'POST', path: '/api/ave-wallet/tokens',
    body: { walletAddress: 'w' }, state: {} });
  add({ id: 'w8-ave-wallet-tokens-ok-default', method: 'POST', path: '/api/ave-wallet/tokens',
    body: Object.assign({ walletAddress: 'w', chain: 'bsc' }, CREDS),
    ave_http: { stubs: [w8Resp({ data: [walletTokenFull, null, {}] })] } });
  add({ id: 'w8-ave-wallet-tokens-custom', method: 'POST', path: '/api/ave-wallet/tokens',
    body: { walletAddress: 'w', chain: 'bsc', sort: 'balance_usd', sortDir: 'asc', hideSold: true, hideSmall: true, pageSize: 50, pageNo: 2 },
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-wallet-tokens-data-object-error', method: 'POST', path: '/api/ave-wallet/tokens',
    body: { walletAddress: 'w', chain: 'bsc' }, ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-wallet-tokens-number-wallet', method: 'POST', path: '/api/ave-wallet/tokens',
    body: { walletAddress: 123, chain: 'bsc' }, state: {} });

  // ── POST /api/ave-wallet/smart-wallets ──
  add({ id: 'w8-ave-wallet-smart-missing-chain', method: 'POST', path: '/api/ave-wallet/smart-wallets',
    body: {}, state: {} });
  add({ id: 'w8-ave-wallet-smart-ok-default', method: 'POST', path: '/api/ave-wallet/smart-wallets',
    body: { chain: ' bsc ' }, env: ENV,
    ave_http: { stubs: [w8Resp({ data: [smartWalletFull, null, {}] })] } });
  add({ id: 'w8-ave-wallet-smart-custom-sort', method: 'POST', path: '/api/ave-wallet/smart-wallets',
    body: { chain: 'bsc', sort: 'win_rate', sortDir: 'asc' },
    ave_http: { stubs: [w8Resp({ data: [] })] } });
  add({ id: 'w8-ave-wallet-smart-data-object-error', method: 'POST', path: '/api/ave-wallet/smart-wallets',
    body: { chain: 'bsc' }, ave_http: { stubs: [w8Resp({ data: {} })] } });
  add({ id: 'w8-ave-wallet-smart-number-chain', method: 'POST', path: '/api/ave-wallet/smart-wallets',
    body: { chain: 123 }, state: {} });

  // ── POST /api/wallet/query ──
  add({ id: 'w8-ave-wallet-query-missing-wallet', method: 'POST', path: '/api/wallet/query',
    body: {}, state: {} });
  add({ id: 'w8-ave-wallet-query-missing-chain', method: 'POST', path: '/api/wallet/query',
    body: { walletAddress: 'w' }, state: {} });
  add({ id: 'w8-ave-wallet-query-ok-parallel', method: 'POST', path: '/api/wallet/query',
    body: { walletAddress: '0xW', chain: 'bsc' }, env: ENV,
    ave_http: { stubs: [
      Object.assign({ match: { path: '/v2/address/walletinfo' } }, w8Resp({ data: walletInfoData })),
      Object.assign({ match: { path: '/v2/address/walletinfo/tokens' } }, w8Resp({ data: [walletTokenFull] })),
    ] } });
  add({ id: 'w8-ave-wallet-query-no-env-key', method: 'POST', path: '/api/wallet/query',
    body: { walletAddress: '0xW', chain: 'bsc' }, env: { AVE_API_KEY: null },
    ave_http: { stubs: [
      Object.assign({ match: { path: '/v2/address/walletinfo' } }, w8Resp({ message: 'Unauthorized' }, 401)),
      Object.assign({ match: { path: '/v2/address/walletinfo/tokens' } }, w8Resp({ data: [] })),
    ] } });
  add({ id: 'w8-ave-wallet-query-info-error-both-sent', method: 'POST', path: '/api/wallet/query',
    body: { walletAddress: '0xW', chain: 'bsc' }, env: ENV,
    ave_http: { stubs: [
      Object.assign({ match: { path: '/v2/address/walletinfo' } }, w8Resp({ message: 'info boom' }, 500)),
      Object.assign({ match: { path: '/v2/address/walletinfo/tokens' } }, w8Resp({ data: [] })),
    ] } });
  add({ id: 'w8-ave-wallet-query-tokens-error', method: 'POST', path: '/api/wallet/query',
    body: { walletAddress: '0xW', chain: 'bsc' }, env: ENV,
    ave_http: { stubs: [
      Object.assign({ match: { path: '/v2/address/walletinfo' } }, w8Resp({ data: walletInfoData })),
      Object.assign({ match: { path: '/v2/address/walletinfo/tokens' } }, w8Resp({ message: 'tokens boom' }, 500)),
    ] } });
  add({ id: 'w8-ave-wallet-query-timeout', method: 'POST', path: '/api/wallet/query',
    body: { walletAddress: '0xW', chain: 'bsc' }, env: ENV,
    ave_http: { stubs: [
      Object.assign({ match: { path: '/v2/address/walletinfo' } }, w8TimeoutStub()),
      Object.assign({ match: { path: '/v2/address/walletinfo/tokens' } }, w8Resp({ data: [] })),
    ] } });
  add({ id: 'w8-ave-wallet-query-no-body', method: 'POST', path: '/api/wallet/query',
    state: {} });
  return cases;
}

// ── ave_client/*.json (client contract fixtures, stub HTTP) ────────────────
function w8c(id, cls, method, args, stub, opts = {}) {
  return {
    id,
    class: cls,
    method,
    config: Object.assign({ base_url: 'https://prod.ave-api.com', timeout_ms: 30000, api_key: 'k' }, opts.config || {}),
    args: args || [],
    stub: stub || null,
    jsOnly: !!opts.jsOnly,
  };
}

function buildW8ClientBaseCases() {
  return [
    w8c('w8c-base-headers-with-key', 'base', '_makeRequest',
      ['get', '/v2/test', { params: { a: '1', b: 2, c: true, d: null } }],
      w8Resp({ data: { ok: 1 } })),
    w8c('w8c-base-headers-no-key', 'base', '_makeRequest',
      ['get', '/v2/test', { params: { a: 1 } }],
      w8Resp({ data: { ok: 1 } }), { config: { api_key: null } }),
    w8c('w8c-base-headers-empty-key', 'base', '_makeRequest',
      ['get', '/v2/test', { params: { a: 1 } }],
      w8Resp({ data: { ok: 1 } }), { config: { api_key: '' } }),
    w8c('w8c-base-post-json-body', 'base', '_makeRequest',
      ['post', '/v2/test', { data: { z: 1, a: [1, 2], m: 'x' } }],
      w8Resp({ ok: true })),
    w8c('w8c-base-post-no-key', 'base', '_makeRequest',
      ['post', '/v2/test', { data: { a: 1 } }],
      w8Resp({ ok: true }), { config: { api_key: null } }),
    w8c('w8c-base-trailing-slash-url', 'base', '_makeRequest',
      ['get', '/v2/x', { params: { b: 2, a: 1 } }],
      w8Resp({ data: [] }), { config: { base_url: 'https://prod.ave-api.com/', api_key: null } }),
    w8c('w8c-base-double-slash-url', 'base', '_makeRequest',
      ['get', '//v2//x', { params: {} }],
      w8Resp({ data: [] }), { config: { base_url: 'https://prod.ave-api.com//', api_key: null } }),
    w8c('w8c-base-query-special-chars', 'base', '_makeRequest',
      ['get', '/v2/test', { params: { q: "a b:c,d[e]f$g&h=i~j*k!l(m)n'o", n: null, u2: null, arr: [1, 2], obj: { x: 1 }, f: false, zero: 0, empty: '' } }],
      w8Resp({ data: [] }), { config: { api_key: null } }),
    w8c('w8c-base-raw-get-method-uppercase', 'base', '_makeRequest',
      ['GET', '/v2/upper', { params: { q: 'v' } }],
      w8Resp({ data: [] }), { config: { api_key: null } }),
    w8c('w8c-base-http-error-with-data-message', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({ message: 'bad' }, 400)),
    w8c('w8c-base-http-error-string-body', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp('oops', 500)),
    w8c('w8c-base-http-error-number-message', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({ message: 400 }, 422)),
    w8c('w8c-base-http-error-empty-message', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({ message: '' }, 403)),
    w8c('w8c-base-http-error-array-body', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp([1, 2], 400)),
    w8c('w8c-base-http-error-304', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp('', 304)),
    w8c('w8c-base-transport-error-code', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Transport('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:443')),
    w8c('w8c-base-transport-error-no-code', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Transport(null, 'socket hang up')),
    w8c('w8c-base-transport-error-empty-code', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Transport('', 'empty code')),
    w8c('w8c-base-timeout-30000', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8TimeoutStub()),
    w8c('w8c-base-timeout-custom', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8TimeoutStub(), { config: { timeout_ms: 54321 } }),
    w8c('w8c-base-config-error', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8ConfigErr('bad config')),
    w8c('w8c-base-body-error-object', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({ error: 'quota' })),
    w8c('w8c-base-body-error-array', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({ error: ['a', 'b'] })),
    w8c('w8c-base-body-error-nested-object', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({ error: { code: 1 } })),
    w8c('w8c-base-body-error-zero-falsy', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({ error: 0 })),
    w8c('w8c-base-body-error-empty-string', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({ error: '' })),
    w8c('w8c-base-invalid-json-string-response', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp('<html>')),
    w8c('w8c-base-empty-response-body', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp('')),
    w8c('w8c-base-result-empty-object', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp({})),
    w8c('w8c-base-result-null', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp('null')),
    w8c('w8c-base-result-number', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp('123')),
    w8c('w8c-base-result-array', 'base', '_makeRequest',
      ['get', '/v2/test', {}], w8Resp('[1,2]')),
    w8c('w8c-base-no-stub', 'base', '_makeRequest',
      ['get', '/v2/test', {}], null),
  ];
}

function buildW8ClientTokenCases() {
  const token = {
    token: '0xaa', chain: 'bsc', name: 'Alpha', symbol: 'AAA', decimal: '18',
    holders: '5', total: '1000', launch_price: '0.001', current_price_usd: '0.002',
    market_cap: '20000', created_at: '1700000000', launch_at: '1700000001',
    main_pair: '0xaa_fo', issue_platform: 'fourmeme', twitter: '@alpha', website: 'https://a.test',
  };
  const detailToken = {
    total: '1000', launch_price: '0.001', current_price_eth: '0.0000001',
    current_price_usd: '0.002', price_change_1d: '1.5', price_change_24h: '-2',
    lock_amount: '10', burn_amount: '5', other_amount: '1', tx_amount_24h: '30',
    tx_volume_u_24h: '500', locked_percent: '50', market_cap: '20000', fdv: '30000',
    tvl: '4000', main_pair_tvl: '3500', token: '0xaa-bsc', chain: 'bsc',
    decimal: '18', name: 'Alpha', symbol: 'AAA', holders: '123', appendix: '',
    risk_level: '2', logo_url: 'https://logo', risk_info: '', risk_score: '1.2',
    launch_at: '1700000000', created_at: '1699999999', tx_count_24h: '7',
    lock_platform: 'x', is_mintable: 'false', updated_at: '1700001000', main_pair: '0xpair_fo',
  };
  const detailPair = {
    reserve0: '100', reserve1: '2', token0_price_eth: '0.1', token0_price_usd: '1',
    token1_price_eth: '0.2', token1_price_usd: '2', price_change: '1', price_change_24h: '2',
    price_change_1h: '3', volume_u: '50', low_u: '0.5', high_u: '2', fee: '0.3',
    total_supply: '1000000', tx_amount: '20', pair: '0xpair_fo', chain: 'bsc', amm: 'pcs',
    token0_address: '0xaa', token0_symbol: 'AAA', token0_decimal: '18',
    token1_address: '0xwbnb', token1_symbol: 'WBNB', token1_decimal: '18',
    target_token: '0xaa', price_change_1d: '1.5', created_at: '1700000000',
    tx_count: '9', updated_at: '1700001000', market_cap: '20000', fdv: '30000', is_fake: false,
  };
  const holderFull = {
    holder: '0xH', remark: 'whale', balance_ratio: '5%', balance_usd: '1000',
    main_coin_balance: '0.5', avg_purchase_price: '0.001', avg_sale_price: '0.002',
    realized_profit: '10', unrealized_profit: '20', total_profit: '30',
    realized_profit_ratio: '1', unrealized_profit_ratio: '2', total_profit_ratio: '3',
    transfer_in: '5', transfer_out: '2', max_single_purchase_usd: '300',
    max_single_sold_usd: '200', max_txn_usd: '500', total_transfer_in: '6',
    total_transfer_out: '3', total_transfer_in_usd: '600', last_txn_time: '1700000100',
    age: '30d', first_purchase_time: '1700000000', token_first_transfer_in_from: '0xY',
    token_first_transfer_in_time: '1700000001', sol_first_transfer_in_from: '',
    sol_first_transfer_in_time: null, address: '0xH', addr_alias: 'h',
    amount_cur: '1000', cost_cur: '1', sell_amount_cur: '10', sell_volume_cur: '20',
    buy_amount_cur: '100', buy_volume_cur: '200', buy_tx_count_cur: '3',
    sell_tx_count_cur: '1', trade_first_at: 1700000000, trade_last_at: 1700000100,
  };
  const cases = [];
  const add = (c) => cases.push(c);
  // getPlatformTokens
  add(w8c('w8c-token-platform-full', 'token', 'getPlatformTokens',
    ['fourmeme_in_new', 'bsc', 50, 'tvl'], w8Resp({ data: [token, {}] })));
  add(w8c('w8c-token-platform-defaults', 'token', 'getPlatformTokens',
    ['tag'], w8Resp({ data: [] })));
  add(w8c('w8c-token-platform-limit-100-number', 'token', 'getPlatformTokens',
    ['tag', 'bsc', 100, 'created_at'], w8Resp({ data: [] })));
  add(w8c('w8c-token-platform-limit-100-string', 'token', 'getPlatformTokens',
    ['tag', 'bsc', '100', 'created_at'], w8Resp({ data: [] })));
  add(w8c('w8c-token-platform-limit-null', 'token', 'getPlatformTokens',
    ['tag', 'bsc', null, 'created_at'], w8Resp({ data: [] })));
  add(w8c('w8c-token-platform-chain-empty', 'token', 'getPlatformTokens',
    ['tag', '', 50, ''], w8Resp({ data: [] })));
  add(w8c('w8c-token-platform-tag-null', 'token', 'getPlatformTokens',
    [null, 'bsc', 100, 'created_at'], w8Resp({ data: [] })));
  add(w8c('w8c-token-platform-extra-keys', 'token', 'getPlatformTokens',
    ['tag'], w8Resp({ data: [{ zeta: 1, token: '0x1', twitter: '@t', alpha: 2 }] })));
  add(w8c('w8c-token-platform-null-element', 'token', 'getPlatformTokens',
    ['tag'], w8Resp({ data: [null] }), { jsOnly: true }));
  add(w8c('w8c-token-platform-nonarray-data', 'token', 'getPlatformTokens',
    ['tag'], w8Resp({ data: {} }), { jsOnly: true }));
  add(w8c('w8c-token-platform-data-null', 'token', 'getPlatformTokens',
    ['tag'], w8Resp({ data: null })));
  // getTokenDetail
  add(w8c('w8c-token-detail-full', 'token', 'getTokenDetail',
    ['0xaa-bsc'], w8Resp({ data: { token: detailToken, pairs: [detailPair], is_audited: '12' } })));
  add(w8c('w8c-token-detail-missing-data', 'token', 'getTokenDetail',
    ['0xaa-bsc'], w8Resp({})));
  add(w8c('w8c-token-detail-token-missing', 'token', 'getTokenDetail',
    ['0xaa-bsc'], w8Resp({ data: { pairs: [] } })));
  add(w8c('w8c-token-detail-parseint', 'token', 'getTokenDetail',
    ['0xaa-bsc'], w8Resp({ data: {
      token: { decimal: '12abc', holders: '5x', launch_at: '1700000000', created_at: '12.9', updated_at: null, risk_level: '-2' },
      pairs: [{ is_fake: 1, token0_decimal: '3x', token1_decimal: '-2', created_at: '0x10', tx_count: '12abc' }],
      is_audited: '7abc',
    } })));
  add(w8c('w8c-token-detail-string-coercions', 'token', 'getTokenDetail',
    ['0xaa-bsc'], w8Resp({ data: {
      token: {
        total: 0, launch_price: null, current_price_eth: -1.5, current_price_usd: true,
        price_change_1d: [1, 2], price_change_24h: { a: 1 }, lock_amount: '',
        burn_amount: 0, other_amount: '0', decimal: null, name: 'Alpha', symbol: '',
        holders: 0, risk_level: false, risk_score: 0, lock_platform: 'lp',
        is_mintable: true, main_pair: '  x  ',
      },
      pairs: [{ reserve0: 0, is_fake: 0 }, { is_fake: 'false' }],
    } })));
  add(w8c('w8c-token-detail-pairs-nonarray', 'token', 'getTokenDetail',
    ['0xaa-bsc'], w8Resp({ data: { pairs: {} } }), { jsOnly: true }));
  add(w8c('w8c-token-detail-null-pair', 'token', 'getTokenDetail',
    ['0xaa-bsc'], w8Resp({ data: { pairs: [null] } }), { jsOnly: true }));
  add(w8c('w8c-token-detail-empty-tokenid', 'token', 'getTokenDetail',
    [''], null));
  add(w8c('w8c-token-detail-missing-tokenid', 'token', 'getTokenDetail',
    [], null));
  add(w8c('w8c-token-detail-number-tokenid', 'token', 'getTokenDetail',
    [123], w8Resp({ data: {} })));
  // getTokenPrices
  add(w8c('w8c-token-prices-ok', 'token', 'getTokenPrices',
    [['a-b', 'c-b'], 500, 10], w8Resp({ data: {
      'a-b': { current_price_usd: '1.2', holders: 5, updated_at: 0, tvl: null, market_cap: '100' },
      'c-b': { token_id: 'custom', market_cap: 100 },
    } })));
  add(w8c('w8c-token-prices-defaults', 'token', 'getTokenPrices',
    [['a-b']], w8Resp({ data: { 'a-b': { holders: '3', updated_at: '1700000000' } } })));
  add(w8c('w8c-token-prices-empty-array', 'token', 'getTokenPrices',
    [[]], null));
  add(w8c('w8c-token-prices-null', 'token', 'getTokenPrices',
    [null], null));
  add(w8c('w8c-token-prices-string', 'token', 'getTokenPrices',
    ['abc'], w8Resp({ data: {} })));
  add(w8c('w8c-token-prices-201', 'token', 'getTokenPrices',
    [Array.from({ length: 201 }, (_, i) => 't' + i)], null));
  add(w8c('w8c-token-prices-data-missing', 'token', 'getTokenPrices',
    [['a']], w8Resp({})));
  add(w8c('w8c-token-prices-data-string', 'token', 'getTokenPrices',
    [['a']], w8Resp({ data: 'ab' })));
  add(w8c('w8c-token-prices-null-value', 'token', 'getTokenPrices',
    [['a']], w8Resp({ data: { a: null } }), { jsOnly: true }));
  add(w8c('w8c-token-prices-result-null', 'token', 'getTokenPrices',
    [['a']], w8Resp('null'), { jsOnly: true }));
  // getTokenTop100Holders
  add(w8c('w8c-token-holders-array', 'token', 'getTokenTop100Holders',
    ['0xaa-bsc', 50], w8Resp({ data: [holderFull, {}] })));
  add(w8c('w8c-token-holders-object-shape', 'token', 'getTokenTop100Holders',
    ['0xaa-bsc'], w8Resp({ data: { holders: [holderFull] } })));
  add(w8c('w8c-token-holders-data-other', 'token', 'getTokenTop100Holders',
    ['0xaa-bsc'], w8Resp({ data: 'ab' })));
  add(w8c('w8c-token-holders-limit-101', 'token', 'getTokenTop100Holders',
    ['0xaa-bsc', 101], null));
  add(w8c('w8c-token-holders-missing-tokenid', 'token', 'getTokenTop100Holders',
    [], null));
  add(w8c('w8c-token-holders-limit-null', 'token', 'getTokenTop100Holders',
    ['0xaa-bsc', null], w8Resp({ data: [] })));
  // getContractRisk
  add(w8c('w8c-token-risk-defaults', 'token', 'getContractRisk',
    ['x-bsc'], w8Resp({ data: {} })));
  add(w8c('w8c-token-risk-mixed', 'token', 'getContractRisk',
    ['x-bsc'], w8Resp({ data: {
      ai_report: { score: 1 }, dex: [{ pair: 'p' }], chain: 'bsc', holders: '5',
      is_honeypot: 1, total: '100', pair_holders_rank: [1], analysis_big_wallet: '2',
      creator_percent: 0, version: 'v1', vote_support: false,
    } })));
  add(w8c('w8c-token-risk-html', 'token', 'getContractRisk',
    ['x-bsc'], w8Resp('<html>')));
  add(w8c('w8c-token-risk-missing-tokenid', 'token', 'getContractRisk',
    [], null));
  // searchTokens
  add(w8c('w8c-token-search-trim', 'token', 'searchTokens',
    ['  abc  ', 'bsc', 300, 'fdv'], w8Resp({ data: [token] })));
  add(w8c('w8c-token-search-defaults', 'token', 'searchTokens',
    ['abc'], w8Resp({ data: [] })));
  add(w8c('w8c-token-search-limit-string-301', 'token', 'searchTokens',
    ['abc', null, '301', null], null));
  add(w8c('w8c-token-search-limit-301', 'token', 'searchTokens',
    ['abc', null, 301, null], null));
  add(w8c('w8c-token-search-keyword-blank', 'token', 'searchTokens',
    ['   '], null));
  add(w8c('w8c-token-search-keyword-nonstring', 'token', 'searchTokens',
    [123], null));
  add(w8c('w8c-token-search-keyword-null', 'token', 'searchTokens',
    [null], null));
  add(w8c('w8c-token-search-chain-falsy', 'token', 'searchTokens',
    ['abc', '', 50, 0], w8Resp({ data: [] })));
  add(w8c('w8c-token-search-nonarray-data', 'token', 'searchTokens',
    ['abc'], w8Resp({ data: {} }), { jsOnly: true }));
  add(w8c('w8c-token-search-null-element', 'token', 'searchTokens',
    ['abc'], w8Resp({ data: [null] }), { jsOnly: true }));
  return cases;
}

function buildW8ClientTxCases() {
  const swapTx = {
    tx_hash: '0xh1', tx_time: 1700000010, chain: 'bsc', pair_address: '0xpair',
    sender_address: '0xSender', to_address: '0xRouter', from_token_address: '0xT',
    to_token_address: '0xWBNB', from_token_symbol: 'T', to_token_symbol: 'WBNB',
    from_token_amount: '100.5', to_token_amount: '0.2', amount_usd: '12.5',
    block_number: '123', amm: 'pcs', wallet_address: '0xS', pair_liquidity_usd: '999.9',
    from_token_price_usd: '0.1', to_token_price_usd: '600', from_token_reserve: '1000',
    to_token_reserve: '2',
  };
  const swapTxWeird = {
    tx_hash: null, tx_time: '', chain: 0, pair_address: '', sender_address: null,
    amount_usd: 'abc', block_number: '--', from_token_amount: null, to_token_amount: '0',
    from_token_price_usd: true, to_token_price_usd: null,
  };
  const liqTx = {
    transaction: '0xh', tx_time: 0, time: 1700000005, chain: 'bsc', pair_id: '',
    pair: '0xpair', type: '', wallet_address: '', from_address: '0xFrom',
    amount0: 0, token0_amount: '12.5', amount1: '3', amount_usd: 0, usd_value: '7.5',
    block_number: '55', amm: 'pcs', sender: '0xS',
  };
  const addrTx = {
    tx_id: '0xat', time: '1700000000', chain: 'bsc', from_address: '0xF',
    to_address: '0xT', token_address: '0xTok', token_symbol: 'T', amount: '12.5',
    usd_value: '3.2', block_number: '99', type: '', gas_used: '21000', gas_price: '3',
  };
  const cases = [];
  const add = (c) => cases.push(c);
  // getSwapTransactions
  add(w8c('w8c-tx-swap-full', 'tx', 'getSwapTransactions',
    ['0xpair_fo-bsc', 300, 1700000000, 1700000180, 'desc'],
    w8Resp({ data: { txs: [swapTx, swapTxWeird, null] } })));
  add(w8c('w8c-tx-swap-defaults', 'tx', 'getSwapTransactions',
    ['p'], w8Resp({ data: { txs: [] } })));
  add(w8c('w8c-tx-swap-limit-100-empty-from-zero-to', 'tx', 'getSwapTransactions',
    ['p', 100, '', '0', null], w8Resp({ data: { txs: [] } })));
  add(w8c('w8c-tx-swap-limit-null-empty-sort', 'tx', 'getSwapTransactions',
    ['p', null, null, null, ''], w8Resp({ data: { txs: [] } })));
  add(w8c('w8c-tx-swap-limit-string-100', 'tx', 'getSwapTransactions',
    ['p', '100', 1, null, 'asc'], w8Resp({ data: { txs: [] } })));
  add(w8c('w8c-tx-swap-validation-empty-pair', 'tx', 'getSwapTransactions',
    [''], null));
  add(w8c('w8c-tx-swap-validation-whitespace-pair', 'tx', 'getSwapTransactions',
    ['   '], null));
  add(w8c('w8c-tx-swap-validation-nonstring-pair', 'tx', 'getSwapTransactions',
    [123], null));
  add(w8c('w8c-tx-swap-limit-301', 'tx', 'getSwapTransactions',
    ['p', 301], null));
  add(w8c('w8c-tx-swap-sort-bad', 'tx', 'getSwapTransactions',
    ['p', 10, null, null, 'up'], null));
  add(w8c('w8c-tx-swap-result-null', 'tx', 'getSwapTransactions',
    ['p'], w8Resp('null')));
  add(w8c('w8c-tx-swap-data-null', 'tx', 'getSwapTransactions',
    ['p'], w8Resp({ data: null })));
  add(w8c('w8c-tx-swap-data-txs-nonarray', 'tx', 'getSwapTransactions',
    ['p'], w8Resp({ data: { txs: {} } })));
  add(w8c('w8c-tx-swap-data-object', 'tx', 'getSwapTransactions',
    ['p'], w8Resp({ data: { foo: 1 } })));
  add(w8c('w8c-tx-swap-data-array', 'tx', 'getSwapTransactions',
    ['p'], w8Resp({ data: [swapTx] })));
  // getLiquidityTransactions
  add(w8c('w8c-tx-liquidity-full', 'tx', 'getLiquidityTransactions',
    ['pair_fo-bsc', 200, 0, null, 'desc', 'removeLiquidity'],
    w8Resp({ data: { txs: [liqTx, null] } })));
  add(w8c('w8c-tx-liquidity-defaults', 'tx', 'getLiquidityTransactions',
    ['p'], w8Resp({ data: { txs: [] } })));
  add(w8c('w8c-tx-liquidity-type-empty', 'tx', 'getLiquidityTransactions',
    ['p', 10, null, null, 'asc', ''], w8Resp({ data: { txs: [] } })));
  add(w8c('w8c-tx-liquidity-type-null', 'tx', 'getLiquidityTransactions',
    ['p', 10, null, null, 'asc', null], w8Resp({ data: { txs: [] } })));
  add(w8c('w8c-tx-liquidity-type-invalid', 'tx', 'getLiquidityTransactions',
    ['p', 10, null, null, 'asc', 'bad'], null));
  add(w8c('w8c-tx-liquidity-limit-301', 'tx', 'getLiquidityTransactions',
    ['p', 301], null));
  add(w8c('w8c-tx-liquidity-sort-bad', 'tx', 'getLiquidityTransactions',
    ['p', 10, null, null, 'up'], null));
  add(w8c('w8c-tx-liquidity-pairid-bad', 'tx', 'getLiquidityTransactions',
    [''], null));
  add(w8c('w8c-tx-liquidity-data-array', 'tx', 'getLiquidityTransactions',
    ['p'], w8Resp({ data: [liqTx] })));
  // getAddressTransactions
  add(w8c('w8c-tx-address-full', 'tx', 'getAddressTransactions',
    [' 0xW ', ' bsc ', ' 0xT ', 0, 0, 50, 'lid'],
    w8Resp({ data: [addrTx, null], has_more: true, next_cursor: 'c' })));
  add(w8c('w8c-tx-address-defaults', 'tx', 'getAddressTransactions',
    ['w', 'bsc', 't'], w8Resp({ data: [] })));
  add(w8c('w8c-tx-address-truthy-filters', 'tx', 'getAddressTransactions',
    ['w', 'bsc', 't', '1', '2', 100, 'lid'], w8Resp({ data: [] })));
  add(w8c('w8c-tx-address-has-more-falsy', 'tx', 'getAddressTransactions',
    ['w', 'bsc', 't'], w8Resp({ data: [], has_more: 0, next_cursor: '' })));
  add(w8c('w8c-tx-address-validation-wallet', 'tx', 'getAddressTransactions',
    ['', 'bsc', 't'], null));
  add(w8c('w8c-tx-address-validation-chain', 'tx', 'getAddressTransactions',
    ['w', '  ', 't'], null));
  add(w8c('w8c-tx-address-validation-token', 'tx', 'getAddressTransactions',
    ['w', 'bsc', 123], null));
  add(w8c('w8c-tx-address-pagesize-101', 'tx', 'getAddressTransactions',
    ['w', 'bsc', 't', null, null, 101], null));
  add(w8c('w8c-tx-address-data-object', 'tx', 'getAddressTransactions',
    ['w', 'bsc', 't'], w8Resp({ data: {} }), { jsOnly: true }));
  add(w8c('w8c-tx-address-data-string', 'tx', 'getAddressTransactions',
    ['w', 'bsc', 't'], w8Resp({ data: 'ab' })));
  add(w8c('w8c-tx-address-missing-args', 'tx', 'getAddressTransactions',
    [], null));
  return cases;
}

function buildW8ClientKlineCases() {
  const cases = [];
  const add = (c) => cases.push(c);
  add(w8c('w8c-kline-data-ok', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 5, 1000], w8Resp({ data: { points: [[1, 2, 3, 4, 5, 6]], total_count: 3, interval: 5, target_token_id: 'other' } })));
  add(w8c('w8c-kline-data-defaults', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc'], w8Resp({ data: {} })));
  add(w8c('w8c-kline-data-interval-1', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 1], w8Resp({ data: { total_count: 0, interval: 0, target_token_id: '' } })));
  add(w8c('w8c-kline-data-interval-15', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 15, 100], w8Resp({ data: {} })));
  add(w8c('w8c-kline-data-interval-30', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 30, 100], w8Resp({ data: {} })));
  add(w8c('w8c-kline-data-interval-60', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 60, 100], w8Resp({ data: {} })));
  add(w8c('w8c-kline-data-interval-0', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 0], null));
  add(w8c('w8c-kline-data-interval-61', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 61], null));
  add(w8c('w8c-kline-data-interval-string-5', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', '5'], null));
  add(w8c('w8c-kline-data-interval-2', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 2], null));
  add(w8c('w8c-kline-data-interval-null', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', null], null));
  add(w8c('w8c-kline-data-limit-1001', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 1, 1001], null));
  add(w8c('w8c-kline-data-limit-string-1001', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc', 1, '1001'], null));
  add(w8c('w8c-kline-data-tokenid-empty', 'kline', 'getKlineDataByToken',
    [''], null));
  add(w8c('w8c-kline-data-tokenid-whitespace', 'kline', 'getKlineDataByToken',
    ['   '], null));
  add(w8c('w8c-kline-data-tokenid-number', 'kline', 'getKlineDataByToken',
    [123], null));
  add(w8c('w8c-kline-data-result-null', 'kline', 'getKlineDataByToken',
    ['0xaa-bsc'], w8Resp('null'), { jsOnly: true }));
  add(w8c('w8c-kline-latest-ok', 'kline', 'getLatestPriceByToken',
    ['0xaa-bsc'], w8Resp({ data: { points: [[1700000000, 1, 2, 0.5, 1.5, 100]] } })));
  add(w8c('w8c-kline-latest-short-array', 'kline', 'getLatestPriceByToken',
    ['0xaa-bsc'], w8Resp({ data: { points: [[100, 1]] } })));
  add(w8c('w8c-kline-latest-empty', 'kline', 'getLatestPriceByToken',
    ['0xaa-bsc'], w8Resp({ data: { points: [] } })));
  add(w8c('w8c-kline-latest-missing', 'kline', 'getLatestPriceByToken',
    ['0xaa-bsc'], w8Resp({ data: {} })));
  add(w8c('w8c-kline-latest-null-point', 'kline', 'getLatestPriceByToken',
    ['0xaa-bsc'], w8Resp({ data: { points: [null] } }), { jsOnly: true }));
  add(w8c('w8c-kline-latest-string-points', 'kline', 'getLatestPriceByToken',
    ['0xaa-bsc'], w8Resp({ data: { points: 'ab' } })));
  add(w8c('w8c-kline-latest-tokenid-empty', 'kline', 'getLatestPriceByToken',
    [''], null));
  add(w8c('w8c-kline-latest-tokenid-number', 'kline', 'getLatestPriceByToken',
    [123], null));
  return cases;
}

function buildW8ClientWalletCases() {
  const pnlData = {
    account_address: '0xAcc', token_address: '0xTokAcc',
    total_purchased_usd: '100.5', total_purchase_amount: '50', total_purchase: '3',
    average_purchase_price_usd: '2.01', max_single_purchase_usd: '60',
    total_sold_usd: '80.25', total_sold_amount: '40', total_sold: '2',
    average_sold_price_usd: '2.0', max_single_sold_usd: '50',
    first_purchase_time: '2026-12-01T00:00:00Z', first_sold_time: '',
    last_purchase_time: '2026-12-02T00:00:00Z', last_sold_time: null, profit_realized: '12.5',
  };
  const walletInfoData = {
    total_balance: '123.45', total_win_ratio: '0.6', total_profit: '50', total_profit_ratio: '0.4',
    main_token_price: '600', main_token_symbol: 'BNB', total_purchase: '10', total_sold: '4',
    wallet_age: '30', wallet_chain_info: [{ chain: 'bsc', balance: '1' }],
  };
  const walletTokenFull = {
    token: '0xaa', chain: 'bsc', logo_url: 'https://logo', symbol: 'AAA', risk_level: '2',
    risk_score: '5', last_txn_time: '1700000100', total_profit: '12.5', total_profit_ratio: '0.5',
    unrealized_profit: '3', realized_profit: '9.5', balance_amount: '100', balance_usd: '20',
    total_purchase_usd: '10', average_purchase_price_usd: '0.1', total_sold_usd: '5',
    average_sold_price_usd: '0.2', total_transfer_in_amount: '1', total_transfer_out_amount: '2',
    total_purchase: '3', total_sold: '1', main_token_price: '600', main_token_symbol: 'BNB',
    current_price_usd: '0.2',
  };
  const smartWalletFull = {
    wallet_address: '0xSW', tag: 'smart', extra_info: { a: 1 }, tag_items: ['x'],
    chain: 'bsc', total_trades: '20', buy_trades: 10, sell_trades: 10,
    token_profit_rate: '0.5', total_profit: '100.5', total_profit_rate: '0.7',
    total_volume: '1000', total_purchase: '600', total_sold: '400',
    profit_above_900_percent_num: '2', profit_300_500_percent_num: 1,
    profit_500_900_percent_num: 0, profit_300_900_percent_num: 0,
    profit_100_300_percent_num: 3, profit_10_100_percent_num: 4,
    profit_neg10_10_percent_num: 0, profit_neg50_neg10_percent_num: 0,
    profit_neg100_neg50_percent_num: 0, last_trade_time: '1700000200', remark: 'r',
  };
  const cases = [];
  const add = (c) => cases.push(c);
  // getWalletPnL
  add(w8c('w8c-wallet-pnl-full', 'wallet', 'getWalletPnL',
    [' 0xW ', ' bsc ', ' 0xT ', 0, null, 50, 'lid'], w8Resp({ data: pnlData })));
  add(w8c('w8c-wallet-pnl-defaults', 'wallet', 'getWalletPnL',
    ['w', 'bsc', 't'], w8Resp({ data: {} })));
  add(w8c('w8c-wallet-pnl-minus-one-null-lastid', 'wallet', 'getWalletPnL',
    ['w', 'bsc', 't', -1, null, 100, null], w8Resp({ data: {} })));
  add(w8c('w8c-wallet-pnl-string-minus-one', 'wallet', 'getWalletPnL',
    ['w', 'bsc', 't', '-1', '0'], w8Resp({ data: {} })));
  add(w8c('w8c-wallet-pnl-empty-lastid', 'wallet', 'getWalletPnL',
    ['w', 'bsc', 't', -1, -1, 100, ''], w8Resp({ data: {} })));
  add(w8c('w8c-wallet-pnl-weird-data', 'wallet', 'getWalletPnL',
    ['w', 'bsc', 't'], w8Resp({ data: {
      wallet_address: '0xFallback', total_purchase: 'abc', total_sold: '--',
      total_purchased_usd: 'abc', profit_realized: '12', max_single_sold_usd: 0,
    } })));
  add(w8c('w8c-wallet-pnl-validation-wallet-empty', 'wallet', 'getWalletPnL',
    ['', 'bsc', 't'], null));
  add(w8c('w8c-wallet-pnl-validation-wallet-whitespace', 'wallet', 'getWalletPnL',
    ['  ', 'bsc', 't'], null));
  add(w8c('w8c-wallet-pnl-validation-wallet-nonstring', 'wallet', 'getWalletPnL',
    [123, 'bsc', 't'], null));
  add(w8c('w8c-wallet-pnl-validation-chain', 'wallet', 'getWalletPnL',
    ['w', '', 't'], null));
  add(w8c('w8c-wallet-pnl-validation-token', 'wallet', 'getWalletPnL',
    ['w', 'bsc', null], null));
  add(w8c('w8c-wallet-pnl-result-null', 'wallet', 'getWalletPnL',
    ['w', 'bsc', 't'], w8Resp('null'), { jsOnly: true }));
  // getWalletInfo
  add(w8c('w8c-wallet-info-full', 'wallet', 'getWalletInfo',
    [' 0xW ', ' bsc '], w8Resp({ data: walletInfoData })));
  add(w8c('w8c-wallet-info-defaults', 'wallet', 'getWalletInfo',
    ['w', 'bsc'], w8Resp({ data: {} })));
  add(w8c('w8c-wallet-info-validation-wallet', 'wallet', 'getWalletInfo',
    ['', 'bsc'], null));
  add(w8c('w8c-wallet-info-validation-wallet-nonstring', 'wallet', 'getWalletInfo',
    [123, 'bsc'], null));
  add(w8c('w8c-wallet-info-validation-chain', 'wallet', 'getWalletInfo',
    ['w', '  '], null));
  add(w8c('w8c-wallet-info-validation-chain-nonstring', 'wallet', 'getWalletInfo',
    ['w', 123], null));
  add(w8c('w8c-wallet-info-result-null', 'wallet', 'getWalletInfo',
    ['w', 'bsc'], w8Resp('null'), { jsOnly: true }));
  // getWalletTokens
  add(w8c('w8c-wallet-tokens-full', 'wallet', 'getWalletTokens',
    ['w', 'bsc'], w8Resp({ data: [walletTokenFull, null, {}] })));
  add(w8c('w8c-wallet-tokens-custom', 'wallet', 'getWalletTokens',
    ['w', 'bsc', 'balance_usd', 'asc', true, true, 50, 2], w8Resp({ data: [] })));
  add(w8c('w8c-wallet-tokens-null-defaults', 'wallet', 'getWalletTokens',
    ['w', 'bsc', null, null, null, null, null, null], w8Resp({ data: [] })));
  add(w8c('w8c-wallet-tokens-validation-wallet', 'wallet', 'getWalletTokens',
    ['', 'bsc'], null));
  add(w8c('w8c-wallet-tokens-validation-wallet-nonstring', 'wallet', 'getWalletTokens',
    [false, 'bsc'], null));
  add(w8c('w8c-wallet-tokens-validation-chain', 'wallet', 'getWalletTokens',
    ['w', ''], null));
  add(w8c('w8c-wallet-tokens-validation-chain-nonstring', 'wallet', 'getWalletTokens',
    ['w', 1], null));
  add(w8c('w8c-wallet-tokens-data-object', 'wallet', 'getWalletTokens',
    ['w', 'bsc'], w8Resp({ data: {} }), { jsOnly: true }));
  add(w8c('w8c-wallet-tokens-data-string', 'wallet', 'getWalletTokens',
    ['w', 'bsc'], w8Resp({ data: 'ab' })));
  add(w8c('w8c-wallet-tokens-result-null', 'wallet', 'getWalletTokens',
    ['w', 'bsc'], w8Resp('null'), { jsOnly: true }));
  // getSmartWallets
  add(w8c('w8c-wallet-smart-full', 'wallet', 'getSmartWallets',
    [' bsc ', 'total_profit', 'desc'], w8Resp({ data: [smartWalletFull, null, {}] })));
  add(w8c('w8c-wallet-smart-defaults', 'wallet', 'getSmartWallets',
    ['bsc'], w8Resp({ data: [] })));
  add(w8c('w8c-wallet-smart-custom', 'wallet', 'getSmartWallets',
    ['bsc', 'win_rate', 'asc'], w8Resp({ data: [] })));
  add(w8c('w8c-wallet-smart-validation-chain-empty', 'wallet', 'getSmartWallets',
    [''], null));
  add(w8c('w8c-wallet-smart-validation-chain-whitespace', 'wallet', 'getSmartWallets',
    ['  '], null));
  add(w8c('w8c-wallet-smart-validation-chain-nonstring', 'wallet', 'getSmartWallets',
    [123], null));
  add(w8c('w8c-wallet-smart-data-object', 'wallet', 'getSmartWallets',
    ['bsc'], w8Resp({ data: {} }), { jsOnly: true }));
  add(w8c('w8c-wallet-smart-result-null', 'wallet', 'getSmartWallets',
    ['bsc'], w8Resp('null'), { jsOnly: true }));
  return cases;
}

// ── wallet_analysis_service.json (service scenarios) ───────────────────────
const W8_TOKD = '0x' + 'd'.repeat(40);
const W8_KEY_ENV = { AVE_API_KEY: 'w8-ave-key' };
const W8_KEY_NULL = { AVE_API_KEY: null };

function w8sDetail(launchAt, mainPair, pairs) {
  return w8Resp({ data: { token: { launch_at: launchAt === undefined ? 0 : launchAt, main_pair: mainPair || '' }, pairs: pairs || [] } });
}
function w8sSwap(txs) {
  return w8Resp({ data: { txs } });
}
function w8sMatched(path, stub) {
  return Object.assign({ match: { path } }, stub);
}

function buildW8ServiceCases() {
  const cases = [];
  const add = (c) => cases.push(c);
  const base = (id, kind, input, extra = {}) => Object.assign({ id, kind, input, env: W8_KEY_NULL }, extra);

  // labels (5 rules + config overrides + edge/error cases)
  add(base('w8s-label-empty-categories', 'label', { categories: {} }));
  add(base('w8s-label-zero-counts', 'label', { categories: { fake_pump: 0, no_user: 0, low_quality: 0, mid_quality: 0, high_quality: 0 } }));
  add(base('w8s-label-no-fake', 'label', { categories: { no_user: 5, low_quality: 2, high_quality: 1 } }));
  add(base('w8s-label-pure-ratio-08', 'label', { categories: { fake_pump: 4, no_user: 1 } }));
  add(base('w8s-label-heavy-mixed', 'label', { categories: { fake_pump: 3, no_user: 1 } }));
  add(base('w8s-label-heavy-mixed-high-quality', 'label', { categories: { fake_pump: 3, low_quality: 1, mid_quality: 1 } }));
  add(base('w8s-label-light-mixed', 'label', { categories: { fake_pump: 2, no_user: 3 } }));
  add(base('w8s-label-single-attempt', 'label', { categories: { fake_pump: 1, no_user: 9 } }));
  add(base('w8s-label-override-pure-threshold', 'label', { categories: { fake_pump: 1, no_user: 1 }, config: { pureFakePumpThreshold: 0.5 } }));
  add(base('w8s-label-override-min-count', 'label', { categories: { fake_pump: 2, no_user: 3 }, config: { minFakePumpCount: 2, mixedFakePumpThreshold: 0.3 } }));
  add(base('w8s-label-override-single-threshold', 'label', { categories: { fake_pump: 2, no_user: 3 }, config: { minFakePumpCount: 4, singleAttemptThreshold: 2 } }));
  add(base('w8s-label-config-null', 'label', { categories: { fake_pump: 1, no_user: 9 }, config: null }));
  add(base('w8s-label-config-string-threshold', 'label', { categories: { fake_pump: 1, no_user: 1 }, config: { pureFakePumpThreshold: '0.5' } }));
  add(base('w8s-label-null-categories', 'label', { categories: null }));
  add(base('w8s-label-missing-categories', 'label', {}));
  add(base('w8s-label-falsy-pure-zero', 'label', { categories: { fake_pump: 1, no_user: 1 }, config: { pureFakePumpThreshold: 0 } }));
  add(base('w8s-label-falsy-pure-null', 'label', { categories: { fake_pump: 1, no_user: 1 }, config: { pureFakePumpThreshold: null } }));
  add(base('w8s-label-falsy-mixed-zero', 'label', { categories: { fake_pump: 2, no_user: 4 }, config: { minFakePumpCount: 1, mixedFakePumpThreshold: 0 } }));
  add(base('w8s-label-falsy-mixed-false', 'label', { categories: { fake_pump: 2, no_user: 4 }, config: { minFakePumpCount: 1, mixedFakePumpThreshold: false } }));
  add(base('w8s-label-string-counts-add', 'label', { categories: { fake_pump: '2', no_user: '3' } }));
  add(base('w8s-label-nan-ratio', 'label', { categories: { fake_pump: '0', no_user: 0 } }));

  // syncToWallets modes + final state + errors
  const syncProfiles = [
    w8Profile({ wallet_address: W8_WA, label: 'pump_group', label_reason: 'r1' }),
    w8Profile({ id: 'p2', wallet_address: W8_WB, label: 'good_holder', label_reason: 'r2' }),
  ];
  add(base('w8s-sync-default-upsert', 'sync', {},
    { state: { wallet_profiles: syncProfiles, wallets: [w8Wallet({ id: 'w1', address: W8_WA })] } }));
  add(base('w8s-sync-insert-skip-existing', 'sync', { mode: 'insert' },
    { state: { wallet_profiles: syncProfiles, wallets: [w8Wallet({ id: 'w1', address: W8_WA })] } }));
  add(base('w8s-sync-insert-error-no-count', 'sync', { mode: 'insert' },
    { state: { wallet_profiles: [syncProfiles[1]], wallets: [] }, errors: { 'wallets.insert': { message: 'ins boom' } } }));
  add(base('w8s-sync-update-no-rows-updated', 'sync', { mode: 'update' },
    { state: { wallet_profiles: syncProfiles, wallets: [] } }));
  add(base('w8s-sync-update-error-sequence', 'sync', { mode: 'update' },
    { state: { wallet_profiles: syncProfiles, wallets: [w8Wallet({ id: 'w1', address: W8_WA }), w8Wallet({ id: 'w2', address: W8_WB })] },
      errors: { 'wallets.update': [null, { message: 'upd boom' }] } }));
  add(base('w8s-sync-unknown-mode-upsert', 'sync', { mode: 'weird' },
    { state: { wallet_profiles: [syncProfiles[1]], wallets: [] } }));
  add(base('w8s-sync-null-mode-upsert', 'sync', { mode: null },
    { state: { wallet_profiles: [syncProfiles[1]], wallets: [] } }));
  add(base('w8s-sync-upsert-update-error-still-counts', 'sync', { mode: 'upsert' },
    { state: { wallet_profiles: [syncProfiles[0]], wallets: [w8Wallet({ id: 'w1', address: W8_WA })] },
      errors: { 'wallets.update': { message: 'upd boom' } } }));
  add(base('w8s-sync-upsert-insert-error-still-counts', 'sync', { mode: 'upsert' },
    { state: { wallet_profiles: [syncProfiles[1]], wallets: [] }, errors: { 'wallets.insert': { message: 'ins boom' } } }));
  add(base('w8s-sync-select-error', 'sync', { mode: 'upsert' },
    { state: {}, errors: { 'wallet_profiles.select': { message: 'sync sel boom' } } }));

  // getAnnotatedTokens pagination/delays/errors
  const exps11 = [];
  for (let i = 1; i <= 11; i++) {
    exps11.push(w8Exp({
      id: 'exp-w8-batch-' + i,
      experiment_name: 'Batch ' + i,
      created_at: `2026-12-${String(32 - i).padStart(2, '0')}T00:00:00.000Z`,
    }));
  }
  add(base('w8s-annotated-all-batch-delays', 'annotated', { experimentId: null }, {
    state: {
      experiments: exps11,
      experiment_tokens: [
        w8ExpTok({ experiment_id: 'exp-w8-batch-1', token_address: W8_TOKA }),
        w8ExpTok({ experiment_id: 'exp-w8-batch-11', token_address: W8_TOKB, token_symbol: 'BBB' }),
      ],
    },
  }));
  add(base('w8s-annotated-single-experiment-no-delay', 'annotated', { experimentId: W8_EXP1 }, {
    state: {
      experiments: [w8Exp()],
      experiment_tokens: [
        w8ExpTok({ token_address: W8_TOKA }),
        w8ExpTok({ token_address: W8_TOKA, human_judges: { category: 'low_quality' } }),
        w8ExpTok({ token_address: W8_TOKC, token_symbol: null, blockchain: null, human_judges: { category: 'no_user', note: 'n' } }),
        w8ExpTok({ token_address: W8_TOKB, human_judges: { category: '' } }),
      ],
    },
  }));
  add(base('w8s-annotated-experiments-error', 'annotated', { experimentId: null }, {
    state: {}, errors: { 'experiments.select': { message: 'batch exp boom' } },
  }));
  add(base('w8s-annotated-57014-partial', 'annotated', { experimentId: null }, {
    state: { experiments: [w8Exp()] },
    responses: { 'experiment_tokens.select': { synthetic: { page_sizes: [100], row: w8ExpTok(), count: 100 } } },
    errors: { 'experiment_tokens.select': [null, { code: '57014', message: 'timeout' }] },
  }));
  add(base('w8s-annotated-token-error-swallowed', 'annotated', { experimentId: null }, {
    state: { experiments: [w8Exp()], experiment_tokens: [w8ExpTok()] },
    errors: { 'experiment_tokens.select': { message: 'tok err' } },
  }));
  add(base('w8s-annotated-token-pagination-synthetic', 'annotated', { experimentId: null }, {
    state: { experiments: [w8Exp()] },
    responses: { 'experiment_tokens.select': { synthetic: { page_sizes: [100, 1], row: w8ExpTok() } } },
  }));
  add(base('w8s-annotated-empty-experiments', 'annotated', { experimentId: null }, { state: {} }));

  // getAvailableExperiments
  add(base('w8s-experiments-ok', 'experiments', {}, {
    state: {
      experiments: [
        w8Exp({ created_at: '2026-12-21T00:00:00.000Z' }),
        w8Exp({ id: W8_EXP2, experiment_name: 'Exp Two', created_at: '2026-12-20T00:00:00.000Z' }),
      ],
      experiment_tokens: [w8ExpTok(), w8ExpTok({ experiment_id: W8_EXP2, token_address: W8_TOKB })],
    },
    errors: { 'experiment_tokens.count_head': [null, { message: 'cnt boom' }] },
  }));

  // getEarlyTraders
  const tok = '0xtok';
  add(base('w8s-early-no-key', 'early_traders', { token_address: tok }, { state: {}, env: W8_KEY_NULL, stubs: [] }));
  add(base('w8s-early-missing-launch-at', 'early_traders', { token_address: tok }, {
    state: {}, env: W8_KEY_ENV,
    stubs: [w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(0))],
  }));
  add(base('w8s-early-platform-db-fourmeme', 'early_traders', { token_address: tok }, {
    state: { experiment_tokens: [{ token_address: tok, chain: 'bsc', platform: 'fourmeme' }] },
    env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, 'ignored_pair')),
      w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8sSwap([
        { sender_address: '0xABC' }, { wallet_address: '0xDEF' },
        { sender_address: '0xAbC' }, { sender_address: '', wallet_address: '0xDDD' },
      ])),
    ],
  }));
  add(base('w8s-early-platform-db-error-mainpair-flap', 'early_traders', { token_address: tok }, {
    state: { experiment_tokens: [{ token_address: tok, chain: 'bsc', platform: 'fourmeme' }] },
    errors: { 'experiment_tokens.select': { message: 'platform db boom' } },
    env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '0xpair_iportal')),
      w8sMatched('/v2/txs/swap/0xtok_iportal-bsc', w8sSwap([{ sender_address: '0xF1' }])),
    ],
  }));
  add(base('w8s-early-mainpair-fo-no-db', 'early_traders', { token_address: tok }, {
    state: {}, env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '0xpair_fo')),
      w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8sSwap([{ sender_address: '0xF2' }])),
    ],
  }));
  add(base('w8s-early-pairs-fallback-iportal', 'early_traders', { token_address: tok }, {
    state: {}, env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '', [{ pair: '0xpair_iportal' }])),
      w8sMatched('/v2/txs/swap/0xtok_iportal-bsc', w8sSwap([{ sender_address: '0xF3' }])),
    ],
  }));
  add(base('w8s-early-default-fourmeme-weird-mainpair', 'early_traders', { token_address: tok }, {
    state: {}, env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, 'custompair')),
      w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8sSwap([{ sender_address: '0xF4' }])),
    ],
  }));
  add(base('w8s-early-nonfourmeme-mainpair', 'early_traders', { token_address: tok }, {
    state: { experiment_tokens: [{ token_address: tok, chain: 'bsc', platform: 'gang' }] },
    env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '0xcustom')),
      w8sMatched('/v2/txs/swap/0xcustom-bsc', w8sSwap([{ sender_address: '0xF5' }])),
    ],
  }));
  add(base('w8s-early-nonfourmeme-no-mainpair', 'early_traders', { token_address: tok }, {
    state: { experiment_tokens: [{ token_address: tok, chain: 'bsc', platform: 'gang' }] },
    env: W8_KEY_ENV,
    stubs: [w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '', []))],
  }));
  const page300LastTime = Array.from({ length: 300 }, (_, i) => (
    i === 299 ? { sender_address: '0xP2', tx_time: 1700000100 } : {}
  ));
  add(base('w8s-early-swap-pagination-2pages', 'early_traders', { token_address: tok }, {
    state: {}, env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '0xpair_fo')),
      w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8sSwap(page300LastTime)),
      w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8sSwap([{ sender_address: '0xP3' }])),
    ],
  }));
  add(base('w8s-early-swap-empty-first-page', 'early_traders', { token_address: tok }, {
    state: {}, env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '0xpair_fo')),
      w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8sSwap([])),
    ],
  }));
  const page300P1 = Array.from({ length: 300 }, (_, i) => (
    i === 299 ? { sender_address: '0xP1', tx_time: 1700000050 } : {}
  ));
  add(base('w8s-early-swap-error-second-page-discards', 'early_traders', { token_address: tok }, {
    state: {}, env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '0xpair_fo')),
      w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8sSwap(page300P1)),
      w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8Resp({ message: 'swap boom' }, 500)),
    ],
  }));
  const maxPageStubs = [w8sMatched('/v2/tokens/0xtok-bsc', w8sDetail(1700000000, '0xpair_fo'))];
  for (let i = 0; i < 10; i++) {
    maxPageStubs.push(w8sMatched('/v2/txs/swap/0xtok_fo-bsc', w8sSwap(Array.from({ length: 300 }, () => ({})))));
  }
  add(base('w8s-early-swap-max-10-pages', 'early_traders', { token_address: tok }, {
    state: {}, env: W8_KEY_ENV, stubs: maxPageStubs,
  }));
  add(base('w8s-early-chain-param', 'early_traders', { token_address: tok, chain: 'eth' }, {
    state: {}, env: W8_KEY_ENV,
    stubs: [
      w8sMatched('/v2/tokens/0xtok-eth', w8sDetail(1700000000, '0xpair_fo')),
      w8sMatched('/v2/txs/swap/0xtok_fo-eth', w8sSwap([{ sender_address: '0xE1' }])),
    ],
  }));

  // generateProfiles lifecycle
  add(base('w8s-gen-empty-tokens', 'generate_profiles', { taskId: 'task-1' }, {
    state: { experiments: [] },
  }));
  add(base('w8s-gen-delete-error-ignored', 'generate_profiles', { taskId: 'task-2' }, {
    state: { experiments: [] },
    errors: { 'wallet_profiles.delete': { message: 'del boom' } },
  }));
  add(base('w8s-gen-experiments-error', 'generate_profiles', { taskId: 'task-3' }, {
    state: {},
    errors: { 'experiments.select': { message: 'experiments boom' } },
  }));
  add(base('w8s-gen-success-4-tokens', 'generate_profiles', { taskId: 'task-4' }, {
    state: {
      experiments: [w8Exp()],
      experiment_tokens: [
        w8ExpTok({ token_address: W8_TOKA, token_symbol: 'AAA', blockchain: 'bsc', platform: 'fourmeme', human_judges: { category: 'fake_pump' } }),
        w8ExpTok({ token_address: W8_TOKB, token_symbol: 'BBB', blockchain: 'bsc', platform: 'fourmeme', human_judges: { category: 'no_user' } }),
        w8ExpTok({ token_address: W8_TOKC, token_symbol: 'CCC', blockchain: 'bsc', platform: 'fourmeme', human_judges: { category: 'fake_pump' } }),
        w8ExpTok({ token_address: W8_TOKD, token_symbol: 'DDD', blockchain: 'bsc', platform: 'fourmeme', human_judges: { category: 'low_quality' } }),
      ],
    },
    env: W8_KEY_ENV,
    stubs: [
      w8sMatched(`/v2/tokens/${W8_TOKA}-bsc`, w8sDetail(1700000000, '')),
      w8sMatched(`/v2/txs/swap/${W8_TOKA}_fo-bsc`, w8sSwap([{ sender_address: '0xW1' }, { sender_address: '0xW2' }])),
      w8sMatched(`/v2/tokens/${W8_TOKB}-bsc`, w8sDetail(1700000000, '')),
      w8sMatched(`/v2/txs/swap/${W8_TOKB}_fo-bsc`, w8sSwap([{ sender_address: '0xW2' }, { sender_address: '0xW3' }])),
      w8sMatched(`/v2/tokens/${W8_TOKC}-bsc`, w8sDetail(1700000000, '')),
      w8sMatched(`/v2/txs/swap/${W8_TOKC}_fo-bsc`, w8sSwap([{ sender_address: '0xW1' }])),
      w8sMatched(`/v2/tokens/${W8_TOKD}-bsc`, w8sDetail(1700000000, '')),
      w8sMatched(`/v2/txs/swap/${W8_TOKD}_fo-bsc`, w8sSwap([])),
    ],
  }));
  add(base('w8s-gen-single-token-ave-error-empty', 'generate_profiles', { taskId: 'task-5' }, {
    state: {
      experiments: [w8Exp()],
      experiment_tokens: [w8ExpTok({ token_address: W8_TOKA, human_judges: { category: 'fake_pump' } })],
    },
    env: W8_KEY_ENV,
    stubs: [w8sMatched(`/v2/tokens/${W8_TOKA}-bsc`, w8Resp({ message: 'detail boom' }, 500))],
  }));
  add(base('w8s-gen-save-error-ignored', 'generate_profiles', { taskId: 'task-6' }, {
    state: {
      experiments: [w8Exp()],
      experiment_tokens: [w8ExpTok({ token_address: W8_TOKA, platform: 'fourmeme', human_judges: { category: 'fake_pump' } })],
    },
    env: W8_KEY_ENV,
    stubs: [
      w8sMatched(`/v2/tokens/${W8_TOKA}-bsc`, w8sDetail(1700000000, '')),
      w8sMatched(`/v2/txs/swap/${W8_TOKA}_fo-bsc`, w8sSwap([{ sender_address: '0xW1' }])),
    ],
    errors: { 'wallet_profiles.upsert': { message: 'upsert boom' } },
  }));
  const sixTokens = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map((t) => '0x' + t.toLowerCase().repeat(20));
  add(base('w8s-gen-batch-delay-and-progress-85', 'generate_profiles', { taskId: 'task-7' }, {
    state: {
      experiments: [w8Exp()],
      experiment_tokens: sixTokens.map((addr, i) => w8ExpTok({
        token_address: addr, token_symbol: 'S' + i, blockchain: 'bsc',
        human_judges: { category: 'fake_pump' },
      })),
    },
    env: W8_KEY_ENV,
    stubs: sixTokens.map((addr) => w8sMatched(`/v2/tokens/${addr}-bsc`, w8sDetail(0))),
  }));
  add(base('w8s-gen-blockchain-first-token-chain', 'generate_profiles', { taskId: 'task-8' }, {
    state: {
      experiments: [w8Exp()],
      experiment_tokens: [
        w8ExpTok({ token_address: W8_TOKA, blockchain: 'polygon', platform: 'fourmeme', human_judges: { category: 'fake_pump' } }),
        w8ExpTok({ token_address: W8_TOKB, blockchain: 'bsc', platform: 'fourmeme', human_judges: { category: 'no_user' } }),
      ],
    },
    env: W8_KEY_ENV,
    stubs: [
      w8sMatched(`/v2/tokens/${W8_TOKA}-polygon`, w8sDetail(1700000000, '')),
      w8sMatched(`/v2/txs/swap/${W8_TOKA}_fo-polygon`, w8sSwap([{ sender_address: '0xW1' }])),
      w8sMatched(`/v2/tokens/${W8_TOKB}-bsc`, w8sDetail(1700000000, '')),
      w8sMatched(`/v2/txs/swap/${W8_TOKB}_fo-bsc`, w8sSwap([{ sender_address: '0xW2' }])),
    ],
  }));
  const manyTxs = Array.from({ length: 101 }, (_, i) => ({
    sender_address: '0x' + String(i).padStart(40, '0'),
  }));
  add(base('w8s-gen-save-batch-100-delay', 'generate_profiles', { taskId: 'task-9' }, {
    state: {
      experiments: [w8Exp()],
      experiment_tokens: [w8ExpTok({ token_address: W8_TOKA, platform: 'fourmeme', human_judges: { category: 'fake_pump' } })],
    },
    env: W8_KEY_ENV,
    stubs: [
      w8sMatched(`/v2/tokens/${W8_TOKA}-bsc`, w8sDetail(1700000000, '')),
      w8sMatched(`/v2/txs/swap/${W8_TOKA}_fo-bsc`, w8sSwap(manyTxs)),
    ],
  }));
  return cases;
}

function recordW8() {
  assertBaselineClean();
  fs.mkdirSync(W8_OUT_DIR, { recursive: true });
  fs.mkdirSync(W8_CLIENT_DIR, { recursive: true });
  const counts = {};
  let ok = true;
  const docs = [
    w8RecordHttp('wallet_analysis.json', 'w8-wallet-analysis',
      'W8 wallet-analysis HTTP routes (token-count/experiments/profiles/labels/sync/stats; fake DB)', buildW8WalletAnalysisCases()),
    w8RecordHttp('ave_routes.json', 'w8-ave-routes',
      'W8 AVE proxy 17 endpoints: validation/error/timeout/no-key/malformed/query serialization (fake HTTP)', buildW8AveRouteCases()),
    w8RecordHttpBoot('w8_auth.json', 'w8-auth',
      'W8 API_TOKEN auth matrix (boot-time middleware; wallet-analysis + AVE routes/pages)', Object.assign({}, FAKE_DB_BOOT, { API_TOKEN: 'T' }), buildW8AuthCases()),
    w8RecordServiceFile(buildW8ServiceCases()),
  ];
  const clientDocs = [
    w8RecordClientFile('base_errors.json', 'w8-ave-client-base-errors',
      'Ave BaseAveAPI contract: headers/timeout/query/body/error matrix (stub HTTP)', buildW8ClientBaseCases()),
    w8RecordClientFile('token.json', 'w8-ave-client-token',
      'AveTokenAPI contract: platform/detail/prices/holders/contract-risk/search', buildW8ClientTokenCases()),
    w8RecordClientFile('tx.json', 'w8-ave-client-tx',
      'AveTxAPI contract: swap/liquidity/address query validation, fallbacks, safe coercions', buildW8ClientTxCases()),
    w8RecordClientFile('kline.json', 'w8-ave-client-kline',
      'AveKlineAPI contract: interval/limit validation, query, latest-price mapping', buildW8ClientKlineCases()),
    w8RecordClientFile('wallet.json', 'w8-ave-client-wallet',
      'AveWalletAPI contract: pnl/info/tokens/smart-wallets validation, query order, mapping', buildW8ClientWalletCases()),
  ];
  for (const doc of clientDocs) {
    counts['ave_client/' + doc.file] = doc.count;
    const target = path.join(W8_CLIENT_DIR, doc.file);
    if (CHECK_MODE) {
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== doc.content) {
        console.error(`fixture diff: w8/ave_client/${doc.file}`);
        ok = false;
      }
    } else {
      fs.writeFileSync(target, doc.content);
    }
  }
  for (const doc of docs) {
    counts[doc.file] = doc.count;
    const target = path.join(W8_OUT_DIR, doc.file);
    if (CHECK_MODE) {
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
      if (existing !== doc.content) {
        console.error(`fixture diff: w8/${doc.file}`);
        ok = false;
      }
    } else {
      fs.writeFileSync(target, doc.content);
    }
  }
  if (CHECK_MODE) {
    console.log(JSON.stringify({ ok, check: true, outDir: path.relative(ROOT, W8_OUT_DIR), counts }));
    if (!ok) process.exit(1);
  } else {
    console.log(JSON.stringify({ ok: true, outDir: path.relative(ROOT, W8_OUT_DIR), counts }));
  }
}


function parseSliceArg() {
  const i = process.argv.indexOf('--slice');
  if (i < 0 || i + 1 >= process.argv.length) return 'all';
  return process.argv[i + 1];
}

if (process.argv.includes('--child')) {
  runChild().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
} else if (process.argv.includes('--w2-oracle')) {
  try {
    runW2Oracle();
  } catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  }
} else if (process.argv.includes('--w3-oracle')) {
  try {
    runW3Oracle();
  } catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  }
} else if (process.argv.includes('--child-w2')) {
  runChildW2().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
} else if (process.argv.includes('--child-w7-pure')) {
  try {
    runChildW7Pure();
  } catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  }
} else if (process.argv.includes('--child-w8-routes')) {
  runChildW8Routes().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
} else if (process.argv.includes('--child-w8-client')) {
  runChildW8Client().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
} else if (process.argv.includes('--child-w8-service')) {
  runChildW8Service().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
} else if (process.argv.includes('--child-w4-service')) {
  runChildW4Service().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
} else if (process.argv.includes('--w4-oracle')) {
  runW4Oracle().then((summary) => {
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.ok) process.exit(1);
  }).catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
} else {
  const slice = parseSliceArg();
  try {
    if (slice === 'w1' || slice === 'all') record();
    if (slice === 'w2' || slice === 'all') recordW2();
    if (slice === 'w3' || slice === 'all') recordW3();
    if (slice === 'w4' || slice === 'all') recordW4();
    if (slice === 'w5' || slice === 'all') recordW5();
    if (slice === 'w6' || slice === 'all') recordW6();
    if (slice === 'w7' || slice === 'all') recordW7();
    if (slice === 'w8' || slice === 'all') recordW8();
  } catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  }
}
