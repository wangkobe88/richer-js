require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { data, error } = await c.from('experiments').select('config').eq('id','2fca7bdb-1660-4449-847e-aeb85dde261c').maybeSingle();
  if(error) throw error;
  const sr = (data.config||{}).strategyResolved || {};
  console.log('strategyResolved keys:', Object.keys(sr));
  console.log('packVersion:', sr.packVersion, '| strategyId:', sr.strategyId);
  console.log('modules:', JSON.stringify(sr.modules));
  console.log('pointTypes keys count:', sr.pointTypes ? Object.keys(sr.pointTypes).length : null);
  // find market_maker_regular_pit entry
  if(sr.pointTypes){
    const mm = sr.pointTypes['market_maker_regular_pit'] || sr.pointTypes['market_maker_rhythm_pit'];
    if(mm) console.log('market_maker_regular_pit:', JSON.stringify(mm).slice(0,1200));
    const mk = Object.keys(sr.pointTypes).find(k=>k.includes('market_maker'));
    console.log('mm type keys:', JSON.stringify(Object.keys(sr.pointTypes).filter(k=>k.includes('market_maker'))));
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
