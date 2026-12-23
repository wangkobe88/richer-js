#!/usr/bin/env node
'use strict';
/**
 * 每日策略闭环：五窗基线摘要 + 全因子阈值扫描（182 跑，只读）。
 *
 * 用法（在 182 工作树内，service key）：
 *   node plugins/strategy-loop/scripts/analyze-windows.cjs all \
 *     --ids <w0Id>,<w1Id>,<w2Id>,<w3Id>,<w4Id> --keys w0,w1,w2,w3,w4 --out analysis.json
 *   或 summary / scan 单独跑；--config 读取项目配置中的 run.analysis 默认参数。
 *
 * 输出包含：
 *   - baseline：总体胜率 / ROI / 成本 / 净额 / 官方对账
 *   - perWindow / perType（含分窗）
 *   - funnel：BUY 信号数、成交信号数
 *   - weakPointTypes：按阈值标出的胜率 / ROI 不佳类型（供后续因子过滤分析入口）
 *   - factorScan：逐类型全因子阈值扫描候选（DROP/KEEP、逐窗、T1/T2+、top5/大涨误伤、候选级置换 p）
 *
 * 注意：静态扫描只用于提出候选方向，不构成落地依据；最终必须走引擎五窗 A/B。
 * 纯函数（computeStats / scanCandidates / summarizeRounds）可在无 DB 单测中直接 require。
 */
const fs = require('fs');
const path = require('path');

const REPO_ROOT = process.env.RJ_ROOT || path.resolve(__dirname, '..', '..', '..');

const EXCLUDED_KEYS = new Set([
  'gmgnProfiledBuyerPct',
  'highestPriceTimestamp',
  'firstPriceBnb',
  'currentPrice',
]);
const EXCLUDED_PATTERNS = [/^gmgnProfile/i, /^profileSnapshot/i];
// 市场截面观察键（FA 观察版红线：不得进任何交易策略 condition / 门臂；扫描候选一律排除）
const OBSERVATION_ONLY_KEYS = new Set([
  'marketNewbornCount1h', 'marketRocketRate30m', 'marketYoungMeanRet30m', 'marketDeathRate30m', 'marketFlowBsRatio10m',
  'marketBuyBnb10m', 'marketSellBnb10m', 'marketTotalBnb10m', 'marketTradeCount10m',
  'marketActiveWallets10m', 'marketActiveBuyers10m', 'marketActiveSellers10m',
  'marketAvgTradeBnb10m', 'marketBnbPerWallet10m',
]);

// 近期窗口优先（w0 最新 / w1 次新）：策略改进主要服务当前市场，旧窗只作稳健性背景
const DEFAULT_RECENT_WINDOW_KEYS = ['w0', 'w1'];

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function median(arr) {
  const a = [...arr].filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function computeStats(rounds) {
  const n = rounds.length;
  const wins = rounds.filter((r) => r.pnl > 1e-9).length;
  const pnl = rounds.reduce((s, r) => s + (Number(r.pnl) || 0), 0);
  const cost = rounds.reduce((s, r) => s + (Number(r.cost) || 0), 0);
  const rois = rounds.map((r) => (Number.isFinite(r.roiPct) ? r.roiPct : (r.cost > 0 ? (r.pnl / r.cost) * 100 : 0)));
  const winP = rounds.filter((r) => r.pnl > 1e-9).map((r) => r.roiPct);
  const lossP = rounds.filter((r) => r.pnl <= 1e-9).map((r) => r.roiPct);
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  return {
    n,
    wins,
    winRatePct: n ? +(wins / n * 100).toFixed(2) : 0,
    pnlBnb: +pnl.toFixed(6),
    costBnb: +cost.toFixed(6),
    roiPct: cost > 0 ? +(pnl / cost * 100).toFixed(2) : 0,
    medianRoiPct: median(rois) === null ? null : +median(rois).toFixed(2),
    meanRoiPct: mean(rois) === null ? null : +mean(rois).toFixed(2),
    avgWinRoiPct: mean(winP) === null ? null : +mean(winP).toFixed(2),
    avgLossRoiPct: mean(lossP) === null ? null : +mean(lossP).toFixed(2),
  };
}

function flattenFactorSnapshot(meta) {
  const out = {};
  if (!meta || typeof meta !== 'object') return out;
  const tf = meta.trendFactors;
  if (tf && typeof tf === 'object') {
    for (const [k, v] of Object.entries(tf)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
  }
  const snap = meta.pointType && meta.pointType.snapshot;
  if (snap && typeof snap === 'object') {
    for (const [k, v] of Object.entries(snap)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (!(k in out)) out[k] = v;
        else if (out[k] !== v) out[`snap.${k}`] = v;
      }
    }
  }
  return out;
}

function buildTypeStats(rounds, windowKeys, recentKeys = DEFAULT_RECENT_WINDOW_KEYS) {
  const recentSet = new Set(recentKeys);
  const byType = new Map();
  for (const r of rounds) {
    const t = r.type || 'unknown';
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t).push(r);
  }
  const out = [];
  for (const [type, list] of byType) {
    const perWindow = {};
    for (const wk of windowKeys) {
      const sub = list.filter((r) => r.windowKey === wk);
      if (sub.length) perWindow[wk] = computeStats(sub);
    }
    const recentList = list.filter((r) => recentSet.has(r.windowKey));
    const recent = computeStats(recentList);
    out.push({ type, ...computeStats(list), perWindow, recent: { ...recent, windowKeys: recentKeys } });
  }
  out.sort((a, b) => b.pnlBnb - a.pnlBnb);
  return out;
}

