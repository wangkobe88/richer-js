'use strict';
/**
 * M3 wallet-profile-scoring JS oracle harness（wallet-profile-builder / wallet-scorer /
 * low-level-bad-action / tiny-level-bad-action / good-action / tpa-gate 画像消费面）。
 *
 * 约定：
 *   - 全部期望来自真实 JS 模块执行（零 DB 零网络；假 supabase / 预填缓存 / 固定 Clock）。
 *   - 输入/期望编码 scripts/rust-parity/core-fixture-codec.cjs：
 *     NaN/±Infinity/-0 → $jsNumber；undefined → $jsUndefined；Map → $jsMap；Set → $jsSet；
 *     Error → $jsThrow（name/message 逐字）；缺失键不出现。
 *   - bad_action_by_human 每条 op 显式传快照（None=null / Some(∅)=[] / Some({0xAA})=['0xAA']），
 *     且每条 op 前后都重置模块态，不依赖跨用例全局状态。
 *   - TPA 画像消费面以既有 tpa-sell/tpa-gate.json 为权威；本 harness 仅新增真实 builder 的
 *     batch/metrics 直接调用（wallet.tpaScenario）。
 */

process.env.TZ = 'UTC';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE_COMMIT = '093732b3';
const SPEC_REL = 'docs/rust-migration/specs/richer-analysis/wallet-profile-scoring.md';
const FROZEN_NOW_MS = 1760000000000;

const codec = require('./core-fixture-codec.cjs');
const { encode, decode, validateEncoded } = codec;
const TPAH = require('./m3-tpa-sell-harness.cjs');
const { makeFakeSupabase, makeClock, withClock, sha256Hex } = TPAH;

const REQ = (rel) => require(path.join(ROOT, rel));

let MOD = null;
function mods() {
  if (MOD) return MOD;
  MOD = {
    B: REQ('src/services/wallet-profile-builder.js'),
    S: REQ('src/services/wallet-scorer.js'),
    LL: REQ('src/services/low-level-bad-action.js'),
    TL: REQ('src/services/tiny-level-bad-action.js'),
    GA: REQ('src/services/good-action.js'),
    TPA: REQ('src/market-analysis/tpa-gate.js'),
  };
  return MOD;
}

const THROWING_CLIENT = {
  get from() {
    throw new Error('DB_ACCESS: fake client from() 被触碰（零 DB 红线被破坏）');
  },
};

const hasOwn = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);

function mkCaptureLogger() {
  const logs = [];
  const mk = (level) => (...args) => {
    const msg = args.map((a) => (typeof a === 'string' ? a : (() => {
      try { return JSON.stringify(a); } catch (_) { return String(a); }
    })())).join(' ');
    logs.push({ level, msg });
  };
  return { logs, info: mk('info'), warn: mk('warn'), error: mk('error'), debug: mk('debug') };
}

function applyBadHuman(raw) {
  const S = mods().S;
  if (raw instanceof Set) S.setBadActionByHumanSet(new Set(raw));
  else if (Array.isArray(raw)) S.setBadActionByHumanSet(new Set(raw));
  else S.setBadActionByHumanSet(null);
}
function resetBadHuman() {
  mods().S.setBadActionByHumanSet(null);
}

function optArg(I, k) {
  return hasOwn(I, k) ? I[k] : undefined;
}

// ─────────────── CLI pure functions extraction（带源码 sha + 行锚校验） ───────────────

const CLI_PURE_ANCHORS = {
  bucketOf: { start: 95, end: 99 },
  walletKey: { start: 106, end: 108 },
  makeVisitor: { start: 114, end: 128 },
  normalizeTokenProfileRow: { start: 156, end: 165 },
};

