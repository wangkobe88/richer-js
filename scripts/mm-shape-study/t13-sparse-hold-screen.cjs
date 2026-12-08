// 分析 13：「慢发育控盘型」(S2) 候选——持有(不砸) ∧ 低活跃(稀疏) 在 3~30 分钟年龄的筛选
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const SN=JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json')));
const members=L.readJsonlGz('members.jsonl.gz');
const noteNew=new Map(members.filter(m=>m.collection_id.startsWith('afd3c34f')).map(m=>[m.token_address,m.note||'']));
const mmNew=new Set([...noteNew.entries()].filter(([a,n])=>/做市/.test(n)).map(([a])=>a));
const shapeLike=new Set(['0x1e655ebf97a4b8077baa82a4e560fd4031ab7777','0x5e2d4b9ad7282558364220369320cab425a07777','0x659e7ea146b430c79306158302a26ee3c62a7777','0xfb637553b4bd25632d58f45553b8cce4d2d37777']);
const isG=f=>f.mx!=null&&f.mx>=500;
const AGES=(process.argv[2]||'120,180,300,600,1200').split(',').map(Number);
const C=(name,fn)=>({name,fn});
const CONDS=[
 C('hold: peak>=50 ∧ dd>=-0.2',s=>s.peak>=50&&s.ddPeak>=-0.2),
 C('hold ∧ 稀疏 n<=150',s=>s.peak>=50&&s.ddPeak>=-0.2&&s.n<=150),
 C('hold ∧ 稀疏 n<=100',s=>s.peak>=50&&s.ddPeak>=-0.2&&s.n<=100),
 C('hold ∧ 稀疏 n<=60',s=>s.peak>=50&&s.ddPeak>=-0.2&&s.n<=60),
 C('hold ∧ 稀疏 n<=100 ∧ cv>=50',s=>s.peak>=50&&s.ddPeak>=-0.2&&s.n<=100&&s.cv>=50),
 C('hold ∧ 稀疏 n<=100 ∧ 卖买比<=0.5',s=>s.peak>=50&&s.ddPeak>=-0.2&&s.n<=100&&s.sellBuy!=null&&s.sellBuy<=0.5),
 C('hold ∧ 稀疏 n<=100 ∧ botN>=8',s=>s.peak>=50&&s.ddPeak>=-0.2&&s.n<=100&&s.botN>=8),
 C('hold ∧ 稀疏 n<=100 ∧ 复买>=0.1',s=>s.peak>=50&&s.ddPeak>=-0.2&&s.n<=100&&s.repeatBnbShare>=0.1),
 C('对照：不持有 peak>=50 ∧ dd<-0.2',s=>s.peak>=50&&s.ddPeak<-0.2),
];
const med=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));return b.length?[...b].sort((x,y)=>x-y)[Math.floor(b.length/2)]:NaN;};
const mean=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));return b.length?b.reduce((s,x)=>s+x,0)/b.length:NaN;};
const pct=x=>Number.isNaN(x)?'  —':(100*x).toFixed(0).padStart(4)+'%';
for(const A of AGES){
  const base=SN.filter(f=>f.ages[A]&&f.ages[A].cv!=null&&f.ages[A].fwdUp!=null);
  const G=base.filter(isG);
  console.log(`\n━━ 年龄 ${A}s：基线 ${base.length} 票，金狗 ${G.length}（${(100*G.length/base.length).toFixed(1)}%）`);
  console.log('条件'.padEnd(36)+'命中 /天 金狗 金狗率 召回 做市标 形态似 现价中位 笔数中位 | 30m前向 中位 ≥+50% ≥+100% 先跌≥-30% | 静态EV均/中位 tp50sl-25');
  for(const c of CONDS){
    const hit=base.filter(f=>c.fn(f.ages[A]));if(!hit.length){console.log(c.name.padEnd(36)+'   0');continue;}
    const g=hit.filter(isG).length,mm=hit.filter(f=>mmNew.has(f.addr)).length,sl=hit.filter(f=>shapeLike.has(f.addr)).length;
    const fw=hit.map(f=>f.ages[A]);
    console.log(c.name.padEnd(36)+String(hit.length).padStart(4)+(hit.length/73*24).toFixed(0).padStart(5)+String(g).padStart(5)+pct(g/hit.length).padStart(6)+pct(g/Math.max(1,G.length)).padStart(5)+String(mm).padStart(6)+String(sl).padStart(6)+med(fw.map(s=>s.cv)).toFixed(0).padStart(8)+'%'+med(fw.map(s=>s.n)).toFixed(0).padStart(8)+' |'+pct(med(fw.map(s=>s.fwdUp))).padStart(9)+pct(fw.filter(s=>s.fwdUp>=0.5).length/fw.length).padStart(8)+pct(fw.filter(s=>s.fwdUp>=1).length/fw.length).padStart(8)+pct(fw.filter(s=>s.fwdLoBefore!=null&&s.fwdLoBefore<=-0.3).length/fw.length).padStart(9)+' |');
  }
}
