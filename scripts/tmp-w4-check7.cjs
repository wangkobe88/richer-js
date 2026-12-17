require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { data, error } = await c.from('experiments').select('id,experiment_name,status,trading_mode,config,started_at,stopped_at,created_at').eq('id','7ffcee37-7b81-409b-89a6-d9424043ad1a').maybeSingle();
  if(error) throw error;
  if(!data){ console.log('7ffcee37 不存在'); } else {
    console.log('7ffcee37:', data.experiment_name, '| status', data.status, '| mode', data.trading_mode);
    console.log('backtest:', JSON.stringify((data.config||{}).backtest));
    console.log('started', data.started_at, 'stopped', data.stopped_at);
  }
  // verify clone source 5e9bbb85 and 2fca7bdb
  for(const id of ['5e9bbb85-a2d6-42cf-9fe4-aecaa3dbe255','2fca7bdb-1660-4449-847e-aeb85dde261c']){
    const r = await c.from('experiments').select('id,experiment_name,status').eq('id',id).maybeSingle();
    console.log(id.slice(0,8), r.data? (r.data.experiment_name+' | '+r.data.status) : 'MISSING');
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
