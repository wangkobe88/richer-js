// 分析 3：形态描述子新旧对比（中位数）：旧做市 / 新做市标签 / 新形态相似 / 新其它金狗 / 新金狗全集 / 新非金狗活跃票
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const SN=JSON.parse(fs.readFileSync(path.join(OUT,'shape-new.json')));
const SO=JSON.parse(fs.readFileSync(path.join(OUT,'shape-old.json')));
const members=L.readJsonlGz('members.jsonl.gz');
const noteNew=new Map(members.filter(m=>m.collection_id.startsWith('afd3c34f')).map(m=>[m.token_address,m.note||'']));
const SHAPE=new Set(['0x1e655ebf97a4b8077baa82a4e560fd4031ab7777','0x5e2d4b9ad7282558364220369320cab425a07777','0x659e7ea146b430c79306158302a26ee3c62a7777','0xfb637553b4bd25632d58f45553b8cce4d2d37777']);
const MWZ=new Set(['0x61000ad14b20f6089cb0704de5fce89732697777','0xbcff1e00b2d91e3d77168ea9fb89fc1aea9d7777']);
const OLD_EXCL=new Set(['0x4cc0027587bfdaf69520224ba43a02b3a5057777','0xf5115dcfad4a2753cfb0f7ef7b1e9f0a40a27777','0xf3c5a7d1840b650246299d4bdcfe3f277f667777']);
const EXC=new Set(['wash','high_mcap_wash','pump_dump']);
const G={
 '旧·做市(23)':SO.filter(f=>f.collection==='a8414632'&&/做市痕迹/.test(f.note)&&!OLD_EXCL.has(f.addr)),
 '新·做市标签(29)':SN.filter(f=>/做市/.test(noteNew.get(f.addr)||'')),
 '新·形态相似(4)':SN.filter(f=>SHAPE.has(f.addr)),
 '新·其它金狗(33)':SN.filter(f=>noteNew.has(f.addr)&&!/做市/.test(noteNew.get(f.addr)||'')&&!SHAPE.has(f.addr)&&!MWZ.has(f.addr)),
 '新·金狗全集(66)':SN.filter(f=>f.mxProfile!=null&&f.mxProfile>=500&&!EXC.has(f.cat)),
 '新·非金狗活跃(>=50笔)':SN.filter(f=>!(f.mxProfile!=null&&f.mxProfile>=500&&!EXC.has(f.cat))&&f.n>=50),
};
const keys=[['n','ticks'],['life','生命 s'],['n10','前10s笔数'],['n30','前30s笔数'],['n60','前60s笔数'],['buyBnb10','前10s买BNB'],['buyers10','前10s买家数'],['buyers60','前60s买家数'],['cv10','10s涨幅%'],['cv30','30s涨幅%'],['cv60','60s涨幅%'],['hi60','60s内峰值%'],['tDense10','密集起点 s'],['cvDense10','密集起点涨幅%'],['t50','到+50% s'],['t100','到+100% s'],['t300','到+300% s'],['t500','到+500% s'],['tPk1','首波峰龄 s'],['pk1','首波峰%'],['dd1m','峰后1m回撤'],['dd5m','峰后5m回撤'],['dd30m','峰后30m回撤'],['up5m','峰后5m内再涨'],['up30m','峰后30m内再涨'],['n5m','峰后5m笔数'],['n30m','峰后30m笔数'],['maxSell5m','峰后5m最大单卖'],['maxSell30m','峰后30m最大单卖'],['sellBuyRatio','卖买比'],['repeatShare','复买占比'],['nBuyers','买家数'],['nBuy','买笔'],['multiBlkShare60','60s内同块多钱包BNB占比%'],['multiBlkShare10',null],['selfTradeBlocks','同块自买自卖块数'],['roundTripWallets','往返钱包数'],['devBuyBnb','dev买BNB'],['botBnbShare','漫游bot买额占比%'],['botCntShare','漫游bot买笔占比%'],['machineShare','机器名单买笔占比%']];
const med=a=>{const b=a.filter(x=>x!=null&&Number.isFinite(x)).sort((x,y)=>x-y);return b.length?b[Math.floor(b.length/2)]:null;};
const fmt=v=>v==null?'—':(Math.abs(v)>=100?v.toFixed(0):Math.abs(v)>=10?v.toFixed(1):v.toFixed(3));
console.log('特征'.padEnd(22)+Object.keys(G).map(g=>g.padEnd(16)).join(''));
console.log('n'.padEnd(22)+Object.values(G).map(a=>String(a.length).padEnd(16)).join(''));
for(const [k,label] of keys){ if(!label) continue; console.log((k+' '+label).slice(0,22).padEnd(22)+Object.values(G).map(a=>fmt(med(a.map(f=>f[k]))).padEnd(16)).join(''));}
