#!/usr/bin/env node
/**
 * T313 续十：「单个钱包买太多了，而且在持续卖出」识别方法（2026-12-10 用户 review 放宽档 14 张后：
 * 「简单的来回折返，我确实看不出有太大的趋势。但是这个 [AI 0x6f0168c8…77777] 建议先处理了，单个钱包买太多了，而且在持续卖出」）。
 *
 * 只读、零 DB 零网络。口径同 t28/t29（引擎评估买点那一刻已喂给 FA 的非尘 tick；wallet = sender_address || trader_address，
 * 与 FA 同口径）。对每张票在买点时刻按钱包汇总：买入额 / 买入笔数 / 卖出额 / 卖出笔数 / 净持仓 token，并取两类「单个钱包」：
 *   latch = 首笔大买家（首笔买入 ≥ 0.3B 的那笔，对应 FA 的 _firstBigBuyer latch；FA 现成键 firstBigBuyerHoldPct
 *           = 该钱包当前净持仓 token ÷ 首笔买入 token ×100）
 *   top1  = 买点前累计买入额最大的钱包
 *
 * 用法：node scripts/mm-shape-study/t30-big-buyer-dumping.cjs [--json]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { asOfTicks } = require('./t28-block-bollinger-dispersion.cjs');

const ROOT = path.join(__dirname, '..', '..');
const MM_DIR = path.join(ROOT, 'data', 'type-study', 'mm-rhythm');
const TICKS_GZ = path.join(ROOT, 'logs', 'mmstudy-data', 'wss-ticks-new.jsonl.gz');
const FIRST_BIG_BUYER_MIN_BNB = 0.3; // = FA factorParams.firstBigBuyerMinBnb 缺省

// ───────────────────────── 纯函数 ─────────────────────────

/**
 * 买点前的 tick（链上真序）→ 逐钱包汇总 + latch / top1。
 * 返回 { wallets: Map, totalBuyBnb, latch, top1 }；latch=null 表示从未出现 ≥ minBnb 的买单。
 */
function walletProfile(ticks, minBnb = FIRST_BIG_BUYER_MIN_BNB) {
    const wallets = new Map();
    let latch = null, totalBuyBnb = 0, maxSingleBuyBnb = 0;
    for (const t of ticks) {
        const w = String(t.sender_address || t.trader_address || '').toLowerCase();
        const bnb = Number(t.bnb_amount), tok = Number(t.token_amount || 0), isBuy = /buy/i.test(t.trade_type);
        if (!wallets.has(w)) wallets.set(w, { wallet: w, buyBnb: 0, buyTokens: 0, buyN: 0, sellBnb: 0, sellTokens: 0, sellN: 0, maxBuyBnb: 0 });
        const o = wallets.get(w);
        if (isBuy) {
            o.buyBnb += bnb; o.buyTokens += tok; o.buyN++; o.maxBuyBnb = Math.max(o.maxBuyBnb, bnb);
            totalBuyBnb += bnb; maxSingleBuyBnb = Math.max(maxSingleBuyBnb, bnb);
            if (!latch && bnb >= minBnb) latch = { wallet: w, firstBuyBnb: bnb, firstBuyTokens: tok, firstBuyTs: t.timestamp };
        } else { o.sellBnb += bnb; o.sellTokens += tok; o.sellN++; }
    }
    for (const o of wallets.values()) {
        o.netTokens = o.buyTokens - o.sellTokens;
        o.holdTokPct = o.buyTokens > 0 ? 100 * o.netTokens / o.buyTokens : null; // 当前净持仓 ÷ 累计买入 token
        o.soldBnbPct = o.buyBnb > 0 ? 100 * o.sellBnb / o.buyBnb : null; // 卖出额 ÷ 买入额（BNB 口径，可为负=卖超）
    }
    let top1 = null;
    for (const o of wallets.values()) if (o.buyBnb > 0 && (!top1 || o.buyBnb > top1.buyBnb)) top1 = o;
    if (top1) top1 = { ...top1, buySharePct: totalBuyBnb > 0 ? 100 * top1.buyBnb / totalBuyBnb : null };
    if (latch) latch = { ...latch, ...wallets.get(latch.wallet), holdFirstPct: latch.firstBuyTokens > 0 ? 100 * wallets.get(latch.wallet).netTokens / latch.firstBuyTokens : null };
    return { wallets, totalBuyBnb, latch, top1, maxSingleBuyBnb, nWallets: wallets.size };
}

