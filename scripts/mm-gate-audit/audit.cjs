#!/usr/bin/env node
// 新三窗「因子过滤」审计·取数（182 跑，只读）：把一个实验的全部 BUY 信号压成紧凑记录，并给每条信号补「事后走势」（读 tick 缓存，零 DB ticks 查询）
// 与「已实现回合盈亏」（FIFO 摊卖出，逐笔配对到触发它的买信号）。产物 = gz jsonl，拉回本地做分析。
//   每条记录：信号id / 票 / 时刻 / 类型 / 腿 / 是否成交 / 因子门结论与主拒因 / 门层主拒 / 全部命中臂 / 被拦臂 / 激活且命中的臂 /
//            活跃度门读数 / BP 门读数 / fire 因子表（只留数值键）/ 信号留痕价（美元）/
//            entryBnb（fire tick 的可靠价）与事后走势 ret30 / ret60 / ret120 / ret300 / ret600、max600 / min600（买点后 10 分钟内最高 / 最低）、
//            stale（买点后没有任何 tick）/ 成交信号的回合盈亏 pnl（与 scripts/tmp-round-pnl.cjs 同一套 FIFO 口径）/
//            asis（买点定位口径：verified=对到 fire tick 且自检过；其余取值见 asis.js）/ ft=[块号, log序, 1买0卖, 额度B]（fire tick）/
//            afr（活跃度门原始判档，全信号带：status/act/arm/sbw/path；T313 续二十六加）/ afa（活跃度门行在本类型下激活与否）/ cost·roi（成交信号的回合成本与收益率%）
//   ⚠买点 = fire tick（asis.js：因子表 sinceLaunchTrades 第 N 笔非尘 tick），不是「时刻 ≤ 信号时刻的最后一笔」——后者会吃到同秒后面的块（马后炮）。
//   结束行带 实验 id / 信号数 / 成交票数 / Σpnl：拉回本地后须与官方口径对上再往下分析（2026-12-11：临时核对脚本没带
//   MM_AUDIT_DIR、读的是缺省目录里的旧基线数据，被当成「加候选 C 臂」的新基线看了一轮——产物当时不带实验 id，看不出来）。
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
const { locateFire, cutByTime, keyOf, DUST } = require('./asis.js');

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
            arr.push({ ms: Date.parse(t.block_time), p: num(t.price_bnb), pu: num(t.price_usd), out: t.price_outlier === true, bn: t.block_number, li: t.log_index, bnb: num(t.bnb_amount), buy: t.trade_type === 'BUY' || t.trade_type === 'buy' });
        }
        }
    }
    for (const arr of byToken.values()) { arr.forEach((t, i) => { if (t.bn === null) t.bn = -1; if (t.li === null) t.li = i; }); arr.sort((x, y) => x.ms - y.ms || x.bn - y.bn || x.li - y.li); }
    return { byToken, rows };
}
/** 入场价 = 截止 tick（fire tick；定位不到才回落「时刻 ≤ t 的最后一笔」）的可靠价——它本身是 outlier / 尘价缺失再往前找最近一笔**非尘**可靠 tick
 *  （尘 tick 不喂 FA、不更新现价，fire 价不可能是尘 tick 的价）；事后走势只看链上序在截止 tick之后 (…, t+T] 的可靠 tick（含尘，价格路径） */
