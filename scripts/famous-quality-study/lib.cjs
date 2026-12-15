#!/usr/bin/env node
/**
 * famous 两个课题的公共库（182 跑；DB 取数显式调用才加载，纯函数部分零 DB 零网络）。
 *
 *   课题一：做市臂上 famous 的质量——哪些 famous 更好、哪些不太好（01 / 02 / 04）
 *   课题二：famous 已经把大持仓基本卖出 → 卖出冻结（famous_hold）该不该放行（03 / 05）
 *
 * 数据源与口径（踩过的坑，改之前先读）：
 *   - ticks：四个时间窗的回测装载缓存（BacktestTickCache，<工作树>/data/tick-cache/backtest/win-*，
 *     fourmeme / flap 各一文件，窗口内全部票的全量行）——与回测同源、零 DB；金狗 190 集合票从 case_ticks 按 token 取。
 *   - 钱包口径 = sender_address || trader_address（引擎 FA 同款）；尘 tick（bnb_amount < 0.001）引擎不喂 FA，这里一律剔除。
 *   - 持仓 = 池内买卖 tick 的净持仓（不跟踪普通转账：钱包把筹码转走 / 别处拿到筹码再卖，池内 tick 看不到）。
 *   - 链上真序 = (block_number, log_index)；block_time 只有整秒。
 *   - 价格：tick 的 price_bnb 是 BNB 计价；回测虚拟成交与信号留痕的 price 是「美元价」（BNB 数 ÷ token 数）。
 *     tick 价只用**比值**（涨幅），不与成交行留痕价直接相乘。
 *   - 名单 = 工作树里的现行 config/rosters/famous-copy-wallets.json（v17；四个窗口的基线回测都在 v17 之后跑）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const ROOT = path.join(__dirname, '..', '..');
const DUST = 0.001; // 引擎尘线：collector 不喂 < minTickBnb 的行，FA 看不到
const CACHE_ROOT = process.env.FQS_TICK_CACHE || path.join(ROOT, 'data', 'tick-cache', 'backtest'); // 本工作树自己的回测装载缓存（首次跑 01 / 02 / 03 或 A/B 时由回测引擎落盘）
const OUT_DIR = process.env.FQS_OUT || path.join(ROOT, 'logs', 'famous-study');

/** 四个主测时间窗（与现行 PT163/FP83 四窗基线同窗） */
const WINDOWS = Object.freeze({
    w1: { dir: 'win-20261205t031914000z_20261207t000000000z', start: '2026-12-05T03:19:14Z', end: '2026-12-07T00:00:00Z' },
    w2: { dir: 'win-20261207t000000000z_20261208t160000000z', start: '2026-12-07T00:00:00Z', end: '2026-12-08T16:00:00Z' },
    w3: { dir: 'win-20261210t002555000z_20261212t043000000z', start: '2026-12-10T00:25:55Z', end: '2026-12-12T04:30:00Z' },
    w4: { dir: 'win-20261212t043000000z_20261214t000000000z', start: '2026-12-12T04:30:00Z', end: '2026-12-14T00:00:00Z' },
});

/** 现行基线实验（引用前与记忆 current-baseline-experiments 对一遍） */
const BASELINES = Object.freeze({
    w1: 'e3dd7b72-4cd0-4508-b592-f2214748d241',
    w2: '09bac035-00d3-4822-83fb-637823d8d423',
    w3: '2f53059e-4508-45d8-854f-6973248a597d',
    w4: '0d9ae38a-6df7-47a4-901d-c57ae4255ce0', // t313x38-w4-base2（PT163/FP83/主包 v122；记忆里的 068306e0 已不在库，2026-12-14 查库确认）
    gd190: '180dc898-6697-4d9e-b4b7-d64c57b1f249',
});

const FAMOUS = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8')).wallets.map((w) => String(w).toLowerCase()));
const FAMOUS_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8')).version;

const MM_TYPE = 'market_maker_regular_pit';

// ── tick 归一化 ──
/** 缓存行 / DB 行 → 内部 tick（全部字段数值化；尘 tick 保留、由 buildTimeline 剔） */
function normTick(r) {
    const p = Number(r.price_bnb);
    return {
        t: Date.parse(r.block_time), p, bn: Number(r.bnb_amount || 0), tk: Number(r.token_amount || 0),
        buy: /buy/i.test(r.trade_type), w: String(r.sender_address || r.trader_address || '').toLowerCase(),
        b: r.block_number != null ? Number(r.block_number) : 0, li: r.log_index != null ? Number(r.log_index) : -1,
        ok: !r.price_outlier && p > 0, usd: r.price_usd != null ? Number(r.price_usd) : null, plat: r.platform || null,
    };
}
const chainCmp = (x, y) => x.b - y.b || x.li - y.li || x.t - y.t;

