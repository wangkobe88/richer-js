'use strict';
// T319 续二 只读诊断（182 跑）：实验臂里早买类型（mm_early_confirm）全部买信号的门层明细（主拒因），
// 并对照基线里同一票普通做市买信号的门层结论——看「早买帧」上的门与「严格帧」上的门差在哪（门臂是在严格帧上校准的）。
// 用法：node scripts/mm-early-study/gate-detail-confirm.cjs <基线id> <实验臂id> [早买类型id]
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const [baseId, armId, TYPE = 'mm_early_confirm'] = process.argv.slice(2);

async function fetchAll(fn) {
  const out = []; let from = 0;
  for (;;) { const { data, error } = await fn(from); if (error) throw new Error(error.message); out.push(...(data || [])); if (!data || data.length < 1000) break; from += data.length; if (from > 400000) throw new Error('分页护栏'); }
  return out;
}
const typeOf = (s) => (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'normal';
const cvOf = (s) => (s.metadata && s.metadata.trendFactors && s.metadata.trendFactors.currentVsLaunchPct);
const ageOf = (s) => (s.metadata && s.metadata.trendFactors && s.metadata.trendFactors.tokenAgeSec);

function gateRows(s) {
  const gl = s.metadata && s.metadata.gateLayer;
  if (!gl) return { pass: null, rows: [], prim: null };
  // 统一门层留痕（computed 紧凑版）：primary=首个有效拒（门类/臂码）；summary=各类计数
  const prim = gl.primary && typeof gl.primary === 'object' ? (gl.primary.code || gl.primary.arm || gl.primary.gate || gl.primary.id || JSON.stringify(gl.primary).slice(0, 60)) : (gl.primary || gl.reason || null);
  return { pass: gl.pass, prim, summary: gl.summary, raw: gl };
}

(async () => {
  const db = await dbManager.getClient();
  const load = async (id) => fetchAll((from) => db.from('strategy_signals').select('id,token_address,token_symbol,action,executed,created_at,reason,metadata')
    .eq('experiment_id', id).eq('action', 'buy').order('id', { ascending: true }).range(from, from + 999));
  const B = await load(baseId); const A = await load(armId);
  const first = (arr, pred) => arr.find(pred);
  console.log(`早买类型买信号（${TYPE}）门层明细｜实验臂 ${armId.slice(0, 8)} vs 基线 ${baseId.slice(0, 8)}`);
  const armStat = {}; // code → {hit, blocked}
  const early = A.filter((s) => typeOf(s) === TYPE);
  for (const s of early) {
    const a = s.token_address;
    const g = gateRows(s);
    const b = first(B, (x) => x.token_address === a && x.executed) || first(B, (x) => x.token_address === a);
    const bg = b ? gateRows(b) : { pass: null, rows: [] };
    const bblocked = bg.prim || '?';
    const ablocked = g.prim || '?';
    const bReg = b && typeOf(b) === 'market_maker_regular_pit';
    console.log(`  ${String(s.token_symbol || '').slice(0, 10).padEnd(10)} ${a.slice(0, 10)} 早买 ${s.created_at.slice(11, 19)} exec=${s.executed ? 'Y' : 'n'} cv=${Number(cvOf(s)).toFixed(0)}% 龄${Number(ageOf(s)).toFixed(1)}s 门=${g.pass === true ? '过' : g.pass === false ? '拒[' + ablocked + ']' : '?'}`
      + ` ｜ 基线：${b ? (bReg ? `做市腿 exec=${b.executed ? 'Y' : 'n'} 门=${bg.pass === true ? '过' : '拒[' + bblocked + ']'} cv=${Number(cvOf(b)).toFixed(0)}% 龄${Number(ageOf(b)).toFixed(1)}s` : '无买信号(type=' + typeOf(b) + ')') : '无买信号'}`);
    if (g.pass === false) armStat[String(g.prim)] = (armStat[String(g.prim)] || 0) + 1;  }
  console.log('早买帧上拒掉早买信号的门（主拒因计数）：' + (Object.entries(armStat).sort((x, y) => y[1] - x[1]).map(([c, n]) => `${c}×${n}`).join('，') || '无'));
  { const r = early.find((x) => x.metadata && x.metadata.gateLayer && x.metadata.gateLayer.pass === false); if (r) console.log('拒信号 gateLayer.primary 样例：' + JSON.stringify(r.metadata.gateLayer.primary).slice(0, 300) + '｜summary：' + JSON.stringify(r.metadata.gateLayer.summary).slice(0, 300)); }
  process.exit(0);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); });
