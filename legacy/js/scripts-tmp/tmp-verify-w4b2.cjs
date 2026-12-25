require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { data } = await c.from('experiments').select('experiment_name,status,config').eq('id','0d9ae38a-6df7-47a4-901d-c57ae4255ce0').maybeSingle();
  const cfg=data.config||{};
  console.log('name:', data.experiment_name, '| status:', data.status);
  console.log('backtest:', JSON.stringify(cfg.backtest));
  console.log('strategyId:', cfg.strategyId);
  console.log('strategyResolved present?', !!cfg.strategyResolved);
  console.log('config.pointTypes present?', !!cfg.pointTypes);
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
