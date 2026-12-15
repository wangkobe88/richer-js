#!/usr/bin/env node
// 假做市形态研究·取数（182 跑，只读零 DB 写）：
//   对 w48 三窗 audit 产物里普通做市币 / mm_early_confirm 的每条 BUY 信号，按 fire tick 前缀（asis 定位口径：
//   非尘 tick 第 sinceLaunchTrades 笔，含 fire tick）从 tick 缓存重算「假做市」候选特征，输出紧凑 jsonl.gz。
//   全部特征 as-of fire（只用 fire tick 之前的 tick；不看买点后的任何数据）。
// 用法：RJ_ROOT=/home/ubuntu/richer-js node scripts/mm-gate-audit/81-mm-fake-shape-extract.cjs <auditDir> <out.jsonl>
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, keyOf, fed } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));
const AUDIT_DIR = process.argv[2] || path.join(R, 'logs/mm-audit-20261215-w48');
const OUT = process.argv[3] || path.join(R, 'logs/mm-fake-shape-20261215-features.jsonl');
const WINS = (process.env.WINS || 'w1,w2,w3').split(',').filter(Boolean);
const WANT_TYPES = new Set(['market_maker_regular_pit', 'mm_early_confirm']);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const pct = (a, b) => (b > 0 ? +(a / b * 100).toFixed(2) : null);

function loadRoster(file, field = 'wallets') {
    try {
        const j = JSON.parse(fs.readFileSync(path.join(R, 'config/rosters', file), 'utf8'));
        const arr = Array.isArray(j) ? j : (j[field] || []);
        return new Set(arr.map((x) => (typeof x === 'string' ? x : x && x.address) || '').map((x) => x.toLowerCase()).filter(Boolean));
    } catch (e) {
        throw new Error(`名单读取失败 ${file}: ${e.message}`);
    }
}
const FAMOUS = loadRoster('famous-copy-wallets.json');
const NOTORIOUS = loadRoster('notorious-wallets.json');
const FAMOUS_BEHAVIOR = (() => {
    try {
        const j = JSON.parse(fs.readFileSync(path.join(R, 'config/rosters/famous-copy-wallets.json'), 'utf8'));
        const m = new Map();
        for (const [w, g] of Object.entries(j.behavior || {})) {
            if (typeof g === 'string') m.set(w.toLowerCase(), g);
        }
        return m;
    } catch { throw new Error('famous behavior 名单读取失败'); }
})();

async function loadTicks(cacheDir, wanted) {
    const byToken = new Map();
    let rows = 0;
    for (const plat of ['fourmeme', 'flap']) {
        for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
            const f = path.join(cacheDir, name);
            if (!fs.existsSync(f)) continue;
            const stream = gz ? fs.createReadStream(f).pipe(zlib.createGunzip()) : fs.createReadStream(f);
            const rl = readline.createInterface({ input: stream });
            for await (const line of rl) {
                if (!line) continue;
                let t;
                try { t = JSON.parse(line); } catch { continue; }
                const a = String(t.token_address || '').toLowerCase();
                if (!wanted.has(a)) continue;
                rows++;
                let arr = byToken.get(a);
                if (!arr) { arr = []; byToken.set(a, arr); }
                const w = String(t.sender_address || t.trader_address || '').toLowerCase() || null;
                arr.push({
                    ms: Date.parse(t.block_time),
                    bn: num(t.block_number), li: num(t.log_index),
                    bnb: num(t.bnb_amount) ?? 0,
                    tok: num(t.token_amount) ?? 0,
                    buy: String(t.trade_type || '').toLowerCase() === 'buy',
                    w,
                });
            }
        }
    }
    for (const arr of byToken.values()) {
        arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; });
        arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li);
    }
    return { byToken, rows };
}

