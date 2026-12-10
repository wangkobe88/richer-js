#!/usr/bin/env node
/**
 * T313 续十一 续二：famous 持仓占比的全市场底率（2026-12-10）。
 *
 * 起因：7TVM 案上「买点前 famous 合计持仓 ÷ 流通 ≥ 30%」在 109 张标注集上只命中 1 张、w1 零命中——样本不够，
 * 回答不了「这种控得住吗、合适控吗」。本脚本不看我们的买点，直接问市场：**开盘后 120 秒内 famous 持仓占比
 * 达到 X% 的票，之后 5 / 30 分钟的走势，和没有 famous（或占比低）的活跃票比怎么样。**
 *
 * 只读、零 DB 零网络。数据 = 本地快照 logs/mmstudy-data/wss-ticks-new.jsonl.gz（wss_price_ticks 自 id 11267622
 * 起的整表：503,380 行 / 25,236 张票，12-05 03:19 ~ 12-08 06:48 UTC）+ wss-events-new.jsonl.gz（token_create 取
 * 创建时间与代号、graduation）。
 * 口径：钱包 = sender || trader；只喂非尘 tick（bnb_amount ≥ 0.001，与 FA 一致）；链上真序 (block_number, log_index)；
 * famous 持仓占比 = famous 名单钱包合计正净持仓 ÷ 全部钱包正净持仓合计 ×100（FA famousHoldSharePct 的分子分母；
 * 流通分母在 109 张上恒等于它——t31 3d）。名单 = 现行 config/rosters/famous-copy-wallets.json。
 * 前置对拍：109 张标注票在各自买点时刻，本脚本的占比 vs t31 输出里 FA 现算的 famousHoldCircPct，最大差必须 < 0.01。
 *
 * 局限（读表前先看）：①走势只到票在 four.meme / flap 内的最后一句 tick——毕业后 / 快照末尾之后的行情不在数据里，
 * 所以「之后最高」是下限；②没有后续成交的票按最后一句 tick 的价格计（引擎同款按成本计的话不亏，这里如实按最后价）；
 * ③「活跃票」= 前 120 秒非尘买入 ≥ 2.5 B（做市触发层的活跃度下界），筛掉绝大多数一两笔就死的票；
 *    ★占比只在累计买入达到这个门槛之后才评估——门槛之前流通盘极小，第一笔买家占比恒接近 100%，那是「早」不是「集中」。
 *
 * 用法：node scripts/mm-shape-study/t32-famous-share-market-scan.cjs [--json]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { asOfTicks } = require('./t28-block-bollinger-dispersion.cjs');

const ROOT = path.join(__dirname, '..', '..');
const MM_DIR = path.join(ROOT, 'data', 'type-study', 'mm-rhythm');
const DATA_DIR = path.join(ROOT, 'logs', 'mmstudy-data');
const DUST = 0.001;
const W_MS = 120 * 1000;                    // 早期窗：创建后 120 秒（我们的买点都在这一段）
const HORIZONS = [['m5', 5 * 60 * 1000], ['m30', 30 * 60 * 1000]];
const THRESH = [10, 15, 20, 25, 30, 35, 40, 45, 50, 60];   // 2026-12-10 续：加 40 / 45 / 50 / 60（用户问「五成以上是不是只有 7TVM」）
const ACTIVE_BUY_BNB = 2.5;                 // 活跃票：早期窗内非尘买入合计 ≥ 2.5 B

const W1_START = Date.parse('2026-12-05T11:19:00Z');   // 与两个 36h 回测窗同界
const W2_START = Date.parse('2026-12-06T23:19:00Z');

const roster = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8')).wallets.map((w) => String(w).toLowerCase()));
const walletOf = (r) => String(r.sender_address || r.trader_address || '').toLowerCase();
const isBuy = (r) => /buy/i.test(r.trade_type);
const chainCmp = (a, b) => (Number(a.block_number) - Number(b.block_number)) || ((a.log_index != null && b.log_index != null ? Number(a.log_index) - Number(b.log_index) : 0)) || (Number(a.id) - Number(b.id));

/** 逐钱包净持仓追踪器：合计正净持仓 / famous 合计正净持仓 增量维护（与 FA 的 _posNetSum / famousHoldSharePct 同分子分母） */
function makeTracker() {
    const net = new Map();
    let posSum = 0, famNet = 0;
    return {
        net,
        get posSum() { return posSum; },
        get famNet() { return famNet; },
        share() { return posSum > 0 ? famNet / posSum * 100 : 0; },
        apply(w, buy, tk) {
            if (!w) return;
            const old = net.get(w) || 0;
            const nw = old + (buy ? tk : -tk);
            net.set(w, nw);
            if (old > 0) posSum -= old;
            if (nw > 0) posSum += nw;
            if (roster.has(w)) { if (old > 0) famNet -= old; if (nw > 0) famNet += nw; }
        },
    };
}

