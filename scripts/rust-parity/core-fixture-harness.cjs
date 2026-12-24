'use strict';
/**
 * M1-T3 core 纯模块 fixture 录制 harness：
 *   - 解码 fixture 输入 → 调用真实 JS 模块 → 编码输出（含 steps 状态机协议）
 *   - real 模式：假 Date.now / setTimeout / clearTimeout（§3.5 FakeScheduler 步进协议），零真实 sleep
 *   - 所有 expected 均由真实 JS 模块运行得出，不手写猜测
 */
const fs = require('fs');
const path = require('path');
const { encode, decode } = require('./core-fixture-codec.cjs');

const hasOwn = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const S = 1_700_000_000_000;

// ───────────────────────── FakeScheduler（§3.5） ─────────────────────────
class FakeScheduler {
  constructor(initialClock = 0) {
    this.clock = initialClock;
    this.seq = 0;
    this.timers = new Map(); // handle -> {handle,dueMs,seq,token,kind,cb}
    this.events = { scheduled: [], cleared: [], fired: [] };
    this.tokenCtx = null;
    this.fireCtx = null;
    this._installed = false;
    this._orig = null;
  }
  install() {
    if (this._installed) return;
    this._orig = { now: Date.now, setTimeout: global.setTimeout, clearTimeout: global.clearTimeout };
    Date.now = () => this.clock;
    global.setTimeout = (cb, delay) => this.schedule(cb, delay);
    global.clearTimeout = (h) => this.clear(h);
    this._installed = true;
  }
  restore() {
    if (!this._installed) return;
    Date.now = this._orig.now;
    global.setTimeout = this._orig.setTimeout;
    global.clearTimeout = this._orig.clearTimeout;
    this._installed = false;
  }
  beginTouch(token) {
    this.tokenCtx = { token, count: 0 };
  }
  endTouch() {
    this.tokenCtx = null;
  }
  schedule(cb, delay) {
    const seq = ++this.seq;
    const handle = seq;
    let d;
    if (delay === undefined || delay === null) d = 0;
    else if (typeof delay === 'number') d = delay;
    else d = Number(delay);
    if (Number.isNaN(d) || d === -Infinity || d < 0) d = 0;
    // d === Infinity：dueMs=Infinity（永不到期，§3.5）
    let token = null;
    let kind = 'Debounce';
    if (this.tokenCtx) {
      this.tokenCtx.count++;
      token = this.tokenCtx.token;
      kind = this.tokenCtx.count === 1 ? 'Debounce' : 'MaxWait';
    } else if (this.fireCtx) {
      token = this.fireCtx.token;
    }
    const dueMs = this.clock + d;
    const timer = { handle, dueMs, seq, token, kind, cb };
    this.timers.set(handle, timer);
    this.events.scheduled.push({ handle, dueMs, seq, token, kind });
    return handle;
  }
  clear(handle) {
    if (handle === undefined || handle === null || handle === 0) return;
    const t = this.timers.get(handle);
    if (!t) return;
    this.timers.delete(handle);
    this.events.cleared.push({ handle: t.handle, dueMs: t.dueMs, seq: t.seq, token: t.token, kind: t.kind });
  }
  earliestDue() {
    let best = null;
    for (const t of this.timers.values()) {
      if (t.dueMs <= this.clock) {
        if (!best || t.dueMs < best.dueMs || (t.dueMs === best.dueMs && t.seq < best.seq)) best = t;
      }
    }
    return best;
  }
  fireNextDue() {
    const t = this.earliestDue();
    if (!t) return null;
    this.timers.delete(t.handle);
    const firedAt = this.clock;
    const ev = { handle: t.handle, dueMs: t.dueMs, seq: t.seq, token: t.token, kind: t.kind, firedAt };
    this.events.fired.push(ev);
    const prevFire = this.fireCtx;
    const prevTouch = this.tokenCtx;
    this.fireCtx = { token: t.token };
    this.tokenCtx = null;
    try {
      t.cb();
    } finally {
      this.fireCtx = prevFire;
      this.tokenCtx = prevTouch;
    }
    return { handle: t.handle, token: t.token, kind: t.kind, firedAt };
  }
  advanceClock(toMs) {
    this.clock = toMs;
  }
  runUntilIdle(maxSteps = 1000) {
    let n = 0;
    while (this.earliestDue() !== null) {
      if (n >= maxSteps) throw new Error(`runUntilIdle 超出 maxSteps=${maxSteps}`);
      this.fireNextDue();
      n++;
    }
    return n;
  }
  drain() {
    const out = {
      scheduled: this.events.scheduled.slice(),
      cleared: this.events.cleared.slice(),
      fired: this.events.fired.slice(),
    };
    this.events = { scheduled: [], cleared: [], fired: [] };
    return out;
  }
}

