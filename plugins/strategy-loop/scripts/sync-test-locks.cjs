#!/usr/bin/env node
'use strict';
/**
 * 单测版本 / 门数 / 模板版本锁同步器（零 DB 零网络）。
 *
 * 背景：新增原子显式激活臂时，新版本常量（FP/PT）+ 门数（GATE_ARM_CODES / ACTIVATION_ONLY）
 * + 模板 ?v= 会触达约 100 个单测文件；手工 perl 替换容易误伤历史注记（`FP175=2026-...`）
 * 且需要反复修数字。本工具只更新「当前版本断言 / 门数断言 / 模板版本锁」：
 *   - 仅替换成对引号中的当前版本 literal（'FP178' / 'FP326' / 'SPT8'）；
 *     历史日志式注记（`FP175=2026-...` / `PT323=...`）保持原样；
 *   - 门数只改挂在 GATE_ARM_CODES / ACTIVATION_ONLY_ARM_CODES / gates.length 上的断言；
 *   - 模板只改 `experiment_signals.js?v=<old>`。
 *
 * 新旧值来源：
 *   - 新值 = 当前工作树源码（require 运行时 / 读模板）；
 *   - 旧值 = `git show <base-ref>:<path>`（缺省 HEAD）解析；也可用 --from-* 覆盖。
 *
 * 用法：
 *   node plugins/strategy-loop/scripts/sync-test-locks.cjs [--dry-run] [--check]
 *        [--base-ref HEAD] [--root <repo>] [--from-fp FP177 --from-pt PT325 --from-spt SPT8]
 *        [--from-gate-count 109 --from-activation-only 107 --from-gate-rows 109 --from-template-v 526]
 *
 * 退出码：0 成功/无需变更；1 --check 需要变更；2 错误。
 * 输出：JSON 摘要（changedFiles / totals / replacements）。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SRC_PATHS = {
  fp: 'src/market-analysis/factor-pre-buy-check.js',
  pt: 'src/market-analysis/point-type-router.js',
  spt: 'src/market-analysis/sell-point-type-router.js',
  template: 'src/web/templates/experiment_signals.html',
};

function readTextOrNull(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; }
}

const SYNC_SKIP_FILES = new Set(['_test_strategy_loop_tooling.cjs', '_test_strategy_loop_ab_cycle.cjs']);

function parseSourceVersions({ fpSrc, ptSrc, sptSrc, templateHtml }) {
  const fp = (fpSrc.match(/const FACTOR_PREBUY_VERSION\s*=\s*'([^']+)'/) || [])[1] || null;
  const pt = (ptSrc.match(/const POINT_TYPE_VERSION\s*=\s*'([^']+)'/) || [])[1] || null;
  const spt = (sptSrc.match(/const SELL_POINT_TYPE_VERSION\s*=\s*'([^']+)'/) || [])[1] || null;
  const tmpl = (templateHtml.match(/experiment_signals\.js\?v=(\d+)/) || [])[1] || null;
  let gateCount = null;
  let actCount = null;
  let firstGateArm = null;
  let firstActivationArm = null;
  if (fpSrc) {
    const gi = fpSrc.indexOf('const GATE_ARM_CODES = Object.freeze({');
    if (gi >= 0) {
      const end = fpSrc.indexOf('\n});', gi);
      const seg = end >= 0 ? fpSrc.slice(gi, end) : '';
      const keyMatches = [...seg.matchAll(/^\s{2}([a-z0-9_]+):\s*\[/gmi)];
      gateCount = keyMatches.length;
      if (keyMatches.length) firstGateArm = keyMatches[0][1];
    }
    const baseM = fpSrc.match(/const _ACTIVATION_ONLY_ARM_CODES_BASE = new Set\(\[([\s\S]*?)\]\);/);
    const frontM = fpSrc.match(/const ACTIVATION_ONLY_ARM_CODES = new Set\(\[([\s\S]*?)\]\);/);
    if (baseM && frontM) {
      const baseCount = [...baseM[1].matchAll(/'([^']+)'/g)].length;
      const frontMatches = [...frontM[1].matchAll(/'([^']+)'/g)];
      const frontCount = frontMatches.length;
      actCount = baseCount + frontCount;
      if (frontMatches.length) firstActivationArm = frontMatches[0][1];
    }
  }
  return {
    fp, pt, spt, templateV: tmpl ? Number(tmpl) : null,
    gateCount, activationOnlyCount: actCount,
    firstGateArm, firstActivationArm,
    // 门行数在现行注册表恒等于 GATE_ARM_CODES 键数；CLI computeRuntime 会再用运行时覆盖
    gateRows: gateCount,
  };
}

function gitShow(repoRoot, ref, relPath) {
  return execFileSync('git', ['show', `${ref}:${relPath}`], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function parseGitVersions(repoRoot, ref = 'HEAD') {
  const fpSrc = gitShow(repoRoot, ref, SRC_PATHS.fp);
  const ptSrc = gitShow(repoRoot, ref, SRC_PATHS.pt);
  const sptSrc = gitShow(repoRoot, ref, SRC_PATHS.spt);
  const templateHtml = gitShow(repoRoot, ref, SRC_PATHS.template);
  return parseSourceVersions({ fpSrc, ptSrc, sptSrc, templateHtml });
}

function computeRuntimeVersions(repoRoot) {
  const fpPath = path.join(repoRoot, SRC_PATHS.fp);
  const ptPath = path.join(repoRoot, SRC_PATHS.pt);
  const sptPath = path.join(repoRoot, SRC_PATHS.spt);
  // 避免工作树切换后旧缓存：按当前路径 require（CLI 每次新进程，测试可传入隔离副本）
  const FP = require(fpPath);
  const PT = require(ptPath);
  const SPT = require(sptPath);
  let gateRows = null;
  try {
    const r = FP.evaluateFactorPreBuy({});
    gateRows = Array.isArray(r && r.gates) ? r.gates.length : null;
  } catch (_) { gateRows = null; }
  const out = parseSourceVersions({
    fpSrc: fs.readFileSync(fpPath, 'utf8'),
    ptSrc: fs.readFileSync(ptPath, 'utf8'),
    sptSrc: fs.readFileSync(sptPath, 'utf8'),
    templateHtml: fs.readFileSync(path.join(repoRoot, SRC_PATHS.template), 'utf8'),
  });
  out.fp = FP.FACTOR_PREBUY_VERSION;
  out.pt = PT.POINT_TYPE_VERSION;
  out.spt = SPT.SELL_POINT_TYPE_VERSION;
  out.gateCount = Object.keys(FP.GATE_ARM_CODES).length;
  out.activationOnlyCount = FP.ACTIVATION_ONLY_ARM_CODES.size;
  if (gateRows != null) out.gateRows = gateRows;
  return out;
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * 纯函数：按旧/新版本与计数改写单个测试文件文本。
 * @returns {{text:string, counts:Object}}
 */
