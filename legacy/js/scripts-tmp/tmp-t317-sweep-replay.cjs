#!/usr/bin/env node
'use strict';
// T317 续四 落地前复核（只读；182 工作树内跑，cwd=工作树）：用真 FA 重放每张票 fire tick 之前的 ticks，
// 读 maxBlockBuyWallets / postSweepMedBlockBuyBnb / maxBlockBuyCircPct，算「捆绑块扫筹 → 拿着不卖 → 小单托价」
// 三条件在 V3 池上的命中面（= 引擎跑之前的静态预期）。
//   OUT=<输出 json> node <本文件>
// 口径：ticks = wss_price_ticks 该票 block_time <= 买信号时刻 的全部行，喂 FA 前过尘门（bnb < 0.001 跳过，与回测尘门缺省同），
//       按 (block_number, log_index) 升序直推（回测=单段直推），截到 fire tick（价格 = fire 帧 currentPriceBnb 的最后一笔）。
const fs = require('fs');
const path = require('path');
const FA = require(path.join(process.cwd(), 'src/services/FourMemeFactorAggregator.js'));
const { dbManager } = require(path.join(process.cwd(), 'src/services/dbManager'));
const { attributeRounds } = require(path.join(process.cwd(), 'scripts/tmp-round-pnl.cjs'));
const db = dbManager.getClient();
const OUT = process.env.OUT;
if (!OUT) { console.error('用法：OUT=<输出 json> node <本文件>'); process.exit(2); }
const V3 = {
  gd: '2dfb9867-7898-41d7-a06b-47023394e789',
  w1: '873eecc8-ad61-46c9-90c5-89d305ebc478',
  w2: '6d451762-543a-4650-a922-cc3a589e3933',
  w3: '2260853e-d0d6-4707-b389-f1bac803a7bc',
  w4: '798aa732-d8fa-4c2b-a7d4-e7e55b249398',
};
const DUST = 0.001;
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
      .select('block_number,log_index,trade_type,trader_address,sender_address,price_bnb,bnb_amount,token_amount,block_time,platform,tx_hash')
      .eq('token_address', addr).lte('block_time', iso).range(off, off + 999);
    if (error) throw new Error(`ticks ${addr.slice(0, 10)}: ${error.message}`);
    if (!data.length) break;
    out.push(...data);
    if (data.length < 1000 || out.length >= 80000) break;
    off += 1000;
  }
  return out;
}
function replay(addr, sym, tf, tk) {
  const pFire = tf.currentPriceBnb;
  if (!(pFire > 0) || !(tf.marketCap > 0)) return { err: 'fire 帧缺价' };
  const supply = tf.marketCap / pFire;
  const rows = tk.filter((x) => Number(x.bnb_amount) >= DUST && x.block_number != null)
    .sort((a, b) => a.block_number - b.block_number || a.log_index - b.log_index);
  let cut = -1;
  for (let i = rows.length - 1; i >= 0; i--) { if (Math.abs(Number(rows[i].price_bnb) - pFire) <= pFire * 1e-6) { cut = i; break; } }
  if (cut < 0) return { err: 'fire tick 未匹配' };
  const seq = rows.slice(0, cut + 1);
  if (!seq.length) return { err: '无 tick' };
  const t0 = Date.parse(seq[0].block_time);
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 4 }, maintainClassifierTracks: false }, null);
  fa.registerToken(addr, { createdAtMs: t0, totalSupply: supply, symbol: String(sym || 'X'), platform: seq[0].platform || 'flap' });
  for (const x of seq) {
    fa.processTick({
      token_address: addr, trade_type: x.trade_type, trader_address: x.trader_address, sender_address: x.sender_address,
      price_bnb: Number(x.price_bnb), bnb_amount: Number(x.bnb_amount), token_amount: Number(x.token_amount),
      block_number: x.block_number, log_index: x.log_index, timestamp: Date.parse(x.block_time), tx_hash: x.tx_hash, platform: x.platform || 'flap',
    }, { emitFactors: false });
  }
  const f = fa.buildFactorMap(addr, Date.parse(seq[seq.length - 1].block_time));
  return { maxW: f.maxBlockBuyWallets, med: f.postSweepMedBlockBuyBnb, hold: f.maxBlockBuyCircPct, n: seq.length, firePriceOk: Math.abs(f.currentPriceBnb - pFire) <= pFire * 1e-6 };
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { for (;;) { const k = i++; if (k >= items.length) return; out[k] = await fn(items[k]); } }));
  return out;
}
(async () => {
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
      // 本臂回合盈亏（引擎官方 FIFO 口径：attributeRounds，按买信号的 pointType 归类）
      const mine = attributeRounds(byTok.get(a) || [], (bt) => {
        const sg = sigById.get(bt.signal_id);
        return sg ? { type: sg.metadata?.pointType?.type || 'unknown' } : null;
      });
      const hhrPnl = mine.rounds.filter((r) => r.type === 'high_hold_retail').reduce((q, r) => q + r.pnl, 0);
      const tf = s.metadata?.trendFactors || {};
      jobs.push({ win, expId: id, addr: a, sym: s.token_symbol || a.slice(0, 10), at: s.created_at, pnl: +hhrPnl.toFixed(8), tf: { currentPriceBnb: tf.currentPriceBnb, marketCap: tf.marketCap, maxBlockBuyCircPct: tf.maxBlockBuyCircPct } });
    }
  }
  console.log(`JOBS=${jobs.length}`);
  let done = 0;
  const res = await pool(jobs, 6, async (j) => {
    try { return { ...j, ...replay(j.addr, j.sym, j.tf, await ticksAsOf(j.addr, j.at)) }; }
    catch (e) { return { ...j, err: String(e.message || e) }; }
    finally { done++; if (done % 200 === 0) console.log(`  …${done}/${jobs.length}`); }
  });
  fs.writeFileSync(OUT, JSON.stringify(res));
  const ok = res.filter((x) => !x.err);
  console.log(`DONE rows=${res.length} ok=${ok.length} err=${res.length - ok.length} firePriceMismatch=${ok.filter((x) => !x.firePriceOk).length} holdMismatch=${ok.filter((x) => Math.abs((x.hold || 0) - (x.tf.maxBlockBuyCircPct || 0)) > 0.15).length}`);
  for (const e of res.filter((x) => x.err).slice(0, 8)) console.log('  ERR', e.win, e.sym, e.err);
})().then(() => process.exit(0)).catch((e) => { console.error('FATAL ' + (e.stack || e)); process.exit(1); });