/** T326 原数往返纯函数镜像（FA 口径：rtApproxEq 相对容差 1e-9、rtAmountKey 10 位有效数字、链上序 buyMin vs sell ord） */
function rtApproxEq(a, b) { return a > 0 && b > 0 && Math.abs(a - b) <= Math.max(a, b) * 1e-9; }
function computeExactRoundtrip(pre) {
    const walletBuyTok = new Map();
    const walletSellTok = new Map();
    const amtBook = new Map();
    let totalSells = 0;
    let arrivalSeq = 0;
    for (const t of pre) {
        if (!t.w || !(t.tok > 0)) continue;
        const ord = Number.isFinite(t.bn) ? t.bn * 1e7 + (Number.isFinite(t.li) ? t.li : 0) : (++arrivalSeq);
        const key = t.tok.toPrecision(10);
        let bk = amtBook.get(key);
        if (!bk) { bk = { buyMin: new Map(), sells: [] }; amtBook.set(key, bk); }
        if (t.buy) {
            walletBuyTok.set(t.w, (walletBuyTok.get(t.w) || 0) + t.tok);
            const prev = bk.buyMin.get(t.w);
            if (prev === undefined || ord < prev) bk.buyMin.set(t.w, ord);
        } else {
            walletSellTok.set(t.w, (walletSellTok.get(t.w) || 0) + t.tok);
            bk.sells.push({ w: t.w, ord });
            totalSells++;
        }
    }
    let same = 0, cross = 0, exact = 0;
    for (const bk of amtBook.values()) {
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
            if (own) same++;
            if (oth) cross++;
            if (own || oth) exact++;
        }
    }
    let walletExact = 0;
    for (const [w, b] of walletBuyTok) {
        const s = walletSellTok.get(w) || 0;
        if (rtApproxEq(b, s)) walletExact++;
    }
    return {
        exactRtSellSharePct: totalSells > 0 ? +(100 * exact / totalSells).toFixed(2) : null,
        sameExactSellCount: same,
        crossExactSellCount: cross,
        exactRtSellCount: exact,
        rtTotalSells: totalSells,
        rtExactWallets: walletExact,
        exactRtWalletSharePct: walletBuyTok.size > 0 ? +(100 * walletExact / walletBuyTok.size).toFixed(2) : null,
        rtBuyerWalletCount: walletBuyTok.size,
    };
}

