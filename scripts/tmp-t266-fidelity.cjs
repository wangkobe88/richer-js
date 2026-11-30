#!/usr/bin/env node
/**
 * T266 模拟器保真度对拍（182 跑；只读）：TPA 臂引擎实验的买信号 vs 模拟器逐票评估
 *   引擎侧：strategy_signals 买信号的 metadata.tpaGate（score / hit；asOf=信号时刻）——每票取「首个 assessed 信号」；
 *   模拟侧：tmp-tpa-rule-sim.cjs --step=lines --dump=<file> 的逐票行（基线臂该票首个买入时刻的 TpaGateService.evaluate）。
 *   ① 两侧规模（评估票 / 放行 / 成交）② 同一评估时刻的票：分数是否逐票相同（模拟器=引擎的保真度）
 *   ③ 时刻不同的票：时刻差分布 ④ 引擎成交票 vs 模拟放行集
 * 用法：node scripts/tmp-t266-fidelity.cjs <tpa臂实验 id> <dump 文件> [臂名=w1003]
 */
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const fs = require('fs');
const { dbManager } = require('../src/services/dbManager');
const [EXP, DUMP, ARM = 'w1003'] = process.argv.slice(2);
if (!EXP || !DUMP) { console.error('用法: tmp-t266-fidelity.cjs <tpa臂实验 id> <dump 文件> [臂名]'); process.exit(1); }
const LINE = 2;
const norm = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : null; };

