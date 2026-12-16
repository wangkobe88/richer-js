#!/usr/bin/env node
// 静态扫描（182 跑，只读零 DB）：候选门「涨幅聚焦在 2 个 1 秒 + 大量空窗」的组合面
//   问题来源：FGHOST 0xfb649245…7777（13:59:24 创建，13:59:25 与 13:59:29 两波脉冲、中间 4 秒无成交，
//             13:59:31 买入，13:59:32~39 全体买家原数卖回）。单看 1 秒 top2 占比全样本不区分（T330）；
//             用户追问「涨幅聚焦在 2 秒 + 大量空窗」的组合。
//   口径：可靠价链按 block_time 整秒分桶（首桶=首笔可靠价→首秒末价，其后=上一有成交秒末价→本秒末价），
//         top2 正涨幅秒（不要求连续）占比（ret/diff/log 三定义，同 81 脚本）；
//         空窗 = tf.legMaxGapSec / legGapRatioPct / maxTickGapSec（既有 FA 键）+ top2 秒间隔 top2GapSec。
//   输出：w48 三窗已成交回合（普通做市币 / mm_early_confirm）单特征分桶 + 组合阈值扫描 + 命中明细。
// 用法：RJ_ROOT=/home/ubuntu/richer-js node scripts/mm-gate-audit/82-rise-top2-second-plus-gap.cjs [auditDir=logs/mm-audit-20261215-w48]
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

function buildChains(arr, fire) {
    const fireKey = keyOf(fire);
    const chain = [];
    const reliable = [];
    const recent = [];
    let count = 0;
    for (const t of arr) {
        if (keyOf(t) > fireKey) break;
        const amt = t.bnb === null ? 0 : t.bnb;
        if (amt < DUST_TICK) continue;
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
        if (!(amt >= MIN_PRICE_UPDATE)) continue;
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
    const moves = [];
    let prev = first, prevSec = Math.floor(reliable[0].ms / 1000);
    for (const sc of secs) {
        const b = sc.p;
        if (b > prev) moves.push({ s: sc.s, pS: prevSec, diff: b - prev, ret: b / prev - 1, log: Math.log(b / prev) });
        prev = b;
        prevSec = sc.s;
    }
    if (!moves.length) return null;
    const totalDiff = lastP - first, totalRet = lastP / first - 1, totalLog = Math.log(lastP / first);
    const top2Of = (key) => {
        const sorted = [...moves].sort((a, b) => b[key] - a[key]).slice(0, 2);
        const sum = sorted.reduce((s, x) => s + x[key], 0);
        const gapSec = sorted.length >= 2 ? Math.abs(sorted[0].s - sorted[1].s) : null;
        return { sum, gapSec, secs: sorted.map((x) => x.s) };
    };
    const d = top2Of('diff'), r = top2Of('ret'), lg = top2Of('log');
    let secGapMax = 0;
    for (let i = 1; i < secs.length; i++) { const g = secs[i].s - secs[i - 1].s; if (g > secGapMax) secGapMax = g; }
    return {
        nSec: secs.length,
        secGapMax,
        diffRatio2: totalDiff > 0 ? +((d.sum / totalDiff) * 100).toFixed(2) : null,
        retRatio2: totalRet > 0 ? +((r.sum / totalRet) * 100).toFixed(2) : null,
        logRatio2: totalLog > 0 ? +((lg.sum / totalLog) * 100).toFixed(2) : null,
        diffGapSec: d.gapSec, retGapSec: r.gapSec, logGapSec: lg.gapSec,
        totalRisePct: +(totalRet * 100).toFixed(2),
    };
}

async function readAudit(w) {
    const f = path.join(AUDIT_DIR, `audit-${w}.jsonl.gz`);
    if (!fs.existsSync(f)) return [];
    return zlib.gunzipSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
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
        dead: rows.filter((r) => r.oc && r.oc.max600 < 20).length,
        big: rows.filter((r) => r.oc && r.oc.max600 >= 100).length,
    };
};
const line = (st, rest) => `${String(st.n).padStart(3)} 回合 Σpnl ${f2(st.sumPnl)} 胜率 ${st.wr}% ROI ${st.roi}% 死${st.dead}/赢${st.big}` + (rest ? ` → 拦后 ${stat(rest).n} 回合 Σpnl ${f2(stat(rest).sumPnl)}` : '');

