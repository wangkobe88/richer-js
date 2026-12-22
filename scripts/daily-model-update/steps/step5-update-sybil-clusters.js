/**
 * Step 5 — sybil 大簇名单例行更新（182；2026-12-22 用户裁定嵌入例行更新流程）
 *
 * 依赖过去 14 天数据：重扫 wss_price_ticks → copy-trade-pairs.json.gz（days=14）→
 * build-sybil-clusters.cjs --commit（默认 edgeMode=and：同步卖比 ∧ 等额镜像比双高）
 * → config/rosters/sybil-clusters.json → 语义有变化才 git commit/push。
 *
 * 安全闸门（2026-12-22 skeptic revise 修订）：
 *   - 语义 diff 判定「是否变化」：忽略 generatedAt（build 脚本本身语义未变时保留旧
 *     generatedAt；这里再按 semanticRosterKey 兜底）——语义不变不 commit / 不 push；
 *   - sanity gate：空/异常小名单、相对上一版权重变动 >50%、build 输出与落盘文件
 *     计数不符、sourceDays≠14、一档强边过少 → 回滚文件、fail-loud 不推送；
 *   - commit 只含目标路径（`git commit -m <msg> -- config/rosters/sybil-clusters.json`）；
 *   - push 失败 pull --rebase 重试一次；rebase 失败主动 `git rebase --abort` 防遗留 rebase 态。
 * 不碰 copy-wallet-roster：scan 不带 --commit（只写 pair 缓存）。
 * 引擎进程加载名单是启动静态快照：例行更新不重启进程，新名单在下次重启实验时生效。
 *
 * 输出解析在 ../lib/parse.js（协议正则单一真相源，fixture 单测覆盖）；
 * 纯函数 diff/sanity 在 scripts/shared/sybil-roster-utils.cjs（单测覆盖）。
 */
'use strict';

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const db = require('../lib/db');
const { parseSybilScanRun, parseSybilBuildRun } = require('../lib/parse');
const { diffRosters, checkSanityGate } = require('../../shared/sybil-roster-utils.cjs');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const NODE = process.execPath;
const TIMEOUT_MS = 1800000; // 单命令 30min（14 天 scan 实测 ~4min；网络抖动余量）
const MAX_BUFFER = 32 * 1024 * 1024;
const ROSTER_REL = 'config/rosters/sybil-clusters.json';

