require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { data, error } = await c.from('experiments').select('id,experiment_name,status,trading_mode,config').eq('id','068306e0-4950-46fd-85b0-531a7798357b').maybeSingle();
  if(error) throw error;
  if(!data){ console.log('MISSING'); process.exit(1); }
  const cfg = data.config||{};
  console.log('name:', data.experiment_name, '| status:', data.status, '| mode:', data.trading_mode);
  console.log('backtest:', JSON.stringify(cfg.backtest));
  console.log('strategyId:', cfg.strategyId);
  console.log('strategyResolved present?', !!cfg.strategyResolved);
  console.log('config.pointTypes present?', !!cfg.pointTypes);
  console.log('config keys:', Object.keys(cfg).join(','));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
