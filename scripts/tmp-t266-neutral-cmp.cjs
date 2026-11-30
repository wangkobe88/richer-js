#!/usr/bin/env node
// 决策中性对拍（182 跑；只读）：两个实验的成交与信号逐笔比对（内容键，不比 uuid）
//   用途：T266 续修复（ensureTicksBlockTime）对 TPA 不激活的实验零行为变化——同配置两臂（去修复 / 带修复）
// 用法：node scripts/tmp-t266-neutral-cmp.cjs <实验A> <实验B>
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const [A, B] = process.argv.slice(2);
if (!A || !B) { console.error('用法: tmp-t266-neutral-cmp.cjs <实验A> <实验B>'); process.exit(1); }
async function page(db, table, expId, cols) {
  const out = []; let last = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const { data, error } = await db.from(table).select(cols).eq('experiment_id', expId).gt('id', last).order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(`${table}: ${error.message}`);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  return out;
}
const tradeKey = (t) => [t.token_address, t.trade_direction, t.created_at, Number(t.input_amount), Number(t.output_amount), t.input_currency, t.output_currency, t.trade_status].join('|');
const sigKey = (s) => [s.token_address, s.signal_type, s.created_at, s.executed === true ? 1 : 0].join('|');
function diff(name, ka, kb) {
  const ma = new Map(), mb = new Map();
  for (const k of ka) ma.set(k, (ma.get(k) || 0) + 1);
  for (const k of kb) mb.set(k, (mb.get(k) || 0) + 1);
  let onlyA = 0, onlyB = 0; const exA = [], exB = [];
  for (const [k, n] of ma) { const m = mb.get(k) || 0; if (n > m) { onlyA += n - m; if (exA.length < 5) exA.push(k); } }
  for (const [k, n] of mb) { const m = ma.get(k) || 0; if (n > m) { onlyB += n - m; if (exB.length < 5) exB.push(k); } }
  console.log(`   ${name}：A ${ka.length} / B ${kb.length} | 仅 A ${onlyA} / 仅 B ${onlyB}${onlyA || onlyB ? `\n      A 样例 ${exA.join('\n      ')}\n      B 样例 ${exB.join('\n      ')}` : '  ✓ 逐笔相同'}`);
  return onlyA + onlyB;
}
(async () => {
  const db = dbManager.getClient();
  const cfg = async (id) => { const { data } = await db.from('experiments').select('config,experiment_name').eq('id', id).single(); const c = typeof data.config === 'string' ? JSON.parse(data.config) : data.config; return { name: data.experiment_name, pack: c.strategyResolved && c.strategyResolved.version, resolvedAt: c.strategyResolved && c.strategyResolved.resolvedAt, tpaGate: c.tpaGate || null, bt: c.backtest }; };
  const [ca, cb, ta, tb, sa, sb] = await Promise.all([cfg(A), cfg(B), page(db, 'trades', A, 'id,token_address,trade_direction,created_at,input_amount,output_amount,input_currency,output_currency,trade_status'), page(db, 'trades', B, 'id,token_address,trade_direction,created_at,input_amount,output_amount,input_currency,output_currency,trade_status'), page(db, 'strategy_signals', A, 'id,token_address,signal_type,created_at,executed'), page(db, 'strategy_signals', B, 'id,token_address,signal_type,created_at,executed')]);
  console.log(`A ${A.slice(0, 8)} ${ca.name} | 主包 v${ca.pack}（${ca.resolvedAt}）| tpaGate ${JSON.stringify(ca.tpaGate)}`);
  console.log(`B ${B.slice(0, 8)} ${cb.name} | 主包 v${cb.pack}（${cb.resolvedAt}）| tpaGate ${JSON.stringify(cb.tpaGate)}`);
  if (ca.pack !== cb.pack) console.log('   ⚠ 两臂主包版本不同——对拍无效');
  let d = 0;
  d += diff('成交 trades', ta.map(tradeKey), tb.map(tradeKey));
  const byType = (arr) => { const m = {}; for (const s of arr) m[s.signal_type] = (m[s.signal_type] || 0) + 1; return m; };
  console.log(`   信号分布 A ${JSON.stringify(byType(sa))} / B ${JSON.stringify(byType(sb))}`);
  for (const t of ['BUY', 'SELL', 'OBSERVE']) {
    const ka = sa.filter((s) => s.signal_type === t).map(sigKey), kb = sb.filter((s) => s.signal_type === t).map(sigKey);
    if (ka.length || kb.length) d += diff(`信号 ${t}`, ka, kb);
  }
  console.log(d === 0 ? '\n✅ 决策中性：成交与信号逐笔相同' : `\n❌ 不中性：差异键 ${d} 个`);
  process.exit(d === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
