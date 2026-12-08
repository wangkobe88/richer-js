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
};

const name = process.argv[2];
if (!VARIANTS[name]) { console.error('用法：node scripts/tmp-t313-patch-registry.cjs <a0|a2>'); process.exit(1); }
const text = VARIANTS[name];

let s = fs.readFileSync(FILE, 'utf8');
const idIdx = s.indexOf("id: 'market_maker_rhythm_pit'");
if (idIdx < 0) throw new Error('找不到 market_maker_rhythm_pit 条目');
const cIdx = s.indexOf('\n        condition:', idIdx);
const pIdx = s.indexOf('\n        policy:', cIdx);
if (cIdx < 0 || pIdx < 0 || pIdx < cIdx) throw new Error('找不到判据/政策的边界');
s = s.slice(0, cIdx)
    + `\n        condition: '${text}', // T313 A 臂 ${name}：对拍工作树临时补丁（未提交）；原文见 git`
    + s.slice(pIdx);
fs.writeFileSync(FILE, s);

// 回读断言：模块里的判据必须逐字等于变体全文
delete require.cache[require.resolve(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'))];
const reg = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const mm = reg.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit');
if (mm.condition !== text) throw new Error('回读判据 ≠ 变体全文');
if (mm.condition.includes('bundleBlockDensityPct')) throw new Error('判据仍含 bundleBlockDensityPct');
if (name === 'a2' && /firstBlockBuyShare|sinceLaunchTrades|famous|top1Holder|top2Holder|devSelfBuy/.test(mm.condition)) throw new Error('a2 不应含买点过滤子句');
if (name === 'a0' && !/firstBlockBuyShare < 0.25/.test(mm.condition)) throw new Error('a0 应保留首块占比子句');
console.log(`PATCH_OK variant=${name} POINT_TYPE_VERSION=${reg.POINT_TYPE_VERSION} active=${mm.active}`);
console.log(`PATCH_COND=${mm.condition}`);