// ───────────────────────── 快照辅助 ─────────────────────────
function sellConfirmEntrySnapshot(e) {
  return {
    startTs: e.startTs,
    ticksSeen: e.ticksSeen,
    tick: e.tick,
    seenKeys: e.seenKeys, // Set → encode 为 $jsSet 插入序
    debounceMs: e.debounceMs,
    minTicks: e.minTicks,
    maxWaitMs: e.maxWaitMs,
    armed: e.armed,
    typeKey: e.typeKey,
  };
}
function sellConfirmPendingSnapshot(d) {
  return [...d.pending.entries()].map(([token, e]) => ({ token, entry: sellConfirmEntrySnapshot(e) }));
}
function tickDebouncerEntrySnapshot(e, mode) {
  if (mode === 'virtual') return { burstStart: e.burstStart, lastTouch: e.lastTouch, tick: e.tick };
  return { burstStart: e.burstStart, tick: e.tick };
}
function tickDebouncerPendingSnapshot(d) {
  return [...d.pending.entries()].map(([token, e]) => ({ token, entry: tickDebouncerEntrySnapshot(e, d._mode) }));
}
function throttleStats(t) {
  return {
    cooldownMs: t.cooldownMs,
    maxPerToken: t.maxPerToken,
    cooldownTicks: t.cooldownTicks,
    size: t.size,
    cooldownDropped: t.cooldownDropped,
    tickDropped: t.tickDropped,
    capDropped: t.capDropped,
  };
}
function fprEntrySnapshot(p) {
  if (!p) return null;
  return {
    legId: p.legId,
    signalId: p.signalId,
    budget: p.budget,
    remaining: p.remaining,
    attempts: p.attempts,
    registeredAt: p.registeredAt,
    lastEvalAt: p.lastEvalAt,
    strategyName: p.strategyName,
    skips: p.skips,
  };
}
function fprPendingSnapshot(tk) {
  return [...tk._pendings.entries()].map(([token, p]) => ({ token, entry: fprEntrySnapshot(p) }));
}

