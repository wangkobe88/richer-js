'use strict';
/**
 * M2 配套模块（BacktestTickCache / BacktestWriteBuffer / ExperimentStatsService /
 * tmp-round-pnl / ExperimentHourlyStatsService 纯函数 / parallel-plan）JS oracle fixture harness。
 *
 * 约定：
 *   - 所有期望值由真实 JS 模块执行得出；输入/期望用 `core-fixture-codec.cjs` 编码
 *     （NaN/±Infinity/-0/undefined/Set/Map/Error→ $jsNumber/$jsUndefined/$jsSet/$jsMap/$jsThrow）。
 *   - 仅用 Node 内置 + 真实仓库 JS；零 DB 零网络（fake Supabase / tmp 目录 / 注入时钟）。
 *   - 固定 TZ=UTC；虚拟时钟（Date 冻结到 FROZEN_NOW_MS）与虚拟定时器（setTimeout 记录延迟后
 *     立即触发）使 savedAt/updated_at/durationMs/重试延迟可逐位对拍。
 *   - 所有临时目录绝对路径在输出中规范化为 `__TMP__`；pid 后缀 tmp 文件规范化为 `<PID>`。
 *   - 本文件只做 JS oracle 执行；录制逻辑在 record-m2-cache-stats-fixtures.cjs。
 */

process.env.TZ = 'UTC';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE_COMMIT = '093732b3';
const SPEC_REL = 'docs/rust-migration/specs/richer-backtest/tick-cache-writebuffer-stats.md';

const codec = require('./core-fixture-codec.cjs');
const { encode, decode, validateEncoded } = codec;

function sha256Hex(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function sha1Hex(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex');
}

const FROZEN_NOW_MS = Date.UTC(2026, 11, 24, 8, 37, 40, 316);
const FROZEN_NOW_ISO = new Date(FROZEN_NOW_MS).toISOString();

// 保存真实内建定时器（虚拟定时器只包装后续调用）
const REAL_SET_TIMEOUT = global.setTimeout;
const REAL_DATE = Date;

// ───────────────────────── 通用工具 ─────────────────────────

function mkLogger() {
  const logs = { info: [], warn: [], error: [] };
  const push = (level) => (...args) => {
    let msg;
    if (args.length >= 3 && typeof args[2] === 'string') msg = args[2];
    else if (args.length >= 2 && typeof args[1] === 'string') msg = args[1];
    else if (typeof args[0] === 'string') msg = args[0];
    else msg = args.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    logs[level].push(msg);
  };
  return {
    logs,
    info: push('info'),
    warn: push('warn'),
    error: push('error'),
    reset() { logs.info.length = 0; logs.warn.length = 0; logs.error.length = 0; },
    snapshot() { return { info: logs.info.slice(), warn: logs.warn.slice(), error: logs.error.slice() }; },
  };
}

function cloneJson(v) {
  return JSON.parse(JSON.stringify(v));
}

function normalizeString(s, tmpRoots) {
  let out = s;
  for (const root of tmpRoots) {
    if (!root) continue;
    out = out.split(root).join('__TMP__');
  }
  out = out.replace(new RegExp(`\\.${process.pid}\\.tmp`, 'g'), '.<PID>.tmp');
  return out;
}

function normalizeValue(v, tmpRoots) {
  if (typeof v === 'string') return normalizeString(v, tmpRoots);
  if (Array.isArray(v)) return v.map((x) => normalizeValue(x, tmpRoots));
  if (v instanceof Error) {
    const e = new Error(normalizeString(String(v.message), tmpRoots));
    e.name = v.name || 'Error';
    return e;
  }
  if (v instanceof Map) {
    return new Map([...v.entries()].map(([k, val]) => [normalizeValue(k, tmpRoots), normalizeValue(val, tmpRoots)]));
  }
  if (v instanceof Set) {
    return new Set([...v].map((x) => normalizeValue(x, tmpRoots)));
  }
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) out[k] = normalizeValue(v[k], tmpRoots);
    return out;
  }
  return v;
}

function listTree(rootDir) {
  const files = [];
  const dirs = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) { dirs.push(r); walk(abs, r); } else if (ent.isFile()) files.push({ rel: r, abs });
    }
  };
  if (fs.existsSync(rootDir)) walk(rootDir, '');
  return { files, dirs };
}

function snapshotArtifacts(rootDir, opts = {}) {
  const { files, dirs } = listTree(rootDir);
  const outFiles = [];
  for (const f of files) {
    const buf = fs.readFileSync(f.abs);
    const item = {
      path: f.rel,
      bytes: buf.length,
    };
    if (opts.includeFileSha !== false) item.sha256 = sha256Hex(buf);
    if (f.rel.endsWith('.gz')) {
      if (buf.length >= 18) {
        item.headerHex10 = buf.subarray(0, 10).toString('hex');
        item.trailerHex8 = buf.subarray(buf.length - 8).toString('hex');
      }
      try {
        const payload = zlib.gunzipSync(buf);
        item.payloadBytes = payload.length;
        if (opts.includeFileSha !== false) item.payloadSha256 = sha256Hex(payload);
        if (opts.includePayloadText === true) item.payloadText = payload.toString('utf8');
      } catch (e) {
        item.gunzipError = { name: e.name || 'Error', message: String(e.message || e) };
      }
    } else if (opts.includeText !== false) {
      const text = buf.toString('utf8');
      item.text = text;
      if (f.rel.endsWith('.json')) {
        try { item.json = JSON.parse(text); } catch (_) { /* corrupt text kept */ }
      }
    }
    outFiles.push(item);
  }
  return { files: outFiles, dirs };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** 在虚拟时钟 + 虚拟定时器下执行 fn(ctx)。ctx.timers 记录 setTimeout 请求延迟（毫秒）。 */
async function withVirtualEnv(fn) {
  const timers = [];
  class FakeDate extends REAL_DATE {
    constructor(...args) {
      if (args.length === 0) super(FROZEN_NOW_MS);
      else super(...args);
    }
    static now() { return FROZEN_NOW_MS; }
  }
  const origDate = global.Date;
  const origSetTimeout = global.setTimeout;
  global.Date = FakeDate;
  global.setTimeout = function patchedSetTimeout(cb, ms, ...args) {
    timers.push(Number(ms) || 0);
    return REAL_SET_TIMEOUT(cb, 0, ...args);
  };
  // 恢复 real timer 供 harness 内部必要时使用（通过 REAL_SET_TIMEOUT 直接调用）
  try {
    return await fn({ timers });
  } finally {
    global.Date = origDate;
    global.setTimeout = origSetTimeout;
  }
}

// ───────────────────────── 通用 fake PostgREST client ─────────────────────────

/**
 * opts:
 *   tables: { [name]: rows[] }
 *   classify(q): string kind（用于 failure rules / onBeforeExec）
 *   rules: [{ kind?:string, times?:number, mode?:'error'|'throw'|'countNull', error?:{message,code,status}, when?: (q)=>bool }]
 *   countPad?: number
 *   countNull?: boolean
 *   onBeforeExec?: (q, kind) => void
 *   singleResult?: (q) => {data,error}
 */
function createFakeClient(opts = {}) {
  const tables = opts.tables || {};
  const calls = [];
  const rules = (opts.rules || []).map((r) => ({ ...r, remaining: r.times === undefined ? Infinity : r.times }));
  let execCounter = 0;

  function from(table) {
    const q = {
      table,
      ops: [],
      filters: [],
      orders: [],
      _selectCols: null,
      _countExact: false,
      _limit: null,
      _range: null,
      _single: false,
    };
    const api = {
      select(cols, selectOpts) {
        q.ops.push(['select', cols, selectOpts || null]);
        q._selectCols = cols;
        q._countExact = !!(selectOpts && selectOpts.count === 'exact');
        return api;
      },
      eq(col, val) { q.ops.push(['eq', col, val]); q.filters.push(['eq', col, val]); return api; },
      in(col, vals) {
        const arr = Array.isArray(vals) ? vals.slice() : vals;
        q.ops.push(['in', col, arr]);
        q.filters.push(['in', col, arr]);
        return api;
      },
      gt(col, val) { q.ops.push(['gt', col, val]); q.filters.push(['gt', col, val]); return api; },
      gte(col, val) { q.ops.push(['gte', col, val]); q.filters.push(['gte', col, val]); return api; },
      lt(col, val) { q.ops.push(['lt', col, val]); q.filters.push(['lt', col, val]); return api; },
      lte(col, val) { q.ops.push(['lte', col, val]); q.filters.push(['lte', col, val]); return api; },
      order(col, o) {
        const asc = !(o && o.ascending === false);
        q.ops.push(['order', col, { ascending: asc }]);
        q.orders.push({ col, asc });
        return api;
      },
      limit(n) { q.ops.push(['limit', n]); q._limit = n; return api; },
      range(a, b) { q.ops.push(['range', a, b]); q._range = [a, b]; return api; },
      single() { q.ops.push(['single']); q._single = true; return api; },
      then(resolve, reject) {
        return executeQuery(q).then(resolve, reject);
      },
    };
    return api;
  }

  function matchRule(kind, q) {
    const eqPlatform = q.filters.find((f) => f[0] === 'eq' && f[1] === 'platform');
    for (const r of rules) {
      if (r.remaining <= 0) continue;
      if (r.kind && r.kind !== kind) continue;
      if (r.table && r.table !== q.table) continue;
      if (r.platform && (!eqPlatform || eqPlatform[2] !== r.platform)) continue;
      r.remaining -= 1;
      return r;
    }
    return null;
  }

  async function executeQuery(q) {
    execCounter += 1;
    const kind = opts.classify ? opts.classify(q) : 'any';
    if (opts.onBeforeExec) opts.onBeforeExec(q, kind);
    const rule = matchRule(kind, q);
    const callRec = { table: q.table, kind, ops: q.ops };
    if (rule && rule.mode === 'throw') {
      calls.push({ ...callRec, outcome: 'throw', error: rule.error || { message: 'boom' } });
      const e = new Error((rule.error && rule.error.message) || 'boom');
      if (rule.error && rule.error.code !== undefined) e.code = rule.error.code;
      throw e;
    }
    if (rule && rule.mode === 'error') {
      calls.push({ ...callRec, outcome: 'error', error: rule.error || { message: 'boom' } });
      return { data: null, error: rule.error || { message: 'boom' } };
    }
    if (rule && rule.mode === 'countNull') {
      calls.push({ ...callRec, outcome: 'ok', count: null, dataLength: 0 });
      return { data: [], count: null, error: null };
    }
    if (opts.singleResult && (q._single || q.ops.some(([f]) => f === 'single'))) {
      const r = opts.singleResult(q);
      calls.push({ ...callRec, outcome: r.error ? 'error' : 'ok', dataLength: r.data ? 1 : 0, error: r.error || null });
      return r;
    }
    let rows = (tables[q.table] || []).slice();
    for (const [fn, col, val] of q.filters) {
      if (fn === 'eq') rows = rows.filter((r) => r[col] === val);
      else if (fn === 'in') rows = rows.filter((r) => val.includes(r[col]));
      else if (fn === 'gt') rows = rows.filter((r) => r[col] > val);
      else if (fn === 'gte') rows = rows.filter((r) => r[col] >= val);
      else if (fn === 'lt') rows = rows.filter((r) => r[col] < val);
      else if (fn === 'lte') rows = rows.filter((r) => r[col] <= val);
    }
    const filteredCount = rows.length;
    for (let i = q.orders.length - 1; i >= 0; i--) {
      const { col, asc } = q.orders[i];
      rows.sort((a, b) => {
        const av = a[col];
        const bv = b[col];
        let cmp;
        if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
        else if (av < bv) cmp = -1;
        else if (av > bv) cmp = 1;
        else cmp = 0;
        return asc ? cmp : -cmp;
      });
    }
    if (q._range) {
      const [a, b] = q._range;
      rows = rows.slice(a, b + 1);
    }
    if (q._limit != null) rows = rows.slice(0, q._limit);
    let count;
    if (q._countExact) {
      count = opts.countNull ? null : filteredCount + (opts.countPad || 0);
    }
    const res = { data: rows, error: null };
    if (q._countExact) res.count = count;
    if (q._single) {
      return { data: rows[0] || null, error: rows.length ? null : { message: '行不存在' } };
    }
    calls.push({
      ...callRec,
      outcome: 'ok',
      dataLength: rows.length,
      ...(q._countExact ? { count } : {}),
    });
    return res;
  }

  return {
    from,
    calls,
    resetCalls() { calls.length = 0; },
  };
}

// ───────────────────────── TickCache 辅助 ─────────────────────────

function getCacheMod() {
  return require(path.join(ROOT, 'src/trading-engine/core/BacktestTickCache.js'));
}
function getEngineMod() {
  return require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));
}

