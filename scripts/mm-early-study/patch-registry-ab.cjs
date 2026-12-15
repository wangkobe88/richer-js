#!/usr/bin/env node
/**
 * T319 A/B 注册表补丁（幂等；只在 182 隔离工作树内使用，不提交 main）：
 * 在 POINT_TYPES 的 high_hold_retail 条目之前插入试验臂类型（active:false），并把 POINT_TYPE_VERSION
 * 改成带 -AB 后缀的版本串。补丁后断言：类型在册、inactive、判据逐字 = ab-definition、现有激活表不变。
 * 用法：node scripts/mm-early-study/patch-registry-ab.cjs [--check]  （--check 只校验不改）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const FILE = path.join(ROOT, 'src/market-analysis/point-type-router.js');
const DEF = require('./ab-definition.cjs');

const ANCHOR_ID = "        id: 'high_hold_retail',";
const MARKER = 'T319 A/B 对拍临时补丁';

function main() {
  const checkOnly = process.argv.includes('--check');
  let src = fs.readFileSync(FILE, 'utf8');
  const before = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const baseVersion = before.POINT_TYPE_VERSION;
  const patched = src.includes(MARKER);

  if (!patched) {
    if (checkOnly) { console.error('NOT_PATCHED'); process.exit(2); }
    if (/^PT\d+-AB$/.test(baseVersion)) throw new Error('版本串已是 -AB 形状但找不到补丁标记：' + baseVersion);
    const idx = src.indexOf(ANCHOR_ID);
    if (idx < 0) throw new Error('找不到锚点 high_hold_retail');
    if (src.indexOf(ANCHOR_ID, idx + 1) >= 0) throw new Error('锚点不唯一');
    // 条目以「    {\n」开头：从锚点行往前找到最近的一行恰为四空格 + {
    const open = src.lastIndexOf('\n    {\n', idx);
    if (open < 0 || idx - open > 400) throw new Error('找不到 high_hold_retail 条目的起始括号');
    const insertAt = open + 1;
    const entry = [
      `    // ── ${MARKER}（未提交；182 隔离工作树专用，对拍后即弃）──`,
      `    // ${DEF.LABEL}（${DEF.TYPE_ID}，active:false）：判据单一真相源 scripts/mm-early-study/ab-definition.cjs`,
      '    {',
      `        id: '${DEF.TYPE_ID}',`,
      '        active: false,',
      `        label: '${DEF.LABEL}',`,
      `        condition: ${JSON.stringify(DEF.CONDITION)},`,
      `        policy: ${JSON.stringify(DEF.POLICY)},`,
      '    },',
      '',
    ].join('\n');
    src = src.slice(0, insertAt) + entry + src.slice(insertAt);
    // 版本串：'PT167' → 'PT168-AB'（原值记进注释，回读断言用）
    const vRe = /^const POINT_TYPE_VERSION = '([^']+)';/m;
    const vm = src.match(vRe);
    if (!vm) throw new Error('找不到 POINT_TYPE_VERSION 常量');
    src = src.replace(vRe, `const POINT_TYPE_VERSION = '${DEF.POINT_TYPE_VERSION_AB}'; // ← ${MARKER}：原 ${vm[1]}`);
    fs.writeFileSync(FILE, src);
    console.log(`PATCHED ${vm[1]} → ${DEF.POINT_TYPE_VERSION_AB} (+${DEF.TYPE_ID})`);
  } else {
    console.log(`ALREADY_PATCHED version=${baseVersion}`);
  }

  // ── 回读断言（清 require 缓存后重新加载）──
  delete require.cache[require.resolve(FILE)];
  const R = require(FILE);
  const t = R.POINT_TYPES.find((x) => x.id === DEF.TYPE_ID);
  const idxNew = R.POINT_TYPES.findIndex((x) => x.id === DEF.TYPE_ID);
  const idxHhr = R.POINT_TYPES.findIndex((x) => x.id === 'high_hold_retail');
  const idxUnfired = R.POINT_TYPES.findIndex((x) => x.id === 'unfired_low_activity');
  const activeIds = R.POINT_TYPES.filter((x) => x.active !== false).map((x) => x.id);
  const checks = {
    version: R.POINT_TYPE_VERSION === DEF.POINT_TYPE_VERSION_AB,
    typeExists: !!t,
    inactive: !!t && t.active === false,
    conditionExact: !!t && t.condition === DEF.CONDITION,
    policyExact: !!t && JSON.stringify(t.policy) === JSON.stringify(DEF.POLICY),
    // 排位：全部现行激活类型之后（不抢现行类型的票）、试验臂 high_hold_retail 之前
    rank: idxUnfired < idxNew && idxNew < idxHhr,
    activeSetUnchanged: JSON.stringify(activeIds) === JSON.stringify(['downtrend_recovery_reentry', 'stall_recovery_reentry',
      'famous_holder_cold_pit', 'strongbacker_solo_dance', 'suspected_weak_zhuang', 'smart_money_trend_climb', 'steady_trend_climb',
      'market_maker_regular_pit', 'unfired_low_activity', 'normal']),
  };
  console.log('PATCH_CHECK ' + JSON.stringify(checks));
  if (Object.values(checks).some((v) => !v)) process.exit(1);
}
main();
