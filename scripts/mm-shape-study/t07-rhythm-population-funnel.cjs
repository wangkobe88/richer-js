// 分析 7：旧 w1003「p20 做市节奏腿全局 fire 集」433 票 × 新数据区 PT118 命中 445 票——同一套版本漏斗 + 同口径金狗率（ticks 自算最高涨幅）
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const R=require('./replay-lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
(async()=>{
await R.initRosters();R.ensureEvaluator();
const members=L.readJsonlGz('members.jsonl.gz').filter(m=>m.collection_id.startsWith('42c55a58'));
const byTok=L.groupBy(L.readJsonlGz('case-ticks-42c55a58.jsonl.gz'),r=>r.token_address);
const old=[];
for(const m of members){const rows=byTok.get(m.token_address)||[];if(rows.length<8)continue;L.chainSort(rows);const p=m.token_meta.payload||{};
  const r=R.replayToken({addr:m.token_address,meta:R.metaFromCreate(m.platform,p,m.token_meta.blockTimeIso),ticksAsc:rows},{series:false,evals:false});
  // ticks 自算最高涨幅（与 shape 同口径：可靠价 / P0 或首笔可靠价）
  const rel=rows.filter(x=>!x.price_outlier&&Number(x.bnb_amount)>=0.002);if(!rel.length)continue;
  const p0=p.launchPriceBnb>0?p.launchPriceBnb:Number(rel[0].price_bnb);
  const mx=Math.max(...rel.map(x=>(Number(x.price_bnb)/p0-1)*100));
  old.push({addr:m.token_address,firstHit:r.firstHit,mx,n:rows.length,life:(Date.parse(rows[rows.length-1].block_time)-Date.parse(m.token_meta.blockTimeIso))/1000});}
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const neu=U.filter(u=>u.firstHit.PT118).map(u=>({addr:u.addr,firstHit:u.firstHit,mx:(SN.get(u.addr)||{}).mx,n:u.nTicks,life:(u.lastMs-u.bornMs)/1000}));
const vers=['PT118','PT121','PT126','PT128','PT133','PT134','CURRENT'];
const med=a=>{if(!a.length)return '—';const b=[...a].sort((x,y)=>x-y);return b[Math.floor(b.length/2)];};
for(const [name,set] of [['旧 w1003 p20 fire 集（≈PT118 人群）',old],['新 3 天 PT118 命中',neu]]){
  console.log(`\n━━ ${name}：${set.length} 票；ticks 自算最高涨幅 ≥500% 的 ${set.filter(x=>x.mx>=500).length}（${(100*set.filter(x=>x.mx>=500).length/set.length).toFixed(1)}%）≥1000% 的 ${set.filter(x=>x.mx>=1000).length}；生命中位 ${med(set.map(x=>x.life)).toFixed(0)}s ticks 中位 ${med(set.map(x=>x.n))}`);
  for(const v of vers){const h=set.filter(x=>x.firstHit[v]);const g=h.filter(x=>x.mx>=500);
    console.log(`  ${v.padEnd(8)} 命中 ${String(h.length).padStart(4)}（${(100*h.length/set.length).toFixed(0).padStart(3)}%）其中涨≥500% ${String(g.length).padStart(3)}（金狗率 ${(100*g.length/Math.max(1,h.length)).toFixed(0).padStart(2)}%，召回 ${(100*g.length/set.filter(x=>x.mx>=500).length).toFixed(0)}%）首中年龄中位 ${med(h.map(x=>x.firstHit[v].age)).toFixed(0)}s 首中价中位 +${med(h.map(x=>x.firstHit[v].cv)).toFixed(0)}%`);}
}
fs.writeFileSync(path.join(OUT,'old-p20fire-replay.json'),JSON.stringify(old));
})();