let CLI_PURE = null;
function loadCliPure() {
  if (CLI_PURE) return CLI_PURE;
  const file = path.join(ROOT, 'scripts/build-wallet-profiles.cjs');
  const src = fs.readFileSync(file, 'utf8');
  const lines = src.split('\n');
  const consts = {
    BUCKETS: 64,
    MAX_TOTAL_TICKS: 20000000,
    PROGRESS_EVERY: 1000000,
  };
  const chunk = [];
  for (const [name, a] of Object.entries(CLI_PURE_ANCHORS)) {
    const text = lines.slice(a.start - 1, a.end).join('\n');
    if (!new RegExp(`function\\s+${name}\\s*\\(`).test(text)) {
      throw new Error(`CLI pure anchor drift: ${name} @ L${a.start}-${a.end}`);
    }
    chunk.push(text);
  }
  // 在函数上下文中求值（不执行 main / 不加载 dotenv / dbManager）
  const wrapper = `(function(){\n${chunk.join('\n')}\nreturn { bucketOf, walletKey, makeVisitor, normalizeTokenProfileRow };\n})()`;
  const fn = vm.runInNewContext(wrapper, {
    BUCKETS: consts.BUCKETS,
    MAX_TOTAL_TICKS: consts.MAX_TOTAL_TICKS,
    PROGRESS_EVERY: consts.PROGRESS_EVERY,
    console,
    Date,
  });
  CLI_PURE = fn;
  return CLI_PURE;
}

// ─────────────── TPA 画像 scenario（真实 builder/scorer + fake supabase） ───────────────

function mkStateFromSpec(s) {
  const fa = {};
  if (s && Object.prototype.hasOwnProperty.call(s, '_walletNetTokens')) {
    fa._walletNetTokens = s._walletNetTokens;
  } else if (s && Object.prototype.hasOwnProperty.call(s, 'walletNetTokens')) {
    const v = s.walletNetTokens;
    fa._walletNetTokens = v == null ? v : (v instanceof Map ? v : new Map(v));
  }
  if (s && Object.prototype.hasOwnProperty.call(s, '_walletRoutedBuyBnb')) {
    fa._walletRoutedBuyBnb = s._walletRoutedBuyBnb;
  } else if (s && Object.prototype.hasOwnProperty.call(s, 'walletRoutedBuyBnb')) {
    const v = s.walletRoutedBuyBnb;
    fa._walletRoutedBuyBnb = v == null ? v : (v instanceof Map ? v : new Map(v));
  }
  for (const k of ['creatorAddress', 'totalSupply', 'totalBuyTokens', 'totalSellTokens']) {
    if (s && Object.prototype.hasOwnProperty.call(s, k)) fa[k] = s[k];
  }
  return fa;
}

