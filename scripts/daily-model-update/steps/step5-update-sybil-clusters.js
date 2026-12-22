/**
 * Step 5 — sybil 大簇名单例行更新（182；2026-12-22 用户裁定嵌入例行更新流程）
 *
 * 依赖过去 14 天数据：重扫 wss_price_ticks → copy-trade-pairs.json.gz（days=14）→
 * build-sybil-clusters.cjs --commit（默认 edgeMode=and：同步卖比 ∧ 等额镜像比双高）
 * → config/rosters/sybil-clusters.json → 自动 git commit/push。
 *
 * 顺序：STEPS = ['step3','step4','step5']（step5 与 step3/4 数据无依赖；放最后避免抢资源，
 * 且 step3/4 失败时不写名单）。两段子进程都继承 cron wrapper 的 NODE_OPTIONS=12288，
 * 命令里也显式带同值双保险（scan 14 天 ticks 内存数 GB）。
 *
 * 不碰 copy-wallet-roster：scan 不带 --commit（只写 pair 缓存），copy 名单维护仍人工裁定。
 *
 * git 写入（182 例外：仅本步 commit 并 push config/rosters/sybil-clusters.json）：
 *   - 名单有变化才 commit；无变化不产生提交。
 *   - 若本地领先 origin/main（上次 push 失败遗留），补 push；push 失败先 pull --rebase
 *     再重试一次，仍失败则 throw（run-daily fail，下轮续跑补推）。
 *   - 下一轮 run-daily 起首 git pull --rebase：上轮名单改动已提交推送，工作树干净。
 *   - 引擎进程加载名单是启动静态快照：例行更新不重启进程，新名单在下次重启实验时生效。
 *
 * 输出解析在 ../lib/parse.js（协议正则单一真相源，fixture 单测覆盖）。
 */
'use strict';

const { execSync } = require('child_process');
const path = require('path');
const db = require('../lib/db');
const { parseSybilScanRun, parseSybilBuildRun } = require('../lib/parse');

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

  const buildCmd = `cd ${REPO_ROOT} && ${NODE} scripts/build-sybil-clusters.cjs --commit`;
  const buildOut = execSync(buildCmd, {
    encoding: 'utf8', timeout: 600000, maxBuffer: MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const build = parseSybilBuildRun(buildOut);
  if (build.clusters == null || build.wallets == null || build.written_wallets == null) {
    throw new Error(`step5: build 输出解析失败（clusters/wallets=null，build-sybil-clusters 输出格式漂移？tail:\n${buildOut.slice(-500)}`);
  }
  console.log(`[step5] build 完成: ${build.clusters} 簇 + ${build.distributors} 分发号 / ${build.wallets} 钱包（edgeMode=${build.edge_mode}，一档 ${build.tier1_edges} 边 / 二档 ${build.tier2_edges} 边）`);

  // git：名单有变化 → commit；有未推提交 → push（失败 rebase 重试一次）
  let rosterChanged = false, committed = false, pushed = false;
  const status = git(`status --porcelain -- ${ROSTER_REL}`);
  if (status) {
    rosterChanged = true;
    const msg = `chore(daily): sybil 簇名单例行更新（14天重扫：${build.clusters}簇+${build.distributors}分发号/${build.wallets}钱包；edgeMode=${build.edge_mode}）`;
    git(`add ${ROSTER_REL}`);
    git(`commit -m ${JSON.stringify(msg)}`);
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
        throw new Error(`step5: 名单已更新但 git push 失败（committed=${committed}）：${(e2.stdout || e2.stderr || e2.message || '').toString().trim().slice(0, 300)}`);
      }
    }
    console.log(`[step5] 已推送 main（ahead=${ahead}）`);
  }

  const stats = {
    days: 14,
    ...scan,
    // build 字段平铺（step5 页面/API 直接读）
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
    scan_tail: scanOut.split('\n').slice(-8).join('\n').slice(-800),
    build_tail: buildOut.split('\n').slice(-10).join('\n').slice(-1000),
    done: true,
  };
  await db.writeMetrics(iteration.id, db.METRIC_KEYS.step5, stats);
  console.log(`[step5] 统计: 簇=${build.clusters} 分发号=${build.distributors} 钱包=${build.wallets} pairs=${scan.pairs} changed=${rosterChanged} pushed=${pushed}`);
}

module.exports = { run };
