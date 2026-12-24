'use strict';
/**
 * M3 cheat-analysis（cheat-snapshot / cheat-state-builder / cheat-result-mapper /
 * cheat-grade / cheat-shadow-judge / CheatCheckService v2 + 纯函数 + active DB I/O 纯核）
 * JS oracle harness。零 DB 零网络零真墙钟（注入 dbClient / clock / fake timers）。
 *
 * 约定（与 M2 / T4 / 其它 M3 harness 一致）：
 *   - 所有期望值来自真实 JS 模块执行；
 *   - 输入/期望用 scripts/rust-parity/core-fixture-codec.cjs 编码
 *     （NaN/±Infinity/-0 → $jsNumber；undefined → $jsUndefined；Set → $jsSet；
 *      Map → $jsMap；Error → $jsThrow；缺失键不出现）；
 *   - 顶层 TZ=UTC；本文件只执行 JS oracle，录制/写盘在 record-m3-cheat-fixtures.cjs。
 *   - Jev v1 状态机（sticky/blocked/awaitMs/late/inflight/bootstrap）不迁移，
 *     相关 op 在 fixture 中标记 jsOnly=true（提供参考 oracle，不进 Rust 验收）。
 *   - 跨 owner 引用（act-judge/AF3 规则表、stall-restart legs、gate-layer 决策核、
 *     prepareGateLayer）只作为 service 消费输入的桩/结果形状，不重复录制 owner fixture。
 */

process.env.TZ = 'UTC';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..', '..');

// 零 DB 红线：harness 进程内任何对真实 dbManager 的 require 都替换为会 throw 的桩
// （AbstractTradingEngine 模块级 require dbManager 仅取对象；此法彻底不加载 .env/supabase 客户端）
const __DB_STUB = { dbManager: { getClient() { throw new Error('DB_ACCESS: harness 严禁触碰真实 dbManager（零 DB 红线）'); } } };
const __origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (typeof request === 'string' && /(^|\/)services\/dbManager(\.js)?$/.test(request)) return __DB_STUB;
  return __origLoad.apply(this, arguments);
};

const BASELINE_COMMIT = '093732b3';
const SPEC_REL = 'docs/rust-migration/specs/richer-analysis/cheat-analysis.md';
const FROZEN_NOW_MS = 1760000000000;

const codec = require('./core-fixture-codec.cjs');
const { encode, decode, validateEncoded } = codec;

function sha256Hex(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const REQ = (rel) => require(path.join(ROOT, rel));

// 真实 JS 模块（延迟 require）
let M = null;
const MOD_PATHS = {
  SN: 'src/market-analysis/cheat-snapshot.js',
  SB: 'src/market-analysis/cheat-state-builder.js',
  RM: 'src/market-analysis/cheat-result-mapper.js',
  GR: 'src/market-analysis/cheat-grade.js',
  SJ: 'src/market-analysis/cheat-shadow-judge.js',
  CS: 'src/market-analysis/CheatCheckService.js',
  FR: 'src/market-analysis/factor-responders.js',
  AS: 'src/market-analysis/act-stage.js',
  SR: 'src/market-analysis/stall-restart.js',
  LP: 'src/market-analysis/launch-price.js',
  FA: 'src/services/FourMemeFactorAggregator.js',
  ATE: 'src/trading-engine/core/AbstractTradingEngine.js',
};
function mods() {
  if (!M) {
    M = {};
    for (const [k, rel] of Object.entries(MOD_PATHS)) {
      Object.defineProperty(M, k, {
        configurable: true, enumerable: true,
        get() {
          const loaded = k === 'ATE' ? REQ(rel).AbstractTradingEngine : REQ(rel);
          Object.defineProperty(M, k, { value: loaded, writable: false, enumerable: true, configurable: true });
          return loaded;
        },
      });
    }
  }
  return M;
}

/** 在内存中把源模块 + 额外导出行编译（不落盘、不改仓库；用于导出未公开的内部纯函数/常量） */
function compileInstrumented(rel, appendCode) {
  const abs = path.join(ROOT, rel);
  const src = fs.readFileSync(abs, 'utf8') + '\n' + appendCode + '\n';
  const m = new Module(abs, module);
  m.filename = abs;
  m.paths = Module._nodeModulePaths(path.dirname(abs));
  m._compile(src, abs);
  return m.exports;
}

let _instr = null;
function instr() {
  if (_instr) return _instr;
  const snapshot = compileInstrumented('src/market-analysis/cheat-snapshot.js',
    'module.exports.__internal = { EQUAL_AMOUNT_ROUND, EXACT_EQUAL_BLOCK_MIN_WALLETS, ACTIVITY_IDLE_GAP_SEC, NEAR_SEG_SEC, NEAR_PRE_BG_SEC, NEAR_PRE_WALLET_DUST_BNB, NEAR_DUMP_MIN_SELLERS, NEAR_DUMP_MIN_SELL_BNB, NEAR_DUMP_NEAR_SEC, BURST_WAVE_SEC, BURST_STALL_GAP_SEC, BURST_SEG_SEARCH_SEC, BURST_BUNDLE_WALLET_DUST_BNB, BURST_SCAN_DUST_BNB, BURST_WAVE_TAIL_GAP_SEC, SPIKE_SEC, SPIKE_CLUSTER_GAP_SEC };');
  const state = compileInstrumented('src/market-analysis/cheat-state-builder.js',
    'module.exports.__fmt = { fmtBnb, fmtBnbFine, fmtPrice, shortWallet, fmtDt }; module.exports.__consts = { MAX_STATE_CHARS, TICK_SHOW_MAX, TICK_HEAD_KEEP, WALLET_SHOW_MAX };');
  const mapper = compileInstrumented('src/market-analysis/cheat-result-mapper.js',
    'module.exports.__internal = { STALL_BURST_LEGACY_LEVELS, _anchorPct, _anchorNum };');
  const grade = compileInstrumented('src/market-analysis/cheat-grade.js',
    'module.exports.__internal = { _pct };');
  const service = compileInstrumented('src/market-analysis/CheatCheckService.js',
    'module.exports.__internal = { parseActivityExemptLevels, ACTIVITY_EXEMPT_DOMAIN, DUMP_RATIO_MIN_SELLERS, DUMP_LOW_ABSORPTION_RATIO, BURST_BUNDLE_MIN_WALLETS, SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN, SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN, SELL_DRIVEN_EXIT_SELL_BUY_RATIO, TICK_SELECT_COLUMNS };');
  _instr = { snapshot, state, mapper, grade, service };
  return _instr;
}

// ───────────────────────── 通用工具 ─────────────────────────

const T0_MS = Date.parse('2026-10-30T00:00:00Z');
const AT = (sec) => new Date(T0_MS + sec * 1000).toISOString();

const ROUTER = '0x1de460f363af910f51726def188f9004276bf4bc'; // GMGN 聚合路由
const ROUTER_B = '0x9689992f5b5c09447f15906d8d11214944488341'; // 扩容第二址

function mkRow(sec, block, log, type, bnb, price, opts = {}) {
  return {
    block_time: opts.block_time !== undefined ? opts.block_time : AT(sec),
    block_number: block,
    log_index: log,
    trade_type: type,
    bnb_amount: bnb,
    price_bnb: price,
    price_outlier: opts.outlier === true,
    trader_address: opts.trader !== undefined ? opts.trader : '0xaaaa000000000000000000000000000000000001',
    sender_address: opts.sender !== undefined ? opts.sender : '0xaaaa000000000000000000000000000000000001',
    token_amount: opts.tok !== undefined ? opts.tok : null,
    quote_token: opts.quote !== undefined ? opts.quote : null,
    tx_hash: opts.txHash,
  };
}

const MICRO_META = {
  address: '0xdead', symbol: 'T', name: 'T', platform: 'flap', quoteToken: null,
  createdAt: AT(0), creatorAddress: null,
};

function buildSnapOpts(optionsIn) {
  const o = {};
  if (!optionsIn) return o;
  if (Object.prototype.hasOwnProperty.call(optionsIn, 'capped')) o.capped = optionsIn.capped;
  if (Object.prototype.hasOwnProperty.call(optionsIn, 'anchorTickCount')) o.anchorTickCount = optionsIn.anchorTickCount;
  if (Object.prototype.hasOwnProperty.call(optionsIn, 'famousRoster')) {
    o.famousRoster = optionsIn.famousRoster === null ? null : new Set(optionsIn.famousRoster);
  }
  return o;
}

function mkCaptureLogger() {
  const logs = [];
  const mk = (level) => (...args) => {
    const msg = args.map((a) => {
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch (_) { return String(a); }
    }).join(' ');
    logs.push({ level, msg });
  };
  return { logs, info: mk('info'), warn: mk('warn'), error: mk('error'), debug: mk('debug') };
}

function clonePlain(v) {
  if (v === undefined) return undefined;
  return JSON.parse(JSON.stringify(v));
}

function errSpecToError(spec) {
  const name = (spec && spec.name) || 'Error';
  const e = new Error(spec && spec.message !== undefined ? spec.message : String(spec));
  e.name = name;
  return e;
}

// ───────────────────────── fake timers ─────────────────────────

function installFakeTimers() {
  const realSet = global.setTimeout;
  const realClear = global.clearTimeout;
  const pending = [];
  const fired = [];
  let nextId = 1;
  global.setTimeout = (fn, ms, ...args) => {
    const id = nextId++;
    pending.push({ id, fn, ms: Number(ms) || 0, args, fired: false });
    return id;
  };
  global.clearTimeout = (id) => {
    const i = pending.findIndex((t) => t.id === id);
    if (i >= 0) pending.splice(i, 1);
  };
  return {
    pending,
    fired,
    takeNext() {
      if (!pending.length) return null;
      pending.sort((a, b) => a.ms - b.ms || a.id - b.id);
      const t = pending.shift();
      t.fired = true;
      fired.push(t.ms);
      return t;
    },
    takeMs(ms) {
      const i = pending.findIndex((t) => t.ms === ms);
      if (i < 0) return null;
      const t = pending.splice(i, 1)[0];
      t.fired = true;
      fired.push(t.ms);
      return t;
    },
    restore() {
      global.setTimeout = realSet;
      global.clearTimeout = realClear;
    },
  };
}

async function flushMicrotasks(n = 20) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

/** 运行 fn(ft) 并自动按 ms 升序触发 pending 定时器（让 sleep 立即完成），返回 fn 结果，同时记录 waits */
async function runWithAutoTimers(fn) {
  const ft = installFakeTimers();
  try {
    let settled = false;
    let out;
    let err;
    const p = Promise.resolve().then(() => fn(ft)).then(
      (v) => { settled = true; out = v; },
      (e) => { settled = true; err = e; },
    );
    for (let i = 0; i < 500 && !settled; i++) {
      await flushMicrotasks(200);
      if (settled) break;
      const t = ft.takeNext();
      if (t) {
        try { t.fn(...t.args); } catch (_) { /* timer callback 异常由 promise 捕获 */ }
      } else {
        await Promise.resolve();
      }
    }
    await p;
    if (err) throw err;
    return { out, waits: ft.fired.slice() };
  } finally {
    ft.restore();
  }
}

async function runAutoFlatten(fn) {
  const { out, waits } = await runWithAutoTimers(fn);
  return Object.assign({}, out, { waits });
}

// ───────────────────────── fake PostgREST client ─────────────────────────

function makeDb(spec = {}) {
  const holder = {
    rows: spec.rows || [],
    events: spec.events || [],
    bootstrapRows: spec.bootstrapRows || [],
    errorTail: spec.errorTail || null,
    errorHead: spec.errorHead || null,
    errorEvents: spec.errorEvents || null,
    insertError: spec.insertError || null,
  };
  const state = { queries: [], inserts: [] };

  function resolveQuery(table, ops) {
    state.queries.push({ table, ops });
    if (table === 'wss_price_ticks') {
      const orders = ops.filter((o) => o[0] === 'order');
      const asc = orders.length ? (orders[0][2] && orders[0][2].ascending !== false) : true;
      if (asc && holder.errorHead) return { data: null, error: { message: holder.errorHead } };
      if (!asc && holder.errorTail) return { data: null, error: { message: holder.errorTail } };
      const lteOp = ops.find((o) => o[0] === 'lte' && o[1] === 'block_time');
      const anchorTs = lteOp ? new Date(lteOp[2]).getTime() : null;
      const eqTok = ops.find((o) => o[0] === 'eq' && o[1] === 'token_address');
      const limitOp = ops.find((o) => o[0] === 'limit');
      const limit = limitOp ? limitOp[1] : 1000;
      let visible = holder.rows.slice();
      if (eqTok) visible = visible.filter((r) => !Object.prototype.hasOwnProperty.call(r, 'token_address') || r.token_address === eqTok[2]);
      if (anchorTs != null) visible = visible.filter((r) => new Date(r.block_time).getTime() <= anchorTs);
      const sorted = visible.slice().sort((a, b) => (a.block_number - b.block_number) || ((a.log_index ?? 0) - (b.log_index ?? 0)));
      const data = asc ? sorted.slice(0, limit) : sorted.slice(-limit).reverse();
      return { data, error: null };
    }
    if (table === 'wss_events') {
      if (holder.errorEvents) return { data: null, error: { message: holder.errorEvents } };
      return { data: holder.events, error: null };
    }
    if (table === 'cheat_detection') {
      return { data: holder.bootstrapRows, error: null };
    }
    return { data: [], error: null };
  }

  const client = {
    from(table) {
      const ops = [];
      const q = {
        select: (...a) => { ops.push(['select', a[0]]); return q; },
        eq: (...a) => { ops.push(['eq', a[0], a[1]]); return q; },
        lte: (...a) => { ops.push(['lte', a[0], a[1]]); return q; },
        order: (...a) => { ops.push(['order', a[0], a[1]]); return q; },
        limit: (...a) => { ops.push(['limit', a[0]]); return q; },
        insert: (rows) => {
          state.queries.push({ table, ops: [['insert', rows.length]] });
          if (holder.insertError) return Promise.resolve({ error: { message: holder.insertError } });
          state.inserts.push(...rows);
          return Promise.resolve({ error: null });
        },
        then: (resolve, reject) => Promise.resolve(resolveQuery(table, ops)).then(resolve, reject),
      };
      return q;
    },
  };
  return { client, state, holder };
}

// derive spec helpers for service deps
function resolveJudge(spec) {
  if (spec === undefined || spec === null) return undefined;
  if (spec === 'default') return undefined;
  if (spec.throw) return () => { throw errSpecToError(spec.throw); };
  if (Object.prototype.hasOwnProperty.call(spec, 'result')) {
    const res = clonePlain(spec.result);
    return () => clonePlain(res);
  }
  throw new Error('unknown judge spec');
}

function makeService(input, logger) {
  const { CheatCheckService } = mods().CS;
  const depsSpec = input.depsSpec || {};
  const deps = {};
  const db = depsSpec.db ? makeDb(depsSpec.db) : null;
  if (db) deps.dbClient = db.client;
  if (depsSpec.factorMode !== undefined) deps.factorMode = depsSpec.factorMode;
  if (depsSpec.llmVersion !== undefined) {
    // 通过 loadLlm 返回带 CHEAT_QUESTIONS_VERSION 的 minimal llm
    deps.loadLlm = async () => ({ JevClient: { ask: async () => { throw new Error('LLM_NOT_MOCKED'); } }, buildCheatQuestions: () => [], CHEAT_QUESTIONS_VERSION: depsSpec.llmVersion });
  }
  if (depsSpec.nowMs !== undefined) deps.now = () => depsSpec.nowMs;
  else deps.now = () => FROZEN_NOW_MS;
  if (depsSpec.factorJudge !== undefined) {
    const j = resolveJudge(depsSpec.factorJudge);
    if (j) deps.factorJudge = j;
  }
  if (depsSpec.actFrontFactorJudge !== undefined) {
    const j = resolveJudge(depsSpec.actFrontFactorJudge);
    if (j) deps.actFrontFactorJudge = j;
  }
  if (depsSpec.actFrontFactorJudgeFull !== undefined) {
    const j = resolveJudge(depsSpec.actFrontFactorJudgeFull);
    if (j) deps.actFrontFactorJudgeFull = j;
  }
  const pullArgs = [];
  if (depsSpec.pullTicks === 'hit') {
    deps.pullTicks = async (token, anchorMs) => {
      pullArgs.push([token, anchorMs === undefined ? null : anchorMs]);
      return clonePlain(depsSpec.mem);
    };
  } else if (depsSpec.pullTicks === 'miss') {
    deps.pullTicks = async (token, anchorMs) => {
      pullArgs.push([token, anchorMs === undefined ? null : anchorMs]);
      return { rows: [], anchorTickCount: 0, capped: false };
    };
  } else if (depsSpec.pullTicks === 'empty_anchor') {
    deps.pullTicks = async (token, anchorMs) => {
      pullArgs.push([token, anchorMs === undefined ? null : anchorMs]);
      return clonePlain(depsSpec.mem);
    };
  }
  if (depsSpec.waitIdle === 'hit') deps.waitIdle = async () => true;
  else if (depsSpec.waitIdle === 'timeout') deps.waitIdle = () => new Promise(() => {});
  const svc = new CheatCheckService(input.config || {}, logger || null, deps);
  if (depsSpec.llmVersion !== undefined) {
    svc._llm = { JevClient: { ask: async () => { throw new Error('LLM_NOT_MOCKED'); } }, buildCheatQuestions: () => [], CHEAT_QUESTIONS_VERSION: depsSpec.llmVersion };
  }
  svc.__db = db;
  svc.__pullArgs = pullArgs;
  return svc;
}

function svcStatsPick(svc, keys) {
  const out = {};
  for (const k of keys) out[k] = svc.stats[k];
  return out;
}

const STATS_ALL_KEYS = [
  'analyzed', 'skippedInsufficientTicks', 'cooldownSkipped', 'rowsWritten', 'writeFailed',
  'timeouts', 'errors', 'inflightJoined', 'gateNoted', 'gateBlockedHits', 'gateTimeouts',
  'gateGraded', 'stickyReused', 'stickyBootstrapped', 'forceRechecks', 'unblocked',
  'alwaysRechecks', 'settleIdleHits', 'settleIdleTimeouts', 'shadowAudits', 'shadowMismatches',
  'shadowErrors', 'strongbackerHits', 'persistSkipped', 'activityExemptions', 'stallBurstExemptions',
  'exemptDenied', 'dumpAbsorbDenied', 'burstSellDenied', 'sellDrivenDenied', 'dumpRatioDenied',
  'burstBundleDenied', 'ultraCheatDenied', 'activityCheatDenied', 'marketResets',
  'resetInsufficientRejects', 'actFrontNoted', 'actFrontJoined', 'actFrontTimeouts',
  'actFrontRouted', 'factorJudged', 'actFrontFactorJudged', 'factorErrors',
];

function statsSnapshot(svc) {
  const out = {};
  for (const k of STATS_ALL_KEYS) {
    const v = svc.stats[k];
    out[k] = Array.isArray(v) ? v : (v && typeof v === 'object' ? { ...v } : v);
  }
  return out;
}

// ───────────────────────── 用例工厂（来自仓库测试构造 / spec §3.6/§10） ─────────────────────────

function zerodayData() {
  return REQ('scripts/cheat-detection/fixtures/zeroday-66.json');
}

function golden42Data() {
  return REQ('scripts/cheat-detection/data/cheat-grade-golden-42.json');
}

// C 夹具：router 伪钱包 / outlier 双口径 / 证据洞
function microCFixture() {
  const wB = '0xbbbb000000000000000000000000000000000002';
  const rows = [
    mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { trader: ROUTER, sender: null }),
    mkRow(12, 101, 1, 'buy', 0.2, 1e-9, { trader: ROUTER, sender: null }),
    mkRow(14, 102, 1, 'buy', 0.2, 1.2e-9, { trader: ROUTER, sender: null }),
    mkRow(20, 103, 1, 'buy', 0.3, 1.1e-9, { trader: ROUTER, sender: wB }),
    mkRow(30, 104, 1, 'buy', 0.5, 1.5e-9),
    mkRow(40, 105, 1, 'sell', 0.1, 9.9e-7, { outlier: true }),
    mkRow(50, 106, 1, 'buy', 0.1, 2.0e-9),
  ];
  return { rows, meta: MICRO_META };
}