/** 单票时间线：T=非尘 tick（链上真序）、rel=其中可靠价行（非 outlier）、fam=famous 钱包事件 */
function buildTimeline(a, rows) {
    const T = [];
    for (const r of rows) { const k = normTick(r); if (k.bn >= DUST) T.push(k); }
    T.sort(chainCmp);
    const rel = [];
    const fam = new Map();
    for (let i = 0; i < T.length; i++) {
        const k = T[i];
        if (k.ok) rel.push({ t: k.t, p: k.p, i });
        if (FAMOUS.has(k.w)) {
            let e = fam.get(k.w);
            if (!e) { e = []; fam.set(k.w, e); }
            e.push({ i, t: k.t, buy: k.buy, tk: k.tk, bn: k.bn, p: k.p });
        }
    }
    return { a, T, rel, fam, t0: T.length ? T[0].t : null };
}

// ── 价格查询（rel 按链上真序，时间单调不减）──
function _lastLe(rel, t) { let lo = 0, hi = rel.length - 1, j = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (rel[m].t <= t) { j = m; lo = m + 1; } else hi = m - 1; } return j; }
function _firstGe(rel, t) { let lo = 0, hi = rel.length - 1, j = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (rel[m].t >= t) { j = m; hi = m - 1; } else lo = m + 1; } return j; }
/** 时刻 t（含）之前最后一笔可靠价 */
function lastRelAt(tl, t) { const j = _lastLe(tl.rel, t); return j < 0 ? null : tl.rel[j].p; }
/** 时刻 t（含）之后第一笔可靠价 */
function firstRelAfter(tl, t) { const j = _firstGe(tl.rel, t); return j < 0 ? null : tl.rel[j].p; }
/** (t0, t1] 内可靠价最大值 */
function maxRelBetween(tl, t0, t1) {
    let j = _firstGe(tl.rel, t0), mx = null;
    for (; j < tl.rel.length; j++) { const r = tl.rel[j]; if (r.t <= t0) continue; if (r.t > t1) break; if (mx == null || r.p > mx) mx = r.p; }
    return mx;
}
/** 触发句定位：整秒 T 里哪一句 tick 之后的「最新可靠价 ÷ 基准价」最接近引擎留痕浮盈（profit%）；返回该句在 T 里的下标 */
function locateTriggerTick(tl, Tsec, baseP, profit) {
    let best = -1, bestD = Infinity;
    let lastOkP = null;
    for (let i = 0; i < tl.T.length; i++) {
        const k = tl.T[i];
        if (k.t < Tsec) { if (k.ok) lastOkP = k.p; continue; }
        if (k.t >= Tsec + 1000) break;
        if (k.ok) lastOkP = k.p;
        if (lastOkP == null || !(baseP > 0) || profit == null) continue;
        const d = Math.abs((lastOkP / baseP - 1) * 100 - profit);
        if (d < bestD) { bestD = d; best = i; }
    }
    return { idx: best, diff: Number.isFinite(bestD) ? bestD : null };
}