function summarizeRounds(rounds, windows, opts = {}) {
  const recentWindowKeys = Array.isArray(opts.recentWindowKeys) && opts.recentWindowKeys.length
    ? opts.recentWindowKeys : DEFAULT_RECENT_WINDOW_KEYS;
  const windowKeys = windows.map((w) => w.key);
  const perWindow = windows.map((w) => {
    const sub = rounds.filter((r) => r.windowKey === w.key);
    return { key: w.key, start: w.start, end: w.end, ...computeStats(sub) };
  });
  const overall = computeStats(rounds);
  const sortedByPnl = [...rounds].sort((a, b) => b.pnl - a.pnl);
  const top5 = sortedByPnl.slice(0, 5);
  const top5Pnl = top5.reduce((s, r) => s + r.pnl, 0);
  const totalPnl = overall.pnlBnb;
  const concentration = {
    top5PnlBnb: +top5Pnl.toFixed(6),
    top5SharePct: Math.abs(totalPnl) > 1e-9 ? +(top5Pnl / totalPnl * 100).toFixed(2) : null,
    top5: top5.map((r) => ({ token: r.token, type: r.type, windowKey: r.windowKey, pnl: +r.pnl.toFixed(6), roiPct: r.roiPct })),
    bigWinnerCount: rounds.filter((r) => r.roiPct >= 100).length,
    graduatedProxyNetBnb: null,
  };
  const tradedTokens = [...new Set(rounds.map((r) => r.token))];
  const bigWinnerTokens = [...new Set(rounds.filter((r) => r.roiPct >= 100).map((r) => r.token))];
  const weakCfg = opts.weakPointType || {};
  const minRounds = num(weakCfg.minRounds) ?? 12;
  const minRecentRounds = num(weakCfg.minRecentRounds) ?? 6;
  const roiBelow = num(weakCfg.roiPctBelow) ?? 15;
  const winRateBelow = num(weakCfg.winRateBelow) ?? 30;
  const byType = buildTypeStats(rounds, windowKeys, recentWindowKeys);
  const weakPointTypes = byType
    .map((t) => {
      const recent = t.recent || computeStats([]);
      const recentWeak = recent.n >= minRecentRounds && (recent.roiPct < roiBelow || recent.winRatePct < winRateBelow);
      const overallWeak = t.n >= minRounds && (t.roiPct < roiBelow || t.winRatePct < winRateBelow || t.pnlBnb < 0);
      if (!overallWeak && !recentWeak) return null;
      const reasons = [];
      if (t.n >= minRounds && t.roiPct < roiBelow) reasons.push(`roiPct ${t.roiPct} < ${roiBelow}`);
      if (t.n >= minRounds && t.winRatePct < winRateBelow) reasons.push(`winRatePct ${t.winRatePct} < ${winRateBelow}`);
      if (t.n >= minRounds && t.pnlBnb < 0) reasons.push(`pnlBnb ${t.pnlBnb} < 0`);
      if (recentWeak) {
        if (recent.roiPct < roiBelow) reasons.push(`recent(${recentWindowKeys.join('/')}) roiPct ${recent.roiPct} < ${roiBelow}`);
        if (recent.winRatePct < winRateBelow) reasons.push(`recent(${recentWindowKeys.join('/')}) winRatePct ${recent.winRatePct} < ${winRateBelow}`);
      }
      return {
        type: t.type, n: t.n, winRatePct: t.winRatePct, roiPct: t.roiPct, pnlBnb: t.pnlBnb,
        recent: { n: recent.n, winRatePct: recent.winRatePct, roiPct: recent.roiPct, pnlBnb: recent.pnlBnb },
        recentWeak,
        reasons,
        perWindow: t.perWindow,
      };
    })
    .filter(Boolean)
    // 近期窗口优先：近期样本足够的弱类型排前，同组内按近期 ROI 升序
    .sort((a, b) => {
      const ar = a.recent.n >= minRecentRounds ? 0 : 1;
      const br = b.recent.n >= minRecentRounds ? 0 : 1;
      if (ar !== br) return ar - br;
      return (a.recent.n >= minRecentRounds ? a.recent.roiPct - b.recent.roiPct : a.roiPct - b.roiPct);
    });
  return {
    overall, perWindow, byType, concentration, tradedTokens, bigWinnerTokens, weakPointTypes,
    recentWindowKeys,
  };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)));
  return sorted[idx];
}

function rateStats(rounds) {
  return computeStats(rounds);
}

function candidateKey(k, side, t) {
  return `${k}|${side}|${t}`;
}

