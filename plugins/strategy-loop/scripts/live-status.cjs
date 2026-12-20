#!/usr/bin/env node
'use strict';
/**
 * 实盘运维只读健康快照（182 跑；零写库零改文件——除 --out 指定的输出文件）。
 *
 * 用法（在 182 任意工作树内，service key）：
 *   node plugins/strategy-loop/scripts/live-status.cjs [--out <file>] [--log-stale-sec 600]
 *     [--error-warn-count 3] [--dir <logs 目录候选>]...
 *
 * 采集：实验单实例锁（/tmp/richer-js-exp-<id>.lock，pid 活性 + /proc cmdline/cwd）、
 * DB live/backtest 运行行、logs/experiment-<id>-*.log 尾部健康（最后日志时刻 / ERROR 计数 / 尾部行）。
 * 输出：buildLiveStatusSnapshot 的 JSON（含 alerts：error/warn/info）。
 *
 * 只读——不做任何部署、重启、停止、写库操作。处置动作必须经用户批准后由主会话/loop-live-ops 另行执行。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO_ROOT = process.env.RJ_ROOT || path.resolve(__dirname, '..', '..', '..');

const LOCK_PREFIX = 'richer-js-exp-';
const DEFAULT_THRESHOLDS = {
  logStaleSec: 600,
  recentErrorWarnCount: 3,
  tailBytes: 131072,
  tailLines: 25,
};

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

/** 单锁文本 → {pid, cmd, acquiredAt}；损坏/缺字段返回 null */
function parseLockJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  let o;
  try { o = JSON.parse(text); } catch (_) { return null; }
  if (!isObj(o)) return null;
  const pid = Number(o.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return { pid, cmd: typeof o.cmd === 'string' ? o.cmd : '', acquiredAt: o.acquiredAt || null };
}

/** 进程命令行分类（strategy-loop 运维视角） */
function classifyProcess(cmd) {
  const s = String(cmd || '');
  if (/run-backtests-(parallel|serial)/.test(s)) return 'backtest-runner';
  if (/main\.js\s+start-experiment/.test(s)) return 'engine-start';
  if (/run-engine\.js/.test(s)) return 'run-engine';
  if (/web-server\.js/.test(s)) return 'web-server';
  if (/narrative[\\/]engine/.test(s)) return 'narrative-worker';
  return 'node-other';
}

/** 从命令行提取实验 id（start-experiment -e <id> / run-engine.js <id>） */
function extractExperimentId(cmd) {
  const s = String(cmd || '');
  let m = s.match(/start-experiment\b[^\n]*?(?:-e|--experiment-id)\s+([A-Za-z0-9-]{8,})/);
  if (!m) m = s.match(/run-engine\.js\s+([A-Za-z0-9-]{8,})/);
  return m ? m[1] : null;
}

const TS_RE = /^\[(\d{4}-\d{2}-\d{2}T[0-9:.]+Z?)\]/;

/** 日志尾部文本 → 健康摘要（纯函数） */
function parseLogHealth(text, opts = {}) {
  const tailLines = opts.tailLines ?? DEFAULT_THRESHOLDS.tailLines;
  const lines = String(text || '').split('\n').filter((l) => l.trim().length > 0);
  let errorCount = 0;
  let warnCount = 0;
  let lastLogAt = null;
  for (const l of lines) {
    if (l.includes('[ERROR]')) errorCount++;
    if (l.includes('[WARN]')) warnCount++;
    const m = l.match(TS_RE);
    if (m) {
      const ms = Date.parse(m[1]);
      if (Number.isFinite(ms)) {
        if (lastLogAt == null || ms > Date.parse(lastLogAt)) lastLogAt = new Date(ms).toISOString();
      }
    }
  }
  return {
    lineCount: lines.length,
    errorCount,
    warnCount,
    lastLogAt,
    tail: lines.slice(-tailLines),
  };
}

/**
 * 健康告警（纯函数）。
 * 输入：liveExperiments（DB 近况行，含 id/name/status）、locks（含 experimentId/pid/alive）、
 *       logs（{ [expId]: {lastLogAt, errorCount, file} }）、backtestsRunning（DB 行）。
 */
