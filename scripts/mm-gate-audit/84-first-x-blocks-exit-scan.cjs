#!/usr/bin/env node
// 静态扫描（182 跑，只读零 DB 写）：卖侧硬出口候选——「买后 N 秒内出现原数卖回 / 建仓块买家清仓 → 立即全清」
//   起因：FGHOST 0xfb649245…7777（T331）买点前零卖单（T326 原数往返键读空），买后 1~8 秒 dev 与全体买家原数清仓；
//         引擎 13:59:36 卖出信号被 strong_downtrend_hold 拦（−18.5%）、13:59:48 才以 −42% 全清（pnl −0.0839）。
//   口径：w48 三窗（audit + tick 缓存）；已成交做市类型回合；买点=fire tick（asis.js）；
//         卖侧触发在链上序 fire tick 之后的 tick 上逐笔判定（同 T326 原数卖回口径：token 量 toPrecision(10) 同桶）：
//           exact_same   = 卖单 token 量 = 同钱包此前某笔买入
//           exact_any    = 卖单 token 量 = 同钱包或另一钱包此前某笔买入（T326 exact）
//           exact_cross  = 另一钱包此前某笔买入同量
//           full_exit_prebuyer = 买前有净持仓的钱包累计卖完（净≈0，rtApproxEq 同款 1e-9）
//           firstblk_exit= 创建首块买入钱包清仓（dev/首买代理）
//           big_sell_0.1/0.2/0.3 = 单笔卖出 BNB ≥ 线
//         触发后假设以触发 tick 的 price_bnb 立即全清（不过确认窗/门）；假设盈亏 = cost*(trigPrice/oc.entry − 1)；
//         只在触发时刻 ≤ 实际回合平仓时刻时替换实际 pnl（实际成交时刻由 trades 表 FIFO 推算；pnl 对账 audit）。
// 用法：RJ_ROOT=/home/ubuntu/richer-js node scripts/mm-gate-audit/83-exit-on-sellback-scan.cjs [auditDir=logs/mm-audit-20261215-w48]
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const { locateFire, keyOf } = require(path.join(R, 'scripts/mm-gate-audit/asis.js'));

const AUDIT_DIR = process.argv[2] || path.join(R, 'logs/mm-audit-20261215-w48');
const WINS = ['w1', 'w2', 'w3'];
const DUST = 0.001;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const rtKey = (tok) => Number(tok).toPrecision(10);
const approxEq = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= Math.max(a, b) * 1e-9;

async function loadTicks(dir, wanted) {
    const byToken = new Map();
    let rows = 0;
    for (const plat of ['fourmeme', 'flap']) {
        for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
            const f = path.join(dir, name);
            if (!fs.existsSync(f)) continue;
            const stream = gz ? fs.createReadStream(f).pipe(zlib.createGunzip()) : fs.createReadStream(f);
            const rl = readline.createInterface({ input: stream });
            for await (const line of rl) {
                if (!line) continue;
                const t = JSON.parse(line);
                const a = String(t.token_address).toLowerCase();
                if (!wanted.has(a)) continue;
                rows++;
                let arr = byToken.get(a);
                if (!arr) { arr = []; byToken.set(a, arr); }
                arr.push({
                    ms: Date.parse(t.block_time), p: num(t.price_bnb), bnb: num(t.bnb_amount), tok: num(t.token_amount),
                    bn: num(t.block_number), li: num(t.log_index), buy: t.trade_type === 'buy' || t.trade_type === 'BUY',
                    w: String(t.sender_address || t.trader_address || '').toLowerCase(),
                });
            }
        }
    }
    for (const arr of byToken.values()) {
        arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; });
        arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li);
    }
    return { byToken, rows };
}

