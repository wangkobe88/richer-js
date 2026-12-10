#!/usr/bin/env node
// T313 A 臂：对拍工作树的临时注册表补丁——把 market_maker_rhythm_pit 判据换成指定变体。
// 只在对拍工作树里用（不提交、不 bump POINT_TYPE_VERSION；主树/origin 不受影响）。
// 对拍包由 tmp-t313-pack.cjs 从「本工作树的注册表」取判据全文写进 P20 腿（两层同文）。
// 用法（工作树根目录）：node scripts/tmp-t313-patch-registry.cjs <a0|a2>
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js');

const VARIANTS = {
  // A0 字面版：现行判据（PT137）只删「bundleBlockDensityPct >= 55」；同块双钱包占比子句本来就在判据里
  a0: 'tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuyShare < 0.25 '
    + 'AND tradedBlkCount >= 8 '
    + 'AND minMaxBlockSpan >= 8 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
    + 'AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 '
    + 'AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 '
    + 'AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100) '
    + 'AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40 '
    + 'AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)',
  // A2 识别层整体换口径：节奏键 ∧ 同块双钱包占比 ≥60（替捆绑密度）∧ 开盘簇 ≤40 ∧ 价格带 [80,600] ∧ 块数 ≥8 ∧ 块跨度 ≥8
  // （去掉捆绑密度、首块占比、庄无钱门、早熟窗、famous 三子句、集中度、dev——这些归方案 B 逐条重标定）
  a2: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
    + 'AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8',
  // B1：A2 加回首块占比 <0.25（2026-12-08 用户「那就一步步走吧，先加回首块占比 <0.25」）
  b1: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuyShare < 0.25 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
    + 'AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8',
  // A2G80：A2 将 blockGapLe1Pct16 >= 85 放松一格到 >= 80（2026-12-08 用户拍板引擎对拍）
  a2g80: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
    + 'AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8',
  // A2G80F20：A2G80 基础上加第一条过滤「首块买入占总供应量 < 20%」（2026-12-08 用户「一步步加条件吧，这样更稳妥」）
  a2g80f20: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuySupplyPct < 20 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
    + 'AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8',
  // A2G80F20_SP110：触发判据与 a2g80f20 逐字相同，门层激活做市卖压偏重臂 mm_heavy_sell_pressure（netLong<=50 ∧ curVs>110%）
  a2g80f20_sp110: {
    condition: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
      + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
      + 'AND bundle2WalletBnbSharePct >= 60 '
      + 'AND firstBlockBuySupplyPct < 20 '
      + 'AND launchBundleClusterSharePct <= 40 '
      + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
      + 'AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8',
    activateArms: ['mm_heavy_sell_pressure'],
  },
  // A2G80F20_SP110_B70：在 a2g80f20_sp110 基础上加 tradedBlkCount <= 70（2026-12-08 用户拍板）
  a2g80f20_sp110_b70: {
    condition: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
      + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
      + 'AND bundle2WalletBnbSharePct >= 60 '
      + 'AND firstBlockBuySupplyPct < 20 '
      + 'AND launchBundleClusterSharePct <= 40 '
      + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
      + 'AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8',
    activateArms: ['mm_heavy_sell_pressure'],
  },
  // A2G80F20_SP110_B70_NOT10：同触发判据，门层再激活臭名昭著钱包重仓臂 mm_notorious_holder（notoriousWalletCircPct>=10%）
  a2g80f20_sp110_b70_not10: {
    condition: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
      + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
      + 'AND bundle2WalletBnbSharePct >= 60 '
      + 'AND firstBlockBuySupplyPct < 20 '
      + 'AND launchBundleClusterSharePct <= 40 '
      + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
      + 'AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8',
    activateArms: ['mm_heavy_sell_pressure', 'mm_notorious_holder'],
  },
  // A2G80F20_SP110_B70_NOT10_GB：同触发判据，门层激活三臂——卖压偏重 / 臭名昭著钱包重仓 / 巨大购买块
  // （T313 续七 FP73 mm_giant_buy_block：maxBlockBuyBnb>=3；2026-12-10 用户「先不用回测，因为影响范围小」——
  //   变体先备好、用户点名再跑。⚠工作树须含 FP73〔提交 ba1cf9ad 及之后〕：下方有硬断言，旧代码上拒跑）
  a2g80f20_sp110_b70_not10_gb: {
    condition: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
      + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
      + 'AND bundle2WalletBnbSharePct >= 60 '
      + 'AND firstBlockBuySupplyPct < 20 '
      + 'AND launchBundleClusterSharePct <= 40 '
      + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
      + 'AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8',
    activateArms: ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block'],
  },
  // A2G80F20_SP110_B70_NOT10_BD：同触发判据，在 not10（卖压偏重 / 臭名昭著钱包重仓）之上只多激活一条
  // 「大单钱包已开始出货」臂 mm_big_buyer_dumping（T313 续十 FP74：单笔买入>=1.5B 的钱包在那笔之后又卖出>=2笔
  //   且最近一笔卖出距今<=10s；2026-12-10 用户裁定「1.5 B 吧，卖 2 笔问题不大，也可以考虑再加个限制，距离最后一次
  //   砸盘不能太近，尽可能避免误伤」）。单变量对拍臂：对照 = not10（同包同判据，只差这一条臂）。
  //   ⚠工作树须含 FP74：下方有硬断言，旧代码上拒跑。
  a2g80f20_sp110_b70_not10_bd: {
    condition: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
      + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 80 '
      + 'AND bundle2WalletBnbSharePct >= 60 '
      + 'AND firstBlockBuySupplyPct < 20 '
      + 'AND launchBundleClusterSharePct <= 40 '
      + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
      + 'AND tradedBlkCount >= 8 AND tradedBlkCount <= 70 AND minMaxBlockSpan >= 8',
    activateArms: ['mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_big_buyer_dumping'],
  },
  // B3：B1 再加集中度 top1/top2（候选，未跑；用户点名才用）
  b3: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 '
    + 'AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 '
    + 'AND bundle2WalletBnbSharePct >= 60 '
    + 'AND firstBlockBuyShare < 0.25 '
    + 'AND launchBundleClusterSharePct <= 40 '
    + 'AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 '
    + 'AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8 '
    + 'AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40',
};

