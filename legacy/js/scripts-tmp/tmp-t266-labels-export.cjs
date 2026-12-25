#!/usr/bin/env node
// 只读（182 跑）：按票地址清单导出库内 token_profiles 行，形状 = TpaGateService._normalizeTokenProfile 的产物
// （category / flashCrashPeriod / violentCrashBlocks / firstTickTime / classifiedAtMs / categoryVisibleAtMs；无行=null）
// 供 tmp-tpa-rule-sim.cjs --labels=<file> 使用——让模拟器与引擎 preloadTokenProfiles 读同一份标签与可见时刻。
// 用法：node scripts/tmp-t266-labels-export.cjs <票地址清单文件> <输出 jsonl>
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const fs = require('fs');
const { dbManager } = require('../src/services/dbManager');
const [LIST, OUT] = process.argv.slice(2);
if (!LIST || !OUT) { console.error('用法: tmp-t266-labels-export.cjs <票地址清单> <输出 jsonl>'); process.exit(1); }
const parseMs = (v) => { if (v == null) return null; const t = typeof v === 'string' ? Date.parse(v) : v; return Number.isFinite(t) ? t : null; };
(async () => {
  const db = dbManager.getClient();
  const toks = [...new Set(fs.readFileSync(LIST, 'utf8').split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l.startsWith('0x')))];
  const out = []; let withRow = 0; const byVer = {};
  for (let i = 0; i < toks.length; i += 100) {
    const batch = toks.slice(i, i + 100);
    const { data, error } = await db.from('token_profiles')
      .select('token_address,category,classifier_version,classified_at,category_visible_at,profile').in('token_address', batch);
    if (error) throw new Error(`token_profiles 批 ${i / 100} 查询失败: ${error.message}`);
    const m = new Map((data || []).map((r) => [r.token_address.toLowerCase(), r]));
    for (const a of batch) {
      const r = m.get(a);
      if (!r) { out.push(JSON.stringify({ token_address: a, row: null })); continue; }
      withRow++;
      byVer[r.classifier_version] = (byVer[r.classifier_version] || 0) + 1;
      const p = (r.profile && typeof r.profile === 'object') ? r.profile : {};
      out.push(JSON.stringify({ token_address: a, row: {
        category: r.category || p.category || null,
        flashCrashPeriod: p.flash_crash_period || null,
        violentCrashBlocks: p.violent_crash_blocks || [],
        firstTickTime: parseMs(p.first_tick_time),
        classifiedAtMs: parseMs(r.classified_at || p.classified_at),
        categoryVisibleAtMs: parseMs(r.category_visible_at || p.category_visible_at),
      } }));
    }
  }
  fs.writeFileSync(OUT, out.join('\n') + '\n');
  console.log(`票 ${toks.length}：有行 ${withRow}（版本 ${JSON.stringify(byVer)}）/ 无行 ${toks.length - withRow} → ${OUT}`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
