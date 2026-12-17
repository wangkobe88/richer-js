require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { data, error } = await c.from('experiments').select('config').eq('id','2fca7bdb-1660-4449-847e-aeb85dde261c').maybeSingle();
  if(error) throw error;
  const sr = (data.config||{}).strategyResolved || {};
  console.log('resolvedAt:', sr.resolvedAt);
  console.log('version:', sr.version);
  console.log('pointTypes:', JSON.stringify(sr.pointTypes, null, 1).slice(0, 3000));
  console.log('\n--- sellPointTypes keys:', Object.keys(sr.sellPointTypes||{}));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
