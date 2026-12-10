#!/usr/bin/env node
/**
 * T313 续八：块级布林带「价格偏离中轨的离散程度均值」有没有用（2026-12-10 用户「请再帮忙增加一个算法，
 * 基于单个 block 的交易，使用布林带的算法，计算一下价格偏离中轨的离散程度均值，看看这个指标有用吗？
 * 我的预期是，[三张票] 这一类曲线不够平滑的能够被过滤出来。价格低的部分的可以考虑一定程度豁免」）。
 *
 * 只读、零 DB 零网络：输入全在本机——
 *   data/type-study/mm-rhythm/{labels-20261209,features-20261210,buy-times-20261210,fire-factors-20261210}.json
 *   logs/mmstudy-data/wss-ticks-new.jsonl.gz（新数据区 ticks 快照）
 *
 * 买点口径 = 引擎评估那一刻真正看到的序列，分两步：
 *   ① tick 集合：非尘 tick（bnb_amount >= 0.001）∧ 块时钟时刻 <= 买信号时刻（BlockClock 与回测同一个类；
 *      回测是全局一个实例标注整条回放流，这里按票喂——只在链上停顿的那一块上可能差 450ms）。
 *   ② 块末价序列：把这些 tick 按链上真序逐笔喂给真 FA（processTick），镜像它自己的「有交易的块末价链」
 *      state._tradedBlockPrices（只收可靠价：尘 / 离群 / 迟到不计）——引擎里现成的逐块价序列，
 *      tradedBlkChg5/10/20Pct 的原料。
 * 口径校验（每票对信号快照里的 fire 时刻因子）：喂进去的笔数 == sinceLaunchTrades、块数 == tradedBlkCount、
 * 末价 == currentPriceBnb。⚠早先 features-20261210.json 的买点前特征按「买点所在整秒」取，多算了同秒后续 1~2 个块。
 *
 * 一个块 = 一根 bar。各组口径全部如实打印，不做挑选：
 *   A. 字面口径（跨块）：mean_i |P_i − SMA_N(i)| / SMA_N(i)，N ∈ {5,8,10,20}
 *   B. 块内口径：每个块内部成交价围绕块内中轨（算术均值）的离散度，再对各块求均值
 *   C. 去趋势平滑度（对照）：穿越中轨占比 / 路径效率 / 线性拟合 R²（对数价 ~ 块序）/ 买点前最大回撤
 * 「价格低的豁免」两种形态都算：按块（块价 <= 发行价+x% 的块不计）/ 按票（只对买点价 > +110% 的票用）。
 *
 * 用法：node scripts/mm-shape-study/t28-block-bollinger-dispersion.cjs [--json]
 *   --json：把逐票指标与各表写到 data/type-study/mm-rhythm/t28-block-bollinger-out.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { BlockClock } = require(path.join(__dirname, '..', '..', 'src', 'trading-engine', 'core', 'block-clock.js'));
const FA = require(path.join(__dirname, '..', '..', 'src', 'services', 'FourMemeFactorAggregator.js'));

const ROOT = path.join(__dirname, '..', '..');
const MM_DIR = path.join(ROOT, 'data', 'type-study', 'mm-rhythm');
const TICKS_GZ = path.join(ROOT, 'logs', 'mmstudy-data', 'wss-ticks-new.jsonl.gz');
const DUST_BNB = 0.001; // = fourmemeWs.minTickBnb 缺省；回放尘门缺省开
const NAMED = Object.freeze({
    '0x359b20fc1dc98d285e99bb9426b3a990854d7777': '🦋',
    '0x53304d8e81149d1dd17dd9a5e27d6b79ef887777': 'HORNETS',
    '0xd4e87c84d61008343154408fe475cb5a61277777': '绷绷',
});

// ───────────────────────── 指标（纯函数） ─────────────────────────

/** A. 字面口径：mean_i |P_i − SMA_N(i)| / SMA_N(i)（%）。skip(i)=true 的块不计；一块都不剩 → null。 */
function bollMidDispersion(P, N, skip) {
    let s = 0, n = 0;
    for (let i = N - 1; i < P.length; i++) {
        let m = 0;
        for (let j = i - N + 1; j <= i; j++) m += P[j];
        m /= N;
        if (skip && skip(i)) continue;
        s += Math.abs(P[i] - m) / m; n++;
    }
    return n > 0 ? 100 * s / n : null;
}