function router15Rows() {
  const rows = [];
  for (let i = 0; i < 15; i++) {
    rows.push(mkRow(10 + i, 100 + i, 1, 'buy', 0.1, 1e-9,
      i < 3 ? { trader: ROUTER_B, sender: null } : {}));
  }
  return rows;
}

function washRowsFixture() {
  const rows = [];
  let wblk = 600, wlog = 0;
  const wpush = (type, bnb, wallet) => {
    rows.push(mkRow(100 + wlog, wblk, wlog++, type, bnb, 1e-9, { trader: wallet, sender: wallet }));
  };
  wpush('sell', 0.1, '0xw1'); wpush('buy', 0.1005, '0xw2');
  wblk += 1;
  wpush('sell', 0.2, '0xw1'); wpush('buy', 0.202, '0xw3');
  wblk += 1;
  wpush('sell', 0.3, '0xw1'); wpush('buy', 0.29, '0xw4');
  wblk += 1;
  wpush('sell', 0.5, '0xw1'); wpush('buy', 0.0009, '0xw5');
  wblk += 1;
  wpush('sell', 0.399, '0xw6'); wpush('buy', 0.4, '0xw7');
  wblk += 1;
  wpush('sell', 0.1, '0xw8'); wpush('sell', 0.1, '0xw9'); wpush('buy', 0.101, '0xwA');
  return rows;
}

// burst 合成 8 行（钱包 d/e/f，spec §3.4.7 / QA 复现）
function burst8Rows() {
  const d = '0xdddd0000000000000000000000000000000000d1';
  const e = '0xeeee0000000000000000000000000000000000e1';
  const f = '0xffff0000000000000000000000000000000000f1';
  const rows = [];
  const push = (sec, type, bnb, wallet, opts = {}) => {
    rows.push(mkRow(sec, 1000 + rows.length, 0, type, bnb, opts.price ?? 1e-9,
      { trader: wallet, sender: wallet, tok: opts.tok, outlier: opts.outlier }));
  };
  push(0, 'buy', 0.2, d);
  push(10, 'buy', 0.2, e);
  push(20, 'buy', 0.2, f);
  push(60, 'buy', 0.5, d);
  push(61, 'buy', 0.4, e);
  push(62, 'sell', 0.1, f);
  push(64, 'buy', 0.1, f);
  push(70, 'buy', 0.05, d);
  return rows;
}

function nearDumpRows() {
  const rows = [];
  let blk = 10;
  // 4 卖方各卖 0.2 同块 10（lastDt=12）；后续块 11 买 0.02 + 块 12 买 0.03
  const sellers = ['0xaa01', '0xaa02', '0xaa03', '0xaa04'];
  for (let i = 0; i < 4; i++) {
    rows.push(mkRow(10 + (i === 3 ? 2 : 0), blk, i, 'sell', 0.2, 1e-9, { trader: sellers[i], sender: sellers[i] }));
  }
  rows.push(mkRow(18, 11, 0, 'buy', 0.02, 1e-9, { trader: '0xbb01', sender: '0xbb01' }));
  rows.push(mkRow(20, 12, 0, 'buy', 0.03, 1e-9, { trader: '0xbb02', sender: '0xbb02' }));
  return rows;
}

function postStallRows() {
  const rows = [];
  // 前段 + 350s gap 后段 3 买 0.2（wallet c2/c3/b1 各一）
  rows.push(mkRow(0, 100, 0, 'buy', 0.1, 1e-9, { trader: '0xaa01', sender: '0xaa01' }));
  rows.push(mkRow(5, 101, 0, 'buy', 0.1, 1e-9, { trader: '0xb1', sender: '0xb1' }));
  rows.push(mkRow(360, 500, 0, 'buy', 0.2, 1e-9, { trader: '0xc2', sender: '0xc2' }));
  rows.push(mkRow(361, 501, 0, 'buy', 0.2, 1e-9, { trader: '0xc3', sender: '0xc3' }));
  rows.push(mkRow(363, 502, 0, 'buy', 0.2, 1e-9, { trader: '0xb1', sender: '0xb1' }));
  return rows;
}

function c71aRows() {
  // 0xc71a 复刻（burst 出口孤笔）
  let b9 = 9000, l9 = 0;
  const m9 = (sec, type, bnb) => mkRow(sec, b9++, l9++, type, bnb, 1e-9);
  return [
    m9(0, 'buy', 0.37), m9(0, 'buy', 0.31), m9(3, 'sell', 0.29),
    m9(25, 'buy', 0.10), m9(26, 'buy', 0.079), m9(26, 'buy', 0.0396), m9(26, 'buy', 0.0544), m9(26, 'buy', 0.0782),
    m9(59, 'buy', 0.10),
    m9(65, 'buy', 0.13), m9(65, 'buy', 0.0994), m9(69, 'buy', 0.099),
    m9(77, 'buy', 0.0994), m9(78, 'sell', 0.0605), m9(82, 'sell', 0.435),
  ].map((r, i) => ({ ...r, sender_address: `0xg9${i}${'0'.repeat(36)}`.slice(0, 42) }));
}

