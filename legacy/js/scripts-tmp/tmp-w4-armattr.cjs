require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
(async () => {
  const EXP='068306e0-4950-46fd-85b0-531a7798357b';
  const buys = await fetchAll(()=>c.from('strategy_signals').select('token_symbol,token_address,executed,metadata').eq('experiment_id',EXP).eq('action','buy'));
  // 找做市币的、被门拦（executed=false 且 gateLayer.pass=false）的信号
  const armMap = new Map();
  const blockedRows = [];
  for(const s of buys){
    const m=s.metadata||{};
    const pt=(m.pointType&&m.pointType.type)||'';
    if(pt!=='market_maker_regular_pit') continue;
    const gl=m.gateLayer||{};
    const fc=m.factorCheck||{};
    if(gl.pass===false){
      const code = (gl.primary&&gl.primary.code) || (fc.reason) || '?';
      blockedRows.push({sym:s.token_symbol, code});
      armMap.set(code,(armMap.get(code)||0)+1);
    }
  }
  console.log('068306e0 做市币被门拦的信号按臂分布:');
  for(const [k,v] of [...armMap].sort((a,b)=>b[1]-a[1])) console.log('  ', String(k).padEnd(40), v);
  // 按 token 去重（一个 token 可能多次触发被拦）
  const byTok=new Map();
  for(const r of blockedRows){ if(!byTok.has(r.sym)) byTok.set(r.sym,new Set()); byTok.get(r.sym).add(r.code); }
  console.log('\n被拦做市 token（去重）及拦截臂:');
  for(const [sym,codes] of [...byTok].sort()) console.log('  ', String(sym).padEnd(16), [...codes].join(','));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
