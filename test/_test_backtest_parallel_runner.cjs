/**
 * 并行回测跑批调度单测（2026-12-17）：scripts/lib/backtest-parallel-plan.cjs 纯调度
 * 真值表 + runner 脚本闸门/完整性源码锁。零 DB 零网络。
 *
 * 覆盖：
 *   A. computeTaskScope：时间窗 ≡ BacktestEngine.buildWindowCacheScopeKey / 源实验 /
 *      Case 集合（小写）/ 配置不完整回退独立 scope / cacheEnabled=false 不可冻结
 *   B. auto 模式：每 scope 先 warm（正常），warm 成功后同 scope 后续 frozen 且可并发；
 *      warm 未完成/失败时同 scope 绝无 frozen；同 scope 正常任务串行（不同 scope 并行）
 *   C. off 模式：全正常 + 同 scope 串行；all 模式：全 frozen 并发
 *   D. 异常混合：frozen 在同 scope 运行时非冻结任务等待；warm 失败后下一任务正常重试成功
 *      再放行 frozen；非 freezable 任务串行
 *   E. runner 源码锁：闸门三条 / 完整性三条 / 期望版本字符串 / frozen env / PARALLEL_DONE
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { windowScopeKey, computeTaskScope, createPlanner } = require('../scripts/lib/backtest-parallel-plan.cjs');
const { buildWindowCacheScopeKey, buildCaseCacheScopeKey } = require('../src/trading-engine/implementations/BacktestEngine');

let passed = 0;
function ok(cond, label) { assert.ok(cond, label); passed++; console.log(`  ✓ ${label}`); }

const RUNNER_PATH = path.join(__dirname, '..', 'scripts', 'run-backtests-parallel.cjs');
const runnerSrc = fs.readFileSync(RUNNER_PATH, 'utf8');

console.log('A. computeTaskScope 与引擎缓存键同口径');
{
  const s = Date.UTC(2026, 11, 14, 7, 50, 0), e = Date.UTC(2026, 11, 16, 7, 50, 0);
  ok(windowScopeKey(s, e) === buildWindowCacheScopeKey(s, e), 'A1 windowScopeKey ≡ buildWindowCacheScopeKey');
  const scWin = computeTaskScope('id1', { backtest: { startTime: new Date(s).toISOString(), endTime: new Date(e).toISOString() } });
  ok(scWin.scope === buildWindowCacheScopeKey(s, e) && scWin.freezable === true, 'A2 时间窗 scope=win-<key> 可冻结');
  const scSrc = computeTaskScope('id2', { backtest: { sourceExperimentId: 'src-abc' } });
  ok(scSrc.scope === 'src:src-abc' && scSrc.freezable === true, 'A3 源实验 scope=src:<id>');
  const scCase = computeTaskScope('id3', { backtest: { caseCollectionId: 'ABCD-UUID' } });
  ok(scCase.scope === 'case:abcd-uuid' && buildCaseCacheScopeKey('ABCD-UUID') === 'case-abcd-uuid', 'A4 Case 集合 scope 与引擎缓存目录同小写归一');
  const scBad = computeTaskScope('id4', { backtest: { startTime: 'bad', endTime: 'bad2' } });
  ok(scBad.scope === 'exp:id4', 'A5 配置不完整 → 独立 scope（不共享缓存假设）');
  const scNoCache = computeTaskScope('id5', { backtest: { sourceExperimentId: 's', cacheEnabled: false } });
  ok(scNoCache.freezable === false, 'A6 cacheEnabled=false → 不可冻结');
  // 分界优先序：source > case > window
  const scMix = computeTaskScope('id6', { backtest: { sourceExperimentId: 'S', caseCollectionId: 'C', startTime: new Date(s).toISOString(), endTime: new Date(e).toISOString() } });
  ok(scMix.scope === 'src:S', 'A7 多字段同在场时 source 优先（与引擎分支同序）');
}

function mkTasks(spec) {
  return spec.map(([id, scope, freezable = true]) => ({ id, scope, freezable }));
}

console.log('B. auto 模式：同 scope 先 warm、成功后 frozen 可并发');
{
  const p = createPlanner(mkTasks([['A1', 'A'], ['A2', 'A'], ['B1', 'B'], ['B2', 'B']]), 'auto');
  let nx = p.nextRunnable();
  ok(nx && nx.task.id === 'A1' && nx.frozen === false, `B1 首任务 A1 走 warm（frozen=${nx && nx.frozen}）`);
  p.onStart(nx.task, nx.frozen);
  nx = p.nextRunnable();
  ok(nx && nx.task.id === 'B1' && nx.frozen === false, 'B2 同 scope A2 被跳过（A1 warm 写缓存中），轮到 B1 warm');
  p.onStart(nx.task, nx.frozen);
  ok(p.nextRunnable() === null, 'B3 两 warm 运行中：A2/B2 均不可启动');
  p.onStart = p.onStart.bind(p);
  // A1 完成成功 → A2 可作为 frozen 启动（即使 B1 仍在 warm 写另一 scope）
  p.onFinish(p.tasks[0], true);
  nx = p.nextRunnable();
  ok(nx && nx.task.id === 'A2' && nx.frozen === true, 'B4 A1 warm 成功 → A2 自动 frozen（读同一快照）');
  p.onStart(nx.task, nx.frozen);
  ok(p.nextRunnable() === null, 'B5 B2 仍等 B1 warm');
  p.onFinish(p.tasks[2], true);
  nx = p.nextRunnable();
  ok(nx && nx.task.id === 'B2' && nx.frozen === true, 'B6 B1 成功 → B2 frozen');
  p.onStart(nx.task, nx.frozen);
  p.onFinish(p.tasks[1], true);
  ok(!p.allDone(), 'B7 A2/B2 完成前未 allDone');
  p.onFinish(p.tasks[3], true);
  ok(p.allDone() && p.activeCount() === 0, 'B8 全部完成');
  ok(p.scopeStates.get('A').snapshotReady === true && p.scopeStates.get('A').frozenRunning === 0, 'B9 scope 状态复位');

  // 同 scope 多个 frozen 可并发（只读）：A1 warm 成功后 A2/A3 同时 frozen
  const p2 = createPlanner(mkTasks([['A1', 'A'], ['A2', 'A'], ['A3', 'A']]), 'auto');
  nx = p2.nextRunnable(); p2.onStart(nx.task, nx.frozen);
  p2.onFinish(p2.tasks[0], true);
  const x1 = p2.nextRunnable(); p2.onStart(x1.task, x1.frozen);
  const x2 = p2.nextRunnable(); p2.onStart(x2.task, x2.frozen);
  ok(x1.task.id === 'A2' && x1.frozen && x2.task.id === 'A3' && x2.frozen, 'B10 同 scope 两 frozen 并发（只读安全）');
  ok(p2.scopeStates.get('A').frozenRunning === 2, 'B11 frozenRunning 计数=2');
  p2.onFinish(p2.tasks[2], true);
  ok(p2.scopeStates.get('A').frozenRunning === 1, 'B12 frozen 完成递减计数');
}

console.log('C. off / all 模式');
{
  const p = createPlanner(mkTasks([['A1', 'A'], ['A2', 'A'], ['B1', 'B']]), 'off');
  let nx = p.nextRunnable();
  ok(nx.task.id === 'A1' && nx.frozen === false, 'C1 off：A1 正常');
  p.onStart(nx.task, nx.frozen);
  nx = p.nextRunnable();
  ok(nx.task.id === 'B1' && nx.frozen === false, 'C2 off：同 scope A2 串行等待，B1 并行正常');
  p.onStart(nx.task, nx.frozen);
  ok(p.nextRunnable() === null, 'C3 off：A2 仍等 A1（不写同一缓存）');
  p.onFinish(p.tasks[0], true);
  nx = p.nextRunnable();
  ok(nx.task.id === 'A2' && nx.frozen === false, 'C4 off：A1 完成后 A2 才正常启动');

  const pa = createPlanner(mkTasks([['A1', 'A'], ['A2', 'A']]), 'all');
  const x1 = pa.nextRunnable(); pa.onStart(x1.task, x1.frozen);
  const x2 = pa.nextRunnable(); pa.onStart(x2.task, x2.frozen);
  ok(x1.task.id === 'A1' && x1.frozen === true && x2.task.id === 'A2' && x2.frozen === true, 'C5 all：全部直接 frozen 且可并发');
}

console.log('D. 失败重试 / 不可冻结混合');
{
  const p = createPlanner(mkTasks([['A1', 'A'], ['A2', 'A'], ['A3', 'A']]), 'auto');
  let nx = p.nextRunnable(); p.onStart(nx.task, nx.frozen);
  p.onFinish(p.tasks[0], false); // warm 失败
  ok(p.scopeStates.get('A').snapshotReady === false && p.scopeStates.get('A').normalRunning === false, 'D1 warm 失败：snapshotReady=false');
  nx = p.nextRunnable();
  ok(nx.task.id === 'A2' && nx.frozen === false, 'D2 warm 失败后下一任务走正常模式（不读不确定快照）');
  p.onStart(nx.task, nx.frozen);
  ok(p.nextRunnable() === null, 'D3 A3 等 A2 正常完成');
  p.onFinish(p.tasks[1], true);
  nx = p.nextRunnable();
  ok(nx.task.id === 'A3' && nx.frozen === true, 'D4 A2 正常成功 → A3 放行 frozen');

  // frozen 运行中，同 scope 的非冻结任务必须等待（正常写不撞冻结读）
  const p2 = createPlanner(mkTasks([['A1', 'A'], ['A2', 'A'], ['A3', 'A', false]]), 'auto');
  nx = p2.nextRunnable(); p2.onStart(nx.task, nx.frozen);
  p2.onFinish(p2.tasks[0], true);
  nx = p2.nextRunnable(); p2.onStart(nx.task, nx.frozen); // A2 frozen 运行中
  ok(p2.nextRunnable() === null, 'D5 frozen 运行中，同 scope 不可冻结任务等待');
  p2.onFinish(p2.tasks[1], true);
  nx = p2.nextRunnable();
  ok(nx.task.id === 'A3' && nx.frozen === false, 'D6 frozen 结束后非冻结任务才启动');

  // frozen 失败 → 快照作废，后续同 scope 退回正常预热
  const p3 = createPlanner(mkTasks([['A1', 'A'], ['A2', 'A'], ['A3', 'A']]), 'auto');
  nx = p3.nextRunnable(); p3.onStart(nx.task, nx.frozen);
  p3.onFinish(p3.tasks[0], true);
  nx = p3.nextRunnable(); p3.onStart(nx.task, nx.frozen); // A2 frozen
  p3.onFinish(p3.tasks[1], false); // frozen 失败
  ok(p3.scopeStates.get('A').snapshotReady === false, 'D7 frozen 失败 → snapshotReady 作废');
  nx = p3.nextRunnable();
  ok(nx.task.id === 'A3' && nx.frozen === false, 'D8 后续同 scope 任务退回正常模式预热');
}

console.log('E. runner 脚本源码锁');
{
  ok(runnerSrc.includes('git merge-base --is-ancestor'), 'E1 闸门：HEAD 祖先断言');
  ok(runnerSrc.includes("in('status', ['running', 'initializing'])") && runnerSrc.includes("eq('trading_mode', 'backtest')"),
    'E2 闸门：运行中 backtest 查询（虚拟/实盘不拦）');
  ok(runnerSrc.includes("R.POINT_TYPE_VERSION===process.argv[2]") && runnerSrc.includes("FP.FACTOR_PREBUY_VERSION===process.argv[3]"),
    'E3 闸门：树内 PT/FP 版本断言');
  ok(runnerSrc.includes("row.trading_mode !== 'backtest'"), 'E4 目标实验须为 backtest 模式');
  ok(runnerSrc.includes("countLinesWith(lines, '[ERROR]')") && runnerSrc.includes("'落库失败'") && runnerSrc.includes("'因子门异常'"),
    'E5 完整性三条逐行计数');
  ok(runnerSrc.includes("content.includes('收益统计已写入')") && runnerSrc.includes('content.includes(EXPECT_PACK)') && runnerSrc.includes('content.includes(EXPECT_PT)'),
    'E6 完成/横幅版本断言');
  ok(runnerSrc.includes("env.BACKTEST_TICK_CACHE_FROZEN = '1'"), 'E7 frozen 任务注入 env');
  ok(runnerSrc.includes('`PARALLEL_DONE ${TAG} rc='), 'E8 汇总终态行 PARALLEL_DONE');
  ok(runnerSrc.includes("require('./lib/backtest-parallel-plan.cjs')"), 'E9 使用纯调度模块');
  ok(runnerSrc.includes('new Set(IDS).size !== IDS.length'), 'E10 重复实验 id 拒启');
}

console.log(`\n全部通过：${passed} 断言`);
