/**
 * 通用引擎 A/B 票级对账（182 跑；零 DB 写）：基底 run vs 对拍 run
 *   node tmp-ab-compare.cjs --base <expId> --arm <expId> [--cases a,b,c]
 *   口径：票级 pnl=FIFO 剩余成本法；fire 快照只取首个已执行买入信号（T258 铁律）
 */
'use strict';
const path = require('path');
const ROOT = process.env.RICHER_ROOT || path.join(__dirname, '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const c = dbManager.getClient();
function arg(k) { const i = process.argv.indexOf('--' + k); return i >= 0 ? process.argv[i + 1] : undefined; }
const BASE = arg('base'), ARM = arg('arm');
const CASES = String(arg('cases') || '').split(',').filter(Boolean);
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
if (!BASE || !ARM) { console.error('用法: --base <expId> --arm <expId>'); process.exit(1); }

async function pageAll(table, select, eid) {
  const out = [];
  let last = null;
  for (;;) {
    let q = c.from(table).select(select).eq('experiment_id', eid).order('id', { ascending: true }).limit(1000);
    if (last) q = q.gt('id', last);
    let r = null;
    // 瞬时错误重试（Supabase「Could not query the database for the schema cache」等只读查询可重试；耗尽仍错=抛）
    for (let attempt = 1; ; attempt++) {
      r = await q;
      if (!r.error) break;
      if (attempt >= 6) throw new Error(`${table}: ${r.error.message}`);
      console.error(`  [retry ${attempt}/5] ${table}: ${r.error.message}`);
      await new Promise((res) => setTimeout(res, 3000 * attempt));
    }
    if (!r.data || r.data.length === 0) break;
    for (const x of r.data) out.push(x);
    if (r.data.length < 1000) break;
    last = r.data[r.data.length - 1].id;
  }
  return out;
}
async function loadRun(eid) {
  const trades = await pageAll('trades', 'id,token_address,trade_direction,input_amount,output_amount,created_at,executed_at', eid);
  const sigs = await pageAll('strategy_signals', 'id,token_address,reason,executed,created_at,metadata', eid);
  const byTok = new Map();
  for (const t of trades) {
    if (!byTok.has(t.token_address)) byTok.set(t.token_address, []);
    byTok.get(t.token_address).push(t);
  }
  const acc = new Map();
  for (const [tok, ts] of byTok) {
    const rows = [...ts].sort((a, b) =>
      (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at))
      || (new Date(a.executed_at || 0) - new Date(b.executed_at || 0))
      || String(a.id).localeCompare(String(b.id)));
    const q = [];
    let spent = 0, recv = 0, nTrades = ts.length;
    for (const t of rows) {
      if ((t.trade_direction || 'buy') === 'buy') {
        const out = parseFloat(t.output_amount || 0), inp = parseFloat(t.input_amount || 0);
        if (out > 0) { q.push({ amt: out, cost: inp }); spent += inp; }
      } else {
        let rem = parseFloat(t.input_amount || 0);
        recv += parseFloat(t.output_amount || 0);
        while (rem > 0 && q.length > 0) {
          const b = q[0];
          const s = Math.min(rem, b.amt);
          b.cost -= (b.cost / b.amt) * s; b.amt -= s; rem -= s;
          if (b.amt <= 1e-8) q.shift();
        }
      }
    }
    let rc = 0;
    for (const b of q) rc += b.cost;
    if (spent > 0) acc.set(tok, { pnl: recv + rc - spent, spend: spent, nTrades });
  }
  const snapOf = new Map();
  for (const s of sigs) {
    if (!String(s.reason || '').includes('买入')) continue;
    const ex = s.executed === true || (s.metadata && s.metadata.execution_status === 'executed');
    if (!ex || snapOf.has(s.token_address)) continue;
    const tf = s.metadata && s.metadata.trendFactors;
    snapOf.set(s.token_address, {
      reason: s.reason, at: s.created_at, tf: tf || null,
      pt: (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || null,
    });
  }
  const rows = new Map();
  for (const [tok, a] of acc) rows.set(tok, { tok, ...a, ...(snapOf.get(tok) || { reason: null, at: null, tf: null, pt: null }) });
  return rows;
}
// 官方口径（ExperimentStatsService.calculateStatsFromReturns 同款）：胜=returnRate>0、负=<0、零=未平/保本不计胜负；胜率=胜/总票
function stat(arr) {
  let lossN = 0, lossP = 0, winN = 0, winP = 0, flatN = 0, spend = 0;
  for (const x of arr) {
    spend += x.spend;
    if (x.pnl < 0) { lossN++; lossP += x.pnl; }
    else if (x.pnl > 0) { winN++; winP += x.pnl; }
    else flatN++;
  }
  const net = lossP + winP;
  return { n: arr.length, lossN, winN, flatN, net, spend, roi: spend > 0 ? net / spend * 100 : 0, winRate: arr.length ? winN / arr.length * 100 : 0 };
}
const line = (label, s) => `${label.padEnd(10)}${String(s.n).padStart(4)}票 胜率${s.winRate.toFixed(1).padStart(4)}%（胜${s.winN}/负${s.lossN}/零${s.flatN}） 净${s.net >= 0 ? '+' : ''}${s.net.toFixed(4)}B 投入${s.spend.toFixed(2)}B ROI${s.roi >= 0 ? '+' : ''}${s.roi.toFixed(2)}%`;
const pbBucket = (x) => { const v = x.tf ? num(x.tf.launchMaxPullbackPct) : null; return v === null ? 'null' : (v === 0 ? 'A无回调' : (v < 8 ? 'B浅回调' : 'C深回调')); };
async function main() {
  const [base, arm] = await Promise.all([loadRun(BASE), loadRun(ARM)]);
  console.log(`基底 ${BASE}\n对拍 ${ARM}`);
  const bAll = [...base.values()], aAll = [...arm.values()];
  const sb = stat(bAll), sa = stat(aAll);
  console.log(line('基底', sb));
  console.log(line('对拍', sa));
  console.log(`Δ 票 ${sa.n - sb.n >= 0 ? '+' : ''}${sa.n - sb.n}  Δ净 ${(sa.net - sb.net) >= 0 ? '+' : ''}${(sa.net - sb.net).toFixed(4)}B  ΔROI ${(sa.roi - sb.roi) >= 0 ? '+' : ''}${(sa.roi - sb.roi).toFixed(2)}pt  Δ胜率 ${(sa.winRate - sb.winRate) >= 0 ? '+' : ''}${(sa.winRate - sb.winRate).toFixed(1)}pt  Δ投入 ${(sa.spend - sb.spend).toFixed(2)}B`);
  const onlyB = bAll.filter((x) => !arm.has(x.tok));
  const onlyA = aAll.filter((x) => !base.has(x.tok));
  const both = bAll.filter((x) => arm.has(x.tok));
  console.log(`\n共同票 ${both.length}：Δpnl 合计 ${both.reduce((a, x) => a + arm.get(x.tok).pnl - x.pnl, 0) >= 0 ? '+' : ''}${both.reduce((a, x) => a + arm.get(x.tok).pnl - x.pnl, 0).toFixed(4)}B（其中 pnl 有变化 ${both.filter((x) => Math.abs(arm.get(x.tok).pnl - x.pnl) > 1e-9).length} 票）`);
  console.log(`仅基底买 ${line('', stat(onlyB)).trim()}`);
  const byBucket = new Map();
  for (const x of onlyB) { const k = pbBucket(x) + '|' + (x.pt || '?'); if (!byBucket.has(k)) byBucket.set(k, []); byBucket.get(k).push(x); }
  for (const [k, arr] of [...byBucket.entries()].sort((a, b) => b[1].length - a[1].length)) console.log(`    ${k.padEnd(40)} ${line('', stat(arr)).trim()}`);
  console.log(`仅对拍买 ${line('', stat(onlyA)).trim()}`);
  const byLeg = new Map();
  for (const x of onlyA) { const k = String(x.reason || '?').slice(0, 22) + '|' + (x.pt || '?'); if (!byLeg.has(k)) byLeg.set(k, []); byLeg.get(k).push(x); }
  for (const [k, arr] of [...byLeg.entries()].sort((a, b) => b[1].length - a[1].length)) console.log(`    ${k.padEnd(52)} ${line('', stat(arr)).trim()}`);
  // 共同票中换腿/换点
  const moved = both.filter((x) => (x.reason || '') !== (arm.get(x.tok).reason || '') || (x.at || '') !== (arm.get(x.tok).at || ''));
  console.log(`共同票中首买腿/时点变化 ${moved.length} 票：Δpnl ${moved.reduce((a, x) => a + arm.get(x.tok).pnl - x.pnl, 0).toFixed(4)}B`);
  const chg = both.map((x) => ({ tok: x.tok, d: arm.get(x.tok).pnl - x.pnl, b: x.pnl, a: arm.get(x.tok).pnl, bAt: x.at, aAt: arm.get(x.tok).at, bucket: pbBucket(x), pt: x.pt })).filter((x) => Math.abs(x.d) > 1e-9).sort((p, q) => q.d - p.d);
  console.log(`共同票 pnl 变化 top8（对拍更赚）:`);
  for (const x of chg.slice(0, 8)) console.log(`    ${x.tok.slice(0, 10)} ${x.bucket} ${String(x.pt).slice(0, 16)} ${x.b.toFixed(4)} → ${x.a.toFixed(4)} (Δ${x.d >= 0 ? '+' : ''}${x.d.toFixed(4)}) 时刻 ${String(x.bAt).slice(11, 19)} → ${String(x.aAt).slice(11, 19)}`);
  console.log(`共同票 pnl 变化 bottom8（对拍更亏）:`);
  for (const x of chg.slice(-8)) console.log(`    ${x.tok.slice(0, 10)} ${x.bucket} ${String(x.pt).slice(0, 16)} ${x.b.toFixed(4)} → ${x.a.toFixed(4)} (Δ${x.d >= 0 ? '+' : ''}${x.d.toFixed(4)}) 时刻 ${String(x.bAt).slice(11, 19)} → ${String(x.aAt).slice(11, 19)}`);
  // 仅基底买的票明细（按 pnl 排序，两端）
  const ob = [...onlyB].sort((p, q) => p.pnl - q.pnl);
  console.log(`\n仅基底买：损失最大 6 / 收益最大 10`);
  for (const x of ob.slice(0, 6)) console.log(`    ${x.tok.slice(0, 10)} ${x.bucket} ${String(x.pt).slice(0, 16)} pnl=${x.pnl.toFixed(4)} pbMax=${x.tf ? num(x.tf.launchMaxPullbackPct) : null}`);
  for (const x of ob.slice(-10).reverse()) console.log(`    ${x.tok.slice(0, 10)} ${x.bucket} ${String(x.pt).slice(0, 16)} pnl=${x.pnl.toFixed(4)} pbMax=${x.tf ? num(x.tf.launchMaxPullbackPct) : null}`);
  if (CASES.length) {
    console.log('\n案源票:');
    for (const tok of CASES) {
      const b = base.get(tok), a = arm.get(tok);
      console.log(`  ${tok.slice(0, 10)} 基底 ${b ? b.pnl.toFixed(4) + ' ' + b.reason : '未买'} ｜ 对拍 ${a ? a.pnl.toFixed(4) + ' ' + a.reason + ' @' + String(a.at).slice(11, 19) : '未买'}`);
    }
  }
  // 回调深度三桶（基底 / 对拍）
  const pb = (x) => (x.tf ? num(x.tf.launchMaxPullbackPct) : null);
  for (const [name, rows] of [['基底', bAll], ['对拍', aAll]]) {
    const steady = rows.filter((x) => x.pt === 'steady_trend_climb');
    console.log(`\n== ${name} steady 票按回调深度分桶（launchMaxPullbackPct；官方胜率口径）==`);
    console.log('  ' + line('steady全体', stat(steady)));
    for (const [label, lo, hi] of [['A 从无≥5%回调', 0, 0.001], ['B 浅回调<8%', 0.001, 8], ['C 有≥8%回调', 8, 1e9]]) {
      const hit = steady.filter((x) => { const v = pb(x); return v !== null && v >= lo && v < hi; });
      if (hit.length) console.log('  ' + line(label, stat(hit)));
    }
  }
  // 官方 stats
  const { data: ex } = await c.from('experiments').select('id,status,stats').in('id', [BASE, ARM]);
  for (const x of ex.data || []) console.log(`\n官方 stats ${x.id.slice(0, 8)} ${x.status}: ${JSON.stringify(x.stats).slice(0, 500)}`);
}
main().catch((e) => { console.error('ERR', e && e.stack || e); process.exit(1); });
