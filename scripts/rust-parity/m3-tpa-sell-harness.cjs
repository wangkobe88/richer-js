'use strict';
/**
 * M3 tpa-sell-gate（TPA conviction/gate · factor-sell-filter · sell-gate-layer · 卖侧辅助）JS oracle harness。
 *
 * 约定（与 M2 / T4 harness 一致）：
 *   - 所有期望值来自真实 JS 模块执行（零 DB 零网络；假 supabase / 预填缓存 / 注入时钟 / 冻结 nowTs）。
 *   - 输入/期望用 scripts/rust-parity/core-fixture-codec.cjs 编码：
 *     NaN/±Infinity/-0 → $jsNumber；undefined → $jsUndefined；Set → $jsSet；Map → $jsMap；
 *     Error → $jsThrow（name/message 逐字）；缺失键不出现（缺失 ≠ null ≠ undefined）。
 *   - 顶层 TZ=UTC；时钟显式注入（fixed / seq），禁止依赖真墙钟。
 *   - 本文件只做 JS oracle 执行；录制与写盘在 record-m3-tpa-sell-fixtures.cjs。
 *   - 允许的 fake：dbManager 客户端（假 PostgREST，零网络）、_getClient 覆写、TradeSignal.save 桩
 *     （捕获信号行）、wallet-profile-builder 桩（仅 tpaGate.alignStub：锁 TPA 自己的对齐逻辑，
 *     不冒充 builder 真值——O-2）。
 */

process.env.TZ = 'UTC';

const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE_COMMIT = '093732b3';
const SPEC_REL = 'docs/rust-migration/specs/richer-analysis/tpa-sell-gate.md';
const FROZEN_NOW_MS = 1760000000000; // 与 _test_tpa_gate/_test_tpa_conviction 的 T0 对齐

const codec = require('./core-fixture-codec.cjs');
const { encode, decode, validateEncoded } = codec;

function sha256Hex(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const REQ = (rel) => require(path.join(ROOT, rel));

// 真实 JS 模块（延迟 require，避免加载期副作用影响时钟）
let M = null;
function mods() {
  if (M) return M;
  M = {
    C: REQ('src/market-analysis/tpa-conviction.js'),
    TPA: REQ('src/market-analysis/tpa-gate.js'),
    Legacy: REQ('src/trading-engine/core/factor-sell-filter.js'),
    SGL: REQ('src/trading-engine/core/sell-gate-layer.js'),
    PL: REQ('src/market-analysis/profit-lock-exit.js'),
    DB: REQ('src/market-analysis/dip-bounce-exit.js'),
    PF: REQ('src/market-analysis/premise-fail-exit.js'),
    HP: REQ('src/market-analysis/high-profit-no-backing-exit.js'),
    SR: REQ('src/market-analysis/stall-restart.js'),
    PP: REQ('src/market-analysis/participant-profile.js'),
    SPTR: REQ('src/market-analysis/sell-point-type-router.js'),
    MM: REQ('src/market-analysis/mm-shape-monitor.js'),
    ESB: REQ('src/market-analysis/entry-small-sell-bundle-exit.js'),
    MMT: REQ('src/market-analysis/market-maker-types.js'),
    SSL: REQ('src/trading-engine/core/stall-sell-leg.js'),
    EP: REQ('src/trading-engine/core/entry-premise.js'),
    CE: REQ('src/strategies/ConditionEvaluator.js'),
    ActStage: REQ('src/market-analysis/act-stage.js'),
    TS: REQ('src/trading-engine/entities/TradeSignal.js'),
  };
  M.ATE = REQ('src/trading-engine/core/AbstractTradingEngine.js').AbstractTradingEngine;
  return M;
}

// ───────────────────────── 通用工具 ─────────────────────────

function mkCaptureLogger() {
  const logs = [];
  const mk = (level) => (...args) => {
    const msg = args.map((a) => {
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch (_) { return String(a); }
    }).join(' ');
    logs.push({ level, msg });
  };
  return {
    logs,
    info: mk('info'),
    warn: mk('warn'),
    error: mk('error'),
    debug: mk('debug'),
  };
}

function makeClock(spec) {
  const s = spec || {};
  const st = {
    mode: s.mode || 'fixed',
    value: s.value !== undefined ? s.value : FROZEN_NOW_MS,
    values: Array.isArray(s.values) ? s.values.slice() : null,
    idx: 0,
  };
  return {
    now() {
      if (st.mode === 'seq' && st.values && st.values.length) {
        const v = st.values[Math.min(st.idx, st.values.length - 1)];
        st.idx += 1;
        return v;
      }
      return st.value;
    },
    setNow(v) { st.mode = 'fixed'; st.value = v; },
  };
}

async function withClock(clock, fn) {
  const realNow = Date.now;
  Date.now = () => clock.now();
  try {
    return await fn();
  } finally {
    Date.now = realNow;
  }
}

const THROWING_CLIENT = {
  get from() { throw new Error('DB_ACCESS: fake client from() 被触碰（零 DB 红线被破坏）'); },
};

// ───────────────────────── 假 supabase（零网络） ─────────────────────────

function splitTopLevel(expr, sep) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of expr) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function evalOrAtom(atom, row) {
  const a = atom.trim();
  if (a.startsWith('and(') && a.endsWith(')')) {
    return splitTopLevel(a.slice(4, -1), ',').every((x) => evalOrAtom(x, row));
  }
  let m;
  if ((m = a.match(/^([A-Za-z_][A-Za-z0-9_]*)\.is\.null$/))) return row[m[1]] == null;
  if ((m = a.match(/^([A-Za-z_][A-Za-z0-9_]*)\.eq\.(.*)$/))) return String(row[m[1]]) === m[2];
  if ((m = a.match(/^([A-Za-z_][A-Za-z0-9_]*)\.in\.\((.*)\)$/))) {
    const list = m[2] ? m[2].split(',').map((s) => s.trim()) : [];
    return list.includes(String(row[m[1]]));
  }
  throw new Error(`fakeDb: unsupported or atom "${a}"`);
}

function evalOrExpr(expr, row) {
  return splitTopLevel(expr, ',').some((atom) => evalOrAtom(atom, row));
}

function cmpCol(a, b, col) {
  if (col === 'id') return Number(a) - Number(b);
  if (col === 'block_time') return new Date(a).getTime() - new Date(b).getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a); const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function makeFakeSupabase(spec = {}) {
  const tables = spec.tables || {};
  const errors = spec.errors || [];
  const queries = [];
  let qIndex = 0;
  let active = 0;
  let maxActive = 0;

  function tableSpec(table) {
    return tables[table] || {};
  }

  function genRows(table, q) {
    const ts = tableSpec(table);
    if (!ts.generate) return null;
    const g = ts.generate;
    if (g.kind === 'descStream') {
      const lt = q.ops.find((o) => o.m === 'lt' && o.col === 'id');
      const wantIdOnly = q.select === 'id';
      if (wantIdOnly) return g.count > 0 ? [{ id: g.startId }] : [];
      const limit = q.limit != null ? q.limit : 1000;
      const upper = lt ? Number(lt.val) : g.startId + 1;
      const pageSize = g.pageSize != null ? g.pageSize : limit;
      const out = [];
      for (let i = 0; i < g.count && out.length < pageSize; i++) {
        const id = g.startId - i * (g.idStep != null ? g.idStep : 1);
        if (id >= upper) continue;
        out.push({
          id,
          trade_type: 'buy',
          sender_address: '0xws',
          trader_address: '0xws',
          token_address: '0xtok',
          bnb_amount: 0.1,
          price_usd: 0.5,
          block_time: new Date(g.blockTimeStartMs - i * (g.blockTimeStepMs || 0)).toISOString(),
          block_number: 100 + i,
        });
      }
      return out;
    }
    return null;
  }

  function materialize(q) {
    const ts = tableSpec(q.table);
    const gen = genRows(q.table, q);
    const rows = gen !== null ? gen : (Array.isArray(ts.rows) ? ts.rows.slice() : []);
    let out = rows;
    for (const op of q.ops) {
      if (op.m === 'or') out = out.filter((r) => evalOrExpr(op.expr, r));
      else if (op.m === 'gt') out = out.filter((r) => cmpCol(r[op.col], op.val, op.col) > 0);
      else if (op.m === 'lt') out = out.filter((r) => cmpCol(r[op.col], op.val, op.col) < 0);
      else if (op.m === 'eq') out = out.filter((r) => String(r[op.col]) === String(op.val));
      else if (op.m === 'in') out = out.filter((r) => op.vals.map(String).includes(String(r[op.col])));
    }
    if (q.order) {
      const dir = q.order.ascending === false ? -1 : 1;
      out = out.slice().sort((a, b) => dir * cmpCol(a[q.order.col], b[q.order.col], q.order.col));
    }
    if (q.limit != null) out = out.slice(0, q.limit);
    return out;
  }

  function errorFor(table, idx, q) {
    for (const e of errors) {
      if (e.queryIndex !== undefined && e.queryIndex !== idx) continue;
      if (e.table && e.table !== table) continue;
      if (e.method && !q.ops.some((o) => o.m === e.method)) continue;
      return { message: e.message };
    }
    return null;
  }

  function summaryOf(q) {
    return {
      table: q.table,
      select: q.select || null,
      ops: q.ops.map((o) => {
        if (o.m === 'in') return { m: 'in', col: o.col, vals: o.vals };
        if (o.m === 'or') return { m: 'or', expr: o.expr };
        return { m: o.m, col: o.col, val: o.val };
      }),
      order: q.order || null,
      limit: q.limit != null ? q.limit : null,
    };
  }

  function from(table) {
    const q = { table, select: null, ops: [], order: null, limit: null };
    const builder = {
      select(cols) { q.select = cols; return builder; },
      order(col, opts) { q.order = { col, ascending: opts && opts.ascending !== undefined ? opts.ascending : true }; return builder; },
      limit(n) { q.limit = n; return builder; },
      lt(col, val) { q.ops.push({ m: 'lt', col, val }); return builder; },
      gt(col, val) { q.ops.push({ m: 'gt', col, val }); return builder; },
      eq(col, val) { q.ops.push({ m: 'eq', col, val }); return builder; },
      in(col, vals) { q.ops.push({ m: 'in', col, vals: Array.isArray(vals) ? vals.slice() : vals }); return builder; },
      or(expr) { q.ops.push({ m: 'or', expr }); return builder; },
      then(resolve, reject) { return run(q).then(resolve, reject); },
    };
    return builder;
  }

  async function run(q) {
    qIndex += 1;
    const myIdx = qIndex;
    active += 1;
    if (active > maxActive) maxActive = active;
    await new Promise((r) => setImmediate(r));
    active -= 1;
    const err = errorFor(q.table, myIdx, q);
    queries.push(summaryOf(q));
    if (err) return { data: null, error: Object.assign(new Error(err.message), { message: err.message }) };
    return { data: materialize(q), error: null };
  }

  return {
    from,
    get queries() { return queries; },
    get queryCount() { return qIndex; },
    get maxActive() { return maxActive; },
    stats(maxQueries) {
      const cap = maxQueries != null ? maxQueries : 8;
      return {
        queryCount: qIndex,
        maxActive,
        queries: queries.slice(0, cap),
        queriesTruncated: queries.length > cap,
      };
    },
  };
}

