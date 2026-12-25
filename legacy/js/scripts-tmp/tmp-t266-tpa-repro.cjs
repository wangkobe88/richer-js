#!/usr/bin/env node
// 只读（182 跑）：按回测引擎同款口径独立复现 TPA 钱包画像——w1003 窗口 tick 缓存 → 引擎 tick 行形状
// （_loadWssTicks：时间窗过滤 + T148d 补 block_time）→ setWalletTicksIndex → preloadTokenProfiles（库内标签）
// → _computeWalletProfilesBatch（引擎同款批量路径·内存索引）→ 指定钱包在指定时刻的画像计数。
// 用来定位「模拟器 vs 引擎」逐钱包差异出在哪一层。
// 用法：node scripts/tmp-t266-tpa-repro.cjs <scope 目录名> <wallet>=<ISO 时刻> [...]
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const zlib = require('zlib');
const fs = require('fs');
const readline = require('readline');
const { dbManager } = require('../src/services/dbManager');
const { TpaGateService } = require('../src/market-analysis/tpa-gate');
const { scoreProfile } = require('../src/services/wallet-scorer');
const [SCOPE, ...PAIRS] = process.argv.slice(2);
if (!SCOPE || !PAIRS.length) { console.error('用法: tmp-t266-tpa-repro.cjs <scope 目录名> <wallet>=<ISO> [...]'); process.exit(1); }
const m = /^win-(\d{8})t(\d{9})z_(\d{8})t(\d{9})z$/.exec(SCOPE);
const iso = (d, t) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}.${t.slice(6)}Z`;
(async () => {
  const db = dbManager.getClient();
  const dir = `/home/ubuntu/richer-js/data/tick-cache/backtest/${SCOPE}`;
  let raw = 0; const ticks = [];
  let START = null, END = null;
  if (m) { START = Date.parse(iso(m[1], m[2])); END = Date.parse(iso(m[3], m[4])); }
  for (const p of ['flap', 'fourmeme']) {
    const rl = readline.createInterface({ input: fs.createReadStream(`${dir}/${p}.jsonl.gz`).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const l of rl) {
      if (!l) continue;
      const row = JSON.parse(l); raw++;
      const ts = Date.parse(row.block_time);
      if (START != null && (ts < START || ts > END)) continue;
      ticks.push({ token_address: row.token_address, trade_type: row.trade_type, trader_address: row.trader_address, sender_address: row.sender_address || null,
        price_bnb: Number(row.price_bnb), price_usd: row.price_usd === null ? null : Number(row.price_usd), bnb_amount: Number(row.bnb_amount || 0),
        token_amount: Number(row.token_amount || 0), block_number: row.block_number, timestamp: ts, block_time: new Date(ts).toISOString(),
        price_outlier: row.price_outlier || false });
    }
  }
  console.log(`缓存原始行 ${raw} → 时间窗内 ${ticks.length}（${SCOPE}）`);
  const svc = new TpaGateService({ profileLookbackDays: 36500 }, { alignClassifiedAsOf: true });
  console.log(`钱包索引：${svc.setWalletTicksIndex(ticks)} wallets`);
  const toks = [...new Set(ticks.map((t) => t.token_address))];
  const t0 = Date.now();
  console.log(`token 分类预载：${toks.length} token → cache ${await svc.preloadTokenProfiles(toks, db)}（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
  for (const pair of PAIRS) {
    const [w, at] = pair.split('=');
    // 引擎路径 = evaluate → _computeHolderMetrics → _computeWalletProfilesBatch（内存索引分支）；
    // 单 holder 的 _computeWalletProfile 走 DB 直查（web 路径，全历史）——不是引擎口径
    const [r] = await svc._computeWalletProfilesBatch([{ address: w, net: 1 }], Date.parse(at));
    const p = r;
    const sc = scoreProfile(p);
    console.log(`${w.slice(0, 10)} @ ${at} | ticks ${p.tickCount} tokenCount ${p.tokenCount} totalBnb ${Number(p.totalBnb).toFixed(3)} avgBnb ${Number(p.avgBnb).toFixed(4)} | badSell ${p.badSellCount}/${p.crashLargeSellCount} badBuy ${p.badBuyCount}/${p.earlyLargeBuyCount} | score ${sc.score} beforeCap ${sc.breakdown.totalBeforeCap} mal ${sc.breakdown.maliciousCap.applied}/${sc.breakdown.maliciousCap.reason}`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
