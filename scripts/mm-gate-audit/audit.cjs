#!/usr/bin/env node
// 新三窗「因子过滤」审计·取数（182 跑，只读）：把一个实验的全部 BUY 信号压成紧凑记录，并给每条信号补「事后走势」（读 tick 缓存，零 DB ticks 查询）
// 与「已实现回合盈亏」（FIFO 摊卖出，逐笔配对到触发它的买信号）。产物 = gz jsonl，拉回本地做分析。
//   每条记录：信号id / 票 / 时刻 / 类型 / 腿 / 是否成交 / 因子门结论与主拒因 / 门层主拒 / 全部命中臂 / 被拦臂 / 激活且命中的臂 /
//            活跃度门读数 / BP 门读数 / fire 因子表（只留数值键）/ 信号留痕价（美元）/
//            entryBnb（信号时刻最后一笔可靠 tick 价）与事后走势 ret30 / ret60 / ret120 / ret300 / ret600、max600 / min600（信号后 10 分钟内最高 / 最低）、
//            stale（信号后没有任何 tick）/ 成交信号的回合盈亏 pnl（与 scripts/tmp-round-pnl.cjs 同一套 FIFO 口径）
// 用法：RJ_ROOT=<工作树> node scripts/mm-gate-audit/audit.cjs <实验id> <tick 缓存目录> <输出 jsonl.gz>
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const { attributeRounds } = require(path.join(R, 'scripts/tmp-round-pnl.cjs'));

const [EXP, CACHE_DIR, OUT] = process.argv.slice(2);
if (!EXP || !CACHE_DIR || !OUT) { console.error('用法：node scripts/mm-gate-audit/audit.cjs <实验id> <tick 缓存目录> <输出 jsonl.gz>'); process.exit(2); }
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined));

async function loadTicks(dir) {
    const byToken = new Map();
    let rows = 0;
    for (const plat of ['fourmeme', 'flap']) {
        for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
        const f = path.join(dir, name);
        if (!fs.existsSync(f)) continue;
        const rl = readline.createInterface({ input: fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)()) });
        for await (const line of rl) {
            if (!line) continue;
            const t = JSON.parse(line);
            rows++;
            const a = String(t.token_address).toLowerCase();
            let arr = byToken.get(a);
            if (!arr) { arr = []; byToken.set(a, arr); }
            arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), out: t.price_outlier === true, bn: t.block_number, li: t.log_index });
        }
        }
    }
    for (const arr of byToken.values()) arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li);
    return { byToken, rows };
}
/** 信号时刻的入场价 = 时刻 ≤ t 的最后一笔可靠 tick；事后走势只看 (t, t+T] 的可靠 tick */
function outcomes(arr, tMs) {
    if (!arr || !arr.length) return null;
    let entry = null, entryIdx = -1;
    for (let i = arr.length - 1; i >= 0; i--) { if (arr[i].ms <= tMs) { if (arr[i].p > 0 && !arr[i].out) { entry = arr[i].p; entryIdx = i; } break; } }
    // 上面只看最后一笔：若它是 outlier / 尘价缺失则再往前找最近一笔可靠 tick
    if (entry === null) { for (let i = arr.length - 1; i >= 0; i--) { if (arr[i].ms <= tMs && arr[i].p > 0 && !arr[i].out) { entry = arr[i].p; entryIdx = i; break; } } }
    if (entry === null) return { entry: null, stale: true };
    const after = arr.filter((x) => x.ms > tMs && x.p > 0 && !x.out);
    const o = { entry, stale: after.length === 0 };
    for (const T of [30, 60, 120, 300, 600]) {
        let last = null;
        for (const x of after) { if (x.ms <= tMs + T * 1000) last = x; else break; }
        o['ret' + T] = last ? +((last.p / entry - 1) * 100).toFixed(3) : 0;
    }
    let mx = entry, mn = entry;
    for (const x of after) { if (x.ms > tMs + 600 * 1000) break; if (x.p > mx) mx = x.p; if (x.p < mn) mn = x.p; }
    o.max600 = +((mx / entry - 1) * 100).toFixed(3);
    o.min600 = +((mn / entry - 1) * 100).toFixed(3);
    return o;
}