function evaluateMask(rounds, key, side, t, baseStats, top5Ids, bigWinnerIds, opts = {}) {
  const recentWindowKeys = Array.isArray(opts.recentWindowKeys) && opts.recentWindowKeys.length
    ? opts.recentWindowKeys : DEFAULT_RECENT_WINDOW_KEYS;
  const drop = [];
  const keep = [];
  for (const r of rounds) {
    const v = r.factors ? r.factors[key] : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const hit = side === 'low' ? v <= t : v >= t;
    if (hit) drop.push(r); else keep.push(r);
  }
  if (!drop.length || !keep.length) return null;
  const ds = computeStats(drop);
  const ks = computeStats(keep);
  const deltaRoiPt = +(ks.roiPct - baseStats.roiPct).toFixed(2);
  const windowMap = new Map();
  for (const r of drop) {
    if (!windowMap.has(r.windowKey)) windowMap.set(r.windowKey, []);
    windowMap.get(r.windowKey).push(r);
  }
  const windowDrop = [...windowMap.entries()].map(([windowKey, list]) => {
    const st = computeStats(list);
    const winRound = rounds.filter((r) => r.windowKey === windowKey);
    return { windowKey, n: st.n, winRatePct: st.winRatePct, roiPct: st.roiPct, pnlBnb: st.pnlBnb, baselineRoiPct: computeStats(winRound).roiPct };
  });
  const windowsDropNegative = windowDrop.filter((w) => w.pnlBnb < 0).length;
  // 近期窗口优先：单独统计 w0/w1 的 DROP/KEEP 与基线，作为候选排序主权重
  const recentSet = new Set(recentWindowKeys);
  const recentAll = rounds.filter((r) => recentSet.has(r.windowKey));
  const recentDrop = drop.filter((r) => recentSet.has(r.windowKey));
  const recentKeep = keep.filter((r) => recentSet.has(r.windowKey));
  const recentBase = recentAll.length ? computeStats(recentAll) : null;
  const recentDropStats = recentDrop.length ? computeStats(recentDrop) : null;
  const recentKeepStats = recentKeep.length ? computeStats(recentKeep) : null;
  const recentDeltaRoiPt = (recentKeepStats && recentBase) ? +(recentKeepStats.roiPct - recentBase.roiPct).toFixed(2) : null;
  const recentWindowsDropNegative = recentWindowKeys.filter((wk) => {
    const inWin = recentDrop.filter((r) => r.windowKey === wk);
    return inWin.length > 0 && computeStats(inWin).pnlBnb < 0;
  }).length;
  const t1 = drop.filter((r) => r.ordinal === 1);
  const t2 = drop.filter((r) => r.ordinal > 1);
  const top5Drop = drop.filter((r) => top5Ids.has(r.signalId)).length;
  const bigWinnerDrop = drop.filter((r) => bigWinnerIds.has(r.signalId)).length;
  const recentBoost = recentDeltaRoiPt != null ? recentDeltaRoiPt * 2 : 0;
  return {
    key, side, threshold: t,
    drop: { ...ds, dropN: ds.n },
    keep: ks,
    deltaRoiPt,
    windowsDropNegative,
    windowsWithDrop: windowDrop.length,
    windowDrop,
    recent: {
      windowKeys: recentWindowKeys,
      nRounds: recentAll.length,
      baseline: recentBase,
      drop: recentDropStats ? { ...recentDropStats, dropN: recentDrop.length } : null,
      keep: recentKeepStats,
      deltaRoiPt: recentDeltaRoiPt,
      dropN: recentDrop.length,
      keepN: recentKeep.length,
      windowsDropNegative: recentWindowsDropNegative,
    },
    t1Drop: t1.length ? computeStats(t1) : null,
    t2Drop: t2.length ? computeStats(t2) : null,
    top5Drop,
    bigWinnerDrop,
    score: +(deltaRoiPt + recentBoost + windowsDropNegative * 0.5 - top5Drop * 100 - bigWinnerDrop * 5).toFixed(4),
  };
}

