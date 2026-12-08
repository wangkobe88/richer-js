// 分析 14：逐票归因表（新做市标签 29 + 形态相似 4 + 旧做市 23）——在哪一版判据被丢掉、被哪个子句挡住
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const R=require('./replay-lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const lab=JSON.parse(fs.readFileSync(path.join(OUT,'replay-labels.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const members=L.readJsonlGz('members.jsonl.gz');
const sym=new Map(members.map(m=>[m.token_address,(m.token_meta.payload&&m.token_meta.payload.symbol)||'']));
const V=['PT118','PT121','PT126','PT127','PT128','PT129','PT130','PT131','PT132','PT133','PT134','CURRENT'];
function lostAt(x){ if(!x.firstHit.PT118) return 'PT118'; for(let i=1;i<V.length;i++){ if(x.firstHit[V[i-1]] && !x.firstHit[V[i]]) return V[i]; } return null; }
function valsAt(x,ver){ const h=x.firstHit[ver]; if(!h||!x.ser||h.evalIdx==null) return null; return x.ser.vals[h.evalIdx]; }
const VI=i=>R.VAL_KEYS.indexOf(i);
function blocker(x){
  const at=lostAt(x); const a=x.atomFirst;
  if(at==null) return '现行判据命中';
  if(at==='PT118'){ if(a.tps==null&&a.gap64==null) return '全程稀疏：tps 与 块间隔 都不达标'; if(a.tps==null) return 'tps 全程 <1.5'; if(a.gap64==null) return '块间隔占比全程 <85'; return 'tps 与 块间隔 不同时成立'; }
  if(at==='PT121'){ if(a['actGe2.5']==null) return '近10s成交额 <2.5B'; return '量与节奏键时间错位'; }
  if(at==='PT126'){ if(a.density50==null) return '捆绑密度(≥3钱包/大单≥0.3B) 全程 <50'; if(a.gap16==null) return '近期块间隔占比 <85'; return 'gap16 与 捆绑密度 时间错位'; }
  const v=valsAt(x,{PT127:'PT126',PT128:'PT127',PT129:'PT128',PT130:'PT129',PT131:'PT130',PT132:'PT131',PT133:'PT132',PT134:'PT133',CURRENT:'PT134'}[at]);
  if(at==='PT127'){ return (a.lbc==null?'开盘捆绑簇占比 >40':'')+((v&&v[VI('currentVsLaunchPct')]!=null&&v[VI('currentVsLaunchPct')]>600)||(a.cvLe600==null)?(a.lbc==null?'; ':'')+'价格 >600%':''); }
  if(at==='PT128') return '价格 <80%（按 +80% 线时已出早熟窗）';
  if(at==='PT129'){ const r=[]; if(v&&v[VI('firstBlockBuyShare')]>=0.25) r.push('首块买入占比 ≥0.25'); if(v&&v[VI('bundleBlockDensityPct')]<55) r.push('捆绑密度 <55'); return r.join(' + ')||'首块占比/密度 时间错位'; }
  if(at==='PT130') return '有交易块数 <8'; if(at==='PT131') return '块跨度 <8'; if(at==='PT132') return '同块≥2钱包 BNB 占比 <60'; if(at==='PT133') return '庄无钱门（成交<3.75B ∧ 价>100%）';
  if(at==='PT134'){ const r=[]; if(v){ if(v[VI('sinceLaunchTrades')]>80) r.push('笔数>80'); if(v[VI('tradedBlkCount')]>20) r.push('块数>20'); if(v[VI('famousBuySharePct')]>20||v[VI('famousHoldSharePct')]>15) r.push('famous 占比超线'); if(!(v[VI('famousLifetimeBuyN')]>=1)&&v[VI('currentVsLaunchPct')]>100) r.push('无 famous 且价>100%'); if(v[VI('top1HolderSupplyPct')]>15) r.push('top1>15%'); if(v[VI('top2HolderCircPct')]>40) r.push('top2>40%'); } return 'PT134 过滤：'+(r.join(' + ')||'时间错位'); }
  if(at==='CURRENT') return 'dev 自买≥7.5% 未清仓子句';
  return at;
}
const g=(s,A,k)=>s&&s.ages[A]&&s.ages[A][k]!=null?s.ages[A][k]:null;
const f=(v,d=0)=>v==null?'—':(typeof v==='number'?v.toFixed(d):v);
const rows=[];
for(const grp of ['NEW_MM','NEW_SHAPE']){
  console.log(`\n### ${grp==='NEW_MM'?'新做市标签（29 张）':'新形态相似（备注未写做市，4 张）'}`);
  console.log('| 代号 | 地址前 10 | 10s | 30s | 60s | 5 分钟 | 30 分钟 | 60s 内笔数 | 60s 等额对块 | 节奏键首达 | 丢在 | 挡住的子句 |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for(const x of lab.filter(q=>q.group===grp)){ const s=SN.get(x.addr); const h=x.firstHit.PT118;
    console.log(`| ${sym.get(x.addr)||''} | \`${x.addr.slice(0,10)}\` | ${f(g(s,10,'cv'),0)}% | ${f(g(s,30,'cv'),0)}% | ${f(g(s,60,'cv'),0)}% | ${f(g(s,300,'cv'),0)}% | ${f(g(s,1800,'cv'),0)}% | ${g(s,60,'n')??'—'} | ${g(s,60,'eqBlkN')??'—'} | ${h?h.age+'s':'从未'} | ${lostAt(x)||'—'} | ${blocker(x)} |`); }
}
console.log('\n### 旧做市（a8414632 做市痕迹 23 张，9~11 月）');
console.log('| 代号 | 地址前 10 | 丢在 | 挡住的子句 |');console.log('|---|---|---|---|');
for(const x of lab.filter(q=>q.group==='OLD_MM')){ console.log(`| ${sym.get(x.addr)||''} | \`${x.addr.slice(0,10)}\` | ${lostAt(x)||'—'} | ${blocker(x)} |`); }

// ── 附录：全地址 + 形态分类（t17 的分类规则同款）──
const clsOf=(x,s)=>{const h=x.firstHit.PT118;const n60=(s.ages[60]||{}).n||0;
  if(!h){const first50=Object.keys(s.ages).map(Number).filter(A=>s.ages[A].cv!=null&&s.ages[A].cv>=50).sort((a,b)=>a-b)[0];if(first50==null||first50>=600)return '④ 长沉寂/极慢';return '③ 全程稀疏台阶';}
  if(h.age<=10&&n60>=60)return '① 密集捆绑';if(h.age<=10)return '③ 全程稀疏台阶';return '② 前疏后密';};
if(process.argv.includes('--appendix')){
  console.log('\n### 附录表（全地址）\n');
  console.log('| 代号 | 合约地址 | 形态类 | 丢在 | 挡住的子句 | 60s 价 | 5 分钟价 | 30 分钟价 |');
  console.log('|---|---|---|---|---|---|---|---|');
  for(const grp of ['NEW_MM','NEW_SHAPE'])for(const x of lab.filter(q=>q.group===grp)){const s=SN.get(x.addr);const c=A=>{const v=g(s,A,'cv');return v==null?'—':'+'+v.toFixed(0)+'%';};
    console.log(`| ${sym.get(x.addr)||''} | \`${x.addr}\` | ${clsOf(x,s)} | ${lostAt(x)||'—'} | ${blocker(x)} | ${c(60)} | ${c(300)} | ${c(1800)} |`);}
  console.log('\n### 旧做市正样本（a8414632「做市痕迹严重」，全地址）\n');
  console.log('| 代号 | 合约地址 | 丢在 | 挡住的子句 |');console.log('|---|---|---|---|');
  for(const x of lab.filter(q=>q.group==='OLD_MM'))console.log(`| ${sym.get(x.addr)||''} | \`${x.addr}\` | ${lostAt(x)||'—'} | ${blocker(x)} |`);
  process.exit(0);
}
