#!/usr/bin/env node
/**
 * 曲线反解发行价 P₀（"开盘价"）——flap 恒积曲线拟合 + four.meme 链上读 maxRaising。
 *
 * 背景：AVE 的 launch_price 是全平台统一常量（flap 恒 0.0000039），不是真实开盘价；
 *       真实开盘价 = 各票 bonding curve 的初始价 P₀。本脚本从链上成交反解 P₀：
 *   - flap：  曲线恒积 N×(eth+R)=k，N₀=1e9+h，P₀=R/N₀。用首 N 笔成交
 *             （bnb_amount/token_amount/price_bnb）拟合 R,h,λb,λs → P₀。
 *             验证：표표(主档 BNB 盘) 拟合 R=6.14、P₀=5.51e-9 ≈ FL 常量 5.546e-9（-0.6%）。
 *   - four.meme：P₀_quote = maxRaising_wei × 3.1888e-10 / 1e18（quote 域）；
 *             BNB 盘(quote=0x0) 即 BNB；USDT/USDC 盘按首 tick 隐含 BNB/USD 折算；
 *             其它 quote 盘只报 quote 域 P₀（不猜汇率）。
 *
 * 用法：
 *   node scripts/fit-launch-price.cjs 0xaddr1 [0xaddr2 ...]
 *   node scripts/fit-launch-price.cjs --collection <uuid>
 *
 * 环境：SUPABASE_URL / SUPABASE_KEY（缺省读 config/.env 的 service key）；
 *       可选 --rpc <url> 覆盖 BSC RPC（缺省 bsc-dataseed1）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

// ── 环境加载（config/.env） ──
(function loadEnv() {
  const envPath = path.join(__dirname, '..', 'config', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  }
})();

// ── 常量 ──
const FL = 6.14 / (107036752 + 1e9);          // flap 主力档 P₀ ≈ 5.546e-9 BNB
const FM = 4496173469e-18;                     // four.meme 主流档 P₀ ≈ 4.496e-9 BNB
const FM_MAXRAISING_COEF = 3.1888e-10;         // P₀_quote = maxRaising(quote) × coef（五档 <0.01%）
const TM2 = '0x5c952063c7fc8610FFDB798152D69F0B9550762b'; // four.meme TokenManager2
const USDT = '0x55d398326f99059ff775485246999027b3197955';
const USDC = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d';
const ZERO = '0x0000000000000000000000000000000000000000';

// ── 参数解析 ──
function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { tokens: [], collection: null, rpc: process.env.RPC_URL || 'https://bsc-dataseed1.binance.org/' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--collection') { opts.collection = args[++i]; }
    else if (args[i] === '--rpc') { opts.rpc = args[++i]; }
    else if (args[i].startsWith('0x')) { opts.tokens.push(args[i]); }
  }
  return opts;
}

// ── Supabase REST ──
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('缺少 SUPABASE_URL / SUPABASE_SERVICE_KEY（config/.env 或环境变量）');
  process.exit(1);
}
async function sq(pathAndQuery) {
  const res = await fetch(SUPABASE_URL + pathAndQuery, {
    headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY },
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text().then(t => t.slice(0, 120))}`);
  return res.json();
}

// ── RPC / ethers ──
const { ethers } = require('ethers');

// ── flap 曲线拟合 ──
function fitFlap(ticks) {
  const simulate = (R, h, lb, ls) => {
    const N0 = 1e9 + h, k = N0 * R;
    let eth = 0, N = N0;
    const out = [];
    for (const t of ticks) {
      const g = t.bnb_amount;
      const de = t.trade_type === 'buy' ? lb * g : ls * g;
      eth += (t.trade_type === 'buy' ? de : -de);
      const N2 = k / (eth + R);
      const ds = t.trade_type === 'buy' ? N - N2 : N2 - N;
      out.push({ ds, post: k / (N2 * N2) });
      N = N2;
    }
    return out;
  };
  const loss = (R, h, lb, ls) => {
    if (!(R > 0 && h > -1e9 && lb > 0.5 && lb < 1.5 && ls > 0.5 && ls < 1.5)) return 1e18;
    let out;
    try { out = simulate(R, h, lb, ls); } catch { return 1e18; }
    let s = 0;
    for (let i = 0; i < ticks.length; i++) {
      const e1 = Math.log(out[i].ds / ticks[i].token_amount);
      const e2 = Math.log(out[i].post / ticks[i].price_bnb);
      s += e1 * e1 + e2 * e2 * 4;
    }
    return s;
  };
  let best = [6.14, 107036752, 0.99, 1.01];
  let bestL = loss(...best);
  let step = [1.0, 2e7, 0.02, 0.02];
  // 确定性种子（按首 tick 时间）
  let seed = 0;
  for (const c of String(ticks[0].block_time || '0')) seed = (seed * 31 + c.charCodeAt(0)) % 1000003;
  const rnd = mulberry32(seed);
  for (let it = 0; it < 1800; it++) {
    for (let j = 0; j < 4; j++) {
      for (const d of [1, -1]) {
        const c = best.slice();
        c[j] += d * step[j] * (0.3 + rnd());
        const l = loss(...c);
        if (l < bestL) { best = c; bestL = l; }
      }
    }
    if (it % 300 === 299) step = step.map(s => s * 0.5);
  }
  return { R: best[0], h: best[1], lb: best[2], ls: best[3], loss: bestL, p0: best[0] / (1e9 + best[1]) };
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── four.meme 链上读 maxRaising ──
const TM2_ABI = ['function _tokenInfos(address) view returns (address base, address quote, uint256 template, uint256 totalSupply, uint256 maxOffers, uint256 maxRaising, uint256 launchTime, uint256 offers, uint256 funds, uint256 lastPrice, uint256 K, uint256 T, uint256 status)'];

// ── 主流程 ──
async function main() {
  const opts = parseArgs();
  let tokens = opts.tokens;

  if (opts.collection) {
    const rows = await sq(`/rest/v1/case_collection_tokens?collection_id=eq.${opts.collection}&select=token_address&limit=1000`);
    tokens = rows.map(r => r.token_address);
    if (!tokens.length) { console.error('集合无成员或不存在'); process.exit(1); }
  }
  if (!tokens.length) {
    console.error('用法: node scripts/fit-launch-price.cjs 0xaddr... | --collection <uuid>');
    process.exit(1);
  }

  const provider = new ethers.JsonRpcProvider(opts.rpc);
  const tm2 = new ethers.Contract(TM2, TM2_ABI, provider);

  console.log(`token                    plat       quote   first_tick    P0           vs常量      R/说明`);
  console.log('-'.repeat(100));

  for (const addr of tokens) {
    const short = addr.slice(0, 6) + '..' + addr.slice(-4);
    try {
      const ticks = await sq(`/rest/v1/wss_price_ticks?token_address=eq.${addr}&order=block_time.asc&limit=35&select=block_time,trade_type,price_bnb,bnb_amount,token_amount,platform,quote_token,price_usd`);
      if (!ticks.length) { console.log(`${short}  (无 tick)`); continue; }
      const r0 = ticks[0];
      const plat = r0.platform || '?';
      const quote = (r0.quote_token || '0x0').toLowerCase();
      const ft = r0.price_bnb;
      const bnbUsd = r0.price_usd && r0.price_usd > 0 ? r0.price_usd / r0.price_bnb : null;

      if (plat === 'fourmeme') {
        const info = await tm2._tokenInfos(addr);
        const maxRaisingWei = info.maxRaising;
        const quoteAddr = (info.quote || ZERO).toLowerCase();
        const p0Quote = Number(maxRaisingWei) / 1e18 * FM_MAXRAISING_COEF;
        let p0Bnb = null, note = '';
        if (quoteAddr === ZERO) { p0Bnb = p0Quote; note = 'BNB盘'; }
        else if (quoteAddr === USDT.toLowerCase() || quoteAddr === USDC.toLowerCase()) {
          p0Bnb = bnbUsd ? p0Quote / bnbUsd : null;
          note = quoteAddr === USDT.toLowerCase() ? 'USDT盘' : 'USDC盘';
        } else { note = `quote盘(0x${info.quote.slice(2, 6)}) P0_quote=${p0Quote.toExponential(3)}`; }
        const ratio = p0Bnb ? p0Bnb / FM : null;
        console.log(`${short}  fourmeme  ${note.padEnd(8)}  ${fmt(ft)}  ${p0Bnb ? fmt(p0Bnb) : 'N/A'}  ${ratio ? ratio.toFixed(2) + 'x' : 'N/A'}  maxRaising=${(Number(maxRaisingWei) / 1e18).toFixed(0)}`);
      } else {
        const fit = fitFlap(ticks);
        const ratio = fit.p0 / FL;
        console.log(`${short}  ${plat.padEnd(9)}  ${qname(quote).padEnd(7)}  ${fmt(ft)}  ${fmt(fit.p0)}  ${ratio.toFixed(2) + 'x'}  R=${fit.R.toFixed(2)} loss=${fit.loss.toFixed(2)}`);
      }
    } catch (e) {
      console.log(`${short}  ERR ${e.message || e}`);
    }
  }
}

const QNAMES = {
  [USDT]: 'USDT', [USDC]: 'USDC',
  '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': 'BTCB',
  '0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1': 'SPCXB',
  '0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb': 'ZEC',
  '0x25d887ce7a35172c62febfd67a1856f20faebb00': 'PEPE',
  '0x7138b48df7d98d7e3cc221bfe7192d0a178182d8': 'SPYB',
  '0x9b8e987e6fec8cf1380c4dca7071e2c7853aeea1': 'FXIon',
};
function qname(q) { return q === '0x0' || !q ? 'BNB' : (QNAMES[q] || q.slice(0, 6)); }
function fmt(v) { return v == null ? 'N/A' : (v >= 1e-3 ? v.toFixed(6) : v.toExponential(3)); }

main().catch(e => { console.error(e.message || e); process.exit(1); });