// ★PT144 起停用（2026-12-10 做市识别两版并存落地）：最后一轮对拍变体 a2g80f20_sp110_b70_not10 已落地为注册表新类型
//   market_maker_regular_pit「普通做市币」（缺省激活，专属腿=主包 P26）；本脚本打的条目 market_maker_rhythm_pit 已改名
//   「强势做市币」且缺省不激活——再在本脚本上做对拍 = 改的是一个不参与分类的条目，跑出来的是假结果。
//   要改做市判据：直接改注册表新类型条目 + 主包 P26（两层同文，单测 _test_mm_regular_type 对锁）并重新部署。
//   变体定义保留在下方（判据演进留档；_test_mm_regular_type A5 读取变体文本与注册表对锁）。PT144 之前的代码上仍可运行。
{
  const cur = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
  if (cur.POINT_TYPES.some((t) => t.id === 'market_maker_regular_pit')) {
    console.error('REFUSE: 本对拍变体已落地为 market_maker_regular_pit（PT144，注册表 ' + cur.POINT_TYPE_VERSION + '）——本脚本只服务 PT144 之前的工作树；改做市判据请改注册表新类型条目与主包 P26');
    process.exit(7);
  }
}

const name = process.argv[2];
if (!VARIANTS[name]) { console.error('用法：node scripts/tmp-t313-patch-registry.cjs <' + Object.keys(VARIANTS).join('|') + '>'); process.exit(1); }
const spec = typeof VARIANTS[name] === 'string' ? { condition: VARIANTS[name], activateArms: null } : VARIANTS[name];
const text = spec.condition;
const activateArms = Array.isArray(spec.activateArms) && spec.activateArms.length ? spec.activateArms : null;

