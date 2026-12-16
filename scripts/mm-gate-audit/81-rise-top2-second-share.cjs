#!/usr/bin/env node
// 静态扫描（182 跑，只读零 DB）：候选新门「2 个 1 秒（不要求连续）占买点前所有涨幅的占比」
//   口径：买点前可靠价链（FA processTick 同款：尘门 0.001 跳过、_acceptPrice 离群判定、priceReliable p>0 ∧ bnb>=0.002）
//         按整秒（block_time 秒）分桶，每个有成交的秒取末价；相邻有成交秒价差/涨幅；
//         取 top-2 正涨幅秒（不要求连续）之和 ÷ 首笔可靠价→fire 价的总涨幅 ×100。
//   三种占比定义都算：diff=价差/总价差（T313 续三十二 absRatio 同款）；ret=秒涨幅%/总涨幅%；log=对数收益占比。
//   输出：w48 三窗已成交回合的分布/分桶/阈值扫描（普通做市币 / mm_early_confirm 分开 + 全类型参考）；
//         并与审计因子表复算 tradedBlkCount / tradedBlkChg5Pct / tradedBlkChg10Pct 对账（不一致计数）。
// 用法：RJ_ROOT=/home/ubuntu/richer-js node scripts/mm-gate-audit/81-rise-top2-second-share.cjs [auditDir=logs/mm-audit-20261215-w48]
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const { locateFire, keyOf } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));

const AUDIT_DIR = process.argv[2] || path.join(R, 'logs/mm-audit-20261215-w48');
const WINS = ['w1', 'w2', 'w3'];
const DUST_TICK = 0.001;
const MIN_PRICE_UPDATE = 0.002;
const OUTLIER_RATIO = 1000;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));

async function loadTicks(dir, wanted) {
    const byToken = new Map();
    let rows = 0;
    for (const plat of ['fourmeme', 'flap']) {
        for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
            const f = path.join(dir, name);
            if (!fs.existsSync(f)) continue;
            const stream = gz ? fs.createReadStream(f).pipe(zlib.createGunzip()) : fs.createReadStream(f);
            const rl = readline.createInterface({ input: stream });
            for await (const line of rl) {
                if (!line) continue;
                const t = JSON.parse(line);
                const a = String(t.token_address).toLowerCase();
                if (!wanted.has(a)) continue;
                rows++;
                let arr = byToken.get(a);
                if (!arr) { arr = []; byToken.set(a, arr); }
                arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), bnb: num(t.bnb_amount), bn: num(t.block_number), li: num(t.log_index), buy: t.trade_type === 'BUY' || t.trade_type === 'buy' });
            }
        }
    }
    for (const arr of byToken.values()) {
        arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; });
        arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li);
    }
    return { byToken, rows };
}

/** 重建：可靠价链（与 FA processTick 价格段同款，含 _acceptPrice 副作用） + 块表（对账用） */
function buildChains(arr, fire) {
    const fireKey = keyOf(fire);
    const chain = []; // 块链（对账）
    const reliable = []; // 可靠价 tick 序列 {ms, p}
    const recent = [];
    let count = 0;
    for (const t of arr) {
        if (keyOf(t) > fireKey) break;
        const amt = t.bnb === null ? 0 : t.bnb;
        if (amt < DUST_TICK) continue; // 回测尘门：<0.001 不喂 FA
        const p = t.p;
        if (!(p > 0)) continue;
        let accepted = true;
        if (recent.length >= 3) {
            const sorted = [...recent].sort((a, b) => a - b);
            const mid = sorted[Math.floor(sorted.length / 2)];
            if (mid > 0 && (p > mid * OUTLIER_RATIO || p < mid / OUTLIER_RATIO)) accepted = false;
        }
        if (!accepted) continue;
        recent.push(p);
        if (recent.length > 5) recent.shift();
        if (!(amt >= MIN_PRICE_UPDATE)) continue; // priceReliable 需要 bnb>=0.002
        reliable.push({ ms: t.ms, p });
        const lastB = chain.length ? chain[chain.length - 1] : null;
        if (lastB && lastB.blockNumber === t.bn) { lastB.ts = t.ms; lastB.price = p; }
        else { chain.push({ blockNumber: t.bn, ts: t.ms, price: p }); count++; if (chain.length > 60) chain.splice(0, chain.length - 40); }
    }
    return { chain, count, reliable };
}

const chgOf = (chain, N) => {
    if (chain.length < N + 1) return null;
    const last = chain[chain.length - 1].price, base = chain[chain.length - 1 - N].price;
    if (!(base > 0) || !(last > 0)) return null;
    return parseFloat(((last / base - 1) * 100).toFixed(2));
};

