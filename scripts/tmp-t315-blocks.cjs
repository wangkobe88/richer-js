#!/usr/bin/env node
// T315：买点前「逐块流动性」剖面（182 跑，只读）。用户 2026-12-09：「好票的流动性是逐步释放的，每个区块都比较饱满；
// 坏票则是区块流动性严重不均衡」——把 ticks 截到 P24 fire 那一笔（按引擎买点时刻的累计买/卖额校准），逐块列买额/卖额/钱包数/块末价。
// 输入：/tmp/t315-blocks-in.json = [{ exp, a, sym, at(P24 信号 created_at), win, pnl, roi, buyVol, sellVol, launchPrice, curVs, label }]
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t315-blocks.cjs     输出 BLOCKS=<json> 行 + 人读表
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config', '.env') });
const { dbManager } = require(path.join(ROOT, 'src', 'services', 'dbManager.js'));
const DUST = 0.001;
const num = (v) => (v == null ? null : Number(v));

(async () => {
  const db = dbManager.getClient();
  const IN = JSON.parse(fs.readFileSync(process.env.IN || '/tmp/t315-blocks-in.json', 'utf8'));
  const out = [];
  for (const t of IN) {
    const at = Date.parse(t.at);
    const from = new Date(at - 130 * 1000).toISOString(), to = new Date(at + 400 * 1000).toISOString();
    const r = await db.from('wss_price_ticks')
      .select('block_time,block_number,log_index,trade_type,trader_address,sender_address,price_bnb,bnb_amount,token_amount,price_outlier,tx_hash')
      .eq('token_address', t.a).gte('block_time', from).lte('block_time', to).limit(6000);
    if (r.error) throw new Error('ticks：' + r.error.message);
    const ticks = r.data.map((x) => ({ ...x, bn: x.block_number, li: x.log_index, amt: num(x.bnb_amount), p: num(x.price_bnb), chain: Date.parse(x.block_time) }))
      .sort((a, b) => a.bn - b.bn || a.li - b.li);
    // 校准：按链上真序累计（≥尘线的 tick），累计买/卖额首次同时到达引擎买点时刻值的那一笔 = fire tick
    let cb = 0, cs = 0, fireIdx = -1;
    for (let i = 0; i < ticks.length; i++) {
      const k = ticks[i];
      if (k.amt >= DUST) { if (k.trade_type === 'buy') cb += k.amt; else if (k.trade_type === 'sell') cs += k.amt; }
      if (cb >= t.buyVol - 1e-6 && cs >= t.sellVol - 1e-6) { fireIdx = i; break; }
    }
    const calib = fireIdx >= 0 ? 'ok' : 'miss';
    if (fireIdx < 0) fireIdx = ticks.findIndex((k) => k.chain * 1000 > at + 1000) - 1;
    const up = ticks.slice(0, fireIdx + 1);
    const t0 = up.length ? up[0].chain : at;
    const blocks = new Map();
    for (const k of up) {
      if (!blocks.has(k.bn)) blocks.set(k.bn, { bn: k.bn, t: ((k.chain - t0) / 1000), buy: 0, sell: 0, wallets: new Set(), n: 0, lastP: null, bundles: new Map() });
      const b = blocks.get(k.bn);
      b.n++;
      if (k.amt >= DUST) {
        const w = k.sender_address || k.trader_address;
        if (k.trade_type === 'buy') { b.buy += k.amt; b.wallets.add(w); } else if (k.trade_type === 'sell') b.sell += k.amt;
      }
      if (k.price_outlier === false && k.p) b.lastP = k.p;
    }
    const bl = [...blocks.values()].sort((a, b) => a.bn - b.bn);
    const totBuy = bl.reduce((s, b) => s + b.buy, 0), totSell = bl.reduce((s, b) => s + b.sell, 0);
    const firstBlock = bl[0] ? bl[0].bn : null;
    // 同 tx（捆绑=同一笔交易里的多钱包买入）首块占比
    const txBuy = new Map();
    for (const k of up) if (k.trade_type === 'buy' && k.amt >= DUST) txBuy.set(k.tx_hash, (txBuy.get(k.tx_hash) || 0) + k.amt);
    const sameTxAsFirst = up.length ? (txBuy.get(up[0].tx_hash) || 0) : 0;
    const lastP = up.length ? [...up].reverse().find((k) => k.price_outlier === false && k.p) : null;
    const row = {
      a: t.a, sym: t.sym, win: t.win, exp: t.exp, label: t.label, pnl: t.pnl, roi: t.roi, calib,
      cumBuy: +cb.toFixed(4), cumSell: +cs.toFixed(4), engBuy: t.buyVol, engSell: t.sellVol,
      nBlocks: bl.length, nBuyBlocks: bl.filter((b) => b.buy > 0).length, firstBlockBuyShare: totBuy ? +(bl[0].buy / totBuy).toFixed(3) : null,
      sameTxFirstShare: totBuy ? +(sameTxAsFirst / totBuy).toFixed(3) : null,
      engCurVs: t.curVs, firePriceBnb: lastP ? lastP.p : null,
      fireAgeSec: +((up[up.length - 1].chain - t0) / 1000).toFixed(0),
      blocks: bl.map((b) => ({ bn: String(b.bn).slice(-4), t: b.t, buy: +b.buy.toFixed(3), sell: +b.sell.toFixed(3), w: b.wallets.size, n: b.n, vs: b.lastP && lastP ? +(((1 + t.curVs / 100) * (b.lastP / lastP.p) - 1) * 100).toFixed(0) : null })),
      ticksAfter: ticks.length - up.length,
    };
    // 卖出侧：本实验该票的卖信号（列名互不重名）
    const s = await db.from('strategy_signals')
      .select('id,created_at,executed,reason,metadata->price,metadata->strategyId,metadata->sellPointType->>type,metadata->sellDebounce,metadata->executed_at,metadata->trendFactors->profitPercent,metadata->trendFactors->drawdownFromHighest,metadata->trendFactors->peakProfitPct,metadata->sellGateLayer->primary')
      .eq('experiment_id', t.exp).eq('token_address', t.a).eq('signal_type', 'SELL').order('created_at').limit(40);
    if (s.error) throw new Error('sell signals：' + s.error.message);
    row.sells = s.data.map((x) => ({ at: x.created_at, ex: x.executed, leg: x.reason, sigPrice: x.price, executedAt: x.executed_at, type: x.type, profit: x.profitPercent, dd: x.drawdownFromHighest, peak: x.peakProfitPct, deb: x.sellDebounce && x.sellDebounce.mode ? x.sellDebounce.mode + (x.sellDebounce.forced ? '(forced)' : '') : x.sellDebounce, blocked: x.primary && x.primary.code }));
    // 买点后 10 分钟内的价格路径（可靠价）：最高/最低 vs 买点
    const after = ticks.slice(fireIdx + 1).filter((k) => k.price_outlier === false && k.p && k.chain <= up[up.length - 1].chain + 600 * 1000);
    if (lastP) {
      let hi = lastP.p, lo = lastP.p, hiAt = 0, loAt = 0, loAfterHi = lastP.p;
      const base = up[up.length - 1].chain;
      for (const k of after) { if (k.p > hi) { hi = k.p; hiAt = (k.chain - base) / 1000; loAfterHi = k.p; } if (k.p < lo) { lo = k.p; loAt = (k.chain - base) / 1000; } if (k.p < loAfterHi) loAfterHi = k.p; }
      row.path10m = { maxVsBuy: +((hi / lastP.p - 1) * 100).toFixed(1), maxAtSec: hiAt, minVsBuy: +((lo / lastP.p - 1) * 100).toFixed(1), minAtSec: loAt, minAfterMaxVsBuy: +((loAfterHi / hi - 1) * 100).toFixed(1) };
    }
    out.push(row);
    const f2 = (v) => (v == null ? '  -  ' : v.toFixed(2));
    console.log(`\n■ ${t.sym} ${t.a}｜${t.win}｜标注：${t.label || '（未标）'}｜回合 ${t.pnl >= 0 ? '+' : ''}${t.pnl.toFixed(4)} B（${t.roi.toFixed(1)}%）｜校准 ${calib}（累计买 ${cb.toFixed(3)}/${t.buyVol.toFixed(3)} 卖 ${cs.toFixed(3)}/${t.sellVol.toFixed(3)}）｜首块买额占比 ${(row.firstBlockBuyShare * 100).toFixed(0)}%｜首笔交易同 tx 买入占比 ${(row.sameTxFirstShare * 100).toFixed(0)}%｜买点涨幅（引擎）${t.curVs}%｜fire 时票龄 ${row.fireAgeSec}s`);
    console.log('   块#(尾4位) 距首笔s  买额B   卖额B  买钱包 tick数  块末价vs发行');
    for (const b of row.blocks) console.log(`   ${b.bn}  ${String(b.t).padStart(5)}  ${f2(b.buy).padStart(7)}  ${f2(b.sell).padStart(7)}  ${String(b.w).padStart(4)}  ${String(b.n).padStart(4)}      ${b.vs == null ? '-' : b.vs + '%'}`);
    console.log(`   买点后 10 分钟：最高 ${row.path10m ? row.path10m.maxVsBuy + '%@' + row.path10m.maxAtSec + 's' : '-'}｜最低 ${row.path10m ? row.path10m.minVsBuy + '%@' + row.path10m.minAtSec + 's' : '-'}｜见顶后最大回撤 ${row.path10m ? row.path10m.minAfterMaxVsBuy + '%' : '-'}`);
    const blockedN = row.sells.filter((x) => !x.ex).length;
    if (blockedN) { const c = {}; for (const x of row.sells.filter((y) => !y.ex)) c[x.blocked || '?'] = (c[x.blocked || '?'] || 0) + 1; console.log(`   被卖出门拦下的信号 ${blockedN} 条：` + Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join('，')); }
    for (const x of row.sells.filter((y) => y.ex)) console.log(`   成交卖出 ${x.executedAt || x.at} 腿=${x.leg} 卖出点位类型=${x.type || '-'} 浮盈=${x.profit == null ? '-' : Number(x.profit).toFixed(1) + '%'} 去抖=${JSON.stringify(x.deb)}`);
  }
  console.log('\nBLOCKS=' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
