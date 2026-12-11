// 75：T313 续二十六「未火低活放开活跃度门」对拍拆解——读两份审计取数（audit.cjs 产物）：
//   对照 = MM_AUDIT_DIR（现行全线基线，活跃度门照拦）；实验 = MM_AUDIT_DIR_FB（unfired_low_activity 的 policy 加 actFront:'pass'）。
//   两臂只差代码提交（注册表一行），实验行是对照行的普通克隆。
// 用法：MM_AUDIT_DIR=<对照目录> MM_AUDIT_DIR_FB=<实验目录> node scripts/mm-gate-audit/75-unfired-afpass-ab.js [段,…]
//   段：id（身份与总览）/ fun（未火低活信号漏斗）/ new（新增成交逐条）/ lost（对照被活跃度门拒的信号在实验臂的下场）/
//       same（两臂都买的票有没有被牵动）/ inv（不变式：与未火无关的票逐位相同）/ tok <窗>（某窗未火相关票时间线）
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const DIR_A = process.env.MM_AUDIT_DIR || '';
const DIR_B = process.env.MM_AUDIT_DIR_FB || '';
if (!DIR_A || !DIR_B) { console.error('用法：MM_AUDIT_DIR=<对照目录> MM_AUDIT_DIR_FB=<实验目录> node 75-unfired-afpass-ab.js [段,…]'); process.exit(2); }
const WIN = ['coll', 'w1', 'w2'];
const WINNAME = { coll: '金狗 68', w1: '窗口一', w2: '窗口二' };
const load = (dir, w) => zlib.gunzipSync(fs.readFileSync(path.join(dir, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const summ = (dir, w) => JSON.parse(fs.readFileSync(path.join(dir, `audit-${w}.jsonl.gz.summary.json`), 'utf8'));
const A = {}, B = {}, SA = {}, SB = {};
for (const w of WIN) { A[w] = load(DIR_A, w); B[w] = load(DIR_B, w); SA[w] = summ(DIR_A, w); SB[w] = summ(DIR_B, w); }
const TYPE = 'unfired_low_activity';
const f4 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(4) : 'NaN');
const f1 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) : 'NaN');
const pct = (a, b) => (b ? (a / b * 100).toFixed(1) : '0.0') + '%';
const cnt = (xs, f) => { const o = {}; for (const x of xs) { const k = f(x); o[k] = (o[k] || 0) + 1; } return o; };
const top = (o, n = 12) => Object.entries(o).sort((p, q) => q[1] - p[1]).slice(0, n).map(([k, v]) => `${k} ${v}`).join('｜');
const sumPnl = (xs) => xs.reduce((s, r) => s + (r.exec && Number.isFinite(r.pnl) ? r.pnl : 0), 0);
/** 票级净额（回合口径之和） */
const tokenPnl = (rows) => { const m = new Map(); for (const r of rows) if (r.exec && Number.isFinite(r.pnl)) m.set(r.a, (m.get(r.a) || 0) + r.pnl); return m; };
const SIG = (r) => `${r.a}|${r.at}|${r.leg}`;
const SEGS = (process.argv[2] || 'id,fun,lost,new,same,inv').split(',');
const SEG = (s) => SEGS.includes(s) || SEGS.includes('all');
// 修复不变式行的 NaN（票级净额差求和时 undefined 参与）：统一用 num()
const num0 = (v) => (Number.isFinite(v) ? v : 0);
const has = (s) => SEGS.includes(s) || SEGS.includes('all');