// ── famous 钱包前缀（事件数组上缓存）──
function famousPrefix(evts) {
    if (evts._pre) return evts._pre;
    const n = evts.length;
    const net = new Float64Array(n), posCost = new Float64Array(n), peak = new Float64Array(n);
    const buyBn = new Float64Array(n), sellBn = new Float64Array(n), avgCost = new Float64Array(n);
    const buyTkA = new Float64Array(n), sellTkA = new Float64Array(n);
    let bt = 0, st = 0, bb = 0, sb = 0, pk = 0;
    for (let j = 0; j < n; j++) {
        const e = evts[j];
        if (e.buy) { bt += e.tk; bb += e.bn; } else { st += e.tk; sb += e.bn; }
        const netT = Math.max(0, bt - st), ac = bt > 0 ? bb / bt : 0, pc = netT * ac;
        if (pc > pk) pk = pc;
        net[j] = netT; buyBn[j] = bb; sellBn[j] = sb; avgCost[j] = ac; posCost[j] = pc; peak[j] = pk; buyTkA[j] = bt; sellTkA[j] = st;
    }
    evts._pre = { net, posCost, peak, buyBn, sellBn, avgCost, buyTk: buyTkA, sellTk: sellTkA };
    return evts._pre;
}
function _lastEvtIdx(evts, pred) { let lo = 0, hi = evts.length - 1, j = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (pred(evts[m])) { j = m; lo = m + 1; } else hi = m - 1; } return j; }
/** as-of 某一句 tick（下标 k，含）之后该 famous 钱包在本票上的状态 */
function walletStateAtIdx(evts, k) {
    const j = _lastEvtIdx(evts, (e) => e.i <= k);
    return j < 0 ? null : _stateFromPrefix(evts, j);
}
/** as-of 某时刻（含）之后该 famous 钱包在本票上的状态 */
function walletStateAtTime(evts, t) {
    const j = _lastEvtIdx(evts, (e) => e.t <= t);
    return j < 0 ? null : _stateFromPrefix(evts, j);
}
function _stateFromPrefix(evts, j) {
    const P = famousPrefix(evts);
    const firstBuy = evts.find((e) => e.buy);
    return {
        buyBn: P.buyBn[j], sellBn: P.sellBn[j], buyTk: P.buyTk[j], sellTk: P.sellTk[j], netTk: P.net[j],
        avgCost: P.avgCost[j], posCost: P.posCost[j], peak: P.peak[j], firstBuyT: firstBuy ? firstBuy.t : null,
        peakTk: (() => { let m = 0; for (let x = 0; x <= j; x++) if (P.net[x] > m) m = P.net[x]; return m; })(),
    };
}
/**
 * as-of 一组 famous 钱包在本票上的「大持仓剩余比」。
 * 大持仓 = 截至此刻「持仓成本（净持仓 × 平均价）的运行峰值」≥ line 的钱包；
 * R = Σ 这些钱包此刻的净持仓 token ÷ 它们各自运行峰值净持仓 token 之和（1=一点没卖，0=全卖完）。
 * 另给 BNB 成本口径：RB = Σ 此刻持仓成本 ÷ Σ 峰值持仓成本。
 * @returns {{R:number|null, RB:number|null, n:number, peakTkSum:number, netTkSum:number, peakCostSum:number, posCostSum:number, bigWallets:string[]}}
 */
function groupUnwind(states, line) {
    const big = [];
    for (const s of states) if (s.peak >= line && s.peakTk > 0) big.push(s);
    if (!big.length) return { R: null, RB: null, n: 0, peakTkSum: 0, netTkSum: 0, peakCostSum: 0, posCostSum: 0, bigWallets: [] };
    let pk = 0, nt = 0, pc = 0, po = 0;
    for (const s of big) { pk += s.peakTk; nt += s.netTk; pc += s.peak; po += s.posCost; }
    return { R: nt / pk, RB: pc > 0 ? po / pc : null, n: big.length, peakTkSum: pk, netTkSum: nt, peakCostSum: pc, posCostSum: po, bigWallets: big.map((s) => s.w) };
}

// ── 大户追踪器（T318 续候选的研究参考实现；零 DB、零墙钟；只认非尘 tick、链上序喂入）──
/**
 * 「价格处于高位时，确定哪些钱包是大户；大户开始跑了 / 离场程度超过阈值 → 放行卖出锁定、甚至尽快卖出」
 * （2026-12-15 用户提案）的 as-of 口径。不依赖任何名单：大户 = 此刻持仓按现价折算 ≥ 线（BNB）的钱包。
 *
 * 三个读数（线 V ∈ lines，缺省 0.3 / 0.5 / 1.0 / 2.0 B）：
 *   lines[V]  全程口径离场程度：曾有过「峰值持仓 × 现价 ≥ V」的钱包，exit = 1 − Σ净持仓 ÷ Σ峰值持仓
 *             （T318 大持仓剩余比的同款算法、换成全市场钱包；卖光的也在内）
 *   recent[V] 近窗口径离场程度：只看近 recentMs（缺省 300s）内「持仓 × 现价 ≥ V」成立过的钱包——每个钱包一次
 *             「大户经历」的基准 = 这段经历里的最大净持仓，exit = 1 − Σ净持仓 ÷ Σ基准；卖到 ≤20% 基准之后再
 *             重新当上大户 = 新一段经历（基准重置）。避免很早就离场的人被现价抬进「大户」污染读数
 *   flow[V]   大户卖出流：卖出前一刻持仓 × 现价 ≥ V 的卖出，近 30s / 60s 卖出额（BNB）与卖出钱包数
 *   recent/cur/flow 的占比版（键 s2 / s5 = 净持仓 ÷ Σ正净持仓 ≥ 2% / 5%）：按「占在场筹码的比例」定义大户——
 *             占比线的「当上大户」在买入当场与快照时刻判定（价格抬升带来的占比变化只在快照时刻看到）
 *   cur[V]    此刻大户：人数与持仓市值（BNB）
 *   off       池外筹码卖出：累计卖出超过累计买入（净持仓转负）且单笔 ≥ offPoolMinBnb 的卖出，近 60s 合计
 *             （筹码经转账分发、池内 tick 看不到其买入——wallet-identity-relayer-blind-spot 的第二种成因）
 */
