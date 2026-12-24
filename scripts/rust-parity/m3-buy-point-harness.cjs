'use strict';
/**
 * M3 buy-point-analysis（buy-point-snapshot / result-mapper / BuyPointCheckService /
 * participant-profile / prepareGateLayer / gate-layer BP 侧 / retained judges）JS oracle harness。
 *
 * 约定（与 M2 / T4 / m3-point-type / m3-tpa-sell 一致）：
 *   - 所有期望值来自真实 JS 模块执行（零 DB 零网络；注入 stub dbClient / pullTicks /
 *     arbBotWallets Set / 固定时钟 / 虚拟定时器 / 捕获 logger）。
 *   - 编码脚本：scripts/rust-parity/core-fixture-codec.cjs
 *     NaN/±Infinity/-0 → $jsNumber；undefined → $jsUndefined；Set → $jsSet；Map → $jsMap；
 *     Error → $jsThrow（name/message 逐字）；缺失键不出现（缺失 ≠ null）。
 *   - TZ=UTC；所有 service 路径显式注入固定时钟，禁止真墙钟。
 *   - CHIP_GATE_ENABLED=true oracle：内存替换单个字面行 + Module._compile（不改仓库 JS）。
 *   - 定时器：settleDelayMs>0 / legacy awaitMs 路径使用虚拟定时器（临时替换 global.setTimeout
 *     以 setImmediate 调度，测试作用域内还原，不改仓库 JS；fixture 元数据注明）。
 *   - prepareGateLayer / evaluateFactorBp 永远注入 stub dbClient，绝不接真 Supabase。
 */

process.env.TZ = 'UTC';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE_COMMIT = '093732b360a3301b47c136114567afcf3b8284df';
const SPEC_REL = 'docs/rust-migration/specs/richer-analysis/buy-point-analysis.md';
const FROZEN_NOW_MS = 1760000000000; // 2025-10-09T08:53:20Z（与其它 M3 harness 对齐）

const codec = require('./core-fixture-codec.cjs');
const { encode, decode, validateEncoded } = codec;

function sha256Hex(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const REQ = (rel) => require(path.join(ROOT, rel));

let M = null;
function mods() {
  if (M) return M;
  M = {
    SN: REQ('src/market-analysis/buy-point-snapshot.js'),
    MAP: REQ('src/market-analysis/buy-point-result-mapper.js'),
    SVC: REQ('src/market-analysis/BuyPointCheckService.js'),
    PP: REQ('src/market-analysis/participant-profile.js'),
    FR: REQ('src/market-analysis/factor-responders.js'),
    FP: REQ('src/market-analysis/factor-pre-buy-check.js'),
    GL: REQ('src/trading-engine/core/gate-layer.js'),
    PTR: REQ('src/market-analysis/point-type-router.js'),
    CS: REQ('src/market-analysis/cheat-snapshot.js'),
    MODREG: REQ('src/market-analysis/module-registry.js'),
  };
  return M;
}

/** CHIP_GATE_ENABLED=true 内存 oracle（读源码替换单行 + Module._compile；仓库文件不被触碰） */
const MAPPER_REL = 'src/market-analysis/buy-point-result-mapper.js';
const CHIP_SRC_LINE = 'const CHIP_GATE_ENABLED = false;';
const CHIP_ORACLE_LINE = 'const CHIP_GATE_ENABLED = true;';
let CHIP_ORACLE = null;
function loadChipOracle() {
  if (CHIP_ORACLE) return CHIP_ORACLE;
  const MAP = mods().MAP;
  const abs = path.join(ROOT, MAPPER_REL);
  const src = fs.readFileSync(abs, 'utf8');
  const shaBefore = sha256Hex(src);
  const hits = src.split(CHIP_SRC_LINE).length - 1;
  if (hits !== 1) throw new Error(`harness: CHIP_GATE_ENABLED 字面行应恰出现 1 次，实测 ${hits}`);
  const mutated = src.replace(CHIP_SRC_LINE, CHIP_ORACLE_LINE);
  const m = new Module(abs, module);
  m.filename = abs;
  m.paths = Module._nodeModulePaths(path.dirname(abs));
  m._compile(mutated, abs);
  const oracle = m.exports;
  if (oracle.CHIP_GATE_ENABLED !== true) throw new Error('harness: CHIP_GATE_ENABLED oracle 副本未置 true');
  if (MAP.CHIP_GATE_ENABLED !== false) throw new Error('harness: 原 mapper CHIP_GATE_ENABLED 被污染');
  if (sha256Hex(fs.readFileSync(abs, 'utf8')) !== shaBefore) throw new Error('harness: mapper 源文件被修改');
  CHIP_ORACLE = {
    oracle,
    originalFlag: MAP.CHIP_GATE_ENABLED,
    oracleFlag: oracle.CHIP_GATE_ENABLED,
    sourceLine: CHIP_SRC_LINE,
    replacementLine: CHIP_ORACLE_LINE,
    sourceLineSha256: sha256Hex(CHIP_SRC_LINE),
    replacementLineSha256: sha256Hex(CHIP_ORACLE_LINE),
    replacementTextSha256: sha256Hex(`${CHIP_SRC_LINE}\n->\n${CHIP_ORACLE_LINE}`),
    sourceSha256Before: shaBefore,
    sourceSha256After: sha256Hex(fs.readFileSync(abs, 'utf8')),
  };
  return CHIP_ORACLE;
}


/** Fresh BuyPointCheckService module with a stub-able `evaluateFactorPreBuyJudge` seam
 *  (module cache swap only during compile; real source never modified). */
function loadSvcWithJudgeStub() {
  const fpAbs = require.resolve(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
  const svcAbs = path.join(ROOT, 'src/market-analysis/BuyPointCheckService.js');
  const realFP = require(fpAbs);
  const capture = { calls: [], snapshots: [], mode: 'verdict', verdict: { pass: true, reason: 'ok', version: 'FP1' }, errorMessage: 'judge boom' };
  const stub = Object.assign({}, realFP, {
    evaluateFactorPreBuy: (snapshot, opts) => {
      capture.calls.push(opts);
      capture.snapshots.push(snapshot);
      if (capture.mode === 'throw') throw new Error(capture.errorMessage || 'judge boom');
      return capture.verdict;
    },
  });
  const prev = require.cache[fpAbs];
  require.cache[fpAbs] = { id: fpAbs, filename: fpAbs, loaded: true, exports: stub };
  let mod;
  try {
    const src = fs.readFileSync(svcAbs, 'utf8');
    mod = new Module(svcAbs, module);
    mod.filename = svcAbs;
    mod.paths = Module._nodeModulePaths(path.dirname(svcAbs));
    mod._compile(src, svcAbs);
  } finally {
    if (prev) require.cache[fpAbs] = prev; else delete require.cache[fpAbs];
  }
  return { SVC: mod.exports, capture };
}

function snapSummary(snap) {
  if (!snap) return null;
  const bd = snap.buyDerived || {};
  const cd = snap.cheatDerived || {};
  const w60 = bd.win && bd.win[60];
  return {
    tokenMeta: snap.tokenMeta,
    anchor: snap.anchor,
    capped: snap.capped,
    dtBase: snap.dtBase,
    ticks: (snap.ticks || []).map((t) => ({ dt: t.dt, side: t.side, bnb: t.bnb, tok: t.tok, priceBnb: t.priceBnb, wallet: t.wallet, block: t.block })),
    bd: {
      tokenAgeSec: bd.tokenAgeSec ?? null,
      spanSec: bd.spanSec ?? null,
      totalVolumeBnb: bd.totalVolumeBnb ?? null,
      holdersNow: bd.holdersNow ?? null,
      holdersDelta60: bd.holdersDelta60 ?? null,
      launchPriceBnb: bd.launchPriceBnb ?? null,
      currentVsLaunchPct: bd.currentVsLaunchPct ?? null,
      mcapBnb: bd.mcapBnb ?? null,
      firstBuyBnb: bd.firstBuyBnb ?? null,
      firstBuySharePct: bd.firstBuySharePct ?? null,
      firstBuyWallet: bd.firstBuyWallet ?? null,
      win60BuyBnb: w60 ? w60.buyBnb : null,
      win60SellBnb: w60 ? w60.sellBnb : null,
      arbBotHoldCircPct: bd.arbBotHoldCircPct ?? null,
      arbBotHolderN: bd.arbBotHolderN ?? null,
      oversellBnb: bd.oversellBnb ?? null,
      oversellerN: bd.oversellerN ?? null,
      famousFollowBnb: bd.famousTraces ? (bd.famousTraces.famousFollowBnb ?? null) : null,
    },
    cd: {
      totalBuyBnb: cd.totalBuyBnb ?? null,
      totalSellBnb: cd.totalSellBnb ?? null,
      buyN: cd.buyN ?? null,
      sellN: cd.sellN ?? null,
      activityLevel: cd.activityLevel ?? null,
      walletCount: cd.walletCount ?? null,
    },
    signalInfo: snap.signalInfo,
    cheatBurst: snap.cheatBurst,
  };
}

// ───────────────────────── 通用工具 ─────────────────────────

function sanitizeLogMsg(msg) {
  let s = String(msg);
  s = s.split(ROOT).join('<ROOT>');
  s = s.split(ROOT.replace(/\\/g, '/')).join('<ROOT>');
  s = s.replace(/\n\s+at .*/g, '');
  s = s.replace(/file:\/\/[^\s)]+/g, '<FILE>');
  s = s.replace(/\/Users\/[^\s)]+/g, '<PATH>');
  s = s.replace(/\/private\/var\/[^\s)]+/g, '<PATH>');
  return s;
}

