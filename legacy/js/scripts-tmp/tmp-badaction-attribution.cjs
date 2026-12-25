#!/usr/bin/env node
/**
 * 恶意行为归因诊断（182 跑；只读回测 tick 缓存 + 少量库查询）——回答「178 个团伙钱包为什么零案底、是不是买入阈值卡太高」
 *
 * A 段（现行口径·逐钱包逐笔）：对 top12 砸盘团伙的每个「成员×票」，用库里 token_profiles 行（生产真相）
 *    复算现行 bad_action 判定链， tally 卡在哪：token_profiles 无行 / 中性类 / 买入不在 3 秒窗 / 买入金额档 / 卖出不在闪崩段 / 卖出金额档
 * B 段（全量模拟）：4 个窗口缓存全量钱包，按现行算法重算 bad 计数（标签用链上真序复算的分类），
 *    对不同阈值方案 (买入档, 卖出档) 调真实 scoreProfile，统计「落入惩罚区」的钱包数与构成（案底事件数/钱包活跃度）
 *
 * 用法（182）：node --max-old-space-size=10000 scripts/tmp-badaction-attribution.cjs /tmp/crews-50.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const CREWS = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const CACHE_ROOT = path.join(__dirname, '..', 'data', 'tick-cache', 'backtest');
const SHAPE_DIR = path.join(__dirname, '..', 'data', 'tmp-wash-shape');
// 只用形状普查扫过的 4 个窗口（标签齐；其它 win-* 缓存彼此重叠且无标签）
const SCOPES = fs.readdirSync(SHAPE_DIR).filter((x) => x.startsWith('win-') && x.endsWith('.flap.tokens.jsonl')).map((x) => x.replace('.flap.tokens.jsonl', ''));
const { scoreProfile, DEFAULT_PARAMS } = require('../src/services/wallet-scorer');
const { BAD_BUY_CATEGORIES, BAD_SELL_CATEGORIES, BAD_ACTION_NEUTRAL_CATEGORIES, BAD_BUY_EARLY_MS } = require('../src/services/wallet-profile-builder');

// ── 标签（链上真序复算；见 tmp-wash-shape-scan）──
const label = new Map(); // tok -> { cat, hiRel, floorRel }
for (const f of fs.readdirSync(SHAPE_DIR).filter((x) => x.startsWith('win-') && x.endsWith('.tokens.jsonl'))) {
  for (const l of fs.readFileSync(path.join(SHAPE_DIR, f), 'utf8').split('\n').filter(Boolean)) {
    const t = JSON.parse(l);
    label.set(t.tok, { cat: t.cat, hiRel: t.flash ? +t.flash[0] : null, floorRel: t.flash ? +t.flash[1] : null });
  }
}

// ── ticks：钱包 → [tokIdx, ts, isBuy, bnb]；票 → 首 tick 时刻 ──
const byWallet = new Map();
const tokT0 = new Map();
const tokIdx = new Map();
let nRows = 0;
async function loadTicks() {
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
          if (!tok || !w || r.price_outlier) continue;   // 离线管线口径：脏行/outlier 行整行剔除
          const ts = new Date(r.block_time).getTime();
          let ti = tokIdx.get(tok);
          if (ti === undefined) { ti = tokIdx.size; tokIdx.set(tok, ti); tokName.push(tok); tokT0.set(tok, ts); }
          else if (ts < tokT0.get(tok)) tokT0.set(tok, ts);
          let arr = byWallet.get(w);
          if (!arr) { arr = []; byWallet.set(w, arr); }
          arr.push([ti, ts, String(r.trade_type).toLowerCase() === 'buy' ? 1 : 0, Number(r.bnb_amount) || 0]);
          nRows++;
        }
      };
      await feed(fs.createReadStream(base).pipe(zlib.createGunzip()));
      const delta = path.join(CACHE_ROOT, scope, `${plat}.delta.jsonl`);
      if (fs.existsSync(delta)) await feed(fs.createReadStream(delta));
    }
  }
}
const tokName = []; // tokIdx 反查表（下标=票序号）

(async () => {
  await loadTicks();
  console.log(`ticks ${nRows} 行 / 钱包 ${byWallet.size} / 票 ${tokIdx.size}；标签 ${label.size}`);

  // ════ A 段：团伙逐成员×票 ════
  require('dotenv').config({ path: path.join(__dirname, '..', 'config', '.env') });
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const crewToks = [...new Set(CREWS.groups.flatMap((g) => g.tokens.map((t) => t.tok)))];
  const dbProf = new Map();
  for (let i = 0; i < crewToks.length; i += 50) {
    const { data, error } = await db.from('token_profiles').select('token_address,category,profile,classified_at')
      .in('token_address', crewToks.slice(i, i + 50));
    if (error) throw new Error(`token_profiles: ${error.message}`);
    for (const r of data || []) {
      // 归一口径 = build-wallet-profiles.cjs normalizeTokenProfileRow（category 取列、其余取 profile JSON）
      const pj = (r.profile && typeof r.profile === 'object') ? r.profile : {};
      const fp = pj.flash_crash_period || {};
      dbProf.set(r.token_address.toLowerCase(), {
        cat: r.category || pj.category || null,
        pT: fp.peakTime != null ? +fp.peakTime : null,
        fT: fp.floorTime != null ? +fp.floorTime : null,
        firstT: pj.first_tick_time != null ? (typeof pj.first_tick_time === 'string' ? Date.parse(pj.first_tick_time) : pj.first_tick_time) : null,
        violent: Array.isArray(pj.violent_crash_blocks) ? pj.violent_crash_blocks.length : 0,
        at: r.classified_at,
      });
    }
  }
  const dbCats = new Map();
  for (const t of crewToks) { const c = dbProf.has(t) ? dbProf.get(t).cat : '库无行'; dbCats.set(c, (dbCats.get(c) || 0) + 1); }
  console.log(`\n══ A 段：团伙票 ${crewToks.length} 张的库内分类: ${[...dbCats.entries()].map(([c, n]) => c + ' ' + n).join(' | ')}`);
  const memberSet = new Set(CREWS.groups.flatMap((g) => g.members));
  const memberGroup = new Map();
  for (const g of CREWS.groups) for (const m of g.members) if (!memberGroup.has(m)) memberGroup.set(m, g.idx);

  const med = (a) => { const s = a.filter((v) => v != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const q = (a, p) => { const s = a.filter((v) => v != null).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
  const T = { buy: [1.0, 0.6, 0.2, 0.1, 0.05], sell: [2.0, 1.0, 0.6, 0.2, 0.1, 0.05] };
  const overall = { pairs: 0, noRow: 0, neutral: 0, earlyAny: 0, flashSellAny: 0 };
  for (const b of T.buy) overall['buy' + b] = 0;
  for (const s of T.sell) overall['sell' + s] = 0;

  for (const g of CREWS.groups) {
    const gToks = new Set(g.tokens.map((t) => t.tok));
    // 钱包 → 票内 ticks
    const st = { pairs: 0, noRow: 0, neutral: 0, earlyAny: 0, earlyAmt: [], flashSellAny: 0, flashSellAmt: [], buyAmt: [], anySell: 0, noFlashInDb: 0, dbCatDiff: 0 };
    for (const b of T.buy) st['buy' + b] = 0;
    for (const s of T.sell) st['sell' + s] = 0;
    for (const m of g.members) {
      const arr = byWallet.get(m) || [];
      const byTok = new Map();
      for (const [ti, ts, isBuy, bnb] of arr) { const tok = tokName[ti]; if (!gToks.has(tok)) continue; let e = byTok.get(tok); if (!e) { e = { buys: [], sells: [] }; byTok.set(tok, e); } (isBuy ? e.buys : e.sells).push([ts, bnb]); }
      for (const [tok, e] of byTok) {
        st.pairs++; overall.pairs++;
        const P = dbProf.get(tok);
        const L = label.get(tok);
        if (!P) { st.noRow++; overall.noRow++; continue; }
        if (P.cat !== (L && L.cat)) st.dbCatDiff++;
        if (BAD_ACTION_NEUTRAL_CATEGORIES.includes(P.cat)) { st.neutral++; overall.neutral++; continue; }
        // 买入侧：3 秒窗 + 金额档 + 类别
        if (P.firstT != null) {
          const early = e.buys.filter(([ts]) => ts - P.firstT >= 0 && ts - P.firstT < BAD_BUY_EARLY_MS);
          const allBuy = e.buys.reduce((s, x) => s + x[1], 0);
          st.buyAmt.push(allBuy || null);
          if (early.length) { st.earlyAny++; overall.earlyAny++; }
          if (BAD_BUY_CATEGORIES.includes(P.cat)) for (const b of T.buy) if (early.some((x) => x[1] >= b)) { st['buy' + b]++; overall['buy' + b]++; }
        }
        // 卖出侧：库内闪崩段 + 金额档 + wash
        if (e.sells.length) st.anySell++;
        if (P.pT == null || P.fT == null) { if (L && L.hiRel != null) st.noFlashInDb++; continue; }
        const fsell = e.sells.filter(([ts]) => ts >= P.pT && ts <= P.fT);
        if (fsell.length) { st.flashSellAny++; overall.flashSellAny++; st.flashSellAmt.push(Math.max(...fsell.map((x) => x[1]))); }
        if (BAD_SELL_CATEGORIES.includes(P.cat)) for (const s of T.sell) if (fsell.some((x) => x[1] >= s)) { st['sell' + s]++; overall['sell' + s]++; }
      }
    }
    console.log(`\n团伙#${g.idx}（${g.members.length} 钱包/${g.tokens.length} 票）成员×票 ${st.pairs} | 库无行 ${st.noRow} | 中性类 ${st.neutral} | 库分类≠复算 ${st.dbCatDiff} | 库无闪崩段 ${st.noFlashInDb}`);
    console.log(`   买入：3 秒内有过买入的 ${st.earlyAny}（占可计 ${pct(st.earlyAny, st.pairs - st.noRow - st.neutral)}）→ 金额过线：≥1.0 ${st['buy1']} | ≥0.6 ${st['buy0.6']} | ≥0.2 ${st['buy0.2']} | ≥0.1 ${st['buy0.1']}；单成员单票买入额 中位 ${fmt4(med(st.buyAmt))}（p25 ${fmt4(q(st.buyAmt, 0.25))} / p75 ${fmt4(q(st.buyAmt, 0.75))}）`);
    console.log(`   卖出：有卖出 ${st.anySell} | 卖在库内闪崩段内 ${st.flashSellAny}（占可计 ${pct(st.flashSellAny, st.pairs - st.noRow - st.neutral)}）→ 金额过线：≥2.0 ${st['sell2']} | ≥1.0 ${st['sell1']} | ≥0.6 ${st['sell0.6']} | ≥0.2 ${st['sell0.2']} | ≥0.1 ${st['sell0.1']} | ≥0.05 ${st['sell0.05']}；段内最大单卖 中位 ${fmt4(med(st.flashSellAmt))}（p75 ${fmt4(q(st.flashSellAmt, 0.75))} / p90 ${fmt4(q(st.flashSellAmt, 0.9))}）`);
  }
  console.log(`\nA 段合计：成员×票 ${overall.pairs} | 库无行 ${overall.noRow} | 中性类(不记) ${overall.neutral} | 3 秒内有买入 ${overall.earlyAny} | 卖在闪崩段 ${overall.flashSellAny}`);
  console.log(`   现行判定会命中的：买入(3s内∧≥1.0) ${overall.buy1} | 卖出(闪崩段∧≥2.0) ${overall.sell2}`);
  console.log(`   只降买入金额线：≥0.6 ${overall['buy0.6']} | ≥0.2 ${overall['buy0.2']} | ≥0.1 ${overall['buy0.1']}`);
  console.log(`   只降卖出金额线：≥1.0 ${overall['sell1']} | ≥0.6 ${overall['sell0.6']} | ≥0.2 ${overall['sell0.2']} | ≥0.1 ${overall['sell0.1']} | ≥0.05 ${overall['sell0.05']}`);
  function pct(a, b) { return b > 0 ? (a / b * 100).toFixed(1) + '%' : '-'; }
  function fmt4(v) { return v == null ? '-' : v.toFixed(4); }

  // ════ B 段：全量模拟 ════
  const BUY_T = [1.0, 0.6, 0.2];
  const SELL_T = [2.0, 1.0, 0.6, 0.2, 0.1, 0.05];
  const wallets = [];
  for (const [w, arr] of byWallet) {
    const byTok = new Map();
    for (const [ti, ts, isBuy, bnb] of arr) { let e = byTok.get(ti); if (!e) { e = { buys: [], sells: [] }; byTok.set(ti, e); } (isBuy ? e.buys : e.sells).push([ts, bnb]); }
    let totalBnb = 0, largeTradeCount = 0, effectiveTradeCount = 0, tickCount = 0;
    const early = {}, badBuy = {}, crash = {}, badSell = {};
    for (const b of BUY_T) { early[b] = 0; badBuy[b] = 0; }
    for (const s of SELL_T) { crash[s] = 0; badSell[s] = 0; }
    for (const [ti, e] of byTok) {
      const tok = tokName[ti];
      for (const [, bnb] of e.buys) { totalBnb += bnb; tickCount++; if (bnb >= 1.0) largeTradeCount++; if (bnb >= 0.4) effectiveTradeCount++; }
      for (const [, bnb] of e.sells) { totalBnb += bnb; tickCount++; if (bnb >= 1.0) largeTradeCount++; if (bnb >= 0.4) effectiveTradeCount++; }
      const L = label.get(tok);
      if (!L || BAD_ACTION_NEUTRAL_CATEGORIES.includes(L.cat)) continue;
      const firstT = tokT0.get(tok);
      const isBuyCat = BAD_BUY_CATEGORIES.includes(L.cat);
      const isSellCat = BAD_SELL_CATEGORIES.includes(L.cat);
      for (const [ts, bnb] of e.buys) {
        if (ts - firstT < 0 || ts - firstT >= BAD_BUY_EARLY_MS) continue;
        for (const b of BUY_T) if (bnb >= b) { early[b]++; if (isBuyCat) badBuy[b]++; }
      }
      {
        if (L.hiRel != null) {
          const pT = firstT + L.hiRel * 1000, fT = firstT + L.floorRel * 1000;
          for (const [ts, bnb] of e.sells) {
            if (ts < pT || ts > fT) continue;
            for (const s of SELL_T) if (bnb >= s) { crash[s]++; if (isSellCat) badSell[s]++; }
          }
        }
      }
    }
    wallets.push({ w, tokenCount: byTok.size, totalBnb, largeTradeCount, effectiveTradeCount, tickCount, early, badBuy, crash, badSell, crew: memberGroup.has(w) ? memberGroup.get(w) : null });
  }
  const schemes = [[1.0, 2.0], [1.0, 1.0], [1.0, 0.6], [1.0, 0.2], [1.0, 0.1], [1.0, 0.05], [0.6, 2.0], [0.2, 2.0], [0.2, 0.2]];
  console.log(`\n══ B 段：全量模拟（${wallets.length} 钱包；标签=链上真序复算；真实 scoreProfile 判惩罚区）`);
  console.log('   方案(买/卖线)      有候选   惩罚区(≥0.45且未豁免)  其中≥0.8   纯新进(案底事件=1)  事件2  事件3-4  事件≥5  | 按活跃度: <3票  3-19  20-99  ≥100票 | 178团伙钱包进惩罚区');
  for (const [b, s] of schemes) {
    let cand = 0, pen = 0, pen8 = 0, e1 = 0, e2 = 0, e34 = 0, e5 = 0, a = 0, b2 = 0, c = 0, d = 0, crewPen = 0, crewN = 0;
    for (const w of wallets) {
      const eb = w.early[b], cs = w.crash[s];
      const bb = w.badBuy[b], bs = w.badSell[s];
      const hasDenom = eb >= 1 || cs >= 1;
      if (!hasDenom) continue;
      cand++;
      const r = scoreProfile({
        scoreFallback: false, totalBnb: w.totalBnb, avgBnb: w.tickCount ? w.totalBnb / w.tickCount : 0, aggregatedTradeCount: w.tickCount,
        tokenCount: w.tokenCount, rawTotal: w.tokenCount, earlyLargeBuyCount: eb, crashLargeSellCount: cs,
        badBuyCount: bb, badSellCount: bs, badBuyRatio: eb > 0 ? bb / eb : 0, badSellRatio: cs > 0 ? bs / cs : 0,
        badCount14d: bb + bs, largeTradeCount: w.largeTradeCount, effectiveTradeCount: w.effectiveTradeCount, medianHoldSeconds: null,
        tier2CrashBlockSellCount: 0, tier2Ratio: null,
      });
      const mc = r.breakdown.maliciousCap;
      const inPen = mc.capValue != null && !mc.incidentalExempt;
      if (w.crew != null) crewN++;
      if (!inPen) continue;
      pen++;
      if (mc.effBadRatio >= 0.8) pen8++;
      const ev = bb + bs;
      if (ev === 1) e1++; else if (ev === 2) e2++; else if (ev < 5) e34++; else e5++;
      if (w.tokenCount < 3) a++; else if (w.tokenCount < 20) b2++; else if (w.tokenCount < 100) c++; else d++;
      if (w.crew != null) crewPen++;
    }
    console.log(`   ${String(b).padEnd(5)}/${String(s).padEnd(5)}      ${String(cand).padStart(6)}      ${String(pen).padStart(6)}              ${String(pen8).padStart(6)}     ${String(e1).padStart(6)}           ${String(e2).padStart(5)} ${String(e34).padStart(6)} ${String(e5).padStart(6)}  |          ${String(a).padStart(5)} ${String(b2).padStart(5)} ${String(c).padStart(5)} ${String(d).padStart(6)}   | ${crewPen}/${crewN}`);
  }
  // 「惯犯门」变体：低于现行线的小额闪崩卖（wash 票）只有累计 ≥K 次才计入案底
  console.log('\n   惯犯门变体：wash 票闪崩段卖 ≥0.1 BNB 的「小额事件」累计 ≥K 次才整批计入（否则完全不记）');
  for (const K of [2, 3, 5, 8]) {
    let pen = 0, e1 = 0, e5 = 0, crewPen = 0;
    const byAct = [0, 0, 0, 0];
    for (const w of wallets) {
      const bb = w.badBuy[1.0], eb = w.early[1.0];
      const bs0 = w.badSell[2.0], cs0 = w.crash[2.0];
      const smallBad = w.badSell[0.1] - bs0, smallCand = w.crash[0.1] - cs0;
      let bs = bs0, cs = cs0;
      if (smallBad >= K) { bs += smallBad; cs += smallCand; }
      if (eb < 1 && cs < 1) continue;
      const r = scoreProfile({
        scoreFallback: false, totalBnb: w.totalBnb, avgBnb: w.tickCount ? w.totalBnb / w.tickCount : 0, aggregatedTradeCount: w.tickCount,
        tokenCount: w.tokenCount, rawTotal: w.tokenCount, earlyLargeBuyCount: eb, crashLargeSellCount: cs,
        badBuyCount: bb, badSellCount: bs, badBuyRatio: eb > 0 ? bb / eb : 0, badSellRatio: cs > 0 ? bs / cs : 0,
        badCount14d: bb + bs, largeTradeCount: w.largeTradeCount, effectiveTradeCount: w.effectiveTradeCount, medianHoldSeconds: null,
        tier2CrashBlockSellCount: 0, tier2Ratio: null,
      });
      const mc = r.breakdown.maliciousCap;
      if (!(mc.capValue != null && !mc.incidentalExempt)) continue;
      pen++;
      const ev = bb + bs;
      if (ev === 1) e1++; if (ev >= 5) e5++;
      if (w.crew != null) crewPen++;
      if (w.tokenCount < 3) byAct[0]++; else if (w.tokenCount < 20) byAct[1]++; else if (w.tokenCount < 100) byAct[2]++; else byAct[3]++;
    }
    console.log(`   K=${K}: 惩罚区钱包 ${pen}（案底事件=1: ${e1}；≥5: ${e5}；按活跃度 <3/3-19/20-99/≥100 票 = ${byAct.join('/')}）| 178 团伙钱包 ${crewPen}`);
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