/** B. 块内离散度（%）：kind = 'mad'（平均绝对偏离）| 'sd'（σ/中轨）| 'range'（振幅）。单笔成交的块 = 0。 */
function intraBlockDispersion(prices, kind) {
    const ps = prices;
    if (kind === 'range') return 100 * (Math.max(...ps) / Math.min(...ps) - 1);
    const m = ps.reduce((a, p) => a + p, 0) / ps.length;
    if (kind === 'mad') return 100 * ps.reduce((a, p) => a + Math.abs(p - m), 0) / ps.length / m;
    if (kind === 'sd') return 100 * Math.sqrt(ps.reduce((a, p) => a + (p - m) * (p - m), 0) / ps.length) / m;
    throw new Error(`intraBlockDispersion: 未知 kind ${kind}`);
}

/** 穿越中轨占比：SMA_N 上下穿越次数 ÷ 可评估块数（布林带原生的「来回折返」计数）。 */
function midCrossRate(P, N) {
    let n = 0, prev = 0, flips = 0;
    for (let i = N - 1; i < P.length; i++) {
        let m = 0;
        for (let j = i - N + 1; j <= i; j++) m += P[j];
        m /= N;
        const sg = Math.sign(P[i] - m);
        if (prev !== 0 && sg !== 0 && sg !== prev) flips++;
        if (sg !== 0) prev = sg;
        n++;
    }
    return n > 0 ? flips / n : null;
}

/** 路径效率：|ln 终点 − ln 起点| ÷ Σ|逐块对数位移|。单调直走 = 1，来回折返 → 小。少于 2 块 → null。 */
function pathEfficiency(P) {
    if (P.length < 2) return null;
    let path = 0;
    for (let i = 1; i < P.length; i++) path += Math.abs(Math.log(P[i]) - Math.log(P[i - 1]));
    return path > 0 ? Math.abs(Math.log(P[P.length - 1]) - Math.log(P[0])) / path : null;
}

/** 线性拟合 R²（对数价 ~ 块序）：价格不随块序走（来回折返）→ 小；单边走 → 接近 1。价格不变 / 少于 3 块 → null。 */
function linearFitR2(P) {
    const n = P.length;
    if (n < 3) return null;
    const y = P.map(Math.log);
    // 价格不变 → 无趋势可言 = 无值。按极差判而不是按方差 > 0 判：常数序列的方差因浮点误差是 1e-30 而非 0
    if (Math.max(...y) - Math.min(...y) < 1e-12) return null;
    let sx = 0, sy = 0;
    for (let i = 0; i < n; i++) { sx += i; sy += y[i]; }
    const mx = sx / n, my = sy / n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { sxy += (i - mx) * (y[i] - my); sxx += (i - mx) ** 2; syy += (y[i] - my) ** 2; }
    return syy > 0 ? (sxy * sxy) / (sxx * syy) : null;
}

/** 买点前最大回撤（块末价，%）。 */
function maxDrawdownPct(P) {
    let peak = P[0], worst = 0;
    for (const p of P) { peak = Math.max(peak, p); worst = Math.min(worst, p / peak - 1); }
    return -100 * worst;
}

// ───────────────────────── 数据口径 ─────────────────────────

/** tick 行 → 引擎喂 FA 的 tick 对象（与 BacktestEngine._loadWssTicks 同款字段）。 */
function rowToTick(row) {
    return {
        token_address: row.token_address,
        trade_type: row.trade_type,
        trader_address: row.trader_address,
        sender_address: row.sender_address || null,
        price_bnb: Number(row.price_bnb),
        bnb_amount: Number(row.bnb_amount || 0),
        token_amount: Number(row.token_amount || 0),
        block_number: row.block_number != null ? Number(row.block_number) : null,
        timestamp: Date.parse(row.block_time),
        tx_hash: row.tx_hash,
        log_index: row.log_index != null ? Number(row.log_index) : null,
        price_outlier: row.price_outlier || false,
        platform: row.platform || null,
        quote_token: row.quote_token || null,
    };
}

/** 引擎评估那一刻已喂给 FA 的 tick：链上真序、非尘、块时钟时刻 <= fireMs。 */
function asOfTicks(ticks, fireMs) {
    const arr = [...ticks].sort((a, b) => (Number(a.block_number) - Number(b.block_number)) || (Number(a.log_index) - Number(b.log_index)));
    for (const t of arr) t.timestamp = new Date(t.block_time).getTime();
    new BlockClock().annotate(arr);
    const out = [];
    for (const t of arr) {
        if (t.vt > fireMs) break; // 链上真序下块时钟单调：其后全部在买点之后
        if (!(Number(t.bnb_amount) >= DUST_BNB)) continue;
        out.push(t);
    }
    return out;
}

