#!/usr/bin/env node
/**
 * 实盘延迟埋点模块单测（LAT，零 DB 零网络）
 *
 * 断言：
 *   1. noteTick 快照（blockTimeMs/wsLogAt/tickEmitAt）随 begin 进入 marks，factorsUpdatedAt 只在首记；
 *   2. noteFire + begin 取走 fireAt（同 kind 才认；跨 kind 不串）；
 *   3. mark 同名 keep-first；markActive 仅命中有 active 的 token；无 active 时 no-op 不抛；
 *   4. attachSignalId 随 finish 快照带出；finish 后 active 清空、再 markActive no-op；
 *   5. summarize 只输出存在的阶段差值（含 finishedAt-fireAt total）；
 *   6. reset 清空内存态；旧 active 句柄 finish 不误删新 trace。
 *
 * 运行：node test/_test_latency_trace.cjs
 */

'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const trace = require(path.join(ROOT, 'src/trading-engine/core/latency-trace'));

let passed = 0;
function ok(cond, label, detail) {
  if (!cond) throw new Error(`FAIL: ${label}${detail ? ` | ${detail}` : ''}`);
  passed++;
  console.log(`  ✅ ${label}`);
}

function main() {
  trace.reset();
  const T = '0xAbCd000000000000000000000000000000000001';

  // 1. noteTick → begin 快照
  trace.noteTick(T, { blockTimeMs: 1000000, wsLogAt: 1000100, emitAt: 1000150, platform: 'fourmeme' });
  trace.noteFactorUpdated(T, 1000160);
  trace.noteFactorUpdated(T, 1000999); // 同名首记保持
  const h1 = trace.begin(T, 'buy', { at: 1000400 });
  ok(h1 && h1.kind === 'buy', 'begin 返回 buy 句柄');
  ok(h1.marks.chainBlockAt === 1000000, 'chainBlockAt 来自 noteTick blockTimeMs');
  ok(h1.marks.wsLogAt === 1000100, 'wsLogAt 来自 noteTick');
  ok(h1.marks.tickEmitAt === 1000150, 'tickEmitAt 来自 noteTick emitAt');
  ok(h1.marks.factorsUpdatedAt === 1000160, 'factorsUpdatedAt 首记保持');
  ok(h1.marks.platform === undefined && h1.platform === 'fourmeme', 'platform 放句柄顶层不进数值 marks');
  ok(JSON.stringify(h1.marks).indexOf('fourmeme') === -1, 'marks 序列化不含 platform 字符串');

  // 2. noteFire 取走（同 kind）
  trace.noteFire(T, 'buy', 1000300);
  const h1b = trace.begin(T, 'buy', { at: 1000400 });
  ok(h1b.marks.fireAt === 1000300, 'noteFire 同 kind → begin 带出 fireAt');
  trace.noteFire(T, 'sell', 1000500);
  const hOther = trace.begin(T, 'buy', { at: 1000600 });
  ok(hOther.marks.fireAt === 1000600, 'noteFire 跨 kind 不被 buy 取走（回落 begin 时刻）');
  const hSell = trace.begin(T, 'sell', { at: 1000700 });
  ok(hSell.marks.fireAt === 1000500, 'sell 取走自己的 fireAt');

  // 3. mark keep-first / markActive
  trace.reset();
  trace.noteTick(T, { emitAt: 10 });
  const h = trace.begin(T, 'buy', { at: 20, fireAt: 15 });
  trace.mark(h, 'gateStartAt', 30);
  trace.mark(h, 'gateStartAt', 99);
  ok(h.marks.gateStartAt === 30, 'mark 同名 keep-first');
  trace.markActive(T, 'broadcastAt', 50);
  ok(h.marks.broadcastAt === 50, 'markActive 命中 active');
  trace.markActive('0xOther', 'broadcastAt', 50);
  trace.mark(null, 'x', 1);
  trace.markActive('0xOther', 'x', 1);
  ok(true, '无 trace 时 mark/markActive no-op 不抛');

  // 4. attachSignalId + finish
  trace.attachSignalId(T, 'sig-1');
  const snap = trace.finish(h, 'executed', 60);
  ok(snap.signalId === 'sig-1', 'signalId 随快照带出');
  ok(snap.outcome === 'executed' && snap.finishedAt === 60 && snap.startedAt === 20, '快照头字段');
  ok(snap.marks.fireAt === 15 && snap.marks.emitAt === undefined, '快照只含 marks 已知键');
  ok(trace.getActive(T) === null, 'finish 后 active 清空');
  trace.markActive(T, 'lateAt', 70);
  ok(snap.marks.lateAt === undefined, 'finish 后 markActive no-op');

  // 5. summarize 差值
  trace.reset();
  trace.noteTick(T, { wsLogAt: 100, emitAt: 110 });
  const h2 = trace.begin(T, 'buy', { at: 200, fireAt: 250 });
  trace.mark(h2, 'evalStartAt', 260);
  trace.mark(h2, 'execStartAt', 260);
  trace.mark(h2, 'broadcastAt', 400);
  const s2 = trace.finish(h2, 'executed', 500);
  const line = trace.summarize(s2);
  ok(/ws→emit=10/.test(line), `summarize ws→emit=10 | ${line}`);
  ok(/fire→eval=10/.test(line), `summarize fire→eval=10 | ${line}`);
  ok(/exec→tx=140/.test(line), `summarize exec→tx=140 | ${line}`);
  ok(/total=250/.test(line), `summarize total=250 | ${line}`);
  ok(trace.summarize(null) === '', 'summarize(null) 空串');

  // 6. reset / 旧句柄不误删新 trace
  trace.reset();
  ok(trace.getActive(T) === null, 'reset 清空 active');
  const oldH = trace.begin(T, 'buy', { at: 1 });
  const newH = trace.begin(T, 'sell', { at: 2 });
  trace.finish(oldH, 'dropped', 3);
  ok(trace.getActive(T) === newH, '旧句柄 finish 不误删覆盖后的新 trace');
  trace.finish(newH, 'executed', 4);
  ok(trace.getActive(T) === null, '新 trace 正常收口');

  // 事件循环探针未开启时返回 null；开启后可读数值或 null（不抛）
  ok(trace.eventLoopLagP99Ms() === null || typeof trace.eventLoopLagP99Ms() === 'number', 'eventLoopLagP99Ms 类型安全');

  console.log(`\n✅ 全部通过（${passed} 条）`);
}

try {
  main();
} catch (e) {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
}
