#!/usr/bin/env node
/**
 * T319 A/B 臂定义的单一真相源：注册表条目（patch-registry-ab.cjs 写进隔离工作树）与对拍包专属腿
 * （create-ab-pack.cjs 追加到包尾）都从本文件取——两层同文由构造保证，不靠事后对拍。
 *
 * 臂：「做市起步期 + famous 已进场 + 低价位」（2026-12-14 用户提案：做市买入臂太容易在高点接盘 →
 * 尽量早识别做市形态〔大额 + 捆绑交易，借鉴现行做市币识别但要求松一些〕∧ 有 famous 入场 → 直接买入；
 * 追加裁定「只接受低价一些的买入点位，尽量不要接盘」）。active:false 试验臂，仅对拍实验激活。
 *
 * 判据子句与机制（每条都对应一句「为什么」）：
 *   tokenAgeSec >= 3 AND tokenAgeSec <= 60  起步期：下界沿用现行做市腿（不改变 FA preFilter 区间并集，红线 14）；
 *                                           上界 60 秒 = 「早」的边界，过时不追（静态扫描口径同窗）
 *   athVsFloorPct <= 60                     低价位：发行以来**最高价** ≤ +60%（地板锚与 currentVsLaunchPct 同源）——
 *                                           用历史最高而非当前价：当前价口径在「暴涨后跌回」途中会重新成立 = 接暴跌；
 *                                           最高价过线即永久排除，才是不追高。60 = 低于现行做市臂起买线（+80%）的低位
 *   famousLifetimeBuyN >= 1                 famous（极著名钱包名单）到买点为止买过（任意金额）
 *   actTotalBnb >= 0.79                     大额：10 秒窗成交额（现行 2.5 放松；金额线避开类整数）
 *   tradesPerSecSinceLaunch >= 0.9          节奏：全史笔数 ÷ 秒龄（现行 1.5 放松）
 *   blockGapLe1Pct16 >= 60                  每块有交易：最近 16 个相邻 tick 块间隔 ≤1 的占比（现行 80 放松）
 *   bundle2WalletBnbSharePct >= 49          捆绑：同块 ≥2 钱包买入块合计 BNB ÷ 全部已闭合买入块（现行 60 放松）
 *   firstBlockBuySupplyPct < 24             首块买入占总供应量（现行 <20 略放松；首块闭合即锁死 = 零延迟质量门）
 *   launchBundleClusterSharePct <= 40       开盘捆绑簇占比（沿用现行线；零延迟质量门）
 *   tradedBlkCount >= 3                     有交易块数（现行 ≥8 放松——这是「识别晚」的主因之一）
 *   minMaxBlockSpan >= 3                    最低价块↔最高价块跨度（现行 ≥8 放松）
 * policy：全豁免 + 塞单门（用户「直接买入」；与 T317 试验臂同形——门控等数据出来再议）
 */
'use strict';

const TYPE_ID = 'mm_early_famous_entry';
const LABEL = '做市起步期-同块捆绑与大额买入刚出现-Famous已进场-较发行价+60%以内的低位';
const POINT_TYPE_VERSION_AB = 'PT168-AB'; // 182 隔离工作树临时补丁的版本串（带 -AB 后缀：同一个号不表示两份内容）
const PACK_NAME = 't319-early-mm-famous-ab';

const CONDITION = [
  'tokenAgeSec >= 3 AND tokenAgeSec <= 60',
  'athVsFloorPct <= 60',
  'famousLifetimeBuyN >= 1',
  'actTotalBnb >= 0.79',
  'tradesPerSecSinceLaunch >= 0.9',
  'blockGapLe1Pct16 >= 60',
  'bundle2WalletBnbSharePct >= 49',
  'firstBlockBuySupplyPct < 24',
  'launchBundleClusterSharePct <= 40',
  'tradedBlkCount >= 3',
  'minMaxBlockSpan >= 3',
].join(' AND ');

const POLICY = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };

/** 对拍包专属腿（追加买腿数组末位；形状照抄 T317 P27） */
function buildLeg(priority) {
  return {
    action: 'buy',
    priority,
    pointType: TYPE_ID,
    condition: CONDITION,
    maxExecutions: null,
    buyPhase: 'first',
    signalGate: { maxTriggers: 1, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] },
    description: '做市起步期臂（T319 2026-12-14 用户提案「尽量早一些识别做市形态：大额+捆绑交易……要求松一些，'
      + '然后如果一个代币出现这个形态，又有 famous 入场，直接买入」+「只接受低价一些的买入点位，尽量不要接盘」；'
      + 'active:false 试验臂）。判据与注册表条目两层同文（单一真相源 scripts/mm-early-study/ab-definition.cjs）',
    cards: 4,
  };
}

module.exports = { TYPE_ID, LABEL, POINT_TYPE_VERSION_AB, PACK_NAME, CONDITION, POLICY, buildLeg };
