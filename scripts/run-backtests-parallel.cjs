#!/usr/bin/env node
/**
 * 并行回测跑批器（2026-12-17 装载提速 + 并行跑多路；182 工作树内使用）
 *
 * 用法（在目标工作树内）：
 *   [ENGINE=rust|js] [MAX_CONCURRENT=2] [EXPECT_FP=FP102] [FROZEN_MODE=auto|all|off] \
 *     node scripts/run-backtests-parallel.cjs [--engine=rust|js] <须是 HEAD 祖先的提交> <标签> <超时秒> <期望 PT…> <期望主包版本 v…> <实验id> [<实验id> …]
 * 后台跑批示例：
 *   setsid nohup env EXPECT_FP=FP102 MAX_CONCURRENT=2 node scripts/run-backtests-parallel.cjs \
 *     2eca8e3b w48p 3600 PT192 v134 <ids…> > logs/run-parallel-w48p.out 2>&1 &
 *
 * 引擎（默认 Rust，保留 JS 回退）：
 *   - ENGINE/--engine 缺省 `rust`：spawn `[<richer-cli>, backtest, -e <id>, --force]`（cwd=WT、frozen env 同款）；
 *     JS 回退显式 `--engine=js` 或 `ENGINE=js`（原命令 `node main.js start-experiment -e <id> --force`）。
 *   - 二进制：RICHER_CLI_BIN（次选 RICHER_BIN）→ `WT/rust/target/release/richer-cli`；缺失/源码比二进制新时
 *     自动在 WT 内执行 `cargo build --release --offline --locked --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli`
 *     （尊重 CARGO/CARGO_TARGET_DIR；构建/二进制失败 fail-loud，绝不静默回退 JS）。
 *     日志打印 `git rev-parse HEAD` + 二进制 sha256 供审计；done/summary 追加 `ENGINE=...`。
 *
 * 闸门（红线 15，同 serial）：指定提交是 HEAD 祖先 ∧ 工作树已跟踪文件干净 ∧ 树内版本断言
 * （期望 PT / FP / 普通做市币激活；T362 起强势做市币可激活，不再要求其停用）∧ 当前无任何回测在跑（DB running/initializing
 * backtest；虚拟/实盘不拦）∧ 所有目标实验是 backtest 模式。
 *
 * 并行与缓存安全（scheduler = scripts/lib/backtest-parallel-plan.cjs）：
 *   - 同缓存 scope（同时间窗/源实验/Case 集合）绝不并发写缓存：每 scope 首个任务正常模式预热
 *     （刷新 tick 缓存 + 写窗口 token 元数据/graduation sidecar），成功后同 scope 其余任务自动
 *     以 frozen 只读模式启动（BACKTEST_TICK_CACHE_FROZEN=1：零探针/零增量拉取/零 DB 装载查询/
 *     零缓存写；同窗多臂同一行快照，装载 ~27s→~5s）。frozen 任务可并发（只读）。
 *   - FROZEN_MODE=all：全部 frozen（要求缓存已预热，缺失 fail-loud）；off：全部正常模式（同 scope 串行）。
 *   - MAX_CONCURRENT（缺省 2）限制总并发进程数；每个任务独立 logs/run-parallel-<标签>-<id>.out。
 *   - 每个实验：等到进程退出 → 日志须有「收益统计已写入」→ [ERROR] / 落库失败 / 因子门异常 三条为 0
 *     → 引擎横幅含期望 PT 与主包版本 → 写 logs/run-parallel-<标签>-<id>-done.txt。
 *   - 汇总 logs/run-parallel-<标签>-summary.txt，终态行 PARALLEL_DONE <标签> rc=<0|1>。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync, execSync } = require('child_process');

const WT = path.resolve(__dirname, '..');
process.chdir(WT);
const LOG_DIR = path.join(WT, 'logs');

const { computeTaskScope, createPlanner } = require('./lib/backtest-parallel-plan.cjs');
const { parseBacktestLog } = require('./lib/backtest-task-result.cjs');
const {
  resolveEngine,
  resolveRicherCliBin,
  buildTaskCommand,
  buildTaskEnv,
} = require('./lib/richer-tool-dispatch.cjs');

function usage() {
  return [
    '用法：node scripts/run-backtests-parallel.cjs [--engine=rust|js] <ancestor提交> <标签> <超时秒> <期望PT> <期望主包版本> <实验id> [<实验id>…]',
    '  --engine=rust|js  引擎选择（也可用环境变量 ENGINE；缺省 rust；显式 js 回退旧 JS 引擎）',
    '  二进制：RICHER_CLI_BIN（次选 RICHER_BIN）或 WT/rust/target/release/richer-cli；缺失/过期自动离线构建',
    '  环境：MAX_CONCURRENT=2 EXPECT_FP=FP75 FROZEN_MODE=auto|all|off',
  ].join('\n');
}
const rawArgv = process.argv.slice(2);
if (rawArgv.includes('--help') || rawArgv.includes('-h')) {
  console.log(usage());
  process.exit(0);
}
const engineRes = resolveEngine({ argv: rawArgv, env: process.env, envKey: 'ENGINE', defaultEngine: 'rust' });
if (!engineRes.ok) {
  console.error(`ENGINE 参数不合法：${engineRes.error}`);
  console.error(usage());
  process.exit(1);
}
const ENGINE = engineRes.engine;
const argv = engineRes.cleanArgv;
if (argv.length < 6) {
  console.error(usage());
  process.exit(1);
}
const [ANCESTOR, TAG, TIMEOUT_RAW, EXPECT_PT, EXPECT_PACK, ...IDS] = argv;
const TIMEOUT_S = Number(TIMEOUT_RAW);
if (!ANCESTOR || !TAG || !Number.isFinite(TIMEOUT_S) || TIMEOUT_S <= 0 || !EXPECT_PT || !EXPECT_PACK || !IDS.length) {
  console.error('参数不合法（ancestor/标签/超时秒/期望PT/期望主包版本/实验id 必填）');
  console.error(usage());
  process.exit(1);
}
if (new Set(IDS).size !== IDS.length) {
  console.error('实验 id 列表含重复：拒绝启动（避免同实验并发互相覆盖数据）');
  process.exit(1);
}
const EXPECT_FP = process.env.EXPECT_FP || 'FP75';
const MAX_CONCURRENT = Math.max(1, Number.parseInt(process.env.MAX_CONCURRENT || '2', 10) || 2);
const FROZEN_MODE = process.env.FROZEN_MODE || 'auto';
if (!['auto', 'all', 'off'].includes(FROZEN_MODE)) {
  console.error(`FROZEN_MODE 仅支持 auto|all|off（当前 ${FROZEN_MODE}）`);
  process.exit(1);
}
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
const SUM = path.join(LOG_DIR, `run-parallel-${TAG}-summary.txt`);
fs.writeFileSync(SUM, '');

function note(...args) {
  const line = `[${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}] ${args.join(' ')}`;
  console.log(line);
  fs.appendFileSync(SUM, line + '\n');
}
function fail(msg) {
  note(`FAIL ${msg}`);
  fs.appendFileSync(SUM, `PARALLEL_DONE ${TAG} rc=1\n`);
  process.exit(1);
}
function finalize(rc) {
  note(`并行回测结束 rc=${rc}`);
  fs.appendFileSync(SUM, `PARALLEL_DONE ${TAG} rc=${rc}\n`);
  process.exit(rc);
}

// ── DB 辅助（service key；dbManager 初始化 stdout 压掉防污染）──
function dbClient() {
  require('dotenv').config({ path: path.join(WT, 'config/.env') });
  const { dbManager } = require('../src/services/dbManager');
  const orig = console.log;
  console.log = () => {};
  try {
    return dbManager.getClient();
  } finally {
    console.log = orig;
  }
}

async function gateAndPlan() {
  note(`━━ 闸门① 工作树已跟踪文件干净；HEAD 含指定提交 ${ANCESTOR}`);
  const statusOut = execSync('git status --short', { cwd: WT, encoding: 'utf8' });
  const trackedDirty = statusOut.split('\n').filter((l) => l && !l.startsWith('??'));
  if (trackedDirty.length) fail(`工作树有已跟踪文件改动: ${trackedDirty.join(' ; ')}`);
  let head;
  try {
    head = execSync('git rev-parse --short HEAD', { cwd: WT, encoding: 'utf8' }).trim();
    execSync(`git merge-base --is-ancestor ${JSON.stringify(ANCESTOR)} HEAD`, { cwd: WT, stdio: 'pipe' });
  } catch (_) {
    fail(`HEAD ${head || '?'} 不含指定提交 ${ANCESTOR}`);
  }
  note(`━━ 闸门② 树内版本断言`);
  const versionSnippet = `
const R=require('./src/market-analysis/point-type-router.js');
const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const S=require('./src/market-analysis/sell-point-type-router.js');
console.log('VERSION_CHECK HEAD='+process.argv[1]+' PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' SPT='+S.SELL_POINT_TYPE_VERSION
  +' active='+R.POINT_TYPES.filter(t=>t.active!==false).map(t=>t.id).join(','));
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const ok=R.POINT_TYPE_VERSION===process.argv[2]&&!!mm&&mm.active===true&&!!R.POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit')&&FP.FACTOR_PREBUY_VERSION===process.argv[3];
console.log('  普通做市币因子门激活臂='+JSON.stringify(mm.policy.factorCheckArmActivate));
process.exit(ok?0:3);
`;
  try {
    const out = execFileSync(process.execPath, ['-e', versionSnippet, head, EXPECT_PT, EXPECT_FP],
      { cwd: WT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    process.stdout.write(out);
  } catch (e) {
    if (e.stdout) process.stdout.write(String(e.stdout));
    fail(`树内版本断言不过（期望 ${EXPECT_PT} / ${EXPECT_FP} / 普通做市币激活；T362 起强势做市币可激活，不再要求其停用）`);
  }
  note(`━━ 闸门③ 无其它回测在跑（DB running/initializing backtest）`);
  const db = dbClient();
  const { data: running, error: rErr } = await db.from('experiments')
    .select('id, experiment_name')
    .in('status', ['running', 'initializing'])
    .eq('trading_mode', 'backtest');
  if (rErr) fail(`查询运行中回测失败: ${rErr.message}`);
  if (running && running.length) {
    fail(`有别的回测在跑（本跑批器只在无其它回测时启动，避免 DB/缓存争用）：${running.map((x) => `${x.id} ${x.experiment_name}`).join(' ; ')}`);
  }
  note(`闸门通过：HEAD=${head}`);

  // 任务配置（scope/freezable 由 config.backtest 推导）
  const { data: rows, error: eErr } = await db.from('experiments')
    .select('id, experiment_name, config, trading_mode')
    .in('id', IDS);
  if (eErr) fail(`读取实验行失败: ${eErr.message}`);
  const byId = new Map((rows || []).map((r) => [r.id, r]));
  const tasks = [];
  for (const id of IDS) {
    const row = byId.get(id);
    if (!row) fail(`实验不存在: ${id}`);
    if (row.trading_mode !== 'backtest') fail(`实验 ${id} 不是 backtest 模式（trading_mode=${row.trading_mode}）`);
    const sc = computeTaskScope(id, row.config || {});
    tasks.push({ id, scope: sc.scope, freezable: sc.freezable, name: row.experiment_name || '' });
  }
  return tasks;
}

function collectTaskResult(task, frozen, code, signal, timedOut, t0, outPath) {
  const elapsed = Math.round((Date.now() - t0) / 1000);
  if (timedOut) note(`FAIL ${task.id} 超时 ${TIMEOUT_S}s，已 kill`);
  // 最新日志（experiment-<id>-*.log）
  let logPath = '';
  let newestMtime = -1;
  try {
    for (const f of fs.readdirSync(LOG_DIR)) {
      if (!f.startsWith(`experiment-${task.id}-`) || !f.endsWith('.log')) continue;
      const st = fs.statSync(path.join(LOG_DIR, f));
      if (st.mtimeMs >= newestMtime) { newestMtime = st.mtimeMs; logPath = path.join(LOG_DIR, f); }
    }
  } catch (_) { /* ignore */ }
  const rcStr = code != null ? String(code) : `signal:${signal || '?'}`;
  if (!logPath) {
    note(`FAIL ${task.id} 找不到日志（out: ${outPath}）`);
    return { ok: false, doneText: `EXP=${task.id}\nHEAD=${execSync('git rev-parse --short HEAD', { cwd: WT, encoding: 'utf8' }).trim()}\nRC=${rcStr}\nMODE=${frozen ? 'frozen' : 'warm'}\nSCOPE=${task.scope}\nLOG=NONE\n` };
  }
  const content = fs.readFileSync(logPath, 'utf8');
  const parsed = parseBacktestLog(content, { expectPack: EXPECT_PACK, expectPt: EXPECT_PT });
  const { E, W, G, stats, replay, packLine, ptLine, typeLines } = parsed;
  const doneText = [
    `EXP=${task.id}`,
    `HEAD=${execSync('git rev-parse --short HEAD', { cwd: WT, encoding: 'utf8' }).trim()}`,
    `RC=${rcStr}`,
    `MODE=${frozen ? 'frozen' : 'warm'}`,
    `SCOPE=${task.scope}`,
    `LOG=${logPath}`,
    `ERROR=${E} WRITE_FAIL=${W} GATE_EXC=${G}`,
    `REPLAY=${replay}`,
    `STATS=${stats}`,
    `PACK=${packLine}`,
    `PT=${ptLine}`,
    `TYPES=${typeLines}`,
    `ENGINE=${ENGINE}`,
  ].join('\n') + '\n';
  let ok = true;
  if (code !== 0 || timedOut) {
    note(`FAIL ${task.id} 引擎退出码 ${rcStr}（见 ${path.relative(WT, outPath)} 尾部）`);
    ok = false;
  }
  if (!parsed.integrityZero) {
    note(`FAIL ${task.id} 完整性三条不为 0（ERROR=${E} WRITE_FAIL=${W} GATE_EXC=${G}）`);
    ok = false;
  }
  if (!parsed.hasStats) {
    note(`FAIL ${task.id} 日志无「收益统计已写入」`);
    ok = false;
  }
  if (!parsed.hasPack) {
    note(`FAIL ${task.id} 引擎横幅没有主包 ${EXPECT_PACK}`);
    ok = false;
  }
  if (!parsed.hasPt) {
    note(`FAIL ${task.id} 引擎横幅没有 ${EXPECT_PT}`);
    ok = false;
  }
  return { ok, doneText, logPath, summaryLine: `用时 ${elapsed}s | MODE=${frozen ? 'frozen' : 'warm'} | ${stats}` };
}

