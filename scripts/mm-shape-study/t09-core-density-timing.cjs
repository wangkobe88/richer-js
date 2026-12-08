// 分析 9：节奏人群里的金狗——节奏核(tps∧gap16) 与 捆绑密度(≥3钱包/大单) / 同块≥2钱包BNB占比 的时间错位（旧 w1003 vs 新 3 天）
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const R=require('./replay-lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
(async()=>{
await R.initRosters();R.ensureEvaluator();
const neo=L.loadNewEra();
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const newGold=U.filter(u=>u.firstHit.PT118&&((SN.get(u.addr)||{}).mx||0)>=500);
const members=L.readJsonlGz('members.jsonl.gz').filter(m=>m.collection_id.startsWith('42c55a58'));
const byTok=L.groupBy(L.readJsonlGz('case-ticks-42c55a58.jsonl.gz'),r=>r.token_address);
const oldAll=JSON.parse(fs.readFileSync(path.join(OUT,'old-p20fire-replay.json')));
const oldGoldSet=new Set(oldAll.filter(x=>x.mx>=500).map(x=>x.addr));
const oldGold=members.filter(m=>oldGoldSet.has(m.token_address));
const analyze=(rows,meta,addr)=>{const r=R.replayToken({addr,meta,ticksAsc:rows},{series:true,evals:false});
  const keys=r.atomKeys;const iv=k=>keys.indexOf(k);const it=iv('tps'),ig=iv('gap16'),id=iv('density'),ia=iv('age3'),ib=iv('bundle2');
  const V=R.VAL_KEYS;const vi=k=>V.indexOf(k);
  let coreFirst=null,coreN=0,coreDenseN=0,coreMaxD=0,denseFirst=null,denseCoreAt=null,coreAltFirst=null,coreAltN=0,coreBundle2Max=0;
  for(let e=0;e<r.ser.age.length;e++){const age=r.ser.age[e];const v=r.ser.vals[e];const tps=v[vi('tradesPerSecSinceLaunch')],gap=v[vi('blockGapLe1Pct16')],den=v[vi('bundleBlockDensityPct')],b2=v[vi('bundle2WalletBnbSharePct')];
    const core=age>=3&&tps!=null&&tps>=1.5&&gap!=null&&gap>=85;
    if(core){coreN++;if(coreFirst==null)coreFirst={age,den,b2,tps};if(den!=null&&den>=50)coreDenseN++;if(den!=null&&den>coreMaxD)coreMaxD=den;if(b2!=null&&b2>coreBundle2Max)coreBundle2Max=b2;}
    if(denseFirst==null&&den!=null&&den>=50){denseFirst={age,core,gap,den};}
    if(core&&b2!=null&&b2>=60){coreAltN++;if(coreAltFirst==null)coreAltFirst={age,cv:v[vi('currentVsLaunchPct')],trades:v[vi('sinceLaunchTrades')],blk:v[vi('tradedBlkCount')]};}}
  return {addr,coreFirst,coreN,coreDenseN,coreMaxD,denseFirst,coreAltFirst,coreAltN,coreBundle2Max,mx:Math.max(...r.ser.vals.map(v=>v[vi('currentVsLaunchPct')]||-1e9))};};
const resNew=newGold.map(u=>analyze(neo.ticksByToken.get(u.addr),u.hasCreate?R.metaFromCreate(u.platform,(neo.createByAddr.get(u.addr)||{}).payload||'',neo.createByAddr.get(u.addr).block_time):null,u.addr));
const resOld=oldGold.map(m=>analyze(byTok.get(m.token_address),R.metaFromCreate(m.platform,m.token_meta.payload||{},m.token_meta.blockTimeIso),m.token_address));
const pct=(a,f)=>{const b=a.filter(x=>x!=null&&Number.isFinite(x)).sort((x,y)=>x-y);return b.length?b[Math.floor(b.length/2)]:null;};
for(const [name,set] of [['旧 w1003 节奏金狗',resOld],['新 3 天节奏金狗',resNew]]){
  console.log(`\n━━ ${name} n=${set.length}`);
  console.log(`  节奏核首次成立的年龄 中位 ${pct(set.map(x=>x.coreFirst&&x.coreFirst.age))}s；当时 density 中位 ${pct(set.map(x=>x.coreFirst&&x.coreFirst.den))?.toFixed(1)}；当时 bundle2 中位 ${pct(set.map(x=>x.coreFirst&&x.coreFirst.b2))?.toFixed(1)}`);
  console.log(`  节奏核成立的评估点里 density≥50 的占比：中位 ${(100*pct(set.map(x=>x.coreN?x.coreDenseN/x.coreN:null))).toFixed(0)}%；核成立期间 density 最大值中位 ${pct(set.map(x=>x.coreMaxD))?.toFixed(1)}；核成立期间 bundle2 最大值中位 ${pct(set.map(x=>x.coreBundle2Max))?.toFixed(1)}`);
  console.log(`  density 首次 ≥50 的年龄中位 ${pct(set.map(x=>x.denseFirst&&x.denseFirst.age))}s；当时节奏核成立的票 ${set.filter(x=>x.denseFirst&&x.denseFirst.core).length}/${set.filter(x=>x.denseFirst).length}`);
  console.log(`  替代识别「节奏核 ∧ bundle2≥60」：命中 ${set.filter(x=>x.coreAltFirst).length}/${set.length}；首中年龄中位 ${pct(set.map(x=>x.coreAltFirst&&x.coreAltFirst.age))}s 首中价中位 +${pct(set.map(x=>x.coreAltFirst&&x.coreAltFirst.cv))?.toFixed(0)}% 首中时笔数中位 ${pct(set.map(x=>x.coreAltFirst&&x.coreAltFirst.trades))?.toFixed(0)} 块数中位 ${pct(set.map(x=>x.coreAltFirst&&x.coreAltFirst.blk))?.toFixed(0)}`);
}
fs.writeFileSync(path.join(OUT,'core-sync.json'),JSON.stringify({old:resOld,new:resNew}));
})();
