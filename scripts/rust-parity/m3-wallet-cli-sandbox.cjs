'use strict';
/**
 * JS CLI subprocess sandbox preload (`NODE_OPTIONS=--require <this>`).
 * 零网络 / 零真 DB：stub dotenv + dbManager（内存 PostgREST 假 client）、固定 Date/时钟、
 * 立即 setTimeout（记录退避 durations）、捕获 stdout/stderr/upserts/bucket/checkpoint。
 * 规格见 wallet-profile-scoring.md §11 fixtures #15-#18。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const Module = require('module');

const codec = require('./core-fixture-codec.cjs');

const SPEC = JSON.parse(fs.readFileSync(process.env.WALLET_SANDBOX_SPEC, 'utf8'));
const CAPTURE_PATH = process.env.WALLET_SANDBOX_CAPTURE;
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1760000000000;
const CWD = process.cwd();

const capture = {
  stdout: [],
  stderr: [],
  sleeps: [],
  attempts: { ticksPage: 0, maxId: 0, tokenProfiles: 0, upsert: 0 },
  pageAfterIds: [],
  upserts: [],
  bucketFiles: [],
  checkpointRemoved: null,
  offlineCacheRemoved: false,
  uncaughtMessage: null,
  fromCalls: [],
};
let written = false;
function writeCapture() {
  if (written) return;
  written = true;
  try {
    fs.writeFileSync(CAPTURE_PATH, JSON.stringify(codec.encode(capture)));
  } catch (e) {
    fs.writeFileSync(CAPTURE_PATH, JSON.stringify({ captureError: String(e) }));
  }
}
process.on('exit', writeCapture);
process.on('uncaughtException', (e) => {
  capture.uncaughtMessage = e && e.message ? e.message : String(e);
  writeCapture();
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  capture.uncaughtMessage = e && e.message ? e.message : String(e);
  writeCapture();
  process.exit(1);
});

// ── console capture ──
const realLog = console.log.bind(console);
const realErr = console.error.bind(console);
console.log = (...args) => {
  capture.stdout.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
};
console.error = (...args) => {
  capture.stderr.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
};
void realLog; void realErr;

// ── fixed Date (zero-arg `new Date()` + Date.now -> FIXED_NOW) ──
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() { return FIXED_NOW; }
}
global.Date = FakeDate;

// ── fast & recorded setTimeout ──
const realSetTimeout = global.setTimeout;
void realSetTimeout;
global.setTimeout = (fn, ms, ...args) => {
  capture.sleeps.push(Number(ms) || 0);
  return setImmediate(() => { try { fn(...args); } catch (e) { /* ignore */ } });
};

// ── in-memory PostgREST fake client ──
const failures = SPEC.failures || {};
function failCounter(name) {
  const f = failures[name] || {};
  return { left: f.failTimes != null ? f.failTimes : 0, message: f.message || 'injected failure' };
}
const failState = {
  ticksPage: failCounter('ticksPage'),
  maxId: failCounter('maxId'),
  tokenProfiles: failCounter('tokenProfiles'),
  upsert: failCounter('upsert'),
};
const TICKS = (SPEC.ticks || []).slice();
const TOKEN_PROFILES = (SPEC.tokenProfiles || []).slice();

function cmpVal(a, b, col) {
  if (col === 'id') return Number(a) - Number(b);
  if (col === 'block_time') return new RealDate(a).getTime() - new RealDate(b).getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a); const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function makeClient() {
  function from(table) {
    const q = { table, select: null, ops: [], order: null, limit: null, upsertRows: null, isUpsert: false };
    const builder = {
      select(cols) { q.select = cols; return builder; },
      order(col, opts) { q.order = { col, ascending: !opts || opts.ascending !== false }; return builder; },
      limit(n) { q.limit = n; return builder; },
      gt(col, val) { q.ops.push({ m: 'gt', col, val }); return builder; },
      lt(col, val) { q.ops.push({ m: 'lt', col, val }); return builder; },
      eq(col, val) { q.ops.push({ m: 'eq', col, val }); return builder; },
      in(col, vals) { q.ops.push({ m: 'in', col, vals: Array.isArray(vals) ? vals.slice() : [] }); return builder; },
      contains(col, vals) { q.ops.push({ m: 'contains', col, val: vals }); return builder; },
      or(expr) { q.ops.push({ m: 'or', expr }); return builder; },
      upsert(rows, opts) { q.upsertRows = rows; q.isUpsert = true; q.onConflict = opts && opts.onConflict; return builder; },
      then(resolve, reject) { return run(q).then(resolve, reject); },
    };
    return builder;
  }

  async function run(q) {
    capture.fromCalls.push(q.table);
    if (q.isUpsert) {
      capture.attempts.upsert += 1;
      if (failState.upsert.left > 0) {
        failState.upsert.left -= 1;
        return { data: null, error: { message: failState.upsert.message } };
      }
      for (const r of q.upsertRows || []) capture.upserts.push(r);
      return { data: null, error: null };
    }
    if (q.table === 'wss_price_ticks') {
      const isMaxId = q.select === 'id' && q.order && q.order.col === 'id' && q.order.ascending === false;
      if (isMaxId) {
        capture.attempts.maxId += 1;
        if (failState.maxId.left > 0) {
          failState.maxId.left -= 1;
          return { data: null, error: { message: failState.maxId.message } };
        }
        let rows = TICKS.slice();
        rows.sort((a, b) => Number(b.id) - Number(a.id));
        rows = rows.slice(0, 1);
        return { data: rows, error: null };
      }
      capture.attempts.ticksPage += 1;
      const gt = q.ops.find((o) => o.m === 'gt' && o.col === 'id');
      capture.pageAfterIds.push(gt ? gt.val : null);
      if (failState.ticksPage.left > 0) {
        failState.ticksPage.left -= 1;
        return { data: null, error: { message: failState.ticksPage.message } };
      }
      let rows = TICKS.slice();
      for (const op of q.ops) {
        if (op.m === 'gt') rows = rows.filter((r) => cmpVal(r[op.col], op.val, op.col) > 0);
        else if (op.m === 'lt') rows = rows.filter((r) => cmpVal(r[op.col], op.val, op.col) < 0);
        else if (op.m === 'eq') rows = rows.filter((r) => String(r[op.col]) === String(op.val));
        else if (op.m === 'in') rows = rows.filter((r) => op.vals.map(String).includes(String(r[op.col])));
      }
      if (q.order) {
        const dir = q.order.ascending ? 1 : -1;
        rows.sort((a, b) => dir * cmpVal(a[q.order.col], b[q.order.col], q.order.col));
      }
      if (q.limit != null) rows = rows.slice(0, q.limit);
      return { data: rows, error: null };
    }
    if (q.table === 'token_profiles') {
      capture.attempts.tokenProfiles += 1;
      if (failState.tokenProfiles.left > 0) {
        failState.tokenProfiles.left -= 1;
        return { data: null, error: { message: failState.tokenProfiles.message } };
      }
      let rows = TOKEN_PROFILES.slice();
      for (const op of q.ops) {
        if (op.m === 'in') rows = rows.filter((r) => op.vals.map(String).includes(String(r[op.col])));
        else if (op.m === 'eq') rows = rows.filter((r) => String(r[op.col]) === String(op.val));
      }
      return { data: rows, error: null };
    }
    return { data: [], error: null };
  }

  return { from };
}

