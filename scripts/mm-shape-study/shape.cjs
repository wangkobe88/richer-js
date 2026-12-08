#!/usr/bin/env node
// 做市币识别·新旧形态差异研究——形态描述子（零 DB；读 logs/mmstudy-data 快照）
// 从原始 ticks 计算每个 token 的生命周期形态特征（与 FA 无关的自有口径），供新旧对比与候选规则筛选。
// 用法：node scripts/mm-shape-study/shape.cjs
//   产物 out/shape-new.json（新数据区全量 token）+ out/shape-old.json（旧四个 case 集合成员）
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const OUT_DIR = path.join(L.DATA_DIR, 'out');

const REL_BNB = 0.002; // 可靠价尘门（=FA minPriceUpdateBnb 缺省）
const wallet = (r) => (r.sender_address || r.trader_address || '').toLowerCase();

/** 单 token 形态特征。rowsAsc=链上真序 ticks；bornMs=出生时刻；p0=发行价（缺省首笔可靠价）；ctx={botSet, creator} */
function shapeFeatures(addr, rowsAsc, bornMs, p0In, ctx = {}) {
  const rel = [];
  for (const r of rowsAsc) {
    const bnb = Number(r.bnb_amount || 0);
    if (r.price_outlier || !(bnb >= REL_BNB)) continue;
    rel.push(r);
  }
  if (!rel.length) return null;
  const p0 = p0In > 0 ? p0In : Number(rel[0].price_bnb);
  const cvOf = (r) => Number(r.price_bnb) / p0 - 1;
  const ageOf = (r) => (Date.parse(r.block_time) - bornMs) / 1000;
  const last = rowsAsc[rowsAsc.length - 1];
  const life = ageOf(last);
  const F = { addr, n: rowsAsc.length, nRel: rel.length, life, p0 };
  // 基础累计
  let nBuy = 0, nSell = 0, buyBnb = 0, sellBnb = 0;
  const buyers = new Map(), sellers = new Map();
  for (const r of rowsAsc) {
    const b = Number(r.bnb_amount || 0), w = wallet(r);
    if (r.trade_type === 'buy') { nBuy++; buyBnb += b; if (w) buyers.set(w, (buyers.get(w) || 0) + b); }
    else { nSell++; sellBnb += b; if (w) sellers.set(w, (sellers.get(w) || 0) + b); }
  }
  Object.assign(F, { nBuy, nSell, buyBnb, sellBnb: +sellBnb.toFixed(4), nBuyers: buyers.size, nSellers: sellers.size,
    repeatShare: nBuy ? 1 - buyers.size / nBuy : null, sellBuyRatio: buyBnb > 0 ? sellBnb / buyBnb : null });
  // 峰值与阈值年龄
  let mx = -Infinity, tMx = 0;
  const thr = { 50: null, 100: null, 200: null, 300: null, 500: null, 1000: null };
  for (const r of rel) {
    const c = cvOf(r) * 100, a = ageOf(r);
    if (c > mx) { mx = c; tMx = a; }
    for (const k of Object.keys(thr)) if (thr[k] == null && c >= Number(k)) thr[k] = a;
  }
  Object.assign(F, { mx: +mx.toFixed(1), tMx: +tMx.toFixed(1) });
  for (const k of Object.keys(thr)) F['t' + k] = thr[k] == null ? null : +thr[k].toFixed(1);
  // 早期强度（前 10/30/60s）
  const win = (hi) => {
    let n = 0, b = 0, s = 0, c = null, hiC = -Infinity, loC = Infinity;
    const bw = new Set(), blocks = new Map();
    for (const r of rowsAsc) {
      const a = ageOf(r);
      if (a < 0 || a >= hi) continue;
      n++; const bnb = Number(r.bnb_amount || 0);
      if (r.trade_type === 'buy') { b += bnb; const w = wallet(r); if (w) bw.add(w); const bl = Number(r.block_number); if (!blocks.has(bl)) blocks.set(bl, { bnb: 0, w: new Set() }); const o = blocks.get(bl); o.bnb += bnb; if (w) o.w.add(w); }
      else s += bnb;
    }
    for (const r of rel) { const a = ageOf(r); if (a < 0 || a >= hi) continue; const cc = cvOf(r) * 100; if (cc > hiC) hiC = cc; if (cc < loC) loC = cc; if (ageOf(r) <= hi - 1e-9) c = +cc.toFixed(1); }
    let multiBnb = 0, buyBlk = 0;
    for (const o of blocks.values()) { buyBlk++; if (o.w.size >= 2) multiBnb += o.bnb; }
    return { n, buyBnb: +b.toFixed(4), sellBnb: +s.toFixed(4), buyers: bw.size, cv: c == null ? null : +c.toFixed(1), hi: hiC === -Infinity ? null : +hiC.toFixed(1), lo: loC === Infinity ? null : +loC.toFixed(1), multiBlkShare: b > 0 ? +(100 * multiBnb / b).toFixed(1) : null, buyBlk };
  };
  const w10 = win(10), w30 = win(30), w60 = win(60);
  for (const [tag, w] of [['10', w10], ['30', w30], ['60', w60]]) {
    F['n' + tag] = w.n; F['buyBnb' + tag] = w.buyBnb; F['buyers' + tag] = w.buyers; F['cv' + tag] = w.cv; F['hi' + tag] = w.hi; F['lo' + tag] = w.lo; F['multiBlkShare' + tag] = w.multiBlkShare; F['buyBlk' + tag] = w.buyBlk;
  }
  // 密集起点：尾随 10s 窗 tick 数首次 ≥15（=1.5 笔/秒）的年龄与当时价格
  {
    let j = 0, tD = null, cvD = null;
    for (let i = 0; i < rowsAsc.length; i++) {
      const a = ageOf(rowsAsc[i]);
      while (ageOf(rowsAsc[j]) < a - 10) j++;
      if (a >= 3 && i - j + 1 >= 15) { tD = a; const c = cvOf(rowsAsc[i]) * 100; cvD = c; break; }
    }
    F.tDense10 = tD == null ? null : +tD.toFixed(1); F.cvDense10 = cvD == null ? null : +cvD.toFixed(1);
  }
  // 第一波与「不砸」：锚=首次 cv≥50%（t50）；第一波峰 pk1=[t50, t50+60s] 最高；峰后回撤/再涨
  if (thr[50] != null) {
    const a0 = thr[50];
    let pk1 = -Infinity, tPk1 = a0;
    for (const r of rel) { const a = ageOf(r); if (a < a0 || a > a0 + 60) continue; const c = cvOf(r) * 100; if (c > pk1) { pk1 = c; tPk1 = a; } }
    F.pk1 = +pk1.toFixed(1); F.tPk1 = +tPk1.toFixed(1);
    const seg = (from, to) => {
      let lo = Infinity, hi = -Infinity, n = 0, b = 0, s = 0, maxSell = 0, maxBuy = 0, lastC = null, nw = new Set();
      for (const r of rowsAsc) {
        const a = ageOf(r); if (a < tPk1 + from || a >= tPk1 + to) continue;
        n++; const bnb = Number(r.bnb_amount || 0); const w = wallet(r); if (w) nw.add(w);
        if (r.trade_type === 'buy') { b += bnb; if (bnb > maxBuy) maxBuy = bnb; } else { s += bnb; if (bnb > maxSell) maxSell = bnb; }
      }
      for (const r of rel) { const a = ageOf(r); if (a < tPk1 + from || a >= tPk1 + to) continue; const c = cvOf(r) * 100; if (c < lo) lo = c; if (c > hi) hi = c; lastC = c; }
      return { lo: lo === Infinity ? null : +(lo / (1 + pk1 / 100) - 1).toFixed(4), hi: hi === -Infinity ? null : +((1 + hi / 100) / (1 + pk1 / 100) - 1).toFixed(4), n, buyBnb: +b.toFixed(4), sellBnb: +s.toFixed(4), maxSell, maxBuy, wallets: nw.size, cvEnd: lastC == null ? null : +lastC.toFixed(1), covered: life >= tPk1 + to - 5 };
    };
    const s5 = seg(30, 300), s30 = seg(30, 1800), s60 = seg(30, 60), s5late = seg(300, 1800);
    for (const [tag, s] of [['5m', s5], ['30m', s30], ['1m', s60], ['5to30m', s5late]]) {
      F['dd' + tag] = s.lo; F['up' + tag] = s.hi; F['n' + tag] = s.n; F['buyBnb' + tag] = s.buyBnb; F['sellBnb' + tag] = s.sellBnb; F['maxSell' + tag] = s.maxSell; F['maxBuy' + tag] = s.maxBuy; F['wallets' + tag] = s.wallets; F['cov' + tag] = s.covered; F['cvEnd' + tag] = s.cvEnd;
    }
  }
  // 自买自卖（对倒）
  {
    const byBlk = new Map();
    for (const r of rowsAsc) {
      const b = Number(r.block_number), w = wallet(r); if (!w) continue;
      if (!byBlk.has(b)) byBlk.set(b, new Map());
      const m = byBlk.get(b); if (!m.has(w)) m.set(w, { b: 0, s: 0 }); const o = m.get(w); if (r.trade_type === 'buy') o.b++; else o.s++;
    }
    let stBlk = 0;
    for (const m of byBlk.values()) for (const o of m.values()) if (o.b && o.s) stBlk++;
    let rt = 0;
    const cnt = new Map();
    for (const r of rowsAsc) { const w = wallet(r); if (!w) continue; if (!cnt.has(w)) cnt.set(w, { b: 0, s: 0 }); const o = cnt.get(w); if (r.trade_type === 'buy') o.b++; else o.s++; }
    for (const o of cnt.values()) if (o.b >= 2 && o.s >= 2) rt++;
    F.selfTradeBlocks = stBlk; F.roundTripWallets = rt;
  }
  // dev（creator）与机器名单
  if (ctx.creator) {
    const c = ctx.creator.toLowerCase();
    F.devBuyBnb = +(buyers.get(c) || 0).toFixed(4); F.devSellBnb = +(sellers.get(c) || 0).toFixed(4);
  }
  if (ctx.botSet) {
    let cnt = 0, bnb = 0, cntAll = 0;
    for (const r of rowsAsc) {
      if (r.trade_type !== 'buy') continue; cntAll++; const w = wallet(r); if (w && ctx.botSet.has(w)) { cnt++; bnb += Number(r.bnb_amount || 0); }
    }
    F.botCntShare = cntAll ? +(100 * cnt / cntAll).toFixed(1) : null;
    F.botBnbShare = buyBnb > 0 ? +(100 * bnb / buyBnb).toFixed(1) : null;
  }
  if (ctx.machineSet) {
    let cnt = 0; for (const r of rowsAsc) { if (r.trade_type !== 'buy') continue; const w = wallet(r); if (w && ctx.machineSet.has(w)) cnt++; }
    F.machineCnt = cnt; F.machineShare = nBuy ? +(100 * cnt / nBuy).toFixed(1) : null;
  }
  return F;
}

