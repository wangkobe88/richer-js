#!/usr/bin/env node
// 审计配套·按区块取「买点之前每个区块」的原料（只读、零 DB）：对 audit.cjs 产物里已成交的信号，从 tick 缓存里取该票
// 从首笔到「fire tick」（含）的全部区块，逐块汇总价格 / 买入额 / 卖出额 / 大额买入（>= 阈值），拉回本地做
// 「区块维度的拉盘速度」分析。as-of 口径：只用 (block_number, log_index) <= fire tick 的行；尘 tick（< 0.001 B，回测尘门同线）不计。
//   ⚠fire tick 的定位见 asis.js（因子表 sinceLaunchTrades 第 N 笔非尘 tick + 方向自检），**不是**「时刻 ≤ 信号时刻的最后一笔」——
//     首版按时刻截，同秒后面的块（买点之后）被算进「买点所在块」：2026-12-11 事故，静态「买点最新一笔是卖出」因此多算了近一倍回合。
//   定位不到（asis≠verified）的信号回落时刻截并如实标 asis；结束行带各口径条数。
//   用法：node scripts/mm-gate-audit/block-features.cjs <audit.jsonl.gz> <tick 缓存目录> <输出 jsonl.gz> [大额买入线=0.09] [类型id,…|all]
//   每条输出：信号id / 票 / 时刻 / 类型 / 回合盈亏 / 事后走势 / 因子表节选 / asis / fire=[块号, log序, 1买0卖, 额度B, 价] /
//            全部区块 / 截止前最后 12 笔非尘 tick（tail=过滤口径保留的；tailAll=全部非尘）
//            / b2w（FA 键 bundle2WalletBnbSharePct 的「同块 ≥2 钱包」复算：raw=现行口径，big=只数买入额 >= 大额线的钱包——
//              2026-12-10 用户「在这个块里将小额过滤掉后只有一个钱包，那么这个块可能可以不算同块大于等于 2 钱包了」）
//   区块 = [块号, 首笔时刻ms, 块内首价, 块内末价, 买入额, 卖出额, 买入笔数, 卖出笔数, 大额买入额, 大额买入笔数, 最大单笔买入, 过滤后末价, 保留笔数]
//     过滤后末价 = 把「买入额 < 大额线的买单」剔掉以后（卖出全留），块内最后一笔的价格；保留笔数 = 这样过滤后块内还剩几笔
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const { locateFire, cutByTime } = require('./asis.js');
const [AUDIT, CACHE_DIR, OUT, BIG_RAW, TYPES_RAW] = process.argv.slice(2);
if (!AUDIT || !CACHE_DIR || !OUT) { console.error('用法：node scripts/mm-gate-audit/block-features.cjs <audit.jsonl.gz> <tick 缓存目录> <输出 jsonl.gz> [大额买入线=0.09] [类型id,…|all]'); process.exit(2); }
const BIG = Number(BIG_RAW || 0.09);
const DUST = 0.001;
const FA_BLOCK_DUST = 0.01; // FA 的 earlyUniformDustBnb 缺省：同块钱包统计只看买入额 >= 0.01 的买单（block-features.cjs:20 附近）
const TYPES = TYPES_RAW && TYPES_RAW !== 'all' ? new Set(TYPES_RAW.split(',')) : null;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
    const byToken = new Map();
    let rows = 0;
    for (const plat of ['fourmeme', 'flap']) {
        for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
            const f = path.join(dir, name);
            if (!fs.existsSync(f)) continue;
            const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) }); // ⚠`new (X())()` 是先调用再 new（PassThrough 类不能不带 new 调用）——有 .delta.jsonl 侧车的窗口必抛
            for await (const line of rl) {
                if (!line) continue;
                const t = JSON.parse(line);
                rows++;
                const a = String(t.token_address).toLowerCase();
                let arr = byToken.get(a);
                if (!arr) { arr = []; byToken.set(a, arr); }
                arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bnb: num(t.bnb_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy', bn: num(t.block_number), li: num(t.log_index), w: String(t.sender_address || t.trader_address || '').toLowerCase() });
            }
        }
    }
    for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
    return { byToken, rows };
}