function applyFileOps(cacheDir, ops, ctx) {
  for (const op of ops || []) {
    const rawPath = String(op.path).replace(/<PID>/g, String(process.pid));
    const abs = path.join(cacheDir, rawPath);
    if (op.op === 'writeText') {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, op.text, 'utf8');
    } else if (op.op === 'writeGzipText') {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, zlib.gzipSync(Buffer.from(op.text, 'utf8')));
    } else if (op.op === 'writeB64') {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(op.b64, 'base64'));
    } else if (op.op === 'appendText') {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.appendFileSync(abs, op.text, 'utf8');
    } else if (op.op === 'delete') {
      try { fs.rmSync(abs, { force: true }); } catch (_) { /* ignore */ }
    } else if (op.op === 'rmrf') {
      try { fs.rmSync(abs, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    } else if (op.op === 'mkdir') {
      fs.mkdirSync(abs, { recursive: true });
    } else if (op.op === 'writeMeta') {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, JSON.stringify(op.meta), 'utf8');
    } else if (op.op === 'mutateJson') {
      const obj = JSON.parse(fs.readFileSync(abs, 'utf8'));
      for (const m of op.mutate || []) {
        if (m.op === 'set') {
          let cur = obj;
          for (let i = 0; i < m.path.length - 1; i++) cur = cur[m.path[i]];
          cur[m.path[m.path.length - 1]] = m.value;
        } else if (m.op === 'del') {
          let cur = obj;
          for (let i = 0; i < m.path.length - 1; i++) cur = cur[m.path[i]];
          delete cur[m.path[m.path.length - 1]];
        } else throw new Error(`[harness] 未知 mutateJson op: ${m.op}`);
      }
      fs.writeFileSync(abs, JSON.stringify(obj), 'utf8');
    } else {
      throw new Error(`[harness] 未知 fileOp: ${op.op}`);
    }
  }
}

function makeScriptedCallbacks(script, calls) {
  const scriptObj = script || {};
  const idx = { fetchRows: 0, probeMaxId: 0, anchorExists: 0 };
  const next = (fn, arg) => {
    calls.push({ fn, arg });
    const arr = scriptObj[fn] || [];
    const i = idx[fn]++;
    if (i >= arr.length) throw new Error(`[harness] 未脚本化的 ${fn} 调用 (#${i}, arg=${JSON.stringify(arg)})`);
    const entry = arr[i];
    if (entry && entry.throw !== undefined) throw new Error(entry.throw);
    return entry;
  };
  return {
    fetchRows: async (afterId) => {
      const e = next('fetchRows', afterId);
      if (e.afterId !== undefined && e.afterId !== afterId) {
        throw new Error(`[harness] fetchRows afterId 不符: 期望 ${e.afterId} 实际 ${afterId}`);
      }
      return (e.rowsText || []).map((t) => JSON.parse(t));
    },
    probeMaxId: async (anchor) => {
      const e = next('probeMaxId', anchor);
      return e.value;
    },
    anchorExists: async (id) => {
      const e = next('anchorExists', id);
      return e.value;
    },
  };
}

// ───────────────────────── ops: tick_cache ─────────────────────────

const OPS = {};

OPS['tick_cache.json_serialization'] = async (input, ctx) => {
  const out = {
    tzOffset: new Date(0).getTimezoneOffset(),
    stringifyCases: [],
    parseStringifyCases: [],
    sidecarNumeric: null,
    cacheWrite: null,
  };
  for (const c of input.stringifyCases || []) {
    const text = JSON.stringify(c.value);
    out.stringifyCases.push({ label: c.label, text, bytes: Buffer.byteLength(text, 'utf8') });
  }
  for (const c of input.parseStringifyCases || []) {
    const parsed = JSON.parse(c.line);
    const text = JSON.stringify(parsed);
    out.parseStringifyCases.push({
      label: c.label,
      parsed: parsed,
      text,
      bytes: Buffer.byteLength(text, 'utf8'),
      roundtripSame: (text + '\n') === c.line,
    });
  }
  if (input.sidecarNumeric !== undefined) {
    out.sidecarNumeric = {
      text: JSON.stringify(input.sidecarNumeric),
      bytes: Buffer.byteLength(JSON.stringify(input.sidecarNumeric), 'utf8'),
    };
  }
  if (input.cacheWrite) {
    const { BacktestTickCache } = getCacheMod();
    const caseDir = path.join(ctx.tmpRoot, 'json-ser');
    fs.mkdirSync(caseDir, { recursive: true });
    const logger = mkLogger();
    const cache = new BacktestTickCache({ logger, cacheDir: caseDir, experimentId: 'bt-m2' });
    const rows = (input.cacheWrite.rowsText || []).map((t) => JSON.parse(t));
    const res = await cache.getOrFetch({
      sourceExperimentId: input.cacheWrite.scope || 'scope',
      platform: input.cacheWrite.platform || 'fourmeme',
      addresses: input.cacheWrite.addresses || ['0xA'],
      columnsTag: input.cacheWrite.columnsTag,
      fetchRows: async () => rows,
      probeMaxId: async () => null,
      anchorExists: async () => true,
    });
    const art = snapshotArtifacts(caseDir, { includePayloadText: true, includeText: true });
    out.cacheWrite = {
      source: res.source,
      rowIds: res.rows.map((r) => r.id),
      returnedRows: res.rows,
      artifacts: art,
      logs: logger.snapshot(),
    };
  }
  return out;
};

OPS['tick_cache.flows'] = async (input, ctx) => {
  const { BacktestTickCache } = getCacheMod();
  const results = [];
  for (const c of input.cases || []) {
    const caseDir = path.join(ctx.tmpRoot, c.name);
    fs.mkdirSync(caseDir, { recursive: true });
    if (c.fileOps) applyFileOps(caseDir, c.fileOps, ctx);
    const logger = mkLogger();
    const cacheOpts = { logger, cacheDir: caseDir, experimentId: c.experimentId || 'bt-m2' };
    if (c.options && c.options.deltaCompactionRows !== undefined) {
      cacheOpts.deltaCompactionRows = c.options.deltaCompactionRows;
    }
    const cache = new BacktestTickCache(cacheOpts);
    const caseOut = { name: c.name, runs: [] };
    for (const run of c.runs || []) {
      if (run.fileOps) applyFileOps(caseDir, run.fileOps, ctx);
      logger.reset();
      const calls = [];
      const cb = makeScriptedCallbacks(run.script, calls);
      const args = Object.assign({
        sourceExperimentId: c.scope,
        platform: c.platform,
        addresses: c.addresses || ['0xAAA'],
        columnsTag: c.columnsTag,
      }, run.args || {});
      let outcome;
      try {
        const res = await cache.getOrFetch({
          sourceExperimentId: args.sourceExperimentId,
          platform: args.platform,
          addresses: args.addresses,
          columnsTag: args.columnsTag,
          forceRefresh: args.forceRefresh,
          frozen: args.frozen,
          fetchRows: cb.fetchRows,
          probeMaxId: cb.probeMaxId,
          anchorExists: cb.anchorExists,
        });
        outcome = { ok: true, result: { source: res.source, rows: res.rows } };
      } catch (e) {
        outcome = { ok: false, error: e };
      }
      if (run.fileOpsAfter) applyFileOps(caseDir, run.fileOpsAfter, ctx);
      const artifacts = snapshotArtifacts(caseDir, { includePayloadText: c.includePayloadText === true, includeText: true });
      const scopeDir = path.join(caseDir, c.scope);
      caseOut.runs.push({
        name: run.name,
        outcome,
        calls,
        logs: logger.snapshot(),
        artifacts,
        scopeDirExists: fs.existsSync(scopeDir),
      });
    }
    results.push(caseOut);
  }
  return { cases: results };
};

OPS['tick_cache.helpers'] = async (input, ctx) => {
  const { BacktestTickCache } = getCacheMod();
  const results = [];
  for (const c of input.cases || []) {
    const caseDir = path.join(ctx.tmpRoot, c.name);
    fs.mkdirSync(caseDir, { recursive: true });
    const logger = mkLogger();
    const cache = new BacktestTickCache({ logger, cacheDir: caseDir, experimentId: 'bt-m2' });
    if (c.kind === 'readMeta') {
      const p = path.join(caseDir, 'x.meta.json');
      if (c.metaText !== undefined) fs.writeFileSync(p, c.metaText, 'utf8');
      else if (c.meta !== undefined) fs.writeFileSync(p, JSON.stringify(c.meta), 'utf8');
      let out;
      try {
        const m = cache._readMeta(p, c.columnsTag);
        out = { ok: true, meta: m };
      } catch (e) { out = { ok: false, error: e }; }
      results.push({ name: c.name, kind: c.kind, out });
    } else if (c.kind === 'validateRowId') {
      const outs = [];
      for (const row of c.rows || []) {
        try {
          outs.push({ ok: true, id: cache._validateRowId(row) });
        } catch (e) {
          outs.push({ ok: false, error: e });
        }
      }
      results.push({ name: c.name, kind: c.kind, outs });
    } else if (c.kind === 'metaJsonRoundtrip') {
      const p = cache.writeMetaJson(c.scope, c.filename, c.obj);
      const back = cache.readMetaJson(c.scope, c.filename);
      const files = snapshotArtifacts(caseDir, { includePayloadText: true, includeText: true });
      results.push({ name: c.name, kind: c.kind, out: { returnedPath: p, back, artifacts: files } });
    } else if (c.kind === 'metaJsonMissing') {
      const back = cache.readMetaJson(c.scope, c.filename);
      results.push({ name: c.name, kind: c.kind, out: { back } });
    } else if (c.kind === 'metaJsonCorrupt') {
      fs.mkdirSync(path.join(caseDir, c.scope), { recursive: true });
      fs.writeFileSync(path.join(caseDir, c.scope, c.filename), c.text, 'utf8');
      let out;
      try { out = { ok: true, value: cache.readMetaJson(c.scope, c.filename) }; }
      catch (e) { out = { ok: false, error: e }; }
      results.push({ name: c.name, kind: c.kind, out });
    } else if (c.kind === 'hasClear') {
      if (c.fileOps) applyFileOps(caseDir, c.fileOps, ctx);
      else {
        fs.mkdirSync(path.join(caseDir, c.scope), { recursive: true });
        for (const pf of c.preexisting || []) applyFileOps(caseDir, [pf], ctx);
      }
      const steps = [];
      for (const s of c.steps || []) {
        if (s.op === 'has') steps.push({ op: 'has', result: cache.has(s.scope, s.platform) });
        else if (s.op === 'clear') {
          cache.clear(s.scope, s.platform);
          steps.push({ op: 'clear', platform: s.platform === undefined ? null : s.platform });
        } else if (s.op === 'snapshot') {
          steps.push({ op: 'snapshot', artifacts: snapshotArtifacts(caseDir, { includePayloadText: false, includeText: false }) });
        }
      }
      results.push({ name: c.name, kind: c.kind, out: { steps, final: snapshotArtifacts(caseDir, { includePayloadText: false, includeText: false }) } });
    } else if (c.kind === 'getOrFetchValidation') {
      const outs = [];
      for (const v of c.cases || []) {
        let out;
        try {
          const base = {
            sourceExperimentId: 'scope',
            platform: 'fourmeme',
            addresses: ['0xA'],
            fetchRows: async () => [],
            probeMaxId: async () => null,
            anchorExists: async () => true,
          };
          if (v.arg === undefined) {
            const d = v.d === undefined ? undefined
              : (v.d && typeof v.d === 'object' ? Object.assign({}, base, v.d) : v.d);
            const r = await cache.getOrFetch(d);
            out = { ok: true, value: r };
          } else {
            base[v.arg] = v.value;
            const r = await cache.getOrFetch(base);
            out = { ok: true, value: r };
          }
        } catch (e) { out = { ok: false, error: e }; }
        outs.push({ label: v.label, out });
      }
      results.push({ name: c.name, kind: c.kind, outs });
    } else {
      throw new Error(`[harness] 未知 tick_cache.helpers kind: ${c.kind}`);
    }
  }
  return { results };
};

