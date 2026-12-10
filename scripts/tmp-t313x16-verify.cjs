#!/usr/bin/env node
// T313 续十六 对拍建行核对（182 跑，只读）：对照臂 / 实验臂 / 基底三行逐键比——
//   ① 点位类型有效激活表 = 注册表缺省（两臂）② 卖出点位类型 policy 覆盖 = {"*":{"famousHold":"skip"}}（两臂同带，买侧测试纪律）
//   ③ 实验臂 fourmemeWs（及配置里若有 flapWs）的 minBuyTickBnb = 0.09，对照臂没有这个键 ④ 除「名字 / 描述 / ws 段的 minBuyTickBnb」外，两臂配置逐键相同
//   ⑤ 两臂的回测通道段（窗口起止或集合 id）/ 策略包 / 回测参数与基底逐键相同 ⑥ 三行都是 backtest、stopped、名下零信号零成交
//   用法：node scripts/tmp-t313x16-verify.cjs <对照id> <实验id> <基底id>
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
const R = require(path.join(__dirname, '..', 'src/market-analysis/point-type-router.js'));
const die = (m) => { console.error('VERIFY_FAIL ' + m); process.exit(9); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
(async () => {
    const [CTRL, B09, SRC] = process.argv.slice(2);
    if (!CTRL || !B09 || !SRC) die('用法：node scripts/tmp-t313x16-verify.cjs <对照id> <实验id> <基底id>');
    const db = dbManager.getClient();
    const ids = [CTRL, B09, SRC];
    const q = await db.from('experiments').select('id,experiment_name,status,trading_mode,config').in('id', ids);
    if (q.error) die('读实验失败：' + q.error.message);
    const by = Object.fromEntries(q.data.map((r) => [r.id, r]));
    for (const id of ids) if (!by[id]) die('不在库：' + id);
    const regActive = R.POINT_TYPES.filter((t) => t.active !== false).map((t) => t.id).sort();
    for (const id of [CTRL, B09]) {
        const x = by[id], cfg = x.config || {};
        if (x.trading_mode !== 'backtest' || x.status !== 'stopped') die(`${id} 不是 backtest/stopped：${x.trading_mode}/${x.status}`);
        for (const tbl of ['strategy_signals', 'trades']) {
            const c = await db.from(tbl).select('id', { count: 'exact', head: true }).eq('experiment_id', id);
            if (c.error) die('计数失败 ' + tbl);
            if (Number(c.count) !== 0) die(`${id} 的 ${tbl} 已有 ${c.count} 行`);
        }
        const eff = R.effectivePointTypeActive(R.resolvePointTypeOverride(cfg.pointTypes));
        const got = Object.keys(eff).filter((k) => eff[k] === true).sort();
        if (!same(got, regActive)) die(`${id} 点位类型有效激活表 ≠ 注册表缺省：${got.join(',')}`);
        const pol = cfg.sellPointTypes && cfg.sellPointTypes.policy;
        if (!same(pol, { '*': { famousHold: 'skip' } })) die(`${id} 卖出点位类型 policy 覆盖不是 {"*":{"famousHold":"skip"}}：${JSON.stringify(pol)}`);
    }
    const c = by[CTRL].config, b = by[B09].config, s = by[SRC].config;
    const hasKey = (cfg, sec) => !!(cfg[sec] && Object.prototype.hasOwnProperty.call(cfg[sec], 'minBuyTickBnb'));
    for (const sec of ['fourmemeWs', 'flapWs']) if (hasKey(c, sec)) die(`对照臂不该带 ${sec}.minBuyTickBnb`);
    if (!(b.fourmemeWs && b.fourmemeWs.minBuyTickBnb === 0.09)) die('实验臂 fourmemeWs.minBuyTickBnb 不是 0.09');
    if (b.flapWs && b.flapWs.minBuyTickBnb !== 0.09) die('实验臂有 flapWs 段但其 minBuyTickBnb 不是 0.09');
    const strip = (cfg) => { const x = JSON.parse(JSON.stringify(cfg)); delete x.name; delete x.description; if (x.fourmemeWs) delete x.fourmemeWs.minBuyTickBnb; if (x.flapWs) delete x.flapWs.minBuyTickBnb; return x; };
    if (!same(strip(c), strip(b))) die('两臂除名字 / 描述 / minBuyTickBnb 外配置不同');
    for (const key of ['backtest', 'strategyId', 'pointTypes']) if (!same(strip(b)[key], s[key])) die(`实验臂的 config.${key} 与基底不同`);
    // sellPointTypes：两臂比基底多出 policy 覆盖（--sell-policy，设计内），其余（激活表）须相同
    const sptRest = (cfg) => { const x = JSON.parse(JSON.stringify((cfg && cfg.sellPointTypes) || {})); delete x.policy; return x; };
    if (!same(sptRest(b.sellPointTypes), sptRest(s.sellPointTypes))) die('实验臂的 config.sellPointTypes（去掉 policy）与基底不同');
    console.log(`VERIFY_OK ctrl=${CTRL} b09=${B09} src=${SRC}｜PT=${R.POINT_TYPE_VERSION}｜激活类型 ${regActive.length} 个=注册表缺省｜两臂只差 minBuyTickBnb（fourmemeWs${b.flapWs ? ' / flapWs' : ''} = 0.09）｜回测段=${same(b.backtest, s.backtest) ? '同基底' : '异'}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
