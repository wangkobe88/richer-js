require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
(async () => {
  const buys = await fetchAll(()=>c.from('strategy_signals').select('*').eq('experiment_id','5e9bbb85-a2d6-42cf-9fe4-aecaa3dbe255').eq('action','buy').eq('executed',true));
  console.log('w3 总 buy 信号:', buys.length);
  const byPt = new Map();
  for(const s of buys){ const m=s.metadata||{}; const pt=(m.pointType&&m.pointType.type)||'(none)'; byPt.set(pt,(byPt.get(pt)||0)+1); }
  console.log('w3 pointType 分布:');
  for(const [k,v] of [...byPt].sort((a,b)=>b[1]-a[1])) console.log('  ',k,'=',v);
  // check one mm-like signal's snapshot
  const mm = buys.find(s=>s.metadata&&s.metadata.pointType&&String(s.metadata.pointType.type).includes('market_maker'));
  console.log('mm sample:', mm? JSON.stringify(mm.metadata.pointType).slice(0,400): '(none found)');
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