// ───────────────────────── 自检 ─────────────────────────
function selfTest() {
    const near = (a, b, eps = 1e-9, msg) => { if (!(Math.abs(a - b) <= eps)) throw new Error(`自检失败：${msg} ${a} ≠ ${b}`); };
    const W1 = '0x' + '11'.repeat(20), W2 = '0x' + '22'.repeat(20), W3 = '0x' + '33'.repeat(20);
    const T0 = Date.UTC(2026, 11, 5);
    const mk = (w, type, bnb, tok, sec) => ({ sender_address: w, trader_address: null, trade_type: type, bnb_amount: String(bnb), token_amount: String(tok), timestamp: T0 + sec * 1000 });
    // AI 的形状：W1 首笔 2B，随后卖 3 笔；W2/W3 各买 0.66B 不卖
    const p = walletProfile([mk(W1, 'buy', 2.0, 400e6, 0), mk(W1, 'sell', 0.5, 80e6, 4), mk(W1, 'sell', 0.3, 45e6, 6), mk(W2, 'buy', 0.66, 80e6, 6), mk(W3, 'buy', 0.66, 80e6, 6), mk(W1, 'sell', 0.2, 28e6, 9)]);
    near(p.totalBuyBnb, 3.32, 1e-12, '买入合计');
    if (p.nWallets !== 3) throw new Error('自检失败：钱包数');
    if (p.latch.wallet !== W1 || p.latch.firstBuyBnb !== 2) throw new Error('自检失败：latch 应是 W1 的首笔 2B');
    near(p.latch.sellN, 3, 1e-12, 'latch 钱包卖出笔数');
    near(p.latch.holdFirstPct, 100 * (400e6 - 153e6) / 400e6, 1e-9, 'latch 净持仓 ÷ 首笔买入 token');
    near(p.latch.soldBnbPct, 100 * 1.0 / 2.0, 1e-9, 'latch 卖出额 ÷ 买入额');
    if (p.top1.wallet !== W1) throw new Error('自检失败：最大买家应是 W1');
    near(p.top1.buySharePct, 100 * 2 / 3.32, 1e-9, '最大买家买入占比');
    near(p.wallets.get(W2).holdTokPct, 100, 1e-12, '未卖出钱包持仓 100%');
    // 从未出现 ≥0.3B 买单 → latch=null；sender 缺失回退 trader
    const q = walletProfile([{ sender_address: null, trader_address: W3, trade_type: 'buy', bnb_amount: '0.2', token_amount: '10', timestamp: T0 }]);
    if (q.latch !== null || q.top1.wallet !== W3) throw new Error('自检失败：无大买单应 latch=null，wallet 回退 trader');
    // 买笔不足阈值的前面还有小买单时：latch 取第一笔 ≥ 阈值的（不是钱包的第一笔）
    const r = walletProfile([mk(W1, 'buy', 0.1, 20, 0), mk(W1, 'buy', 0.5, 60, 1)]);
    if (r.latch.firstBuyBnb !== 0.5 || r.latch.holdFirstPct !== 100 * 80 / 60) throw new Error('自检失败：latch 应取首笔 ≥0.3B 的那笔');
    // 逐钱包汇总与到达顺序无关；latch 依赖输入顺序（取「第一笔 ≥ 阈值的买单」）——调用方必须先按链上真序排好
    const chain = [mk(W1, 'buy', 2.0, 400e6, 0), mk(W1, 'sell', 0.5, 80e6, 4), mk(W1, 'sell', 0.3, 45e6, 6), mk(W2, 'buy', 0.66, 80e6, 6), mk(W3, 'buy', 0.66, 80e6, 6), mk(W1, 'sell', 0.2, 28e6, 9)];
    const shuf = [chain[4], chain[2], chain[0], chain[5], chain[3], chain[1]];
    const p2 = walletProfile(shuf);
    near(p2.wallets.get(W1).sellN, 3, 1e-12, '乱序后 W1 卖出笔数不变');
    near(p2.wallets.get(W1).holdTokPct, p.wallets.get(W1).holdTokPct, 1e-12, '乱序后 W1 持仓比例不变');
    near(p2.totalBuyBnb, p.totalBuyBnb, 1e-12, '乱序后买入合计不变');
    if (p2.latch.wallet !== W3) throw new Error('自检失败：乱序输入下第一笔达标买单是 W3——latch 依赖顺序，调用方须传链上真序');
    // 链上真序打乱后重排回原序 → 与原结果逐项相同
    const p3 = walletProfile([...chain].reverse().reverse());
    if (p3.latch.wallet !== W1 || p3.latch.sellN !== 3 || p3.top1.wallet !== W1) throw new Error('自检失败：原序结果应与 p 相同');
}

