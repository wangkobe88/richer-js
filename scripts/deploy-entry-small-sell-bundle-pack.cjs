#!/usr/bin/env node
// T443 五窗 A/B 双包部署脚本（零行为漂移：同一代码提交、只差策略包定义）
//
// 背景：买入后小额捆绑砸盘确认离场卖腿 entrySmallSellBundleExit（见
//   src/market-analysis/entry-small-sell-bundle-exit.js）先在主包之外做 A/B：
//   对照包 = 源包（缺省 trading-standard-v1 v177）definition 逐字快照（冻结，防主包并发部署漂移）
//   处理包 = 源包 definition + sellLegs 数组末位追加 entrySmallSellBundleExit（唯一差异）
//   两包在同一代码提交（新 FA 因子照算但对照包不引用 = 行为零变化）下跑五窗，验收后再决定是否
//   把该卖腿并入主包 deploy-trading-strategy.cjs。
//
// 用法：
//   node scripts/deploy-entry-small-sell-bundle-pack.cjs [--src <策略包名|uuid>] [--control-name <名>] [--arm-name <名>] [--commit]
//   缺省 dry-run（本地只单行读，可跑）；--commit 须在 182 跑（写 strategy_library）。
'use strict';
const path = require('path');
const { ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG } = require('../src/market-analysis/entry-small-sell-bundle-exit');

const DEFAULT_SRC = 'trading-standard-v1';
const LEG_ID = 'entrySmallSellBundleExit';

function derivePacks(srcDef, { srcName, srcVersion, controlName, armName }) {
  if (!srcDef || typeof srcDef !== 'object' || Array.isArray(srcDef)) throw new Error('源包 definition 非对象');
  if (!Array.isArray(srcDef.sellLegs)) throw new Error('源包 definition.sellLegs 非数组');
  if (srcDef.sellLegs.some((l) => l && l.id === LEG_ID)) {
    throw new Error(`源包已含卖腿 ${LEG_ID}（主包已落定？）——不应再做该腿对拍包`);
  }
  const controlDef = JSON.parse(JSON.stringify(srcDef));
  const armDef = JSON.parse(JSON.stringify(srcDef));
  armDef.sellLegs.push(JSON.parse(JSON.stringify(ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG)));
  const controlDesc = `T443 A/B 对照钉住包：${srcName} v${srcVersion} definition 逐字快照（冻结防主包漂移；新 FA 因子照算但对照包不引用）`;
  const armDesc = `T443 A/B 处理包：${srcName} v${srcVersion} 逐字克隆 + sellLegs 末位追加 ${LEG_ID}`
    + '（买入后小额捆绑砸盘 ≥10 钱包×0.015~0.15B 且 ≥80% 卖方无前买 → 30s 内持仓峰回撤 ≥20% 全清；'
    + 'sell-gate-layer 豁免 famous/smart/machine/recovery 四在场门）';
  return { controlDef, armDef, controlDesc, armDesc };
}

function assertArmDiff(srcDef, armDef) {
  const a = JSON.parse(JSON.stringify(armDef));
  const added = a.sellLegs.pop();
  if (!added || added.id !== LEG_ID) throw new Error('处理包末位不是 entrySmallSellBundleExit');
  if (JSON.stringify(a) !== JSON.stringify(srcDef)) throw new Error('处理包除末位新卖腿外与原包不一致');
  const leg = added;
  if (leg.cards !== 'all' || leg.bypassDebounce !== true || leg.priority !== 0 || leg.action !== 'sell') {
    throw new Error('新卖腿形状不符（cards:all / bypassDebounce:true / priority:0 / action:sell）');
  }
  if (leg.condition !== 'secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20') {
    throw new Error(`新卖腿条件不符: ${leg.condition}`);
  }
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}
const norm = (v) => JSON.stringify(sortKeys(v));

