// 区块原料公共库——读 block-features.cjs 的产物 blocks-<窗>.jsonl.gz，给每条已成交信号算「区块维度的拉盘速度」
//   原料每块 = [块号, 首笔时刻ms, 块内首价, 块内末价, 买入额, 卖出额, 买入笔数, 卖出笔数, 大额买入额, 大额买入笔数, 最大单笔买入]
//   ★只保留买点定位过的行（asis=verified / verified_blkdiff：截止 tick=fire tick，asis.js）；定位不到的（回落时刻截）与首版产物（无 asis 字段=时刻截口径）
//     一律剔除并在装载行里报数——按时刻截会把买点之后同秒的块算进「买点所在块」（2026-12-11 事故）。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const AUDIT_DIR = process.env.MM_AUDIT_DIR || path.resolve(__dirname, '..', '..', 'logs/mm-audit-20261210');
const WIN = ['coll', 'w1', 'w2'];
const WINNAME = { coll: '金狗 68', w1: '窗口一', w2: '窗口二' };
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(AUDIT_DIR, `blocks-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const RAW = Object.fromEntries(WIN.map((w) => [w, load(w)]));
const ASIS_OK = new Set(['verified', 'verified_blkdiff']);
const DATA = Object.fromEntries(WIN.map((w) => [w, RAW[w].filter((r) => ASIS_OK.has(r.asis))]));
for (const w of WIN) {
    const dropped = RAW[w].length - DATA[w].length;
    console.log(`[区块原料 ${WINNAME[w]}] 目录 ${path.basename(AUDIT_DIR)}｜${DATA[w].length} 条 as-of${dropped ? `｜⚠剔除 ${dropped} 条（买点没定位到、回落时刻截，或首版产物无标记）` : ''}`);
}
const T = {
    market_maker_regular_pit: '普通做市币', steady_trend_climb: '持续上涨', smart_money_trend_climb: '聪明钱持续上涨', suspected_weak_zhuang: '疑似弱庄',
    unfired_low_activity: '未火低活', high_activity_pullback_low: '高活跃度回调', strongbacker_solo_dance: '独舞', famous_holder_cold_pit: 'Famous 冷寂坑',
    stall_recovery_reentry: '断流回补', downtrend_recovery_reentry: '下跌回补',
};
const ts = (t) => T[t] || t || '（无类型）';
const f4 = (x) => (x >= 0 ? '+' : '') + (Number.isFinite(x) ? x.toFixed(4) : 'NaN');
const f1 = (x) => (x >= 0 ? '+' : '') + (Number.isFinite(x) ? x.toFixed(1) : 'NaN');
const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : NaN; };
/** 结局档：dead=买后 10 分钟最大涨幅 <20%；big=≥100% */
const shape = (r) => (r.oc.max600 < 20 ? 'dead' : r.oc.max600 < 100 ? 'mid' : 'big');

/** 结局档的中文名 */
const SHAPE_NAME = { dead: '死单', mid: '小涨', big: '大涨' };

/**
 * 区块维度的拉盘速度（as-of 买点）。big=「大额买入」线（BNB）。原料块 = [块号, ms, 首价, 末价, 买入额, 卖出额, 买入笔数, 卖出笔数, 大额买入额, 大额买入笔数, 最大单笔买入, 过滤后末价, 保留笔数]
 *  全部口径（非尘 tick）：相邻「有成交的块」末价涨跌；近 N 个有成交的块 / 回看 M 个区块号的累计涨幅；末块的买入额与笔数
 *  过滤口径（买入额 < big 的买单剔掉、卖出全留）：pKept 序列上的累计涨幅；自最近一个大额买入块以来价格被小额买单抬了多少
 */
function blockPull(r, big = 0.09) {
    const B = r.blocks;
    if (!B || B.length === 0) return null;
    const n = B.length;
    const last = B[n - 1];
    const pl = (b) => (b && b[3] > 0 ? b[3] : null);
    const pk = (b) => (b && b[11] > 0 ? b[11] : null);
    const pct = (a, b) => (a > 0 && b > 0 ? (b / a - 1) * 100 : null);
    const out = { nBlocks: n, ageBlk: n >= 2 ? last[0] - B[0][0] + 1 : 1, entry: r.entry };
    // ── 全部口径 ──
    const per = [];
    for (let i = 1; i < n; i++) per.push(Number.isFinite(pct(pl(B[i - 1]), pl(B[i]))) ? pct(pl(B[i - 1]), pl(B[i])) : null);
    for (const N of [1, 2, 3, 4, 8, 16]) {
        if (n > N) {
            out[`all_rise${N}`] = pct(pl(B[n - 1 - N]), pl(last));
            const w = per.slice(-N).filter((x) => Number.isFinite(x));
            out[`all_mean${N}`] = w.length ? w.reduce((a, b) => a + b, 0) / w.length : null;
            out[`all_max${N}`] = w.length ? Math.max(...w) : null;
            let buy = 0, bigBuy = 0, nb = 0;
            for (let i = n - N; i < n; i++) { buy += B[i][4]; bigBuy += B[i][8]; nb += B[i][9]; }
            out[`all_buy${N}`] = buy; out[`big_buy${N}`] = bigBuy; out[`big_n${N}`] = nb; out[`small_share${N}`] = buy > 0 ? (buy - bigBuy) / buy * 100 : null;
        }
    }
    out.last_buy = last[4]; out.last_nBuy = last[6]; out.last_bigBuy = last[8]; out.last_nBig = last[9]; out.last_maxBuy = last[10]; out.last_sell = last[5];
    for (const M of [5, 10, 20]) { // 按块号回看
        const bn = last[0] - M; let j = -1;
        for (let i = n - 1; i >= 0; i--) if (B[i][0] <= bn) { j = i; break; }
        out[`byblk_rise${M}`] = j >= 0 ? pct(pl(B[j]), pl(last)) : null;
        out[`byblk_nblk${M}`] = j >= 0 ? n - 1 - j : n;
    }
    // ── 过滤口径：只看保留 tick 的价格序列（卖出 + 大额买单）──
    const K = B.filter((b) => b[12] > 0);
    out.nKeptBlk = K.length;
    if (K.length) {
        const kl = K[K.length - 1];
        out.k_cur = pk(kl); out.k_lag = pct(pk(kl), r.entry); // 过滤口径现价 与 实际入场价 之差（>0 = 最后一小段是小额买单抬上去的）
        for (const N of [1, 2, 4, 8]) if (K.length > N) out[`k_rise${N}`] = pct(pk(K[K.length - 1 - N]), pk(kl));
        const kp = [];
        for (let i = 1; i < K.length; i++) { const v = pct(pk(K[i - 1]), pk(K[i])); if (Number.isFinite(v)) kp.push(v); }
        for (const N of [4, 8]) { const w = kp.slice(-N); out[`k_mean${N}`] = w.length ? w.reduce((a, b) => a + b, 0) / w.length : null; out[`k_max${N}`] = w.length ? Math.max(...w) : null; }
    }
    const bigs = []; for (let i = 0; i < n; i++) if (B[i][8] >= big) bigs.push(i);
    out.nBigBlk = bigs.length;
    out.buyAll = B.reduce((s, b) => s + b[4], 0); out.bigAll = B.reduce((s, b) => s + b[8], 0);
    if (bigs.length) {
        const li = bigs[bigs.length - 1];
        const lk = pk(B[li]) != null ? pk(B[li]) : pl(B[li]);
        out.sinceBig_rise = pct(lk, r.entry); // 自最近一个大额买入块末价到入场价
        out.sinceBig_blk = last[0] - B[li][0];
        out.sinceBig_traded = n - 1 - li;
        let sb = 0; for (let i = li + 1; i < n; i++) sb += B[i][4]; out.sinceBig_buy = sb;
        for (const K2 of [2, 3, 5]) if (bigs.length >= K2) {
            const fi = bigs[bigs.length - K2];
            const from = pk(B[fi - 1] || {}) != null ? pk(B[fi - 1]) : pl(B[fi - 1] || {});
            out[`bigK${K2}_rise`] = pct(from, r.entry);
            out[`bigK${K2}_blk`] = last[0] - B[fi][0] + 1;
        }
    }
    // ── 截止 tick 本身 ──
    const tl = r.tail || [];
    if (tl.length) { const f = tl[tl.length - 1]; out.tail_n = tl.length; out.tail_lastBuy = f[1] === 1 ? 1 : 0; out.tail_lastAmt = f[2]; out.tail_buy3 = tl.slice(-3).filter((x) => x[1] === 1).reduce((s, x) => s + x[2], 0); out.tail_bigN3 = tl.slice(-3).filter((x) => x[1] === 1 && x[2] >= big).length; }
    return out;
}
/** 取子集：命中 = fn(m) 为真 */
const hit = (m, fn) => !!(m && fn(m));
module.exports= { AUDIT_DIR, WIN, WINNAME, DATA, T, ts, f4, f1, med, shape, SHAPE_NAME, blockPull, hit };
