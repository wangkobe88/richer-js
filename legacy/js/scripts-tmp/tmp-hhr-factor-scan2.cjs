#!/usr/bin/env node
'use strict';
// 高点站住臂（high_hold_retail）现行池全面因子扫描（只读；182 经 stdin 运行：node - < 本文件）
// 池：CUR = t333-arm-w48-1/2/3（现行：4 条显式臂 + T333 硬出口）
//     X9CTL = t317x9-ctl-w48-1/2/3（3 条臂：peak_dry/long_gap/60s_band）
//     X8BASE = t317x8-base-w48-1/2/3（2 条臂：peak_dry/long_gap；442 票大样本探索）
// 单元=本臂首买的票（P27 腿已执行买信号、分类 high_hold_retail）；盈亏=票级合计（含后续回补回合，FIFO 口径）
const fs = require('fs');
const path = require('path');
const { dbManager } = require('./src/services/dbManager');
const { attributeRounds } = require('./scripts/tmp-round-pnl.cjs');
const db = dbManager.getClient();

const POOLS = {
  CUR: { w1: 'ae55d0ca-dde5-4f04-bbc1-1decf5fa7c03', w2: '24c408e9-8f94-4e96-9ba1-5266112670a2', w3: 'c59f0ca2-99e2-46f0-a971-d951763b48a7' },
  X9CTL: { w1: 'fbb7a69d-d574-49ed-bd5e-bedb999e0af1', w2: '0b8acd2b-eb48-41f2-b39d-b35a885430c7', w3: 'c70457b3-7ac2-4ac4-97d3-b582bd819725' },
  X8BASE: { w1: '478e447c-4662-43b2-b5d3-b57ed311dc47', w2: '4ffc432f-a8be-472f-a95a-e6af364ebc6d', w3: '9d82c6c3-3e8a-473e-a854-be71e7d9b6cd' },
};
const OUT_DIR = path.join(process.cwd(), 'logs', 'hhr-scan-20261216');
const EXCL_KEYS = new Set(['secToMcap40AfterEntry', 'peakProfitPct', 'profitPercent', 'realHoldDuration', 'holdDuration',
  'entryActTotalBnb30s', 'entryWeakZhuangShape', 'entryMarketCap', 'entryBundleBuyClusters', 'entryBundlePairGapSec',
  'smartBigPosRemainPct', 'smartBigPosWallets', 'lastExitKind', 'lastExitWeakZhuang', 'secSinceLastExit', 'boughtByPointType']);
const isExcluded = (k) => EXCL_KEYS.has(k) || k.startsWith('sinceEntry');