function pumpStableLinearRows() {
  // t=0..40 步 10s，价 1e-9*exp(0.1*i)，买 0.1
  const rows = [];
  for (let i = 0; i < 5; i++) {
    rows.push(mkRow(i * 10, 700 + i, 0, 'buy', 0.1, 1e-9 * Math.exp(0.1 * i),
      { trader: `0xps0${i}`, sender: `0xps0${i}` }));
  }
  return rows;
}

function cD410Rows() {
  const rows = [];
  let blk = 100;
  const push = (sec, type, bnb, wallet) => {
    rows.push(mkRow(sec, blk++, 0, type, bnb, 1e-9, { trader: wallet, sender: wallet, tok: 1e6 }));
  };
  for (let i = 0; i < 15; i++) push(0, 'buy', 0.01, `0xcd410w${String(i).padStart(2, '0')}${'0'.repeat(29)}`);
  push(100, 'buy', 0.03, `0xcd410w20${'0'.repeat(30)}`);
  push(161, 'buy', 0.1, `0xcd410w21${'0'.repeat(30)}`);
  push(162, 'sell', 0.4, `0xcd410w22${'0'.repeat(30)}`);
  return rows;
}
const CD410_META = {
  address: '0xcd410token', symbol: 'CD410', name: 'CD410', platform: 'flap',
  quoteToken: null, createdAt: AT(0), creatorAddress: null, totalSupply: 1e9,
};

// 答案工厂（真 Jev 答案形状；用于 mapper / service v1 Jev stub，零网络）
const PH_LEVELS = ['none', 'weak', 'moderate', 'strong'];
const ACT_LEVELS = ['low', 'mid', 'high', 'ultra'];
function choiceProb(bucket, domain, p = 0.7) {
  const rest = (1 - p) / Math.max(1, domain.length - 1);
  return { type: 'choice', choice: bucket, probabilities: Object.fromEntries(domain.map((b) => [b, b === bucket ? p : rest])) };
}
function phAns(bucket, p = 0.6) { return choiceProb(bucket, PH_LEVELS, p); }
function actAns(bucket, p = 0.7) { return choiceProb(bucket, ACT_LEVELS, p); }
function sbwAns(bucket, p = 0.72) { return choiceProb(bucket, ['none', 'burst'], p); }

function mkAnswers(over = {}) {
  return {
    equal_amount_split: phAns('none'),
    coordinated_sell_back: phAns('none'),
    sell_dispersion: phAns('none'),
    stall_burst_wave: sbwAns('none'),
    amount_tiering: phAns('none'),
    same_block_buy_wave: phAns('none'),
    insider_supply_sell: phAns('none'),
    slow_grind_pump: phAns('none'),
    wash_pair: phAns('none'),
    activity_level: actAns('mid'),
    ...over,
  };
}

// 9 tick 基底（6 买 3 卖；买<15 → routerEntryBuyPct null，minTicks=6 过闸）
function flowTicks(n = 9) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const isBuy = i % 3 !== 2;
    rows.push(mkRow(i * 2, 100 + Math.floor(i / 2), i % 2,
      isBuy ? 'buy' : 'sell', isBuy ? 0.1 : 0.11, 1e-9,
      { trader: `0xflow${i}`, sender: `0xflow${i}`, tok: isBuy ? 1000 : null }));
  }
  return rows;
}
const FLOW_META = { symbol: 'FLOW', name: 'Flow', platform: 'flap', createdAtMs: T0_MS, totalSupply: 1e9, creatorAddress: null };

// ───────────────────────── OP 实现 ─────────────────────────

