'use strict';
/**
 * `scripts/build-gmgn-wallet-profiles.cjs` JS oracle sandbox preload
 * (`NODE_OPTIONS=--require <this>`). Zero real DB / network / API key:
 * stubs dotenv, dbManager (in-memory PostgREST fake), core/gmgn-api (scripted
 * FakeGMGNPortfolioAPI), fixed Date, immediate setTimeout (records sleeps),
 * and captures stdout/stderr/queries/upserts/apiCalls to `GMGN_SANDBOX_CAPTURE`.
 */
const fs = require('fs');
const Module = require('module');
const codec = require('./core-fixture-codec.cjs');

const SPEC = JSON.parse(fs.readFileSync(process.env.GMGN_SANDBOX_SPEC, 'utf8'));
const CAPTURE_PATH = process.env.GMGN_SANDBOX_CAPTURE;
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1767225600000;
const RealDate = Date;

const capture = {
  stdout: '',
  stderr: '',
  sleeps: [],
  queries: [],
  upserts: [],
  upsertCalls: [],
  apiCalls: [],
};
let written = false;
function writeCapture(code) {
  if (written) return;
  written = true;
  capture.exitCode = code == null ? 0 : code;
  try {
    fs.writeFileSync(CAPTURE_PATH, JSON.stringify(codec.encode(capture)));
  } catch (e) {
    fs.writeFileSync(CAPTURE_PATH, JSON.stringify({ captureError: String(e) }));
  }
}
process.on('exit', (code) => writeCapture(code));
process.on('uncaughtException', (e) => {
  capture.stderr += (e && e.stack ? e.stack : String(e)) + '\n';
  writeCapture(1);
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  capture.stderr += (e && e.stack ? e.stack : String(e)) + '\n';
  writeCapture(1);
  process.exit(1);
});

// ── console / stdout / stderr capture ──
function fmtArg(a) {
  if (typeof a === 'string') return a;
  if (a && typeof a === 'object' && typeof a.stack === 'string') return a.stack;
  return String(a);
}
console.log = (...args) => {
  capture.stdout += args.map(fmtArg).join(' ') + '\n';
};
console.error = (...args) => {
  capture.stderr += args.map(fmtArg).join(' ') + '\n';
};
function chunkToString(chunk, enc) {
  if (typeof chunk === 'string') return chunk;
  return Buffer.from(chunk).toString(enc || 'utf8');
}
process.stdout.write = (chunk, enc, cb) => {
  capture.stdout += chunkToString(chunk, enc);
  if (typeof cb === 'function') cb();
  return true;
};
process.stderr.write = (chunk, enc, cb) => {
  capture.stderr += chunkToString(chunk, enc);
  if (typeof cb === 'function') cb();
  return true;
};

// ── fixed Date ──
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() {
    return FIXED_NOW;
  }
}
global.Date = FakeDate;

// ── immediate setTimeout with sleep recording ──
global.setTimeout = (fn, ms, ...args) => {
  capture.sleeps.push(Number(ms) || 0);
  return setImmediate(() => {
    if (typeof fn === 'function') fn(...args);
  });
};

// ── in-memory PostgREST fake client ──
const tables = SPEC.tables || {};
const failures = SPEC.failures || {};
const callCounts = {};

function failureFor(kind) {
  const f = failures[kind];
  if (!f) return null;
  callCounts[kind] = (callCounts[kind] || 0) + 1;
  if (Array.isArray(f.atCalls) && !f.atCalls.includes(callCounts[kind])) return null;
  return f;
}

