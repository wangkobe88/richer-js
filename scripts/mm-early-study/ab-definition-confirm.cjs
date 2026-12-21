#!/usr/bin/env node
/**
 * T319 续二 A/B 臂定义的单一真相源：注册表条目（patch-registry-confirm.cjs 写进隔离工作树）、对拍包专属腿与
 * 三条做市卖腿的清单文本（create-ab-pack-confirm.cjs）都从本文件取——两层同文由构造保证。
 *
 * 臂：「做市币-早买待确认」（2026-12-15 用户「我们买入是因为它是"做市币"，但如果这个前提不成立了，那么确实
 * 应该快速卖出而不是一直拿着」）。现行普通做市币判据 12 子句里，「谁在买」的指纹子句与价格窗不动，只放宽
 * 三条「证据累积」子句先买；买入后 3 秒内现行严格判据（普通做市币）仍不成立 → 硬出口全清
 *（注册表条目 premise 字段 + 引擎 AbstractTradingEngine 买入前提确认机制，单测 _test_entry_premise）。
 *
 * 判据 = 普通做市币判据逐字，只改三个数（由 deriveCondition 从注册表派生并断言每个片段恰出现一次）：
 *   actTotalBnb >= 2.5 → 1.4        近 10 秒成交额（量能证据）
 *   tradedBlkCount >= 8 → 5         有交易块数（节奏证据）
 *   minMaxBlockSpan >= 8 → 5        最低价块↔最高价块跨度（节奏证据）
 * 线值 = scripts/mm-early-study/analyze-confirm-exit.cjs 的基准方案（五窗静态粗估：199 张真做市票早 3 秒 /
 * 便宜 11% 买；N=3s 净差 +1429 点，线值邻域与 N=2~5s 稳定）——★只定方向，落地与否以引擎 A/B 为准。
 * policy = 普通做市币 policy 逐字（十条做市门臂显式激活 + 塞单门）。
 * 排位：紧随普通做市币之后（严格判据成立的帧仍归普通做市币；本类型只认「严格判据尚未成立」的早买帧）。
 * 卖侧：加入 market-maker-types.js 做市类型清单（做市币止损档 / 做市形态破位 / 做市币止损 / 硬止损排除 /
 *       做市亏损形态失去豁免 一并生效）——确认后就是做市币仓位。
 */
'use strict';

const REG = require('../../src/market-analysis/point-type-router.js');

const TYPE_ID = 'mm_early_confirm';
const CONFIRM_TYPE_ID = 'market_maker_regular_pit';
const TIMEOUT_SEC = 3;
const LABEL = '做市币-早买待确认-同块钱包成对买入-每块有交易-证据未齐先买-3秒内不成做市币即离场';
/** 182 隔离工作树临时补丁的版本串（带 -AB 后缀：同一个号不表示两份内容） */
const POINT_TYPE_VERSION_AB = 'PT170-AB2';   // 跟随 main 注册表版本号（2026-12-15 上游已 PT169）；改注册表版本须同步
const PACK_NAME = 't319x2-mm-early-confirm-ab';
/** 对拍基底钉包（主包 v122 = 实盘 312fab43 进程加载的定义；买 23 / 卖 18） */
const BASE_PACK_ID = '5d0f0a00-176b-487f-acea-bc9e2350224b';
/** 补丁前的做市类型清单（主库 main 的 market-maker-types.js）与补丁后的清单 */
const MM_TYPES_MAIN = Object.freeze(['market_maker_rhythm_pit', 'market_maker_regular_pit']);
const MM_TYPES_AB = Object.freeze([...MM_TYPES_MAIN, TYPE_ID]);

const REGULAR = REG.POINT_TYPES.find((t) => t.id === CONFIRM_TYPE_ID);
if (!REGULAR || typeof REGULAR.condition !== 'string') throw new Error('注册表缺普通做市币类型');

