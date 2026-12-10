#!/usr/bin/env node
/**
 * T313 续十一：famous 过度参与能不能控（2026-12-10 用户看 7TVM 的 ticks 页：「我认为 famous 在其中过度参与了，
 * 流动性基本上都是它们引来的（0x7f282a33… / 0x7a2363a4… / 0x877af245…）看看这种能控住不，合适控住不」）。
 *
 * 只读、零 DB 零网络。口径同 t28/t29/t30：引擎评估买点那一刻已喂给 FA 的非尘 tick；famous 因子用**真 FA**
 * 在买点时刻现算（名单 = 现行 config/rosters/*.json，经 FA 的静态加载器——与引擎同一份逻辑）。
 *
 * 用法：node scripts/mm-shape-study/t31-famous-overparticipation.cjs [--json]
 *
 * 续（2026-12-10 用户「famous 持仓，可以换持有在总流通的占比因子试试」）：3d 前置对拍 + 3e「合计持仓 ÷ 流通」
 * + 3f「单钱包最大持仓 ÷ 流通」——两个口径的分子分母从 FA 状态原样读出，与现成键 famousHoldSharePct /
 * famousCopyWalletCircPct 逐票对拍不过即抛错。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { asOfTicks } = require('./t28-block-bollinger-dispersion.cjs');

const ROOT = path.join(__dirname, '..', '..');
const MM_DIR = path.join(ROOT, 'data', 'type-study', 'mm-rhythm');
const TICKS_GZ = path.join(ROOT, 'logs', 'mmstudy-data', 'wss-ticks-new.jsonl.gz');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const CASE = '0x560c4254e72c9b0e94ab5ac7fc9705265f6e7777'; // 7TVM
const NAMED = ['0x7f282a3313bc8e375f2f0893a8518b4b00ed6e55', '0x7a2363a401b2340c7941dd2eeff0196a5078d2e6', '0x877af245c61289b24f0c619a4346cdbc68f1aaac'];

const FKEYS = ['famousBuySharePct', 'famousHoldSharePct', 'famousParticipantWallets', 'famousLifetimeBuyN', 'famousLifetimeBuyBnb', 'famousEarlyBuySharePct', 'famousCopyWalletCircPct', 'famousCopyWalletSupplyPct',
    'smartCopyWalletCircPct', 'smartLifetimeBuyN', 'maxCopyWalletHolderCircPct', 'buyWallets', 'holdersExDust', 'totalBuyBnb'];

function rowToTick(row) {
    return {
        token_address: row.token_address, trade_type: row.trade_type, trader_address: row.trader_address,
        sender_address: row.sender_address || null, price_bnb: Number(row.price_bnb),
        bnb_amount: Number(row.bnb_amount || 0), token_amount: Number(row.token_amount || 0),
        block_number: row.block_number != null ? Number(row.block_number) : null,
        timestamp: new Date(row.block_time).getTime(), tx_hash: row.tx_hash,
        log_index: row.log_index != null ? Number(row.log_index) : null, price_outlier: row.price_outlier || false,
        platform: row.platform || null, quote_token: row.quote_token || null,
    };
}

function loadTokens() {
    const rd = (f) => JSON.parse(fs.readFileSync(path.join(MM_DIR, f), 'utf8'));
    const labels = rd('labels-20261209.json').items;
    const feat = new Map(rd('features-20261210.json').map((x) => [x.a.toLowerCase(), x]));
    const buys = new Map(rd('buy-times-20261210.json').items.map((x) => [x.a, x]));
    const want = new Map(labels.map((r) => [r.a.toLowerCase(), r]));
    const buf = zlib.gunzipSync(fs.readFileSync(TICKS_GZ));
    const by = new Map();
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
        if (buf[i] !== 10) continue;
        const line = buf.toString('utf8', start, i); start = i + 1;
        if (!line) continue;
        const r = JSON.parse(line);
        const a = String(r.token_address).toLowerCase();
        if (!want.has(a)) continue;
        if (!by.has(a)) by.set(a, []);
        by.get(a).push(r);
    }
    return { labels, feat, buys, by };
}

(async () => {
    // 名单：走 FA 的静态加载器（与引擎同一份逻辑）
    const loadInfo = {};
    for (const name of ['loadFamousCopyWallets', 'loadCopyWalletRoster', 'loadSmartMoneyWallets', 'loadNotoriousWallets', 'loadMachineWallets', 'loadSybilClusters', 'loadCheatCrewWallets']) {
        try { const r = await FA[name](); loadInfo[name] = Array.isArray(r) ? r.length : (r && r.size != null ? r.size : 'ok'); }
        catch (e) { loadInfo[name] = 'FAIL: ' + e.message; }
    }
    const famousRoster = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8')).wallets.map((w) => String(w).toLowerCase()));
    for (const w of NAMED) if (!famousRoster.has(w)) throw new Error(`用户点名的钱包不在 famous 名单：${w}`);

    const { labels, feat, buys, by } = loadTokens();
    const T = [];
    for (const [a, r] of labels.map((x) => [x.a.toLowerCase(), x])) {
        const b = buys.get(a), f = feat.get(a);
        if (!by.has(a) || !b || !f) throw new Error(`${r.sym} ${a} 缺数据`);
        const fireMs = new Date(b.createdAt).getTime();
        const ticks = asOfTicks(by.get(a), fireMs);
        const fa = new FA({ fourmemeWs: { maxTrackedTokens: 4 }, maintainClassifierTracks: false }, null);
        fa.registerToken(a, { createdAtMs: ticks[0].timestamp, totalSupply: 0, symbol: r.sym, creatorAddress: null, platform: ticks[0].platform || null, graduationThresholdBnb: null, createTxHash: null, launchPriceBnb: null });
        for (const t of ticks) fa.processTick(rowToTick(t), { emitFactors: false });
        const fm = fa.buildFactorMap(a, fireMs);
        const fac = {};
        for (const k of FKEYS) fac[k] = fm[k];
        // 「持有在总流通的占比」口径（2026-12-10 用户「famous 持仓，可以换持有在总流通的占比因子试试」）：
        // 分母 = FA 同一个流通分母 _circDen = max(_circTokens, Σ正净持仓)（T91a）；分子 = famous 钱包合计正净持仓。
        // 两个现成键各占一半：famousHoldSharePct = 合计 ÷ Σ正净持仓；famousCopyWalletCircPct = 单钱包最大 ÷ 流通。
        // 这里把四个量都从 FA 状态里原样读出来，与两个现成键逐票对拍后再用。
        const st = fa._states.get(a);
        let posSum = 0, famHoldNet = 0, famMaxNet = 0;
        for (const [addr, v] of st._walletNetTokens) {
            if (!(v > 0)) continue;
            posSum += v;
            if (famousRoster.has(String(addr).toLowerCase())) { famHoldNet += v; if (v > famMaxNet) famMaxNet = v; }
        }
        const circDen = Math.max(st._circTokens, posSum);
        const hold = {
            circTokens: st._circTokens, posSum, circDen, famousHoldNet: famHoldNet, famousMaxNet: famMaxNet,
            famousHoldCircPct: circDen > 0 ? famHoldNet / circDen * 100 : 0,     // 合计 ÷ 流通（用户要试的口径）
            famousMaxCircPct: circDen > 0 ? famMaxNet / circDen * 100 : 0,        // 单钱包最大 ÷ 流通（现成键的分子分母）
            famousHoldPosPct: posSum > 0 ? famHoldNet / posSum * 100 : 0,         // 合计 ÷ Σ正净持仓（现成键的分子分母）
        };
        // 逐钱包（买点前）：famous / 非 famous 买入额、笔数、净持仓 token
        const acc = new Map(); let totalBuy = 0;
        for (const t of ticks) {
            const w = String(t.sender_address || t.trader_address || '').toLowerCase();
            const bn = Number(t.bnb_amount), tk = Number(t.token_amount || 0), isBuy = /buy/i.test(t.trade_type);
            if (!acc.has(w)) acc.set(w, { w, buy: 0, sell: 0, bn: 0, sn: 0, net: 0 });
            const o = acc.get(w);
            if (isBuy) { o.buy += bn; o.bn++; totalBuy += bn; o.net += tk; } else { o.sell += bn; o.sn++; o.net -= tk; }
        }
        const famous = [...acc.values()].filter((o) => o.buy > 0 && famousRoster.has(o.w)).sort((p, q) => q.buy - p.buy);
        T.push({ a, sym: r.sym, label: r.label, strength: r.strength, pnl: f.pnl, tag: b.tag, gold: !!f.gold, nTicks: ticks.length, buySec: (fireMs - ticks[0].timestamp) / 1000,
            fac, hold, ticks, famousBuyBnb: famous.reduce((s, o) => s + o.buy, 0), famousWallets: famous.map((o) => ({ w: o.w, buy: +o.buy.toFixed(4), bn: o.bn, sell: +o.sell.toFixed(4), sn: o.sn })),
            famousBuyShareLocal: totalBuy > 0 ? 100 * famous.reduce((s, o) => s + o.buy, 0) / totalBuy : 0, totalBuyBnbLocal: totalBuy, allTicks: by.get(a) });
        fa._states.delete(a);
    }

    const isNo = (x) => x.label === 'no', isMM = (x) => x.label === 'yes', isStr = (x) => isMM(x) && x.strength === 'strong';
    const lab = (x) => x.label === 'yes' ? `做市${x.strength ? '·' + ({ strong: '强', weak: '弱', unconventional: '非主流' }[x.strength] || x.strength) : ''}` : x.label === 'no' ? '非做市' : '两可';
    const sum = (a, t) => a.filter((x) => x.tag === t).reduce((s, x) => s + x.pnl, 0);
    const out = {};
    console.log('═══ 0. 名单加载（FA 静态加载器）═══');
    console.log('  ' + JSON.stringify(loadInfo));
    // 一致性：本地按名单算的 famous 买额占比 ≈ FA 的 famousBuySharePct（口径对拍）
    let maxDiff = 0;
    for (const x of T) maxDiff = Math.max(maxDiff, Math.abs(x.famousBuyShareLocal - (x.fac.famousBuySharePct || 0)));
    console.log(`  口径对拍：本地「famous 买入额 ÷ 买入合计」与 FA famousBuySharePct 最大差 ${maxDiff.toFixed(2)} 个百分点（应 ≈0）`);

    console.log('\n═══ 1. 案源 7TVM 在买点前（首笔后 60 秒）═══');
    const S = T.find((x) => x.a === CASE);
    const t0 = new Date(S.allTicks.slice().sort((p, q) => (Number(p.block_number) - Number(q.block_number)) || (Number(p.log_index) - Number(q.log_index)))[0].block_time).getTime();
    console.log(`  ${S.sym} ${S.a}：标注 ${lab(S)}｜${S.tag} 盈亏 ${S.pnl.toFixed(4)} B｜买点在首笔后 ${S.buySec.toFixed(1)}s｜买点前 ${S.nTicks} 笔、买入合计 ${S.totalBuyBnbLocal.toFixed(4)} B`);
    console.log(`  FA 买点读数：famous 买额占比 ${S.fac.famousBuySharePct}%｜famous 持仓占比 ${S.fac.famousHoldSharePct}%｜已买过的 famous 钱包数 ${S.fac.famousParticipantWallets}｜famous 累计买 ${S.fac.famousLifetimeBuyBnb} B`);
    for (const o of S.famousWallets) console.log(`    famous ${o.w}${NAMED.includes(o.w) ? ' ★用户点名' : ''}：买 ${o.buy.toFixed(4)} B（${o.bn} 笔，占买点前买入额 ${(100 * o.buy / S.totalBuyBnbLocal).toFixed(1)}%）｜卖 ${o.sell.toFixed(4)} B（${o.sn} 笔）`);
    console.log('  逐笔（★=用户点名的三个钱包；▲=买点前）：');
    const namedSet = new Set(NAMED);
    for (const t of S.allTicks) {
        const rel = (new Date(t.block_time).getTime() - t0) / 1000;
        if (rel > 60) break;
        const w = String(t.sender_address || t.trader_address || '').toLowerCase();
        if (!namedSet.has(w)) continue;
        console.log(`    ${rel <= S.buySec ? '▲' : ' '} t+${rel.toFixed(0)}s ${/buy/i.test(t.trade_type) ? '买' : '卖'} ${Number(t.bnb_amount).toFixed(4)}B 钱包 ${w.slice(2, 8)}…`);
    }

    console.log('\n═══ 2. 109 张全集：famous 买额占比的分布与盈亏 ═══');
    const buckets = [[-1, 0.0001, '0（没有 famous 买过）'], [0.0001, 10, '(0, 10%]'], [10, 20, '(10, 20%]'], [20, 30, '(20, 30%]'], [30, 40, '(30, 40%]'], [40, 50, '(40, 50%]'], [50, 101, '> 50%']];
    for (const [lo, hi, name] of buckets) {
        const g = T.filter((x) => x.fac.famousBuySharePct > lo && x.fac.famousBuySharePct <= hi);
        if (!g.length) { console.log(`  ${name.padEnd(18)} 0 张`); continue; }
        console.log(`  ${name.padEnd(18)} ${String(g.length).padStart(3)} 张（非做市 ${g.filter(isNo).length} / 做市 ${g.filter(isMM).length} / 强 ${g.filter(isStr).length}；金狗 ${g.filter((x) => x.gold).length}；盈 ${g.filter((x) => x.pnl > 0).length} 亏 ${g.filter((x) => x.pnl < 0).length}）合计 ${(g.reduce((s, x) => s + x.pnl, 0) >= 0 ? '+' : '') + g.reduce((s, x) => s + x.pnl, 0).toFixed(4)} B｜w1 ${sum(g, 'w1').toFixed(4)} / w2 ${sum(g, 'w2').toFixed(4)}`);
    }

    const grid = (title, vf, lines, fmt) => {
        console.log(`\n═══ ${title} ═══`);
        console.log('   线        命中（非做市/做市/强）金狗  Δ w1 / w2（被拦票盈亏取负）   其中盈利票（金狗）       7TVM');
        const res = {};
        for (const L of lines) {
            const hit = T.filter((x) => vf(x) >= L);
            const w1 = -sum(hit, 'w1'), w2 = -sum(hit, 'w2');
            const winners = hit.filter((x) => x.pnl > 0);
            res[String(L)] = hit.map((x) => x.a);
            console.log(`   ${fmt(L).padEnd(9)} ${String(hit.length).padStart(3)}（${hit.filter(isNo).length}/${hit.filter(isMM).length}/${hit.filter(isStr).length}）金狗 ${String(hit.filter((x) => x.gold).length).padStart(2)}  ${(w1 >= 0 ? '+' : '') + w1.toFixed(4)} / ${(w2 >= 0 ? '+' : '') + w2.toFixed(4)} ${(w1 > 0 && w2 > 0 ? '两窗正' : w1 < 0 && w2 < 0 ? '两窗负' : '分歧').padEnd(6)}   ${winners.length ? winners.sort((p, q) => q.pnl - p.pnl).slice(0, 6).map((x) => `${x.sym}${x.gold ? '🐕' : ''} ${x.pnl.toFixed(3)}`).join('、') : '—'}   ${hit.some((x) => x.a === CASE) ? '✓' : '-'}`);
        }
        return res;
    };
    out.buyShare = grid('3a 规则「famous 买额占比 >= X%」（流量口径：买点前买入里有多少是 famous 买的）', (x) => x.fac.famousBuySharePct, [10, 20, 25, 30, 35, 40, 50, 60, 70, 80], (L) => L + '%');
    out.holdShare = grid('3b 规则「famous 持仓占比 >= Y%」（存量口径：在场筹码里 famous 占多少）', (x) => x.fac.famousHoldSharePct, [10, 15, 20, 25, 30, 40, 50], (L) => L + '%');
    out.wallets = grid('3c 规则「买点前已买过的 famous 钱包数 >= N」', (x) => x.fac.famousParticipantWallets, [2, 3, 4, 5, 6], (L) => L + ' 个');

    // ── 持有在总流通的占比（2026-12-10 用户建议）──
    console.log('\n═══ 3d 前置对拍：从 FA 状态读出的分子分母 ≡ 两个现成键 ═══');
    let dPos = 0, dMax = 0, denDiff = [];
    for (const x of T) {
        dPos = Math.max(dPos, Math.abs(x.hold.famousHoldPosPct - (x.fac.famousHoldSharePct || 0)));   // 现成键保留两位小数
        dMax = Math.max(dMax, Math.abs(x.hold.famousMaxCircPct - (x.fac.famousCopyWalletCircPct || 0)));
        if (Math.abs(x.hold.circDen - x.hold.posSum) > 1e-6 * Math.max(1, x.hold.posSum)) denDiff.push(x);
    }
    console.log(`  合计÷Σ正净 vs famousHoldSharePct 最大差 ${dPos.toFixed(4)} 个百分点（现成键两位小数，应 <0.006）｜单钱包÷流通 vs famousCopyWalletCircPct 最大差 ${dMax.toExponential(2)}（应 ≈0）`);
    if (dPos >= 0.006 || dMax > 1e-9) throw new Error('口径对拍不过：研究脚本的分子分母与 FA 现成键不一致');
    console.log(`  两个分母：流通分母 max(流通, Σ正净) 与 Σ正净持仓 不相等的票 ${denDiff.length}/${T.length} 张${denDiff.length ? '：' + denDiff.map((x) => `${x.sym}(流通 ${x.hold.circTokens.toExponential(3)} / Σ正 ${x.hold.posSum.toExponential(3)})`).join('、') : '——流通口径与 Σ正净口径在全集上逐票等价'}`);
    out.holdCirc = grid('3e 规则「famous 合计持仓 ÷ 流通 >= Y%」（持有在总流通的占比）', (x) => x.hold.famousHoldCircPct, [10, 15, 20, 25, 30, 35, 40, 50], (L) => L + '%');
    out.maxCirc = grid('3f 规则「famous 单钱包最大持仓 ÷ 流通 >= Y%」（现成键 famousCopyWalletCircPct）', (x) => x.hold.famousMaxCircPct, [10, 15, 20, 25, 30, 35, 40, 50], (L) => L + '%');
    console.log('\n  持仓占比读数最高的 15 张（合计÷流通｜单钱包÷流通｜买额占比｜famous 买入额）：');
    for (const x of T.slice().sort((p, q) => q.hold.famousHoldCircPct - p.hold.famousHoldCircPct).slice(0, 15)) {
        console.log(`   ${x.sym.padEnd(12)} ${x.a} | ${lab(x)}${x.gold ? ' 金狗' : ''} | ${x.tag} ${(x.pnl >= 0 ? '+' : '') + x.pnl.toFixed(4)}｜${x.hold.famousHoldCircPct.toFixed(2).padStart(6)}%｜${x.hold.famousMaxCircPct.toFixed(2).padStart(6)}%｜${String(x.fac.famousBuySharePct).padStart(6)}%｜${x.famousBuyBnb.toFixed(4)} B / 总买 ${x.totalBuyBnbLocal.toFixed(3)} B｜famous 钱包 ${x.fac.famousParticipantWallets}｜买点 ${x.buySec.toFixed(1)}s`);
    }

    console.log('\n═══ 4. 7TVM 被哪些线覆盖、同时被拦的是谁（买额占比线 40% 为例）═══');
    const h40 = T.filter((x) => x.fac.famousBuySharePct >= 40).sort((p, q) => p.pnl - q.pnl);
    for (const x of h40) console.log(`   ${x.sym} | ${x.a} | ${lab(x)}${x.gold ? ' 金狗' : ''} | ${x.tag} ${(x.pnl >= 0 ? '+' : '') + x.pnl.toFixed(4)}｜famous 买额占比 ${x.fac.famousBuySharePct}% 持仓 ${x.fac.famousHoldSharePct}% 钱包数 ${x.fac.famousParticipantWallets}｜买点 ${x.buySec.toFixed(1)}s`);
    console.log(`   合计 ${h40.length} 张：Δ ${(-sum(h40, 'w1')).toFixed(4)} / ${(-sum(h40, 'w2')).toFixed(4)}`);

    if (process.argv.includes('--json')) {
        const f = path.join(MM_DIR, 't31-famous-out.json');
        fs.writeFileSync(f, JSON.stringify({ _comment: 'T313 续十一 famous 过度参与（2026-12-10）：109 张买点时刻的 famous 因子（真 FA 现算、现行名单）', loadInfo, tokens: T.map((x) => ({ a: x.a, sym: x.sym, label: x.label, strength: x.strength, pnl: x.pnl, tag: x.tag, gold: x.gold, buySec: x.buySec, fac: x.fac, hold: x.hold, famousBuyBnb: x.famousBuyBnb, famousWallets: x.famousWallets, totalBuyBnbLocal: x.totalBuyBnbLocal })), grids: out }));
        console.log(`\n已写 ${path.relative(ROOT, f)}`);
    }
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