async function main() {
  const argv = process.argv.slice(2);
  const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('用法: node scripts/deploy-entry-small-sell-bundle-pack.cjs [--src <策略包名|uuid>] [--control-name <名>] [--arm-name <名>] [--commit]');
    return;
  }
  const srcArg = argOf('--src') || DEFAULT_SRC;
  const { dbManager } = require('../src/services/dbManager');
  const c = dbManager.getClient();
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const q = c.from('strategy_library').select('id, name, version, definition').limit(1);
  const { data: rows, error } = UUID_RE.test(srcArg) ? await q.eq('id', srcArg) : await q.eq('name', srcArg);
  if (error) throw new Error(`策略包读取失败: ${error.message}`);
  const src = (rows || [])[0];
  if (!src) throw new Error(`源策略包不存在: ${srcArg}`);

  const controlName = argOf('--control-name') || `t443-pin-v${src.version}`;
  const armName = argOf('--arm-name') || 't443-small-bundle-exit';
  if (controlName === src.name || armName === src.name || controlName === armName) {
    throw new Error('源包 / 对照包 / 处理包名必须互不相同');
  }
  const { controlDef, armDef, controlDesc, armDesc } = derivePacks(src.definition, {
    srcName: src.name, srcVersion: src.version, controlName, armName,
  });
  assertArmDiff(src.definition, armDef);

  const { validatePack } = require('../src/web/services/StrategyLibraryService');
  for (const [name, def] of [[controlName, controlDef], [armName, armDef]]) {
    const chk = validatePack(def);
    if (!chk.valid) {
      console.error(`FATAL 包校验失败（${name}，不入库）:\n  - ` + chk.errors.join('\n  - '));
      process.exit(1);
    }
  }
  console.log(`源包: ${src.name} v${src.version}（id=${src.id}）买 ${src.definition.buyLegs.length} / 卖 ${src.definition.sellLegs.length}`);
  console.log(`对照包: ${controlName}（definition 逐字快照）`);
  console.log(`处理包: ${armName}（卖 ${armDef.sellLegs.length} 条 = 源 + 末位 ${LEG_ID}）`);
  console.log(`  condition: ${armDef.sellLegs[armDef.sellLegs.length - 1].condition}`);
  if (!argv.includes('--commit')) {
    console.log('\n[dry] 校验通过，未写库（--commit 在 182 执行写入）');
    return;
  }

  const { StrategyLibraryService } = require('../src/web/services/StrategyLibraryService');
  const svc = new StrategyLibraryService();
  const existing = await svc.list();
  for (const [name, def, desc] of [[controlName, controlDef, controlDesc], [armName, armDef, armDesc]]) {
    const cur = existing.find((x) => x.name === name);
    if (!cur) {
      const row = await svc.create({ name, description: desc, definition: def });
      console.log(`✅ 已创建: ${name} v${row.version}（id=${row.id}）`);
    } else {
      const full = await svc.getById(cur.id);
      if (norm(full.definition) === norm(def)) {
        console.log(`SKIP: ${name} v${full.version} definition 无变化（id=${full.id}）`);
      } else {
        throw new Error(`策略包 ${name} 已存在且 definition 不同（v${full.version}）——A/B 冻结包不可改；换 --control-name/--arm-name`);
      }
    }
  }
  // 写后回读断言
  const after = await svc.list();
  const ctlRow = after.find((x) => x.name === controlName);
  const armRow = after.find((x) => x.name === armName);
  if (!ctlRow || !armRow) throw new Error('写后回读缺包');
  const ctlDef = (await svc.getById(ctlRow.id)).definition;
  const armDef2 = (await svc.getById(armRow.id)).definition;
  if (norm(ctlDef) !== norm(controlDef)) throw new Error('回读对照包 definition 不符');
  if (norm(armDef2) !== norm(armDef)) throw new Error('回读处理包 definition 不符');
  assertArmDiff(ctlDef, armDef2);
  console.log(`✅ 回读成功: control=${controlName} v${ctlRow.version}（id=${ctlRow.id}） / arm=${armName} v${armRow.version}（id=${armRow.id}）`);
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
}
module.exports = { derivePacks, assertArmDiff, LEG_ID };