function rewriteTestText(text, from, to) {
  let s = text;
  const counts = { fp: 0, pt: 0, spt: 0, gateCount: 0, activationOnly: 0, gateRows: 0, gateArmFront: 0, templateV: 0 };
  const replaceQuotedLiteral = (oldV, newV, key) => {
    if (!oldV || !newV || oldV === newV) return;
    for (const q of ["'", '"', '`']) {
      const pat = q + oldV + q;
      const parts = s.split(pat);
      if (parts.length > 1) { counts[key] += parts.length - 1; s = parts.join(q + newV + q); }
    }
    if (oldV.startsWith('FP') || oldV.startsWith('PT') || oldV.startsWith('SPT')) {
      const esc = "\\'" + oldV + "\\'";
      const parts = s.split(esc);
      if (parts.length > 1) { counts[key] += parts.length - 1; s = parts.join("\\'" + newV + "\\'"); }
    }
  };
  replaceQuotedLiteral(from.fp, to.fp, 'fp');
  replaceQuotedLiteral(from.pt, to.pt, 'pt');
  replaceQuotedLiteral(from.spt, to.spt, 'spt');

  const rep = (key, re, replFn) => {
    s = s.replace(re, (...args) => { counts[key]++; return replFn(...args); });
  };
  if (from.gateCount != null && to.gateCount != null && from.gateCount !== to.gateCount) {
    const o = escapeRe(String(from.gateCount)); const n = String(to.gateCount);
    rep('gateCount', new RegExp(`(Object\\.keys\\((?:FP|M)\\.GATE_ARM_CODES\\)\\.length\\s*,\\s*)${o}\\b`, 'g'), (m, a) => a + n);
    rep('gateCount', new RegExp(`(Object\\.keys\\((?:FP|M)\\.GATE_ARM_CODES\\)\\.length\\s*===\\s*)${o}\\b`, 'g'), (m, a) => a + n);
  }
  if (from.activationOnlyCount != null && to.activationOnlyCount != null && from.activationOnlyCount !== to.activationOnlyCount) {
    const o = escapeRe(String(from.activationOnlyCount)); const n = String(to.activationOnlyCount);
    rep('activationOnly', new RegExp(`(ACTIVATION_ONLY_ARM_CODES\\.size\\s*,\\s*)${o}\\b`, 'g'), (m, a) => a + n);
    rep('activationOnly', new RegExp(`(ACTIVATION_ONLY_ARM_CODES\\.size\\s*===\\s*)${o}\\b`, 'g'), (m, a) => a + n);
  }
  if (from.gateRows != null && to.gateRows != null && from.gateRows !== to.gateRows) {
    const o = escapeRe(String(from.gateRows)); const n = String(to.gateRows);
    rep('gateRows', new RegExp(`(\\br0?\\.gates\\.length\\s*,\\s*)${o}\\b`, 'g'), (m, a) => a + n);
    rep('gateRows', new RegExp(`(\\br0?\\.gates\\.length\\s*===\\s*)${o}\\b`, 'g'), (m, a) => a + n);
    rep('gateRows', new RegExp(`(\\[r\\.gates\\.length,\\s*r\\.gates\\.filter\\([^\\]]*\\)\\.length\\],\\s*\\[)${o}(,\\s*0\\])`, 'g'), (m, a, b) => a + n + (b || ', 0]'));
    rep('gateRows', new RegExp(`(\\bids\\.length\\s*,\\s*)${o}\\b`, 'g'), (m, a) => a + n);
    rep('gateRows', new RegExp(`(\\bmissing\\.gates\\.length\\s*,\\s*)${o}\\b`, 'g'), (m, a) => a + n);
    rep('gateRows', new RegExp(`(\\bkeep\\.gates\\.length\\s*,\\s*)${o}\\b`, 'g'), (m, a) => a + n);
    rep('gateRows', new RegExp(`(\\bhit\\.gates\\.length\\s*,\\s*)${o}\\b`, 'g'), (m, a) => a + n);
  }
  if (from.firstGateArm && to.firstGateArm && from.firstGateArm !== to.firstGateArm) {
    const o = escapeRe(from.firstGateArm), n = to.firstGateArm;
    rep('gateArmFront', new RegExp(`(Object\\.keys\\((?:FP|M)\\.GATE_ARM_CODES\\)\\[0\\]\\s*(?:===|,)\\s*['"])${o}(['"])`, 'g'), (m, a, b) => a + n + b);
    rep('gateArmFront', new RegExp(`(\\br(?:0)?\\.gates\\[0\\]\\.id\\s*(?:===|,)\\s*['"])${o}(['"])`, 'g'), (m, a, b) => a + n + b);
    rep('gateArmFront', new RegExp(`(\\[\\.\\.\\.FP\\.ACTIVATION_ONLY_ARM_CODES\\]\\[0\\]\\s*(?:===|,)\\s*['"])${o}(['"])`, 'g'), (m, a, b) => a + n + b);
  }
  if (from.templateV != null && to.templateV != null && from.templateV !== to.templateV) {
    const oldTok = `experiment_signals.js?v=${from.templateV}`;
    const newTok = `experiment_signals.js?v=${to.templateV}`;
    const parts = s.split(oldTok);
    if (parts.length > 1) { counts.templateV += parts.length - 1; s = parts.join(newTok); }
  }
  return { text: s, counts };
}