/** 信号记录里分析要用的几个 fire 因子（记录没带因子表时为空对象） */
function pickTf(tf) {
    const t = tf && typeof tf === 'object' ? tf : {};
    return { tokenAgeSec: t.tokenAgeSec, marketCap: t.marketCap, currentVsLaunchPct: t.currentVsLaunchPct, tradedBlkCount: t.tradedBlkCount, bundle2WalletBnbSharePct: t.bundle2WalletBnbSharePct, riseConcentrationPct: t.riseConcentrationPct, actNewTraders: t.actNewTraders, actTotalBnb: t.actTotalBnb, anchorTickIsBuy: t.anchorTickIsBuy, sinceLaunchTrades: t.sinceLaunchTrades };
}

/** cut = fire tick（asis.js 定位；定位不到=时刻截的回落 tick）。全部统计只用链上序 <= cut 的行 */
function blockRows(arr, cut) {
    if (!cut) return null;
    const tMs = cut.ms;
    const key = (t) => (t.bn === null ? -1 : t.bn) * 1e9 + (t.li === null ? 0 : t.li);
    const cutKey = key(cut);
    const blocks = new Map();
    const tail = [], tailAll = [];
    let cur = { bn: null, bnb: 0, bigBnb: 0, w: new Set(), wb: new Set() }, rawNum = 0, bigNum = 0, rawDen = 0, bigDen = 0, nClosed = 0, n2Raw = 0, n2Big = 0;
    let dust = 0, used = 0, entryP = null;
    for (const t of arr) {
        if (t.ms > tMs + 1500) break;
        if (key(t) > cutKey) continue;
        const amt = t.bnb === null ? 0 : t.bnb;
        if (amt < DUST) { dust++; continue; }
        if (t.p > 0 && !t.out) entryP = t.p; // 入场价 = 截止 tick（含）之前最后一笔非尘可靠价（fire tick 本身是离群价行时取它之前最近一笔）
        let b = blocks.get(t.bn);
        if (!b) { b = { bn: t.bn, ms: t.ms, pFirst: null, pLast: null, buy: 0, sell: 0, nBuy: 0, nSell: 0, bigBuy: 0, nBig: 0, maxBuy: 0, pKept: null, nKept: 0, w: new Set(), wb: new Set() }; blocks.set(t.bn, b); }
        used++;
        if (t.p > 0 && !t.out) { if (b.pFirst === null) b.pFirst = t.p; b.pLast = t.p; }
        if (t.p > 0 && !t.out) tailAll.push([t.ms - cut.ms, t.buy ? 1 : 0, +amt.toFixed(6), t.p, t.bn, t.li]);
        const kept = !t.buy || amt >= BIG; // 过滤口径保留：卖出全留、买单只留 >= 大额线的
        if (kept) { b.nKept++; if (t.p > 0 && !t.out) b.pKept = t.p; }
        if (t.buy) {
            b.buy += amt; b.nBuy++; if (amt >= BIG) { b.bigBuy += amt; b.nBig++; } if (amt > b.maxBuy) b.maxBuy = amt;
            // ── FA `_applyWalletAggregation` 的同块钱包块表（bundle2WalletBnbSharePct 原料）逐字复算：
            //    只看买入额 >= FA_BLOCK_DUST 的买单；新买入块号到达即闭合上一块（钱包数 >=2 → 计入分子；
            //    分母=全部已闭合买入块）；最后一块在买点是「开着的」不计。big=只数买入额 >= BIG 的钱包。
            if (t.w && amt >= FA_BLOCK_DUST) {
                if (cur.bn !== null && cur.bn !== t.bn) {
                    if (cur.w.size >= 2) rawNum += cur.bnb;
                    if (cur.wb.size >= 2) bigNum += cur.bnb;
                    rawDen += cur.bnb; bigDen += cur.bigBnb; nClosed++; if (cur.w.size >= 2) n2Raw++; if (cur.wb.size >= 2) n2Big++;
                    cur = { bn: null, bnb: 0, bigBnb: 0, w: new Set(), wb: new Set() };
                }
                cur.bn = t.bn; cur.bnb += amt; cur.w.add(t.w); if (amt >= BIG) { cur.wb.add(t.w); cur.bigBnb += amt; }
                b.w.add(t.w); if (amt >= BIG) b.wb.add(t.w);
            }
        } else { b.sell += amt; b.nSell++; }
        if (kept && t.p > 0 && !t.out) tail.push([t.ms - cut.ms, t.buy ? 1 : 0, +amt.toFixed(6), t.p, t.bn, t.li]);
    }
    const list = [...blocks.values()].filter((b) => b.bn >= 0).sort((x, y) => x.bn - y.bn);
    return { entry: entryP, cutBn: cut.bn, cutMs: cut.ms, dust, used, blocks: list.map((b) => [b.bn, b.ms, b.pFirst, b.pLast, +b.buy.toFixed(6), +b.sell.toFixed(6), b.nBuy, b.nSell, +b.bigBuy.toFixed(6), b.nBig, +b.maxBuy.toFixed(6), b.pKept, b.nKept, b.w.size, b.wb.size]),
        // raw=现行键口径（分母=全部已闭合买入块的买入额）；bigV1=分子只数 >=BIG 的钱包、分母不变；bigV2=分子分母都只算 >=BIG 的买入额（都只算已闭合块）
        b2w: { raw: rawDen > 0 ? +(100 * rawNum / rawDen).toFixed(2) : null, bigV1: rawDen > 0 ? +(100 * bigNum / rawDen).toFixed(2) : null, bigV2: bigDen > 0 ? +(100 * bigNum / bigDen).toFixed(2) : null, closedBlocks: nClosed, n2Raw, n2Big, openBlock: cur.bn, openWallets: cur.w.size, openBigWallets: cur.wb.size },
        tail: tail.slice(-12), tailAll: tailAll.slice(-12) };
}

