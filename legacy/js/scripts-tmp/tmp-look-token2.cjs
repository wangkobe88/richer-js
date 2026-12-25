require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const ADDR='0x161f4cff6a89adc0a01cfdade9b18c06f0577777';
  for(const exp of ['068306e0-4950-46fd-85b0-531a7798357b','6139f3fe-30a0-4582-a3af-8aeeffc3a9fe']){
    const { data:sigs } = await c.from('strategy_signals').select('token_symbol,executed,metadata').eq('experiment_id',exp).eq('token_address',ADDR).eq('action','buy').order('id',{ascending:true});
    for(const s of (sigs||[])){
      const gl=(s.metadata||{}).gateLayer||{};
      const primary = gl.primary ? (gl.primary.code||gl.primary.gate) : null;
      console.log(`${exp.slice(0,8)} ${s.token_symbol}: executed=${s.executed} gateLayer.pass=${gl.pass} 主拒臂=${primary||'(无-通过)'}`);
    }
  }
  // 事后走势：scatology 买点后 10min 最大涨幅
  const { data:tr } = await c.from('trades').select('token_symbol,created_at,metadata').eq('experiment_id','6139f3fe-30a0-4582-a3af-8aeeffc3a9fe').eq('token_address',ADDR);
  console.log('6139f3fe 里 scatology 的成交行:', tr && tr.map(t=>({dir:t.metadata&&t.metadata.cardTrade?'sell':'buy', at:t.created_at})));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
