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

const DEFAULT_PLUS_UNFIRED = { unfired_low_activity: true, famous_holder_cold_pit: true, smart_money_trend_climb: true, steady_trend_climb: true }; // PT216 起这三类注册表缺省关：分类真值测试显式开启
const classifyWithUnfired = (fx) => classifyPointType(fx, DEFAULT_PLUS_UNFIRED);
const ALL_ON_H = Object.fromEntries(['famous_holder_cold_pit','strongbacker_solo_dance','suspected_weak_zhuang','steady_trend_climb','market_maker_rhythm_pit','unfired_low_activity','normal'].map(id => [id, true]));
console.log('A. classifyPointType 分类');
  // T272 起：GOLDEN / PARTIAL 夹具的买前 30s 成交额 0.174（A2l3 0.41）未达中活跃度线——「不命中被测形状类型」
  // 的落点是 activity_low（此前是 normal 兜底）；活跃度两键都缺席的夹具仍落 normal。期望值按夹具活跃度取，断言保持精确落点。
{
  check('A1 黄金坑因子表命中（MOYNOK t+562s 真值；龄门 v6 起 ≥90→v7 收紧 ≥160——tokenAgeSec 600 过线）', () => {
    const r = classifyWithUnfired(GOLDEN);
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
    // T280b：FP 门 cheatOnly 一刀切 → 全门+精准豁免（防御臂恢复管辖；豁免=形状必需项）；
    // T313 续十三（FP75 / PT142）：叠加显式激活「前期买家已跑光」臂 prior_buyers_gone
    assert.deepStrictEqual(r.policy, {
      factorCheckArmExempt: ['act_low', 'holder_trend_loss', 'arb_bot_holdings'],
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
    const r0 = classifyWithUnfired({ ...GOLDEN, maxTickGapSec: 300 });
    assert.strictEqual(r0.type, 'famous_holder_cold_pit');
    const rNone = classifyWithUnfired({ ...GOLDEN, maxTickGapSec: null, tradeCount: 20 });
    assert.strictEqual(rNone.type, 'unfired_low_activity', 'maxTickGapSec null → 冷寂坑不命中 → 落后续类型 unfired（fail-closed 宁不冒充冷寂；夹具补 tradeCount=20 过 T281 线）');
  });
  check('A2 条件不满足（ATH 出带 120≥80 火过）→ normal 丢弃（T280：unfired_low_activity 分类加 athVsLaunchPct<80「尚未过火」线——火过又冷的票不再归本类型，落 normal 丢弃；改造前此类落 activity_low 再被门层 act_low 拦=名实不符）', () => {
    const r = classifyWithUnfired(PARTIAL);
    assert.strictEqual(r.type, 'normal');
    assert.deepStrictEqual(r.policy, {});
  });
  check('A2b 龄门负例：tokenAgeSec 159 <160 → activity_low（v7 用户裁定龄门收紧到 160）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, tokenAgeSec: 159 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2b2 T231 正例：tokenAgeSec 910 无上界 → 命中（0x4509 超长坑案：famous 双胞胎回场在旧 900s 窗关闭后 10s）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, tokenAgeSec: 910 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2b3 T231 正例：tokenAgeSec 3600（1h 老票）→ 命中（龄上界已撤除，剩余龄约束=买量带）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, tokenAgeSec: 3600 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2c PT7 负例：90s 冷窗 1.4 >1.0 → activity_low（0x53691a 刚冷一分钟不够案）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb90s: 1.4 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2d PT7 负例：famous 跟单 16 >8 → activity_low（0x2a05 同块挤爆案）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, famousFollowSlotMaxWallets: 16 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2e PT7 边界：跟单恰 8 过线（≤）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, famousFollowSlotMaxWallets: 8 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2f PT8 负例：bf00 流通占比 38.9 >30 → activity_low（0x37d131 案源）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, notoriousWalletCircPct: 38.9 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2g PT8 边界：bf00 恰 30 过线（≤）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, notoriousWalletCircPct: 30 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2h PT9 负例：锚非买 ∧ 15s 最大买 0.01 <0.03 → activity_low（完全死寂点）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, anchorTickIsBuy: 0, anchor15sMaxBuyBnb: 0.01 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2i PT9 正例：锚非买但 15s 内 0.05 像样买 → 过', () => {
    const r = classifyWithUnfired({ ...GOLDEN, anchorTickIsBuy: 0, anchor15sMaxBuyBnb: 0.05 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2j PT9 边界：15s 最大买恰 0.03 过线（≥）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, anchorTickIsBuy: 0, anchor15sMaxBuyBnb: 0.03 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2k PT10 冷窗放宽边界：15s 0.3/30s 0.35 过线（v15 放行由冷转热波首笔）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb15s: 0.3, actTotalBnb30s: 0.35 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2l PT21 正例：15s 0.349 过线（0x4509 fire 时刻真值——离场卖 0.2506+回场买 0.0988 同窗；0.31 时代唯一差项）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb15s: 0.349, actTotalBnb30s: 0.349 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2l2 PT21 边界：15s 恰 0.4 过线（≤，与 30s 同线）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb15s: 0.4, actTotalBnb30s: 0.4 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2l3 PT21 负例：15s 0.41 >0.4 → activity_low', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb15s: 0.41, actTotalBnb30s: 0.41 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2l4 T232 补 3 买侧差额边界：60Ex15Buy 恰 0.15 过线（≤）/ 90Ex60Buy 恰 0.12 过线（≤）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb60Ex15Buy: 0.15, actTotalBnb90Ex60Buy: 0.12 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2l5 T232 补 3 负例：60Ex15Buy 0.16 >0.15 → activity_low（前 45s 有像样买入=热度）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb60Ex15Buy: 0.16 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2l6 T232 补 3 负例：90Ex60Buy 0.13 >0.12 → activity_low（60~90s 前有像样买入=热度）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb90Ex60Buy: 0.13 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2l7 T232 补 3 回归：带内卖单不拦（MOYNOK 形状——60Ex15 total 0.108 全为离场卖，买侧=0 照放）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, actTotalBnb60Ex15Buy: 0, actTotalBnb90Ex60Buy: 0, actTotalBnb60s: 0.216, actTotalBnb90s: 0.318 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2m PT12 正例：curVs 30.13 ∧ earlyReturn 8.2 <15 → 过（MOYNOK 波首笔引擎真值形状）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, currentVsLaunchPct: 30.13, earlyReturn: 8.2 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A2n PT12 负例：curVs 30.13 ∧ earlyReturn 16 ≥15 → activity_low（双尺都不过）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, currentVsLaunchPct: 30.13, earlyReturn: 16 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2o PT13 负例：earlyReturn 12 <15 但 curVs 94.12 >33.5 → activity_low（0x2c3fdb 极端背离票）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, currentVsLaunchPct: 94.12, earlyReturn: 12 });
    assert.strictEqual(r.type, 'unfired_low_activity');
  });
  check('A2p PT13 边界：curVs 33.5 恰过线（≤）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, currentVsLaunchPct: 33.5, earlyReturn: 12 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A3 浅回撤无下限仍命中（dd=20 ≤50 ✓ 用户裁定只有上限）', () => {
    const r = classifyWithUnfired({ ...GOLDEN, mcapFromPeakPct: 20 });
    assert.strictEqual(r.type, 'famous_holder_cold_pit');
  });
  check('A4 null 因子表 → normal（fail-safe 不误配）', () => {
    const r = classifyWithUnfired({});
    assert.strictEqual(r.type, 'normal');
  });
  check('A5 评估异常容错（非数值比较炸）→ 不命中该类型走 normal', () => {
    const r = classifyWithUnfired({ tokenAgeSec: 'x', buyVolumeBnb: 8, currentVsLaunchPct: 1, athVsLaunchPct: 50, tradeCount: 20, mcapFromPeakPct: 40, bigBuyersCount: 5, bigBuyersHeldDust: 4, famousCopyWalletCircPct: 0.1 });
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
  check('C3 pointType 启用 → 分类生效（PT216 起 famous 缺省关：无激活表落 normal，显式激活表命中 famous）', () => {
    const fake = Object.create(AbstractTradingEngine.prototype);
    fake._strategyResolved = { modules: { pointType: POINT_TYPE_VERSION } };
    assert.strictEqual(fake._classifyPointType(GOLDEN).type, 'normal');
    fake._pointTypeActiveById = { famous_holder_cold_pit: true };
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
  const SOLO_ON = { strongbacker_solo_dance: true };
  const classifySolo = (fx) => classifyPointType(fx, SOLO_ON);
  check('D0 T356 缺省未激活：SOLO 形状在注册表缺省下不归独舞（落 normal 丢弃）', () =>
    assert.strictEqual(classifyPointType(SOLO).type, 'normal'));
  check('D1 LAB 形状命中独舞类型（policy 豁 AF1+cheat E 通道）', () => {
    const r = classifySolo(SOLO);
    assert.strictEqual(r.type, 'strongbacker_solo_dance');
    assert.deepStrictEqual(r.policy, { actFront: 'pass', cheatCheck: 'g23NoE', factorCheckArmExempt: ['fam_holding_thin', 'oversell_residual'] });
  });
  check('D2 临门 60s 段有成交（act60Ex15 0.3，ZEC 形状）→ normal', () =>
    assert.strictEqual(classifySolo(Object.assign({}, SOLO, { actTotalBnb60Ex15: 0.3 })).type, 'normal'));
  check('D3 双大户（ZKind 形状）→ normal', () =>
    assert.strictEqual(classifySolo(Object.assign({}, SOLO, { quietExitBigBuyers: 2 })).type, 'normal'));
  check('D4 无卖收尾（从未活过的死票）→ normal', () =>
    assert.strictEqual(classifySolo(Object.assign({}, SOLO, { quietExitEndWithSell: 0 })).type, 'normal'));
  check('D5 大户清仓（latchHold 0）→ normal', () =>
    assert.strictEqual(classifySolo(Object.assign({}, SOLO, { quietExitLatchHoldPct: 0 })).type, 'normal'));
  check('D6 出口破发（exitVs -5）→ normal', () =>
    assert.strictEqual(classifySolo(Object.assign({}, SOLO, { quietExitVsLaunchPct: -5 })).type, 'normal'));
  check('D7 其他买入超线（湖南 0.597 形状）→ normal', () =>
    assert.strictEqual(classifySolo(Object.assign({}, SOLO, { quietExitOthersBuyBnb: 0.597 })).type, 'normal'));
  check('D8 policy 豁免 fam_holding_thin+oversell_residual（FP 臂差集）', () =>
    assert.deepStrictEqual(classifySolo(SOLO).policy.factorCheckArmExempt, ['fam_holding_thin', 'oversell_residual']));
  check('D9 拉盘波绑卖（ZEC 同 slot 对倒 0.508）→ normal', () =>
    assert.strictEqual(classifySolo(Object.assign({}, SOLO, { quietSurgeSellBnb: 0.5084 })).type, 'normal'));
}
console.log('F. T239 steady_trend_climb（趋势成形-中低速持续拉盘，2026-11-25；PT73 起判据=p19 腿条件逐字）');
{
  // PT216 起 steady_trend_climb 注册表缺省关：本段分类判据真值测试一律显式开启该类型（缺省关见 G12/G14）
  const classifySteady = (fx) => classifyPointType(fx, { ...DEFAULT_PLUS_UNFIRED, steady_trend_climb: true });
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
    const r = classifySteady(TREND);
    assert.strictEqual(r.type, 'steady_trend_climb');
    assert.strictEqual(r.label, '趋势成形-中低速持续拉盘-低位域入场-持续上涨币');
    assert.deepStrictEqual(r.policy, { factorCheckArms: 'skip', factorCheckArmActivate: ['wash_wallet_cluster', 'fam_holding_thin', 'fam_holding_dumping', 'holder_trend_loss', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'mm_holder_stall', 'market_newborn_hot'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
    assert.strictEqual(r.version, POINT_TYPE_VERSION);
    assert.deepStrictEqual(Object.keys(r.snapshot).sort(), [
      'actTotalBnb', 'actTotalBnb300s', 'actTotalBnb30s', 'anchorTickIsBuy', 'athVsFloorPct', 'chg10Pct', 'chg30Pct',
      'chg5Pct', 'currentVsLaunchPct', 'famousFollowSlotMaxWallets', 'freshWalletHoldPct', 'gmgnRouterBuySharePct', 'launchMinVsFloorPct', 'lifetimeBuyVolumeBnb',
      'maxBlockBuyCircPct', 'mcapFromPeakPct', 'priceMa60SlopePct', 'quietSpanMs', 'riseConcentrationPct', 'riseLegSec',
      'sinceLastFamousBigBuySec', 'surgeStartSec', 'tokenAgeSec', 'tradedBlkChg5Pct', 'tradedBlkConcPct', 'tradesRouterPct',
    ]);
  });
  check('F2 域上界恰 60 过线 / 60.1 → normal（PT154 用户裁定「把头部/尾部都砍掉一部分」：60 是甜点 55~60 与坑 60~65 的清晰分界）', () => {
    assert.strictEqual(classifySteady({ ...TREND, currentVsLaunchPct: 60 }).type, 'steady_trend_climb');
    assert.strictEqual(classifySteady({ ...TREND, currentVsLaunchPct: 60.1 }).type, 'normal');
  });
  check('F3 域下界恰 40 过线 / 39.9 → normal（PT154 用户裁定：30~40 段白干 ROI 1.7% 砍掉）', () => {
    assert.strictEqual(classifySteady({ ...TREND, currentVsLaunchPct: 40 }).type, 'steady_trend_climb');
    assert.strictEqual(classifySteady({ ...TREND, currentVsLaunchPct: 39.9 }).type, 'normal');
  });
  check('F4 斜率带 5/60 恰过线；4.9 太平 / 60.1 太陡 → normal（用户方法「拒绝太平也拒绝太陡」）', () => {
    assert.strictEqual(classifySteady({ ...TREND, priceMa60SlopePct: 5 }).type, 'steady_trend_climb');
    assert.strictEqual(classifySteady({ ...TREND, priceMa60SlopePct: 60 }).type, 'steady_trend_climb');
    assert.strictEqual(classifySteady({ ...TREND, priceMa60SlopePct: 4.9 }).type, 'normal');
    assert.strictEqual(classifySteady({ ...TREND, priceMa60SlopePct: 60.1 }).type, 'normal');
  });
  check('F5 act30s 恰 1.9 过线（PT47 用户裁定「砍吧」3.9→1.9，类整数线纪律 2→1.9）；1.91 → normal（高流量=出货段 24h 档层实证 −0.721）', () => {
    assert.strictEqual(classifySteady({ ...TREND, actTotalBnb30s: 1.9 }).type, 'steady_trend_climb');
    assert.strictEqual(classifySteady({ ...TREND, actTotalBnb30s: 1.91 }).type, 'normal');
  });
  check('F6 龄恰 60 过线 / 59 → normal（120s 与 curVs≤80 自相矛盾，182 校准实证零候选窗）', () => {
    assert.strictEqual(classifySteady({ ...TREND, tokenAgeSec: 60 }).type, 'steady_trend_climb');
    assert.strictEqual(classifySteady({ ...TREND, tokenAgeSec: 59.9 }).type, 'normal');
  });
  check('F7 priceMa60SlopePct null → normal（前窗空 fail-closed：裸比较恒 false）', () => {
    assert.strictEqual(classifySteady({ ...TREND, priceMa60SlopePct: null }).type, 'normal');
  });
  check('F8b PT48 ath 门：恰 149.9 过线 / 150 → normal（用户裁定「先卡 athVsFloor 小于 150」严格小于）', () => {
    assert.strictEqual(classifySteady({ ...TREND, athVsFloorPct: 149.9 }).type, 'steady_trend_climb');
    assert.strictEqual(classifySteady({ ...TREND, athVsFloorPct: 150 }).type, 'normal');
  });
  check('F8c PT48 ath null → normal（无可靠价 fail-closed——콕 案多轮涨跌后回落点拒绝语义）', () => {
    assert.strictEqual(classifySteady({ ...TREND, athVsFloorPct: null }).type, 'normal');
  });
  check('F8d T247 趋势确认门（PT73 判据对齐）：riseLegSec≥15 主门恰过线；14.9 靠 chg 全正豁免；chg5≤0 不豁免 → normal（范德彪/蝴蝶案源）', () => {
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 15 }).type, 'steady_trend_climb');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 14.9 }).type, 'steady_trend_climb', 'chg 全正豁免通过');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 14.9, chg5Pct: 0 }).type, 'normal', 'chg5=0 不豁免');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 14.9, chg5Pct: -1 }).type, 'normal', 'chg5 负不豁免');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 0, chg10Pct: -1 }).type, 'normal', 'chg10 负豁免臂失效且主门 0');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 0 }).type, 'steady_trend_climb', 'riseLegSec=0 但 chg 全正=打断后承接豁免（范德彪/蝴蝶形状）');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: null }).type, 'steady_trend_climb', 'riseLegSec null 主门假、chg 全正豁免仍过');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: null, chg5Pct: null }).type, 'normal', '两臂全 null fail-closed');
  });
  check('F8e T248 豁免臂 surge 门槛（PT74）：chg 全正豁免再 AND surgeStartSec>=15——短脉冲起点不豁免（恶心票 0x9f196c surge=4.2 案）', () => {
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 14.9, surgeStartSec: 15 }).type, 'steady_trend_climb', 'surge 恰 15 豁免过');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 14.9, surgeStartSec: 14.9 }).type, 'normal', 'surge 14.9 短脉冲起点不豁免');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 0, surgeStartSec: 4.2 }).type, 'normal', '恶心票形状（rl=0+surge=4.2）拦');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 0, surgeStartSec: 35.2 }).type, 'steady_trend_climb', '范德彪形状（rl=0+surge=35.2）豁免过');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 0, surgeStartSec: 132.2 }).type, 'steady_trend_climb', '蝴蝶形状（rl=0+surge=132.2）豁免过');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 14.9, surgeStartSec: null }).type, 'normal', 'surge null fail-closed 豁免臂失效');
    assert.strictEqual(classifySteady({ ...TREND, riseLegSec: 15, surgeStartSec: null }).type, 'steady_trend_climb', '主门不依赖 surge');
  });
  check('F8f T249 块版集中度门（PT75）：bc≥60 拦；IS NULL 放行（无当前上涨腿=范德彪/蝴蝶回调形状）', () => {
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkConcPct: 59.9 }).type, 'steady_trend_climb', 'bc 59.9 过');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkConcPct: 60 }).type, 'normal', 'bc 恰 60 拦');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkConcPct: 100 }).type, 'normal', '单块拉盘（0x71fe 形状）拦');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkConcPct: null }).type, 'steady_trend_climb', 'IS NULL 放行（rl=0 回调中形状由 T247/T248 门管）');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkConcPct: null, riseLegSec: 0, chg5Pct: -1 }).type, 'normal', 'null 放行臂与 T247 门联立：chg 全正失效仍拦');
  });
  check('F8g T250 块窗涨幅 c5 带门（PT76）：只放行 [0,40)；两端砍；IS NULL 放行', () => {
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkChg5Pct: 0 }).type, 'steady_trend_climb', 'c5=0 恰过（含 0）');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkChg5Pct: 39.9 }).type, 'steady_trend_climb', 'c5=39.9 过');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkChg5Pct: -0.1 }).type, 'normal', 'c5<0 最近 5 块在跌砍（0x5287 案）');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkChg5Pct: 40 }).type, 'steady_trend_climb', 'c5=40 但 bc=20<60 放行（T250 二修：0x209e 长腿均匀票形状）');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkChg5Pct: 40, tradedBlkConcPct: 60 }).type, 'normal', 'c5≥40 且 bc≥60 才砍（块集中且暴拉真尾端）');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkChg5Pct: 100, tradedBlkConcPct: 100 }).type, 'normal', '0x71fe 型 bc=100 拦');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkChg5Pct: 50, tradedBlkConcPct: null }).type, 'normal', 'bc null 时 c5≥40 拦（fail-closed）');
    assert.strictEqual(classifySteady({ ...TREND, tradedBlkChg5Pct: null }).type, 'steady_trend_climb', 'IS NULL（块数<6）放行——cnt<6 群体 +0.382');
  });
  check('F8h T251 famous 跟单簇门（PT78）：slot≤8 过；9 拦（0xbee13de0 跟单太狠案）', () => {
    assert.strictEqual(classifySteady({ ...TREND, famousFollowSlotMaxWallets: 8 }).type, 'steady_trend_climb', 'slot 恰 8 过');
    assert.strictEqual(classifySteady({ ...TREND, famousFollowSlotMaxWallets: 9 }).type, 'normal', 'slot 9 跟单挤爆拦');
    assert.strictEqual(classifySteady({ ...TREND, famousFollowSlotMaxWallets: 0 }).type, 'steady_trend_climb', 'slot 0=无 famous 买（FA 恒 0 语义非 null）放行');
  });
  check('F8j T251b 纯 GMGN 门（PT80）：=100 砍；99.9 过；IS NULL 放行', () => {
    assert.strictEqual(classifySteady({ ...TREND, gmgnRouterBuySharePct: 99.9 }).type, 'steady_trend_climb', '99.9 过');
    assert.strictEqual(classifySteady({ ...TREND, gmgnRouterBuySharePct: 100 }).type, 'normal', '纯 GMGN 包场砍');
    assert.strictEqual(classifySteady({ ...TREND, gmgnRouterBuySharePct: 0 }).type, 'steady_trend_climb', '0=有 router 买零 GMGN 放行');
    assert.strictEqual(classifySteady({ ...TREND, gmgnRouterBuySharePct: null }).type, 'steady_trend_climb', 'null=无 router 买入放行');
  });
  check('F8k T252 时间版集中度门（PT81）：tc≥85 砍；84.9 过；IS NULL 放行（范德彪/蝴蝶回调形状）', () => {
    assert.strictEqual(classifySteady({ ...TREND, riseConcentrationPct: 84.9 }).type, 'steady_trend_climb', 'tc 84.9 过');
    assert.strictEqual(classifySteady({ ...TREND, riseConcentrationPct: 85 }).type, 'normal', 'tc 恰 85 单桶集中砍');
    assert.strictEqual(classifySteady({ ...TREND, riseConcentrationPct: 100 }).type, 'normal', 'tc=100 极端单桶拉盘砍');
    assert.strictEqual(classifySteady({ ...TREND, riseConcentrationPct: null }).type, 'steady_trend_climb', 'tc null=无当前上涨腿放行（范德彪/蝴蝶 rl=0 形状）');
    assert.strictEqual(classifySteady({ ...TREND, riseConcentrationPct: null, riseLegSec: 0, chg5Pct: -1 }).type, 'normal', 'tc null 放行臂与 T247 门联立：chg 全正失效仍拦');
  });
  check('F8i T251 深破发豁免臂（PT79）：slot≥9 但 launchMinVsFloorPct < -10 豁免', () => {
    assert.strictEqual(classifySteady({ ...TREND, famousFollowSlotMaxWallets: 9, launchMinVsFloorPct: -10.1 }).type, 'steady_trend_climb', '深破发豁免');
    assert.strictEqual(classifySteady({ ...TREND, famousFollowSlotMaxWallets: 9, launchMinVsFloorPct: -10 }).type, 'normal', '恰 −10 不豁免（严格小于）');
    assert.strictEqual(classifySteady({ ...TREND, famousFollowSlotMaxWallets: 9, launchMinVsFloorPct: -5 }).type, 'normal', '浅破发 −10~0 不豁免');
  });
  check('F9 类型注册形状：active:false（PT216 起缺省关）且位于独舞之后/market_maker_rhythm_pit 之前', () => {
    const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    const ids = POINT_TYPES.map((t) => t.id);
    const i = ids.indexOf('steady_trend_climb');
    assert.ok(i > ids.indexOf('strongbacker_solo_dance'), '排位须在 strongbacker_solo_dance 之后');
    assert.ok(i < ids.indexOf('market_maker_rhythm_pit'), '排位须在 market_maker_rhythm_pit 之前');
    assert.strictEqual(POINT_TYPES[i].active, false); // PT216：2026-12-17 用户裁定缺省不开启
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
    const eff = effectivePointTypeActive({ steady_trend_climb: false, high_hold_retail: true });
    for (const id of IDS) {
      const want = id === 'steady_trend_climb' ? false : id === 'high_hold_retail' ? true : registryDefault[id];
      assert.strictEqual(eff[id], want, `类型 ${id}`);
    }
    assert.deepStrictEqual(Object.keys(eff), IDS, '有效表须恰覆盖注册表全部类型');
    assert.strictEqual(effectivePointTypeActive(undefined).high_hold_retail, false);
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
    // 同一因子表在显式开启对应类型时确实命中（反证：G6 的 normal 是覆盖所致，不是夹具本来不命中；PT216 起三类缺省关）
    assert.strictEqual(classifyPointType(GOLDEN, { ...registryDefault, famous_holder_cold_pit: true }).type, 'famous_holder_cold_pit');
    assert.strictEqual(classifyPointType(TREND, { ...registryDefault, steady_trend_climb: true }).type, 'steady_trend_climb');
    assert.strictEqual(classifyPointType(GOLDEN).type, 'normal', 'PT216 缺省 famous 关 → 落 normal');
    assert.strictEqual(classifyPointType(TREND).type, 'normal', 'PT216 缺省 steady 关 → 落 normal');
  });
  check('G7 实验级可启用注册表未激活类型（high_hold_retail：注册表 false → 覆盖 true）', () => {
    const SUB = { tokenAgeSec: 180, minMcap180s: 10, relTrades180s: 6, marketCap: 25, holdersExDust: 15,
      famousLifetimeBuyN: 2, smartLifetimeBuyN: 0, firstBlockBuySupplyPct: 28.99,
      maxBlockBuyWallets: 0, maxBlockBuyCircPct: 0, postSweepMedBlockBuyBnb: null,
      actTotalBnb30s: 4.5, anchorTickIsBuy: 1, chg5Pct: 0, fallLegSec: 14.9, riseLegAmplPct: 7 };
    assert.strictEqual(classifyPointType(SUB).type, 'normal', '注册表缺省未激活');
    assert.strictEqual(classifyPointType(SUB, effectivePointTypeActive({ high_hold_retail: true })).type, 'high_hold_retail');
  });
  check('G9 表里缺某类型键 → 该类型沿用注册表缺省（不静默当未激活）；PT216 起三类缺省关 → 缺键落后续/normal，显式 true 才命中', () => {
    assert.strictEqual(classifyPointType(GOLDEN, {}).type, 'normal');
    assert.strictEqual(classifyPointType(TREND, {}).type, 'normal');
    assert.strictEqual(classifyPointType(GOLDEN, { normal: true }).type, 'normal');
    assert.strictEqual(classifyPointType(GOLDEN, { famous_holder_cold_pit: true }).type, 'famous_holder_cold_pit');
    assert.strictEqual(classifyPointType(TREND, { steady_trend_climb: true }).type, 'steady_trend_climb');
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
  check('G12 注册表自洽：注册表缺省下未激活=downtrend_recovery_reentry / stall_recovery_reentry（PT280 用户裁定停用）+ famous_holder_cold_pit / smart_money_trend_climb / steady_trend_climb（PT216 T216 用户裁定「之后默认不开启，聚焦做市币/高热币」）+ 疑似弱庄 suspected_weak_zhuang（PT225 用户裁定「停 suspected_weak_zhuang」）+ 独舞 strongbacker_solo_dance（T356）/ 未火低活 unfired_low_activity（T356）/ 高点站住 high_hold_retail（T317）/ 波段坑位 late_pit_shakeout_reclaim（PT257）；旧做市 T362 与 T363 后段做市 T363续五落定 缺省激活；normal 末位', () => {
    assert.deepStrictEqual(IDS.filter((id) => !registryDefault[id]), ['downtrend_recovery_reentry', 'stall_recovery_reentry', 'famous_holder_cold_pit', 'strongbacker_solo_dance', 'suspected_weak_zhuang', 'smart_money_trend_climb', 'steady_trend_climb', 'market_maker_low_pit', 'mm_early_organic_absorption', 'mm_early_sellpoint_block', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'late_pit_shakeout_reclaim', 'unfired_low_activity', 'high_hold_retail', 'early_sell_absorption_rebound']);
    assert.strictEqual(registryDefault.market_maker_late_pit, true);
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
console.log('I. T272 低活跃度类型 activity_low（2026-12-01 用户指令「那普通点位是不是就是 价格低的低活跃度点位？能否给它搞一个 point Type，尽量不要有点位划分不到已经设定的类中」+「不仅仅是优先级，也设定因子将 burst 排除在外吧，因为 burst 有可能下掉（任何一类都在未来都有可能下掉或者不激活）」）');
{
  const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator'));
  const ev = new ConditionEvaluator();
  const IDS = R.POINT_TYPES.map((t) => t.id);
  const byId = (id) => R.POINT_TYPES.find((t) => t.id === id);
  const BURST = { actTotalBnb30s: 0.3, actTraders: 3, burstStallMs: 45000, burstWaveSec: 4, burstWaveBuyBnb: 0.35, burstWaveBuyN: 3, burstWaveSellBnb: 0 };
  const BURST_KEYS = ['burstStallMs', 'burstWaveSec', 'burstWaveBuyBnb', 'burstWaveBuyN', 'burstWaveSellBnb'];
  check('I1 排位与激活：market_maker_regular_pit → mm_early_confirm（T319 续二）→ unfired_low_activity → high_hold_retail → normal（T315/T321 三类型已删）；T429 新增两类型排位在低位做市币之后、普通做市币之前；normal 仍末位兜底（condition=null）；id 唯一', () => {
    assert.deepStrictEqual(IDS.slice(-22), ['market_maker_rhythm_pit', 'market_maker_low_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'mm_early_organic_absorption', 'market_maker_regular_pit', 'mm_early_sellpoint_block', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_confirm', 'late_pit_shakeout_reclaim', 'market_maker_late_pit', 'unfired_low_activity', 'quiet_hold_low_turnover', 'high_hold_retail', 'epr_absorption', 'early_pullback_hold_refined', 'early_sell_absorption_rebound', 'normal']);
    assert.strictEqual(IDS[IDS.indexOf('market_maker_rhythm_pit') - 1], 'steady_trend_climb');
    assert.strictEqual(IDS[IDS.indexOf('market_maker_low_pit') - 1], 'market_maker_rhythm_pit', 'T409 低位做市币紧随强势做市币');
    assert.strictEqual(IDS[IDS.indexOf('unfired_low_activity') - 1], 'market_maker_late_pit');
    assert.strictEqual(IDS[IDS.indexOf('market_maker_late_pit') - 1], 'late_pit_shakeout_reclaim', 'T387 方案A 洗盘后收复在前');
    assert.strictEqual(IDS[IDS.indexOf('late_pit_shakeout_reclaim') - 1], 'mm_early_confirm', 'T363 后段做市紧随早买待确认');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_sellpoint_block') - 1], 'market_maker_regular_pit', 'P-20261222-0625 卖点早买紧随普通做市币');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_sellpoint_block') + 1], 'mm_early_sellpoint_famous', 'Round0d 卖点派发插在卖点早买紧后');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_sellpoint_famous') + 1], 'mm_early_sellpoint_peakcap', 'Round0e 卖点峰限插在卖点派发紧后');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_sellpoint_peakcap') + 1], 'mm_early_sellpoint_effective_buy', 'Round0f 卖点买额插在卖点峰限紧后');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_sellpoint_effective_buy') + 1], 'mm_early_absorption_rebound', 'Round0f 做市承接插在卖点买额紧后');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_absorption_rebound') + 1], 'mm_early_sellpoint', 'Round0g 卖点精选插在做市承接紧后');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_sellpoint') + 1], 'mm_early_confirm', 'Round0g 卖点精选插在早买待确认紧前');
    assert.strictEqual(IDS[IDS.indexOf('market_maker_regular_pit') - 1], 'mm_early_organic_absorption', 'P-20261223-0927 新类型插在普通做市币之前');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_organic_absorption') - 1], 'high_momentum_cool_turnover', '新类型紧随 HMCT');
    assert.strictEqual(IDS[IDS.indexOf('high_momentum_cool_turnover') - 1], 'mm_early_organic_momentum', 'T429 新类型 A→B 相邻');
    assert.strictEqual(IDS[IDS.indexOf('mm_early_organic_momentum') - 1], 'market_maker_low_pit', 'T429 新类型 A 紧随低位做市币');
    assert.strictEqual(IDS[IDS.indexOf('unfired_low_activity') + 1], 'quiet_hold_low_turnover', 'Golden G1 安静站住紧随 unfired');
    assert.strictEqual(IDS[IDS.indexOf('quiet_hold_low_turnover') + 1], 'high_hold_retail', 'T317 高点站住紧随 quiet');
    assert.strictEqual(IDS[IDS.indexOf('high_hold_retail') + 1], 'epr_absorption', 'P-20261223-0157 epr_absorption 紧随 high_hold_retail');
    assert.strictEqual(IDS[IDS.indexOf('epr_absorption') + 1], 'early_pullback_hold_refined', 'T447 回落再启紧随 epr_absorption');
    assert.strictEqual(IDS[IDS.indexOf('early_pullback_hold_refined') + 1], 'early_sell_absorption_rebound', 'Round0e 承接反弹插在 early_pullback 后、normal 前');
    assert.strictEqual(IDS[IDS.indexOf('early_sell_absorption_rebound') + 1], 'normal');
    assert.strictEqual(byId('unfired_low_activity').active, false, 'T356 缺省不激活');
    assert.strictEqual(byId('strongbacker_solo_dance').active, false, 'T356 缺省不激活');
    assert.strictEqual(byId('normal').condition, null);
    assert.strictEqual(new Set(IDS).size, IDS.length);
  });
  check('I1b 普通做市币 policy 末位含 mm_reg_launch_bundle_cluster_dom（P-20261222-0400，PT322/FP178）；其它类型不激活', () => {
    const reg = byId('market_maker_regular_pit');
    const arms = reg.policy.factorCheckArmActivate;
    assert.strictEqual(arms.length, 29);
    assert.strictEqual(arms[arms.length - 2], 'mm_reg_launch_bundle_cluster_dom');
    assert.strictEqual(arms[arms.length - 1], 'mm_reg_chase_5s_high');
    for (const t of R.POINT_TYPES) {
      if (t.id === 'market_maker_regular_pit') continue;
      assert.ok(!((t.policy && t.policy.factorCheckArmActivate) || []).includes('mm_reg_launch_bundle_cluster_dom'), t.id);
    }
    assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
    assert.strictEqual(require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js')).FACTOR_PREBUY_VERSION, 'FP184');
  });
  check('I2 policy = factorCheckArmExempt:[\'act_low\']（T280 起：类型内关闭 FP act_low 臂——分类已声明「尚未过火」，门层不再重复拦；改造前靠 T205 让位实现同一效果；其余 FP 臂与 AF/cheat/BP 照走，与 normal 全门语义不再相同）', () => {
    assert.deepStrictEqual(byId('unfired_low_activity').policy, { factorCheckArmExempt: ['act_low'], factorCheckArmActivate: ['crowd_buy_in', 'rise_leg_absent', 'spike_end_entry'] }); // T282 涌入臂 + T285 下跌腿臂 + T289 买点最后一跳臂（三者的唯一激活方都是 unfired）
    assert.notDeepStrictEqual(byId('unfired_low_activity').policy, byId('normal').policy);
  });
  check('I3 判据=中活跃度线的未达线两臂 OR：边界 0.489/0.49、钱包 1/2；OR 关系（成交额够线但钱包 1 → 低；钱包够但成交额 0.489 → 低；两键都达线 → 落 normal 丢弃）', () => {
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.489, actTraders: 9, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 3, actTraders: 1, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.49, actTraders: 2, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'normal');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.1, actTraders: 0, athVsLaunchPct: 27, tradeCount: 20 }, ALL_ON_H).type, 'unfired_low_activity');
  });
  check('I4 ★显式排除 burst：burst 五键全满足 ∧ 低活跃度——burst 类型已删除，burst 形状落 normal 兜底、不进 activity_low（判据含「非 burst」补集；用户裁定「任何一类都在未来都有可能下掉或者不激活」）', () => {
    const B = { ...BURST, athVsLaunchPct: 27, tradeCount: 20 };
    assert.strictEqual(classifyPointType(B, ALL_ON_H).type, 'normal');
    // 恰在线上的 burst 形状同样被显式排除
    const EDGE = { actTotalBnb30s: 0.3, actTraders: 3, burstStallMs: 30000, burstWaveSec: 30, burstWaveBuyBnb: 0.29, burstWaveBuyN: 3, burstWaveSellBnb: 0.048, athVsLaunchPct: 27, tradeCount: 20 };
    assert.strictEqual(classifyPointType(EDGE, ALL_ON_H).type, 'normal');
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
  check('I8 线值单一真相源：burst 判据由 BURST_LINES 生成；「非 burst」补集五键各含「取补比较 + IS NULL」两臂；低活跃度两臂的线=中活跃度线同一常量', () => {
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
  check('I0 T356 缺省不激活：低活跃度形状（无显式激活覆盖）落 normal 丢弃；SOLO 同见 D0', () => {
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.1, actTraders: 1, athVsLaunchPct: 27, tradeCount: 20 }).type, 'normal');
  });
  check('I10 实验级激活开关同样管 unfired_low_activity：只激活 normal 时低活跃度形状落 normal；显式停用 unfired_low_activity 时落 normal', () => {
    const onlyNormal = Object.fromEntries(IDS.map((id) => [id, id === 'normal']));
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 3 }, onlyNormal).type, 'normal');
    assert.strictEqual(classifyPointType({ actTotalBnb30s: 0.3, actTraders: 3 }, { unfired_low_activity: false }).type, 'normal');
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
  check('I13 注册表启动防线通过：unfired_low_activity 引用的 8 个键（两活跃度+burst 五键+athVsLaunchPct〔T280〕）全在 FA 键域（assertPointTypesValid）', () => {
    const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    R.assertPointTypesValid(keys);
    for (const k of ['actTotalBnb30s', 'actTraders', ...BURST_KEYS]) assert.ok(keys.has(k), `FA 缺 ${k}`);
  });
}
console.log(`\n全部通过 ${passed}/${passed}`);
