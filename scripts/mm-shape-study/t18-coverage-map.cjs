// 分析 18：新数据区金狗的「识别覆盖图」——节奏型识别（现行 / 换口径 v2）× 控盘持有型识别（H9）
const fs=require('fs'),path=require('path');
const L=require('./lib.cjs');
const OUT=path.join(L.DATA_DIR,'out');
const U=JSON.parse(fs.readFileSync(path.join(OUT,'universe-replay.json')));
const UM=new Map(U.map(u=>[u.addr,u]));
const H=new Map(JSON.parse(fs.readFileSync(path.join(OUT,'hold-cands.json'))).new.map(x=>[x.addr,x]));
const SNarr=JSON.parse(fs.readFileSync(path.join(OUT,'snap-new.json')));
const SN=new Map(SNarr.map(f=>[f.addr,f]));
const members=L.readJsonlGz('members.jsonl.gz');
const note=new Map(members.filter(m=>m.collection_id.startsWith('afd3c34f')).map((m)=>[m.token_address,(m.token_meta.payload.symbol||'')+'|'+(m.note||'')]));
const G=SNarr.filter(f=>f.mx>=500);
const has=(a,v)=>{const u=UM.get(a);return !!(u&&u.firstHit[v]);};
const hold=(a)=>{const h=H.get(a);return !!(h&&h.hits&&h.hits.H9_hold60_buy);};
function klass(a){const h=hold(a),id2=has(a,'V_ID2_BAND_SHAPE'),r=has(a,'PT118');
  if(h&&id2) return 'A 持有型 ∧ 节奏识别v2';
  if(h&&r) return 'B 持有型 ∧ 在节奏人群内但识别v2未中';
  if(h) return 'C 持有型 ∧ 不在节奏人群';
  if(id2) return 'D 仅节奏识别v2';
  if(r) return 'E 仅在节奏人群（两者皆未中）';
  return 'F 两者皆无';}
const cnt={},list={};
for(const f of G){const k=klass(f.addr);cnt[k]=(cnt[k]||0)+1;(list[k]=list[k]||[]).push(f.addr);}
console.log('新数据区金狗（ticks 最高涨幅≥500%）共 '+G.length+' 只；其中现行判据命中 '+G.filter(f=>has(f.addr,'CURRENT')).length+' 只');
for(const k of Object.keys(cnt).sort())console.log('  '+k+': '+cnt[k]+'（'+(100*cnt[k]/G.length).toFixed(0)+'%）');
for(const k of ['E 仅在节奏人群（两者皆未中）','F 两者皆无']){ if(!list[k])continue; console.log('\n'+k+'：'+list[k].map(a=>{const f=SN.get(a);const c=A=>{const s=f.ages[A];return s&&s.cv!=null?s.cv.toFixed(0):'-';};const n=(note.get(a)||'').split('|');return `${n[0]||a.slice(0,8)}(60s+${c(60)}%/5m+${c(300)}%/30m+${c(1800)}%${n[1]?'｜'+n[1].slice(0,22):''})`;}).join(' / '));}
// 现行判据命中的非金狗
const cur=U.filter(u=>u.firstHit.CURRENT);
console.log('\n现行判据命中 '+cur.length+' 只：金狗(ticks) '+cur.filter(u=>((SN.get(u.addr)||{}).mx||-1)>=500).length+'；做市标签 '+cur.filter(u=>/做市/.test(note.get(u.addr)&&note.get(u.addr).split('|')[1]||'')).length);
