#!/usr/bin/env node
// 按实验名精确查实验行（182 跑，只读）：对拍脚本据此复用上一次建到一半的行，不重复建行。
//   输出 ROW=<id>|<status>|<trading_mode>|key=<Y/N>（实验配置 fourmemeWs 是否带 minBuyTickBnb）或 ROW=NONE；重名 → 退出码 7
//   用法：node scripts/tmp-t313x16-find.cjs <实验名>
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'config/.env') });
const { dbManager } = require(path.join(__dirname, '..', 'src/services/dbManager.js'));
(async () => {
    const [NAME] = process.argv.slice(2);
    if (!NAME) { console.error('用法：node scripts/tmp-t313x16-find.cjs <实验名>'); process.exit(2); }
    const q = await dbManager.getClient().from('experiments').select('id,experiment_name,status,trading_mode,config').eq('experiment_name', NAME).limit(5);
    if (q.error) { console.error('FATAL ' + q.error.message); process.exit(1); }
    if (!q.data.length) { console.log('ROW=NONE'); return; }
    if (q.data.length > 1) { console.error('FATAL 重名 ' + q.data.length + ' 行'); process.exit(7); }
    const x = q.data[0];
    const has = !!(x.config && x.config.fourmemeWs && Object.prototype.hasOwnProperty.call(x.config.fourmemeWs, 'minBuyTickBnb'));
    console.log(`ROW=${x.id}|${x.status}|${x.trading_mode}|key=${has ? 'Y' : 'N'}`);
})().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
