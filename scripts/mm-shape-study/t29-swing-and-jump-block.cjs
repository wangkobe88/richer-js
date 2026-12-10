#!/usr/bin/env node
/**
 * T313 续九：两种「不平滑」的具体识别方法（2026-12-10 用户：「🦋 是真的来回大幅折返……有具体的方法吗？」
 * 「HORNETS 和 绷绷 是一根大买单块突然拉起……这个也给一个识别的方法，我来 review 具体命中的情况」）。
 *
 * 只读、零 DB 零网络。口径沿用 t28（引擎评估买点那一刻真正看到的序列：非尘 tick ∧ 块时钟 ≤ 买信号时刻，
 * 块末价序列 = 真 FA 的 _tradedBlockPrices 镜像；逐票校验三项见 t28）。
 *
 *   方法 A「来回折返」：块末价序列上做 zigzag（反转阈值 X%），数下跌腿条数——价格从上一个高点回落 ≥ X%
 *             记一条折返腿；买点正处在一条下跌腿里（已回落 ≥ X% 且未回升 X%）也算一条。
 *             规则：折返腿条数 >= n。
 *   方法 B「突拉块」：买点前买入额最大的那个块，若 ① 买额 >= 其余有买入的块的买额中位数 × K（「一根」）
 *             且 ② 该块涨幅（块末价 / 上一块末价 − 1）>= X%（「突然拉起」）→ 命中。首块（开盘块）缺省不充当突拉块。
 *
 * 用法：node scripts/mm-shape-study/t29-swing-and-jump-block.cjs [--json]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { asOfTicks, faBlockChain } = require('./t28-block-bollinger-dispersion.cjs');

const ROOT = path.join(__dirname, '..', '..');
const MM_DIR = path.join(ROOT, 'data', 'type-study', 'mm-rhythm');
const TICKS_GZ = path.join(ROOT, 'logs', 'mmstudy-data', 'wss-ticks-new.jsonl.gz');
const NAMED = Object.freeze({
    '0x359b20fc1dc98d285e99bb9426b3a990854d7777': '🦋',
    '0x53304d8e81149d1dd17dd9a5e27d6b79ef887777': 'HORNETS',
    '0xd4e87c84d61008343154408fe475cb5a61277777': '绷绷',
});

// ───────────────────────── 纯函数 ─────────────────────────

/**
 * 事件驱动 zigzag：价格从当前极值反向走 >= thr 记一条腿并翻转方向。
 * 返回 { down: [{fromIdx, toIdx, depth, done}], up: [{fromIdx, toIdx, size, done}], dir }。
 * depth = 1 − 腿末价 / 腿起价。done=false = 买点落在这条腿里（未反转确认）——下跌腿此时已回落 >= thr，照算一条。
 */
function zigzagLegs(P, thr) {
    if (!(thr > 0 && thr < 1)) throw new Error(`zigzagLegs: thr 须在 (0,1)，实际 ${thr}`);
    const down = [], up = [];
    if (P.length < 2) return { down, up, dir: 0 };
    let dir = 0, pivot = P[0], ext = P[0], pivotIdx = 0, extIdx = 0;
    for (let i = 1; i < P.length; i++) {
        const p = P[i];
        if (dir === 0) {
            if (p >= pivot * (1 + thr)) { dir = 1; ext = p; extIdx = i; }
            else if (p <= pivot * (1 - thr)) { dir = -1; ext = p; extIdx = i; }
            continue;
        }
        if (dir === 1) {
            if (p > ext) { ext = p; extIdx = i; }
            else if (p <= ext * (1 - thr)) {
                up.push({ fromIdx: pivotIdx, toIdx: extIdx, size: ext / pivot - 1, done: true });
                dir = -1; pivot = ext; pivotIdx = extIdx; ext = p; extIdx = i;
            }
        } else if (p < ext) { ext = p; extIdx = i; }
        else if (p >= ext * (1 + thr)) {
            down.push({ fromIdx: pivotIdx, toIdx: extIdx, depth: 1 - ext / pivot, done: true });
            dir = 1; pivot = ext; pivotIdx = extIdx; ext = p; extIdx = i;
        }
    }
    if (dir === 1) up.push({ fromIdx: pivotIdx, toIdx: extIdx, size: ext / pivot - 1, done: false });
    else if (dir === -1) down.push({ fromIdx: pivotIdx, toIdx: extIdx, depth: 1 - ext / pivot, done: false });
    return { down, up, dir };
}

