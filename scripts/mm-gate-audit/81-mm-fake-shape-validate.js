#!/usr/bin/env node
// 假做市形态研究·跨窗口验证（本地，零 DB）：开发集 w48 三窗（112 回合）+ 旧窗口 w4dir（12-05~12-14 四窗）/ pt155（三窗）上
// 统一重算同一批候选条件，检查方向是否跨窗口一致。data/audit 产物均在本地 logs/。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.resolve(__dirname, '..', '..');
const BASE = path.join(ROOT, 'logs/mm-fake-shape-20261215');

function loadSet(name, auditDir, featFile) {
    const feats = fs.readFileSync(path.join(BASE, featFile), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const wins = [...new Set(feats.map((r) => r.w))];
    const auditById = new Map();
    for (const w of wins) {
        const af = path.join(ROOT, auditDir, `audit-${w}.jsonl.gz`);
        if (!fs.existsSync(af)) { console.log(`⚠ 缺 audit ${af}`); continue; }
        for (const l of zlib.gunzipSync(fs.readFileSync(af)).toString().split('\n').filter(Boolean)) {
            const r = JSON.parse(l);
            auditById.set(r.id, r);
        }
    }
    const rows = feats.map((f) => {
        const a = auditById.get(f.id) || {};
        return { ...f, tf: a.tf || {}, hits: new Set([...(a.hit || []), ...(a.rawHits || [])]) };
    }).filter((r) => r.type === 'market_maker_regular_pit' && r.exec === true);
    return { name, wins, rows };
}
const SETS = [
    loadSet('w48', 'logs/mm-audit-20261215-w48', 'features.jsonl'),
    loadSet('old-w4', 'logs/mm-audit-w4', 'features-w4dir.jsonl'),
    loadSet('pt155', 'logs/mm-audit-20261212-pt155', 'features-pt155.jsonl'),
];

const fg = (r, g) => (r.calc.famousGroups && r.calc.famousGroups[g] ? r.calc.famousGroups[g].buyWallets : 0);
const CAND = {
    famousSpwN1: (r) => (r.calc.famousSpwBuyWallets || 0) >= 1,
    famousAnyN1: (r) => (r.calc.famousAnyGroupBuyWallets || 0) >= 1,
    famousScalperN1: (r) => fg(r, 'scalper') >= 1,
    famousSwingN1: (r) => fg(r, 'swing') >= 1,
    famousPartialN1: (r) => fg(r, 'partial') >= 1,
    famousHolderN1: (r) => fg(r, 'holder') >= 1,
    fbs_ge8: (r) => r.tf.firstBlockBuySupplyPct >= 8,
    fbs_ge12: (r) => r.tf.firstBlockBuySupplyPct >= 12,
    maxBlock_ge12: (r) => r.tf.maxBlockBuyBnb >= 1.2,
    maxBlock_ge13: (r) => r.tf.maxBlockBuyBnb >= 1.3,
    spw_and_maxBlock12: (r) => (r.calc.famousSpwBuyWallets || 0) >= 1 && r.tf.maxBlockBuyBnb >= 1.2,
    spw_or_fbs8: (r) => (r.calc.famousSpwBuyWallets || 0) >= 1 || r.tf.firstBlockBuySupplyPct >= 8,
    spw_and_fbs_lt8: (r) => (r.calc.famousSpwBuyWallets || 0) >= 1 && !(r.tf.firstBlockBuySupplyPct >= 8),
    fbs8_notSpw: (r) => !((r.calc.famousSpwBuyWallets || 0) >= 1) && r.tf.firstBlockBuySupplyPct >= 8,
    healthy_notSpw_fbs_lt8: (r) => !((r.calc.famousSpwBuyWallets || 0) >= 1) && !(r.tf.firstBlockBuySupplyPct >= 8),
    split_buy: (r) => r.hits.has('split_buy'),
    repeatBuyer_gt0: (r) => (r.calc.repeatBuyerWalletSharePct || 0) > 0,
    exactRt_60_2: (r) => r.calc.exactRtSellSharePct >= 60 && r.calc.crossExactSellCount >= 2,
    exactRt_50_1: (r) => r.calc.exactRtSellSharePct >= 50 && r.calc.crossExactSellCount >= 1,
    bundle4_ge60: (r) => r.calc.bundle4WalletBuyerSharePct >= 60,
    multiSeller_ge70: (r) => r.calc.multiSellerBnbSharePct >= 70,
    maxBuyW_ge10: (r) => r.calc.maxBuyWalletBlockWallets >= 10,
    cluster_w10_sold50: (r) => r.calc.maxBuyWalletBlockWallets >= 8 && r.calc.maxBuyCluster && r.calc.maxBuyCluster.soldTokPct >= 40,
    notorious_anyBought: (r) => (r.calc.notoriousBuyWallets || 0) >= 1,
    notorious_bought_out: (r) => (r.calc.notoriousBuyWallets || 0) >= 1 && (r.calc.notoriousSoldRatio || 0) >= 0.7,
    famHarvest: (r) => !!r.calc.famHarvestHit,
};

const st = (a) => {
    const n = a.length;
    const w = a.filter((r) => r.pnl > 0).length;
    const p = a.reduce((s, r) => s + (r.pnl || 0), 0);
    return { n, win: w, wr: n ? +(w / n * 100).toFixed(1) : null, pnl: +p.toFixed(4), roi: n ? +(p / (n * 0.2) * 100).toFixed(1) : null };
};
const fmt = (s) => `${String(s.n).padStart(3)}/${String(s.win).padStart(2)}(${s.wr == null ? '-' : s.wr}%)/${s.pnl.toFixed(3)}`;

for (const set of SETS) {
    console.log(`\n================ ${set.name}（普通做市币已成交 ${set.rows.length} 回合：${set.wins.map((w) => `${w}=${set.rows.filter((r) => r.w === w).length}`).join(' ')}）================`);
    const base = st(set.rows);
    console.log(`基线 ${fmt(base)}`);
    for (const [name, fn] of Object.entries(CAND)) {
        const hit = set.rows.filter(fn), rest = set.rows.filter((r) => !hit.includes(r));
        if (!hit.length) continue;
        const h = st(hit), t = st(rest);
        const dir = h.pnl < 0 && t.pnl > h.pnl ? '负' : (h.pnl > 0 && h.roi > t.roi ? '正' : '混');
        console.log(`${name.padEnd(24)} ${dir} 命中 ${fmt(h)} | 留集 ${fmt(t)} | 逐窗: ${set.wins.map((w) => { const x = set.rows.filter((r) => r.w === w && fn(r)); return x.length ? `${w}:${x.length}/${x.filter((r) => r.pnl > 0).length}/${x.reduce((s, r) => s + r.pnl, 0).toFixed(3)}` : null; }).filter(Boolean).join(' ')}`);
    }
}
