#!/usr/bin/env node
/**
 * 「创建即上涨·途中无回调·高点接盘」形态 A/B 对拍包派生（182 跑；2026-11-29 用户提问
 * 「看看这种形态整体的表现如何，能不能砍」）。
 *
 * 只读主包 trading-standard-v1 **库内最新版** definition → 给 steady 专属腿（P19，
 * pointType='steady_trend_climb'）condition 追加一条回调深度子句 → 以**新条目名**入库
 * （对拍包勿用同名包：原位版本化会让对拍退化成 A=B）。绝不改主包。
 *
 * 形状载体=上涨趋势认知族现成 FA 键 launchMaxPullbackPct（发出后 ≥5% 回调的最大深度；
 * 0=从无 ≥5% 回调）：
 *   --arm shallow：追加 (launchMaxPullbackPct <= 0 OR launchMaxPullbackPct >= L)
 *                  = 只砍「有过回调但都浅（最大 <L%）」；从无回调的直线上涨票照买
 *   --arm whole  ：追加 launchMaxPullbackPct >= L = 整个形态（含从无回调）都砍
 *
 * 用法：node scripts/tmp-nopullback-ab-pack.cjs --arm shallow|whole [--line 8] --name <新包名> [--desc "..."] [--commit]
 *       缺省 dry-run 只打印；--commit 写库（182）。
 */
'use strict';

function arg(k) {
  const i = process.argv.indexOf('--' + k);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const ARM = arg('arm');
const LINE = Number(arg('line') ?? 8);
const NAME = arg('name');
const DESC = arg('desc') || '';
const COMMIT = process.argv.includes('--commit');
const STEADY_TYPE = 'steady_trend_climb';

if (ARM !== 'shallow' && ARM !== 'whole') {
  console.error('FATAL --arm 须为 shallow|whole');
  process.exit(1);
}
if (!NAME) {
  console.error('FATAL --name <新包名> 必填');
  process.exit(1);
}
if (!(LINE > 0) || LINE >= 100) {
  console.error('FATAL --line 须在 (0,100)');
  process.exit(1);
}

function clauseOf(arm, line) {
  if (arm === 'shallow') return `(launchMaxPullbackPct <= 0 OR launchMaxPullbackPct >= ${line})`;
  return `launchMaxPullbackPct >= ${line}`;
}

/** 纯函数：返回 { definition, legIndex, before, after }；找不到唯一 steady 腿 → throw */
function derivePack(baseDef, arm, line) {
  const def = JSON.parse(JSON.stringify(baseDef));
  const legs = def.buyLegs || [];
  const hits = [];
  legs.forEach((l, i) => { if (l.pointType === STEADY_TYPE) hits.push(i); });
  if (hits.length !== 1) throw new Error(`主包 steady 专属腿（pointType=${STEADY_TYPE}）应恰一条，实得 ${hits.length}`);
  const i = hits[0];
  const leg = legs[i];
  const clause = clauseOf(arm, line);
  if (String(leg.condition).includes('launchMaxPullbackPct')) throw new Error('steady 腿条件已含 launchMaxPullbackPct——基底不是预期形状');
  const before = leg.condition;
  leg.condition = `${before} AND ${clause}`;
  return { definition: def, legIndex: i, before, after: leg.condition };
}

async function main() {
  // RICHER_ROOT：允许脚本放仓库外（/tmp）在 182 跑（cwd 须=仓库根：dbManager 读 ./config/.env）
  const ROOT = process.env.RICHER_ROOT || require('path').join(__dirname, '..');
  const { dbManager } = require(require('path').join(ROOT, 'src/services/dbManager'));
  const { StrategyLibraryService, validatePack } = require(require('path').join(ROOT, 'src/web/services/StrategyLibraryService'));
  const svc = new StrategyLibraryService();
  const db = dbManager.getClient();
  const { data: rows, error } = await db.from('strategy_library')
    .select('id,name,version,definition').eq('name', 'trading-standard-v1').limit(1);
  if (error) throw new Error(error.message);
  if (!rows.length) throw new Error('主包 trading-standard-v1 不存在');
  const base = rows[0];
  const dup = (await svc.list()).find((x) => x.name === NAME);
  if (dup) throw new Error(`条目名已存在: ${NAME}（对拍包须用新名，勿原位版本化）`);
  const { definition, legIndex, before, after } = derivePack(base.definition, ARM, LINE);
  const check = validatePack(definition);
  if (!check.valid) {
    console.error('FATAL 派生包校验失败（不入库）:\n  - ' + check.errors.join('\n  - '));
    process.exit(1);
  }
  console.log(`== 基底 == trading-standard-v1 v${base.version}（${base.id}）买 ${definition.buyLegs.length} 腿 / 卖 ${definition.sellLegs.length} 腿`);
  console.log(`== 目标腿 == buyLegs[${legIndex}] P${definition.buyLegs[legIndex].priority} pointType=${STEADY_TYPE}`);
  console.log('== 追加前 == ' + before);
  console.log('== 追加后 == ' + after);
  console.log(`== 新条目 == ${NAME}（arm=${ARM} line=${LINE}）`);
  if (!COMMIT) {
    console.log('\n[dry] 校验通过，未写库（--commit 在 182 执行写入）');
    return;
  }
  const row = await svc.create({ name: NAME, description: DESC, definition });
  console.log(`\n✅ 已创建对拍包: ${NAME} v${row.version}（id=${row.id}）——主包未动`);
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
}
module.exports = { derivePack, clauseOf };
