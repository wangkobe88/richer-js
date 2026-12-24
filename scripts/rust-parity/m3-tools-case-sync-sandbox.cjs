'use strict';
/**
 * case-sync CLI JS oracle sandbox preload (`NODE_OPTIONS=--require this`).
 * Zero DB / zero network: stubs dotenv + dbManager with an in-memory
 * PostgREST-like query client (same semantics as Rust FakeCaseRepo: projection,
 * exact count, max-rows=1000 silent truncation, single/maybeSingle PGRST116,
 * ignoreDuplicates upsert, error injection), fixes Date to a constant, captures
 * raw stdout/stderr and the final table state.
 *
 * Env:
 *   CS_SANDBOX_SPEC    input spec JSON (tables + errors + clock)
 *   CS_SANDBOX_CAPTURE output capture JSON {stdout, stderr, state}
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const SPEC = JSON.parse(fs.readFileSync(process.env.CS_SANDBOX_SPEC, 'utf8'));
const CAPTURE_PATH = process.env.CS_SANDBOX_CAPTURE;
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1767225600000;
const MAX_ROWS = 1000;

// ── state ──
const TABLES = {};
for (const [t, rows] of Object.entries(SPEC.tables || {})) {
  TABLES[t] = rows.map((r) => JSON.parse(JSON.stringify(r)));
}
const ERRORS = SPEC.errors || {};
const errorCursors = {};

// ── capture raw streams ──
let stdout = '';
let stderr = '';
const realWriteFileSync = fs.writeFileSync.bind(fs);
const toStr = (a) => (typeof a === 'string' ? a : String(a));
process.stdout.write = (chunk, enc, cb) => {
  stdout += String(chunk);
  if (typeof enc === 'function') enc();
  else if (cb) cb();
  return true;
};
process.stderr.write = (chunk, enc, cb) => {
  stderr += String(chunk);
  if (typeof enc === 'function') enc();
  else if (cb) cb();
  return true;
};
console.log = (...args) => {
  stdout += args.map(toStr).join(' ') + '\n';
};
console.error = (...args) => {
  stderr += args.map(toStr).join(' ') + '\n';
};

let written = false;
function writeCapture() {
  if (written) return;
  written = true;
  const state = {};
  for (const t of Object.keys(TABLES).sort()) state[t] = TABLES[t];
  try {
    realWriteFileSync(CAPTURE_PATH, JSON.stringify({ stdout, stderr, state }));
  } catch (_) {
    /* ignore */
  }
}
process.on('exit', writeCapture);
process.on('uncaughtException', (e) => {
  stderr += String((e && e.stack) || e) + '\n';
  writeCapture();
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  stderr += String((e && e.stack) || e) + '\n';
  writeCapture();
  process.exit(1);
});

// ── fixed Date ──
const RealDate = Date;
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

