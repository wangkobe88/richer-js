require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
const EXP = '2fca7bdb-1660-4449-847e-aeb85dde261c';
(async () => {
  const { data:t, error } = await c.from('trades').select('*').eq('experiment_id',EXP).order('id',{ascending:true}).limit(4);
  if(error) throw error;
  for(const r of t){ console.log('=== TRADE ==='); console.log('sym',r.token_symbol,'dir',r.trade_direction,'in',r.input_amount,'out',r.output_amount,'at',r.created_at); console.log('metadata keys:', r.metadata?Object.keys(r.metadata):null); console.log(JSON.stringify(r.metadata).slice(0,800)); }
  const { data:s, error:e2 } = await c.from('strategy_signals').select('*').eq('experiment_id',EXP).eq('action','buy').eq('executed',true).order('id',{ascending:true}).limit(3);
  if(e2) throw e2;
  for(const r of s){ console.log('=== SIGNAL ==='); console.log('sym',r.token_symbol,'at',r.created_at); console.log('metadata keys:', r.metadata?Object.keys(r.metadata):null); console.log(JSON.stringify(r.metadata).slice(0,1500)); }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