// ───────────────────────── 单次调用 op ─────────────────────────
function runBlockClockOp(mod, caseDef) {
  const op = caseDef.op;
  if (op === 'DEFAULT_BLOCK_INTERVAL_MS') return mod.DEFAULT_BLOCK_INTERVAL_MS;
  if (op === 'ctor') {
    const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : undefined;
    const clock = new mod.BlockClock(ctor);
    return { blockIntervalMs: clock.blockIntervalMs };
  }
  const input = hasOwn(caseDef, 'input') ? decode(caseDef.input) : {};
  if (op === 'annotate') {
    const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : undefined;
    const clock = new mod.BlockClock(ctor);
    const ticks = input.ticks;
    const repeat = input.repeat === undefined ? 1 : input.repeat;
    const counts = [];
    for (let r = 0; r < repeat; r++) counts.push(clock.annotate(ticks));
    return { counts, ticks, stats: { ...clock.stats } };
  }
  if (op === 'randomStreams') {
    return runRandomStreams(mod, input);
  }
  if (op === 'stallStream') {
    return runStallStream(mod, input);
  }
  if (op === 'fastStream440') {
    return runFastStream440(mod, input);
  }
  throw new Error(`block-clock 未知 op: ${op}`);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randomTicksForRun(input, targetRun) {
  const rand = mulberry32(input.seed);
  let out = null;
  for (let run = 0; run <= targetRun; run++) {
    const p0 = rand() * 1000;
    let truth = input.startTs + p0;
    const ticks = [];
    for (let k = 0; k < input.blocks; k++) {
      ticks.push({ blockNumber: input.firstBlockNumber + k, blockTimeMs: Math.floor(truth / 1000) * 1000 });
      truth += input.intervalMs + (rand() - 0.5) * 2 * input.jitterMs;
    }
    if (run === targetRun) out = ticks;
  }
  return out;
}
function runRandomStreams(mod, input) {
  const rand = mulberry32(input.seed);
  let allSecOk = true, mono = true, gapOk = true, convergeOk = true;
  let minGap = Infinity, maxOffAfter20 = 0;
  for (let run = 0; run < input.runs; run++) {
    const c = new mod.BlockClock();
    const p0 = rand() * 1000;
    let truth = input.startTs + p0;
    let prevVt = -Infinity;
    const offs = [];
    for (let k = 0; k < input.blocks; k++) {
      const vt = c.timeOf(input.firstBlockNumber + k, Math.floor(truth / 1000) * 1000);
      if (Math.floor(vt / 1000) !== Math.floor(truth / 1000)) allSecOk = false;
      if (vt < prevVt) mono = false;
      if (k > 0) {
        const g = vt - prevVt;
        if (g < input.minGapBoundMs) gapOk = false;
        if (g < minGap) minGap = g;
      }
      offs.push(Math.abs(truth - vt));
      prevVt = vt;
      truth += input.intervalMs + (rand() - 0.5) * 2 * input.jitterMs;
    }
    const after = offs.slice(input.convergeAfterBlocks);
    if (after.length) maxOffAfter20 = Math.max(maxOffAfter20, ...after);
    if (after.some((o) => o >= input.convergeTolMs)) convergeOk = false;
  }
  return { allSecOk, mono, gapOk, convergeOk, maxOffAfter20, minGap };
}
function runStallStream(mod, input) {
  const arr = [];
  let t = input.startMs;
  let extra = 0;
  for (let b = 0; b < input.N; b++) {
    arr.push({ block_number: input.firstBlockNumber + b, timestamp: Math.floor((t + extra) / 1000) * 1000 });
    t += input.intervalMs;
    if ((b + 1) % input.stallEvery === 0) extra += input.stallExtraMs;
  }
  const runStream = (intervalMs) => {
    const c = intervalMs === undefined ? new mod.BlockClock() : new mod.BlockClock({ blockIntervalMs: intervalMs });
    let prev = null;
    let minGap = Infinity;
    for (const x of arr) {
      const vt = c.timeOf(x.block_number, x.timestamp);
      if (prev !== null) minGap = Math.min(minGap, vt - prev);
      prev = vt;
    }
    return { blockIntervalMs: c.blockIntervalMs, stats: { ...c.stats }, cadence: c.checkCadence(), minGap };
  };
  const last = arr[arr.length - 1];
  const first = arr[0];
  const avgInterval = (last.timestamp - first.timestamp) / (last.block_number - first.block_number);
  return { avgInterval, proto: runStream(undefined), avgRun: runStream(avgInterval) };
}
function runFastStream440(mod, input) {
  const arr = [];
  let t = input.startMs;
  for (let b = 0; b < input.N; b++) {
    arr.push({ block_number: input.firstBlockNumber + b, timestamp: Math.floor(t / 1000) * 1000 });
    t += input.intervalMs;
  }
  const runStream = (intervalMs) => {
    const c = intervalMs === undefined ? new mod.BlockClock() : new mod.BlockClock({ blockIntervalMs: intervalMs });
    let prev = null;
    let minGap = Infinity;
    for (const x of arr) {
      const vt = c.timeOf(x.block_number, x.timestamp);
      if (prev !== null) minGap = Math.min(minGap, vt - prev);
      prev = vt;
    }
    return { blockIntervalMs: c.blockIntervalMs, stats: { ...c.stats }, cadence: c.checkCadence(), minGap };
  };
  return { run450: runStream(undefined), run440: runStream(input.overrideIntervalMs) };
}

function runSellDebounceOp(mod, caseDef) {
  const op = caseDef.op;
  const input = hasOwn(caseDef, 'input') ? decode(caseDef.input) : {};
  if (op === 'RETIRED_WS_SELL_DEBOUNCE_KEYS') return mod.RETIRED_WS_SELL_DEBOUNCE_KEYS;
  if (op === 'retiredSellDebounceKeys') {
    return mod.retiredSellDebounceKeys(hasOwn(input, 'wsSection') ? input.wsSection : undefined);
  }
  if (op === 'sellDebouncerCtorParams') {
    const fn = () => {};
    const cp = mod.sellDebouncerCtorParams(input.mode, fn);
    if (cp.onFire !== fn) throw new Error('sellDebouncerCtorParams onFire 透传断言失败');
    return { debounceMs: cp.debounceMs, minTicks: cp.minTicks, maxWaitMs: cp.maxWaitMs, mode: cp.mode };
  }
  if (op === 'sellLegDebounceByType') {
    return mod.sellLegDebounceByType(hasOwn(input, 'strategy') ? input.strategy : undefined);
  }
  if (op === 'resolveSellLegDebounce') {
    const strategy = hasOwn(input, 'strategy') ? input.strategy : undefined;
    if (hasOwn(input, 'typeKey')) return mod.resolveSellLegDebounce(strategy, input.typeKey);
    return mod.resolveSellLegDebounce(strategy);
  }
  if (op === 'sellDebounceBypassTrace') return mod.sellDebounceBypassTrace();
  if (op === 'sellDebounceFireTrace') return mod.sellDebounceFireTrace(input.info, input.fireTs);
  if (op === 'summarizeSellLegDebounce') {
    return mod.summarizeSellLegDebounce(hasOwn(input, 'strategies') ? input.strategies : undefined);
  }
  if (op === 'maxSellDebounceMs') {
    return mod.maxSellDebounceMs(hasOwn(input, 'strategies') ? input.strategies : undefined);
  }
  throw new Error(`sell-debounce 未知 op: ${op}`);
}

function replayYieldLogFormat(mod, input) {
  const btSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'trading-engine', 'implementations', 'BacktestEngine.js'), 'utf8');
  const m = btSrc.match(/事件循环让出=\$\{_ry\.yields\}次\(最长占用\$\{_ry\.maxGapMs\}ms\)/);
  if (!m) throw new Error('BacktestEngine 收尾日志模板未找到');
  return m[0].replace('${_ry.yields}', String(input.yields)).replace('${_ry.maxGapMs}', String(input.maxGapMs));
}
function runDecisionNeutral(mod, input) {
  const runSim = (withYield) => {
    let clock = 0;
    const queue = [];
    const y = mod.createReplayYielder({ sliceMs: input.sliceMs, now: () => clock, schedule: (cb) => { queue.push(cb); } });
    const log = [];
    for (let i = 0; i < input.count; i++) {
      const ts = input.startTs + i * input.stepMs;
      clock = ts;
      const p = y.tick();
      if (p !== undefined && withYield) {
        const cb = queue.shift();
        if (!cb) throw new Error('decisionNeutral: tick 返回 pending 但无调度回调');
        cb();
      }
      if (ts % input.evalMod === input.evalResidue) log.push(`eval@${ts}`);
      log.push(`tick@${ts}`);
    }
    return { log, stats: y.stats(), lastVirtualNow: input.startTs + (input.count - 1) * input.stepMs };
  };
  const off = runSim(false);
  const on = runSim(true);
  return {
    neutral: JSON.stringify(off.log) === JSON.stringify(on.log),
    logLength: off.log.length,
    evalCount: off.log.filter((x) => x.startsWith('eval@')).length,
    firstLog: off.log.length ? off.log[0] : null,
    lastLog: off.log.length ? off.log[off.log.length - 1] : null,
    lastVirtualNow: on.lastVirtualNow,
    offStats: off.stats,
    onStats: on.stats,
  };
}
function runReplayYieldOp(mod, caseDef) {
  const op = caseDef.op;
  if (op === 'REPLAY_YIELD_SLICE_MS') return mod.REPLAY_YIELD_SLICE_MS;
  const input = hasOwn(caseDef, 'input') ? decode(caseDef.input) : {};
  if (op === 'createReplayYielder') {
    const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : undefined;
    const y = ctor === undefined ? mod.createReplayYielder() : mod.createReplayYielder(ctor);
    return y.stats();
  }
  if (op === 'statsFresh') {
    const y = mod.createReplayYielder({ sliceMs: input.sliceMs });
    const s1 = y.stats();
    s1.yields = 999;
    s1.maxGapMs = 999;
    s1.sliceMs = 999;
    const s2 = y.stats();
    return { fresh: s2.yields === 0 && s2.maxGapMs === 0, stats: s2 };
  }
  if (op === 'logFormat') return replayYieldLogFormat(mod, input);
  if (op === 'decisionNeutralC2') return runDecisionNeutral(mod, input);
  throw new Error(`replay-yield 未知 op: ${op}`);
}

