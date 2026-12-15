#!/usr/bin/env node
// 静态扫描（182 跑，只读零 DB）：做市币 mm_fast_block_pull「不足 11 个有交易块」盲区的量化
//   问题：mm_fast_block_pull = tradedBlkChg10Pct >= 50；tradedBlkChg10Pct 需 11 个块末价点（N+1），
//         tradedBlkCount <= 10 的极早期做市币读 null → fail-open 不拦。
//   候选（全部读 fire 因子表 + 买点前 tick 链，as-of fire tick，非事后）：
//     A：不足 11 块 → 用「已有块区间涨幅（首块末价→末块末价）」与同一 50 线比
//     B：不足 11 块 → 用 tradedBlkChg5Pct（≥5 块可得）与 50 / 40 线比
//     C：不足 11 块直接命中（粗暴版）
//   输出：每窗 + 合计 · 普通做市币 / mm_early_confirm 已成交回合的命中面、盈亏、走势；
//         同时用重建的链复算 tradedBlkCount / tradedBlkChg5Pct / tradedBlkChg10Pct 与审计因子表对账（不一致计数）。
// 用法：RJ_ROOT=/home/ubuntu/richer-js node scripts/mm-gate-audit/80-mm-fastblock-early-blocks.cjs [auditDir=logs/mm-audit-20261215-w48]
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
const pathMod = path.join(R, 'scripts/mm-gate-audit/asis.js');
// asis.js 在 182 工作树里就有；读不到也不要兜底——脚本按工作树 cwd 解析
const { locateFire, keyOf } = require(pathMod);

const AUDIT_DIR = process.argv[2] || path.join(R, 'logs/mm-audit-20261215-w48');
const WINS = ['w1', 'w2', 'w3'];
const DUST_TICK = 0.001; // 回测尘门缺省 minTickBnb（< 0.001 不喂 FA）
const MIN_PRICE_UPDATE = 0.002; // FA 默认 minPriceUpdateBnb（可靠价尘门）
const OUTLIER_RATIO = 1000; // FA _acceptPrice OUTLIER_RATIO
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

/** 按 FA processTick 的价格段口径重建 _tradedBlockPrices（截至 fire tick，含）：
 *  - 尘 tick（< minTickBnb 0.001）不喂 FA（跳过）
 *  - priceReliable: price>0 ∧ bnb>=0.002 ∧ _acceptPrice（偏离最近 ≤5 笔已接受价中位 >1000× 判毒）
 *  - 同块更新末价；新块 push（裁剪规则 60→40，n<=10 不受影响） */
function buildBlockChain(arr, fire) {
    const fireKey = keyOf(fire);
    const chain = [];
    const recent = [];
    let count = 0;
    for (const t of arr) {
        if (keyOf(t) > fireKey) break;
        const amt = t.bnb === null ? 0 : t.bnb;
        if (amt < DUST_TICK) continue;
        if (!(t.p > 0) || amt < MIN_PRICE_UPDATE) continue;
        let accepted = true;
        if (recent.length >= 3) {
            const sorted = [...recent].sort((a, b) => a - b);
            const mid = sorted[Math.floor(sorted.length / 2)];
            if (mid > 0 && (t.p > mid * OUTLIER_RATIO || t.p < mid / OUTLIER_RATIO)) accepted = false;
        }
        if (!accepted) continue;
        recent.push(t.p);
        if (recent.length > 5) recent.shift();
        const lastB = chain.length ? chain[chain.length - 1] : null;
        if (lastB && lastB.blockNumber === t.bn) {
            lastB.ts = t.ms;
            lastB.price = t.p;
        } else {
            chain.push({ blockNumber: t.bn, ts: t.ms, price: t.p });
            count++;
            if (chain.length > 60) chain.splice(0, chain.length - 40);
        }
    }
    return { chain, count };
}

