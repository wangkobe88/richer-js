#!/usr/bin/env node
// 71：做市币「买入后快止损」的逐秒价格路径取数（T313 续二十三；182 跑，只读）
//   对审计产物（audit.cjs）里「这张票首买是做市币」的全部已成交回合，取买点之后 600 秒的逐秒价格路径（较 fire tick 价的涨跌 %），
//   并按 FIFO 口径（scripts/tmp-round-pnl.cjs 同款）还原基线里这个回合实际是怎么离场的——哪条卖腿、买入后第几秒、离场价较买价多少。
//   供本地按「买入后 N 秒内已跌 ≥X% 就离场」的各种参数做静态模拟（71b-mm-faststop-sim.js）。
//   ⚠静态模拟只定方向：没建模滑点、分卡、被早卖后不再发生的回补——落地须引擎对拍。
// 用法：RJ_ROOT=<工作树> node scripts/mm-gate-audit/71-mm-faststop-path.cjs <实验id> <audit.jsonl.gz> <tick 缓存目录> <输出 jsonl.gz> [首买类型id,…]
//   首买类型缺省 = market_maker_regular_pit,market_maker_rhythm_pit；「首买」= 这张票在本实验里最早的一条已成交买信号的类型
//   （卖腿的 boughtByPointType 首买定终身——首买是做市币的票，其后回补回合的仓位同样受做市专属卖腿管）。
//   每条输出：回合 id / 票 / 本回合类型 + 首买类型 / pnl / 入场价（fire tick 可靠价 = 审计 oc.entry）/ fire tick 时刻 /
//            cost（买入成交成本 BNB）/ actual={pnlPct, buyLagSec, exits:[{sec, pct, leg, spt, share}]} /
//            path=[0..599]（逐秒：该秒最后一笔可靠 tick 较入场价的涨跌 %；无成交的秒沿用上一秒的价；买点之后一笔成交都没有 = null）
//            gap=[0..599]（逐秒：该秒末 FA 键 blockGapLe1Pct64 的复算值——最近 64 个「相邻两笔非尘 tick 块号差」里 ≤1 的占比 %，与做市形态破位腿同一把尺）/ gapFire（fire tick 处的复算值，用来跟审计因子表对账）
//            flow=[buy[0..599], sell[0..599]]（逐秒：该秒内 fire tick 之后〔不含 fire tick〕买入 / 卖出 tick 的 BNB 额合计——用来看买入后资金流向）
//            gap16=[0..599]（逐秒：该秒末 FA 键 blockGapLe1Pct16 的复算值——同一个环的末尾 16 个间隔里 ≤1 的占比 %，普通做市币判据用的那把尺；环不足 16 个时按现有的算）
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));

const [EXP, AUDIT, CACHE_DIR, OUT, TYPES_RAW] = process.argv.slice(2);
if (!EXP || !AUDIT || !CACHE_DIR || !OUT) { console.error('用法：71-mm-faststop-path.cjs <实验id> <audit.jsonl.gz> <tick 缓存目录> <输出 jsonl.gz> [首买类型id,…]'); process.exit(2); }
const FIRST_TYPES = new Set((TYPES_RAW || 'market_maker_regular_pit,market_maker_rhythm_pit').split(',').map((s) => s.trim()).filter(Boolean));
const HORIZON_SEC = 600;
const DUST_BNB = 0.001; // 回测尘门同线：尘 tick 不进 FA.processTick，也就不推块间隔环
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined));
const isBuy = (t) => t.trade_direction === 'buy' || t.trade_direction === 'BUY';
const tmOf = (t) => Date.parse(t.created_at || t.executed_at);
const r3 = (v) => (Number.isFinite(v) ? +v.toFixed(3) : null);

