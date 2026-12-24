'use strict';
/**
 * M3-T13 daily tools JS oracle sandbox preload (`NODE_OPTIONS=--require this`).
 *
 * Works for:
 *  - `scripts/scan-copy-trade-clusters.cjs` run in repo ROOT: stubs dotenv +
 *    dbManager with an in-memory PostgREST-like client, fixes Date, captures
 *    stdout/stderr, intercepts fs under <ROOT>/data/offline-cache and
 *    <ROOT>/config/rosters as a virtual filesystem (never touches the repo).
 *  - `build-sybil-clusters.cjs` / `build-machine-wallets-roster.cjs` copied to
 *    a temp root: fixes Date, stubs dotenv/dbManager; the temp root writes go
 *    through real fs (recorder reads them afterwards).
 *
 * Zero DB / zero network.
 * Env:
 *   DAILY_SANDBOX_SPEC     input spec JSON ({clock, tables, queryErrors, alwaysError, files})
 *   DAILY_SANDBOX_CAPTURE  output capture JSON
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const zlib = require('zlib');

const SPEC = JSON.parse(fs.readFileSync(process.env.DAILY_SANDBOX_SPEC, 'utf8'));
const CAPTURE_PATH = process.env.DAILY_SANDBOX_CAPTURE;
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1767225600000;
const ROOT = path.resolve(__dirname, '..', '..');

const realWriteFileSync = fs.writeFileSync.bind(fs);
const realReadFileSync = fs.readFileSync.bind(fs);
const realExistsSync = fs.existsSync.bind(fs);
const realStatSync = fs.statSync.bind(fs);
const realMkdirSync = fs.mkdirSync.bind(fs);

const capture = { stdout: [], stderr: [], files: {}, queries: [] };
const virtualFiles = new Map();
let written = false;
function encodeVirtualFile(abs, buf) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  if (rel.endsWith('.gz') || (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b)) {
    try {
      return [rel, { encoding: 'gzip-payload', data: zlib.gunzipSync(buf).toString('utf8') }];
    } catch (_) {
      return [rel, { encoding: 'base64', data: buf.toString('base64') }];
    }
  }
  return [rel, { encoding: 'utf8', data: buf.toString('utf8') }];
}
function writeCapture() {
  if (written) return;
  written = true;
  const files = {};
  for (const [abs, buf] of virtualFiles.entries()) {
    const [rel, entry] = encodeVirtualFile(abs, buf);
    files[rel] = entry;
  }
  capture.files = files;
  try {
    realWriteFileSync(CAPTURE_PATH, JSON.stringify(capture));
  } catch (_) {
    /* ignore */
  }
}
process.on('exit', writeCapture);
process.on('uncaughtException', (e) => {
  capture.stderr.push(String(e));
  writeCapture();
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  capture.stderr.push(String(e));
  writeCapture();
  process.exit(1);
});

// ── console capture ──
console.log = (...args) => {
  capture.stdout.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
};
console.error = (...args) => {
  capture.stderr.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
};

// ── fixed Date ──
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() { return FIXED_NOW; }
}
globalThis.Date = FakeDate;

// ── virtual fs for repo targets (scan-copy script only) ──
const TARGET_DIRS = [
  path.join(ROOT, 'data', 'offline-cache'),
  path.join(ROOT, 'config', 'rosters'),
];
function norm(p) { return path.resolve(String(p)); }
function isTarget(p) {
  const abs = norm(p);
  return TARGET_DIRS.some((d) => abs === d || abs.startsWith(d + path.sep));
}
for (const [rel, entry] of Object.entries(SPEC.files || {})) {
  const abs = path.join(ROOT, rel);
  const buf = entry.encoding === 'base64'
    ? Buffer.from(entry.data, 'base64')
    : Buffer.from(String(entry.data), 'utf8');
  virtualFiles.set(abs, buf);
}
function enoent(abs) {
  const e = new Error(`ENOENT: no such file or directory, open '${abs}'`);
  e.code = 'ENOENT';
  return e;
}
fs.readFileSync = function (p, opts) {
  if (isTarget(p)) {
    const abs = norm(p);
    if (!virtualFiles.has(abs)) throw enoent(abs);
    const buf = virtualFiles.get(abs);
    const enc = typeof opts === 'string' ? opts : (opts && opts.encoding);
    return enc ? buf.toString(enc) : buf;
  }
  return realReadFileSync(p, opts);
};
fs.existsSync = function (p) {
  if (isTarget(p)) return virtualFiles.has(norm(p));
  return realExistsSync(p);
};
fs.writeFileSync = function (p, data, opts) {
  if (isTarget(p)) {
    const abs = norm(p);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), (opts && opts.encoding) || 'utf8');
    virtualFiles.set(abs, buf);
    return undefined;
  }
  return realWriteFileSync(p, data, opts);
};
fs.statSync = function (p, opts) {
  if (isTarget(p)) {
    const abs = norm(p);
    if (!virtualFiles.has(abs)) throw enoent(abs);
    const buf = virtualFiles.get(abs);
    return { size: buf.length, isFile: () => true, isDirectory: () => false };
  }
  return realStatSync(p, opts);
};
fs.mkdirSync = function (p, opts) {
  if (isTarget(p)) return undefined;
  return realMkdirSync(p, opts);
};

