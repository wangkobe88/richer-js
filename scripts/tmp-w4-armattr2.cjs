require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
(async () => {
  // 1. 拿 PT152 的做市 token address（被执行买入）
  const buys152 = await fetchAll(()=>c.from('strategy_signals').select('token_address,token_symbol,metadata').eq('experiment_id','2fca7bdb-1660-4449-847e-aeb85dde261c').eq('action','buy').eq('executed',true));
  const mmAddr = new Set(buys152.filter(s=>s.metadata&&s.metadata.pointType&&s.metadata.pointType.type==='market_maker_regular_pit').map(s=>String(s.token_address)));
  // 2. PT163 里这些 token 的被拦 BUY 信号（executed=false）→ primary 臂
  const buys163 = await fetchAll(()=>c.from('strategy_signals').select('token_address,token_symbol,executed,metadata').eq('experiment_id','068306e0-4950-46fd-85b0-531a7798357b').eq('action','buy'));
  const armByTok = new Map();
  for(const s of buys163){
    if(!mmAddr.has(String(s.token_address))) continue;
    const m=s.metadata||{};
    const gl=m.gateLayer||{};
    if(gl.pass===false && gl.primary){
      const code = gl.primary.code || gl.primary.gate || '?';
      if(!armByTok.has(s.token_symbol)) armByTok.set(s.token_symbol, new Set());
      armByTok.get(s.token_symbol).add(code);
    }
  }
  // 汇总臂 → token 数
  const armCount = new Map();
  for(const [sym,codes] of armByTok) for(const c of codes) armCount.set(c,(armCount.get(c)||0)+1);
  console.log('PT163 里被门拦的 PT152 做市 token，按主拒臂分布:');
  for(const [k,v] of [...armCount].sort((a,b)=>b[1]-a[1])) console.log('  ', String(k).padEnd(32), v, '张');
  console.log('\n逐 token:');
  for(const [sym,codes] of [...armByTok].sort()) console.log('  ', String(sym).padEnd(16), [...codes].join(','));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
