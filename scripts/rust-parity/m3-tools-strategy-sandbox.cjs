'use strict';
/**
 * Strategy-tools CLI JS oracle sandbox preload (`NODE_OPTIONS=--require`).
 * Stubs `StrategyLibraryService` + `dbManager` with an in-memory pack table
 * (keeping real `validatePack`/pure exports), fixes Date. Zero DB / network.
 *
 * Env:
 *   STS_SANDBOX_SPEC  JSON { clock, packs: [{id,name,version,description?,usageCount?,definition}], tables?, schema? }
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const SPEC = JSON.parse(fs.readFileSync(process.env.STS_SANDBOX_SPEC, 'utf8'));
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1767225600000;
const ROOT = path.resolve(__dirname, '..', '..');

const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() { return FIXED_NOW; }
}
global.Date = FakeDate;

const packs = (SPEC.packs || []).map((p) => JSON.parse(JSON.stringify(p)));
const INSERT_CAPTURE = process.env.STS_INSERT_CAPTURE || '';
const inserted = [];
if (INSERT_CAPTURE) {
  process.on('exit', () => {
    try { if (inserted.length) fs.writeFileSync(INSERT_CAPTURE, JSON.stringify(inserted)); } catch (e) { /* ignore */ }
  });
}
let uuidN = 0;
try {
  const fakeCrypto = Object.create(globalThis.crypto || {});
  Object.defineProperty(fakeCrypto, 'randomUUID', {
    value: () => `00000000-0000-4000-8000-${String(++uuidN).padStart(12, '0')}`,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'crypto', { value: fakeCrypto, configurable: true });
} catch (e) { /* leave crypto */ }
let nextId = SPEC.nextId || 900;
const tables = {
  strategy_library: packs,
  ...(SPEC.tables ? JSON.parse(JSON.stringify(SPEC.tables)) : {}),
};
const schema = SPEC.schema || {};

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function cmpVals(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

function project(table, row, select) {
  if (!select || select.trim() === '*') return clone(row);
  const cols = select.split(',').map((s) => s.trim()).filter(Boolean);
  const out = {};
  for (const c of cols) out[c] = row[c] === undefined ? null : clone(row[c]);
  return out;
}

function makeQuery(table) {
  const q = {
    _filters: [], _orders: [], _limit: null, _range: null, _select: null, _single: false,
    _op: 'select', _payload: null,
    _exec() {
      if (q._op === 'insert') {
        const row = { id: `new-${nextId++}`, version: 1, ...q._payload };
        tables[table] = tables[table] || [];
        tables[table].push(row);
        if (table === 'strategy_library') packs.push(row);
        if (table === 'experiments') inserted.push(clone(q._payload));
        return { data: q._single ? clone(row) : [clone(row)], error: null };
      }
      if (q._op === 'update') {
        const rows = (tables[table] || []).filter((r) => {
          for (const f of q._filters) {
            if (f.op === 'eq' && r[f.col] !== f.val) return false;
          }
          return true;
        });
        for (const r of rows) Object.assign(r, q._payload);
        return { data: rows.map((r) => clone(r)), error: null };
      }
      let rows = (tables[table] || []).slice();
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
      if (q._range) rows = rows.slice(q._range[0], q._range[1] + 1);
      else if (q._limit !== null) rows = rows.slice(0, q._limit);
      const out = rows.map((r) => project(table, r, q._select));
      if (q._single) {
        if (out.length === 0) return { data: null, error: { message: 'no rows' } };
        return { data: out[0], error: null };
      }
      return { data: out, error: null };
    },
    select(cols) { q._select = cols; return q; },
    eq(c, v) { q._filters.push({ op: 'eq', col: c, val: v }); return q; },
    in(c, arr) { q._filters.push({ op: 'in', col: c, val: arr }); return q; },
    gt(c, v) { q._filters.push({ op: 'gt', col: c, val: v }); return q; },
    gte(c, v) { q._filters.push({ op: 'gte', col: c, val: v }); return q; },
    lte(c, v) { q._filters.push({ op: 'lte', col: c, val: v }); return q; },
    lt(c, v) { q._filters.push({ op: 'lt', col: c, val: v }); return q; },
    order(c, opts) { q._orders.push({ col: c, asc: !opts || opts.ascending !== false }); return q; },
    limit(n) { q._limit = n; return q; },
    range(a, b) { q._range = [a, b]; return q; },
    maybeSingle() { q._single = true; return q; },
    single() { q._single = true; return q; },
    insert(payload) { q._op = 'insert'; q._payload = payload; return q; },
    update(payload) { q._op = 'update'; q._payload = payload; return q; },
    then(resolve, reject) {
      try { resolve(q._exec()); } catch (e) { reject(e); }
    },
  };
  return q;
}

const fakeClient = { from(table) { return makeQuery(table); } };

const realSvc = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));

class FakeStrategyLibraryService {
  constructor(_logger) {}
  async list() {
    return packs.map((p) => ({
      ...clone(p),
      buyLegCount: Array.isArray(p.definition && p.definition.buyLegs) ? p.definition.buyLegs.length : 0,
      sellLegCount: Array.isArray(p.definition && p.definition.sellLegs) ? p.definition.sellLegs.length : 0,
      usageCount: p.usageCount || 0,
    }));
  }
  async getById(id) {
    const row = packs.find((p) => p.id === id);
    if (!row) throw new Error(`策略库条目查询失败: no rows for ${id}`);
    return clone(row);
  }
  async create({ name, description = '', definition }) {
    const check = realSvc.validatePack(definition);
    if (!check.valid) throw new Error(check.errors.join('; '));
    const row = {
      id: `new-${nextId++}`, name: String(name).trim(), description: String(description || ''),
      definition: clone(definition), version: 1, usageCount: 0,
    };
    packs.push(row);
    return { id: row.id, name: row.name, version: row.version };
  }
  async update(id, { name, description = '', definition, expectedVersion }) {
    await this.getById(id);
    const check = realSvc.validatePack(definition);
    if (!check.valid) throw new Error(check.errors.join('; '));
    const row = packs.find((p) => p.id === id);
    if (row.version !== expectedVersion) throw new Error(`版本冲突: expected ${expectedVersion}, actual ${row.version}`);
    row.name = String(name).trim();
    row.description = String(description || '');
    row.definition = clone(definition);
    row.version = expectedVersion + 1;
    return { id: row.id, name: row.name, version: row.version };
  }
}

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const req = String(request);
  if (/dbManager(\.js)?$/.test(req)) {
    return { dbManager: { getClient: () => fakeClient } };
  }
  if (/StrategyLibraryService(\.js)?$/.test(req)) {
    return { ...realSvc, StrategyLibraryService: FakeStrategyLibraryService };
  }
  return origLoad.apply(this, arguments);
};