OPS['tick_cache.concurrent_dedup'] = async (input, ctx) => {
  const { BacktestTickCache } = getCacheMod();
  const caseDir = path.join(ctx.tmpRoot, 'dedup');
  fs.mkdirSync(caseDir, { recursive: true });
  const logger = mkLogger();
  const cache = new BacktestTickCache({ logger, cacheDir: caseDir, experimentId: 'bt-m2' });
  const gate = deferred();
  let fetch1Calls = 0;
  let fetch2Calls = 0;
  const rows1 = (input.call1.rowsText || []).map((t) => JSON.parse(t));
  const rows2 = (input.call2.rowsText || []).map((t) => JSON.parse(t));
  const p1 = cache.getOrFetch({
    sourceExperimentId: input.scope,
    platform: input.platform,
    addresses: input.call1.addresses || ['0xA'],
    columnsTag: input.call1.columnsTag,
    forceRefresh: input.call1.forceRefresh,
    frozen: input.call1.frozen,
    fetchRows: async () => { fetch1Calls++; await gate.promise; return rows1; },
    probeMaxId: async () => { return input.call1.probeValue; },
    anchorExists: async () => true,
  });
  const p2 = cache.getOrFetch({
    sourceExperimentId: input.scope,
    platform: input.platform,
    addresses: input.call2.addresses || ['0xB'],
    columnsTag: input.call2.columnsTag,
    forceRefresh: input.call2.forceRefresh,
    frozen: input.call2.frozen,
    fetchRows: async () => { fetch2Calls++; await gate.promise; return rows2; },
    probeMaxId: async () => { return input.call2.probeValue; },
    anchorExists: async () => true,
  });
  const pendingBeforeRelease = cache._pendingWrites.size;
  gate.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);
  return {
    pendingBeforeRelease,
    pendingAfter: cache._pendingWrites.size,
    fetch1Calls,
    fetch2Calls,
    sameResultRef: r1 === r2,
    sameRowsRef: r1.rows === r2.rows,
    r1: { source: r1.source, rows: r1.rows },
    r2: { source: r2.source, rows: r2.rows },
    logs: logger.snapshot(),
  };
};

OPS['tick_cache.engine_load'] = async (input, ctx) => {
  const { BacktestTickCache } = getCacheMod();
  const B = getEngineMod();
  const proto = B.BacktestEngine.prototype;
  const enginePath = path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js');
  const engineSrc = fs.readFileSync(enginePath, 'utf8');
  const guardStart = engineSrc.indexOf('    {\n      const _btCacheCfg = this._experiment?.config?.backtest || {};');
  const guardEndMarker = '\n    }\n    const wsSection';
  const guardEnd = guardStart >= 0 ? engineSrc.indexOf(guardEndMarker, guardStart) : -1;
  if (guardStart < 0 || guardEnd < 0) throw new Error('[harness] 未找到 BacktestEngine 构造期缓存互斥守卫源码');
  const guardSrc = engineSrc.slice(guardStart, guardEnd + '\n    }'.length);
  const guardRequire = (id) => {
    if (String(id).startsWith('.')) return require(path.resolve(path.dirname(enginePath), id));
    return require(id);
  };
  const runConstructorCacheGuard = (btCfg, logger) => {
    const fakeThis = {
      _experiment: { config: { backtest: btCfg } },
      _experimentId: 'bt-m2',
      _frozenTickCache: false,
      _tickCache: null,
      logger,
    };
    const fn = new Function('require', 'process', guardSrc);
    fn.call(fakeThis, guardRequire, process);
  };
  const results = [];
  for (const c of input.cases || []) {
    const caseDir = path.join(ctx.tmpRoot, 'eng-' + c.name);
    fs.mkdirSync(caseDir, { recursive: true });
    const logger = mkLogger();
    const rows = c.rows || [];
    const mkStub = (phase) => {
      const tokenMeta = new Map();
      for (const a of c.addresses || ['0xAAA']) tokenMeta.set(a, {});
      const tables = {};
      tables[c.caseCollectionId ? 'case_ticks' : 'wss_price_ticks'] = rows;
      const fake = createFakeClient({ tables });
      const btCfg = Object.assign({}, c.backtestConfig || {});
      const stub = {
        _tokenMeta: tokenMeta,
        _platforms: c.platforms || ['fourmeme'],
        _startTimeFilter: c.startTimeFilter === undefined ? null : c.startTimeFilter,
        _endTimeFilter: c.endTimeFilter === undefined ? null : c.endTimeFilter,
        _ticks: [],
        metrics: { processedDataPoints: 0 },
        _sourceExperimentId: c.sourceExperimentId === undefined ? 'exp-src' : c.sourceExperimentId,
        _tickCacheScopeKey: c.tickCacheScopeKey === undefined ? null : c.tickCacheScopeKey,
        _tokenAddressFilter: c.tokenAddressFilter || null,
        _frozenTickCache: phase.frozen === true,
        _caseCollectionId: c.caseCollectionId || null,
        _experimentId: 'bt-m2',
        _experiment: { config: { backtest: btCfg } },
        logger,
        _tickCache: new BacktestTickCache({ logger, cacheDir: caseDir, experimentId: 'bt-m2' }),
        _loadRawTickRows: proto._loadRawTickRows,
        _loadWssTicks: proto._loadWssTicks,
        _tickSourceQuery: proto._tickSourceQuery,
        _tickScopeEq: proto._tickScopeEq,
        _fetchPlatformTicksRows: proto._fetchPlatformTicksRows,
        _fetchHeadTickId: proto._fetchHeadTickId,
        _probeIncrementalTickId: proto._probeIncrementalTickId,
        _anchorRowExists: proto._anchorRowExists,
        _mapPool: proto._mapPool,
        _getClient: () => fake,
      };
      return { stub, fake };
    };
    const caseOut = { name: c.name, phases: [] };
    for (const phase of c.phases || []) {
      logger.reset();
      if (phase.envFrozen) process.env.BACKTEST_TICK_CACHE_FROZEN = '1';
      let outcome;
      let fake;
      let metricsRef = null;
      try {
        const btCfg = Object.assign({}, c.backtestConfig || {});
        const effectiveFrozen = btCfg.frozenTickCache === true || process.env.BACKTEST_TICK_CACHE_FROZEN === '1';
        let guardError = null;
        if (effectiveFrozen && (btCfg.cacheEnabled === false || btCfg.forceRefreshCache === true)) {
          try {
            runConstructorCacheGuard(btCfg, logger);
          } catch (e) {
            guardError = e;
          }
        }
        if (guardError) {
          fake = { calls: [] };
          outcome = { ok: false, error: guardError, processedDataPoints: 0 };
        } else {
          const st = mkStub(phase);
          fake = st.fake;
          metricsRef = st.stub.metrics;
          await st.stub._loadWssTicks();
          outcome = {
            ok: true,
            ticks: st.stub._ticks,
            processedDataPoints: st.stub.metrics.processedDataPoints,
          };
        }
      } catch (e) {
        outcome = { ok: false, error: e, processedDataPoints: metricsRef ? metricsRef.processedDataPoints : 0 };
      } finally {
        if (phase.envFrozen) delete process.env.BACKTEST_TICK_CACHE_FROZEN;
      }
      const logsSnap = logger.snapshot();
      for (const k of Object.keys(logsSnap)) logsSnap[k].sort();
      const queriesSorted = fake.calls.slice().sort((a, b) => {
        const sa = JSON.stringify(a);
        const sb = JSON.stringify(b);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      });
      caseOut.phases.push({
        name: phase.name || 'phase',
        outcome,
        logs: logsSnap,
        queries: queriesSorted,
        artifacts: snapshotArtifacts(caseDir, { includePayloadText: phase.includePayloadText === true, includeText: phase.includeText === true }),
      });
    }
    results.push(caseOut);
  }
  return { cases: results };
};

function tokenMetaSidecarFilename(scopeKey, platforms) {
  const platformKey = (platforms || []).slice().sort().join('+');
  return `token-meta-${sha1Hex(`${scopeKey}|${platformKey}`).slice(0, 16)}.json`;
}

function applySidecarSpec(cacheDir, scopeDirName, filename, spec, ctx) {
  if (!spec) return;
  const dir = path.join(cacheDir, scopeDirName);
  const abs = path.join(dir, filename);
  if (spec.rawText !== undefined) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(abs, spec.rawText, 'utf8');
    return;
  }
  let obj = null;
  if (spec.baseFromExisting) {
    obj = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } else if (spec.base !== undefined) {
    obj = cloneJson(spec.base);
  }
  if (obj === null) return;
  for (const m of spec.mutate || []) {
    if (m.op === 'set') {
      let cur = obj;
      for (let i = 0; i < m.path.length - 1; i++) {
        const k = m.path[i];
        if (cur[k] === undefined) cur[k] = {};
        cur = cur[k];
      }
      cur[m.path[m.path.length - 1]] = m.value;
    } else if (m.op === 'del') {
      let cur = obj;
      for (let i = 0; i < m.path.length - 1; i++) cur = cur[m.path[i]];
      delete cur[m.path[m.path.length - 1]];
    } else {
      throw new Error(`[harness] 未知 sidecar mutate op: ${m.op}`);
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(obj), 'utf8');
}

function classifyWssEvents(q) {
  if (q.table === 'wss_events' || q.table === 'case_events') {
    const kind = q.filters.find((f) => f[0] === 'eq' && f[1] === 'kind');
    if (kind && kind[2] === 'token_create') return 'tokenCreate';
    if (kind && kind[2] === 'graduation') return 'graduation';
  }
  return 'any';
}

OPS['tick_cache.sidecar_token_meta'] = async (input, ctx) => {
  const { BacktestTickCache } = getCacheMod();
  const proto = getEngineMod().BacktestEngine.prototype;
  const casesOut = [];
  for (const c of input.cases || []) {
    const caseDir = path.join(ctx.tmpRoot, 'tm-' + c.name);
    fs.mkdirSync(caseDir, { recursive: true });
    const logger = mkLogger();
    const cache = new BacktestTickCache({ logger, cacheDir: caseDir, experimentId: 'bt-m2' });
    const caseOut = { name: c.name, phases: [] };
    let lastStub = null;
    for (const phase of c.phases || []) {
      if (phase.preFiles) applyFileOps(caseDir, phase.preFiles, ctx);
      const scopeKey = phase.scopeKey !== undefined ? phase.scopeKey : c.scopeKey;
      const platforms = phase.platforms || c.platforms || ['fourmeme'];
      const startMs = phase.startMs !== undefined ? phase.startMs : c.startMs;
      const endMs = phase.endMs !== undefined ? phase.endMs : c.endMs;
      const sourceExperimentId = phase.sourceExperimentId !== undefined ? phase.sourceExperimentId : (c.sourceExperimentId === undefined ? null : c.sourceExperimentId);
      const caseCollectionId = phase.caseCollectionId !== undefined ? phase.caseCollectionId : (c.caseCollectionId === undefined ? null : c.caseCollectionId);
      if (phase.preSidecarSpec) {
        const filename = tokenMetaSidecarFilename(scopeKey, platforms);
        applySidecarSpec(caseDir, scopeKey, filename, phase.preSidecarSpec, ctx);
      }
      const ds = phase.dataset || c.dataset || {};
      let tokenCreateRows = ds.tokenCreate || [];
      if (!ds.tokenCreate && ds.tokenCreateGenerator) {
        const g = ds.tokenCreateGenerator;
        tokenCreateRows = [];
        for (let i = 0; i < g.count; i++) {
          const t = g.startMs + Math.floor((i * (g.endMs - g.startMs)) / g.count);
          tokenCreateRows.push({
            id: (g.startId || 1) + i,
            token_address: `${g.prefix || '0xbulk'}${String(i).padStart(6, '0')}`,
            platform: g.platform,
            payload: {
              symbol: 'S' + i,
              name: 'N' + i,
              creator: '0xc' + i,
              totalSupply: 1000000,
              txHash: '0xt' + i,
            },
            block_time: new Date(t).toISOString(),
          });
        }
      }
      const fakeRows = tokenCreateRows.map((r) => Object.assign({ kind: 'token_create' }, r));
      const fake = createFakeClient({
        tables: { wss_events: fakeRows },
        classify: classifyWssEvents,
        rules: (phase.script && phase.script.rules) || [],
        countPad: phase.script && phase.script.countPad,
        countNull: phase.script && phase.script.countNull,
      });
      const stub = {
        _platforms: platforms,
        _startTimeFilter: startMs,
        _endTimeFilter: endMs,
        _tokenMeta: new Map(),
        _tokenAddressFilter: null,
        _sourceExperimentId: sourceExperimentId,
        _caseCollectionId: caseCollectionId,
        _experimentId: 'bt-m2',
        _tickCache: cache,
        _tickCacheScopeKey: scopeKey,
        _frozenTickCache: phase.frozen === true,
        logger,
        _loadTokenMetadataFromEvents: proto._loadTokenMetadataFromEvents,
      };
      logger.reset();
      const tBefore = ctx.timers.length;
      let outcome;
      try {
        await stub._loadTokenMetadataFromEvents(fake);
        outcome = { ok: true };
      } catch (e) {
        outcome = { ok: false, error: e };
      }
      const entries = [...stub._tokenMeta.entries()];
      if (phase.summaryOnly) {
        const keys = entries.map(([k]) => String(k));
        outcome.tokenMetaSummary = {
          size: entries.length,
          firstEntry: entries.length <= 5 ? (entries[0] || null) : null,
          lastEntry: entries.length <= 5 ? (entries[entries.length - 1] || null) : null,
          keysSha256Sorted: sha256Hex(keys.slice().sort().join('\n')),
          keysSample: entries.length <= 5 ? keys : undefined,
        };
      } else {
        outcome.tokenMetaEntries = entries;
      }
      if (phase.postFileOps) applyFileOps(caseDir, phase.postFileOps, ctx);
      const queriesOut = phase.summaryOnly
        ? fake.calls.slice().sort((a, b) => {
          const sa = JSON.stringify(a);
          const sb = JSON.stringify(b);
          return sa < sb ? -1 : sa > sb ? 1 : 0;
        })
        : fake.calls;
      caseOut.phases.push({
        name: phase.name || 'phase',
        outcome,
        logs: logger.snapshot(),
        queries: queriesOut,
        timerDelays: ctx.timers.slice(tBefore),
        artifacts: snapshotArtifacts(caseDir, { includeText: !phase.summaryOnly, includePayloadText: false, includeFileSha: !phase.summaryOnly }),
      });
    }
    casesOut.push(caseOut);
  }
  return { cases: casesOut };
};

