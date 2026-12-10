#!/usr/bin/env node
// 从现行虚拟实验的配置建两条「时间窗回测」实验行（现行在跑策略的基线；只建行不启动）。
//   配置 = 现行虚拟实验 config 原样（含它自己的点位类型激活表 = PT141 缺省形状），只做四件事：去 virtual 段 / 去 strategyResolved 审计段 /
//   strategyId 指向钉住的 v110 包条目 / 写 backtest 窗口（signalGateReal=true）。须在 989ba53a 的工作树里跑（ExperimentFactory 用旧代码）。
//   用法：RJ_ROOT=<工作树> node scripts/tmp-mm-create-incumbent.cjs <钉住包 id> <源虚拟实验id>
'use strict';
const path = require('path');
const R = process.env.RJ_ROOT || process.cwd();
require(require.resolve('dotenv', { paths: [R] })).config({ path: path.join(R, 'config/.env') });
const { dbManager } = require(path.join(R, 'src/services/dbManager.js'));
const die = (m) => { console.error('ABORT ' + m); process.exit(9); };
(async () => {
    const [PACK_ID, SRC_ID] = process.argv.slice(2);
    if (!PACK_ID || !SRC_ID) die('用法：node scripts/tmp-mm-create-incumbent.cjs <钉住包 id> <源虚拟实验id>');
    const head = require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: R }).toString().trim();
    if (!head.startsWith('989ba53')) die(`须在 989ba53a 的工作树里跑（现 HEAD=${head}）`);
    const { ExperimentFactory } = require(path.join(R, 'src/trading-engine/factories/ExperimentFactory.js'));
    const factory = ExperimentFactory.getInstance();
    const src = await factory.load(SRC_ID);
    if (!src) die('源虚拟实验不存在：' + SRC_ID);
    const { POINT_TYPE_VERSION } = require(path.join(R, 'src/market-analysis/point-type-router.js'));
    if (POINT_TYPE_VERSION !== 'PT141') die('树内注册表不是 PT141：' + POINT_TYPE_VERSION);
    const WINDOWS = [
        ['w1-1205-1207', '2026-12-05T03:19:14Z', '2026-12-07T00:00:00Z'],
        ['w2-1207-1208', '2026-12-07T00:00:00Z', '2026-12-08T16:00:00Z'],
    ];
    const out = [];
    for (const [tag, START, END] of WINDOWS) {
        const cfg = JSON.parse(JSON.stringify(src.config));
        delete cfg.virtual;
        delete cfg.strategyResolved;
        cfg.name = `基线-现行虚拟v110-PT141-${tag}`;
        cfg.description = `现行在跑策略的基线（2026-12-10 用户「当前虚拟实验 da5547de 的策略，也在这两窗做一下回测，作为一个基线」）｜配置原样取自 ${SRC_ID}｜策略包 = 钉住的 v110（主包在升 v111 / v112 之前的定义）｜代码 = 提交 989ba53a（注册表 PT141 / FP72 / SPT3）｜时间窗 ${START} ~ ${END}`;
        cfg.strategyId = PACK_ID;
        cfg.backtest = { startTime: START, endTime: END, initialBalance: 100, signalGateReal: true };
        const exp = await factory.createFromConfig(cfg, 'backtest');
        out.push(exp.id);
        console.log(`CREATED ${tag} id=${exp.id}`);
    }
    const db = dbManager.getClient();
    for (const id of out) {
        const q = await db.from('experiments').select('id,experiment_name,status,trading_mode,config').eq('id', id).limit(1);
        if (q.error || !q.data.length) die('回读失败：' + id);
        const r = q.data[0]; const c = r.config;
        const bt = c.backtest;
        const ok = r.trading_mode === 'backtest' && r.status === 'stopped' && bt.signalGateReal === true && Number(bt.initialBalance) === 100
            && !bt.sourceExperimentId && !bt.caseCollectionId && c.strategyId === PACK_ID && !c.virtual && c.pointTypes && c.pointTypes.active
            && WINDOWS.some(([, s, e]) => bt.startTime === s && bt.endTime === e);
        if (!ok) die('回读不符：' + JSON.stringify({ mode: r.trading_mode, status: r.status, bt, sid: c.strategyId, pt: c.pointTypes }));
        console.log(`READBACK ${id}｜${r.experiment_name}｜${r.trading_mode}/${r.status}｜窗口 ${bt.startTime} ~ ${bt.endTime}｜包 ${c.strategyId}｜点位类型覆盖段在场（${Object.keys(c.pointTypes.active).length} 项）`);
    }
    console.log('INCUMBENT_IDS ' + out.join(' '));
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
