#!/usr/bin/env node
/**
 * T320 famous 行为分组命中因子·真数据对账（182 跑，只读；零写库）。
 *
 * 做什么：把一个回测实验的全部成交买点，按 fire tick 之前的真实 tick 逐笔喂**真 FA**（真名单 + 真分组，
 * 与引擎同一个加载器），读出十六键 famous<Scalper|Swing|Holder|Partial>{BuyN,BuyBnb,HoldSharePct,SinceBuySec}，
 * 然后三路对账：
 *   ① FA 重放 ≡ 独立参考实现（从同一批 tick 按钱包净持仓重算——不经过 FA 的任何代码）
 *   ② 重放的合计键（famousLifetimeBuyN / famousLifetimeBuyBnb / famousHoldSharePct）≡ 引擎落库的 fire 快照
 *      ——证明「重放看到的就是引擎 fire 那一刻看到的」；分组键本身只有新代码跑出来的实验快照里才有
 *   ③ 实验快照里已有十六键时（T320 之后的代码跑的），十六键逐键 ≡ 重放
 * 再按分组给一张「成交买点 × 分组命中」的盈亏表（各组非互斥：一个买点可以同时有多个组的钱包买过）。
 *
 * 口径（与 02-rounds.cjs 同）：
 *   - fire tick = 该票非尘 tick（bnb_amount ≥ 0.001，回测尘 tick 门缺省开）按链上真序的第 N 笔，N = fire 因子表 sinceLaunchTrades；
 *     自检：该笔买卖方向 = anchorTickIsBuy、美元价 ≈ 成交行 unit_price（±2%）
 *   - 评估时刻 now = **成交行 created_at**（回测：虚拟成交时刻 = 买评估那一刻，走亚秒块时钟带毫秒——T308 续；不是 fire tick 的整秒
 *     block_time，也不是信号行 created_at——fpRetry 重评救回的信号，信号行时刻停在首次触发、快照是末次重评那一刻的）；
 *     自检：评估时刻 − 创建时间 ≈ 快照 tokenAgeSec
 *   - 钱包口径 sender_address || trader_address；持仓 = 池内买卖 tick 的净持仓（不跟踪普通转账）
 *   - 只支持时间窗通道实验（ticks 取四窗回测装载缓存）；金狗 190 集合通道不在本脚本范围
 *   - ⚠分组本身是 w1 ~ w4 四窗全市场行为统计的产物（behaviorSnapshot）——在这四窗上按分组切的任何盈亏表
 *     都是**样本内**读数，只能用来核对因子实现与看分布，不能当作分组规则的证据
 *
 * 用法：
 *   node scripts/famous-quality-study/14-behavior-factors-check.cjs                       # 四窗现行缺省基线
 *   node scripts/famous-quality-study/14-behavior-factors-check.cjs --exps <id>,<id>      # 指定实验（时间窗通道）
 *   … --json                                                                               # 另写 logs/famous-study/bf.json（逐买点读数）
 */
