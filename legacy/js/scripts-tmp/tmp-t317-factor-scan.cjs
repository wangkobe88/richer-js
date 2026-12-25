#!/usr/bin/env node
'use strict';
// T317 high_hold_retail 因子过滤系统扫描（只读；182 隔离工作树内经 stdin 运行：`node -` < 本文件）
//
// 单元 = 本臂首买的票（P27 腿已执行买信号、分类 high_hold_retail）
// 盈亏 = 票级合计（本臂首买回合 + 该票后续回补回合；FIFO 回合口径逐票求和，经 attributeRounds 与引擎对账）
// 因子 = 本臂买信号 fire 帧 trendFactors（376 键全量）+ 因子门各臂命中留痕（computed.arms ∪ computed.rawHits）
//
// 选片规则（跑之前先定死）：
//   · 选择窗 = w1 / w2 / w3；候选切片须在三窗「各自」命中集净负（ROI < 0）且各窗命中 N ≥ MIN_N
//   · w4 = 样本外（不参与选择，只报告）；gd190 = 只看召回代价
//   · 阈值全市场统一（池化 w1+w2+w3 的分位），不做逐窗调参
'use strict';
const fs = require('fs');
const path = require('path');
const { dbManager } = require('./src/services/dbManager');
const { attributeRounds } = require('./scripts/tmp-round-pnl.cjs');
const db = dbManager.getClient();

const EXPS = {
  w1: '239e384f-6317-4d03-9fc1-c2362e944979',
  w2: 'd89ff37f-5b69-4af0-99fd-900a0a97a5ab',
  w3: '40254687-4d1f-4de6-9e7a-01856ce5d409',
  w4: 'fd6696a2-eb5e-43d0-b989-22bde5a21c8e',
  gd: '7776fc77-4526-49f9-ae44-90ea1b31296c',
};
const SEL = ['w1', 'w2', 'w3'];
const MIN_N = 5;          // 各选择窗命中下限
const MIN_SHARE = 0.03;   // 池化命中占比下限
const MAX_SHARE = 0.60;   // 池化命中占比上限
const OUT_DIR = path.join(__dirname === '.' ? process.cwd() : __dirname, 'logs', 't317-scan');

async function fetchAll(table, expId, cols) {
  const rows = []; let off = 0;
  while (true) {
    const { data, error } = await db.from(table).select(cols).eq('experiment_id', expId).range(off, off + 999);
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < 1000) break;
    off += 1000;
  }
  return rows;
}

async function load(tag) {
  const expId = EXPS[tag];
  const [trs, sigs] = await Promise.all([
    fetchAll('trades', expId, 'id,token_address,token_symbol,trade_direction,trade_status,input_amount,output_amount,unit_price,created_at,signal_id'),
    fetchAll('strategy_signals', expId, 'id,token_address,token_symbol,action,executed,created_at,metadata'),
  ]);
  const sigById = new Map(sigs.map((s) => [s.id, s]));
  // 本臂首买信号：已执行 ∧ 分类 high_hold_retail
  const hhrBuy = new Map();
  for (const s of sigs) {
    if (s.action !== 'buy' || !s.executed) continue;
    if (s.metadata?.pointType?.type !== 'high_hold_retail') continue;
    const a = s.token_address.toLowerCase();
    if (!hhrBuy.has(a)) hhrBuy.set(a, s);
  }
  const byTok = new Map();
  for (const t of trs) {
    if (t.trade_status !== 'success') continue;
    const a = t.token_address.toLowerCase();
    if (!byTok.has(a)) byTok.set(a, []);
    byTok.get(a).push(t);
  }
  const rows = [];
  for (const [addr, buySig] of hhrBuy) {
    const list = byTok.get(addr) || [];
    const res = attributeRounds(list, (bt) => {
      const s = sigById.get(bt.signal_id);
      return s ? { type: s.metadata?.pointType?.type || 'unknown', sym: bt.token_symbol } : null;
    });
    let net = 0, cost = 0, extra = 0, extraN = 0;
    for (const r of res.rounds) {
      if (r.type === 'high_hold_retail') { net += r.pnl; cost += r.cost; }
      else { extra += r.pnl; extraN++; }
    }
    net += extra;
    const tf = buySig.metadata?.trendFactors || {};
    const fc = buySig.metadata?.factorCheck || null;
    const hits = new Set([...(fc?.computed?.arms || []), ...(fc?.computed?.rawHits || [])]);
    const sellSigs = sigs.filter((s) => s.token_address.toLowerCase() === addr && s.action === 'sell' && s.executed)
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    rows.push({
      tag, addr, sym: buySig.token_symbol || addr.slice(0, 10), net, cost, extra, extraN,
      roi: cost > 0 ? net / cost * 100 : 0,
      tf, hits, firstSell: sellSigs[0]?.metadata?.strategyName || '(未卖/强平)',
    });
  }
  return rows;
}

