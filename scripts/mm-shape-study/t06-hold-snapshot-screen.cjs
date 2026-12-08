// 分析 6：「不砸」持有期条件筛选——年龄快照上的 峰值∧回撤∧其它 → 之后 30 分钟结局（新数据区全量）
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const SN=JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json')));
const members=L.readJsonlGz('members.jsonl.gz');
const noteNew=new Map(members.filter(m=>m.collection_id.startsWith('afd3c34f')).map(m=>[m.token_address,m.note||'']));
const EXC=new Set(['wash','high_mcap_wash','pump_dump']);
const isG=f=>f.mxProfile!=null&&f.mxProfile>=500&&!EXC.has(f.cat);
const isMM=f=>/做市/.test(noteNew.get(f.addr)||'');
const win=f=>f.bornMs<Date.parse('2026-12-06T15:19:14Z')?'w1':'w2';
const AGES=(process.argv[2]||'60,120,180,300,600,1200,1800').split(',').map(Number);
const P=Number(process.argv[3]||100), D=Number(process.argv[4]||0.10);
const C=(name,fn)=>({name,fn});
const CONDS=[
 C(`peak>=${P}`,s=>s.peak!=null&&s.peak>=P),
 C(`peak>=${P}∧dd>=-${D}`,s=>s.peak!=null&&s.peak>=P&&s.ddPeak!=null&&s.ddPeak>=-D),
 C(`peak>=${P}∧dd>=-${D}∧cv>=${P/2}`,s=>s.peak!=null&&s.peak>=P&&s.ddPeak>=-D&&s.cv>=P/2),
 C(`peak>=${P}∧dd>=-${D}∧sellBuy<=0.7`,s=>s.peak>=P&&s.ddPeak>=-D&&s.sellBuy!=null&&s.sellBuy<=0.7),
 C(`peak>=${P}∧dd>=-${D}∧eqBlkN>=3`,s=>s.peak>=P&&s.ddPeak>=-D&&s.eqBlkN>=3),
 C(`peak>=${P}∧dd>=-${D}∧eqBlkN>=8`,s=>s.peak>=P&&s.ddPeak>=-D&&s.eqBlkN>=8),
 C(`peak>=${P}∧dd>=-${D}∧repeat>=0.1`,s=>s.peak>=P&&s.ddPeak>=-D&&s.repeatBnbShare>=0.1),
 C(`peak>=${P}∧dd>=-${D}∧botN>=20`,s=>s.peak>=P&&s.ddPeak>=-D&&s.botN>=20),
 C(`peak>=${P}∧dd>=-0.2`,s=>s.peak>=P&&s.ddPeak>=-0.2),
 C(`peak>=${P}∧dd>=-0.3`,s=>s.peak>=P&&s.ddPeak>=-0.3),
 C(`peak>=200∧dd>=-${D}`,s=>s.peak>=200&&s.ddPeak>=-D),
 C(`peak>=50∧dd>=-${D}`,s=>s.peak>=50&&s.ddPeak>=-D),
 C(`peak>=${P}∧dd<-${D}`,s=>s.peak>=P&&s.ddPeak<-D),
];
const med=a=>{const b=a.filter(x=>x!=null).sort((x,y)=>x-y);return b.length?b[Math.floor(b.length/2)]:null;};
for(const A of AGES){
  const base=SN.filter(f=>f.ages[A]&&f.ages[A].cv!=null&&f.ages[A].fwdUp!=null);
  const g=base.filter(isG);
  console.log(`\n━━ 年龄 ${A}s：基线 ${base.length} 票 金狗 ${g.length}（${(100*g.length/base.length).toFixed(1)}%）做市标签 ${base.filter(isMM).length} 翻倍率 ${(100*base.filter(f=>f.ages[A].fwdUp>=1).length/base.length).toFixed(1)}% 现价中位 ${med(base.map(f=>f.ages[A].cv)).toFixed(0)}%`);
  console.log('条件'.padEnd(40)+'命中  金狗 做市标 金狗率 召回  翻倍率 +50%率 fwdUp中位 回撤<=-20% 现价中位 w1/w2');
  for(const c of CONDS){
    const hit=base.filter(f=>c.fn(f.ages[A]));
    if(!hit.length){console.log(c.name.padEnd(40)+'   0');continue;}
    const gh=hit.filter(isG).length,mm=hit.filter(isMM).length,succ=hit.filter(f=>f.ages[A].fwdUp>=1).length,s50=hit.filter(f=>f.ages[A].fwdUp>=0.5).length,dd=hit.filter(f=>f.ages[A].fwdLoBefore!=null&&f.ages[A].fwdLoBefore<=-0.2).length;
    const w1=hit.filter(f=>win(f)==='w1').length;
    console.log(c.name.padEnd(40)+String(hit.length).padStart(4)+String(gh).padStart(5)+String(mm).padStart(6)+(100*gh/hit.length).toFixed(0).padStart(6)+'%'+(100*gh/Math.max(1,g.length)).toFixed(0).padStart(5)+'%'+(100*succ/hit.length).toFixed(0).padStart(7)+'%'+(100*s50/hit.length).toFixed(0).padStart(7)+'%'+med(hit.map(f=>f.ages[A].fwdUp)).toFixed(2).padStart(10)+(100*dd/hit.length).toFixed(0).padStart(11)+'%'+med(hit.map(f=>f.ages[A].cv)).toFixed(0).padStart(9)+String(w1).padStart(5)+'/'+(hit.length-w1));
  }
}
