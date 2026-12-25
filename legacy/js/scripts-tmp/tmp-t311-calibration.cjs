// T311 流通量门槛校准 v3：逐 token 查 fire 后最高价（.gt block_time + order desc limit 1），避开行数上限
require('dotenv').config({ path: './config/.env' });
const { createClient } = require('@supabase/supabase-js');
const c = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY);
const ARMS = ['bundle_extreme', 'holder_quiet_unload'];

async function main() {
  const args = process.argv.slice(2);
  if (!args.length) { const { data } = await c.from('experiments').select('id,experiment_name,status').eq('trading_mode','backtest'); for (const e of data) console.log(`  ${e.id}  ${e.status}  ${e.experiment_name}`); return; }

  const rows = [];
  for (const expId of args) {
    const { data, error } = await c.from('strategy_signals')
      .select('id, token_address, metadata, created_at')
      .eq('experiment_id', expId).eq('signal_type', 'BUY');
    if (error) { console.log('SIGERR', error.message); return; }
    for (const s of data) {
      const md = s.metadata || {};
      const gates = (md.factorCheck && md.factorCheck.gates) || [];
      const hit = gates.filter((g) => ARMS.includes(g.id) && g.blocked === true);
      if (!hit.length) continue;
      const tf = md.trendFactors || {};
      rows.push({ token: s.token_address, arms: hit.map(h => h.id), ltb: typeof tf.lifetimeBuyVolumeBnb === 'number' ? tf.lifetimeBuyVolumeBnb : null, fireBnb: typeof tf.currentPriceBnb === 'number' ? tf.currentPriceBnb : null, fireAt: s.created_at });
    }
  }
  console.log(`被 ${ARMS.join('/')} 拦下的 BUY 信号：${rows.length}`);
  const byArm = {}; for (const r of rows) for (const a of r.arms) byArm[a] = (byArm[a]||0)+1;
  console.log('分臂（可重叠）：', JSON.stringify(byArm));

  // 逐 token 查 fire 后最高价
  const seen = new Map(); for (const r of rows) if (!seen.has(r.token)) seen.set(r.token, r);
  const tokens = [...seen.keys()];
  const out = [];
  for (const tok of tokens) {
    const r = seen.get(tok);
    const { data, error } = await c.from('wss_price_ticks')
      .select('price_bnb').eq('token_address', tok).gt('block_time', r.fireAt)
      .order('price_bnb', { ascending: false }).limit(1);
    if (error) { console.log('TICKERR', tok, error.message); return; }
    const maxBnb = data && data.length ? Number(data[0].price_bnb) : 0;
    const maxGain = (r.fireBnb && maxBnb > 0) ? maxBnb / r.fireBnb - 1 : null;
    out.push({ ...r, maxGain });
  }
  console.log(`有 fire 后 tick 的 token：${out.filter(r => r.maxGain !== null).length}/${tokens.length}`);

  const buckets = [[0,2,'<2'],[2,5,'[2,5)'],[5,10,'[5,10)'],[10,20,'[10,20)'],[20,Infinity,'>=20']];
  console.log('\n桶 | n | 无fire后tick | +50% | +100% | +200% | +500%');
  for (const [lo,hi,label] of buckets) {
    const sel = out.filter((r) => r.ltb !== null && r.ltb >= lo && r.ltb < hi);
    const noTick = sel.filter(r => r.maxGain === null).length;
    const g = (x) => sel.filter((r) => r.maxGain !== null && r.maxGain >= x).length;
    console.log(`${label.padEnd(8)} | ${String(sel.length).padStart(2)} | ${String(noTick).padStart(9)} | ${String(g(0.5)).padStart(3)} | ${String(g(1)).padStart(4)} | ${String(g(2)).padStart(4)} | ${String(g(5)).padStart(4)}`);
  }
  const winners = out.filter((r) => r.maxGain !== null && r.maxGain >= 1).sort((a,b)=>(b.maxGain||0)-(a.maxGain||0));
  console.log(`\nfire 后 >=+100% 的 ${winners.length} 张：`);
  for (const r of winners) console.log(`  ${r.token}  ${r.arms.join('+')}  ltb=${r.ltb?.toFixed(2)}  maxGain=${(r.maxGain*100).toFixed(0)}%`);
}
main();