// ───────────────────────── 装载 ─────────────────────────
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
        const b = buys.get(a), ff = fire.get(a), f = feat.get(a);
        if (!by.has(a) || !b || !ff || !f) throw new Error(`${r.sym} ${a} 缺数据`);
        const ticks = asOfTicks(by.get(a), new Date(b.createdAt).getTime());
        if (ticks.length !== ff.sinceLaunchTrades) throw new Error(`${r.sym} ${a} 口径校验失败：${ticks.length} ≠ ${ff.sinceLaunchTrades}`);
        const prof = walletProfile(ticks);
        out.push({ a, sym: f.sym, label: r.label, strength: r.strength, pnl: f.pnl, tag: b.tag, curVs: ff.currentVsLaunchPct, nTicks: ticks.length, ...prof });
    }
    return out;
}

// ───────────────────────── 报表 ─────────────────────────
const lab = (x) => x.label === 'yes' ? `做市${x.strength ? '·' + ({ strong: '强', weak: '弱', unconventional: '非主流' }[x.strength] || x.strength) : ''}` : x.label === 'no' ? '非做市' : '两可';
const isNo = (x) => x.label === 'no', isMM = (x) => x.label === 'yes', isStrong = (x) => isMM(x) && x.strength === 'strong';
const named = { '0x6f0168c85118c5262ac62ac80595188452707777': 'AI【本案】' };
function report(T) {
    const sum = (arr, t) => arr.filter((x) => x.tag === t).reduce((s, x) => s + x.pnl, 0);
    const line = (hit) => { const w1 = -sum(hit, 'w1'), w2 = -sum(hit, 'w2'); return `${String(hit.length).padStart(2)}（${hit.filter(isNo).length}/${hit.filter(isMM).length}/${hit.filter(isStrong).length}） Δ ${w1 >= 0 ? '+' : ''}${w1.toFixed(4)} / ${w2 >= 0 ? '+' : ''}${w2.toFixed(4)} ${w1 > 0 && w2 > 0 ? '两窗正' : w1 < 0 && w2 < 0 ? '两窗负' : '分歧'} | ${hit.filter((x) => named[x.a]).map((x) => named[x.a]).join(',') || '-'}`; };
    const AI = T.find((x) => x.a === '0x6f0168c85118c5262ac62ac80595188452707777');
    console.log('═══ 0. 案源 AI 在买点时刻 ═══');
    console.log(`AI ${AI.a}：买点前 ${AI.nTicks} 笔、${AI.nWallets} 个钱包、买入合计 ${AI.totalBuyBnb.toFixed(4)}B；首笔大买家 = ${AI.latch.wallet}（首笔 ${AI.latch.firstBuyBnb.toFixed(4)}B，之后累计卖 ${AI.latch.sellN} 笔 ${AI.latch.sellBnb.toFixed(4)}B，净持仓 = 首笔的 ${AI.latch.holdFirstPct.toFixed(1)}%）；最大买家 = ${AI.top1.wallet}（买 ${AI.top1.buyBnb.toFixed(4)}B，占买 ${AI.top1.buySharePct.toFixed(1)}%，单笔最大 ${AI.top1.maxBuyBnb.toFixed(4)}B，卖 ${AI.top1.sellN} 笔，净持仓 = 买入的 ${AI.top1.holdTokPct.toFixed(1)}%）`);

    const med = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
    console.log('\n═══ 1. 两个量的分布（109 张）═══');
    console.log('「买点前最大单笔买入」maxSingleBuyBnb：中位', med(T.map(x => x.maxSingleBuyBnb)).toFixed(2), '| ≥1.0B', T.filter(x => x.maxSingleBuyBnb >= 1).length, '张 | ≥1.5B', T.filter(x => x.maxSingleBuyBnb >= 1.5).length, '张 | ≥2B', T.filter(x => x.maxSingleBuyBnb >= 2).length, '张');
    console.log('「最大买家已卖出笔数」top1.sellN：中位', med(T.map(x => x.top1.sellN)), '| ≥1', T.filter(x => x.top1.sellN >= 1).length, '| ≥2', T.filter(x => x.top1.sellN >= 2).length, '| ≥3', T.filter(x => x.top1.sellN >= 3).length, '| ≥5', T.filter(x => x.top1.sellN >= 5).length, '| ≥8', T.filter(x => x.top1.sellN >= 8).length);
    console.log('「最大买家净持仓 ÷ 买入 token」top1.holdTokPct：中位', med(T.map(x => x.top1.holdTokPct)).toFixed(1), '% | ≤50%', T.filter(x => x.top1.holdTokPct <= 50).length, '| ≤30%', T.filter(x => x.top1.holdTokPct <= 30).length, '张');
    console.log('有首笔大买家（≥0.3B）latch 的', T.filter(x => x.latch).length, '张');

    console.log('\n═══ 2. 候选规则的命中（拦 非做市/做市/强 | Δ w1 / w2 | 本案）═══');
    const grid = (title, fn, xs, hs) => {
        console.log(`\n■ ${title}\n   ${'行=金额线，列=卖出线'}`);
        console.log('   ' + '金额线'.padEnd(9) + hs.map(h => String(h).padEnd(38)).join(''));
        const out = {};
        for (const x of xs) {
            const cells = hs.map((h) => { const hit = T.filter((y) => fn(y, x, h)); out[`x${x}_h${h}`] = hit.map(y => y.a); return line(hit).padEnd(38); });
            console.log('   ' + String(x).padEnd(8) + cells.join(''));
        }
        return out;
    };
    const res = {};
    res.R1 = grid('R1「首笔大买家已卖出大半」：首笔买入 ≥ X B 且 净持仓 ≤ 首笔的 H%', (y, x, h) => y.latch && y.latch.firstBuyBnb >= x && y.latch.holdFirstPct <= h, [0.5, 1.0, 1.5, 2.0], [50, 40, 30, 20]);
    res.R2 = grid('R2「最大买家边买边卖」：最大买家累计买入 ≥ X B 且 已卖出 ≥ k 笔', (y, x, k) => y.top1.buyBnb >= x && y.top1.sellN >= k, [0.5, 1.0, 1.5, 2.0], [2, 3, 5, 8]);
    res.R3 = grid('R3「单笔大买 + 该钱包在卖」：最大单笔买入 ≥ X B 且 该钱包已卖出 ≥ k 笔', (y, x, k) => { const w = y.wallets.get(y.maxBuyWallet); return w && w.maxBuyBnb >= x && w.sellN >= k; }, [1.0, 1.5, 2.0], [2, 3, 5, 8]);
    return res;
}

