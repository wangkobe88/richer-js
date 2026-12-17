#!/usr/bin/env node
'use strict';
// T317 续四「极少的 block 贡献巨大比例的总涨幅」离线扫描（只读；182 工作树内跑：cwd=工作树）
//   OUT_DIR=<输出目录> node <本文件>
// 单元 = V3（PT167）五窗实验里本臂（high_hold_retail）首买的票；逐票取买点 fire tick 之前的可靠价 ticks，
// 按块聚合末价，算「涨幅最大的 K 个块 ÷ 发行以来总涨幅」（线性价差口径；K=1/2/3），另记既有 FA 键做对照。
// as-of 口径：只取 block_time <= 买信号时刻的 tick，并截到 fire tick（价格 = fire 帧 currentPriceBnb 的最后一笔）。
// 可靠价 = price_outlier=false ∧ bnb_amount >= 0.001 ∧ price_bnb > 0（与 FA 喂食口径同款）。
const fs = require('fs');
const path = require('path');
const { dbManager } = require(path.join(process.cwd(), 'src/services/dbManager'));
const { attributeRounds } = require(path.join(process.cwd(), 'scripts/tmp-round-pnl.cjs'));
const db = dbManager.getClient();
const OUT_DIR = process.env.OUT_DIR;
if (!OUT_DIR) { console.error('用法：OUT_DIR=<输出目录> node <本文件>'); process.exit(2); }
const V3 = {
  gd: '2dfb9867-7898-41d7-a06b-47023394e789',
  w1: '873eecc8-ad61-46c9-90c5-89d305ebc478',
  w2: '6d451762-543a-4650-a922-cc3a589e3933',
  w3: '2260853e-d0d6-4707-b389-f1bac803a7bc',
  w4: '798aa732-d8fa-4c2b-a7d4-e7e55b249398',
};
const DUST = 0.001;
const TF_KEYS = ['marketCap', 'currentVsLaunchPct', 'currentPriceBnb', 'firstBlockBuySupplyPct', 'max5sRisePct', 'maxBlockBuyBnb', 'top2BlockBuyBnb',
  'tradedBlkCount', 'relTrades180s', 'minMcap180s', 'holdersExDust', 'actTotalBnb30s', 'maxBlockDropPct', 'tradedBlkConcPct',
  'riseConcentrationPct', 'tokenAgeSec', 'bundle2WalletBnbSharePct', 'launchBundleClusterSize'];

async function fetchAll(table, expId, cols) {
  const rows = []; let off = 0;
  for (;;) {
    const { data, error } = await db.from(table).select(cols).eq('experiment_id', expId).range(off, off + 999);
    if (error) throw new Error(`${table} ${expId.slice(0, 8)}: ${error.message}`);
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < 1000) break;
    off += 1000;
  }
  return rows;
}
async function ticksAsOf(addr, iso) {
  const out = []; let off = 0;
  for (;;) {
    const { data, error } = await db.from('wss_price_ticks')
      .select('block_number,log_index,trade_type,trader_address,price_bnb,bnb_amount,token_amount,block_time,price_outlier')
      .eq('token_address', addr).lte('block_time', iso).range(off, off + 999);
    if (error) throw new Error(`ticks ${addr.slice(0, 10)}: ${error.message}`);
    if (!data.length) break;
    out.push(...data);
    if (data.length < 1000 || out.length >= 60000) break;
    off += 1000;
  }
  return out;
}

