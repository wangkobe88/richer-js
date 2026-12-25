// 临时分析（本地跑）：unfired_low_activity 类型被 act_front_low 拦下 vs 放行成交，
// 「若放行买入」的反事实前向涨幅（沿用 T175 tmp-act-front-gate-review.mjs 口径：
// 锚后前向 ticks 相对首笔价的最大涨幅 maxPct / 末价 lastPct，过滤 price_outlier）。
'use strict';
require('dotenv').config({ path: './config/.env' });
const { createClient } = require('@supabase/supabase-js');

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
const WIN = [600000, 1800000]; // 10min / 30min
const TICK_CAP = 4000;

async function loadGroup(filters) {
  let q = sb.from('strategy_signals').select('token_address, token_symbol, created_at, metadata');
  for (const f of filters) q = f(q);
  q = q.order('created_at', { ascending: true }).limit(5000);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data || [];
}

// 按 (token, 秒级时刻) 去重：同刻同票多腿视作同一买点
function dedupe(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const k = `${r.token_address}|${new Date(r.created_at).getTime()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

function stats(arr) {
  if (!arr.length) return null;
  const a = [...arr].sort((x, y) => x - y);
  const sum = a.reduce((s, v) => s + v, 0);
  const mean = sum / a.length;
  const med = a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  const pos = a.filter(v => v > 0).length;
  const neg = a.filter(v => v < 0).length;
  return {
    n: a.length, mean, med,
    p25: a[Math.floor(a.length * 0.25)], p75: a[Math.floor(a.length * 0.75)],
    min: a[0], max: a[a.length - 1],
    pos, neg, posRate: pos / a.length,
    crash: a.filter(v => v <= -50).length, // 腰斩
    boom: a.filter(v => v >= 50).length,   // 翻倍
  };
}

async function main() {
  const blocked = await loadGroup([
    q => q.filter('metadata->pointType->>type', 'eq', 'unfired_low_activity')
          .filter('metadata->gateLayer->primary->>code', 'eq', 'act_front_low')
          .eq('executed', false),
  ]);
  const passed = await loadGroup([
    q => q.filter('metadata->pointType->>type', 'eq', 'unfired_low_activity')
          .filter('metadata->gateLayer->>pass', 'eq', 'true'),
  ]);
  const B = dedupe(blocked);
  const P = dedupe(passed);
  console.log(`被拦组：信号 ${blocked.length} → 去重买点 ${B.length}（token ${new Set(B.map(r => r.token_address)).size}）`);
  console.log(`放行组：信号 ${passed.length} → 去重买点 ${P.length}（token ${new Set(P.map(r => r.token_address)).size}）`);

  // 按 token 分组，批量拉 [min_anchor, max_anchor + 30min] ticks
  async function evalGroup(name, rows) {
    const byTok = new Map();
    for (const r of rows) {
      const t = r.token_address;
      if (!byTok.has(t)) byTok.set(t, []);
      byTok.get(t).push(r);
    }
    const cache = new Map();
    for (const [tok, rs] of byTok) {
      const ats = rs.map(r => new Date(r.created_at).getTime());
      const lo = new Date(Math.min(...ats)).toISOString();
      const hi = new Date(Math.max(...ats) + WIN[1]).toISOString();
      const { data } = await sb.from('wss_price_ticks')
        .select('block_time,price_bnb,price_outlier')
        .eq('token_address', tok).gte('block_time', lo).lte('block_time', hi)
        .order('block_time', { ascending: true }).limit(TICK_CAP);
      cache.set(tok, (data || []).filter(t => t.price_bnb && !t.price_outlier).map(t => ({ at: new Date(t.block_time).getTime(), p: Number(t.price_bnb) })));
    }
    const out = { fwd: [], noTick: 0, thin: 0 };
    for (const r of rows) {
      const a = new Date(r.created_at).getTime();
      const ticks = (cache.get(r.token_address) || []).filter(t => t.at >= a && t.at <= a + WIN[1]);
      if (!ticks.length) { out.noTick++; continue; }
      const p0 = ticks[0].p;
      if (!p0) { out.noTick++; continue; }
      const in10 = ticks.filter(t => t.at <= a + WIN[0]);
      const seg = in10.length ? in10 : ticks;
      const seg30 = ticks;
      const fwd = {
        symbol: r.token_symbol, token: r.token_address.slice(0, 10),
        at: r.created_at,
        n10: in10.length, n30: ticks.length,
        p0,
        max10: (Math.max(...seg.map(t => t.p)) / p0 - 1) * 100,
        last10: (seg[seg.length - 1].p / p0 - 1) * 100,
        max30: (Math.max(...seg30.map(t => t.p)) / p0 - 1) * 100,
        last30: (seg30[seg30.length - 1].p / p0 - 1) * 100,
      };
      if (in10.length < 3) out.thin++;
      out.fwd.push(fwd);
    }
    console.log(`\n===== ${name} =====`);
    console.log(`买点 ${rows.length}：有 tick ${out.fwd.length}，10min 内无成交 ${out.noTick}，10min 内 <3 笔(死寂) ${out.thin}`);
    for (const [label, key] of [['10min 末涨跌', 'last10'], ['10min 前向最大', 'max10'], ['30min 末涨跌', 'last30'], ['30min 前向最大', 'max30']]) {
      const st = stats(out.fwd.map(f => f[key]).filter(v => Number.isFinite(v)));
      if (!st) continue;
      console.log(`  ${label}: n=${st.n} 中位=${st.med.toFixed(1)}% 均值=${st.mean.toFixed(1)}% 正=${st.pos}(${(st.posRate * 100).toFixed(1)}%) 腰斩(≤-50%)=${st.crash} 翻倍(≥50%)=${st.boom} 区间[${st.min.toFixed(1)}, ${st.max.toFixed(1)}]`);
    }
    return out;
  }

  const R1 = await evalGroup('被拦组（act_front_low 拦下的 unfired，反事实=放行买入）', B);
  const R2 = await evalGroup('放行组（unfired 但通过门层、实际成交）', P);

  // 放行组真实盈亏对照（trades 净额）
  const pnl = new Map();
  for (const r of P) {
    const { data: trs } = await sb.from('trades').select('token_address, trade_direction, input_amount, output_amount')
      .eq('token_address', r.token_address).gte('created_at', new Date(new Date(r.created_at).getTime() - 3600000).toISOString())
      .lte('created_at', new Date(new Date(r.created_at).getTime() + 3600000).toISOString()).limit(200);
    for (const t of trs || []) {
      const k = t.token_address;
      const o = pnl.get(k) || { buy: 0, sell: 0 };
      if (t.trade_direction === 'buy') o.buy += Number(t.input_amount) || 0;
      else o.sell += Number(t.output_amount) || 0;
      pnl.set(k, o);
    }
  }
  const nets = [...pnl.values()].map(o => o.sell - o.buy).filter(v => Number.isFinite(v));
  if (nets.length) {
    const st = stats(nets);
    console.log(`\n放行组 trades 净额（BNB，卖出-买入，n=${st.n} token）: 合计=${nets.reduce((s,v)=>s+v,0).toFixed(4)} 中位=${st.med.toFixed(4)} 正=${st.pos}(${(st.posRate*100).toFixed(1)}%)`);
  }
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