function outcomes(arr, cut) {
    if (!arr || !arr.length) return null;
    if (!cut) return { entry: null, stale: true };
    const cutIdx = arr.indexOf(cut), cutKey = keyOf(cut), tMs = cut.ms;
    let entry = null;
    for (let i = cutIdx; i >= 0; i--) { if (keyOf(arr[i]) <= cutKey && arr[i].p > 0 && !arr[i].out && (arr[i].bnb === null || arr[i].bnb === undefined ? 0 : arr[i].bnb) >= DUST) { entry = arr[i].p; break; } }
    if (entry === null) return { entry: null, stale: true };
    const after = arr.filter((x) => keyOf(x) > cutKey && x.p > 0 && !x.out);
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
    const asisCount = {};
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
            // afr = 活跃度门的原始判档（每条信号都带：因子门先拒的取 computed、到达门的取段本身；T313 续二十六加）
            const AG = m.actFrontGate || null;
            const afRaw = (AG && AG.computed) || (AG && AG.status === 'assessed' ? AG : null) || null;
            const bp = m.buyPoint || null;
            const tf = {};
            if (m.trendFactors && typeof m.trendFactors === 'object') for (const [k, v] of Object.entries(m.trendFactors)) { if (typeof v === 'number' && Number.isFinite(v)) tf[k] = v; }
            const gates = Array.isArray(fc.gates) ? fc.gates : [];
            const afRow = gates.find((g) => g && g.id === 'af_act_level') || null;
            // 买点定位：fire tick（asis.js）；定位不到回落时刻截并留痕
            const ticksOf = byToken.get(String(s.token_address).toLowerCase());
            const loc = locateFire(ticksOf, m.trendFactors);
            const cut = loc.fire || cutByTime(ticksOf, Date.parse(s.created_at));
            const oc = outcomes(ticksOf, cut);
            asisCount[loc.asis] = (asisCount[loc.asis] || 0) + 1;
            recs.push({
                id: s.id, a: String(s.token_address).toLowerCase(), sym: s.token_symbol || (pt.label || ''), at: s.created_at,
                asis: loc.asis, ft: cut ? [cut.bn, cut.li, cut.buy ? 1 : 0, cut.bnb === undefined ? null : cut.bnb] : null, pu: cut && cut.pu > 0 ? cut.pu : null, // pu=fire tick 的美元价（下面「成交价 ÷ fire tick 价」的分母）
                type: pt.type || null, leg: (m.signalGate && m.signalGate.legId) || null, exec: s.executed === true,
                xs: m.execution_status || null, xr: m.execution_reason || null,
                fp: fc.pass, fr: fc.reason || null, fst: fc.status || null, prim: gl.primary || null, gp: gl.pass,
                hit: gates.filter((g) => g.hit === true).map((g) => g.id),
                blocked: gates.filter((g) => g.blocked === true).map((g) => g.id),
                actHit: gates.filter((g) => g.hit === true && g.activated === true).map((g) => g.id),
                rawHits: Array.isArray(fc.rawHits) ? fc.rawHits : [],
                af: af ? { status: m.actFrontGate.status, act: af.act, arm: af.arm, sbw: af.sbw, path: af.path } : null,
                bp: bp ? { status: bp.status, passed: bp.passed, bucket: bp.assessment && bp.assessment.bucket, rule: bp.assessment && bp.assessment.rule, eq: bp.stuffingEqWallets } : null,
                afr: afRaw ? { status: AG.status, act: afRaw.act, arm: afRaw.arm, sbw: afRaw.sbw, path: afRaw.path } : null, // 活跃度门原始判档（全信号）
                afa: afRow ? afRow.activated === true : null, // 活跃度门行在本类型下是否激活（false=算了只展示不拦）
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
    // 回合成本与收益率（T313 续二十六加：成交信号的 roi = Σ回合盈亏 ÷ Σ回合买入成本 ×100）
    const costOf = new Map();
    for (const r of rounds) costOf.set(r.type, (costOf.get(r.type) || 0) + (Number.isFinite(r.cost) ? r.cost : 0));
    for (const x of recs) if (x.exec) { x.cost = costOf.has(x.id) ? +costOf.get(x.id).toFixed(6) : null; x.roi = (x.pnl !== null && x.cost > 0) ? +(x.pnl / x.cost * 100).toFixed(2) : null; }
    const noTick = recs.filter((x) => !x.oc || x.oc.entry === null).length;
    const stale = recs.filter((x) => x.oc && x.oc.stale).length;
    const execNoPnl = recs.filter((x) => x.exec && x.pnl === null).length;
    const sumPnl = roundsSumPnl; // 官方口径的全体回合净额（= 引擎收益统计的票级净额之和）
    // ── 买点定位的独立佐证：已成交回合的成交价（买成交 Σinput÷Σoutput）÷ fire tick 价 的分位数 ──
    //    定位错了（急拉里差几笔 tick）这个比值会散开；虚拟买入按 fire 价成交 → 应集中在 1 附近
    const buyPxOf = new Map();
    for (const t of trades) {
        if (t.trade_status !== 'success' || !(t.trade_direction === 'buy' || t.trade_direction === 'BUY')) continue;
        const out = Number(t.output_amount || 0), cost = Number(t.input_amount || 0);
        if (!(out > 0) || !(cost > 0)) continue;
        const sid = (t.metadata && t.metadata.signalId) ? String(t.metadata.signalId) : (sigOfTrade.get(t.id) || null);
        if (!sid) continue;
        const cur = buyPxOf.get(sid) || { bnb: 0, tok: 0 };
        cur.bnb += cost; cur.tok += out; buyPxOf.set(sid, cur);
    }
    const ratio = [];
    for (const x of recs) {
        const b = buyPxOf.get(x.id);
        x.bp = b ? +(b.bnb / b.tok).toPrecision(8) : null;
        // 回测虚拟买卖都按「美元价」记账（买入 input 记 BNB 数、output=数量，见 trades 行）→ 分母用 fire tick 的美元价
        if (x.exec && x.asis === 'verified' && x.pu > 0 && b) ratio.push(b.bnb / b.tok / x.pu);
    }
    ratio.sort((a, b) => a - b);
    const q = (p) => ratio.length ? ratio[Math.min(ratio.length - 1, Math.floor(p * ratio.length))].toFixed(4) : '-';
    const near = ratio.length ? ratio.filter((v) => Math.abs(v - 1) <= 0.01).length : 0;
    const ratioLine = `成交价÷fire tick 价（美元价）：${ratio.length} 回合｜p5 ${q(0.05)}｜p25 ${q(0.25)}｜中位 ${q(0.5)}｜p75 ${q(0.75)}｜p95 ${q(0.95)}｜落在 1 ±1% 内 ${(near / Math.max(1, ratio.length) * 100).toFixed(1)}%`;
    console.log(`买点定位佐证：${ratioLine}`);
    const execTokens = new Set(recs.filter((x) => x.exec).map((x) => x.a)).size;
    const asisLine = Object.entries(asisCount).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('｜');
    console.log(`买点定位：${asisLine}`);
    console.log(`回合：${rounds.length} 个（Σ ${sumPnl.toFixed(4)} B｜时刻配对不上信号的买入成交 ${unmatchedBuy} 笔｜signalId 与时刻配对不一致 ${sigIdMismatch} 笔｜没配上信号的回合 ${unmatchedRounds}）｜信号无 tick 可定入场价 ${noTick} 条｜信号后无 tick ${stale} 条｜已成交但没配上回合 ${execNoPnl} 条`);
    const gz = zlib.createGzip();
    gz.pipe(fs.createWriteStream(OUT));
    for (const x of recs) gz.write(JSON.stringify(x) + '\n');
    await new Promise((res) => gz.end(res));
    const summary = { exp: EXP, cacheDir: CACHE_DIR, cacheRows: rows, signals: recs.length, executed: recs.filter((x) => x.exec).length, execTokens, rounds: rounds.length, sumPnl: +sumPnl.toFixed(6), unmatchedBuy, unmatchedRounds, sigIdMismatch, noTick, stale, execNoPnl, asis: asisCount, firePriceRatio: { n: ratio.length, p5: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95), nearMedianPct: +(near / Math.max(1, ratio.length) * 100).toFixed(1) }, at: new Date().toISOString() };
    fs.writeFileSync(OUT + '.summary.json', JSON.stringify(summary, null, 1)); // 整文件重写（首版 appendFileSync：重跑会叠多份）
    console.log(`AUDIT_OK ${OUT}｜exp ${EXP}｜信号 ${recs.length} 条｜成交 ${summary.executed} 条 / ${execTokens} 票｜回合 ${rounds.length}｜Σpnl ${sumPnl.toFixed(4)}｜无 tick ${noTick}｜无后续 tick ${stale}｜成交未配回合 ${execNoPnl}｜买点定位 ${asisLine}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
