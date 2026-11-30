#!/usr/bin/env node
// 策略库清单（182 跑；单次小读）：名称 / 版本 / 买卖腿数 / 去抖合规 / Jev 代腿数
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const r = await db.from('strategy_library').select('id, name, version, definition, created_at, updated_at').order('name');
  if (r.error) throw new Error(r.error.message);
  const { normalizeSellLegDebounce } = require('../src/strategies/StrategyEngine');
  console.log(`策略库 ${r.data.length} 个包：`);
  for (const it of r.data) {
    const d = it.definition || {};
    const legs = d.sellLegs || [];
    const bad = legs.filter((l) => normalizeSellLegDebounce(l).error !== null).length;
    const ids = legs.map((l) => l.id).filter(Boolean);
    console.log(`  ${String(it.name).padEnd(34)} v${String(it.version).padEnd(3)} 买 ${(d.buyLegs || []).length} 卖 ${legs.length}${bad ? `（${bad} 腿去抖未合规）` : ''} | 建 ${String(it.created_at).slice(0, 16)} 改 ${String(it.updated_at).slice(0, 16)} | ${ids.slice(0, 4).join(',')}${ids.length > 4 ? '…' : ''}`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
