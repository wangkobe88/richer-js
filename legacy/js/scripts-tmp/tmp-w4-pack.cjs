require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { data, error } = await c.from('strategy_library').select('id,name,version,created_at,updated_at').eq('id','479f3109-41ac-4424-bb2b-5309c47ee88a').maybeSingle();
  if(error) throw error;
  console.log('pack:', JSON.stringify(data));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