class BigHolderTracker {
    constructor(opts = {}) {
        this.lines = (opts.lines || [0.3, 0.5, 1.0, 2.0]).slice().sort((a, b) => a - b);
        this.shareLines = (opts.shareLines || [0.02, 0.05]).slice().sort((a, b) => a - b);   // 占比线：净持仓 ÷ Σ正净持仓
        this.nL = this.lines.length + this.shareLines.length;
        this.posNet = 0;         // Σ正净持仓（占比分母）
        this.recentMs = opts.recentMs != null ? opts.recentMs : 300000;
        this.flowWinMs = opts.flowWinMs != null ? opts.flowWinMs : 60000;
        this.offPoolMinBnb = opts.offPoolMinBnb != null ? opts.offPoolMinBnb : 0.1;
        this.w = new Map();        // wallet → {net, pk, q, st[]}
        this.unqual = [];          // 尚未入线的有持仓钱包（峰值持仓 × 现价还没到过最小线）
        this.qual = [];            // 入过线的钱包（峰值持仓 × 现价到过最小线）
        this.maxUnqualPk = 0;
        this.flow = [];            // [{t, bn, w, i}] 大户卖出（i=命中的线下标；一笔可命中多条线）
        this.off = [];             // [{t, bn}] 池外筹码卖出
    }
    /** 喂一笔 tick：t=时刻 ms，price=该笔的成交价（BNB） */
    apply(t, wallet, isBuy, tk, bn, price) {
        let s = this.w.get(wallet);
        if (!s) { s = { net: 0, pk: 0, q: false, st: null }; this.w.set(wallet, s); this.unqual.push(wallet); }
        const before = s.net;
        s.net += isBuy ? tk : -tk;
        this.posNet += (s.net > 0 ? s.net : 0) - (before > 0 ? before : 0);
        if (s.net > s.pk) { s.pk = s.net; if (!s.q && s.pk > this.maxUnqualPk) this.maxUnqualPk = s.pk; }
        const nB = this.lines.length, nL = this.nL;
        // 「当上大户」判定（买入当场；不等快照：两次快照之间买进又砸光的大户也要算进来）——立刻开一段「大户经历」
        const val = s.net * price, share = this.posNet > 0 ? s.net / this.posNet : 0;
        if (val >= this.lines[0] || share >= this.shareLines[0]) {
            if (!s.st) s.st = new Array(nL);
            for (let i = 0; i < nB; i++) { if (val < this.lines[i]) break; this._openSpell(s, i, t, s.net); }
            for (let j = 0; j < this.shareLines.length; j++) { if (share < this.shareLines[j]) break; this._openSpell(s, nB + j, t, s.net); }
        }
        if (isBuy || !(bn > 0) || !(price > 0)) return;
        if (before > 0) {
            const val2 = before * price, share2 = this.posNet > 0 ? before / this.posNet : 0;
            for (let i = 0; i < nB; i++) if (val2 >= this.lines[i]) this.flow.push({ t, bn, w: wallet, i });
            for (let j = 0; j < this.shareLines.length; j++) if (share2 >= this.shareLines[j]) this.flow.push({ t, bn, w: wallet, i: nB + j });
        }
        if (s.net < 0 && bn >= this.offPoolMinBnb) this.off.push({ t, bn });
    }
    /** 开一段「大户经历」（或延续当前这段：基准取这段里的最大净持仓；卖到 ≤20% 后重新当上大户=新一段） */
    _openSpell(s, i, t, net) {
        let st = s.st[i];
        if (!st) st = s.st[i] = { qAt: t, base: net, reset: false };
        else { if (st.reset) { st.base = net; st.reset = false; } else if (net > st.base) st.base = net; st.qAt = t; }
    }
    /** 入线扫描：只在「未入线钱包的最大峰值 × 现价 ≥ 最小线」时才扫（否则不可能有人新入线） */
    _refreshQual(price) {
        const byVal = this.maxUnqualPk * price >= this.lines[0];
        const byShare = this.posNet > 0 && this.maxUnqualPk / this.posNet >= this.shareLines[0];
        if (!byVal && !byShare) return;
        const keep = []; let mx = 0;
        for (const name of this.unqual) {
            const s = this.w.get(name);
            if (s.pk * price >= this.lines[0] || (this.posNet > 0 && s.pk / this.posNet >= this.shareLines[0])) { s.q = true; this.qual.push(name); }
            else { keep.push(name); if (s.pk > mx) mx = s.pk; }
        }
        this.unqual = keep; this.maxUnqualPk = mx;
    }
    /** as-of 读数：now=时刻 ms，price=现价（BNB） */
    snapshot(now, price) {
        this._refreshQual(price);
        const cut = now - this.flowWinMs;
        let f0 = 0; while (f0 < this.flow.length && this.flow[f0].t < cut) f0++;
        if (f0) this.flow.splice(0, f0);
        let o0 = 0; while (o0 < this.off.length && this.off[o0].t < cut) o0++;
        if (o0) this.off.splice(0, o0);
        const nB = this.lines.length, nL = this.nL;
        const A = this.lines.map(() => ({ n: 0, pk: 0, net: 0 }));
        const B = this.lines.map(() => ({ n: 0, base: 0, net: 0 }));
        const C = this.lines.map(() => ({ n: 0, val: 0 }));
        const S = this.shareLines.map(() => ({ n: 0, base: 0, net: 0, cur: 0, val: 0 }));
        for (const name of this.qual) {
            const s = this.w.get(name);
            const net = s.net > 0 ? s.net : 0;
            const val = net * price;
            const share = this.posNet > 0 ? net / this.posNet : 0;
            if (!s.st) s.st = new Array(nL);
            for (let i = 0; i < nB; i++) {
                const V = this.lines[i];
                if (s.pk * price >= V) { A[i].n++; A[i].pk += s.pk; A[i].net += net; }
                if (val >= V) { C[i].n++; C[i].val += val; this._openSpell(s, i, now, net); }
                else { const st = s.st[i]; if (st && st.base > 0 && net <= 0.2 * st.base) st.reset = true; }
                const st = s.st[i];
                if (st && st.qAt >= now - this.recentMs && st.base > 0) { B[i].n++; B[i].base += st.base; B[i].net += Math.min(net, st.base); }
            }
            for (let j = 0; j < this.shareLines.length; j++) {
                if (share >= this.shareLines[j]) { S[j].cur++; S[j].val += val; this._openSpell(s, nB + j, now, net); }
                else { const st = s.st[nB + j]; if (st && st.base > 0 && net <= 0.2 * st.base) st.reset = true; }
                const st = s.st[nB + j];
                if (st && st.qAt >= now - this.recentMs && st.base > 0) { S[j].n++; S[j].base += st.base; S[j].net += Math.min(net, st.base); }
            }
        }
        const out = { lines: {}, recent: {}, flow: {}, cur: {}, off: { bnb60: 0, n60: 0 } };
        for (const e of this.off) { out.off.bnb60 += e.bn; out.off.n60++; }
        const cut30 = now - 30000;
        const flowOf = (idx) => { let b60 = 0, b30 = 0; const s60 = new Set(), s30 = new Set(); for (const e of this.flow) { if (e.i !== idx) continue; b60 += e.bn; s60.add(e.w); if (e.t >= cut30) { b30 += e.bn; s30.add(e.w); } } return { bnb60: b60, n60: s60.size, bnb30: b30, n30: s30.size }; };
        for (let i = 0; i < nB; i++) {
            const V = String(this.lines[i]);
            out.lines[V] = { n: A[i].n, exit: A[i].n > 0 ? 1 - A[i].net / A[i].pk : null, remainVal: A[i].net * price };
            out.recent[V] = { n: B[i].n, exit: B[i].n > 0 ? 1 - B[i].net / B[i].base : null };
            out.cur[V] = { n: C[i].n, val: C[i].val };
            out.flow[V] = flowOf(i);
        }
        this.shareLines.forEach((sh, j) => {
            const key = 's' + Math.round(sh * 100);
            out.recent[key] = { n: S[j].n, exit: S[j].n > 0 ? 1 - S[j].net / S[j].base : null };
            out.cur[key] = { n: S[j].cur, val: S[j].val };
            out.flow[key] = flowOf(nB + j);
        });
        return out;
    }
}

