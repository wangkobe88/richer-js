// 临时分析：三窗 bclock2-on-3w 里 act_front_low 臂拦下的票，「若放行」的前向涨幅 —— 量化拦截准确率。
'use strict';
require('dotenv').config({ path: './config/.env' });
const { createClient } = require('@supabase/supabase-js');
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

const EXPS = [
  { id: '952e2b37-b1e9-41aa-8021-c717965a96b9', name: 'w1102' },
  { id: '8db49e5a-fc1a-4d57-94ee-5608f8f7b3aa', name: 'w1019' },
  { id: '73aa4d3b-bffc-48a1-bf5c-0c1a54be41d2', name: 'w1003' },
];
const WIN10 = 600000, WIN30 = 1800000;

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
function med(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; }
function sum(a) { return a.reduce((s, v) => s + v, 0); }

async function loadSignals(expId) {
  const { data, error } = await sb.from('strategy_signals')
    .select('token_address, token_symbol, created_at, metadata')
    .eq('experiment_id', expId)
    .filter('metadata->gateLayer->primary->>code', 'eq', 'act_front_low')
    .order('created_at', { ascending: true }).limit(5000);
  if (error) throw new Error(error.message);
  return data || [];
}
function dedupePoints(rows) {
  const seen = new Set(); const out = [];
  for (const r of rows) { const k = r.token_address + '|' + new Date(r.created_at).getTime(); if (seen.has(k)) continue; seen.add(k); out.push(r); }
  return out;
}

// 拉某组买点的前向 ticks（按 token 批量），返回每个买点的 fwd 指标
async function forwardAll(rows) {
  const byTok = new Map();
  for (const r of rows) { if (!byTok.has(r.token_address)) byTok.set(r.token_address, []); byTok.get(r.token_address).push(r); }
  const cache = new Map();
  for (const [tok, rs] of byTok) {
    const ats = rs.map(r => new Date(r.created_at).getTime());
    const lo = new Date(Math.min(...ats)).toISOString();
    const hi = new Date(Math.max(...ats) + WIN30).toISOString();
    const { data } = await sb.from('wss_price_ticks')
      .select('block_time,price_bnb,price_outlier')
      .eq('token_address', tok).gte('block_time', lo).lte('block_time', hi)
      .order('block_time', { ascending: true }).limit(4000);
    cache.set(tok, (data || []).filter(t => t.price_bnb && !t.price_outlier).map(t => ({ at: new Date(t.block_time).getTime(), p: Number(t.price_bnb) })));
  }
  const out = [];
  for (const r of rows) {
    const a = new Date(r.created_at).getTime();
    const ticks = (cache.get(r.token_address) || []).filter(t => t.at >= a && t.at <= a + WIN30);
    if (!ticks.length) { out.push({ r, dead: true, n10: 0, n30: 0 }); continue; }
    const p0 = ticks[0].p;
    const in10 = ticks.filter(t => t.at <= a + WIN10);
    const seg10 = in10.length ? in10 : ticks;
    out.push({
      r,
      n10: in10.length, n30: ticks.length,
      max10: (Math.max(...seg10.map(t => t.p)) / p0 - 1) * 100,
      last10: (seg10[seg10.length - 1].p / p0 - 1) * 100,
      max30: (Math.max(...ticks.map(t => t.p)) / p0 - 1) * 100,
      last30: (ticks[ticks.length - 1].p / p0 - 1) * 100,
    });
  }
  return out;
}

function report(label, fwd) {
  const alive = fwd.filter(f => !f.dead);
  const dead = fwd.filter(f => f.dead);
  const thin = alive.filter(f => f.n10 < 3);
  const last30 = alive.map(f => f.last30).filter(v => v !== null);
  const last10 = alive.map(f => f.last10).filter(v => v !== null);
  const max30 = alive.map(f => f.max30).filter(v => v !== null);
  const max10 = alive.map(f => f.max10).filter(v => v !== null);
  const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '—';
  console.log(`\n===== ${label} =====`);
  console.log(`  买点 ${fwd.length}：有 tick ${alive.length}，10min 内无成交(死水) ${dead.length}，10min 内 <3 笔 ${thin.length}`);
  console.log(`  30min 末涨跌：中位 ${med(last30).toFixed(1)}%  均值 ${(sum(last30) / last30.length).toFixed(1)}%  | 亏(拦对) ${last30.filter(v => v < 0).length} ${pct(last30.filter(v => v < 0).length, last30.length)}  赚(误杀) ${last30.filter(v => v >= 0).length} ${pct(last30.filter(v => v >= 0).length, last30.length)}`);
  console.log(`  10min 末涨跌：中位 ${med(last10).toFixed(1)}%  均值 ${(sum(last10) / last10.length).toFixed(1)}%  | 亏 ${last10.filter(v => v < 0).length} ${pct(last10.filter(v => v < 0).length, last10.length)}`);
  console.log(`  30min 前向最大：中位 ${med(max30).toFixed(1)}%  翻倍(≥50%) ${max30.filter(v => v >= 50).length}`);
  console.log(`  10min 前向最大：中位 ${med(max10).toFixed(1)}%`);
  return { alive, dead, thin, last30, last10, max30, max10 };
}

async function main() {
  const per = [];
  for (const e of EXPS) {
    const rows = await loadSignals(e.id);
    const pts = dedupePoints(rows);
    const fwd = await forwardAll(pts);
    report(`${e.name}（信号 ${rows.length} / 去重买点 ${pts.length} / 去重票 ${new Set(pts.map(p => p.token_address)).size}）`, fwd);
    per.push({ name: e.name, fwd });
  }
  // 三窗合并（跨窗按 token+时刻去重，可能跨窗重复 → 再按 token+时刻全局去重）
  const allRows = [];
  for (const e of EXPS) allRows.push(...(await loadSignals(e.id)));
  const allPts = dedupePoints(allRows);
  const allFwd = await forwardAll(allPts);
  report(`三窗合并（信号 ${allRows.length} / 去重买点 ${allPts.length} / 去重票 ${new Set(allPts.map(p => p.token_address)).size}）`, allFwd);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