function listTestFiles(repoRoot, { legacy = false } = {}) {
  // cleanup phase 2：旧 JS 测试已归档 legacy/js/test/（冻结 oracle）；默认只扫保留在 test/ 的测试，
  // 需要更新归档测试锁时显式 --legacy（推荐在 legacy-js-final-20261225 tag 下操作）。
  const dir = legacy ? path.join(repoRoot, 'legacy', 'js', 'test') : path.join(repoRoot, 'test');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^_test_.*\.cjs$/.test(f)).sort().map((f) => path.join(dir, f));
}

function syncTestLocks({ repoRoot, from, to, dryRun = false, only = null, legacy = false }) {
  const files = listTestFiles(repoRoot, { legacy }).filter((f) => !SYNC_SKIP_FILES.has(path.basename(f))).filter((f) => !only || only.includes(path.basename(f)));
  const changedFiles = [];
  const totals = { fp: 0, pt: 0, spt: 0, gateCount: 0, activationOnly: 0, gateRows: 0, gateArmFront: 0, templateV: 0 };
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const r = rewriteTestText(text, from, to);
    const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
    if (!total) continue;
    for (const k of Object.keys(totals)) totals[k] += r.counts[k];
    changedFiles.push({ file: path.relative(repoRoot, f), counts: r.counts });
    if (!dryRun) fs.writeFileSync(f, r.text);
  }
  return { changedFiles, totals, filesScanned: files.length };
}