const chgOf = (chain, N) => {
    if (chain.length < N + 1) return null;
    const last = chain[chain.length - 1].price;
    const base = chain[chain.length - 1 - N].price;
    if (!(base > 0) || !(last > 0)) return null;
    return parseFloat(((last / base - 1) * 100).toFixed(2));
};
const chgAvail = (chain) => {
    if (chain.length < 2) return null;
    const first = chain[0].price, last = chain[chain.length - 1].price;
    if (!(first > 0) || !(last > 0)) return null;
    return parseFloat(((last / first - 1) * 100).toFixed(2));
};

async function readAudit(w) {
    const f = path.join(AUDIT_DIR, `audit-${w}.jsonl.gz`);
    if (!fs.existsSync(f)) return [];
    return zlib.gunzipSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const med = (a) => {
    const b = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
    const m = b.length >> 1;
    return b.length ? (b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2) : null;
};
const sum = (a) => a.reduce((s, x) => s + x, 0);
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(4) : '—');

function stat(rows) {
    const pnl = rows.map((r) => r.pnl || 0);
    const win = rows.filter((r) => (r.pnl || 0) > 0).length;
    const r30 = rows.map((r) => r.oc && r.oc.ret30).filter((x) => Number.isFinite(x));
    const mx = rows.map((r) => r.oc && r.oc.max600).filter((x) => Number.isFinite(x));
    return {
        n: rows.length, sumPnl: +sum(pnl).toFixed(4),
        wr: rows.length ? +(win / rows.length * 100).toFixed(1) : null,
        medRet30: med(r30), medMax600: med(mx),
        dead: rows.filter((r) => r.oc && r.oc.max600 < 20).length,
        big: rows.filter((r) => r.oc && r.oc.max600 >= 100).length,
    };
}

