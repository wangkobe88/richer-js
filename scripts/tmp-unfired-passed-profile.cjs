// 临时分析：unfired_low_activity「放行成交」的票 vs 「被 act_front_low 拦」的票，长什么样。
'use strict';
require('dotenv').config({ path: './config/.env' });
const { createClient } = require('@supabase/supabase-js');
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

async function load(filters) {
  let q = sb.from('strategy_signals').select('token_address, token_symbol, created_at, metadata, executed');
  for (const f of filters) q = f(q);
  q = q.order('created_at', { ascending: true }).limit(5000);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data || [];
}
function dedupe(rows) {
  const seen = new Set(); const out = [];
  for (const r of rows) { const k = r.token_address + '|' + new Date(r.created_at).getTime(); if (seen.has(k)) continue; seen.add(k); out.push(r); }
  return out;
}
function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function med(arr) { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; }

async function main() {
  const passed = await load([
    q => q.filter('metadata->pointType->>type', 'eq', 'unfired_low_activity').filter('metadata->gateLayer->>pass', 'eq', 'true'),
  ]);
  const blocked = await load([
    q => q.filter('metadata->pointType->>type', 'eq', 'unfired_low_activity').filter('metadata->gateLayer->primary->>code', 'eq', 'act_front_low').eq('executed', false),
  ]);
  const P = dedupe(passed), B = dedupe(blocked);
  console.log('放行组', passed.length, '信号 →', P.length, '买点');
  console.log('被拦组', blocked.length, '信号 →', B.length, '买点');

  // 放行组的 AF 门判档：act 档位藏在哪？gateLayer 里 primary 是首个拒（放行=null），
  // 但 activation.af 是 active/pass；act 档位在 actFrontGate 段或 gateLayer 的 af 汇总
  function actOf(m) {
    const gl = m.gateLayer || {};
    if (gl.act) return gl.act;
    if (gl.afAct) return gl.afAct;
    const af = m.actFrontGate || {};
    if (af.act) return af.act;
    if (af.path) return af.path; // burst_exempt/mid_full/high_skip 等
    return null;
  }
  const actDist = { blocked: {}, passed: {} };
  for (const s of B) { const a = actOf(s.metadata); actDist.blocked[a || '(无)'] = (actDist.blocked[a || '(无)'] || 0) + 1; }
  for (const s of P) { const a = actOf(s.metadata); actDist.passed[a || '(无)'] = (actDist.passed[a || '(无)'] || 0) + 1; }
  console.log('\nAF 门 act/path 分布：');
  console.log('  被拦组:', JSON.stringify(actDist.blocked));
  console.log('  放行组:', JSON.stringify(actDist.passed));

  // 放行组 gateLayer 里 AF 段的关键留痕（看有没有 stageCold / burst / 直通）
  console.log('\n放行组 AF 相关段样例（前 8 个）:');
  for (const s of P.slice(0, 8)) {
    const m = s.metadata, gl = m.gateLayer || {};
    const af = m.actFrontGate || {};
    console.log('  ', s.created_at.slice(0, 19), s.token_symbol,
      '| gl.activation=', JSON.stringify(gl.activation || null),
      '| actFrontGate=', JSON.stringify(af).slice(0, 200));
  }

  // 快照特征对比
  function feats(rows) {
    const f = rows.map(s => {
      const m = s.metadata, pt = m.pointType?.snapshot || {}, tf = m.trendFactors || {};
      return {
        tc: num(pt.tradeCount), ath: num(pt.athVsLaunchPct),
        actTraders: num(pt.actTraders), act30: num(tf.actTotalBnb30s),
        age: num(tf.tokenAgeSec), mcap: num(tf.marketCap), holders: num(tf.holders),
        chg5: num(tf.chg5Pct), buyCount: num(tf.buyCount), fdv: num(tf.fdv),
      };
    });
    return f;
  }
  const fb = feats(B), fp = feats(P);
  const keys = [
    ['tradeCount 全史笔数', 'tc'], ['athVsLaunchPct 未火度%', 'ath'], ['actTraders 前排交易者', 'actTraders'],
    ['actTotalBnb30s 前排30s额', 'act30'], ['tokenAgeSec 票龄s', 'age'], ['marketCap', 'mcap'],
    ['holders 持有者', 'holders'], ['chg5Pct 近5m%', 'chg5'], ['buyCount', 'buyCount'], ['fdv', 'fdv'],
  ];
  console.log('\n特征中位对比（放行组 vs 被拦组）:');
  for (const [label, k] of keys) {
    const a = fb.map(x => x[k]).filter(v => Number.isFinite(v));
    const b = fp.map(x => x[k]).filter(v => Number.isFinite(v));
    const fmt = v => v === null || v === undefined ? '—' : (k === 'ath' || k === 'chg5') ? v.toFixed(1) + '%' : (k === 'act30' ? v.toFixed(3) : k === 'mcap' || k === 'fdv' ? v.toFixed(1) : Number.isFinite(v) && Math.abs(v) > 100 ? v.toFixed(0) : v.toFixed(2));
    console.log('  ', label.padEnd(22), '被拦', fmt(med(a)), '| 放行', fmt(med(b)));
  }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