(async () => {
    const t0 = Date.now();
    const { byToken, rows } = await loadTicks(CACHE_DIR);
    console.log(`tick 缓存装载：${rows} 行 / ${byToken.size} 个 token / ${CACHE_DIR}（${((Date.now() - t0) / 1000).toFixed(1)}s）`);
    const db = dbManager.getClient();
    // ── 成交 ──
    const trades = [];
    for (let off = 0; ; off += 1000) {
        const r = await db.from('trades').select('*').eq('experiment_id', EXP).order('created_at').order('id').limit(1000).range(off, off + 999);
        if (r.error) throw new Error(r.error.message);
        trades.push(...r.data);
        if (r.data.length < 1000) break;
    }
    // ── 信号（流式分页，逐条压缩）──
    const recs = [];
    let lastId = null, pages = 0;
    for (;;) {
        let q = db.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,reason,metadata').eq('experiment_id', EXP).eq('signal_type', 'BUY').order('id', { ascending: true }).limit(150);
        if (lastId) q = q.gt('id', lastId);
        const r = await q;
        if (r.error) throw new Error(r.error.message);
        pages++;
        for (const s of r.data) {
            const m = s.metadata || {};
            const fc = m.factorCheck || {};
            const gl = m.gateLayer || {};
            const pt = m.pointType || {};
            const af = (m.actFrontGate && m.actFrontGate.computed) || null;
            const bp = m.buyPoint || null;
            const tf = {};
            if (m.trendFactors && typeof m.trendFactors === 'object') for (const [k, v] of Object.entries(m.trendFactors)) { if (typeof v === 'number' && Number.isFinite(v)) tf[k] = v; }
            const gates = Array.isArray(fc.gates) ? fc.gates : [];
            const tMs = Date.parse(s.created_at);
            const oc = outcomes(byToken.get(String(s.token_address).toLowerCase()), tMs);
            recs.push({
                id: s.id, a: String(s.token_address).toLowerCase(), sym: s.token_symbol || (pt.label || ''), at: s.created_at,
                type: pt.type || null, leg: (m.signalGate && m.signalGate.legId) || null, exec: s.executed === true,
                xs: m.execution_status || null, xr: m.execution_reason || null,
                fp: fc.pass, fr: fc.reason || null, fst: fc.status || null, prim: gl.primary || null, gp: gl.pass,
                hit: gates.filter((g) => g.hit === true).map((g) => g.id),
                blocked: gates.filter((g) => g.blocked === true).map((g) => g.id),
                actHit: gates.filter((g) => g.hit === true && g.activated === true).map((g) => g.id),
                rawHits: Array.isArray(fc.rawHits) ? fc.rawHits : [],
                af: af ? { status: m.actFrontGate.status, act: af.act, arm: af.arm, sbw: af.sbw, path: af.path } : null,
                bp: bp ? { status: bp.status, passed: bp.passed, bucket: bp.assessment && bp.assessment.bucket, rule: bp.assessment && bp.assessment.rule, eq: bp.stuffingEqWallets } : null,
                px: num(m.price), tf, oc,
            });
        }
        if (r.data.length < 150) break;
        lastId = r.data[r.data.length - 1].id;
    }
    console.log(`信号装载：${recs.length} 条 BUY 信号（${pages} 页，${((Date.now() - t0) / 1000).toFixed(1)}s）｜成交行 ${trades.length}`);
    // ── 回合盈亏：买成交 → 触发它的买信号（同票、时刻最近、信号不晚于成交 60 秒内），再用 attributeRounds 的 FIFO 口径 ──
    const byTokenSig = new Map();
    for (const x of recs) { if (!x.exec) continue; if (!byTokenSig.has(x.a)) byTokenSig.set(x.a, []); byTokenSig.get(x.a).push(x); }
    for (const arr of byTokenSig.values()) arr.sort((p, q) => p.at.localeCompare(q.at));
    const used = new Set();
    const sigOfTrade = new Map();
    let unmatchedBuy = 0, sigIdMismatch = 0;
    for (const t of trades) {
        if (t.trade_status !== 'success' || t.trade_direction !== 'buy' || !(Number(t.output_amount) > 0)) continue;
        const tm = Date.parse(t.created_at || t.executed_at);
        const arr = byTokenSig.get(String(t.token_address).toLowerCase()) || [];
        let best = null, bestD = Infinity;
        for (const x of arr) { if (used.has(x.id)) continue; const d = tm - Date.parse(x.at); if (d >= -1500 && d <= 60000 && Math.abs(d) < Math.abs(bestD)) { best = x; bestD = d; } }
        if (best) { used.add(best.id); sigOfTrade.set(t.id, best.id); } else unmatchedBuy++;
    }
    // ⚠FIFO 必须按票分开算：attributeRounds 的队列不分票——整个实验的成交一起喂，A 票的卖出会吃掉队列里 B 票的买入（首版即如此，回合盈亏串票）
    const sigById = new Map(recs.map((x) => [x.id, x]));
    const tradesByToken = new Map();
    for (const t of trades) { const a = String(t.token_address).toLowerCase(); if (!tradesByToken.has(a)) tradesByToken.set(a, []); tradesByToken.get(a).push(t); }
    const rounds = [];
    for (const [a, list] of tradesByToken) {
        // 优先用成交行自带的 signalId（引擎成交时写的触发信号 id），没有才用时刻配对；两者不一致时以 signalId 为准并计数
        const part = attributeRounds(list, (buy) => {
            const sid = buy.metadata && buy.metadata.signalId;
            const byTime = sigOfTrade.get(buy.id);
            if (sid && sigById.has(String(sid))) { if (byTime && byTime !== String(sid)) sigIdMismatch++; return { type: String(sid) }; }
            return { type: byTime || 'unmatched' };
        });
        for (const r of part.rounds) rounds.push(r);
    }
    const roundsSumPnl = rounds.reduce((s, r) => s + r.pnl, 0);
    const unmatchedRounds = rounds.filter((r) => r.type === 'unmatched').length;
    const pnlOf = new Map();
    for (const r of rounds) pnlOf.set(r.type, (pnlOf.get(r.type) || 0) + r.pnl);
    for (const x of recs) if (x.exec) x.pnl = pnlOf.has(x.id) ? +pnlOf.get(x.id).toFixed(6) : null;
    const noTick = recs.filter((x) => !x.oc || x.oc.entry === null).length;
    const stale = recs.filter((x) => x.oc && x.oc.stale).length;
    const execNoPnl = recs.filter((x) => x.exec && x.pnl === null).length;
    const sumPnl = roundsSumPnl; // 官方口径的全体回合净额（= 引擎收益统计的票级净额之和）
    console.log(`回合：${rounds.length} 个（Σ ${sumPnl.toFixed(4)} B｜时刻配对不上信号的买入成交 ${unmatchedBuy} 笔｜signalId 与时刻配对不一致 ${sigIdMismatch} 笔｜没配上信号的回合 ${unmatchedRounds}）｜信号无 tick 可定入场价 ${noTick} 条｜信号后无 tick ${stale} 条｜已成交但没配上回合 ${execNoPnl} 条`);
    const gz = zlib.createGzip();
    gz.pipe(fs.createWriteStream(OUT));
    for (const x of recs) gz.write(JSON.stringify(x) + '\n');
    await new Promise((res) => gz.end(res));
    fs.appendFileSync(OUT + '.summary.json', JSON.stringify({ exp: EXP, cacheDir: CACHE_DIR, cacheRows: rows, signals: recs.length, executed: recs.filter((x) => x.exec).length, rounds: rounds.length, sumPnl: +sumPnl.toFixed(6), unmatchedBuy, unmatchedRounds, sigIdMismatch, noTick, stale, execNoPnl, at: new Date().toISOString() }, null, 1));
    console.log(`AUDIT_OK ${OUT}｜${recs.length} 条｜ rounds ${rounds.length}｜ Σpnl ${sumPnl.toFixed(4)}｜ 无 tick ${noTick}｜ 无后续 tick ${stale}｜ 成交未配回合 ${execNoPnl}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
