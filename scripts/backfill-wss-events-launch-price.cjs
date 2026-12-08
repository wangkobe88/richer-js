#!/usr/bin/env node
/**
 * 回填 wss_events token_create payload.launchPriceBnb（每票真实发行价 P₀，BNB 域）。
 *
 * 用途：时间窗口通道回测（BacktestEngine._loadTokenMetadataFromEvents）经
 * tokenMetaFromCreatePayload 读 payload.launchPriceBnb 注入 FA——回填后窗口回测
 * 才走真实 P₀ 口径；不填=回落平台常量（旧口径）。
 *
 * 背景：P₀ 在 token 创建那一刻不存在（four.meme 要链上读 maxRaising、flap 要首
 * ~35 笔 tick 反解），只能事后回填。此前回填只覆盖 experiment_tokens（源实验通道）
 * 与 case_collection_tokens（Case 集合通道），wss_events（时间窗口通道）漏了。
 *
 * P₀ 求法（与 backfill-launch-price.cjs / backfill-case-launch-price.cjs 同源）：
 *   four.meme = TokenManager2 _tokenInfos 读 maxRaising × 3.1888e-10/1e18 × quote→BNB；
 *   flap = 首 ~35 笔 tick 恒积曲线反解。
 *
 * 幂等：payload.launchPriceBnb 已存在(>0)则跳过；--force 覆盖。
 * 去重：wss_events token_create 有重复行（多实验并发），按 token_address 去重只算一次
 *   P₀，再 PATCH 该 token 的所有 token_create 行（确保时间窗通道 dedup 取到的行也有值）。
 *
 * 用法：
 *   node scripts/backfill-wss-events-launch-price.cjs [--start ISO] [--end ISO] [--platform p] [--dry-run] [--force] [--limit N]
 *   --start/--end：限定 token_create 的 block_time 窗口（缺省全表）；--limit=分页大小（缺省 1000）。
 *
 * 环境：SUPABASE_URL / SUPABASE_SERVICE_KEY（缺省读 config/.env）；--rpc 覆盖 BSC RPC。
 */
'use strict';

const fs = require('fs');
const path = require('path');

(function loadEnv() {
  const envPath = path.join(__dirname, '..', 'config', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  }
})();

const { ethers } = require('ethers');
const { p0BnbFromMaxRaising, fitFlapP0Bnb } = require('../src/market-analysis/launch-price');

const TM2 = '0x5c952063c7fc8610FFDB798152D69F0B9550762b';
const TM2_TOKEN_INFOS_ABI = [
  'function _tokenInfos(address) view returns (address base, address quote, uint256 template, uint256 totalSupply, uint256 maxOffers, uint256 maxRaising, uint256 launchTime, uint256 offers, uint256 funds, uint256 lastPrice, uint256 K, uint256 T, uint256 status)',
];
const ZERO = '0x0000000000000000000000000000000000000000';
const USDT = '0x55d398326f99059ff775485246999027b3197955';
const USDC = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d';
const WBNB = '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c';
const STABLES = new Set([USDT.toLowerCase(), USDC.toLowerCase()]);

