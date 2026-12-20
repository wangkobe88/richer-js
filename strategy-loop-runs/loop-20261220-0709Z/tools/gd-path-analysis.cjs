#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const REPO_ROOT = process.env.RJ_ROOT || '/home/ubuntu/richer-js-loop';
require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));

const TOKENS = [
  { sym: 'CHEPE', addr: '0x89a2b755de7dd7a4623e7da16d412bab83e17777', arm: 'gd1', entryIso: '2026-12-18T16:26:41.2Z', exitIso: '2026-12-18T16:30:43Z', cost: 0.2, tokens: 25760.358225949723, sellBnb: 0.24846332385846256, leg: 'sell_17_0 profitLockExit', windowKey: 'w0' },
  { sym: 'Fsoul', addr: '0x410c436566de602735fce487de9cb5840ee07777', arm: 'gd1', entryIso: '2026-12-19T14:56:41.95Z', exitIso: '2026-12-19T15:00:14Z', cost: 0.2, tokens: 25892.74338293573, sellBnb: 0.22735242893704025, leg: 'sell_17_0 profitLockExit', windowKey: 'w0' },
  { sym: '串子', addr: '0x6a84438a4b7551529669564022dff424ccd17777', arm: 'gd1', entryIso: '2026-12-16T02:51:58.4Z', exitIso: '2026-12-16T02:53:11Z', cost: 0.2, tokens: 25145.48571991491, sellBnb: 0.16045632015269354, leg: 'sell_2_1 下跌止损A', windowKey: 'w1' },
  { sym: 'Devbuy', addr: '0x870724bf35cd8c773b619e29d95b9b1566327777', arm: 'gd1', entryIso: '2026-12-16T12:10:19.2Z', exitIso: '2026-12-16T12:11:52Z', cost: 0.2, tokens: 20612.03116803035, sellBnb: 0.20249083031230428, leg: 'sell_0_0 断流止损', windowKey: 'w1' },
  { sym: 'KATAKANA', addr: '0xcaa0386fe5553bf5385888ae3ce1bb86a6b27777', arm: 'gd2', entryIso: '2026-12-17T21:38:27.25Z', exitIso: '2026-12-17T21:45:12Z', cost: 0.2, tokens: 19989.388894310898, sellBnb: 0.2711314682894505 + 0.12759714363198582 + 0.1085142647585704, leg: '毕业止盈①+收益100%止盈+profitLock', windowKey: 'w1' },
];

