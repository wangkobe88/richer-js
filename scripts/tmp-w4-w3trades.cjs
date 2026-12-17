require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  for(const [id,label] of [['5e9bbb85-a2d6-42cf-9fe4-aecaa3dbe255','w3'],['f1a45889-0140-4792-96dc-be58d2546f7e','w2'],['d2caef11-8ecf-4aa4-86a6-9e2de09b261f','w1'],['eabe93a3-e437-4dbc-82d0-b8a1b4ccb2fc','金狗']]){
    const {data:t,error}=await c.from('trades').select('id',{count:'exact',head:true}).eq('experiment_id',id);
    const {data:s,error:se}=await c.from('strategy_signals').select('id',{count:'exact',head:true}).eq('experiment_id',id);
    console.log(`${label} (${id.slice(0,8)}): trades=${t?t.length:('ERR'+(error&&error.message))}  signals=${s?s.length:('ERR'+(se&&se.message))}`);
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
