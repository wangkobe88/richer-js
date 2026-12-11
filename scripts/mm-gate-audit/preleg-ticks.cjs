#!/usr/bin/env node
// 审计配套·取「买点之前的逐笔 tick」（只读、零 DB）：对 audit.cjs 产物里已成交的信号，从 tick 缓存里取该票从首笔到「fire tick」（含）
// 的全部非尘 tick，拉回本地做「上涨腿之前」的形状分析（T313 续二十一：持续上涨家族「大单」臂的腿前放行条件）。
//   as-of 口径同 block-features.cjs：只用 (block_number, log_index) <= fire tick 的行（定位见 asis.js）；尘 tick（< 0.001 B）不计。
//   用法：node scripts/mm-gate-audit/preleg-ticks.cjs <audit.jsonl.gz> <tick 缓存目录> <输出 jsonl.gz> [类型id,…|all]
//   每条输出：信号id / 票 / 时刻 / 类型 / 回合盈亏 / 事后走势 / 因子表节选 / asis / fire=[块号, log序, 1买0卖, 额度B, 价, 时刻ms] / 首笔时刻ms /
//            ticks = [[相对 fire tick 的毫秒（<=0）, 价÷fire价（6 位小数）, 是否离群价行, 额度B, 1买0卖, 钱包序号], …]（按链上真序；钱包序号=本票内从 1 起编号）
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const { locateFire, cutByTime, DUST, keyOf } = require('./asis.js');
const [AUDIT, CACHE_DIR, OUT, TYPES_RAW] = process.argv.slice(2);
if (!AUDIT || !CACHE_DIR || !OUT) { console.error('用法：node scripts/mm-gate-audit/preleg-ticks.cjs <audit.jsonl.gz> <tick 缓存目录> <输出 jsonl.gz> [类型id,…|all]'); process.exit(2); }
const TYPES = TYPES_RAW && TYPES_RAW !== 'all' ? new Set(TYPES_RAW.split(',')) : null;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir) {
    const byToken = new Map();
    let rows = 0;
    for (const plat of ['fourmeme', 'flap']) {
        for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
            const f = path.join(dir, name);
            if (!fs.existsSync(f)) continue;
            const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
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
    const keys = ['tokenAgeSec', 'sinceFirstTradeSec', 'sinceLaunchTrades', 'tradedBlkCount', 'riseLegSec', 'riseLegAmplPct', 'riseLegStartVsFirstPct', 'riseConcentrationPct', 'legMaxGapSec', 'currentVsLaunchPct', 'athVsLaunchPct', 'launchPrice', 'firstPriceBnb', 'max10sDropPct', 'maxBlockDropPct', 'recentBlockDropPct', 'drawdownFromHighest', 'bundledAvgTradeBnb300', 'bundledEffBuyers300', 'actTradersPerBnb', 'top1HolderSupplyPct', 'lifetimeTradeVolumeBnb', 'buyVolumeBnb', 'sellVolumeBnb', 'tradesPerSecSinceLaunch', 'anchorTickIsBuy', 'marketCap'];
    const o = {};
    for (const k of keys) if (t[k] !== undefined) o[k] = t[k];
    return o;
}

/** cut = fire tick（asis.js 定位；定位不到=时刻截的回落 tick）。全部统计只用链上序 <= cut 的行 */
function tickRows(arr, cut) {
    if (!cut) return null;
    const tMs = cut.ms;
    const cutKey = keyOf(cut);
    const wmap = new Map();
    const ticks = [];
    let dust = 0;
    for (const t of arr) {
        if (t.ms > tMs + 1500) break;
        if (keyOf(t) > cutKey) continue;
        const amt = t.bnb === null ? 0 : t.bnb;
        if (amt < DUST) { dust++; continue; }
        let wi = wmap.get(t.w);
        if (wi === undefined) { wi = wmap.size + 1; wmap.set(t.w, wi); }
        ticks.push([t.ms - tMs, cut.p > 0 && t.p > 0 ? +(t.p / cut.p).toFixed(6) : null, t.out ? 1 : 0, +amt.toFixed(6), t.buy ? 1 : 0, wi]);
    }
    return { ticks, dust, wallets: wmap.size };
}

(async () => {
    const t0 = Date.now();
    const { byToken, rows } = await loadTicks(CACHE_DIR);
    console.log(`tick 缓存装载：${rows} 行 / ${byToken.size} 个 token（${((Date.now() - t0) / 1000).toFixed(1)}s）`);
    const rl = readline.createInterface({ input: fs.createReadStream(AUDIT).pipe(zlib.createGunzip()) });
    const gz = zlib.createGzip(); gz.pipe(fs.createWriteStream(OUT));
    let n = 0, noCut = 0, totalTicks = 0;
    const asisCount = {};
    for await (const line of rl) {
        if (!line) continue;
        const x = JSON.parse(line);
        if (!x.exec || !Number.isFinite(x.pnl)) continue;
        if (TYPES && !TYPES.has(x.type)) continue;
        const arr = byToken.get(x.a);
        const loc = locateFire(arr, x.tf);
        const cut = loc.fire || cutByTime(arr, Date.parse(x.at));
        const tr = arr && arr.length && cut ? tickRows(arr, cut) : null;
        if (!tr) { noCut++; continue; }
        asisCount[loc.asis] = (asisCount[loc.asis] || 0) + 1;
        totalTicks += tr.ticks.length;
        gz.write(JSON.stringify({ id: x.id, a: x.a, sym: x.sym, at: x.at, type: x.type, pnl: x.pnl, oc: x.oc, tf: pickTf(x.tf), asis: loc.asis, fire: [cut.bn, cut.li, cut.buy ? 1 : 0, cut.bnb, cut.p, cut.ms], firstMs: arr[0].ms, wallets: tr.wallets, dust: tr.dust, ticks: tr.ticks }) + '\n');
        n++;
    }
    await new Promise((res) => gz.end(res));
    const asisLine = Object.entries(asisCount).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('｜');
    fs.writeFileSync(OUT + '.summary.json', JSON.stringify({ audit: AUDIT, cacheDir: CACHE_DIR, rows, n, noCut, totalTicks, asis: asisCount, at: new Date().toISOString() }, null, 1));
    console.log(`PRELEG_TICKS_OK ${OUT}｜${n} 条｜无截止 tick ${noCut}｜tick 合计 ${totalTicks}（均 ${(totalTicks / Math.max(1, n)).toFixed(1)} 笔/条）｜买点定位 ${asisLine}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
