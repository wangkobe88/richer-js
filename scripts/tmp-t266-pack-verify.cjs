// 只读（182 跑）：核对某个包与「另一臂启动日志里实际加载的策略」——按侧别、按条件串做成集合比较
//   （引擎按位置给买腿起名、未激活类型的专属腿不组装、日志里腿的打印顺序 ≠ 包顺序，所以不按位置比）
// 用法：node scripts/tmp-t266-pack-verify.cjs <包名> <对照臂日志路径>
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const fs = require('fs');
const { dbManager } = require('../src/services/dbManager');
const [PACK, LOG] = process.argv.slice(2);
(async () => {
  const db = dbManager.getClient();
  const { data: p, error } = await db.from('strategy_library').select('id,name,version,definition').eq('name', PACK).limit(1);
  if (error || !p || !p.length) throw new Error('包查询失败: ' + (error && error.message));
  const d = typeof p[0].definition === 'string' ? JSON.parse(p[0].definition) : p[0].definition;
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const lines = fs.readFileSync(LOG, 'utf8').split('\n');
  const log = { buy: new Map(), sell: new Map() };   // 条件串 → 条数
  for (let i = 0; i < lines.length; i++) {
    const m = /✅ \[启用\] (.+?): (买入|卖出) \|/.exec(lines[i]);
    if (!m) continue;
    let cond = null;
    for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) { const c = /^\s*条件: (.*)$/.exec(lines[j]); if (c) { cond = norm(c[1]); break; } if (/✅ \[启用\]/.test(lines[j])) break; }
    const side = m[2] === '买入' ? 'buy' : 'sell';
    log[side].set(cond, (log[side].get(cond) || 0) + 1);
  }
  const cmp = (label, packLegs, logMap) => {
    const packMap = new Map();
    for (const l of packLegs) { const k = norm(l.condition); packMap.set(k, (packMap.get(k) || 0) + 1); }
    const onlyPack = [], onlyLog = [];
    for (const [k, n] of packMap) { const m = logMap.get(k) || 0; for (let i = 0; i < n - m; i++) onlyPack.push(k); }
    for (const [k, n] of logMap) { const m = packMap.get(k) || 0; for (let i = 0; i < n - m; i++) onlyLog.push(k); }
    console.log(`  ${label}：包 ${packLegs.length} 条 / 日志 ${[...logMap.values()].reduce((a, b) => a + b, 0)} 条 → 仅包 ${onlyPack.length} / 仅日志 ${onlyLog.length}`);
    for (const k of onlyPack) { const leg = packLegs.find((l) => norm(l.condition) === k); console.log(`    仅包: ${leg.name || '(买腿)'}${leg.pointType ? '〔pointType ' + leg.pointType + '〕' : ''} ‖ ${k.slice(0, 100)}`); }
    for (const k of onlyLog) console.log(`    仅日志: ${k.slice(0, 120)}`);
    return onlyPack.length + onlyLog.length;
  };
  const diff = cmp('买腿', d.buyLegs || [], log.buy) + cmp('卖腿', d.sellLegs || [], log.sell);
  console.log(`${p[0].name} v${p[0].version}（${p[0].id.slice(0, 8)}）：买腿 ${(d.buyLegs || []).length} / 卖腿 ${(d.sellLegs || []).length} | modules ${JSON.stringify(d.modules)} | 含 T268 因子: ${JSON.stringify(d).includes('entryWeakZhuangShape')}`);
  console.log(diff === 0 ? '✅ 条件串集合逐条相同' : `❌ 集合差 ${diff} 条`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
