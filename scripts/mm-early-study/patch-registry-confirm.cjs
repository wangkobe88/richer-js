#!/usr/bin/env node
/**
 * T319 续二 A/B 注册表补丁（幂等；只在 182 隔离工作树内使用，**不提交 main**）：
 *   ① src/market-analysis/point-type-router.js：在 market_maker_regular_pit 条目之后插入「做市币-早买待确认」
 *      类型（active:true、带 premise），POINT_TYPE_VERSION 改成带 -AB 后缀的版本串（<main 版本> → <main 版本>-AB2，臂定义给）；
 *   ② src/market-analysis/market-maker-types.js：做市类型清单末尾追加本类型（卖侧做市专属逻辑一并生效）。
 * 补丁后回读断言（子进程干净加载）：版本串 / 类型在册且激活 / 判据·policy·premise 逐字 = ab-definition-confirm /
 * 排位紧随普通做市币 / 原有激活表不变 / 启动防线放行 / 做市类型清单 = 主库清单 + 本类型。
 * 用法：node scripts/mm-early-study/patch-registry-confirm.cjs [--check]   （--check 只校验不改）
 * 还原：git checkout -- src/market-analysis/point-type-router.js src/market-analysis/market-maker-types.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const REG_FILE = path.join(ROOT, 'src/market-analysis/point-type-router.js');
const MM_FILE = path.join(ROOT, 'src/market-analysis/market-maker-types.js');
const MARKER = 'T319 续二 A/B 对拍临时补丁';
const ACTIVE_MAIN = ['downtrend_recovery_reentry', 'stall_recovery_reentry', 'famous_holder_cold_pit', 'strongbacker_solo_dance',
  'suspected_weak_zhuang', 'smart_money_trend_climb', 'steady_trend_climb', 'market_maker_regular_pit', 'unfired_low_activity', 'normal'];

function doCheck() {
  const DEF = require('./ab-definition-confirm.cjs');
  const R = require(REG_FILE);
  const MM = require(MM_FILE);
  const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const t = R.POINT_TYPES.find((x) => x.id === DEF.TYPE_ID);
  const iNew = R.POINT_TYPES.findIndex((x) => x.id === DEF.TYPE_ID);
  const iReg = R.POINT_TYPES.findIndex((x) => x.id === DEF.CONFIRM_TYPE_ID);
  const regular = R.POINT_TYPES.find((x) => x.id === DEF.CONFIRM_TYPE_ID);
  const activeIds = R.POINT_TYPES.filter((x) => x.active !== false).map((x) => x.id);
  let guardOk = true; try { R.assertPointTypesValid(new FourMemeFactorAggregator({}).getFactorKeys()); } catch (_e) { guardOk = false; }
  const EP = require(path.join(ROOT, 'src/trading-engine/core/entry-premise.js'));
  const checks = {
    version: R.POINT_TYPE_VERSION === DEF.POINT_TYPE_VERSION_AB,
    typeExists: !!t,
    active: !!t && t.active === true,
    labelExact: !!t && t.label === DEF.LABEL,
    // 判据 = 普通做市币判据只改三个数（两层同文由构造保证）；policy ≡ 普通做市币
    conditionExact: !!t && t.condition === DEF.CONDITION && DEF.CONDITION === DEF.deriveCondition(regular.condition),
    policyEqualsRegular: !!t && same(t.policy, regular.policy) && same(t.policy, DEF.POLICY),
    premiseExact: !!t && same(t.premise, DEF.PREMISE) && same(EP.normalizePremise(t, R.POINT_TYPES), { confirmTypeId: DEF.CONFIRM_TYPE_ID, timeoutMs: DEF.TIMEOUT_SEC * 1000, confirmGate: true }),
    rankAfterRegular: iReg >= 0 && iNew === iReg + 1,
    regularUntouched: regular.condition === DEF.REGULAR_CONDITION && regular.active === true,
    activeSet: same(activeIds, ACTIVE_MAIN.flatMap((id) => (id === DEF.CONFIRM_TYPE_ID ? [id, DEF.TYPE_ID] : [id]))),
    startupGuardPasses: guardOk,
    engineEnabledForMainLikePack: EP.resolveEnginePremise(R.POINT_TYPES, null, [{ pointType: DEF.TYPE_ID }, { pointType: 'steady_trend_climb' }]).enabled === true,
    mmTypes: same(MM.MARKET_MAKER_BUY_TYPES, DEF.MM_TYPES_AB) && MM.isMarketMakerBuyType(DEF.TYPE_ID) === true,
    mmText: MM.marketMakerBuyTypeCondition() === DEF.mmTypeCondition(DEF.MM_TYPES_AB)
      && MM.notMarketMakerBuyTypeCondition() === DEF.notMmTypeCondition(DEF.MM_TYPES_AB),
    // 注册表里标记出现两次（条目注释 + 版本串行注记），做市清单里一次
    markers: fs.readFileSync(REG_FILE, 'utf8').split(MARKER).length - 1 === 2 && fs.readFileSync(MM_FILE, 'utf8').split(MARKER).length - 1 === 1,
  };
  console.log('PATCH_CHECK ' + JSON.stringify(checks));
  if (Object.values(checks).some((v) => !v)) process.exit(1);
  console.log(`PATCH_OK version=${R.POINT_TYPE_VERSION} type=${DEF.TYPE_ID} premise=${t.premise.confirmType}≤${t.premise.timeoutSec}s mmTypes=${MM.MARKET_MAKER_BUY_TYPES.join(',')}`);
}

function doPatch() {
  const checkOnly = process.argv.includes('--check');
  if (checkOnly) { doCheck(); return; }
  const DEF = require('./ab-definition-confirm.cjs');
  let reg = fs.readFileSync(REG_FILE, 'utf8');
  let mm = fs.readFileSync(MM_FILE, 'utf8');
  const regPatched = reg.includes(MARKER), mmPatched = mm.includes(MARKER);
  if (regPatched !== mmPatched) throw new Error(`两处补丁状态不一致：注册表=${regPatched} 做市清单=${mmPatched}——请先 git checkout 还原两个文件`);

  if (!regPatched) {
    const before = require(REG_FILE);
    if (/^PT\d+-AB/.test(before.POINT_TYPE_VERSION)) throw new Error('版本串已是 -AB 形状但找不到补丁标记：' + before.POINT_TYPE_VERSION);
    // ① 注册表：普通做市币条目之后插入
    const anchor = "        id: 'market_maker_regular_pit',";
    const a = reg.indexOf(anchor);
    if (a < 0 || reg.indexOf(anchor, a + 1) >= 0) throw new Error('锚点 market_maker_regular_pit 缺失或不唯一');
    const end = reg.indexOf('\n    },\n', a);
    if (end < 0) throw new Error('找不到普通做市币条目的结束括号');
    const e = DEF.buildEntry();
    const entry = [
      `    // ── ${MARKER}（未提交；182 隔离工作树专用，对拍后即弃）──`,
      `    // ${DEF.LABEL}（${DEF.TYPE_ID}）：判据 = 普通做市币判据只改三个数、policy 逐字；单一真相源 scripts/mm-early-study/ab-definition-confirm.cjs`,
      '    {',
      `        id: ${JSON.stringify(e.id)},`,
      `        active: ${e.active},`,
      `        label: ${JSON.stringify(e.label)},`,
      `        condition: ${JSON.stringify(e.condition)},`,
      `        policy: ${JSON.stringify(e.policy)},`,
      `        premise: ${JSON.stringify(e.premise)},`,
      '    },',
      '',
    ].join('\n');
    const insertAt = end + '\n    },\n'.length;
    reg = reg.slice(0, insertAt) + entry + reg.slice(insertAt);
    const vRe = /^const POINT_TYPE_VERSION = '([^']+)';/m;
    const vm = reg.match(vRe);
    if (!vm) throw new Error('找不到 POINT_TYPE_VERSION 常量');
    reg = reg.replace(vRe, `const POINT_TYPE_VERSION = '${DEF.POINT_TYPE_VERSION_AB}'; // ← ${MARKER}：原 ${vm[1]}`);
    // ② 做市类型清单
    const oldLine = `const MARKET_MAKER_BUY_TYPES = Object.freeze([${DEF.MM_TYPES_MAIN.map((t) => `'${t}'`).join(', ')}]);`;
    const newLine = `const MARKET_MAKER_BUY_TYPES = Object.freeze([${DEF.MM_TYPES_AB.map((t) => `'${t}'`).join(', ')}]); // ← ${MARKER}（未提交；原 [${DEF.MM_TYPES_MAIN.map((t) => `'${t}'`).join(', ')}]）`;
    if (mm.split(oldLine).length - 1 !== 1) throw new Error('做市类型清单那行缺失或不唯一（main 已变？须同步 MM_TYPES_MAIN）');
    mm = mm.replace(oldLine, newLine);
    fs.writeFileSync(REG_FILE, reg);
    fs.writeFileSync(MM_FILE, mm);
    console.log(`PATCHED ${vm[1]} → ${DEF.POINT_TYPE_VERSION_AB} (+${DEF.TYPE_ID}；做市清单 +1)`);
  } else {
    console.log('ALREADY_PATCHED');
  }
  // 回读断言放子进程：本进程已 require 过补丁前的模块（require 缓存里是旧内容）
  const r = spawnSync(process.execPath, [__filename, '--check'], { stdio: 'inherit' });
  process.exit(r.status === 0 ? 0 : 1);
}

doPatch();
