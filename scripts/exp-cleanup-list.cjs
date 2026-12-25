#!/usr/bin/env node
// 实验清理·第一步（182 跑，只读）：列出候选实验 + 删除前安全核对。不删任何东西。
//   候选 = 实验名匹配 --match <正则>（忽略大小写）的实验，去掉 --keep <id,id,…> 里的保留行（缺省保留现行虚拟实验与全部非回测行）。
//   安全核对：① 候选全部是 backtest 且不在运行 ② wss_price_ticks 里没有行归属这些 experiment_id（删实验=级联删 ticks）。
//   各候选附成交 / 信号行数与近似净额（留档用）。
// 用法：RJ_ROOT=<工作树> node scripts/exp-cleanup-list.cjs --match '^t313' --keep <id>,<id> --out <json>
//   （删除前标准姿势第一步：只读清单 → 给用户看范围 → 归档 → 再删；见记忆 experiment-cleanup-0929）
'use strict';
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'exp-cleanup-list',
    wt: require('path').join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['exp-cleanup-list', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}
const path = require('path');
const fs = require('fs');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const argv = process.argv.slice(2);
const arg = (k, dflt) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : dflt; };
const MATCH = arg('--match', '');
const KEEP = new Set(String(arg('--keep', '')).split(',').map((s) => s.trim()).filter(Boolean));
if (!MATCH) { console.error('缺 --match <正则>'); process.exit(2); }
const RE = new RegExp(MATCH, 'i');
(async () => {
    const db = dbManager.getClient();
    const rows = [];
    for (let off = 0; ; off += 1000) {
        const r = await db.from('experiments')
            .select('id,experiment_name,experiment_description,status,trading_mode,created_at,config->pointTypes->active,config->>strategyId')
            .order('id').range(off, off + 999);
        if (r.error) throw new Error(r.error.message);
        rows.push(...r.data);
        if (r.data.length < 1000) break;
    }
    const named = (x) => RE.test(String(x.experiment_name || '').trim());
    const matched = rows.filter(named);
    const cand = matched.filter((x) => !KEEP.has(x.id));
    const keptButMatched = matched.filter((x) => KEEP.has(x.id));
    for (const x of cand) {
        const t = await db.from('trades').select('id,trade_status,trade_direction,input_currency,input_amount,output_currency,output_amount').eq('experiment_id', x.id).limit(5000);
        if (t.error) throw new Error('trades：' + t.error.message);
        const ok = t.data.filter((v) => v.trade_status === 'success');
        let pnl = 0;
        for (const v of ok) {
            const buy = v.trade_direction === 'buy';
            const val = buy ? (v.input_currency === 'BNB' ? Number(v.input_amount || 0) : Number(v.output_amount || 0))
                : (v.output_currency === 'BNB' ? Number(v.output_amount || 0) : Number(v.input_amount || 0));
            pnl += buy ? -val : val;
        }
        const s = await db.from('strategy_signals').select('id', { count: 'exact', head: true }).eq('experiment_id', x.id);
        if (s.error) throw new Error('signals：' + s.error.message);
        Object.assign(x, { trades: ok.length, signals: Number(s.count), pnlApprox: +pnl.toFixed(4) });
    }
    let tickRows = 0;
    const ids = cand.map((x) => x.id);
    for (let i = 0; i < ids.length; i += 50) {
        const c = await db.from('wss_price_ticks').select('id', { count: 'exact', head: true }).in('experiment_id', ids.slice(i, i + 50));
        if (c.error) throw new Error('ticks：' + c.error.message);
        tickRows += Number(c.count);
    }
    const notBacktest = cand.filter((x) => x.trading_mode !== 'backtest');
    const running = cand.filter((x) => ['running', 'initializing'].includes(x.status));
    const out = { at: new Date().toISOString(), match: MATCH, keep: [...KEEP], total: rows.length, candidates: cand, keptButMatched, tickRows, notBacktest: notBacktest.length, running: running.length };
    fs.writeFileSync(arg('--out', '/tmp/exp-cleanup-list.json'), JSON.stringify(out, null, 1));
    console.log(`实验行共 ${rows.length}｜名字匹配 ${matched.length} 行｜候选（去掉保留行）${cand.length} 行｜命中但保留 ${keptButMatched.length} 行`);
    for (const x of cand) console.log(`  ${x.id}｜${String(x.trading_mode).padEnd(8)}｜${String(x.status).padEnd(9)}｜${String(x.created_at || '').slice(0, 16)}｜成交 ${String(x.trades).padStart(3)} 信号 ${String(x.signals).padStart(5)}｜≈${x.pnlApprox} B｜${x.experiment_name}`);
    for (const x of keptButMatched) console.log(`  [保留] ${x.id}｜${x.trading_mode}｜${x.status}｜${x.experiment_name}`);
    console.log(`安全核对：非回测模式 ${notBacktest.length} 行｜在运行 ${running.length} 行｜wss_price_ticks 归属这些实验的行数 ${tickRows}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
