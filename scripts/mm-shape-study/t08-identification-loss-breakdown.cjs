// 分析 8：节奏人群里的金狗在 T298 识别层（gap16 / density≥50）与 act≥2.5 上的流失分解——旧 w1003 vs 新 3 天
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const old=JSON.parse(fs.readFileSync(path.join(OUT,'old-p20fire-replay.json')));
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const SN=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json'))).map(f=>[f.addr,f]));
const neu=U.filter(u=>u.firstHit.PT118).map(u=>({addr:u.addr,atomFirst:u.atomFirst,atomEver:u.atomEver,mx:(SN.get(u.addr)||{}).mx||0,firstHit:u.firstHit}));
for(const o of old) o.atomFirst=o.atomFirst||{}; // 旧集合重放未存原子首真 → 用 firstHit 版本差分近似
const never=(x,a)=>x.atomFirst&&x.atomFirst[a]==null;
console.log('新 3 天 PT118 命中且涨≥500% 的 '+neu.filter(x=>x.mx>=500).length+' 票：');
const G=neu.filter(x=>x.mx>=500);
const c={};for(const x of G){const a=!never(x,'actGe2.5'),g=!never(x,'gap16'),d=!never(x,'density50');const k=`act>=2.5:${a?'Y':'N'} gap16:${g?'Y':'N'} density>=50:${d?'Y':'N'}`;c[k]=(c[k]||0)+1;}
for(const [k,v] of Object.entries(c).sort((a,b)=>b[1]-a[1]))console.log('  ',v,k);
console.log('  仅 density 未达（act、gap16 都曾成立）：',G.filter(x=>!never(x,'actGe2.5')&&!never(x,'gap16')&&never(x,'density50')).length);
console.log('  仅 gap16 未达：',G.filter(x=>!never(x,'actGe2.5')&&never(x,'gap16')&&!never(x,'density50')).length);
console.log('  仅 act 未达：',G.filter(x=>never(x,'actGe2.5')&&!never(x,'gap16')&&!never(x,'density50')).length);
// 旧集合：用版本首中差分（PT121 命中 = act 达标；PT126 命中 = gap16∧density 达标；PT118∧!PT126 = gap 或 density 未达）
const OG=old.filter(x=>x.mx>=500&&x.firstHit.PT118);
console.log('\n旧 w1003 节奏人群里涨≥500% 的 '+OG.length+' 票：PT121(act≥2.5) 命中 '+OG.filter(x=>x.firstHit.PT121).length+'；PT126(gap16∧density≥50) 命中 '+OG.filter(x=>x.firstHit.PT126).length+'；PT121 命中但 PT126 未命中 '+OG.filter(x=>x.firstHit.PT121&&!x.firstHit.PT126).length);
// density 的替代口径：bundle2WalletBnbSharePct≥60（同块≥2 钱包）在两边的首真情况
for(const [name,set] of [['旧 w1003 金狗',OG],['新金狗',G]]){
  const n2=set.filter(x=>x.atomFirst&&!never(x,'bundle2')).length;
  console.log(`${name}：bundle2WalletBnbSharePct≥60 曾成立 ${n2}/${set.filter(x=>x.atomFirst).length}（有原子数据的票）`);
}