async function fetchAll(table, expId, cols, extra) {
  const rows = []; let off = 0;
  while (true) {
    let q = db.from(table).select(cols).eq('experiment_id', expId);
    if (extra) q = extra(q);
    const { data, error } = await q.order('created_at', { ascending: true }).range(off, off + 499);
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < 500) break;
    off += 500;
  }
  return rows;
}
async function load(expId, tag) {
  const [trs, sigs] = await Promise.all([
    fetchAll('trades', expId, 'id,token_address,token_symbol,trade_direction,trade_status,input_amount,output_amount,unit_price,created_at,executed_at,signal_id'),
    fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,metadata', q => q.eq('action', 'buy').eq('executed', true)),
  ]);
  const sigById = new Map(sigs.map((s) => [s.id, s]));
  const hhrBuy = new Map();
  for (const s of sigs) {
    if (s.metadata?.pointType?.type !== 'high_hold_retail') continue;
    const a = String(s.token_address || '').toLowerCase();
    if (!hhrBuy.has(a)) hhrBuy.set(a, s);
  }
  const byTok = new Map();
  for (const t of trs) {
    if (t.trade_status !== 'success') continue;
    const a = String(t.token_address || '').toLowerCase();
    if (!byTok.has(a)) byTok.set(a, []);
    byTok.get(a).push(t);
  }
  const rows = [];
  for (const [addr, buySig] of hhrBuy) {
    const list = byTok.get(addr) || [];
    const res = attributeRounds(list, (bt) => {
      const sg = sigById.get(bt.signal_id);
      return sg ? { type: sg.metadata?.pointType?.type || 'unknown', sym: bt.token_symbol } : null;
    });
    let net = 0, cost = 0, extra = 0, extraN = 0, hhrNet = 0, hhrN = 0;
    for (const r of res.rounds) {
      if (r.type === 'high_hold_retail') { net += r.pnl; cost += r.cost; hhrNet += r.pnl; hhrN++; }
      else { net += r.pnl; extra += r.pnl; extraN++; }
    }
    const tfRaw = buySig.metadata?.trendFactors || {};
    const tf = {};
    let exclN = 0;
    for (const [k, v] of Object.entries(tfRaw)) {
      if (isExcluded(k)) { if (typeof v === 'number' && Number.isFinite(v)) exclN++; }
      else tf[k] = v;
    }
    const fc = buySig.metadata?.factorCheck || null;
    const hits = new Set([...(fc?.rawHits || []), ...(fc?.computed?.rawHits || []), ...(fc?.arms || []), ...(fc?.computed?.arms || [])]);
    rows.push({ tag, expId, addr, sym: buySig.token_symbol || addr.slice(0, 10), net, cost, roi: cost > 0 ? net / cost * 100 : 0, extra, extraN, hhrNet, hhrN, tf, hits, exclN, created: buySig.created_at });
  }
  return rows;
}
function stat(arr) {
  if (!arr.length) return { n: 0, wr: null, roi: null, net: 0, cost: 0 };
  const net = arr.reduce((s, x) => s + x.net, 0);
  const cost = arr.reduce((s, x) => s + x.cost, 0);
  return { n: arr.length, wr: arr.filter((x) => x.net > 0).length / arr.length * 100, roi: cost > 0 ? net / cost * 100 : null, net, cost };
}
const fmt = (s) => !s.n ? '   0    -        -         -   '
  : `${String(s.n).padStart(4)} ${s.wr.toFixed(0).padStart(4)}% ${(s.roi >= 0 ? '+' : '') + s.roi.toFixed(1).padStart(6)}% ${(s.net >= 0 ? '+' : '') + s.net.toFixed(3).padStart(7)}B`;
const cell = (m) => fmt(stat(m));

function derived(x) {
  const t = x.tf;
  const g = (k) => (typeof t[k] === 'number' && Number.isFinite(t[k]) ? t[k] : null);
  const div = (a, b) => (a != null && b != null && b !== 0 ? a / b : null);
  const d = {};
  d.__mc_over_min180 = div(g('marketCap'), g('minMcap180s'));
  d.__mc_over_min300 = div(g('marketCap'), g('minMcap300s'));
  d.__min180_over_min300 = div(g('minMcap180s'), g('minMcap300s'));
  d.__curvs_minus_mincurvs = (g('currentVsLaunchPct') != null && g('minCurVs180sPct') != null) ? g('currentVsLaunchPct') - g('minCurVs180sPct') : null;
  d.__act30_over_act300avg = div(g('actTotalBnb30s'), g('actTotalBnb300s') != null ? g('actTotalBnb300s') / 10 : null);
  d.__act10_over_act300avg = div(g('actTotalBnb'), g('actTotalBnb300s') != null ? g('actTotalBnb300s') / 30 : null);
  d.__buy_over_sell_vol = div(g('buyVolumeBnb'), g('sellVolumeBnb'));
  d.__b2w_minus_launchBig = (g('bundle2WalletBnbSharePct') != null && g('launchBigBuySharePct') != null) ? g('bundle2WalletBnbSharePct') - g('launchBigBuySharePct') : null;
  d.__holders_over_trades = div(g('holdersExDust'), g('tradeCount'));
  d.__age_minus_180 = g('tokenAgeSec') != null ? g('tokenAgeSec') - 180 : null;
  d.__trades_per_sec_180 = g('relTrades180s') != null ? g('relTrades180s') / 180 : null;
  d.__reltr300_minus_reltr180 = (g('relTrades300s') != null && g('relTrades180s') != null) ? g('relTrades300s') - g('relTrades180s') : null;
  d.__machine_over_buyvol = div(g('machineNetBuy180'), g('buyVolumeBnb'));
  d.__machine_over_act300 = div(g('machineNetBuy180'), g('actTotalBnb300s'));
  d.__machine_over_act30 = div(g('machineNetBuy180'), g('actTotalBnb30s'));
  d.__machine_over_lifetimevol = div(g('machineNetBuy180'), g('lifetimeBuyVolumeBnb'));
  return d;
}