// ── 峰值大户追踪器（2026-12-15 用户提案的研究参考实现；零 DB、零墙钟；只认非尘 tick、链上序喂入）──
/**
 * 「在价格最高点确定哪些钱包是大户 / 早期买入大户，在那个时间点计算它们持仓比例，然后看这个持仓比例在
 * 随后的 ticks 中降低到了多少」（2026-12-15）。事前口径：最高点 = 截至此刻的运行最高价（不用未来信息）；
 * 每创新高（逐秒采样的秒收盘价）就重新锚定一次——峰值时刻的大户名单与持仓基数随之重置。
 *
 * 读数（sample() 每秒调用一次；price=该秒最后一笔可靠价）：
 *   lines[V]  峰值时刻「净持仓 × 峰值价 ≥ V」的钱包：n 人数 / B 峰值时刻合计持仓（token）/
 *             D = 1 − 此刻合计持仓 ÷ B（他们相对峰值时刻卖掉了多少）/ S、S0 = 此刻、峰值时刻占在场筹码比例
 *             ne / De  其中「早期买入大户」（首买价 ≤ 峰值价 × earlyK）的人数与卖掉比例
 *   share[s]  峰值时刻「净持仓 ÷ Σ正净持仓 ≥ s」的同款读数
 *   top[K]    峰值时刻持仓最大的 K 个钱包（K=1 / 3）的卖掉比例
 *   peak / peakAt / dd（距峰值回撤）/ sincePeakSec
 */