/** 1 秒桶（按 block_time 整秒）→ top2 占比（三种定义）：
 *  桶 0 = 首笔可靠价 → 首秒末价（首秒内涨幅也算）；之后每个有成交秒 = 上一有成交秒末价 → 本秒末价；
 *  top2 取两个最大的正涨幅秒（不要求连续）；分母 = 首笔可靠价 → fire 价的总涨幅。 */
function secondShare(reliable) {
    if (!reliable || reliable.length < 2) return null;
    const secs = [];
    for (const t of reliable) {
        const s = Math.floor(t.ms / 1000);
        const last = secs.length ? secs[secs.length - 1] : null;
        if (last && last.s === s) last.p = t.p;
        else secs.push({ s, p: t.p });
    }
    const first = reliable[0].p;
    const lastP = secs[secs.length - 1].p;
    if (!(first > 0) || !(lastP > first)) return null;
    const diffs = [], rets = [], logs = [];
    let prev = first;
    for (const sc of secs) {
        const b = sc.p;
        if (b > prev) {
            diffs.push(b - prev);
            rets.push(b / prev - 1);
            logs.push(Math.log(b / prev));
        }
        prev = b;
    }
    if (!diffs.length) return null;
    diffs.sort((a, b) => b - a);
    rets.sort((a, b) => b - a);
    logs.sort((a, b) => b - a);
    const totalDiff = lastP - first;
    const totalRet = lastP / first - 1;
    const totalLog = Math.log(lastP / first);
    const top2 = (a) => (a[0] + (a[1] || 0));
    return {
        nSec: secs.length,
        diffRatio2: totalDiff > 0 ? +((top2(diffs) / totalDiff) * 100).toFixed(2) : null,
        retRatio2: totalRet > 0 ? +((top2(rets) / totalRet) * 100).toFixed(2) : null,
        logRatio2: totalLog > 0 ? +((top2(logs) / totalLog) * 100).toFixed(2) : null,
        diffRatio1: totalDiff > 0 ? +((diffs[0] / totalDiff) * 100).toFixed(2) : null,
        totalRisePct: +(totalRet * 100).toFixed(2),
    };
}

async function readAudit(w) {
    const f = path.join(AUDIT_DIR, `audit-${w}.jsonl.gz`);
    if (!fs.existsSync(f)) return [];
    return zlib.gunzipSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const med = (a) => { const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); const m = b.length >> 1; return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : null; };
const sum = (a) => a.reduce((s, x) => s + x, 0);
const f2 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(4) : '—');
const stat = (rows) => {
    const pnl = rows.map((r) => r.pnl || 0);
    const cost = sum(rows.map((r) => r.cost || 0.2));
    const win = rows.filter((r) => (r.pnl || 0) > 0).length;
    return {
        n: rows.length, sumPnl: +sum(pnl).toFixed(4),
        wr: rows.length ? +(win / rows.length * 100).toFixed(1) : null,
        roi: cost > 0 ? +(sum(pnl) / cost * 100).toFixed(2) : null,
        medRet30: med(rows.map((r) => r.oc && r.oc.ret30)),
        medMax600: med(rows.map((r) => r.oc && r.oc.max600)),
        dead: rows.filter((r) => r.oc && r.oc.max600 < 20).length,
        big: rows.filter((r) => r.oc && r.oc.max600 >= 100).length,
    };
};

