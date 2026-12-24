'use strict';
/**
 * buy-point build-set.mjs JS oracle sandbox preload (`NODE_OPTIONS=--require`).
 * Stubs `../../src/services/dbManager.js` with an in-memory PostgREST-shaped
 * query client (filter/order/range/limit/select projection + maybeSingle),
 * fixes Date to a constant. Zero DB / zero network. Writes are isolated by the
 * recorder's temp root.
 *
 * Env:
 *   BS_SANDBOX_SPEC  JSON { clock, tables, schema }
 */
const fs = require('fs');
const Module = require('module');

const SPEC = JSON.parse(fs.readFileSync(process.env.BS_SANDBOX_SPEC, 'utf8'));
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1767225600000;
const TABLES = SPEC.tables || {};
const SCHEMA = SPEC.schema || {};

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

function cmpVals(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

function project(table, row, select) {
  if (!select || select.trim() === '*') return { ...row };
  const cols = select.split(',').map((s) => s.trim()).filter(Boolean);
  const schema = SCHEMA[table];
  const out = {};
  for (const c of cols) {
    if (Array.isArray(schema) && !schema.includes(c)) {
      return { __error: `column ${table}.${c} does not exist` };
    }
    out[c] = row[c] === undefined ? null : row[c];
  }
  return out;
}

function makeQuery(table) {
  const q = {
    _filters: [],
    _orders: [],
    _limit: null,
    _range: null,
    _select: null,
    _single: false,
    _exec() {
      let rows = (TABLES[table] || []).slice();
      for (const f of q._filters) {
        rows = rows.filter((r) => {
          const v = r[f.col];
          if (f.op === 'eq') return v === f.val;
          if (f.op === 'in') return f.val.includes(v);
          if (v === null || v === undefined) return false;
          if (f.op === 'gt') return cmpVals(v, f.val) > 0;
          if (f.op === 'gte') return cmpVals(v, f.val) >= 0;
          if (f.op === 'lte') return cmpVals(v, f.val) <= 0;
          if (f.op === 'lt') return cmpVals(v, f.val) < 0;
          return false;
        });
      }
      if (q._orders.length) {
        rows = rows
          .map((r, i) => ({ r, i }))
          .sort((a, b) => {
            for (const o of q._orders) {
              const c = cmpVals(a.r[o.col], b.r[o.col]);
              if (c !== 0) return o.asc ? c : -c;
            }
            return a.i - b.i;
          })
          .map((x) => x.r);
      }
      if (q._range) {
        rows = rows.slice(q._range[0], q._range[1] + 1);
      } else if (q._limit !== null) {
        rows = rows.slice(0, q._limit);
      }
      const out = [];
      for (const r of rows) {
        const p = project(table, r, q._select);
        if (p.__error) return { data: null, error: { message: p.__error } };
        out.push(p);
      }
      if (q._single) {
        if (out.length === 0) return { data: null, error: null };
        if (out.length > 1) return { data: null, error: { message: 'multiple rows returned' } };
        return { data: out[0], error: null };
      }
      return { data: out, error: null };
    },
    select(cols, _opts) { q._select = cols; return q; },
    eq(col, val) { q._filters.push({ op: 'eq', col, val }); return q; },
    in(col, arr) { q._filters.push({ op: 'in', col, val: arr }); return q; },
    gt(col, val) { q._filters.push({ op: 'gt', col, val }); return q; },
    gte(col, val) { q._filters.push({ op: 'gte', col, val }); return q; },
    lte(col, val) { q._filters.push({ op: 'lte', col, val }); return q; },
    lt(col, val) { q._filters.push({ op: 'lt', col, val }); return q; },
    order(col, opts) { q._orders.push({ col, asc: !opts || opts.ascending !== false }); return q; },
    limit(n) { q._limit = n; return q; },
    range(a, b) { q._range = [a, b]; return q; },
    maybeSingle() { q._single = true; return q; },
    single() { q._single = true; return q; },
    then(resolve, reject) {
      try {
        resolve(q._exec());
      } catch (e) {
        reject(e);
      }
    },
  };
  return q;
}

function makeClient() {
  return {
    from(table) {
      return makeQuery(table);
    },
  };
}

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (/dbManager(\.js)?$/.test(String(request))) {
    return { dbManager: { getClient: () => makeClient() } };
  }
  return origLoad.apply(this, arguments);
};
