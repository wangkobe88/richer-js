#!/usr/bin/env node
// 实验清理·第四步（182 跑，**只读**）：独立回读——删完后的终态核对，不依赖删除脚本自报。
//   ① 实验表总数、删除集剩余行、名字匹配的残留行、保留行在位；
//   ② 挂 experiments 外键的每张子表在删除集名下的剩余行（表不存在 / 无 experiment_id 列 = 显式报错，不当成 0）；
//   ③ 悬空引用：剩余实验的 config 里是否还写着被删的 id（回测源实验 / 克隆来源 / 复用钱包）。
// 用法：RJ_ROOT=<工作树> node scripts/exp-cleanup-readback.cjs <第一步清单 json> [--out <json>]
'use strict';
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'exp-cleanup-readback',
    wt: require('path').join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['exp-cleanup-readback', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}
const path = require('path');
const fs = require('fs');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const CHILDREN = ['strategy_signals', 'trades', 'experiment_tokens', 'token_holders', 'early_participant_trades', 'experiment_events', 'portfolio_snapshots', 'experiment_time_series_data', 'token_position_analyses', 'narrative_analysis_rounds', 'wss_price_ticks'];
(async () => {
    const listFile = process.argv[2];
    if (!listFile) { console.error('缺清单路径'); process.exit(2); }
    const listed = JSON.parse(fs.readFileSync(listFile, 'utf8'));
    const wantIds = listed.candidates.map((x) => x.id).sort();
    const keep = listed.keep || [];
    for (const k of keep) if (wantIds.includes(k)) { console.error('删除集里出现保留行 ' + k); process.exit(2); }
    const db = dbManager.getClient();
    const chunks = []; for (let i = 0; i < wantIds.length; i += 10) chunks.push(wantIds.slice(i, i + 10)); // experiment_tokens 表膨胀后 in50 计数超 statement_timeout（实测 in10 正常）
    const out = { at: new Date().toISOString(), match: listed.match };
    const total = await db.from('experiments').select('id,experiment_name,status,trading_mode,config', { count: 'exact' });
    if (total.error) throw new Error('experiments: ' + total.error.message);
    const rows = total.data;
    const RE = new RegExp(listed.match || '$^', 'i');
    out.experiments = {
        total: Number(total.count), returned: rows.length,
        deletedSetRemaining: rows.filter((r) => wantIds.includes(r.id)).length,
        namedRemaining: rows.filter((r) => RE.test(String(r.experiment_name || ''))).map((r) => r.id + ' ' + r.experiment_name),
        keep: keep.map((id) => { const r = rows.find((x) => x.id === id); return r ? `${id}｜${r.trading_mode}｜${r.status}｜${r.experiment_name}` : `${id}｜★不在库`; }),
    };
    out.children = {};
    for (const table of CHILDREN) {
        let n = 0, err = null;
        for (const c of chunks) {
            const q = await db.from(table).select('id', { count: 'exact', head: true }).in('experiment_id', c);
            if (q.error) { err = q.error.code ? `${q.error.code} ${q.error.message}` : q.error.message; break; }
            n += Number(q.count);
        }
        out.children[table] = err ? { error: err } : { rows: n };
    }
    out.byMode = rows.reduce((m, r) => { const k = `${r.trading_mode}/${r.status}`; m[k] = (m[k] || 0) + 1; return m; }, {});
    out.danglingRefs = rows.map((r) => { const s = JSON.stringify(r.config || {}); const hitIds = wantIds.filter((i) => s.includes(i)); return hitIds.length ? `${r.id} ${r.experiment_name} → ${hitIds.join(',')}` : null; }).filter(Boolean);
    out.all = rows.sort((a, b) => String(a.experiment_name).localeCompare(String(b.experiment_name), 'zh')).map((r) => `${r.id}｜${r.trading_mode}｜${r.status}｜${r.experiment_name}`);
    const oi = process.argv.indexOf('--out');
    if (oi > 0) fs.writeFileSync(process.argv[oi + 1], JSON.stringify(out, null, 1));
    console.log(JSON.stringify({ experiments: out.experiments, children: out.children, byMode: out.byMode, danglingRefs: out.danglingRefs }, null, 1));
    const bad = out.experiments.deletedSetRemaining !== 0 || Object.values(out.children).some((v) => v.error || v.rows !== 0) || out.danglingRefs.length;
    process.exit(bad ? 3 : 0);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
