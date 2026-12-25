/**
 * 近期/runbook 脚本 → Rust 默认切换单测（2026-12-25，cleanup phase 2）。
 * 零 DB 零网络：不依赖 node_modules（仅内置模块 + scripts/lib/richer-tool-dispatch.cjs）。
 *
 * 覆盖：
 *   A. 各 wrapper 参数映射（真实子进程 + fake richer-cli：argv / cwd / RJ_ROOT / 退出码）
 *   B. 引擎选择：--engine=rust|js / RICHER_TOOL_ENGINE=js 回退（不 spawn fake）/ 非法值 exit2 / 二进制缺失 fail-loud
 *   C. 显式 rust 未覆盖 fail-loud（planToolDispatch 契约）
 *   D. require 导出契约 + require.main 守卫 + 源码顺序锁（dispatch 先于 dotenv/业务 require）
 *   E. 策略包快照与 JS PACK_DEFINITION 字节一致（strategy deploy 的 Rust 输入）
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const dispatch = require('../scripts/lib/richer-tool-dispatch.cjs');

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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rm-recent-rust-'));
}
function writeFakeBin(dir) {
  const p = path.join(dir, 'fake-cli');
  fs.writeFileSync(p, `#!/usr/bin/env node
console.log(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), rj: process.env.RJ_ROOT || null }));
process.exit(Number(process.env.FAKE_EXIT || 0));
`);
  fs.chmodSync(p, 0o755);
  return p;
}

// 各 wrapper 的子命令映射（期望 argv[0..]）
const CASES = [
  ['clone-experiment.cjs',
    ['--src', 'exp1', '--name', 'demo', '--dry', '--mode', 'live', '--executor', 'exec1', '--pack', 'trading-standard-v1', '--per-card-bnb', '0.05', '--gmgn-prebuy', 'on'],
    ['clone-experiment', '--src', 'exp1', '--name', 'demo', '--dry', '--mode', 'live', '--executor', 'exec1', '--pack', 'trading-standard-v1', '--per-card-bnb', '0.05', '--gmgn-prebuy', 'on']],
  ['backtest-token-case.cjs',
    ['--src', 'exp1', '--token', `0x${'a'.repeat(40)}`, '--pack', 'trading-standard-v1', '--commit'],
    ['backtest-token-case', '--src', 'exp1', '--token', `0x${'a'.repeat(40)}`, '--pack', 'trading-standard-v1', '--commit']],
  ['sync-case-collection.cjs',
    ['--collection', 'set1', '--token', `0x${'b'.repeat(40)}`],
    ['case-sync', '--collection', 'set1', '--token', `0x${'b'.repeat(40)}`]],
  ['deploy-trading-strategy.cjs', ['--commit'], ['strategy', 'deploy', '--commit']],
  ['deploy-trading-strategy.cjs', [], ['strategy', 'deploy']],
  ['deploy-trading-strategy.cjs', ['--pack-file', 'custom.json'], ['strategy', 'deploy', '--pack-file', 'custom.json']],
  ['deploy-factor-generation-pack.cjs',
    ['--src', 'trading-standard-v1', '--name', 'trading-standard-jev', '--only', 'cheatCheck,buyPointCheck', '--to', 'v1', '--commit'],
    ['strategy', 'derive-pack', '--src', 'trading-standard-v1', '--name', 'trading-standard-jev', '--only', 'cheatCheck,buyPointCheck', '--to', 'v1', '--commit']],
  ['migrate-sell-debounce-legs.cjs',
    ['--name', 'trading-standard-jev', '--exclude', 'a,b', '--debounce-ms', '3500', '--min-ticks', '5', '--max-wait-ms', '120000', '--include-main', '--commit'],
    ['strategy', 'migrate-debounce', '--name', 'trading-standard-jev', '--exclude', 'a,b', '--debounce-ms', '3500', '--min-ticks', '5', '--max-wait-ms', '120000', '--include-main', '--commit']],
  ['exp-cleanup.cjs',
    ['--before', 'exp1', '--match', '^t3', '--keep', 'k1,k2', '--skip-derived', '--concurrency', '4', '--http-concurrency', '24', '--batch', '400', '--derived-concurrency', '6', '--commit'],
    ['exp-cleanup', '--before', 'exp1', '--match', '^t3', '--keep', 'k1,k2', '--skip-derived', '--concurrency', '4', '--http-concurrency', '24', '--batch', '400', '--derived-concurrency', '6', '--commit']],
  ['exp-cleanup-list.cjs', ['--match', '^t3', '--keep', 'k1', '--out', 'list.json'], ['exp-cleanup-list', '--match', '^t3', '--keep', 'k1', '--out', 'list.json']],
  ['exp-cleanup-archive.cjs', ['list.json', 'archive-dir'], ['exp-cleanup-archive', 'list.json', 'archive-dir']],
  ['exp-cleanup-delete.cjs', ['list.json', 'archive-dir'], ['exp-cleanup-delete', 'list.json', 'archive-dir']],
  ['exp-cleanup-readback.cjs', ['list.json', '--out', 'rb.json'], ['exp-cleanup-readback', 'list.json', '--out', 'rb.json']],
  ['tmp-mm-set-window.cjs',
    ['exp1', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 'new-name', 'desc'],
    ['exp-window', 'exp1', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 'new-name', 'desc']],
  ['build-sybil-clusters.cjs', ['--commit', '--edge-mode', 'and'], ['build-sybil-clusters', '--commit', '--edge-mode', 'and']],
  ['build-machine-wallets-roster.cjs', ['--write', '--version', '2', '--date', '2026-12-16'], ['build-machine-wallets-roster', '--write', '--version', '2', '--date', '2026-12-16']],
  ['scan-copy-trade-clusters.cjs', ['--days', '14', '--commit', '--from-cache'], ['scan-copy-trade-clusters', '--days', '14', '--commit', '--from-cache']],
];

console.log('A. wrapper 参数映射（默认 Rust，fake richer-cli）');
{
  const d = tmpdir();
  try {
    const fake = writeFakeBin(d);
    for (const [script, args, expectArgs] of CASES) {
      const res = spawnSync(process.execPath, [path.join(REPO, 'scripts', script), ...args], {
        cwd: REPO,
        env: { ...process.env, RICHER_CLI_BIN: fake, RICHER_TOOL_ENGINE: '' },
        encoding: 'utf8',
      });
      let parsed = null;
      try { parsed = JSON.parse(res.stdout.trim().split('\n').pop()); } catch (_) { /* keep null */ }
      eq(res.status, 0, `A1 ${script} ${args[0] || '(dry)'} 退出码 0`);
      ok(parsed && parsed.argv.length === expectArgs.length && parsed.argv.every((v, i) => v === expectArgs[i]),
        `A2 ${script} 参数映射 ${expectArgs[0]}`);
      ok(parsed && parsed.cwd === REPO && parsed.rj === REPO, `A3 ${script} cwd/RJ_ROOT=WT`);
    }
    // 退出码透传
    const r = spawnSync(process.execPath, [path.join(REPO, 'scripts/exp-cleanup.cjs'), '--before', 'e1'], {
      cwd: REPO,
      env: { ...process.env, RICHER_CLI_BIN: fake, RICHER_TOOL_ENGINE: '', FAKE_EXIT: '6' },
      encoding: 'utf8',
    });
    eq(r.status, 6, 'A4 子进程非零退出码原样透传');

    // --engine=rust 开关被剥离、不转发
    const r2 = spawnSync(process.execPath, [path.join(REPO, 'scripts/clone-experiment.cjs'), '--engine=rust', '--src', 'e1', '--name', 'n', '--dry'], {
      cwd: REPO,
      env: { ...process.env, RICHER_CLI_BIN: fake, RICHER_TOOL_ENGINE: '' },
      encoding: 'utf8',
    });
    let p2 = null;
    try { p2 = JSON.parse(r2.stdout.trim().split('\n').pop()); } catch (_) { /* keep null */ }
    ok(r2.status === 0 && p2 && p2.argv.join('\u0001') === ['clone-experiment', '--src', 'e1', '--name', 'n', '--dry'].join('\u0001'),
      'A5 --engine=rust 开关剥离不转发');

    // RICHER_TOOL_ENGINE=js → 不 spawn fake，走原 JS（--help 在 dotenv/db 前返回，零 DB）
    const envJs = { ...process.env, RICHER_CLI_BIN: fake, RICHER_TOOL_ENGINE: 'js' };
    const r3 = spawnSync(process.execPath, [path.join(REPO, 'scripts/exp-cleanup.cjs'), '--help'], { cwd: REPO, env: envJs, encoding: 'utf8' });
    ok(r3.status === 0 && r3.stdout.includes('用法：RJ_ROOT=<工作树> node scripts/exp-cleanup.cjs') && !r3.stdout.includes('{"argv"'),
      'A6 RICHER_TOOL_ENGINE=js 回退 JS（不 spawn Rust）');
    const r4 = spawnSync(process.execPath, [path.join(REPO, 'scripts/deploy-factor-generation-pack.cjs'), '--engine=js', '--help'], { cwd: REPO, env: envJs, encoding: 'utf8' });
    ok(r4.status === 0 && r4.stdout.includes('用法: node scripts/deploy-factor-generation-pack.cjs') && !r4.stdout.includes('{"argv"'),
      'A7 --engine=js 回退 JS 并剥离开关');

    // 非法 --engine fail-fast exit2（dispatch 自身，不触 JS/DB）
    const r5 = spawnSync(process.execPath, [path.join(REPO, 'scripts/exp-cleanup.cjs'), '--engine=bad', '--help'], { cwd: REPO, env: envJs, encoding: 'utf8' });
    ok(r5.status === 2 && /仅支持 rust\|js/.test(r5.stderr), 'A8 非法 --engine fail-fast exit2');

    // 二进制缺失 fail-loud，不静默回退 JS
    const r6 = spawnSync(process.execPath, [path.join(REPO, 'scripts/exp-cleanup.cjs'), '--before', 'e1'], {
      cwd: REPO,
      env: { ...process.env, RICHER_CLI_BIN: path.join(d, 'missing-bin'), RICHER_TOOL_ENGINE: '' },
      encoding: 'utf8',
    });
    ok(r6.status === 1 && /不存在或不可执行/.test(r6.stderr), 'A9 二进制缺失 fail-loud（不回落 JS）');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