// 版本硬断言（红线 15）：激活清单里的每个臂码须在本工作树的因子门里真实存在且属显式激活臂。
// 旧代码上激活一个不存在的臂=静默零拦截，跑出来的「本臂无效」是假结论。
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
if (activateArms) {
  for (const a of activateArms) {
    if (!FP.GATE_ARM_CODES[a]) throw new Error(`工作树因子门里没有臂 ${a}（FACTOR_PREBUY_VERSION=${FP.FACTOR_PREBUY_VERSION}）——代码版本过旧，先把工作树快进到含该臂的提交`);
    if (!FP.ACTIVATION_ONLY_ARM_CODES.has(a)) throw new Error(`臂 ${a} 不是显式激活臂（ACTIVATION_ONLY_ARM_CODES）`);
  }
}

let s = fs.readFileSync(FILE, 'utf8');
const idIdx = s.indexOf("id: 'market_maker_rhythm_pit'");
if (idIdx < 0) throw new Error('找不到 market_maker_rhythm_pit 条目');
const cIdx = s.indexOf('\n        condition:', idIdx);
const pIdx = s.indexOf('\n        policy:', cIdx);
const pEndIdx = s.indexOf('\n        },', pIdx);
if (cIdx < 0 || pIdx < 0 || pEndIdx < 0 || pIdx < cIdx) throw new Error('找不到判据/政策的边界');
const policyBlock = activateArms
  ? `\n        policy: {\n            factorCheckArms: 'skip',\n            factorCheckArmActivate: ${JSON.stringify(activateArms)},\n            actFront: 'pass',\n            cheatCheck: 'skip',\n            buyPoint: 'stuffingOnly',\n        },`
  : `\n        policy: {\n            factorCheckArms: 'skip',\n            actFront: 'pass',\n            cheatCheck: 'skip',\n            buyPoint: 'stuffingOnly',\n        },`;
s = s.slice(0, cIdx)
    + `\n        condition: '${text}', // T313 臂 ${name}：对拍工作树临时补丁（未提交）；原文见 git`
    + policyBlock
    + s.slice(pEndIdx + '\n        },'.length);
fs.writeFileSync(FILE, s);

// 回读断言：模块里的判据与 policy 必须逐字等于变体定义
delete require.cache[require.resolve(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'))];
const reg = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const mm = reg.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit');
if (mm.condition !== text) throw new Error('回读判据 ≠ 变体全文');
const gotAct = Array.isArray(mm.policy && mm.policy.factorCheckArmActivate) ? mm.policy.factorCheckArmActivate : null;
if (JSON.stringify(gotAct) !== JSON.stringify(activateArms)) throw new Error(`回读 policy.factorCheckArmActivate=${JSON.stringify(gotAct)} ≠ ${JSON.stringify(activateArms)}`);
if (mm.condition.includes('bundleBlockDensityPct')) throw new Error('判据仍含 bundleBlockDensityPct');
if (name === 'a2' && /firstBlockBuyShare|sinceLaunchTrades|famous|top1Holder|top2Holder|devSelfBuy/.test(mm.condition)) throw new Error('a2 不应含买点过滤子句');
if (name === 'a0' && !/firstBlockBuyShare < 0.25/.test(mm.condition)) throw new Error('a0 应保留首块占比子句');
if (name === 'b1' && (!/firstBlockBuyShare < 0.25/.test(mm.condition) || /sinceLaunchTrades|famous|top1Holder|top2Holder|devSelfBuy|actTotalBnb >= 3.75/.test(mm.condition))) throw new Error('b1 应只比 a2 多首块占比子句');
if (name === 'b3' && (!/firstBlockBuyShare < 0.25/.test(mm.condition) || !/top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40/.test(mm.condition) || /sinceLaunchTrades|famous|devSelfBuy|actTotalBnb >= 3.75/.test(mm.condition))) throw new Error('b3 应只比 b1 多集中度子句');
console.log(`PATCH_OK variant=${name} POINT_TYPE_VERSION=${reg.POINT_TYPE_VERSION} FACTOR_PREBUY_VERSION=${FP.FACTOR_PREBUY_VERSION} active=${mm.active} activateArms=${JSON.stringify(gotAct)}`);
console.log(`PATCH_COND=${mm.condition}`);