(async () => {
    const t0 = Date.now();
    // ── 审计产物：全部已成交信号；按票的首买类型筛出本票要的回合 ──
    const recs = zlib.gunzipSync(fs.readFileSync(AUDIT)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const exec = recs.filter((x) => x.exec && Number.isFinite(x.pnl)).sort((a, b) => a.at.localeCompare(b.at));
    const firstType = {}; for (const x of exec) if (!firstType[x.a]) firstType[x.a] = x.type;
    const mine = exec.filter((x) => FIRST_TYPES.has(firstType[x.a]));
    const tokens = new Set(mine.map((x) => x.a));
    console.log(`审计产物 ${AUDIT}：已成交 ${exec.length} 条｜首买属于 ${[...FIRST_TYPES].join('/')} 的票上的回合 ${mine.length} 条 / ${tokens.size} 票`);
    // ── tick 缓存：只留需要的票（全量 tick，含尘；价格路径只取可靠价）──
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
                if (i0 < 0) { noAddrField++; continue; } // 字段名变了就不认——结束行报数，别静默少 tick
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
    // ── DB：成交 + 已成交卖信号（卖腿位置 id / 卖出点位类型）──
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
    const roundsAll = []; // {sid, a, tm, cost, tokens, exits:[{tm, pct, tokens, leg, spt}]}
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
                    const outPerTok = bnb / total; // BNB / token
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
        const rec = { id: x.id, a: x.a, sym: x.sym, type: x.type, firstType: firstType[x.a], at: x.at, pnl: +x.pnl.toFixed(6), asis: x.asis };
        // 逐秒路径
        const arr = byToken.get(x.a);
        const entry = x.oc && Number.isFinite(x.oc.entry) ? x.oc.entry : null;
        let fire = null;
        if (arr && Array.isArray(x.ft)) fire = arr.find((t) => t.bn === x.ft[0] && t.li === x.ft[1]) || null;
        rec.entry = entry; rec.fireMs = fire ? fire.ms : null;
        if (!fire || !(entry > 0)) { noTick++; rec.path = null; }
        else {
            const perSec = new Array(HORIZON_SEC);
            const gapSec = new Array(HORIZON_SEC);
            const gap16Sec = new Array(HORIZON_SEC);
            const buySec = new Array(HORIZON_SEC).fill(0), sellSec = new Array(HORIZON_SEC).fill(0);
            // 块间隔环：按链上序（=回测喂 FA 的顺序）喂全史非尘 tick，口径同 FA.processTick（负间隔钳 0、留最近 64 个）
            const ring = [];
            let lastBn = null, gapFire = null, gapFire16 = null;
            const gapVal = () => (ring.length >= 2 ? 100 * ring.reduce((a, g) => a + (g <= 1 ? 1 : 0), 0) / ring.length : null);
            const gapVal16 = () => (ring.length >= 2 ? 100 * ring.slice(-16).reduce((a, g) => a + (g <= 1 ? 1 : 0), 0) / ring.slice(-16).length : null);
            for (const t of arr) {
                const after = t.bn > fire.bn || (t.bn === fire.bn && t.li >= fire.li); // 链上序在 fire tick 之后（含 fire tick 本身）
                if (t.bn != null && t.bnb !== undefined && t.bnb >= DUST_BNB) {
                    if (lastBn !== null) { ring.push(Math.max(0, t.bn - lastBn)); if (ring.length > 64) ring.shift(); }
                    lastBn = t.bn;
                }
                if (!after) continue;
                if (gapFire === null) { gapFire = r3(gapVal()); gapFire16 = r3(gapVal16()); } // 首个「之后」的行就是 fire tick 自己
                if (t.bn === fire.bn && t.li === fire.li) continue; // fire tick 自己不计入「买入后」的资金流
                const s = Math.floor((t.ms - fire.ms) / 1000);
                if (s < 0 || s >= HORIZON_SEC) break;
                const isBuyTick = t.tradeTypeBuy === true;
                if (t.bnb > 0) { if (isBuyTick) buySec[s] += t.bnb; else sellSec[s] += t.bnb; }
                if (!(t.p > 0) || t.out) continue;
                perSec[s] = (t.p / entry - 1) * 100;
                gapSec[s] = gapVal();
                gap16Sec[s] = gapVal16();
            }
            const p = new Array(HORIZON_SEC).fill(null), g = new Array(HORIZON_SEC).fill(null);
            const g16 = new Array(HORIZON_SEC).fill(null);
            let last = 0, lastG = gapFire, lastG16 = gapFire16, seen = false;
            for (let s = 0; s < HORIZON_SEC; s++) {
                if (perSec[s] !== undefined) { last = perSec[s]; seen = true; }
                if (gapSec[s] !== undefined && gapSec[s] !== null) lastG = gapSec[s];
                if (gap16Sec[s] !== undefined && gap16Sec[s] !== null) lastG16 = gap16Sec[s];
                p[s] = seen ? r3(last) : 0; g[s] = r3(lastG); g16[s] = r3(lastG16);
            }
            rec.gap16 = g16; rec.gap16Fire = gapFire16;
            rec.path = seen ? p : null;
            rec.gap = g; rec.gapFire = gapFire;
            rec.flow = [buySec.map((v) => +v.toFixed(4)), sellSec.map((v) => +v.toFixed(4))];
            rec.gapTf = x.tf && typeof x.tf.blockGapLe1Pct64 === 'number' ? x.tf.blockGapLe1Pct64 : null;
            rec.gap16Tf = x.tf && typeof x.tf.blockGapLe1Pct16 === 'number' ? x.tf.blockGapLe1Pct16 : null;
        }
        // 实际离场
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
            exits.sort((p, q) => p.sec - q.sec);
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
