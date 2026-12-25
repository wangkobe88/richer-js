/**
 * Agent Team（strategy-loop）工具入口 → Rust 默认切换单测（2026-12-25）。
 * 零 DB 零网络：helper 纯函数 + 临时 fake 二进制/假 cargo 子进程 + 日志 fixture + 源码锁。
 *
 * 覆盖：
 *   A. 引擎解析：默认 rust / --engine=rust|js / env ENGINE / RICHER_TOOL_ENGINE / 非法 fail-fast
 *   B. 工具映射：各入口 rustArgs / 未覆盖模式回落 JS / 显式 rust 未覆盖 fail-loud
 *   C. 二进制解析：RICHER_CLI_BIN 优先、缺失/过期自动离线构建、假 cargo 参数、构建失败 fail-loud
 *   D. spawn 命令/env：Rust `backtest -e id --force` / JS 原命令；frozen env；ENGINE 审计
 *   E. 日志解析：JS/Rust 格式 fixture（策略包解析/pointType 模块启用/回滚完成/收益统计/完整性三条）
 *   F. 真实 wrapper 子进程 + fake richer-cli（argv/退出码/RJ_ROOT/cwd，零 DB 零网络）
 *   G. runner/serial 参数与源码锁（--help/--engine 非法/默认 rust/ENGINE= 审计/二进制解析）
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const dispatch = require('../scripts/lib/richer-tool-dispatch.cjs');
const { parseBacktestLog } = require('../scripts/lib/backtest-task-result.cjs');

const REPO = path.resolve(__dirname, '..');
let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
  console.log(`  ✓ ${label}`);
}
function eq(a, b, label) {
  assert.deepStrictEqual(a, b, label);
  passed++;
  console.log(`  ✓ ${label}`);
}
function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rm-agent-team-rust-'));
}
function chmodX(p) {
  fs.chmodSync(p, 0o755);
}
function writeFakeBin(dir, name = 'fake-cli') {
  const p = path.join(dir, name);
  fs.writeFileSync(p, `#!/usr/bin/env node
console.log(JSON.stringify({argv: process.argv.slice(2), cwd: process.cwd(), rj: process.env.RJ_ROOT || null, engine: process.env.ENGINE || null}));
process.exit(Number(process.env.FAKE_EXIT || 0));
`);
  chmodX(p);
  return p;
}

console.log('A. 引擎解析');
{
  const r1 = dispatch.resolveEngine({ argv: ['a'], env: {} });
  ok(r1.ok && r1.engine === 'rust' && r1.source === 'default' && r1.explicit === false, 'A1 缺省 engine=rust');
  const r2 = dispatch.resolveEngine({ argv: ['--engine=js', 'a'], env: {} });
  ok(r2.ok && r2.engine === 'js' && r2.explicit === true, 'A2 --engine=js');
  eq(r2.cleanArgv, ['a'], 'A3 --engine=js 从 argv 剥离');
  const r3 = dispatch.resolveEngine({ argv: ['a', '--engine', 'js'], env: {} });
  ok(r3.ok && r3.engine === 'js' && r3.source === 'flag', 'A4 --engine js 两段形式');
  eq(r3.cleanArgv, ['a'], 'A5 两段形式剥离干净');
  const r4 = dispatch.resolveEngine({ argv: ['a'], env: { ENGINE: 'js' } });
  ok(r4.ok && r4.engine === 'js' && r4.source === 'env' && r4.explicit === true, 'A6 env ENGINE=js（runner）');
  const r5 = dispatch.resolveEngine({ argv: ['a'], env: { RICHER_TOOL_ENGINE: 'js' }, envKey: 'RICHER_TOOL_ENGINE' });
  ok(r5.ok && r5.engine === 'js' && r5.source === 'env', 'A7 env RICHER_TOOL_ENGINE=js（工具）');
  const r6 = dispatch.resolveEngine({ argv: ['--engine=rust'], env: { ENGINE: 'js' } });
  ok(r6.ok && r6.engine === 'rust' && r6.source === 'flag', 'A8 CLI flag 优先于 env');
  const r7 = dispatch.resolveEngine({ argv: ['--engine=bad'], env: {} });
  ok(!r7.ok && /仅支持 rust\|js/.test(r7.error), 'A9 非法 --engine fail-fast');
  const r8 = dispatch.resolveEngine({ argv: [], env: { ENGINE: 'python' } });
  ok(!r8.ok && /ENGINE 仅支持 rust\|js/.test(r8.error), 'A10 非法 env fail-fast');
  const r9 = dispatch.resolveEngine({ argv: ['--engine=js'], env: { ENGINE: 'bad' } });
  ok(!r9.ok && /ENGINE 仅支持/.test(r9.error), 'A11 env 非法不因 flag 静默放过');
  const r10 = dispatch.resolveEngine({ argv: ['--engine'], env: {} });
  ok(!r10.ok && /缺少值/.test(r10.error), 'A12 --engine 缺值 fail-fast');
}

console.log('B. 工具 rustArgs 映射 / 未覆盖模式');
{
  const plan = (opts) => dispatch.planToolDispatch({ name: 't', argv: opts.argv || [], env: opts.env || {}, rustArgs: opts.rustArgs, unsupportedReason: opts.reason });
  const p1 = plan({ argv: ['--exp', 'e1', '--deep'], rustArgs: (a) => ['golden-dog-miss', ...a] });
  ok(p1.ok && p1.mode === 'rust' && p1.rustArgs[0] === 'golden-dog-miss', 'B1 golden-dog-miss 默认 Rust');
  const p2 = plan({ argv: ['--list'], rustArgs: (a) => (a.includes('--dry') ? ['cheat-regression', ...a] : null), reason: 'Jev' });
  ok(p2.ok && p2.mode === 'js' && p2.fallback === true, 'B2 未覆盖模式默认回落 JS（带 reason）');
  const p3 = plan({ argv: ['--engine=rust', '--list'], env: { RICHER_TOOL_ENGINE: 'rust' }, rustArgs: () => null, reason: 'Jev' });
  ok(!p3.ok && p3.exitCode === 2 && /显式指定 Rust/.test(p3.stderr), 'B3 显式 rust 未覆盖 fail-loud exit2');
  const p4 = plan({ argv: ['--dry'], rustArgs: (a) => ['cheat-regression', ...a] });
  ok(p4.ok && p4.mode === 'rust', 'B4 --dry 走 Rust');
  const p5 = plan({ argv: ['--engine=js', '--exp', 'x'], rustArgs: (a) => ['golden-dog-miss', ...a] });
  ok(p5.ok && p5.mode === 'js' && p5.cleanArgv.join(',') === '--exp,x', 'B5 显式 js 回退且剥离开关');
  // 各 wrapper 真实谓词形状（与脚本内一致）
  const cheatArgs = (args) => {
    const has = (k) => args.includes(k);
    const val = (k) => { const i = args.indexOf(k); if (i < 0) return undefined; return args[i + 1] === undefined ? '' : args[i + 1]; };
    if (has('--list')) return ['cheat-regression', ...args];
    if (has('--add')) return null;
    if (has('--experiment') && val('--experiment')) return has('--dry') ? ['cheat-regression', ...args] : null;
    if (has('--update-expect')) return null;
    if (has('--dry')) return ['cheat-regression', ...args];
    return null;
  };
  ok(plan({ argv: ['--list'], rustArgs: cheatArgs }).mode === 'rust', 'B6 cheat --list → Rust');
  ok(plan({ argv: ['--dry', '--only', 'CD1'], rustArgs: cheatArgs }).mode === 'rust', 'B7 cheat --dry → Rust');
  ok(plan({ argv: ['--only', 'CD1'], rustArgs: cheatArgs }).mode === 'js', 'B8 cheat 裸 run（Jev）→ JS');
  ok(plan({ argv: ['--add', '0xabc', '--case', 'CD9', '--note', 'x'], rustArgs: cheatArgs }).mode === 'js', 'B9 cheat --add → JS');
  ok(plan({ argv: ['--update-expect', 'CD1', '--because', 'x'], rustArgs: cheatArgs }).mode === 'js', 'B10 cheat --update-expect（写 fixtures）→ JS');
  ok(plan({ argv: ['--experiment', 'e1', '--dry'], rustArgs: cheatArgs }).mode === 'rust', 'B11 cheat --experiment --dry → Rust');
  ok(plan({ argv: ['--experiment', 'e1'], rustArgs: cheatArgs }).mode === 'js', 'B12 cheat --experiment 非 dry → JS');
  const gmgnCommit = (args) => {
    const i = args.indexOf('--commit');
    if (i < 0) return false;
    const v = args[i + 1];
    return v === undefined || v.startsWith('--') ? true : v === 'true';
  };
  ok(plan({ argv: ['--days', '14'], rustArgs: (a) => (gmgnCommit(a) ? null : ['build-gmgn-wallet-profiles', ...a]) }).mode === 'rust', 'B13 build-gmgn dry → Rust');
  ok(plan({ argv: ['--days', '14', '--commit'], rustArgs: (a) => (gmgnCommit(a) ? null : ['build-gmgn-wallet-profiles', ...a]) }).mode === 'js', 'B14 build-gmgn --commit → JS');
  const fetchMiss = (args) => {
    const i = args.indexOf('--fetch-miss');
    if (i < 0) return false;
    const v = args[i + 1];
    return v === undefined || v.startsWith('--');
  };
  ok(plan({ argv: ['--token', 'x'], rustArgs: (a) => (fetchMiss(a) ? null : ['gmgn-token-forensics', ...a]) }).mode === 'rust', 'B15 forensics DB-only → Rust');
  ok(plan({ argv: ['--token', 'x', '--fetch-miss'], rustArgs: (a) => (fetchMiss(a) ? null : ['gmgn-token-forensics', ...a]) }).mode === 'js', 'B16 forensics --fetch-miss → JS');
  ok(plan({ argv: ['--set', 's', '--dry'], rustArgs: (a) => (a.includes('--dry') ? ['buy-point', 'run', ...a] : null) }).mode === 'rust', 'B17 buy-point run --dry → Rust');
  ok(plan({ argv: ['--set', 's'], rustArgs: (a) => (a.includes('--dry') ? ['buy-point', 'run', ...a] : null) }).mode === 'js', 'B18 buy-point run 非 dry → JS');
  for (const [tool, argv, first] of [
    ['scan-unknown', [], 'scan-unknown-factors'],
    ['build-token', ['--days', '1'], 'build-token-profiles'],
    ['build-wallet', ['--threshold', '3'], 'build-wallet-profiles'],
    ['noconv', ['exp1'], 'noconv-tokens'],
    ['build-set', ['--name', 's'], 'buy-point'],
    ['build-set-signals', ['--set', 's'], 'buy-point'],
    ['exp-types', ['exp1', 'normal'], 'exp-types'],
  ]) {
    const p = plan({ argv, rustArgs: (a) => (first === 'buy-point' ? ['buy-point', tool === 'build-set' ? 'build-set' : 'build-set-signals', ...a] : [first, ...a]) });
    ok(p.ok && p.mode === 'rust' && p.rustArgs[0] === first, `B19 ${tool} → ${first}`);
  }
}

console.log('C. 二进制解析 / 自动构建 / fail-loud');
{
  const d = tmpdir();
  try {
    // 显式 RICHER_CLI_BIN
    const fake = writeFakeBin(d);
    const sha = dispatch.sha256File(fake);
    const r1 = dispatch.resolveRicherCliBin({ wt: d, env: { RICHER_CLI_BIN: fake, PATH: process.env.PATH }, note: () => {} });
    ok(r1.ok && r1.source === 'RICHER_CLI_BIN' && r1.sha256 === sha && r1.built === false, 'C1 RICHER_CLI_BIN 优先 + sha256');
    const r2 = dispatch.resolveRicherCliBin({ wt: d, env: { RICHER_CLI_BIN: path.join(d, 'nope'), PATH: process.env.PATH }, note: () => {} });
    ok(!r2.ok && /不存在或不可执行/.test(r2.error), 'C2 RICHER_CLI_BIN 缺失 fail-loud');
    const r3 = dispatch.resolveRicherCliBin({ wt: d, env: { RICHER_BIN: fake, PATH: process.env.PATH }, note: () => {} });
    ok(r3.ok && r3.source === 'RICHER_BIN', 'C3 RICHER_BIN 兼容别名');

    // 默认路径缺失 + 假 cargo 自动构建
    fs.mkdirSync(path.join(d, 'rust'), { recursive: true });
    fs.writeFileSync(path.join(d, 'rust', 'Cargo.toml'), '[workspace]\n');
    const argsFile = path.join(d, 'cargo-args.txt');
    const fakeCargo = path.join(d, 'fake-cargo');
    fs.writeFileSync(fakeCargo, `#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_CARGO_ARGS"
target="\${CARGO_TARGET_DIR:-$PWD/rust/target}"
mkdir -p "$target/release"
printf '#!/bin/sh\\nexit 0\\n' > "$target/release/richer-cli"
chmod +x "$target/release/richer-cli"
exit \${FAKE_CARGO_EXIT:-0}
`);
    chmodX(fakeCargo);
    const envBuild = { PATH: process.env.PATH, CARGO: fakeCargo, FAKE_CARGO_ARGS: argsFile };
    const notes = [];
    const r4 = dispatch.resolveRicherCliBin({ wt: d, env: envBuild, note: (m) => notes.push(m) });
    const expectBin = path.join(d, 'rust', 'target', 'release', 'richer-cli');
    ok(r4.ok && r4.built === true && r4.source === 'build' && r4.path === expectBin && fs.existsSync(expectBin), 'C4 缺二进制自动构建（默认 target）');
    const cargoArgs = fs.readFileSync(argsFile, 'utf8').trim().split('\n');
    eq(cargoArgs, dispatch.BUILD_ARGS, 'C5 cargo build 参数与契约逐项一致（--release --offline --locked …）');
    ok(notes.some((m) => m.includes('自动构建 richer-cli')), 'C6 构建期间打印提示');
    ok(notes.some((m) => m.includes(`sha256=${r4.sha256}`) && m.includes('HEAD=')), 'C7 打印 sha256 + HEAD 审计');

    // 源码更新 → 过期重建（把二进制 mtime 调到过去，源码保持当前）
    const src = path.join(d, 'rust', 'Cargo.toml');
    const past = new Date(Date.now() - 10000);
    fs.utimesSync(expectBin, past, past);
    fs.utimesSync(src, new Date(Date.now() - 5000), new Date(Date.now() - 5000));
    const r5 = dispatch.resolveRicherCliBin({ wt: d, env: envBuild, note: () => {} });
    ok(r5.ok && r5.built === true, 'C8 源码比二进制新 → 自动重建');

    // 构建失败 fail-loud
    fs.rmSync(path.join(d, 'rust', 'target'), { recursive: true, force: true });
    const r6 = dispatch.resolveRicherCliBin({ wt: d, env: { ...envBuild, FAKE_CARGO_EXIT: '1' }, note: () => {} });
    ok(!r6.ok && /cargo build 失败/.test(r6.error), 'C9 cargo build 失败 fail-loud');
    fs.rmSync(path.join(d, 'rust', 'target'), { recursive: true, force: true });
    // CARGO 指向不可执行
    const r7 = dispatch.resolveRicherCliBin({ wt: d, env: { PATH: process.env.PATH, CARGO: path.join(d, 'no-cargo') }, note: () => {} });
    ok(!r7.ok && /CARGO 指向不可执行/.test(r7.error), 'C10 非法 CARGO fail-loud');
    // CARGO_TARGET_DIR 尊重
    const extTarget = path.join(d, 'custom-target');
    const r8 = dispatch.resolveRicherCliBin({ wt: d, env: { ...envBuild, CARGO_TARGET_DIR: extTarget }, note: () => {} });
    ok(r8.ok && r8.built === true && r8.path === path.join(extTarget, 'release', 'richer-cli'), 'C11 尊重 CARGO_TARGET_DIR');
    // buildIfMissing=false 缺失 → 错误（不静默回退）
    const d2 = tmpdir();
    try {
      fs.mkdirSync(path.join(d2, 'rust'), { recursive: true });
      fs.writeFileSync(path.join(d2, 'rust', 'Cargo.toml'), '');
      const r9 = dispatch.resolveRicherCliBin({ wt: d2, env: { PATH: process.env.PATH }, note: () => {}, buildIfMissing: false });
      ok(!r9.ok && /richer-cli 不存在/.test(r9.error), 'C12 buildIfMissing=false 缺失报错');
    } finally { fs.rmSync(d2, { recursive: true, force: true }); }
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

console.log('D. 任务命令 / env / 退出码传播');
{
  const js = dispatch.buildTaskCommand({ engine: 'js', nodePath: '/usr/bin/node', taskId: 'exp1' });
  eq(js, { program: '/usr/bin/node', args: ['main.js', 'start-experiment', '-e', 'exp1', '--force'] }, 'D1 JS 命令保持原样');
  const rs = dispatch.buildTaskCommand({ engine: 'rust', rustBin: '/wt/rust/target/release/richer-cli', taskId: 'exp1' });
  eq(rs, { program: '/wt/rust/target/release/richer-cli', args: ['backtest', '-e', 'exp1', '--force'] }, 'D2 Rust 命令 backtest -e id --force（argv 含 id）');
  const e1 = dispatch.buildTaskEnv({ A: '1', BACKTEST_TICK_CACHE_FROZEN: '1' }, { frozen: false, engine: 'rust' });
  ok(!('BACKTEST_TICK_CACHE_FROZEN' in e1) && e1.ENGINE === 'rust' && e1.A === '1', 'D3 warm 清除 frozen env + ENGINE 审计');
  const e2 = dispatch.buildTaskEnv({ A: '1' }, { frozen: true, engine: 'js' });
  ok(e2.BACKTEST_TICK_CACHE_FROZEN === '1' && e2.ENGINE === 'js', 'D4 frozen 注入 env + ENGINE=js');

  // runToolDispatch spawn 退出码/参数/错误传播（注入 spawnSyncImpl，零真实进程）
  const d = tmpdir();
  try {
    const fake = writeFakeBin(d);
    const calls = [];
    const out = dispatch.runToolDispatch({
      name: 'unit',
      wt: d,
      argv: ['--engine=rust', '--x', '1'],
      env: { RICHER_CLI_BIN: fake },
      rustArgs: (a) => ['sub', ...a],
      log: () => {},
      spawnSyncImpl: (program, args, opts) => {
        calls.push({ program, args, opts });
        return { status: 7, signal: null };
      },
    });
    ok(out.handled === true && out.exitCode === 7, 'D5 runToolDispatch 透传子进程退出码');
    ok(calls.length === 1 && calls[0].program === fake && calls[0].args.join(',') === 'sub,--x,1', 'D6 runToolDispatch 传 rust 参数');
    ok(calls[0].opts.cwd === d && calls[0].opts.env.RJ_ROOT === d && calls[0].opts.stdio === 'inherit', 'D7 runToolDispatch cwd/RJ_ROOT/stdio 契约');
    const outErr = dispatch.runToolDispatch({
      name: 'unit',
      wt: d,
      argv: ['--x'],
      env: { RICHER_CLI_BIN: fake },
      rustArgs: (a) => ['sub', ...a],
      log: () => {},
      spawnSyncImpl: () => ({ error: new Error('boom'), status: null }),
    });
    ok(outErr.handled === true && outErr.exitCode === 1, 'D8 spawn 失败 fail-loud exit1');
    // JS 模式：不 spawn、剥离 --engine、保留原 argv
    const origArgv = process.argv;
    try {
      process.argv = ['node', 'script', '--engine=js', '--list', 'CD1'];
      const outJs = dispatch.runToolDispatch({
        name: 'unit',
        wt: d,
        argv: ['--engine=js', '--list', 'CD1'],
        env: {},
        rustArgs: () => ['sub'],
        log: () => {},
        spawnSyncImpl: () => { throw new Error('should not spawn'); },
      });
      ok(outJs.handled === false && outJs.engine === 'js', 'D9 显式 js 不 spawn Rust');
      eq(process.argv.slice(2), ['--list', 'CD1'], 'D10 JS 回退剥离 --engine 开关');
    } finally {
      process.argv = origArgv;
    }
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

console.log('E. 日志解析（JS / Rust 同口径）');
{
  const rustLog = [
    '[2026-12-25T00:00:00.000Z] [INFO][BacktestEngine][exp1] 📦 策略包解析 | trading-standard-v1 v185 | 买22/22 腿 | burstCooldown=on | modules=cheatCheck:v2 | 卖出点位类型 SPT8（实验级覆盖）：激活 mega_cap/ultra_cap 停用 normal',
    '[2026-12-25T00:00:00.001Z] [INFO][BacktestEngine][exp1] 🧭 pointType 模块启用 | PT333',
    '[2026-12-25T00:00:00.002Z] [INFO][BacktestEngine][exp1] 🚀 回放数据就绪: 2 笔 tick',
    '[2026-12-25T00:00:10.000Z] [INFO][BacktestEngine][exp1] ✅ 回放完成，耗时 123ms | 初始 100 → 最终 101.2500 BNB | 信号 1/2 | 交易 1（成功 1 失败 0）',
    '[2026-12-25T00:00:10.001Z] [INFO][BacktestEngine][exp1] 📊 收益统计已写入: 1 票 | 胜率 100.0% | 净额 +0.2500 BNB | 收益率 +0.25%',
    '[2026-12-25T00:00:10.002Z] [INFO][BacktestEngine][exp1] 📊 实验终态: completed',
  ].join('\n');
  const p1 = parseBacktestLog(rustLog, { expectPack: 'v185', expectPt: 'PT333' });
  ok(p1.integrityZero && p1.E === 0 && p1.W === 0 && p1.G === 0, 'E1 Rust 日志完整性三条全 0');
  ok(p1.hasStats && p1.hasPack && p1.hasPt, 'E2 Rust 日志 收益统计/主包/PT 断言通过');
  ok(p1.stats.includes('净额 +0.2500 BNB'), 'E3 STATS 尾段提取');
  ok(p1.replay.startsWith('回放完成') && p1.replay.includes('耗时 123ms') && !p1.replay.includes('✅'), 'E4 REPLAY 尾段提取（after ✅）');
  ok(p1.packLine.includes('策略包解析 | trading-standard-v1 v185') && p1.ptLine.includes('pointType 模块启用 | PT333'), 'E5 PACK/PT 行提取');
  ok(p1.typeLines.includes('卖出点位类型 SPT8'), 'E6 TYPES 捕获策略包行内卖出点位类型激活/停用');
  const jsLog = rustLog.replace(/\[INFO\]\[BacktestEngine\]\[exp1\] /g, '').replace('[2026-12-25T00:00:10.001Z] ', '');
  const p2 = parseBacktestLog(jsLog, { expectPack: 'v185', expectPt: 'PT333' });
  ok(p2.integrityZero && p2.hasStats && p2.hasPack && p2.hasPt && p2.stats === p1.stats, 'E7 JS 格式日志同口径解析');
  const bad = `${rustLog}\n[2026-12-25T00:00:11.000Z] [ERROR][BacktestEngine][exp1] ❌ 回放执行失败: boom\n[INFO] 落库失败 test\n[WARN] 因子门异常 test`;
  const p3 = parseBacktestLog(bad, { expectPack: 'v199', expectPt: 'PT999' });
  ok(!p3.integrityZero && p3.E === 1 && p3.W === 1 && p3.G === 1, 'E8 完整性三条非 0 计数');
  ok(!p3.hasPack && !p3.hasPt, 'E9 版本串不匹配判失败');
  const p4 = parseBacktestLog('空日志', { expectPack: 'v1', expectPt: 'PT1' });
  ok(!p4.hasStats && !p4.hasPack && !p4.hasPt && p4.integrityZero, 'E10 缺 marker 判失败');
}

console.log('F. 真实 wrapper 子进程 + fake richer-cli（零 DB）');
{
  const d = tmpdir();
  try {
    const fake = writeFakeBin(d);
    const run = (script, args = [], extraEnv = {}) => {
      const res = spawnSync(process.execPath, [path.join(REPO, 'scripts', script), ...args], {
        cwd: REPO,
        env: { ...process.env, RICHER_CLI_BIN: fake, ...extraEnv },
        encoding: 'utf8',
      });
      let parsed = null;
      try { parsed = JSON.parse(res.stdout.trim().split('\n').pop()); } catch (_) { /* keep null */ }
      return { res, parsed };
    };
    const cases = [
      ['scan-unknown-factor-conditions.cjs', [], ['scan-unknown-factors']],
      ['build-token-profiles.cjs', ['--experiment', 'e1'], ['build-token-profiles', '--experiment', 'e1']],
      ['build-wallet-profiles.cjs', ['--threshold', '3', '--days', '14'], ['build-wallet-profiles', '--threshold', '3', '--days', '14']],
      ['tmp-noconv-tokens.cjs', ['exp1', 'exp2'], ['noconv-tokens', 'exp1', 'exp2']],
      ['tmp-noconv-exptypes.cjs', ['exp1', 'normal'], ['exp-types', 'exp1', 'normal']],
      ['golden-dog-miss/run.mjs', ['--exp', 'e1', '--deep'], ['golden-dog-miss', '--exp', 'e1', '--deep']],
      ['cheat-detection/run.mjs', ['--list'], ['cheat-regression', '--list']],
      ['buy-point/run.mjs', ['--set', 's1', '--dry'], ['buy-point', 'run', '--set', 's1', '--dry']],
      ['buy-point/build-set.mjs', ['--name', 's1'], ['buy-point', 'build-set', '--name', 's1']],
      ['buy-point/build-set-signals.cjs', ['--set', 's1'], ['buy-point', 'build-set-signals', '--set', 's1']],
      ['build-gmgn-wallet-profiles.cjs', ['--days', '14'], ['build-gmgn-wallet-profiles', '--days', '14']],
      ['gmgn-token-forensics.cjs', ['--token', `0x${'a'.repeat(40)}`], ['gmgn-token-forensics', '--token', `0x${'a'.repeat(40)}`]],
    ];
    for (const [script, args, expectArgs] of cases) {
      const { res, parsed } = run(script, args);
      eq(res.status, 0, `F1 ${script} 默认 Rust 退出码 0`);
      ok(parsed && parsed.argv.join('\u0001') === expectArgs.join('\u0001'), `F2 ${script} 参数映射正确`);
      ok(parsed && parsed.cwd === REPO && parsed.rj === REPO, `F3 ${script} cwd/RJ_ROOT=WT`);
    }
    // 退出码透传
    const { res: rExit } = run('scan-unknown-factor-conditions.cjs', [], { FAKE_EXIT: '6' });
    eq(rExit.status, 6, 'F4 子进程非零退出码原样透传');
    // --engine=js 不调用 fake（不产生 fake stdout）——用会立刻失败的 JS 路径验证：unknown param 在 JS 解析处退出
    // （不连 DB：build-token-profiles JS 遇到未知参数直接 exit1 前先过 dotenv，本地可能缺 dotenv；改用 cheat --list 太深，
    //  故以 plan/D 组覆盖 JS 回退，这里只验证 --engine 开关被剥离后转发 Rust）
    const { res: rFlag, parsed: pFlag } = run('build-token-profiles.cjs', ['--experiment', 'e1', '--engine=rust']);
    ok(rFlag.status === 0 && pFlag && pFlag.argv.join(',') === 'build-token-profiles,--experiment,e1', 'F5 --engine=rust 开关剥离不转发');
    // 未覆盖模式 + 显式 rust → fail-loud exit2（在进入 JS/DB 前）
    const { res: rUnsup } = run('gmgn-token-forensics.cjs', ['--token', `0x${'b'.repeat(40)}`, '--fetch-miss'], { RICHER_TOOL_ENGINE: 'rust' });
    ok(rUnsup.status === 2 && /显式指定 Rust/.test(rUnsup.stderr), 'F6 forensics --fetch-miss 显式 rust fail-loud exit2');
    const { res: rUnsup2 } = run('build-gmgn-wallet-profiles.cjs', ['--commit'], { RICHER_TOOL_ENGINE: 'rust' });
    ok(rUnsup2.status === 2 && /--commit/.test(rUnsup2.stderr), 'F7 build-gmgn --commit 显式 rust fail-loud exit2');
    const { res: rUnsup3 } = run('buy-point/run.mjs', ['--set', 's'], { RICHER_TOOL_ENGINE: 'rust' });
    ok(rUnsup3.status === 2 && /Jev/.test(rUnsup3.stderr), 'F8 buy-point run 非 dry 显式 rust fail-loud exit2');
    const { res: rUnsup4 } = run('cheat-detection/run.mjs', [], { RICHER_TOOL_ENGINE: 'rust' });
    ok(rUnsup4.status === 2 && /Jev/.test(rUnsup4.stderr), 'F9 cheat 裸 run 显式 rust fail-loud exit2');
    // RICHER_CLI_BIN 缺失 fail-loud（不静默走 JS）
    const { res: rNoBin } = run('scan-unknown-factor-conditions.cjs', [], { RICHER_CLI_BIN: path.join(d, 'missing-bin') });
    ok(rNoBin.status === 1 && /不存在或不可执行/.test(rNoBin.stderr), 'F10 二进制缺失 fail-loud（不回落 JS）');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

