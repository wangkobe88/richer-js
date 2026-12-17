#!/usr/bin/env node
'use strict';
// T317 续四 单测夹具导出（只读；182 工作树内跑、须临时覆盖上带 _sweepBlockStats 的 FA）：
//   OUT=<夹具 json> node <本文件>
// 每张票：fire tick 之前引擎喂过的 ticks（尘门 0.001、链上序）压成紧凑数组 + 真 FA 重放读数（期望值）。
const fs = require('fs');
const path = require('path');
const FA = require(path.join(process.cwd(), 'src/services/FourMemeFactorAggregator.js'));
const { dbManager } = require(path.join(process.cwd(), 'src/services/dbManager'));
const db = dbManager.getClient();
const OUT = process.env.OUT;
if (!OUT) { console.error('用法：OUT=<夹具 json> node <本文件>'); process.exit(2); }
if (typeof FA.sweepBlockStats !== 'function') throw new Error('工作树 FA 没有 _sweepBlockStats——先覆盖带新键的 FA');
const D = '/home/ubuntu/t317-cleanup-20261214/derived';
const ROWS = JSON.parse(fs.readFileSync(path.join(D, 'scan/rows.json'), 'utf8'));
const DUST = 0.001;
// [标签, 窗口, 实验, 地址, 买信号时刻, 结果%]  —— V3 票的时刻取自实验行；V1 票取自归档
const TOKENS = [
  ['V3-hit', 'w1', '873eecc8-ad61-46c9-90c5-89d305ebc478', '0x26a6acff523e6bae431a44b35beea9768aac7777', '2026-12-05T10:24:29.55+00:00', -68.7],   // 币安英雄
  ['V3-hit', 'w1', '873eecc8-ad61-46c9-90c5-89d305ebc478', '0x7deae31c2e19a0ea17f9547cc15282f5478b7777', '2026-12-06T08:46:26+00:00', -61.4],       // GOAT
  ['V3-hit', 'w3', '2260853e-d0d6-4707-b389-f1bac803a7bc', '0x8948e3327a29556a8fe3f80040df1ae4285f7777', null, -58.9],                               // 宝贝狗
  ['V3-hit', 'w3', '2260853e-d0d6-4707-b389-f1bac803a7bc', '0x986d41fd180a8b0fcaf82c835f72978a0df97777', null, -52.0],                               // 团结
  ['V3-keep', 'w4', '798aa732-d8fa-4c2b-a7d4-e7e55b249398', '0xb9bef596a351fd5eb8cf44f127bd314ddc8b7777', null, 125.5],   // 扭羊歌
  ['V3-keep', 'w4', '798aa732-d8fa-4c2b-a7d4-e7e55b249398', '0xe485060cc70ac6ae72e007300bebf92cea207777', null, 53.6],    // GOAT
];
const V1 = { w1: '239e384f-6317-4d03-9fc1-c2362e944979', w2: 'd89ff37f-5b69-4af0-99fd-900a0a97a5ab', w3: '40254687-4d1f-4de6-9e7a-01856ce5d409', w4: 'fd6696a2-eb5e-43d0-b989-22bde5a21c8e' };
const TOKENS_V1 = [
  ['V1-hit', 'w1', '0xe60bacfd6c7b4cc51ef9f659c67aed75bd6dffff', -64.6],   // 加密领头羊
  ['V1-hit', 'w3', '0x1951cceab8d616c61ee7f394b36e9b8d9a1a7777', -33.7],   // 万众一心
  ['V1-keep', 'w2', '0xc1b4ed1a070fbbe0bdb45fd6ef3980a7794effff', 24.8],   // BNB DOG（离线中位 0.033：离线最近的赢家）
  ['V1-keep', 'w4', '0x91af9dc8e6be0451c03ed38cb8fabd2cdd0bffff', 17.1],   // 何一羊来
];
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
(async () => {
  const out = [];
  const jobs = [];
  // V3 票：从实验行取买信号时刻与 fire 帧
  for (const [tag, win, expId, addrFix, atFix, roi] of TOKENS) {
    const { data: sigs, error } = await db.from('strategy_signals').select('token_address,token_symbol,created_at,metadata')
      .eq('experiment_id', expId).eq('action', 'buy').eq('executed', true).limit(1000);
    if (error) throw new Error(error.message);
    const hs = sigs.filter((s) => s.metadata?.pointType?.type === 'high_hold_retail' && (!addrFix || s.token_address.toLowerCase() === addrFix));
    const s = hs[0];
    if (!s) throw new Error('找不到买信号 ' + win + ' ' + roi);
    jobs.push({ tag, win, addr: s.token_address.toLowerCase(), sym: s.token_symbol, at: s.created_at, tf: s.metadata.trendFactors || {}, roi });
  }
  // V1 票：归档 tokens.json 的首买时刻 + rows.json 的 fire 帧
  const ARCH = JSON.parse(fs.readFileSync(path.join(D, 'tokens.json'), 'utf8'));
  for (const [tag, win, addr, roi] of TOKENS_V1) {
    const t = ARCH[V1[win]].tokens.find((x) => x.a === addr);
    const tf = ((ROWS[win] || []).find((x) => x.addr === addr) || {}).tf;
    if (!t || !tf) throw new Error('V1 归档缺 ' + addr);
    jobs.push({ tag, win, addr, sym: t.sym, at: t.firstAt, tf, roi });
  }
  for (const j of jobs) {
    const pFire = j.tf.currentPriceBnb;
    const rows = (await ticksAsOf(j.addr, j.at)).filter((x) => Number(x.bnb_amount) >= DUST && x.block_number != null)
      .sort((a, b) => a.block_number - b.block_number || a.log_index - b.log_index);
    let cut = -1;
    for (let i = rows.length - 1; i >= 0; i--) { if (Math.abs(Number(rows[i].price_bnb) - pFire) <= pFire * 1e-6) { cut = i; break; } }
    if (cut < 0) throw new Error('fire tick 未匹配 ' + j.sym);
    const seq = rows.slice(0, cut + 1);
    const t0 = Date.parse(seq[0].block_time), bn0 = seq[0].block_number;
    const wIdx = new Map();
    const compact = seq.map((x) => {
      const w = String(x.sender_address || x.trader_address || '').toLowerCase();
      if (!wIdx.has(w)) wIdx.set(w, wIdx.size);
      return [x.block_number - bn0, x.log_index, x.trade_type === 'buy' ? 1 : 0, wIdx.get(w), Number(x.price_bnb),
        Math.round(Number(x.bnb_amount) * 1e6) / 1e6, Math.round(Number(x.token_amount) / 1000), Date.parse(x.block_time) - t0];
    });
    // 真 FA 重放读数（期望值）
    const supply = j.tf.marketCap / pFire;
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 4 }, maintainClassifierTracks: false }, null);
    fa.registerToken(j.addr, { createdAtMs: t0, totalSupply: supply, symbol: String(j.sym), platform: seq[0].platform || 'flap' });
    seq.forEach((x, k) => fa.processTick({
      token_address: j.addr, trade_type: x.trade_type, trader_address: x.trader_address, sender_address: x.sender_address,
      price_bnb: Number(x.price_bnb), bnb_amount: Number(x.bnb_amount), token_amount: Number(x.token_amount),
      block_number: x.block_number, log_index: x.log_index, timestamp: Date.parse(x.block_time), tx_hash: x.tx_hash || ('0x' + k), platform: x.platform || 'flap',
    }, { emitFactors: false }));
    const f = fa.buildFactorMap(j.addr, Date.parse(seq[seq.length - 1].block_time));
    out.push({ tag: j.tag, sym: j.sym, win: j.win, addr: j.addr, roi: j.roi, platform: seq[0].platform || 'flap', supply,
      maxBlockBuySupply: j.tf.marketCap, firePriceBnb: pFire, n: compact.length, nWallets: wIdx.size, rows: compact,
      expect: { maxW: f.maxBlockBuyWallets, med: f.postSweepMedBlockBuyBnb, hold: f.maxBlockBuyCircPct } });
    console.log(`${j.tag} ${j.win} ${j.sym} ${j.addr}｜ticks ${compact.length} 钱包 ${wIdx.size}｜FA: maxW ${f.maxBlockBuyWallets} med ${f.postSweepMedBlockBuyBnb} hold ${f.maxBlockBuyCircPct}｜结果 ${j.roi}%`);
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log('FIXTURE_DONE ' + out.length + ' bytes=' + fs.statSync(OUT).size);
})().then(() => process.exit(0)).catch((e) => { console.error('FATAL ' + (e.stack || e)); process.exit(1); });
