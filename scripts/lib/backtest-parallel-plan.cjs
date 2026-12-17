/**
 * 并行回测跑批调度纯函数（2026-12-17 装载提速 + 并行跑多路）
 *
 * 约束（安全优先）：
 *   1. 同一缓存 scope（同时间窗 / 同源实验 / 同 Case 集合）的「正常模式」任务绝不
 *      并发——正常模式会 STALE 增量拉取并写 tick 缓存 base/delta/meta + 窗口元数据
 *      sidecar，并发写同目录有竞态风险。
 *   2. 正常模式任务成功后，同 scope 的后续任务才能以 frozen 只读模式启动
 *      （零探针/零增量拉取/零缓存写；同窗 A/B 多臂共享同一份行快照，装载从 ~27s 降到
 *      ~5s 且消除臂间行漂移）。frozen 任务之间可并发（纯只读）。
 *   3. 正常任务启动期间冻结该 scope 的 snapshotReady，且要求无 frozen 任务在同 scope
 *      运行（正常写 vs 冻结读也不共存）。
 *   4. 模式：
 *        auto（缺省）：每 scope 首个任务正常预热，成功后其余 frozen
 *        all        ：所有可冻结任务直接 frozen（要求缓存已预热；缺失引擎 fail-loud）
 *        off        ：全部正常模式（同 scope 串行；不同 scope 可并行）
 */

'use strict';

/** 与 BacktestEngine.buildWindowCacheScopeKey 逐字同口径（防同窗分裂） */
function windowScopeKey(startMs, endMs) {
  const compact = (ms) => new Date(ms).toISOString().toLowerCase().replace(/[^a-z0-9]/g, '');
  return `win-${compact(startMs)}_${compact(endMs)}`;
}

/**
 * 由实验 config 推导缓存 scope + 是否可冻结。
 * 与 BacktestEngine 的缓存键双通道一致：sourceExperimentId > caseCollectionId > 窗口。
 */
function computeTaskScope(experimentId, config) {
  const bt = (config && config.backtest) || {};
  const freezable = bt.cacheEnabled !== false;
  if (bt.sourceExperimentId) {
    return { scope: `src:${bt.sourceExperimentId}`, freezable };
  }
  if (bt.caseCollectionId) {
    return { scope: `case:${String(bt.caseCollectionId).toLowerCase()}`, freezable };
  }
  if (bt.startTime && bt.endTime) {
    const s = new Date(bt.startTime).getTime();
    const e = new Date(bt.endTime).getTime();
    if (Number.isFinite(s) && Number.isFinite(e)) {
      return { scope: windowScopeKey(s, e), freezable };
    }
  }
  // 配置不完整（引擎启动会 fail-fast）→ 独立 scope，不共享缓存假设
  return { scope: `exp:${experimentId}`, freezable };
}

/**
 * @param {Array<{id:string, scope:string, freezable:boolean}>} rawTasks
 * @param {'auto'|'all'|'off'} mode
 */
function createPlanner(rawTasks, mode = 'auto') {
  if (!['auto', 'all', 'off'].includes(mode)) throw new Error(`未知 FROZEN_MODE: ${mode}`);
  const tasks = rawTasks.map((t, i) => ({
    id: t.id,
    scope: t.scope,
    freezable: t.freezable !== false,
    index: i,
    status: 'pending',
    frozen: null,
    ok: null,
  }));
  const scopeStates = new Map();
  const stateFor = (scope) => {
    let ss = scopeStates.get(scope);
    if (!ss) {
      ss = { snapshotReady: false, normalRunning: false, frozenRunning: 0 };
      scopeStates.set(scope, ss);
    }
    return ss;
  };

  function nextRunnable() {
    for (const t of tasks) {
      if (t.status !== 'pending') continue;
      const ss = stateFor(t.scope);
      if (mode === 'all') {
        if (t.freezable) return { task: t, frozen: true };
        if (!ss.normalRunning && ss.frozenRunning === 0) return { task: t, frozen: false };
        continue;
      }
      if (mode === 'off') {
        if (!ss.normalRunning && ss.frozenRunning === 0) return { task: t, frozen: false };
        continue;
      }
      // auto：正常预热成功且可冻结 → frozen（无须同 scope 互斥）
      if (t.freezable && ss.snapshotReady && !ss.normalRunning) return { task: t, frozen: true };
      // 否则必须正常模式（会写缓存）；要求同 scope 无正常/冻结任务在跑
      if (!ss.normalRunning && ss.frozenRunning === 0) return { task: t, frozen: false };
    }
    return null;
  }

  function onStart(task, frozen) {
    if (task.status !== 'pending') throw new Error(`onStart 非 pending 任务: ${task.id}`);
    task.status = 'running';
    task.frozen = frozen === true;
    const ss = stateFor(task.scope);
    if (task.frozen) {
      ss.frozenRunning += 1;
    } else {
      ss.normalRunning = true;
      ss.snapshotReady = false; // 正在写缓存：期间不派发 frozen
    }
  }

  function onFinish(task, ok) {
    if (task.status !== 'running') throw new Error(`onFinish 非 running 任务: ${task.id}`);
    task.status = 'done';
    task.ok = ok === true;
    const ss = stateFor(task.scope);
    if (task.frozen) {
      ss.frozenRunning -= 1;
      if (ss.frozenRunning < 0) throw new Error('frozenRunning 计数异常');
      // frozen 失败视为该快照不可信（可能缓存 sidecar 缺失/损坏或平台集未覆盖）→
      // 后续同 scope 任务退回正常模式预热，不在坏快照上连环失败
      if (!task.ok) ss.snapshotReady = false;
    } else {
      ss.normalRunning = false;
      ss.snapshotReady = task.ok; // 正常模式成功才可作为 frozen 快照源
    }
    return task;
  }

  return {
    mode,
    tasks,
    scopeStates,
    nextRunnable,
    onStart,
    onFinish,
    allDone: () => tasks.every((t) => t.status === 'done'),
    activeCount: () => tasks.filter((t) => t.status === 'running').length,
  };
}

module.exports = { windowScopeKey, computeTaskScope, createPlanner };
