require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const ids = {
    '金狗 eabe93a3': 'eabe93a3-e437-4dbc-82d0-b8a1b4ccb2fc',
    'w1 d2caef11': 'd2caef11-8ecf-4aa4-86a6-9e2de09b261f',
    'w2 f1a45889': 'f1a45889-0140-4792-96dc-be58d2546f7e',
    'w3 5e9bbb85': '5e9bbb85-a2d6-42cf-9fe4-aecaa3dbe255',
  };
  for(const [label,id] of Object.entries(ids)){
    const {data,error}=await c.from('experiments').select('experiment_name,status,config').eq('id',id).maybeSingle();
    if(error) throw error;
    if(!data) console.log(label, '=> MISSING');
    else console.log(label, '=>', data.experiment_name, '|', data.status, '| backtest:', JSON.stringify((data.config||{}).backtest));
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
