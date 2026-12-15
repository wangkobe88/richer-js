#!/usr/bin/env node
/**
 * T319 续二 A/B 对拍包（幂等；**打过注册表补丁的隔离工作树内**跑）：主包 v122 钉包（t316bt-main-v122-pt163，
 * 买 23 / 卖 18）原样 +
 *   ① 买腿数组末位追加「做市币-早买待确认」专属腿：形状照抄普通做市币专属腿（signalGate 等全同），
 *      只换 pointType / condition（= 注册表同一条目）/ priority / description；
 *   ② 三条做市卖腿（mmShapeBreak / mmStopLoss / hardStopLoss）的做市类型清单文本：主库清单 → 补丁后清单
 *      （= 补丁后 market-maker-types.js 生成文本逐字；其余字面不动）。
 * 不动库内主包条目 trading-standard-v1。
 * 用法：node scripts/mm-early-study/create-ab-pack-confirm.cjs    输出 PACK_ID=<uuid>
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const DEF = require('./ab-definition-confirm.cjs'); // 定义 + 两条纯函数（extendMmSellLegs / buildEarlyLeg）
const { POINT_TYPES, POINT_TYPE_VERSION } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const { StrategyLibraryService } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));

const { BASE_BUY, BASE_SELL, MM_SELL_LEGS, extendMmSellLegs, buildEarlyLeg } = DEF;
// 键序无关的深比较（服务端入库会规范化键序——与部署脚本「同名 upsert 键序无关比较」同惯例）
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object')
  ? Object.keys(v).sort().reduce((o, k) => { o[k] = sortKeys(v[k]); return o; }, {}) : v;
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const count = (s, sub) => s.split(sub).length - 1;

(async () => {
  const reg = POINT_TYPES.find((t) => t.id === DEF.TYPE_ID);
  if (!reg) throw new Error('注册表无早买待确认类型——先跑 patch-registry-confirm.cjs');
  if (reg.condition !== DEF.CONDITION) throw new Error('注册表判据 ≠ ab-definition-confirm（两层同文被破坏）');
  if (JSON.stringify(MM.MARKET_MAKER_BUY_TYPES) !== JSON.stringify(DEF.MM_TYPES_AB)) throw new Error('做市类型清单不是补丁后的清单——先跑 patch-registry-confirm.cjs');
  const svc = new StrategyLibraryService();
  const db = svc._client();
  const base = await db.from('strategy_library').select('id,name,version,definition').eq('id', DEF.BASE_PACK_ID).single();
  if (base.error || !base.data) throw new Error('基底钉包读取失败: ' + (base.error && base.error.message));
  if (base.data.definition.buyLegs.length !== BASE_BUY || base.data.definition.sellLegs.length !== BASE_SELL) throw new Error(`基底钉包腿数不是 ${BASE_BUY}/${BASE_SELL}`);
  const regularLeg = base.data.definition.buyLegs.find((l) => l.pointType === DEF.CONFIRM_TYPE_ID);
  if (!regularLeg) throw new Error('基底钉包里找不到普通做市币专属腿');

  const def = JSON.parse(JSON.stringify(base.data.definition));
  def.sellLegs = extendMmSellLegs(def.sellLegs, DEF.MM_TYPES_MAIN, DEF.MM_TYPES_AB);
  const expectLeg = buildEarlyLeg(regularLeg, Math.max(...def.buyLegs.map((l) => l.priority)) + 1);
  def.buyLegs.push(expectLeg);

  const cur = await db.from('strategy_library').select('id,name,version,definition').eq('name', DEF.PACK_NAME).limit(1);
  if (cur.error) throw new Error(cur.error.message);
  let packId;
  if (cur.data.length) {
    const c = cur.data[0];
    if (!same(c.definition, def)) throw new Error('同名对拍包已存在但定义不符：' + c.id);
    packId = c.id;
    console.log('PACK_ACTION=SKIP');
  } else {
    const row = await svc.create({
      name: DEF.PACK_NAME,
      description: `T319 续二 A/B 对拍包：主包 v122 钉包 + 末位追加「做市币-早买待确认」专属腿 P${expectLeg.priority}`
        + `（pointType=${DEF.TYPE_ID}；判据 = 普通做市币判据只放宽三条证据累积子句；买入后 ${DEF.TIMEOUT_SEC}s 内普通做市币判据不成立即硬出口全清）`
        + `+ 三条做市卖腿的做市类型清单加入本类型；注册表 ${POINT_TYPE_VERSION}`,
      definition: def,
    });
    packId = row.id;
    console.log('PACK_ACTION=CREATE');
  }
  // 回读断言
  const back = await db.from('strategy_library').select('id,name,version,definition').eq('id', packId).single();
  if (back.error) throw new Error(back.error.message);
  const d2 = back.data.definition;
  const leg = d2.buyLegs[d2.buyLegs.length - 1];
  const reg2 = d2.buyLegs.find((l) => l.pointType === DEF.CONFIRM_TYPE_ID);
  const changedSell = d2.sellLegs.filter((l, i) => !same(l, base.data.definition.sellLegs[i])).map((l) => l.id).sort();
  const checks = {
    buyLegs: d2.buyLegs.length === BASE_BUY + 1,
    legConditionEqualsRegistry: leg.condition === reg.condition && leg.condition === DEF.CONDITION,
    legBinding: leg.pointType === DEF.TYPE_ID && leg.action === 'buy' && leg.buyPhase === 'first',
    legShapeCopiedFromRegular: same({ ...leg, priority: reg2.priority, pointType: reg2.pointType, condition: reg2.condition, description: reg2.description }, reg2)
      && leg.priority > reg2.priority,
    baseLegsUntouched: same(d2.buyLegs.slice(0, BASE_BUY), base.data.definition.buyLegs),
    sellLegsOnlyThreeChanged: JSON.stringify(changedSell) === JSON.stringify([...MM_SELL_LEGS].sort()) && d2.sellLegs.length === BASE_SELL,
    sellLegsEqualDerived: same(d2.sellLegs, extendMmSellLegs(base.data.definition.sellLegs, DEF.MM_TYPES_MAIN, DEF.MM_TYPES_AB)),
    modulesUntouched: same(d2.modules, base.data.definition.modules),
  };
  console.log('PACK_CHECK ' + JSON.stringify(checks));
  if (Object.values(checks).some((v) => !v)) process.exit(1);
  console.log(`PACK_INFO name=${back.data.name} version=${back.data.version} buyLegs=${d2.buyLegs.length} sellLegs=${d2.sellLegs.length} registry=${POINT_TYPE_VERSION} legPriority=P${leg.priority}`);
  console.log('PACK_ID=' + packId);
  process.exit(0);
})().catch((e) => { console.error('PACK_FATAL ' + (e.stack || e.message)); process.exit(1); });
