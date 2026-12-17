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
  const base = await tokens('068306e0-4950-46fd-85b0-531a7798357b');
  const ab1  = await tokens('b1011f36-8c4f-4d93-9eb1-3985597d5216');
  const ab2  = await tokens('6139f3fe-30a0-4582-a3af-8aeeffc3a9fe');
  const diff = (A,B,labelA,labelB) => {
    const onlyA=[...A].filter(([a])=>!B.has(a));
    const onlyB=[...B].filter(([a])=>!A.has(a));
    const both=[...A].filter(([a])=>B.has(a)).map(([a,r])=>({sym:r.sym, a:r.pnl, b:B.get(a).pnl}));
    let sa=0,sb=0;
    console.log(`\n=== ${labelA} 有 / ${labelB} 无（${onlyA.length} 张）===`);
    for(const [a,r] of onlyA){ sa+=r.pnl; console.log('  ', String(r.sym).padEnd(16), (labelA+' pnl').padEnd(12), r.pnl.toFixed(4)); }
    console.log('  合计:', sa.toFixed(4));
    console.log(`=== ${labelB} 有 / ${labelA} 无（${onlyB.length} 张）===`);
    for(const [a,r] of onlyB){ sb+=r.pnl; console.log('  ', String(r.sym).padEnd(16), (labelB+' pnl').padEnd(12), r.pnl.toFixed(4)); }
    console.log('  合计:', sb.toFixed(4));
    const changed = both.filter(x=>Math.abs(x.a-x.b)>1e-9);
    console.log(`=== 两臂都买但盈亏变化（${changed.length} 张）===`);
    for(const x of changed) console.log('  ', String(x.sym).padEnd(16), (labelA+'→'+labelB).padEnd(16), x.a.toFixed(4),'→',x.b.toFixed(4));
  };
  diff(base, ab1, '基线', '对拍1(+riseleg)');
  diff(base, ab2, '基线', '对拍2(-nodbg)');
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