/** 标注文字（做市·强 / 做市·弱 / 做市 / 非做市 / 两可） */
const lab = (x) => x.label === 'yes' ? `做市${x.strength ? '·' + ({ strong: '强', weak: '弱', unconventional: '非主流' }[x.strength] || x.strength) : ''}` : x.label === 'no' ? '非做市' : '两可';
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

/**
 * 方法 B：突拉块。blocks = [{ p, buy }] 按块序（p=块末价）；step0 = 首块末价较发行价的涨幅（首块充当突拉块时用）。
 * 返回 null（不足 2 块或无买入）或 { idx, last, buy, ratio, share, step, otherStepMed, stepRatio, afterDrawdown, afterChange, isFirst }。
 */
function jumpBlock(blocks, step0) {
    const n = blocks.length;
    if (n < 2) return null;
    const step = blocks.map((b, i) => i === 0 ? (step0 == null ? null : step0) : b.p / blocks[i - 1].p - 1);
    for (const b of blocks) if (!(b.p > 0)) throw new Error('jumpBlock: 块末价须为正');
    // 缺省：首块（开盘块）不充当突拉块——它是开盘本身；首块买入额全场最大时另记 firstIsMax
    let idx = -1; // 买额并列最大时取最靠前的那块
    for (let i = 1; i < n; i++) if (blocks[i].buy > 0 && (idx < 0 || blocks[i].buy > blocks[idx].buy)) idx = i;
    const firstIsMax = blocks[0].buy > 0 && (idx < 0 || blocks[0].buy > blocks[idx].buy);
    if (idx < 0) return { none: true, firstIsMax };
    const totalBuy = blocks.reduce((s, b) => s + b.buy, 0);
    const othersBuy = blocks.filter((b, i) => i !== idx && b.buy > 0).map((b) => b.buy);
    const med = median(othersBuy);
    const ratio = med > 0 ? blocks[idx].buy / med : Infinity;
    const otherSteps = step.filter((s, i) => i >= 1 && i !== idx && s != null).map(Math.abs);
    const otherStepMed = median(otherSteps);
    const after = blocks.slice(idx + 1).map((b) => b.p / blocks[idx].p - 1);
    return {
        idx, last: idx === n - 1, isFirst: false, firstIsMax,
        buy: blocks[idx].buy, ratio, share: totalBuy > 0 ? blocks[idx].buy / totalBuy : null,
        buyN: blocks[idx].buyN == null ? null : blocks[idx].buyN, // 该块买入笔数（review 用）
        intra: blocks[idx].intra == null ? null : blocks[idx].intra, // 该块块内振幅（最高/最低 − 1，review 用）
        step: step[idx], otherStepMed, stepRatio: otherStepMed > 0 ? step[idx] / otherStepMed : Infinity,
        afterDrawdown: after.length ? Math.min(0, ...after) : null, // 突拉块之后、买点之前的最大回撤（相对突拉块末价）
        afterChange: after.length ? after[after.length - 1] : null, // 突拉块末价 → 买点价
    };
}

