#!/usr/bin/env node
'use strict';
// P-20261220-3 五窗 A/B 实际释放交易分析（182 只读）
// 读取对照/实验两臂 trades + executed buy signals，比较逐票盈亏，输出新增/丢失/变化票与金狗结果。
const fs = require('fs');
const path = require('path');
const REPO_ROOT = process.env.RJ_ROOT || '/home/ubuntu/richer-js-loop-p3';
require(require.resolve('dotenv', { paths: [REPO_ROOT] })).config({ path: path.join(REPO_ROOT, 'config/.env') });
const { dbManager } = require(path.join(REPO_ROOT, 'src/services/dbManager.js'));
const { ExperimentStatsService } = require(path.join(REPO_ROOT, 'src/web/services/ExperimentStatsService.js'));

const WINDOWS = {
  control: [
    ['w0','02512262-cec9-4bcc-9850-9500d1761d87'],
    ['w1','9d2766b2-0060-43ee-a114-00e6c83bfce9'],
    ['w2','2335c78b-d2bb-4920-b1fb-f49166014161'],
    ['w3','bd51ccd9-eb5d-4a87-b581-ac1603fdf415'],
    ['w4','75a6b3f9-d4fb-4ac4-81fc-247004aaa98a'],
  ],
  treatment: [
    ['w0','87be5637-d489-42d4-8597-1ce38926d510'],
    ['w1','d7b6cf3b-8449-43f9-a37f-31a482b84101'],
    ['w2','60579609-e2e3-458d-b7b9-d2c78eb427c2'],
    ['w3','ec4aa1c0-b2c3-4d1f-99a2-03255b73b8f0'],
    ['w4','1ec9b839-7d79-4254-ad87-21c3bac7a871'],
  ],
};
const GOLDEN = JSON.parse(fs.readFileSync(path.join(__dirname, '../review/early_low_exact_sell_overblocking.json'), 'utf8')).goldenNewlyRecallable || [];
const goldenByAddr = new Map(GOLDEN.map(g => [g.addr, g]));

