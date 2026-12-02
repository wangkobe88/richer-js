#!/usr/bin/env node
/**
 * T292 两条显式激活臂的三窗快照重放（本地复算，零 DB）：对三窗基线（主包 v88）执行交易的 402 张票的
 * 成交买信号 fire 因子表，按**现行注册表 policy 经引擎同款分派**（gate-layer resolveGateActivation →
 * evaluateFactorPreBuy opts）重放因子门，统计两臂各拦多少、拦了谁、与诊断口径（仅看两键）是否逐票一致。
 * 用法：node scripts/tmp-t292-replay.cjs <快照目录>   （快照=tmp-tallshort-extract.cjs 在 182 抽的 exec-<实验8位>.json.gz）
 */
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const PTR = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const D = process.argv[2];
if (!D || !fs.existsSync(D)) { console.error('用法：node scripts/tmp-t292-replay.cjs <快照目录>'); process.exit(2); }
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  return {
    ...(a.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
    ...(a.fp !== 'skip' && a.fpExempt.length ? { armExempt: a.fpExempt } : {}),
    ...(a.fp === 'skip' && a.fpActiveArms.length ? { armAllow: a.fpActiveArms } : {}),
    ...(a.fp !== 'skip' && a.fpActiveArms.length ? { armAdd: a.fpActiveArms } : {}),
  };
};
const byId = Object.fromEntries(PTR.POINT_TYPES.map((t) => [t.id, t]));
console.log(`代码版本：FP ${FP.FACTOR_PREBUY_VERSION} / 注册表 ${PTR.POINT_TYPE_VERSION}`);
console.log(`steady 激活清单：${JSON.stringify(byId.steady_trend_climb.policy.factorCheckArmActivate)}`);
const FILES = [['w1003', 'exec-43227afc.json.gz'], ['w1019', 'exec-ced31084.json.gz'], ['w1102', 'exec-a47a80a9.json.gz']];
const rows = [];
for (const [w, f] of FILES) {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(D, f))));
  for (const T of raw.tokens) {
    const sig = T.firstExec; const tf = (sig.metadata && sig.metadata.trendFactors) || {};
    const tr = raw.trades[T.addr] || [];
    let buy = 0; let sell = 0;
    for (const t of tr) { if (t.success !== true && t.success !== 'true') continue; if (t.trade_direction === 'buy') buy += Number(t.input_amount); else if (t.trade_direction === 'sell') sell += Number(t.output_amount); }
    rows.push({ w, addr: T.addr, sym: T.sym, type: sig.type, tf, pnl: sell - buy, ret: buy > 0 ? (sell - buy) / buy * 100 : null });
  }
}
const stat = (a) => ({ n: a.length, wins: a.filter((r) => r.pnl > 1e-9).length, pnl: a.reduce((s, r) => s + r.pnl, 0), bigWin: a.filter((r) => r.ret >= 30).length, bigLoss: a.filter((r) => r.ret <= -10).length });
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
let mismatch = 0;
const summary = {};
for (const r of rows) {
  const policy = (byId[r.type] || {}).policy || {};
  const res = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(policy), trendFactors: r.tf });
  const gS = res.gates.find((g) => g.id === 'rise_leg_too_short'); const gH = res.gates.find((g) => g.id === 'rise_leg_start_high');
  const blockedBy = gS && gS.blocked ? 'rise_leg_too_short' : (gH && gH.blocked ? 'rise_leg_start_high' : null);
  // 诊断口径（只看两键 + 类型是否激活）：与门层重放逐票对账
  const act = policy.factorCheckArms === 'skip' && Array.isArray(policy.factorCheckArmActivate) && (policy.factorCheckArmActivate.includes('rise_leg_too_short') || policy.factorCheckArmActivate.includes('rise_leg_start_high'));
  const rawShort = isNum(r.tf.riseLegSec) && r.tf.riseLegSec < 30; const rawHigh = isNum(r.tf.riseLegStartVsFirstPct) && r.tf.riseLegStartVsFirstPct > 30;
  const expect = act ? (rawShort ? 'rise_leg_too_short' : (rawHigh ? 'rise_leg_start_high' : null)) : null;
  if (expect !== blockedBy || !!(gS && gS.hit) !== rawShort || !!(gH && gH.hit) !== rawHigh) { mismatch++; console.log(`  ✗ 不一致 ${r.sym} ${r.addr} type=${r.type} legSec=${r.tf.riseLegSec} svf=${r.tf.riseLegStartVsFirstPct} 期望=${expect} 实际=${blockedBy}`); }
  r.blockedBy = blockedBy; r.rawShort = rawShort; r.rawHigh = rawHigh;
  const k = r.type; (summary[k] = summary[k] || { n: 0, shortHit: 0, highHit: 0, blocked: [] });
  summary[k].n++; if (rawShort) summary[k].shortHit++; if (rawHigh) summary[k].highHit++; if (blockedBy) summary[k].blocked.push(r);
}
console.log(`\n重放 ${rows.length} 张（三窗 v88 执行交易的票）；门层重放 vs 诊断口径逐票对账不一致 ${mismatch} 张`);
for (const [k, v] of Object.entries(summary)) {
  const b = v.blocked; const s = stat(b);
  console.log(`  ${k.padEnd(26)} ${String(v.n).padStart(3)} 张｜原始命中：腿龄<30s ${String(v.shortHit).padStart(3)} / 起点>30% ${String(v.highHit).padStart(2)}｜${v.blocked.length ? `有效拦截 ${b.length} 张（胜 ${s.wins}｜Σ ${f4(s.pnl)} B｜大赢 ${s.bigWin}｜大亏 ${s.bigLoss}）` : '未激活 → 0 拦截'}`);
}
const st = rows.filter((r) => r.type === 'steady_trend_climb');
const base = stat(st); const blk = st.filter((r) => r.blockedBy); const keep = st.filter((r) => !r.blockedBy); const ks = stat(keep);
console.log(`\n持续上涨 ${st.length} 张：基线 Σ ${f4(base.pnl)} B｜胜 ${base.wins}｜ROI ${(base.pnl / (st.length * 0.2) * 100).toFixed(2)}%`);
console.log(`  拦掉 ${blk.length} 张：Σ ${f4(stat(blk).pnl)} B｜胜 ${stat(blk).wins}｜大赢 ${stat(blk).bigWin}｜大亏 ${stat(blk).bigLoss}｜逐窗 ${['w1003', 'w1019', 'w1102'].map((w) => { const c = blk.filter((r) => r.w === w); return `${f4(stat(c).pnl)}(${c.length})`; }).join(' / ')}`);
console.log(`  留下 ${keep.length} 张：Σ ${f4(ks.pnl)} B｜胜 ${ks.wins}｜ROI ${(ks.pnl / (keep.length * 0.2) * 100).toFixed(2)}%`);
for (const arm of ['rise_leg_too_short', 'rise_leg_start_high']) {
  const a = blk.filter((r) => r.blockedBy === arm); const s = stat(a);
  console.log(`  其中 ${arm.padEnd(20)} ${a.length} 张｜胜 ${s.wins}｜Σ ${f4(s.pnl)} B｜大赢 ${s.bigWin}｜大亏 ${s.bigLoss}｜逐窗 ${['w1003', 'w1019', 'w1102'].map((w) => { const c = a.filter((r) => r.w === w); return `${f4(stat(c).pnl)}(${c.length})`; }).join(' / ')}`);
}
console.log('\n被拦逐票（按臂、收益降序）：');
for (const arm of ['rise_leg_too_short', 'rise_leg_start_high']) {
  console.log(`  ■ ${arm}`);
  for (const r of blk.filter((x) => x.blockedBy === arm).sort((a, b) => b.ret - a.ret)) console.log(`     ${r.sym.padEnd(12).slice(0, 12)} ${r.addr.slice(0, 10)}…${r.addr.slice(-4)} ${r.w} 腿龄 ${String(r.tf.riseLegSec).padStart(6)}s 起点 ${String(r.tf.riseLegStartVsFirstPct).padStart(6)}% → ${(r.ret >= 0 ? '+' : '') + r.ret.toFixed(1)}% ${f4(r.pnl)}B`);
}
