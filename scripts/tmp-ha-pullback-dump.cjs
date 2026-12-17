#!/usr/bin/env node
// 临时：dump 某点位类型的全部 BUY 信号明细（成交 / 被拦）——判断「命中太少是否还保留」用。
// 用法：MM_AUDIT_DIR=<目录> node scripts/tmp-ha-pullback-dump.cjs [类型id]
'use strict';
const path = require('path'), fs = require('fs'), zlib = require('zlib');
const DIR = process.env.MM_AUDIT_DIR || path.join(__dirname, '../logs/mm-audit-20261212-pt152');
const T = process.argv[2] || 'high_activity_pullback_low';
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map(JSON.parse);
const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const s = (x, d = 2) => (n(x) === null ? '  -' : (x >= 0 ? '+' : '') + x.toFixed(d));
for (const w of ['w1', 'w2', 'w3']) {
    const rows = load(w).filter((r) => r.type === T);
    console.log(`\n══════ ${w}：${T} 共 ${rows.length} 信号 / ${new Set(rows.map((r) => r.a)).size} 票 ══════`);
    for (const r of rows) {
        const oc = r.oc || {};
        console.log(`\n${r.exec ? '【成交】' : '【被拦】'} ${r.a}  ${r.sym || ''}`);
        console.log(`  at=${r.at}  leg=${r.leg || '-'}  asis=${r.asis}`);
        console.log(`  fire tick ${JSON.stringify(r.ft)}  fire$=${s(r.pu)}  入场$=${s(oc.entry)}`);
        console.log(`  事后: ret300 ${s(oc.ret300)}  ret600 ${s(oc.ret600)}  max600 ${s(oc.max600)}  min600 ${s(oc.min600)}  stale=${oc.stale}`);
        if (r.exec) console.log(`  盈亏 pnl=${s(r.pnl, 4)} B  cost=${s(r.cost, 3)} B  roi=${s(r.roi, 1)}%`);
        console.log(`  主拒因 xr=${r.xr || '-'}  fp.pass=${r.fp}  gp=${r.gp}  prim=${r.prim || '-'}`);
        console.log(`  hit=${JSON.stringify(r.hit)}  actHit=${JSON.stringify(r.actHit)}  blocked=${JSON.stringify(r.blocked)}  rawHits=${JSON.stringify(r.rawHits)}`);
        console.log(`  afr=${JSON.stringify(r.afr)}  afa=${r.afa}`);
        if (r.exec) console.log(`  tf=${JSON.stringify(r.tf)}`);
    }
}