// ───────────────────────── 自检 ─────────────────────────
function selfTest() {
    const near = (a, b, eps = 1e-12, msg) => { if (!(Math.abs(a - b) <= eps)) throw new Error(`自检失败：${msg} ${a} ≠ ${b}`); };
    // 单边上涨：没有下跌腿
    const up = [100, 110, 121, 133, 146, 161, 177];
    let z = zigzagLegs(up, 0.15);
    if (z.down.length !== 0 || z.up.length !== 1 || z.up[0].done !== false) throw new Error('自检失败：单边上涨应 0 条下跌腿 + 1 条未走完的上涨腿');
    // 🦋 的形状（块末价相对首块）：上→回落 36%→回升→回落 25%→回升 = 2 条下跌腿
    const bf = [100, 165, 176.4, 145.8, 112.7, 115.3, 125.9, 141.7, 143.4, 166.3, 179.0, 187.8, 170.8, 162.8, 140.5, 144.2, 144.5, 148.2, 148.5, 195.8, 212.9, 194.0, 208.0];
    z = zigzagLegs(bf, 0.15);
    if (z.down.length !== 2) throw new Error(`自检失败：🦋 形状应 2 条下跌腿，实际 ${JSON.stringify(z.down)}`);
    near(z.down[0].depth, 1 - 112.7 / 176.4, 1e-12, '第一条折返腿深度');
    near(z.down[1].depth, 1 - 140.5 / 187.8, 1e-12, '第二条折返腿深度');
    if (z.down[0].fromIdx !== 2 || z.down[0].toIdx !== 4 || z.down[1].fromIdx !== 11 || z.down[1].toIdx !== 14) throw new Error('自检失败：折返腿起止块序');
    if (zigzagLegs(bf, 0.30).down.length !== 1) throw new Error('自检失败：阈值 30% 应只剩 1 条');
    // 买点正处在下跌腿里：7GACHA 尾部形状（…377 → 338 → 256 → 276）= 1 条未走完的下跌腿，深度 32%
    z = zigzagLegs([139.1, 144.1, 144.3, 130.3, 127.3, 157.8, 151.2, 303.3, 326.6, 343.6, 377.3, 338.4, 256.5, 276.3], 0.15);
    if (z.down.length !== 1 || z.down[0].done !== false || z.dir !== -1) throw new Error(`自检失败：买点在下跌腿里应记 1 条未走完的下跌腿，实际 ${JSON.stringify(z.down)}`);
    near(z.down[0].depth, 1 - 256.5 / 377.3, 1e-12, '未走完下跌腿深度');
    // 每条下跌腿深度必然 >= 阈值（未走完的那条也是）：随机序列暴力核对
    let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let k = 0; k < 2000; k++) {
        const P = [1e-8]; for (let i = 0; i < 5 + Math.floor(rnd() * 40); i++) P.push(P[i] * (1 + (rnd() - 0.47) * 0.5));
        const thr = [0.1, 0.15, 0.2][k % 3];
        const r = zigzagLegs(P, thr);
        for (const d of r.down) if (!(d.depth >= thr - 1e-12) || P[d.toIdx] >= P[d.fromIdx]) throw new Error(`自检失败：下跌腿深度 ${d.depth} < 阈值 ${thr}`);
        for (const u of r.up) if (!(u.size >= thr - 1e-12)) throw new Error(`自检失败：上涨腿幅度 ${u.size} < 阈值 ${thr}`);
    }
    // 方法 B：HORNETS 形状——末块买额 1.30、其余 0.90 0.22 0.25 0.15 0.19 0.49（中位 0.235）→ 5.53 倍；涨幅 35%
    let j = jumpBlock([{ p: 1.124, buy: 0.90 }, { p: 1.159, buy: 0.22 }, { p: 1.241, buy: 0.25 }, { p: 1.292, buy: 0.15 }, { p: 1.357, buy: 0.19 }, { p: 1.274, buy: 0 }, { p: 1.447, buy: 0.49 }, { p: 1.955, buy: 1.30 }], 0.124);
    if (j.idx !== 7 || j.last !== true) throw new Error('自检失败：突拉块应是末块');
    near(j.ratio, 1.30 / 0.235, 1e-9, '突拉块买额 / 其余中位');
    near(j.step, 1.955 / 1.447 - 1, 1e-12, '突拉块涨幅');
    near(j.share, 1.30 / 3.50, 1e-12, '突拉块买额占比');
    // 绷绷 形状：第 9 块（下标 8）突拉，其后回撤 −9.2%，到买点 +9.9%
    // 突拉块末价 133.5；其后 146.1 → 149.7 → 130.1（跌破突拉块末价）→ 139.3
    const bb = [100, 95.4, 97.7, 99.1, 101.4, 98.9, 96.6, 87.7, 133.5, 146.1, 149.7, 130.1, 139.3].map((p) => ({ p, buy: 0.1 }));
    bb[0].buy = 0.60; bb[8].buy = 1.90; bb[9].buy = 0.46; bb[10].buy = 0.12; bb[11].buy = 0; bb[12].buy = 0.12;
    j = jumpBlock(bb, 0.048);
    if (j.idx !== 8 || j.last !== false) throw new Error('自检失败：绷绷 突拉块应是下标 8');
    near(j.step, 133.5 / 87.7 - 1, 1e-12, '绷绷 突拉块涨幅');
    near(j.afterDrawdown, 130.1 / 133.5 - 1, 1e-12, '突拉后最大回撤');
    near(j.afterChange, 139.3 / 133.5 - 1, 1e-12, '突拉块末价到买点');
    // 首块不充当突拉块
    j = jumpBlock([{ p: 1.3, buy: 2.0 }, { p: 1.32, buy: 0.1 }, { p: 1.33, buy: 0.1 }], 0.3);
    if (j.idx !== 1 || j.firstIsMax !== true) throw new Error('自检失败：首块买额最大时应另记 firstIsMax 且不选首块');
    // 全程无买入（首块之外）→ none
    j = jumpBlock([{ p: 1.1, buy: 0.5 }, { p: 1.0, buy: 0 }], 0.1);
    if (j.none !== true) throw new Error('自检失败：首块之外无买入应返回 none');
}