if (has('id')) {
    console.log('═══ 0. 身份与总览（审计取数摘要；须与官方口径对上）');
    for (const w of WIN) {
        const a = SA[w], b = SB[w];
        console.log(`${WINNAME[w]}｜对照 ${a.exp.slice(0, 8)}：信号 ${a.signals}｜成交 ${a.executed} 条 / ${a.execTokens} 票｜回合 ${a.rounds}｜Σ ${f4(a.sumPnl)} B`);
        console.log(`${''.padEnd(WINNAME[w].length * 2)}｜实验 ${b.exp.slice(0, 8)}：信号 ${b.signals}｜成交 ${b.executed} 条 / ${b.execTokens} 票｜回合 ${b.rounds}｜Σ ${f4(b.sumPnl)} B｜Δ 成交 ${b.executed - a.executed} 条 / 票 ${b.execTokens - a.execTokens} / Σ ${f4(b.sumPnl - a.sumPnl)} B`);
        for (const [tag, d] of [['对照', A[w]], ['实验', B[w]]]) {
            const p = tokenPnl(d);
            if (Math.abs([...p.values()].reduce((s, x) => s + x, 0) - sumPnl(d)) > 1e-9) console.log(`  ⚠${tag} 票级净额之和与回合之和不等`);
        }
        const ta = cnt(A[w].filter((r) => r.exec), (r) => r.type), tb = cnt(B[w].filter((r) => r.exec), (r) => r.type);
        const keys = [...new Set([...Object.keys(ta), ...Object.keys(tb)])].sort((p, q) => (tb[q] || 0) - (tb[p] || 0));
        console.log(`  各类型成交条数（对照 → 实验）：${keys.map((k) => `${k} ${ta[k] || 0}→${tb[k] || 0}`).join('｜')}`);
    }
}

const isU = (r) => r.type === TYPE;
if (has('fun')) {
    console.log('\n═══ 1. 未火低活类型信号漏斗（对照 → 实验）');
    for (const w of WIN) {
        const ua = A[w].filter(isU), ub = B[w].filter(isU);
        console.log(`\n【${WINNAME[w]}】信号 ${ua.length} → ${ub.length} 条｜票 ${new Set(ua.map((r) => r.a)).size} → ${new Set(ub.map((r) => r.a)).size} 张`);
        const cat = (r) => r.exec ? '成交' : (/^act_front/.test(r.xr || '') ? '活跃度门拒' : /^factor_gate/.test(r.xr || '') ? '因子门拒' : /^bp_gate/.test(r.xr || '') ? 'BP 门拒' : /未归入/.test(r.xr || '') ? '丢弃' : (r.xr || '其它'));
        console.log(`  结局 对照：${top(cnt(ua, cat), 8)}`);
        console.log(`  结局 实验：${top(cnt(ub, cat), 8)}`);
        console.log(`  因子门主拒因 对照：${top(cnt(ua.filter((r) => cat(r) === '因子门拒'), (r) => r.fr), 30)}`);
        console.log(`  因子门主拒因 实验：${top(cnt(ub.filter((r) => cat(r) === '因子门拒'), (r) => r.fr), 30)}`);
        console.log(`  BP 门拒 实验：${top(cnt(ub.filter((r) => cat(r) === 'BP 门拒'), (r) => r.xr), 6)}`);
        // 活跃度门原始判档（两臂都恒算）——只看因子门已过的信号
        const raw = (r) => (r.afr ? `${r.afr.act}/${r.afr.path}${r.afr.sbw === 'burst' ? '(burst)' : ''}` : '无');
        console.log(`  活跃度门原始判档（全部信号，算了只展示）对照：${top(cnt(ua, raw), 12)}`);
        console.log(`  活跃度门原始判档（全部信号，算了只展示）实验：${top(cnt(ub, raw), 12)}`);
        console.log(`  活跃度门行是否激活 对照：${JSON.stringify(cnt(ua, (r) => r.afa))}｜实验：${JSON.stringify(cnt(ub, (r) => r.afa))}`);
        // 因子门已过 ∧ 活跃度门原始判档 = 拒 → 两臂各自的结局
        const lowReached = (xs) => xs.filter((r) => r.fp === true && r.afr && /^reject_/.test(r.afr.path || ''));
        for (const [tag, xs] of [['对照', ua], ['实验', ub]]) console.log(`  因子门已过 ∧ 活跃度门原始判档为拒 的信号 ${tag} ${lowReached(xs).length} 条 → 结局：${top(cnt(lowReached(xs), (r) => r.exec ? '成交' : (r.xr || '其它')), 8)}`);
        const ea = ua.filter((r) => r.exec && Number.isFinite(r.pnl)), eb = ub.filter((r) => r.exec && Number.isFinite(r.pnl));
        console.log(`  本类型成交回合 对照 ${ea.length} 回合｜盈 ${ea.filter((r) => r.pnl > 0).length}｜Σ ${f4(sumPnl(ea))} B → 实验 ${eb.length} 回合｜盈 ${eb.filter((r) => r.pnl > 0).length}｜Σ ${f4(sumPnl(eb))} B`);
    }
}

