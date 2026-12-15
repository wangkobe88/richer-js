#!/usr/bin/env node
/**
 * T319 A/B 对拍包（幂等）：实盘 312fab43 进程加载的主包 v122 钉包（t316bt-main-v122-pt163，买 23 / 卖 18）
 * 原样 + 末位追加试验臂专属腿（pointType=mm_early_famous_entry，判据取注册表同一条目）。
 * 不动库内主包条目 trading-standard-v1。
 * 用法（打过注册表补丁的隔离工作树内）：node scripts/mm-early-study/create-ab-pack.cjs
 * 输出 PACK_ID=<uuid>
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const DEF = require('./ab-definition.cjs');
const { POINT_TYPES, POINT_TYPE_VERSION } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));

const BASE_PACK_ID = '5d0f0a00-176b-487f-acea-bc9e2350224b'; // t316bt-main-v122-pt163
// 键序无关的深比较（服务端入库会规范化键序——与部署脚本「同名 upsert 键序无关比较」同惯例）
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object')
  ? Object.keys(v).sort().reduce((o, k) => { o[k] = sortKeys(v[k]); return o; }, {}) : v;
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));

(async () => {
  const reg = POINT_TYPES.find((t) => t.id === DEF.TYPE_ID);
  if (!reg) throw new Error('注册表无试验臂类型——先跑 patch-registry-ab.cjs');
  if (reg.condition !== DEF.CONDITION) throw new Error('注册表判据 ≠ ab-definition（两层同文被破坏）');
  const svc = new StrategyLibraryService();
  const db = svc._client();
  const base = await db.from('strategy_library').select('id,name,version,definition').eq('id', BASE_PACK_ID).single();
  if (base.error || !base.data) throw new Error('基底钉包读取失败: ' + (base.error && base.error.message));
  if (base.data.definition.buyLegs.length !== 23 || base.data.definition.sellLegs.length !== 18) throw new Error('基底钉包腿数不是 23/18');

  const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', DEF.PACK_NAME).limit(1);
  if (cur.error) throw new Error(cur.error.message);
  const def = JSON.parse(JSON.stringify(base.data.definition));
  def.buyLegs.push(DEF.buildLeg(def.buyLegs.length ? Math.max(...def.buyLegs.map((l) => l.priority)) + 1 : 1));
  const expectLeg = def.buyLegs[def.buyLegs.length - 1];

  let packId;
  if (cur.data.length) {
    const c = cur.data[0];
    const legs = c.definition.buyLegs.filter((l) => l.pointType === DEF.TYPE_ID);
    const ok = legs.length === 1 && same(legs[0], expectLeg)
      && same(c.definition.buyLegs.slice(0, -1), base.data.definition.buyLegs)
      && same(c.definition.sellLegs, base.data.definition.sellLegs) && same(c.definition.modules, base.data.definition.modules);
    if (!ok) throw new Error('同名对拍包已存在但定义不符：' + c.id);
    packId = c.id;
    console.log('PACK_ACTION=SKIP');
  } else {
    const row = await svc.create({
      name: DEF.PACK_NAME,
      description: `T319 A/B 对拍包：主包 v122 钉包（=实盘 312fab43 进程加载的定义）+ 末位追加做市起步期臂 P${expectLeg.priority}`
        + `（pointType=${DEF.TYPE_ID}，active:false 试验臂；判据与注册表两层同文，单一真相源 scripts/mm-early-study/ab-definition.cjs；注册表 ${POINT_TYPE_VERSION}）`,
      definition: def,
    });
    packId = row.id;
    console.log('PACK_ACTION=CREATE');
  }
  // 回读断言：库里腿 ≡ 注册表判据；其余腿 / modules / 卖腿与基底逐字相同
  const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', packId).single();
  if (back.error) throw new Error(back.error.message);
  const d2 = back.data.definition;
  const leg = d2.buyLegs[d2.buyLegs.length - 1];
  const checks = {
    buyLegs: d2.buyLegs.length === 24,
    legConditionEqualsRegistry: leg.condition === reg.condition && leg.condition === DEF.CONDITION,
    legBinding: leg.pointType === DEF.TYPE_ID && leg.action === 'buy' && leg.buyPhase === 'first' && leg.cards === 4
      && leg.signalGate && leg.signalGate.maxTriggers === 1 && leg.signalGate.fpRetry === 0,
    baseLegsUntouched: same(d2.buyLegs.slice(0, 23), base.data.definition.buyLegs),
    sellLegsUntouched: same(d2.sellLegs, base.data.definition.sellLegs),
    modulesUntouched: same(d2.modules, base.data.definition.modules),
  };
  console.log('PACK_CHECK ' + JSON.stringify(checks));
  if (Object.values(checks).some((v) => !v)) process.exit(1);
  console.log(`PACK_INFO name=${back.data.name} version=${back.data.version} buyLegs=${d2.buyLegs.length} sellLegs=${d2.sellLegs.length} registry=${POINT_TYPE_VERSION}`);
  console.log('PACK_ID=' + packId);
  process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
