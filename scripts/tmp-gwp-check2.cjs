require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  const { count } = await c.from('gmgn_wallet_profiles').select('*', { count: 'exact', head: true });
  console.log('行数:', count);
  const { data: latest } = await c.from('gmgn_wallet_profiles').select('fetched_at,stats_period').order('fetched_at', { ascending: false }).limit(1);
  console.log('最新 fetched_at:', JSON.stringify(latest && latest[0]));
  const { data: oldest } = await c.from('gmgn_wallet_profiles').select('fetched_at').order('fetched_at', { ascending: true }).limit(1);
  console.log('最早 fetched_at:', JSON.stringify(oldest && oldest[0]));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
