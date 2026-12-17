require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
async function tokens(exp){
  const buys = await fetchAll(()=>c.from('strategy_signals').select('token_address,token_symbol').eq('experiment_id',exp).eq('action','buy').eq('executed',true));
  const trades = await fetchAll(()=>c.from('trades').select('*').eq('experiment_id',exp));
  const okT = trades.filter(t=>t.status==='success'||t.trade_status==='success');
  const byTok=new Map();
  for(const t of okT){ const a=t.token_address; if(!byTok.has(a))byTok.set(a,{sym:t.token_symbol,buys:[],sells:[]}); const b=byTok.get(a); if(t.trade_direction==='buy'||t.trade_direction==='BUY')b.buys.push(t); else b.sells.push(t); }
  // type from first buy signal
  const typeMap=new Map(); for(const s of buys){ const a=String(s.token_address); if(!typeMap.has(a)) typeMap.set(a,(s.metadata&&s.metadata.pointType&&s.metadata.pointType.type)||'unknown'); }
  const out=new Map();
  for(const [a,b] of byTok){ const buyBnb=b.buys.reduce((s,t)=>s+Number(t.input_amount||0),0), buyAmt=b.buys.reduce((s,t)=>s+Number(t.output_amount||0),0); const sellBnb=b.sells.reduce((s,t)=>s+Number(t.output_amount||0),0), sellAmt=b.sells.reduce((s,t)=>s+Number(t.input_amount||0),0); const pnl=sellBnb-buyBnb+(buyAmt>sellAmt?(buyAmt-sellAmt)*(buyBnb/buyAmt):0); out.set(a,{sym:b.sym||typeMap.get(a)||'',pt:typeMap.get(a)||'unknown',pnl}); }
  return out;
}
(async () => {
  const old = await tokens('2fca7bdb-1660-4449-847e-aeb85dde261c');
  const neu = await tokens('068306e0-4950-46fd-85b0-531a7798357b');
  const filtered = [...old.entries()].filter(([a])=>!neu.has(a));
  console.log('PT152 买了但 PT163 没买的票（被两臂+其余改动拦掉）:');
  let sum=0;
  for(const [a,r] of filtered){ sum+=r.pnl; console.log(String(r.sym||'').padEnd(16), r.pt.padEnd(26), r.pnl.toFixed(4)); }
  console.log('--- 合计被拦', filtered.length, '张，PT152 口径盈亏 Σ=', sum.toFixed(4));
  // 新增的票（PT163 买了但 PT152 没买）
  const added=[...neu.entries()].filter(([a])=>!old.has(a));
  console.log('\nPT163 新增买入（PT152 没有）:', added.length, '张');
  for(const [a,r] of added) console.log(String(r.sym||'').padEnd(16), r.pt.padEnd(26), r.pnl.toFixed(4));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
