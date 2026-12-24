'use strict';
/** noconv-tokens JS oracle sandbox preload: fake dbManager (trades/strategy_signals), fixed Date. Zero DB/network. */
const fs = require('fs');
const Module = require('module');
const SPEC = JSON.parse(fs.readFileSync(process.env.NC_SANDBOX_SPEC, 'utf8'));
const FIXED_NOW = SPEC.clock != null ? SPEC.clock : 1767225600000;
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(FIXED_NOW); else super(...args); }
  static now() { return FIXED_NOW; }
}
global.Date = FakeDate;
const tables = SPEC.tables || {};
function cmp(a, b) { if (typeof a === 'number' && typeof b === 'number') return a - b; const sa = String(a); const sb = String(b); return sa < sb ? -1 : sa > sb ? 1 : 0; }
function makeQuery(table) {
  const q = { _f: [], _o: [], _lim: null, _range: null, _sel: null,
    _exec() {
      let rows = (tables[table] || []).slice();
      for (const f of q._f) rows = rows.filter((r) => f.op === 'eq' ? r[f.col] === f.val : true);
      if (q._o.length) rows = rows.map((r, i) => ({ r, i })).sort((a, b) => { for (const o of q._o) { const c = cmp(a.r[o.col], b.r[o.col]); if (c) return o.asc ? c : -c; } return a.i - b.i; }).map((x) => x.r);
      if (q._range) rows = rows.slice(q._range[0], q._range[1] + 1); else if (q._lim !== null) rows = rows.slice(0, q._lim);
      if (!q._sel || q._sel.trim() === '*') return { data: rows.map((r) => JSON.parse(JSON.stringify(r))), error: null };
      const cols = q._sel.split(',').map((s) => s.trim());
      return { data: rows.map((r) => { const o = {}; for (const c of cols) o[c] = r[c] === undefined ? null : r[c]; return o; }), error: null };
    },
    select(cols) { q._sel = cols; return q; },
    eq(c, v) { q._f.push({ op: 'eq', col: c, val: v }); return q; },
    order(c, opts) { q._o.push({ col: c, asc: !opts || opts.ascending !== false }); return q; },
    limit(n) { q._lim = n; return q; },
    range(a, b) { q._range = [a, b]; return q; },
    then(res, rej) { try { res(q._exec()); } catch (e) { rej(e); } },
  };
  return q;
}
const fakeClient = { from(t) { return makeQuery(t); } };
const origLoad = Module._load;
Module._load = function (request) {
  if (/dbManager(\.js)?$/.test(String(request))) return { dbManager: { getClient: () => fakeClient } };
  return origLoad.apply(this, arguments);
};