function mkCaptureLogger() {
  const logs = [];
  const mk = (level) => (...args) => {
    const msg = args.map((a) => {
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch (_) { return String(a); }
    }).join(' ');
    logs.push({ level, msg: sanitizeLogMsg(msg) });
  };
  return { logs, info: mk('info'), warn: mk('warn'), error: mk('error'), debug: mk('debug') };
}

/**
 * 虚拟定时器：setTimeout 以 setImmediate 调度（微任务先于定时器触发）；
 * 用于 settleDelayMs>0 / legacy awaitMs 的确定性分支选择。测试作用域内还原。
 */
async function withVirtualTimers(fn) {
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const realSetImmediate = global.setImmediate;
  const realClearImmediate = global.clearImmediate;
  const pending = new Map(); // id → {id, cb, args, due}
  let seq = 0;
  let vnow = 0;
  let pumpHandle = null;
  const schedulePump = () => {
    if (pumpHandle !== null || pending.size === 0) return;
    pumpHandle = realSetImmediate(() => {
      pumpHandle = null;
      if (pending.size === 0) return;
      let minDue = Infinity;
      for (const t of pending.values()) if (t.due < minDue) minDue = t.due;
      if (minDue > vnow) vnow = minDue;
      const due = [...pending.values()].filter((t) => t.due <= vnow).sort((a, b) => a.id - b.id);
      for (const t of due) {
        if (!pending.has(t.id)) continue;
        pending.delete(t.id);
        t.cb(...t.args);
      }
      if (pending.size > 0) schedulePump();
    });
  };
  global.setTimeout = (cb, ms, ...args) => {
    const id = ++seq;
    const delay = Number.isFinite(Number(ms)) && Number(ms) > 0 ? Number(ms) : 0;
    pending.set(id, { id, cb, args, due: vnow + delay });
    schedulePump();
    return { __virtualTimer: id };
  };
  global.clearTimeout = (handle) => {
    if (!handle || handle.__virtualTimer === undefined) return;
    pending.delete(handle.__virtualTimer);
  };
  global.setImmediate = realSetImmediate;
  global.clearImmediate = realClearImmediate;
  try {
    return await fn();
  } finally {
    if (pumpHandle !== null) realClearImmediate(pumpHandle);
    pending.clear();
    global.setTimeout = realSetTimeout;
    global.clearTimeout = realClearTimeout;
    global.setImmediate = realSetImmediate;
    global.clearImmediate = realClearImmediate;
  }
}

/** 假 supabase 客户端（零网络）：支持链式 select/eq/in/gt/lte/order/limit + insert */
function makeDb(spec = {}) {
  const calls = {
    from: [], tableCounts: {}, queries: [], inCalls: [], inserts: [], orderCalls: [],
  };
  const tables = spec.tables || {};
  const profileRows = spec.profiles || (tables.gmgn_wallet_profiles && tables.gmgn_wallet_profiles.rows) || [];
  const tickRows = spec.ticksAsc || (tables.wss_price_ticks && tables.wss_price_ticks.rows) || [];
  const eventRows = spec.events || (tables.wss_events && tables.wss_events.rows) || [];
  if (spec.fromThrow) {
    return {
      calls,
      client: {
        get from() { throw new Error(spec.fromThrow === true ? 'DB_ACCESS: from() 被触碰（零 DB 红线）' : String(spec.fromThrow)); },
      },
      summary() { return { from: calls.from.slice(), tableCounts: { ...calls.tableCounts }, queries: calls.queries.slice(), inCalls: calls.inCalls.slice(), inserts: calls.inserts.slice(), insertsCount: calls.inserts.length }; },
    };
  }
  const client = {
    from(table) {
      calls.from.push(table);
      calls.tableCounts[table] = (calls.tableCounts[table] || 0) + 1;
      const q = {
        _table: table,
        _ops: [],
        _limit: null,
        _filters: [],
        select(cols) { q._ops.push({ op: 'select', cols }); return q; },
        eq(col, val) { q._ops.push({ op: 'eq', col, val }); q._filters.push({ op: 'eq', col, val }); return q; },
        lte(col, val) { q._ops.push({ op: 'lte', col, val }); q._filters.push({ op: 'lte', col, val }); return q; },
        gt(col, val) { q._ops.push({ op: 'gt', col, val }); q._filters.push({ op: 'gt', col, val }); return q; },
        in(col, vals) {
          q._ops.push({ op: 'in', col, vals });
          q._filters.push({ op: 'in', col, vals });
          calls.inCalls.push([table, col, Array.isArray(vals) ? vals.slice() : vals]);
          return q;
        },
        order(col, opts) {
          q._ops.push({ op: 'order', col, opts });
          q._order = q._order || [];
          q._order.push({ col, ascending: !(opts && opts.ascending === false) });
          calls.orderCalls.push([table, col, opts || null]);
          return q;
        },
        limit(n) { q._ops.push({ op: 'limit', n }); q._limit = n; return q; },
        insert(rows) {
          const arr = Array.isArray(rows) ? rows : [rows];
          calls.inserts.push({ table, rows: arr });
          if (spec.insertError) return Promise.resolve({ data: null, error: { message: String(spec.insertError) } });
          return Promise.resolve({ data: arr, error: null });
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve(q._run()).then(onFulfilled, onRejected);
        },
        _run() {
          calls.queries.push({ table, ops: q._ops.slice() });
          let rows;
          if (table === 'gmgn_wallet_profiles') {
            if (spec.profileError) return { data: null, error: { message: String(spec.profileError) } };
            rows = profileRows.slice();
          } else if (table === 'wss_price_ticks') {
            if (spec.ticksError) return { data: null, error: { message: String(spec.ticksError) } };
            rows = tickRows.slice();
          } else if (table === 'wss_events') {
            if (spec.eventsError) return { data: null, error: { message: String(spec.eventsError) } };
            rows = eventRows.slice();
          } else {
            rows = (tables[table] && tables[table].rows) ? tables[table].rows.slice() : [];
          }
          for (const f of q._filters) {
            if (f.op === 'eq') rows = rows.filter((r) => r && r[f.col] === f.val);
            else if (f.op === 'lte') {
              if (f.col === 'block_time') {
                const t = new Date(f.val).getTime();
                rows = rows.filter((r) => new Date(r.block_time).getTime() <= t);
              } else rows = rows.filter((r) => r && r[f.col] <= f.val);
            } else if (f.op === 'gt') rows = rows.filter((r) => r && r[f.col] > f.val);
            else if (f.op === 'in') rows = rows.filter((r) => r && f.vals.includes(r[f.col]));
          }
          if (q._order && q._order.length) {
            rows = rows.slice().sort((a, b) => {
              for (const o of q._order) {
                const av = a[o.col], bv = b[o.col];
                if (av === bv) continue;
                const cmp = av < bv ? -1 : 1;
                return o.ascending ? cmp : -cmp;
              }
              return 0;
            });
          }
          if (q._limit !== null && q._limit !== undefined) rows = rows.slice(0, q._limit);
          return { data: rows, error: null };
        },
      };
      return q;
    },
  };
  return {
    calls,
    client,
    summary() {
      return {
        from: calls.from.slice(),
        tableCounts: { ...calls.tableCounts },
        queries: calls.queries.slice(),
        inCalls: calls.inCalls.slice(),
        inserts: calls.inserts.slice(),
        insertsCount: calls.inserts.length,
      };
    },
  };
}