// 配对：同一触发在两臂的信号行（票 | 时刻 | 腿）
const keyOf = (r) => SIG(r);
if (has('lost') || has('new') || has('same') || has('inv')) {
    for (const w of WIN) {
        const mb = new Map(B[w].map((r) => [keyOf(r), r]));
        const ma = new Map(A[w].map((r) => [keyOf(r), r]));
        const lost = A[w].filter((r) => isU(r) && /^act_front/.test(r.xr || ''));
        if (has('lost')) {
            console.log(`\n═══ 2.【${WINNAME[w]}】对照臂被活跃度门拒的未火信号 ${lost.length} 条（${new Set(lost.map((r) => r.a)).size} 票）在实验臂的下场`);
            const byTokB = new Map(); for (const r of B[w]) { if (!byTokB.has(r.a)) byTokB.set(r.a, []); byTokB.get(r.a).push(r); }
            const firstBuyB = new Map(); for (const r of B[w]) if (r.exec && (!firstBuyB.has(r.a) || r.at < firstBuyB.get(r.a).at)) firstBuyB.set(r.a, r);
            const firstBuyA = new Map(); for (const r of A[w]) if (r.exec && (!firstBuyA.has(r.a) || r.at < firstBuyA.get(r.a).at)) firstBuyA.set(r.a, r);
            const kind = (r) => {
                const same = mb.get(keyOf(r));
                if (same && same.exec) return '同一信号成交';
                const fb = firstBuyB.get(r.a);
                if (!fb) return '本票实验臂也没买到';
                const fa = firstBuyA.get(r.a);
                if (fa && fa.at <= r.at) return '对照臂更早已有买入（信号被持仓态改变）';
                if (fb.at < r.at) return '实验臂更早的另一条信号买到了';
                if (fb.type === TYPE) return '同票更晚的未火信号成交';
                return '同票更晚的其它类型信号成交';
            };
            const groups = {}; for (const r of lost) (groups[kind(r)] = groups[kind(r)] || []).push(r);
            const withOc = (xs) => xs.filter((r) => r.oc && r.oc.entry && !r.oc.stale);
            const mean = (xs, k) => { const o = withOc(xs); return o.length ? (o.reduce((s, r) => s + r.oc[k], 0) / o.length) : NaN; };
            for (const [k, xs] of Object.entries(groups).sort((p, q) => q[1].length - p[1].length)) console.log(`    ${k} ${xs.length} 条｜+5 分钟均值 ${f1(mean(xs, 'ret300'))}%｜为正 ${withOc(xs).filter((r) => r.oc.ret300 > 0).length}/${withOc(xs).length}｜10 分钟内最高 ≥50% 的 ${withOc(xs).filter((r) => r.oc.max600 >= 50).length} 条`);
            const never = (groups['本票实验臂也没买到'] || []);
            const why = cnt(never, (r) => { const s = mb.get(keyOf(r)); return s ? (s.exec ? '成交' : (s.xr || '其它')) : '信号行不存在'; });
            console.log(`  「本票实验臂也没买到」${never.length} 条（${new Set(never.map((r) => r.a)).size} 票）——同一信号在实验臂的结局：${top(why, 12)}`);
        }
        if (has('new')) {
            const newb = B[w].filter((r) => r.exec && Number.isFinite(r.pnl)).filter((r) => { const s = ma.get(keyOf(r)); return !(s && s.exec); });
            console.log(`\n═══ 3.【${WINNAME[w]}】实验臂新增的成交（同一信号在对照臂没成交）${newb.length} 条｜票 ${new Set(newb.map((r) => r.a)).size} 张｜Σ ${f4(sumPnl(newb))} B｜盈 ${newb.filter((r) => r.pnl > 0).length} / 平 ${newb.filter((r) => Math.abs(r.pnl) <= 1e-9).length} / 亏 ${newb.filter((r) => r.pnl < -1e-9).length}`);
            console.log(`  按信号类型：${top(cnt(newb, (r) => r.type), 8)}`);
            const un = newb.filter(isU);
            // 按活跃度门原始判档分组的已实现读数（只豁免某几类活跃度形状的线索）
            const byArm = {}; for (const r of un) (byArm[r.afr ? `${r.afr.act}/${r.afr.path}/${r.afr.arm}` : '无判档'] = byArm[r.afr ? `${r.afr.act}/${r.afr.path}/${r.afr.arm}` : '无判档'] || []).push(r);
            console.log(`  按活跃度门原始判档分组（条数｜盈·平·亏｜Σ盈亏 B｜收益率）：${Object.entries(byArm).sort((p, q2) => q2[1].length - p[1].length).map(([k, xs]) => `${k} ${xs.length}｜${xs.filter((r) => r.pnl > 1e-9).length}·${xs.filter((r) => Math.abs(r.pnl) <= 1e-9).length}·${xs.filter((r) => r.pnl < -1e-9).length}｜${f4(sumPnl(xs))}｜${f1(xs.reduce((v, r) => v + (r.cost || 0), 0) ? sumPnl(xs) / xs.reduce((v, r) => v + (r.cost || 0), 0) * 100 : NaN)}%`).join('  ‖  ')}`);
            const q = (xs, f) => { const v = xs.map(f).filter(Number.isFinite).sort((p, q2) => p - q2); return v.length ? `p10 ${f1(v[Math.floor(v.length * 0.1)])}｜中位 ${f1(v[Math.floor(v.length / 2)])}｜p90 ${f1(v[Math.min(v.length - 1, Math.floor(v.length * 0.9))])}` : '—'; };
            console.log(`  其中未火低活 ${un.length} 条：已实现回合盈亏 ${q(un, (r) => r.pnl)}` + '');
            const withOc = un.filter((r) => r.oc && r.oc.entry && !r.oc.stale);
            console.log(`  事后走势（${withOc.length} 条有 tick）：+1 分钟 ${q(withOc, (r) => r.oc.ret60)}%｜+5 分钟 ${q(withOc, (r) => r.oc.ret300)}%｜10 分钟内最高 ${q(withOc, (r) => r.oc.max600)}%｜最低 ${q(withOc, (r) => r.oc.min600)}%`);
            console.log(`  10 分钟内最高涨幅分桶：${top(cnt(withOc, (r) => r.oc.max600 >= 100 ? '≥100%' : r.oc.max600 >= 50 ? '50~100%' : r.oc.max600 >= 20 ? '20~50%' : r.oc.max600 >= 5 ? '5~20%' : '<5%'), 6)}`);
            console.log(`  已实现分桶：${top(cnt(un, (r) => r.pnl >= 0.1 ? '≥+0.1 B' : r.pnl > 0.005 ? '+0~0.1 B' : r.pnl >= -0.005 ? '≈0' : r.pnl > -0.05 ? '−0.005~0.05 B' : '≤−0.05 B'), 6)}`);
            const show = (label, xs) => { console.log(`  ${label}：`); for (const r of xs) console.log(`     ${r.sym || '-'} ${r.a}｜${r.at.slice(5, 19)}｜${r.leg}｜${f4(r.pnl)} B｜事后 +1m ${f1(r.oc && r.oc.ret60)}% +5m ${f1(r.oc && r.oc.ret300)}% 最高 ${f1(r.oc && r.oc.max600)}%｜对照臂同一信号 ${(() => { const s = ma.get(keyOf(r)); return s ? (s.xr || (s.exec ? '成交' : '其它')) : '无此信号行'; })()}`); };
            show('盈得最多的 12 条', [...un].sort((p, q2) => q2.pnl - p.pnl).slice(0, 12));
            show('亏得最多的 12 条', [...un].sort((p, q2) => p.pnl - q2.pnl).slice(0, 12));
            const other = newb.filter((r) => !isU(r));
            if (other.length) { console.log(`  ★非未火类型的新增成交 ${other.length} 条（两臂信号路径分叉后才出现的——须逐条解释）：`); for (const r of other.slice(0, 20)) { const s = ma.get(keyOf(r)); console.log(`     ${r.sym || '-'} ${r.a}｜${r.at.slice(5, 19)}｜${r.type}｜${r.leg}｜${f4(r.pnl)} B｜对照臂同一信号 ${s ? (s.xr || (s.exec ? '成交' : '其它')) : '无此信号行'}`); } }
        }
        if (has('same') || has('inv')) {
            const pa = tokenPnl(A[w]), pb = tokenPnl(B[w]);
            const toks = [...new Set([...pa.keys(), ...pb.keys()])];
            const uTok = new Set([...A[w].filter(isU).map((r) => r.a), ...B[w].filter(isU).map((r) => r.a)]);
            const diff = toks.filter((t) => Math.abs((pb.get(t) || 0) - (pa.get(t) || 0)) > 1e-9);
            const related = diff.filter((t) => uTok.has(t)), unrelated = diff.filter((t) => !uTok.has(t));
            const ds = (xs) => xs.reduce((s, t) => s + num0(pb.get(t)) - num0(pa.get(t)), 0);
            if (has('inv')) console.log(`\n═══ 4.【${WINNAME[w]}】不变式：两臂票级净额有变化的票 ${diff.length} 张（Δ ${f4(ds(diff))} B）——与未火类型相关（两臂任一侧出现过未火信号）${related.length} 张 Δ ${f4(ds(related))} B｜无关 ${unrelated.length} 张 Δ ${f4(ds(unrelated))} B ${unrelated.length ? '★★须逐票解释' : '✓'}`);
            if (unrelated.length) for (const t of unrelated.slice(0, 20)) console.log(`     ${t}｜对照 ${f4(pa.get(t) || 0)} → 实验 ${f4(pb.get(t) || 0)} B`);
            if (has('same')) {
                const both = related.filter((t) => pa.has(t) && pb.has(t));
                const better = both.filter((t) => pb.get(t) - pa.get(t) > 1e-9), worse = both.filter((t) => pb.get(t) - pa.get(t) < -1e-9);
                console.log(`   两臂都买过的未火相关票 ${both.length} 张：变好 ${better.length} 张 ${f4(better.reduce((s, t) => s + pb.get(t) - pa.get(t), 0))} B｜变差 ${worse.length} 张 ${f4(worse.reduce((s, t) => s + pb.get(t) - pa.get(t), 0))} B｜不变 ${both.length - better.length - worse.length} 张`);
                const onlyA = related.filter((t) => pa.has(t) && !pb.has(t)), onlyB = related.filter((t) => !pa.has(t) && pb.has(t));
                console.log(`   只在对照买到 ${onlyA.length} 张（对照净额 ${f4(onlyA.reduce((s, t) => s + pa.get(t), 0))} B）｜只在实验买到 ${onlyB.length} 张（实验净额 ${f4(onlyB.reduce((s, t) => s + pb.get(t), 0))} B）`);
                for (const t of onlyA.slice(0, 12)) { const r = (A[w].find((x) => x.a === t && x.exec)); console.log(`     只在对照：${r && (r.sym || '-')} ${t}｜${r && r.at.slice(5, 19)} ${r && r.type}｜${f4(pa.get(t))} B`); }
                for (const t of [...better, ...worse].sort((p, q2) => Math.abs(pb.get(q2) - pa.get(q2)) - Math.abs(pb.get(p) - pa.get(p))).slice(0, 12)) console.log(`     有变化：${t}｜${f4(pa.get(t))} → ${f4(pb.get(t))} B`);
            }
        }
    }
}
if (SEGS.some((s) => s.startsWith('tok'))) {
    for (const s of SEGS.filter((x) => x.startsWith('tok:'))) {
        const t = s.slice(4);
        for (const w of WIN) for (const [tag, D] of [['对照', A[w]], ['实验', B[w]]]) {
            const rows = D.filter((r) => r.a === t);
            if (!rows.length) continue;
            console.log(`\n── ${t}【${WINNAME[w]}】${tag}｜票净额 ${f4(tokenPnl(D).get(t) || 0)} B`);
            for (const r of rows) console.log(`   ${r.at.slice(11, 23)}｜${r.type}｜${r.leg}｜${r.exec ? `成交 ${f4(r.pnl)} B` : (r.xr || '未成交')}｜因子门 ${r.fp ? '过' : '拒'}${r.fr ? `(${r.fr})` : ''}｜活跃度门 ${r.afr ? `${r.afr.act}/${r.afr.path}${r.afa === false ? '（本类型不拦）' : ''}` : '-'}｜命中臂 ${(r.blocked || []).join(',') || '-'}｜事后 +5m ${f1(r.oc && r.oc.ret300)}% 最高 ${f1(r.oc && r.oc.max600)}%`);
        }
    }
}

