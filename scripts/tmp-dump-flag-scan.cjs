#!/usr/bin/env node
/**
 * 砸盘归因修正方案·候选规则扫描（182 跑；只读回测 tick 缓存 + 两窗基线臂成交）
 *
 * 1) 候选「砸盘惯犯」钱包集（标签=链上真序复算的 wash 票闪崩段 [peak,floor]）：
 *      R(K, amt)  = 在 ≥K 张 wash 票的闪崩段内有单卖 ≥amt BNB            （纯金额+复现）
 *      S(Ksync,Krep) = 在 ≥Krep 张 wash 票里，卖在「相邻两块内 ≥Ksync 个不同钱包卖出」的同步砸盘块里（单卖 ≥0.02）（同步+复现）
 *    对照：现行惩罚区钱包（买 1.0/卖 2.0，真实 scoreProfile）、178 团伙钱包
 * 2) 引擎两窗基线臂：每张成交票在首次买入时刻的净持仓者里，有多少是候选集钱包、占净流入多少 → 票的输赢
 *    （fire 点粗筛：只看「候选集钱包在场」与盈亏的关联，不替代引擎 A/B）
 * 用法（182）：node --max-old-space-size=10000 scripts/tmp-dump-flag-scan.cjs /tmp/crews-50.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const CREWS = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const CACHE_ROOT = path.join(__dirname, '..', 'data', 'tick-cache', 'backtest');
const SHAPE_DIR = path.join(__dirname, '..', 'data', 'tmp-wash-shape');
const SCOPES = fs.readdirSync(SHAPE_DIR).filter((x) => x.startsWith('win-') && x.endsWith('.flap.tokens.jsonl')).map((x) => x.replace('.flap.tokens.jsonl', ''));
const { scoreProfile } = require('../src/services/wallet-scorer');
const { BAD_BUY_CATEGORIES, BAD_SELL_CATEGORIES, BAD_ACTION_NEUTRAL_CATEGORIES, BAD_BUY_EARLY_MS } = require('../src/services/wallet-profile-builder');
const BASE_ARMS = [['集合窗基线', '9c4cf824-27cb-4fda-a90d-183746c46dab'], ['w1003基线', '592b9f42-a4d9-47cb-8005-d9339be164c2']];
const DUST = 0.02;
const SYNC_KS = [4, 6, 8];

const label = new Map();
for (const f of fs.readdirSync(SHAPE_DIR).filter((x) => x.startsWith('win-') && x.endsWith('.tokens.jsonl'))) {
  for (const l of fs.readFileSync(path.join(SHAPE_DIR, f), 'utf8').split('\n').filter(Boolean)) {
    const t = JSON.parse(l);
    label.set(t.tok, { cat: t.cat, hiRel: t.flash ? +t.flash[0] : null, floorRel: t.flash ? +t.flash[1] : null });
  }
}

const byWallet = new Map();   // w → [ti, ts, isBuy, bnb, blk][]
const tokT0 = new Map();
const tokName = [];
const tokIdx = new Map();
(async () => {
  for (const scope of SCOPES) {
    for (const plat of ['flap', 'fourmeme']) {
      const base = path.join(CACHE_ROOT, scope, `${plat}.jsonl.gz`);
      if (!fs.existsSync(base)) continue;
      const feed = async (stream) => {
        const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
        for await (const line of rl) {
          if (!line) continue;
          const r = JSON.parse(line);
          const tok = (r.token_address || '').toLowerCase();
          const w = String(r.sender_address || r.trader_address || '').toLowerCase();
          if (!tok || !w || r.price_outlier) continue;
          const ts = new Date(r.block_time).getTime();
          let ti = tokIdx.get(tok);
          if (ti === undefined) { ti = tokIdx.size; tokIdx.set(tok, ti); tokName.push(tok); tokT0.set(tok, ts); }
          else if (ts < tokT0.get(tok)) tokT0.set(tok, ts);
          let arr = byWallet.get(w);
          if (!arr) { arr = []; byWallet.set(w, arr); }
          arr.push([ti, ts, String(r.trade_type).toLowerCase() === 'buy' ? 1 : 0, Number(r.bnb_amount) || 0, r.block_number]);
        }
      };
      await feed(fs.createReadStream(base).pipe(zlib.createGunzip()));
      const delta = path.join(CACHE_ROOT, scope, `${plat}.delta.jsonl`);
      if (fs.existsSync(delta)) await feed(fs.createReadStream(delta));
    }
  }
  console.log(`ticks 载入：钱包 ${byWallet.size} / 票 ${tokIdx.size}`);

  // wash 票闪崩段内的卖出，按票归集（含块号）
  const periodOf = new Map(); // ti → [pT, fT]（仅 wash 票）
  for (const [tok, L] of label) if (L.cat === 'wash' && L.hiRel != null) periodOf.set(tokIdx.get(tok), [tokT0.get(tok) + L.hiRel * 1000, tokT0.get(tok) + L.floorRel * 1000]);
  const tokSells = new Map(); // ti → [{w, ts, bnb, blk}]
  const tokBuys = new Map();  // ti → [{w, ts, bnb}]（仅 wash 票，算 early 用）
  let periodSellTicks = 0;
  for (const [w, arr] of byWallet) {
    for (const [ti, ts, isBuy, bnb, blk] of arr) {
      const P = periodOf.get(ti);
      if (!P) continue;
      if (ts < P[0] || ts > P[1]) continue;
      if (isBuy) { let a = tokBuys.get(ti); if (!a) { a = []; tokBuys.set(ti, a); } a.push({ w, ts, bnb }); continue; }
      let a = tokSells.get(ti);
      if (!a) { a = []; tokSells.set(ti, a); }
      a.push({ w, ts, bnb, blk });
      periodSellTicks++;
    }
  }
  console.log(`wash 票闪崩段：票 ${periodOf.size} / 段内卖出 tick ${periodSellTicks}`);

  // ── R(K, amt)：每钱包「有单卖 ≥amt 的 wash 票」集合 ──
  const washSellTok = new Map(); // w → Map(tok → maxSell)
  for (const [ti, sells] of tokSells) for (const s of sells) {
    let m = washSellTok.get(s.w); if (!m) { m = new Map(); washSellTok.set(s.w, m); }
    if (!(m.get(ti) > s.bnb)) m.set(ti, s.bnb);
  }
  // ── S(Ksync, Krep)：同步砸盘块里的卖家 ──
  const syncMarked = new Map(); // Ks → Map(ti → Set(w))
  for (const [ti, sells] of tokSells) {
    const bs = new Map(); // blk → Map(w → bnb)
    for (const s of sells) { if (s.bnb < DUST) continue; let m = bs.get(s.blk); if (!m) { m = new Map(); bs.set(s.blk, m); } m.set(s.w, (m.get(s.w) || 0) + s.bnb); }
    for (const b of bs.keys()) {
      const u = new Set(bs.get(b).keys());
      const nx = bs.get(b + 1);
      if (nx) for (const w of nx.keys()) u.add(w);
      for (const Ks of SYNC_KS) {
        if (u.size >= Ks) { for (const w of u) { if (!syncMarked.has(Ks)) syncMarked.set(Ks, new Map()); let m = syncMarked.get(Ks).get(ti); if (!m) { m = new Set(); syncMarked.get(Ks).set(ti, m); } m.add(w); } } }
      void nx;
    }
  }
  // 注：上面对块 b 标的是 {b, b+1} 并集里的全部卖家（含 b+1），下面对块 b+1 还会按 {b+1, b+2} 再判一次——语义=「卖家所在块或其邻块构成的二块窗内 ≥Ksync 个卖家」
  const syncTokByK = new Map(); // Ks → Map(w → Set(ti))
  for (const [Ks, m] of syncMarked) {
    const wt = new Map();
    for (const [ti, ws] of m) for (const w of ws) { let s = wt.get(w); if (!s) { s = new Set(); wt.set(w, s); } s.add(ti); }
    syncTokByK.set(Ks, wt);
  }

  const crew = new Set(CREWS.groups.flatMap((g) => g.members));
  const crewBig = new Set(CREWS.groups.filter((g) => [0, 1, 3, 4].includes(g.idx)).flatMap((g) => g.members));
  // 现行惩罚区钱包（买 1.0/卖 2.0）
  const curPen = new Set();
  for (const [w, arr] of byWallet) {
    const byTok = new Map();
    let totalBnb = 0, largeTradeCount = 0, effectiveTradeCount = 0, tickCount = 0;
    for (const [ti, ts, isBuy, bnb] of arr) {
      totalBnb += bnb; tickCount++; if (bnb >= 1.0) largeTradeCount++; if (bnb >= 0.4) effectiveTradeCount++;
      let e = byTok.get(ti); if (!e) { e = { buys: [], sells: [] }; byTok.set(ti, e); }
      (isBuy ? e.buys : e.sells).push([ts, bnb]);
    }
    let eb = 0, cs = 0, bb = 0, bs = 0;
    for (const [ti, e] of byTok) {
      const L = label.get(tokName[ti]);
      if (!L || BAD_ACTION_NEUTRAL_CATEGORIES.includes(L.cat)) continue;
      const firstT = tokT0.get(tokName[ti]);
      const isBuyCat = BAD_BUY_CATEGORIES.includes(L.cat);
      for (const [ts, bnb] of e.buys) if (ts - firstT >= 0 && ts - firstT < BAD_BUY_EARLY_MS && bnb >= 1.0) { eb++; if (isBuyCat) bb++; }
      if (L.hiRel != null) {
        const pT = firstT + L.hiRel * 1000, fT = firstT + L.floorRel * 1000;
        const isW = L.cat === 'wash';
        for (const [ts, bnb] of e.sells) if (ts >= pT && ts <= fT && bnb >= 2.0) { cs++; if (isW) bs++; }
      }
    }
    if (eb < 1 && cs < 1) continue;
    const r = scoreProfile({ scoreFallback: false, totalBnb, avgBnb: tickCount ? totalBnb / tickCount : 0, aggregatedTradeCount: tickCount, tokenCount: byTok.size, rawTotal: byTok.size,
      earlyLargeBuyCount: eb, crashLargeSellCount: cs, badBuyCount: bb, badSellCount: bs, badBuyRatio: eb > 0 ? bb / eb : 0, badSellRatio: cs > 0 ? bs / cs : 0,
      badCount14d: bb + bs, largeTradeCount, effectiveTradeCount, medianHoldSeconds: null, tier2CrashBlockSellCount: 0, tier2Ratio: null });
    if (r.breakdown.maliciousCap.capValue != null && !r.breakdown.maliciousCap.incidentalExempt) curPen.add(w);
  }
  console.log(`现行惩罚区钱包 ${curPen.size}（其中团伙 ${[...curPen].filter((w) => crew.has(w)).length}）`);

  // ── 候选集 ──
  const sets = [];
  const mkR = (K, amt) => { const s = new Set(); for (const [w, m] of washSellTok) { let n = 0; for (const v of m.values()) if (v >= amt) n++; if (n >= K) s.add(w); } return s; };
  const mkS = (Ks, K) => { const s = new Set(); const wt = syncTokByK.get(Ks); if (!wt) return s; for (const [w, t] of wt) if (t.size >= K) s.add(w); return s; };
  sets.push(['现行惩罚区(1.0/2.0)', curPen]);
  for (const [K, amt] of [[1, 2.0], [2, 0.1], [3, 0.1], [3, 0.2], [5, 0.1], [3, 0.05]]) sets.push([`R(${K},${amt}) 金额+复现`, mkR(K, amt)]);
  for (const [Ks, K] of [[4, 2], [4, 3], [6, 3], [4, 5], [6, 5], [8, 3]]) sets.push([`S(${Ks},${K}) 同步+复现`, mkS(Ks, K)]);
  // 活跃度分桶
  const act = (w) => { const n = new Set(byWallet.get(w).map((x) => x[0])).size; return n; };
  const actCache = new Map();
  for (const w of byWallet.keys()) actCache.set(w, act(w));
  const describe = (s) => {
    const arr = [...s];
    const b = [0, 0, 0, 0];
    for (const w of arr) { const n = actCache.get(w); if (n < 3) b[0]++; else if (n < 20) b[1]++; else if (n < 100) b[2]++; else b[3]++; }
    const cr = arr.filter((w) => crew.has(w)).length, crB = arr.filter((w) => crewBig.has(w)).length;
    return `${String(arr.length).padStart(5)} 钱包 | 团伙 ${String(cr).padStart(3)}/178（四大团伙 ${String(crB).padStart(3)}/116）| 活跃度 <3/3-19/20-99/≥100 票 = ${b.join('/')} | 与现行惩罚区重叠 ${arr.filter((w) => curPen.has(w)).length}`;
  };
  console.log('\n══ 候选「砸盘惯犯」钱包集（4 窗口 6.33 天；wash 票闪崩段）');
  for (const [name, s] of sets) console.log(`   ${name.padEnd(24)} ${describe(s)}`);

  // ── 引擎交集：首次买入时刻的净持仓者 ──
  require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  for (const [armName, id] of BASE_ARMS) {
    const trades = [];
    let last = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const { data, error } = await db.from('trades').select('id,token_address,trade_direction,input_amount,output_amount,created_at,trade_status').eq('experiment_id', id).gt('id', last).order('id', { ascending: true }).limit(1000);
      if (error) throw new Error(error.message);
      if (!data || !data.length) break;
      trades.push(...data);
      if (data.length < 1000) break;
      last = data[data.length - 1].id;
    }
    const byTok = new Map();
    for (const t of trades) {
      if (t.trade_status !== 'success') continue;
      const tok = (t.token_address || '').toLowerCase();
      let e = byTok.get(tok); if (!e) { e = { buy: 0, sell: 0, firstBuy: null }; byTok.set(tok, e); }
      if (t.trade_direction === 'buy') { e.buy += Number(t.input_amount) || 0; if (!e.firstBuy || t.created_at < e.firstBuy) e.firstBuy = t.created_at; } else e.sell += Number(t.output_amount) || 0;
    }
    const traded = [...byTok.entries()].map(([tok, e]) => ({ tok, pnl: e.sell - e.buy, at: new Date(e.firstBuy).getTime(), ti: tokIdx.get(tok) })).filter((x) => x.ti !== undefined);
    const sum = (a) => a.reduce((s, x) => x + s, 0);
    const losers = traded.filter((x) => x.pnl < -1e-9), winners = traded.filter((x) => x.pnl > 1e-9);
    console.log(`\n══ ${armName}：成交票 ${traded.length} | 亏 ${losers.length}（Σ${sum(losers.map((x) => x.pnl)).toFixed(3)}） 赢 ${winners.length}（Σ${sum(winners.map((x) => x.pnl)).toFixed(3)}）`);
    // 每票买入时刻的净持仓者（BNB 净流入口径，>0.01 BNB 才算）
    const holdersOf = new Map(); // ti → Map(w → net)
    const tradedByTi = new Map(traded.map((x) => [x.ti, x]));
    for (const [w, arr] of byWallet) {
      for (let i = 0; i < arr.length; i++) {
        const [ti, ts, isBuy, bnb] = arr[i];
        const x = tradedByTi.get(ti);
        if (!x || ts > x.at) continue;
        let h = holdersOf.get(ti); if (!h) { h = new Map(); holdersOf.set(ti, h); }
        h.set(w, (h.get(w) || 0) + (isBuy ? bnb : -bnb));
      }
    }
    const rows = traded.map((x) => {
      const h = holdersOf.get(x.ti) || new Map();
      const hs = [...h.entries()].filter(([, net]) => net > 0.01).sort((a, b) => b[1] - a[1]).slice(0, 20);
      const tot = sum(hs.map((y) => y[1]));
      return { ...x, holders: hs, tot };
    });
    console.log('   候选集                  在场(≥1人)  亏/赢(Σpnl 亏|赢)          占净流入≥30%      亏/赢(Σpnl)              占净流入≥50%      亏/赢(Σpnl)');
    for (const [name, s] of sets) {
      const pick = (minShare) => rows.filter((r) => { const f = r.holders.filter(([w]) => s.has(w)); if (!f.length) return false; return sum(f.map((y) => y[1])) / r.tot >= minShare; });
      const any = rows.filter((r) => r.holders.some(([w]) => s.has(w)));
      const fmt2 = (a) => { const l = a.filter((x) => x.pnl < -1e-9), wn = a.filter((x) => x.pnl > 1e-9); return `${String(l.length).padStart(3)}/${String(wn.length).padStart(3)}(${sum(l.map((x) => x.pnl)).toFixed(2)}|${sum(wn.map((x) => x.pnl)).toFixed(2)})`; };
      console.log(`   ${name.padEnd(22)} ${String(any.length).padStart(6)}      ${fmt2(any)}        ${String(pick(0.3).length).padStart(5)} ${fmt2(pick(0.3))}       ${String(pick(0.5).length).padStart(5)} ${fmt2(pick(0.5))}`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