// ── 快速掩码评估（与 evaluateMask 语义/数值逐位一致，仅消除 per-mask 重复过滤与 computeStats 重算）──
function statsFromMeta(metas, idxList) {
  const n = idxList.length;
  if (!n) {
    return { n: 0, wins: 0, winRatePct: 0, pnlBnb: 0, costBnb: 0, roiPct: 0, medianRoiPct: null, meanRoiPct: null, avgWinRoiPct: null, avgLossRoiPct: null };
  }
  let wins = 0, pnl = 0, cost = 0, winSum = 0, winN = 0, lossSum = 0, lossN = 0;
  const rois = new Array(n);
  for (let j = 0; j < n; j++) {
    const m = metas[idxList[j]];
    wins += m.win ? 1 : 0;
    pnl += m.pnl;
    cost += m.cost;
    rois[j] = m.roiPct;
    if (m.win) { winSum += m.rawRoiPct; winN++; } else { lossSum += m.rawRoiPct; lossN++; }
  }
  const sorted = rois.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  let med = null;
  if (sorted.length) {
    const mid = Math.floor(sorted.length / 2);
    med = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  const meanRoi = rois.reduce((a, x) => a + x, 0) / n;
  return {
    n,
    wins,
    winRatePct: +(wins / n * 100).toFixed(2),
    pnlBnb: +pnl.toFixed(6),
    costBnb: +cost.toFixed(6),
    roiPct: cost > 0 ? +(pnl / cost * 100).toFixed(2) : 0,
    medianRoiPct: med === null ? null : +med.toFixed(2),
    meanRoiPct: +meanRoi.toFixed(2),
    avgWinRoiPct: winN ? +(winSum / winN).toFixed(2) : null,
    avgLossRoiPct: lossN ? +(lossSum / lossN).toFixed(2) : null,
  };
}

function prepareMaskContext(rounds, opts, top5Ids, bigWinnerIds) {
  const recentWindowKeys = Array.isArray(opts.recentWindowKeys) && opts.recentWindowKeys.length
    ? opts.recentWindowKeys : DEFAULT_RECENT_WINDOW_KEYS;
  const recentSet = new Set(recentWindowKeys);
  const metas = rounds.map((r) => {
    const cost = Number(r.cost) || 0;
    return {
      r,
      pnl: Number(r.pnl) || 0,
      cost,
      roiPct: Number.isFinite(r.roiPct) ? r.roiPct : (r.cost > 0 ? (r.pnl / r.cost) * 100 : 0),
      rawRoiPct: r.roiPct,
      win: r.pnl > 1e-9,
      isT1: r.ordinal === 1,
      isT2: r.ordinal !== 1 && r.ordinal > 1,
      isTop5: top5Ids.has(r.signalId),
      isBigWinner: bigWinnerIds.has(r.signalId),
      windowKey: r.windowKey,
      recent: recentSet.has(r.windowKey),
    };
  });
  const windowIndices = new Map();
  const recentAllIdx = [];
  for (let i = 0; i < metas.length; i++) {
    const m = metas[i];
    if (!windowIndices.has(m.windowKey)) windowIndices.set(m.windowKey, []);
    windowIndices.get(m.windowKey).push(i);
    if (m.recent) recentAllIdx.push(i);
  }
  const windowBase = new Map();
  for (const [wk, idxs] of windowIndices) windowBase.set(wk, statsFromMeta(metas, idxs));
  const recentBase = recentAllIdx.length ? statsFromMeta(metas, recentAllIdx) : null;
  return { rounds, metas, recentWindowKeys, recentSet, windowBase, recentBase, recentAllCount: recentAllIdx.length, baseStats: statsFromMeta(metas, metas.map((_, i) => i)) };
}

function evaluateMaskFast(ctx, vals, key, side, t) {
  const { metas, recentWindowKeys, windowBase, recentBase, recentAllCount, baseStats } = ctx;
  const drop = [];
  const keep = [];
  const recentDrop = [];
  const recentKeep = [];
  const t1 = [];
  const t2 = [];
  const dropByWindow = new Map();
  const recentDropByWindow = new Map();
  let top5Drop = 0;
  let bigWinnerDrop = 0;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const hit = side === 'low' ? v <= t : v >= t;
    if (hit) {
      drop.push(i);
      const m = metas[i];
      if (m.isTop5) top5Drop++;
      if (m.isBigWinner) bigWinnerDrop++;
      if (m.isT1) t1.push(i);
      else if (m.isT2) t2.push(i);
      if (!dropByWindow.has(m.windowKey)) dropByWindow.set(m.windowKey, []);
      dropByWindow.get(m.windowKey).push(i);
      if (m.recent) {
        recentDrop.push(i);
        if (!recentDropByWindow.has(m.windowKey)) recentDropByWindow.set(m.windowKey, []);
        recentDropByWindow.get(m.windowKey).push(i);
      }
    } else {
      keep.push(i);
      if (metas[i].recent) recentKeep.push(i);
    }
  }
  if (!drop.length || !keep.length) return null;
  const ds = statsFromMeta(metas, drop);
  const ks = statsFromMeta(metas, keep);
  const deltaRoiPt = +(ks.roiPct - baseStats.roiPct).toFixed(2);
  const windowDrop = [];
  for (const [wk, idxs] of dropByWindow) {
    const st = statsFromMeta(metas, idxs);
    const wb = windowBase.get(wk);
    windowDrop.push({ windowKey: wk, n: st.n, winRatePct: st.winRatePct, roiPct: st.roiPct, pnlBnb: st.pnlBnb, baselineRoiPct: wb ? wb.roiPct : undefined });
  }
  const windowsDropNegative = windowDrop.filter((w) => w.pnlBnb < 0).length;
  const recentDropStats = recentDrop.length ? statsFromMeta(metas, recentDrop) : null;
  const recentKeepStats = recentKeep.length ? statsFromMeta(metas, recentKeep) : null;
  const recentDeltaRoiPt = (recentKeepStats && recentBase) ? +(recentKeepStats.roiPct - recentBase.roiPct).toFixed(2) : null;
  let recentWindowsDropNegative = 0;
  for (const wk of recentWindowKeys) {
    const idxs = recentDropByWindow.get(wk);
    if (idxs && idxs.length && statsFromMeta(metas, idxs).pnlBnb < 0) recentWindowsDropNegative++;
  }
  const recentBoost = recentDeltaRoiPt != null ? recentDeltaRoiPt * 2 : 0;
  return {
    key, side, threshold: t,
    drop: { ...ds, dropN: ds.n },
    keep: ks,
    deltaRoiPt,
    windowsDropNegative,
    windowsWithDrop: windowDrop.length,
    windowDrop,
    recent: {
      windowKeys: recentWindowKeys,
      nRounds: recentAllCount,
      baseline: recentBase,
      drop: recentDropStats ? { ...recentDropStats, dropN: recentDrop.length } : null,
      keep: recentKeepStats,
      deltaRoiPt: recentDeltaRoiPt,
      dropN: recentDrop.length,
      keepN: recentKeep.length,
      windowsDropNegative: recentWindowsDropNegative,
    },
    t1Drop: t1.length ? statsFromMeta(metas, t1) : null,
    t2Drop: t2.length ? statsFromMeta(metas, t2) : null,
    top5Drop,
    bigWinnerDrop,
    score: +(deltaRoiPt + recentBoost + windowsDropNegative * 0.5 - top5Drop * 100 - bigWinnerDrop * 5).toFixed(4),
  };
}

function compactScanCandidate(c) {
  if (!c) return null;
  const stat = (x) => x ? {
    n: x.n, wins: x.wins, winRatePct: x.winRatePct, pnlBnb: x.pnlBnb,
    costBnb: x.costBnb, roiPct: x.roiPct, medianRoiPct: x.medianRoiPct, meanRoiPct: x.meanRoiPct,
  } : null;
  return {
    key: c.key,
    side: c.side,
    threshold: c.threshold,
    drop: c.drop ? { ...stat(c.drop), dropN: c.drop.dropN } : null,
    keep: stat(c.keep),
    deltaRoiPt: c.deltaRoiPt,
    windowsDropNegative: c.windowsDropNegative,
    windowsWithDrop: c.windowsWithDrop,
    windowDrop: c.windowDrop,
    recent: c.recent ? {
      windowKeys: c.recent.windowKeys,
      nRounds: c.recent.nRounds,
      baseline: stat(c.recent.baseline),
      drop: c.recent.drop ? { ...stat(c.recent.drop), dropN: c.recent.drop.dropN } : null,
      keep: stat(c.recent.keep),
      deltaRoiPt: c.recent.deltaRoiPt,
      dropN: c.recent.dropN,
      keepN: c.recent.keepN,
      windowsDropNegative: c.recent.windowsDropNegative,
    } : null,
    t1Drop: stat(c.t1Drop),
    t2Drop: stat(c.t2Drop),
    top5Drop: c.top5Drop,
    bigWinnerDrop: c.bigWinnerDrop,
    score: c.score,
    directionEligible: c.deltaRoiPt > 0 && c.drop.pnlBnb < 0,
  };
}

