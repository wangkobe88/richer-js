// 分析 16：变体首中点的粗静态结局（首中即买，30 分钟窗；固定止盈止损先到先出，否则持有到窗末）——只看量级，非引擎 PnL
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const neo=L.loadNewEra();
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const old=JSON.parse(fs.readFileSync(path.join(OUT,'old-p20fire-replay.json')));
const members=L.readJsonlGz('members.jsonl.gz');
const memOld=new Map(members.filter(m=>m.collection_id.startsWith('42c55a58')).map(m=>[m.token_address,m]));
const byTok=L.groupBy(L.readJsonlGz('case-ticks-42c55a58.jsonl.gz'),r=>r.token_address);
function sim(rows,bornMs,p0,hitAge,win){
  const rel=rows.filter(r=>!r.price_outlier&&Number(r.bnb_amount)>=0.002);if(!rel.length)return null;const P0=p0>0?p0:Number(rel[0].price_bnb);
  let hitP=null;for(const r of rel){if((Date.parse(r.block_time)-bornMs)/1000>hitAge)break;hitP=Number(r.price_bnb);}if(hitP==null)return null;
  const xs=[];for(const r of rel){const a=(Date.parse(r.block_time)-bornMs)/1000;if(a<hitAge||a>hitAge+win)continue;xs.push(Number(r.price_bnb)/hitP-1);}if(!xs.length)return null;
  const run=(tp,sl)=>{for(const x of xs){if(x>=tp)return tp;if(x<=sl)return sl;}return xs[xs.length-1];};
  return {A:run(0.5,-0.25),B:run(0.3,-0.2),C:run(1.0,-0.3),end:xs[xs.length-1],max:Math.max(...xs),min:Math.min(...xs)};
}
const mean=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));return b.length?b.reduce((s,x)=>s+x,0)/b.length:NaN;};
const med=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x)).sort((x,y)=>x-y);return b.length?b[Math.floor(b.length/2)]:NaN;};
const pct=x=>Number.isNaN(x)?'  —':(100*x).toFixed(0).padStart(5)+'%';
const VERS=['PT118','PT126','PT133','CURRENT','V_ID2','V_ID2_BAND','V_ID2_BAND_SHAPE','V_ID2_BAND_SHAPE_WIN','V_PT133_NO_DENSITY','V_PT134_NO_DENSITY'];
for(const [era,fn] of [['新 3 天',null],['旧 w1003',null]]){
  const isNew=era.startsWith('新');
  console.log(`\n━━ ${era}：首中即买的粗静态结局（30 分钟窗；均值/中位/胜率）`);
  console.log('版本'.padEnd(24)+'命中 | 止盈+50/止损-25        | 止盈+30/止损-20        | 止盈+100/止损-30       | 持有到窗末');
  for(const v of VERS){
    const hits=isNew?U.filter(u=>u.firstHit[v]):old.filter(u=>u.firstHit[v]);
    const sims=hits.map(u=>{const h=u.firstHit[v];if(isNew){const c=neo.createByAddr.get(u.addr);const p=c&&c.payload?c.payload:{};return sim(neo.ticksByToken.get(u.addr),u.bornMs,p.launchPriceBnb>0?p.launchPriceBnb:0,h.age,1800);}const m=memOld.get(u.addr);const p=m.token_meta.payload||{};return sim(byTok.get(u.addr),Date.parse(m.token_meta.blockTimeIso),p.launchPriceBnb>0?p.launchPriceBnb:0,h.age,1800);}).filter(Boolean);
    const col=k=>pct(mean(sims.map(s=>s[k])))+'/'+pct(med(sims.map(s=>s[k])))+'/'+pct(sims.filter(s=>s[k]>0).length/sims.length);
    console.log(v.padEnd(24)+String(hits.length).padStart(4)+' | '+col('A')+' | '+col('B')+' | '+col('C')+' | '+col('end'));
  }
}