function runPlatformsOp(mod, caseDef) {
  const op = caseDef.op;
  if (op === 'DUAL_PLATFORM') return mod.DUAL_PLATFORM;
  const input = hasOwn(caseDef, 'input') ? decode(caseDef.input) : {};
  if (op === 'resolvePlatforms') {
    if (hasOwn(input, 'platform')) return mod.resolvePlatforms(input.platform);
    return mod.resolvePlatforms();
  }
  if (op === 'resolvePlatformsRaw') return mod.resolvePlatforms(input.value);
  if (op === 'resolvePlatformsNewArray') {
    const a = mod.resolvePlatforms(input.platform);
    const b = mod.resolvePlatforms(input.platform);
    const distinct = a !== b;
    a.push('MUTATED');
    const c = mod.resolvePlatforms(input.platform);
    return { distinct, afterMutate: c };
  }
  throw new Error(`platforms 未知 op: ${op}`);
}

function runBuyThrottleOp(mod, caseDef) {
  const op = caseDef.op;
  if (op !== 'ctor') throw new Error(`buy-signal-throttle 未知单次 op: ${op}`);
  const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : {};
  const t = new mod.BuySignalThrottle(
    hasOwn(ctor, 'cooldownMs') ? ctor.cooldownMs : undefined,
    hasOwn(ctor, 'maxPerToken') ? ctor.maxPerToken : undefined,
    hasOwn(ctor, 'cooldownTicks') ? ctor.cooldownTicks : undefined,
  );
  return throttleStats(t);
}

