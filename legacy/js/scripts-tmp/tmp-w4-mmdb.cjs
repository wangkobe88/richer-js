require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const ADDR='0x7137d9cae598bc99c5ecd6a99d211c4093ec7777';
  const EXP='068306e0-4950-46fd-85b0-531a7798357b';
  const { data:sigs } = await c.from('strategy_signals').select('token_symbol,metadata').eq('experiment_id',EXP).eq('token_address',ADDR).eq('action','buy').eq('executed',true).maybeSingle();
  const m=sigs.metadata||{};
  const g=(m.factorCheck.gates||[]).find(x=>x.id==='mm_double_giant_block');
  console.log('token:', sigs.token_symbol);
  console.log('mm_double_giant_block 门行:', JSON.stringify(g, null, 1));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
