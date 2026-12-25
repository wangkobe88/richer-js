require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const EXP='068306e0-4950-46fd-85b0-531a7798357b';
  for(const [label, act] of [['BUY 全部','buy'],['BUY executed','buy'],['SELL 全部','sell']]){
    let q = c.from('strategy_signals').select('id',{count:'exact',head:true}).eq('experiment_id',EXP).eq('action',act);
    if(label==='BUY executed') q=q.eq('executed',true);
    const {count,error}=await q;
    console.log(label, '=>', error? ('ERR '+error.message) : count);
  }
  const {count:tc}=await c.from('trades').select('id',{count:'exact',head:true}).eq('experiment_id',EXP);
  console.log('trades =>', tc);
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