function runFpRetryOp(mod, caseDef) {
  const op = caseDef.op;
  if (op !== 'ctor') throw new Error(`fp-retry-tracker 未知单次 op: ${op}`);
  let tk;
  if (hasOwn(caseDef, 'ctor')) {
    const ctor = decode(caseDef.ctor);
    tk = ctor === undefined ? new mod.FpRetryTracker() : new mod.FpRetryTracker(ctor);
  } else {
    tk = new mod.FpRetryTracker();
  }
  return { spacingMs: tk.spacingMs, horizonMs: tk.horizonMs };
}

const SINGLE_OPS = {
  'block-clock': runBlockClockOp,
  'sell-debounce': runSellDebounceOp,
  'replay-yield': runReplayYieldOp,
  'platforms': runPlatformsOp,
  'buy-signal-throttle': runBuyThrottleOp,
  'fp-retry-tracker': runFpRetryOp,
};

// ───────────────────────── 状态机通用步进执行 ─────────────────────────
function makeTranscriptStepRunner({ real, scheduler, events = [], execute, capture }) {
  const transcript = [];
  return {
    transcript,
    step(rawStep) {
      events.length = 0;
      let entry = {};
      try {
        const ret = execute(rawStep);
        entry.returns = ret;
      } catch (e) {
        entry.throw = { name: e && e.name ? e.name : 'Error', message: String(e && e.message !== undefined ? e.message : e) };
      }
      if (events.length) entry.events = events.slice();
      if (real) entry.scheduler = scheduler.drain();
      if (hasOwn(rawStep, 'capture')) {
        try {
          entry.snapshot = capture(rawStep.capture);
        } catch (e) {
          entry.throw = { name: e && e.name ? e.name : 'Error', message: String(e && e.message !== undefined ? e.message : e) };
          delete entry.returns;
        }
      }
      transcript.push(encode(entry));
    },
  };
}

