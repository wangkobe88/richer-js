#!/usr/bin/env node
'use strict';
/**
 * A2 盘面审计批量编排器（零 DB；在 182 工作树内跑 read-only audit.cjs）。
 *
 * 背景：A2 门控误伤分析前需对 6 窗逐个跑 `scripts/mm-gate-audit/audit.cjs`。
 * 单窗耗时 5~21s（主要信号分页 × DB 延迟），逐窗手跑串行 ~80s 且易漏窗/错配
 * tick 缓存目录。本工具按 `--baseline-json` 窗口起止自动推导 BacktestTickCache
 * scope 目录（`data/tick-cache/backtest/win-<compact>`，同一 naming 函数锁定），
 * 并发执行 6 窗、逐窗落 log/summary、最终产出 audit-index.json；产物直接喂
 * `gate-review.cjs --audit-dir`。
 *
 * 用法（182 工作树内）：
 *   node plugins/strategy-loop/scripts/audit-windows.cjs \
 *     --baseline-json <RUN_DIR>/evidence/baseline-ids.json \
 *     --experiments <RUN_DIR>/ab/<label>-experiments.json \
 *     --out-dir <RUN_DIR>/audit --jobs 3 [--keys w0,w1,w2,w3,w4,wp]
 *   # 基线审计：省略 --experiments 用 baseline.expIds
 *   node ... --baseline-json ... --out-dir ... --dry-run
 *
 * 退出码：0 全部成功；1 任一窗失败；2 参数/环境错误。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const REPO_ROOT_DEFAULT = path.resolve(__dirname, '..', '..', '..');

function parseArgs(argv) {
  const out = {
    root: REPO_ROOT_DEFAULT, baselineJson: null, experiments: null, outDir: null,
    keys: null, jobs: 3, timeoutSec: 300, cacheRoot: 'data/tick-cache/backtest',
    auditScript: 'scripts/mm-gate-audit/audit.cjs', dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--root') out.root = path.resolve(argv[++i]);
    else if (a === '--baseline-json') out.baselineJson = path.resolve(argv[++i]);
    else if (a === '--experiments') out.experiments = path.resolve(argv[++i]);
    else if (a === '--out-dir') out.outDir = path.resolve(argv[++i]);
    else if (a === '--keys') out.keys = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--jobs') out.jobs = Number(argv[++i]);
    else if (a === '--timeout-sec') out.timeoutSec = Number(argv[++i]);
    else if (a === '--cache-root') out.cacheRoot = argv[++i];
    else if (a === '--audit-script') out.auditScript = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function usage() {
  return [
    '用法: node plugins/strategy-loop/scripts/audit-windows.cjs --baseline-json <file> --out-dir <dir>',
    '  [--experiments <mapping.json>] [--keys w0,w1,w2,w3,w4,wp] [--jobs 3] [--timeout-sec 300]',
    '  [--cache-root data/tick-cache/backtest] [--root <repo>] [--dry-run]',
  ].join('\n');
}

/** 与 src/trading-engine/implementations/BacktestEngine.js buildWindowCacheScopeKey 逐字同式。 */
function windowCacheScopeKey(startIso, endIso) {
  const compact = (v) => new Date(v).toISOString().toLowerCase().replace(/[^a-z0-9]/g, '');
  return `win-${compact(startIso)}_${compact(endIso)}`;
}

function loadExperiments(args) {
  const baseline = JSON.parse(fs.readFileSync(args.baselineJson, 'utf8'));
  const windows = baseline.windows || {};
  let expIds = baseline.expIds || baseline.experimentIds || baseline.ids || null;
  if (args.experiments) {
    const m = JSON.parse(fs.readFileSync(args.experiments, 'utf8'));
    expIds = m.ids || m.expIds || m.experimentIds || m;
  }
  if (!expIds || typeof expIds !== 'object') throw new Error('缺少实验 id 映射（--experiments 或 baseline.expIds）');
  return { baseline, windows, expIds };
}

function buildPlan(args) {
  const { windows, expIds } = loadExperiments(args);
  const keys = args.keys && args.keys.length ? args.keys : Object.keys(expIds);
  const steps = [];
  for (const key of keys) {
    const expId = expIds[key];
    const win = windows[key];
    if (!expId) throw new Error(`缺少窗口实验 id: ${key}`);
    if (!Array.isArray(win) || win.length < 2) throw new Error(`baseline 缺窗口起止: ${key}`);
    const scopeKey = windowCacheScopeKey(win[0], win[1]);
    const cacheDir = path.join(args.root, args.cacheRoot, scopeKey);
    const outFile = args.outDir ? path.join(args.outDir, `audit-${key}.jsonl.gz`) : null;
    const logFile = args.outDir ? path.join(args.outDir, `audit-${key}.log`) : null;
    steps.push({
      key, expId, start: win[0], end: win[1], scopeKey, cacheDir,
      cacheExists: fs.existsSync(cacheDir), outFile, logFile,
      auditScript: path.isAbsolute(args.auditScript) ? args.auditScript : path.join(args.root, args.auditScript),
    });
  }
  return { keys, steps };
}

