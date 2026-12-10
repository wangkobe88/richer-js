#!/usr/bin/env node
// 两臂同配置对拍的建行核对（182 跑，只读；用于「两臂只差代码提交」的对拍——如新增显式激活臂）：
//   node scripts/tmp-ab-rows-verify.cjs <新行id> <基底id>        新行 = 基底的普通克隆：backtest / stopped / 名下零信号零成交 / 回测段·策略包·
//                                                               点位类型·卖侧类型等配置与基底逐键相同（只许名字 / 描述 / strategyResolved〔引擎启动时才写〕不同）
//   node scripts/tmp-ab-rows-verify.cjs --find <实验名>           按名字查行：ROW=<id>|<status>|<trading_mode> 或 ROW=NONE（对拍脚本据此复用已建的行）
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
const die = (m) => { console.error('VERIFY_FAIL ' + m); process.exit(9); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
(async () => {
    const args = process.argv.slice(2);
    const db = dbManager.getClient();
    if (args[0] === '--find') {
        if (!args[1]) die('用法：--find <实验名>');
        const q = await db.from('experiments').select('id,experiment_name,status,trading_mode').eq('experiment_name', args[1]).limit(5);
        if (q.error) die('读实验失败：' + q.error.message);
        if (!q.data.length) { console.log('ROW=NONE'); return; }
        if (q.data.length > 1) die('重名 ' + q.data.length + ' 行');
        const x = q.data[0];
        console.log(`ROW=${x.id}|${x.status}|${x.trading_mode}`);
        return;
    }
    const [NEW, SRC] = args;
    if (!NEW || !SRC) die('用法：tmp-ab-rows-verify.cjs <新行id> <基底id> [--allow-diff key,key,…]');
    // strategyResolved = 引擎启动时写进配置的「策略解析审计」段（基底跑过所以有、新克隆行启动前没有）
    const ALLOW = new Set(['name', 'description', 'strategyResolved', ...(args[2] === '--allow-diff' && args[3] ? args[3].split(',') : [])]);
    const q = await db.from('experiments').select('id,experiment_name,status,trading_mode,config').in('id', [NEW, SRC]);
    if (q.error) die('读实验失败：' + q.error.message);
    const by = Object.fromEntries(q.data.map((r) => [r.id, r]));
    if (!by[NEW] || !by[SRC]) die('不在库：' + [NEW, SRC].filter((id) => !by[id]).join(','));
    const n = by[NEW], s = by[SRC];
    if (n.trading_mode !== 'backtest' || n.status !== 'stopped') die(`${NEW} 不是 backtest/stopped：${n.trading_mode}/${n.status}`);
    for (const tbl of ['strategy_signals', 'trades']) {
        const c = await db.from(tbl).select('id', { count: 'exact', head: true }).eq('experiment_id', NEW);
        if (c.error) die('计数失败 ' + tbl);
        if (Number(c.count) !== 0) die(`${NEW} 的 ${tbl} 已有 ${c.count} 行`);
    }
    const a = n.config || {}, b = s.config || {};
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    const diff = keys.filter((k) => !same(a[k], b[k]));
    const bad = diff.filter((k) => !ALLOW.has(k));
    if (bad.length) die(`${NEW} 与基底 ${SRC} 的配置在这些键上不同：${bad.map((k) => k + '=' + String(JSON.stringify(a[k])).slice(0, 80) + ' vs ' + String(JSON.stringify(b[k])).slice(0, 80)).join('；')}`);
    if (a.backtest && a.backtest.caseCollectionId) {
        const cc = await db.from('case_collections').select('id,name').eq('id', a.backtest.caseCollectionId).maybeSingle();
        if (cc.error || !cc.data) die('集合不在库：' + a.backtest.caseCollectionId);
    }
    console.log(`VERIFY_OK ${NEW} ≈ 基底 ${SRC}（backtest / stopped / 零数据；配置只差 ${diff.join(',') || '（无）'}；通道=${a.backtest && a.backtest.caseCollectionId ? '集合 ' + a.backtest.caseCollectionId : (a.backtest && a.backtest.startTime ? '时间窗 ' + a.backtest.startTime + ' ~ ' + a.backtest.endTime : '?')}；包=${a.strategyId}）`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
