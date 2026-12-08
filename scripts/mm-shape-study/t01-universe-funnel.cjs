// 分析 1：新数据区全量 token 上各版本做市判据的命中漏斗 + 结局
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const S=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'shape-new.json'))).map(f=>[f.addr,f]));
const members=L.readJsonlGz('members.jsonl.gz').filter(m=>m.collection_id.startsWith('afd3c34f'));
const col=new Map(members.map(m=>[m.token_address,m.note||'']));
const EXC=new Set(['wash','high_mcap_wash','pump_dump']);
const isG=(u,s)=>u.mx!=null&&u.mx>=500&&!EXC.has(u.cat);
const med=a=>{if(!a.length)return null;const b=[...a].sort((x,y)=>x-y);return b[Math.floor(b.length/2)];};
console.log('universe tokens (>=8 ticks)',U.length,'golden(mx>=500, cat not excluded)',U.filter(u=>isG(u)).length,'in golden68 coll',U.filter(u=>col.has(u.addr)).length);
const win=u=>u.bornMs<Date.parse('2026-12-06T15:19:14Z')?'w1':'w2';
const vers=['PT69','PT118','PT121','PT126','PT127','PT128','PT129','PT133','PT134','CURRENT'];
for(const v of vers){
  const hit=U.filter(u=>u.firstHit[v]);
  const g=hit.filter(u=>isG(u)),inc=hit.filter(u=>col.has(u.addr)),mm=hit.filter(u=>/做市/.test(col.get(u.addr)||''));
  const w1=hit.filter(u=>win(u)==='w1').length,w2=hit.length-w1;
  const ages=hit.map(u=>u.firstHit[v].age),cvs=hit.map(u=>u.firstHit[v].cv).filter(x=>x!=null);
  console.log(`${v.padEnd(8)} 命中 ${String(hit.length).padStart(4)}（w1 ${w1} / w2 ${w2}）金狗 ${String(g.length).padStart(3)} 集合68内 ${String(inc.length).padStart(2)} 其中做市标签 ${String(mm.length).padStart(2)} | 首中年龄 中位 ${med(ages)}s（p90 ${[...ages].sort((a,b)=>a-b)[Math.floor(ages.length*0.9)]}） 首中 curVs 中位 ${med(cvs)}%`);
}
// CURRENT 命中的票明细
console.log('\nCURRENT（现行判据）命中票：');
for(const u of U.filter(u=>u.firstHit.CURRENT)){const s=S.get(u.addr);console.log(' ',u.addr.slice(0,10),win(u),'age',u.firstHit.CURRENT.age,'cv',u.firstHit.CURRENT.cv,'ticks',u.nTicks,'mx',u.mx,'cat',u.cat,'| note:',(col.get(u.addr)||'').slice(0,40));}
// PT133 命中但 CURRENT 未命中
console.log('\nPT133 命中而 CURRENT 未命中：');
for(const u of U.filter(u=>u.firstHit.PT133&&!u.firstHit.CURRENT)){console.log(' ',u.addr.slice(0,10),win(u),'age',u.firstHit.PT133.age,'cv',u.firstHit.PT133.cv,'mx',u.mx,'cat',u.cat,'| PT134',u.firstHit.PT134?u.firstHit.PT134.age:'—','| note:',(col.get(u.addr)||'').slice(0,40));}