function parseSummaryJson(outFile) {
  try {
    return JSON.parse(fs.readFileSync(outFile + '.summary.json', 'utf8'));
  } catch (_) { return null; }
}

function runOne(step, { root, timeoutMs, spawnImpl = spawn }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    if (!fs.existsSync(step.cacheDir)) {
      resolve({ key: step.key, ok: false, expId: step.expId, cacheDir: step.cacheDir, rc: null, durationMs: 0, error: 'TICK_CACHE_MISSING' });
      return;
    }
    fs.mkdirSync(path.dirname(step.logFile), { recursive: true });
    const fd = fs.openSync(step.logFile, 'w');
    let child;
    try {
      child = spawnImpl(process.execPath, [step.auditScript, step.expId, step.cacheDir, step.outFile], {
        cwd: root, env: { ...process.env, RJ_ROOT: root }, stdio: ['ignore', fd, fd],
      });
    } catch (e) {
      fs.closeSync(fd);
      resolve({ key: step.key, ok: false, expId: step.expId, cacheDir: step.cacheDir, rc: null, durationMs: Date.now() - t0, error: e.message });
      return;
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch (_) {}
    }, timeoutMs);
    const done = (rc, err) => {
      clearTimeout(timer);
      try { fs.closeSync(fd); } catch (_) {}
      const summary = rc === 0 ? parseSummaryJson(step.outFile) : null;
      resolve({
        key: step.key, ok: rc === 0 && !err && fs.existsSync(step.outFile),
        expId: step.expId, cacheDir: step.cacheDir, outFile: step.outFile, logFile: step.logFile,
        rc, durationMs: Date.now() - t0, timedOut: timedOut || undefined, error: err ? String(err.message || err) : undefined,
        summary,
      });
    };
    child.on('error', (e) => done(child.exitCode, e));
    child.on('close', (code) => done(code, code === 0 ? null : new Error(timedOut ? `TIMEOUT_${timeoutMs}ms` : `RC_${code}`)));
  });
}

async function runAuditPlan(plan, opts) {
  const jobs = Math.max(1, Number(opts.jobs) || 1);
  const results = new Array(plan.steps.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= plan.steps.length) return;
      results[i] = await runOne(plan.steps[i], opts);
      if (!opts.quiet) {
        const r = results[i];
        process.stderr.write(`[audit-windows] ${r.key} ${r.ok ? 'OK' : 'FAIL'} rc=${r.rc} ${(r.durationMs / 1000).toFixed(1)}s${r.error ? ' ' + r.error : ''}\n`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, plan.steps.length) }, () => worker()));
  return results;
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(usage()); return; }
  if (!args.baselineJson) throw new Error('--baseline-json 必填');
  if (!args.dryRun && !args.outDir) throw new Error('--out-dir 必填（--dry-run 除外）');
  if (args.outDir) fs.mkdirSync(args.outDir, { recursive: true });
  const plan = buildPlan(args);
  if (args.dryRun) {
    console.log(JSON.stringify({ ok: true, dryRun: true, jobs: args.jobs, timeoutSec: args.timeoutSec, plan }, null, 2));
    return;
  }
  const missing = plan.steps.filter((s) => !s.cacheExists);
  if (missing.length) {
    console.log(JSON.stringify({ ok: false, error: 'TICK_CACHE_MISSING', missing: missing.map((s) => ({ key: s.key, cacheDir: s.cacheDir })) }, null, 2));
    process.exitCode = 1;
    return;
  }
  const results = await runAuditPlan(plan, { root: args.root, jobs: args.jobs, timeoutMs: args.timeoutSec * 1000 });
  const index = {
    generatedAt: new Date().toISOString(),
    root: args.root, baselineJson: args.baselineJson, experiments: args.experiments,
    jobs: args.jobs, ok: results.every((r) => r.ok),
    results,
  };
  const idxFile = path.join(args.outDir, 'audit-index.json');
  fs.writeFileSync(idxFile, JSON.stringify(index, null, 2) + '\n');
  console.log(JSON.stringify(index, null, 2));
  console.log(index.ok ? `AUDIT_ALL_OK ${idxFile}` : `AUDIT_ALL_FAILED ${idxFile}`);
  if (!index.ok) process.exitCode = 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(`AUDIT_WINDOWS_ERROR ${e.stack || e.message}`); process.exitCode = 2; });
}

module.exports = { parseArgs, loadExperiments, buildPlan, windowCacheScopeKey, parseSummaryJson, runOne, runAuditPlan };