OPS['tick_cache.sidecar_graduation'] = async (input, ctx) => {
  const { BacktestTickCache } = getCacheMod();
  const proto = getEngineMod().BacktestEngine.prototype;
  const casesOut = [];
  for (const c of input.cases || []) {
    const caseDir = path.join(ctx.tmpRoot, 'gr-' + c.name);
    fs.mkdirSync(caseDir, { recursive: true });
    const logger = mkLogger();
    const cache = new BacktestTickCache({ logger, cacheDir: caseDir, experimentId: 'bt-m2' });
    const caseOut = { name: c.name, phases: [] };
    for (const phase of c.phases || []) {
      if (phase.preFiles) applyFileOps(caseDir, phase.preFiles, ctx);
      const scopeKey = phase.scopeKey !== undefined ? phase.scopeKey : c.scopeKey;
      const platforms = phase.platforms || c.platforms || ['fourmeme'];
      const startMs = phase.startMs !== undefined ? phase.startMs : c.startMs;
      const endMs = phase.endMs !== undefined ? phase.endMs : c.endMs;
      const caseCollectionId = phase.caseCollectionId !== undefined ? phase.caseCollectionId : (c.caseCollectionId || null);
      const tokenMetaAddresses = phase.tokenMetaAddresses || c.tokenMetaAddresses || [];
      const platformKey = platforms.slice().sort().join('+');
      const addrDigest = sha1Hex(tokenMetaAddresses.slice().sort().join(','));
      const gradFile = scopeKey === null || scopeKey === undefined ? null
        : `graduation-${sha1Hex(`${scopeKey}|${platformKey}|${startMs}|${endMs}|${addrDigest}`).slice(0, 16)}.json`;
      if (phase.preSidecarSpec) {
        if (!gradFile) throw new Error('[harness] graduation scopeKey=null 无法预写 sidecar');
        applySidecarSpec(caseDir, scopeKey, gradFile, phase.preSidecarSpec, ctx);
      }
      const ds = phase.dataset || c.dataset || {};
      const rawRows = ds.graduation || [];
      const tableName = caseCollectionId ? 'case_events' : 'wss_events';
      const fakeRows = rawRows.map((r) => {
        const o = Object.assign({ kind: 'graduation' }, r);
        if (caseCollectionId) o.collection_id = caseCollectionId;
        return o;
      });
      const fake = createFakeClient({
        tables: { [tableName]: fakeRows },
        classify: classifyWssEvents,
        rules: (phase.script && phase.script.rules) || [],
      });
      const tokenMeta = new Map();
      for (const a of tokenMetaAddresses) tokenMeta.set(a, {});
      let getClientCalls = 0;
      const stub = {
        _tokenMeta: tokenMeta,
        _platforms: platforms,
        _startTimeFilter: startMs,
        _endTimeFilter: endMs,
        _graduationEvents: [],
        _experimentId: 'bt-m2',
        _tickCache: cache,
        _tickCacheScopeKey: scopeKey === undefined ? null : scopeKey,
        _frozenTickCache: phase.frozen === true,
        _caseCollectionId: caseCollectionId,
        logger,
        _getClient: () => { getClientCalls += 1; return fake; },
        _mapPool: proto._mapPool,
        _loadGraduationEvents: proto._loadGraduationEvents,
      };
      logger.reset();
      const tBefore = ctx.timers.length;
      let outcome;
      try {
        await stub._loadGraduationEvents();
        outcome = { ok: true, graduationEvents: stub._graduationEvents };
      } catch (e) {
        outcome = { ok: false, error: e, graduationEvents: stub._graduationEvents };
      }
      if (phase.postFileOps) applyFileOps(caseDir, phase.postFileOps, ctx);
      caseOut.phases.push({
        name: phase.name || 'phase',
        outcome,
        getClientCalls,
        logs: logger.snapshot(),
        queries: fake.calls,
        timerDelays: ctx.timers.slice(tBefore),
        artifacts: snapshotArtifacts(caseDir, { includeText: true, includePayloadText: false }),
      });
    }
    casesOut.push(caseOut);
  }
  return { cases: casesOut };
};

OPS['tick_cache.probe_shapes'] = async (input, ctx) => {
  const proto = getEngineMod().BacktestEngine.prototype;
  const results = [];
  for (const c of input.cases || []) {
    const logger = mkLogger();
    const rows = cloneJson(c.rows || []);
    const injected = { done: false };
    const classify = (q) => {
      if (!q.table.startsWith('wss_price_ticks') && !q.table.startsWith('case_ticks')) return 'other';
      const eq = (col) => q.filters.some((f) => f[0] === 'eq' && f[1] === col);
      const hasIn = q.filters.some((f) => f[0] === 'in');
      if (q._countExact) return 'count';
      if (q.orders.length) {
        if (q._selectCols === 'id' && !hasIn) return 'head';
        return 'keyset';
      }
      if (q._selectCols === 'id') {
        if (eq('id')) return 'anchor';
        if (hasIn) return 'probe';
      }
      return 'other';
    };
    const fake = createFakeClient({
      tables: {
        wss_price_ticks: rows,
        case_ticks: rows,
      },
      classify,
      rules: c.failRules || [],
      countPad: c.countPad,
      countNull: c.countNull,
      onBeforeExec: (q, kind) => {
        if (c.injectRowOnFirstCount && kind === 'count' && !injected.done) {
          injected.done = true;
          rows.push(cloneJson(c.injectRowOnFirstCount));
        }
      },
    });
    const stub = {
      _experimentId: 'bt-m2',
      _experiment: { config: { backtest: c.maxTickRows !== undefined ? { maxTickRows: c.maxTickRows } : {} } },
      logger,
      metrics: { processedDataPoints: 0 },
      _caseCollectionId: c.caseCollectionId || null,
      _tickSourceQuery: proto._tickSourceQuery,
      _tickScopeEq: proto._tickScopeEq,
      _fetchPlatformTicksRows: proto._fetchPlatformTicksRows,
      _fetchHeadTickId: proto._fetchHeadTickId,
      _probeIncrementalTickId: proto._probeIncrementalTickId,
      _anchorRowExists: proto._anchorRowExists,
      _mapPool: proto._mapPool,
      _getClient: () => fake,
    };
    const tBefore = ctx.timers.length;
    let outcome;
    try {
      let res;
      if (c.method === 'fetchPlatformTicksRows') {
        res = await proto._fetchPlatformTicksRows.call(stub, fake, c.addresses || [], c.platform || 'fourmeme', c.afterId === undefined ? 0 : c.afterId, c.priorRowCount === undefined ? 0 : c.priorRowCount);
      } else if (c.method === 'probeIncrementalTickId') {
        res = await proto._probeIncrementalTickId.call(stub, fake, c.addresses || [], c.platform || 'fourmeme', c.afterId === undefined ? 0 : c.afterId);
      } else if (c.method === 'anchorRowExists') {
        res = await proto._anchorRowExists.call(stub, fake, c.id);
      } else if (c.method === 'fetchHeadTickId') {
        res = await proto._fetchHeadTickId.call(stub, fake);
      } else {
        throw new Error(`[harness] 未知 probe method: ${c.method}`);
      }
      if (Array.isArray(res)) {
        const ids = res.map((r) => r.id);
        outcome = {
          ok: true,
          result: {
            rowCount: res.length,
            idsSha256: sha256Hex(JSON.stringify(ids)),
            firstId: res.length ? ids[0] : null,
            lastId: res.length ? ids[ids.length - 1] : null,
            rows: res.length <= 20 ? res : undefined,
          },
        };
      } else {
        outcome = { ok: true, result: { value: res } };
      }
    } catch (e) {
      outcome = { ok: false, error: e };
    }
    results.push({
      name: c.name,
      method: c.method,
      outcome,
      processedDataPoints: stub.metrics.processedDataPoints,
      logs: logger.snapshot(),
      queries: fake.calls,
      timerDelays: ctx.timers.slice(tBefore),
    });
  }
  return { results };
};

// ───────────────────────── WriteBuffer mock + ops ─────────────────────────

function createWriteBufferMock(config = {}) {
  const gate = { open: !config.pauseInitially, waiters: [] };
  const pause = () => { gate.open = false; };
  const resume = () => {
    gate.open = true;
    const ws = gate.waiters.splice(0);
    for (const r of ws) r();
  };
  const gatePromise = () => (gate.open ? Promise.resolve() : new Promise((r) => gate.waiters.push(r)));
  const calls = [];
  const writes = [];
  const rules = (config.errors || []).map((r) => ({ used: 0, ...r }));
  const tableCallCounts = new Map();
  const stats = { updateActive: 0, maxUpdateActive: 0, insertActive: 0, maxInsertActive: 0 };

  function nextCallIndex(kind, table) {
    const k = `${kind}|${table}`;
    const n = (tableCallCounts.get(k) || 0) + 1;
    tableCallCounts.set(k, n);
    return n;
  }
  function findRule(kind, table, info) {
    for (const r of rules) {
      const max = r.times === undefined ? Infinity : r.times;
      if (r.used >= max) continue;
      if (r.kind && r.kind !== kind) continue;
      if (r.table && r.table !== table) continue;
      if (r.callIndex !== undefined && r.callIndex !== info.callIndex) continue;
      if (r.recordId !== undefined) {
        if (!info.rows || info.rows.length !== 1 || info.rows[0].id !== r.recordId) continue;
      }
      if (r.signalId !== undefined) {
        const eqId = info.eqs && info.eqs.find(([c]) => c === 'id');
        if (!eqId || eqId[1] !== r.signalId) continue;
      }
      if (r.tokenAddress !== undefined) {
        const eqTok = info.eqs && info.eqs.find(([c]) => c === 'token_address');
        if (!eqTok || eqTok[1] !== r.tokenAddress) continue;
      }
      r.used += 1;
      return r;
    }
    return null;
  }
  async function doCall(kind, table, payload) {
    await gatePromise();
    const callIndex = nextCallIndex(kind, table);
    const rule = findRule(kind, table, { callIndex, rows: payload.rows, eqs: payload.eqs });
    const rec = { kind, table, callIndex };
    if (payload.rows !== undefined) rec.rows = cloneJson(payload.rows);
    if (payload.payload !== undefined) rec.payload = cloneJson(payload.payload);
    if (payload.eqs !== undefined) rec.eqs = cloneJson(payload.eqs);
    if (payload.onConflict !== undefined) rec.onConflict = payload.onConflict;
    if (rule && rule.mode === 'throw') {
      const err = rule.error || { message: 'boom' };
      rec.outcome = 'throw';
      rec.error = cloneJson(err);
      calls.push(rec);
      const e = new Error(err.message || 'boom');
      if (err.code !== undefined) e.code = err.code;
      if (err.status !== undefined) e.status = err.status;
      throw e;
    }
    if (rule) {
      rec.outcome = 'error';
      rec.error = cloneJson(rule.error || { message: 'boom' });
      calls.push(rec);
      return { data: null, error: cloneJson(rule.error || { message: 'boom' }) };
    }
    rec.outcome = 'ok';
    calls.push(rec);
    if (kind === 'insert') writes.push({ table, op: 'insert', rows: cloneJson(payload.rows) });
    else if (kind === 'update') writes.push({ table, op: 'update', payload: cloneJson(payload.payload), eqs: cloneJson(payload.eqs) });
    else if (kind === 'upsert') writes.push({ table, op: 'upsert', rows: cloneJson(payload.rows), onConflict: payload.onConflict });
    return { data: cloneJson(payload.rows || []), error: null };
  }
  function thenable(promise, extra = {}) {
    return Object.assign({
      then(a, b) { return promise.then(a, b); },
      catch(a) { return promise.catch(a); },
      select() { return this; },
    }, extra);
  }
  function from(table) {
    return {
      insert(rows) {
        const p = (async () => {
          stats.insertActive += 1;
          if (stats.insertActive > stats.maxInsertActive) stats.maxInsertActive = stats.insertActive;
          try { return await doCall('insert', table, { rows }); }
          finally { stats.insertActive -= 1; }
        })();
        return thenable(p);
      },
      upsert(rows, opts) {
        return thenable(doCall('upsert', table, { rows, onConflict: opts && opts.onConflict }));
      },
      update(payload) {
        const eqs = [];
        let execPromise = null;
        const build = () => {
          const api = {
            eq(col, val) {
              eqs.push([col, val]);
              return api;
            },
            then(a, b) {
              if (!execPromise) {
                execPromise = (async () => {
                  await gatePromise();
                  stats.updateActive += 1;
                  if (stats.updateActive > stats.maxUpdateActive) stats.maxUpdateActive = stats.updateActive;
                  try {
                    await Promise.resolve();
                    return await doCall('update', table, { payload, eqs });
                  } finally {
                    stats.updateActive -= 1;
                  }
                })();
              }
              return execPromise.then(a, b);
            },
          };
          return api;
        };
        return build();
      },
    };
  }
  return {
    supabase: { from },
    calls,
    writes,
    stats,
    pause,
    resume,
    gate,
  };
}

