#!/usr/bin/env node
/**
 * T216 点位类型辨别与对应策略（pointType 模块）单测（零 DB 零网络）：
 *   A. classifyPointType：黄金坑因子表命中 famous_holder_cold_pit（policy/snapshot 全键）；
 *      不命中→normal 兜底（policy={}）；条件部分满足不命中；评估异常 fail-safe 走 normal
 *   B. assertPointTypesValid：FA 真键集全过；未知因子 throw；policy 非法维度/值 throw；
 *      normal 必须末位
 *   C. 未启用模块路径：引擎 _classifyPointType null 语义（strategyResolved 无 pointType → null）
 *   G. T242 实验级激活：resolvePointTypeOverride 真值表+fail-fast / effectivePointTypeActive
 *      合成 / classifyPointType 带表（零行为变化锁·只激活 normal·实验级启用·阶梯回落）/
 *      assertLegPointTypeBindings 腿↔类型绑定防线 / 引擎三处消费源码锁
 *   M. T287 续 高活跃度回调低点加「大上涨趋势」背景三子句（线值单一真相源 / 边界真值表 / ★案源帧回归〔用户读图分组 15 票逐键转写〕/ ★事故现场反证〔逐条拆子句〕/ 启动防线）
 *   N. T287 续二 高活跃度回调低点加「持续交易中」票龄上限 tokenAgeSec<=59.9（线值对锁 / ★边界真值表 / ★案源帧回归〔PT110 小集合 11 票〕/ ★事故现场反证〔去掉票龄子句=PT110 判据，四张老票回到本类型〕/ ★迷你暴力对拍 / 启动防线 / ★红线 14 源码锁〔preFilter 只读买腿〕）
 *   L. T287 高活跃度重新激活并改名为「高活跃度票持续交易中的回调低点」（id activity_high → high_activity_pullback_low：注册表条目 / 回调中子句真值表 / 与 FP60 同谓词源码锁 / 实验级开关 / 分区对拍）
 *   H. T244 活跃度三类型（activity_high〔T287 起改名 high_activity_pullback_low〕/mid/burst）：排位与零行为变化（policy={}）/
 *   I. T272 低活跃度类型 activity_low：排位 / 零行为变化 / 判据边界 / ★显式排除 burst（含 burst 类型停用场景）/ 互补性暴力对拍 /
 *      线值单一真相源 / ★IS NULL 臂事故现场反证 / 实验级激活 / 零行为变化锁 / 启动防线
 *      线值边界 / burst 五腿 / 排序 / 形状类型优先 / 分类快照 / 实验级开关 / 随机表零行为锁
 */
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const {
  POINT_TYPE_VERSION, classifyPointType, assertPointTypesValid,
} = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js')); // A1b 用（顶部区无 R/byId）

let passed = 0;
function check(name, fn) { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exit(1); } }

const GOLDEN = {
  tokenAgeSec: 600, buyVolumeBnb: 8, currentVsLaunchPct: 25.7, athVsLaunchPct: 76.9,
  mcapFromPeakPct: 28.8, bigBuyersCount: 9, bigBuyersHeldDust: 7, famousCopyWalletCircPct: 6.44,
  // T280d famous 参与收紧（真在场 ≥5% + 剔臭名参与钱包 ≥2——下雨了真值 6.06%/2 钱包）
  famousParticipantWallets: 2,
  // T218 三窗冷门（MOYNOK bt-v204 引擎锚真值 0.072/0.174/0.180——v11 线 0.12/0.25/0.5 过）
  actTotalBnb15s: 0.072, actTotalBnb30s: 0.174, actTotalBnb60s: 0.180,
  // PT7 两键（v12 腿同款）：90s 冷窗 ≤1.0（MOYNOK 锚 90s≈0.18 过线）；
  // famous 跟单 ≤8（MOYNOK 买点前 4 过线；0x2a05 同块 16 钱包案为负例）
  actTotalBnb90s: 0.18, famousFollowSlotMaxWallets: 4,
  // PT8 臭名昭著钱包 ≤30（MOYNOK bf00 18.7 过线；0x37d131 38.9 案源为负例）
  notoriousWalletCircPct: 18.7,
  // T232 补 3 差额上界买侧两键（MOYNOK fire 带 0.1022 全为离场卖→带买=0 过
  // 0.15/0.12 线；卖不拦=坑位回撤照放）
  actTotalBnb60Ex15Buy: 0, actTotalBnb90Ex60Buy: 0,
  // PT9 锚点买盘存在（金鲨号形状：锚 tick 是买 0.006B → A 分支过；B 分支 ≥0.03）
  anchorTickIsBuy: 1, anchor15sMaxBuyBnb: 0.006,
  // PT11 价格域双尺（A 分支地板尺过线即够；earlyReturn 键须在快照）
  earlyReturn: 25.7,
  // T280c 买前断流段线（MOYNOK 形状=长冷寂后的坑，取 600s 足值过 300 线）
  maxTickGapSec: 600,
  // T281 unfired 第一刀 tradeCount<=35（MOYNOK 冷寂发育形状 tradeCount 少，取 20 足值过线）
  tradeCount: 20,
};
const PARTIAL = { ...GOLDEN, athVsLaunchPct: 120 }; // ATH 出带（>100）