// ───────────────────────── 装载 ─────────────────────────
function loadTokens() {
    const rd = (f) => JSON.parse(fs.readFileSync(path.join(MM_DIR, f), 'utf8'));
    const labels = rd('labels-20261209.json').items;
    const feat = new Map(rd('features-20261210.json').map((x) => [x.a.toLowerCase(), x]));
    const buys = new Map(rd('buy-times-20261210.json').items.map((x) => [x.a, x]));
    const fire = new Map(rd('fire-factors-20261210.json').items.filter((x) => x.type === 'market_maker_rhythm_pit').map((x) => [x.a, x]));
    const want = new Map(labels.map((r) => [r.a.toLowerCase(), r]));
    const buf = require('zlib').gunzipSync(fs.readFileSync(TICKS_GZ));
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
        const b = buys.get(a), ff = fire.get(a), f = feat.get(a);
        if (!by.has(a) || !b || !ff || !f) throw new Error(`${r.sym} ${a} 缺数据`);
        const ticks = asOfTicks(by.get(a), new Date(b.createdAt).getTime());
        const { chain } = faBlockChain(a, ticks);
        const buyByBlk = new Map(), buyNByBlk = new Map(), pxByBlk = new Map();
        for (const t of ticks) {
            const k = Number(t.block_number), bn = Number(t.bnb_amount), px = Number(t.price_bnb);
            if (!pxByBlk.has(k)) pxByBlk.set(k, []);
            pxByBlk.get(k).push(px);
            if (!/buy/i.test(t.trade_type)) continue;
            buyByBlk.set(k, (buyByBlk.get(k) || 0) + bn);
            buyNByBlk.set(k, (buyNByBlk.get(k) || 0) + 1);
        }
        const launch = ff.currentPriceBnb / (1 + ff.currentVsLaunchPct / 100);
        const P = chain.map((c) => c.price);
        const blocks = chain.map((c) => {
            const px = pxByBlk.get(c.blockNumber) || [c.price];
            return { p: c.price, buy: buyByBlk.get(c.blockNumber) || 0, buyN: buyNByBlk.get(c.blockNumber) || 0, intra: Math.max(...px) / Math.min(...px) - 1 };
        });
        out.push({
            a, sym: f.sym, label: r.label, strength: r.strength, pnl: f.pnl, tag: b.tag,
            P, blocks, curVs: ff.currentVsLaunchPct,
            step0: P[0] / launch - 1,
            fed: ticks.length, engTrades: ff.sinceLaunchTrades, engBlocks: ff.tradedBlkCount,
        });
    }
    for (const x of out) if (x.fed !== x.engTrades || x.P.length !== x.engBlocks) throw new Error(`${x.sym} ${x.a} 口径校验失败`);
    return out;
}

