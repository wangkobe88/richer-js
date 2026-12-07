#!/usr/bin/env node
/**
 * 对比两个 case 集合回测实验的结果（before/after P₀ 口径）。
 *
 * 用法：node scripts/compare-case-backtests.cjs --before <expId> --after <expId>
 *   - 读 experiments.stats（引擎落库的汇总）+ trades 表逐笔盈亏对账。
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

const { createClient } = require('@supabase/supabase-js');

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const BEFORE = val('--before');
const AFTER = val('--after');

async function main() {
  if (!BEFORE || !AFTER) {
    console.error('用法: node scripts/compare-case-backtests.cjs --before <expId> --after <expId>');
    process.exit(1);
  }
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
  const loadExp = async (id) => {
    const { data, error } = await sb.from('experiments').select('experiment_name, stats, status').eq('id', id).single();
    if (error) throw new Error(error.message);
    return data;
  };
  const loadTrades = async (id) => {
    const { data, error } = await sb.from('trades')
      .select('id, token_symbol, trade_direction, input_amount, output_amount, unit_price, success')
      .eq('experiment_id', id);
    if (error) throw new Error(error.message);
    return data || [];
  };

  const [bExp, aExp, bTrades, aTrades] = await Promise.all([
    loadExp(BEFORE), loadExp(AFTER), loadTrades(BEFORE), loadTrades(AFTER),
  ]);

  const fmt = (x) => (x == null ? '-' : (typeof x === 'number' ? x.toFixed(4) : x));
  console.log('=================== P₀ A/B 对比 ===================');
  console.log(`before(常量)   : ${BEFORE}  [${bExp.status}]  name=${bExp.experiment_name}`);
  console.log(`after (真实P₀) : ${AFTER}  [${aExp.status}]  name=${aExp.experiment_name}`);
  console.log();
  console.log('| 指标 | before(常量) | after(真实P0) |');
  console.log('|---|---:|---:|');
  const s = (x, k) => (x && x[k] != null ? x[k] : '-');
  const keys = ['tokenCount', 'profitCount', 'lossCount', 'totalSpent', 'totalReturn', 'totalReceived', 'winRate', 'bnbChange'];
  for (const k of keys) {
    const bv = s(bExp.stats, k); const av = s(aExp.stats, k);
    const b = k === 'winRate' ? (typeof bv === 'number' ? bv.toFixed(1) + '%' : bv) : fmt(bv);
    const a = k === 'winRate' ? (typeof av === 'number' ? av.toFixed(1) + '%' : av) : fmt(av);
    console.log(`| ${k} | ${b} | ${a} |`);
  }
  console.log();
  console.log(`| 成交笔数 | ${bTrades.length} | ${aTrades.length} |`);
  console.log();
  console.log('=== after 相对 before 新增/复活的成交（token_symbol 并集差）=== ');
  const bSym = new Set(bTrades.map((t) => t.token_symbol));
  const aSym = new Set(aTrades.map((t) => t.token_symbol));
  const onlyAfter = [...aSym].filter((s) => !bSym.has(s));
  const onlyBefore = [...bSym].filter((s) => !aSym.has(s));
  console.log('  仅 after 有成交:', onlyAfter.length ? onlyAfter.join(', ') : '(无)');
  console.log('  仅 before 有成交:', onlyBefore.length ? onlyBefore.join(', ') : '(无)');
}

main().catch((e) => { console.error('FATAL', e.message, e.stack); process.exit(1); });