function scanType(roundsAll, opts = {}) {
  const minTypeRounds = opts.minTypeRounds ?? 12;
  const minDrop = opts.minDropRounds ?? 6;
  const minKeep = opts.minKeepRounds ?? 10;
  const maxCandidates = opts.maxCandidatesPerType ?? 25;
  const permutations = opts.permutations ?? 300;
  const permTopN = opts.permutationTopN ?? 10;
  const seed = opts.seed ?? 1;
  const thresholdMode = opts.thresholdMode === 'quantile' ? 'quantile' : 'full';
  const maxThresholdsPerKey = Math.max(11, Number(opts.maxThresholdsPerKey) || 120);
  const rounds = roundsAll.filter((r) => r.factors && Number.isFinite(r.pnl) && r.cost > 0);
  if (rounds.length < minTypeRounds) return null;
  const base = computeStats(rounds);
  const keySet = new Set();
  for (const r of rounds) for (const k of Object.keys(r.factors)) keySet.add(k);
  const allKeysSorted = [...keySet].sort();
  const factorCoverage = {
    totalFactorKeys: allKeysSorted.length,
    scannedKeyCount: 0,
    excludedKeyCount: 0,
    scannedKeys: [],
    excludedFactors: [],
  };
  // 全因子审计：每个因子键（含低覆盖/低方差/布尔键）都必须有记录——红线键列 excludedFactors，
  // 其余可数值化且非常量的键全部进入 factorSummaries（bestLow/bestHigh 覆盖双向最优阈值）。
  const scanEntries = [];
  for (const k of allKeysSorted) {
    const vals = [];
    for (const r of rounds) {
      const v = r.factors[k];
      if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
    }
    const nonNullN = vals.length;
    const coveragePct = rounds.length ? +((nonNullN / rounds.length) * 100).toFixed(1) : 0;
    let excludedReason = null;
    if (EXCLUDED_KEYS.has(k)) excludedReason = 'excluded_key';
    else if (OBSERVATION_ONLY_KEYS.has(k)) excludedReason = 'observation_only';
    else if (EXCLUDED_PATTERNS.some((re) => re.test(k))) excludedReason = 'excluded_pattern';
    if (excludedReason) {
      factorCoverage.excludedFactors.push({ key: k, reason: excludedReason, coveragePct, nonNullN });
      continue;
    }
    if (nonNullN === 0) {
      factorCoverage.excludedFactors.push({ key: k, reason: 'no_finite_values', coveragePct, nonNullN, uniqueValues: 0 });
      continue;
    }
    const uniqCount = new Set(vals).size;
    if (uniqCount < 2) {
      factorCoverage.excludedFactors.push({ key: k, reason: 'constant_value', coveragePct, nonNullN, uniqueValues: uniqCount });
      continue;
    }
    const coverageOk = nonNullN >= 0.7 * rounds.length;
    const uniqueOk = uniqCount >= 6;
    const ineligibleReasons = [];
    if (!coverageOk) ineligibleReasons.push('low_coverage');
    if (!uniqueOk) ineligibleReasons.push('low_variance');
    vals.sort((a, b) => a - b);
    scanEntries.push({
      key: k, vals, coveragePct, nonNullN, uniqueValues: uniqCount,
      eligibleForTopCandidates: coverageOk && uniqueOk, ineligibleReasons,
      bestLow: null, bestHigh: null,
    });
    factorCoverage.scannedKeys.push(k);
  }
  factorCoverage.scannedKeyCount = scanEntries.length;
  factorCoverage.excludedKeyCount = factorCoverage.excludedFactors.length;
  const sortedByPnl = [...rounds].sort((a, b) => b.pnl - a.pnl);
  const top5Ids = new Set(sortedByPnl.slice(0, 5).map((r) => r.signalId));
  const bigWinnerIds = new Set(rounds.filter((r) => r.roiPct >= 100).map((r) => r.signalId));
  const allCandidates = [];
  let masksTested = 0;
  const thSet = [0.08, 0.16, 0.25, 0.34, 0.42, 0.5, 0.58, 0.66, 0.75, 0.84, 0.92];
  const maskCtx = prepareMaskContext(rounds, opts, top5Ids, bigWinnerIds);
  for (const entry of scanEntries) {
    const { key, vals } = entry;
    const valsByRound = rounds.map((r) => (r.factors ? r.factors[key] : undefined));
    let ths;
    if (thresholdMode === 'full') {
      const uniq = [...new Set(vals)];
      if (uniq.length <= maxThresholdsPerKey) ths = uniq;
      else {
        ths = [];
        const n = uniq.length;
        for (let i = 0; i < maxThresholdsPerKey; i++) ths.push(uniq[Math.round(i * (n - 1) / (maxThresholdsPerKey - 1))]);
        ths = [...new Set(ths)];
      }
    } else {
      ths = [...new Set(thSet.map((p) => quantile(vals, p)).filter((x) => x !== null))];
    }
    for (const side of ['low', 'high']) {
      for (const t of ths) {
        masksTested++;
        const c = evaluateMaskFast(maskCtx, valsByRound, key, side, t);
        if (!c) continue;
        const prev = side === 'low' ? entry.bestLow : entry.bestHigh;
        if (!prev || c.score > prev.score || (c.score === prev.score && c.deltaRoiPt > prev.deltaRoiPt)) {
          if (side === 'low') entry.bestLow = c; else entry.bestHigh = c;
        }
        if (!entry.eligibleForTopCandidates) continue;
        if (c.drop.n < minDrop || c.keep.n < minKeep) continue;
        allCandidates.push(c);
      }
    }
  }
  const filtered = allCandidates
    .filter((c) => c.deltaRoiPt > 0 && c.drop.pnlBnb < 0)
    .sort((a, b) => b.score - a.score || b.deltaRoiPt - a.deltaRoiPt);
  const candidateTotalBeforeLimit = filtered.length;
  const topCandidates = filtered.slice(0, maxCandidates);
  // 候选级置换 p 值（只对 topN 做；不是全族 max-stat 校准，结果只作排序参考）
  const rng = mulberry32(seed);
  for (const c of topCandidates.slice(0, permTopN)) {
    let ge = 0;
    const shuffled = rounds.map((r) => ({ ...r }));
    const size = c.drop.n;
    for (let p = 0; p < permutations; p++) {
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const sample = shuffled.slice(0, size);
      const rem = shuffled.slice(size);
      const ks = computeStats(rem);
      const delta = ks.roiPct - base.roiPct;
      if (delta >= c.deltaRoiPt - 1e-9) ge++;
    }
    c.permutationP = +((ge + 1) / (permutations + 1)).toFixed(4);
    c.permutationNote = `候选级置换 ${permutations} 次（全族 max-stat 未校准）`;
  }
  const factorSummaries = scanEntries.map((e) => {
    const bestLow = compactScanCandidate(e.bestLow);
    const bestHigh = compactScanCandidate(e.bestHigh);
    const scoreOf = (c) => (c && Number.isFinite(c.score) ? c.score : null);
    const bestScore = Math.max(scoreOf(bestLow) ?? -Infinity, scoreOf(bestHigh) ?? -Infinity);
    return {
      key: e.key,
      coveragePct: e.coveragePct,
      nonNullN: e.nonNullN,
      uniqueValues: e.uniqueValues,
      eligibleForTopCandidates: e.eligibleForTopCandidates,
      ineligibleReasons: e.ineligibleReasons,
      bestLow,
      bestHigh,
      bestScore: Number.isFinite(bestScore) ? bestScore : null,
    };
  }).sort((a, b) => ((b.bestScore ?? -Infinity) - (a.bestScore ?? -Infinity)) || a.key.localeCompare(b.key));
  return {
    n: rounds.length,
    baseline: base,
    keysScanned: scanEntries.length,
    eligibleKeysCount: scanEntries.filter((e) => e.eligibleForTopCandidates).length,
    masksTested,
    recentWindowKeys: Array.isArray(opts.recentWindowKeys) && opts.recentWindowKeys.length
      ? opts.recentWindowKeys : DEFAULT_RECENT_WINDOW_KEYS,
    factorCoverage,
    factorSummaries,
    candidatesTotalBeforeLimit: candidateTotalBeforeLimit,
    candidatesTruncated: candidateTotalBeforeLimit > topCandidates.length,
    candidates: topCandidates,
  };
}