class PeakCohortTracker {
    constructor(opts = {}) {
        this.lines = (opts.lines || [0.5, 1.0]).slice().sort((a, b) => a - b);
        this.shareLines = (opts.shareLines || [0.03]).slice().sort((a, b) => a - b);
        this.earlyK = opts.earlyK != null ? opts.earlyK : 0.5;
        this.topKs = opts.topKs || [1, 3];
        this.nVal = this.lines.length; this.nSh = this.shareLines.length; this.nTop = this.topKs.length;
        this.nL = this.nVal + this.nSh + this.nTop;
        this.w = new Map(); this.unqual = []; this.qual = []; this.maxUnqualPk = 0; this.posNet = 0;
        this.peak = 0; this.peakAt = null; this.anchors = null;
    }
    apply(t, wallet, isBuy, tk, bn, price) {
        let s = this.w.get(wallet);
        if (!s) { s = { net: 0, pk: 0, fbp: null, q: false, m: null }; this.w.set(wallet, s); this.unqual.push(wallet); }
        const before = s.net;
        s.net += isBuy ? tk : -tk;
        this.posNet += (s.net > 0 ? s.net : 0) - (before > 0 ? before : 0);
        if (isBuy && s.fbp == null && price > 0) s.fbp = price;
        if (s.net > s.pk) { s.pk = s.net; if (!s.q && s.pk > this.maxUnqualPk) this.maxUnqualPk = s.pk; }
        if (!this.anchors || before === s.net || !s.m) return;
        const d = (s.net > 0 ? s.net : 0) - (before > 0 ? before : 0);
        if (d === 0) return;
        for (let l = 0; l < this.nL; l++) { const f = s.m[l]; if (!f) continue; this.anchors[l].sum += d; if (f === 2) this.anchors[l].sumE += d; }
    }
    _refreshQual(price) {
        const byVal = this.maxUnqualPk * price >= this.lines[0];
        const byShare = this.posNet > 0 && this.maxUnqualPk / this.posNet >= this.shareLines[0];
        if (!byVal && !byShare) return;
        const keep = []; let mx = 0;
        for (const name of this.unqual) {
            const s = this.w.get(name);
            if (s.pk * price >= this.lines[0] || (this.posNet > 0 && s.pk / this.posNet >= this.shareLines[0])) { s.q = true; this.qual.push(name); }
            else { keep.push(name); if (s.pk > mx) mx = s.pk; }
        }
        this.unqual = keep; this.maxUnqualPk = mx;
    }
    /** 创新高 → 重新锚定：按峰值价重定各线下的大户名单与持仓基数 */
    _reanchor(price, now) {
        if (this.anchors) for (const A of this.anchors) for (const name of A.members) { const m = this.w.get(name).m; if (m) m.fill(0); }
        const mk = () => ({ members: [], B: 0, sum: 0, ce: 0, Be: 0, sumE: 0, S0: 0 });
        const anchors = []; for (let l = 0; l < this.nL; l++) anchors.push(mk());
        const earlyPx = this.earlyK * price;
        let top = [];   // [net, name] 最大的几个
        for (const name of this.qual) {
            const s = this.w.get(name); const net = s.net > 0 ? s.net : 0; if (net <= 0) continue;
            if (!s.m) s.m = new Int8Array(this.nL);
            for (let i = 0; i < this.nVal; i++) { if (net * price < this.lines[i]) break; const A = anchors[i]; const e = s.fbp != null && s.fbp <= earlyPx; A.members.push(name); A.B += net; A.sum += net; if (e) { A.ce++; A.Be += net; A.sumE += net; } s.m[i] = e ? 2 : 1; }
            for (let j = 0; j < this.nSh; j++) { if (net / this.posNet < this.shareLines[j]) break; const A = anchors[this.nVal + j]; const e = s.fbp != null && s.fbp <= earlyPx; A.members.push(name); A.B += net; A.sum += net; if (e) { A.ce++; A.Be += net; A.sumE += net; } s.m[this.nVal + j] = e ? 2 : 1; }
            top.push([net, name]);
        }
        top.sort((a, b) => b[0] - a[0]);
        for (let k = 0; k < this.nTop; k++) { const A = anchors[this.nVal + this.nSh + k]; for (let i = 0; i < Math.min(this.topKs[k], top.length); i++) { const name = top[i][1], s = this.w.get(name); if (!s.m) s.m = new Int8Array(this.nL); const e = s.fbp != null && s.fbp <= earlyPx; A.members.push(name); A.B += top[i][0]; A.sum += top[i][0]; if (e) { A.ce++; A.Be += top[i][0]; A.sumE += top[i][0]; } s.m[this.nVal + this.nSh + k] = e ? 2 : 1; } }
        for (const A of anchors) A.S0 = this.posNet > 0 ? A.B / this.posNet : 0;
        this.anchors = anchors;
    }
    sample(now, price) {
        this._refreshQual(price);
        if (!(price > 0)) return null;
        if (price > this.peak) { this.peak = price; this.peakAt = now; this._reanchor(price, now); }
        if (!this.anchors) return null;
        const rd = (A) => (A && A.B > 0 ? { n: A.members.length, D: 1 - A.sum / A.B, S: this.posNet > 0 ? A.sum / this.posNet : 0, S0: A.S0, ne: A.ce, De: A.ce > 0 ? 1 - A.sumE / A.Be : null } : { n: 0, D: null, S: 0, S0: 0, ne: 0, De: null });
        const out = { peak: this.peak, peakAt: this.peakAt, dd: 1 - price / this.peak, sincePeakSec: (now - this.peakAt) / 1000, lines: {}, share: {}, top: {} };
        this.lines.forEach((V, i) => { out.lines[String(V)] = rd(this.anchors[i]); });
        this.shareLines.forEach((sh, j) => { out.share['s' + Math.round(sh * 100)] = rd(this.anchors[this.nVal + j]); });
        this.topKs.forEach((k, i) => { out.top['top' + k] = rd(this.anchors[this.nVal + this.nSh + i]); });
        return out;
    }
}