function analyze(tk, tf) {
  const cur = tf.currentVsLaunchPct;
  const pFire = tf.currentPriceBnb;
  if (!(pFire > 0) || !(cur > 0)) return { err: 'no price/curVs' };
  const p0 = pFire / (1 + cur / 100);
  const total = pFire - p0;
  const ok = tk.filter((x) => !x.price_outlier && Number(x.bnb_amount) >= DUST && Number(x.price_bnb) > 0)
    .sort((a, b) => a.block_number - b.block_number || a.log_index - b.log_index);
  let cut = -1;
  for (let i = ok.length - 1; i >= 0; i--) {
    if (Math.abs(Number(ok[i].price_bnb) - pFire) <= pFire * 1e-6) { cut = i; break; }
  }
  const fireMatched = cut >= 0;
  const seq = fireMatched ? ok.slice(0, cut + 1) : ok;
  if (!seq.length) return { err: 'no reliable ticks', fireMatched };
  const byBlk = new Map();
  const seenBuyers = new Set();
  let t0 = Infinity;
  for (const x of seq) {
    const bn = x.block_number;
    const b = byBlk.get(bn) || { n: 0, buyBnb: 0, sellBnb: 0, tokens: 0, w: new Set(), bw: new Set(), fbw: new Set(), nb: 0, ms: Infinity, li: -1, end: 0 };
    b.n++; b.ms = Math.min(b.ms, Date.parse(x.block_time)); t0 = Math.min(t0, Date.parse(x.block_time));
    if (x.trade_type === 'buy') { b.buyBnb += Number(x.bnb_amount); b.nb++; b.tokens += Number(x.token_amount) || 0; } else { b.sellBnb += Number(x.bnb_amount); }
    b.w.add(String(x.trader_address || '').toLowerCase());
    if (x.trade_type === 'buy') {
      const wl = String(x.trader_address || '').toLowerCase();
      b.bw.add(wl);
      if (!seenBuyers.has(wl)) { seenBuyers.add(wl); b.fbw.add(wl); }
    }
    if (x.log_index > b.li) { b.li = x.log_index; b.end = Number(x.price_bnb); }
    byBlk.set(bn, b);
  }
  const blks = [...byBlk.entries()].sort((a, b) => a[0] - b[0]).map(([, b], i) => ({ i, ...b }));
  let prev = p0;
  for (const b of blks) { b.start = prev; b.dP = b.end - prev; b.dPct = (b.end / prev - 1) * 100; b.dt = (b.ms - t0) / 1000; prev = b.end; }
  const closed = blks.slice(0, -1).map((b) => b.dP).filter((d) => d > 0).sort((a, b) => b - a);
  const curDp = blks.length ? Math.max(0, blks[blks.length - 1].dP) : 0;
  const incl = [...closed, curDp].filter((d) => d > 0).sort((a, b) => b - a);
  const closedLog = blks.slice(0, -1).map((b) => Math.log(b.end / b.start)).filter((d) => d > 0).sort((a, b) => b - a);
  const curLog = blks.length ? Math.max(0, Math.log(blks[blks.length - 1].end / blks[blks.length - 1].start)) : 0;
  const inclLog = [...closedLog, curLog].filter((d) => d > 0).sort((a, b) => b - a);
  const sumK = (arr, k) => arr.slice(0, k).reduce((s, x) => s + x, 0);
  const totalLog = Math.log(pFire / p0);
  const top = [...blks].sort((a, b) => b.dP - a.dP)[0];
  // 任意块（不限首块）的「同块买入钱包数」最大块：全部买入钱包口径 mw / 首买簇口径 fm（= launchBundleClusterSize 的全史版）
  const pick = (key) => [...blks].sort((a, b) => b[key].size - a[key].size || b.buyBnb - a.buyBnb)[0];
  const mwb = pick('bw'), fmb = pick('fbw');
  const totalBuy = blks.reduce((s, b) => s + b.buyBnb, 0);
  const pack = (b, key) => b ? { wallets: b[key].size, buyBnb: +b.buyBnb.toFixed(4), n: b.nb, idx: b.i + 1, dt: +b.dt.toFixed(1), dPct: +b.dPct.toFixed(1), buyShare: totalBuy > 0 ? +(100 * b.buyBnb / totalBuy).toFixed(1) : null } : null;
  return {
    fireMatched, nReliable: seq.length, nBlk: blks.length,
    p0B: p0 * 1e9, pFireB: pFire * 1e9,
    s1: 100 * sumK(closed, 1) / total, s2: 100 * sumK(closed, 2) / total, s3: 100 * sumK(closed, 3) / total,
    s1c: 100 * sumK(incl, 1) / total, s2c: 100 * sumK(incl, 2) / total, s3c: 100 * sumK(incl, 3) / total,
    l1: 100 * sumK(closedLog, 1) / totalLog, l2: 100 * sumK(closedLog, 2) / totalLog,
    l1c: 100 * sumK(inclLog, 1) / totalLog, l2c: 100 * sumK(inclLog, 2) / totalLog,
    maxBlkPct: blks.length ? Math.max(...blks.map((b) => b.dPct)) : 0,
    mw: pack(mwb, 'bw'), fm: pack(fmb, 'fbw'), totalBuyBnb: +totalBuy.toFixed(4),
    // 任意块买入 token 量 ÷ 总供应量（总供应量 = fire 帧 marketCap ÷ currentPriceBnb）；msb=最大块、msb2=前两大块合计
    msb: (() => {
      const supply = (tf.marketCap > 0 && pFire > 0) ? tf.marketCap / pFire : 0;
      if (!(supply > 0)) return null;
      const arr = blks.map((b) => ({ pct: 100 * b.tokens / supply, wallets: b.bw.size, buyBnb: b.buyBnb, idx: b.i + 1, dt: +b.dt.toFixed(1), dPct: +b.dPct.toFixed(1) })).sort((x, y) => y.pct - x.pct);
      if (!arr.length) return null;
      const m = arr[0];
      return { pct: +m.pct.toFixed(2), wallets: m.wallets, buyBnb: +m.buyBnb.toFixed(4), idx: m.idx, dt: m.dt, dPct: m.dPct, top2: +(arr.slice(0, 2).reduce((q, z) => q + z.pct, 0)).toFixed(2), top3: +(arr.slice(0, 3).reduce((q, z) => q + z.pct, 0)).toFixed(2) };
    })(),
    top: top ? { idx: top.i + 1, dt: +top.dt.toFixed(1), buyBnb: +top.buyBnb.toFixed(4), wallets: top.w.size, n: top.n, dPct: +top.dPct.toFixed(1), share: +(100 * top.dP / total).toFixed(1), closed: top.i < blks.length - 1 } : null,
  };
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  const workers = Array.from({ length: n }, async () => {
    for (;;) { const k = i++; if (k >= items.length) return; out[k] = await fn(items[k], k); }
  });
  await Promise.all(workers);
  return out;
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const jobs = [];
  for (const [win, id] of Object.entries(V3)) {
    const [trs, sigs] = await Promise.all([
      fetchAll('trades', id, 'id,token_address,trade_direction,trade_status,input_amount,output_amount,created_at,signal_id'),
      fetchAll('strategy_signals', id, 'id,token_address,token_symbol,action,executed,created_at,metadata'),
    ]);
    const sigById = new Map(sigs.map((s) => [s.id, s]));
    const byTok = new Map();
    for (const t of trs) if (t.trade_status === 'success') {
      const a = t.token_address.toLowerCase();
      (byTok.get(a) || byTok.set(a, []).get(a)).push(t);
    }
    const seen = new Set();
    for (const s of sigs) {
      if (s.action !== 'buy' || !s.executed || s.metadata?.pointType?.type !== 'high_hold_retail') continue;
      const a = s.token_address.toLowerCase();
      if (seen.has(a)) continue;
      seen.add(a);
      const mine = attributeRounds(byTok.get(a) || [], (bt) => {
        const sg = sigById.get(bt.signal_id);
        return sg ? { type: sg.metadata?.pointType?.type || 'unknown' } : null;
      });
      const hhr = mine.rounds.filter((r) => r.type === 'high_hold_retail').reduce((x, r) => x + r.pnl, 0);
      const tf0 = s.metadata?.trendFactors || {};
      const tf = Object.fromEntries(TF_KEYS.map((k) => [k, tf0[k] === undefined ? null : tf0[k]]));
      jobs.push({ win, expId: id, addr: a, sym: s.token_symbol || a.slice(0, 10), at: s.created_at,
        pnl: +hhr.toFixed(8), tokPnl: +mine.tokenPnl.toFixed(8), tf });
    }
  }
  console.log(`JOBS=${jobs.length}`, Object.entries(V3).map(([w]) => `${w}=${jobs.filter((j) => j.win === w).length}`).join(' '));
  let done = 0;
  const res = await pool(jobs, 6, async (j) => {
    try {
      const tk = await ticksAsOf(j.addr, j.at);
      const m = analyze(tk, j.tf);
      return { ...j, m, nTicks: tk.length };
    } catch (e) {
      return { ...j, m: { err: String(e.message || e) }, nTicks: 0 };
    } finally {
      done++;
      if (done % 100 === 0) console.log(`  …${done}/${jobs.length}`);
    }
  });
  fs.writeFileSync(path.join(OUT_DIR, 'scan.json'), JSON.stringify(res));
  const errs = res.filter((r) => r.m.err);
  console.log(`DONE rows=${res.length} err=${errs.length} fireUnmatched=${res.filter((r) => r.m.fireMatched === false).length}`);
  for (const e of errs.slice(0, 10)) console.log('  ERR', e.win, e.sym, e.addr, e.m.err);
})().then(() => process.exit(0)).catch((e) => { console.error('FATAL ' + (e.stack || e)); process.exit(1); });