// ───────────────────────── 服务脚本执行 ─────────────────────────

function mkStateFromSpec(s) {
  const fa = {};
  if (s && Object.prototype.hasOwnProperty.call(s, '_walletNetTokens')) {
    fa._walletNetTokens = s._walletNetTokens;
  } else if (s && Object.prototype.hasOwnProperty.call(s, 'walletNetTokens')) {
    fa._walletNetTokens = s.walletNetTokens === null || s.walletNetTokens === undefined
      ? s.walletNetTokens
      : (s.walletNetTokens instanceof Map ? s.walletNetTokens : new Map(s.walletNetTokens));
  }
  if (s && Object.prototype.hasOwnProperty.call(s, '_walletRoutedBuyBnb')) {
    fa._walletRoutedBuyBnb = s._walletRoutedBuyBnb;
  } else if (s && Object.prototype.hasOwnProperty.call(s, 'walletRoutedBuyBnb')) {
    fa._walletRoutedBuyBnb = s.walletRoutedBuyBnb === null || s.walletRoutedBuyBnb === undefined
      ? s.walletRoutedBuyBnb
      : (s.walletRoutedBuyBnb instanceof Map ? s.walletRoutedBuyBnb : new Map(s.walletRoutedBuyBnb));
  }
  if (s && Object.prototype.hasOwnProperty.call(s, 'creatorAddress')) fa.creatorAddress = s.creatorAddress;
  if (s && Object.prototype.hasOwnProperty.call(s, 'totalSupply')) fa.totalSupply = s.totalSupply;
  if (s && Object.prototype.hasOwnProperty.call(s, 'totalBuyTokens')) fa.totalBuyTokens = s.totalBuyTokens;
  if (s && Object.prototype.hasOwnProperty.call(s, 'totalSellTokens')) fa.totalSellTokens = s.totalSellTokens;
  return fa;
}

async function runTpaServiceScript(input) {
  const TPA = mods().TPA;
  const clock = makeClock(input.clock);
  return withClock(clock, async () => {
    const logger = mkCaptureLogger();
    const deps = Object.assign({}, input.deps || {}, { logger });
    const svc = new TPA.TpaGateService(input.config || {}, deps);
    let activeClient = THROWING_CLIENT;
    svc._getClient = () => activeClient;
    const stepOut = [];
    const runDbStep = async (step, fn) => {
      const fake = makeFakeSupabase(step.db || {});
      activeClient = fake;
      let value;
      try {
        value = await fn(fake);
      } finally {
        activeClient = THROWING_CLIENT;
      }
      return { value, db: fake.stats(step.maxQueries) };
    };
    for (const step of input.steps || []) {
      let res;
      switch (step.op) {
        case 'setNow': clock.setNow(step.value); res = { now: clock.now() }; break;
        case 'setWalletTicksIndex': res = svc.setWalletTicksIndex(step.ticks); break;
        case 'initWalletTicksBuffer': res = svc.initWalletTicksBuffer(); break;
        case 'ingestWalletTick': res = svc.ingestWalletTick(step.tick); break;
        case 'trimWalletTicksBuffer':
          res = Object.prototype.hasOwnProperty.call(step, 'nowMs')
            ? svc.trimWalletTicksBuffer(step.nowMs)
            : svc.trimWalletTicksBuffer();
          break;
        case 'evaluate': {
          const faState = mkStateFromSpec(step.faState || {});
          const args = { tokenAddress: step.tokenAddress, faState };
          if (Object.prototype.hasOwnProperty.call(step, 'asOfMs')) args.asOfMs = step.asOfMs;
          res = await svc.evaluate(args);
          break;
        }
        case 'destroy': res = svc.destroy(); break;
        case 'setLiveStart': svc._liveTicksBufferStartMs = step.ms; res = svc._liveTicksBufferStartMs; break;
        case 'presetCache': {
          if (Array.isArray(step.walletProfiles)) {
            for (const [addr, entry] of step.walletProfiles) svc._walletProfileCache.set(addr, entry);
          }
          if (Array.isArray(step.tokenProfiles)) {
            for (const [tok, val] of step.tokenProfiles) svc._tokenProfileCache.set(tok, val);
          }
          res = { walletCache: svc._walletProfileCache.size, tokenCache: svc._tokenProfileCache.size };
          break;
        }
        case 'fillWalletCache': {
          const n = step.count;
          const profile = step.profile || {};
          for (let i = 0; i < n; i++) {
            svc._walletProfileCache.set(`0xfill${i}`, { ts: step.ts != null ? step.ts : 0, profile });
          }
          res = { size: svc._walletProfileCache.size };
          break;
        }
        case 'call': {
          const fn = svc[step.method];
          if (typeof fn !== 'function') throw new Error(`harness: 未知 service 方法 ${step.method}`);
          const args = Array.isArray(step.args) ? step.args : [];
          res = await fn.apply(svc, args);
          break;
        }
        case 'preloadRecentWalletTicks':
          res = await runDbStep(step, () => svc.preloadRecentWalletTicks(activeClient));
          break;
        case 'preloadTokenProfiles':
          res = await runDbStep(step, () => svc.preloadTokenProfiles(step.tokenAddrs, activeClient));
          break;
        case 'prewarmTokenProfiles':
          res = await runDbStep(step, () => svc.prewarmTokenProfiles(activeClient));
          break;
        case '_fetchWalletTicks':
          res = await runDbStep(step, () => svc._fetchWalletTicks(activeClient, step.address, step.sinceIso, step.asOfIso));
          break;
        case '_fetchWalletTicksBatch':
          res = await runDbStep(step, () => svc._fetchWalletTicksBatch(activeClient, step.addresses, step.sinceIso, step.asOfIso));
          break;
        case '_queryTokenProfileChunk':
          res = await runDbStep(step, () => svc._queryTokenProfileChunk(step.batch, activeClient));
          break;
        case '_fetchTokenProfiles':
          res = await runDbStep(step, () => svc._fetchTokenProfiles(step.tokenAddrs, activeClient));
          break;
        case 'state': {
          const out = {};
          for (const k of step.keys || []) out[k] = svc[k];
          res = out;
          break;
        }
        case 'stateSummary': {
          const walletMap = svc._walletTicksPreloaded;
          const tokenMap = svc._tokenTicksPreloaded;
          const mapArrSummary = (m) => {
            if (!m) return null;
            const entries = [];
            for (const [k, arr] of m) {
              entries.push({
                key: k, n: arr.length,
                firstId: arr.length ? (arr[0] && arr[0].id !== undefined ? arr[0].id : null) : null,
                lastId: arr.length ? (arr[arr.length - 1] && arr[arr.length - 1].id !== undefined ? arr[arr.length - 1].id : null) : null,
                firstTime: arr.length && arr[0] ? (arr[0].block_time !== undefined ? arr[0].block_time : null) : null,
                lastTime: arr.length ? (arr[arr.length - 1] && arr[arr.length - 1].block_time !== undefined ? arr[arr.length - 1].block_time : null) : null,
              });
            }
            entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
            return { size: m.size, entries };
          };
          const tokKeys = svc._tokenProfileCache ? [...svc._tokenProfileCache.keys()].sort() : [];
          const tokNullCount = tokKeys.filter((k) => svc._tokenProfileCache.get(k) === null).length;
          const tokCats = {};
          for (const k of tokKeys) {
            const v = svc._tokenProfileCache.get(k);
            const c = v && v.category != null ? v.category : '__null__';
            tokCats[c] = (tokCats[c] || 0) + 1;
          }
          const wKeys = svc._walletProfileCache ? [...svc._walletProfileCache.keys()].sort() : [];
          res = {
            liveTicksBufferStartMs: svc._liveTicksBufferStartMs,
            fetchTicksPreBufferN: svc._fetchTicksPreBufferN,
            liveTicksTrimmedRows: svc._liveTicksTrimmedRows,
            walletTicks: mapArrSummary(walletMap),
            tokenTicks: mapArrSummary(tokenMap),
            walletProfileCache: { size: wKeys.length, keys: wKeys.length <= 20 ? wKeys : [...wKeys.slice(0, 5), '...', ...wKeys.slice(-5)] },
            tokenProfileCache: {
              size: tokKeys.length,
              keys: tokKeys.length <= 300 ? tokKeys : [...tokKeys.slice(0, 5), '...', ...tokKeys.slice(-5)],
              nullCount: tokNullCount,
              categories: tokCats,
            },
          };
          break;
        }
        default:
          throw new Error(`harness: 未知 service step ${step.op}`);
      }
      stepOut.push(res);
    }
    return {
      steps: stepOut,
      logs: logger.logs.map((l) => `${l.level}:${l.msg}`),
    };
  });
}

// ───────────────────────── O-2 builder 桩（仅 align 逻辑） ─────────────────────────

function loadFreshTpaGate(overrides = {}) {
  const tpaPath = require.resolve(path.join(ROOT, 'src/market-analysis/tpa-gate.js'));
  const wpbPath = require.resolve(path.join(ROOT, 'src/services/wallet-profile-builder.js'));
  const savedTpa = require.cache[tpaPath];
  const savedWpb = require.cache[wpbPath];
  if (overrides.builder) {
    require.cache[wpbPath] = {
      id: wpbPath, filename: wpbPath, loaded: true, children: [], paths: [],
      exports: { buildProfileFromTicks: overrides.builder },
    };
  }
  delete require.cache[tpaPath];
  try {
    return require(tpaPath);
  } finally {
    if (savedTpa) require.cache[tpaPath] = savedTpa; else delete require.cache[tpaPath];
    if (savedWpb) require.cache[wpbPath] = savedWpb; else delete require.cache[wpbPath];
  }
}

