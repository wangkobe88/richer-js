#!/usr/bin/env node
// 把一条「 freshly cloned 的时间窗回测实验行」的窗口改成指定起止时刻，并改名字 / 描述（182 跑，写库）。
//   配套流程 = 先用正式克隆工具从窗口基底克隆（--point-types default 吃注册表缺省），再用本脚本改窗口：
//     node scripts/clone-experiment.cjs --src <窗口基底> --name <名> --desc <描述> --point-types default
//     node scripts/tmp-mm-set-window.cjs <新实验id> <startISO> <endISO> <名> <描述>
//   写库前断言：backtest 模式 / 状态 stopped / 名下零信号零成交（只能改从未跑过的克隆行）/ 走时间窗通道（无源实验、无集合 id）。
//   写库后回读并逐键断言（startTime / endTime / signalGateReal / initialBalance / 名字 / 描述 / 无 sourceExperimentId 与 caseCollectionId）。
'use strict';
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'tmp-mm-set-window',
    wt: require('path').join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['exp-window', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}
const path = require('path');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const die = (m) => { console.error('ABORT ' + m); process.exit(9); };
(async () => {
    const [EXP, START, END, NAME, DESC] = process.argv.slice(2);
    if (!EXP || !START || !END || !NAME) die('用法：node scripts/tmp-mm-set-window.cjs <实验id> <startISO> <endISO> <名> [描述]');
    const s = Date.parse(START), e = Date.parse(END);
    if (!(Number.isFinite(s) && Number.isFinite(e) && e > s)) die('起止时刻非法');
    const db = dbManager.getClient();
    const q = await db.from('experiments').select('id,experiment_name,status,trading_mode,config').eq('id', EXP).limit(1);
    if (q.error || !q.data.length) die('读实验失败：' + (q.error ? q.error.message : '不在库'));
    const row = q.data[0];
    if (row.trading_mode !== 'backtest') die('不是回测实验：' + row.trading_mode);
    if (row.status !== 'stopped') die('状态不是 stopped：' + row.status);
    const cfg = row.config || {};
    const bt = cfg.backtest || {};
    if (bt.sourceExperimentId || bt.caseCollectionId) die('不是时间窗通道（带源实验 / 集合 id）');
    const sig = await db.from('strategy_signals').select('id', { count: 'exact', head: true }).eq('experiment_id', EXP);
    const trd = await db.from('trades').select('id', { count: 'exact', head: true }).eq('experiment_id', EXP);
    if (sig.error || trd.error) die('计数失败');
    if (Number(sig.count) !== 0 || Number(trd.count) !== 0) die(`名下已有数据（信号 ${sig.count} / 成交 ${trd.count}）——只能改从未跑过的克隆行`);
    const newCfg = { ...cfg, name: NAME, description: DESC || cfg.description || '', backtest: { ...bt, startTime: START, endTime: END } };
    const w = await db.from('experiments').update({ experiment_name: NAME, experiment_description: DESC || row.experiment_description || '', config: newCfg }).eq('id', EXP).select('id,experiment_name,experiment_description,config');
    if (w.error || !w.data || w.data.length !== 1) die('写库失败：' + (w.error ? w.error.message : '未返回行'));
    const got = w.data[0];
    const g = got.config.backtest;
    const ok = g.startTime === START && g.endTime === END && g.signalGateReal === true && Number(g.initialBalance) === 100
        && !g.sourceExperimentId && !g.caseCollectionId && got.experiment_name === NAME;
    if (!ok) die('回读不符：' + JSON.stringify(g) + '｜' + got.experiment_name);
    console.log(`SET_WINDOW_OK ${EXP}｜${got.experiment_name}｜${g.startTime} ~ ${g.endTime}｜${((e - s) / 3600000).toFixed(2)} 小时｜signalGateReal=${g.signalGateReal}｜initialBalance=${g.initialBalance}｜点位类型覆盖段=${got.config.pointTypes ? JSON.stringify(got.config.pointTypes) : '无（吃注册表缺省）'}｜包=${got.config.strategyId}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
