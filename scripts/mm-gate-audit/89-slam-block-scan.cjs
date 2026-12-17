#!/usr/bin/env node
// 89：「单块砸盘太狠 + 承接不足 → 立即全清」卖侧候选静态扫描（182 跑，只读；零代码改动）
// 输入：
//   audit-w0..w4.jsonl.gz（t370 五窗审计产物，scripts/mm-gate-audit/audit.cjs 产物）
//   五窗 tick 缓存目录（t370b）：w0 win-20261216t075000000z_20261217t114500000z / w1 win-20261214...20261216 / w2 win-20261212...20261214 / w3 win-20261210...20261212 / w4 win-20261208...20261210
//   五窗实验 id（DB trades 取实际离场时刻）
// 口径：逐 tick（链上真序）仿真；slam 判定按 as-of 本块累计（仅非尘 tick bnb>=0.001 计；
//   卖方= sender_address||trader_address；块参考价=进入该块前最近可靠价；跌幅=(最新可靠价/参考价-1)*100）；
//   slam 成立 = 本块累计卖出>=minSellBnb ∧ 本块最大单卖方卖出>=minTopSellerBnb ∧ 最新价自参考价跌幅>=minDropPct；
//   slam 后观察 obsSec 秒（首笔 ts >= slam.ts + obsSec*1000 的 tick 为判定点；obsSec=0=slam 当 tick 判定）：
//     期内累计买入额 cumBuy / 该块卖出额 < maxCover（承接不足）→ 模拟全清（判定 tick 可靠价）；
//     否则取消等待下一次 slam。
//   Δ = cost*(simPct - 实际回合 pnlPct)/100（同 86 口径；只算判定时刻早于实际首笔离场时）。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const R = process.env.RJ_ROOT || '/home/ubuntu/richer-js';
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));

const AUDIT_DIR = process.env.AUDIT_DIR || '/tmp/slam-scan';
const WIN = ['w0', 'w1', 'w2', 'w3', 'w4'];
const WINDOW_INFO = {
    w0: { exp: '7217c324-77ef-45a5-8f77-ab8f03a81987', cache: '/home/ubuntu/richer-js-t370b/data/tick-cache/backtest/win-20261216t075000000z_20261217t114500000z' },
    w1: { exp: 'cbfb97ed-b52a-4755-982a-383f691d8c2c', cache: '/home/ubuntu/richer-js-t370b/data/tick-cache/backtest/win-20261214t075000000z_20261216t075000000z' },
    w2: { exp: 'b36849ee-090d-459c-a4a3-2d6f5b2b9c15', cache: '/home/ubuntu/richer-js-t370b/data/tick-cache/backtest/win-20261212t075000000z_20261214t075000000z' },
    w3: { exp: 'a3727bab-6cb0-4f4c-837d-7b28cc801fd9', cache: '/home/ubuntu/richer-js-t370b/data/tick-cache/backtest/win-20261210t075000000z_20261212t075000000z' },
    w4: { exp: '80d11c7f-40bb-4958-8ee7-71525c800d1d', cache: '/home/ubuntu/richer-js-t370b/data/tick-cache/backtest/win-20261208t075000000z_20261210t075000000z' },
};
const ONLY = process.env.ONLY_WIN ? process.env.ONLY_WIN.split(',') : WIN;
const DUST_BNB = 0.001;
const HORIZON_MS = 600000;
const MM_TYPES = new Set(['market_maker_regular_pit', 'market_maker_rhythm_pit', 'mm_early_confirm', 'market_maker_late_pit']);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined));
const isBuyT = (t) => t.trade_direction === 'buy' || t.trade_direction === 'BUY';
const tmOf = (t) => Date.parse(t.created_at || t.executed_at);
const f4 = (x) => (x >= 0 ? '+' : '') + (Number.isFinite(x) ? x.toFixed(4) : 'NaN');
const r2 = (v) => (Number.isFinite(v) ? +v.toFixed(2) : null);