(async () => {
  const db = dbManager.getClient();
  // ── 模拟侧 ──
  const sim = new Map();   // tok → { at, status, score, pnl }
  for (const l of fs.readFileSync(DUMP, 'utf8').split('\n')) {
    if (!l) continue;
    const r = JSON.parse(l);
    if (r.arm === ARM) sim.set(r.tok.toLowerCase(), { at: norm(r.at), status: r.status, score: r.score, pnl: r.pnl || 0 });
  }
  // ── 引擎侧：买信号 keyset 分页 ──
  const per = new Map();   // tok → { firstAt, first:{score,hit,at,executed}, assessed, hit, pass, executed, signals, statuses }
  let last = '00000000-0000-0000-0000-000000000000', buySignals = 0, noGate = 0;
  for (;;) {
    const { data, error } = await db.from('strategy_signals').select('id,token_address,signal_type,executed,created_at,metadata')
      .eq('experiment_id', EXP).gt('id', last).order('id', { ascending: true }).limit(1000);
    if (error) throw new Error('signals: ' + error.message);
    if (!data || !data.length) break;
    for (const s of data) {
      if (s.signal_type !== 'BUY') continue;
      buySignals++;
      const tok = (s.token_address || '').toLowerCase();
      let e = per.get(tok);
      if (!e) { e = { firstAt: null, first: null, assessed: 0, hit: 0, pass: 0, executed: false, signals: 0, statuses: {} }; per.set(tok, e); }
      e.signals++;
      if (s.executed) e.executed = true;
      const g = s.metadata && s.metadata.tpaGate;
      if (!g) { noGate++; continue; }
      e.statuses[g.status] = (e.statuses[g.status] || 0) + 1;
      if (g.status !== 'assessed') continue;
      e.assessed++;
      if (g.hit) e.hit++; else e.pass++;
      const at = norm(s.created_at);
      if (!e.first || at < e.firstAt) { e.firstAt = at; e.first = { score: g.score, hit: !!g.hit, at: s.created_at, executed: !!s.executed }; }
    }
    if (data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  const toks = [...per.entries()];
  const assessedToks = toks.filter(([, e]) => e.assessed > 0);
  const passToks = toks.filter(([, e]) => e.pass > 0);
  const tradedToks = toks.filter(([, e]) => e.executed).map(([t]) => t);
  const st = {}; for (const [, e] of toks) for (const [k, v] of Object.entries(e.statuses)) st[k] = (st[k] || 0) + v;
  const simAssessed = [...sim.entries()].filter(([, r]) => r.status === 'assessed');
  const simPassSet = new Set(simAssessed.filter(([, r]) => r.score > LINE).map(([t]) => t));
  const sum = (arr) => arr.reduce((a, t) => a + ((sim.get(t) || {}).pnl || 0), 0);

  console.log('══ ① 规模 ══');
  console.log(`   引擎臂 ${EXP.slice(0, 8)}：买信号 ${buySignals}（无 tpaGate 段 ${noGate}）| tpaGate.status ${JSON.stringify(st)}`);
  console.log(`   引擎：有买信号的票 ${toks.length} / 评估过的票 ${assessedToks.length}（首个评估信号被拦 ${assessedToks.filter(([, e]) => e.first.hit).length}）/ 放行过至少一次的票 ${passToks.length} / 成交票 ${tradedToks.length}`);
  console.log(`   模拟（臂 ${ARM}）：成交票 ${sim.size} / 评估过 ${simAssessed.length} / 基线首买时刻放行（score>${LINE}）${simPassSet.size}`);

  console.log('\n══ ② 同一评估时刻的票：分数对拍 ══');
  let same = 0, eq = 0; const diffs = [];
  for (const [tok, e] of assessedToks) {
    const r = sim.get(tok);
    if (!r || r.status !== 'assessed' || r.at !== e.firstAt) continue;
    same++;
    if (Math.abs(r.score - e.first.score) <= 1e-6) eq++;
    else if (diffs.length < 8) diffs.push({ tok: tok.slice(0, 10), at: e.first.at, sim: r.score, eng: e.first.score });
  }
  console.log(`   两边首个评估时刻相同的票 ${same}：分数相同 ${eq} / 不同 ${same - eq}${diffs.length ? ' | 样例 ' + JSON.stringify(diffs) : ''}`);
  const noSig = [...sim.keys()].filter((t) => !per.has(t)).length;
  console.log(`   模拟里有、引擎臂里无任何买信号的票 ${noSig}（未到 TPA：被前门 FP 拦在 TPA 之前 / 发射节流）`);

  const deltas = [];
  for (const [tok, e] of assessedToks) { const r = sim.get(tok); if (r && r.status === 'assessed') deltas.push(Math.round((e.firstAt - r.at) / 1000)); }
  deltas.sort((a, b) => a - b);
  const q = (p) => (deltas.length ? deltas[Math.min(deltas.length - 1, Math.floor(deltas.length * p))] : '-');
  console.log(`\n══ ③ 评估时刻差（引擎首个评估信号 − 基线首买时刻，秒；${deltas.length} 票）══`);
  console.log(`   p10 ${q(0.1)} / p25 ${q(0.25)} / p50 ${q(0.5)} / p75 ${q(0.75)} / p90 ${q(0.9)} | 持平 ${deltas.filter((d) => d === 0).length} / 引擎更早 ${deltas.filter((d) => d < 0).length} / 引擎更晚 ${deltas.filter((d) => d > 0).length}`);

  console.log('\n══ ④ 引擎成交票 vs 模拟首买时刻放行集 ══');
  const both = tradedToks.filter((t) => simPassSet.has(t));
  const simOnly = [...simPassSet].filter((t) => !tradedToks.includes(t));
  const firstHit = (t) => per.has(t) && per.get(t).first && per.get(t).first.hit;
  const passedNotTraded = (t) => per.has(t) && per.get(t).pass > 0 && !per.get(t).executed;
  console.log(`   引擎成交 ${tradedToks.length} 票：模拟首买时刻也放行 ${both.length}；模拟首买时刻被拦、引擎在更晚信号放行并成交 ${tradedToks.length - both.length}`);
  console.log(`   模拟放行 ${simPassSet.size} 票里引擎未成交 ${simOnly.length}：引擎首个评估信号被拦 ${simOnly.filter(firstHit).length} / 放行过但未执行（后门拦 / 耗尽）${simOnly.filter(passedNotTraded).length} / 引擎臂无买信号 ${simOnly.filter((t) => !per.has(t)).length}`);
  console.log(`   按基线票级盈亏计：引擎成交票 Σ ${sum(tradedToks).toFixed(3)}（${tradedToks.length} 票）/ 模拟放行集 Σ ${sum([...simPassSet]).toFixed(3)}（${simPassSet.size} 票）/ 基线全部 Σ ${sum([...sim.keys()]).toFixed(3)}（${sim.size} 票）`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
