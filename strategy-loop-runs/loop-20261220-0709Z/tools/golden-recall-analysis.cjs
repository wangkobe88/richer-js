'use strict';
const fs=require('fs');
const base='logs/strategy-loop/loop-20261220-0709Z/';
const gd=JSON.parse(fs.readFileSync(base+'findings/golden-dog.json','utf8'));
const shapes=new Map();
for(const w of ['w0','w1']){
  const j=JSON.parse(fs.readFileSync(base+`golden-shapes-${w}.json`,'utf8'));
  for(const t of j.tokens) shapes.set((t.address||'').toLowerCase(), {...t, windowKey:w});
}
const lists={};
for(const w of ['w0','w1']) lists[w]=JSON.parse(fs.readFileSync(base+`golden-dog-${w}/golden-dogs.json`,'utf8'));
const bCaseMap=new Map(gd.bCases.map(x=>[x.address.toLowerCase(),x]));
const rows=[];
for(const w of ['w0','w1']){
  for(const g of lists[w]){
    const addr=(g.address||'').toLowerCase();
    const sp=shapes.get(addr)||{};
    let aType=null,aLeg=null;
    if(g.bucket==='A'){
      const ex=(g.signals||[]).find(s=>s.executed)||(g.signals||[])[0]||{};
      aType=ex.pointType||null; aLeg=ex.legId||null;
    }
    const bc=bCaseMap.get(addr);
    rows.push({
      windowKey:w,address:addr,symbol:g.symbol,bucket:g.bucket,sub:g.sub||(g.bucket==='D'?'D3':null),
      shape:sp.shape,shapeLabel:sp.shapeLabel,
      first60s:sp.first60s||{},trend:sp.trend||{},
      maxChangePct:sp.maxChangePct??g.max_change_percent,
      finalChangePct:sp.finalChangePct??g.final_change_percent,
      aType,aLeg,
      primaryArms:bc?.primaryArms||[],soleArms:bc?.soleArms||[],blockedArms:bc?.blockedArms||[],pointTypes:bc?.pointTypes||[],
      bPrimaryCode:bc?.primaryCode||null,
      signalCount:g.signal_count,
    });
  }
}
const cnt=(arr,f)=>{const m={};for(const x of arr){const k=f(x);m[k]=(m[k]||0)+1;}return Object.entries(m).sort((a,b)=>b[1]-a[1]);};
const med=(arr,p=0.5)=>{const a=arr.filter(x=>typeof x==='number'&&Number.isFinite(x)).sort((x,y)=>x-y);if(!a.length)return null;const i=(a.length-1)*p;const lo=Math.floor(i),hi=Math.ceil(i);return +(a[lo]+(a[hi]-a[lo])*(i-lo)).toFixed(2);};
const pct=(arr,p)=>med(arr,p);
const feature=(group)=> ({
  n:group.length,
  first60s:{
    trades:med(group.map(x=>x.first60s.trades)), buyTrades:med(group.map(x=>x.first60s.buyTrades)), sellTrades:med(group.map(x=>x.first60s.sellTrades)),
    buyBnb:med(group.map(x=>x.first60s.buyBnb)), wallets:med(group.map(x=>x.first60s.wallets)), blocks:med(group.map(x=>x.first60s.blocks)),
    tradesPerBlock:med(group.map(x=>x.first60s.tradesPerBlock)), firstBlockBuyWallets:med(group.map(x=>x.first60s.firstBlockBuyWallets)), firstBlockBuyBnb:med(group.map(x=>x.first60s.firstBlockBuyBnb)),
    changePct:med(group.map(x=>x.first60s.changePct)), maxRisePct:med(group.map(x=>x.first60s.maxRisePct)), oneBlockPct:med(group.map(x=>x.first60s.oneBlockPct)),
    buyTradesSharePct:med(group.map(x=>x.first60s.buyTradesSharePct)),
  },
  trend:{
    timeToPeakSec:med(group.map(x=>x.trend.timeToPeakSec)), peakBar1m:med(group.map(x=>x.trend.peakBar1m)),
    maxChangePct:med(group.map(x=>x.maxChangePct)),
    maxDrawdownBeforePeakPct:med(group.map(x=>x.trend.maxDrawdownBeforePeakPct)),
    secondLegPct:med(group.map(x=>x.trend.secondLeg?100:0)),
    upBarsBeforePeak:med(group.map(x=>x.trend.upBarsBeforePeak)), downBarsBeforePeak:med(group.map(x=>x.trend.downBarsBeforePeak)),
    post60PriceGainToPeakPct:med(group.map(x=>x.trend.post60PriceGainToPeakPct)),
    drawdownFromPeakPct:med(group.map(x=>x.trend.drawdownFromPeakPct)),
    finalGainPct:med(group.map(x=>x.trend.finalGainPct)),
    bars5mCount:med(group.map(x=>x.trend.bars5mCount)), peakBar5m:med(group.map(x=>x.trend.peakBar5m)),
  }
});
const A=rows.filter(x=>x.bucket==='A'), B=rows.filter(x=>x.bucket==='B'), D=rows.filter(x=>x.sub==='D3');
const out={
  total:rows.length,
  counts:{A:A.length,B:B.length,D3:D.length},
  bucketShapeCounts:cnt(rows,x=>`${x.bucket==='D'?'D3':x.bucket}:${x.shape}`),
  shapeTable:['pullback_relaunch','instant_spike','fast_ladder','steady_climb','slow_heat','choppy_wave'].map(s=>{
    const g=rows.filter(x=>x.shape===s); const a=g.filter(x=>x.bucket==='A').length,b=g.filter(x=>x.bucket==='B').length,d=g.filter(x=>x.sub==='D3').length;
    return {shape:s,label:g[0]?.shapeLabel,n:g.length,A:a,B:b,D3:d,recallPct:g.length?+(a/g.length*100).toFixed(1):null,
      A_feat:feature(g.filter(x=>x.bucket==='A')), B_feat:feature(g.filter(x=>x.bucket==='B')), D3_feat:feature(g.filter(x=>x.sub==='D3'))};
  }),
  A_types:cnt(A,x=>x.aType), A_legs:cnt(A,x=>x.aLeg), A_shapes:cnt(A,x=>x.shape),
  A_platform:cnt(A,x=>x.platform||'?'), A_tokens:A.map(x=>({w:x.windowKey,sym:x.symbol,shape:x.shape,type:x.aType,leg:x.aLeg,maxGain:x.maxChangePct})),
  featureA:feature(A), featureB:feature(B), featureD:feature(D),
  B_primaryArms:cnt(B,x=>x.primaryArms[0]||'none'),
  B_soleArms:cnt(B,x=>x.soleArms.join('+')||'none'),
  B_primaryGate:cnt(B,x=>x.bPrimaryCode||'none'),
  B_examples:B.map(x=>({w:x.windowKey,sym:x.symbol,addr:x.address,shape:x.shape,primary:x.primaryArms[0],sole:x.soleArms,blocked:x.blockedArms,pt:x.pointTypes,maxGain:+x.maxChangePct?.toFixed(1),signalCount:x.signalCount})),
  D_shapes:cnt(D,x=>x.shape),
  D_examples:D.map(x=>({w:x.windowKey,sym:x.symbol,addr:x.address,shape:x.shape,maxGain:+x.maxChangePct?.toFixed(1),trades:x.first60s.trades,wallets:x.first60s.wallets,buyBnb:x.first60s.buyBnb,change60:x.first60s.changePct,timeToPeak:x.trend.timeToPeakSec,peakBar:x.trend.peakBar1m,finalVsPeak:x.trend.drawdownFromPeakPct})),
};
// B shape x primary arm top combos
out.B_shapeArm=cnt(B,x=>`${x.shape}|${x.primaryArms[0]||'none'}`);
out.B_armFamily=cnt(B,x=>{
  const arm=x.primaryArms[0]||'none';
  if(/^high_hold_/.test(arm)) return 'HHR臂:'+arm;
  if(/^mm_early_/.test(arm)) return '早买保护臂:'+arm;
  if(/^mm_/.test(arm)) return '做市保护臂:'+arm;
  return arm;
});
fs.writeFileSync(base+'review/golden-recall-analysis.json',JSON.stringify(out,null,2)+'\n');
console.log('total',out.total,'counts',out.counts);
console.log('\nshape table:'); for(const s of out.shapeTable) console.log(JSON.stringify({shape:s.shape,label:s.label,n:s.n,A:s.A,B:s.B,D3:s.D3,recallPct:s.recallPct}));
console.log('\nA types',JSON.stringify(out.A_types)); console.log('A legs',JSON.stringify(out.A_legs)); console.log('A shapes',JSON.stringify(out.A_shapes));
console.log('\nfeature A',JSON.stringify(out.featureA));
console.log('\nfeature B',JSON.stringify(out.featureB));
console.log('\nfeature D3',JSON.stringify(out.featureD));
console.log('\nB primary arms',JSON.stringify(out.B_primaryArms.slice(0,15)));
console.log('\nB armFamily',JSON.stringify(out.B_armFamily));
console.log('\nB shapeArm',JSON.stringify(out.B_shapeArm));
console.log('\nD shapes',JSON.stringify(out.D_shapes));
console.log('\nD examples',JSON.stringify(out.D_examples));