/** 把 as-of tick 逐笔喂给真 FA，镜像它的「有交易的块末价链」（_tradedBlockPrices 只留最近 40 块，故逐笔镜像末块）。 */
function faBlockChain(addr, ticks) {
    const fa = new FA({ fourmemeWs: { maxTrackedTokens: 4 }, maintainClassifierTracks: false }, null);
    fa.registerToken(addr, {
        createdAtMs: ticks[0].timestamp, totalSupply: 0, symbol: '', creatorAddress: null,
        platform: ticks[0].platform || null, graduationThresholdBnb: null, createTxHash: null, launchPriceBnb: null,
    });
    const chain = [];
    for (const row of ticks) {
        fa.processTick(rowToTick(row), { emitFactors: false });
        const c = fa._states.get(addr)._tradedBlockPrices;
        const last = c[c.length - 1];
        if (!chain.length || chain[chain.length - 1].blockNumber !== last.blockNumber) chain.push({ blockNumber: last.blockNumber, price: last.price });
        else chain[chain.length - 1].price = last.price;
    }
    const tradedBlockCount = fa._states.get(addr)._tradedBlockCount;
    fa._states.delete(addr);
    return { chain, tradedBlockCount };
}

function loadTokens() {
    const rd = (f) => JSON.parse(fs.readFileSync(path.join(MM_DIR, f), 'utf8'));
    const labels = rd('labels-20261209.json').items;
    const feat = new Map(rd('features-20261210.json').map((x) => [x.a.toLowerCase(), x]));
    const buys = new Map(rd('buy-times-20261210.json').items.map((x) => [x.a, x]));
    const fire = new Map(rd('fire-factors-20261210.json').items.filter((x) => x.type === 'market_maker_rhythm_pit').map((x) => [x.a, x]));
    const want = new Map(labels.map((r) => [r.a.toLowerCase(), r]));
    const buf = zlib.gunzipSync(fs.readFileSync(TICKS_GZ));
    const by = new Map();
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
        if (buf[i] !== 10) continue;
        const line = buf.toString('utf8', start, i); start = i + 1;
        if (!line) continue;
        const r = JSON.parse(line);
        const a = String(r.token_address).toLowerCase();
        if (!want.has(a)) continue;
        if (!by.has(a)) by.set(a, []);
        by.get(a).push(r);
    }
    const out = [];
    for (const [a, r] of want) {
        if (!by.has(a)) throw new Error(`快照里没有 ${r.sym} ${a} 的 ticks`);
        const b = buys.get(a), ff = fire.get(a), f = feat.get(a);
        if (!b || !ff || !f) throw new Error(`${r.sym} ${a} 缺买信号 / fire 因子 / 特征`);
        const ticks = asOfTicks(by.get(a), new Date(b.createdAt).getTime());
        const { chain, tradedBlockCount } = faBlockChain(a, ticks);
        const rawByBlk = new Map();
        for (const t of ticks) { const k = Number(t.block_number); if (!rawByBlk.has(k)) rawByBlk.set(k, []); rawByBlk.get(k).push(Number(t.price_bnb)); }
        const launch = ff.currentPriceBnb / (1 + ff.currentVsLaunchPct / 100); // 引擎口径的发行价（由 fire 时刻现价与 currentVsLaunchPct 反推）
        const P = chain.map((c) => c.price);
        out.push({
            a, sym: f.sym, label: r.label, strength: r.strength, pnl: f.pnl, tag: b.tag,
            P, // 引擎块末价链
            raw: chain.map((c) => rawByBlk.get(c.blockNumber) || [c.price]), // 各块内的全部非尘成交价（块内口径用）
            vs: P.map((p) => 100 * (p / launch - 1)), // 各块末价较发行价 %
            curVs: ff.currentVsLaunchPct,
            eng: { tradedBlkCount: ff.tradedBlkCount, sinceLaunchTrades: ff.sinceLaunchTrades, currentPriceBnb: ff.currentPriceBnb },
            fed: ticks.length, faBlocks: tradedBlockCount,
        });
    }
    return out;
}