function getWriteBufferClass() {
  return require(path.join(ROOT, 'src/trading-engine/backtest/BacktestWriteBuffer.js'));
}

OPS['write_buffer.opts_coercion'] = async (input, ctx) => {
  const { BacktestWriteBuffer } = getWriteBufferClass();
  const results = [];
  for (const c of input.cases || []) {
    const logger = mkLogger();
    const mock = createWriteBufferMock();
    const wb = new BacktestWriteBuffer(mock.supabase, logger, c.opts);
    const rec = {
      label: c.label,
      opts: c.opts,
      fields: {
        _dbWriteMaxAttempts: wb._dbWriteMaxAttempts,
        _dbWriteRetryBaseMs: wb._dbWriteRetryBaseMs,
        _signalUpdateConcurrency: wb._signalUpdateConcurrency,
      },
    };
    if (c.probeRetry) {
      const tBefore = ctx.timers.length;
      const mock2 = createWriteBufferMock({
        errors: [{ kind: 'insert', table: 'strategy_signals', times: 99, mode: 'error', error: { message: 'fetch failed' } }],
      });
      const logger2 = mkLogger();
      const wb2 = new BacktestWriteBuffer(mock2.supabase, logger2, c.opts);
      wb2.addSignalInsert(c.probeRetry.row || { id: 's1', experiment_id: 'exp', metadata: {} });
      const st = await wb2.flush('exp');
      rec.probeRetry = {
        stats: st,
        callsCount: mock2.calls.length,
        calls: mock2.calls.map((x) => ({ kind: x.kind, table: x.table, callIndex: x.callIndex, outcome: x.outcome, error: x.error })),
        logs: logger2.snapshot(),
        timerDelays: ctx.timers.slice(tBefore),
      };
    }
    results.push(rec);
  }
  return { results };
};

OPS['write_buffer.scenario'] = async (input, ctx) => {
  const { BacktestWriteBuffer } = getWriteBufferClass();
  const logger = mkLogger();
  const mock = createWriteBufferMock(input.dbConfig || {});
  const wb = new BacktestWriteBuffer(mock.supabase, logger, input.opts || {});
  const actions = [];
  const flushes = new Map();
  const tBefore = ctx.timers.length;

  const snapInternals = () => ({
    pendingCount: wb.pendingCount,
    pending: {
      signals: wb._pendingSignalInserts.length,
      trades: wb._pendingTradeInserts.length,
      snapshots: wb._pendingSnapshotInserts.length,
      updates: wb._pendingSignalUpdates.length,
      tokens: wb._pendingTokenInserts.length,
      tokenStatus: wb._pendingTokenStatusUpdates.length,
    },
    metaAcc: [...wb._signalMetaAcc.entries()].map(([k, v]) => [k, cloneJson(v)]),
    pendingSignalInserts: cloneJson(wb._pendingSignalInserts),
    pendingSignalUpdates: cloneJson(wb._pendingSignalUpdates),
    flushChainActive: wb._flushChain != null,
  });

  for (let i = 0; i < (input.actions || []).length; i++) {
    const a = input.actions[i];
    if (a.op === 'addSignalInsert') {
      wb.addSignalInsert(a.row);
      if (!input.skipAddActions) actions.push({ i, op: a.op, pendingAfter: wb.pendingCount });
    } else if (a.op === 'addTradeInsert') {
      wb.addTradeInsert(a.row);
      if (!input.skipAddActions) actions.push({ i, op: a.op, pendingAfter: wb.pendingCount });
    } else if (a.op === 'addSnapshotInsert') {
      wb.addSnapshotInsert(a.row);
      if (!input.skipAddActions) actions.push({ i, op: a.op, pendingAfter: wb.pendingCount });
    } else if (a.op === 'addTokenInsert') {
      wb.addTokenInsert(a.row);
      if (!input.skipAddActions) actions.push({ i, op: a.op, pendingAfter: wb.pendingCount });
    } else if (a.op === 'addTokenStatusUpdate') {
      wb.addTokenStatusUpdate(a.entry);
      if (!input.skipAddActions) actions.push({ i, op: a.op, pendingAfter: wb.pendingCount });
    } else if (a.op === 'addSignalUpdate') {
      wb.addSignalUpdate(a.signalId, a.updateData);
      if (!input.skipAddActions) actions.push({ i, op: a.op, pendingAfter: wb.pendingCount });
    } else if (a.op === 'pause') {
      mock.pause();
      actions.push({ i, op: a.op });
    } else if (a.op === 'resume') {
      mock.resume();
      actions.push({ i, op: a.op });
    } else if (a.op === 'startFlush') {
      const tag = a.tag || `f${i}`;
      const expId = a.experimentId || input.experimentId || 'exp';
      const p = wb.flush(expId).then((v) => ({ ok: true, stats: v }), (e) => ({ ok: false, error: e }));
      flushes.set(tag, p);
      actions.push({ i, op: a.op, tag, pendingAfterSwap: wb.pendingCount, flushChainActive: wb._flushChain != null });
    } else if (a.op === 'awaitFlush') {
      const tag = a.tag || `f${i}`;
      const pr = flushes.get(tag);
      if (!pr) throw new Error(`[harness] awaitFlush 未知 tag ${tag}`);
      const settled = await pr;
      actions.push({ i, op: a.op, tag, ...settled });
    } else if (a.op === 'flush') {
      const expId = a.experimentId || input.experimentId || 'exp';
      const settled = await wb.flush(expId).then((v) => ({ ok: true, stats: v }), (e) => ({ ok: false, error: e }));
      actions.push({ i, op: a.op, ...settled });
    } else if (a.op === 'inspect') {
      actions.push({ i, op: a.op, state: snapInternals() });
    } else {
      throw new Error(`[harness] 未知 write_buffer action: ${a.op}`);
    }
  }
  // 等待未显式 await 的 flush 完成，避免悬挂
  for (const [tag, p] of flushes) {
    void tag;
    await p;
  }
  const compactRows = (rows) => {
    if (!input.compactRows || !Array.isArray(rows) || rows.length <= 2) return rows;
    return {
      rowCount: rows.length,
      firstRow: rows[0],
      lastRow: rows[rows.length - 1],
    };
  };
  const callsOut = mock.calls.map((c) => {
    const o = Object.assign({}, c);
    if (input.compactRows && Array.isArray(o.rows)) o.rows = compactRows(o.rows);
    return o;
  });
  const writesOut = mock.writes.map((w) => {
    const o = Object.assign({}, w);
    if (input.compactRows && Array.isArray(o.rows)) o.rows = compactRows(o.rows);
    return o;
  });
  return {
    actions,
    finalState: snapInternals(),
    calls: callsOut,
    writes: writesOut,
    updatePool: { maxUpdateActive: mock.stats.maxUpdateActive },
    logs: logger.snapshot(),
    timerDelays: ctx.timers.slice(tBefore),
  };
};

