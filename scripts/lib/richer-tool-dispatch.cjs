/**
 * Agent Team (strategy-loop) 工具入口 → Rust `richer-cli` 共享分发 helper（零 DB 零网络）。
 *
 * 覆盖两块：
 *   1. 回测跑批器（run-backtests-parallel.cjs / tmp-run-backtests-serial.sh）：
 *      `resolveEngine`（--engine=rust|js / ENGINE，默认 rust）、`resolveRicherCliBin`
 *      （RICHER_CLI_BIN → RICHER_BIN → WT/rust/target/release/richer-cli；缺失或源码更新
 *      时在 WT 内自动 `cargo build --release --offline --locked ...`，失败 fail-loud）、
 *      `buildTaskCommand` / `buildTaskEnv`。
 *   2. 只读/确定性分析工具入口 wrapper：
 *      `runToolDispatch` 解析 `--engine=rust|js` / `RICHER_TOOL_ENGINE`（默认 rust），
 *      支持的模式 spawn Rust CLI（继承 stdio 与退出码）；Rust 未覆盖的模式回落 JS
 *      （stderr 明示 reason；显式指定 rust 时 fail-loud exit 2）；显式 js 直接沿用
 *      原 JS 实现（`process.argv` 已剥离 --engine 开关）。
 *
 * 约定：
 *   - 所有提示走 stderr（工具 stdout 协议保持原样）；runner 传入 `note` 以便写入 summary。
 *   - 不静默回退：构建/二进制/参数错误一律非零退出。
 *   - `resolveRicherCliBin` 打印二进制路径 + sha256 + `git rev-parse HEAD` 供审计；
 *     WT 内默认/自建二进制额外做源码新鲜度检查（rust/ 下有文件比二进制新 → 重建）。
 *     `RICHER_CLI_BIN` 显式指向 WT 外时记录 withinWT=no（调用方自负 commit 一致性）。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');

const ENGINE_VALUES = ['rust', 'js'];
const DEFAULT_RICHER_CLI_REL = path.join('rust', 'target', 'release', 'richer-cli');
const BUILD_ARGS = [
  'build',
  '--release',
  '--offline',
  '--locked',
  '--manifest-path',
  'rust/Cargo.toml',
  '-p',
  'richer-cli',
  '--bin',
  'richer-cli',
];

function defaultLog(msg) {
  process.stderr.write(`${String(msg == null ? '' : msg)}\n`);
}

function normalizeEngineValue(raw) {
  if (raw === undefined || raw === null) return { empty: true };
  const s = String(raw).trim();
  if (!s) return { empty: true };
  const v = s.toLowerCase();
  if (v === 'rust' || v === 'js') return { value: v };
  return { invalid: String(raw) };
}

/** 从 argv 剥离 `--engine=<v>` / `--engine <v>`（后者不吞掉以 -- 开头的值）。 */
function extractEngineFlag(argv) {
  const cleanArgv = [];
  let value = null;
  let error = null;
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--engine') {
      const v = argv[i + 1];
      if (v === undefined || v === '' || v.startsWith('--')) {
        error = '--engine 缺少值（rust|js）';
        break;
      }
      const n = normalizeEngineValue(v);
      if (n.invalid !== undefined) {
        error = `--engine 仅支持 rust|js（当前 ${v}）`;
        break;
      }
      value = n.value;
      i += 2;
      continue;
    }
    if (a.startsWith('--engine=')) {
      const raw = a.slice('--engine='.length);
      const n = normalizeEngineValue(raw);
      if (n.empty) {
        error = '--engine 缺少值（rust|js）';
        break;
      }
      if (n.invalid !== undefined) {
        error = `--engine 仅支持 rust|js（当前 ${raw}）`;
        break;
      }
      value = n.value;
      i += 1;
      continue;
    }
    cleanArgv.push(a);
    i += 1;
  }
  return { ok: !error, error: error || null, value, cleanArgv };
}

/**
 * 解析引擎选择：CLI `--engine=...` > env（缺省 ENGINE；工具用 RICHER_TOOL_ENGINE）> 默认。
 * 非法 env / flag 值一律 fail-fast（不静默回退）。
 */