// ───────────────────────── 报表 ─────────────────────────
function report(T) {
    const isNo = (x) => x.label === 'no', isMM = (x) => x.label === 'yes', isStrong = (x) => isMM(x) && x.strength === 'strong';
    const named = (x) => NAMED[x.a] ? `【点名 ${NAMED[x.a]}】` : '';
    const sum = (arr, t) => arr.filter((x) => x.tag === t).reduce((s, x) => s + x.pnl, 0);
    const line = (hit) => { const w1 = -sum(hit, 'w1'), w2 = -sum(hit, 'w2'); return `${String(hit.length).padStart(2)} (${hit.filter(isNo).length}/${hit.filter(isMM).length}/${hit.filter(isStrong).length}) | ${(hit.length ? `${w1 >= 0 ? '+' : ''}${w1.toFixed(4)} / ${w2 >= 0 ? '+' : ''}${w2.toFixed(4)} ${w1 > 0 && w2 > 0 ? '两窗正' : w1 < 0 && w2 < 0 ? '两窗负' : '分歧'}` : '—').padEnd(26)} | ${hit.filter((x) => NAMED[x.a]).map((x) => NAMED[x.a]).join(',') || '-'}`; };
    const out = {};

    for (const x of T) {
        x.legs = {};
        for (const X of [10, 15, 20, 25]) { const z = zigzagLegs(x.P, X / 100); x.legs[X] = { n: z.down.length, depths: z.down.map((d) => +(-100 * d.depth).toFixed(1)), inDown: z.dir === -1 }; }
        x.jump = jumpBlock(x.blocks, x.step0);
    }

    console.log('═══ 方法 A「来回折返」：zigzag 下跌腿条数 ═══');
    console.log('条数分布（行=阈值 X%，列=条数 0 / 1 / 2 / ≥3）：');
    for (const X of [10, 15, 20, 25]) {
        const c = [0, 0, 0, 0]; for (const x of T) c[Math.min(3, x.legs[X].n)]++;
        const by = (f, k) => T.filter((x) => f(x) && x.legs[X].n === k).length;
        console.log(`   X=${String(X).padStart(2)}%：全体 ${c.join(' / ')}  ｜ 强做市 ${[0, 1, 2, 3].map(k => by(isStrong, k)).join(' / ')}  ｜ 非做市 ${[0, 1, 2, 3].map(k => by(isNo, k)).join(' / ')}`);
    }
    console.log('\n规则「折返腿条数 >= n」的命中（拦 非做市/做市/强 | Δ w1 / w2 | 点名）：');
    out.A = {};
    for (const X of [10, 15, 20, 25]) for (const n of [1, 2, 3]) {
        const hit = T.filter((x) => x.legs[X].n >= n);
        out.A[`X${X}_n${n}`] = hit.map((x) => x.a);
        console.log(`   X=${String(X).padStart(2)}% 条数>=${n}：${line(hit)}`);
    }
    // 同一条数下再加深度条件：至少两条腿深度 >= D
    console.log('\n加深度条件「至少 2 条腿各深 >= D」（X 固定 10%，按腿的实际深度筛）：');
    out.A2 = {};
    for (const D of [15, 20, 25, 30]) {
        const z = T.map((x) => ({ x, n: zigzagLegs(x.P, 0.10).down.filter((d) => d.depth >= D / 100 - 1e-12).length }));
        const hit = z.filter((y) => y.n >= 2).map((y) => y.x);
        out.A2[`D${D}`] = hit.map((x) => x.a);
        console.log(`   D=${String(D).padStart(2)}%：${line(hit)}`);
    }

    console.log('\n═══ 方法 B「突拉块」：买额最大的块（首块除外）买额 >= 其余中位 × K 且 涨幅 >= X% ═══');
    console.log('每格：命中数(非做市/做市/强) Δw1 / Δw2（被拦票盈亏取负）');
    out.B = {};
    for (const K of [3, 5, 8, 12]) {
        const cells = [];
        for (const X of [20, 25, 30, 40]) {
            const hit = T.filter((x) => x.jump && !x.jump.none && x.jump.ratio >= K && x.jump.step >= X / 100);
            out.B[`K${K}_X${X}`] = hit.map((x) => x.a);
            const w1 = -sum(hit, 'w1'), w2 = -sum(hit, 'w2');
            cells.push(`${String(hit.length).padStart(2)}(${hit.filter(isNo).length}/${hit.filter(isMM).length}/${hit.filter(isStrong).length}) ${w1 >= 0 ? '+' : ''}${w1.toFixed(2)}/${w2 >= 0 ? '+' : ''}${w2.toFixed(2)}`.padEnd(24));
        }
        console.log(`   K=${String(K).padStart(2)}：${cells.join(' | ')}`);
    }
    const jb = T.filter((x) => x.jump && !x.jump.none);
    console.log(`\n可评估 ${jb.length}/109；买额最大的块就是首块（开盘块）的 ${T.filter((x) => x.jump && x.jump.firstIsMax).length} 张（首块缺省不充当突拉块）；首块之外无买入 ${T.filter((x) => x.jump && x.jump.none).length} 张`);
    console.log('缺省 B（K=5、X=25%）按形态拆分：');
    {
        const d = T.filter((x) => x.jump && !x.jump.none && x.jump.ratio >= 5 && x.jump.step >= 0.25);
        const part = (name, arr) => console.log(`   ${name.padEnd(30)} ${line(arr)}`);
        part('突拉块 = 买点所在块', d.filter((x) => x.jump.last));
        part('突拉块在买点之前', d.filter((x) => !x.jump.last));
        part('  └ 突拉后回落 ≥10% 才到买点', d.filter((x) => !x.jump.last && x.jump.afterDrawdown <= -0.10));
        part('  └ 突拉后基本不回落（<10%）', d.filter((x) => !x.jump.last && x.jump.afterDrawdown > -0.10));
        part('其余块平滑（步幅中位 ≤5%）', d.filter((x) => x.jump.otherStepMed <= 0.05));
        part('其余块步幅中位 >5%', d.filter((x) => x.jump.otherStepMed > 0.05));
    }
    console.log('\n点名三张的读数：');
    for (const a of Object.keys(NAMED)) {
        const x = T.find((y) => y.a === a), j = x.jump;
        console.log(`   ${NAMED[a]} ${a}：折返腿 X=15% → ${x.legs[15].n} 条 ${JSON.stringify(x.legs[15].depths)}${x.legs[15].inDown ? '（买点在下跌腿里）' : ''} | X=10% → ${x.legs[10].n} 条 ${JSON.stringify(x.legs[10].depths)} | 突拉块：${j.none ? '无（首块之外无买入）' : `第 ${j.idx + 1}/${x.P.length} 块 买额 ${j.buy.toFixed(2)}B = 其余中位 ×${j.ratio.toFixed(1)} 涨幅 ${(100 * j.step).toFixed(1)}% 占买额 ${(100 * j.share).toFixed(0)}% 其余块步幅中位 ${(100 * j.otherStepMed).toFixed(1)}%${j.last ? '〔买点所在块〕' : ` 突拉后最大回撤 ${(100 * j.afterDrawdown).toFixed(1)}% 到买点 ${(100 * j.afterChange >= 0 ? '+' : '') + (100 * j.afterChange).toFixed(1)}%`}`}${j.firstIsMax ? '〔首块买额更大，未充当〕' : ''}`);
    }

    const table = (title, hit, cols) => {
        console.log(`\n■ ${title}（${hit.length} 张）`);
        console.log('   代号 | 地址 | 标注 | 窗 | 盈亏B | ' + cols.map((c) => c[0]).join(' | '));
        for (const x of hit) console.log(`   ${String(x.sym).padEnd(12)} | ${x.a} | ${lab(x).padEnd(7)} | ${x.tag} | ${(x.pnl >= 0 ? '+' : '') + x.pnl.toFixed(4)} | ` + cols.map((c) => c[1](x)).join(' | ') + (NAMED[x.a] ? ` ${named(x)}` : ''));
    };
    const A_DEF = T.filter((x) => x.legs[15].n >= 2);
    table('方法 A 缺省：X=15%、折返腿 >= 2 条', A_DEF, [['块数', x => x.P.length], ['买点价', x => '+' + x.curVs.toFixed(0) + '%'], ['各条折返深度%', x => x.legs[15].depths.join(' ') + (x.legs[15].inDown ? '…' : '')], ['逐块环比%', x => x.P.map((p, i) => i ? ((p / x.P[i - 1] - 1) * 100).toFixed(0) : 0).join(' ')]]);
    const B_DEF = T.filter((x) => x.jump && !x.jump.none && x.jump.ratio >= 5 && x.jump.step >= 0.25);
    table('方法 B 缺省：K=5、X=25%', B_DEF, [['块数', x => x.P.length], ['突拉块', x => `第${x.jump.idx + 1}块${x.jump.last ? '〔买点块〕' : ''}`], ['买额B', x => x.jump.buy.toFixed(2)], ['=中位×', x => isFinite(x.jump.ratio) ? x.jump.ratio.toFixed(1) : '∞'], ['块涨幅%', x => (100 * x.jump.step).toFixed(1)], ['买几笔', x => String(x.jump.buyN)], ['块内振幅%', x => (100 * x.jump.intra).toFixed(0)], ['占买额%', x => x.jump.share == null ? '-' : (100 * x.jump.share).toFixed(0)], ['其余步幅中位%', x => x.jump.otherStepMed == null ? '-' : (100 * x.jump.otherStepMed).toFixed(1)], ['突拉后', x => x.jump.last ? '—' : `回撤 ${(100 * x.jump.afterDrawdown).toFixed(0)}% / 到买点 ${x.jump.afterChange >= 0 ? '+' : ''}${(100 * x.jump.afterChange).toFixed(0)}%`], ['买点价', x => '+' + x.curVs.toFixed(0) + '%']]);

    table('方法 A 放宽：X=10%、折返腿 >= 2 条', T.filter((x) => x.legs[10].n >= 2), [['块数', x => x.P.length], ['买点价', x => '+' + x.curVs.toFixed(0) + '%'], ['各条折返深度%', x => x.legs[10].depths.join(' ') + (x.legs[10].inDown ? '…' : '')]]);
    table('方法 B 加严：K=8、X=30%', T.filter((x) => x.jump && !x.jump.none && x.jump.ratio >= 8 && x.jump.step >= 0.30), [['块数', x => x.P.length], ['突拉块', x => `第${x.jump.idx + 1}块${x.jump.last ? '〔买点块〕' : ''}`], ['买额B', x => x.jump.buy.toFixed(2)], ['=中位×', x => isFinite(x.jump.ratio) ? x.jump.ratio.toFixed(1) : '∞'], ['块涨幅%', x => (100 * x.jump.step).toFixed(1)], ['买几笔', x => String(x.jump.buyN)], ['块内振幅%', x => (100 * x.jump.intra).toFixed(0)], ['突拉后', x => x.jump.last ? '—' : `回撤 ${(100 * x.jump.afterDrawdown).toFixed(0)}% / 到买点 ${x.jump.afterChange >= 0 ? '+' : ''}${(100 * x.jump.afterChange).toFixed(0)}%`], ['买点价', x => '+' + x.curVs.toFixed(0) + '%']]);
    console.log('\n■ 对照：强做市 5 张的折返腿（X=10% / 15%）');
    for (const x of T.filter(isStrong)) console.log(`   ${String(x.sym).padEnd(12)} ${x.a} | ${x.tag} ${(x.pnl >= 0 ? '+' : '') + x.pnl.toFixed(4)} | ${x.P.length} 块 | X=10%：${x.legs[10].n} 条 ${JSON.stringify(x.legs[10].depths)}${x.legs[10].inDown ? '（买点在下跌腿里）' : ''} | X=15%：${x.legs[15].n} 条 ${JSON.stringify(x.legs[15].depths)}${x.legs[15].inDown ? '（买点在下跌腿里）' : ''} | 逐块环比% ${x.P.map((p, i) => i ? ((p / x.P[i - 1] - 1) * 100).toFixed(0) : 0).join(' ')}`);
    const both = A_DEF.filter((x) => B_DEF.includes(x));
    console.log(`\n两法缺省同时命中：${both.length ? both.map((x) => `${x.sym}(${lab(x)} ${x.pnl.toFixed(4)})`).join('、') : '无'}`);
    console.log(`缺省 A 命中 ${A_DEF.length} 张（非做市 ${A_DEF.filter(isNo).length} / 做市 ${A_DEF.filter(isMM).length} / 强 ${A_DEF.filter(isStrong).length}）合计盈亏 ${A_DEF.reduce((s, x) => s + x.pnl, 0).toFixed(4)} B；缺省 B 命中 ${B_DEF.length} 张（非做市 ${B_DEF.filter(isNo).length} / 做市 ${B_DEF.filter(isMM).length} / 强 ${B_DEF.filter(isStrong).length}）合计盈亏 ${B_DEF.reduce((s, x) => s + x.pnl, 0).toFixed(4)} B`);
    return { A_DEF: A_DEF.map((x) => x.a), B_DEF: B_DEF.map((x) => x.a), grids: { A: out.A, A2: out.A2, B: out.B } };
}

