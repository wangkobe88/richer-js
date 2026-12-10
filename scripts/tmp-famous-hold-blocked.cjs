#!/usr/bin/env node
/**
 * famous_hold 拦掉的卖信号：拦下之后走势如何 + 持仓期间 famous 合计持仓占比的轨迹（182 跑，只读）。
 *
 * 起因（2026-12-10 用户）：「famous 自己就是绝大部分筹码时，famous_hold 还该不该生效……需要数据支持」；
 * 追问「被拦时 famous 占比达到五成以上只有 7TVM 吗？要不就干掉 5 成以上的这种非常极端的状况」。
 * 本脚本只取数与算路径统计，结论在本地 t33 分析脚本里出。
 *
 * 每个实验输出一行 `FHB=<json>`：
 *   - blocked：被 famous_hold 拦下的卖信号逐条（时刻 / 腿 / 价格 / 浮盈 / famous 持仓占比 / 同拦的别的门 /
 *     之后 60 秒、300 秒的价格路径 / 下一笔实际成交的卖出）
 *   - share：每张有成交的票，自创建起全量 ticks 上的 famous 合计持仓占比轨迹——买入那一刻的占比、第一轮持仓期间的
 *     最高占比、首次触及 30 / 40 / 50 / 60 / 70% 的时刻与价格（=「达到 X% 就全卖」「买点时 ≥X% 不买」两条规则的评价原料）；
 *     三个分母各算一份：÷ Σ正净持仓（famousHoldSharePct 口径，键名不带后缀）/ ÷ 流通量（Σ买 − Σ卖 token，键名带 Circ）/
 *     ÷ max(流通量, Σ正净持仓)（FA 所有 ÷circ 键的分母，T91a；键名带 Max）
 *   - perToken：被 famous_hold 拦过的票，首次被拦那一刻「全部卖出」的反事实盈亏 vs 实际盈亏
 *
 * ★口径三条（都是踩过的坑）：
 *   1. famous 合计持仓占比的分子分母必须从**票的第一句 tick** 起累计——首版只取了「首笔买入前 2 秒」之后的 ticks，
 *      我们买入前 famous 和别人的持仓全被漏掉，算出来的占比在 332 条里有 144 条偏差 ≥3 个百分点（最大 39.8）。
 *      现在窗口下界锚在票的创建事件（wss_events token_create）上；只靠「首买前 N 小时」不够——老票（创建几小时后才
 *      被回补 / 别的腿买入）前面的成交仍会被截掉。
 *   2. 信号留痕 `metadata.price` 与成交行 `unit_price` 是美元口径，`wss_price_ticks.price_bnb` 是 BNB——成交行自己
 *      自洽（买入 output「token 数」= 花掉的 BNB ÷ 留痕价），反事实要用留痕价配成交行的 token 数；tick 价只用比值。
 *   3. 价格路径只用可靠价（非尘 ∧ 非 outlier）；算持仓用全部非尘 tick（FA 对 outlier 行照样更新钱包净持仓——
 *      剔掉它们会让「合计占比」比信号留痕的单钱包占比还小）。
 *
 * 用法（182）：node scripts/tmp-famous-hold-blocked.cjs <expId|id 前缀> [...] > 输出文件
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
const { ExperimentStatsService } = require(path.join(__dirname, '..', 'src/web/services/ExperimentStatsService.js'));

const DUST = 0.001;
const TICK_CAP = 90000;          // 单票 ticks 上限（超出即抛错——不拿截断的路径冒充完整）
const LOOKBACK_MS = 3600 * 1000; // 自首笔买入前 1 小时起取 ticks（覆盖票的创建）
const LOOKAHEAD_MS = 3600 * 1000;
const PATH_WINDOWS = [['s60', 60 * 1000], ['s300', 300 * 1000]];
const CROSS = [30, 40, 50, 60, 70];
// famous 名单取 182 工作树里的现行文件（与研究用的实验同一份）；合计口径 = famous 钱包正净持仓合计 ÷ 全部钱包正净持仓合计
const FAMOUS = new Set(JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8')).wallets.map((w) => String(w).toLowerCase()));

async function fetchAll(mk) {
    const out = [];
    let cur = null;
    for (;;) {
        let q = mk();
        if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        out.push(...data);
        if (data.length < 1000) break;
        cur = data[data.length - 1].id;
    }
    return out;
}

async function resolveId(db, id) {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return id;
    const rows = await fetchAll(() => db.from('experiments').select('id'));
    const hit = rows.filter((r) => String(r.id).startsWith(id));
    if (hit.length !== 1) throw new Error(`实验前缀 ${id} 匹配 ${hit.length} 条`);
    return hit[0].id;
}

const isBuy = (t) => t.trade_direction === 'buy' || t.trade_direction === 'BUY';
function priceOf(t) {
    const i = Number(t.input_amount), o = Number(t.output_amount);
    if (!(i > 0) || !(o > 0)) return null;
    return isBuy(t) ? i / o : o / i;
}
const iso = (ms) => new Date(ms).toISOString();

/** 票的创建时间（wss_events token_create 行）：占比的分子分母必须从票的第一句 tick 起累计，窗口下界锚在创建时刻。
 *  ⚠只靠「首笔买入前 N 小时」不够：阿喵特拉斯创建 4 小时后我们才买入，前 3 小时的成交（含 famous 的建仓）被窗口截掉，
 *  占比从 43.4% 算成 26.5%；而「取到的第一句 tick 晚于窗口下界」也区分不了「创建得晚」和「中间没人交易」。 */