function buildPullFn(pullSpec, pullCalls) {
  const s = pullSpec || { mode: 'ok' };
  if (s.mode === 'absent') return null;
  return async (token, anchorMs) => {
    if (pullCalls) pullCalls.push({ token, anchorMs: anchorMs === undefined ? null : anchorMs, anchorMsPresent: anchorMs !== null && anchorMs !== undefined });
    if (s.mode === 'throw') throw new Error(s.message || 'pull boom');
    if (s.mode === 'null') return null;
    if (s.mode === 'undefined') return undefined;
    if (s.mode === 'empty') return { rows: [], anchorTickCount: 0, capped: false };
    if (s.mode === 'rowsNotArray') return { rows: null, anchorTickCount: 0, capped: false };
    const out = { rows: s.rows === undefined ? [] : s.rows, capped: s.capped === true };
    if (!s.anchorTickCountOmitted) out.anchorTickCount = s.anchorTickCount === undefined ? (s.rows ? s.rows.length : 0) : s.anchorTickCount;
    if (s.partial === true) out.partial = true;
    else if (s.partial !== undefined) out.partial = s.partial;
    return out;
  };
}

function configWithDefaults(config) {
  const c = Object.assign({}, config || {});
  if (!Object.prototype.hasOwnProperty.call(c, 'settleDelayMs')) c.settleDelayMs = 0;
  return c;
}

function statsOf(svc) {
  return Object.assign({}, svc.stats);
}

// ───────────────────────── ops ─────────────────────────