async function runTpaScenario(input) {
  const { TPA, S } = mods();
  const clock = makeClock(input.clock);
  return withClock(clock, async () => {
    const logger = mkCaptureLogger();
    const deps = Object.assign({}, input.deps || {}, { logger });
    const svc = new TPA.TpaGateService(input.config || {}, deps);
    let clientMode = 'throwing';
    let activeClient = THROWING_CLIENT;
    let getClientCalls = 0;
    svc._getClient = () => {
      getClientCalls++;
      if (clientMode === 'getterThrow') throw new Error('client getter boom');
      return activeClient;
    };
    const stepsOut = [];
    for (const step of input.steps || []) {
      const beforeCalls = getClientCalls;
      let dbStats = null;
      let value;
      const runWith = async (dbSpec, fn) => {
        if (dbSpec) {
          const fake = makeFakeSupabase(dbSpec);
          activeClient = fake;
          try {
            value = await fn();
          } finally {
            activeClient = THROWING_CLIENT;
            dbStats = fake.stats(step.maxQueries != null ? step.maxQueries : 8);
          }
        } else {
          value = await fn();
        }
      };
      try {
        switch (step.op) {
          case 'setNow': clock.setNow(step.value); value = clock.now(); break;
          case 'setGetClientMode': clientMode = step.mode || 'throwing'; value = clientMode; break;
          case 'presetCache': {
            if (Array.isArray(step.walletProfiles)) {
              for (const [addr, entry] of step.walletProfiles) svc._walletProfileCache.set(addr, entry);
            }
            if (Array.isArray(step.tokenProfiles)) {
              for (const [tok, val] of step.tokenProfiles) svc._tokenProfileCache.set(tok, val);
            }
            value = { walletCache: svc._walletProfileCache.size, tokenCache: svc._tokenProfileCache.size };
            break;
          }
          case 'setWalletTicksIndex': value = svc.setWalletTicksIndex(step.ticks); break;
          case 'initWalletTicksBuffer': value = svc.initWalletTicksBuffer(); break;
          case 'ingestWalletTick': value = svc.ingestWalletTick(step.tick); break;
          case 'setBadHuman': applyBadHuman(step.addresses); value = null; break;
          case 'packProfile': {
            const built = step.built;
            if (hasOwn(step, 'runtime')) value = svc._packProfile(built, step.runtime);
            else value = svc._packProfile(built);
            break;
          }
          case 'normalizeTokenProfile': value = svc._normalizeTokenProfile(step.r); break;
          case 'buildProfileFromTicks':
            await runWith(step.db, () => {
              if (hasOwn(step, 'opts')) return svc._buildProfileFromTicks(step.ticks, activeClient, step.asOfMs, step.opts);
              return svc._buildProfileFromTicks(step.ticks, activeClient, step.asOfMs);
            });
            break;
          case 'computeWalletProfilesBatch':
            await runWith(step.db, () => svc._computeWalletProfilesBatch(step.holders, step.asOfTime));
            break;
          case 'computeWalletProfile':
            await runWith(step.db, () => {
              if (hasOwn(step, 'opts')) return svc._computeWalletProfile(step.address, step.asOfTime, step.opts);
              return svc._computeWalletProfile(step.address, step.asOfTime);
            });
            break;
          case 'fetchAndBuildProfile':
            await runWith(step.db, () => {
              if (hasOwn(step, 'opts')) return svc._fetchAndBuildProfile(step.address, step.asOfTime, step.opts);
              return svc._fetchAndBuildProfile(step.address, step.asOfTime);
            });
            break;
          case 'computeHolderMetrics':
            await runWith(step.db, () => svc._computeHolderMetrics(step.topHolders, mkStateFromSpec(step.faState || {}), step.asOfTime));
            break;
          case 'computeWalletScores': {
            const profiles = step.walletProfiles;
            const res = svc._computeWalletScores(profiles, step.holdingFactors);
            value = { result: res, walletProfiles: profiles };
            break;
          }
          case 'call': {
            const fn = svc[step.method];
            if (typeof fn !== 'function') throw new Error(`harness: 未知 service 方法 ${step.method}`);
            const args = step.args || [];
            await runWith(step.db, () => fn.apply(svc, args));
            break;
          }
          case 'state': {
            const wKeys = [...svc._walletProfileCache.keys()];
            const tKeys = [...svc._tokenProfileCache.keys()];
            value = {
              walletProfileCache: { size: wKeys.length, keys: wKeys.length <= 20 ? wKeys : [...wKeys.slice(0, 5), '...', ...wKeys.slice(-5)] },
              tokenProfileCache: { size: tKeys.length, keys: tKeys.length <= 300 ? tKeys : [...tKeys.slice(0, 5), '...', ...tKeys.slice(-5)] },
              walletTicks: svc._walletTicksPreloaded ? svc._walletTicksPreloaded.size : null,
              tokenTicks: svc._tokenTicksPreloaded ? svc._tokenTicksPreloaded.size : null,
              liveTicksTrimmedRows: svc._liveTicksTrimmedRows,
            };
            break;
          }
          default:
            throw new Error(`harness: 未知 scenario step ${step.op}`);
        }
        stepsOut.push({ op: step.op, value, db: dbStats, getClientCallsDelta: getClientCalls - beforeCalls });
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        stepsOut.push({ op: step.op, value: err, db: dbStats, getClientCallsDelta: getClientCalls - beforeCalls });
      }
    }
    resetBadHuman();
    return { steps: stepsOut, logs: logger.logs.map((l) => `${l.level}:${l.msg}`), getClientCalls };
  });
}

