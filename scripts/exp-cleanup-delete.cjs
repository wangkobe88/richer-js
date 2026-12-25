#!/usr/bin/env node
// 实验清理·第三步（182 跑，**写库**）：级联删除一条语句超过约 8 秒会被 statement_timeout 取消并整条回滚 →
//   先按主键小批清子表（strategy_signals / trades / experiment_tokens），再删实验行（此时级联只剩 0 行子表，毫秒级）。
//   可重跑：已删的实验自动跳过。按子表行数由小到大逐行删。
//   删除前断言（任一不过即中止不写库）：候选集 ⊆ 第一步清单 / 归档行数与 md5 在位 / 全部 backtest 且不在运行 /
//   wss_price_ticks 归属 0 行 / 没有命令行里带候选实验 id 的引擎进程 / 清单里没有保留行。
// 用法：RJ_ROOT=<工作树> node scripts/exp-cleanup-delete.cjs <第一步清单 json> <归档目录>
//   ⚠子表 id 是 uuid：`.in()` 1000 个 ≈ 40KB → Bad Request（URL 超长）；400 个（≈16KB）实测可用。
//   ⚠ select 不带 ORDER BY、不带游标：`order('id').limit(N)` ∧ eq(experiment_id) 规划器会沿主键索引从头扫再过滤 → 超时。
'use strict';
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'exp-cleanup-delete',
    wt: require('path').join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['exp-cleanup-delete', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}
