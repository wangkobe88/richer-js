#!/usr/bin/env node
/**
 * 分类器对「同秒内 tick 顺序」的敏感性（182 跑；只读回测 tick 缓存）
 * 背景：离线 build-token-profiles 只按 block_time 排序、不取 log_index → 同秒内顺序由库返回序决定（非链上真序）。
 * BSC 现行出块 ~0.45s（一秒 2.2 块），同秒多笔很常见；闪崩/暴力块判定依赖首末价。
 * 对比：链上真序(ts,blk,logIdx) vs 各票「同秒组内随机打乱」20 次的类别分布。
 * 用法（182）：node scripts/tmp-classifier-order-sensitivity.cjs --scope <缓存目录名> [--trials 20]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const C = require('./shared/token-classifier');

const CACHE_ROOT = path.join(__dirname, '..', 'data', 'tick-cache', 'backtest');
const argv = process.argv.slice(2);
const scope = argv[argv.indexOf('--scope') + 1];
const TRIALS = argv.includes('--trials') ? Number(argv[argv.indexOf('--trials') + 1]) : 20;
if (!scope || scope.startsWith('--')) { console.error('缺 --scope'); process.exit(1); }

(async () => {
  for (const plat of ['flap', 'fourmeme']) {
    const base = path.join(CACHE_ROOT, scope, `${plat}.jsonl.gz`);
    if (!fs.existsSync(base)) continue;
    const byTok = new Map();
    const rl = readline.createInterface({ input: fs.createReadStream(base).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      const r = JSON.parse(line);
      const tok = (r.token_address || '').toLowerCase();
      if (!tok) continue;
      let a = byTok.get(tok);
      if (!a) { a = []; byTok.set(tok, a); }
      a.push({ ts: new Date(r.block_time).getTime(), blk: r.block_number, li: r.log_index, blockNumber: r.block_number, isBuy: String(r.trade_type).toLowerCase() === 'buy',
        bnbAmount: Number(r.bnb_amount) || 0, priceBnb: Number(r.price_bnb) || 0, priceUsd: r.price_usd == null ? null : Number(r.price_usd),
        priceReliable: !r.price_outlier && Number(r.price_bnb) > 0 && (Number(r.bnb_amount) || 0) >= C.MAP_DUST_BNB });
    }
    const supply = plat === 'flap' ? 1e9 : 0; // fourmeme 需逐票发行量：本测试只看「顺序」影响，用票内相对比较（supply 不影响 wash/闪崩判定，只影响市值档）
    let n = 0, multiSameSec = 0, chainWash = 0, everFlip = 0, sumFlip = 0, flipsBy = {};
    let chainViolent = 0, everViolentDiff = 0, chainFlash = 0, everFlashDiff = 0;
    const distChain = new Map(), distShuf = new Map();
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (const ticks of byTok.values()) {
      if (ticks.length < 10) continue;
      n++;
      // 同秒多笔的票占比
      const secCnt = new Map();
      for (const t of ticks) secCnt.set(t.ts, (secCnt.get(t.ts) || 0) + 1);
      if ([...secCnt.values()].some((c) => c > 1)) multiSameSec++;
      const chain = [...ticks].sort((a, b) => a.ts - b.ts || a.blk - b.blk || a.li - b.li);
      const rc = C.classifyToken(chain, { totalSupply: supply });
      distChain.set(rc.category, (distChain.get(rc.category) || 0) + 1);
      if (rc.category === 'wash') chainWash++;
      if (rc.flashCrashPeriod) chainFlash++;
      if (rc.violentCrashBlocks.length) chainViolent++;
      let flipped = false, vd = false, fd = false;
      for (let tr = 0; tr < TRIALS; tr++) {
        // 同秒组内随机打乱（保留秒序）：模拟离线管线的任意同秒序
        const groups = new Map();
        for (const t of ticks) { if (!groups.has(t.ts)) groups.set(t.ts, []); groups.get(t.ts).push(t); }
        const shuf = [];
        for (const ts of [...groups.keys()].sort((a, b) => a - b)) {
          const g = groups.get(ts);
          for (let i = g.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [g[i], g[j]] = [g[j], g[i]]; }
          shuf.push(...g);
        }
        const rs = C.classifyToken(shuf, { totalSupply: supply });
        if (tr === 0) distShuf.set(rs.category, (distShuf.get(rs.category) || 0) + 1);
        if (rs.category !== rc.category) { flipped = true; const k = `${rc.category}→${rs.category}`; flipsBy[k] = (flipsBy[k] || 0) + 1; sumFlip++; }
        if (rs.violentCrashBlocks.length !== rc.violentCrashBlocks.length) vd = true;
        if (!!rs.flashCrashPeriod !== !!rc.flashCrashPeriod) fd = true;
      }
      if (flipped) everFlip++;
      if (vd) everViolentDiff++;
      if (fd) everFlashDiff++;
    }
    const p = (a, b) => (b > 0 ? (a / b * 100).toFixed(2) + '%' : '-');
    console.log(`\n[${scope}/${plat}] 可分类票 ${n} | 同秒多笔的票 ${multiSameSec}(${p(multiSameSec, n)}) | 现行(wash) ${chainWash} | 有闪崩段 ${chainFlash} | 有暴力块 ${chainViolent}`);
    console.log(`   同秒乱序 ${TRIALS} 次：类别曾翻转的票 ${everFlip}(${p(everFlip, n)}) | 闪崩段有无曾变 ${everFlashDiff}(${p(everFlashDiff, n)}；占链上真序有闪崩段的 ${p(everFlashDiff, chainFlash)}) | 暴力块个数曾变 ${everViolentDiff}(${p(everViolentDiff, n)}；占有暴力块的 ${p(everViolentDiff, chainViolent)})`);
    console.log(`   链上真序类别分布: ${[...distChain.entries()].sort((a, b) => b[1] - a[1]).map(([c, k]) => c + ':' + k).join(' ')}`);
    console.log(`   乱序一次类别分布: ${[...distShuf.entries()].sort((a, b) => b[1] - a[1]).map(([c, k]) => c + ':' + k).join(' ')}`);
    console.log(`   翻转方向（票×次合计 ${sumFlip}）: ${Object.entries(flipsBy).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => k + '×' + v).join('  ')}`);
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