function evaluateAlerts({ liveExperiments = [], locks = [], logs = {}, backtestsRunning = [], nowMs = Date.now(), thresholds = {} } = {}) {
  const th = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const alerts = [];
  const add = (severity, code, message, extra = {}) => alerts.push({ severity, code, message, ...extra });
  const liveIds = new Set(liveExperiments.map((e) => e.id));
  const running = liveExperiments.filter((e) => e.status === 'running' || e.status === 'initializing');
  const runningIds = new Set(running.map((e) => e.id));
  const aliveLocks = locks.filter((l) => l && l.alive === true);
  const liveLocks = aliveLocks.filter((l) => liveIds.has(l.experimentId));
  const nonLiveLocks = aliveLocks.filter((l) => !liveIds.has(l.experimentId));

  if (running.length > 1) {
    add('error', 'multiple_running_live_experiments',
      `DB 有 ${running.length} 个运行中的实盘实验（同一时间只允许一个实盘）`,
      { experimentIds: running.map((e) => e.id) });
  }
  if (liveLocks.length > 1) {
    add('error', 'multiple_live_processes',
      `发现 ${liveLocks.length} 个实盘实验活进程锁`,
      { experimentIds: liveLocks.map((l) => l.experimentId), pids: liveLocks.map((l) => l.pid) });
  }
  for (const e of running) {
    if (!aliveLocks.some((l) => l.experimentId === e.id)) {
      add('error', 'running_live_without_process',
        `实盘实验 ${e.id}（${e.name || ''}）DB 状态=${e.status} 但没有活进程锁（疑似已退出未改状态）`,
        { experimentId: e.id });
    }
  }
  for (const l of liveLocks) {
    if (!runningIds.has(l.experimentId)) {
      add('warn', 'live_process_without_running_row',
        `实盘实验 ${l.experimentId} 有活进程 pid=${l.pid}，但 DB 状态不在 running/initializing`,
        { experimentId: l.experimentId, pid: l.pid });
    }
  }
  for (const l of nonLiveLocks) {
    add('warn', 'orphan_experiment_lock',
      `存在不在近况实盘列表内的实验活进程锁：${l.experimentId} pid=${l.pid}（可能为虚拟实验或旧实盘）`,
      { experimentId: l.experimentId, pid: l.pid });
  }
  if (running.length === 0) {
    add('warn', 'no_running_live_experiment', '当前没有状态为 running/initializing 的实盘实验');
  }
  for (const e of running) {
    const lg = logs[e.id];
    if (!lg) {
      add('warn', 'log_missing', `实盘实验 ${e.id} 找不到日志文件`, { experimentId: e.id });
      continue;
    }
    if (lg.lastLogAt) {
      const ageSec = Math.round((nowMs - Date.parse(lg.lastLogAt)) / 1000);
      if (Number.isFinite(ageSec) && ageSec > th.logStaleSec) {
        add('warn', 'log_stale', `实盘实验 ${e.id} 最新日志距今 ${ageSec}s > ${th.logStaleSec}s（进程可能静默/卡死）`,
          { experimentId: e.id, ageSec });
      }
    }
    if (Number(lg.errorCount) >= th.recentErrorWarnCount) {
      add('warn', 'log_recent_errors',
        `实盘实验 ${e.id} 日志尾部 ERROR 行数=${lg.errorCount} ≥ ${th.recentErrorWarnCount}`,
        { experimentId: e.id, errorCount: lg.errorCount });
    }
  }
  if (backtestsRunning.length > 0) {
    add('info', 'backtests_running', `有 ${backtestsRunning.length} 条回测在跑（回测串行纪律参考）`,
      { experimentIds: backtestsRunning.map((b) => b.id) });
  }
  const order = { error: 0, warn: 1, info: 2 };
  alerts.sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
  return alerts;
}

/** 组装快照（纯函数） */
function buildLiveStatusSnapshot({ liveExperiments = [], locks = [], logs = {}, backtestsRunning = [], nowMs = Date.now(), thresholds = {} } = {}) {
  const th = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const alerts = evaluateAlerts({ liveExperiments, locks, logs, backtestsRunning, nowMs, thresholds: th });
  const running = liveExperiments.filter((e) => e.status === 'running' || e.status === 'initializing');
  const liveLocks = locks.filter((l) => l && l.alive === true && liveExperiments.some((e) => e.id === l.experimentId));
  const logsOut = {};
  for (const [id, lg] of Object.entries(logs || {})) {
    if (!lg) continue;
    const lastLogAt = lg.lastLogAt || null;
    logsOut[id] = {
      ...lg,
      lastLogAgeSec: lastLogAt ? Math.round((nowMs - Date.parse(lastLogAt)) / 1000) : null,
    };
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date(nowMs).toISOString(),
    thresholds: { logStaleSec: th.logStaleSec, recentErrorWarnCount: th.recentErrorWarnCount },
    summary: {
      runningLiveCount: running.length,
      aliveLiveLockCount: liveLocks.length,
      healthy: !alerts.some((a) => a.severity === 'error'),
      errorCount: alerts.filter((a) => a.severity === 'error').length,
      warnCount: alerts.filter((a) => a.severity === 'warn').length,
    },
    liveExperiments,
    locks,
    logs: logsOut,
    backtestsRunning,
    alerts,
    readOnly: true,
  };
}

