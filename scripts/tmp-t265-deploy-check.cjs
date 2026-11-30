#!/usr/bin/env node
/**
 * T265 部署核对工具（182 跑；本地单行读回亦可）：
 *   node scripts/tmp-t265-deploy-check.cjs backup <文件>   部署前：主包当前库版整行落盘（回滚资产）
 *   node scripts/tmp-t265-deploy-check.cjs verify <期望版本>  部署后：库版 vs 部署脚本候选逐键核对（键序无关）
 * 只读写 strategy_library 一行（service key）。
 */
'use strict';
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object')
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);

(async () => {
  const [cmd, arg] = process.argv.slice(2);
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const { ENTRY_NAME, PACK_DEFINITION } = require('./deploy-trading-strategy.cjs');
  const r = await db.from('strategy_library').select('*').eq('name', ENTRY_NAME).limit(1);
  if (r.error) throw new Error(r.error.message);
  const row = r.data && r.data[0];
  if (!row) throw new Error(`库内无 ${ENTRY_NAME}`);
  const def = row.definition;
  const sellIds = (def.sellLegs || []).map((l, i) => `${i}:${l.id || `P${l.priority}`}`).join(' ');
  if (cmd === 'backup') {
    fs.writeFileSync(arg, JSON.stringify(row, null, 2));
    console.log(`backup ok → ${arg} | ${row.name} v${row.version} id=${row.id} | 卖 ${(def.sellLegs || []).length} 腿：${sellIds}`);
  } else if (cmd === 'verify') {
    const same = JSON.stringify(sortKeys(def)) === JSON.stringify(sortKeys(PACK_DEFINITION));
    const exp = Number(arg);
    console.log(`库版 v${row.version}（期望 v${exp}）| 卖 ${(def.sellLegs || []).length} 腿（脚本 ${(PACK_DEFINITION.sellLegs || []).length}）| 买 ${(def.buyLegs || []).length} 腿`);
    console.log(`  卖腿序列：${sellIds}`);
    console.log(`  definition ≡ 部署脚本候选（键序无关）：${same ? 'YES' : 'NO'}`);
    for (const l of def.sellLegs || []) {
      console.log(`  - ${String(l.id).padEnd(24)} P${String(l.priority).padEnd(2)} cards=${String(l.cards).padEnd(4)} max=${String(l.maxExecutions).padEnd(4)} cd=${String(l.cooldownSec).padEnd(4)} `
        + `${l.bypassDebounce ? 'bypass' : `win ${l.sellDebounce.debounceMs}/${l.sellDebounce.minTicks}/${l.sellDebounce.maxWaitMs}`} | ${l.condition}`);
    }
    process.exit(same && Number(row.version) === exp ? 0 : 1);
  } else {
    console.log(`usage: backup <file> | verify <期望版本>   (当前库版 v${row.version})`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
