#!/usr/bin/env node
// 假做市形态研究·本地分析（零 DB 零网络）：
//   读 w48 三窗 audit（logs/mm-audit-20261215-w48）+ 182 抽取的 fire 前缀新特征（logs/mm-fake-shape-20261215/features.jsonl）
//   样本 = 普通做市币已成交回合（112），比较假做市候选特征与回合盈亏/事后走势。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.resolve(__dirname, '..', '..');
const AUDIT_DIR = process.env.MM_AUDIT_DIR || path.join(ROOT, 'logs/mm-audit-20261215-w48');
const FEAT_FILE = process.env.MM_FEAT_FILE || path.join(ROOT, 'logs/mm-fake-shape-20261215/features.jsonl');
const WINS = ['w1', 'w2', 'w3'];

const auditById = new Map();
for (const w of WINS) {
    const rows = zlib.gunzipSync(fs.readFileSync(path.join(AUDIT_DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    for (const r of rows) auditById.set(r.id, { ...r, w });
}
const feats = fs.readFileSync(FEAT_FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const rows = feats.map((f) => {
    const a = auditById.get(f.id) || {};
    return { ...f, tf: a.tf || {}, hits: new Set([...(a.hit || []), ...(a.rawHits || [])]), audit: a };
}).filter((r) => r.type === 'market_maker_regular_pit' && r.exec === true);

const sum = (a) => a.reduce((s, x) => s + x, 0);
function st(rs) {
    const xs = rs.filter((r) => Number.isFinite(r.pnl));
    const n = xs.length;
    const win = xs.filter((r) => r.pnl > 0).length;
    const pnl = sum(xs.map((r) => r.pnl));
    const cost = sum(xs.map((r) => r.cost || 0.2));
    const per = {};
    for (const w of WINS) {
        const ww = xs.filter((r) => r.w === w);
        per[w] = ww.length ? { n: ww.length, win: ww.filter((r) => r.pnl > 0).length, pnl: +sum(ww.map((r) => r.pnl)).toFixed(4) } : null;
    }
    return { n, win, wr: n ? +(win / n * 100).toFixed(1) : null, pnl: +pnl.toFixed(4), roi: cost ? +(pnl / cost * 100).toFixed(2) : null, per };
}
const pnlOf = (rs) => +sum(rs.map((r) => r.pnl)).toFixed(4);

// 把 calc 与 tf 摊平成 { key: fn(r) } 取值器
const getCalc = (obj, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const fields = new Map();
const addField = (name, fn) => fields.set(name, fn);
for (const k of Object.keys(rows[0].calc)) {
    if (['maxBuyCluster', 'firstBuyCluster'].includes(k)) continue;
    addField('c.' + k, (r) => r.calc[k]);
}
for (const ck of ['maxBuyCluster', 'firstBuyCluster']) {
    for (const k of ['wallets', 'buyBnb', 'sellBnb', 'soldTokPct', 'soldWalletPct', 'soldHalfWalletPct', 'soldAllWalletPct']) {
        addField(`c.${ck}.${k}`, (r) => (r.calc[ck] ? r.calc[ck][k] : undefined));
    }
}
// 只看 tf 里数值键
const tfKeys = new Set();
for (const r of rows) for (const [k, v] of Object.entries(r.tf || {})) if (typeof v === 'number' && Number.isFinite(v)) tfKeys.add(k);
for (const k of [...tfKeys].sort()) addField('tf.' + k, (r) => r.tf[k]);

console.log(`样本：普通做市币已成交 ${rows.length} 回合｜Σpnl ${pnlOf(rows)} B｜胜 ${rows.filter((r) => r.pnl > 0).length}`);
for (const w of WINS) console.log(`  ${w}:`, JSON.stringify(st(rows.filter((r) => r.w === w))));
console.log('缓存 tf 数值键', tfKeys.size, '｜calc 字段', fields.size);

function uniqSorted(vals) {
    return [...new Set(vals.filter((v) => Number.isFinite(v)))].sort((a, b) => a - b);
}
function thresholdsFor(vals) {
    const u = uniqSorted(vals);
    if (!u.length) return [];
    const th = new Set();
    if (u.length <= 15) { for (const v of u) th.add(v); }
    else {
        for (const q of [0.1, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9]) {
            th.add(u[Math.min(u.length - 1, Math.floor(q * u.length))]);
        }
        th.add(u[0]); th.add(u[u.length - 1]);
    }
    return [...th];
}

const mode = process.argv[2] || 'scan';
if (mode === 'scan') {
    // 单字段阈值扫描：命中组（>=thr 或 <=thr）在三个窗口都出现且整体为负 / 或整体正向
    const out = [];
    for (const [name, fn] of fields) {
        const vals = rows.map(fn);
        const numeric = vals.filter((v) => typeof v === 'number' && Number.isFinite(v));
        if (numeric.length < 20) continue;
        const ths = thresholdsFor(numeric);
        for (const thr of ths) {
            for (const dir of ['>=', '<=']) {
                const hit = rows.filter((r) => { const v = fn(r); return typeof v === 'number' && Number.isFinite(v) && (dir === '>=' ? v >= thr : v <= thr); });
                const rest = rows.filter((r) => !hit.includes(r));
                if (hit.length < 4 || rest.length < 4) continue;
                const h = st(hit), t = st(rest);
                const nonNullWins = WINS.filter((w) => h.per[w] && h.per[w].n > 0);
                if (nonNullWins.length < 2) continue;
                const allNeg = nonNullWins.every((w) => h.per[w].pnl < 0);
                const allPos = nonNullWins.every((w) => h.per[w].pnl > 0);
                // 看命中是否真的比留集差/好（留集更保守：整体 pnl 方向）
                if (allNeg && h.pnl < 0 && t.pnl > h.pnl) out.push({ name, dir, thr, neg: true, h, t });
                if (allPos && h.pnl > 0 && h.roi > t.roi) out.push({ name, dir, thr, neg: false, h, t });
            }
        }
    }
    // 去重：每字段保留最优（按命中组 pnl 最小/最大）
    const bestNeg = new Map(), bestPos = new Map();
    for (const o of out) {
        const m = o.neg ? bestNeg : bestPos;
        const cur = m.get(o.name);
        if (!cur || (o.neg ? o.h.pnl < cur.h.pnl : o.h.pnl > cur.h.pnl)) m.set(o.name, o);
    }
    const fmt = (o) => `${o.name} ${o.dir} ${o.thr}｜命中 ${String(o.h.n).padStart(2)} 回合 胜率 ${o.h.wr}% Σpnl ${o.h.pnl} ROI ${o.h.roi}%｜留集 ${o.t.n} 回合 ${o.t.pnl} (${o.t.roi}%)｜${WINS.map((w) => `${w}:${o.h.per[w] ? o.h.per[w].n + '/' + o.h.per[w].pnl : '-'}`).join(' ')}`;
    console.log('\n=== 三窗一致负向命中（命中组每窗都负）按命中 Σpnl 升序 top 25 ===');
    for (const o of [...bestNeg.values()].sort((a, b) => a.h.pnl - b.h.pnl).slice(0, 25)) console.log(' ', fmt(o));
    console.log('\n=== 三窗一致正向命中（命中组每窗都正且 ROI>留集）按命中 Σpnl 降序 top 25 ===');
    for (const o of [...bestPos.values()].sort((a, b) => b.h.pnl - a.h.pnl).slice(0, 25)) console.log(' ', fmt(o));
}

if (mode === 'bucket') {
    // bucket <字段名> <边界逗号分>
    const name = process.argv[3];
    const cuts = (process.argv[4] || '').split(',').filter(Boolean).map(Number);
    const fn = fields.get(name) || (() => undefined);
    const get = fields.get(name) ? fn : (r) => getCalc(r.calc, name);
    const buckets = [];
    let prev = -Infinity;
    for (const c of [...cuts, Infinity]) {
        const rs = rows.filter((r) => { const v = get(r); return typeof v === 'number' && Number.isFinite(v) && v >= prev && v < c; });
        const nu = rows.filter((r) => { const v = get(r); return typeof v !== 'number' || !Number.isFinite(v); });
        const s = st(rs);
        buckets.push(`${prev === -Infinity ? '-∞' : prev}~${c === Infinity ? '+∞' : c}: n=${s.n} 胜率=${s.wr}% Σ=${s.pnl} ROI=${s.roi}% [${WINS.map((w) => `${w}:${s.per[w] ? s.per[w].n + '/' + s.per[w].pnl : '-'}`).join(' ')}]`);
        prev = c;
    }
    console.log(`=== ${name} 分桶 ===`);
    for (const b of buckets) console.log(' ', b);
    const nulls = rows.filter((r) => { const v = get(r); return typeof v !== 'number' || !Number.isFinite(v); });
    if (nulls.length) console.log(`  null/无值: n=${nulls.length} Σ=${pnlOf(nulls)}`);
}

if (mode === 'combo') {
    // 组合查询：每项是 && 连接的子句；子句形如 "c.xxx>=1" / "tf.xxx<=2" / "hits.fam_harvest"
    // 用法：node 81-mm-fake-shape-analyze.js combo "c.maxBuyCluster.wallets>=8 && c.maxBuyCluster.soldTokPct>=40" ...
    const V = (r, k) => {
        if (k.startsWith('hits.')) return r.hits.has(k.slice(5)) ? 1 : 0;
        if (k.startsWith('c.')) return getCalc(r.calc, k.slice(2));
        if (k.startsWith('tf.')) return r.tf[k.slice(3)];
        return getCalc(r.calc, k) ?? r.tf[k];
    };
    for (const spec of process.argv.slice(3)) {
        const clauses = spec.split('&&').map((x) => x.trim()).filter(Boolean).map((cl) => {
            if (/^hits\./.test(cl)) return { boolean: true, pred: (r) => r.hits.has(cl.slice(5)) };
            const m = cl.match(/^([A-Za-z0-9_.]+)\s*(>=|<=|==|>|<)\s*(-?[\d.eE+-]+)$/);
            if (!m) throw new Error(`子句格式错: ${cl}`);
            const [, k, op, val] = m;
            const num = Number(val);
            return {
                boolean: false,
                pred: (r) => {
                    const v = V(r, k);
                    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
                    if (op === '>=') return v >= num;
                    if (op === '<=') return v <= num;
                    if (op === '>') return v > num;
                    if (op === '<') return v < num;
                    return v === num;
                },
            };
        });
        const test = rows.filter((r) => clauses.every((c) => c.pred(r)));
        const rest = rows.filter((r) => !test.includes(r));
        const h = st(test), t = st(rest);
        console.log(`\n===[${spec}] 命中 ${h.n} 回合 胜 ${h.win} 胜率 ${h.wr}% Σpnl ${h.pnl} ROI ${h.roi}% | 留集 ${t.n} 回合 Σ ${t.pnl} ROI ${t.roi}%`);
        console.log('   per-window 命中:', WINS.map((w) => `${w}:${h.per[w] ? h.per[w].n + '/' + h.per[w].win + '胜/' + h.per[w].pnl : '-'}`).join('  '));
        console.log('   per-window 留集:', WINS.map((w) => `${w}:${t.per[w] ? t.per[w].n + '/' + t.per[w].win + '胜/' + t.per[w].pnl : '-'}`).join('  '));
        if (test.length && test.length <= 40) console.log('   命中票:', test.map((r) => `${r.sym || r.a.slice(0, 8)}(${r.w},${r.pnl.toFixed(3)})`).join(' '));
    }
}
