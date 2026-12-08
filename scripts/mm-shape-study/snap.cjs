#!/usr/bin/env node
// 做市币识别·新旧形态差异研究——按年龄快照（零 DB；读 logs/mmstudy-data 快照）
// 每个 token 在固定年龄 [10,20,30,60,120,300,600,1800,3600]s 取「当时可见」的形态特征 + 自该时刻起的前向结局，
// 供候选识别规则做「当时能看到什么 / 之后发生了什么」的筛选（不做 PnL，不替代引擎 A/B）。
// 产物 out/snap-new.json / out/snap-old.json
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const { buildBotSet, wallet } = require('./shape.cjs');
const OUT_DIR = path.join(L.DATA_DIR, 'out');
const REL_BNB = 0.002;
const AGES = [10, 20, 30, 45, 60, 90, 120, 180, 300, 600, 1200, 1800, 3600];
const FWD = 1800; // 前向窗（秒）：自快照年龄起 30 分钟内的结局

function snapshots(addr, rowsAsc, bornMs, p0In, ctx = {}) {
  const rel = [];
  for (const r of rowsAsc) { const b = Number(r.bnb_amount || 0); if (!r.price_outlier && b >= REL_BNB) rel.push(r); }
  if (!rel.length) return null;
  const p0 = p0In > 0 ? p0In : Number(rel[0].price_bnb);
  const cvOf = (r) => Number(r.price_bnb) / p0 - 1;
  const ageOf = (r) => (Date.parse(r.block_time) - bornMs) / 1000;
  const life = ageOf(rowsAsc[rowsAsc.length - 1]);
  // 前向：每个可靠价的 cv/年龄序列
  const relCv = rel.map((r) => [ageOf(r), cvOf(r) * 100]);
  const out = { addr, life, p0, hasP0: p0In > 0, ages: {}, mx: Math.max(...relCv.map((x) => x[1])) };
  // 增量状态
  let i = 0; // rowsAsc 游标
  let n = 0, nBuy = 0, nSell = 0, buyBnb = 0, sellBnb = 0, maxSell = 0, maxBuy = 0;
  const buyCnt = new Map(), buyBnbW = new Map();
  const blocks = new Map(); // blk -> {bnb, wallets Map(w->bnb)}
  let eqBlkBnb = 0, eqBlkN = 0, buyBlkN = 0, singleBlkBnb = 0, bigBlkBnb = 0, multi2BlkBnb = 0, multi2BlkN = 0;
  let peak = -Infinity, tPeak = 0, firstCv = null, lo30 = Infinity;
  let botN = 0, botBnb = 0, pairSeen = null;
  const rCv = new Float64Array(rowsAsc.length), rAge = new Float64Array(rowsAsc.length), rRel = new Uint8Array(rowsAsc.length);
  for (let k = 0; k < rowsAsc.length; k++) { rAge[k] = ageOf(rowsAsc[k]); rRel[k] = rowsAsc[k].price_outlier || Number(rowsAsc[k].bnb_amount || 0) < REL_BNB ? 0 : 1; rCv[k] = cvOf(rowsAsc[k]) * 100; }
  for (const A of AGES) {
    // 推进到年龄 A
    while (i < rowsAsc.length && rAge[i] < A) {
      const r = rowsAsc[i]; const w = wallet(r); const b = Number(r.bnb_amount || 0);
      n++;
      if (r.trade_type === 'buy') {
        nBuy++; buyBnb += b; if (b > maxBuy) maxBuy = b;
        if (w) { buyCnt.set(w, (buyCnt.get(w) || 0) + 1); buyBnbW.set(w, (buyBnbW.get(w) || 0) + b); }
        if (ctx.botSet && w && ctx.botSet.has(w) && !(buyCnt.get(w) > 1)) botN++;
        if (ctx.botSet && w && ctx.botSet.has(w)) botBnb += b;
        const bl = Number(r.block_number);
        if (!blocks.has(bl)) blocks.set(bl, { bnb: 0, w: new Map() });
        const o = blocks.get(bl); o.bnb += b; if (w) o.w.set(w, (o.w.get(w) || 0) + b);
      } else { nSell++; sellBnb += b; if (b > maxSell) maxSell = b; }
      if (rRel[i]) { const c = rCv[i]; if (firstCv == null) firstCv = c; if (c > peak) { peak = c; tPeak = rAge[i]; } }
      i++;
    }
    // 闭合块：只看块号小于当前游标所在块号的买入块（当前块可能未完）
    // ——为简单起见每轮重算「已闭合块」统计（块数不大）
    eqBlkBnb = 0; eqBlkN = 0; buyBlkN = 0; singleBlkBnb = 0; bigBlkBnb = 0; multi2BlkBnb = 0; multi2BlkN = 0;
    if (!pairSeen) pairSeen = new Set(); else pairSeen.clear();
    const curBlk = i < rowsAsc.length ? Number(rowsAsc[i].block_number) : Infinity;
    for (const [bl, o] of blocks) {
      if (bl >= curBlk) continue;
      buyBlkN++;
      const ws = [...o.w.entries()];
      if (ws.length === 1) { singleBlkBnb += o.bnb; if (ws[0][1] >= 0.3) bigBlkBnb += o.bnb; }
      if (ws.length >= 2) { multi2BlkBnb += o.bnb; multi2BlkN++; }
      // 等额组：≥2 钱包买入额四舍五入 1e-4 相等
      const byAmt = new Map();
      for (const [w, b] of ws) { const k = (Math.round(b * 1e4) / 1e4).toFixed(4); byAmt.set(k, (byAmt.get(k) || 0) + 1); }
      if ([...byAmt.values()].some((c) => c >= 2)) {
        eqBlkBnb += o.bnb; eqBlkN++;
        // 等额钱包对（去重，跨块累计）：同一对钱包在多少个块里等额同买
        for (const [amt, c] of byAmt) {
          if (c < 2) continue;
          const members = ws.filter(([w, b]) => (Math.round(b * 1e4) / 1e4).toFixed(4) === amt).map(([w]) => w).sort();
          for (let a = 0; a < members.length; a++) for (let b = a + 1; b < members.length; b++) pairSeen.add(members[a] + '|' + members[b]);
        }
      }
    }
    let distinct = buyCnt.size, repeatBnb = 0;
    for (const [w, c] of buyCnt) if (c >= 3) repeatBnb += buyBnbW.get(w) || 0;
    // 自出生 30s 后的最低价（「不砸」用：相对截至当前的峰值）
    let loSince30 = Infinity;
    for (let k = 0; k < i; k++) if (rRel[k] && rAge[k] >= 30) loSince30 = Math.min(loSince30, rCv[k]);
    // 最近一个可靠价
    let cvNow = null;
    for (let k = i - 1; k >= 0; k--) if (rRel[k]) { cvNow = rCv[k]; break; }
    const s = {
      n, nBuy, nSell, buyBnb: +buyBnb.toFixed(4), sellBnb: +sellBnb.toFixed(4), maxSell, maxBuy,
      buyers: distinct, repeatBnbShare: buyBnb > 0 ? +(repeatBnb / buyBnb).toFixed(4) : null,
      buyBlkN, wPerBlk: buyBlkN ? +(nBuy / buyBlkN).toFixed(2) : null,
      singleBlkShare: buyBnb > 0 ? +(singleBlkBnb / buyBnb).toFixed(4) : null,
      bigBlkShare: buyBnb > 0 ? +(bigBlkBnb / buyBnb).toFixed(4) : null,
      multi2BlkShare: buyBnb > 0 ? +(multi2BlkBnb / buyBnb).toFixed(4) : null,
      eqBlkN, eqBlkShare: buyBnb > 0 ? +(eqBlkBnb / buyBnb).toFixed(4) : null, eqPairN: pairSeen.size, multi2BlkN,
      cv: cvNow, peak: peak === -Infinity ? null : +peak.toFixed(1), tPeak: +tPeak.toFixed(1),
      ddPeak: peak > 0 && cvNow != null ? +((1 + cvNow / 100) / (1 + peak / 100) - 1).toFixed(4) : null,
      loSince30: loSince30 === Infinity ? null : +((1 + loSince30 / 100) / (1 + peak / 100) - 1).toFixed(4),
      botN: ctx.botSet ? botN : null, botBnbShare: ctx.botSet && buyBnb > 0 ? +(botBnb / buyBnb).toFixed(4) : null,
      sellBuy: buyBnb > 0 ? +(sellBnb / buyBnb).toFixed(3) : null,
    };
    // 前向：[A, A+FWD] 的最高/最低、到最高的时间、最高之前的最低
    if (cvNow != null) {
      let hi = -Infinity, tHi = null, loAll = Infinity, loBefore = Infinity;
      for (let k = 0; k < relCv.length; k++) {
        const [a, c] = relCv[k]; if (a < A || a >= A + FWD) continue;
        if (c > hi) { hi = c; tHi = a; }
        if (c < loAll) loAll = c;
      }
      if (hi !== -Infinity) { for (let k = 0; k < relCv.length; k++) { const [a, c] = relCv[k]; if (a < A || a > tHi) continue; if (c < loBefore) loBefore = c; } }
      const rel2 = (c) => +((1 + c / 100) / (1 + cvNow / 100) - 1).toFixed(4);
      s.fwdUp = hi === -Infinity ? null : rel2(hi);
      s.fwdLoBefore = loBefore === Infinity ? null : rel2(loBefore);
      s.fwdLo = loAll === Infinity ? null : rel2(loAll);
      s.fwdTUp = tHi == null ? null : +(tHi - A).toFixed(1);
      s.fwdCov = life >= A + FWD - 5;
    }
    out.ages[A] = s;
  }
  return out;
}

