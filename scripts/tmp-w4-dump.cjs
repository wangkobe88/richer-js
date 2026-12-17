require('dotenv').config({ path: './config/.env' });
const { dbManager } = require('../src/services/dbManager.js');
const c = dbManager.getClient();
const EXP = '2fca7bdb-1660-4449-847e-aeb85dde261c';
async function fetchAll(mk) {
  const out=[]; let cur=null;
  for(;;){ let q=mk(); if(cur) q=q.gt('id',cur);
    const {data,error}=await q.order('id',{ascending:true}).limit(1000);
    if(error) throw new Error(error.message);
    if(!data||!data.length) break; out.push(...data); if(data.length<1000) break; cur=data[data.length-1].id; }
  return out;
}
(async () => {
  const trades = await fetchAll(()=>c.from('trades').select('*').eq('experiment_id',EXP));
  const okT = trades.filter(t=>t.status==='success'||t.trade_status==='success');
  console.log('total trades:', trades.length, '| success:', okT.length);
  // per-token summary
  const byTok = new Map();
  for (const t of okT) {
    const a = t.token_address;
    if(!byTok.has(a)) byTok.set(a, {token_symbol:t.token_symbol, buys:[], sells:[]});
    const b = byTok.get(a);
    if(t.trade_direction==='buy'||t.trade_direction==='BUY') b.buys.push(t); else b.sells.push(t);
  }
  const rows=[];
  for (const [a,b] of byTok) {
    const buyBnb = b.buys.reduce((s,t)=>s+Number(t.input_amount||0),0);
    const buyAmt = b.buys.reduce((s,t)=>s+Number(t.output_amount||0),0);
    const sellBnb = b.sells.reduce((s,t)=>s+Number(t.output_amount||0),0);
    const sellAmt = b.sells.reduce((s,t)=>s+Number(t.input_amount||0),0);
    const firstBuy = b.buys[0] || {};
    const meta = firstBuy.metadata || {};
    const pt = (meta.pointType && meta.pointType.type) || 'unknown';
    // exit reason from sells metadata
    const exitReasons = b.sells.map(s=>{
      const m=s.metadata||{};
      const leg = m.sellLegId || m.legId || m.exitLeg || (m.sellPointType&&m.sellPointType.type) || '';
      return leg;
    }).filter(Boolean);
    rows.push({addr:a, sym:b.token_symbol, pt, buyBnb, buyAmt, sellBnb, sellAmt,
      nBuy:b.buys.length, nSell:b.sells.length,
      pnl: sellBnb + (buyAmt-sellAmt>0? (buyAmt-sellAmt)*(buyBnb/buyAmt) : 0) - buyBnb,
      exitReasons: exitReasons.join('|')});
  }
  rows.sort((x,y)=>x.pnl-y.pnl);
  console.log('\n=== per-token (sorted by pnl) ===');
  console.log('sym'.padEnd(14)+'pt'.padEnd(26)+'pnl'.padStart(9)+' buyBnb'.padStart(9)+' sellBnb'.padStart(9)+' nB/nS'.padStart(7)+' exit');
  let sumBuy=0,sumSell=0;
  for(const r of rows){ sumBuy+=r.buyBnb; sumSell+=r.sellBnb;
    console.log(String(r.sym||'').padEnd(14)+r.pt.padEnd(26)+r.pnl.toFixed(4).padStart(9)+r.buyBnb.toFixed(2).padStart(9)+r.sellBnb.toFixed(2).padStart(9)+(r.nBuy+'/'+r.nSell).padStart(7)+'  '+String(r.exitReasons).slice(0,48));
  }
  console.log('\nSUM buy',sumBuy.toFixed(2),'sell',sumSell.toFixed(2),'net',(sumSell-sumBuy).toFixed(4));
  // count by pt with pnl
  const byPt = new Map();
  for(const r of rows){ if(!byPt.has(r.pt)) byPt.set(r.pt,{n:0,pnl:0,win:0}); const s=byPt.get(r.pt); s.n++; s.pnl+=r.pnl; if(r.pnl>1e-9) s.win++; }
  console.log('\n=== per-token by type ===');
  for(const [pt,s] of [...byPt].sort((a,b)=>b[1].pnl-a[1].pnl)) console.log(pt.padEnd(28), 'n='+String(s.n).padStart(3), 'win='+String(s.win).padStart(2), 'pnl='+s.pnl.toFixed(4));
  process.exit(0);
})().catch(e=>{console.error(e);process.exit(1);});
