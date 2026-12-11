// 逐笔原料公共库——读 preleg-ticks.cjs 的产物 preleg-<窗>.jsonl.gz，给每条已成交信号算「上涨腿之前」的形状（T313 续二十一）
//   原料每条 = audit 信号 + 该票首笔到 fire tick（含）的非尘 tick：ticks=[[相对 fire tick 的毫秒（<=0）, 价÷fire价, 是否离群价行, 额度B, 1买0卖, 钱包序号], …]
//   ★只保留买点定位过的行（asis=verified：截止 tick=fire tick，asis.js）；定位不到的一律剔除并在装载行里报数。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const AUDIT_DIR = process.env.MM_AUDIT_DIR || path.resolve(__dirname, '..', '..', 'logs/mm-audit-20261211-c92');
const WIN = ['coll', 'w1', 'w2'];
const WINNAME = { coll: '金狗 68', w1: '窗口一', w2: '窗口二' };
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(AUDIT_DIR, `preleg-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const RAW = Object.fromEntries(WIN.map((w) => [w, fs.existsSync(path.join(AUDIT_DIR, `preleg-${w}.jsonl.gz`)) ? load(w) : []]));
const DATA = Object.fromEntries(WIN.map((w) => [w, RAW[w].filter((r) => r.asis === 'verified')]));
for (const w of WIN) {
    const bad = RAW[w].filter((r) => r.asis !== 'verified');
    console.log(`[逐笔原料 ${WINNAME[w]}] 目录 ${path.basename(AUDIT_DIR)}｜${DATA[w].length} 条 as-of${bad.length ? `｜⚠剔除 ${bad.length} 条（买点没定位到 fire tick：${[...new Set(bad.map((r) => r.asis))].join(' / ')}）` : ''}`);
}

/**
 * 「上涨腿之前」的形状（as-of 买点=fire tick）。
 * 腿起点 = FA 当前上涨腿的起点 tick：riseLegSec=(now−腿起点时刻)/1000 → 起点时刻 ≈ fire tick − riseLegSec 秒；取该时刻 ±1.2 秒内可靠价最低的一笔
 *（腿从发行就开始时就是首笔）。起点之前 = 「腿前」；起点到 fire tick = 「腿内」。
 * 价格族只看可靠价行（离群价行剔）；量看全部非尘 tick。
 * @returns null=没有上涨腿（riseLegSec 缺席或 ≤0）
 */
function preleg(r) {
    const T = r.ticks || [];
    const n = T.length;
    const legSec = r.tf && typeof r.tf.riseLegSec === 'number' && Number.isFinite(r.tf.riseLegSec) ? r.tf.riseLegSec : null;
    if (!n || !(legSec > 0)) return null;
    const T0 = -legSec * 1000;
    let li = -1, low = Infinity;
    for (let i = 0; i < n; i++) {
        const t = T[i];
        if (t[0] < T0 - 1200) continue;
        if (t[0] > T0 + 1200) break;
        if (t[2] || !(t[1] > 0)) continue;
        if (t[1] < low) { low = t[1]; li = i; }
    }
    if (li < 0) { for (let i = 0; i < n; i++) if (T[i][0] >= T0 - 1200) { li = i; break; } if (li < 0) li = 0; low = T[li][1]; }
    const relOf = (arr) => arr.filter((t) => !t[2] && t[1] > 0);
    const maxDD = (rel) => { let hi = -Infinity, dd = 0; for (const t of rel) { if (t[1] > hi) hi = t[1]; else dd = Math.max(dd, (hi - t[1]) / hi * 100); } return rel.length ? dd : null; };
    // 最急 10 秒跌幅：任意 10 秒窗内（窗内最高价 → 窗内之后的价格）的最大跌幅 %
    const maxDrop10 = (rel) => {
        let d = 0;
        for (let j = 0; j < rel.length; j++) {
            let hi = rel[j][1];
            for (let i = j - 1; i >= 0 && rel[j][0] - rel[i][0] <= 10000; i--) if (rel[i][1] > hi) hi = rel[i][1];
            if (hi > rel[j][1]) d = Math.max(d, (hi - rel[j][1]) / hi * 100);
        }
        return rel.length ? d : null;
    };
    const pre = T.slice(0, li);
    const rel = relOf(pre);
    const leg = T.slice(li);
    const lrel = relOf(leg);
    let preVol = 0, preBuy = 0, preSell = 0, preMax = 0, preBig = 0;
    const pw = new Set();
    for (const t of pre) { preVol += t[3]; if (t[4]) { preBuy += t[3]; if (t[3] >= 0.09) preBig++; } else preSell += t[3]; if (t[3] > preMax) preMax = t[3]; pw.add(t[5]); }
    let legVol = 0, legBuy = 0, legMaxGap = 0;
    const lw = new Set();
    for (const t of leg) { legVol += t[3]; if (t[4]) legBuy += t[3]; lw.add(t[5]); }
    for (let i = 1; i < leg.length; i++) legMaxGap = Math.max(legMaxGap, leg[i][0] - leg[i - 1][0]);
    const first = relOf(T.slice(0, 1))[0];
    const preHigh = rel.length ? Math.max(...rel.map((t) => t[1])) : null;
    return {
        legIdx: li, legStartDt: T[li][0], legStartLow: low,
        legStartVsFirst: first && first[1] > 0 ? (low / first[1] - 1) * 100 : null, // 腿起点价较首笔价 %
        // ── 腿前 ──
        preN: pre.length, preRelN: rel.length, preSec: (T[li][0] - T[0][0]) / 1000, preWallets: pw.size,
        preVol, preBuy, preSell, preMax, preBig,
        preDD: maxDD(rel), // 腿前最大回撤（峰 → 之后最低，任意时长）%
        preD10: maxDrop10(rel), // 腿前最急 10 秒跌幅 %
        preHigh, preLow: rel.length ? Math.min(...rel.map((t) => t[1])) : null,
        intoLeg: preHigh > 0 ? (preHigh - low) / preHigh * 100 : null, // 腿前最高 → 腿起点最低 的回撤 %
        // ── 腿内 ──
        legN: leg.length, legSec: leg.length > 1 ? (leg[leg.length - 1][0] - leg[0][0]) / 1000 : 0, legVol, legBuy, legWallets: lw.size,
        legAmp: low > 0 && lrel.length ? (lrel[lrel.length - 1][1] / low - 1) * 100 : null, legPullback: maxDD(lrel), legMaxGapSec: legMaxGap / 1000,
    };
}
module.exports = { AUDIT_DIR, WIN, WINNAME, DATA, preleg };