function resolveEngine({ argv, env = process.env, envKey = 'ENGINE', defaultEngine = 'rust' } = {}) {
  const flag = extractEngineFlag(argv || []);
  if (!flag.ok) return { ok: false, error: flag.error };
  const envRaw = env ? env[envKey] : undefined;
  const envNorm = normalizeEngineValue(envRaw);
  if (envNorm.invalid !== undefined) {
    return { ok: false, error: `${envKey} 仅支持 rust|js（当前 ${envRaw}）` };
  }
  let engine = defaultEngine;
  let source = 'default';
  if (envNorm.value) {
    engine = envNorm.value;
    source = 'env';
  }
  if (flag.value) {
    engine = flag.value;
    source = 'flag';
  }
  if (!ENGINE_VALUES.includes(engine)) {
    return { ok: false, error: `${envKey}/--engine 仅支持 rust|js（当前 ${engine}）` };
  }
  const explicit = Boolean(flag.value || envNorm.value);
  return { ok: true, engine, source, explicit, cleanArgv: flag.cleanArgv };
}

function sha256File(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

function gitHead(wt) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (_) {
    return null;
  }
}

function isExecutable(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function isWithin(parent, child) {
  let p = path.resolve(parent);
  let c = path.resolve(child);
  try { p = fs.realpathSync(p); } catch (_) { /* keep resolved */ }
  try { c = fs.realpathSync(c); } catch (_) { /* keep resolved */ }
  const rel = path.relative(p, c);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** rust/ 源码（排除 target）最新 mtime；无 rust 目录返回 null。 */
function newestRustSourceMtime(wt) {
  const root = path.join(wt, 'rust');
  if (!fs.existsSync(root)) return null;
  let newest = null;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'target' || ent.name === 'node_modules') continue;
        stack.push(p);
      } else if (ent.isFile()) {
        let st;
        try { st = fs.statSync(p); } catch (_) { continue; }
        if (!newest || st.mtimeMs > newest.mtimeMs) newest = { mtimeMs: st.mtimeMs, file: p };
      }
    }
  }
  return newest;
}

/**
 * 二进制源码新鲜度：binary mtime >= rust/ 下最新源码 mtime。
 * 返回 { fresh, binaryMtimeMs, sourceMtimeMs, sourceFile }。
 */
function binaryFreshness(wt, binPath) {
  let binMtimeMs = null;
  try { binMtimeMs = fs.statSync(binPath).mtimeMs; } catch (_) { return { fresh: false, reason: 'binary-missing' }; }
  const newest = newestRustSourceMtime(wt);
  if (!newest) return { fresh: true, binaryMtimeMs: binMtimeMs, sourceMtimeMs: null, sourceFile: null };
  if (newest.mtimeMs > binMtimeMs) {
    return {
      fresh: false,
      reason: 'source-newer',
      binaryMtimeMs: binMtimeMs,
      sourceMtimeMs: newest.mtimeMs,
      sourceFile: newest.file,
    };
  }
  return {
    fresh: true,
    binaryMtimeMs: binMtimeMs,
    sourceMtimeMs: newest.mtimeMs,
    sourceFile: newest.file,
  };
}

function findCargo(env, wt) {
  const explicit = String(env.CARGO || '').trim();
  if (explicit) {
    const p = path.isAbsolute(explicit) ? explicit : path.resolve(wt, explicit);
    if (isExecutable(p)) return { path: p };
    return { error: `CARGO 指向不可执行文件: ${p}` };
  }
  const candidates = [path.join(os.homedir(), '.cargo', 'bin', 'cargo')];
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, 'cargo'));
  }
  for (const c of candidates) {
    if (isExecutable(c)) return { path: c };
  }
  return { error: '找不到 cargo（可设 CARGO 环境变量 / 把 ~/.cargo/bin 加入 PATH / 预构建并设 RICHER_CLI_BIN）' };
}