const TICK_COLS = 'id,token_address,trade_type,trader_address,sender_address,price_bnb,bnb_amount,block_number,block_time,log_index,price_outlier';
async function fetchTicks(db, token) {
  const out = [];
  let cur = null;
  for (;;) {
    let q = db.from('wss_price_ticks').select(TICK_COLS).eq('token_address', token);
    if (cur != null) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error('ticks query fail: ' + error.message);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}
function norm(rows) {
  return rows.filter(r => r.price_outlier !== true).map(r => ({
    t: Date.parse(r.block_time), price: Number(r.price_bnb), bn: Number(r.block_number) || 0, li: Number(r.log_index) || 0,
    id: Number(r.id) || 0, type: String(r.trade_type || '').toLowerCase(), bnb: Number(r.bnb_amount) || 0,
  })).filter(x => x.price > 0 && Number.isFinite(x.t))
    .sort((a, b) => (a.bn - b.bn) || (a.li - b.li) || (a.t - b.t) || (a.id - b.id));
}
function pct(a, b) { if (!(a > 0) || !(b > 0)) return null; return +((b / a - 1) * 100).toFixed(2); }
function iso(ms) { return new Date(ms).toISOString(); }
function lastAtOrBefore(ticks, ms) { let r = null; for (const t of ticks) { if (t.t <= ms) r = t; else break; } return r; }
function firstAfter(ticks, ms) { for (const t of ticks) if (t.t > ms) return t; return null; }

function analyze(meta, rows) {
  const ticks = norm(rows);
  const t0 = ticks[0];
  const entryMs = Date.parse(meta.entryIso), exitMs = Date.parse(meta.exitIso);
  // first tick chain-order may not be earliest timestamp? use min t for launch anchor
  const launch = ticks.reduce((a, b) => (b.t < a.t ? b : a), ticks[0]);
  let ath = ticks[0]; for (const t of ticks) if (t.price > ath.price) ath = t;
  const firstHit500 = ticks.find(t => t.price >= launch.price * 6) || null;
  const preEntryTicks = ticks.filter(t => t.t <= entryMs);
  const postEntryTicks = ticks.filter(t => t.t > entryMs);
  const preEntryAth = preEntryTicks.reduce((a, b) => (!a || b.price > a.price ? b : a), null);
  const inTrade = ticks.filter(t => t.t > entryMs && t.t <= exitMs);
  const tradeAth = inTrade.reduce((a, b) => (!a || b.price > a.price ? b : a), null);
  const tradeLow = inTrade.reduce((a, b) => (!a || b.price < a.price ? b : a), null);
  const postEntryAth = postEntryTicks.reduce((a, b) => (!a || b.price > a.price ? b : a), null);
  const postExitTicks = ticks.filter(t => t.t > exitMs);
  const postExitAth = postExitTicks.reduce((a, b) => (!a || b.price > a.price ? b : a), null);
  const entryPriceVirtual = meta.cost / meta.tokens;
  const exitPriceVirtual = meta.sellBnb / meta.tokens;
  const tickAtEntry = lastAtOrBefore(ticks, entryMs);
  const tickAfterEntry = firstAfter(ticks, entryMs);
  const tickAtExit = lastAtOrBefore(ticks, exitMs);
  const horizons = [10, 30, 60, 120, 180, 300, 600, 1800, 3600, 7200, 21600, 43200];
  const horizonStats = {};
  for (const h of horizons) {
    const end = entryMs + h * 1000;
    const seg = ticks.filter(t => t.t > entryMs && t.t <= end);
    if (!seg.length) { horizonStats[h + 's'] = null; continue; }
    const mx = seg.reduce((a, b) => (b.price > a.price ? b : a), seg[0]);
    horizonStats[h + 's'] = {
      ticks: seg.length,
      lastPrice: seg[seg.length - 1].price,
      lastVsEntryTickPct: tickAfterEntry ? pct(tickAfterEntry.price, seg[seg.length - 1].price) : null,
      lastVsVirtualEntryPct: pct(entryPriceVirtual, seg[seg.length - 1].price),
      maxPrice: mx.price,
      maxGainVsEntryTickPct: tickAfterEntry ? pct(tickAfterEntry.price, mx.price) : null,
      maxGainVsVirtualEntryPct: pct(entryPriceVirtual, mx.price),
      minPrice: seg.reduce((a, b) => Math.min(a, b.price), Infinity),
      minDropVsVirtualEntryPct: pct(entryPriceVirtual, seg.reduce((a, b) => Math.min(a, b.price), Infinity)),
    };
  }
  return {
    sym: meta.sym, addr: meta.addr, arm: meta.arm, windowKey: meta.windowKey, leg: meta.leg,
    entryIso: meta.entryIso, exitIso: meta.exitIso,
    realizedRoiPct: +((meta.sellBnb / meta.cost - 1) * 100).toFixed(2),
    reliableTicks: ticks.length,
    launch: { at: iso(launch.t), price: launch.price },
    entryPriceVirtual, exitPriceVirtual,
    tickAtEntry: tickAtEntry ? { at: iso(tickAtEntry.t), price: tickAtEntry.price, vsLaunchPct: pct(launch.price, tickAtEntry.price) } : null,
    tickAfterEntry: tickAfterEntry ? { at: iso(tickAfterEntry.t), price: tickAfterEntry.price, vsLaunchPct: pct(launch.price, tickAfterEntry.price) } : null,
    tickAtExit: tickAtExit ? { at: iso(tickAtExit.t), price: tickAtExit.price, vsLaunchPct: pct(launch.price, tickAtExit.price) } : null,
    virtualEntryVsTickEntryPct: tickAtEntry ? pct(tickAtEntry.price, entryPriceVirtual) : null,
    globalAth: { at: iso(ath.t), price: ath.price, gainVsLaunchPct: pct(launch.price, ath.price), secAfterLaunch: Math.round((ath.t - launch.t) / 1000), relToEntrySec: Math.round((ath.t - entryMs) / 1000) },
    firstHit500Pct: firstHit500 ? { at: iso(firstHit500.t), price: firstHit500.price, secAfterLaunch: Math.round((firstHit500.t - launch.t) / 1000), relToEntrySec: Math.round((firstHit500.t - entryMs) / 1000) } : null,
    preEntryAth: preEntryAth ? { at: iso(preEntryAth.t), price: preEntryAth.price, gainVsLaunchPct: pct(launch.price, preEntryAth.price) } : null,
    tradeAth: tradeAth ? { at: iso(tradeAth.t), price: tradeAth.price, gainVsVirtualEntryPct: pct(entryPriceVirtual, tradeAth.price), secIntoHold: Math.round((tradeAth.t - entryMs) / 1000) } : null,
    tradeLow: tradeLow ? { at: iso(tradeLow.t), price: tradeLow.price, dropVsVirtualEntryPct: pct(entryPriceVirtual, tradeLow.price), secIntoHold: Math.round((tradeLow.t - entryMs) / 1000) } : null,
    postEntryAth: postEntryAth ? { at: iso(postEntryAth.t), price: postEntryAth.price, gainVsVirtualEntryPct: pct(entryPriceVirtual, postEntryAth.price), gainVsEntryTickPct: tickAfterEntry ? pct(tickAfterEntry.price, postEntryAth.price) : null, secAfterEntry: Math.round((postEntryAth.t - entryMs) / 1000) } : null,
    postExitAth: postExitAth ? { at: iso(postExitAth.t), price: postExitAth.price, gainVsVirtualEntryPct: pct(entryPriceVirtual, postExitAth.price), gainVsExitPct: pct(exitPriceVirtual, postExitAth.price), secAfterExit: Math.round((postExitAth.t - exitMs) / 1000) } : null,
    holdSec: Math.round((exitMs - entryMs) / 1000),
    horizonStats,
    lastTick: { at: iso(ticks[ticks.length - 1].t), price: ticks[ticks.length - 1].price, vsLaunchPct: pct(launch.price, ticks[ticks.length - 1].price) },
    // minute bars from entry-2m to entry+15m
    minuteBarsAroundEntry: (() => {
      const start = entryMs - 120000, end = entryMs + 900000;
      const map = new Map();
      for (const t of ticks) {
        if (t.t < start || t.t > end) continue;
        const idx = Math.floor((t.t - start) / 60000);
        if (!map.has(idx)) map.set(idx, { at: iso(start + idx * 60000), open: t.price, high: t.price, low: t.price, close: t.price, buy: 0, sell: 0, n: 0 });
        const b = map.get(idx);
        b.high = Math.max(b.high, t.price); b.low = Math.min(b.low, t.price); b.close = t.price; b.n++;
        if (t.type === 'buy') b.buy += t.bnb; else b.sell += t.bnb;
      }
      return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => ({
        at: b.at, open: b.open, high: b.high, low: b.low, close: b.close,
        n: b.n, buyBnb: +b.buy.toFixed(4), sellBnb: +b.sell.toFixed(4),
        closeVsLaunchPct: pct(launch.price, b.close),
      }));
    })(),
  };
}