// ── comparison helpers (mirror Rust FakeCaseRepo) ──
function isNullish(v) {
  return v === null || v === undefined;
}
function record(t) {
  if (!TABLES[t]) TABLES[t] = [];
  return TABLES[t];
}
function numericOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
function eqVal(a, b) {
  if (b === null) return isNullish(a);
  if (isNullish(a)) return false;
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
  if (typeof a === 'number' && typeof b === 'string') {
    return String(a) === b || Number(b) === a;
  }
  if (typeof a === 'string' && typeof b === 'number') {
    return a === String(b) || Number(a) === b;
  }
  if (Array.isArray(a) && Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}
function cmpVals(a, b) {
  if (isNullish(a) || isNullish(b)) return null;
  const na = numericOf(a);
  const nb = numericOf(b);
  if (na !== null && nb !== null) return na < nb ? -1 : na > nb ? 1 : 0;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}
function passes(row, ops) {
  for (const [op, col, val] of ops) {
    const rv = row[col];
    if (op === 'eq') {
      if (!eqVal(rv, val)) return false;
    } else if (op === 'in') {
      const list = Array.isArray(val) ? val : [];
      if (!list.some((x) => eqVal(rv, x))) return false;
    } else if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
      const c = cmpVals(rv, val);
      if (op === 'gt' && !(c === 1)) return false;
      if (op === 'gte' && !(c === 1 || c === 0)) return false;
      if (op === 'lt' && !(c === -1)) return false;
      if (op === 'lte' && !(c === -1 || c === 0)) return false;
    }
  }
  return true;
}
function orderCmp(a, b, order) {
  const va = a[order.c];
  const vb = b[order.c];
  const na = !isNullish(va);
  const nb = !isNullish(vb);
  let base;
  if (!na && !nb) base = 0;
  else if (!na) base = 1;
  else if (!nb) base = -1;
  else {
    const c = cmpVals(va, vb);
    base = c === null ? 0 : c;
  }
  return order.asc ? base : -base;
}
function project(row, cols) {
  const out = {};
  for (const raw of String(cols || '').split(',')) {
    const col = raw.trim();
    if (!col) continue;
    out[col] = row[col] === undefined ? null : row[col];
  }
  return out;
}
function validateSingle(mode, rows) {
  if (mode === 'single' && rows.length !== 1) {
    return {
      message: 'JSON object requested, multiple (or no) rows returned',
      code: 'PGRST116',
    };
  }
  if (mode === 'maybeSingle' && rows.length > 1) {
    return {
      message: 'JSON object requested, multiple (or no) rows returned',
      code: 'PGRST116',
    };
  }
  return null;
}
function cloneRow(r) {
  return JSON.parse(JSON.stringify(r));
}
function cascadeDelete(table, removed) {
  if (table === 'case_collection_tokens') {
    for (const row of removed) {
      for (const child of ['case_ticks', 'case_events']) {
        const rows = TABLES[child];
        if (!rows) continue;
        TABLES[child] = rows.filter(
          (r) =>
            !(eqVal(r.collection_id, row.collection_id) && eqVal(r.token_address, row.token_address)),
        );
      }
    }
  } else if (table === 'case_collections') {
    const ids = removed.map((r) => r.id);
    const members = TABLES.case_collection_tokens || [];
    const removedMembers = [];
    const kept = [];
    for (const row of members) {
      if (ids.some((id) => eqVal(row.collection_id, id))) removedMembers.push(row);
      else kept.push(row);
    }
    TABLES.case_collection_tokens = kept;
    cascadeDelete('case_collection_tokens', removedMembers);
  }
}

// ── error injection ──
function takeError(table, op) {
  const key = `${table}:${op}`;
  const spec = ERRORS[key];
  if (!spec) return null;
  if (Array.isArray(spec)) {
    const idx = errorCursors[key] || 0;
    errorCursors[key] = idx + 1;
    const item = spec[idx];
    if (item == null) return null;
    return typeof item === 'string' ? { message: item, code: null } : item;
  }
  if (typeof spec === 'string') return { message: spec, code: null };
  return spec;
}