// ── exit：新增买入是怎么离场的（原料 = tmp-x26-trades-dump.cjs 的成交 + SELL 信号导出，放在对照 / 实验目录下的 trades-*.jsonl.gz）──
//   按票内 FIFO 把卖出摊到买入回合；腿 = 卖出成交行的 signal_id 对应的卖信号行的位置 id
const LEGNAME = { sell_0_0: '断流止损', sell_1_1: '做市形态破位', sell_2_1: '下跌止损A', sell_3_1: '下跌止损B', sell_4_2: '硬止损−30', sell_5_3: '毕业①', sell_6_5: '尖刺上涨落袋', sell_7_7: '收益100%止盈', sell_8_8: '毕业②', sell_9_1: '下跌止损F', sell_10_2: '弱庄检测①', sell_11_2: '弱庄检测②', sell_12_2: '弱庄检测③', sell_13_2: '弱庄检测④', sell_14_1: '下跌止损A·地板慢窗', sell_15_1: '下跌止损B·地板慢窗', sell_16_2: '捆绑拉盘离场' };
if (SEG('exit')) {
    // 成交 / SELL 信号导出（tmp-x26-trades-dump.cjs 的产物）：两个目录下所有 trades-*.jsonl.gz 合并装载（对照与实验臂的实验可以分批导出）
    const T = [];
    for (const d of [DIR_A, DIR_B]) {
        for (const f of fs.readdirSync(d).filter((x) => /^trades-.*\.jsonl\.gz$/.test(x))) T.push(...zlib.gunzipSync(fs.readFileSync(path.join(d, f))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
    }
    /** 某实验：买入信号 id → 把它卖掉的卖出行 [{leg, ppt, bnb, at, hold}] */
    const exitsOf = (exp) => {
        const sigLeg = new Map(T.filter((x) => x.sig && x.exp === exp).map((x) => [x.id, x]));
        const tr = T.filter((x) => !x.sig && x.exp === exp).sort((p, q) => p.at.localeCompare(q.at) || p.id.localeCompare(q.id));
        const q = new Map(), exits = new Map();
        for (const t of tr) {
            if (t.dir === 'buy') { if (!q.has(t.a)) q.set(t.a, []); q.get(t.a).push({ tok: t.out, sid: t.sid }); continue; }
            let need = t.in; const arr = q.get(t.a) || []; const seg = [];
            for (const b of arr) { if (need <= 0) break; const take = Math.min(need, b.tok); if (take > 0) { seg.push({ b, take }); b.tok -= take; need -= take; } }
            const tot = seg.reduce((s, x) => s + x.take, 0);
            const sl = sigLeg.get(t.sid);
            for (const { b, take } of seg) { if (!exits.has(b.sid)) exits.set(b.sid, []); exits.get(b.sid).push({ leg: sl && sl.leg ? (LEGNAME[sl.leg] || sl.leg) : (t.sid ? '卖信号不在导出里' : '无卖信号（硬出口）'), ppt: t.ppt, bnb: t.out * (take / tot), at: t.at, hold: t.hold }); }
        }
        return exits;
    };
    const catOf = (ex) => { if (!ex || !ex.length) return '窗口内没卖出（按成本计）'; const legs = [...new Set(ex.map((e) => e.leg))]; return legs.length > 1 ? '多条腿分批：' + legs.join('+') : legs[0]; };
    const show = (label, xs, exits) => {
        console.log(`  ${label}：${xs.length} 回合｜Σ ${f4(sumPnl(xs))} B｜盈 ${xs.filter((r) => r.pnl > 1e-9).length}·平 ${xs.filter((r) => Math.abs(r.pnl) <= 1e-9).length}·亏 ${xs.filter((r) => r.pnl < -1e-9).length}`);
        const groups = {}; for (const r of xs) { const k = catOf(exits.get(r.id)); (groups[k] = groups[k] || []).push(r); }
        for (const [k, g] of Object.entries(groups).sort((p, q2) => q2[1].length - p[1].length)) {
            const pp = g.map((r) => (exits.get(r.id) || []).map((e) => e.ppt)).flat().filter(Number.isFinite).sort((p, q2) => p - q2);
            const hd = g.map((r) => (exits.get(r.id) || []).map((e) => e.hold)).flat().filter(Number.isFinite).sort((p, q2) => p - q2);
            console.log(`     ${k}：${g.length} 回合｜盈 ${g.filter((r) => r.pnl > 1e-9).length}·平 ${g.filter((r) => Math.abs(r.pnl) <= 1e-9).length}·亏 ${g.filter((r) => r.pnl < -1e-9).length}｜Σ ${f4(sumPnl(g))} B｜卖出时浮盈中位 ${pp.length ? f1(pp[Math.floor(pp.length / 2)]) : '-'}%｜持有秒中位 ${hd.length ? hd[Math.floor(hd.length / 2)].toFixed(0) : '-'}`);
        }
    };
    console.log('\n═══ 5. 离场归因（票内 FIFO；腿 = 卖出成交的 signal_id 对应的卖信号腿）');
    for (const w of WIN) {
        const exB = exitsOf(SB[w].exp), exA = exitsOf(SA[w].exp);
        const ma = new Map(A[w].map((r) => [keyOf(r), r]));
        const unA = A[w].filter((r) => isU(r) && r.exec && Number.isFinite(r.pnl));
        const unB = B[w].filter((r) => isU(r) && r.exec && Number.isFinite(r.pnl));
        const newUn = unB.filter((r) => { const s = ma.get(keyOf(r)); return !(s && s.exec); });
        console.log(`\n【${WINNAME[w]}】`);
        show('对照臂·未火低活全部回合（活跃度门放过去的那批）', unA, exA);
        show('实验臂·新增的未火首买（此前被活跃度门拒的那批）', newUn, exB);
        const reA = A[w].filter((r) => /reentry/.test(r.type || '') && r.exec && Number.isFinite(r.pnl));
        const reB = B[w].filter((r) => /reentry/.test(r.type || '') && r.exec && Number.isFinite(r.pnl)).filter((r) => { const s = ma.get(keyOf(r)); return !(s && s.exec); });
        show('实验臂·新增的回补腿回合（新未火仓位被止损后回补）', reB, exB);
        console.log(`  （对照臂回补腿全部回合 ${reA.length} 回合 Σ ${f4(sumPnl(reA))} B）`);
        // 只在实验买到的票：票级盈亏
        const pa = tokenPnl(A[w]), pb = tokenPnl(B[w]);
        const onlyB = [...pb.keys()].filter((t) => !pa.has(t));
        console.log(`  只在实验买到的票 ${onlyB.length} 张：盈 ${onlyB.filter((t) => pb.get(t) > 1e-9).length}·平 ${onlyB.filter((t) => Math.abs(pb.get(t)) <= 1e-9).length}·亏 ${onlyB.filter((t) => pb.get(t) < -1e-9).length}｜Σ ${f4(onlyB.reduce((s, t) => s + pb.get(t), 0))} B`);
    }
}