async function loadWindow(w) {
    const info = WINDOW_INFO[w];
    const auditFile = path.join(AUDIT_DIR, `audit-${w}.jsonl.gz`);
    const recs = zlib.gunzipSync(fs.readFileSync(auditFile)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const exec = recs.filter((x) => x.exec && Number.isFinite(x.pnl) && Array.isArray(x.ft));
    const tokens = new Set(exec.map((x) => String(x.a).toLowerCase()));
    console.log(`\n[${w}] audit ${recs.length} 行 / 已成交 ${exec.length} / 票 ${tokens.size}；读 tick 缓存…`);
    const t0 = Date.now();
    const byToken = new Map();
    let rows = 0;
    for (const plat of ['fourmeme', 'flap']) {
        const f = path.join(info.cache, `${plat}.jsonl.gz`);
        if (!fs.existsSync(f)) continue;
        const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(zlib.createGunzip()) });
        for await (const line of rl) {
            if (!line) continue;
            rows++;
            const mm = line.match(/"token_address":"(0x[0-9a-fA-F]{40})"/);
            if (!mm) continue;
            const hit = mm[1].toLowerCase();
            if (!tokens.has(hit)) continue;
            const t = JSON.parse(line);
            if (String(t.token_address).toLowerCase() !== hit) continue;
            let arr = byToken.get(hit); if (!arr) { arr = []; byToken.set(hit, arr); }
            const sender = t.sender_address || t.trader_address || null;
            arr.push({
                ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true,
                bn: t.block_number, li: t.log_index, bnb: num(t.bnb_amount) || 0, tok: num(t.token_amount) || 0,
                buy: t.trade_type === 'BUY' || t.trade_type === 'buy',
                w: sender ? String(sender).toLowerCase() : null,
            });
        }
    }
    for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn == null) t.bn = -1; if (t.li == null) t.li = i; }); arr.sort((x, y) => x.bn - y.bn || x.li - y.li); }
    console.log(`[${w}] tick 缓存 ${rows} 行 / 取中 ${byToken.size} 票（${((Date.now() - t0) / 1000).toFixed(1)}s）`);

    // DB：trades（回合实际离场时刻 / pnlPct）
    const db = dbManager.getClient();
    const trades = [];
    for (let off = 0; ; off += 1000) {
        const r = await db.from('trades').select('*').eq('experiment_id', info.exp).order('created_at').order('id').limit(1000).range(off, off + 999);
        if (r.error) throw new Error(r.error.message);
        trades.push(...r.data);
        if (r.data.length < 1000) break;
    }
    const bySid = new Map(); // signalId -> round {firstExitMs, pnlPct, cost, exits}
    const byTokTrades = new Map();
    for (const t of trades) {
        if (t.trade_status !== 'success') continue;
        const a = String(t.token_address).toLowerCase();
        if (!tokens.has(a)) continue;
        if (!byTokTrades.has(a)) byTokTrades.set(a, []);
        byTokTrades.get(a).push(t);
    }
    for (const [a, list] of byTokTrades) {
        const sorted = [...list].sort((x, y) => (tmOf(x) - tmOf(y)) || String(x.id).localeCompare(String(y.id)));
        const queue = [];
        for (const t of sorted) {
            const tm = tmOf(t);
            if (isBuyT(t)) {
                const out = Number(t.output_amount || 0), cost = Number(t.input_amount || 0);
                if (!(out > 0)) continue;
                const sid = t.metadata && t.metadata.signalId ? String(t.metadata.signalId) : null;
                const round = { sid, a, tm, cost, tokens: out, exits: [] };
                if (sid) bySid.set(a + '|' + sid, round);
                queue.push({ tokens: out, round, unit: cost / out });
            } else {
                let need = Number(t.input_amount || 0);
                const bnb = Number(t.output_amount || 0);
                const seg = [];
                for (const b of queue) { if (need <= 0) break; const take = Math.min(need, b.tokens); if (take > 0) { seg.push({ b, take }); need -= take; } }
                const total = seg.reduce((s, x) => s + x.take, 0);
                if (total <= 0) continue;
                for (const { b, take } of seg) {
                    b.tokens -= take;
                    b.round.exits.push({ ms: tm, pct: b.unit > 0 ? (bnb / total / b.unit - 1) * 100 : null, tokens: take });
                }
                while (queue.length && queue[0].tokens <= 1e-11) queue.shift();
            }
        }
    }
    console.log(`[${w}] trades ${trades.length} 行 / signal-round ${bySid.size}`);
    return { exec, byToken, bySid };
}

