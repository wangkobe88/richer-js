require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
(async () => {
  // gmgn_wallet_profiles 表现状
  const { count, error } = await c.from('gmgn_wallet_profiles').select('*', { count: 'exact', head: true });
  console.log('gmgn_wallet_profiles 行数:', error ? ('ERR ' + error.message) : count);
  // 最新回填时间 + 字段样例
  const { data: latest } = await c.from('gmgn_wallet_profiles').select('address,fetched_at,winrate,realized_profit,tags,created_at').order('fetched_at', { ascending: false }).limit(1);
  console.log('最新行:', JSON.stringify(latest && latest[0]));
  // stats_period / 字段名探一下
  const { data: one } = await c.from('gmgn_wallet_profiles').select('*').limit(1);
  console.log('字段:', one && one[0] ? Object.keys(one[0]) : '无行');
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
