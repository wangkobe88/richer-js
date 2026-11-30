#!/usr/bin/env node
/**
 * 砸盘段跨票团伙·逐票行为明细（182 跑；只读回测 tick 缓存 + 少量库查询）
 * 输入：tmp-wash-crew.cjs 落盘的 crews.json（团伙成员+涉及票）
 * 输出：每团伙——规模/每票成员数/买入时点与金额/同步度/持仓时长/单票人均盈亏/画像库案底/与引擎成交票的交集
 * 用法（182）：node scripts/tmp-wash-crew-detail.cjs /tmp/crews-50.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const CREWS = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const CACHE_ROOT = path.join(__dirname, '..', 'data', 'tick-cache', 'backtest');
const SHAPE_DIR = path.join(__dirname, '..', 'data', 'tmp-wash-shape');
const SCOPES = fs.readdirSync(CACHE_ROOT).filter((d) => d.startsWith('win-'));
const BASE_ARMS = [
  ['集合窗基线', '9c4cf824-27cb-4fda-a90d-183746c46dab'],
  ['w1003基线', '592b9f42-a4d9-47cb-8005-d9339be164c2'],
];

const memberSet = new Set(CREWS.groups.flatMap((g) => g.members));
const tokSet = new Set(CREWS.groups.flatMap((g) => g.tokens.map((t) => t.tok)));
const groupOfTok = new Map();
for (const g of CREWS.groups) for (const t of g.tokens) { if (!groupOfTok.has(t.tok)) groupOfTok.set(t.tok, []); groupOfTok.get(t.tok).push(g.idx); }
console.log(`团伙 ${CREWS.groups.length} 个；成员钱包 ${memberSet.size}；涉及票 ${tokSet.size}`);

const byTok = new Map(); // tok -> { t0, t1, n, mem: Map<w, {buys:[], sells:[]}> }

async function loadTicks() {
  // ── ticks：按票归集（成员行 + 全部行数用于票首末时刻）──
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
          if (!tokSet.has(tok)) continue;
          const ts = new Date(r.block_time).getTime();
          const w = String(r.sender_address || r.trader_address || '').toLowerCase();
          let e = byTok.get(tok);
          if (!e) { e = { t0: ts, t1: ts, n: 0, mem: new Map(), plat }; byTok.set(tok, e); }
          if (ts < e.t0) e.t0 = ts; if (ts > e.t1) e.t1 = ts; e.n++;
          if (!memberSet.has(w)) continue;
          let m = e.mem.get(w);
          if (!m) { m = { buys: [], sells: [] }; e.mem.set(w, m); }
          (String(r.trade_type).toLowerCase() === 'buy' ? m.buys : m.sells).push({ ts, bnb: Number(r.bnb_amount) || 0, blk: r.block_number, li: r.log_index });
        }
      };
      await feed(fs.createReadStream(base).pipe(zlib.createGunzip()));
      const delta = path.join(CACHE_ROOT, scope, `${plat}.delta.jsonl`);
      if (fs.existsSync(delta)) await feed(fs.createReadStream(delta));
    }
  }

}

console.log(`读到 ticks 的票 ${byTok.size}/${tokSet.size}`);

// ── 形状产物（票分类）──
const shape = new Map();
for (const f of fs.readdirSync(SHAPE_DIR).filter((x) => x.startsWith('win-') && x.endsWith('.tokens.jsonl'))) {
  for (const l of fs.readFileSync(path.join(SHAPE_DIR, f), 'utf8').split('\n').filter(Boolean)) {
    const t = JSON.parse(l);
    if (tokSet.has(t.tok)) shape.set(t.tok, t);
  }
}

const med = (arr) => { const a = arr.filter((v) => v != null && Number.isFinite(v)).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
const q = (arr, p) => { const a = arr.filter((v) => v != null && Number.isFinite(v)).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null; };

(async () => {
  await loadTicks();
  require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  // 画像库
  const members = [...memberSet];
  const off = new Map(), gm = new Map();
  for (let i = 0; i < members.length; i += 50) {
    const batch = members.slice(i, i + 50);
    const { data: d1 } = await db.from('wallet_offline_profiles').select('address,profile,data_through').in('address', batch);
    for (const r of d1 || []) off.set(r.address.toLowerCase(), r);
    const { data: d2 } = await db.from('gmgn_wallet_profiles').select('address,tags,token_num,buy_count,sell_count,realized_profit,winrate,created_at_sec,fund_from_address').in('address', batch);
    for (const r of d2 || []) gm.set(r.address.toLowerCase(), r);
  }
  // 引擎基线臂成交（仅团伙票）：买入时刻
  const engBuy = new Map(); // tok -> [{arm, at}]
  const engPnl = new Map();
  for (const [name, id] of BASE_ARMS) {
    const toks = [...tokSet];
    for (let i = 0; i < toks.length; i += 50) {
      const { data, error } = await db.from('trades').select('token_address,trade_direction,input_amount,output_amount,created_at,trade_status')
        .eq('experiment_id', id).in('token_address', toks.slice(i, i + 50));
      if (error) { console.log('trades err', error.message); continue; }
      const acc = new Map();
      for (const t of data || []) {
        if (t.trade_status !== 'success') continue;
        const tok = (t.token_address || '').toLowerCase();
        let a = acc.get(tok); if (!a) { a = { buy: 0, sell: 0, firstBuy: null }; acc.set(tok, a); }
        if (t.trade_direction === 'buy') { a.buy += Number(t.input_amount) || 0; if (!a.firstBuy || t.created_at < a.firstBuy) a.firstBuy = t.created_at; } else a.sell += Number(t.output_amount) || 0;
      }
      for (const [tok, a] of acc) {
        if (!engBuy.has(tok)) { engBuy.set(tok, []); engPnl.set(tok, []); }
        engBuy.get(tok).push({ arm: name, at: a.firstBuy });
        engPnl.get(tok).push({ arm: name, pnl: a.sell - a.buy });
      }
    }
  }

  for (const g of CREWS.groups) {
    const toks = g.tokens.map((t) => t.tok);
    const perTok = [];
    const buySizes = [], firstBuys = [], holds = [], pnls = [], exitSizes = [], rounds = [];
    let memberTok = 0, profitable = 0, sumPnl = 0;
    for (const tok of toks) {
      const e = byTok.get(tok);
      if (!e) continue;
      const mm = [...e.mem.entries()].filter(([w, m]) => m.buys.length > 0);
      if (!mm.length) continue;
      const fb = mm.map(([, m]) => Math.min(...m.buys.map((b) => b.ts)));
      const buyB = mm.map(([, m]) => m.buys.reduce((s, b) => s + b.bnb, 0));
      perTok.push({ tok, n: mm.length, spread: (Math.max(...fb) - Math.min(...fb)) / 1000, buyB, s: shape.get(tok), plat: e.plat, e });
      buySizes.push(...buyB);
      for (const [w, m] of mm) {
        memberTok++;
        const bb = m.buys.reduce((s, b) => s + b.bnb, 0), sb = m.sells.reduce((s, x) => s + x.bnb, 0);
        firstBuys.push((Math.min(...m.buys.map((b) => b.ts)) - e.t0) / 1000);
        if (m.sells.length) holds.push((Math.min(...m.sells.map((x) => x.ts)) - Math.min(...m.buys.map((b) => b.ts))) / 1000);
        exitSizes.push(sb);
        rounds.push(m.buys.length);
        const pnl = sb - bb; pnls.push(pnl); sumPnl += pnl; if (pnl > 0) profitable++;
      }
    }
    if (!perTok.length) { console.log(`\n团伙#${g.idx}（${g.members.length} 钱包）无 ticks`); continue; }
    const cats = perTok.reduce((m, t) => m.set(t.s ? t.s.cat : '无形状', (m.get(t.s ? t.s.cat : '无形状') || 0) + 1), new Map());
    const plat = perTok.reduce((m, t) => m.set(t.plat, (m.get(t.plat) || 0) + 1), new Map());
    const cvIn = perTok.map((t) => { const b = t.buyB; const mean = b.reduce((x, y) => x + y, 0) / b.length; return b.length > 1 ? Math.sqrt(b.reduce((x, y) => x + (y - mean) ** 2, 0) / b.length) / mean : null; });
    console.log(`\n══ 团伙#${g.idx}：成员 ${g.members.length} | 票 ${perTok.length}（${[...plat.entries()].map(([p, n]) => p + ' ' + n).join('/')}）| 分类 ${[...cats.entries()].map(([c, n]) => c + ' ' + n).join(' ')}`);
    console.log(`   每票有买入的成员数 中位 ${med(perTok.map((t) => t.n))}（四分位 ${q(perTok.map((t) => t.n), 0.25)}~${q(perTok.map((t) => t.n), 0.75)}）| 成员首买时点离散 中位 ${med(perTok.map((t) => t.spread)).toFixed(1)}s（四分位 ${q(perTok.map((t) => t.spread), 0.25).toFixed(1)}~${q(perTok.map((t) => t.spread), 0.75).toFixed(1)}）| 票内买入额变异系数 中位 ${med(cvIn) == null ? '-' : med(cvIn).toFixed(2)}`);
    console.log(`   成员-票对 ${memberTok}：单成员单票买入额 中位 ${med(buySizes).toFixed(4)} BNB（四分位 ${q(buySizes, 0.25).toFixed(4)}~${q(buySizes, 0.75).toFixed(4)}）| 卖出额 中位 ${med(exitSizes).toFixed(4)} | 首买距票首 tick 中位 ${med(firstBuys).toFixed(1)}s（四分位 ${q(firstBuys, 0.25).toFixed(1)}~${q(firstBuys, 0.75).toFixed(1)}）| 首买→首卖 中位 ${med(holds).toFixed(1)}s | 买入笔数中位 ${med(rounds)}`);
    console.log(`   盈亏（BNB 计）：成员-票对合计 ${sumPnl.toFixed(4)} | 中位 ${med(pnls).toFixed(4)} | 盈利占比 ${(profitable / memberTok * 100).toFixed(1)}%`);
    console.log(`   峰值市值中位 $${med(perTok.map((t) => t.s && t.s.maxMC))} | 峰值涨幅中位 ${med(perTok.map((t) => t.s && t.s.maxChg))}% | 现行类别: wash ${cats.get('wash') || 0} / high_mcap_wash ${cats.get('high_mcap_wash') || 0}`);
    // 画像库案底
    let withOff = 0, anyBad = 0, badSellN = 0, t2N = 0, tinyCrash = 0, lowCrash = 0;
    for (const w of g.members) {
      const o = off.get(w);
      if (o) { withOff++; const p = o.profile || {}; if ((p.badBuyCount || 0) + (p.badSellCount || 0) > 0) anyBad++; if (p.badSellCount > 0) badSellN++; if ((p.tier2CrashBlockSellCount || 0) > 0) t2N++; if (p.tinyLevelBadAction && p.tinyLevelBadAction.sell && p.tinyLevelBadAction.sell['0.2'] && p.tinyLevelBadAction.sell['0.2'].bad > 0) tinyCrash++; if (p.lowLevelBadAction && p.lowLevelBadAction.sell && p.lowLevelBadAction.sell['1'] && p.lowLevelBadAction.sell['1'].bad > 0) lowCrash++; }
    }
    const gmTags = new Map();
    for (const w of g.members) { const x = gm.get(w); const tg = x ? ((x.tags || []).join(',') || '无标签') : '库无'; gmTags.set(tg, (gmTags.get(tg) || 0) + 1); }
    console.log(`   画像库：离线画像有行 ${withOff}/${g.members.length}；有任一 bad_action ${anyBad}（badSell>0 ${badSellN} / tier2>0 ${t2N} / tiny闪崩卖>0 ${tinyCrash} / low闪崩卖>0 ${lowCrash}）；GMGN 标签分布 ${[...gmTags.entries()].map(([t, n]) => t + '×' + n).join(' ')}`);
    console.log(`   GMGN 30d token_num 中位 ${med(g.members.map((w) => (gm.get(w) || {}).token_num))} | 已实现盈亏 USD 合计 ${(g.members.reduce((s, w) => s + ((gm.get(w) || {}).realized_profit || 0), 0)).toFixed(0)} | 资金来源地址不同的成员数 ${new Set(g.members.map((w) => (gm.get(w) || {}).fund_from_address).filter(Boolean)).size}/${g.members.filter((w) => (gm.get(w) || {}).fund_from_address).length}`);
    // 引擎交集
    const hit = perTok.filter((t) => engBuy.has(t.tok));
    if (hit.length) {
      const lines = [];
      for (const t of hit.slice(0, 12)) {
        for (const b of engBuy.get(t.tok)) {
          const at = new Date(b.at).getTime();
          // 买入时刻：成员净持仓（买代币−卖代币>0）的人数及其占当时全部净流入的比例
          let holders = 0, holderBuy = 0, allBuy = 0, allSell = 0;
          const e = t.e;
          for (const [, m] of e.mem) { const bb = m.buys.filter((x) => x.ts <= at).reduce((s, x) => s + x.bnb, 0); const sb = m.sells.filter((x) => x.ts <= at).reduce((s, x) => s + x.bnb, 0); if (bb - sb > 1e-9) { holders++; holderBuy += bb - sb; } }
          lines.push(`${t.tok.slice(0, 8)}[${b.arm} 买@+${((at - e.t0) / 1000).toFixed(0)}s 成员持仓 ${holders} 人 pnl ${(engPnl.get(t.tok).find((x) => x.arm === b.arm) || {}).pnl != null ? (engPnl.get(t.tok).find((x) => x.arm === b.arm) || {}).pnl.toFixed(4) : '-'}]`);
        }
      }
      console.log(`   引擎基线臂成交过其中 ${hit.length} 票：${lines.join(' ')}`);
    } else console.log('   引擎基线臂未成交过团伙任何票');
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