/** 读取文件尾部字节（大日志只读尾段） */
function readTailText(file, maxBytes = DEFAULT_THRESHOLDS.tailBytes) {
  const stat = fs.statSync(file);
  const start = Math.max(0, stat.size - maxBytes);
  const len = stat.size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); }
  return buf.toString('utf8');
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readPidInfo(pid) {
  let cmd = null;
  let cwd = null;
  try {
    if (fs.existsSync(`/proc/${pid}/cmdline`)) {
      cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
      cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
    }
  } catch (_) { /* 进程已退出或权限不足 */ }
  return { cmd, cwd };
}

/** 扫描 /tmp 实验锁（182 Linux；非 Linux / 无 /tmp 锁时返回空数组） */
function collectLocks() {
  const out = [];
  const tmp = os.tmpdir();
  let names = [];
  try { names = fs.readdirSync(tmp); } catch (_) { return out; }
  for (const name of names) {
    if (!name.startsWith(LOCK_PREFIX) || !name.endsWith('.lock')) continue;
    const experimentId = name.slice(LOCK_PREFIX.length, -'.lock'.length);
    let parsed = null;
    try { parsed = parseLockJson(fs.readFileSync(path.join(tmp, name), 'utf8')); } catch (_) { parsed = null; }
    if (!parsed) {
      out.push({ experimentId, pid: null, alive: false, cmd: null, cwd: null, acquiredAt: null, corrupt: true, lockPath: path.join(tmp, name) });
      continue;
    }
    const alive = isPidAlive(parsed.pid);
    const info = alive ? readPidInfo(parsed.pid) : { cmd: null, cwd: null };
    out.push({
      experimentId,
      pid: parsed.pid,
      alive,
      cmd: info.cmd || parsed.cmd || null,
      cwd: info.cwd,
      acquiredAt: parsed.acquiredAt,
      lockPath: path.join(tmp, name),
    });
  }
  return out;
}

