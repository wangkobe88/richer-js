#!/usr/bin/env node
// 对拍逐票归因（只读；182 跑）：一个实验里指定票的 BUY 信号上，指定门臂的三元组（hit / activated / blocked）与读数——
//   对拍「少买的票」是不是真的被这条臂拦的（红线 16：零效应 / 少买必须逐票归因，不能只看成交数）。
// 用法：RJ_ROOT=<工作树> node scripts/tmp-ab-reject-attrib.cjs <实验id> <臂码,臂码,…> <票,票,…> [--json]
//   每票输出一行：票｜BUY 信号条数｜成交条数｜各臂：三元组 + 读数｜被拦信号的主拒因
'use strict';
const path = require('path');
const fs = require('fs');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));

const [EXP, ARMS_RAW, TOKENS_RAW, JSON_FLAG] = process.argv.slice(2);
if (!EXP || !ARMS_RAW || !TOKENS_RAW) { console.error('用法：tmp-ab-reject-attrib.cjs <实验id> <臂码,臂码,…> <票,票,…> [--json]'); process.exit(2); }
const ARMS = ARMS_RAW.split(',').map((s) => s.trim()).filter(Boolean);
let TOKENS = TOKENS_RAW.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
if (fs.existsSync(TOKENS_RAW)) TOKENS = fs.readFileSync(TOKENS_RAW, 'utf8').split('\n').map((s) => s.trim().toLowerCase()).filter((s) => s && !s.startsWith('#'));
const norm = (a) => a.toLowerCase();

(async () => {
    const db = dbManager.getClient();
    const out = [];
    for (const t of TOKENS) {
        // 按 id keyset 分页（PostgREST 单页 1000 行；一张票的 BUY 信号通常只有几条，但不赌）
        const rows = [];
        let last = null;
        for (;;) {
            let q = db.from('strategy_signals').select('id,created_at,executed,metadata,token_symbol').eq('experiment_id', EXP).eq('token_address', t).eq('signal_type', 'BUY').order('id', { ascending: true }).limit(500);
            if (last) q = q.gt('id', last);
            const r = await q;
            if (r.error) throw new Error(r.error.message);
            rows.push(...r.data);
            if (r.data.length < 500) break;
            last = r.data[r.data.length - 1].id;
        }
        const rec = { token: t, sym: rows.length ? rows[0].token_symbol : null, signals: rows.length, executed: rows.filter((x) => x.executed).length, arms: {}, blockedReasons: [] };
        const firstHit = {};
        for (const x of rows) {
            const g = (x.metadata && x.metadata.factorCheck && Array.isArray(x.metadata.factorCheck.gates)) ? x.metadata.factorCheck.gates : [];
            if (!x.executed) {
                const fr = x.metadata && x.metadata.factorCheck && x.metadata.factorCheck.reason;
                const prim = x.metadata && x.metadata.gateLayer && x.metadata.gateLayer.primary;
                rec.blockedReasons.push(`${x.created_at} fp=${fr || '-'} primary=${prim ? prim.code : '-'} exec=${(x.metadata && x.metadata.execution_reason) || '-'}`);
            }
            for (const arm of ARMS) {
                const row = g.find((y) => y.id === arm);
                if (!row) { if (firstHit[arm] === undefined) firstHit[arm] = '（无门行）'; continue; }
                if (firstHit[arm] === undefined) firstHit[arm] = `${row.hit ? '命中' : '未命中'}/${row.activated ? '激活' : '未激活'}/${row.blocked ? '拦' : '不拦'}｜${row.value}`;
                if (row.blocked && !rec.blockedBy) rec.blockedBy = arm;
            }
        }
        rec.arms = firstHit;
        out.push(rec);
        if (JSON_FLAG !== '--json') console.log(`${rec.sym || '-'}｜${t}｜BUY ${rec.signals} 条 成交 ${rec.executed}｜${ARMS.map((a) => `${a}=${rec.arms[a] || '-'}`).join('；')}｜${rec.blockedBy ? `首个有效拦=${rec.blockedBy}` : ''}${rec.blockedReasons.length ? `｜被拦：${rec.blockedReasons.join(' / ')}` : ''}`);
    }
    if (JSON_FLAG === '--json') console.log(JSON.stringify(out));
    const blockedByArm = out.filter((x) => ARMS.some((a) => (x.arms[a] || '').includes('/激活/拦')));
    console.log(`ATTRIB_OK exp=${EXP}｜票 ${out.length}｜其中被指定臂有效拦下的 ${blockedByArm.length}｜仍有成交的 ${out.filter((x) => x.executed > 0).length}`);
    process.exit(0);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