function parseArgs(argv) {
  const out = {
    dryRun: false, check: false, baseRef: 'HEAD', legacy: false,
    root: path.resolve(__dirname, '..', '..', '..'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--legacy') out.legacy = true;
    else if (a === '--check') out.check = true;
    else if (a === '--base-ref') out.baseRef = argv[++i];
    else if (a === '--root') out.root = path.resolve(argv[++i]);
    else if (a === '--from-fp') out.fromFp = argv[++i];
    else if (a === '--from-pt') out.fromPt = argv[++i];
    else if (a === '--from-spt') out.fromSpt = argv[++i];
    else if (a === '--from-gate-count') out.fromGateCount = Number(argv[++i]);
    else if (a === '--from-activation-only') out.fromActivationOnly = Number(argv[++i]);
    else if (a === '--from-gate-rows') out.fromGateRows = Number(argv[++i]);
    else if (a === '--from-template-v') out.fromTemplateV = Number(argv[++i]);
    else if (a === '--only') out.only = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function usage() {
  return [
    '用法: node sync-test-locks.cjs [--dry-run] [--check] [--base-ref HEAD] [--root <repo>] [--legacy]',
    '  [--from-fp FPxxx --from-pt PTxxx --from-spt SPTx]',
    '  [--from-gate-count N --from-activation-only N --from-gate-rows N --from-template-v N]',
    '  --legacy: 扫 legacy/js/test/（冻结旧 JS oracle；缺省只扫 test/）',
  ].join('\n');
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(usage()); return; }
  const to = computeRuntimeVersions(args.root);
  let from;
  try {
    from = parseGitVersions(args.root, args.baseRef);
  } catch (e) {
    throw new Error(`读取基线版本失败（${args.baseRef}）：${e.message}`);
  }
  if (args.fromFp != null) from.fp = args.fromFp;
  if (args.fromPt != null) from.pt = args.fromPt;
  if (args.fromSpt != null) from.spt = args.fromSpt;
  if (args.fromGateCount != null) from.gateCount = args.fromGateCount;
  if (args.fromActivationOnly != null) from.activationOnlyCount = args.fromActivationOnly;
  if (args.fromGateRows != null) from.gateRows = args.fromGateRows;
  if (args.fromTemplateV != null) from.templateV = args.fromTemplateV;
  const res = syncTestLocks({ repoRoot: args.root, from, to, dryRun: args.dryRun || args.check, only: args.only, legacy: args.legacy });
  const payload = {
    ok: true, dryRun: args.dryRun || args.check, check: args.check,
    baseRef: args.baseRef, from, to,
    changedFileCount: res.changedFiles.length, filesScanned: res.filesScanned,
    totals: res.totals, changedFiles: res.changedFiles,
  };
  console.log(JSON.stringify(payload, null, 2));
  if (args.check && res.changedFiles.length) process.exitCode = 1;
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(`SYNC_TEST_LOCKS_ERROR ${e.message}`); process.exitCode = 2; }
}

module.exports = {
  SRC_PATHS, parseSourceVersions, parseGitVersions, computeRuntimeVersions,
  rewriteTestText, syncTestLocks, listTestFiles, parseArgs, usage,
};
