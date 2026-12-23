#!/usr/bin/env node
'use strict';
/**
 * 隔离 worktree 一键就绪（零 DB 零网络）：把未跟踪但测试/运行需要的资产从主树补齐。
 *
 * 背景：每个新隔离 worktree checkout 后缺 node_modules、config/.env 以及被 .gitignore
 * 忽略的历史 migration SQL（`_test_observation_config` 等会因此误报）。手工 3 条
 * ln/cp 命令遗忘其一就跑出环境假失败；本工具幂等补齐并打印 HEAD/版本。
 *
 * 用法：
 *   node plugins/strategy-loop/scripts/prepare-worktree.cjs [--worktree <dir>] [--main <main-tree>] [--dry-run]
 * 缺省 worktree=当前目录，main 从 `git worktree list --porcelain` 第一项推导。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function gitWorktreeList(dir) {
  try {
    const out = execFileSync('git', ['-C', dir, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
    const list = [];
    let cur = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('worktree ')) { cur = { path: line.slice(9).trim() }; list.push(cur); }
      else if (line.startsWith('HEAD ') && cur) cur.head = line.slice(5).trim();
      else if (line.startsWith('branch ') && cur) cur.branch = line.slice(7).trim();
    }
    return list;
  } catch (_) { return []; }
}

function parseArgs(argv) {
  const out = { worktree: process.cwd(), main: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--worktree') out.worktree = path.resolve(argv[++i]);
    else if (a === '--main') out.main = path.resolve(argv[++i]);
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function usage() {
  return '用法: node plugins/strategy-loop/scripts/prepare-worktree.cjs [--worktree <dir>] [--main <main-tree>] [--dry-run]';
}

function resolveMain(worktree, explicit) {
  if (explicit) return explicit;
  const list = gitWorktreeList(worktree);
  if (!list.length) throw new Error(`无法从 git worktree list 推导主树，请传 --main: ${worktree}`);
  return list[0].path;
}

/** 纯规划：返回需要执行的动作列表（幂等）。 */
function planAssets(main, worktree) {
  const actions = [];
  if (path.resolve(main) === path.resolve(worktree)) return actions;
  const nmTarget = path.join(worktree, 'node_modules');
  const nmSource = path.join(main, 'node_modules');
  if (!fs.existsSync(nmTarget) && fs.existsSync(nmSource)) actions.push({ kind: 'symlink', from: nmSource, to: nmTarget, reason: 'node_modules' });
  const envSource = path.join(main, 'config', '.env');
  const envTarget = path.join(worktree, 'config', '.env');
  if (!fs.existsSync(envTarget) && fs.existsSync(envSource)) actions.push({ kind: 'copy', from: envSource, to: envTarget, reason: 'config/.env' });
  const migMain = path.join(main, 'migrations');
  const migWt = path.join(worktree, 'migrations');
  if (fs.existsSync(migMain)) {
    fs.mkdirSync(migWt, { recursive: true });
    for (const name of fs.readdirSync(migMain).sort()) {
      const src = path.join(migMain, name);
      const dst = path.join(migWt, name);
      if (!fs.existsSync(dst)) actions.push({ kind: 'symlink', from: src, to: dst, reason: 'ignored-migration' });
    }
  }
  return actions;
}

function applyAssets(actions, dryRun = false) {
  for (const a of actions) {
    if (dryRun) continue;
    fs.mkdirSync(path.dirname(a.to), { recursive: true });
    if (a.kind === 'symlink') fs.symlinkSync(a.from, a.to);
    else if (a.kind === 'copy') { fs.copyFileSync(a.from, a.to); fs.chmodSync(a.to, 0o600); }
    else throw new Error(`未知动作: ${a.kind}`);
  }
}

function readVersions(worktree) {
  try {
    const fp = require(path.join(worktree, 'src/market-analysis/factor-pre-buy-check.js'));
    const pt = require(path.join(worktree, 'src/market-analysis/point-type-router.js'));
    const spt = require(path.join(worktree, 'src/market-analysis/sell-point-type-router.js'));
    return {
      fp: fp.FACTOR_PREBUY_VERSION, pt: pt.POINT_TYPE_VERSION, spt: spt.SELL_POINT_TYPE_VERSION,
      gateCount: Object.keys(fp.GATE_ARM_CODES).length, activationOnly: fp.ACTIVATION_ONLY_ARM_CODES.size,
    };
  } catch (e) { return { error: e.message }; }
}

function prepare({ main, worktree, dryRun = false }) {
  const mainDir = resolveMain(worktree, main);
  const actions = planAssets(mainDir, worktree);
  applyAssets(actions, dryRun);
  let head = null;
  try { head = execFileSync('git', ['-C', worktree, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch (_) {}
  return { ok: true, main: mainDir, worktree, head, dryRun, actions, versions: dryRun ? null : readVersions(worktree) };
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(usage()); return; }
  const res = prepare({ main: args.main, worktree: args.worktree, dryRun: args.dryRun });
  console.log(JSON.stringify(res, null, 2));
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(`PREPARE_WORKTREE_ERROR ${e.message}`); process.exitCode = 2; }
}

module.exports = { parseArgs, resolveMain, planAssets, applyAssets, prepare, gitWorktreeList };