(async () => {
    const items = [];
    let verBad = 0, verOk = 0;
    for (const w of WINS) {
        const audit = await readAudit(w);
        const s = JSON.parse(fs.readFileSync(path.join(AUDIT_DIR, `audit-${w}.jsonl.gz.summary.json`), 'utf8'));
        const cacheDir = path.isAbsolute(s.cacheDir) ? s.cacheDir : path.join(R, s.cacheDir);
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
                pnl: r.pnl, cost: r.cost, oc: r.oc, tf, ss,
                legMaxGapSec: tf.legMaxGapSec, legGapRatioPct: tf.legGapRatioPct, maxTickGapSec: tf.maxTickGapSec,
                riseLegSec: tf.riseLegSec, tokenAgeSec: tf.tokenAgeSec,
            });
        }
    }
    console.log(`对账：ok ${verOk}｜bad ${verBad}`);

    const TYPES = [['market_maker_regular_pit', '普通做市币'], ['mm_early_confirm', '早买待确认']];
    for (const [type, name] of TYPES) {
        console.log(`\n==================== ${name}（${type}）已成交回合 ====================`);
        for (const w of ['ALL', 'w1', 'w2', 'w3']) {
            const rows = items.filter((x) => x.type === type && x.exec && x.ss && (w === 'ALL' || x.w === w));
            if (!rows.length) continue;
            const all = stat(rows);
            console.log(`\n[${w}] 全部 ${rows.length} 回合 Σpnl ${f2(all.sumPnl)} 胜率 ${all.wr}%`);
            if (w !== 'ALL') {
                // 逐窗看几个关键候选（稳健性）
                const cands = [
                    ['legMaxGap>=2', (x) => x.legMaxGapSec >= 2],
                    ['legMaxGap>=3', (x) => x.legMaxGapSec >= 3],
                    ['diff2>=70∧legMaxGap>=2', (x) => x.ss.diffRatio2 >= 70 && x.legMaxGapSec >= 2],
                    ['log2>=70∧legMaxGap>=2', (x) => x.ss.logRatio2 >= 70 && x.legMaxGapSec >= 2],
                    ['ret2>=60∧legGapRatio>=50', (x) => x.ss.retRatio2 >= 60 && x.legGapRatioPct >= 50],
                    ['ret2>=70∧secGapMax>=3', (x) => x.ss.retRatio2 >= 70 && x.ss.secGapMax >= 3],
                    ['diff2>=70∧secGapMax>=3', (x) => x.ss.diffRatio2 >= 70 && x.ss.secGapMax >= 3],
                ];
                for (const [lb, fn] of cands) {
                    const hit = rows.filter(fn), rest = rows.filter((x) => !fn(x));
                    if (hit.length) console.log(`      ${lb}: ${line(stat(hit), rest)}`);
                }
                continue;
            }
            // 单特征：空窗
            console.log('  ── 单特征·空窗 ──');
            for (const [label, fn] of [
                ['legMaxGapSec>=2', (x) => x.legMaxGapSec >= 2],
                ['legMaxGapSec>=3', (x) => x.legMaxGapSec >= 3],
                ['legMaxGapSec>=4', (x) => x.legMaxGapSec >= 4],
                ['maxTickGapSec>=3', (x) => x.maxTickGapSec >= 3],
                ['maxTickGapSec>=4', (x) => x.maxTickGapSec >= 4],
                ['legGapRatioPct>=30', (x) => x.legGapRatioPct >= 30],
                ['legGapRatioPct>=50', (x) => x.legGapRatioPct >= 50],
                ['legGapRatioPct>=60', (x) => x.legGapRatioPct >= 60],
            ]) {
                const hit = rows.filter(fn), rest = rows.filter((x) => !fn(x));
                console.log(`    ${label.padEnd(22)} ${line(stat(hit), rest)}`);
            }
            // 组合：top2 占比 × 空窗
            console.log('  ── 组合：top2 占比 × 空窗 ──');
            for (const [label, fn] of [
                ['ret2>=50 ∧ legGapRatio>=30', (x) => x.ss.retRatio2 >= 50 && x.legGapRatioPct >= 30],
                ['ret2>=50 ∧ legGapRatio>=50', (x) => x.ss.retRatio2 >= 50 && x.legGapRatioPct >= 50],
                ['ret2>=60 ∧ legGapRatio>=30', (x) => x.ss.retRatio2 >= 60 && x.legGapRatioPct >= 30],
                ['ret2>=60 ∧ legGapRatio>=50', (x) => x.ss.retRatio2 >= 60 && x.legGapRatioPct >= 50],
                ['ret2>=70 ∧ legGapRatio>=30', (x) => x.ss.retRatio2 >= 70 && x.legGapRatioPct >= 30],
                ['ret2>=70 ∧ legMaxGap>=2', (x) => x.ss.retRatio2 >= 70 && x.legMaxGapSec >= 2],
                ['ret2>=70 ∧ legMaxGap>=3', (x) => x.ss.retRatio2 >= 70 && x.legMaxGapSec >= 3],
                ['ret2>=70 ∧ retGap>=2', (x) => x.ss.retRatio2 >= 70 && x.ss.retGapSec >= 2],
                ['ret2>=70 ∧ retGap>=3', (x) => x.ss.retRatio2 >= 70 && x.ss.retGapSec >= 3],
                ['diff2>=70 ∧ legGapRatio>=30', (x) => x.ss.diffRatio2 >= 70 && x.legGapRatioPct >= 30],
                ['diff2>=70 ∧ legMaxGap>=2', (x) => x.ss.diffRatio2 >= 70 && x.legMaxGapSec >= 2],
                ['diff2>=70 ∧ diffGap>=2', (x) => x.ss.diffRatio2 >= 70 && x.ss.diffGapSec >= 2],
                ['diff2>=70 ∧ diffGap>=3', (x) => x.ss.diffRatio2 >= 70 && x.ss.diffGapSec >= 3],
                ['log2>=70 ∧ legGapRatio>=30', (x) => x.ss.logRatio2 >= 70 && x.legGapRatioPct >= 30],
                ['log2>=70 ∧ legMaxGap>=2', (x) => x.ss.logRatio2 >= 70 && x.legMaxGapSec >= 2],
                ['log2>=70 ∧ logGap>=2', (x) => x.ss.logRatio2 >= 70 && x.ss.logGapSec >= 2],
                ['log2>=70 ∧ logGap>=3', (x) => x.ss.logRatio2 >= 70 && x.ss.logGapSec >= 3],
                ['ret2>=60 ∧ secGapMax>=3', (x) => x.ss.retRatio2 >= 60 && x.ss.secGapMax >= 3],
                ['diff2>=70 ∧ secGapMax>=3', (x) => x.ss.diffRatio2 >= 70 && x.ss.secGapMax >= 3],
                ['log2>=70 ∧ secGapMax>=3', (x) => x.ss.logRatio2 >= 70 && x.ss.secGapMax >= 3],
            ]) {
                const hit = rows.filter(fn), rest = rows.filter((x) => !fn(x));
                console.log(`    ${label.padEnd(30)} ${line(stat(hit), rest)}`);
            }
            // 命中明细：最接近 FGHOST 形状的（ret2>=60 ∧ legGapRatio>=50）
            const near = rows.filter((x) => x.ss.retRatio2 >= 60 && x.legGapRatioPct >= 50);
            if (near.length) {
                console.log(`  ── 命中明细 ret2>=60∧legGapRatio>=50（${near.length}）──`);
                for (const x of near) console.log(`    ${x.w} ${x.sym} ${x.a.slice(0, 10)}… diff2=${x.ss.diffRatio2} ret2=${x.ss.retRatio2} log2=${x.ss.logRatio2} legGap=${x.legMaxGapSec}/${x.legGapRatioPct}% retGap=${x.ss.retGapSec}s pnl=${f2(x.pnl)} max600=${x.oc && x.oc.max600} age=${x.tokenAgeSec}`);
            }
        }
    }
    fs.writeFileSync('/tmp/82-items.json', JSON.stringify(items));
    console.log('\nITEMS_DUMPED /tmp/82-items.json');
})();