// maxBuyWallet 需在装载时补（walletProfile 不返回它，这里从 wallets 里取）
if (require.main === module) {
    selfTest();
    const T = loadTokens();
    for (const x of T) { let w = null, m = 0; for (const o of x.wallets.values()) if (o.maxBuyBnb > m) { m = o.maxBuyBnb; w = o.wallet; } x.maxBuyWallet = w; }
    const res = report(T);
    if (process.argv.slice(2).includes('--json')) {
        const ser = (x) => ({ a: x.a, sym: x.sym, label: x.label, strength: x.strength, pnl: x.pnl, tag: x.tag, curVs: x.curVs, nTicks: x.nTicks, totalBuyBnb: x.totalBuyBnb, maxSingleBuyBnb: x.maxSingleBuyBnb, maxBuyWallet: x.maxBuyWallet,
            latch: x.latch ? { wallet: x.latch.wallet, firstBuyBnb: x.latch.firstBuyBnb, buyBnb: x.latch.buyBnb, buyN: x.latch.buyN, sellBnb: x.latch.sellBnb, sellN: x.latch.sellN, holdFirstPct: x.latch.holdFirstPct } : null,
            top1: x.top1 ? { wallet: x.top1.wallet, buyBnb: x.top1.buyBnb, buySharePct: x.top1.buySharePct, buyN: x.top1.buyN, maxBuyBnb: x.top1.maxBuyBnb, sellBnb: x.top1.sellBnb, sellN: x.top1.sellN, holdTokPct: x.top1.holdTokPct } : null,
            wallets: [...x.wallets.values()].map((o) => ({ wallet: o.wallet, buyBnb: o.buyBnb, buyN: o.buyN, maxBuyBnb: o.maxBuyBnb, sellBnb: o.sellBnb, sellN: o.sellN, holdTokPct: o.holdTokPct })).sort((p, q) => q.buyBnb - p.buyBnb) });
        const f = path.join(MM_DIR, 't30-big-buyer-out.json');
        fs.writeFileSync(f, JSON.stringify({ _comment: 'T313 续十「单个钱包买太多且持续卖出」逐票买点时刻的钱包画像（2026-12-10）', tokens: T.map(ser), grids: res }));
        console.log(`\n已写 ${path.relative(ROOT, f)}`);
    }
}

module.exports = { walletProfile, selfTest };