const path = require('path');
const fs = require('fs');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const { execFileSync } = require('child_process');
const CHILDREN = [['strategy_signals', 400], ['trades', 400], ['experiment_tokens', 300]];
const die = (m) => { console.error('ABORT ' + m); process.exit(9); };
(async () => {
    const listFile = process.argv[2], archDir = process.argv[3];
    if (!listFile || !archDir) die('用法：node scripts/exp-cleanup-delete.cjs <第一步清单 json> <归档目录>');
    const listed = JSON.parse(fs.readFileSync(listFile, 'utf8'));
    const wantIds = listed.candidates.map((x) => x.id).sort();
    if (!wantIds.length) die('清单为空');
    for (const k of listed.keep || []) if (wantIds.includes(k)) die('删除集里出现保留行 ' + k);
    const archFile = path.join(archDir, 'experiments-archive.json');
    if (!fs.existsSync(archFile)) die('归档不在位：' + archFile);
    const arch = JSON.parse(fs.readFileSync(archFile, 'utf8'));
    if (arch.experiments.length !== wantIds.length || JSON.stringify(arch.experiments.map((x) => x.id).sort()) !== JSON.stringify(wantIds)) die('归档行集 ≠ 清单');
    const md5 = execFileSync('md5sum', [archFile]).toString().split(' ')[0];
    // 引擎进程：只拦「命令行里带候选实验 id」的；现行虚拟实验等别的进程不在删除集里、照常跑
    let procs = '';
    try { procs = execFileSync('bash', ['-c', "ps -eo pid,args | grep -E 'node .*(run-engine|main\\.js)' | grep -v grep || true"]).toString(); } catch (e) { procs = ''; }
    const hits = procs.split('\n').filter((l) => l && wantIds.some((id) => l.includes(id)));
    if (hits.length) die('有引擎进程在跑候选实验：' + hits.join(' | ').slice(0, 300));
    const db = dbManager.getClient();
    const left = [];
    for (let i = 0; i < wantIds.length; i += 50) {
        const c = await db.from('experiments').select('id,experiment_name,status,trading_mode').in('id', wantIds.slice(i, i + 50));
        if (c.error) throw new Error(c.error.message);
        left.push(...c.data);
    }
    const bad = left.filter((x) => x.trading_mode !== 'backtest' || ['running', 'initializing'].includes(x.status));
    if (bad.length) die('存在非回测 / 在运行的行：' + bad.map((x) => x.id + ' ' + x.trading_mode + '/' + x.status).join('；'));
    let tickRows = 0;
    for (let i = 0; i < wantIds.length; i += 50) {
        const c = await db.from('wss_price_ticks').select('id', { count: 'exact', head: true }).in('experiment_id', wantIds.slice(i, i + 50));
        if (c.error) throw new Error(c.error.message);
        tickRows += Number(c.count);
    }
    if (tickRows !== 0) die(`wss_price_ticks 有 ${tickRows} 行归属这些实验——中止`);
    const totalBefore = Number((await db.from('experiments').select('id', { count: 'exact', head: true })).count);
    console.log(`ASSERT_OK 剩余候选 ${left.length} 行｜全部 backtest 且不在运行｜ticks 归属 0 行｜无候选实验的引擎进程｜归档在位（${md5}）｜实验表现存 ${totalBefore} 行`);
    const sized = [];
    for (const x of left) {
        const a = Number((await db.from('strategy_signals').select('id', { count: 'exact', head: true }).eq('experiment_id', x.id)).count || 0);
        const b = Number((await db.from('experiment_tokens').select('id', { count: 'exact', head: true }).eq('experiment_id', x.id)).count || 0);
        sized.push({ ...x, n: a + b });
    }
    sized.sort((p, q) => p.n - q.n);
    const done = [], failed = [];
    const t0 = Date.now();
    outer: for (const x of sized) {
        const stat = {};
        for (const [table, N] of CHILDREN) {
            stat[table] = 0;
            for (let guard = 0; guard < 400; guard++) {
                const s = await db.from(table).select('id').eq('experiment_id', x.id).limit(N);
                if (s.error) { failed.push({ id: x.id, step: table + ' select', error: s.error.message }); break outer; }
                if (!s.data.length) break;
                const ids = s.data.map((r) => r.id);
                const d = await db.from(table).delete().eq('experiment_id', x.id).in('id', ids).select('id');
                if (d.error) { failed.push({ id: x.id, step: table + ' delete', error: d.error.message }); break outer; }
                if (d.data.length !== ids.length) { failed.push({ id: x.id, step: table + ' delete count', error: `选中 ${ids.length} 行只删 ${d.data.length} 行` }); break outer; }
                stat[table] += d.data.length;
            }
        }
        const s = Date.now();
        const d = await db.from('experiments').delete().eq('id', x.id).select('id');
        if (d.error || !d.data || d.data.length !== 1) { failed.push({ id: x.id, step: 'experiments delete', error: d.error ? d.error.message : '未返回已删行' }); break; }
        done.push(x.id);
        console.log(`  ✓ ${x.id}｜${String(x.experiment_name).slice(0, 44)}｜子表 信号 ${stat.strategy_signals} / 成交 ${stat.trades} / token ${stat.experiment_tokens}｜实验行删除 ${Date.now() - s}ms｜累计 ${done.length}/${sized.length}（${((Date.now() - t0) / 1000).toFixed(1)}s）`);
    }
    let remain = 0, sig = 0, trd = 0, tok = 0;
    for (let i = 0; i < wantIds.length; i += 50) {
        const a = await db.from('experiments').select('id', { count: 'exact', head: true }).in('id', wantIds.slice(i, i + 50));
        const b = await db.from('strategy_signals').select('id', { count: 'exact', head: true }).in('experiment_id', wantIds.slice(i, i + 50));
        const c = await db.from('trades').select('id', { count: 'exact', head: true }).in('experiment_id', wantIds.slice(i, i + 50));
        const e = await db.from('experiment_tokens').select('id', { count: 'exact', head: true }).in('experiment_id', wantIds.slice(i, i + 50));
        if (a.error || b.error || c.error || e.error) throw new Error((a.error || b.error || c.error || e.error).message);
        remain += Number(a.count); sig += Number(b.count); trd += Number(c.count); tok += Number(e.count);
    }
    const totalAfter = Number((await db.from('experiments').select('id', { count: 'exact', head: true })).count);
    console.log(`READBACK 本次删除 ${done.length} 行｜失败 ${failed.length}${failed.length ? '：' + JSON.stringify(failed[0]).slice(0, 200) : ''}｜删除集（${wantIds.length}）剩余实验行 ${remain}｜实验表 ${totalBefore} → ${totalAfter}｜删除集名下剩余 strategy_signals ${sig} / trades ${trd} / experiment_tokens ${tok}`);
    if (remain) console.log('未删（可重跑本脚本）：' + wantIds.filter((i) => !done.includes(i)).join(' '));
    fs.writeFileSync(path.join(archDir, `delete-log-${Date.now()}.json`), JSON.stringify({ at: new Date().toISOString(), done, failed, remain, totalBefore, totalAfter, sig, trd, tok }, null, 1));
    process.exit(remain === 0 && totalAfter === totalBefore - done.length && failed.length === 0 ? 0 : 4);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