async function executeOp(op, input) {
  const I = input === undefined ? {} : input;
  switch (op) {
    // ── 导出/常量/键集 ──
    case 'meta.exports': {
      const { SN, MAP, SVC, PP, FR, PTR } = mods();
      const emptySnap = SN.buildBuyPointSnapshot([], {}, { famousRoster: null });
      const emptyObs = MAP.buildBuyPointObservation({}, emptySnap.buyDerived);
      const probes = {};
      for (const [name, cfg, deps] of [
        ['empty', {}, {}],
        ['enabled_noFactor', { enabled: true }, {}],
        ['factorCheckOnly', { factorCheck: { enabled: true } }, {}],
        ['factorMode', { enabled: true }, { factorMode: true }],
        ['persistFalse', { enabled: true, persist: false }, {}],
        ['badNumbers', { timeoutMs: 0, minTicks: 0, pullLimit: 5, headLimit: -1, settleDelayMs: -2, gate: { awaitMs: 0 }, timeoutMs2: NaN }, {}],
      ]) {
        const svc = new SVC.BuyPointCheckService(cfg, null, Object.assign({ arbBotWallets: new Set() }, deps));
        probes[name] = {
          enabled: svc.enabled, factorEnabled: svc.factorEnabled, factorMode: svc.factorMode,
          _timeoutMs: svc._timeoutMs, _settleDelayMs: svc._settleDelayMs, _minTicks: svc._minTicks,
          _failCooldownMs: svc._failCooldownMs, _pullLimit: svc._pullLimit, _headLimit: svc._headLimit,
          _gateAwaitMs: svc._gateAwaitMs, _settleFlushMs: svc._settleFlushMs,
          _factorEnabled: svc._factorEnabled, _ppEnabled: svc._ppEnabled, _auditShadow: svc._auditShadow,
          _persist: svc._persist, _factorMode: svc._factorMode,
        };
      }
      const bpCounts = {};
      for (const t of PTR.POINT_TYPES) {
        const act = mods().GL.resolveGateActivation(t.policy).bp;
        bpCounts[act] = (bpCounts[act] || 0) + 1;
      }
      return {
        snapshotExports: Object.keys(SN),
        snapshotConstValues: {
          BP_WINDOWS: SN.BP_WINDOWS, BP_TOP_HOLDER_N: SN.BP_TOP_HOLDER_N, BP_BURST_SEC: SN.BP_BURST_SEC,
          BP_PRICE_BUCKETS: SN.BP_PRICE_BUCKETS, BP_SWING_THRESHOLD_PCT: SN.BP_SWING_THRESHOLD_PCT,
          BP_OPEN_SEG_SEC: SN.BP_OPEN_SEG_SEC, BP_OPEN_BIG_BUY_BNB: SN.BP_OPEN_BIG_BUY_BNB,
          BP_TAIL_SEC: SN.BP_TAIL_SEC, BP_PHASE_BUY_DUST_BNB: SN.BP_PHASE_BUY_DUST_BNB,
          BP_PHASE_SELL_DUST_BNB: SN.BP_PHASE_SELL_DUST_BNB,
          BP_BURST_WAVE_WIN_SEC: SN.BP_BURST_WAVE_WIN_SEC, BP_BURST_WHALE_BNB: SN.BP_BURST_WHALE_BNB,
        },
        mapperExports: Object.keys(MAP),
        mapperConstValues: {
          DIMENSION_IDS: MAP.DIMENSION_IDS, PRICE_TREND_LEVELS: MAP.PRICE_TREND_LEVELS,
          ACTIVITY_LEVELS: MAP.ACTIVITY_LEVELS, STUFFING_MAX_EQ_WALLETS: MAP.STUFFING_MAX_EQ_WALLETS,
          DUMP_EXEMPT_TOTAL_VOLUME_BNB: MAP.DUMP_EXEMPT_TOTAL_VOLUME_BNB,
          HOLDER_CONCENTRATION_LEVELS: MAP.HOLDER_CONCENTRATION_LEVELS,
          PRICE_LEVEL_LEVELS: MAP.PRICE_LEVEL_LEVELS, MARKET_PATTERN_LEVELS: MAP.MARKET_PATTERN_LEVELS,
          PATTERN_GATE_POOR_BUCKETS: MAP.PATTERN_GATE_POOR_BUCKETS,
          NORMAL_ENTRY_LAUNCH_PCT: MAP.NORMAL_ENTRY_LAUNCH_PCT,
          ENTRY_SHAPE_LEVELS: MAP.ENTRY_SHAPE_LEVELS, ENTRY_GATE_POOR_BUCKETS: MAP.ENTRY_GATE_POOR_BUCKETS,
          CHIP_GATE_ENABLED: MAP.CHIP_GATE_ENABLED, ASSESSMENT_LEVELS: MAP.ASSESSMENT_LEVELS,
        },
        mapperRetiredExportsAbsent: Object.fromEntries([
          'FAMOUS_DOMINATION_LEVELS', 'ENTRY_POSITION_LEVELS', 'CHIP_GATE_FAMOUS_POOR_BUCKETS',
          'RESTART_LAUNCH_PCT', 'STRONG_BACKER_LAUNCH_PCT', 'BLENDED_LAUNCH_PCT',
          'GOLDEN_POINT_LAUNCH_PCT', 'SNIPER_DECAY_HEAT_LAUNCH_PCT', 'SNIPER_DECAY_HEAT_BUCKETS',
          'SNIPER_DECAY_OPEN_SHARE_MAX', 'SNIPER_ULTRA_ROUTER_MIN_PCT', 'SNIPER_ULTRA_ROUTER_LAUNCH_PCT',
          'FAMOUS_AXIS_RELAUNCH_PCT', 'SUSTAINED_CLIMB_LAUNCH_PCT', 'ACTIVITY_GATE_POOR_BUCKETS',
        ].map((k) => [k, k in MAP])),
        serviceExports: Object.keys(SVC),
        serviceDefaults: SVC.BUY_POINT_CHECK_DEFAULTS,
        serviceProto: Object.getOwnPropertyNames(SVC.BuyPointCheckService.prototype),
        serviceStatsKeys: Object.keys(new SVC.BuyPointCheckService({}, null, { arbBotWallets: new Set() }).stats),
        serviceConfigProbes: probes,
        ppExports: Object.keys(PP),
        ppConstants: {
          PARTICIPANT_PROFILE_VERSION: PP.PARTICIPANT_PROFILE_VERSION,
          BOT_TAGS: PP.BOT_TAGS, DEFAULTS: PP.DEFAULTS,
        },
        frExports: Object.keys(FR),
        frConstants: {
          BUY_POINT_FACTOR_VERSION: FR.BUY_POINT_FACTOR_VERSION,
          answerNull: FR.answerBuyPointQuestions(null),
          answerDummy: FR.answerBuyPointQuestions({ x: 1 }),
        },
        emptyBuyDerivedKeys: Object.keys(emptySnap.buyDerived),
        emptyActivityKeys: Object.keys(emptySnap.buyDerived.activity),
        emptyWin30Keys: Object.keys(emptySnap.buyDerived.win[30]),
        emptyChipKeys: Object.keys(emptySnap.buyDerived.chip),
        emptyOpenSegKeys: Object.keys(emptySnap.buyDerived.openSeg),
        emptyAnchorsKeys: Object.keys(emptyObs.anchors),
        emptyAssessment: emptyObs.assessment,
        emptyDimensions: emptyObs.dimensions,
        registryBuyPointPolicyDistribution: bpCounts,
      };
    }

    // ── 纯函数原语 ──
    case 'primitives.bpTEndOf': {
      return mods().SN.bpTEndOf(I.ticks);
    }
    case 'primitives.bpInWin': {
      return mods().SN.bpInWin(I.tick, I.tEnd, I.W);
    }
    case 'primitives.detectSwings': {
      const { SN } = mods();
      return Object.prototype.hasOwnProperty.call(I, 'thrPct')
        ? SN.detectSwings(I.rel, I.thrPct)
        : SN.detectSwings(I.rel);
    }

    // ── 快照 ──
    case 'snapshot.build': {
      const { SN } = mods();
      const rows = I.rows === undefined ? [] : I.rows;
      const tokenMeta = I.tokenMeta === undefined ? {} : I.tokenMeta;
      const opts = {};
      const O = I.options || {};
      if (Object.prototype.hasOwnProperty.call(O, 'capped')) opts.capped = O.capped;
      if (Object.prototype.hasOwnProperty.call(O, 'anchorTickCount')) opts.anchorTickCount = O.anchorTickCount;
      if (Object.prototype.hasOwnProperty.call(O, 'signalInfo')) opts.signalInfo = O.signalInfo;
      if (Object.prototype.hasOwnProperty.call(O, 'cheatBurst')) opts.cheatBurst = O.cheatBurst;
      if (Object.prototype.hasOwnProperty.call(O, 'famousRoster')) {
        if (O.famousRoster === null) opts.famousRoster = null;
        else if (O.famousRoster === 'default') { /* omit -> loadFamousRoster() */ }
        else if (O.famousRoster instanceof Set) opts.famousRoster = O.famousRoster;
        else if (Array.isArray(O.famousRoster)) opts.famousRoster = new Set(O.famousRoster);
        else if (O.famousRoster && Array.isArray(O.famousRoster.injected)) opts.famousRoster = new Set(O.famousRoster.injected);
        else opts.famousRoster = O.famousRoster;
      }
      if (Object.prototype.hasOwnProperty.call(O, 'arbBotWallets')) {
        if (O.arbBotWallets === null) opts.arbBotWallets = null;
        else if (O.arbBotWallets instanceof Set) opts.arbBotWallets = O.arbBotWallets;
        else if (Array.isArray(O.arbBotWallets)) opts.arbBotWallets = new Set(O.arbBotWallets);
        else if (O.arbBotWallets && Array.isArray(O.arbBotWallets.injected)) opts.arbBotWallets = new Set(O.arbBotWallets.injected);
        else opts.arbBotWallets = O.arbBotWallets;
      }
      const snap = SN.buildBuyPointSnapshot(rows, tokenMeta, opts);
      return {
        tokenMeta: snap.tokenMeta, anchor: snap.anchor, capped: snap.capped, dtBase: snap.dtBase,
        ticks: snap.ticks, wallets: snap.wallets, cheatDerived: snap.cheatDerived,
        buyDerived: snap.buyDerived, signalInfo: snap.signalInfo, cheatBurst: snap.cheatBurst,
      };
    }
    case 'snapshot.computeDerivedFromSnapshot': {
      // 供 gate-layer B1c 对拍：buildSnapshotFromRows(rows,meta,{capped,anchorTickCount}).derived
      const { CS } = mods();
      return CS.buildSnapshotFromRows(I.rows || [], I.tokenMeta || {}, I.options || {}).derived;
    }

    // ── mapper ──
    case 'mapper.build': {
      let MAP = mods().MAP;
      if (I.chipGateEnabled === true) MAP = loadChipOracle().oracle;
      const answers = I.answers;
      const obs = Object.prototype.hasOwnProperty.call(I, 'anchorsOmitted') && I.anchorsOmitted
        ? MAP.buildBuyPointObservation(answers)
        : MAP.buildBuyPointObservation(answers, I.anchors);
      return obs;
    }
    case 'mapper.chipOracleInfo': {
      const o = loadChipOracle();
      return {
        originalFlag: o.originalFlag, oracleFlag: o.oracleFlag,
        sourceLine: o.sourceLine, replacementLine: o.replacementLine,
        sourceLineSha256: o.sourceLineSha256, replacementLineSha256: o.replacementLineSha256,
        replacementTextSha256: o.replacementTextSha256,
        sourceSha256Before: o.sourceSha256Before, sourceSha256After: o.sourceSha256After,
        repoUnchanged: o.sourceSha256Before === o.sourceSha256After,
      };
    }
    case 'mapper.projectionDiff': {
      const { MAP } = mods();
      const bd = I.buyDerived;
      const anchors = MAP.buildBuyPointObservation({}, bd).anchors;
      const anchorKeys = Object.keys(anchors);
      const anchorSet = new Set(anchorKeys);
      const topKeys = Object.keys(bd);
      const cap = (s) => s[0].toUpperCase() + s.slice(1);
      const unprojectedTop = [];
      const nestedUnprojected = [];
      // 明确映射表（与 spec §2.3 同口径的程序化对拍）
      const objectMap = {
        win: (v) => {
          const missing = [];
          for (const W of Object.keys(v || { 30: {}, 60: {}, 120: {} })) {
            for (const wk of Object.keys((v && v[W]) || {})) {
              const ak = `win${W}${cap(wk)}`;
              if (!anchorSet.has(ak)) missing.push(`win[${W}].${wk}`);
            }
          }
          return missing;
        },
        activity: (v) => Object.keys(v || {}).map((k) => `activity.${k}`).filter((x) => !anchorSet.has(`act${cap(x.slice(9))}`)),
        chip: (v) => Object.keys(v || {}).map((k) => `chip.${k}`).filter((x) => !anchorSet.has(`chip${cap(x.slice(5))}`)),
        openSeg: (v) => Object.keys(v || {}).map((k) => `openSeg.${k}`).filter((x) => {
          const kk = x.slice(8);
          const mappedKey = kk === 'lateBuyBnb' ? 'openLateBuyBnb' : (kk === 'lateTicksPerMin' ? 'openLateTicksPerMin' : `openSeg${cap(kk)}`);
          return !anchorSet.has(mappedKey);
        }),
        burst5In120: () => ['n', 'buyBnb', 'wallets'].filter((k) => !anchorSet.has(k === 'n' ? 'burst5N' : (k === 'buyBnb' ? 'burst5BuyBnb' : 'burst5Wallets'))).map((k) => `burst5In120.${k}`),
        bundledBlock: () => ['block', 'n', 'buyBnb', 'wallets', 'dt'].filter((k) => {
          const m = { block: null, n: 'bundledBlockN', buyBnb: 'bundledBlockBnb', wallets: 'bundledBlockWallets', dt: 'bundledBlockDt' }[k];
          return !m || !anchorSet.has(m);
        }).map((k) => `bundledBlock.${k}`),
        dumpBlock: () => ['block', 'block2', 'sellBnb', 'dropPct', 'sellers', 'topSellerPct', 'dt', 'endDt', 'followBuyRatio', 'followBuyBnb', 'secToAnchor'].filter((k) => {
          const m = { sellBnb: 'dumpBlockBnb', dropPct: 'dumpBlockDropPct', sellers: 'dumpBlockSellers', topSellerPct: 'dumpBlockTopSellerPct', followBuyRatio: 'dumpBlockFollowBuyRatio', followBuyBnb: 'dumpBlockFollowBuyBnb', secToAnchor: 'dumpBlockSecToAnchor' }[k];
          return !m || !anchorSet.has(m);
        }).map((k) => `dumpBlock.${k}`),
        dump2Block: () => ['block', 'block2', 'sellBnb', 'dropPct', 'sellers', 'topSellerPct', 'dt', 'endDt', 'followBuyRatio', 'followBuyBnb', 'secToAnchor'].filter((k) => {
          const m = { sellBnb: 'dump2BlockBnb', dropPct: 'dump2BlockDropPct', sellers: 'dump2BlockSellers', topSellerPct: 'dump2BlockTopSellerPct', followBuyRatio: 'dump2BlockFollowBuyRatio', followBuyBnb: 'dump2BlockFollowBuyBnb', secToAnchor: 'dump2BlockSecToAnchor' }[k];
          return !m || !anchorSet.has(m);
        }).map((k) => `dump2Block.${k}`),
        phaseSplit: (v) => {
          const mapped = {
            secSinceFirstSell: 'phaseSplitSecSinceFirstSell', preBuyBnb: 'phaseSplitPreBuyBnb', preBuyN: 'phaseSplitPreBuyN',
            preBuySharePct: 'phaseSplitPreBuySharePct', postBuyBnb: 'phaseSplitPostBuyBnb', postBuyN: 'phaseSplitPostBuyN',
            postSellBnb: 'phaseSplitPostSellBnb', postSellN: 'phaseSplitPostSellN',
          };
          const missing = [];
          const keys = v && typeof v === 'object' ? Object.keys(v) : ['firstSellDt', 'secSinceFirstSell', 'preBuyBnb', 'preBuyN', 'preDustBuyN', 'preDustSellN', 'preBuySharePct', 'postBuyBnb', 'postBuyN', 'postSellBnb', 'postSellN', 'postBundledBlock'];
          for (const k of keys) {
            if (k === 'postBundledBlock') {
              const pb = v && v[k];
              const pkeys = pb && typeof pb === 'object' ? Object.keys(pb) : ['block', 'n', 'buyBnb'];
              for (const pk of pkeys) {
                const m = { n: 'phaseSplitPostBundledN', buyBnb: 'phaseSplitPostBundledBnb' }[pk];
                if (!m || !anchorSet.has(m)) missing.push(`phaseSplit.postBundledBlock.${pk}`);
              }
              continue;
            }
            if (mapped[k] && anchorSet.has(mapped[k])) continue;
            missing.push(`phaseSplit.${k}`);
          }
          return missing;
        },
      };
      // 对象型键即使在当前样本为 null，也按结构字段集展开（可投影键不报；结构缺项恒报）
      for (const k of topKeys) {
        const v = bd[k];
        if (Object.prototype.hasOwnProperty.call(objectMap, k)) {
          const miss = objectMap[k](v, k);
          for (const m of miss) nestedUnprojected.push(m);
          continue;
        }
        if (k === 'priceBuckets' || k === 'swingPoints' || k === 'swingLegs') { unprojectedTop.push(k); continue; }
        if (k === 'launchSquad' || k === 'launchDefer' || k === 'famousTraces' || k === 'burstWaveQuality' || k === 'famBurstWave' || k === 'exactEqualBlockClusters') { unprojectedTop.push(k); continue; }
        if (!anchorSet.has(k)) unprojectedTop.push(k);
      }
      return {
        anchorsKeyCount: anchorKeys.length,
        anchorsKeys: anchorKeys,
        topLevelDerivedKeyCount: topKeys.length,
        topLevelDerivedKeys: topKeys,
        topLevelUnprojectedKeys: unprojectedTop,
        topLevelUnprojectedCount: unprojectedTop.length,
        nestedUnprojected,
        nestedUnprojectedCount: nestedUnprojected.length,
      };
    }

    // ── participant-profile ──
    case 'pp.selectTopBuyers': {
      const { PP } = mods();
      if (Object.prototype.hasOwnProperty.call(I, 'opts')) return PP.selectTopBuyers(I.rows, I.opts);
      return PP.selectTopBuyers(I.rows);
    }
    case 'pp.median': {
      const { PP } = mods();
      if (typeof PP.median === 'function') return PP.median(I.values);
      // median 非导出：经 aggregateParticipantProfile 偶数/奇数实测（本 op 记录导出缺失）
      return { exported: false };
    }
    case 'pp.aggregate': {
      const { PP } = mods();
      const topBuyers = I.topBuyers;
      const profiles = I.profiles;
      if (Object.prototype.hasOwnProperty.call(I, 'opts')) return PP.aggregateParticipantProfile(topBuyers, profiles, I.opts);
      return PP.aggregateParticipantProfile(topBuyers, profiles);
    }
    case 'pp.service': {
      const { SVC } = mods();
      const clockVal = I.nowMs !== undefined ? I.nowMs : FROZEN_NOW_MS;
      const db = makeDb(I.dbSpec || {});
      const logger = mkCaptureLogger();
      const svc = new SVC.BuyPointCheckService(configWithDefaults(I.config || {}), logger, {
        dbClient: db.client, arbBotWallets: new Set(), now: () => clockVal,
      });
      const result = await svc._participantProfile(I.rows || []);
      return {
        result,
        stats: { ppAggregated: svc.stats.ppAggregated, ppErrors: svc.stats.ppErrors },
        dbCalls: db.summary(),
        logs: logger.logs,
      };
    }

    // ── prepareGateLayer ──
    case 'service.prepareGateLayer': {
      const { SVC } = mods();
      const clockVal = I.clockMs !== undefined ? I.clockMs : FROZEN_NOW_MS;
      const db = makeDb(I.dbSpec || {});
      const logger = mkCaptureLogger();
      const deps = {
        dbClient: db.client, now: () => clockVal,
      };
      if (I.factorMode === true) deps.factorMode = true;
      if (I.arbBotSpec && I.arbBotSpec.mode === 'inject') deps.arbBotWallets = new Set(I.arbBotSpec.list || []);
      if (I.waitIdleSpec) {
        if (I.waitIdleSpec.mode === 'immediate') deps.waitIdle = async () => true;
        else if (I.waitIdleSpec.mode === 'hang') deps.waitIdle = () => new Promise(() => {});
        else if (I.waitIdleSpec.mode === 'false') deps.waitIdle = async () => false;
      }
      const svc = new SVC.BuyPointCheckService(configWithDefaults(I.config || {}), logger, deps);
      const pullCalls = [];
      const opts = {};
      const P = I.opts || {};
      if (Object.prototype.hasOwnProperty.call(P, 'anchorMs')) opts.anchorMs = P.anchorMs;
      const pullFn = buildPullFn(I.pullSpec || { mode: 'ok', rows: I.rows || [] }, pullCalls);
      if (pullFn) opts.pullTicks = pullFn;
      let result;
      if (I.timerMode === 'virtual') {
        result = await withVirtualTimers(() => svc.prepareGateLayer(I.tokenAddress, I.tokenMeta || {}, I.context || {}, opts));
      } else {
        result = await svc.prepareGateLayer(I.tokenAddress, I.tokenMeta || {}, I.context || {}, opts);
      }
      const out = {
        result, stats: statsOf(svc), pullCalls, dbCalls: db.summary(), logs: logger.logs,
      };
      if (I.compareCheatDerived === true && result && result.ok === true) {
        const { CS } = mods();
        const d2 = CS.buildSnapshotFromRows(result.pull.rows, result.meta, {
          capped: result.pull.capped, anchorTickCount: result.pull.anchorTickCount === undefined ? result.pull.rows.length : result.pull.anchorTickCount,
        }).derived;
        out.cheatDerivedEquals = JSON.stringify(result.snapshot.cheatDerived) === JSON.stringify(d2);
      }
      return out;
    }

    // ── arbBot 预载 ──
    case 'service.arbbotPreload': {
      const { SVC } = mods();
      const db = makeDb(I.dbSpec || {});
      const logger = mkCaptureLogger();
      const clockVal = I.clockMs !== undefined ? I.clockMs : FROZEN_NOW_MS;
      const deps = { dbClient: db.client, now: () => clockVal };
      if (I.arbBotSpec && I.arbBotSpec.mode === 'inject') deps.arbBotWallets = new Set(I.arbBotSpec.list || []);
      const svc = new SVC.BuyPointCheckService(configWithDefaults(I.config || { enabled: true }), logger, deps);
      const set = await svc._loadArbBotWallets();
      // 等待 ctor fire-and-forget 预载同一 promise
      const set2 = await svc._loadArbBotWallets();
      return {
        wallets: [...set].sort(),
        size: set.size,
        sameRef: set === set2,
        stats: statsOf(svc),
        dbCalls: db.summary(),
        logs: logger.logs,
      };
    }

    // ── evaluateFactorBp ──
    case 'service.evaluateFactorBp': {
      const { SVC, SN } = mods();
      const clockVal = I.clockMs !== undefined ? I.clockMs : FROZEN_NOW_MS;
      const db = makeDb(I.dbSpec || {});
      const logger = mkCaptureLogger();
      const deps = { dbClient: db.client, now: () => clockVal, factorMode: true, arbBotWallets: new Set() };
      const cfg = configWithDefaults(Object.assign({ enabled: true }, I.config || {}));
      if (cfg.factorCheck === undefined) cfg.factorCheck = { enabled: true };
      const svc = new SVC.BuyPointCheckService(cfg, logger, deps);
      let prebuilt;
      if (I.prebuiltFromPull) {
        const pullCalls = [];
        const pullFn = buildPullFn(I.prebuiltFromPull.pullSpec, pullCalls);
        const prep = await svc.prepareGateLayer(I.prebuiltFromPull.tokenAddress || I.tokenAddress || '0x' + 'ab'.repeat(20), I.prebuiltFromPull.tokenMeta || {}, I.prebuiltFromPull.context || {}, pullFn ? { pullTicks: pullFn } : {});
        prebuilt = prep && prep.ok ? prep : prep;
      } else if (I.mapperError) {
        const snap = {};
        Object.defineProperty(snap, 'buyDerived', { enumerable: true, get() { throw new Error(I.mapperError.message || 'buyDerived boom'); } });
        prebuilt = { token: I.tokenAddress || '0xtok', meta: { symbol: 'TST' }, pull: { anchorTickCount: 8, capped: false, watermark: null, quoteToken: null, rows: [] }, snapshot: snap };
      } else if (I.chainError === 'meta_getter') {
        prebuilt = { token: I.tokenAddress || '0xtok' };
        Object.defineProperty(prebuilt, 'meta', { enumerable: true, get() { throw new Error(I.chainErrorMessage || 'chain boom'); } });
      } else if (I.chainError === 'token_getter') {
        // JS quirk：destructure 读取 token 抛错后，内层 catch 日志 `prebuilt && prebuilt.token` 再次抛错 → 逃逸出 evaluateFactorBp
        prebuilt = {};
        Object.defineProperty(prebuilt, 'token', { enumerable: true, get() { throw new Error(I.chainErrorMessage || 'chain boom'); } });
      } else if (Object.prototype.hasOwnProperty.call(I, 'prebuiltNull') && I.prebuiltNull) {
        prebuilt = null;
      } else {
        prebuilt = I.prebuilt;
      }
      const result = await svc.evaluateFactorBp(prebuilt, I.context || {}, I.opts || {});
      if (I.opts && I.opts.deferWriteRow === true) {
        // 等待异步 _writeRow 完成（stub db 同步 resolve，两轮 setImmediate 足够）
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
      }
      return {
        result,
        stats: statsOf(svc),
        version: svc._version,
        insertedRows: db.calls.inserts.filter((x) => x.table === 'buy_point_analyses').map((x) => x.rows[0]),
        dbCalls: db.summary(),
        logs: logger.logs,
      };
    }

    // ── evaluateFactorPreBuy（FP 门接缝） ──
    case 'service.evaluateFactorPreBuy': {
      const clockVal = I.clockMs !== undefined ? I.clockMs : FROZEN_NOW_MS;
      const db = makeDb(I.dbSpec || {});
      const logger = mkCaptureLogger();
      const { SVC: FreshSvc, capture } = loadSvcWithJudgeStub();
      const deps = { dbClient: db.client, now: () => clockVal };
      const pullCalls = [];
      if (I.arbBotSpec && I.arbBotSpec.mode === 'inject') deps.arbBotWallets = new Set(I.arbBotSpec.list || []);
      if (I.pullSpec !== undefined) {
        const pullFn = buildPullFn(I.pullSpec, pullCalls);
        if (pullFn) deps.pullTicks = pullFn;
      }
      if (I.waitIdleSpec) {
        if (I.waitIdleSpec.mode === 'immediate') deps.waitIdle = async () => true;
        else if (I.waitIdleSpec.mode === 'hang') deps.waitIdle = () => new Promise(() => {});
        else if (I.waitIdleSpec.mode === 'false') deps.waitIdle = async () => false;
      }
      const cfg = configWithDefaults(I.config || {});
      const svc = new FreshSvc.BuyPointCheckService(cfg, logger, deps);
      const jm = I.judgeMode || 'verdict';
      if (jm === 'throw') {
        capture.mode = 'throw';
        capture.errorMessage = I.judgeErrorMessage || 'judge boom';
      } else if (jm === 'verdict') {
        capture.mode = 'verdict';
        capture.verdict = Object.prototype.hasOwnProperty.call(I, 'judgeVerdict')
          ? I.judgeVerdict
          : { pass: true, reason: 'ok', version: 'FP1' };
      } else {
        throw new Error('harness: 未知 judgeMode ' + jm);
      }
      const opts = Object.assign({}, I.opts || {});
      let prebuiltForCall;
      if (Object.prototype.hasOwnProperty.call(I, 'prebuilt')) {
        prebuiltForCall = I.prebuilt;
      } else if (I.prebuiltFromPull) {
        const pfp = I.prebuiltFromPull;
        const pullFn = buildPullFn(pfp.pullSpec || { mode: 'ok', rows: pfp.rows || [] }, pullCalls);
        const prep = await svc.prepareGateLayer(
          pfp.tokenAddress || I.tokenAddress || '0x' + 'ab'.repeat(20),
          pfp.tokenMeta || I.tokenMeta || {}, pfp.context || I.context || {},
          pullFn ? { pullTicks: pullFn } : {});
        prebuiltForCall = prep && prep.ok ? prep : prep;
      } else {
        prebuiltForCall = opts.prebuilt;
      }
      if (prebuiltForCall !== undefined) opts.prebuilt = prebuiltForCall;
      const callFn = () => svc.evaluateFactorPreBuy(I.tokenAddress, I.tokenMeta || {}, I.context || {}, opts);
      const result = I.timerMode === 'virtual' ? await withVirtualTimers(callFn) : await callFn();
      return {
        result,
        stats: statsOf(svc),
        judgeCalls: capture.calls.length,
        judgeOpts: capture.calls,
        snapshotSummary: snapSummary(capture.snapshots.length ? capture.snapshots[0] : null),
        pullCalls,
        dbCalls: db.summary(),
        logs: logger.logs,
      };
    }

    // ── gate-layer BP 侧 ──
    case 'gateLayer.resolveActivation': {
      return mods().GL.resolveGateActivation(I.policy);
    }
    case 'gateLayer.usage': {
      return mods().GL.gateUsage(I.activation);
    }
    case 'gateLayer.bpPlan': {
      return mods().GL.gateLayerBpPlan(I);
    }
    case 'gateLayer.decide': {
      return mods().GL.decideGateLayer(I);
    }
    case 'gateLayer.rows': {
      return mods().GL.buildGateLayerRows(I);
    }
    case 'gateLayer.summarize': {
      return mods().GL.summarizeGateLayer(I.rows, I.primary);
    }
    case 'gateLayer.section': {
      return mods().GL.buildGateLayerSection(I);
    }
    case 'gateLayer.stuffingEqWallets': {
      return mods().GL.stuffingEqWallets(I.bp);
    }
    case 'gateLayer.registryPolicies': {
      const { PTR, GL } = mods();
      const out = [];
      for (const t of PTR.POINT_TYPES) {
        const act = GL.resolveGateActivation(t.policy);
        out.push({
          id: t.id, active: t.active !== false, buyPointPolicy: t.policy && t.policy.buyPoint !== undefined ? t.policy.buyPoint : null,
          activation: act, usage: GL.gateUsage(act),
        });
      }
      return out;
    }

    // ── retained judges（归 factor-checks.md；本 fixture 只录纯函数 oracle） ──
    case 'judges.maliciousDump': {
      return mods().FP.judgeMaliciousDump(I.bd);
    }
    case 'judges.crashNumeric': {
      return mods().FP.judgeCrashNumeric(I.bd);
    }
    case 'judges.crashForm': {
      return mods().FP.judgeCrashForm(I.bd);
    }

    // ── manual anchors 只读参考 ──
    case 'manualAnchors.ref': {
      const rel = 'scripts/buy-point/data/manual-anchors.json';
      const abs = path.join(ROOT, rel);
      const raw = fs.readFileSync(abs, 'utf8');
      const data = JSON.parse(raw);
      const anchors = Array.isArray(data.anchors) ? data.anchors : [];
      const countBy = (fn) => {
        const m = {};
        for (const a of anchors) {
          const k = fn(a);
          const key = k === null || k === undefined ? 'null' : String(k);
          m[key] = (m[key] || 0) + 1;
        }
        return m;
      };
      const modelOf = (a) => a.model || (a.expect && a.expect.model) || null;
      const modelAnchors = anchors.filter((a) => modelOf(a) && typeof modelOf(a) === 'object');
      const edgeIds = ['BPA-007', 'BPA-045', 'BPA-073', 'BPA-079', 'BPA-085', 'BPA-086', 'BPA-087'];
      return {
        file: rel,
        bytes: Buffer.byteLength(raw, 'utf8'),
        sha256: sha256Hex(raw),
        version: data.version,
        case: data.case,
        anchorCount: anchors.length,
        kindCounts: countBy((a) => a.kind),
        expectBucketCounts: countBy((a) => (a.expect ? a.expect.bucket : undefined)),
        modelAnchorCount: modelAnchors.length,
        questionVersionCounts: modelAnchors.reduce((m, a) => {
          const q = modelOf(a).questionVersion;
          const k = q === undefined ? 'undefined' : String(q);
          m[k] = (m[k] || 0) + 1;
          return m;
        }, {}),
        entryShapeAnchors: anchors.filter((a) => a.expect && Object.prototype.hasOwnProperty.call(a.expect, 'entryShape'))
          .map((a) => ({ anchorId: a.anchorId, kind: a.kind, expect: a.expect })),
        edgeAnchors: anchors.filter((a) => edgeIds.includes(a.anchorId)).map((a) => ({
          anchorId: a.anchorId, kind: a.kind, tokenAddress: a.tokenAddress, locator: a.locator,
          expect: a.expect, model: modelOf(a),
        })),
        anchorIdOrderSample: anchors.slice(0, 5).map((a) => a.anchorId),
      };
    }

    // ── 旧路径 JS 参考（jsOnly；Lead 裁定 Rust 不实现） ──
    case 'legacy.gateBuyPoint': {
      const { SVC } = mods();
      const clockVal = I.clockMs !== undefined ? I.clockMs : FROZEN_NOW_MS;
      const db = makeDb(I.dbSpec || {});
      const logger = mkCaptureLogger();
      const pending = [];
      let askCalls = 0;
      const llmMode = (I.llmSpec && I.llmSpec.mode) || 'immediate';
      const answerObj = (I.llmSpec && I.llmSpec.answers) || {
        price_trend: { probabilities: { fast_up: 0.8, slow_up: 0.2 } },
        market_pattern: { probabilities: { none: 0.9, famous_monopoly: 0.1 } },
        entry_shape: { probabilities: { normal_dip: 0.9, crash: 0.1 } },
        holder_concentration: { probabilities: { none: 0.7, strong: 0.3 } },
      };
      const llm = {
        JevClient: {
          ask(state, questions) {
            askCalls += 1;
            if (llmMode === 'immediate') return Promise.resolve({ answers: answerObj, model: 'stub-model', usage: { total: 42 } });
            if (llmMode === 'error') return Promise.reject(new Error(I.llmSpec.message || 'api down'));
            if (llmMode === 'deferred') return new Promise((resolve) => pending.push(() => resolve({ answers: answerObj, model: 'stub-model', usage: { total: 42 } })));
            return new Promise(() => {});
          },
        },
        buildBuyPointQuestions: () => ({ stub_questions: true }),
        BUY_POINT_QUESTIONS_VERSION: 'BPTEST',
      };
      const deps = {
        dbClient: db.client, now: () => clockVal,
        loadLlm: (I.llmSpec && I.llmSpec.mode === 'load_error')
          ? async () => { throw new Error(I.llmSpec.message || 'llm load boom'); }
          : async () => llm,
      };
      if (I.factorMode === true) deps.factorMode = true;
      if (I.arbBotSpec && I.arbBotSpec.mode === 'inject') deps.arbBotWallets = new Set(I.arbBotSpec.list || []);
      else deps.arbBotWallets = new Set();
      const pullCalls = [];
      const pullFn = buildPullFn(I.pullSpec || { mode: 'ok', rows: I.rows || [] }, pullCalls);
      if (pullFn) deps.pullTicks = pullFn;
      const cfg = configWithDefaults(I.config || { enabled: true, settleDelayMs: 0, timeoutMs: 5000, gate: { awaitMs: 5000 }, minTicks: 2 });
      const svc = new SVC.BuyPointCheckService(cfg, logger, deps);
      const run = async () => {
        if (I.mode === 'call') {
          const r = await svc.gateBuyPoint(I.tokenAddress, I.tokenMeta || {}, I.context || {}, I.opts || {});
          return { result: r, stats: statsOf(svc), askCalls, dbCalls: db.summary(), logs: logger.logs };
        }
        if (I.mode === 'call_twice') {
          const r1 = await svc.gateBuyPoint(I.tokenAddress, I.tokenMeta || {}, I.context || {}, I.opts || {});
          const r2 = await svc.gateBuyPoint(I.tokenAddress, I.tokenMeta || {}, I.context || {}, I.opts || {});
          return { results: [r1, r2], stats: statsOf(svc), askCalls, dbCalls: db.summary(), logs: logger.logs };
        }
        if (I.mode === 'timeout_late') {
          const first = await svc.gateBuyPoint(I.tokenAddress, I.tokenMeta || {}, I.context || {}, I.opts || {});
          const firstSummary = Object.assign({}, first);
          const hasLate = !!first && first.late;
          delete firstSummary.late;
          if (pending.length) pending.shift()();
          let lateSummary = null;
          if (hasLate) {
            const late = await first.late;
            lateSummary = Object.assign({}, late);
          }
          // 再等一轮让异步写库完成
          await new Promise((r) => setImmediate(r));
          return { first: firstSummary, hasLate, late: lateSummary, stats: statsOf(svc), askCalls, dbCalls: db.summary(), logs: logger.logs };
        }
        if (I.mode === 'inflight_join') {
          const p1 = svc.gateBuyPoint(I.tokenAddress, I.tokenMeta || {}, I.context || {}, I.opts || {});
          const p2 = svc.gateBuyPoint(I.tokenAddress, I.tokenMeta || {}, I.context || {}, I.opts || {});
          // 推进微任务直到 _chain 走到 Jev ask（不触发 setImmediate 虚拟定时器泵）
          for (let i = 0; i < 80 && pending.length === 0; i++) await Promise.resolve();
          if (pending.length) pending.shift()();
          const [r1, r2] = await Promise.all([p1, p2]);
          return { results: [r1, r2], stats: statsOf(svc), askCalls, dbCalls: db.summary(), logs: logger.logs };
        }
        throw new Error(`legacy.gateBuyPoint 未知 mode ${I.mode}`);
      };
      return withVirtualTimers(run);
    }

    default:
      throw new Error(`harness: 未知 op "${op}"`);
  }
}

