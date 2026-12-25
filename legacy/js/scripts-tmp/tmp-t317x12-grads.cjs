'use strict';
const { dbManager } = require('./src/services/dbManager');
const { ExperimentStatsService } = require('./src/web/services/ExperimentStatsService');
const db = dbManager.getClient(); const svc = new ExperimentStatsService();
const EXPS = { w1: 'bfa4a338-93be-4953-be27-99a36f4407b3', w2: 'd966af0f-5f64-4686-b984-045ecd241851', w3: 'd4e2e3b5-be6e-4c14-a8db-7b1afabf19d8' };
async function fetchAll(table, expId, cols, extra) { const rows=[];let off=0;for(;;){let q=db.from(table).select(cols).eq('experiment_id',expId);if(extra)q=extra(q);const {data,error}=await q.order('id',{ascending:true}).range(off,off+499);if(error)throw error;if(!data||!data.length)break;rows.push(...data);if(data.length<500)break;off+=500;}return rows;}
(async()=>{
  for (const [w,id] of Object.entries(EXPS)) {
    const [trades,sigs] = await Promise.all([
      fetchAll('trades',id,'*'),
      fetchAll('strategy_signals',id,'id,token_address,token_symbol,action,executed,created_at,reason,metadata',q=>q.eq('executed',true)),
    ]);
    const okTrades = trades.filter(t=>t.status==='success'||t.trade_status==='success');
    const tokens=[...new Set(okTrades.map(t=>t.token_address))];
    const buyTypes=new Map(), sellLegs=new Map();
    for(const s of sigs){const a=s.token_address.toLowerCase();if(s.action==='buy'&&!buyTypes.has(a))buyTypes.set(a,s.metadata?.pointType?.type||'unknown');if(s.action==='sell'){if(!sellLegs.has(a))sellLegs.set(a,[]);sellLegs.get(a).push(s.metadata?.strategyName||s.reason);}}
    const list=tokens.map(a=>{const p=svc.calculateTokenPnL(a,trades);const net=p?p.totalReceived+p.remainingCost-p.totalSpent:0;const legs=sellLegs.get(a.toLowerCase())||[];return {addr:a,sym:(okTrades.find(t=>t.token_address===a)||{}).token_symbol,type:buyTypes.get(a.toLowerCase()),net,roi:p?.returnRate||0,legs,grad:legs.some(l=>/毕业/.test(l))};});
    const grads=list.filter(x=>x.grad).sort((a,b)=>b.net-a.net);
    console.log(`\n[${w}] 毕业事件全清票=${grads.length} 合计=${grads.reduce((s,x)=>s+x.net,0).toFixed(4)}B`);
    for(const g of grads)console.log(`  ${g.sym.slice(0,14).padEnd(14)} ${g.addr.slice(0,10)} ${String(g.type).padEnd(24)} net=${g.net.toFixed(4)}B roi=${g.roi.toFixed(1)}%`);
    for (const t of ['high_hold_retail','mm_early_confirm','market_maker_regular_pit','steady_trend_climb','suspected_weak_zhuang']) {
      const a=list.filter(x=>x.type===t); if(!a.length) continue;
      const wins=a.filter(x=>x.net>0), losses=a.filter(x=>x.net<0);
      const gradSum=a.filter(x=>x.grad).reduce((s,x)=>s+x.net,0), nongradSum=a.filter(x=>!x.grad).reduce((s,x)=>s+x.net,0);
      console.log(`  ${t.padEnd(24)} n=${String(a.length).padStart(3)} 胜=${String(wins.length).padStart(2)} 毕业票=${a.filter(x=>x.grad).length} 毕业净=${gradSum.toFixed(3)} 非毕业净=${nongradSum.toFixed(3)} 平均盈=${(wins.length?a.reduce((s,x)=>s+Math.max(0,x.net),0)/wins.length:0).toFixed(4)} 平均亏=${(losses.length?a.reduce((s,x)=>s+Math.min(0,x.net),0)/losses.length:0).toFixed(4)}`);
    }
  }
  process.exit(0);
})().catch(e=>{console.error('FATAL',e&&e.stack||e);process.exit(1);});
