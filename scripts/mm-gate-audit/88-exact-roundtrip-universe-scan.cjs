#!/usr/bin/env node
// 静态扫描（182 跑，只读零 DB）：四窗全 token 宇宙——每票全生命周期的
// exactRoundTripWalletSharePct（FA T326 同口径：钱包累计买 token ≈ 累计卖 token 的钱包数 ÷ 全史买入钱包数 ×100，
// 买卖 token 量相对误差 1e-9 / 尘门 minTickBnb=0.001，与回测 FA 喂法一致）+ 盘面形状（首价/峰值/峰后回撤/时长/成交量）。
// 另记「价格峰值那一刻」的该键值（shAtPeak）与「自峰值回撤首次 ≥30%」那一刻的该键值（shAtDd30），看它是否滞后于行情。
// 用法：node scripts/mm-gate-audit/88-exact-roundtrip-universe-scan.cjs [out=/tmp/exact-rt-universe.jsonl]
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const OUT = process.argv[2] || '/tmp/exact-rt-universe.jsonl';
const CACHE_ROOT = '/home/ubuntu/richer-js/data/tick-cache/backtest';
const WINS = [
    ['w1', 'win-20261214t075000000z_20261216t075000000z'],
    ['w2', 'win-20261212t075000000z_20261214t075000000z'],
    ['w3', 'win-20261210t075000000z_20261212t075000000z'],
    ['w4', 'win-20261208t075000000z_20261210t075000000z'],
];
const DUST = 0.001;
const RT_TOL = 1e-9;
const approxEq = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= Math.max(a, b) * RT_TOL;
const rtKey = (tok) => Number(tok).toPrecision(10);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const P2 = (x) => (Number.isFinite(x) ? parseFloat(x.toFixed(2)) : null);

async function loadWindow(dir) {
    const byTok = new Map();
    const seenIds = new Set();
    let rows = 0;
    for (const plat of ['fourmeme', 'flap']) {
        for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
            const f = path.join(dir, name);
            if (!fs.existsSync(f)) continue;
            const stream = gz ? fs.createReadStream(f).pipe(zlib.createGunzip()) : fs.createReadStream(f);
            const rl = readline.createInterface({ input: stream });
            for await (const line of rl) {
                if (!line) continue;
                let r;
                try { r = JSON.parse(line); } catch { continue; }
                if (r.id != null) { if (seenIds.has(r.id)) continue; seenIds.add(r.id); }
                rows++;
                const a = String(r.token_address || '').toLowerCase();
                let arr = byTok.get(a);
                if (!arr) { arr = []; byTok.set(a, arr); }
                arr.push({
                    ms: Date.parse(r.block_time), p: num(r.price_bnb), out: r.price_outlier === true,
                    bn: num(r.block_number), li: num(r.log_index), bnb: num(r.bnb_amount), tok: num(r.token_amount),
                    buy: r.trade_type === 'buy' || r.trade_type === 'BUY',
                    w: String(r.sender_address || r.trader_address || '').toLowerCase(),
                });
            }
        }
    }
    return { byTok, rows };
}

