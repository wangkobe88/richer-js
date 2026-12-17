#!/usr/bin/env node
// T336 续 捆绑拉盘离场腿「高热票容易卖飞 → 提高卖出条件」对拍包
// 基底 = 库内 t323-pin-v132（= 主包 trading-standard-v1 v132 定义；与 t336 基线实验所用包逐字相同）
// 只改 bundlePumpExit 一条腿的 condition，其余买腿 / 卖腿 / modules 原样；建完回读断言。
// 变体：
//   c3     簇数线 2 → 3
//   hot15  加高热豁免子句 actTotalBnb15s < 1.9（近 15 秒成交额 ≥1.9 BNB 的热票不卖）
//   off    该腿不触发（参照上限）
// 用法：cd <工作树> && RJ_ROOT=<工作树> node scripts/tmp-bp-arm-pack.cjs <c3|hot15|off>
'use strict';
const path = require('path');
const ROOT = process.env.RJ_ROOT || path.join(__dirname, '..');
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));

const CURRENT = 'entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND (marketCap < 27 OR marketCap IS NULL)';
const VARIANTS = {
  c3: {
    name: 't336bp-c3',
    cond: 'entryBundleBuyClusters >= 3 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND (marketCap < 27 OR marketCap IS NULL)',
    desc: '捆绑拉盘离场腿·提高门槛：≥3 簇',
  },
  hot15: {
    name: 't336bp-hot15',
    cond: 'entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND actTotalBnb15s < 1.9 AND (marketCap < 27 OR marketCap IS NULL)',
    desc: '捆绑拉盘离场腿·高热豁免：近 15 秒成交额 < 1.9 BNB 才卖',
  },
  off: {
    name: 't336bp-off',
    cond: 'entryBundleBuyClusters >= 999999',
    desc: '捆绑拉盘离场腿·不触发（参照上限）',
  },
};
const key = String(process.argv[2] || '').trim();
const V = VARIANTS[key];
if (!V) { console.error('用法：node tmp-bp-arm-pack.cjs <c3|hot15|off>'); process.exit(2); }

(async () => {
  const svc = new StrategyLibraryService();
  const db = svc._client();
  const base = await db.from('strategy_library').select('id,name,version,definition').eq('name', 't323-pin-v132').limit(1);
  if (base.error) throw new Error(base.error.message);
  const src = base.data[0];
  if (!src) throw new Error('基底包 t323-pin-v132 不存在');
  const main = await db.from('strategy_library').select('id,name,version,definition').eq('name', 'trading-standard-v1').limit(1);
  if (main.error) throw new Error(main.error.message);
  const defSrc = src.definition;
  const idx = defSrc.sellLegs.findIndex((l) => String(l.condition || '').includes('entryBundleBuyClusters'));
  if (idx < 0) throw new Error('卖腿里找不到 bundlePumpExit');
  const hits = defSrc.sellLegs.filter((l) => String(l.condition || '').includes('entryBundleBuyClusters'));
  if (hits.length !== 1) throw new Error('含 entryBundleBuyClusters 的卖腿不止一条：' + hits.length);
  if (defSrc.sellLegs[idx].condition !== CURRENT) throw new Error('该腿 condition 与预期现行文不同：' + defSrc.sellLegs[idx].condition);
  console.error(`基底 ${src.name} v${src.version} (${src.id.slice(0, 8)})｜主包 ${main.data[0]?.name} v${main.data[0]?.version}｜腿 ${defSrc.sellLegs[idx].id} idx=${idx}`);

  const def = JSON.parse(JSON.stringify(defSrc));
  def.sellLegs[idx].condition = V.cond;
  def.sellLegs[idx].description = `【T336 续 对拍包·${V.desc}】${def.sellLegs[idx].description || ''}`.slice(0, 4000);

  const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', V.name).limit(1);
  if (cur.error) throw new Error(cur.error.message);
  if (cur.data.length) {
    const c = cur.data[0];
    const l = c.definition.sellLegs[idx];
    const same = l && l.condition === V.cond && JSON.stringify(c.definition.buyLegs) === JSON.stringify(defSrc.buyLegs);
    console.log('PACK_RESULT=' + JSON.stringify({ action: same ? 'SKIP' : 'NAME_CONFLICT', packId: c.id, name: V.name, version: c.version, baseVersion: src.version }));
    process.exit(0);
  }
  const row = await svc.create({ name: V.name, description: `${V.desc}（基底=t323-pin-v132 v${src.version}；T336 续 对拍包）`, definition: def });
  const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', row.id).limit(1);
  if (back.error) throw new Error(back.error.message);
  const d2 = back.data[0].definition;
  if (d2.sellLegs[idx].condition !== V.cond) throw new Error('回读：该腿 condition ≠ 目标文');
  const sameDef = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const restSame = d2.sellLegs.length === defSrc.sellLegs.length
    && d2.sellLegs.every((l, i) => (i === idx ? true : sameDef(l, defSrc.sellLegs[i])))
    && sameDef(d2.buyLegs, defSrc.buyLegs) && sameDef(d2.modules, defSrc.modules);
  if (!restSame) throw new Error('回读：除该腿外有腿 / modules 与基底不一致');
  console.log('PACK_RESULT=' + JSON.stringify({ action: 'CREATE', packId: row.id, name: V.name, version: row.version, baseVersion: src.version, basePackId: src.id, sellLegs: d2.sellLegs.length, buyLegs: d2.buyLegs.length, legIndex: idx, cond: V.cond }));
  process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
