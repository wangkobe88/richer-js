#!/usr/bin/env node
'use strict';
/**
 * 正式 A/B 单变量闭环编排器（182 隔离 worktree 内运行；单命令替代 8~12 条手工步骤）。
 *
 * 一次调用完成：
 *   1) 校验 worktree HEAD（= --commit，可省略取 HEAD）/ 树内 FP/PT/SPT 版本打印；
 *   2) 单实例锁 + 既有 backtest 进程检查（杜绝双 runner 同批并发事故）；
 *   3) 按 baseline JSON 的 6 窗（缺省 --windows 全部 key）逐窗 clone-experiment + tmp-mm-set-window；
 *      每克隆一条立即落盘 experiments 映射（失败也不丢已建实验 id）；
 *   4) 调 scripts/run-backtests-parallel.cjs（FROZEN_MODE=auto / MAX_CONCURRENT=2 缺省；同 scope 首任务预热其余自动 frozen，已有完整缓存可显式 --frozen-mode all）并等待完成；
 *   5) 硬校验每窗 done 文件 RC=0 / ERROR=0 / WRITE_FAIL=0 / GATE_EXC=0（+ 汇总 PARALLEL_DONE）；
 *   6) 生成 control summary（按 baseline ids 缓存）+ treatment summary（analyze-windows.cjs）；
 *   7) 调 compare-ab.cjs 产出 ab JSON / integrity / cycle summary + md。
 *
 * 子命令模式：
 *   node ab-cycle.cjs --run-id <id> --label <tag> --baseline-json <file> [--commit <sha>] ...
 *   node ab-cycle.cjs --run-id <id> --label <tag> --finalize-only --experiments <mapping.json> \
 *        --baseline-json <file> [--control-summary <json>] ...
 *   node ab-cycle.cjs --dry-run ... （零 DB/零进程，只打印计划）
 *
 * 注意：本工具绝不删除任何实验行；失败/中断后保留实验行，可用 --finalize-only 对已跑完的 id 补汇总。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');

const DEFAULT_RECENT_KEYS = ['w0', 'wp'];
const STOP_ERR = (msg) => Object.assign(new Error(msg), { abCycleError: true });

function sanitizeLabel(s) {
  return String(s || '').trim().replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || 'run';
}

function hashShort(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 10);
}

function parseArgs(argv) {
  const out = {
    root: process.cwd(), windows: null, recentKeys: null, maxConcurrent: 2, frozenMode: 'auto',
    timeoutSec: 1800, packVersion: null, dryRun: false, finalizeOnly: false,
    experiments: null, controlSummary: null, refreshControl: false, commit: null, baselineJson: null,
    runId: null, label: null, outDir: null, namePrefix: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--finalize-only') out.finalizeOnly = true;
    else if (a === '--refresh-control') out.refreshControl = true;
    else if (a === '--root') out.root = path.resolve(argv[++i]);
    else if (a === '--run-id') out.runId = argv[++i];
    else if (a === '--label') out.label = argv[++i];
    else if (a === '--commit') out.commit = argv[++i];
    else if (a === '--baseline-json') out.baselineJson = argv[++i];
    else if (a === '--windows') out.windows = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--recent-keys') out.recentKeys = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--max-concurrent') out.maxConcurrent = Number(argv[++i]);
    else if (a === '--frozen-mode') out.frozenMode = argv[++i];
    else if (a === '--timeout-sec') out.timeoutSec = Number(argv[++i]);
    else if (a === '--pack-version') out.packVersion = argv[++i];
    else if (a === '--experiments') out.experiments = argv[++i];
    else if (a === '--control-summary') out.controlSummary = argv[++i];
    else if (a === '--out-dir') out.outDir = argv[++i];
    else if (a === '--name-prefix') out.namePrefix = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function usage() {
  return [
    '用法: node plugins/strategy-loop/scripts/ab-cycle.cjs --run-id <id> --label <tag> --baseline-json <file> [--commit <sha>]',
    '  [--windows w0,w1,w2,w3,w4,wp] [--recent-keys w0,wp] [--pack-version v184] [--max-concurrent 2] [--frozen-mode auto|all|off]',
    '  [--timeout-sec 1800] [--out-dir <run-dir>] [--dry-run] [--refresh-control]',
    '  node ... --finalize-only --experiments <mapping.json> --baseline-json <file> [--control-summary <json>]',
  ].join('\n');
}

function loadBaseline(baselineJson) {
  if (!baselineJson || !fs.existsSync(baselineJson)) throw STOP_ERR(`baseline JSON 不存在: ${baselineJson}`);
  const b = JSON.parse(fs.readFileSync(baselineJson, 'utf8'));
  const expIds = b.expIds || b.experimentIds || b.ids || null;
  const windows = b.windows || null;
  if (!expIds || typeof expIds !== 'object') throw STOP_ERR('baseline JSON 缺 expIds');
  if (!windows || typeof windows !== 'object') throw STOP_ERR('baseline JSON 缺 windows（key -> [start,end]）');
  return b;
}

function resolveWindowPlan(baseline, windowsArg) {
  const keys = windowsArg && windowsArg.length ? windowsArg : Object.keys(baseline.expIds);
  const plan = [];
  for (const key of keys) {
    const srcId = baseline.expIds[key];
    const win = baseline.windows[key];
    if (!srcId) throw STOP_ERR(`baseline 缺窗口实验 id: ${key}`);
    if (!Array.isArray(win) || win.length < 2) throw STOP_ERR(`baseline 缺窗口起止: ${key}`);
    plan.push({ key, srcId, start: win[0], end: win[1] });
  }
  return plan;
}

function readTreeVersions(root) {
  const fp = require(path.join(root, 'src/market-analysis/factor-pre-buy-check.js'));
  const pt = require(path.join(root, 'src/market-analysis/point-type-router.js'));
  const spt = require(path.join(root, 'src/market-analysis/sell-point-type-router.js'));
  return {
    fp: fp.FACTOR_PREBUY_VERSION, pt: pt.POINT_TYPE_VERSION, spt: spt.SELL_POINT_TYPE_VERSION,
    gateCount: Object.keys(fp.GATE_ARM_CODES).length, activationOnly: fp.ACTIVATION_ONLY_ARM_CODES.size,
  };
}

function gitHead(root) {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
}

function buildRunnerArgs({ commit, label, timeoutSec, pt, packVersion, ids }) {
  return ['scripts/run-backtests-parallel.cjs', commit, label, String(timeoutSec), pt, packVersion, ...ids];
}
function buildAnalyzeArgs({ ids, keys, outFile }) {
  return ['plugins/strategy-loop/scripts/analyze-windows.cjs', 'summary', '--ids', ids.join(','), '--keys', keys.join(','), '--out', outFile];
}
function buildCompareArgs({ controlSummary, treatmentSummary, integrity, recentKeys, outFile }) {
  return ['plugins/strategy-loop/scripts/compare-ab.cjs', '--control', controlSummary, '--treatment', treatmentSummary, '--integrity', integrity, '--recent-keys', recentKeys.join(','), '--out', outFile];
}
function buildCloneArgs({ srcId, name, desc }) {
  return ['scripts/clone-experiment.cjs', '--src', srcId, '--name', name, '--desc', desc];
}
function buildSetWindowArgs({ id, start, end, name, desc }) {
  return ['scripts/tmp-mm-set-window.cjs', id, start, end, name, desc];
}

function parseDoneFile(text) {
  const s = String(text || '');
  const pick = (re) => { const m = s.match(re); return m ? m[1] : null; };
  return {
    rc: Number(pick(/^RC=(\d+)/m)),
    error: Number(pick(/ERROR=(\d+)/m)),
    writeFail: Number(pick(/WRITE_FAIL=(\d+)/m)),
    gateExc: Number(pick(/GATE_EXC=(\d+)/m)),
    stats: (s.match(/^STATS=(.+)$/m) || [])[1] || null,
    pt: (s.match(/^PT=(.+)$/m) || [])[1] || null,
  };
}

function verifyDoneFiles({ root, label, ids }) {
  const missing = []; const bad = []; const parsed = {};
  for (const id of ids) {
    const p = path.join(root, 'logs', `run-parallel-${label}-${id}-done.txt`);
    if (!fs.existsSync(p)) { missing.push({ id, file: p }); continue; }
    const d = parseDoneFile(fs.readFileSync(p, 'utf8'));
    parsed[id] = d;
    if (d.rc !== 0 || d.error !== 0 || d.writeFail !== 0 || d.gateExc !== 0) bad.push({ id, ...d });
  }
  return { ok: missing.length === 0 && bad.length === 0, missing, bad, parsed };
}

function runNode(root, scriptArgs, opts = {}) {
  const res = spawnSync(process.execPath, scriptArgs, {
    cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: opts.env || process.env,
    timeout: opts.timeoutMs || 0,
  });
  return { status: res.status, signal: res.signal, stdout: res.stdout || '', stderr: res.stderr || '', error: res.error || null };
}

function parseNewId(stdout) {
  const m = String(stdout || '').match(/NEW_ID=([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

function parseRunningBacktests(psText, selfPid = process.pid) {
  const out = [];
  for (const line of String(psText || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(.+?)\s*$/);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pid === selfPid) continue;
    const cmd = m[2];
    const parts = cmd.trim().split(/\s+/);
    const exe = path.basename(parts[0] || '').replace(/^['"]|['"]$/g, '');
    if (!/^node(?:js)?(?:\d+)?(?:[-\w.]*)?$/i.test(exe)) continue;
    const hit = parts.slice(1).some((p) => {
      const t = p.replace(/^['"]|['"]$/g, '');
      return t === 'scripts/run-backtests-parallel.cjs' || t.endsWith('/scripts/run-backtests-parallel.cjs');
    });
    if (hit) out.push(`${pid} ${cmd.slice(0, 300)}`);
  }
  return out;
}

function readExistingRunningBacktest() {
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return parseRunningBacktests(out, process.pid);
  } catch (_) { return []; }
}

function acquireLock(root, label) {
  const dir = path.join(root, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `.ab-cycle-${sanitizeLabel(label)}.lock`);
  if (fs.existsSync(file)) {
    let old = null; try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
    if (old && old.pid) {
      try { process.kill(old.pid, 0); throw STOP_ERR(`已有同 label ab-cycle 在跑（pid=${old.pid}, file=${file}）`); } catch (e) {
        if (e && e.abCycleError) throw e;
      }
    }
  }
  const nowRunning = readExistingRunningBacktest();
  if (nowRunning.length) throw STOP_ERR(`检测到已有 backtest runner 在跑，拒绝重复启动：${nowRunning.slice(0, 3).join(' | ')}`);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, label, startedAt: new Date().toISOString() }));
  const release = () => { try { fs.unlinkSync(file); } catch (_) {} };
  return { file, release };
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
}

function summarizeAb(ab, trtSummary, ctlSummary) {
  const r = (ab && ab.recent) || {};
  const o = (ab && ab.overall) || {};
  return {
    recent: r && r.treatment ? { control: r.control, treatment: r.treatment, deltaRoiPt: r.deltaRoiPt, deltaWinRatePt: r.deltaWinRatePt, improvedWindows: r.improvedWindows, windowsTotal: r.windowsTotal } : null,
    overall: o && o.controlRoiPct != null ? o : null,
    windows: ab && ab.windows || null,
    top5Miss: ab && ab.top5Miss, bigWinnerMiss: ab && ab.bigWinnerMiss, graduationMiss: ab && ab.graduationMiss,
    volumeDropPct: ab && ab.overall && ab.overall.volumeDropPct,
  };
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(usage()); return; }
  if (!args.runId) throw STOP_ERR('缺少 --run-id');
  if (!args.label) throw STOP_ERR('缺少 --label');
  const root = args.root;
  const baseline = loadBaseline(args.baselineJson);
  const windowPlan = resolveWindowPlan(baseline, args.windows);
  const keys = windowPlan.map((w) => w.key);
  const recentKeys = args.recentKeys && args.recentKeys.length ? args.recentKeys : (baseline.recentKeys || DEFAULT_RECENT_KEYS);
  const label = sanitizeLabel(args.label);
  const outDir = path.resolve(args.outDir || path.join(root, 'strategy-loop-runs', args.runId));
  const abDir = path.join(outDir, 'ab');
  const outPrefix = path.join(abDir, label);
  const tree = readTreeVersions(root);
  const headFull = gitHead(root);
  const expectCommit = args.commit || headFull;
  if (!headFull.startsWith(expectCommit) && !expectCommit.startsWith(headFull)) throw STOP_ERR(`--commit=${expectCommit} 与 HEAD=${headFull} 不一致`);
  if (args.maxConcurrent > 3) throw STOP_ERR('--max-concurrent 上限 3');
  const prefix = args.namePrefix || `${args.runId}-${label}`;
  const packVersion = args.packVersion || 'v184';

  const baselineIdsFile = path.join(root, 'strategy-loop-runs', args.runId, 'evidence', 'baseline-ids.json');
  const baselinePath = args.baselineJson;
  const plan = {
    runId: args.runId, label, commit: headFull, outDir, tree,
    packVersion, recentKeys, windows: windowPlan.map((w) => w.key),
    runner: { maxConcurrent: args.maxConcurrent, frozenMode: args.frozenMode, timeoutSec: args.timeoutSec },
    baselineJson: baselinePath,
  };

  if (args.dryRun) {
    const expMap = args.finalizeOnly && args.experiments ? JSON.parse(fs.readFileSync(args.experiments, 'utf8')) : null;
    const ids = expMap && expMap.ids ? keys.map((k) => expMap.ids[k] || expMap[k]).filter(Boolean) : keys.map((k) => `<new-${k}>`);
    plan.mode = args.finalizeOnly ? 'finalize-only' : 'full';
    plan.cloneSteps = windowPlan.map((w) => ({
      key: w.key, srcId: w.srcId,
      clone: ['node', ...buildCloneArgs({ srcId: w.srcId, name: `${prefix}-${w.key}`, desc: `ab-cycle ${args.runId} ${label} ${w.key}` })],
      setWindow: ['node', ...buildSetWindowArgs({ id: `<new-id>`, start: w.start, end: w.end, name: `${prefix}-${w.key}`, desc: `ab-cycle ${args.runId} ${label} ${w.key}` })],
    }));
    plan.runnerCommand = ['node', ...buildRunnerArgs({ commit: headFull, label, timeoutSec: args.timeoutSec, pt: tree.pt, packVersion, ids: ids.map((x) => x || '') })];
    plan.outputs = { experiments: `${outPrefix}-experiments.json`, treatmentSummary: `${outPrefix}-trt.json`, controlSummary: `${outPrefix}-ctl.json`, ab: `${outPrefix}-ab.json`, integrity: `${outPrefix}-integrity.json`, summary: `${outPrefix}-summary.json`, md: `${outPrefix}-summary.md` };
    plan.runnerEnv = { EXPECT_FP: tree.fp, MAX_CONCURRENT: String(args.maxConcurrent), FROZEN_MODE: args.frozenMode };
    console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    return;
  }

  const timings = { totalStart: Date.now() };
  let lock = null;
  let expFile = null;
  try {
    fs.mkdirSync(abDir, { recursive: true });
    let ids = {};
    if (args.finalizeOnly) {
      if (!args.experiments) throw STOP_ERR('--finalize-only 需要 --experiments <mapping.json>');
      const raw = JSON.parse(fs.readFileSync(args.experiments, 'utf8'));
      const m = raw.ids || raw;
      for (const k of keys) {
        const id = m[k]; if (!id) throw STOP_ERR(`experiments 映射缺窗口 ${k}`); ids[k] = id;
      }
      expFile = `${outPrefix}-experiments.json`;
      writeJson(expFile, { runId: args.runId, label, commit: headFull, ids, baselineIds: Object.fromEntries(windowPlan.map((w) => [w.key, w.srcId])), finalized: true });
    } else {
      lock = acquireLock(root, label);
      timings.cloneStart = Date.now();
      expFile = `${outPrefix}-experiments.json`;
      for (const w of windowPlan) {
        const name = `${prefix}-${w.key}`;
        const desc = `ab-cycle ${args.runId} ${label} ${w.key}`;
        const c = runNode(root, buildCloneArgs({ srcId: w.srcId, name, desc }));
        if (c.status !== 0) throw STOP_ERR(`clone 失败 ${w.key}: ${(c.stderr || c.stdout || '').trim().split('\n').slice(-3).join(' | ')}`);
        const id = parseNewId(c.stdout);
        if (!id) throw STOP_ERR(`clone 未返回 NEW_ID ${w.key}: ${(c.stdout || '').trim().split('\n').slice(-3).join(' | ')}`);
        ids[w.key] = id;
        writeJson(expFile, { runId: args.runId, label, commit: headFull, ids, baselineIds: Object.fromEntries(windowPlan.map((x) => [x.key, x.srcId])), partial: true });
        const sw = runNode(root, buildSetWindowArgs({ id, start: w.start, end: w.end, name, desc }));
        if (sw.status !== 0 || !String(sw.stdout || '').includes('SET_WINDOW_OK')) {
          throw STOP_ERR(`set-window 失败 ${w.key} (id=${id}): ${(sw.stderr || sw.stdout || '').trim().split('\n').slice(-3).join(' | ')}`);
        }
      }
      writeJson(expFile, { runId: args.runId, label, commit: headFull, ids, baselineIds: Object.fromEntries(windowPlan.map((x) => [x.key, x.srcId])), partial: false });
      timings.cloneMs = Date.now() - timings.cloneStart;

      timings.runStart = Date.now();
      const runnerLog = path.join(root, 'logs', `ab-cycle-${label}-runner.out`);
      fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
      const fd = fs.openSync(runnerLog, 'w');
      const r = spawnSync(process.execPath, buildRunnerArgs({ commit: headFull, label, timeoutSec: args.timeoutSec, pt: tree.pt, packVersion, ids: keys.map((k) => ids[k]) }), {
        cwd: root, stdio: ['ignore', fd, fd], env: { ...process.env, EXPECT_FP: tree.fp, MAX_CONCURRENT: String(args.maxConcurrent), FROZEN_MODE: args.frozenMode },
        timeout: (args.timeoutSec + 600) * 1000,
      });
      fs.closeSync(fd);
      timings.runMs = Date.now() - timings.runStart;
      if (r.error) throw STOP_ERR(`runner spawn 失败: ${r.error.message}`);
      const sumFile = path.join(root, 'logs', `run-parallel-${label}-summary.txt`);
      const sumTxt = fs.existsSync(sumFile) ? fs.readFileSync(sumFile, 'utf8') : '';
      if (!/PARALLEL_DONE/.test(sumTxt)) throw STOP_ERR(`runner 未写 PARALLEL_DONE（status=${r.status}）；见 ${runnerLog} 与 ${sumFile}`);
    }

    timings.verifyStart = Date.now();
    const doneCheck = verifyDoneFiles({ root, label, ids: keys.map((k) => ids[k]) });
    const integrity = {
      errorCount: keys.reduce((s, k) => s + (doneCheck.parsed[ids[k]] ? (doneCheck.parsed[ids[k]].error || 0) : 1), 0),
      writeFailCount: keys.reduce((s, k) => s + (doneCheck.parsed[ids[k]] ? (doneCheck.parsed[ids[k]].writeFail || 0) : 1), 0),
      gateExceptionCount: keys.reduce((s, k) => s + (doneCheck.parsed[ids[k]] ? (doneCheck.parsed[ids[k]].gateExc || 0) : 1), 0),
      buySignalUnmatched: 0,
      doneCheckOk: doneCheck.ok,
      missingDone: doneCheck.missing,
      badDone: doneCheck.bad,
    };
    const integrityFile = `${outPrefix}-integrity.json`;
    writeJson(integrityFile, integrity);
    if (!doneCheck.ok) throw STOP_ERR(`done 文件校验失败：missing=${doneCheck.missing.length} bad=${doneCheck.bad.length}；integrity=${integrityFile}`);
    timings.verifyMs = Date.now() - timings.verifyStart;

    timings.analyzeStart = Date.now();
    const trtSummary = `${outPrefix}-trt.json`;
    const an = runNode(root, buildAnalyzeArgs({ ids: keys.map((k) => ids[k]), keys, outFile: trtSummary }));
    if (an.status !== 0 || !fs.existsSync(trtSummary)) throw STOP_ERR(`treatment summary 失败: ${(an.stderr || an.stdout || '').trim().split('\n').slice(-4).join(' | ')}`);
    let ctlSummary = args.controlSummary || null;
    if (!ctlSummary || !fs.existsSync(ctlSummary)) {
      const ctlKey = hashShort(JSON.stringify({ base: windowPlan.map((w) => [w.key, w.srcId]), keys }));
      ctlSummary = `${outPrefix}-ctl.json`;
      const cached = `${outPrefix}-ctl-${ctlKey}.json`;
      ctlSummary = cached;
      if (args.refreshControl || !fs.existsSync(cached)) {
        const ac = runNode(root, buildAnalyzeArgs({ ids: windowPlan.map((w) => w.srcId), keys, outFile: cached }));
        if (ac.status !== 0 || !fs.existsSync(cached)) throw STOP_ERR(`control summary 失败: ${(ac.stderr || ac.stdout || '').trim().split('\n').slice(-4).join(' | ')}`);
      }
    }
    timings.analyzeMs = Date.now() - timings.analyzeStart;

    timings.compareStart = Date.now();
    const abFile = `${outPrefix}-ab.json`;
    const cmp = runNode(root, buildCompareArgs({ controlSummary: ctlSummary, treatmentSummary: trtSummary, integrity: integrityFile, recentKeys, outFile: abFile }));
    if (cmp.status !== 0 || !fs.existsSync(abFile)) throw STOP_ERR(`compare-ab 失败: ${(cmp.stderr || cmp.stdout || '').trim().split('\n').slice(-4).join(' | ')}`);
    timings.compareMs = Date.now() - timings.compareStart;

    const ab = JSON.parse(fs.readFileSync(abFile, 'utf8'));
    const summary = {
      ok: true, runId: args.runId, label, commit: headFull, tree, packVersion, keys, recentKeys,
      experiments: ids,
      integrity,
      doneStats: Object.fromEntries(keys.map((k) => [k, doneCheck.parsed[ids[k]]])),
      overall: ab.overall, recent: ab.recent, windows: ab.windows, top5Miss: ab.top5Miss, bigWinnerMiss: ab.bigWinnerMiss, graduationMiss: ab.graduationMiss,
      outputs: { experiments: expFile, treatmentSummary: trtSummary, controlSummary: ctlSummary, ab: abFile, integrity: integrityFile },
      timingsMs: { clone: timings.cloneMs || 0, run: timings.runMs || 0, verify: timings.verifyMs, analyze: timings.analyzeMs, compare: timings.compareMs, total: Date.now() - timings.totalStart },
    };
    const sumFile = `${outPrefix}-summary.json`;
    writeJson(sumFile, summary);
    const md = [
      `# A/B ${label} (${args.runId})`, '',
      `- commit=${headFull}  tree=${tree.fp}/${tree.pt}/${tree.spt} pack=${packVersion}`,
      `- windows=${keys.join(',')}  recent=${recentKeys.join('+')}`,
      `- integrity: ERROR=${integrity.errorCount} WRITE_FAIL=${integrity.writeFailCount} GATE_EXC=${integrity.gateExceptionCount} files_ok=${doneCheck.ok}`,
      `- overall: ${ab.overall ? `${ab.overall.controlRoiPct}%→${ab.overall.treatmentRoiPct}% (ΔROI ${ab.overall.deltaRoiPt}pt, win ${ab.overall.controlWinRatePct}%→${ab.overall.treatmentWinRatePct}% Δ${ab.overall.deltaWinRatePt}pt, Δpnl ${ab.overall.deltaPnlBnb}B, volumeDrop ${ab.overall.volumeDropPct}%)` : '—'}`,
      `- recent(${recentKeys.join('+')}): ${ab.recent ? `${ab.recent.control.roiPct}%→${ab.recent.treatment.roiPct}% (ΔROI ${ab.recent.deltaRoiPt}pt, win ${ab.recent.control.winRatePct}%→${ab.recent.treatment.winRatePct}%, improved ${ab.recent.improvedWindows}/${ab.recent.windowsTotal})` : '—'}`,
      `- top5Miss=${summary.top5Miss} bigWinnerMiss=${summary.bigWinnerMiss} graduationMiss=${summary.graduationMiss}`,
      `- pnl: ${ab.control ? ab.control.pnlBnb : '—'}→${ab.treatment ? ab.treatment.pnlBnb : '—'}B (Δ${ab.overall ? ab.overall.deltaPnlBnb : '—'}B)，rounds ${ab.control ? ab.control.n : '—'}→${ab.treatment ? ab.treatment.n : '—'}`,

      `- timings: clone=${summary.timingsMs.clone}ms run=${summary.timingsMs.run}ms verify=${summary.timingsMs.verify}ms analyze=${summary.timingsMs.analyze}ms compare=${summary.timingsMs.compare}ms total=${summary.timingsMs.total}ms`,
      `- outputs: ${outPrefix}-{trt,ctl,ab,integrity,summary}.json`, '',
    ].join('\n');
    fs.writeFileSync(`${outPrefix}-summary.md`, md);
    console.log(JSON.stringify({ ok: true, label, commit: headFull, experiments: ids, outputs: summary.outputs, summary: sumFile, md: `${outPrefix}-summary.md`, recent: summary.recent, overall: summary.overall, timingsMs: summary.timingsMs }, null, 2));
  } finally {
    if (lock) lock.release();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`AB_CYCLE_ERROR ${e.abCycleError ? e.message : (e.stack || e.message)}`);
    process.exitCode = e.abCycleError ? 3 : 2;
  });
}

module.exports = {
  sanitizeLabel, hashShort, parseArgs, loadBaseline, resolveWindowPlan, readTreeVersions,
  buildRunnerArgs, buildAnalyzeArgs, buildCompareArgs, buildCloneArgs, buildSetWindowArgs,
  parseDoneFile, verifyDoneFiles, parseNewId, acquireLock, summarizeAb, parseRunningBacktests,
};
