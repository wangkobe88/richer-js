// 只读（182 跑）：策略库条目清单 + 指定实验解析到的包版本
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
(async () => {
  const db = dbManager.getClient();
  const { data: lib, error } = await db.from('strategy_library').select('id,name,version,updated_at').order('updated_at', { ascending: false }).limit(60);
  if (error) throw new Error(error.message);
  console.log('策略库（按更新时间，前 25）:');
  for (const r of (lib || []).slice(0, 25)) console.log(`  ${String(r.version).padStart(4)}  ${r.updated_at}  ${r.name}  ${r.id.slice(0, 8)}`);
  const ids = process.argv.slice(2);
  for (const id of ids) {
    const { data: e } = await db.from('experiments').select('id,experiment_name,status,config').eq('id', id).single();
    const c = typeof e.config === 'string' ? JSON.parse(e.config) : (e.config || {});
    const sr = c.strategyResolved || {};
    console.log(`${id.slice(0, 8)} ${e.experiment_name} [${e.status}] → 主包 v${sr.version}（${(sr.resolvedAt || '').slice(0, 19)}）| tpaGate ${JSON.stringify(c.tpaGate || null)}`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
