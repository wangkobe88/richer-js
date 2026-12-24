#!/usr/bin/env node
'use strict';
/**
 * M6 W1 richer-web JS oracle fixture recorder (zero DB / zero external network).
 *
 * Usage:
 *   node scripts/rust-parity/record-web-fixtures.cjs
 *   node scripts/rust-parity/record-web-fixtures.cjs --check   # re-record in memory and verify bytes
 *
 * Records `rust/fixtures/web/w1/*.json` (schema `web-case/v1`) from the real JS
 * baseline (`src/web-server.js` at commit 093732b3) served on ephemeral
 * 127.0.0.1:0 inside isolated child processes (cwd = temp dir so dotenv/logs
 * never touch the repo). Date is frozen per case through a global Date shim;
 * Supabase env is fake and no DB route is exercised in W1.
 *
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
  const paths = ['src/web-server.js', 'src/web/templates', 'src/web/static'];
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

if (process.argv.includes('--child')) {
  runChild().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  });
} else {
  try {
    record();
  } catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
  }
}