function analyzeToken(ticks) {
    ticks.sort((x, y) => x.ms - y.ms || (x.bn ?? -1) - (y.bn ?? -1) || (x.li ?? 0) - (y.li ?? 0));
    // FA state（只喂非尘 tick）
    const buyerSet = new Set();
    const wBuy = new Map(), wSell = new Map();
    let exactCount = 0;
    // T326 tick 级 book（最终算 sellShare / cross）
    const book = new Map();
    let totalSells = 0;
    // 形状
    let firstPx = null, peakPx = 0, peakMs = null, peakIdx = -1, lastPx = null;
    let minAfterPeak = Infinity, dd30Seen = false, dd50Seen = false;
    let firstMs = null, lastMs = null;
    let sumBuyBnb = 0, sumSellBnb = 0, volFirst60s = 0, nAll = 0, nFed = 0;
    const allW = new Set();
    let shAtPeak = null, shAtDd30 = null, shAtDd50 = null;
    const shareNow = () => (buyerSet.size > 0 ? P2((100 * exactCount) / buyerSet.size) : null);

    for (let i = 0; i < ticks.length; i++) {
        const t = ticks[i];
        nAll++;
        const msOk = Number.isFinite(t.ms);
        if (firstMs == null && msOk) firstMs = t.ms;
        if (msOk) lastMs = t.ms;
        if (t.w) allW.add(t.w);
        const bnb = t.bnb ?? 0;
        sumBuyBnb += t.buy ? bnb : 0;
        sumSellBnb += t.buy ? 0 : bnb;
        if (msOk && firstMs != null && t.ms - firstMs <= 60000) volFirst60s += bnb;
        // 可靠价（按全部 tick 的可靠价看形状；与 audit outcomes 同口径：价>0 且非 outlier）
        const reliable = t.p != null && t.p > 0 && !t.out;
        if (reliable) {
            if (firstPx == null) firstPx = t.p;
            lastPx = t.p;
            if (t.p > peakPx) {
                peakPx = t.p; peakMs = t.ms; peakIdx = i; minAfterPeak = Infinity; dd30Seen = false; dd50Seen = false;
            } else if (peakPx > 0) {
                if (t.p < minAfterPeak) minAfterPeak = t.p;
                const dd = (peakPx - t.p) / peakPx;
                if (!dd30Seen && dd >= 0.30) { dd30Seen = true; shAtDd30 = shareNow(); }
                if (!dd50Seen && dd >= 0.50) { dd50Seen = true; shAtDd50 = shareNow(); }
            }
        }
        // FA 喂食（非尘 tick）
        if ((t.bnb == null ? 0 : t.bnb) >= DUST) {
            nFed++;
            const w = t.w;
            const amt = t.tok != null ? t.tok : 0;
            if (amt > 0 && w) {
                const pb = wBuy.get(w) || 0, ps = wSell.get(w) || 0;
                const was = approxEq(pb, ps);
                let nb = pb, ns = ps;
                if (t.buy) { nb = pb + amt; buyerSet.add(w); } else { ns = ps + amt; }
                wBuy.set(w, nb); wSell.set(w, ns);
                const now = approxEq(nb, ns);
                if (was !== now) exactCount += now ? 1 : -1;
                // book
                const k = rtKey(amt);
                let bk = book.get(k);
                if (!bk) { bk = { buyMin: new Map(), sells: [] }; book.set(k, bk); }
                const bn = Number.isFinite(t.bn) ? t.bn : -1;
                const li = Number.isFinite(t.li) ? t.li : i;
                const ord = bn * 1e7 + li;
                if (t.buy) {
                    const prev = bk.buyMin.get(w);
                    if (prev === undefined || ord < prev) bk.buyMin.set(w, ord);
                } else {
                    bk.sells.push({ w, ord });
                    totalSells++;
                }
            }
        }
        // 峰值那一刻的键值（可靠价创峰之后、本轮 tick 的 FA 处理已完成时记录）
        if (i === peakIdx) shAtPeak = shareNow();
    }
    // recompute shAtPeak if peak updated after loop (peakIdx maybe not captured if equal? handle)
    // 若峰在 i 循环内记录，上面已处理。
    // sell share / cross
    let exactSell = 0, crossSell = 0;
    for (const bk of book.values()) {
        if (bk.buyMin.size === 0 || bk.sells.length === 0) continue;
        let min1 = Infinity, w1 = null, min2 = Infinity;
        for (const [w, ord] of bk.buyMin) {
            if (ord < min1) { min2 = min1; min1 = ord; w1 = w; }
            else if (ord < min2) min2 = ord;
        }
        for (const sl of bk.sells) {
            const ownOrd = bk.buyMin.get(sl.w);
            const own = ownOrd !== undefined && ownOrd < sl.ord;
            const otherOrd = w1 !== sl.w ? min1 : min2;
            const oth = otherOrd < sl.ord;
            if (own || oth) exactSell++;
            if (oth) crossSell++;
        }
    }
    const shareEnd = shareNow();
    const sellShareEnd = totalSells > 0 ? P2((100 * exactSell) / totalSells) : null;
    const maxGainPct = firstPx > 0 && peakPx > 0 ? P2((peakPx / firstPx - 1) * 100) : null;
    const ddFromPeakPct = peakPx > 0 && minAfterPeak !== Infinity ? P2((minAfterPeak / peakPx - 1) * 100) : null;
    const endVsPeakPct = peakPx > 0 && lastPx > 0 ? P2((lastPx / peakPx - 1) * 100) : null;
    const first60Share = sumBuyBnb + sumSellBnb > 0 ? P2((100 * volFirst60s) / (sumBuyBnb + sumSellBnb)) : null;
    return {
        nAll, nFed, nBuyers: buyerSet.size, exactWallets: exactCount, shareEnd,
        sellShareEnd, crossSell: crossSell,
        nWallets: allW.size,
        firstPx, peakPx, lastPx, peakMs, firstMs, lastMs,
        durSec: firstMs != null && lastMs != null ? Math.round((lastMs - firstMs) / 1000) : null,
        tPeakSec: firstMs != null && peakMs != null ? Math.round((peakMs - firstMs) / 1000) : null,
        maxGainPct, ddFromPeakPct, endVsPeakPct,
        sumBuyBnb: +sumBuyBnb.toFixed(6), sumSellBnb: +sumSellBnb.toFixed(6),
        first60Share,
        shAtPeak, shAtDd30, shAtDd50,
    };
}

(async () => {
    const out = fs.createWriteStream(OUT);
    const t0 = Date.now();
    for (const [w, dirName] of WINS) {
        const dir = path.join(CACHE_ROOT, dirName);
        if (!fs.existsSync(dir)) { console.log(`[skip] ${w} ${dir}`); continue; }
        const { byTok, rows } = await loadWindow(dir);
        let n = 0;
        for (const [addr, ticks] of byTok) {
            if (!ticks.length) continue;
            const st = analyzeToken(ticks);
            out.write(JSON.stringify({ w, a: addr, ...st }) + '\n');
            n++;
        }
        console.log(`[${w}] rows=${rows} tokens=${n} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    }
    out.end();
    await new Promise((res) => out.on('close', res));
    console.log(`DONE ${OUT} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
})().catch((e) => { console.error(e); process.exit(1); });