'use strict';
const L = require('./lib.cjs');
const fs = require('fs');
const path = require('path');
const FA = require(path.join(L.ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

/** 四窗现行缺省基线（T318 缺省开之后的那一版；引用前与记忆 current-baseline-experiments 对一遍） */
const DEFAULT_EXPS = Object.freeze({
    w1: 'e1e50720-3b7e-440e-83b9-f984399618ee',
    w2: 'd7536ce8-5506-4a0f-bba3-c5e296d2486a',
    w3: 'bc315eb1-1484-48df-9eaa-ed61b11c53b0',
    w4: 'fc92c8f6-3a5a-42ba-aea8-4371da28f635',
});
const ARGS = process.argv.slice(2);
const argOf = (k) => { const i = ARGS.indexOf(k); return i >= 0 ? ARGS[i + 1] : null; };
const WANT_JSON = ARGS.includes('--json');
const GROUPS = ['scalper', 'swing', 'holder', 'partial'];
const CAP = { scalper: 'Scalper', swing: 'Swing', holder: 'Holder', partial: 'Partial' };
const KEYS = (g) => [`famous${CAP[g]}BuyN`, `famous${CAP[g]}BuyBnb`, `famous${CAP[g]}HoldSharePct`, `famous${CAP[g]}SinceBuySec`];
const QUIET = { info() {}, warn() {}, error() {}, debug() {} };
const r1 = (x) => Number(x.toFixed(1)), r2 = (x) => Number(x.toFixed(2)), r4 = (x) => Number(x.toFixed(4));

(async () => {
    const roster = JSON.parse(fs.readFileSync(path.join(L.ROOT, 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8'));
    const LABEL = Object.fromEntries(GROUPS.map((g) => [g, (roster.behaviorTaxonomy[g] || {}).label || g]));
    await FA.loadFamousCopyWallets();
    const BEH = await FA.loadFamousBehaviorGroups();     // 真分组表（与引擎同一加载器；拼错的分组 id 在这里就 throw）
    console.log(`[bf] 名单 v${roster.version}：famous ${roster.wallets.length} 个 / 有分组 ${BEH.size} 个`);

    const exps = {};
    const ids = argOf('--exps') ? argOf('--exps').split(',').map((s) => s.trim()).filter(Boolean) : Object.values(DEFAULT_EXPS);
    const db = L.getDb();
    const need = new Set();
    for (const id of ids) {
        const exp = (await db.from('experiments').select('experiment_name,status,config').eq('id', id).maybeSingle()).data;
        if (!exp) throw new Error(`实验不存在 ${id}`);
        const bt = (exp.config || {}).backtest || {};
        const win = Object.keys(L.WINDOWS).find((w) => Date.parse(L.WINDOWS[w].start) === Date.parse(bt.startTime));
        if (!win) throw new Error(`${id} 不是四窗时间窗通道实验（startTime=${bt.startTime}；本脚本只读四窗回测装载缓存）`);
        const trades = await L.fetchAll((c) => c.from('trades').select('*').eq('experiment_id', id));
        const buySigs = await L.fetchAll((c) => c.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata').eq('experiment_id', id).eq('signal_type', 'BUY').eq('executed', true));
        exps[win] = { id, exp, trades, buySigs };
        for (const s of buySigs) need.add(String(s.token_address).toLowerCase());
        console.log(`[load] ${win} ${id.slice(0, 8)} ${exp.experiment_name} ${exp.status}｜trades ${trades.length}｜成交买点 ${buySigs.length}`);
    }
    const rowsBy = new Map();
    for (const win of Object.keys(exps)) {
        const { by } = await L.loadWindowRows(win, (a) => need.has(a));
        for (const [a, rows] of by) rowsBy.set(a, { win, rows });
    }
    console.log(`[ticks] 需要票 ${need.size}，缓存命中 ${rowsBy.size}`);

    // 非尘 tick（链上真序）→ FA 喂入形状（BacktestEngine._loadWssTicks 同款字段）
    const tlCache = new Map();
    function timeline(a) {
        if (tlCache.has(a)) return tlCache.get(a);
        const src = rowsBy.get(a);
        const T = [];
        if (src) {
            for (const r of src.rows) {
                const bn = Number(r.bnb_amount || 0);
                if (bn < L.DUST) continue;    // 回测尘 tick 门（缺省开）：尘行不喂 FA
                T.push({ ts: Date.parse(r.block_time), p: Number(r.price_bnb), bn, tk: Number(r.token_amount || 0), buy: /buy/i.test(r.trade_type),
                    w: String(r.sender_address || r.trader_address || '').toLowerCase(), b: Number(r.block_number || 0), li: r.log_index != null ? Number(r.log_index) : -1,
                    outlier: !!r.price_outlier, usd: r.price_usd != null ? Number(r.price_usd) : null, trader: r.trader_address || null, sender: r.sender_address || null,
                    tx: r.tx_hash, platform: r.platform || null, quote: r.quote_token || null, row: r });
            }
            T.sort(L.chainCmp);
        }
        tlCache.set(a, T);
        return T;
    }
    const replay = (T, k, a, nowTs) => {
        const fa = new FA({}, QUIET);
        fa.registerToken(a, { createdAtMs: T[0].ts, totalSupply: 0, symbol: '', creatorAddress: null, platform: T[0].platform });
        for (let i = 0; i <= k; i++) {
            const q = T[i];
            fa.processTick({ token_address: a, trade_type: q.buy ? 'buy' : 'sell', trader_address: q.trader, sender_address: q.sender, price_bnb: q.p, price_usd: q.usd,
                bnb_amount: q.bn, token_amount: q.tk, block_number: q.b, timestamp: q.ts, tx_hash: q.tx, log_index: q.li, price_outlier: q.outlier, platform: q.platform, quote_token: q.quote });
        }
        return fa.buildFactorMap(a, nowTs);
    };
    /** 独立参考实现：同一批 tick 上按钱包净持仓重算（不经过 FA） */
    const reference = (T, k, nowTs) => {
        const net = new Map(), buyers = {}, gBnb = {}, gLast = {}, pos = {};
        for (let i = 0; i <= k; i++) {
            const q = T[i];
            net.set(q.w, (net.get(q.w) || 0) + (q.buy ? q.tk : -q.tk));
            const g = BEH.get(q.w);
            if (q.buy && g) {
                (buyers[g] = buyers[g] || new Set()).add(q.w);
                gBnb[g] = (gBnb[g] || 0) + q.bn;
                gLast[g] = Math.max(gLast[g] || -Infinity, q.ts);
            }
        }
        let posAll = 0;
        for (const [w, v] of net) if (v > 0) { posAll += v; const g = BEH.get(w); if (g) pos[g] = (pos[g] || 0) + v; }
        const out = {};
        for (const g of GROUPS) out[g] = { buyN: buyers[g] ? buyers[g].size : 0, buyBnb: r4(gBnb[g] || 0), hold: posAll > 0 ? r2((pos[g] || 0) / posAll * 100) : 0, since: gLast[g] != null ? r1((nowTs - gLast[g]) / 1000) : null };
        return out;
    };
    const same = (faV, ref) => faV.buyN === ref.buyN && Math.abs(faV.buyBnb - ref.buyBnb) <= 1e-4 && Math.abs(faV.hold - ref.hold) <= 0.011
        && ((faV.since == null && ref.since == null) || (faV.since != null && ref.since != null && Math.abs(faV.since - ref.since) <= 0.051));
    const read = (f) => Object.fromEntries(GROUPS.map((g) => [g, { buyN: f[KEYS(g)[0]], buyBnb: f[KEYS(g)[1]], hold: f[KEYS(g)[2]], since: f[KEYS(g)[3]] }]));

    const out = [];
    const stat = { n: 0, fireOk: 0, fireFallback: 0, fireBad: 0, noTicks: 0, refBad: 0, snapTotalBadN: 0, snapTotalBadBnb: 0, snapTotalBadHold: 0, snapWithGroups: 0, snapGroupBad: 0, nowBad: 0 };
    const badSamples = [], badTotals = [], badSnap = [], badNow = [];
    for (const [win, x] of Object.entries(exps)) {
        const tradeBySig = new Map();
        for (const t of x.trades) if (L.engineOk(t) && L.isBuyTrade(t) && t.signal_id) tradeBySig.set(t.signal_id, t);
        const tradesByTok = new Map();
        for (const t of x.trades) { if (!L.engineOk(t)) continue; const a = String(t.token_address).toLowerCase(); if (!tradesByTok.has(a)) tradesByTok.set(a, []); tradesByTok.get(a).push(t); }
        const tokCache = new Map();
        for (const s of x.buySigs) {
            stat.n++;
            const a = String(s.token_address).toLowerCase();
            const m = s.metadata || {}, tf = m.trendFactors || {};
            const trade = tradeBySig.get(s.id);
            if (!trade) { console.log(`  ⚠ ${win} 买信号无成交行 ${s.id}`); continue; }
            if (!tokCache.has(a)) tokCache.set(a, L.roundsOf(tradesByTok.get(a) || []));
            const round = tokCache.get(a).rounds.find((r) => r.buy.id === trade.id);
            const rec = { win, sig: s.id, a, sym: s.token_symbol, type: (m.pointType || {}).type || 'unknown', T: Date.parse(s.created_at),
                pnl: round ? L.r6(round.pnl) : null, roi: round ? round.roiPct : null, profitable: round ? round.pnl > 1e-9 : null,
                snapTotals: { n: tf.famousLifetimeBuyN, bnb: tf.famousLifetimeBuyBnb, hold: tf.famousHoldSharePct } };
            const T = timeline(a);
            if (!T.length) { stat.noTicks++; rec.fire = 'none'; out.push(rec); continue; }
            const unitPrice = Number(trade.unit_price);
            const N = Number(tf.sinceLaunchTrades);
            let k = Number.isInteger(N) && N >= 1 && N <= T.length ? N - 1 : -1, how = 'N';
            if (k >= 0) { const q = T[k]; if (q.usd != null && unitPrice > 0 && Math.abs(q.usd / unitPrice - 1) > 0.02) how = 'N-priceMismatch'; }
            else {
                how = 'fallback-price'; let best = -1, bd = Infinity;
                for (let i = 0; i < T.length; i++) { const q = T[i]; if (q.ts < rec.T) continue; if (q.ts >= rec.T + 1000) break; if (q.usd == null || !(unitPrice > 0)) continue; const d = Math.abs(q.usd / unitPrice - 1); if (d < bd) { bd = d; best = i; } }
                k = best;
            }
            if (k < 0) { stat.fireBad++; rec.fire = 'none'; out.push(rec); continue; }
            rec.fire = how; rec.fireOkDir = T[k].buy === (tf.anchorTickIsBuy === 1);
            if (how === 'N' && rec.fireOkDir) stat.fireOk++; else stat.fireFallback++;
            // 评估时刻 = 成交行的 created_at（回测：虚拟成交时刻 = 买评估那一刻，走亚秒块时钟带毫秒——不是 fire tick 的整秒 block_time，
            // 拿整秒当 now 会让 SinceBuySec 少掉 0~1 秒）。不能用信号行的 created_at：因子门拒后门内重评（fpRetry）救回的信号，
            // 信号行时刻停在首次触发，而快照 trendFactors 是末次重评通过那一刻的（182 实测：按成交时刻 age 自检 447/447、按信号时刻 3 个不过，
            // 都是 fpRetry 重评行）。自检：评估时刻 − 创建时间 ≈ 快照 tokenAgeSec（±0.3s，age 是分钟 2 位小数）
            const NOW = Date.parse(trade.created_at);
            const tokCreateMs = Number(m.tokenCreateTime);
            if (Number.isFinite(tokCreateMs) && tokCreateMs > 0 && tf.tokenAgeSec != null && Math.abs((NOW - tokCreateMs * 1000) / 1000 - tf.tokenAgeSec) > 0.31) {
                stat.nowBad++; if (badNow.length < 8) badNow.push({ win, sym: rec.sym, a, sig: s.created_at, trade: trade.created_at, ageSnap: tf.tokenAgeSec, ageFromSig: Number(((NOW - tokCreateMs * 1000) / 1000).toFixed(2)) });
            }
            const f = replay(T, k, a, NOW);
            const fa = read(f), ref = reference(T, k, NOW);
            rec.fa = fa; rec.ref = ref;
            rec.faTotals = { n: f.famousLifetimeBuyN, bnb: f.famousLifetimeBuyBnb, hold: f.famousHoldSharePct };
            const bad = GROUPS.filter((g) => !same(fa[g], ref[g]));
            if (bad.length) { stat.refBad++; if (badSamples.length < 8) badSamples.push({ win, sym: rec.sym, a, bad, fa: Object.fromEntries(bad.map((g) => [g, fa[g]])), ref: Object.fromEntries(bad.map((g) => [g, ref[g]])) }); }
            // ② 重放合计 ≡ 引擎落库 fire 快照
            if (tf.famousLifetimeBuyN != null && tf.famousLifetimeBuyN !== f.famousLifetimeBuyN) stat.snapTotalBadN++;
            if (tf.famousLifetimeBuyBnb != null && Math.abs(tf.famousLifetimeBuyBnb - f.famousLifetimeBuyBnb) > 5e-5) stat.snapTotalBadBnb++;
            if (tf.famousHoldSharePct != null && Math.abs(tf.famousHoldSharePct - f.famousHoldSharePct) > 0.011) stat.snapTotalBadHold++;
            if (rec.snapTotals.n !== rec.faTotals.n || Math.abs((rec.snapTotals.bnb || 0) - rec.faTotals.bnb) > 5e-5 || Math.abs((rec.snapTotals.hold || 0) - rec.faTotals.hold) > 0.011) {
                if (badTotals.length < 8) badTotals.push({ win, sym: rec.sym, a, fire: how, ageSec: tf.tokenAgeSec, snap: rec.snapTotals, fa: rec.faTotals });
            }
            // ③ 新代码跑出来的实验：快照里已有十六键 → 逐键对
            rec.snap = null;
            if (tf[KEYS('scalper')[0]] != null) {
                stat.snapWithGroups++;
                rec.snap = read(tf);
                const badG = GROUPS.filter((g) => !same(rec.snap[g], fa[g]));
                rec.snapGroupBad = badG;
                if (badG.length) { stat.snapGroupBad++; if (badSnap.length < 8) badSnap.push({ win, sym: rec.sym, a, badG, snap: rec.snap, fa }); }
            }
            out.push(rec);
        }
    }

    console.log(`\n[bf] 成交买点 ${out.length}｜fire 定位：N 口径且方向自检通过 ${stat.fireOk} / 回退 ${stat.fireFallback} / 失败 ${stat.fireBad}｜无 ticks ${stat.noTicks}`);
    console.log(`[bf] ⓪ 评估时刻 = 成交行时刻：自检不过 ${stat.nowBad}（成交时刻 − 创建时间 应 ≈ 快照 tokenAgeSec）`);
    for (const b of badNow) console.log(`    ✗ ${b.win} ${b.sym} ${L.short(b.a)} 信号 ${b.sig} 成交 ${b.trade} 快照 age ${b.ageSnap} ≠ 由成交时刻算 ${b.ageFromSig}`);
    console.log(`[bf] ① FA 重放 ≡ 独立参考：不符买点 ${stat.refBad}`);
    for (const b of badSamples) console.log(`    ✗ ${b.win} ${b.sym} ${L.short(b.a)} ${b.bad.join('/')} FA ${JSON.stringify(b.fa)} ≠ 参考 ${JSON.stringify(b.ref)}`);
    console.log(`[bf] ② 重放合计 ≡ 引擎落库 fire 快照：钱包数不符 ${stat.snapTotalBadN} / 买额不符 ${stat.snapTotalBadBnb} / 在场占比不符 ${stat.snapTotalBadHold}`);
    for (const b of badTotals) console.log(`    ✗ ${b.win} ${b.sym} ${L.short(b.a)} fire=${b.fire} age=${b.ageSec}s 快照 ${JSON.stringify(b.snap)} ≠ 重放 ${JSON.stringify(b.fa)}`);
    console.log(`[bf] ③ 快照已带十六键的买点 ${stat.snapWithGroups}（新代码实验）｜逐键不符 ${stat.snapGroupBad}`);
    for (const b of badSnap) console.log(`    ✗ ${b.win} ${b.sym} ${L.short(b.a)} ${b.badG.join('/')} 快照 ${JSON.stringify(Object.fromEntries(b.badG.map((g) => [g, b.snap[g]])))} ≠ 重放 ${JSON.stringify(Object.fromEntries(b.badG.map((g) => [g, b.fa[g]])))}`);

    // ── 分组命中 × 成交买点盈亏（样本内读数，只看分布）──
    const seen = new Set();
    const uniq = out.filter((r) => { const key = `${r.a}|${r.T}|${r.type}`; if (seen.has(key)) return false; seen.add(key); return true; });   // 窗口重叠去重（同票 × 时刻 × 类型）
    const withFa = uniq.filter((r) => r.fa);
    const line = (name, arr) => {
        const n = arr.length, win = arr.filter((r) => r.profitable).length, pnl = arr.reduce((s, r) => s + (r.pnl || 0), 0);
        const roi = n ? L.mean(arr.map((r) => r.roi)) : null;
        return `  ${name.padEnd(14)} ${String(n).padStart(5)} ${String(win).padStart(5)} ${(n ? (win / n * 100).toFixed(1) : '—').padStart(7)}% ${L.sgn(pnl).padStart(10)} ${roi == null ? '—' : (roi >= 0 ? '+' : '') + roi.toFixed(2) + '%'}`;
    };
    const dedupNote = uniq.length !== out.length ? `；同票 × 时刻 × 类型去重后 ${uniq.length}` : '';
    console.log(`\n[bf] 成交买点 × 分组命中（各组非互斥；四窗合并${dedupNote}；样本内——分组来自这四窗的行为统计）`);
    console.log('  分组            买点   盈利    胜率      Σpnl(B)   平均ROI');
    for (const [title, arr] of [['全部', withFa], ['做市买点', withFa.filter((r) => r.type === L.MM_TYPE)], ['非做市买点', withFa.filter((r) => r.type !== L.MM_TYPE)]]) {
        console.log(`  ── ${title}（${arr.length}）`);
        console.log(line('无 famous', arr.filter((r) => !GROUPS.some((g) => r.fa[g].buyN > 0))));
        for (const g of GROUPS) console.log(line(LABEL[g], arr.filter((r) => r.fa[g].buyN > 0)));
    }
    console.log('\n[bf] 读数分布（有该组钱包买过的买点上：中位数 / p10 / p90）');
    const q = (arr, p) => { const a = arr.filter((v) => v != null).sort((x, y) => x - y); if (!a.length) return null; const i = p < 0.5 ? Math.floor((a.length - 1) * p) : Math.ceil((a.length - 1) * p); return a[i]; };
    const fmt = (a) => (a.some((v) => v != null) ? [L.median(a), q(a, 0.1), q(a, 0.9)].map((v) => Number(v.toFixed(4))).join(' / ') : '—');
    for (const g of GROUPS) {
        const arr = withFa.filter((r) => r.fa[g].buyN > 0);
        console.log(`  ${LABEL[g].padEnd(8)} 钱包数 ${fmt(arr.map((r) => r.fa[g].buyN))}｜买额B ${fmt(arr.map((r) => r.fa[g].buyBnb))}｜在场% ${fmt(arr.map((r) => r.fa[g].hold))}｜距最近买入s ${fmt(arr.map((r) => r.fa[g].since))}`);
    }
    if (WANT_JSON) {
        const f = L.saveJson('bf.json', { generatedAt: new Date().toISOString(), rosterVersion: roster.version, stat, rounds: out });
        console.log(`\n[bf] 写出 ${f}`);
    }
    // 任何一路对账不符 = 非零退出（验证闸门）：先逐条归因，不要带着不符往下用
    process.exit(stat.refBad || stat.snapTotalBadN || stat.snapTotalBadBnb || stat.snapTotalBadHold || stat.snapGroupBad || stat.nowBad ? 1 : 0);
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