/** 全数据区的「漫游机器人钱包」集合：3 天里买入 ≥N 个不同 token 的钱包（跟随活跃票的 bot 群） */
function buildBotSet(ticksByToken, minTokens = 60) {
  const m = new Map();
  for (const [addr, rows] of ticksByToken) {
    const seen = new Set();
    for (const r of rows) { if (r.trade_type !== 'buy') continue; const w = wallet(r); if (!w || seen.has(w)) continue; seen.add(w); m.set(w, (m.get(w) || 0) + 1); }
  }
  const set = new Set([...m.entries()].filter(([, n]) => n >= minTokens).map(([w]) => w));
  return { set, hist: m };
}

async function main() {
  const t0 = Date.now();
  const R = require('./replay-lib.cjs');
  const machineSet = new Set(require('../../config/rosters/machine-wallets.json').wallets.map((w) => w.toLowerCase()));
  const neo = L.loadNewEra();
  const { set: botSet, hist } = buildBotSet(neo.ticksByToken, 60);
  const sizes = [...hist.values()];
  console.log(`新数据区 token=${neo.ticksByToken.size} 买家钱包=${hist.size}；漫游 bot（≥60 票）=${botSet.size} 个`);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outNew = [];
  for (const [addr, rows] of neo.ticksByToken) {
    if (rows.length < 8) continue;
    const c = neo.createByAddr.get(addr);
    const p = c && c.payload ? c.payload : {};
    const bornMs = c ? Date.parse(c.block_time) : Date.parse(rows[0].block_time);
    const p0 = p.launchPriceBnb > 0 ? p.launchPriceBnb : 0;
    const f = shapeFeatures(addr, rows, bornMs, p0, { botSet, creator: p.creator || null, machineSet });
    if (f) {
      f.platform = rows[0].platform; f.bornMs = bornMs; f.hasCreate = !!c; f.hasP0 = p0 > 0;
      const pr = neo.profileByAddr.get(addr);
      f.cat = pr ? pr.category : null; f.mxProfile = pr ? pr.max_change_percent : null;
      f.graduated = (neo.eventsByToken.get(addr) || []).some((e) => e.kind === 'graduation');
      outNew.push(f);
    }
  }
  fs.writeFileSync(path.join(OUT_DIR, 'shape-new.json'), JSON.stringify(outNew));
  console.log(`shape-new.json：${outNew.length} 票（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
  // 旧集合
  const members = L.readJsonlGz('members.jsonl.gz');
  const outOld = [];
  for (const cid8 of ['a8414632', '42c55a58', '421cc25a']) {
    const ms = members.filter((m) => m.collection_id.startsWith(cid8));
    const byTok = L.groupBy(L.readJsonlGz(`case-ticks-${cid8}.jsonl.gz`), (r) => r.token_address);
    for (const m of ms) {
      const rows = byTok.get(m.token_address) || [];
      if (rows.length < 8) continue;
      L.chainSort(rows);
      const p = m.token_meta && m.token_meta.payload ? m.token_meta.payload : {};
      const bornMs = Date.parse(m.token_meta.blockTimeIso);
      const f = shapeFeatures(m.token_address, rows, bornMs, p.launchPriceBnb > 0 ? p.launchPriceBnb : 0, { creator: p.creator || null, machineSet });
      if (f) { f.collection = cid8; f.note = m.note || ''; f.symbol = p.symbol || ''; f.platform = m.platform; outOld.push(f); }
    }
  }
  fs.writeFileSync(path.join(OUT_DIR, 'shape-old.json'), JSON.stringify(outOld));
  console.log(`shape-old.json：${outOld.length} 票（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
}
if (require.main === module) main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
module.exports = { shapeFeatures, buildBotSet, wallet };
