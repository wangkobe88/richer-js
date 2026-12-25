require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
(async () => {
  const OLD='2fca7bdb-1660-4449-847e-aeb85dde261c', NEW='068306e0-4950-46fd-85b0-531a7798357b';
  const mmExec = async (exp) => {
    const s = await fetchAll(()=>c.from('strategy_signals').select('token_address,token_symbol,metadata').eq('experiment_id',exp).eq('action','buy').eq('executed',true));
    return s.filter(x=>x.metadata&&x.metadata.pointType&&x.metadata.pointType.type==='market_maker_regular_pit');
  };
  const oldMm = await mmExec(OLD);
  const newMm = await mmExec(NEW);
  const oldAddr = new Set(oldMm.map(s=>String(s.token_address)));
  const newAddr = new Set(newMm.map(s=>String(s.token_address)));
  const diff = [...oldAddr].filter(a=>!newAddr.has(a));
  const symMap = new Map(oldMm.map(s=>[String(s.token_address), s.token_symbol]));
  console.log('被拦 8 张 address:', diff.length);
  // 用 .in 查这些 address 在 NEW 里的被拦 buy 信号
  const batch = [];
  for(let i=0;i<diff.length;i+=50){ batch.push(diff.slice(i,i+50)); }
  for(const b of batch){
    const {data:bs, error} = await c.from('strategy_signals').select('token_address,executed,metadata').eq('experiment_id',NEW).eq('action','buy').in('token_address',b);
    if(error) throw new Error(error.message);
    for(const s of bs||[]){
      const m=s.metadata||{}; const gl=m.gateLayer||{};
      if(gl.pass===false){
        const code = gl.primary? (gl.primary.code||gl.primary.gate||'?'):'?';
        console.log('  ', String(symMap.get(String(s.token_address))).padEnd(16), '主拒臂:', code);
      }
    }
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
