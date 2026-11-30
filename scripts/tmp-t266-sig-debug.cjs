#!/usr/bin/env node
// 只读（182 跑）：打印 TPA 臂某票买信号的 TPA 门段与因子快照（模拟器保真度调试用）
// 用法：node scripts/tmp-t266-sig-debug.cjs <tpa臂实验 id> <token地址>
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const [EXP, TOK] = process.argv.slice(2);
(async () => {
  const db = dbManager.getClient();
  const { data, error } = await db.from('strategy_signals').select('id,created_at,executed,signal_type,metadata')
    .eq('experiment_id', EXP).eq('token_address', TOK.toLowerCase()).eq('signal_type', 'BUY').order('created_at', { ascending: true }).limit(50);
  if (error) throw new Error(error.message);
  for (const s of data) {
    const g = s.metadata && s.metadata.tpaGate, f = s.metadata && s.metadata.tpaFactors;
    console.log(`\n信号 ${s.created_at} executed=${s.executed} | tpaGate: ${g ? JSON.stringify({ status: g.status, hit: g.hit, code: g.code, score: g.score, ratio: g.ratio, holders: g.holdersAnalyzed, asOfMs: g.asOfMs }) : '无'}`);
    if (g && g.topHoldersSummary) console.log('  topHoldersSummary:', JSON.stringify(g.topHoldersSummary));
    if (f) console.log('  tpaFactors:', JSON.stringify(f));
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
