require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
const EXP = '2fca7bdb-1660-4449-847e-aeb85dde261c';
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
(async () => {
  const buys = await fetchAll(()=>c.from('strategy_signals').select('*').eq('experiment_id',EXP).eq('action','buy').eq('executed',true));
  const mmAddrs = new Set(buys.filter(s=>(s.metadata&&s.metadata.pointType&&s.metadata.pointType.type)==='market_maker_regular_pit').map(s=>String(s.token_address)));
  console.log('做市 token 数:', mmAddrs.size);
  const sells = await fetchAll(()=>c.from('strategy_signals').select('*').eq('experiment_id',EXP).eq('action','sell'));
  const mmSells = sells.filter(s=>mmAddrs.has(String(s.token_address)));
  console.log('做市 sell 信号总数:', mmSells.length, '| executed:', mmSells.filter(s=>s.executed).length, '| blocked:', mmSells.filter(s=>!s.executed).length);
  const legMap = new Map();
  for(const s of mmSells){ const k = (s.metadata&&s.metadata.strategyName) || s.strategyName || "(no strategyName)"; legMap.set(k,{exec:0,block:0,...legMap.get(k)}); const e=legMap.get(k); if(s.executed)e.exec++; else e.block++; }
  console.log('\n=== 做市 sell 信号按腿 ===');
  for(const [k,v] of [...legMap].sort((a,b)=>(b[1].exec+b[1].block)-(a[1].exec+a[1].block))) console.log(String(k).padEnd(40),'exec='+v.exec,'block='+v.block);
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