// ── in-memory PostgREST-like client ──
const TABLES = SPEC.tables || {};
let queryCount = 0;
let querySeq = 0;
function cmp(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a); const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}
class Query {
  constructor(table) {
    this.table = table;
    this.selectCols = null;
    this.ops = [];
    this.orders = [];
    this.limitN = null;
  }
  select(cols) { this.selectCols = cols; return this; }
  eq(col, val) { this.ops.push({ m: 'eq', col, val }); return this; }
  in(col, vals) { this.ops.push({ m: 'in', col, vals: Array.isArray(vals) ? vals.slice() : [] }); return this; }
  gte(col, val) { this.ops.push({ m: 'gte', col, val }); return this; }
  lte(col, val) { this.ops.push({ m: 'lte', col, val }); return this; }
  gt(col, val) { this.ops.push({ m: 'gt', col, val }); return this; }
  lt(col, val) { this.ops.push({ m: 'lt', col, val }); return this; }
  order(col, opts) { this.orders.push({ col, asc: !opts || opts.ascending !== false }); return this; }
  limit(n) { this.limitN = Number(n); return this; }
  run() {
    let rows = (TABLES[this.table] || []).slice();
    for (const op of this.ops) {
      rows = rows.filter((r) => {
        const v = r[op.col];
        if (op.m === 'eq') return v === op.val || (v != null && String(v) === String(op.val));
        if (op.m === 'in') return op.vals.some((x) => v === x || (v != null && String(v) === String(x)));
        if (op.m === 'gte') return v != null && cmp(v, op.val) >= 0;
        if (op.m === 'lte') return v != null && cmp(v, op.val) <= 0;
        if (op.m === 'gt') return v != null && cmp(v, op.val) > 0;
        if (op.m === 'lt') return v != null && cmp(v, op.val) < 0;
        return true;
      });
    }
    if (this.orders.length) {
      rows.sort((a, b) => {
        for (const o of this.orders) {
          const c = cmp(a[o.col], b[o.col]);
          if (c !== 0) return o.asc ? c : -c;
        }
        return 0;
      });
    }
    if (this.limitN != null) rows = rows.slice(0, this.limitN);
    return rows;
  }
  then(resolve) {
    const callIdx = queryCount++;
    const qid = querySeq++;
    capture.queries.push({
      seq: qid,
      table: this.table,
      select: this.selectCols,
      ops: this.ops,
      orders: this.orders,
      limit: this.limitN,
    });
    const errMsg = SPEC.alwaysError
      || (SPEC.queryErrors && Object.prototype.hasOwnProperty.call(SPEC.queryErrors, String(callIdx))
        ? SPEC.queryErrors[String(callIdx)] : null);
    if (errMsg != null) {
      resolve({ data: null, error: { message: String(errMsg) } });
      return;
    }
    try { resolve({ data: this.run(), error: null }); }
    catch (e) { resolve({ data: null, error: { message: String((e && e.message) || e) } }); }
  }
}
const fakeClient = { from(table) { return new Query(table); } };

// ── Module._load interception: dotenv + dbManager ──
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'dotenv') return { config: () => ({}) };
  if (/src[\\/]services[\\/]dbManager(\.js)?$/.test(request) || request.includes('services/dbManager')) {
    return { dbManager: { getClient: () => fakeClient } };
  }
  return origLoad.apply(this, arguments);
};
