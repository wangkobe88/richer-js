#!/usr/bin/env node
/**
 * T313 续十二：famous_hold 拦下的卖信号，拦下之后走势如何（2026-12-10；卖出侧 famous_hold 改造的数据支持）。
 *
 * 用户定向：「famous 自己就是绝大部分筹码时，famous_hold 还该不该生效，我认为不应该，这个需要分析一下，
 * 改一下 famous 这个卖出信号过滤的逻辑，但需要数据支持」。本脚本只读分析、不改任何门。
 *
 * 数据 = 182 上 scripts/tmp-famous-hold-blocked.cjs 的输出（data/type-study/mm-rhythm/t33-famous-hold-blocked.jsonl，
 * data/ 不进 git）：每个被 famous_hold 拦下的卖信号带着 拦截那一刻的 famous 持仓占比（famSum 合计口径 / famCirc
 * 单钱包口径）、之后 60 秒 / 300 秒的价格路径（tick 的 BNB 价，以被拦那一秒的最后一句可靠价为 1）、下一笔实际
 * 成交的卖出价（r = 下一笔卖出价 ÷ 被拦时的价，美元口径同比）。
 *
 * 读法：r < 1 = 这一下没卖成、之后卖得更低（拦错了）；r > 1 = 拦对了（后来卖得更高）。
 * 票级反事实：首次被拦那一刻把剩余仓位全部卖掉能拿到多少（cf）vs 实际盈亏。
 *
 * 用法：node scripts/mm-shape-study/t33-famous-hold-blocked-analyze.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.join(ROOT, 'data', 'type-study', 'mm-rhythm', 't33-famous-hold-blocked.jsonl');

const exps = fs.readFileSync(FILE, 'utf8').split('\n').filter((l) => l.startsWith('FHB=')).map((l) => JSON.parse(l.slice(4)));
const NAME = { '948c3f27': 'w1', cfe0dae8: 'w2', '1d9e3dd9': '金狗集合', da5547de: '现行虚拟', a086efe1: 'w1·12-08 基线', '6900e5f5': 'w2·12-08 基线' };
const MAIN = ['948c3f27', 'cfe0dae8', '1d9e3dd9'];        // 同提交对照臂（not10 对拍包，现行名单 v17）
const EXTRA = ['a086efe1', '6900e5f5'];                    // 12-08 的主包 v105 两窗基线（旧名单 v15、旧买点集）——旁证
const legKind = (b) => ({ sell_6_5: '止盈·尖刺落袋 1 卡', sell_7_7: '止盈·收益100%回踩 1 卡', sell_5_3: '止盈·毕业卖半' }[b.leg]
    || (b.leg === 'sell_0_0' ? '止损·断流全清' : b.leg === 'sell_16_2' ? '离场·捆绑拉盘全清' : /^sell_1[0-3]_2$/.test(b.leg || '') ? '检测·弱庄检测腿（全清）' : '其它'));

const med = (arr) => { const s = arr.filter((v) => v != null && Number.isFinite(v)).sort((p, q) => p - q); if (!s.length) return NaN; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (n, d) => (d ? (100 * n / d).toFixed(0) + '%' : '—');
const sgn = (x, n = 4) => (x >= 0 ? '+' : '') + x.toFixed(n);
const bucketOf = (s) => (s == null ? '未知' : s >= 20 ? '≥ 20%' : s >= 10 ? '10 ~ 20%' : s > 0 ? '(0, 10%)' : '0');
const BUCKETS = ['≥ 20%', '10 ~ 20%', '(0, 10%)', '0', '未知'];

function signalTable(title, rows) {
    console.log(`\n═══ ${title} ═══`);
    console.log('   famous 合计持仓占比｜条数（票数）｜r 中位｜r<0.95｜r<0.7｜r>1.05｜之后 300 秒：最高 中位 / 最低 中位 / 末价 中位｜60 秒最低 中位');
    for (const bk of BUCKETS) {
        const g = rows.filter((b) => bucketOf(b.famSum) === bk);
        if (!g.length) continue;
        const r = g.map((b) => b.next && b.next.r).filter((v) => v != null);
        console.log(`   ${bk.padEnd(9)}｜${String(g.length).padStart(4)}（${new Set(g.map((b) => b.token)).size}）｜${med(r).toFixed(2)}｜${pct(r.filter((v) => v < 0.95).length, r.length)}｜${pct(r.filter((v) => v < 0.7).length, r.length)}｜${pct(r.filter((v) => v > 1.05).length, r.length)}` +
            `｜${med(g.map((b) => b.path && b.path.s300.max)).toFixed(2)} / ${med(g.map((b) => b.path && b.path.s300.min)).toFixed(2)} / ${med(g.map((b) => b.path && b.path.s300.end)).toFixed(2)}｜${med(g.map((b) => b.path && b.path.s60.min)).toFixed(2)}`);
    }
}

function tokenTable(title, expsUsed) {
    console.log(`\n═══ ${title} ═══`);
    console.log('   famous 合计持仓占比（首次被拦时）｜票数｜实际盈亏合计｜首次被拦那一刻全部卖出｜3 秒后价全部卖出｜实际更好的票 / 反事实更好的票');
    const byBk = new Map();
    for (const E of expsUsed) for (const [a, t] of Object.entries(E.perToken)) {
        const first = E.blocked.filter((b) => b.token === a).sort((p, q) => p.T - q.T)[0];
        if (!first || !t.cf) continue;
        const bk = bucketOf(first.famSum);
        if (!byBk.has(bk)) byBk.set(bk, []);
        byBk.get(bk).push({ a, sym: t.sym, actual: t.actual, cf: t.cf.pnlSellAll, cf3: t.cf.pnlSellAll3s, win: NAME[E.exp.slice(0, 8)], first });
    }
    let tot = { n: 0, a: 0, c: 0, c3: 0, better: 0, worse: 0 };
    for (const bk of BUCKETS) {
        const g = byBk.get(bk);
        if (!g) continue;
        const A = g.reduce((s, x) => s + x.actual, 0), C = g.reduce((s, x) => s + x.cf, 0), C3 = g.reduce((s, x) => s + (x.cf3 == null ? x.cf : x.cf3), 0);
        const better = g.filter((x) => x.actual > x.cf + 1e-9).length, worse = g.filter((x) => x.actual < x.cf - 1e-9).length;
        tot.n += g.length; tot.a += A; tot.c += C; tot.c3 += C3; tot.better += better; tot.worse += worse;
        console.log(`   ${bk.padEnd(9)}｜${String(g.length).padStart(4)}｜${sgn(A).padStart(9)} B｜${sgn(C).padStart(9)} B（差 ${sgn(C - A)}）｜${sgn(C3).padStart(9)} B（差 ${sgn(C3 - A)}）｜${better} / ${worse}`);
    }
    console.log(`   ${'合计'.padEnd(9)}｜${String(tot.n).padStart(4)}｜${sgn(tot.a).padStart(9)} B｜${sgn(tot.c).padStart(9)} B（差 ${sgn(tot.c - tot.a)}）｜${sgn(tot.c3).padStart(9)} B（差 ${sgn(tot.c3 - tot.a)}）｜${tot.better} / ${tot.worse}`);
    return byBk;
}

(function main() {
    console.log('═══ 0. 样本 ═══');
    for (const j of exps) console.log(`   ${j.exp.slice(0, 8)} ${NAME[j.exp.slice(0, 8)]}：${j.nTokens} 票｜famous_hold 拦 ${j.blocked.length} 条 / ${Object.keys(j.perToken).length} 票（独拦 ${j.blocked.filter((b) => !b.coBlocked.length).length} 条）`);
    const pick = (ids) => exps.filter((j) => ids.includes(j.exp.slice(0, 8)));
    const main = pick(MAIN), extra = pick(EXTRA);
    const all = (es) => es.flatMap((j) => j.blocked.map((b) => ({ ...b, win: NAME[j.exp.slice(0, 8)] })));

    // ── 1. 被拦那一刻 famous 持仓占比的分布 ──
    console.log('\n═══ 1. 被拦那一刻的 famous 合计持仓占比（主样本三实验）═══');
    const S = all(main);
    const fs_ = S.map((b) => b.famSum).sort((p, q) => p - q);
    console.log(`   ${S.length} 条：中位 ${med(fs_).toFixed(2)}%｜分位 p75 ${fs_[Math.floor(fs_.length * 0.75)].toFixed(2)}%｜p90 ${fs_[Math.floor(fs_.length * 0.9)].toFixed(2)}%｜最大 ${fs_[fs_.length - 1].toFixed(2)}%`);
    for (const L of [5, 10, 15, 20, 25, 30, 40]) console.log(`   ≥ ${String(L).padStart(2)}%：${S.filter((b) => b.famSum >= L).length} 条 / ${new Set(S.filter((b) => b.famSum >= L).map((b) => b.token)).size} 票`);
    // 单钱包口径 vs 合计口径
    console.log(`   单钱包口径（信号留痕）中位 ${med(S.map((b) => b.famCirc)).toFixed(2)}%｜合计口径中位 ${med(S.map((b) => b.famSum)).toFixed(2)}%`);

    // ── 2. 逐条：下一笔实际卖出价 ÷ 被拦时的价 ──
    signalTable('2. 逐条（主样本三实验）：famous_hold 拦下之后，下一笔实际卖出的价格相对被拦时的价', S);
    for (const w of ['w1', 'w2', '金狗集合']) signalTable(`2${w}. 同上，只看 ${w}`, S.filter((b) => b.win === w));

    // ── 3. 票级反事实 ──
    tokenTable('3. 票级反事实（主样本三实验）：首次被 famous_hold 拦下那一刻把剩余仓位全部卖出 vs 实际', main);
    for (const w of ['w1', 'w2', '金狗集合']) tokenTable(`3${w}. 同上，只看 ${w}`, main.filter((j) => NAME[j.exp.slice(0, 8)] === w));
    tokenTable('3旁证. 12-08 主包 v105 两窗基线（旧名单 v15、旧买点集）', extra);

    // ── 4. 按腿 / 按同拦的门 ──
    console.log('\n═══ 4. 按被拦的腿（主样本三实验）═══');
    console.log('   腿类别｜条数（票数）｜famous 合计持仓占比 中位｜r 中位｜r<0.95｜r>1.05｜被拦时浮盈 中位');
    for (const k of [...new Set(S.map(legKind))]) {
        const g = S.filter((b) => legKind(b) === k);
        const r = g.map((b) => b.next && b.next.r).filter((v) => v != null);
        console.log(`   ${k.padEnd(22)}｜${String(g.length).padStart(4)}（${new Set(g.map((b) => b.token)).size}）｜${med(g.map((b) => b.famSum)).toFixed(2)}%｜${med(r).toFixed(2)}｜${pct(r.filter((v) => v < 0.95).length, r.length)}｜${pct(r.filter((v) => v > 1.05).length, r.length)}｜${sgn(med(g.map((b) => b.profit)), 1)}%`);
    }
    console.log('\n═══ 5. 按同拦的别的门（主样本三实验；只改 famous_hold 的话，被别的门同拦的那些仍然卖不出去）═══');
    console.log('   同拦｜条数（票数）｜famous 合计持仓占比 中位｜r 中位｜r<0.95｜r>1.05');
    for (const k of [...new Set(S.map((b) => b.coBlocked.join('+') || '独拦'))]) {
        const g = S.filter((b) => (b.coBlocked.join('+') || '独拦') === k);
        const r = g.map((b) => b.next && b.next.r).filter((v) => v != null);
        console.log(`   ${k.padEnd(26)}｜${String(g.length).padStart(4)}（${new Set(g.map((b) => b.token)).size}）｜${med(g.map((b) => b.famSum)).toFixed(2)}%｜${med(r).toFixed(2)}｜${pct(r.filter((v) => v < 0.95).length, r.length)}｜${pct(r.filter((v) => v > 1.05).length, r.length)}`);
    }

    // ── 6. 逐票：拦下之后到底发生了什么（主样本三实验，按「反事实 − 实际」排序）──
    console.log('\n═══ 6. 逐票（主样本三实验）：首次被拦时的 famous 合计持仓占比 / 浮盈 → 之后 300 秒 最高 / 最低 / 末价 → 下一笔实际卖出（相隔秒 / 相对价）→ 实际盈亏 vs 首次被拦时全卖 ═══');
    const rows = [];
    for (const j of main) for (const [a, t] of Object.entries(j.perToken)) {
        const bs = j.blocked.filter((b) => b.token === a).sort((p, q) => p.T - q.T);
        const first = bs[0];
        if (!first || !t.cf) continue;
        rows.push({ a, sym: t.sym, win: NAME[j.exp.slice(0, 8)], first, n: bs.length, actual: t.actual, cf: t.cf.pnlSellAll, bs });
    }
    rows.sort((p, q) => (p.cf - p.actual) - (q.cf - q.actual));
    const line = (x) => `   ${String(x.sym).slice(0, 12).padEnd(12)} ${x.a}｜${x.win}｜famous ${x.first.famSum.toFixed(1).padStart(5)}%｜被拦时浮盈 ${sgn(x.first.profit, 1).padStart(7)}%｜之后 300 秒 ${x.first.path.s300.max.toFixed(2)} / ${x.first.path.s300.min.toFixed(2)} / ${x.first.path.s300.end.toFixed(2)}｜下一笔卖出 ${x.first.next ? '+' + Math.round(x.first.next.dt) + 's ' + x.first.next.r.toFixed(2) + '×' : '无'}｜被拦 ${x.n} 次 ${x.bs.map((b) => legKind(b).slice(0, 4) + sgn(b.profit, 0) + '%' + (b.coBlocked.length ? '(' + b.coBlocked.map((c) => c.replace('_hold', '').replace('_zhuang', '')).join('+') + ')' : '')).join(' → ')}｜实际 ${sgn(x.actual)}｜当时全卖 ${sgn(x.cf)}`;
    console.log('   ┌ 拦下之后变差的（反事实 − 实际 ≥ +0.02 B）：');
    for (const x of rows.filter((x) => x.cf - x.actual >= 0.02)) console.log(line(x));
    console.log('   └ 拦下之后变好的（实际 − 反事实 ≥ +0.02 B）：');
    for (const x of rows.filter((x) => x.actual - x.cf >= 0.02)) console.log(line(x));
    // ── 7. 「famous 自己就是绝大部分筹码」那一段逐票：被拦时合计持仓占比 ≥ 15% ──
    console.log('\n═══ 7. 用户说的那一段：首次被拦时 famous 合计持仓占比 ≥ 15% 的票逐张 ═══');
    console.log('   （独拦 = 只被 famous_hold 拦；只改 famous_hold 的话，独拦的才会真的卖出去）');
    for (const x of rows.filter((x) => x.first.famSum >= 15).sort((p, q) => q.first.famSum - p.first.famSum)) console.log(line(x));

    // ── 8. 另一个极端：被拦时 famous 已经没有持仓（合计占比 = 0）但离它大买还不满 180 秒 ──
    const zero = S.filter((b) => b.famSum === 0);
    const zr = zero.map((b) => b.next && b.next.r).filter((v) => v != null);
    console.log(`\n═══ 8. 被拦时 famous 合计持仓占比 = 0（已经清仓，但离它的大买还不满 180 秒）═══`);
    console.log(`   ${zero.length} 条 / ${new Set(zero.map((b) => b.token)).size} 票｜下一笔卖出价相对被拦时：中位 ${med(zr).toFixed(2)}｜r<0.95 ${pct(zr.filter((v) => v < 0.95).length, zr.length)}｜r>1.05 ${pct(zr.filter((v) => v > 1.05).length, zr.length)}`);

    // ── 9. 只被 famous_hold 独拦的：放行的话那一腿能多卖 / 少卖多少（1 卡腿按 1 张卡 0.05 B 成本估）──
    console.log('\n═══ 9. 独拦（只被 famous_hold 拦）逐条：若放行，这一腿按被拦时的价成交 vs 等到下一笔实际卖出 ═══');
    console.log('   腿类别｜条数（票数）｜下一笔卖出价 中位｜变差的条数 / 变好的条数｜1 卡腿（尖刺落袋）粗估：Σ 0.05×(1+浮盈)×(1−r)');
    for (const k of [...new Set(S.map(legKind))]) {
        const g = S.filter((b) => legKind(b) === k && b.coBlocked.length === 0 && b.next);
        if (!g.length) continue;
        const r = g.map((b) => b.next.r);
        const oneCard = g.filter((b) => b.leg === 'sell_6_5').reduce((s, b) => s + 0.05 * (1 + b.profit / 100) * (1 - b.next.r), 0);
        console.log(`   ${k.padEnd(22)}｜${String(g.length).padStart(4)}（${new Set(g.map((b) => b.token)).size}）｜${med(r).toFixed(2)}｜${r.filter((v) => v < 0.95).length} / ${r.filter((v) => v > 1.05).length}｜${sgn(oneCard)} B`);
    }
    // ── 10. 口径自检：tick 比值浮盈 vs 引擎留痕浮盈（被拦那一刻）；被拦时占比与留痕单钱包口径的一致性 ──
    {
        const d = S.filter((b) => b.tickProfit != null).map((b) => Math.abs(b.tickProfit - b.profit));
        const bad = S.filter((b) => b.famCirc > b.famSum + 0.05);
        console.log(`\n═══ 10. 口径自检 ═══`);
        console.log(`   被拦那一刻「tick 比值浮盈」与「引擎留痕浮盈」的差：中位 ${med(d).toFixed(1)} 个百分点（${d.length} 条；历史完整 ${S.filter((b) => b.histComplete).length} 条）`);
        console.log(`   合计占比 < 单钱包留痕占比 的信号：${bad.length} 条（应为 0）`);
    }

    // ── 11. 持仓期间 famous 合计持仓占比首次触及 X% 的那一刻「全部卖出」（硬出口，不管在场门）vs 实际 ──
    const sh = (es) => es.flatMap((j) => Object.entries(j.share).map(([a, x]) => ({ ...x, a, win: NAME[j.exp.slice(0, 8)] })));
    console.log('\n═══ 11. 第一轮持仓期间，famous 合计持仓占比首次触及 X% 的那一刻把剩余仓位全部卖出（不管在场门）vs 实际 ═══');
    console.log('   （主样本 = 同提交对照臂 w1 + w2 + 金狗集合；每张票只在第一轮持仓里算一次；卖价 = 触及那一刻的 tick 价）');
    const SH = sh(main);
    for (const X of [30, 40, 50, 60, 70]) {
        const g = SH.filter((x) => x.cross[X]);
        if (!g.length) { console.log(`   触及 ≥ ${X}%：0 张`); continue; }
        const dl = g.map((x) => x.cross[X].delta);
        const better = g.filter((x) => x.cross[X].delta > 0.005), worse = g.filter((x) => x.cross[X].delta < -0.005);
        const w1 = g.filter((x) => x.win === 'w1'), w2 = g.filter((x) => x.win === 'w2'), gc = g.filter((x) => x.win === '金狗集合');
        console.log(`   触及 ≥ ${String(X).padStart(2)}%：${String(g.length).padStart(3)} 张（w1 ${w1.length} / w2 ${w2.length} / 金狗集合 ${gc.length}）｜Δ 合计 ${sgn(dl.reduce((p, q) => p + q, 0))} B（w1 ${sgn(w1.reduce((p, x) => p + x.cross[X].delta, 0))} / w2 ${sgn(w2.reduce((p, x) => p + x.cross[X].delta, 0))} / 集合 ${sgn(gc.reduce((p, x) => p + x.cross[X].delta, 0))}）｜卖了更好 ${better.length} / 拿着更好 ${worse.length}｜触及时刻 买入后中位 ${med(g.map((x) => x.cross[X].ageSec)).toFixed(0)} 秒、浮盈中位 ${sgn(med(g.map((x) => (x.cross[X].ratio - 1) * 100)), 1)}%`);
    }
    // ── 12. 买点那一刻占比 ≥ X%（「≥X% 不买」的静态面）──
    console.log('\n═══ 12. 买入那一刻 famous 合计持仓占比 ≥ X% 的票（=「≥X% 就不买」的静态面；数字 = 这些票的实际盈亏合计，不买就省下 / 少赚这么多）═══');
    for (const X of [20, 25, 30, 40, 50]) {
        const g = SH.filter((x) => x.shareAtBuy != null && x.shareAtBuy >= X);
        if (!g.length) { console.log(`   买点时 ≥ ${X}%：0 张`); continue; }
        const w1 = g.filter((x) => x.win === 'w1'), w2 = g.filter((x) => x.win === 'w2'), gc = g.filter((x) => x.win === '金狗集合');
        console.log(`   买点时 ≥ ${String(X).padStart(2)}%：${String(g.length).padStart(3)} 张｜实际盈亏合计 ${sgn(g.reduce((p, x) => p + x.actual, 0))} B（w1 ${sgn(w1.reduce((p, x) => p + x.actual, 0))} / w2 ${sgn(w2.reduce((p, x) => p + x.actual, 0))} / 集合 ${sgn(gc.reduce((p, x) => p + x.actual, 0))}）`);
    }

    // ── 13. 持仓期间占比到过 ≥ 30% 的票逐张 ──
    console.log('\n═══ 13. 第一轮持仓期间 famous 合计持仓占比到过 ≥ 30% 的票逐张（主样本；按最高占比降序）═══');
    console.log('   代号 | 地址 | 窗 | 买入时占比 → 持仓期间最高（买入后第几秒）| 首次触及 50%（买入后秒 / 浮盈）| 实际盈亏 | 触及 30% / 50% 时全卖');
    for (const x of SH.filter((x) => x.maxFirst >= 30).sort((p, q) => q.maxFirst - p.maxFirst)) {
        const c30 = x.cross[30], c50 = x.cross[50];
        console.log(`   ${String(x.sym).slice(0, 12).padEnd(12)} ${x.a}｜${x.win}｜${x.shareAtBuy == null ? '-' : x.shareAtBuy.toFixed(1) + '%'} → ${x.maxFirst.toFixed(1)}%（第 ${x.maxFirstAt ? ((x.maxFirstAt.t - x.firstBuyT) / 1000).toFixed(0) : '?'} 秒）｜${c50 ? '第 ' + c50.ageSec.toFixed(0) + ' 秒 / ' + sgn((c50.ratio - 1) * 100, 1) + '%' : '没到 50%' }｜实际 ${sgn(x.actual)}｜${c30 ? sgn(c30.pnlSellAll) + '（差 ' + sgn(c30.delta) + '）' : '—'} / ${c50 ? sgn(c50.pnlSellAll) + '（差 ' + sgn(c50.delta) + '）' : '—'}`);
    }
    const mid = rows.filter((x) => Math.abs(x.cf - x.actual) < 0.02);
    console.log(`   （其余 ${mid.length} 票两种结果相差不到 0.02 B）`);
})();
