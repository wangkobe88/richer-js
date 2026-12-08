// 分析 4：按年龄快照的新旧对比（中位数）——「当时可见」的特征
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const SN=JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json')));
const SO=JSON.parse(fs.readFileSync(path.join(OUT,'snap-old.json')));
const members=L.readJsonlGz('members.jsonl.gz');
const noteNew=new Map(members.filter(m=>m.collection_id.startsWith('afd3c34f')).map(m=>[m.token_address,m.note||'']));
const SHAPE=new Set(['0x1e655ebf97a4b8077baa82a4e560fd4031ab7777','0x5e2d4b9ad7282558364220369320cab425a07777','0x659e7ea146b430c79306158302a26ee3c62a7777','0xfb637553b4bd25632d58f45553b8cce4d2d37777']);
const MWZ=new Set(['0x61000ad14b20f6089cb0704de5fce89732697777','0xbcff1e00b2d91e3d77168ea9fb89fc1aea9d7777']);
const OLD_EXCL=new Set(['0x4cc0027587bfdaf69520224ba43a02b3a5057777','0xf5115dcfad4a2753cfb0f7ef7b1e9f0a40a27777','0xf3c5a7d1840b650246299d4bdcfe3f277f667777']);
const EXC=new Set(['wash','high_mcap_wash','pump_dump']);
const G={
 '旧做市23':SO.filter(f=>f.collection==='a8414632'&&/做市痕迹/.test(f.note)&&!OLD_EXCL.has(f.addr)),
 '旧金狗非做市':SO.filter(f=>f.collection==='a8414632'&&!/做市痕迹/.test(f.note)),
 '旧p20fire433':SO.filter(f=>f.collection==='42c55a58'),
 '新做市标签29':SN.filter(f=>/做市/.test(noteNew.get(f.addr)||'')),
 '新形态相似4':SN.filter(f=>SHAPE.has(f.addr)),
 '新其它金狗33':SN.filter(f=>noteNew.has(f.addr)&&!/做市/.test(noteNew.get(f.addr)||'')&&!SHAPE.has(f.addr)&&!MWZ.has(f.addr)),
 '新金狗全集66':SN.filter(f=>f.mxProfile!=null&&f.mxProfile>=500&&!EXC.has(f.cat)),
 '新真没涨(>=30笔)':SN.filter(f=>!(f.mxProfile!=null&&f.mxProfile>=500)&&!EXC.has(f.cat)&&f.mxProfile!=null&&f.ages[600].n>=30),
 '新作弊类(wash/dump)':SN.filter(f=>EXC.has(f.cat)),
};
const AGES=(process.argv[2]||'10,30,60,300,1800').split(',').map(Number);
const KEYS=(process.argv[3]||'n,nBuy,buyBnb,sellBnb,buyers,repeatBnbShare,buyBlkN,wPerBlk,singleBlkShare,bigBlkShare,multi2BlkShare,eqBlkN,eqBlkShare,cv,peak,ddPeak,loSince30,botN,botBnbShare,sellBuy,maxSell,fwdUp,fwdLoBefore').split(',');
const med=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x)).sort((x,y)=>x-y);return b.length?b[Math.floor(b.length/2)]:null;};
const fmt=v=>v==null?'—':(Math.abs(v)>=100?v.toFixed(0):Math.abs(v)>=10?v.toFixed(1):v.toFixed(3));
for(const A of AGES){
  console.log(`\n━━━━ 年龄 ${A}s 快照（中位数）━━━━`);
  console.log('特征'.padEnd(15)+Object.keys(G).map(g=>g.padEnd(17)).join(''));
  for(const k of KEYS){console.log(k.padEnd(15)+Object.values(G).map(a=>fmt(med(a.map(f=>f.ages[A]&&f.ages[A][k]))).padEnd(17)).join(''));}
}
