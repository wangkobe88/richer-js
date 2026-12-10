#!/usr/bin/env node
/**
 * famous_hold 拦掉的卖信号：拦下之后走势如何（182 跑，只读）。
 *
 * 起因（2026-12-10 用户）：「famous 自己就是绝大部分筹码时，famous_hold 还该不该生效，我认为不应该，
 * 这个需要分析一下……但需要数据支持」。本脚本只取数与算路径统计，结论在本地 t33 分析脚本里出。
 *
 * 每个实验输出一行 `FHB=<json>`：
 *   - trades 该票的成交（引擎官方口径的票级盈亏，ExperimentStatsService.calculateTokenPnL）
 *   - blocked：被 famous_hold 拦下的卖信号逐条（时刻 / 腿 / 价格 / 浮盈 / famous 持仓占比〔单钱包口径取自信号留痕；
 *     合计口径按 ticks 现算（截至那一刻含同一秒），分子分母与 FA famousHoldSharePct 相同〕/ 同拦的别的门 / 之后 60 秒、300 秒的价格路径 /
 *     下一笔实际成交的卖出）
 *   - 首次被拦那一刻「全部卖出」的反事实盈亏 vs 实际盈亏（按成交行口径 = 信号留痕价；⚠它与 tick 的 BNB 价差一个 BNB/USD 倍数）
 * ticks 取该票首笔买入前后一小时（wss_price_ticks，keyset 分页，不排序——拿回来本地按链上序排）。
 *
 * 用法（182）：node scripts/tmp-famous-hold-blocked.cjs <expId|id 前缀> [...] > 输出文件
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
const { ExperimentStatsService } = require(path.join(__dirname, '..', 'src/web/services/ExperimentStatsService.js'));

const DUST = 0.001;
const TICK_CAP = 40000;          // 单票 ticks 上限（超出即抛错——不拿截断的路径冒充完整）
// famous 名单取 182 工作树里的现行文件（与研究用的实验同一份）；合计口径 = famous 钱包正净持仓合计 ÷ 全部钱包正净持仓合计
const FAMOUS = new Set(JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8')).wallets.map((w) => String(w).toLowerCase()));
const PATH_WINDOWS = [['s60', 60 * 1000], ['s300', 300 * 1000]];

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
        // famous_hold 拦下的卖信号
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
        const famTokens = [...new Set(blocked.map((b) => b.token))];
        const tickCache = new Map();
        for (const a of famTokens) {
            const rows = byTok.get(a) || [];
            const firstBuy = rows.filter((t) => isBuy(t)).map((t) => Date.parse(t.created_at)).sort((p, q) => p - q)[0];
            if (firstBuy == null) continue;
            const tk = await fetchAll(() => db.from('wss_price_ticks').select('id,block_time,price_bnb,bnb_amount,trade_type,trader_address,sender_address,token_amount,block_number,log_index,price_outlier')
                .eq('token_address', a).gte('block_time', iso(firstBuy - 2000)).lte('block_time', iso(firstBuy + 3600 * 1000)));
            if (tk.length >= TICK_CAP) throw new Error(`${a} ticks 超上限 ${TICK_CAP}`);
            const arr = [];
            for (const k of tk) {
                const p = Number(k.price_bnb), bn = Number(k.bnb_amount || 0);
                if (!(p > 0) || !(bn >= DUST) || k.price_outlier) continue;   // 价格路径只用可靠价（outlier 行不参与）
                arr.push({ t: Date.parse(k.block_time), p, bn, tk: Number(k.token_amount || 0), buy: /buy/i.test(k.trade_type), w: String(k.sender_address || k.trader_address || '').toLowerCase(), bn_: Number(k.block_number), li: k.log_index != null ? Number(k.log_index) : -1 });
            }
            arr.sort((x, y) => x.bn_ - y.bn_ || x.li - y.li || x.t - y.t);
            tickCache.set(a, arr);
        }
        // 逐条：路径 + 下一笔实际卖出
        const pathStats = (arr, T, P) => {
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
            // 确认窗的粗略代理：3 秒后的第一句 tick 的价
            let p3 = null;
            for (const k of arr) { if (k.t >= T + 3000) { p3 = k.p; break; } }
            o.p3 = p3 ? p3 / P : null;
            return o;
        };
        for (const b of blocked) {
            const arr = tickCache.get(b.token) || [];
            b.famSum = null;
            // ★计价单位：信号留痕的 price 与成交价是美元口径，ticks 的 price_bnb 是 BNB——路径一律以「被拦那一秒
            //   （含）之前最后一句可靠价 tick」为基准价 pT（BNB），只用 tick 之间的比值；美元/BNB 比留痕备查
            let pT = null;
            for (const k of arr) { if (k.t <= b.T) pT = k.p; else break; }
            b.pT = pT;
            b.usdPerBnb = pT ? b.price / pT : null;
            b.path = pT ? pathStats(arr, b.T, pT) : null;
            b.ticksAfter = arr.filter((k) => k.t > b.T).length;
            const sells = (byTok.get(b.token) || []).filter((t) => !isBuy(t)).map((t) => ({ t: Date.parse(t.created_at), price: priceOf(t), cards: (t.metadata || {}).cardTrade || null })).filter((x) => x.price > 0).sort((p, q) => p.t - q.t);
            const nx = sells.find((x) => x.t > b.T);
            b.next = nx ? { dt: (nx.t - b.T) / 1000, r: nx.price / b.price, cards: nx.cards } : null;
        }
        // 截至被拦那一刻（含同一秒的 tick）的 famous 合计持仓占比：逐票单趟，分子分母与 FA famousHoldSharePct 相同
        for (const [a, arr] of tickCache) {
            const bs = blocked.filter((b) => b.token === a).sort((p, q) => p.T - q.T);
            const net = new Map();
            let posSum = 0, famNet = 0, i = 0;
            for (const b of bs) {
                for (; i < arr.length && arr[i].t <= b.T; i++) {
                    const k = arr[i], old0 = net.get(k.w) || 0, nw = old0 + (k.buy ? k.tk : -k.tk);
                    net.set(k.w, nw);
                    if (old0 > 0) posSum -= old0;
                    if (nw > 0) posSum += nw;
                    if (FAMOUS.has(k.w)) { if (old0 > 0) famNet -= old0; if (nw > 0) famNet += nw; }
                }
                b.famSum = posSum > 0 ? famNet / posSum * 100 : 0;
            }
        }
        // 票级：实际盈亏 vs 「首次被 famous_hold 拦下那一刻全部卖出」
        const perToken = {};
        for (const a of famTokens) {
            const rows = byTok.get(a) || [];
            const official = svc.calculateTokenPnL(a, trades);
            const actual = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : null;
            const bs = blocked.filter((b) => b.token === a).sort((p, q) => p.T - q.T);
            const first = bs[0];
            let cf = null;
            if (first && first.pT > 0) {
                let tok = 0, bnbIn = 0, bnbOut = 0;
                for (const t of rows) {
                    const T = Date.parse(t.created_at);
                    if (isBuy(t)) { tok += Number(t.output_amount || 0); bnbIn += Number(t.input_amount || 0); }
                    else if (T < first.T) { tok -= Number(t.input_amount || 0); bnbOut += Number(t.output_amount || 0); }
                }
                // ⚠成交行自己就是一套自洽的记账：买入 output（「token 数」）= 花掉的 BNB ÷ 留痕价（美元口径），
                //   卖出 output（BNB）= 卖出的「token 数」× 同一个留痕价。所以反事实要用信号留痕价 first.price（与成交行同口径），
                //   不能用 tick 的 BNB 价——两套口径的「token 数」差着 BNB/USD 那一倍数。tick 价只用来算路径比值。
                cf = { T: first.T, P: first.price, profit: first.profit, remainingTokens: tok, pnlSellAll: bnbOut + tok * first.price - bnbIn,
                    pnlSellAll3s: first.path && first.path.p3 ? bnbOut + tok * first.price * first.path.p3 - bnbIn : null };
            }
            perToken[a] = { sym: (rows[0] && rows[0].token_symbol) || (first && first.sym) || null, actual, spent: official ? official.totalSpent : null, cf, nBlocked: bs.length };
        }
        console.log('FHB=' + JSON.stringify({ exp: E, nTrades: trades.length, nTokens: byTok.size, nSellSigs: sellSigs.length, blocked, perToken, tickRows: [...tickCache.values()].reduce((s, a) => s + a.length, 0) }));
    }
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
