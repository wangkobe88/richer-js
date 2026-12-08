// 分析 11：「控盘持有型」候选条件——命中/金狗率/首中价 + 首中后 30 分钟前向（静态；非引擎 PnL）
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const H=JSON.parse(fs.readFileSync(path.join(OUT,'hold-cands.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const U=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json'))).map(u=>[u.addr,u]));
const mxOf=a=>((SN.get(a)||{}).mx)||-1e9;
const isG=a=>mxOf(a)>=500;
const names=[...new Set(H.new.flatMap(x=>Object.keys(x.hits)))];
const med=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));return b.length?[...b].sort((x,y)=>x-y)[Math.floor(b.length/2)]:NaN;};
const mean=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));return b.length?b.reduce((s,x)=>s+x,0)/b.length:NaN;};
const pct=x=>Number.isNaN(x)?'  —':(100*x).toFixed(0).padStart(4)+'%';
console.log('【新数据区 3 天（≈73h），全量 ≥8 笔 '+H.new.length+' 票；ticks 最高涨幅≥500% 的金狗 '+H.new.filter(x=>isG(x.addr)).length+'；做市标签 '+H.new.filter(x=>x.mm).length+'；形态相似 '+H.new.filter(x=>x.shapeLike).length+'】');
console.log('候选'.padEnd(24)+'命中 /天  金狗 金狗率 召回 做市标 形态似 首中龄 首中价 与现行命中重叠 | 前向30m: 中位 ≥+50% 先跌≥-30% | 静态EV均/中位 tp50sl-25  tp30sl-20  tp100sl-30');
for(const n of names){
  const hit=H.new.filter(x=>x.hits[n]);if(!hit.length){console.log(n.padEnd(24)+'   0');continue;}
  const g=hit.filter(x=>isG(x.addr)).length,mm=hit.filter(x=>x.mm).length,sl=hit.filter(x=>x.shapeLike).length;
  const fw=hit.map(x=>x.hits[n].fwd).filter(f=>f);
  const ov=hit.filter(x=>U.get(x.addr)&&U.get(x.addr).firstHit.V_ID2_BAND_SHAPE).length;
  console.log(n.padEnd(24)+String(hit.length).padStart(4)+(hit.length/73*24).toFixed(0).padStart(5)+String(g).padStart(5)+pct(g/hit.length).padStart(6)+pct(g/H.new.filter(x=>isG(x.addr)).length).padStart(5)+String(mm).padStart(6)+String(sl).padStart(6)+med(hit.map(x=>x.hits[n].age)).toFixed(0).padStart(7)+'s'+'+'+med(hit.map(x=>x.hits[n].cvFloor)).toFixed(0).padStart(6)+'%'+String(ov).padStart(8)+' |'+pct(med(fw.map(f=>f.up))).padStart(9)+pct(fw.filter(f=>f.up>=0.5).length/fw.length).padStart(8)+pct(fw.filter(f=>f.loBefore<=-0.3).length/fw.length).padStart(9)+' | '+pct(mean(fw.map(f=>f.simA)))+'/'+pct(med(fw.map(f=>f.simA)))+'  '+pct(mean(fw.map(f=>f.simB)))+'/'+pct(med(fw.map(f=>f.simB)))+'  '+pct(mean(fw.map(f=>f.simC)))+'/'+pct(med(fw.map(f=>f.simC))));
}
console.log('\n【旧时代对照】a8414632 大金狗 145 票（做市痕迹 23）｜42c55a58 p20 fire 433 票（其中 ticks 最高涨幅≥500% 的见下）');
const oldA=H.old.filter(x=>x.collection==='a8414632'),oldMM=oldA.filter(x=>/做市痕迹/.test(x.note)&&!['0x4cc0027587bfdaf69520224ba43a02b3a5057777','0xf5115dcfad4a2753cfb0f7ef7b1e9f0a40a27777','0xf3c5a7d1840b650246299d4bdcfe3f277f667777'].includes(x.addr));
const oldB=H.old.filter(x=>x.collection==='42c55a58');const oldBG=new Set(JSON.parse(fs.readFileSync(path.join(OUT,'old-p20fire-replay.json'))).filter(x=>x.mx>=500).map(x=>x.addr));
console.log('候选'.padEnd(24)+'大金狗145命中  做市23命中 | p20fire433命中 其中金狗 金狗率 | 首中龄 首中价 | 前向30m中位 ≥+50% 先跌≥-30%');
for(const n of names){
  const a=oldA.filter(x=>x.hits[n]),m=oldMM.filter(x=>x.hits[n]),b=oldB.filter(x=>x.hits[n]);
  const fw=b.map(x=>x.hits[n].fwd).filter(f=>f);
  console.log(n.padEnd(24)+String(a.length).padStart(6)+String(m.length).padStart(10)+' |'+String(b.length).padStart(8)+String(b.filter(x=>oldBG.has(x.addr)).length).padStart(8)+pct(b.filter(x=>oldBG.has(x.addr)).length/Math.max(1,b.length)).padStart(7)+' |'+med(b.map(x=>x.hits[n].age)).toFixed(0).padStart(7)+'s'+'+'+med(b.map(x=>x.hits[n].cvFloor)).toFixed(0).padStart(6)+'% |'+pct(med(fw.map(f=>f.up))).padStart(9)+pct(fw.filter(f=>f.up>=0.5).length/Math.max(1,fw.length)).padStart(8)+pct(fw.filter(f=>f.loBefore<=-0.3).length/Math.max(1,fw.length)).padStart(9));
}