function cmpVal(a, b, col) {
  if (col === 'id' || col === 'bnb_amount') return Number(a) - Number(b);
  if (col === 'block_time') return new RealDate(a).getTime() - new RealDate(b).getTime();
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function project(row, select) {
  if (!select || select.trim() === '*') return JSON.parse(JSON.stringify(row));
  const cols = select.split(',').map((s) => s.trim());
  const out = {};
  for (const c of cols) out[c] = row[c] === undefined ? null : row[c];
  return out;
}

function classify(q) {
  if (q.upsertRows) return 'upsert';
  if (q.table === 'gmgn_wallet_profiles' && q.select === 'buy_count') return 'probe';
  if (q.table === 'gmgn_wallet_profiles') return 'existing';
  if (q.table === 'wss_price_ticks') return 'ticksPage';
  return q.table;
}

function run(q) {
  if (q.upsertRows) {
    callCounts.upsert = (callCounts.upsert || 0) + 1;
    const uf = failures.upsert;
    const fail = !!uf && (!Array.isArray(uf.atCalls) || uf.atCalls.includes(callCounts.upsert));
    capture.upsertCalls.push({
      table: q.table,
      rows: q.upsertRows.length,
      onConflict: q.onConflict,
      failed: fail,
    });
    if (fail) return { data: null, error: { message: uf.message } };
    for (const r of q.upsertRows) capture.upserts.push(r);
    return { data: null, error: null };
  }
  capture.queries.push({
    table: q.table,
    columns: q.select,
    filters: q.ops,
    order: q.order,
    limit: q.limit,
    range: q.range,
  });
  const f = failureFor(classify(q));
  if (f) return { data: null, error: { message: f.message } };
  let rows = (tables[q.table] || []).map((r, i) => ({ r, i }));
  for (const op of q.ops) {
    rows = rows.filter(({ r }) => {
      const rv = r[op.col];
      if (op.op === 'in') return op.val.map(String).includes(String(rv));
      if (op.op === 'eq') return String(rv) === String(op.val);
      if (op.op === 'gt') return cmpVal(rv, op.val, op.col) > 0;
      if (op.op === 'gte') return cmpVal(rv, op.val, op.col) >= 0;
      return true;
    });
  }
  if (q.order) {
    rows = rows.sort((a, b) => {
      const c = cmpVal(a.r[q.order.col], b.r[q.order.col], q.order.col);
      const d = q.order.ascending ? c : -c;
      return d !== 0 ? d : a.i - b.i;
    });
  }
  let out = rows.map((x) => x.r);
  if (q.range) out = out.slice(q.range[0], q.range[1] + 1);
  else if (q.limit != null) out = out.slice(0, q.limit);
  return { data: out.map((r) => project(r, q.select)), error: null };
}

function makeQuery(table) {
  const q = {
    table,
    select: null,
    ops: [],
    order: null,
    limit: null,
    range: null,
    upsertRows: null,
    onConflict: null,
  };
  const builder = {
    select(cols) { q.select = cols; return builder; },
    in(col, vals) { q.ops.push({ op: 'in', col, val: Array.isArray(vals) ? vals.slice() : [] }); return builder; },
    gte(col, val) { q.ops.push({ op: 'gte', col, val }); return builder; },
    gt(col, val) { q.ops.push({ op: 'gt', col, val }); return builder; },
    eq(col, val) { q.ops.push({ op: 'eq', col, val }); return builder; },
    order(col, opts) { q.order = { col, ascending: !opts || opts.ascending !== false }; return builder; },
    limit(n) { q.limit = n; return builder; },
    range(a, b) { q.range = [a, b]; return builder; },
    upsert(rows, opts) {
      q.upsertRows = Array.isArray(rows) ? rows.slice() : [rows];
      q.onConflict = opts && opts.onConflict != null ? opts.onConflict : null;
      return builder;
    },
    then(resolve, reject) { Promise.resolve(run(q)).then(resolve, reject); },
  };
  return builder;
}

const fakeClient = { from(table) { return makeQuery(table); } };

// ── scripted FakeGMGNPortfolioAPI ──
const apiSeq = {};
class FakeGMGNPortfolioAPI {
  constructor(opts) {
    this.opts = opts || {};
  }
  getWalletStats(chain, wallet, period) {
    capture.apiCalls.push({ chain, wallet, period });
    const map = SPEC.apiResponses || {};
    const raw = map[wallet] !== undefined ? map[wallet] : map[String(wallet).toLowerCase()];
    let entry;
    if (Array.isArray(raw)) {
      const k = String(wallet).toLowerCase();
      const idx = apiSeq[k] || 0;
      apiSeq[k] = idx + 1;
      entry = raw.length ? raw[Math.min(idx, raw.length - 1)] : { type: 'data', data: {} };
    } else if (raw !== undefined) {
      entry = raw;
    } else {
      entry = { type: 'data', data: {} };
    }
    if (!entry || entry.type === 'data' || entry.type === undefined) {
      return Promise.resolve(entry ? entry.data : {});
    }
    const msg = entry.message != null
      ? entry.message
      : String(entry.apiError != null ? entry.apiError : 'api error');
    const err = new Error(msg);
    err.name = entry.type === 'transport' ? 'Error' : 'GMGNAPIError';
    if (entry.type === 'error') {
      err.apiError = entry.apiError !== undefined ? entry.apiError : null;
    }
    return Promise.reject(err);
  }
}

// ── Module._load stubs ──
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'dotenv') return { config() { return { parsed: {} }; } };
  if (/dbManager(\.js)?$/.test(String(request))) {
    return { dbManager: { getClient: () => fakeClient } };
  }
  if (/gmgn-api(\.js)?$/.test(String(request))) {
    return { GMGNPortfolioAPI: FakeGMGNPortfolioAPI };
  }
  return origLoad.apply(this, arguments);
};