console.log('G. runner / serial 参数与源码锁');
{
  const help = spawnSync(process.execPath, [path.join(REPO, 'scripts/run-backtests-parallel.cjs'), '--help'], { cwd: REPO, encoding: 'utf8' });
  ok(help.status === 0 && help.stdout.includes('--engine=rust|js') && help.stdout.includes('缺省 rust'), 'G1 parallel --help 更新');
  const bad = spawnSync(process.execPath, [path.join(REPO, 'scripts/run-backtests-parallel.cjs'), '--engine=bad', 'a', 't', '1', 'PT1', 'v1', 'id1'], { cwd: REPO, encoding: 'utf8' });
  ok(bad.status === 1 && /ENGINE 参数不合法/.test(bad.stderr), 'G2 parallel 非法 --engine fail-fast（不触 DB）');
  const serialHelp = spawnSync('bash', [path.join(REPO, 'scripts/tmp-run-backtests-serial.sh'), '--help'], { cwd: REPO, encoding: 'utf8' });
  ok(serialHelp.status === 0 && serialHelp.stdout.includes('--engine=rust|js'), 'G3 serial --help 更新');
  const serialBad = spawnSync('bash', [path.join(REPO, 'scripts/tmp-run-backtests-serial.sh'), '--engine=bad', 'a', 't', '1', 'PT1', 'v1', 'id1'], { cwd: REPO, encoding: 'utf8' });
  ok(serialBad.status === 1 && /ENGINE 仅支持 rust\|js/.test(serialBad.stderr), 'G4 serial 非法 --engine fail-fast（不触 DB）');

  const serialSrc = fs.readFileSync(path.join(REPO, 'scripts/tmp-run-backtests-serial.sh'), 'utf8');
  ok(serialSrc.includes('ENGINE="${ENGINE_CLI:-${ENGINE:-rust}}"'), 'G5 serial 默认 rust / 支持 ENGINE 与 --engine');
  ok(serialSrc.includes('richer-tool-dispatch.cjs --resolve-bin') && serialSrc.includes('RICHER_CLI_BIN'), 'G6 serial 复用二进制解析/自动构建 helper');
  ok(serialSrc.includes('"$RUST_BIN" backtest -e "$ID" --force'), 'G7 serial Rust spawn 命令 backtest -e id --force');
  ok(serialSrc.includes('node main.js start-experiment -e "$ID" --force'), 'G8 serial JS 回退命令保留');
  ok(serialSrc.includes('echo "ENGINE=$ENGINE"') && serialSrc.includes('ENGINE=$ENGINE | 超时'), 'G9 serial done/summary 含 ENGINE');
  ok(serialSrc.includes('mm.active===true') && serialSrc.includes('market_maker_rhythm_pit') && !serialSrc.includes('rhythm_pit\').active===false'),
    'G10 serial 版本闸门对齐 T362 parallel（regular active / rhythm 存在）');
  ok(serialSrc.includes("grep -ac '\\[ERROR\\]'") && serialSrc.includes("grep -a '策略包解析'") && serialSrc.includes("grep -a '收益统计已写入'"),
    'G11 serial 日志解析（Rust 同文 marker）保留');
}

console.log(`\n全部通过：${passed} 断言`);