function git(args) {
  return execSync(`cd ${REPO_ROOT} && git ${args}`, {
    encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function readRosterFromHead() {
  try {
    const raw = git(`show HEAD:${ROSTER_REL}`);
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function restoreRosterFile() {
  try { git(`checkout -- ${ROSTER_REL}`); } catch (e) { /* best-effort */ }
}

async function run(iteration) {
  console.log('[step5] 14 天 pair 重扫 + sybil 大簇名单重建（edgeMode=and 双高判据）');

  const scanCmd = `cd ${REPO_ROOT} && NODE_OPTIONS=--max-old-space-size=12288 ${NODE} scripts/scan-copy-trade-clusters.cjs --days 14`;
  const scanOut = execSync(scanCmd, {
    encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const scan = parseSybilScanRun(scanOut);
  if (scan.pairs == null || scan.rows_memory == null) {
    throw new Error(`step5: scan 输出解析失败（pairs/rows_memory=null，scan-copy-trade-clusters 输出格式漂移？tail:\n${scanOut.slice(-500)}`);
  }
  console.log(`[step5] scan 完成: DB ${scan.rows_db} 行 → 内存 ${scan.rows_memory} 行 / 活跃钱包 ${scan.active_wallets} / pair ${scan.pairs}`);

  const prevRoster = readRosterFromHead();
  const buildCmd = `cd ${REPO_ROOT} && ${NODE} scripts/build-sybil-clusters.cjs --commit`;
  let buildOut;
  try {
    buildOut = execSync(buildCmd, {
      encoding: 'utf8', timeout: 600000, maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    restoreRosterFile();
    throw e;
  }
  const build = parseSybilBuildRun(buildOut);
  if (build.clusters == null || build.wallets == null || build.written_wallets == null) {
    restoreRosterFile();
    throw new Error(`step5: build 输出解析失败（clusters/wallets=null，build-sybil-clusters 输出格式漂移？tail:\n${buildOut.slice(-500)}`);
  }
  console.log(`[step5] build 完成: ${build.clusters} 簇 + ${build.distributors} 分发号 / ${build.wallets} 钱包（edgeMode=${build.edge_mode}，一档 ${build.tier1_edges} 边 / 二档 ${build.tier2_edges} 边）`);

  let nextRoster = null;
  try { nextRoster = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ROSTER_REL), 'utf8')); } catch (e) { nextRoster = null; }

  // sanity gate（异常数据绝不自动 commit/push；恢复文件并 fail-loud）
  const gate = checkSanityGate({ prev: prevRoster, next: nextRoster, scan, build });
  if (!gate.ok) {
    restoreRosterFile();
    throw new Error(`step5: 名单 sanity gate 拒绝自动提交：${gate.reasons.join('；')}`);
  }
  const diff = gate.diff;
  console.log(`[step5] 语义 diff: changed=${diff.semantic_changed} 钱包 +${diff.added_wallets}/-${diff.removed_wallets}（churn ${diff.wallet_churn_pct ?? 'n/a'}%）簇 Δ${diff.cluster_delta ?? 'n/a'} 分发号 Δ${diff.distributor_delta ?? 'n/a'}`);

  // git：仅语义有变化才 commit；commit 只收窄到目标路径
  let rosterChanged = false, committed = false, pushed = false;
  if (!diff.semantic_changed) {
    // 兜底：若仅时间戳/空白导致工作树改动，恢复文件保持干净
    if (git(`status --porcelain -- ${ROSTER_REL}`)) restoreRosterFile();
  } else {
    rosterChanged = true;
    const msg = `chore(daily): sybil 簇名单例行更新（14天重扫：${build.clusters}簇+${build.distributors}分发号/${build.wallets}钱包；+${diff.added_wallets}/-${diff.removed_wallets} 钱包；edgeMode=${build.edge_mode}）`;
    git(`add ${ROSTER_REL}`);
    git(`commit -m ${JSON.stringify(msg)} -- ${ROSTER_REL}`);
    committed = true;
    console.log(`[step5] 已提交 ${ROSTER_REL}: ${msg}`);
  }
  const ahead = parseInt(git('rev-list --count origin/main..HEAD') || '0', 10);
  if (ahead > 0) {
    try {
      git('push origin main');
      pushed = true;
    } catch (e1) {
      try {
        git('pull --rebase origin main');
        git('push origin main');
        pushed = true;
      } catch (e2) {
        try { git('rebase --abort'); } catch (e3) { /* 无 rebase 态 */ }
        throw new Error(`step5: 名单已更新但 git push 失败（committed=${committed}；已尝试 rebase --abort 恢复）：${(e2.stdout || e2.stderr || e2.message || '').toString().trim().slice(0, 300)}`);
      }
    }
    console.log(`[step5] 已推送 main（ahead=${ahead}）`);
  }

  const stats = {
    days: 14,
    ...scan,
    edge_mode: build.edge_mode,
    tier1_edges: build.tier1_edges,
    tier2_edges: build.tier2_edges,
    distributions: build.distributors,
    clusters: build.clusters,
    wallets: build.wallets,
    written_clusters: build.written_clusters,
    written_distributors: build.written_distributors,
    written_wallets: build.written_wallets,
    roster_changed: rosterChanged,
    committed,
    pushed,
    semantic_diff: diff,
    sanity_gate: { ok: gate.ok, limits: gate.limits },
    roster_generated_at: nextRoster && nextRoster.generatedAt ? nextRoster.generatedAt : null,
    scan_tail: scanOut.split('\n').slice(-8).join('\n').slice(-800),
    build_tail: buildOut.split('\n').slice(-10).join('\n').slice(-1000),
    done: true,
  };
  await db.writeMetrics(iteration.id, db.METRIC_KEYS.step5, stats);
  console.log(`[step5] 统计: 簇=${build.clusters} 分发号=${build.distributors} 钱包=${build.wallets} pairs=${scan.pairs} changed=${rosterChanged} pushed=${pushed}`);
}

module.exports = { run };