/** 扫描 cwd 落在仓库目录附近或命令行涉及 richer-js 的 node 进程（仅信息展示） */
function collectProcesses(repoRoot) {
  if (!fs.existsSync('/proc')) return [];
  const roots = [path.resolve(repoRoot || REPO_ROOT), '/home/ubuntu/richer-js'];
  const out = [];
  let pids = [];
  try { pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch (_) { return out; }
  for (const pidStr of pids) {
    const pid = Number(pidStr);
    const { cmd, cwd } = readPidInfo(pid);
    if (!cmd) continue;
    const inRepo = cwd && roots.some((r) => cwd === r || cwd.startsWith(r + '-') || cwd.startsWith(r + '/'));
    if (!inRepo && !/richer-js/.test(cmd)) continue;
    const role = classifyProcess(cmd);
    if (role === 'node-other' && !inRepo) continue;
    out.push({ pid, role, cmd, cwd, experimentId: extractExperimentId(cmd) });
  }
  return out;
}

function mergeConfig() {
  const { loadMergedConfig } = require('./config.cjs');
  return loadMergedConfig({ repoRoot: REPO_ROOT, configFile: path.join(REPO_ROOT, 'plugins/strategy-loop/config.default.json') });
}

function findLogFile(expId, candidateDirs) {
  const seen = new Set();
  for (const dir of candidateDirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    if (!fs.existsSync(dir)) continue;
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { continue; }
    const matches = names
      .filter((n) => n.startsWith(`experiment-${expId}-`) && n.endsWith('.log'))
      .map((n) => path.join(dir, n));
    if (!matches.length) continue;
    matches.sort((a, b) => {
      try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch (_) { return 0; }
    });
    return matches[0];
  }
  return null;
}

function parseArgs(argv) {
  const out = { dirs: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') out.out = argv[++i];
    else if (a === '--log-stale-sec') out.logStaleSec = Number(argv[++i]);
    else if (a === '--error-warn-count') out.errorWarnCount = Number(argv[++i]);
    else if (a === '--dir') out.dirs.push(argv[++i]);
    else if (a === '--repo') out.repo = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法：node live-status.cjs [--out <file>] [--log-stale-sec 600] [--error-warn-count 3] [--dir <logs dir>]...');
    return;
  }
  require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
  const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
  const db = dbManager.getClient();
  const cfg = mergeConfig();
  const th = { ...DEFAULT_THRESHOLDS, ...((cfg.team && cfg.team.liveOps) || {}) };
  if (Number.isFinite(args.logStaleSec)) th.logStaleSec = args.logStaleSec;
  if (Number.isFinite(args.errorWarnCount)) th.recentErrorWarnCount = args.errorWarnCount;

  const expQ = await db.from('experiments')
    .select('id,experiment_name,trading_mode,status,updated_at,created_at,config')
    .eq('trading_mode', 'live')
    .order('updated_at', { ascending: false })
    .limit(20);
  if (expQ.error) throw new Error(expQ.error.message);
  const liveRows = (expQ.data || []).filter((e) => ['running', 'initializing', 'stopped', 'failed', 'completed'].includes(e.status));
  const strategyIds = [...new Set(liveRows.map((e) => e.config && e.config.strategyId).filter(Boolean))];
  const packById = new Map();
  if (strategyIds.length) {
    const pq = await db.from('strategy_library').select('id,name,version').in('id', strategyIds);
    if (pq.error) throw new Error(pq.error.message);
    for (const p of pq.data || []) packById.set(p.id, { id: p.id, name: p.name, version: p.version });
  }
  const liveExperiments = liveRows.map((e) => {
    const c = e.config || {};
    const sr = c.strategyResolved || {};
    const sid = c.strategyId || null;
    return {
      id: e.id,
      name: e.experiment_name,
      status: e.status,
      updatedAt: e.updated_at,
      createdAt: e.created_at,
      strategyId: sid,
      pack: sid ? (packById.get(sid) || null) : null,
      modules: (sr.modules && typeof sr.modules === 'object') ? sr.modules : null,
      platform: c.platform || null,
      pointTypesActive: (c.pointTypes && c.pointTypes.active) || null,
    };
  });

  const btQ = await db.from('experiments').select('id,experiment_name,status,trading_mode')
    .eq('trading_mode', 'backtest').in('status', ['running', 'initializing']);
  if (btQ.error) throw new Error(btQ.error.message);

  const locks = collectLocks();
  const processes = collectProcesses(args.repo || REPO_ROOT);

  const logDirs = [];
  if (args.dirs.length) logDirs.push(...args.dirs);
  for (const l of locks) if (l.cwd) logDirs.push(path.join(l.cwd, 'logs'));
  for (const p of processes) if (p.cwd) logDirs.push(path.join(p.cwd, 'logs'));
  logDirs.push(path.join(REPO_ROOT, 'logs'), path.join((cfg.remote && cfg.remote.repoPath) || '/home/ubuntu/richer-js', 'logs'));

  const logs = {};
  for (const e of liveExperiments.filter((x) => x.status === 'running' || x.status === 'initializing')) {
    const file = findLogFile(e.id, logDirs);
    if (!file) continue;
    let text = '';
    let mtimeMs = null;
    let sizeBytes = null;
    try {
      text = readTailText(file, th.tailBytes);
      const st = fs.statSync(file);
      mtimeMs = st.mtimeMs;
      sizeBytes = st.size;
    } catch (err) {
      logs[e.id] = { file, error: String(err.message || err), lastLogAt: null, errorCount: 0, warnCount: 0, tail: [] };
      continue;
    }
    const health = parseLogHealth(text, { tailLines: th.tailLines });
    logs[e.id] = { file, mtimeMs, sizeBytes, tailBytesRead: text.length, ...health };
  }

  const snapshot = buildLiveStatusSnapshot({
    liveExperiments,
    locks: locks.map((l) => ({ ...l })),
    logs,
    backtestsRunning: btQ.data || [],
    nowMs: Date.now(),
    thresholds: th,
  });
  snapshot.processes = processes;
  snapshot.meta = {
    repoRoot: REPO_ROOT,
    readOnly: true,
    note: '只读健康快照；任何部署/重启/切换须用户批准后另行执行。',
  };

  const json = JSON.stringify(snapshot, null, 2);
  if (args.out) {
    const abs = path.resolve(args.out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, json + '\n', 'utf8');
    fs.renameSync(tmp, abs);
    console.log(`LIVE_STATUS_OK ${abs}`);
  } else {
    console.log(json);
  }
  const s = snapshot.summary;
  console.log(`LIVE_SUMMARY runningLive=${s.runningLiveCount} aliveLocks=${s.aliveLiveLockCount} healthy=${s.healthy} errors=${s.errorCount} warns=${s.warnCount}`);
}

module.exports = {
  DEFAULT_THRESHOLDS, parseLockJson, classifyProcess, extractExperimentId,
  parseLogHealth, evaluateAlerts, buildLiveStatusSnapshot, readTailText, collectLocks, collectProcesses,
};

if (require.main === module) {
  main().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
}