async function main() {
  const db = dbManager.getClient();
  const out = [];
  for (const meta of TOKENS) {
    const rows = await fetchTicks(db, meta.addr);
    const r = analyze(meta, rows);
    out.push(r);
    console.log(`\n=== ${meta.sym} (${meta.arm}/${meta.windowKey}) realized=${r.realizedRoiPct}% hold=${r.holdSec}s leg=${meta.leg}`);
    console.log(`launch ${r.launch.at} price ${r.launch.price}`);
    console.log(`globalATH ${r.globalAth.at} +${r.globalAth.gainVsLaunchPct}% (relEntry ${r.globalAth.relToEntrySec}s) | firstHit500 ${JSON.stringify(r.firstHit500Pct)}`);
    console.log(`entry ${r.entryIso} virtualPrice ${r.entryPriceVirtual.toExponential(4)} tickAtEntry vsLaunch ${r.tickAtEntry?.vsLaunchPct}% tickAfterEntry ${r.tickAfterEntry?.at} vsLaunch ${r.tickAfterEntry?.vsLaunchPct}%`);
    console.log(`tradeAth ${JSON.stringify(r.tradeAth)} | tradeLow ${JSON.stringify(r.tradeLow)} | postEntryAth ${JSON.stringify(r.postEntryAth)} | postExitAth ${JSON.stringify(r.postExitAth)}`);
    console.log('horizons:', JSON.stringify(r.horizonStats, null, 0));
    console.log('minuteBars:', JSON.stringify(r.minuteBarsAroundEntry));
  }
  const outPath = process.argv[2] || '/tmp/gd-path-analysis.json';
  fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), tokens: out }, null, 2));
  console.log('\nWROTE ' + outPath);
  process.exit(0);
}
main().catch(e => { console.error(e.stack || e); process.exit(1); });
