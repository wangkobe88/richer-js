require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
const EXP = '2fca7bdb-1660-4449-847e-aeb85dde261c';
(async () => {
  const { data: buys, error } = await c.from('strategy_signals').select('token_symbol,token_address').eq('experiment_id',EXP).eq('action','buy').eq('executed',true);
  if(error) throw error;
  const syms = [...new Map(buys.map(s=>[s.token_address,s.token_symbol])).values()];
  const yang = syms.filter(s=>/羊|咩|goat|sheep|山羊|未|sheep/i.test(s||''));
  console.log('总 token 数:', syms.length);
  console.log('羊/羊年叙事 token 数:', yang.length);
  console.log('羊主题:', yang.join('、'));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