async function fetchAll(mk) {
  const out = []; let cur = null;
  for (;;) {
    let q = mk(); if (cur) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(error.message);
    out.push(...data); if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}
const sgn = (x, n=4) => (x >= 0 ? '+' : '') + x.toFixed(n);

async function loadArm(db, svc, exps) {
  const tokenMap = new Map(); // addr -> {addr, window, pnl, cost, received, trades:n, buys, sells, entryTs, exitTs, symbol, types:Set, signalTypes:[]}
  for (const [wk, expId] of exps) {
    const trades = await fetchAll(() => db.from('trades').select('*').eq('experiment_id', expId));
    const sigs = await fetchAll(() => db.from('strategy_signals').select('id,token_address,token_symbol,action,executed,created_at,metadata').eq('experiment_id', expId).eq('action', 'buy').eq('executed', true));
    const okT = trades.filter(t => t.status === 'success' || t.trade_status === 'success');
    const sigByTok = new Map();
    for (const s of sigs) {
      const a = String(s.token_address);
      if (!sigByTok.has(a)) sigByTok.set(a, []);
      sigByTok.get(a).push(s);
    }
    const tokens = [...new Set([...okT.map(t => String(t.token_address)), ...sigs.map(s => String(s.token_address))])];
    for (const a of tokens) {
      const rows = okT.filter(t => String(t.token_address) === a);
      if (!rows.length) continue;
      const official = svc.calculateTokenPnL(a, trades);
      if (!official) continue;
      const ss = sigByTok.get(a) || [];
      const times = rows.map(t => Date.parse(t.created_at || t.executed_at)).filter(Number.isFinite).sort((x,y)=>x-y);
      // 逐类型回合归属（看该票被哪些点位类型买过）
      let types = new Set();
      for (const s of ss) { const ty = s.metadata && s.metadata.pointType && s.metadata.pointType.type; if (ty) types.add(ty); }
      tokenMap.set(a, {
        addr: a, window: wk, pnl: official.totalReceived + official.remainingCost - official.totalSpent,
        cost: official.totalSpent, received: official.totalReceived, remainingCost: official.remainingCost,
        nTrades: rows.length, nBuys: rows.filter(t => (t.trade_direction||'').toLowerCase()==='buy').length,
        nSells: rows.filter(t => (t.trade_direction||'').toLowerCase()==='sell').length,
        entryTs: times[0] || null, exitTs: times[times.length-1] || null,
        symbol: ss.find(s=>s.token_symbol)?.token_symbol || rows.find(r=>r.token_symbol)?.token_symbol || null,
        types: [...types],
        signalTypes: ss.map(s=>({type: s.metadata?.pointType?.type, at: s.created_at, sigId: s.id})),
      });
    }
  }
  return tokenMap;
}

(async () => {
  const db = dbManager.getClient();
  const svc = new ExperimentStatsService();
  const ctl = await loadArm(db, svc, WINDOWS.control);
  const trt = await loadArm(db, svc, WINDOWS.treatment);
  const newAddrs = [...trt.keys()].filter(a => !ctl.has(a));
  const lostAddrs = [...ctl.keys()].filter(a => !trt.has(a));
  const changed = [...ctl.keys()].filter(a => trt.has(a) && Math.abs(ctl.get(a).pnl - trt.get(a).pnl) > 1e-9);
  const newTokens = newAddrs.map(a => {
    const t = trt.get(a); const g = goldenByAddr.get(a);
    const holdSec = t.entryTs && t.exitTs ? Math.round((t.exitTs - t.entryTs)/1000) : null;
    return { ...t, roiPct: t.cost > 0 ? +(t.pnl / t.cost * 100).toFixed(2) : null, holdSec,
      golden: !!g, goldenSymbol: g ? g.symbol : null,
      isW01: t.window === 'w0' || t.window === 'w1' };
  }).sort((a,b) => (a.window.localeCompare(b.window)) || (b.pnl - a.pnl));
  const sortedByRoi = [...newTokens].sort((a,b)=>b.roiPct-a.roiPct);
  const mean = (arr) => arr.length ? arr.reduce((s,x)=>s+x,0)/arr.length : 0;
  const exTop = (k) => {
    const rest = sortedByRoi.slice(k);
    return { tokens: rest.length, meanRoiPct: +mean(rest.map(x=>x.roiPct)).toFixed(2), sumPnlBnb: +rest.reduce((s,x)=>s+x.pnl,0).toFixed(4), wins: rest.filter(x=>x.pnl>0).length };
  };
  const summary = {
    controlTokens: ctl.size, treatmentTokens: trt.size, newTokenCount: newTokens.length, lostTokens: lostAddrs.length, changedExistingTokens: changed.length,
    lostAddrs, changedAddrs: changed,
    newSummary: {
      sumPnlBnb: +newTokens.reduce((s,x)=>s+x.pnl,0).toFixed(4),
      costBnb: +newTokens.reduce((s,x)=>s+x.cost,0).toFixed(4),
      wins: newTokens.filter(x=>x.pnl>0).length,
      winRatePct: +(newTokens.filter(x=>x.pnl>0).length/Math.max(1,newTokens.length)*100).toFixed(2),
      meanRoiPct: +mean(newTokens.map(x=>x.roiPct)).toFixed(2),
      medianRoiPct: +[...newTokens.map(x=>x.roiPct)].sort((a,b)=>a-b)[Math.floor(newTokens.length/2)].toFixed(2),
      exTop1: exTop(1), exTop2: exTop(2), exTop3: exTop(3),
      byWindow: Object.fromEntries(['w0','w1','w2','w3','w4'].map(w => {
        const xs = newTokens.filter(x=>x.window===w);
        return [w, { n: xs.length, wins: xs.filter(x=>x.pnl>0).length, pnlBnb: +xs.reduce((s,x)=>s+x.pnl,0).toFixed(4), costBnb: +xs.reduce((s,x)=>s+x.cost,0).toFixed(4), meanRoiPct: xs.length ? +mean(xs.map(x=>x.roiPct)).toFixed(2) : null }];
      })),
      goldenTokens: newTokens.filter(x=>x.golden).map(x=>({addr:x.addr,symbol:x.goldenSymbol||x.symbol,window:x.window,pnl:+x.pnl.toFixed(4),roiPct:x.roiPct,holdSec:x.holdSec,entryIso:x.entryTs?new Date(x.entryTs).toISOString():null})),
    },
    changedTokens: changed.map(a=>{ const c=ctl.get(a), t=trt.get(a); return { addr:a, symbol:t.symbol||t.goldenSymbol||c.symbol||c.symbol||null, window:t.window, ctlPnl:+c.pnl.toFixed(4), trtPnl:+t.pnl.toFixed(4), deltaPnl:+(t.pnl-c.pnl).toFixed(4), ctlCost:+c.cost.toFixed(4), trtCost:+t.cost.toFixed(4), ctlTrades:c.nTrades, trtTrades:t.nTrades, ctlTypes:c.types, trtTypes:t.types, entryIso:t.entryTs?new Date(t.entryTs).toISOString():null, exitIso:t.exitTs?new Date(t.exitTs).toISOString():null }; }),
    newTokens: newTokens.map(x=>({ addr:x.addr, symbol:x.goldenSymbol||x.symbol, window:x.window, pnl:+x.pnl.toFixed(4), cost:+x.cost.toFixed(4), roiPct:x.roiPct, holdSec:x.holdSec, nTrades:x.nTrades, nBuys:x.nBuys, nSells:x.nSells, types:x.types, golden:x.golden, entryIso:x.entryTs?new Date(x.entryTs).toISOString():null, exitIso:x.exitTs?new Date(x.exitTs).toISOString():null, signalCount:x.signalTypes.length })),
  };
  console.log(JSON.stringify(summary, null, 2));
})().catch(e=>{ console.error('ERR', e.stack||e); process.exit(1); }).finally(()=>process.exit(0));
