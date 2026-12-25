require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
const EXP = '2fca7bdb-1660-4449-847e-aeb85dde261c';
async function fetchAll(mk){ const out=[];let cur=null; for(;;){let q=mk();if(cur)q=q.gt('id',cur); const{data,error}=await q.order('id',{ascending:true}).limit(1000); if(error)throw new Error(error.message); if(!data||!data.length)break; out.push(...data); if(data.length<1000)break; cur=data[data.length-1].id;} return out; }
(async () => {
  const buys = await fetchAll(()=>c.from('strategy_signals').select('*').eq('experiment_id',EXP).eq('action','buy').eq('executed',true));
  const sells = await fetchAll(()=>c.from('strategy_signals').select('*').eq('experiment_id',EXP).eq('action','sell').eq('executed',true));
  const trades = await fetchAll(()=>c.from('trades').select('*').eq('experiment_id',EXP));
  const okT = trades.filter(t=>t.status==='success'||t.trade_status==='success');

  // token -> type from buy signals (first executed buy signal wins)
  const tokType = new Map();
  for(const s of buys){ const a=String(s.token_address); const m=s.metadata||{}; const pt=(m.pointType&&m.pointType.type)||'unknown';
    if(!tokType.has(a)) tokType.set(a,{pt, curVs:(m.pointType&&m.pointType.snapshot&&m.pointType.snapshot.currentVsLaunchPct), age:(m.pointType&&m.pointType.snapshot&&m.pointType.snapshot.tokenAgeSec), sym:s.token_symbol});
  }
  // token -> exit legs + sellPointTypes from executed sell signals
  const tokSell = new Map();
  for(const s of sells){ const a=String(s.token_address); if(!tokSell.has(a)) tokSell.set(a,[]);
    tokSell.get(a).push({leg:s.strategyName, spt:(s.metadata&&s.metadata.sellPointType&&s.metadata.sellPointType.type)||'', pp:s.profitPercent}); }

  // per token pnl + hold
  const byTok = new Map();
  for(const t of okT){ const a=t.token_address; if(!byTok.has(a)) byTok.set(a,{buys:[],sells:[]}); const b=byTok.get(a);
    if(t.trade_direction==='buy'||t.trade_direction==='BUY') b.buys.push(t); else b.sells.push(t); }

  const rows=[];
  for(const [a,b] of byTok){
    const buyBnb=b.buys.reduce((s,t)=>s+Number(t.input_amount||0),0), buyAmt=b.buys.reduce((s,t)=>s+Number(t.output_amount||0),0);
    const sellBnb=b.sells.reduce((s,t)=>s+Number(t.output_amount||0),0), sellAmt=b.sells.reduce((s,t)=>s+Number(t.input_amount||0),0);
    const pnl = sellBnb - buyBnb + (buyAmt>sellAmt? (buyAmt-sellAmt)*(buyBnb/buyAmt):0);
    const info=tokType.get(a)||{pt:'unknown',sym:b.token_symbol};
    const fBuy=b.buys[0], fSell=b.sells[b.sells.length-1];
    const hold = fBuy&&fSell? (new Date(fSell.created_at)-new Date(fBuy.created_at))/1000 : null;
    const sellsInfo=tokSell.get(a)||[];
    const legs=[...new Set(sellsInfo.map(x=>x.leg))].join('|');
    rows.push({a,sym:info.sym||b.token_symbol,pt:info.pt,pnl,buyBnb,hold,curVs:info.curVs,age:info.age,nSell:sellsInfo.length,legs});
  }
  // aggregate by type
  const byPt=new Map();
  for(const r of rows){ if(!byPt.has(r.pt)) byPt.set(r.pt,{n:0,w:0,pnl:0,holds:[],curVs:[],legs:new Map()}); const s=byPt.get(r.pt);
    s.n++; s.pnl+=r.pnl; if(r.pnl>1e-9)s.w++; if(r.hold!=null)s.holds.push(r.hold); if(r.curVs!=null)s.curVs.push(r.curVs);
    for(const l of String(r.legs).split('|').filter(Boolean)){ s.legs.set(l,(s.legs.get(l)||0)+1); } }
  console.log('=== by type ===');
  for(const [pt,s] of [...byPt].sort((a,b)=>b[1].pnl-a[1].pnl)){
    const avgHold=s.holds.length?(s.holds.reduce((x,y)=>x+y,0)/s.holds.length):NaN;
    const medCur=s.curVs.length? [...s.curVs].sort((x,y)=>x-y)[Math.floor(s.curVs.length/2)]:NaN;
    console.log(`\n${pt}  n=${s.n} win=${s.w} (${(100*s.w/s.n).toFixed(0)}%) pnl=${s.pnl.toFixed(4)} avgHold=${avgHold.toFixed(0)}s medCurVsLaunch=${medCur}`);
    const legs=[...s.legs].sort((a,b)=>b[1]-a[1]).slice(0,8);
    for(const [l,cnt] of legs) console.log('    ', String(l).slice(0,44).padEnd(44), cnt);
  }
  // 做市币 per-token detail
  console.log('\n\n=== 做市币 (market_maker_regular_pit) per-token ===');
  const mm = rows.filter(r=>r.pt==='market_maker_regular_pit').sort((a,b)=>a.pnl-b.pnl);
  for(const r of mm) console.log(String(r.sym||'').padEnd(14)+'pnl='+r.pnl.toFixed(4).padStart(8)+' curVs='+String(r.curVs).padStart(6)+' age='+String(r.age).padStart(6)+' hold='+String(r.hold==null?'-':r.hold.toFixed(0)).padStart(5)+'  '+String(r.legs).slice(0,50));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
