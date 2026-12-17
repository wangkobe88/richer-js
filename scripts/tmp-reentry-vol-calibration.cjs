#!/usr/bin/env node
/**
 * 回补腿 lifetimeTradeVolumeBnb 线值标定（只读，182 跑）。
 *
 * 背景（2026-12-07）：三条回补腿（stall_reignition_reentry / downtrend_recovery_reentry /
 *   stall_recovery_reentry）的触发条件末尾都带 `tokenAgeSec <= 1200`（20 分钟年龄上界），
 *   本意「别在代币生命周期后期接盘」。但 CZ人生 0xb08c82…7777 断流卖出时 46 分钟却只有
 *   35 笔 / 3.16 BNB 成交（冷寂坑），被年龄误判成「后期」，卖出后一路 +956% 没买回。
 *   用户裁定：tokenAgeSec 不是好代理，改用「累计买卖总额 lifetimeTradeVolumeBnb」上限。
 *
 * 本脚本统计三窗基线里每个「断流/下跌止损卖出」事件，输出分组后的 lifetimeTradeVolumeBnb
 *   （= 卖出时点前全史 Σ bnb_amount，与 FA lifetimeTradeVolumeBnb 同口径、剔尘 tick）分布，
 *   供定线值：
 *   组1 已回补（有回补腿成交）                    → 线值下界（不能误伤现有回补）
 *   组2 被年龄挡掉(age>1200) ∧ 卖出后300s涨≥10%  → 线值要覆盖的目标集合
 *   组3 被年龄挡掉(age>1200) ∧ 没恢复            → 卖对了，线值不需要管
 *   组4 age≤1200 但没回补 ∧ 卖出后涨≥10%          → 其它子句没满足，与线值无关
 *
 * 用法：node scripts/tmp-reentry-vol-calibration.cjs <expId> [<expId>...] [--csv out.csv]
 *   （只读；不写库）
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

const MIN_TICK_BNB = 0.001;          // 对齐 collector 尘 tick 门（minTickBnb 缺省）
const AGE_CAP = 1200;                // 现行 tokenAgeSec <= 1200
const RECOVER_WINDOW_SEC = 300;      // 回补腿 secSinceLastExit <= 300
const RECOVER_GAIN_PCT = 10;         // 「卖出后恢复」判定阈值（比卖出价高 10%）

// 离场腿 strategyId → kind（全清腿，最后一次卖出即离场）
const EXIT_LEGS = {
  'sell_0_0': 'stall',
  'sell_2_1': 'downtrend', 'sell_3_1': 'downtrend', 'sell_9_1': 'downtrend',
  'sell_14_1': 'downtrend', 'sell_15_1': 'downtrend',
};
const REENTRY_TYPES = new Set(['stall_recovery_reentry', 'downtrend_recovery_reentry']);

async function fetchAll(mk, batch = 1000) {
  const out = []; let cur = null;
  for (;;) {
    let q = mk(); if (cur) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(batch);
    if (error) throw new Error(error.message);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < batch) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

const pct = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(arr.length - 1, Math.max(0, Math.floor(p * (arr.length - 1))));
  return s[idx];
};
const fmt = (x) => (Number.isFinite(x) ? x.toFixed(3) : '  -  ');
const dist = (label, vals) => {
  const n = vals.length;
  console.log(`${label.padEnd(46)} | n=${String(n).padStart(3)} | p0=${fmt(pct(vals, 0)).padStart(7)} p25=${fmt(pct(vals, 0.25)).padStart(7)} p50=${fmt(pct(vals, 0.5)).padStart(7)} p75=${fmt(pct(vals, 0.75)).padStart(7)} p90=${fmt(pct(vals, 0.9)).padStart(7)} max=${fmt(pct(vals, 1)).padStart(7)}`);
};

async function main() {
  const argv = process.argv.slice(2);
  const ids = argv.filter((a) => /^[0-9a-f-]{36}$/.test(a));
  const csvPath = argv.includes('--csv') ? argv[argv.indexOf('--csv') + 1] : null;
  if (!ids.length) { console.error('用法：node scripts/tmp-reentry-vol-calibration.cjs <expId>... [--csv out.csv]'); process.exit(2); }

  const db = dbManager.getClient();

  // 1) 每个实验的 SELL/BUY 信号 → 离场事件 + 回补 token 集合
  const events = [];               // {exp, token, sym, kind, exitTime}
  const reboughtTokens = new Set();
  for (const exp of ids) {
    const sigs = await fetchAll(() => db.from('strategy_signals')
      .select('id,token_address,token_symbol,action,signal_type,executed,created_at,metadata')
      .eq('experiment_id', exp));
    for (const s of sigs) {
      const m = s.metadata || {};
      if (s.action === 'sell' && s.executed && EXIT_LEGS[m.strategyId]) {
        events.push({ exp: exp.slice(0, 8), token: s.token_address, sym: s.token_symbol, kind: EXIT_LEGS[m.strategyId], exitTime: s.created_at });
      } else if (s.action === 'buy' && s.executed) {
        const pt = (m.gateLayer && m.gateLayer.pointType && m.gateLayer.pointType.type) || (m.pointType && m.pointType.type);
        if (REENTRY_TYPES.has(pt)) reboughtTokens.add(s.token_address);
      }
    }
    console.log(`# 实验 ${exp.slice(0, 8)}：离场事件 ${events.filter(e => e.exp === exp.slice(0, 8)).length}，回补 token ${[...reboughtTokens].filter(t => events.some(e => e.exp === exp.slice(0, 8) && e.token === t)).length}`);
  }
  console.log(`# 合计离场事件 ${events.length}，回补 token ${reboughtTokens.size}`);

  // 2) 按 token 拉 ticks，算 lifetime_vol / age / 恢复涨幅
  // 2) 按 token 逐个拉 ticks 并就地算（不 hold 全部 ticks 到 Map——353 事件 tick 全量会 OOM）
  //    每 token 单独查走 idx_wss_ticks_token_platform_id 的 token_address 前缀索引（高效）。
  const eventsByToken = new Map();
  for (const e of events) {
    if (!eventsByToken.has(e.token)) eventsByToken.set(e.token, []);
    eventsByToken.get(e.token).push(e);
  }
  const tokens = [...eventsByToken.keys()];
  const rows = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const ticks = (await fetchAll(() => db.from('wss_price_ticks')
      .select('id,block_time,block_number,bnb_amount,trade_type,price_bnb,price_usd')
      .eq('token_address', token), 1000))
      .filter((t) => (t.bnb_amount || 0) >= MIN_TICK_BNB)
      .sort((a, b) => (a.block_time < b.block_time ? -1 : a.block_time > b.block_time ? 1 : (a.block_number || 0) - (b.block_number || 0)));
    for (const e of eventsByToken.get(token) || []) {
      if (!ticks.length) continue;
      const exitMs = Date.parse(e.exitTime);
      const firstMs = Date.parse(ticks[0].block_time);
      const age = (exitMs - firstMs) / 1000;

      // 卖出时点前 Σ bnb_amount = lifetimeTradeVolumeBnb；卖出时点价 = 最后一笔有价格的 tick
      let vol = 0, exitPrice = null;
      for (const t of ticks) {
        const ts = Date.parse(t.block_time);
        if (ts <= exitMs) {
          vol += t.bnb_amount || 0;
          if (t.price_usd || t.price_bnb) exitPrice = t.price_usd || t.price_bnb;
        }
      }
      // 卖出后 300s 内最高价
      let maxGain = null;
      if (exitPrice) {
        let mx = exitPrice;
        for (const t of ticks) {
          const ts = Date.parse(t.block_time);
          if (ts > exitMs && ts <= exitMs + RECOVER_WINDOW_SEC * 1000) {
            const p = t.price_usd || t.price_bnb;
            if (p != null && p > mx) mx = p;
          }
        }
        maxGain = (mx - exitPrice) / exitPrice * 100;
      }
      rows.push({
        exp: e.exp, token: e.token, sym: e.sym, kind: e.kind, exitTime: e.exitTime,
        age, vol, rebought: reboughtTokens.has(e.token) ? 1 : 0, maxGain,
      });
    }
    if ((i + 1) % 20 === 0) process.stderr.write(`\r处理 ${i + 1}/${tokens.length}`);
  }
  process.stderr.write('\n');

  // 3) 分组统计
  const g1 = rows.filter((r) => r.rebought === 1).map((r) => r.vol);
  const g2 = rows.filter((r) => r.rebought === 0 && r.age > AGE_CAP && (r.maxGain ?? 0) >= RECOVER_GAIN_PCT).map((r) => r.vol);
  const g3 = rows.filter((r) => r.rebought === 0 && r.age > AGE_CAP && (r.maxGain ?? 0) < RECOVER_GAIN_PCT).map((r) => r.vol);
  const g4 = rows.filter((r) => r.rebought === 0 && r.age <= AGE_CAP && (r.maxGain ?? 0) >= RECOVER_GAIN_PCT).map((r) => r.vol);

  console.log('\n========== lifetimeTradeVolumeBnb 分布（单位 BNB；组=按离场事件）==========');
  dist('组1 已回补（回补腿成交，线值下界）', g1);
  dist('组2 被年龄挡(age>1200) ∧ 卖出后涨≥10%（目标）', g2);
  dist('组3 被年龄挡(age>1200) ∧ 没恢复（卖对）', g3);
  dist('组4 age≤1200 但没回补 ∧ 涨≥10%（其它子句没满足）', g4);

  console.log('\n组2（目标集合）明细：');
  for (const r of rows.filter((r) => r.rebought === 0 && r.age > AGE_CAP && (r.maxGain ?? 0) >= RECOVER_GAIN_PCT).sort((a, b) => a.vol - b.vol)) {
    console.log(`  ${r.sym.padEnd(14)} kind=${r.kind.padEnd(9)} age=${String(Math.round(r.age)).padStart(5)}s vol=${r.vol.toFixed(3).padStart(7)}B maxGain=${(r.maxGain ?? 0).toFixed(0).padStart(4)}%`);
  }

  if (csvPath) {
    const fs = require('fs');
    const head = 'exp,token,sym,kind,exitTime,age_sec,vol_bnb,rebought,maxGainPct';
    const body = rows.map((r) => [r.exp, r.token, JSON.stringify(r.sym), r.kind, r.exitTime, r.age.toFixed(1), r.vol.toFixed(4), r.rebought, (r.maxGain ?? '').toFixed(2)].join(',')).join('\n');
    fs.writeFileSync(path.resolve(csvPath), head + '\n' + body + '\n');
    console.log(`\n明细已写 ${csvPath}（${rows.length} 行）`);
  }
}

main().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); }).finally(() => process.exit(0));
