// 分析 15：节奏人群（PT118 曾成立）内的版本/变体漏斗——新 3 天 vs 旧 w1003（同口径：ticks 自算最高涨幅≥500% 为金狗）
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const old=JSON.parse(fs.readFileSync(path.join(OUT,'old-p20fire-replay.json')));
const newR=U.filter(u=>u.firstHit.PT118).map(u=>({addr:u.addr,firstHit:u.firstHit,mx:(SN.get(u.addr)||{}).mx||-1e9}));
const oldR=old.filter(x=>x.firstHit.PT118);
const VERS=['PT118','PT121','PT126','PT128','PT133','PT134','CURRENT','V_ID2','V_ID2_BAND','V_ID2_BAND_SHAPE','V_ID2_BAND_SHAPE_WIN','V_PT133_NO_DENSITY','V_PT134_NO_DENSITY','V_CUR_NO_DENSITY'];
const med=a=>{if(!a.length)return '—';const b=[...a].sort((x,y)=>x-y);return b[Math.floor(b.length/2)];};
for(const [name,set] of [['新 3 天 节奏人群',newR],['旧 w1003 节奏人群',oldR]]){
  const G=set.filter(x=>x.mx>=500).length;
  console.log(`\n━━ ${name}：${set.length} 票，金狗 ${G}（${(100*G/set.length).toFixed(1)}%）`);
  console.log('版本/变体'.padEnd(26)+'命中 占比  金狗 金狗率 召回  首中龄中位 首中价中位');
  for(const v of VERS){const h=set.filter(x=>x.firstHit[v]);const g=h.filter(x=>x.mx>=500).length;
    console.log(v.padEnd(26)+String(h.length).padStart(4)+(100*h.length/set.length).toFixed(0).padStart(5)+'%'+String(g).padStart(5)+(100*g/Math.max(1,h.length)).toFixed(0).padStart(6)+'%'+(100*g/Math.max(1,G)).toFixed(0).padStart(5)+'%'+String(med(h.map(x=>x.firstHit[v].age))).padStart(9)+'s'+'+'+String(med(h.map(x=>x.firstHit[v].cv))).padStart(7)+'%');}
}