async function tokenCreateMs(db, a) {
    const { data, error } = await db.from('wss_events').select('block_time').eq('token_address', a).eq('kind', 'token_create').order('block_time', { ascending: true }).limit(1);
    if (error) throw new Error('wss_events token_create: ' + error.message);
    return data && data[0] ? Date.parse(data[0].block_time) : null;
}

/** 从时刻 T（价 P）起 60 秒 / 300 秒内的价格路径（相对 P 的倍数）+ 3 秒后第一句 tick 的价 */
function pathStats(arr, T, P) {
    const o = {};
    for (const [name, w] of PATH_WINDOWS) {
        let mx = P, mn = P, end = P, n = 0;
        for (const k of arr) {
            if (k.t <= T) continue;
            if (k.t > T + w) break;
            n++;
            if (k.p > mx) mx = k.p;
            if (k.p < mn) mn = k.p;
            end = k.p;
        }
        o[name] = { max: mx / P, min: mn / P, end: end / P, n };
    }
    let p3 = null;
    for (const k of arr) { if (k.t >= T + 3000) { p3 = k.p; break; } }
    o.p3 = p3 ? p3 / P : null;
    return o;
}

(async () => {
    const db = dbManager.getClient();
    const svc = new ExperimentStatsService();
    for (const raw of process.argv.slice(2)) {
        const E = await resolveId(db, raw);
        const trades = await fetchAll(() => db.from('trades').select('*').eq('experiment_id', E));
        const sellSigs = await fetchAll(() => db.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,signal_type,metadata').eq('experiment_id', E).eq('signal_type', 'SELL'));
        const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
        const okT = trades.filter(engineOk);
        const byTok = new Map();
        for (const t of okT) {
            const a = String(t.token_address).toLowerCase();
            if (!byTok.has(a)) byTok.set(a, []);
            byTok.get(a).push(t);
        }
        // ── famous_hold 拦下的卖信号 ──
        const blocked = [];
        for (const s of sellSigs) {
            const m = s.metadata || {};
            const rows = ((m.sellGateLayer || {}).rows) || [];
            const fh = rows.find((g) => g.id === 'famous_hold');
            if (!fh || !fh.blocked) continue;
            const f = m.factorSellFilter || {};
            blocked.push({
                token: String(s.token_address).toLowerCase(), sym: s.token_symbol, at: s.created_at, T: Date.parse(s.created_at),
                leg: m.strategyId || null, legName: m.strategyName || null, type: (m.sellPointType || {}).type || null,
                price: m.price, profit: m.profitPercent, curVs: f.currentVsLaunchPct,
                famCirc: f.famousCopyWalletCircPct, famRecentSell: f.recentFamousSellBnb, sinceBigBuy: f.sinceLastFamousBigBuySec, sinceAnyBuy: f.sinceLastFamousAnyBuySec,
                smartCirc: f.smartCopyWalletCircPct, boughtBy: f.boughtByPointType || null,
                coBlocked: rows.filter((g) => g.blocked && g.id !== 'famous_hold').map((g) => g.id), value: fh.value || null,
            });
        }
        const blockedByTok = new Map();
        for (const b of blocked) { if (!blockedByTok.has(b.token)) blockedByTok.set(b.token, []); blockedByTok.get(b.token).push(b); }
        for (const v of blockedByTok.values()) v.sort((p, q) => p.T - q.T);

        // ── 逐票：自创建起的全量 ticks → famous 合计持仓占比轨迹 + 被拦信号的路径 ──
        const share = {};
        let tickRows = 0, incomplete = 0, noCreate = 0;
        for (const [a, rows] of byTok) {
            const buys = rows.filter((t) => isBuy(t)).map((t) => ({ t: Date.parse(t.created_at), price: priceOf(t), tokens: Number(t.output_amount || 0), bnb: Number(t.input_amount || 0) })).filter((x) => x.price > 0 && x.tokens > 0).sort((p, q) => p.t - q.t);
            if (!buys.length) continue;
            const sells = rows.filter((t) => !isBuy(t)).map((t) => ({ t: Date.parse(t.created_at), price: priceOf(t), tokens: Number(t.input_amount || 0), bnb: Number(t.output_amount || 0) })).sort((p, q) => p.t - q.t);
            const firstBuyT = buys[0].t;
            const createMs = await tokenCreateMs(db, a);
            const lo = createMs != null ? createMs - 1000 : firstBuyT - LOOKBACK_MS, hi = firstBuyT + LOOKAHEAD_MS;
            const tk = await fetchAll(() => db.from('wss_price_ticks').select('id,block_time,price_bnb,bnb_amount,trade_type,trader_address,sender_address,token_amount,block_number,log_index,price_outlier')
                .eq('token_address', a).gte('block_time', iso(lo)).lte('block_time', iso(hi)));
            if (tk.length >= TICK_CAP) throw new Error(`${a} ticks 超上限 ${TICK_CAP}`);
            // 两个序列：all = 全部非尘 tick（算持仓用——FA 对 outlier 行照样更新钱包净持仓）；arr = 其中的可靠价行（算价格路径用）
            const all = [];
            for (const k of tk) {
                const bn = Number(k.bnb_amount || 0);
                if (!(bn >= DUST)) continue;
                all.push({ t: Date.parse(k.block_time), p: Number(k.price_bnb), bn, tk: Number(k.token_amount || 0), buy: /buy/i.test(k.trade_type), w: String(k.sender_address || k.trader_address || '').toLowerCase(), bn_: Number(k.block_number), li: k.log_index != null ? Number(k.log_index) : -1, ok: !k.price_outlier && Number(k.price_bnb) > 0 });
            }
            all.sort((x, y) => x.bn_ - y.bn_ || x.li - y.li || x.t - y.t);
            const arr = all.filter((k) => k.ok);
            tickRows += all.length;
            if (!arr.length) continue;
            // 历史完整性：窗口下界锚在创建事件上（= 全部历史都在窗口里）；没有创建事件的票退回「首买前 1 小时」+ 粗判
            const histComplete = createMs != null || arr[0].t - lo > 1500;
            if (!histComplete) incomplete++;
            if (createMs == null) noCreate++;
            // 买入那一刻的基准 tick 价（最后一秒 ≤ 首笔买入时刻的可靠价）
            let buyTickP = null;
            for (const k of arr) { if (k.t <= firstBuyT) buyTickP = k.p; else break; }
            // 成交事件（推持仓用）
            const evs = [...buys.map((b) => ({ ...b, buy: true })), ...sells.map((s) => ({ ...s, buy: false }))].sort((p, q) => p.t - q.t);
            // 两个分母：Σ正净持仓（= FA famousHoldSharePct 的分母）与 流通量 = Σ买 − Σ卖 token（= FA _circTokens 的口径）。
            // FA 的 ÷circ 键分母是 max(流通量, Σ正净持仓)（T91a）；用户问的「占总流通量」是直接 ÷ 流通量——有净卖钱包的票
            // 流通量 < Σ正净持仓，这个口径下占比更高。
            const net = new Map();
            let posSum = 0, famNet = 0, s = 0, circ = 0, s3 = 0, s2 = 0, circGt = 0;
            let evI = 0, held = 0, bnbIn = 0, bnbOut = 0, round = 0, firstRoundEnd = null, firstRoundActual = null;
            let shareAtBuy = null, maxFirst = 0, maxFirstAt = null;
            const cross = {};
            let shareAtBuyCirc = null, maxFirstCirc = 0;
            const crossCirc = {};
            let shareAtBuyMax = null, maxFirstMax = 0;   // 引擎口径：÷ max(流通量, Σ正净持仓)（FA 所有 ÷circ 键的分母，T91a）
            const crossMax = {};
            const bs = blockedByTok.get(a) || [];
            let bi = 0;
            // 被拦信号的时刻是整秒，真正触发它的只是这一秒里的某一句 tick。把「有被拦信号的那些秒」里每一句 tick 之后的状态
            // 都记下来，事后按「哪一句的 tick 价折算出的浮盈最接近引擎留痕浮盈」认出触发的那一句——否则用秒末状态，
            // famous 一买就把价格顶出卖出信号、同一秒里别人再买进来稀释，占比会被低估（与留痕的单钱包占比对不上）。
            const secWanted = new Set(bs.map((b) => b.T));
            const secShots = new Map();
            let lastOkP = null;   // 最近一句可靠价（outlier 行不参与定价）
            for (const k of all) {
                // 这一句 tick 之前还没赋值的被拦信号：此刻的状态 = 截至它那一刻（含同一秒已到的 tick）
                // 没有触发 tick 的卖信号（断流止损这类由扫描驱动、不是 tick 触发）：三个口径都取「此前最后一句 tick 之后」的状态
                while (bi < bs.length && bs[bi].T < k.t) { bs[bi].famSum = s; bs[bi].famCircMax = s2; bs[bi].famCircLiteral = s3; bs[bi].histComplete = histComplete; bi++; }
                if (k.ok) lastOkP = k.p;
                while (evI < evs.length && evs[evI].t <= k.t) {
                    const e = evs[evI++];
                    if (e.buy) { held += e.tokens; bnbIn += e.bnb; if (round === 0) round = 1; }
                    else {
                        held -= e.tokens; bnbOut += e.bnb;
                        if (round === 1 && held <= 1e-9) { round = 2; firstRoundEnd = e.t; firstRoundActual = bnbOut - bnbIn; }
                    }
                }
                const old0 = net.get(k.w) || 0, nw = old0 + (k.buy ? k.tk : -k.tk);
                net.set(k.w, nw);
                if (old0 > 0) posSum -= old0;
                if (nw > 0) posSum += nw;
                if (FAMOUS.has(k.w)) { if (old0 > 0) famNet -= old0; if (nw > 0) famNet += nw; }
                s = posSum > 0 ? famNet / posSum * 100 : 0;
                circ += k.buy ? k.tk : -k.tk;
                s3 = circ > 0 ? famNet / circ * 100 : 0;
                s2 = Math.max(circ, posSum) > 0 ? famNet / Math.max(circ, posSum) * 100 : 0;
                if (secWanted.has(k.t)) {
                    if (!secShots.has(k.t)) secShots.set(k.t, []);
                    secShots.get(k.t).push({ ratio: lastOkP && buyTickP ? lastOkP / buyTickP : null, s, s3, s2: Math.max(circ, posSum) > 0 ? famNet / Math.max(circ, posSum) * 100 : 0 });
                }
                if (round === 1 && held > 0 && k.t >= firstBuyT && buyTickP && lastOkP) {
                    const ratio = lastOkP / buyTickP;
                    if (shareAtBuy === null) shareAtBuy = s;
                    if (s > maxFirst) { maxFirst = s; maxFirstAt = { t: k.t, ratio }; }
                    for (const X of CROSS) {
                        if (cross[X] || s < X) continue;
                        cross[X] = { t: k.t, ageSec: (k.t - firstBuyT) / 1000, ratio, held, bnbIn, bnbOut, pnlSellAll: bnbOut + held * buys[0].price * ratio - bnbIn };
                    }
                    if (shareAtBuyCirc === null) shareAtBuyCirc = s3;
                    if (s3 > maxFirstCirc) maxFirstCirc = s3;
                    for (const X of CROSS) {
                        if (crossCirc[X] || s3 < X) continue;
                        crossCirc[X] = { t: k.t, ageSec: (k.t - firstBuyT) / 1000, ratio, held, bnbIn, bnbOut, pnlSellAll: bnbOut + held * buys[0].price * ratio - bnbIn };
                    }
                    if (circ > posSum + 1e-9) circGt++;
                    if (shareAtBuyMax === null) shareAtBuyMax = s2;
                    if (s2 > maxFirstMax) maxFirstMax = s2;
                    for (const X of CROSS) {
                        if (crossMax[X] || s2 < X) continue;
                        crossMax[X] = { t: k.t, ageSec: (k.t - firstBuyT) / 1000, ratio, held, bnbIn, bnbOut, pnlSellAll: bnbOut + held * buys[0].price * ratio - bnbIn };
                    }
                }
            }
            for (; bi < bs.length; bi++) { bs[bi].famSum = s; bs[bi].famCircMax = s2; bs[bi].famCircLiteral = s3; bs[bi].histComplete = histComplete; }
            const official = svc.calculateTokenPnL(a, trades);
            const actual = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : null;
            // 第一轮实际盈亏：平仓那刻已记下；到实验结束都没平 = 整票实际盈亏
            const base = firstRoundActual != null ? firstRoundActual : actual;
            for (const X of CROSS) {
                if (cross[X]) cross[X].delta = base == null ? null : cross[X].pnlSellAll - base;
                if (crossCirc[X]) crossCirc[X].delta = base == null ? null : crossCirc[X].pnlSellAll - base;
                if (crossMax[X]) crossMax[X].delta = base == null ? null : crossMax[X].pnlSellAll - base;
            }
            // 被拦信号：路径 + 下一笔实际卖出
            for (const b of bs) {
                const shots = secShots.get(b.T) || [];
                if (shots.length) {
                    b.famSumEnd = shots[shots.length - 1].s;
                    b.famCircLiteralEnd = shots[shots.length - 1].s3;
                    let best = null;
                    for (const x of shots) { const d = x.ratio == null ? 1e9 : Math.abs((x.ratio - 1) * 100 - b.profit); if (!best || d < best.d) best = { ...x, d }; }
                    b.famSum = best.s;
                    b.famCircLiteral = best.s3;   // 同一时刻换成「÷ 流通量」口径
                    b.famCircMax = best.s2;        // 同一时刻换成引擎口径「÷ max(流通量, Σ正净持仓)」
                    b.matchDiff = best.d;
                }
                let pT = null;
                for (const k of arr) { if (k.t <= b.T) pT = k.p; else break; }
                b.pT = pT;
                b.usdPerBnb = pT ? b.price / pT : null;
                // 口径对拍：引擎浮盈（美元口径）vs tick 比值浮盈
                b.tickProfit = pT && buyTickP ? (pT / buyTickP - 1) * 100 : null;
                b.path = pT ? pathStats(arr, b.T, pT) : null;
                b.ticksAfter = arr.filter((k) => k.t > b.T).length;
                const nx = sells.find((x) => x.t > b.T && x.price > 0);
                b.next = nx ? { dt: (nx.t - b.T) / 1000, r: nx.price / b.price } : null;
            }
            share[a] = { sym: (rows[0] && rows[0].token_symbol) || null, firstBuyT, ageAtBuySec: createMs != null ? (firstBuyT - createMs) / 1000 : null, histComplete, nTicks: arr.length, actual, spent: official ? official.totalSpent : null,
                shareAtBuy, maxFirst, maxFirstAt, firstRoundClosed: firstRoundEnd != null, base, cross,
                shareAtBuyCirc, maxFirstCirc, crossCirc, circEnd: circ, posEnd: posSum,
                shareAtBuyMax, maxFirstMax, crossMax, circGtPosTicks: circGt };
        }
        // ── 票级：首次被拦那一刻「全部卖出」的反事实（留痕价 × 成交行 token 数，与成交行同口径）──
        const perToken = {};
        for (const [a, bs] of blockedByTok) {
            const rows = byTok.get(a) || [];
            const official = svc.calculateTokenPnL(a, trades);
            const actual = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : null;
            const first = bs[0];
            let cf = null;
            if (first && first.price > 0) {
                let tok = 0, bnbIn = 0, bnbOut = 0;
                for (const t of rows) {
                    const T = Date.parse(t.created_at);
                    if (isBuy(t)) { tok += Number(t.output_amount || 0); bnbIn += Number(t.input_amount || 0); }
                    else if (T < first.T) { tok -= Number(t.input_amount || 0); bnbOut += Number(t.output_amount || 0); }
                }
                cf = { T: first.T, P: first.price, profit: first.profit, remainingTokens: tok, pnlSellAll: bnbOut + tok * first.price - bnbIn,
                    pnlSellAll3s: first.path && first.path.p3 ? bnbOut + tok * first.price * first.path.p3 - bnbIn : null };
            }
            perToken[a] = { sym: (rows[0] && rows[0].token_symbol) || (first && first.sym) || null, actual, spent: official ? official.totalSpent : null, cf, nBlocked: bs.length };
        }
        console.log('FHB=' + JSON.stringify({ exp: E, nTrades: trades.length, nTokens: byTok.size, nSellSigs: sellSigs.length, blocked, perToken, share, tickRows, incomplete, noCreate }));
    }
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