const OPS = {
  // ══════════ snapshot ══════════
  'snapshot.constants': async () => {
    const { SN } = mods();
    const it = instr().snapshot;
    const all = { ...it.__internal };
    // 导出常量（21 个）
    const exportedConst = {};
    for (const k of Object.keys(SN)) if (typeof SN[k] === 'number') exportedConst[k] = SN[k];
    // build 完整 38 常量表（按源码顺序）
    const order = [
      'EQUAL_AMOUNT_ROUND', 'EQUAL_AMOUNT_MIN_BNB', 'SAME_BLOCK_CLUSTER_MIN', 'EXACT_EQUAL_BLOCK_MIN_WALLETS',
      'EQUAL_BAND_PCT', 'CHURN_WINDOW_SEC', 'ACTIVITY_LOW_TPM', 'ACTIVITY_HIGH_TPM', 'ACTIVITY_ULTRA_TPM',
      'ACTIVITY_DUST_AVG_BNB', 'ACTIVITY_LONG_GAP_SEC', 'ACTIVITY_IDLE_GAP_SEC', 'ACTIVITY_BUCKET_SEC',
      'ACTIVITY_CV_MIN_BUCKETS', 'ACTIVITY_UNEVEN_CV', 'PUMP_DUMP_MIN_PCT', 'PUMP_DUMP_SIGMA_MULT',
      'NEAR_SEG_SEC', 'NEAR_PRE_BG_SEC', 'NEAR_PRE_WALLET_DUST_BNB', 'ROUTER_ENTRY_MIN_BUYS',
      'NEAR_DUMP_MIN_SELLERS', 'NEAR_DUMP_MIN_SELL_BNB', 'NEAR_DUMP_NEAR_SEC', 'BURST_WAVE_SEC',
      'BURST_STALL_GAP_SEC', 'BURST_SEG_SEARCH_SEC', 'BURST_BUNDLE_WALLET_DUST_BNB', 'BURST_SCAN_DUST_BNB',
      'BURST_WAVE_TAIL_GAP_SEC', 'SPIKE_SEC', 'SPIKE_CLUSTER_GAP_SEC', 'POST_STALL_GAP_SEC',
      'PUMP_STABLE_R2', 'PUMP_STABLE_MIN_POINTS', 'FAMOUS_FOLLOW_WINDOW_SEC', 'FAMOUS_DOM_HIGH_PCT', 'FAMOUS_DOM_MID_PCT',
    ];
    const values = {};
    for (const k of order) {
      if (Object.prototype.hasOwnProperty.call(SN, k)) values[k] = SN[k];
      else if (Object.prototype.hasOwnProperty.call(all, k)) values[k] = all[k];
      else throw new Error('missing snapshot constant ' + k);
    }
    return {
      exportKeys: Object.keys(SN),
      exportTypes: Object.fromEntries(Object.keys(SN).map((k) => [k, typeof SN[k]])),
      exportedConstCount: Object.keys(exportedConst).length,
      constants: values,
      constantOrder: order,
    };
  },
  'snapshot.walletOf': async (input) => mods().SN.walletOf(input.row),
  'snapshot.isRouterWallet': async (input) => mods().SN.isRouterWallet(input.wallet),
  'snapshot.loadFamousRoster': async () => {
    const r = mods().SN.loadFamousRoster();
    return r === null ? null : { size: r.size, isSet: r instanceof Set, set: r, first3: [...r].slice(0, 3) };
  },
  'snapshot.aggregateWallets': async (input) => mods().SN.aggregateWallets(input.ticks, input.tokenMeta),
  'snapshot.build': async (input) => {
    const opts = buildSnapOpts(input.options);
    return mods().SN.buildSnapshotFromRows(input.rows, input.tokenMeta, opts);
  },
  'snapshot.buildDerived': async (input) => {
    const opts = buildSnapOpts(input.options);
    return mods().SN.buildSnapshotFromRows(input.rows, input.tokenMeta, opts).derived;
  },
  'snapshot.keyOrders': async (input) => {
    const opts = buildSnapOpts(input.options);
    const snap = mods().SN.buildSnapshotFromRows(input.rows, input.tokenMeta, opts);
    return {
      snapshotKeys: Object.keys(snap),
      anchorKeys: Object.keys(snap.anchor),
      derivedKeys: Object.keys(snap.derived),
      derivedCount: Object.keys(snap.derived).length,
      tickKeys: snap.ticks.length ? Object.keys(snap.ticks[0]) : null,
      walletKeys: snap.wallets.length ? Object.keys(snap.wallets[0]) : null,
      tokenMetaKeys: Object.keys(snap.tokenMeta),
    };
  },
  'snapshot.computeDerived': async (input) => {
    const roster = Object.prototype.hasOwnProperty.call(input, 'famousRoster')
      ? (input.famousRoster === null ? null : new Set(input.famousRoster))
      : undefined;
    const snap = {
      tokenMeta: input.tokenMeta, anchor: { tickCount: input.anchorTickCount ?? (input.ticks ? input.ticks.length : 0) },
      capped: false, dtBase: 'created', ticks: input.ticks || [], wallets: input.wallets, derived: null,
    };
    return mods().SN.computeDerived(snap, roster);
  },
  'snapshot.countPumpDumps': async (input) => mods().SN.countPumpDumps(input.prices, input.opts),
  'snapshot.pickDerived': async (input) => {
    const snap = mods().SN.buildSnapshotFromRows(input.rows, input.tokenMeta, buildSnapOpts(input.options));
    const out = {};
    for (const k of input.keys) out[k] = snap.derived[k];
    return out;
  },
  'snapshot.routerEntryBoundary': async () => {
    const rows15 = router15Rows();
    const d15 = mods().SN.buildSnapshotFromRows(rows15, MICRO_META).derived;
    const d14 = mods().SN.buildSnapshotFromRows(rows15.slice(1), MICRO_META).derived;
    return {
      d15: { routerEntryBuyPct: d15.routerEntryBuyPct, routerBuyN: d15.routerBuyN, buyN: d15.buyN },
      d14: { routerEntryBuyPct: d14.routerEntryBuyPct, routerBuyN: d14.routerBuyN, buyN: d14.buyN },
    };
  },

  // ══════════ state builder ══════════
  'state.constants': async () => {
    const it = instr().state;
    const { SB } = mods();
    return {
      exportKeys: Object.keys(SB),
      constants: it.__consts,
      fmtNames: Object.keys(it.__fmt),
    };
  },
  'state.fmtTable': async (input) => {
    const fmt = instr().state.__fmt;
    return input.cases.map((c) => fmt[c.fn](c.value));
  },
  'state.build': async (input) => {
    const opts = buildSnapOpts(input.options);
    const snap = mods().SN.buildSnapshotFromRows(input.rows, input.tokenMeta, opts);
    return mods().SB.buildCheatState(snap);
  },
  'state.buildSnapshot': async (input) => mods().SB.buildCheatState(input.snapshot),
  'state.fmtSingle': async (input) => instr().state.__fmt[input.fn](input.value),

  // ══════════ mapper ══════════
  'mapper.constants': async () => {
    const { RM } = mods();
    const it = instr().mapper;
    return {
      exportKeys: Object.keys(RM),
      PHENOMENON_IDS: RM.PHENOMENON_IDS,
      EXT_PHENOMENON_IDS: RM.EXT_PHENOMENON_IDS,
      LEVEL_ORDER: RM.LEVEL_ORDER,
      ACTIVITY_LEVELS: RM.ACTIVITY_LEVELS,
      BUNDLED_LEVELS: RM.BUNDLED_LEVELS,
      STALL_BURST_LEVELS: RM.STALL_BURST_LEVELS,
      STALL_BURST_LEGACY_LEVELS: it.__internal.STALL_BURST_LEGACY_LEVELS,
    };
  },
  'mapper.buildObservation': async (input) => mods().RM.buildObservation(input.answers, input.anchors),
  'mapper.keyOrders': async (input) => {
    const obs = mods().RM.buildObservation(input.answers, input.anchors);
    return {
      topKeys: Object.keys(obs),
      phenomenaKeys: Object.keys(obs.phenomena),
      extLevelsKeys: Object.keys(obs.extLevels),
      anchorsKeys: Object.keys(obs.anchors),
      anchorsCount: Object.keys(obs.anchors).length,
    };
  },
  'mapper.readActivityLevel': async (input) => mods().RM.readActivityLevel(input.answers),
  'mapper.readStallBurst': async (input) => mods().RM.readStallBurst(input.answers),
  'mapper.readPhenomenon': async (input) => mods().RM.readPhenomenon(input.answers, input.id),
  'mapper.anchorHelpers': async (input) => {
    const it = instr().mapper.__internal;
    const out = {};
    for (const [k, v] of Object.entries(input.anchors || {})) {
      out[k] = { pct: it._anchorPct(input.anchors, k), num: it._anchorNum(input.anchors, k) };
    }
    return out;
  },

  // ══════════ grade ══════════
  'grade.constants': async () => {
    const { GR } = mods();
    return {
      exportKeys: Object.keys(GR),
      CHEAT_GRADE_RULES_VERSION: GR.CHEAT_GRADE_RULES_VERSION,
      CHEAT_RULESET_IDS: GR.CHEAT_RULESET_IDS,
      MAIN_IDS: GR.MAIN_IDS,
      CHEAT_LEVEL_SCORES: GR.CHEAT_LEVEL_SCORES,
      STRONGBACKER_RULE_VERSION: GR.STRONGBACKER_RULE_VERSION,
      STRONGBACKER_RULE: GR.STRONGBACKER_RULE,
    };
  },
  'grade.scoreLevel': async (input) => {
    const { GR } = mods();
    const map = typeof input.map === 'string' ? GR.CHEAT_LEVEL_SCORES[input.map] : input.map;
    return GR.scoreLevel(map, input.value);
  },
  'grade.gradeObservation': async (input) => mods().GR.gradeObservation(input.observation, input.extras),
  'grade.levelsFromObservation': async (input) => mods().GR.levelsFromObservation(input.observation, input.extras),
  'grade.levelsShapes': async (input) => {
    const r = mods().GR.levelsFromObservation(input.observation, input.extras);
    const inChecks = {};
    for (const k of input.probeKeys || []) inChecks[k] = Object.prototype.hasOwnProperty.call(r.anchors, k);
    return {
      levels: r.levels,
      buckets: r.buckets,
      anchors: r.anchors,
      levelsKeys: Object.keys(r.levels),
      bucketsKeys: Object.keys(r.buckets),
      anchorsKeys: Object.keys(r.anchors),
      anchorsCount: Object.keys(r.anchors).length,
      inChecks,
    };
  },
  'grade.strongbackerShapeHit': async (input) => mods().GR.strongbackerShapeHit(input.derived),
  'grade.golden42Case': async (input) => {
    const { GR } = mods();
    const r = GR.gradeObservation(input.observation, input.extras);
    return { caseId: input.caseId, expect: input.expect, got: r };
  },
  'grade.golden42Summary': async (input) => {
    const { GR } = mods();
    const dist = {};
    const diffs = [];
    let agree = 0;
    const rulesetAgree = {};
    for (const rs of GR.CHEAT_RULESET_IDS) rulesetAgree[rs] = 0;
    for (const c of input.cases) {
      const r = GR.gradeObservation(c.observation, c.extras || {});
      dist[c.expect] = (dist[c.expect] || 0) + 1;
      if (r.grade === c.expect) agree++;
      else diffs.push({ caseId: c.caseId, expect: c.expect, got: r.grade });
      for (const rs of GR.CHEAT_RULESET_IDS) {
        const rr = GR.gradeObservation(c.observation, { ...(c.extras || {}), ruleset: rs });
        if (rr.grade === c.expect) rulesetAgree[rs]++;
      }
    }
    return { total: input.cases.length, agree, diffs, expectDist: dist, rulesetAgree };
  },

  // ══════════ shadow judge ══════════
  'shadow.constants': async () => {
    const { SJ } = mods();
    const out = { exportKeys: Object.keys(SJ) };
    for (const k of Object.keys(SJ)) if (typeof SJ[k] !== 'function') out[k] = SJ[k];
    return out;
  },
  'shadow.judgeWashPairLevel': async (input) => mods().SJ.judgeWashPairLevel(input.derived),
  'shadow.judgeInsiderLevel': async (input) => mods().SJ.judgeInsiderLevel(input.derived),
  'shadow.judgeCodeLevels': async (input) => mods().SJ.judgeCodeLevels(input.derived),

  // ══════════ service：配置 / 常量 / 纯函数 ══════════
  'svc.defaults': async () => {
    const { CS } = mods();
    const it = instr().service;
    const svc = new CS.CheatCheckService({}, null, {});
    return {
      defaults: CS.CHEAT_CHECK_DEFAULTS,
      exportKeys: Object.keys(CS),
      internalConfig: {
        ACTIVITY_EXEMPT_DOMAIN: it.__internal.ACTIVITY_EXEMPT_DOMAIN,
        DUMP_RATIO_MIN_SELLERS: it.__internal.DUMP_RATIO_MIN_SELLERS,
        DUMP_LOW_ABSORPTION_RATIO: it.__internal.DUMP_LOW_ABSORPTION_RATIO,
        BURST_BUNDLE_MIN_WALLETS: it.__internal.BURST_BUNDLE_MIN_WALLETS,
        SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN: it.__internal.SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN,
        SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN: it.__internal.SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN,
        SELL_DRIVEN_EXIT_SELL_BUY_RATIO: it.__internal.SELL_DRIVEN_EXIT_SELL_BUY_RATIO,
        TICK_SELECT_COLUMNS: it.__internal.TICK_SELECT_COLUMNS,
      },
      statsKeys: Object.keys(svc.stats),
      defaultStats: statsSnapshot(svc),
    };
  },
  'svc.parseActivityExemptLevels': async (input) => {
    const p = instr().service.__internal.parseActivityExemptLevels;
    const s = p(input.value);
    return { isSet: s instanceof Set, values: [...s], size: s.size };
  },
  'svc.config': async (input) => {
    const logger = mkCaptureLogger();
    const svc = makeService(input, logger);
    return {
      enabled: svc.enabled,
      factorMode: svc.factorMode,
      alwaysRecheck: svc.alwaysRecheck,
      version: svc._version,
      internals: {
        _enabled: svc._enabled,
        _timeoutMs: svc._timeoutMs,
        _settleDelayMs: svc._settleDelayMs,
        _minTicks: svc._minTicks,
        _failCooldownMs: svc._failCooldownMs,
        _pullLimit: svc._pullLimit,
        _headLimit: svc._headLimit,
        _gateAwaitMs: svc._gateAwaitMs,
        _activityExemptLevels: [...svc._activityExemptLevels],
        _gateActStageCold: svc._gateActStageCold,
        _alwaysRecheck: svc._alwaysRecheck,
        _settleFlushMs: svc._settleFlushMs,
        _auditShadow: svc._auditShadow,
        _persist: svc._persist,
        _factorMode: svc._factorMode,
      },
    };
  },
  'svc.isActivityExempt': async (input) => {
    const svc = makeService(input);
    return svc._isActivityExempt(input.bucket);
  },
  'svc.isStallBurstExempt': async (input) => {
    const svc = makeService(input);
    return svc._isStallBurstExempt(input.levels, input.anchors);
  },
  'svc.exemptDeniedReason': async (input) => {
    const svc = makeService(input);
    return svc._exemptDeniedReason(input.levels, input.anchors);
  },
  'svc.isCheatBurstExempt': async (input) => {
    const svc = makeService(input);
    return svc._isCheatBurstExempt(input.levels, input.anchors);
  },
  'svc.isCheatExemptEligible': async (input) => {
    const svc = makeService(input);
    return svc._isCheatExemptEligible(input.bucket, input.levels, input.anchors);
  },
  'svc.applyActivityExempt': async (input) => {
    const logger = mkCaptureLogger();
    const svc = makeService(input, logger);
    const before = svc.stats.activityExemptions;
    const res = svc._applyActivityExempt(clonePlain(input.res));
    return {
      res,
      stats: {
        activityExemptions: svc.stats.activityExemptions,
        stallBurstExemptions: svc.stats.stallBurstExemptions,
        exemptDenied: svc.stats.exemptDenied,
        dumpAbsorbDenied: svc.stats.dumpAbsorbDenied,
        dumpRatioDenied: svc.stats.dumpRatioDenied,
        burstSellDenied: svc.stats.burstSellDenied,
        sellDrivenDenied: svc.stats.sellDrivenDenied,
        burstBundleDenied: svc.stats.burstBundleDenied,
        ultraCheatDenied: svc.stats.ultraCheatDenied,
        activityCheatDenied: svc.stats.activityCheatDenied,
      },
      granted: svc.stats.activityExemptions - before,
    };
  },
  'svc.cd410DualPath': async (input) => {
    // 真实 JS：18 行 → snapshot.derived → full 90 anchors / 57 levels → 双路径 _applyActivityExempt
    const { SN, RM, GR } = mods();
    const meta = input.tokenMeta || CD410_META;
    const rows = input.rows || cD410Rows();
    const derived = SN.buildSnapshotFromRows(rows, meta, input.options ? buildSnapOpts(input.options) : {}).derived;
    const answers = input.answers || mkAnswers();
    // full 90 anchors：mapper 直接吃 derived 关键四锚 + 常规锁源（raw observation → 90 键）
    const obs90 = RM.buildObservation(answers, {
      burstPreSegBnbPerMin: derived.burstPreSegBnbPerMin,
      burstPreSegTicksPerMin: derived.burstPreSegTicksPerMin,
      burstExitSegBuyBnb: derived.burstExitSegBuyBnb,
      burstExitSegSellBnb: derived.burstExitSegSellBnb,
      burstExitSegSellPct: derived.burstExitSegSellPct,
      ...(input.extraAnchors || {}),
    });
    const lv = GR.levelsFromObservation(obs90, {});
    // service 端到端形状：返回 anchors 来自 levelsFromObservation（57 键）
    const res57 = {
      status: 'analyzed', grade: 'unhealthy',
      reasons: [{ level: 'unhealthy', code: 'N_no_retail_entry0.0' }],
      buckets: { ...lv.buckets, activityLevel: 'high' },
      levels: lv.levels, anchors: lv.anchors,
    };
    const res90 = { ...res57, anchors: obs90.anchors };
    const svc57 = makeService(input);
    const direct57 = svc57._applyActivityExempt(clonePlain(res57));
    const svc90 = makeService(input);
    const direct90 = svc90._applyActivityExempt(clonePlain(res90));
    return {
      derivedPick: {
        buyN: derived.buyN, sellN: derived.sellN, routerEntryBuyPct: derived.routerEntryBuyPct,
        burstPreSegTicksPerMin: derived.burstPreSegTicksPerMin, burstPreSegBnbPerMin: derived.burstPreSegBnbPerMin,
        burstExitSegBuyBnb: derived.burstExitSegBuyBnb, burstExitSegSellBnb: derived.burstExitSegSellBnb,
        burstExitSegSellPct: derived.burstExitSegSellPct, burstLastGapSec: derived.burstLastGapSec,
        activityLevel: derived.activityLevel, athVsLaunchPct: derived.athVsLaunchPct,
      },
      obs90HasPreSeg: {
        burstPreSegBnbPerMin: Object.prototype.hasOwnProperty.call(obs90.anchors, 'burstPreSegBnbPerMin'),
        burstPreSegTicksPerMin: Object.prototype.hasOwnProperty.call(obs90.anchors, 'burstPreSegTicksPerMin'),
      },
      lv57HasPreSeg: {
        burstPreSegBnbPerMin: Object.prototype.hasOwnProperty.call(lv.anchors, 'burstPreSegBnbPerMin'),
        burstPreSegTicksPerMin: Object.prototype.hasOwnProperty.call(lv.anchors, 'burstPreSegTicksPerMin'),
      },
      service57: direct57,
      full90: direct90,
    };
  },
  'svc.cd410ServiceEndToEndJsOnly': async (input) => {
    // Jev v1 端到端（stub LLM answers；jsOnly：状态机不迁）
    const rows = input.rows || cD410Rows();
    const meta = input.tokenMeta || CD410_META;
    const db = makeDb({ rows });
    const logger = mkCaptureLogger();
    const answers = input.answers || mkAnswers({ activity_level: actAns('high') });
    let askCount = 0;
    const llm = {
      JevClient: { ask: async () => { askCount++; return { answers, model: 'stub', usage: null }; } },
      buildCheatQuestions: () => [],
      CHEAT_QUESTIONS_VERSION: 'stub-v',
    };
    const { CheatCheckService } = mods().CS;
    const svc = new CheatCheckService({ enabled: true, settleDelayMs: 0, gate: { activityExemptLevels: ['high'] } }, logger, {
      dbClient: db.client, loadLlm: async () => llm, now: () => FROZEN_NOW_MS,
    });
    return runAutoFlatten(async () => {
      const r = await svc.gateBuyPoint(CD410_META.address, { symbol: 'CD410', platform: 'flap', createdAtMs: T0_MS, totalSupply: 1e9 }, { experimentId: 'e1' }, {});
      return {
        result: r,
        anchorsHasPreSeg: {
          burstPreSegBnbPerMin: r.anchors ? Object.prototype.hasOwnProperty.call(r.anchors, 'burstPreSegBnbPerMin') : null,
          burstPreSegTicksPerMin: r.anchors ? Object.prototype.hasOwnProperty.call(r.anchors, 'burstPreSegTicksPerMin') : null,
        },
        statsPick: svcStatsPick(svc, ['analyzed', 'activityExemptions', 'sellDrivenDenied', 'errors']),
        asks: askCount,
        inserts: db.state.inserts.length,
      };
    });
  },

  // ══════════ service v2：factor gate / AF ══════════
  'svc.v2.gate': async (input) => {
    const logger = mkCaptureLogger();
    const svc = makeService(input, logger);
    const calls = input.calls || [];
    const results = [];
    for (const c of calls) {
      results.push(await svc.gateBuyPoint(c.tokenAddress, c.tokenMeta || {}, c.context || {}, c.opts || {}));
    }
    return {
      results,
      stats: input.statsKeys ? svcStatsPick(svc, input.statsKeys) : statsSnapshot(svc),
      stateSizes: {
        _lastGrade: svc._lastGrade.size, _bootstrapped: svc._bootstrapped.size,
        _inflight: svc._inflight.size, _actFrontInflight: svc._actFrontInflight.size,
        _failUntil: svc._failUntil.size, _gateBlocked: svc._gateBlocked.size,
        _gateUnhealthyGrades: svc._gateUnhealthyGrades.size, _strongbackerLike: svc._strongbackerLike.size,
      },
      logs: logger.logs,
    };
  },
  'svc.v2.evaluateActFront': async (input) => {
    const logger = mkCaptureLogger();
    const calls = input.calls || [];
    return runAutoFlatten(async (ft) => {
      const svc = makeService(input, logger);
      const results = [];
      for (const c of calls) {
        results.push(await svc.evaluateActFront(c.tokenAddress, c.tokenMeta || {}, c.context || {}, c.opts || {}));
      }
      return {
        results,
        stats: svcStatsPick(svc, ['actFrontNoted', 'actFrontFactorJudged', 'actFrontRouted', 'errors', 'cooldownSkipped', 'skippedInsufficientTicks', 'analyzed']),
        waits: ft.fired.slice(),
        stateSizes: { _actFrontInflight: svc._actFrontInflight.size, _inflight: svc._inflight.size },
        pullArgs: svc.__pullArgs,
        dbQueries: svc.__db ? svc.__db.state.queries : [],
        logs: logger.logs,
      };
    });
  },
  'svc.v2.actFrontFromPrebuilt': async (input) => {
    const logger = mkCaptureLogger();
    const svc = makeService(input, logger);
    const res = svc._actFrontFactorFromPrebuilt(clonePlain(input.prebuilt));
    return {
      result: res,
      stats: svcStatsPick(svc, ['actFrontNoted', 'actFrontFactorJudged', 'actFrontRouted', 'errors', 'skippedInsufficientTicks']),
      logs: logger.logs.filter((l) => l.level === 'warn'),
    };
  },
  'svc.v2.actFrontChain': async (input) => {
    const logger = mkCaptureLogger();
    return runAutoFlatten(async (ft) => {
      const svc = makeService(input, logger);
      const res = await svc._actFrontFactorChain(input.tokenAddress, input.tokenMeta || {}, input.context || {}, input.opts || {});
      return {
        result: res,
        stats: svcStatsPick(svc, ['actFrontNoted', 'actFrontFactorJudged', 'actFrontRouted', 'errors', 'cooldownSkipped', 'skippedInsufficientTicks']),
        waits: ft.fired.slice(),
        pullArgs: svc.__pullArgs,
        dbQueries: svc.__db ? svc.__db.state.queries : [],
        logs: logger.logs,
      };
    });
  },
  'svc.v2.engineAfHook': async (input) => {
    // 真实 AbstractTradingEngine.prototype._actFrontGateEvaluate + fake this（不构造引擎）
    const { ATE } = mods();
    const logger = mkCaptureLogger();
    const metadataCalls = [];
    const statusCalls = [];
    const ctxCalls = [];
    let svc = null;
    if (input.serviceSpec) {
      if (input.serviceSpec.monkey) {
        const { CheatCheckService } = mods().CS;
        const base = new CheatCheckService(
          { enabled: input.serviceSpec.enabled !== false },
          logger,
          { factorMode: input.serviceSpec.factorMode === true },
        );
        base.evaluateActFront = async (tokenAddress, meta, context, opts) => {
          ctxCalls.push({ tokenAddress, meta, context, opts });
          if (input.serviceSpec.monkey.throw) throw errSpecToError(input.serviceSpec.monkey.throw);
          return clonePlain(input.serviceSpec.monkey.result);
        };
        svc = base;
      } else {
        svc = makeService({ config: input.config || {}, depsSpec: input.depsSpec || {} }, logger);
      }
    }
    const fakeThis = {
      _actFrontGateEnabled: input._actFrontGateEnabled,
      _cheatCheckService: svc,
      _experimentId: input.experimentId || 'exp-1',
      _cheatGateAwaitMs: input.cheatGateAwaitMs !== undefined ? input.cheatGateAwaitMs : 15000,
      logger,
      _updateSignalMetadata: async (signalId, meta) => {
        metadataCalls.push({ signalId, meta: clonePlain(meta) });
        if (input.metaUpdateThrow) throw new Error(input.metaUpdateThrow);
      },
      _updateSignalStatus: async (signalId, status, info) => {
        statusCalls.push({ signalId, status, info: clonePlain(info) });
      },
    };
    const result = await ATE.prototype._actFrontGateEvaluate.call(
      fakeThis, input.tokenAddress, input.token || {}, input.faState || null, input.signalId === undefined ? null : input.signalId, input.ctx || {},
    );
    return { result, metadataCalls, statusCalls, ctxCalls };
  },
  'svc.v2.engineCheatFactorHook': async (input) => {
    const { ATE } = mods();
    const logger = mkCaptureLogger();
    const metadataCalls = [];
    const statusCalls = [];
    let svc;
    if (input.serviceSpec && input.serviceSpec.monkey) {
      svc = {
        gateBuyPoint: async (tokenAddress, meta, context, opts) => {
          if (input.serviceSpec.monkey.throw) throw errSpecToError(input.serviceSpec.monkey.throw);
          return clonePlain(input.serviceSpec.monkey.result);
        },
      };
    } else {
      svc = makeService({ config: input.config || {}, depsSpec: input.depsSpec || {} }, logger);
    }
    const fakeThis = {
      _cheatCheckService: svc,
      _experimentId: input.experimentId || 'exp-1',
      logger,
      _cheatGateInfo: (res) => require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js')).cheatGateInfo(res),
      _updateSignalMetadata: async (signalId, meta) => { metadataCalls.push({ signalId, meta: clonePlain(meta) }); },
      _updateSignalStatus: async (signalId, status, info) => { statusCalls.push({ signalId, status, info: clonePlain(info) }); },
    };
    const result = await ATE.prototype._cheatGateFactorEvaluate.call(
      fakeThis, input.tokenAddress, input.token || {}, input.signalId === undefined ? null : input.signalId,
    );
    return { result, metadataCalls, statusCalls };
  },
  'svc.v2.cheatBurstForBp': async (input) => {
    const { ATE } = mods();
    return ATE.prototype._cheatBurstForBp.call({}, input.cheatInfo);
  },
  'svc.v2.faProjectionSource': async (input) => {
    // service 返回的 57-key levels/anchors 直接喂 engine._cheatBurstForBp + FA 投影键来源统计
    const { ATE, FA } = mods();
    const { RM, GR } = mods();
    const obs = RM.buildObservation(input.answers || mkAnswers(), input.anchors90 || {});
    const lv = GR.levelsFromObservation(obs, {});
    const cheatInfo = { status: 'analyzed', grade: 'healthy', levels: lv.levels, buckets: lv.buckets, anchors: lv.anchors };
    const burstForBp = ATE.prototype._cheatBurstForBp.call({}, cheatInfo);
    const fa = new FA({}, null);
    const keys = [...fa.getFactorKeys()];
    const cheatKeys = keys.filter((k) => k.startsWith('cheat') || k === 'bpHolderConcentration' || k === 'preCheatResult' || k === 'priceBackToAlmostLaunch').sort();
    const cheatStar = keys.filter((k) => k.startsWith('cheat')).sort();
    return {
      levelsFromObservationMeta: { levelsKeys: Object.keys(lv.levels), anchorsKeys: Object.keys(lv.anchors) },
      burstForBp,
      cheatKeysCount: cheatKeys.length,
      cheatKeys,
      cheatStarCount: cheatStar.length,
      rosterKeys: keys.filter((k) => k === 'cheatCrewBuyBnb' || k === 'cheatCrewWallets').sort(),
    };
  },

  // ══════════ service：active DB I/O 纯核 ══════════
  'svc.pull.memHit': async (input) => {
    const logger = mkCaptureLogger();
    return runAutoFlatten(async (ft) => {
      const svc = makeService(input, logger);
      const res = await svc._pullTicks(input.token, input.anchorMs === undefined ? null : input.anchorMs);
      return {
        result: res,
        pullArgs: svc.__pullArgs,
        waits: ft.fired.slice(),
        dbQueries: svc.__db ? svc.__db.state.queries : [],
      };
    });
  },
  'svc.pull.memMiss': async (input) => {
    const logger = mkCaptureLogger();
    return runAutoFlatten(async (ft) => {
      const svc = makeService(input, logger);
      const res = await svc._pullTicks(input.token, input.anchorMs === undefined ? null : input.anchorMs);
      return {
        result: res,
        pullArgs: svc.__pullArgs,
        waits: ft.fired.slice(),
        dbQueries: svc.__db ? svc.__db.state.queries : [],
        logs: logger.logs,
      };
    });
  },
  'svc.pull.noMem': async (input) => {
    const logger = mkCaptureLogger();
    return runAutoFlatten(async (ft) => {
      const svc = makeService(input, logger);
      const res = await svc._pullTicks(input.token, input.anchorMs === undefined ? null : input.anchorMs);
      return {
        result: res,
        waits: ft.fired.slice(),
        dbQueries: svc.__db ? svc.__db.state.queries : [],
      };
    });
  },
  'svc.pull.pullTicksDb': async (input) => {
    const logger = mkCaptureLogger();
    const svc = makeService(input, logger);
    const res = await svc._pullTicksDb(input.token, input.anchorMs === undefined ? null : input.anchorMs);
    return {
      result: res,
      dbQueries: svc.__db ? svc.__db.state.queries : [],
    };
  },
  'svc.pull.watermark': async (input) => {
    const svc = makeService(input);
    return svc._watermarkOf(input.rows);
  },
  'svc.pull.latestQuoteToken': async (input) => {
    const svc = makeService(input);
    return svc._latestQuoteToken(input.rows);
  },
  'svc.shadowAudit': async (input) => {
    const logger = mkCaptureLogger();
    return runAutoFlatten(async (ft) => {
      const svc = makeService(input, logger);
      await svc._shadowAudit(input.token, clonePlain(input.memPull));
      return {
        stats: svcStatsPick(svc, ['shadowAudits', 'shadowMismatches', 'shadowErrors']),
        waits: ft.fired.slice(),
        dbQueries: svc.__db ? svc.__db.state.queries : [],
        warnings: logger.logs.filter((l) => l.level === 'warn'),
      };
    });
  },
  'svc.normalizeMeta': async (input) => {
    const svc = makeService(input);
    return svc._normalizeMeta(input.token, input.tokenMeta, input.pull, input.createMeta === undefined ? null : input.createMeta);
  },
  'svc.loadCreateMeta': async (input) => {
    const logger = mkCaptureLogger();
    const svc = makeService(input, logger);
    const before = svc._createMetaCache === undefined ? null : 'map';
    const results = [];
    const n = input.calls || 1;
    for (let i = 0; i < n; i++) results.push(await svc._loadCreateMeta(input.token));
    return {
      results,
      cacheBefore: before,
      cacheAfter: svc._createMetaCache ? svc._createMetaCache.size : null,
      dbQueries: svc.__db ? svc.__db.state.queries : [],
      logs: logger.logs,
    };
  },
  'svc.writeRow': async (input) => {
    const logger = mkCaptureLogger();
    const svc = makeService(input, logger);
    const calls = input.calls || [];
    for (const c of calls) {
      await svc._writeRow(c.token, c.meta, c.pull, c.mapped, c.raw === undefined ? null : c.raw, c.context || {}, c.derived || {});
    }
    return {
      inserts: svc.__db ? clonePlain(svc.__db.state.inserts) : [],
      insertCount: svc.__db ? svc.__db.state.inserts.length : 0,
      statsPick: svcStatsPick(svc, ['rowsWritten', 'writeFailed', 'persistSkipped']),
      version: svc._version,
      promptWrittenSize: svc._promptWritten.size,
      logs: logger.logs,
    };
  },

  // ══════════ service：Jev v1 状态机（jsOnly：不迁；参考 oracle） ══════════
  'svc.bootstrapHistory': async (input) => {
    const logger = mkCaptureLogger();
    return runAutoFlatten(async () => {
      const svc = makeService(input, logger);
      await svc._bootstrapHistory(input.token);
      const lgEntries = [...svc._lastGrade.entries()].map(([k, v]) => [k, {
        grade: v.grade, reasons: v.reasons, version: v.version, ruleset: v.ruleset,
        unhealthyGrades: v.unhealthyGrades, levels: v.levels, buckets: v.buckets, anchors: v.anchors,
      }]);
      return {
        blocked: [...svc._gateBlocked],
        unhealthyGrades: [...svc._gateUnhealthyGrades.entries()],
        lastGrade: Object.fromEntries(lgEntries),
        bootstrapped: [...svc._bootstrapped],
        dbQueries: svc.__db ? svc.__db.state.queries : [],
      };
    });
  },
  'svc.flow': async (input) => {
    // Jev v1 状态机场景（jsOnly）：healthy sticky / unhealthy 重判 / cheat 拉黑 / forceRecheck 翻案 /
    // recheckUnhealthy=false 粘滞 / alwaysRecheck / awaitMs+late / inflight join / bootstrap 恢复 /
    // fail 冷却 / timeout / minTicks。
    const scenario = input.scenario;
    const logger = mkCaptureLogger();
    const { CheatCheckService } = mods().CS;
    const token = input.token || '0xtokflow';

    function mkStubSvc(opts) {
      const db = makeDb({ rows: opts.rows || flowTicks(), bootstrapRows: opts.bootstrapRows || [] });
      const state = { askCount: 0, answers: opts.answers || mkAnswers(), ask: opts.ask || null };
      const llm = {
        JevClient: {
          ask: async () => {
            state.askCount++;
            if (state.ask) return state.ask(state);
            return { answers: state.answers, model: 'stub', usage: null };
          },
        },
        buildCheatQuestions: () => [],
        CHEAT_QUESTIONS_VERSION: opts.llmVersion || 'stub-v',
      };
      const cfg = Object.assign({
        enabled: true, settleDelayMs: 0,
        ...(opts.config || {}),
      }, opts.config || {});
      const svc = new CheatCheckService(cfg, logger, {
        dbClient: db.client,
        loadLlm: async () => llm,
        now: () => FROZEN_NOW_MS,
        ...(opts.deps || {}),
      });
      return { svc, db, state };
    }

    if (scenario === 'healthySticky') {
      return runAutoFlatten(async () => {
        const { svc, db, state } = mkStubSvc({ answers: mkAnswers() });
        const r1 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        const r2 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        return {
          r1, r2,
          asks: state.askCount, inserts: db.state.inserts.length,
          stats: svcStatsPick(svc, ['analyzed', 'stickyReused', 'gateGraded', 'rowsWritten', 'errors']),
        };
      });
    }
    if (scenario === 'unhealthyReanalyses') {
      return runAutoFlatten(async () => {
        const { svc, db, state } = mkStubSvc({ answers: mkAnswers({ activity_level: actAns('low') }) });
        const r1 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        const r2 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        return {
          r1, r2,
          asks: state.askCount, inserts: db.state.inserts.length,
          isBlocked: svc.isGateBlocked(token),
          unhealthyGrades: [...svc._gateUnhealthyGrades.entries()],
          stats: svcStatsPick(svc, ['analyzed', 'stickyReused', 'gateGraded', 'rowsWritten']),
        };
      });
    }
    if (scenario === 'cheatBlocked') {
      return runAutoFlatten(async () => {
        const answersCheat = mkAnswers({ equal_amount_split: phAns('strong') });
        const { svc, db, state } = mkStubSvc({ answers: answersCheat });
        const r1 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        const r2 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        return {
          r1, r2,
          asks: state.askCount, inserts: db.state.inserts.length,
          isBlocked: svc.isGateBlocked(token),
          stats: svcStatsPick(svc, ['analyzed', 'gateBlockedHits', 'gateGraded', 'stickyReused']),
        };
      });
    }
    if (scenario === 'forceRecheckUnblock') {
      return runAutoFlatten(async () => {
        const state = { askCount: 0, phase: 0 };
        const cheatAns = mkAnswers({ equal_amount_split: phAns('strong') });
        const healthyAns = mkAnswers();
        const db = makeDb({ rows: flowTicks() });
        const llm = {
          JevClient: { ask: async () => { state.askCount++; return { answers: state.phase === 0 ? cheatAns : healthyAns, model: 'stub', usage: null }; } },
          buildCheatQuestions: () => [], CHEAT_QUESTIONS_VERSION: 'stub-v',
        };
        const svc = new CheatCheckService({ enabled: true, settleDelayMs: 0 }, logger, {
          dbClient: db.client, loadLlm: async () => llm, now: () => FROZEN_NOW_MS,
        });
        const r1 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        state.phase = 1;
        const r2 = await svc.gateBuyPoint(token, FLOW_META, {}, { forceRecheck: true });
        return {
          r1, r2, asks: state.askCount, inserts: db.state.inserts.length,
          isBlockedAfter: svc.isGateBlocked(token),
          stats: svcStatsPick(svc, ['analyzed', 'forceRechecks', 'unblocked', 'gateBlockedHits', 'gateGraded']),
        };
      });
    }
    if (scenario === 'recheckUnhealthyFalse') {
      return runAutoFlatten(async () => {
        const { svc, db, state } = mkStubSvc({ answers: mkAnswers({ activity_level: actAns('low') }) });
        const r1 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        const r2 = await svc.gateBuyPoint(token, FLOW_META, {}, { recheckUnhealthy: false });
        return {
          r1, r2, asks: state.askCount, inserts: db.state.inserts.length,
          stats: svcStatsPick(svc, ['analyzed', 'stickyReused', 'gateGraded']),
        };
      });
    }
    if (scenario === 'alwaysRecheck') {
      return runAutoFlatten(async () => {
        const { svc, db, state } = mkStubSvc({ answers: mkAnswers(), config: { gate: { alwaysRecheck: true } } });
        const r1 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        const r2 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        return {
          r1, r2, asks: state.askCount, inserts: db.state.inserts.length,
          stats: svcStatsPick(svc, ['analyzed', 'alwaysRechecks', 'forceRechecks', 'stickyReused', 'gateGraded']),
        };
      });
    }
    if (scenario === 'minTicks') {
      return runAutoFlatten(async () => {
        const { svc, db, state } = mkStubSvc({ rows: flowTicks(4) });
        const r = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        return {
          r, asks: state.askCount, inserts: db.state.inserts.length,
          stats: svcStatsPick(svc, ['analyzed', 'skippedInsufficientTicks', 'gateGraded']),
        };
      });
    }
    if (scenario === 'failCooldown') {
      return runAutoFlatten(async () => {
        const state = { askCount: 0 };
        const db = makeDb({ rows: flowTicks() });
        const llm = {
          JevClient: { ask: async () => { state.askCount++; throw new Error('jev boom'); } },
          buildCheatQuestions: () => [], CHEAT_QUESTIONS_VERSION: 'stub-v',
        };
        const svc = new CheatCheckService({ enabled: true, settleDelayMs: 0, failCooldownMs: 10000 }, logger, {
          dbClient: db.client, loadLlm: async () => llm, now: () => FROZEN_NOW_MS,
        });
        const r1 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        const r2 = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        return {
          r1, r2, asks: state.askCount,
          inserts: clonePlain(db.state.inserts.map((row) => ({ verdict: row.verdict, fail_reason: row.fail_reason }))),
          stats: svcStatsPick(svc, ['analyzed', 'errors', 'cooldownSkipped', 'rowsWritten', 'gateGraded']),
        };
      });
    }
    if (scenario === 'awaitMsLate') {
      // 手动驱动 fake timers：awaitMs 先到 → timeout_fail_open + late；随后 ask 解析 → late 结果
      const ft = installFakeTimers();
      try {
        let resolveAsk = null;
        let askCount = 0;
        const db = makeDb({ rows: flowTicks() });
        const llm = {
          JevClient: { ask: () => { askCount++; return new Promise((r) => { resolveAsk = r; }); } },
          buildCheatQuestions: () => [], CHEAT_QUESTIONS_VERSION: 'stub-v',
        };
        const svc = new CheatCheckService({ enabled: true, settleDelayMs: 0, gate: { awaitMs: 50 } }, logger, {
          dbClient: db.client, loadLlm: async () => llm, now: () => FROZEN_NOW_MS,
        });
        const p = svc.gateBuyPoint(token, FLOW_META, {}, {});
        // 推进直到 ask 被调用（链挂起在 ask 上）
        for (let i = 0; i < 100; i++) {
          await flushMicrotasks(20);
          if (resolveAsk) break;
          const t = ft.takeNext();
          if (t) t.fn(...t.args);
        }
        // 触发 awaitMs 定时器（50ms）
        const t50 = ft.takeMs(50);
        if (!t50) throw new Error('awaitMs timer not found; pending=' + JSON.stringify(ft.pending.map((x) => x.ms)));
        t50.fn(...t50.args);
        const r = await p;
        // 现在解析 Jev ask → late 完成
        resolveAsk({ answers: mkAnswers(), model: 'stub', usage: null });
        const lateRes = await r.late;
        // 清掉剩余 timer（如 timeoutMs）
        ft.pending.length = 0;
        return {
          r: { status: r.status, grade: r.grade, strongbackerLike: r.strongbackerLike, hasLate: r.late !== undefined && r.late !== null, lateIsPromise: r.late instanceof Promise },
          lateRes,
          asks: askCount,
          inserts: db.state.inserts.length,
          stats: svcStatsPick(svc, ['gateTimeouts', 'analyzed', 'timeouts', 'rowsWritten', 'gateGraded']),
        };
      } finally {
        ft.restore();
      }
    }
    if (scenario === 'inflightJoin') {
      const ft = installFakeTimers();
      try {
        let resolveAsk = null;
        let askCount = 0;
        const db = makeDb({ rows: flowTicks() });
        const llm = {
          JevClient: { ask: () => { askCount++; return new Promise((r) => { resolveAsk = r; }); } },
          buildCheatQuestions: () => [], CHEAT_QUESTIONS_VERSION: 'stub-v',
        };
        const svc = new CheatCheckService({ enabled: true, settleDelayMs: 0, gate: { awaitMs: 5000 } }, logger, {
          dbClient: db.client, loadLlm: async () => llm, now: () => FROZEN_NOW_MS,
        });
        const p1 = svc.gateBuyPoint(token, FLOW_META, {}, {});
        for (let i = 0; i < 100; i++) {
          await flushMicrotasks(20);
          if (resolveAsk) break;
          const t = ft.takeNext();
          if (t) t.fn(...t.args);
        }
        if (!resolveAsk) throw new Error('ask not reached');
        const p2 = svc.gateBuyPoint(token, FLOW_META, {}, {});
        await flushMicrotasks(20);
        const joined = svc.stats.inflightJoined;
        resolveAsk({ answers: mkAnswers(), model: 'stub', usage: null });
        const [r1, r2] = await Promise.all([p1, p2]);
        ft.pending.length = 0;
        return {
          r1, r2, asks: askCount, joined,
          inflightSizeAfter: svc._inflight.size,
          inserts: db.state.inserts.length,
          stats: svcStatsPick(svc, ['analyzed', 'inflightJoined', 'gateGraded', 'rowsWritten']),
        };
      } finally {
        ft.restore();
      }
    }
    if (scenario === 'timeout') {
      const ft = installFakeTimers();
      try {
        const db = makeDb({ rows: flowTicks() });
        const llm = {
          JevClient: { ask: () => new Promise(() => {}) },
          buildCheatQuestions: () => [], CHEAT_QUESTIONS_VERSION: 'stub-v',
        };
        const svc = new CheatCheckService({ enabled: true, settleDelayMs: 0, timeoutMs: 100, gate: { awaitMs: 5000 } }, logger, {
          dbClient: db.client, loadLlm: async () => llm, now: () => FROZEN_NOW_MS,
        });
        const p = svc.gateBuyPoint(token, FLOW_META, {}, {});
        for (let i = 0; i < 200; i++) {
          await flushMicrotasks(20);
          const t = ft.takeMs(100);
          if (t) { t.fn(...t.args); break; }
          const t2 = ft.takeNext();
          if (t2) t2.fn(...t2.args);
        }
        // 等待 timeout 行落库后的结果
        let done = false, r;
        for (let i = 0; i < 100 && !done; i++) {
          await flushMicrotasks(20);
          const t = ft.pending.find((x) => x.ms === 100);
          if (t) { const tt = ft.takeMs(100); tt.fn(...tt.args); }
          if (svc.stats.timeouts > 0 && db.state.inserts.length > 0) { done = true; }
        }
        // Promise.race with awaitMs 5000: chain resolves after timeout → resolve p
        {
          const t50 = ft.takeMs(5000);
          if (t50) t50.fn(...t50.args);
        }
        for (let i = 0; i < 200 && !done; i++) {
          await flushMicrotasks(20);
          if (svc.stats.timeouts > 0 && db.state.inserts.length > 0) { done = true; break; }
          const t = ft.pending.find((x) => x.ms === 100);
          if (t) { const tt = ft.takeMs(100); tt.fn(...tt.args); }
        }
        r = await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout op hung')), 1000))]);
        ft.pending.length = 0;
        return {
          r,
          inserts: clonePlain(db.state.inserts.map((row) => ({ verdict: row.verdict, fail_reason: row.fail_reason }))),
          stats: svcStatsPick(svc, ['timeouts', 'analyzed', 'rowsWritten', 'cooldownSkipped', 'gateGraded']),
        };
      } finally {
        ft.restore();
      }
    }
    if (scenario === 'bootstrapHealthy' || scenario === 'bootstrapCheat' || scenario === 'bootstrapUnhealthy') {
      return runAutoFlatten(async () => {
        const lg = {
          levels: { equalAmountSplit: 0 }, buckets: { activityLevel: 'mid' }, anchors: { sameBlockHoldPct: 10 },
        };
        let digest;
        if (scenario === 'bootstrapHealthy') {
          digest = { grade: 'healthy', gradeReasons: [], gradeVersion: 'G24', ...lg };
        } else if (scenario === 'bootstrapCheat') {
          digest = { grade: 'cheat', gradeReasons: [{ level: 'cheat', code: 'A_strong:equal_amount_split' }], gradeVersion: 'G24', ...lg };
        } else {
          digest = { grade: 'unhealthy', gradeReasons: [{ level: 'unhealthy', code: 'E_low_activity' }], gradeVersion: 'G24', ...lg };
        }
        const bootstrapRows = [{ verdict: 'observed', analyzed_at: '2026-10-30T00:00:00Z', snapshot_digest: digest }];
        const { svc, db, state } = mkStubSvc({ answers: mkAnswers(), bootstrapRows });
        const r = await svc.gateBuyPoint(token, FLOW_META, {}, {});
        return {
          r,
          asks: state.askCount, inserts: db.state.inserts.length,
          isBlocked: svc.isGateBlocked(token),
          unhealthyGrades: [...svc._gateUnhealthyGrades.entries()],
          lastGradeKeys: [...svc._lastGrade.keys()],
          stats: svcStatsPick(svc, ['analyzed', 'stickyBootstrapped', 'stickyReused', 'gateBlockedHits', 'gateGraded']),
        };
      });
    }
    throw new Error('unknown flow scenario ' + scenario);
  },

  // ══════════ FA projection ══════════
  'fa.buildWithCheat': async (input) => {
    const { FA } = mods();
    const T0 = 1700000000000;
    const fa = new FA({}, null);
    const token = input.token || '0xround';
    fa.registerToken(token, { createdAtMs: T0, totalSupply: 1e9, symbol: 'TST' });
    fa.processTick({
      token_address: token, trade_type: 'buy', trader_address: '0xtrader1',
      price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 0.01, token_amount: 2e6,
      block_number: 40000001, timestamp: T0 + 1000, tx_hash: '0xtx1', log_index: 0,
      price_outlier: false, platform: 'fourmeme',
    }, { emitFactors: false });
    if (input.cheatFactors !== null && input.cheatFactors !== undefined) {
      FA.setCheatFactors(token, clonePlain(input.cheatFactors));
    } else {
      FA.clearCheatFactors(token);
    }
    const fm = fa.buildFactorMap(token, T0 + 2000);
    const keys = input.keys || [
      'cheatGrade', 'cheatUnhealthyGrades', 'cheatBlocked', 'cheatWashPairCodeLevel', 'cheatInsiderSupplyCodeLevel',
      'cheatEqualAmountSplit', 'cheatCoordinatedSellBack', 'cheatCreatorFrontRun', 'cheatSellDispersion',
      'cheatStallBurstWave', 'cheatAmountTiering', 'cheatSameBlockBuyWave', 'cheatInsiderSupplySell',
      'cheatSlowGrindPump', 'cheatWashPair', 'cheatHoldingsBalance', 'cheatBurstSpikeConcentration',
      'cheatStrongBackerPressure', 'cheatActivityLevel', 'cheatBundledDominance', 'cheatAbnormalBehaviorRatio',
      'cheatSameBlockHoldPct', 'cheatEqualBandHoldPct', 'cheatSameBlockHoldCircPct', 'cheatEqualBandHoldCircPct',
      'cheatBuyerWalletCount', 'cheatWashPairCount', 'cheatWashPairSellPct', 'cheatWashPairBuyPct',
      'cheatTop1HoldSupplyPct', 'cheatTop1HoldCircPct', 'cheatTop2HoldSupplyPct', 'cheatTop1Top2HoldSupplyPct',
      'cheatTop1Top2FirstBuyGapSec', 'cheatClusterHoldSupplyPct', 'cheatT1PlusClusterSupplyPct',
      'cheatBurstMaxGapSec', 'cheatBurstWaveBuyBnb', 'cheatBurstWaveWallets', 'cheatNoBuySellPct',
      'cheatInsiderSellPct', 'cheatInsiderSellBuyPct', 'cheatInsiderSellWallets',
      'cheatNoBuySellWalletsExCreator', 'cheatNoBuySellVolumePctExCreator',
      'cheatSpikeBuyPctInBurst', 'cheatSpikeHoldPctAll', 'cheatAnchorBuySellRatio',
      'cheatExactEqualBlockBuyPct', 'cheatMaxBlockBuyCount', 'cheatMaxBlockBuyPct', 'cheatMaxBlockPreGapSec',
      'cheatSameAmountWalletPct', 'cheatCreatorPeakHoldSupplyPct', 'cheatRouterEntryBuyPct',
      'cheatStrongbackerLike', 'bpHolderConcentration', 'preCheatResult', 'priceBackToAlmostLaunch',
    ];
    const present = keys.filter((k) => Object.prototype.hasOwnProperty.call(fm, k));
    const values = {};
    for (const k of keys) values[k] = fm[k];
    FA.clearCheatFactors(token);
    return { presentKeys: present, values, keyCount: keys.length, presentCount: present.length };
  },
  'fa.buildWithServiceProjection': async (input) => {
    // 真实链路：answers+anchors90 → buildObservation → levelsFromObservation(57 键) → setCheatFactors → buildFactorMap
    const { FA, RM, GR } = mods();
    const obs = RM.buildObservation(input.answers || mkAnswers(), input.anchors90 || {});
    const lv = GR.levelsFromObservation(obs, {});
    const T0 = 1700000000000;
    const fa = new FA({}, null);
    const token = input.token || '0xround';
    fa.registerToken(token, { createdAtMs: T0, totalSupply: 1e9, symbol: 'TST' });
    fa.processTick({
      token_address: token, trade_type: 'buy', trader_address: '0xtrader1',
      price_bnb: 5e-9, price_usd: 3e-6, bnb_amount: 0.01, token_amount: 2e6,
      block_number: 40000001, timestamp: T0 + 1000, tx_hash: '0xtx1', log_index: 0,
      price_outlier: false, platform: 'fourmeme',
    }, { emitFactors: false });
    FA.setCheatFactors(token, {
      grade: input.grade || 'healthy', unhealthyGrades: input.unhealthyGrades ?? 0, blocked: input.blocked === true,
      levels: lv.levels, buckets: lv.buckets, anchors: lv.anchors,
      ...(input.codeLevels !== undefined ? { codeLevels: clonePlain(input.codeLevels) } : {}),
      strongbackerLike: input.strongbackerLike ?? 0,
    });
    const fm = fa.buildFactorMap(token, T0 + 2000);
    const pick = (k) => fm[k];
    const out = {
      lv57Anchors: lv.anchors,
      levelKeys: Object.keys(lv.levels),
      anchorKeys: Object.keys(lv.anchors),
      cheatGrade: pick('cheatGrade'),
      cheatUnhealthyGrades: pick('cheatUnhealthyGrades'),
      cheatBlocked: pick('cheatBlocked'),
      cheatWashPairCodeLevel: pick('cheatWashPairCodeLevel'),
      cheatInsiderSupplyCodeLevel: pick('cheatInsiderSupplyCodeLevel'),
      bpHolderConcentration: pick('bpHolderConcentration'),
      cheatRouterEntryBuyPct: pick('cheatRouterEntryBuyPct'),
      cheatTop1Top2HoldCircPct: pick('cheatTop1Top2HoldCircPct'),
      cheatWashPairCount: pick('cheatWashPairCount'),
      cheatBurstMaxGapSec: pick('cheatBurstMaxGapSec'),
      cheatNoBuySellPct: pick('cheatNoBuySellPct'),
      preCheatResult: pick('preCheatResult'),
      priceBackToAlmostLaunch: pick('priceBackToAlmostLaunch'),
      hasRouterKeyInAnchors: Object.prototype.hasOwnProperty.call(lv.anchors, 'routerEntryBuyPct'),
      hasPosHolderKeyInAnchors: Object.prototype.hasOwnProperty.call(lv.anchors, 'posHolderCount'),
    };
    FA.clearCheatFactors(token);
    return out;
  },
  'fa.preCheatAlmostLaunch': async (input) => {
    const { FA, LP } = mods();
    const FM = LP.FOURMEME_LAUNCH_PRICE_BNB;
    const T0 = 1700000000000;
    const fa = new FA({}, null);
    const token = '0xrl2';
    fa.registerToken(token, { createdAtMs: T0, totalSupply: 1e9, symbol: 'RL2' });
    const tick = (price, txh, ts, logIdx) => fa.processTick({
      token_address: token, trade_type: 'buy', trader_address: '0xt1',
      price_bnb: price, price_usd: price * 600, bnb_amount: 0.01, token_amount: 2e6,
      block_number: 40000002, timestamp: ts, tx_hash: txh, log_index: logIdx,
      price_outlier: false, platform: 'fourmeme',
    }, { emitFactors: false });
    const steps = [];
    FA.clearCheatGatePriceAnchor(token);
    FA.clearCheatFactors(token);
    tick(FM, '0xrl-t1', T0 + 1000, 0);
    tick(FM * 1.6, '0xrl-t2', T0 + 2000, 1);
    const fmA = fa.buildFactorMap(token, T0 + 2100);
    steps.push({ step: 'no_anchor_after_60pct', currentVsLaunchPct: fmA.currentVsLaunchPct, preCheatResult: fmA.preCheatResult, priceBackToAlmostLaunch: fmA.priceBackToAlmostLaunch });
    FA.markCheatGateEvaluated(token, 60);
    const fmB = fa.buildFactorMap(token, T0 + 2200);
    steps.push({ step: 'marked_at_60', preCheatResult: fmB.preCheatResult, priceBackToAlmostLaunch: fmB.priceBackToAlmostLaunch, anchor: clonePlain(FA.getCheatGatePriceAnchor(token)) });
    tick(FM * 1.08, '0xrl-t3', T0 + 3000, 2);
    const fmC = fa.buildFactorMap(token, T0 + 3100);
    steps.push({ step: 'dip_to_8pct', currentVsLaunchPct: fmC.currentVsLaunchPct, preCheatResult: fmC.preCheatResult, priceBackToAlmostLaunch: fmC.priceBackToAlmostLaunch });
    tick(FM * 1.6, '0xrl-t4', T0 + 4000, 3);
    FA.markCheatGateEvaluated(token, 60);
    const fmD = fa.buildFactorMap(token, T0 + 4100);
    steps.push({ step: 'remark_at_60', currentVsLaunchPct: fmD.currentVsLaunchPct, priceBackToAlmostLaunch: fmD.priceBackToAlmostLaunch, anchor: clonePlain(FA.getCheatGatePriceAnchor(token)) });
    // preCheatResult with a projected cheat grade
    FA.setCheatFactors(token, { grade: 'unhealthy', unhealthyGrades: 2, blocked: false, levels: {}, anchors: {} });
    const fmE = fa.buildFactorMap(token, T0 + 4200);
    steps.push({ step: 'projected_unhealthy', preCheatResult: fmE.preCheatResult, priceBackToAlmostLaunch: fmE.priceBackToAlmostLaunch });
    FA.clearCheatFactors(token);
    const fmF = fa.buildFactorMap(token, T0 + 4300);
    steps.push({ step: 'cleared', preCheatResult: fmF.preCheatResult, priceBackToAlmostLaunch: fmF.priceBackToAlmostLaunch });
    return { steps, anchorAfterClear: FA.getCheatGatePriceAnchor(token) };
  },
};