/** 全部候选特征（只用 pre=fire tick 及之前的非尘 tick，链上序） */
function computeFeatures(pre) {
    const byBlock = new Map();
    const wBuy = new Map(); // w -> {bnb, tok, n, blocks:Set, firstIdx, lastIdx}
    const wSell = new Map(); // w -> {bnb, tok, n, blocks:Set, firstIdx}
    let buyBnb = 0, sellBnb = 0, buyTok = 0, sellTok = 0;
    let buyTicks = 0, sellTicks = 0;
    let sellBnbFromPriorBuyer = 0, sellTokFromPriorBuyer = 0;
    let sellBnbFromAnyBuyer = 0, sellTokFromAnyBuyer = 0;
    const priorBuyers = new Set();
    const famousAcc = { buyBnb: 0, sellBnb: 0, buyTok: 0, sellTok: 0, buyW: new Set(), sellW: new Set() };
    const notoriousAcc = { buyBnb: 0, sellBnb: 0, buyTok: 0, sellTok: 0, buyW: new Set(), sellW: new Set() };
    const famTokByW = new Map(); // w -> {b,s}
    const notTokByW = new Map();
    const grpAcc = new Map(); // group -> {buyW:Set, sellW:Set, buyBnb, sellBnb, buyTok, sellTok, tokByW:Map}
    const getGrp = (g) => { let x = grpAcc.get(g); if (!x) { x = { buyW: new Set(), sellW: new Set(), buyBnb: 0, sellBnb: 0, buyTok: 0, sellTok: 0, tokByW: new Map() }; grpAcc.set(g, x); } return x; };

    for (let i = 0; i < pre.length; i++) {
        const t = pre[i];
        let b = byBlock.get(t.bn);
        if (!b) { b = { bn: t.bn, buys: [], sells: [], buyBnb: 0, sellBnb: 0, firstIdx: i }; byBlock.set(t.bn, b); }
        if (t.buy) {
            buyTicks++; buyBnb += t.bnb; buyTok += t.tok;
            b.buys.push(t); b.buyBnb += t.bnb;
            if (t.w) {
                let x = wBuy.get(t.w);
                if (!x) { x = { bnb: 0, tok: 0, n: 0, blocks: new Set(), firstIdx: i, lastIdx: i }; wBuy.set(t.w, x); }
                x.bnb += t.bnb; x.tok += t.tok; x.n++; x.blocks.add(t.bn); x.lastIdx = i;
                priorBuyers.add(t.w);
                if (FAMOUS.has(t.w)) {
                    famousAcc.buyBnb += t.bnb; famousAcc.buyTok += t.tok; famousAcc.buyW.add(t.w);
                    let z = famTokByW.get(t.w); if (!z) { z = { b: 0, s: 0 }; famTokByW.set(t.w, z); } z.b += t.tok;
                }
                {
                    const g = FAMOUS_BEHAVIOR.get(t.w);
                    if (g) {
                        const x = getGrp(g);
                        x.buyW.add(t.w); x.buyBnb += t.bnb; x.buyTok += t.tok;
                        let z = x.tokByW.get(t.w); if (!z) { z = { b: 0, s: 0 }; x.tokByW.set(t.w, z); } z.b += t.tok;
                    }
                }
                if (NOTORIOUS.has(t.w)) {
                    notoriousAcc.buyBnb += t.bnb; notoriousAcc.buyTok += t.tok; notoriousAcc.buyW.add(t.w);
                    let z = notTokByW.get(t.w); if (!z) { z = { b: 0, s: 0 }; notTokByW.set(t.w, z); } z.b += t.tok;
                }
            }
        } else {
            sellTicks++; sellBnb += t.bnb; sellTok += t.tok;
            b.sells.push(t); b.sellBnb += t.bnb;
            if (t.w) {
                let x = wSell.get(t.w);
                if (!x) { x = { bnb: 0, tok: 0, n: 0, blocks: new Set(), firstIdx: i }; wSell.set(t.w, x); }
                x.bnb += t.bnb; x.tok += t.tok; x.n++; x.blocks.add(t.bn);
                if (priorBuyers.has(t.w)) {
                    sellBnbFromPriorBuyer += t.bnb; sellTokFromPriorBuyer += t.tok;
                }
                if (wBuy.has(t.w)) {
                    sellBnbFromAnyBuyer += t.bnb; sellTokFromAnyBuyer += t.tok;
                }
                if (FAMOUS.has(t.w)) {
                    famousAcc.sellBnb += t.bnb; famousAcc.sellTok += t.tok; famousAcc.sellW.add(t.w);
                    let z = famTokByW.get(t.w); if (!z) { z = { b: 0, s: 0 }; famTokByW.set(t.w, z); } z.s += t.tok;
                }
                {
                    const g = FAMOUS_BEHAVIOR.get(t.w);
                    if (g) {
                        const x = getGrp(g);
                        x.sellW.add(t.w); x.sellBnb += t.bnb; x.sellTok += t.tok;
                        let z = x.tokByW.get(t.w); if (!z) { z = { b: 0, s: 0 }; x.tokByW.set(t.w, z); } z.s += t.tok;
                    }
                }
                if (NOTORIOUS.has(t.w)) {
                    notoriousAcc.sellBnb += t.bnb; notoriousAcc.sellTok += t.tok; notoriousAcc.sellW.add(t.w);
                    let z = notTokByW.get(t.w); if (!z) { z = { b: 0, s: 0 }; notTokByW.set(t.w, z); } z.s += t.tok;
                }
            }
        }
    }

    const buyWallets = wBuy.size;
    const sellWallets = wSell.size;
    let bothWallets = 0;
    const tradedSet = new Set([...wBuy.keys(), ...wSell.keys()]);
    for (const w of wBuy.keys()) if (wSell.has(w)) bothWallets++;

    // 复买（同钱包在 ≥2 个块买过 / ≥2 笔买）
    let repeatBuyerWallets = 0, repeatBuyerBnb = 0, splitBuy3Wallets = 0, splitBuy3Bnb = 0;
    for (const [, x] of wBuy) {
        if (x.blocks.size >= 2) { repeatBuyerWallets++; repeatBuyerBnb += x.bnb; }
        if (x.n >= 3) { splitBuy3Wallets++; splitBuy3Bnb += x.bnb; }
    }

    // 买过又卖的钱包
    let buyersWithSell = 0, buyersSoldHalf = 0, buyersSoldAll = 0;
    for (const [w, x] of wBuy) {
        const s = wSell.get(w);
        if (s && s.tok > 0) buyersWithSell++;
        if (s && x.tok > 0 && s.tok >= 0.5 * x.tok) buyersSoldHalf++;
        if (s && x.tok > 0 && s.tok >= 0.9 * x.tok) buyersSoldAll++;
    }

    // 块级买/卖簇
    let maxBuyWalletBlock = null;
    let maxSellWalletBlock = null;
    let multiSellerBlocks = 0, multiSellerBnb = 0, multiSellerTicks = 0;
    let sameBlockBothWalletPairs = 0;
    for (const [bn, b] of byBlock) {
        const buyWs = new Set(b.buys.map((t) => t.w).filter(Boolean));
        const sellWs = new Set(b.sells.map((t) => t.w).filter(Boolean));
        if (b.buys.length) {
            const cand = { bn, wallets: buyWs.size, buyBnb: b.buyBnb, buyTicks: b.buys.length };
            if (!maxBuyWalletBlock || cand.wallets > maxBuyWalletBlock.wallets
                || (cand.wallets === maxBuyWalletBlock.wallets && cand.buyBnb > maxBuyWalletBlock.buyBnb)) maxBuyWalletBlock = cand;
        }
        if (b.sells.length) {
            const cand = { bn, wallets: sellWs.size, sellBnb: b.sellBnb, sellTicks: b.sells.length };
            if (!maxSellWalletBlock || cand.wallets > maxSellWalletBlock.wallets
                || (cand.wallets === maxSellWalletBlock.wallets && cand.sellBnb > maxSellWalletBlock.sellBnb)) maxSellWalletBlock = cand;
            if (sellWs.size >= 2) {
                multiSellerBlocks++;
                multiSellerBnb += b.sellBnb;
                multiSellerTicks += b.sells.length;
            }
        }
        for (const w of buyWs) if (sellWs.has(w)) sameBlockBothWalletPairs++;
    }

    function clusterStats(blockBn) {
        if (!blockBn) return null;
        const blk = byBlock.get(blockBn);
        if (!blk) return null;
        const ws = new Set(blk.buys.map((t) => t.w).filter(Boolean));
        let boughtTok = 0, soldTok = 0, boughtBnb = 0, soldBnb = 0;
        let soldW = 0, halfW = 0, allW = 0;
        for (const w of ws) {
            const b = wBuy.get(w), s = wSell.get(w);
            const bt = b ? b.tok : 0, st = s ? s.tok : 0;
            boughtTok += bt; soldTok += st;
            boughtBnb += b ? b.bnb : 0; soldBnb += s ? s.bnb : 0;
            if (st > 0) soldW++;
            if (bt > 0 && st >= 0.5 * bt) halfW++;
            if (bt > 0 && st >= 0.9 * bt) allW++;
        }
        return {
            block: blockBn, wallets: ws.size, buyBnb: +boughtBnb.toFixed(4), sellBnb: +soldBnb.toFixed(4),
            soldTokPct: pct(soldTok, boughtTok),
            soldWalletPct: pct(soldW, ws.size),
            soldHalfWalletPct: pct(halfW, ws.size),
            soldAllWalletPct: pct(allW, ws.size),
        };
    }
    const maxBuyCluster = clusterStats(maxBuyWalletBlock && maxBuyWalletBlock.bn);
    // 首块（最小块号）买簇
    const firstBlkBn = byBlock.size ? Math.min(...byBlock.keys()) : null;
    const firstBuyCluster = clusterStats(firstBlkBn);

    const rt = computeExactRoundtrip(pre);
    const bundle4Set = new Set();
    for (const [, b] of byBlock) {
        const ws = new Set(b.buys.map((t) => t.w).filter(Boolean));
        if (ws.size >= 4) for (const w of ws) bundle4Set.add(w);
    }
    const famousGroups = {};
    for (const g of ['scalper', 'swing', 'holder', 'partial', 'unknown']) {
        const x = grpAcc.get(g);
        if (!x) { famousGroups[g] = { buyWallets: 0, buyBnb: 0, sellBnb: 0, soldRatio: null, exitWallets: 0 }; continue; }
        let exitW = 0;
        for (const z of x.tokByW.values()) if (z.b > 0 && z.s >= 0.5 * z.b) exitW++;
        famousGroups[g] = {
            buyWallets: x.buyW.size, buyBnb: +x.buyBnb.toFixed(4), sellBnb: +x.sellBnb.toFixed(4),
            soldRatio: x.buyBnb > 0 ? +(x.sellBnb / x.buyBnb).toFixed(3) : null, exitWallets: exitW,
        };
    }
    const famousSpwBuyWallets = famousGroups.scalper.buyWallets + famousGroups.swing.buyWallets + famousGroups.partial.buyWallets;
    const famousAnyGroupBuyWallets = famousSpwBuyWallets + famousGroups.holder.buyWallets + famousGroups.unknown.buyWallets;

    const famousBuyBnb = famousAcc.buyBnb, famousSellBnb = famousAcc.sellBnb;
    const famousBuySharePct = pct(famousBuyBnb, buyBnb);
    const famousSellSharePct = pct(famousSellBnb, sellBnb);
    const famousSoldRatio = famousBuyBnb > 0 ? +(famousSellBnb / famousBuyBnb).toFixed(3) : null;
    const famHarvestHit = !!(famousBuyBnb > 0 && famousSellBnb > 0
        && (famousSellBnb / famousBuyBnb) >= 0.7
        && (famousBuyBnb / buyBnb * 100) >= 10
        && (famousSellBnb / sellBnb * 100) >= 20);
    let famousExitWallets = 0;
    for (const [, z] of famTokByW) if (z.b > 0 && z.s >= 0.5 * z.b) famousExitWallets++;
    const notBuyBnb = notoriousAcc.buyBnb, notSellBnb = notoriousAcc.sellBnb;
    let notExitWallets = 0;
    for (const [, z] of notTokByW) if (z.b > 0 && z.s >= 0.5 * z.b) notExitWallets++;

    return {
        n: pre.length, buyTicks, sellTicks,
        buyBnb: +buyBnb.toFixed(4), sellBnb: +sellBnb.toFixed(4),
        buyTok: +buyTok.toFixed(2), sellTok: +sellTok.toFixed(2),
        buyWallets, sellWallets, bothWallets, tradedWallets: tradedSet.size,
        bothWalletSharePct: pct(bothWallets, tradedSet.size),
        buyBnbShareFromPriorBuyerPct: pct(sellBnbFromPriorBuyer, sellBnb),
        sellBnbFromAnyBuyerPct: pct(sellBnbFromAnyBuyer, sellBnb),
        sellTokFromAnyBuyerPct: pct(sellTokFromAnyBuyer, sellTok),
        // 复买
        repeatBuyerWallets,
        repeatBuyerWalletSharePct: pct(repeatBuyerWallets, buyWallets),
        repeatBuyerBnbSharePct: pct(repeatBuyerBnb, buyBnb),
        splitBuy3Wallets,
        splitBuy3SharePct: pct(splitBuy3Bnb, buyBnb),
        // 买过又卖
        buyersWithSellPct: pct(buyersWithSell, buyWallets),
        buyersSoldHalfPct: pct(buyersSoldHalf, buyWallets),
        buyersSoldAllPct: pct(buyersSoldAll, buyWallets),
        // 块簇
        blockCount: byBlock.size,
        maxBuyWalletBlockWallets: maxBuyWalletBlock ? maxBuyWalletBlock.wallets : null,
        maxBuyWalletBlockBn: maxBuyWalletBlock ? maxBuyWalletBlock.bn : null,
        maxBuyWalletBlockBnbSharePct: maxBuyWalletBlock ? pct(maxBuyWalletBlock.buyBnb, buyBnb) : null,
        maxSellWalletBlockWallets: maxSellWalletBlock ? maxSellWalletBlock.wallets : null,
        maxSellWalletBlockBnbSharePct: maxSellWalletBlock ? pct(maxSellWalletBlock.sellBnb, sellBnb) : null,
        multiSellerBlocks,
        multiSellerBnbSharePct: pct(multiSellerBnb, sellBnb),
        multiSellerTickSharePct: pct(multiSellerTicks, sellTicks),
        sameBlockBothWalletPairs,
        // 簇派发
        maxBuyCluster,
        firstBuyCluster,
        // T326
        ...rt,
        // famous / notorious
        famousBuyBnb: +famousBuyBnb.toFixed(4),
        famousSellBnb: +famousSellBnb.toFixed(4),
        famousBuySharePct,
        famousSellSharePct,
        famousSoldRatio,
        famHarvestHit,
        famousBuyWallets: famousAcc.buyW.size,
        famousExitWallets,
        famousGroups,
        famousSpwBuyWallets,
        famousHolderBuyWallets: famousGroups.holder.buyWallets,
        famousUnknownBuyWallets: famousGroups.unknown.buyWallets,
        famousAnyGroupBuyWallets,
        bundle4WalletBuyerSharePct: pct(bundle4Set.size, buyWallets),
        bundle4WalletBuyerCount: bundle4Set.size,
        notoriousBuyBnb: +notBuyBnb.toFixed(4),
        notoriousSellBnb: +notSellBnb.toFixed(4),
        notoriousSoldRatio: notBuyBnb > 0 ? +(notSellBnb / notBuyBnb).toFixed(3) : null,
        notoriousBuyWallets: notoriousAcc.buyW.size,
        notoriousExitWallets: notExitWallets,
    };
}