(async () => {
    const items = [];
    let verBad = 0, verOk = 0;
    for (const w of WINS) {
        const audit = await readAudit(w);
        const s = JSON.parse(fs.readFileSync(path.join(AUDIT_DIR, `audit-${w}.jsonl.gz.summary.json`), 'utf8'));
        const cacheDir = path.isAbsolute(s.cacheDir) ? s.cacheDir : path.join(R, s.cacheDir);
        // 只装载 mm 两种类型（+ 可选 ALL_TYPES 全类型扫描时再扩）
        const wantTypes = new Set(['market_maker_regular_pit', 'mm_early_confirm']);
        const rows = audit.filter((r) => wantTypes.has(r.type));
        const wanted = new Set(rows.map((r) => r.a));
        const { byToken, rows: tickRows } = await loadTicks(cacheDir, wanted);
        console.log(`[${w}] 做市类型信号 ${rows.length}｜tick ${tickRows}｜token ${byToken.size}`);
        for (const r of rows) {
            if (r.asis !== 'verified' || !r.ft) continue;
            const arr = byToken.get(r.a);
            if (!arr) continue;
            const loc = locateFire(arr, r.tf || {});
            if (!loc.fire) continue;
            const { chain, count, reliable } = buildChains(arr, loc.fire);
            const tf = r.tf || {};
            const bc5 = chgOf(chain, 5), bc10 = chgOf(chain, 10);
            let ok = true;
            if (typeof tf.tradedBlkCount === 'number' && count !== tf.tradedBlkCount) { verBad++; ok = false; }
            if (tf.tradedBlkChg5Pct !== undefined && tf.tradedBlkChg5Pct !== bc5) { verBad++; ok = false; }
            if (tf.tradedBlkChg10Pct !== undefined && tf.tradedBlkChg10Pct !== bc10) { verBad++; ok = false; }
            if (ok) verOk++;
            const ss = secondShare(reliable);
            items.push({
                w, id: r.id, a: r.a, sym: r.sym, type: r.type, exec: r.exec === true,
                pnl: r.pnl, cost: r.cost, roi: r.roi, oc: r.oc, tf,
                nTf: tf.tradedBlkCount, ss,
            });
        }
    }
    console.log(`\n对账：ok ${verOk}｜bad ${verBad}（应按信号计：每信号多键任一不符计一次）`);

    const TYPES = [
        ['market_maker_regular_pit', '普通做市币'],
        ['mm_early_confirm', '早买待确认'],
    ];
    for (const [type, name] of TYPES) {
        console.log(`\n==================== ${name}（${type}）已成交回合 ====================`);
        for (const w of [...WINS, 'ALL']) {
            const rows = items.filter((x) => x.type === type && x.exec && (w === 'ALL' || x.w === w) && x.ss);
            if (!rows.length) continue;
            const s = stat(rows);
            console.log(`\n[${w}] ${s.n} 回合 Σpnl ${f2(s.sumPnl)} 胜率 ${s.wr}% ROI ${s.roi}% 死单 ${s.dead} 大赢 ${s.big}`);
            for (const k of ['diffRatio2', 'retRatio2', 'logRatio2']) {
                const vals = rows.map((r) => r.ss[k]).filter((x) => Number.isFinite(x));
                const sv = vals.slice().sort((a, b) => a - b);
                console.log(`  ${k}: 中位 ${med(vals)}% p25 ${med(sv.slice(0, Math.max(1, vals.length >> 2)))}% p75 ${med(sv.slice(-Math.max(1, vals.length >> 2)))}%`);
                const buckets = [[-Infinity, 50], [50, 60], [60, 70], [70, 80], [80, 90], [90, 100], [100, 150], [150, Infinity]];
                const parts = [];
                for (const [lo, hi] of buckets) {
                    const sel = rows.filter((r) => r.ss[k] !== null && r.ss[k] > lo && r.ss[k] <= hi);
                    if (!sel.length) continue;
                    const st = stat(sel);
                    parts.push(`(${lo === -Infinity ? '-∞' : lo},${hi === Infinity ? '+∞' : hi}]:${st.n} ${f2(st.sumPnl)} ${st.wr}% 死${st.dead}/赢${st.big}`);
                }
                console.log(`    分桶: ${parts.join(' | ')}`);
                for (const T of [50, 60, 70, 80, 85, 90]) {
                    const hit = rows.filter((r) => r.ss[k] !== null && r.ss[k] >= T);
                    const rest = rows.filter((r) => !(r.ss[k] !== null && r.ss[k] >= T));
                    const st = stat(hit), rs = stat(rest);
                    console.log(`    >=${T}: 命中${String(st.n).padStart(3)} Σpnl ${f2(st.sumPnl)} 胜率${st.wr}% ROI${st.roi}% 死${st.dead}/赢${st.big} → 拦后 Σpnl ${f2(rs.sumPnl)}`);
                }
            }
        }
    }

    // 明细：普通做市币里 retRatio2 高的回合
    console.log('\n==================== 普通做市币 高 retRatio2 明细（>=70） ====================');
    for (const r of items.filter((x) => x.type === 'market_maker_regular_pit' && x.exec && x.ss && x.ss.retRatio2 >= 70).sort((a, b) => b.ss.retRatio2 - a.ss.retRatio2).slice(0, 60)) {
        console.log(`${r.w} ${r.sym} ${r.a.slice(0, 10)}… n=${r.nTf} nSec=${r.ss.nSec} diff2=${r.ss.diffRatio2} ret2=${r.ss.retRatio2} log2=${r.ss.logRatio2} pnl=${f2(r.pnl)} ret30=${r.oc && r.oc.ret30} max600=${r.oc && r.oc.max600} age=${r.tf.tokenAgeSec}`);
    }
})();