async function readAudit(w) {
    const f = path.join(AUDIT_DIR, `audit-${w}.jsonl.gz`);
    if (!fs.existsSync(f)) return [];
    return zlib.gunzipSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

async function fetchTrades(exp) {
    const db = dbManager.getClient();
    const out = [];
    for (let off = 0; ; off += 1000) {
        const r = await db.from('trades').select('*').eq('experiment_id', exp).order('id', { ascending: true }).limit(1000).range(off, off + 999);
        if (r.error) throw new Error(r.error.message);
        out.push(...(r.data || []));
        if (!r.data || r.data.length < 1000) break;
    }
    return out;
}

/** 用 trades 推算每个 signal 回合的平仓时刻（毫秒）与 pnl（FIFO，按票分开；验证与审计 pnl 对账） */
function roundCloseTimes(trades, execSignals) {
    const ok = trades.filter((t) => t.trade_status === 'success');
    const byTok = new Map();
    for (const t of ok) { const a = String(t.token_address).toLowerCase(); if (!byTok.has(a)) byTok.set(a, []); byTok.get(a).push(t); }
    const sigByTok = new Map();
    for (const s of execSignals) { const a = s.a; if (!sigByTok.has(a)) sigByTok.set(a, []); sigByTok.get(a).push(s); }
    for (const arr of sigByTok.values()) arr.sort((p, q) => p.at.localeCompare(q.at));
    const timeOf = (t) => Date.parse(t.created_at || t.executed_at);
    const closeMs = new Map(), pnlOf = new Map(), costOf = new Map();
    for (const [a, list] of byTok) {
        const sigs = sigByTok.get(a) || [];
        const used = new Set();
        const sorted = [...list].sort((x, y) => (timeOf(x) - timeOf(y)) || String(x.id).localeCompare(String(y.id)));
        const queue = [];
        const acc = new Map();
        for (const t of sorted) {
            const isBuy = t.trade_direction === 'buy' || t.trade_direction === 'BUY';
            if (isBuy) {
                const tokens = Number(t.output_amount || 0), cost = Number(t.input_amount || 0);
                if (!(tokens > 0)) continue;
                let sid = (t.metadata && t.metadata.signalId) ? String(t.metadata.signalId) : null;
                if (!sid) {
                    const tm = timeOf(t);
                    let best = null, bestD = Infinity;
                    for (const s of sigs) { if (used.has(s.id)) continue; const d = tm - Date.parse(s.at); if (d >= -1500 && d <= 60000 && Math.abs(d) < Math.abs(bestD)) { best = s; bestD = d; } }
                    if (best) { used.add(best.id); sid = best.id; }
                }
                if (!sid) continue;
                if (!acc.has(sid)) acc.set(sid, { tokens: 0, cost: 0, received: 0, costLeft: 0, tokLeft: 0, closeMs: null });
                const r = acc.get(sid);
                r.tokens += tokens; r.cost += cost; r.costLeft += cost; r.tokLeft += tokens;
                queue.push({ sid, tokens, cost });
            } else {
                let amt = Number(t.input_amount || 0), bnb = Number(t.output_amount || 0);
                let need = amt, total = 0;
                const seg = [];
                for (let i = 0; i < queue.length && need > 0; i++) {
                    const b = queue[i]; const take = Math.min(need, b.tokens);
                    if (take > 0) { seg.push({ b, take }); need -= take; total += take; }
                }
                if (total <= 0) continue;
                for (const { b, take } of seg) {
                    const unit = b.cost / b.tokens;
                    const tokCost = unit * take;
                    b.tokens -= take; b.cost -= tokCost;
                    const r = acc.get(b.sid);
                    if (r) {
                        r.received += bnb * (take / total);
                        r.costLeft -= tokCost;
                        r.tokLeft -= take;
                        if (r.tokLeft <= 1e-9 * Math.max(1, r.tokens) || r.tokLeft <= 1e-11) r.closeMs = timeOf(t);
                    }
                }
                while (queue.length && queue[0].tokens <= 1e-11) queue.shift();
            }
        }
        for (const [sid, r] of acc) {
            if (r.tokLeft > 1e-9 * Math.max(1, r.tokens)) r.closeMs = Infinity; // 未清仓/未平完
            closeMs.set(sid, r.closeMs);
            pnlOf.set(sid, +(r.received + Math.max(0, r.costLeft) - r.cost).toFixed(6));
            costOf.set(sid, +r.cost.toFixed(6));
        }
    }
    return { closeMs, pnlOf };
}

// ── 本轮扫描主体（复用上方 loadTicks / fetchTrades / roundCloseTimes）：首X块买家清仓 × 该钱包买额门槛 × N 秒 ──
const sum = (a) => a.reduce((s, x) => s + x, 0);
const f2 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(4) : '—');

