require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const ADDR='0x7137d9cae598bc99c5ecd6a99d211c4093ec7777';
  const EXP='068306e0-4950-46fd-85b0-531a7798357b';
  const { data:sigs } = await c.from('strategy_signals').select('metadata').eq('experiment_id',EXP).eq('token_address',ADDR).eq('action','buy').eq('executed',true).maybeSingle();
  const fc=(sigs.metadata||{}).factorCheck||{};
  const gates=fc.gates||[];
  for(const id of ['mm_double_giant_block','mm_holder_stall','mm_giant_buy_block','mm_burst_then_dry','mm_pure_pair_share']){
    const g=gates.find(x=>x.id===id);
    console.log('\n===', id, '===');
    console.log(JSON.stringify(g, null, 1));
  }
  // 统计 activated 的门行数
  const activated = gates.filter(g=>g.activated===true);
  console.log('\nactivated 门行:', activated.length, '个');
  console.log('activated 门行 id:', activated.map(g=>g.id).join(', '));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
