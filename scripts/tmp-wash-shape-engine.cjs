#!/usr/bin/env node
/**
 * 流水盘形状 × 引擎成交对拍（182 跑）：T264 两窗基线臂的票级盈亏，与形状普查候选规则求交。
 * 回答：引擎买过的票里，「直线砸盘」形状占亏损面多大、会不会把赢家的票也划进去。
 * 输入：data/tmp-wash-shape/*.tokens.jsonl（tmp-wash-shape-scan 产物）+ trades/strategy_signals
 * 用法（182）：node scripts/tmp-wash-shape-engine.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

const SHAPE_DIR = path.join(__dirname, '..', 'data', 'tmp-wash-shape');
const CASE = '0x4651d249efbfe7508456a3e4c13ec69926f77777';
const ARMS = [
  { name: '集合窗基线 9c4cf824', id: '9c4cf824-27cb-4fda-a90d-183746c46dab', tpa: false },
  { name: '集合窗TPA臂 216411d8', id: '216411d8-0000-0000-0000-000000000000', tpa: true },
  { name: 'w1003 基线 592b9f42', id: '592b9f42-a4d9-47cb-8005-d9339be164c2', tpa: false },
  { name: 'w1003 TPA臂 8f1718a3', id: '8f1718a3-0000-0000-0000-000000000000', tpa: true },
];

(async () => {
  const db = dbManager.getClient();
  // 形状产物
  const shape = new Map();
  // 窗口缓存优先于集合缓存（窗口=票全史；集合=同步时刻冻结快照，可能更短）
  const shapeFiles = fs.readdirSync(SHAPE_DIR).filter((x) => x.endsWith('.tokens.jsonl'))
    .sort((a, b) => (a.startsWith('win-') ? 0 : 1) - (b.startsWith('win-') ? 0 : 1));
  for (const f of shapeFiles) {
    for (const l of fs.readFileSync(path.join(SHAPE_DIR, f), 'utf8').split('\n').filter(Boolean)) {
      const t = JSON.parse(l);
      if (!shape.has(t.tok)) shape.set(t.tok, t);
    }
  }
  console.log(`形状产物票数 ${shape.size}`);

  // TPA 臂真实实验 id：按前缀查
  const ids = {};
  for (const a of ARMS) {
    if (a.id.includes('0000')) {
      const { data } = await db.from('experiments').select('id,name').like('id', a.id.slice(0, 8) + '%').limit(5);
      ids[a.name] = data && data[0] ? data[0].id : null;
      if (data && data[0]) console.log(`${a.name} → ${data[0].id} (${data[0].name})`);
    } else ids[a.name] = a.id;
  }

  const pct = (a, b) => (b > 0 ? (a / b * 100).toFixed(1) + '%' : '-');
  const rules = [
    ['现行wash/hmw', (t) => t.cat === 'wash' || t.cat === 'high_mcap_wash'],
    ['8s≤-30', (t) => t.dNR['8000'] != null && t.dNR['8000'] <= -30],
    ['8s≤-35', (t) => t.dNR['8000'] != null && t.dNR['8000'] <= -35],
    ['8s≤-40', (t) => t.dNR['8000'] != null && t.dNR['8000'] <= -40],
    ['8s≤-30∧同步≥4', (t) => t.dNR['8000'] != null && t.dNR['8000'] <= -30 && t.seg['8/-30'] && t.seg['8/-30'].syncMax >= 4],
    ['8s≤-35∧同步≥4', (t) => t.dNR['8000'] != null && t.dNR['8000'] <= -35 && t.seg['8/-35'] && t.seg['8/-35'].syncMax >= 4],
    ['8s≤-35∧同步≥6', (t) => t.dNR['8000'] != null && t.dNR['8000'] <= -35 && t.seg['8/-35'] && t.seg['8/-35'].syncMax >= 6],
    ['30s≤-35∧同步≥4', (t) => t.dNR['30000'] != null && t.dNR['30000'] <= -35 && t.seg['30/-35'] && t.seg['30/-35'].syncMax >= 4],
    ['30s≤-30', (t) => t.dNR['30000'] != null && t.dNR['30000'] <= -30],
  ];
  for (const a of ARMS) {
    const id = ids[a.name];
    if (!id) { console.log(`\n[${a.name}] 未找到实验`); continue; }
    // 成交（keyset 分页）
    const trades = [];
    let lastId = '00000000-0000-0000-0000-000000000000'; // id 为 uuid：keyset 起点用零 uuid
    for (;;) {
      const { data, error } = await db.from('trades').select('id,token_address,trade_direction,input_amount,output_amount,input_currency,output_currency,trade_status')
        .eq('experiment_id', id).gt('id', lastId).order('id', { ascending: true }).limit(1000);
      if (error) throw new Error(`trades: ${error.message}`);
      if (!data || !data.length) break;
      trades.push(...data);
      if (data.length < 1000) break;
      lastId = data[data.length - 1].id;
    }
    const byTok = new Map();
    for (const t of trades) {
      if (t.trade_status !== 'success') continue;
      const tok = (t.token_address || '').toLowerCase();
      let e = byTok.get(tok);
      if (!e) { e = { buy: 0, sell: 0 }; byTok.set(tok, e); }
      if (t.trade_direction === 'buy') e.buy += Number(t.input_amount) || 0; else e.sell += Number(t.output_amount) || 0;
    }
    const rows = [...byTok.entries()].map(([tok, e]) => ({ tok, pnl: e.sell - e.buy, cost: e.buy }));
    const losers = rows.filter((r) => r.pnl < -1e-9), winners = rows.filter((r) => r.pnl > 1e-9);
    const sum = (arr) => arr.reduce((s, r) => s + r.pnl, 0);
    console.log(`\n══ ${a.name}：成交 ${trades.length} 笔 / 票 ${rows.length} | 亏 ${losers.length}（Σ${sum(losers).toFixed(4)}） 赢 ${winners.length}（Σ${sum(winners).toFixed(4)}）| 净 ${sum(rows).toFixed(4)}`);
    console.log('   规则                 命中票  其中亏(Σpnl)          其中赢(Σpnl)         占亏损票  亏损面覆盖(Σ亏/总亏)');
    for (const [name, fn] of rules) {
      const hit = rows.filter((r) => shape.has(r.tok) && fn(shape.get(r.tok)));
      const hl = hit.filter((r) => r.pnl < -1e-9), hw = hit.filter((r) => r.pnl > 1e-9);
      console.log(`   ${name.padEnd(18)} ${String(hit.length).padStart(5)}   ${String(hl.length).padStart(4)}(${sum(hl).toFixed(4).padStart(9)})      ${String(hw.length).padStart(4)}(${sum(hw).toFixed(4).padStart(9)})     ${pct(hl.length, losers.length).padStart(7)}   ${pct(-sum(hl), -sum(losers))}`);
    }
    const noShape = rows.filter((r) => !shape.has(r.tok)).length;
    console.log(`   （无形状产物的成交票 ${noShape}）`);
    // 案源票
    const cs = rows.find((r) => r.tok === CASE);
    if (cs) console.log(`   案源 ${CASE.slice(0, 10)}：投入 ${cs.cost.toFixed(3)} pnl ${cs.pnl.toFixed(4)}`);
    // TPA 臂：已执行买信号的 tpaGate 分布（盈亏对照）
    if (a.tpa) {
      const sigs = [];
      let lid = '00000000-0000-0000-0000-000000000000';
      for (;;) {
        const { data, error } = await db.from('strategy_signals').select('id,token_address,executed,metadata')
          .eq('experiment_id', id).eq('action', 'BUY').gt('id', lid).order('id', { ascending: true }).limit(1000);
        if (error) throw new Error(`signals: ${error.message}`);
        if (!data || !data.length) break;
        sigs.push(...data);
        if (data.length < 1000) break;
        lid = data[data.length - 1].id;
      }
      const seen = new Set();
      const recs = [];
      for (const s of sigs) {
        const tok = (s.token_address || '').toLowerCase();
        const g = s.metadata && s.metadata.tpaGate;
        if (!g || g.status !== 'assessed' || seen.has(tok)) continue;
        seen.add(tok);
        recs.push({ tok, score: g.score, ratio: g.ratio, ratioInfinite: g.ratioInfinite, zhuangPct: g.zhuangPct, newWalletPct: g.newWalletPct, retailPct: g.retailPct, neutralPct: g.neutralPct, hit: g.hit, holders: g.holdersAnalyzed, executed: s.executed });
      }
      console.log(`   TPA 已评估票 ${recs.length}；按「新钱包占比」分档（买信号时刻 top 净持仓者画像）：`);
      for (const [lo, hi, lab] of [[0, 20, '<20%'], [20, 50, '20-50%'], [50, 80, '50-80%'], [80, 99.5, '80-99.5%'], [99.5, 101, '100%']]) {
        const s = recs.filter((r) => r.newWalletPct != null && r.newWalletPct >= lo && r.newWalletPct < hi);
        if (!s.length) continue;
        const inf = s.filter((r) => r.ratioInfinite).length;
        const ex = s.filter((r) => r.executed).length;
        const pnl = s.map((r) => (rows.find((x) => x.tok === r.tok) || { pnl: 0 }).pnl);
        const win = pnl.filter((v) => v > 1e-9).length, lose = pnl.filter((v) => v < -1e-9).length;
        console.log(`     新钱包占比 ${lab.padStart(8)}: ${String(s.length).padStart(4)} 票 | 庄散比=∞ ${String(inf).padStart(4)} | TPA 放行 ${String(s.length - s.filter((r) => r.hit).length).padStart(4)} | 基线臂成交(盈/亏) ${win}/${lose} | score 中位 ${s.map((r) => r.score).sort((a2, b2) => a2 - b2)[Math.floor(s.length / 2)]}`);
      }
      const c = recs.find((r) => r.tok === CASE);
      console.log(`   案源 TPA 评估: ${c ? JSON.stringify(c) : '无（FP 门未过或未评估）'}`);
      // 案源全部信号的门层结论
      const csig = sigs.filter((s) => (s.token_address || '').toLowerCase() === CASE).slice(0, 3);
      for (const s of csig) {
        const m = s.metadata || {};
        const gl = m.gateLayer || {};
        console.log(`     信号 ${s.id.slice(0, 8)} executed=${s.executed} pointType=${m.pointType && m.pointType.id} gateLayer=${JSON.stringify({ pass: gl.pass, primary: gl.primary, summary: gl.summary })} tpa=${JSON.stringify(m.tpaGate && { hit: m.tpaGate.hit, code: m.tpaGate.code, score: m.tpaGate.score, ratio: m.tpaGate.ratio, ratioInfinite: m.tpaGate.ratioInfinite, nw: m.tpaGate.newWalletPct, ret: m.tpaGate.retailPct, zhu: m.tpaGate.zhuangPct, holders: m.tpaGate.holdersAnalyzed })}`);
      }
    }
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
