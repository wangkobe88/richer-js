/**
 * sybil 名单构建/例行更新的纯函数工具（零 DB 零网络；build-sybil-clusters.cjs 与
 * daily-model-update step5 / 单测共享）：
 *   - semanticRosterKey：语义指纹（忽略 generatedAt 等时间戳；参数+簇+分发号+钱包并集）
 *   - withStableGeneratedAt：语义未变时保留旧 generatedAt（避免「内容不变却每天新 commit」）
 *   - diffRosters：新旧名单语义差异统计（added/removed 钱包、簇/分发号数、churn%）
 *   - checkSanityGate：自动 commit/push 前的规模/相对变动/一致性闸门
 */
'use strict';

function semanticRosterKey(obj) {
  if (!obj || typeof obj !== 'object') return '';
  return JSON.stringify({
    params: obj.params || null,
    clusters: obj.clusters || null,
    distributors: obj.distributors || null,
    wallets: obj.wallets || null,
  });
}

/** 语义未变 → 沿用 prev.generatedAt（文件字节稳定）；否则用 nowIso */
function withStableGeneratedAt(prev, next, nowIso) {
  const same = prev && next && semanticRosterKey(prev) === semanticRosterKey(next) && prev.generatedAt;
  return { ...next, generatedAt: same ? prev.generatedAt : nowIso };
}

function walletSet(obj) {
  return new Set(Array.isArray(obj && obj.wallets) ? obj.wallets.map(w => String(w).toLowerCase()) : []);
}

function diffRosters(prev, next) {
  const pw = walletSet(prev), nw = walletSet(next);
  const added = [...nw].filter(w => !pw.has(w));
  const removed = [...pw].filter(w => !nw.has(w));
  const prevWalletCount = pw.size;
  const walletChurnPct = prevWalletCount > 0
    ? Math.round(((added.length + removed.length) / prevWalletCount) * 1000) / 10
    : null;
  const pc = Array.isArray(prev && prev.clusters) ? prev.clusters.length : null;
  const nc = Array.isArray(next && next.clusters) ? next.clusters.length : null;
  const pd = Array.isArray(prev && prev.distributors) ? prev.distributors.length : null;
  const nd = Array.isArray(next && next.distributors) ? next.distributors.length : null;
  const clusterDelta = (pc != null && nc != null) ? nc - pc : null;
  const distributorDelta = (pd != null && nd != null) ? nd - pd : null;
  const clusterChurnPct = (pc != null && nc != null && pc > 0)
    ? Math.round((Math.abs(clusterDelta) / pc) * 1000) / 10
    : null;
  return {
    semantic_changed: !prev || semanticRosterKey(prev) !== semanticRosterKey(next),
    added_wallets: added.length,
    removed_wallets: removed.length,
    wallet_churn_pct: walletChurnPct,
    prev_wallets: prevWalletCount,
    next_wallets: nw.size,
    cluster_delta: clusterDelta,
    cluster_churn_pct: clusterChurnPct,
    distributor_delta: distributorDelta,
    added_wallet_sample: added.slice(0, 10),
    removed_wallet_sample: removed.slice(0, 10),
  };
}

const DEFAULT_SANITY_LIMITS = Object.freeze({
  minClusters: 20,
  minWallets: 200,
  minTier1Edges: 50,
  maxWalletChurnPct: 50,
  maxClusterChurnPct: 50,
});

/** 自动推送前闸门：空/异常小、相对上版巨幅变动、build 输出与落盘文件一致性 */
function checkSanityGate({ prev, next, scan, build, limits } = {}) {
  const L = { ...DEFAULT_SANITY_LIMITS, ...(limits || {}) };
  const reasons = [];
  if (!next || !Array.isArray(next.wallets) || !Array.isArray(next.clusters)) {
    reasons.push('roster 文件 schema 不符（缺 wallets/clusters 数组）');
    return { ok: false, reasons, diff: null };
  }
  const walletN = next.wallets.length;
  const clusterN = next.clusters.length;
  const distN = Array.isArray(next.distributors) ? next.distributors.length : 0;
  if (clusterN < L.minClusters) reasons.push(`簇数 ${clusterN} < 下限 ${L.minClusters}`);
  if (walletN < L.minWallets) reasons.push(`钱包数 ${walletN} < 下限 ${L.minWallets}`);
  if (build) {
    if (build.written_wallets != null && build.written_wallets !== walletN) {
      reasons.push(`build 写出钱包数 ${build.written_wallets} ≠ 文件 ${walletN}`);
    }
    if (build.written_clusters != null && build.written_clusters !== clusterN) {
      reasons.push(`build 写出簇数 ${build.written_clusters} ≠ 文件 ${clusterN}`);
    }
    if (build.tier1_edges != null && build.tier1_edges < L.minTier1Edges) {
      reasons.push(`一档强边 ${build.tier1_edges} < 下限 ${L.minTier1Edges}`);
    }
    if (build.source_days != null && build.source_days !== 14) {
      reasons.push(`sourceDays ${build.source_days} ≠ 14（仅允许过去 14 天窗）`);
    }
  }
  if (scan) {
    if (scan.pairs != null && scan.pairs <= 0) reasons.push('scan pairs <= 0');
    if (scan.rows_memory != null && scan.rows_memory <= 0) reasons.push('scan rows_memory <= 0');
  }
  const diff = diffRosters(prev, next);
  if (prev && diff.wallet_churn_pct != null && diff.wallet_churn_pct > L.maxWalletChurnPct) {
    reasons.push(`钱包变动 ${diff.wallet_churn_pct}% > 上限 ${L.maxWalletChurnPct}%`);
  }
  if (prev && diff.cluster_churn_pct != null && diff.cluster_churn_pct > L.maxClusterChurnPct) {
    reasons.push(`簇数变动 ${diff.cluster_churn_pct}% > 上限 ${L.maxClusterChurnPct}%`);
  }
  return { ok: reasons.length === 0, reasons, diff, limits: L, counts: { clusters: clusterN, distributors: distN, wallets: walletN } };
}

module.exports = {
  semanticRosterKey, withStableGeneratedAt, diffRosters, checkSanityGate, DEFAULT_SANITY_LIMITS,
};
