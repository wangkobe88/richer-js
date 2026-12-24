'use strict';
/**
 * backtest-token-case.cjs CLI JS oracle sandbox preload (`NODE_OPTIONS=--require this`).
 * Zero DB / zero network: stubs dotenv, dbManager, ExperimentFactory and
 * child_process; fixes Date; captures stdout/stderr and intercepted fs writes.
 *
 * Env:
 *   BTC_SANDBOX_SPEC    input spec JSON {clock, tables, statusSequence?}
 *   BTC_SANDBOX_CAPTURE output capture JSON (core-fixture-codec encoded)
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const codec = require('./core-fixture-codec.cjs');
const SPEC = JSON.parse(fs.readFileSync(process.env.BTC_SANDBOX_SPEC, 'utf8'));
const CAPTURE_PATH = process.env.BTC_SANDBOX_CAPTURE;
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1767225600000;

const capture = { stdout: [], stderr: [], files: {}, created: null };
let written = false;
const realWriteFileSync = fs.writeFileSync.bind(fs);
function writeCapture() {
  if (written) return;
  written = true;
  try { realWriteFileSync(CAPTURE_PATH, JSON.stringify(codec.encode(capture))); }
  catch (e) { realWriteFileSync(CAPTURE_PATH, JSON.stringify({ captureError: String(e) })); }
}
process.on('exit', writeCapture);
process.on('uncaughtException', (e) => {
  capture.stderr.push(String((e && e.stack) || e));
  writeCapture();
  process.exit(1);
});

console.log = (...args) => {
  capture.stdout.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
};
console.error = (...args) => {
  capture.stderr.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
};
process.stdout.write = (chunk) => {
  const text = String(chunk);
  const parts = text.split('\n');
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  for (const p of parts) capture.stdout.push(p);
  return true;
};
process.stderr.write = (chunk) => {
  const text = String(chunk);
  const parts = text.split('\n');
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  for (const p of parts) capture.stderr.push(p);
  return true;
};

const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() { return FIXED_NOW; }
}
global.Date = FakeDate;

// ── fs interception (data/btc-*.log) ──
const DATA_ROOT = path.resolve(__dirname, '..', '..', 'data');
const realOpenSync = fs.openSync.bind(fs);
const realCloseSync = fs.closeSync.bind(fs);
const realWriteSync = fs.writeSync ? fs.writeSync.bind(fs) : null;
const fdMap = new Map();
let nextFd = 900;
fs.openSync = (p, flags) => {
  const abs = path.resolve(String(p));
  if (abs.startsWith(DATA_ROOT + path.sep)) {
    const fd = nextFd++;
    const rel = path.relative(path.resolve(__dirname, '..', '..'), abs).split(path.sep).join('/');
    fdMap.set(fd, rel);
    capture.files[rel] = '';
    return fd;
  }
  return realOpenSync(p, flags);
};
fs.writeSync = (fd, data) => {
  if (fdMap.has(fd)) {
    const rel = fdMap.get(fd);
    capture.files[rel] = (capture.files[rel] || '') + String(data);
    return;
  }
  return realWriteSync ? realWriteSync(fd, data) : 0;
};
fs.closeSync = (fd) => {
  if (fdMap.has(fd)) { fdMap.delete(fd); return; }
  realCloseSync(fd);
};

// ── child_process intercept (spawn only) ──
const fakeSpawn = (cmd, args) => {
  capture.spawn = { cmd, args };
  return { pid: 4242, unref() {} };
};

// ── in-memory PostgREST-like client ──
const statusSeq = {};
for (const [k, v] of Object.entries(SPEC.statusSequence || {})) statusSeq[k] = v.slice();
function cmp(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a); const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}
class Query {
  constructor(table) {
    this.table = table;
    this.selectStr = '';
    this.ops = [];
    this.orders = [];
    this.limitN = null;
  }
  select(cols) { this.selectStr = String(cols || ''); return this; }
  eq(col, val) { this.ops.push({ m: 'eq', col, val }); return this; }
  order(col, opts) { this.orders.push({ col, asc: !opts || opts.ascending !== false }); return this; }
  limit(n) { this.limitN = Number(n); return this; }
  run() {
    let rows = (SPEC.tables[this.table] || []).slice();
    if (this.table === 'experiments' && this.selectStr.trim() === 'status') {
      const idOp = this.ops.find((o) => o.m === 'eq' && o.col === 'id');
      if (idOp && statusSeq[idOp.val] && statusSeq[idOp.val].length) {
        return [{ status: statusSeq[idOp.val].shift() }];
      }
    }
    for (const op of this.ops) {
      rows = rows.filter((r) => {
        const v = r[op.col];
        if (op.m === 'eq') return v === op.val || (v != null && String(v) === String(op.val));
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
  then(resolve, reject) {
    try { resolve({ data: this.run(), error: null }); }
    catch (e) { if (reject) reject(e); }
  }
}
const fakeClient = { from(table) { return new Query(table); } };

// ── Module._load interception ──
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'dotenv') return { config: () => ({}) };
  if (request === 'child_process') return { spawn: fakeSpawn };
  if (/services[\\/]dbManager\.js$/.test(request) || request.includes('services/dbManager')) {
    return { dbManager: { getClient: () => fakeClient } };
  }
  if (request.includes('ExperimentFactory')) {
    return {
      ExperimentFactory: {
        getInstance: () => ({
          createFromConfig: async (cfg) => {
            capture.created = cfg;
            capture.files['commit-cfg.json'] = JSON.stringify(cfg);
            return { id: 'new-exp-12345678' };
          },
        }),
      },
    };
  }
  return origLoad.apply(this, arguments);
};
