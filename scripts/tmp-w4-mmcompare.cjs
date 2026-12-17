require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
function med(a){ const s=[...a].sort((x,y)=>x-y); return s.length?s[Math.floor(s.length/2)]:NaN; }
(async () => {
  for(const [exp,label] of [['2fca7bdb-1660-4449-847e-aeb85dde261c','w4'],['5e9bbb85-a2d6-42cf-9fe4-aecaa3dbe255','w3'],['f1a45889-0140-4792-96dc-be58d2546f7e','w2'],['d2caef11-8ecf-4aa4-86a6-9e2de09b261f','w1']]){
    const buys = await fetchAll(()=>c.from('strategy_signals').select('*').eq('experiment_id',exp).eq('action','buy').eq('executed',true));
    const mm = buys.filter(s=>(s.metadata&&s.metadata.pointType&&s.metadata.pointType.type)==='market_maker_regular_pit');
    const curVs = mm.map(s=>s.metadata.pointType.snapshot&&s.metadata.pointType.snapshot.currentVsLaunchPct).filter(x=>x!=null);
    const age = mm.map(s=>s.metadata.pointType.snapshot&&s.metadata.pointType.snapshot.tokenAgeSec).filter(x=>x!=null);
    const act = mm.map(s=>s.metadata.pointType.snapshot&&s.metadata.pointType.snapshot.actTotalBnb).filter(x=>x!=null);
    console.log(`${label}: 做市 buy 信号=${mm.length}  curVs中位=${med(curVs).toFixed(1)}  (p25/p75=${curVs.length?[...curVs].sort((a,b)=>a-b)[Math.floor(curVs.length*0.25)]:'-'}/${curVs.length?[...curVs].sort((a,b)=>a-b)[Math.floor(curVs.length*0.75)]:'-'})  age中位=${med(age).toFixed(1)}s  actTotal中位=${med(act).toFixed(2)}B`);
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