function loadLedgerText() {
  try {
    const p = path.join(REPO_ROOT, 'docs', '交易策略改进与Case台账.md');
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  } catch (_) { return ''; }
}

function ledgerHint(key, text) {
  if (!text || !key) return { mentions: 0, caution: false };
  let n = 0, caution = false;
  let idx = 0;
  for (;;) {
    const i = text.indexOf(key, idx);
    if (i < 0) break;
    n++;
    const ctx = text.slice(Math.max(0, i - 250), i + key.length + 250);
    if (/已否证|撤回|别重提|不落|已废除|已退役|不建议/.test(ctx)) caution = true;
    idx = i + key.length;
    if (n >= 50) break;
  }
  return { mentions: n, caution };
}

function scanCandidates(rounds, opts = {}) {
  const types = [...new Set(rounds.map((r) => r.type || 'unknown'))];
  const perType = {};
  for (const t of types) {
    const sub = rounds.filter((r) => (r.type || 'unknown') === t);
    const r = scanType(sub, opts);
    if (r) perType[t] = r;
  }
  return { options: { ...opts }, perType };
}

function parseArgs(argv) {
  const out = { cmd: argv[0] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ids') out.ids = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--keys') out.keys = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--config') out.config = argv[++i];
    else if (a === '--min-type-rounds') out.minTypeRounds = Number(argv[++i]);
    else if (a === '--min-drop') out.minDropRounds = Number(argv[++i]);
    else if (a === '--min-keep') out.minKeepRounds = Number(argv[++i]);
    else if (a === '--max-candidates') out.maxCandidatesPerType = Number(argv[++i]);
    else if (a === '--permutations') out.permutations = Number(argv[++i]);
    else if (a === '--perm-top-n') out.permutationTopN = Number(argv[++i]);
    else if (a === '--seed') out.seed = Number(argv[++i]);
    else if (a === '--threshold-mode') out.thresholdMode = argv[++i];
    else if (a === '--max-thresholds-per-key') out.maxThresholdsPerKey = Number(argv[++i]);
    else if (a === '--recent-keys') out.recentWindowKeys = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`未知参数: ${a}`);
  }
  return out;
}

function loadConfigDefaults(configFile) {
  const { loadMergedConfig } = require('./config.cjs');
  return loadMergedConfig({ repoRoot: REPO_ROOT, configFile });
}

