require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const ADDR='0x7137d9cae598bc99c5ecd6a99d211c4093ec7777';
  const EXP='068306e0-4950-46fd-85b0-531a7798357b';
  const { data:sigs, error } = await c.from('strategy_signals').select('token_symbol,token_address,action,executed,created_at,metadata').eq('experiment_id',EXP).eq('token_address',ADDR).order('id',{ascending:true});
  if(error) throw error;
  console.log('信号数:', sigs.length);
  for(const s of sigs){
    const m=s.metadata||{};
    const pt=(m.pointType&&m.pointType.type)||'(none)';
    const gl=m.gateLayer||{};
    console.log(`\n=== ${s.action} ${s.executed?'EXEC':'BLOCK'} @ ${s.created_at} ===`);
    console.log('pointType.type:', pt, '| pointType.version:', m.pointType&&m.pointType.version);
    console.log('gateLayer.pass:', gl.pass, '| primary:', JSON.stringify(gl.primary));
    console.log('gateLayer.activation:', JSON.stringify(gl.activation));
    console.log('factorCheck:', JSON.stringify(m.factorCheck||{}).slice(0,600));
    console.log('pointType.policy.factorCheckArmActivate:', JSON.stringify((m.pointType&&m.pointType.policy&&m.pointType.policy.factorCheckArmActivate)||null));
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