OPS['write_buffer.disabled_paths'] = async (input, ctx) => {
  const out = {};
  const B = getEngineMod();
  const proto = B.BacktestEngine.prototype;
  const dbManager = require(path.join(ROOT, 'src/services/dbManager.js')).dbManager;
  const origGetClient = dbManager.getClient;

  // 1) _bufferSignalUpdate / _updateSignalStatus / _updateSignalMetadata
  async function engineSignalSteps(enabled) {
    const calls = [];
    const buffer = {
      addSignalUpdate(signalId, updateData) { calls.push({ signalId, updateData: cloneJson(updateData) }); },
    };
    const eng = {
      _writeBufferEnabled: enabled,
      _writeBuffer: buffer,
      _bufferSignalUpdate: proto._bufferSignalUpdate,
      _updateSignalStatus: proto._updateSignalStatus,
      _updateSignalMetadata: proto._updateSignalMetadata,
    };
    eng._bufferSignalUpdate('s1', { metadata: { a: 1 } });
    await eng._updateSignalStatus.call(eng, 's1', 'executed', { message: 'ok' });
    await eng._updateSignalStatus.call(eng, 's1', 'failed', { error: 'bad', reason: 'r', message: 'm' });
    await eng._updateSignalMetadata.call(eng, 's1', { gateLayer: { pass: true } }, { gmgn_security_raw_data: { r: 1 }, gmgn_token_info_raw_data: null });
    return { calls };
  }
  out.engineSignalUpdatesDisabled = await engineSignalSteps(false);
  out.engineSignalUpdatesEnabled = await engineSignalSteps(true);

  // 2) TradeSignal.save / Trade.save direct write via dbManager.getClient stub
  function makeDirectDb(script) {
    const calls = [];
    const db = {
      from(table) {
        const rec = { table, inserts: [] };
        calls.push(rec);
        return {
          insert(rows) {
            rec.inserts.push(cloneJson(rows));
            const p = (async () => {
              const err = script.errors && script.errors.find((e) => e.table === table && !e.used);
              if (err) { err.used = true; return { data: null, error: err.error }; }
              return { data: cloneJson(rows), error: null };
            })();
            return {
              select() { return this; },
              then(a, b) { return p.then(a, b); },
            };
          },
          update(payload) {
            const eqs = [];
            const api = {
              eq(c, v) { eqs.push([c, v]); return api; },
              then(a, b) {
                const p = (async () => {
                  const err = script.errors && script.errors.find((e) => e.table === table && e.op === 'update' && !e.used);
                  if (err) { err.used = true; return { data: null, error: err.error }; }
                  rec.updates = rec.updates || [];
                  rec.updates.push({ payload: cloneJson(payload), eqs: cloneJson(eqs) });
                  return { data: null, error: null };
                })();
                return p.then(a, b);
              },
            };
            return api;
          },
        };
      },
      calls,
    };
    return db;
  }
  {
    const { TradeSignal } = require(path.join(ROOT, 'src/trading-engine/entities/TradeSignal.js'));
    const { Trade } = require(path.join(ROOT, 'src/trading-engine/entities/Trade.js'));
    const db = makeDirectDb({ errors: [] });
    dbManager.getClient = () => db;
    try {
      const sig = new TradeSignal({
        id: 'signal-id-1', experimentId: 'exp', tokenAddress: '0xtok', tokenSymbol: 'TOK',
        chain: 'bsc', signalType: 'BUY', action: 'buy', confidence: 88, reason: 'test',
        metadata: { price: 1 }, createdAt: '2026-12-24T08:37:40.316Z',
      });
      const sigId = await sig.save();
      const trade = new Trade({
        id: 'trade-id-1', experimentId: 'exp', signalId: 'signal-id-1', tokenAddress: '0xtok',
        tokenSymbol: 'TOK', tradeDirection: 'buy', tradeStatus: 'success', success: true,
        isVirtualTrade: true, inputCurrency: 'BNB', outputCurrency: 'TOK',
        inputAmount: 0.1, outputAmount: 1000, unitPrice: 0.0001,
        createdAt: '2026-12-24T08:37:40.316Z', executedAt: new Date('2026-12-24T08:37:40.316Z'),
        metadata: { round: 1 },
      });
      const tradeId = await trade.save();
      out.tradeSignalSaveOk = { sigId, tradeId, dbCalls: db.calls };
    } finally {
      dbManager.getClient = origGetClient;
    }
  }
  {
    const { TradeSignal } = require(path.join(ROOT, 'src/trading-engine/entities/TradeSignal.js'));
    const db = makeDirectDb({ errors: [{ table: 'strategy_signals', error: { message: 'insert boom' } }] });
    dbManager.getClient = () => db;
    try {
      const sig = new TradeSignal({
        id: 'signal-id-2', experimentId: 'exp', tokenAddress: '0xtok', tokenSymbol: 'TOK',
        chain: 'bsc', signalType: 'BUY', action: 'buy', confidence: 88, reason: 'test',
        createdAt: '2026-12-24T08:37:40.316Z',
      });
      let err = null;
      try { await sig.save(); } catch (e) { err = e; }
      out.tradeSignalSaveErr = { error: err ? { name: err.name, message: err.message } : null };
    } finally {
      dbManager.getClient = origGetClient;
    }
  }
  {
    const { Trade } = require(path.join(ROOT, 'src/trading-engine/entities/Trade.js'));
    const db = makeDirectDb({ errors: [{ table: 'trades', error: { message: 'trade insert boom' } }] });
    dbManager.getClient = () => db;
    try {
      const trade = new Trade({
        id: 'trade-id-2', experimentId: 'exp', signalId: 'signal-id-1', tokenAddress: '0xtok',
        tokenSymbol: 'TOK', tradeDirection: 'buy', tradeStatus: 'success', success: true,
        isVirtualTrade: true, inputCurrency: 'BNB', outputCurrency: 'TOK',
        inputAmount: 0.1, outputAmount: 1000, unitPrice: 0.0001,
        createdAt: '2026-12-24T08:37:40.316Z', metadata: { round: 1 },
      });
      let err = null;
      try { await trade.save(); } catch (e) { err = e; }
      out.tradeSaveErr = { error: err ? { name: err.name, message: err.message } : null, dbCalls: db.calls };
    } finally {
      dbManager.getClient = origGetClient;
    }
  }

  // 3) ExperimentDataService.saveToken / updateTokenStatus (prototype 方法 + 注入 supabase/logger)
  {
    const { ExperimentDataService } = require(path.join(ROOT, 'src/web/services/ExperimentDataService.js'));
    const mkSvcLogger = () => {
      const entries = [];
      return {
        entries,
        info: (...args) => entries.push({ level: 'info', args: cloneJson(args) }),
        warn: (...args) => entries.push({ level: 'warn', args: cloneJson(args) }),
        error: (...args) => entries.push({ level: 'error', args: cloneJson(args) }),
      };
    };
    async function runDataSvc(mode) {
      const logger = mkSvcLogger();
      const fake = {
        from(table) {
          return {
            insert(data) {
              return Promise.resolve({ data: null, error: mode === 'save-error' ? { message: 'save db error', code: 'XX000' } : null });
            },
            update(payload) {
              const api = {
                eq() { return api; },
                then(a, b) {
                  return Promise.resolve({ data: null, error: mode === 'update-error' ? { message: 'update db error' } : null }).then(a, b);
                },
              };
              return api;
            },
          };
        },
      };
      const svc = Object.create(ExperimentDataService.prototype);
      svc.supabase = fake;
      svc.logger = logger;
      const token = {
        token: '0xtok', symbol: 'TOK', chain: 'bsc', platform: 'fourmeme',
        created_at: FROZEN_NOW_MS / 1000, status: 'monitoring',
      };
      const saveRes = await svc.saveToken('exp', token);
      const updRes = await svc.updateTokenStatus('exp', '0xtok', 'bought');
      return { saveRes, updRes, logger: logger.entries };
    }
    // 23505 unique conflict → saveToken true
    {
      const logger = {
        entries: [],
        info: (...a) => logger.entries.push({ level: 'info', args: cloneJson(a) }),
        warn: (...a) => logger.entries.push({ level: 'warn', args: cloneJson(a) }),
        error: (...a) => logger.entries.push({ level: 'error', args: cloneJson(a) }),
      };
      const fake = {
        from() {
          return {
            insert() { return Promise.resolve({ data: null, error: { message: 'duplicate key', code: '23505' } }); },
            update() {
              const api = { eq() { return api; }, then(a, b) { return Promise.resolve({ error: null }).then(a, b); } };
              return api;
            },
          };
        },
      };
      const svc = Object.create(ExperimentDataService.prototype);
      svc.supabase = fake;
      svc.logger = logger;
      const saveRes = await svc.saveToken('exp', { token: '0xtok', symbol: 'TOK', created_at: FROZEN_NOW_MS / 1000 });
      out.dataServiceUniqueConflict = { saveRes, logger: logger.entries };
    }
    out.dataServiceSuccess = await runDataSvc('ok');
    out.dataServiceSaveError = await runDataSvc('save-error');
    out.dataServiceUpdateError = await runDataSvc('update-error');
  }

  // 4) _createPortfolioSnapshot 缓冲关闭（直写真实时钟/ERROR）与开启（虚拟时间入 buffer）
  {
    const portfolio = {
      totalValue: 100, cashBalance: 50, availableBalance: 50, totalInvested: 10, totalPnL: 5,
      positions: new Map([['a', {}]]),
    };
    const mkEngineStub = (enabled, buffer, loggerObj) => ({
      _writeBufferEnabled: enabled,
      _writeBuffer: buffer,
      _portfolioManager: { getPortfolio: () => portfolio },
      _portfolioId: 'p1',
      _experimentId: 'exp',
      _loopCount: 2,
      _logger: loggerObj,
      _createPortfolioSnapshot: proto._createPortfolioSnapshot,
    });
    const mkCapLogger = () => {
      const entries = [];
      return {
        entries,
        info: (...args) => entries.push({ level: 'info', args: cloneJson(args) }),
        warn: (...args) => entries.push({ level: 'warn', args: cloneJson(args) }),
        error: (...args) => entries.push({ level: 'error', args: cloneJson(args) }),
      };
    };
    // 关闭缓冲：disaboded → super 直写
    const db = makeDirectDb({ errors: [] });
    dbManager.getClient = () => db;
    try {
      const capLog = mkCapLogger();
      const stub = mkEngineStub(false, null, capLog);
      await proto._createPortfolioSnapshot.call(stub, 123456789);
      const db2 = makeDirectDb({ errors: [{ table: 'portfolio_snapshots', error: { message: 'snapshot boom' } }] });
      dbManager.getClient = () => db2;
      const capLog2 = mkCapLogger();
      const stub2 = mkEngineStub(false, null, capLog2);
      await proto._createPortfolioSnapshot.call(stub2, 123456789);
      out.portfolioSnapshotDisabled = {
        virtualTsIgnored: 123456789,
        ok: { dbCalls: db.calls, logger: capLog.entries },
        error: { dbCalls: db2.calls, logger: capLog2.entries },
      };
    } finally {
      dbManager.getClient = origGetClient;
    }
    // 开启缓冲：虚拟时间入 buffer，无 DB 调用
    const bufferCalls = [];
    const capLog3 = mkCapLogger();
    const stub3 = mkEngineStub(true, { addSnapshotInsert: (row) => bufferCalls.push(cloneJson(row)) }, capLog3);
    await proto._createPortfolioSnapshot.call(stub3, 123456789);
    out.portfolioSnapshotEnabled = { bufferCalls, logger: capLog3.entries };
  }

  return out;
};

// ───────────────────────── Stats / round-pnl / hourly / planner ops ─────────────────────────

function getStatsClass() {
  return require(path.join(ROOT, 'src/web/services/ExperimentStatsService.js'));
}

OPS['stats.token_pnl'] = async (input, ctx) => {
  const { ExperimentStatsService } = getStatsClass();
  const svc = Object.create(ExperimentStatsService.prototype);
  const results = [];
  for (const c of input.cases || []) {
    let out;
    try {
      const v = svc.calculateTokenPnL(c.tokenAddress, c.trades);
      out = { ok: true, value: v };
    } catch (e) { out = { ok: false, error: e }; }
    results.push({ label: c.label, out });
  }
  return { results };
};

OPS['stats.from_returns'] = async (input, ctx) => {
  const { ExperimentStatsService } = getStatsClass();
  const svc = Object.create(ExperimentStatsService.prototype);
  const results = [];
  for (const c of input.cases || []) {
    let out;
    try {
      const v = svc.calculateStatsFromReturns(c.tokenReturns);
      out = { ok: true, value: v };
    } catch (e) { out = { ok: false, error: e }; }
    results.push({ label: c.label, out });
  }
  return { results };
};

function summarizeRows(rows) {
  if (!Array.isArray(rows)) return rows;
  const ids = rows.map((r) => (r && r.id !== undefined ? r.id : null));
  return {
    rowCount: rows.length,
    idsSha256: sha256Hex(JSON.stringify(ids)),
    firstRow: rows.length ? rows[0] : null,
    lastRow: rows.length ? rows[rows.length - 1] : null,
    rows: rows.length <= 20 ? rows : undefined,
  };
}

OPS['stats.experiment'] = async (input, ctx) => {
  const { ExperimentStatsService } = getStatsClass();
  const results = [];
  for (const c of input.cases || []) {
    const svc = Object.create(ExperimentStatsService.prototype);
    if (c.mode === 'getTrades') {
      const fake = createFakeClient({
        tables: { trades: c.trades || [] },
        rules: c.rules || [],
        classify: () => 'tradesSelect',
      });
      svc.supabase = fake;
      let out;
      try {
        const res = await svc.getTrades(c.experimentId || 'exp');
        out = { ok: true, value: summarizeRows(res) };
      } catch (e) { out = { ok: false, error: e }; }
      results.push({ name: c.name, mode: c.mode, out, queries: fake.calls });
    } else if (c.mode === 'calculateExperimentStats') {
      const consoleErrs = [];
      const origErr = console.error;
      console.error = (...args) => consoleErrs.push(args.map((x) => (typeof x === 'string' ? x : String(x))).join(' '));
      try {
        if (c.getTradesThrows) {
          svc.getTrades = async () => { throw new Error(c.getTradesThrows); };
        } else {
          svc.getTrades = async () => c.rows;
        }
        let out;
        try {
          const v = await svc.calculateExperimentStats(c.experimentId || 'exp');
          out = { ok: true, value: v };
        } catch (e) { out = { ok: false, error: e }; }
        results.push({ name: c.name, mode: c.mode, out, consoleErrors: consoleErrs });
      } finally {
        console.error = origErr;
      }
    } else {
      throw new Error(`[harness] 未知 stats.experiment mode: ${c.mode}`);
    }
  }
  return { results };
};

OPS['stats.log_format'] = async (input, ctx) => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
  const m = engineSrc.match(/`📊 收益统计已写入:[\s\S]*?收益率 \$\{stats\.totalReturn >= 0 \? '\+' : ''\}\$\{Number\(stats\.totalReturn\)\.toFixed\(2\)\}%`/);
  if (!m) throw new Error('[harness] 未在 BacktestEngine.js 中找到 stats 日志模板表达式');
  const render = new Function('stats', `return ${m[0]};`);
  const results = [];
  for (const c of input.cases || []) {
    results.push({ label: c.label, stats: c.stats, text: render(c.stats) });
  }
  const toFixedCases = [];
  for (const c of input.toFixedCases || []) {
    const x = c.x;
    toFixedCases.push({ x, digits: c.digits, text: Number(x).toFixed(c.digits), nonNeg: x >= 0 });
  }
  return { rendered: results, toFixedCases, templateSource: m[0] };
};

