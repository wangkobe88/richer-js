#!/usr/bin/env node
// 只读（182 跑）：导出 TPA 臂实验里每张票「首个被 TPA 评估的买信号」的时刻与分数（模拟器保真度对拍用）
// 用法：node scripts/tmp-t266-eng-scores.cjs <tpa臂实验 id> <输出 jsonl>
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const fs = require('fs');
const { dbManager } = require('../src/services/dbManager');
const [EXP, OUT] = process.argv.slice(2);
if (!EXP || !OUT) { console.error('用法: tmp-t266-eng-scores.cjs <tpa臂实验 id> <输出 jsonl>'); process.exit(1); }
(async () => {
  const db = dbManager.getClient();
  const per = new Map();
  const all = [];   // 全部被评估的买信号（时序）——模拟器按同一顺序 + 画像缓存 TTL 复现引擎用
  let last = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const { data, error } = await db.from('strategy_signals').select('id,token_address,signal_type,executed,created_at,metadata')
      .eq('experiment_id', EXP).gt('id', last).order('id', { ascending: true }).limit(1000);
    if (error) throw new Error('signals: ' + error.message);
    if (!data || !data.length) break;
    for (const s of data) {
      if (s.signal_type !== 'BUY') continue;
      const g = s.metadata && s.metadata.tpaGate;
      if (!g || g.status !== 'assessed') continue;
      const tok = (s.token_address || '').toLowerCase();
      all.push({ tok, at: s.created_at, score: g.score, hit: !!g.hit, executed: !!s.executed, holders: g.holdersAnalyzed });
      let e = per.get(tok);
      if (!e || s.created_at < e.at) { e = { tok, at: s.created_at, score: g.score, hit: !!g.hit, executed: !!s.executed, holders: g.holdersAnalyzed }; per.set(tok, e); }
    }
    if (data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  fs.writeFileSync(OUT, [...per.values()].map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(OUT.replace(/\.jsonl$/, '') + '-all.jsonl', all.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map((e) => JSON.stringify(e)).join('\n') + '\n');
  console.log(`票 ${per.size}（首个评估信号）→ ${OUT} | 全部被评估买信号 ${all.length} → ${OUT.replace(/\.jsonl$/, '') + '-all.jsonl'}`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