// ───────────────────────── 统计工具 ─────────────────────────
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
/** AUC：随机取一个 pos、一个 neg，pos > neg 的概率（%）。方向已由调用方统一成「越大越不平滑」。 */
function auc(pos, neg) {
    let w = 0, t = 0;
    for (const p of pos) for (const n of neg) { t++; if (p > n) w += 1; else if (p === n) w += 0.5; }
    return t ? 100 * w / t : NaN;
}
function spearman(a, b) {
    const n = a.length;
    const rk = (arr) => { const idx = arr.map((v, i) => i).sort((p, q) => arr[p] - arr[q]); const r = new Array(n); idx.forEach((v, k) => { r[v] = k; }); return r; };
    const ra = rk(a), rb = rk(b);
    let s = 0;
    for (let i = 0; i < n; i++) s += (ra[i] - (n - 1) / 2) * (rb[i] - (n - 1) / 2);
    return s / (n * (n * n - 1) / 12);
}

// ───────────────────────── 自检 ─────────────────────────
function selfTest() {
    const near = (a, b, eps = 1e-9, msg) => { if (!(Math.abs(a - b) <= eps)) throw new Error(`自检失败：${msg} ${a} ≠ ${b}`); };
    // 字面口径：对拍朴素参考实现（几何上涨 / 折返 / 50 条确定性伪随机序列，带与不带豁免）
    const ref = (P, N, skip) => {
        let s = 0, n = 0;
        for (let i = N - 1; i < P.length; i++) {
            const w = P.slice(i - N + 1, i + 1), m = w.reduce((a, b) => a + b, 0) / N;
            if (skip && skip(i)) continue;
            s += Math.abs(P[i] - m) / m; n++;
        }
        return n > 0 ? 100 * s / n : null;
    };
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const geo = [100, 110, 121, 133.1, 146.41, 161.051, 177.1561, 194.8717];
    const zig = [100, 165, 176, 146, 113, 115, 126, 142, 143, 166, 179, 188, 171, 163, 140];
    const flatZig = [100, 110, 100, 110, 100, 110, 100, 110, 100, 110];
    const cases = [geo, zig];
    for (let k = 0; k < 50; k++) { const P = [1e-8]; for (let i = 0; i < 4 + Math.floor(rnd() * 30); i++) P.push(P[i] * (1 + (rnd() - 0.45) * 0.4)); cases.push(P); }
    for (const P of cases) for (const N of [5, 8]) for (const skip of [null, (i) => i % 3 === 0]) {
        const a = bollMidDispersion(P, N, skip), b = ref(P, N, skip);
        if (a === null || b === null) { if (a !== b) throw new Error('自检失败：空值不一致'); continue; }
        near(a, b, 1e-9 * Math.max(1, Math.abs(b)), '字面口径 ≠ 参考实现');
    }
    // 性质：完全平滑的几何上涨（每块 +10%）也有很大的「偏离中轨」——这部分偏离全部来自涨速，不是曲折
    const smoothUp = bollMidDispersion(geo, 5);
    if (!(smoothUp > 15)) throw new Error(`自检失败：平滑上涨的偏离应 >15%，实际 ${smoothUp}`);
    // 而一个原地 ±10% 来回折返的真曲折序列，偏离反而小得多 → 该指标把「涨得快」读成了「不平滑」
    if (!(bollMidDispersion(flatZig, 5) < smoothUp / 2)) throw new Error(`自检失败：原地折返的偏离应不到平滑上涨的一半，实际 ${bollMidDispersion(flatZig, 5)} vs ${smoothUp}`);
    if (bollMidDispersion([1, 2, 3], 5) !== null) throw new Error('自检失败：块数不足应返回 null');
    if (bollMidDispersion([1, 2, 3, 4, 5, 6], 5, () => true) !== null) throw new Error('自检失败：全部豁免应返回 null');
    // 块内离散度
    near(intraBlockDispersion([10, 12, 14], 'range'), 40, 1e-9, '块内振幅');
    near(intraBlockDispersion([10, 12, 14], 'mad'), 100 * (4 / 3) / 12, 1e-9, '块内平均绝对偏离');
    near(intraBlockDispersion([7], 'range'), 0, 1e-12, '单笔块振幅=0');
    // 穿越 / 效率 / R² / 回撤
    near(midCrossRate([1, 1.1, 0.9, 1.1, 0.9, 1.1, 0.9, 1.1], 2), 6 / 7, 1e-12, '逐块穿越占比=6/7（首点无前值不记穿越）');
    near(midCrossRate([1, 2, 3, 4, 5, 6, 7, 8], 2), 0, 1e-12, '单边不穿越');
    near(pathEfficiency(geo), 1, 1e-12, '单调直走效率=1');
    near(pathEfficiency([100, 200, 100, 200, 100]), 0, 1e-12, '回到原点效率=0');
    // 注意：R² 是在「对数价 ~ 块序」上算的——几何上涨才是直线（算术上涨的价在对数轴上是弯的，R² ≈ 0.9965）
    near(linearFitR2(geo), 1, 1e-10, '几何上涨 R²=1');
    if (!(linearFitR2(zig) < 0.25)) throw new Error('自检失败：折返序列 R² 应很小');
    if (!(linearFitR2(flatZig) < 0.05)) throw new Error('自检失败：原地折返 R² 应 ≈ 0');
    if (linearFitR2([100, 100, 100, 100, 100, 100]) !== null) throw new Error('自检失败：价格恒定应返回 null');
    near(maxDrawdownPct([100, 150, 120, 130]), 20, 1e-12, '最大回撤');
    near(maxDrawdownPct(geo), 0, 1e-12, '单边无回撤');
    near(auc([3, 4], [1, 2]), 100, 1e-12, 'AUC 完全分离');
    near(auc([1, 2], [3, 4]), 0, 1e-12, 'AUC 完全反向');
    near(spearman([1, 2, 3], [10, 20, 30]), 1, 1e-12, 'Spearman');
    // 数据口径：两块 + 一笔尘 + 买点之后的一个块 → as-of 2 块 3 笔；真 FA 的块链同款
    const T0 = Date.UTC(2026, 11, 5, 0, 0, 0);
    const A = '0x' + 'ab'.repeat(20);
    const mk = (blk, li, price, bnb, sec, type = 'buy') => ({ token_address: A, trade_type: type, trader_address: '0x' + 'cd'.repeat(20), block_number: blk, log_index: li, price_bnb: String(price), bnb_amount: String(bnb), token_amount: String(bnb / price), block_time: new Date(T0 + sec * 1000).toISOString(), platform: 'flap' });
    const ticks = [mk(100, 0, 1e-8, 0.2, 0), mk(100, 1, 1.1e-8, 0.3, 0), mk(100, 2, 1.2e-8, 0.0005, 0), mk(101, 0, 1.2e-8, 0.2, 1), mk(102, 0, 1.25e-8, 0.2, 2)];
    const asof = asOfTicks(ticks, T0 + 1000 + 200);
    if (asof.length !== 3) throw new Error(`自检失败：as-of 应 3 笔（尘不计、买点后的块不计），实际 ${asof.length}`);
    const { chain, tradedBlockCount } = faBlockChain(A, asof);
    if (chain.length !== 2 || tradedBlockCount !== 2 || chain[1].blockNumber !== 101) throw new Error(`自检失败：FA 块链应 2 块，实际 ${JSON.stringify(chain)}`);
    near(chain[0].price, 1.1e-8, 1e-22, '块末价 = 块内最后一笔可靠价');
    near(chain[1].price, 1.2e-8, 1e-22, '第二块末价');
    // 同块再来一笔：只更新末价、不新增块
    const one = faBlockChain(A, [mk(100, 0, 1e-8, 0.2, 0), mk(100, 1, 1.1e-8, 0.3, 0), mk(100, 2, 1.05e-8, 0.2, 0)]);
    if (one.chain.length !== 1 || one.chain[0].price !== 1.05e-8) throw new Error(`自检失败：同块多笔应只更新末价，实际 ${JSON.stringify(one.chain)}`);
}