function stat(arr) {
  if (!arr.length) return { n: 0, wr: null, roi: null, net: 0, cost: 0 };
  const net = arr.reduce((s, x) => s + x.net, 0);
  const cost = arr.reduce((s, x) => s + x.cost, 0);
  return { n: arr.length, wr: arr.filter((x) => x.net > 0).length / arr.length * 100, roi: cost > 0 ? net / cost * 100 : null, net, cost };
}
const fmt = (s) => !s.n ? '    0      -       -        -    '
  : `${String(s.n).padStart(4)} ${s.wr.toFixed(0).padStart(5)}% ${(s.roi >= 0 ? '+' : '') + s.roi.toFixed(1).padStart(6)}% ${(s.net >= 0 ? '+' : '') + s.net.toFixed(3).padStart(7)}B`;
const cell = (m) => fmt(stat(m));

// 派生量（因子里不能做除法——但门臂是代码，可以）
function derived(x) {
  const t = x.tf;
  const d = {};
  const g = (k) => (typeof t[k] === 'number' && Number.isFinite(t[k]) ? t[k] : null);
  const div = (a, b) => (a != null && b != null && b !== 0 ? a / b : null);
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
  return d;
}

(async () => {
  const data = {};
  for (const tag of Object.keys(EXPS)) data[tag] = await load(tag);
  for (const list of Object.values(data)) for (const x of list) x.dv = derived(x);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const lines = [];
  const P = (s = '') => { lines.push(s); };

  P('════════ 0. 各数据集本臂裸基线 ════════');
  P('dataset |   N  胜率    ROI     净额B  | 其中后续回补回合: N 净额B | 大赢≥+100%: N(净额) | 大亏≤−15%: N(净额)');
  for (const [tag, list] of Object.entries(data)) {
    const s = stat(list);
    const big = list.filter((x) => x.roi >= 100), bad = list.filter((x) => x.roi <= -15);
    P(`${tag.padEnd(7)} | ${fmt(s)} | ${list.reduce((a, x) => a + x.extraN, 0)} ${list.reduce((a, x) => a + x.extra, 0).toFixed(3).padStart(7)} | ${big.length}(${big.reduce((a, x) => a + x.net, 0).toFixed(2)}) | ${bad.length}(${bad.reduce((a, x) => a + x.net, 0).toFixed(2)})`);
  }
  const allMk = [...data.w1, ...data.w2, ...data.w3, ...data.w4];
  P(`四窗合计 | ${fmt(stat(allMk))}`);

  // ───────── 通用评估器：pred(x) → boolean（命中=建议拦） ─────────
  function evaluate(name, pred) {
    const hit = {}, keep = {};
    for (const tag of Object.keys(data)) { hit[tag] = data[tag].filter(pred); keep[tag] = data[tag].filter((x) => !pred(x)); }
    const selNeg = SEL.every((t) => hit[t].length >= MIN_N && stat(hit[t]).roi < 0);
    const pooled = stat([...hit.w1, ...hit.w2, ...hit.w3]);
    return { name, hit, keep, selNeg, pooled };
  }
  const report = (title, rs, showKeep) => {
    P(`\n════════ ${title} ════════`);
    P('候选（命中=建议拦）                      | w1 命中: N 胜率  ROI    净额  | w2 命中              | w3 命中              | 三窗同负 | w4 命中(样本外)       | gd190 命中(召回代价)');
    for (const r of rs) {
      P(`${r.name.padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | ${r.selNeg ? '  ✔ 同负 ' : '  ✘      '} | ${cell(r.hit.w4)} | ${cell(r.hit.gd)}`);
      if (showKeep) P(`${''.padEnd(40)}   留:  | ${cell(r.keep.w1)} | ${cell(r.keep.w2)} | ${cell(r.keep.w3)} |          | ${cell(r.keep.w4)} | ${cell(r.keep.gd)}`);
    }
  };

  // ───────── A. 现有因子门臂（零代码：注册表 policy 加激活即生效） ─────────
  const armIds = new Set();
  for (const list of Object.values(data)) for (const x of list) for (const h of x.hits) armIds.add(h);
  const armRs = [...armIds].map((id) => evaluate(id, (x) => x.hits.has(id)));
  armRs.sort((a, b) => a.pooled.net - b.pooled.net);
  report('A. 现有因子门臂逐条（按三窗池化命中净额升序；仅列池化命中 ≥ 3%）', armRs.filter((r) => r.pooled.n / (data.w1.length + data.w2.length + data.w3.length) >= 0.03), true);

  // ───────── B. 机制优先的固定阈值扫描 ─────────
  const T = (key, list, op) => list.map((v) => evaluate(`${key} ${op} ${v}`, (x) => {
    const t = x.tf[key]; if (typeof t !== 'number' || !Number.isFinite(t)) return false;
    return op === '>=' ? t >= v : t < v;
  }));
  const mech = [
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
  ];
  const mechD = [
    ['__mc_over_min180', [1.15, 1.3, 1.5, 1.65, 2], '>='],
    ['__act30_over_act300avg', [1.5, 2, 3, 4], '>='],
    ['__trades_per_sec_180', [0.17, 0.28, 0.44, 0.56, 0.83], '>='],
  ].flatMap(([key, list, op]) => list.map((v) => evaluate(`${key} ${op} ${v}`, (x) => {
    const t = x.dv[key]; if (t == null) return false;
    return op === '>=' ? t >= v : t < v;
  })));
  report('B. 机制优先候选·固定阈值', [...mech, ...mechD], false);

  // ───────── C. 全因子系统扫描（数据挖掘档）：池化分位阈值 ─────────
  const pool = [...data.w1, ...data.w2, ...data.w3];
  const keys = new Set();
  for (const x of pool) { for (const k of Object.keys(x.tf)) keys.add(k); for (const k of Object.keys(x.dv)) keys.add(k); }
  const quant = (arr, p) => { const a = arr.slice().sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
  const mined = [];
  for (const key of keys) {
    const get = (x) => (key in x.dv ? x.dv[key] : x.tf[key]);
    const vals = pool.map(get).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (vals.length < pool.length * 0.5) continue;           // 缺证据过半的键不扫
    if (new Set(vals).size < 5) continue;                     // 近似常量/布尔不扫（另见 D）
    for (const p of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
      const thr = quant(vals, p);
      for (const op of ['>=', '<']) {
        const r = evaluate(`${key} ${op} ${Number.isInteger(thr) ? thr : thr.toFixed(4)}`, (x) => {
          const t = get(x); if (typeof t !== 'number' || !Number.isFinite(t)) return false;
          return op === '>=' ? t >= thr : t < thr;
        });
        const share = r.pooled.n / pool.length;
        if (share < MIN_SHARE || share > MAX_SHARE) continue;
        if (!r.selNeg) continue;
        if (!(r.pooled.roi <= -4)) continue;                  // 池化命中 ROI ≤ −4% 才列
        mined.push({ key, op, thr, p, share, r });
      }
    }
  }
  mined.sort((a, b) => a.r.pooled.net - b.r.pooled.net);
  // 同键去重：每键只留池化净额最负的一条
  const bestByKey = new Map();
  for (const m of mined) { if (!bestByKey.has(m.key)) bestByKey.set(m.key, m); }
  P(`\n════════ C. 全因子系统扫描（数据挖掘档）：三窗各自净负 ∧ 各窗命中 ≥${MIN_N} ∧ 池化命中 ROI ≤ −4% ════════`);
  P(`共 ${mined.length} 个切片 / ${bestByKey.size} 个不同因子（下表每因子只列池化最负的一条，按池化净额升序；完整清单见 JSON）`);
  P('因子 · 切片                               | w1 命中: N 胜率  ROI    净额  | w2 命中              | w3 命中              | w4 命中(样本外)       | gd190 命中(召回代价)   | 池化占比');
  for (const m of [...bestByKey.values()].sort((a, b) => a.r.pooled.net - b.r.pooled.net)) {
    const r = m.r;
    P(`${r.name.padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | ${cell(r.hit.w4)} | ${cell(r.hit.gd)} | ${(m.share * 100).toFixed(0)}%`);
  }

  // ───────── D. 低基数/布尔键逐值 ════════
  P('\n════════ D. 低基数键逐值（布尔/枚举；每值三窗对照） ════════');
  for (const key of keys) {
    const get = (x) => (key in x.dv ? x.dv[key] : x.tf[key]);
    const vals = pool.map(get).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (vals.length < pool.length * 0.5) continue;
    const uniq = [...new Set(vals)];
    if (uniq.length > 6 || uniq.length < 2) continue;
    for (const v of uniq) {
      const r = evaluate(`${key} == ${v}`, (x) => get(x) === v);
      if (r.pooled.n / pool.length < 0.05) continue;
      if (!r.selNeg || !(r.pooled.roi <= -4)) continue;
      P(`${r.name.padEnd(40)} | ${cell(r.hit.w1)} | ${cell(r.hit.w2)} | ${cell(r.hit.w3)} | ${cell(r.hit.w4)} | ${cell(r.hit.gd)} | ${(r.pooled.n / pool.length * 100).toFixed(0)}%`);
    }
  }

  fs.writeFileSync(path.join(OUT_DIR, 'scan.txt'), lines.join('\n'));
  fs.writeFileSync(path.join(OUT_DIR, 'rows.json'), JSON.stringify(Object.fromEntries(Object.entries(data).map(([t, l]) => [t, l.map((x) => ({ addr: x.addr, sym: x.sym, net: +x.net.toFixed(6), cost: x.cost, roi: +x.roi.toFixed(2), hits: [...x.hits], firstSell: x.firstSell, tf: x.tf, dv: x.dv }))]))));
  fs.writeFileSync(path.join(OUT_DIR, 'mined.json'), JSON.stringify(mined.map((m) => ({ key: m.key, op: m.op, thr: m.thr, p: m.p, share: +m.share.toFixed(3), w1: stat(m.r.hit.w1), w2: stat(m.r.hit.w2), w3: stat(m.r.hit.w3), w4: stat(m.r.hit.w4), gd: stat(m.r.hit.gd) }))));
  console.log(lines.join('\n'));
  console.log(`\n[written] ${OUT_DIR}/scan.txt, rows.json, mined.json`);
})().catch((e) => { console.error(e); process.exit(1); });
