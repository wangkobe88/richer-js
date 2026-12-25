#!/usr/bin/env node
// 把一条「刚克隆出来、从未跑过」的回测实验行的 ws 段（fourmemeWs，以及配置里若有 flapWs）某个键改成指定值（182 跑，写库）。
//   用法：RJ_ROOT=<工作树> node scripts/tmp-set-ws-key.cjs <实验id> <键> <JSON 值> <新名字> <描述>
//   写库前断言：backtest 模式 / 状态 stopped / 名下零信号零成交（只能改从未跑过的克隆行）/ fourmemeWs 段在 / 基底原来没有这个键（防叠写）。
//   ⚠首版要求两个段都在而中止（2026-12-10 实证：实验配置只有 fourmemeWs，flap / gang 的 ws 键经 _mergedWsConfig 读的就是这一段）。
//   写库后回读并逐键断言。
'use strict';
const path = require('path');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const die = (m) => { console.error('ABORT ' + m); process.exit(9); };
(async () => {
    const [EXP, KEY, VALUE_RAW, NAME, DESC] = process.argv.slice(2);
    if (!EXP || !KEY || VALUE_RAW === undefined || !NAME) die('用法：node scripts/tmp-set-ws-key.cjs <实验id> <键> <JSON 值> <新名字> [描述]');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(KEY)) die('键名非法：' + KEY);
    let VALUE; try { VALUE = JSON.parse(VALUE_RAW); } catch (e) { die('值不是合法 JSON：' + e.message); }
    const db = dbManager.getClient();
    const q = await db.from('experiments').select('id,experiment_name,status,trading_mode,config').eq('id', EXP).limit(1);
    if (q.error || !q.data.length) die('读实验失败：' + (q.error ? q.error.message : '不在库'));
    const row = q.data[0];
    if (row.trading_mode !== 'backtest') die('不是回测实验：' + row.trading_mode);
    if (row.status !== 'stopped') die('状态不是 stopped：' + row.status);
    const cfg = row.config || {};
    const secs = ['fourmemeWs', 'flapWs'].filter((sec) => cfg[sec] && typeof cfg[sec] === 'object');
    if (!secs.includes('fourmemeWs')) die('配置里没有 fourmemeWs 段');
    for (const sec of secs) {
        if (Object.prototype.hasOwnProperty.call(cfg[sec], KEY)) die(`${sec}.${KEY} 在基底里已经有值（${JSON.stringify(cfg[sec][KEY])}）——本脚本只用于新写一个键，不叠写`);
    }
    const sig = await db.from('strategy_signals').select('id', { count: 'exact', head: true }).eq('experiment_id', EXP);
    const trd = await db.from('trades').select('id', { count: 'exact', head: true }).eq('experiment_id', EXP);
    if (sig.error || trd.error) die('计数失败');
    if (Number(sig.count) !== 0 || Number(trd.count) !== 0) die(`名下已有数据（信号 ${sig.count} / 成交 ${trd.count}）——只能改从未跑过的克隆行`);
    const newCfg = { ...cfg, name: NAME, description: DESC || cfg.description || '' };
    for (const sec of secs) newCfg[sec] = { ...cfg[sec], [KEY]: VALUE };
    const w = await db.from('experiments').update({ experiment_name: NAME, experiment_description: DESC || row.experiment_description || '', config: newCfg }).eq('id', EXP).select('id,experiment_name,config');
    if (w.error || !w.data || w.data.length !== 1) die('写库失败：' + (w.error ? w.error.message : '未返回行'));
    const got = w.data[0];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    for (const sec of secs) if (!same(got.config[sec][KEY], VALUE)) die('回读不符：' + sec + '.' + KEY + '=' + JSON.stringify(got.config[sec][KEY]));
    // 除了 ws 段里的这一个键与名字 / 描述，其余配置与写前逐键相同
    const strip = (c) => { const x = JSON.parse(JSON.stringify(c)); for (const sec of secs) delete x[sec][KEY]; delete x.name; delete x.description; return x; };
    if (!same(strip(got.config), strip(cfg))) die('回读发现别的键也变了');
    console.log(`SET_WS_KEY_OK ${EXP}｜${got.experiment_name}｜${secs.map((sec) => sec + '.' + KEY + '=' + JSON.stringify(got.config[sec][KEY])).join('｜')}｜其余配置逐键不变`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