// 单回合仿真（params）
function prepare(x, exitInfo, ticks, pnlPct) {
    if (!ticks) return null;
    const fire = ticks.find((t) => t.bn === x.ft[0] && t.li === x.ft[1]);
    if (!fire) return null;
    const entry = x.oc && Number.isFinite(x.oc.entry) ? x.oc.entry : null;
    if (!(entry > 0)) return null;
    const fireMs = fire.ms;
    const preBuy = new Map();
    let preFireCumVol = 0;
    for (const t of ticks) {
        const before = t.bn < fire.bn || (t.bn === fire.bn && t.li < fire.li);
        if (!before) break;
        if (t.bnb >= DUST_BNB) preFireCumVol += t.bnb;
        if (!t.buy || !t.w || t.bnb < DUST_BNB) continue;
        const e0 = preBuy.get(t.w) || { bnb: 0, tok: 0 };
        e0.bnb += t.bnb; e0.tok += t.tok || 0;
        preBuy.set(t.w, e0);
    }
    if (fire.bnb >= DUST_BNB) preFireCumVol += fire.bnb;
    const after = ticks.filter((t) => (t.bn > fire.bn || (t.bn === fire.bn && t.li > fire.li)) && t.ms >= fireMs - 1000 && t.ms - fireMs <= HORIZON_MS);
    return { x, a: String(x.a).toLowerCase(), exitInfo, pnlPct, entry, fireP: fire.p, after, preBuy, preFireCumVol, firstExitMs: exitInfo ? exitInfo.firstExitMs : null };
}
function simulate(R, P) {
    const { after, entry, firstExitMs } = R;
    let pending = null;
    let lastRel = R.fireP > 0 ? R.fireP : null;
    let curBlk = null;
    let blk = null;
    let cumVol = R.preFireCumVol || 0;
    const soldTokByW = new Map();
    for (let idx = 0; idx < after.length; idx++) {
        const t = after[idx];
        if (t.bn !== curBlk) {
            curBlk = t.bn;
            blk = { ref: lastRel, sellBnb: 0, buyBnb: 0, sellers: new Map(), high: lastRel, low: lastRel, firstIdx: idx, volBefore: cumVol };
        }
        if (Number.isFinite(t.p) && t.p > 0 && !t.out) lastRel = t.p;
        const dust = t.bnb < DUST_BNB;
        if (!dust) cumVol += t.bnb;
        if (t.w && !dust) {
            if (t.buy) blk.buyBnb += t.bnb;
            else {
                blk.sellBnb += t.bnb;
                blk.sellers.set(t.w, (blk.sellers.get(t.w) || 0) + t.bnb);
                if (t.tok > 0) soldTokByW.set(t.w, (soldTokByW.get(t.w) || 0) + t.tok);
            }
        }
        if (Number.isFinite(t.p) && t.p > 0 && !t.out) {
            if (t.p > blk.high) blk.high = t.p;
            if (t.p < blk.low) blk.low = t.p;
        }
        const price = (Number.isFinite(t.p) && t.p > 0 && !t.out) ? t.p : lastRel;
        // pending 观察
        if (pending) {
            if (!dust && t.buy) pending.cumBuy += t.bnb;
            if (Number.isFinite(t.p) && t.p > 0 && !t.out) { pending.lastPrice = t.p; if (pending.low == null || t.p < pending.low) pending.low = t.p; }
            if (t.ms >= pending.ts + P.obsSec * 1000 && price > 0) {
                const cover = pending.sellBnb > 0 ? pending.cumBuy / pending.sellBnb : Infinity;
                const reboundFrac = (pending.ref > pending.low && pending.low > 0 && price > 0)
                    ? (price - pending.low) / (pending.ref - pending.low) : null;
                const coverFail = cover < P.maxCover;
                const reboundFail = P.minRecover != null && reboundFrac != null && reboundFrac < P.minRecover;
                const fail = P.needBoth ? (coverFail && reboundFail) : (coverFail || reboundFail);
                if (fail) {
                    if (firstExitMs != null && t.ms >= firstExitMs - 500) return null; // 实际已先离场
                    const simPct = (price / entry - 1) * 100;
                    return { hitMs: t.ms, hitBn: t.bn, hitLi: t.li, simPct, price, cover, reboundFrac, sellBnb: pending.sellBnb, cumBuy: pending.cumBuy, dropAtSlam: pending.drop, delayMs: t.ms - pending.ts, volBefore: pending.volBefore, slamSharePct: pending.slamSharePct };
                }
                pending = null;
            }
        }
        // slam 检测（本块 as-of）
        if (!pending && blk.sellBnb >= P.minSellBnb && blk.ref > 0 && price > 0) {
            let maxSel = 0, maxWa = null;
            for (const [wa, v] of blk.sellers) if (v > maxSel) { maxSel = v; maxWa = wa; }
            const drop = (price / blk.ref - 1) * 100;
            const topShare = blk.sellBnb > 0 ? maxSel / blk.sellBnb : 0;
            let cleanout = true;
            if (P.needCleanout) {
                const pre = maxWa ? R.preBuy.get(maxWa) : null;
                const soldTok = maxWa ? (soldTokByW.get(maxWa) || 0) : 0;
                cleanout = !!(pre && pre.tok > 0 && pre.bnb >= (P.minPreBuyBnb || 0.1) && soldTok >= 0.8 * pre.tok);
            }
            const volBefore = blk.volBefore || 0;
            const slamSharePct = volBefore > 0 ? (blk.sellBnb / volBefore * 100) : Infinity;
            const volOk = (P.maxPreVolBnb == null || volBefore <= P.maxPreVolBnb)
                && (P.minSlamSharePct == null || (volBefore > 0 && slamSharePct >= P.minSlamSharePct));
            if (maxSel >= P.minTopSellerBnb && drop <= -P.minDropPct && (P.minTopShare == null || topShare >= P.minTopShare) && cleanout && volOk) {
                if (firstExitMs != null && t.ms >= firstExitMs - 500) continue;
                pending = { ts: t.ms, ref: blk.ref, sellBnb: blk.sellBnb, cumBuy: 0, lastPrice: price, low: price, drop, maxSel, topShare, slamBlock: t.bn, volBefore, slamSharePct };
                if (P.obsSec === 0) {
                    // 立即判定（slam tick 当刻：cover=0）
                    const simPct = (price / entry - 1) * 100;
                    return { hitMs: t.ms, hitBn: t.bn, hitLi: t.li, simPct, price, cover: 0, reboundFrac: 0, sellBnb: blk.sellBnb, cumBuy: 0, dropAtSlam: drop, delayMs: 0, volBefore, slamSharePct };
                }
            }
        }
    }
    return null;
}

