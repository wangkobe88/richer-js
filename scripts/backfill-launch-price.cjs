#!/usr/bin/env node
/**
 * 回填 experiment_tokens.launch_price_bnb（每票真实发行价 P₀，BNB 域）。
 *
 * 来源：
 *   - four.meme：TokenManager2 `_tokenInfos(token)` 读 maxRaising → P₀ = maxRaising×3.1888e-10/1e18×quote→BNB 汇率
 *     （BNB 盘 quote=0x0 汇率=1；USDT/USDC 盘用首 tick 隐含 BNB/USD 折算；其它 quote 盘跳过留 null=回落常量）。
 *   - flap：首 ~35 笔 tick 恒积曲线反解 P₀ = R/(1e9+h)（纯函数 fitFlapP0Bnb）。
 *
 * 幂等：已填（launch_price_bnb 非空）的票跳过；可重复跑增量。
 *
 * 用法：
 *   node scripts/backfill-launch-price.cjs                        # 全量（未回填的票）
 *   node scripts/backfill-launch-price.cjs --platform flap        # 只 flap
 *   node scripts/backfill-launch-price.cjs --token 0x...          # 单票（含已填则覆盖需 --force）
 *   node scripts/backfill-launch-price.cjs --limit 200            # 限量（调试）
 *   node scripts/backfill-launch-price.cjs --force                # 覆盖已填值
 *
 * 环境：SUPABASE_URL / SUPABASE_KEY（缺省读 config/.env）；--rpc 覆盖 BSC RPC（缺省 dataseed1）。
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
//（fourmeme BNB 盘走链上读不碰这表，才误显「部分成功」）。与 dbManager 同序。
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
  const o = { platform: null, token: null, experiment: null, limit: 0, force: false, dryRun: false, rpc: process.env.RPC_URL || 'https://bsc-dataseed1.binance.org/' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--platform') o.platform = args[++i];
    else if (args[i] === '--token') o.token = args[++i];
    else if (args[i] === '--experiment') o.experiment = args[++i];
    else if (args[i] === '--limit') o.limit = parseInt(args[++i], 10) || 0;
    else if (args[i] === '--force') o.force = true;
    else if (args[i] === '--dry-run') o.dryRun = true;
    else if (args[i] === '--rpc') o.rpc = args[++i];
  }
  return o;
}

async function main() {
  const o = parseArgs();
  const provider = new ethers.JsonRpcProvider(o.rpc, 56, { batchMaxCount: 1 });
  const tm2 = new ethers.Contract(TM2, TM2_TOKEN_INFOS_ABI, provider);

  // 拉候选票：未回填（launch_price_bnb is null）或 --force 全部；keyset 分页（id>lastId）。
  // ⚠ 不能用 offset 分页：回填写入 launch_price_bnb 会从 is null 结果集移除该行，
  //   导致 offset 错位漏票（实证 3225 票只处理 2470）。id 是稳定键，keyset 不漂移。
  const filters = [];
  if (!o.force) filters.push('launch_price_bnb=is.null');
  if (o.platform) filters.push(`platform=eq.${o.platform}`);
  if (o.token) filters.push(`token_address=eq.${o.token.toLowerCase()}`);
  if (o.experiment) filters.push(`experiment_id=eq.${o.experiment}`);
  const pageLimit = Math.min(o.limit || 1000, 1000);

  let done = 0, written = 0, skipped = 0, failed = 0;
  let lastId = null;

  for (;;) {
    let q = `/rest/v1/experiment_tokens?select=id,token_address,platform&order=id.asc&limit=${pageLimit}`;
    if (lastId) q += `&id=gt.${lastId}`;
    if (filters.length) q += '&' + filters.join('&');
    const rows = await sq(q);
    if (!rows.length) break;

    for (const row of rows) {
      const addr = row.token_address;
      const platform = row.platform || 'fourmeme';
      let p0 = null;
      try {
        if (platform === 'fourmeme') {
          const info = await tm2._tokenInfos(addr);
          const maxRaisingWei = info.maxRaising;
          if (!(Number(maxRaisingWei) > 0)) { skipped++; continue; }
          const quote = (info.quote || ZERO).toLowerCase();
          let rate = 1;
          if (quote !== ZERO && quote !== WBNB.toLowerCase()) {
            if (STABLES.has(quote)) {
              // USDT/USDC：1/bnbUsd，用该票首 tick 隐含 BNB/USD
              const t = await sq(`/rest/v1/wss_price_ticks?token_address=eq.${addr}&price_usd=not.is.null&price_bnb=gt.0&order=block_time.asc&limit=1&select=price_usd,price_bnb`);
              if (!t.length || !(t[0].price_usd > 0) || !(t[0].price_bnb > 0)) { skipped++; continue; }
              rate = t[0].price_bnb / t[0].price_usd; // 1 USD → BNB
            } else {
              // 非稳定币 quote：本脚本不做链上 quote→BNB，跳过留 null（回落常量）
              skipped++; continue;
            }
          }
          p0 = p0BnbFromMaxRaising(maxRaisingWei, rate);
        } else if (platform === 'flap') {
          const ticks = await sq(`/rest/v1/wss_price_ticks?token_address=eq.${addr}&price_outlier=eq.false&price_bnb=gt.0&order=block_time.asc&limit=35&select=trade_type,bnb_amount,token_amount,price_bnb`);
          if (ticks.length < 2) { skipped++; continue; }
          p0 = fitFlapP0Bnb(ticks.map((t) => ({ trade_type: t.trade_type, bnb_amount: Number(t.bnb_amount), token_amount: Number(t.token_amount), price_bnb: Number(t.price_bnb) })));
          if (p0 == null) { skipped++; continue; }
        } else {
          skipped++; continue; // gang/未知：无 P₀ 口径
        }
      } catch (e) {
        failed++;
        console.log(`  ERR ${addr.slice(0, 10)} ${platform} ${e.message || e}`);
        continue;
      }

      if (p0 == null || !(p0 > 0)) { skipped++; continue; }

      if (o.dryRun) {
        console.log(`  ${addr.slice(0, 10)}  ${platform}  P0=${p0.toExponential(4)} BNB`);
        written++; done++;
        continue;
      }

      const res = await fetch(`${SUPABASE_URL}/rest/v1/experiment_tokens?token_address=eq.${addr}`, {
        method: 'PATCH',
        headers: {
          apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY,
          'Content-Type': 'application/json', Prefer: 'return=minimal',
        },
        body: JSON.stringify({ launch_price_bnb: p0 }),
      });
      if (!res.ok) {
        failed++;
        console.log(`  WRITE-ERR ${addr.slice(0, 10)} ${res.status} ${(await res.text()).slice(0, 120)}`);
      } else {
        written++;
      }
      done++;
      if (done % 50 === 0) console.log(`  ... ${done}  written=${written} skipped=${skipped} failed=${failed}`);
    }
    lastId = rows[rows.length - 1].id;
    if (rows.length < pageLimit) break; // 末页
  }
  console.log(`完成：written=${written} skipped=${skipped} failed=${failed}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
