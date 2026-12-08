// 分析 5：按年龄快照的候选条件筛选（新数据区全量）——当时可见条件 → 之后 30 分钟结局
// 结局标签（与分类/涨幅表无关，纯前向）：fwdUp=自快照起 30 分钟内最高价/当时价−1；SUCCESS=fwdUp≥1（翻倍）； fwdLoBefore=到最高之前的最大回撤
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const SN=JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json')));
const members=L.readJsonlGz('members.jsonl.gz');
const noteNew=new Map(members.filter(m=>m.collection_id.startsWith('afd3c34f')).map(m=>[m.token_address,m.note||'']));
const EXC=new Set(['wash','high_mcap_wash','pump_dump']);
const isG=f=>f.mxProfile!=null&&f.mxProfile>=500&&!EXC.has(f.cat);
const win=f=>f.bornMs<Date.parse('2026-12-06T15:19:14Z')?'w1':'w2';
const AGES=[10,20,30,60];
const cond=(name,fn)=>({name,fn});
const CONDS=[];
for(const cv of [30,50,80,100])CONDS.push(cond(`cv>=${cv}`,s=>s.cv!=null&&s.cv>=cv));
for(const b of [1.5,2.5,4])CONDS.push(cond(`buyBnb>=${b}`,s=>s.buyBnb>=b));
for(const sb of [0.15,0.3])CONDS.push(cond(`sellBuy<=${sb}`,s=>s.sellBuy!=null&&s.sellBuy<=sb));
for(const m of [0.5,0.6,0.7])CONDS.push(cond(`multi2Share>=${m}`,s=>s.multi2BlkShare!=null&&s.multi2BlkShare>=m));
for(const e of [1,2])CONDS.push(cond(`eqBlkN>=${e}`,s=>s.eqBlkN>=e));
for(const b of [3,5,8])CONDS.push(cond(`botN>=${b}`,s=>s.botN!=null&&s.botN>=b));
for(const w of [1.8,2.0])CONDS.push(cond(`wPerBlk>=${w}`,s=>s.wPerBlk!=null&&s.wPerBlk>=w));
for(const n of [12,20,30])CONDS.push(cond(`n>=${n}`,s=>s.n>=n));
CONDS.push(cond('cv>=50∧buyBnb>=2.5',s=>s.cv>=50&&s.buyBnb>=2.5));
CONDS.push(cond('cv>=50∧buyBnb>=2.5∧sellBuy<=0.15',s=>s.cv>=50&&s.buyBnb>=2.5&&s.sellBuy!=null&&s.sellBuy<=0.15));
CONDS.push(cond('cv>=50∧multi2>=0.6',s=>s.cv>=50&&s.multi2BlkShare>=0.6));
CONDS.push(cond('cv>=80∧multi2>=0.6∧eqBlkN>=1',s=>s.cv>=80&&s.multi2BlkShare>=0.6&&s.eqBlkN>=1));
CONDS.push(cond('cv>=80∧eqBlkN>=1',s=>s.cv>=80&&s.eqBlkN>=1));
CONDS.push(cond('cv>=80∧botN>=5',s=>s.cv>=80&&s.botN>=5));
const med=a=>{const b=a.filter(x=>x!=null).sort((x,y)=>x-y);return b.length?b[Math.floor(b.length/2)]:null;};
for(const A of AGES){
  const base=SN.filter(f=>f.ages[A]&&f.ages[A].cv!=null&&f.ages[A].fwdUp!=null);
  const g=base.filter(isG);
  console.log(`\n━━ 年龄 ${A}s：基线 ${base.length} 票（有可靠价+前向数据）金狗 ${g.length}（${(100*g.length/base.length).toFixed(1)}%）翻倍率 ${(100*base.filter(f=>f.ages[A].fwdUp>=1).length/base.length).toFixed(1)}%`);
  console.log('条件'.padEnd(34)+'命中  金狗  金狗率  召回   翻倍率  fwdUp中位  回撤<=-30%占比  w1/w2');
  for(const c of CONDS){
    const hit=base.filter(f=>c.fn(f.ages[A]));
    if(!hit.length){console.log(c.name.padEnd(34)+'   0');continue;}
    const gh=hit.filter(isG).length,succ=hit.filter(f=>f.ages[A].fwdUp>=1).length,dd=hit.filter(f=>f.ages[A].fwdLoBefore!=null&&f.ages[A].fwdLoBefore<=-0.3).length;
    const w1=hit.filter(f=>win(f)==='w1').length;
    console.log(c.name.padEnd(34)+String(hit.length).padStart(4)+String(gh).padStart(5)+(100*gh/hit.length).toFixed(0).padStart(6)+'%'+(100*gh/Math.max(1,g.length)).toFixed(0).padStart(5)+'%'+(100*succ/hit.length).toFixed(0).padStart(7)+'%'+med(hit.map(f=>f.ages[A].fwdUp)).toFixed(2).padStart(10)+(100*dd/hit.length).toFixed(0).padStart(13)+'%'+String(w1).padStart(6)+'/'+(hit.length-w1));
  }
}