(async () => {
    const t0 = Date.now();
    const { byToken, rows } = await loadTicks(CACHE_DIR);
    console.log(`tick 缓存装载：${rows} 行 / ${byToken.size} 个 token（${((Date.now() - t0) / 1000).toFixed(1)}s）`);
    const rl = readline.createInterface({ input: fs.createReadStream(AUDIT).pipe(zlib.createGunzip()) });
    const gz = zlib.createGzip(); gz.pipe(fs.createWriteStream(OUT));
    let n = 0, noCut = 0, mismatch = 0, totalBlocks = 0;
    const asisCount = {};
    for await (const line of rl) {
        if (!line) continue;
        const x = JSON.parse(line);
        if (!x.exec || !Number.isFinite(x.pnl)) continue;
        if (TYPES && !TYPES.has(x.type)) continue;
        const arr = byToken.get(x.a);
        // 买点定位：fire tick（asis.js）；定位不到回落时刻截（留痕 asis）
        const loc = locateFire(arr, x.tf);
        const cut = loc.fire || cutByTime(arr, Date.parse(x.at));
        const br = arr && arr.length ? blockRows(arr, cut) : null;
        if (!br) { noCut++; continue; }
        asisCount[loc.asis] = (asisCount[loc.asis] || 0) + 1;
        if (x.oc && x.oc.entry && br.entry && Math.abs(br.entry / x.oc.entry - 1) > 1e-6) mismatch++;
        totalBlocks += br.blocks.length;
        gz.write(JSON.stringify({ id: x.id, a: x.a, sym: x.sym, at: x.at, type: x.type, pnl: x.pnl, oc: x.oc, tf: pickTf(x.tf), asis: loc.asis, fire: [cut.bn, cut.li, cut.buy ? 1 : 0, cut.bnb, cut.p], ...br }) + '\n');
        n++;
    }
    await new Promise((res) => gz.end(res));
    const asisLine = Object.entries(asisCount).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('｜');
    fs.writeFileSync(OUT + '.summary.json', JSON.stringify({ audit: AUDIT, cacheDir: CACHE_DIR, rows, n, noCut, mismatch, totalBlocks, big: BIG, asis: asisCount, at: new Date().toISOString() }, null, 1));
    console.log(`BLOCK_FEATURES_OK ${OUT}｜${n} 条｜无截止 tick ${noCut}｜入场价与审计不一致 ${mismatch}｜区块合计 ${totalBlocks}（均 ${(totalBlocks / Math.max(1, n)).toFixed(1)} 块/条）｜大额买入线 ${BIG} B｜买点定位 ${asisLine}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
