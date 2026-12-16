#!/usr/bin/env node
// 85：做市币「破位/失去做市性质」卖出规则的逐秒原料取数（182 跑，只读）
//   对审计产物（audit.cjs）里「这张票首买是做市币」的全部已成交回合，取买点（fire tick）之后 600 秒的逐秒序列：
//     path[s]  该秒最后一笔可靠 tick 较入场价涨跌 %（无成交秒沿用上一秒）
//     gap64[s] / gap16[s]  逐秒末 FA 键 blockGapLe1Pct64 / blockGapLe1Pct16 复算（含尘门 <0.001 不喂）
//     act10/15/30/60[s]    逐秒末 FA 多粒度活跃度窗（非尘 tick 链序累计，[t-W, t] 闭下界）
//     tps[s]               tradesPerSecSinceLaunch（累计非尘笔数 ÷ 票龄秒）
//     idle[s]              距上笔足额累计（≥0.01B，55s 窗重置）秒数（FA idleSecSinceLastSubstantialTick 同口径）
//     flowBuy/flowSell[s]  该秒 fire tick 之后的买入 / 卖出 BNB 合计
//   另带 fire 帧因子读数（tf 子集 + entryAct30 复算）供对账；以及 FIFO 还原的基线实际离场。
// 用法：RJ_ROOT=<工作树> node 85-mm-breakdown-path.cjs <实验id> <audit.jsonl.gz> <tick 缓存目录> <输出 jsonl.gz> [首买类型id,…]
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));

const [EXP, AUDIT, CACHE_DIR, OUT, TYPES_RAW] = process.argv.slice(2);
if (!EXP || !AUDIT || !CACHE_DIR || !OUT) { console.error('用法：85-mm-breakdown-path.cjs <实验id> <audit.jsonl.gz> <tick 缓存目录> <输出 jsonl.gz> [首买类型id,…]'); process.exit(2); }
const FIRST_TYPES = new Set((TYPES_RAW || 'market_maker_regular_pit,mm_early_confirm,market_maker_rhythm_pit').split(',').map((s) => s.trim()).filter(Boolean));
const HORIZON_SEC = 600;
const DUST_BNB = 0.001;          // 回测尘 tick 门缺省线（bnb_amount < 0.001 不喂 FA）
const SUBSTANTIAL_BNB = 0.01;    // FA factorParams.substantialTickBnb 缺省
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined));
const isBuy = (t) => t.trade_direction === 'buy' || t.trade_direction === 'BUY';
const tmOf = (t) => Date.parse(t.created_at || t.executed_at);
const r3 = (v) => (Number.isFinite(v) ? +v.toFixed(3) : null);
const r2 = (v) => (Number.isFinite(v) ? +v.toFixed(2) : null);