const RULES = [];
(function gen() {
    const add = (name, P) => RULES.push({ name, P });
    // 基线族：观察 2s、承接比 <0.5（"没有像样的承接"）
    for (const obsSec of [0, 1, 2, 3]) {
        for (const minSellBnb of [0.3, 0.5, 0.8]) {
            for (const minDropPct of [10, 15, 20]) {
                add(`obs=${obsSec}s sell>=${minSellBnb} top>=0.3 drop>=${minDropPct}% cover<0.5`, { obsSec, minSellBnb, minTopSellerBnb: 0.3, minDropPct, maxCover: 0.5 });
            }
        }
    }
    // 变体：cover 线 / topSeller 线 / rebound
    for (const maxCover of [0.3, 0.8]) {
        add(`obs=2s sell>=0.5 top>=0.3 drop>=15% cover<${maxCover}`, { obsSec: 2, minSellBnb: 0.5, minTopSellerBnb: 0.3, minDropPct: 15, maxCover });
    }
    for (const minTopSellerBnb of [0.2, 0.5]) {
        add(`obs=2s sell>=0.5 top>=${minTopSellerBnb} drop>=15% cover<0.5`, { obsSec: 2, minSellBnb: 0.5, minTopSellerBnb, minDropPct: 15, maxCover: 0.5 });
    }
    add(`obs=2s sell>=0.5 top>=0.3 drop>=15% cover<0.5 rebound<0.3`, { obsSec: 2, minSellBnb: 0.5, minTopSellerBnb: 0.3, minDropPct: 15, maxCover: 0.5, minRecover: 0.3 });
    add(`obs=2s sell>=0.5 top>=0.5 drop>=15% cover<0.8∧rebound<0.3`, { obsSec: 2, minSellBnb: 0.5, minTopSellerBnb: 0.5, minDropPct: 15, maxCover: 0.8, minRecover: 0.3, needBoth: true });
    // 第二轮：大户清仓约束（最大卖方 = 入场前累计买入≥minPreBuyBnb 的钱包，且本块卖出 token ≥ 其入场前买入量 80%）
    for (const obsSec of [0, 1, 2]) {
        for (const minDropPct of [10, 15, 20]) {
            for (const minPreBuyBnb of [0.1, 0.3]) {
                for (const maxCover of [0.5, 0.8]) {
                    add(`CLN obs=${obsSec}s preBuy>=${minPreBuyBnb} drop>=${minDropPct}% cover<${maxCover}`, { obsSec, minSellBnb: 0.1, minTopSellerBnb: 0.1, minDropPct, maxCover, needCleanout: true, minPreBuyBnb });
                }
            }
        }
    }
    add(`CLN obs=2s preBuy>=0.3 drop>=15% cover<0.5 top>=0.3`, { obsSec: 2, minSellBnb: 0.3, minTopSellerBnb: 0.3, minDropPct: 15, maxCover: 0.5, needCleanout: true, minPreBuyBnb: 0.3 });
    add(`CLN obs=3s preBuy>=0.3 drop>=15% cover<0.5 top>=0.3`, { obsSec: 3, minSellBnb: 0.3, minTopSellerBnb: 0.3, minDropPct: 15, maxCover: 0.5, needCleanout: true, minPreBuyBnb: 0.3 });
    // 第三轮：候选 A + 「前期交易额本来也没多少」（砸盘块前全史成交额小 / 砸盘额占前期成交额比例高）
    const A = { obsSec: 2, minSellBnb: 0.8, minTopSellerBnb: 0.3, minDropPct: 15, maxCover: 0.5 };
    add(`A base obs=2s sell>=0.8 top>=0.3 drop>=15% cover<0.5`, { ...A });
    for (const maxPreVolBnb of [4, 5, 6, 8, 10, 12, 16, 20]) {
        add(`A + 前期成交<=${maxPreVolBnb}B`, { ...A, maxPreVolBnb });
    }
    for (const minSlamSharePct of [10, 15, 20, 25, 30, 35, 40]) {
        add(`A + 砸额/前期成交>=${minSlamSharePct}%`, { ...A, minSlamSharePct });
    }
    for (const maxPreVolBnb of [6, 8, 10, 12]) {
        for (const minSlamSharePct of [20, 25, 30]) {
            add(`A + 前期<=${maxPreVolBnb}B + 砸额占比>=${minSlamSharePct}%`, { ...A, maxPreVolBnb, minSlamSharePct });
        }
    }
    // 稍宽 baseline（sell>=0.5 / drop>=10）同样加前期成交约束对照
    for (const maxPreVolBnb of [6, 8, 10, 12]) {
        add(`B( sell>=0.5 drop>=10 ) + 前期<=${maxPreVolBnb}B`, { obsSec: 2, minSellBnb: 0.5, minTopSellerBnb: 0.3, minDropPct: 10, maxCover: 0.5, maxPreVolBnb });
    }
})();

