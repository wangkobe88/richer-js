#!/usr/bin/env node
// T313 A 臂对拍包：主包 trading-standard-v1 最新版整包克隆，只把 P20（做市专属腿）的 condition
// 换成「本工作树注册表」里 market_maker_rhythm_pit 的判据全文（两层同文，取自同一份代码）。其余腿 / modules 原样。
// 用法（对拍工作树根目录）：node scripts/tmp-t313-pack.cjs <包名> "<描述>"      幂等：同名同定义已存在 → SKIP
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const ROOT = path.join(__dirname, '..');
const { POINT_TYPES, POINT_TYPE_VERSION } = require('../src/market-analysis/point-type-router');
const { StrategyLibraryService } = require('../src/web/services/StrategyLibraryService');

const TYPE_ID = 'market_maker_rhythm_pit';
const name = String(process.argv[2] || '').trim();
const desc = String(process.argv[3] || '').trim();
if (!name) { console.error('用法：node scripts/tmp-t313-pack.cjs <包名> "<描述>"'); process.exit(1); }

const sameDef = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  const mm = POINT_TYPES.find((t) => t.id === TYPE_ID);
  if (!mm) throw new Error('注册表无 market_maker_rhythm_pit');
  const cond = mm.condition;
  if (cond.includes('bundleBlockDensityPct')) throw new Error('注册表判据仍含 bundleBlockDensityPct——先跑 tmp-t313-patch-registry.cjs');
  const svc = new StrategyLibraryService();
  const db = svc._client();

  const base = await db.from('strategy_library').select('id,name,version,definition').eq('name', 'trading-standard-v1').limit(1);
  if (base.error) throw new Error(base.error.message);
  if (!base.data.length) throw new Error('主包 trading-standard-v1 不存在');
  const src = base.data[0];
  const def = JSON.parse(JSON.stringify(src.definition));
  const legs = def.buyLegs.filter((l) => l.pointType === TYPE_ID);
  if (legs.length !== 1) throw new Error(`主包里绑定 ${TYPE_ID} 的买腿应恰 1 条，实际 ${legs.length}`);
  const oldCond = legs[0].condition;
  legs[0].condition = cond;
  legs[0].description = `【T313 A 臂对拍包·判据取自对拍工作树注册表（两层同文）】${legs[0].description || ''}`.slice(0, 4000);

  const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', name).limit(1);
  if (cur.error) throw new Error(cur.error.message);
  if (cur.data.length) {
    const c = cur.data[0];
    const p20 = (c.definition.buyLegs || []).filter((l) => l.pointType === TYPE_ID);
    const same = p20.length === 1 && p20[0].condition === cond;
    console.log(`PACK_RESULT=${JSON.stringify({ action: same ? 'SKIP' : 'NAME_CONFLICT', packId: c.id, name, version: c.version, baseVersion: src.version, p20EqualsRegistry: same })}`);
    if (!same) process.exit(2);
    return;
  }
  const row = await svc.create({ name, description: `${desc}（基底=主包 ${src.name} v${src.version}；注册表 ${POINT_TYPE_VERSION}+T313 A 臂临时补丁）`, definition: def });
  // 回读断言：库里 P20 condition === 注册表判据；其余腿与主包逐字相同
  const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
  if (back.error) throw new Error(back.error.message);
  const d2 = back.data[0].definition;
  const p20 = d2.buyLegs.filter((l) => l.pointType === TYPE_ID)[0];
  if (p20.condition !== cond) throw new Error('回读 P20 condition ≠ 注册表判据');
  const restSame = d2.buyLegs.length === src.definition.buyLegs.length
    && d2.buyLegs.every((l, i) => (l.pointType === TYPE_ID ? true : sameDef(l, src.definition.buyLegs[i])))
    && sameDef(d2.sellLegs, src.definition.sellLegs) && sameDef(d2.modules, src.definition.modules);
  if (!restSame) throw new Error('除 P20 外有腿/modules 与主包不一致');
  console.log(`PACK_RESULT=${JSON.stringify({ action: 'CREATE', packId: row.id, name, version: row.version, baseVersion: src.version, buyLegs: d2.buyLegs.length, sellLegs: d2.sellLegs.length, oldCondLen: oldCond.length, newCondLen: cond.length, newCond: cond })}`);
})().then(() => process.exit(0)).catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
