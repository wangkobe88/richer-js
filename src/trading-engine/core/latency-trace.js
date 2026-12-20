/**
 * 实盘信号执行延迟专题（LAT）——轻量延迟埋点。
 *
 * 纯内存模块：零 DB 零网络零定时器（事件循环探针可用时只读 perf_hooks 直方图）。
 * 目标：把「链上事件 → WSS 接收 → FA 发射 → 触发/去抖 → 落库 → 门层 → 执行 → 广播 → 回执 →
 * 买后内存态就绪」每个阶段的墙钟时间记成一条 trace，作为延迟分析脚本与后续优化的唯一口径。
 *
 * 设计约束：
 * - 所有打点均不阻塞、不抛错（无 active trace 时 no-op）；热路径只做 Map 查找 + 对象赋值。
 * - 打点按 token（lowercase）索引；同一 token 的买评估/卖执行单飞（引擎 _buyingTokens /
 *   _sellingTokens 保证），所以一个 token 同时只保留一个 active trace。
 * - latest tick 由 collector 的 _emitTick 写入（noteTick），引擎 _onFactorsUpdated 写
 *   factorsUpdatedAt；begin() 把 fire 时刻的 latest tick 快照进 trace（wsLogAt/tickEmitAt/
 *   chainBlockAt/factorsUpdatedAt）——即「触发帧」的到达信息。
 * - finish() 返回可 JSON 序列化快照（marks 为 epoch ms 整数），供 signal metadata
 *   .latencyTrace 落库与日志行使用。
 *
 * 用法：
 *   const latencyTrace = require('../core/latency-trace');
 *   latencyTrace.noteTick(token, { blockTimeMs, wsLogAt, emitAt });
 *   const h = latencyTrace.begin(token, 'buy', { fireAt });
 *   latencyTrace.mark(h, 'gateStartAt');
 *   latencyTrace.markActive(token, 'broadcastAt');   // 无句柄可传的层（trader/service）
 *   latencyTrace.attachSignalId(token, signalId);
 *   const snap = latencyTrace.finish(h, 'executed');
 */

'use strict';

let monitorEventLoopDelay = null;
try {
  ({ monitorEventLoopDelay } = require('perf_hooks'));
} catch (_) {
  // 极旧运行时无 perf_hooks——探针缺席不阻断打点
  monitorEventLoopDelay = null;
}

const MAX_LAST_TICKS = 5000;
const MAX_ACTIVE = 1000;

/** @type {Map<string, {blockTimeMs:number|null, wsLogAt:number|null, tickEmitAt:number|null, factorsUpdatedAt:number|null, platform:string|null}>} */
const lastTicks = new Map();
/** @type {Map<string, Object>} */
const active = new Map();
/** @type {Map<string, {kind:string, at:number}>} */
const pendingFire = new Map();

let seq = 0;
let loopHistogram = null;

function keyOf(token) {
  return token ? String(token).toLowerCase() : '';
}

function capMap(map, max) {
  if (map.size <= max) return;
  const keys = [...map.keys()];
  for (let i = 0; i < keys.length - max; i++) map.delete(keys[i]);
}

/** collector _emitTick：记录该 token 最新一笔 tick 的到达标记（覆盖写；上一笔未取走的 fire snapshot 不受影响——begin 时复制）。 */
function noteTick(token, { blockTimeMs = null, wsLogAt = null, emitAt = null, platform = null } = {}) {
  const k = keyOf(token);
  if (!k) return;
  lastTicks.set(k, {
    blockTimeMs: Number.isFinite(blockTimeMs) ? blockTimeMs : null,
    wsLogAt: Number.isFinite(wsLogAt) ? wsLogAt : null,
    tickEmitAt: Number.isFinite(emitAt) ? emitAt : null,
    factorsUpdatedAt: null,
    platform: platform || null,
  });
  capMap(lastTicks, MAX_LAST_TICKS);
}

/** 引擎 _onFactorsUpdated：该 token 最新 tick 已投影成因子表并被引擎收到。 */
function noteFactorUpdated(token, at = Date.now()) {
  const rec = lastTicks.get(keyOf(token));
  if (rec && rec.factorsUpdatedAt == null) rec.factorsUpdatedAt = at;
}

/** 去抖 fire 记录（buy 由 _runBuyEvaluation 调；begin 取走）：触发帧到达 → 去抖 → 评估起点的差值原料。 */
function noteFire(token, kind = 'buy', at = Date.now()) {
  const k = keyOf(token);
  if (!k) return;
  pendingFire.set(k, { kind, at });
  capMap(pendingFire, MAX_LAST_TICKS);
}

/** 开一条 trace：快照最新 tick 的到达标记 + 取走 pendingFire（同 kind 才认）。 */
function begin(token, kind, { at = Date.now(), fireAt = null, platform = null } = {}) {
  const k = keyOf(token);
  if (!k) return null;
  const lt = lastTicks.get(k) || null;
  const pf = pendingFire.get(k);
  let effectiveFireAt = fireAt;
  if (pf && pf.kind === kind) {
    if (effectiveFireAt == null) effectiveFireAt = pf.at;
    pendingFire.delete(k);
  }
  if (effectiveFireAt == null) effectiveFireAt = at;
  // 同 token 残留 active（异常早退路径未 finish）：直接覆盖，不阻断新 trace
  const handle = {
    id: ++seq,
    token: k,
    kind,
    startedAt: at,
    signalId: null,
    marks: {},
  };
  if (lt) {
    if (lt.blockTimeMs != null) handle.marks.chainBlockAt = lt.blockTimeMs;
    if (lt.wsLogAt != null) handle.marks.wsLogAt = lt.wsLogAt;
    if (lt.tickEmitAt != null) handle.marks.tickEmitAt = lt.tickEmitAt;
    if (lt.factorsUpdatedAt != null) handle.marks.factorsUpdatedAt = lt.factorsUpdatedAt;
  }
  if (effectiveFireAt != null) handle.marks.fireAt = effectiveFireAt;
  handle.platform = platform || (lt && lt.platform) || null;
  active.set(k, handle);
  capMap(active, MAX_ACTIVE);
  return handle;
}