(async () => {
    const t0 = Date.now();
    const recs = zlib.gunzipSync(fs.readFileSync(AUDIT)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const exec = recs.filter((x) => x.exec && Number.isFinite(x.pnl)).sort((a, b) => a.at.localeCompare(b.at));
    const firstType = {}; for (const x of exec) if (!firstType[x.a]) firstType[x.a] = x.type;
    const mine = exec.filter((x) => FIRST_TYPES.has(firstType[x.a]));
    const tokens = new Set(mine.map((x) => x.a));
    console.log(`审计产物 ${AUDIT}：已成交 ${exec.length} 条｜首买属于 ${[...FIRST_TYPES].join('/')} 的票上的回合 ${mine.length} 条 / ${tokens.size} 票`);

    // ── tick 缓存：只留需要的票 ──
    const byToken = new Map();
    let rows = 0, noAddrField = 0;
    for (const plat of ['fourmeme', 'flap']) {
        for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
            const f = path.join(CACHE_DIR, name);
            if (!fs.existsSync(f)) continue;
            const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
            for await (const line of rl) {
                if (!line) continue;
                rows++;
                const i0 = line.indexOf('"token_address"');
                if (i0 < 0) { noAddrField++; continue; }
                const a = line.slice(i0, i0 + 90).toLowerCase();
                let hit = null;
                for (const t of tokens) if (a.includes(t)) { hit = t; break; }
                if (!hit) continue;
                const t = JSON.parse(line);
                if (String(t.token_address).toLowerCase() !== hit) continue;
                let arr = byToken.get(hit); if (!arr) { arr = []; byToken.set(hit, arr); }
                arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bn: t.block_number, li: t.log_index, bnb: num(t.bnb_amount), tradeTypeBuy: t.trade_type === 'BUY' || t.trade_type === 'buy' });
            }
        }
    }
    for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn == null) t.bn = -1; if (t.li == null) t.li = i; }); arr.sort((x, y) => x.bn - y.bn || x.li - y.li); }
    console.log(`tick 缓存装载：${rows} 行 / 取中 ${byToken.size} 票（${((Date.now() - t0) / 1000).toFixed(1)}s）`);

    // ── DB：成交 + 已成交卖信号 ──
    const db = dbManager.getClient();
    const trades = [];
    for (let off = 0; ; off += 1000) {
        const r = await db.from('trades').select('*').eq('experiment_id', EXP).order('created_at').order('id').limit(1000).range(off, off + 999);
        if (r.error) throw new Error(r.error.message);
        trades.push(...r.data);
        if (r.data.length < 1000) break;
    }
    const sellSig = new Map();
    let lastId = null;
    for (;;) {
        let q = db.from('strategy_signals').select('id,executed,metadata').eq('experiment_id', EXP).eq('signal_type', 'SELL').eq('executed', true).order('id', { ascending: true }).limit(500);
        if (lastId) q = q.gt('id', lastId);
        const r = await q;
        if (r.error) throw new Error(r.error.message);
        for (const s of r.data) { const m = s.metadata || {}; sellSig.set(String(s.id), { leg: m.strategyId || null, spt: m.sellPointType && m.sellPointType.type ? String(m.sellPointType.type) : null }); }
        if (r.data.length < 500) break;
        lastId = r.data[r.data.length - 1].id;
    }
    console.log(`成交 ${trades.length} 行｜已成交卖信号 ${sellSig.size} 条`);

    // ── 逐票 FIFO：还原每个买入成交（回合）的实际离场 ──
    const roundsAll = [];
    const byTok = new Map();
    for (const t of trades) {
        if (t.trade_status !== 'success') continue;
        const a = String(t.token_address).toLowerCase();
        if (!tokens.has(a)) continue;
        if (!byTok.has(a)) byTok.set(a, []);
        byTok.get(a).push(t);
    }
    for (const [a, list] of byTok) {
        const sorted = [...list].sort((x, y) => (tmOf(x) - tmOf(y)) || String(x.id).localeCompare(String(y.id)));
        const queue = [];
        for (const t of sorted) {
            const tm = tmOf(t);
            if (isBuy(t)) {
                const out = Number(t.output_amount || 0), cost = Number(t.input_amount || 0);
                if (!(out > 0)) continue;
                const round = { sid: t.metadata && t.metadata.signalId ? String(t.metadata.signalId) : null, a, tm, cost, tokens: out, exits: [] };
                roundsAll.push(round);
                queue.push({ tokens: out, round, unit: cost / out });
            } else {
                let need = Number(t.input_amount || 0);
                const bnb = Number(t.output_amount || 0);
                const seg = [];
                for (const b of queue) { if (need <= 0) break; const take = Math.min(need, b.tokens); if (take > 0) { seg.push({ b, take }); need -= take; } }
                const total = seg.reduce((s, x) => s + x.take, 0);
                if (total <= 0) continue;
                const ss = t.signal_id ? sellSig.get(String(t.signal_id)) : null;
                for (const { b, take } of seg) {
                    b.tokens -= take;
                    const outPerTok = bnb / total;
                    b.round.exits.push({ tm, pct: b.unit > 0 ? (outPerTok / b.unit - 1) * 100 : null, tokens: take, leg: ss ? ss.leg : null, spt: ss ? ss.spt : null });
                }
                while (queue.length && queue[0].tokens <= 1e-11) queue.shift();
            }
        }
    }

    // ── 逐回合输出 ──
    const out = [];
    let noTick = 0, noBuy = 0, byTime = 0;
    const claimed = new Set();
    for (const x of mine) {
        const rec = { id: x.id, a: x.a, sym: x.sym, type: x.type, firstType: firstType[x.a], at: x.at, pnl: +x.pnl.toFixed(6), asis: x.asis, cost: x.cost, pnlPct: x.cost ? r3(100 * x.pnl / x.cost) : null };
        const arr = byToken.get(x.a);
        const entry = x.oc && Number.isFinite(x.oc.entry) ? x.oc.entry : null;
        let fire = null;
        if (arr && Array.isArray(x.ft)) fire = arr.find((t) => t.bn === x.ft[0] && t.li === x.ft[1]) || null;
        rec.entry = entry; rec.fireMs = fire ? fire.ms : null;
        // fire 帧对账用（审计因子表读数）
        rec.tf = x.tf ? {
            tokenAgeSec: x.tf.tokenAgeSec, actTotalBnb: x.tf.actTotalBnb,
            actTotalBnb15s: x.tf.actTotalBnb15s, actTotalBnb30s: x.tf.actTotalBnb30s, actTotalBnb60s: x.tf.actTotalBnb60s,
            blockGapLe1Pct16: x.tf.blockGapLe1Pct16, blockGapLe1Pct64: x.tf.blockGapLe1Pct64,
            tradesPerSecSinceLaunch: x.tf.tradesPerSecSinceLaunch, currentVsLaunchPct: x.tf.currentVsLaunchPct,
            bundle2WalletBnbSharePct: x.tf.bundle2WalletBnbSharePct, marketCap: x.tf.marketCap, tradedBlkCount: x.tf.tradedBlkCount,
            sinceLaunchTrades: x.tf.sinceLaunchTrades, minMaxBlockSpan: x.tf.minMaxBlockSpan,
            firstBlockBuySupplyPct: x.tf.firstBlockBuySupplyPct, launchBundleClusterSharePct: x.tf.launchBundleClusterSharePct,
        } : null;
        if (!fire || !(entry > 0)) { noTick++; rec.path = null; }
        else {
            // createdAtMs 锚：fire 帧 signal at - tf.tokenAgeSec（与审计因子表同锚）；缺则按 fire 时刻
            const createdMs = x.tf && Number.isFinite(x.tf.tokenAgeSec) ? Date.parse(x.at) - x.tf.tokenAgeSec * 1000 : fire.ms;
            const perSec = new Array(HORIZON_SEC);
            const gapSec = new Array(HORIZON_SEC), gap16Sec = new Array(HORIZON_SEC);
            const act10Sec = new Array(HORIZON_SEC), act15Sec = new Array(HORIZON_SEC), act30Sec = new Array(HORIZON_SEC), act60Sec = new Array(HORIZON_SEC);
            const tpsSec = new Array(HORIZON_SEC), idleSec = new Array(HORIZON_SEC);
            const buySec = new Array(HORIZON_SEC).fill(0), sellSec = new Array(HORIZON_SEC).fill(0);
            const ring = [];           // blockGapRing（最近 64，同 FA）
            const actEvents = [];      // {ts, bnb} 链序已见非尘 tick（同 FA._activityEvents）
            let lastBn = null, gapFire = null, gapFire16 = null, totalTrades = 0;
            let lastSubstantialAt = null, recentCumBnb = 0, recentCumStartTs = null;
            let entryAct30 = null, fireAct10 = null, fireAct15 = null, fireAct30 = null, fireAct60 = null, fireTps = null, fireIdle = null;
            const gapVal = () => (ring.length >= 2 ? 100 * ring.reduce((a, g) => a + (g <= 1 ? 1 : 0), 0) / ring.length : null);
            const gapVal16 = () => (ring.length >= 2 ? 100 * ring.slice(-16).reduce((a, g) => a + (g <= 1 ? 1 : 0), 0) / ring.slice(-16).length : null);
            for (const t of arr) {
                const after = t.bn > fire.bn || (t.bn === fire.bn && t.li >= fire.li); // 链上序在 fire tick 之后（含 fire tick）
                const dust = !(t.bnb !== undefined && t.bnb >= DUST_BNB);
                if (!dust) {
                    if (lastBn !== null) { ring.push(Math.max(0, t.bn - lastBn)); if (ring.length > 64) ring.shift(); }
                    lastBn = t.bn;
                    totalTrades++;
                    actEvents.push({ ts: t.ms, bnb: t.bnb });
                    // FA 足额累计水位
                    if (recentCumStartTs != null && t.ms - recentCumStartTs > 55000) { recentCumBnb = 0; recentCumStartTs = t.ms; }
                    recentCumBnb += t.bnb;
                    if (recentCumStartTs == null) recentCumStartTs = t.ms;
                    if (recentCumBnb >= SUBSTANTIAL_BNB) { lastSubstantialAt = lastSubstantialAt === null ? t.ms : Math.max(lastSubstantialAt, t.ms); recentCumBnb = 0; recentCumStartTs = t.ms; }
                }
                if (!after) continue;
                if (gapFire === null) {
                    gapFire = r3(gapVal()); gapFire16 = r3(gapVal16());
                    // fire 帧读数（链序截至 fire tick 含）：act10 / entryAct30 / tps / idle
                    const nowMs = t.ms;
                    fireAct10 = 0; fireAct15 = 0; fireAct60 = 0;
                    for (const e of actEvents) {
                        if (e.ts >= nowMs - 60000) {
                            fireAct60 += e.bnb;
                            if (e.ts >= nowMs - 30000) { fireAct30 = (fireAct30 || 0) + e.bnb; if (e.ts >= nowMs - 15000) { fireAct15 += e.bnb; if (e.ts >= nowMs - 10000) fireAct10 += e.bnb; } }
                        }
                    }
                    entryAct30 = 0;
                    for (const e of actEvents) if (e.ts >= nowMs - 30000 && e.ts <= nowMs) entryAct30 += e.bnb;
                    const ageS = (nowMs - createdMs) / 1000;
                    fireTps = ageS > 0 ? parseFloat((totalTrades / ageS).toFixed(4)) : null;
                    fireIdle = lastSubstantialAt !== null ? Math.max((nowMs - lastSubstantialAt) / 1000, 0) : null;
                }
                if (t.bn === fire.bn && t.li === fire.li) continue; // fire tick 自己不计入「买入后」资金流/序列快照
                const s = Math.floor((t.ms - fire.ms) / 1000);
                if (s < 0) continue;
                if (s >= HORIZON_SEC) break;
                const isBuyTick = t.tradeTypeBuy === true;
                if (t.bnb > 0) { if (isBuyTick) buySec[s] += t.bnb; else sellSec[s] += t.bnb; }
                // 每个非尘 tick（无论可靠价）都推进活跃度快照
                if (!dust) {
                    const nowMs = t.ms;
                    let a10 = 0, a15 = 0, a30 = 0, a60 = 0;
                    for (const e of actEvents) {
                        if (e.ts >= nowMs - 60000) {
                            a60 += e.bnb;
                            if (e.ts >= nowMs - 30000) { a30 += e.bnb; if (e.ts >= nowMs - 15000) { a15 += e.bnb; if (e.ts >= nowMs - 10000) a10 += e.bnb; } }
                        }
                    }
                    act10Sec[s] = a10; act15Sec[s] = a15; act30Sec[s] = a30; act60Sec[s] = a60;
                    const ageS = (nowMs - createdMs) / 1000;
                    tpsSec[s] = ageS > 0 ? parseFloat((totalTrades / ageS).toFixed(4)) : null;
                    idleSec[s] = lastSubstantialAt !== null ? Math.max((nowMs - lastSubstantialAt) / 1000, 0) : null;
                    gapSec[s] = gapVal(); gap16Sec[s] = gapVal16();
                }
                if (!(t.p > 0) || t.out) continue;
                perSec[s] = (t.p / entry - 1) * 100;
            }
            const p = new Array(HORIZON_SEC).fill(null), g = new Array(HORIZON_SEC).fill(null), g16 = new Array(HORIZON_SEC).fill(null);
            const f = (src, fireVal) => { const a = new Array(HORIZON_SEC).fill(null); let last = fireVal, seen = fireVal != null; for (let s = 0; s < HORIZON_SEC; s++) { if (src[s] !== undefined && src[s] !== null) { last = src[s]; seen = true; } a[s] = seen ? r3(last) : null; } return a; };
            let last = 0, lastG = gapFire, lastG16 = gapFire16, seen = false;
            for (let s = 0; s < HORIZON_SEC; s++) {
                if (perSec[s] !== undefined) { last = perSec[s]; seen = true; }
                if (gapSec[s] !== undefined && gapSec[s] !== null) lastG = gapSec[s];
                if (gap16Sec[s] !== undefined && gap16Sec[s] !== null) lastG16 = gap16Sec[s];
                p[s] = seen ? r3(last) : 0; g[s] = r3(lastG); g16[s] = r3(lastG16);
            }
            rec.gapFire = gapFire; rec.gap16Fire = gapFire16;
            rec.fireAct10 = r3(fireAct10); rec.fireAct30 = r3(fireAct30); rec.entryAct30 = r3(entryAct30); rec.fireTps = fireTps; rec.fireIdle = r3(fireIdle);
            rec.path = seen ? p : null;
            rec.gap = g; rec.gap16 = g16;
            rec.act10 = f(act10Sec, r3(fireAct10)); rec.act15 = f(act15Sec, r3(fireAct15)); rec.act30 = f(act30Sec, r3(fireAct30)); rec.act60 = f(act60Sec, r3(fireAct60));
            rec.tps = f(tpsSec, fireTps); rec.idle = f(idleSec, r3(fireIdle));
            rec.flow = [buySec.map((v) => +v.toFixed(4)), sellSec.map((v) => +v.toFixed(4))];
            // ── 时间衰减读数（引擎在虚拟时刻 now=fireMs+s*1000 的因子读数口径；含无 tick 秒）──
            //   act* 窗随 now 滑出（stalled 1s 扫描在断流期按扫描时刻 buildFactorMap）；tps 随票龄衰减；
            //   idle = 距上笔足额累计 tick 的秒数（FA 同口径随 now 走钟）；hasTick=该秒是否有 tick 到达（尘 tick 也触发卖腿评估）。
            const evs = arr.filter((t) => t.bnb !== undefined && t.bnb >= DUST_BNB);
            const hasTick = new Array(HORIZON_SEC).fill(0);
            for (const t of arr) {
                if (t.ms <= fire.ms) continue;
                const s = Math.floor((t.ms - fire.ms) / 1000);
                if (s >= 0 && s < HORIZON_SEC) hasTick[s] = 1;
            }
            const subMarks = [];
            { let lsa = null, cBnb = 0, cStart = null;
              for (const t of evs) {
                if (cStart != null && t.ms - cStart > 55000) { cBnb = 0; cStart = t.ms; }
                cBnb += t.bnb; if (cStart == null) cStart = t.ms;
                if (cBnb >= SUBSTANTIAL_BNB) { lsa = lsa === null ? t.ms : Math.max(lsa, t.ms); cBnb = 0; cStart = t.ms; }
                subMarks.push({ ms: t.ms, lsa });
              } }
            const dA10 = new Array(HORIZON_SEC).fill(null), dA15 = new Array(HORIZON_SEC).fill(null);
            const dA30 = new Array(HORIZON_SEC).fill(null), dA60 = new Array(HORIZON_SEC).fill(null);
            const dTps = new Array(HORIZON_SEC).fill(null), dIdle = new Array(HORIZON_SEC).fill(null);
            const dAnchor = new Array(HORIZON_SEC).fill(null);
            for (let s = 0; s < HORIZON_SEC; s++) {
                const nowMs = fire.ms + s * 1000;
                let a10 = 0, a15 = 0, a30 = 0, a60 = 0, n = 0, lastBuyDir = null;
                for (const t of evs) {
                    if (t.ms > nowMs) break;
                    n++; lastBuyDir = t.tradeTypeBuy === true ? 1 : 0;
                    if (t.ms >= nowMs - 60000) {
                        a60 += t.bnb;
                        if (t.ms >= nowMs - 30000) { a30 += t.bnb; if (t.ms >= nowMs - 15000) { a15 += t.bnb; if (t.ms >= nowMs - 10000) a10 += t.bnb; } }
                    }
                }
                dA10[s] = r3(a10); dA15[s] = r3(a15); dA30[s] = r3(a30); dA60[s] = r3(a60);
                const ageS = (nowMs - createdMs) / 1000;
                dTps[s] = ageS > 0 ? parseFloat((n / ageS).toFixed(4)) : null;
                let lsa = null;
                for (const m of subMarks) { if (m.ms > nowMs) break; lsa = m.lsa; }
                dIdle[s] = lsa !== null ? Math.max(0, (nowMs - lsa) / 1000) : null;
                dAnchor[s] = lastBuyDir;
            }
            rec.hasTick = hasTick; rec.anchorBuy = dAnchor;
            rec.act10 = dA10; rec.act15 = dA15; rec.act30 = dA30; rec.act60 = dA60;
            rec.tps = dTps; rec.idle = dIdle;
        }
        // 实际离场（FIFO）
        let rs = roundsAll.filter((r) => r.sid === String(x.id));
        if (!rs.length) {
            const sm = Date.parse(x.at);
            rs = roundsAll.filter((r) => !r.sid && r.a === x.a && Math.abs(r.tm - sm) <= 60000 && !claimed.has(r));
            if (rs.length) byTime++;
        }
        for (const r of rs) claimed.add(r);
        if (!rs.length) { noBuy++; rec.actual = null; }
        else {
            const tot = rs.reduce((s, r) => s + r.tokens, 0);
            const cost = rs.reduce((s, r) => s + r.cost, 0);
            const buyMs = Math.min(...rs.map((r) => r.tm));
            const exits = [];
            for (const r of rs) for (const e of r.exits) exits.push({ sec: r3((e.tm - buyMs) / 1000), pct: r3(e.pct), leg: e.leg, spt: e.spt, share: r3(e.tokens / tot) });
            exits.sort((a, b) => a.sec - b.sec);
            rec.cost = +cost.toFixed(6);
            rec.actual = { pnlPct: cost > 0 ? r3(100 * rec.pnl / cost) : null, buyLagSec: rec.fireMs != null ? r3((buyMs - rec.fireMs) / 1000) : null, exits };
        }
        out.push(rec);
    }
    fs.writeFileSync(OUT, zlib.gzipSync(Buffer.from(out.map((r) => JSON.stringify(r)).join('\n'))));
    console.log(`PATH_OK ${OUT}｜exp ${EXP}｜回合 ${out.length}｜无 fire tick / 入场价 ${noTick}｜没配到买入成交 ${noBuy}（按时刻回落配到 ${byTime}）｜缓存行缺 token_address 字段 ${noAddrField}｜用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (noAddrField > 0) { console.error(`FATAL tick 缓存里有 ${noAddrField} 行没有 token_address 字段——字段名可能变了，路径不可信`); process.exit(1); }
    process.exit(0);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