async function runAlignStub(input) {
  const calls = [];
  const stubBuilder = (ticks, tokenProfiles, opts) => {
    calls.push({
      ticks: ticks,
      tokenProfiles: tokenProfiles instanceof Map ? tokenProfiles : null,
      opts: opts,
    });
    return {
      rawTotal: 1, tokenCount: 1, tickCount: Array.isArray(ticks) ? ticks.length : 0,
      totalBnb: 0, buyCount: 0, sellCount: 0, badAction: false,
      badBuyCount: 0, badSellCount: 0, badCount14d: 0,
      marker: 'builder-stub',
    };
  };
  const TPA2 = loadFreshTpaGate({ builder: stubBuilder });
  const svc = new TPA2.TpaGateService(input.config || {}, { alignClassifiedAsOf: !!input.align });
  svc._getClient = () => THROWING_CLIENT;
  for (const [tok, val] of (input.tokenProfileCache || [])) svc._tokenProfileCache.set(tok, val);
  const result = await svc._buildProfileFromTicks(input.ticks || [], THROWING_CLIENT, input.asOfMs, { cachedOnly: true });
  return { result, calls };
}

async function runCacheEviction(input) {
  const stubBuilder = () => ({
    rawTotal: 1, tokenCount: 1, tickCount: 0, totalBnb: 0, buyCount: 0, sellCount: 0,
    badAction: false, badBuyCount: 0, badSellCount: 0, badCount14d: 0,
  });
  const TPA2 = loadFreshTpaGate({ builder: stubBuilder });
  const svc = new TPA2.TpaGateService(input.config || {}, {});
  svc._getClient = () => THROWING_CLIENT;
  svc._walletTicksPreloaded = new Map();
  svc._tokenTicksPreloaded = new Map();
  const n = input.prefill != null ? input.prefill : 200001;
  const profile = { rawTotal: 1, tokenCount: 1 };
  for (let i = 0; i < n; i++) svc._walletProfileCache.set(`0xprefill${i}`, { ts: 0, profile });
  const before = svc._walletProfileCache.size;
  // 一个未命中 holder → 走 builder 桩路径（内存索引空 Map=零 DB）→ 尾部 size>200000 clear()
  const res = await svc._computeWalletProfilesBatch([{ address: '0xnewholder', net: 100 }], input.asOfMs != null ? input.asOfMs : FROZEN_NOW_MS);
  const afterSize = svc._walletProfileCache.size;
  const afterKeys = [...svc._walletProfileCache.keys()];
  return {
    before,
    afterSize,
    hasNewHolder: afterKeys.includes('0xnewholder'),
    hasFirstPrefill: afterKeys.includes('0xprefill0'),
    sampleKeys: afterKeys.length <= 10 ? afterKeys : [...afterKeys.slice(0, 3), '...', ...afterKeys.slice(-3)],
    result: res,
  };
}

// ───────────────────────── 引擎包装层（M5 契约面） ─────────────────────────