if (require.main === module) {
    selfTest();
    const T = loadTokens();
    const res = report(T);
    if (process.argv.slice(2).includes('--json')) {
        const f = path.join(MM_DIR, 't29-swing-jump-out.json');
        fs.writeFileSync(f, JSON.stringify({ _comment: 'T313 续九 来回折返 / 突拉块 两种识别方法的命中（2026-12-10；供用户 review）', ...T.reduce((o, x) => { o[x.a] = { sym: x.sym, label: x.label, strength: x.strength, pnl: x.pnl, tag: x.tag, nBlk: x.P.length, curVs: x.curVs, P: x.P, legs: x.legs, jump: x.jump }; return o; }, {}), result: res }));
        console.log(`\n已写 ${path.relative(ROOT, f)}`);
        // review 用：缺省 B / 放宽 A 命中票的 ticks 页链接（首笔后 60 秒窗）
        const urls = (arr) => arr.map((x) => `http://localhost:3010/token-ticks?token=${x.a}&within=60  # ${x.sym}（${lab(x)} ${x.pnl >= 0 ? '+' : ''}${x.pnl.toFixed(4)}）`).join('\n') + '\n';
        fs.writeFileSync(path.join(MM_DIR, 't29-review-urls-B.txt'), urls(T.filter((x) => x.jump && !x.jump.none && x.jump.ratio >= 5 && x.jump.step >= 0.25)));
        fs.writeFileSync(path.join(MM_DIR, 't29-review-urls-A.txt'), urls(T.filter((x) => x.legs[10].n >= 2)));
        console.log('已写 t29-review-urls-B.txt / t29-review-urls-A.txt');
    }
}

module.exports = { zigzagLegs, jumpBlock, selfTest, NAMED };