/** 被放宽/收紧的子句：原片段 → 新片段（原片段须在普通做市币判据里恰出现一次；PT259 增年龄下界 3→4；PT260 actTotalBnb 1.4→2.1） */
const RELAXED = Object.freeze([
  ['tokenAgeSec >= 3', 'tokenAgeSec >= 4'],
  ['actTotalBnb >= 2.5', 'actTotalBnb >= 2.1'],
  ['tradedBlkCount >= 8', 'tradedBlkCount >= 5'],
  ['minMaxBlockSpan >= 8', 'minMaxBlockSpan >= 5'],
]);

function deriveCondition(from = REGULAR.condition) {
  let c = from;
  for (const [a, b] of RELAXED) {
    const n = c.split(a).length - 1;
    if (n !== 1) throw new Error(`判据片段「${a}」应恰出现一次，实际 ${n}`);
    c = c.replace(a, b);
  }
  return c;
}

const CONDITION = deriveCondition();
// T325：普通做市币 policy 新增的「只约束普通做市币触发帧」臂（确认帧补门跳过）不抄进早买类型 policy
const { CONFIRM_GATE_SKIP_ARM_CODES } = require('../../src/market-analysis/factor-pre-buy-check.js');
const POLICY = JSON.parse(JSON.stringify(REGULAR.policy));
// T335：mm_famous_heavy 在早买 fire 帧激活（早买 24 回合 29% 胜 Σ−0.221 B）、但确认帧补门跳过（确认帧方向相反）
// ——同时在 CONFIRM_GATE_SKIP_ARM_CODES 与早买 policy 里：过滤时保留早买帧显式激活的跳过臂
const EARLY_CONFIRM_EXTRA_SKIP_ARMS = new Set(['mm_famous_heavy']);
// PT189：mm_pulse_leg 自早买确认 policy 移除（C 四窗因子扫描——早买该门拦掉正净额 +0.664 B、只缩分母提 ROI；普通做市币保留）
const EARLY_EXCLUDED_ARMS = new Set(['mm_pulse_leg', 'mm_thin_main_blocks', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin']);
// T336：早买专属臂 mm_early_high_ath（athVsFloorPct>=150）只写在早买确认 policy（普通做市币不含）——静默追加到末位
const EARLY_ONLY_ARMS = ['mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent']; // T402 续三/四/五/六 + T404：早买专属门臂 mm_post_peak_dry（postPeakLiqPct<16）+ mm_first_big_buy_blocks + mm_first_big_buy_stale + mm_launch_break_big_age + mm_holder_recent4_no_growth（最近4有成交块净不增长）+ mm_holder_fast_drawdown_rebound（快速深回撤又拉回） // T383/T389/T394/T393：早买确认同增（均在确认帧补门跳过 → 走清单纯追加，位置与注册表一致）
if (Array.isArray(POLICY.factorCheckArmActivate)) {
  POLICY.factorCheckArmActivate = POLICY.factorCheckArmActivate.filter(
    (c) => (!CONFIRM_GATE_SKIP_ARM_CODES.has(c) || EARLY_CONFIRM_EXTRA_SKIP_ARMS.has(c)) && !EARLY_EXCLUDED_ARMS.has(c))
    .concat(EARLY_ONLY_ARMS);
}
// T354：确认逻辑改回纯形态判据——confirmGate:false（普通做市币判据成立即确认，不再按 policy 过统一门层）
const PREMISE = { confirmType: CONFIRM_TYPE_ID, timeoutSec: TIMEOUT_SEC, confirmGate: false, confirmCondition: REG.MM_EARLY_CONFIRM_CONDITION };

/** 注册表条目（patch-registry-confirm.cjs 写入；键序即此处字面量序） */
function buildEntry() {
  return {
    id: TYPE_ID,
    active: true,
    label: LABEL,
    condition: CONDITION,
    policy: POLICY,
    premise: { ...PREMISE },
  };
}

/** 因子表达式：boughtByPointType ∈ 做市类型（与 market-maker-types.js 的生成函数同构） */
const mmTypeCondition = (list) => list.map((t) => `boughtByPointType == '${t}'`).join(' OR ');
const notMmTypeCondition = (list) => list.map((t) => `boughtByPointType != '${t}'`).join(' AND ');

const BASE_BUY = 23, BASE_SELL = 18;   // 基底钉包腿数（主包 v122：买 23 / 卖 18）
const MM_SELL_LEGS = ['mmShapeBreak', 'mmStopLoss', 'hardStopLoss'];   // 引用做市类型清单文本的卖腿（单测 _test_mm_regular_type D2 同款）
const count = (s, sub) => s.split(sub).length - 1;

/** 三条做市卖腿的清单文本替换（纯函数：返回新卖腿数组；任一断言不过即 throw） */
function extendMmSellLegs(sellLegs, mmMain, mmAb) {
  const oldMm = mmTypeCondition(mmMain), newMm = mmTypeCondition(mmAb);
  const oldNot = notMmTypeCondition(mmMain), newNot = notMmTypeCondition(mmAb);
  const out = JSON.parse(JSON.stringify(sellLegs));
  for (const leg of out) {
    if (!MM_SELL_LEGS.includes(leg.id)) {
      for (const t of mmMain) {
        if (String(leg.condition || '').includes(`'${t}'`)) throw new Error(`卖腿 ${leg.id} 引用了做市类型但不在改造清单里（须同步 MM_SELL_LEGS）`);
      }
      continue;
    }
    let c = leg.condition;
    if (leg.id === 'hardStopLoss') {
      if (count(c, oldNot) !== 1) throw new Error(`hardStopLoss 里「非做市」清单文本应恰出现一次：${c}`);
      c = c.replace(oldNot, newNot);
    } else {
      if (count(c, oldMm) !== 1) throw new Error(`${leg.id} 里做市清单文本应恰出现一次：${c}`);
      c = c.replace(oldMm, newMm);
    }
    leg.condition = c;
  }
  const g = (id) => out.find((l) => l.id === id).condition;
  // 与单测 _test_mm_regular_type D2 同款形状锁（清单文本换成补丁后的）
  const expect = {
    mmShapeBreak: `(${newMm}) AND blockGapLe1Pct64 < 75 AND profitPercent <= -20`,
    mmStopLoss: `(${newMm}) AND profitPercent <= -25 AND anchorTickIsBuy == 0`,
    hardStopLoss: `profitPercent <= -30 AND ((${newNot}) OR boughtByPointType IS NULL)`,
  };
  for (const [id, cond] of Object.entries(expect)) {
    if (g(id) !== cond) throw new Error(`卖腿 ${id} 改造后形状不符：\n  实际 ${g(id)}\n  期望 ${cond}`);
  }
  return out;
}

/** 新买腿：照抄普通做市币专属腿，只换四个字段 */
function buildEarlyLeg(regularLeg, priority) {
  const leg = JSON.parse(JSON.stringify(regularLeg));
  leg.priority = priority;
  leg.pointType = TYPE_ID;
  leg.condition = CONDITION;
  leg.description = '做市币-早买待确认（T319 续二 2026-12-15 用户「我们买入是因为它是做市币，但如果这个前提不成立了，'
    + '那么确实应该快速卖出而不是一直拿着」）：判据 = 普通做市币判据只放宽三条证据累积子句（actTotalBnb≥1.4 / '
    + 'tradedBlkCount≥5 / minMaxBlockSpan≥5），买入后 3 秒内普通做市币判据不成立即硬出口全清（注册表 premise 字段）。'
    + '判据与注册表条目两层同文（单一真相源 scripts/mm-early-study/ab-definition-confirm.cjs）';
  return leg;
}

module.exports = {
  TYPE_ID, CONFIRM_TYPE_ID, TIMEOUT_SEC, LABEL, POINT_TYPE_VERSION_AB, PACK_NAME, BASE_PACK_ID,
  MM_TYPES_MAIN, MM_TYPES_AB, RELAXED, CONDITION, POLICY, PREMISE, REGULAR_CONDITION: REGULAR.condition,
  BASE_BUY, BASE_SELL, MM_SELL_LEGS,
  deriveCondition, buildEntry, mmTypeCondition, notMmTypeCondition, extendMmSellLegs, buildEarlyLeg,
};