function runEngineInit(input) {
  const { ATE } = mods();
  const logs = [];
  const fake = Object.create(ATE.prototype);
  fake._factorSellFilterCfg = 'SENTINEL';
  fake._experimentId = input.experimentId || 'exp-test';
  fake._sellPointTypePolicyById = Object.prototype.hasOwnProperty.call(input, 'policyById') ? input.policyById : null;
  fake.logger = {
    info: (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
    warn: (...a) => logs.push('WARN ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
    error: (...a) => logs.push('ERROR ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
  };
  const rawCfg = Object.prototype.hasOwnProperty.call(input, 'rawCfg') ? input.rawCfg : undefined;
  ATE.prototype._initFactorSellFilter.call(fake, rawCfg);
  const infoMsgs = logs.filter((l) => !l.startsWith('WARN ') && !l.startsWith('ERROR '));
  return {
    cfg: fake._factorSellFilterCfg,
    logCount: logs.length,
    logSummary: {
      hasSPT8: infoMsgs.some((m) => m.includes('卖出点位类型 SPT8')),
      hasSG8: infoMsgs.some((m) => m.includes('过滤门层 SG8')),
      hasFactorGateEnabled: infoMsgs.some((m) => m.includes('因子卖出过滤门启用')),
      firstMsgLength: infoMsgs.length ? infoMsgs[0].length : 0,
    },
  };
}

function mkEngineFake(input) {
  const { ATE } = mods();
  const logs = [];
  const persisted = [];
  const fake = Object.create(ATE.prototype);
  fake._experimentId = input.experimentId || 'exp-test';
  fake._factorSellFilterCfg = Object.prototype.hasOwnProperty.call(input, 'config') ? input.config : null;
  fake._sellPointTypeActiveById = Object.prototype.hasOwnProperty.call(input, 'activeById') ? input.activeById : undefined;
  fake._sellPointTypePolicyById = Object.prototype.hasOwnProperty.call(input, 'policyById') ? input.policyById : undefined;
  if (input.logSeen) fake._factorSellFilterLogSeen = new Map(Object.entries(input.logSeen));
  const logger = {
    info: (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
    warn: (...a) => logs.push('WARN ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
    error: (...a) => logs.push('ERROR ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
  };
  fake.logger = logger;
  fake._persistFactorSellFilterSignal = async (token, strategy, factors, res, nowTs) => {
    persisted.push({
      token: token && token.token,
      leg: strategy && strategy.id,
      rule: res && res.rule,
      nowTs,
      hasGateLayer: !!(res && res.gateLayer),
      hasPointType: !!(res && res.pointType),
      infoKeyCount: res && res.info ? Object.keys(res.info).length : null,
    });
  };
  return { fake, logs, persisted };
}

function runEngineEvaluateScript(input) {
  const { fake, logs, persisted } = mkEngineFake(input);
  const out = [];
  for (const c of input.calls || []) {
    let res;
    let thrown = null;
    const callToken = Object.prototype.hasOwnProperty.call(c, 'token') ? c.token : input.token;
    try {
      res = fake._factorSellFilterEvaluate(callToken, c.strategy, c.factors, c.nowTs);
    } catch (e) { thrown = e; }
    if (thrown) {
      out.push({ threw: { name: thrown.name || 'Error', message: String(thrown.message) } });
      continue;
    }
    const summary = {
      keys: Object.keys(res).sort(),
      blocked: res.blocked,
      rule: res.rule,
      info: res.info === null ? null : { isObject: true, keyCount: Object.keys(res.info).length },
      pointTypeType: res.pointType ? res.pointType.type : null,
      gateLayer: res.gateLayer ? {
        v: res.gateLayer.v,
        pass: res.gateLayer.pass,
        primary: res.gateLayer.primary,
        summary: res.gateLayer.summary,
        sellPointTypeType: res.gateLayer.sellPointType ? res.gateLayer.sellPointType.type : null,
        rowIds: res.gateLayer.rows.map((r) => r.id),
        rowBlocked: res.gateLayer.rows.filter((r) => r.blocked).map((r) => r.id),
      } : null,
    };
    if (c.includeResult) summary.result = res;
    out.push(summary);
  }
  const seen = fake._factorSellFilterLogSeen
    ? [...fake._factorSellFilterLogSeen.entries()] : null;
  return {
    calls: out,
    logCount: logs.length,
    logs,
    persistedCount: persisted.length,
    persisted,
    logSeen: seen,
  };
}

async function runPersistSignal(input) {
  const { ATE, TS } = mods();
  const savePath = require.resolve(path.join(ROOT, 'src/trading-engine/entities/TradeSignal.js'));
  const origSave = TS.TradeSignal.prototype.save;
  let captured = null;
  TS.TradeSignal.prototype.save = async function patchedSave() { captured = this; };
  const logger = mkCaptureLogger();
  const fake = Object.create(ATE.prototype);
  fake._experimentId = input.experimentId || 'exp-persist';
  fake.logger = logger;
  const clock = makeClock(input.clock || { mode: 'fixed', value: FROZEN_NOW_MS });
  try {
    await withClock(clock, async () => {
      await ATE.prototype._persistFactorSellFilterSignal.call(
        fake, input.token, input.strategy, input.factors, input.res, input.nowTs,
      );
    });
  } finally {
    TS.TradeSignal.prototype.save = origSave;
    void savePath;
  }
  if (!captured) throw new Error('harness: persistSignal 未捕获 TradeSignal');
  return {
    experimentId: captured.experimentId,
    tokenAddress: captured.tokenAddress,
    tokenSymbol: captured.tokenSymbol,
    chain: captured.chain,
    signalType: captured.signalType,
    action: captured.action,
    confidence: captured.confidence,
    reason: captured.reason,
    metadata: captured.metadata,
    metadataKeys: Object.keys(captured.metadata),
    executed: captured.executed,
    createdAtIso: captured.createdAt.toISOString(),
  };
}

// ───────────────────────── 卖出门层 legacy 对拍 / fuzz ─────────────────────────

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PARITY_POOLS = {
  profitPercent: [undefined, -30, -0.01, 0, 0.01, 20, 49.9, 50, 50.01, 92.8],
  currentVsLaunchPct: [undefined, 5, 9.9, 10, 15, 40, 40.1, 71],
  peakProfitPct: [undefined, 20, 79, 80, 118],
  chg5Pct: [undefined, -0.5, 0, 0.5, 3],
  chg30Pct: [undefined, -1, 0, 1],
  sinceLastFamousBigBuySec: [undefined, 1, 180, 180.1],
  recentFamousSellBnb: [undefined, 0, 0.39, 0.4],
  famousCopyWalletCircPct: [undefined, 0, 2.5],
  sinceLastFamousAnyBuySec: [undefined, 10, 180, 200],
  sinceEntryFamousNearLaunchBuyBnb: [undefined, 0.1, 0.25],
  sinceLastSmartBigBuySec: [undefined, 2, 200],
  recentSmartSellBnb: [undefined, 0, 0.4],
  smartCopyWalletCircPct: [undefined, 0, 1.2],
  sinceLastSmartAnyBuySec: [undefined, 5, 190],
  machineNetBuy180: [undefined, 0, 0.2, 1],
  boughtByPointType: [undefined, 'market_maker_rhythm_pit', 'steady_trend_climb'],
  blockGapLe1Pct64: [undefined, 60, 74.99, 75, 84],
  idleSecSinceLastSubstantialTick: [undefined, 30, 54.99, 55, 60, 119.99, 120],
  fallLegSecAfterEntry: [undefined, 4.99, 5, 9, 14.99, 15, 29.99, 30, 45],
  fallLegDepthPctAfterEntry: [undefined, 9.99, 10, 11, 12, 14.99, 15, 19.99, 20, 25, 29.99, 30, 35],
  entryActTotalBnb30s: [undefined, 0, 0.3, 0.4899, 0.49, 1],
  entryWeakZhuangShape: [undefined, 0, 1],
  drawdownFromHighestSinceLastBuy: [undefined, 0, -2.99, -3, -5, -20],
  actBuyBnb: [undefined, 0, 0.1, 0.5],
  actSellBnb: [undefined, 0, 0.1, 0.5],
};
const PARITY_POOL_KEYS = Object.keys(PARITY_POOLS);

function parityRandomFrame(rnd) {
  const f = {};
  for (const k of PARITY_POOL_KEYS) {
    const pool = PARITY_POOLS[k];
    const v = pool[Math.floor(rnd() * pool.length)];
    if (v !== undefined) f[k] = v;
  }
  return f;
}

const STALL_TXT = 'idleSecSinceLastSubstantialTick >= 55 AND (currentVsLaunchPct > 10 OR currentVsLaunchPct IS NULL)';
const FALL_TXT = "boughtByPointType == 'steady_trend_climb' AND fallLegSec >= 15 AND fallLegDepthPct >= 12";

function parityConfigs() {
  const L = mods().Legacy;
  const norm = (raw) => {
    const r = L.normalizeFactorSellFilterConfig(raw);
    if (r.error) throw new Error(r.error);
    return r.normalized;
  };
  return {
    null: null,
    undefined: undefined,
    empty: {},
    famousDefault: { famousHold: { ...L.FACTOR_SELL_FILTER_DEFAULTS } },
    defOn: norm({ enabled: true }),
    minPp100: norm({ enabled: true, famousHold: { minProfitPct: 100 } }),
    almost0: norm({ enabled: true, famousHold: { almostLaunchPct: 0 } }),
    almost40: norm({ enabled: true, famousHold: { almostLaunchPct: 40 } }),
    release0: norm({ enabled: true, famousHold: { releaseNoBuySec: 0 } }),
    cheap0: norm({ enabled: true, famousHold: { cheapExitBuyBnb: 0 } }),
    wide: norm({ enabled: true, famousHold: { maxSinceBuySec: 300, sellReleaseBnb: 0.2 } }),
    smartOff: norm({ enabled: true, smartHold: { enabled: false } }),
    machineOff: norm({ enabled: true, machineHold: { enabled: false } }),
    recoveryOff: norm({ enabled: true, recoveryHold: { enabled: false } }),
    allOff: norm({ enabled: true, smartHold: { enabled: false }, machineHold: { enabled: false }, recoveryHold: { enabled: false } }),
    custom: norm({ enabled: true, recoveryHold: { minPeakProfitPct: 20, maxLaunchPct: 60, minChg5Pct: -1 }, machineHold: { minNetBuyBnb: 0.05, maxChg30Pct: 0.5 }, smartHold: { maxSinceBuySec: 60, sellReleaseBnb: 0.2, releaseNoBuySec: 60 } }),
    disabled: norm({ enabled: false }),
  };
}

function parityLegs() {
  return {
    null: null,
    undefined: undefined,
    p7: { id: 'p7', condition: 'profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0' },
    astPlain: { id: 'ast-plain', condition: { type: 'and' }, conditionText: 'peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -25' },
    stallStr: { id: 'stall-str', condition: STALL_TXT },
    stallAst: { id: 'stall-ast', condition: {}, conditionText: STALL_TXT },
    fallStr: { id: 'fall-str', condition: FALL_TXT },
    fallAst: { id: 'fall-ast', condition: {}, conditionText: FALL_TXT },
    stop: { id: 'stop', condition: 'profitPercent <= -30' },
    wzStr: { id: 'wz-str', condition: 'entryWeakZhuangShape == 1 AND realHoldDuration >= 60' },
    wzAst: { id: 'wz-ast', condition: {}, conditionText: 'entryWeakZhuangShape == 1 AND profitPercent >= 50' },
  };
}

function legacyPolicy(cfg, factors) {
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const fh = cfg && cfg.famousHold;
  if (!fh) return null;
  const pp = factors && factors.profitPercent;
  const cur = factors && factors.currentVsLaunchPct;
  const governed = (isNum(pp) && pp >= fh.minProfitPct) || (isNum(cur) && cur >= fh.almostLaunchPct);
  return governed
    ? { stallQuietHold: 'skip', activityHold: 'skip' }
    : { famousHold: 'skip', smartHold: 'skip', machineHold: 'skip', stallQuietHold: 'skip', activityHold: 'skip' };
}

function paritySame(Legacy, SGL, cfg, factors, leg) {
  const l = Legacy.judgeFactorSellFilter(cfg, factors, leg);
  const n = SGL.decideSellGateLayer({ cfg, factors, leg, policy: legacyPolicy(cfg, factors) });
  const invariant = n.pass === !n.rows.some((r) => r.blocked);
  const same = l.blocked !== n.pass && l.rule === n.rule && invariant
    && (!l.blocked || n.rows.some((r) => r.blocked && r.id === l.rule));
  return { same, l, n };
}

function computeLegacyParity(input) {
  const { Legacy, SGL } = mods();
  const cfgs = parityConfigs();
  const legs = parityLegs();
  if (input.mode === 'frames') {
    const results = [];
    const parts = [];
    for (const fr of input.frames) {
      const cfg = Object.prototype.hasOwnProperty.call(cfgs, fr.cfg) ? cfgs[fr.cfg] : fr.cfg;
      const leg = typeof fr.leg === 'string'
        ? (Object.prototype.hasOwnProperty.call(legs, fr.leg) ? legs[fr.leg] : fr.leg)
        : fr.leg;
      const factors = fr.factors || {};
      const r = paritySame(Legacy, SGL, cfg, factors, leg);
      const item = {
        legacyBlocked: r.l.blocked,
        legacyRule: r.l.rule,
        pass: r.n.pass,
        rule: r.n.rule,
        invariant: r.n.pass === !r.n.rows.some((row) => row.blocked),
        same: r.same,
      };
      results.push(item);
      parts.push(JSON.stringify(item));
    }
    return { mode: 'frames', frames: results.length, results, digest: sha256Hex(parts.join('\n')) };
  }
  if (input.mode === 'grid') {
    const pps = [-30, 0, 20, 49.9, 50, 92.8];
    const curs = [undefined, 5, 9.9, 10, 40, 40.1, 71];
    const since = [undefined, 1, 180, 180.1];
    const sells = [undefined, 0, 0.39, 0.4];
    const circs = [undefined, 0, 2.5];
    const anys = [undefined, 10, 180, 200];
    const peaks = [undefined, 20, 79, 80, 118];
    const chg5s = [undefined, -0.5, 0, 0.5, 3];
    const cfg = cfgs.customEnabledInFixture = (() => {
      const L = mods().Legacy;
      return L.normalizeFactorSellFilterConfig({ enabled: true, machineHold: { enabled: true } }).normalized;
    })();
    let frames = 0; let mismatches = 0; let blocked = 0;
    const rulesSeen = new Set();
    const parts = [];
    for (const pp of pps) for (const cur of curs) for (const s of since) for (const sel of sells)
      for (const circ of circs) for (const any of anys) for (const peak of peaks) for (const c5 of chg5s) {
        const f = { profitPercent: pp };
        if (cur !== undefined) f.currentVsLaunchPct = cur;
        if (s !== undefined) f.sinceLastFamousBigBuySec = s;
        if (sel !== undefined) f.recentFamousSellBnb = sel;
        if (circ !== undefined) f.famousCopyWalletCircPct = circ;
        if (any !== undefined) f.sinceLastFamousAnyBuySec = any;
        if (peak !== undefined) f.peakProfitPct = peak;
        if (c5 !== undefined) f.chg5Pct = c5;
        const r = paritySame(Legacy, SGL, cfg, f, null);
        frames++;
        if (!r.same) mismatches++;
        if (r.l.blocked) { blocked++; rulesSeen.add(r.l.rule); }
        parts.push(`${r.l.blocked ? 1 : 0}:${r.l.rule || ''}:${r.n.pass ? 1 : 0}:${r.n.rule || ''}`);
      }
    return {
      mode: 'grid', frames, mismatches, blockedCount: blocked,
      rulesSeen: [...rulesSeen].sort(), digest: sha256Hex(parts.join('\n')),
      config: 'enabled+explicit machineHold enabled (normalized)',
    };
  }
  if (input.mode === 'fuzz') {
    const seed = input.seed != null ? input.seed : 20261129;
    const n = input.n != null ? input.n : 400000;
    const rnd = mulberry32(seed);
    const cfgsList = Object.values(cfgs);
    const legsList = Object.values(legs);
    let mismatches = 0; let blocked = 0; const rulesSeen = new Set();
    const parts = [];
    for (let i = 0; i < n; i++) {
      const cfg = cfgsList[Math.floor(rnd() * cfgsList.length)];
      const leg = legsList[Math.floor(rnd() * legsList.length)];
      const f = parityRandomFrame(rnd);
      const r = paritySame(Legacy, SGL, cfg, f, leg);
      if (!r.same) mismatches++;
      if (r.l.blocked) { blocked++; rulesSeen.add(r.l.rule); }
      parts.push(`${r.l.blocked ? 1 : 0}:${r.l.rule || ''}:${r.n.pass ? 1 : 0}:${r.n.rule || ''}`);
    }
    return {
      mode: 'fuzz', seed, n, mismatches, blockedCount: blocked,
      rulesSeen: [...rulesSeen].sort(), digest: sha256Hex(parts.join('\n')),
      prng: 'mulberry32', pools: 'PARITY_POOLS', configVariants: cfgsList.length, legVariants: legsList.length,
    };
  }
  throw new Error(`harness: 未知 legacyParity mode ${input.mode}`);
}

function computeDecideInvariants(input) {
  const { SGL, SPTR } = mods();
  const seed = input.seed != null ? input.seed : 1129;
  const n = input.n != null ? input.n : 30000;
  const rnd = mulberry32(seed);
  const DIMS = ['famousHold', 'smartHold', 'machineHold', 'recoveryHold'];
  const CAPS = [undefined, 5, 7, 8.1, 10, 13.39, 13.4, 27];
  const ACT30 = [undefined, 0, 0.4899, 0.49, 1, 3];
  const PPS = [-9.99, -5, -1, -10, -10.01, -15];
  const DETECTION_LEGS = [
    { id: 'wz-det', sellKind: 'detection', passGate: 'weak_zhuang', condition: 'realHoldDuration >= 60' },
    { id: 'wz-det-other', sellKind: 'detection', passGate: 'other_form', condition: 'realHoldDuration >= 60' },
  ];
  const LEGS = [
    null,
    { id: 'p7', condition: 'profitPercent > 100' },
    { id: 'stall', condition: STALL_TXT },
    { id: 'fall', condition: FALL_TXT },
    { id: 'spike', conditionText: 'chg5Pct >= 30 AND profitPercent >= 20' },
    { id: 'spike-down', conditionText: 'profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0' },
  ];
  const SQ = [{ mode: 'filter' }, { mode: 'extend', extendIdleSec: 120 }, { mode: 'extend', extendIdleSec: 90 }, { lowActBnb30s: 1, maxDrawdownPct: 5 }];
  const AH = [{ minActBnb30s: 0.49, maxLossPct: 10 }, { minActBnb30s: 0.99, maxLossPct: 5 }, { maxLossPct: 20 }, { minActBnb30s: 0.3 }];
  const CFG = (() => {
    const L = mods().Legacy;
    return L.normalizeFactorSellFilterConfig({ enabled: true, machineHold: { enabled: true } }).normalized;
  })();
  let invFail = 0; let checkedBlocked = 0; let hitDrift = 0;
  const parts = [];
  for (let i = 0; i < n; i++) {
    let leg = rnd() < 0.2 ? DETECTION_LEGS[Math.floor(rnd() * DETECTION_LEGS.length)] : LEGS[Math.floor(rnd() * LEGS.length)];
    const f = parityRandomFrame(rnd);
    if (rnd() < 0.2) leg = rnd() < 0.7 ? { id: 'spike', conditionText: 'chg5Pct >= 30 AND profitPercent >= 20' } : { id: 'spk-down', conditionText: 'profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0' };
    const wzv = [undefined, 0, 1][Math.floor(rnd() * 3)];
    if (wzv !== undefined) f.entryWeakZhuangShape = wzv;
    const cap = CAPS[Math.floor(rnd() * CAPS.length)];
    if (cap !== undefined) f.marketCap = cap;
    const a30 = ACT30[Math.floor(rnd() * ACT30.length)];
    if (a30 !== undefined) f.actTotalBnb30s = a30;
    if (rnd() < 0.3) f.profitPercent = PPS[Math.floor(rnd() * PPS.length)];
    const mkPolicy = () => {
      const p = {};
      for (const d of DIMS) if (rnd() < 0.4) p[d] = 'skip';
      if (rnd() < 0.4) p.stallQuietHold = 'skip';
      else if (rnd() < 0.5) p.stallQuietHold = SQ[Math.floor(rnd() * SQ.length)];
      if (rnd() < 0.4) p.activityHold = 'skip';
      else if (rnd() < 0.6) p.activityHold = AH[Math.floor(rnd() * AH.length)];
      if (rnd() < 0.5) p.spikeExempt = rnd() < 0.6 ? 'active' : 'skip';
      return p;
    };
    const p1 = mkPolicy(); const p2 = mkPolicy();
    const d1 = SGL.decideSellGateLayer({ cfg: CFG, factors: f, leg, policy: p1 });
    const d2 = SGL.decideSellGateLayer({ cfg: CFG, factors: f, leg, policy: p2 });
    const rows = d1.rows;
    const good = d1.pass === !rows.some((r) => r.blocked)
      && rows.length === 7
      && rows.every((r, k) => r.id === SGL.SELL_GATE_CHAIN[k]
        && (r.kind === 'pass' ? (r.blocked === (r.activated && !r.hit)) : (r.blocked === (r.hit && r.activated)))
        && (!r.exempt || r.hit === false))
      && (d1.rule === (rows.find((r) => r.blocked) || { id: null }).id)
      && d1.summary.total === 7
      && d1.summary.blocked === rows.filter((r) => r.blocked).length
      && d1.summary.activated === rows.filter((r) => r.activated).length
      && d1.summary.hit === rows.filter((r) => r.hit).length
      && d1.summary.exempt === rows.filter((r) => r.exempt).length
      && rows.every((r, k) => r.hit === d2.rows[k].hit
        || (k === 5 && JSON.stringify(p1.stallQuietHold) !== JSON.stringify(p2.stallQuietHold))
        || (k === 6 && JSON.stringify(p1.activityHold) !== JSON.stringify(p2.activityHold))
        || (k >= 1 && k <= 3 && p1.spikeExempt !== p2.spikeExempt));
    if (!good) invFail++;
    if (rows.some((r) => r.blocked)) checkedBlocked++;
    if (i % 97 === 0) {
      const j = SGL.judgeSellGateLayer(CFG, f, leg);
      const pt = SPTR.classifySellPointType(f);
      const dd = SGL.decideSellGateLayer({ cfg: CFG, factors: f, leg, policy: pt ? pt.policy : null });
      if (j.gateLayer && j.gateLayer.rows.some((r, k) => r.hit !== dd.rows[k].hit)) hitDrift++;
    }
    parts.push(`${rows.map((r) => (r.blocked ? 1 : 0)).join('')}|${d1.rule || ''}`);
  }
  return {
    seed, n, invariantFailures: invFail, checkedBlocked, hitDrift,
    digest: sha256Hex(parts.join('\n')),
  };
}

// ───────────────────────── op 分派 ─────────────────────────

async function executeOp(op, input) {
  const I = input === undefined ? {} : input;
  switch (op) {
    // ── constants ──
    case 'conviction.constants': {
      const { C } = mods();
      return {
        TPA_CONVICTION_VERSION: C.TPA_CONVICTION_VERSION,
        TPA_CONVICTION_MODEL: C.TPA_CONVICTION_MODEL,
        DEFAULT_CONVICTION_LINES: C.DEFAULT_CONVICTION_LINES,
        DEFAULT_CONVICTION_CONFIG: C.DEFAULT_CONVICTION_CONFIG,
        DEFAULT_WALLET_HISTORY_CONFIG: C.DEFAULT_WALLET_HISTORY_CONFIG,
      };
    }
    case 'conviction.resolveConfig': {
      const cfg = Object.prototype.hasOwnProperty.call(I, 'cfg') ? I.cfg : undefined;
      return mods().C.resolveConvictionConfig(cfg);
    }
    case 'conviction.compute': {
      const { C } = mods();
      const p = {};
      if (Object.prototype.hasOwnProperty.call(I, 'tokenTicks')) p.tokenTicks = I.tokenTicks;
      if (Object.prototype.hasOwnProperty.call(I, 'netTokens')) p.netTokens = I.netTokens;
      if (Object.prototype.hasOwnProperty.call(I, 'asOfMs')) p.asOfMs = I.asOfMs;
      if (Object.prototype.hasOwnProperty.call(I, 'config')) p.config = I.config;
      return C.computeConviction(p);
    }
    case 'conviction.walletHistory': {
      const { C } = mods();
      const tokens = I.tokens || {};
      const cats = I.categories || {};
      const throwTokens = new Set(I.throwTokens || []);
      const throwCats = new Set(I.throwCategories || []);
      let getTokenTicks;
      if (I.getTokenTicksMode === 'missing') getTokenTicks = undefined;
      else if (I.getTokenTicksMode === 'nonfunction') getTokenTicks = 123;
      else {
        getTokenTicks = (tok) => {
          if (throwTokens.has(tok)) throw new Error(`tokenTicks boom ${tok}`);
          return Object.prototype.hasOwnProperty.call(tokens, tok) ? tokens[tok] : undefined;
        };
      }
      let getTokenCategory;
      if (I.getTokenCategoryMode === 'missing') getTokenCategory = undefined;
      else if (I.getTokenCategoryMode === 'nonfunction') getTokenCategory = 123;
      else {
        getTokenCategory = (tok) => {
          if (throwCats.has(tok)) throw new Error(`category boom ${tok}`);
          return Object.prototype.hasOwnProperty.call(cats, tok) ? cats[tok] : null;
        };
      }
      const p = { walletTicks: I.walletTicks, getTokenTicks, getTokenCategory, asOfMs: I.asOfMs, currentTokenAddress: I.currentTokenAddress };
      if (Object.prototype.hasOwnProperty.call(I, 'config')) p.config = I.config;
      return C.computeWalletHistoryQuality(p);
    }
    case 'conviction.aggregateHistory':
      return mods().C.aggregateWalletHistoryQuality(I.items);
    case 'conviction.gate': {
      const { C } = mods();
      return C.evaluateConvictionGate(I.conviction, Object.prototype.hasOwnProperty.call(I, 'lines') ? I.lines : undefined);
    }

    // ── tpaGate pure ──
    case 'tpaGate.constants': {
      const { TPA } = mods();
      return { DEFAULT_LINES: TPA.DEFAULT_LINES, DEFAULT_CONFIG: TPA.DEFAULT_CONFIG, TPA_CONVICTION_MODEL: TPA.TPA_CONVICTION_MODEL };
    }
    case 'tpaGate.resolveLines': {
      const cfg = Object.prototype.hasOwnProperty.call(I, 'cfg') ? I.cfg : undefined;
      return mods().TPA.resolveTpaLines(cfg);
    }
    case 'tpaGate.evaluate': {
      const inp = Object.prototype.hasOwnProperty.call(I, 'input') ? I.input : undefined;
      return mods().TPA.evaluateTpaGate(inp);
    }
    case 'tpaGate.buildRow':
      return mods().TPA.buildTpaGateRow(I.activation, Object.prototype.hasOwnProperty.call(I, 'tpa') ? I.tpa : undefined);
    case 'tpaGate.factorsSnapshot':
      return mods().TPA.buildTpaFactorsSnapshot(Object.prototype.hasOwnProperty.call(I, 'tpa') ? I.tpa : undefined);
    case 'tpaGate.mergeConfig': {
      const exp = Object.prototype.hasOwnProperty.call(I, 'exp') ? I.exp : undefined;
      return mods().TPA.mergeConfig(exp);
    }
    case 'tpaGate.service': return runTpaServiceScript(I);

    case 'tpaGate.gateActivation': {
      const GL = REQ('src/trading-engine/core/gate-layer.js');
      return GL.resolveGateActivation(Object.prototype.hasOwnProperty.call(I, 'policy') ? I.policy : undefined);
    }
    case 'tpaGate.decideGateLayerTpa': {
      const GL = REQ('src/trading-engine/core/gate-layer.js');
      const input = {
        activation: I.activation,
        prep: I.prep,
        passLevels: I.passLevels,
      };
      if (Object.prototype.hasOwnProperty.call(I, 'fp')) input.fp = I.fp;
      if (Object.prototype.hasOwnProperty.call(I, 'tpa')) input.tpa = I.tpa;
      if (Object.prototype.hasOwnProperty.call(I, 'af')) input.af = I.af;
      if (Object.prototype.hasOwnProperty.call(I, 'cheat')) input.cheat = I.cheat;
      if (Object.prototype.hasOwnProperty.call(I, 'bp')) input.bp = I.bp;
      const r = GL.decideGateLayer(input);
      return {
        pass: r.pass,
        primary: r.primary,
        reason: r.reason,
        statusUpdate: r.statusUpdate,
        writeBpRow: r.writeBpRow,
        skipCheat: r.skipCheat,
        sections: {
          factorCheckStatus: r.sections.factorCheck ? r.sections.factorCheck.status : null,
          tpaGate: r.sections.tpaGate,
          actFrontGateStatus: r.sections.actFrontGate ? r.sections.actFrontGate.status : null,
          cheatCheckStatus: r.sections.cheatCheck ? r.sections.cheatCheck.status : null,
          buyPointStatus: r.sections.buyPoint ? (r.sections.buyPoint.status ?? null) : null,
        },
      };
    }
    case 'tpaGate.gateLayerRows': {
      const GL = REQ('src/trading-engine/core/gate-layer.js');
      return GL.buildGateLayerRows(I);
    }
    case 'tpaGate.alignStub': return runAlignStub(I);
    case 'tpaGate.cacheEviction': return runCacheEviction(I);
    case 'tpaGate.engineInit': return runEngineInit(I);
    case 'tpaGate.engineEvaluateScript': return runEngineEvaluateScript(I);
    case 'tpaGate.persistSignal': return runPersistSignal(I);

    // ── factor-sell-filter ──
    case 'fsf.constants': {
      const { Legacy } = mods();
      return {
        FACTOR_SELL_FILTER_DEFAULTS: Legacy.FACTOR_SELL_FILTER_DEFAULTS,
        SMART_HOLD_DEFAULTS: Legacy.SMART_HOLD_DEFAULTS,
        MACHINE_HOLD_DEFAULTS: Legacy.MACHINE_HOLD_DEFAULTS,
        RECOVERY_HOLD_DEFAULTS: Legacy.RECOVERY_HOLD_DEFAULTS,
        DOWNTREND_CONFIRM_SEC: Legacy.DOWNTREND_CONFIRM_SEC,
        DOWNTREND_CONFIRM_DEPTH_PCT: Legacy.DOWNTREND_CONFIRM_DEPTH_PCT,
      };
    }
    case 'fsf.normalize': {
      const raw = Object.prototype.hasOwnProperty.call(I, 'raw') ? I.raw : undefined;
      return mods().Legacy.normalizeFactorSellFilterConfig(raw);
    }
    case 'fsf.judge': {
      const { Legacy } = mods();
      const cfg = Object.prototype.hasOwnProperty.call(I, 'config') ? I.config : undefined;
      const f = Object.prototype.hasOwnProperty.call(I, 'factors') ? I.factors : undefined;
      const leg = Object.prototype.hasOwnProperty.call(I, 'leg') ? I.leg : undefined;
      return Legacy.judgeFactorSellFilter(cfg, f, leg);
    }
    case 'fsf.judgeCompact': {
      const { Legacy } = mods();
      const cfg = Object.prototype.hasOwnProperty.call(I, 'config') ? I.config : undefined;
      const f = Object.prototype.hasOwnProperty.call(I, 'factors') ? I.factors : undefined;
      const leg = Object.prototype.hasOwnProperty.call(I, 'leg') ? I.leg : undefined;
      const r = Legacy.judgeFactorSellFilter(cfg, f, leg);
      return {
        blocked: r.blocked,
        rule: r.rule,
        infoIsNull: r.info === null,
        infoKeyCount: r.info === null ? null : Object.keys(r.info).length,
        infoKeys: r.info === null ? null : Object.keys(r.info),
      };
    }

    // ── sell-gate-layer ──
    case 'sgl.constants': {
      const { SGL } = mods();
      return {
        SELL_GATE_LAYER_VERSION: SGL.SELL_GATE_LAYER_VERSION,
        SELL_GATE_CHAIN: SGL.SELL_GATE_CHAIN,
        SELL_GATES: SGL.SELL_GATES,
        SELL_GATE_EXEMPT_LABELS: SGL.SELL_GATE_EXEMPT_LABELS,
        SELL_GATE_OFFBY_LABELS: SGL.SELL_GATE_OFFBY_LABELS,
        SELL_PASS_GATE_IDS: SGL.SELL_PASS_GATE_IDS,
        DOWNTREND_LEG_SIGNATURE_FACTOR: SGL.DOWNTREND_LEG_SIGNATURE_FACTOR,
        PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES: SGL.PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES,
        WEAK_ZHUANG_HEAT_MIN_ACT30_BNB: SGL.WEAK_ZHUANG_HEAT_MIN_ACT30_BNB,
        SPIKE_LEG_SIGNATURE_RE: {
          source: SGL.SPIKE_LEG_SIGNATURE_RE.source,
          flags: SGL.SPIKE_LEG_SIGNATURE_RE.flags,
        },
        STALL_QUIET_HOLD_DEFAULTS: SGL.STALL_QUIET_HOLD_DEFAULTS,
        ACTIVITY_HOLD_DEFAULTS: SGL.ACTIVITY_HOLD_DEFAULTS,
        MM_LOSS_BROKEN_GAP64_PCT: SGL.MM_LOSS_BROKEN_GAP64_PCT,
        MM_LOSS_BROKEN_IDLE_SEC: SGL.MM_LOSS_BROKEN_IDLE_SEC,
      };
    }
    case 'sgl.activation': {
      const v = mods().SGL.resolveSellGateActivation(Object.prototype.hasOwnProperty.call(I, 'policy') ? I.policy : null);
      return { value: v, keys: Object.keys(v) };
    }
    case 'sgl.arms': {
      const { SGL } = mods();
      return SGL.evaluateSellGateArms(
        Object.prototype.hasOwnProperty.call(I, 'cfg') ? I.cfg : undefined,
        Object.prototype.hasOwnProperty.call(I, 'factors') ? I.factors : undefined,
        Object.prototype.hasOwnProperty.call(I, 'leg') ? I.leg : undefined,
        Object.prototype.hasOwnProperty.call(I, 'policy') ? I.policy : undefined,
      );
    }
    case 'sgl.decide': {
      const { SGL } = mods();
      return SGL.decideSellGateLayer({
        cfg: I.cfg, factors: I.factors, leg: Object.prototype.hasOwnProperty.call(I, 'leg') ? I.leg : undefined,
        policy: Object.prototype.hasOwnProperty.call(I, 'policy') ? I.policy : undefined,
      });
    }
    case 'sgl.summarize':
      return mods().SGL.summarizeSellGateLayer(Object.prototype.hasOwnProperty.call(I, 'rows') ? I.rows : undefined);
    case 'sgl.buildSection': {
      const { SGL } = mods();
      return SGL.buildSellGateLayerSection(I.dec, Object.prototype.hasOwnProperty.call(I, 'pointType') ? I.pointType : undefined);
    }
    case 'sgl.judge': {
      const { SGL } = mods();
      const args = [
        Object.prototype.hasOwnProperty.call(I, 'cfg') ? I.cfg : undefined,
        Object.prototype.hasOwnProperty.call(I, 'factors') ? I.factors : undefined,
        Object.prototype.hasOwnProperty.call(I, 'leg') ? I.leg : undefined,
      ];
      if (Object.prototype.hasOwnProperty.call(I, 'activeById')) {
        args.push(I.activeById);
      } else if (Object.prototype.hasOwnProperty.call(I, 'policyById')) {
        args.push(null);
      }
      if (Object.prototype.hasOwnProperty.call(I, 'policyById')) args.push(I.policyById);
      return SGL.judgeSellGateLayer(...args);
    }
    case 'sgl.judgeSummary': {
      const { SGL } = mods();
      const args = [
        Object.prototype.hasOwnProperty.call(I, 'cfg') ? I.cfg : undefined,
        Object.prototype.hasOwnProperty.call(I, 'factors') ? I.factors : undefined,
        Object.prototype.hasOwnProperty.call(I, 'leg') ? I.leg : undefined,
      ];
      if (Object.prototype.hasOwnProperty.call(I, 'activeById')) {
        args.push(I.activeById);
      } else if (Object.prototype.hasOwnProperty.call(I, 'policyById')) {
        args.push(null);
      }
      if (Object.prototype.hasOwnProperty.call(I, 'policyById')) args.push(I.policyById);
      const r = SGL.judgeSellGateLayer(...args);
      return {
        topKeys: Object.keys(r),
        blocked: r.blocked,
        rule: r.rule,
        infoIsNull: r.info === null,
        infoKeyCount: r.info === null ? null : Object.keys(r.info).length,
        pointType: r.pointType ? {
          type: r.pointType.type,
          label: r.pointType.label,
          version: r.pointType.version,
          snapshot: r.pointType.snapshot,
          policy: r.pointType.policy,
          note: r.pointType.note,
        } : r.pointType,
        gateLayer: r.gateLayer ? {
          v: r.gateLayer.v,
          pass: r.gateLayer.pass,
          sellPointType: r.gateLayer.sellPointType,
          activation: r.gateLayer.activation,
          summary: r.gateLayer.summary,
          primary: r.gateLayer.primary,
          rows: r.gateLayer.rows.map((row) => ({
            id: row.id, label: row.label, group: row.group, source: row.source, kind: row.kind,
            hit: row.hit, activated: row.activated, blocked: row.blocked, offBy: row.offBy,
            exempt: row.exempt, triggerRule: row.triggerRule, code: row.code,
          })),
        } : r.gateLayer,
      };
    }
    case 'sgl.classify': {
      const { SPTR } = mods();
      const opts = Object.prototype.hasOwnProperty.call(I, 'opts') ? I.opts : {};
      return SPTR.classifySellPointType(Object.prototype.hasOwnProperty.call(I, 'factors') ? I.factors : {}, opts || {});
    }
    case 'sgl.legacyParity': return computeLegacyParity(I);
    case 'sgl.decideInvariants': return computeDecideInvariants(I);
    case 'sgl.spikeRegex': {
      const { SGL } = mods();
      const re = SGL.SPIKE_LEG_SIGNATURE_RE;
      return {
        source: re.source,
        flags: re.flags,
        results: (I.strings || []).map((s) => re.test(s)),
      };
    }
    case 'sgl.typeMatrix': {
      const { SGL } = mods();
      const results = [];
      for (const c of I.cases || []) {
        const args = [I.cfg, c.factors, c.leg != null ? c.leg : null];
        if (c.activeById !== undefined) {
          args.push(c.activeById);
        } else if (c.policyById !== undefined) {
          args.push(null);
        }
        if (c.policyById !== undefined) args.push(c.policyById);
        const r = SGL.judgeSellGateLayer(...args);
        results.push({
          pointType: r.pointType ? r.pointType.type : null,
          blocked: r.blocked,
          rule: r.rule,
          infoKeyCount: r.info === null ? null : Object.keys(r.info).length,
          summary: r.gateLayer ? r.gateLayer.summary : null,
          rows: r.gateLayer ? r.gateLayer.rows.map((x) => ({
            id: x.id, kind: x.kind, hit: x.hit, activated: x.activated, blocked: x.blocked,
            offBy: x.offBy, exempt: x.exempt, triggerRule: x.triggerRule, code: x.code,
          })) : null,
        });
      }
      return results;
    }

    // ── profit lock / sell side ──
    case 'profitLock.constants': {
      const { PL } = mods();
      return {
        PROFIT_LOCK_HIGH_TIER_MIN_MCAP: PL.PROFIT_LOCK_HIGH_TIER_MIN_MCAP,
        PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC: PL.PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC,
        PROFIT_LOCK_TIER_MCAP_KEY: PL.PROFIT_LOCK_TIER_MCAP_KEY,
        PROFIT_LOCK_LEGACY_TIER_MCAP_KEY: PL.PROFIT_LOCK_LEGACY_TIER_MCAP_KEY,
        PROFIT_LOCK_DRAWDOWN_KEY: PL.PROFIT_LOCK_DRAWDOWN_KEY,
        PROFIT_LOCK_MCAP_TIERS: PL.PROFIT_LOCK_MCAP_TIERS,
        PROFIT_LOCK_SELL_LEGS: PL.PROFIT_LOCK_SELL_LEGS,
        buildProfitLockCondition: PL.buildProfitLockCondition(),
        tierClauses: PL.PROFIT_LOCK_MCAP_TIERS.map((t) => PL.tierClause(t)),
        legKeys: PL.PROFIT_LOCK_SELL_LEGS.map((l) => Object.keys(l)),
        tierKeys: PL.PROFIT_LOCK_MCAP_TIERS.map((t) => Object.keys(t)),
        legNames: PL.PROFIT_LOCK_SELL_LEGS.map((l) => l.name),
      };
    }
    case 'profitLock.buildCondition': {
      const { PL } = mods();
      return PL.buildProfitLockCondition(Object.prototype.hasOwnProperty.call(I, 'tiers') ? I.tiers : undefined);
    }
    case 'profitLock.signature': {
      const { PL } = mods();
      return (I.condTexts || []).map((text) => ({
        text,
        isProfitLockExitCondition: PL.isProfitLockExitCondition(text),
        profitLockTierBasis: PL.profitLockTierBasis(text),
      }));
    }
    case 'profitLock.evalFrames': {
      const { PL, CE } = mods();
      const ev = new CE.ConditionEvaluator();
      const tiers = Object.prototype.hasOwnProperty.call(I, 'tiers') ? I.tiers : undefined;
      const unionCond = PL.buildProfitLockCondition(tiers);
      const legs = tiers ? tiers.map((t) => PL.tierClause(t)) : PL.PROFIT_LOCK_SELL_LEGS.map((l) => l.condition);
      const results = (I.frames || []).map((f) => {
        const union = ev.evaluate(unionCond, f);
        const legRes = legs.map((c) => ev.evaluate(c, f));
        return { union, legs: legRes, anyLeg: legRes.some((x) => x === true) };
      });
      return { unionCondition: unionCond, legConditions: legs, results };
    }
    case 'sellSide.constants': {
      const { DB, PF, HP, EP, MM, ESB } = mods();
      return {
        dipBounce: {
          DIP_BOUNCE_EXIT_BUY_TYPE: DB.DIP_BOUNCE_EXIT_BUY_TYPE,
          DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT: DB.DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT,
          DIP_BOUNCE_EXIT_MAX_HOLD_SEC: DB.DIP_BOUNCE_EXIT_MAX_HOLD_SEC,
          DIP_BOUNCE_EXIT_CONDITION: DB.DIP_BOUNCE_EXIT_CONDITION,
          DIP_BOUNCE_EXIT_SELL_LEG: DB.DIP_BOUNCE_EXIT_SELL_LEG,
          legKeys: Object.keys(DB.DIP_BOUNCE_EXIT_SELL_LEG),
        },
        premiseFail: {
          PREMISE_FAIL_EXIT_CONDITION: PF.PREMISE_FAIL_EXIT_CONDITION,
          PREMISE_FAIL_EXIT_SELL_LEG: PF.PREMISE_FAIL_EXIT_SELL_LEG,
          PREMISE_FAIL_FACTOR: EP.PREMISE_FAIL_FACTOR,
          legKeys: Object.keys(PF.PREMISE_FAIL_EXIT_SELL_LEG),
        },
        highProfit: {
          HIGH_PROFIT_NO_BACKING_EXIT: HP.HIGH_PROFIT_NO_BACKING_EXIT,
          HIGH_PROFIT_NO_BACKING_EXIT_CONDITION: HP.HIGH_PROFIT_NO_BACKING_EXIT_CONDITION,
          HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG: HP.HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG,
          legKeys: Object.keys(HP.HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG),
        },
        entrySmall: {
          ENTRY_SMALL_SELL_BUNDLE: ESB.ENTRY_SMALL_SELL_BUNDLE,
          ENTRY_SMALL_SELL_BUNDLE_LOOSE05: ESB.ENTRY_SMALL_SELL_BUNDLE_LOOSE05,
          ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION: ESB.ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
          ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG: ESB.ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG,
          isEntrySmallSellBundleExitCondition: ESB.isEntrySmallSellBundleExitCondition(ESB.ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION),
        },
        mmShape: {
          MM_SHAPE_BROKEN_MIN_SEC: MM.MM_SHAPE_BROKEN_MIN_SEC,
          MM_SHAPE_EXEMPT_BUY_TYPES: MM.MM_SHAPE_EXEMPT_BUY_TYPES,
          MM_SHAPE_LOOSE_LINES: MM.MM_SHAPE_LOOSE_LINES,
          MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT: MM.MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT,
          MM_SHAPE_LOOSE_KEYS: MM.MM_SHAPE_LOOSE_KEYS,
          MM_SHAPE_STRICT_LINES: MM.MM_SHAPE_STRICT_LINES,
          MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT: MM.MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT,
        },
        marketMaker: {
          MARKET_MAKER_BUY_TYPES: mods().MMT.MARKET_MAKER_BUY_TYPES,
        },
      };
    }
    case 'sellSide.signature': {
      const { DB, PF, HP, MM, ESB } = mods();
      const kind = I.kind;
      const texts = I.condTexts || [];
      if (kind === 'highProfit') return texts.map((s) => HP.isHighProfitNoBackingExitCondition(s));
      if (kind === 'premiseFail') return texts.map((s) => mods().EP.isPremiseFailLeg({ condition: s }));
      if (kind === 'smallBundle') return texts.map((s) => ESB.isEntrySmallSellBundleExitCondition(s));
      if (kind === 'mmDownside') {
        return texts.map((s) => ({
          str: MM.isMmDownsideExitLeg({ condition: s }),
          ast: MM.isMmDownsideExitLeg({ condition: {}, conditionText: s }),
        }));
      }
      if (kind === 'mmShapeExemptType') {
        return texts.map((s) => MM.isMmShapeExemptBuyType(s));
      }
      if (kind === 'isMarketMakerType') {
        return texts.map((s) => mods().MMT.isMarketMakerBuyType(s));
      }
      if (kind === 'dipBounce') {
        // 无独立 helper：直接走真实 sell-gate-layer.evaluateSellGateArms 的 dipBounceExitLeg 字段
        const SGL = mods().SGL;
        const cfg = { famousHold: { minProfitPct: 50, almostLaunchPct: 10, cheapExitBuyBnb: 0.2, maxSinceBuySec: 180, sellReleaseBnb: 0.4, releaseNoBuySec: 180 } };
        return texts.map((text) => SGL.evaluateSellGateArms(cfg, {}, { condition: text }, null).dipBounceExitLeg);
      }
      throw new Error(`harness: 未知 signature kind ${kind}`);
    }
    case 'sellSide.evalFrames': {
      const { CE } = mods();
      const ev = new CE.ConditionEvaluator();
      return (I.frames || []).map((f) => ev.evaluate(I.condition, f));
    }
    case 'stallRestart.constants': {
      const { SR } = mods();
      return {
        SR_STALL_MIN_SEC: SR.SR_STALL_MIN_SEC,
        SR_EXIT_MIN_BNB: SR.SR_EXIT_MIN_BNB,
        SR_EXIT_MAX_SEC: SR.SR_EXIT_MAX_SEC,
        SR_EARLY_WALLETS_MIN: SR.SR_EARLY_WALLETS_MIN,
        SR_HOLDER_DUST_BNB: SR.SR_HOLDER_DUST_BNB,
        SR_HOLDERS_MIN: SR.SR_HOLDERS_MIN,
        SR_RETENTION_MIN: SR.SR_RETENTION_MIN,
        SR_ATH_MAX_PCT: SR.SR_ATH_MAX_PCT,
        SR_VOL_MAX_BNB: SR.SR_VOL_MAX_BNB,
        ACT_STAGE_HOT_MIN_ATH_VS_PCT: mods().ActStage.ACT_STAGE_HOT_MIN_ATH_VS_PCT,
      };
    }
    case 'stallRestart.evaluate': {
      const { SR } = mods();
      const d = Object.prototype.hasOwnProperty.call(I, 'd') ? I.d : undefined;
      const r = SR.evaluateStallRestart(d);
      return {
        hit: r.hit,
        legs: r.legs,
        legKeys: Object.keys(r.legs),
        fail: r.fail,
      };
    }
    case 'pp.constants': {
      const { PP } = mods();
      return {
        PARTICIPANT_PROFILE_VERSION: PP.PARTICIPANT_PROFILE_VERSION,
        BOT_TAGS: PP.BOT_TAGS,
        DEFAULTS: PP.DEFAULTS,
        SMALL_LOSER_MIN_USD: -2000,
        YOUNG_MAX_AGE_DAYS: 30,
      };
    }
    case 'pp.selectTopBuyers': {
      const { PP } = mods();
      const rows = Object.prototype.hasOwnProperty.call(I, 'rows') ? I.rows : undefined;
      if (Object.prototype.hasOwnProperty.call(I, 'opts')) return PP.selectTopBuyers(rows, I.opts);
      return PP.selectTopBuyers(rows);
    }
    case 'pp.aggregate': {
      const { PP } = mods();
      const topBuyers = Object.prototype.hasOwnProperty.call(I, 'topBuyers') ? I.topBuyers : undefined;
      const profiles = Object.prototype.hasOwnProperty.call(I, 'profiles') ? I.profiles : undefined;
      if (Object.prototype.hasOwnProperty.call(I, 'opts')) return PP.aggregateParticipantProfile(topBuyers, profiles, I.opts);
      return PP.aggregateParticipantProfile(topBuyers, profiles);
    }
    default:
      throw new Error(`harness: 未知 op "${op}"`);
  }
}

/** 重放一条 fixture（从编码 ops → 解码输入 → 执行 → 编码比较） */
async function replayFixture(fixture) {
  const expect = fixture.expect || {};
  const ops = fixture.ops || [];
  let bad = 0;
  const diffs = [];
  for (const opDef of ops) {
    let gotEnc;
    try {
      const input = opDef.input === undefined ? undefined : decode(opDef.input);
      const got = await executeOp(opDef.op, input);
      gotEnc = encode(got);
      validateEncoded(gotEnc);
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      gotEnc = encode(err);
      validateEncoded(gotEnc);
    }
    if (!Object.prototype.hasOwnProperty.call(expect, opDef.expectId)) {
      bad += 1; diffs.push({ expectId: opDef.expectId, reason: 'missing-expected' }); continue;
    }
    const expEnc = expect[opDef.expectId];
    const a = JSON.stringify(canonical(gotEnc));
    const b = JSON.stringify(canonical(expEnc));
    if (a !== b) {
      bad += 1;
      if (diffs.length < 10) diffs.push({ expectId: opDef.expectId, reason: 'mismatch', got: a.slice(0, 300), expected: b.slice(0, 300) });
    }
  }
  return { same: bad === 0, total: ops.length, bad, diffs };
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
    return out;
  }
  return v;
}

/** 固定输入/输出的 op 目录说明（供 index.json 的 rustHarnessGuide） */
const OP_CATALOG = {
  'conviction.constants': '输出 TC1/conviction-v1/DEFAULT_CONVICTION_LINES/DEFAULT_CONVICTION_CONFIG/DEFAULT_WALLET_HISTORY_CONFIG。',
  'conviction.resolveConfig': '输入 {cfg?}（缺键=undefined）；输出 resolveConvictionConfig 结果；非法 throw（$jsThrow）。',
  'conviction.compute': '输入 {tokenTicks?,netTokens?,asOfMs?,config?}；输出 computeConviction 结果（netTokens 支持 $jsMap/数组/对象）。',
  'conviction.walletHistory': '输入 {walletTicks,tokens,categories,throwTokens?,throwCategories?,getTokenTicksMode?,getTokenCategoryMode?,asOfMs,currentTokenAddress,config?}；回调由 harness 按 map 构造（__throw 名单抛错；mode=missing/nonfunction）。',
  'conviction.aggregateHistory': '输入 {items}；输出 aggregateWalletHistoryQuality。',
  'conviction.gate': '输入 {conviction,lines?}；输出 evaluateConvictionGate（lines 非法先 throw）。',
  'tpaGate.constants': '输出 DEFAULT_LINES/DEFAULT_CONFIG/TPA_CONVICTION_MODEL。',
  'tpaGate.resolveLines': '输入 {cfg?}；输出 resolveTpaLines；非法 throw。',
  'tpaGate.evaluate': '输入 {input?}；输出 evaluateTpaGate（convictionEnabled 时透传 convictionLines 校验 throw）。',
  'tpaGate.buildRow': '输入 {activation,tpa?}；输出 buildTpaGateRow 11 键行。',
  'tpaGate.factorsSnapshot': '输入 {tpa?}；输出 buildTpaFactorsSnapshot（34 键或 null）。',
  'tpaGate.mergeConfig': '输入 {exp?}；输出 mergeConfig。',
  'tpaGate.service': '输入 {config?,deps?,clock?,steps[]}；按序驱动真实 TpaGateService 内存路径（零 DB：未显式 DB 步骤时 _getClient 为 throwingClient）；返回 {steps[],logs[]}。step 支持 setWalletTicksIndex/initWalletTicksBuffer/ingestWalletTick/trimWalletTicksBuffer/evaluate/destroy/presetCache/fillWalletCache/setLiveStart/setNow/call/state 及 DB 步骤（preloadRecentWalletTicks/preloadTokenProfiles/prewarmTokenProfiles/_fetchWalletTicks/_fetchWalletTicksBatch/_queryTokenProfileChunk/_fetchTokenProfiles，使用输入 dbSpec 假 supabase）。',
  'tpaGate.alignStub': '输入 {align,ticks,tokenProfileCache:[[tok,profile|null]],asOfMs,config?}；以 builder 桩锁 _buildProfileFromTicks wrapper + _alignClassifiedAsOf 逻辑（不冒充 O-2 builder 真值）；输出 {result,calls:[{ticks,tokenProfiles($jsMap),opts}]}。',
  'tpaGate.gateActivation': '输入 {policy?}；输出 gate-layer.resolveGateActivation 全字段（tpaCheck 仅 === "active" 激活）。',
  'tpaGate.decideGateLayerTpa': '输入 {activation,prep,fp?,tpa?,af?,cheat?,bp?,passLevels?}；输出 decideGateLayer 投影摘要（pass/primary/reason/statusUpdate/writeBpRow/skipCheat + sections{status,tpaGate}）。',
  'tpaGate.gateLayerRows': '输入 buildGateLayerRows 参数 {fp,activation,tpa,af,cheat,bp,prep,passLevels}；输出门行数组（仅激活门出行，tpa 行来自 buildTpaGateRow）。',
  'tpaGate.cacheEviction': '输入 {prefill?,asOfMs?,config?}；builder 桩下预填 _walletProfileCache（默认 200001）→ 一个未命中 holder 走 _computeWalletProfilesBatch → 尾部 size>200000 clear()；输出 {before,afterSize,afterKeys,result}。',
  'tpaGate.engineInit': '输入 {rawCfg?,policyById?,experimentId?}；真实 AbstractTradingEngine.prototype._initFactorSellFilter 在裸对象上调用；输出 {cfg,logCount,logSummary}；失败 throw（含 {enabled:false} TypeError=O-13）。',
  'tpaGate.engineEvaluateScript': '输入 {config?,activeById?,policyById?,logSeen?,token?,calls:[{strategy,factors,nowTs,includeResult?}]}；真实 _factorSellFilterEvaluate（落行桩）；输出 {calls[{keys,blocked,rule,info,pointTypeType,gateLayer,result?}],logCount,logs,persistedCount,persisted,logSeen}。',
  'tpaGate.persistSignal': '输入 {token,strategy,factors,res,nowTs,experimentId?}；TradeSignal.save 桩捕获；输出信号行字段（无随机 id；createdAtIso 来自 nowTs）。',
  'fsf.constants': '输出 FACTOR_SELL_FILTER_DEFAULTS/SMART_HOLD_DEFAULTS/MACHINE_HOLD_DEFAULTS/RECOVERY_HOLD_DEFAULTS/DOWNTREND_CONFIRM_*。',
  'fsf.normalize': '输入 {raw?}；输出 {normalized?} | {error?}（不 throw）。',
  'fsf.judge': '输入 {config?,factors?,leg?}；输出 {blocked,rule,info}（info 37/43 键两形状，缺失键不出现）。',
  'fsf.judgeCompact': '同 fsf.judge 输入；输出 {blocked,rule,infoIsNull,infoKeyCount,infoKeys}。',
  'sgl.constants': '输出 SG8 链/门注册表/标签/常量/regex(source,flags)/默认参数。',
  'sgl.activation': '输入 {policy?}；输出 {value: 6 键激活表, keys: 键序}。',
  'sgl.arms': '输入 {cfg,factors,leg,policy?}；输出 evaluateSellGateArms 全字段（含 ev 与 recovery.exempt=false 三态）。',
  'sgl.decide': '输入 {cfg,factors,leg?,policy?}；输出 decideSellGateLayer（pass/rule/primary/activation/rows/summary）。',
  'sgl.summarize': '输入 {rows?}；输出 summarizeSellGateLayer（truthy exempt 计数）。',
  'sgl.buildSection': '输入 {dec,pointType?}；输出 buildSellGateLayerSection。',
  'sgl.judge': '输入 {cfg,factors,leg?,activeById?,policyById?}；输出 judgeSellGateLayer 恒 5 键。',
  'sgl.judgeSummary': '同 sgl.judge；输出精简留痕（topKeys/rows 无 value,line 长串）。',
  'sgl.classify': '输入 {factors?,opts?}；输出 classifySellPointType 产物。',
  'sgl.legacyParity': '输入 {mode:"frames"|"grid"|"fuzz",frames?,seed?,n?}；旧链 judgeFactorSellFilter vs 注入旧管辖 policy 的 decideSellGateLayer；输出逐位对拍 summary/结果/digest（PRNG=mulberry32，pools=PARITY_POOLS）。',
  'sgl.decideInvariants': '输入 {seed?,n?}；随机 policy 不变式 fuzz；输出 {seed,n,invariantFailures,checkedBlocked,hitDrift,digest}。',
  'sgl.spikeRegex': '输入 {strings:[...]}；输出 SPIKE_LEG_SIGNATURE_RE.test 逐串结果 + source/flags（JS ASCII \\b / JS \\s 语义）。',
  'sgl.typeMatrix': '输入 {cfg,cases:[{factors,leg?,activeById?,policyById?}]}；逐 case 调 judgeSellGateLayer 输出类型/结论/门行三元组/豁免/triggerRule/summary。',
  'profitLock.constants': '输出 T360/T440 常量、5 档完整对象、5 条腿部完整对象（description 全文）、五档条件与键序。',
  'profitLock.buildCondition': '输入 {tiers?}；输出 buildProfitLockCondition。',
  'profitLock.signature': '输入 {condTexts:[...]}；输出 isProfitLockExitCondition / profitLockTierBasis。',
  'profitLock.evalFrames': '输入 {frames:[],tiers?}；以真实 ConditionEvaluator 求值五腿 union/单腿 → {unionCondition,legConditions,results[{union,legs,anyLeg}]}。',
  'sellSide.constants': '输出 dipBounce/premiseFail/highProfit/entrySmall/mmShape/marketMaker 常量与整腿对象（description 全文）。',
  'sellSide.signature': '输入 {kind,condTexts}；输出对应签名 helper 结果（mmDownside 同时给 {condition} 与 {conditionText} 双形状）。',
  'sellSide.evalFrames': '输入 {condition,frames}；ConditionEvaluator 逐帧求值。',
  'stallRestart.constants': '输出 SR_* 常量与 ACT_STAGE_HOT_MIN_ATH_VS_PCT。',
  'stallRestart.evaluate': '输入 {d?}；输出 {hit,legs,legKeys,fail}（11 键恒在；$jsUndefined/$jsNumber 编码 falsy/NaN/undefined）。',
  'pp.constants': '输出 PP1/BOT_TAGS/DEFAULTS/SMALL_LOSER_MIN_USD/YOUNG_MAX_AGE_DAYS。',
  'pp.selectTopBuyers': '输入 {rows?,opts?}（缺 opts=undefined；显式 null 会 throw）；输出 selectTopBuyers。',
  'pp.aggregate': '输入 {topBuyers?,profiles($jsMap),opts?}；输出 aggregateParticipantProfile（空 top 形状；opts null throw）。',
};

module.exports = {
  ROOT, BASELINE_COMMIT, SPEC_REL, FROZEN_NOW_MS,
  encode, decode, validateEncoded, sha256Hex,
  executeOp, replayFixture, OP_CATALOG,
  // 供测试/调试
  mods, makeFakeSupabase, mkCaptureLogger, makeClock, withClock,
};
