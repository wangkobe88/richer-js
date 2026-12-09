#!/usr/bin/env node
// T315 续四：捆绑拉盘离场腿（sell_16_2）「提升要求」对拍包——主包 trading-standard-v1 最新版整包克隆，只改这一条腿的 condition，
// 其余买腿 / 卖腿 / modules 原样；建完回读断言。2026-12-09 用户「“捆绑拉盘离场腿” 提升一下要求吧」。
// 变体：
//   c3       entryBundleBuyClusters >= 3（两簇 → 三簇；间距 ≤30s 不变）
//   selltick 两簇不变，加 anchorTickIsBuy == 0（最新一笔 tick 是卖出才离场——拉盘后出现回落才认）
//   none     entryBundleBuyClusters >= 999999（这条腿不触发；参照上限）
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-t315-bp-pack.cjs <c3|selltick|none>     幂等：同名同定义 → SKIP；输出 PACK_RESULT=<json>
// ⚠本工具以主包 v107（≥2 簇、无 anchorTickIsBuy 子句）为基底：主包已是 v109（两簇 + anchorTickIsBuy == 0，= selltick 臂）——CURRENT 断言会直接抛错（一次性对拍工具，留档）
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const CURRENT = 'entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND (marketCap < 27 OR marketCap IS NULL)';
const VARIANTS = {
  c3: { name: 't315-bp-c3', cond: 'entryBundleBuyClusters >= 3 AND entryBundlePairGapSec <= 30 AND (marketCap < 27 OR marketCap IS NULL)', desc: '捆绑拉盘离场腿：≥3 簇' },
  selltick: { name: 't315-bp-selltick', cond: 'entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND (marketCap < 27 OR marketCap IS NULL)', desc: '捆绑拉盘离场腿：最新一笔 tick 是卖出才离场' },
  none: { name: 't315-bp-none', cond: 'entryBundleBuyClusters >= 999999', desc: '捆绑拉盘离场腿：不触发（参照）' },
};
const key = String(process.argv[2] || '').trim();
const V = VARIANTS[key];
if (!V) { console.error('用法：node tmp-t315-bp-pack.cjs <c3|selltick|none>'); process.exit(2); }
const sameDef = (a, b) => JSON.stringify(a) === JSON.stringify(b);
(async () => {
  const svc = new StrategyLibraryService();
  const db = svc._client();
  const base = await db.from('strategy_library').select('id,name,version,definition').eq('name', 'trading-standard-v1').limit(1);
  if (base.error) throw new Error(base.error.message);
  const src = base.data[0];
  const idx = src.definition.sellLegs.findIndex((l) => String(l.condition || '').includes('entryBundleBuyClusters'));
  if (idx < 0) throw new Error('主包卖腿里找不到捆绑拉盘离场腿（condition 含 entryBundleBuyClusters）');
  if (src.definition.sellLegs.filter((l) => String(l.condition || '').includes('entryBundleBuyClusters')).length !== 1) throw new Error('主包里含 entryBundleBuyClusters 的卖腿不止一条');
  if (src.definition.sellLegs[idx].condition !== CURRENT) throw new Error('主包该腿 condition 与预期现行文不同：' + src.definition.sellLegs[idx].condition);
  const def = JSON.parse(JSON.stringify(src.definition));
  def.sellLegs[idx].condition = V.cond;
  def.sellLegs[idx].description = `【T315 续四 对拍包·${V.desc}】${def.sellLegs[idx].description || ''}`.slice(0, 4000);
  const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', V.name).limit(1);
  if (cur.error) throw new Error(cur.error.message);
  if (cur.data.length) {
    const c = cur.data[0];
    const l = c.definition.sellLegs[idx];
    const same = l && l.condition === V.cond;
    console.log('PACK_RESULT=' + JSON.stringify({ action: same ? 'SKIP' : 'NAME_CONFLICT', packId: c.id, name: V.name, version: c.version, baseVersion: src.version }));
    if (!same) process.exit(2);
    process.exit(0);
  }
  const row = await svc.create({ name: V.name, description: `${V.desc}（基底=主包 ${src.name} v${src.version}；T315 续四 对拍包）`, definition: def });
  const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
  if (back.error) throw new Error(back.error.message);
  const d2 = back.data[0].definition;
  if (d2.sellLegs[idx].condition !== V.cond) throw new Error('回读：该腿 condition ≠ 目标文');
  const restSame = d2.sellLegs.length === src.definition.sellLegs.length
    && d2.sellLegs.every((l, i) => (i === idx ? true : sameDef(l, src.definition.sellLegs[i])))
    && sameDef(d2.buyLegs, src.definition.buyLegs) && sameDef(d2.modules, src.definition.modules);
  if (!restSame) throw new Error('回读：除该腿外有腿 / modules 与主包不一致');
  console.log('PACK_RESULT=' + JSON.stringify({ action: 'CREATE', packId: row.id, name: V.name, version: row.version, baseVersion: src.version, basePackId: src.id, sellLegs: d2.sellLegs.length, buyLegs: d2.buyLegs.length, legIndex: idx, cond: V.cond }));
  process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