// ─────────────── op 实现 ───────────────

async function executeOp(op, I) {
  const { B, S, LL, TL, GA } = mods();
  switch (op) {
    case 'wallet.amountBucket': return B.amountBucket(I.value);
    case 'wallet.minIgnoreNull': return B.minIgnoreNull(...(I.vals || []));
    case 'wallet.buildProfile': {
      const ticks = I.ticks;
      const tp = optArg(I, 'tokenProfiles');
      const opts = optArg(I, 'opts');
      if (hasOwn(I, 'opts')) return B.buildProfileFromTicks(ticks, tp, opts);
      return B.buildProfileFromTicks(ticks, tp);
    }
    case 'wallet.mergeOfflineProfile': {
      const off = optArg(I, 'offline');
      const inc = optArg(I, 'inc');
      if (hasOwn(I, 'offline') && hasOwn(I, 'inc')) return B.mergeOfflineProfile(off, inc);
      if (hasOwn(I, 'offline')) return B.mergeOfflineProfile(off);
      return B.mergeOfflineProfile();
    }
    case 'wallet.mergeOfflineFrozen': {
      const off = Object.freeze(I.offline || {});
      return B.mergeOfflineProfile(off, I.inc || {});
    }
    case 'wallet.mergeOfflinePrimitive': return B.mergeOfflineProfile(I.offline, I.inc || {});
    case 'wallet.mergeOfflineMutation': {
      const off = I.offline || {};
      const result = B.mergeOfflineProfile(off, I.inc || {});
      return { result, offlineAfter: off };
    }
    case 'wallet.exportFrozenFlags': return {
      defaultParamsFrozen: Object.isFrozen(S.DEFAULT_PARAMS),
      strategiesFrozen: Object.isFrozen(S.STRATEGIES),
      badBuyCategoriesFrozen: Object.isFrozen(B.BAD_BUY_CATEGORIES),
      lowLevelConfigFrozen: Object.isFrozen(LL.DEFAULT_CONFIG),
    };
    case 'wallet.mergeLowLevelIdentity': {
      const r = LL.mergeLowLevelBadAction(I.o, I.i);
      return {
        sameRefO: r === I.o,
        sameRefI: r === I.i,
        nullResult: r === null,
      };
    }
    case 'wallet.lowLevelBadAction': {
      const cfg = optArg(I, 'config');
      const tp = optArg(I, 'tpMap');
      if (hasOwn(I, 'config')) return LL.computeLowLevelBadAction(I.ticks, tp, cfg);
      return LL.computeLowLevelBadAction(I.ticks, tp);
    }
    case 'wallet.tinyLevelBadAction': {
      const cfg = optArg(I, 'config');
      const tp = optArg(I, 'tpMap');
      if (hasOwn(I, 'config')) return TL.computeTinyLevelBadAction(I.ticks, tp, cfg);
      return TL.computeTinyLevelBadAction(I.ticks, tp);
    }
    case 'wallet.goodAction': {
      const cfg = optArg(I, 'config');
      const tp = optArg(I, 'tpMap');
      if (hasOwn(I, 'config')) return GA.computeGoodAction(I.ticks, tp, cfg);
      return GA.computeGoodAction(I.ticks, tp);
    }
    case 'wallet.mergeLowLevelBadAction': return LL.mergeLowLevelBadAction(I.o, I.i);
    case 'wallet.mergeGoodAction': return GA.mergeGoodAction(I.o, I.i);
    case 'wallet.defaultParams': return S.DEFAULT_PARAMS;
    case 'wallet.strategyKeys': return Object.keys(S.STRATEGIES);
    case 'wallet.scoreProfile': {
      applyBadHuman(optArg(I, 'badHuman'));
      try {
        const profile = I.profile;
        const opts = optArg(I, 'opts');
        if (hasOwn(I, 'opts')) return S.scoreProfile(profile, opts);
        return S.scoreProfile(profile);
      } finally { resetBadHuman(); }
    }
    case 'wallet.applyLowFloatPenalty': {
      const prev = I.prev;
      const ctx = optArg(I, 'ctx');
      const params = optArg(I, 'params');
      if (hasOwn(I, 'params')) return S.applyLowFloatPenalty(prev, ctx, params);
      return S.applyLowFloatPenalty(prev, ctx);
    }
    case 'wallet.aggregateTokenScore': {
      const sh = I.scoredHolders;
      const hf = optArg(I, 'holdingFactors');
      const ws = optArg(I, 'walletScore');
      const po = optArg(I, 'paramsOverride');
      return S.aggregateTokenScore(sh, hf, ws, po);
    }
    case 'wallet.scoreTokenFromHolders': {
      applyBadHuman(optArg(I, 'badHuman'));
      try {
        const profiles = I.walletProfiles;
        const hf = optArg(I, 'holdingFactors');
        const ws = optArg(I, 'walletScore');
        const po = optArg(I, 'paramsOverride');
        const res = S.scoreTokenFromHolders(profiles, hf, ws, po);
        return { result: res, walletProfiles: profiles };
      } finally { resetBadHuman(); }
    }
    case 'wallet.classifyHolderDetail': {
      applyBadHuman(optArg(I, 'badHuman'));
      try { return S.classifyHolderDetail(I.profile); } finally { resetBadHuman(); }
    }
    case 'wallet.classifyHolder': {
      applyBadHuman(optArg(I, 'badHuman'));
      try { return S.classifyHolder(I.profile); } finally { resetBadHuman(); }
    }
    case 'wallet.zhuangSubtype': {
      applyBadHuman(optArg(I, 'badHuman'));
      try { return S.zhuangSubtype(I.profile); } finally { resetBadHuman(); }
    }
    case 'wallet.computeZhuangRetail': {
      applyBadHuman(optArg(I, 'badHuman'));
      try { return S.computeZhuangRetail(I.scoredHolders); } finally { resetBadHuman(); }
    }
    case 'wallet.computeZhuangRetailRatio': return S.computeZhuangRetailRatio(I.zr);
    case 'wallet.isSniperLikeProfile': return S.isSniperLikeProfile(I.profile);
    case 'wallet.normalizeTokenProfile': return mods().TPA.TpaGateService.prototype._normalizeTokenProfile(I.r);
    case 'wallet.packProfile': {
      if (hasOwn(I, 'runtime')) return mods().TPA.TpaGateService.prototype._packProfile.call(null, I.built, I.runtime);
      return mods().TPA.TpaGateService.prototype._packProfile.call(null, I.built);
    }
    case 'wallet.normalizeTokenProfileRow': return loadCliPure().normalizeTokenProfileRow(I.r);
    case 'wallet.bucketOf': return loadCliPure().bucketOf(I.addr);
    case 'wallet.bucketOfDistribution': {
      const pure = loadCliPure();
      const count = I.count || 1000;
      const counts = new Array(64).fill(0);
      for (let i = 0; i < count; i++) {
        const addr = '0x' + i.toString(16).padStart(16, '0');
        counts[pure.bucketOf(addr)] += 1;
      }
      return { counts, min: Math.min(...counts), max: Math.max(...counts), zero: counts.filter((x) => x === 0).length };
    }
    case 'wallet.walletKey': return loadCliPure().walletKey(I.tick);
    case 'wallet.makeVisitor': {
      const logs = [];
      const origLog = console.log;
      console.log = (...a) => { logs.push(a.map(String).join(' ')); };
      const calls = [];
      let threw = null;
      try {
        const v = loadCliPure().makeVisitor(I.sinceMs === undefined ? null : I.sinceMs, (t, bt, w) => {
          calls.push({ t, bt, w });
        }, I.label != null ? I.label : 'test');
        for (const t of (I.ticks || [])) {
          try { v(t); } catch (e) { threw = new Error(e && e.message ? e.message : String(e)); break; }
        }
      } finally { console.log = origLog; }
      const out = { calls, logs };
      if (threw) out.threw = threw;
      return out;
    }
    case 'wallet.visitorGuard': {
      const logs = [];
      const origLog = console.log;
      console.log = (...a) => { logs.push(a.map(String).join(' ')); };
      let threw = null;
      let thrownAt = null;
      try {
        const v = loadCliPure().makeVisitor(null, () => {}, 'guard');
        const tick = {};
        for (let i = 1; i <= 20000001; i++) {
          try { v(tick); } catch (e) { threw = new Error(e && e.message ? e.message : String(e)); thrownAt = i; break; }
        }
      } finally { console.log = origLog; }
      return { logs, threw, thrownAt };
    }
    case 'wallet.tpaScenario': return runTpaScenario(I);
    default:
      throw new Error(`harness: 未知 op "${op}"`);
  }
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
    const a = JSON.stringify(canon(gotEnc));
    const b = JSON.stringify(canon(expect[opDef.expectId]));
    if (a !== b) {
      bad += 1;
      if (diffs.length < 10) diffs.push({ expectId: opDef.expectId, reason: 'mismatch', got: a.slice(0, 300), expected: b.slice(0, 300) });
    }
  }
  return { same: bad === 0, total: ops.length, bad, diffs };
}