(async () => {
    const items = [];
    for (const w of WINS) {
        const audit = await readAudit(w);
        const s = JSON.parse(fs.readFileSync(path.join(AUDIT_DIR, `audit-${w}.jsonl.gz.summary.json`), 'utf8'));
        const cacheDir = path.isAbsolute(s.cacheDir) ? s.cacheDir : path.join(R, s.cacheDir);
        const types = new Set(['market_maker_regular_pit', 'mm_early_confirm']);
        const mmRows = audit.filter((r) => types.has(r.type));
        const wanted = new Set(mmRows.map((r) => r.a));
        const { byToken, rows: tickRows } = await loadTicks(cacheDir, wanted);
        const trades = await fetchTrades(s.exp);
        const execRows = mmRows.filter((r) => r.exec && r.asis === 'verified' && r.ft);
        const { closeMs } = roundCloseTimes(trades, execRows.map((r) => ({ id: r.id, a: r.a, at: r.at })));
        console.log(`[${w}] 做市信号 ${mmRows.length}｜已成交 verified ${execRows.length}｜tick ${tickRows}｜成交行 ${trades.length}`);
        for (const r of execRows) {
            const arr = byToken.get(r.a);
            if (!arr) continue;
            const loc = locateFire(arr, r.tf || {});
            if (!loc.fire) continue;
            const fire = loc.fire, fireKey = keyOf(fire), fireMs = fire.ms;
            const entryPrice = (r.oc && r.oc.entry) || fire.p;
            if (!(entryPrice > 0)) continue;
            const cost = r.cost || 0.2;
            const actual = r.pnl;
            if (actual === null || actual === undefined) continue;
            const closeAt = closeMs.get(r.id);
            // 买前：块序号（非尘 tick 去重块号）+ 钱包买额/净持仓/首买块索引
            const blockIdx = new Map();
            const walletBuyBnb = new Map(), walletFirstBlkBnb = new Map(), net = new Map(), firstBuyIdx = new Map();
            let lastGoodP = fire.p > 0 ? fire.p : null;
            for (const t of arr) {
                if (keyOf(t) > fireKey) break;
                const amt = t.bnb === null ? 0 : t.bnb;
                if (amt < DUST) continue;
                if (t.p > 0) lastGoodP = t.p;
                if (t.bn !== null && !blockIdx.has(t.bn)) blockIdx.set(t.bn, blockIdx.size);
                const tok = t.tok || 0;
                if (!(tok > 0)) continue;
                const w = t.w;
                if (t.buy) {
                    if (!firstBuyIdx.has(w)) firstBuyIdx.set(w, blockIdx.get(t.bn));
                    walletBuyBnb.set(w, (walletBuyBnb.get(w) || 0) + amt);
                    if (blockIdx.get(t.bn) === 0) walletFirstBlkBnb.set(w, (walletFirstBlkBnb.get(w) || 0) + amt);
                    net.set(w, (net.get(w) || 0) + tok);
                } else {
                    net.set(w, (net.get(w) || 0) - tok);
                }
            }
            const preFireNet = new Map(net);
            const events = [];
            for (const t of arr) {
                if (keyOf(t) <= fireKey) continue;
                if (t.ms > fireMs + 600000) break;
                const amt = t.bnb === null ? 0 : t.bnb;
                if (amt < DUST) continue;
                const price = t.p > 0 ? t.p : lastGoodP;
                if (t.p > 0) lastGoodP = t.p;
                const tok = t.tok || 0;
                if (!(tok > 0)) continue;
                const w = t.w;
                if (t.buy) {
                    walletBuyBnb.set(w, (walletBuyBnb.get(w) || 0) + amt);
                    net.set(w, (net.get(w) || 0) + tok);
                } else {
                    const after = (net.get(w) || 0) - tok;
                    net.set(w, after);
                    const pre = preFireNet.get(w) || 0;
                    if (pre > 0 && after <= Math.max(1e-9 * pre, 1e-9)) {
                        events.push({ dt: Math.max(0, t.ms - fireMs), price, firstIdx: firstBuyIdx.has(w) ? firstBuyIdx.get(w) : 9999, buyBnb: walletBuyBnb.get(w) || 0, firstBlkBnb: walletFirstBlkBnb.get(w) || 0, w });
                    }
                }
            }
            items.push({ w, a: r.a, sym: r.sym, type: r.type, actual, cost, entryPrice, fireMs, closeAt, events });
        }
    }

    const XS = [1, 2, 3, 5, 10];
    const MINBS = [0, 0.05, 0.1, 0.2, 0.3, 0.5];
    const NS = [1, 3, 5];
    for (const [typ, name] of [['market_maker_regular_pit', '普通做市币'], ['mm_early_confirm', '早买待确认']]) {
        const rows = items.filter((x) => x.type === typ);
        const base = sum(rows.map((x) => x.actual));
        console.log(`\n========== ${name}（${typ}）已成交 ${rows.length} 回合，实际 Σpnl ${f2(base)} ==========`);
        for (const N of NS) {
            for (const X of XS) {
                const parts = [];
                for (const minB of MINBS) {
                    let hit = 0, saved = 0, hurt = 0, delta = 0;
                    for (const x of rows) {
                        let ev = null;
                        for (const e of x.events) {
                            if (e.firstIdx < X && e.buyBnb >= minB && e.dt <= N * 1000) {
                                if (Number.isFinite(x.closeAt) && x.closeAt !== null && x.fireMs + e.dt > x.closeAt) continue;
                                ev = e; break;
                            }
                        }
                        if (!ev) continue;
                        hit++;
                        const d = x.cost * (ev.price / x.entryPrice - 1) - x.actual;
                        delta += d;
                        if (d > 0.0001) saved++; else if (d < -0.0001) hurt++;
                    }
                    parts.push(`minB${minB}:${hit}/${f2(delta)}(${saved}/${hurt})`);
                }
                console.log(`  N<=${N}s 首${X}块 | ${parts.join('  ')}`);
            }
        }
        console.log('  ── 首块内买额（firstBlkBnb）门槛 N<=3s X=1 ──');
        for (const minB of MINBS) {
            let hit = 0, saved = 0, hurt = 0, delta = 0;
            for (const x of rows) {
                let ev = null;
                for (const e of x.events) {
                    if (e.firstIdx < 1 && e.firstBlkBnb >= minB && e.dt <= 3000) {
                        if (Number.isFinite(x.closeAt) && x.closeAt !== null && x.fireMs + e.dt > x.closeAt) continue;
                        ev = e; break;
                    }
                }
                if (!ev) continue;
                hit++;
                const d = x.cost * (ev.price / x.entryPrice - 1) - x.actual;
                delta += d;
                if (d > 0.0001) saved++; else if (d < -0.0001) hurt++;
            }
            console.log(`    firstBlkBnb>=${minB}: hit ${hit} Δ ${f2(delta)} (${saved}/${hurt})`);
        }
        console.log('  ── 逐窗（N<=3s）──');
        for (const X of [1, 2, 3]) {
            for (const minB of [0, 0.1, 0.2]) {
                const parts = [];
                for (const w of WINS) {
                    let delta = 0, hit = 0;
                    for (const x of rows.filter((y) => y.w === w)) {
                        let ev = null;
                        for (const e of x.events) {
                            if (e.firstIdx < X && e.buyBnb >= minB && e.dt <= 3000) {
                                if (Number.isFinite(x.closeAt) && x.closeAt !== null && x.fireMs + e.dt > x.closeAt) continue;
                                ev = e; break;
                            }
                        }
                        if (!ev) continue;
                        hit++;
                        delta += x.cost * (ev.price / x.entryPrice - 1) - x.actual;
                    }
                    parts.push(`${w}:${hit}/${f2(delta)}`);
                }
                console.log(`    X=${X} minB=${minB} | ${parts.join(' | ')}`);
            }
        }
    }
    fs.writeFileSync('/tmp/84-items.json', JSON.stringify(items));
    console.log('\nITEMS_DUMPED /tmp/84-items.json');
})();