/** 在 WT 内构建 richer-cli（离线 --locked）。失败返回 {ok:false,error}。 */
function buildRicherCli({ wt, env = process.env, note = defaultLog, output, spawnSyncImpl = spawnSync } = {}) {
  const cargo = findCargo(env, wt);
  if (cargo.error) return { ok: false, error: cargo.error };
  const buildEnv = { ...env };
  const extraPath = [path.dirname(cargo.path), path.join(os.homedir(), '.cargo', 'bin')];
  const curPath = String(buildEnv.PATH || '');
  const parts = curPath ? curPath.split(path.delimiter) : [];
  for (const p of extraPath) {
    if (!parts.includes(p)) parts.push(p);
  }
  buildEnv.PATH = parts.filter(Boolean).join(path.delimiter);
  note(`[richer-tool] 自动构建 richer-cli: ${cargo.path} ${BUILD_ARGS.join(' ')}（cwd=${wt}）`);
  const res = spawnSyncImpl(cargo.path, BUILD_ARGS, {
    cwd: wt,
    env: buildEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const emit = output || ((s) => { if (s) process.stderr.write(s); });
  if (res.stdout) emit(String(res.stdout));
  if (res.stderr) emit(String(res.stderr));
  if (res.error) {
    return { ok: false, error: `cargo build 启动失败: ${res.error.message || res.error}` };
  }
  if (res.status !== 0) {
    return { ok: false, error: `cargo build 失败（exit ${res.status === null ? `signal:${res.signal || '?'}` : res.status}）` };
  }
  return { ok: true, cargo: cargo.path };
}

function targetDirFor(wt, env) {
  const raw = String(env.CARGO_TARGET_DIR || '').trim();
  if (raw) return path.isAbsolute(raw) ? raw : path.resolve(wt, raw);
  return path.join(wt, 'rust', 'target');
}

/**
 * 解析可用 Rust 二进制。
 * 优先级：RICHER_CLI_BIN > RICHER_BIN > WT/rust/target/release/richer-cli。
 * 默认路径缺失/源码更新 → 自动构建一次（除非 buildIfMissing=false）。
 * 返回 { ok, path, sha256, head, source, built, fresh, withinWT, freshness } | { ok:false, error }。
 */
function resolveRicherCliBin({
  wt = process.cwd(),
  env = process.env,
  note = defaultLog,
  output,
  buildIfMissing = true,
  spawnSyncImpl = spawnSync,
} = {}) {
  const root = path.resolve(wt);
  const headBefore = gitHead(root);
  const explicitRaw = String(env.RICHER_CLI_BIN || env.RICHER_BIN || '').trim();
  if (explicitRaw) {
    const binPath = path.isAbsolute(explicitRaw) ? explicitRaw : path.resolve(root, explicitRaw);
    if (!isExecutable(binPath)) {
      return { ok: false, error: `RICHER_CLI_BIN 不存在或不可执行: ${binPath}` };
    }
    const real = fs.realpathSync(binPath);
    const withinWT = isWithin(root, real);
    const sha = sha256File(real);
    let fresh = null;
    let freshness = null;
    if (withinWT) {
      freshness = binaryFreshness(root, real);
      fresh = freshness.fresh;
    }
    note(
      `[richer-tool] 使用 richer-cli: path=${binPath} source=${env.RICHER_CLI_BIN ? 'RICHER_CLI_BIN' : 'RICHER_BIN'} `
      + `sha256=${sha} HEAD=${headBefore || '?'} withinWT=${withinWT ? 'yes' : 'no'} `
      + `fresh=${fresh === null ? 'n/a' : (fresh ? 'yes' : 'no')} assert=${withinWT ? 'WT' : 'EXTERNAL'}`
    );
    if (withinWT && fresh === false) {
      note(`[richer-tool] ⚠ 显式 RICHER_CLI_BIN 比 rust/ 源码旧（${freshness.sourceFile || 'source'}），未自动重建；请自行重编或改用默认路径`);
    } else if (!withinWT) {
      note('[richer-tool] ⚠ RICHER_CLI_BIN 位于工作树外，无法由路径/源码新鲜度断言 commit 一致性（调用方显式指定，记录 HEAD+sha256）');
    }
    return {
      ok: true,
      path: binPath,
      sha256: sha,
      head: headBefore,
      source: env.RICHER_CLI_BIN ? 'RICHER_CLI_BIN' : 'RICHER_BIN',
      built: false,
      fresh,
      withinWT,
      asserted: withinWT,
      freshness,
    };
  }

  const targetDir = targetDirFor(root, env);
  const binPath = path.join(targetDir, 'release', 'richer-cli');
  if (isExecutable(binPath)) {
    const freshness = binaryFreshness(root, binPath);
    if (freshness.fresh) {
      const sha = sha256File(binPath);
      note(
        `[richer-tool] 使用 richer-cli: path=${binPath} source=default sha256=${sha} `
        + `HEAD=${headBefore || '?'} withinWT=${isWithin(root, binPath) ? 'yes' : 'no'} fresh=yes assert=WT`
      );
      return {
        ok: true,
        path: binPath,
        sha256: sha,
        head: headBefore,
        source: 'default',
        built: false,
        fresh: true,
        withinWT: isWithin(root, binPath),
        asserted: true,
        freshness,
      };
    }
    if (!buildIfMissing) {
      return { ok: false, error: `richer-cli 已过期（${freshness.sourceFile || 'source'} 新于二进制）: ${binPath}` };
    }
    note(`[richer-tool] richer-cli 已过期（${freshness.sourceFile || 'source'} 比二进制新），重建`);
  } else if (!buildIfMissing) {
    return { ok: false, error: `richer-cli 不存在: ${binPath}（先 cargo build --release --offline --locked --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli 或设 RICHER_CLI_BIN）` };
  }

  const build = buildRicherCli({ wt: root, env, note, output, spawnSyncImpl });
  if (!build.ok) return { ok: false, error: build.error };
  const headAfter = gitHead(root);
  if (headBefore && headAfter && headBefore !== headAfter) {
    return { ok: false, error: `构建期间 HEAD 变化（${headBefore} → ${headAfter}），二进制来源不可断言` };
  }
  if (!isExecutable(binPath)) {
    return { ok: false, error: `cargo build 完成但未找到可执行二进制: ${binPath}` };
  }
  const freshness = binaryFreshness(root, binPath);
  if (!freshness.fresh) {
    return {
      ok: false,
      error: `cargo build 后二进制仍比源码旧（${freshness.sourceFile || 'source'}）: ${binPath}`,
    };
  }
  const sha = sha256File(binPath);
  const head = headAfter || headBefore;
  const withinWT = isWithin(root, binPath);
  note(
    `[richer-tool] 二进制审计: path=${binPath} source=build sha256=${sha} `
    + `HEAD=${head || '?'} withinWT=${withinWT ? 'yes' : 'no'} fresh=yes assert=WT-COMMIT`
  );
  return {
    ok: true,
    path: binPath,
    sha256: sha,
    head,
    source: 'build',
    built: true,
    fresh: true,
    withinWT,
    asserted: true,
    freshness,
  };
}

/** 回测单任务命令（JS 原命令 / Rust backtest -e <id> --force；argv 含 id 满足实例锁互操作）。 */
function buildTaskCommand({ engine, nodePath, rustBin, taskId }) {
  if (engine === 'js') {
    return {
      program: nodePath,
      args: ['main.js', 'start-experiment', '-e', taskId, '--force'],
    };
  }
  if (engine === 'rust') {
    if (!rustBin) throw new Error('engine=rust 缺少 rustBin');
    return {
      program: rustBin,
      args: ['backtest', '-e', taskId, '--force'],
    };
  }
  throw new Error(`不支持的 ENGINE: ${engine}`);
}

/** 任务 env：继承 + frozen 规则（与旧 runner 逐位一致）+ ENGINE 审计键。 */
function buildTaskEnv(baseEnv, { frozen, engine }) {
  const env = { ...baseEnv };
  if (frozen) env.BACKTEST_TICK_CACHE_FROZEN = '1';
  else delete env.BACKTEST_TICK_CACHE_FROZEN;
  env.ENGINE = engine;
  return env;
}

/**
 * 工具分发纯规划（可单测，不碰二进制/进程）。
 * rustArgs: (cleanArgv) => string[] | null（null = 该模式 Rust 未覆盖）
 * unsupportedReason: string | (cleanArgv) => string
 */
function planToolDispatch({
  name,
  argv,
  env = process.env,
  envKey = 'RICHER_TOOL_ENGINE',
  defaultEngine = 'rust',
  rustArgs,
  unsupportedReason,
} = {}) {
  const res = resolveEngine({ argv: argv || [], env, envKey, defaultEngine });
  if (!res.ok) {
    return {
      ok: false,
      handled: true,
      exitCode: 2,
      stderr: `[richer-tool] ${name}: ${res.error}\n`,
    };
  }
  const { cleanArgv, explicit, engine, source } = res;
  if (engine === 'js') {
    return { ok: true, handled: false, mode: 'js', engine, source, explicit, cleanArgv, fallback: false };
  }
  const rust = typeof rustArgs === 'function' ? rustArgs(cleanArgv) : rustArgs;
  if (!rust) {
    const reasonRaw = typeof unsupportedReason === 'function' ? unsupportedReason(cleanArgv) : unsupportedReason;
    const reason = reasonRaw || '该模式 Rust CLI 未覆盖';
    if (explicit) {
      return {
        ok: false,
        handled: true,
        exitCode: 2,
        stderr: `[richer-tool] ${name}: ${reason}；已显式指定 Rust，拒绝静默切换（请用 --engine=js 或 ${envKey}=js）\n`,
      };
    }
    return {
      ok: true,
      handled: false,
      mode: 'js',
      engine: 'js',
      source: 'fallback',
      explicit: false,
      cleanArgv,
      fallback: true,
      reason,
    };
  }
  return { ok: true, handled: true, mode: 'rust', engine, source, explicit, cleanArgv, rustArgs: rust, fallback: false };
}

/**
 * 实际分发：Rust → resolve bin → spawnSync(std inherit)；JS → 剥离 argv 后返回 handled=false。
 * 返回 { handled, exitCode?, engine?, cleanArgv? }。
 */
function runToolDispatch({
  name,
  wt,
  argv,
  env = process.env,
  envKey = 'RICHER_TOOL_ENGINE',
  defaultEngine = 'rust',
  rustArgs,
  unsupportedReason,
  spawnSyncImpl = spawnSync,
  log = defaultLog,
} = {}) {
  const plan = planToolDispatch({ name, argv, env, envKey, defaultEngine, rustArgs, unsupportedReason });
  if (!plan.ok) {
    log(plan.stderr.replace(/\n$/, ''));
    return { handled: true, exitCode: plan.exitCode };
  }
  if (plan.mode === 'js') {
    if (plan.fallback) {
      log(`[richer-tool] ${name}: ${plan.reason}；回落 JS（设置 ${envKey}=js 可静默）`);
    }
    process.argv.splice(2, Math.max(0, process.argv.length - 2), ...plan.cleanArgv);
    return { handled: false, engine: plan.engine, cleanArgv: plan.cleanArgv };
  }
  const root = path.resolve(wt || process.env.RJ_ROOT || process.cwd());
  const bin = resolveRicherCliBin({ wt: root, env, note: log, spawnSyncImpl });
  if (!bin.ok) {
    log(`[richer-tool] ${name}: Rust 引擎二进制不可用: ${bin.error}`);
    return { handled: true, exitCode: 1 };
  }
  const childEnv = { ...env, RJ_ROOT: root };
  const res = spawnSyncImpl(bin.path, plan.rustArgs, {
    cwd: root,
    env: childEnv,
    stdio: 'inherit',
  });
  if (res.error) {
    log(`[richer-tool] ${name}: richer-cli 启动失败: ${res.error.message || res.error}`);
    return { handled: true, exitCode: 1 };
  }
  if (res.status === null) {
    log(`[richer-tool] ${name}: richer-cli 被信号终止 ${res.signal || '?'}`);
    return { handled: true, exitCode: 1 };
  }
  return { handled: true, exitCode: res.status };
}

module.exports = {
  ENGINE_VALUES,
  DEFAULT_RICHER_CLI_REL,
  BUILD_ARGS,
  extractEngineFlag,
  resolveEngine,
  sha256File,
  gitHead,
  binaryFreshness,
  findCargo,
  buildRicherCli,
  resolveRicherCliBin,
  buildTaskCommand,
  buildTaskEnv,
  planToolDispatch,
  runToolDispatch,
};

// CLI（供 tmp-run-backtests-serial.sh 解析/构建二进制；stdout 仅输出 JSON）。
if (require.main === module) {
  const argv = process.argv.slice(2);
  let wt = process.cwd();
  let i = 0;
  while (i < argv.length) {
    if (argv[i] === '--wt') {
      wt = path.resolve(argv[i + 1] || wt);
      i += 2;
      continue;
    }
    if (argv[i] === '--resolve-bin') {
      i += 1;
      continue;
    }
    if (argv[i] === '--help' || argv[i] === '-h') {
      process.stderr.write('用法: node scripts/lib/richer-tool-dispatch.cjs --resolve-bin [--wt <dir>]\n');
      process.exit(0);
    }
    process.stderr.write(`未知参数: ${argv[i]}\n`);
    process.exit(2);
  }
  const res = resolveRicherCliBin({ wt, env: process.env, note: defaultLog });
  if (!res.ok) {
    process.stderr.write(`[richer-tool] ${res.error}\n`);
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({
    path: res.path,
    sha256: res.sha256,
    head: res.head,
    source: res.source,
    built: res.built,
    fresh: res.fresh,
    withinWT: res.withinWT,
    asserted: res.asserted,
  }) + '\n');
}
