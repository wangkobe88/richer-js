require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
const EXP = '2fca7bdb-1660-4449-847e-aeb85dde261c';
(async () => {
  const { data:s, error } = await c.from('strategy_signals').select('*').eq('experiment_id',EXP).eq('action','sell').order('id',{ascending:true}).limit(5);
  if(error) throw error;
  for(const r of s){ console.log('=== SELL SIGNAL ===', r.token_symbol, r.executed?'EXEC':'blocked'); const m=r.metadata||{}; console.log('keys:', Object.keys(m)); console.log('sellPointType:', JSON.stringify(m.sellPointType)); console.log('sellGateLayer:', JSON.stringify(m.sellGateLayer)); console.log('sellDebounce:', JSON.stringify(m.sellDebounce)); console.log('leg/strategy:', m.strategyName, m.legId, m.sellLegId); }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
