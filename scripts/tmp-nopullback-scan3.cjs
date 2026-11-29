/**
 * 「创建即上涨·途中无回调」形态扫描 3（182 跑；集合窗=最新包 v72 run t259b-wash-w6 + w1003 全局窗）：
 *   ① 回调深度分桶（最新 run 复核）② 0.5 步细网格 ③ tick 级路径量（链上真序 block_number,log_index）
 *   ④ A 桶（从无 ≥5% 回调）内部定向子表（等额簇/单大户/捆绑集中度/单块买入集中度）
 *   ⑤ 候选切割线对 run 总账的影响
 */
'use strict';
const { dbManager } = require(process.env.RICHER_ROOT + '/src/services/dbManager');
const c = dbManager.getClient();
const RUNS = {
  '集合窗v72(90c1a6ef)': '90c1a6ef-7ca3-4909-9ed9-93cd869f3aae',
  'w1003窗(e5663a32)': 'e5663a32-9c94-4005-884f-84d839fbafec',
};
const CASES = [
  '0x8c8aa58a0bcd7993682117e6cdd23f1744917777',
  '0x222079e3d86ca1fe457ed0b3d1c4e9d2fba98888',
  '0xab53f52ea0a2f195f4ae9f5d8ed654e1a15d8888',
  '0x32b10257aba948a197f68e9766461ef06c1c7777',
  '0x72875527f15154a9a140328f2d0f2e5ff0897777',
];
async function pageAll(table, select, eid) {
  const out = [];
  let last = null;
  for (;;) {
    let q = c.from(table).select(select).eq('experiment_id', eid).order('id', { ascending: true }).limit(1000);
    if (last) q = q.gt('id', last);
    const r = await q;
    if (r.error) throw new Error(`${table}: ${r.error.message}`);
    if (!r.data || r.data.length === 0) break;
    for (const x of r.data) out.push(x);
    if (r.data.length < 1000) break;
    last = r.data[r.data.length - 1].id;
  }
  return out;
}
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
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
    let spent = 0, recv = 0;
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
    if (spent > 0) acc.set(tok, { pnl: recv + rc - spent, spend: spent });
  }
  const snapOf = new Map();
  for (const s of sigs) {
    if (!String(s.reason || '').includes('买入')) continue;
    const ex = s.executed === true || (s.metadata && s.metadata.execution_status === 'executed');
    if (!ex || snapOf.has(s.token_address)) continue;
    const tf = s.metadata && s.metadata.trendFactors;
    if (!tf) continue;
    snapOf.set(s.token_address, { tf, pt: (s.metadata.pointType && s.metadata.pointType.type) || null, fireMs: new Date(s.created_at).getTime() });
  }
  const rows = [];
  for (const [tok, a] of acc) {
    const sn = snapOf.get(tok);
    if (!sn) continue;
    rows.push({ tok, pnl: a.pnl, spend: a.spend, tf: sn.tf, pt: sn.pt, fireMs: sn.fireMs });
  }
  return { rows, traded: acc.size };
}
function stat(arr) {
  let lossN = 0, lossP = 0, winN = 0, winP = 0, spend = 0;
  for (const x of arr) { spend += x.spend; if (x.pnl < 0) { lossN++; lossP += x.pnl; } else { winN++; winP += x.pnl; } }
  const net = lossP + winP;
  return { n: arr.length, lossN, lossP, winN, winP, net, spend, roi: spend > 0 ? net / spend * 100 : 0, winRate: arr.length ? winN / arr.length * 100 : 0 };
}
const fmt = (s) => `${String(s.n).padStart(3)}票 胜率${s.winRate.toFixed(0).padStart(2)}% 输${s.lossP.toFixed(2)} 赢+${s.winP.toFixed(2)} 净${s.net >= 0 ? '+' : ''}${s.net.toFixed(3)} ROI${s.roi >= 0 ? '+' : ''}${s.roi.toFixed(1)}%`;
const pb = (x) => num(x.tf.launchMaxPullbackPct);
async function ticksOf(tok) {
  const out = []; let last = null;
  for (;;) {
    let q = c.from('wss_price_ticks').select('id,price_bnb,block_time,block_number,log_index,trade_type,bnb_amount,price_outlier').eq('token_address', tok).order('id', { ascending: true }).limit(1000);
    if (last) q = q.gt('id', last);
    const r = await q;
    if (r.error) throw new Error('ticks: ' + r.error.message);
    if (!r.data || r.data.length === 0) break;
    for (const x of r.data) out.push(x);
    if (r.data.length < 1000) break;
    last = r.data[r.data.length - 1].id;
  }
  out.sort((a, b) => (a.block_number - b.block_number) || (a.log_index - b.log_index));
  return out;
}
const qtl = (vals, p) => { if (!vals.length) return NaN; const v = [...vals].sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(v.length * p))]; };
function table(title, rows, f, cuts) {
  console.log(`\n=== ${title} ===`);
  for (const [lo, hi] of cuts) {
    const hit = rows.filter((x) => { const v = f(x); return v !== null && v >= lo && v < hi; });
    if (hit.length) console.log(`  [${String(lo).padStart(6)},${String(hi).padStart(7)}) ${fmt(stat(hit))}`);
  }
  const nul = rows.filter((x) => f(x) === null);
  if (nul.length) console.log(`  [  null            ) ${fmt(stat(nul))}`);
}
const bucketName = (x) => { const v = pb(x); return v === 0 ? 'A' : (v !== null && v < 8.5 ? 'B' : 'C'); };
async function main() {
  const merged = new Map();
  for (const [name, eid] of Object.entries(RUNS)) {
    const run = await loadRun(eid);
    for (const r of run.rows) merged.set(r.tok, r);
    console.log(`\n################ ${name} 成交票=${run.traded} 有快照=${run.rows.length}`);
    console.log('  全体   ' + fmt(stat(run.rows)));
    const steady = run.rows.filter((x) => x.pt === 'steady_trend_climb');
    console.log('  steady ' + fmt(stat(steady)));
    console.log('  --- 案源 5 票 ---');
    for (const tok of CASES) {
      const r = run.rows.find((x) => x.tok === tok);
      if (!r) { console.log('  ' + tok.slice(0, 10) + ' 本 run 未买'); continue; }
      console.log(`  ${tok.slice(0, 10)} pnl=${r.pnl.toFixed(4)} 桶=${bucketName(r)} pbN=${num(r.tf.launchPullbackN)} pbMax=${pb(r)} legStart=${num(r.tf.riseLegStartVsFirstPct)} age=${num(r.tf.tokenAgeSec).toFixed(0)}s curVs=${num(r.tf.currentVsLaunchPct).toFixed(1)}`);
    }
    table('steady：最大回调深度 launchMaxPullbackPct（0=从无 ≥5% 回调）', steady, pb, [[0, 0.001], [0.001, 8.5], [8.5, 999]]);
    console.log('\n  --- 候选切割线对 run 总账的影响（砍掉 0<回调深度<线 的票）---');
    console.log(`  ${'线'.padEnd(8)}${'现状'.padEnd(0)}`);
    console.log(`  ${'（不砍）'.padEnd(8)}${fmt(stat(run.rows))}`);
    for (const L of [7.5, 8, 8.5, 9, 9.5, 10]) {
      const keep = run.rows.filter((x) => { const v = pb(x); return !(x.pt === 'steady_trend_climb' && v !== null && v > 0 && v < L); });
      const rm = run.rows.filter((x) => { const v = pb(x); return x.pt === 'steady_trend_climb' && v !== null && v > 0 && v < L; });
      console.log(`  ${('<' + L).padEnd(8)}${fmt(stat(keep))}   ｜砍掉 ${fmt(stat(rm))}`);
    }
    console.log('  --- 对照：整个形态（回调深度<线，含从无回调）砍掉 ---');
    for (const L of [8.5]) {
      const keep = run.rows.filter((x) => { const v = pb(x); return !(x.pt === 'steady_trend_climb' && v !== null && v < L); });
      const rm = run.rows.filter((x) => { const v = pb(x); return x.pt === 'steady_trend_climb' && v !== null && v < L; });
      console.log(`  ${('全<' + L).padEnd(8)}${fmt(stat(keep))}   ｜砍掉 ${fmt(stat(rm))}`);
    }
  }
  const all = [...merged.values()];
  const steady = all.filter((x) => x.pt === 'steady_trend_climb');
  console.log(`\n################ 两窗合并去重 ${all.length} 票 / steady ${steady.length}`);
  table('合并 steady：0.5 步细网格', steady, pb, [[0, 0.001], [0.001, 5.5], [5.5, 6], [6, 6.5], [6.5, 7], [7, 7.5], [7.5, 8], [8, 8.5], [8.5, 9], [9, 9.5], [9.5, 10], [10, 11], [11, 12], [12, 999]]);
  // ③ tick 级路径量
  console.log('\n=== ③ tick 级路径量（合并 steady，fire 前，链上真序）===');
  const withPath = [];
  let done = 0;
  for (const x of steady) {
    if (++done % 100 === 0) console.log('  ...', done, '/', steady.length);
    const ticks = await ticksOf(x.tok);
    const pre = ticks.filter((t) => !t.price_outlier && new Date(t.block_time).getTime() <= x.fireMs && parseFloat(t.price_bnb) > 0);
    if (pre.length < 2) continue;
    let peak = 0, maxDD = 0, preBuy = 0, preSell = 0, maxTickDrop = 0, prev = null, downN3 = 0, atPeak = 0, n = 0;
    for (const t of pre) {
      const p = parseFloat(t.price_bnb);
      if (p > peak) peak = p;
      const dd = (peak - p) / peak * 100;
      if (dd > maxDD) maxDD = dd;
      if (dd < 0.5) atPeak++;
      n++;
      if (prev !== null) { const chg = (p / prev - 1) * 100; if (-chg > maxTickDrop) maxTickDrop = -chg; if (chg <= -3) downN3++; }
      const amt = parseFloat(t.bnb_amount || 0);
      if (t.trade_type === 'buy') preBuy += amt; else preSell += amt;
      prev = p;
    }
    const p0 = parseFloat(pre[0].price_bnb), pf = parseFloat(pre[pre.length - 1].price_bnb);
    const at = (sec) => { let v = null; for (const t of pre) { if (new Date(t.block_time).getTime() <= x.fireMs - sec * 1000) v = parseFloat(t.price_bnb); } return v === null ? p0 : v; };
    const rise = pf - p0;
    const p10 = at(10), p30 = at(30);
    withPath.push({ ...x, path: { maxDD, nPre: n, preBuy, preSell, sellShare: (preBuy + preSell) > 0 ? preSell / (preBuy + preSell) * 100 : 0, maxTickDrop, downN3, risePct: (pf / p0 - 1) * 100, last10Share: rise > 0 ? (pf - p10) / rise * 100 : null, last30Share: rise > 0 ? (pf - p30) / rise * 100 : null, atPeakShare: atPeak / n * 100 } });
  }
  console.log('  有路径量:', withPath.length);
  for (const b of ['A', 'B', 'C']) {
    const seg = withPath.filter((x) => bucketName(x) === b);
    console.log(`  ${b}桶 ${fmt(stat(seg))} ｜ tick级最大回撤中位 ${qtl(seg.map((x) => x.path.maxDD), 0.5).toFixed(2)}%  贴峰(距峰<0.5%)tick占比中位 ${qtl(seg.map((x) => x.path.atPeakShare), 0.5).toFixed(0)}%  fire前卖占比中位 ${qtl(seg.map((x) => x.path.sellShare), 0.5).toFixed(1)}%`);
  }
  const pTab = (title, f, cuts) => table(title, withPath, f, cuts);
  pTab('tick 级 fire 前最大回撤 %（全 steady）', (x) => x.path.maxDD, [[0, 0.001], [0.001, 2], [2, 4], [4, 6], [6, 8.5], [8.5, 12], [12, 20], [20, 999]]);
  pTab('tick 级 fire 前最大回撤 %（仅 A 桶）', (x) => bucketName(x) === 'A' ? x.path.maxDD : null, [[0, 0.001], [0.001, 2], [2, 4], [4, 5]]);
  pTab('tick 级 fire 前最大回撤 %（仅 B 桶）', (x) => bucketName(x) === 'B' ? x.path.maxDD : null, [[0, 8], [8, 10], [10, 12], [12, 15], [15, 999]]);
  pTab('末 10s 占 fire 前总涨幅 %（A+B 桶）', (x) => bucketName(x) !== 'C' ? x.path.last10Share : null, [[-999, 10], [10, 20], [20, 35], [35, 50], [50, 999]]);
  pTab('末 30s 占 fire 前总涨幅 %（A+B 桶）', (x) => bucketName(x) !== 'C' ? x.path.last30Share : null, [[-999, 40], [40, 60], [60, 80], [80, 999]]);
  pTab('fire 前卖占比 %（A+B 桶）', (x) => bucketName(x) !== 'C' ? x.path.sellShare : null, [[0, 0.001], [0.001, 5], [5, 10], [10, 20], [20, 999]]);
  pTab('fire 前 tick 贴峰占比 %（距峰<0.5% 的 tick 占比，A+B 桶）', (x) => bucketName(x) !== 'C' ? x.path.atPeakShare : null, [[0, 20], [20, 40], [40, 60], [60, 80], [80, 100.1]]);
  console.log('\n  --- 案源 5 票路径量 ---');
  for (const tok of CASES) {
    const x = withPath.find((y) => y.tok === tok);
    if (!x) { console.log('  ' + tok.slice(0, 10) + ' 缺'); continue; }
    const p = x.path;
    console.log(`  ${tok.slice(0, 10)} pnl=${x.pnl.toFixed(4)} 桶=${bucketName(x)} tick最大回撤=${p.maxDD.toFixed(2)}% 贴峰占比=${p.atPeakShare.toFixed(0)}% 笔数=${p.nPre} 买=${p.preBuy.toFixed(2)} 卖=${p.preSell.toFixed(2)} 卖占比=${p.sellShare.toFixed(1)}% 单笔最大跌=${p.maxTickDrop.toFixed(2)}% ≥3%跌笔=${p.downN3} 涨幅=${p.risePct.toFixed(1)}% 末10s占比=${p.last10Share === null ? '-' : p.last10Share.toFixed(0)}% 末30s占比=${p.last30Share === null ? '-' : p.last30Share.toFixed(0)}%`);
  }
  // ④ A 桶定向子表
  const A = steady.filter((x) => bucketName(x) === 'A');
  console.log(`\n=== ④ A 桶（从无 ≥5% 回调，${A.length} 票）内部定向子表 ===`);
  const sub = (title, f, cuts) => table(title, A, f, cuts);
  sub('等额簇钱包数 evenClusterWallets', (x) => num(x.tf.evenClusterWallets), [[0, 0.5], [0.5, 2], [2, 999]]);
  sub('等额簇持股% evenClusterHoldCircPct', (x) => num(x.tf.evenClusterHoldCircPct), [[0, 0.5], [0.5, 10], [10, 25], [25, 999]]);
  sub('第一大持仓% top1HolderCircPct', (x) => num(x.tf.top1HolderCircPct), [[0, 15], [15, 25], [25, 35], [35, 45], [45, 70], [70, 999]]);
  sub('捆绑簇持股% bundleClusterHoldCircPct', (x) => num(x.tf.bundleClusterHoldCircPct), [[0, 20], [20, 30], [30, 40], [40, 999]]);
  sub('单块最大买入占流通% maxBlockBuyCircPct', (x) => num(x.tf.maxBlockBuyCircPct), [[0, 15], [15, 25], [25, 35], [35, 999]]);
  sub('方向切换 swingDirSwitchN', (x) => num(x.tf.swingDirSwitchN), [[0, 0.5], [0.5, 1.5], [1.5, 999]]);
  sub('fire 前笔数 tradeCount', (x) => num(x.tf.tradeCount), [[0, 12], [12, 18], [18, 25], [25, 999]]);
  sub('对倒钱包数 washWalletCount', (x) => num(x.tf.washWalletCount), [[0, 0.5], [0.5, 2.5], [2.5, 4], [4, 999]]);
  sub('买笔占比% buyCountRatioPct', (x) => num(x.tf.buyCountRatioPct), [[0, 80], [80, 90], [90, 95], [95, 100.1]]);
  // ⑤ 全 steady：同样子表（看是否只是 A 桶特有）
  console.log(`\n=== ⑤ 对照：全 steady（${steady.length} 票）同键子表 ===`);
  const sub2 = (title, f, cuts) => table(title, steady, f, cuts);
  sub2('等额簇钱包数 evenClusterWallets', (x) => num(x.tf.evenClusterWallets), [[0, 0.5], [0.5, 2], [2, 999]]);
  sub2('第一大持仓% top1HolderCircPct', (x) => num(x.tf.top1HolderCircPct), [[0, 15], [15, 25], [25, 35], [35, 45], [45, 70], [70, 999]]);
  sub2('方向切换 swingDirSwitchN', (x) => num(x.tf.swingDirSwitchN), [[0, 0.5], [0.5, 1.5], [1.5, 2.5], [2.5, 999]]);
}
main().catch((e) => { console.error('ERR', e && e.stack || e); process.exit(1); });