/** 重放一条 fixture（解码 ops 输入 → 执行 → 与 expect 比较，含 $jsThrow 语义） */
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
    const expEnc = expect[opDef.expectId];
    if (!Object.prototype.hasOwnProperty.call(expect, opDef.expectId)) {
      bad += 1;
      diffs.push({ expectId: opDef.expectId, reason: 'missing-expected' });
      continue;
    }
    const a = JSON.stringify(canonical(gotEnc));
    const b = JSON.stringify(canonical(expEnc));
    if (a !== b) {
      bad += 1;
      if (diffs.length < 10) diffs.push({ expectId: opDef.expectId, reason: 'mismatch', got: a.slice(0, 400), expected: b.slice(0, 400) });
    }
  }
  return { same: bad === 0, total: ops.length, bad, diffs: diffs };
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

const OP_CATALOG = {
  'meta.exports': '无输入。输出：snapshot/mapper/service/pp/fr 导出键与常量值；buyDerived 76 / activity 28 / win[30] 11 / chip 13 / openSeg 7 / anchors 146 空快照键序；mapper 退役导出绝迹布尔；service proto 26 名、stats 28 键、DEFAULTS、config 探针（num min 规则）；registry buyPoint policy 分布。',
  'primitives.bpTEndOf': '输入 {ticks:[{dt}]}；输出 bpTEndOf（null/NaN sticky 语义）。',
  'primitives.bpInWin': '输入 {tick:{dt}, tEnd, W}；输出 bool（半开 (tEnd-W,tEnd]；NaN 恒 false）。',
  'primitives.detectSwings': '输入 {rel:[{dt,priceBnb,price}], thrPct?}；输出 {points,legs,lastDir,ext}。',
  'snapshot.build': '输入 {rows, tokenMeta?, options?}；options.famousRoster: "default"(omit)|null|{injected:[lower wallets]}; options.arbBotWallets: null|{injected:[lower wallets]}; capped/anchorTickCount/signalInfo/cheatBurst 透传。输出完整 BuyPointSnapshot（tokenMeta/anchor/capped/dtBase/ticks/wallets/cheatDerived/buyDerived/signalInfo/cheatBurst）。',
  'snapshot.computeDerivedFromSnapshot': '输入 {rows,tokenMeta,options}；输出 buildSnapshotFromRows(...).derived（gate-layer B1c 对拍）。',
  'mapper.build': '输入 {answers, anchors?, anchorsOmitted?, chipGateEnabled?}；chipGateEnabled=true 时使用内存 Module._compile oracle（CHIP_GATE_ENABLED=true；仓库源不改）。输出 BuyPointObservation（dimensions 5 键/assessment/anchors 146 键）。',
  'mapper.chipOracleInfo': '无输入。输出 CHIP_GATE_ENABLED oracle 元数据（原/副本标志、替换行 sha256、源文件 sha 前后一致）。',
  'mapper.projectionDiff': '输入 {buyDerived}；程序化计算 anchors 键集 vs buyDerived 76 顶层键/嵌套字段的未投影清单（146 键精确键序 + 缺失清单）。',
  'pp.selectTopBuyers': '输入 {rows, opts?}；输出 top 买家数组。',
  'pp.median': '输入 {values}；median 非导出 → 输出 {exported:false}（中位行为由 pp.aggregate 覆盖）。',
  'pp.aggregate': '输入 {topBuyers, profiles($jsMap), opts?}；输出聚合观察段。',
  'pp.service': '输入 {config?, rows, dbSpec:{profiles?,profileError?,insertError?}, nowMs?}；构造 BuyPointCheckService 并直调 _participantProfile(rows)；输出 {result, stats{ppAggregated,ppErrors}, dbCalls, logs}（stub db 零网络）。',
  'service.prepareGateLayer': '输入 {config?, tokenAddress, tokenMeta?, context?, opts{anchorMs?}, pullSpec:{mode:ok|null|undefined|empty|rowsNotArray|throw|absent, rows?, anchorTickCount?, anchorTickCountOmitted?, capped?, partial?, message?}, arbBotSpec:{mode:inject,list}|absent, dbSpec, waitIdleSpec:{mode:immediate|hang|false}, timerMode:"virtual"|false, clockMs?}；输出 {result, stats, pullCalls, dbCalls, logs}。',
  'service.arbbotPreload': '输入 {config?, dbSpec:{profiles?,profileError?}, arbBotSpec?:{mode:inject,list}, clockMs?}；输出 {wallets(sorted), size, sameRef, stats, dbCalls, logs}。',
  'service.evaluateFactorPreBuy': '输入 {config?, tokenAddress, tokenMeta?, context?, opts?, prebuilt?|prebuiltFromPull?{rows,tokenMeta?,context?,pullSpec,tokenAddress?}, judgeMode?:"verdict"|"throw", judgeVerdict?, judgeErrorMessage?, pullSpec?, arbBotSpec?, dbSpec?, waitIdleSpec?, timerMode?, clockMs?}；输出 {result, stats, judgeCalls, judgeOpts, snapshotSummary, dbCalls, logs}（judge 经 module-cache 替换 stub 捕获 opts/snapshot；dbClient stub 零网络）。',
  'service.evaluateFactorBp': '输入 {config?, prebuilt? | prebuiltFromPull?:{rows,tokenMeta?,context?,pullSpec}, mapperError?:{message}, chainError?:"meta_getter"|"token_getter", prebuiltNull?, context?, opts:{stuffingOnly?,writeRow?,deferWriteRow?}, dbSpec:{insertError?}, clockMs?}；输出 {result, stats, version, insertedRows, dbCalls, logs}（stub dbClient 零网络；deferWriteRow 等异步写完成后返回）。chainError:"meta_getter" → 外层 catch chain_error；"token_getter" → catch 日志再读 token 二次抛错（JS quirk，编码为 $jsThrow）。',
  'gateLayer.resolveActivation': '输入 {policy}；输出 resolveGateActivation。',
  'gateLayer.usage': '输入 {activation}；输出 gateUsage。',
  'gateLayer.bpPlan': '输入 {activation,prep,fp,tpa?,af,cheat}；输出 gateLayerBpPlan。',
  'gateLayer.decide': '输入 decideGateLayer 入参（activation, prep, passLevels?, fp, tpa?, af, cheat, bp, trendFactors?, pointTypeInfo?）；输出决策对象。',
  'gateLayer.rows': '输入 buildGateLayerRows 入参；输出门行数组。',
  'gateLayer.summarize': '输入 {rows, primary?}；输出汇总。',
  'gateLayer.section': '输入 buildGateLayerSection 入参；输出 gateLayer 段。',
  'gateLayer.stuffingEqWallets': '输入 {bp}；输出塞单锚值。',
  'gateLayer.registryPolicies': '无输入。输出 29 个 pointType 的 policy.buyPoint、resolveGateActivation 与 gateUsage。',
  'judges.maliciousDump': '输入 {bd}；输出 judgeMaliciousDump(bd)（归 factor-checks.md retained_judges，纯函数 oracle）。',
  'judges.crashNumeric': '输入 {bd}；输出 judgeCrashNumeric(bd)。',
  'judges.crashForm': '输入 {bd}；输出 judgeCrashForm(bd)。',
  'manualAnchors.ref': '无输入。只读 scripts/buy-point/data/manual-anchors.json：输出 bytes/sha256/锚数/kind 分布/expect.bucket 分布/model 计数/questionVersion 分布/entryShape 3 锚/边界锚 locator。',
  'legacy.gateBuyPoint': 'jsOnly（Lead 裁定 Rust 不实现旧链）。输入 {config, tokenAddress, tokenMeta, context?, opts?, rows/pullSpec, llmSpec:{mode:immediate|error|deferred|never|load_error, answers?, message?}, dbSpec, factorMode?, mode:"call"|"call_twice"|"timeout_late"|"inflight_join", clockMs?}；虚拟定时器下驱动真实 gateBuyPoint/_chain；输出 result/results/late/stats/askCalls/dbCalls/logs。',
};

module.exports = {
  ROOT, BASELINE_COMMIT, SPEC_REL, FROZEN_NOW_MS,
  encode, decode, validateEncoded, sha256Hex, canonical,
  mods, loadChipOracle, mkCaptureLogger, withVirtualTimers, makeDb,
  executeOp, replayFixture, OP_CATALOG,
};