function runBlockClockState(mod, caseDef) {
  const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : undefined;
  const clock = new mod.BlockClock(ctor);
  const steps = caseDef.steps.map((s) => decode(s));
  const runner = makeTranscriptStepRunner({
    real: false,
    execute(step) {
      const op = step.op;
      if (op === 'timeOf') {
        const bn = hasOwn(step, 'blockNumber') ? step.blockNumber : undefined;
        return clock.timeOf(bn, step.blockTimeMs);
      }
      if (op === 'annotate') return clock.annotate(step.ticks);
      if (op === 'checkCadence') return clock.checkCadence();
      if (op === 'stats') return { ...clock.stats };
      throw new Error(`block-clock steps 未知 op: ${op}`);
    },
    capture(kind) {
      if (kind === 'stats') return { ...clock.stats };
      throw new Error(`block-clock 未知 capture: ${kind}`);
    },
  });
  for (const s of steps) runner.step(s);
  return { transcript: runner.transcript, final: encode({ stats: { ...clock.stats } }) };
}

function runSellConfirmState(mod, caseDef) {
  const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : {};
  const steps = caseDef.steps.map((s) => decode(s));
  const events = [];
  const mode = hasOwn(ctor, 'mode') && ctor.mode !== undefined ? ctor.mode : 'real';
  const real = mode !== 'virtual';
  const throwOnFire = caseDef.onFireThrows === true;
  const scheduler = new FakeScheduler(0);
  if (real) scheduler.install();
  let d = null;
  try {
    const onFire = function (token, tick, fireTs, ...rest) {
      const rec = { token, tick, fireTs };
      if (rest.length >= 1) rec.info = rest[0];
      events.push(rec);
      if (throwOnFire) throw new Error('onFire boom');
    };
    const ctorObj = {};
    for (const k of Object.keys(ctor)) if (k !== 'onFire') ctorObj[k] = ctor[k];
    ctorObj.onFire = onFire;
    d = new mod.SellConfirmDebouncer(ctorObj);
    const runner = makeTranscriptStepRunner({
      real,
      scheduler,
      events,
      execute(step) {
        const op = step.op;
        if (op === 'touch') {
          const tick = hasOwn(step, 'tick') ? step.tick : undefined;
          const legOpts = hasOwn(step, 'legOpts') ? step.legOpts : undefined;
          if (real) scheduler.beginTouch(step.token);
          try {
            return d.touch(step.token, tick, legOpts);
          } finally {
            if (real) scheduler.endTouch();
          }
        }
        if (op === 'advance') return d.advance(step.nowTs);
        if (op === 'clear') return d.clear(step.token);
        if (op === 'clearAll') return d.clearAll();
        if (op === 'size') return d.size;
        if (op === 'stats') return { ...d.stats };
        if (op === 'advanceClock') return scheduler.advanceClock(step.toMs);
        if (op === 'fireNextDue') return scheduler.fireNextDue();
        if (op === 'runUntilIdle') return scheduler.runUntilIdle(hasOwn(step, 'maxSteps') ? step.maxSteps : 1000);
        throw new Error(`sell-confirm steps 未知 op: ${op}`);
      },
      capture(kind) {
        if (kind === 'pending') return sellConfirmPendingSnapshot(d);
        if (kind === 'stats') return { ...d.stats };
        if (kind === 'size') return d.size;
        throw new Error(`sell-confirm 未知 capture: ${kind}`);
      },
    });
    for (const s of steps) runner.step(s);
    return {
      transcript: runner.transcript,
      final: encode({ size: d.size, stats: { ...d.stats }, pending: sellConfirmPendingSnapshot(d) }),
    };
  } finally {
    if (real) scheduler.restore();
  }
}