/** 给句柄打点：同名只认第一次（finish 时刻语义稳定；重复打点=keep first）。 */
function mark(handle, name, at = Date.now()) {
  if (!handle || !handle.marks || !name) return;
  if (handle.marks[name] == null) handle.marks[name] = at;
}

/** 按 token 给当前 active trace 打点（trader/service 等拿不到句柄的层用）。 */
function markActive(token, name, at = Date.now()) {
  const h = active.get(keyOf(token));
  if (h) mark(h, name, at);
}

/** processSignal 落库成功后把 signalId 挂到当前 active trace（finish 时随快照带出供 metadata 写回）。 */
function attachSignalId(token, signalId) {
  const h = active.get(keyOf(token));
  if (h && signalId != null) h.signalId = signalId;
}

/** 收口：返回快照并从 active 移除（若已被新 trace 覆盖则只返回快照）。 */
function finish(handle, outcome = null, at = Date.now()) {
  if (!handle) return null;
  if (active.get(handle.token) === handle) active.delete(handle.token);
  const marks = { ...handle.marks };
  return {
    v: 1,
    kind: handle.kind,
    outcome: outcome || null,
    platform: handle.platform || null,
    signalId: handle.signalId != null ? handle.signalId : null,
    startedAt: handle.startedAt,
    finishedAt: at,
    elLag99Ms: eventLoopLagP99Ms(),
    marks,
  };
}

function getActive(token) {
  return active.get(keyOf(token)) || null;
}

/** 事件循环滞后探针（live 进程启动时开启一次）：p99 毫秒；未开启返回 null。 */
function startEventLoopMonitor() {
  if (loopHistogram || !monitorEventLoopDelay) return;
  try {
    loopHistogram = monitorEventLoopDelay({ resolution: 10 });
    loopHistogram.enable();
  } catch (_) {
    loopHistogram = null;
  }
}

function eventLoopLagP99Ms() {
  if (!loopHistogram) return null;
  try {
    const ns = loopHistogram.percentile(99);
    if (!Number.isFinite(ns)) return null;
    return Math.round((ns / 1e6) * 10) / 10;
  } catch (_) {
    return null;
  }
}

/** 测试/重启用：清空全部内存态（不影响已开启的事件循环探针）。 */
function reset() {
  lastTicks.clear();
  active.clear();
  pendingFire.clear();
  seq = 0;
}

/**
 * 日志行摘要：只取关键阶段相邻差（ms），缺失阶段跳过。不参与分析脚本口径（脚本读原始 marks）。
 * @param {Object|null} snap finish() 返回的快照
 */
function summarize(snap) {
  if (!snap || !snap.marks) return '';
  const m = snap.marks;
  const at = (k) => (Number.isFinite(m[k]) ? m[k] : null);
  const delta = (a, b) => {
    const x = at(a);
    const y = at(b);
    return x != null && y != null ? `${y - x}` : null;
  };
  const segs = [];
  const add = (label, val) => { if (val != null) segs.push(`${label}=${val}`); };
  add('ws→emit', delta('wsLogAt', 'tickEmitAt'));
  add('emit→fire', delta('tickEmitAt', 'fireAt'));
  add('fire→eval', delta('fireAt', 'evalStartAt'));
  add('save', delta('signalSaveStartAt', 'signalSaveEndAt'));
  add('settle', delta('gateStartAt', 'settleDoneAt'));
  add('prep', delta('settleDoneAt', 'prepareDoneAt'));
  add('gates', delta('prepareDoneAt', 'gateEndAt'));
  add('gmgn', delta('gmgnStartAt', 'gmgnEndAt'));
  add('→ps', delta('gateEndAt', 'processSignalAt'));
  add('ps→exec', delta('processSignalAt', 'execStartAt'));
  add('exec→tx', delta('execStartAt', 'broadcastAt'));
  add('tx→rcpt', delta('broadcastAt', 'receiptAt'));
  add('rcpt→ready', delta('receiptAt', 'buyStateReadyAt'));
  const fin = Number.isFinite(snap.finishedAt) ? snap.finishedAt : null;
  const start = Number.isFinite(snap.startedAt) ? snap.startedAt : null;
  add('total', (fin != null && at('fireAt') != null) ? String(fin - at('fireAt')) : null);
  add('el', (fin != null && start != null) ? String(fin - start) : null);
  return segs.join(' ');
}

module.exports = {
  noteTick,
  noteFactorUpdated,
  noteFire,
  begin,
  mark,
  markActive,
  attachSignalId,
  finish,
  getActive,
  startEventLoopMonitor,
  eventLoopLagP99Ms,
  summarize,
  reset,
};