function loadAll() {
    const gun = (f) => zlib.gunzipSync(fs.readFileSync(path.join(DATA_DIR, f)));
    // 事件：创建时间 / 代号 / 毕业
    const creates = new Map(), graduated = new Set();
    {
        const buf = gun('wss-events-new.jsonl.gz');
        let start = 0;
        for (let i = 0; i < buf.length; i++) {
            if (buf[i] !== 10) continue;
            const line = buf.toString('utf8', start, i); start = i + 1;
            if (!line) continue;
            const r = JSON.parse(line);
            const a = String(r.token_address || '').toLowerCase();
            if (r.kind === 'token_create') creates.set(a, { sym: (r.payload && r.payload.symbol) || null, createdAt: Date.parse(r.block_time) });
            else if (r.kind === 'graduation') graduated.add(a);
        }
    }
    // ticks
    const by = new Map();
    let total = 0, minTs = null, maxTs = null;
    {
        const buf = gun('wss-ticks-new.jsonl.gz');
        let start = 0;
        for (let i = 0; i < buf.length; i++) {
            if (buf[i] !== 10) continue;
            const line = buf.toString('utf8', start, i); start = i + 1;
            if (!line) continue;
            const r = JSON.parse(line);
            total++;
            const a = String(r.token_address).toLowerCase();
            if (!by.has(a)) by.set(a, []);
            by.get(a).push(r);
            const t = Date.parse(r.block_time);
            if (minTs === null || t < minTs) minTs = t;
            if (maxTs === null || t > maxTs) maxTs = t;
        }
        for (const rows of by.values()) rows.sort(chainCmp);
    }
    return { creates, graduated, by, total, minTs, maxTs };
}

/** 单票：早期窗内 famous 持仓占比的轨迹 + 结果用的价格序列 */
function analyzeToken(a, rows, create) {
    const tr = makeTracker();
    const t0 = create ? create.createdAt : Date.parse(rows[0].block_time);
    let buyBnb = 0, maxShare = 0, maxAt = null, firstFamousAt = null, actAt = null;
    const cross = {};
    const famBuy = new Map();
    const prices = [];
    let launchP = null, peakP = 0;
    for (const r of rows) {
        const bn = Number(r.bnb_amount || 0), tk = Number(r.token_amount || 0);
        if (!(bn >= DUST)) continue;
        const buy = isBuy(r), w = walletOf(r);
        tr.apply(w, buy, tk);
        const p = Number(r.price_bnb);
        if (!(p > 0)) continue;
        const t = Date.parse(r.block_time);
        prices.push({ t, p });
        if (launchP === null) launchP = p;
        if (p > peakP) peakP = p;
        const age = t - t0;
        if (age > W_MS) continue;
        if (buy) {
            buyBnb += bn;
            if (actAt === null && buyBnb >= ACTIVE_BUY_BNB) actAt = { t, p };   // 达到活跃门槛的那一刻
            if (roster.has(w)) { famBuy.set(w, (famBuy.get(w) || 0) + bn); if (firstFamousAt === null) firstFamousAt = t; }
        }
        // ★只在达到活跃门槛之后评估占比：门槛之前流通盘极小，第一笔买家（不管是谁）占比都接近 100%，那是「早」不是「集中」
        if (buyBnb < ACTIVE_BUY_BNB) continue;
        const s = tr.share();
        if (s > maxShare) { maxShare = s; maxAt = { t, p }; }
        for (const X of THRESH) if (!cross[X] && s >= X) cross[X] = { t, p, s, buyBnb };
    }
    return { a, t0, buyBnb, maxShare, maxAt, cross, famBuy, prices, launchP, peakP, firstFamousAt, actAt };
}

/** 从时刻 T（价 P）起 H 内的走势：最高 / 最低 / 末价 相对 P 的倍数 */
function outcome(prices, T, P) {
    const o = {};
    for (const [name, H] of HORIZONS) {
        let mx = P, mn = P, end = P, n = 0;
        for (const q of prices) {
            if (q.t <= T) continue;
            if (q.t > T + H) break;
            n++;
            if (q.p > mx) mx = q.p;
            if (q.p < mn) mn = q.p;
            end = q.p;
        }
        o[name] = { max: mx / P, min: mn / P, end: end / P, n };
    }
    return o;
}