function runTickDebouncerState(mod, caseDef) {
  const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : {};
  const steps = caseDef.steps.map((s) => decode(s));
  const events = [];
  const mode = hasOwn(ctor, 'mode') && ctor.mode !== undefined ? ctor.mode : 'real';
  const real = mode !== 'virtual';
  const throwOnFire = caseDef.onFireThrows === true;
  const scheduler = new FakeScheduler(0);
  if (real) scheduler.install();
  let d = null;
  try {
    const onFire = (token, tick, fireTs) => {
      events.push({ token, tick, fireTs });
      if (throwOnFire) throw new Error('onFire boom');
    };
    const ctorObj = {};
    for (const k of Object.keys(ctor)) if (k !== 'onFire') ctorObj[k] = ctor[k];
    ctorObj.onFire = onFire;
    d = new mod.TickDebouncer(ctorObj);
    const runner = makeTranscriptStepRunner({
      real,
      scheduler,
      events,
      execute(step) {
        const op = step.op;
        if (op === 'touch') {
          const tick = hasOwn(step, 'tick') ? step.tick : undefined;
          if (real) scheduler.beginTouch(step.token);
          try {
            if (hasOwn(step, 'touchTs')) return d.touch(step.token, tick, step.touchTs);
            return d.touch(step.token, tick);
          } finally {
            if (real) scheduler.endTouch();
          }
        }
        if (op === 'advance') return d.advance(step.nowTs);
        if (op === 'clear') return d.clear(step.token);
        if (op === 'clearAll') return d.clearAll();
        if (op === 'size') return d.size;
        if (op === 'stats') return { ...d.stats };
        if (op === 'advanceClock') return scheduler.advanceClock(step.toMs);
        if (op === 'fireNextDue') return scheduler.fireNextDue();
        if (op === 'runUntilIdle') return scheduler.runUntilIdle(hasOwn(step, 'maxSteps') ? step.maxSteps : 1000);
        throw new Error(`tick-debouncer steps 未知 op: ${op}`);
      },
      capture(kind) {
        if (kind === 'pending') return tickDebouncerPendingSnapshot(d);
        if (kind === 'stats') return { ...d.stats };
        if (kind === 'size') return d.size;
        throw new Error(`tick-debouncer 未知 capture: ${kind}`);
      },
    });
    for (const s of steps) runner.step(s);
    return {
      transcript: runner.transcript,
      final: encode({ size: d.size, stats: { ...d.stats }, pending: tickDebouncerPendingSnapshot(d) }),
    };
  } finally {
    if (real) scheduler.restore();
  }
}

function runBuyThrottleState(mod, caseDef) {
  const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : {};
  const steps = caseDef.steps.map((s) => decode(s));
  const t = new mod.BuySignalThrottle(
    hasOwn(ctor, 'cooldownMs') ? ctor.cooldownMs : undefined,
    hasOwn(ctor, 'maxPerToken') ? ctor.maxPerToken : undefined,
    hasOwn(ctor, 'cooldownTicks') ? ctor.cooldownTicks : undefined,
  );
  const runner = makeTranscriptStepRunner({
    real: false,
    execute(step) {
      const op = step.op;
      if (op === 'admit') {
        if (hasOwn(step, 'tickCount')) return t.admit(step.token, step.now, step.tickCount);
        return t.admit(step.token, step.now);
      }
      if (op === 'unanchor') return t.unanchor(step.token, step.emissionMs);
      if (op === 'clear') return t.clear();
      if (op === 'size') return t.size;
      if (op === 'stats') return throttleStats(t);
      throw new Error(`buy-signal-throttle steps 未知 op: ${op}`);
    },
    capture(kind) {
      if (kind === 'stats') return throttleStats(t);
      if (kind === 'size') return t.size;
      throw new Error(`buy-signal-throttle 未知 capture: ${kind}`);
    },
  });
  for (const s of steps) runner.step(s);
  return { transcript: runner.transcript, final: encode({ stats: throttleStats(t) }) };
}

function runFpRetryState(mod, caseDef) {
  let tk;
  if (hasOwn(caseDef, 'ctor')) {
    const ctor = decode(caseDef.ctor);
    tk = ctor === undefined ? new mod.FpRetryTracker() : new mod.FpRetryTracker(ctor);
  } else {
    tk = new mod.FpRetryTracker();
  }
  const steps = caseDef.steps.map((s) => decode(s));
  const runner = makeTranscriptStepRunner({
    real: false,
    execute(step) {
      const op = step.op;
      if (op === 'register') {
        const p = tk.register(step.token, step.payload);
        return p === null ? null : fprEntrySnapshot(p);
      }
      if (op === 'pendingOf') return fprEntrySnapshot(tk.pendingOf(step.token));
      if (op === 'noteSkip') return tk.noteSkip(step.token);
      if (op === 'tickCheck') return tk.tickCheck(step.token, step.nowMs);
      if (op === 'recordResult') {
        const reason = hasOwn(step, 'reason') ? step.reason : undefined;
        return tk.recordResult(step.token, step.pass, reason, step.nowMs);
      }
      if (op === 'clear') return tk.clear(step.token);
      if (op === 'clearAll') return tk.clearAll();
      if (op === 'size') return tk._pendings.size;
      if (op === 'stats') return { size: tk._pendings.size };
      throw new Error(`fp-retry steps 未知 op: ${op}`);
    },
    capture(kind) {
      if (kind === 'pending') return fprPendingSnapshot(tk);
      if (kind === 'stats') return { size: tk._pendings.size };
      if (kind === 'size') return tk._pendings.size;
      throw new Error(`fp-retry 未知 capture: ${kind}`);
    },
  });
  for (const s of steps) runner.step(s);
  return { transcript: runner.transcript, final: encode({ size: tk._pendings.size }) };
}

