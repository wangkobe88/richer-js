#!/usr/bin/env node
/**
 * 回填 Case 集合成员的 token_meta.payload.launchPriceBnb（每票真实发行价 P₀，BNB 域）。
 *
 * 用途：case 集合通道回测（BacktestEngine._loadTokenMetadataFromCaseSet）经
 * tokenMetaFromCreatePayload 读 payload.launchPriceBnb 注入 FA——回填后 case 集合
 * 回测才走真实 P₀ 口径；不填=回落平台常量（旧口径，用于 before/after 对比的 before 侧）。
 *
 * P₀ 求法（与 scripts/backfill-launch-price.cjs 同源）：
 *   four.meme = TokenManager2 _tokenInfos 读 maxRaising × 3.1888e-10/1e18 × quote→BNB；
 *   flap = 首 ~35 笔 tick 恒积曲线反解。
 *
 * 幂等：payload.launchPriceBnb 已存在则跳过；--force 覆盖。
 *
 * 用法：
 *   node scripts/backfill-case-launch-price.cjs --collection <uuid> [--dry-run] [--force]
 *
 * 环境：SUPABASE_URL / SUPABASE_KEY（缺省读 config/.env）；--rpc 覆盖 BSC RPC。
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
  const o = { collection: null, force: false, dryRun: false, rpc: process.env.RPC_URL || 'https://bsc-dataseed1.binance.org/' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--collection') o.collection = args[++i];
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
        return null; // 非稳定币 quote：本脚本不做链上 quote→BNB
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
  if (!o.collection) { console.error('用法: node scripts/backfill-case-launch-price.cjs --collection <uuid> [--dry-run] [--force]'); process.exit(1); }

  const provider = new ethers.JsonRpcProvider(o.rpc, 56, { batchMaxCount: 1 });
  const tm2 = new ethers.Contract(TM2, TM2_TOKEN_INFOS_ABI, provider);

  // 拉集合成员（分页 500）
  const members = [];
  for (let from = 0; ; from += 500) {
    const page = await sq(`/rest/v1/case_collection_tokens?collection_id=eq.${o.collection}&select=id,token_address,platform,token_meta&order=id.asc&limit=500&offset=${from}`);
    if (!page.length) break;
    members.push(...page);
    if (page.length < 500) break;
  }
  console.log(`集合成员 ${members.length} 张，开始处理...`);

  let written = 0, skipped = 0, failed = 0;
  for (const m of members) {
    const addr = m.token_address;
    const platform = m.platform || 'flap';
    const meta = m.token_meta || {};
    const payload = meta.payload || {};
    if (!o.force && typeof payload.launchPriceBnb === 'number' && payload.launchPriceBnb > 0) { skipped++; continue; }

    let p0 = null;
    try {
      p0 = await computeP0(provider, tm2, addr, platform);
    } catch (e) {
      failed++;
      console.log(`  ERR ${addr.slice(0, 10)} ${platform} ${e.message || e}`);
      continue;
    }
    if (p0 == null || !(p0 > 0)) { skipped++; continue; }

    if (o.dryRun) {
      console.log(`  ${addr.slice(0, 10)}  ${platform}  P0=${p0.toExponential(4)} BNB`);
      written++;
      continue;
    }

    const newPayload = { ...payload, launchPriceBnb: p0 };
    const res = await fetch(`${SUPABASE_URL}/rest/v1/case_collection_tokens?id=eq.${m.id}`, {
      method: 'PATCH',
      headers: {
        apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY,
        'Content-Type': 'application/json', Prefer: 'return=minimal',
      },
      body: JSON.stringify({ token_meta: { ...meta, payload: newPayload } }),
    });
    if (!res.ok) {
      failed++;
      console.log(`  WRITE-ERR ${addr.slice(0, 10)} ${res.status} ${(await res.text()).slice(0, 120)}`);
    } else {
      written++;
    }
  }
  console.log(`完成：written=${written} skipped=${skipped} failed=${failed}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