(async () => {
    const outRows = [];
    for (const w of WINS) {
        const af = path.join(AUDIT_DIR, `audit-${w}.jsonl.gz`);
        const audit = zlib.gunzipSync(fs.readFileSync(af)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
        const sumF = path.join(AUDIT_DIR, `audit-${w}.jsonl.gz.summary.json`);
        const summary = JSON.parse(fs.readFileSync(sumF, 'utf8'));
        const cacheDir = path.isAbsolute(summary.cacheDir) ? summary.cacheDir : path.join(R, summary.cacheDir);
        const rows = audit.filter((r) => WANT_TYPES.has(r.type) && r.asis === 'verified' && r.ft);
        const wanted = new Set(rows.map((r) => String(r.a).toLowerCase()));
        const { byToken, rows: tickRows } = await loadTicks(cacheDir, wanted);
        console.log(`[${w}] audit ${audit.length}｜做市类型 verified ${rows.length}｜token ${wanted.size}｜tick 行 ${tickRows}｜cache ${path.basename(cacheDir)}`);

        let ok = 0, skip = 0, ftBad = 0, nBad = 0, maxWBad = 0;
        for (const r of rows) {
            const tf = r.tf || {};
            const arr = byToken.get(String(r.a).toLowerCase());
            if (!arr) { skip++; continue; }
            const n = tf.sinceLaunchTrades;
            if (typeof n !== 'number' || !(n >= 1) || n !== Math.floor(n)) { skip++; continue; }
            const f = fed(arr);
            if (f.length < n) { skip++; continue; }
            const fire = f[n - 1];
            if (fire.bn !== r.ft[0] || fire.li !== r.ft[1]) { ftBad++; continue; }
            const pre = f.slice(0, n);
            const calc = computeFeatures(pre);
            if (calc.n !== n) nBad++;
            if (typeof tf.maxBlockBuyWallets === 'number' && calc.maxBuyWalletBlockWallets !== tf.maxBlockBuyWallets) maxWBad++;
            ok++;
            outRows.push({
                w, id: r.id, a: r.a, sym: r.sym || null, type: r.type, exec: r.exec === true,
                pnl: Number.isFinite(r.pnl) ? r.pnl : null, cost: r.cost ?? null, roi: r.roi ?? null,
                oc: r.oc || null, asis: r.asis, ft: r.ft,
                calc,
            });
        }
        console.log(`[${w}] 输出 ${ok}｜skip ${skip}｜ft 坐标不符 ${ftBad}｜n 不符 ${nBad}｜maxBlockBuyWallets 对账不符 ${maxWBad}`);
    }
    fs.writeFileSync(OUT, outRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    console.log(`FEATURES_OK ${OUT}｜rows ${outRows.length}｜bytes ${fs.statSync(OUT).size}`);
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