console.log('B. 显式 rust 未覆盖 fail-loud / 默认回落（dispatch 契约）');
{
  const p1 = dispatch.planToolDispatch({
    name: 'deploy-trading-strategy',
    argv: ['--engine=rust'],
    env: { RICHER_TOOL_ENGINE: 'rust' },
    rustArgs: () => null,
    unsupportedReason: 'Rust strategy deploy 需策略包快照',
  });
  ok(!p1.ok && p1.exitCode === 2 && /显式指定 Rust/.test(p1.stderr), 'B1 显式 rust 未覆盖 fail-loud exit2');
  const p2 = dispatch.planToolDispatch({
    name: 'deploy-trading-strategy',
    argv: [],
    env: {},
    rustArgs: () => null,
    unsupportedReason: 'Rust strategy deploy 需策略包快照',
  });
  ok(p2.ok && p2.mode === 'js' && p2.fallback === true && /需策略包快照/.test(p2.reason), 'B2 默认模式下未覆盖回落 JS 带 reason');
  const p3 = dispatch.planToolDispatch({
    name: 'x', argv: ['--src', 'e1'], env: {}, rustArgs: (a) => ['clone-experiment', ...a],
  });
  ok(p3.ok && p3.mode === 'rust' && p3.rustArgs[0] === 'clone-experiment', 'B3 默认 rust');
}