async function fetchAll(mk) {
  const out = [];
  let cur = null;
  for (;;) {
    let q = mk();
    if (cur) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(error.message);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.cmd) {
    console.log('用法：node analyze-windows.cjs all|summary|scan --ids id0,id1,... [--keys w0,w1,...] [--out analysis.json]');
    return;
  }
  if (!['all', 'summary', 'scan'].includes(args.cmd)) throw new Error(`未知命令: ${args.cmd}`);
  if (!args.ids || !args.ids.length) throw new Error('--ids 必填');

  require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
  const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
  const { ExperimentStatsService } = require(path.join(REPO_ROOT, 'src/web/services/ExperimentStatsService.js'));
  const { attributeRounds } = require(path.join(REPO_ROOT, 'scripts/tmp-round-pnl.cjs'));
  const db = dbManager.getClient();
  const svc = new ExperimentStatsService();
  const keys = args.keys || args.ids.map((_, i) => `w${i}`);
  if (keys.length !== args.ids.length) throw new Error('--keys 与 --ids 数量不一致');

  const cfg = loadConfigDefaults(args.config);
  const analysisCfg = (cfg.run && cfg.run.analysis) || {};
  const windows = [];
  const experimentMeta = {};
  const allRounds = [];
  const funnel = [];

  for (let wi = 0; wi < args.ids.length; wi++) {
    const expId = args.ids[wi];
    const windowKey = keys[wi];
    const expQ = await db.from('experiments').select('id,experiment_name,status,config').eq('id', expId).maybeSingle();
    if (expQ.error) throw new Error(expQ.error.message);
    if (!expQ.data) throw new Error(`实验不存在: ${expId}`);
    const exp = expQ.data;
    const bt = (exp.config && exp.config.backtest) || {};
    windows.push({ key: windowKey, start: bt.startTime, end: bt.endTime });
    experimentMeta[windowKey] = {
      id: exp.id, name: exp.experiment_name, status: exp.status,
      start: bt.startTime, end: bt.endTime, strategyId: exp.config && exp.config.strategyId,
    };

    const trades = await fetchAll(() => db.from('trades').select('*').eq('experiment_id', expId));
    const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
    const okTrades = trades.filter(engineOk);
    const countQ = await db.from('strategy_signals').select('id', { count: 'exact', head: true })
      .eq('experiment_id', expId).eq('signal_type', 'BUY');
    const execCountQ = await db.from('strategy_signals').select('id', { count: 'exact', head: true })
      .eq('experiment_id', expId).eq('signal_type', 'BUY').eq('executed', true);
    if (countQ.error) throw new Error(countQ.error.message);
    if (execCountQ.error) throw new Error(execCountQ.error.message);
    const execSignals = await fetchAll(() => db.from('strategy_signals')
      .select('id,token_address,token_symbol,created_at,executed,metadata')
      .eq('experiment_id', expId).eq('signal_type', 'BUY').eq('executed', true));

    const sigById = new Map();
    const byTokenSigs = new Map();
    for (const s of execSignals) {
      const meta = s.metadata || {};
      const pt = meta.pointType || {};
      const rec = {
        id: String(s.id),
        token: String(s.token_address).toLowerCase(),
        symbol: s.token_symbol || null,
        at: Date.parse(s.created_at),
        type: pt.type || 'unknown',
        leg: (meta.signalGate && meta.signalGate.legId) || null,
        factors: flattenFactorSnapshot(meta),
        windowKey,
        expId,
      };
      sigById.set(rec.id, rec);
      if (!byTokenSigs.has(rec.token)) byTokenSigs.set(rec.token, []);
      byTokenSigs.get(rec.token).push(rec);
    }
    for (const arr of byTokenSigs.values()) arr.sort((a, b) => a.at - b.at);

    const used = new Set();
    const sigOfTrade = new Map();
    let unmatchedBuyTrades = 0;
    for (const t of okTrades) {
      if (t.trade_direction !== 'buy' && t.trade_direction !== 'BUY') continue;
      if (!(Number(t.output_amount) > 0)) continue;
      const tm = Date.parse(t.created_at || t.executed_at);
      const arr = byTokenSigs.get(String(t.token_address).toLowerCase()) || [];
      let best = null;
      let bestD = Infinity;
      for (const sig of arr) {
        if (used.has(sig.id)) continue;
        const d = tm - sig.at;
        if (d >= -1500 && d <= 60000 && Math.abs(d) < Math.abs(bestD)) { best = sig.id; bestD = d; }
      }
      if (best) { used.add(best); sigOfTrade.set(t.id, best); }
      else unmatchedBuyTrades++;
    }

    const tradesByToken = new Map();
    for (const t of okTrades) {
      const a = String(t.token_address).toLowerCase();
      if (!tradesByToken.has(a)) tradesByToken.set(a, []);
      tradesByToken.get(a).push(t);
    }
    const rounds = [];
    let unmatchedRounds = 0;
    let maxOfficialDiff = 0;
    let mismatchTokens = 0;
    let officialErrors = 0;
    const officialRets = [];
    for (const [token, list] of tradesByToken) {
      const part = attributeRounds(list, (buy) => {
        const sidMeta = buy.metadata && buy.metadata.signalId;
        const byTime = sigOfTrade.get(buy.id);
        if (sidMeta && sigById.has(String(sidMeta))) return { type: String(sidMeta) };
        return { type: byTime || 'unmatched' };
      });
      let roundPnl = 0;
      for (const r of part.rounds) {
        roundPnl += r.pnl;
        const sid = r.type;
        const sig = sigById.get(sid);
        if (!sig) unmatchedRounds++;
        const round = {
          windowKey, expId, token,
          type: sig ? sig.type : 'unmatched',
          leg: sig ? sig.leg : null,
          signalId: sig ? sid : null,
          buyAt: sig ? new Date(sig.at).toISOString() : null,
          pnl: r.pnl,
          cost: r.cost,
          roiPct: r.roiPct,
          factors: sig ? sig.factors : null,
        };
        rounds.push(round);
      }
      try {
        const official = svc.calculateTokenPnL(token, trades);
        if (official) {
          officialRets.push(official);
          const offPnl = official.totalReceived + official.remainingCost - official.totalSpent;
          const diff = Math.abs(roundPnl - offPnl);
          if (diff > maxOfficialDiff) maxOfficialDiff = diff;
          if (diff > 1e-6) mismatchTokens++;
        }
      } catch (_) { officialErrors++; /* 单票官方对账异常：计数进 reconcile，不静默吞掉 */ }
    }
    rounds.sort((a, b) => (a.buyAt || '').localeCompare(b.buyAt || ''));
    const ordMap = new Map();
    for (const r of rounds) {
      const k = r.token;
      const n = (ordMap.get(k) || 0) + 1;
      ordMap.set(k, n);
      r.ordinal = n;
    }
    allRounds.push(...rounds);
    const official = officialRets.length ? svc.calculateStatsFromReturns(officialRets) : null;
    funnel.push({
      windowKey, expId, totalBuySignals: Number(countQ.count || 0),
      executedBuySignals: Number(execCountQ.count || 0),
      executedRows: execSignals.length,
      unmatchedBuyTrades, unmatchedRounds,
      official: official ? {
        totalTokens: official.totalTokens, profitCount: official.profitCount,
        winRate: official.winRate, bnbChange: official.bnbChange, totalReturn: official.totalReturn,
      } : null,
      reconcile: { maxOfficialDiff: +maxOfficialDiff.toFixed(9), mismatchTokens, officialErrors },
    });
  }

  const recentWindowKeys = args.recentWindowKeys
    || (cfg.team && Array.isArray(cfg.team.recentWindows) && cfg.team.recentWindows)
    || (cfg.run && Array.isArray(cfg.run.recentWindows) && cfg.run.recentWindows)
    || DEFAULT_RECENT_WINDOW_KEYS;
  const analysisOpts = {
    minTypeRounds: args.minTypeRounds ?? analysisCfg.minTypeRounds,
    minDropRounds: args.minDropRounds ?? analysisCfg.minDropRounds,
    minKeepRounds: args.minKeepRounds ?? analysisCfg.minKeepRounds,
    maxCandidatesPerType: args.maxCandidatesPerType ?? analysisCfg.maxCandidatesPerType,
    permutations: args.permutations ?? analysisCfg.permutations,
    permutationTopN: args.permutationTopN ?? analysisCfg.permutationTopN,
    seed: args.seed ?? analysisCfg.seed,
    thresholdMode: args.thresholdMode ?? analysisCfg.thresholdMode ?? 'full',
    maxThresholdsPerKey: args.maxThresholdsPerKey ?? analysisCfg.maxThresholdsPerKey ?? 120,
    recentWindowKeys,
  };
  // weakPointType 配置可来自项目配置（默认：样本>=12 且 ROI<15 或 胜率<30 或 净额为负；近期窗口样本>=6 且不佳也纳入）
  const weakCfg = (cfg.run && cfg.run.weakPointType) || cfg.weakPointType || { minRounds: 12, roiPctBelow: 15, winRateBelow: 30 };
  const summary = summarizeRounds(allRounds, windows, { weakPointType: weakCfg, recentWindowKeys });
  const scan = args.cmd === 'summary' ? null : scanCandidates(allRounds, analysisOpts);
  if (scan) {
    const ledgerText = loadLedgerText();
    for (const v of Object.values(scan.perType)) {
      for (const c of v.candidates) c.ledger = ledgerHint(c.key, ledgerText);
      for (const f of (v.factorSummaries || [])) f.ledger = ledgerHint(f.key, ledgerText);
      for (const f of ((v.factorCoverage && v.factorCoverage.excludedFactors) || [])) f.ledger = ledgerHint(f.key, ledgerText);
    }
  }
  const output = {
    generatedAt: new Date().toISOString(),
    repoRoot: REPO_ROOT,
    commit: null,
    experiments: experimentMeta,
    windows,
    funnel,
    baseline: summary,
    factorScan: scan,
    notes: [
      '静态扫描只用于候选筛选，不得作为落地依据；所有门/阈值/判据/卖腿改动必须走引擎五窗 A/B。',
      '近期窗口优先：recentWindowKeys（缺省 w0/w1）——候选 recent.deltaRoiPt 计入排序权重（×2）；weakPointTypes 近期弱也纳入并按近期 ROI 排序；旧窗只作稳健性背景。',
      'EXCLUDED_KEYS / OBSERVATION_ONLY_KEYS 用于排除已知前视/占位键与市场截面观察红线键；候选仍需逐项核对实盘 fire 帧可得性。',
      '全因子审计：factorCoverage 列出全部因子键（scannedKeys 逐键扫描 + excludedFactors 原因）；factorSummaries 对每个可扫描因子键给出双向最优阈值 bestLow/bestHigh（含逐窗/近期/recent/directionEligible）；candidates 仍按排序截断 maxCandidatesPerType（candidatesTruncated 标明），完整改进思路由 pointtype 分析 agent 全量审计。',
      '候选附 ledger.mentions/ledger.caution（台账关键词命中提示，仅供机制审查参考，不替代人工查台账）；thresholdMode=full 为全唯一阈值扫描（上限 maxThresholdsPerKey）。',
      'graduationProxyNetBnb 本版未计算，毕业误伤请在 A/B / 卖侧脚本中补核。',
    ],
  };
  const json = JSON.stringify(output, null, 2);
  if (args.out) {
    const abs = path.resolve(args.out);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, json + '\n');
    console.log(`ANALYZE_OK ${abs}`);
  } else {
    console.log(json);
  }
  const s = summary.overall;
  console.log(`BASELINE rounds=${s.n} wins=${s.wins} winRate=${s.winRatePct}% roi=${s.roiPct}% pnl=${s.pnlBnb}B cost=${s.costBnb}B`);
  console.log(`WEAK_TYPES=${summary.weakPointTypes.map((w) => `${w.type}(${w.reasons.join(';')})`).join(' | ') || 'none'}`);
  if (scan) {
    for (const [t, v] of Object.entries(scan.perType)) {
      console.log(`SCAN ${t} n=${v.n} masks=${v.masksTested} candidates=${v.candidates.length}`);
    }
  }
}

module.exports = {
  computeStats, summarizeRounds, buildTypeStats, flattenFactorSnapshot,
  scanType, scanCandidates, evaluateMask, evaluateMaskFast, prepareMaskContext, statsFromMeta, compactScanCandidate, mulberry32, EXCLUDED_KEYS, OBSERVATION_ONLY_KEYS,
  DEFAULT_RECENT_WINDOW_KEYS,
};

if (require.main === module) {
  main().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
}
