// 分析 10：研究变体在两个时代的「节奏人群」上的表现——命中/金狗率/首中价 + 首中后 30 分钟前向（静态，非引擎 PnL）
// 旧=w1003 p20 fire 集 433；新=12-05 起 3 天全部 ≥8 笔的 3853 票（含非节奏票，看变体会不会多圈进节奏外的人）
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const R=require('./replay-lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const neo=L.loadNewEra();
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const members=L.readJsonlGz('members.jsonl.gz');
const noteNew=new Map(members.filter(m=>m.collection_id.startsWith('afd3c34f')).map(m=>[m.token_address,m.note||'']));
const mmNew=new Set([...noteNew.entries()].filter(([a,n])=>/做市/.test(n)).map(([a])=>a));
const oldAll=JSON.parse(fs.readFileSync(path.join(OUT,'old-p20fire-replay.json')));
const byTok=L.groupBy(L.readJsonlGz('case-ticks-42c55a58.jsonl.gz'),r=>r.token_address);
const memOld=new Map(members.filter(m=>m.collection_id.startsWith('42c55a58')).map(m=>[m.token_address,m]));
// 前向结局：自首中年龄起 [0,FWD] 秒
function fwd(rows,bornMs,p0,hitAge,fwdSec){
  const rel=rows.filter(r=>!r.price_outlier&&Number(r.bnb_amount)>=0.002);
  if(!rel.length)return null;const P0=p0>0?p0:Number(rel[0].price_bnb);
  let hitCv=null;for(const r of rel){const a=(Date.parse(r.block_time)-bornMs)/1000;if(a>hitAge)break;hitCv=Number(r.price_bnb)/P0-1;}
  if(hitCv==null)return null;
  let hi=-1e9,tHi=null,loAll=1e9,loBefore=1e9,endCv=null;
  for(const r of rel){const a=(Date.parse(r.block_time)-bornMs)/1000;if(a<hitAge||a>hitAge+fwdSec)continue;const c=Number(r.price_bnb)/P0-1;if(c>hi){hi=c;tHi=a;}if(c<loAll)loAll=c;endCv=c;}
  if(hi===-1e9)return {up:null};
  for(const r of rel){const a=(Date.parse(r.block_time)-bornMs)/1000;if(a<hitAge||a>tHi)continue;const c=Number(r.price_bnb)/P0-1;if(c<loBefore)loBefore=c;}
  const rel2=c=>(1+c)/(1+hitCv)-1;
  // 粗略静态止盈止损：先到 tp 或 sl 即出，否则持有到窗末
  const sim=(tp,sl)=>{for(const r of rel){const a=(Date.parse(r.block_time)-bornMs)/1000;if(a<hitAge||a>hitAge+fwdSec)continue;const x=(1+Number(r.price_bnb)/P0)/(1+hitCv)-1;if(x>=tp)return tp;if(x<=sl)return sl;}return endCv==null?0:(1+endCv)/(1+hitCv)-1;};
  return {up:rel2(hi),loBefore:rel2(loBefore),lo:rel2(loAll),end:endCv==null?null:rel2(endCv),tUp:tHi-hitAge,simA:sim(0.5,-0.25),simB:sim(0.3,-0.2)};
}
const fwdNew=new Map(),fwdOld=new Map();
function getFwdNew(u,hitAge){const k=u.addr+'|'+hitAge;if(!fwdNew.has(k)){const rows=neo.ticksByToken.get(u.addr);const c=neo.createByAddr.get(u.addr);const p=c&&c.payload?c.payload:{};fwdNew.set(k,fwd(rows,u.bornMs,p.launchPriceBnb>0?p.launchPriceBnb:0,hitAge,1800));}return fwdNew.get(k);}
function getFwdOld(o,hitAge){const k=o.addr+'|'+hitAge;if(!fwdOld.has(k)){const m=memOld.get(o.addr);const p=m.token_meta.payload||{};fwdOld.set(k,fwd(byTok.get(o.addr),Date.parse(m.token_meta.blockTimeIso),p.launchPriceBnb>0?p.launchPriceBnb:0,hitAge,1800));}return fwdOld.get(k);}
const VERS=['PT118','PT126','PT128','PT133','PT134','CURRENT','V_ID2','V_ID2_BAND','V_ID2_BAND_SHAPE','V_ID2_BAND_SHAPE_WIN','V_PT133_NO_DENSITY','V_PT134_NO_DENSITY','V_CUR_NO_DENSITY'];
const med=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));if(!b.length)return NaN;return [...b].sort((x,y)=>x-y)[Math.floor(b.length/2)];};
const F=hours=>`每 24h ≈ ${(hours/24).toFixed(0)}`;
for(const [era,items] of [['新 3 天（≈73h）',U],['旧 w1003（48h）',oldAll]]){
  const isNew=era.startsWith('新');
  const mxOf=x=>isNew?((SN.get(x.addr)||{}).mx||0):x.mx;
  const G=items.filter(x=>mxOf(x)>=500);
  const R118=items.filter(x=>x.firstHit.PT118);
  console.log(`\n━━━━ ${era}：全体 ${items.length} 票，金狗(ticks 最高涨幅≥500%) ${G.length}；节奏人群 PT118 ${R118.length} 票 其中金狗 ${R118.filter(x=>mxOf(x)>=500).length}`);
  console.log('版本'.padEnd(24)+'命中 节奏内 金狗 金狗率 金狗召回 做市标签 首中龄 首中价 | 30分钟前向：中位  ≥+50% 先跌≥-30% 先跌≥-20% | 粗静态EV(tp50/sl-25) (tp30/sl-20)');
  for(const v of VERS){
    const hit=items.filter(x=>x.firstHit[v]);if(!hit.length){console.log(v.padEnd(24)+'   0');continue;}
    const inR=hit.filter(x=>x.firstHit.PT118).length,g=hit.filter(x=>mxOf(x)>=500).length;
    const mm=isNew?hit.filter(x=>mmNew.has(x.addr)).length:0;
    const fw=hit.map(x=>(isNew?getFwdNew(x,x.firstHit[v].age):getFwdOld(x,x.firstHit[v].age)));
    const ok=fw.filter(f=>f&&f.up!=null);
    const evA=ok.length?100*med(fw.map(f=>f&&f.simA)):NaN;
    console.log(v.padEnd(24)+String(hit.length).padStart(4)+String(inR).padStart(6)+String(g).padStart(5)+(100*g/hit.length).toFixed(0).padStart(6)+'%'+(100*g/Math.max(1,G.length)).toFixed(0).padStart(6)+'%'+String(mm).padStart(6)+med(hit.map(x=>x.firstHit[v].age)).toFixed(0).padStart(6)+'s'+'+'+med(hit.map(x=>x.firstHit[v].cv)).toFixed(0).padStart(5)+'% |'+(100*med(fw.map(f=>f&&f.up))).toFixed(0).padStart(7)+'%'+(100*ok.filter(f=>f.up>=0.5).length/ok.length).toFixed(0).padStart(7)+'%'+(100*ok.filter(f=>f.loBefore<=-0.3).length/ok.length).toFixed(0).padStart(9)+'%'+(100*ok.filter(f=>f.loBefore<=-0.2).length/ok.length).toFixed(0).padStart(9)+'% | 均值 '+evA.toFixed(0).padStart(5)+'% 中位 '+(100*med(fw.map(f=>f&&f.simA))).toFixed(0)+'% ('+(100*med(fw.map(f=>f&&f.simB))).toFixed(0)+'%)');
  }
}