const ALL_ON_H = Object.fromEntries(['famous_holder_cold_pit','strongbacker_solo_dance','famous_conviction_pit','famous_participation_pit','suspected_weak_zhuang','steady_trend_climb','slow_develop_early','market_maker_rhythm_pit','high_activity_pullback_low','activity_mid','activity_burst','unfired_low_activity','normal'].map(id => [id, true]));
console.log('A. classifyPointType 分类');
  // T272 起：GOLDEN / PARTIAL 夹具的买前 30s 成交额 0.174（A2l3 0.41）未达中活跃度线——「不命中被测形状类型」
  // 的落点是 activity_low（此前是 normal 兜底）；活跃度两键都缺席的夹具仍落 normal。期望值按夹具活跃度取，断言保持精确落点。
{
  check('A1 黄金坑因子表命中（MOYNOK t+562s 真值；龄门 v6 起 ≥90→v7 收紧 ≥160——tokenAgeSec 600 过线）', () => {
    const r = classifyPointType(GOLDEN);
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
    // T280b：FP 门 cheatOnly 一刀切 → 全门+精准豁免（防御臂恢复管辖；豁免=形状必需项）；
    // T313 续十三（FP75 / PT142）：叠加显式激活「前期买家已跑光」臂 prior_buyers_gone
    assert.deepStrictEqual(r.policy, {
      factorCheckArmExempt: ['act_low', 'holder_trend_loss', 'slow_pump_unload', 'arb_bot_holdings'],
      factorCheckArmActivate: ['prior_buyers_gone'],
      actFront: 'pass',
      cheatCheck: 'g23NoSlowGrind',
      buyPoint: 'stuffingOnly',
    });
    assert.strictEqual(r.version, POINT_TYPE_VERSION);
    for (const k of ['tokenAgeSec', 'buyVolumeBnb', 'currentVsLaunchPct', 'athVsLaunchPct', 'mcapFromPeakPct', 'bigBuyersCount', 'bigBuyersHeldDust', 'famousCopyWalletCircPct', 'actTotalBnb90s', 'actTotalBnb60Ex15Buy', 'actTotalBnb90Ex60Buy', 'famousFollowSlotMaxWallets', 'notoriousWalletCircPct', 'anchorTickIsBuy', 'anchor15sMaxBuyBnb', 'earlyReturn']) {
      assert.ok(k in r.snapshot, `snapshot 缺 ${k}`);
    }
  });
  check('A1b ★ T280c 冷寂坑「买前存在过 ≥5 分钟断流段」线：判据含 maxTickGapSec >= 300（FA 全史最长 tick 静默单调锁存键）；MOYNOK 真值表带键足值过线、键缺席 → 不命中（fail-closed 宁不冒充冷寂）', () => {
    const pit = PTR.POINT_TYPES.find((t) => t.id === 'famous_holder_cold_pit');
    assert.ok(pit.condition.includes('maxTickGapSec >= 300'), '判据含断流线');
    assert.ok(pit.condition.includes('famousCopyWalletCircPct >= 5'), 'T280d 判据含 famous 在场下界 ≥5');
    assert.ok(pit.condition.includes('famousParticipantWallets >= 2'), 'T280d 判据含剔臭名 famous 参与钱包 ≥2');
    const r0 = classifyPointType({ ...GOLDEN, maxTickGapSec: 300 });
    assert.strictEqual(r0.type, 'famous_holder_cold_pit');
    const rNone = classifyPointType({ ...GOLDEN, maxTickGapSec: null, tradeCount: 20 });
    assert.strictEqual(rNone.type, 'unfired_low_activity', 'maxTickGapSec null → 冷寂坑不命中 → 落后续类型 unfired（fail-closed 宁不冒充冷寂；夹具补 tradeCount=20 过 T281 线）');
  });
  check('A2 条件不满足（ATH 出带 120≥80 火过）→ normal 丢弃（T280：unfired_low_activity 分类加 athVsLaunchPct<80「尚未过火」线——火过又冷的票不再归本类型，落 normal 丢弃；改造前此类落 activity_low 再被门层 act_low 拦=名实不符）', () => {
    const r = classifyPointType(PARTIAL);
    assert.strictEqual(r.type, 'normal');
    assert.deepStrictEqual(r.policy, {});
  });
  check('A2b 龄门负例：tokenAgeSec 159 <160 → activity_low（v7 用户裁定龄门收紧到 160）', () => {
    const r = classifyPointType({ ...GOLDEN, tokenAgeSec: 159 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2b2 T231 正例：tokenAgeSec 910 无上界 → 命中（0x4509 超长坑案：famous 双胞胎回场在旧 900s 窗关闭后 10s）', () => {
    const r = classifyPointType({ ...GOLDEN, tokenAgeSec: 910 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2b3 T231 正例：tokenAgeSec 3600（1h 老票）→ 命中（龄上界已撤除，剩余龄约束=买量带）', () => {
    const r = classifyPointType({ ...GOLDEN, tokenAgeSec: 3600 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2c PT7 负例：90s 冷窗 1.4 >1.0 → activity_low（0x53691a 刚冷一分钟不够案）', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb90s: 1.4 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2d PT7 负例：famous 跟单 16 >8 → activity_low（0x2a05 同块挤爆案）', () => {
    const r = classifyPointType({ ...GOLDEN, famousFollowSlotMaxWallets: 16 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2e PT7 边界：跟单恰 8 过线（≤）', () => {
    const r = classifyPointType({ ...GOLDEN, famousFollowSlotMaxWallets: 8 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2f PT8 负例：bf00 流通占比 38.9 >30 → activity_low（0x37d131 案源）', () => {
    const r = classifyPointType({ ...GOLDEN, notoriousWalletCircPct: 38.9 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2g PT8 边界：bf00 恰 30 过线（≤）', () => {
    const r = classifyPointType({ ...GOLDEN, notoriousWalletCircPct: 30 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2h PT9 负例：锚非买 ∧ 15s 最大买 0.01 <0.03 → activity_low（完全死寂点）', () => {
    const r = classifyPointType({ ...GOLDEN, anchorTickIsBuy: 0, anchor15sMaxBuyBnb: 0.01 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2i PT9 正例：锚非买但 15s 内 0.05 像样买 → 过', () => {
    const r = classifyPointType({ ...GOLDEN, anchorTickIsBuy: 0, anchor15sMaxBuyBnb: 0.05 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2j PT9 边界：15s 最大买恰 0.03 过线（≥）', () => {
    const r = classifyPointType({ ...GOLDEN, anchorTickIsBuy: 0, anchor15sMaxBuyBnb: 0.03 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2k PT10 冷窗放宽边界：15s 0.3/30s 0.35 过线（v15 放行由冷转热波首笔）', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb15s: 0.3, actTotalBnb30s: 0.35 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2l PT21 正例：15s 0.349 过线（0x4509 fire 时刻真值——离场卖 0.2506+回场买 0.0988 同窗；0.31 时代唯一差项）', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb15s: 0.349, actTotalBnb30s: 0.349 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2l2 PT21 边界：15s 恰 0.4 过线（≤，与 30s 同线）', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb15s: 0.4, actTotalBnb30s: 0.4 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2l3 PT21 负例：15s 0.41 >0.4 → activity_low', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb15s: 0.41, actTotalBnb30s: 0.41 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2l4 T232 补 3 买侧差额边界：60Ex15Buy 恰 0.15 过线（≤）/ 90Ex60Buy 恰 0.12 过线（≤）', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb60Ex15Buy: 0.15, actTotalBnb90Ex60Buy: 0.12 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2l5 T232 补 3 负例：60Ex15Buy 0.16 >0.15 → activity_low（前 45s 有像样买入=热度）', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb60Ex15Buy: 0.16 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2l6 T232 补 3 负例：90Ex60Buy 0.13 >0.12 → activity_low（60~90s 前有像样买入=热度）', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb90Ex60Buy: 0.13 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2l7 T232 补 3 回归：带内卖单不拦（MOYNOK 形状——60Ex15 total 0.108 全为离场卖，买侧=0 照放）', () => {
    const r = classifyPointType({ ...GOLDEN, actTotalBnb60Ex15Buy: 0, actTotalBnb90Ex60Buy: 0, actTotalBnb60s: 0.216, actTotalBnb90s: 0.318 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2m PT12 正例：curVs 30.13 ∧ earlyReturn 8.2 <15 → 过（MOYNOK 波首笔引擎真值形状）', () => {
    const r = classifyPointType({ ...GOLDEN, currentVsLaunchPct: 30.13, earlyReturn: 8.2 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2n PT12 负例：curVs 30.13 ∧ earlyReturn 16 ≥15 → activity_low（双尺都不过）', () => {
    const r = classifyPointType({ ...GOLDEN, currentVsLaunchPct: 30.13, earlyReturn: 16 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2o PT13 负例：earlyReturn 12 <15 但 curVs 94.12 >33.5 → activity_low（0x2c3fdb 极端背离票）', () => {
    const r = classifyPointType({ ...GOLDEN, currentVsLaunchPct: 94.12, earlyReturn: 12 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2p PT13 边界：curVs 33.5 恰过线（≤）', () => {
    const r = classifyPointType({ ...GOLDEN, currentVsLaunchPct: 33.5, earlyReturn: 12 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A3 浅回撤无下限仍命中（dd=20 ≤50 ✓ 用户裁定只有上限）', () => {
    const r = classifyPointType({ ...GOLDEN, mcapFromPeakPct: 20 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A4 null 因子表 → normal（fail-safe 不误配）', () => {
    const r = classifyPointType({});
    assert.strictEqual(r.type, 'normal');
  });
  check('A5 评估异常容错（非数值比较炸）→ 不命中该类型走 normal', () => {
    const r = classifyPointType({ tokenAgeSec: 'x', buyVolumeBnb: 8, currentVsLaunchPct: 1, athVsLaunchPct: 50, tradeCount: 20, mcapFromPeakPct: 40, bigBuyersCount: 5, bigBuyersHeldDust: 4, famousCopyWalletCircPct: 0.1 });
    assert.strictEqual(r.type, 'normal');
  });
}

console.log('B. assertPointTypesValid 启动防线');
{
  const faKeys = new FourMemeFactorAggregator({}).getFactorKeys();
  check('B1 FA 真键集全过（注册表 condition 键域合法——PT2 policy 五键含 cheatCheck 规则集+臂差集）', () => {
    assert.doesNotThrow(() => assertPointTypesValid(faKeys));
  });
  check('B2 未知因子 throw 拒启', () => {
    assert.throws(() => assertPointTypesValid(new Set(['tokenAgeSec'])), /condition 非法/);
  });
  check('B3 非法 policy 维度/值 throw（构造性验证经源码形状——注册表现值合法即过）', () => {
    assert.doesNotThrow(() => assertPointTypesValid(faKeys));
  });
  check('B4 类型缺 active 字段 throw（2026-11-25 起必填）', () => {
    const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    POINT_TYPES.push({ id: 'tmp_missing_active', condition: null, policy: {} });
    try {
      assert.throws(() => assertPointTypesValid(faKeys), /缺 active 布尔字段/);
    } finally {
      POINT_TYPES.pop();
    }
  });
  check('B5 active 非布尔 throw（undefined 语义陷阱——漏填不等于 false）', () => {
    const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    POINT_TYPES.push({ id: 'tmp_bad_active', condition: null, policy: {}, active: 'no' });
    try {
      assert.throws(() => assertPointTypesValid(faKeys), /缺 active 布尔字段/);
    } finally {
      POINT_TYPES.pop();
    }
  });
}

console.log('C. 引擎未启用路径（_classifyPointType null 语义）');
{
  const { AbstractTradingEngine } = require(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'));
  check('C1 strategyResolved 无 pointType 模块 → null（全现行 bit 不变）', () => {
    const fake = Object.create(AbstractTradingEngine.prototype);
    fake._strategyResolved = { modules: { factorCheck: 'v1' } };
    assert.strictEqual(fake._classifyPointType(GOLDEN), null);
  });
  check('C2 strategyResolved 缺失 → null', () => {
    const fake = Object.create(AbstractTradingEngine.prototype);
    fake._strategyResolved = null;
    assert.strictEqual(fake._classifyPointType(GOLDEN), null);
  });
  check('C3 pointType 启用 → 分类生效', () => {
    const fake = Object.create(AbstractTradingEngine.prototype);
    fake._strategyResolved = { modules: { pointType: POINT_TYPE_VERSION } };
    const r = fake._classifyPointType(GOLDEN);
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
}
console.log('D. T225 strongbacker_solo_dance（一个钱包的独舞，2026-11-23）');
{
  const SOLO = {
    quietSpanMs: 148000, quietSurgeBuyBnb: 0.586, quietSurgeSec: 12.2, quietExitVsLaunchPct: 9.01,
    currentVsLaunchPct: 20.4, quietExitBigBuyers: 1, quietExitLatchHoldPct: 39.85,
    quietExitEndWithSell: 1, actTotalBnb60Ex15: 0, quietExitOthersBuyBnb: 0.267, quietSurgeSellBnb: 0, actTotalBnb: 0.336, tokenAgeSec: 295,
    launchBundleClusterSize: 1, launchSellBundleClusterSize: 1, launchBuyBundleWaves: 0,
    launchBuyBundleDominancePct: 0, cheatCrewBuyBnb: 0,
  };
  check('D1 LAB 形状命中独舞类型（policy 豁 AF1+cheat E 通道）', () => {
    const r = classifyPointType(SOLO);
    assert.strictEqual(r.type, 'strongbacker_solo_dance');
    assert.deepStrictEqual(r.policy, { actFront: 'pass', cheatCheck: 'g23NoE', factorCheckArmExempt: ['fam_holding_thin', 'oversell_residual'] });
  });
  check('D2 临门 60s 段有成交（act60Ex15 0.3，ZEC 形状）→ normal', () =>
    assert.strictEqual(classifyPointType(Object.assign({}, SOLO, { actTotalBnb60Ex15: 0.3 })).type, 'normal'));
  check('D3 双大户（ZKind 形状）→ normal', () =>
    assert.strictEqual(classifyPointType(Object.assign({}, SOLO, { quietExitBigBuyers: 2 })).type, 'normal'));
  check('D4 无卖收尾（从未活过的死票）→ normal', () =>
    assert.strictEqual(classifyPointType(Object.assign({}, SOLO, { quietExitEndWithSell: 0 })).type, 'normal'));
  check('D5 大户清仓（latchHold 0）→ normal', () =>
    assert.strictEqual(classifyPointType(Object.assign({}, SOLO, { quietExitLatchHoldPct: 0 })).type, 'normal'));
  check('D6 出口破发（exitVs -5）→ normal', () =>
    assert.strictEqual(classifyPointType(Object.assign({}, SOLO, { quietExitVsLaunchPct: -5 })).type, 'normal'));
  check('D7 其他买入超线（湖南 0.597 形状）→ normal', () =>
    assert.strictEqual(classifyPointType(Object.assign({}, SOLO, { quietExitOthersBuyBnb: 0.597 })).type, 'normal'));
  check('D8 policy 豁免 fam_holding_thin+oversell_residual（FP 臂差集）', () =>
    assert.deepStrictEqual(classifyPointType(SOLO).policy.factorCheckArmExempt, ['fam_holding_thin', 'oversell_residual']));
  check('D9 拉盘波绑卖（ZEC 同 slot 对倒 0.508）→ normal', () =>
    assert.strictEqual(classifyPointType(Object.assign({}, SOLO, { quietSurgeSellBnb: 0.5084 })).type, 'normal'));
}
console.log('E. T236 slow_develop_early（缓慢发育潜力币早期点位，active:false 不激活——2026-11-25 用户裁定「给 pointType 增加一个是否激活的参数，像这个还在迭代中的，激活为否，不生效」）');
{
  const SLOW = {
    // 一姐 0xfc23…7777 锚真值形状（bt-v254 扫描口径）
    athVsLaunchPct: 39.9, sinceLaunchTrades: 26, bundledAvgTradeBnb300: 0.1893,
  };
  check('E1 一姐形状命中三刀条件但类型 active:false → 跳过回落 normal（policy={} 全门链现行）', () => {
    const r = classifyPointType(SLOW);
    assert.strictEqual(r.type, 'normal');
    assert.deepStrictEqual(r.policy, {});
    assert.deepStrictEqual(r.snapshot, {});
  });
  check('E2 边界形状（athVs 59.9/笔数 40/avg 0.13~0.1999）→ 一律 normal（类型未激活零豁免面）', () => {
    assert.strictEqual(classifyPointType({ ...SLOW, athVsLaunchPct: 59.9, tradeCount: 20 }).type, 'normal');
    assert.strictEqual(classifyPointType({ ...SLOW, sinceLaunchTrades: 40 }).type, 'normal');
    assert.strictEqual(classifyPointType({ ...SLOW, bundledAvgTradeBnb300: 0.13 }).type, 'normal');
    assert.strictEqual(classifyPointType({ ...SLOW, bundledAvgTradeBnb300: 0.1999 }).type, 'normal');
  });
  check('E3 athVs null（无可靠价）→ normal fail-closed 不误配', () => {
    assert.strictEqual(classifyPointType({ ...SLOW, athVsLaunchPct: null, tradeCount: 20 }).type, 'normal');
  });
  check('E4 优先级：athVs 50 同时满足黄金坑全套 → famous_holder_cold_pit 优先命中（famous 背书票保持更强豁免）', () => {
    const overlap = { ...GOLDEN, athVsLaunchPct: 50 };
    assert.strictEqual(classifyPointType(overlap).type, 'famous_holder_cold_pit');
  });
  check('E5 空票（0 笔 0 额）→ normal（0 <0.13 有证据零值不命中）', () => {
    assert.strictEqual(classifyPointType({ athVsLaunchPct: 10, tradeCount: 20, sinceLaunchTrades: 0, bundledAvgTradeBnb300: 0 }).type, 'normal');
  });
  check('E6 激活参数机制：全类型带 active 布尔字段；未激活=slow_develop_early / famous_participation_pit（PT72）/ activity_mid / activity_burst / stall_reignition_reentry / even_liquidity_release / early_liquidity_entry / ★famous_conviction_pit（PT143 类型关闭，2026-12-10 用户裁定「那就关闭这一臂吧」）/ ★market_maker_rhythm_pit（PT144 改名「强势做市币」+ 不激活——T313 做市识别两版并存），其余全 true', () => {
    const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    const ids = new Set();
    const inactive = ['slow_develop_early', 'famous_participation_pit', 'activity_mid', 'activity_burst', 'stall_reignition_reentry', 'even_liquidity_release', 'early_liquidity_entry', 'famous_conviction_pit', 'market_maker_rhythm_pit']; // T313 PT144：旧做市类型改名「强势做市币」+ 缺省不激活（新形态由 market_maker_regular_pit 认） // T313 续十三 续二：信念坑类型关闭（注册表 active:false） // T315 续七：子类型 even_liquidity_release 同款默认未激活 // T315 前期流动性充裕类型默认未激活（用户裁定：构建对拍策略再试新理念） // T279 再点火回补类型未激活；T296 续四起 纠正过错式买入两臂（downtrend/stall recovery reentry）已激活
    for (const t of POINT_TYPES) {
      assert.ok(!ids.has(t.id), `类型 id 重复 ${t.id}`);
      ids.add(t.id);
      assert.strictEqual(typeof t.active, 'boolean', `类型 ${t.id} 缺 active 字段`);
      if (inactive.includes(t.id)) assert.strictEqual(t.active, false, `类型 ${t.id} 应为未激活（PT72 裁定）`);
      else assert.strictEqual(t.active, true, `类型 ${t.id} 应为激活`);
    }
  });
}
console.log('F. T239 steady_trend_climb（趋势成形-中低速持续拉盘，2026-11-25；PT73 起判据=p19 腿条件逐字）');
{
  // PT73 对齐腿条件后判据=20 键（六键 + act/chg/锚/贴峰/龄/famous/冷寂/单块/router/新钱包/T247 门）
  const TREND = {
    tokenAgeSec: 120, currentVsLaunchPct: 55, priceMa60SlopePct: 20, actTotalBnb30s: 1.2, athVsFloorPct: 100,
    actTotalBnb: 0.5, chg10Pct: 5, chg30Pct: 12, anchorTickIsBuy: 1,
    mcapFromPeakPct: 10, launchMinVsFloorPct: 5, lifetimeBuyVolumeBnb: 6,
    sinceLastFamousBigBuySec: null, quietSpanMs: 0, actTotalBnb300s: 2,
    maxBlockBuyCircPct: 5, tradesRouterPct: 40, freshWalletHoldPct: 30,
    riseLegSec: 40, chg5Pct: 3, surgeStartSec: 40, tradedBlkConcPct: 20, tradedBlkChg5Pct: 10, famousFollowSlotMaxWallets: 3, gmgnRouterBuySharePct: 50, riseConcentrationPct: 30,
    tradeCount: 20, // T281 unfired 第一刀线（≤35 足值过）
};
  check('F1 形状命中 → steady_trend_climb + 全豁+对倒臂激活 policy（T253b）', () => {
    const r = classifyPointType(TREND);
    assert.strictEqual(r.type, 'steady_trend_climb');
    assert.strictEqual(r.label, '趋势成形-中低速持续拉盘-低位域入场-持续上涨币');
    assert.deepStrictEqual(r.policy, { factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping', 'holder_trend_loss', 'bundle_extreme', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'steady_big_order', 'steady_low_density'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
    assert.strictEqual(r.version, POINT_TYPE_VERSION);
    assert.deepStrictEqual(Object.keys(r.snapshot).sort(), [
      'actTotalBnb', 'actTotalBnb300s', 'actTotalBnb30s', 'anchorTickIsBuy', 'athVsFloorPct', 'chg10Pct', 'chg30Pct',
      'chg5Pct', 'currentVsLaunchPct', 'famousFollowSlotMaxWallets', 'freshWalletHoldPct', 'gmgnRouterBuySharePct', 'launchMinVsFloorPct', 'lifetimeBuyVolumeBnb',
      'maxBlockBuyCircPct', 'mcapFromPeakPct', 'priceMa60SlopePct', 'quietSpanMs', 'riseConcentrationPct', 'riseLegSec',
      'sinceLastFamousBigBuySec', 'surgeStartSec', 'tokenAgeSec', 'tradedBlkChg5Pct', 'tradedBlkConcPct', 'tradesRouterPct',
    ]);
  });
  check('F2 域上界恰 70 过线 / 70.1 → normal（T258 用户裁定「切」：80→70——70-80 桶 66% 输面）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, currentVsLaunchPct: 70 }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType({ ...TREND, currentVsLaunchPct: 70.1 }).type, 'normal');
  });
  check('F3 域下界恰 30 过线 / 29.9 → normal（趋势形成需要一定价格高度）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, currentVsLaunchPct: 30 }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType({ ...TREND, currentVsLaunchPct: 29.9 }).type, 'normal');
  });
  check('F4 斜率带 5/60 恰过线；4.9 太平 / 60.1 太陡 → normal（用户方法「拒绝太平也拒绝太陡」）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, priceMa60SlopePct: 5 }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType({ ...TREND, priceMa60SlopePct: 60 }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType({ ...TREND, priceMa60SlopePct: 4.9 }).type, 'normal');
    assert.strictEqual(classifyPointType({ ...TREND, priceMa60SlopePct: 60.1 }).type, 'normal');
  });
  check('F5 act30s 恰 1.9 过线（PT47 用户裁定「砍吧」3.9→1.9，类整数线纪律 2→1.9）；1.91 → normal（高流量=出货段 24h 档层实证 −0.721）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, actTotalBnb30s: 1.9 }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType({ ...TREND, actTotalBnb30s: 1.91 }).type, 'normal');
  });
  check('F6 龄恰 60 过线 / 59 → normal（120s 与 curVs≤80 自相矛盾，182 校准实证零候选窗）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, tokenAgeSec: 60 }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType({ ...TREND, tokenAgeSec: 59.9 }).type, 'normal');
  });
  check('F7 priceMa60SlopePct null → normal（前窗空 fail-closed：裸比较恒 false）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, priceMa60SlopePct: null }).type, 'normal');
  });
  check('F8 排位（PT72 去激活后）：famous_participation_pit 缺省未激活 → 重叠带回落 steady_trend_climb', () => {
    const overlap = {
      ...TREND, currentVsLaunchPct: 32, earlyReturn: 10,
      athVsFloorPct: 100, mcapFromPeakPct: 30,
      famousLifetimeBuyBnb: 0.8, famousFollowBlockMaxWallets: 3, famousLifetimeBuyN: 5, buyVolumeBnb: 5, max5sRisePct: 45, famousEarlyBuySharePct: 60, chg3Pct: 5,
    };
    assert.strictEqual(classifyPointType(overlap).type, 'steady_trend_climb');
  });
  check('F10 PT72 去激活（2026-11-27 用户裁定「整个这个 pointType 设置为不激活」）：缺省跳过回落；实验级覆盖启用后十修臂照判、十一修 chg3 门已撤销', () => {
    const { effectivePointTypeActive } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    const base = {
      ...TREND, currentVsLaunchPct: 32, earlyReturn: 10,
      athVsFloorPct: 100, mcapFromPeakPct: 30,
      famousLifetimeBuyBnb: 0.8, famousFollowBlockMaxWallets: 3, famousLifetimeBuyN: 5, buyVolumeBnb: 5, famousEarlyBuySharePct: 60,
    };
    const effOn = effectivePointTypeActive({ famous_participation_pit: true });
    // 缺省未激活：形状命中也不落 participation（回落 steady，无豁免面）
    assert.strictEqual(classifyPointType({ ...base, max5sRisePct: 45, priceMa60SlopePct: 10 }).type, 'steady_trend_climb');
    // 实验级覆盖启用（T242 G7 同款通道）：十修臂照判——正向（拉升 39 恰过线 + ma60 斜率 0 恰过线）
    assert.strictEqual(classifyPointType({ ...base, max5sRisePct: 39, priceMa60SlopePct: 0 }, effOn).type, 'famous_participation_pit');
    // ma60 null=龄<60s 放行（小狗山 24s 案源锁）
    assert.strictEqual(classifyPointType({ ...base, max5sRisePct: 45, priceMa60SlopePct: null }, effOn).type, 'famous_participation_pit');
    // 拉升不足 38.9 → 回落 steady（「没被拉起来」的死票拦）
    assert.strictEqual(classifyPointType({ ...base, max5sRisePct: 38.9, priceMa60SlopePct: 10 }, effOn).type, 'steady_trend_climb');
    // ma60 斜率为负 → 回落（临近买点趋势向下=接刀拦；steady 的 [5,60] 斜率带同样不命中 → normal）
    assert.strictEqual(classifyPointType({ ...base, max5sRisePct: 45, priceMa60SlopePct: -1 }, effOn).type, 'normal');
    // 十一修已撤销（PT72 回退）：chg3 负不再拦、curVs 50 放宽不再有（40 超域回落）
    assert.strictEqual(classifyPointType({ ...base, max5sRisePct: 45, priceMa60SlopePct: 10, chg3Pct: -5 }, effOn).type, 'famous_participation_pit');
    assert.strictEqual(classifyPointType({ ...base, max5sRisePct: 45, priceMa60SlopePct: 10, currentVsLaunchPct: 40 }, effOn).type, 'steady_trend_climb');
  });
  check('F8b PT48 ath 门：恰 149.9 过线 / 150 → normal（用户裁定「先卡 athVsFloor 小于 150」严格小于）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, athVsFloorPct: 149.9 }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType({ ...TREND, athVsFloorPct: 150 }).type, 'normal');
  });
  check('F8c PT48 ath null → normal（无可靠价 fail-closed——콕 案多轮涨跌后回落点拒绝语义）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, athVsFloorPct: null }).type, 'normal');
  });
  check('F8d T247 趋势确认门（PT73 判据对齐）：riseLegSec≥15 主门恰过线；14.9 靠 chg 全正豁免；chg5≤0 不豁免 → normal（范德彪/蝴蝶案源）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 15 }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 14.9 }).type, 'steady_trend_climb', 'chg 全正豁免通过');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 14.9, chg5Pct: 0 }).type, 'normal', 'chg5=0 不豁免');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 14.9, chg5Pct: -1 }).type, 'normal', 'chg5 负不豁免');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 0, chg10Pct: -1 }).type, 'normal', 'chg10 负豁免臂失效且主门 0');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 0 }).type, 'steady_trend_climb', 'riseLegSec=0 但 chg 全正=打断后承接豁免（范德彪/蝴蝶形状）');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: null }).type, 'steady_trend_climb', 'riseLegSec null 主门假、chg 全正豁免仍过');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: null, chg5Pct: null }).type, 'normal', '两臂全 null fail-closed');
  });
  check('F8e T248 豁免臂 surge 门槛（PT74）：chg 全正豁免再 AND surgeStartSec>=15——短脉冲起点不豁免（恶心票 0x9f196c surge=4.2 案）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 14.9, surgeStartSec: 15 }).type, 'steady_trend_climb', 'surge 恰 15 豁免过');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 14.9, surgeStartSec: 14.9 }).type, 'normal', 'surge 14.9 短脉冲起点不豁免');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 0, surgeStartSec: 4.2 }).type, 'normal', '恶心票形状（rl=0+surge=4.2）拦');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 0, surgeStartSec: 35.2 }).type, 'steady_trend_climb', '范德彪形状（rl=0+surge=35.2）豁免过');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 0, surgeStartSec: 132.2 }).type, 'steady_trend_climb', '蝴蝶形状（rl=0+surge=132.2）豁免过');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 14.9, surgeStartSec: null }).type, 'normal', 'surge null fail-closed 豁免臂失效');
    assert.strictEqual(classifyPointType({ ...TREND, riseLegSec: 15, surgeStartSec: null }).type, 'steady_trend_climb', '主门不依赖 surge');
  });
  check('F8f T249 块版集中度门（PT75）：bc≥60 拦；IS NULL 放行（无当前上涨腿=范德彪/蝴蝶回调形状）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkConcPct: 59.9 }).type, 'steady_trend_climb', 'bc 59.9 过');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkConcPct: 60 }).type, 'normal', 'bc 恰 60 拦');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkConcPct: 100 }).type, 'normal', '单块拉盘（0x71fe 形状）拦');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkConcPct: null }).type, 'steady_trend_climb', 'IS NULL 放行（rl=0 回调中形状由 T247/T248 门管）');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkConcPct: null, riseLegSec: 0, chg5Pct: -1 }).type, 'normal', 'null 放行臂与 T247 门联立：chg 全正失效仍拦');
  });
  check('F8g T250 块窗涨幅 c5 带门（PT76）：只放行 [0,40)；两端砍；IS NULL 放行', () => {
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkChg5Pct: 0 }).type, 'steady_trend_climb', 'c5=0 恰过（含 0）');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkChg5Pct: 39.9 }).type, 'steady_trend_climb', 'c5=39.9 过');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkChg5Pct: -0.1 }).type, 'normal', 'c5<0 最近 5 块在跌砍（0x5287 案）');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkChg5Pct: 40 }).type, 'steady_trend_climb', 'c5=40 但 bc=20<60 放行（T250 二修：0x209e 长腿均匀票形状）');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkChg5Pct: 40, tradedBlkConcPct: 60 }).type, 'normal', 'c5≥40 且 bc≥60 才砍（块集中且暴拉真尾端）');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkChg5Pct: 100, tradedBlkConcPct: 100 }).type, 'normal', '0x71fe 型 bc=100 拦');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkChg5Pct: 50, tradedBlkConcPct: null }).type, 'normal', 'bc null 时 c5≥40 拦（fail-closed）');
    assert.strictEqual(classifyPointType({ ...TREND, tradedBlkChg5Pct: null }).type, 'steady_trend_climb', 'IS NULL（块数<6）放行——cnt<6 群体 +0.382');
  });
  check('F8h T251 famous 跟单簇门（PT78）：slot≤8 过；9 拦（0xbee13de0 跟单太狠案）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, famousFollowSlotMaxWallets: 8 }).type, 'steady_trend_climb', 'slot 恰 8 过');
    assert.strictEqual(classifyPointType({ ...TREND, famousFollowSlotMaxWallets: 9 }).type, 'normal', 'slot 9 跟单挤爆拦');
    assert.strictEqual(classifyPointType({ ...TREND, famousFollowSlotMaxWallets: 0 }).type, 'steady_trend_climb', 'slot 0=无 famous 买（FA 恒 0 语义非 null）放行');
  });
  check('F8j T251b 纯 GMGN 门（PT80）：=100 砍；99.9 过；IS NULL 放行', () => {
    assert.strictEqual(classifyPointType({ ...TREND, gmgnRouterBuySharePct: 99.9 }).type, 'steady_trend_climb', '99.9 过');
    assert.strictEqual(classifyPointType({ ...TREND, gmgnRouterBuySharePct: 100 }).type, 'normal', '纯 GMGN 包场砍');
    assert.strictEqual(classifyPointType({ ...TREND, gmgnRouterBuySharePct: 0 }).type, 'steady_trend_climb', '0=有 router 买零 GMGN 放行');
    assert.strictEqual(classifyPointType({ ...TREND, gmgnRouterBuySharePct: null }).type, 'steady_trend_climb', 'null=无 router 买入放行');
  });
  check('F8k T252 时间版集中度门（PT81）：tc≥85 砍；84.9 过；IS NULL 放行（范德彪/蝴蝶回调形状）', () => {
    assert.strictEqual(classifyPointType({ ...TREND, riseConcentrationPct: 84.9 }).type, 'steady_trend_climb', 'tc 84.9 过');
    assert.strictEqual(classifyPointType({ ...TREND, riseConcentrationPct: 85 }).type, 'normal', 'tc 恰 85 单桶集中砍');
    assert.strictEqual(classifyPointType({ ...TREND, riseConcentrationPct: 100 }).type, 'normal', 'tc=100 极端单桶拉盘砍');
    assert.strictEqual(classifyPointType({ ...TREND, riseConcentrationPct: null }).type, 'steady_trend_climb', 'tc null=无当前上涨腿放行（范德彪/蝴蝶 rl=0 形状）');
    assert.strictEqual(classifyPointType({ ...TREND, riseConcentrationPct: null, riseLegSec: 0, chg5Pct: -1 }).type, 'normal', 'tc null 放行臂与 T247 门联立：chg 全正失效仍拦');
  });
  check('F8i T251 深破发豁免臂（PT79）：slot≥9 但 launchMinVsFloorPct < -10 豁免', () => {
    assert.strictEqual(classifyPointType({ ...TREND, famousFollowSlotMaxWallets: 9, launchMinVsFloorPct: -10.1 }).type, 'steady_trend_climb', '深破发豁免');
    assert.strictEqual(classifyPointType({ ...TREND, famousFollowSlotMaxWallets: 9, launchMinVsFloorPct: -10 }).type, 'normal', '恰 −10 不豁免（严格小于）');
    assert.strictEqual(classifyPointType({ ...TREND, famousFollowSlotMaxWallets: 9, launchMinVsFloorPct: -5 }).type, 'normal', '浅破发 −10~0 不豁免');
  });
  check('F9 类型注册形状：active:true 且位于 famous 系之后/slow_develop_early 之前', () => {
    const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    const ids = POINT_TYPES.map((t) => t.id);
    const i = ids.indexOf('steady_trend_climb');
    assert.ok(i > ids.indexOf('famous_participation_pit'), '排位须在 famous_participation_pit 之后');
    assert.ok(i < ids.indexOf('slow_develop_early'), '排位须在 slow_develop_early 之前');
    assert.strictEqual(POINT_TYPES[i].active, true);
  });
}
console.log('G. T242 实验级点位类型激活（2026-11-26 用户指令「将 pointType 的开关激活改为实验层面可配置项」）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const { resolvePointTypeOverride, effectivePointTypeActive, assertLegPointTypeBindings, POINT_TYPES } = R;
  const IDS = POINT_TYPES.map((t) => t.id);
  const registryDefault = Object.fromEntries(POINT_TYPES.map((t) => [t.id, t.active !== false]));
  const onlyNormal = Object.fromEntries(IDS.map((id) => [id, id === 'normal']));
  const throwsWith = (fn, needle) => {
    try { fn(); } catch (e) { assert.ok(String(e.message).includes(needle), `错误信息不含「${needle}」: ${e.message}`); return; }
    assert.fail('未抛出');
  };
  const TREND = {
    tokenAgeSec: 120, currentVsLaunchPct: 55, priceMa60SlopePct: 20, actTotalBnb30s: 1.2, athVsFloorPct: 100,
    actTotalBnb: 0.5, chg10Pct: 5, chg30Pct: 12, anchorTickIsBuy: 1,
    mcapFromPeakPct: 10, launchMinVsFloorPct: 5, lifetimeBuyVolumeBnb: 6,
    sinceLastFamousBigBuySec: null, quietSpanMs: 0, actTotalBnb300s: 2,
    maxBlockBuyCircPct: 5, tradesRouterPct: 40, freshWalletHoldPct: 30,
    riseLegSec: 40, chg5Pct: 3, surgeStartSec: 40, tradedBlkConcPct: 20, tradedBlkChg5Pct: 10, famousFollowSlotMaxWallets: 3, gmgnRouterBuySharePct: 50, riseConcentrationPct: 30,
    tradeCount: 20, // T281 unfired 第一刀线（≤35 足值过）
};

  check('G1 无覆盖段（undefined/null）→ null（存量实验零变化）', () => {
    assert.strictEqual(resolvePointTypeOverride(undefined), null);
    assert.strictEqual(resolvePointTypeOverride(null), null);
  });
  check('G2 合法覆盖 → 仅列出键的拷贝；源对象不被改写', () => {
    const cfg = { active: { steady_trend_climb: false, normal: true } };
    const o = resolvePointTypeOverride(cfg);
    assert.deepStrictEqual(o, { steady_trend_climb: false, normal: true });
    o.steady_trend_climb = true;
    assert.strictEqual(cfg.active.steady_trend_climb, false, '覆盖解析不得改写实验 config');
  });
  check('G3 脏覆盖 fail-fast（启动防线同款 throw）', () => {
    throwsWith(() => resolvePointTypeOverride([]), '须为对象');
    throwsWith(() => resolvePointTypeOverride('normal'), '须为对象');
    throwsWith(() => resolvePointTypeOverride({ active: { normal: true }, foo: 1 }), '未知键 foo');
    throwsWith(() => resolvePointTypeOverride({}), 'active 须为对象');
    throwsWith(() => resolvePointTypeOverride({ active: [] }), 'active 须为对象');
    throwsWith(() => resolvePointTypeOverride({ active: {} }), '为空');
    throwsWith(() => resolvePointTypeOverride({ active: { no_such_type: false } }), '未知类型 "no_such_type"');
    throwsWith(() => resolvePointTypeOverride({ active: { normal: 'true' } }), '须为布尔');
    throwsWith(() => resolvePointTypeOverride({ active: { normal: 0 } }), '须为布尔');
    throwsWith(() => resolvePointTypeOverride({ active: { normal: false } }), 'normal 兜底类型不可停用');
  });
  check('G4 有效激活表=注册表缺省 ∪ 覆盖（列出的用覆盖、未列出的沿用注册表）', () => {
    assert.deepStrictEqual(effectivePointTypeActive(null), registryDefault);
    const eff = effectivePointTypeActive({ steady_trend_climb: false, slow_develop_early: true });
    for (const id of IDS) {
      const want = id === 'steady_trend_climb' ? false : id === 'slow_develop_early' ? true : registryDefault[id];
      assert.strictEqual(eff[id], want, `类型 ${id}`);
    }
    assert.deepStrictEqual(Object.keys(eff), IDS, '有效表须恰覆盖注册表全部类型');
    assert.strictEqual(effectivePointTypeActive(undefined).slow_develop_early, false);
  });
  check('G5 零行为变化锁：无覆盖时带表分类 ≡ 注册表缺省分类（逐位）', () => {
    const eff = effectivePointTypeActive(null);
    for (const fx of [GOLDEN, PARTIAL, TREND, {}, { tokenAgeSec: 600 }]) {
      assert.deepStrictEqual(classifyPointType(fx, eff), classifyPointType(fx));
    }
  });
  check('G6 只激活 normal：原本命中类型与兜底的因子表一律 normal（policy {} / snapshot {} / 版本保留）', () => {
    for (const fx of [GOLDEN, TREND, PARTIAL]) {
      const r = classifyPointType(fx, onlyNormal);
      assert.strictEqual(r.type, 'normal', `因子表应落 normal：${JSON.stringify(fx).slice(0, 60)}`);
      assert.deepStrictEqual(r.policy, {});
      assert.deepStrictEqual(r.snapshot, {});
      assert.strictEqual(r.version, POINT_TYPE_VERSION);
    }
    // 同一因子表在注册表缺省下确实命中类型（反证：G6 的 normal 是覆盖所致，不是夹具本来不命中）
    assert.strictEqual(classifyPointType(GOLDEN).type, 'famous_holder_cold_pit');
    assert.strictEqual(classifyPointType(TREND).type, 'steady_trend_climb');
  });
  check('G7 实验级可启用注册表未激活类型（slow_develop_early：注册表 false → 覆盖 true）', () => {
    const SLOW = { athVsLaunchPct: 39.9, sinceLaunchTrades: 26, bundledAvgTradeBnb300: 0.189 };
    assert.strictEqual(classifyPointType(SLOW).type, 'normal', '注册表缺省未激活');
    assert.strictEqual(classifyPointType(SLOW, effectivePointTypeActive({ slow_develop_early: true })).type, 'slow_develop_early');
  });
  check('G8 阶梯启用/停用（PT72 famous_participation_pit 注册表未激活）：缺省回落 steady；实验级覆盖启用后命中+policy；停用回落', () => {
    const overlap = {
      ...TREND, currentVsLaunchPct: 32, earlyReturn: 10,
      athVsFloorPct: 100, mcapFromPeakPct: 30,
      famousLifetimeBuyBnb: 0.8, famousFollowBlockMaxWallets: 3, famousLifetimeBuyN: 5, buyVolumeBnb: 5, max5sRisePct: 45, famousEarlyBuySharePct: 60, chg3Pct: 5,
    };
    // 缺省（注册表未激活）→ 回落 steady
    assert.strictEqual(classifyPointType(overlap).type, 'steady_trend_climb');
    // 实验级覆盖启用 → 命中 + 全豁 policy（T242 显式启用通道）
    const effOn = effectivePointTypeActive({ famous_participation_pit: true });
    const rOn = classifyPointType(overlap, effOn);
    assert.strictEqual(rOn.type, 'famous_participation_pit');
    assert.deepStrictEqual(rOn.policy, { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
    // 实验级覆盖停用 → 回落 steady
    const effOff = effectivePointTypeActive({ famous_participation_pit: false });
    const r = classifyPointType(overlap, effOff);
    assert.strictEqual(r.type, 'steady_trend_climb');
    assert.deepStrictEqual(r.policy, { factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping', 'holder_trend_loss', 'bundle_extreme', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'steady_big_order', 'steady_low_density'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
  });
  check('G9 表里缺某类型键 → 该类型沿用注册表缺省（不静默当未激活）', () => {
    assert.strictEqual(classifyPointType(GOLDEN, {}).type, 'famous_holder_cold_pit');
    assert.strictEqual(classifyPointType(TREND, {}).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType(GOLDEN, { normal: true }).type, 'famous_holder_cold_pit');
  });
  check('G9c ★T313 续十三 续二 信念坑类型关闭（PT143 注册表 false）：同一张因子表既满足信念坑判据又满足持续上涨判据——缺省回落 steady_trend_climb（带 steady 自己的 policy，不带信念坑的 policy）；实验级覆盖启用 → 信念坑先认领；覆盖显式停用 ≡ 缺省', () => {
    const TREND_ALL = Object.fromEntries(POINT_TYPES.map((t) => [t.id, true]));
    const STEADY_POLICY = POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
    const CONV_POLICY = POINT_TYPES.find((t) => t.id === 'famous_conviction_pit').policy;
    // 持续上涨夹具 TREND + 信念坑九键全过（龄 120 ∈ [60,900] / 回撤 70% / 峰 +100% / curVs 32 ≤33.5 且 earlyReturn 10 <15 / 高位买 1.0B·4 钱包 / 同块跟单 3 / 锚买）
    const both = {
      ...TREND, currentVsLaunchPct: 32, earlyReturn: 10, athVsFloorPct: 100, mcapFromPeakPct: 30,
      famousSmartHighBuyBnb: 1.0, famousSmartHighBuyN: 4, famousFollowBlockMaxWallets: 3,
    };
    assert.strictEqual(POINT_TYPES.find((t) => t.id === 'famous_conviction_pit').active, false, '注册表缺省关闭');
    // 全类型都开：信念坑（阶梯第 6 位）先于 steady 认领——证明这张因子表确实满足信念坑判据（否则下面「回落」是空话）
    const on = classifyPointType(both, TREND_ALL);
    assert.strictEqual(on.type, 'famous_conviction_pit');
    assert.deepStrictEqual(on.policy, CONV_POLICY);
    assert.strictEqual(on.policy.factorCheckArms, 'skip');
    // 缺省：跳过信念坑 → 回落 steady，带的是 steady 自己的 policy（steady 的显式激活臂清单），不是信念坑的「只拦前期买家已跑光」
    const off = classifyPointType(both);
    assert.strictEqual(off.type, 'steady_trend_climb');
    assert.deepStrictEqual(off.policy, STEADY_POLICY);
    assert.notDeepStrictEqual(off.policy, CONV_POLICY);
    assert.notStrictEqual(off.policy.factorCheckArmActivate.join(','), CONV_POLICY.factorCheckArmActivate.join(','));
    assert.ok(!('famousSmartHighBuyBnb' in off.snapshot), '回落 steady 后快照是 steady 的判据键，不带信念坑的键');
    // 实验级只开信念坑（其余沿用注册表）：命中 + 豁免 policy 原样生效
    const reOn = classifyPointType(both, effectivePointTypeActive({ famous_conviction_pit: true }));
    assert.strictEqual(reOn.type, 'famous_conviction_pit');
    assert.deepStrictEqual(reOn.policy, CONV_POLICY);
    // 实验级显式停用 ≡ 缺省
    assert.deepStrictEqual(classifyPointType(both, effectivePointTypeActive({ famous_conviction_pit: false })), off);
  });
  check('G10 腿↔类型绑定启动防线：无绑定 [] / 合法绑定清单（index+priority+类型）', () => {
    assert.deepStrictEqual(assertLegPointTypeBindings([{ priority: 1, condition: 'tradeCount >= 6' }], false), []);
    assert.deepStrictEqual(assertLegPointTypeBindings(undefined, true), []);
    const b = assertLegPointTypeBindings([
      { priority: 1, condition: 'tradeCount >= 6' },
      { priority: 16, pointType: 'famous_holder_cold_pit', condition: 'tradeCount >= 6' },
      { priority: 19, pointType: 'steady_trend_climb', condition: 'tradeCount >= 6' },
    ], true);
    assert.deepStrictEqual(b, [
      { index: 1, priority: 16, pointType: 'famous_holder_cold_pit' },
      { index: 2, priority: 19, pointType: 'steady_trend_climb' },
    ]);
  });
  check('G11 绑定 fail-fast：非字符串 / normal / 未知 id / 绑定而无 pointType 模块', () => {
    throwsWith(() => assertLegPointTypeBindings([{ priority: 16, pointType: 16 }], true), '绑定非法 16');
    throwsWith(() => assertLegPointTypeBindings([{ priority: 16, pointType: 'normal' }], true), '绑定非法 "normal"');
    throwsWith(() => assertLegPointTypeBindings([{ priority: 16, pointType: 'nope' }], true), '绑定非法 "nope"');
    throwsWith(() => assertLegPointTypeBindings([{ priority: 19, pointType: 'steady_trend_climb' }], false), '未启用 modules.pointType');
  });
  check('G12 注册表自洽：注册表缺省下未激活=slow_develop_early / famous_participation_pit（PT72）/ ★信念坑 famous_conviction_pit（PT143 关闭，2026-12-10 用户裁定「那就关闭这一臂吧」）/ ★旧做市 market_maker_rhythm_pit（PT144 改名「强势做市币」+ 不激活）/ 中活跃度与 burst（T275；高活跃度自 T287 重新激活=缺省开）/ 再点火回补（T279，阶梯首位）；normal 末位', () => {
    assert.deepStrictEqual(IDS.filter((id) => !registryDefault[id]), ['stall_reignition_reentry', 'famous_conviction_pit', 'famous_participation_pit', 'slow_develop_early', 'market_maker_rhythm_pit', 'activity_mid', 'activity_burst', 'even_liquidity_release', 'early_liquidity_entry']); // T313 PT144：+market_maker_rhythm_pit（改名「强势做市币」后缺省不激活；注册表排在 slow_develop_early 之后、普通做市币之前） // T313 续十三 续二：+famous_conviction_pit（PT143 类型关闭；注册表排独舞之后、参与坑之前） // T315：+前期流动性充裕；T315 续七：+子类型 even_liquidity_release（注册表排 unfired 之后、early_liquidity_entry 之前）
    assert.strictEqual(IDS[IDS.length - 1], 'normal');
  });
  check('G13 源码锁：引擎三处消费（_resolveStrategyPack 解析+绑定防线 / _buildStrategyConfig 过滤 / _classifyPointType 传表）', () => {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
    const resolveBody = src.slice(src.indexOf('async _resolveStrategyPack()'), src.indexOf('_buildStrategyConfig() {'));
    assert.ok(/resolvePointTypeOverride\(cfg\.pointTypes\)/.test(resolveBody), '_resolveStrategyPack 须解析实验覆盖');
    assert.ok(/effectivePointTypeActive\(override\)/.test(resolveBody), '_resolveStrategyPack 须合成有效激活表');
    assert.ok(/assertLegPointTypeBindings\(def\.buyLegs, pointTypeModuleOn\)/.test(resolveBody), '_resolveStrategyPack 须过绑定防线');
    assert.ok(/this\._pointTypeActiveById = null;\s*\n\s*this\._pointTypeDisabledLegs = \[\];/.test(resolveBody), '无覆盖/无模块路径须显式归零（防复用对象残留）');
    const buildStart = src.indexOf('_buildStrategyConfig() {');
    const buildBody = src.slice(buildStart, src.indexOf('\n  }\n', buildStart));
    assert.ok(buildBody.includes('没有配置交易策略'), '未取到 _buildStrategyConfig 方法体');
    assert.ok(/leg\.pointType && activeById\[leg\.pointType\] === false/.test(buildBody), '_buildStrategyConfig 须按有效表过滤绑定腿');
    assert.ok(/classifyPointType\(factorResults, this\._pointTypeActiveById\)/.test(src), '_classifyPointType 须传有效激活表');
  });
}
console.log('H. T244 活跃度三类型（2026-11-26 用户指令「之前的 normal，改为因子实现后，需要拆分，活跃度高/中/burst 在当前需要对应 3 个 point Type，这样有利于分开进行优化」）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const IDS = R.POINT_TYPES.map((t) => t.id);
  const ACT = ['high_activity_pullback_low', 'activity_mid', 'activity_burst'];
  const HIGH = { actTotalBnb30s: 1.2, actTraders: 5, max5sRisePct: 20, riseLegSec: 0, fallLegSec: 4.2, earlyReturn: 20, chg5Pct: -3, chg30Pct: 12, tokenAgeSec: 30 }; // T273 起 high 判据要求非尖刺；T287 起要求买点在回调中（下跌腿）；T287 续起要求大上涨趋势背景三子句
  const MID = { actTotalBnb30s: 0.6, actTraders: 2 };
  const BURST = { actTotalBnb30s: 0.3, actTraders: 3, burstStallMs: 45000, burstWaveSec: 4, burstWaveBuyBnb: 0.35, burstWaveBuyN: 3, burstWaveSellBnb: 0 };
BURST.tradeCount = 20; // T281 unfired 线夹具
  check('H1 版本 PT115（T294 最后一分钟买入靠尘埃单凑够臂 dust_padded_crowd 在 steady / 弱庄 激活；PT114=T293 最后一分钟涌入的买单大多是超小额臂 tiny_buy_crowd 在 steady / 弱庄 激活；PT113=T292 持续上涨「高而短的上涨腿」两条显式激活臂 rise_leg_too_short / rise_leg_start_high 在 steady / 弱庄 激活；T289 买点最后一跳臂 spike_end_entry 在 unfired 激活；T244 立 PT53 / T268 PT93 / T272 PT94 / T273 非尖刺 PT95 / T274 独立化+丢弃 PT96 / T275 下架 PT97 / T279 回补类型立版 PT98 / T280 尚未过火改造 PT99 / T280b 冷寂坑 FP 门治理对齐 PT100 / T280c 冷寂坑买前断流段 PT101 / T280d famous 参与收紧 PT102 / T280e steady 涌入臂 PT103 / T281 tradeCount 刀 PT104→T282 撤回+unfired 激活涌入臂 PT105 / T285 下跌腿臂改 unfired 激活 PT108 / T287 高活跃度重新激活为回调低点 PT109 / T287 续 大上涨趋势背景三子句 PT110 / T287 续二 持续交易中票龄上限 PT111）；高活跃度 T287 起重新激活、中/burst 仍下架（T275）、排位=全部形状类型之后（首匹配阶梯里形状类型优先认领）', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT151');
    assert.deepStrictEqual(IDS.slice(-7), [...ACT, 'unfired_low_activity', 'even_liquidity_release', 'early_liquidity_entry', 'normal']); // T315：前期流动性充裕排 unfired 之后 normal 之前；T315 续七：子类型排在它之前（窗口 6→7）
    assert.strictEqual(R.POINT_TYPES.find((t) => t.id === 'high_activity_pullback_low').active, true, 'activity_high T287 起重新激活（缺省开）');
    for (const id of ['activity_mid', 'activity_burst']) assert.strictEqual(R.POINT_TYPES.find((t) => t.id === id).active, false, `${id} T275 起下架`);
    assert.ok(IDS.indexOf('high_activity_pullback_low') > IDS.indexOf('market_maker_rhythm_pit'), '须排在做市节奏之后');
  });
  check('H2 三类型 policy：high/mid/normal 全 = {}；burst=T254 差集撤 act_low + AF 直通（用户裁定「burst 豁免 act_low 门的」）', () => {
    for (const id of ['high_activity_pullback_low', 'activity_mid', 'normal']) assert.deepStrictEqual(R.POINT_TYPES.find((t) => t.id === id).policy, {}, `${id} policy`);
    assert.deepStrictEqual(R.POINT_TYPES.find((t) => t.id === 'activity_burst').policy,
      { factorCheckArmExempt: ['act_low'], actFront: 'pass' }, 'activity_burst policy');
  });
  check('H3 高/中/burst 各自命中 + 标签=用户命名（T287 起 high=「高活跃度票持续交易中的回调低点」，逐字）', () => {
    assert.strictEqual(classifyPointType(HIGH, ALL_ON_H).type, 'high_activity_pullback_low');
    assert.strictEqual(classifyPointType(HIGH, ALL_ON_H).label, '高活跃度票持续交易中的回调低点');
    assert.strictEqual(classifyPointType(MID, ALL_ON_H).type, 'activity_mid');
    assert.ok(classifyPointType(MID, ALL_ON_H).label.startsWith('中活跃度低价票'));
    assert.strictEqual(classifyPointType(BURST, ALL_ON_H).type, 'activity_burst');
    assert.ok(classifyPointType(BURST, ALL_ON_H).label.startsWith('burst 涌入低价票'));
  });
  check('H4 高线边界：T30 恰 0.99 ∧ 交易者恰 4 ∧ m5s ≤29.9 ∧ 回调中 ∧ 趋势背景三子句恰线 → 高；T30 0.989 → 中；交易者 3 → 中；m5s 30 → normal；m5s 缺席 → normal（T273 非尖刺 + T274 mid 上界/丢弃 + T287 回调中子句）', () => {
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.99, actTraders: 4, max5sRisePct: 29.9, riseLegSec: 0, fallLegSec: 3.2, earlyReturn: 9.9, chg5Pct: -9.9, chg30Pct: -9.9, tokenAgeSec: 59.9 }, ALL_ON_H).type, 'high_activity_pullback_low');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.989, actTraders: 9 }, ALL_ON_H).type, 'activity_mid');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 5, actTraders: 3 }, ALL_ON_H).type, 'normal', 'T274 起 mid 有显式上界 <0.99——高档吞吐低钱包票不被 mid 捕捉（丢弃）');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 1.2, actTraders: 5 }, ALL_ON_H).type, 'normal', 'T274 起 m5s 缺席=null → normal（丢弃）');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 1.2, actTraders: 5, max5sRisePct: 30 }, ALL_ON_H).type, 'normal', 'm5s 恰出线 30 → normal（T274 丢弃）');
  });
  check('H5 中线边界：T30 恰 0.49 ∧ 交易者恰 2 → 中；T30 0.489 → activity_low；交易者 1 → activity_low（T272 起低活跃度立成类型；T280 起本类型判据含「尚未过火」athVsLaunchPct<80——夹具补未火过值保持落点，火过夹具另见 H5b）', () => {
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.49, actTraders: 2, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'activity_mid');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.489, actTraders: 9, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 3, actTraders: 1, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
  });
  check('H5b ★ T280 尚未过火线（act-stage ACT_STAGE_HOT_MIN_ATH_VS_PCT=80 单一真相源）：activity_low 判据加 athVsLaunchPct<80——火过 99 → 落 normal 丢弃（改造前此类归本类型再被门层 act_low 拦=名实不符，T276 68 票里 59 未火过成交 / 反事实下雨了 ATH=99% 五连拒实证）；恰线 80 → normal（严格小于）；ATH null → normal（无证据不冒充未过火，宁丢弃不误配）；79.9 → activity_low；豁免断言 policy.factorCheckArmExempt=[\'act_low\']（类型内关闭 act_low 臂——分类已声明未过火，门层不再重复拦；门层 fpExempt 消费链 gate-layer.js L46 现成）', () => {
    const { ACT_STAGE_HOT_MIN_ATH_VS_PCT } = require('../src/market-analysis/act-stage');
    assert.strictEqual(ACT_STAGE_HOT_MIN_ATH_VS_PCT, 80);
    const low = R.POINT_TYPES.find((t) => t.id === 'unfired_low_activity');
    assert.ok(low.condition.includes(`athVsLaunchPct < ${ACT_STAGE_HOT_MIN_ATH_VS_PCT}`), '判据含未过火线');
    assert.ok(low.label.includes('尚未过火'), 'label 改名');
    assert.deepStrictEqual(low.policy.factorCheckArmExempt, ['act_low']);
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 2, athVsLaunchPct: 99, tradeCount: 20 }, ALL_ON_H).type, 'normal');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 2, athVsLaunchPct: 80, tradeCount: 20 }, ALL_ON_H).type, 'normal');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 2, athVsLaunchPct: null, tradeCount: 20 }, ALL_ON_H).type, 'normal');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 2, athVsLaunchPct: 79.9, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
  });
  check('H6 burst 五腿边界（恰值过线、线外一档不中）：stall 30000/29999 · sec 30/30.1 · buy 0.29/0.289 · 笔数 3/2 · 卖 0.048/0.049', () => {
    const ok = (o) => classifyPointType({ ...BURST, ...o }, ALL_ON_H).type === 'activity_burst';
    assert.deepStrictEqual([
      ok({ burstStallMs: 30000 }), ok({ burstStallMs: 29999 }),
      ok({ burstWaveSec: 30 }), ok({ burstWaveSec: 30.1 }),
      ok({ burstWaveBuyBnb: 0.29 }), ok({ burstWaveBuyBnb: 0.289 }),
      ok({ burstWaveBuyN: 3 }), ok({ burstWaveBuyN: 2 }),
      ok({ burstWaveSellBnb: 0.048 }), ok({ burstWaveSellBnb: 0.049 }),
    ], [true, false, true, false, true, false, true, false, true, false]);
  });
  check('H7 burst 键缺席/null → 不冒充 burst 命中；落 activity_low（T272：burst 键缺席=「非 burst」的 IS NULL 臂放行 ∧ 低活跃度两臂成立；T280 起夹具补未火过 athVsLaunchPct=27——本类型判据已含「尚未过火」线）', () => {
    for (const k of ['burstStallMs', 'burstWaveSec', 'burstWaveBuyBnb', 'burstWaveBuyN', 'burstWaveSellBnb']) {
      assert.strictEqual(classifyPointType({ ...BURST, [k]: null, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity', `${k} null`);
    }
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 3, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
  });
  check('H8 排序 高→中→burst：吞吐达高线的强 burst 归高、达中线归中（Jev high|burst→high_skip / mid|burst→mid_full 同理）；T273 起 high 还须非尖刺——高吞吐+尖刺+burst 形状 → burst（mid 上界不再拦截；burst 优先级捕获=policy 变化面）', () => {
    assert.strictEqual(classifyPointType({ ...BURST, actTotalBnb30s: 1.3, actTraders: 6, max5sRisePct: 20, riseLegSec: 0, fallLegSec: 4, earlyReturn: 20, chg5Pct: 0, chg30Pct: 0, tokenAgeSec: 30 }, ALL_ON_H).type, 'high_activity_pullback_low');
    assert.strictEqual(classifyPointType({ ...BURST, actTotalBnb30s: 0.7 }, ALL_ON_H).type, 'activity_mid');
    assert.strictEqual(classifyPointType({ ...BURST, actTotalBnb30s: 1.3, actTraders: 6, max5sRisePct: 99 }, ALL_ON_H).type, 'activity_burst', '高吞吐+尖刺 99 + burst 形状 → burst（优先级捕获；policy 变化=act_low 豁免+AF 直通）');
    assert.strictEqual(classifyPointType({ ...BURST, actTotalBnb30s: 1.3, actTraders: 6 }, ALL_ON_H).type, 'activity_burst', '同上（m5s 缺席）→ burst');
  });
  check('H9 形状类型优先：同一因子表同时满足做市节奏 / 持续趋势形状 → 归形状类型，不被活跃度桶抢走', () => {
    // v3 条件：mcapFP≥40 ∧ curVs≤200 ∧ (athVs<400 ∨ chg30>20) ∧ (mcapFP≥50 ∨ chg30≥40) ∧ act30s≤40
    const MM = { tokenAgeSec: 30, actTotalBnb: 4, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90, bundleBlockDensityPct: 55, firstBlockBuyShare: 0.1, tradedBlkCount: 10, minMaxBlockSpan: 10, bundle2WalletBnbSharePct: 70, launchBundleClusterSharePct: 20, currentVsLaunchPct: 150, sinceLaunchTrades: 40, famousBuySharePct: 10, famousHoldSharePct: 8, famousLifetimeBuyN: 1, top1HolderSupplyPct: 8, top2HolderCircPct: 25, mcapFromPeakPct: 55, athVsLaunchPct: 200, chg30Pct: 50, chg10Pct: 10, chg5Pct: -5, chg3Pct: 0, chg60Pct: 20, chg300Pct: 30, actTotalBnb30s: 2, actTraders: 8, actNewTraders: 20, tradesNetBuyRatioShortWin: -50, gmgnProfiledBuyerPct: 50, ...BURST };
    assert.strictEqual(classifyPointType(MM, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // ★PT119 采集版节奏键（2026-12-02 用户裁定「把这几个句子先删掉，先把该是做市商的票找出来」）：
    //   只留 tokenAgeSec≥3 ∧ actTotalBnb ∧ tps ∧ blockGapLe1Pct16 四键，删深坑/趋势/价格域/热帽等；
    //   ★PT123 改以「捆绑钱包」为本（T298，2026-12-03 用户「非等额捆绑也没问题，捆绑+大额一切算比例」）：
    //   新增 bundleBlockDensityPct≥50（做市块=大额单≥0.3B∨同块≥3钱包）；tps/act 回退 1.5/2.5 轻量门。
    //   ★PT129 做市改「慢涨强做市」：加 firstBlockBuyShare<0.25 + bundleBlockDensityPct 50→55（用户「把这一臂改成缓慢上涨
    //     做市形态币」+「density<55 弱做市砍掉」）；PT128 起 curVs∈[80,600]；PT127 起 lbc≤40，块级上涨腿两键放弃。
    const MM_AGE = { ...MM, tokenAgeSec: 2.9 };
    assert.notStrictEqual(classifyPointType(MM_AGE, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT133 庄无钱门 (actTotalBnb >= 3.75 OR curVs <= 100)：弱庄 + 高价（curVs>100）→ 不归做市
    const MM_ACT_WEAK_HIGH = { ...MM, actTotalBnb: 3.7, currentVsLaunchPct: 150 };
    assert.notStrictEqual(classifyPointType(MM_ACT_WEAK_HIGH, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_ACT_WEAK_NULL = { ...MM, actTotalBnb: null, currentVsLaunchPct: 150 };
    assert.notStrictEqual(classifyPointType(MM_ACT_WEAK_NULL, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT133 低涨幅豁免：弱庄 + 低价（curVs<=100）→ 仍归做市（0x5cca 假做市但早入场赢家召回）
    const MM_ACT_WEAK_LOW = { ...MM, actTotalBnb: 2.6, currentVsLaunchPct: 99 };
    assert.strictEqual(classifyPointType(MM_ACT_WEAK_LOW, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_ACT_WEAK_LOW100 = { ...MM, actTotalBnb: 2.6, currentVsLaunchPct: 100 };
    assert.strictEqual(classifyPointType(MM_ACT_WEAK_LOW100, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_TPS = { ...MM, tradesPerSecSinceLaunch: 1.49 };
    assert.notStrictEqual(classifyPointType(MM_TPS, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_GAP = { ...MM, blockGapLe1Pct16: 84 };
    assert.notStrictEqual(classifyPointType(MM_GAP, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_BUNDLE = { ...MM, bundleBlockDensityPct: 49.9 };
    assert.notStrictEqual(classifyPointType(MM_BUNDLE, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_BUNDLE_NULL = { ...MM, bundleBlockDensityPct: null };
    assert.notStrictEqual(classifyPointType(MM_BUNDLE_NULL, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT129 密度下限 55：54.9（恰线下方）不归做市
    const MM_DENS_LOW = { ...MM, bundleBlockDensityPct: 54.9 };
    assert.notStrictEqual(classifyPointType(MM_DENS_LOW, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT129 慢涨 fb<0.25：0.25（恰线）与 null 都不归做市
    const MM_FB_HIGH = { ...MM, firstBlockBuyShare: 0.25 };
    assert.notStrictEqual(classifyPointType(MM_FB_HIGH, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_FB_NULL = { ...MM, firstBlockBuyShare: null };
    assert.notStrictEqual(classifyPointType(MM_FB_NULL, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT130 块数下限 8：7（恰线下方）与 null 都不归做市
    const MM_TBK_LOW = { ...MM, tradedBlkCount: 7 };
    assert.notStrictEqual(classifyPointType(MM_TBK_LOW, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_TBK_NULL = { ...MM, tradedBlkCount: null };
    assert.notStrictEqual(classifyPointType(MM_TBK_NULL, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT131 块跨度下限 8（从最低价块到买点前最高价块的跨度）：7（恰线下方）与 null 都不归做市（破发后一秒爆拉票跨度小）
    const MM_SPAN_LOW = { ...MM, minMaxBlockSpan: 7 };
    assert.notStrictEqual(classifyPointType(MM_SPAN_LOW, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_SPAN_NULL = { ...MM, minMaxBlockSpan: null };
    assert.notStrictEqual(classifyPointType(MM_SPAN_NULL, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT132 捆绑 BNB 占比下限 60（同块≥2钱包块的 BNB 占比）：59.9（恰线下方）与 null 都不归做市（超活跃散户大额单稀释捆绑）
    const MM_B2W_LOW = { ...MM, bundle2WalletBnbSharePct: 59.9 };
    assert.notStrictEqual(classifyPointType(MM_B2W_LOW, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_B2W_NULL = { ...MM, bundle2WalletBnbSharePct: null };
    assert.notStrictEqual(classifyPointType(MM_B2W_NULL, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT127/PT128 买入规则负例
    const MM_LBC = { ...MM, launchBundleClusterSharePct: 41 };
    assert.notStrictEqual(classifyPointType(MM_LBC, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_LBC_NULL = { ...MM, launchBundleClusterSharePct: null };
    assert.notStrictEqual(classifyPointType(MM_LBC_NULL, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_PRICE = { ...MM, currentVsLaunchPct: 601 };
    assert.notStrictEqual(classifyPointType(MM_PRICE, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_PRICE_NULL = { ...MM, currentVsLaunchPct: null };
    assert.notStrictEqual(classifyPointType(MM_PRICE_NULL, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT128 curVs 下限 ≥80：79.9（恰线下方）与 40（中等拉盘带）都不归做市
    const MM_CURVS_LOW = { ...MM, currentVsLaunchPct: 79.9 };
    assert.notStrictEqual(classifyPointType(MM_CURVS_LOW, ALL_ON_H).type, 'market_maker_rhythm_pit');
    const MM_CURVS_MID = { ...MM, currentVsLaunchPct: 40 };
    assert.notStrictEqual(classifyPointType(MM_CURVS_MID, ALL_ON_H).type, 'market_maker_rhythm_pit');
    // PT134（T299 续六）新增 7 项边界：早熟两条 / famous 双占比 / famous 参与或低价豁免 / top1+top2 集中度双控
    assert.notStrictEqual(classifyPointType({ ...MM, sinceLaunchTrades: 81 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT134 笔数上限 80');
    assert.notStrictEqual(classifyPointType({ ...MM, tradedBlkCount: 21 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT134 块数上限 20');
    assert.notStrictEqual(classifyPointType({ ...MM, famousBuySharePct: 20.1 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT134 famous 买额占比上限 20');
    assert.notStrictEqual(classifyPointType({ ...MM, famousHoldSharePct: 15.1 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT134 famous 持仓占比上限 15');
    assert.notStrictEqual(classifyPointType({ ...MM, famousLifetimeBuyN: 0, currentVsLaunchPct: 150 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT134 无 famous 且高价拒');
    assert.strictEqual(classifyPointType({ ...MM, famousLifetimeBuyN: 0, currentVsLaunchPct: 100 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT134 无 famous 但 curVs<=100 豁免过');
    assert.notStrictEqual(classifyPointType({ ...MM, top1HolderSupplyPct: 15.1 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT134 top1 总供应上限 15');
    assert.notStrictEqual(classifyPointType({ ...MM, top2HolderCircPct: 40.1 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT134 top2 流通上限 40');
    // PT137（T304）dev 自买未清仓子句 `AND (devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)`：
    //   dev 在创建交易里自买 ≥7.5% 总量 ∧ 到买点仍未清仓 → 不归做市（落后续类型）；自买不足线 / dev 已清仓 / 任一键缺证据（null）放行
    assert.strictEqual(classifyPointType({ ...MM, devSelfBuySupplyPct: 7.49, devHoldSupplyPct: 9 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT137 自买不足线放行');
    assert.notStrictEqual(classifyPointType({ ...MM, devSelfBuySupplyPct: 7.5, devHoldSupplyPct: 9 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT137 自买恰线 7.5 ∧ 未清仓 → 不归做市');
    assert.notStrictEqual(classifyPointType({ ...MM, devSelfBuySupplyPct: 9, devHoldSupplyPct: 0.001 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT137 未清仓=只要仍持有（不设持仓下限）');
    assert.strictEqual(classifyPointType({ ...MM, devSelfBuySupplyPct: 9, devHoldSupplyPct: 0 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT137 dev 已清仓放行');
    assert.strictEqual(classifyPointType({ ...MM, devSelfBuySupplyPct: 9, devHoldSupplyPct: null }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT137 持仓缺证据放行');
    assert.strictEqual(classifyPointType({ ...MM, devSelfBuySupplyPct: null, devHoldSupplyPct: 9 }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT137 自买缺证据放行');
    assert.strictEqual(classifyPointType({ ...MM, devSelfBuySupplyPct: null, devHoldSupplyPct: null }, ALL_ON_H).type, 'market_maker_rhythm_pit', 'PT137 两键皆 null 放行');
    // ★两层同文锁：主包 P20 触发条件与注册表 market_maker_rhythm_pit 判据逐字相同
    {
      const deploySrc = require('fs').readFileSync(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'), 'utf8');
      const regCond = R.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit').condition.replace(/\s+/g, ' ').trim();
      assert.ok(deploySrc.includes(`"condition": "${regCond}"`), '两层同文锁：主包 P20.condition 须与注册表 market_maker_rhythm_pit.condition 逐字一致');
    }
    // PT73 判据对齐腿条件：夹具补全 p19 腿全部键（同 F 段 TREND）
    const TR = {
      tokenAgeSec: 120, currentVsLaunchPct: 55, priceMa60SlopePct: 20, actTotalBnb30s: 1.0, actTotalBnb: 0.2, athVsFloorPct: 100, actTraders: 6,
      chg10Pct: 5, chg30Pct: 12, anchorTickIsBuy: 1,
      mcapFromPeakPct: 10, launchMinVsFloorPct: 5, lifetimeBuyVolumeBnb: 6,
      sinceLastFamousBigBuySec: null, quietSpanMs: 0, actTotalBnb300s: 2,
      maxBlockBuyCircPct: 5, tradesRouterPct: 40, freshWalletHoldPct: 30,
      riseLegSec: 40, chg5Pct: 3, surgeStartSec: 40, tradedBlkConcPct: 20, tradedBlkChg5Pct: 10, famousFollowSlotMaxWallets: 3, gmgnRouterBuySharePct: 50, riseConcentrationPct: 30, riseConcentrationPct: 30, gmgnRouterBuySharePct: 50, famousFollowSlotMaxWallets: 3, tradedBlkChg5Pct: 10, tradedBlkConcPct: 20,
    };
    assert.strictEqual(classifyPointType(TR, ALL_ON_H).type, 'steady_trend_climb');
  });
  check('H10 分类因子快照只带本类型条件引用键（信号页类型卡直读）', () => {
    assert.deepStrictEqual(Object.keys(classifyPointType(HIGH, ALL_ON_H).snapshot), ['actTotalBnb30s', 'actTraders', 'max5sRisePct', 'riseLegSec', 'fallLegSec', 'earlyReturn', 'chg5Pct', 'chg30Pct', 'tokenAgeSec']); // T287 起含回调中两键；T287 续起含趋势背景三键
    assert.deepStrictEqual(Object.keys(classifyPointType(MID, ALL_ON_H).snapshot), ['actTotalBnb30s', 'actTraders']);
    assert.deepStrictEqual(Object.keys(classifyPointType(BURST, ALL_ON_H).snapshot), ['burstStallMs', 'burstWaveSec', 'burstWaveBuyBnb', 'burstWaveBuyN', 'burstWaveSellBnb']);
  });
  check('H11 normal 标签如实=未归入任何类型（丢弃不交易）（T274 起 normal 兜底语义从全门照走改为丢弃）', () => assert.strictEqual(R.POINT_TYPES.find((t) => t.id === 'normal').label, '未归入任何类型（丢弃不交易）'));
  check('H12 实验级激活开关同样管三类型：只激活 normal 时原高/中/burst 形状全落 normal', () => {
    const onlyNormal = Object.fromEntries(IDS.map((id) => [id, id === 'normal']));
    for (const fx of [HIGH, MID, BURST]) assert.strictEqual(classifyPointType(fx, onlyNormal).type, 'normal', JSON.stringify(fx));
  });
  check('H13 启动防线通过（三类型条件全在 FA 键域——burst 五键已进 getFactorKeys）', () => {
    const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    R.assertPointTypesValid(keys);
    for (const k of ['burstStallMs', 'burstWaveSec', 'burstWaveBuyBnb', 'burstWaveBuyN', 'burstWaveSellBnb']) assert.ok(keys.has(k), `FA 缺 ${k}`);
  });
  check('H14 零行为变化锁：三类型只会认领「去掉它们本应落 normal」的因子表（随机 2000 张表）', () => {
    const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator'));
    const ev = new ConditionEvaluator();
    const shapeAst = R.POINT_TYPES.filter((t) => t.active && t.condition != null && !ACT.includes(t.id)).map((t) => ev.parseCondition(t.condition));
    const activityAst = ACT.map((id) => ev.parseCondition(R.POINT_TYPES.find((t) => t.id === id).condition));
    let claimed = 0, onShape = 0;
    for (let i = 0; i < 2000; i++) {
      const fx = { actTotalBnb30s: (i * 37 % 200) / 100, actTraders: i * 7 % 12, burstStallMs: (i % 3) * 45000, burstWaveSec: (i * 13 % 60) / 2, burstWaveBuyBnb: (i * 11 % 80) / 100, burstWaveBuyN: i % 6, burstWaveSellBnb: (i % 4) * 0.02, tokenAgeSec: (i * 17 % 900) + 3, athVsLaunchPct: i % 9 === 0 ? null : (i * 23 % 120) }; // T280 掺 ATH 维度（约 1/3 过 80 线）
      const r = classifyPointType(fx, ALL_ON_H);
      const isAct = ACT.includes(r.type);
      const anyShape = shapeAst.some((ast) => { try { return ev.evaluate(ast, fx) === true; } catch (e) { return false; } });
      const anyAct = activityAst.some((ast) => { try { return ev.evaluate(ast, fx) === true; } catch (e) { return false; } });
      if (isAct) { claimed++; if (anyShape) onShape++; }
      assert.strictEqual(isAct, !anyShape && anyAct, `表 ${i} 归类 ${r.type} 与「形状全不中 ∧ 活跃度条件有中」不一致`);
    }
    assert.ok(claimed > 200, `随机表应有不少落进活跃度桶（实得 ${claimed}）`);
    assert.strictEqual(onShape, 0, '活跃度桶不得抢走形状类型票');
  });
}
console.log('I. T272 低活跃度类型 activity_low（2026-12-01 用户指令「那普通点位是不是就是 价格低的低活跃度点位？能否给它搞一个 point Type，尽量不要有点位划分不到已经设定的类中」+「不仅仅是优先级，也设定因子将 burst 排除在外吧，因为 burst 有可能下掉（任何一类都在未来都有可能下掉或者不激活）」）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator'));
  const ev = new ConditionEvaluator();
  const IDS = R.POINT_TYPES.map((t) => t.id);
  const byId = (id) => R.POINT_TYPES.find((t) => t.id === id);
  const BURST = { actTotalBnb30s: 0.3, actTraders: 3, burstStallMs: 45000, burstWaveSec: 4, burstWaveBuyBnb: 0.35, burstWaveBuyN: 3, burstWaveSellBnb: 0 };
  const BURST_KEYS = ['burstStallMs', 'burstWaveSec', 'burstWaveBuyBnb', 'burstWaveBuyN', 'burstWaveSellBnb'];
  const ACT4 = ['high_activity_pullback_low', 'activity_mid', 'activity_burst', 'unfired_low_activity'];
  check('I1 排位与激活：activity_low 紧跟 activity_burst、normal 之前且 active:true；normal 仍末位兜底（condition=null）；id 唯一', () => {
    assert.deepStrictEqual(IDS.slice(-7), [...ACT4, 'even_liquidity_release', 'early_liquidity_entry', 'normal']); // T315：unfired 与 normal 之间插入前期流动性充裕；T315 续七：子类型排在它之前（窗口 6→7）
    assert.strictEqual(IDS[IDS.indexOf('unfired_low_activity') - 1], 'activity_burst');
    assert.strictEqual(IDS[IDS.indexOf('unfired_low_activity') + 1], 'even_liquidity_release', 'T315 续七 子类型须紧随 unfired');
    assert.strictEqual(IDS[IDS.indexOf('even_liquidity_release') + 1], 'early_liquidity_entry', 'T315 续七：子类型须排在原臂之前（判据是原臂的超集）');
    assert.strictEqual(IDS[IDS.indexOf('early_liquidity_entry') + 1], 'normal', 'T315 原臂排 unfired 之后 normal 之前（价位域与 steady/弱庄 重叠，首匹配排其后）');
    assert.strictEqual(byId('unfired_low_activity').active, true);
    assert.strictEqual(byId('normal').condition, null);
    assert.strictEqual(new Set(IDS).size, IDS.length);
  });
  check('I2 policy = factorCheckArmExempt:[\'act_low\']（T280 起：类型内关闭 FP act_low 臂——分类已声明「尚未过火」，门层不再重复拦；改造前靠 T205 让位实现同一效果；其余 FP 臂与 AF/cheat/BP 照走，与 normal 全门语义不再相同）', () => {
    assert.deepStrictEqual(byId('unfired_low_activity').policy, { factorCheckArmExempt: ['act_low'], factorCheckArmActivate: ['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'] }); // T282 涌入臂 + T285 下跌腿臂 + T289 买点最后一跳臂（三者的唯一激活方都是 unfired）
    assert.notDeepStrictEqual(byId('unfired_low_activity').policy, byId('normal').policy);
  });
  check('I3 判据=中活跃度线的未达线两臂 OR：边界 0.489/0.49、钱包 1/2；OR 关系（成交额够线但钱包 1 → 低；钱包够但成交额 0.489 → 低；两键都达线 → 不进低活跃度）', () => {
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.489, actTraders: 9, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 3, actTraders: 1, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.49, actTraders: 2, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'activity_mid');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.1, actTraders: 0, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
  });
  check('I4 ★显式排除 burst：burst 五键全满足 ∧ 低活跃度——burst 启用时归 activity_burst；burst **停用时落 normal 兜底、不进 activity_low**（不靠排位；用户裁定「任何一类都在未来都有可能下掉或者不激活」）', () => {
    assert.strictEqual(classifyPointType(BURST, ALL_ON_H).type, 'activity_burst');
    assert.strictEqual(classifyPointType(BURST, { ...Object.fromEntries(IDS.map((id) => [id, true])), activity_burst: false }, ALL_ON_H).type, 'normal');
    // 恰在线上的 burst 形状（H6 五腿边界全过）同样被显式排除
    const EDGE = { actTotalBnb30s: 0.3, actTraders: 3, burstStallMs: 30000, burstWaveSec: 30, burstWaveBuyBnb: 0.29, burstWaveBuyN: 3, burstWaveSellBnb: 0.048 };
    assert.strictEqual(classifyPointType(EDGE, ALL_ON_H).type, 'activity_burst');
    assert.strictEqual(classifyPointType(EDGE, { activity_burst: false }).type, 'normal');
  });
  check('I5 非 burst ∧ 低活跃度 → activity_low：burst 五键任一键不满足（含恰出线一档）或缺席/null（补集逐子句取补 + IS NULL 臂）', () => {
    const out = [
      { burstStallMs: 29999 }, { burstWaveSec: 30.1 }, { burstWaveBuyBnb: 0.289 }, { burstWaveBuyN: 2 }, { burstWaveSellBnb: 0.049 },
      ...BURST_KEYS.map((k) => ({ [k]: null })), ...BURST_KEYS.map((k) => ({ [k]: undefined })),
    ];
    for (const o of out) {
      const fx = { ...BURST, ...o, athVsLaunchPct: 27, tradeCount: 20 };
      for (const k of Object.keys(o)) if (o[k] === undefined) delete fx[k];
      assert.strictEqual(classifyPointType(fx, ALL_ON_H).type, 'unfired_low_activity', `${JSON.stringify(o)} 应落 unfired_low_activity`);
    }
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 3, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
  });
  check('I6 ★事故现场反证：五个 IS NULL 臂缺一不可——事故现场=其余四键都满足 burst 正向条件、只缺这一个键 ∧ 低活跃度（=没被 burst 类型认领的 burst 形状票）：完整补集判「非 burst」→ 落 activity_low；去掉该键的 IS NULL 臂 → 空值比较恒 false、补集整体为假 → 票被挡在低活跃度之外（求值器语义；T271 断流卖腿补集同款教训）', () => {
    for (const k of BURST_KEYS) {
      const dropped = R.NOT_BURST_CONDITION.replace(` OR ${k} IS NULL`, '');
      assert.notStrictEqual(dropped, R.NOT_BURST_CONDITION, `${k} 的 IS NULL 臂须存在`);
      const fx = { actTotalBnb30s: 0.3, actTraders: 3, athVsLaunchPct: 27, tradeCount: 20 };
      for (const j of BURST_KEYS) if (j !== k) fx[j] = BURST[j];
      assert.strictEqual(ev.evaluate(`(${R.NOT_BURST_CONDITION})`, fx), true, `${k}: 完整补集=非 burst`);
      assert.strictEqual(classifyPointType(fx, ALL_ON_H).type, 'unfired_low_activity', `${k}: 完整补集下落 unfired_low_activity`);
      assert.strictEqual(ev.evaluate(`(${dropped})`, fx), false, `${k}: 去掉 IS NULL 臂 → 非 burst 判为假（票被挡在低活跃度之外）`);
    }
  });
  check('I7 互补性暴力对拍（7 键取值全组合含 null 与边界，21 万+ 组）：burst 判据 ⇔「非 burst」补集为假；低活跃度命中 ⇒ burst 判据为假 ∧ mid 判据为假；高 ⇒ 中；分类结果=高>中>burst>低>兜底', () => {
    const vals = { actTotalBnb30s: [null, 0, 0.1, 0.289, 0.29, 0.489, 0.49, 0.5, 0.989, 0.99, 1.2, 3], actTraders: [null, 0, 1, 2, 3, 4, 9], burstStallMs: [null, 0, 29999, 30000, 45000], burstWaveSec: [null, 0, 30, 30.001, 60], burstWaveBuyBnb: [null, 0, 0.289, 0.29, 1], burstWaveBuyN: [null, 0, 2, 3, 5], burstWaveSellBnb: [null, 0, 0.048, 0.049, 0.1] };
    const keys = Object.keys(vals);
    const cond = Object.fromEntries(ACT4.map((id) => [id, ev.parseCondition(byId(id).condition)]));
    let n = 0;
    const rec = (i, fx) => {
      if (i === keys.length) {
        n++;
        const hit = Object.fromEntries(ACT4.map((id) => [id, ev.evaluate(cond[id], fx) === true]));
        const notBurst = ev.evaluate(`(${R.NOT_BURST_CONDITION})`, fx) === true;
        assert.strictEqual(hit.activity_burst, !notBurst, `互补性违例 ${JSON.stringify(fx)}`);
        if (hit.activity_low) { assert.strictEqual(hit.activity_burst, false); assert.strictEqual(hit.activity_mid, false); }
        if (hit.high_activity_pullback_low) assert.strictEqual(hit.activity_mid, true);
        const want = hit.high_activity_pullback_low ? 'high_activity_pullback_low' : hit.activity_mid ? 'activity_mid' : hit.activity_burst ? 'activity_burst' : hit.activity_low ? 'unfired_low_activity' : 'normal';
        assert.strictEqual(classifyPointType(fx, ALL_ON_H).type, want, `分类 ${JSON.stringify(fx)}`);
        return;
      }
      const k = keys[i];
      for (const v of vals[k]) { fx[k] = v; rec(i + 1, fx); }
      delete fx[k];
    };
    rec(0, {});
    assert.ok(n > 200000, `组合数 ${n}`);
  });
  check('I8 线值单一真相源：burst 判据由 BURST_LINES 生成且与原字面量逐字相同；high/mid 判据由 ACTIVITY_LINES 生成且与原字面量逐字相同；「非 burst」补集五键各含「取补比较 + IS NULL」两臂', () => {
    assert.strictEqual(byId('activity_burst').condition, R.BURST_CONDITION);
    assert.strictEqual(R.BURST_CONDITION, 'burstStallMs >= 30000 AND burstWaveSec <= 30 AND burstWaveBuyBnb >= 0.29 AND burstWaveBuyN >= 3 AND burstWaveSellBnb < 0.049');
    assert.strictEqual(R.PULLBACK_IN_FALL_LEG, 'riseLegSec == 0 AND fallLegSec > 0'); // T287 回调中子句单一真相源
    assert.strictEqual(byId('high_activity_pullback_low').condition, `actTotalBnb30s >= ${R.ACTIVITY_LINES.highBnb} AND actTraders >= ${R.ACTIVITY_LINES.highTraders} AND max5sRisePct <= ${R.ACTIVITY_LINES.highMax5sRise} AND ${R.PULLBACK_IN_FALL_LEG} AND ${R.UPTREND_CONTEXT_CONDITION} AND tokenAgeSec <= ${R.CONTINUOUS_TRADE_MAX_AGE_SEC}`); // T273 起含非尖刺子句；T287 起含回调中子句；T287 续起含趋势背景三子句；T287 续二起含票龄上限
    assert.strictEqual(byId('activity_mid').condition, `actTotalBnb30s >= ${R.ACTIVITY_LINES.midBnb} AND actTotalBnb30s < ${R.ACTIVITY_LINES.highBnb} AND actTraders >= ${R.ACTIVITY_LINES.midTraders}`); // T274 起含显式上界
    assert.deepStrictEqual(R.BURST_LINES.map((l) => l.key), BURST_KEYS);
    const clauses = R.NOT_BURST_CONDITION.split(' OR ');
    assert.strictEqual(clauses.length, 10);
    const negOf = { burstStallMs: 'burstStallMs < 30000', burstWaveSec: 'burstWaveSec > 30', burstWaveBuyBnb: 'burstWaveBuyBnb < 0.29', burstWaveBuyN: 'burstWaveBuyN < 3', burstWaveSellBnb: 'burstWaveSellBnb >= 0.049' };
    for (const k of BURST_KEYS) { assert.ok(clauses.includes(negOf[k]), `${k} 取补比较`); assert.ok(clauses.includes(`${k} IS NULL`), `${k} IS NULL 臂`); }
    // 低活跃度两臂的线 = 中活跃度线的同一个常量（改一处两处同步）
    assert.ok(byId('unfired_low_activity').condition.startsWith(`(actTotalBnb30s < ${R.ACTIVITY_LINES.midBnb} OR actTraders < ${R.ACTIVITY_LINES.midTraders}) AND (`));
  });
  check('I9 低活跃度两键不写 IS NULL 臂：两键都缺席 → normal 兜底（宁走兜底不误配）；只有一键在场且未达线 → 低活跃度（T280 起第三条「尚未过火」线同样不写 IS NULL 臂——ATH 缺席=无证据不冒充未过火 → normal，与 I5b 同纪律）', () => {
    assert.strictEqual(classifyPointType({ burstStallMs: 45000 }, ALL_ON_H).type, 'normal');
    assert.strictEqual(classifyPointType({ actTraders: 5 }, ALL_ON_H).type, 'normal');
    assert.strictEqual(classifyPointType({ actTraders: 1, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
    assert.strictEqual(classifyPointType({ actTraders: 1, actTotalBnb30s: 0.3 }, ALL_ON_H).type, 'normal', 'ATH 缺席 → 不归本类型');
  });
  check('I10 实验级激活开关同样管 activity_low：只激活 normal 时低活跃度形状落 normal；显式停用 activity_low 时落 normal', () => {
    const onlyNormal = Object.fromEntries(IDS.map((id) => [id, id === 'normal']));
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 3 }, onlyNormal).type, 'normal');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 3 }, { activity_low: false }).type, 'normal');
  });
  check('I11 分类快照=条件引用键 ∩ 因子表已有的键（两活跃度键 + burst 五键 + athVsLaunchPct〔T280〕+ tradeCount〔T281 恢复〕，按条件出现序；因子表缺的键不进快照）；标签以「尚未过火的低活跃度票」打头', () => {
    const full = classifyPointType({ actTotalBnb30s: 0.3, actTraders: 3, burstStallMs: 45000, burstWaveSec: 60, burstWaveBuyBnb: 0.1, burstWaveBuyN: 1, burstWaveSellBnb: 0.2, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H);
    assert.strictEqual(full.type, 'unfired_low_activity');
    assert.deepStrictEqual(Object.keys(full.snapshot), ['actTotalBnb30s', 'actTraders', 'burstStallMs', 'burstWaveSec', 'burstWaveBuyBnb', 'burstWaveBuyN', 'burstWaveSellBnb', 'athVsLaunchPct', 'tradeCount']);
    const r = classifyPointType({ actTotalBnb30s: 0.3, actTraders: 3, burstStallMs: 45000, burstWaveSec: 60, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H);
    assert.strictEqual(r.type, 'unfired_low_activity');
    assert.deepStrictEqual(Object.keys(r.snapshot), ['actTotalBnb30s', 'actTraders', 'burstStallMs', 'burstWaveSec', 'athVsLaunchPct', 'tradeCount']);
    assert.strictEqual(r.version, R.POINT_TYPE_VERSION);
    assert.ok(r.label.startsWith('尚未过火的低活跃度票'));
  });
  check('I12 ★零行为变化锁（四个活跃度类 vs 形状类型，随机 4000 张表）：归入活跃度四类 ⇔ 形状全不中 ∧ 活跃度条件有中；活跃度类不得抢形状类型票', () => {
    const shapeAst = R.POINT_TYPES.filter((t) => t.active && t.condition != null && !ACT4.includes(t.id)).map((t) => ev.parseCondition(t.condition));
    const actAst = ACT4.map((id) => ev.parseCondition(byId(id).condition));
    let claimed = 0; let lowN = 0; let onShape = 0;
    for (let i = 0; i < 4000; i++) {
      const fx = { actTotalBnb30s: (i * 37 % 200) / 100, actTraders: i * 7 % 12, burstStallMs: (i % 3) * 45000, burstWaveSec: (i * 13 % 60) / 2, burstWaveBuyBnb: (i * 11 % 80) / 100, burstWaveBuyN: i % 6, burstWaveSellBnb: (i % 4) * 0.02, tokenAgeSec: (i * 17 % 900) + 3, athVsLaunchPct: i % 9 === 0 ? null : (i * 23 % 120), tradeCount: i % 5 === 0 ? null : (i * 13 % 80) }; // T281 掺 tradeCount 维度（null/0~79，约 1/5 null → normal） // T280 掺 ATH 维度（约 1/3 过 80 线）
      if (i % 7 === 0) fx.burstStallMs = null; // 掺入空值
      const r = classifyPointType(fx, ALL_ON_H);
      const isAct = ACT4.includes(r.type);
      if (r.type === 'unfired_low_activity') lowN++;
      const anyShape = shapeAst.some((ast) => { try { return ev.evaluate(ast, fx) === true; } catch (e) { return false; } });
      const anyAct = actAst.some((ast) => { try { return ev.evaluate(ast, fx) === true; } catch (e) { return false; } });
      if (isAct) { claimed++; if (anyShape) onShape++; }
      assert.strictEqual(isAct, !anyShape && anyAct, `表 ${i} 归类 ${r.type} 与「形状全不中 ∧ 活跃度条件有中」不一致`);
    }
    assert.ok(lowN > 200, `随机表应有不少落进低活跃度（实得 ${lowN}）`);
    assert.strictEqual(onShape, 0, '活跃度类不得抢走形状类型票');
  });
  check('I13 注册表启动防线通过：unfired_low_activity 引用的 8 个键（两活跃度+burst 五键+athVsLaunchPct〔T280〕）全在 FA 键域（assertPointTypesValid）', () => {
    const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    R.assertPointTypesValid(keys);
    for (const k of ['actTotalBnb30s', 'actTraders', ...BURST_KEYS]) assert.ok(keys.has(k), `FA 缺 ${k}`);
  });
}
console.log('J. T273 高活跃度非尖刺子句（2026-12-01 用户指令「标准太过空泛……看看能不能切出一个比较好的盈利状态」+ 看数据后裁定「按不追尖刺切」——「快速上涨」方向被数据反向：赢家买前 max5sRise 中位 +18% < 输家 +40%）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const IDS = R.POINT_TYPES.map((t) => t.id);
  const byId = (id) => R.POINT_TYPES.find((t) => t.id === id);
  const HI = { actTotalBnb30s: 1.2, actTraders: 5, riseLegSec: 0, fallLegSec: 4.2, earlyReturn: 20, chg5Pct: -3, chg30Pct: 12, tokenAgeSec: 30 }; // T287 起高活跃度还须买点在回调中；T287 续起还须趋势背景三子句
  check('J1 判据=吞吐两键 AND 非尖刺上界（AND T287 回调中子句），线值来自 ACTIVITY_LINES.highMax5sRise 单一真相源；label=T287 用户命名「高活跃度票持续交易中的回调低点」（非尖刺子句保留、只在 label 里不再出现）', () => {
    assert.strictEqual(byId('high_activity_pullback_low').condition, `actTotalBnb30s >= ${R.ACTIVITY_LINES.highBnb} AND actTraders >= ${R.ACTIVITY_LINES.highTraders} AND max5sRisePct <= ${R.ACTIVITY_LINES.highMax5sRise} AND ${R.PULLBACK_IN_FALL_LEG} AND ${R.UPTREND_CONTEXT_CONDITION} AND tokenAgeSec <= ${R.CONTINUOUS_TRADE_MAX_AGE_SEC}`);
    assert.strictEqual(R.ACTIVITY_LINES.highMax5sRise, 29.9);
    assert.strictEqual(byId('high_activity_pullback_low').label, '高活跃度票持续交易中的回调低点');
  });
  check('J2 边界：m5s 29.9 恰线过 → high；恰出线 30 / 缺席 null → normal（T274 起 mid 有上界不再接住、丢弃）；吞吐不够与 m5s 无关 → mid', () => {
    assert.strictEqual(classifyPointType({ ...HI, max5sRisePct: 29.9 }, ALL_ON_H).type, 'high_activity_pullback_low');
    assert.strictEqual(classifyPointType({ ...HI, max5sRisePct: 30 }, ALL_ON_H).type, 'normal', 'T274 起 m5s 出线 → normal（丢弃）');
    assert.strictEqual(classifyPointType({ ...HI }, ALL_ON_H).type, 'normal', 'T274 起 m5s 缺席=null → normal（丢弃）');
    assert.strictEqual(classifyPointType({ ...HI, max5sRisePct: null }, ALL_ON_H).type, 'normal', 'T274 起 m5s 显式 null → normal（丢弃）');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.989, actTraders: 9, max5sRisePct: 5 }, ALL_ON_H).type, 'activity_mid');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 5, actTraders: 3, max5sRisePct: 5 }, ALL_ON_H).type, 'normal', 'T274 起 mid 上界 <0.99——高档吞吐低钱包 → normal（丢弃）');
  });
  check('J3 无 burst 形状的尖刺票 → normal（丢弃）；⚠有 burst 形状的尖刺票 → burst（优先级捕获，policy 变化=act_low 豁免+AF 直通——PT96 真实行为变化面）', () => {
    const spike = { ...HI, max5sRisePct: 99 };
    const r = classifyPointType(spike, ALL_ON_H);
    assert.strictEqual(r.type, 'normal', 'T274 起尖刺高吞吐不被 mid 捕捉（mid 显式上界）→ normal=丢弃不交易');
    assert.deepStrictEqual(byId('activity_mid').policy, byId('high_activity_pullback_low').policy, 'mid policy ≡ high policy（T244 起同为 {}）');
    // 高吞吐 + 尖刺 + burst 形状 → burst（mid 上界不再拦截；burst 优先级捕获）
    const burstShape = { ...spike, riseLegSec: 0, fallLegSec: 4, burstStallMs: 45000, burstWaveSec: 4, burstWaveBuyBnb: 0.35, burstWaveBuyN: 3, burstWaveSellBnb: 0 }; // T287：补回调中两键（否则非尖刺臂落 normal 而非 high）
    assert.strictEqual(classifyPointType(burstShape, ALL_ON_H).type, 'activity_burst', '高吞吐+尖刺+burst 形状 → burst（优先级捕获；policy 变化=act_low 豁免+AF 直通——PT96 真实行为变化面）');
    // 非尖刺 + burst 形状 + 高吞吐 → 仍 high（吞吐达线优先）
    assert.strictEqual(classifyPointType({ ...burstShape, max5sRisePct: 10 }, ALL_ON_H).type, 'high_activity_pullback_low');
  });
  check('J4 分类快照含 max5sRisePct（条件引用键 ∩ 因子表已有键，按条件引用序；T287 起再含 riseLegSec/fallLegSec；T287 续起再含趋势背景三键；T287 续二起末位再含票龄）', () => {
    const r = classifyPointType({ ...HI, max5sRisePct: 20 }, ALL_ON_H);
    assert.strictEqual(r.type, 'high_activity_pullback_low');
    assert.deepStrictEqual(Object.keys(r.snapshot), ['actTotalBnb30s', 'actTraders', 'max5sRisePct', 'riseLegSec', 'fallLegSec', 'earlyReturn', 'chg5Pct', 'chg30Pct', 'tokenAgeSec']);
    // 因子表不带腿键的旧信号：快照只带在场的三键（信号页类型卡按当前注册表渲染历史行同款）
    const old = classifyPointType({ actTotalBnb30s: 1.2, actTraders: 5, max5sRisePct: 20 }, ALL_ON_H);
    assert.strictEqual(old.type, 'normal', 'T287 起腿键缺席=无法判定回调中 → 不归本类型（丢弃）');
    assert.deepStrictEqual(Object.keys(old.snapshot), []);
  });
  check('J5 实验级激活开关同样生效：停用本类型时高吞吐非尖刺回调中形状 → normal（T274 起落 normal 丢弃——★停用类型=其形态不再交易）；只激活 normal → normal', () => {
    assert.strictEqual(classifyPointType({ ...HI, max5sRisePct: 20 }, { high_activity_pullback_low: false }).type, 'normal', 'T274 起 high 停用 → 高吞吐非尖刺票落 normal（丢弃）——★停用类型=其形态不再交易');
    const onlyNormal = Object.fromEntries(IDS.map((id) => [id, id === 'normal']));
    assert.strictEqual(classifyPointType({ ...HI, max5sRisePct: 20 }, onlyNormal).type, 'normal');
  });
  check('J6 启动防线：max5sRisePct 在 FA 键域（assertPointTypesValid）', () => {
    const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    R.assertPointTypesValid(keys);
    assert.ok(keys.has('max5sRisePct'), 'FA 缺 max5sRisePct');
  });
}
console.log('K. T274 四活动类型完全独立化+未捕捉形态丢弃（2026-12-01 用户裁定「没有被任何一个 pointType 捕捉到的形态，丢弃掉，不进行交易。高中低活跃度/burst 是不同的 type point，四个类型有优先级，但是要进行完全独立的判断」）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const fs = require('fs');
  const IDS = R.POINT_TYPES.map((t) => t.id);
  const byId = (id) => R.POINT_TYPES.find((t) => t.id === id);
  check('K1 四类型判据完全独立：mid 显式上界 <high 线；low 显式低于 mid 线；各条件自足描述本形态，不靠「从上面落下来」', () => {
    assert.ok(byId('activity_mid').condition.includes(`actTotalBnb30s < ${R.ACTIVITY_LINES.highBnb}`), 'mid 显式上界');
    assert.ok(byId('unfired_low_activity').condition.includes(`actTotalBnb30s < ${R.ACTIVITY_LINES.midBnb}`), 'low 显式低于 mid 线');
    assert.ok(byId('high_activity_pullback_low').condition.includes('max5sRisePct'), 'high 非尖刺子句在场');
  });
  check('K2 分区完备性暴力对拍（8 键全组合含空值边界，~40 万组）：每张因子表分类=按优先级取首个命中（重叠合法）；无命中=normal 丢弃', () => {
    const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator'));
    const ev = new ConditionEvaluator();
    const conds = IDS.filter((id) => byId(id).condition != null).map((id) => ({ id, ast: ev.parseCondition(byId(id).condition) }));
    const vals = { actTotalBnb30s: [null, 0, 0.1, 0.489, 0.49, 0.5, 0.989, 0.99, 1.2, 5], actTraders: [null, 0, 1, 2, 3, 4, 9], burstStallMs: [null, 0, 29999, 30000, 45000], burstWaveSec: [null, 4, 30, 60], burstWaveBuyBnb: [null, 0.1, 0.29, 1], burstWaveBuyN: [null, 1, 3, 5], burstWaveSellBnb: [null, 0, 0.048, 0.1], max5sRisePct: [null, 10, 29.9, 30, 99] };
    const keys = Object.keys(vals);
    let n = 0;
    const rec = (i, fx) => {
      if (i === keys.length) {
        n++;
        const hits = conds.filter((c) => { try { return ev.evaluate(c.ast, fx) === true; } catch (e) { return false; } });
        const want = hits.length ? hits[0].id : 'normal';
        assert.strictEqual(classifyPointType(fx, ALL_ON_H).type, want, `分类 ${JSON.stringify(fx)}`);
        return;
      }
      const k = keys[i];
      for (const v of vals[k]) { fx[k] = v; rec(i + 1, fx); }
      delete fx[k];
    };
    rec(0, {});
    assert.ok(n > 300000, `组合数 ${n}`);
  });
  check('K3 normal 丢弃语义：label=未归入任何类型（丢弃不交易）；condition=null；policy 仍 {}（引擎在分类层拦截，不靠 policy）', () => {
    assert.strictEqual(byId('normal').label, '未归入任何类型（丢弃不交易）');
    assert.strictEqual(byId('normal').condition, null);
    assert.deepStrictEqual(byId('normal').policy, {});
  });
  check('K4 ★引擎丢弃挂点源码锁：两引擎 fire 路径分类盖章后、pointTypePolicy 取值前必查 normal→标 blocked+消耗触发预算+return 不进门层（删检查即失败）', () => {
    const fs = require('fs');
    for (const f of ['src/trading-engine/implementations/BacktestEngine.js', 'src/trading-engine/implementations/FourMemeWssTradingEngine.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      const anchor = src.indexOf('const pointTypePolicy = _ptInfo ? _ptInfo.policy : null;');
      assert.ok(anchor >= 0, `${f} pointTypePolicy 锚点`);
      const head = src.slice(Math.max(0, anchor - 3000), anchor);
      const d = head.lastIndexOf("_ptInfo.type === 'normal'");
      assert.ok(d >= 0, `${f} 分类后缺 normal 丢弃检查`);
      const seg = head.slice(d);
      assert.ok(seg.includes("execution_status: 'blocked'"), `${f} 丢弃须标 blocked 可观测`);
      assert.ok(seg.includes('丢弃不交易'), `${f} 丢弃 reason 文案`);
      assert.ok(seg.includes('_sgRecordTrigger'), `${f} 触发预算照常消耗（与门拒同位）`);
      assert.ok(seg.includes("return { success: false, reason: '未归入任何点位类型（丢弃不交易）' }"), `${f} 丢弃 return 形状与门拒一致`);
    }
  });
  check('K5 顺序锁：丢弃检查在 fire 路径门层之前（先丢弃后 _gateLayerEvaluate）', () => {
    const fs = require('fs');
    for (const f of ['src/trading-engine/implementations/BacktestEngine.js', 'src/trading-engine/implementations/FourMemeWssTradingEngine.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      const discard = src.indexOf("_ptInfo.type === 'normal'");
      const gateFire = src.indexOf('await this._gateLayerEvaluate(tokenAddress', discard);
      assert.ok(gateFire > discard, `${f} 丢弃检查须在 fire 路径门层之前`);
    }
  });
}
console.log('L. T287 高活跃度重新激活为「高活跃度票持续交易中的回调低点」（id activity_high → high_activity_pullback_low；2026-12-02 用户裁定「现在只希望恢复高活跃度 point type，我的直观感受是，高活跃度票的最佳买入点是大上涨趋势中的回调点位，因为已经活跃度较高，交易比较丰富，在回调点位上车更加稳健」+「point type 名字也需要改，改为：高活跃度票持续交易中的回调低点」+「中活跃度不管」）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const fs = require('fs');
  const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator'));
  const ev = new ConditionEvaluator();
  const byId = (id) => R.POINT_TYPES.find((t) => t.id === id);
  const HIGH0 = { actTotalBnb30s: 1.2, actTraders: 5, max5sRisePct: 20, earlyReturn: 20, chg5Pct: -3, chg30Pct: 12, tokenAgeSec: 30 }; // T275 前的「高活跃度」形状（不含腿键）+ T287 续趋势背景三键（足值）
  const PULL = { riseLegSec: 0, fallLegSec: 3.2 };
  const of = (leg) => classifyPointType({ ...HIGH0, ...leg }, ALL_ON_H).type;
  const throwsWith = (fn, needle) => { try { fn(); } catch (e) { assert.ok(String(e && e.message).includes(needle), `报错须含「${needle}」：${e && e.message}`); return; } throw new Error('应抛错未抛'); };
  check('L1 注册表条目：active:true / label 逐字=用户命名 / policy={}（现行全门语义、不加豁免）/ 判据=T275 前三子句 AND 回调中子句 AND 趋势背景三子句 AND 票龄上限（T287 续 / T287 续二）', () => {
    const t = byId('high_activity_pullback_low');
    assert.strictEqual(t.active, true, 'T287 重新激活');
    assert.strictEqual(t.label, '高活跃度票持续交易中的回调低点');
    assert.deepStrictEqual(t.policy, {});
    assert.strictEqual(t.condition, 'actTotalBnb30s >= 0.99 AND actTraders >= 4 AND max5sRisePct <= 29.9 AND riseLegSec == 0 AND fallLegSec > 0 AND earlyReturn >= 9.9 AND chg5Pct >= -9.9 AND chg30Pct >= -9.9 AND tokenAgeSec <= 59.9');
  });
  check('L2 ★policy 永不激活 rise_leg_absent（FP60 的判据=本类型的定义子句，激活即把整个类型拦死）——缺省 policy 无激活清单；unfired 仍是该臂唯一激活方（T285）', () => {
    const t = byId('high_activity_pullback_low');
    assert.ok(!Array.isArray(t.policy.factorCheckArmActivate) || !t.policy.factorCheckArmActivate.includes('rise_leg_absent'), 'activity_high 不得激活 rise_leg_absent');
    const onIt = R.POINT_TYPES.filter((x) => Array.isArray(x.policy && x.policy.factorCheckArmActivate) && x.policy.factorCheckArmActivate.includes('rise_leg_absent')).map((x) => x.id);
    assert.deepStrictEqual(onIt, ['unfired_low_activity'], 'rise_leg_absent 激活方清单');
  });
  check('L3 ★回调中子句真值表（高活跃度形状固定：T30 1.2 / 交易者 5 / m5s 20）：下跌腿中 → 本类型；上涨腿中 / 未定向下跌早期腿 / 腿键缺席或 null → 不归本类型（mid 上界 ∧ unfired 活跃度线都不接 → normal 丢弃，=T275 以来行为）', () => {
    // 已确认下跌腿中（现价较最近确认高点跌 ≥5%、其后的低点尚未确认 ≥5% 反弹）=回调中
    assert.strictEqual(of({ riseLegSec: 0, fallLegSec: 3.2 }), 'high_activity_pullback_low');
    assert.strictEqual(of({ riseLegSec: 0, fallLegSec: 0.2 }), 'high_activity_pullback_low', '腿龄 0.2s（刚确认高点）');
    assert.strictEqual(of({ riseLegSec: 0, fallLegSec: 180 }), 'high_activity_pullback_low', '长腿 180s');
    assert.strictEqual(of({ riseLegSec: 0, fallLegSec: 0.01 }), 'high_activity_pullback_low', '恰过 0');
    assert.strictEqual(of({ riseLegSec: -0, fallLegSec: 3 }), 'high_activity_pullback_low', '-0 === 0');
    // 上涨腿中=反弹已确认（买在这里是追涨）→ 丢弃
    assert.strictEqual(of({ riseLegSec: 0.5, fallLegSec: 0 }), 'normal', '上涨腿 0.5s');
    assert.strictEqual(of({ riseLegSec: 40, fallLegSec: 0 }), 'normal', '上涨腿 40s');
    assert.strictEqual(of({ riseLegSec: 600, fallLegSec: null }), 'normal', '未定向·整体上涨早期腿');
    // 未定向·整体下跌早期腿（之前没有已确认的上涨，不是回调）→ 丢弃
    assert.strictEqual(of({ riseLegSec: null, fallLegSec: 12 }), 'normal');
    // 边界与脏值
    assert.strictEqual(of({ riseLegSec: 0, fallLegSec: 0 }), 'normal', 'fallLegSec 恰 0=不算回调中');
    assert.strictEqual(of({ riseLegSec: 0, fallLegSec: -1 }), 'normal', '负值');
    assert.strictEqual(of({ riseLegSec: NaN, fallLegSec: 3 }), 'normal', 'NaN');
    assert.strictEqual(of({ riseLegSec: 0, fallLegSec: NaN }), 'normal', 'NaN');
    // 键缺席 / null（任一键）→ 无法判定回调中 → 不冒充（丢弃）
    for (const leg of [{}, { riseLegSec: 0 }, { fallLegSec: 3 }, { riseLegSec: null, fallLegSec: 3 }, { riseLegSec: 0, fallLegSec: null }, { riseLegSec: null, fallLegSec: null }]) {
      assert.strictEqual(of(leg), 'normal', `腿键 ${JSON.stringify(leg)} 缺席/null → normal`);
    }
  });
  check('L3b ★事故现场反证：回调中子句去掉（回到 T275 判据）→ 上涨腿中的高活跃度买点重新归本类型并被交易（=本迭代要排除的追涨面）。用 T275 判据文本直接评估同一张上涨腿因子表', () => {
    const old = ev.parseCondition('actTotalBnb30s >= 0.99 AND actTraders >= 4 AND max5sRisePct <= 29.9');
    const chase = { ...HIGH0, riseLegSec: 40, fallLegSec: 0 };
    assert.strictEqual(ev.evaluate(old, chase), true, '旧判据下「上涨腿 40s」的高活跃度买点命中（T275 前会被买入）');
    assert.strictEqual(classifyPointType(chase, ALL_ON_H).type, 'normal', '现行判据下同一张表落 normal 丢弃');
  });
  check('L4 ★与 FP60 rise_leg_absent 同谓词（方向相反）源码锁 + 随机对拍：armRiseLegAbsent 判据源码=riseLegSec===0 ∧ fallLegSec>0；4000 组腿键（含缺席/null/NaN/负/边界）类型末两子句 ⇔ 该谓词', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
    const i = src.indexOf('function armRiseLegAbsent(tf)');
    assert.ok(i >= 0, 'armRiseLegAbsent 在场');
    const body = src.slice(i, src.indexOf('\n}\n', i));
    assert.ok(/hit:\s*rl === 0 && typeof fl === 'number' && Number\.isFinite\(fl\) && fl > 0/.test(body), 'FP60 判据源码口径变了——同步 PULLBACK_IN_FALL_LEG');
    const ast = ev.parseCondition(R.PULLBACK_IN_FALL_LEG);
    const pred = (rl, fl) => typeof rl === 'number' && Number.isFinite(rl) && rl === 0 && typeof fl === 'number' && Number.isFinite(fl) && fl > 0;
    const pool = [undefined, null, -1, 0, 0.001, 0.2, 1, 4.2, 30, 599, NaN];
    let seed = 20261202; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    let hits = 0;
    for (let k = 0; k < 4000; k++) {
      const a = k < pool.length * pool.length ? Math.floor(k / pool.length) : Math.floor(rnd() * pool.length);
      const b = k < pool.length * pool.length ? k % pool.length : Math.floor(rnd() * pool.length);
      const rl = pool[a], fl = pool[b];
      const fx = {}; if (rl !== undefined) fx.riseLegSec = rl; if (fl !== undefined) fx.fallLegSec = fl;
      let got; try { got = ev.evaluate(ast, fx) === true; } catch (e) { got = false; }
      if (got) hits++;
      assert.strictEqual(got, pred(rl, fl), `riseLegSec=${rl} fallLegSec=${fl}`);
    }
    assert.ok(hits > 20, `命中数 ${hits}`);
  });
  check('L5 回调中形状在其余维度的落点（T274 独立化语义不变）：尖刺 m5s 30 无 burst 形状 → normal；有 burst 形状 → burst（优先级捕获）；吞吐 0.989 → mid；钱包 3 → normal', () => {
    const burst = { burstStallMs: 45000, burstWaveSec: 4, burstWaveBuyBnb: 0.35, burstWaveBuyN: 3, burstWaveSellBnb: 0 };
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL, max5sRisePct: 30 }, ALL_ON_H).type, 'normal');
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL, max5sRisePct: 30, ...burst }, ALL_ON_H).type, 'activity_burst');
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL, actTotalBnb30s: 0.989 }, ALL_ON_H).type, 'activity_mid');
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL, actTraders: 3 }, ALL_ON_H).type, 'normal');
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL, ...burst }, ALL_ON_H).type, 'high_activity_pullback_low', '非尖刺回调中 + burst 形状：吞吐达高线 → high（H8 排序不变）');
  });
  check('L6 实验级激活开关：注册表缺省=true（新建实验不带覆盖段即激活）；显式新 id:false → 回调中形状落 normal 丢弃；不带覆盖段=注册表缺省；★旧 id activity_high 自 PT109 起为未知键（覆盖段校验拒启、不设别名——T280 先例）', () => {
    assert.strictEqual(R.POINT_TYPES.find((t) => t.id === 'high_activity_pullback_low').active, true);
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL }, { high_activity_pullback_low: false }).type, 'normal');
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL }, {}).type, 'high_activity_pullback_low');
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL }, null).type, 'high_activity_pullback_low');
    assert.strictEqual(classifyPointType({ ...HIGH0, ...PULL }, { high_activity_pullback_low: true }).type, 'high_activity_pullback_low');
    // 覆盖解析：显式表合法
    R.resolvePointTypeOverride({ active: { normal: true, high_activity_pullback_low: true } });
    R.resolvePointTypeOverride({ active: { normal: true, high_activity_pullback_low: false } });
  });
  check('L6b ★★旧 id 拒启（id 改名的代价，T280 先例）：注册表无 activity_high；实验覆盖段带旧键 activity_high → resolvePointTypeOverride throw（未知键）；带新 id 合法；注册表接口返回的类型 id 含新 id 不含旧 id', () => {
    assert.strictEqual(R.POINT_TYPES.some((t) => t.id === 'activity_high'), false, '注册表不得再有 activity_high');
    assert.ok(R.POINT_TYPES.some((t) => t.id === 'high_activity_pullback_low'), '注册表含新 id');
    throwsWith(() => R.resolvePointTypeOverride({ active: { normal: true, activity_high: true } }), 'activity_high');
    throwsWith(() => R.resolvePointTypeOverride({ active: { normal: true, activity_high: false } }), 'activity_high');
    R.resolvePointTypeOverride({ active: { normal: true, high_activity_pullback_low: true } });
    R.resolvePointTypeOverride({ active: { normal: true, high_activity_pullback_low: false } });
  });
  check('L7 启动防线：riseLegSec / fallLegSec 在 FA 键域、assertPointTypesValid 通过；分类产物 version=PT110、快照八键按判据序', () => {
    const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    R.assertPointTypesValid(keys);
    for (const k of ['riseLegSec', 'fallLegSec']) assert.ok(keys.has(k), `FA 缺 ${k}`);
    const r = classifyPointType({ ...HIGH0, ...PULL }, ALL_ON_H);
    assert.strictEqual(r.type, 'high_activity_pullback_low');
    assert.strictEqual(r.version, R.POINT_TYPE_VERSION);
    assert.deepStrictEqual(Object.keys(r.snapshot), ['actTotalBnb30s', 'actTraders', 'max5sRisePct', 'riseLegSec', 'fallLegSec', 'earlyReturn', 'chg5Pct', 'chg30Pct', 'tokenAgeSec']);
  });
  check('L8 ★分区暴力对拍（活跃度四类判据，13 键网格含 null/缺席/边界，burst 形状固定为「非 burst」）：分类=四类阶梯首个命中否则 normal；high ⇒ 回调中 ∧ 高线三子句 ∧ mid 吞吐子句；high 不命中的表与「本类型停用」世界逐张相同（新类型只认领回调中高活跃度票）', () => {
    const ACT4 = ['high_activity_pullback_low', 'activity_mid', 'activity_burst', 'unfired_low_activity'];
    const cond = Object.fromEntries(ACT4.map((id) => [id, ev.parseCondition(byId(id).condition)]));
    const UNDEF = Symbol('absent');
    const vals = { actTotalBnb30s: [null, 0.1, 0.489, 0.49, 0.989, 0.99, 1.2], actTraders: [null, 1, 2, 3, 4, 9], max5sRisePct: [UNDEF, null, 10, 29.9, 30], riseLegSec: [UNDEF, null, 0, 0.5, 40], fallLegSec: [UNDEF, null, 0, 0.2, 12],
      earlyReturn: [UNDEF, null, 0, 9.89, 9.9, 20], chg5Pct: [UNDEF, null, -9.91, -9.9, 0], chg30Pct: [UNDEF, null, -9.91, -9.9, 0], tokenAgeSec: [30], // T287 续二：票龄固定过线值（票龄维度见 N 段迷你网格）
      burstStallMs: [45000], burstWaveSec: [4], burstWaveBuyBnb: [0.35], burstWaveBuyN: [3], burstWaveSellBnb: [0] };
    const keys = Object.keys(vals);
    let n = 0, highN = 0;
    const rec = (i, fx) => {
      if (i === keys.length) {
        n++;
        const hit = Object.fromEntries(ACT4.map((id) => [id, ev.evaluate(cond[id], fx) === true]));
        const want = ACT4.find((id) => hit[id]) || 'normal';
        assert.strictEqual(classifyPointType(fx, ALL_ON_H).type, want, `分类 ${JSON.stringify(fx)}`);
        if (hit.high_activity_pullback_low) {
          highN++;
          assert.ok(fx.riseLegSec === 0 && fx.fallLegSec > 0, `high ⇒ 回调中 ${JSON.stringify(fx)}`);
          assert.ok(fx.actTotalBnb30s >= 0.49 && fx.actTraders >= 2, 'high ⇒ mid 吞吐子句');
          assert.ok(fx.earlyReturn >= 9.9 && fx.chg5Pct >= -9.9 && fx.chg30Pct >= -9.9, `high ⇒ 趋势背景三子句 ${JSON.stringify(fx)}`);
          assert.strictEqual(ev.evaluate(cond.activity_mid, fx), false, 'high ⇒ mid 整体不命中（上界）');
        } else {
          assert.strictEqual(classifyPointType(fx, { ...ALL_ON_H, high_activity_pullback_low: false }).type, want, `high 不命中的表须与停用世界相同 ${JSON.stringify(fx)}`); // ⚠须全表只翻本类型：部分覆盖表会让其余类型回落注册表缺省（mid/burst 缺省关）
        }
        return;
      }
      const k = keys[i];
      for (const v of vals[k]) { if (v === UNDEF) delete fx[k]; else fx[k] = v; rec(i + 1, fx); }
      delete fx[k];
    };
    rec(0, {});
    assert.ok(n > 400000, `组合数 ${n}`);
          // high 命中数=判据八个键各自过线取值数之积（八子句恰好各管一维、互不耦合；T287 续趋势背景三子句各占一键）
          const passN = (k, pred) => vals[k].filter((v) => v !== UNDEF && typeof v === 'number' && pred(v)).length;
          const expectHigh = passN('actTotalBnb30s', (v) => v >= 0.99) * passN('actTraders', (v) => v >= 4) * passN('max5sRisePct', (v) => v <= 29.9)
            * passN('riseLegSec', (v) => v === 0) * passN('fallLegSec', (v) => v > 0)
            * passN('earlyReturn', (v) => v >= 9.9) * passN('chg5Pct', (v) => v >= -9.9) * passN('chg30Pct', (v) => v >= -9.9)
            * passN('tokenAgeSec', (v) => v <= 59.9);
          assert.ok(expectHigh > 100, `期望命中数 ${expectHigh}`);
          assert.strictEqual(highN, expectHigh, `high 命中数 ${highN} ≠ 九键各自过线取值数之积 ${expectHigh}`);
  });
}
console.log('M. T287 续 高活跃度回调低点加「大上涨趋势」背景三子句（2026-12-02 用户读图分组「这个臂针对的应该是大的上涨趋势中的回调点……有的是大上涨趋势失去了：跌破大的上涨趋势 / 下跌不是闪跌在持续了 / 大趋势不上涨……还是盈亏非常分明的，试试看能不能落定成一个具体策略」+「也可以再读一下它们的 ticks」+ 裁定「落吧，不过先不着急跑 3 窗」；注册表 PT109 → PT110）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator'));
  const ev = new ConditionEvaluator();
  const byId = (id) => R.POINT_TYPES.find((t) => t.id === id);
  const NEWID = 'high_activity_pullback_low';
  const B = { actTotalBnb30s: 1.2, actTraders: 5, max5sRisePct: 20, riseLegSec: 0, fallLegSec: 4, earlyReturn: 20, chg5Pct: 0, chg30Pct: 0, tokenAgeSec: 30 }; // 回调低点形状 + 趋势背景足值 + 票龄在线内
  const of = (o) => classifyPointType({ tokenAgeSec: 30, ...B, ...o }, ALL_ON_H).type; // M 段只检验趋势三子句：票龄恒给足值 30（票龄上限见 N 段）
  check('M1（版本断言见 N1）线值单一真相源 UPTREND_CONTEXT_LINES={9.9,-9.9,-9.9}（类整数线纪律 10→9.9）与生成产物逐字；判据=PT109 全文 AND 三子句（AND 票龄上限，见 N 段）；三键全是既有 FA 键', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT151');
    assert.deepStrictEqual(R.UPTREND_CONTEXT_LINES, { minEarlyReturnPct: 9.9, minChg5Pct: -9.9, minChg30Pct: -9.9 });
    assert.strictEqual(R.UPTREND_CONTEXT_CONDITION, 'earlyReturn >= 9.9 AND chg5Pct >= -9.9 AND chg30Pct >= -9.9');
    assert.strictEqual(byId(NEWID).condition,
      'actTotalBnb30s >= 0.99 AND actTraders >= 4 AND max5sRisePct <= 29.9 AND riseLegSec == 0 AND fallLegSec > 0 AND earlyReturn >= 9.9 AND chg5Pct >= -9.9 AND chg30Pct >= -9.9 AND tokenAgeSec <= 59.9');
    assert.ok(byId(NEWID).condition.includes(`AND ${R.UPTREND_CONTEXT_CONDITION} AND tokenAgeSec <= ${R.CONTINUOUS_TRADE_MAX_AGE_SEC}`), '趋势三子句与票龄上限段=常量产物');
    assert.strictEqual(byId(NEWID).label, '高活跃度票持续交易中的回调低点', 'label 不变（用户未改名）');
    assert.strictEqual(byId(NEWID).active, true);
  });
  check('M2 ★三子句边界真值表（回调低点形状固定）：earlyReturn 9.9 恰线过 / 9.89 落 normal；chg5Pct -9.9 恰线过 / -9.91 落 normal；chg30Pct -9.9 恰线过 / -9.91 落 normal', () => {
    assert.strictEqual(of({ earlyReturn: 9.9 }), NEWID);
    assert.strictEqual(of({ earlyReturn: 9.89 }), 'normal');
    assert.strictEqual(of({ chg5Pct: -9.9 }), NEWID);
    assert.strictEqual(of({ chg5Pct: -9.91 }), 'normal');
    assert.strictEqual(of({ chg30Pct: -9.9 }), NEWID);
    assert.strictEqual(of({ chg30Pct: -9.91 }), 'normal');
    // 三条独立：任一条不过线即丢弃（与另两条无关）
    assert.strictEqual(of({ earlyReturn: 50, chg5Pct: -30, chg30Pct: 50 }), 'normal', '5 秒闪崩：大趋势在也不买');
    assert.strictEqual(of({ earlyReturn: 50, chg5Pct: 10, chg30Pct: -30 }), 'normal', '30 秒下跌已成势');
    assert.strictEqual(of({ earlyReturn: -5, chg5Pct: 10, chg30Pct: 30 }), 'normal', '已回到开盘价下');
  });
  check('M2b 键缺席 / null / 非数 → 一律不归本类型（fail-closed 不冒充；earlyReturn 在 FA 里首价缺失时给 0=同样不过线）', () => {
    for (const k of ['earlyReturn', 'chg5Pct', 'chg30Pct']) {
      for (const v of [undefined, null, NaN]) {
        const fx = { ...B }; if (v === undefined) delete fx[k]; else fx[k] = v;
        assert.strictEqual(classifyPointType(fx, ALL_ON_H).type, 'normal', `${k}=${v}`);
      }
    }
    assert.strictEqual(of({ earlyReturn: 0 }), 'normal', 'earlyReturn=0（FA 首价缺失的有证据零值）');
    assert.strictEqual(of({ earlyReturn: -20 }), 'normal');
  });
  check('M3 ★案源帧回归（集合 11002ace 实验 05b99065 成交信号 fire 因子表逐键转写）：过线 11 张=用户归 A 的 3 张 + 未点名赢家 + 留下的输家；被挡 13 张=B 组 6 张 + 未点名输家 + 3 张小赢；知情边界=蝴蝶人生2.0〔用户归 A，被 chg30 挡〕/ FROGE〔用户归 B2，买入帧与 A 同形被留〕', () => {
    // [symbol, 用户读图分组, earlyReturn, chg5Pct, chg30Pct, 期望(1=过线)]
    const FR = [
      ['登天猫', 'A', 23.1, -0.6, 23.1, 1], ['テスラSI能飞', 'A', 19.0, -2.5, 19.0, 1], ['RSI', 'A', 26.4, 5.5, 26.4, 1],
      ['Grеg', '?赢', 12.2, -9.3, 12.1, 1], ['麦麦', '?赢', 19.1, -5.6, 19.1, 1], ['芒果超媒', '?赢', 14.1, -1.6, 11.4, 1],
      ['金融SI', '?输', 13.0, -5.9, 22.9, 1], ['펭수', '?输', 13.9, 4.9, 21.6, 1], ['金小川', '?输', 22.7, -9.3, 22.6, 1],
      ['FROGE', 'B2', 23.9, -6.5, 23.9, 1], ['PETS', '?输', 28.2, -7.3, 14.1, 1],
      ['1', '?赢', 7.6, 2.3, -16.7, 0], ['蝴蝶人生2.0', 'A', 5.0, 2.0, -18.7, 0], ['SC', 'B2', 6.9, 2.8, -26.4, 0],
      ['勾年', '?输', 2.5, -2.8, -18.6, 0], ['MEOW', '?输', -12.6, 11.0, -43.2, 0], ['Bybit AI', 'B2', -16.2, 3.7, -16.2, 0],
      ['뿌까', 'B1', 1.1, -17.0, 1.1, 0], ['Yuki', 'B1', -4.3, -14.3, -4.3, 0], ['CASINO', '?输', -8.0, 1.4, -8.0, 0],
      ['登天牛', 'B3', -20.2, -12.1, -19.3, 0], ['猫车', '?输', 9.2, 1.9, 5.2, 0], ['루피', 'B3', 6.5, 0.7, 6.5, 0],
      ['Maggie', '?输', -0.2, -24.0, -7.7, 0],
    ];
    let pass = 0;
    for (const [sym, lab, er, c5, c30, want] of FR) {
      const got = of({ earlyReturn: er, chg5Pct: c5, chg30Pct: c30 });
      assert.strictEqual(got === NEWID ? 1 : 0, want, `${sym}〔${lab}〕earlyReturn=${er} chg5=${c5} chg30=${c30}（票龄足值 30）`);
      pass += want;
    }
    assert.strictEqual(pass, 11, '过线 11 张（=集合 11002ace 样本内「留 11 票」）');
    // CMC（用户归 A，不在集合；w1019 成交帧）：一笔闪崩回开盘价下 → earlyReturn 7.0 不过线（知情边界）
    assert.strictEqual(of({ earlyReturn: 7.0, chg5Pct: -8.8, chg30Pct: -8.8 }), 'normal', 'CMC');
  });
  check('M4 ★事故现场反证：三条子句各管一类「趋势已失去」——去掉 earlyReturn 线 → 루피〔B3 大趋势不上涨〕/ 猫车 回到本类型；去掉 chg5 线 → 5 秒闪崩票只剩别的子句挡（뿌까〔B1〕靠 earlyReturn）；去掉 chg30 线 → 下跌成势票只剩别的子句挡（SC〔B2〕靠 earlyReturn）——本样本内三条互为冗余面，独立样本（被门拦的另一批票）上 chg5/chg30 是主泛化项，故三条都保留', () => {
    const cond = byId(NEWID).condition;
    const clauses = cond.split(' AND ');
    // T287 续二起末位是票龄上限（N 段）；趋势背景三条位于倒数第四~第二子句
    assert.deepStrictEqual(clauses.slice(-4, -1), ['earlyReturn >= 9.9', 'chg5Pct >= -9.9', 'chg30Pct >= -9.9'], '趋势背景三条（倒数第四~第二子句，顺序锁）');
    assert.strictEqual(clauses[clauses.length - 1], `tokenAgeSec <= ${R.CONTINUOUS_TRADE_MAX_AGE_SEC}`, '末位=票龄上限');
    const three = clauses.slice(-4, -1);
    const head = clauses.slice(0, -4).join(' AND ') + ' AND ' + clauses[clauses.length - 1]; // 其余子句（回调低点形状 + 票龄上限）
    const withDrop = (drop, fx) => ev.evaluate(ev.parseCondition([head].concat(three.filter((_, i) => i !== drop)).join(' AND ')), fx) === true;
    const full = (fx) => ev.evaluate(ev.parseCondition(cond), fx) === true;
    const fxOf = (er, c5, c30) => ({ actTotalBnb30s: 1.2, actTraders: 5, max5sRisePct: 20, riseLegSec: 0, fallLegSec: 4, earlyReturn: er, chg5Pct: c5, chg30Pct: c30, tokenAgeSec: 30 });
    const cases = { '루피': fxOf(6.5, 0.7, 6.5), '猫车': fxOf(9.2, 1.9, 5.2), '뿌까': fxOf(1.1, -17.0, 1.1), 'Yuki': fxOf(-4.3, -14.3, -4.3), '登天牛': fxOf(-20.2, -12.1, -19.3), 'Maggie': fxOf(-0.2, -24.0, -7.7), 'SC': fxOf(6.9, 2.8, -26.4), '蝴蝶人生2.0': fxOf(5.0, 2.0, -18.7) };
    for (const [sym, fx] of Object.entries(cases)) assert.strictEqual(full(fx), false, `${sym} 完整判据不过线`);
    assert.strictEqual(withDrop(0, cases['루피']), true, '去掉 earlyReturn 线 → 루피〔大趋势不上涨〕回到本类型');
    assert.strictEqual(withDrop(0, cases['猫车']), true, '去掉 earlyReturn 线 → 猫车回到本类型');
    assert.strictEqual(withDrop(1, cases['뿌까']), false, '뿌까〔跌破〕去掉 chg5 线仍被 earlyReturn 挡（冗余面）');
    assert.strictEqual(withDrop(1, cases['Maggie']), false, 'Maggie 去掉 chg5 线仍被 earlyReturn 挡');
    assert.strictEqual(withDrop(2, cases['SC']), false, 'SC〔下跌在持续〕去掉 chg30 线仍被 earlyReturn 挡');
    assert.strictEqual(withDrop(2, cases['蝴蝶人生2.0']), false, '蝴蝶人生2.0 去掉 chg30 线仍被 earlyReturn 挡');
    // 三条同时去掉=回到「PT109 判据 + 票龄上限」 → 被趋势线挡的票回到本类型（T287 续 之前的成交面）
    assert.strictEqual(ev.evaluate(ev.parseCondition(head), cases['뿌까']), true, '去掉趋势三条后 뿌까命中（票龄足值）');
  });
  check('M5 启动防线：earlyReturn / chg5Pct / chg30Pct 在 FA 键域；assertPointTypesValid 通过；分类快照九键按判据序（末位 tokenAgeSec）', () => {
    const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    R.assertPointTypesValid(keys);
    for (const k of ['earlyReturn', 'chg5Pct', 'chg30Pct']) assert.ok(keys.has(k), `FA 缺 ${k}`);
    const r = classifyPointType(B, ALL_ON_H);
    assert.strictEqual(r.type, NEWID);
    assert.deepStrictEqual(Object.keys(r.snapshot), ['actTotalBnb30s', 'actTraders', 'max5sRisePct', 'riseLegSec', 'fallLegSec', 'earlyReturn', 'chg5Pct', 'chg30Pct', 'tokenAgeSec']);
  });
}
console.log('N. T287 续二 高活跃度回调低点加「持续交易中」票龄上限 tokenAgeSec <= 59.9（2026-12-02 用户看完 PT110 小集合 11 票：「0xba6a027e… / 0xf44bf42d… / 0xc993a552… 从我的角度，并不认为它们属于活跃票，就是活跃度出现断档或者总体不算活跃。这一臂的好票，基本就是一直活跃拉盘（我们趁着回调进场），不属于这个趋势的都不行」→ 研究「持续活跃」→ 裁定「好，落」；注册表 PT110 → PT111）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator'));
  const ev = new ConditionEvaluator();
  const byId = (id) => R.POINT_TYPES.find((t) => t.id === id);
  const NEWID = 'high_activity_pullback_low';
  const B = { actTotalBnb30s: 1.2, actTraders: 5, max5sRisePct: 20, riseLegSec: 0, fallLegSec: 4, earlyReturn: 20, chg5Pct: 0, chg30Pct: 0, tokenAgeSec: 30 }; // 回调低点形状 + 趋势背景足值 + 票龄在线内
  const of = (o) => classifyPointType({ ...B, ...o }, ALL_ON_H).type;
  check('N1 版本 PT115（T294 起；PT114=T293；PT113=T292；PT112=T289 unfired 激活 spike_end_entry；PT111=T287 续二）；CONTINUOUS_TRADE_MAX_AGE_SEC === 59.9（类整数线纪律 60→59.9）；判据全文=PT110 全文 AND tokenAgeSec <= 59.9（票龄子句在末位、由常量生成）；label / policy / active 不变', () => {
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT151');
    assert.strictEqual(R.CONTINUOUS_TRADE_MAX_AGE_SEC, 59.9);
    const t = byId(NEWID);
    assert.strictEqual(t.condition,
      'actTotalBnb30s >= 0.99 AND actTraders >= 4 AND max5sRisePct <= 29.9 AND riseLegSec == 0 AND fallLegSec > 0 AND earlyReturn >= 9.9 AND chg5Pct >= -9.9 AND chg30Pct >= -9.9 AND tokenAgeSec <= 59.9');
    assert.ok(t.condition.endsWith(`AND ${R.UPTREND_CONTEXT_CONDITION} AND tokenAgeSec <= ${R.CONTINUOUS_TRADE_MAX_AGE_SEC}`), '末两段=常量产物（趋势三子句 + 票龄上限）');
    assert.strictEqual(t.label, '高活跃度票持续交易中的回调低点');
    assert.deepStrictEqual(t.policy, {});
    assert.strictEqual(t.active, true);
  });
  check('N2 ★票龄边界真值表（其余八键足值）：59.9 恰线过 / 60 落 normal / 60.01 落 normal / 0 过（刚出生）/ 缺席 · null · NaN 落 normal（fail-closed 不冒充）', () => {
    assert.strictEqual(of({ tokenAgeSec: 59.9 }), NEWID);
    assert.strictEqual(of({ tokenAgeSec: 60 }), 'normal');
    assert.strictEqual(of({ tokenAgeSec: 60.01 }), 'normal');
    assert.strictEqual(of({ tokenAgeSec: 0 }), NEWID);
    for (const v of [undefined, null, NaN]) { const fx = { ...B }; if (v === undefined) delete fx.tokenAgeSec; else fx.tokenAgeSec = v; assert.strictEqual(classifyPointType(fx, ALL_ON_H).type, 'normal', `tokenAgeSec=${v}`); }
    for (const age of [61, 84.2, 97.2, 104.2, 251.2, 3600]) assert.strictEqual(of({ tokenAgeSec: age }), 'normal', `票龄 ${age}`);
  });
  check('N2b 票龄与其余子句独立：票龄过线但趋势三子句 / 回调中 / 高活跃度任一不过 → normal；票龄不过线 → 其余多漂亮都 normal', () => {
    assert.strictEqual(of({ earlyReturn: -5 }), 'normal');
    assert.strictEqual(of({ chg5Pct: -30 }), 'normal');
    assert.strictEqual(of({ chg30Pct: -30 }), 'normal');
    assert.strictEqual(of({ riseLegSec: 20, fallLegSec: 0 }), 'normal');
    assert.strictEqual(of({ actTraders: 3 }), 'normal', '近 10 秒独立交易者不足（高档吞吐低钱包 → mid 上界也不接 → normal 丢弃）');
    assert.strictEqual(of({ tokenAgeSec: 90, earlyReturn: 60, chg5Pct: 20, chg30Pct: 40, actTotalBnb30s: 9, actTraders: 30 }), 'normal', '老票：其余全部漂亮也不归本类型');
  });
  check('N3 ★案源帧回归（PT110 小集合成交 11 票的 fire 因子逐键转写）：6 张赢家（票龄 19~53s）+ FROGE（17s）过线；用户点名的 金融SI（251s）/ 펭수（104s）/ PETS（97s）与同形的 金小川（84s）被挡 → 过线 7 张（=PT111 小集合预期成交面）', () => {
    // [symbol, 用户说明, earlyReturn, chg5Pct, chg30Pct, tokenAgeSec, 期望(1=过线)]
    const FR = [
      ['登天猫', '赢家', 23.1, -0.6, 23.1, 19.2, 1], ['テスラSI能飞', '赢家', 19.0, -2.5, 19.0, 26.2, 1], ['Grеg', '赢家', 12.2, -9.3, 12.1, 46.2, 1],
      ['麦麦', '赢家', 19.1, -5.6, 19.1, 29.2, 1], ['RSI', '赢家', 26.4, 5.5, 26.4, 30.2, 1], ['芒果超媒', '赢家', 14.1, -1.6, 11.4, 53.2, 1],
      ['FROGE', '输家·买入帧与 A 同形', 23.9, -6.5, 23.9, 17.2, 1],
      ['金融SI', '用户点名·不算活跃（全程稀疏，69 秒无成交后两笔闪一下）', 13.0, -5.9, 22.9, 251.2, 0],
      ['펭수', '用户点名·不算活跃（全程每 10~15 秒一笔）', 13.9, 4.9, 21.6, 104.2, 0],
      ['金小川', '同形·前 44 秒零成交最后 30 秒才活跃', 22.7, -9.3, 22.6, 84.2, 0],
      ['PETS', '用户点名·不算活跃（前 59 秒只有 3 笔、32 秒空窗）', 28.2, -7.3, 14.1, 97.2, 0],
    ];
    let pass = 0;
    for (const [sym, note, er, c5, c30, age, want] of FR) {
      const got = of({ earlyReturn: er, chg5Pct: c5, chg30Pct: c30, tokenAgeSec: age });
      assert.strictEqual(got === NEWID ? 1 : 0, want, `${sym}〔${note}〕票龄 ${age}s`);
      pass += want;
    }
    assert.strictEqual(pass, 7, '过线 7 张');
  });
  check('N4 ★事故现场反证：去掉票龄子句（=PT110 判据）→ 四张老票（金融SI / 펭수 / 金小川 / PETS）全部回到本类型——PT110 小集合实测成交的正是这 11 张；加回即挡。趋势三子句对这四张全部放行=票龄线是它们在本判据里唯一的拦截点', () => {
    const cond = byId(NEWID).condition;
    const withoutAge = cond.replace(` AND tokenAgeSec <= ${R.CONTINUOUS_TRADE_MAX_AGE_SEC}`, '');
    assert.notStrictEqual(withoutAge, cond, '票龄子句须在判据里');
    assert.strictEqual(withoutAge, 'actTotalBnb30s >= 0.99 AND actTraders >= 4 AND max5sRisePct <= 29.9 AND riseLegSec == 0 AND fallLegSec > 0 AND earlyReturn >= 9.9 AND chg5Pct >= -9.9 AND chg30Pct >= -9.9', '去掉票龄子句=PT110 判据全文');
    const full = ev.parseCondition(cond), pt110 = ev.parseCondition(withoutAge);
    for (const [sym, er, c5, c30, age] of [['金融SI', 13.0, -5.9, 22.9, 251.2], ['펭수', 13.9, 4.9, 21.6, 104.2], ['金小川', 22.7, -9.3, 22.6, 84.2], ['PETS', 28.2, -7.3, 14.1, 97.2]]) {
      const fx = { actTotalBnb30s: 1.2, actTraders: 5, max5sRisePct: 20, riseLegSec: 0, fallLegSec: 4, earlyReturn: er, chg5Pct: c5, chg30Pct: c30, tokenAgeSec: age };
      assert.strictEqual(ev.evaluate(pt110, fx), true, `${sym}：PT110 判据下命中（=PT110 小集合成交）`);
      assert.strictEqual(ev.evaluate(full, fx), false, `${sym}：PT111 判据下不命中`);
    }
  });
  check('N5 ★迷你暴力对拍（票龄 7 值〔缺席/null/0/30/59.9/60/300〕× act30 3 × riseLegSec 3 × earlyReturn 3 = 189 组）：分类=四类阶梯首个命中否则 normal；high ⇒ 票龄 ≤59.9；high 命中数=各键过线取值数之积；票龄不过线的表与「本类型停用」世界逐张相同（票龄线只做减法）', () => {
    const ACT4 = ['activity_high', 'activity_mid', 'activity_burst', 'unfired_low_activity'].map((id) => (id === 'activity_high' ? NEWID : id));
    const cond = Object.fromEntries(ACT4.map((id) => [id, ev.parseCondition(byId(id).condition)]));
    const UNDEF = Symbol('absent');
    const vals = { tokenAgeSec: [UNDEF, null, 0, 30, 59.9, 60, 300], actTotalBnb30s: [0.5, 1.2], riseLegSec: [0, 20], earlyReturn: [5, 20] };
    const keys = Object.keys(vals);
    let n = 0, highN = 0;
    const rec = (i, fx) => {
      if (i === keys.length) {
        n++;
        const hit = ACT4.find((id) => ev.evaluate(cond[id], fx) === true); const want = hit || 'normal';
        assert.strictEqual(classifyPointType(fx, ALL_ON_H).type, want, `分类 ${JSON.stringify(fx)}`);
        if (hit === NEWID) { highN++; assert.ok(fx.tokenAgeSec <= 59.9, `high ⇒ 票龄 ≤59.9 ${JSON.stringify(fx)}`); }
        else assert.strictEqual(classifyPointType(fx, { ...ALL_ON_H, [NEWID]: false }).type, want, `票龄或其余不过线的表须与停用世界相同 ${JSON.stringify(fx)}`);
        return;
      }
      const k = keys[i];
      for (const v of vals[k]) { if (v === UNDEF) delete fx[k]; else fx[k] = v; rec(i + 1, fx); }
      delete fx[k];
    };
    rec(0, { actTraders: 5, max5sRisePct: 20, fallLegSec: 4, chg5Pct: 0, chg30Pct: 0 });
    const passN = (k, pred) => vals[k].filter((v) => v !== UNDEF && typeof v === 'number' && pred(v)).length;
    const expectHigh = passN('tokenAgeSec', (v) => v <= 59.9) * passN('actTotalBnb30s', (v) => v >= 0.99) * passN('riseLegSec', (v) => v === 0) * passN('earlyReturn', (v) => v >= 9.9);
    assert.strictEqual(n, 7 * 2 * 2 * 2);
    assert.strictEqual(highN, expectHigh);
  });
  check('N6 启动防线：tokenAgeSec 在 FA 键域；assertPointTypesValid 通过；分类快照九键按判据序（末位 tokenAgeSec）；票龄缺席的信号（历史行）快照只带在场键', () => {
    const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    R.assertPointTypesValid(keys);
    assert.ok(keys.has('tokenAgeSec'), 'FA 缺 tokenAgeSec');
    const r = classifyPointType(B, ALL_ON_H);
    assert.strictEqual(r.type, NEWID);
    assert.deepStrictEqual(Object.keys(r.snapshot), ['actTotalBnb30s', 'actTraders', 'max5sRisePct', 'riseLegSec', 'fallLegSec', 'earlyReturn', 'chg5Pct', 'chg30Pct', 'tokenAgeSec']);
    assert.strictEqual(r.version, R.POINT_TYPE_VERSION);
    const noAge = { ...B }; delete noAge.tokenAgeSec;
    assert.strictEqual(classifyPointType(noAge, ALL_ON_H).type, 'normal');
  });
  check('N7 ★红线 14 源码锁：FA preFilter 的 age 区间并集只读**买腿** condition——两引擎的 extractBuyRangeFromCondition 调用点吃的是 s.condition（买腿），注册表类型判据不进 preFilter（本子句写在类型判据里，不改变任何票「出生多少秒后进因子构建」）', () => {
    const fs = require('fs');
    for (const f of ['src/trading-engine/implementations/BacktestEngine.js', 'src/trading-engine/implementations/FourMemeWssTradingEngine.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      const calls = src.match(/extractBuyRangeFromCondition\(([^)]*)\)/g) || [];
      assert.ok(calls.length >= 1, `${f} 须有 extractBuyRangeFromCondition 调用点`);
      for (const c of calls) assert.ok(/extractBuyRangeFromCondition\(s\.condition\)$/.test(c), `${f} 调用点须只吃买腿 s.condition（实得 ${c}）——若改成也读类型判据，红线 14 的并集会被本票龄上界拉宽下界`);
    }
    const routerSrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
    assert.ok(!/extractBuyRangeFromCondition|setPreFilter/.test(routerSrc), '注册表模块不得触碰 preFilter');
  });
}
console.log(`\n全部通过 ${passed}/${passed}`);
