require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { data, error } = await c.from('experiments').select('id,experiment_name,status,trading_mode,started_at,config').eq('trading_mode','virtual').order('started_at',{ascending:false}).limit(15);
  if(error) throw error;
  for(const e of (data||[])){
    const cfg=e.config||{};
    const sr=cfg.strategyResolved||{};
    const pt = (sr.modules && sr.modules.pointType) || '(未解析)';
    const fp = (sr.modules && sr.modules.factorCheck) || '-';
    const mm = sr.pointTypes && sr.pointTypes.active ? sr.pointTypes.active.includes('market_maker_regular_pit') : '?';
    console.log(`${e.status.padEnd(9)} ${String(e.experiment_name||'').padEnd(40)} ${e.id.slice(0,8)} PT=${pt} FP=${fp} 做市激活=${mm} started=${e.started_at}`);
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