// ── 缓存读取 ──
async function readCacheFile(file, onRow) {
    const gz = fs.createReadStream(file).pipe(zlib.createGunzip());
    const rl = readline.createInterface({ input: gz, crlfDelay: Infinity });
    for await (const line of rl) { if (!line) continue; onRow(JSON.parse(line)); }
}
/** 读一个窗口的全部 ticks → Map(token → 原始行)。keep(token) 为假丢弃。 */
async function loadWindowRows(win, keep) {
    const W = WINDOWS[win];
    const by = new Map();
    let n = 0;
    for (const plat of ['fourmeme', 'flap']) {
        const f = path.join(CACHE_ROOT, W.dir, `${plat}.jsonl.gz`);
        if (!fs.existsSync(f)) throw new Error(`缓存缺失：${f}`);
        await readCacheFile(f, (r) => {
            const a = String(r.token_address).toLowerCase();
            if (keep && !keep(a)) return;
            let arr = by.get(a);
            if (!arr) { arr = []; by.set(a, arr); }
            arr.push(r);
            n++;
        });
    }
    return { by, n };
}
/** 取「需要的票」在四窗缓存里的时间线（Map token → timeline）。四窗都没有的票不在返回里。 */
async function loadTimelines(needSet) {
    const need = new Set([...needSet].map((a) => String(a).toLowerCase()));
    const tl = new Map();
    for (const win of Object.keys(WINDOWS)) {
        const { by, n } = await loadWindowRows(win, (a) => need.has(a));
        for (const [a, rows] of by) tl.set(a, buildTimeline(a, rows));
        if (process.env.FQS_VERBOSE) console.error(`  [ticks] ${win}: ${n} 行 / ${by.size} 票`);
    }
    return tl;
}

// ── DB ──
let _db = null;
function getDb() {
    if (_db) return _db;
    require('dotenv').config({ path: path.join(ROOT, 'config/.env') });
    const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
    _db = dbManager.getClient();
    return _db;
}
async function fetchAll(mk, cap = 400000) {
    const db = getDb();
    const out = [];
    let cur = null;
    for (;;) {
        let q = mk(db);
        if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        out.push(...data);
        if (data.length < 1000) break;
        if (out.length >= cap) throw new Error(`fetchAll 超上限 ${cap}`);
        cur = data[data.length - 1].id;
    }
    return out;
}
/** 金狗集合票的 ticks（case_ticks，按 token 等值 + id keyset；列与 wss_price_ticks 同名） */
async function fetchCaseTicks(collectionId, token) {
    const db = getDb();
    const out = [];
    let cur = null;
    for (;;) {
        let q = db.from('case_ticks').select('id,token_address,trade_type,trader_address,sender_address,price_bnb,price_usd,bnb_amount,token_amount,block_number,block_time,tx_hash,log_index,price_outlier,platform,quote_token')
            .eq('collection_id', collectionId).eq('token_address', token);
        if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(5000);
        if (error) throw new Error('case_ticks: ' + error.message);
        if (!data || !data.length) break;
        out.push(...data);
        if (data.length < 5000) break;
        cur = data[data.length - 1].id;
    }
    return out;
}

