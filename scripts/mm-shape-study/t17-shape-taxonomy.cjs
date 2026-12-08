// 分析 17：新做市标签 29 + 形态相似 4 的新形态分类（按节奏键首达年龄与 60 秒活跃度）
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const lab=JSON.parse(fs.readFileSync(path.join(OUT,'replay-labels.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const members=L.readJsonlGz('members.jsonl.gz');
const sym=new Map(members.map(m=>[m.token_address,(m.token_meta.payload&&m.token_meta.payload.symbol)||'']));
const cls=(x,s)=>{const h=x.firstHit.PT118;const s50=s.ages[600];const n60=(s.ages[60]||{}).n||0;
  if(!h){ const first50=Object.keys(s.ages).map(Number).filter(A=>s.ages[A].cv!=null&&s.ages[A].cv>=50).sort((a,b)=>a-b)[0]; if(first50==null||first50>=600) return '④长沉寂后点火'; return '③全程稀疏台阶型'; }
  if(h.age<=10&&n60>=60) return '①密集捆绑型';
  if(h.age<=10) return '③全程稀疏台阶型';
  return '②前疏后密型';};
const med=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x));return b.length?b.sort((x,y)=>x-y)[Math.floor(b.length/2)]:NaN;};
const G={};
for(const x of lab.filter(q=>q.group==='NEW_MM'||q.group==='NEW_SHAPE')){const s=SN.get(x.addr);const k=cls(x,s);(G[k]=G[k]||[]).push({x,s,g:x.group});}
const g=(s,A,k)=>s&&s.ages[A]&&s.ages[A][k]!=null?s.ages[A][k]:null;
for(const k of Object.keys(G).sort()){
  const a=G[k];
  console.log(`\n${k}：${a.length} 张（做市标签 ${a.filter(z=>z.g==='NEW_MM').length}）| 中位：60s 笔数 ${med(a.map(z=>g(z.s,60,'n')))} 60s 价 +${med(a.map(z=>g(z.s,60,'cv'))).toFixed(0)}% 5 分钟 +${med(a.map(z=>g(z.s,300,'cv'))).toFixed(0)}% 30 分钟 +${med(a.map(z=>g(z.s,1800,'cv'))).toFixed(0)}% | 5 分钟距峰 ${med(a.map(z=>g(z.s,300,'ddPeak'))).toFixed(2)} | 节奏键首达 ${med(a.map(z=>z.x.firstHit.PT118&&z.x.firstHit.PT118.age)).toFixed(0)}s`);
  console.log('  '+a.map(z=>`${sym.get(z.x.addr)||z.x.addr.slice(0,8)}${z.g==='NEW_SHAPE'?'*':''}`).join(' / '));
}
