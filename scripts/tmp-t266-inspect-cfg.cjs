#!/usr/bin/env node
// 只读（182 跑）：看实验配置的关键段（T266 A/B 相关实验）与主包当前版本
// 用法：node scripts/tmp-t266-inspect-cfg.cjs [实验 id …]（缺省 = w1003 源实验 + 集合窗两臂）
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const ids = process.argv.slice(2).length ? process.argv.slice(2)
  : ['592b9f42-a4d9-47cb-8005-d9339be164c2', '97862db1-e908-48ca-8c53-f70671e036ec', '1e99deb0-8775-44a6-b81e-6898af6678f9'];
(async () => {
  const db = dbManager.getClient();
  for (const id of ids) {
    const { data: e, error } = await db.from('experiments').select('id,experiment_name,status,config,created_at').eq('id', id).single();
    if (error || !e) { console.log(`■ ${id.slice(0, 8)} 查询失败: ${error && error.message}`); continue; }
    const c = typeof e.config === 'string' ? JSON.parse(e.config) : (e.config || {});
    const sr = c.strategyResolved || null;
    console.log(`\n■ ${e.id.slice(0, 8)} ${e.experiment_name} [${e.status}] 建于 ${e.created_at}`);
    console.log('  mode:', c.tradingMode, '| strategyId:', c.strategyId, '| platform:', c.platform);
    console.log('  backtest:', JSON.stringify(c.backtest));
    console.log('  pointTypes:', JSON.stringify(c.pointTypes), '| sellPointTypes:', JSON.stringify(c.sellPointTypes));
    console.log('  tpaGate:', JSON.stringify(c.tpaGate), '| tokenPositionAnalyzer:', JSON.stringify(c.tokenPositionAnalyzer));
    console.log('  fourmemeWs.tpaGate:', JSON.stringify((c.fourmemeWs || {}).tpaGate), '| fourmemeWs keys:', Object.keys(c.fourmemeWs || {}).join(','));
    if (sr) {
      const legs = (x) => (Array.isArray(x) ? x.length : (x && typeof x === 'object' ? Object.keys(x).length : null));
      console.log('  strategyResolved:', JSON.stringify({ keys: Object.keys(sr), v: sr.version ?? sr.packVersion, name: sr.name, buy: legs(sr.buyLegs), sell: legs(sr.sellLegs), modules: sr.modules, pointTypes: sr.pointTypes }));
    } else console.log('  strategyResolved: 无');
  }
  const { data: lib } = await db.from('strategy_library').select('id,name,version,updated_at').eq('name', 'trading-standard-v1');
  console.log('\n■ 主包:', JSON.stringify(lib));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
