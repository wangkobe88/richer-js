// 分析 12：「机器钱包对」特征筛选——首 N 秒内等额同块钱包对（去重对数 eqPairN / 块数 eqBlkN）→ 金狗率与前向
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const SN=JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json')));
const members=L.readJsonlGz('members.jsonl.gz');
const noteNew=new Map(members.filter(m=>m.collection_id.startsWith('afd3c34f')).map(m=>[m.token_address,m.note||'']));
const mmNew=new Set([...noteNew.entries()].filter(([a,n])=>/做市/.test(n)).map(([a])=>a));
const shapeLike=new Set(['0x1e655ebf97a4b8077baa82a4e560fd4031ab7777','0x5e2d4b9ad7282558364220369320cab425a07777','0x659e7ea146b430c79306158302a26ee3c62a7777','0xfb637553b4bd25632d58f45553b8cce4d2d37777']);
const isG=f=>f.mx!=null&&f.mx>=500;
const win=f=>f.bornMs<Date.parse('2026-12-06T15:19:14Z')?'w1':'w2';
const AGES=(process.argv[2]||'10,20,30,60,120,300').split(',').map(Number);
const C=(name,fn)=>({name,fn});
const CONDS=[];
for(const k of [3,5,8,12,20])CONDS.push(C(`eqPairN>=${k}`,s=>s.eqPairN>=k));
for(const k of [3,6,10,15])CONDS.push(C(`eqBlkN>=${k}`,s=>s.eqBlkN>=k));
for(const k of [8,15,25])CONDS.push(C(`对照：多钱包块数>=${k}（不等额）`,s=>s.multi2BlkN>=k));
CONDS.push(C('eqBlkN>=10（对照已含）',s=>s.eqBlkN>=10));
CONDS.push(C('eqBlkN>=10 ∧ eqPairN>=8',s=>s.eqBlkN>=10&&s.eqPairN>=8));
CONDS.push(C('eqBlkN>=10 ∧ cv>=50',s=>s.eqBlkN>=10&&s.cv>=50));
CONDS.push(C('eqBlkN>=10 ∧ cv<=150',s=>s.eqBlkN>=10&&s.cv<=150));
CONDS.push(C('eqPairN>=8 ∧ cv>=50',s=>s.eqPairN>=8&&s.cv>=50));
CONDS.push(C('eqPairN>=12 ∧ cv>=50',s=>s.eqPairN>=12&&s.cv>=50));
CONDS.push(C('eqPairN>=8 ∧ hold(peak>=100,dd>=-0.2)',s=>s.eqPairN>=8&&s.peak>=100&&s.ddPeak>=-0.2));
CONDS.push(C('eqPairN>=12 ∧ hold(peak>=100,dd>=-0.2)',s=>s.eqPairN>=12&&s.peak>=100&&s.ddPeak>=-0.2));
CONDS.push(C('eqPairN>=20 ∧ hold(peak>=100,dd>=-0.2)',s=>s.eqPairN>=20&&s.peak>=100&&s.ddPeak>=-0.2));
CONDS.push(C('eqPairN>=12 ∧ hold ∧ cv<=300',s=>s.eqPairN>=12&&s.peak>=100&&s.ddPeak>=-0.2&&s.cv<=300));
CONDS.push(C('eqPairN>=12 ∧ hold ∧ sellBuy<=0.6',s=>s.eqPairN>=12&&s.peak>=100&&s.ddPeak>=-0.2&&s.sellBuy!=null&&s.sellBuy<=0.6));
const med=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));return b.length?[...b].sort((x,y)=>x-y)[Math.floor(b.length/2)]:NaN;};
const mean=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));return b.length?b.reduce((s,x)=>s+x,0)/b.length:NaN;};
const pct=x=>Number.isNaN(x)?'  —':(100*x).toFixed(0).padStart(4)+'%';
for(const A of AGES){
  const base=SN.filter(f=>f.ages[A]&&f.ages[A].cv!=null&&f.ages[A].fwdUp!=null);
  const G=base.filter(isG);
  console.log(`\n━━ 年龄 ${A}s：基线 ${base.length} 票，金狗 ${G.length}（${(100*G.length/base.length).toFixed(1)}%）翻倍率 ${(100*base.filter(f=>f.ages[A].fwdUp>=1).length/base.length).toFixed(1)}%`);
  console.log('条件'.padEnd(36)+'命中 /天 金狗 金狗率 召回 做市标 形态似 现价中位 | 30m前向 中位 ≥+50% 先跌≥-30% | w1/w2');
  for(const c of CONDS){
    const hit=base.filter(f=>c.fn(f.ages[A]));if(!hit.length){console.log(c.name.padEnd(36)+'   0');continue;}
    const g=hit.filter(isG).length,mm=hit.filter(f=>mmNew.has(f.addr)).length,sl=hit.filter(f=>shapeLike.has(f.addr)).length;
    const fw=hit.map(f=>f.ages[A]);
    const w1=hit.filter(f=>win(f)==='w1').length;
    console.log(c.name.padEnd(36)+String(hit.length).padStart(4)+(hit.length/73*24).toFixed(0).padStart(5)+String(g).padStart(5)+pct(g/hit.length).padStart(6)+pct(g/Math.max(1,G.length)).padStart(5)+String(mm).padStart(6)+String(sl).padStart(6)+med(fw.map(s=>s.cv)).toFixed(0).padStart(8)+'% |'+pct(med(fw.map(s=>s.fwdUp))).padStart(9)+pct(fw.filter(s=>s.fwdUp>=0.5).length/fw.length).padStart(8)+pct(fw.filter(s=>s.fwdLoBefore!=null&&s.fwdLoBefore<=-0.3).length/fw.length).padStart(9)+' | '+w1+'/'+(hit.length-w1));
  }
}