(async () => {
  const data = {};
  for (const [pool, windows] of Object.entries(POOLS)) {
    data[pool] = {};
    for (const [w, expId] of Object.entries(windows)) {
      const rows = await load(expId, `${pool}-${w}`);
      for (const x of rows) x.dv = derived(x);
      data[pool][w] = rows;
    }
  }
  const lines = [];
  const P = (s = '') => { lines.push(s); };

  P('════════ 0. 各池本臂裸基线 ════════');
  P('pool | 窗 |   N   胜率    ROI     净额B | 其中后续回补回合: N 净额B | 大赢≥+100%: N(净额) | 大亏≤−15%: N(净额)');
  for (const [pool, ws] of Object.entries(data)) {
    for (const [w, list] of Object.entries(ws)) {
      const s = stat(list);
      const big = list.filter((x) => x.roi >= 100), bad = list.filter((x) => x.roi <= -15);
      P(`${pool.padEnd(7)} ${w} | ${fmt(s)} | ${list.reduce((a, x) => a + x.extraN, 0)} ${list.reduce((a, x) => a + x.extra, 0).toFixed(3).padStart(7)} | ${big.length}(${big.reduce((a, x) => a + x.net, 0).toFixed(2)}) | ${bad.length}(${bad.reduce((a, x) => a + x.net, 0).toFixed(2)})`);
    }
    const all = Object.values(ws).flat();
    P(`${pool.padEnd(7)} 合计 | ${fmt(stat(all))}`);
  }

  // ───── machineNetBuy180 专项 ─────
  P('\n════════ 1. machineNetBuy180 专项：阈值阶梯 × 三窗（各池） ════════');
  for (const [pool, ws] of Object.entries(data)) {
    P(`\n[${pool}]`);
    for (const thr of [0.15, 0.19, 0.22, 0.25, 0.3, 0.35, 0.4, 0.5]) {
      const pred = (x) => typeof x.tf.machineNetBuy180 === 'number' && Number.isFinite(x.tf.machineNetBuy180) && x.tf.machineNetBuy180 >= thr;
      P(` machineNetBuy180 >= ${thr}: w1 ${cell(ws.w1.filter(pred))} | w2 ${cell(ws.w2.filter(pred))} | w3 ${cell(ws.w3.filter(pred))}`);
    }
    const all = Object.values(ws).flat();
    const hit = all.filter((x) => typeof x.tf.machineNetBuy180 === 'number' && x.tf.machineNetBuy180 >= 0.25);
    P(` >=0.25 池化: ${fmt(stat(hit))} | 留集 ${fmt(stat(all.filter(x => !hit.includes(x))))} | 命中占比 ${(hit.length / all.length * 100).toFixed(1)}%`);
  }
  // overlap with current arm criteria on X8BASE
  P('\n[machineNetBuy180>=0.25 命中票 与现行 60s_band / mean180 臂关系（X8BASE 442 票，臂当时未生效）]');
  {
    const all = Object.values(data.X8BASE).flat();
    const hit = all.filter((x) => typeof x.tf.machineNetBuy180 === 'number' && x.tf.machineNetBuy180 >= 0.25);
    const bandOk = (x) => x.tf.chg60Pct >= 0 && x.tf.chg60Pct <= 15;
    const premOk = (x) => !(typeof x.tf.priceVsMean180Pct === 'number' && x.tf.priceVsMean180Pct > 12);
    const cats = [
      ['命中 ∧ chg60 窗外（已被 60s_band 拦）', hit.filter((x) => !bandOk(x))],
      ['命中 ∧ mean180升水>12（已被 mean180 臂拦）', hit.filter((x) => bandOk(x) && !premOk(x))],
      ['命中 ∧ 过 60s_band ∧ priceVsMean180 缺键（x8base 无此键）', hit.filter((x) => bandOk(x) && x.tf.priceVsMean180Pct === undefined)],
      ['命中 ∧ 过 60s_band ∧ 升水≤12（前两条臂都放行）', hit.filter((x) => bandOk(x) && premOk(x))],
    ];
    for (const [label, arr] of cats) P(` ${label}: ${fmt(stat(arr))}`);
  }

  // ───── 通用评估 ─────
  function evaluate(ws, pred) {
    const hit = {}, keep = {};
    for (const w of ['w1', 'w2', 'w3']) { hit[w] = ws[w].filter(pred); keep[w] = ws[w].filter((x) => !pred(x)); }
    const pooled = stat([...hit.w1, ...hit.w2, ...hit.w3]);
    return { hit, keep, pooled };
  }
  const report = (title, rs, handle, showKeep) => {
    P(`\n════════ ${title} ════════`);
    P('候选（命中=建议拦）                      | w1 命中: N 胜率  ROI    净额  | w2 命中              | w3 命中              | w4(无) | gd(无) | 池化占比');
    for (const r of rs) {
      const share = r.pooled.n / handle.total * 100;
      P(`${r.name.padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 占比 ${share.toFixed(1)}%`);
      if (showKeep) P(`${''.padEnd(40)}   留    | ${cell(r.keep.w1)} | ${cell(r.keep.w2)} | ${cell(r.keep.w3)}`);
    }
  };
  const ruleOld = (r, total) => {
    const share = r.pooled.n / total;
    return ['w1', 'w2', 'w3'].every((w) => r.hit[w].length >= 5 && stat(r.hit[w]).roi < 0) && share >= 0.03 && share <= 0.60 && r.pooled.roi <= -4;
  };
  const ruleRelax = (r, total) => {
    const share = r.pooled.n / total;
    return ['w1', 'w2', 'w3'].every((w) => r.hit[w].length >= 3 && stat(r.hit[w]).roi < 0) && share >= 0.05 && share <= 0.60 && r.pooled.roi <= -4;
  };

  function scanPool(pool, { titlePrefix, rule, showTopRelaxed }) {
    const ws = data[pool];
    const total = ws.w1.length + ws.w2.length + ws.w3.length;
    const handle = { total };
    P(`\n\n############################################################\n# ${titlePrefix}（${total} 票：${ws.w1.length}/${ws.w2.length}/${ws.w3.length}）\n############################################################`);

    // A. existing arm raw hits
    const armIds = new Set();
    for (const w of ['w1', 'w2', 'w3']) for (const x of ws[w]) for (const h of x.hits) armIds.add(h);
    const armRs = [...armIds].map((id) => ({ name: id, ...evaluate(ws, (x) => x.hits.has(id)) }));
    armRs.sort((a, b) => a.pooled.net - b.pooled.net);
    report(`${titlePrefix} A. 现有因子门臂 rawHits 逐条（池化命中 ≥3%）`, armRs.filter((r) => r.pooled.n / total >= 0.03), handle, true);

    // B. mechanism fixed thresholds
    const T = (key, list, op) => list.map((v) => ({ name: `${key} ${op} ${v}`, ...evaluate(ws, (x) => {
      const t = x.tf[key]; if (typeof t !== 'number' || !Number.isFinite(t)) return false;
      return op === '>=' ? t >= v : t < v;
    }) }));
    const mech = [
      ...T('machineNetBuy180', [0.15, 0.19, 0.22, 0.25, 0.3, 0.35, 0.4, 0.5], '>='),
      ...T('bundle2WalletBnbSharePct', [60, 70, 75, 80, 85, 90, 95], '>='),
      ...T('relTrades180s', [20, 30, 50, 80, 100, 150], '>='),
      ...T('tokenAgeSec', [240, 300, 420, 600, 900], '<'),
      ...T('holdersExDust', [15, 20, 25, 30, 40], '<'),
      ...T('actTotalBnb30s', [1, 1.5, 2, 2.5, 3, 4.5], '>='),
      ...T('top2HolderCircPct', [20, 25, 30, 40], '>='),
      ...T('marketCap', [13, 16, 18, 20, 22], '>='),
      ...T('tradesPerSecSinceLaunch', [0.5, 0.8, 1, 1.5, 2], '>='),
      ...T('mcapFromPeakPct', [10, 20, 30, 40], '>='),
      ...T('athVsFloorPct', [150, 200, 250, 300, 400], '>='),
      ...T('currentVsLaunchPct', [100, 150, 200, 250, 300], '>='),
      ...T('priceVsMean180Pct', [8, 12, 16, 20, 25], '>='),
      ...T('chg60Pct', [0, 5, 10, 15, 20, 30], '>='),
      ...T('bundle4WalletBuyerSharePct', [50, 60, 70, 80], '>='),
    ];
    const mechD = [
      ['__mc_over_min180', [1.15, 1.3, 1.5, 1.65, 2], '>='],
      ['__act30_over_act300avg', [1.5, 2, 3, 4], '>='],
      ['__trades_per_sec_180', [0.17, 0.28, 0.44, 0.56, 0.83], '>='],
      ['__machine_over_buyvol', [0.02, 0.04, 0.06, 0.1], '>='],
      ['__machine_over_act300', [0.05, 0.1, 0.2, 0.3], '>='],
      ['__machine_over_lifetimevol', [0.02, 0.04, 0.06, 0.1], '>='],
    ].flatMap(([key, list, op]) => list.map((v) => ({ name: `${key} ${op} ${v}`, ...evaluate(ws, (x) => {
      const t = x.dv[key]; if (t == null) return false;
      return op === '>=' ? t >= v : t < v;
    }) })));
    const passMech = [...mech, ...mechD].filter((r) => rule(r, total)).sort((a, b) => a.pooled.net - b.pooled.net);
    P(`\n${titlePrefix} B. 机制固定阈值：过线 ${passMech.length} 条（按池化净额升序）`);
    for (const r of passMech) {
      P(`${r.name.padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 留 ${fmt(stat([...r.keep.w1, ...r.keep.w2, ...r.keep.w3]))}`);
    }
    if (!passMech.length) {
      P(' （无过线；下列为命中池化净额最负的 15 条，仅供观察，不视为候选）');
      const top = [...mech, ...mechD].filter((r) => r.pooled.n / total >= 0.05).sort((a, b) => a.pooled.net - b.pooled.net).slice(0, 15);
      for (const r of top) P(`${r.name.padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | 池化 ${fmt(r.pooled)} | 占比 ${(r.pooled.n/total*100).toFixed(1)}%`);
    }

    // C. full factor scan
    const keys = new Set();
    for (const w of ['w1', 'w2', 'w3']) for (const x of ws[w]) { for (const k of Object.keys(x.tf)) keys.add(k); for (const k of Object.keys(x.dv)) keys.add(k); }
    const poolRows = [...ws.w1, ...ws.w2, ...ws.w3];
    const quant = (arr, p) => { const a = arr.slice().sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
    const mined = [];
    for (const key of keys) {
      const get = (x) => (key in x.dv ? x.dv[key] : x.tf[key]);
      const vals = poolRows.map(get).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (vals.length < poolRows.length * 0.5) continue;
      if (new Set(vals).size < 5) continue;
      for (const p of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
        const thr = quant(vals, p);
        for (const op of ['>=', '<']) {
          const r = evaluate(ws, (x) => {
            const t = get(x); if (typeof t !== 'number' || !Number.isFinite(t)) return false;
            return op === '>=' ? t >= thr : t < thr;
          });
          const share = r.pooled.n / total;
          if (share < 0.03 || share > 0.60) continue;
          if (!rule(r, total)) continue;
          mined.push({ key, op, thr, p, share, r });
        }
      }
    }
    mined.sort((a, b) => a.r.pooled.net - b.r.pooled.net);
    const bestByKey = new Map();
    for (const m of mined) if (!bestByKey.has(m.key)) bestByKey.set(m.key, m);
    P(`\n${titlePrefix} C. 全因子扫描过线：${mined.length} 切片 / ${bestByKey.size} 因子（每因子只列池化最负一条）`);
    P('因子 · 切片                                | w1 命中              | w2 命中              | w3 命中              | 池化                  | 占比');
    for (const m of [...bestByKey.values()].slice(0, 60)) {
      const r = m.r;
      const nm = `${m.key} ${m.op} ${Number.isInteger(m.thr) ? m.thr : m.thr.toFixed(4)}`;
      P(`${nm.padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | ${fmt(r.pooled)} | ${(m.share * 100).toFixed(0)}%`);
    }
    if (!bestByKey.size) {
      P(' （无过线）');
      if (showTopRelaxed) {
        P(`\n${titlePrefix} C-relaxed. 放宽规则（各窗 N≥3 ∧ ROI<0 ∧ 池化 ROI≤−4% ∧ 占比 5~60%）前 30：`);
        const relaxed = [];
        for (const key of keys) {
          const get = (x) => (key in x.dv ? x.dv[key] : x.tf[key]);
          const vals = poolRows.map(get).filter((v) => typeof v === 'number' && Number.isFinite(v));
          if (vals.length < poolRows.length * 0.5) continue;
          if (new Set(vals).size < 5) continue;
          for (const p of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
            const thr = quant(vals, p);
            for (const op of ['>=', '<']) {
              const r = evaluate(ws, (x) => {
                const t = get(x); if (typeof t !== 'number' || !Number.isFinite(t)) return false;
                return op === '>=' ? t >= thr : t < thr;
              });
              const share = r.pooled.n / total;
              if (share < 0.05 || share > 0.60) continue;
              if (!ruleRelax(r, total)) continue;
              relaxed.push({ key, op, thr, p, share, r });
            }
          }
        }
        relaxed.sort((a, b) => a.r.pooled.net - b.r.pooled.net);
        const seen = new Map();
        for (const m of relaxed) if (!seen.has(m.key)) seen.set(m.key, m);
        for (const m of [...seen.values()].slice(0, 30)) {
          const r = m.r;
          const nm = `${m.key} ${m.op} ${Number.isInteger(m.thr) ? m.thr : m.thr.toFixed(4)}`;
      P(`${nm.padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | ${fmt(r.pooled)} | ${(m.share * 100).toFixed(0)}%`);
        }
      }
    }

    // D low-cardinality
    P(`\n${titlePrefix} D. 低基数键逐值（过线）`);
    for (const key of keys) {
      const get = (x) => (key in x.dv ? x.dv[key] : x.tf[key]);
      const vals = poolRows.map(get).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (vals.length < poolRows.length * 0.5) continue;
      const uniq = [...new Set(vals)];
      if (uniq.length > 6 || uniq.length < 2) continue;
      for (const v of uniq) {
        const r = evaluate(ws, (x) => get(x) === v);
        if (r.pooled.n / total < 0.05) continue;
        if (!rule(r, total)) continue;
        P(`${(key + ' == ' + v).padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | ${fmt(r.pooled)} | ${(r.pooled.n / total * 100).toFixed(0)}%`);
      }
    }
    return { total };
  }

  // CUR 主扫（现行池），X9CTL、X8BASE 参照
  scanPool('CUR', { titlePrefix: 'CUR', rule: ruleOld, showTopRelaxed: true });
  scanPool('X9CTL', { titlePrefix: 'X9CTL', rule: ruleOld, showTopRelaxed: false });
  scanPool('X8BASE', { titlePrefix: 'X8BASE', rule: ruleOld, showTopRelaxed: false });

  // 交叉验证：X8BASE 全扫过线候选在 CUR/X9CTL 上的读数
  P('\n════════ 交叉验证：X8BASE 过线候选在 CUR / X9CTL 上的命中读数 ════════');
  {
    const ws8 = data.X8BASE; const total8 = ws8.w1.length + ws8.w2.length + ws8.w3.length;
    const keys = new Set();
    for (const w of ['w1', 'w2', 'w3']) for (const x of ws8[w]) { for (const k of Object.keys(x.tf)) keys.add(k); for (const k of Object.keys(x.dv)) keys.add(k); }
    const pool8 = [...ws8.w1, ...ws8.w2, ...ws8.w3];
    const quant = (arr, p) => { const a = arr.slice().sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
    const cands = [];
    for (const key of keys) {
      const get = (x) => (key in x.dv ? x.dv[key] : x.tf[key]);
      const vals = pool8.map(get).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (vals.length < pool8.length * 0.5) continue;
      if (new Set(vals).size < 5) continue;
      for (const p of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
        const thr = quant(vals, p);
        for (const op of ['>=', '<']) {
          const r = evaluate(ws8, (x) => { const t = get(x); if (typeof t !== 'number' || !Number.isFinite(t)) return false; return op === '>=' ? t >= thr : t < thr; });
          const share = r.pooled.n / total8;
          if (share < 0.03 || share > 0.60) continue;
          if (!ruleOld(r, total8)) continue;
          cands.push({ key, op, thr, p, share, r, get });
        }
      }
    }
    cands.sort((a, b) => a.r.pooled.net - b.r.pooled.net);
    const seen = new Map();
    for (const c of cands) if (!seen.has(c.key)) seen.set(c.key, c);
    const list = [...seen.values()].slice(0, 40);
    P('候选（X8BASE 发现）                         | X8BASE w1/w2/w3 | X8BASE 池化 | CUR w1/w2/w3 | CUR 池化 | CUR 占比');
    for (const c of list) {
      const rc = evaluate(data.CUR, (x) => { const t = c.get(x); if (typeof t !== 'number' || !Number.isFinite(t)) return false; return c.op === '>=' ? t >= c.thr : t < c.thr; });
      const rx = evaluate(data.X9CTL, (x) => { const t = c.get(x); if (typeof t !== 'number' || !Number.isFinite(t)) return false; return c.op === '>=' ? t >= c.thr : t < c.thr; });
      P(`${c.r.name ? '' : ''}${(c.key + ' ' + c.op + ' ' + (Number.isInteger(c.thr) ? c.thr : c.thr.toFixed(4))).padEnd(40)} | ${cell(c.r.hit.w1)}|${cell(c.r.hit.w2)}|${cell(c.r.hit.w3)} | ${fmt(c.r.pooled)} | CUR ${cell(rc.hit.w1)} | ${fmt(rc.pooled)} | ${(rc.pooled.n/100*100).toFixed(0)}% (x9ctl ${fmt(rx.pooled)})`);
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'scan.txt'), lines.join('\n'));
  console.log(lines.join('\n'));
  console.log(`\n[written] ${OUT_DIR}/scan.txt`);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
