#!/usr/bin/env node
/**
 * T409 强势做市币拆分（PT280）单测——零 DB 零网络。
 *
 * 用户裁定（2026-12-19，T405 五窗扫描依据）：
 *   「这个买入臂……初衷是爆拉快速出内盘的代币，不在底部区间停留，curVs ≥ 238.92 中有一部分是这样的；
 *    第二种，就是 curVs ≤ 99.79 这种，前期多块捆绑较多，但是绝非快速拉盘型的，庄偏弱，这种就求一个性价比……
 *    总体上，我认为可以把这个臂拆分为两个臂，因为本质上，是两种交易对象。」
 *   「低位弱做市型……以当前策略为基准」（不迁 regular 门臂）。
 *
 * 覆盖：
 *   A. 注册表：rhythm=快出内盘高 curVs 臂（[238.92,600]）；market_maker_low_pit=低位弱做市臂（[80,100]，
 *      其余子句与 rhythm 原判据逐字同文、policy 同组五臂）；缺省 active；排位 rhythm → low → regular。
 *   B. 主包 P20/P21 两层同文；P21 追加买腿数组末位（既有位置 id 零漂移）；做市类型列表生成物含 low。
 *   C. 新卖腿 mmInnerTradesExit：boughtByPointType == rhythm ∧ sinceLaunchTrades >= 120，全清/立即卖/P1/冷却 10s；
 *      条件真值表：仅 rhythm、恰线 120 触发，regular/late/low 不触发。
 *   D. 做市专属逻辑清单/卖出门豁免/砸盘硬出口清单认低位类型；web 短名「低位做市」。
 *
 * 用法：node test/_test_mm_split_t409.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const MMS = require(path.join(ROOT, 'src/market-analysis/mm-shape-monitor.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

let pass = 0, fail = 0;
const ok = (cond, msg) => {
    if (cond) { pass++; console.log('  ✓ ' + msg); }
    else { fail++; console.log('  ✗ ' + msg); }
};

const RHYTHM = R.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit');
const LOW = R.POINT_TYPES.find((t) => t.id === 'market_maker_low_pit');
const REGULAR = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
const IDS = R.POINT_TYPES.map((t) => t.id);

console.log(`A. 注册表（${R.POINT_TYPE_VERSION}）`);
ok(R.POINT_TYPE_VERSION === 'PT304', 'A1 版本 PT280');
ok(!!RHYTHM && !!LOW && LOW.active === false && RHYTHM.active === true, 'A2 rhythm 缺省 active:true；T410 起 low active:false 留档不激活');
ok(IDS.indexOf(LOW.id) === IDS.indexOf(RHYTHM.id) + 1
    && IDS.indexOf('mm_early_organic_momentum') === IDS.indexOf(LOW.id) + 1
    && IDS.indexOf('high_momentum_cool_turnover') === IDS.indexOf('mm_early_organic_momentum') + 1
    && IDS.indexOf(REGULAR.id) === IDS.indexOf('high_momentum_cool_turnover') + 1,
    'A3 排位 rhythm → low → T429 新类型 A/B → regular');
ok(R.effectivePointTypeActive(null)['market_maker_low_pit'] === false
    && R.effectivePointTypeActive({ market_maker_low_pit: true })['market_maker_low_pit'] === true,
    'A4 effectivePointTypeActive(null) 缺省不激活低位臂；实验级显式覆盖可再启用');
ok(RHYTHM.condition.includes('currentVsLaunchPct >= 212 AND currentVsLaunchPct <= 600')
    && !RHYTHM.condition.includes('currentVsLaunchPct >= 80')
    && RHYTHM.condition.includes('AND marketBnbPerWallet10m >= 0.229 '), 'A5 快出内盘臂 curVs 区间 [212, 600] + marketBnbPerWallet10m >= 0.229（P-20261222-0406-rhythm-recall 0.26→0.229）');
ok(LOW.condition.includes('currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 100'), 'A6 低位臂 curVs 区间 [80, 100]');
ok(LOW.condition === RHYTHM.condition.replace('currentVsLaunchPct >= 212 AND currentVsLaunchPct <= 600', 'currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 100').replace(' AND marketBnbPerWallet10m >= 0.229', '').replace('AND tradedBlkCount >= 7 ', 'AND tradedBlkCount >= 8 ').replace('AND minMaxBlockSpan >= 7 ', 'AND minMaxBlockSpan >= 8 ').replace(' OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.73)', ''),
    'A7 低位臂判据 = 快出内盘臂判据只换 curVs 区间（T414 起快出内盘臂多 marketBnbPerWallet10m 门；低位臂留档不动）');
ok(LOW.condition.includes('(actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100)')
    && LOW.condition.includes('(famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100)'),
    'A8 低位臂保留原策略两条 curVs<=100 放宽臂（以当前策略为基准）');
ok(JSON.stringify(LOW.policy) === JSON.stringify(RHYTHM.policy), 'A9 低位臂 policy 与快出内盘臂逐字相同（同组五臂 + actFront/cheat/buyPoint）');
{
    const faKeys = new FA({}, { info() {}, warn() {}, error() {} }).getFactorKeys();
    R.assertPointTypesValid(faKeys);
    ok(true, 'A10 注册表过 FA 真键集校验');
    const ev = new ConditionEvaluator();
    const base = {
        tokenAgeSec: 5, actTotalBnb: 4, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90, bundleBlockDensityPct: 60,
        firstBlockBuyAmountSharePct: 10, tradedBlkCount: 10, minMaxBlockSpan: 10, bundle2WalletBnbSharePct: 70,
        launchBundleClusterSharePct: 20, currentVsLaunchPct: 300, marketBnbPerWallet10m: 0.5, sinceLaunchTrades: 50, famousBuySharePct: 5,
        famousHoldSharePct: 3, famousLifetimeBuyN: 1, top1HolderSupplyPct: 5, top2HolderCircPct: 20,
        devSelfBuySupplyPct: 0, devHoldSupplyPct: 0,
    };
    ok(ev.evaluate(RHYTHM.condition, base) === true, 'A11 快出内盘臂：curVs=300 → 命中');
    ok(RHYTHM.condition.includes('(famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100 OR (blockLiquidityMedBnb >= 0.83 AND blockLiquidityCv <= 0.73))'), 'A11b T445 续二 famous 子句「整体大额块」形态豁免（med>=0.83 ∧ cv<=0.73；P-20261222-0406-rhythm-recall 0.72→0.73）');
    ok(ev.evaluate(RHYTHM.condition, { ...base, famousLifetimeBuyN: 0, currentVsLaunchPct: 215.58, tradedBlkCount: 7, minMaxBlockSpan: 7, blockLiquidityMedBnb: 1.213, blockLiquidityCv: 0.612 }) === true, 'A11c 埃隆皇帝帧（curVs 215.58 / blk 7 / span 7 / famousN 0 / med 1.213 / cv 0.612）→ 命中强势做市币');
    ok(ev.evaluate(RHYTHM.condition, { ...base, famousLifetimeBuyN: 0, currentVsLaunchPct: 215.58, tradedBlkCount: 7, minMaxBlockSpan: 7, blockLiquidityMedBnb: 0.297, blockLiquidityCv: 1.287 }) === false, 'A11d ViceCity 帧（famousN 0 / med 0.297 / cv 1.287）→ 不命中');
    ok(ev.evaluate(RHYTHM.condition, { ...base, famousLifetimeBuyN: 0, currentVsLaunchPct: 287.77, marketBnbPerWallet10m: 0.229, tradedBlkCount: 8, minMaxBlockSpan: 8, blockLiquidityMedBnb: 1.011, blockLiquidityCv: 0.73 }) === true, 'A11e 量子帧（famousN 0 / cv 287.77 / mkt 0.229 / blk 8 / span 8 / med 1.011 / cvr 0.73）→ 命中强势做市币');
    ok(ev.evaluate(RHYTHM.condition, { ...base, famousLifetimeBuyN: 0, currentVsLaunchPct: 287.77, marketBnbPerWallet10m: 0.2289, tradedBlkCount: 8, minMaxBlockSpan: 8, blockLiquidityMedBnb: 1.011, blockLiquidityCv: 0.73 }) === false, 'A11f 量子帧但 marketBnbPerWallet10m=0.2289（<0.229）→ 不命中');
    ok(ev.evaluate(RHYTHM.condition, { ...base, famousLifetimeBuyN: 0, currentVsLaunchPct: 287.77, marketBnbPerWallet10m: 0.229, tradedBlkCount: 8, minMaxBlockSpan: 8, blockLiquidityMedBnb: 1.011, blockLiquidityCv: 0.7301 }) === false, 'A11g 量子帧但 blockLiquidityCv=0.7301（>0.73）→ 不命中');
    ok(ev.evaluate(LOW.condition, base) === false, 'A12 低位臂：curVs=300 → 不命中');
    ok(ev.evaluate(RHYTHM.condition, { ...base, currentVsLaunchPct: 212 }) === true
        && ev.evaluate(RHYTHM.condition, { ...base, currentVsLaunchPct: 211.99 }) === false, 'A13 快出内盘臂下界恰线 212');
    ok(ev.evaluate(LOW.condition, { ...base, currentVsLaunchPct: 100 }) === true
        && ev.evaluate(LOW.condition, { ...base, currentVsLaunchPct: 100.01 }) === false
        && ev.evaluate(LOW.condition, { ...base, currentVsLaunchPct: 80 }) === true
        && ev.evaluate(LOW.condition, { ...base, currentVsLaunchPct: 79.99 }) === false, 'A14 低位臂上/下界恰线 100 / 80');
    ok(ev.evaluate(RHYTHM.condition, { ...base, currentVsLaunchPct: 150 }) === false
        && ev.evaluate(LOW.condition, { ...base, currentVsLaunchPct: 150 }) === false, 'A15 中间带 (100, 212) 两臂均不认（刻意空档）');
    ok(ev.evaluate(LOW.condition, { ...base, currentVsLaunchPct: 90, actTotalBnb: 0.5, famousLifetimeBuyN: 0 }) === true,
        'A16 低位带 actTotalBnb 低于 3.75 且无 famous 仍命中（原 rhythm 的 curVs<=100 放宽臂保留）');
    ok(ev.evaluate(RHYTHM.condition, base) === true && ev.evaluate(RHYTHM.condition, { ...base, marketBnbPerWallet10m: 0.229 }) === true
        && ev.evaluate(RHYTHM.condition, { ...base, marketBnbPerWallet10m: 0.2289 }) === false
        && ev.evaluate(RHYTHM.condition, { ...base, marketBnbPerWallet10m: null }) === false,
        'A17 T414/P-0406 marketBnbPerWallet10m >= 0.229（恰线过 / 0.2289 不过 / null fail-closed）');
}

console.log('B. 主包两层同文与位置');
const P20 = PACK.buyLegs.find((l) => l.priority === 20);
const P21 = PACK.buyLegs.find((l) => l.priority === 21);
ok(P20 && P20.pointType === 'market_maker_rhythm_pit' && P20.condition === RHYTHM.condition, 'B1 P20 绑定 rhythm 且 condition ≡ 注册表');
ok(P21 && P21.pointType === 'market_maker_low_pit' && P21.condition === LOW.condition, 'B2 P21 绑定 low 且 condition ≡ 注册表');
ok(PACK.buyLegs.indexOf(P21) === 8 && PACK.buyLegs.length === 13
    && PACK.buyLegs[9].priority === 24 && PACK.buyLegs[10].priority === 25,
    'B3 P21 位置保持索引 8（既有位置 id 零漂移）；T429 追加 P24/P25 到末位');
ok(P21.buyPhase === 'first' && P21.maxExecutions === null && P21.cards === 4
    && P21.signalGate.maxTriggers === 3 && P21.signalGate.triggerCooldownSec === 3 && P21.signalGate.fpRetry === 0,
    'B4 P21 腿形状同 P20（首买/不限次/4 卡/signalGate 同款）');
ok(!!R.POINT_TYPES.find((t) => t.id === 'market_maker_low_pit' && t.active === false) && PACK.buyLegs.some((l) => l.priority === 21 && l.pointType === 'market_maker_low_pit'), 'B5 T440：低位做市币注册表留档（T410 停用）+ P21 专属腿仍在主包');
ok(!MM.MARKET_MAKER_BUY_TYPES.includes('market_maker_low_pit'), 'B6 T440 做市类型清单按当前在役买入臂重列：已停用的低位做市币移出清单');
const mmCond = MM.marketMakerBuyTypeCondition();
const notMmCond = MM.notMarketMakerBuyTypeCondition();
ok(!mmCond.includes('market_maker_low_pit') && !notMmCond.includes('market_maker_low_pit')
    && mmCond.includes('mm_early_organic_momentum') && mmCond.includes('high_momentum_cool_turnover'),
    'B6b 做市类型条件生成物按 T440 清单（不含 low_pit；含 T429 两新类型）');
for (const id of ['mmShapeBreak', 'mmBreakdownExit', 'hardStopLoss']) {
    ok(!PACK.sellLegs.find((l) => l.id === id).condition.includes('market_maker_low_pit'), `B7 ${id} 条件不再含已移出清单的低位做市币`);
}
for (const p of [22, 23]) {
    ok(!PACK.buyLegs.find((l) => l.priority === p).condition.includes('market_maker_low_pit'), `B8 P${p} 回补条件不再含低位做市币`);
}

console.log('C. 新卖腿 mmInnerTradesExit');
const EXIT = PACK.sellLegs.find((l) => l.id === 'mmInnerTradesExit');
ok(!!EXIT && PACK.sellLegs[PACK.sellLegs.length - 2] === EXIT && PACK.sellLegs[PACK.sellLegs.length - 1].id === 'entrySmallSellBundleExit', 'C1 mmInnerTradesExit 位于 T443 新腿之前（T443 末位 entrySmallSellBundleExit）');
ok(EXIT.condition === "boughtByPointType == 'market_maker_rhythm_pit' AND sinceLaunchTrades >= 120", 'C2 条件文本');
ok(EXIT.action === 'sell' && EXIT.cards === 'all' && EXIT.bypassDebounce === true && EXIT.priority === 1
    && EXIT.cooldownSec === 10 && EXIT.maxExecutions === null, 'C3 全清/立即卖/P1/冷却 10s/不限次');
{
    const ev = new ConditionEvaluator();
    const f = (bpt, n) => ({ boughtByPointType: bpt, sinceLaunchTrades: n });
    ok(ev.evaluate(EXIT.condition, f('market_maker_rhythm_pit', 120)) === true, 'C4 rhythm 恰线 120 触发');
    ok(ev.evaluate(EXIT.condition, f('market_maker_rhythm_pit', 119.99)) === false, 'C5 rhythm 119.99 不触发');
    for (const bpt of ['market_maker_low_pit', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit', null, undefined]) {
        ok(ev.evaluate(EXIT.condition, f(bpt, 500)) === false, `C6 ${String(bpt)} 不触发`);
    }
    ok(ev.evaluate(EXIT.condition, { boughtByPointType: 'market_maker_rhythm_pit' }) === false, 'C7 缺 sinceLaunchTrades fail-closed');
}

console.log('D. 做市专属逻辑清单与前端短名');
ok(MMS.MM_SHAPE_EXEMPT_BUY_TYPES.includes('market_maker_low_pit') || MMS.isMmShapeExemptBuyType('market_maker_low_pit') === true,
    'D1 mm-shape-monitor 豁免类型含低位做市币');
ok(Array.isArray(FA.SLAM_NO_COVER_TYPES) && FA.SLAM_NO_COVER_TYPES.includes('market_maker_low_pit'),
    'D2 SLAM_NO_COVER_TYPES 含低位做市币（砸盘无承接硬出口适用）');
{
    const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
    ok(/market_maker_low_pit:\s*'低位做市'/.test(js), 'D3 收益页短名表含低位做市币（低位做市）');
}

console.log(`\n_test_mm_split_t409: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