function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
    return out;
  }
  return v;
}


// ─────────────── GlobalTickCache state machine scenario（fixture #19） ───────────────

function isIoErrMsg(msg) {
  return /(gzip|zlib|header check|unexpected end|incorrect data check|JSON\.parse|Unexpected token|expected value|invalid|not valid JSON)/i.test(msg);
}

function normCacheErr(e) {
  const msg = e && e.message ? String(e.message) : String(e);
  const WRAP = 'global tick cache 读失败已删除，请重跑: ';
  if (msg.startsWith(WRAP)) {
    const inner = msg.slice(WRAP.length);
    return WRAP + (isIoErrMsg(inner) ? '<io-error>' : inner);
  }
  if (isIoErrMsg(msg)) return '<io-error>';
  return msg;
}

async function withFixedDate(clock, fn) {
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(clock.now());
      else super(...args);
    }
    static now() { return clock.now(); }
  }
  global.Date = FakeDate;
  try {
    return await fn();
  } finally {
    global.Date = RealDate;
  }
}

async function runTickCacheScenario(spec) {
  const clock = makeClock(spec.clock || { mode: 'fixed', value: FROZEN_NOW_MS });
  return withFixedDate(clock, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-tc-'));
    const oldCwd = process.cwd();
    const ignoreAbortNoise = (reason) => {
      const m = reason && reason.message ? String(reason.message) : String(reason);
      if (m.includes('wallet-tc-') && m.includes('.tmp')) return;
      throw reason;
    };
    process.on('unhandledRejection', ignoreAbortNoise);
    process.chdir(tmp);
    try {
      const cacheDir = path.join(tmp, 'data', 'tick-cache');
      const dataPath = path.join(cacheDir, 'global-wallet-profiles.jsonl.gz');
      const metaPath = path.join(cacheDir, 'global-wallet-profiles.meta.json');
      const stepsOut = [];
      let cacheLogs = [];
      let GTC = null;
      let cache = null;
      const normLog = (msg) => {
        const P = '[GlobalTickCache] FRESH 读失败(';
        if (msg.startsWith(P)) {
          const end = msg.indexOf(') →');
          if (end > P.length) {
            const inner = msg.slice(P.length, end);
            if (isIoErrMsg(inner)) {
              return `${P}<io-error>) → 删缓存（下次重拉），本次中止`;
            }
          }
        }
        return msg;
      };
      const ensureLoaded = () => {
        if (cache) return;
        const tdcPath = require.resolve(path.join(ROOT, 'scripts/wallet-profiles/lib/tick-data-cache.js'));
        delete require.cache[tdcPath];
        GTC = require(tdcPath);
        cache = new GTC({
          info: (m) => cacheLogs.push(`info:${normLog(m)}`),
          error: (m) => cacheLogs.push(`error:${normLog(m)}`),
        });
      };
      const stateOf = (compact) => {
        let meta = null;
        if (fs.existsSync(metaPath)) {
          try {
            const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            meta = {
              maxId: raw && Object.prototype.hasOwnProperty.call(raw, 'maxId') ? raw.maxId : '__MISSING__',
              rows: raw && Object.prototype.hasOwnProperty.call(raw, 'rows') ? raw.rows : '__MISSING__',
              savedAt: raw && Object.prototype.hasOwnProperty.call(raw, 'savedAt') ? raw.savedAt : '__MISSING__',
              columnsTag: raw && Object.prototype.hasOwnProperty.call(raw, 'columnsTag') ? raw.columnsTag : '__MISSING__',
              gzipBytesMatches: !!(raw && typeof raw.gzipBytes === 'number' && fs.existsSync(dataPath) && raw.gzipBytes === fs.statSync(dataPath).size),
            };
          } catch (_) { meta = 'malformed'; }
        }
        let dataRows = null;
        if (fs.existsSync(dataPath)) {
          try {
            const text = zlib.gunzipSync(fs.readFileSync(dataPath)).toString('utf8');
            dataRows = [];
            for (const line of text.split('\n')) if (line) dataRows.push(JSON.parse(line));
          } catch (_) { dataRows = 'corrupt'; }
        }
        if (compact && Array.isArray(dataRows)) {
          dataRows = {
            count: dataRows.length,
            firstId: dataRows.length ? (Object.prototype.hasOwnProperty.call(dataRows[0], 'id') ? dataRows[0].id : null) : null,
            lastId: dataRows.length ? (Object.prototype.hasOwnProperty.call(dataRows[dataRows.length - 1], 'id') ? dataRows[dataRows.length - 1].id : null) : null,
          };
        }
        return { dataExists: fs.existsSync(dataPath), metaExists: fs.existsSync(metaPath), meta, dataRows };
      };
      for (const step of spec.steps || []) {
        if (step.op === 'writeCache' || step.op === 'writeCorrupt') {
          fs.mkdirSync(cacheDir, { recursive: true });
          const corruptData = step.op === 'writeCorrupt' || step.corruptData === true;
          const rows = step.rows || [];
          let bytes;
          if (corruptData) bytes = Buffer.from(step.corruptBytes || 'not gzip data', 'utf8');
          else {
            if (step.rawBody != null) bytes = zlib.gzipSync(Buffer.from(step.rawBody, 'utf8'));
            else bytes = zlib.gzipSync(Buffer.from(rows.map((r) => JSON.stringify(r) + '\n').join(''), 'utf8'));
          }
          fs.writeFileSync(dataPath, bytes);
          const m = step.meta || {};
          if (m.malformed) {
            fs.writeFileSync(metaPath, m.malformed);
          } else if (!m.skip) {
            const metaObj = {};
            if (m.maxId !== '__missing__') metaObj.maxId = m.maxId != null ? m.maxId : rows.reduce((a, r) => Math.max(a, Number(r.id) || 0), 0);
            if (m.rows !== '__missing__') metaObj.rows = m.rows != null ? m.rows : rows.length;
            if (m.gzipBytes !== undefined) metaObj.gzipBytes = m.gzipBytes;
            else metaObj.gzipBytes = bytes.length + (m.sizeDelta || 0);
            metaObj.savedAt = m.savedAt != null ? m.savedAt : new Date(FROZEN_NOW_MS).toISOString();
            if (m.columnsTag !== '__missing__') metaObj.columnsTag = m.columnsTag !== undefined ? m.columnsTag : 'tag';
            fs.writeFileSync(metaPath, JSON.stringify(metaObj));
          }
          if (step.removeData) { try { fs.unlinkSync(dataPath); } catch (_) {} }
          if (step.removeMeta) { try { fs.unlinkSync(metaPath); } catch (_) {} }
          stepsOut.push({ op: step.op, state: stateOf(step.compact === true) });
          continue;
        }
        if (step.op === 'removeFile') {
          if (step.file === 'data') { try { fs.unlinkSync(dataPath); } catch (_) {} }
          else if (step.file === 'meta') { try { fs.unlinkSync(metaPath); } catch (_) {} }
          stepsOut.push({ op: 'removeFile', state: stateOf() });
          continue;
        }
        if (step.op === 'state') {
          stepsOut.push({ op: 'state', state: stateOf(step.compact === true) });
          continue;
        }
        if (step.op === 'clear') {
          ensureLoaded();
          cache.clear();
          stepsOut.push({ op: 'clear', state: stateOf() });
          continue;
        }
        if (step.op === 'forEachTick') {
          ensureLoaded();
          const logStart = cacheLogs.length;
          const visited = [];
          const fetchCalls = [];
          let pageIdx = 0;
          let dbMaxCalls = 0;
          let gapCalls = 0;
          const pages = step.pages || [];
          const dbMaxSpec = step.dbMax || { kind: 'ok', value: null };
          const gapFn = step.observeGap ? async () => {
            gapCalls += 1;
            if (step.gapThrowAt && gapCalls === step.gapThrowAt) throw new Error(step.gapErrorMessage || 'gap boom');
          } : undefined;
          const deps = {
            fetchPage: async (afterId) => {
              pageIdx += 1;
              fetchCalls.push({ afterId: afterId === undefined ? null : afterId });
              if (step.failPageAt && pageIdx === step.failPageAt) {
                throw new Error(step.pageErrorMessage || 'page boom');
              }
              return (pages[pageIdx - 1] || []).slice();
            },
            dbMaxId: async () => {
              dbMaxCalls += 1;
              if (dbMaxSpec.kind === 'err') throw new Error(dbMaxSpec.message || 'dbmax boom');
              return dbMaxSpec.value === undefined ? null : dbMaxSpec.value;
            },
            visit: (row) => {
              const id = row && Object.prototype.hasOwnProperty.call(row, 'id') ? row.id : undefined;
              visited.push(id);
              if (step.visitThrowAtId !== undefined && id === step.visitThrowAtId) {
                throw new Error(step.visitErrorMessage || 'visit boom');
              }
            },
            onPageGap: gapFn,
            columnsTag: Object.prototype.hasOwnProperty.call(step, 'columnsTag') ? step.columnsTag : undefined,
          };
          let result = null;
          let error = null;
          try {
            result = await cache.forEachTick(deps);
          } catch (e) {
            error = normCacheErr(e);
          }
          stepsOut.push({
            op: 'forEachTick',
            result,
            error,
            visited,
            fetchCalls,
            dbMaxCalls,
            gapCalls,
            logs: cacheLogs.slice(logStart),
          });
          continue;
        }
        throw new Error(`harness: 未知 tick-cache step ${step.op}`);
      }
      return { steps: stepsOut };
    } finally {
      await new Promise((r) => setImmediate(r));
      process.chdir(oldCwd);
      await new Promise((r) => setImmediate(r));
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
      await new Promise((r) => setImmediate(r));
      process.removeListener('unhandledRejection', ignoreAbortNoise);
    }
  });
}

module.exports = {
  ROOT, BASELINE_COMMIT, SPEC_REL, FROZEN_NOW_MS,
  encode, decode, validateEncoded, sha256Hex,
  executeOp, replayFixture, runTickCacheScenario, normCacheErr,
  mods, loadCliPure, CLI_PURE_ANCHORS,
  makeFakeSupabase, makeClock, withClock, mkCaptureLogger,
};