console.log('C. require 导出契约与源码顺序锁');
{
  const exportsExpect = {
    'clone-experiment.cjs': ['LIVE_STD_WS', 'applyPointTypes', 'applyPointTypeQuota', 'applySellPointTypes'],
    'deploy-trading-strategy.cjs': ['ENTRY_NAME', 'PACK_DEFINITION'],
    'deploy-factor-generation-pack.cjs': ['deriveFactorPack', 'FACTOR_MODULES'],
    'migrate-sell-debounce-legs.cjs': ['DEFAULT_FILL', 'migrateSellLeg', 'migratePackSellLegs'],
    'exp-cleanup.cjs': ['selectCandidates', 'parseArgs', 'isTransientError'],
    'build-sybil-clusters.cjs': ['buildClustersFromPairs'],
  };
  for (const [file, keys] of Object.entries(exportsExpect)) {
    const mod = require(path.join(REPO, 'scripts', file));
    for (const k of keys) ok(mod && Object.prototype.hasOwnProperty.call(mod, k), `C1 ${file} 保留导出 ${k}`);
  }
  // dispatch 必须先于 dotenv/业务模块 require（否则无 node_modules 时 Rust 默认路径也会被依赖加载阻断）
  const beforeRe = [
    [/require\(['"]dotenv['"]\)/],
    [/require\(['"]\.\.\/src\//],
  ];
  for (const file of ['backtest-token-case.cjs', 'sync-case-collection.cjs', 'deploy-trading-strategy.cjs',
    'deploy-factor-generation-pack.cjs', 'migrate-sell-debounce-legs.cjs', 'exp-cleanup.cjs',
    'exp-cleanup-list.cjs', 'exp-cleanup-archive.cjs', 'exp-cleanup-delete.cjs', 'exp-cleanup-readback.cjs',
    'tmp-mm-set-window.cjs', 'build-sybil-clusters.cjs', 'build-machine-wallets-roster.cjs', 'scan-copy-trade-clusters.cjs']) {
    const src = fs.readFileSync(path.join(REPO, 'scripts', file), 'utf8');
    const di = src.indexOf('runToolDispatch(');
    ok(di > 0, `C2 ${file} 接入 runToolDispatch`);
    ok(src.includes('require.main === module'), `C3 ${file} require.main 守卫`);
    for (const [re] of beforeRe) {
      const m = re.exec(src);
      if (m) ok(di < m.index, `C4 ${file} dispatch 先于 ${m[0]}`);
    }
  }
  const depSrc = fs.readFileSync(path.join(REPO, 'scripts/deploy-trading-strategy.cjs'), 'utf8');
  ok(depSrc.includes("strategy-packs") && depSrc.includes("'--pack-file'") && depSrc.includes("['strategy', 'deploy'"),
    'C5 deploy wrapper 快照检查 + --pack-file + strategy deploy 映射');
  const expSrc = fs.readFileSync(path.join(REPO, 'scripts/exp-cleanup.cjs'), 'utf8');
  ok(expSrc.includes("rustArgs: (args) => ['exp-cleanup', ...args]"), 'C6 exp-cleanup 默认 rust 映射');
}

console.log('D. 策略包快照与 JS PACK_DEFINITION 一致（strategy deploy Rust 输入）');
{
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts/rust-parity/m3-tools-pack-snapshot.cjs'), '--check'], {
    cwd: REPO,
    env: { ...process.env },
    encoding: 'utf8',
  });
  ok(r.status === 0 && /OK --check/.test(r.stdout), 'D1 config/strategy-packs/trading-standard-v1.json 与 JS PACK_DEFINITION 字节一致');
  const snapPath = path.join(REPO, 'config', 'strategy-packs', 'trading-standard-v1.json');
  const doc = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  const deploy = require(path.join(REPO, 'scripts/deploy-trading-strategy.cjs'));
  eq(doc.name, deploy.ENTRY_NAME, 'D2 快照 name=ENTRY_NAME');
  eq(doc.definition, JSON.parse(JSON.stringify(deploy.PACK_DEFINITION)), 'D3 快照 definition 深等于 PACK_DEFINITION');
}

console.log(`\n全部通过：${passed} 断言`);