// ───────────────────────── 报表 ─────────────────────────
function report(T) {
    const isNo = (x) => x.label === 'no', isMM = (x) => x.label === 'yes', isStrong = (x) => isMM(x) && x.strength === 'strong';
    const tag = (x, t) => t == null || x.tag === t;
    /** 一行指标：点名 3 张的不平滑分位（越靠右越不平滑）+ 分组中位 + AUC。bad(v) 把指标统一成「越大越不平滑」。 */
    const row = (name, vals, bad) => {
        const get = (pred) => [...vals.entries()].filter(([a]) => pred(T.find((y) => y.a === a))).map(([, v]) => v).filter((v) => v != null);
        const no = (t) => get((y) => isNo(y) && tag(y, t)), mm = (t) => get((y) => isMM(y) && tag(y, t));
        const all = [...vals.values()].filter((v) => v != null).map(bad);
        const named = Object.keys(NAMED).map((a) => { const v = vals.get(a); if (v == null) return '无值'; return (100 * all.filter((y) => y <= bad(v)).length / all.length).toFixed(0); }).join(' / ');
        const nulls = [...vals.values()].filter((v) => v == null).length;
        return `${name.padEnd(24)} | ${named.padEnd(16)} | ${median(get(isStrong)).toFixed(2)} / ${median(get((y) => isMM(y) && !isStrong(y))).toFixed(2)} / ${median(no(null)).toFixed(2)} | `
            + `${auc(no('w1').map(bad), mm('w1').map(bad)).toFixed(0)} / ${auc(no('w2').map(bad), mm('w2').map(bad)).toFixed(0)} / ${auc(no(null).map(bad), mm(null).map(bad)).toFixed(0)} | ${nulls}`;
    };
    const HEAD = '指标                     | 点名3张不平滑分位(🦋/HORNETS/绷绷；越靠右越不平滑) | 中位 强/弱做市/非做市 | AUC(非做市比做市更不平滑) w1 / w2 / 全体 | 无值';
    const id = (v) => v, neg = (v) => -v;
    const out = { tables: {} };

    console.log('═══ 0. 数据与口径 ═══');
    const okN = T.filter((x) => x.fed === x.eng.sinceLaunchTrades).length;
    const okP = T.filter((x) => Math.abs(x.P[x.P.length - 1] / x.eng.currentPriceBnb - 1) < 1e-6).length;
    const okB = T.filter((x) => x.faBlocks === x.eng.tradedBlkCount).length;
    const blk = T.map((x) => x.P.length), cvs = [...T].map((x) => x.curVs).sort((a, b) => a - b);
    console.log(`票数 ${T.length}（做市 ${T.filter(isMM).length} / 非做市 ${T.filter(isNo).length} / 两可 ${T.filter((x) => x.label === 'borderline').length}；w1 ${T.filter((x) => x.tag === 'w1').length} / w2 ${T.filter((x) => x.tag === 'w2').length}）`);
    console.log(`口径校验（逐票对信号快照里 fire 时刻的因子）：喂给 FA 的笔数 == sinceLaunchTrades ${okN}/109 | FA 块链块数 == tradedBlkCount ${okB}/109 | 块链末价 == currentPriceBnb ${okP}/109`);
    console.log(`买点前有交易的块数：中位 ${median(blk)}，范围 ${Math.min(...blk)} ~ ${Math.max(...blk)}；<10 块 ${blk.filter((n) => n < 10).length} 张，<20 块 ${blk.filter((n) => n < 20).length} 张`);
    console.log(`买点价较发行价：p10 ${cvs[Math.floor(T.length * 0.1)].toFixed(0)}% / 中位 ${median(T.map((x) => x.curVs)).toFixed(0)}% / p90 ${cvs[Math.floor(T.length * 0.9)].toFixed(0)}%；≤+110% 的 ${T.filter((x) => x.curVs <= 110).length} 张（其中非做市 ${T.filter((x) => x.curVs <= 110 && isNo(x)).length} 张，合计 ${T.filter((x) => x.curVs <= 110 && isNo(x)).reduce((s, x) => s + x.pnl, 0).toFixed(4)} B）`);
    for (const a of Object.keys(NAMED)) { const x = T.find((y) => y.a === a); console.log(`  ${NAMED[a]} ${a}：${x.label}${x.strength ? '/' + x.strength : ''} | ${x.tag} ${x.pnl.toFixed(4)} B | ${x.P.length} 块 | 买点价 +${x.curVs.toFixed(0)}% | 逐块环比% ${x.P.map((p, i) => (i ? (p / x.P[i - 1] - 1) * 100 : 0).toFixed(0)).join(' ')}`); }

    console.log('\n═══ 1. 字面口径（跨块布林带）：mean |块末价 − N 块中轨| / 中轨 ═══');
    console.log(HEAD);
    for (const N of [5, 8, 10, 20]) for (const [lab, from] of [['不豁免', null], ['按块豁免 ≤+50%', 50], ['按块豁免 ≤+110%', 110]]) {
        const vals = new Map(T.map((x) => [x.a, bollMidDispersion(x.P, N, from == null ? null : (i) => x.vs[i] <= from)]));
        console.log(row(`偏离中轨均值 N=${N} ${lab}`, vals, id));
        out.tables[`A_N${N}_${from == null ? 'none' : 'b' + from}`] = Object.fromEntries(vals);
    }

    console.log('\n═══ 2. 块内口径：块内成交价围绕块内中轨的离散度，对各块求均值 ═══');
    console.log(HEAD);
    for (const [name, kind, how] of [['块内平均绝对偏离 均值', 'mad', 'mean'], ['块内σ/中轨 均值', 'sd', 'mean'], ['块内振幅 均值', 'range', 'mean'], ['块内振幅 最大', 'range', 'max']]) {
        for (const [lab, from] of [['不豁免', null], ['按块豁免 ≤+50%', 50], ['按块豁免 ≤+110%', 110]]) {
            const vals = new Map(T.map((x) => {
                const v = x.raw.filter((b, i) => from == null || x.vs[i] > from).map((ps) => intraBlockDispersion(ps, kind));
                return [x.a, v.length ? (how === 'max' ? Math.max(...v) : mean(v)) : null];
            }));
            console.log(row(`${name} ${lab}`, vals, id));
            out.tables[`B_${kind}_${how}_${from == null ? 'none' : 'b' + from}`] = Object.fromEntries(vals);
        }
    }

    console.log('\n═══ 3. 去趋势平滑度（对照：同一个想法去掉趋势之后）═══');
    console.log(HEAD);
    const C = [
        ['穿越中轨占比 N=5', (P) => midCrossRate(P, 5), id], ['穿越中轨占比 N=8', (P) => midCrossRate(P, 8), id],
        ['路径效率（越低越曲折）', pathEfficiency, neg], ['线性拟合 R²（越低越曲折）', linearFitR2, neg], ['买点前最大回撤 %', maxDrawdownPct, id],
    ];
    out.tables.C = {};
    for (const [name, fn, bad] of C) for (const [lab, from] of [['不豁免', null], ['按块豁免 ≤+50%', 50]]) {
        const vals = new Map(T.map((x) => { let i0 = 0; if (from != null) { i0 = x.vs.findIndex((v) => v > from); if (i0 < 0) return [x.a, null]; } const P = x.P.slice(i0); return [x.a, fn(P)]; }));
        console.log(row(`${name} ${lab}`, vals, bad));
        out.tables.C[`${name}|${from == null ? 'none' : 'b' + from}`] = Object.fromEntries(vals);
    }
    const r2v = new Map(T.map((x) => [x.a, linearFitR2(x.P)])), effv = new Map(T.map((x) => [x.a, pathEfficiency(x.P)]));
    const nb = T.map((x) => x.P.length), r2List = T.map((x) => r2v.get(x.a)), effList = T.map((x) => effv.get(x.a));
    if (r2List.some((v) => v == null) || effList.some((v) => v == null)) throw new Error('有票的 R² / 路径效率为空（块数不足），Spearman 无法计算');
    console.log(`与「买点前块数」的 Spearman：R² ${spearman(nb, r2List).toFixed(2)} | 路径效率 ${spearman(nb, effList).toFixed(2)}（块越多、走的路越长，效率机械地越低 → 路径效率被块数混淆，不采）`);

    console.log('\n═══ 4. 当过滤门用：逐阈值看拦到谁（Δ = 被拦票盈亏取负 = 静态避损）═══');
    const sweep = (title, lines) => {
        console.log(`\n■ ${title}\n   线 | 拦(非做市/做市/强) | Δ w1 / w2 | 点名命中`);
        const res = [];
        for (const [lab, hit] of lines) {
            const w1 = hit.filter((x) => x.tag === 'w1').reduce((s, x) => s + x.pnl, 0), w2 = hit.filter((x) => x.tag === 'w2').reduce((s, x) => s + x.pnl, 0);
            const dir = -w1 > 0 && -w2 > 0 ? '两窗正' : -w1 < 0 && -w2 < 0 ? '两窗负' : '分歧';
            const named = hit.filter((x) => NAMED[x.a]).map((x) => NAMED[x.a]).join(',') || '-';
            console.log(`   ${lab.padEnd(9)} | ${String(hit.length).padStart(2)} (${hit.filter(isNo).length}/${hit.filter(isMM).length}/${hit.filter(isStrong).length}) | ${(-w1).toFixed(4)} / ${(-w2).toFixed(4)} ${dir} | ${named}`);
            res.push({ line: lab, n: hit.length, non: hit.filter(isNo).length, mm: hit.filter(isMM).length, strong: hit.filter(isStrong).length, dw1: -w1, dw2: -w2, named, tokens: hit.map((x) => x.a) });
        }
        return res;
    };
    out.sweeps = {};
    out.sweeps.r2_all = sweep('线性拟合 R²（不豁免）', [0.3, 0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8].map((t) => [`<${t}`, T.filter((x) => r2v.get(x.a) < t)]));
    out.sweeps.r2_highPrice = sweep('线性拟合 R²（按票豁免：只对买点价 > +110% 的票用）', [0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75].map((t) => [`<${t}`, T.filter((x) => x.curVs > 110 && r2v.get(x.a) < t)]));
    out.sweeps.r2_lowPrice = sweep('对照：只对低价票（≤ +110%）用 R²', [0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75].map((t) => [`<${t}`, T.filter((x) => x.curVs <= 110 && r2v.get(x.a) < t)]));
    out.sweeps.r2_blockExempt = sweep('线性拟合 R²（按块豁免：只看块价 > +50% 之后的段）', [0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map((t) => [`<${t}`, T.filter((x) => { const i0 = x.vs.findIndex((v) => v > 50); if (i0 < 0) return false; const P = x.P.slice(i0); return P.length >= 3 && linearFitR2(P) < t; })]));
    out.sweeps.eff = sweep('路径效率（不豁免；对照）', [0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6].map((t) => [`<${t}`, T.filter((x) => effv.get(x.a) < t)]));
    out.sweeps.literal = sweep('字面口径：偏离中轨均值 N=5（不豁免）', [8, 10, 12, 14, 16, 18, 20].map((t) => [`>${t}`, T.filter((x) => bollMidDispersion(x.P, 5) > t)]));
    const ir = new Map(T.map((x) => [x.a, mean(x.raw.map((ps) => intraBlockDispersion(ps, 'range')))]));
    out.sweeps.intra = sweep('块内振幅均值（不豁免）', [5, 6, 7, 8, 9, 10].map((t) => [`>${t}`, T.filter((x) => ir.get(x.a) > t)]));

    console.log('\n═══ 5. 与盈亏的相关（Spearman；已统一成「越大越不平滑」，负 = 越不平滑越亏）═══');
    const lit5 = new Map(T.map((x) => [x.a, bollMidDispersion(x.P, 5)]));
    for (const [name, vals] of [['字面偏离中轨均值 N=5', lit5], ['块内振幅均值', ir], ['路径效率（取负）', new Map(T.map((x) => [x.a, effv.get(x.a) == null ? null : -effv.get(x.a)]))], ['线性拟合 R²（取负）', new Map(T.map((x) => [x.a, r2v.get(x.a) == null ? null : -r2v.get(x.a)]))]]) {
        const sp = (t) => { const g = T.filter((x) => tag(x, t) && vals.get(x.a) != null); return spearman(g.map((x) => vals.get(x.a)), g.map((x) => x.pnl)).toFixed(2); };
        console.log(`   ${name.padEnd(22)} w1 ${sp('w1')} | w2 ${sp('w2')}`);
    }
    console.log('\nR² < 0.6 会被拦的做市标注票：' + T.filter((x) => isMM(x) && r2v.get(x.a) < 0.6).sort((a, b) => r2v.get(a.a) - r2v.get(b.a)).map((x) => `${x.sym}(${x.strength || '未标'} ${x.pnl >= 0 ? '+' : ''}${x.pnl.toFixed(4)})`).join('、'));
    return out;
}

if (require.main === module) {
    selfTest();
    const T = loadTokens();
    const out = report(T);
    if (process.argv.slice(2).includes('--json')) {
        const f = path.join(MM_DIR, 't28-block-bollinger-out.json');
        fs.writeFileSync(f, JSON.stringify({ _comment: 'T313 续八 块级布林带偏离中轨离散度研究输出（2026-12-10；买点口径=引擎 as-of，块末价链=真 FA 镜像）', tokens: T.map((x) => ({ a: x.a, sym: x.sym, label: x.label, strength: x.strength, pnl: x.pnl, tag: x.tag, nBlk: x.P.length, curVs: x.curVs })), ...out }));
        console.log(`\n已写 ${path.relative(ROOT, f)}`);
    }
}

module.exports = { bollMidDispersion, intraBlockDispersion, midCrossRate, pathEfficiency, linearFitR2, maxDrawdownPct, asOfTicks, faBlockChain, selfTest };
