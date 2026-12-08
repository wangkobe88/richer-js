// 分析 2：按原子子句归因——每组票里「全史从未成立」的子句计数（硬阻断）+ 首真年龄分布
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const R=require('./replay-lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const lab=JSON.parse(fs.readFileSync(path.join(OUT,'replay-labels.json')));
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const members=L.readJsonlGz('members.jsonl.gz').filter(m=>m.collection_id.startsWith('afd3c34f'));
const col=new Map(members.map(m=>[m.token_address,m.note||'']));
const EXC=new Set(['wash','high_mcap_wash','pump_dump']);
const groups={
  '旧·做市(23)':lab.filter(x=>x.group==='OLD_MM'),
  '新·做市标签(29)':lab.filter(x=>x.group==='NEW_MM'),
  '新·形态相似(4)':lab.filter(x=>x.group==='NEW_SHAPE'),
  '新·其它金狗(33)':lab.filter(x=>x.group==='NEW_OTHER'),
};
const atoms=R.MM_ATOMS.map(a=>a[0]);
const q=(a,p)=>{if(!a.length)return '—';const b=[...a].sort((x,y)=>x-y);return b[Math.floor(b.length*p)].toFixed(0);};
for(const [g,arr] of Object.entries(groups)){
  console.log(`\n━━ ${g} n=${arr.length}：原子子句「全史从未成立」票数 | 首真年龄 p25/p50/p75（成立的票里）`);
  for(const a of atoms){
    const never=arr.filter(x=>x.atomFirst[a]==null).length;
    const ages=arr.filter(x=>x.atomFirst[a]!=null).map(x=>x.atomFirst[a]);
    console.log(`  ${a.padEnd(11)} 从未成立 ${String(never).padStart(2)}/${arr.length} | 首真龄 ${q(ages,0.25)}/${q(ages,0.5)}/${q(ages,0.75)} s`);
  }
  const gap=arr.filter(x=>x.atomFirst.gap16==null).length,tps=arr.filter(x=>x.atomFirst.tps==null).length;
  console.log(`  节奏核：tps 从未成立 ${tps}，gap16 从未成立 ${gap}，两者皆从未成立 ${arr.filter(x=>x.atomFirst.tps==null&&x.atomFirst.gap16==null).length}`);
}
// 新数据区全部金狗（按 profile）：同样归因
const isG=u=>u.mx!=null&&u.mx>=500&&!EXC.has(u.cat);
const G=U.filter(isG);
console.log(`\n━━ 新数据区全部金狗（profile mx>=500）n=${G.length}：原子子句「全史从未成立」票数`);
for(const a of atoms){const never=G.filter(x=>x.atomFirst[a]==null).length;const ages=G.filter(x=>x.atomFirst[a]!=null).map(x=>x.atomFirst[a]);console.log(`  ${a.padEnd(11)} 从未成立 ${String(never).padStart(2)}/${G.length} | 首真龄 ${q(ages,0.25)}/${q(ages,0.5)}/${q(ages,0.75)} s`);}
// 最接近点（全史）仍不成立的子句频次：新做市 29
for(const [g,arr] of [['新·做市标签(29)',groups['新·做市标签(29)']],['旧·做市(23)',groups['旧·做市(23)']]]){
  const cnt={};
  for(const x of arr){const b=(U.find(u=>u.addr===x.addr)||{}).bestAll;if(!b)continue;for(const f of b.fail)cnt[f]=(cnt[f]||0)+1;}
  console.log(`\n${g} 最接近点（全史）仍不成立的子句频次：`,Object.entries(cnt).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${k}=${v}`).join(' '));
}