async function main() {
  const t0 = Date.now();
  const neo = L.loadNewEra();
  const { set: botSet } = buildBotSet(neo.ticksByToken, 60);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outNew = [];
  for (const [addr, rows] of neo.ticksByToken) {
    if (rows.length < 8) continue;
    const c = neo.createByAddr.get(addr);
    const p = c && c.payload ? c.payload : {};
    const bornMs = c ? Date.parse(c.block_time) : Date.parse(rows[0].block_time);
    const s = snapshots(addr, rows, bornMs, p.launchPriceBnb > 0 ? p.launchPriceBnb : 0, { botSet });
    if (!s) continue;
    const pr = neo.profileByAddr.get(addr);
    s.cat = pr ? pr.category : null; s.mxProfile = pr ? pr.max_change_percent : null; s.bornMs = bornMs; s.platform = rows[0].platform;
    outNew.push(s);
  }
  fs.writeFileSync(path.join(OUT_DIR, 'snap-new.json'), JSON.stringify(outNew));
  console.log(`snap-new.json：${outNew.length} 票（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
  const members = L.readJsonlGz('members.jsonl.gz');
  const outOld = [];
  for (const cid8 of ['a8414632', '42c55a58', '421cc25a']) {
    const byTok = L.groupBy(L.readJsonlGz(`case-ticks-${cid8}.jsonl.gz`), (r) => r.token_address);
    for (const m of members.filter((x) => x.collection_id.startsWith(cid8))) {
      const rows = byTok.get(m.token_address) || [];
      if (rows.length < 8) continue;
      L.chainSort(rows);
      const p = m.token_meta && m.token_meta.payload ? m.token_meta.payload : {};
      const s = snapshots(m.token_address, rows, Date.parse(m.token_meta.blockTimeIso), p.launchPriceBnb > 0 ? p.launchPriceBnb : 0, {});
      if (!s) continue;
      s.collection = cid8; s.note = m.note || ''; s.symbol = p.symbol || '';
      outOld.push(s);
    }
  }
  fs.writeFileSync(path.join(OUT_DIR, 'snap-old.json'), JSON.stringify(outOld));
  console.log(`snap-old.json：${outOld.length} 票（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
}
if (require.main === module) main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
module.exports = { snapshots, AGES };
