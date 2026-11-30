#!/usr/bin/env node
/**
 * 流水盘形状普查（182 跑；TPA 优化·0x4651…7777 直线砸盘案）——只读回测 tick 缓存，零 ticks 库查询。
 *
 * 目的：回答「把这类直线砸盘票划进流水盘，判据怎么定、会多划进来多少票、多进来的票长什么样」。
 * 逐票：
 *   ① 现行分类器原样复跑（classifyToken bsc-v2，链上真序 ts,blk,logIdx）
 *   ② 参数化闪崩扫描（与 findFlashCrashPeriod 同算法，只把常量换成参数）：
 *      全局最高价之后、各窗口 W∈{8,15,30,60}s 的最深跌幅——带「谷底后起不来」约束(dNR)与不带(dAny)
 *   ③ 候选 (W,D) 组合的首个合格砸盘段参与钱包特征：卖出钱包数/同块同步数/等量度/进场离散度/清仓比例
 * 产物：data/tmp-wash-shape/<scope>.<plat>.tokens.jsonl（逐票）+ …sellers.jsonl（砸盘段卖家名单，跨票复现分析用）
 *
 * 用法（182）：node scripts/tmp-wash-shape-scan.cjs --scope win-20261003t000000000z_20261005t000000000z [--scope …]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const C = require('./shared/token-classifier');
const K = require('./shared/classifier-constants');

const CACHE_ROOT = path.join(__dirname, '..', 'data', 'tick-cache', 'backtest');
const OUT_DIR = path.join(__dirname, '..', 'data', 'tmp-wash-shape');
const WS = [8000, 15000, 30000, 60000];
const D_LIST = [-25, -30, -35, -40, -45, -50];
const SEG_GRID = [[8000, -25], [8000, -30], [8000, -35], [8000, -40], [8000, -50], [30000, -30], [30000, -35], [30000, -40]];
const SELLER_KEYS = ['8/-30', '8/-50'];
const REBOUND_K = K.FLASH_CRASH_REBOUND_K;
const MAP_DUST = C.MAP_DUST_BNB;
const MIN_PX_BNB = K.MIN_PRICE_UPDATE_BNB;

const argv = process.argv.slice(2);
const scopes = [];
for (let i = 0; i < argv.length; i++) if (argv[i] === '--scope') scopes.push(argv[++i]);
if (!scopes.length) { console.error('缺 --scope <缓存目录名>'); process.exit(1); }
fs.mkdirSync(OUT_DIR, { recursive: true });

// ── 读缓存：base gzip + delta 明文（与 BacktestTickCache 读侧同源：base(id 升序) ++ delta(id 升序)）──
async function readCacheRows(scope, plat) {
  const rows = [];
  const base = path.join(CACHE_ROOT, scope, `${plat}.jsonl.gz`);
  const delta = path.join(CACHE_ROOT, scope, `${plat}.delta.jsonl`);
  const feed = async (stream) => {
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      rows.push(JSON.parse(line));
    }
  };
  await feed(fs.createReadStream(base).pipe(zlib.createGunzip()));
  if (fs.existsSync(delta)) await feed(fs.createReadStream(delta));
  return rows;
}

// ── 闪崩扫描（分类器 findFlashCrashPeriod 的参数化同构：窗口左界/单调队列/继承价逐行对应）──
// 返回 { nr: 最深合格谷底(起不来) | null, any: 最深谷底(不看反弹) | null }；项 = { drop, hiIdx, j }（pts 下标）
function scanW(pts, W, start) {
  const n = pts.length;
  if (n < 2) return { nr: null, any: null };
  const suf = new Float64Array(n + 1);
  for (let k = n - 1; k >= 0; k--) suf[k] = Math.max(pts[k].p, suf[k + 1]);
  let left = 0;
  const dq = [];
  let nr = null, any = null;
  for (let j = 0; j < n; j++) {
    const tj = pts[j].t, pj = pts[j].p;
    while (left < j && pts[left].t < tj - W) left++;
    while (dq.length && dq[0] < left) dq.shift();
    while (dq.length && pts[dq[dq.length - 1]].p <= pj) dq.pop();
    dq.push(j);
    if (j < start) continue;
    const wm = pts[dq[0]].p;
    const inh = left > 0 ? pts[left - 1].p : 0;
    const hi = inh > wm ? inh : wm;
    const drop = (pj - hi) / hi * 100;
    const hiIdx = inh > wm && left > 0 ? left - 1 : dq[0];
    if (!any || drop < any.drop) any = { drop, hiIdx, j };
    if (suf[j + 1] <= REBOUND_K * pj && (!nr || drop < nr.drop)) nr = { drop, hiIdx, j };
  }
  return { nr, any };
}

// ── 砸盘段 (pts[hiIdx].i, pts[j].i] 参与钱包特征 ──
function segStats(rows, seg, i0, i1, t0) {
  const sellers = new Map();
  const blkSellers = new Map();
  let nSell = 0, sellBnb = 0, buyBnb = 0, nBuy = 0;
  for (let k = i0 + 1; k <= i1; k++) {
    const r = rows[k];
    if (r.buy) { nBuy++; buyBnb += r.bnb; continue; }
    nSell++; sellBnb += r.bnb;
    sellers.set(r.w, (sellers.get(r.w) || 0) + r.bnb);
    let s = blkSellers.get(r.blk);
    if (!s) { s = new Set(); blkSellers.set(r.blk, s); }
    s.add(r.w);
  }
  const blks = [...blkSellers.keys()].sort((a, b) => a - b);
  let syncMax = 0, sync1 = 0;
  for (let a = 0; a < blks.length; a++) {
    const one = blkSellers.get(blks[a]).size;
    if (one > sync1) sync1 = one;
    const u = new Set(blkSellers.get(blks[a]));
    if (a + 1 < blks.length && blks[a + 1] === blks[a] + 1) for (const w of blkSellers.get(blks[a + 1])) u.add(w);
    if (u.size > syncMax) syncMax = u.size;
  }
  // 卖家的进场与清仓：段末(含谷底笔)之前本票逐钱包买卖代币量
  let nBought = 0, nFullExit = 0, entryMin = Infinity, entryMax = -Infinity, entryWithin120 = 0;
  const amounts = [];
  for (const [w, sb] of sellers) {
    amounts.push(sb);
    let firstBuy = null, buyTok = 0, sellTok = 0;
    for (let k = 0; k <= i1; k++) {
      const r = rows[k];
      if (r.w !== w) continue;
      if (r.buy) { if (firstBuy === null) firstBuy = r.ts; buyTok += r.tamt; } else sellTok += r.tamt;
    }
    if (firstBuy !== null) {
      nBought++;
      entryMin = Math.min(entryMin, firstBuy); entryMax = Math.max(entryMax, firstBuy);
      if (firstBuy - t0 <= 120000) entryWithin120++;
      if (buyTok > 0 && buyTok - sellTok <= 0.05 * buyTok) nFullExit++;
    }
  }
  // 等量度：卖家卖出额的变异系数 CV（越小越等量）
  const m = amounts.length;
  const mean = m ? amounts.reduce((a, b) => a + b, 0) / m : 0;
  const cv = m > 1 ? Math.sqrt(amounts.reduce((a, b) => a + (b - mean) ** 2, 0) / m) / mean : null;
  return {
    drop: +seg.drop.toFixed(2), spanMs: rows[i1].ts - rows[i0].ts,
    floorRelSec: +((rows[i1].ts - t0) / 1000).toFixed(1), hiRelSec: +((rows[i0].ts - t0) / 1000).toFixed(1),
    nSell, nSellW: sellers.size, sellBnb: +sellBnb.toFixed(4), nBuy, buyBnb: +buyBnb.toFixed(4),
    nBlk: blks.length, sync1, syncMax, nBought, nFullExit, entryWithin120,
    entrySpanSec: nBought > 1 ? +((entryMax - entryMin) / 1000).toFixed(1) : 0,
    cv: cv == null ? null : +cv.toFixed(3),
  };
}

function analyze(rows, supply) {
  rows.sort((a, b) => a.ts - b.ts || a.blk - b.blk || a.li - b.li);
  const t0 = rows[0].ts;
  const slim = new Array(rows.length);
  const pts = [];
  let buyBnb = 0, sellBnb = 0;
  const wall = new Set();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    slim[i] = { ts: r.ts, isBuy: r.buy, bnbAmount: r.bnb, priceBnb: r.px, priceUsd: r.usd, blockNumber: r.blk,
      priceReliable: !r.out && r.px > 0 && r.bnb >= MAP_DUST };
    if (r.buy) buyBnb += r.bnb; else sellBnb += r.bnb;
    wall.add(r.w);
    if (r.px > 0 && r.bnb >= MIN_PX_BNB && !r.out) pts.push({ t: r.ts, p: r.px, i });
  }
  const cls = C.classifyToken(slim, { totalSupply: supply }, { diagnostic: true });
  const out = {
    tok: rows[0].addr, n: rows.length, nu: pts.length, supply,
    maxMC: Math.round(cls.maxMarketCap), cat: cls.category,
    dd: cls.classInfo ? +cls.classInfo.drawdownFromHighestPct.toFixed(2) : null,
    maxChg: cls.maxChangePercent == null ? null : +cls.maxChangePercent.toFixed(2),
    finalChg: cls.finalChangePercent == null ? null : +cls.finalChangePercent.toFixed(2),
    peakSec: cls.classInfo ? +cls.classInfo.peakTimeSeconds.toFixed(1) : null,
    lifeSec: +((rows[rows.length - 1].ts - t0) / 1000).toFixed(0),
    buyBnb: +buyBnb.toFixed(3), sellBnb: +sellBnb.toFixed(3), nW: wall.size,
    flash: cls.flashCrashPeriod ? [((cls.flashCrashPeriod.peakTime - t0) / 1000).toFixed(1), ((cls.flashCrashPeriod.floorTime - t0) / 1000).toFixed(1)] : null,
    violent: cls.violentCrashBlocks.length,
    dNR: {}, dAny: {}, seg: {},
  };
  if (pts.length < 2) return out;
  // 全局最高价（首个）之后才作谷底——与分类器 peakTimeMs 口径一致
  let pk = 0;
  for (let k = 1; k < pts.length; k++) if (pts[k].p > pts[pk].p) pk = k;
  const peakT = pts[pk].t;
  let start = 0;
  while (start < pts.length && pts[start].t < peakT) start++;
  const scans = {};
  for (const W of WS) {
    const s = scanW(pts, W, start);
    scans[W] = s;
    out.dNR[W] = s.nr ? +s.nr.drop.toFixed(2) : null;
    out.dAny[W] = s.any ? +s.any.drop.toFixed(2) : null;
  }
  const sellersOut = {};
  for (const [W, D] of SEG_GRID) {
    // 首个合格谷底 = 以 D 为阈值的分类器行为（start 之前不出手；逐行重放以取「首个」）
    const n = pts.length;
    const suf = new Float64Array(n + 1);
    for (let k = n - 1; k >= 0; k--) suf[k] = Math.max(pts[k].p, suf[k + 1]);
    let left = 0; const dq = []; let hit = null;
    for (let j = 0; j < n && !hit; j++) {
      const tj = pts[j].t, pj = pts[j].p;
      while (left < j && pts[left].t < tj - W) left++;
      while (dq.length && dq[0] < left) dq.shift();
      while (dq.length && pts[dq[dq.length - 1]].p <= pj) dq.pop();
      dq.push(j);
      if (j < start) continue;
      const wm = pts[dq[0]].p; const inh = left > 0 ? pts[left - 1].p : 0; const hi = inh > wm ? inh : wm;
      if ((pj - hi) / hi * 100 <= D && suf[j + 1] <= REBOUND_K * pj) {
        hit = { drop: (pj - hi) / hi * 100, hiIdx: inh > wm && left > 0 ? left - 1 : dq[0], j };
      }
    }
    const key = `${W / 1000}/${D}`;
    if (!hit) { out.seg[key] = null; continue; }
    const i0 = pts[hit.hiIdx].i, i1 = pts[hit.j].i;
    out.seg[key] = segStats(rows, hit, i0, i1, t0);
    if (SELLER_KEYS.includes(key)) {
      const ws = new Set();
      for (let k = i0 + 1; k <= i1; k++) if (!rows[k].buy) ws.add(rows[k].w);
      sellersOut[key] = [...ws];
    }
  }
  out._sellers = sellersOut;
  return out;
}

async function loadFourmemeSupply(tokens) {
  const pathEnv = path.join(__dirname, '..', 'config', '.env');
  require('dotenv').config({ path: pathEnv });
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const map = new Map();
  const arr = [...tokens];
  for (let i = 0; i < arr.length; i += 50) {
    let data = null, error = null;
    for (let attempt = 1; attempt <= 5; attempt++) {   // 库偶发 schema cache 抖动：有限次重试，耗尽即抛（不静默缺发行量）
      ({ data, error } = await db.from('wss_events').select('token_address,payload')
        .eq('platform', 'fourmeme').eq('kind', 'token_create').in('token_address', arr.slice(i, i + 50)));
      if (!error) break;
      console.log(`  wss_events 查询第 ${attempt} 次失败: ${error.message}；${attempt < 5 ? '5s 后重试' : '放弃'}`);
      if (attempt < 5) await new Promise((r) => setTimeout(r, 5000));
    }
    if (error) throw new Error(`wss_events fourmeme token_create 查询失败: ${error.message}`);
    for (const r of data || []) {
      const ts = Number(r.payload && r.payload.totalSupply);
      if (Number.isFinite(ts) && ts > 0) map.set(r.token_address.toLowerCase(), ts);
    }
  }
  return map;
}

(async () => {
  for (const scope of scopes) {
    for (const plat of ['flap', 'fourmeme']) {
      const metaPath = path.join(CACHE_ROOT, scope, `${plat}.meta.json`);
      if (!fs.existsSync(metaPath)) { console.log(`[${scope}/${plat}] 无缓存，跳过`); continue; }
      const t0 = Date.now();
      const raw = await readCacheRows(scope, plat);
      console.log(`[${scope}/${plat}] 读缓存 ${raw.length} 行 ${Date.now() - t0}ms`);
      const byTok = new Map();
      for (const r of raw) {
        const tok = (r.token_address || '').toLowerCase();
        if (!tok) continue;
        let arr = byTok.get(tok);
        if (!arr) { arr = []; byTok.set(tok, arr); }
        arr.push({
          ts: new Date(r.block_time).getTime(), blk: r.block_number, li: r.log_index,
          buy: String(r.trade_type).toLowerCase() === 'buy', bnb: Number(r.bnb_amount) || 0,
          px: Number(r.price_bnb) || 0, usd: r.price_usd == null ? null : Number(r.price_usd),
          tamt: Number(r.token_amount) || 0, out: !!r.price_outlier, addr: tok,
          w: String(r.sender_address || r.trader_address || '').toLowerCase(),
        });
      }
      let supplyMap = null;
      if (plat === 'fourmeme') { supplyMap = await loadFourmemeSupply(byTok.keys()); console.log(`[${scope}/${plat}] fourmeme 发行量 ${supplyMap.size}/${byTok.size}`); }
      const outPath = path.join(OUT_DIR, `${scope}.${plat}.tokens.jsonl`);
      const selPath = path.join(OUT_DIR, `${scope}.${plat}.sellers.jsonl`);
      const fo = fs.createWriteStream(outPath);
      const fso = fs.createWriteStream(selPath);
      let n = 0, nMissSupply = 0;
      for (const [tok, rows] of byTok) {
        let supply = plat === 'flap' ? 1e9 : (supplyMap.get(tok) || 0);
        if (!supply) { nMissSupply++; supply = 0; }
        let o;
        try { o = analyze(rows, supply); } catch (e) { console.log(`分析异常 ${tok}: ${e.message}`); continue; }
        const { _sellers, ...rest } = o;
        fo.write(JSON.stringify(rest) + '\n');
        if (_sellers) for (const [k, ws] of Object.entries(_sellers)) fso.write(JSON.stringify({ scope, plat, tok, key: k, cat: o.cat, maxMC: o.maxMC, ws }) + '\n');
        n++;
      }
      await new Promise((res) => { fo.end(res); });
      await new Promise((res) => { fso.end(res); });
      console.log(`[${scope}/${plat}] 票 ${n}（fourmeme 缺发行量 ${nMissSupply}）→ ${path.basename(outPath)} ${Date.now() - t0}ms`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
