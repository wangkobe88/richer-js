#!/usr/bin/env node
// T315：P24 全部成交回合的买点前「逐秒 / 逐块流动性」原料（182 跑，只读；每票一个单票时间范围查询）。
// 用户理念（2026-12-09）：好票=慢速拉盘（流动性缓慢均匀释放）或 拉盘后横盘（本质也是慢速释放）；
//   流动性不能集中在购买前；流动性不够=不强势不做；强势币回调没问题、弱势币不要。
// 截断：按链上真序累计（≥尘线 0.001），累计买/卖额首次同时到达引擎买点时刻值的那一笔 = fire tick；
//   校准不上则回退=信号时刻之前的整个链上秒。
// 输入：IN 环境变量（缺省 /tmp/t315-pop-in.json）= [{ exp, a, win, at, buyVol, sellVol, curVs }]（由本地 p24rounds 生成）
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t315-blocks-pop.cjs > /tmp/t315-pop-out.txt   （约 556 票 1 分钟）
// 输出：POP=<json> 行：每票 { a, win, calib, fireAgeSec, secBuy[], secSell[], secEnd[], blkBuy[], blkSell[], maxVsBefore, ddBefore }
//   secEnd[s] = 第 s 秒末可靠价相对买点价的涨幅 %（买点=0）；maxVsBefore/ddBefore = 买点前相对买点价的最高 / 最大回撤
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
const DUST = 0.001;
const num = (v) => (v == null ? null : Number(v));
const r3 = (v) => +v.toFixed(3);
const r0 = (v) => +v.toFixed(0);

(async () => {
  const db = dbManager.getClient();
  const IN = JSON.parse(fs.readFileSync(process.env.IN || '/tmp/t315-pop-in.json', 'utf8'));
  const out = [];
  let done = 0;
  for (const t of IN) {
    const at = Date.parse(t.at);
    const from = new Date(at - 125 * 1000).toISOString(), to = new Date(at + 2000).toISOString();
    const r = await db.from('wss_price_ticks')
      .select('block_time,block_number,log_index,trade_type,price_bnb,bnb_amount,price_outlier')
      .eq('token_address', t.a).gte('block_time', from).lte('block_time', to).limit(6000);
    if (r.error) throw new Error('ticks：' + r.error.message);
    const ticks = r.data.map((x) => ({ bn: x.block_number, li: x.log_index, tt: x.trade_type, amt: num(x.bnb_amount), p: num(x.price_bnb), ok: x.price_outlier === false, chain: Date.parse(x.block_time) }))
      .sort((a, b) => a.bn - b.bn || a.li - b.li);
    let cb = 0, cs = 0, fireIdx = -1;
    for (let i = 0; i < ticks.length; i++) {
      const k = ticks[i];
      if (k.amt >= DUST) { if (k.tt === 'buy') cb += k.amt; else if (k.tt === 'sell') cs += k.amt; }
      if (cb >= t.buyVol - 1e-6 && cs >= t.sellVol - 1e-6) { fireIdx = i; break; }
    }
    const calib = fireIdx >= 0 ? 'ok' : 'miss';
    if (fireIdx < 0) { const cut = Math.floor(at / 1000) * 1000; fireIdx = -1; for (let i = 0; i < ticks.length; i++) if (ticks[i].chain < cut) fireIdx = i; }
    const up = ticks.slice(0, fireIdx + 1);
    const row = { a: t.a, win: t.win, calib, n: up.length };
    if (!up.length) { out.push(row); continue; }
    const t0 = up[0].chain;
    const fireP = [...up].reverse().find((k) => k.ok && k.p);
    const base = fireP ? fireP.p : null, anchor = base ? (1 + t.curVs / 100) : null;
    const secs = new Map(), blks = new Map();
    let runMax = -Infinity, maxRel = -Infinity, maxDd = 0;
    for (const k of up) {
      const s = Math.floor((k.chain - t0) / 1000);
      if (!secs.has(s)) secs.set(s, { b: 0, sl: 0, end: null });
      const e = secs.get(s);
      if (!blks.has(k.bn)) blks.set(k.bn, { b: 0, sl: 0 });
      const b = blks.get(k.bn);
      if (k.amt >= DUST) { if (k.tt === 'buy') { e.b += k.amt; b.b += k.amt; } else if (k.tt === 'sell') { e.sl += k.amt; b.sl += k.amt; } }
      if (k.ok && k.p) { e.end = k.p; if (k.p > runMax) runMax = k.p; if (runMax > 0) maxDd = Math.max(maxDd, (1 - k.p / runMax) * 100); }
    }
    row.fireAgeSec = Math.floor((up[up.length - 1].chain - t0) / 1000);
    row.cumBuy = r3(cb); row.cumSell = r3(cs);
    const S = Math.max(...secs.keys());
    row.secBuy = []; row.secSell = []; row.secEnd = [];
    for (let s = 0; s <= S; s++) {
      const e = secs.get(s);
      row.secBuy.push(e ? r3(e.b) : 0); row.secSell.push(e ? r3(e.sl) : 0);
      row.secEnd.push(e && e.end && base ? r0((e.end / base - 1) * 100) : null);
    }
    const order = [...blks.keys()].sort((x, y) => x - y);
    row.blkBuy = order.map((k) => r3(blks.get(k).b)); row.blkSell = order.map((k) => r3(blks.get(k).sl));
    row.ddBefore = r0(maxDd);           // 买点前价格相对此前运行最高的最大回撤 %（回调幅度）
    out.push(row);
    if (++done % 50 === 0) console.error('进度 ' + done + '/' + IN.length);
  }
  console.log('POP=' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