const med = (arr) => { if (!arr.length) return NaN; const s = [...arr].sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (n, d) => (d ? (100 * n / d).toFixed(0) : '—');
const winOf = (t0) => (t0 < W1_START ? 'pre' : t0 < W2_START ? 'w1' : 'w2');

function statLine(items, h) {
    const ends = items.map((x) => x.out[h].end);
    return `${String(items.length).padStart(4)} 张（w1 ${items.filter((x) => x.win === 'w1').length} / w2 ${items.filter((x) => x.win === 'w2').length}）` +
        `｜末价中位 ${(med(ends) * 100).toFixed(0)}%｜末价≥买价 ${pct(ends.filter((v) => v >= 1).length, items.length)}%` +
        `｜中途跌破 −30% ${pct(items.filter((x) => x.out[h].min <= 0.7).length, items.length)}%` +
        `｜中途涨 ≥ +50% ${pct(items.filter((x) => x.out[h].max >= 1.5).length, items.length)}%` +
        `｜之后零成交 ${pct(items.filter((x) => x.out[h].n === 0).length, items.length)}%`;
}

(function main() {
    const { creates, graduated, by, total, minTs, maxTs } = loadAll();
    console.log('═══ 0. 数据 ═══');
    console.log(`  ticks ${total.toLocaleString('en-US')} 行 / ${by.size.toLocaleString('en-US')} 张票｜${new Date(minTs).toISOString()} ~ ${new Date(maxTs).toISOString()}｜token_create ${creates.size} 条｜毕业 ${graduated.size} 条｜famous 名单 ${roster.size} 址`);

    // ── 逐票 ──
    const snapStart = minTs, snapEnd = maxTs;
    const tokens = [];
    let noCreate = 0, beforeSnap = 0;
    for (const [a, rows] of by) {
        const c = creates.get(a);
        if (!c) { noCreate++; continue; }                    // 快照内没有创建事件的票：早期 ticks 不全，剔除
        if (c.createdAt < snapStart) { beforeSnap++; continue; }
        const x = analyzeToken(a, rows, c);
        if (!x.prices.length) continue;
        x.sym = c.sym; x.graduated = graduated.has(a); x.win = winOf(x.t0);
        tokens.push(x);
    }
    const active = tokens.filter((x) => x.buyBnb >= ACTIVE_BUY_BNB);
    const withFam = active.filter((x) => x.famBuy.size > 0);
    console.log(`  剔除：无创建事件 ${noCreate} 张 / 创建早于快照起点 ${beforeSnap} 张 → ${tokens.length.toLocaleString('en-US')} 张`);
    console.log(`  活跃票（前 120 秒非尘买入 ≥ ${ACTIVE_BUY_BNB} B）${active.length.toLocaleString('en-US')} 张；其中有 famous 买过 ${withFam.length} 张（w1 ${withFam.filter((x) => x.win === 'w1').length} / w2 ${withFam.filter((x) => x.win === 'w2').length} / pre ${withFam.filter((x) => x.win === 'pre').length}）`);

    // ── 前置对拍：109 张标注票买点时刻，本脚本占比 vs t31 里 FA 现算的 famousHoldCircPct ──
    console.log('\n═══ 1. 前置对拍：买点时刻的 famous 持仓占比 ≡ FA（t31 输出）═══');
    const t31 = JSON.parse(fs.readFileSync(path.join(MM_DIR, 't31-famous-out.json'), 'utf8')).tokens;
    const buys = new Map(JSON.parse(fs.readFileSync(path.join(MM_DIR, 'buy-times-20261210.json'), 'utf8')).items.map((x) => [x.a, x]));
    let maxDiff = 0, checked = 0;
    for (const x of t31) {
        const rows = by.get(x.a), b = buys.get(x.a);
        if (!rows || !b) throw new Error(`标注票不在快照或缺买点时刻：${x.sym} ${x.a}`);
        const ticks = asOfTicks(rows, new Date(b.createdAt).getTime());
        const tr = makeTracker();
        for (const r of ticks) tr.apply(walletOf(r), isBuy(r), Number(r.token_amount || 0));
        maxDiff = Math.max(maxDiff, Math.abs(tr.share() - x.hold.famousHoldCircPct));
        checked++;
    }
    console.log(`  ${checked} 张：最大差 ${maxDiff.toFixed(4)} 个百分点（应 < 0.01）`);
    if (checked !== 109 || maxDiff >= 0.01) throw new Error('口径对拍不过：本脚本的 famous 持仓占比与 FA 不一致');

    // ── 结果对象：每张票在指定时刻 T 的走势 ──
    const at = (x, T, P) => ({ ...x, T, P, out: outcome(x.prices, T, P), c30: T + 30 * 60 * 1000 <= snapEnd });
    const firstAtAge = (x) => x.actAt;   // 起算时刻 = 该票累计买入达到活跃门槛的那一刻（与各档同口径：都从「已经活跃」之后算）
    /** 创建后第 ageMs 秒（或之后的第一句非尘 tick，且不晚于早期窗）——给对照桶做「年龄对齐」用 */
    const tickAtAge = (x, ageMs) => { for (const q of x.prices) { const d = q.t - x.t0; if (d > W_MS) break; if (d >= ageMs) return q; } return null; };

    // ── 2. 按早期窗内「最高 famous 持仓占比」分档（起算 = 占比最高的那一刻）──
    console.log('\n═══ 2. 活跃票按「达标后 ~ 创建后 120 秒内 famous 持仓占比最高到过多少」分档；从占比最高的那一刻起算 30 分钟（对照 = 没有 famous 买过的活跃票，从达标那一刻起算） ═══');
    console.log('   （只统计起算后 30 分钟完整落在快照内的票）');
    const buckets = [[50, Infinity, '≥ 50%'], [45, 50, '45% ~ 50%'], [40, 45, '40% ~ 45%'], [35, 40, '35% ~ 40%'], [30, 35, '30% ~ 35%'], [25, 30, '25% ~ 30%'], [20, 25, '20% ~ 25%'], [15, 20, '15% ~ 20%'], [10, 15, '10% ~ 15%'], [0.0001, 10, '(0, 10%)'], [-1, 0.0001, '0（没有 famous 买过）']];
    const bucketRows = {};
    for (const [lo, hi, name] of buckets) {
        const sel = (lo < 0) ? active.filter((x) => x.famBuy.size === 0) : withFam.filter((x) => x.maxShare > lo && x.maxShare < hi);
        const got = [];
        for (const x of sel) {
            const q = lo < 0 ? firstAtAge(x) : x.maxAt;
            if (!q) continue;
            const o = at(x, q.t, q.p);
            if (!o.c30) continue;
            got.push(o);
        }
        bucketRows[name] = got;
        const ages = got.map((o) => (o.T - o.t0) / 1000);
        console.log(`   ${name.padEnd(18)}${statLine(got, 'm30')}｜起算时刻中位 创建后 ${med(ages).toFixed(0)} 秒｜毕业 ${got.filter((o) => o.graduated).length} 张｜5 分钟末价中位 ${(med(got.map((o) => o.out.m5.end)) * 100).toFixed(0)}%`);
    }

    // ── 3. 按窗拆开看同一张表（两窗是否同向）──
    console.log('\n═══ 3. 同上，按窗拆开（只看 30 分钟末价≥买价 的比例 / 张数）═══');
    console.log('   档                  ｜ w1：比例（张）        ｜ w2：比例（张）        ｜ w1 末价中位 / w2 末价中位');
    for (const [, , name] of buckets) {
        const g = bucketRows[name];
        const w1 = g.filter((o) => o.win === 'w1'), w2 = g.filter((o) => o.win === 'w2');
        console.log(`   ${name.padEnd(18)}｜ ${(pct(w1.filter((o) => o.out.m30.end >= 1).length, w1.length) + '%').padStart(5)}（${String(w1.length).padStart(3)}）      ｜ ${(pct(w2.filter((o) => o.out.m30.end >= 1).length, w2.length) + '%').padStart(5)}（${String(w2.length).padStart(3)}）      ｜ ${(med(w1.map((o) => o.out.m30.end)) * 100).toFixed(0)}% / ${(med(w2.map((o) => o.out.m30.end)) * 100).toFixed(0)}%`);
    }

    // ── 3b. 年龄对齐的对照：没有 famous 的活跃票，从创建后第 N 秒起算（famous 各档的起算时刻多在 30 ~ 50 秒，不对齐没法比）──
    console.log('\n═══ 3b. 对照的年龄对齐：没有 famous 买过的活跃票，从「创建后第 N 秒」起算 30 分钟 ═══');
    for (const ageS of [12, 30, 45, 60]) {
        const got = [];
        for (const x of active) {
            if (x.famBuy.size > 0) continue;
            const q = tickAtAge(x, ageS * 1000);
            if (!q) continue;
            const o = at(x, q.t, q.p);
            if (o.c30) got.push(o);
        }
        console.log(`   创建后第 ${String(ageS).padStart(2)} 秒：${statLine(got, 'm30')}`);
    }

    // ── 3c. 起算时刻统一成「达标那一刻」：只看「达标后占比到过多少」和结果有没有关系（去掉「从占比最高那一刻起算」这个选择效应）──
    console.log('\n═══ 3c. 起算时刻统一成「达标那一刻」，只看 famous 占比到过多少和结果的关系（30 分钟）═══');
    for (const [lo, hi, name] of buckets) {
        const sel = (lo < 0) ? active.filter((x) => x.famBuy.size === 0) : withFam.filter((x) => x.maxShare > lo && x.maxShare < hi);
        const got = [];
        for (const x of sel) {
            if (!x.actAt) continue;
            const o = at(x, x.actAt.t, x.actAt.p);
            if (o.c30) got.push(o);
        }
        console.log(`   ${name.padEnd(18)}${statLine(got, 'm30')}`);
    }
    // 合并档 + 按窗（两窗是否同向）
    console.log('   合并档（同一口径）：');
    for (const [lo, name] of [[20, '到过 ≥ 20%'], [30, '到过 ≥ 30%'], [40, '到过 ≥ 40%'], [45, '到过 ≥ 45%'], [50, '到过 ≥ 50%'], [0.0001, '有 famous 买过（任意占比）']]) {
        const sel = withFam.filter((x) => x.maxShare >= lo);
        const got = [];
        for (const x of sel) { if (!x.actAt) continue; const o = at(x, x.actAt.t, x.actAt.p); if (o.c30) got.push(o); }
        const w1 = got.filter((o) => o.win === 'w1'), w2 = got.filter((o) => o.win === 'w2');
        console.log(`   ${name.padEnd(18)}${statLine(got, 'm30')}｜w1 末价≥起算价 ${pct(w1.filter((o) => o.out.m30.end >= 1).length, w1.length)}%（${w1.length}）中途跌破 −30% ${pct(w1.filter((o) => o.out.m30.min <= 0.7).length, w1.length)}% 涨 ≥ +50% ${pct(w1.filter((o) => o.out.m30.max >= 1.5).length, w1.length)}%｜w2 ${pct(w2.filter((o) => o.out.m30.end >= 1).length, w2.length)}%（${w2.length}）${pct(w2.filter((o) => o.out.m30.min <= 0.7).length, w2.length)}% ${pct(w2.filter((o) => o.out.m30.max >= 1.5).length, w2.length)}%`);
    }
    {
        const got = [];
        for (const x of active) { if (x.famBuy.size > 0 || !x.actAt) continue; const o = at(x, x.actAt.t, x.actAt.p); if (o.c30) got.push(o); }
        const w1 = got.filter((o) => o.win === 'w1'), w2 = got.filter((o) => o.win === 'w2');
        console.log(`   ${'对照：没有 famous 买过'.padEnd(16)}${statLine(got, 'm30')}｜w1 末价≥起算价 ${pct(w1.filter((o) => o.out.m30.end >= 1).length, w1.length)}%（${w1.length}）中途跌破 −30% ${pct(w1.filter((o) => o.out.m30.min <= 0.7).length, w1.length)}% 涨 ≥ +50% ${pct(w1.filter((o) => o.out.m30.max >= 1.5).length, w1.length)}%｜w2 ${pct(w2.filter((o) => o.out.m30.end >= 1).length, w2.length)}%（${w2.length}）${pct(w2.filter((o) => o.out.m30.min <= 0.7).length, w2.length)}% ${pct(w2.filter((o) => o.out.m30.max >= 1.5).length, w2.length)}%`);
    }

    // ── 4. 「一上到 X% 就算」：首次触及 X 的那一刻起算 ──
    console.log('\n═══ 4. 活跃票里达标后 ~ 创建后 120 秒内 famous 持仓占比「首次触及 X%」的那一刻起算 30 分钟 ═══');
    for (const X of THRESH) {
        const got = [];
        for (const x of withFam) {
            const c = x.cross[X];
            if (!c) continue;
            const o = at(x, c.t, c.p);
            if (o.c30) got.push(o);
        }
        console.log(`   首次 ≥ ${String(X).padStart(2)}%：${statLine(got, 'm30')}`);
    }

    // ── 5. 同一段里的赢家和输家长什么样（≥ 20% 的票逐张列）──
    console.log('\n═══ 5. 达标后 famous 持仓占比到过 ≥ 20% 的活跃票逐张（按最高占比降序）═══');
    console.log('   代号 | 地址 | 窗 | 最高占比 | 那一刻创建后秒数 | 前 120 秒买入 | 起算后 30 分钟：最高 / 最低 / 末价（倍数）| 毕业 | famous 钱包（前 120 秒买入额）');
    const hi = withFam.filter((x) => x.maxShare >= 20).sort((p, q) => q.maxShare - p.maxShare);
    for (const x of hi) {
        const o = at(x, x.maxAt.t, x.maxAt.p);
        const fw = [...x.famBuy.entries()].sort((p, q) => q[1] - p[1]).map(([w, b]) => `${w.slice(0, 10)}… ${b.toFixed(2)}B`).join('、');
        console.log(`   ${String(x.sym).slice(0, 14).padEnd(14)} | ${x.a} | ${x.win} | ${x.maxShare.toFixed(2).padStart(6)}% | ${((x.maxAt.t - x.t0) / 1000).toFixed(1).padStart(6)}s | ${x.buyBnb.toFixed(2).padStart(6)} B | ${o.out.m30.max.toFixed(2)} / ${o.out.m30.min.toFixed(2)} / ${o.out.m30.end.toFixed(2)}${o.c30 ? '' : '（30 分钟不完整）'} | ${x.graduated ? '是' : '否'} | ${fw}`);
    }

    // ── 6. 按 famous 钱包看：谁买的票后来怎么样 ──
    console.log('\n═══ 6. 按 famous 钱包看（活跃票，前 120 秒内买过；每张票从达标那一刻起算 30 分钟）═══');
    const perWallet = new Map();
    for (const x of active) {
        const q = firstAtAge(x);
        if (!q) continue;
        const o = at(x, q.t, q.p);
        if (!o.c30) continue;
        for (const [w] of x.famBuy) {
            if (!perWallet.has(w)) perWallet.set(w, []);
            perWallet.get(w).push(o);
        }
    }
    const wrows = [...perWallet.entries()].map(([w, g]) => ({ w, n: g.length, up: g.filter((o) => o.out.m30.end >= 1).length, medEnd: med(g.map((o) => o.out.m30.end)), dump: g.filter((o) => o.out.m30.min <= 0.7).length })).sort((p, q) => q.n - p.n);
    console.log(`   有买过的 famous 钱包 ${wrows.length} / ${roster.size} 址；票数 ≥ 3 的：`);
    for (const r of wrows.filter((r) => r.n >= 3)) console.log(`   ${r.w}｜${String(r.n).padStart(3)} 张｜末价≥买价 ${pct(r.up, r.n)}%｜末价中位 ${(r.medEnd * 100).toFixed(0)}%｜中途跌破 −30% ${pct(r.dump, r.n)}%`);

    if (process.argv.includes('--json')) {
        const f = path.join(MM_DIR, 't32-famous-share-market-out.json');
        fs.writeFileSync(f, JSON.stringify({ _comment: 'T313 续十一 续二 famous 持仓占比全市场底率（2026-12-10）：活跃票（前 120 秒非尘买入 ≥ 2.5 B）按前 120 秒内 famous 持仓占比分档，结果 = 从占比最高那一刻起 5 / 30 分钟的最高 / 最低 / 末价倍数', params: { DUST, W_MS, ACTIVE_BUY_BNB, roster: roster.size, snapStart: new Date(snapStart).toISOString(), snapEnd: new Date(snapEnd).toISOString() }, tokens: withFam.map((x) => ({ a: x.a, sym: x.sym, win: x.win, t0: new Date(x.t0).toISOString(), buyBnb: x.buyBnb, maxShare: x.maxShare, maxAt: x.maxAt && { ageSec: (x.maxAt.t - x.t0) / 1000, p: x.maxAt.p }, outMax: x.maxAt ? outcome(x.prices, x.maxAt.t, x.maxAt.p) : null, crossAges: Object.fromEntries(THRESH.filter((X) => x.cross[X]).map((X) => [X, (x.cross[X].t - x.t0) / 1000])), famBuy: [...x.famBuy.entries()], graduated: x.graduated, peakVsLaunch: x.launchP ? x.peakP / x.launchP : null })) }));
        console.log(`\n已写 ${path.relative(ROOT, f)}`);
    }
})();