function loadRoundPnlForTest() {
  const srcPath = path.join(ROOT, 'scripts/tmp-round-pnl.cjs');
  const src = fs.readFileSync(srcPath, 'utf8').replace(/^#![^\n]*\n/, '');
  const fakeRequire = (id) => require(id);
  fakeRequire.main = undefined;
  const moduleObj = { exports: {}, id: srcPath, filename: srcPath, loaded: false };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', src + '\nmodule.exports.__test = { attributeRounds, attributeExperiment, printTypeTable, sgn };');
  fn(fakeRequire, moduleObj, moduleObj.exports, srcPath, path.dirname(srcPath));
  return moduleObj.exports.__test;
}

OPS['round_pnl'] = async (input, ctx) => {
  const { attributeRounds, attributeExperiment, printTypeTable } = loadRoundPnlForTest();
  const { ExperimentStatsService } = getStatsClass();
  const svc = Object.create(ExperimentStatsService.prototype);
  const roundResults = [];
  for (const c of input.roundCases || []) {
    let seq = 0;
    let classifyBuy;
    if (c.classify === 'byRoundNo') {
      classifyBuy = () => ({ type: seq++ === 0 ? 'first' : 'reentry' });
    } else if (c.classify === 'allNull') {
      classifyBuy = () => null;
    } else if (c.classify === 'constant') {
      classifyBuy = () => ({ type: c.type || 'T', sym: c.sym });
    } else {
      classifyBuy = () => ({ type: 'unknown' });
    }
    let mine;
    try {
      mine = attributeRounds(c.trades, classifyBuy);
      const official = svc.calculateTokenPnL(c.tokenAddress || 'T', c.trades);
      const offPnl = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
      roundResults.push({
        label: c.label,
        ok: true,
        value: mine,
        official,
        officialPnl: offPnl,
        diff: mine.tokenPnl - offPnl,
        reconcileThrows: Math.abs(mine.tokenPnl - offPnl) > 1e-9,
      });
    } catch (e) {
      roundResults.push({ label: c.label, ok: false, error: e });
    }
  }
  const expResults = [];
  for (const c of input.attributeExperimentCases || []) {
    const fake = createFakeClient({
      tables: {
        trades: c.trades || [],
        strategy_signals: c.signals || [],
      },
      classify: () => 'any',
      rules: [],
    });
    const origLog = console.log;
    const lines = [];
    console.log = (...args) => lines.push(args.map((x) => String(x)).join(' '));
    try {
      const r = await attributeExperiment(fake, svc, c.expId);
      const byType = [...r.byType.entries()].map(([k, v]) => [k, v]);
      if (c.printTableTitle) printTypeTable(c.printTableTitle, r.byType);
      expResults.push({
        name: c.name,
        ok: true,
        value: { byType, perToken: r.perToken, st: r.st, unmatched: r.unmatched },
        printedLines: lines.slice(),
        queries: fake.calls,
      });
    } catch (e) {
      expResults.push({ name: c.name, ok: false, error: e, printedLines: lines.slice(), queries: fake.calls });
    } finally {
      console.log = origLog;
    }
  }
  return { roundResults, attributeExperimentResults: expResults };
};

function loadHourlyModuleWithStub(fakeRef, logSink) {
  const srcPath = path.join(ROOT, 'src/web/services/ExperimentHourlyStatsService.js');
  const src = fs.readFileSync(srcPath, 'utf8');
  class StubLogger {
    constructor() {}
    _push(level, args) {
      if (!logSink) return;
      let msg;
      if (args.length >= 3 && typeof args[2] === 'string') msg = args[2];
      else if (args.length >= 2 && typeof args[1] === 'string') msg = args[1];
      else if (typeof args[0] === 'string') msg = args[0];
      else msg = args.map((x) => String(x)).join(' ');
      logSink[level].push(msg);
    }
    info(...args) { this._push('info', args); }
    warn(...args) { this._push('warn', args); }
    error(...args) { this._push('error', args); }
    debug(...args) { this._push('debug', args); }
  }
  const customRequire = (id) => {
    if (String(id).includes('dbManager')) return { dbManager: { getClient: () => fakeRef.client } };
    if (String(id).includes('services/logger')) return StubLogger;
    return require(id);
  };
  const moduleObj = { exports: {}, id: srcPath, filename: srcPath, loaded: false };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', src);
  fn(customRequire, moduleObj, moduleObj.exports, srcPath, path.dirname(srcPath));
  return moduleObj.exports;
}

OPS['hourly_stats.pure'] = async (input, ctx) => {
  const mod = loadHourlyModuleWithStub({ client: null });
  const out = {
    constants: {
      PLATFORMS: mod.PLATFORMS,
      HOUR_MS: mod.HOUR_MS,
      GRAD_CHUNK_MS: mod.GRAD_CHUNK_MS,
      GRAD_WEIGHT: mod.GRAD_WEIGHT,
      HEAT_THRESHOLDS: mod.HEAT_THRESHOLDS,
    },
    expandPlatforms: [],
    computeHeatLabel: [],
    bucketTokensByHour: [],
    bucketGraduationsByHour: [],
    buildHourSeries: [],
    mergeHourBuckets: [],
    buildSummary: [],
  };
  for (const c of input.expandPlatforms || []) out.expandPlatforms.push({ raw: c, value: mod.expandPlatforms(c) });
  for (const c of input.computeHeatLabel || []) {
    out.computeHeatLabel.push({ scope: c.scope, newTokens: c.newTokens, gradTotal: c.gradTotal, value: mod.computeHeatLabel(c.scope, c.newTokens, c.gradTotal) });
  }
  for (const c of input.bucketTokensByHour || []) {
    const r = mod.bucketTokensByHour(c.rows);
    out.bucketTokensByHour.push({
      label: c.label,
      byHour: [...r.byHour.entries()].map(([h, pmap]) => [h, [...pmap.entries()]]),
      skippedNull: r.skippedNull,
    });
  }
  for (const c of input.bucketGraduationsByHour || []) {
    const r = mod.bucketGraduationsByHour(c.rows, new Set(c.discoveredSet || []));
    out.bucketGraduationsByHour.push({
      label: c.label,
      byHour: [...r.byHour.entries()].map(([h, pmap]) => [h, [...pmap.entries()]]),
      unplaced: r.unplaced,
    });
  }
  for (const c of input.buildHourSeries || []) {
    const tMap = new Map((c.tokensByHour || []).map(([h, arr]) => [h, new Map(arr)]));
    const gMap = new Map((c.gradsByHour || []).map(([h, arr]) => [h, new Map(arr)]));
    const failed = new Set(c.failed || []);
    const hours = mod.buildHourSeries(c.startMs, c.endMs, tMap, gMap, failed, c.platformList || undefined);
    out.buildHourSeries.push({ label: c.label, hours });
  }
  for (const c of input.mergeHourBuckets || []) {
    out.mergeHourBuckets.push({ label: c.label, granularityHours: c.granularityHours, hours: mod.mergeHourBuckets(c.hours, c.granularityHours) });
  }
  for (const c of input.buildSummary || []) {
    out.buildSummary.push({ label: c.label, summary: mod.buildSummary(c.hours, c.platforms) });
  }
  return out;
};

function makeHourlyFake(script) {
  const fakeRef = { client: null };
  const calls = [];
  const gradErrCounts = new Map();
  const client = {
    from(table) {
      const ops = [];
      calls.push({ table, ops });
      const b = {
        select: (cols, opts) => { ops.push(['select', cols, opts || null]); b._cols = cols; b._countExact = !!(opts && opts.count === 'exact'); return b; },
        eq: (c, v) => { ops.push(['eq', c, v]); b._eqs = b._eqs || []; b._eqs.push([c, v]); return b; },
        gte: (c, v) => { ops.push(['gte', c, v]); b._gte = [c, v]; return b; },
        lt: (c, v) => { ops.push(['lt', c, v]); b._lt = [c, v]; return b; },
        gt: (c, v) => { ops.push(['gt', c, v]); b._gt = [c, v]; return b; },
        lte: (c, v) => { ops.push(['lte', c, v]); b._lte = [c, v]; return b; },
        order: (c, o) => { ops.push(['order', c, o]); return b; },
        limit: (n) => { ops.push(['limit', n]); b._limit = n; return b; },
        range: (a, z) => { ops.push(['range', a, z]); b._range = [a, z]; return b; },
        single: async () => {
          const row = script.experimentsRow || null;
          if (row) return { data: row, error: null };
          return { data: null, error: script.experimentsError || { message: '行不存在' } };
        },
        then: (resolve, reject) => executeHourlyQuery(table, b, script, calls, gradErrCounts).then(resolve, reject),
      };
      return b;
    },
  };
  fakeRef.client = client;
  return { client, calls };
}

async function executeHourlyQuery(table, b, script, calls, gradErrCounts) {
  if (table === 'experiments') {
    const row = script.experimentsRow || null;
    return row ? { data: row, error: null } : { data: null, error: script.experimentsError || { message: '行不存在' } };
  }
  if (table === 'experiment_tokens') {
    const offset = b._range ? b._range[0] : 0;
    let pages = script.tokenPages;
    if (!pages && script.tokenPagesRepeat) {
      const r = script.tokenPagesRepeat;
      const page = [];
      for (let i = 0; i < r.perPage; i++) {
        page.push({
          token_address: `${r.token_addressPrefix || '0xp'}${i}`,
          platform: r.platform || 'fourmeme',
          discovered_at: r.discovered_at,
        });
      }
      pages = Array.from({ length: r.pages }, () => page);
    }
    pages = pages || [[]];
    const idx = Math.min(Math.floor(offset / 1000), pages.length - 1);
    return { data: pages[idx] || [], error: null };
  }
  if (table === 'wss_events') {
    const kindEq = (b._eqs || []).find(([c]) => c === 'kind');
    if (!kindEq || kindEq[1] !== 'graduation') return { data: [], count: 0, error: null };
    const platEq = (b._eqs || []).find(([c]) => c === 'platform');
    const platform = platEq ? platEq[1] : null;
    const s = new Date(b._gte[1]).getTime();
    const e = new Date(b._lt[1]).getTime();
    const failCfg = script.gradFail && script.gradFail[platform];
    if (failCfg) {
      const n = (gradErrCounts.get(platform) || 0) + 1;
      gradErrCounts.set(platform, n);
      if (failCfg.always || n <= (failCfg.times === undefined ? 3 : failCfg.times)) {
        const msg = failCfg.error ? failCfg.error.message : 'grad boom';
        if (failCfg.countNull) return { data: [], count: null, error: null };
        if (failCfg.mismatch) return { data: [{ token_address: '0xa', block_time: new Date(s).toISOString() }], count: failCfg.mismatchCount || 5, error: null };
        return { data: null, error: { message: msg } };
      }
    }
    let source = script.gradRows || [];
    if (script.gradBulk) {
      const gb = script.gradBulk;
      source = [];
      const base = gb.startMs;
      for (let i = 0; i < gb.count; i++) {
        source.push({
          platform: gb.platform,
          token_address: `${gb.prefix || '0xbulk'}${i}`,
          block_time: new Date(base + Math.floor(i * (gb.endMs - gb.startMs) / gb.count)).toISOString(),
        });
      }
    }
    const data = source.filter((r) => r.platform === platform
      && new Date(r.block_time).getTime() >= s && new Date(r.block_time).getTime() < e);
    const limit = b._limit || 1000;
    return { data: data.slice(0, limit), count: data.length, error: null };
  }
  return { data: [], error: { message: `未知表 ${table}` } };
}

OPS['hourly_stats.orchestration'] = async (input, ctx) => {
  const results = [];
  for (const c of input.cases || []) {
    const fake = makeHourlyFake(c.script || {});
    const logs = { info: [], warn: [], error: [] };
    const mod = loadHourlyModuleWithStub(fake, logs);
    const svc = new mod.ExperimentHourlyStatsService();
    const tBefore = ctx.timers.length;
    let out;
    let errorStatus;
    try {
      if (c.callsPlan) {
        const steps = [];
        for (const p of c.callsPlan) {
          const before = fake.calls.length;
          const r = await svc.getHourlyStats(c.experimentId || 'exp-1', p);
          steps.push({
            opts: p,
            fresh: r.fresh,
            cachedAt: r.cachedAt,
            newCalls: fake.calls.length - before,
            resultSummary: {
              hoursLength: r.hours ? r.hours.length : null,
              experiment: r.experiment,
              warnings: r.warnings,
              summary: r.summary,
              heatThresholds: r.heatThresholds,
              gradWeight: r.gradWeight,
            },
          });
        }
        out = { ok: true, steps };
      } else {
        const r = await svc.getHourlyStats(c.experimentId || 'exp-1', c.opts || {});
        if (c.includeFullHours === false) {
          out = {
            ok: true,
            fresh: r.fresh,
            result: {
              experiment: r.experiment,
              warnings: r.warnings,
              summary: r.summary,
              heatThresholds: r.heatThresholds,
              gradWeight: r.gradWeight,
              hoursLength: r.hours.length,
              firstHour: r.hours[0] || null,
              lastHour: r.hours[r.hours.length - 1] || null,
            },
          };
        } else {
          out = { ok: true, fresh: r.fresh, cachedAt: r.cachedAt, result: r };
        }
      }
    } catch (e) {
      out = { ok: false, error: e };
      errorStatus = e && e.status;
    }
    let callsOut = fake.calls;
    if (c.compactCalls) {
      const byTable = {};
      const firstByTable = [];
      const seenTables = new Set();
      let anyOrderOnWssEvents = false;
      for (const call of fake.calls) {
        byTable[call.table] = (byTable[call.table] || 0) + 1;
        if (!seenTables.has(call.table)) {
          seenTables.add(call.table);
          firstByTable.push({ table: call.table, ops: call.ops });
        }
        if (call.table === 'wss_events' && call.ops.some((o) => o[0] === 'order')) anyOrderOnWssEvents = true;
      }
      callsOut = {
        total: fake.calls.length,
        byTable,
        firstByTable,
        anyOrderOnWssEvents,
      };
    }
    const entry = {
      name: c.name,
      out,
      calls: callsOut,
      timerDelays: ctx.timers.slice(tBefore),
      logs,
    };
    if (errorStatus !== undefined) entry.status = errorStatus;
    results.push(entry);
  }
  return { results };
};

OPS['runner.task_result_parse'] = async (input, ctx) => {
  const fakeWt = path.join(ctx.tmpRoot, 'wt');
  const logsDir = path.join(fakeWt, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const srcPath = path.join(ROOT, 'scripts/run-backtests-parallel.cjs');
  let src = fs.readFileSync(srcPath, 'utf8').replace(/^#![^\n]*\n/, '');
  src = src.replace(/\nmain\(\)\.catch\(\(e\) => \{[\s\S]*$/, '\n');
  src += '\nmodule.exports.__test = { collectTaskResult, countLinesWith, lastLineWith, afterLastMarker, afterLastBracket };\n';
  const runnerCodec = src;
  const runnerTag = input.tag || 'tag';
  const fakeProcess = {
    argv: ['node', 'run-backtests-parallel.cjs', 'ancestor', runnerTag, '3600', 'PT333', 'v185', 'exp1'],
    env: { EXPECT_FP: 'FP183', FROZEN_MODE: 'auto' },
    exit(code) { throw new Error(`[harness] runner process.exit(${code})`); },
    on() {},
    chdir() {},
    cwd: () => fakeWt,
    stdout: { write() {} },
    stderr: { write() {} },
  };
  const customRequire = (id) => {
    if (id === './lib/backtest-parallel-plan.cjs') return require(path.join(ROOT, 'scripts/lib/backtest-parallel-plan.cjs'));
    if (id === 'child_process') {
      return {
        spawn() { throw new Error('[harness] spawn not expected'); },
        execFileSync() { throw new Error('[harness] execFileSync not expected'); },
        execSync(cmd) {
          if (String(cmd).includes('git rev-parse --short HEAD')) return 'abc1234\n';
          throw new Error(`[harness] unexpected execSync: ${cmd}`);
        },
      };
    }
    if (id === 'dotenv') return { config() {} };
    if (String(id).startsWith('../src')) throw new Error(`[harness] db require not expected: ${id}`);
    return require(id);
  };
  const moduleObj = { exports: {}, id: srcPath, filename: srcPath, loaded: false };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', 'process', runnerCodec);
  fn(customRequire, moduleObj, moduleObj.exports, srcPath, path.join(fakeWt, 'scripts'), fakeProcess);
  const test = moduleObj.exports.__test;

  const results = [];
  for (const c of input.cases || []) {
    // 清理本 case 的日志文件（同实验前缀）
    for (const f of fs.readdirSync(logsDir)) {
      if (f.startsWith(`experiment-${c.task.id}-`) && f.endsWith('.log')) fs.rmSync(path.join(logsDir, f), { force: true });
    }
    for (const lf of c.logFiles || []) {
      const abs = path.join(logsDir, lf.name);
      fs.writeFileSync(abs, lf.content, 'utf8');
      if (lf.mtimeMs !== undefined) {
        const t = new Date(lf.mtimeMs);
        fs.utimesSync(abs, t, t);
      }
    }
    const origLog = console.log;
    const noteLines = [];
    console.log = (...args) => noteLines.push(args.map((x) => String(x)).join(' '));
    let out;
    try {
      const t0 = H_FROZEN_NOW_MS() - (c.elapsedMs === undefined ? 0 : c.elapsedMs);
      const caseTag = c.tag || runnerTag;
      const outPath = path.join(logsDir, `run-parallel-${caseTag}-${c.task.id}.out`);
      const res = test.collectTaskResult(c.task, c.frozen === true, c.code === undefined ? 0 : c.code, c.signal === undefined ? null : c.signal, c.timedOut === true, t0, outPath);
      out = { ok: true, result: res };
    } catch (e) {
      out = { ok: false, error: e };
    } finally {
      console.log = origLog;
    }
    results.push({ name: c.name, out, noteLines });
  }
  return { results };
};

function H_FROZEN_NOW_MS() {
  return FROZEN_NOW_MS;
}

OPS['runner.scope_planner'] = async (input, ctx) => {
  const planMod = require(path.join(ROOT, 'scripts/lib/backtest-parallel-plan.cjs'));
  const B = getEngineMod();
  const scopeResults = [];
  for (const c of input.scopeCases || []) {
    let r;
    try {
      r = planMod.computeTaskScope(c.experimentId, c.config);
      const out = { scope: r.scope, freezable: r.freezable };
      if (r.scope && r.scope.startsWith('win-')) {
        const bt = (c.config && c.config.backtest) || {};
        const s = new Date(bt.startTime).getTime();
        const e = new Date(bt.endTime).getTime();
        out.windowScopeKey = planMod.windowScopeKey(s, e);
        out.engineWindowCacheScopeKey = B.buildWindowCacheScopeKey(s, e);
      }
      scopeResults.push({ label: c.label, ok: true, value: out });
    } catch (e) {
      scopeResults.push({ label: c.label, ok: false, error: e });
    }
  }
  const buildKeys = [];
  for (const c of input.keyCases || []) {
    if (c.kind === 'window') {
      const out = {
        planner: planMod.windowScopeKey(c.startMs, c.endMs),
        engine: B.buildWindowCacheScopeKey(c.startMs, c.endMs),
      };
      buildKeys.push({ kind: 'window', label: c.label, out });
    } else if (c.kind === 'case') {
      buildKeys.push({ kind: 'case', label: c.label, out: { engine: B.buildCaseCacheScopeKey(c.id) } });
    }
  }
  const plannerResults = [];
  for (const sc of input.plannerScenarios || []) {
    let plan = null;
    const stepsOut = [];
    try {
      plan = planMod.createPlanner(sc.tasks, sc.mode === undefined ? 'auto' : sc.mode);
      for (const st of sc.steps || []) {
        let rec = { op: st.op };
        try {
          if (st.op === 'next') {
            const nx = plan.nextRunnable();
            rec.value = nx ? { taskId: nx.task.id, frozen: nx.frozen } : null;
          } else if (st.op === 'startNext') {
            const nx = plan.nextRunnable();
            if (nx) { plan.onStart(nx.task, nx.frozen); rec.value = { started: nx.task.id, frozen: nx.frozen }; }
            else rec.value = null;
          } else if (st.op === 'finish') {
            const task = plan.tasks.find((t) => t.id === st.taskId);
            const r = plan.onFinish(task, st.ok);
            rec.value = { taskId: r.id, status: r.status, ok: r.ok, frozen: r.frozen };
          } else if (st.op === 'startTask') {
            const task = plan.tasks.find((t) => t.id === st.taskId);
            plan.onStart(task, st.frozen);
            rec.value = { taskId: task.id, status: task.status, frozen: task.frozen };
          } else if (st.op === 'state') {
            rec.value = {
              tasks: plan.tasks.map((t) => ({ id: t.id, scope: t.scope, freezable: t.freezable, index: t.index, status: t.status, frozen: t.frozen, ok: t.ok })),
              scopeStates: [...plan.scopeStates.entries()].map(([k, v]) => [k, { snapshotReady: v.snapshotReady, normalRunning: v.normalRunning, frozenRunning: v.frozenRunning }]),
              allDone: plan.allDone(),
              activeCount: plan.activeCount(),
            };
          } else throw new Error(`[harness] 未知 planner step: ${st.op}`);
          rec.ok = true;
        } catch (e) { rec.ok = false; rec.error = e; }
        stepsOut.push(rec);
      }
    } catch (e) {
      plannerResults.push({ name: sc.name, ok: false, error: e, steps: stepsOut });
      continue;
    }
    plannerResults.push({
      name: sc.name,
      ok: true,
      mode: plan.mode,
      steps: stepsOut,
      final: {
        tasks: plan.tasks.map((t) => ({ id: t.id, scope: t.scope, freezable: t.freezable, index: t.index, status: t.status, frozen: t.frozen, ok: t.ok })),
        scopeStates: [...plan.scopeStates.entries()].map(([k, v]) => [k, { snapshotReady: v.snapshotReady, normalRunning: v.normalRunning, frozenRunning: v.frozenRunning }]),
        allDone: plan.allDone(),
        activeCount: plan.activeCount(),
      },
    });
  }
  return { scopeResults, buildKeys, plannerResults };
};

OPS['tick_cache.sidecars'] = async (input, ctx) => {
  const tokenMeta = await OPS['tick_cache.sidecar_token_meta'](input.tokenMeta, ctx);
  const graduation = await OPS['tick_cache.sidecar_graduation'](input.graduation, ctx);
  return { tokenMeta, graduation };
};

OPS['tick_cache.sample_js_base'] = async (input, ctx) => {
  const abs = path.join(ROOT, input.path);
  const buf = fs.readFileSync(abs);
  const payload = zlib.gunzipSync(buf);
  const text = payload.toString('utf8');
  const lines = text.split('\n');
  const nonEmpty = lines.filter((l) => l.length > 0);
  const ids = [];
  for (const l of nonEmpty) ids.push(JSON.parse(l).id);
  let strictlyIncreasing = true;
  for (let i = 1; i < ids.length; i++) if (!(ids[i - 1] < ids[i])) strictlyIncreasing = false;
  const metaPath = abs.replace(/\.jsonl\.gz$/, '.meta.json');
  const metaRaw = fs.existsSync(metaPath) ? fs.readFileSync(metaPath, 'utf8') : null;
  const nHead = input.nHead === undefined ? 10 : input.nHead;
  const nTail = input.nTail === undefined ? 10 : input.nTail;
  return {
    gzipBytes: buf.length,
    gzipSha256: sha256Hex(buf),
    payloadBytes: payload.length,
    payloadSha256: sha256Hex(payload),
    lineCount: nonEmpty.length,
    newlineCount: (text.match(/\n/g) || []).length,
    trailingSegmentEmpty: lines[lines.length - 1] === '',
    headerHex10: buf.subarray(0, 10).toString('hex'),
    trailerHex8: buf.subarray(buf.length - 8).toString('hex'),
    metaRaw,
    metaSha256: metaRaw === null ? null : sha256Hex(metaRaw),
    meta: metaRaw === null ? null : JSON.parse(metaRaw),
    firstLines: nonEmpty.slice(0, nHead),
    lastLines: nonEmpty.slice(-nTail),
    firstRowBytesWithNewline: Buffer.byteLength(nonEmpty[0] + '\n', 'utf8'),
    lastRowBytesWithNewline: Buffer.byteLength(nonEmpty[nonEmpty.length - 1] + '\n', 'utf8'),
    firstRow: JSON.parse(nonEmpty[0]),
    lastRow: JSON.parse(nonEmpty[nonEmpty.length - 1]),
    idsStrictlyIncreasing: strictlyIncreasing,
    firstId: ids[0],
    lastId: ids[ids.length - 1],
    storedLineSampleSha256: sha256Hex(nonEmpty.slice(0, nHead).join('\n') + '\n'),
  };
};

OPS['write_buffer.retry_table'] = async (input, ctx) => {
  const { BacktestWriteBuffer } = getWriteBufferClass();
  const results = [];
  for (const c of input.cases || []) {
    const logger = mkLogger();
    const mock = createWriteBufferMock();
    const wb = new BacktestWriteBuffer(mock.supabase, logger, c.opts || {});
    const tBefore = ctx.timers.length;
    const res = await wb._dbCallWithRetry(async () => {
      if (c.mode === 'throw') {
        const e = new Error(c.error.message || 'err');
        if (c.error.code !== undefined) e.code = c.error.code;
        if (c.error.status !== undefined) e.status = c.error.status;
        throw e;
      }
      return { error: c.error };
    }, { op: c.opName || '测试操作', table: c.table || 'strategy_signals', experimentId: 'exp' });
    results.push({
      label: c.label,
      errorInput: c.error,
      mode: c.mode || 'return',
      opts: c.opts || null,
      result: res,
      logs: logger.snapshot(),
      timerDelays: ctx.timers.slice(tBefore),
    });
  }
  return { results };
};

/* __MORE_OPS__ */

// ───────────────────────── 入口 ─────────────────────────

async function executeOp(op, input) {
  const fn = OPS[op];
  if (!fn) throw new Error(`[harness] 未知 op: ${op}`);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'm2cs-'));
  let tmpReal = tmpRoot;
  try { tmpReal = fs.realpathSync(tmpRoot); } catch (_) { /* ignore */ }
  let raw;
  try {
    raw = await withVirtualEnv(async (venv) => {
      const ctx = {
        tmpRoot,
        timers: venv.timers,
        normalize: (v) => normalizeValue(v, [tmpRoot, tmpReal]),
      };
      return fn(input, ctx);
    });
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
  return normalizeValue(raw, [tmpRoot, tmpReal]);
}

/** 执行一个 fixture 定义（def.input 为已解码 JS 值），返回编码后的期望。 */
async function executeFixtureDef(def) {
  const raw = await executeOp(def.op, def.input);
  return encode(raw);
}

/** 自检：解码 fixture.input 重放并与 fixture.expected 比较（编码后深等）。 */
async function replayFixture(fixture) {
  const input = decode(fixture.input);
  const got = await executeFixtureDef({ op: fixture.op, input });
  const exp = fixture.expected;
  const same = JSON.stringify(got) === JSON.stringify(exp);
  return { same, got, expected: exp };
}

module.exports = {
  ROOT,
  BASELINE_COMMIT,
  SPEC_REL,
  FROZEN_NOW_MS,
  FROZEN_NOW_ISO,
  encode,
  decode,
  validateEncoded,
  sha256Hex,
  sha1Hex,
  cloneJson,
  deferred,
  mkLogger,
  createFakeClient,
  snapshotArtifacts,
  applyFileOps,
  executeOp,
  executeFixtureDef,
  replayFixture,
};