// ───────────────────────── OP catalog ─────────────────────────

const OP_CATALOG = {
  'snapshot.constants': '输出 cheat-snapshot 导出清单（28 项=7 函数+21 常量）+ 38 常量全表（instrumented 模块真值）。',
  'snapshot.walletOf': '输入 {row} → walletOf（sender_address || trader_address || null）。',
  'snapshot.isRouterWallet': '输入 {wallet} → isRouterWallet（9 址小写 Set.has）。',
  'snapshot.loadFamousRoster': '输出 loadFamousRoster() 的 {size,isSet,set,first3}（缺省名单文件；null=加载失败）。',
  'snapshot.aggregateWallets': '输入 {ticks,tokenMeta} → aggregateWallets（12 字段+buyBnb 降序稳定）。',
  'snapshot.build': '输入 {rows,tokenMeta,options?:{capped,anchorTickCount,famousRoster:array|null}} → buildSnapshotFromRows 全量快照。',
  'snapshot.buildDerived': '同上 → 仅 snapshot.derived（182 键）。',
  'snapshot.keyOrders': '输入 {rows,tokenMeta,options?} → snapshot/anchor/derived/ticks/wallets 键序与计数。',
  'snapshot.computeDerived': '输入 {ticks,tokenMeta,wallets?,famousRoster?} → computeDerived 直接调用。',
  'snapshot.countPumpDumps': '输入 {prices,opts?} → countPumpDumps。',
  'snapshot.pickDerived': '输入 {rows,tokenMeta,options?,keys[]} → buildSnapshotFromRows 后挑 derived 子集（按 keys 顺序）。',
  'snapshot.routerEntryBoundary': '固定 15/14 笔路由入口恰界探针 → {d15,d14}。',
  'state.constants': '输出 buildCheatState/MAX_STATE_CHARS 导出 + 内部常量 + 格式化函数名。',
  'state.fmtTable': '输入 {cases:[{fn,value}]} → 真实 fmtBnb/fmtBnbFine/fmtPrice/shortWallet/fmtDt 结果表。',
  'state.build': '输入 {rows,tokenMeta,options?} → buildCheatState(buildSnapshotFromRows(...)) 全量 {state,promptChars,truncated}。',
  'state.buildSnapshot': '输入 {snapshot} → buildCheatState(snapshot) 直接调用（校准 toFixed/TypeError 文案）。',
  'state.fmtSingle': '输入 {fn,value} → 真实 fmtBnb/fmtBnbFine/fmtPrice 单值（含 $jsThrow）。',
  'mapper.constants': '输出 cheat-result-mapper 导出清单/常量/id 域。',
  'mapper.buildObservation': '输入 {answers,anchors?} → buildObservation（strict 现象题/容缺 ext/90 anchors）。',
  'mapper.keyOrders': '输入 {answers,anchors?} → 顶层/子对象键序与 anchors 计数。',
  'mapper.readActivityLevel': '输入 {answers} → readActivityLevel。',
  'mapper.readStallBurst': '输入 {answers} → readStallBurst。',
  'mapper.readPhenomenon': '输入 {answers,id} → readPhenomenon。',
  'mapper.anchorHelpers': '输入 {anchors} → 对每键输出 {_anchorPct,_anchorNum} 双值。',
  'grade.constants': '输出 cheat-grade 导出清单/版本/规则集/MAIN_IDS/CHEAT_LEVEL_SCORES/STRONGBACKER_RULE。',
  'grade.scoreLevel': '输入 {map:\"grade\"|\"level\"|\"sbw\"|\"activity\"|\"dominance\" 或对象, value} → scoreLevel。',
  'grade.gradeObservation': '输入 {observation,extras?} → gradeObservation {grade,reasons,version}。',
  'grade.levelsFromObservation': '输入 {observation,extras?} → {levels,buckets,anchors}（57 键白名单）。',
  'grade.levelsShapes': '输入 {observation,extras?,probeKeys[]} → 三对象+键序/计数+probeKeys 的 hasOwnProperty（含 33 丢键缺席断言）。',
  'grade.strongbackerShapeHit': '输入 {derived} → strongbackerShapeHit。',
  'grade.golden42Case': '输入 {caseId,expect,observation,extras} → 单票 {caseId,expect,got}。',
  'grade.golden42Summary': '输入 {cases[]} → 42 票黄金集汇总 {total,agree,diffs,expectDist,rulesetAgree}。',
  'shadow.constants': '输出 cheat-shadow-judge 导出常量。',
  'shadow.judgeWashPairLevel': '输入 {derived} → judgeWashPairLevel。',
  'shadow.judgeInsiderLevel': '输入 {derived} → judgeInsiderLevel。',
  'shadow.judgeCodeLevels': '输入 {derived} → judgeCodeLevels。',
  'svc.defaults': '输出 CHEAT_CHECK_DEFAULTS/导出清单/内部常量/stats 全键与默认值。',
  'svc.parseActivityExemptLevels': '输入 {value} → parseActivityExemptLevels（Set 展平 + 非法 throw）。',
  'svc.config': '输入 {config,depsSpec?} → 构造字段与归一化内部值（含非法 activityExemptLevels 构造期 throw）。',
  'svc.isActivityExempt': '输入 {config,bucket} → _isActivityExempt。',
  'svc.isStallBurstExempt': '输入 {config,levels,anchors} → _isStallBurstExempt（含 CD398 流向腿）。',
  'svc.exemptDeniedReason': '输入 {config,levels,anchors} → _exemptDeniedReason（臂序 wash→dump→ratio→burstSell→bundle）。',
  'svc.isCheatBurstExempt': '输入 {config,levels,anchors} → _isCheatBurstExempt。',
  'svc.isCheatExemptEligible': '输入 {config,bucket,levels,anchors} → _isCheatExemptEligible。',
  'svc.applyActivityExempt': '输入 {config,res} → {res,stats,granted}（豁免/denied 矩阵含浮点边界）。',
  'svc.cd410DualPath': '输入 {rows?,tokenMeta?,answers?,extraAnchors?} → 18 行 derived + 57/90 双路 _applyActivityExempt（CD410 service 不可达锁）。',
  'svc.cd410ServiceEndToEndJsOnly': 'Jev v1 stub 端到端 gateBuyPoint（CD410 → healthy activity_high + anchors 无 burstPreSeg*）【jsOnly】。',
  'svc.v2.gate': '输入 {config,depsSpec:{factorMode,factorJudge,...},calls[]} → gateBuyPoint 结果序列+stats+进程状态尺寸。',
  'svc.v2.evaluateActFront': '输入 {config,depsSpec,calls[]} → evaluateActFront 结果序列+stats+路由计数+wait/DB。',
  'svc.v2.actFrontFromPrebuilt': '输入 {config,depsSpec,prebuilt} → _actFrontFactorFromPrebuilt 结果+stats+warn。',
  'svc.v2.actFrontChain': '输入 {config,depsSpec,tokenAddress,tokenMeta,context,opts} → _actFrontFactorChain 结果+stats+DB/pull 记录。',
  'svc.v2.engineAfHook': '输入 {serviceSpec,ctx,...} → AbstractTradingEngine.prototype._actFrontGateEvaluate（五出口形状）+metadata/status 记录。',
  'svc.v2.engineCheatFactorHook': '输入 {serviceSpec,...} → AbstractTradingEngine.prototype._cheatGateFactorEvaluate +metadata/status 记录。',
  'svc.v2.cheatBurstForBp': '输入 {cheatInfo} → engine._cheatBurstForBp（BP67 输入形状）。',
  'svc.v2.faProjectionSource': '输入 {answers?,anchors90?} → levelsFromObservation(57 键) → _cheatBurstForBp + getFactorKeys 作弊相关 61 键清单。',
  'svc.pull.memHit': '输入 {config,depsSpec:{pullTicks:\"hit\",mem,db},token,anchorMs} → _pullTicks mem hit 形状/等待/DB。',
  'svc.pull.memMiss': '输入 {config,depsSpec:{pullTicks:\"miss\",db},token,anchorMs} → mem miss 等待+回落 DB（anchorMs 透传）。',
  'svc.pull.noMem': '输入 {config,depsSpec:{db},token,anchorMs} → 无 pullTicks 直接 DB。',
  'svc.pull.pullTicksDb': '输入 {config,depsSpec:{db},token,anchorMs} → _pullTicksDb 结果+SQL 链式查询序列/错误 throw。',
  'svc.pull.watermark': '输入 {config,rows} → _watermarkOf。',
  'svc.pull.latestQuoteToken': '输入 {config,rows} → _latestQuoteToken。',
  'svc.shadowAudit': '输入 {config,depsSpec:{db},token,memPull} → _shadowAudit 对齐/digest 计数与 warning。',
  'svc.normalizeMeta': '输入 {config,token,tokenMeta,pull,createMeta} → _normalizeMeta（含非法 createdAtMs RangeError）。',
  'svc.loadCreateMeta': '输入 {config,depsSpec:{db:{events}},token,calls} → _loadCreateMeta 查询形状/缓存。',
  'svc.writeRow': '输入 {config,depsSpec,llmVersion?,calls[]} → _writeRow 落库行+digest 全键/首行 jev_prompt/persist:false。',
  'svc.bootstrapHistory': '输入 {config,depsSpec:{db:{bootstrapRows}},llmVersion,token} → _bootstrapHistory 恢复态【jsOnly】。',
  'svc.flow': '输入 {scenario,...} → Jev v1 状态机场景（sticky/blocked/forceRecheck/alwaysRecheck/awaitMs/late/inflight/timeout/cooldown/minTicks/bootstrap）【jsOnly】。',
  'fa.buildWithCheat': '输入 {cheatFactors,keys?} → 真实 FA register+processTick+setCheatFactors+buildFactorMap（作弊投影键出值/存在性）。',
  'fa.buildWithServiceProjection': '输入 {answers,anchors90,grade,...} → 真实 buildObservation → levelsFromObservation(57 键) → setCheatFactors → buildFactorMap（service 投影缺口全链）。',
  'fa.preCheatAlmostLaunch': 'CD381 preCheatResult/priceBackToAlmostLaunch/mark 重锚步骤序列（真实 FA）。',
};

// ───────────────────────── 执行 & 重放 ─────────────────────────

async function executeOp(op, input) {
  const fn = OPS[op];
  if (!fn) throw new Error(`unknown op: ${op}`);
  return fn(input === undefined ? {} : input);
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

module.exports = {
  ROOT, BASELINE_COMMIT, SPEC_REL, FROZEN_NOW_MS, codec,
  encode, decode, validateEncoded, sha256Hex, canonical,
  mods, executeOp, replayFixture, OP_CATALOG, statsSnapshot,
  // fixture 构造工具（录制脚本复用）
  T0_MS, AT, mkRow, MICRO_META, ROUTER, ROUTER_B,
  zerodayData, golden42Data, microCFixture, router15Rows, washRowsFixture, burst8Rows,
  nearDumpRows, postStallRows, c71aRows, pumpStableLinearRows, cD410Rows, CD410_META,
  PH_LEVELS, ACT_LEVELS, phAns, actAns, sbwAns, mkAnswers, flowTicks, FLOW_META,
  installFakeTimers, runWithAutoTimers,
};
