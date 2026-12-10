#!/usr/bin/env node
/**
 * 成交买点「买之前的筹码留存」特征（182 跑，只读）。
 *
 * 起因（2026-12-10）：阿喵特拉斯 0x5b4c79aa… 被「Famous 冷寂坑」腿买入，一眼就是流动性枯竭的非做市票——
 * 第一波 4 分钟内买完就砸完、沉默 3 小时、再来一波 4 分钟的快进快出、点火后往我们手里砸。
 * 买点那一刻能看到的，归根到底是「之前买过的人还在不在」。本脚本给每张成交票在首笔买入前 3 秒那一刻算：
 *   - 买之前：买过 / 卖过的总额、买过的钱包数、「像样买家」（累计买入 ≥ 0.03 B）里仍持有的比例（按钱包数、按 token 量）
 *   - 近 30 分钟：买过 ≥ 0.05 B 的钱包里已经清仓的比例
 *   - 触发前沉默时长、距发行价 / 距最高价
 *   - 触发那一瞬（买点前 3 秒 ~ 买点后 1 秒）：笔数、钱包数、金额、同额并列买单组数
 * ticks 自票创建事件起取（首笔买入前 3 秒之前的历史全量）。每实验输出一行 BRT=<json>，类型与盈亏在本地与 t34 对接。
 *
 * 用法（182）：node scripts/tmp-buy-retention.cjs <expId|前缀> [...] > 输出文件
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));

const DUST = 0.001;
const DECENT_BUY_BNB = 0.03;       // 「像样买家」：累计买入 ≥ 0.03 B
const RECENT_BUY_BNB = 0.05;       // 近 30 分钟「大一点的单」：单笔 ≥ 0.05 B
const HELD_VALUE_BNB = 0.015;      // 像样持仓者：净持仓按当时价折算 ≥ 0.015 B（FA holderDustBnb 同线）
const RECENT_MS = 30 * 60 * 1000;
const PRE_MS = 3000;               // 触发窗：买点前 3 秒 ~ 买点后 1 秒
const TICK_CAP = 90000;

async function fetchAll(mk) {
    const out = []; let cur = null;
    for (;;) {
        let q = mk(); if (cur) q = q.gt('id', cur);
        const { data, error } = await q.order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(error.message);
        if (!data || !data.length) break;
        out.push(...data); if (data.length < 1000) break;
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
const iso = (ms) => new Date(ms).toISOString();

(async () => {
    const db = dbManager.getClient();
    for (const raw of process.argv.slice(2)) {
        const E = await resolveId(db, raw);
        const trades = await fetchAll(() => db.from('trades').select('token_address,token_symbol,trade_direction,trade_status,created_at').eq('experiment_id', E));
        const okT = trades.filter((t) => t.status === 'success' || t.trade_status === 'success');
        const first = new Map();
        for (const t of okT) {
            if (!isBuy(t)) continue;
            const a = String(t.token_address).toLowerCase(), T = Date.parse(t.created_at);
            if (!first.has(a)) first.set(a, { sym: t.token_symbol, T });
            else if (T < first.get(a).T) first.get(a).T = T;
        }
        const out = [];
        for (const [a, { sym, T }] of first) {
            const { data: ev, error: e1 } = await db.from('wss_events').select('block_time').eq('token_address', a).eq('kind', 'token_create').order('block_time', { ascending: true }).limit(1);
            if (e1) throw new Error('wss_events: ' + e1.message);
            const createMs = ev && ev[0] ? Date.parse(ev[0].block_time) : null;
            const lo = (createMs != null ? createMs : T - 3600 * 1000) - 1000, hi = T + 1000;
            const tk = await fetchAll(() => db.from('wss_price_ticks').select('id,block_time,price_bnb,bnb_amount,trade_type,trader_address,sender_address,token_amount,block_number,log_index,price_outlier')
                .eq('token_address', a).gte('block_time', iso(lo)).lte('block_time', iso(hi)));
            if (tk.length >= TICK_CAP) throw new Error(`${a} ticks 超上限`);
            const all = [];
            for (const k of tk) {
                const bn = Number(k.bnb_amount || 0);
                if (!(bn >= DUST)) continue;
                all.push({ t: Date.parse(k.block_time), p: Number(k.price_bnb), bn, tk: Number(k.token_amount || 0), buy: /buy/i.test(k.trade_type), w: String(k.sender_address || k.trader_address || '').toLowerCase(), bn_: Number(k.block_number), li: k.log_index != null ? Number(k.log_index) : -1, ok: !k.price_outlier && Number(k.price_bnb) > 0 });
            }
            all.sort((x, y) => x.bn_ - y.bn_ || x.li - y.li || x.t - y.t);
            const cut = T - PRE_MS;
            const net = new Map();       // w → { tk 净持 token, buy 买入额, buyTk, firstBuyT, lastT }
            let firstP = null, lastOkP = null, maxOkP = null, lastTickT = null;
            let sumBuy = 0, sumSell = 0;
            for (const k of all) {
                if (k.t > cut) break;
                if (k.ok) { if (firstP === null) firstP = k.p; lastOkP = k.p; if (k.p > (maxOkP || 0)) maxOkP = k.p; }
                let o = net.get(k.w); if (!o) { o = { tk: 0, buy: 0, buyTk: 0, firstBuyT: null, lastT: null }; net.set(k.w, o); }
                if (k.buy) { o.tk += k.tk; o.buy += k.bn; o.buyTk += k.tk; sumBuy += k.bn; if (o.firstBuyT === null) o.firstBuyT = k.t; }
                else { o.tk -= k.tk; sumSell += k.bn; }
                o.lastT = k.t; lastTickT = k.t;
            }
            const px = lastOkP || firstP || 0;
            let nBuyers = 0, decent = 0, decentHeld = 0, decentHeldTok = 0, decentBuyTok = 0, decentValue = 0, holders = 0;
            let recent30 = 0, recent30Out = 0, recentAny = 0, recentAnyOut = 0;
            const singleBuy = new Map();   // 近 30 分钟单笔最大买入
            for (const [w, o] of net) {
                if (!(o.buy > 0)) continue;
                nBuyers++;
                if (o.tk > 0) holders++;
                if (o.buy >= DECENT_BUY_BNB) {
                    decent++; decentBuyTok += o.buyTk;
                    if (o.tk > 0) { decentHeld++; decentHeldTok += o.tk; if (o.tk * px >= HELD_VALUE_BNB) decentValue++; }
                }
                if (o.lastT != null && o.lastT >= cut - RECENT_MS && o.firstBuyT != null && o.firstBuyT >= cut - RECENT_MS) {
                    recentAny++; if (o.tk <= 0) recentAnyOut++;
                }
            }
            // 近 30 分钟单笔 ≥ 0.05 B 的买家
            {
                const big = new Map();
                for (const k of all) { if (k.t > cut) break; if (!k.buy || k.t < cut - RECENT_MS || k.bn < RECENT_BUY_BNB) continue; if (!big.has(k.w)) big.set(k.w, 0); big.set(k.w, big.get(k.w) + 1); }
                for (const [w] of big) { recent30++; const o = net.get(w); if (!o || o.tk <= 0) recent30Out++; }
            }
            // 触发那一瞬
            let trigN = 0, trigWallets = new Set(), trigBnb = 0, trigSellN = 0, trigSellBnb = 0;
            const amounts = new Map();
            for (const k of all) { if (k.t <= cut) continue; if (k.t > T + 1000) break; if (k.buy) { trigN++; trigWallets.add(k.w); trigBnb += k.bn; if (!amounts.has(k.bn)) amounts.set(k.bn, new Set()); amounts.get(k.bn).add(k.w); } else { trigSellN++; trigSellBnb += k.bn; } }
            const equalGroups = [...amounts.values()].filter((s) => s.size >= 2).length;
            out.push({ a, sym, T: iso(T), ageSec: createMs != null ? (T - createMs) / 1000 : null,
                nBuyers, holders, sumBuy: +sumBuy.toFixed(4), sumSell: +sumSell.toFixed(4),
                decent, decentHeld, decentValue, decentRetW: decent ? decentHeld / decent : null, decentRetTok: decentBuyTok > 0 ? decentHeldTok / decentBuyTok : null,
                recent30, recent30Out, recentAny, recentAnyOut,
                silenceSec: lastTickT != null ? (cut - lastTickT) / 1000 : null,
                curVsLaunch: firstP ? (lastOkP || firstP) / firstP - 1 : null, fromPeak: maxOkP ? (lastOkP || firstP) / maxOkP - 1 : null,
                trigN, trigWallets: trigWallets.size, trigBnb: +trigBnb.toFixed(4), trigSellN, trigSellBnb: +trigSellBnb.toFixed(4), equalGroups, nTicks: all.length });
        }
        console.log('BRT=' + JSON.stringify({ exp: E, tokens: out }));
    }
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