(async () => {
    const all = { wins: {} };
    for (const w of WINS) {
        const audit = await readAudit(w);
        const cacheDirRel = (() => {
            try {
                const s = JSON.parse(fs.readFileSync(path.join(AUDIT_DIR, `audit-${w}.jsonl.gz.summary.json`), 'utf8'));
                return s.cacheDir;
            } catch { return null; }
        })();
        if (!cacheDirRel) throw new Error(`缺 cacheDir：${w}`);
        const cacheDir = path.isAbsolute(cacheDirRel) ? cacheDirRel : path.join(R, cacheDirRel);
        const wantTypes = new Set(['market_maker_regular_pit', 'mm_early_confirm']);
        const mmRows = audit.filter((r) => wantTypes.has(r.type));
        const wanted = new Set(mmRows.map((r) => r.a));
        const { byToken, rows: tickRows } = await loadTicks(cacheDir, wanted);
        console.log(`[${w}] audit 信号 ${audit.length}｜做市类型信号 ${mmRows.length}｜tick 行 ${tickRows}｜token ${byToken.size}｜cache ${pathMod && path.basename(cacheDir)}`);

        let verOk = 0, badCount = 0, badChg5 = 0, badChg10 = 0, skipped = 0;
        const items = [];
        for (const r of mmRows) {
            if (r.asis !== 'verified' || !r.ft) { skipped++; continue; }
            const arr = byToken.get(r.a);
            if (!arr) { skipped++; continue; }
            const loc = locateFire(arr, r.tf || {});
            if (!loc.fire) { skipped++; continue; }
            const { chain, count } = buildBlockChain(arr, loc.fire);
            const tf = r.tf || {};
            const bc5 = chgOf(chain, 5);
            const bc10 = chgOf(chain, 10);
            const nTf = tf.tradedBlkCount;
            let ok = true;
            if (typeof nTf === 'number') {
                if (count !== nTf) { badCount++; ok = false; }
            }
            if (tf.tradedBlkChg5Pct !== undefined && tf.tradedBlkChg5Pct !== bc5) { badChg5++; ok = false; }
            if (tf.tradedBlkChg10Pct !== undefined && tf.tradedBlkChg10Pct !== bc10) { badChg10++; ok = false; }
            if (ok) verOk++;
            items.push({
                w, id: r.id, a: r.a, sym: r.sym, type: r.type, leg: r.leg, exec: r.exec === true,
                pnl: r.pnl, oc: r.oc,
                n: count, chainLen: chain.length,
                nTf,
                chg5: bc5, chg10: bc10,
                chgAvail: chgAvail(chain),
                conc: tf.tradedBlkConcPct,
                riseConc: tf.riseConcentrationPct,
                curVs: tf.currentVsLaunchPct,
                age: tf.tokenAgeSec,
            });
        }
        console.log(`[${w}] 重建对账：ok ${verOk}｜skipped ${skipped}｜badCount ${badCount}｜badChg5 ${badChg5}｜badChg10 ${badChg10}`);
        all.wins[w] = { items, verOk, badCount, badChg5, badChg10, skipped };
    }

    // ── 汇总输出 ──
    for (const T of ['market_maker_regular_pit', 'mm_early_confirm']) {
        console.log(`\n==================== ${T} ====================`);
        for (const w of [...WINS, 'ALL']) {
            const items = (w === 'ALL' ? WINS.flatMap((x) => all.wins[x].items) : all.wins[w].items).filter((x) => x.type === T && x.exec);
            if (!items.length) continue;
            const allS = stat(items);
            const early = items.filter((x) => (x.nTf != null ? x.nTf < 11 : x.n < 11));
            const normal = items.filter((x) => !(x.nTf != null ? x.nTf < 11 : x.n < 11));
            // 审计因子表里 chg10 可得并>=50 的已成交回合（当前臂应该已拦，应为 0）
            const curHits = items.filter((x) => x.chg10 !== null && x.chg10 >= 50);
            console.log(`\n[${w}] 已成交 ${allS.n} 回合 Σpnl ${f2(allS.sumPnl)} 胜率 ${allS.wr}%｜中位 ret30 ${med(items.map((x) => x.oc && x.oc.ret30))}% max600 ${med(items.map((x) => x.oc && x.oc.max600))}%｜死单 ${allS.dead} 大赢 ${allS.big}`);
            console.log(`    不足11块：${early.length} 回合 Σpnl ${f2(sum(early.map((x) => x.pnl || 0)))}；≥11块：${normal.length} 回合 Σpnl ${f2(sum(normal.map((x) => x.pnl || 0)))}；当前臂 chg10>=50 却成交：${curHits.length}`);
            const buckets = [
                ['A: chgAvail>=50', early.filter((x) => x.chgAvail !== null && x.chgAvail >= 50)],
                ['A: chgAvail>=40', early.filter((x) => x.chgAvail !== null && x.chgAvail >= 40)],
                ['A: chgAvail>=30', early.filter((x) => x.chgAvail !== null && x.chgAvail >= 30)],
                ['B: chg5>=50', early.filter((x) => x.chg5 !== null && x.chg5 >= 50)],
                ['B: chg5>=40', early.filter((x) => x.chg5 !== null && x.chg5 >= 40)],
                ['C: 全部不足11块', early],
            ];
            for (const [name, hit] of buckets) {
                const s = stat(hit);
                const rest = items.filter((x) => !hit.includes(x));
                const rs = stat(rest);
                console.log(`    ${name.padEnd(18)} 命中 ${String(s.n).padStart(3)} 回合｜Σpnl ${f2(s.sumPnl)}｜胜率 ${s.wr}%｜中位 ret30 ${s.medRet30}% max600 ${s.medMax600}%｜死单 ${s.dead}/大赢 ${s.big}  → 拦后整窗 ${rs.n} 回合 Σpnl ${f2(rs.sumPnl)}（Δ ${f2(s.sumPnl)}）`);
            }
            // 明细：A 命中的票
            const hitA = early.filter((x) => x.chgAvail !== null && x.chgAvail >= 50);
            if (hitA.length) {
                console.log('    A命中明细:');
                for (const x of hitA.slice(0, 60)) console.log(`      ${x.w} ${x.sym} ${x.a.slice(0, 10)}… n=${x.nTf ?? x.n} chgAvail=${x.chgAvail} chg5=${x.chg5} pnl=${f2(x.pnl)} ret30=${x.oc && x.oc.ret30} max600=${x.oc && x.oc.max600} age=${x.age != null ? x.age.toFixed(1) : '—'} curVs=${x.curVs}`);
            }
        }
    }
})();
