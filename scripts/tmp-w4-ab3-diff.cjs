require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
async function tokens(exp){
  const trades = await fetchAll(()=>c.from('trades').select('*').eq('experiment_id',exp));
  const okT = trades.filter(t=>t.status==='success'||t.trade_status==='success');
  const byTok=new Map();
  for(const t of okT){ const a=t.token_address; if(!byTok.has(a))byTok.set(a,{sym:t.token_symbol,buys:[],sells:[]}); const b=byTok.get(a); if(t.trade_direction==='buy'||t.trade_direction==='BUY')b.buys.push(t); else b.sells.push(t); }
  const out=new Map();
  for(const [a,b] of byTok){ const buyBnb=b.buys.reduce((s,t)=>s+Number(t.input_amount||0),0), buyAmt=b.buys.reduce((s,t)=>s+Number(t.output_amount||0),0); const sellBnb=b.sells.reduce((s,t)=>s+Number(t.output_amount||0),0), sellAmt=b.sells.reduce((s,t)=>s+Number(t.input_amount||0),0); const pnl=sellBnb-buyBnb+(buyAmt>sellAmt?(buyAmt-sellAmt)*(buyBnb/buyAmt):0); out.set(a,{sym:b.sym||'',pnl}); }
  return out;
}
(async () => {
  const pairs = [
    ['w1','e3dd7b72-4cd0-4508-b592-f2214748d241','0c48211d-5bba-4d0e-8cff-9dc3ecc84cc0'],
    ['w2','09bac035-00d3-4822-83fb-637823d8d423','de11f131-a717-4881-9d7a-7c1e1542f739'],
    ['w3','2f53059e-4508-45d8-854f-6973248a597d','76e0bd61-f43c-42c3-b83b-5e81afa53b22'],
  ];
  for(const [w,baseId,armId] of pairs){
    const base = await tokens(baseId);
    const arm  = await tokens(armId);
    const onlyBase=[...base].filter(([a])=>!arm.has(a)); // rise_leg_absent 拦的（基线买了、臂没买）
    let s=0;
    console.log(`\n=== ${w}：rise_leg_absent 拦掉的 ${onlyBase.length} 张（基线买了、臂没买）===`);
    for(const [a,r] of onlyBase.sort((x,y)=>y[1].pnl-x[1].pnl)){ s+=r.pnl; console.log('  ', String(r.sym).padEnd(16), r.pnl.toFixed(4)); }
    console.log('  合计基线 pnl:', s.toFixed(4));
  }
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