const fakeClient = makeClient();

// ── Module._load stubs ──
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'dotenv') {
    return { config() { return { parsed: {} }; } };
  }
  if (/dbManager(\.js)?$/.test(request) || /[\\/]src[\\/]services[\\/]dbManager$/.test(request)) {
    return { dbManager: { getClient: () => fakeClient } };
  }
  return origLoad.apply(this, arguments);
};

// ── pre-state files: checkpoint / offline cache ──
const OFFLINE_DIR = path.join(CWD, 'data', 'offline-cache');
const SPILL_DIR = path.join(OFFLINE_DIR, '_spill');
const CKPT = path.join(OFFLINE_DIR, '_build_rows_checkpoint.jsonl.gz');
const OFFLINE_CACHE = path.join(OFFLINE_DIR, 'wallet_offline_profiles.jsonl.gz');
fs.mkdirSync(OFFLINE_DIR, { recursive: true });
if (SPEC.existingCheckpoint) {
  const body = SPEC.existingCheckpoint.map((r) => JSON.stringify(r) + '\n').join('');
  fs.writeFileSync(CKPT, zlib.gzipSync(Buffer.from(body, 'utf8')));
}
if (SPEC.existingOfflineCache) {
  fs.writeFileSync(OFFLINE_CACHE, zlib.gzipSync(Buffer.from('{"dummy":1}\n', 'utf8')));
}
if (SPEC.existingSpillStale) {
  fs.mkdirSync(SPILL_DIR, { recursive: true });
  fs.writeFileSync(path.join(SPILL_DIR, 'stale.txt'), 'stale');
}
if (specExistingTickCacheRows()) {
  // Pre-existing global tick cache (used by retry/dbMax FRESH scenarios).
  const rows = SPEC.existingTickCache.rows || [];
  const body = rows.map((r) => JSON.stringify(r) + '\n').join('');
  const bytes = zlib.gzipSync(Buffer.from(body, 'utf8'));
  const cacheDir = path.join(CWD, 'data', 'tick-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'global-wallet-profiles.jsonl.gz'), bytes);
  const meta = {
    maxId: SPEC.existingTickCache.maxId != null ? SPEC.existingTickCache.maxId : rows.reduce((a, r) => Math.max(a, Number(r.id) || 0), 0),
    rows: rows.length,
    gzipBytes: bytes.length,
    savedAt: new Date(FIXED_NOW).toISOString(),
    columnsTag: SPEC.existingTickCache.columnsTag !== undefined ? SPEC.existingTickCache.columnsTag : require(path.join(__dirname, '..', 'wallet-profiles', 'lib', 'data-fetcher.js')).SELECT_COLS,
  };
  fs.writeFileSync(path.join(cacheDir, 'global-wallet-profiles.meta.json'), JSON.stringify(meta));
}
function specExistingTickCacheRows() {
  return SPEC.existingTickCache && Array.isArray(SPEC.existingTickCache.rows);
}

// ── fs.rmSync capture wrapper ──
const origRmSync = fs.rmSync;
fs.rmSync = function (p, opts) {
  try {
    const abs = path.resolve(String(p));
    if (abs === CKPT && fs.existsSync(abs)) {
      const text = zlib.gunzipSync(fs.readFileSync(abs)).toString('utf8');
      const rows = [];
      for (const line of text.split('\n')) if (line) rows.push(JSON.parse(line));
      capture.checkpointRemoved = rows;
    } else if (abs === OFFLINE_CACHE) {
      capture.offlineCacheRemoved = fs.existsSync(abs) || capture.offlineCacheRemoved;
    } else if (abs.startsWith(SPILL_DIR + path.sep) && abs.endsWith('.jsonl') && fs.existsSync(abs)) {
      const lines = fs.readFileSync(abs, 'utf8').split('\n').filter((l) => l.length > 0);
      capture.bucketFiles.push({ name: path.basename(abs), lines });
    }
  } catch (e) {
    capture.captureError = String(e && e.message ? e.message : e);
  }
  return origRmSync.call(fs, p, opts);
};