const SUPABASE_URL = process.env.SUPABASE_URL;
// 必须 service key：wss_price_ticks 有 RLS，anon key 读不到 → flap 拟合拉不到 ticks 全 skip
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('缺少 SUPABASE_URL / SUPABASE_SERVICE_KEY');
  process.exit(1);
}
async function sq(pathAndQuery) {
  const res = await fetch(SUPABASE_URL + pathAndQuery, {
    headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY },
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return res.json();
}

function parseArgs() {
  const args = process.argv.slice(2);
  const o = { start: null, end: null, platform: null, limit: 0, force: false, dryRun: false, rpc: process.env.RPC_URL || 'https://bsc-dataseed1.binance.org/' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--start') o.start = args[++i];
    else if (args[i] === '--end') o.end = args[++i];
    else if (args[i] === '--platform') o.platform = args[++i];
    else if (args[i] === '--limit') o.limit = parseInt(args[++i], 10) || 0;
    else if (args[i] === '--force') o.force = true;
    else if (args[i] === '--dry-run') o.dryRun = true;
    else if (args[i] === '--rpc') o.rpc = args[++i];
  }
  return o;
}

async function computeP0(provider, tm2, addr, platform) {
  if (platform === 'fourmeme') {
    const info = await tm2._tokenInfos(addr);
    const maxRaisingWei = info.maxRaising;
    if (!(Number(maxRaisingWei) > 0)) return null;
    const quote = (info.quote || ZERO).toLowerCase();
    let rate = 1;
    if (quote !== ZERO && quote !== WBNB.toLowerCase()) {
      if (STABLES.has(quote)) {
        const t = await sq(`/rest/v1/wss_price_ticks?token_address=eq.${addr}&price_usd=not.is.null&price_bnb=gt.0&order=block_time.asc&limit=1&select=price_usd,price_bnb`);
        if (!t.length || !(t[0].price_usd > 0) || !(t[0].price_bnb > 0)) return null;
        rate = t[0].price_bnb / t[0].price_usd;
      } else {
        return null; // 非稳定币 quote：不做链上 quote→BNB
      }
    }
    return p0BnbFromMaxRaising(maxRaisingWei, rate);
  }
  if (platform === 'flap') {
    const ticks = await sq(`/rest/v1/wss_price_ticks?token_address=eq.${addr}&price_outlier=eq.false&price_bnb=gt.0&order=block_time.asc&limit=35&select=trade_type,bnb_amount,token_amount,price_bnb`);
    if (ticks.length < 2) return null;
    return fitFlapP0Bnb(ticks.map((t) => ({ trade_type: t.trade_type, bnb_amount: Number(t.bnb_amount), token_amount: Number(t.token_amount), price_bnb: Number(t.price_bnb) })));
  }
  return null;
}

async function main() {
  const o = parseArgs();
  const provider = new ethers.JsonRpcProvider(o.rpc, 56, { batchMaxCount: 1 });
  const tm2 = new ethers.Contract(TM2, TM2_TOKEN_INFOS_ABI, provider);

  // 读 wss_events token_create（窗口过滤），去重归组 token_address → rows
  const filters = ['kind=eq.token_create'];
  if (o.start) filters.push(`block_time=gte.${encodeURIComponent(o.start)}`);
  if (o.end) filters.push(`block_time=lte.${encodeURIComponent(o.end)}`);
  if (o.platform) filters.push(`platform=eq.${o.platform}`);
  const tokens = new Map(); // token_address -> { platform, rows: [{id, payload}] }
  const pageLimit = Math.min(o.limit || 1000, 1000);
  let lastId = null, readRows = 0;
  for (;;) {
    let q = `/rest/v1/wss_events?select=id,token_address,platform,payload&order=id.asc&limit=${pageLimit}`;
    if (lastId) q += `&id=gt.${lastId}`;
    if (filters.length) q += '&' + filters.join('&');
    const rows = await sq(q);
    if (!rows.length) break;
    for (const row of rows) {
      if (!row.token_address) continue;
      let entry = tokens.get(row.token_address);
      if (!entry) { entry = { platform: row.platform || 'fourmeme', rows: [] }; tokens.set(row.token_address, entry); }
      entry.rows.push({ id: row.id, payload: row.payload || {} });
    }
    readRows += rows.length;
    lastId = rows[rows.length - 1].id;
    if (rows.length < pageLimit) break;
  }
  console.log(`窗口 token_create 去重后 ${tokens.size} 票（原始行 ${readRows}）`);

  let written = 0, skipped = 0, failed = 0, done = 0;
  for (const [addr, entry] of tokens) {
    done++;
    // 幂等：任一行的 payload 已有 launchPriceBnb>0 且非 force → 跳过（每票统一算一次）
    if (!o.force && entry.rows.some((r) => typeof r.payload.launchPriceBnb === 'number' && r.payload.launchPriceBnb > 0)) { skipped++; continue; }

    let p0 = null;
    try { p0 = await computeP0(provider, tm2, addr, entry.platform); }
    catch (e) { failed++; console.log(`  ERR ${addr.slice(0, 10)} ${entry.platform} ${e.message || e}`); continue; }
    if (p0 == null || !(p0 > 0)) { skipped++; continue; }

    if (o.dryRun) {
      console.log(`  ${addr.slice(0, 10)}  ${entry.platform}  行数=${entry.rows.length}  P0=${p0.toExponential(4)}`);
      written++;
      if (done % 200 === 0) console.log(`  ... done=${done} written=${written} skipped=${skipped} failed=${failed}`);
      continue;
    }

    for (const row of entry.rows) {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/wss_events?id=eq.${row.id}`, {
        method: 'PATCH',
        headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ payload: { ...row.payload, launchPriceBnb: p0 } }),
      });
      if (!res.ok) { failed++; console.log(`  WRITE-ERR ${addr.slice(0, 10)} id=${row.id} ${res.status} ${(await res.text()).slice(0, 120)}`); }
      else { written++; }
    }
    if (done % 100 === 0) console.log(`  ... done=${done} written=${written} skipped=${skipped} failed=${failed}`);
  }
  console.log(`完成：done=${done} written=${written} skipped=${skipped} failed=${failed}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