// ── 小工具 ──
const isBuyTrade = (t) => t.trade_direction === 'buy' || t.trade_direction === 'BUY';
const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
const pct = (x, n = 100) => (x == null ? null : +(x * 100).toFixed(n === 100 ? 2 : n));
const median = (arr) => { const a = arr.filter((x) => x != null && Number.isFinite(x)).sort((x, y) => x - y); if (!a.length) return null; const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const mean = (arr) => { const a = arr.filter((x) => x != null && Number.isFinite(x)); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; };
const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const r3 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e3) / 1e3);
const r6 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1e6) / 1e6);
const sgn = (x, n = 4) => (x == null ? '—' : (x >= 0 ? '+' : '') + x.toFixed(n));
function ensureOutDir() { fs.mkdirSync(OUT_DIR, { recursive: true }); }
function saveJson(name, obj) { ensureOutDir(); const f = path.join(OUT_DIR, name); fs.writeFileSync(f, JSON.stringify(obj)); return f; }
function loadJson(name) { return JSON.parse(fs.readFileSync(path.join(OUT_DIR, name), 'utf8')); }
const short = (w) => String(w).slice(0, 6) + '…' + String(w).slice(-4);
/** 回合划分（FIFO 摊卖出；与 scripts/tmp-round-pnl.cjs attributeRounds 同算法，另带回合的买入行 / 卖出摊到） */
function roundsOf(trades) {
    const sorted = [...trades].sort((a, b) => (Date.parse(a.created_at) - Date.parse(b.created_at)) || String(a.id).localeCompare(String(b.id)));
    const queue = [], rounds = [];
    let spent = 0, received = 0;
    for (const t of sorted) {
        if (isBuyTrade(t)) {
            const out = Number(t.output_amount || 0), cost = Number(t.input_amount || 0);
            if (!(out > 0)) continue;
            const r = { buy: t, cost, tokens: out, received: 0, soldCost: 0, remainingCost: 0, pnl: 0, roiPct: 0, sells: [] };
            rounds.push(r); queue.push({ tokens: out, cost, round: r }); spent += cost;
        } else {
            let need = Number(t.input_amount || 0); const bnb = Number(t.output_amount || 0);
            const seg = []; let left = need;
            for (let i = 0; i < queue.length && left > 0; i++) { const b = queue[i]; const take = Math.min(left, b.tokens); if (take > 0) { seg.push({ b, take }); left -= take; } }
            const total = seg.reduce((s, x) => s + x.take, 0);
            if (total <= 0) { received += bnb; continue; }
            for (const { b, take } of seg) {
                const unit = b.cost / b.tokens, tc = unit * take;
                b.tokens -= take; b.cost -= tc;
                b.round.received += bnb * (take / total); b.round.soldCost += tc;
                b.round.sells.push({ trade: t, tokens: take, bnb: bnb * (take / total) });
            }
            received += bnb;
            while (queue.length && queue[0].tokens <= 1e-11) queue.shift();
        }
    }
    for (const r of rounds) { r.remainingCost = Math.max(0, r.cost - r.soldCost); r.pnl = r.received + r.remainingCost - r.cost; r.roiPct = r.cost > 0 ? (r.pnl / r.cost) * 100 : 0; }
    const remainingCost = queue.reduce((s, b) => s + b.cost, 0);
    return { rounds, tokenPnl: received + remainingCost - spent, spent, received, remainingCost };
}

module.exports = {
    ROOT, path, DUST, CACHE_ROOT, OUT_DIR, WINDOWS, BASELINES, FAMOUS, FAMOUS_VERSION, MM_TYPE,
    normTick, chainCmp, buildTimeline, lastRelAt, firstRelAfter, maxRelBetween, locateTriggerTick,
    famousPrefix, walletStateAtIdx, walletStateAtTime, groupUnwind,
    loadWindowRows, loadTimelines, getDb, fetchAll, fetchCaseTicks,
    BigHolderTracker,
    PeakCohortTracker,
    isBuyTrade, engineOk, median, mean, pct, r3, r4, r6, sgn, ensureOutDir, saveJson, loadJson, short, roundsOf,
};