(async () => {
    const DATA = {};
    for (const w of ONLY) DATA[w] = await loadWindow(w);
    // 预建每回合 ticks/exitInfo
    // 预建每回合准备对象
    const PREP = {};
    for (const w of ONLY) {
        const { exec, byToken, bySid } = DATA[w];
        const arr = [];
        for (const x of exec) {
            const a = String(x.a).toLowerCase();
            const rd = bySid.get(a + '|' + x.id);
            const exitInfo = rd && rd.exits.length ? { firstExitMs: Math.min(...rd.exits.map((e) => e.ms)) } : null;
            const pnlPct = x.cost ? 100 * x.pnl / x.cost : null;
            if (pnlPct == null) continue;
            const R = prepare(x, exitInfo, byToken.get(a), pnlPct);
            if (R) arr.push(R);
        }
        PREP[w] = arr;
        console.log(`[${w}] 可仿真回合 ${arr.length} / ${exec.length}`);
    }
    console.log('\n评估规则网格…');
    const ruleRes = [];
    for (const { name, P } of RULES) {
        let tot = 0, totN = 0;
        const perW = {};
        const hitsAll = [];
        for (const w of ONLY) {
            let d = 0, n = 0, bad = 0;
            for (const R of PREP[w]) {
                const sim = simulate(R, P);
                if (!sim) continue;
                const x = R.x, pnlPct = R.pnlPct;
                const dd = x.cost * (sim.simPct - pnlPct) / 100;
                d += dd; n++; if (dd < 0) bad++;
                hitsAll.push({ w, x, sim, dd, pnlPct });
            }
            perW[w] = { d, n, bad };
            tot += d; totN += n;
        }
        ruleRes.push({ name, P, tot, totN, perW, hitsAll });
    }
    // 输出：按合计排序（限做市四类型 + 全部两种口径）
    const printTable = (label, filterFn) => {
        console.log(`\n===== ${label} =====`);
        const list = ruleRes.map((r) => {
            let tot = 0, n = 0;
            const perW = {};
            for (const w of ONLY) {
                let d = 0, c = 0;
                for (const h of r.hitsAll) if (h.w === w && filterFn(h.x.type)) { d += h.dd; c++; }
                perW[w] = { d, c }; tot += d; n += c;
            }
            return { name: r.name, tot, n, perW };
        }).sort((a, b) => b.tot - a.tot);
        for (const e of list.slice(0, 20)) {
            console.log(e.name.padEnd(62) + ONLY.map((w) => ` ${f4(e.perW[w].d)}(${e.perW[w].c})`.padStart(15)).join('') + ` || ${f4(e.tot)} n=${e.n}`);
        }
    };
    printTable('做市系买入类型（4 类）', (ty) => MM_TYPES.has(ty));
    printTable('早期做市（mm_early_confirm+regular+rhythm）', (ty) => ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit'].includes(ty));
    // 早期做市 + 票龄<=30s（用户口径「早期做市币」）
    {
      console.log('\n===== 早期做市 且 tokenAgeSec<=30 =====');
      const list = ruleRes.map((r) => {
        let tot = 0, n = 0; const perW = {};
        for (const w of ONLY) { let d = 0, c = 0; for (const h of r.hitsAll) if (h.w === w && ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit'].includes(h.x.type) && h.x.tf && h.x.tf.tokenAgeSec <= 30) { d += h.dd; c++; } perW[w] = { d, c }; tot += d; n += c; }
        return { name: r.name, tot, n, perW };
      }).sort((a, b) => b.tot - a.tot);
      for (const e of list.slice(0, 16)) console.log(e.name.padEnd(62) + ONLY.map((w) => ` ${f4(e.perW[w].d)}(${e.perW[w].c})`.padStart(15)).join('') + ` || ${f4(e.tot)} n=${e.n}`);
    }
    // 早期做市+age<=30：第三轮（前期交易额约束）全部规则
    {
      console.log('\n===== 早期做市 且 tokenAgeSec<=30（前期交易额约束族） =====');
      const list = ruleRes.filter((r) => r.name.startsWith('A') || r.name.startsWith('B(')).map((r) => {
        let tot = 0, n = 0; const perW = {};
        for (const w of ONLY) { let d = 0, c = 0; for (const h of r.hitsAll) if (h.w === w && ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit'].includes(h.x.type) && h.x.tf && h.x.tf.tokenAgeSec <= 30) { d += h.dd; c++; } perW[w] = { d, c }; tot += d; n += c; }
        return { name: r.name, tot, n, perW };
      }).sort((a, b) => b.tot - a.tot);
      for (const e of list) console.log(e.name.padEnd(62) + ONLY.map((w) => ` ${f4(e.perW[w].d)}(${e.perW[w].c})`.padStart(15)).join('') + ` || ${f4(e.tot)} n=${e.n}`);
    }
    // 全部做市四类：第三轮
    {
      console.log('\n===== 做市四类（不限年龄，前期交易额约束族） =====');
      const list = ruleRes.filter((r) => r.name.startsWith('A') || r.name.startsWith('B(')).map((r) => {
        let tot = 0, n = 0; const perW = {};
        for (const w of ONLY) { let d = 0, c = 0; for (const h of r.hitsAll) if (h.w === w && MM_TYPES.has(h.x.type)) { d += h.dd; c++; } perW[w] = { d, c }; tot += d; n += c; }
        return { name: r.name, tot, n, perW };
      }).sort((a, b) => b.tot - a.tot);
      for (const e of list.slice(0, 30)) console.log(e.name.padEnd(62) + ONLY.map((w) => ` ${f4(e.perW[w].d)}(${e.perW[w].c})`.padStart(15)).join('') + ` || ${f4(e.tot)} n=${e.n}`);
    }
    printTable('仅 mm_early_confirm', (ty) => ty === 'mm_early_confirm');
    printTable('全部买入类型', () => true);
    // 分类型（取一条规则打印）
    const pickName = process.env.PICK_RULE || ruleRes.find((r) => r.P.obsSec === 2 && r.P.minSellBnb === 0.5 && r.P.minTopSellerBnb === 0.3 && r.P.minDropPct === 15 && r.P.maxCover === 0.5).name;
    const pick = ruleRes.find((r) => r.name === pickName);
    if (pick) {
        console.log(`\n===== 逐类型（${pickName}） =====`);
        const byType = {};
        for (const h of pick.hitsAll) {
            const k = h.x.type || '?';
            byType[k] = byType[k] || { n: 0, d: 0 };
            byType[k].n++; byType[k].d += h.dd;
        }
        for (const [k, v] of Object.entries(byType).sort((a, b) => b[1].d - a[1].d)) console.log(k.padEnd(28), 'n', v.n, 'Δ', f4(v.d));
        console.log('\n===== 命中明细（前 60） =====');
        const ALL_H = process.env.EARLY_ONLY === '1'
            ? pick.hitsAll.filter((h) => ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_rhythm_pit'].includes(h.x.type) && h.x.tf && h.x.tf.tokenAgeSec <= 30)
            : pick.hitsAll;
        for (const h of ALL_H.sort((a, b) => b.dd - a.dd).slice(0, 60)) {
            console.log(`${h.w} ${h.x.sym.padEnd(12)} ${String(h.x.type).padEnd(24)} hit@+${Math.round(h.sim.delayMs / 1000)}s price=${h.sim.price.toExponential(3)} sim=${h.sim.simPct.toFixed(1)}% act=${h.pnlPct.toFixed(1)}% age=${h.x.tf?h.x.tf.tokenAgeSec:'-'} Δ=${f4(h.dd)} cover=${h.sim.cover.toFixed(2)} drop=${h.sim.dropAtSlam.toFixed(1)} sell=${h.sim.sellBnb.toFixed(2)}B preVol=${(h.sim.volBefore||0).toFixed(2)}B share=${Number.isFinite(h.sim.slamSharePct)?h.sim.slamSharePct.toFixed(1)+'%':'-'}`);
        }
    }
    // 案源票专门查
    const src = '0xd116602cbc4febec922e9bc3f65b433c314e7777';
    console.log('\n===== 案源票 0xd116…7777 在选定规则下的命中 =====');
    for (const r of ruleRes.filter((r) => ['obs=0s sell>=0.5 top>=0.3 drop>=15% cover<0.5', 'obs=1s sell>=0.5 top>=0.3 drop>=15% cover<0.5', 'obs=2s sell>=0.5 top>=0.3 drop>=15% cover<0.5', 'obs=3s sell>=0.5 top>=0.3 drop>=15% cover<0.5'].includes(r.name))) {
        const h0 = r.hitsAll.find((h) => String(h.x.a).toLowerCase() === src);
        console.log(r.name.padEnd(50), h0 ? `hit +${Math.round(h0.sim.delayMs)}ms sim=${h0.sim.simPct.toFixed(2)}% Δ=${f4(h0.dd)} cover=${h0.sim.cover.toFixed(2)}` : 'no hit');
    }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