function runReplayYieldState(mod, caseDef) {
  const ctor = hasOwn(caseDef, 'ctor') ? decode(caseDef.ctor) : undefined;
  const steps = caseDef.steps.map((s) => decode(s));
  let clock = 0;
  const queue = [];
  let lastYieldMs = null;
  let pending = null;
  const opts = {};
  if (ctor !== undefined) for (const k of Object.keys(ctor)) opts[k] = ctor[k];
  opts.now = () => clock;
  opts.schedule = (cb) => { queue.push(cb); };
  const y = mod.createReplayYielder(opts);
  const events = [];
  const runner = makeTranscriptStepRunner({
    real: false,
    execute(step) {
      const op = step.op;
      if (op === 'tick') {
        clock = step.nowMs;
        if (pending !== null) throw new Error('replay-yield: 上一 tick 尚未 complete');
        const p = y.tick();
        if (p === undefined) return { pending: false };
        const gapMs = lastYieldMs === null ? 0 : clock - lastYieldMs;
        pending = { gapMs };
        return { pending: true, gapMs };
      }
      if (op === 'complete') {
        if (pending === null) throw new Error('replay-yield: complete 时无 pending');
        if (!Object.is(pending.gapMs, step.gapMs)) throw new Error(`replay-yield: complete gapMs=${step.gapMs} ≠ tick gapMs=${pending.gapMs}`);
        clock = step.completionNowMs;
        const cb = queue.shift();
        if (!cb) throw new Error('replay-yield: 无调度回调可执行');
        cb();
        lastYieldMs = clock;
        pending = null;
        return undefined;
      }
      if (op === 'stats') return y.stats();
      throw new Error(`replay-yield steps 未知 op: ${op}`);
    },
    capture(kind) {
      if (kind === 'stats') return y.stats();
      throw new Error(`replay-yield 未知 capture: ${kind}`);
    },
  });
  for (const s of steps) runner.step(s);
  // runner 里 events 未用
  return { transcript: runner.transcript, final: encode({ stats: y.stats() }) };
}

function runStateCase(modKey, mod, caseDef) {
  if (modKey === 'block-clock') return runBlockClockState(mod, caseDef);
  if (modKey === 'sell-confirm-debouncer') return runSellConfirmState(mod, caseDef);
  if (modKey === 'tick-debouncer') return runTickDebouncerState(mod, caseDef);
  if (modKey === 'buy-signal-throttle') return runBuyThrottleState(mod, caseDef);
  if (modKey === 'fp-retry-tracker') return runFpRetryState(mod, caseDef);
  if (modKey === 'replay-yield') return runReplayYieldState(mod, caseDef);
  throw new Error(`未知 state module: ${modKey}`);
}

function runSingleCase(modKey, mod, caseDef) {
  const fn = SINGLE_OPS[modKey];
  if (!fn) throw new Error(`未知 single module: ${modKey}`);
  try {
    return encode(fn(mod, caseDef));
  } catch (e) {
    return encode(e);
  }
}

module.exports = {
  S,
  FakeScheduler,
  encode,
  decode,
  hasOwn,
  runSingleCase,
  runStateCase,
  randomTicksForRun,
  sellConfirmEntrySnapshot,
  sellConfirmPendingSnapshot,
  tickDebouncerPendingSnapshot,
  throttleStats,
  fprEntrySnapshot,
  fprPendingSnapshot,
};
