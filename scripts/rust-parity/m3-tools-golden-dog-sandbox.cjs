'use strict';
/**
 * Golden-dog-miss CLI JS oracle sandbox preload (`NODE_OPTIONS=--require this`).
 * Zero DB / zero network: stubs dotenv + dbManager with an in-memory PostgREST-like
 * query client, fixes Date to a constant, captures stdout/stderr and intercepts
 * writes under scripts/golden-dog-miss/data/ (never touches the repo).
 *
 * Env:
 *   GD_SANDBOX_SPEC    input spec JSON (tables + clock)
 *   GD_SANDBOX_CAPTURE output capture JSON (encoded with core-fixture-codec)
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const codec = require('./core-fixture-codec.cjs');
const SPEC = JSON.parse(fs.readFileSync(process.env.GD_SANDBOX_SPEC, 'utf8'));
const CAPTURE_PATH = process.env.GD_SANDBOX_CAPTURE;
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1767225600000;
const ROOT = path.resolve(__dirname, '..', '..');
const DATA_ROOT = path.join(ROOT, 'scripts', 'golden-dog-miss', 'data');

const capture = { stdout: [], stderr: [], files: {} };
let written = false;
function writeCapture() {
  if (written) return;
  written = true;
  try {
    realWriteFileSync(CAPTURE_PATH, JSON.stringify(codec.encode(capture)));
  } catch (e) {
    realWriteFileSync(CAPTURE_PATH, JSON.stringify({ captureError: String(e) }));
  }
}
process.on('exit', writeCapture);
process.on('uncaughtException', (e) => {
  capture.stderr.push(String((e && e.stack) || e));
  writeCapture();
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  capture.stderr.push(String((e && e.stack) || e));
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
global.Date = FakeDate;

// ── fs interception for writes under scripts/golden-dog-miss/data ──
const realWriteFileSync = fs.writeFileSync.bind(fs);
const realMkdirSync = fs.mkdirSync.bind(fs);
function inData(p) {
  const abs = path.resolve(String(p));
  return abs === DATA_ROOT || abs.startsWith(DATA_ROOT + path.sep);
}
fs.mkdirSync = (p, opts) => {
  if (inData(p)) return undefined;
  return realMkdirSync(p, opts);
};
fs.writeFileSync = (p, data, opts) => {
  if (inData(p)) {
    const rel = path.relative(ROOT, path.resolve(String(p)));
    capture.files[rel] = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    return undefined;
  }
  return realWriteFileSync(p, data, opts);
};

// ── in-memory PostgREST-like client ──
const TABLES = SPEC.tables || {};
function cmp(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a); const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}
class Query {
  constructor(table) {
    this.table = table;
    this.ops = [];
    this.orders = [];
    this.limitN = null;
    this.rangeSpec = null;
  }
  select() { return this; }
  eq(col, val) { this.ops.push({ m: 'eq', col, val }); return this; }
  in(col, vals) { this.ops.push({ m: 'in', col, vals: Array.isArray(vals) ? vals.slice() : [] }); return this; }
  gte(col, val) { this.ops.push({ m: 'gte', col, val }); return this; }
  lte(col, val) { this.ops.push({ m: 'lte', col, val }); return this; }
  gt(col, val) { this.ops.push({ m: 'gt', col, val }); return this; }
  lt(col, val) { this.ops.push({ m: 'lt', col, val }); return this; }
  order(col, opts) { this.orders.push({ col, asc: !opts || opts.ascending !== false }); return this; }
  limit(n) { this.limitN = Number(n); return this; }
  range(a, b) { this.rangeSpec = [Number(a), Number(b)]; return this; }
  run() {
    let rows = (TABLES[this.table] || []).slice();
    for (const op of this.ops) {
      rows = rows.filter((r) => {
        const v = r[op.col];
        if (op.m === 'eq') return v === op.val || (v != null && String(v) === String(op.val));
        if (op.m === 'in') return op.vals.some((x) => v === x || (v != null && String(v) === String(x)));
        if (op.m === 'gte') return cmp(v, op.val) >= 0;
        if (op.m === 'lte') return cmp(v, op.val) <= 0;
        if (op.m === 'gt') return cmp(v, op.val) > 0;
        if (op.m === 'lt') return cmp(v, op.val) < 0;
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
    if (this.rangeSpec) {
      const [from, to] = this.rangeSpec;
      rows = rows.slice(from, to + 1);
    }
    if (this.limitN != null) rows = rows.slice(0, this.limitN);
    return rows;
  }
  then(resolve, reject) {
    try { resolve({ data: this.run(), error: null }); }
    catch (e) { if (reject) reject(e); }
  }
}
const fakeClient = {
  from(table) { return new Query(table); },
};

// ── Module._load interception: dotenv + dbManager ──
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'dotenv') return { config: () => ({}) };
  if (/src[\\/]services[\\/]dbManager\.js$/.test(request) || request.includes('services/dbManager')) {
    return { dbManager: { getClient: () => fakeClient } };
  }
  return origLoad.apply(this, arguments);
};
