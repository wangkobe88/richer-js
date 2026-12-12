#!/usr/bin/env node
// 回测闸门辅助：输出当前 running / initializing 的 backtest 实验（id + name），供
//   tmp-run-backtests-serial.sh 检查「回测同一时间只跑一个」。
// 只查 backtest 模式——虚拟实验（virtual）独立跑、不拦（2026-12-12 用户裁定
//   「虚拟实验不能被回测影响，回测同一时间只跑一个」）。
// 用法：node scripts/tmp-check-running-backtest.cjs（182 跑；退出码 2=查询失败）
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
(async () => {
    // dbManager.getClient() 会往 stdout 打「✅ 数据库客户端已初始化」日志，污染闸门 $(...) 捕获——初始化期间压掉 stdout
    const origLog = console.log;
    console.log = () => {};
    const db = dbManager.getClient();
    console.log = origLog;
    const { data, error } = await db.from('experiments')
        .select('id, experiment_name')
        .in('status', ['running', 'initializing'])
        .eq('trading_mode', 'backtest');
    if (error) { console.error(error.message); process.exit(2); }
    for (const x of (data || [])) console.log(`${x.id} ${x.experiment_name}`);
    process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(2); });