async function main() {
  const rawTasks = await gateAndPlan();
  let rustBin = null;
  if (ENGINE === 'rust') {
    note('━━ 闸门④ Rust 引擎二进制解析（RICHER_CLI_BIN → WT/rust/target/release/richer-cli；缺失/过期自动离线构建）');
    const bin = resolveRicherCliBin({
      wt: WT,
      env: process.env,
      note: (msg) => note(msg),
      output: (s) => {
        const t = String(s || '').replace(/\n+$/, '');
        if (t) note(t);
      },
    });
    if (!bin.ok) fail(`Rust 引擎二进制不可用: ${bin.error}`);
    rustBin = bin.path;
    note(`Rust 二进制审计: PATH=${bin.path} SHA256=${bin.sha256} HEAD=${bin.head || '?'} SOURCE=${bin.source} BUILT=${bin.built ? '1' : '0'} ASSERT=${bin.asserted ? 'WT-COMMIT' : 'EXTERNAL'}`);
  } else {
    note('引擎：JS 回退（node main.js start-experiment；ENGINE=js / --engine=js）');
  }
  process.env.ENGINE = ENGINE;
  const plan = createPlanner(rawTasks, FROZEN_MODE);
  note(`◆ 并行跑批标签=${TAG} | ENGINE=${ENGINE} | MAX_CONCURRENT=${MAX_CONCURRENT} | FROZEN_MODE=${FROZEN_MODE} | 任务 ${rawTasks.length} 个`);
  for (const t of rawTasks) {
    note(`  · ${t.id} scope=${t.scope}${t.freezable ? '' : '（不可冻结：cacheEnabled=false）'} name=${t.name}`);
  }
  const active = new Map(); // id → { child, fd, outPath, t0, timer, killTimer, timedOut, wasFrozen }
  let rc = 0;
  let finished = false;
  let stopping = false;

  function finishTask(task, frozen, code, signal, timedOut, t0, outPath) {
    const res = collectTaskResult(task, frozen, code, signal, timedOut, t0, outPath);
    const donePath = path.join(LOG_DIR, `run-parallel-${TAG}-${task.id}-done.txt`);
    fs.writeFileSync(donePath, res.doneText);
    note(res.doneText.trimEnd().replace(/\n/g, '\n    '));
    fs.appendFileSync(SUM, res.doneText);
    plan.onFinish(task, res.ok);
    if (!res.ok) rc = 1;
    else note(`${task.id} 跑批完成（${res.summaryLine}）`);
    pump();
  }

  function launch(task, frozen) {
    const outPath = path.join(LOG_DIR, `run-parallel-${TAG}-${task.id}.out`);
    const fd = fs.openSync(outPath, 'w');
    const env = buildTaskEnv(process.env, { frozen, engine: ENGINE });
    const cmd = buildTaskCommand({
      engine: ENGINE,
      nodePath: process.execPath,
      rustBin,
      taskId: task.id,
    });
    const child = spawn(cmd.program, cmd.args, {
      cwd: WT, env, stdio: ['ignore', fd, fd],
    });
    const t0 = Date.now();
    const entry = { child, fd, outPath, t0, frozen, timedOut: false, timer: null, killTimer: null, done: false };
    active.set(task.id, entry);
    entry.timer = setTimeout(() => {
      entry.timedOut = true;
      try { child.kill('SIGTERM'); } catch (_) { /* ignore */ }
      entry.killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) { /* ignore */ } }, 10000);
    }, TIMEOUT_S * 1000);
    note(`━━ ${task.id} 开始（ENGINE=${ENGINE}，MODE=${frozen ? 'frozen 只读快照' : 'warm 正常预热'}，scope=${task.scope}）`);
    child.on('close', (code, signal) => {
      if (entry.done) return;
      entry.done = true;
      clearTimeout(entry.timer);
      if (entry.killTimer) clearTimeout(entry.killTimer);
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
      active.delete(task.id);
      finishTask(task, frozen, code, signal, entry.timedOut, t0, outPath);
    });
    child.on('error', (err) => {
      if (entry.done) return;
      entry.done = true;
      clearTimeout(entry.timer);
      if (entry.killTimer) clearTimeout(entry.killTimer);
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
      active.delete(task.id);
      note(`FAIL ${task.id} spawn 失败: ${err.message}`);
      finishTask(task, frozen, 1, null, false, t0, outPath);
    });
  }

  function pump() {
    if (finished) return;
    if (stopping) {
      if (active.size === 0) {
        finished = true;
        finalize(1);
      }
      return;
    }
    while (active.size < MAX_CONCURRENT) {
      const next = plan.nextRunnable();
      if (!next) break;
      plan.onStart(next.task, next.frozen);
      launch(next.task, next.frozen);
    }
    if (plan.allDone() && active.size === 0) {
      finished = true;
      finalize(rc);
    } else if (active.size === 0) {
      // 防御：无活跃任务但仍有 pending（调度器 bug）→ fail-loud
      finished = true;
      note(`FAIL 调度器无活跃任务但仍有未完成任务: ${plan.tasks.filter((t) => t.status === 'pending').map((t) => t.id).join(',')}`);
      finalize(1);
    }
  }

  const onStopSignal = (sig) => {
    if (stopping) return;
    stopping = true;
    note(`收到 ${sig}：停止派发新任务，终止 ${active.size} 个在跑任务`);
    for (const e of active.values()) { try { e.child.kill('SIGTERM'); } catch (_) { /* ignore */ } }
    if (active.size === 0) { finished = true; finalize(1); }
  };
  process.on('SIGINT', () => onStopSignal('SIGINT'));
  process.on('SIGTERM', () => onStopSignal('SIGTERM'));
  pump();
}

main().catch((e) => {
  note(`FAIL 跑批器异常: ${e && e.stack ? e.stack : e}`);
  try { fs.appendFileSync(SUM, `PARALLEL_DONE ${TAG} rc=1\n`); } catch (_) { /* ignore */ }
  process.exit(1);
});
