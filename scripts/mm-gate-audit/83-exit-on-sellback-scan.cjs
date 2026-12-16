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

const sum = (a) => a.reduce((s, x) => s + x, 0);
const f2 = (x) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(4) : '—');

(async () => {
    const items = [];
    let pnlMismatch = 0, matchedRounds = 0;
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
        const { closeMs, pnlOf } = roundCloseTimes(trades, execRows.map((r) => ({ id: r.id, a: r.a, at: r.at })));
        for (const r of execRows) {
            const comp = pnlOf.get(r.id);
            if (comp !== undefined && r.pnl !== null) { matchedRounds++; if (Math.abs(comp - r.pnl) > 1e-4) pnlMismatch++; }
        }
        console.log(`[${w}] 做市信号 ${mmRows.length}｜已成交 verified ${execRows.length}｜tick ${tickRows}｜成交行 ${trades.length}｜回合 pnl 对账 ${matchedRounds}（不一致 ${pnlMismatch}）`);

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
            // 买前状态
            const amtBook = new Map(); // key -> Set(wallet)
            const walletBuy = new Map(), walletSell = new Map(), net = new Map(), walletBuyBnb = new Map();
            let firstB = null;
            for (const t of arr) { const amt = t.bnb === null ? 0 : t.bnb; if (amt >= DUST) { firstB = t.bn; break; } }
            const firstBlockBuyers = new Set();
            let lastGoodP = fire.p > 0 ? fire.p : null;
            for (const t of arr) {
                if (keyOf(t) > fireKey) break;
                const amt = t.bnb === null ? 0 : t.bnb;
                if (amt < DUST) continue;
                if (t.p > 0) lastGoodP = t.p;
                const tok = t.tok || 0;
                if (!(tok > 0)) continue;
                const w = t.w;
                if (t.buy) {
                    const k = rtKey(tok);
                    if (!amtBook.has(k)) amtBook.set(k, new Set());
                    amtBook.get(k).add(w);
                    walletBuy.set(w, (walletBuy.get(w) || 0) + tok);
                    walletBuyBnb.set(w, (walletBuyBnb.get(w) || 0) + amt);
                    net.set(w, (net.get(w) || 0) + tok);
                    if (firstB !== null && t.bn === firstB) firstBlockBuyers.add(w);
                } else {
                    walletSell.set(w, (walletSell.get(w) || 0) + tok);
                    net.set(w, (net.get(w) || 0) - tok);
                }
            }
            const preFireNet = new Map(net);
            // 买后触发
            const trig = {}; // rule -> {dt, price, bnb}
            const setTrig = (rule, t, price) => { if (!trig[rule]) trig[rule] = { dt: Math.max(0, t.ms - fireMs), price, bnb: t.bnb || 0 }; };
            const fixedExit = {}; // N -> last price within N sec
            for (const N of [3, 5, 10, 15]) fixedExit[N] = null;
            for (const t of arr) {
                if (keyOf(t) <= fireKey) continue;
                if (t.ms > fireMs + 600000) break;
                const amt = t.bnb === null ? 0 : t.bnb;
                if (amt < DUST) continue;
                const price = t.p > 0 ? t.p : lastGoodP;
                if (t.p > 0) lastGoodP = t.p;
                for (const N of [3, 5, 10, 15]) if (t.ms <= fireMs + N * 1000 && price > 0) fixedExit[N] = price;
                const tok = t.tok || 0;
                if (!(tok > 0)) continue;
                const w = t.w;
                if (t.buy) {
                    const k = rtKey(tok);
                    if (!amtBook.has(k)) amtBook.set(k, new Set());
                    amtBook.get(k).add(w);
                    walletBuy.set(w, (walletBuy.get(w) || 0) + tok);
                    net.set(w, (net.get(w) || 0) + tok);
                } else {
                    const k = rtKey(tok);
                    const setW = amtBook.get(k);
                    const same = setW ? setW.has(w) : false;
                    const other = setW ? [...setW].some((x) => x !== w) : false;
                    setTrig('any_sell', t, price);
                    if (same) setTrig('exact_same', t, price);
                    if (same || other) setTrig('exact_any', t, price);
                    if (other) setTrig('exact_cross', t, price);
                    walletSell.set(w, (walletSell.get(w) || 0) + tok);
                    const before = net.get(w) || 0;
                    const after = before - tok;
                    net.set(w, after);
                    const fullExit = preFireNet.get(w) > 0 && (after <= Math.max(1e-9 * (preFireNet.get(w) || 0), 1e-9));
                    if (fullExit) {
                        setTrig('full_exit_prebuyer', t, price);
                        const bb = walletBuyBnb.get(w) || 0;
                        if (bb >= 0.05) setTrig('full_exit_0.05', t, price);
                        if (bb >= 0.1) setTrig('full_exit_0.1', t, price);
                        if (bb >= 0.3) setTrig('full_exit_0.3', t, price);
                        if (firstBlockBuyers.has(w)) {
                            setTrig('firstblk_exit', t, price);
                            if (bb >= 0.1) setTrig('firstblk_exit_0.1', t, price);
                        }
                    }
                    if (amt >= 0.1) setTrig('big_sell_0.1', t, price);
                    if (amt >= 0.2) setTrig('big_sell_0.2', t, price);
                    if (amt >= 0.3) setTrig('big_sell_0.3', t, price);
                }
            }
            items.push({ w, id: r.id, a: r.a, sym: r.sym, type: r.type, actual, cost, entryPrice, fireMs, closeAt, trig, fixedExit });
        }
    }
    console.log(`\n回合平仓时刻映射完成：共 ${items.length} 回合（pnl 对账不一致 ${pnlMismatch}/${matchedRounds}）`);

    const NS = [3, 5, 10, 15, 30];
    const RULES = ['any_sell', 'exact_same', 'exact_any', 'exact_cross', 'full_exit_prebuyer', 'full_exit_0.05', 'full_exit_0.1', 'full_exit_0.3', 'firstblk_exit', 'firstblk_exit_0.1', 'big_sell_0.1', 'big_sell_0.2', 'big_sell_0.3'];
    for (const [typ, name] of [['market_maker_regular_pit', '普通做市币'], ['mm_early_confirm', '早买待确认']]) {
        const rows = items.filter((x) => x.type === typ);
        const base = sum(rows.map((x) => x.actual));
        console.log(`\n==================== ${name}（${typ}）已成交 ${rows.length} 回合，实际 Σpnl ${f2(base)} ====================`);
        for (const rule of RULES) {
            for (const N of NS) {
                let hit = 0, saved = 0, hurt = 0, delta = 0;
                const details = [];
                for (const x of rows) {
                    const tg = x.trig[rule];
                    if (!tg || tg.dt > N * 1000) continue;
                    const tFire = x.fireMs + tg.dt;
                    if (x.closeAt !== undefined && x.closeAt !== null && Number.isFinite(x.closeAt) && tFire > x.closeAt) continue; // 已平仓之后才触发=不存在
                    hit++;
                    const hyp = x.cost * (tg.price / x.entryPrice - 1);
                    const d = hyp - x.actual;
                    delta += d;
                    if (d > 0) saved++; else if (d < 0) hurt++;
                    details.push({ x, d, hyp });
                }
                if (!hit) continue;
                console.log(`  ${rule.padEnd(20)} N<=${String(N).padStart(2)}s: 命中 ${String(hit).padStart(3)} 回合｜ΔΣpnl ${f2(delta)}（救 ${saved}/伤 ${hurt}）｜拦后总 Σpnl ${f2(base + delta)}`);
            }
        }
        // 逐窗关键规则
        console.log('  ── 逐窗关键规则（N<=3 / N<=5 / N<=10 ΔΣpnl）──');
        for (const rule of ['any_sell', 'full_exit_prebuyer', 'full_exit_0.1', 'firstblk_exit', 'firstblk_exit_0.1', 'big_sell_0.1', 'big_sell_0.3', 'exact_any']) {
            const parts = [];
            for (const w of WINS) {
                const wr = rows.filter((x) => x.w === w);
                const baseW = sum(wr.map((x) => x.actual));
                const one = (N) => {
                    let d = 0;
                    for (const x of wr) {
                        const tg = x.trig[rule];
                        if (!tg || tg.dt > N * 1000) continue;
                        const tFire = x.fireMs + tg.dt;
                        if (Number.isFinite(x.closeAt) && tFire > x.closeAt) continue;
                        d += x.cost * (tg.price / x.entryPrice - 1) - x.actual;
                    }
                    return f2(d);
                };
                parts.push(`${w}(base ${f2(baseW)}): 3s ${one(3)} 5s ${one(5)} 10s ${one(10)}`);
            }
            console.log(`    ${rule.padEnd(20)} ${parts.join(' | ')}`);
        }
        console.log('  ── 对照：固定时间离场（不管触发，N 秒后按当时价全清）──');
        for (const N of [3, 5, 10, 15]) {
            for (const w of ['ALL', ...WINS]) {
                const wr = rows.filter((x) => w === 'ALL' || x.w === w);
                let tot = 0, n = 0;
                for (const x of wr) { const p = x.fixedExit[N]; if (p > 0) { tot += x.cost * (p / x.entryPrice - 1); n++; } else tot += x.actual; }
                if (w === 'ALL') console.log(`    N=${N}s ALL: ${n} 回合可离场 Σpnl ${f2(tot)}（实际 ${f2(sum(wr.map((x) => x.actual)))}）`);
                else console.log(`      ${w}: Σpnl ${f2(tot)}（实际 ${f2(sum(wr.map((x) => x.actual)))}）`);
            }
        }
        // 明细：firstblk_exit N<=10 的回合
        console.log(`  ── firstblk_exit N<=10 明细 ──`);
        for (const x of rows) {
            const tg = x.trig.firstblk_exit;
            if (!tg || tg.dt > 10000) continue;
            const tFire = x.fireMs + tg.dt;
            if (Number.isFinite(x.closeAt) && tFire > x.closeAt) continue;
            const hyp = x.cost * (tg.price / x.entryPrice - 1);
            console.log(`    ${x.w} ${x.sym} ${x.a.slice(0, 10)}… dt=${tg.dt / 1000}s price/entry=${(tg.price / x.entryPrice).toFixed(3)} actual=${f2(x.actual)} hyp=${f2(hyp)} Δ=${f2(hyp - x.actual)} close-fire=${Number.isFinite(x.closeAt) ? ((x.closeAt - x.fireMs) / 1000).toFixed(1) + 's' : 'open'}`);
        }
        // 明细：exact_any N<=10 的回合
        console.log(`  ── exact_any N<=10 明细 ──`);
        for (const x of rows) {
            const tg = x.trig.exact_any;
            if (!tg || tg.dt > 10000) continue;
            const tFire = x.fireMs + tg.dt;
            if (Number.isFinite(x.closeAt) && tFire > x.closeAt) continue;
            const hyp = x.cost * (tg.price / x.entryPrice - 1);
            console.log(`    ${x.w} ${x.sym} ${x.a.slice(0, 10)}… dt=${tg.dt / 1000}s trigPrice/entry=${(tg.price / x.entryPrice).toFixed(3)} actual=${f2(x.actual)} hyp=${f2(hyp)} closeAt-fire=${Number.isFinite(x.closeAt) ? ((x.closeAt - x.fireMs) / 1000).toFixed(1) + 's' : 'open'}`);
        }
    }
    fs.writeFileSync('/tmp/83-items.json', JSON.stringify(items));
    console.log('\nITEMS_DUMPED /tmp/83-items.json');
})();