// ── supabase-like builder ──
function makeQuery(table) {
  const q = {
    table,
    mode: null,
    columns: null,
    countMode: null,
    head: false,
    payload: null,
    updateVals: null,
    upsertOpts: null,
    ops: [],
    order: null,
    limitN: null,
    singleMode: null,
  };
  const b = {
    select(cols, o) {
      if (!q.mode) q.mode = 'select';
      q.columns = cols;
      if (o) {
        if (o.count) q.countMode = o.count;
        if (o.head) q.head = true;
      }
      return b;
    },
    insert(rows) {
      q.mode = 'insert';
      q.payload = Array.isArray(rows) ? rows : [rows];
      return b;
    },
    upsert(rows, o) {
      q.mode = 'upsert';
      q.payload = Array.isArray(rows) ? rows : [rows];
      q.upsertOpts = o || {};
      return b;
    },
    update(vals) {
      q.mode = 'update';
      q.updateVals = vals;
      return b;
    },
    delete() {
      q.mode = 'delete';
      return b;
    },
    eq(col, val) {
      q.ops.push(['eq', col, val]);
      return b;
    },
    gt(col, val) {
      q.ops.push(['gt', col, val]);
      return b;
    },
    gte(col, val) {
      q.ops.push(['gte', col, val]);
      return b;
    },
    lt(col, val) {
      q.ops.push(['lt', col, val]);
      return b;
    },
    lte(col, val) {
      q.ops.push(['lte', col, val]);
      return b;
    },
    in(col, vals) {
      q.ops.push(['in', col, vals]);
      return b;
    },
    order(col, o) {
      q.order = { c: col, asc: o ? o.ascending !== false : true };
      return b;
    },
    limit(n) {
      q.limitN = Number(n);
      return b;
    },
    single() {
      q.singleMode = 'single';
      return exec();
    },
    maybeSingle() {
      q.singleMode = 'maybeSingle';
      return exec();
    },
    then(res, rej) {
      exec().then(res, rej);
    },
  };
  async function exec() {
    const err = takeError(q.table, q.mode);
    if (err) {
      return { data: null, count: null, error: { message: err.message, code: err.code || null } };
    }
    if (q.mode === 'select') {
      const rows = record(q.table).slice();
      const filtered = rows.filter((r) => passes(r, q.ops));
      const total = filtered.length;
      let out = filtered.slice();
      if (q.order) out.sort((a, b) => orderCmp(a, b, q.order));
      if (q.limitN !== null) out = out.slice(0, q.limitN);
      if (out.length > MAX_ROWS) out = out.slice(0, MAX_ROWS);
      const projected = out.map((r) => project(r, q.columns));
      let data;
      if (q.head) {
        data = [];
      } else {
        const singleErr = validateSingle(q.singleMode, projected);
        if (singleErr) {
          return { data: null, count: null, error: singleErr };
        }
        data =
          q.singleMode === 'single' || q.singleMode === 'maybeSingle'
            ? projected[0] || null
            : projected;
      }
      const count = q.head || q.countMode === 'exact' ? total : null;
      return { data, count, error: null };
    }
    if (q.mode === 'insert') {
      const rows = record(q.table);
      const inserted = q.payload.map(cloneRow);
      rows.push(...inserted);
      if (!q.columns) return { data: null, count: null, error: null };
      const projected = inserted.map((r) => project(r, q.columns));
      const singleErr = validateSingle(q.singleMode, projected);
      if (singleErr) return { data: null, count: null, error: singleErr };
      const data =
        q.singleMode === 'single' || q.singleMode === 'maybeSingle'
          ? projected[0] || null
          : projected;
      return { data, count: null, error: null };
    }
    if (q.mode === 'update') {
      const patch = q.updateVals || {};
      const rows = record(q.table);
      const matched = [];
      for (const row of rows) {
        if (!passes(row, q.ops)) continue;
        Object.assign(row, patch);
        matched.push(row);
      }
      if (!q.columns) return { data: null, count: null, error: null };
      const projected = matched.map((r) => project(r, q.columns));
      const singleErr = validateSingle(q.singleMode, projected);
      if (singleErr) return { data: null, count: null, error: singleErr };
      const data =
        q.singleMode === 'single' || q.singleMode === 'maybeSingle'
          ? projected[0] || null
          : projected;
      return { data, count: null, error: null };
    }
    if (q.mode === 'upsert') {
      const conflictCols = String((q.upsertOpts && q.upsertOpts.onConflict) || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const ignore = !!(q.upsertOpts && q.upsertOpts.ignoreDuplicates);
      const rows = record(q.table);
      for (const bodyRow of q.payload) {
        const dupIdx = conflictCols.length
          ? rows.findIndex((existing) =>
              conflictCols.every((col) => {
                const ev = existing[col];
                const rv = bodyRow[col];
                return !isNullish(ev) && !isNullish(rv) && eqVal(ev, rv);
              }),
            )
          : -1;
        if (dupIdx >= 0) {
          if (!ignore) Object.assign(rows[dupIdx], cloneRow(bodyRow));
        } else {
          rows.push(cloneRow(bodyRow));
        }
      }
      return { data: null, count: null, error: null };
    }
    if (q.mode === 'delete') {
      const rows = record(q.table);
      const removed = [];
      const kept = [];
      for (const row of rows) {
        if (passes(row, q.ops)) removed.push(row);
        else kept.push(row);
      }
      TABLES[q.table] = kept;
      cascadeDelete(q.table, removed);
      return { data: null, count: null, error: null };
    }
    return { data: null, count: null, error: { message: `unknown mode ${q.mode}` } };
  }
  return b;
}

const fakeClient = {
  from(table) {
    return makeQuery(table);
  },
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
