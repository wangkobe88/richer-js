#!/usr/bin/env node
/** 只读小查询（本地可跑：单票 + 卖出前后几秒的 tick）——按「引擎实际到达时刻」重放卖出：
 *  卖出信号落库那一刻，引擎手里的最新 tick 是哪一笔；之后第一笔 tick 何时到、价格多少。
 *  信号页把 tick 画在链上 block_time（整秒）、成交▲▼画在墙钟成交时刻，回升 tick 常被画到
 *  卖出标记左边——本脚本用 wss_price_ticks.received_at（collector 收到 tick 的墙钟）还原真序。
 *  用法：node scripts/tmp-sell-arrival-timeline.cjs <expId> <tokenAddress> [padSec=8]
 *  适用：虚拟/实盘实验（回放实验的 tick 不是本进程采的，received_at 不代表引擎到达时刻）。
 *  口径：价格一律 tick.price_bnb（BNB 口径）；signal metadata.price 是 USD 口径（flap 非 BNB
 *  计价盘两者不可直接比）——「决策时最新 tick」以 price_usd 与 metadata.price 逐位相等确认。 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

const [expId, tokenAddress, padArg] = process.argv.slice(2);
if (!expId || !tokenAddress) {
  console.error('用法: node scripts/tmp-sell-arrival-timeline.cjs <expId> <tokenAddress> [padSec=8]');
  process.exit(2);
}
const padSec = Number(padArg) > 0 ? Number(padArg) : 8;
const CHAIN_SLACK_MS = 5000; // block_time（整秒链上时间）早于到达时刻最多数秒：取数窗口两侧放宽，内存里再按 received_at 裁
const iso = (ms) => new Date(ms).toISOString().slice(11, 23);
const num = (v) => (v == null ? null : Number(v));
const pct = (p, base) => (base > 0 ? `${((p / base - 1) * 100).toFixed(1)}%` : '—');

(async () => {
  const db = dbManager.getClient();
  const { data: sigs, error: e1 } = await db.from('strategy_signals')
    .select('id,created_at,metadata') // 表没有 executed_at 列（页面取 metadata.executed_at）
    .eq('experiment_id', expId).eq('token_address', tokenAddress).eq('signal_type', 'SELL')
    .order('created_at', { ascending: true }).limit(50);
  if (e1) throw new Error(e1.message);
  if (!sigs.length) { console.log('该票在本实验没有卖出信号'); return; }

  const times = sigs.map((s) => Date.parse(s.created_at));
  const from = new Date(Math.min(...times) - padSec * 1000 - CHAIN_SLACK_MS).toISOString();
  const to = new Date(Math.max(...times) + padSec * 1000 + CHAIN_SLACK_MS).toISOString();
  const { data: raw, error: e2 } = await db.from('wss_price_ticks')
    .select('block_time,block_number,log_index,trade_type,price_bnb,price_usd,bnb_amount,received_at,price_outlier')
    .eq('token_address', tokenAddress).gte('block_time', from).lte('block_time', to)
    .limit(5000);
  if (e2) throw new Error(e2.message);
  const ticks = (raw || []).filter((t) => t.price_outlier === false && t.price_usd != null && t.received_at)
    .map((t) => ({ ...t, recv: Date.parse(t.received_at), chain: Date.parse(t.block_time), p: num(t.price_bnb), pu: num(t.price_usd) }))
    .sort((a, b) => a.recv - b.recv || a.block_number - b.block_number);

  const row = (t) => [
    '到达', iso(t.recv), '| 链上', iso(t.chain), '| 块', t.block_number, '|', String(t.trade_type).padEnd(4),
    '| BNB价', t.p.toExponential(4), '| 金额', num(t.bnb_amount).toFixed(4),
  ].join(' ');

  for (const s of sigs) {
    const m = s.metadata || {};
    const tf = m.trendFactors || {};
    const T = Date.parse(s.created_at);
    const priceUsd = num(m.price);
    const buyBnb = num(tf.buyPriceBnb);
    const win = ticks.filter((t) => t.recv >= T - padSec * 1000 && t.recv <= T + padSec * 1000);
    const before = win.filter((t) => t.recv <= T);
    const after = win.filter((t) => t.recv > T);
    const last = before[before.length - 1] || null;
    const next = after[0] || null;
    const exact = !!(last && priceUsd != null && last.pu === priceUsd);

    console.log(`\n==== 卖出信号 ${s.id} | 落库 ${s.created_at} | 成交 ${m.executed_at || '—'} | 腿 ${m.strategyId || '—'} | 去抖 ${JSON.stringify(m.sellDebounce || null)}`);
    console.log(`信号价 ${m.price}（USD 口径）| 浮盈 ${tf.profitPercent != null ? tf.profitPercent.toFixed(2) + '%' : '—'} | 买价(BNB) ${buyBnb || '—'}`);
    if (last) {
      console.log(`▸ 决策时引擎手里的最新 tick：到达 ${last.received_at}（早于信号 ${T - last.recv} ms）| ${last.trade_type} | BNB价 ${last.p.toExponential(4)} ${buyBnb ? '(较买价 ' + pct(last.p, buyBnb) + ')' : ''} | price_usd 与信号价逐位相等=${exact ? '是' : '否'}`);
    } else console.log('▸ 决策时窗口内没有已到达的 tick');
    if (next) {
      console.log(`▸ 之后第一笔 tick：到达 ${next.received_at}（晚于信号 ${next.recv - T} ms）| ${next.trade_type} | BNB价 ${next.p.toExponential(4)}${last ? '（较决策时 ' + pct(next.p, last.p) + '）' : ''}`);
    }
    console.log(`—— 前后 ${padSec}s 内到达的 tick（按到达时刻）——`);
    for (const t of win) console.log(`${t.recv <= T ? '  ' : '→ '}${row(t)}`);
  }
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
