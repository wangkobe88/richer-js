'use strict';


/**
 * T143 因子购买前检查门（FACTOR_PREBUY_VERSION='FP1'）——纯代码零 Jev 的最前门
 * （2026-11-15 duanju 0x65aebe91…7777 案立法；用户裁定三件同车：
 * ①BP84 retail_pvp 判定从 Jev market_pattern 题迁入本模块纯代码（「逻辑完全
 *   定死……准确，且不需要燃烧 Jev 的 token」）+ 0.2994 视同 0.3（「本身应该
 *   就是一笔 0.3B 的交易只是支付了 gas」→ 线定 ≥0.29，与 ≥0.19 视同 0.2 的
 *   ±0.01 幅度对齐，落大户参与臂+量维度豁免臂两处；同块捆绑合计 >0.3 不动
 *   ——合计无 gas 贴线）；
 * ②CD408 纯数值臂升格独立阻挡门（CD400/CD405 全票检命中即拒）；FP85 精简后
 *   CD403/CD401/CD412/CD414 已删；CD380 wash 臂依赖 Jev washPair 档留 cheat 不迁；
 * ③门链最前（用户裁定「因子门的代价最小，在最前面」）：因子门→cheat 门→
 *   BP 门——被拒票零 Jev 消耗。
 *
 * 输入=buildBuyPointSnapshot 产物（一次拉数同时携带 wallets/buyDerived/
 * cheatDerived——nearDump/burstWaveSeg/burstWaveBundle 锚全在 cheatDerived），
 * 纯函数零 DB 零网络零 Jev；as-of 纪律=只读已截窗 rows，idle 用锚末 tick dt
 * 不用 Date.now（回测回放无前视）。
 *
 * null 语义总则（宁拦不冒充的双向版）：豁免方向的证据缺席→不豁免（更拦）；
 * 拒方向的证据缺席→不拒（证据坐实才拦）——与 mapper「拒=有证据的拒绝」同哲学。
 *
 * 判定树与常量均为单源：cheat 侧 _exemptDeniedReason 四臂线值 import 本文件
 * （cheat 侧行为零改动，豁免收紧语义与全票拦截分层并存——同票双码双留痕）。
 */

// ═══════════════ 常量（单源导出） ═══════════════


// FP67=T304 dev 自买未清仓臂 dev_unwound（2026-12-05 用户裁定「两处都落」）：dev 在创建交易里自买 ≥ 总量的 7.5% ∧ 到买点
//   仍未清仓（FA devSelfBuySupplyPct / devHoldSupplyPct 两新键——T302 回撤 T259d「creator 预留并入」后的正确口径对应物：
//   旧口径 top1/top2 的判别力来自修正项把 dev 创建时自买叠进持仓；纯持仓集中度不区分最大持仓者是谁）。现行三窗持续上涨
//   208 票里命中 25 张 8 胜 0 大赢 Σ −0.1278 B / 历史 260 票 31 张 10 胜 0 大赢 Σ −0.2751 B，嵌套留一窗 p 0.007 / 0.003。
//   显式激活臂（ACTIVATION_ONLY）；激活方=steady / 弱庄。线值 7.5=旧判据 top1HolderSupplyPct<=15 的语义等价线
//   （dev 未卖出时旧口径=2×自买），非在持续上涨样本上挑。
// FP71=T313 续五 做市买点帧门·臭名昭著钱包重仓臂 mm_notorious_holder（2026-12-08 用户看 b70 w1 最亏榜点名 CZ效应/安安羊/STARCOIN/LOOP
//   全接盘臭名昭著钱包 → 选定 notoriousWalletCircPct >= 10%）：臭名昭著钱包（notorious-wallets.json）合计正净持仓占流通 ≥10% → 触发帧当场拒
//   （9%/10%/12% 三档结果完全一致；b70-cd3 123 票拦 14 票 13 负 1 胜亏损率 92.9% 避损 +0.6072 B，w1 +0.16 / w2 +0.45 两窗暴涨，保住 8.24% 的
//   币安先生 +0.4332 B 金狗）。键为 FA 现成键 notoriousWalletCircPct（fire 因子表透传零取数；非有限数/null → fail-open）；非单调（砸完归 0），
//   必须放门层而非触发条件防接飞刀。显式激活臂（ACTIVATION_ONLY），不进常规臂链，仅 policy factorCheckArmActivate 激活才拦。
// FP70=T313 续四 做市买点帧门·买前卖压偏重臂 mm_heavy_sell_pressure（2026-12-08 用户裁定「[50%, 80%) 卖压偏重这个策略可以先落了，
//   不过我觉得有一些情况可以豁免，例如 价格低/有较久断流期」→ 看完引擎精确触发帧表后选定 netLong <= 50 AND currentVsLaunchPct > 110）：
//   最近 100 笔净买比 tradesNetBuyRatioLongWin <= 50（数学上等价于卖额/买额 >= 50%）∧ 买点价 currentVsLaunchPct > 110%
//   （低价 ≤+110% 豁免，保住美猴王/🦋/ZEPE 三张金狗；断流豁免在当前样本 0 盈 6 亏为负不加）。两键均为 FA 既有键（fire 因子表透传零取数）；
//   任一 null/非有限数 → fail-open 不命中。显式激活臂（ACTIVATION_ONLY）——不进常规臂链，仅 policy factorCheckArmActivate 显式激活才拦
//   （触发帧拒并消耗预算，绝不把非单调条件写进触发层导致买点推迟）。
// FP168=2026-12-22 P-20261222-0625-sellpoint-buy 新增 4 FA 键（curBlockChgPct/curBlockTotalBnb/curBlockSellSharePct/curBlockSellBundleDump；mm_early_sellpoint_block 判据引用）
const FACTOR_PREBUY_VERSION = 'FP184'; // FP184=2026-12-24 case-20261224-1510Z-0adec217（P-20261224-1510-early-sellpoint-launch-bundle-cluster-dom，实验 Case JACKY，移植 Round0h 6ba4b596）：mm_early_sellpoint.policy.factorCheckArmActivate 末位追加显式激活臂 mm_early_launch_bundle_cluster_dom = launchBundleClusterSharePct >= 27.6（拒；仅 mm_early_sellpoint 激活；null/缺键/非有限 fail-open）；零新 FA 键；PT334；SPT8 不变；主包 v185 不动） // FP183=2026-12-24 loop-20261224-r2a（A1 refine R2-A 单臂）：新增原子显式激活臂 quiet_hold_post_bigbuy_churn_high = finite tradesPerSecSinceFirstBigBuy05 >= 0.33（拒；仅 quiet_hold_low_turnover 激活；null/缺键/非有限 fail-open）；原 RH1/RH2（quiet_hold_mcap_low / quiet_hold_top2_concentrated）与 hhr_weak_rebound_low 臂代码/门码留档 dormant（已从 qhlt policy 移除、HHR policy 不含）；零新 FA 键；PT333；SPT8 不变；主包 v184 不动） // FP182=2026-12-24 loop-20261224-0440Z-sellside（A1 Round2 quiet_hold_low_turnover 因子过滤三臂）：新增三条原子显式激活臂 quiet_hold_mcap_low = finite marketCap <= 15（拒；仅 quiet_hold_low_turnover 激活）/ quiet_hold_top2_concentrated = finite top2HolderCircPct >= 20（拒；仅 quiet_hold_low_turnover 激活）/ hhr_weak_rebound_low = finite reboundFromLow5sPct <= 7（拒；仅 high_hold_retail 激活）；null/缺键/非有限 fail-open；零新 FA 键；PT331；主包 v184 不动） // FP180=2026-12-24 loop-20261224-0330Z-buyarm-wp（A1 K5）：14 条既有显式激活/因子门臂阈值收紧（MM_REG_ACT15S_OVERHEATED_MIN_BNB 8.0 / MM_REG_BLK_NET_BUY_WEAK_MAX_PCT 45 / MM_NOTORIOUS_MIN_SUPPLY_PCT 10 / MM_BIG_BLOCK_BUY_MIN_BNB 2.6 / MM_HOLDER_RECENT4_WEAK_MIN_RISES 2 / MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT 85 / MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT 12 / MM_EARLY_HIGH_ATH_MIN_PCT 200 / MM_EARLY_WAVE_CROWD_MIN_WALLETS 20 / HIGH_HOLD_CHG60_MIN_PCT -10 / HIGH_HOLD_CHG60_MAX_PCT 45 / HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT 25 / HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB 25 / HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO 0.1；零新 FA 键；PT329 不变） // FP179=2026-12-24 loop-20261224-0009Z-buyarm-factorgate（A1 organic maxBlockBuyWallets<=4）：新增原子显式激活臂 organic_max_block_buy_wallets_low = finite maxBlockBuyWallets <= 4（拒；仅 mm_early_organic_momentum policy 末位激活；null/缺键/非有限 fail-open；FP179；零新 FA 键；PT327；主包 v184 不动） // FP178=2026-12-23 loop-20261223-1340Z-buyarm-factorgate（combo C1+C2+C3）：新增原子显式激活臂 hhr_price_vs_mean180_low = priceVsMean180Pct <= 1.56（拒；仅 high_hold_retail policy 激活；null/缺键/非有限 fail-open；FP178；零新 FA 键；PT326）；含 C1 organic_dev_selfbuy_high 与 C2 hmct_holders_ex_dust_low；主包 v184 不动 // FP177=2026-12-23 loop-20261223-1340Z-buyarm-factorgate（combo C1+C2）：新增原子显式激活臂 hmct_holders_ex_dust_low = holdersExDust <= 21（拒；仅 high_momentum_cool_turnover policy 末位激活；null/缺键/非有限 fail-open；FP177；零新 FA 键；PT325）；含 C1 organic_dev_selfbuy_high 与 C2；主包 v184 不动 // FP176=2026-12-23 loop-20261223-1340Z-buyarm-factorgate（P-20261223-1340-organic-dev-selfbuy-high）：新增原子显式激活臂 organic_dev_selfbuy_high = devSelfBuySupplyPct >= 7.5（拒；仅 mm_early_organic_momentum policy 末位激活；null/缺键/非有限 fail-open；FP176；零新 FA 键；PT324；主包 v184 不动） // FP175=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-combo）：合并 IP-13/IP-14 两臂 epr_abs_max_block_buy_wallets_low（finite maxBlockBuyWallets <= 6 拒；0 有证据零值被拒）+ epr_abs_mcap_from_peak_high（finite mcapFromPeakPct >= 40 拒；0 创新高放行）进 epr_absorption.policy.factorCheckArmActivate（三臂 armed allow-only：fall_stale + max_block + mcap_from_peak）；null/缺键/非有限 fail-open；PT322；零新 FA 键；主包 v183 不动 // FP173=2026-12-23 loop-20261223-0157Z-sellpoint-crossarm（P-20261223-0157-epr-absorption-v2）：新增一条原子显式激活臂 epr_abs_fall_stale = fallLegSec >= 9（拒；null/非有限 fail-open，0 有证据零值不拦）；仅 epr_absorption policy 激活；PT320；零新 FA 键；主包 v183 不动 // FP172=2026-12-23 P-20261223-0625-sellpoint-round0h-fall-leg-stale（mm_early_sellpoint 新增显式激活臂 mm_early_fall_leg_stale = fallLegSec >= 0.55；仅 mm_early_sellpoint policy 末位；PT318；主包零改动） // FP167=2026-12-22 P-20261222-0400-hmct-chg30-overheat 落定整合（high_momentum_cool_turnover 新增显式激活臂 hmct_chg30_overextended = chg30Pct >= 211.5；仅 HMCT policy 末位；PT308；主包零改动） // FP166=2026-12-22 P-20261222-0400-hmct-sybil-thin 落定整合（high_momentum_cool_turnover 新增显式激活臂 hmct_sybil_cluster_thin = sybilClusterHolderCircPct <= 7.5 AND holdersExSybil < holders 证据门；仅 HMCT policy 末位；PT307；主包零改动） // FP165=2026-12-22 P-20261222-0400-hhr-peak-dry-rel15 落定整合（high_hold_peak_dry 阈值 HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S 25→15；PT306 不变；仅该臂阈值变化） // FP164=2026-12-22 P-20261222-0400-hhr-rise-conc 落定整合（high_hold_retail 新增显式激活臂 high_hold_rise_concentration_low = riseConcentrationEndPct <= 50.1；仅 HHR policy 末位；PT306；其它类型零行为变化） // FP163=2026-12-22 P-20261222-0400-hhr-launch-bigbuy-thin 落定整合（high_hold_retail policy.factorCheckArmActivate 末位追加显式激活臂 high_hold_launch_big_buy_thin = launchBigBuyBnb <= 1.01；PT305；其它类型零行为变化） // FP162=2026-12-22 P-20261222-0400-reg-launch-bundle 落定整合（普通做市币新增显式激活臂 mm_reg_launch_bundle_cluster_dom = launchBundleClusterSharePct >= 25.2；仅 market_maker_regular_pit policy 末位激活；PT304；触发判据/其它类型/主包零改动） // FP161=2026-12-22 P-20261222-0335-early-pullback-first-block-pump（early_pullback_hold_refined 新增显式激活臂 epr_first_block_pump = firstBlockRiseFromLaunchPct >= 150，仅 target policy 五臂顺序末位追加；其余维度与其它 18 类型零改动；PT303） // FP160=2026-12-22 P-20261222-0230-early-pullback-ub240（early_pullback_hold_refined 上界 450→240：显式激活臂 epr_launch_above_240 = currentVsLaunchPct > 240（旧上界臂同位置替换），保留区间 [140,240]；PT302；其它类型零行为变化） // FP159=2026-12-22 P-20261222-0043-early-pullback-band140（early_pullback_hold_refined band 下界 200→140：原显式激活臂 epr_launch_below_140 替换为 epr_launch_below_140 = currentVsLaunchPct < 140，仅 early_pullback_hold_refined policy 激活（与 C1/band 两臂/lifetime_volume_high 共四臂）；PT301；其它类型零行为变化） // FP158=2026-12-22 P-20261222-0006-early-pullback-vol30（early_pullback_hold_refined 第 3 轮：新增显式激活臂 epr_lifetime_volume_high = lifetimeTradeVolumeBnb >= 30，仅 early_pullback_hold_refined policy 追加激活（与 C1/band 两臂共四臂）；PT300；其它类型零行为变化） // FP157=2026-12-21 P-20261221-2309-early-pullback-band（early_pullback_hold_refined 第 2 轮价格区间：新增两条显式激活臂 epr_launch_below_140 = currentVsLaunchPct < 200 / epr_launch_above_240 = currentVsLaunchPct > 240，仅 early_pullback_hold_refined policy 追加激活（与 C1 epr_gmgn_crowd_high 共三臂）；PT299；其它类型零行为变化） // FP156=2026-12-21 P-20261221-1450-early-pullback-opt-C1（early_pullback_hold_refined 因子优化 C1：新增显式激活臂 epr_gmgn_crowd_high = gmgnUserPct >= 75，仅 early_pullback_hold_refined policy 激活；PT298；其它类型零行为变化） // FP155=2026-12-21 P-20261221-1450-early-pullback-opt-C1 control base（重放 P-20261221-1208 early_pullback_hold_refined：6 新 FA 键 + pointType + P33；PT297；无 C1 臂） // FP154=2026-12-21 实验 Case 立门（T448 峰后流动性枯竭且峰后买单小额主导臂 mm_post_peak_small_buy_dominant：postPeakLiqPct < 27 ∧ postPeakSmallBuyShareBnbPct >= 20 ∧ postPeakSmallBuyShareCntPct >= 70，小单线 0.08/0.1 BNB；激活方=做市系六类型 + 停用 low_pit 同组；主包/触发腿零改动） // //  FP153=2026-12-21 T445 续（用户：埃隆皇帝应算强势做市币；如要走 organic 可通过形态豁免（整体买入 block 基本都是大额的））：mm_early_huge_block_buy 加形态豁免 blockLiquidityCv <= 0.72 ∧ blockLiquidityMedBnb >= 0.83（埃隆皇帝/APARTMENT 放行、Pampuh/ViceCity 仍拦）；零新 FA 键；主包零改动 // FP152=2026-12-21 实验 Case 立门（T446 小额多钱包买入块占比过高臂 mm_small_bundle_share_high：smallBundle5WalletBuyerSharePct > 60 ∧ 非豁免（豁免 = maxSingleBuyTickBnb >= 0.5 ∧ top1HolderCircPct <= 20，有大额参与）；激活方=做市系六类型；PT293 主包/触发腿零改动） // FP151=2026-12-21 实验 Case 立门 base-arms（ViceCity 9dab9702）：新增显式激活臂 mm_early_huge_block_buy（maxBlockBuyBnb >= 2.42——普通做市币 mm_big_block_buy 1.35 阈值在早买 organic 帧五窗命中 56/120 回合且命中组 ROI +20.7% 反证后按用户裁定抬线到 2 以上，取空档 2.3862~2.6247 内的 2.42）；未进任何 policy；PT292/主包/策略行为与 FP150 一致 // FP150=2026-12-21 case 立门 base-arms（新增显式激活臂 mm_early_same_wallet_roundtrip，未进任何 policy；PT291/主包/策略行为与 FP149 一致） // FP149=2026-12-21 loop-20261221-0635Z base-arms 公共对照（2 条新增显式激活臂均未激活；PT289/主包/策略行为与 FP148 一致）：新增 high_hold_burst_wave_sell_heavy（burstWaveSellBnb>=3.02）／mm_early_age_since_first_big_buy_recent（tokenAgeSecSinceFirstBigBuy05<=3.8）；均显式激活臂、未进任何 policy。// FP148=2026-12-21 loop-20261221-0237Z 落定合并（G1 PT289/FP148 + G3 FP148；主包/触发腿零改动）：base-arms 4 条新臂部署且 G1 激活 mm_early_block_liq_uniform / high_hold_sybil_cluster_overhang，G3 放宽 shared-arm mm_giant_buy_block 3→3.2 // 历史：FP148=loop-20261221-0237Z G3 shared-arm relax（不激活任何新臂；PT288/主包/触发腿/其余臂零改动）：共享显式激活臂 mm_giant_buy_block 阈值常量 MM_GIANT_BUY_BLOCK_MIN_BNB 3→3.2（maxBlockBuyBnb>=3.2，仅放行 3.0~3.2 B 边界巨块）；零新 FA 键；FP147=2026-12-21 loop-20261221-0237Z base-arms 公共对照（4 条新增显式激活臂均未激活；PT288/主包/策略行为与 FP146 一致）：新增 mm_early_block_liq_uniform（blockLiquidityCv<=0.423）／mm_early_first_block_share_high（firstBlockBuyAmountSharePct>=37.62）／high_hold_sybil_cluster_overhang（sybilClusterHolderCircPct>=18.8）／high_hold_block_liquidity_heavy（blockLiquidityMedBnb>=0.1988）；均显式激活臂、未进任何 policy。FP146=2026-12-21 loop-20261221-0018Z base-arms 公共对照（4 条新增显式激活臂均未激活；PT286/主包/策略行为与 FP145 一致）：新增 high_hold_net_buy_negative（tradesNetBuyRatioLongWin<=0）／mm_early_post_peak_liq_high（postPeakLiqPct>=56.8）／mm_early_micro_bundle_single（microBundleBlockStreak>=1）／mm_reg_effective_buyers_thin（bundledEffBuyers300<=14 AND buyCount60s>=1）；均显式激活臂、未进任何 policy。FP145=2026-12-21 老门清理（用户裁定「先删除 11-17~11-26 老门（28 个），新门先留着」）：删除 pvp/launch_squad/big_buy_defer/holder_scatter/even_split_crew/tail_dip_knife/stall_restart/act_idle/act_dust/act_near_dead/cd400/dump_pair/cd405/burst_weak/lifecycle_burst/lifecycle_sell/tail_no_buyer/launch_fail_dead/oversell_residual/arb_bot_holdings/fam_harvest/tail_activity/fam_dom_fall/fam_low_exit/fam_early_flip/malicious_dump/crash_numeric/crash_form 的门行/GATE_ARM_CODES/臂链挂点/判定函数与导出（28 门均不被任何现行 pointType policy 引用；常规臂链只剩 fam_holding + holder_trend_loss，其余全部显式激活臂）；category 映射保留历史键供旧信号归类；PT286 不变。FP144=2026-12-21 用户裁定行为等价拆分 P-7 mm_early_bad_entry_quality（6 子句 OR）为 6 条独立原子臂（mm_early_wave_crowd / mm_early_first_block_pump / mm_early_weak_momentum / mm_early_never_dipped_floor / mm_early_low_block_net_buy / mm_early_holders_crowded；每臂可单独开关/拆除；任一子句命中即拒行为等价；PT285→PT286 / FP143→FP144）。FP143=2026-12-20 loop-20261220-1355Z 公共对照臂实现（未激活；FP142/PT284 行为一致）：新增三条显式激活臂 mm_early_bad_entry_quality（6 子句 OR：launchFirstWaveWallets>=14 OR firstBlockRiseFromLaunchPct>=71.84 OR earlyReturn<=32.45 OR launchMinVsFloorPct>=59.83 OR blkNetBuyRatioPct<=15.56 OR holdersExDust>=24；逐子键缺失/null/非有限数该子句 fail-open）／high_hold_anchor_whale_buy（anchor15sMaxBuyBnb>=0.2943118412427969）／mm_late_weak_rebound_pit（reboundFromLow5sPct<=14.58）；均未进任何 policy，仅恒算展示。FP141=2026-12-20 T430（用户「这个门可以加」）：mm_early_confirm 新增显式激活臂 mm_early_real_holders_thin——holdersExSybil <= 9（净持仓钱包数剔除 sybil 大簇正净持仓钱包后的真实持币人数 ≤9=筹码未扩散/真实散户参与不足；键缺席/非有限数 fail-open）→ 拒；T429 续一 t429bo 五窗 early 190 回合：DROP 34 回合 23.53% / 净 −0.3867B / ROI −5.69% vs KEEP 156 / 32.69% / +5.3446B / ROI 17.13%（ΔROI +4.08pt，逐窗 drop 净额负 4/5，top5 0，大赢家 0，候选级置换 p=0.0465）；仅早买待确认 policy 激活，主包零改动。FP140=2026-12-19 T424（用户「那就落 0.45 吧」）：普通做市币新增显式激活臂 mm_machine_net_buy_heavy——machineNetBuy180 >= 0.45（买前 180s 机器名单钱包净买入 BNB，买 + 卖 −；键缺席/非有限数 fail-open）→ 拒；T422 续一画像补全/机器名单 v3 后 T410 五窗 regular 211 复核：DROP 73 回合 19.2% / ROI −10.5% / 净 −1.540B vs KEEP 138 / 34.1% / +13.54%（ΔROI +8.3pt，5/5 窗低于基线、top5 零误伤）；r4>=3 127 回合：DROP 50 / 22.0% / −0.929B / −9.3% vs KEEP 77 / 42.9% / +28.77%（Δ+15.0pt）；阈值扫描 0.45 仍为一致阈值最优平台；FP139=2026-12-19 T423 续一（用户「换成『famous 高热 ≥1.0 BNB』」）：mm_top2_bundle_hold_low 豁免线 famousLifetimeBuyN >= 1 → famousLifetimeBuyBnb < 1.0（famous 高热 ≥1.0 BNB 豁免，同 high_hold_gap90 口径）——新池 24 回合静态：DROP 11 回合 9.1% / ROI −12.9% / 净 −0.284 B，KEEP 13 回合 69.2% / +72.5% / +1.884 B（top5 零误伤、毕业 3/3 全留；豁免 4 回合 BI +53.6% / K线人生 +33.1% / 1元 −7.0% / Tertip −0.3%）；FP138=2026-12-19 T423（用户「top2BundleClusterHoldCircPct 也落一个门试试，不过当前的准入判定条件改了，它的阈值是不是也要动？这个因子控的是整体涨幅就是几个大捆绑拉上来的那种，散户活跃度不太够，你也可以通过 famous 参与豁免一下」）：market_maker_late_pit 新增显式激活臂 mm_top2_bundle_hold_low——top2BundleClusterHoldCircPct <= 32.3 ∧ famousLifetimeBuyN < 1（前两大捆绑簇持仓占流通 ≤32.3% 且无 famous 钱包参与 → 拒；famous 参与即豁免；键缺席/非有限数 fail-open）；T421 四线收紧后 late_pit 池 24 回合静态：命中 2 回合（羊高 −36.0% / e-CNY −28.3%，均 famousLifetimeBuyN=0）净 −0.129 B 全负，保留 22 回合 45.5% / +39.3%（新池基线 24 回合 41.7% / +33.3%，Δ净 +0.129B / ΔROI +6.0pt）；未豁免宽口径命中 15 回合 20.0% / −4.2%（KEEP 9 回合 77.8% / +95.8%，top5 零误伤、毕业 3/3 全留）。FP137=2026-12-19 T422（用户「先把 r4 >= 3 加上吧」）：普通做市币新增显式激活臂 mm_holder_recent4_weak——FA 新键 holderTrendRecent4RiseCount < 3（最近 4 次块间变更中严格上涨步数 ≤2；不足 5 个块点/键缺席 fail-open）→ 拒；T410 五窗 regular 211 回合静态：r4>=3 127 回合 34.6% 胜 +3.502B ROI +13.8%，r4<=2 84 回合 20.2% 胜 −7.8%（top5 零误伤）；仅普通做市币 policy factorCheckArmActivate 激活。FP136=2026-12-19 T415（用户看 LABUBU 0x5a450496…7777 token-ticks「从特别高的市值下来就不要买了」）：high_hold_retail 新增显式激活臂 high_hold_launch_mcap_dump——marketCap×firstPrice/currentPrice（首笔成交价折算市值，BNB）>25（HHR 市值上限）∧ earlyReturn<0（当前价低于首笔成交价）→ 拒；首笔高市值开盘后一路回落到 HHR 区间的票不是拉升后站住；任一键缺席/非有限数 fail-open；T410 五窗 HHR 116 回合静态：命中仅 LABUBU 1 回合 ROI −38.61%，保留 115 回合 53.9% / ROI 25.99%（基线 116 / 53.4% / 25.43%）。FP135=2026-12-19 T407（用户看 t400-w2 SHEEP 0x668feba1…7777 早期做市币信号被臭名昭著钱包门拦：「我建议调成持有供应量的比例，我觉得这个买入量还好」→「两个指标结合吧，流通量大于 10%，供应量也要大于 5%」）：mm_notorious_holder 判据=notoriousWalletCircPct>=10 ∧ notoriousWalletSupplyPct>=5（FA 新键 notoriousWalletSupplyPct=集合合计正净持仓÷totalSupply×100）；两键任一缺席/非有限数 fail-open；同提交五窗静态扫描：放行 supply<5 组 88 信号/57 票 hyp300 +3.72B、继续拦 supply>=5 组 325 信号 hyp300 +2.31B；FP134=2026-12-19 T405（用户「落 期=空窗前累计交易≤20 笔，高热=famous≥1.0 的 90 秒空窗门」）：high_hold_retail 新增显式激活臂 high_hold_gap90——FA 新键 maxTickGapAfter20TradesSec（只记空窗开始前累计交易 >20 笔后的最长 tick 静默；前 20 笔内空窗＝前期薄盘豁免）> 90s ∧ famousLifetimeBuyBnb < 1.0（高热 famous≥1.0 豁免；键缺席/非有限数 fail-open）；T400 五窗 147 回合静态：命中 37 回合胜率 45.9% / ROI −0.55%，保留 110 回合胜率 55.5% / ROI +28.03%（基线 147/53.1%/20.84%）；示例 🧲 0x402d…（空窗前仅 3 笔→前期豁免）与 ALM 0xe3ca…（famous 2.44/6 笔→高热豁免）均保留。FP133=2026-12-19 T404（用户「绝对回撤≥3 ∧ 最大单块回升≥5 ∧ 回撤≤3块 ∧ 拉回≤4块（≤2s），再结合最近 4 块净不增长，立两个门」）：mm_early_confirm 专属两个显式激活臂——① mm_holder_recent4_no_growth（FA 新键 holderRecent4BlockNetChange <= 0：最近 4 个有成交块持有者数净变化 ≤0；<5 个块点/键缺席 fail-open）；② mm_holder_fast_drawdown_rebound（FA 新键 holderFastDrawdownHit == 1：running-peak 持有者回撤绝对 ≥3 ∧ 回撤 ≤3 真实区块 ∧ 谷底→首次收回前高(>=peak) ≤4 真实区块且 ≤2000ms ∧ 谷底→收回窗口内最大单块回升 ≥5；键缺席/非有限数 fail-open）；T400 五窗 127 回合静态：A 命中 4 回合 0 胜 ROI −19.49%（SNOWGUY/FA/柴犬/Hangsi），B 命中 2 回合（肌肉羊/神采飞羊）0 胜 ROI −16.26%，两门无重叠并集 6 回合 0 胜净 −0.2209B/ROI −18.41%，保留 121 回合 54 胜 44.6%/ROI 23.97%（基线 127/42.5%/21.96%）；Parity 的 +10 单块回升发生在收回前高之后、按谷底→收回窗口内口径不计 → 排除。FP132=2026-12-19 T402 续六（用户「这两个也可以说都破发，但是意义还是非常不一样，一个是经过长期交易破发，一个是早期筹码对倒。我觉得可以以 破发 + bigAgeSec 大于某阈值 为门的条件」）：mm_early_confirm 专属显式激活臂 mm_launch_break_big_age（历史最低可靠价跌破首笔成交价 minVsFirstPricePct < 0 ∧ B0=0.8 首个大买入块距今 tokenAgeSecSinceFirstBigBuy08 > 11；键缺席/非有限数 fail-open）；T400 五窗 189 回合静态：命中 1 回合 HEYI（破发 −4.69% ∧ bigAge15，胜 0/ROI −18.34%）；叠加续四/续五门后保留 144 回合胜 38.9%/ROI 18.30%（续五叠加 145/38.6%/18.04%；基线 189/36.0%/14.44%）。FP131=2026-12-19 T402 续五（用户「这个怕误伤……我的建议是加 bigAgeSec <= 18 控住 全世界都是中国的等 极端情况就好」→ mid-turn 修订「bigAgeSec <= 20 吧，怕误伤」）：mm_early_confirm 专属显式激活臂 mm_first_big_buy_stale（tokenAgeSecSinceFirstBigBuy08 > 20；键缺席/非有限数 fail-open）；T400 五窗 age>=4∧actTotalBnb>=2.1 189 回合静态：命中 1 回合（全世界都是中国的 38s，胜 0/0%、ROI −3.40%）；叠加续四块数门后保留 145 回合胜 38.6%/ROI 18.04%（续四单独 146/38.4%/17.90%；基线 189/36.0%/14.44%）。FP130=2026-12-19 T402 续四（用户「按照 0.5/0.8 各增加一套因子，使用 tradedBlkCountSinceFirstBig（0.5/0.8）Buy >= 5 增加一个门」）：mm_early_confirm 专属显式激活臂 mm_first_big_buy_blocks（tradedBlkCountSinceFirstBigBuy05<5 OR tradedBlkCountSinceFirstBigBuy08<5；键缺席/非有限数 fail-open）；T400 五窗 age>=4∧actTotalBnb>=2.1 189 回合静态（两阈值任一 <5 的 43 回合胜 27.9%/ROI +2.7%，保留 146 回合胜 38.4%/ROI 17.9% vs 基线 36.0%/14.4%；0.5 单独移除 25 回合 ROI+1.4%→保留 16.4%；0.8 单独移除 34 回合 ROI+3.0%→保留 16.9%）。FP129=2026-12-19 T402 续三（用户「postPeakLiqPct < 16 这个门落」）：mm_early_confirm 专属显式激活臂 mm_post_peak_dry（postPeakLiqPct < 16；键缺席 / 非有限数 fail-open）；T400 五窗 age>=4∧actTotalBnb>=2.1 已成交 189 回合静态：命中 24 回合（胜 3）净 −0.417B / 5 窗全负，均 maxBlockBuyBnb<1.41（现有 mm_burst_then_dry 未覆盖）；空值 33 回合 +0.776B 被 fail-open 保留；仅早买待确认 policy 激活。FP128=2026-12-18 T395 做市买点帧门·近期单块急拉臂 mm_recent_block_rise（用户看 t384-w0 e10cc5f9 票 叠甲狗 0x0a3f50ca…7777 信号页「一个超大 block 拉盘上来，我记得也是要控的呀」→ 读 ticks：块 139854458（10:07:22）单块买入 2.5437B/3 钱包、较上一块收盘 +74.03%（前块 10:06:41 后断档 41s），买点 10:07:50 距该块 28.3s 追高，19.7s 后做市破位 −13.8% 卖出；FA 新键 maxBlockRisePct（全史最大相邻已结算可靠价块收盘涨幅 %）与 recentMaxBlockRisePct（近 30s 窗内已结算块最大单块涨幅 %）；臂判据 recentMaxBlockRisePct>=40；仅 market_maker_late_pit（及未激活 sibling late_pit_shakeout_reclaim）policy 激活；t384 五窗 late_pit 203 票中命中 22 票 2 胜 20 负 净 −0.392 / ROI −8.9%，有命中 4 窗全负；全史版/其它类型均为正不激活）；FP127=2026-12-18 T393 做市买点帧门·首时点大买入后无像样买家臂 mm_no_buyer_after_first_wave（用户看 t384-w0 e10cc5f9 票 Catfooding 0xc42514cb…7777 信号页「买入前的形态太差了，首块买入过大，然后另一个买入方只有一个超多块捆绑」→ 澄清「在首 block 外，没有任何像样的买家。小额捆绑基本上跟作弊者差不多」「单纯首 block 大，似乎并不是坏事」「首block大 + 无后续正常买家」→ FA 新键 launchFirstSecondBuyBnb（首块所在 block_time 秒内同秒块买入额合计）与 launchPostFirstSecondMaxWalletBuyBnb（首时点外最大单钱包买入额）；arm 判据 launchFirstSecondBuyBnb>=1.47 ∧ launchPostFirstSecondMaxWalletBuyBnb<0.21；五窗静态 t384 五窗 8 票 2 胜净 −0.176B / t387 五窗 9 票 −0.198B，最大赢家 +0.011B；激活方=仅 mm_early_confirm，其它类型/主包/触发条件零改动）；; FP126=2026-12-18 T394 续 dev 自买仓已部分减持臂加 devHoldSupplyPct>=6（FP125→FP126 / PT240→PT241）；FP124=2026-12-18 T392 高点站住臂 high_hold_long_gap 恢复期豁免（用户看 t384-w0 e10cc5f9 票 羊羊得亿 0x6f9dbe90…4444 两帧 P27 被 long_gap 拒：maxTickGapSec=1047 来自建币后早期 t+11.5~29min 断档、买点前已连续恢复交易 14 分钟〔834s〕；用户裁定「很早期的出现交易间隔没必要影响策略」「买入前一段时间，交易活跃度已然恢复了」→ FA 新键 secSinceLastLongTickGap=最近一次 ≥300s tick 断档结束〔恢复首笔 tick〕距 now 秒数（无长断档 null）；arm 判据 maxTickGapSec>=300 AND secSinceLastLongTickGap<600〔恢复 ≥600s 不再拦，W=600 用户选定；键缺席/null fail-open〕；五窗单独被该臂拦的 35 条信号〔25 票〕初算豁免 16 条〔13 票〕；maxTickGapSec 语义/冷寂坑条件/其它臂/主包零改动）；FP123=2026-12-18 T391 (T389 已占 FP122) 做市买点帧门·前期主买波次超小额多钱包捆绑臂 mm_thin_main_blocks 判据改每钱包最大额口径（用户看 t384-w0 e10cc5f9 票 BUBBLECOIN 0x2b71615b…7777「同样也是 3个 小额超大量钱包捆绑入场，盘面形态极度难看，一眼作弊盘，得控住」→ 读 ticks 核实：30s/40s/50s 三波捆绑买入（14/8/8 钱包、每钱包 0.03~0.12 BNB、三波均同一聚合路由 0x1de460 后 58s/66s/70s 原批钱包同块集中全砸、成交 −19.1%）；原判据 maxBnb<=0.79 被 14 钱包×0.067=0.988 块总额越过（总额口径钱包越多越容易漏，恰与「超大量钱包」方向相反）→ FA 新键 launchBundleWaveMaxWalletBnb = 最早两波次块内单钱包买入额最大值的较大者（4 位小数；最大值口径同 T382 firstBlockBuyMaxWalletBnb，一个大额混着若干超小额豁免）；mm_thin_main_blocks 判据改 launchBuyBundleWaves>=2 ∧ launchBundleWaveMinWallets>=8 ∧ launchBundleWaveMaxWalletBnb<=0.17（T382 同线；旧键 launchBundleWaveMaxBnb 保留观察不删）；旧案回本猴（每钱包最大 0.1269）与旧命中全保留；五窗静态（t388/t384/t387ctl/t387 各五窗 839/879/854/987 已执行买信号）激活面（普通做市币+早买待确认）命中仅 BUBBLECOIN −0.0382 / PORSCHE −0.0704 两票全负，0 正收益误伤；激活面/主包/触发条件零改动）。FP121=2026-12-18 T388 做市买点帧门·买前卖压偏重臂 mm_heavy_sell_pressure 换指标（用户看 t384-w0 e10cc5f9 票 ONE 0x3160de22…7777 信号页「在买入信号的时候，没见强买压，算是正常状态」→ 读 ticks 核实：旧判据 tradesNetBuyRatioLongWin<=50 ∧ currentVsLaunchPct>110 在最近 100 笔卖额仅买额一半（仍净买入，三帧净 +4.38/+3.19/+2.41B）、近 10s 净买且价较发行 +177~231% 时命中，大卖单多为首块买家原数往返〔exactRoundTripSellSharePct 66~72%〕→ 换 FA 新键 blkNetBuyRatioPct〔最近 netBuyWinBlocks=20 个块号 ≈9s，(Σ买−Σ卖)/(Σ买+Σ卖)×100 <0=净卖压；窗内无成交 null fail-open〕：mm_heavy_sell_pressure 判据 = blkNetBuyRatioPct<0 ∧ currentVsLaunchPct>110（旧键 tradesNetBuyRatioLongWin 语义不动、其它条件串/其它类型/主包/触发条件零改动）；ONE 三帧 blkNetBuyRatioPct +15.7/+34.4/+23.0 → 全豁免）。FP120=2026-12-18 T382 修订（用户「其实不是中位，应该是就是最早的买入就是一批捆绑超小钱包，它们的买入总额度足够大，而且又是捆绑超小额，就不行。中位数我怕一个大额混着两个超小额，这样的情况其实问题不大」）：判据改为 launchFirstBlockWallets>=4 ∧ firstBlockBuyMaxWalletBnb<=0.17（首块全部买入钱包均超小额，最大值口径——一个大额混两个超小额豁免，OSKAK 0.5B 不再误伤）∧ firstBlockBuyTotalBnb>=0.49（这批小额捆绑总额够大；Baa Tax 0.04 不命中）；FA 新键 firstBlockBuyTotalBnb / firstBlockBuyMaxWalletBnb 取代原中位键；仅强势做市币激活、不改分类/主包；命中 QRT/FLAPKI（t380/t370 五窗 0 赢家误伤）；FP119=2026-12-18 T372 撤回（用户裁定「好，撤回吧」）：整臂撤回 mm_empty_blk_rate（T372 修订 FP113 加入；五窗 A/B Δ净 −0.1366B 且 羊羔子 fire 帧锚定后空块率 63.64% 来自价格拉高前 3+4 小空窗误伤）；门行/门码/显式激活臂集/onlyHits/导出/FA 键 emptyBlkRateSinceMcap11Pct 一并删除；强势做市币 policy 去掉本臂激活、保留其余门臂。FP118=2026-12-18 T382 强势做市币·首块多钱包小额捆绑臂 mm_first_block_small_bundle（用户看 t380 五窗 w0 票 QRT 0x2414ced6…7777 信号页「归类为强势做市币有点扯淡，小额捆绑参与太多，庄一看就没钱，这个代币的第一批购买还是小额」→ 裁定「感觉给强势币加个因子门」）：判据=FA 新键 firstBlockBuyPerWalletMedianBnb（首块内各买入钱包块内累计买入额中位 BNB）<0.145 ∧ launchFirstBlockWallets>=4（首块 ≥4 钱包 ∧ 每钱包买入中位 <0.145 BNB＝第一批购买就是多钱包小额捆绑=穷庄小资金捆绑；任一键缺席/非有限数 fail-open）；显式激活臂末位，仅市场强势做市币 market_maker_rhythm_pit policy 激活（不改分类、其它类型零变化）；主包/触发条件零改动。t380 五窗命中 QRT/FLAPKI/OSKAK 3 票全≤0、零赢家，阈值 0.13~0.16 命中集相同；与 T383/T384 合并落地（FP117=T383）；FP117=2026-12-18 T383 做市买点帧门·连续小额多钱包捆绑块臂 mm_micro_bundle_streak（用户看 t380 五窗 w0 票 能源币 0xdbee62e4…7777「买入前形态极差，属于超小额捆绑买入占比极高」→ 读 ticks 后「捆绑数量多/额度小到不正常…重新设计门」+「同一区块内买入钱包数 >= 4 跟当前形态还是有点差异，把 4 改大一些」）：判据=FA 新键 microBundleBlockStreak>=3（连续 ≥3 个相邻块每块同块买入钱包数 ≥6 ∧ 该块每钱包买入额中位 ≤0.08 BNB）；显式激活臂末位，激活方=做市系四类型、确认帧补门跳过；主包/触发条件零改动。FP115=2026-12-18 T381 做市买点帧门两臂阈值放宽（用户看 t380 五窗 w0 票 豹发 0xf8a022f5…7777 早期 3 次 P26 被拒后裁定「maxBlockBuyBnb >= 1.3 阈值放宽一点；mm_famous_heavy 也试试能否放宽」→ 选档 mm_big_block_buy 1.3→1.35、mm_famous_heavy 10→12；激活面/判据键/主包/触发条件零改动）；FP116=T382（并行会话在途·mm_first_block_small_bundle）; FP114=2026-12-18 T375 做市买点帧门·低单块成交额弱庄臂 mm_low_block_liquidity（用户看 T370 五窗 w0 票 GOAT 0xd4d84cc3…7777 信号页「块数偏多，单块交易额平均有点小…感觉是弱庄，不倾向买」→ 六张低块额赢家页后用户裁定豁免「买笔占比高且大户在场」）：判据=FA 既有键 blockLiquidityMedBnb<=0.22（有交易块成交额中位 ≤0.22 BNB）∧ 豁免 buyCountRatioPct>=73.9 ∧ bigBuyersCount>=8（活跃买盘+0.19B级大户≥8 在场；任一豁免键缺席/非有限数=豁免不成立照常拦）；键 null/缺席 fail-open；显式激活臂末位，仅市场普通做市币 market_maker_regular_pit policy 激活、确认帧补门跳过；主包/触发条件零改动。FP113=2026-12-18 T372 修订（用户裁定「这个门只能针对 强势做市币」）：无空块过滤从强势做市币点位类型判据 / 主包 P20 条件子句撤出，改显式激活因子门臂 mm_empty_blk_rate（emptyBlkRateSinceMcap11Pct > 60，键 null/缺席 fail-open；显式激活臂末位，仅市场强势做市币 market_maker_rhythm_pit policy factorCheckArmActivate 激活——不改分类、不波及任何其它类型）；FP112=2026-12-17 T335 续 mm_famous_heavy 臂阈值 famousBuySharePct 8→10（用户裁定；五窗 base1217b P31 被该臂拦 19 条中 8.01~9.21 八条放开，案源 爱丽丝 0x8ad43c0a…7777 8.01%）；FP111=2026-12-17 T366 mm_multi_wallet_bundle 判据收窄为小额捆绑（+FA 新键 bundle4WalletPerWalletMedianBnb）：bundle4WalletBuyerSharePct>=60 ∧ bundle4WalletPerWalletMedianBnb<0.14（多钱包块内每钱包买额中位）才拦；大额捆绑豁免；FP110=2026-12-17 T358 修订二（用户「prevTickGapBlocks >= 2 改成 >= 5 是不是更加安全」→ 常量改 5：空窗门槛块差 ≥5 = 中间至少空 4 块 ≈1.8s，11 张被拦票命中集不变（空窗票 gap 10/6/9、其余 8 张 0/1），对只空 1~3 块的边缘票更保守）；FP109=2026-12-17 T358 修订（用户看花花 0xc5669ac8…7777「买入前无空窗啊」：单条件 tailBuyBnb6s<=0.99 误杀无空窗票——花花买点前 09:51:30~37 连续有成交、prevTickGapBlocks=0，仅 6 秒买单 0.5422 略低；判据改为合取 tailBuyBnb6s<=0.99 ∧ prevTickGapBlocks>=2（买盘空白 ∧ 紧邻买点有≥1 个空块＝块差 ≥2）；五窗 A/B 修订命中 3 票（幸运小羊/フォクすけ/Hater）原全为负；FP108=2026-12-17 T358 做市买点帧门·买点前尾窗买盘空白臂 mm_tail_quiet（FA 新键 tailBuyBnb6s<=0.99，另新增展示键 tailBuyBnb4s/prevTickGapBlocks/prevTickGapSec；普通做市币 policy 16→17 条末位、早买确认不激活且确认帧补门跳过；FP107=2026-12-17 T357 修订二（用户二次澄清：案源后期有 0.31/0.37/0.20 的大额单买把全史 maxBlockBuyBnb/top2BlockBuyBnb 拉高，不能用全史口径——「这个币是最前期小额捆绑，后期才有大额买入。形态非常不健康，要是从购买前全部历史来看，是有一些大额买入的」）；判据改为 FA 新增两键 launchBundleWaveMinWallets>=8 ∧ launchBundleWaveMaxBnb<=0.79 ∧ launchBuyBundleWaves>=2——取出生窗最早两个「≥5 尘线钱包同块买入」波次块的最小钱包数 / 最大块买入额；案源回本猴两波次 10/10 钱包、0.7224/0.6386 BNB → 命中；FP106=2026-12-17 T357 修订（FP105 初版 top2BlockBuyBnb<=1.51 过宽——四窗引擎 A/B 以 w48-1217c 为对照拦 94 票、含 FLAPPY +0.56 / 暖橘猫 +0.73 / 喜羊羊 +0.71 / 肥强 +0.54 等典型做市与回补链大赢家、Σ 被拦 +3.03 B，胜率 50.37%↑ ROI 32.89%↑ 但净额 −3.0767 B；改为『≥2 个前期捆绑波次（launchBuyBundleWaves>=2）∧ 同块首买簇 ≥8 钱包 ∧ 全史单块最大买额 ≤0.79 BNB』= 两个前期主买区块都是超多钱包捆绑 × 超小额块（用户 12-17 补充：『不仅仅是金额过小的问题，是2个最前期主买区块，都是超小额超多钱包捆绑』；四窗 ctl 与 1216/1217 历史池均 0 命中〔最接近的 waves>=2∧clu>=8 票 maxBlockBuyBnb 0.9804〕、含案源回本猴〔waves 2 / cluster 10 / maxBlockBuy 0.7224〕）；FP105=2026-12-17 T357 做市买点帧门·前期两主买区块金额过小臂 mm_thin_main_blocks（top2BlockBuyBnb<=1.51：两最大单块买入额之和〔全史两个最大块的买入额之和，fire 因子表既有键透传零取数〕<=1.51 BNB——买点前两个主买区块合计买入额过小=资金体量小的穷庄、拉盘持续性差、倾向同块集中砸盘〔案源实盘 1d63ad47 回本猴 0xd3ef1879…7777：票龄 20.49s fire，前两块主买 10 钱包各 0.7224/0.6386 BNB、两最大块买额和 1.4043，fire 后 3.3s 同块 21 钱包砸 1.8813 BNB〕；四窗静态 w48-1217 225 做市回合：命中 96 回合 胜率 41.7% / ROI 2.5%（早买 75 回合 45.3%/2.0%、普通做市 21 回合 28.6%/4.7%）→ 留集 129 回合 49.6% / 30.5%，1216 基线同向 67 回合 40.3%/0.9% vs 留集 48.9%/40.4%；显式激活臂末位，普通做市币 + 早买待确认两个 policy 激活）；FP104=2026-12-17 T352 做市买点帧门·mm_pure_pair_share 豁免追加第二分支（单卖方块）：singleSellerBlockSellBnb>=0.8 ∧ tradesNetBuyRatioLongWin>=62 ∧ riseSpeed<=1000 ∧ riseLegSec>=2 → 豁免不拦（同块仅 1 个卖出钱包的块累计卖出 >=0.8 BNB——有散户参与、只是行为跟捆绑放进一个区块；再加买方不过强（净买比>=62 / riseSpeed<=1000 / riseLegSec>=2）——问号猫/善「卖方太强」与 FLIPWHEEL「前期买方过强」三类被排除；新增 FA 键 singleSellerBlockSellBnb；四窗 107 只 sole 误伤候选：本分支命中 6 只 5 正（83%）中位 ret300 +321% 静态 hyp +2.614 B，与 T351 典型做市豁免 9 只零重叠、并集 15 只 11 正（73%）中位 +15% 静态 hyp +4.065 B）；FP103=2026-12-17 T351 做市买点帧门·mm_pure_pair_share 豁免（典型做市票）：bundle2WalletBnbSharePct>=92 命中时，若 blockGapLe1Pct16>=90 ∧ 0.55<=maxBlockBuyBnb<=0.8 ∧ blockLiquidityCv<=0.65 ∧ blockLiquidityMedBnb>=0.4 ∧ bigBuyersCount>=4 → 豁免不拦（每块有交易+块流动性均匀且不大+有大户参与，FLAPPY 0xa1289f93…7777 案）；新增 FA 键 blockLiquidityMedBnb / blockLiquidityCv；FP102=2026-12-16 T350 高点站住臂 high_hold_retail policy.factorCheckArmActivate 追加显式激活因子门臂 high_hold_holder_shrink（门层快照全史 ticks：历史最高价所在秒结束时持币钱包数 → 买点持币钱包数，Δ<=-5 或降幅<=-10% → 拒：峰后持币人数净减少＝前期持币者派发、新进散户补不满、高位站不住；零 FA 新键、零 DB 取数；仅 high_hold_retail 激活；NEW4 HHR 98 票命中 19 票 37% Σ−0.259 B / ROI −6.8%，三只案源全中、≥+100% 赢家零误伤）； // FP101=2026-12-16 T349 高点站住臂 high_hold_retail policy.factorCheckArmActivate 追加显式激活因子门臂 high_hold_near_peak_high_cap（marketCap >= 20 ∧ mcapFromPeakPct <= 20：市值 ≥20 BNB 且买点价距全史最高价回撤 ≤20%——高市值贴近历史峰顶＝高点接盘、不符合「高点站住」的性价比理念；FA 既有键零新增取数；仅 high_hold_retail 激活；NEW4 t345-verify-w48-1/2/3/4 HHR 98 票命中 3 票 0 胜 −0.134 B（QBIT/尖叫羊/CALYPSO），OLD4/T344ARM/MACHCTL 同批票全负）；FP100=2026-12-16 T348 高点站住臂 high_hold_retail policy.factorCheckArmActivate 追加显式激活因子门臂 high_hold_ma60_deep_fall（priceMa60SlopePct < -15：近 60s 均笔价较前 60s 均笔价跌超 15%——买点前 1 分钟整体均价仍在深跌，近 5 秒反弹只是下跌途中反抽；FA 既有键零新增取数；仅 high_hold_retail 激活；静态 T346 新池 t345-verify-w48-1/2/3/4 HHR 98 票：命中 12 票 17% Σ−0.345 B / ROI −14.4%，w1-w3 11 票 9% −17.1% −0.376 B，旧四窗 5 票 −14.0% −0.140 B）；FP99=2026-12-16 T345 机器钱包名单 v2（config/rosters/machine-wallets.json 更新为 gmgn_wallet_profiles tags={arbitrager,sandwich_bot} 1558 址，旧 v1 609 址快照退役）+ 高点站住臂 high_hold_machine_net_buy 从 high_hold_retail policy.factorCheckArmActivate 移除（代码留档休眠：新名单下 machineNetBuy180 在 w48-1216 四窗 HHR 全池 121 票上全阈值域命中集净额恒为正〔0.149 命中 31 票 +2.025B / +32.7%，最优 t=0.42 仍 +0.118B〕；四窗 ctl A/B 退役代价 −0.1999B vs 旧名单 0.149 臂）；FP98=2026-12-16 T344 高点站住臂·空心的线两条显式激活因子门臂：high_hold_thin_roundtrip（exactRoundTripSellSharePct>=60 ∧ crossWalletExactSellCount>=2 ∧ actAvgTradeBnb/marketAvgTradeBnb10m<=0.3：原数往返微单撑线）与 high_hold_thin_turnover（marketCap>=12 ∧ actTotalBnb60s/marketCap<0.03：高市值低换手空心）；FA 既有键零新增取数；仅 high_hold_retail policy factorCheckArmActivate 激活；FP97 被并行分支 origin/route1-ab 占用（路线一候选臂 mm_anchor_buy_weak / mm_recent_sell_heavy / mm_fast5s_spike，未合入 main）不复用；FP96=2026-12-16 T339 持续上涨臂·市场过热新币过多臂 market_newborn_hot（marketNewbornCount1h>=98：过去 60 分钟全市场新出生代币数 >=98——市场过热/新币过多，低价区间的持续上涨票容易被分流；FA 既有键、零新增取数；显式激活臂末位、激活方=持续上涨 / 聪明钱持续上涨 / 疑似弱庄〔同一条 P19 腿 / 同一份 policy〕；w48 三窗现行池 steady 49 回合命中 25 回合 4 胜 Σ−0.4866 B / ROI −9.7% vs 留集 24 回合 13 胜 / +0.9697 B / ROI +20.2%；≥132 档 15 回合 0 胜；家族 44 回合 −0.2196 B）；FP95=FP95=2026-12-16 T337 做市买点帧门·早买前原数卖回占比过低臂 mm_early_low_exact_sell（exactRoundTripSellSharePct<20：有卖单但原数卖回笔数占比 <20%——极少/没有原数卖回，缺乏原数接盘/纯散卖出货；FA 既有键、零新增取数；显式激活臂末位、激活方仅 mm_early_confirm）；FP94=2026-12-16 T336 做市买点帧门·早买点历史最高涨幅过高臂 mm_early_high_ath（athVsFloorPct>=150：早买帧历史最高可靠价较发行地板涨幅 >=150%——早买点位已在历史高位〔含曾冲高回落〕；FA 既有键、零新增取数；显式激活臂末位、激活方仅 mm_early_confirm）；FP93=2026-12-16 T317 续十二 高点站住臂·买前机器钱包净买入过高臂 high_hold_machine_net_buy（machineNetBuy180>=0.149：买前 180 秒机器钱包（609 址名单）净买入额——机器护盘/吸筹的票；FA 既有键、零新增取数；显式激活臂末位、激活方仅 high_hold_retail；0.15 线下留 GAS 余量）；FP92=2026-12-16 T335 做市买点帧门·famous 买前参与过重臂 mm_famous_heavy（famousBuySharePct>=8：famous 名单钱包全史累计买入额 ÷ 全史总买入额 ×100 ≥8——买点前 famous 参与过重、流动性已被 famous 带来的跟单盘吃掉一大块〔三窗 35 回合 26% 胜 Σ−0.4828 B / ROI −6.9%，留集 ROI 13.7%→18.0%〕；FA 既有键、零新增取数；显式激活臂末位、激活方=普通做市币 + 早买确认〔早买帧 24 回合 29% 胜 Σ−0.221 B〕、确认帧补门跳过〔确认帧 14 回合 8 胜 6 负净 +0.087 方向相反〕；不设低市值豁免）；FP91=2026-12-16 T334 做市买点帧门·首块急拉后买盘衰减臂 mm_first_block_pump_fade（FA 新键 firstBlockRiseFromLaunchPct>=50 ∧ firstBlockBuyAmountSharePct>=25：第一个 block 末可靠价较发布价锚涨 ≥50% 且首块买入额占截至买点总买入额 ≥25%——首块就把价格拉完、之后买盘衰减；显式激活臂末位、激活方仅 market_maker_regular_pit 一个类型、确认帧补门跳过、mm_early_confirm 不激活）；FP90=2026-12-16 T317 续九 高点站住臂·近 180s 均价升水过高臂 high_hold_mean180_premium（priceVsMean180Pct>12：买点价较近 180 秒可靠成交均笔价的升水 >12% → 拒；FA 新键 priceVsMean180Pct；显式激活臂末位、激活方仅 high_hold_retail）；FP89=2026-12-16 T329 做市买点帧门·单块大买单拉盘臂 mm_big_block_buy（maxBlockBuyBnb>=1.3：单个区块内买入总额全史最大 ≥1.3 BNB——一个块的大买单把价格顶上去、买点接在拉盘块顶部；显式激活臂末位、激活方仅 market_maker_regular_pit 一个类型、确认帧补门跳过、mm_early_confirm 不激活）；FP88=2026-12-15 T326 做市买点帧门·原数买回原数卖回臂 mm_exact_roundtrip（FA 新键 exactRoundTripSellSharePct>=60 ∧ crossWalletExactSellCount>=2：卖单中「原数卖回」占比——卖出 token 量与此前某笔买入 tick 精确相等〔同钱包原数往返 / 跨地址同额配对〕——>=60% ∧ 跨地址同额配对卖单 >=2 笔；显式激活臂末位、激活方仅 market_maker_regular_pit 一个类型，确认帧补门跳过；外带观察键 exactRoundTripWalletSharePct）；FP87=2026-12-15 T317 续八 高点站住臂·60 秒涨幅倒 U 带臂 high_hold_60s_band（chg60Pct < 0 OR chg60Pct > 15 → 拒：只放行 60 秒涨幅 ∈ [0,15] 的缓慢抬升；用户「我非常同意你的 60 秒涨幅倒 U 的策略……落 chg60Pct ∈ [0, 15]」；显式激活臂末位、激活方仅 high_hold_retail；均值回归曲线 MA60 斜率 / 趋势斜率在 440 回合上无增量优势，未新立键）；FP86=2026-12-15 T325 做市买点帧门·多钱包捆绑买盘钱包占比臂 mm_multi_wallet_bundle（FA 新键 bundle4WalletBuyerSharePct>=60：买入钱包中在「同块 >=4 个买入钱包」的块里买过的钱包占比——买盘参与者几乎都是多钱包捆绑块里的钱包、缺少独立散户参与；显式激活臂末位、激活方仅 market_maker_regular_pit 一个类型（mm_early_confirm 不激活，且 premise 确认帧补门跳过本臂——确认帧上的同一形状是早买赢家）；FP85=2026-12-15 因子门精简：删 12 条零决策作用的门臂/分支（act_sparse / act_ultra_density / act_ultra_sell / holder_quiet_unload / fam_burst_wave / cd412 / cd414 / cd403 / fam_harvest_final / cd401 / bundle_extreme / slow_pump；T311 流通量门槛随 holder_quiet_unload+bundle_extreme 一并删除）；FP84=T317 续七 高点站住臂两条显式激活因子门臂（2026-12-15 用户「我的建议是 postPeakLiqPct <= 8 ∧ ath >= 100 ∧ 近60s 笔数 <= 25；断档可以先砍一刀 ≥300s」→「按显式激活因子门臂把 A 和 B（≥300s）落盘」）：high_hold_peak_dry（postPeakLiqPct<=8 ∧ athVsLaunchPct>=100 ∧ relTrades60s<=25，点位形态·冲高后流动性缩水；FA 新键 relTrades60s）+ high_hold_long_gap（maxTickGapSec>=300，流动性·买前长断档）；两臂显式激活臂末位两位、激活方=high_hold_retail（policy 加 factorCheckArmActivate 两条）；静态 526 票去重池基线 胜率 40.7% / ROI +8.4% → A 留集 41.5% / +10.3%、B 留集 41.6% / +8.0%、A∪B 42.1% / +9.4%；详档交易台账 T317 续七）；FP83=T313 续三十六 做市买点帧门·两个最大单块买入额之和门 mm_double_giant_block（top2BlockBuyBnb>=2.6B——买点前两个最大单块买入额之和；YES 0xe6bcb…7777 案「两个大捆绑块分两次拉高、买入已是高点」，单块 maxBlockBuyBnb 不够醒目、两最大块之和才暴露「分两次拉」形状；阈值细扫 2.6 最优〔16 回合 Σ−0.418B，7 死单 + 7 小涨 + 2「大涨但 pnl 负」ALM/BPQW，误伤 4 张中涨 41~77% 无毕业级大赢家〕）；FP82=2026-12-13 简化清理：删除 3 条无激活源休眠显式激活臂 recent_buy_surge/steady_big_order/steady_low_density；FP81=T313 续三十三 做市买点帧门·持有人增长停滞臂 mm_holder_stall（holderTrendMedianUp==0——最近 8 块≈4s 内持有人数中位数没有上升，庄家停手、持有人开始退出；三窗 125 做市回合 MedianUp==0 的 9 回合 8 亏 Σ−0.35B〔6 死单 + 2 小涨 + 1 大涨「大A」仅 +0.0018 误伤可忽略〕；显式激活臂末位、激活方=普通做市币；2026-12-13 用户「如果持有者不涨，这个票大概率是不行的」「好，落吧」）；FP80=T313 续二十七 做市买点帧门·短时突拉后流动性消减臂 mm_burst_then_dry（FA 键 maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15：一个区块的买入总额 >=1.41 B 把价格短时顶上去、峰值那一秒之后每一秒的成交额只剩峰值的不到 15%——突拉之后买盘没跟上；显式激活臂末位、激活方=普通做市币；2026-12-11 用户「A/B 同时满足我认为就是一个短时间上涨后流动性消减，把 A/B 同时满足 落成一个门吧」）；FP79=T313 续二十五 持续上涨·参与密度低臂 steady_low_density（FA 键 actTradersPerBnb<=6.74：买点前 10 秒每 1 B 成交额的独立钱包数——成交由少数钱包贡献、没有散户参与，与大单买入同族：买入额度大而整体活跃度不好，参与者往往是弱庄；显式激活臂末位、★仅持续上涨一个类型激活（聪明钱子集类型 / 疑似弱庄不带）；2026-12-11 用户「“actTradersPerBnb <= 6.74” 可以先落一个门」，此前问「类型是不是要局限在 持续上涨 这一类上更合适？」）；FP78=T313 续二十一 续 持续上涨家族·大单买入臂 steady_big_order（FA 键 bundledAvgTradeBnb300>=0.168：买点前 5 分钟买入额 ÷ 捆绑有效实体数——买入额度大而整体活跃度不好，买盘由少数大单买家构成、参与者往往是弱庄；显式激活臂末位、激活方=持续上涨 / 聪明钱持续上涨 / 疑似弱庄；2026-12-11 用户「每一个策略，我认为不仅仅需要看数据，还是要想清楚背后的逻辑，因为数据量不大，怕出现过拟合数据的情况。这一批大单的票我看了，感觉门可以落，背后的原因是，买入额度比较大但是整体活跃度又不好，那就意味着参与者往往是“弱庄”。落这一个门吧」）；FP77=T313 续十八 做市买点帧门·两条点位形态臂：mm_fast_block_pull（区块角度拉盘过快 tradedBlkChg10Pct>=50）+ mm_pulse_leg（上涨腿一跳成形 riseConcentrationPct>=98）；显式激活臂末位两位、激活方=普通做市币（2026-12-11 用户「从区块角度（不是时间角度），拉盘速度过快的一批币，很容易高点接盘」+「进行继续优化吧，从新数据看，瓶颈在哪里？如果基于因子过滤，可以怎么做呢」）；FP76=T313 续十七 做市买点帧门·同块成对买入占比过高臂 mm_pure_pair_share（FA 键 bundle2WalletBnbSharePct>=92；显式激活臂末位、激活方=新做市类型；2026-12-10 用户问「同块 ≥2 钱包一起买的占累计买额 ≥92% 这个策略，回测了吗？」）；FP75=T313 续十三 前期买家已跑光臂 prior_buyers_gone（买点前累计买入>=0.03B 的钱包>=5 个、其中仍持有的占比<25% → 拒；阿喵特拉斯 0x5b4c79aa…7777 案「一看就非做市、流动性枯竭」；读门层快照全史 ticks 零 FA 键；显式激活臂末位、仅 famous 冷寂坑 / 信念坑激活；2026-12-10 用户「好，改吧」）；FP74=T313 续十 大单钱包已开始出货臂 mm_big_buyer_dumping（单笔买入>=1.5B 的钱包在那笔之后又卖出>=2笔 且 最近一笔卖出距今<=10s；AI / SAFUPILL 案「单个钱包买太多了，而且在持续卖出」；显式激活臂末位）；FP73=T313 续七 巨大购买块臂 mm_giant_buy_block（单区块买入额 maxBlockBuyBnb>=3B；SAFUPILL 案「一下子拉盘」）；FP72=T315 续十三 recent_buy_surge（见上方注）；FP71=T313 续五 mm_notorious_holder; FP70=T313 续四 mm_heavy_sell_pressure; FP69=FP68(dev_unwound U型)...; FP68=dev_unwound 留存比改 U 型（2026-12-07 用户裁定「尘0% 的也建议干掉，就是买的特别多全卖了，这个抛压估计能把盘面搞死」：留存比 devHold/devSelfBuy ≥50%〔还没走，未来抛压〕∨ ≤尘埃 1%〔全卖光，抛压已现〕两头拦、只豁免中间区间；见 armDevUnwound）。FP67=T311 集中度/静默卸货族流通量门槛（2026-12-07 用户裁定「流通量小但是持仓集中，这并非是坏事」——薄票天然高集中/大比例出货=跟进的散户离场非庄家抽血；bundle_extreme 与 holder_quiet_unload 加 lifetimeBuyVolumeBnb≥10 门槛，见 concentrationMeaningful；线值 10=初始值待校准）。FP66=T295 …；FP64=T294 最后一分钟买入靠尘埃单凑够笔数臂 dust_padded_crowd（见上方 FP65 注）；FP63=T292 持续上涨「高而短的上涨腿」两条显式激活臂（见下方 FP63 注）；FP62=T289 上涨腿「涨幅不平衡」臂 spike_end_entry（见下方 FP62 两行注）；FP61=T286 因子门「臂差集 ∧ 显式激活臂集」同类型崩溃修复 + 叠加式显式激活（2026-12-01 事故：unfired 自 T282 起 policy 同带 factorCheckArmExempt+factorCheckArmActivate → gateActivated allow 分支对 Set 调 includes 抛 TypeError → service fail-open 放行——T282/T283/T285 三次 unfired 集合回测因子门异常 105/105/72 条、unfired 信号全臂链失效且 rise_leg_absent/crowd_buy_in 零生效；另：全臂链类型传激活清单=常规臂链被整条替换的语义缺口。修=exempt 归一化数组 + 新 opts.armAdd 叠加式〔常规臂链照常 + 显式激活臂命中码并入有效拦截集，差集仍可撤〕，引擎按 fp 模式分派：skip→armAllow 替换式、其余→armAdd 叠加式；替换式/全臂链+exempt/纯全臂链三种既有形状 bit 不变）；FP60= // FP60=T283 买点正在下跌腿臂（2026-12-01 用户裁定「建议都接受，干吧」——steady 幸存面（PT104 砍 tc>35 后 51 票）riseLegSec 单调结构：riseLeg=0∧fallLeg>0 的 10 票胜率 20%/大亏 50%/三窗全负（−4%/−6%/−14%）/0 大赢家 vs riseLeg≥30 桶 35 票 ROI 30.5%/胜率 71%——判据 riseLegSec==0 ∧ fallLegSec>0（无上涨腿且处于下跌腿=「反弹确认」未成立的接刀形状）；键缺席 fail-open；显式激活臂（ACTIVATION_ONLY）仅 steady policy factorCheckArmActivate）；FP59= // FP59=T280e 买前涌入钱包过多臂（2026-12-01 用户裁定「作为 BP 过滤因子，就说 买前涌入钱包过多」——steady 三窗买前 30s 捆绑合一参与者 ≥12 的 16 票：仅 1 赢家 +0.109、三窗全负、大亏率 80%、中位 −17%；线值 12=分布 p90 外〔p75=7〕。FA 新键 crowdWallets30s：买前 30s 买入参与钱包数、同块+同额的多地址合一〔有组织扫筹不冒充散户蜂拥——act30 金额会被大单抬高，本键量真实人气〕；键缺席 fail-open 不冒充涌入；显式激活臂（ACTIVATION_ONLY）仅 steady policy factorCheckArmActivate）；FP58= // FP58=T267 老票临买复热臂（2026-11-30 用户裁定「把 ≥300s ∧ 近30s热（a30≥0.3）这一批滤掉吧」——ODDCAT 0x84ff…7777 案，见 T267 台账：基线 0e30e845 老热桶 71 票全 steady，ROI 2.76%/胜率 40.8% vs steady 其余 288 票 14.73%/53.8%；用户理念「票老且冷（叙事认同范围不大），但是靠临买入一波热度上来的，所以一上来大概率就挂掉」+「只针对持续上涨趋势这一臂」=显式激活臂（ACTIVATION_ONLY），仅 steady policy factorCheckArmActivate；判据 tokenAgeSec≥300 ∧ actTotalBnb30s≥0.3（fire 因子表透传零取数；贴线带 [0.28,0.32] 10 票 +5.29% 整体不差、线外 0.301/0.303 两赢家 +0.145 留 A/B 对照线 0.35）；FP57=T256 top2_extreme 臂退役（2026-11-29 用户裁定「撤吧」——T259d 预留修正后 top2 双窗全档净正：集合窗 [70,80) 18 票 67% 胜率 +0.587 / w1003 [70,80) 34 票 +0.789、≥80 21 票 +1.262——70 线坐正桶、任何线无负桶；高浓度区极端双峰〔1a08 +0.525 top2=99 vs d896 −0.112 top2=88〕fire 时刻不可分；当年 38 票 36 损校准=未修正口径+单窗，证据不再成立）：臂函数/常量/门行/链挂点/导出整链删除（历史行归类留 FACTOR_GATE_CATEGORY_BY_ID 条目；top2HolderCircPct FA 键保留=观察键）。FP56=T259b 空窗分界形状线收紧到 ab53 形状（2026-11-29 用户裁定「收紧到 ab53 形状」——引擎 A/B 反证 45/75/1.5×：拦 7 票省 0.093 vs 误伤赢家 0.469 净 −0.37B，三轴全交错不可分；权威 fire 快照 ab53=gapSec 96/ratio 94.86/rr 465.38，逐票试线唯一净正=只拦 ab53）：45/75/150 → 95/90/400。FP55=T259b 空窗分界形状臂落因子门（2026-11-29 用户裁定「45s/75%/1.5× 这个我希望落为因子过滤门，不是落到因子表达式里头」——从 v73 包腿尾子句撤出改门层臂；显式激活臂〔ACTIVATION_ONLY〕，steady 唯一激活方）。FP54=T259b 拆单臂改绝对值带（2026-11-29 用户裁定「我觉得看买入BNB绝对值吧」+ d64e 小额占比虚高案）：判据从占比 [15,30) 改为拆单买额 [0.3,1)——双窗绝对值轴一致净负 28 票 21 损 −0.609B（V69 ≥0.3 12票 10损 −0.288 / w1003 [0.3,1) 17票 12损 −0.326）；<0.3 小额拆单=噪音不拦（d64e 0.188B 放行）、≥1 大拆单=主力吸筹带（w1003 +0.888，a2dc +0.962 在内）放行；占比键 splitBuySharePct90 保留展示不进判据。FP53=T259b 拆单撑盘带臂 split_buy_mid（2026-11-29 用户裁定链：GMGN 捆绑研究第七线唯一跨窗存活信号「连续买入判捆绑」→w90×占比[15,30) 双窗一致净负 26 票 20 损 −0.399B；<15 噪音/≥30 强庄吸筹正形状）——激活通道=factorCheckArmActivate（wash 同款）。FP52=T259b wash 臂对倒钱包线 4→6（2026-11-29 用户裁定「好」）：t253b-wash 30 票误伤面复析（基线 bt-v350 × wash 拦截）——11 误伤 +0.405 里 wc=4 档真阳密度过高（0x1361 −0.094/0x59ba −0.049/0xc4f9 −0.038 都在 4 钱包档），网格唯一净正候选=wc≥6（释放 10 真阳 −0.338 换回 9 误伤 +0.399，净 +0.061；wc≥5 净 −0.15、ratio>85 全系净负）。FP51=T255 修正 fam_holding_thin 总买线 3→2（2026-11-28 用户裁定「修吧」+「修了后也先不用再回测了」）：案源 0xb2ada41a——famous 在场 2.2875B 自卖比 0（重仓背书）被 3B 线判薄盘、wash 版 +0.2555 被洗；命中面 [2,2.5) 桶豁免净 +0.099（救 1 赢 +0.256、放 3 损失 −0.156），[1.5,2) 8 票全损失保持拦。FP50=T256 参与结构三臂（2026-11-28 用户裁定「slope ≤ −0.05 跟 ratio ≤ −25 结合用如何？然后再加 bundle ≥ 70 以及 top2 ≥ 70 吧」——持有者趋势流失（斜率∧增长率联立）+ 捆绑簇/前二持仓极端集中）：fire 因子表透传零取数（wash 同款）；键源=holderTrendSlope/holderTrendGrowthRatio/bundleClusterHoldCircPct/top2HolderCircPct。线扫描（440 票 fire 快照）：AND 联立 44 票/42 损失(−2.071)/2 赢(+0.013)；bundle≥70 19 票/18 损失/1 赢(0)；top2≥70 38 票/36 损失/2 赢(+0.077)——三线并集 47 票/44 损失；两族互补（趋势族 60 票 ∪ 集中度族 43 票，集中度独有 12）。臂在常规臂链（'all' 类型照拦，链序末位=宽形状臂让位具体臂）+ steady armed 激活（factorCheckArmActivate 追加）。FP49=T253b 反作弊识别·对倒钱包簇臂（2026-11-28 用户裁定「落因子过滤门……反作弊识别类别……激活这个门控」）：买笔占比>80 ∧ ≥0.02B 双向成交钱包≥4 → 拒 wash_wallet_cluster——高买占比外表下同批钱包自买自卖（机器对倒盘）；臂恒算展示（anti_cheat 类别门行）、不进常规臂链（'all'/'cheatOnly' 拦截集零变化），仅 policy factorCheckArmActivate 显式激活才拦截（steady_trend_climb 现行唯一激活方；案源作弊票 0x1361 买笔81.6/wash4、0xe377 87.1/wash8 双双命中，19 票栅格 −14.82%/省 0.563B/误伤 3 碎肉）；键源=FA buyCountRatioPct/washWalletCount（fire 因子表透传，零取数）。FP48=crash 形态复核迁因子门（T243，2026-11-26 用户裁定「crash 形态复核（纯代码：无回调 + 无换手的单边下跌）没有必要做复核了吧，直接就是作为一个因子门不就好了」）：judgeCrashForm 从 BP 因子应答器（BPF2）整体迁入本模块成普通因子臂 crash_form——数值提示臂四选一 ∧ chg5≤-1.5（无回调）∧ 尾 10s 买=0（无换手）∧ 尾 10s 有卖 → 拒；挂在臂链末位（前面各臂都没命中才轮到=原 BP 位置可达的同一批形状），不进 CHEAT_CLASS_ARM_CODES（cheatOnly 类型让位，与 crash_numeric 同约定）；BP 因子代回到只评塞单门（BPF3）。FP47=entry_shape 两因子化（2026-11-24 用户裁定「把一部分 Jev 门改为因子门……有一些地方 Jev 执行的也是死板的计算，使用因子反而更加稳定」+「A 档这几个全都搞吧」——判据已全部数值直供、Jev 只做比较的题改纯代码因子；FP47a judgeMaliciousDump=BP69 malicious_dump 桶四腿/单鲸版/相邻两块臂/贴锚臂（BP82）/总成交额豁免（BP78）代码化；FP47b judgeCrashNumeric=crash 数值判序（急跌进行时 chg5≈chg10 同深/趋势打断三口/臂 A/臂 B 判序四步制）代码化，「无回调+无换手」形态复核（价格拱归纳）留 Jev 兜底——**BP 题面不动、BUY_POINT_QUESTIONS_VERSION 不 bump**（FP 灰关/漏判时 Jev 照判全判据，BP68「E 通道保留兜底」同哲学）；拦截在门链最前=省 AF1+cheat+BP 整次 Jev 调用。FP46=oversell_residual 沉寂豁免（T235，2026-11-24 用户裁定「这个庄的洗筹码的手段，洗完了后沉寂要比较久，可以通过买入前的沉寂时间豁免」——案源 神龙犬 0x3beb…7777：账本零买入钱包 09:24:14 低于发行价卖 1.4481B（curve 外筹码 transfer 分仓指纹）→ 58s 沉寂 → 09:25:12 苏醒买波触发 P1 → FP29 拦 → 前向 +960% 毕业）：oversellSecToAnchor（超卖户最后一笔卖距锚秒数）≥ 55 → 不拦——洗筹离场与买点间隔足够久=洗筹阶段已结束、新一轮启动非接刀；null=证据缺席不豁免保持拦〔FP33/36/39/42/43/45 惯例〕。198 命中面扫描（182 全 factorCheck 实验去重）：≥55s 豁免面 47 行=21 票含 3 mega 赢（3beb +960/7c3ad817 +688/f82b045c +298）+2 中赢（+59/+35）、深跌 5 行多为赢家回撤（唯一坏例 4d31428c flat→-25）；<30s 保持拦面大赢率 4.7%（贴锚出货=接刀盘核心猎区不动）；55s 线与 stall 断流卖腿同族（非类整数线）；60s 最干净但案源 58.2s 恰好被挡。台账 T235+T197 补档。FP45=FP27 换手豁免（T230，2026-11-24 用户裁定「这个门应该是拦截 top 持有者砸盘，但这个 case 其实就是换个手」——GWC 0xb712…7777 波钱包 8s 止盈 23~32% 留仓 68~77% 被误拦、锚后 +900% 案）：top5 每个 60s 窗卖出大户都是窗内净买入者（bigHolderSellerMinBuyRatio60 ≥ 1）→ holder_quiet_unload 不拦——先买后卖留仓=换手/止盈非离场砸盘；null=证据缺席不豁免保持拦；170 命中面扫描：豁免面 fwd30m 中位 14.9% vs 保持拦 7.3%（单调梯度 7.3→14.9→19.1→22.2）。FP44=停滞再启动通路（T210，2026-11-22 金狗 中文房间 0x76b0dc29…7777/铁匠 0x39ed13cc…7777/胖橘貓 0x2335bc48…7777 低活跃误拦案，用户裁定「这个策略从来也不是为了召回所有的好票，只是给一个好票模式一个通路」+「这个通路跟 burst 一样，豁免前面的 cheat/unhealthy（可能会有一些 bad case 但是再看）」）：形状=最后 ≥30s 静默段的出口行是非尘买单且孤笔且信号锚在其上 ∧ 沉寂 ≥60s ∧ 沉寂前独立钱包 ≥12 ∧ 仍持仓者 ≥6 且占前期像样买家 ≥55% ∧ 锚前 ATH<80% ∧ 出口行前总成交 <5B（stall-restart.js 单点，原料=cheat 快照 stallRestart* 九键）；命中时**低活跃五臂整体让位+burst 弱波臂让位**（「低活跃」是沉寂本身；弱波与低活跃同一逻辑=小流量推不翻低活跃），散户 PVP（像样买方缺席——四窗 19 张零右尾）与其它臂照常；活跃度前置门侧同形状走 restart_exempt 跳过作弊门直进 BP（CheatCheckService）。四窗 6.5 天面：83 张松口径形状票→严口径命中 14、补丁后能通过 9（翻倍 4）；无灰度键（FP39/42/43 先例，用户直接裁定）；Jev 题面/state 零改动。台账 T210+金狗 JG-37。FP43=launch_fail_dead 换手豁免腿（2026-11-22 登天猫 0xf38f48cf…7777 案，用户裁定「launch_fail_dead 门，做跟大户买入门同样的豁免」+「确保这个票，在所有门能开的前提下买入」）：FP28 臂加 FP42 同款三键豁免（首波 as-of 全清仓 ∧ 后波 ≥2 家持有 ∧ famous 所在块买入占比 <15%）→ 不拦——早窗点火相位（ath 未爬过 40 线即 fire）与「启动失败死盘」同形，但换手结构自证传播力（首波 sniper 走光+后波有机接盘）。案源：登天猫首评 @19.2s ath 33.5<40 被 FP28 拦（FP42 豁免 big_buy_defer 后首拒点漂移到 FP28=本腿），豁免三键全真（首波清仓✓/后波持3/fam 0%）；FP 全关对照臂（bt-v180）同锚买进 +256%。首评过后 fpRetry 不再发生=T198 arb_bot（26s 机器瞬时库存窗）路径自然绕开。null 任一=豁免证据缺席不豁免保持拦〔FP33/36/39/42 惯例〕；无灰度键（同 FP39/40/42 先例）；豁免线与 FP42 共线（BIG_BUY_DEFER_EXEMPT_* 同源改须两处同改）。台账 T209；FP42=big_buy_defer 换手豁免腿（2026-11-22 JG-32f 立法，用户裁定「go」；用户框架原话「前期 sniper 走光，有人接盘（初步证明了传播力），但接盘的力量不能是 famous + 跟单买入，否则就成了 famous 收割票」——只用于本门豁免场景）：豁免条件=首波（开盘 10s 内买 ≥0.1B）as-of 全清仓（净持≤10% 买）∧ 后波 ≥2 家持有（净持≥50%）∧ famous 所在块（≥2 买钱包）买入占比 <15% → 不推迟直接放行。域内 2×2 验证（182 tmp-jg32f-domain.cjs，FP32 域 374 拒点四窗）：B∧fam<15 n=16 stall +1.62B（唯一正组）fwd 中位 54.6% 肥尾 2（登天猫 918/Greg 222）；B∧fam≥15 n=8 stall −0.20B 零肥尾（B' 臂端到端 5 负 1 微正=丁真/女大/人生指南/MEME 全拦在豁免外）；非 B 组 350 张 stall −4.5B=豁免严格限 B 不外溢。全域独立门已否证勿重提（famBlkBun 无条件分层无判别力+杀金狗尾部，金狗重合 5/30=干净换手型子族）。新键源=buy-point-snapshot launchDefer 三锚扩 firstWaveCleared/laterHolders/famBlockPct（roster 缺失 famBlockPct=null）；null 任一=豁免证据缺席不豁免保持拦〔FP33/36/39 惯例〕。无灰度键（同 FP39/FP40 先例）。台账 T208+金狗 JG-32f；FP41=even_split_crew 实体口径豁免（2026-11-22 JG-31 立法，用户裁定「捆绑购买看成是一个钱包」+「直接立法快速推进先粗糙」：臂加豁免腿 holderHHIEntities ≥0.10 → 不拦——同首买块捆绑钱包合并成实体再算 Σ份额²（用户理念原话「这个门主要是控制在交易中筹码完全分散无主力的票，但如果聚合购买说明多个钱包实质是一个，这与基本理念违背」：本门的对象是『实质主体』而非钱包数，聚合购买的多钱包=一个主体，钱包口径 HHI 把『一个主体分 N 路进场』误量成『N 独立持有者均分』=度量与理念错位，实体口径是忠实度量而非放水豁免）（GMGN 捆绑行为单位口径复现：ZKind 0xa79e 锚同块 6 钱包 0.1B 档全走 GMGN 路由 to=0x1de460f3 gas 全 1M，散户 HHI 0.0746→合并 0.3475=新实体接管 51% 主力盘；等额/等量指纹〔T74/T172〕对滑价序列判不出；FP14 whaleWallets 同块并实体先例同构）；null=豁免证据缺席不豁免保持拦〔FP33/FP36/FP39 惯例〕。全域验证（182 tmp-jg24-fp22-ent.cjs，w1003+w1019 even 命中 161 行）：豁免面 43 行 fwdPeak 中位 +10.8 vs 照拦 +1.7、≥50% 密度 3 倍、零深亏峰、跨窗稳定；单臂真实放行 4 行=ZKind +256%（本尊）+国际脸/0x2bb16aef/만세 三险票知情；伤害面=币安锁型拉高中段簇在场秒砸时点（16 采样 6 豁免 1 个 120s 内遭大卖）知情留档；反证=正票系（不对劲/猫厨师）40/41、6/6 仍拦。新键源=cheat-snapshot holderHHIEntities（firstBuyBlockOf 同首买块合并）→ buy-point-snapshot chip 切片透传；不进题面/state/FA 投影。台账 T207+金狗 JG-31；FP40=tail_no_buyer_pressure 深破豁免（2026-11-22 一姐案 JG-18 续，用户裁定「tail_no_buyer_pressure 同样豁免破发」：FP26 臂加同款豁免腿 launchMinVsFloorPct < TAIL_KNIFE_BREAK_EXEMPT_VS_PCT（与 FP39 同一把线 -10）→ 不拦——深破=跌穿发行价 10pt 跌无可跌，「跌完仍无人接」的下方风险模型同样不再适用；null=豁免证据缺席不豁免保持拦。三窗验证（tmp-fc23-tnb-fwd.cjs 182，单臂拒行 304 首拒行票锚后 30min，w1012 冷窗无单臂拒行）：深破层 51 票损耗最轻（中位 fwd −4.3/深跌仅 1 票〔0xe8cb 吕吕 −39.7 锚后价维度，实际买入走 stallClose 止损 −0.07 级=FP26 原档案案源票知情放回〕）vs 浅破层 117 票较重（−10.2/深跌 2）=与 tail_dip 面（FP39）同构分层方向；右尾薄（0x6d7b minVs−21.4 peak +100%）但期权语义同源。案源链：一姐 FP39 单票实证（cf51c210）t1 被 FP26 接棒拒（15:42:05 尾5s买1∧30s卖5）、t2 即使触发 FP26 同命中（15:42:31 win30卖6∧尾5s买0）——同域围堵臂族二连豁免；一姐 t1 时刻 minVsFloor −5.45 浅破仍拦=线内知情。gates tail_no_buyer 门行 value 加破发%；无灰度键（同 FP39 先例）。台账 T206b+金狗 JG-18；FP39=tail_dip_knife 深破豁免（2026-11-22 一姐 0xfc23…7777 案 JG-18，用户裁定「基于破发的情况豁免 tail_dip_knife——基本到了很底部，没啥可以跌的了」：臂加豁免腿 launchMinVsFloorPct < −10（锚窗滚动最低 vs 地板锚深破 10pt，FP16/FP25/FP32 深破豁免 G1 五连收线同线；CD412 破发豁免 ≤0 是拦方向另一族先例）→ 不拦——破发=这轮下杀已跌穿发行价、下方空间结构性有限，「从高点崩塌进行时别接刀」的风险模型不再适用；null=豁免证据缺席不豁免保持拦（FP33/FP36 fail-closed 惯例）。三窗跨验（bt-v164/w1003 热+bt-v159/w1019 中+bt-v155/w1012 冷，单臂拒行〔arms 恰只含 tail_dip=豁免后真正放回形状〕per-token 首拒行锚后 30min 前向收益）：深破层（<-10）183 票损耗最轻（中位 fwd −3.9/深跌 ≤−30% 仅 2 票〔−34.8/−45.2〕）而浅破层 [-10,0] 306 票最重（中位 −14.0/深跌 10 票）=「刚破一点还在跌的路上，深破才是跌无可跌」分层方向与用户语义精确吻合；右尾 5 票 ≥+100%（一姐 +585% fwd/+607% peak 领衔、0xe7b1 +587%/0xbb7b +124% fwd/+424% peak）=FP33 同款期权结构；敏感性：线放 ≤0（CD412 同线）面翻倍至 489 票且浅破层损耗最重不取；0x6dc1（−9.66，peak +107%）卡线外留拦=知情代价。案源：一姐 15:42:32 P1 第二次触发被 tail_dip_knife 拒（minVsFloor −11.21/chg30 −32.8），预算 2/2 耗尽后 15:43:02 主升 burst 0.76B 单秒穿 28.5% 域（debounce 末笔重读吞窗=必然机制非问题，用户裁定），价格 +350% 毕业零成交。无灰度键（三窗验证毕+用户直接裁定，FP36 同款先例）；gates 门行 value 加破发%展示。台账交易 T206+金狗 JG-18；FP38=T205b 三反锚撤回（2026-11-22 v174 对拍否证——A 纯卖触发/B 复活已展开/C mbc≤2 三腿标定 41.9%→50% 但重放反降 39.9%/+1.17 vs v173 41.9%/+1.41：C 腿代理失真切正脸 28 票 +0.35、三键保真漂移漏切 55 张坏面；「留痕 metadata 标定→运行时快照实现」链路结构性不可靠+Jev 重掷面不稳；撤回=放行条件回到纯 isColdStage(ath<80)；FP37 仅存在于研究臂 v174 未投产；勿重提同族提案除非键保真先解）；FP37=T205b 阶段放行三反锚（2026-11-21 用户裁定「落 ABC，胜率保持的高一点」——T205 对拍增量面 215 票（both−ctrl）胜率 41.9% 净 +1.408，三个坏面刀口组合后 110 票胜率 50.0% 净 +1.838 双升；**只作用于 stageCold 放行路径**（actStageColdExempt 开且未火过时才评，火过票/非放行票行为不变），三腿全 fail-closed（证据缺席不释放）：A=触发窗买方在场 nearTail10BuyN≥1（=0 纯卖漂移触发的信号不释——20 票 20% 胜率 Σ−0.243 零尾；⚠GWC 原案 0xb712 即此形状=知情代价，重放中它本就死 FP27 top5 卖 0.164B 轻出货臂，救赎在 FP27 攒批另案）；B=窗口真静 idlePct≥40（<40=放行时复活已全面展开、追进行中的泵不释——56 票 34% 胜率 Σ−0.471 零尾）；C=同块买入波在场 cd.maxBlockBuyCount>2（D3.35 数值锚代理 cheat levels sameBlockBuyWave=0 死区——Jev 答案 FP 时序拿不到；代理标定：mbc≤2 面 60 票 33% 胜率 Σ−0.02 与 sbwLv=0 面交集 46/49，mbc[3,4] 段 112 票 43% Σ+0.99 是肉必须放线不可上移）。否证留档：D=ath[40,80) 段收回净额亏（切面 +0.209 在切盈利质量）不落；A∪B∪C∪E(curVs<10) 胜率 59.3% 但净额跌破基线不落。灰度键 rides actStageColdExempt（无新键， attribution=v173 vs v174 对拍）；台账金狗 JG-15+交易 T205b）；FP36=T198b arbBot 持筹垄断臂流通腿豁免（2026-11-21 案源 0x2ee9…7777 误伤票——两镜像 sandwich_bot〔0xedcbcc31/0x073c01e7，等额同块差 ~30 log 位全天往返、30d 画像 3k 笔/1.5k 票/胜率 23-28%〕锚点瞬时库存 31→35% 被「机器坐筹」误读，5 分钟后两波砸给拉升、锚后 ~6.9×；信号页已加 ⚙️机器钱包图标记同窗落地）：流通小时「在场流通占比」被小分母放大、机器占总供应比例小（0x2ee9 流通 13.7%×35%≈总供应 4.8%）垄断名不副实砸不深——**arb_bot_holdings 加流通腿：chip.circSupplyPct <16.5（FP22 同线）豁免放行**；四窗验证（v164 热窗 419 命中行 metadata 真值+182 replay 老三窗 v159/v155/v145 现存真身 14 命中）：深跌分离稳健——放回面（流通<16.5）288 行前向 **0 票 ≤−30%**（最差 −26.9%）vs 保留面 130 行 15 票深跌；右尾集中热窗（放回面 ≥+100% 9 行全在 v164）；期权结构知情：冷窗放回面 9 行 ret30 全负 0 右尾=损耗面、期望靠 0x2ee9 单票撑（纯成交面 31 行约打平）；敏感性线 10/12 丢右尾（0x2ee9@14.5/Username123@16.1）；null=流通证据缺席不豁免保持拦（FP33 豁免 fail-closed 惯例）；无灰度键（四窗验证已毕用户直接裁定立法，FP22 流通腿同款先例）；台账 T198b）；FP35=T205 活跃度阶段前提+尾部接刀量腿（2026-11-21 金狗 GWC 0xb71209cb…7777 复活拉回误杀案——死盘 56min→0.84B 真金复活→4 笔尘埃卖 0.164B 在空簿打出 -6% 被 tail_dip_knife+act_low 双拦，锚后 +932% 毕业；用户两原则：①活跃度拦截的价值在「火过一段时间后 low=流动性失去」，前期（未火过）不该管——**act low 家族加阶段前提 isColdStage(athVsLaunchPct)=锚前 ATH<80（FP27 同线，共享线 act-stage.js）时 low 五臂让位**（ultra 刻意不受影响=协同出货是当下事实非静默语义；ath null=照拦 fail-closed；灰度键 buyPointCheck.factorCheck.actStageColdExempt 缺省 false）；②量极少的跌不是从高点下来的——**tail_dip_knife 加必要腿锚前 30s 卖额≥0.3B**（TAIL_KNIFE_MIN_DIP_SELL_BNB，CD401 像样卖压同线；灰度键 buyPointCheck.factorCheck.tailDipVolumeLeg 缺省 false；win30 缺席=臂不触发）。同原则贯通 AF1 reject_low 与 cheat 分级门 E 通道（cheatCheck.gate.actStageColdExempt，CheatCheckService/cheat-grade 侧）——低活跃票的最终守门员是 cheat E 通道，不贯通则 FP/AF1 放行的 low 票死在下游（新 snapshot 键 cheat derived.athVsLaunchPct 地板锚）。三窗面（bt-v164/159/155）：act 语义拒绝 2054 票 ATH<80 带右尾 8.7%/死 63% vs ≥80 带 6.5%/71%（未火过带全面更肥；金狗 30 票 9 票 ≥100% 右尾死于此面）；量轴：td+act 双拦∧卖<0.3∧ATH<80=149 票右尾 9.4%/死 44% 全场最肥（纯 td∧卖<0.3 131 票 4.6%=量腿单独放行价值一般、与阶段前提交集才是肥面=空簿漂移让 act 与 tail_dip 同时误命中的同源误读）；台账金狗 JG-15+交易 T205）；FP34=JG-6c 豁免族扩两臂（2026-11-21 用户裁定「只豁免 tail_dip_knife + tail_no_buyer_pressure」：983 票全集首拦行伴随臂实证两臂互为同域围堵主力[130 张重叠/tail_no_buyer 伴随 16 张在 JG6 面]，lifecycle 两臂拦截极准[42 张仅 2 右尾]不进豁免族、act 族不进[首拦行零伴随命中只挡加仓路径]；灰度键/九腿形状/null 语义同 FP33 不变；留痕新增 verdict.tailNoBuyerExempt+trace.tailNoBuyerExempt）；FP33=JG6 tail_dip 有机盘豁免（2026-11-21 金狗 쿠우타 0xc0e896dd…7777 案——金狗集合 30 票 25 拦引出「因子门合理性」专项：T182 尾部接刀臂 w1003 被拦 375 票里右尾 9%（32 票 ≥+100%、金狗 6 张全头部）真实存在但流量筹码轴（trendFactors AUC 扫描）与做市商痕迹轴（cheatDerived AUC 扫描）双双分离不足（最佳单键 AUC 0.73、组合后右尾覆盖 60-78% 必然带 26-46% 主体误伤、命中主体一半死透）→ 用户五轮肉眼精化迭代出「有机盘豁免」形状：**tail_dip_knife 命中时九腿全真豁免放行**（washPairCount=0 无对敲〔null=零对敲与 0 同判〕∧ noBuySellPct<10 无 insider 抛货 ∧ holderHHI<0.2 筹码分散 ∧ totalBuyBnb∈[3,8] 量级带〔**上界 8=零损失强腿**——右尾 10 票全 ≤7.6B、巨量主体 22 张被滤=「量特别多注意力释放完毕」用户判据〕∧ routerEntryBuyPct≥60 散户通道 ∧ top1BuyPct<15 无大户主导 ∧ sameBlockHoldCircPct≤60 无捆绑持仓〔cd 口径替代 FA bundleClusterHoldCircPct——Eagle 反例 83.2%/쿠우타 53.1%/SI 20.5%〕∧ famousTraces.groupBuyBnb≥0.1 famous 参与〔**杠杆最大腿**——损耗面 w1019 10→2/w1012 10→6/w1003 主体无一 ≥30% 峰全死透止损干净；放弃的 3 张全在 +103~208% 低段、保住的 5 张全 ≥+494% 头部〕∧ famousCohortMaxWallets≤3 famous 无重跟单〔kroea 反例=4 vs 쿠우타=3〕）；**三窗跨验（w1003 bt-v164/w1019 bt-v159/w1012 bt-v155——w1103 实验早于 T182 上线无拒行）**：右尾 5（+494~+1030%）/损耗 21（其中中国奶娃/地鼠有 cheat 拉黑白名单+清仓联动快刀、4 张 40-77% 中间带）=期权结构（平时小额损耗换行情日爆发，粗估 0.2B/票 30% 兑现三窗净 +1.5B）；AF1 门链验证：28 张命中 27 张 act=mid/high 全过（T182 触发域=急跌中有成交天然不 low，AF1 与本形状正交）；门链时序验证：右尾 5/5 首个纯 tail_dip 行在场豁免即成交（洛天依首行 big_buy_defer 双臂、45s 推迟窗后 11:33 纯行）；「其他臂兜底损耗」否证（libido/持枪仓鼠 fam_low_exit 命中晚于首买 1 分钟=时序错开先买后被砸）；「距 famous 末卖」不可成腿（损耗组 1~57s 与正例组 55~59s 同分布——libido 的 famous 是砸盘主角/쿠우타 是 8% 小配角，盘面锚不可分）；灰度键 buyPointCheck.factorCheck.tailDipOrganicExempt **缺省 false=关**（enableTailDipExempt opts 透传）；null 语义=豁免证据缺席不豁免保持拦（宁拦不冒充，各腿 typeof 校验）；**新 snapshot 键 famousCohortMaxWallets**（famous 任一买块内非 famous 独立买钱包数 max——人头口径与 famousFollowBnb 金额口径刻意分开）；台账 JG-6（金狗）+交易台账 FP33）；FP32=T201 大户推迟臂 big_buy_defer（2026-11-20 행복의 날개 0x7b0c9b1b…7777 案引出——用户裁定「放到因子过滤模块后，才能支持比较复杂的策略（后续的改进）」选 A 形态迁移：ladder v34 G2 大户推迟门自条件串整段迁入本模块，T180/FP17 同款迁移先例；判定线与条件串时代逐字一致（≥0.79 档→首笔交易+45s、≥1 档→60s、深破<−10 豁免），键源 buyDerived.launchDefer 三锚=FA launchBigBuyBnb（0.19 线+T172/T173 同块等额合并镜像）/sinceFirstTradeSec（T149 首笔可靠买价锚镜像）/launchMinVsFloorPct（T145 锚窗版直传）；键缺席不评=放行（launchSquad 同约定）；⚠消耗语义变化（用户知情）：FP 拒=fire 已消耗 maxTriggers+T110 桶，推迟窗近触发现在落行留痕可定位（此前 condition 层零留痕——本案排查需逐 tick 手工重放条件串才能定位即此痛点）；台账 T201）；FP31=fam_holding_thin 中等跟单豁免（2026-11-20 bt-v163 对拍 5 张方差票引出 famous 跟单研究——YC 案 roster 漂移误拦暴露 thin 分支、用户假设「不怕 famous 砸盘怕跟单卖压」四窗 98 票 famous 在场票真重放验证：宽定义〔首买后全窗非 fam 买〕fam<0.2∧跟单≥1.5 唯一负组表面支持，但用户裁定**slot 级窄定义**〔同 slot+2 内非 fam 买，block 差∈[0,2]≈2.25s〕归因更干净——宽定义把远端独立买入错归因〔蚊脑 0x..宽 3.39B 窄仅 0.002B〕；窄定义下 fam<0.2 域呈 **U 型非单调**：零响应 <0.05B 5 票 win20%〔对倒无人问津〕/中等响应 [0.05,0.2) 7 票 **win71% 最好带**〔有机热度〕/重跟单 ≥0.2 13 票 win31%〔泡沫〕；fam≥0.3 大买域跟单再重也正〔29 票 Σ+2.07 memes/PIKACAT 在此〕=「不怕 famous 砸除非买很大」半句成立；famous 老仓〔首买距锚>180s〕17 票 win82% 最稳；用户裁定「中等跟单 0.05~0.2 可以先豁免」——thin 分支〔soldRatio<0.7∧totalBuy<3∧wallets>0〕命中且 famousFollowBnb∈[0.05,0.2) → 豁免放行 branch=fam_holding_thin_exempt_follow；**新 snapshot 键 famousFollowBnb**〔famousTraces 同源：群体首买 block 起 3 slot 内非 fam BUY 合计；首买 block 缺失→null 豁免证据缺席不豁免保持拦宁拦不冒充〕；thin 四窗成交面仅 3 票存在感极低=本豁免主要价值在前瞻保护+YC 类 roster 漂移误拦的减害；豁免带两端外〔<0.05 零响应/≥0.2 泡沫〕照拦；台账 T200；FP30=机器持筹垄断臂（2026-11-20 用户裁定「arbBot 持仓占比直接落因子门」：arbBot 组净持筹占在场流通 ≥30%〔D3.35 Σ正净分母；snapshot 注入钱包集（GMGN 画像 arbitrager/sandwich_bot/wash_trader 并集）service 进程启动预加载静态快照——**信号路径零查库**〕→ 拒 arb_bot_holdings——「机器坐着筹码」存量口径死盘：套利/三明治/洗盘机器组合计坐掉三成在场流通=无有机持有人纯机器互吃；**流量轴结构性失明的补集**——机器买完停止买入后流量降回 11~18% 但筹码坐着（0x788fd8a9 流 11%/持 45%、0x64ed2dab 流 9%/持 61% 类形状只有本口径可见）；案源链=0x4fe71b 庄 55s 脉冲案引出用户洞察「不能光看参与者，得看买入点位的持仓比例」——持仓口径把流量同形的赢/输分开（28ad top1 29%/正持人 8 筹码摊开 vs 死盘 top1 36~76%/正持人 3~7 坐着等接盘）；四窗跨验〔w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145〕23 票 6 胜净 −0.23 **四窗全负**（−0.15/−0.04/−0.01/−0.03）零大赢误伤（28ad arb 持 24%/ba5e 0% 天然门外=与流量版 r60/arbBot 流量轴的本质差异）；线值 30=四窗校准（10~30% 带 +1.93 正不带中间带）；净额可负（组清仓离场恒放行）/null 容缺不拦〔钱包集未注入/wallets 空〕/空集 fail-open 臂钝化；同轮发现存档（memory router-entry-gate-not-viable）：流量版 arbBot≥20% 18 票 −0.29 四窗全负（攒批并入本臂域）、arbBot 流量 (0,5%)=全场最优带（正向倾斜候选勿拦）、画像占比/gmgnUser 占比=有梯度无负袋（28ad 永在大头格=人群质量轴负端不可拦的结构性天花板）；台账 T198；FP29=分仓出货残局盘臂（2026-11-20 CI 0xf818ac2c/MOLLY 0xd657ad14 工厂流水线死盘取证立法——用户点「味道很像」深查出同一生态：CI creator 0x6ce58d1f 三天发 92 票的 flap 工厂、MOLLY 出货户 0x04d7cae5 买 0.246 卖 1.321（筹码全来自 creator 链上 transfer 分仓）+ 三胞胎等额同块对倒 0.247×3 + 真实外部买方=0，引擎买入后 90s 断流 stallClose 离场 −26%/−33%；用户裁定立法「这个需要立一个门……放到活跃度检测这个环节，或者在因子过滤环节拦住也行」→ 研究三轮收敛（等额簇/self-wash 无分离力否证、「同步卖出」腿买点不可见结构性不可用）→ **落 FP 因子门（纯代码数值臂，挂点=门链最前省 Jev+零判读模糊，CD400 先例路线）**：**oversellBnb≥0.5B（超卖钱包合计——单钱包卖 ≥0.3B ∧ 卖>买×1.5=curve 外筹码来源账户，transfer 分仓在买卖账本上的唯一可见指纹）∧ anchorWalletN≤12（锚窗独立钱包数=微型盘无真实参与者群体）→ 拒 oversell_residual**——「活跃度是自产的」：分仓账户在出货+盘面参与者极少，对倒制造的假活跃骗过 act 门。四窗跨窗验证〔w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145〕**9 票全负零正票 Σ−0.147**（MOLLY −0.0654/ZEC −0.0627/OOC 超卖最重 1.44B/BI 1.20B/nissan/岳不群 OOC ZEC calico FROGE FLOW 平），与 FP26/27/28 命中面零重叠净增量 8~9 票（MOLLY 或被 FP28 先拦）；**两腿缺一不可=组合分离**：超卖单腿 92 票 Σ+0.71 正（creator 预留筹码兑现遍地——Tiltpad +0.246/ASTER +0.15/PIKACAT +0.28 正票都有「买 0.00 卖 0.3」钱包）、钱包≤10 单腿 114 票 Σ+1.21 正（小盘本身非空头信号）、合取才全负；敏感性：钱包 12→14 翻正（Σ+0.047，13/14 钱包票有真实参与者群——**钱包 ≤12 是硬腿**）、量线 0.4 引 2 正票 Σ0.023/0.6 丢 4 票=0.5 最优带；同轮否证勿重跑：**等额同块买入簇**（56 票 26 正 Σ+1.35——GMGN 跟单生态常态，memes +1.43 即 7 钱包等额 0.11 跟单）/ **self-wash 同钱包先卖后买**（11 票 3 正 Σ+0.29）均无分离力不可立法；**「同步卖出」维度买点不可见**（三胞胎 07:32:01 才同块卖、买点 07:31:54 看不到——只能做卖出侧信号 T161/T167 同族，买点门结构性用不了）；**CI 型（纯对倒无 transfer 超卖）不在域内=知情缺口**（CI oversell=0：creator 0.625/0.497=1.26 倍、对倒手 0.889/1.004=0.88 倍均真实买卖闭环）待 creator 维度（连环发币工厂指纹）另案研究；新 snapshot 键 oversellBnb/oversellerN/anchorWalletN（aggregateWallets per-wallet 买/卖账本剔路由，两处常量 BP_OVERSELL_WALLET_MIN_BNB=0.3/BP_OVERSELL_BUY_RATIO=1.5 提取口径线在 snapshot 侧、门线 0.5/12 在臂侧）；null 容缺不触发〔宁漏不冒充〕；台账 T197；FP28=早窗启动失败死盘臂（2026-11-20 bt-v162〔d29420e7 10-03~05 48h sender 完备热窗首测〕因子分析立法，用户看 43 票信号页后裁定「改成 7 秒吧，然后落吧」：**athVsLaunchPct<40（开盘以来从没拉起来过——FP18 域〔ath≥40「涨过又崩」〕的镜像盲区）∧ tokenAgeSec<90（早窗开盘段）∧ nearTail7BuyN≤2（锚前最后 7s 买入笔数——买点此刻尾段没人买）→ 拒 launch_fail_dead**——「启动失败死盘」：开盘一分半内 ATH 没超过 40%、买点时刻尾 7 秒至多 2 笔买入、卖单寥寥（selN 大多 1~4=FP26 的 selN≥5 卖压带够不着）——买入后直接断流出场。四窗跨窗验证〔w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145，全部 sender 完备窗〕**43 票胜 8 净 −0.631 四窗全负**（−0.312/−0.087/−0.069/−0.164），误伤面 8 张正票全部 ≤+0.043 零大赢（最大 Bramble +0.043/Missy +0.0405/车水马龙 +0.039）；**t5N 腿是分离关键**：去掉该腿（仅 ath<40∧age<90）四窗合计 +0.70 正——同样低 ATH 早龄但尾段买力 ≥3 的票是「正在启动」的好票，三腿合取=「启动失败」的精确定义；**7s 窗取代 5s 窗=用户裁定**（Missy 0x89aa…7777 实证：尾 5s 0 笔但 t-6s 三笔真实买力恰在格外=5s 窗边界效应，6/7s 窗=3 笔即救出 +0.0405；唐三角 0x5be3…7777 对照 [2,2,2] 三窗同值=真死盘救不回；凑凑 0xb921…7777 同款边界票 t-6s 有 0.49B 买力）；**新 snapshot 键 nearTail7BuyN**（锚前 7s 买入笔数，行数口径与 nearTail5 族同构并存——5s 族仍是 BP 题面判读原料题集不 bump，7s 单键仅本臂消费）；案源亏票：Maggie −0.068/MOLLY −0.065/小团子 −0.046〔热窗〕、Ardot −0.045〔冷窗〕、小克劳德 −0.040/AU −0.039〔中温〕全带 exit=stall:almost；与 FP18 正交=域互补（涨过又崩 vs 从没涨起）、与 FP26 正交=卖压带外（selN 无要求）、act 门外（AF 常判 high/mid 有流量）；挂 FP26 后同「尾段买力」族相邻（FP26 更具体的卖压证据先认领）；null 容缺不触发〔宁漏不冒充〕；同轮否证勿重跑：W3 未收复深跌热窗版〔三窗大翻正 w1103 +1.58〕、W4 单庄轻出货〔三窗翻正〕、W2 FP27 域外 bhs 带〔混合〕、W5 t5N≤2∧轻卖压带〔w1012 +0.089 翻正攒批〕）；FP27=大户静默卸货臂（2026-11-19 bt-v158 因子分析续挖立法，用户裁定「先落吧」：bigHolderSellBnb60∈[0.1,0.3)〔top5 正净持仓者 60s 轻量出货带——锚窗全量 ticks 算 per-wallet 净 token 持仓〔买加卖减、剔 9 址聚合路由伪钱包〕取正净 top5，**清仓离场者净 ≤0 自动出局**=本键天然只量在场持有者〕∧ athVsLaunchPct<80〔票还没走完一轮大周期〕→ 拒 holder_quiet_unload——「上升/中途庄提前离场」：还持有大量筹码的人在偷偷卖而生命周期尚未走完，此时出货=阴跌抽血前兆非兑现；三窗重放〔w1019/w1012/w1103〕**21 票胜 5 净 −0.374 三窗全负**（w1019 −0.250〔9 票含 Tự do −0.074/大小姐 −0.070〕/w1012 −0.100/w1103 −0.024），误伤面仅 5 张全部 ≤+0.03〔最大天狗 +0.029/水军 +0.026/Doki +0.0096〕零大赢票；与 FP16/FP25〔ath≥100 走完一轮残局门〕互补=**生命周期两方向闭环**（ATH<80 途中离场 vs ≥100 走完残局）；**⚠上界 0.3 必须=非单调实证**：bhs≥0.3 重出货三窗反而 +0.30 正——重砸=换手完成有人接走〔ASTER 类深砸重启形状〕，轻出货 0.1~0.3 才是抽血；ath<80 单独三窗 +5.13 正=分离来自组合非 ath 腿；**famous/聪明钱不合并**〔2026-11-19 三口径对拍否证：top5∪famous(37址)∪smartmoney(158址) 独有增量三窗净 +1.44 伤——memes famous 卖 0.35 仍 +142% 一票否决、CMC sm 卖 0.31 仍 +17%；名单钱包「在场重仓持有」已在 top5 隐式覆盖、已边卖边走〔top5=0〕的裸卖出额无分离力——现有 famous 门族全带形状腿〔FP10 全清+低价域/FP9 波内占比/FP11 快闪〕正因如此，维持纯结构口径〕；与 FP26 命中面重叠〔大小姐/라이언断流族〕→ 挂 FP26 后=断流预测器先认领、本臂接住非 FP26 的出货票；键源 buyDerived.bigHolderSellBnb60+athVsLaunchPct 现成键零新增；null 容缺不触发〔宁漏不冒充〕）；FP26=尾段买力枯竭+卖压在场臂（2026-11-19 bt-v158〔7ae8e398 win1019 48h 全门链〕交易数据因子分析立法——用户确认形状「30 秒内的活跃度相当部分被卖出掌控，买入又偏弱」+裁定落 FP26：win30 卖单 ≥5 笔〔流量被卖方掌控〕∧ 尾 5s 买入 ≤1 笔〔买点此刻接盘的人已经走了〕→ 拒 tail_no_buyer_pressure——「卖压驱动的假活跃」死盘：卖单滚动维持吞吐 4~5B/min〔act 族 L1~L5「吞吐死寂 <1B/min」线结构性失明——方向性信息无消费者〕、买方缺席，买入后唯一流动性来源=新买家进场而尾段明示不在场；三窗重放〔w1019 bt-v158/w1012 bt-v150/w1103 bt-v145，273 成交票〕**20 票 0 胜 17 负 2 平净 −0.44**，w1019 命中 8 票含该窗前两大亏〔大小姐 0x1ec898…7777 −0.0699/吕吕 0xe8cb59…7777 −0.0693〕且 8/8 全部断流出场〔stallClose〕；阈值敏感性 selN=5 最优〔4 引入 3 张赢票/8 丢命中面〕；sbw 腿可省〔sbw=burst 子集仅 1 票 −0.018 也负——纯数值版无前视问题可直接挂最前门〕；与 CD414（重砸盘 15 钱包/2B/净−1.5）正交=互斥序在 cd414 后重砸盘码先认领、本臂管线外轻量阴跌；与 FP18（进行时崩塌 chg5/chg30 双负）正交=不限动量管「跌完仍无人接」〔命中面 FP18 形状仅 5/20〕；BP74「买入力在场豁免」〔尾10s 买≥3∧0.1B 放行〕的纯代码反向镜像——题面判读 Jev 未稳定执行〔BP61 铁律又一支〕；边缘命中票阿峰理论 0x0524…57777〔开盘收割余波型：净流 +0.44 但尾 5s 仅 1 笔买、unrec −9.71 恰浅于已否证 A1 臂 −10 线从缝里漏过被本臂接住〕；否证面勿重跑：D1 尾10s卖钱包≥2∧win30卖≥7 三窗全伤〔w1103 +1.62〕、A2/A3 未收复深跌族 win1012/1103 翻坏、sbw 数值代理 burst5Bnb<0.3 分布重叠不可行；键源 buyDerived.activity.nearTail5BuyN+win[30].sellN〔纯现成键零新增 snapshot 键〕；null 容缺不触发〔宁漏不冒充〕）；FP25=T192 大周期卖压残局臂（2026-11-19 bt-v156 0x54e33173…7777 案，用户裁定「这个不是 burst，但从我的角度也应该被拦」+「这种小反弹在代币尾声状态应该都起不来」：走完一轮 ath124.4%/总额15.67B 的票 32s 静默后卖单砸簇〔簇卖占 58.7%/0.49B，+10s 4 钱包同秒卖 0.338B〕+17s 双买反弹，ladder 腿恰在反弹瞬间 fire〔chg5 +7.91 废 FP18「进行时」两腿刀〕→ 买入 90s 断流 almost 延长档平手出局 −0.0034。FP16 六腿里总额/ath/静默/波买全过、卡在 D3.67 波锚 null——按笔数最密 5s 窗被卖簇劫持窗内零 BUY → sinceWaveEnd 无法计算 → 波近锚腿证据缺席 fail-open〔FP16 与 CD401 的簇键/D3.67 波键两族口径混用结构性缝〕。臂=FP16 同主干〔ath≥100∧总额≥11∧静默≥30s∧深破豁免<−10 全复用〕+CD407 最大流量簇两腿〔卖占比≥50∧卖额≥0.3=CD401 同线〕+簇贴近锚〔**新 snapshot 键 burstSecSinceSegEnd**=簇末行距窗末秒，D3.67 波锚卖簇劫持形状结构性 null 本键以簇自身末行定位〕→ 拒 lifecycle_sell_residual；买入涌入归 FP16、卖出砸出归本臂两臂对称分工不修波定位器；今晨双门 FP21〔posH=22<25 户数腿失〕/FP22〔HHI=0.126≥0.10 集中度腿失〕均差一点且均系筹码维度非生命周期维度天然不管此形）；FP24=T191 FP16 总额线降线 15→11（chibi 0x854d4f2f…7777 案：总额 11.5295<15 漏面，用户裁定「接受这个误伤」案源锚定取整；T∈[10,11.5] 两窗拦面全同=带内数据等价；深破豁免腿不动两张真重启票正确放行）；FP23=T190 相邻双块捆绑砸盘尾承接臂（2026-11-19 bt-v156 0x2b63c82e…7777 ASCEND「大量捆绑砸盘尾声票」案立法，用户选线 CD403 卖方 ≥8 只拦极端+追裁定「偏前期」案特性（后期代币下跌段连续两 slot 砸盘 8 个=正常市场化抛售不拦，注意误伤）：**前期域 票龄≤600s** ∧ dump2Block 卖方≥8 ∧ 合并卖额≥0.5B ∧ 跌幅≤-10% ∧ 距锚≤60s ∧ 承接比<0.3 → 拒 dump_pair_low_absorption〔CD403 单块 ≥0.5B 达标口径对跨两块分摊捆绑砸盘结构性失明的补集；BP78 总额≥20B 豁免照抄；三窗重放拦本案 1 票全负零误伤、AZ 案票 0x397a 五卖方用户知情漏〕；键源 buyDerived.dump2Block+tokenAgeSec——sellers 剔路由/dropPct 含 outlier 事实口径/followBuyBnb 已剔 BP85 闪进闪出）；FP22=T188 持仓均等作弊仓臂（筹码结构维度二连——2026-11-19 用户裁定「HHI 这么低是作弊票的概率比较高」「这一窗算是持仓均等异常的作弊仓，没有明显误伤，可以落」+同日二修流通腿「只控流动筹码比例高一些的——『不对劲』这种我还想救一救」线值三裁取 16.5：HHI<0.10 ∧ 流通≥16.5 → 拒 even_split_crew 团伙分仓已派发指纹〔四窗验证：拦 11 票 −0.252 大亏全拦〔0x531d/CEPE/DND/低电量/치이카와/Burn〕/救 16 票 +0.473 大肉全保〔不对劲 +131/猫厨师 +55/프론티어 +38/大美 +24〕；键源 cheat-snapshot holderHHI+circSupplyPct→buyDerived.chip；HHI=Σ份额² 对尾部尘埃免疫与基尼互补〕；FP21=T187 持有者打散臂（筹码结构维度立法——2026-11-19 用户裁定「代币已经交易了一段时间，参与者比较多，筹码已经完全打乱形不成主力了」+「通过 top1-2 的集中度把薄肌俱乐部救回来」+「落到因子过滤模块即可」：正净持有者 ≥25 ∧ top1-2 集中度不足 → 拒 holder_scatter，豁免=top1HoldCircPct≥45 ∨ top1Top2HoldCircPct≥60（有主力承接在场——两窗 bt-v155/156 全成交面 16 票 −0.30 止血/误伤 3 正票 +0.109 用户知情接受〔雅迪X5 0x0c959153 realPct+24 但闪跌闪拉真实交易吃不到点位〕；键源 buyDerived.chip〔CD 锚窗口径 posHolderCount/holdingsProfile circPct，D3.35 在场流通分母〕；两窗豁免臂零触发=纯前瞻保护，薄肌 0x51a17dda h=19 天然不进门）；FP20=T167d FP10 豁免换轨：末卖后在外流通谷值≤9%（T167c 10s 冷却线随退役——距锚随时间过线=多信号自愈 bt-v154 实证仅推迟 4s；谷值只随真实卖回下降，出清更深=语义自洽），0x6075 苏琳案二修；FP19=T167c FP10 豁免最短冷却（破发豁免须距 famous 末卖 ≥10s——末卖数秒内深破=砸落进行时非清场完成，0x6075 苏琳案四张真空接刀 −0.149 止血、28ad dist=16s 精确保留豁免，10s 取线留 6s 余量防同型票 dist 浮动误杀 +1.4 级尾部）；FP18=T182 尾部接刀臂（域内崩塌进行时不接刀：拉高过+回低位 ∧ chg5<-5 ∧ chg30<-5 → 拒 tail_dip_knife，bt-v147 0x51d9e360…7777 案研究立法——域腿不可去掉，对照组接刀是肥尾机会）；FP17=T180 首两波大部队×高占比（wave≥8 ∧ dom≥30 不买，0x17b09420…7777 案；首落 ladder v32 后同日用户裁定迁移本模块「放到因子过滤模块吧，不要放到信号触发模块了」——键源 buyDerived.launchSquad 两锚）；FP16=大周期 burst 残局（走过一轮+burst 不买，bt-v147 瓦尔哈案）；FP15=T174b burst 弱波大户合并口径（同块∨同额并为一个钱包，M4GA 案）；T175 N 升格臂同日证伪撤回（见 enableCheatArms 段注释） | FP122=2026-12-18 T389 做市买点帧门·买单额度同区间（单庄分仓）臂 mm_uniform_buy_amount（用户看 t384-w0 e10cc5f9 票 666 0x8e4862f8…7777 信号页「所有的买入额度，基本上都在一个区间，这种单庄币的味道非常浓」→ 读 ticks 核实：全生命周期 50 笔买额 5.10B 中 0.0988×6/0.1317×3/0.0424~0.0436×4/0.0494~0.0497×3 等额分仓、同 router 3.29/5.10B=65%、39/49 钱包跨块复现、27 钱包原数往返；买点帧（age 3.7s，14 笔买 0 卖）去尘 ≥0.01 的 13 笔中位 0.1632，核心带（≥中位 0.5 倍）10 笔落在 0.1248~0.219 即 max/min=1.755 → 新 FA 两键 buyAmountCoreCount/buyAmountCoreRatio〔核心带笔数 / 核心带 max÷min〕，判据 buyAmountCoreRatio<=2.2 ∧ buyAmountCoreCount>=10；五窗静态（t387ctl 703 票 / t384 743 票已执行做市系四类型，案源 666 命中）命中 12 票 3 胜净 −0.2522B、2.0~2.4 邻域同向负、≥2.6 或 coreN≥8 窗口翻正误伤→取 2.2/10；显式激活臂，激活方=做市系四类型（rhythm/regular/early/late）+ 确认帧补门跳过；主包/触发条件零改动）。FP121=2026-12-18 T388 做市买点帧门·买前卖压偏重臂 mm_heavy_sell_pressure 换指标（用户看 t384-w0 e10cc5f9 票 ONE 0x3160de22…7777 信号页「在买入信号的时候，没见强买压，算是正常状态」→ 读 ticks 核实：旧判据 tradesNetBuyRatioLongWin<=50 ∧ currentVsLaunchPct>110 在最近 100 笔卖额仅买额一半（仍净买入，三帧净 +4.38/+3.19/+2.41B）、近 10s 净买且价较发行 +177~231% 时命中，大卖单多为首块买家原数往返〔exactRoundTripSellSharePct 66~72%〕→ 换 FA 新键 blkNetBuyRatioPct〔最近 netBuyWinBlocks=20 个块号 ≈9s，(Σ买−Σ卖)/(Σ买+Σ卖)×100 <0=净卖压；窗内无成交 null fail-open〕：mm_heavy_sell_pressure 判据 = blkNetBuyRatioPct<0 ∧ currentVsLaunchPct>110（旧键 tradesNetBuyRatioLongWin 语义不动、其它条件串/其它类型/主包/触发条件零改动）；ONE 三帧 blkNetBuyRatioPct +15.7/+34.4/+23.0 → 全豁免）。FP120=2026-12-18 T382 修订（用户「其实不是中位，应该是就是最早的买入就是一批捆绑超小钱包，它们的买入总额度足够大，而且又是捆绑超小额，就不行。中位数我怕一个大额混着两个超小额，这样的情况其实问题不大」）：判据改为 launchFirstBlockWallets>=4 ∧ firstBlockBuyMaxWalletBnb<=0.17（首块全部买入钱包均超小额，最大值口径——一个大额混两个超小额豁免，OSKAK 0.5B 不再误伤）∧ firstBlockBuyTotalBnb>=0.49（这批小额捆绑总额够大；Baa Tax 0.04 不命中）；FA 新键 firstBlockBuyTotalBnb / firstBlockBuyMaxWalletBnb 取代原中位键；仅强势做市币激活、不改分类/主包；命中 QRT/FLAPKI（t380/t370 五窗 0 赢家误伤）；FP119=2026-12-18 T372 撤回（用户裁定「好，撤回吧」）：整臂撤回 mm_empty_blk_rate（T372 修订 FP113 加入；五窗 A/B Δ净 −0.1366B 且 羊羔子 fire 帧锚定后空块率 63.64% 来自价格拉高前 3+4 小空窗误伤）；门行/门码/显式激活臂集/onlyHits/导出/FA 键 emptyBlkRateSinceMcap11Pct 一并删除；强势做市币 policy 去掉本臂激活、保留其余门臂。FP118=2026-12-18 T382 强势做市币·首块多钱包小额捆绑臂 mm_first_block_small_bundle（用户看 t380 五窗 w0 票 QRT 0x2414ced6…7777 信号页「归类为强势做市币有点扯淡，小额捆绑参与太多，庄一看就没钱，这个代币的第一批购买还是小额」→ 裁定「感觉给强势币加个因子门」）：判据=FA 新键 firstBlockBuyPerWalletMedianBnb（首块内各买入钱包块内累计买入额中位 BNB）<0.145 ∧ launchFirstBlockWallets>=4（首块 ≥4 钱包 ∧ 每钱包买入中位 <0.145 BNB＝第一批购买就是多钱包小额捆绑=穷庄小资金捆绑；任一键缺席/非有限数 fail-open）；显式激活臂末位，仅市场强势做市币 market_maker_rhythm_pit policy 激活（不改分类、其它类型零变化）；主包/触发条件零改动。t380 五窗命中 QRT/FLAPKI/OSKAK 3 票全≤0、零赢家，阈值 0.13~0.16 命中集相同；与 T383/T384 合并落地（FP117=T383）；FP117=2026-12-18 T383 做市买点帧门·连续小额多钱包捆绑块臂 mm_micro_bundle_streak（用户看 t380 五窗 w0 票 能源币 0xdbee62e4…7777「买入前形态极差，属于超小额捆绑买入占比极高」→ 读 ticks 后「捆绑数量多/额度小到不正常…重新设计门」+「同一区块内买入钱包数 >= 4 跟当前形态还是有点差异，把 4 改大一些」）：判据=FA 新键 microBundleBlockStreak>=3（连续 ≥3 个相邻块每块同块买入钱包数 ≥6 ∧ 该块每钱包买入额中位 ≤0.08 BNB）；显式激活臂末位，激活方=做市系四类型、确认帧补门跳过；主包/触发条件零改动。FP115=2026-12-18 T381 做市买点帧门两臂阈值放宽（用户看 t380 五窗 w0 票 豹发 0xf8a022f5…7777 早期 3 次 P26 被拒后裁定「maxBlockBuyBnb >= 1.3 阈值放宽一点；mm_famous_heavy 也试试能否放宽」→ 选档 mm_big_block_buy 1.3→1.35、mm_famous_heavy 10→12；激活面/判据键/主包/触发条件零改动）；FP116=T382（并行会话在途·mm_first_block_small_bundle）; FP114=2026-12-18 T375 做市买点帧门·低单块成交额弱庄臂 mm_low_block_liquidity（用户看 T370 五窗 w0 票 GOAT 0xd4d84cc3…7777 信号页「块数偏多，单块交易额平均有点小…感觉是弱庄，不倾向买」→ 六张低块额赢家页后用户裁定豁免「买笔占比高且大户在场」）：判据=FA 既有键 blockLiquidityMedBnb<=0.22（有交易块成交额中位 ≤0.22 BNB）∧ 豁免 buyCountRatioPct>=73.9 ∧ bigBuyersCount>=8（活跃买盘+0.19B级大户≥8 在场；任一豁免键缺席/非有限数=豁免不成立照常拦）；键 null/缺席 fail-open；显式激活臂末位，仅市场普通做市币 market_maker_regular_pit policy 激活、确认帧补门跳过；主包/触发条件零改动。FP113=2026-12-18 T372 修订（用户裁定「这个门只能针对 强势做市币」）：无空块过滤从强势做市币点位类型判据 / 主包 P20 条件子句撤出，改显式激活因子门臂 mm_empty_blk_rate（emptyBlkRateSinceMcap11Pct > 60，键 null/缺席 fail-open；显式激活臂末位，仅市场强势做市币 market_maker_rhythm_pit policy factorCheckArmActivate 激活——不改分类、不波及任何其它类型）；FP112=2026-12-17 T335 续 mm_famous_heavy 臂阈值 famousBuySharePct 8→10（用户裁定；五窗 base1217b P31 被该臂拦 19 条中 8.01~9.21 八条放开，案源 爱丽丝 0x8ad43c0a…7777 8.01%）；FP111=2026-12-17 T366 mm_multi_wallet_bundle 判据收窄为小额捆绑（+FA 新键 bundle4WalletPerWalletMedianBnb）：bundle4WalletBuyerSharePct>=60 ∧ bundle4WalletPerWalletMedianBnb<0.14（多钱包块内每钱包买额中位）才拦；大额捆绑豁免；FP110=2026-12-17 T358 修订二（用户「prevTickGapBlocks >= 2 改成 >= 5 是不是更加安全」→ 常量改 5：空窗门槛块差 ≥5 = 中间至少空 4 块 ≈1.8s，11 张被拦票命中集不变（空窗票 gap 10/6/9、其余 8 张 0/1），对只空 1~3 块的边缘票更保守）；FP109=2026-12-17 T358 修订（用户看花花 0xc5669ac8…7777「买入前无空窗啊」：单条件 tailBuyBnb6s<=0.99 误杀无空窗票——花花买点前 09:51:30~37 连续有成交、prevTickGapBlocks=0，仅 6 秒买单 0.5422 略低；判据改为合取 tailBuyBnb6s<=0.99 ∧ prevTickGapBlocks>=2（买盘空白 ∧ 紧邻买点有≥1 个空块＝块差 ≥2）；五窗 A/B 修订命中 3 票（幸运小羊/フォクすけ/Hater）原全为负；FP108=2026-12-17 T358 做市买点帧门·买点前尾窗买盘空白臂 mm_tail_quiet（FA 新键 tailBuyBnb6s<=0.99，另新增展示键 tailBuyBnb4s/prevTickGapBlocks/prevTickGapSec；普通做市币 policy 16→17 条末位、早买确认不激活且确认帧补门跳过；FP107=2026-12-17 T357 修订二（用户二次澄清：案源后期有 0.31/0.37/0.20 的大额单买把全史 maxBlockBuyBnb/top2BlockBuyBnb 拉高，不能用全史口径——「这个币是最前期小额捆绑，后期才有大额买入。形态非常不健康，要是从购买前全部历史来看，是有一些大额买入的」）；判据改为 FA 新增两键 launchBundleWaveMinWallets>=8 ∧ launchBundleWaveMaxBnb<=0.79 ∧ launchBuyBundleWaves>=2——取出生窗最早两个「≥5 尘线钱包同块买入」波次块的最小钱包数 / 最大块买入额；案源回本猴两波次 10/10 钱包、0.7224/0.6386 BNB → 命中；FP106=2026-12-17 T357 修订（FP105 初版 top2BlockBuyBnb<=1.51 过宽——四窗引擎 A/B 以 w48-1217c 为对照拦 94 票、含 FLAPPY +0.56 / 暖橘猫 +0.73 / 喜羊羊 +0.71 / 肥强 +0.54 等典型做市与回补链大赢家、Σ 被拦 +3.03 B，胜率 50.37%↑ ROI 32.89%↑ 但净额 −3.0767 B；改为『≥2 个前期捆绑波次（launchBuyBundleWaves>=2）∧ 同块首买簇 ≥8 钱包 ∧ 全史单块最大买额 ≤0.79 BNB』= 两个前期主买区块都是超多钱包捆绑 × 超小额块（用户 12-17 补充：『不仅仅是金额过小的问题，是2个最前期主买区块，都是超小额超多钱包捆绑』；四窗 ctl 与 1216/1217 历史池均 0 命中〔最接近的 waves>=2∧clu>=8 票 maxBlockBuyBnb 0.9804〕、含案源回本猴〔waves 2 / cluster 10 / maxBlockBuy 0.7224〕）；FP105=2026-12-17 T357 做市买点帧门·前期两主买区块金额过小臂 mm_thin_main_blocks（top2BlockBuyBnb<=1.51：两最大单块买入额之和〔全史两个最大块的买入额之和，fire 因子表既有键透传零取数〕<=1.51 BNB——买点前两个主买区块合计买入额过小=资金体量小的穷庄、拉盘持续性差、倾向同块集中砸盘〔案源实盘 1d63ad47 回本猴 0xd3ef1879…7777：票龄 20.49s fire，前两块主买 10 钱包各 0.7224/0.6386 BNB、两最大块买额和 1.4043，fire 后 3.3s 同块 21 钱包砸 1.8813 BNB〕；四窗静态 w48-1217 225 做市回合：命中 96 回合 胜率 41.7% / ROI 2.5%（早买 75 回合 45.3%/2.0%、普通做市 21 回合 28.6%/4.7%）→ 留集 129 回合 49.6% / 30.5%，1216 基线同向 67 回合 40.3%/0.9% vs 留集 48.9%/40.4%；显式激活臂末位，普通做市币 + 早买待确认两个 policy 激活）；FP104=2026-12-17 T352 做市买点帧门·mm_pure_pair_share 豁免追加第二分支（单卖方块）：singleSellerBlockSellBnb>=0.8 ∧ tradesNetBuyRatioLongWin>=62 ∧ riseSpeed<=1000 ∧ riseLegSec>=2 → 豁免不拦（同块仅 1 个卖出钱包的块累计卖出 >=0.8 BNB——有散户参与、只是行为跟捆绑放进一个区块；再加买方不过强（净买比>=62 / riseSpeed<=1000 / riseLegSec>=2）——问号猫/善「卖方太强」与 FLIPWHEEL「前期买方过强」三类被排除；新增 FA 键 singleSellerBlockSellBnb；四窗 107 只 sole 误伤候选：本分支命中 6 只 5 正（83%）中位 ret300 +321% 静态 hyp +2.614 B，与 T351 典型做市豁免 9 只零重叠、并集 15 只 11 正（73%）中位 +15% 静态 hyp +4.065 B）；FP103=2026-12-17 T351 做市买点帧门·mm_pure_pair_share 豁免（典型做市票）：bundle2WalletBnbSharePct>=92 命中时，若 blockGapLe1Pct16>=90 ∧ 0.55<=maxBlockBuyBnb<=0.8 ∧ blockLiquidityCv<=0.65 ∧ blockLiquidityMedBnb>=0.4 ∧ bigBuyersCount>=4 → 豁免不拦（每块有交易+块流动性均匀且不大+有大户参与，FLAPPY 0xa1289f93…7777 案）；新增 FA 键 blockLiquidityMedBnb / blockLiquidityCv；FP102=2026-12-16 T350 高点站住臂 high_hold_retail policy.factorCheckArmActivate 追加显式激活因子门臂 high_hold_holder_shrink（门层快照全史 ticks：历史最高价所在秒结束时持币钱包数 → 买点持币钱包数，Δ<=-5 或降幅<=-10% → 拒：峰后持币人数净减少＝前期持币者派发、新进散户补不满、高位站不住；零 FA 新键、零 DB 取数；仅 high_hold_retail 激活；NEW4 HHR 98 票命中 19 票 37% Σ−0.259 B / ROI −6.8%，三只案源全中、≥+100% 赢家零误伤）； // FP101=2026-12-16 T349 高点站住臂 high_hold_retail policy.factorCheckArmActivate 追加显式激活因子门臂 high_hold_near_peak_high_cap（marketCap >= 20 ∧ mcapFromPeakPct <= 20：市值 ≥20 BNB 且买点价距全史最高价回撤 ≤20%——高市值贴近历史峰顶＝高点接盘、不符合「高点站住」的性价比理念；FA 既有键零新增取数；仅 high_hold_retail 激活；NEW4 t345-verify-w48-1/2/3/4 HHR 98 票命中 3 票 0 胜 −0.134 B（QBIT/尖叫羊/CALYPSO），OLD4/T344ARM/MACHCTL 同批票全负）；FP100=2026-12-16 T348 高点站住臂 high_hold_retail policy.factorCheckArmActivate 追加显式激活因子门臂 high_hold_ma60_deep_fall（priceMa60SlopePct < -15：近 60s 均笔价较前 60s 均笔价跌超 15%——买点前 1 分钟整体均价仍在深跌，近 5 秒反弹只是下跌途中反抽；FA 既有键零新增取数；仅 high_hold_retail 激活；静态 T346 新池 t345-verify-w48-1/2/3/4 HHR 98 票：命中 12 票 17% Σ−0.345 B / ROI −14.4%，w1-w3 11 票 9% −17.1% −0.376 B，旧四窗 5 票 −14.0% −0.140 B）；FP99=2026-12-16 T345 机器钱包名单 v2（config/rosters/machine-wallets.json 更新为 gmgn_wallet_profiles tags={arbitrager,sandwich_bot} 1558 址，旧 v1 609 址快照退役）+ 高点站住臂 high_hold_machine_net_buy 从 high_hold_retail policy.factorCheckArmActivate 移除（代码留档休眠：新名单下 machineNetBuy180 在 w48-1216 四窗 HHR 全池 121 票上全阈值域命中集净额恒为正〔0.149 命中 31 票 +2.025B / +32.7%，最优 t=0.42 仍 +0.118B〕；四窗 ctl A/B 退役代价 −0.1999B vs 旧名单 0.149 臂）；FP98=2026-12-16 T344 高点站住臂·空心的线两条显式激活因子门臂：high_hold_thin_roundtrip（exactRoundTripSellSharePct>=60 ∧ crossWalletExactSellCount>=2 ∧ actAvgTradeBnb/marketAvgTradeBnb10m<=0.3：原数往返微单撑线）与 high_hold_thin_turnover（marketCap>=12 ∧ actTotalBnb60s/marketCap<0.03：高市值低换手空心）；FA 既有键零新增取数；仅 high_hold_retail policy factorCheckArmActivate 激活；FP97 被并行分支 origin/route1-ab 占用（路线一候选臂 mm_anchor_buy_weak / mm_recent_sell_heavy / mm_fast5s_spike，未合入 main）不复用；FP96=2026-12-16 T339 持续上涨臂·市场过热新币过多臂 market_newborn_hot（marketNewbornCount1h>=98：过去 60 分钟全市场新出生代币数 >=98——市场过热/新币过多，低价区间的持续上涨票容易被分流；FA 既有键、零新增取数；显式激活臂末位、激活方=持续上涨 / 聪明钱持续上涨 / 疑似弱庄〔同一条 P19 腿 / 同一份 policy〕；w48 三窗现行池 steady 49 回合命中 25 回合 4 胜 Σ−0.4866 B / ROI −9.7% vs 留集 24 回合 13 胜 / +0.9697 B / ROI +20.2%；≥132 档 15 回合 0 胜；家族 44 回合 −0.2196 B）；FP95=FP95=2026-12-16 T337 做市买点帧门·早买前原数卖回占比过低臂 mm_early_low_exact_sell（exactRoundTripSellSharePct<20：有卖单但原数卖回笔数占比 <20%——极少/没有原数卖回，缺乏原数接盘/纯散卖出货；FA 既有键、零新增取数；显式激活臂末位、激活方仅 mm_early_confirm）；FP94=2026-12-16 T336 做市买点帧门·早买点历史最高涨幅过高臂 mm_early_high_ath（athVsFloorPct>=150：早买帧历史最高可靠价较发行地板涨幅 >=150%——早买点位已在历史高位〔含曾冲高回落〕；FA 既有键、零新增取数；显式激活臂末位、激活方仅 mm_early_confirm）；FP93=2026-12-16 T317 续十二 高点站住臂·买前机器钱包净买入过高臂 high_hold_machine_net_buy（machineNetBuy180>=0.149：买前 180 秒机器钱包（609 址名单）净买入额——机器护盘/吸筹的票；FA 既有键、零新增取数；显式激活臂末位、激活方仅 high_hold_retail；0.15 线下留 GAS 余量）；FP92=2026-12-16 T335 做市买点帧门·famous 买前参与过重臂 mm_famous_heavy（famousBuySharePct>=8：famous 名单钱包全史累计买入额 ÷ 全史总买入额 ×100 ≥8——买点前 famous 参与过重、流动性已被 famous 带来的跟单盘吃掉一大块〔三窗 35 回合 26% 胜 Σ−0.4828 B / ROI −6.9%，留集 ROI 13.7%→18.0%〕；FA 既有键、零新增取数；显式激活臂末位、激活方=普通做市币 + 早买确认〔早买帧 24 回合 29% 胜 Σ−0.221 B〕、确认帧补门跳过〔确认帧 14 回合 8 胜 6 负净 +0.087 方向相反〕；不设低市值豁免）；FP91=2026-12-16 T334 做市买点帧门·首块急拉后买盘衰减臂 mm_first_block_pump_fade（FA 新键 firstBlockRiseFromLaunchPct>=50 ∧ firstBlockBuyAmountSharePct>=25：第一个 block 末可靠价较发布价锚涨 ≥50% 且首块买入额占截至买点总买入额 ≥25%——首块就把价格拉完、之后买盘衰减；显式激活臂末位、激活方仅 market_maker_regular_pit 一个类型、确认帧补门跳过、mm_early_confirm 不激活）；FP90=2026-12-16 T317 续九 高点站住臂·近 180s 均价升水过高臂 high_hold_mean180_premium（priceVsMean180Pct>12：买点价较近 180 秒可靠成交均笔价的升水 >12% → 拒；FA 新键 priceVsMean180Pct；显式激活臂末位、激活方仅 high_hold_retail）；FP89=2026-12-16 T329 做市买点帧门·单块大买单拉盘臂 mm_big_block_buy（maxBlockBuyBnb>=1.3：单个区块内买入总额全史最大 ≥1.3 BNB——一个块的大买单把价格顶上去、买点接在拉盘块顶部；显式激活臂末位、激活方仅 market_maker_regular_pit 一个类型、确认帧补门跳过、mm_early_confirm 不激活）；FP88=2026-12-15 T326 做市买点帧门·原数买回原数卖回臂 mm_exact_roundtrip（FA 新键 exactRoundTripSellSharePct>=60 ∧ crossWalletExactSellCount>=2：卖单中「原数卖回」占比——卖出 token 量与此前某笔买入 tick 精确相等〔同钱包原数往返 / 跨地址同额配对〕——>=60% ∧ 跨地址同额配对卖单 >=2 笔；显式激活臂末位、激活方仅 market_maker_regular_pit 一个类型，确认帧补门跳过；外带观察键 exactRoundTripWalletSharePct）；FP87=2026-12-15 T317 续八 高点站住臂·60 秒涨幅倒 U 带臂 high_hold_60s_band（chg60Pct < 0 OR chg60Pct > 15 → 拒：只放行 60 秒涨幅 ∈ [0,15] 的缓慢抬升；用户「我非常同意你的 60 秒涨幅倒 U 的策略……落 chg60Pct ∈ [0, 15]」；显式激活臂末位、激活方仅 high_hold_retail；均值回归曲线 MA60 斜率 / 趋势斜率在 440 回合上无增量优势，未新立键）；FP86=2026-12-15 T325 做市买点帧门·多钱包捆绑买盘钱包占比臂 mm_multi_wallet_bundle（FA 新键 bundle4WalletBuyerSharePct>=60：买入钱包中在「同块 >=4 个买入钱包」的块里买过的钱包占比——买盘参与者几乎都是多钱包捆绑块里的钱包、缺少独立散户参与；显式激活臂末位、激活方仅 market_maker_regular_pit 一个类型（mm_early_confirm 不激活，且 premise 确认帧补门跳过本臂——确认帧上的同一形状是早买赢家）；FP85=2026-12-15 因子门精简：删 12 条零决策作用的门臂/分支（act_sparse / act_ultra_density / act_ultra_sell / holder_quiet_unload / fam_burst_wave / cd412 / cd414 / cd403 / fam_harvest_final / cd401 / bundle_extreme / slow_pump；T311 流通量门槛随 holder_quiet_unload+bundle_extreme 一并删除）；FP84=T317 续七 高点站住臂两条显式激活因子门臂（2026-12-15 用户「我的建议是 postPeakLiqPct <= 8 ∧ ath >= 100 ∧ 近60s 笔数 <= 25；断档可以先砍一刀 ≥300s」→「按显式激活因子门臂把 A 和 B（≥300s）落盘」）：high_hold_peak_dry（postPeakLiqPct<=8 ∧ athVsLaunchPct>=100 ∧ relTrades60s<=25，点位形态·冲高后流动性缩水；FA 新键 relTrades60s）+ high_hold_long_gap（maxTickGapSec>=300，流动性·买前长断档）；两臂显式激活臂末位两位、激活方=high_hold_retail（policy 加 factorCheckArmActivate 两条）；静态 526 票去重池基线 胜率 40.7% / ROI +8.4% → A 留集 41.5% / +10.3%、B 留集 41.6% / +8.0%、A∪B 42.1% / +9.4%；详档交易台账 T317 续七）；FP83=T313 续三十六 做市买点帧门·两个最大单块买入额之和门 mm_double_giant_block（top2BlockBuyBnb>=2.6B——买点前两个最大单块买入额之和；YES 0xe6bcb…7777 案「两个大捆绑块分两次拉高、买入已是高点」，单块 maxBlockBuyBnb 不够醒目、两最大块之和才暴露「分两次拉」形状；阈值细扫 2.6 最优〔16 回合 Σ−0.418B，7 死单 + 7 小涨 + 2「大涨但 pnl 负」ALM/BPQW，误伤 4 张中涨 41~77% 无毕业级大赢家〕）；FP82=2026-12-13 简化清理：删除 3 条无激活源休眠显式激活臂 recent_buy_surge/steady_big_order/steady_low_density；FP81=T313 续三十三 做市买点帧门·持有人增长停滞臂 mm_holder_stall（holderTrendMedianUp==0——最近 8 块≈4s 内持有人数中位数没有上升，庄家停手、持有人开始退出；三窗 125 做市回合 MedianUp==0 的 9 回合 8 亏 Σ−0.35B〔6 死单 + 2 小涨 + 1 大涨「大A」仅 +0.0018 误伤可忽略〕；显式激活臂末位、激活方=普通做市币；2026-12-13 用户「如果持有者不涨，这个票大概率是不行的」「好，落吧」）；FP80=T313 续二十七 做市买点帧门·短时突拉后流动性消减臂 mm_burst_then_dry（FA 键 maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15：一个区块的买入总额 >=1.41 B 把价格短时顶上去、峰值那一秒之后每一秒的成交额只剩峰值的不到 15%——突拉之后买盘没跟上；显式激活臂末位、激活方=普通做市币；2026-12-11 用户「A/B 同时满足我认为就是一个短时间上涨后流动性消减，把 A/B 同时满足 落成一个门吧」）；FP79=T313 续二十五 持续上涨·参与密度低臂 steady_low_density（FA 键 actTradersPerBnb<=6.74：买点前 10 秒每 1 B 成交额的独立钱包数——成交由少数钱包贡献、没有散户参与，与大单买入同族：买入额度大而整体活跃度不好，参与者往往是弱庄；显式激活臂末位、★仅持续上涨一个类型激活（聪明钱子集类型 / 疑似弱庄不带）；2026-12-11 用户「“actTradersPerBnb <= 6.74” 可以先落一个门」，此前问「类型是不是要局限在 持续上涨 这一类上更合适？」）；FP78=T313 续二十一 续 持续上涨家族·大单买入臂 steady_big_order（FA 键 bundledAvgTradeBnb300>=0.168：买点前 5 分钟买入额 ÷ 捆绑有效实体数——买入额度大而整体活跃度不好，买盘由少数大单买家构成、参与者往往是弱庄；显式激活臂末位、激活方=持续上涨 / 聪明钱持续上涨 / 疑似弱庄；2026-12-11 用户「每一个策略，我认为不仅仅需要看数据，还是要想清楚背后的逻辑，因为数据量不大，怕出现过拟合数据的情况。这一批大单的票我看了，感觉门可以落，背后的原因是，买入额度比较大但是整体活跃度又不好，那就意味着参与者往往是“弱庄”。落这一个门吧」）；FP77=T313 续十八 做市买点帧门·两条点位形态臂：mm_fast_block_pull（区块角度拉盘过快 tradedBlkChg10Pct>=50）+ mm_pulse_leg（上涨腿一跳成形 riseConcentrationPct>=98）；显式激活臂末位两位、激活方=普通做市币（2026-12-11 用户「从区块角度（不是时间角度），拉盘速度过快的一批币，很容易高点接盘」+「进行继续优化吧，从新数据看，瓶颈在哪里？如果基于因子过滤，可以怎么做呢」）；FP76=T313 续十七 做市买点帧门·同块成对买入占比过高臂 mm_pure_pair_share（FA 键 bundle2WalletBnbSharePct>=92；显式激活臂末位、激活方=新做市类型；2026-12-10 用户问「同块 ≥2 钱包一起买的占累计买额 ≥92% 这个策略，回测了吗？」）；FP75=T313 续十三 前期买家已跑光臂 prior_buyers_gone（买点前累计买入>=0.03B 的钱包>=5 个、其中仍持有的占比<25% → 拒；阿喵特拉斯 0x5b4c79aa…7777 案「一看就非做市、流动性枯竭」；读门层快照全史 ticks 零 FA 键；显式激活臂末位、仅 famous 冷寂坑 / 信念坑激活；2026-12-10 用户「好，改吧」）；FP74=T313 续十 大单钱包已开始出货臂 mm_big_buyer_dumping（单笔买入>=1.5B 的钱包在那笔之后又卖出>=2笔 且 最近一笔卖出距今<=10s；AI / SAFUPILL 案「单个钱包买太多了，而且在持续卖出」；显式激活臂末位）；FP73=T313 续七 巨大购买块臂 mm_giant_buy_block（单区块买入额 maxBlockBuyBnb>=3B；SAFUPILL 案「一下子拉盘」）；FP72=T315 续十三 recent_buy_surge（见上方注）；FP71=T313 续五 mm_notorious_holder; FP70=T313 续四 mm_heavy_sell_pressure; FP69=FP68(dev_unwound U型)...; FP68=dev_unwound 留存比改 U 型（2026-12-07 用户裁定「尘0% 的也建议干掉，就是买的特别多全卖了，这个抛压估计能把盘面搞死」：留存比 devHold/devSelfBuy ≥50%〔还没走，未来抛压〕∨ ≤尘埃 1%〔全卖光，抛压已现〕两头拦、只豁免中间区间；见 armDevUnwound）。FP67=T311 集中度/静默卸货族流通量门槛（2026-12-07 用户裁定「流通量小但是持仓集中，这并非是坏事」——薄票天然高集中/大比例出货=跟进的散户离场非庄家抽血；bundle_extreme 与 holder_quiet_unload 加 lifetimeBuyVolumeBnb≥10 门槛，见 concentrationMeaningful；线值 10=初始值待校准）。FP66=T295 …；FP64=T294 最后一分钟买入靠尘埃单凑够笔数臂 dust_padded_crowd（见上方 FP65 注）；FP63=T292 持续上涨「高而短的上涨腿」两条显式激活臂（见下方 FP63 注）；FP62=T289 上涨腿「涨幅不平衡」臂 spike_end_entry（见下方 FP62 两行注）；FP61=T286 因子门「臂差集 ∧ 显式激活臂集」同类型崩溃修复 + 叠加式显式激活（2026-12-01 事故：unfired 自 T282 起 policy 同带 factorCheckArmExempt+factorCheckArmActivate → gateActivated allow 分支对 Set 调 includes 抛 TypeError → service fail-open 放行——T282/T283/T285 三次 unfired 集合回测因子门异常 105/105/72 条、unfired 信号全臂链失效且 rise_leg_absent/crowd_buy_in 零生效；另：全臂链类型传激活清单=常规臂链被整条替换的语义缺口。修=exempt 归一化数组 + 新 opts.armAdd 叠加式〔常规臂链照常 + 显式激活臂命中码并入有效拦截集，差集仍可撤〕，引擎按 fp 模式分派：skip→armAllow 替换式、其余→armAdd 叠加式；替换式/全臂链+exempt/纯全臂链三种既有形状 bit 不变）；FP60= // FP60=T283 买点正在下跌腿臂（2026-12-01 用户裁定「建议都接受，干吧」——steady 幸存面（PT104 砍 tc>35 后 51 票）riseLegSec 单调结构：riseLeg=0∧fallLeg>0 的 10 票胜率 20%/大亏 50%/三窗全负（−4%/−6%/−14%）/0 大赢家 vs riseLeg≥30 桶 35 票 ROI 30.5%/胜率 71%——判据 riseLegSec==0 ∧ fallLegSec>0（无上涨腿且处于下跌腿=「反弹确认」未成立的接刀形状）；键缺席 fail-open；显式激活臂（ACTIVATION_ONLY）仅 steady policy factorCheckArmActivate）；FP59= // FP59=T280e 买前涌入钱包过多臂（2026-12-01 用户裁定「作为 BP 过滤因子，就说 买前涌入钱包过多」——steady 三窗买前 30s 捆绑合一参与者 ≥12 的 16 票：仅 1 赢家 +0.109、三窗全负、大亏率 80%、中位 −17%；线值 12=分布 p90 外〔p75=7〕。FA 新键 crowdWallets30s：买前 30s 买入参与钱包数、同块+同额的多地址合一〔有组织扫筹不冒充散户蜂拥——act30 金额会被大单抬高，本键量真实人气〕；键缺席 fail-open 不冒充涌入；显式激活臂（ACTIVATION_ONLY）仅 steady policy factorCheckArmActivate）；FP58= // FP58=T267 老票临买复热臂（2026-11-30 用户裁定「把 ≥300s ∧ 近30s热（a30≥0.3）这一批滤掉吧」——ODDCAT 0x84ff…7777 案，见 T267 台账：基线 0e30e845 老热桶 71 票全 steady，ROI 2.76%/胜率 40.8% vs steady 其余 288 票 14.73%/53.8%；用户理念「票老且冷（叙事认同范围不大），但是靠临买入一波热度上来的，所以一上来大概率就挂掉」+「只针对持续上涨趋势这一臂」=显式激活臂（ACTIVATION_ONLY），仅 steady policy factorCheckArmActivate；判据 tokenAgeSec≥300 ∧ actTotalBnb30s≥0.3（fire 因子表透传零取数；贴线带 [0.28,0.32] 10 票 +5.29% 整体不差、线外 0.301/0.303 两赢家 +0.145 留 A/B 对照线 0.35）；FP57=T256 top2_extreme 臂退役（2026-11-29 用户裁定「撤吧」——T259d 预留修正后 top2 双窗全档净正：集合窗 [70,80) 18 票 67% 胜率 +0.587 / w1003 [70,80) 34 票 +0.789、≥80 21 票 +1.262——70 线坐正桶、任何线无负桶；高浓度区极端双峰〔1a08 +0.525 top2=99 vs d896 −0.112 top2=88〕fire 时刻不可分；当年 38 票 36 损校准=未修正口径+单窗，证据不再成立）：臂函数/常量/门行/链挂点/导出整链删除（历史行归类留 FACTOR_GATE_CATEGORY_BY_ID 条目；top2HolderCircPct FA 键保留=观察键）。FP56=T259b 空窗分界形状线收紧到 ab53 形状（2026-11-29 用户裁定「收紧到 ab53 形状」——引擎 A/B 反证 45/75/1.5×：拦 7 票省 0.093 vs 误伤赢家 0.469 净 −0.37B，三轴全交错不可分；权威 fire 快照 ab53=gapSec 96/ratio 94.86/rr 465.38，逐票试线唯一净正=只拦 ab53）：45/75/150 → 95/90/400。FP55=T259b 空窗分界形状臂落因子门（2026-11-29 用户裁定「45s/75%/1.5× 这个我希望落为因子过滤门，不是落到因子表达式里头」——从 v73 包腿尾子句撤出改门层臂；显式激活臂〔ACTIVATION_ONLY〕，steady 唯一激活方）。FP54=T259b 拆单臂改绝对值带（2026-11-29 用户裁定「我觉得看买入BNB绝对值吧」+ d64e 小额占比虚高案）：判据从占比 [15,30) 改为拆单买额 [0.3,1)——双窗绝对值轴一致净负 28 票 21 损 −0.609B（V69 ≥0.3 12票 10损 −0.288 / w1003 [0.3,1) 17票 12损 −0.326）；<0.3 小额拆单=噪音不拦（d64e 0.188B 放行）、≥1 大拆单=主力吸筹带（w1003 +0.888，a2dc +0.962 在内）放行；占比键 splitBuySharePct90 保留展示不进判据。FP53=T259b 拆单撑盘带臂 split_buy_mid（2026-11-29 用户裁定链：GMGN 捆绑研究第七线唯一跨窗存活信号「连续买入判捆绑」→w90×占比[15,30) 双窗一致净负 26 票 20 损 −0.399B；<15 噪音/≥30 强庄吸筹正形状）——激活通道=factorCheckArmActivate（wash 同款）。FP52=T259b wash 臂对倒钱包线 4→6（2026-11-29 用户裁定「好」）：t253b-wash 30 票误伤面复析（基线 bt-v350 × wash 拦截）——11 误伤 +0.405 里 wc=4 档真阳密度过高（0x1361 −0.094/0x59ba −0.049/0xc4f9 −0.038 都在 4 钱包档），网格唯一净正候选=wc≥6（释放 10 真阳 −0.338 换回 9 误伤 +0.399，净 +0.061；wc≥5 净 −0.15、ratio>85 全系净负）。FP51=T255 修正 fam_holding_thin 总买线 3→2（2026-11-28 用户裁定「修吧」+「修了后也先不用再回测了」）：案源 0xb2ada41a——famous 在场 2.2875B 自卖比 0（重仓背书）被 3B 线判薄盘、wash 版 +0.2555 被洗；命中面 [2,2.5) 桶豁免净 +0.099（救 1 赢 +0.256、放 3 损失 −0.156），[1.5,2) 8 票全损失保持拦。FP50=T256 参与结构三臂（2026-11-28 用户裁定「slope ≤ −0.05 跟 ratio ≤ −25 结合用如何？然后再加 bundle ≥ 70 以及 top2 ≥ 70 吧」——持有者趋势流失（斜率∧增长率联立）+ 捆绑簇/前二持仓极端集中）：fire 因子表透传零取数（wash 同款）；键源=holderTrendSlope/holderTrendGrowthRatio/bundleClusterHoldCircPct/top2HolderCircPct。线扫描（440 票 fire 快照）：AND 联立 44 票/42 损失(−2.071)/2 赢(+0.013)；bundle≥70 19 票/18 损失/1 赢(0)；top2≥70 38 票/36 损失/2 赢(+0.077)——三线并集 47 票/44 损失；两族互补（趋势族 60 票 ∪ 集中度族 43 票，集中度独有 12）。臂在常规臂链（'all' 类型照拦，链序末位=宽形状臂让位具体臂）+ steady armed 激活（factorCheckArmActivate 追加）。FP49=T253b 反作弊识别·对倒钱包簇臂（2026-11-28 用户裁定「落因子过滤门……反作弊识别类别……激活这个门控」）：买笔占比>80 ∧ ≥0.02B 双向成交钱包≥4 → 拒 wash_wallet_cluster——高买占比外表下同批钱包自买自卖（机器对倒盘）；臂恒算展示（anti_cheat 类别门行）、不进常规臂链（'all'/'cheatOnly' 拦截集零变化），仅 policy factorCheckArmActivate 显式激活才拦截（steady_trend_climb 现行唯一激活方；案源作弊票 0x1361 买笔81.6/wash4、0xe377 87.1/wash8 双双命中，19 票栅格 −14.82%/省 0.563B/误伤 3 碎肉）；键源=FA buyCountRatioPct/washWalletCount（fire 因子表透传，零取数）。FP48=crash 形态复核迁因子门（T243，2026-11-26 用户裁定「crash 形态复核（纯代码：无回调 + 无换手的单边下跌）没有必要做复核了吧，直接就是作为一个因子门不就好了」）：judgeCrashForm 从 BP 因子应答器（BPF2）整体迁入本模块成普通因子臂 crash_form——数值提示臂四选一 ∧ chg5≤-1.5（无回调）∧ 尾 10s 买=0（无换手）∧ 尾 10s 有卖 → 拒；挂在臂链末位（前面各臂都没命中才轮到=原 BP 位置可达的同一批形状），不进 CHEAT_CLASS_ARM_CODES（cheatOnly 类型让位，与 crash_numeric 同约定）；BP 因子代回到只评塞单门（BPF3）。FP47=entry_shape 两因子化（2026-11-24 用户裁定「把一部分 Jev 门改为因子门……有一些地方 Jev 执行的也是死板的计算，使用因子反而更加稳定」+「A 档这几个全都搞吧」——判据已全部数值直供、Jev 只做比较的题改纯代码因子；FP47a judgeMaliciousDump=BP69 malicious_dump 桶四腿/单鲸版/相邻两块臂/贴锚臂（BP82）/总成交额豁免（BP78）代码化；FP47b judgeCrashNumeric=crash 数值判序（急跌进行时 chg5≈chg10 同深/趋势打断三口/臂 A/臂 B 判序四步制）代码化，「无回调+无换手」形态复核（价格拱归纳）留 Jev 兜底——**BP 题面不动、BUY_POINT_QUESTIONS_VERSION 不 bump**（FP 灰关/漏判时 Jev 照判全判据，BP68「E 通道保留兜底」同哲学）；拦截在门链最前=省 AF1+cheat+BP 整次 Jev 调用。FP46=oversell_residual 沉寂豁免（T235，2026-11-24 用户裁定「这个庄的洗筹码的手段，洗完了后沉寂要比较久，可以通过买入前的沉寂时间豁免」——案源 神龙犬 0x3beb…7777：账本零买入钱包 09:24:14 低于发行价卖 1.4481B（curve 外筹码 transfer 分仓指纹）→ 58s 沉寂 → 09:25:12 苏醒买波触发 P1 → FP29 拦 → 前向 +960% 毕业）：oversellSecToAnchor（超卖户最后一笔卖距锚秒数）≥ 55 → 不拦——洗筹离场与买点间隔足够久=洗筹阶段已结束、新一轮启动非接刀；null=证据缺席不豁免保持拦〔FP33/36/39/42/43/45 惯例〕。198 命中面扫描（182 全 factorCheck 实验去重）：≥55s 豁免面 47 行=21 票含 3 mega 赢（3beb +960/7c3ad817 +688/f82b045c +298）+2 中赢（+59/+35）、深跌 5 行多为赢家回撤（唯一坏例 4d31428c flat→-25）；<30s 保持拦面大赢率 4.7%（贴锚出货=接刀盘核心猎区不动）；55s 线与 stall 断流卖腿同族（非类整数线）；60s 最干净但案源 58.2s 恰好被挡。台账 T235+T197 补档。FP45=FP27 换手豁免（T230，2026-11-24 用户裁定「这个门应该是拦截 top 持有者砸盘，但这个 case 其实就是换个手」——GWC 0xb712…7777 波钱包 8s 止盈 23~32% 留仓 68~77% 被误拦、锚后 +900% 案）：top5 每个 60s 窗卖出大户都是窗内净买入者（bigHolderSellerMinBuyRatio60 ≥ 1）→ holder_quiet_unload 不拦——先买后卖留仓=换手/止盈非离场砸盘；null=证据缺席不豁免保持拦；170 命中面扫描：豁免面 fwd30m 中位 14.9% vs 保持拦 7.3%（单调梯度 7.3→14.9→19.1→22.2）。FP44=停滞再启动通路（T210，2026-11-22 金狗 中文房间 0x76b0dc29…7777/铁匠 0x39ed13cc…7777/胖橘貓 0x2335bc48…7777 低活跃误拦案，用户裁定「这个策略从来也不是为了召回所有的好票，只是给一个好票模式一个通路」+「这个通路跟 burst 一样，豁免前面的 cheat/unhealthy（可能会有一些 bad case 但是再看）」）：形状=最后 ≥30s 静默段的出口行是非尘买单且孤笔且信号锚在其上 ∧ 沉寂 ≥60s ∧ 沉寂前独立钱包 ≥12 ∧ 仍持仓者 ≥6 且占前期像样买家 ≥55% ∧ 锚前 ATH<80% ∧ 出口行前总成交 <5B（stall-restart.js 单点，原料=cheat 快照 stallRestart* 九键）；命中时**低活跃五臂整体让位+burst 弱波臂让位**（「低活跃」是沉寂本身；弱波与低活跃同一逻辑=小流量推不翻低活跃），散户 PVP（像样买方缺席——四窗 19 张零右尾）与其它臂照常；活跃度前置门侧同形状走 restart_exempt 跳过作弊门直进 BP（CheatCheckService）。四窗 6.5 天面：83 张松口径形状票→严口径命中 14、补丁后能通过 9（翻倍 4）；无灰度键（FP39/42/43 先例，用户直接裁定）；Jev 题面/state 零改动。台账 T210+金狗 JG-37。FP43=launch_fail_dead 换手豁免腿（2026-11-22 登天猫 0xf38f48cf…7777 案，用户裁定「launch_fail_dead 门，做跟大户买入门同样的豁免」+「确保这个票，在所有门能开的前提下买入」）：FP28 臂加 FP42 同款三键豁免（首波 as-of 全清仓 ∧ 后波 ≥2 家持有 ∧ famous 所在块买入占比 <15%）→ 不拦——早窗点火相位（ath 未爬过 40 线即 fire）与「启动失败死盘」同形，但换手结构自证传播力（首波 sniper 走光+后波有机接盘）。案源：登天猫首评 @19.2s ath 33.5<40 被 FP28 拦（FP42 豁免 big_buy_defer 后首拒点漂移到 FP28=本腿），豁免三键全真（首波清仓✓/后波持3/fam 0%）；FP 全关对照臂（bt-v180）同锚买进 +256%。首评过后 fpRetry 不再发生=T198 arb_bot（26s 机器瞬时库存窗）路径自然绕开。null 任一=豁免证据缺席不豁免保持拦〔FP33/36/39/42 惯例〕；无灰度键（同 FP39/40/42 先例）；豁免线与 FP42 共线（BIG_BUY_DEFER_EXEMPT_* 同源改须两处同改）。台账 T209；FP42=big_buy_defer 换手豁免腿（2026-11-22 JG-32f 立法，用户裁定「go」；用户框架原话「前期 sniper 走光，有人接盘（初步证明了传播力），但接盘的力量不能是 famous + 跟单买入，否则就成了 famous 收割票」——只用于本门豁免场景）：豁免条件=首波（开盘 10s 内买 ≥0.1B）as-of 全清仓（净持≤10% 买）∧ 后波 ≥2 家持有（净持≥50%）∧ famous 所在块（≥2 买钱包）买入占比 <15% → 不推迟直接放行。域内 2×2 验证（182 tmp-jg32f-domain.cjs，FP32 域 374 拒点四窗）：B∧fam<15 n=16 stall +1.62B（唯一正组）fwd 中位 54.6% 肥尾 2（登天猫 918/Greg 222）；B∧fam≥15 n=8 stall −0.20B 零肥尾（B' 臂端到端 5 负 1 微正=丁真/女大/人生指南/MEME 全拦在豁免外）；非 B 组 350 张 stall −4.5B=豁免严格限 B 不外溢。全域独立门已否证勿重提（famBlkBun 无条件分层无判别力+杀金狗尾部，金狗重合 5/30=干净换手型子族）。新键源=buy-point-snapshot launchDefer 三锚扩 firstWaveCleared/laterHolders/famBlockPct（roster 缺失 famBlockPct=null）；null 任一=豁免证据缺席不豁免保持拦〔FP33/36/39 惯例〕。无灰度键（同 FP39/FP40 先例）。台账 T208+金狗 JG-32f；FP41=even_split_crew 实体口径豁免（2026-11-22 JG-31 立法，用户裁定「捆绑购买看成是一个钱包」+「直接立法快速推进先粗糙」：臂加豁免腿 holderHHIEntities ≥0.10 → 不拦——同首买块捆绑钱包合并成实体再算 Σ份额²（用户理念原话「这个门主要是控制在交易中筹码完全分散无主力的票，但如果聚合购买说明多个钱包实质是一个，这与基本理念违背」：本门的对象是『实质主体』而非钱包数，聚合购买的多钱包=一个主体，钱包口径 HHI 把『一个主体分 N 路进场』误量成『N 独立持有者均分』=度量与理念错位，实体口径是忠实度量而非放水豁免）（GMGN 捆绑行为单位口径复现：ZKind 0xa79e 锚同块 6 钱包 0.1B 档全走 GMGN 路由 to=0x1de460f3 gas 全 1M，散户 HHI 0.0746→合并 0.3475=新实体接管 51% 主力盘；等额/等量指纹〔T74/T172〕对滑价序列判不出；FP14 whaleWallets 同块并实体先例同构）；null=豁免证据缺席不豁免保持拦〔FP33/FP36/FP39 惯例〕。全域验证（182 tmp-jg24-fp22-ent.cjs，w1003+w1019 even 命中 161 行）：豁免面 43 行 fwdPeak 中位 +10.8 vs 照拦 +1.7、≥50% 密度 3 倍、零深亏峰、跨窗稳定；单臂真实放行 4 行=ZKind +256%（本尊）+国际脸/0x2bb16aef/만세 三险票知情；伤害面=币安锁型拉高中段簇在场秒砸时点（16 采样 6 豁免 1 个 120s 内遭大卖）知情留档；反证=正票系（不对劲/猫厨师）40/41、6/6 仍拦。新键源=cheat-snapshot holderHHIEntities（firstBuyBlockOf 同首买块合并）→ buy-point-snapshot chip 切片透传；不进题面/state/FA 投影。台账 T207+金狗 JG-31；FP40=tail_no_buyer_pressure 深破豁免（2026-11-22 一姐案 JG-18 续，用户裁定「tail_no_buyer_pressure 同样豁免破发」：FP26 臂加同款豁免腿 launchMinVsFloorPct < TAIL_KNIFE_BREAK_EXEMPT_VS_PCT（与 FP39 同一把线 -10）→ 不拦——深破=跌穿发行价 10pt 跌无可跌，「跌完仍无人接」的下方风险模型同样不再适用；null=豁免证据缺席不豁免保持拦。三窗验证（tmp-fc23-tnb-fwd.cjs 182，单臂拒行 304 首拒行票锚后 30min，w1012 冷窗无单臂拒行）：深破层 51 票损耗最轻（中位 fwd −4.3/深跌仅 1 票〔0xe8cb 吕吕 −39.7 锚后价维度，实际买入走 stallClose 止损 −0.07 级=FP26 原档案案源票知情放回〕）vs 浅破层 117 票较重（−10.2/深跌 2）=与 tail_dip 面（FP39）同构分层方向；右尾薄（0x6d7b minVs−21.4 peak +100%）但期权语义同源。案源链：一姐 FP39 单票实证（cf51c210）t1 被 FP26 接棒拒（15:42:05 尾5s买1∧30s卖5）、t2 即使触发 FP26 同命中（15:42:31 win30卖6∧尾5s买0）——同域围堵臂族二连豁免；一姐 t1 时刻 minVsFloor −5.45 浅破仍拦=线内知情。gates tail_no_buyer 门行 value 加破发%；无灰度键（同 FP39 先例）。台账 T206b+金狗 JG-18；FP39=tail_dip_knife 深破豁免（2026-11-22 一姐 0xfc23…7777 案 JG-18，用户裁定「基于破发的情况豁免 tail_dip_knife——基本到了很底部，没啥可以跌的了」：臂加豁免腿 launchMinVsFloorPct < −10（锚窗滚动最低 vs 地板锚深破 10pt，FP16/FP25/FP32 深破豁免 G1 五连收线同线；CD412 破发豁免 ≤0 是拦方向另一族先例）→ 不拦——破发=这轮下杀已跌穿发行价、下方空间结构性有限，「从高点崩塌进行时别接刀」的风险模型不再适用；null=豁免证据缺席不豁免保持拦（FP33/FP36 fail-closed 惯例）。三窗跨验（bt-v164/w1003 热+bt-v159/w1019 中+bt-v155/w1012 冷，单臂拒行〔arms 恰只含 tail_dip=豁免后真正放回形状〕per-token 首拒行锚后 30min 前向收益）：深破层（<-10）183 票损耗最轻（中位 fwd −3.9/深跌 ≤−30% 仅 2 票〔−34.8/−45.2〕）而浅破层 [-10,0] 306 票最重（中位 −14.0/深跌 10 票）=「刚破一点还在跌的路上，深破才是跌无可跌」分层方向与用户语义精确吻合；右尾 5 票 ≥+100%（一姐 +585% fwd/+607% peak 领衔、0xe7b1 +587%/0xbb7b +124% fwd/+424% peak）=FP33 同款期权结构；敏感性：线放 ≤0（CD412 同线）面翻倍至 489 票且浅破层损耗最重不取；0x6dc1（−9.66，peak +107%）卡线外留拦=知情代价。案源：一姐 15:42:32 P1 第二次触发被 tail_dip_knife 拒（minVsFloor −11.21/chg30 −32.8），预算 2/2 耗尽后 15:43:02 主升 burst 0.76B 单秒穿 28.5% 域（debounce 末笔重读吞窗=必然机制非问题，用户裁定），价格 +350% 毕业零成交。无灰度键（三窗验证毕+用户直接裁定，FP36 同款先例）；gates 门行 value 加破发%展示。台账交易 T206+金狗 JG-18；FP38=T205b 三反锚撤回（2026-11-22 v174 对拍否证——A 纯卖触发/B 复活已展开/C mbc≤2 三腿标定 41.9%→50% 但重放反降 39.9%/+1.17 vs v173 41.9%/+1.41：C 腿代理失真切正脸 28 票 +0.35、三键保真漂移漏切 55 张坏面；「留痕 metadata 标定→运行时快照实现」链路结构性不可靠+Jev 重掷面不稳；撤回=放行条件回到纯 isColdStage(ath<80)；FP37 仅存在于研究臂 v174 未投产；勿重提同族提案除非键保真先解）；FP37=T205b 阶段放行三反锚（2026-11-21 用户裁定「落 ABC，胜率保持的高一点」——T205 对拍增量面 215 票（both−ctrl）胜率 41.9% 净 +1.408，三个坏面刀口组合后 110 票胜率 50.0% 净 +1.838 双升；**只作用于 stageCold 放行路径**（actStageColdExempt 开且未火过时才评，火过票/非放行票行为不变），三腿全 fail-closed（证据缺席不释放）：A=触发窗买方在场 nearTail10BuyN≥1（=0 纯卖漂移触发的信号不释——20 票 20% 胜率 Σ−0.243 零尾；⚠GWC 原案 0xb712 即此形状=知情代价，重放中它本就死 FP27 top5 卖 0.164B 轻出货臂，救赎在 FP27 攒批另案）；B=窗口真静 idlePct≥40（<40=放行时复活已全面展开、追进行中的泵不释——56 票 34% 胜率 Σ−0.471 零尾）；C=同块买入波在场 cd.maxBlockBuyCount>2（D3.35 数值锚代理 cheat levels sameBlockBuyWave=0 死区——Jev 答案 FP 时序拿不到；代理标定：mbc≤2 面 60 票 33% 胜率 Σ−0.02 与 sbwLv=0 面交集 46/49，mbc[3,4] 段 112 票 43% Σ+0.99 是肉必须放线不可上移）。否证留档：D=ath[40,80) 段收回净额亏（切面 +0.209 在切盈利质量）不落；A∪B∪C∪E(curVs<10) 胜率 59.3% 但净额跌破基线不落。灰度键 rides actStageColdExempt（无新键， attribution=v173 vs v174 对拍）；台账金狗 JG-15+交易 T205b）；FP36=T198b arbBot 持筹垄断臂流通腿豁免（2026-11-21 案源 0x2ee9…7777 误伤票——两镜像 sandwich_bot〔0xedcbcc31/0x073c01e7，等额同块差 ~30 log 位全天往返、30d 画像 3k 笔/1.5k 票/胜率 23-28%〕锚点瞬时库存 31→35% 被「机器坐筹」误读，5 分钟后两波砸给拉升、锚后 ~6.9×；信号页已加 ⚙️机器钱包图标记同窗落地）：流通小时「在场流通占比」被小分母放大、机器占总供应比例小（0x2ee9 流通 13.7%×35%≈总供应 4.8%）垄断名不副实砸不深——**arb_bot_holdings 加流通腿：chip.circSupplyPct <16.5（FP22 同线）豁免放行**；四窗验证（v164 热窗 419 命中行 metadata 真值+182 replay 老三窗 v159/v155/v145 现存真身 14 命中）：深跌分离稳健——放回面（流通<16.5）288 行前向 **0 票 ≤−30%**（最差 −26.9%）vs 保留面 130 行 15 票深跌；右尾集中热窗（放回面 ≥+100% 9 行全在 v164）；期权结构知情：冷窗放回面 9 行 ret30 全负 0 右尾=损耗面、期望靠 0x2ee9 单票撑（纯成交面 31 行约打平）；敏感性线 10/12 丢右尾（0x2ee9@14.5/Username123@16.1）；null=流通证据缺席不豁免保持拦（FP33 豁免 fail-closed 惯例）；无灰度键（四窗验证已毕用户直接裁定立法，FP22 流通腿同款先例）；台账 T198b）；FP35=T205 活跃度阶段前提+尾部接刀量腿（2026-11-21 金狗 GWC 0xb71209cb…7777 复活拉回误杀案——死盘 56min→0.84B 真金复活→4 笔尘埃卖 0.164B 在空簿打出 -6% 被 tail_dip_knife+act_low 双拦，锚后 +932% 毕业；用户两原则：①活跃度拦截的价值在「火过一段时间后 low=流动性失去」，前期（未火过）不该管——**act low 家族加阶段前提 isColdStage(athVsLaunchPct)=锚前 ATH<80（FP27 同线，共享线 act-stage.js）时 low 五臂让位**（ultra 刻意不受影响=协同出货是当下事实非静默语义；ath null=照拦 fail-closed；灰度键 buyPointCheck.factorCheck.actStageColdExempt 缺省 false）；②量极少的跌不是从高点下来的——**tail_dip_knife 加必要腿锚前 30s 卖额≥0.3B**（TAIL_KNIFE_MIN_DIP_SELL_BNB，CD401 像样卖压同线；灰度键 buyPointCheck.factorCheck.tailDipVolumeLeg 缺省 false；win30 缺席=臂不触发）。同原则贯通 AF1 reject_low 与 cheat 分级门 E 通道（cheatCheck.gate.actStageColdExempt，CheatCheckService/cheat-grade 侧）——低活跃票的最终守门员是 cheat E 通道，不贯通则 FP/AF1 放行的 low 票死在下游（新 snapshot 键 cheat derived.athVsLaunchPct 地板锚）。三窗面（bt-v164/159/155）：act 语义拒绝 2054 票 ATH<80 带右尾 8.7%/死 63% vs ≥80 带 6.5%/71%（未火过带全面更肥；金狗 30 票 9 票 ≥100% 右尾死于此面）；量轴：td+act 双拦∧卖<0.3∧ATH<80=149 票右尾 9.4%/死 44% 全场最肥（纯 td∧卖<0.3 131 票 4.6%=量腿单独放行价值一般、与阶段前提交集才是肥面=空簿漂移让 act 与 tail_dip 同时误命中的同源误读）；台账金狗 JG-15+交易 T205）；FP34=JG-6c 豁免族扩两臂（2026-11-21 用户裁定「只豁免 tail_dip_knife + tail_no_buyer_pressure」：983 票全集首拦行伴随臂实证两臂互为同域围堵主力[130 张重叠/tail_no_buyer 伴随 16 张在 JG6 面]，lifecycle 两臂拦截极准[42 张仅 2 右尾]不进豁免族、act 族不进[首拦行零伴随命中只挡加仓路径]；灰度键/九腿形状/null 语义同 FP33 不变；留痕新增 verdict.tailNoBuyerExempt+trace.tailNoBuyerExempt）；FP33=JG6 tail_dip 有机盘豁免（2026-11-21 金狗 쿠우타 0xc0e896dd…7777 案——金狗集合 30 票 25 拦引出「因子门合理性」专项：T182 尾部接刀臂 w1003 被拦 375 票里右尾 9%（32 票 ≥+100%、金狗 6 张全头部）真实存在但流量筹码轴（trendFactors AUC 扫描）与做市商痕迹轴（cheatDerived AUC 扫描）双双分离不足（最佳单键 AUC 0.73、组合后右尾覆盖 60-78% 必然带 26-46% 主体误伤、命中主体一半死透）→ 用户五轮肉眼精化迭代出「有机盘豁免」形状：**tail_dip_knife 命中时九腿全真豁免放行**（washPairCount=0 无对敲〔null=零对敲与 0 同判〕∧ noBuySellPct<10 无 insider 抛货 ∧ holderHHI<0.2 筹码分散 ∧ totalBuyBnb∈[3,8] 量级带〔**上界 8=零损失强腿**——右尾 10 票全 ≤7.6B、巨量主体 22 张被滤=「量特别多注意力释放完毕」用户判据〕∧ routerEntryBuyPct≥60 散户通道 ∧ top1BuyPct<15 无大户主导 ∧ sameBlockHoldCircPct≤60 无捆绑持仓〔cd 口径替代 FA bundleClusterHoldCircPct——Eagle 反例 83.2%/쿠우타 53.1%/SI 20.5%〕∧ famousTraces.groupBuyBnb≥0.1 famous 参与〔**杠杆最大腿**——损耗面 w1019 10→2/w1012 10→6/w1003 主体无一 ≥30% 峰全死透止损干净；放弃的 3 张全在 +103~208% 低段、保住的 5 张全 ≥+494% 头部〕∧ famousCohortMaxWallets≤3 famous 无重跟单〔kroea 反例=4 vs 쿠우타=3〕）；**三窗跨验（w1003 bt-v164/w1019 bt-v159/w1012 bt-v155——w1103 实验早于 T182 上线无拒行）**：右尾 5（+494~+1030%）/损耗 21（其中中国奶娃/地鼠有 cheat 拉黑白名单+清仓联动快刀、4 张 40-77% 中间带）=期权结构（平时小额损耗换行情日爆发，粗估 0.2B/票 30% 兑现三窗净 +1.5B）；AF1 门链验证：28 张命中 27 张 act=mid/high 全过（T182 触发域=急跌中有成交天然不 low，AF1 与本形状正交）；门链时序验证：右尾 5/5 首个纯 tail_dip 行在场豁免即成交（洛天依首行 big_buy_defer 双臂、45s 推迟窗后 11:33 纯行）；「其他臂兜底损耗」否证（libido/持枪仓鼠 fam_low_exit 命中晚于首买 1 分钟=时序错开先买后被砸）；「距 famous 末卖」不可成腿（损耗组 1~57s 与正例组 55~59s 同分布——libido 的 famous 是砸盘主角/쿠우타 是 8% 小配角，盘面锚不可分）；灰度键 buyPointCheck.factorCheck.tailDipOrganicExempt **缺省 false=关**（enableTailDipExempt opts 透传）；null 语义=豁免证据缺席不豁免保持拦（宁拦不冒充，各腿 typeof 校验）；**新 snapshot 键 famousCohortMaxWallets**（famous 任一买块内非 famous 独立买钱包数 max——人头口径与 famousFollowBnb 金额口径刻意分开）；台账 JG-6（金狗）+交易台账 FP33）；FP32=T201 大户推迟臂 big_buy_defer（2026-11-20 행복의 날개 0x7b0c9b1b…7777 案引出——用户裁定「放到因子过滤模块后，才能支持比较复杂的策略（后续的改进）」选 A 形态迁移：ladder v34 G2 大户推迟门自条件串整段迁入本模块，T180/FP17 同款迁移先例；判定线与条件串时代逐字一致（≥0.79 档→首笔交易+45s、≥1 档→60s、深破<−10 豁免），键源 buyDerived.launchDefer 三锚=FA launchBigBuyBnb（0.19 线+T172/T173 同块等额合并镜像）/sinceFirstTradeSec（T149 首笔可靠买价锚镜像）/launchMinVsFloorPct（T145 锚窗版直传）；键缺席不评=放行（launchSquad 同约定）；⚠消耗语义变化（用户知情）：FP 拒=fire 已消耗 maxTriggers+T110 桶，推迟窗近触发现在落行留痕可定位（此前 condition 层零留痕——本案排查需逐 tick 手工重放条件串才能定位即此痛点）；台账 T201）；FP31=fam_holding_thin 中等跟单豁免（2026-11-20 bt-v163 对拍 5 张方差票引出 famous 跟单研究——YC 案 roster 漂移误拦暴露 thin 分支、用户假设「不怕 famous 砸盘怕跟单卖压」四窗 98 票 famous 在场票真重放验证：宽定义〔首买后全窗非 fam 买〕fam<0.2∧跟单≥1.5 唯一负组表面支持，但用户裁定**slot 级窄定义**〔同 slot+2 内非 fam 买，block 差∈[0,2]≈2.25s〕归因更干净——宽定义把远端独立买入错归因〔蚊脑 0x..宽 3.39B 窄仅 0.002B〕；窄定义下 fam<0.2 域呈 **U 型非单调**：零响应 <0.05B 5 票 win20%〔对倒无人问津〕/中等响应 [0.05,0.2) 7 票 **win71% 最好带**〔有机热度〕/重跟单 ≥0.2 13 票 win31%〔泡沫〕；fam≥0.3 大买域跟单再重也正〔29 票 Σ+2.07 memes/PIKACAT 在此〕=「不怕 famous 砸除非买很大」半句成立；famous 老仓〔首买距锚>180s〕17 票 win82% 最稳；用户裁定「中等跟单 0.05~0.2 可以先豁免」——thin 分支〔soldRatio<0.7∧totalBuy<3∧wallets>0〕命中且 famousFollowBnb∈[0.05,0.2) → 豁免放行 branch=fam_holding_thin_exempt_follow；**新 snapshot 键 famousFollowBnb**〔famousTraces 同源：群体首买 block 起 3 slot 内非 fam BUY 合计；首买 block 缺失→null 豁免证据缺席不豁免保持拦宁拦不冒充〕；thin 四窗成交面仅 3 票存在感极低=本豁免主要价值在前瞻保护+YC 类 roster 漂移误拦的减害；豁免带两端外〔<0.05 零响应/≥0.2 泡沫〕照拦；台账 T200；FP30=机器持筹垄断臂（2026-11-20 用户裁定「arbBot 持仓占比直接落因子门」：arbBot 组净持筹占在场流通 ≥30%〔D3.35 Σ正净分母；snapshot 注入钱包集（GMGN 画像 arbitrager/sandwich_bot/wash_trader 并集）service 进程启动预加载静态快照——**信号路径零查库**〕→ 拒 arb_bot_holdings——「机器坐着筹码」存量口径死盘：套利/三明治/洗盘机器组合计坐掉三成在场流通=无有机持有人纯机器互吃；**流量轴结构性失明的补集**——机器买完停止买入后流量降回 11~18% 但筹码坐着（0x788fd8a9 流 11%/持 45%、0x64ed2dab 流 9%/持 61% 类形状只有本口径可见）；案源链=0x4fe71b 庄 55s 脉冲案引出用户洞察「不能光看参与者，得看买入点位的持仓比例」——持仓口径把流量同形的赢/输分开（28ad top1 29%/正持人 8 筹码摊开 vs 死盘 top1 36~76%/正持人 3~7 坐着等接盘）；四窗跨验〔w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145〕23 票 6 胜净 −0.23 **四窗全负**（−0.15/−0.04/−0.01/−0.03）零大赢误伤（28ad arb 持 24%/ba5e 0% 天然门外=与流量版 r60/arbBot 流量轴的本质差异）；线值 30=四窗校准（10~30% 带 +1.93 正不带中间带）；净额可负（组清仓离场恒放行）/null 容缺不拦〔钱包集未注入/wallets 空〕/空集 fail-open 臂钝化；同轮发现存档（memory router-entry-gate-not-viable）：流量版 arbBot≥20% 18 票 −0.29 四窗全负（攒批并入本臂域）、arbBot 流量 (0,5%)=全场最优带（正向倾斜候选勿拦）、画像占比/gmgnUser 占比=有梯度无负袋（28ad 永在大头格=人群质量轴负端不可拦的结构性天花板）；台账 T198；FP29=分仓出货残局盘臂（2026-11-20 CI 0xf818ac2c/MOLLY 0xd657ad14 工厂流水线死盘取证立法——用户点「味道很像」深查出同一生态：CI creator 0x6ce58d1f 三天发 92 票的 flap 工厂、MOLLY 出货户 0x04d7cae5 买 0.246 卖 1.321（筹码全来自 creator 链上 transfer 分仓）+ 三胞胎等额同块对倒 0.247×3 + 真实外部买方=0，引擎买入后 90s 断流 stallClose 离场 −26%/−33%；用户裁定立法「这个需要立一个门……放到活跃度检测这个环节，或者在因子过滤环节拦住也行」→ 研究三轮收敛（等额簇/self-wash 无分离力否证、「同步卖出」腿买点不可见结构性不可用）→ **落 FP 因子门（纯代码数值臂，挂点=门链最前省 Jev+零判读模糊，CD400 先例路线）**：**oversellBnb≥0.5B（超卖钱包合计——单钱包卖 ≥0.3B ∧ 卖>买×1.5=curve 外筹码来源账户，transfer 分仓在买卖账本上的唯一可见指纹）∧ anchorWalletN≤12（锚窗独立钱包数=微型盘无真实参与者群体）→ 拒 oversell_residual**——「活跃度是自产的」：分仓账户在出货+盘面参与者极少，对倒制造的假活跃骗过 act 门。四窗跨窗验证〔w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145〕**9 票全负零正票 Σ−0.147**（MOLLY −0.0654/ZEC −0.0627/OOC 超卖最重 1.44B/BI 1.20B/nissan/岳不群 OOC ZEC calico FROGE FLOW 平），与 FP26/27/28 命中面零重叠净增量 8~9 票（MOLLY 或被 FP28 先拦）；**两腿缺一不可=组合分离**：超卖单腿 92 票 Σ+0.71 正（creator 预留筹码兑现遍地——Tiltpad +0.246/ASTER +0.15/PIKACAT +0.28 正票都有「买 0.00 卖 0.3」钱包）、钱包≤10 单腿 114 票 Σ+1.21 正（小盘本身非空头信号）、合取才全负；敏感性：钱包 12→14 翻正（Σ+0.047，13/14 钱包票有真实参与者群——**钱包 ≤12 是硬腿**）、量线 0.4 引 2 正票 Σ0.023/0.6 丢 4 票=0.5 最优带；同轮否证勿重跑：**等额同块买入簇**（56 票 26 正 Σ+1.35——GMGN 跟单生态常态，memes +1.43 即 7 钱包等额 0.11 跟单）/ **self-wash 同钱包先卖后买**（11 票 3 正 Σ+0.29）均无分离力不可立法；**「同步卖出」维度买点不可见**（三胞胎 07:32:01 才同块卖、买点 07:31:54 看不到——只能做卖出侧信号 T161/T167 同族，买点门结构性用不了）；**CI 型（纯对倒无 transfer 超卖）不在域内=知情缺口**（CI oversell=0：creator 0.625/0.497=1.26 倍、对倒手 0.889/1.004=0.88 倍均真实买卖闭环）待 creator 维度（连环发币工厂指纹）另案研究；新 snapshot 键 oversellBnb/oversellerN/anchorWalletN（aggregateWallets per-wallet 买/卖账本剔路由，两处常量 BP_OVERSELL_WALLET_MIN_BNB=0.3/BP_OVERSELL_BUY_RATIO=1.5 提取口径线在 snapshot 侧、门线 0.5/12 在臂侧）；null 容缺不触发〔宁漏不冒充〕；台账 T197；FP28=早窗启动失败死盘臂（2026-11-20 bt-v162〔d29420e7 10-03~05 48h sender 完备热窗首测〕因子分析立法，用户看 43 票信号页后裁定「改成 7 秒吧，然后落吧」：**athVsLaunchPct<40（开盘以来从没拉起来过——FP18 域〔ath≥40「涨过又崩」〕的镜像盲区）∧ tokenAgeSec<90（早窗开盘段）∧ nearTail7BuyN≤2（锚前最后 7s 买入笔数——买点此刻尾段没人买）→ 拒 launch_fail_dead**——「启动失败死盘」：开盘一分半内 ATH 没超过 40%、买点时刻尾 7 秒至多 2 笔买入、卖单寥寥（selN 大多 1~4=FP26 的 selN≥5 卖压带够不着）——买入后直接断流出场。四窗跨窗验证〔w1003 热 v162/w1019 中 v158/w1012 中 v150/w1103 冷 v145，全部 sender 完备窗〕**43 票胜 8 净 −0.631 四窗全负**（−0.312/−0.087/−0.069/−0.164），误伤面 8 张正票全部 ≤+0.043 零大赢（最大 Bramble +0.043/Missy +0.0405/车水马龙 +0.039）；**t5N 腿是分离关键**：去掉该腿（仅 ath<40∧age<90）四窗合计 +0.70 正——同样低 ATH 早龄但尾段买力 ≥3 的票是「正在启动」的好票，三腿合取=「启动失败」的精确定义；**7s 窗取代 5s 窗=用户裁定**（Missy 0x89aa…7777 实证：尾 5s 0 笔但 t-6s 三笔真实买力恰在格外=5s 窗边界效应，6/7s 窗=3 笔即救出 +0.0405；唐三角 0x5be3…7777 对照 [2,2,2] 三窗同值=真死盘救不回；凑凑 0xb921…7777 同款边界票 t-6s 有 0.49B 买力）；**新 snapshot 键 nearTail7BuyN**（锚前 7s 买入笔数，行数口径与 nearTail5 族同构并存——5s 族仍是 BP 题面判读原料题集不 bump，7s 单键仅本臂消费）；案源亏票：Maggie −0.068/MOLLY −0.065/小团子 −0.046〔热窗〕、Ardot −0.045〔冷窗〕、小克劳德 −0.040/AU −0.039〔中温〕全带 exit=stall:almost；与 FP18 正交=域互补（涨过又崩 vs 从没涨起）、与 FP26 正交=卖压带外（selN 无要求）、act 门外（AF 常判 high/mid 有流量）；挂 FP26 后同「尾段买力」族相邻（FP26 更具体的卖压证据先认领）；null 容缺不触发〔宁漏不冒充〕；同轮否证勿重跑：W3 未收复深跌热窗版〔三窗大翻正 w1103 +1.58〕、W4 单庄轻出货〔三窗翻正〕、W2 FP27 域外 bhs 带〔混合〕、W5 t5N≤2∧轻卖压带〔w1012 +0.089 翻正攒批〕）；FP27=大户静默卸货臂（2026-11-19 bt-v158 因子分析续挖立法，用户裁定「先落吧」：bigHolderSellBnb60∈[0.1,0.3)〔top5 正净持仓者 60s 轻量出货带——锚窗全量 ticks 算 per-wallet 净 token 持仓〔买加卖减、剔 9 址聚合路由伪钱包〕取正净 top5，**清仓离场者净 ≤0 自动出局**=本键天然只量在场持有者〕∧ athVsLaunchPct<80〔票还没走完一轮大周期〕→ 拒 holder_quiet_unload——「上升/中途庄提前离场」：还持有大量筹码的人在偷偷卖而生命周期尚未走完，此时出货=阴跌抽血前兆非兑现；三窗重放〔w1019/w1012/w1103〕**21 票胜 5 净 −0.374 三窗全负**（w1019 −0.250〔9 票含 Tự do −0.074/大小姐 −0.070〕/w1012 −0.100/w1103 −0.024），误伤面仅 5 张全部 ≤+0.03〔最大天狗 +0.029/水军 +0.026/Doki +0.0096〕零大赢票；与 FP16/FP25〔ath≥100 走完一轮残局门〕互补=**生命周期两方向闭环**（ATH<80 途中离场 vs ≥100 走完残局）；**⚠上界 0.3 必须=非单调实证**：bhs≥0.3 重出货三窗反而 +0.30 正——重砸=换手完成有人接走〔ASTER 类深砸重启形状〕，轻出货 0.1~0.3 才是抽血；ath<80 单独三窗 +5.13 正=分离来自组合非 ath 腿；**famous/聪明钱不合并**〔2026-11-19 三口径对拍否证：top5∪famous(37址)∪smartmoney(158址) 独有增量三窗净 +1.44 伤——memes famous 卖 0.35 仍 +142% 一票否决、CMC sm 卖 0.31 仍 +17%；名单钱包「在场重仓持有」已在 top5 隐式覆盖、已边卖边走〔top5=0〕的裸卖出额无分离力——现有 famous 门族全带形状腿〔FP10 全清+低价域/FP9 波内占比/FP11 快闪〕正因如此，维持纯结构口径〕；与 FP26 命中面重叠〔大小姐/라이언断流族〕→ 挂 FP26 后=断流预测器先认领、本臂接住非 FP26 的出货票；键源 buyDerived.bigHolderSellBnb60+athVsLaunchPct 现成键零新增；null 容缺不触发〔宁漏不冒充〕）；FP26=尾段买力枯竭+卖压在场臂（2026-11-19 bt-v158〔7ae8e398 win1019 48h 全门链〕交易数据因子分析立法——用户确认形状「30 秒内的活跃度相当部分被卖出掌控，买入又偏弱」+裁定落 FP26：win30 卖单 ≥5 笔〔流量被卖方掌控〕∧ 尾 5s 买入 ≤1 笔〔买点此刻接盘的人已经走了〕→ 拒 tail_no_buyer_pressure——「卖压驱动的假活跃」死盘：卖单滚动维持吞吐 4~5B/min〔act 族 L1~L5「吞吐死寂 <1B/min」线结构性失明——方向性信息无消费者〕、买方缺席，买入后唯一流动性来源=新买家进场而尾段明示不在场；三窗重放〔w1019 bt-v158/w1012 bt-v150/w1103 bt-v145，273 成交票〕**20 票 0 胜 17 负 2 平净 −0.44**，w1019 命中 8 票含该窗前两大亏〔大小姐 0x1ec898…7777 −0.0699/吕吕 0xe8cb59…7777 −0.0693〕且 8/8 全部断流出场〔stallClose〕；阈值敏感性 selN=5 最优〔4 引入 3 张赢票/8 丢命中面〕；sbw 腿可省〔sbw=burst 子集仅 1 票 −0.018 也负——纯数值版无前视问题可直接挂最前门〕；与 CD414（重砸盘 15 钱包/2B/净−1.5）正交=互斥序在 cd414 后重砸盘码先认领、本臂管线外轻量阴跌；与 FP18（进行时崩塌 chg5/chg30 双负）正交=不限动量管「跌完仍无人接」〔命中面 FP18 形状仅 5/20〕；BP74「买入力在场豁免」〔尾10s 买≥3∧0.1B 放行〕的纯代码反向镜像——题面判读 Jev 未稳定执行〔BP61 铁律又一支〕；边缘命中票阿峰理论 0x0524…57777〔开盘收割余波型：净流 +0.44 但尾 5s 仅 1 笔买、unrec −9.71 恰浅于已否证 A1 臂 −10 线从缝里漏过被本臂接住〕；否证面勿重跑：D1 尾10s卖钱包≥2∧win30卖≥7 三窗全伤〔w1103 +1.62〕、A2/A3 未收复深跌族 win1012/1103 翻坏、sbw 数值代理 burst5Bnb<0.3 分布重叠不可行；键源 buyDerived.activity.nearTail5BuyN+win[30].sellN〔纯现成键零新增 snapshot 键〕；null 容缺不触发〔宁漏不冒充〕）；FP25=T192 大周期卖压残局臂（2026-11-19 bt-v156 0x54e33173…7777 案，用户裁定「这个不是 burst，但从我的角度也应该被拦」+「这种小反弹在代币尾声状态应该都起不来」：走完一轮 ath124.4%/总额15.67B 的票 32s 静默后卖单砸簇〔簇卖占 58.7%/0.49B，+10s 4 钱包同秒卖 0.338B〕+17s 双买反弹，ladder 腿恰在反弹瞬间 fire〔chg5 +7.91 废 FP18「进行时」两腿刀〕→ 买入 90s 断流 almost 延长档平手出局 −0.0034。FP16 六腿里总额/ath/静默/波买全过、卡在 D3.67 波锚 null——按笔数最密 5s 窗被卖簇劫持窗内零 BUY → sinceWaveEnd 无法计算 → 波近锚腿证据缺席 fail-open〔FP16 与 CD401 的簇键/D3.67 波键两族口径混用结构性缝〕。臂=FP16 同主干〔ath≥100∧总额≥11∧静默≥30s∧深破豁免<−10 全复用〕+CD407 最大流量簇两腿〔卖占比≥50∧卖额≥0.3=CD401 同线〕+簇贴近锚〔**新 snapshot 键 burstSecSinceSegEnd**=簇末行距窗末秒，D3.67 波锚卖簇劫持形状结构性 null 本键以簇自身末行定位〕→ 拒 lifecycle_sell_residual；买入涌入归 FP16、卖出砸出归本臂两臂对称分工不修波定位器；今晨双门 FP21〔posH=22<25 户数腿失〕/FP22〔HHI=0.126≥0.10 集中度腿失〕均差一点且均系筹码维度非生命周期维度天然不管此形）；FP24=T191 FP16 总额线降线 15→11（chibi 0x854d4f2f…7777 案：总额 11.5295<15 漏面，用户裁定「接受这个误伤」案源锚定取整；T∈[10,11.5] 两窗拦面全同=带内数据等价；深破豁免腿不动两张真重启票正确放行）；FP23=T190 相邻双块捆绑砸盘尾承接臂（2026-11-19 bt-v156 0x2b63c82e…7777 ASCEND「大量捆绑砸盘尾声票」案立法，用户选线 CD403 卖方 ≥8 只拦极端+追裁定「偏前期」案特性（后期代币下跌段连续两 slot 砸盘 8 个=正常市场化抛售不拦，注意误伤）：**前期域 票龄≤600s** ∧ dump2Block 卖方≥8 ∧ 合并卖额≥0.5B ∧ 跌幅≤-10% ∧ 距锚≤60s ∧ 承接比<0.3 → 拒 dump_pair_low_absorption〔CD403 单块 ≥0.5B 达标口径对跨两块分摊捆绑砸盘结构性失明的补集；BP78 总额≥20B 豁免照抄；三窗重放拦本案 1 票全负零误伤、AZ 案票 0x397a 五卖方用户知情漏〕；键源 buyDerived.dump2Block+tokenAgeSec——sellers 剔路由/dropPct 含 outlier 事实口径/followBuyBnb 已剔 BP85 闪进闪出）；FP22=T188 持仓均等作弊仓臂（筹码结构维度二连——2026-11-19 用户裁定「HHI 这么低是作弊票的概率比较高」「这一窗算是持仓均等异常的作弊仓，没有明显误伤，可以落」+同日二修流通腿「只控流动筹码比例高一些的——『不对劲』这种我还想救一救」线值三裁取 16.5：HHI<0.10 ∧ 流通≥16.5 → 拒 even_split_crew 团伙分仓已派发指纹〔四窗验证：拦 11 票 −0.252 大亏全拦〔0x531d/CEPE/DND/低电量/치이카와/Burn〕/救 16 票 +0.473 大肉全保〔不对劲 +131/猫厨师 +55/프론티어 +38/大美 +24〕；键源 cheat-snapshot holderHHI+circSupplyPct→buyDerived.chip；HHI=Σ份额² 对尾部尘埃免疫与基尼互补〕；FP21=T187 持有者打散臂（筹码结构维度立法——2026-11-19 用户裁定「代币已经交易了一段时间，参与者比较多，筹码已经完全打乱形不成主力了」+「通过 top1-2 的集中度把薄肌俱乐部救回来」+「落到因子过滤模块即可」：正净持有者 ≥25 ∧ top1-2 集中度不足 → 拒 holder_scatter，豁免=top1HoldCircPct≥45 ∨ top1Top2HoldCircPct≥60（有主力承接在场——两窗 bt-v155/156 全成交面 16 票 −0.30 止血/误伤 3 正票 +0.109 用户知情接受〔雅迪X5 0x0c959153 realPct+24 但闪跌闪拉真实交易吃不到点位〕；键源 buyDerived.chip〔CD 锚窗口径 posHolderCount/holdingsProfile circPct，D3.35 在场流通分母〕；两窗豁免臂零触发=纯前瞻保护，薄肌 0x51a17dda h=19 天然不进门）；FP20=T167d FP10 豁免换轨：末卖后在外流通谷值≤9%（T167c 10s 冷却线随退役——距锚随时间过线=多信号自愈 bt-v154 实证仅推迟 4s；谷值只随真实卖回下降，出清更深=语义自洽），0x6075 苏琳案二修；FP19=T167c FP10 豁免最短冷却（破发豁免须距 famous 末卖 ≥10s——末卖数秒内深破=砸落进行时非清场完成，0x6075 苏琳案四张真空接刀 −0.149 止血、28ad dist=16s 精确保留豁免，10s 取线留 6s 余量防同型票 dist 浮动误杀 +1.4 级尾部）；FP18=T182 尾部接刀臂（域内崩塌进行时不接刀：拉高过+回低位 ∧ chg5<-5 ∧ chg30<-5 → 拒 tail_dip_knife，bt-v147 0x51d9e360…7777 案研究立法——域腿不可去掉，对照组接刀是肥尾机会）；FP17=T180 首两波大部队×高占比（wave≥8 ∧ dom≥30 不买，0x17b09420…7777 案；首落 ladder v32 后同日用户裁定迁移本模块「放到因子过滤模块吧，不要放到信号触发模块了」——键源 buyDerived.launchSquad 两锚）；FP16=大周期 burst 残局（走过一轮+burst 不买，bt-v147 瓦尔哈案）；FP15=T174b burst 弱波大户合并口径（同块∨同额并为一个钱包，M4GA 案）；T175 N 升格臂同日证伪撤回（见 enableCheatArms 段注释）// FP62=T289 上涨腿「涨幅不平衡」臂 spike_end_entry（买点是腿的最后一跳：买入前最后 3 秒完成的涨幅占当前上涨腿涨幅
//   ≥50%）——显式激活臂（ACTIVATION_ONLY）；激活方=unfired（2026-12-02 用户裁定「激活」「持续上涨臂 不在这里改」）
// FP65=T294 最后一分钟买入多为超小额·靠尘埃单凑够（2026-12-02 用户看完 T293 小集合对拍后裁定「「只靠尘买单凑笔数」那这个情况
//   我觉得再通过一个机制识别并挡住吧」+「挡住尘埃单本来的期望是摒除这种特别小的干扰，但是如果全部都是尘埃单，那就是另一回事了」）：
//   dust_padded_crowd——T293 同一条判据（买前最后 60 秒买入 ≥5 笔 ∧ 单笔 <0.049B 占比 ≥75%）**连尘埃单一起数**命中、而不计尘埃单
//   的口径（上一臂 tiny_buy_crowd，FA buyCount60s 键内尘线 0.0029）未命中 = 笔数或占比是尘埃单凑够的 → 拦。两臂互补：T293 命中归 T293。
//   数据源=门层快照近窗（买点快照口径 (tEnd−60, tEnd]，含 collector 尘 tick——实时 collector 行环对尘 tick 照常入环只是不喂 FA、
//   回测 tick 索引全量，两端同源；FA 两端都不数 <0.0029 的买单，故本臂不读 FA 键做统计，只读 FA 两键判上一臂是否已命中）。
//   依据=三窗 v88 现行仍买 360 张：含尘口径 20 张 5 胜 Σ −0.3343 B（三窗皆负、0 大赢），其中 T293 已拦 12 张，本臂增量 8 张 1 胜、
//   中位 −8.7%、大亏 4 / 大赢 0、Σ −0.1427 B（逐窗 −0.0369 / −0.0369 / −0.0691）；542 集合同口径增量 3 张 0 胜 Σ −0.0775 B；
//   增量票买后 5 分钟末中位 −16.8%（其余 −0.9%）。⚠字面「全部都是尘埃单」在成交票里不存在（尘埃单占比 ≥80% 为 0 张、≥70% 仅 1 张），
//   「尘埃单占比过半」是赢家形状（13 张 8 胜 Σ +0.19 B）——可拦的是「最后一分钟没有像样买入、小额与尘埃单凑过线」这一族。
//   ACTIVATION_ONLY——仅 steady / 弱庄 policy factorCheckArmActivate 列出才拦（与 T293 同激活面）。全档=交易台账 T294。
// FP64=T293 最后一分钟涌入的买单大多是超小额（FP64，2026-12-02 用户看 w1102 实验 a47a80a9 票 链上领头羊 0xc2867c3e…7777 信号页：
//   「3 个大额交易，加上一大堆的小交易……能不能用『腿内后期全部都是超小额』拦一下」→「或者说大多数都是超小额」→
//   「那就按照 原始笔数 >=5 落吧」）：tiny_buy_crowd——买前最后 60 秒买入 ≥5 笔（原始笔数、单笔 ≥ 尘线 0.0029 才计）∧
//   其中单笔 <0.049B 占比 ≥75%（FA buyCount60s / tinyBuySharePct60s）。三窗基线 v88 现行仍买 360 张里 12 张 4 胜、
//   Σ −0.1916 B、三窗皆负、0 大赢。ACTIVATION_ONLY——仅 steady / 弱庄 policy factorCheckArmActivate 列出才拦。
//   全档=交易台账 T293 +「上涨腿内钱包数 × 结果诊断·续」。
// FP63=T292 持续上涨「高而短的上涨腿」两条显式激活臂（2026-12-02 用户裁定「那就把『腿龄 <30s，不分起点』干掉，
//   以及把腿高度超过 30% 干掉」；全档=交易台账 T292 +「持续上涨臂·『高而短的上涨腿』诊断」）：
//   ① rise_leg_too_short 上涨腿不足 30 秒（riseLegSec < 30，含下跌腿中的 0）——三窗基线 v88 持续上涨执行交易 260 张里
//      腿龄 <30s 的 27 张 6 胜（22%）/ 中位 −15% / 大亏 18 大赢 1 / Σ −0.4729 B，三窗皆负，假世界 p<0.001、留一窗三折同线；
//      只限持续上涨（未火低活的短腿 23 张 48% 胜 +0.10 B 不激活）。
//   ② rise_leg_start_high 上涨腿起点过高（riseLegStartVsFirstPct > 30：腿的起点较首价已涨超 30%=腿不是从底部起来的）
//      ——17 张 6 胜（35%）/ 中位 −11% / Σ +0.2932 B、ROI +8.6%（类型均值 15.5%）。
//   两键都是 FA 既有键（fire 因子表透传零取数）；ACTIVATION_ONLY——仅 steady / 弱庄 policy factorCheckArmActivate 列出才拦
//   （弱庄=steady 子集形状、policy 同 steady；其判据 launchPullbackN==0 使两臂结构性不命中——三窗 61 张 0 命中）。
//   引擎对拍（260 票集合 t292-steady260，主包 v91；对照 577ddb7f→ffe517c9 vs 317f7d3f→719d07f8）：256 → 219 票、ROI 16.60% → 18.72%、
//   净额 −0.2970 B；逐臂=腿龄臂 26 张 Σ −0.2138 B（只拦第一条 ≈ 230 票 +8.7119 B / 18.94%）、起点臂再拦 11 张 Σ +0.5109 B 三窗全正
//   ——第二条叠在第一条上为负（按用户裁定两条都已落；是否撤第二条待用户看完数据裁定）。




// ── FP3 famous 两法（btv134 复审轮立法，2026-11-16 用户两分法裁定：「第一种，
//    盘面尚未起来，famous 抢跑，如果持有过多，就很危险，它一般会选择砸盘；
//    第二种，盘面已经热了一段时间，有 famous 参与比较多，它（们）已经收割
//    一遍了，然后我们的低价策略在下跌后接到。这两种需要拦住」+追裁定
//    「第二种不仅看占买也看占卖」）。键源=buyDerived.famousTraces（roster v7）
//    + cheatDerived.totalBuyBnb（锚窗总买）+ buyDerived.chg30Pct。
//    61 张 famous 票全量验证（btv134-famous-full）：一法 17 张亏 15 赢 2
//    （Σ−0.31）、二法双门 15 张亏 11 赢 4（净改善 +0.318）；合计净改善 ~+0.46） ──
/** 一法线：自卖比 <70%=在场持有（收割未完成） */
const FAM_HOLDING_SOLD_RATIO = 0.70;
/** 一法线：薄盘=锚窗总买 <3 BNB（盘面尚未起来——famous 是唯一流动性来源） */
const FAM_THIN_TOTAL_BUY_BNB = 2; // T255 修正（2026-11-28 用户裁定「修吧」，案源 0xb2ada41a）：3→2——
// 引擎 A/B 误伤 0xb2ada41a +0.2555（famous 在场 2.2875B、自卖比 0=重仓背书被 3B 线判薄盘）；
// 命中面扫描：[2,2.5) 桶 4 票（3 损失 −0.156 / 1 赢 +0.256）豁免后净 +0.099；[1.5,2) 桶 8 票
// 全损失保持拦。2B 下 2.29B 重仓背书不再薄盘。
/** T200/FP31 薄盘分支中等跟单豁免带（slot 级即时跟单 [0.05,0.2)——四窗 U 型
 *  最好带 win 71%；零响应与重跟单带不豁免保持拦） */
const FAM_THIN_FOLLOW_EXEMPT_MIN_BNB = 0.05;
const FAM_THIN_FOLLOW_EXEMPT_MAX_BNB = 0.2;
/** 一法线：正在砸=chg30 < −15%（持有未卖+深跌=砸盘进行时——6/6 全亏零误伤带） */
const FAM_DUMPING_CHG30_PCT = -15;


// ── FP47a malicious_dump 桶因子化（2026-11-24 用户裁定「A 档四题全搞」：
//   BP69 entry_shape 恶意砸盘桶判据 100% 数值直供——四腿/单鲸版/相邻两块臂/
//   贴锚臂（BP82）/总成交额豁免（BP78）全部代码化；Jev 题面不动兜底
//   （FP 灰关/漏判时 Jev 照判，BP68「E 通道保留兜底」同哲学）） ──
/** MD 腿① 砸块卖额下限（题面直供 ≥0.5 BNB；dumpBlock 候选预筛 0.3 线宽于此，四腿必须自验） */
const MD_MIN_SELL_BNB = 0.5;
/** MD 腿② 块内跌幅上限（dropPct≤此；snapshot 口径=末价/首价−1，负值域） */
const MD_MIN_DROP_PCT = -10;
/** MD 腿③ 卖方阵列下限（剔路由口径，snapshot 已剔） */
const MD_MIN_SELLERS = 4;
/** MD 腿④ 砸后 60s 承接比上限（<此=承接不足坐实） */
const MD_MAX_FOLLOW_RATIO = 0.5;
/** MD 单鲸版：卖额下限（≥1.0 BNB 独砸，不要求卖方数） */
const MD_WHALE_MIN_SELL_BNB = 1.0;
/** MD 单鲸版：最大卖家占比下限（≥30%） */
const MD_WHALE_MIN_TOP_SELLER_PCT = 30;
/** MD 贴锚臂：距锚 <此秒=承接观察窗未启（BP82；ratio 恒 null 不冒充承接） */
const MD_ANCHOR_MAX_SEC = 10;
/** MD 贴锚臂：砸后已见买入占砸卖额 <此=尚无人接（BP82「参考 <30%」） */
const MD_ANCHOR_MAX_BUY_RATIO = 0.30;
/** MD 总成交额豁免线（BP78；与 mapper DUMP_EXEMPT_TOTAL_VOLUME_BNB=20 同源——
 *  市场化恐慌抛售≠庄出逃；贴锚形状不吃豁免（BP82 收紧）） */
const MD_TOTAL_VOLUME_EXEMPT_BNB = 20;

// ── FP47b crash 数值判序因子化（同裁定）：急跌进行时/趋势打断三口/臂 A/臂 B
//   判序四步制代码化；「无回调+无换手」形态复核（价格拱归纳）留 Jev 兜底。
//   ⓟ=候选定线（对拍校准后用户裁定）──
/** 急跌进行时 chg5 深负线 ⓟ（题面「两位数级」；样本 -22~-44.7） */
const CRASH_CHG5_DEEP = -10;
/** chg5≈chg10 同深差 ⓟ（题面样本 0~3pp；≤此=无铺垫进行时） */
const CRASH_CHG_SAME_DEPTH_GAP = 5;
/** 摆点轴：最近确认摆高距今 ≤此秒 */
const SWING_NEAR_SEC = 60;
/** 摆点轴：现价距该摆高 ≤此% */
const SWING_VS_HIGH_PCT = -25;
/** 打断家族形态前提：上升腿时长 ≥此秒（秒级开盘脉冲不算） */
const SWING_RISE_MIN_SEC = 60;
/** 打断家族形态前提：上升腿涨幅 ≥此% */
const SWING_RISE_MIN_PCT = 20;
/** 打断余波域：锚前 30s 内深 5s 段 ≤此% */
const DIP_WAVE_PCT = -15;
/** 打断余波域/臂 B 坐实：现价距段起点未收复 ≤此% */
const DIP_UNRECOVERED_PCT = -20;
/** 深段距今 ≤此秒 */
const DIP_MAX_SEC_AGO = 30;
/** 臂 B 深段坐实：深 5s 段 ≤此% */
const DIP5_MIN_PCT = -18;
/** 臂 A：尾 10s 卖可观推进线 ⓟ（题面「0.4~1B 推进」参考） */
const ARM_A_TAIL_SELL_BNB = 0.4;
/** 臂 A/臂 B 共用：尾 10s 买「纯尘/归零」量级线（<此=买力不在场；单笔大额不弱） */
const ARM_A_DUST_BUY_BNB = 0.1;
/** 臂 B 买入力在场：尾 10s 买 ≥此笔 */
const ARM_A_MIN_BUY_N = 3;
/** 臂 A 反例区分：近窗像样单笔 ≥此 BNB（题面直供 0.19） */
const ARM_A_BIG_SINGLE = 0.19;
/** 臂 A 反例区分：近窗买入 ≥此级且含像样单笔=换手在场不落（题面「≥0.5B 级」） */
const ARM_A_NEAR_BUY_BNB = 0.5;

// ── FP48 crash 形态（无回调 + 无换手的单边下跌；T243）：原 BP 因子应答器 BPF2 的
//   crash 形态复核因子臂整体迁入——「复核」这一步不再存在于 BP 门，就是因子门的一条臂。
//   judgeCrashNumeric（FP47b：急跌进行时/打断三口/臂A/臂B）在臂链更前，本臂只接它
//   放行后剩下的「缓跌 / 阴跌」形状。──
/** 提示臂①现价较锚窗最高价深跌（题面直供） */
const CRASHFORM_VS_ATH_MAX = -25;
/** 提示臂②近 30s 动量深跌（题面直供） */
const CRASHFORM_CHG30_MAX = -25;
/** 提示臂③临近段单 5s 段急跌（题面直供） */
const CRASHFORM_NEAR_DN5_MAX = -15;
/** 提示臂④现价贴锚窗最低价（题面直供，百分点） */
const CRASHFORM_MIN_GAP_MAX = 2;
/** 无回调：5 秒动量 ≤ 此 = 仍在线性下行 / 无反弹台阶（ⓟ 候选线；研究集 11 命中
 *  300s 末值 100% 为负；放宽到 ≤0 会多放进 2 张正在反弹的正票） */
const CRASHFORM_CHG5_MAX = -1.5;
/** 无换手：尾 10 秒买单笔数 ≤ 此（含尘埃的买 tick 一笔都没有=买方归零；ⓟ 放宽到
 *  ≤1 笔负率 100%→76%） */
const CRASHFORM_TAIL_BUY_N_MAX = 0;

/** T253b 反作弊识别·对倒钱包簇两线（2026-11-28 用户裁定「买笔占比如果特别大，
 *  则说明买方很强……但是又出现很多对倒，则说明形态不很正常」+网格拍板）：
 *  买笔占比 >80 ∧ ≥0.02B 双向成交钱包 ≥6 → 拒。80 线=双命中硬约束；0.02B 尘门=
 *  用户点名试档；wash≥4 原线 19 票栅格 −14.82%/省 0.563B/误伤 3 碎肉——**FP52
 *  wc 线 4→6（T259b）**：误伤面复析（30 票=19 真阳/11 误伤 +0.405，最大 0xc4b0086f
 *  +0.242 无单键可分离）后唯一净正收紧=wc≥6（净 +0.061）；wc=4 档真阳密度过高
 *  （−0.094/−0.049/−0.038 均在 4 钱包档）释放太贵。键源=FA 全史累计
 *  buyCountRatioPct/washWalletCount（fire 因子表
 *  透传零取数）；null=无证据 fail-open 不拦。 */
const WASH_CLUSTER_MIN_BUY_RATIO_PCT = 80;
const WASH_CLUSTER_MIN_WALLETS = 6;

/** T259b 拆单撑盘带（2026-11-29 用户裁定链「连续 5 次买入被判为捆绑」——GMGN
 *  捆绑研究七线唯一跨窗存活信号）：90s 窗内单钱包买笔 ≥3 的钱包合计买额占窗内
 *  买额 [15,30) → 拒 split_buy_mid——「有机器式拆单买盘、无压倒性主力」的撑盘
 *  形状（ASSET 0xfdaafd34 28.6% 案）；<15=散户噪音、≥30=强庄持续拆单吸筹
 *  （跟单群形状，fa99 77% +0.139 等大赢家带，刻意不拦）。键源=FA
 *  splitBuySharePct90（fire 因子表透传零取数；null=窗内无买 fail-closed 不拦）。 */
const SPLIT_BUY_MIN_N = 3;
// FP54 起判据=绝对值带 [0.3,1)（FP53 的占比带 [15,30) 退役：小额占比虚高案 d64e
// 0.188B/38.9% 是分母小不是拆单真；绝对值轴双窗一致净负 [0.3,1)——上界 1 刻意：
// ≥1B 大拆单=主力吸筹带 w1003 +0.888 放行）
const SPLIT_BUY_MIN_BNB = 0.3;
const SPLIT_BUY_MAX_BNB = 1;
const SPLIT_BUY_SHARE_MIN_PCT = 15;
const SPLIT_BUY_SHARE_MAX_PCT = 30;

/** T259b 空窗分界形状（2026-11-29 用户三步裁定「落 45s/75%/1.5×」+「落为因子过滤门，
 * 不是落到因子表达式里头」+「收紧到 ab53 形状」——0xab53f52e 十七轴研究唯一落线）：
 * 上涨腿内最大块间空窗 ≥95s ∧ 占腿时长 ≥90% ∧ 空窗前段买额 > 后段×4 → 拒
 * gap_split_shape——「前期上涨后停滞、后期微涨突破到买点：临近买点已无动量、涨幅
 * 主体在前期、盘面异常」（庄家最后一波小流量入场卸货形状）。
 * 线值=ab53 权威 fire 快照（gapSec 96/ratio 94.86/rr 465.38）收口：45/75/1.5× 版引擎
 * A/B 拦 7 票省 0.093 vs 误伤 0.469 净 −0.37B，三轴交错不可分（202a 89/89.7/313、
 * 94fd 55/91.4/156、d4f5 52/76.3/185、150d +0.266 53/81.3/252、7ceb +0.189 134/82.6/170、
 * 04ca +0.014 71/86.4/319）——唯一净正单元=只拦 ab53。⚠ratio 线 90 非 95：fire 快照
 * 94.86<95，95 线会把案源本尊放走；gap 96 与 95 线只差 1s（历史跨度不受 fire 时刻
 * 漂移影响）。
 * 键源=FA fire 因子表透传（legMaxGapSec/legGapRatioPct/legPrePostBuyRatioPct 零取数；
 * 比值键=FA 预计算——ConditionEvaluator 无算术，腿版首用 pre<=post*1.5 被括号校验拒）。
 * null 缺证据 fail-open 不拦。显式激活臂（ACTIVATION_ONLY_ARM_CODES），仅 steady
 * policy factorCheckArmActivate 列出（split_buy 同款——「只针对持续上涨臂」用户裁定）。 */
const GAP_SPLIT_MIN_SEC = 95;
const GAP_SPLIT_MIN_RATIO_PCT = 90;
const GAP_SPLIT_MAX_PRE_POST_RATIO_PCT = 400;

/** T267 老票临买复热臂线值（2026-11-30 用户裁定「把 ≥300s ∧ 近30s热（a30≥0.3）这一批
 *  滤掉吧」——ODDCAT 0x84ff…7777 案）：票龄 ≥300s ∧ 近 30s 窗成交额 ≥0.3 BNB。
 *  用户理念：「票老且冷（叙事认同范围不大），但是靠临买入一波热度上来的，所以
 *  一上来大概率就挂掉」。基线 0e30e845：老热桶 71 票（100% steady_trend_climb）
 *  ROI 2.76%/胜率 40.8% vs steady 其余 288 票 14.73%/53.8%；a30 贴线带 [0.28,0.32]
 *  10 票 +5.29% 整体不差（0.3 线外紧贴 0.301/0.303 两赢家 +0.145=类整数线贴线
 *  误伤候选，A/B 对照线 0.35）。键源=FA fire 因子表透传（tokenAgeSec/actTotalBnb30s
 *  零取数，两键均恒发射）。null 缺证据 fail-open 不拦。显式激活臂
 *  （ACTIVATION_ONLY_ARM_CODES），仅 steady policy factorCheckArmActivate 列出
 *  （「只针对持续上涨趋势这一臂」用户裁定）。 */
const LATE_REHEAT_MIN_AGE_SEC = 300;
const LATE_REHEAT_MIN_ACT30_BNB = 0.3;

/** T256 参与结构臂线值（2026-11-28 用户裁定；fire 点扫描 440 票）：①持有者趋势流失=
 *  slope ≤ −0.05 ∧ ratio ≤ −25 联立（斜率与增长率双负=持有者明确流失；单线误伤面大
 *  〔slope≤−0.05 单线 47 票 4 赢〕联立后 44 票仅 2 赢碎肉〕）。
 *  全部 null 缺证据 fail-open 不拦。 */
const HOLDER_TREND_SLOPE_MAX = -0.05;
const HOLDER_TREND_GR_MIN = -25;







/** T253b 反作弊识别·对倒钱包簇（2026-11-28 用户裁定）：买笔占比 >80 ∧ ≥0.02B
 *  双向成交钱包 ≥4 → hit。键源=FA fire 因子表透传（opts.trendFactors 实际是全量
 *  fire 因子表）：buyCountRatioPct=全量 tick 买笔占比（tick 计数比，toFixed(2)）、
 *  washWalletCount=单笔 ≥0.02B 且同钱包既有买又有卖的钱包数（wallet=sender||
 *  trader）。null/缺键=无证据 fail-open 不拦（宁漏不冒充）。**激活范围**：不进
 *  常规臂链（不 push 进 arms——'all'/'cheatOnly' 拦截集零变化），仅 policy
 *  factorCheckArmActivate 显式激活（evaluateFactorPreBuy 把命中码并入 allow 过滤
 *  候选集）。返回 {hit, ratioPct, washWallets}。 */
function armWashWalletCluster(factors) {
  const f = factors || {};
  const ratioPct = f.buyCountRatioPct;
  const wash = f.washWalletCount;
  const hit = typeof ratioPct === 'number' && typeof wash === 'number'
    && ratioPct > WASH_CLUSTER_MIN_BUY_RATIO_PCT
    && wash >= WASH_CLUSTER_MIN_WALLETS;
  return { hit, ratioPct: typeof ratioPct === 'number' ? ratioPct : null, washWallets: typeof wash === 'number' ? wash : null };
}

/** T259b 拆单撑盘带臂（FP54 起=绝对值带）：splitBuyBnb90 ∈ [0.3,1) → hit。
 *  **激活范围（2026-11-29 用户终裁「落这个门吧，只针对持续上涨趋势臂」）**：本门
 *  检测「上涨是否来自单极」（一个机器式拆单买盘主导）；该语义只适合
 *  steady_trend_climb——其它臂（如做市节奏臂）拆分买入完全正常，刻意不适用。
 *  实现=显式激活臂（ACTIVATION_ONLY_ARM_CODES），仅 steady policy 的
 *  factorCheckArmActivate 列出（C5a 单测扫描注册表全类型锁定）。
 *  下界 0.3=像样金额（小额拆单是分母虚高噪音，d64e 0.188B 案）；上界 1=大拆单
 *  是主力吸筹带（w1003 [1,∞) +0.888）刻意放行；null（窗内无买/键缺席）
 *  fail-closed 不拦（宁漏不冒充）。sharePct 保留展示不进判据。 */
function armSplitBuyMid(factors) {
  const f = factors || {};
  const bnb = f.splitBuyBnb90;
  const hit = typeof bnb === 'number'
    && bnb >= SPLIT_BUY_MIN_BNB && bnb < SPLIT_BUY_MAX_BNB;
  return {
    hit,
    sharePct: typeof f.splitBuySharePct90 === 'number' ? f.splitBuySharePct90 : null,
    wallets: typeof f.splitBuyWallets90 === 'number' ? f.splitBuyWallets90 : null,
    bnb: typeof bnb === 'number' ? bnb : null,
  };
}

/** T259b 空窗分界形状臂（FP56=ab53 形状线）：legMaxGapSec ≥95 ∧ legGapRatioPct ≥90 ∧
 *  legPrePostBuyRatioPct >400 → hit。显式激活臂（ACTIVATION_ONLY_ARM_CODES），仅
 *  steady policy factorCheckArmActivate 列出（split_buy 同款）。null（键缺席/块<2
 *  无分界）fail-open 不拦〔宁漏不冒充〕。 */
function armGapSplitShape(factors) {
  const f = factors || {};
  const sec = f.legMaxGapSec;
  const ratio = f.legGapRatioPct;
  const rr = f.legPrePostBuyRatioPct;
  const hit = typeof sec === 'number' && typeof ratio === 'number' && typeof rr === 'number'
    && sec >= GAP_SPLIT_MIN_SEC
    && ratio >= GAP_SPLIT_MIN_RATIO_PCT
    && rr > GAP_SPLIT_MAX_PRE_POST_RATIO_PCT;
  return {
    hit,
    maxGapSec: typeof sec === 'number' ? sec : null,
    gapRatioPct: typeof ratio === 'number' ? ratio : null,
    prePostRatioPct: typeof rr === 'number' ? rr : null,
    preBuyBnb: typeof f.legPreGapBuyBnb === 'number' ? f.legPreGapBuyBnb : null,
    postBuyBnb: typeof f.legPostGapBuyBnb === 'number' ? f.legPostGapBuyBnb : null,
  };
}

/** T267 老票临买复热臂（2026-11-30 用户裁定「把 ≥300s ∧ 近30s热（a30≥0.3）这一批
 *  滤掉吧」）：tokenAgeSec ≥300 ∧ actTotalBnb30s ≥0.3 → hit。
 *  **激活范围（用户裁定「只针对 持续上涨趋势 这一臂」）**：老票靠临买入一波热度上来
 *  =「票老且冷（叙事认同范围不大）但临买复热」形状是 steady 类型本征域内的坏子集
 *  （基线 0e30e845 老热桶 71 票 100% steady）；实现=显式激活臂
 *  （ACTIVATION_ONLY_ARM_CODES），仅 steady policy 的 factorCheckArmActivate 列出
 *  （C5a 单测扫描注册表全类型锁定）。null（键缺席）fail-open 不拦〔宁漏不冒充〕。
 *  键源=FA fire 因子表透传零取数（两键恒发射，steady 判据同源键）。 */
/** T280e 买前涌入钱包过多（FP59，2026-12-01 用户裁定）：买前 30s 捆绑合一参与钱包数 ≥12
 *  → 命中（蜂拥抢筹=趋势末端散户接盘；steady 三窗 16 票仅 1 赢家三窗全负大亏 80%）。
 *  键缺席（窗内无买入）→ 不命中（无涌入证据不冒充）。显式激活臂（ACTIVATION_ONLY）仅 steady。 */
function armCrowdBuyIn(tf) {
    const v = tf ? tf.crowdWallets30s : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { hit: false, wallets: null };
    return { hit: v >= CROWD_BUY_IN_MIN_WALLETS, wallets: v };
}

/** T283 买点正在下跌腿（FP60，2026-12-01 用户裁定「建议都接受，干吧」——steady 幸存面 riseLegSec
 *  单调结构：riseLeg=0∧fallLeg>0 的 10 票胜率 20%/大亏 50%/三窗全负/0 大赢家 vs ≥30s 桶 30.5%）：
 *  fire 时无上涨腿且处于下跌腿中（riseLegSec==0 ∧ fallLegSec>0）→「反弹确认」未成立的接刀形状，
 *  拦。键缺席 fail-open 不冒充。显式激活臂（ACTIVATION_ONLY）仅 steady。 */
function armRiseLegAbsent(tf) {
    const rl = tf ? tf.riseLegSec : undefined;
    const fl = tf ? tf.fallLegSec : undefined;
    if (typeof rl !== 'number' || !Number.isFinite(rl)) return { hit: false, riseLegSec: null, fallLegSec: null };
    return { hit: rl === 0 && typeof fl === 'number' && Number.isFinite(fl) && fl > 0, riseLegSec: rl, fallLegSec: fl ?? null };
}

/** T289 买点是上涨腿的最后一跳（FP62，2026-12-02 用户：「『腿的涨幅有一半以上发生在买入前最后 3 秒』这就是我的
 *  涨幅不平衡的问题」）：买入前最后 3 秒完成的涨幅占当前上涨腿涨幅 ≥50%（FA riseLegTailJumpSharePct）→ 整条腿的
 *  涨幅几乎就是买点前这一跳、没有任何「站住」的确认 → 拦。依据=unfired 臂执行交易的票：现行 43 张里末 3 秒占比
 *  ≥50% 的 8 张 3 胜 5 大亏（全部大亏都在这）、<50% 的 35 张 0 大亏；砍两刀前有上涨腿的 56 张同形。
 *  ⚠与「整条腿是不是一笔拉起来」不是一回事（riseConcentrationPct / 腿内最大单笔占比不分腿头腿尾；腿头一跳后
 *  走稳再买的大赢家很多）——本臂只量压在**买点前最后一跳**上的比例。键缺席（无上涨腿 / 腿无涨幅）fail-open
 *  不冒充。显式激活臂（ACTIVATION_ONLY）：恒算只展示，仅 policy factorCheckArmActivate 列出才拦（现行唯一激活方=unfired）。 */
function armSpikeEndEntry(tf) {
    const v = tf ? tf.riseLegTailJumpSharePct : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { hit: false, tailSharePct: null };
    return { hit: v >= SPIKE_END_ENTRY_MIN_SHARE_PCT, tailSharePct: v };
}

/** T280e 买前涌入钱包过多（FP59）判据常量：买前 30s 捆绑合一参与钱包数线
 *  （2026-12-01 用户裁定「作为 BP 过滤因子，就说 买前涌入钱包过多」——steady 三窗
 *   16 票负桶按此口径标定：仅 1 赢家、三窗全负、大亏率 80%；分布 p75=7 → 12 在尾部） */
const CROWD_BUY_IN_MIN_WALLETS = 12;
// T289 买点是上涨腿的最后一跳：买入前最后 3 秒完成的涨幅占当前上涨腿涨幅的百分比下限（执行交易的票上 50% 是断崖：
//   现行 43 张 <50% 的 35 张 0 大亏、≥50% 的 8 张 5 大亏）
const SPIKE_END_ENTRY_MIN_SHARE_PCT = 50;

/** T292 上涨腿不足 30 秒（FP63，2026-12-02 用户裁定「那就把『腿龄 <30s，不分起点』干掉」）：买点所在上涨腿的起点距今
 *  不足 RISE_LEG_TOO_SHORT_SEC 秒（riseLegSec < 30）→ 腿刚从低点拉起来、还没有「站住」的确认 → 拦。
 *  依据=三窗基线 v88 持续上涨执行交易 260 张（诊断全档见交易台账「持续上涨臂·『高而短的上涨腿』诊断」）：
 *  腿龄 <30s（含 4 张无上涨腿）27 张 6 胜（22%）、中位 −15.2%、大亏 18 / 大赢 1、Σ −0.4729 B，逐窗
 *  −0.1453 / −0.1570 / −0.1706 三窗皆负；Fisher 胜率 p=0.004、大亏集中度 p<0.001、随机假世界 p<0.001、
 *  嵌套留一窗三折同线；30~35s 过渡带、35s 起转正。「高而短」（腿起点高 ∧ 腿短）整组硬拦不省钱（含折叠桌 +159% /
 *  TEMIR +79% / .ai +61%），差的是「腿龄」本身、不分起点高低（底部 ∧ <30s 10 张 2 胜 Σ −0.1816 B）。
 *  ⚠riseLegSec=0 有证据零值（fire 时处于下跌腿）同拦——27 张里 4 张 riseLegSec=0 的 0 胜 Σ −0.15 B；
 *  与 rise_leg_absent（riseLegSec==0 ∧ fallLegSec>0，仅 unfired 激活）的区别=本臂量「腿有多年轻」不问方向。
 *  键缺席（null=无可靠价证据 / 未定向整体下跌）fail-open 不冒充。
 *  ⚠只限持续上涨激活：未火低活类型腿龄 <30s 的 23 张 48% 胜 Σ +0.0973 B、信念坑 9 张 78% 胜——短腿是那两类的常态。
 *  显式激活臂（ACTIVATION_ONLY）：恒算只展示，仅 policy factorCheckArmActivate 列出才拦（现行激活方=steady / 弱庄）。 */
function armRiseLegTooShort(tf) {
    const v = tf ? tf.riseLegSec : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { hit: false, riseLegSec: null };
    return { hit: v < RISE_LEG_TOO_SHORT_SEC, riseLegSec: v };
}

/** T292 上涨腿起点过高（FP63，2026-12-02 用户裁定「以及把腿高度超过 30% 干掉」——「高是指上涨腿本身的起点，就已经
 *  涨幅比较大」）：买点所在上涨腿的起点较首可靠价（≈发行价）已涨超 RISE_LEG_START_HIGH_PCT %
 *  （riseLegStartVsFirstPct > 30）→ 腿不是从底部起来的 → 拦。
 *  依据（同上样本）：腿起点 ≥+30% 的 17 张 6 胜（35%）、中位 −11%、大亏 9 / 大赢 2、Σ +0.2932 B、ROI +8.6%
 *  （类型均值 15.5%）；≥+35% 10 张 3 胜 Σ −0.1321 B。⚠「高」阈值上扫：+5%~+25% 各档 ROI 都高于类型均值
 *  （+18.8%~+28.8%），到 +30% 才转差——本臂只拦最上面一档。与 rise_leg_too_short 的关系：17 张里 6 张同时腿龄 <30s
 *  （首拒由链序在前的 rise_leg_too_short 记），其余 11 张 5 胜 Σ +0.4457 B（페비콘 +205.1% / .ai +60.7% 在内）
 *  ——两条合拦 38 张 Σ −0.0270 B。
 *  键缺席（无上涨腿 / 首可靠价缺失）fail-open 不冒充。显式激活臂（ACTIVATION_ONLY），现行激活方=steady / 弱庄。 */
function armRiseLegStartHigh(tf) {
    const v = tf ? tf.riseLegStartVsFirstPct : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { hit: false, startVsFirstPct: null };
    return { hit: v > RISE_LEG_START_HIGH_PCT, startVsFirstPct: v };
}

// T292 上涨腿不足 30 秒：腿龄上限（秒）——严格小于；三窗 5 秒细桶 15~30s 三桶逐窗皆负、30~35s 过渡带（7 张 3 胜 −0.0124 B）
const RISE_LEG_TOO_SHORT_SEC = 30;
// T292 上涨腿起点过高：腿起点较首可靠价涨幅上限（%）——严格大于（「超过 30%」）；贴线样本 重生 30.29% 拦 / 宝宝咪 29.96% 放
const RISE_LEG_START_HIGH_PCT = 30;

/** T295 开盘捆绑块占比过高→断头台（FP66，2026-12-02 用户看 dom>=30 的 steady 成交票信号页：
 *  「卧槽，这一个策略居然命中了这么多断头台的票」「所谓断头台就是快速瀑布砸盘」→「形成一个新的因子门控吧，落到持续上涨臂」）：
 *  出生窗内捆绑块（≥5 尘线钱包同块买入）的尘线钱包买入合计 ÷ 出生窗总买入 ≥30%
 *  （launchBuyBundleDominancePct / T178 dom 口径）→ 开盘团伙同块扫筹→拉高→瀑布砸盘的前兆。
 *  与 launch_squad（wave≥8 ∧ dom≥30 常规臂）的区别：本臂**不看 wave**（首2s 钱包数），只认 dom 单轴——
 *  首波钱包数不足 8 但 dom 高的票（团伙分块分批扫筹）同样拦。
 *  键源=snapshot.buyDerived.launchSquad.domPct（与 launch_squad 同数据源、同 null 语义）。
 *  依据：steady 三窗 dom>=30 的 11 张，买入后 10s 窗最大跌幅均值 28.4%、跌≥15% 9/11、跌≥20% 7/11
 *  （dom<30 的 214 张跌≥20% 仅 50%）——dom 高是「快速瀑布砸盘」的集中前兆。
 *  键缺席（截窗未覆盖出生段/零买）fail-open 不冒充。显式激活臂（ACTIVATION_ONLY）：恒算只展示，
 *  仅 policy factorCheckArmActivate 列出才拦（现行激活方=steady / 弱庄）。 */
const LAUNCH_BUNDLE_DOM_MIN_PCT = 30; // 与 LAUNCH_SQUAD_MIN_DOM_PCT 同线（T178 dom 口径单一真相源）
function armLaunchBundleDom(snapshot) {
    const ls = snapshot && snapshot.buyDerived && snapshot.buyDerived.launchSquad;
    if (!ls || typeof ls.domPct !== 'number') return { hit: false, domPct: null };
    return { hit: ls.domPct >= LAUNCH_BUNDLE_DOM_MIN_PCT, domPct: ls.domPct };
}

// ═══════════════ T304 dev 自买未清仓臂 dev_unwound（FP67，2026-12-05 用户裁定「两处都落」；FP69 改 U 型，2026-12-07）═══════════════
//   判据：dev 在创建交易里自买 ≥ 总量的 DEV_UNWOUND_MIN_SELFBUY_PCT%（FA devSelfBuySupplyPct——创建交易内买入
//   tick 的 token 量 ÷ totalSupply，单调累计不随卖出回退）∧ 留存比（devHoldSupplyPct ÷ devSelfBuySupplyPct）落在
//   「安全区」之外。devHoldSupplyPct = dev 钱包集合 {creator ∪ 创建交易内买入钱包} 当前正净持仓 ÷ totalSupply，随卖出下降。
//   ★U 型（2026-12-07 用户裁定「尘 0% 的也建议干掉，就是买的特别多全卖了，这个抛压估计能把盘面搞死，这个逻辑也是对的；
//     所以只豁免一定留存区间的就可以」）：
//   - 留存 ≥ DEV_UNWOUND_RETAIN_HIGH_PCT%（还没走，筹码压在手里=未来抛压）→ 拦；
//   - 留存 ≤ 尘埃 DEV_UNWOUND_RETAIN_DUST_PCT%（已全卖光=抛压已经砸到盘面上，盘面被搞死）→ 拦；
//   - 只豁免「卖了一部分、手里还留一部分」的中间区间（0 < 留存 < 50%）——dev 既卸掉大部分抛压、又没把盘面砸死。
//   依据：T302 续三/续四（dev 持有多才预测亏损，非 dev 大户持有多不预测）；T304 续（「未清仓=持仓>0」二值把已清仓
//   dev 也算未清仓）；本臂逐票回放（2026-12-07）：留存 <50% 的 5 张里 尘 0% 两张全亏（策略导师/Cashless，全卖光的抛压）∧
//   中段 34%/38% 两张全大赢（MoneyMon/AGI，卸大部分但没清盘）。null 语义：两键任一缺证据（null）→ 不命中（fail-open 放行）。
const DEV_UNWOUND_MIN_SELFBUY_PCT = 7.5;
const DEV_UNWOUND_RETAIN_HIGH_PCT = 50;   // 留存 ≥ 自买的一半 → 拦（未来抛压）
const DEV_UNWOUND_RETAIN_DUST_PCT = 1; // 持仓 ≤ 尘埃线（总量 1%，几乎全卖光=尘埃仓）→ 拦（抛压已现；用户裁定「尘埃仓不用卡这么低，就 1%」）
function armDevUnwound(tf) {
    const f = tf || {};
    const selfBuy = f.devSelfBuySupplyPct;
    const hold = f.devHoldSupplyPct;
    if (typeof selfBuy !== 'number' || !Number.isFinite(selfBuy)) return { hit: false, selfBuyPct: null, holdPct: null, retainedPct: null };
    const holdOk = typeof hold === 'number' && Number.isFinite(hold) ? hold : null;
    const retainedPct = holdOk != null && selfBuy > 0 ? (holdOk / selfBuy) * 100 : null;
    const hit = selfBuy >= DEV_UNWOUND_MIN_SELFBUY_PCT && holdOk !== null
        && (holdOk >= selfBuy * (DEV_UNWOUND_RETAIN_HIGH_PCT / 100) || holdOk <= DEV_UNWOUND_RETAIN_DUST_PCT);
    return { hit, selfBuyPct: selfBuy, holdPct: holdOk, retainedPct };
}

// ── T313 续四 做市买点帧门·买前卖压偏重（FP70，2026-12-08 用户选定；T388 2026-12-18 换块窗指标）──
//   blkNetBuyRatioPct < 0（最近 netBuyWinBlocks=20 个块号 ≈9s 内 (Σ买−Σ卖)/(Σ买+Σ卖)×100 < 0，
//   卖额 > 买额 = 净卖压）∧ 买点价 > +110%（低价 ≤+110% 豁免）。旧按键 tradesNetBuyRatioLongWin<=50
//   是「卖额 ≥ 买额一半」的 100 笔笔数窗——净买入、近 10s 在拉、大卖多为原数往返时也会命中
//   （ONE 案源）；键语义不动、其它条件串照旧引用。两键任一缺失/非有限数（含窗内无成交 null）→
//   fail-open 不命中；显式激活臂，不进常规臂链。
const MM_SELL_PRESSURE_BLK_NET_MAX_PCT = 0;
const MM_SELL_PRESSURE_EXEMPT_CV_PCT = 110;
function armMmHeavySellPressure(tf) {
    const f = tf || {};
    const blkNet = f.blkNetBuyRatioPct;
    const cv = f.currentVsLaunchPct;
    const hasNet = typeof blkNet === 'number' && Number.isFinite(blkNet);
    const hasCv = typeof cv === 'number' && Number.isFinite(cv);
    if (!hasNet || !hasCv) {
        return { hit: false, blkNetBuyRatioPct: hasNet ? blkNet : null, cvPct: hasCv ? cv : null };
    }
    const hit = blkNet < MM_SELL_PRESSURE_BLK_NET_MAX_PCT && cv > MM_SELL_PRESSURE_EXEMPT_CV_PCT;
    return { hit, blkNetBuyRatioPct: blkNet, cvPct: cv };
}

// ── T313 续五 做市买点帧门·臭名昭著钱包重仓（FP71，2026-12-08 用户拍板 notoriousWalletCircPct >= 10%）──
//   T407（2026-12-19）口径改双条件：流通占比 (§流通 _circDen) ≥10% ∧ 总供应量占比 (§totalSupply) ≥5%
//   （A1 K5 FP181：总供应量线 5%→10%）
//   ——早期做市币流通盘小、流通占比被放大（SHEEP 11.37% 流通 / 3.81% 供应量被误拦），用户裁定
//   「两个指标结合吧，流通量大于 10%，供应量也要大于 5%」。臭名昭著钱包集合（notorious-wallets.json）
//   合计正净持仓 ÷ 流通 ×100 = notoriousWalletCircPct；÷ totalSupply ×100 = notoriousWalletSupplyPct。
//   任一键缺席/非有限数 → fail-open 不命中；显式激活臂，不进常规臂链。
const MM_NOTORIOUS_MIN_CIRC_PCT = 10;
const MM_NOTORIOUS_MIN_SUPPLY_PCT = 10;
function armMmNotoriousHolder(tf) {
    const f = tf || {};
    const nc = f.notoriousWalletCircPct;
    const ns = f.notoriousWalletSupplyPct;
    const hasNc = typeof nc === 'number' && Number.isFinite(nc);
    const hasNs = typeof ns === 'number' && Number.isFinite(ns);
    if (!hasNc || !hasNs) return { hit: false, circPct: hasNc ? nc : null, supplyPct: hasNs ? ns : null };
    return { hit: nc >= MM_NOTORIOUS_MIN_CIRC_PCT && ns >= MM_NOTORIOUS_MIN_SUPPLY_PCT, circPct: nc, supplyPct: ns };
}

// ── T313 续七 巨大购买块（FP73，2026-12-10 用户裁定「单块买额 >= 3 B 就可以，先干掉这种极端形态」）──
//   案源 SAFUPILL 0x3c0e463c…7777（w2，−0.0606 B / −30.3%）：首笔后 1s 的同一个区块里两笔大买单
//   1.97B + 4.00B（合计 5.97B）把价格一口气拉了 76%，同块另两个钱包各三笔共六笔出货 3.70B——「一下子
//   拉盘的形态一般会导致亏损，不能搞」。判据 = 全史单区块买入额（BNB）最大值 >= 3（FA 键
//   maxBlockBuyBnb，fire 因子表透传零取数；单调锁存）。线值 3 落在案源 5.97 与线附近最大值 2.59
//   （全集 109 张做市首买票里 1.5~3B 之间 16 张、其中 9 张用户标为做市）之间的空档=不误伤。
//   ⚠影响范围小的自知：当前全集只命中案源 1 张——本臂是「挡未来同形态的极端形态」，不是调参手段。
//   键缺席/非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY），不进常规臂链，仅 policy
//   factorCheckArmActivate 激活才拦（激活方=新做市类型，与做市卖压门/臭名钱包门同一激活清单）。
const MM_GIANT_BUY_BLOCK_MIN_BNB = 3.2; // loop-20261221-0237Z G3 shared-arm relax：3→3.2（仅放行 3.0~3.2 B 边界巨块；原线 3=2026-12-10 用户裁定）
function armMmGiantBuyBlock(tf) {
    const f = tf || {};
    const mb = f.maxBlockBuyBnb;
    if (typeof mb !== 'number' || !Number.isFinite(mb)) return { hit: false, maxBlockBuyBnb: null };
    return { hit: mb >= MM_GIANT_BUY_BLOCK_MIN_BNB, maxBlockBuyBnb: mb };
}

// ── T313 续三十六 两个最大单块买入额之和门 mm_double_giant_block（FP83，2026-12-13 用户看 YES 0xe6bcb…7777：
//   「两个大捆绑块分两次拉高、买入已是高点」→ 单块（maxBlockBuyBnb）不够醒目，两个最大块之和（top2BlockBuyBnb）
//   才暴露「分两次拉」的形状）──
//   判据 = 买点前两个最大单块买入额之和 >= 2.6 B（top2BlockBuyBnb = FA 键，全史两个最大块的买入额之和；
//   阈值细扫：top2>2.6 命中 16 回合 Σ−0.418B〔7 死单 + 7 小涨 + 2 大涨「ALM 545%/BPQW 112% 但 pnl 均为负」〕，
//   误伤 4 张中涨〔未来战士 62%/脑机鼠 41%/TESLA 48%/柴犬 77%，+0.12B〕无毕业级大赢家；2.4/2.5 误伤雪球自拉 +0.31
//   那种真大赢家 → 下界不能低于 2.6；2.6 卡在数据空档 2.57~2.61 中间）。
//   键缺席/非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY），仅 policy factorCheckArmActivate 激活才拦（激活方=普通做市币）。
const MM_DOUBLE_GIANT_BLOCK_MIN_BNB = 2.6;
function armMmDoubleGiantBlock(tf) {
    const f = tf || {};
    const t2 = f.top2BlockBuyBnb;
    if (typeof t2 !== 'number' || !Number.isFinite(t2)) return { hit: false, top2BlockBuyBnb: null };
    return { hit: t2 >= MM_DOUBLE_GIANT_BLOCK_MIN_BNB, top2BlockBuyBnb: t2 };
}

// ── T357 做市买点帧门·前期两主买区块超小额超多钱包捆绑臂 mm_thin_main_blocks（FP107 / PT201，2026-12-17 用户看实盘 1d63ad47
//   票 0xd3ef1879f2013c244e052bb96ae555a870fc7777「回本猴」信号页：「形态非常不健康，两个前期主买区块的金额过小，
//   一看就是砸盘倾向的穷庄。看看怎么拦」→ 12-17 两次澄清「不仅仅是金额过小的问题，是2个最前期主买区块，都是超小额
//   超多钱包捆绑」「这个币是最前期小额捆绑，后期才有大额买入。形态非常不健康，要是从购买前全部历史来看，是有一些
//   大额买入的。建议你先阅读这个 case 的ticks再构建策略」）──
//   判据 = FA 三键合取（fire 因子表透传零取数；T391 修订为每钱包最大值口径）：
//     launchBuyBundleWaves >= 2（出生窗内至少 2 个「≥5 尘线钱包同块买入」的捆绑波次 = 两个前期主买波次）
//     ∧ launchBundleWaveMinWallets >= 8（最早两个波次块中较小的尘线钱包数 ≥8 = 两个都是超多钱包捆绑）
//     ∧ launchBundleWaveMaxWalletBnb <= 0.17（最早两个波次块中「块内单钱包买入额最大值」的较大者 ≤0.17 BNB
//       = 两个波次块里每个买入钱包都是超小额；最大值口径同 T382 firstBlockBuyMaxWalletBnb——一个大额混着若干
//       超小额豁免）
//   ★为什么不能用全史块额键（maxBlockBuyBnb / top2BlockBuyBnb）：案源后期 blk 139804582/583/584 出现
//   0.3137/0.3682/0.2001/0.1501 等大额单买（钱包数仅 2，不成捆绑波次）把全史最大块与 top2 拉高——
//   全史口径会看不到「最前期两个主买波次块都是 10 钱包 × 0.72/0.64 BNB 的超小额捆绑」；因此新增两个出生窗
//   波次键只数最早两个波次块（按块号升序前两个 n≥5 尘线钱包块），不看后期大额买入。
//   机制：做市币类型判据只要求同块成对买入占比 / 每块有交易，不要求主买块有足够资金体量；两个前期波次都挤进
//   一大群钱包、每个块总买入额却不足 0.79 BNB（每钱包 ~0.065 BNB）= 多钱包小额捆绑的穷庄——没有实力持续
//   拉抬，拉完一波就同块集中砸盘。★FP105 初版 top2BlockBuyBnb<=1.51 四窗引擎 A/B 证明过宽（拦 94 票 Σ+3.03 B，
//   误杀 FLAPPY / 暖橘猫 / 喜羊羊 / 肥强 等典型做市与回补链大赢家）；FP106 用全史 maxBlockBuyBnb 仍不对（用户澄清）；
//   FP107 改为出生窗最早两波次块自身金额 + 钱包数。
//   案源：回本猴 fire 帧（票龄 20.491s、mm_early_confirm 早买、0.004 BNB）：前两块主买波次 blk 139804562 / 139804573
//   各 10 钱包、0.7224 / 0.6386 BNB（每钱包 ~0.065 BNB）→ launchBuyBundleWaves=2 / launchBundleWaveMinWallets=10 /
//   launchBundleWaveMaxBnb=0.7224 → 命中；fire 后 3.3s 同块 21 钱包砸 1.8813 BNB（block 139804593），卖单被
//   strong_downtrend_hold 拦一次后成交 −23.24%（0.004 → 0.002766 BNB）。
//   ★T391 修订（FP122）：原第三腿 launchBundleWaveMaxBnb<=0.79 是块总额——
//   t384-w0 e10cc5f9 票 BUBBLECOIN 0x2b71615b…7777（30s/40s/50s 三波捆绑：14 户 0.9877B / 8 户 0.4938B /
//   8 户 0.7958B；每钱包最大 0.1171、每钱包中位 0.067；三波同一聚合路由 0x1de460，58s/66s/70s 原批钱包同块
//   集中全砸 −19.1%）第一波块总额 0.9877 > 0.79 被漏拦（14 钱包×0.07 总额天然大——总额口径钱包越多越容易漏，
//   恰与「超大量钱包」方向相反）；改读新键 launchBundleWaveMaxWalletBnb（最早两波次块单钱包最大买入额，
//   案源 0.1171）<=0.17（同 T382 线；T357 案源 回本猴：10 户每钱包 0.0722/0.0639 → max 0.1269 仍命中）。
//   五窗静态（t388/t384/t387ctl/t387 各 839/879/854/987 已执行买信号）：激活面（普通做市币 + 早买待确认）
//   命中仅 BUBBLECOIN −0.0382 / PORSCHE −0.0704 两票全负；旧命中（回本猴 / MiMo / Rune4 / BTW）全保留；
//   下一步档 ≥8 钱包票 20 max 0.2549 / who 0.4139 不误伤。
//   键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES），不进常规臂链，
//   仅 policy factorCheckArmActivate 列出才拦（激活方=普通做市币 + mm_early_confirm 两个类型）；触发帧当场拒、不推迟。
const MM_THIN_MAIN_BLOCKS_MIN_WAVES = 2;
const MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS = 8;
const MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB = 0.17;
function armMmThinMainBlocks(tf) {
    const f = tf || {};
    const waves = f.launchBuyBundleWaves;
    const wmw = f.launchBundleWaveMinWallets;
    const wmax = f.launchBundleWaveMaxWalletBnb;
    const hasW = typeof waves === 'number' && Number.isFinite(waves);
    const hasWmw = typeof wmw === 'number' && Number.isFinite(wmw);
    const hasWmax = typeof wmax === 'number' && Number.isFinite(wmax);
    return {
        hit: hasW && hasWmw && hasWmax
            && waves >= MM_THIN_MAIN_BLOCKS_MIN_WAVES
            && wmw >= MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS
            && wmax <= MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB,
        waves: hasW ? waves : null,
        waveMinWallets: hasWmw ? wmw : null,
        waveMaxWalletBnb: hasWmax ? wmax : null,
    };
}

// ── T358 做市买点帧门·买点前尾窗买盘空白臂 mm_tail_quiet（FP108 / PT202，2026-12-17 用户看第0窗 w0-1216-1217 回测
//   幸运小羊 0x4dd3392ba279516ba91c7bd54e2423ef0dc37777 信号页：「在买入点之前，已经出现了大量的空块，对流动性
//   要求持续的做市币，显然不能接受」→「或者说，买入之前的购买力，从时间上看，完全是空白的」）──
//   判据 = FA 新键 tailBuyBnb6s <= 0.99（买点前最近 6 秒累计买单额 ≤0.99 BNB——连一笔像样买单都没有 =
//   临近买点买盘空白、流动性断档，而做市币要求持续流动性）。键缺席 / 非有限数 → fail-open 不命中。
//   案源现场：块级时间线 12:15:55~59 连买 2.47 BNB → 12:16:00 块 139679670 仅一笔 0.0046 小买 → 139679671~678
//   连续 8 块空（约 3.6~4s 无任何成交）→ 139679679 的第一笔是卖出 0.1546（首笔买入原数卖回）→ P26 普通做市币
//   买点 12:16:04.3（tokenAge 9.3s）恰在此 tick 上触发；fire 帧 tailBuyBnb6s=0.1033 / tailBuyBnb4s=0 /
//   prevTickGapBlocks=9 / prevTickGapSec=4 / maxTickGapSec=4。买后 1 秒开始砸、12:16:12 无新买盘离场 −9.4%。
//   现行做市判据为什么放行：blockGapLe1Pct16=80 是 tick 级相邻块号差（同块多笔 gap=0 稀释——块级去重仅 62.5%），
//   actTotalBnb=2.62 是 10s 窗被前半 2.47 BNB 撑住，tradedBlkCount/minMaxBlockSpan 为累计/链索引跨度——
//   没有任何因子量「紧邻买点的空窗/买盘空白」（idleSecSinceLastTick 在 fire 帧≈0，因为 fire 就在空窗后第一笔 tick 上）。
//   五窗+第0窗静态（普通做市币已执行 64 回合）：tailBuyBnb6s <= 0.99 命中 7 回合 0 胜 Σ−0.153B ROI −10.9%
//   （咣当 / NULIQ / YANG / 绿马 / Hater / ONE / 幸运小羊，逐票 −0.0047 ~ −0.0594 B）；留集 57 回合 40% 胜
//   +3.487B ROI 30.6%（全 64 回合 36% / +3.334B / 26.0%）。线取 0.99（≈1 BNB 类整数校准）；数据空档
//   0.874（YANG）~1.010（不打羊）。早买 mm_early_confirm 上同指标方向相反（tail4s<=0.5 的 15 回合 40% 胜
//   +0.924B ROI 30.8%）→ 仅普通做市币 policy 激活、早买不激活且确认帧补门跳过。
//   键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链，
//   仅 policy factorCheckArmActivate 列出才拦（激活方=普通做市币）；触发帧当场拒、不推迟。
// FP109 修订 / FP110 修订二（2026-12-17）：判据 = tailBuyBnb6s <= 0.99 ∧ prevTickGapBlocks >= 5——
// 「买盘空白」且「紧邻买点有空块」（上一笔 tick 到当前块的块差 ≥5 = 中间至少空 4 块 ≈1.8s；
// 首版只读 tailBuyBnb6s 五窗 A/B Δ净 −1.3112B：误杀 w2 花花 +1.4491B（无空窗 gap=0，仅 6 秒
// 买单 0.5422 略低）、w0 JINPING +0.0792、w2 不打羊 +0.0291；加空窗条件后三张全放行，命中的
// 幸运小羊(t6=0.1033/gap=9)/フォクすけ(0.569/gap=10)/Hater(0.3576/gap=6) 3 票原全为负；
// FP110：空窗门槛块差 2→5（11 张被拦票命中集不变，未来对只空 1~3 块的边缘票更保守））。
const MM_TAIL_QUIET_MAX_TAIL_BUY_BNB = 0.99;
const MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS = 5;
function armMmTailQuiet(tf) {
    const f = tf || {};
    const t6 = f.tailBuyBnb6s;
    const hasT6 = typeof t6 === 'number' && Number.isFinite(t6);
    const t4 = f.tailBuyBnb4s;
    const hasT4 = typeof t4 === 'number' && Number.isFinite(t4);
    const gb = f.prevTickGapBlocks;
    const hasGb = typeof gb === 'number' && Number.isFinite(gb);
    const gs = f.prevTickGapSec;
    const hasGs = typeof gs === 'number' && Number.isFinite(gs);
    return {
        hit: hasT6 && hasGb
            && t6 <= MM_TAIL_QUIET_MAX_TAIL_BUY_BNB
            && gb >= MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS,
        tailBuyBnb6s: hasT6 ? t6 : null,
        tailBuyBnb4s: hasT4 ? t4 : null,
        prevTickGapBlocks: hasGb ? gb : null,
        prevTickGapSec: hasGs ? gs : null,
    };
}

// ── T375 做市买点帧门·低单块成交额弱庄臂 mm_low_block_liquidity（FP114 / PT223，2026-12-18 用户看
//   T370 五窗 w0 实验 7217c324 票 GOAT 0xd4d84cc3ac6887550d8d9ad8a2bd40c1dfc27777 信号页：「块数偏多，
//   单块交易额平均有点小…感觉是弱庄，不倾向买」→ 打开六张低块额赢家信号页后用户补充「有几个是被零散
//   小钱包给稀释了，但是实际上活跃度极高，看看如何豁免」「一个思路是豁免大户参与」→ 五窗静态验证后裁定
//   豁免 = buyCountRatioPct>=73.9 ∧ bigBuyersCount>=8）──
//   判据 = FA 既有键 blockLiquidityMedBnb <= 0.22（有交易块成交额中位 ≤0.22 BNB——块数多而单块额度小
//   = 零散小单慢磨弱庄；案源 GOAT fire 帧 tradedBlkCount=32 / blockLiquidityMedBnb=0.1989 / 每块均额 0.26B /
//   buyCountRatioPct=66.13 / bigBuyersCount=16 → 不享豁免被拦）。
//   豁免 = buyCountRatioPct >= 73.9 ∧ bigBuyersCount >= 8（买笔占比高=买盘主导、卖压轻、零散小钱包买单
//   活跃；且 0.19B 级累计大户买家 ≥8 在场）——任一豁免键缺席/非有限数 → 豁免不成立照常拦（fail-closed，
//   同 mm_pure_pair_share 豁免约定）。
//   五窗静态（T370 基线 w0~w4，普通做市币已成交 139 回合）：裸命中 blockLiquidityMedBnb<=0.22 共 30 回合
//   6 胜（20.0%）净 −0.286 B；加豁免后仅留 3 个亏票（皇 −0.055 / Zazu −0.033 / 夯 −0.008），被拦 21 回合
//   0 胜净 −0.613 B / ROI −14.6%，逐窗全负（w0 −0.09 / w1 −0.14 / w2 −0.07 / w3 −0.15 / w4 −0.17）；
//   6 赢家（BINYA 73.91/13、NONSTOP 74.00/10、羊眉吐气 75.36/20、破烂青蛙 75.00/8、白雪公猪 75.86/9、
//   小吉白 82.35/9）全豁免。大户参与单轴在低块额组里方向为负（亏损中位 bigBuyersCount 15 > 赢家 10、
//   launchBigBuyBnb 4.29 > 3.19、0.3级×4 vs 2；GOAT 自身 bigBuyersCount 16 / launchBigBuyBnb 4.40）→
//   刻意不单用、必须与买笔占比高联立。
//   键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链，
//   仅 policy factorCheckArmActivate 列出才拦（激活方=普通做市币）；早买确认确认帧补门跳过；触发帧当场拒。
const MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB = 0.22;
const MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT = 73.9;
const MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS = 8;
function armMmLowBlockLiquidity(tf) {
    const f = tf || {};
    const med = f.blockLiquidityMedBnb;
    const hasMed = typeof med === 'number' && Number.isFinite(med);
    const bcr = f.buyCountRatioPct;
    const hasBcr = typeof bcr === 'number' && Number.isFinite(bcr);
    const big = f.bigBuyersCount;
    const hasBig = typeof big === 'number' && Number.isFinite(big);
    const raw = hasMed && med <= MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB;
    const exempt = raw && hasBcr && hasBig
        && bcr >= MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT
        && big >= MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS;
    return {
        hit: raw && !exempt,
        blockLiquidityMedBnb: hasMed ? med : null,
        buyCountRatioPct: hasBcr ? bcr : null,
        bigBuyersCount: hasBig ? big : null,
        exempt,
        exemptBy: exempt ? 'active_buy_big_buyer' : null,
    };
}

// ── T383 做市买点帧门·连续小额多钱包捆绑块臂 mm_micro_bundle_streak（FP117 / PT227，2026-12-18 用户看
//   t380 五窗 w0 票 能源币 0xdbee62e433565fad831e106320ad430fdb287777 信号页：「买入前形态极差，属于超小额
//   捆绑买入占比极高」→ 读 ticks 后「捆绑数量多/额度小到不正常…重新设计门」，初版每块钱包数线 4 → 用户
//   「不要误伤…把 4 改大一些」→ 取 6）──
//   判据 = FA 新键 microBundleBlockStreak >= 3：
//     「小额多钱包块」= 同一区块内买入钱包数 >= 6（wallet = sender||trader）∧ 该块每钱包买入额中位 <= 0.08 BNB
//       （FA 常量 MICRO_BUNDLE_LINES.minWallets / maxPerWalletMedianBnb，原料 _blockBuyWalletBnbAll）；
//     microBundleBlockStreak = 块号严格相邻（bn+1）的小额多钱包块最长连续数。
//   案源能源币 ticks（age 7.35s 买点前）：块 139661415/417/418/419/420 连续 5 块各 6/6/13/14/11 个不同钱包
//     每钱包 0.04~0.06 BNB（块内中位 0.048~0.052），同一聚合路由 0x9689992f… 下 47/55 笔、12 个钱包跨块
//     重复回买；买入后 14s 同一批钱包同块 25 笔集体卖出 → 批量钱包脚本循环小额扫单。
//   五窗静态（t380 753 个已执行买票买点前 ticks 全量扫描）：K6/M0.08/连续 3 块命中 2 票全负 Σ−0.097 B
//     （能源币 −0.053 强势做市 / 买入 亏死没事 −0.044 早买确认）、0 正收益误伤；K5/K7/K8/K9 与 M 0.06/0.10
//     邻域同向无误伤；连续 2 块（42 票 +0.294）、块差≤2（13 票含 BPQW +0.07）、M0.12（含 CC +0.12）均会误伤赢家。
//   键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；
//   激活方=做市系四类型（market_maker_rhythm_pit / market_maker_regular_pit / mm_early_confirm / market_maker_late_pit）；
//   早买确认确认帧补门跳过（CONFIRM_GATE_SKIP_ARM_CODES）；触发帧当场拒。
const MM_MICRO_BUNDLE_MIN_STREAK = 3;
function armMmMicroBundleStreak(tf) {
    const f = tf || {};
    const v = f.microBundleBlockStreak;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_MICRO_BUNDLE_MIN_STREAK, streak: has ? v : null };
}

// ── T389 做市买点帧门·买单额度同区间（单庄分仓）臂 mm_uniform_buy_amount（FP122 / PT236，2026-12-18 用户看
//   t384-w0 票 666 0x8e4862f8b3659c47d323d4690426c55be5957777 信号页：「所有的买入额度，基本上都在一个区间，
//   这种单庄币的味道非常浓」→ 读 ticks 核实：全生命周期 50 笔买额 5.10B 中 0.0988×6 / 0.1317×3 /
//   0.0424~0.0436×4 / 0.0494~0.0497×3 等额分仓、同块多钱包同额同 router（0x3508dca9 / 0x1de460f3）、
//   同 router 买入占 65%、39/49 钱包跨块复现、27 钱包原数往返；买点帧（age 3.7s，14 笔买单 0 卖）去尘
//   ≥0.01 的 13 笔中位 0.1632，核心带（金额 ≥ 中位买额 × 0.5）10 笔落在 0.1248~0.219 = max/min 1.755）──
//   判据 = FA 新键两键合取：
//     buyAmountCoreCount >= 10（核心带买单笔数——去尘 >=0.01 且金额 >= 中位买额 0.5 倍的部分）
//     ∧ buyAmountCoreRatio <= 2.2（核心带最大买额 ÷ 最小买额——核心带买单全部挤在 ≤2.2 倍区间内）
//   = 多钱包分仓统一额度买单、没有大额也没有超小额离散（单庄批量分派形状）；任一键缺席/非有限数 → fail-open 不命中。
//   五窗静态（t387ctl 703 票 / t384 743 票已执行做市系四类型，案源 666 命中）：命中 12 票 3 胜净 −0.2522B
//   （赢家 M69Q +0.0201 / NET +0.0060 / Watercoin +0.0015，合计 +0.0276）；2.0~2.4 邻域同向负（−0.157~−0.252），
//   coreRatio ≥2.6 或 coreN ≥8 窗口翻正并放进赢家 UPJAK +0.352 → 取 2.2 / 10。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；激活方=做市系四类型
//   （market_maker_rhythm_pit / market_maker_regular_pit / mm_early_confirm / market_maker_late_pit）；
//   确认帧补门跳过（CONFIRM_GATE_SKIP_ARM_CODES）；触发帧当场拒。
const MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO = 2.2;
const MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT = 10;
function armMmUniformBuyAmount(tf) {
    const f = tf || {};
    const r = f.buyAmountCoreRatio;
    const c = f.buyAmountCoreCount;
    const hasR = typeof r === 'number' && Number.isFinite(r);
    const hasC = typeof c === 'number' && Number.isFinite(c);
    return {
        hit: hasR && hasC && r <= MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO && c >= MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT,
        coreRatio: hasR ? r : null,
        coreCount: hasC ? c : null,
    };
}

// ── T394 做市买点帧门·dev 自买仓已部分减持臂 mm_dev_partial_sell（FP127 / PT243，2026-12-18 用户看
//   t384-w0 e10cc5f9 票 窃听风云 0x55589154564381863e60e775f5618343fe367777 信号页：「直观上看，无钱弱庄币」
//   → 读 ticks：创建交易 dev 自买 0.7B＝11.23% 总供应，t+8s / t+10s 已连卖 2 笔 0.42B（自买 token 的 46%），
//   买点（t+11.35s）留存 6.06%＝自买仓的 54%；买后 16s 被 mmBreakdownExit −15.1% 全清）──
//   判据 = FA 既有两键（T304 dev 筹码两键，零新因子键）四条件合取：
//     devSelfBuySupplyPct >= 7.5（与 dev_unwound 同线：创建交易 dev 自买 ≥7.5% 总供应＝像样的自买底仓）
//     ∧ devHoldSupplyPct >= 6（T394 续 2026-12-18 用户裁定「还是加一个 devHoldSupplyPct >= 6 吧，怕未来再造成误伤」：
//       买点时 dev 当前持仓绝对量 ≥6% 总供应——确保留存的是足够大的仓位；前两条已隐含 >3.75%，此条显式收到 6）
//     ∧ devHoldSupplyPct > devSelfBuySupplyPct × 50%（仍留存 > 一半自买仓）
//     ∧ devHoldSupplyPct <= devSelfBuySupplyPct × 75% + ε（已卖掉 ≥25% 自买仓；ε=1e-6 处理 0.750000 的浮点边界）
//     = dev 在买点前已开始分批出货（卖出 25%~50%）、手里仍捂着 50%~75% 大额抛压——弱庄边拉边出、无强资金接力。
//   devSelfBuy 已被卖掉 ≥一半（留存 ≤50%）或基本没动（>75%）都不命中（两组五窗均为正）。
//   ⚠不直接对做市系开 dev_unwound：其「留存 ≥50%」整组在五窗 743 票净 +0.604B（正），坏的只是已卖 25%~50% 子区间。
//   五窗静态（t384 五窗 743 已执行做市系四类型，as-of fire 帧）：T394 初版命中 22 票 1 胜 21 负、净 −0.6076 B / 成本 4.40 /
//   ROI −13.8%（唯一赢家 SOLAR +0.041；案源 −0.030）；T394 续加 ≥6% 后命中 17 票 0 胜 16 负、净 −0.606 B / ROI −13.8%
//   （SOLAR 留存 5.98 被挡掉；案源 6.06 仍命中 −0.030）；逐窗全负；分类型 regular/early/late 均负。
//   同五窗 t387ctl 19→17 票 0 胜 −0.537 / t388 18→16 票 0 胜 −0.474 / t380 15→14 票 0 胜 −0.397（四套均 0 胜）。
//   键缺席 / 非有限数 / devSelfBuy<7.5 / devHold<6 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），
//   不进常规臂链；激活方=做市系四类型（market_maker_rhythm_pit / market_maker_regular_pit / mm_early_confirm /
//   market_maker_late_pit）；确认帧补门跳过（CONFIRM_GATE_SKIP_ARM_CODES）；触发帧当场拒。
const MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT = 7.5;
const MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT = 6;
const MM_DEV_PARTIAL_SELL_MIN_RETAIN_PCT = 50;
const MM_DEV_PARTIAL_SELL_MAX_RETAIN_PCT = 75;
const MM_DEV_PARTIAL_SELL_EPS_PCT = 1e-6;
function armMmDevPartialSell(tf) {
    const f = tf || {};
    const sb = f.devSelfBuySupplyPct;
    const h = f.devHoldSupplyPct;
    const hasSb = typeof sb === 'number' && Number.isFinite(sb);
    const hasH = typeof h === 'number' && Number.isFinite(h);
    const retainPct = hasSb && hasH && sb > 0 ? parseFloat((h / sb * 100).toFixed(2)) : null;
    const hit = hasSb && hasH
        && sb >= MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT
        && h >= MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT
        && h > sb * (MM_DEV_PARTIAL_SELL_MIN_RETAIN_PCT / 100)
        && h <= sb * (MM_DEV_PARTIAL_SELL_MAX_RETAIN_PCT / 100) + MM_DEV_PARTIAL_SELL_EPS_PCT;
    return {
        hit,
        selfBuyPct: hasSb ? sb : null,
        holdPct: hasH ? h : null,
        retainPct,
    };
}

// ── T393 做市买点帧门·首时点大买入后无像样买家臂 mm_no_buyer_after_first_wave（FP127 / PT243，2026-12-18
//   用户看 t384-w0 e10cc5f9 票 Catfooding 0xc42514cb4e444ec8133ef994a210cdffaa377777 信号页：「买入前的形态
//   太差了，首块买入过大，然后另一个买入方只有一个超多块捆绑」→ 澄清「在首 block 外，没有任何像样的买家。
//   因为小额捆绑基本上跟作弊者差不多，可以从这个角度出发，单纯首 block 大，似乎并不是坏事」→「首block大 +
//   无后续正常买家」）──
//   判据 = FA 新键两键合取（fire 因子表透传零取数）：
//     launchFirstSecondBuyBnb >= 1.47（首时点买入额：首块所在 block_time 秒内同秒块（信号页 tick 图 x 轴
//       按 block_time 秒，同秒块图上同位）的买入 BNB 合计 —— 「首block太大」）
//     ∧ launchPostFirstSecondMaxWalletBuyBnb < 0.21（首时点外最大单钱包买入额：首买块不在首时点块集合内的
//       钱包出生窗累计买入额最大值 <0.21 BNB —— 首波之后没有像样买家、只剩小额捆绑（≈作弊者））
//   案源 Catfooding（mm_early_confirm 早买 09:56:52.85Z / 票龄 5.85s / 0.2 BNB / 买后 2.15s noBuyExit −14.8%）：
//     首时点 09:56:47 两块 7 户共 2.4942 BNB（blk 139661119 4 户 1.2914：0.1642/0.2278/0.3493/0.5501 +
//       139661120 3 户 1.2028：0.5 经路由 0x68e41e7d + 2×0.3514 等额）；其后 139661129/130/131 全为 GMGN 主路由
//       0x1de460f3 小额钱包（9 户 1.07B，最大 0x12494f19 0.1571 BNB），无 ≥0.19 像样买家；买后 1.1s 起 0x68e41e7d
//       路由钱包全卖、2.1s 起 0x6b2be95d 等砸盘。
//   五窗静态（t384 五窗 329 票 / t387 五窗 332 票 mm_early_confirm 已执行 buy 票级 pnl，as-of fire 帧）：
//     判据命中 8 票（t387 9 票）2 胜、净 −0.176 B（t387 −0.198 B）：善 −0.0798 / 小梅 −0.0377 / Catfooding
//     −0.0296 / BBS −0.0253 / 小黄 −0.0142 / TRUST −0.0003 / QBNB +0.0002 / 구삐 +0.0108；最大赢家 +0.011 B。
//     界线：首时点 1.45~1.50 同集（1.42 会放进 周继平 +0.738 → 净转 +0.543）；首时点外 0.21 位于 0.2000↔0.2214
//     空档（放宽到 0.23 净转 +0.045，放进 羊年不打羊 +0.107）。只命中 mm_early_confirm（普通做市币/后段 0 票）。
//   键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链，
//   仅 policy factorCheckArmActivate 列出才拦（激活方=仅 mm_early_confirm）；触发帧当场拒。
const MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB = 1.47;
const MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB = 0.21;
function armMmNoBuyerAfterFirstWave(tf) {
    const f = tf || {};
    const a = f.launchFirstSecondBuyBnb;
    const b = f.launchPostFirstSecondMaxWalletBuyBnb;
    const hasA = typeof a === 'number' && Number.isFinite(a);
    const hasB = typeof b === 'number' && Number.isFinite(b);
    return {
        hit: hasA && hasB
            && a >= MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB
            && b < MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB,
        firstSecondBuyBnb: hasA ? a : null,
        postFirstSecondMaxWalletBuyBnb: hasB ? b : null,
    };
}

// ── T395 做市买点帧门·近期单块急拉臂 mm_recent_block_rise（FP128 / PT244，2026-12-18 用户看
//   t384-w0 e10cc5f9 票 叠甲狗 0x0a3f50caba9ed0f705e49d00708bf4e998b87777 信号页：
//   「一个超大 block 拉盘上来，我记得也是要控的呀」→ 读 ticks：块 139854458（10:07:22）单块买入
//   2.5437B / 3 钱包（前块 10:06:41 后断档 41s），较上一块收盘 +74.03%；买点 10:07:50（晚 28.3s）
//   追在拉盘后，19.7s 后做市破位 −13.8% 卖出）──
//   判据 = FA 新键 recentMaxBlockRisePct >= 40（买点前 30s 内已结算块的最大单块收盘涨幅 %——一个块
//   把价格拉上去 ≥40%，随后一直接盘；全史最大 maxBlockRisePct 仅展示不参与判据）。
//   窗口=30s（静态 W=20~40s 均负、W=60s 归零；30s 是既有常用窗）；阈值=40 位于 39.5~40.45 空档。
//   五窗静态（t384 五窗 203 票已执行 market_maker_late_pit，as-of fire 帧）：本臂命中 22 票 2 胜 20 负、
//   净 −0.3918 B / 成本 4.40 / ROI −8.90%（逐窗：w0 4/−0.131、w1 7/−0.117、w2 7/−0.036、w3 4/−0.108、w4 0）。
//   仅 late_pit 为负：同判据在 mm_early_confirm 6 票 +0.531、market_maker_rhythm_pit 20 票 +0.364、
//   market_maker_regular_pit 0 票；全史版 late_pit all>=40 51 票仅 −0.037（W=15~45s 均负，W=60s 归零）；
//   故必须只激活做市后段类型，不加近期窗则无区分度。
//   键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；
//   激活方=仅 market_maker_late_pit（+ 未激活 sibling late_pit_shakeout_reclaim）；触发帧当场拒。
const MM_RECENT_BLOCK_RISE_WINDOW_SEC = 30;
const MM_RECENT_BLOCK_RISE_MIN_PCT = 40;
function armMmRecentBlockRise(tf) {
    const f = tf || {};
    const r = f.recentMaxBlockRisePct;
    const a = f.maxBlockRisePct;
    const hasR = typeof r === 'number' && Number.isFinite(r);
    const hasA = typeof a === 'number' && Number.isFinite(a);
    return {
        hit: hasR && r >= MM_RECENT_BLOCK_RISE_MIN_PCT,
        recentMaxBlockRisePct: hasR ? r : null,
        maxBlockRisePct: hasA ? a : null,
    };
}

// ── T402 续三 做市买点帧门·峰后流动性枯竭臂 mm_post_peak_dry（FP129 / PT261，2026-12-19 用户「postPeakLiqPct < 16 这个门落」）
//   判据 = 既有 FA 键 postPeakLiqPct < 16（峰后流动性比 %：自首笔 tick 起逐秒成交额〔买+卖 BNB〕，
//   峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒 ×100——最大一波过去之后每一秒只剩峰值的多少）。
//   口径：T400 五窗 mm_early_confirm 剩余 189 回合（tokenAgeSec>=4 ∧ actTotalBnb>=2.1，as-of fire 帧）：
//     命中 24 回合（胜 3 / 12.5%）净 −0.417B / ROI −8.7%，5 窗全负（w0 −0.101 / w1 −0.121 / w2 −0.116 /
//     w3 −0.040 / w4 −0.039）；最大赢家 +0.034B；阈值边界 15.94↔16.95 空档（16.95 是周继平 +0.738B，
//     <17 会翻正——本臂取用户裁定的 16）。这 24 回合 maxBlockBuyBnb 全部 <1.41（最大 1.33），
//     故现有 mm_burst_then_dry（maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15）一条未覆盖；
//     postPeakLiqPct=null 33 回合净 +0.776B（峰值就在此刻=流动性正集中在此刻）→ 键缺席 / 非有限数 fail-open 不命中。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 mm_early_confirm policy factorCheckArmActivate 激活。
const MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT = 16;
function armMmPostPeakDry(tf) {
    const f = tf || {};
    const pl = f.postPeakLiqPct;
    const has = typeof pl === 'number' && Number.isFinite(pl);
    return {
        hit: has && pl < MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT,
        postPeakLiqPct: has ? pl : null,
    };
}

// ── T402 续四 首个大买入块后有交易块数不足臂 mm_first_big_buy_blocks（FP130 / PT262，2026-12-19 用户
//   「按照 0.5/0.8 各增加一套因子，使用 tradedBlkCountSinceFirstBig（0.5/0.8）Buy >= 5 增加一个门，或者更好的方式也行」）
//   判据 = FA 新键析取式：tradedBlkCountSinceFirstBigBuy05 < 5 OR tradedBlkCountSinceFirstBigBuy08 < 5
//   （首个大买入块=块买入额 ≥0.5/0.8 BNB 的首个块；该块起有交易块数不足 5 → 拒；两键各自存在才判，null / 非有限数 fail-open）。
//   T400 五窗 mm_early_confirm 剩余 189 回合（age>=4 ∧ actTotalBnb>=2.1）静态：
//     任一 <5 命中 43 回合 胜 27.9% / ROI +2.7%；保留 146 回合 胜 38.4% / ROI 17.9%（基线 36.0% / 14.4%）；
//     仅 0.5<5 (25 回合 胜32.0%/ROI+1.4% → 保留 16.4%)、仅 0.8<5 (34 回合 胜23.5%/ROI+3.0% → 保留 16.9%) 方向一致。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 mm_early_confirm policy factorCheckArmActivate 激活。
const MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT = 5;
function armMmFirstBigBuyBlocks(tf) {
    const f = tf || {};
    const n05 = f.tradedBlkCountSinceFirstBigBuy05;
    const n08 = f.tradedBlkCountSinceFirstBigBuy08;
    const has05 = typeof n05 === 'number' && Number.isFinite(n05);
    const has08 = typeof n08 === 'number' && Number.isFinite(n08);
    return {
        hit: (has05 && n05 < MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT)
            || (has08 && n08 < MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT),
        tradedBlkCountSinceFirstBigBuy05: has05 ? n05 : null,
        tradedBlkCountSinceFirstBigBuy08: has08 ? n08 : null,
    };
}

// ── T402 续五 首个大买入块距今过久臂 mm_first_big_buy_stale（FP131 / PT263，2026-12-19 用户
//   「这个怕误伤，因为 BPrice 温暖小羊 都算好票，但是确实偏弱，我的建议是加 bigAgeSec <= 18 控住 全世界都是中国的等 极端情况就好」
//   → mid-turn 修订「bigAgeSec <= 20 吧，怕误伤」）
//   判据 = FA 新键：tokenAgeSecSinceFirstBigBuy08 > 20（B0=0.8 首个大买入块首笔 tick 至今 >20s → 拒；
//   ≤20s 放行，保留 BPrice 12s / 温暖小羊 17s / 熊走 19s / SATS 19s 等偏弱票；键缺席 / 非有限数 fail-open）。
//   T400 五窗 mm_early_confirm 剩余 189 回合静态：命中 1 回合（全世界都是中国的 38s 净 −0.0068，胜 0 / ROI −3.40%）；
//   叠加续四块数门后保留 145 回合胜 38.6% / ROI 18.04%（续四 146/38.4%/17.90%；基线 189/36.0%/14.44%）。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 mm_early_confirm policy factorCheckArmActivate 激活。
const MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC = 20;
function armMmFirstBigBuyStale(tf) {
    const f = tf || {};
    const age = f.tokenAgeSecSinceFirstBigBuy08;
    const has = typeof age === 'number' && Number.isFinite(age);
    return {
        hit: has && age > MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC,
        tokenAgeSecSinceFirstBigBuy08: has ? age : null,
    };
}

// ── T402 续六 破发且首个大买入块距今过久臂 mm_launch_break_big_age（FP132 / PT264，2026-12-19 用户
//   「这两个也可以说都破发，但是意义还是非常不一样，一个是经过长期交易破发，一个是早期筹码对倒。
//   我觉得可以以 破发 + bigAgeSec 大于某阈值 为门的条件」）
//   判据 = FA 新键 minVsFirstPricePct < 0（历史最低可靠价跌破首笔成交价 = 破发）
//          AND tokenAgeSecSinceFirstBigBuy08 > 11（B0=0.8 首个大买入块首笔 tick 至今 >11s；
//          区分早期筹码对倒/短时回踩：马上有¥ bigAge7、DOGE bigAge10 放行；HEYI bigAge15 命中）。
//   T400 五窗 mm_early_confirm 剩余 189 回合静态：命中 1 回合 HEYI（破发 −4.69% ∧ bigAge15，胜 0 / ROI −18.34%）；
//   与续四/续五门叠加后保留 144 回合胜 38.9% / ROI 18.30%。键缺席 / 非有限数 fail-open。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 mm_early_confirm policy factorCheckArmActivate 激活。
const MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC = 11;
function armMmLaunchBreakBigAge(tf) {
    const f = tf || {};
    const m = f.minVsFirstPricePct;
    const age = f.tokenAgeSecSinceFirstBigBuy08;
    const hasM = typeof m === 'number' && Number.isFinite(m);
    const hasAge = typeof age === 'number' && Number.isFinite(age);
    return {
        hit: hasM && m < 0 && hasAge && age > MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC,
        minVsFirstPricePct: hasM ? m : null,
        tokenAgeSecSinceFirstBigBuy08: hasAge ? age : null,
    };
}

// ── T404 做市买点帧门·最近4个有成交块持有者净不增长臂 mm_holder_recent4_no_growth（FP133 / PT265，
//   2026-12-19 用户「绝对回撤≥3 ∧ 最大单块回升≥5 ∧ 回撤≤3块 ∧ 拉回≤4块（≤2s），再结合最近 4 块净不增长，
//   我觉得可以立两个门」）
//   判据 = FA 新键 holderRecent4BlockNetChange <= 0（最近 4 个有成交块：最新块持有者数 − 4 块前持有者数 ≤0；
//   不足 5 个块点=null fail-open）。
//   T400 五窗 127 回合静态：命中 4 回合（SNOWGUY −0.0374 / FA −0.0353 / 柴犬 −0.0569 / Hangsi −0.0263），
//   0 胜 / 净 −0.1559B / ROI −19.49%；与 mm_holder_fast_drawdown_rebound 无重叠。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 mm_early_confirm policy factorCheckArmActivate 激活。
const MM_HOLDER_RECENT4_NO_GROWTH_MAX_NET_CHANGE = 0;
function armMmHolderRecent4NoGrowth(tf) {
    const f = tf || {};
    const v = f.holderRecent4BlockNetChange;
    const has = typeof v === 'number' && Number.isFinite(v);
    return {
        hit: has && v <= MM_HOLDER_RECENT4_NO_GROWTH_MAX_NET_CHANGE,
        holderRecent4BlockNetChange: has ? v : null,
    };
}

// ── T404 做市买点帧门·持有者快速深回撤又拉回臂 mm_holder_fast_drawdown_rebound（FP133 / PT265）
//   判据 = FA 新键 holderFastDrawdownHit == 1（存在一段 running-peak 回撤：绝对回撤 ≥3 ∧ 回撤跨真实区块 ≤3
//   ∧ 谷底→首次收回前高(>=peak) ≤4 真实区块且 ≤2000ms ∧ 谷底→收回窗口内最大单块回升 ≥5；块点不足/键缺席 fail-open）。
//   口径注：速度按真实 block_number 差（空块不产生快照但计入块距），单块回升只认谷底→收回窗口内（Parity 的
//   +10 发生在已收回前高之后、窗口内最大仅 +3 → 不命中；PQS 回撤 10 块/4s、BTC 11 块/5s → 速度淘汰）。
//   T400 五窗 127 回合静态：命中 2 回合（肌肉羊 −0.0054 / 神采飞羊 −0.0596），0 胜 / 净 −0.0650B / ROI −16.26%。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 mm_early_confirm policy factorCheckArmActivate 激活。
const MM_HOLDER_FAST_DRAWDOWN_MIN_ABS = 3;
const MM_HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS = 3;
const MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS = 4;
const MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS = 2000;
const MM_HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP = 5;
function armMmHolderFastDrawdownRebound(tf) {
    const f = tf || {};
    const hit = f.holderFastDrawdownHit;
    const hasHit = typeof hit === 'number' && Number.isFinite(hit);
    const num = (k) => {
        const v = f[k];
        return typeof v === 'number' && Number.isFinite(v) ? v : null;
    };
    const abs = num('holderFastDrawdownAbs');
    const dropBlocks = num('holderFastDrawdownDropBlocks');
    const recBlocks = num('holderFastDrawdownRecoveryBlocks');
    const recMs = num('holderFastDrawdownRecoveryMs');
    const jump = num('holderFastDrawdownReboundJump');
    const metricsOk = abs !== null && abs >= MM_HOLDER_FAST_DRAWDOWN_MIN_ABS
        && dropBlocks !== null && dropBlocks <= MM_HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS
        && recBlocks !== null && recBlocks <= MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS
        && recMs !== null && recMs <= MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS
        && jump !== null && jump >= MM_HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP;
    return {
        hit: hasHit && hit === 1 && metricsOk,
        holderFastDrawdownHit: hasHit ? hit : null,
        holderFastDrawdownAbs: abs,
        holderFastDrawdownDropBlocks: dropBlocks,
        holderFastDrawdownRecoveryBlocks: recBlocks,
        holderFastDrawdownRecoveryMs: recMs,
        holderFastDrawdownReboundJump: jump,
    };
}

// ── T382 修订 强势做市币·首块多钱包超小额捆绑臂 mm_first_block_small_bundle（FP120，2026-12-18 用户看
//   t380 五窗 w0 票 QRT 0x2414ced6c862aca861292f8235cb99b5fa217777 信号页：「归类为强势做市币
//   有点扯淡，小额捆绑参与太多了，庄一看就没钱，这个代币的第一批购买还是小额」→ 裁定「感觉给强势币
//   加个因子门吧」；初版用首块每钱包买入额中位 <0.145，用户修订「其实不是中位，应该是就是最早的
//   买入就是一批捆绑超小钱包，它们的买入总额度足够大，而且又是捆绑超小额，就不行。中位数我怕一个
//   大额混着两个超小额，这样的情况其实问题不大的」）──
//   判据 = 三键合取（FA 新键 firstBlockBuyTotalBnb / firstBlockBuyMaxWalletBnb + 既有 launchFirstBlockWallets）：
//     launchFirstBlockWallets >= 4（首块 ≥4 个买入钱包＝一批捆绑）
//     ∧ firstBlockBuyMaxWalletBnb <= 0.17（首块每个买入钱包都超小额；最大值口径——一个大额钱包混着
//       两个超小额不误伤，OSKAK 首块 0.5+0.1156+0.1156+0.129 不再被拦）
//     ∧ firstBlockBuyTotalBnb >= 0.49（这批小额捆绑的总额够大=成规模批量小额扫单；Baa Tax 4×0.01 总 0.04 不拦）
//   案源 QRT：首块 6 钱包 0.04 / 0.1188 / 0.1188 / 0.1386 / 0.1485 / 0.1485，总额 0.7132、最大 0.1485；
//   FLAPKI 同形（6 钱包总额 0.7133 最大 0.1485）。下一档 ≥4 钱包首块最大钱包额=祥祥 0.1993（总额 0.7911，赢家），
//   阈值 0.17 位于 0.1485 与 0.1993 之间；总额线 0.49 位于 Baa Tax 0.04 与 0.7132 之间（非类整数线）。
//   键 null/缺席/非有限数 fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进
//   常规臂链，仅 policy factorCheckArmActivate 列出才拦（激活方=强势做市币）；触发帧当场拒。
const MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS = 4;
const MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB = 0.17;
const MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB = 0.49;
function armMmFirstBlockSmallBundle(tf) {
    const f = tf || {};
    const n = f.launchFirstBlockWallets;
    const maxW = f.firstBlockBuyMaxWalletBnb;
    const total = f.firstBlockBuyTotalBnb;
    const hasN = typeof n === 'number' && Number.isFinite(n);
    const hasMax = typeof maxW === 'number' && Number.isFinite(maxW);
    const hasTotal = typeof total === 'number' && Number.isFinite(total);
    return {
        hit: hasN && hasMax && hasTotal
            && n >= MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS
            && maxW <= MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB
            && total >= MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB,
        launchFirstBlockWallets: hasN ? n : null,
        firstBlockBuyMaxWalletBnb: hasMax ? maxW : null,
        firstBlockBuyTotalBnb: hasTotal ? total : null,
    };
}

// ── T313 续十 大单钱包已开始出货臂 mm_big_buyer_dumping（FP74，2026-12-10 用户 review AI 0x6f0168c8…7777 的 ticks 页：
//   「单个钱包买太多了，而且在持续卖出」「建议先处理了」→ 裁定「1.5 B 吧，卖 2 笔问题不大，也可以考虑再加个限制，
//   距离最后一次砸盘不能太近，尽可能避免误伤」）──
//   案源形状：AI——t+0 秒钱包一笔买入 1.9943B（占买点前买入额 35.5%），t+4 秒起持续卖出，到买点已卖 8 笔，
//   净持仓只剩首笔的 32.8%；SAFUPILL——同块 4.0000B 的钱包在买点前已卖 2 笔（用户看 ticks 页点名「有 4 BNB 的买家」）。
//   判据 = 「单笔最大买入之后又卖出 >=2 笔」的钱包里单笔买入额最大的那个：单笔买入 >= 1.5 B
//        ∧ 它最近一笔卖出距评估时刻 <= 10s（=「还在卖」才拦；早就停手的不拦，防误伤）。
//   原料两键（FA）：dumpingBuyerMaxBuyBnb / dumpingBuyerLastSellSec。锚是**最大单笔买入**而不是首笔大买家 latch。
//   ⚠卖出条件用笔数、不用「卖掉大半」：强做市 7GACHA 的 1.98B 钱包是一笔卖光（剩 0%），按「卖掉大半」会误拦。
//   ⚠线取 1.5 而非 1.0：1.00B 档有强做市 币安先生（单笔 1.00B、卖 2 笔小的、仍剩 90%）——1.0 线 w2 转负。
//   10s 这道宽保护在 109 张标注集上不改变命中（5 张命中票的「最近一笔卖出距买点」= 0.3 ~ 7.9s）。
//   键缺席/非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY），不进常规臂链，仅 policy
//   factorCheckArmActivate 激活才拦（激活方=新做市类型，与做市卖压门/臭名钱包门同一激活清单）。
const MM_BIG_BUYER_DUMP_MIN_BNB = 1.5;
const MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC = 10;
function armMmBigBuyerDumping(tf) {
    const f = tf || {};
    const mb = f.dumpingBuyerMaxBuyBnb;
    const ls = f.dumpingBuyerLastSellSec;
    if (typeof mb !== 'number' || !Number.isFinite(mb) || mb <= 0) return { hit: false, maxBuyBnb: null, lastSellSec: ls == null ? null : ls };
    const fresh = typeof ls === 'number' && Number.isFinite(ls) && ls <= MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC;
    return { hit: mb >= MM_BIG_BUYER_DUMP_MIN_BNB && fresh, maxBuyBnb: mb, lastSellSec: ls };
}

// ── T313 续十三 前期买家已跑光臂 prior_buyers_gone（FP75，2026-12-10 用户看 阿喵特拉斯 0x5b4c79aa…7777 的 ticks 页：
//   「在流动性方面问题应该是比较大的，从形态上应该是一看就非做市币，你读读 ticks，看看有什么办法控住没有？
//   （如果真实交易是盈利的也没关系）」→ 裁定「好，改吧」）──
//   案源形状：Famous 冷寂坑腿（P16）在票龄 4.2 小时时买入——第一波 4 分钟拉完砸完（三个钱包等额卖 1472 万枚、
//   有钱包没在本池买过就卖 2592 万枚）→ 沉默 197 分钟 → 第二波 4 分钟快进快出 → 沉默 484 秒 → 六个钱包 1 秒 0.88B
//   点火、买完 23 秒后他们开始卖。买点前 3 秒那一刻：累计买入 >=0.03B 的「像样买家」44 个只剩 7 个还拿着（16%）。
//   判据 = 买点前累计买入 >= 0.03 B 的钱包 >= 5 个，其中到买点仍持有（净持仓 > 0）的占比 < 25% → 拒
//   （之前买过的人基本都走了——剩下的持有者是点火的那几个）。
//   原料 = 门层快照全史 ticks（cheat 快照形状：side / bnb / tok / se|tr / dt；四门共用那一次内存拉数，零 FA 键）。
//   「买点前」= 快照最后一句 tick 之前 3 秒以外的历史（触发窗内点火的那几笔自己不算「前期买家」）；
//   尘 tick（< 0.001 B）买卖都不计——与 FA 尘线同值。
//   依据（同提交对照臂 w1 + w2 + 金狗集合 256 张成交票，买点前 3 秒口径；台账 T313 续十三）：线 <25% 命中 3 张
//   Δ +0.0441 B（纸片猪 -0.0330 / 量子比特猫 -0.0239 / 阿喵特拉斯 +0.0128），全是 famous 坑一家；<30% 命中 6 张
//   Δ +0.0091 B（混进 拒绝沉默 +0.0388）；<50% 22 张 Δ -0.6985 B（伤 MoneyMon 等赢家）；票龄 <120 秒的新票没有
//   一张低于 25%。famous 信念坑六个实验 13 次成交 0 盈利（Σ -0.3012 B）。
//   缺证据 fail-open 不拦：快照满帽（capped——中间段被截，逐钱包累计买入算不准）/ 触发窗之前没有成交 /
//   触发窗之前任一行 token 数缺失、非数或非正（回测行 token_amount 缺列会变成 0——T266 同款缺列事故）。
//   ⚠「买点前」随快照锚走：fpRetry 重评若落在点火 3 秒之后，点火的那几笔会被算进「前期买家」、占比回升——
//   本臂按「触发帧当场拒」设计（famous 坑两腿的 fpRetry 缺省 0）。
//   显式激活臂（ACTIVATION_ONLY）：恒算只展示，不进常规臂链，仅 policy factorCheckArmActivate 激活才拦
//   （激活方=famous 冷寂坑 / 信念坑）。
const PRIOR_BUYERS_GONE_DECENT_BNB = 0.03;       // 「像样买家」：买点前累计买入 >= 0.03 B
const PRIOR_BUYERS_GONE_MIN_WALLETS = 5;         // 像样买家不足这个数不判（样本太小）
const PRIOR_BUYERS_GONE_MAX_HOLD_PCT = 25;       // 仍持有的占比 < 25% → 拦
const PRIOR_BUYERS_GONE_TRIGGER_SKIP_SEC = 3;    // 触发窗：最后一句 tick 之前 3 秒内不计
const PRIOR_BUYERS_GONE_DUST_BNB = 0.001;        // 与 FA 尘线同值（< 0.001 B 的行不计）

const _priorBuyersEmpty = (reason) => ({ decent: null, held: null, holdPct: null, buyers: null, buyBnb: null, sellBnb: null, reason });

/**
 * 买点之前的筹码留存（纯函数）。
 * @param {Object} snapshot 门层快照（ticks：cheat 快照形状，链上真序；capped：满帽标记）
 * @returns {{decent:number|null, held:number|null, holdPct:number|null, buyers:number|null,
 *   buyBnb:number|null, sellBnb:number|null, reason:string|null}}
 *   decent=买点前累计买入 >=0.03B 的钱包数；held=其中净持仓 >0 的钱包数；holdPct=占比（%）；buyers=买点前有过
 *   非尘买入的钱包数；buyBnb / sellBnb=买点前非尘买入 / 卖出合计（BNB）；reason=缺证据原因（null=统计可用）
 */
function priorBuyersStats(snapshot) {
  const ticks = snapshot && Array.isArray(snapshot.ticks) ? snapshot.ticks : [];
  if (snapshot && snapshot.capped === true) return _priorBuyersEmpty('capped');
  if (!ticks.length) return _priorBuyersEmpty('no_ticks');
  let tEnd = null;
  for (const t of ticks) {
    if (!t || !Number.isFinite(t.dt)) continue;
    if (tEnd === null || t.dt > tEnd) tEnd = t.dt;
  }
  if (tEnd === null) return _priorBuyersEmpty('anchor_missing');
  const cut = tEnd - PRIOR_BUYERS_GONE_TRIGGER_SKIP_SEC;
  const net = new Map(); // wallet（小写）→ { tok: 净持仓 token, buy: 累计买入 BNB }
  let buyBnb = 0, sellBnb = 0;
  for (const t of ticks) {
    if (!t || !Number.isFinite(t.dt) || t.dt > cut) continue;
    const b = Number(t.bnb);
    // 金额非正 / 非数 = 坏行不计；尘 tick 不计
    if (!Number.isFinite(b) || b <= 0) continue;
    if (b < PRIOR_BUYERS_GONE_DUST_BNB) continue;
    const tk = Number(t.tok);
    // token 数缺失 / 非数 / 非正 = 坏行：净持仓算不准 → 缺证据不拦（不拿 0 冒充「没持有」）
    if (!(tk > 0)) return _priorBuyersEmpty('tok_missing');
    const w = t.se || t.tr;
    if (!w) continue; // 钱包未知行不计（缺行不冒充）
    let o = net.get(w);
    if (!o) { o = { tok: 0, buy: 0 }; net.set(w, o); }
    if (t.side === 'BUY') { o.tok += tk; o.buy += b; buyBnb += b; }
    else { o.tok -= tk; sellBnb += b; }
  }
  let buyers = 0, decent = 0, held = 0;
  for (const o of net.values()) {
    if (!(o.buy > 0)) continue;
    buyers++;
    if (o.buy >= PRIOR_BUYERS_GONE_DECENT_BNB) {
      decent++;
      if (o.tok > 0) held++;
    }
  }
  return { decent, held, holdPct: decent > 0 ? Number(((held / decent) * 100).toFixed(2)) : null, buyers,
    buyBnb: Number(buyBnb.toFixed(4)), sellBnb: Number(sellBnb.toFixed(4)), reason: null };
}

/**
 * T313 续十三 前期买家已跑光（FP75）：买点前累计买入 >=0.03B 的钱包 >=5 个，其中仍持有的占比 <25% → 拦。
 * 缺证据（满帽 / 触发窗之前没有成交 / 缺 token 数 / 像样买家不足）fail-open 不命中。
 * @param {Object} snapshot 门层快照
 * @returns {{hit:boolean, decent:number|null, held:number|null, holdPct:number|null, buyers:number|null,
 *   buyBnb:number|null, sellBnb:number|null, reason:string|null}}
 */
function armPriorBuyersGone(snapshot) {
  const st = priorBuyersStats(snapshot);
  const hit = st.reason === null && st.decent >= PRIOR_BUYERS_GONE_MIN_WALLETS
    && st.holdPct !== null && st.holdPct < PRIOR_BUYERS_GONE_MAX_HOLD_PCT;
  return { hit, ...st };
}

// ── T313 续十七 做市买点帧门·同块成对买入占比过高臂 mm_pure_pair_share（FP76，2026-12-10 用户问「同块 ≥2 钱包
//   一起买的占累计买额 ≥92% 这个策略，回测了吗？」；臂来自 T313 续十五 因子过滤审计的候选 C）──
//   判据 = FA 键 bundle2WalletBnbSharePct >= 92（同块 ≥2 钱包买入块的买额 ÷ 全部已闭合买入块的买额，T299 续 PT132；
//   普通做市币类型判据本身要求 >=60——本臂拦的是「买点前的买入几乎全部来自同块成对的钱包、没有独立买单」的极端）。
//   静态（新三窗做市币已成交 164 回合）：命中 24 回合 2 盈 Σ −1.0671 B（w1 7 回合 −0.2383 / w2 17 回合 −0.8288；
//   金狗 2 回合 −0.0651）；买后 30 秒中位 −13%、+5 分钟均值 −35% / −21% = 真跌，不是止损时机造出来的。
//   ⚠口径不换（同日用户提「同块 ≥2 钱包只数 >=0.09 的买家」）：那样会把 20 个亏损回合放出命中集——
//   「大额买单 + 小额买单凑成同块一对」也是坏形状，现行键把两种一起拦。
//   键缺席/非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY）末位，不进常规臂链，仅 policy
//   factorCheckArmActivate 激活才拦（激活方=新做市类型，与其余四条做市门臂同一激活清单）。
const MM_PURE_PAIR_MIN_SHARE_PCT = 92;
// T351（2026-12-17 用户「可以考虑豁免：…每个块都有交易的非常典型做市票…每个区块的流动性相对均匀且不是那么大，典型的就是 FLAPPY…每个区块的额度也不能太小/也要有大户参与，否则庄很弱也没意义」→ 四窗实证后裁定落地）：
//   本臂命中（bundle2WalletBnbSharePct>=92）但盘面是「典型做市票」时豁免不拦——
//   ① 节奏连续：blockGapLe1Pct16>=90（FLAPPY 93.33，不取 100——FLAPPY 自身有 2 个空块）
//   ② 单块买额有大单但不过大：0.55<=maxBlockBuyBnb<=0.8（FLAPPY 0.75）
//   ③ 每块成交额相对均匀：blockLiquidityCv<=0.65（有交易块买+卖 BNB 总体 CV；FLAPPY 0.63）
//   ④ 每块额度不能太小：blockLiquidityMedBnb>=0.4（有交易块成交额中位；FLAPPY 0.4633）
//   ⑤ 有大户参与：bigBuyersCount>=4（0.19B 级累计买家；FLAPPY 4 恰线，不能抬到 5）
//   任一豁免键缺席/非有限数 → 豁免不成立（fail-closed 照常拦）；share<92 仍不命中；返回 exempt 供门行留痕。
//   四窗 107 只 sole 误伤候选：豁免后 9 只 6 正（67%）中位 ret300 +6% 静态 hyp +1.451 B（原 12 只 6/12 50% +3% +1.284）；
//   全档=交易台账 T351。
const MM_PURE_PAIR_EXEMPT = Object.freeze({
    minBlockGapLe1Pct: 90,
    minMaxBlockBuyBnb: 0.55,
    maxMaxBlockBuyBnb: 0.8,
    maxBlockLiquidityCv: 0.65,
    minBlockLiquidityMedBnb: 0.4,
    minBigBuyersCount: 4,
});
// T352（2026-12-17 用户看 12 只「单卖方块累计卖出 >=0.8 BNB」候选信号页后：「其中有一部分，卖方太强，这也违背了
//   初衷」〔问号猫 0x4c57b518…7777 / 善 0xcd5084f8…7777〕；FLIPWHEEL 0x22cf7f5a…7777「这种拉盘过快的，我也有点感觉
//   不适，说白了就是前期买方过强」→ 多轮筛选后用户裁定「riseSpeed <= 1000 ∧ riseLegSec >= 2 《这个吧，既然这个最好」）：
//   第二豁免分支（单卖方块）：同块仅 1 个卖出钱包（允许同块有买入）的块累计卖出 >=0.8 BNB（有单个散户在同一块里大额接盘/
//   卖出，不是整块捆绑对倒）∧ 卖方不过强（tradesNetBuyRatioLongWin>=62——近 100 笔净买比≥62，卖压没压倒买盘）∧
//   前期买方不过强（riseSpeed<=1000 且 riseLegSec>=2——上涨腿不太陡也不太短，排除 FLIPWHEEL 式急拉）。
//   任一键缺席/非有限数 → 本分支豁免不成立（fail-closed 照常拦）；与典型做市分支 OR。
const MM_PURE_PAIR_SOLO_SELL_EXEMPT = Object.freeze({
    minSingleSellerBlockSellBnb: 0.8,
    minTradesNetBuyRatioLongWin: 62,
    maxRiseSpeed: 1000,
    minRiseLegSec: 2,
});
const _mmOkNum = (v) => typeof v === 'number' && Number.isFinite(v);
function isMmPurePairExempt(f) {
    const gap = f.blockGapLe1Pct16;
    const maxBlk = f.maxBlockBuyBnb;
    const cv = f.blockLiquidityCv;
    const med = f.blockLiquidityMedBnb;
    const big = f.bigBuyersCount;
    if (!_mmOkNum(gap) || !_mmOkNum(maxBlk) || !_mmOkNum(cv) || !_mmOkNum(med) || !_mmOkNum(big)) return false;
    return gap >= MM_PURE_PAIR_EXEMPT.minBlockGapLe1Pct
        && maxBlk >= MM_PURE_PAIR_EXEMPT.minMaxBlockBuyBnb
        && maxBlk <= MM_PURE_PAIR_EXEMPT.maxMaxBlockBuyBnb
        && cv <= MM_PURE_PAIR_EXEMPT.maxBlockLiquidityCv
        && med >= MM_PURE_PAIR_EXEMPT.minBlockLiquidityMedBnb
        && big >= MM_PURE_PAIR_EXEMPT.minBigBuyersCount;
}
function isMmPurePairSoloSellExempt(f) {
    const solo = f.singleSellerBlockSellBnb;
    const netLong = f.tradesNetBuyRatioLongWin;
    const speed = f.riseSpeed;
    const legSec = f.riseLegSec;
    if (!_mmOkNum(solo) || !_mmOkNum(netLong) || !_mmOkNum(speed) || !_mmOkNum(legSec)) return false;
    return solo >= MM_PURE_PAIR_SOLO_SELL_EXEMPT.minSingleSellerBlockSellBnb
        && netLong >= MM_PURE_PAIR_SOLO_SELL_EXEMPT.minTradesNetBuyRatioLongWin
        && speed <= MM_PURE_PAIR_SOLO_SELL_EXEMPT.maxRiseSpeed
        && legSec >= MM_PURE_PAIR_SOLO_SELL_EXEMPT.minRiseLegSec;
}
function mmPurePairExemptReason(f) {
    if (isMmPurePairExempt(f)) return 'typical_mm';
    if (isMmPurePairSoloSellExempt(f)) return 'solo_sell';
    return null;
}
function armMmPurePairShare(tf) {
    const f = tf || {};
    const sp = f.bundle2WalletBnbSharePct;
    if (typeof sp !== 'number' || !Number.isFinite(sp)) return { hit: false, sharePct: null, exempt: false, exemptBy: null };
    if (sp < MM_PURE_PAIR_MIN_SHARE_PCT) return { hit: false, sharePct: sp, exempt: false, exemptBy: null };
    const exemptBy = mmPurePairExemptReason(f);
    return { hit: !exemptBy, sharePct: sp, exempt: !!exemptBy, exemptBy };
}

// ── T313 续十八 做市买点帧门·两条点位形态臂（FP77，2026-12-11 用户「我觉得整个策略整体没问题，说白了就是从区块角度
//   （不是时间角度），拉盘速度过快的一批币，很容易高点接盘」+「进行继续优化吧，从新数据看，瓶颈在哪里？如果基于因子过滤，
//   可以怎么做呢」；臂来自 T313 续十五 因子过滤审计在「已加 mm_pure_pair_share」基线上的瓶颈拆解——普通做市币是唯一在
//   两个窗口都拖后腿的类型：w1 53 回合 胜率 32.1% / 收益率 +4.6%、w2 87 回合 32.2% / +19.9%）──
//   ① mm_fast_block_pull「区块角度拉盘过快」= FA 键 tradedBlkChg10Pct >= 50（T249 块窗键：最近 10 个**有交易的块**的区间涨幅——
//      时间窗对冷热不均的票失真，块窗才是「拉了几级台阶」；不足 11 个有交易块=null 不命中）。用户原话的直接载体：
//      台阶没走几级、价格已经上去一大截 → 买点在急拉的顶上。
//   ② mm_pulse_leg「上涨腿一跳成形」= FA 键 riseConcentrationPct >= 98（T290 涨幅聚焦度：当前上涨腿内最大的 10 秒桶涨幅
//     占全腿涨幅的百分比；无腿 / 腿无涨幅=null 不命中）。⚠这个键在短腿上的真实口径（T313 续十八 续，真 FA 探针，单测 B8 段
//     口径锁）：做市币的 zigzag 上涨腿几乎都短于 10 秒，「一个 10 秒桶」在这批票上不是「拉了多久」的量——腿不足 10 秒时
//     只有首桶、桶基价=时刻 <= 腿起点时刻的最后一笔（整秒时间戳、同一秒多笔 tick 并存）→ 聚焦度 = 100 ⇔ 腿起点那一笔是
//     该秒最后一笔（同一秒没人接盘、下一秒才开始反弹）或一跳型腿；低点之后同一秒还有成交的台阶腿读 62~90、不命中。
//     落地时标签由「整条上涨腿一个 10 秒桶拉完」改为「上涨腿一跳成形」（判据、线值不动）。
//   静态（已加 mm_pure_pair_share 的三窗；判据读 fire 因子表=买点时刻的精确值；触发即消耗、被拒后没有补买，故「拿掉」≈ 引擎结果）：
//     ① 命中 金狗 1 / w1 11 / w2 19 回合，胜率 100% / 9.1% / 21.1%（金狗那 1 回合是大赢家 CZ效应）→ 拿掉后整窗
//        w1 胜率 38.7% → 40.8%、收益率 +5.6% → +6.4%；w2 39.3% → 41.7%、+14.8% → +18.6%；金狗 82.8% → 82.1%、+110.6% → +106.3%
//     ② 命中 金狗 2 / w1 14 / w2 37 回合，胜率 50% / 28.6% / 18.9% → 拿掉后 w1 39.6% / +6.4%；w2 45.2% / +23.3%；金狗 85.2% / +118.2%
//     并集 金狗 3 / w1 24 / w2 50 回合 → w1 41.7% / +7.1%；w2 46.9% / +26.2%；金狗 84.6% / +113.9%（回合数 −15% / −31% / −10%）。
//   试算过、不采用的改法（T313 续十八 续 / 续二）：换成「柔性上涨腿」（T299 flexibleRiseLegSec）、在命中里放行柔性腿、再加腿幅
//   条件——两窗都不同向；「买点前 3 秒涨幅 <10% 放行」两窗同向但只有 8 个回合，用户裁定不加。
//   ⚠同批否证的静态口径：「买点最新一笔 tick 是卖出」（anchorTickIsBuy==0）不是过滤臂——w2 做市币 18 回合收益率 +35.6%
//     （评估由卖出 tick 触发=买在回踩上，反而好）；首版审计按「时刻 ≤ 信号时刻的最后一笔」截止，把买点之后同秒的卖出算了进来
//     才显示为亏（scripts/mm-gate-audit/asis.js 的事故现场）。
//   键缺席/非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY）末位两位，不进常规臂链，仅 policy
//   factorCheckArmActivate 激活才拦（激活方=普通做市币，与 mm_pure_pair_share 同一激活清单）。
const MM_FAST_BLOCK_PULL_MIN_CHG_PCT = 50;
const MM_PULSE_LEG_MIN_CONC_PCT = 98;
function armMmFastBlockPull(tf) {
    const f = tf || {};
    const v = f.tradedBlkChg10Pct;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { hit: false, chg10Pct: null };
    return { hit: v >= MM_FAST_BLOCK_PULL_MIN_CHG_PCT, chg10Pct: v };
}
function armMmPulseLeg(tf) {
    const f = tf || {};
    const v = f.riseConcentrationPct;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { hit: false, concPct: null };
    return { hit: v >= MM_PULSE_LEG_MIN_CONC_PCT, concPct: v };
}// ── T313 续二十七 做市买点帧门·短时突拉后流动性消减臂 mm_burst_then_dry（FP80，2026-12-11 用户看完回测 ffa15e74 信号页上的
//   LOOP 0xbea9b8e531b1e09f136fdae080915b688d5f7777：「买入的点位是不是过高了，不仅如此，这么高的价格，似乎是一个突然的拉盘上来的，
//   我认为这个形态不健康」→ 读逐笔与两窗做市币成交回合后给的两条静态候选 →「A/B 同时满足我认为就是一个短时间上涨后流动性消减，
//   把 A/B 同时满足 落成一个门吧」）──
//   = FA 键 maxBlockBuyBnb >= 1.41（T313 续七 巨大购买块同键：全史单区块买入总额的最大值——一个块里一笔以上的大买单
//     把价格短时顶上去）∧ postPeakLiqPct < 15（T315 续七 峰后流动性比：自首笔起逐秒成交额里，峰值那一秒之后有成交各秒
//     成交额的中位数 ÷ 峰值秒 ×100——最大的一波过去之后，每一秒还剩峰值的多少）。两个条件缺一不可：只看单块买额分不开
//     （最大单块买额 1 ~ 1.3 B 的回合胜率 62% / 62% / 100% 反而最好）；只看峰后流动性比 <15 的 13 回合里约一半是「涨得慢」那种
//     （T313 续二十四 扫描时与「涨得慢」归成一组先放着的读数）。
//   机制：价格是一波突拉顶上去的、后面没有持续的买盘接着推——突拉块里的筹码浮盈很大，买点这一跳引来接盘后他们就出货。
//     案源：LOOP 上市 4 秒内 +136%（2 秒处一个块 9 笔买单 2.41 B，首 4 秒买入占买点前全部买入的 61%），之后 12 秒只成交 1.75 B
//     （峰后流动性比 3.45%）；买点所在块由 famous 名单里的 AntPositions 0xa83b73f5644cde337b61da79589f10ea15548811
//     一笔 0.9184 B 拉起 +14.2%；买入后 45 秒内买点前就在场的 43 个钱包卖掉 60% 的筹码，做市币止损腿 −35.7% 离场。
//     「点位高」「拉得急」本身不是规则：较发行价各档、全史最大 5 秒涨幅各档两窗方向不一，金狗也买在 +120% ~ +300%。
//   依据（静态；七条做市门臂基线 ffa15e74 / a3bdf473 / fb6103d0 的做市币已成交回合，回合口径、成本 0.2 B；判据读 fire 因子表）：
//     A ∧ B 命中并成交 金狗 0 / 窗口一 2 / 窗口二 3 回合，全亏（LOOP −35.7% / 小股东 −6.4% / 平权熊猫 −44.8% / BIIIB −21.3% /
//     팔리아치 −21.1%）→ 拿掉后做市币回合 窗口一 胜率 41.4% → 44.4% / 收益率 +10.86% → +13.23%，
//     窗口二 45.9% → 50.0% / +61.47% → +69.46%，金狗不变；七条臂基线的全部做市币买点信号 226 条里命中 19 条，
//     其余 14 条本来就没成交（13 条被更前的做市门臂拦下、1 条被 BP 门拦下）。
//   线值：单块买额 1.41——全部做市币买点信号上 1.396 ~ 1.421 之间是数据空档（1.40 与 1.41 命中完全相同；按「金额线不用类整数线」
//     取 1.41），平台 1.4 ~ 2.1（1.3 ~ 1.4 之间贴着金狗 雪球自拉2027 0x3434c127c978a97a2912e5eee8b50025fc337777〔1.37，+157%〕，
//     它峰后流动性比不命中、本臂不受影响）；峰后流动性比 15——14.53 ~ 15.43 之间是空档，平台 5 ~ 18
//     （19 以上放进 ALM 0x271186b7f28b51bd4f2ce2576b200db5b7f077777〔18.0，+99%〕）。
//   试算过、不采用的改法：给做市币激活 rise_leg_start_high（腿起点较首价 >30%）会拿掉 17 / 19 / 7 回合（金狗 7 个全盈）；
//     spike_end_entry（买点前 3 秒涨幅占腿幅 ≥50%）拿掉后窗口一收益率 −0%；较发行价上限 250% 线贴着 PQSP（+132%，买在 249%）；
//     放宽已落地的 mm_pulse_leg / mm_fast_block_pull / mm_notorious_holder 的线去够 LOOP 三条都是净伤害。
//   键缺席 / 非有限数 → fail-open 不命中（postPeakLiqPct null = 峰值就在此刻〔流动性正集中在此刻〕→ 不命中）；
//   显式激活臂（ACTIVATION_ONLY）末位，不进常规臂链，仅 policy factorCheckArmActivate 激活才拦（激活方=普通做市币，
//   与其余七条做市门臂同一激活清单；触发帧当场拒、不推迟）。⚠实盘残余差异：钱包段还没回推时 maxBlockBuyBnb 缺席 → 本臂不拦。
//   引擎对拍见交易台账 T313 续二十七。
const MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB = 1.41;
const MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT = 15;
function armMmBurstThenDry(tf) {
    const f = tf || {};
    const mb = f.maxBlockBuyBnb;
    const pl = f.postPeakLiqPct;
    const hasMb = typeof mb === 'number' && Number.isFinite(mb);
    const hasPl = typeof pl === 'number' && Number.isFinite(pl);
    return {
        hit: hasMb && hasPl && mb >= MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB && pl < MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT,
        maxBlockBuyBnb: hasMb ? mb : null,
        postPeakLiqPct: hasPl ? pl : null,
    };
}

// ── T422 做市买点帧门·最近4块持有者上涨步数不足臂 mm_holder_recent4_weak（FP137 / PT275，
//   2026-12-19 用户「先把 r4 >= 3 加上吧」）
//   判据 = FA 新键 holderTrendRecent4RiseCount < 2（A1 K5 FP181：3→2；最近 4 次块间变更中持币数严格上涨步数 ≤1；
//   不足 5 个块点 = null fail-open）。数据：T410 五窗 regular 211 回合 r4>=3 127 回合 34.6% 胜
//   +3.502B ROI +13.8% vs r4<=2 84 回合 20.2% 胜 −7.8%（top5 零误伤，5 窗全改善）。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 market_maker_regular_pit
//   policy factorCheckArmActivate 激活才拦。
const MM_HOLDER_RECENT4_WEAK_MIN_RISES = 2;
function armMmHolderRecent4Weak(tf) {
    const f = tf || {};
    const v = f.holderTrendRecent4RiseCount;
    const has = typeof v === 'number' && Number.isFinite(v);
    return {
        hit: has && v < MM_HOLDER_RECENT4_WEAK_MIN_RISES,
        holderTrendRecent4RiseCount: has ? v : null,
    };
}


// ── T423 做市买点帧门·前两大捆绑簇持仓过低臂 mm_top2_bundle_hold_low（FP138 / PT276，2026-12-19 用户
//   「top2BundleClusterHoldCircPct 也落一个门试试，不过当前的准入判定条件改了，它的阈值是不是也要动？这个因子
//   控的是整体涨幅就是几个大捆绑拉上来的那种，散户活跃度不太够，你也可以通过 famous 参与豁免一下」）──
//   判据 = FA 既有键 top2BundleClusterHoldCircPct <= 12（A1 K5 FP181：32.3→12）∧ famousLifetimeBuyBnb < 1.0（前两大捆绑簇持仓占流通
//   占比 ≤12% 且 famous 买入额 < 1.0 BNB → 拒；famous 高热（famousLifetimeBuyBnb >= 1.0 BNB）即豁免不拦）。
//   语义：top2 捆绑簇持仓占比过低 = 前期拉升靠少数大捆绑买完就走、筹码落散户手里、承接力度不够 → 追高易亏；
//   famous 高热（famous 买入额 ≥1.0 BNB）则说明有人气/真实承接 → 豁免（同 high_hold_gap90 的高热 famous 口径）。
//   阈值：T421 四线收紧（actTotalBnb>=2.5 / actTradesPerSec>=2.5 / chg30Pct>=10 / athVsLaunchPct<=300）后
//   池 24 回合 top2 分布天然缝隙 29.9 ↔ 34.4，32.3 仍落缝中（<=30 与 <=32.3 给出同一分组：拦 15 回合），
//   故沿用 32.3（不改阈值；抬到 35+ 会砍毕业票 羊高 top2=34.4）。静态 24 回合：宽口径（不豁免）DROP 15 回合
//   20.0% / ROI −4.2% / 净 −0.126 B，KEEP 9 回合 77.8% / +95.8% / 净 +1.725 B（top5 零误伤、毕业 3/3 全留）；
//   T423 续一 famous 高热豁免（famousLifetimeBuyBnb >= 1.0 BNB，豁免 4 回合 BI/K线人生/1元/Tertip）后：
//   DROP 11 回合 9.1% / ROI −12.9% / 净 −0.284 B（唯一赢家 暴富币 +39.6%），KEEP 13 回合 69.2% / +72.5% / 净 +1.884 B
//   （top5 零误伤、毕业 3/3 全留；相对新池基线 24 回合 Δ净 +0.284 B / ΔROI +39.2pt）。
//   键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；
//   激活方=仅 market_maker_late_pit（+ 未激活 sibling late_pit_shakeout_reclaim）；触发帧当场拒。
const MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT = 12;
const MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB = 1.0;
function armMmTop2BundleHoldLow(tf) {
    const f = tf || {};
    const v = f.top2BundleClusterHoldCircPct;
    const fn = f.famousLifetimeBuyBnb;
    const hasV = typeof v === 'number' && Number.isFinite(v);
    const hasN = typeof fn === 'number' && Number.isFinite(fn);
    return {
        hit: hasV && hasN && v <= MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT && fn < MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB,
        top2BundleClusterHoldCircPct: hasV ? v : null,
        famousLifetimeBuyBnb: hasN ? fn : null,
    };
}

// ── T424 做市买点帧门·买前机器钱包净买入过重臂 mm_machine_net_buy_heavy（FP140 / PT278，2026-12-19 用户
//   「那就落 0.45 吧」）── 判据 = FA 既有键 machineNetBuy180 >= 0.45（买前 180 秒机器钱包静态名单
//   arbitrager/sandwich_bot 净买入 BNB，买 + 卖 −；机器名单 v3 1734 址，T422 续一画像补全后复核）。
//   语义：代币前期机器人参与多是常态，但一旦净买过大，短期价格容易被砸崩（机器获利/做市方要把它们洗下去
//   才能继续拉，否则弃盘）。键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），
//   不进常规臂链；激活方=仅 market_maker_regular_pit；触发帧当场拒。
const MM_MACHINE_NET_BUY_HEAVY_MIN_BNB = 0.45;
function armMmMachineNetBuyHeavy(tf) {
    const f = tf || {};
    const v = f.machineNetBuy180;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_MACHINE_NET_BUY_HEAVY_MIN_BNB, machineNetBuy180: has ? v : null };
}

// ── T313 续三十三 做市买点帧门·持有人增长停滞臂 mm_holder_stall（FP81，2026-12-13 用户「如果持有者不涨，
//    这个票大概率是不行的」）── holderTrendMedianUp == 0（最近 8 块 ≈4s 内持有人数中位数没有上升）→ 拦。
//   机制：大涨票的持有人数在买点前必然单调上升（庄家拉盘 → 散户买进持有），而一小撮死单在买点前
//   持有人数已经见顶停涨（庄家停手、持有人开始退出）。高精度低覆盖：三窗 125 做市回合里 MedianUp==0
//   的 9 回合 8 亏 Σ−0.35B（6 死单 + 2 小涨 + 1 大涨「大A」仅 +0.0018 误伤可忽略），零新增 FA 键/取数
//   （fire 因子表透传）；显式激活臂末位、不进常规臂链、普通做市币 + 上涨趋势家族三类型（持续上涨 / 聪明钱持续上涨 /
//   疑似弱庄；T313 续三十五起，2026-12-13 用户「如果价格有上涨趋势，但是持有者在负增长，那么恐怕这个价格上涨趋势
//   也并不健康」——三窗 MedianUp==0 的 7 回合 4 赢 3 亏但赢的苍蝇肉、亏的断头刀 Σ −0.145 B）policy factorCheckArmActivate 激活才拦。
//   键缺席（序列点不足 4 块=null）→ fail-open 不命中（宁漏不冒充）。
function armMmHolderStall(tf) {
    const f = tf || {};
    const m = f.holderTrendMedianUp;
    const has = typeof m === 'number' && Number.isFinite(m);
    return { hit: has && m === 0, medianUp: has ? m : null };
}
// ── T325 做市买点帧门·多钱包捆绑买盘钱包占比臂 mm_multi_wallet_bundle（FP86 / PT175，2026-12-15 用户看实盘
//    b2f2c713 票 0x33b2c4649a3b720ea000875558652572123a7777 后「所有的上涨绝大多数来自多捆绑 block，形态感觉
//    非常差……做市币买入捆绑居多没问题，但是多钱包捆绑占比多，显然是没人参与，能不能控？」→「增加一个因子
//    门，先干掉 ≥60 的吧」）──
//   判据 = FA 新键 bundle4WalletBuyerSharePct >= 60（买入钱包中在「同块 >=4 个买入钱包」的块里买过的钱包占比 %；
//   = 多钱包捆绑买家并集 ÷ 全史买入钱包数 ×100；含 fire 所在当前开放块）。机制：普通做市币的类型判据只要求
//   bundle2WalletBnbSharePct >= 60（同块 ≥2 钱包块买额占比）——同块成对买入是正常做市节奏，但买盘参与者绝大多数
//   窝在「同块 ≥4 钱包」的多钱包捆绑块里时，价格上涨来自捆绑钱包协同而不是真实散户参与（案源票 fire 时块 510 一个块
//   10 个钱包同时买、walletShare4=63.64%，买入后 18 秒 −53%）。键缺席/非有限数 → fail-open 不命中。
//   静态依据（w48 三窗：a0492195/7cf6f6ec/9715271e，PT174/FP85 同代码基线，普通做市币已成交 112 回合）：
//     命中 15 回合（w1 7 / w2 5 / w3 3）仅 1 胜（咩咩 +24%）Σ −0.7490 B / ROI −25.0%；留集 97 回合 23.7% 胜
//     Σ +1.6523 B / ROI +8.5%；三窗逐窗命中 ROI 均低于留集（w1 −26.4% vs −8.8%；w2 −29.0% vs +6.7%；
//     w3 −14.9% vs +43.5%）。同一条件在 mm_early_confirm 的早买帧是反的（命中 32 回合 Σ +2.17 B，其中确认持仓
//     7 笔 +1.955 B：WWMI +0.70 / FIST +0.61 / 马上有¥ +0.44 / 周继平 +0.25 等）→ 本臂仅普通做市币 policy
//     factorCheckArmActivate 激活，且确认帧补门跳过（CONFIRM_GATE_SKIP_ARM_CODES）。
//   显式激活臂（ACTIVATION_ONLY）末位，不进常规臂链，仅 policy factorCheckArmActivate 激活才拦；触发帧当场拒、不推迟。
// T366（2026-12-17 用户看 w0 CARDS 0x03a5df0c…7777 后裁定「捆绑买入算是做市币一种较为常见的操盘手段，
//   真正有问题的不是捆绑买入为主，而是小额捆绑买入为主（庄无钱）」→「多钱包块内每钱包买额的中位」口径、
//   大额捆绑豁免）：判据收窄为双条件——
//   bundle4WalletBuyerSharePct >= 60 ∧ bundle4WalletPerWalletMedianBnb < 0.14
//   （多钱包捆绑买盘钱包占比仍 >=60%，但仅当这些 >=4 钱包块内每钱包买入额中位 < 0.14 BNB 小额才拦；
//   每钱包买额中位 >= 0.14 BNB = 大额捆绑，做市庄资金充足、属正常做市节奏 → 豁免不拦）。
//   线值 0.14 依据（五窗=w0 + t357c-arm-w48-1..4，180 条本臂命中信号）：每钱包块额中位分布 p25 0.097 /
//   中位 0.1175 / p75 0.153 / p90 0.20；T325 案源票 0.114（小额，仍拦）、CARDS 0.163（大额，应豁免）；
//   0.14 落在 (唯一拦截最大非豁免票 0.134, CARDS 0.163) 区间且避开类整数线（GAS 余量纪律）；命中豁免
//   66/180 票、12 张唯一拦截票中只放回 CARDS 与 DEVNET-3（0.206）。
//   键缺失/非有限数 → fail-open 不命中（旧形状缺新键时与缺证据臂一致不拦）。
const MM_MULTI_WALLET_BUNDLE_MIN_SHARE_PCT = 60;
const MM_MULTI_WALLET_BUNDLE_SMALL_PER_WALLET_MEDIAN_BNB = 0.14;
function armMmMultiWalletBundle(tf) {
    const f = tf || {};
    const v = f.bundle4WalletBuyerSharePct;
    const med = f.bundle4WalletPerWalletMedianBnb;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { hit: false, sharePct: null, perWalletMedianBnb: null };
    if (typeof med !== 'number' || !Number.isFinite(med)) return { hit: false, sharePct: v, perWalletMedianBnb: null };
    return {
        hit: v >= MM_MULTI_WALLET_BUNDLE_MIN_SHARE_PCT
            && med < MM_MULTI_WALLET_BUNDLE_SMALL_PER_WALLET_MEDIAN_BNB,
        sharePct: v,
        perWalletMedianBnb: med,
    };
}
// ── T326 做市买点帧门·原数买回原数卖回臂 mm_exact_roundtrip（FP88 / PT177，2026-12-15 诊断实盘 b2f2c713 票
//    0xaa6a5ed8d38cf7edb9d8f048edc8699e384c7777 后用户「『原数买回原数卖回』这类往返检测键——『精确往返 +
//    跨地址同额配对』这个特征肯定是要搞的，搞吧，按道理也是落一个因子门」）──
//    判据 = FA 新键 exactRoundTripSellSharePct >= 85（A1 K5 FP181：60→85）∧ crossWalletExactSellCount >= 2：
//      · exactRoundTripSellSharePct = 卖单中「原数卖回」的笔数占比 %（卖出 token 量与此前某笔买入 tick 的
//        token 量精确相等——同钱包=原数往返平仓 / 另一钱包=跨地址同额配对，筹码在钱包间搬运代卖）÷ 全部卖单
//      · crossWalletExactSellCount = 跨地址同额配对卖单数（卖出 token 量精确等于另一钱包此前某笔买入 tick）
//    机制：普通做市币的「同块钱包成对买入」是正常做市节奏；但成交记录里出现「原数买回原数卖回」——买进的
//    筹码到币之后又被原数卖回、同一 token 量在不同钱包间配对搬运——且卖单中这样的「原数卖回」占了六成以上、
//    跨地址同额配对还有 ≥2 笔时，这个买点上的成交结构是对倒刷量伪造的（真实散户参与少）。「买入前卖单已经
//    过半都是原数卖回」是作弊团伙在派发/刷量的前台可见痕迹。
//    案源（live b2f2c713 票 0xaa6a…7777，PT173/FP85 买入）：fire 帧（票龄 16.7s）10 笔卖单中 6 笔原数卖回
//    （4 笔同钱包原数往返平仓 + 2 笔跨地址同额配对：0x3c1892b9 卖 19,771,045.042918034 = 0x499d8e56 买同量、
//    0xf5a2f7c4 卖 28,053,520.62576608 = 0xf5bdecae 买同量）→ 原数卖回占比 60.00%、跨地址同额配对 2 笔 →
//    命中。全窗口 35 个买入钱包 43 秒内原数卖回（31 个同地址+2 对跨地址配对）、全组净亏 0.136 BNB（刷量成本）；
//    买入 25 秒后做市币止损 −44.6%。同钱包往返钱包占比 4/29=13.79%（观察键 exactRoundTripWalletSharePct）。
//    静态依据（w48 三窗 a0492195/7cf6f6ec/9715271e，PT174/FP85 同代码基线，普通做市币已成交 112 回合）：
//      命中 13 回合（w1 6 / w2 4 / w3 3）1 胜（7.7%）Σ −0.4640 B / ROI −17.8%；留集 99 回合 23.2% 胜 Σ +1.367 B / ROI +6.9%。
//      share>=60 收紧（10 回合 0 胜 Σ −0.4947 B / ROI −24.7%；w1 −25.8% vs −10.4% / w2 −29.8% vs +5.8% /
//      w3 −16.9% vs +43.8%，三窗逐窗命中 ROI 均低于留集）——本案 line 取 share>=60 ∧ cross>=2。
//      早买待确认（mm_early_confirm）早买帧命中 2 回合 0 胜（n=2 小样本）→ 仅普通做市币 policy factorCheckArmActivate
//      激活，且确认帧补门跳过（CONFIRM_GATE_SKIP_ARM_CODES）；键缺席/非有限数 → fail-open 不命中。
//    显式激活臂（ACTIVATION_ONLY）末位，不进常规臂链，仅 policy factorCheckArmActivate 激活才拦；触发帧当场拒、不推迟。
const MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT = 85;
const MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS = 2;
function armMmExactRoundtrip(tf) {
    const f = tf || {};
    const share = f.exactRoundTripSellSharePct;
    const cross = f.crossWalletExactSellCount;
    const walletShare = f.exactRoundTripWalletSharePct;
    const hasShare = typeof share === 'number' && Number.isFinite(share);
    const hasCross = typeof cross === 'number' && Number.isFinite(cross);
    const hasWalletShare = typeof walletShare === 'number' && Number.isFinite(walletShare);
    return {
        hit: hasShare && hasCross
            && share >= MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT
            && cross >= MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS,
        sellSharePct: hasShare ? share : null,
        crossSellCount: hasCross ? cross : null,
        walletSharePct: hasWalletShare ? walletShare : null,
    };
}
// ── T329 做市买点帧门·单块大买单拉盘臂 mm_big_block_buy（FP89 / PT178，2026-12-16 用户看 T328 研究「MIEMIE」案后
//    裁定「落 maxBlockBuyBnb>=1.3 这个门」；2026-12-18 T381 阈值 1.3→1.35，用户看 t380-w0 豹发 0xf8a022f5…7777
//    早期 P26 被本臂（创建块 1.3139≥1.3）连拒后裁定「maxBlockBuyBnb >= 1.3 阈值放宽一点」）──
//    判据 = FA 键 maxBlockBuyBnb >= 2.6（A1 K5 FP181：1.35→2.6；单个区块内买入总额的全史最大值，BNB；T381 前为 1.3）：一个块里的（同块/一笔）大买单把
//    价格顶上去、买点接在拉盘块顶部。既有 mm_giant_buy_block（>=3B 极端形态，T313 续七）与 mm_burst_then_dry
//    （>=1.41B ∧ postPeakLiqPct<15，T313 续二十七）都漏掉 1.3~1.41 区间。T328 跨窗研究（w48 三窗 112 回合 +
//    old4 143 回合 + pt155 125 回合，as-of fire tick，6 条单测零 DB 核过）：
//      · w48：21 回合 2 胜 Σ−0.900 B（三窗全负；剔现行 T325/T326 两臂后 15 回合 1 胜 −0.713 B）
//      · old4：21 回合 5 胜 Σ−0.313 B；pt155：28 回合 9 胜 Σ−0.283 B；1.4~1.5 三套 0 胜、1.3~1.35 三套全负
//    案源 MIEMIE 0x347076e4…7777（89d54bc2 回测，w48-1）：t+21s 块 139278142 买 1.3283 B（0x3aea946d 0.7343 +
//    0x34952e57 / 0x84719221 等额 0.2970×2）把价从 1.25e-8 顶到 1.63e-8，2 秒后 fire +168.25%、13 秒后 −55.3%；
//    原 12 条做市臂全部擦肩（1.3283 < 1.41 且 postPeakLiqPct 27.51 > 15）。
//    ⚠旧窗 1.3684 雪球自拉 +0.314 B 为已知误伤代价（见 T313 续三十六）；1.25~1.3 旧窗为正（线值敏感）。
//    mm_early_confirm 早买帧命中 14 回合 8 胜 Σ+0.112 B（方向不一致）→ 仅普通做市币 policy 激活，且确认帧补门跳过
//    （CONFIRM_GATE_SKIP_ARM_CODES）；键缺席 / 非有限数 → fail-open 不命中。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES）末位，不进常规臂链，仅 policy factorCheckArmActivate 激活才拦；触发帧当场拒、不推迟。
const MM_BIG_BLOCK_BUY_MIN_BNB = 2.6;
function armMmBigBlockBuy(tf) {
    const f = tf || {};
    const mb = f.maxBlockBuyBnb;
    if (typeof mb !== 'number' || !Number.isFinite(mb)) return { hit: false, maxBlockBuyBnb: null };
    return { hit: mb >= MM_BIG_BLOCK_BUY_MIN_BNB, maxBlockBuyBnb: mb };
}
// ── T317 续七 高点站住臂两条显式激活因子门臂（FP84 / PT172，2026-12-15 用户 review 高点站住臂最差 16 张票
//    点名 3 张：DOOM 长期没脱离下跌 / SIGIL 早期上涨后流动性缩水 / Qin 中间出现太久断档 → 用户
//    「我的建议是 postPeakLiqPct <= 8 ∧ ath >= 100 ∧ 近60s 笔数 <= 25；断档可以先砍一刀 ≥300s」（T317 续七原话；近60s 笔数上界后于 P-20261222-0400-hhr-peak-dry-rel15 放宽为 <=15）
//    「按显式激活因子门臂把 A 和 B（≥300s）落盘」）──
//   ① high_hold_peak_dry「点位形态·冲高后流动性缩水」：
//     postPeakLiqPct <= 8 ∧ athVsLaunchPct >= 100 ∧ relTrades60s <= 15 → 拒（P-20261222-0400-hhr-peak-dry-rel15：relTrades60s 上界 25→15，只拦近60s≤15笔的超稀疏票）。
//     机制：历史最高较首可靠价已涨超 100%（曾经冲高）∧ 峰值那一秒之后的流动性只剩峰值秒的 8% 以下
//     （最大的一波过去之后每秒成交额中位数只剩个位数百分比）∧ 近 60 秒可靠成交笔数 ≤15（现在也稀了）——
//     早期上涨后流动性缩水、买点还挂在中高位，没有买盘接力。三键均为 FA 因子表透传（零取数）：
//     postPeakLiqPct 既有（T315 续七、首 600s 口径）、athVsLaunchPct 既有（T213）、relTrades60s 本案新增。
//     静态依据（高点站住臂四对象首回合 526 票·去重；基线 526 票 胜率 40.7% / ROI +8.4%）：命中 114 票
//     胜率 37.7% / ROI +1.4% → 留 412 票 胜率 41.5%（+0.8pt）/ ROI +10.3%（+1.9pt）；逐窗留集
//     gd 85.7% / +102.7%、w2 44.6% / +7.7%、w3 41.7% / +12.5%、w4 35.0% / +0.4%；
//     ⚠ postPeakLiqPct 引擎口径只累计首 600s、扫描为买前全史秒表（age≤600 的 368 票上留集 42.6% / +9.3%
//     同向，age>600 的 158 票以引擎重放为准）。键缺席 / 非有限数（postPeakLiqPct null=峰值就在此刻）→ fail-open 不命中。
//   ② high_hold_long_gap「流动性·买前长断档」：
//     maxTickGapSec >= 300 ∧ secSinceLastLongTickGap < 600 → 拒（全史最长 tick 静默 ≥5 分钟〔既有 FA 键 T280c〕
//     ∧ 最近一次 ≥300s 长断档结束〔恢复首笔 tick〕距买点不足 10 分钟＝活跃度尚未恢复；T392 恢复期豁免：
//     买入前交易活跃度已恢复 ≥10 分钟〔期间未再出现 ≥300s 断档〕→ 不拦——早期建币阶段的断档不追着罚）。
//     静态依据（同池）：命中 69 票 胜率 34.8% / ROI +10.5%（含 11 张金狗成员 ROI +80.9%）→ 留 457 票
//     胜率 41.6%（+0.9pt）/ ROI +8.0%（−0.3pt）——胜率改善、ROI 微降（用户知情并指定先砍 ≥300s）。
//     键缺席 / 非有限数 → fail-open 不命中。
//   两臂均显式激活臂（ACTIVATION_ONLY_ARM_CODES）：恒算展示、不进常规臂链，仅 policy
//   factorCheckArmActivate 列出才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟
//   （触发层非单调键会引发买点推迟——不得写进触发层条件）。
const HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT = 8;
const HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT = 100;
const HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S = 15; // P-20261222-0400-hhr-peak-dry-rel15：25→15（只拦近60s≤15笔超稀疏票；postPeakLiqPct<=8 ∧ athVsLaunchPct>=100 不变）
const HIGH_HOLD_LONG_GAP_MIN_SEC = 300;
// T392 恢复期豁免线（用户 2026-12-18 选定 600s）：最近一次 ≥300s 断档结束距买点 <600s 才视为尚未恢复；≥600s 不拦。
const HIGH_HOLD_LONG_GAP_RECOVERY_SEC = 600;
function armHighHoldPeakDry(tf) {
    const f = tf || {};
    const ppl = f.postPeakLiqPct;
    const ath = f.athVsLaunchPct;
    const n60 = f.relTrades60s;
    const hasPpl = typeof ppl === 'number' && Number.isFinite(ppl);
    const hasAth = typeof ath === 'number' && Number.isFinite(ath);
    const hasN60 = typeof n60 === 'number' && Number.isFinite(n60);
    return {
        hit: hasPpl && hasAth && hasN60
            && ppl <= HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT
            && ath >= HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT
            && n60 <= HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S,
        postPeakLiqPct: hasPpl ? ppl : null,
        athVsLaunchPct: hasAth ? ath : null,
        relTrades60s: hasN60 ? n60 : null,
    };
}
function armHighHoldLongGap(tf) {
    const f = tf || {};
    const g = f.maxTickGapSec;
    const has = typeof g === 'number' && Number.isFinite(g);
    const rec = f.secSinceLastLongTickGap;
    const hasRec = typeof rec === 'number' && Number.isFinite(rec);
    return {
        hit: has && g >= HIGH_HOLD_LONG_GAP_MIN_SEC && hasRec && rec < HIGH_HOLD_LONG_GAP_RECOVERY_SEC,
        maxTickGapSec: has ? g : null,
        secSinceLastLongTickGap: hasRec ? rec : null,
    };
}

// ── T405 高点站住臂·交易途中 90 秒空窗门 high_hold_gap90（FP134 / PT266，2026-12-19 用户
//    「落 前期=空窗前累计交易≤20 笔，高热=famous≥1.0 的 90 秒空窗门」）──
//   判据：maxTickGapAfter20TradesSec > 90 ∧ famousLifetimeBuyBnb < 1.0 → 拒。
//   机制：空窗开始前累计交易 >20 笔后仍出现 >90s 无成交空窗＝交易途中流动性断档，买点可能随机形成；
//   前 20 笔内的空窗（前期薄盘）由 FA 新键口径直接排除，famous 累计买入 ≥1.0（高热票）在臂内豁免。
//   T400 五窗 147 回合静态：命中 37 回合 胜率 45.9% / ROI −0.55%；保留 110 回合 胜率 55.5% / ROI +28.03%
//   （基线 147 / 53.1% / +20.84%）；示例 🧲 0x402d…（空窗前 3 笔，前期豁免）与 ALM 0xe3ca…（famous 2.44/6 笔，高热豁免）均保留。
//   键缺席 / 非有限数 → fail-open 不命中。显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、
//   不进常规臂链，仅 policy factorCheckArmActivate 列出才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟。
const HIGH_HOLD_GAP90_MIN_SEC = 90;
const HIGH_HOLD_GAP90_EARLY_TRADES = 20;
const HIGH_HOLD_GAP90_FAMOUS_MIN = 1.0;
function armHighHoldGap90(tf) {
    const f = tf || {};
    const g = f.maxTickGapAfter20TradesSec;
    const hasG = typeof g === 'number' && Number.isFinite(g);
    const fam = f.famousLifetimeBuyBnb;
    const hasFam = typeof fam === 'number' && Number.isFinite(fam);
    return {
        hit: hasG && hasFam && g > HIGH_HOLD_GAP90_MIN_SEC && fam < HIGH_HOLD_GAP90_FAMOUS_MIN,
        maxTickGapAfter20TradesSec: hasG ? g : null,
        famousLifetimeBuyBnb: hasFam ? fam : null,
    };
}

// ── T415 高点站住臂·首笔高市值回落门 high_hold_launch_mcap_dump（FP136 / PT270，2026-12-19 用户
//    「先把这个给控一下 http://localhost:3010/token-ticks?token=0x5a450496…7777 从特别高的市值下来就不要买了」）──
//   判据：首笔成交价折算市值 launchMarketCapBnb = marketCap × firstPrice / currentPrice > 25 BNB
//   ∧ earlyReturn < 0（当前价低于首笔成交价）→ 拒。
//   机制：首笔成交价折算市值已超过 high_hold_retail 市值上限 25 BNB（首笔高开/高市值开盘）且现价已跌破
//   首笔成交价＝从特别高的市值一路回落；不是「拉升后长时间站住」的高点站住票（区别于先涨到高市值再回落的
//   形态；LABUBU w1 首笔折算市值 38.05 BNB、earlyReturn −45.69%、买点市值 20.67 BNB）。任一键缺席/非有限数
//   → fail-open 不命中。显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，仅 policy
//   factorCheckArmActivate 列出才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟。
const HIGH_HOLD_HIGH_LAUNCH_MIN_MCAP_BNB = 25;
const HIGH_HOLD_HIGH_LAUNCH_MAX_EARLY_RETURN_PCT = 0;
function armHighHoldLaunchMcapDump(tf) {
    const f = tf || {};
    const mc = f.marketCap;
    const fp = f.firstPrice;
    const cp = f.currentPrice;
    const er = f.earlyReturn;
    const hasMc = typeof mc === 'number' && Number.isFinite(mc) && mc > 0;
    const hasFp = typeof fp === 'number' && Number.isFinite(fp) && fp > 0;
    const hasCp = typeof cp === 'number' && Number.isFinite(cp) && cp > 0;
    const hasEr = typeof er === 'number' && Number.isFinite(er);
    const launchMcapBnb = (hasMc && hasFp && hasCp) ? (mc * fp / cp) : null;
    return {
        hit: launchMcapBnb !== null
            && launchMcapBnb > HIGH_HOLD_HIGH_LAUNCH_MIN_MCAP_BNB
            && hasEr && er < HIGH_HOLD_HIGH_LAUNCH_MAX_EARLY_RETURN_PCT,
        launchMarketCapBnb: launchMcapBnb,
        earlyReturn: hasEr ? er : null,
    };
}

// ── T317 续八 高点站住臂·60 秒涨幅倒 U 带臂（FP87 / PT176，2026-12-15 用户「我非常同意你的 60 秒涨幅倒 U 的策略
//    ……落 chg60Pct ∈ [0, 15]」）──
//   high_hold_60s_band：chg60Pct < 0 OR chg60Pct > 15 → 拒（只放行 60 秒涨幅在 [0,15] 的缓慢抬升）。
//   机制：已经站住一段时间的散户票最健康形状是缓慢抬升——60 秒内已急拉 >15%（追高）或仍在下跌 <0
//   （还没站稳）都不在该带上。键 chg60Pct 为既有 FA 键（T240 v6 长窗动量，fire 因子表透传零取数）。
//   静态依据（新测试 3 窗 w48-1/2/3 已执行 high_hold_retail 440 回合；三窗内 HHR 全部已过现有两条臂 +
//   触发层判据）：保留 127 回合 胜率 46% / 净额 +3.84 B / ROI +15.1%（逐窗 ROI 14.5% / 8.0% / 27.3%）vs
//   被拒 313 回合 胜率 29% / 净额 −1.31 B / ROI −2.1%；全策略回合口径 +6.87 B / ROI +4.0% → +8.18 B / +7.5%。
//   保留金狗回合 21 笔 +4.34 B（被拒金狗里有 喜羊羊/羊高/滚雪球/悟空/ALM 等大赢家——净额增量来自砍掉
//   非金狗亏损 255 回合 −4.79 B / ROI −9.4% → 保留非金狗 106 回合 −0.51 B / ROI −2.4%）。
//   A1 K5 FP181：带 [-10,45]（原 [0,15]）。
//   探索记录：均值回归曲线 MA60 斜率 priceMa60SlopePct（30 秒多个时点重建"保持"）单独几乎无区分度
//   （now>0 36% / +3.4% ≈ 全体 34% / +2.9%；30s 持续正 34% / −0.1%），叠加在 [0,15] 上多把保留侧净额砍半且
//   逐窗不稳 → 不另立斜率因子/臂；trendSlope 在 [0,15] 内切分亦无稳定增量。
//   键缺席 / 非有限数 → fail-open 不命中。显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，
//   仅 policy factorCheckArmActivate 列出才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟
//   （非单调带区间不得写进触发层条件——否则 >15 回落到波段内会推迟买点）。
const HIGH_HOLD_CHG60_MIN_PCT = -10;
const HIGH_HOLD_CHG60_MAX_PCT = 45;
function armHighHoldChg60Band(tf) {
    const f = tf || {};
    const v = f.chg60Pct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && (v < HIGH_HOLD_CHG60_MIN_PCT || v > HIGH_HOLD_CHG60_MAX_PCT), chg60Pct: has ? v : null };
}

// ── T317 续九 高点站住臂·近 180s 均价升水过高臂（FP90 / PT179，2026-12-16 用户「上涨后站住，也同样希望买入到一个
//    合适的价位，性价比够好，可以看一下，买入点距离最高点，或者平均价格的距离，我认为相对价格还是要低一些的」）──
//   high_hold_mean180_premium：priceVsMean180Pct > 25 → 拒（A1 K5 FP181：12→25；买点价较近 180 秒可靠成交均笔价的升水 >25%）。
//   机制：站在高位的票，买点若比近 180 秒的平均成交价还贵 25% 以上，等于在站住横盘之后的再脉冲顶端追进去
//   （与 T317 续八 chg60Pct 倒 U 带同源：急拉后买点赔率差）；买点在近 180s 均笔价附近或下方才是「相对便宜的站住」。
//   键 priceVsMean180Pct 为 FA 新键（T317 续九：_relPriceTrend 在 (now-180s, now] 可靠价简单均值 mean180 →
//   (currentPriceBnb/mean180−1)×100；与 relTrades180s 同窗，缺证据 null fail-closed）。
//   静态依据（as-of fire tick，仅 verified）：现行备选策略 3 窗 t323d-on-w48-1/2/3 high_hold_retail 已成交
//   128 回合（126 verified；总体 126 回合 胜率 46% / +4.608 B / ROI 18.3%）：命中 >12% 30 回合 胜率 33% /
//   −0.132 B / ROI −2.2%（w1 −0.359/13、w2 −0.172/10、w3 +0.399/7）→ 留 96 回合 胜率 50% / +4.740 B / ROI 24.7%；
//   稳健性对照 w48-1/2/3-cand（PT174/FP85，440 回合 / 426 verified）：命中 99 回合 胜率 31% / −0.519 B / −2.6%
//   （w1 −0.607/40、w2 −0.621/36、w3 +0.709/23）→ 留 327 回合 35% / +3.147 B / ROI 4.8%；
//   更紧线 >15%：cur 20 回合 30% / −0.521 B（−13.0%）｜cand 77 回合 30% / −1.021 B（−6.6%）。
//   对照否证：距全史最高点回撤（mcapFromPeakPct）贴顶 0~7.94% 是 cur 第二好桶（31 回合 44% / +1.334 B / ROI 20.8%），
//   不构成过滤；全史均价无区分度（各桶全正）——只有近 180s 均价升水是两数据集都负的桶。
//   键缺席 / 非有限数 → fail-open 不命中。显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，
//   仅 policy factorCheckArmActivate 列出才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟
//   （非单调键不得写进触发层条件——否则会推迟买点）。
const HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT = 25;
function armHighHoldMean180Premium(tf) {
    const f = tf || {};
    const v = f.priceVsMean180Pct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v > HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT, priceVsMean180Pct: has ? v : null };
}

// ── T334 做市买点帧门·首块急拉后买盘衰减臂 mm_first_block_pump_fade（FP91 / PT180，2026-12-16 用户看
//    实盘回测票 SHAmy 0xa85d7c8043364296f7713105cf0325e4f4dd7777「这个形态是明显有问题，第一个 block
//    上涨占比过大」→「或者结合 firstBlockRiseFromLaunchPct 跟首块后流动性衰减情况」→「好，落吧」）──
//    判据 = FA 新键 firstBlockRiseFromLaunchPct >= 50 ∧ firstBlockBuyAmountSharePct >= 25：
//      · firstBlockRiseFromLaunchPct = 第一个 block 末可靠价 ÷ 发布价锚 − 1 ×100（发布价锚与
//        currentVsLaunchPct 同源 floorLaunchPriceBnb(平台常量, 滚动最低可靠价) ?? 首可靠价）——
//        首块就把价格相对发布价拉起 ≥50%
//      · firstBlockBuyAmountSharePct = 首块（blockNumber === firstBlockNumber）买入 BNB 总额 ÷
//        截至买点总买入 BNB ×100——首块买入占截至买点全部买入 ≥25% = 首块之后买盘/流动性衰减
//    机制：首块急拉（相对发布价 ≥50%）且首块买盘占全部买盘 ≥25%——买点是靠第一块的脉冲撑起来的，
//    首块之后承接/买盘已经衰减（不是逐块持续的做市买盘）。案源 SHAmy（w48-2，market_maker_regular_pit）：
//    首块 4 笔买 1.2561 B 把价格从发布价 5.546e-9 拉到 1.0003e-8（+80.3%）、fire 1.3287e-8（+139.55%），
//    首块占发布价→fire 涨幅 57.5%、首块买额占截至 fire 总买额 38.2%；首块后每活跃块平均成交额仅首块的
//    28.9%、最后一块仅 1.6%，fire 15:22:48 买后 14 秒下跌止损 B 全清（−40.7%）。
//    静态依据（旧四窗 + 当前三窗去重 171 条普通做市币已成交回合，as-of fire tick；跨 12-05~12-15）：
//      fbL>=50 ∧ 首块买额占比>=25：18 回合 1 胜 Σ−0.7339 B / ROI −20.4%（当前三窗 5 回合 0 胜 −0.2370 B，
//      旧四窗 13 回合 1 胜 −0.4969 B；唯一赢家 周继平 +0.2079）；fbL>=45 ∧ 0.5 的旧键 3 秒口径 21 回合
//      4 胜 −0.7339 B（口径不同，不采用）；fbL>=70 ∧ 首块后块均成交额/首块<=50% 10 回合 0 胜 −0.5995 B。
//    仅普通做市币 policy 激活；mm_early_confirm 早买帧同形状为正向（当前早买 41 回合 18 胜 Σ+0.3875 B）
//    → 不激活且确认帧补门跳过（CONFIRM_GATE_SKIP_ARM_CODES）。键缺席/非有限数 → fail-open 不命中。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES）末位，不进常规臂链，仅 policy factorCheckArmActivate 激活才拦；
//    触发帧当场拒、不推迟。
const MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT = 50;
const MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT = 25;
function armMmFirstBlockPumpFade(tf) {
    const f = tf || {};
    const rise = f.firstBlockRiseFromLaunchPct;
    const share = f.firstBlockBuyAmountSharePct;
    const hasRise = typeof rise === 'number' && Number.isFinite(rise);
    const hasShare = typeof share === 'number' && Number.isFinite(share);
    return {
        hit: hasRise && hasShare
            && rise >= MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT
            && share >= MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT,
        firstBlockRiseFromLaunchPct: hasRise ? rise : null,
        firstBlockBuyAmountSharePct: hasShare ? share : null,
    };
}
// ── T335 做市买点帧门·famous 买前参与过重臂 mm_famous_heavy（FP92 / PT181，2026-12-16 用户「对做市币的判定方面，
//    能不能把 famous 买入块剔除掉」→ 两方向分析后裁定「好，落这个门吧」；FP112 / PT217 阈值 8→10，
//    2026-12-17 用户看爱丽丝 0x8ad43c0a…7777 famousBuySharePct=8.01 被拦后裁定「改高一点」；
//    2026-12-18 T381 阈值 10→12，用户看 t380-w0 豹发 0xf8a022f5…7777 早期 P26 被本臂（famousBuySharePct 15.29/12.5/11.83）
//    连拒后裁定「mm_famous_heavy 也试试能否放宽」）──
//    判据 = FA 既有键 famousBuySharePct >= 12（famous 名单钱包全史累计买入额 ÷ 全史总买入额 ×100；流量口径、
//    不随卖出回退；名单未加载/空/无命中 → 0 有证据零值；键缺席/非有限数 → fail-open 不命中）。
//    机制：famous 钱包在买点前已买入 ≥12% 的全史买入额 = famous 带来的跟单盘已经把买盘/流动性吃掉一大块；
//    这种「每块有交易 + 同块钱包成对买入」的做市形态大半是 famous 买入引发的跟单（不是做市者的控盘节奏），
//    买点之后接力买盘枯竭 → 回落。案源 赵财神 0x7e35ba90…7777（w48-2 market_maker_regular_pit）：famous
//    买入 4 笔 1.2029 B = 全史买入额 15.39%，其中 4 个 famous 买入块（3 个同块多钱包）把同块 ≥2 钱包块
//    BNB 占比推到 64.06（线 60）、剔除后 54.32 掉出做市判据；fire 21 秒后做市币止损 −51.56%。
//    静态依据（三窗 w48-1/2/3 = t333-arm-w48-*，1080 做市系信号 / 203 已成交回合（普通做市 72 + 早买确认 131），
//    fire 帧因子 + 回合 FIFO 盈亏，重放 1080/1080 与快照 14 键一致）：
//      · 普通做市帧：famousBuySharePct >= 8 命中 18 回合 22% 胜 Σ −0.185 B / ROI −5.1%；
//      · 早买确认帧：命中 24 回合 29% 胜 Σ −0.221 B / ROI −4.6%（三窗 −0.125 / −0.003 / −0.094）
//        → 早买确认 policy 同样激活；
//      · 合并 35 回合 26% 胜 Σ −0.4828 B / ROI −6.9%（误伤 9 回合 +0.534 B 集中波比 +0.220 / bla +0.119）；
//        留集 168 回合 43% 胜 Σ +6.058 B / ROI 18.0%（原 13.7%）。
//      · 市值分档：mc<13.4 命中 21 回合净 +0.028（打平）；mc>=13.4 命中 14 回合 7% 胜 −0.511 → 不设低市值
//        豁免（做市买点本身 marketCap 全部在 8.1~27 区间：min 9.55 / 中位 12.01，无 <8.1 样本）。
//      · 确认帧：早买成交后 3 秒内确认成普通做市币的 48 回合里 famousBuySharePct >= 7 命中 14 回合净 +0.087
//        （8 胜 6 负）方向相反——尤其 fire<7 但确认帧 >=7 的 6 回合 5 胜 1 负 +0.166
//        → 本臂在 CONFIRM_GATE_SKIP_ARM_CODES（确认帧补门跳过；否则确认帧补门会误伤正收益仓位）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES）末位，不进常规臂链，仅 policy factorCheckArmActivate 激活才拦；
//    触发帧当场拒、不推迟。
const MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT = 12;
function armMmFamousHeavy(tf) {
    const f = tf || {};
    const v = f.famousBuySharePct;
    if (typeof v !== 'number' || !Number.isFinite(v)) return { hit: false, sharePct: null };
    return { hit: v >= MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT, sharePct: v };
}

// ── T317 续十二 高点站住臂·买前机器钱包净买入过高臂 high_hold_machine_net_buy（FP93 / PT182，2026-12-16
//    用户看现行池 machineNetBuy180>=0.15 的 15 张信号页后裁定「好，落这个门吧」）──
//    ⚠ T345（FP99 / PT188，2026-12-16）已从 high_hold_retail policy.factorCheckArmActivate 移除（代码留档休眠、无现行激活方）：
//    machine-wallets.json 更新为当前 gmgn_wallet_profiles tags={arbitrager,sandwich_bot} 1558 址后，
//    machineNetBuy180 在 w48-1216 四窗 HHR 全池 121 票上全阈值域命中集净额恒为正（旧 0.149 线命中 31 票 +2.025B / +32.7%；
//    最低 t=0.42 仍 +0.118B）——旧 0.149 线只属于旧 609 址快照；不要再直接启用本臂，新机器参与口径须另立判据。
//    machineNetBuy180 >= 0.149 → 拒（历史口径：买前 180 秒机器钱包（v1 609 址快照；2026-12-16 起名单 v2 1558 址 arbitrager/sandwich_bot）
//    净买入额，买额为 + / 卖额为 −；机器护盘/吸筹的票，站住的不是散户真实认可）。
//    线值 0.149 = 0.15 线下留 GAS 余量（同 T226 0.09 / T169 0.79 纪律；CUR 0.1485 是赢家、0.1501 起为亏票）；
//    0.14~0.22 为平台。
//    静态依据（T317 续十一 扫描，w48 三窗现行池 t333-arm-w48-1/2/3 HHR 首买 100 票：基线 48% / +23.0% / +4.608 B）：
//    命中 18 票（7/6/5）胜率 17% / ROI −10.7% / −0.385 B（逐窗 w1 7 29% −7.3% −0.102、w2 6 17% −8.2% −0.099、
//    w3 5 0% −18.4% −0.184）→ 留 82 票 55% / ROI +30.4% / +4.993 B；跨池三窗全负：X9CTL 28 票 −10.6% −0.592 B、
//    X8BASE 121 票 −8.1% −1.960 B。键缺席 / 非有限数 → fail-open 不命中。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，仅 policy factorCheckArmActivate 列出
//    才拦（T345 起无现行激活方=休眠）；触发帧当场拒、不推迟。
const HIGH_HOLD_MACHINE_NET_BUY_MIN_BNB = 0.149;
function armHighHoldMachineNetBuy(tf) {
    const f = tf || {};
    const v = f.machineNetBuy180;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= HIGH_HOLD_MACHINE_NET_BUY_MIN_BNB, machineNetBuy180: has ? v : null };
}

// ── T344 高点站住臂·「空心的线」两条显式激活因子门臂（FP99 / PT188，2026-12-16 用户看 r1-all-w48-1 票
//    我羊你啊 0x42dd04f5…7777「线很单薄，交易额有点少，对于一个这么高市值的代币，这个活跃度撑不起来，
//    基本上就是庄自己玩了」→ 同窗 PUNCH 0xe3374e74…7777 也类似）──
//    案源 我羊你啊（flap，fire 2026-12-15T10:09:46.5Z @ 市值 22.9 BNB，0.2 BNB 买入 89 秒后跌停止损 −32.2%）：
//      0xf16e0e04…dc60 单钱包买 X 原数卖回 X（fire 前 495 笔里 247 笔=49.9%，138 买/109 卖，笔均 0.0037 BNB）；
//      fire 帧 exactRoundTripSellSharePct 90.05 / crossWalletExactSellCount 103（T326 原数卖回键），
//      actAvgTradeBnb 0.0062 vs marketAvgTradeBnb10m 0.061（10%），30s 成交 0.237 BNB=市值 1.0%、
//      60s 0.669=2.9%，前 30s 34 笔里 30 笔（88%）同钱包 15 买 15 卖。价格线靠 0.002 BNB 级微单原数往返撑着。
//    案源2 PUNCH 0xe3374e74…7777（同窗同型，fire 2026-12-14T19:49:39.5Z @ 市值 16.0 BNB，−32.2%）：
//      exactRoundTripSellSharePct 83.33 / crossWalletExactSellCount 2 / actAvgTradeBnb 0.0147 vs 全市场 0.124（12%）、
//      30s 成交 0.372=2.3% —— 无单钱包高频对倒（最多单钱包 7 笔）但同样「原数卖回 + 微单撑笔数」。
//    机制：不把「成交额低」单独立门（T317 续五/续九与四窗扫描已否证低活跃桶=亏桶）；
//      臂 A high_hold_thin_roundtrip：卖单原数卖回占比 >=60% ∧ 跨地址同额配对 >=2 笔（T326 同线）
//        ∧ 笔均成交额 <= 全市场 10 分钟笔均的 10%（A1 K5 FP181：0.3→0.1；微单把笔数刷起来、金额撑不起线）；
//      臂 B high_hold_thin_turnover：市值 >=12 BNB ∧ 近 60 秒成交额 / 市值 < 3%（换手撑不起市值空心）。
//      两臂均读 fire 因子表既有键（零新增 FA 键）；键缺席 / 非有限数 / 分母非正 → fail-open 不命中。
//    静态依据（四窗 1216 基线 HHR 已成交 101 回合，pnl +5.80 B / ROI 28.7%；只定方向，须引擎 A/B）：
//      A 命中 10 回合 2 胜 Σ−0.1686 B / ROI −8.4%（w1 8 −0.179 / w2 2 +0.010；含 我羊你啊 −0.0644、PUNCH −0.0644、
//        除夕夜不打羊 −0.0445、羊装整定 −0.0449、羊气 −0.0382；赢家 羊毛 +0.1135、超级病毒 +0.0375）；
//      B 命中 14 回合 5 胜 Σ−0.2423 B / ROI −8.7%（w1 −0.132 / w2 −0.135 / w3 +0.002 / w4 +0.022；阈值脆，<4% 被 w3 拉正）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，仅 policy factorCheckArmActivate 列出
//    才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟。
const HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT = 60;
const HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS = 2;
const HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO = 0.1;
function armHighHoldThinRoundtrip(tf) {
    const f = tf || {};
    const share = f.exactRoundTripSellSharePct;
    const cross = f.crossWalletExactSellCount;
    const avg = f.actAvgTradeBnb;
    const mktAvg = f.marketAvgTradeBnb10m;
    const hasShare = typeof share === 'number' && Number.isFinite(share);
    const hasCross = typeof cross === 'number' && Number.isFinite(cross);
    const hasAvg = typeof avg === 'number' && Number.isFinite(avg);
    const hasMktAvg = typeof mktAvg === 'number' && Number.isFinite(mktAvg) && mktAvg > 0;
    const ratio = hasAvg && hasMktAvg ? avg / mktAvg : null;
    return {
        hit: hasShare && hasCross && ratio !== null
            && share >= HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT
            && cross >= HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS
            && ratio <= HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO,
        sellSharePct: hasShare ? share : null,
        crossSellCount: hasCross ? cross : null,
        avgTradeRatio: ratio,
    };
}
const HIGH_HOLD_THIN_TURNOVER_MIN_MCAP_BNB = 12;
const HIGH_HOLD_THIN_TURNOVER_MAX_60S_RATIO = 0.03;
function armHighHoldThinTurnover(tf) {
    const f = tf || {};
    const mc = f.marketCap;
    const vol60 = f.actTotalBnb60s;
    const hasMc = typeof mc === 'number' && Number.isFinite(mc);
    const hasVol = typeof vol60 === 'number' && Number.isFinite(vol60);
    const ratio = hasMc && hasVol && mc > 0 ? vol60 / mc : null;
    return {
        hit: hasMc && hasVol && ratio !== null
            && mc >= HIGH_HOLD_THIN_TURNOVER_MIN_MCAP_BNB
            && ratio < HIGH_HOLD_THIN_TURNOVER_MAX_60S_RATIO,
        marketCap: hasMc ? mc : null,
        actTotalBnb60s: hasVol ? vol60 : null,
        turnover60Ratio: ratio,
    };
}

// ── T348 高点站住臂·买前1分钟均价深跌反抽臂 high_hold_ma60_deep_fall（FP100 / PT190，2026-12-16 用户「priceMa60SlopePct 这个可以搞，道理说得通」）──
//    判据 = priceMa60SlopePct < -15（近 60s 均笔价 vs 前 60s 均笔价涨跌 %——买点前 1 分钟均价较前 1 分钟
//    已跌超 15%：整体价格仍在深跌；触发条件 chg5Pct >= 0 / anchorTickIsBuy == 1 只保证近 5 秒刚出现反弹，
//    深跌 1 分钟后的反抽不是「站住」，而是下跌途中的反刀/接刀）。
//    priceMa60SlopePct 定义见 FA _priceMaSlopeOf：(近 60s 可靠成交价均值 / 前 60s 均值 - 1)×100（两位小数）；
//    未满 120s / 缺可靠价 = null → fail-open 不命中。
//    静态依据（T346，NEW4=t345-verify-w48-1/2/3/4 PT188/FP99+主包 v134 HHR 98 票；只定方向，须引擎 A/B）：
//      命中 12 票 17% Σ−0.345 B / ROI −14.4%（w1 3票 0% −0.135 / w2 4票 0% −0.160 / w3 4票 25% −0.081 /
//      w4 1票 +15.5% +0.031；w1-w3 11票 9% ROI −17.1% −0.376 B），留集 86 票 58% +35.4% +6.091 B；
//      OLD4 5票 40% −14.0% −0.140 B、T344ARM 同、MACHCTL 12票同 NEW4；阈值悬崖：-14 时 w3 翻正
//      （ALM +0.201）、-11 整池转正；-15 落点在 -16.27 与 -14.76 的数值空档内。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，仅 policy factorCheckArmActivate 列出
//    才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟。
const HIGH_HOLD_MA60_DEEP_FALL_PCT = -15;
function armHighHoldMa60DeepFall(tf) {
    const f = tf || {};
    const v = f.priceMa60SlopePct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v < HIGH_HOLD_MA60_DEEP_FALL_PCT, priceMa60SlopePct: has ? v : null };
}

// ── T349 高点站住臂·高市值贴近峰顶臂 high_hold_near_peak_high_cap（FP101 / PT191，2026-12-16 用户看 QBIT 0x470c…7777 信号页
//    「感觉点位比较糟糕，基本上就是高点接盘（最高市值不低，且买入市值也不低，距离最高市值也不远）」→「marketCap >= 20 ∧
//    mcapFromPeakPct <= 20 我觉得可以落，不太符合这个臂的理念，如果没有性价比，不行呐」）──
//    判据 = marketCap >= 25 ∧ mcapFromPeakPct <= 20（A1 K5 FP181：市值线 20→25；当前市值 ≥25 BNB ∧ 当前价距全史最高价回撤 ≤20%：
//    高市值贴着历史峰顶买——正是「高点接盘」、已经涨了很多再买没有性价比，不符合「高点站住」的「站住后以合适价位进」理念）。
//    两键均为 FA 既有键（fire 因子表透传，零新增键 / 零新增取数）；任一缺失 / 非有限数 → fail-open 不命中。
//    静态依据（NEW4=t345-verify-w48-1/2/3/4 MT188/FP99 HHR 98 票，票级 FIFO）：命中 3 票 0 胜 Σ−0.134 B / ROI −22.3%
//    （QBIT −0.0756 / 尖叫羊 −0.0523 / CALYPSO −0.0061，全在 w3）；OLD4 3 票 0 胜 −0.192 B、T344ARM 2 票 0 胜 −0.128 B、
//    MACHCTL 4 票 0 胜 −0.198 B（同批票 + 我羊你啊）；留集 95 票 52 胜 55% +5.880 B / ROI +31.0%。
//    ⚠阈值悬崖（仅 4 张票的同批样本，只定方向须引擎 A/B）：marketCap 线放到 18 纳入 BCASH（19.5/peakOff 15.4/+0.316 B）
//    等即翻正；peakOff 线放到 30 纳入 暴力雪球（24.5/29.4/+0.272 B）即翻正。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，仅 policy factorCheckArmActivate 列出
//    才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟。
const HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB = 25;
const HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT = 20;
function armHighHoldNearPeakHighCap(tf) {
    const f = tf || {};
    const mc = f.marketCap;
    const po = f.mcapFromPeakPct;
    const hasMc = typeof mc === 'number' && Number.isFinite(mc);
    const hasPo = typeof po === 'number' && Number.isFinite(po);
    return {
        hit: hasMc && hasPo
            && mc >= HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB
            && po <= HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT,
        marketCap: hasMc ? mc : null,
        mcapFromPeakPct: hasPo ? po : null,
    };
}

// ── T350 高点站住臂·峰后持币人数净减少臂 high_hold_holder_shrink（FP102 / PT192，2026-12-16 用户「还有一个角度可能可以优化
//    这个买入臂，就是持有者的趋势，你看一下」→ 三只示例票峰后持币地址数 75→70 / 45→40 / 99→84 净减少，而右尾赢家
//    HEARTBEAT +1 / 暴力雪球 +25 / MIND +11 / ALM −1 均未净减 →「好，搞吧」）──
//    判据 = (holdersNow − holdersAtHigh <= -5) OR (growthPct <= -10%)：买点时刻持币地址数较「历史最高价所在秒结束时」
//    净减少 ≥5 个钱包、或降幅 ≥10% → 拒。「高点站住」的成立前提是站住之后有人留下来；峰值后持币地址数不增反缩
//    = 前期持币者在派发、峰后新进散户补不满（高位站不住/没有足够用户接）。
//    原料 = 门层快照全史 ticks（与 prior_buyers_gone 同一份门层内存取数，零 FA 新键 / 零 DB 读）：钱包=sender‖trader、
//    只计非尘 tick（bnb >= 0.001，与 FA 尘门同值）、net 持仓 >0 算一位持币者（增量维护、跨 0 ±1，与 FA holders 同口径）；
//    holdersAtHigh = 价格峰值所在秒（价格峰值 = 非尘 ∧ !outlier ∧ priceBnb>0 行的首个严格最大值；按 dt 秒桶取该秒全部
//    tick 结束后持币人数）、holdersNow = 快照末行的持币人数。
//    缺证据 fail-open 不拦截（方向宁漏不冒充）：快照满帽 capped / 无 tick / 无有效价 / 缺 dt / 非尘行缺 token 数或非正 /
//    钱包缺失 → reason 记明、hit=false。
//    静态依据（NEW4=t345-verify-w48-1/2/3/4 PT188/FP99 HHR 98 票，票级 FIFO；as-of fire tick 精确锚 = sinceLaunchTrades 第 N 笔）：
//      Δ<=-5 OR growth<=-10%：19 票 37% Σ−0.259 B / ROI −6.8%（w1 8 票 −8.0% / w2 5 票 −13.5% / w3 5 票 +1.8% /
//      w4 1 票 −6.9%）；三只案源 好豹 75→70(−5/−6.7%) / YANG 45→40(−5/−11.1%) / 旭羊集团 99→84(−15/−15.2%) 全命中；
//      ≥+100% 大赢家零误伤（HEARTBEAT 119→117 / 暴力雪球 72→97 / MIND 69→80 / ALM 52→51 均不命中）。
//      ⚠峰秒口径敏感：若按「峰值那一笔 tick」而非「峰值所在秒结束」计，STUPIDKID(+90.6%) 由 Δ−4 变 −6 进入命中集，
//      整臂净额收窄到 −0.09 B（仍负但显著变弱）——本案固定按秒桶口径（快照 dt 为整秒，价格峰值时刻同为秒粒度）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，仅 policy factorCheckArmActivate 列出
//    才拦（现行激活方=high_hold_retail）；触发帧当场拒、不推迟。
const HIGH_HOLD_HOLDER_SHRINK_DUST_BNB = 0.001;
const HIGH_HOLD_HOLDER_SHRINK_MIN_DELTA = -5;
const HIGH_HOLD_HOLDER_SHRINK_MIN_GROWTH_PCT = -10;

/**
 * 峰后持币人数变化统计（纯函数，门层快照 ticks 全史扫描；零 DB 零网络）。
 * @param {Object} snapshot 门层快照（ticks 链上真序；字段 side/bnb/tok/priceBnb/wallet/dt/outlier；capped 满帽标记）
 * @returns {{holdersAtHigh:number|null, holdersNow:number|null, delta:number|null, growthPct:number|null,
 *   peakDt:number|null, reason:string|null}}
 *   holdersAtHigh=历史最高价所在秒结束时的持币钱包数；holdersNow=快照末行持币钱包数；
 *   delta=holdersNow−holdersAtHigh；growthPct=delta/holdersAtHigh×100（两位小数）；
 *   reason=缺证据原因（null=统计可用）
 */
function holderShrinkStats(snapshot) {
  const empty = (reason) => ({ holdersAtHigh: null, holdersNow: null, delta: null, growthPct: null, peakDt: null, reason });
  if (!snapshot || !Array.isArray(snapshot.ticks)) return empty('no_ticks');
  if (snapshot.capped === true) return empty('capped');
  const ticks = snapshot.ticks;
  if (ticks.length === 0) return empty('no_ticks');
  const DUST = HIGH_HOLD_HOLDER_SHRINK_DUST_BNB;
  // 第一遍：定位价格峰值所在秒（只认非尘行；FA 只喂非尘 tick，峰值轨同口径）
  let maxPrice = 0;
  let peakDt = null;
  for (const t of ticks) {
    if (!t) continue;
    const bnb = Number(t.bnb);
    if (!(Number.isFinite(bnb) && bnb >= DUST)) continue;
    if (!Number.isFinite(t.dt)) return empty('dt_missing');
    const p = Number(t.priceBnb);
    if (t.outlier === true || !(Number.isFinite(p) && p > 0)) continue;
    if (p > maxPrice) {
      maxPrice = p;
      peakDt = t.dt;
    }
  }
  if (peakDt === null) return empty('no_price');
  // 第二遍：增量维护净持仓 >0 的钱包数（与 FA holderCount 同款，跨 0 ±1）
  const net = new Map();
  let count = 0;
  let holdersAtHigh = null;
  for (const t of ticks) {
    if (!t) continue;
    const bnb = Number(t.bnb);
    if (!(Number.isFinite(bnb) && bnb > 0)) continue;
    if (bnb < DUST) continue;
    const tk = Number(t.tok);
    if (!(Number.isFinite(tk) && tk > 0)) return empty('tok_missing');
    const rawW = t.wallet || t.se || t.tr;
    if (!rawW) return empty('wallet_missing');
    const w = String(rawW).toLowerCase();
    const prev = net.get(w) || 0;
    const cur = prev + (t.side === 'BUY' ? tk : -tk);
    net.set(w, cur);
    if (prev <= 0 && cur > 0) count++;
    else if (prev > 0 && cur <= 0) count--;
    if (t.dt <= peakDt) holdersAtHigh = count;
  }
  const holdersNow = count;
  if (holdersAtHigh === null) holdersAtHigh = 0;
  const delta = holdersNow - holdersAtHigh;
  const growthPct = holdersAtHigh > 0 ? parseFloat(((delta / holdersAtHigh) * 100).toFixed(2)) : null;
  return { holdersAtHigh, holdersNow, delta, growthPct, peakDt, reason: null };
}

/**
 * T350 高点站住臂·峰后持币人数净减少（FP102）：Δ <= -5 或 growthPct <= -10% → 拒；缺证据 fail-open 不命中。
 * @param {Object} snapshot 门层快照
 */
function armHighHoldHolderShrink(snapshot) {
  const st = holderShrinkStats(snapshot);
  const hit = st.reason === null && (
    st.delta <= HIGH_HOLD_HOLDER_SHRINK_MIN_DELTA
    || (st.growthPct !== null && st.growthPct <= HIGH_HOLD_HOLDER_SHRINK_MIN_GROWTH_PCT)
  );
  return { hit, ...st };
}

// ── T336 做市买点帧门·早买点历史最高涨幅过高臂 mm_early_high_ath（FP94 / PT183，2026-12-16 用户「好，先 A，继续推动吧」）──
//    判据 = FA 既有键 athVsFloorPct >= 200（A1 K5 FP181：150→200；历史最高可靠价 vs 发行地板锚涨幅 %——全史最高价较地板锚已涨 ≥200%）。
//    机制：早买判据本身允许 currentVsLaunchPct 在 80~200 的带内；历史最高价已经较发行地板涨过 150% = 早买点位
//    已经在历史高位（现价高位或曾冲高后回落，上方套牢盘/兑现压力大）——早买 3 秒期权的赔率差。
//    静态依据（T336 扫描，现行池 t317x12-arm-w48-1/2/3 mm_early_confirm 111 个已执行回合，基线 46% / ROI +11.0% / +2.451B）：
//      命中 22 回合（w1 9 / w2 7 / w3 6）胜率 36% / ROI −5.5% / −0.244B（逐窗 −2.6% / −7.2% / −8.0%）→
//      留 89 回合 48% / ROI +15.1% / +2.695B；旧池 T333 131 回合（含 famous_heavy 拦掉前的 20 个早买）命中 27 回合
//      33% / −4.8% / −0.258B（三窗全负）。阈值曲线：≥140 仅 −0.5%、≥150 跳到 −7.2%、≥153 −8.5%、≥160 −7.6%；
//      头部 6 张大赢家（WWMI/FIST/马上有¥/CHAINWORKS/周继平/小丑鼻子）全部不命中。
//    键缺席 / 非有限数 → fail-open 不命中。显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链，
//    仅 policy factorCheckArmActivate 列出才拦（现行激活方=mm_early_confirm 一个类型）；触发帧当场拒、不推迟。
const MM_EARLY_HIGH_ATH_MIN_PCT = 200;
function armMmEarlyHighAth(tf) {
    const f = tf || {};
    const v = f.athVsFloorPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_HIGH_ATH_MIN_PCT, athVsFloorPct: has ? v : null };
}

// ── T337 做市买点帧门·早买前原数卖回占比过低臂 mm_early_low_exact_sell（FP95 / PT184，2026-12-16 用户「先落 exactRoundTripSellSharePct < 20 试试吧。整个这些代币，总体上看起来作弊比例很高，但确实略有一些误伤」）──
//    判据 = FA 既有键 exactRoundTripSellSharePct < 20（卖单中「原数卖回」笔数占比 %：卖出 token 量与此前某笔买入
//    token 量精确相等=同钱包原数往返平仓 ∨ 跨地址同额配对；分母=全史卖单总笔数；null=尚无卖单/缺证据 → fail-open 不命中）。
//    机制：早买帧有卖单但原数卖回占比极低（<20%）——极少/没有原数卖回，缺乏原数接盘/做市对手盘痕迹、纯散卖出货；
//    与 T326 mm_exact_roundtrip（普通做市币：占比 >=60 ∧ 跨地址配对 >=2 拦）同键另一方向、仅早买帧校准。
//    静态依据（T336 扫描，现行池 t317x12-arm-w48-1/2/3 mm_early_confirm 111 个已执行回合，基线 46% / ROI +11.0% / +2.451B）：
//      命中 23 回合（w1 10 / w2 7 / w3 6；其中 22 回合值为 0、1 回合 16.67）胜率 30% / ROI −6.4% / −0.293B →
//      留 88 回合 50% / ROI +15.6% / +2.744B；旧池 T333 131 回合命中 29 回合 31% / −5.0% / −0.290B（三窗全负）。
//      小额卖单豁免检验（T336 复审）：按单笔卖 BNB <0.05/0.1/0.15/0.2 豁免或卖/买额比 <3~15% 豁免均使留集 ROI 下降
//      （15.59% → 15.32/14.49/13.30/12.26% / 11.95%~15.22%），被豁免票整体仍净亏 → 不做小额卖单豁免。
//    键缺席 / 非有限数 → fail-open 不命中。显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链，
//    仅 policy factorCheckArmActivate 列出才拦（现行激活方=mm_early_confirm 一个类型）；触发帧当场拒、不推迟。
const MM_EARLY_LOW_EXACT_SELL_MAX_PCT = 20;
function armMmEarlyLowExactSell(tf) {
    const f = tf || {};
    const v = f.exactRoundTripSellSharePct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v < MM_EARLY_LOW_EXACT_SELL_MAX_PCT, sellSharePct: has ? v : null };
}

// ── 2026-12-21 实验 Case 分析立门候选·早买前同钱包原数卖回离场臂 mm_early_same_wallet_roundtrip ──
// 案源：实盘实验 76853db3 小团子 0xb5a57b1a…7777（flap，PT289/FP148，2026-12-21 06:19:57Z 早买确认 P29 买 0.2B，
// 32.7s 后 −23.72% 止损）——开局三笔 0.22~0.30B 早期大买在 3~7s 原数卖回离场（2/3 卖单原数卖回、全部同钱包往返、
// 无跨钱包配对），剩 7×0.07 小额捆绑；11s 单笔 0.5958 大买触发早买，随后回落。
// 理念（用户）：小额多钱包捆绑不算大额、是低质量买入；大额按单笔/单钱包口径识别。本臂用既有 FA 键表达
// 「早期买家原数往返离场」：exactRoundTripSellSharePct >= 60 ∧ crossWalletExactSellCount === 0
// （主条件 = 多数卖单原数卖回；同机制证据门 = 无跨钱包同额配对 → 全是同钱包往返平仓，不是跨地址对倒刷量）。
// 五窗归档 loop-20261221-0635Z（PT289/FP148 audit，84 个已成交 mm_early_confirm 回合）静态：
//   命中 17 回合（w0 5/w1 4/w2 4/w3 1/w4 3；recent 9/18）：5 胜 29.4% / 净 +0.2169B / ROI 6.4%
//   vs 留集 67 回合 35 胜 52.2% / 净 +5.6709B / ROI 42.3%；ret300 代理胜率 17.6% vs 46.3%、
//   ret600 5.9% vs 29.9%；max600>=100 3/17 vs 28/67；baseline top5 净额 0 命中；
//   但命中组净额仍为正（含 5 张盈利票）且交易数 −20.2%，阈值 60 落在 50→66.67 之间（值分布 66.67/83.33/90/100）。
// 键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；
// 仅 policy factorCheckArmActivate 列出才拦（激活方默认无；A/B 处理臂=mm_early_confirm 末位）；触发帧当场拒、不推迟。
const MM_EARLY_SAME_WALLET_ROUNDTRIP_MIN_SELL_SHARE_PCT = 60;
const MM_EARLY_SAME_WALLET_ROUNDTRIP_MAX_CROSS_SELLS = 0;
function armMmEarlySameWalletRoundtrip(tf) {
    const f = tf || {};
    const share = f.exactRoundTripSellSharePct;
    const cross = f.crossWalletExactSellCount;
    const hasShare = typeof share === 'number' && Number.isFinite(share);
    const hasCross = typeof cross === 'number' && Number.isFinite(cross);
    return {
        hit: hasShare && hasCross
            && share >= MM_EARLY_SAME_WALLET_ROUNDTRIP_MIN_SELL_SHARE_PCT
            && cross >= 0
            && cross <= MM_EARLY_SAME_WALLET_ROUNDTRIP_MAX_CROSS_SELLS,
        sellSharePct: hasShare ? share : null,
        crossSellCount: hasCross ? cross : null,
    };
}

// ── 2026-12-21 实验 Case 立门候选·早买巨块买单臂 mm_early_huge_block_buy（FP151）──
// 案源：实盘实验 9dab9702 票 ViceCity 0x3c209418…7777（flap，PT290/FP149，2026-12-21 09:23:50.55Z P24
// mm_early_organic_momentum 买 0.2B）——买点前 1.6s block 140616317 买入 2.6247 B（4 钱包，其中单笔 1.98 B）
// 把价顶到 +241% launch 高位；fire 后 2s 见顶回落，profitLockExit fire 口径 −28.08%（实盘 −34.72%）。
// 用户看信号页「买入前有一个块非常大，明显是不对的——不是 1 个 BNB 出头，是 2.6 个，立一个 2 为阈值的门，
// 或者更高」。
// ⚠数据反证（先查现有臂未照搬）：直接把 regular 的 mm_big_block_buy（maxBlockBuyBnb>=1.35，当时阈值；A1 K5 FP181 后 2.6）加到 organic
//   五窗 120 回合命中 56/120、46.4% 胜 / +2.3198B / ROI +20.7% vs 留集 16.08%（拦了伤 −2.16pt）；mm_double_giant_block
//   / mm_recent_block_rise / mm_early_high_ath / mm_reg_act15s_overheated / mm_early_holders_crowded 命中组均净正；
//   regular 全臂拿过来 118/120 全拦（留集 ROI 9.05%）——早买 organic 帧上「大块」是开盘主升浪常态。
// 按用户裁定取「2 以上」且在数据空档 (2.3862, 2.6247) 内定线 2.42（避开类整数线）：
//   五窗静态（loop-20261221-1050Z PT292/FP150 五窗，120 个已成交 organic 回合，基线 41.7% 胜 / +4.3779B / ROI 18.24%）：
//   命中 4 回合（w0 1 / w1 3）：1 胜 25% / 净 +0.1046B / ROI 13.1%（ViceCity −0.0562 / APARTMENT −0.0619 /
//   Pampuh −0.0702 / 埃隆皇帝 +0.2929）→ 留集 116 回合 ROI 18.42%（Δ+0.18pt）；误伤 1 个大赢家（埃隆皇帝 +146.5%）；
//   ⚠命中组净额仍为正、样本仅 4 回合——须引擎 A/B 判定（对照=FP150/PT292，处理=本臂进 organic policy）。
// 判据 = FA 既有键 maxBlockBuyBnb >= 2.42（全史单区块买入总额最大值；键缺席 / 非有限数 fail-open；0=有证据零值）。
// 显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 policy factorCheckArmActivate 列出才拦
// （A/B 激活方=mm_early_organic_momentum 末位）；触发帧当场拒、不推迟。
const MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB = 2.42;
// 2026-12-21 T445 续·形态豁免（用户「这个币应该算强势做市币……如果要走 mm_early_organic_momentum 可以通过形态豁免
// （整体买入 block 基本都是大额的）」）：案源埃隆皇帝（w1，+146.5%，maxBlockBuyBnb=2.9264）全部 7 个买入块
// 0.754~2.926 BNB = 整体块块都是大额（blockLiquidityMedBnb=1.213 / blockLiquidityCv=0.612）→ 不应被巨块门拦；
// 对比：APARTMENT（2.7008 / med 1.482 / cv 0.673）同样整体大额放行；Pampuh（3.093 / 0.678 / 1.007）与
// ViceCity（2.6247 / 0.297 / 1.287）单块巨大但整体块额小/波动大 → 照拦。
// 阈值取两个数据空档内：med 空档 0.678~1.213 → 0.83；cv 空档 0.673~1.007 → 0.72（避开类整数线）。
// 豁免不成立（cv/med 任一缺席或非有限数）→ fail-closed 照常拦。
const MM_EARLY_HUGE_BLOCK_BUY_EXEMPT = Object.freeze({
    minBlockLiquidityMedBnb: 0.83,
    maxBlockLiquidityCv: 0.72,
});
function armMmEarlyHugeBlockBuy(tf) {
    const f = tf || {};
    const mb = f.maxBlockBuyBnb;
    if (typeof mb !== 'number' || !Number.isFinite(mb)) return { hit: false, maxBlockBuyBnb: null, exempt: false, exemptBy: null, blockLiquidityMedBnb: null, blockLiquidityCv: null };
    const med = f.blockLiquidityMedBnb;
    const cv = f.blockLiquidityCv;
    const hasMed = typeof med === 'number' && Number.isFinite(med);
    const hasCv = typeof cv === 'number' && Number.isFinite(cv);
    const huge = mb >= MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB;
    const exempt = huge && hasMed && hasCv
        && med >= MM_EARLY_HUGE_BLOCK_BUY_EXEMPT.minBlockLiquidityMedBnb
        && cv <= MM_EARLY_HUGE_BLOCK_BUY_EXEMPT.maxBlockLiquidityCv;
    return {
        hit: huge && !exempt,
        maxBlockBuyBnb: mb,
        exempt,
        exemptBy: exempt ? 'uniform_large_blocks' : null,
        blockLiquidityMedBnb: hasMed ? med : null,
        blockLiquidityCv: hasCv ? cv : null,
    };
}

// ── T446 做市买点帧门·小额多钱包买入块占比过高臂 mm_small_bundle_share_high（FP152；2026-12-21 用户看
//    T443-ctl 五窗（≥5 钱包口径）(80,100] 12 张信号页后裁定「把占比超过 6 成的全部干掉，可以豁免有大额
//    参与的票」；豁免口径选「单笔≥0.5 且 top1≤20%」）──
//    判据 = FA 新键 smallBundle5WalletBuyerSharePct > 60 ∧ 非豁免
//      豁免 = maxSingleBuyTickBnb >= 0.5 ∧ top1HolderCircPct <= 20（有大额参与：单笔大额买入 + 顶一持仓不高）。
//    「小买入块」= 同块买入钱包数 >= 5 ∧ 块内每钱包平均买入额（块买入 BNB ÷ 块钱包数）< 0.2 BNB；
//      smallBundle5WalletBuyerSharePct = 合格块内买过的钱包并集 ÷ 全史买入钱包数 ×100。
//    五窗静态（t443-ctl 五窗，8 类激活，319 已成交回合，其中 organic 120）：
//      全部类型 命中 26 回合（share>60 ∧ 非豁免）35% 胜 / ROI 16.3% / 净 +0.846B / 中位 −14% vs 留集 293 回合
//      52% 胜 / 35.3% / +20.66B；organic 命中 24 回合 33% 胜 / 15.9% / +0.763B vs 留集 96 回合 44% / 18.8% / +3.615B。
//      命中组净额仍为正（大孜然 +0.404 / SPACE SHEEP +0.453 系毕业卖退出、用户判定出内盘即砸到底不能参与；
//      剔除这两张后 organic 命中 22 回合 −0.094B / ROI −2.1%，全部 24 回合 −0.011B / −0.2%）；
//      豁免放回 11 回合（BURN×2 +0.700 / 马上有¥ +0.271 / BWBF +0.528 / alife +0.134 等）。
//    ⚠ 命中键缺席/非有限数 fail-open 不命中；share 有值而豁免键缺失 → 无法证明大额参与 → 不豁免（照拦）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 policy factorCheckArmActivate 激活才拦。
const MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT = 60;
const MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB = 0.5;
const MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT = 20;
function armMmSmallBundleShareHigh(tf) {
    const f = tf || {};
    const share = f.smallBundle5WalletBuyerSharePct;
    if (typeof share !== 'number' || !Number.isFinite(share)) {
        return { hit: false, sharePct: null, maxSingleBuyBnb: null, top1HolderCircPct: null, exempt: false };
    }
    const single = f.maxSingleBuyTickBnb;
    const top1 = f.top1HolderCircPct;
    const hasSingle = typeof single === 'number' && Number.isFinite(single);
    const hasTop1 = typeof top1 === 'number' && Number.isFinite(top1);
    const exempt = hasSingle && hasTop1
        && single >= MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB
        && top1 <= MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT;
    return {
        hit: share > MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT && !exempt,
        sharePct: share,
        maxSingleBuyBnb: hasSingle ? single : null,
        top1HolderCircPct: hasTop1 ? top1 : null,
        exempt,
    };
}

// ── T448 做市买点帧门·峰后流动性枯竭且峰后买单小额主导臂 mm_post_peak_small_buy_dominant（FP153；2026-12-21 用户看
//    实盘 59090132 票 躺 0xca58e3bb…7777「上涨到最高点后买入衰竭」→「除了 postPeakLiqPct 之外，也辨别一下高点之后
//    买入流动性的质量，小额买入/小额捆绑买入，在峰后占比如果很大，那么这个流动性根没有基本也一样了」→ 用户裁定
//    「给 C ∧ postPeakLiqPct < 27 立门」）──
//    判据 = postPeakLiqPct < 27 ∧ postPeakSmallBuyShareBnbPct >= 20 ∧ postPeakSmallBuyShareCntPct >= 70
//      （FA 新键：峰后买单金额/笔数占比；小单线=金额 < 0.08 BNB / 笔数 < 0.1 BNB；无峰后买单两份额键 null）。
//    机制：postPeakLiqPct 低=峰后整体成交已经冷；再叠加峰后买单以小额单为主（数量 >=70% 是小单、金额也至少占 20%）
//      = 即便还有买盘也全是散单凑量、没有像样承接，峰后流动性实质近乎枯竭。
//    五窗静态（loop-20261221-1050Z 五窗，做市六类 261 已成交回合，基线 胜 47.5% / ROI 33.0% / 净 +17.22）：
//      命中 9 回合（胜 4 / 44.4% / 净 +0.015 / ROI 0.8%，0 大赢家误伤）vs 保留 252 回合 47.6% / ROI 34.1%（+1.15pt），
//      逐窗 ΔROI +1.88/+1.40/+0.49/+1.08/+0.87（5/5 窗改善）；PL<35 放宽命中 13 回合（净 +0.24 / 只误伤 BURN +0.289 /
//      +1.26pt 5/5 窗）；案源 躺（postPeakLiqPct 16.66 / <0.08 金额占比 23.8% / <0.1 笔数占比 80%）命中。
//    任一键缺席 / null / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；
//    仅 policy factorCheckArmActivate 激活才拦（激活方=做市系六类型 + 停用 low_pit 同组）；触发帧当场拒、不推迟。
const MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT = 27;
const MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT = 20;
const MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT = 70;
function armMmPostPeakSmallBuyDominant(tf) {
    const f = tf || {};
    const pl = f.postPeakLiqPct;
    const sb = f.postPeakSmallBuyShareBnbPct;
    const sc = f.postPeakSmallBuyShareCntPct;
    const pb = f.postPeakBuyBnb;
    const hasPl = typeof pl === 'number' && Number.isFinite(pl);
    const hasSb = typeof sb === 'number' && Number.isFinite(sb);
    const hasSc = typeof sc === 'number' && Number.isFinite(sc);
    const hasPb = typeof pb === 'number' && Number.isFinite(pb);
    return {
        hit: hasPl && hasSb && hasSc
            && pl < MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT
            && sb >= MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT
            && sc >= MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT,
        postPeakLiqPct: hasPl ? pl : null,
        smallBuyShareBnbPct: hasSb ? sb : null,
        smallBuyShareCntPct: hasSc ? sc : null,
        postPeakBuyBnb: hasPb ? pb : null,
    };
}

// ── P-20261221-1450-early-pullback-opt-C1 early_pullback_hold_refined 因子优化·显式激活臂 epr_gmgn_crowd_high（FP156）──
//    判据 = gmgnUserPct >= 75（FA 既有键，fire 因子表透传零取数；仅 typeof number ∧ Number.isFinite 时比较，
//    null/undefined/NaN/Infinity/字符串一律 fail-open 不命中）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 early_pullback_hold_refined policy
//    factorCheckArmActivate 激活才拦（触发帧当场拒、不推迟）。
const EPR_GMGN_CROWD_HIGH_THRESHOLD = 75;
function armEprGmgnCrowdHigh(tf) {
    const f = tf || {};
    const v = f.gmgnUserPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= EPR_GMGN_CROWD_HIGH_THRESHOLD, gmgnUserPct: has ? v : null };
}

// ── P-20261221-2309-early-pullback-band early_pullback_hold_refined 价格区间（band140 下界 / ub240 上界）/ 显式激活臂 epr_launch_below_140 / epr_launch_above_240（FP160）──
//    判据 = currentVsLaunchPct < 140（低于首波成本区）/ currentVsLaunchPct > 240（首波过度透支）；
//    保留区间 [140,240] 含边界（139.99 hit / 140 pass / 240 pass / 240.01 hit）。
//    FA 既有键 currentVsLaunchPct（fire 因子表透传零取数；仅 typeof number ∧ Number.isFinite 时比较，
//    null/undefined/NaN/Infinity/字符串一律 fail-open 不命中）。
//    两条均为显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 early_pullback_hold_refined
//    policy factorCheckArmActivate 激活才拦（触发帧当场拒、不推迟）。
const EPR_LAUNCH_BELOW_140_THRESHOLD = 140;
const EPR_LAUNCH_ABOVE_240_THRESHOLD = 240;
function armEprLaunchBelow140(tf) {
    const f = tf || {};
    const v = f.currentVsLaunchPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v < EPR_LAUNCH_BELOW_140_THRESHOLD, currentVsLaunchPct: has ? v : null };
}
function armEprLaunchAbove240(tf) {
    const f = tf || {};
    const v = f.currentVsLaunchPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v > EPR_LAUNCH_ABOVE_240_THRESHOLD, currentVsLaunchPct: has ? v : null };
}

// ── P-20261222-0006-early-pullback-vol30 early_pullback_hold_refined 第 3 轮：显式激活臂 epr_lifetime_volume_high（FP158）──
//    判据 = lifetimeTradeVolumeBnb >= 30（买入前全史累计交易总额过高 → 拒；Boss 指定保留严格 < 30、无下限）。
//    FA 既有键 lifetimeTradeVolumeBnb（fire 因子表透传零取数；仅 typeof number ∧ Number.isFinite 时比较，
//    null/undefined/NaN/Infinity/字符串一律 fail-open 不命中）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 early_pullback_hold_refined
//    policy factorCheckArmActivate 激活才拦（触发帧当场拒、不推迟）。
const EPR_LIFETIME_VOLUME_HIGH_THRESHOLD = 30;
function armEprLifetimeVolumeHigh(tf) {
    const f = tf || {};
    const v = f.lifetimeTradeVolumeBnb;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= EPR_LIFETIME_VOLUME_HIGH_THRESHOLD, lifetimeTradeVolumeBnb: has ? v : null };
}

// ── P-20261222-0335-early-pullback-first-block-pump early_pullback_hold_refined 首块过大臂 epr_first_block_pump（FP161）──
//    判据 = firstBlockRiseFromLaunchPct >= 150（首块末可靠价较发行价涨幅 >=150% → 主升在单个 block 内完成、首块即透支
//    整波涨幅，不符合「强首波回落站住再启」的多块放量首波形态 → 拒）。
//    FA 既有键 firstBlockRiseFromLaunchPct（fire 因子表透传零取数；仅 typeof number ∧ Number.isFinite 时比较，
//    null/undefined/NaN/Infinity/字符串一律 fail-open 不命中）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 early_pullback_hold_refined
//    policy factorCheckArmActivate 激活才拦（触发帧当场拒、不推迟）。
const EPR_FIRST_BLOCK_PUMP_MIN_PCT = 150;
function armEprFirstBlockPump(tf) {
    const f = tf || {};
    const v = f.firstBlockRiseFromLaunchPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= EPR_FIRST_BLOCK_PUMP_MIN_PCT, firstBlockRiseFromLaunchPct: has ? v : null };
}


// ── P-20261222-0400-hhr-rise-conc 高点站住臂·上涨腿涨幅分散（多桶慢爬）high_hold_rise_concentration_low（FP164 / PT306）──
//    判据 = riseConcentrationEndPct <= HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT（50.1）——当前上涨腿内最大
//    10 秒桶涨幅 ÷ 整条上涨腿涨幅×100 <=50.1%＝涨幅分散在多桶（缓慢多波抬升），买点出现在慢爬末端/高位
//    横盘；多桶慢爬意味着逐桶追高的接力散户、缺少单波集中买盘，薄盘买力一停即回落。
//    FA 既有键 riseConcentrationEndPct（T290 涨幅聚焦度·终点切，fire 因子表透传零取数；仅 typeof number ∧
//    Number.isFinite 时比较，null/undefined/NaN/Infinity/字符串一律 fail-open 不命中；无上涨腿 / 腿幅 <7=null 不拦）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 high_hold_retail
//    policy factorCheckArmActivate 激活才拦（触发帧当场拒、不推迟）。
const HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT = 50.1;
function armHighHoldRiseConcentrationLow(tf) {
    const f = tf || {};
    const v = f.riseConcentrationEndPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT, riseConcentrationEndPct: has ? v : null };
}


// ── P-20261222-0400-hmct-sybil-thin high_momentum_cool_turnover 因子门·显式激活臂 hmct_sybil_cluster_thin（FP166）──
//    判据 = FA 既有键 sybilClusterHolderCircPct <= 7.5 ∧ 证据门 holdersExSybil < holders（协同大簇内钱包
//    合计正净持仓 ÷ 流通×100 过低 = 拉升无协同/内部资金承接、主要由散乱追涨买盘推起；随后买盘衰竭回落）。
//    证据门：FA 名单缺失/空集合时 sybilClusterHolderCircPct=0 且 holdersExSybil==holders（无任何簇钱包正净持仓），
//    必须不命中（fail-open 防全量误拦）；至少一个簇钱包正净持仓 → holdersExSybil < holders 证明名单已加载且有持筹证据。
//    任一键（sybilClusterHolderCircPct / holdersExSybil / holders）缺席、null、非有限数 → fail-open 不命中。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 high_momentum_cool_turnover policy
//    factorCheckArmActivate 显式列出激活才拦；触发帧当场拒、不推迟。
const HMCT_SYBIL_CLUSTER_THIN_MAX_PCT = 0;
function armHmctSybilClusterThin(tf) {
    const f = tf || {};
    const sy = f.sybilClusterHolderCircPct;
    const hes = f.holdersExSybil;
    const h = f.holders;
    const bv = f.buyVolumeBnbExSybil;
    const hasSy = typeof sy === 'number' && Number.isFinite(sy);
    const hasHes = typeof hes === 'number' && Number.isFinite(hes);
    const hasH = typeof h === 'number' && Number.isFinite(h);
    const hasBv = typeof bv === 'number' && Number.isFinite(bv);
    const clusterEvidence = (hasHes && hasH && hes < h) || (hasBv && bv > 0);
    const hit = hasSy && hasHes && hasH && sy <= HMCT_SYBIL_CLUSTER_THIN_MAX_PCT && clusterEvidence;
    return {
        hit,
        sybilClusterHolderCircPct: hasSy ? sy : null,
        holdersExSybil: hasHes ? hes : null,
        holders: hasH ? h : null,
    };
}


// ── P-20261222-0400-hmct-chg30-overheat high_momentum_cool_turnover 显式激活臂 hmct_chg30_overextended（FP167）──
//    判据 = chg30Pct >= 211.5（30 秒内（幼票不足 30s 时为自首可靠价起）涨幅 >=211.5% = 极短时间直线拉高、
//    买盘一次性透支 → 拒；阈值 211.5 落空档 (209.64, 213.09] 近中点，与扫描最优 213.09 逐票同掩码；
//    keep 最大 209.64 Hooke 为毕业大赢家必须保留）。
//    FA 既有键 chg30Pct（fire 因子表透传零取数；仅 typeof number ∧ Number.isFinite 时比较，
//    null/undefined/NaN/Infinity/字符串一律 fail-open 不命中）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；仅 high_momentum_cool_turnover
//    policy factorCheckArmActivate 激活才拦（触发帧当场拒、不推迟）。
const HMCT_CHG30_OVEREXTENDED_THRESHOLD = 211.5;
function armHmctChg30Overextended(tf) {
    const f = tf || {};
    const v = f.chg30Pct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= HMCT_CHG30_OVEREXTENDED_THRESHOLD, chg30Pct: has ? v : null };
}

// ── P-20261223-1340-organic-dev-selfbuy-high mm_early_organic_momentum 显式激活臂 organic_dev_selfbuy_high（FP176 / PT324）──
//    判据 = finite devSelfBuySupplyPct >= 7.5（创建交易内 dev 自买 >= 总供应 7.5% = 开盘即存在头顶大额抛压，
//    高点站住/做市拉盘阶段 dev 一旦派发散户与做市买盘无法承接；阈值 7.5 与 T304 既有 dev 未清仓线同源）。
//    FA 既有键 devSelfBuySupplyPct（fire 因子表透传零取数；缺键/null/非有限 fail-open 不命中）；
//    单因子单阈值、无 OR；门语义拒绝、触发帧当场拒。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 mm_early_organic_momentum policy factorCheckArmActivate 显式列出激活才拦。
const ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT = 7.5;
function armOrganicDevSelfbuyHigh(tf) {
    const f = tf || {};
    const v = f.devSelfBuySupplyPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT, devSelfBuySupplyPct: has ? v : null };
}

// ── P-20261224-1510-early-sellpoint-launch-bundle-cluster-dom（实验 Case JACKY，移植 Round0h 6ba4b596；FP184 / PT334）──
//    判据 = finite launchBundleClusterSharePct >= 27.6（出生窗（首 tick 起 90s）内尘线合格首买钱包数最多的同块首买簇
//    买入 BNB ÷ 出生窗总买入 BNB ×100；选块主键=尘线合格首买钱包数最多（并列→该块首买 BNB 合计大→块号小），
//    分子=该块合格钱包首买 BNB 合计，分母=窗内全部买入 tick BNB；高=早期买盘被单一同块首买簇独占、独立接盘方少 → 拒）。
//    机制：早盘首波由同一区块 ≥5 尘线钱包捆绑首买主导，首波随后同块派发；mm_early_sellpoint 的混合卖主块健康回踩
//    触发把它们误判成健康回调。触发判据已有 launchBundleClusterSharePct <= 40（>40 由触发层排除），本臂只收紧
//    27.6~40 区间。FA 既有键 launchBundleClusterSharePct（fire 因子表透传零取数；零新 FA 键）；单因子单阈值、无 OR；
//    键缺失/null/非有限数 fail-open 不命中；有证据零值 0 不命中。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 mm_early_sellpoint policy factorCheckArmActivate 显式列出激活才拦。
const MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT = 27.6;
function armMmEarlyLaunchBundleClusterDom(tf) {
    const f = tf || {};
    const v = f.launchBundleClusterSharePct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, launchBundleClusterSharePct: has ? v : null };
}

// ── P-20261224-0440Z-r2a quiet_hold_low_turnover 显式激活臂 quiet_hold_post_bigbuy_churn_high（FP183 / PT333）──
//    判据 = finite tradesPerSecSinceFirstBigBuy05 >= 0.33（首个 ≥0.5 BNB 大买单之后成交速率仍 ≥1/3 笔/秒≈每 3 秒 1 笔
//    =仍在持续换手/派发，不符合「安静站住·低换手」；mustKeep 最大值 LauncherVI=0.29 留 0.04 余量，MoonCoin=null fail-open）。
//    FA 既有键 tradesPerSecSinceFirstBigBuy05（fire 因子表透传零取数；无首笔大买单/null/缺键/非有限 fail-open 不命中）；
//    单因子单阈值、无 OR；门语义拒绝。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 quiet_hold_low_turnover policy factorCheckArmActivate 显式列出激活才拦。
const QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS = 0.33;
function armQuietHoldPostBigbuyChurnHigh(tf) {
    const f = tf || {};
    const v = f.tradesPerSecSinceFirstBigBuy05;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS, tradesPerSecSinceFirstBigBuy05: has ? v : null };
}

// ── P-20261224-0440Z-qhlt-filter-arms quiet_hold_low_turnover 显式激活臂 quiet_hold_mcap_low（FP182 / PT331；FP183 起 dormant）──
//    判据 = finite marketCap <= 15（安静低换手买点当前市值 <=15 BNB=死水微盘、盘口无深度，单笔卖单即可砸穿；
//    G1 判据只有 minMcap180s >= 10 下界；6 只 qhlt 金狗市值 16.13~23.70 不受误伤，阈值 15 有 1.13 BNB 安全边际）。
//    FA 既有键 marketCap（fire 因子表透传零取数；缺键/null/非有限 fail-open 不命中）；单因子单阈值、无 OR；门语义拒绝。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 quiet_hold_low_turnover policy factorCheckArmActivate 显式列出激活才拦。
const QUIET_HOLD_MCAP_LOW_MAX_BNB = 15;
function armQuietHoldMcapLow(tf) {
    const f = tf || {};
    const v = f.marketCap;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= QUIET_HOLD_MCAP_LOW_MAX_BNB, marketCap: has ? v : null };
}

// ── P-20261224-0440Z-qhlt-filter-arms quiet_hold_low_turnover 显式激活臂 quiet_hold_top2_concentrated（FP182 / PT331）──
//    判据 = finite top2HolderCircPct >= 20（前两大持币合计 >=20% 流通=派发悬顶/庄家止盈盘，任何小卖单都会击穿；
//    6 只 qhlt 金狗 top2 9.0~17.8 均 <20 保留，剔除组 wp 仅 -0.021B 净剔亏损）。
//    FA 既有键 top2HolderCircPct（fire 因子表透传零取数；缺键/null/非有限 fail-open 不命中）；单因子单阈值、无 OR；门语义拒绝。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 quiet_hold_low_turnover policy factorCheckArmActivate 显式列出激活才拦。
const QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT = 20;
function armQuietHoldTop2Concentrated(tf) {
    const f = tf || {};
    const v = f.top2HolderCircPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT, top2HolderCircPct: has ? v : null };
}

// ── P-20261224-0440Z-hhr-weak-rebound-low high_hold_retail 显式激活臂 hhr_weak_rebound_low（FP182 / PT331）──
//    判据 = finite reboundFromLow5sPct <= 7（买点前 5 秒自低点反弹 <=7%=买点仍贴近期低点/阴跌无承接=假站住；
//    HHR 语义=拉升后长时间站住，买点应已见承接反弹；我是羊 rebound 10.34 保留，阈值 7 落在 6~12 扫描平台一致空档）。
//    FA 既有键 reboundFromLow5sPct（fire 因子表透传零取数；无可靠价/null/缺键/非有限 fail-open 不命中）；
//    单因子单阈值、无 OR；门语义拒绝。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 high_hold_retail policy factorCheckArmActivate 显式列出激活才拦。
const HHR_WEAK_REBOUND_LOW_MAX_PCT = 7;
function armHhrWeakReboundLow(tf) {
    const f = tf || {};
    const v = f.reboundFromLow5sPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= HHR_WEAK_REBOUND_LOW_MAX_PCT, reboundFromLow5sPct: has ? v : null };
}

// ── P-20261224-0009Z-organic-max-block-buy-wallets-low mm_early_organic_momentum 显式激活臂 organic_max_block_buy_wallets_low（FP179 / PT327）──
//    判据 = finite maxBlockBuyWallets <= 4（全史单块买入钱包数峰值 <=4=从未出现 ≥5 钱包的单块群众买盘——「有机早买动量」依赖
//    自然买方扩散承接，单块买方广度始终不超 4 说明只是少数钱包/小团体对倒，后续无接力买盘）。
//    FA 既有键 maxBlockBuyWallets（fire 因子表透传零取数；无买入块=0 有证据零值被拒；缺键/null/非有限 fail-open 不命中）；
//    单因子单阈值、无 OR；门语义拒绝、触发帧当场拒。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 mm_early_organic_momentum policy factorCheckArmActivate 显式列出激活才拦。
const ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX = 4;
function armOrganicMaxBlockBuyWalletsLow(tf) {
    const f = tf || {};
    const v = f.maxBlockBuyWallets;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX, maxBlockBuyWallets: has ? v : null };
}

// ── P-20261224-0009Z-wp-combo-k（Combo K，FP180 / PT328）四臂 + HHR 净买比线收紧 ──
// confirm_age_stale：mm_early_confirm 早买待确认（触发下界 age>=4、成交后 3s 前提确认）；达到 ≥8s 仍未成像
//   普通做市币说明前 4s 未成做市形态，3s 确认窗大概率失败/买入实为慢爬高段。仅 mm_early_confirm 激活。
const CONFIRM_AGE_STALE_MIN_SEC = 8;
function armConfirmAgeStale(tf) {
    const f = tf || {};
    const v = f.tokenAgeSec;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= CONFIRM_AGE_STALE_MIN_SEC, tokenAgeSec: has ? v : null };
}
// epr_rebound_chase_5s_high：early_pullback_hold_refined 买「回踩站住再启」；买前 5s 急涨 ≥20%=买在反弹尖顶
//   而非回踩站稳（老窗最大 +7.57%，空档 7.57→32.18）。仅 early_pullback_hold_refined 激活。
const EP_REBOUND_CHASE_5S_HIGH_MIN_PCT = 20;
function armEprReboundChase5sHigh(tf) {
    const f = tf || {};
    const v = f.chg5Pct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= EP_REBOUND_CHASE_5S_HIGH_MIN_PCT, chg5Pct: has ? v : null };
}
// mm_late_shape_broken：market_maker_late_pit 后段做市买点前提=严格做市形态仍成立；mmShapeBrokenStrictSec
//   （T399 强做市形态失位卖腿同键同线）连续破位 ≥5s = 每块有交易/配对买入/台阶拉盘前提已破坏。仅 late_pit 激活。
const MM_LATE_SHAPE_BROKEN_MIN_SEC = 5;
function armMmLateShapeBroken(tf) {
    const f = tf || {};
    const v = f.mmShapeBrokenStrictSec;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_LATE_SHAPE_BROKEN_MIN_SEC, mmShapeBrokenStrictSec: has ? v : null };
}
// mm_late_no_pit_drop：late_pit 语义=中途回调次低价坑；maxBlockDropPct<=5% = 全史没有 ≥5% 的单块回调块，
//   所谓「坑」不存在，买点在无回调拉升顶部。仅 late_pit 激活。
const MM_LATE_NO_PIT_DROP_MAX_PCT = 5;
function armMmLateNoPitDrop(tf) {
    const f = tf || {};
    const v = f.maxBlockDropPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= MM_LATE_NO_PIT_DROP_MAX_PCT, maxBlockDropPct: has ? v : null };
}

// ── P-20261223-1340-hmct-holders-ex-dust-low high_momentum_cool_turnover 显式激活臂 hmct_holders_ex_dust_low（FP177 / PT325）──
//    判据 = finite holdersExDust <= 21（剔除尘埃仓后的真实持币人数 <=21 = 急拉缺散户接力盘、高位换手停顿后无承接）。
//    FA 既有键 holdersExDust（fire 因子表透传零取数；无可靠价退化 holders 值偏大更不易命中=fail-open 不误拦；
//    缺键/null/非有限 fail-open 不命中）；单因子单阈值、无 OR；门语义拒绝、触发帧当场拒。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 high_momentum_cool_turnover policy factorCheckArmActivate 显式列出激活才拦。
const HMCT_HOLDERS_EX_DUST_LOW_MAX = 21;
function armHmctHoldersExDustLow(tf) {
    const f = tf || {};
    const v = f.holdersExDust;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= HMCT_HOLDERS_EX_DUST_LOW_MAX, holdersExDust: has ? v : null };
}

// ── P-20261223-1340-hhr-price-vs-mean180-low high_hold_retail 显式激活臂 hhr_price_vs_mean180_low（FP178 / PT326）──
//    判据 = finite priceVsMean180Pct <= 1.56（买点价较近 180 秒可靠成交均笔价升水 <=1.56% = 上涨腿动能耗尽、
//    高点站住实为均笔价附近横盘派发；与既有高端臂 high_hold_mean180_premium >25% 互补，定义健康溢价带 [1.56%,25%]）。
//    FA 既有键 priceVsMean180Pct（fire 因子表透传零取数；无可靠价/180s 均价=null fail-open 不命中）；
//    单因子单阈值、无 OR；门语义拒绝、触发帧当场拒。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 high_hold_retail policy factorCheckArmActivate 显式列出激活才拦。
const HHR_PRICE_VS_MEAN180_LOW_MAX_PCT = 1.56;
function armHhrPriceVsMean180Low(tf) {
    const f = tf || {};
    const v = f.priceVsMean180Pct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= HHR_PRICE_VS_MEAN180_LOW_MAX_PCT, priceVsMean180Pct: has ? v : null };
}

// ── P-20261223-0157-epr-abs-max-block-buy-wallets-low 显式激活臂 epr_abs_max_block_buy_wallets_low（FP174 / PT321）──
//    判据 = finite maxBlockBuyWallets <= 6（全史单块买入钱包数最大值 <=6=从未出现 ≥7 钱包的群众买盘块、承接仅靠少数钱包/小团体）。
//    FA 既有键 maxBlockBuyWallets（fire 因子表透传零取数；无买入块=0 有证据零值被拒；缺键/null/非有限 fail-open 不命中）；
//    单因子单阈值、无 OR；门语义拒绝、触发帧当场拒。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 epr_absorption policy factorCheckArmActivate 显式列出激活才拦。
const EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX = 5;
function armEprAbsMaxBlockBuyWalletsLow(tf) {
    const f = tf || {};
    const v = f.maxBlockBuyWallets;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX, maxBlockBuyWallets: has ? v : null };
}

// ── P-20261223-0157-epr-absorption-v2 显式激活臂 epr_abs_fall_stale（FP173 / PT320）──
//    判据 = finite fallLegSec >= 9（当前下跌腿持续秒数 >=9s=延续性下跌腿中途承接、卖压未止）。
//    FA 既有键 fallLegSec（fire 因子表透传零取数；上涨腿中=0 有证据零值、不命中；无下跌腿/未定向=null）；
//    单因子单阈值、无 OR；null/缺键/NaN/Infinity/字符串 fail-open 不命中（门语义拒绝、触发帧当场拒）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 epr_absorption policy factorCheckArmActivate 显式列出激活才拦。
const EPR_ABS_FALL_LEG_STALE_MIN_SEC = 9;
function armEprAbsFallLegStale(tf) {
    const f = tf || {};
    const v = f.fallLegSec;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= EPR_ABS_FALL_LEG_STALE_MIN_SEC, fallLegSec: has ? v : null };
}

// ── P-20261223-0157-epr-abs-mcap-from-peak-high 显式激活臂 epr_abs_mcap_from_peak_high（FP174 / PT321）──
//    判据 = finite mcapFromPeakPct >= 40（当前市值距历史最高市值的回撤 >=40%=趋势破位/深套盘持续释放，
//    回踩已非首波后的健康洗盘、承接买盘在下跌通道里接刀）。
//    FA 既有键 mcapFromPeakPct（fire 因子表透传零取数；0=创新高有证据零值、不命中；无价格/最高价=null）；
//    单因子单阈值、无 OR；null/缺键/NaN/Infinity/字符串 fail-open 不命中（门语义拒绝、触发帧当场拒）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 epr_absorption policy factorCheckArmActivate 显式列出激活才拦。
const EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT = 40;
function armEprAbsMcapFromPeakHigh(tf) {
    const f = tf || {};
    const v = f.mcapFromPeakPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT, mcapFromPeakPct: has ? v : null };
}

// ── P-20261223-0625-sellpoint-buy Round0h 显式激活臂 mm_early_fall_leg_stale（FP172 / PT318）──
//    判据 = fallLegSec >= 0.55（当前下跌腿持续 ≥0.55s=延续性下跌腿中途承接、卖压未止）。
//    FA 既有键 fallLegSec（fire 因子表透传零取数；无下跌腿/未定向=null，上涨腿中=0 有证据零值）；单因子单阈值、无 OR；
//    null/缺键/NaN/Infinity/字符串 fail-open 不命中（门语义拒绝，触发帧当场拒、不推迟）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；
//    仅 mm_early_sellpoint policy factorCheckArmActivate 显式列出激活才拦。
const MM_EARLY_FALL_LEG_STALE_MIN_SEC = 0.55;
function armMmEarlyFallLegStale(tf) {
    const f = tf || {};
    const v = f.fallLegSec;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_FALL_LEG_STALE_MIN_SEC, fallLegSec: has ? v : null };
}

// ── P-20261222-0625-sellpoint-buy Round0g 显式激活臂 mm_early_sellpoint_famous_sell_high（FP171 / PT317）──
//    判据 = finite recentFamousSellBnb > 0.795（严格 >：==0.795 不命中；null/缺键/NaN/Infinity/字符串 fail-open 不命中）。
//    FA 既有键 recentFamousSellBnb（wallet 段近窗 famous 卖出累计 BNB，fire 因子表透传零取数；无事件=0 有证据零值）；
//    Round0d trigger 的 recentFamousSellBnb <= 0.795 移到本显式激活臂（门语义拒绝 >0.795），单因子单阈值、无 OR；
//    null/missing 按 FP 门总则 fail-open（与 Round0d trigger null fail-closed 差异已披露）。
//    显式激活臂（ACTIVATION_ONLY_ARM_CODES 首位，与 GATE_ARM_CODES 首位同位；不进常规臂链）；仅 mm_early_sellpoint policy
//    factorCheckArmActivate 显式列出激活才拦（触发帧当场拒、不推迟）。
const MM_EARLY_SELLPOINT_FAMOUS_SELL_HIGH = 0.795;
function armMmEarlySellpointFamousSellHigh(tf) {
    const f = tf || {};
    const v = f.recentFamousSellBnb;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v > MM_EARLY_SELLPOINT_FAMOUS_SELL_HIGH, recentFamousSellBnb: has ? v : null };
}

// ── T430 做市买点帧门·早买真实持币者过少臂 mm_early_real_holders_thin（FP141 / PT281，2026-12-20 用户「这个门可以加」）──
//    判据 = FA 既有键 holdersExSybil <= 9（当前净持仓 >0 的钱包地址数 holderCount 扣除 sybil 大簇名单中
//    正净持仓的钱包数；sybil 名单未加载/为空时不扣=fail-open）。剔簇后真实持币钱包 ≤9 = 筹码未扩散、
//    真实散户参与不足；早买确认在极早期接盘，随后缺少接力买盘时易回落。fire 帧可得。
//    静态依据（T429 续一 t429bo 五窗 early 190 回合，基线 ROI 13.05%）：命中 34 回合（34 唯一 token）
//    8 胜 / 23.53% / 净 −0.3867 B / ROI −5.69%（w0 5回合 −0.1379 / w1 5 −0.0912 / w2 7 +0.3221 /
//    w3 9 −0.3484 / w4 8 −0.1312；逐窗 drop 净额负 4/5）→ 留 156 回合 32.69% / 净 +5.3446 B / ROI 17.13%；
//    ΔROI +4.08pt、top5 误伤 0、大赢家误伤 0、候选级置换 p=0.0465。命中组仍有 8 张盈利票（含小丑鼻子 +80.17%），
//    误伤存在，须引擎 A/B 判定。
//    键缺席 / 非有限数 → fail-open 不命中。显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链，
//    仅 policy factorCheckArmActivate 列出才拦（现行激活方=mm_early_confirm 一个类型）；触发帧当场拒、不推迟。
const MM_EARLY_REAL_HOLDERS_THIN_MAX = 2;
function armMmEarlyRealHoldersThin(tf) {
    const f = tf || {};
    const v = f.holdersExSybil;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= MM_EARLY_REAL_HOLDERS_THIN_MAX, holdersExSybil: has ? v : null };
}

// ── T432 高点站住 / 普通做市币 · 5 条可解释弱腿门控（FP142；2026-12-20 loop-20261220-1130Z 提案）──
//    统一零新 FA 键、fire 因子表透传、显式激活臂（仅各自 pointType policy 激活才拦）、键缺席/非有限数 fail-open。
const HIGH_HOLD_SELL_TICK_HEAVY_MAX_BUY_RATIO_PCT = 56.71;
function armHighHoldSellTickHeavy(tf) {
    const f = tf || {};
    const v = f.buyCountRatioPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= HIGH_HOLD_SELL_TICK_HEAVY_MAX_BUY_RATIO_PCT, buyCountRatioPct: has ? v : null };
}
const HIGH_HOLD_ACT90_HEAVY_MIN_BNB = 6.7491026058394485;
function armHighHoldAct90Heavy(tf) {
    const f = tf || {};
    const v = f.actTotalBnb90s;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= HIGH_HOLD_ACT90_HEAVY_MIN_BNB, actTotalBnb90s: has ? v : null };
}
// A1 K5 FP181：50.59→45
const MM_REG_BLK_NET_BUY_WEAK_MAX_PCT = 45;
function armMmRegBlkNetBuyWeak(tf) {
    const f = tf || {};
    const v = f.blkNetBuyRatioPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= MM_REG_BLK_NET_BUY_WEAK_MAX_PCT, blkNetBuyRatioPct: has ? v : null };
}
// A1 K5 FP181：3.9668898916079063→8.0
const MM_REG_ACT15S_OVERHEATED_MIN_BNB = 8.0;
function armMmRegAct15sOverheated(tf) {
    const f = tf || {};
    const v = f.actTotalBnb15s;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_REG_ACT15S_OVERHEATED_MIN_BNB, actTotalBnb15s: has ? v : null };
}
const MM_REG_POST_GAP_BUY_THIN_MAX_BNB = 0.594;
function armMmRegPostGapBuyThin(tf) {
    const f = tf || {};
    const v = f.legPostGapBuyBnb;
    const gap = f.legMaxGapSec;
    const hasV = typeof v === 'number' && Number.isFinite(v);
    const hasGap = typeof gap === 'number' && Number.isFinite(gap) && gap > 0;
    return { hit: hasV && hasGap && v <= MM_REG_POST_GAP_BUY_THIN_MAX_BNB, legPostGapBuyBnb: hasV ? v : null, legMaxGapSec: hasGap ? gap : null };
}

// ── P-20261222-0400-reg-launch-bundle 普通做市币新增显式激活臂 mm_reg_launch_bundle_cluster_dom（FP162 / PT304）──
//   判据 = FA 既有键 launchBundleClusterSharePct >= 25.2（出生窗（首 tick 起 90s）内金额最大同块首买簇买入 BNB ÷
//   出生窗总买入 BNB ×100；高=早期买盘被单一捆绑簇独占、独立第二批买家接力少 → 拒）。
//   机制：开盘前 90 秒同一批钱包在同块成簇首买、主导早期买盘；首买簇在第一波台阶后派发——买点虽在回调坑位，
//   下方承接仍是同一簇、易被整体砸回。出生窗统计在首 tick 起 90s 内冻结，fire 帧可得、纯历史结构无前视。
//   阈值 25.2 落在观测空档 (24.7, 25.4]（币安火种 24.7 留 / 布拉布拉仙人 25.4 拦）；
//   与触发判据 launchBundleClusterSharePct <= 40 不冲突（25.2 <= x <= 40 由本臂拒，>40 仍由触发层排除）。
//   键缺失/null/非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链；
//   仅 market_maker_regular_pit policy factorCheckArmActivate 末位激活才拦；触发帧当场拒、不推迟。
const MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT = 25.2;
function armMmRegLaunchBundleClusterDom(tf) {
    const f = tf || {};
    const v = f.launchBundleClusterSharePct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, launchBundleClusterSharePct: has ? v : null };
}

// ── loop-20261220-1355Z 公共对照臂（FP143 起；FP144 将 P-7 6-OR 复合臂行为等价拆为 6 条独立原子臂）──
// 6 条显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，仅 policy factorCheckArmActivate
// 显式列出才拦；触发帧当场拒、不推迟。零新 FA 键（fire 因子表透传的既有键）；键缺失/null/非有限数 → fail-open 不命中。
// 行为等价：原组合臂 = 六条件 OR；拆后任一原子臂命中即拒，各臂可单独从 policy 拆除。
// A1 K5 FP181：14→20
const MM_EARLY_WAVE_CROWD_MIN_WALLETS = 20;
function armMmEarlyWaveCrowd(tf) {
    const f = tf || {};
    const v = f.launchFirstWaveWallets;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_WAVE_CROWD_MIN_WALLETS, launchFirstWaveWallets: has ? v : null };
}
const MM_EARLY_FIRST_BLOCK_PUMP_MIN_PCT = 71.84;
function armMmEarlyFirstBlockPump(tf) {
    const f = tf || {};
    const v = f.firstBlockRiseFromLaunchPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_FIRST_BLOCK_PUMP_MIN_PCT, firstBlockRiseFromLaunchPct: has ? v : null };
}
const MM_EARLY_WEAK_MOMENTUM_MAX_PCT = 32.45;
function armMmEarlyWeakMomentum(tf) {
    const f = tf || {};
    const v = f.earlyReturn;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= MM_EARLY_WEAK_MOMENTUM_MAX_PCT, earlyReturn: has ? v : null };
}
const MM_EARLY_NEVER_DIPPED_FLOOR_MIN_PCT = 59.83;
function armMmEarlyNeverDippedFloor(tf) {
    const f = tf || {};
    const v = f.launchMinVsFloorPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_NEVER_DIPPED_FLOOR_MIN_PCT, launchMinVsFloorPct: has ? v : null };
}
const MM_EARLY_LOW_BLOCK_NET_BUY_MAX_PCT = 15.56;
function armMmEarlyLowBlockNetBuy(tf) {
    const f = tf || {};
    const v = f.blkNetBuyRatioPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= MM_EARLY_LOW_BLOCK_NET_BUY_MAX_PCT, blkNetBuyRatioPct: has ? v : null };
}
const MM_EARLY_HOLDERS_CROWDED_MIN = 24;
function armMmEarlyHoldersCrowded(tf) {
    const f = tf || {};
    const v = f.holdersExDust;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_HOLDERS_CROWDED_MIN, holdersExDust: has ? v : null };
}
const HIGH_HOLD_ANCHOR_WHALE_BUY_MIN_BNB = 0.2943118412427969;
function armHighHoldAnchorWhaleBuy(tf) {
    const f = tf || {};
    const v = f.anchor15sMaxBuyBnb;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= HIGH_HOLD_ANCHOR_WHALE_BUY_MIN_BNB, anchor15sMaxBuyBnb: has ? v : null };
}
const MM_LATE_WEAK_REBOUND_PIT_MAX_PCT = 14.58;
function armMmLateWeakReboundPit(tf) {
    const f = tf || {};
    const v = f.reboundFromLow5sPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= MM_LATE_WEAK_REBOUND_PIT_MAX_PCT, reboundFromLow5sPct: has ? v : null };
}

// ── loop-20261221-0018Z base-arms 公共对照臂（FP146，未激活；仅 policy factorCheckArmActivate 显式列出才拦）──
// 4 条显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链；触发帧当场拒；零新 FA 键；
// 键缺失/null/非有限数 → fail-open 不命中。
const HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT = 15;
function armHighHoldNetBuyNegative(tf) {
    const f = tf || {};
    const v = f.tradesNetBuyRatioLongWin;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT, tradesNetBuyRatioLongWin: has ? v : null };
}
const MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT = 56.8;
function armMmEarlyPostPeakLiqHigh(tf) {
    const f = tf || {};
    const v = f.postPeakLiqPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT, postPeakLiqPct: has ? v : null };
}
const MM_EARLY_MICRO_BUNDLE_SINGLE_MIN_STREAK = 1;
function armMmEarlyMicroBundleSingle(tf) {
    const f = tf || {};
    const v = f.microBundleBlockStreak;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_MICRO_BUNDLE_SINGLE_MIN_STREAK, microBundleBlockStreak: has ? v : null };
}
const MM_REG_EFFECTIVE_BUYERS_THIN_MAX = 14;
const MM_REG_EFFECTIVE_BUYERS_THIN_MIN_BUY_COUNT_60S = 1;
function armMmRegEffectiveBuyersThin(tf) {
    const f = tf || {};
    const eff = f.bundledEffBuyers300;
    const bc = f.buyCount60s;
    const hasEff = typeof eff === 'number' && Number.isFinite(eff);
    const hasBc = typeof bc === 'number' && Number.isFinite(bc);
    return {
        hit: hasEff && hasBc && eff <= MM_REG_EFFECTIVE_BUYERS_THIN_MAX && bc >= MM_REG_EFFECTIVE_BUYERS_THIN_MIN_BUY_COUNT_60S,
        bundledEffBuyers300: hasEff ? eff : null,
        buyCount60s: hasBc ? bc : null,
    };
}

// ── loop-20261221-0237Z base-arms 公共对照臂（FP147，未激活；仅 policy factorCheckArmActivate 显式列出才拦）──
// 4 条显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链；触发帧当场拒；零新 FA 键；
// 键缺失/null/非有限数 → fail-open 不命中。
const MM_EARLY_BLOCK_LIQ_UNIFORM_MAX_CV = 0.423;
function armMmEarlyBlockLiqUniform(tf) {
    const f = tf || {};
    const v = f.blockLiquidityCv;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= MM_EARLY_BLOCK_LIQ_UNIFORM_MAX_CV, blockLiquidityCv: has ? v : null };
}
const MM_EARLY_FIRST_BLOCK_SHARE_HIGH_MIN_PCT = 37.62;
function armMmEarlyFirstBlockShareHigh(tf) {
    const f = tf || {};
    const v = f.firstBlockBuyAmountSharePct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MM_EARLY_FIRST_BLOCK_SHARE_HIGH_MIN_PCT, firstBlockBuyAmountSharePct: has ? v : null };
}
const HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT = 40;
function armHighHoldSybilClusterOverhang(tf) {
    const f = tf || {};
    const v = f.sybilClusterHolderCircPct;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT, sybilClusterHolderCircPct: has ? v : null };
}
const HIGH_HOLD_BLOCK_LIQUIDITY_HEAVY_MIN_BNB = 0.1988;
function armHighHoldBlockLiquidityHeavy(tf) {
    const f = tf || {};
    const v = f.blockLiquidityMedBnb;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= HIGH_HOLD_BLOCK_LIQUIDITY_HEAVY_MIN_BNB, blockLiquidityMedBnb: has ? v : null };
}

// ── P-20261222-0400-hhr-launch-bigbuy-thin 高点站住臂·开盘大买单薄弱 high_hold_launch_big_buy_thin（FP163 / PT305）──
//   判据 = launchBigBuyBnb <= 1.01（FA 既有键：出生窗 launchBundleWinMs=90s 内单钱包累计买入 ≥0.19 BNB 的大户
//   买入额合计，出窗冻结永久属性；HHR 触发要求 tokenAgeSec >= 180s 已远过 90s 冻结窗，fire 帧读到冻结终值、无前视）。
//   ≤1.01 = 开局 ≥0.19B 大户合计买入 ≤~1 BNB、无 ≥1 BNB 级主力开局建仓背书——高点站住薄盘在抛压/买盘退潮时易失守。
//   键缺失/null/undefined/NaN/Infinity/非数 → fail-open 不命中；0=有证据零值命中。
//   显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链，仅 policy factorCheckArmActivate 列出才拦
//   （现行激活方=high_hold_retail）；触发帧当场拒、不推迟。零新 FA 键。
const HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB = 1.01;
function armHighHoldLaunchBigBuyThin(tf) {
    const f = tf || {};
    const v = f.launchBigBuyBnb;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB, launchBigBuyBnb: has ? v : null };
}

// ── loop-20261221-0635Z base-arms 公共对照臂（FP149，未激活；仅 policy factorCheckArmActivate 显式列出才拦）──
// 2 条显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位）：恒算展示、不进常规臂链；触发帧当场拒；零新 FA 键；
// 键缺失/null/非有限数 → fail-open 不命中。
// P-20261221-0635-hhr-burst-wave-sell：断流重启 burst 波内累计卖出金额高（派发/筹码松动）。
//   该键依赖 ≥30s 断流——未断流票 burstWaveSellBnb=0 不被本臂约束；4 个案源 drop 的卖/买比 0.52~0.81（卖<买），
//   故口径为累计卖出金额高（非「卖压远大于买盘」）。仅 high_hold_retail policy factorCheckArmActivate 激活。
const HIGH_HOLD_BURST_WAVE_SELL_HEAVY_MIN_BNB = 3.02;
function armHighHoldBurstWaveSellHeavy(tf) {
    const f = tf || {};
    const v = f.burstWaveSellBnb;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= HIGH_HOLD_BURST_WAVE_SELL_HEAVY_MIN_BNB, burstWaveSellBnb: has ? v : null };
}
// P-20261221-0635-early-first-big-buy-age：首个 ≥0.5 BNB 大买入块刚出现 ≤3.8 秒即触发（大买单刚落地还没经过足够承接时间就追入）。
//   触发帧 tradedBlkCountSinceFirstBigBuy05 实际为 5~6 个有交易块，只是压缩在约 3.5s 内快速完成；
//   与活跃臂 mm_first_big_buy_blocks（tradedBlkCountSinceFirstBigBuy05/08 < 5 块）为同键族相邻边界。
//   仅 mm_early_confirm policy factorCheckArmActivate 激活。
const MM_EARLY_AGE_SINCE_FIRST_BIG_BUY_RECENT_MAX_SEC = 3.8;
function armMmEarlyAgeSinceFirstBigBuyRecent(tf) {
    const f = tf || {};
    const v = f.tokenAgeSecSinceFirstBigBuy05;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v <= MM_EARLY_AGE_SINCE_FIRST_BIG_BUY_RECENT_MAX_SEC, tokenAgeSecSinceFirstBigBuy05: has ? v : null };
}

// ── T339 持续上涨臂·市场过热新币过多臂 market_newborn_hot（FP96 / PT185，2026-12-16 用户「marketNewbornCount1h >= 98
//    可以用。没什么不可以的，只要逻辑是通的就行，如果市场过热，代币过多，确实这种低价区间的上涨臂（没有做市形态，
//    没有热度要求）很容易被分流」）──
//    marketNewbornCount1h >= 98 → 拒（过去 60 分钟全市场新出生代币数——FA 市场截面 regime 键，两引擎均 setMarketFeedEnabled(true)；
//    市场过热/新币太多，注意力与流动性被新盘分流，低价区间的持续上涨票（无做市形态、无热度要求）容易被抽走买盘。
//    用户 2026-12-16 明确裁定可用 market* 观察版键做本因子门（只入因子门臂代码，不写进任何策略 condition 字符串）。
//    静态依据（T339 审计，t336-arm-w48-1/2/3 PT183/FP94，steady_trend_climb 49 个已成交回合 +0.4831 B / ROI +4.93%；
//    fire 帧因子表 + FIFO 回合盈亏）：>=98 命中 25 回合 4 胜（16%）Σ −0.4866 B / ROI −9.73%（w1 10/−0.2622、w2 7/−0.1365、
//    w3 8/−0.0879）→ 留 24 回合 13 胜（54%）+0.9697 B / ROI +20.20%（留集三窗全正）；阈值 90~177 持续为负，>=132 档
//    15 回合 0 胜（−0.3202 B）；家族 44 回合 −0.2196 B（>=132 家族 26 回合 −0.4079 B，三类型全负）。键缺席 / 非有限数
//    → fail-open 不命中。显式激活臂（ACTIVATION_ONLY_ARM_CODES 末位），不进常规臂链，仅 policy factorCheckArmActivate
//    列出才拦（现行激活方=持续上涨 / 聪明钱持续上涨 / 疑似弱庄三类型——家族同进同出）；触发帧当场拒、不推迟。
const MARKET_NEWBORN_HOT_MIN_COUNT = 98;
function armMarketNewbornHot(tf) {
    const f = tf || {};
    const v = f.marketNewbornCount1h;
    const has = typeof v === 'number' && Number.isFinite(v);
    return { hit: has && v >= MARKET_NEWBORN_HOT_MIN_COUNT, marketNewbornCount1h: has ? v : null };
}
/** T293 最后一分钟涌入的买单大多是超小额（FP64，2026-12-02 用户看 w1102 实验 a47a80a9 票 链上领头羊 0xc2867c3e…7777 信号页：
 *  「0xc2867c3e…7777 应该是一种作弊形态，3 个大额交易，加上一大堆的小交易。单纯看钱包数量，可能不太好弄，因为 3 张大额
 *  稀释了钱包数量。能不能用『腿内后期全部都是超小额』拦一下，我认为好票不应该出现这种形态」→「或者说大多数都是超小额」
 *  →「那就按照 原始笔数 >=5 落吧」→ 尘线「minTickBnb = 0.001 感觉可以稍微大一点」「在这个因子里头」）：买前最后 60 秒
 *  买入 ≥5 笔（FA buyCount60s：原始笔数，不去重钱包、不合并同块同额捆绑，单笔 ≥ 尘线 0.0029B 才计）∧ 其中单笔 <0.049B
 *  的占比 ≥75%（FA tinyBuySharePct60s）→ 最后一分钟挤进来的是一堆超小额买单在顶价格、没有像样的买盘 → 拦。
 *  依据=三窗基线 v88 现行仍买、有上涨腿的 360 张成交票（诊断全档见交易台账 T293 +「上涨腿内钱包数 × 结果诊断·续」）：
 *  本口径命中 12 张 4 胜（33%）、中位 −8.9%、大亏 6 / 大赢 0、Σ −0.1916 B、ROI −7.98%，逐窗 −0.0694 / −0.0925 / −0.0297
 *  三窗皆负；其余 348 张胜率 56%、ROI +19.22%。不是「最后一分钟成交多」本身——同样 ≥5 笔的 247 张里超小额占比 <50% 的
 *  186 张 ROI +16.6%、50~75% 的 49 张 +8.3%、≥75% 的 12 张 −8.0%（单调）；命中票买后 5 分钟末中位 −15.0%（其余 −1.7%）、
 *  5 分钟内最高中位 +10%（其余 +18%），与卖腿无关。线值：占比须 ≥75%（放宽到 67% 翻正）、小额线 0.03~0.05（0.08 翻正）、
 *  窗口 45~60 秒、门槛 4 打平或为正、≥5 与 ≥8 静态等价。
 *  ⚠「全部都是超小额」（占比 100%）不成立：案源最后一秒有一笔 0.1426B 买入（钱包 0xb3884f05…，+40s 紧随团伙砸盘），自己都
 *    不命中；成交票里该形状几乎为 0（三窗与集合 0~1 张）。
 *  ⚠尘线 0.0029 在 FA 侧 buyCount60s 内（不在本函数）：含尘口径（连 <0.001 的尘 tick 一起数）三窗 20 张 Σ −0.3343 B，
 *    尘线 0.001 为 13 张 −0.2285 B、0.0029 为 12 张 −0.1916 B——尘线每抬一档只少拦亏票；被挡在外面的是靠 0.001~0.003
 *    尘买单凑笔数的票（heyi / 豆介 / C泡泡 等）。实时 collector 本就不把 < minTickBnb 的尘 tick 喂进 FA，键内过滤=回放≡实时。
 *  键缺席（窗内 0 笔 → 占比 null）fail-open 不冒充。显式激活臂（ACTIVATION_ONLY）：恒算只展示，仅 policy
 *  factorCheckArmActivate 列出才拦（现行激活方=steady / 弱庄——命中票全是 P19 持续上涨腿的信号；未火类型唯一命中是一张赢家，不激活）。 */
function armTinyBuyCrowd(tf) {
    const f = tf || {};
    const n = f.buyCount60s;
    const share = f.tinyBuySharePct60s;
    if (typeof n !== 'number' || !Number.isFinite(n)) return { hit: false, buyCount: null, tinySharePct: null };
    const shareOk = typeof share === 'number' && Number.isFinite(share) ? share : null;
    return {
        hit: n >= TINY_BUY_CROWD_MIN_BUYS && shareOk !== null && shareOk >= TINY_BUY_CROWD_MIN_SHARE_PCT,
        buyCount: n,
        tinySharePct: shareOk,
    };
}
// T293 最后一分钟涌入的买单大多是超小额：买入笔数下限（≥，原始笔数；用户裁定「按照 原始笔数 >=5 落」）与超小额占比下限（%，≥）
const TINY_BUY_CROWD_MIN_BUYS = 5;
const TINY_BUY_CROWD_MIN_SHARE_PCT = 75;

// T294 镜像线（与 FA FourMemeFactorAggregator.TINY_BUY_CROWD_LINES 逐值对锁——单测 _test_dust_padded_crowd_arm D 段）：
//   因子门模块零依赖 FA；本臂要在门层快照上按 T293 同一条判据把**含尘埃单**的买入重数一遍，窗口 / 小额线 / 尘线三值须与 FA 键同线
const TINY_BUY_CROWD_WIN_SEC = 60;      // = TINY_BUY_CROWD_LINES.windowMs / 1000（买点快照近窗=整数秒口径）
const TINY_BUY_CROWD_TINY_BNB = 0.049;  // = TINY_BUY_CROWD_LINES.tinyBnb
const TINY_BUY_CROWD_DUST_BNB = 0.0029; // = TINY_BUY_CROWD_LINES.dustBnb（尘埃单 = 单笔 < 此值）

/**
 * T294 买前最后 60 秒买入统计·**含尘埃单**（FP65 dust_padded_crowd 判据源）。窗口=买点快照近窗口径逐字同款
 * （buy-point-snapshot bpTEndOf / bpInWin）：tEnd=快照**全部** tick（买卖皆算）的最大 dt；窗=(tEnd−60, tEnd]
 * （整数秒、下界 exclusive）。统计窗内全部 BUY 行——连 collector 尘 tick（单笔 < minTickBnb 0.001）一起数：
 * 实时 collector 行环对尘 tick 照常 _ringPush（只是 _feedFa 不喂）、回测 tick 索引全量——门层快照两端同源；
 * FA 两端都不数 <0.0029 的买单（buyCount60s 键内尘线），所以含尘统计只能取自门层快照、不能取自 FA 键。
 * 金额非正 / 非数=坏行不计（缺证据不冒充尘埃单）；dt 缺失的行不进窗；快照无任何 dt → null（缺证据）。
 * @param {Object} snapshot 买点快照（cheat 快照形状：ticks[{dt, side, bnb}]）
 * @returns {{n:number, tinyN:number, tinySharePct:number|null, dustN:number}|null}
 *   n=窗内买入笔数（含尘）；tinyN=其中 <0.049B；tinySharePct=占比两位小数（窗内 0 笔=null）；dustN=其中 <0.0029B（尘埃单）
 */
function lastMinBuyStatsAll(snapshot) {
    const ticks = snapshot && Array.isArray(snapshot.ticks) ? snapshot.ticks : [];
    let tEnd = null;
    for (const t of ticks) {
        if (!t || t.dt === null || t.dt === undefined) continue;
        if (tEnd === null || t.dt > tEnd) tEnd = t.dt;
    }
    if (tEnd === null) return null;
    let n = 0, tinyN = 0, dustN = 0;
    for (const t of ticks) {
        if (!t || t.dt === null || t.dt === undefined || !(t.dt > tEnd - TINY_BUY_CROWD_WIN_SEC && t.dt <= tEnd)) continue;
        if (t.side !== 'BUY') continue;
        const b = Number(t.bnb);
        if (!Number.isFinite(b) || b <= 0) continue;
        n++;
        if (b < TINY_BUY_CROWD_TINY_BNB) tinyN++;
        if (b < TINY_BUY_CROWD_DUST_BNB) dustN++;
    }
    return { n, tinyN, tinySharePct: n > 0 ? parseFloat((tinyN / n * 100).toFixed(2)) : null, dustN };
}

/**
 * T294 最后一分钟买入多为超小额·靠尘埃单凑够（FP65，2026-12-02 用户看完 T293 小集合对拍后裁定「「只靠尘买单凑笔数」那这个情况
 * 我觉得再通过一个机制识别并挡住吧」+「挡住尘埃单本来的期望是摒除这种特别小的干扰，但是如果全部都是尘埃单，那就是另一回事了」）：
 * T293 同一条判据（买前最后 60 秒买入 ≥5 笔 ∧ 单笔 <0.049B 占比 ≥75%）在**含尘埃单**的口径（lastMinBuyStatsAll：门层快照近窗）
 * 上命中，而**不计尘埃单**的口径（上一臂 tiny_buy_crowd：FA buyCount60s / tinyBuySharePct60s，键内尘线 0.0029）未命中
 * → 笔数或占比是尘埃单凑够的 → 拦。两臂互补：上一臂已命中则本臂不命中（T293 已拦的归 T293——同一信号两门行不会同时 blocked）；
 * 并集恒等于含尘口径（上一臂键缺席时本臂独自判，不留缝）。
 * 案源形状 heyi 0x4dd170e3…7777（w1019，−22.7%）：两笔大额（0.198 / 0.395）后同一钱包连刷 0.00099 尘买单 ×11——不计尘埃单只有
 * 4 笔（T293 够不着），含尘 18 笔 / 超小额 16（88.89%）。
 * 依据（三窗 v88 现行仍买 360 张，快照近窗口径复算）：含尘口径 20 张 5 胜 Σ −0.3343 B（逐窗 −0.1063 / −0.1291 / −0.0988、大亏 10
 * / 大赢 0）；其中 T293 已拦 12 张，本臂增量 8 张 1 胜（FLAP股票 +4.4%）、中位 −8.7%、Σ −0.1427 B（逐窗 −0.0369 / −0.0369 /
 * −0.0691）；增量票买后 5 分钟末中位 −16.8%（其余 −0.9%）、5 分钟内最高中位 +2.2%（其余 +18.4%）。假世界：事先指定格 p=0.0070、
 * 含尘网格（下线 0/0.001 × 门槛 4/5/8 × 占比 67/75/90/100%）最大统计量校正 p=0.053；嵌套留一窗三折里两折选中本格且留出窗皆负、
 * 一折训练窗选了邻近的 67% 格（留出窗 +0.284 B=不成立）——75% 线是孤岛，放宽到 67% 翻正（门槛降到 4 同样翻正）。
 * ⚠字面「全部都是尘埃单」在成交票里不存在（尘埃单占比 ≥80% 为 0 张、≥70% 仅 heyi 1 张）；「尘埃单占比 ≥50%」是赢家形状
 * （13 张 8 胜 Σ +0.1919 B：Web3人生 +29.1% / ID heyi +28.8% / 蝴蝶AI +26.3%…）——所以本臂沿用 T293 的笔数与超小额占比线，
 * 只把尘埃单算回买入，不按「尘埃单占比」单独立线。
 * 显式激活臂（ACTIVATION_ONLY）：恒算只展示，仅 policy factorCheckArmActivate 列出才拦（现行激活方=steady / 弱庄，与 T293 同）。
 * @param {Object|null} tf fire 因子表（读上一臂两键）
 * @param {Object} snapshot 门层快照（读 ticks 近窗）
 * @returns {{hit:boolean, baseHit:boolean, allN:number|null, tinyAllN:number|null, tinyShareAllPct:number|null,
 *   dustN:number|null, baseBuyCount:number|null, baseTinySharePct:number|null}}
 */
function armDustPaddedCrowd(tf, snapshot) {
    const base = armTinyBuyCrowd(tf);
    const st = lastMinBuyStatsAll(snapshot);
    const allHit = !!st && st.n >= TINY_BUY_CROWD_MIN_BUYS && st.tinySharePct !== null && st.tinySharePct >= TINY_BUY_CROWD_MIN_SHARE_PCT;
    return {
        hit: allHit && !base.hit,
        baseHit: base.hit,
        allN: st ? st.n : null,
        tinyAllN: st ? st.tinyN : null,
        tinyShareAllPct: st ? st.tinySharePct : null,
        dustN: st ? st.dustN : null,
        baseBuyCount: base.buyCount,
        baseTinySharePct: base.tinySharePct,
    };
}


function armLateReheat(factors) {
  const f = factors || {};
  const age = f.tokenAgeSec;
  const act30 = f.actTotalBnb30s;
  const hit = typeof age === 'number' && typeof act30 === 'number'
    && age >= LATE_REHEAT_MIN_AGE_SEC
    && act30 >= LATE_REHEAT_MIN_ACT30_BNB;
  return {
    hit,
    ageSec: typeof age === 'number' ? age : null,
    act30Bnb: typeof act30 === 'number' ? act30 : null,
  };
}

/** T256 持有者趋势流失（2026-11-28 用户裁定「slope ≤ −0.05 跟 ratio ≤ −25 结合用」）：
 *  斜率与增长率**联立**双负=持有者在明确流失（入场时趋势键 fire 因子表透传零取数；
 *  单线误伤面大——slope≤−0.05 单线 47 票含 4 赢，联立后 44 票仅 2 赢碎肉）。任一键
 *  null=缺证据 fail-open 不拦。 */
function armHolderTrendLoss(factors) {
  const f = factors || {};
  const slope = f.holderTrendSlope;
  const gr = f.holderTrendGrowthRatio;
  const hit = typeof slope === 'number' && typeof gr === 'number'
    && slope <= HOLDER_TREND_SLOPE_MAX && gr <= HOLDER_TREND_GR_MIN;
  return { hit, slope: typeof slope === 'number' ? slope : null, growthRatio: typeof gr === 'number' ? gr : null };
}







// ═══════════════ 门/值对组装（FP6：FP 输出整理为门控形态，信号页展示各门值） ═══════════════

/**
 * 组装 FP 门/值对（用户裁定 2026-11-17：「因子过滤这个环节其实也是形成了好多个
 * 门控，跟 Jev 购买前检查模块由各个锚组成门控一样，所以因子过滤的输出也整理
 * 一下形成门/值对这样的格式，在信号页面中也要展示各个门的值」）。
 * 每门 {category,id,label,value,line,hit,observe}——value/line 为预拼展示串（null 一律 '-'）；
 * hit=该门拦截命中（进 arms/reason）；observe=观察标记门（不拦截）；
 * category=因子门分类 id（T241b 注册表 FACTOR_GATE_CATEGORY_BY_ID，未登记=null）。
 * @param {object} parts evaluateFactorPreBuy 组装中的各判定结果
 */
// ═══════════════ 因子门分类（T241b，2026-11-26 用户提案「这次修改过后，因子门就很多了，
// 建议进行一下因子分类。在信号页面，也已分类为分块展示数据」）═══════════════
// Jev 退役后门链上的拦截全部落在因子门：①因子门（FP 各臂）+ ⑤BP 门的塞单门（纯代码；
// crash 形态自 FP48 起是因子门门行 crash_form，历史 BPF2 行由信号页按 buyPoint 合成）。
// 按「这道门回答买家的什么问题」归类——同一道门只归
// 一类；顺序 = 信号页分块顺序。门行 buildFactorGates 逐行带 category；信号页
// experiment_signals.js 持同份镜像（历史信号行无 category 字段，按门 id 归类）——
// 两份由 test/_test_factor_gate_categories.cjs 对锁，改分类两侧同步。
const FACTOR_GATE_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'participation', label: '参与结构', question: '有没有像样的买家和主力' }),
  Object.freeze({ id: 'organized', label: '组织性协同', question: '是不是有组织的人在做事（捆绑 / 分仓 / 机器）' }),
  // T253b 反作弊识别（2026-11-28 用户裁定「作为因子过滤门中的反作弊识别类别（可以
  // 增加这个类别如果没有的话）中的一个门」）：买卖结构层面的作弊指纹——高买占比
  // 外表下同批钱包自买自卖（机器对倒盘）
  Object.freeze({ id: 'anti_cheat', label: '反作弊识别', question: '买卖结构是不是对倒伪造的（高买占比 + 多钱包双向）' }),
  Object.freeze({ id: 'dumping', label: '砸盘出货', question: '是不是有人在砸盘出货、有没有人接' }),
  Object.freeze({ id: 'liquidity', label: '活跃度流动性', question: '盘面是死了还是过热' }),
  Object.freeze({ id: 'entry', label: '点位形态', question: '这个买点是不是在接刀' }),
  Object.freeze({ id: 'famous', label: 'famous / 聪明钱行为', question: '名单钱包在这个盘做了什么' }),
  Object.freeze({ id: 'pathway', label: '通路', question: '好票形状（命中 = 豁免放行，不拦截）' }),
  // T245 上涨趋势认知（2026-11-28 用户指令「把上涨趋势因子作为因子门中的一个类别，
  // 在信号页面中作为因子门的子块展示」）：十一键**值门**（T253 因子过滤门层归位——
  // 用户裁定「上涨趋势检查门也属于因子过滤门的一部分」+「值门·全类型不激活」：不设
  // 判据线、所有 pointType 都不激活，每信号恒算恒展示；买侧拒绝臂 fire 点扫描全负
  // 不成立，键作展示+卖侧原料；值经 opts.trendFactors 从 fire 因子表透传=继承触发层
  // 因子的门，零取数）
  Object.freeze({ id: 'trend', label: '上涨趋势', question: '这个上涨趋势是健康持续还是出货集中' }),
]);

/** 门 id → 类别 id（键集 = 门链全部因子门：因子门门行 + BP 塞单门 + 活跃度门行/作弊门行〔T253 门层编排器追加〕） */
const FACTOR_GATE_CATEGORY_BY_ID = Object.freeze({
  // P-20261224-1510-early-sellpoint-launch-bundle-cluster-dom（实验 Case JACKY，移植 Round0h 6ba4b596；FP184 / PT334；显式激活，仅 mm_early_sellpoint）
  mm_early_launch_bundle_cluster_dom: 'organized', // mm_early_sellpoint 显式激活臂·早买首买簇独占早期买盘（finite launchBundleClusterSharePct >= 27.6；组织性协同——出生窗最大同块首买簇（尘线合格首买钱包数最多）独占早期买盘、独立接盘少；显式激活，仅 mm_early_sellpoint）
  // P-20261224-0440Z-r2a A1 refine R2-A quiet_hold_low_turnover 因子过滤单臂（FP183 / PT333；显式激活，仅 quiet_hold_low_turnover）
  quiet_hold_post_bigbuy_churn_high: 'liquidity', // quiet_hold_low_turnover 显式激活臂·首个大买单后换手仍高（finite tradesPerSecSinceFirstBigBuy05 >= 0.33；活跃度流动性——大买单后仍持续高频换手/派发，不符合安静低换手；显式激活，仅 quiet_hold_low_turnover）
  // P-20261224-0440Z-sellside A1 Round2 quiet_hold_low_turnover 因子过滤三臂（FP182 / PT331；FP183 起 RH1/RH2/hhr_weak 均留档 dormant 不激活）
  quiet_hold_mcap_low: 'liquidity', // quiet_hold_low_turnover 显式激活臂·安静低换手买点市值过小（finite marketCap <= 15；活跃度流动性——死水微盘盘口无深度、单笔卖单即可砸穿；显式激活，仅 quiet_hold_low_turnover）
  quiet_hold_top2_concentrated: 'participation', // quiet_hold_low_turnover 显式激活臂·前两大持币集中度过高（finite top2HolderCircPct >= 20；参与结构——派发悬顶/庄家止盈盘，任何小卖单都会击穿；显式激活，仅 quiet_hold_low_turnover）
  hhr_weak_rebound_low: 'entry', // high_hold_retail 显式激活臂·买点前5秒自低点弱反弹（finite reboundFromLow5sPct <= 7；点位形态——买点仍贴近期低点/阴跌无承接=假站住；显式激活，仅 high_hold_retail）
  // 参与结构：像样买方 / 大户进场节奏 / 有没有主力
  pvp: 'participation', big_buy_defer: 'participation', holder_scatter: 'participation',
  // 组织性协同：捆绑大部队 / 均等分仓 / curve 外筹码分仓 / 机器持筹 / 机器式缓推 / burst 捆绑 / 同块等额塞单
  launch_squad: 'organized', even_split_crew: 'organized', oversell_residual: 'organized',
  arb_bot_holdings: 'organized', cd405: 'organized', stuffing_gate: 'organized',
  // 作弊门行（T253 门层编排器追加：因子代 CF1 无专属判据恒放行）
  cheat_factor: 'organized',
  // T253b 反作弊识别（2026-11-28 用户裁定：买卖结构对倒指纹——高买占比+多钱包双向）
  wash_wallet: 'anti_cheat',
  // T256 参与结构臂（持有者流失——「有没有像样的买家和主力」）
  holder_trend_loss: 'participation',
  prior_buyers_gone: 'participation', // T313 续十三 前期买家已跑光（参与结构——之前买过的人还在不在；与 holder_trend_loss 同族、线更硬；显式激活）
  // FP57 退役（历史信号行归类保留此键；新信号不再产出行）：
  top2_extreme: 'participation',
  // T259b 拆单撑盘带（2026-11-29：机器式拆单买盘无压倒主力）
  split_buy: 'participation',
  // 砸盘出货：各类砸盘与承接 / 大户出货 / 卖压残局
  cd400: 'dumping', dump_pair: 'dumping', tail_no_buyer: 'dumping', lifecycle_sell: 'dumping',
  mm_heavy_sell_pressure: 'dumping', // T313 续四 做市买点帧门·买前卖压偏重（netLong<=50 ∧ curVs>110%；显式激活）
  // 活跃度流动性：低活跃臂 / 尾声延伸 / 启动失败 / 弱波与残局 burst
  act_idle: 'liquidity', act_dust: 'liquidity', act_near_dead: 'liquidity',
  tail_activity: 'liquidity',
  launch_fail_dead: 'liquidity', burst_weak: 'liquidity', lifecycle_burst: 'liquidity',
  // 活跃度门行（T253 门层编排器追加进 factorCheck.gates：AF3 判档）
  af_act_level: 'liquidity',
  // T267 老票临买复热（2026-11-30：票龄≥300s ∧ 近30s成交≥0.3B——老票靠临买热度上来）
  late_reheat: 'liquidity',
  crowd_buy_in: 'participation',
  tiny_buy_crowd: 'participation', // T293 最后一分钟涌入的买单大多是超小额（参与结构——与「买前涌入钱包过多」同族：那边量人数、这边量单笔金额结构）
  dust_padded_crowd: 'participation', // T294 最后一分钟买入多为超小额·靠尘埃单凑够（参与结构——T293 的含尘口径互补臂）
  rise_leg_absent: 'entry', // T283 买点正在下跌腿（点位形态——「反弹确认」未成立的接刀形状）
  spike_end_entry: 'entry', // T289 买点是上涨腿的最后一跳（点位形态——涨幅不平衡，整条腿的涨幅就是买点前这一跳）
  rise_leg_too_short: 'entry', // T292 上涨腿不足 30 秒（点位形态——腿刚从低点拉起来、还没站住）
  rise_leg_start_high: 'entry', // T292 上涨腿起点过高（点位形态——腿的起点已较发行价涨超 30%，不是从底部起来的）
  launch_bundle_dom: 'organized', // T295 开盘捆绑块占比过高→断头台（组织性——与 launch_squad 同族，只看 dom 单轴）
  dev_unwound: 'participation', // T304 dev 自买未清仓（参与结构——筹码还在创建者手里）
  // 点位形态：接刀族（尾部接刀 / 恶意砸盘 / crash 数值判序 / crash 形态〔FP48 起，原 BP 门复核〕）
  tail_dip_knife: 'entry', malicious_dump: 'entry', crash_numeric: 'entry', crash_form: 'entry',
  // T259b 空窗分界形状（2026-11-29：腿内空窗分界·买点无动量）
  gap_split: 'entry',
  // famous / 聪明钱行为
  fam_holding: 'famous', fam_harvest: 'famous',
  fam_low_exit: 'famous', fam_early_flip: 'famous', fam_dom_fall: 'famous',
  mm_notorious_holder: 'famous', // T313 续五 做市买点帧门·臭名昭著钱包重仓（notoriousWalletCircPct>=10% ∧ notoriousWalletSupplyPct>=10（A1 K5 5→10）；显式激活）
  mm_giant_buy_block: 'organized', // T313 续七 巨大购买块（单区块买入额>=3.2B（G3 放宽；原 >=3B）「一下子拉盘」；组织性——单一动作撬动整段价格，非逐块推进；显式激活）
  mm_double_giant_block: 'organized', // T313 续三十六 两个最大单块买入额之和（top2BlockBuyBnb>=2.6B「分两次拉」；组织性——两个大捆绑块各顶一段；显式激活）
  mm_big_buyer_dumping: 'dumping', // T313 续十 大单钱包已开始出货（单笔买入>=1.5B 的钱包在那笔之后又卖出>=2笔且最近一笔<=10s；出货——大买家自己在卖；显式激活）
  mm_pure_pair_share: 'organized', // T313 续十七 做市买点帧门·同块成对买入占比过高（bundle2WalletBnbSharePct>=92；买点前的买入几乎全是同块成对的钱包——组织性；显式激活）
  mm_fast_block_pull: 'entry', // T313 续十八 做市买点帧门·区块角度拉盘过快（近 10 个有交易块涨幅 >=50%；点位形态——台阶没走几级价格已上去一大截；显式激活）
  mm_pulse_leg: 'entry', // T313 续十八 做市买点帧门·上涨腿一跳成形（riseConcentrationPct>=98；点位形态——回踩后同一秒没人接盘、下一秒才拉，或一跳型腿；显式激活）
  mm_burst_then_dry: 'entry', // T313 续二十七 做市买点帧门·短时突拉后流动性消减（maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15；点位形态——一波突拉把价格顶上去之后买盘没跟上；显式激活）
  mm_holder_stall: 'participation', // T313 续三十三 做市买点帧门·持有人增长停滞（holderTrendMedianUp==0；参与结构——持有人数已停涨/退出，庄家停手、接力断了；显式激活）
  high_hold_peak_dry: 'entry', // T317 续七 高点站住臂·冲高后流动性缩水（postPeakLiqPct<=8 ∧ athVsLaunchPct>=100 ∧ relTrades60s<=15；点位形态——冲高后流动性缩水、买点还挂在中高位；显式激活）
  high_hold_long_gap: 'liquidity', // T317 续七 高点站住臂·买前长断档（maxTickGapSec>=300；活跃度流动性——中间出现太久断档；显式激活）
  high_hold_60s_band: 'entry', // T317 续八 高点站住臂·60 秒涨幅倒 U 带（chg60Pct<-10 OR chg60Pct>45（A1 K5 由 [0,15] 改 [-10,45]）；点位形态——放行 [-10,45] 抬升带；显式激活）
  high_hold_mean180_premium: 'entry', // T317 续九 高点站住臂·近 180 秒均价升水过高（priceVsMean180Pct>25（A1 K5 12→25）；点位形态——买点价比近 180s 均笔价贵 25% 以上=追在站住后再脉冲顶端；显式激活）
  mm_multi_wallet_bundle: 'participation', // T325 做市买点帧门·多钱包捆绑买盘占比过高（bundle4WalletBuyerSharePct>=60；参与结构——买盘参与者几乎都是多钱包捆绑块里的钱包、缺少真实散户参与；显式激活，仅普通做市币）
  mm_exact_roundtrip: 'anti_cheat', // T326 做市买点帧门·原数买回原数卖回（exactRoundTripSellSharePct>=85（A1 K5 60→85） ∧ crossWalletExactSellCount>=2；反作弊识别——买入的筹码又被原数卖回、同量在钱包间配对搬运=对倒刷量；显式激活，仅普通做市币）
  mm_big_block_buy: 'entry', // T329 做市买点帧门·单块大买单拉盘（maxBlockBuyBnb>=2.6（A1 K5 由 1.35 收紧；T381 前 1.3）；点位形态——一个块的大买单把价格顶上去、买点接在拉盘块顶部；显式激活，仅普通做市币）
  mm_first_block_pump_fade: 'entry', // T334 做市买点帧门·首块急拉后买盘衰减（firstBlockRiseFromLaunchPct>=50 ∧ firstBlockBuyAmountSharePct>=25；点位形态——首块相对发布价就拉起≥50%、首块买额占全部买入≥25%＝首块后买盘衰减；显式激活，仅普通做市币）
  mm_famous_heavy: 'participation', // T335 做市买点帧门·famous 买前参与过重（famousBuySharePct>=12（T381 放宽；原 10）；参与结构——famous 名单钱包已买入 ≥12% 全史买入额、跟单盘把流动性吃掉一块；显式激活，激活方=普通做市币 + 早买确认 + 后段做市）
  high_hold_machine_net_buy: 'organized', // T317 续十二 高点站住臂·买前机器钱包净买入过高（machineNetBuy180>=0.149；组织性协同——机器钱包护盘/吸筹；显式激活，仅 high_hold_retail）
  mm_early_high_ath: 'entry', // T336 做市买点帧门·早买点历史最高涨幅过高（athVsFloorPct>=200（A1 K5 150→200）；点位形态——早买点位已在历史高位/曾冲高回落；显式激活，仅 mm_early_confirm）
  mm_early_low_exact_sell: 'participation', // T337 做市买点帧门·早买前原数卖回占比过低（exactRoundTripSellSharePct<20；参与结构——有卖单但原数卖回占比极低、缺乏原数接盘/纯散卖出货；显式激活，仅 mm_early_confirm）
  mm_early_same_wallet_roundtrip: 'participation', // 2026-12-21 Case 立门·早买前同钱包原数卖回离场（exactRoundTripSellSharePct>=60 ∧ crossWalletExactSellCount==0；参与结构——多数卖单原数卖回且全为同钱包往返=早期买家原数卖回离场、无跨钱包配对；显式激活，A/B 激活方=mm_early_confirm）
  mm_early_huge_block_buy: 'entry', // 2026-12-21 Case 立门·早买巨块买单（maxBlockBuyBnb>=2.42（空档 2.3862~2.6247，按用户裁定抬到 2 以上）；点位形态——单个区块买入额 ≥2.42 BNB 把价格顶上去、买点接在巨块顶部；显式激活，A/B 激活方=mm_early_organic_momentum）
  mm_small_bundle_share_high: 'participation', // T446 做市买点帧门·小额多钱包买入块占比过高（smallBundle5WalletBuyerSharePct>60 ∧ 非豁免（豁免=maxSingleBuyTickBnb>=0.5 ∧ top1HolderCircPct<=20）；参与结构——同块>=5钱包且块内每钱包平均买入<0.2B的小买入块占买入钱包主；显式激活，激活方=做市系六类型）
  mm_post_peak_small_buy_dominant: 'entry', // T448 做市买点帧门·峰后流动性枯竭且峰后买单小额主导（postPeakLiqPct<27 ∧ postPeakSmallBuyShareBnbPct>=20 ∧ postPeakSmallBuyShareCntPct>=70；点位形态——峰后成交已冷且峰后买单几乎全是小额散单、没有像样承接；显式激活，激活方=做市系六类型 + 停用 low_pit 同组）
  epr_gmgn_crowd_high: 'participation', // P-20261221-1450 C1 early_pullback_hold_refined 因子优化·GMGN 聚合路由用户持筹占比过高（gmgnUserPct>=75；参与结构——GMGN 聚合路由用户持筹占比过高、散户独立买盘参与不足；显式激活，仅 early_pullback_hold_refined）
  epr_launch_below_140: 'entry', // P-20261221-2309 early_pullback_hold_refined 第 2 轮价格区间·较发行价涨幅过低（currentVsLaunchPct<140；点位形态——尚未脱离首波成本区、反弹后仍面临套牢盘；显式激活，仅 early_pullback_hold_refined）
  epr_launch_above_240: 'entry', // P-20261221-2309 P-20261222-0230 early_pullback_hold_refined 上界 450→240·较发行价涨幅过高（currentVsLaunchPct>240；点位形态——首波已过度透支、追高回撤风险大；显式激活，仅 early_pullback_hold_refined）
  epr_lifetime_volume_high: 'liquidity', // P-20261222-0006 early_pullback_hold_refined 第 3 轮·买入前全史交易总额过高（lifetimeTradeVolumeBnb>=30；活跃度流动性——全史累计交易额已达 30 BNB 以上、非早期冷启动；显式激活，仅 early_pullback_hold_refined）
  high_hold_rise_concentration_low: 'entry', // P-20261222-0400 高点站住臂·上涨腿涨幅分散（多桶慢爬）（riseConcentrationEndPct<=50.1；点位形态——涨幅分散在多桶=缓慢多波追高；显式激活，仅 high_hold_retail）
  epr_first_block_pump: 'entry', // P-20261222-0335 early_pullback_hold_refined 首块过大（firstBlockRiseFromLaunchPct>=150；点位形态——首块单块较发行价涨 >=150%、主升在单个 block 内完成=首块一把拉完，后回落再启不接；显式激活，仅 early_pullback_hold_refined）
  market_newborn_hot: 'liquidity', // T339 持续上涨臂·市场过热新币过多（marketNewbornCount1h>=98；活跃度流动性——全市场近 1 小时新币过多、低价趋势票被分流；显式激活，持续上涨 / 聪明钱持续上涨 / 疑似弱庄）
  high_hold_thin_roundtrip: 'anti_cheat', // T344 高点站住臂·原数往返微单撑线（exactRoundTripSellSharePct>=60 ∧ crossWalletExactSellCount>=2 ∧ actAvgTradeBnb/marketAvgTradeBnb10m<=0.1（A1 K5 0.3→0.1）；反作弊识别——原数买回原数卖回刷单 ∧ 笔均远低于全市场；显式激活，仅 high_hold_retail）
  high_hold_thin_turnover: 'liquidity', // T344 高点站住臂·高市值低换手空心（marketCap>=12 ∧ actTotalBnb60s/marketCap<0.03；活跃度流动性——市值 ≥12B 但近 60s 成交额不足市值 3%、换手撑不起市值；显式激活，仅 high_hold_retail）
  high_hold_ma60_deep_fall: 'entry', // T348 高点站住臂·买前1分钟均价深跌反抽（priceMa60SlopePct<-15；点位形态——近 60s 均笔价较前 60s 深跌 >15% 后的近 5 秒反弹只是下跌途中反抽；显式激活，仅 high_hold_retail）
  high_hold_near_peak_high_cap: 'entry', // T349 高点站住臂·高市值贴近峰顶（marketCap>=25（A1 K5 20→25） ∧ mcapFromPeakPct<=20；点位形态——高市值买点贴着历史峰顶、没有性价比=高点接盘；显式激活，仅 high_hold_retail）
  high_hold_holder_shrink: 'participation', // T350 高点站住臂·峰后持币人数净减少（门层快照全史 ticks：峰值所在秒持币数 → 买点持币数，Δ<=-5 或降幅<=-10%；参与结构——峰后前期持币者派发、新进散户补不满、高位站不住；显式激活，仅 high_hold_retail）
  mm_thin_main_blocks: 'organized', // T357/T391 做市买点帧门·前期主买波次超小额多钱包捆绑（launchBuyBundleWaves>=2 ∧ launchBundleWaveMinWallets>=8 ∧ launchBundleWaveMaxWalletBnb<=0.17；组织性——最早两个前期捆绑波次块都是超多钱包 × 每钱包超小额=穷庄小资金捆绑、拉不起来倾向同块集中砸盘；显式激活，普通做市币 + 早买待确认）
  mm_tail_quiet: 'liquidity', // T358 做市买点帧门·买点前尾窗买盘空白（tailBuyBnb6s<=0.99；活跃度流动性——买点前最近 6 秒买单额不足 1 BNB=临近买点买盘空白/空块断档、做市币要求持续流动性不能接受；显式激活，仅普通做市币）
  mm_low_block_liquidity: 'liquidity', // T375 做市买点帧门·低单块成交额弱庄（blockLiquidityMedBnb<=0.22，豁免 buyCountRatioPct>=73.9 ∧ bigBuyersCount>=8；活跃度流动性——块数多而单块成交额中位过小=零散小单慢磨弱庄，买盘主导且大户在场豁免；显式激活，仅普通做市币）
  mm_micro_bundle_streak: 'organized', // T383 做市买点帧门·连续小额多钱包捆绑块（microBundleBlockStreak>=3；组织性协同——连续 ≥3 个相邻块每块 ≥6 钱包同时小额买入（每钱包中位 ≤0.08B）=批量钱包脚本循环扫单、买盘非真实散户；显式激活，激活方=做市系四类型）
  mm_first_block_small_bundle: 'organized', // T382 修订 强势做市币·首块多钱包超小额捆绑（launchFirstBlockWallets>=4 ∧ firstBlockBuyMaxWalletBnb<=0.17 ∧ firstBlockBuyTotalBnb>=0.49；组织性——最早一批买入全部是超小额钱包但总额够大=批量小额捆绑；最大值口径，一个大额混两个超小额不误伤；显式激活，仅强势做市币）
  mm_uniform_buy_amount: 'organized', // T389 做市买点帧门·买单额度同区间（单庄分仓）（buyAmountCoreRatio<=2.2 ∧ buyAmountCoreCount>=10；组织性协同——核心带买单全部挤在 ≤2.2 倍区间内=多钱包分仓统一额度买单、无大额与离散；显式激活，激活方=做市系四类型）
  mm_dev_partial_sell: 'participation', // T394 做市买点帧门·dev 自买仓已部分减持（devSelfBuySupplyPct>=7.5 ∧ devHold/devSelfBuy ∈ (50%, 75%]；参与结构——dev 创建交易自买大仓后已卖掉 25%~50%、仍留存 50%~75%=弱庄边拉边出、未来抛压大；显式激活，激活方=做市系四类型）
  mm_no_buyer_after_first_wave: 'participation', // T393 做市买点帧门·首时点大买入后无像样买家（launchFirstSecondBuyBnb>=1.47 ∧ launchPostFirstSecondMaxWalletBuyBnb<0.21；参与结构——首块所在秒买入额大、之后单钱包最大买入 <0.21 BNB=首波之后没有像样买家、只剩小额捆绑；显式激活，仅早买待确认）
  mm_recent_block_rise: 'entry', // T395 做市买点帧门·近期单块急拉（recentMaxBlockRisePct>=40；点位形态——买点前 30s 内已结算块单块收盘涨幅 ≥40%=单块急拉后追高；显式激活，仅 market_maker_late_pit）
  mm_post_peak_dry: 'entry', // T402 续三 做市买点帧门·峰后流动性枯竭（postPeakLiqPct<16；点位形态——峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒 <16%=最大一波流动性过去后买盘枯竭；显式激活，仅 mm_early_confirm）
  mm_first_big_buy_blocks: 'liquidity', // T402 续四 首个大买入块后有交易块数不足（tradedBlkCountSinceFirstBigBuy05<5 OR tradedBlkCountSinceFirstBigBuy08<5；活跃度流动性——首个买入额≥0.5/0.8 BNB 的块起有交易块数不足 5=大买入后还没攒够交易块；显式激活，仅 mm_early_confirm）
  mm_first_big_buy_stale: 'entry', // T402 续五 首个大买入块距今过久（tokenAgeSecSinceFirstBigBuy08 > 20；点位形态——B0=0.8 首个大买入块首笔 tick 至今超过 20s 才呈现做市币形态=真实大额交易后拖太久；显式激活，仅 mm_early_confirm）
  mm_launch_break_big_age: 'entry', // T402 续六 长期交易后破发（minVsFirstPricePct < 0 ∧ tokenAgeSecSinceFirstBigBuy08 > 11；点位形态——历史最低可靠价跌破首笔成交价且 B0=0.8 大买入块距今超 11s；显式激活，仅 mm_early_confirm）
  mm_holder_recent4_no_growth: 'participation', // T404 最近4个有成交块持有者净不增长（holderRecent4BlockNetChange <= 0；参与结构——买点前 4 块持有者净不增长；显式激活，仅 mm_early_confirm）
  mm_holder_fast_drawdown_rebound: 'participation', // T404 持有者快速深回撤又拉回（holderFastDrawdownHit == 1；参与结构——running-peak 回撤 ≥3 ∧ 回撤≤3块 ∧ 拉回≤4块/≤2s ∧ 谷底→收回窗口内单块回升≥5；显式激活，仅 mm_early_confirm）
  high_hold_gap90: 'liquidity', // T405 高点站住臂·交易途中90秒空窗
  high_hold_launch_mcap_dump: 'entry', // T415 高点站住臂·首笔高市值回落（首笔折算市值>25 BNB ∧ earlyReturn<0；点位形态——首笔高市值开盘后回落不是拉升后站住；显式激活，仅 high_hold_retail）（maxTickGapAfter20TradesSec>90 ∧ famousLifetimeBuyBnb<1.0；活跃度流动性——前期20笔后仍出现>90s无成交空窗且非高热famous票；显式激活，仅 high_hold_retail）
  mm_holder_recent4_weak: 'participation', // T422 做市买点帧门·最近4块持有者上涨步数不足（holderTrendRecent4RiseCount < 2（A1 K5 3→2）；参与结构——最近 4 次块间变更中严格上涨步数 ≤1；显式激活，仅普通做市币）
  mm_machine_net_buy_heavy: 'organized', // T424 做市买点帧门·买前机器钱包净买入过重（machineNetBuy180>=0.45；组织性协同——机器钱包 180s 净买入过大；显式激活，仅普通做市币）
  mm_early_real_holders_thin: 'participation', // T430 做市买点帧门·早买真实持币者过少（holdersExSybil<=9；参与结构——剔 sybil 大簇后真实持币钱包 ≤9=筹码未扩散/真实散户参与不足；显式激活，仅 mm_early_confirm）
  high_hold_sell_tick_heavy: 'participation', // T432 高点站住臂·卖笔数占比偏高（buyCountRatioPct<=56.71=全生命周期卖单笔数占比>=43.29%；参与结构——卖单笔数偏密集、承接偏弱；显式激活，仅 high_hold_retail）
  high_hold_act90_heavy: 'entry', // T432 高点站住臂·90秒成交额高位放量后降温（actTotalBnb90s>=6.7491=放量主要发生在30~90s前、最近30s降温；显式激活，仅 high_hold_retail）
  mm_reg_blk_net_buy_weak: 'dumping', // T432 做市买点帧门·最近9秒净买不占优（blkNetBuyRatioPct<=45（A1 K5 50.59→45）=净买未主导、台阶缺接力；显式激活，仅 market_maker_regular_pit）
  mm_reg_act15s_overheated: 'entry', // T432 做市买点帧门·临近买点成交过热（actTotalBnb15s>=8.0（A1 K5 3.9669→8.0）=15秒总成交额过高=追高；显式激活，仅 market_maker_regular_pit）
  mm_reg_post_gap_buy_thin: 'entry', // T432 做市买点帧门·断档后买盘薄（legMaxGapSec>0 ∧ legPostGapBuyBnb<=0.594=真实空档后无买盘接力；显式激活，仅 market_maker_regular_pit）
  mm_reg_launch_bundle_cluster_dom: 'organized', // P-20261222-0400 普通做市币·首买簇独占早期买盘（launchBundleClusterSharePct>=25.2；组织性协同——早期买盘被单一同块首买簇独占、独立接盘少；显式激活，仅 market_maker_regular_pit）
  mm_top2_bundle_hold_low: 'participation', // T423 做市买点帧门·前两大捆绑簇持仓过低（top2BundleClusterHoldCircPct<=12（A1 K5 32.3→12） ∧ famousLifetimeBuyBnb<1.0；参与结构——前两大捆绑簇持仓占流通过低且 famous 买入不足 1 BNB=涨幅靠少数捆绑拉起、散户承接不够；famous 高热 ≥1.0 BNB 豁免；显式激活，仅 market_maker_late_pit）
  mm_early_wave_crowd: 'participation', // loop-20261220-1355Z P-7 原子臂·早买首波钱包拥挤（launchFirstWaveWallets>=20（A1 K5 14→20）；FP144 行为等价拆分）
  mm_early_first_block_pump: 'entry', // loop-20261220-1355Z P-7 原子臂·早买首块脉冲追高（firstBlockRiseFromLaunchPct>=71.84）
  mm_early_weak_momentum: 'entry', // loop-20261220-1355Z P-7 原子臂·早买出生后无跟涨（earlyReturn<=32.45）
  mm_early_never_dipped_floor: 'entry', // loop-20261220-1355Z P-7 原子臂·早买全程高溢价未回踩地板（launchMinVsFloorPct>=59.83）
  mm_early_low_block_net_buy: 'dumping', // loop-20261220-1355Z P-7 原子臂·早买块净买薄（blkNetBuyRatioPct<=15.56）
  mm_early_holders_crowded: 'participation', // loop-20261220-1355Z P-7 原子臂·早买诚实持币钱包拥挤（holdersExDust>=24）
  high_hold_anchor_whale_buy: 'participation', // loop-20261220-1355Z 公共对照臂·高点站住买前大单脉冲（anchor15sMaxBuyBnb>=0.2943118412427969；FP143 未激活）
  mm_late_weak_rebound_pit: 'entry', // loop-20261220-1355Z 公共对照臂·后段做市坑底弱反弹（reboundFromLow5sPct<=14.58；FP143 未激活）
  high_hold_net_buy_negative: 'dumping', // loop-20261221-0018Z base-arms·高点站住主趋势净买比转负（tradesNetBuyRatioLongWin<=0；FP146 未激活）
  mm_early_post_peak_liq_high: 'entry', // loop-20261221-0018Z base-arms·早买无主导启动峰（postPeakLiqPct>=56.8；FP146 未激活）
  mm_early_micro_bundle_single: 'organized', // loop-20261221-0018Z base-arms·早买单块小额捆绑（microBundleBlockStreak>=1；FP146 未激活）
  mm_reg_effective_buyers_thin: 'participation', // loop-20261221-0018Z base-arms·有效独立买家过少（bundledEffBuyers300<=14 AND buyCount60s>=1；FP146 未激活）
  mm_early_block_liq_uniform: 'liquidity', // loop-20261221-0237Z base-arms·早买各块成交额过于均匀（blockLiquidityCv<=0.423；FP147 未激活）
  mm_early_first_block_share_high: 'entry', // loop-20261221-0237Z base-arms·早买首块买盘前置占比过高（firstBlockBuyAmountSharePct>=37.62；FP147 未激活）
  high_hold_sybil_cluster_overhang: 'participation', // loop-20261221-0237Z base-arms·Sybil 大簇持仓过重（sybilClusterHolderCircPct>=18.8；FP147 未激活）
  high_hold_block_liquidity_heavy: 'liquidity', // loop-20261221-0237Z base-arms·每块成交额中位过高（blockLiquidityMedBnb>=0.1988；FP147 未激活）
  high_hold_burst_wave_sell_heavy: 'dumping', // loop-20261221-0635Z base-arms·断流重启 burst 波内累计卖出金额高（burstWaveSellBnb>=3.02；FP149 未激活）
  mm_early_age_since_first_big_buy_recent: 'entry', // loop-20261221-0635Z base-arms·早买首大买入块刚出现即追高（tokenAgeSecSinceFirstBigBuy05<=3.8；FP149 未激活）
  hmct_sybil_cluster_thin: 'participation', // P-20261222-0400 high_momentum_cool_turnover 因子门·sybil 协同簇持筹过薄（sybilClusterHolderCircPct<=7.5 ∧ holdersExSybil<holders 证据门；参与结构——sybil 协同簇持筹过薄=拉升无协同资金承接；显式激活，仅 high_momentum_cool_turnover）
  hmct_chg30_overextended: 'entry',
  confirm_age_stale: 'entry', // P-20261224-0009Z-wp-combo-k mm_early_confirm 显式激活臂·早买确认票龄过老（finite tokenAgeSec >= 8；点位形态——已达 8s 仍未形成普通做市币形态、3s 前提确认大概率失败/实为慢爬高段；显式激活，仅 mm_early_confirm）
  epr_rebound_chase_5s_high: 'entry', // P-20261224-0009Z-wp-combo-k early_pullback policy 显式激活臂·买前5s垂直脉冲追高（finite chg5Pct >= 20；点位形态——买在反弹尖顶而非回踩站稳；显式激活，仅 early_pullback_hold_refined）
  mm_late_shape_broken: 'entry', // P-20261224-0009Z-wp-combo-k late_pit 显式激活臂·严格做市形态连续破位（finite mmShapeBrokenStrictSec >= 5；点位形态——每块有交易/配对/台阶拉盘前提已破坏；显式激活，仅 market_maker_late_pit）
  mm_late_no_pit_drop: 'entry', // P-20261224-0009Z-wp-combo-k late_pit 显式激活臂·全程无回调坑（finite maxBlockDropPct <= 5；点位形态——没有 ≥5% 单块回调，所谓回踩坑不存在、买在直线顶部；显式激活，仅 market_maker_late_pit）
  organic_max_block_buy_wallets_low: 'participation', // P-20261224-0009Z mm_early_organic_momentum 显式激活臂·单块买方广度不足（finite maxBlockBuyWallets <= 4；参与结构——全史单块买入钱包数峰值 ≤4=有机买盘未扩散、少数钱包/小团体承接；显式激活，仅 mm_early_organic_momentum）
  organic_dev_selfbuy_high: 'participation', // P-20261223-1340 mm_early_organic_momentum 显式激活臂·dev开盘自买仓过重（finite devSelfBuySupplyPct >= 7.5；参与结构——开盘 dev 自买大仓形成头顶抛压；显式激活，仅 mm_early_organic_momentum）
  hhr_price_vs_mean180_low: 'entry', // P-20261223-1340 high_hold_retail 显式激活臂·买点贴180秒均笔价无溢价动能（finite priceVsMean180Pct <= 1.56；点位形态——动能耗尽、均笔价附近横盘派发；显式激活，仅 high_hold_retail） // P-20261223-1340 mm_early_organic_momentum 显式激活臂·dev开盘自买仓过重（devSelfBuySupplyPct>=7.5；参与结构；显式激活，仅 mm_early_organic_momentum）
  hmct_holders_ex_dust_low: 'participation', // P-20261223-1340 high_momentum_cool_turnover 显式激活臂·剔尘真实持币人过少（finite holdersExDust <= 21；参与结构——真实持币人数不足、急拉缺散户接力；显式激活，仅 high_momentum_cool_turnover）
  epr_abs_max_block_buy_wallets_low: 'participation', // P-20261223-0157 eprabs 优化臂·单块买方广度不足（finite maxBlockBuyWallets <= 6；参与结构——全史单块买入钱包数峰值 ≤6=从未形成 ≥7 钱包群众买盘块、承接仅靠少数钱包；显式激活，仅 epr_absorption）
  epr_abs_mcap_from_peak_high: 'entry', // P-20261223-0157 epr_absorption 显式激活臂·距峰值回撤过深（finite mcapFromPeakPct >= 40；点位形态——现价距历史最高市值回撤 ≥40%=趋势破位/深套盘持续释放、回踩已非健康洗盘；显式激活，仅 epr_absorption）
  epr_abs_fall_stale: 'entry', // P-20261223-0157 epr_absorption 显式激活臂·下跌腿已持续过久（finite fallLegSec >= 9；点位形态——延续性下跌腿中途承接、卖压未止；显式激活，仅 epr_absorption）
  mm_early_fall_leg_stale: 'entry', // P-20261223-0625 Round0h mm_early_fall_leg_stale（fallLegSec >= 0.55；点位形态——仍处延续性下跌腿（跨 tick/块）的中途承接、卖压未止；显式激活，仅 mm_early_sellpoint）
  mm_early_sellpoint_famous_sell_high: 'dumping', // P-20261222-0625 Round0g 卖点近期 famous 派发过高（finite recentFamousSellBnb > 0.795；砸盘出货——近 60s famous 卖出累计 BNB 过高；显式激活，仅 mm_early_sellpoint）
  high_hold_launch_big_buy_thin: 'participation', // P-20261222-0400 高点站住臂·开盘大买单薄弱（launchBigBuyBnb <= 1.01；参与结构——出生窗内 ≥0.19B 大户合计买入 ≤~1 BNB、无 ≥1 BNB 级主力开局建仓背书；显式激活，仅 high_hold_retail）
  // 通路
  stall_restart: 'pathway',
  // TPA 持仓因子门行（2026-11-29 用户裁定重构：独立门段 FP 之后；category=参与结构——
  //   评分/庄散比就是「有没有像样的买家和主力」的钱包画像版）
  tpa_position: 'participation',
});

/** 门 id → 类别 id（未登记的门返回 null——绝不冒充归类；新门须先登记） */
function factorGateCategory(gateId) {
  return Object.prototype.hasOwnProperty.call(FACTOR_GATE_CATEGORY_BY_ID, gateId)
    ? FACTOR_GATE_CATEGORY_BY_ID[gateId] : null;
}

/**
 * 门 id → 臂码（T253 因子过滤门层：门行三元组 hit/activated/blocked 的单一真相源）。
 * 同一门行可对应多个臂码（fam_holding 两法 / fam_early_flip 双支 / act_low 三分支）；
 * 通路行与值门无臂码（恒不激活）。
 */
const GATE_ARM_CODES = Object.freeze({
  // P-20261224-1510-early-sellpoint-launch-bundle-cluster-dom（FP184：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_sellpoint）
  mm_early_launch_bundle_cluster_dom: ['mm_early_launch_bundle_cluster_dom'],
  // P-20261224-0440Z-r2a A1 refine R2-A 显式激活臂（FP183：仅 policy factorCheckArmActivate 激活才拦；激活方=quiet_hold_low_turnover）
  quiet_hold_post_bigbuy_churn_high: ['quiet_hold_post_bigbuy_churn_high'],
  // P-20261224-0440Z A1 Round2 显式激活臂（FP182；FP183 起 dormant：仅留档、policy 不再激活）
  quiet_hold_mcap_low: ['quiet_hold_mcap_low'],
  quiet_hold_top2_concentrated: ['quiet_hold_top2_concentrated'],
  // P-20261224-0440Z A1 Round2 显式激活臂（FP182：仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  hhr_weak_rebound_low: ['hhr_weak_rebound_low'],
  // P-20261224-0009Z mm_early_organic_momentum 显式激活臂（FP179：仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_organic_momentum）
  organic_max_block_buy_wallets_low: ['organic_max_block_buy_wallets_low'],
  // P-20261223-1340 high_hold_retail 显式激活臂（FP178：仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  hhr_price_vs_mean180_low: ['hhr_price_vs_mean180_low'],
  // P-20261223-1340 high_momentum_cool_turnover 显式激活臂（FP177：仅 policy factorCheckArmActivate 激活才拦；激活方=high_momentum_cool_turnover）
  hmct_holders_ex_dust_low: ['hmct_holders_ex_dust_low'],
  // P-20261223-1340 mm_early_organic_momentum 显式激活臂（FP176：仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_organic_momentum）
  organic_dev_selfbuy_high: ['organic_dev_selfbuy_high'],
  // P-20261224-0009Z-wp-combo-k 四臂（FP180：仅 policy factorCheckArmActivate 激活才拦）
  confirm_age_stale: ['confirm_age_stale'],
  epr_rebound_chase_5s_high: ['epr_rebound_chase_5s_high'],
  mm_late_shape_broken: ['mm_late_shape_broken'],
  mm_late_no_pit_drop: ['mm_late_no_pit_drop'],
  // P-20261223-0157 epr_absorption 优化臂 epr_abs_max_block_buy_wallets_low（FP175：显式激活臂（combo）——仅 policy factorCheckArmActivate 激活才拦；激活方=epr_absorption）
  epr_abs_max_block_buy_wallets_low: ['epr_abs_max_block_buy_wallets_low'],
  // P-20261223-0157 epr_absorption 显式激活臂·距峰值回撤过深（FP175：仅 policy（combo） factorCheckArmActivate 激活才拦；激活方=epr_absorption）
  epr_abs_mcap_from_peak_high: ['epr_abs_mcap_from_peak_high'],  // P-20261223-0157 epr_absorption 显式激活臂（FP173：仅 policy factorCheckArmActivate 激活才拦；激活方=epr_absorption）
  epr_abs_fall_stale: ['epr_abs_fall_stale'],
  // P-20261223-0625 Round0h mm_early_fall_leg_stale（FP172：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_sellpoint）
  mm_early_fall_leg_stale: ['mm_early_fall_leg_stale'],
  // P-20261222-0625 Round0g 卖点近期 famous 派发过高（FP171：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_sellpoint）
  mm_early_sellpoint_famous_sell_high: ['mm_early_sellpoint_famous_sell_high'],
  crowd_buy_in: ['crowd_buy_in'], // T280e 买前涌入钱包过多（FP59）
  fam_holding: ['fam_holding_thin', 'fam_holding_dumping'],
  // T253b 反作弊识别·对倒钱包簇（仅 factorCheckArmActivate 显式激活才拦——见
  // ACTIVATION_ONLY_ARM_CODES；'all'/'cheatOnly' 拦截集零变化）
  wash_wallet: ['wash_wallet_cluster'],
  // T256 参与结构臂（常规臂链——'all' 类型照拦；steady 经 armed 激活）
  holder_trend_loss: ['holder_trend_loss'],
  // T259b 拆单撑盘带（FP53：显式激活臂——wash 同款，见 ACTIVATION_ONLY_ARM_CODES）
  split_buy: ['split_buy_mid'],
  // T259b 空窗分界形状（FP55：显式激活臂——split_buy 同款）
  gap_split: ['gap_split_shape'],
  // T267 老票临买复热（FP58：显式激活臂——仅 steady 激活）
  late_reheat: ['late_reheat'],
  // （T286 清理：T280e 首次接线误写键名 crowd → ['crowd_buy_in']，正确键 crowd_buy_in 另行登记后错键未删——
  //   键集 49≠门行 48，_test_gate_layer A5a 键集锁抓到）
  // T283 买点正在下跌腿（FP60：显式激活臂——同款）
  rise_leg_absent: ['rise_leg_absent'],
  // T289 买点是上涨腿的最后一跳（FP62：显式激活臂——同款）
  spike_end_entry: ['spike_end_entry'],
  // T292 上涨腿不足 30 秒 / 上涨腿起点过高（FP63：显式激活臂——同款）
  rise_leg_too_short: ['rise_leg_too_short'],
  rise_leg_start_high: ['rise_leg_start_high'],
  // T293 最后一分钟涌入的买单大多是超小额（FP64：显式激活臂——同款）
  tiny_buy_crowd: ['tiny_buy_crowd'],
  // T294 最后一分钟买入多为超小额·靠尘埃单凑够（FP65：显式激活臂——同款；与上一臂互补）
  dust_padded_crowd: ['dust_padded_crowd'],
  // T295 开盘捆绑块占比过高→断头台（FP66：显式激活臂——同款）
  launch_bundle_dom: ['launch_bundle_dom'],
  // T304 dev 自买未清仓（FP67：显式激活臂——同款；激活方=steady / 弱庄）
  dev_unwound: ['dev_unwound'],
  // T313 续四 做市买点帧门·买前卖压偏重（FP70：显式激活臂——仅 policy factorCheckArmActivate 激活才拦）
  mm_heavy_sell_pressure: ['mm_heavy_sell_pressure'],
  // T313 续五 做市买点帧门·臭名昭著钱包重仓（FP71：显式激活臂——仅 policy factorCheckArmActivate 激活才拦）
  mm_notorious_holder: ['mm_notorious_holder'],
  // T313 续七 巨大购买块（FP73：显式激活臂——仅 policy factorCheckArmActivate 激活才拦）
  mm_giant_buy_block: ['mm_giant_buy_block'],
  // T313 续三十六 两个最大单块买入额之和（FP83：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_double_giant_block: ['mm_double_giant_block'],
  // T313 续十 大单钱包已开始出货（FP74：显式激活臂——仅 policy factorCheckArmActivate 激活才拦）
  mm_big_buyer_dumping: ['mm_big_buyer_dumping'],
  // T313 续十三 前期买家已跑光（FP75：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=famous 冷寂坑 / 信念坑）
  prior_buyers_gone: ['prior_buyers_gone'],
  // T313 续十七 做市买点帧门·同块成对买入占比过高（FP76：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=新做市类型）
  mm_pure_pair_share: ['mm_pure_pair_share'],
  // T313 续十八 做市买点帧门·两条点位形态臂（FP77：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_fast_block_pull: ['mm_fast_block_pull'],
  mm_pulse_leg: ['mm_pulse_leg'],
  // T313 续二十七 做市买点帧门·短时突拉后流动性消减（FP80：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_burst_then_dry: ['mm_burst_then_dry'],
  // T313 续三十三 做市买点帧门·持有人增长停滞（FP81：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_holder_stall: ['mm_holder_stall'],
  // T317 续七 高点站住臂·冲高后流动性缩水（FP84：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_peak_dry: ['high_hold_peak_dry'],
  // T317 续七 高点站住臂·买前长断档（FP84：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_long_gap: ['high_hold_long_gap'],
  // T325 做市买点帧门·多钱包捆绑买盘占比过高（FP86：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_multi_wallet_bundle: ['mm_multi_wallet_bundle'],
  // T317 续八 高点站住臂·60 秒涨幅倒 U 带（FP87：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_60s_band: ['high_hold_60s_band'],
  // T326 做市买点帧门·原数买回原数卖回（FP88：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_exact_roundtrip: ['mm_exact_roundtrip'],
  // T329 做市买点帧门·单块大买单拉盘（FP89：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_big_block_buy: ['mm_big_block_buy'],
  // T317 续九 高点站住臂·近 180 秒均价升水过高（FP90：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_mean180_premium: ['high_hold_mean180_premium'],
  // T334 做市买点帧门·首块急拉后买盘衰减（FP91：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_first_block_pump_fade: ['mm_first_block_pump_fade'],
  // T335 做市买点帧门·famous 买前参与过重（FP92：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币 + 早买确认）
  mm_famous_heavy: ['mm_famous_heavy'],
  // T317 续十二 高点站住臂·买前机器钱包净买入过高（FP93：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_machine_net_buy: ['high_hold_machine_net_buy'],
  // T336 做市买点帧门·早买点历史最高涨幅过高（FP94：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_confirm）
  mm_early_high_ath: ['mm_early_high_ath'],
  // T337 做市买点帧门·早买前原数卖回占比过低（FP95：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_confirm）
  mm_early_low_exact_sell: ['mm_early_low_exact_sell'],
  // T339 持续上涨臂·市场过热新币过多（FP96：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=持续上涨 / 聪明钱持续上涨 / 疑似弱庄）
  market_newborn_hot: ['market_newborn_hot'],
  // T344 高点站住臂·原数往返微单撑线 / 高市值低换手空心（FP99：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_thin_roundtrip: ['high_hold_thin_roundtrip'],
  high_hold_thin_turnover: ['high_hold_thin_turnover'],
  // T348 高点站住臂·买前1分钟均价深跌反抽（FP100：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_ma60_deep_fall: ['high_hold_ma60_deep_fall'],
  // T349 高点站住臂·高市值贴近峰顶（FP101：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_near_peak_high_cap: ['high_hold_near_peak_high_cap'],
  // T350 高点站住臂·峰后持币人数净减少（FP102：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_holder_shrink: ['high_hold_holder_shrink'],
  // T357 做市买点帧门·前期两主买区块金额过小（FP106：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币 + mm_early_confirm）
  mm_thin_main_blocks: ['mm_thin_main_blocks'],
  // T358 做市买点帧门·买点前尾窗买盘空白（FP108：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_tail_quiet: ['mm_tail_quiet'],
  // T375 做市买点帧门·低单块成交额弱庄（FP114：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_low_block_liquidity: ['mm_low_block_liquidity'],
  // T383 做市买点帧门·连续小额多钱包捆绑块（FP117：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=做市系四类型）
  mm_micro_bundle_streak: ['mm_micro_bundle_streak'],
  // T382 强势做市币·首块多钱包小额捆绑（FP118：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=强势做市币）
  mm_first_block_small_bundle: ['mm_first_block_small_bundle'],
  // T389 做市买点帧门·买单额度同区间（单庄分仓）（FP122：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=做市系四类型）
  mm_uniform_buy_amount: ['mm_uniform_buy_amount'],
  // T394 做市买点帧门·dev 自买仓已部分减持（FP126：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=做市系四类型）
  mm_dev_partial_sell: ['mm_dev_partial_sell'],
  // T393 做市买点帧门·首时点大买入后无像样买家（FP127：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）
  mm_no_buyer_after_first_wave: ['mm_no_buyer_after_first_wave'],
  // T395 做市买点帧门·近期单块急拉（FP128：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=仅后段做市）
  mm_recent_block_rise: ['mm_recent_block_rise'],
  // T402 续三 做市买点帧门·峰后流动性枯竭（FP129：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）
  mm_post_peak_dry: ['mm_post_peak_dry'],
  // T402 续四 首个大买入块后有交易块数不足（FP130：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）
  mm_first_big_buy_blocks: ['mm_first_big_buy_blocks'],
  // T402 续五 首个大买入块距今过久（FP131：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）
  mm_first_big_buy_stale: ['mm_first_big_buy_stale'],
  // T402 续六 长期交易后破发（FP132：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）
  mm_launch_break_big_age: ['mm_launch_break_big_age'],
  // T404 最近4个有成交块持有者净不增长（FP133：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）
  mm_holder_recent4_no_growth: ['mm_holder_recent4_no_growth'],
  // T404 持有者快速深回撤又拉回（FP133：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）
  mm_holder_fast_drawdown_rebound: ['mm_holder_fast_drawdown_rebound'],
  // T405 高点站住臂·交易途中90秒空窗（FP134：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_gap90: ['high_hold_gap90'],
  // T415 高点站住臂·首笔高市值回落（FP136：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_launch_mcap_dump: ['high_hold_launch_mcap_dump'],
  // T422 做市买点帧门·最近4块持有者上涨步数不足（FP137：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_holder_recent4_weak: ['mm_holder_recent4_weak'],
  // T423 做市买点帧门·前两大捆绑簇持仓过低（FP138/FP139 famous 高热线：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=后段做市）
  mm_top2_bundle_hold_low: ['mm_top2_bundle_hold_low'],
  // T424 做市买点帧门·买前机器钱包净买入过重（FP140：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）
  mm_machine_net_buy_heavy: ['mm_machine_net_buy_heavy'],
  // T430 做市买点帧门·早买真实持币者过少（FP141：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_confirm）
  mm_early_real_holders_thin: ['mm_early_real_holders_thin'],
  // T432 高点站住 / 普通做市币 5 条显式激活门控（FP142）
  high_hold_sell_tick_heavy: ['high_hold_sell_tick_heavy'],
  high_hold_act90_heavy: ['high_hold_act90_heavy'],
  mm_reg_blk_net_buy_weak: ['mm_reg_blk_net_buy_weak'],
  mm_reg_act15s_overheated: ['mm_reg_act15s_overheated'],
  mm_reg_post_gap_buy_thin: ['mm_reg_post_gap_buy_thin'],
  // loop-20261220-1355Z 公共对照臂（FP143，未激活；仅 policy factorCheckArmActivate 显式列出才拦）
  mm_early_wave_crowd: ['mm_early_wave_crowd'],
  mm_early_first_block_pump: ['mm_early_first_block_pump'],
  mm_early_weak_momentum: ['mm_early_weak_momentum'],
  mm_early_never_dipped_floor: ['mm_early_never_dipped_floor'],
  mm_early_low_block_net_buy: ['mm_early_low_block_net_buy'],
  mm_early_holders_crowded: ['mm_early_holders_crowded'],
  high_hold_anchor_whale_buy: ['high_hold_anchor_whale_buy'],
  mm_late_weak_rebound_pit: ['mm_late_weak_rebound_pit'],
  // loop-20261221-0018Z base-arms（FP146，未激活；仅 policy factorCheckArmActivate 显式列出才拦）
  high_hold_net_buy_negative: ['high_hold_net_buy_negative'],
  mm_early_post_peak_liq_high: ['mm_early_post_peak_liq_high'],
  mm_early_micro_bundle_single: ['mm_early_micro_bundle_single'],
  mm_reg_effective_buyers_thin: ['mm_reg_effective_buyers_thin'],
  // loop-20261221-0237Z base-arms（FP147，未激活；仅 policy factorCheckArmActivate 显式列出才拦）
  mm_early_block_liq_uniform: ['mm_early_block_liq_uniform'],
  mm_early_first_block_share_high: ['mm_early_first_block_share_high'],
  high_hold_sybil_cluster_overhang: ['high_hold_sybil_cluster_overhang'],
  high_hold_block_liquidity_heavy: ['high_hold_block_liquidity_heavy'],
  // loop-20261221-0635Z base-arms（FP149，未激活；仅 policy factorCheckArmActivate 显式列出才拦）
  high_hold_burst_wave_sell_heavy: ['high_hold_burst_wave_sell_heavy'],
  mm_early_age_since_first_big_buy_recent: ['mm_early_age_since_first_big_buy_recent'],
  // 2026-12-21 Case 立门（FP150：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；A/B 激活方=mm_early_confirm）
  mm_early_same_wallet_roundtrip: ['mm_early_same_wallet_roundtrip'],
  // 2026-12-21 Case 立门（FP151：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；A/B 激活方=mm_early_organic_momentum）
  mm_early_huge_block_buy: ['mm_early_huge_block_buy'],
  // T446 做市买点帧门·小额多钱包买入块占比过高（FP152：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=做市系六类型）
  mm_small_bundle_share_high: ['mm_small_bundle_share_high'],
  // T448 做市买点帧门·峰后流动性枯竭且峰后买单小额主导（FP153：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=做市系六类型 + 停用 low_pit 同组）
  mm_post_peak_small_buy_dominant: ['mm_post_peak_small_buy_dominant'],
  // P-20261221-1450 C1 early_pullback_hold_refined 因子优化（显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=early_pullback_hold_refined）
  epr_gmgn_crowd_high: ['epr_gmgn_crowd_high'],
  // P-20261221-2309 early_pullback_hold_refined 第 2 轮价格区间（显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=early_pullback_hold_refined）
  epr_launch_below_140: ['epr_launch_below_140'],
  epr_launch_above_240: ['epr_launch_above_240'],
  // P-20261222-0006 early_pullback_hold_refined 第 3 轮全史交易额（显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=early_pullback_hold_refined）
  epr_lifetime_volume_high: ['epr_lifetime_volume_high'],
  // P-20261222-0335 early_pullback_hold_refined 首块过大（显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=early_pullback_hold_refined）
  epr_first_block_pump: ['epr_first_block_pump'],
  // P-20261222-0400-reg-launch-bundle 普通做市币·首买簇独占早期买盘（FP162：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=market_maker_regular_pit）
  mm_reg_launch_bundle_cluster_dom: ['mm_reg_launch_bundle_cluster_dom'],
  // P-20261222-0400 高点站住臂·开盘大买单薄弱（FP163：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_launch_big_buy_thin: ['high_hold_launch_big_buy_thin'],
  // P-20261222-0400 high_hold_retail 上涨腿涨幅分散臂（显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  high_hold_rise_concentration_low: ['high_hold_rise_concentration_low'],
  // P-20261222-0400 high_momentum_cool_turnover 因子门·sybil 协同簇持筹过薄（FP166：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_momentum_cool_turnover）
  hmct_sybil_cluster_thin: ['hmct_sybil_cluster_thin'],
  // P-20261222-0400 high_momentum_cool_turnover 显式激活臂·30 秒涨幅过热（FP167：显式激活臂——仅 policy factorCheckArmActivate 激活才拦；激活方=high_momentum_cool_turnover）
  hmct_chg30_overextended: ['hmct_chg30_overextended'],
});

/** T253b 显式激活臂集（2026-11-28）：这些臂码**不进常规臂链拦截**（'all'/'cheatOnly'
 *  filterArmsByClass 天然不含——wash 不 push 进 arms，只在 allow 模式经调用方并入
 *  候选集）；gateActivated 对它们的非 allow 路径恒 false（activated 语义诚实：显示
 *  激活=真可拦）。当前唯一成员=wash_wallet_cluster。 */
const _ACTIVATION_ONLY_ARM_CODES_BASE = new Set(['wash_wallet_cluster', 'split_buy_mid', 'gap_split_shape', 'late_reheat', 'crowd_buy_in', 'rise_leg_absent', 'spike_end_entry', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'mm_heavy_sell_pressure', 'mm_notorious_holder', 'mm_giant_buy_block', 'mm_double_giant_block', 'mm_big_buyer_dumping', 'prior_buyers_gone', 'mm_pure_pair_share', 'mm_fast_block_pull', 'mm_pulse_leg', 'mm_burst_then_dry', 'mm_holder_stall', 'high_hold_peak_dry', 'high_hold_long_gap', 'mm_multi_wallet_bundle', 'high_hold_60s_band', 'mm_exact_roundtrip', 'mm_big_block_buy', 'high_hold_mean180_premium', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'high_hold_machine_net_buy', 'mm_early_high_ath', 'mm_early_low_exact_sell', 'market_newborn_hot', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump', 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended']);
// P-20261222-0625 Round0g 显式激活臂前置（保留旧字面量尾部顺序锁；新增臂仅 armed allow 生效）
const ACTIVATION_ONLY_ARM_CODES = new Set(['mm_early_launch_bundle_cluster_dom', 'quiet_hold_post_bigbuy_churn_high', 'quiet_hold_mcap_low', 'quiet_hold_top2_concentrated', 'hhr_weak_rebound_low', 'organic_max_block_buy_wallets_low', 'hhr_price_vs_mean180_low', 'hmct_holders_ex_dust_low', 'organic_dev_selfbuy_high', 'confirm_age_stale', 'epr_rebound_chase_5s_high', 'mm_late_shape_broken', 'mm_late_no_pit_drop', 'epr_abs_max_block_buy_wallets_low', 'epr_abs_mcap_from_peak_high', 'epr_abs_fall_stale', 'mm_early_fall_leg_stale', 'mm_early_sellpoint_famous_sell_high', ..._ACTIVATION_ONLY_ARM_CODES_BASE]);
/** T325/T326/T329 前提确认帧补门跳过的臂码：mm_early_confirm 的确认帧补门按普通做市币 policy 过门，
 *  但这些臂只约束普通做市币自己的买点帧——早买确认帧上的同一形状是早买赢家（T325 多钱包捆绑：三窗确认
 *  持仓 7 笔 +1.955B；T326 原数往返：早买帧命中 2 回合 0 胜仅小样本；T329 单块大买单：早买帧命中 14 回合
 *  8 胜 Σ+0.112 B，方向不一致——同为只约束普通做市币触发帧的臂）。
 *  `_premiseConfirmGate` 经 stripConfirmGateSkipArms 从确认帧 policy 剔除；普通触发帧不受影响（policy 原样）。 */
const CONFIRM_GATE_SKIP_ARM_CODES = new Set(['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy']);
/** T376 常规臂链臂码全集（非 ACTIVATION_ONLY：由 GATE_ARM_CODES 派生，单一真相源）——
 *  pruneInactiveArms 用：armed 模式 allow 集若无常规臂码，整条常规臂链不参与拦截可跳过计算。 */
const REGULAR_ARM_CODES = new Set(
  Object.values(GATE_ARM_CODES).flat().filter((c) => !ACTIVATION_ONLY_ARM_CODES.has(c)),
);

function stripConfirmGateSkipArms(policy) {
  if (!policy || !Array.isArray(policy.factorCheckArmActivate)) return policy;
  if (!policy.factorCheckArmActivate.some((c) => CONFIRM_GATE_SKIP_ARM_CODES.has(c))) return policy;
  return { ...policy, factorCheckArmActivate: policy.factorCheckArmActivate.filter((c) => !CONFIRM_GATE_SKIP_ARM_CODES.has(c)) };
}

/** famous 族 reason 码（filterArmsByClass 的 famousReason 通道） */
const FAMOUS_REASON_CODES = new Set(['fam_holding_thin', 'fam_holding_dumping']);

/**
 * 门在本信号 pointType policy 下是否**激活**（静态，与命中与否无关——T253「不同的
 * pointType 激活的因子过滤门并不一致」）：把该门的臂码喂给决策核 filterArmsByClass
 * 同一个过滤（armClass 作弊类过滤 + 臂差集），能产出拒因=激活。多码门任一臂码存活
 * 即激活（独舞豁免 fam_holding_thin 后 dumping 仍可拦）。零臂码门（通路/值门）恒 false。
 */
function gateActivated(gateId, armClass, exempt, allow = null, addOnly = null) {
  const codes = GATE_ARM_CODES[gateId];
  if (!codes || codes.length === 0) return false;
  // T286 事故修复（2026-12-01）：本函数的唯一调用方 finalizeGateRows 传入的是 gatePolicy.exempt=new Set(...)
  // ——原 allow 分支直接 exempt.includes（Set 无此方法）→ TypeError「exempt.includes is not a function」，
  // 整个 evaluateFactorPreBuy 抛异常被 service fail-open 放行（非 allow 分支用 [...exempt] 展开无恙）。
  // 仅「臂差集 ∧ 显式激活臂集」同在的类型踩中（unfired 自 T282 起）：T282/T283/T285 三次 unfired 集合
  // 回测因子门异常 105/105/72 条、unfired 信号全臂链失效。统一归一为数组。
  const ex = Array.isArray(exempt) ? exempt : (exempt ? [...exempt] : []);
  // T253b factorCheckArmActivate（skip+显式激活臂集=替换式）：只认 allow 内臂码（差集仍可撤）
  if (allow) return codes.some((c) => allow.includes(c) && !ex.includes(c));
  // 显式激活臂门（码全在 ACTIVATION_ONLY）：替换式之外——常规路径恒不激活（不进常规臂链拦截集
  // ——'all'/'cheatOnly' 零变化；activated 语义诚实：显示激活=真可拦）；**叠加式**（addOnly：全臂链
  // 类型 + factorCheckArmActivate，T286）=在 addOnly 内且未被差集撤才激活
  const only = codes.filter((c) => ACTIVATION_ONLY_ARM_CODES.has(c));
  if (only.length === codes.length) {
    return !!(addOnly && addOnly.length) && only.some((c) => addOnly.includes(c) && !ex.includes(c));
  }
  return filterArmsByClass({
    arms: codes.slice(),
    actLevel: codes.includes('act_low') ? 'low' : null,
    pvpReason: codes.includes('pvp_no_big_participation') ? 'pvp_no_big_participation' : null,
    tailReason: codes.includes('act_tail_flat') ? 'act_tail_flat' : null,
    famousReason: codes.find((c) => FAMOUS_REASON_CODES.has(c)) || null,
  }, armClass, ex).reason !== null;
}

/**
 * 门行三元组收口（T253）：hit=原始判定（臂自身判据含臂内豁免腿，与 policy 无关）；
 * activated=本类型 policy 下该门是否有可拦臂码；blocked=hit ∧ 命中码在本信号有效拦截
 * 集内（effArms ∪ {reason}——pvp 的码只经 reason 通道拦截）。不变式
 * `pass === !gates.some(r => r.blocked)`。趋势值门（group trend）不经此（hit 恒 null）。
 */
function finalizeGateRows(rows, gatePolicy) {
  const policy = gatePolicy || {};
  const blocking = Array.isArray(policy.blocking) ? policy.blocking : [];
  const reason = policy.reason ?? null;
  return rows.map((row) => {
    if (row.group === 'trend') return row;
    const codes = GATE_ARM_CODES[row.id] || [];
    const { hitCode, ...rest } = row;
    const hit = rest.hit === true;
    return {
      ...rest,
      // code：单码门=该码；多码门=实际命中的那一支（未命中 null）
      code: codes.length === 1 ? codes[0] : (hit ? (hitCode || codes[0] || null) : null),
      activated: gateActivated(row.id, policy.armClass ?? null, policy.exempt ?? null, policy.allow ?? null, policy.addOnly ?? null),
      blocked: hit && codes.some((c) => c === reason || blocking.includes(c)),
      source: 'gate',
      group: 'fp',
    };
  });
}

function buildFactorGates(parts) {
  const d = (v, unit = '') => (v === null || v === undefined ? '-' : `${v}${unit}`);
  const g = [];
  // P-20261224-1510-early-sellpoint-launch-bundle-cluster-dom 显式激活臂 mm_early_launch_bundle_cluster_dom（finite launchBundleClusterSharePct >= 27.6；读 fire 因子表透传）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'launchBundleClusterSharePct')
      ? parts.trendFactors.launchBundleClusterSharePct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT;
    g.push({
      id: 'mm_early_launch_bundle_cluster_dom', label: '做市买点帧门·早买首买簇独占早期买盘',
      value: `出生窗首买簇占比${num !== null ? ` ${num}%` : ' —'}`,
      line: `launchBundleClusterSharePct >= ${MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT}（出生窗（首 tick 起 90s）内尘线合格首买钱包数最多的同块首买簇买入 BNB ÷ 出生窗总买入 BNB ×100；选块主键=尘线合格首买钱包数最多（并列→该块首买 BNB 合计大→块号小），分子=该块合格钱包首买 BNB 合计；高=早期买盘被单一同块首买簇独占、独立接盘方少 → 拒；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate，仅 mm_early_sellpoint）`,
      hit,
    });
  }
  // P-20261224-0440Z-r2a quiet_hold_low_turnover 显式激活臂 quiet_hold_post_bigbuy_churn_high（finite tradesPerSecSinceFirstBigBuy05 >= 0.33）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'tradesPerSecSinceFirstBigBuy05')
      ? parts.trendFactors.tradesPerSecSinceFirstBigBuy05 : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS;
    g.push({
      id: 'quiet_hold_post_bigbuy_churn_high', label: '活跃度流动性·首个大买单后换手仍高',
      value: `首笔大买单后成交速率${num !== null ? ` ${num} 笔/秒` : ' —'}`,
      line: `tradesPerSecSinceFirstBigBuy05 >= ${QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS}（首个 ≥0.5 BNB 大买单后成交速率仍 ≥1/3 笔/秒≈每 3 秒 1 笔=仍在持续换手/派发、不符合安静站住·低换手；mustKeep 最大值 0.29 留余量；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 quiet_hold_low_turnover）`,
      hit,
    });
  }
  // P-20261224-0440Z quiet_hold_low_turnover 显式激活臂 quiet_hold_mcap_low（finite marketCap <= 15；FP183 起 dormant）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'marketCap')
      ? parts.trendFactors.marketCap : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= QUIET_HOLD_MCAP_LOW_MAX_BNB;
    g.push({
      id: 'quiet_hold_mcap_low', label: '活跃度流动性·安静站住买点市值过小',
      value: `当前市值${num !== null ? ` ${num} BNB` : ' —'}`,
      line: `marketCap <= ${QUIET_HOLD_MCAP_LOW_MAX_BNB}（安静低换手买点当前市值 ≤15 BNB ≈ $11k 的死水微盘、盘口无深度；6 只 qhlt 金狗市值 16.13~23.70 不受误伤；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 quiet_hold_low_turnover）`,
      hit,
    });
  }
  // P-20261224-0440Z quiet_hold_low_turnover 显式激活臂 quiet_hold_top2_concentrated（finite top2HolderCircPct >= 20）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'top2HolderCircPct')
      ? parts.trendFactors.top2HolderCircPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT;
    g.push({
      id: 'quiet_hold_top2_concentrated', label: '参与结构·前两大持币集中度过高',
      value: `前两大持币占流通${num !== null ? ` ${num}%` : ' —'}`,
      line: `top2HolderCircPct >= ${QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT}（前两大持币合计 ≥20% 流通=派发悬顶/庄家止盈盘；6 只 qhlt 金狗 top2 9.0~17.8 保留；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 quiet_hold_low_turnover）`,
      hit,
    });
  }
  // P-20261224-0440Z high_hold_retail 显式激活臂 hhr_weak_rebound_low（finite reboundFromLow5sPct <= 7）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'reboundFromLow5sPct')
      ? parts.trendFactors.reboundFromLow5sPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= HHR_WEAK_REBOUND_LOW_MAX_PCT;
    g.push({
      id: 'hhr_weak_rebound_low', label: '点位形态·买点前5秒自低点弱反弹',
      value: `前5s自低点反弹${num !== null ? ` ${num}%` : ' —'}`,
      line: `reboundFromLow5sPct <= ${HHR_WEAK_REBOUND_LOW_MAX_PCT}（买点前 5 秒自低点反弹 ≤7%=买点仍贴近期低点/阴跌无承接=假站住；我是羊 rebound 10.34 保留；无可靠价/null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 high_hold_retail）`,
      hit,
    });
  }
  // P-20261224-0009Z mm_early_organic_momentum 显式激活臂 organic_max_block_buy_wallets_low（finite maxBlockBuyWallets <= 4）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'maxBlockBuyWallets')
      ? parts.trendFactors.maxBlockBuyWallets : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX;
    g.push({
      id: 'organic_max_block_buy_wallets_low', label: '参与结构·单块买方广度不足',
      value: `单块买入钱包数峰值${num !== null ? ` ${num}` : ' —'}`,
      line: `maxBlockBuyWallets <= ${ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX}（全史单块买入钱包数峰值 ≤4=从未出现 ≥5 钱包群众买盘块、有机早买动量靠少数钱包/小团体承接；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 mm_early_organic_momentum）`,
      hit,
    });
  }
  // P-20261223-1340 high_hold_retail 显式激活臂 hhr_price_vs_mean180_low（finite priceVsMean180Pct <= 1.56）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'priceVsMean180Pct')
      ? parts.trendFactors.priceVsMean180Pct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= HHR_PRICE_VS_MEAN180_LOW_MAX_PCT;
    g.push({
      id: 'hhr_price_vs_mean180_low', label: '点位形态·买点贴180秒均笔价无溢价动能',
      value: `较180s均笔价${num !== null ? ` ${num}%` : ' —'}`,
      line: `priceVsMean180Pct <= ${HHR_PRICE_VS_MEAN180_LOW_MAX_PCT}（买点价较近180秒可靠成交均笔价升水 <=1.56%=上涨动能耗尽、均笔价附近横盘派发；与现有 high_hold_mean180_premium >${HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT}% 高端互补；无180s均价/null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 high_hold_retail）`,
      hit,
    });
  }
  // P-20261223-1340 high_momentum_cool_turnover 显式激活臂 hmct_holders_ex_dust_low（finite holdersExDust <= 21）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'holdersExDust')
      ? parts.trendFactors.holdersExDust : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= HMCT_HOLDERS_EX_DUST_LOW_MAX;
    g.push({
      id: 'hmct_holders_ex_dust_low', label: '参与结构·剔尘真实持币人过少',
      value: `剔尘持币人${num !== null ? ` ${num}` : ' —'}`,
      line: `holdersExDust <= ${HMCT_HOLDERS_EX_DUST_LOW_MAX}（剔除尘埃仓后的真实持币人数 <=21=急拉缺散户接力盘、高位换手停顿后无承接；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 high_momentum_cool_turnover）`,
      hit,
    });
  }
  // P-20261223-1340 mm_early_organic_momentum 显式激活臂 organic_dev_selfbuy_high（finite devSelfBuySupplyPct >= 7.5）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'devSelfBuySupplyPct')
      ? parts.trendFactors.devSelfBuySupplyPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT;
    g.push({
      id: 'organic_dev_selfbuy_high', label: '参与结构·dev开盘自买仓过重',
      value: `dev自买占总供应${num !== null ? ` ${num}%` : ' —'}`,
      line: `devSelfBuySupplyPct >= ${ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT}（创建交易内 dev 自买 >= 总供应 7.5%=头顶抛压重、拉盘后 dev 派发无人承接；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 mm_early_organic_momentum）`,
      hit,
    });
  }
  // P-20261224-0009Z-wp-combo-k 显式激活臂 confirm_age_stale（tokenAgeSec >= 8）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'tokenAgeSec')
      ? parts.trendFactors.tokenAgeSec : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= CONFIRM_AGE_STALE_MIN_SEC;
    g.push({
      id: 'confirm_age_stale', label: '点位形态·早买确认票龄过老',
      value: `票龄${num !== null ? ` ${num}s` : ' —'}`,
      line: `tokenAgeSec >= ${CONFIRM_AGE_STALE_MIN_SEC}（早买待确认应为启动早窗；已 ≥8s 仍未形成普通做市币形态=3s 前提确认大概率失败/买入实为慢爬高段；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 mm_early_confirm）`,
      hit,
    });
  }
  // P-20261224-0009Z-wp-combo-k 显式激活臂 epr_rebound_chase_5s_high（chg5Pct >= 20）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'chg5Pct')
      ? parts.trendFactors.chg5Pct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= EP_REBOUND_CHASE_5S_HIGH_MIN_PCT;
    g.push({
      id: 'epr_rebound_chase_5s_high', label: '点位形态·买前5s垂直脉冲追高',
      value: `5s涨幅${num !== null ? ` ${num}%` : ' —'}`,
      line: `chg5Pct >= ${EP_REBOUND_CHASE_5S_HIGH_MIN_PCT}（回踩站住再启类型买在 5s 垂直脉冲尖顶而非回踩站稳；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 early_pullback_hold_refined）`,
      hit,
    });
  }
  // P-20261224-0009Z-wp-combo-k 显式激活臂 mm_late_shape_broken（mmShapeBrokenStrictSec >= 5）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'mmShapeBrokenStrictSec')
      ? parts.trendFactors.mmShapeBrokenStrictSec : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= MM_LATE_SHAPE_BROKEN_MIN_SEC;
    g.push({
      id: 'mm_late_shape_broken', label: '点位形态·严格做市形态连续破位',
      value: `形态破位${num !== null ? ` ${num}s` : ' —'}`,
      line: `mmShapeBrokenStrictSec >= ${MM_LATE_SHAPE_BROKEN_MIN_SEC}（做市严格形态连续破位 ≥5s=每块有交易/配对买入/台阶拉盘前提已破坏；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 market_maker_late_pit）`,
      hit,
    });
  }
  // P-20261224-0009Z-wp-combo-k 显式激活臂 mm_late_no_pit_drop（maxBlockDropPct <= 5）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'maxBlockDropPct')
      ? parts.trendFactors.maxBlockDropPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= MM_LATE_NO_PIT_DROP_MAX_PCT;
    g.push({
      id: 'mm_late_no_pit_drop', label: '点位形态·全程无回调坑',
      value: `最大单块跌幅${num !== null ? ` ${num}%` : ' —'}`,
      line: `maxBlockDropPct <= ${MM_LATE_NO_PIT_DROP_MAX_PCT}（全程无 ≥5% 单块回调=所谓回踩坑不存在、买在无回调拉升顶部；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 market_maker_late_pit）`,
      hit,
    });
  }
  // P-20261223-0157 eprabs 优化臂 epr_abs_max_block_buy_wallets_low（maxBlockBuyWallets <= 6；读 fire 因子表透传）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'maxBlockBuyWallets')
      ? parts.trendFactors.maxBlockBuyWallets : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX;
    g.push({
      id: 'epr_abs_max_block_buy_wallets_low', label: '回踩承接买点帧门·单块买方广度不足',
      value: `单块买入钱包峰值${num !== null ? ` ${num}` : ' —'}`,
      line: `maxBlockBuyWallets <= ${EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX}（全史单块买入钱包数最大值 <=5=从未出现 ≥6 钱包群众买盘块、承接仅靠少数钱包，按门语义拒绝；0 有证据零值被拒；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 epr_absorption）`,
      hit,
    });
  }
  // P-20261223-0157 epr_absorption 显式激活臂 epr_abs_mcap_from_peak_high（mcapFromPeakPct >= 40；读 fire 因子表透传）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'mcapFromPeakPct')
      ? parts.trendFactors.mcapFromPeakPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT;
    g.push({
      id: 'epr_abs_mcap_from_peak_high', label: '回踩承接买点帧门·距峰值回撤过深',
      value: `距峰回撤${num !== null ? ` ${num}%` : ' —'}`,
      line: `mcapFromPeakPct >= ${EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT}（现价距历史最高市值回撤 >=40%=趋势破位/深套盘持续释放、回踩已非健康洗盘，按门语义拒绝；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 epr_absorption）`,
      hit,
    });
  }
  // P-20261223-0157 epr_absorption 显式激活臂 epr_abs_fall_stale（fallLegSec >= 9；读 fire 因子表透传）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'fallLegSec')
      ? parts.trendFactors.fallLegSec : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= EPR_ABS_FALL_LEG_STALE_MIN_SEC;
    g.push({
      id: 'epr_abs_fall_stale', label: '回踩承接买点帧门·下跌腿已持续过久',
      value: `下跌腿持续${num !== null ? ` ${num}s` : ' —'}`,
      line: `fallLegSec >= ${EPR_ABS_FALL_LEG_STALE_MIN_SEC}（当前下跌腿持续秒数 >=9s=延续性下跌腿中途承接、卖压未止，按门语义拒绝；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 epr_absorption）`,
      hit,
    });
  }
  // P-20261223-0625 Round0h 显式激活臂 mm_early_fall_leg_stale（fallLegSec >= 0.55；读 fire 因子表透传）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'fallLegSec')
      ? parts.trendFactors.fallLegSec : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= MM_EARLY_FALL_LEG_STALE_MIN_SEC;
    g.push({
      id: 'mm_early_fall_leg_stale', label: '做市买点帧门·早买下跌腿已持续过久',
      value: `下跌腿持续${num !== null ? ` ${num}s` : ' —'}`,
      line: `fallLegSec >= 0.55（当前下跌腿已持续秒数 >=0.55s=延续性下跌腿中途承接、卖压未止，按门语义拒绝；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 mm_early_sellpoint）`,
      hit,
    });
  }
  // P-20261222-0625 Round0g 显式激活臂 mm_early_sellpoint_famous_sell_high（recentFamousSellBnb>0.795；读 fire 因子表透传）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'recentFamousSellBnb')
      ? parts.trendFactors.recentFamousSellBnb : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num > MM_EARLY_SELLPOINT_FAMOUS_SELL_HIGH;
    g.push({
      id: 'mm_early_sellpoint_famous_sell_high', label: '做市买点帧门·卖点近期 famous 派发过高',
      value: `famous近60s卖出${num !== null ? ` ${num} BNB` : ' —'}`,
      line: `recentFamousSellBnb > ${MM_EARLY_SELLPOINT_FAMOUS_SELL_HIGH}（近60s famous 卖出累计 BNB >0.795，按门语义拒绝；null/缺键 fail-open——激活=policy factorCheckArmActivate，仅 mm_early_sellpoint）`,
      hit,
    });
  }
  // FP3 famous 一法（fam_holding 门保留；fam_harvest 等老门已删）
  {
    const t = parts.famous.trace || {};
    g.push({
      id: 'fam_holding', label: 'FP3·famous持重危险',
      value: `自卖比${d(t.soldRatio)} 总买${d(t.totalBuyBnb, 'B')} chg30${d(t.chg30Pct, '%')}`,
      line: '自卖比<0.7 ∧（总买<3B ∨ chg30<-15%）', hit: parts.famous.reason === 'fam_holding_thin' || parts.famous.reason === 'fam_holding_dumping',
      hitCode: parts.famous.reason || null,
    });
  }
  // T256 参与结构三臂门行（2026-11-28 用户裁定；fire 因子表透传）
  {
    const t = parts.holderTrendLoss || null;
    g.push({
      id: 'holder_trend_loss', label: '持有者趋势流失',
      value: `斜率${d(t && t.slope)} 增长率${d(t && t.growthRatio, '%')}`,
      line: 'slope ≤ −0.05 ∧ growthRatio ≤ −25 联立（持有者明确流失——双负才拦；缺证据放行）', hit: !!(t && t.hit),
    });
  }
  // T253b 反作弊识别·对倒钱包簇（2026-11-28 用户裁定「反作弊识别类别中的一个门。
  //   然后激活这个门控」）：恒算展示；仅 policy factorCheckArmActivate 显式激活才拦
  {
    const w = parts.wash || null;
    g.push({
      id: 'wash_wallet', label: '反作弊·对倒钱包簇',
      value: `买笔${d(w && w.ratioPct, '%')} 对倒${d(w && w.washWallets)}户`,
      line: '买笔占比>80 ∧ ≥0.02B 双向成交钱包≥4（激活=policy factorCheckArmActivate）',
      hit: !!(w && w.hit),
    });
  }
  // T259b 拆单撑盘带（FP53，2026-11-29 用户裁定链）：恒算展示；仅 policy
  //   factorCheckArmActivate 显式激活才拦（steady 现行激活方）
  {
    const sb = parts.splitBuy || null;
    g.push({
      id: 'split_buy', label: '参与结构·拆单撑盘带',
      value: `拆单${d(sb && sb.sharePct, '%')}（${d(sb && sb.wallets)}钱包/${d(sb && sb.bnb, 'B')}）`,
      line: '90s 内单钱包买笔≥3 的合计买额 [0.3,1) BNB',
      hit: !!(sb && sb.hit),
    });
  }
  // T259b 空窗分界形状（FP55，2026-11-29 用户裁定「落为因子过滤门」）：恒算展示；
  //   仅 policy factorCheckArmActivate 显式激活才拦（steady 现行激活方）
  {
    const gp = parts.gapSplit || null;
    g.push({
      id: 'gap_split', label: '点位形态·空窗分界',
      value: `空窗${d(gp && gp.maxGapSec, 's')}占${d(gp && gp.gapRatioPct, '%')} 前${d(gp && gp.preBuyBnb, 'B')}后${d(gp && gp.postBuyBnb, 'B')}`,
      line: '腿内最大空窗≥95s ∧ 占腿≥90% ∧ 前段买额>4×后段（激活=policy factorCheckArmActivate）',
      hit: !!(gp && gp.hit),
    });
  }
  // T267 老票临买复热（FP58，2026-11-30 用户裁定「把 ≥300s ∧ 近30s热这一批滤掉吧」）：
  //   恒算展示；仅 policy factorCheckArmActivate 显式激活才拦（steady 现行激活方）
  {
    const lr = parts.lateReheat || null;
    g.push({
      id: 'late_reheat', label: '活跃度·老票临买复热',
      value: `票龄${d(lr && lr.ageSec, 's')} 近30s${d(lr && lr.act30Bnb, 'B')}`,
      line: '票龄≥300s ∧ 近30s成交≥0.3B（老票靠临买入一波热度上来——激活=policy factorCheckArmActivate）',
      hit: !!(lr && lr.hit),
    });
  }
  // T280e 买前涌入钱包过多（FP59，2026-12-01 用户裁定「作为 BP 过滤因子，就说 买前涌入钱包过多」）：
  //   恒算展示；仅 policy factorCheckArmActivate 显式激活才拦（steady 现行激活方）
  {
    const cb = parts.crowdBuyIn || null;
    g.push({
      id: 'crowd_buy_in', label: '参与结构·买前涌入钱包过多',
      value: `买前30s涌入${d(cb && cb.wallets, '个')}（捆绑合一）`,
      line: '买前30s参与钱包≥12（同块等额捆绑合一计数；蜂拥抢筹=趋势末端散户接盘——激活=policy factorCheckArmActivate）',
      hit: !!(cb && cb.hit),
    });
  }
  // T283 买点正在下跌腿（FP60，2026-12-01 用户裁定「建议都接受，干吧」——steady 幸存面
  //   riseLegSec 单调结构：riseLeg=0∧fallLeg>0 的 10 票胜率 20%/大亏 50%/三窗全负/0 大赢家）：
  //   恒算展示；仅 policy factorCheckArmActivate 显式激活才拦（steady 现行激活方）
  {
    const ra = parts.riseLegAbsent || null;
    g.push({
      id: 'rise_leg_absent', label: '点位形态·买点正在下跌腿',
      value: `上涨腿${d(ra && ra.riseLegSec, 's')} 下跌腿${d(ra && ra.fallLegSec, 's')}`,
      line: 'riseLegSec==0 ∧ fallLegSec>0（无上涨腿且处于下跌腿=「反弹确认」未成立的接刀形状——激活=policy factorCheckArmActivate）',
      hit: !!(ra && ra.hit),
    });
  }
  // T289 买点是上涨腿的最后一跳（FP62，2026-12-02 用户「『腿的涨幅有一半以上发生在买入前最后 3 秒』这就是我的
  //   涨幅不平衡的问题」——unfired 臂执行交易的票：末 3 秒占比 ≥50% 的买点含全部大亏）：恒算展示；
  //   仅 policy factorCheckArmActivate 显式激活才拦（激活方=unfired，T289）
  {
    const se = parts.spikeEndEntry || null;
    g.push({
      id: 'spike_end_entry', label: '点位形态·买点是上涨腿的最后一跳',
      value: `末3秒涨幅占腿幅${d(se && se.tailSharePct, '%')}`,
      line: `riseLegTailJumpSharePct>=${SPIKE_END_ENTRY_MIN_SHARE_PCT}（买入前最后 3 秒完成的涨幅占当前上涨腿≥${SPIKE_END_ENTRY_MIN_SHARE_PCT}%=整条腿的涨幅几乎就是买点前这一跳——激活=policy factorCheckArmActivate）`,
      hit: !!(se && se.hit),
    });
  }
  // T292 上涨腿不足 30 秒（FP63，2026-12-02 用户裁定「那就把『腿龄 <30s，不分起点』干掉」——持续上涨三窗 260 张里
  //   腿龄 <30s 的 27 张 6 胜 Σ −0.4729 B 三窗皆负）：恒算展示；仅 policy factorCheckArmActivate 显式激活才拦
  //   （激活方=steady / 弱庄）。排在 rise_leg_start_high 之前=两臂同时命中时由本臂领拒因（腿龄证据更强）
  {
    const rs = parts.riseLegTooShort || null;
    g.push({
      id: 'rise_leg_too_short', label: '点位形态·上涨腿不足 30 秒',
      value: `腿龄${d(rs && rs.riseLegSec, 's')}`,
      line: `riseLegSec<${RISE_LEG_TOO_SHORT_SEC}（买点所在上涨腿的起点距今不足 ${RISE_LEG_TOO_SHORT_SEC} 秒=腿刚从低点拉起来、还没站住；下跌腿中的买点 riseLegSec=0 同拦——激活=policy factorCheckArmActivate）`,
      hit: !!(rs && rs.hit),
    });
  }
  // T292 上涨腿起点过高（FP63，2026-12-02 用户裁定「以及把腿高度超过 30% 干掉」——「高是指上涨腿本身的起点，就已经
  //   涨幅比较大」）：恒算展示；仅 policy factorCheckArmActivate 显式激活才拦（激活方=steady / 弱庄）
  {
    const sh = parts.riseLegStartHigh || null;
    g.push({
      id: 'rise_leg_start_high', label: '点位形态·上涨腿起点过高',
      value: `腿起点较首价${d(sh && sh.startVsFirstPct, '%')}`,
      line: `riseLegStartVsFirstPct>${RISE_LEG_START_HIGH_PCT}（买点所在上涨腿的起点较首可靠价已涨超 ${RISE_LEG_START_HIGH_PCT}%=腿不是从底部起来的——激活=policy factorCheckArmActivate）`,
      hit: !!(sh && sh.hit),
    });
  }
  // T293 最后一分钟涌入的买单大多是超小额（FP64，2026-12-02 用户「那就按照 原始笔数 >=5 落吧」——三窗 v88 现行仍买 360 张里
  //   本口径 12 张 4 胜 Σ −0.1916 B 三窗皆负 0 大赢）：恒算展示；仅 policy factorCheckArmActivate 显式激活才拦
  //   （激活方=steady / 弱庄——命中票全是 P19 持续上涨腿的信号）
  {
    const tbc = parts.tinyBuyCrowd || null;
    g.push({
      id: 'tiny_buy_crowd', label: '参与结构·最后一分钟涌入的买单大多是超小额',
      value: `买前60s买入${d(tbc && tbc.buyCount, '笔')} 超小额占比${d(tbc && tbc.tinySharePct, '%')}`,
      line: `买前60s买入>=${TINY_BUY_CROWD_MIN_BUYS}笔 ∧ 单笔<0.049B占比>=${TINY_BUY_CROWD_MIN_SHARE_PCT}%（原始笔数，单笔>=0.0029B 才计；最后一分钟挤进来的是一堆超小额买单在顶价格、没有像样买盘——激活=policy factorCheckArmActivate）`,
      hit: !!(tbc && tbc.hit),
    });
  }
  // T294 最后一分钟买入多为超小额·靠尘埃单凑够（FP65，2026-12-02 用户「「只靠尘买单凑笔数」那这个情况我觉得再通过一个机制
  //   识别并挡住吧」——T293 同一条判据连尘埃单一起数命中、不计尘埃单的口径未命中）：恒算展示；仅 policy factorCheckArmActivate
  //   显式激活才拦（激活方=steady / 弱庄，与上一臂同）。排在 tiny_buy_crowd 之后=显式激活臂末位；两臂互补不同时 blocked
  {
    const dpc = parts.dustPaddedCrowd || null;
    g.push({
      id: 'dust_padded_crowd', label: '参与结构·最后一分钟买入多为超小额·靠尘埃单凑够',
      value: `含尘买入${d(dpc && dpc.allN, '笔')}（尘埃单${d(dpc && dpc.dustN, '笔')}）超小额占比${d(dpc && dpc.tinyShareAllPct, '%')}｜不计尘埃单${d(dpc && dpc.baseBuyCount, '笔')}/${d(dpc && dpc.baseTinySharePct, '%')}`,
      line: `买前${TINY_BUY_CROWD_WIN_SEC}s买入>=${TINY_BUY_CROWD_MIN_BUYS}笔 ∧ 单笔<${TINY_BUY_CROWD_TINY_BNB}B占比>=${TINY_BUY_CROWD_MIN_SHARE_PCT}%（连尘埃单〔单笔<${TINY_BUY_CROWD_DUST_BNB}B〕一起数）∧ 上一行不计尘埃单的口径未命中（=笔数或占比是尘埃单凑够的：最后一分钟没有像样买入、靠尘埃买单顶出成交笔数——激活=policy factorCheckArmActivate）`,
      hit: !!(dpc && dpc.hit),
    });
  }
  // T295 开盘捆绑块占比过高→断头台（FP66，2026-12-02 用户看 dom>=30 的 steady 成交票信号页：「卧槽，这一个策略居然命中
  //   了这么多断头台的票」「所谓断头台就是快速瀑布砸盘」）：恒算展示；仅 policy factorCheckArmActivate 显式激活才拦
  //   （激活方=steady / 弱庄）。与 launch_squad 差在不管首2s 钱包数（wave）。
  {
    const lbd = parts.launchBundleDom || null;
    g.push({
      id: 'launch_bundle_dom', label: '组织性·开盘捆绑块占比过高（断头台前兆）',
      value: `捆绑块占开盘买入${d(lbd && lbd.domPct, '%')}`,
      line: `开盘捆绑块占窗买>=${LAUNCH_BUNDLE_DOM_MIN_PCT}%（出生窗内 ≥5 尘线钱包同块买入的金额 ÷ 出生窗总买入——开盘团伙扫筹→拉高→瀑布砸盘前兆；与 launch_squad 差在不管首2s 钱包数——激活=policy factorCheckArmActivate）`,
      hit: !!(lbd && lbd.hit),
    });
  }
  // T304 dev 自买未清仓（FP67，2026-12-05 用户裁定「两处都落」；FP69 改 U 型，2026-12-07 用户裁定「尘0% 也干掉」）：
  //   恒算展示；仅 policy factorCheckArmActivate 显式激活才拦（激活方=steady / 弱庄）。
  //   显式激活臂末位（launch_bundle_dom 之后）。
  {
    const du = parts.devUnwound || null;
    g.push({
      id: 'dev_unwound', label: '参与结构·dev 自买未清仓',
      value: `创建时自买${d(du && du.selfBuyPct, '%')} 当前持仓${d(du && du.holdPct, '%')} 留存${d(du && du.retainedPct, '%')}`,
      line: `devSelfBuySupplyPct>=${DEV_UNWOUND_MIN_SELFBUY_PCT}% ∧（留存比 devHoldSupplyPct/自买 >=${DEV_UNWOUND_RETAIN_HIGH_PCT}%〔还没走，未来抛压〕∨ devHoldSupplyPct<=${DEV_UNWOUND_RETAIN_DUST_PCT}%〔已全卖光，抛压已现〕）——只豁免「卖一部分仍留一部分」的中间区间（0<留存<${DEV_UNWOUND_RETAIN_HIGH_PCT}%）——激活=policy factorCheckArmActivate`,
      hit: !!(du && du.hit),
    });
  }
  // T313 续四 做市买点帧门·买前卖压偏重（FP70）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const sp = parts.mmHeavySellPressure || null;
    g.push({
      id: 'mm_heavy_sell_pressure', label: '砸盘出货·买前卖压偏重',
      value: `块窗净额失衡度${d(sp && sp.blkNetBuyRatioPct, '%')} 买点价较发行价${d(sp && sp.cvPct, '%')}`,
      line: `blkNetBuyRatioPct<${MM_SELL_PRESSURE_BLK_NET_MAX_PCT}%（最近 netBuyWinBlocks=20 个块号≈9s (Σ买−Σ卖)/(Σ买+Σ卖)×100，<0=卖额>买额）∧ currentVsLaunchPct>${MM_SELL_PRESSURE_EXEMPT_CV_PCT}%（低价≤+${MM_SELL_PRESSURE_EXEMPT_CV_PCT}%豁免）——激活=policy factorCheckArmActivate`,
      hit: !!(sp && sp.hit),
    });
  }
  // T313 续五 做市买点帧门·臭名昭著钱包重仓（FP71）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const nh = parts.mmNotoriousHolder || null;
    g.push({
      id: 'mm_notorious_holder', label: 'famous 行为·臭名昭著钱包重仓',
      value: `臭名钱包合计持仓占流通${d(nh && nh.circPct, '%')} 占供应量${d(nh && nh.supplyPct, '%')}`,
      line: `notoriousWalletCircPct>=${MM_NOTORIOUS_MIN_CIRC_PCT}% ∧ notoriousWalletSupplyPct>=${MM_NOTORIOUS_MIN_SUPPLY_PCT}%（流通与总供应量口径同时过线）——激活=policy factorCheckArmActivate`,
      hit: !!(nh && nh.hit),
    });
  }
  // T313 续七 巨大购买块（FP73）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const gb = parts.mmGiantBuyBlock || null;
    g.push({
      id: 'mm_giant_buy_block', label: '组织性·巨大购买块',
      value: `最大单块买额${d(gb && gb.maxBlockBuyBnb != null ? Number(gb.maxBlockBuyBnb.toFixed(2)) : null, 'B')}`,
      line: `maxBlockBuyBnb>=${MM_GIANT_BUY_BLOCK_MIN_BNB}B（单个区块内的买入总额，全史最大）——激活=policy factorCheckArmActivate`,
      hit: !!(gb && gb.hit),
    });
  }
  // T313 续三十六 两个最大单块买入额之和（FP83）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const dg = parts.mmDoubleGiantBlock || null;
    g.push({
      id: 'mm_double_giant_block', label: '组织性·双大捆绑块',
      value: `两最大块买额和${d(dg && dg.top2BlockBuyBnb != null ? Number(dg.top2BlockBuyBnb.toFixed(2)) : null, 'B')}`,
      line: `top2BlockBuyBnb>=${MM_DOUBLE_GIANT_BLOCK_MIN_BNB}B（两个最大单块买入额之和，全史）——激活=policy factorCheckArmActivate`,
      hit: !!(dg && dg.hit),
    });
  }
  // T313 续十 大单钱包已开始出货（FP74）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const bd = parts.mmBigBuyerDumping || null;
    const hasBn = bd && bd.maxBuyBnb != null;
    const fresh = bd && bd.lastSellSec != null && bd.lastSellSec <= MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC;
    g.push({
      id: 'mm_big_buyer_dumping', label: '出货·大单钱包已开始出货',
      value: `最大单笔买入${d(hasBn ? Number(bd.maxBuyBnb.toFixed(2)) : null, 'B')} 最近一笔卖出距今${d(bd && bd.lastSellSec != null ? Number(bd.lastSellSec.toFixed(1)) : null, 's')}${hasBn && !fresh ? '（已停手）' : ''}`,
      line: `单笔买入>=${MM_BIG_BUYER_DUMP_MIN_BNB}B 的钱包在那笔之后又卖出>=2笔 且 最近一笔卖出距今<=${MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC}s——激活=policy factorCheckArmActivate`,
      hit: !!(bd && bd.hit),
    });
  }
  // T313 续十三 前期买家已跑光（FP75）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const pg = parts.priorBuyersGone || null;
    const ok = pg && pg.decent != null;
    g.push({
      id: 'prior_buyers_gone', label: '参与结构·前期买家已跑光',
      value: ok
        ? `买点前像样买家${pg.decent}个 仍持有${pg.held}个（${d(pg.holdPct != null ? Number(pg.holdPct.toFixed(1)) : null, '%')}）｜买过${pg.buyers}个钱包 买${pg.buyBnb}B 卖${pg.sellBnb}B`
        : `买点前像样买家 —（${pg && pg.reason ? pg.reason : '未评估'}）`,
      line: `买点前（最后一句 tick 之前 ${PRIOR_BUYERS_GONE_TRIGGER_SKIP_SEC} 秒以外的历史）累计买入>=${PRIOR_BUYERS_GONE_DECENT_BNB}B 的钱包>=${PRIOR_BUYERS_GONE_MIN_WALLETS}个 ∧ 其中仍持有（净持仓>0）的占比<${PRIOR_BUYERS_GONE_MAX_HOLD_PCT}%（之前买过的人基本都走了——激活=policy factorCheckArmActivate）`,
      hit: !!(pg && pg.hit),
    });
  }
  // T313 续十七 做市买点帧门·同块成对买入占比过高（FP76）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const pp = parts.mmPurePairShare || null;
    g.push({
      id: 'mm_pure_pair_share', label: '组织性·买入几乎全是同块成对买入',
      value: `同块 ≥2 钱包买入块占买额${d(pp && pp.sharePct, '%')}${pp && pp.exempt ? `（${pp.exemptBy === 'solo_sell' ? '单卖方豁免' : '典型做市豁免'}）` : ''}`,
      line: `bundle2WalletBnbSharePct>=${MM_PURE_PAIR_MIN_SHARE_PCT}%（同块 >=2 钱包买入块的买额 ÷ 全部买入块买额——买点前的买入几乎全部来自同块成对的钱包、没有独立买单；普通做市币判据本身要求 >=60）∧ 豁免典型做市票：blockGapLe1Pct16>=${MM_PURE_PAIR_EXEMPT.minBlockGapLe1Pct} ∧ ${MM_PURE_PAIR_EXEMPT.minMaxBlockBuyBnb}<=maxBlockBuyBnb<=${MM_PURE_PAIR_EXEMPT.maxMaxBlockBuyBnb} ∧ blockLiquidityCv<=${MM_PURE_PAIR_EXEMPT.maxBlockLiquidityCv} ∧ blockLiquidityMedBnb>=${MM_PURE_PAIR_EXEMPT.minBlockLiquidityMedBnb} ∧ bigBuyersCount>=${MM_PURE_PAIR_EXEMPT.minBigBuyersCount} ∨ 豁免单卖方块：singleSellerBlockSellBnb>=${MM_PURE_PAIR_SOLO_SELL_EXEMPT.minSingleSellerBlockSellBnb} ∧ tradesNetBuyRatioLongWin>=${MM_PURE_PAIR_SOLO_SELL_EXEMPT.minTradesNetBuyRatioLongWin} ∧ riseSpeed<=${MM_PURE_PAIR_SOLO_SELL_EXEMPT.maxRiseSpeed} ∧ riseLegSec>=${MM_PURE_PAIR_SOLO_SELL_EXEMPT.minRiseLegSec}——激活=policy factorCheckArmActivate`,
      hit: !!(pp && pp.hit),
    });
  }
  // T313 续十八 做市买点帧门·区块角度拉盘过快（FP77）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂）
  {
    const fp2 = parts.mmFastBlockPull || null;
    g.push({
      id: 'mm_fast_block_pull', label: '点位形态·区块角度拉盘过快',
      value: `近 10 个有交易块涨幅${fp2 && fp2.chg10Pct === null ? ' —（不足 11 个有交易块）' : ` ${d(fp2 && fp2.chg10Pct, '%')}`}`,
      line: `tradedBlkChg10Pct>=${MM_FAST_BLOCK_PULL_MIN_CHG_PCT}%（最近 10 个有交易的块的区间涨幅——台阶没走几级、价格已经上去一大截，买点在急拉的顶上）——激活=policy factorCheckArmActivate`,
      hit: !!(fp2 && fp2.hit),
    });
  }
  // T313 续十八 做市买点帧门·上涨腿一跳成形（FP77）：同上
  {
    const pl = parts.mmPulseLeg || null;
    g.push({
      id: 'mm_pulse_leg', label: '点位形态·上涨腿一跳成形',
      value: `腿内最大 10 秒桶涨幅占全腿${pl && pl.concPct === null ? ' —（无上涨腿 / 腿无涨幅）' : ` ${d(pl && pl.concPct, '%')}`}`,
      line: `riseConcentrationPct>=${MM_PULSE_LEG_MIN_CONC_PCT}%——腿的涨幅全部落在一个 10 秒桶里；做市币的上涨腿几乎都短于 10 秒，实际判的是「腿起点那一笔是该秒最后一笔：同一秒没人接盘、下一秒才反弹」或一跳型腿——激活=policy factorCheckArmActivate`,
      hit: !!(pl && pl.hit),
    });
  }
  // T313 续二十七 做市买点帧门·短时突拉后流动性消减（FP80）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const btd = parts.mmBurstThenDry || null;
    const hasMb = btd && btd.maxBlockBuyBnb !== null;
    const hasPl = btd && btd.postPeakLiqPct !== null;
    g.push({
      id: 'mm_burst_then_dry', label: '点位形态·短时突拉后流动性消减',
      value: `最大单块买额${hasMb ? ` ${Number(btd.maxBlockBuyBnb.toFixed(2))}B` : ' —'}｜峰后流动性比${hasPl ? ` ${btd.postPeakLiqPct}%` : ' —（峰值就在此刻 / 键缺席）'}`,
      line: `maxBlockBuyBnb>=${MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB}B ∧ postPeakLiqPct<${MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT}%（一个区块的买入总额把价格短时顶上去，峰值那一秒之后每一秒的成交额只剩峰值的不到 ${MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT}%——突拉之后买盘没跟上）——激活=policy factorCheckArmActivate`,
      hit: !!(btd && btd.hit),
    });
  }
  // T313 续三十三 做市买点帧门·持有人增长停滞（FP81）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const hs = parts.mmHolderStall || null;
    g.push({
      id: 'mm_holder_stall', label: '参与结构·持有人增长停滞',
      value: `持有人数中位数${hs && hs.medianUp === null ? ' —（键缺席）' : hs && hs.medianUp === 0 ? ' 未上升' : ' 上升'}`,
      line: `holderTrendMedianUp == 0（最近 8 块 ≈4 秒内持有人数中位数没有上升——持有者已停涨/开始退出，庄家停手、接力断了；大涨票的持有人数在买点前必然上升）——激活=policy factorCheckArmActivate`,
      hit: !!(hs && hs.hit),
    });
  }
  // T317 续七 高点站住臂·冲高后流动性缩水（FP84）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const hp = parts.highHoldPeakDry || null;
    const hasPpl = hp && hp.postPeakLiqPct !== null;
    const hasAth = hp && hp.athVsLaunchPct !== null;
    const hasN60 = hp && hp.relTrades60s !== null;
    g.push({
      id: 'high_hold_peak_dry', label: '点位形态·冲高后流动性缩水',
      value: `峰后流动性比${hasPpl ? ` ${hp.postPeakLiqPct}%` : ' —'}｜历史最高较首价${hasAth ? ` ${hp.athVsLaunchPct}%` : ' —'}｜近60s笔数${hasN60 ? ` ${hp.relTrades60s}` : ' —'}`,
      line: `postPeakLiqPct<=${HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT}% ∧ athVsLaunchPct>=${HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT}% ∧ relTrades60s<=${HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S}（冲高后峰后流动性缩水 ∧ 近 60s 成交稀疏——激活=policy factorCheckArmActivate）`,
      hit: !!(hp && hp.hit),
    });
  }
  // T317 续七 高点站住臂·买前长断档（FP84）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const lg = parts.highHoldLongGap || null;
    g.push({
      id: 'high_hold_long_gap', label: '流动性·买前长断档',
      value: `买前最长 tick 静默${lg && lg.maxTickGapSec !== null ? ` ${lg.maxTickGapSec}s` : ' —'}｜上次长断档结束距今${lg && lg.secSinceLastLongTickGap != null ? ` ${lg.secSinceLastLongTickGap}s` : ' —'}`,
      line: `maxTickGapSec>=${HIGH_HOLD_LONG_GAP_MIN_SEC}s ∧ secSinceLastLongTickGap<${HIGH_HOLD_LONG_GAP_RECOVERY_SEC}s（全史最长 tick 静默 ≥5 分钟且最近一次 ≥300s 断档结束距买点不足 10 分钟＝活跃度尚未恢复；买入前已恢复交易 ≥10 分钟不拦——激活=policy factorCheckArmActivate）`,
      hit: !!(lg && lg.hit),
    });
  }
  // T325 做市买点帧门·多钱包捆绑买盘占比过高（FP86）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const mw = parts.mmMultiWalletBundle || null;
    g.push({
      id: 'mm_multi_wallet_bundle', label: '参与结构·小额多钱包捆绑买盘占比过高',
      value: `多钱包捆绑块参与钱包占比${mw && mw.sharePct != null ? ` ${mw.sharePct}%` : ' —'}｜每钱包买额中位${mw && mw.perWalletMedianBnb != null ? ` ${mw.perWalletMedianBnb}B` : ' —'}`,
      line: `bundle4WalletBuyerSharePct>=${MM_MULTI_WALLET_BUNDLE_MIN_SHARE_PCT}% ∧ bundle4WalletPerWalletMedianBnb<${MM_MULTI_WALLET_BUNDLE_SMALL_PER_WALLET_MEDIAN_BNB}（买入钱包中在「同块 >=4 个买入钱包」的块里买过的钱包占比 >=60% ∧ 这些块内每钱包买入额中位 <0.14 BNB——小额多钱包捆绑为主（庄无钱）、缺少独立散户参与；大额捆绑（每钱包买额中位 >=0.14 BNB）豁免；含 fire 所在当前块——激活=policy factorCheckArmActivate）`,
      hit: !!(mw && mw.hit),
    });
  }
  // T317 续八 高点站住臂·60 秒涨幅倒 U 带（FP87）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const cb = parts.highHoldChg60Band || null;
    g.push({
      id: 'high_hold_60s_band', label: '点位形态·60秒涨幅不在缓慢抬升带',
      value: `60秒涨幅${cb && cb.chg60Pct !== null ? ` ${cb.chg60Pct}%` : ' —'}`,
      line: `chg60Pct >= ${HIGH_HOLD_CHG60_MIN_PCT} AND chg60Pct <= ${HIGH_HOLD_CHG60_MAX_PCT}（只放行 60 秒涨幅 ∈ [${HIGH_HOLD_CHG60_MIN_PCT},${HIGH_HOLD_CHG60_MAX_PCT}] 的抬升带；<${HIGH_HOLD_CHG60_MIN_PCT} 仍在下跌 或 >${HIGH_HOLD_CHG60_MAX_PCT} 已急拉追高都拒——激活=policy factorCheckArmActivate）`,
      hit: !!(cb && cb.hit),
    });
  }
  // T326 做市买点帧门·原数买回原数卖回（FP88）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const rt = parts.mmExactRoundtrip || null;
    g.push({
      id: 'mm_exact_roundtrip', label: '反作弊识别·原数买回原数卖回',
      value: `原数卖回卖单占比${rt && rt.sellSharePct != null ? ` ${rt.sellSharePct}%` : ' —'}｜跨地址同额配对${rt && rt.crossSellCount != null ? ` ${rt.crossSellCount} 笔` : ' —'}｜同钱包往返钱包占比${rt && rt.walletSharePct != null ? ` ${rt.walletSharePct}%` : ' —'}`,
      line: `exactRoundTripSellSharePct>=${MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT}% ∧ crossWalletExactSellCount>=${MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS}（卖单中「原数卖回」占比——卖出 token 量与此前某笔买入 tick 精确相等〔同钱包=原数往返平仓 / 跨地址=同额配对搬运〕——≥${MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT}% 且跨地址同额配对卖单 ≥${MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS} 笔：买入的筹码又被原数卖回=对倒刷量——激活=policy factorCheckArmActivate）`,
      hit: !!(rt && rt.hit),
    });
  }
  // T329 做市买点帧门·单块大买单拉盘（FP89）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const bb = parts.mmBigBlockBuy || null;
    const hasMb = bb && bb.maxBlockBuyBnb !== null && bb.maxBlockBuyBnb !== undefined;
    g.push({
      id: 'mm_big_block_buy', label: '点位形态·单块大买单拉盘',
      value: `最大单块买额${hasMb ? ` ${Number(bb.maxBlockBuyBnb.toFixed(2))}B` : ' —'}`,
      line: `maxBlockBuyBnb>=${MM_BIG_BLOCK_BUY_MIN_BNB}B（单个区块内的买入总额，全史最大——一个块里的大买单把价格顶上去、买点接在拉盘块顶部）——激活=policy factorCheckArmActivate`,
      hit: !!(bb && bb.hit),
    });
  }

  // T317 续九 高点站住臂·近 180 秒均价升水过高（FP90）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const mp = parts.highHoldMean180Premium || null;
    g.push({
      id: 'high_hold_mean180_premium', label: '点位形态·近180秒均价升水过高',
      value: `较近180s均笔价升水${mp && mp.priceVsMean180Pct !== null ? ` ${mp.priceVsMean180Pct}%` : ' —'}`,
      line: `priceVsMean180Pct > ${HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT}%（买点价较近 180 秒可靠成交均笔价的升水 >${HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT}% → 拒：高过横盘期均笔价 ${HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT}% 以上=追在站住后再脉冲的顶端——激活=policy factorCheckArmActivate）`,
      hit: !!(mp && mp.hit),
    });
  }
  // T334 做市买点帧门·首块急拉后买盘衰减（FP91）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const fbp = parts.mmFirstBlockPumpFade || null;
    const hasRise = fbp && fbp.firstBlockRiseFromLaunchPct !== null;
    const hasShare = fbp && fbp.firstBlockBuyAmountSharePct !== null;
    g.push({
      id: 'mm_first_block_pump_fade', label: '点位形态·首块急拉后买盘衰减',
      value: `首块较发行价涨幅${hasRise ? ` ${fbp.firstBlockRiseFromLaunchPct}%` : ' —'}｜首块买额占全部买入${hasShare ? ` ${fbp.firstBlockBuyAmountSharePct}%` : ' —'}`,
      line: `firstBlockRiseFromLaunchPct>=${MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT}% ∧ firstBlockBuyAmountSharePct>=${MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT}%（首块相对发布价锚已涨 >=50% 且首块买入额占截至买点总买入额 >=25%——首块把价格拉完、之后买盘/流动性衰减——激活=policy factorCheckArmActivate）`,
      hit: !!(fbp && fbp.hit),
    });
  }
  // T335 做市买点帧门·famous 买前参与过重（FP92）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const mf = parts.mmFamousHeavy || null;
    g.push({
      id: 'mm_famous_heavy', label: '参与结构·famous买前参与过重',
      value: `famous买入额占比${mf && mf.sharePct !== null ? ` ${mf.sharePct}%` : ' —'}`,
      line: `famousBuySharePct>=${MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT}%（famous 名单钱包全史累计买入额 ÷ 全史总买入额 ×100 >=${MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT}%——famous 在买点前参与过重、流动性已被跟单盘吃掉一块——激活=policy factorCheckArmActivate）`,
      hit: !!(mf && mf.hit),
    });
  }
  // T317 续十二 高点站住臂·买前机器钱包净买入过高（FP93）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const mn = parts.highHoldMachineNetBuy || null;
    const hasM = mn && mn.machineNetBuy180 !== null;
    g.push({
      id: 'high_hold_machine_net_buy', label: '组织性协同·买前机器钱包净买入过高',
      value: `买前180s机器钱包净买入${hasM ? ` ${mn.machineNetBuy180}B` : ' —'}`,
      line: `machineNetBuy180 >= ${HIGH_HOLD_MACHINE_NET_BUY_MIN_BNB}B（买前 180 秒机器钱包（静态名单 arbitrager/sandwich_bot）净买入额，买 + 卖 −——历史口径；T345 起休眠未激活）`,
      hit: !!(mn && mn.hit),
    });
  }
  // T336 做市买点帧门·早买点历史最高涨幅过高（FP94）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const me = parts.mmEarlyHighAth || null;
    const hasA = me && me.athVsFloorPct !== null;
    g.push({
      id: 'mm_early_high_ath', label: '点位形态·早买点历史最高已涨过高',
      value: `历史最高较发行地板${hasA ? ` ${me.athVsFloorPct}%` : ' —'}`,
      line: `athVsFloorPct>=${MM_EARLY_HIGH_ATH_MIN_PCT}%（历史最高可靠价较发行地板涨幅 >=${MM_EARLY_HIGH_ATH_MIN_PCT}%——早买点位已在历史高位/曾冲高回落——激活=policy factorCheckArmActivate）`,
      hit: !!(me && me.hit),
    });
  }
  // T337 做市买点帧门·早买前原数卖回占比过低（FP95）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const ml = parts.mmEarlyLowExactSell || null;
    const hasL = ml && ml.sellSharePct !== null;
    g.push({
      id: 'mm_early_low_exact_sell', label: '参与结构·早买前原数卖回占比过低',
      value: `卖单原数卖回占比${hasL ? ` ${ml.sellSharePct}%` : ' —'}`,
      line: `exactRoundTripSellSharePct<${MM_EARLY_LOW_EXACT_SELL_MAX_PCT}%（卖单中原数卖回笔数占比 <20%——有卖单但极少/没有原数卖回，缺乏原数接盘/纯散卖出货；无卖单 null fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(ml && ml.hit),
    });
  }
  // T339 持续上涨臂·市场过热新币过多（FP96）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const mn = parts.marketNewbornHot || null;
    const hasN = mn && mn.marketNewbornCount1h !== null;
    g.push({
      id: 'market_newborn_hot', label: '活跃度流动性·市场过热新币过多',
      value: `近1小时全市场新出生代币数${hasN ? ` ${mn.marketNewbornCount1h} 个` : ' —'}`,
      line: `marketNewbornCount1h >= ${MARKET_NEWBORN_HOT_MIN_COUNT}（过去 60 分钟全市场新出生代币数 >=98——市场过热/新币过多，低价区间的持续上涨票容易被分流——激活=policy factorCheckArmActivate）`,
      hit: !!(mn && mn.hit),
    });
  }
  // T344 高点站住臂·原数往返微单撑线（FP99）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const tr = parts.highHoldThinRoundtrip || null;
    const hasSh = tr && tr.sellSharePct !== null;
    const hasCr = tr && tr.crossSellCount !== null;
    const hasRt = tr && tr.avgTradeRatio !== null;
    g.push({
      id: 'high_hold_thin_roundtrip', label: '反作弊识别·原数往返微单撑线',
      value: `原数卖回占比${hasSh ? ` ${tr.sellSharePct}%` : ' —'}｜跨地址同额配对${hasCr ? ` ${tr.crossSellCount} 笔` : ' —'}｜笔均/全市场笔均${hasRt ? ` ${(tr.avgTradeRatio * 100).toFixed(1)}%` : ' —'}`,
      line: `exactRoundTripSellSharePct>=${HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT}% ∧ crossWalletExactSellCount>=${HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS} ∧ actAvgTradeBnb / marketAvgTradeBnb10m <= ${HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO}（卖单中「原数卖回」占比 ≥${HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT}% 且跨地址同额配对卖单 ≥${HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS} 笔〔原数买回原数卖回=对倒刷量〕∧ 笔均成交额 ≤ 全市场 10 分钟笔均的 ${Number((HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO * 100).toFixed(0))}%〔微单撑笔数、金额撑不起线〕——激活=policy factorCheckArmActivate）`,
      hit: !!(tr && tr.hit),
    });
  }
  // T344 高点站住臂·高市值低换手空心（FP99）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const tt = parts.highHoldThinTurnover || null;
    const hasMc = tt && tt.marketCap !== null;
    const hasVol = tt && tt.actTotalBnb60s !== null;
    const hasRatio = tt && tt.turnover60Ratio !== null;
    g.push({
      id: 'high_hold_thin_turnover', label: '活跃度流动性·高市值低换手空心',
      value: `市值${hasMc ? ` ${tt.marketCap}B` : ' —'}｜近60s成交额${hasVol ? ` ${tt.actTotalBnb60s}B` : ' —'}｜60s换手${hasRatio ? ` ${(tt.turnover60Ratio * 100).toFixed(2)}%` : ' —'}`,
      line: `marketCap >= ${HIGH_HOLD_THIN_TURNOVER_MIN_MCAP_BNB} ∧ actTotalBnb60s / marketCap < ${Number((HIGH_HOLD_THIN_TURNOVER_MAX_60S_RATIO * 100).toFixed(2))}%（高市值 ≥12 BNB ∧ 近 60 秒成交额不足市值 3%——换手撑不起市值、高价线靠少量成交撑着——激活=policy factorCheckArmActivate）`,
      hit: !!(tt && tt.hit),
    });
  }
  // T348 高点站住臂·买前1分钟均价深跌反抽（FP100）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const hh = parts.highHoldMa60DeepFall || null;
    const hasSlope = hh && hh.priceMa60SlopePct !== null;
    g.push({
      id: 'high_hold_ma60_deep_fall', label: '点位形态·买前1分钟均价深跌反抽',
      value: `近60s均笔价较前60s${hasSlope ? ` ${hh.priceMa60SlopePct}%` : ' —'}`,
      line: `priceMa60SlopePct < ${HIGH_HOLD_MA60_DEEP_FALL_PCT}%（近 60s 均笔价 vs 前 60s 均笔价涨跌 % < -15%——买点前 1 分钟整体均价仍在深跌，近 5 秒反弹只是下跌途中反抽；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(hh && hh.hit),
    });
  }
  // T349 高点站住臂·高市值贴近峰顶（FP101）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const np = parts.highHoldNearPeakHighCap || null;
    const hasMc = np && np.marketCap !== null;
    const hasPo = np && np.mcapFromPeakPct !== null;
    g.push({
      id: 'high_hold_near_peak_high_cap', label: '点位形态·高市值贴近峰顶',
      value: `市值${hasMc ? ` ${np.marketCap}B` : ' —'}｜距峰回撤${hasPo ? ` ${np.mcapFromPeakPct}%` : ' —'}`,
      line: `marketCap >= ${HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB} ∧ mcapFromPeakPct <= ${HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT}%（当前市值 ≥${HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB} BNB ∧ 现价距全史最高价回撤 ≤${HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT}%——高市值贴着历史峰顶买＝高点接盘、没有性价比；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(np && np.hit),
    });
  }
  // T350 高点站住臂·峰后持币人数净减少（FP102）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const hs = parts.highHoldHolderShrink || null;
    const hasHigh = hs && hs.holdersAtHigh !== null;
    const hasNow = hs && hs.holdersNow !== null;
    const hasDelta = hs && hs.delta !== null;
    const val = hs && hs.reason === null
      ? `峰值秒持币${hasHigh ? ` ${hs.holdersAtHigh}` : ' —'} → 现${hasNow ? ` ${hs.holdersNow}` : ' —'}（Δ${hasDelta ? `${hs.delta > 0 ? '+' : ''}${hs.delta}` : ' —'}${hs.growthPct !== null ? ` / ${hs.growthPct}%` : ''}）`
      : `—（${hs && hs.reason ? hs.reason : 'no_data'}）`;
    g.push({
      id: 'high_hold_holder_shrink', label: '参与结构·峰后持币人数净减少',
      value: val,
      line: `holdersNow − holdersAtHigh <= ${HIGH_HOLD_HOLDER_SHRINK_MIN_DELTA} 或 降幅 <= ${HIGH_HOLD_HOLDER_SHRINK_MIN_GROWTH_PCT}%（买点时刻持币地址数较历史最高价所在秒结束时净减少 ≥5 个钱包 或 降幅 ≥10%——峰后前期持币者派发、新进散户补不满，高位站不住/没有足够用户接；缺证据 fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(hs && hs.hit),
    });
  }
  // T357/T391 做市买点帧门·前期主买波次超小额多钱包捆绑（FP107/FP122）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const tb = parts.mmThinMainBlocks || null;
    const hasW = tb && tb.waves !== null && tb.waves !== undefined;
    const hasWmw = tb && tb.waveMinWallets !== null && tb.waveMinWallets !== undefined;
    const hasWmax = tb && tb.waveMaxWalletBnb !== null && tb.waveMaxWalletBnb !== undefined;
    g.push({
      id: 'mm_thin_main_blocks', label: '组织性·前期主买波次超小额多钱包捆绑',
      value: `前期捆绑波次${hasW ? ` ${tb.waves} 个` : ' —'}｜最早两波次最小钱包${hasWmw ? ` ${tb.waveMinWallets} 钱包` : ' —'}｜最早两波次单钱包最大买额${hasWmax ? ` ${Number(tb.waveMaxWalletBnb.toFixed(2))}B` : ' —'}`,
      line: `launchBuyBundleWaves>=${MM_THIN_MAIN_BLOCKS_MIN_WAVES} ∧ launchBundleWaveMinWallets>=${MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS} ∧ launchBundleWaveMaxWalletBnb<=${MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB}B（≥2 个前期捆绑波次 ∧ 最早两波次块较小钱包数 ≥8 ∧ 最早两波次块单钱包买入额最大值 ≤0.17 BNB——两个最前期主买波次块都是超多钱包捆绑 × 每钱包超小额（最大值口径：一个大额混着若干超小额不误伤）=穷庄批量小额扫单、拉不起来倾向同块集中砸盘；T391 改每钱包最大值口径取代块总额≤0.79——14 钱包×0.07 块总额 0.99 会越过总额线；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(tb && tb.hit),
    });
  }
  // T358 做市买点帧门·买点前尾窗买盘空白（FP108）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const tq = parts.mmTailQuiet || null;
    const hasT6 = tq && tq.tailBuyBnb6s !== null && tq.tailBuyBnb6s !== undefined;
    const hasT4 = tq && tq.tailBuyBnb4s !== null && tq.tailBuyBnb4s !== undefined;
    const hasGb = tq && tq.prevTickGapBlocks !== null && tq.prevTickGapBlocks !== undefined;
    const hasGs = tq && tq.prevTickGapSec !== null && tq.prevTickGapSec !== undefined;
    g.push({
      id: 'mm_tail_quiet', label: '活跃度流动性·买点前尾窗买盘空白',
      value: `近6s买盘${hasT6 ? ` ${tq.tailBuyBnb6s}B` : ' —'}｜近4s买盘${hasT4 ? ` ${tq.tailBuyBnb4s}B` : ' —'}｜末块间隔${hasGb ? ` ${tq.prevTickGapBlocks}块` : ' —'}${hasGs ? `/${tq.prevTickGapSec}s` : ''}`,
      line: `tailBuyBnb6s <= ${MM_TAIL_QUIET_MAX_TAIL_BUY_BNB}B ∧ prevTickGapBlocks >= ${MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS}（买点前最近 6 秒累计买单额 ≤${MM_TAIL_QUIET_MAX_TAIL_BUY_BNB} BNB 连续买盘很薄 ∧ 紧邻买点有空块（上一笔 tick→当前块块差 ≥${MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS}＝中间至少空 4 块）——购买力空白 + 空窗断档同时成立（单看买盘额会误杀无空窗票，FP108 五窗 A/B Δ净 −1.3112B）；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(tq && tq.hit),
    });
  }
  // T375 做市买点帧门·低单块成交额弱庄（FP114）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const lb = parts.mmLowBlockLiquidity || null;
    const hasMed = lb && lb.blockLiquidityMedBnb !== null && lb.blockLiquidityMedBnb !== undefined;
    const hasBcr = lb && lb.buyCountRatioPct !== null && lb.buyCountRatioPct !== undefined;
    const hasBig = lb && lb.bigBuyersCount !== null && lb.bigBuyersCount !== undefined;
    g.push({
      id: 'mm_low_block_liquidity', label: '活跃度流动性·单块成交额过小弱庄',
      value: `块成交额中位${hasMed ? ` ${lb.blockLiquidityMedBnb}B` : ' —'}｜买笔占比${hasBcr ? ` ${lb.buyCountRatioPct}%` : ' —'}｜0.19B级买家${hasBig ? ` ${lb.bigBuyersCount}` : ' —'}${lb && lb.exempt ? '（活跃买盘+大户在场豁免）' : ''}`,
      line: `blockLiquidityMedBnb <= ${MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB}B（有交易块成交额中位 ≤${MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB} BNB——块数多而单块额度小=零散小单慢磨弱庄）∧ 豁免：buyCountRatioPct>=${MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT} ∧ bigBuyersCount>=${MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS}（买笔占比高、卖压轻 ∧ 0.19B 级大户 ≥${MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS} 在场）——激活=policy factorCheckArmActivate，仅普通做市币`,
      hit: !!(lb && lb.hit),
    });
  }
  // T383 做市买点帧门·连续小额多钱包捆绑块（FP117）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const ms = parts.mmMicroBundleStreak || null;
    const hasS = ms && ms.streak !== null && ms.streak !== undefined;
    g.push({
      id: 'mm_micro_bundle_streak', label: '组织性协同·连续小额多钱包捆绑块',
      value: `连续小额多钱包块${hasS ? ` ${ms.streak} 块` : ' —'}`,
      line: `microBundleBlockStreak >= ${MM_MICRO_BUNDLE_MIN_STREAK}（连续 ≥${MM_MICRO_BUNDLE_MIN_STREAK} 个相邻块（块号+1）每块同块 ≥6 个买入钱包 ∧ 该块每钱包买入额中位 ≤0.08 BNB——批量钱包脚本循环小额扫单、买盘非真实散户；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，做市系四类型）`,
      hit: !!(ms && ms.hit),
    });
  }
  // T382 修订 强势做市币·首块多钱包超小额捆绑（FP120）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const fb = parts.mmFirstBlockSmallBundle || null;
    const hasN = fb && fb.launchFirstBlockWallets !== null && fb.launchFirstBlockWallets !== undefined;
    const hasMax = fb && fb.firstBlockBuyMaxWalletBnb !== null && fb.firstBlockBuyMaxWalletBnb !== undefined;
    const hasTotal = fb && fb.firstBlockBuyTotalBnb !== null && fb.firstBlockBuyTotalBnb !== undefined;
    g.push({
      id: 'mm_first_block_small_bundle', label: '组织性·首块多钱包超小额捆绑',
      value: `首块钱包${hasN ? ` ${fb.launchFirstBlockWallets} 个` : ' —'}｜首块总额${hasTotal ? ` ${fb.firstBlockBuyTotalBnb}B` : ' —'}｜首块单钱包最大${hasMax ? ` ${fb.firstBlockBuyMaxWalletBnb}B` : ' —'}`,
      line: `launchFirstBlockWallets >= ${MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS} ∧ firstBlockBuyMaxWalletBnb <= ${MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB}B ∧ firstBlockBuyTotalBnb >= ${MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB}B（首块买入钱包数 ≥${MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS} ∧ 首块每个钱包买入额都不超过 ${MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB} BNB（最大值口径：一个大额混两个超小额不误伤）∧ 首块买入总额 ≥${MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB} BNB（这批小额捆绑的总额够大）——最早一批买入就是成规模的超小额钱包捆绑；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅强势做市币）`,
      hit: !!(fb && fb.hit),
    });
  }
  // T389 做市买点帧门·买单额度同区间（单庄分仓）（FP122）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const ub = parts.mmUniformBuyAmount || null;
    const hasR = ub && ub.coreRatio !== null && ub.coreRatio !== undefined;
    const hasC = ub && ub.coreCount !== null && ub.coreCount !== undefined;
    g.push({
      id: 'mm_uniform_buy_amount', label: '组织性协同·买单额度同区间（单庄分仓）',
      value: `核心带买额比${hasR ? ` ${ub.coreRatio}×` : ' —'}｜核心带笔数${hasC ? ` ${ub.coreCount}` : ' —'}`,
      line: `buyAmountCoreRatio <= ${MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO} ∧ buyAmountCoreCount >= ${MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT}（核心带=去尘 ≥0.01 且金额 ≥ 中位买额 0.5 倍的买单；核心带最大买额 ÷ 最小买额 ≤${MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO} 且笔数 ≥${MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT}——多钱包分仓统一额度买单全部挤在同一窄区间、没有大额也没有超小额离散=单庄批量分派；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，做市系四类型）`,
      hit: !!(ub && ub.hit),
    });
  }
  // T394 做市买点帧门·dev 自买仓已部分减持（FP126）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const dv = parts.mmDevPartialSell || null;
    const hasSb = dv && dv.selfBuyPct !== null && dv.selfBuyPct !== undefined;
    const hasH = dv && dv.holdPct !== null && dv.holdPct !== undefined;
    const hasR = dv && dv.retainPct !== null && dv.retainPct !== undefined;
    g.push({
      id: 'mm_dev_partial_sell', label: '参与结构·dev 自买仓已部分减持（留存 50%~75%）',
      value: `dev 自买${hasSb ? ` ${dv.selfBuyPct.toFixed(2)}%` : ' —'}｜当前留存${hasH ? ` ${dv.holdPct.toFixed(2)}%` : ' —'}｜留存比${hasR ? ` ${dv.retainPct}%` : ' —'}`,
      line: `devSelfBuySupplyPct >= ${MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT} ∧ devHoldSupplyPct >= ${MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT} ∧ devHoldSupplyPct > devSelfBuySupplyPct × ${MM_DEV_PARTIAL_SELL_MIN_RETAIN_PCT}% ∧ devHoldSupplyPct <= devSelfBuySupplyPct × ${MM_DEV_PARTIAL_SELL_MAX_RETAIN_PCT}% + ε（dev 创建交易自买 ≥${MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT}% 总供应 ∧ 到买点 dev 当前持仓 ≥${MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT}% 总供应 ∧ 已卖出 25%~50% 自买仓、仍留存 50%~75%——庄已开始分批出货且仍握大额抛压=弱庄边拉边出；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，做市系四类型）`,
      hit: !!(dv && dv.hit),
    });
  }
  // T393 做市买点帧门·首时点大买入后无像样买家（FP127）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const nb = parts.mmNoBuyerAfterFirstWave || null;
    const hasA = nb && nb.firstSecondBuyBnb !== null && nb.firstSecondBuyBnb !== undefined;
    const hasB = nb && nb.postFirstSecondMaxWalletBuyBnb !== null && nb.postFirstSecondMaxWalletBuyBnb !== undefined;
    g.push({
      id: 'mm_no_buyer_after_first_wave', label: '参与结构·首时点大买入后无像样买家',
      value: `首时点买入额${hasA ? ` ${nb.firstSecondBuyBnb}B` : ' —'}｜首时点外最大单钱包${hasB ? ` ${nb.postFirstSecondMaxWalletBuyBnb}B` : ' —'}`,
      line: `launchFirstSecondBuyBnb >= ${MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB} ∧ launchPostFirstSecondMaxWalletBuyBnb < ${MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB}（首时点=首块所在 block_time 秒内同秒块的买入 BNB 合计；首时点外最大单钱包=首买块不在首时点块集合内的钱包累计买入额最大值——首波大买入之后没有任何像样买家、只剩小额捆绑（≈作弊者）；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认）`,
      hit: !!(nb && nb.hit),
    });
  }
  // T395 做市买点帧门·近期单块急拉（FP128）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const br = parts.mmRecentBlockRise || null;
    const hasR = br && br.recentMaxBlockRisePct !== null && br.recentMaxBlockRisePct !== undefined;
    const hasA = br && br.maxBlockRisePct !== null && br.maxBlockRisePct !== undefined;
    g.push({
      id: 'mm_recent_block_rise', label: '点位形态·近期单块急拉',
      value: `近${MM_RECENT_BLOCK_RISE_WINDOW_SEC}s最大单块涨幅${hasR ? ` ${br.recentMaxBlockRisePct}%` : ' —'}｜全史最大${hasA ? ` ${br.maxBlockRisePct}%` : ' —'}`,
      line: `recentMaxBlockRisePct >= ${MM_RECENT_BLOCK_RISE_MIN_PCT}%（买点前 ${MM_RECENT_BLOCK_RISE_WINDOW_SEC}s 内已结算块的最大单块收盘涨幅 ≥${MM_RECENT_BLOCK_RISE_MIN_PCT}%——单块急拉后买点接在高位；全史最大键 maxBlockRisePct 仅展示；任一键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅后段做市 market_maker_late_pit）`,
      hit: !!(br && br.hit),
    });
  }
  // T402 续三 做市买点帧门·峰后流动性枯竭（FP129）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const pp = parts.mmPostPeakDry || null;
    const hasPl = pp && pp.postPeakLiqPct !== null && pp.postPeakLiqPct !== undefined;
    g.push({
      id: 'mm_post_peak_dry', label: '点位形态·峰后流动性枯竭',
      value: `峰后流动性比${hasPl ? ` ${pp.postPeakLiqPct}%` : ' —（峰值就在此刻 / 键缺席）'}`,
      line: `postPeakLiqPct < ${MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT}%（峰后流动性比：峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒 ×100 <${MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT}%——最大一波流动性过去后买盘枯竭；键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm）`,
      hit: !!(pp && pp.hit),
    });
  }

  // T402 续四 首个大买入块后有交易块数不足（FP130）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const fb = parts.mmFirstBigBuyBlocks || null;
    const has05 = fb && fb.tradedBlkCountSinceFirstBigBuy05 !== null && fb.tradedBlkCountSinceFirstBigBuy05 !== undefined;
    const has08 = fb && fb.tradedBlkCountSinceFirstBigBuy08 !== null && fb.tradedBlkCountSinceFirstBigBuy08 !== undefined;
    g.push({
      id: 'mm_first_big_buy_blocks', label: '活跃度·首个大买入块后有交易块数不足',
      value: `0.5B块起块数${has05 ? ` ${fb.tradedBlkCountSinceFirstBigBuy05}` : ' —'}｜0.8B块起块数${has08 ? ` ${fb.tradedBlkCountSinceFirstBigBuy08}` : ' —'}`,
      line: `tradedBlkCountSinceFirstBigBuy05 < ${MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT} OR tradedBlkCountSinceFirstBigBuy08 < ${MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT}（首个大买入块=块买入额 ≥0.5 / 0.8 BNB 的首个块；自该块起有交易块数 <${MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT} 的一个成立即拒；两键各自键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm）`,
      hit: !!(fb && fb.hit),
    });
  }
  // T402 续五 首个大买入块距今过久（FP131）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const fs2 = parts.mmFirstBigBuyStale || null;
    const a08 = fs2 && fs2.tokenAgeSecSinceFirstBigBuy08 !== null && fs2.tokenAgeSecSinceFirstBigBuy08 !== undefined;
    g.push({
      id: 'mm_first_big_buy_stale', label: '点位形态·首个大买入块距今过久',
      value: `首大买入(0.8B)距今${a08 ? ` ${fs2.tokenAgeSecSinceFirstBigBuy08}s` : ' —'}`,
      line: `tokenAgeSecSinceFirstBigBuy08 > ${MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC}（首个块买入额 ≥0.8 BNB 的首个大买入块首笔 tick 至今 >${MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC}s 即拒；≤${MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC}s 放行；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm）`,
      hit: !!(fs2 && fs2.hit),
    });
  }
  // T402 续六 长期交易后破发（FP132）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const lb = parts.mmLaunchBreakBigAge || null;
    const hasM = lb && lb.minVsFirstPricePct !== null && lb.minVsFirstPricePct !== undefined;
    const hasA = lb && lb.tokenAgeSecSinceFirstBigBuy08 !== null && lb.tokenAgeSecSinceFirstBigBuy08 !== undefined;
    g.push({
      id: 'mm_launch_break_big_age', label: '点位形态·破发且首个大买入块距今过久',
      value: `最低/首价${hasM ? ` ${lb.minVsFirstPricePct}%` : ' —'}｜B0=0.8块距今${hasA ? ` ${lb.tokenAgeSecSinceFirstBigBuy08}s` : ' —'}`,
      line: `minVsFirstPricePct < 0 AND tokenAgeSecSinceFirstBigBuy08 > ${MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC}（历史最低可靠价跌破首笔成交价=破发 ∧ B0=0.8 首个大买入块距今 >${MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC}s=长期交易后破发；任一键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm）`,
      hit: !!(lb && lb.hit),
    });
  }
  // T404 最近4个有成交块持有者净不增长（FP133）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const h4 = parts.mmHolderRecent4NoGrowth || null;
    const has = h4 && h4.holderRecent4BlockNetChange !== null && h4.holderRecent4BlockNetChange !== undefined;
    g.push({
      id: 'mm_holder_recent4_no_growth', label: '参与结构·最近4个有成交块持有者净不增长',
      value: `最近4块持有者净变化${has ? ` ${h4.holderRecent4BlockNetChange}` : ' —'}`,
      line: `holderRecent4BlockNetChange <= ${MM_HOLDER_RECENT4_NO_GROWTH_MAX_NET_CHANGE}（最近 4 个有成交块：最新块持有者数 − 4 块前持有者数 ≤0=买点前 4 块持有者净不增长；不足 5 个块点 / 键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm）`,
      hit: !!(h4 && h4.hit),
    });
  }
  // T404 持有者快速深回撤又拉回（FP133）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const fd = parts.mmHolderFastDrawdownRebound || null;
    const hasAbs = fd && fd.holderFastDrawdownAbs !== null && fd.holderFastDrawdownAbs !== undefined;
    const hasDrop = fd && fd.holderFastDrawdownDropBlocks !== null && fd.holderFastDrawdownDropBlocks !== undefined;
    const hasJump = fd && fd.holderFastDrawdownReboundJump !== null && fd.holderFastDrawdownReboundJump !== undefined;
    const hasRecB = fd && fd.holderFastDrawdownRecoveryBlocks !== null && fd.holderFastDrawdownRecoveryBlocks !== undefined;
    const hasRecMs = fd && fd.holderFastDrawdownRecoveryMs !== null && fd.holderFastDrawdownRecoveryMs !== undefined;
    g.push({
      id: 'mm_holder_fast_drawdown_rebound', label: '参与结构·持有者快速深回撤又拉回',
      value: `回撤${hasAbs ? ` ${fd.holderFastDrawdownAbs}` : ' —'}${hasDrop ? `(${fd.holderFastDrawdownDropBlocks}块)` : ''}｜单块回升${hasJump ? ` +${fd.holderFastDrawdownReboundJump}` : ' —'}｜拉回${hasRecB ? ` ${fd.holderFastDrawdownRecoveryBlocks}块` : ' —'}${hasRecMs ? `/${fd.holderFastDrawdownRecoveryMs}ms` : ''}`,
      line: `holderFastDrawdownHit == 1（running-peak 持有者回撤绝对 ≥${MM_HOLDER_FAST_DRAWDOWN_MIN_ABS} ∧ 回撤跨真实区块 ≤${MM_HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS} ∧ 谷底→首次收回前高(>=peak) ≤${MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS} 真实区块且 ≤${MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS}ms ∧ 谷底→收回窗口内最大单块回升 ≥${MM_HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP}；块点不足 / 键缺席 fail-open——激活=policy factorCheckArmActivate，仅早买待确认 mm_early_confirm）`,
      hit: !!(fd && fd.hit),
    });
  }
  // T405 高点站住臂·交易途中90秒空窗（FP134）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const hg = parts.highHoldGap90 || null;
    const hasG = hg && hg.maxTickGapAfter20TradesSec !== null && hg.maxTickGapAfter20TradesSec !== undefined;
    const hasF = hg && hg.famousLifetimeBuyBnb !== null && hg.famousLifetimeBuyBnb !== undefined;
    g.push({
      id: 'high_hold_gap90', label: '流动性·交易途中90秒空窗',
      value: `前期${HIGH_HOLD_GAP90_EARLY_TRADES}笔后最长空窗${hasG ? ` ${hg.maxTickGapAfter20TradesSec}s` : ' —'}｜famous累计买入${hasF ? ` ${hg.famousLifetimeBuyBnb}` : ' —'}`,
      line: `maxTickGapAfter20TradesSec>${HIGH_HOLD_GAP90_MIN_SEC}s ∧ famousLifetimeBuyBnb<${HIGH_HOLD_GAP90_FAMOUS_MIN}（空窗开始前累计交易>${HIGH_HOLD_GAP90_EARLY_TRADES} 笔后出现 >90s 无成交空窗 ∧ famous 累计买入不足 1.0＝既非前期薄盘、也非高热 famous 票；前期 20 笔内空窗不计 / 键缺席 fail-open——激活=policy factorCheckArmActivate，仅 high_hold_retail）`,
      hit: !!(hg && hg.hit),
    });
  }
  // T415 高点站住臂·首笔高市值回落（FP136）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const hl = parts.highHoldLaunchMcapDump || null;
    const hasL = hl && hl.launchMarketCapBnb !== null && hl.launchMarketCapBnb !== undefined;
    const hasE = hl && hl.earlyReturn !== null && hl.earlyReturn !== undefined;
    g.push({
      id: 'high_hold_launch_mcap_dump', label: '点位形态·首笔高市值回落',
      value: `首笔折算市值${hasL ? ` ${hl.launchMarketCapBnb.toFixed(2)} BNB` : ' —'}｜较首笔${hasE ? ` ${hl.earlyReturn}%` : ' —'}`,
      line: `marketCap×firstPrice/currentPrice > ${HIGH_HOLD_HIGH_LAUNCH_MIN_MCAP_BNB} BNB ∧ earlyReturn < ${HIGH_HOLD_HIGH_LAUNCH_MAX_EARLY_RETURN_PCT}（首笔成交价折算市值超过 high_hold_retail 市值上限 ${HIGH_HOLD_HIGH_LAUNCH_MIN_MCAP_BNB} BNB ∧ 当前价低于首笔成交价＝高市值开盘后回落，不是拉升后站住；任一键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate，仅 high_hold_retail）`,
      hit: !!(hl && hl.hit),
    });
  }
  // T422 做市买点帧门·最近4块持有者上涨步数不足（FP137）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const hw = parts.mmHolderRecent4Weak || null;
    const hasW = hw && hw.holderTrendRecent4RiseCount !== null && hw.holderTrendRecent4RiseCount !== undefined;
    g.push({
      id: 'mm_holder_recent4_weak', label: '参与结构·最近4块持有者上涨步数不足',
      value: `最近4块上涨步数${hasW ? ` ${hw.holderTrendRecent4RiseCount}/4` : ' —'}`,
      line: `holderTrendRecent4RiseCount < ${MM_HOLDER_RECENT4_WEAK_MIN_RISES}（最近 4 次块间变更中持币数严格上涨步数 ≤${MM_HOLDER_RECENT4_WEAK_MIN_RISES - 1}=最近 4 块上涨不足 ${MM_HOLDER_RECENT4_WEAK_MIN_RISES} 步；不足 5 个块点 / 键缺席 / 非有限数 fail-open——激活=policy factorCheckArmActivate，仅普通做市币）`,
      hit: !!(hw && hw.hit),
    });  // T423 做市买点帧门·前两大捆绑簇持仓过低（FP138/FP139 famous 高热线）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const tb = parts.mmTop2BundleHoldLow || null;
    const hasV = tb && tb.top2BundleClusterHoldCircPct !== null && tb.top2BundleClusterHoldCircPct !== undefined;
    const hasF = tb && tb.famousLifetimeBuyBnb !== null && tb.famousLifetimeBuyBnb !== undefined;
    g.push({
      id: 'mm_top2_bundle_hold_low', label: '参与结构·前两大捆绑簇持仓过低',
      value: `前两大捆绑簇持仓占流通${hasV ? ` ${tb.top2BundleClusterHoldCircPct.toFixed(1)}%` : ' —'}｜famous买入${hasF ? ` ${tb.famousLifetimeBuyBnb.toFixed(2)} BNB` : ' —'}`,
      line: `top2BundleClusterHoldCircPct <= ${MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT} ∧ famousLifetimeBuyBnb < ${MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB}（前两大捆绑簇持仓占流通 ≤${MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT}% 且 famous 买入不足 ${MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB} BNB=涨幅靠少数大捆绑拉起、散户承接不够 → 拒；famous 高热 ≥${MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB} BNB 豁免；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(tb && tb.hit),
    });
  }
  // T424 做市买点帧门·买前机器钱包净买入过重（FP140）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const mn = parts.mmMachineNetBuyHeavy || null;
    const hasM = mn && mn.machineNetBuy180 !== null && mn.machineNetBuy180 !== undefined;
    g.push({
      id: 'mm_machine_net_buy_heavy', label: '组织性协同·买前机器净买过重',
      value: `买前180s机器钱包净买入${hasM ? ` ${mn.machineNetBuy180}B` : ' —'}`,
      line: `machineNetBuy180 >= ${MM_MACHINE_NET_BUY_HEAVY_MIN_BNB}B（买前 180 秒机器钱包（静态名单 arbitrager/sandwich_bot）净买入额，买 + 卖 −；机器净买过大=短期易被砸/做市方要先洗出去；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(mn && mn.hit),
    });
  }
  // T430 做市买点帧门·早买真实持币者过少（FP141）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const mh = parts.mmEarlyRealHoldersThin || null;
    const hasH = mh && mh.holdersExSybil !== null && mh.holdersExSybil !== undefined;
    g.push({
      id: 'mm_early_real_holders_thin', label: '参与结构·早买真实持币者过少',
      value: `剔sybil后真实持币钱包数${hasH ? ` ${mh.holdersExSybil}` : ' —'}`,
      line: `holdersExSybil <= ${MM_EARLY_REAL_HOLDERS_THIN_MAX}（净持仓钱包数扣除 sybil 大簇正净持仓钱包后的真实持币钱包 ≤${MM_EARLY_REAL_HOLDERS_THIN_MAX}=筹码未扩散/真实散户参与不足；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(mh && mh.hit),
    });
  }

  // T432 高点站住 / 普通做市币 5 条显式激活门控（FP142）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const hs = parts.highHoldSellTickHeavy || null;
    const hasS = hs && hs.buyCountRatioPct !== null && hs.buyCountRatioPct !== undefined;
    g.push({
      id: 'high_hold_sell_tick_heavy', label: '参与结构·卖笔数占比偏高',
      value: `买笔占比${hasS ? ` ${hs.buyCountRatioPct}%` : ' —'}`,
      line: `buyCountRatioPct <= ${HIGH_HOLD_SELL_TICK_HEAVY_MAX_BUY_RATIO_PCT}%（全生命周期买笔数÷总成交笔数×100；卖单笔数占比 >=43.29%=卖单偏多/承接弱；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(hs && hs.hit),
    });
  }
  {
    const ha = parts.highHoldAct90Heavy || null;
    const hasA = ha && ha.actTotalBnb90s !== null && ha.actTotalBnb90s !== undefined;
    g.push({
      id: 'high_hold_act90_heavy', label: '点位形态·90秒成交额高位放量后降温',
      value: `90s总成交额${hasA ? ` ${ha.actTotalBnb90s}B` : ' —'}`,
      line: `actTotalBnb90s >= ${HIGH_HOLD_ACT90_HEAVY_MIN_BNB.toFixed(4)}B（买点前90s买+卖总成交额；HHR已要求30s<=4.5B，90s仍高=放量在30~90s前、最近30s已降温的高位换手；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(ha && ha.hit),
    });
  }
  {
    const rb = parts.mmRegBlkNetBuyWeak || null;
    const hasB = rb && rb.blkNetBuyRatioPct !== null && rb.blkNetBuyRatioPct !== undefined;
    g.push({
      id: 'mm_reg_blk_net_buy_weak', label: '卖压出货·最近9秒净买不占优',
      value: `块窗净买占比${hasB ? ` ${rb.blkNetBuyRatioPct}%` : ' —'}`,
      line: `blkNetBuyRatioPct <= ${MM_REG_BLK_NET_BUY_WEAK_MAX_PCT}%（最近20块≈9s (Σ买−Σ卖)/(Σ买+Σ卖)×100；净买未明显压过卖盘=做市台阶缺净买接力；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(rb && rb.hit),
    });
  }
  {
    const ro = parts.mmRegAct15sOverheated || null;
    const hasO = ro && ro.actTotalBnb15s !== null && ro.actTotalBnb15s !== undefined;
    g.push({
      id: 'mm_reg_act15s_overheated', label: '点位形态·临近买点成交过热',
      value: `15s总成交额${hasO ? ` ${ro.actTotalBnb15s}B` : ' —'}`,
      line: `actTotalBnb15s >= ${MM_REG_ACT15S_OVERHEATED_MIN_BNB.toFixed(4)}B（买点前15s买+卖总成交额含最近10s；过高=临近买点成交过热/追高段；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(ro && ro.hit),
    });
  }
  {
    const rg = parts.mmRegPostGapBuyThin || null;
    const hasG = rg && rg.legPostGapBuyBnb !== null && rg.legPostGapBuyBnb !== undefined && rg.legMaxGapSec !== null && rg.legMaxGapSec !== undefined;
    g.push({
      id: 'mm_reg_post_gap_buy_thin', label: '点位形态·上涨腿断档后买盘薄',
      value: hasG ? `空档后买入 ${rg.legPostGapBuyBnb}B（空档 ${rg.legMaxGapSec}s）` : ' —',
      line: `legMaxGapSec > 0 AND legPostGapBuyBnb <= ${MM_REG_POST_GAP_BUY_THIN_MAX_BNB}B（当前上涨腿有真实时间空档且断档后累计买入<=0.594B=断档后无买盘接力；无空档证据 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(rg && rg.hit),
    });
  }

  // loop-20261220-1355Z P-7 行为等价拆分的 6 条独立原子臂（FP144）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const wc = parts.mmEarlyWaveCrowd || null;
    const hasW = wc && wc.launchFirstWaveWallets !== null && wc.launchFirstWaveWallets !== undefined;
    g.push({
      id: 'mm_early_wave_crowd', label: '参与结构·早买首波钱包拥挤',
      value: `首波钱包数${hasW ? ` ${wc.launchFirstWaveWallets}` : ' —'}`,
      line: `launchFirstWaveWallets >= ${MM_EARLY_WAVE_CROWD_MIN_WALLETS}（出生2s首波钱包数>=${MM_EARLY_WAVE_CROWD_MIN_WALLETS}=浮筹拥挤；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(wc && wc.hit),
    });
  }
  {
    const fp = parts.mmEarlyFirstBlockPump || null;
    const hasF = fp && fp.firstBlockRiseFromLaunchPct !== null && fp.firstBlockRiseFromLaunchPct !== undefined;
    g.push({
      id: 'mm_early_first_block_pump', label: '点位形态·早买首块脉冲追高',
      value: `首块较发行价${hasF ? ` ${fp.firstBlockRiseFromLaunchPct}%` : ' —'}`,
      line: `firstBlockRiseFromLaunchPct >= ${MM_EARLY_FIRST_BLOCK_PUMP_MIN_PCT}%（首块末价较发行地板涨幅过高=首块脉冲后追高；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(fp && fp.hit),
    });
  }
  {
    const wm = parts.mmEarlyWeakMomentum || null;
    const hasM = wm && wm.earlyReturn !== null && wm.earlyReturn !== undefined;
    g.push({
      id: 'mm_early_weak_momentum', label: '点位形态·早买出生后无跟涨',
      value: `现价较首笔${hasM ? ` ${wm.earlyReturn}%` : ' —'}`,
      line: `earlyReturn <= ${MM_EARLY_WEAK_MOMENTUM_MAX_PCT}%（现价较首笔成交涨幅过低=出生后无跟涨；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(wm && wm.hit),
    });
  }
  {
    const nd = parts.mmEarlyNeverDippedFloor || null;
    const hasN = nd && nd.launchMinVsFloorPct !== null && nd.launchMinVsFloorPct !== undefined;
    g.push({
      id: 'mm_early_never_dipped_floor', label: '点位形态·早买全程高溢价未回踩',
      value: `历史最低较地板${hasN ? ` ${nd.launchMinVsFloorPct}%` : ' —'}`,
      line: `launchMinVsFloorPct >= ${MM_EARLY_NEVER_DIPPED_FLOOR_MIN_PCT}%（历史最低较发行地板涨幅过高=全程高溢价未换手回踩；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(nd && nd.hit),
    });
  }
  {
    const lb = parts.mmEarlyLowBlockNetBuy || null;
    const hasL = lb && lb.blkNetBuyRatioPct !== null && lb.blkNetBuyRatioPct !== undefined;
    g.push({
      id: 'mm_early_low_block_net_buy', label: '卖压出货·早买块净买薄',
      value: `块窗净买占比${hasL ? ` ${lb.blkNetBuyRatioPct}%` : ' —'}`,
      line: `blkNetBuyRatioPct <= ${MM_EARLY_LOW_BLOCK_NET_BUY_MAX_PCT}%（最近20块净买比过低=无净买吸收；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(lb && lb.hit),
    });
  }
  {
    const hc = parts.mmEarlyHoldersCrowded || null;
    const hasH = hc && hc.holdersExDust !== null && hc.holdersExDust !== undefined;
    g.push({
      id: 'mm_early_holders_crowded', label: '参与结构·早买诚实持币钱包拥挤',
      value: `非尘持币钱包${hasH ? ` ${hc.holdersExDust}` : ' —'}`,
      line: `holdersExDust >= ${MM_EARLY_HOLDERS_CROWDED_MIN}（净持仓>=0.015B钱包数>=24=早期筹码分散拥挤；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(hc && hc.hit),
    });
  }
  {
    const aw = parts.highHoldAnchorWhaleBuy || null;
    const hasA = aw && aw.anchor15sMaxBuyBnb !== null && aw.anchor15sMaxBuyBnb !== undefined;
    g.push({
      id: 'high_hold_anchor_whale_buy', label: '参与结构·买点前15秒单笔大额买单',
      value: `买前15s最大单笔买入${hasA ? ` ${aw.anchor15sMaxBuyBnb}B` : ' —'}`,
      line: `anchor15sMaxBuyBnb >= ${HIGH_HOLD_ANCHOR_WHALE_BUY_MIN_BNB} B（买点前 15 秒窗最大单笔买入额过大=单笔大单/大户脉冲拉高、无散户分散接力；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(aw && aw.hit),
    });
  }
  {
    const wr = parts.mmLateWeakReboundPit || null;
    const hasW = wr && wr.reboundFromLow5sPct !== null && wr.reboundFromLow5sPct !== undefined;
    g.push({
      id: 'mm_late_weak_rebound_pit', label: '点位形态·坑底弱反弹（承接未确认）',
      value: `5秒自低点反弹${hasW ? ` ${wr.reboundFromLow5sPct}%` : ' —'}`,
      line: `reboundFromLow5sPct <= ${MM_LATE_WEAK_REBOUND_PIT_MAX_PCT}%（买点前 5 秒自局部低点反弹幅度 ≤14.58%=现价仍贴坑底/刚创新低、无承接确认；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(wr && wr.hit),
    });
  }

  // loop-20261221-0018Z base-arms 4 条未激活显式激活臂（FP146）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const nb = parts.highHoldNetBuyNegative || null;
    const hasNb = nb && nb.tradesNetBuyRatioLongWin !== null && nb.tradesNetBuyRatioLongWin !== undefined;
    g.push({
      id: 'high_hold_net_buy_negative', label: '卖压出货·高点净买比转负',
      value: `主趋势净买比${hasNb ? ` ${nb.tradesNetBuyRatioLongWin}%` : ' —'}`,
      line: `tradesNetBuyRatioLongWin <= ${HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT}%（最近100笔主趋势(Σ买−Σ卖)÷Σ买×100 <=15=卖额约为买额85%以上净卖压压倒买盘；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(nb && nb.hit),
    });
  }
  {
    const ppl = parts.mmEarlyPostPeakLiqHigh || null;
    const hasP = ppl && ppl.postPeakLiqPct !== null && ppl.postPeakLiqPct !== undefined;
    g.push({
      id: 'mm_early_post_peak_liq_high', label: '点位形态·早买无主导启动峰',
      value: `峰后流动性比${hasP ? ` ${ppl.postPeakLiqPct}%` : ' —'}`,
      line: `postPeakLiqPct >= ${MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT}%（峰值秒之后有成交各秒成交额中位数 ÷ 峰值秒成交额×100 >=56.8%=无主导启动峰/逐秒均匀成交；null=峰值就在当下 fail-open；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(ppl && ppl.hit),
    });
  }
  {
    const mb = parts.mmEarlyMicroBundleSingle || null;
    const hasM = mb && mb.microBundleBlockStreak !== null && mb.microBundleBlockStreak !== undefined;
    g.push({
      id: 'mm_early_micro_bundle_single', label: '组织行为·早买单块小额捆绑',
      value: `小额捆绑块连续${hasM ? ` ${mb.microBundleBlockStreak}` : ' —'}`,
      line: `microBundleBlockStreak >= ${MM_EARLY_MICRO_BUNDLE_SINGLE_MIN_STREAK}（同块≥6钱包∧每钱包买入额中位≤0.08B 的相邻块最长连续数 >=1=买点前出现小额多钱包捆绑块；键缺席/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(mb && mb.hit),
    });
  }
  {
    const eb = parts.mmRegEffectiveBuyersThin || null;
    const hasE = eb && eb.bundledEffBuyers300 !== null && eb.bundledEffBuyers300 !== undefined;
    const hasB = eb && eb.buyCount60s !== null && eb.buyCount60s !== undefined;
    g.push({
      id: 'mm_reg_effective_buyers_thin', label: '参与结构·有效独立买家过少',
      value: `300s有效独立买家${hasE ? ` ${eb.bundledEffBuyers300}` : ' —'} / 60s买入笔${hasB ? ` ${eb.buyCount60s}` : ' —'}`,
      line: `bundledEffBuyers300 <= ${MM_REG_EFFECTIVE_BUYERS_THIN_MAX} AND buyCount60s >= ${MM_REG_EFFECTIVE_BUYERS_THIN_MIN_BUY_COUNT_60S}（300s窗捆绑簇折算后有效独立买家实体数<=14 ∧ 买前60s买入笔数>=1 证据门；两键任一缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(eb && eb.hit),
    });
  }

  // loop-20261221-0237Z base-arms 4 条未激活显式激活臂（FP147）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const bl = parts.mmEarlyBlockLiqUniform || null;
    const hasBl = bl && bl.blockLiquidityCv !== null && bl.blockLiquidityCv !== undefined;
    g.push({
      id: 'mm_early_block_liq_uniform', label: '流动性·早买各块成交额过于均匀',
      value: `块成交额变异系数${hasBl ? ` ${bl.blockLiquidityCv}` : ' —'}`,
      line: `blockLiquidityCv <= ${MM_EARLY_BLOCK_LIQ_UNIFORM_MAX_CV}（全史各「有交易块」买+卖成交额总体变异系数（标准差÷均值）<=0.423=每块成交额几乎等量、无突出大额主买块/块间起伏；<2 个有交易块或均值 0→null；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(bl && bl.hit),
    });
  }
  {
    const fs = parts.mmEarlyFirstBlockShareHigh || null;
    const hasFs = fs && fs.firstBlockBuyAmountSharePct !== null && fs.firstBlockBuyAmountSharePct !== undefined;
    g.push({
      id: 'mm_early_first_block_share_high', label: '点位形态·早买首块买盘前置占比过高',
      value: `首块买入额占比${hasFs ? ` ${fs.firstBlockBuyAmountSharePct}%` : ' —'}`,
      line: `firstBlockBuyAmountSharePct >= ${MM_EARLY_FIRST_BLOCK_SHARE_HIGH_MIN_PCT}%（首块买入额 ÷ 截至买点总买入额×100 >=37.62%=首块买盘前置占比过高；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(fs && fs.hit),
    });
  }
  {
    const sy = parts.highHoldSybilClusterOverhang || null;
    const hasSy = sy && sy.sybilClusterHolderCircPct !== null && sy.sybilClusterHolderCircPct !== undefined;
    g.push({
      id: 'high_hold_sybil_cluster_overhang', label: '参与结构·Sybil 大簇持仓过重',
      value: `Sybil大簇持仓占流通${hasSy ? ` ${sy.sybilClusterHolderCircPct}%` : ' —'}`,
      line: `sybilClusterHolderCircPct >= ${HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT}%（sybil 大簇内钱包合计正净持仓 ÷ 流通×100 >=${HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT}%=大簇合计持仓占流过重；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(sy && sy.hit),
    });
  }
  {
    const bh = parts.highHoldBlockLiquidityHeavy || null;
    const hasBh = bh && bh.blockLiquidityMedBnb !== null && bh.blockLiquidityMedBnb !== undefined;
    g.push({
      id: 'high_hold_block_liquidity_heavy', label: '流动性·每块成交额中位过高（高位频繁换手/派发）',
      value: `每块成交额中位${hasBh ? ` ${bh.blockLiquidityMedBnb}B` : ' —'}`,
      line: `blockLiquidityMedBnb >= ${HIGH_HOLD_BLOCK_LIQUIDITY_HEAVY_MIN_BNB} B（全史各「有交易块」买+卖成交额中位数 >=0.1988 B=高位频繁换手/派发；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(bh && bh.hit),
    });
  }

  // loop-20261221-0635Z base-arms 2 条未激活显式激活臂（FP149）：恒算展示，仅 policy factorCheckArmActivate 激活才拦
  {
    const bw = parts.highHoldBurstWaveSellHeavy || null;
    const hasBw = bw && bw.burstWaveSellBnb !== null && bw.burstWaveSellBnb !== undefined;
    g.push({
      id: 'high_hold_burst_wave_sell_heavy', label: '砸盘出货·断流重启 burst 波内累计卖出金额高（派发/筹码松动）',
      value: `断流重启波内累计卖出${hasBw ? ` ${bw.burstWaveSellBnb}B` : ' —'}`,
      line: `burstWaveSellBnb >= ${HIGH_HOLD_BURST_WAVE_SELL_HEAVY_MIN_BNB} B（断流重启 burst 波内累计卖出金额高（派发/筹码松动）——本波自上一次 ≥30s 断流结束后累计的卖出 BNB 总额 >=3.02 B；该键依赖 ≥30s 断流，未断流票=0 不被本臂约束；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(bw && bw.hit),
    });
  }
  {
    const ae = parts.mmEarlyAgeSinceFirstBigBuyRecent || null;
    const hasAe = ae && ae.tokenAgeSecSinceFirstBigBuy05 !== null && ae.tokenAgeSecSinceFirstBigBuy05 !== undefined;
    g.push({
      id: 'mm_early_age_since_first_big_buy_recent', label: '点位形态·早买首个大买入块刚出现即追高（≤3.8s）',
      value: `首大买入块距今${hasAe ? ` ${ae.tokenAgeSecSinceFirstBigBuy05}s` : ' —'}`,
      line: `tokenAgeSecSinceFirstBigBuy05 <= ${MM_EARLY_AGE_SINCE_FIRST_BIG_BUY_RECENT_MAX_SEC}（首个 ≥0.5 BNB 大买入块刚出现 ≤3.8 秒即触发＝大买单刚落地还没经过足够承接时间就追入；触发帧 tradedBlkCountSinceFirstBigBuy05 实际为 5~6 个有交易块、只是压缩在约 3.5s 内快速完成，与活跃臂 mm_first_big_buy_blocks「<5 块」为同键族相邻边界；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(ae && ae.hit),
    });
  }

  // 2026-12-21 Case 立门·早买前同钱包原数卖回离场（FP150）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const es = parts.mmEarlySameWalletRoundtrip || null;
    const hasEsShare = es && es.sellSharePct !== null && es.sellSharePct !== undefined;
    const hasEsCross = es && es.crossSellCount !== null && es.crossSellCount !== undefined;
    g.push({
      id: 'mm_early_same_wallet_roundtrip', label: '参与结构·早买前同钱包原数卖回离场',
      value: `卖单原数卖回占比${hasEsShare ? ` ${es.sellSharePct}%` : ' —'}｜跨钱包配对卖单${hasEsCross ? ` ${es.crossSellCount}` : ' —'}`,
      line: `exactRoundTripSellSharePct >= ${MM_EARLY_SAME_WALLET_ROUNDTRIP_MIN_SELL_SHARE_PCT}% ∧ crossWalletExactSellCount <= ${MM_EARLY_SAME_WALLET_ROUNDTRIP_MAX_CROSS_SELLS}（卖单中原数卖回占比 ≥60% 且跨钱包同额配对=0——原数卖回全部为同钱包往返=早期买家买入后原数卖回离场、非跨钱包对倒刷量；无卖单/键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(es && es.hit),
    });
  }

  // 2026-12-21 Case 立门·早买巨块买单（FP151；FP153 加形态豁免）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const eh = parts.mmEarlyHugeBlockBuy || null;
    const hasEh = eh && eh.maxBlockBuyBnb !== null && eh.maxBlockBuyBnb !== undefined;
    const hasEhMed = eh && eh.blockLiquidityMedBnb !== null && eh.blockLiquidityMedBnb !== undefined;
    const hasEhCv = eh && eh.blockLiquidityCv !== null && eh.blockLiquidityCv !== undefined;
    g.push({
      id: 'mm_early_huge_block_buy', label: '点位形态·早买巨块买单拉盘',
      value: `最大单块买额${hasEh ? ` ${eh.maxBlockBuyBnb}B` : ' —'}｜块成交额中位${hasEhMed ? ` ${eh.blockLiquidityMedBnb}B` : ' —'}｜块成交额CV${hasEhCv ? ` ${eh.blockLiquidityCv}` : ' —'}${eh && eh.exempt ? '（形态豁免·整体大额块）' : ''}`,
      line: `maxBlockBuyBnb >= ${MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB}B（全史单个区块买入总额最大值 ≥2.42 BNB——一个块的大买单把价格顶上去、买点接在巨块顶部；阈值取数据空档 2.3862~2.6247 内、高于当时普通做市币 mm_big_block_buy 线 1.35（A1 K5 FP181 后 2.6；organic 帧上 1.35 命中组 ROI +20.7% 为反证）；**形态豁免**：blockLiquidityMedBnb >= ${MM_EARLY_HUGE_BLOCK_BUY_EXEMPT.minBlockLiquidityMedBnb} ∧ blockLiquidityCv <= ${MM_EARLY_HUGE_BLOCK_BUY_EXEMPT.maxBlockLiquidityCv} = 整体买入块基本都是大额（全块大额均匀）→ 不拦；cv/med 缺键豁免不成立照拦；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(eh && eh.hit),
    });
  }

  // T446 做市买点帧门·小额多钱包买入块占比过高（FP152）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const sb = parts.mmSmallBundleShareHigh || null;
    g.push({
      id: 'mm_small_bundle_share_high', label: '参与结构·小额多钱包买入块占比过高',
      value: `小买入块参与钱包占比${sb && sb.sharePct != null ? ` ${sb.sharePct}%` : ' —'}｜单笔最大买额${sb && sb.maxSingleBuyBnb != null ? ` ${sb.maxSingleBuyBnb}B` : ' —'}｜top1持仓${sb && sb.top1HolderCircPct != null ? ` ${sb.top1HolderCircPct}%` : ' —'}${sb && sb.exempt ? '｜大额参与豁免' : ''}`,
      line: `smallBundle5WalletBuyerSharePct > ${MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT} ∧ 非豁免（豁免 = maxSingleBuyTickBnb >= ${MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB} ∧ top1HolderCircPct <= ${MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT}）（同块 >=5 买入钱包 ∧ 块内每钱包平均买入 < 0.2 BNB 的小买入块里买过的钱包占比 >60%——盘面以小买入块为主、缺少真实散户/大额参与；豁免：单笔最大买入 >=0.5 BNB 且 top1 持仓 <=20% = 有大额参与；占比键缺席/null/非有限数 fail-open，豁免键缺失按不豁免——激活=policy factorCheckArmActivate）`,
      hit: !!(sb && sb.hit),
    });
  }

  // T448 做市买点帧门·峰后流动性枯竭且峰后买单小额主导（FP153）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const pd = parts.mmPostPeakSmallBuyDominant || null;
    g.push({
      id: 'mm_post_peak_small_buy_dominant', label: '点位形态·峰后流动性枯竭且峰后买单小额主导',
      value: `峰后流动性比${pd && pd.postPeakLiqPct != null ? ` ${pd.postPeakLiqPct}%` : ' —'}｜峰后买单小额金额占比${pd && pd.smallBuyShareBnbPct != null ? ` ${pd.smallBuyShareBnbPct}%` : ' —'}｜小额笔数占比${pd && pd.smallBuyShareCntPct != null ? ` ${pd.smallBuyShareCntPct}%` : ' —'}｜峰后买单额${pd && pd.postPeakBuyBnb != null ? ` ${pd.postPeakBuyBnb}B` : ' —'}`,
      line: `postPeakLiqPct < ${MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT} ∧ postPeakSmallBuyShareBnbPct >= ${MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT} ∧ postPeakSmallBuyShareCntPct >= ${MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT}（峰后流动性比 <27% = 峰后整体成交已冷 ∧ 峰后买单金额中单笔 <0.08 BNB 的小单占比 >=20% ∧ 笔数中单笔 <0.1 BNB 的小单占比 >=70% = 峰后买盘以小额散单为主、没有像样承接，流动性实质枯竭；任一键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate）`,
      hit: !!(pd && pd.hit),
    });
  }
  // P-20261221-1450 C1 early_pullback_hold_refined 因子优化：显式激活臂 epr_gmgn_crowd_high（gmgnUserPct>=75）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'gmgnUserPct')
      ? parts.trendFactors.gmgnUserPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const eprGmgnCrowdHighHit = num !== null && num >= EPR_GMGN_CROWD_HIGH_THRESHOLD;
    g.push({
      id: 'epr_gmgn_crowd_high', label: '参与结构·GMGN 聚合路由用户持筹占比过高',
      value: num,
      line: `gmgnUserPct >= ${EPR_GMGN_CROWD_HIGH_THRESHOLD}（GMGN 聚合路由用户持筹占比 >=75%——GMGN 聚合路由用户持筹占全盘流通筹码过高、散户独立买盘参与不足；非数值/null fail-open——激活=policy factorCheckArmActivate）`,
      hit: eprGmgnCrowdHighHit,
    });
  }
  // P-20261221-2309 early_pullback_hold_refined 第 2 轮价格区间：显式激活臂 epr_launch_below_140（currentVsLaunchPct<140）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'currentVsLaunchPct')
      ? parts.trendFactors.currentVsLaunchPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num < EPR_LAUNCH_BELOW_140_THRESHOLD;
    g.push({
      id: 'epr_launch_below_140', label: '价格位置·较发行价涨幅过低（<140%）',
      value: num,
      line: `currentVsLaunchPct < ${EPR_LAUNCH_BELOW_140_THRESHOLD}（较发行价涨幅 <140%——尚未脱离首波成本区、反弹后仍面临套牢盘；区间 [140,240] 含边界保持 pass；非数值/null fail-open——激活=policy factorCheckArmActivate）`,
      hit,
    });
  }
  // P-20261222-0230 early_pullback_hold_refined ub240：显式激活臂 epr_launch_above_240（currentVsLaunchPct>240）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'currentVsLaunchPct')
      ? parts.trendFactors.currentVsLaunchPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num > EPR_LAUNCH_ABOVE_240_THRESHOLD;
    g.push({
      id: 'epr_launch_above_240', label: '价格位置·较发行价涨幅过高（>240%）',
      value: num,
      line: `currentVsLaunchPct > ${EPR_LAUNCH_ABOVE_240_THRESHOLD}（较发行价涨幅 >240%——首波已过度透支、追高回撤风险大；区间 [140,240] 含边界保持 pass；非数值/null fail-open——激活=policy factorCheckArmActivate）`,
      hit,
    });
  }
  // P-20261222-0006 early_pullback_hold_refined 第 3 轮：显式激活臂 epr_lifetime_volume_high（lifetimeTradeVolumeBnb>=30）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'lifetimeTradeVolumeBnb')
      ? parts.trendFactors.lifetimeTradeVolumeBnb : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= EPR_LIFETIME_VOLUME_HIGH_THRESHOLD;
    g.push({
      id: 'epr_lifetime_volume_high', label: '活跃度·买入前全史交易总额过高（>=30 BNB）',
      value: num,
      line: `lifetimeTradeVolumeBnb >= ${EPR_LIFETIME_VOLUME_HIGH_THRESHOLD}（买入前全史累计交易总额 >=30 BNB——保留严格 <30、无下限；非数值/null fail-open——激活=policy factorCheckArmActivate）`,
      hit,
    });
  }
  // P-20261222-0335 early_pullback_hold_refined 首块过大：显式激活臂 epr_first_block_pump（firstBlockRiseFromLaunchPct>=150）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'firstBlockRiseFromLaunchPct')
      ? parts.trendFactors.firstBlockRiseFromLaunchPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= EPR_FIRST_BLOCK_PUMP_MIN_PCT;
    g.push({
      id: 'epr_first_block_pump', label: '点位形态·首块涨幅过大（>=150%）',
      value: num,
      line: `firstBlockRiseFromLaunchPct >= ${EPR_FIRST_BLOCK_PUMP_MIN_PCT}（首块末可靠价较发行价涨幅 >=150%——主升在单个 block 内完成、首块即透支整波涨幅；非数值/null fail-open——激活=policy factorCheckArmActivate）`,
      hit,
    });
  }
  // P-20261222-0400-reg-launch-bundle 普通做市币·首买簇独占早期买盘（FP162）：恒算展示，仅 policy factorCheckArmActivate 激活才拦（显式激活臂末位）
  {
    const lb = parts.mmRegLaunchBundleClusterDom || null;
    const hasL = lb && lb.launchBundleClusterSharePct !== null && lb.launchBundleClusterSharePct !== undefined;
    g.push({
      id: 'mm_reg_launch_bundle_cluster_dom', label: '组织性协同·首买簇独占早期买盘',
      value: `出生窗首买簇占比${hasL ? ` ${lb.launchBundleClusterSharePct}%` : ' —'}`,
      line: `launchBundleClusterSharePct >= ${MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT}（出生窗（首 tick 起 90s）内金额最大同块首买簇买入 BNB ÷ 出生窗总买入 BNB ×100；高=早期买盘被单一捆绑簇独占、独立接盘方少 → 拒；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate，仅普通做市币）`,
      hit: !!(lb && lb.hit),
    });
  }
  // P-20261222-0400 高点站住臂·开盘大买单薄弱（FP163）：显式激活臂 high_hold_launch_big_buy_thin（launchBigBuyBnb<=1.01）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'launchBigBuyBnb')
      ? parts.trendFactors.launchBigBuyBnb : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB;
    g.push({
      id: 'high_hold_launch_big_buy_thin', label: '参与结构·开盘大买单薄弱',
      value: `开盘大户买入${num !== null ? ` ${num} BNB` : ' —'}`,
      line: `launchBigBuyBnb <= ${HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB}（出生窗内单钱包累计买入 ≥0.19 BNB 的大户合计买入 ≤~1 BNB——无 ≥1 BNB 级主力开局建仓背书；键缺失/null/非有限数 fail-open——激活=policy factorCheckArmActivate，仅 high_hold_retail）`,
      hit,
    });
  }
  // P-20261222-0400 high_hold_retail 上涨腿涨幅分散臂 high_hold_rise_concentration_low（riseConcentrationEndPct<=50.1）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'riseConcentrationEndPct')
      ? parts.trendFactors.riseConcentrationEndPct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num <= HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT;
    g.push({
      id: 'high_hold_rise_concentration_low', label: '点位形态·上涨腿涨幅分散（多桶慢爬）',
      value: num,
      line: `riseConcentrationEndPct <= ${HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT}%（当前上涨腿内最大 10 秒桶涨幅 ÷ 整条上涨腿涨幅×100 <=50.1%=涨幅分散在多桶、缓慢多波抬升、买点缺单波集中买盘；无上涨腿/腿幅<7/非数值/null fail-open——激活=policy factorCheckArmActivate）`,
      hit,
    });
  }
  // P-20261222-0400 high_momentum_cool_turnover：显式激活臂 hmct_sybil_cluster_thin（sybilClusterHolderCircPct<=7.5 ∧ holdersExSybil<holders 证据门）
  {
    const st = parts.hmctSybilClusterThin || null;
    const hasSy = st && st.sybilClusterHolderCircPct !== null && st.sybilClusterHolderCircPct !== undefined;
    const hasHes = st && st.holdersExSybil !== null && st.holdersExSybil !== undefined;
    const hasH = st && st.holders !== null && st.holders !== undefined;
    g.push({
      id: 'hmct_sybil_cluster_thin', label: '组织/参与·sybil 协同簇持筹过薄',
      value: `Sybil大簇持仓占流通${hasSy ? ` ${st.sybilClusterHolderCircPct}%` : ' —'}｜持币${hasH ? ` ${st.holders}` : ' —'}｜剔簇${hasHes ? ` ${st.holdersExSybil}` : ' —'}`,
      line: `sybilClusterHolderCircPct <= ${HMCT_SYBIL_CLUSTER_THIN_MAX_PCT} AND (holdersExSybil < holders OR buyVolumeBnbExSybil > 0)（大簇当前无正净持仓=协同簇持筹过薄 ∧ 名单已加载且该票有簇钱包持仓/买入痕迹；2026-12-22 名单刷新重校准 FP169；名单缺失/空集合 0/hes==h/bv==0 不命中 fail-open；键缺席/null/非有限数 fail-open——激活=policy factorCheckArmActivate 显式列出才拦）`,
      hit: !!(st && st.hit),
    });
  }
  // P-20261222-0400 high_momentum_cool_turnover 显式激活臂 hmct_chg30_overextended（chg30Pct>=211.5）
  {
    const raw = parts.trendFactors && typeof parts.trendFactors === 'object'
      && Object.prototype.hasOwnProperty.call(parts.trendFactors, 'chg30Pct')
      ? parts.trendFactors.chg30Pct : null;
    const num = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const hit = num !== null && num >= HMCT_CHG30_OVEREXTENDED_THRESHOLD;
    g.push({
      id: 'hmct_chg30_overextended', label: '点位形态·30 秒涨幅过热',
      value: num,
      line: `chg30Pct >= ${HMCT_CHG30_OVEREXTENDED_THRESHOLD}（30 秒内（幼票不足 30s 时为自首可靠价起）涨幅 >=211.5%——极短时间直线拉高、买盘一次性透支；非数值/null fail-open——激活=policy factorCheckArmActivate）`,
      hit,
    });
  }
  }
  // T253 门行三元组收口（hit 原始判定 / activated 本类型激活 / blocked 有效拦截）
  return finalizeGateRows(g.map((row) => ({ category: factorGateCategory(row.id), ...row })), parts.gatePolicy);
}



/**
 * FP47a 恶意砸盘桶因子化（BP69 entry_shape malicious_dump 四腿代码化）：
 * 判据=「恶意砸块」行四腿联立（卖额≥0.5 ∧ 块内跌幅≥10% ∧ 卖方≥4 剔路由 ∧
 * 承接比<0.5）∨ 单鲸版（卖额≥1.0 ∧ 最大卖家占≥30 ∧ 承接<0.5，不要求卖方数）
 * ∨ 相邻两块臂同款合并口径；贴锚臂（距锚<10s 承接观察窗未启 ratio 恒 null）：
 * 第四腿改「砸后已见买入 < 砸卖额 30%」（BP82）；BP78 总成交额豁免（≥20 BNB
 * 且非贴锚形状=市场化恐慌抛售非庄出逃）——mapper L313-333 逐字同款内联。
 * null 容缺：任一腿键缺失 → 该腿不立（宁漏不误伤——FP 门 fail-open 同向；
 * 漏判由 BP Jev 兜底）。注意：dumpBlock 候选预筛线（0.3B/8%）宽于本臂四腿
 * （0.5/10%），不能假设候选行已达标——四腿必须自验。
 * @param {Object} bd - snapshot.buyDerived
 * @returns {{hit:boolean, branch:string|null, exempt:string|null, trace:Object}}
 */
function judgeMaliciousDump(bd) {
  const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const trace = {
    row: null, sellBnb: null, dropPct: null, sellers: null, followBuyRatio: null,
    followBuyBnb: null, secToAnchor: null, topSellerPct: null, followKind: null,
  };
  if (!bd) return { hit: false, branch: null, exempt: null, trace };
  const d1 = bd.dumpBlock || null, d2 = bd.dump2Block || null;
  // 第四腿（承接不足）：true 语义由 followKind 承载——'ratio'=完整窗承接比坐实、
  // 'anchor'=贴锚臂已见买入占比坐实（BP82）；null=证据缺席不立（距锚≥10s 且
  // ratio null 不应出现/距锚秒数缺失，保守不立）
  const followKindOf = (row) => {
    if (!row) return null;
    const ratio = fin(row.followBuyRatio);
    if (ratio !== null) return ratio < MD_MAX_FOLLOW_RATIO ? 'ratio' : null;
    const sec = fin(row.secToAnchor);
    if (sec !== null && sec < MD_ANCHOR_MAX_SEC) {
      const buy = fin(row.followBuyBnb), sell = fin(row.sellBnb);
      if (buy === null || sell === null || sell <= 0) return null;
      return buy / sell < MD_ANCHOR_MAX_BUY_RATIO ? 'anchor' : null;
    }
    return null;
  };
  const assess = (row) => {
    if (!row) return null;
    const sell = fin(row.sellBnb), drop = fin(row.dropPct), sellers = fin(row.sellers);
    if (sell === null || drop === null || sellers === null) return null;
    const followKind = followKindOf(row);
    if (followKind === null) return null;
    const legs = sell >= MD_MIN_SELL_BNB && drop <= MD_MIN_DROP_PCT && sellers >= MD_MIN_SELLERS;
    const top = fin(row.topSellerPct);
    const whale = sell >= MD_WHALE_MIN_SELL_BNB && top !== null && top >= MD_WHALE_MIN_TOP_SELLER_PCT;
    if (!legs && !whale) return null;
    return { kind: whale && !legs ? 'whale' : (whale ? 'legs_whale' : 'legs'), followKind };
  };
  const a1 = assess(d1), a2 = assess(d2);
  if (!a1 && !a2) return { hit: false, branch: null, exempt: null, trace };
  // BP78/BP82 豁免（mapper L313-333 逐字同款）：总成交额 ≥20 ∧ 非贴锚形状
  // （砸块行在场 ∧ 两条承接腿均 null=<10s 观察窗未启=贴锚，脉冲砸盘非市场化
  // 恐慌抛售）。砸块行缺席（越题形状）保持存量豁免行为 bit 不变。
  const tv = fin(bd.totalVolumeBnb);
  const r1 = d1 ? fin(d1.followBuyRatio) : null, r2 = d2 ? fin(d2.followBuyRatio) : null;
  const hasDumpRow = !!d1 || !!d2;
  const obsBlocked = hasDumpRow && r1 === null && r2 === null;
  if (tv !== null && tv >= MD_TOTAL_VOLUME_EXEMPT_BNB && !obsBlocked) {
    return { hit: false, branch: null, exempt: 'dump_total_volume', trace: { ...trace, totalVolumeBnb: tv } };
  }
  const row = a2 ? d2 : d1;
  const { kind, followKind } = a2 || a1;
  const t = {
    row: a2 ? 'pair' : 'single', sellBnb: fin(row.sellBnb), dropPct: fin(row.dropPct),
    sellers: fin(row.sellers), followBuyRatio: fin(row.followBuyRatio),
    followBuyBnb: fin(row.followBuyBnb), secToAnchor: fin(row.secToAnchor),
    topSellerPct: fin(row.topSellerPct), followKind,
  };
  return { hit: true, branch: `${a2 ? 'pair' : 'single'}_${kind}${followKind === 'anchor' ? '_anchor' : ''}`, exempt: null, trace: t };
}

/**
 * FP47b crash 数值判序因子化（BP69 entry_shape crash 桶的判序四步制+打断家族
 * 代码化；「无回调+无换手」形态复核（价格拱归纳）留 Jev 兜底——FP 灰关/漏判
 * 时 Jev 照判全判据）：
 * 判序（逐字题面）：①反弹两件套（chg5 转正 ∧ 未收复收窄 >-20）→ 放行
 * （打断家族唯一放行出口，判序必须①在前）→ 打断家族（急跌进行时 chg5 深负
 * ∧ chg5≈chg10 同深无铺垫 ∨ 摆点轴三腿〔形态前提=上升腿 ≥60s ∧ ≥20%，秒级
 * 开盘脉冲不算〕∨ 打断余波域）→ hit → 深段在场（锚前 30s 内 ≤-18 级）→
 * 臂 B：②买入力在场（尾10s ≥3笔 ∧ ≥0.1B）→ 放行（打断家族已在上游 hit，
 * 此处只剩非打断家族）③深段坐实（未收复 ≤-20 ∧ 买力不在场）→ hit('arm_b')
 * → 非深段 → 臂 A（本地买方缺席的单边下跌段；反例区分腿=近窗换手在场不落）。
 * null 容缺：键缺失 → 对应腿不立（宁漏不误伤；漏判由 BP Jev 兜底）。
 * @param {Object} bd - snapshot.buyDerived
 * @returns {{hit:boolean, branch:string|null, trace:Object}}
 */
function judgeCrashNumeric(bd) {
  const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const act = (bd && bd.activity) || {};
  const trace = {
    chg5Pct: null, chg10Pct: null, secSinceSwingHigh: null, currentVsSwingHighPct: null,
    swingRiseSec: null, swingRisePct: null, recentDip5Pct: null, recentDip5SecAgo: null,
    recentDip5UnrecoveredPct: null, nearTail5BuyN: null, nearTail10BuyBnb: null,
    nearTail10SellBnb: null, win120BuyBnb: null, win120MaxBuyBnb: null, win120SellBnb: null,
  };
  if (!bd) return { hit: false, branch: null, trace };
  const chg5 = fin(bd.chg5Pct), chg10 = fin(bd.chg10Pct);
  const unrecovered = fin(bd.recentDip5UnrecoveredPct);
  const tailBuyBnb = fin(act.nearTail10BuyBnb), tailSellBnb = fin(act.nearTail10SellBnb);
  const tailBuyN = fin(act.nearTail10BuyN), tail5BuyN = fin(act.nearTail5BuyN);
  trace.chg5Pct = chg5; trace.chg10Pct = chg10; trace.recentDip5UnrecoveredPct = unrecovered;
  trace.nearTail5BuyN = tail5BuyN; trace.nearTail10BuyBnb = tailBuyBnb; trace.nearTail10SellBnb = tailSellBnb;
  // ① 反弹两件套（chg5 转正 ∧ 未收复收窄 -20 内）→ 放行——打断家族唯一放行出口，判序必须①在前
  if (chg5 !== null && chg5 > 0 && unrecovered !== null && unrecovered > DIP_UNRECOVERED_PCT) {
    return { hit: false, branch: 'rebound_kit', trace };
  }
  // 急跌进行时（chg 同深轴同式——题面明言两轴同式）
  const momentumCrash = chg5 !== null && chg10 !== null
    && chg5 <= CRASH_CHG5_DEEP && Math.abs(chg5 - chg10) <= CRASH_CHG_SAME_DEPTH_GAP;
  // 摆点轴三腿（含上升腿形态前提：≥60s ∧ ≥20% 的持续上涨）
  const riseSec = fin(bd.swingRiseSec), risePct = fin(bd.swingRisePct);
  const riseLeg = riseSec !== null && riseSec >= SWING_RISE_MIN_SEC
    && risePct !== null && risePct >= SWING_RISE_MIN_PCT;
  const swingCrash = riseLeg
    && fin(bd.secSinceSwingHigh) !== null && fin(bd.secSinceSwingHigh) <= SWING_NEAR_SEC
    && fin(bd.currentVsSwingHighPct) !== null && fin(bd.currentVsSwingHighPct) <= SWING_VS_HIGH_PCT;
  // 打断余波域（摆高停旧形状：上升腿形态前提 + 锚前 30s 内 ≥15% 深段 + 未收复 ≤-20）
  const dipPct = fin(bd.recentDip5Pct), dipSecAgo = fin(bd.recentDip5SecAgo);
  const waveAftermath = riseLeg
    && dipPct !== null && dipPct <= DIP_WAVE_PCT
    && dipSecAgo !== null && dipSecAgo <= DIP_MAX_SEC_AGO
    && unrecovered !== null && unrecovered <= DIP_UNRECOVERED_PCT;
  trace.secSinceSwingHigh = fin(bd.secSinceSwingHigh); trace.currentVsSwingHighPct = fin(bd.currentVsSwingHighPct);
  trace.swingRiseSec = riseSec; trace.swingRisePct = risePct;
  trace.recentDip5Pct = dipPct; trace.recentDip5SecAgo = dipSecAgo;
  if (momentumCrash || swingCrash || waveAftermath) {
    return { hit: true, branch: momentumCrash ? 'momentum' : (swingCrash ? 'swing' : 'wave_aftermath'), trace };
  }
  // 深段在场（锚前 30s 内 ≤-18 级）→ 臂 B 判序
  const dipDeep = dipPct !== null && dipPct <= DIP5_MIN_PCT
    && dipSecAgo !== null && dipSecAgo <= DIP_MAX_SEC_AGO;
  const tailBuyPresent = tailBuyN !== null && tailBuyBnb !== null
    && tailBuyN >= ARM_A_MIN_BUY_N && tailBuyBnb >= ARM_A_DUST_BUY_BNB;
  if (dipDeep) {
    // ② 买入力在场豁免 → 放行（打断家族不享本豁免——但其已在上游 hit 返回）
    if (tailBuyPresent) return { hit: false, branch: 'arm_b_buyforce', trace };
    // ③ 深段未收复坐实（买力不在场）→ 拒；未收复已收窄（>-20）不坐实=Jev 兜底
    if (unrecovered !== null && unrecovered <= DIP_UNRECOVERED_PCT) {
      return { hit: true, branch: 'arm_b', trace };
    }
    return { hit: false, branch: 'arm_b_pass', trace };
  }
  // 臂 A（本地买方缺席的单边下跌段——「先买入拉起、然后只有卖出」）；
  // 反例区分腿（必复刻，G9/CD133 红线）：近窗双边像样换手在场不落
  if (chg5 !== null && chg5 < 0) {
    const w120 = (bd.win && bd.win[120]) || {};
    const w120Buy = fin(w120.buyBnb), w120Max = fin(w120.maxBuyBnb), w120Sell = fin(w120.sellBnb);
    trace.win120BuyBnb = w120Buy; trace.win120MaxBuyBnb = w120Max; trace.win120SellBnb = w120Sell;
    const nearSwap = w120Buy !== null && w120Buy >= ARM_A_NEAR_BUY_BNB
      && w120Max !== null && w120Max >= ARM_A_BIG_SINGLE;
    if (!nearSwap) {
      // 尾段路径：尾 10s 买归零/纯尘（合计 <0.1B；单笔大额不弱）∨ 尾 5s 买笔 0
      const tailBuyDead = tailBuyBnb !== null && tailBuyBnb < ARM_A_DUST_BUY_BNB;
      const tail5Dead = tail5BuyN === 0;
      const tailSellStrong = tailSellBnb !== null && tailSellBnb >= ARM_A_TAIL_SELL_BNB;
      const tailArm = (tailBuyDead || tail5Dead) && tailSellStrong;
      // 近窗延展路径：近 120s 买归零/仅纯小单（无 ≥0.19 单笔）∧ 卖 ≥0.4 级
      const nearBuyDead = w120Buy !== null
        && (w120Buy === 0 || (w120Max !== null && w120Max < ARM_A_BIG_SINGLE))
        && w120Sell !== null && w120Sell >= ARM_A_TAIL_SELL_BNB;
      if (tailArm || nearBuyDead) return { hit: true, branch: 'arm_a', trace };
    }
  }
  return { hit: false, branch: 'pass', trace };
}

/**
 * crash 形态（FP48；T243 自 BP 因子应答器 BPF2 迁入）——「数值臂只是进入复核的提示，
 * 定桶看价格拱形态 + 近窗买卖结构」的因子直译，判序逐条对应原题面：
 *  ⓪ 锚缺席不判（反锚①「窗极短 / 各锚 ? 缺失不判 crash——判缺不猜」；研究集里锚
 *     缺失面含金狗 쿠우타 +55%）；
 *  ① 数值提示臂四选一命中才进复核；
 *  ② 有回调 → 放行（chg5 已转正 / 走平 = 出现反弹）；
 *  ③ 有换手 → 放行（尾 10 秒有买单 = 买方在场）；
 *  ④ 卖单未停（尾 10 秒有卖出）∧ 以上全过 = 无回调 + 无换手的单边下跌 → hit。
 * judgeCrashNumeric（急跌进行时 / 趋势打断 / 臂 A / 臂 B）在臂链更前，本函数只接
 * 它放行后剩下的「缓跌 / 阴跌」形状。
 * @param {Object|null} bd - 买点快照 buyDerived
 * @returns {{hit:boolean, branch:string, trace:Object}}
 */
function judgeCrashForm(bd) {
  const fin = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const act = (bd && bd.activity) || {};
  const chg5 = fin(bd && bd.chg5Pct);
  const chg30 = fin(bd && bd.chg30Pct);
  const vsAth = fin(bd && bd.currentVsAthPct);
  const nearDn5 = fin(bd && bd.nearMaxDn5Pct);
  const minGap = fin(bd && bd.curVsMinGapPct);
  const dip5 = fin(bd && bd.recentDip5Pct);
  const tailBuyN = fin(act.nearTail10BuyN);
  const tailSellBnb = fin(act.nearTail10SellBnb);
  const trace = {
    chg5Pct: chg5, chg30Pct: chg30, currentVsAthPct: vsAth, nearMaxDn5Pct: nearDn5,
    curVsMinGapPct: minGap, recentDip5Pct: dip5, nearTail10BuyN: tailBuyN, nearTail10SellBnb: tailSellBnb,
  };
  if (!bd) return { hit: false, branch: 'no_snapshot', trace };
  if (chg5 === null || dip5 === null || tailBuyN === null || tailSellBnb === null) {
    return { hit: false, branch: 'anchors_missing', trace };
  }
  const hint = (vsAth !== null && vsAth <= CRASHFORM_VS_ATH_MAX)
    || (chg30 !== null && chg30 <= CRASHFORM_CHG30_MAX)
    || (nearDn5 !== null && nearDn5 <= CRASHFORM_NEAR_DN5_MAX)
    || (minGap !== null && minGap <= CRASHFORM_MIN_GAP_MAX);
  if (!hint) return { hit: false, branch: 'no_hint', trace };
  if (chg5 > CRASHFORM_CHG5_MAX) return { hit: false, branch: 'rebounding', trace };
  if (tailBuyN > CRASHFORM_TAIL_BUY_N_MAX) return { hit: false, branch: 'turnover_present', trace };
  if (!(tailSellBnb > 0)) return { hit: false, branch: 'no_sell', trace };
  return { hit: true, branch: 'crash_form', trace };
}


/**
 * burst 背景腿线（T143 追裁定 2026-11-15，Go Brrrrr 0xdae106c8…7777 案）：
 * burst 语义前提=**背景活跃度低/中**（用户裁定「这个活跃度本来就高，不属于
 * 突然涌入是连着的，那就活跃度直接就是 high 就行了」）——静默段前 60s 背景
 * 窗 ≥0.5 BNB/min 或 ≥6 笔/min=高活跃背景（流量连着的，30s+ 喘息只是节奏
 * 间隙非沉积）→ 不构成 burst 语境，臂不触发。锚缺失（无段）null=语境缺席
 * 不触发（宁不拦——拒方向证据缺席）。
 */
const BURST_CONTEXT_PRESEG_MIN_BNB = 0.5;
const BURST_CONTEXT_PRESEG_MIN_TICKS = 6;
/** 背景腿（CD405 等 burst 臂共用，用户裁定两臂同加）：true=低/中背景（burst
 * 语境成立）；false=高活跃背景或缺锚（不触发——宁不拦） */
function burstContextBackgroundCold(cd) {
  if (typeof cd.burstPreSegBnbPerMin !== 'number' || typeof cd.burstPreSegTicksPerMin !== 'number') return false;
  return cd.burstPreSegBnbPerMin < BURST_CONTEXT_PRESEG_MIN_BNB && cd.burstPreSegTicksPerMin < BURST_CONTEXT_PRESEG_MIN_TICKS;
}

// ═══════════════ famous 两法门（FP3：btv134 复审轮用户两分法立法） ═══════════════

/**
 * famous 危险判定（纯机械，键源 famousTraces/cheatDerived.totalBuyBnb/chg30Pct）。
 * 一法（持重危险）：famous 在场持有（自卖比 <70%——收割未完成）∧（薄盘未起
 *   锚窗总买 <3 BNB ∨ 正在砸 chg30 <−15%）→ 拦。薄盘=它是唯一流动性来源，
 *   砸盘无对手盘；砸盘中=持有未卖+深跌（btv134 验证 6/6 全亏零误伤带）。
 * 二法（收割砸盘）：自卖比 ≥70%（收割完成=跌的倒计时，无论当下跌没跌）∧
 *   占买 ≥10%（参与多，排除路过型）∧ 占卖 ≥20%（这轮下跌就是它砸的——
 *   占卖主杀伤轴：屁屁/鯨/悲伤蛙占卖 14~16%=盘面自己换手→正确放行）。
 * null 容缺：roster 缺失 famousTraces=null→不拦（轴不可评宁不拦）；窗内无
 * 名单命中 wallets=[]→放行（有证据的缺席）；关键数值缺失该臂不触发。
 */
function judgeFamousDanger(snapshot) {
  const bd = snapshot.buyDerived || {};
  const cd = snapshot.cheatDerived || {};
  const ft = bd.famousTraces;
  if (!ft || !Array.isArray(ft.wallets) || ft.wallets.length === 0) {
    return { hit: 0, branch: ft ? 'no_famous' : 'roster_missing', reason: null,
      trace: { groupBuyPct: ft && ft.groupBuyPct !== undefined ? ft.groupBuyPct : null } };
  }
  const groupBuy = typeof ft.groupBuyBnb === 'number' ? ft.groupBuyBnb : 0;
  const groupSell = typeof ft.groupSellBnb === 'number' ? ft.groupSellBnb : 0;
  const soldRatio = groupBuy > 0 ? groupSell / groupBuy : null;
  const trace = {
    groupBuyPct: typeof ft.groupBuyPct === 'number' ? ft.groupBuyPct : null,
    soldRatio: soldRatio !== null ? +(soldRatio.toFixed(3)) : null,
    totalBuyBnb: typeof cd.totalBuyBnb === 'number' ? cd.totalBuyBnb : null,
    chg30Pct: typeof bd.chg30Pct === 'number' ? bd.chg30Pct : null,
    presenceNetBnb: typeof ft.presenceNetBnb === 'number' ? ft.presenceNetBnb : null,
    wallets: ft.wallets.length,
  };
  // 一法：在场持有 ∧（薄盘 ∨ 正在砸）
  if (soldRatio !== null && soldRatio < FAM_HOLDING_SOLD_RATIO) {
    if (trace.totalBuyBnb !== null && trace.totalBuyBnb < FAM_THIN_TOTAL_BUY_BNB) {
      // T200/FP31 薄盘分支中等跟单豁免（用户裁定「中等跟单 0.05~0.2 可以先豁免」）：
      // famous 首买后**即时跟单**（slot 级窄定义=同 slot+2 内非 famous 买入）落在
      // [0.05,0.2) 有机热度带 → 放行不拦——四窗 U 型实证该带 win 71% 最好（零响应
      // <0.05 win 20% 与重跟单 ≥0.2 win 31% 都差）；豁免证据缺席（famousFollowBnb
      // null=famous 首买 block 缺失）不豁免保持拦（宁拦不冒充——原 thin 证据仍在场）
      const fb = typeof ft.famousFollowBnb === 'number' ? ft.famousFollowBnb : null;
      const followExempt = fb !== null && fb >= FAM_THIN_FOLLOW_EXEMPT_MIN_BNB && fb < FAM_THIN_FOLLOW_EXEMPT_MAX_BNB;
      if (!followExempt) {
        return { hit: 1, branch: 'fam_holding_thin', reason: 'fam_holding_thin', trace: { ...trace, famousFollowBnb: fb, followExempt } };
      }
      return { hit: 0, branch: 'fam_holding_thin_exempt_follow', reason: null, trace: { ...trace, famousFollowBnb: fb, followExempt: true } };
    }
    if (trace.chg30Pct !== null && trace.chg30Pct < FAM_DUMPING_CHG30_PCT) {
      return { hit: 1, branch: 'fam_holding_dumping', reason: 'fam_holding_dumping', trace };
    }
  }
  return { hit: 0, branch: 'fam_clear', reason: null, trace };
}

// ═══════════════ 主入口 ═══════════════

/**
 * 因子购买前检查（纯函数）。臂序：PVP 判定树 → CD400 → CD405（FP85 精简后）。
 * @param {object} snapshot buildBuyPointSnapshot 产物
 * @param {object} [opts] { enableCheatArms=true, enablePvp=true }（预扫描/灰度分臂开关）
 * @returns {{pass:boolean, reason:string|null, version:string, pvp:object, arms:string[], trace:object}}
 */
// ── T213b 好散户币通路包策略（2026-11-23 用户裁定「FP 只留严重作弊门」）──
// 作弊类臂全集（armClass='cheat' 时唯一参与拦截的码集）：捆绑/团伙分仓/砸盘承接族/
// 机器持筹。效果提升类（pvp/act_low/尾声/famous 族/大户推迟/接刀/残局族/launch_fail）
// 全撤——CD 16 题作弊门在门链后段兜底流量真实性。
// 老作弊类臂（launch_squad/even_split/oversell/arb_bot/cd400/dump_pair/cd405）已随
// 2026-12-21 老门清理整体删除；cheatOnly 类型现在只留经 add 叠加的显式激活臂。
const CHEAT_CLASS_ARM_CODES = new Set([]);

/**
 * 臂类别过滤（纯函数，armClass 策略的决策核——单测锁定）：
 * null=现行全臂语义 bit 不变；'cheat'=只留作弊类臂。
 * exempt=T217 pointType 臂差集；对全臂语义同样适用（normal 类型也可携差集，缺省空=零变化）。
 * @returns {{arms: string[], reason: string|null}}
 */
function filterArmsByClass(parts, armClass, exempt = [], allow = null, add = null) {
  const ex = Array.isArray(exempt) && exempt.length ? new Set(exempt) : null;
  // T286 叠加式显式激活（全臂链 / cheatOnly 类型 + factorCheckArmActivate）：常规臂链照常，候选集里属于
  // ACTIVATION_ONLY 的臂码只在 add 内才保留（差集仍可撤）。add 为空时该谓词对既有候选集
  // （常规路径从不含显式激活臂码）恒等=bit 不变；与 allow（替换式）互斥
  const addSet = !allow && Array.isArray(add) && add.length ? new Set(add) : null;
  const _isOnly = (c) => ACTIVATION_ONLY_ARM_CODES.has(c);
  const _added = (c) => !!addSet && addSet.has(c);
  // T225 修（개구리씨 案）：臂差集此前只过滤 arms 数组（cd 族）——famous/tail/pvp 三族
  // 的 reason 在优先级链里不经过 exempt=fam_holding_thin 豁免无效的根因；三族 reason
  // 同过差集（命中豁免=该族不产拒因，观察臂照算）
  const _fx = (r) => (ex && r && ex.has(r) ? null : r);
  if (allow) {
    // T253b factorCheckArmActivate（skip+显式激活臂集，2026-11-28 用户裁定「激活这个
    // 门控」）：只留 allow 内臂码——候选集由调用方把显式激活臂命中码（如
    // wash_wallet_cluster）并入 parts.arms；序=parts.arms 链序（首命中=拒因）；
    // 差集仍可撤。常规臂链（'all'/'cheatOnly'）不走本分支零变化。
    const allowed = new Set(allow);
    const arms = (ex ? parts.arms.filter((c) => !ex.has(c)) : parts.arms)
      .filter((c) => allowed.has(c));
    return { arms, reason: arms.length ? arms[0] : null };
  }
  if (armClass !== 'cheat') {
    const eff = (ex || addSet) ? parts.arms.filter((c) => !(ex && ex.has(c)) && (!_isOnly(c) || _added(c))) : parts.arms;
    const reason = _fx(parts.famousReason) || (eff.length ? eff[0] : null);
    return { arms: eff, reason };
  }
  const arms = (ex || addSet ? parts.arms.filter((c) => !(ex && ex.has(c))) : parts.arms)
    .filter((c) => CHEAT_CLASS_ARM_CODES.has(c) || (_isOnly(c) && _added(c)));
  const reason = arms.length ? arms[0] : null;
  return { arms, reason };
}

function evaluateFactorPreBuy(snapshot, opts = {}) {
  const enableFamous = opts.enableFamous !== false;
  // T376 因子门按需裁剪（pruneInactiveArms）：只计算当前 pointType policy 真会激活/拦截的臂与常规臂链——
  // armed 模式（skip+显式激活臂集）只算 allow 内显式臂并跳过常规臂链（无允许码来自常规链时决策逐位不变）。
  const allowArms = Array.isArray(opts.armAllow) && opts.armAllow.length ? opts.armAllow : null;
  const addArms = !allowArms && Array.isArray(opts.armAdd) && opts.armAdd.length ? opts.armAdd : null;
  const armClass = opts.armClass === 'cheat' ? 'cheat' : null;
  const pruneInactive = opts.pruneInactiveArms === true;
  const regularNeeded = !pruneInactive || (armClass !== 'cheat' && (!allowArms || allowArms.some((c) => REGULAR_ARM_CODES.has(c))));
  const allowSet = allowArms ? new Set(allowArms) : null;
  const addSet = addArms ? new Set(addArms) : null;
  const needExplicit = (code) => !pruneInactive || (allowSet ? allowSet.has(code) : addSet ? addSet.has(code) : false);
  // 未计算臂占位：任意字段读回 null（buildFactorGates 的 `x && x.foo !== null` 守卫不误判）
  const SKIP_ARM = new Proxy(Object.freeze({ hit: false, skipped: true }), { get: (t, k) => (k in t ? t[k] : null) });
  const evalArm = (code, fn) => (needExplicit(code) ? fn() : SKIP_ARM);
  const arms = [];
  // T256 参与结构臂（常规臂链）：'all' 类型照拦、steady 经 armed 激活、cheatOnly 天然让位
  const holderTrendLoss = regularNeeded ? armHolderTrendLoss(opts.trendFactors || null) : SKIP_ARM;
  if (holderTrendLoss.hit) arms.push('holder_trend_loss');
  // FP3 famous 一法（fam_holding 门保留；fam_harvest 等老门已删）
  const famous = regularNeeded && enableFamous
    ? judgeFamousDanger(snapshot)
    : { hit: 0, branch: 'disabled', reason: null, trace: {} };
  if (famous.hit === 1) arms.push(famous.reason);
  const wash = evalArm('wash_wallet_cluster', () => armWashWalletCluster(opts.trendFactors || null));
  const washCode = wash.hit ? ['wash_wallet_cluster'] : [];
  // T259b 拆单撑盘带（FP53：wash 同款显式激活臂——恒算、不进常规臂链；仅
  // policy factorCheckArmActivate 在场时并入候选集经 allow 过滤拦截）
  const splitBuy = evalArm('split_buy_mid', () => armSplitBuyMid(opts.trendFactors || null));
  const splitBuyCode = splitBuy.hit ? ['split_buy_mid'] : [];
  // T259b 空窗分界形状（FP55：wash/split_buy 同款显式激活臂——恒算、不进常规臂链；
  //   仅 policy factorCheckArmActivate 在场时并入候选集经 allow 过滤拦截）
  const gapSplit = evalArm('gap_split_shape', () => armGapSplitShape(opts.trendFactors || null));
  const gapSplitCode = gapSplit.hit ? ['gap_split_shape'] : [];
  // T267 老票临买复热（FP58：wash/split_buy/gap_split 同款显式激活臂——恒算、不进常规臂链；
  //   仅 policy factorCheckArmActivate 在场时并入候选集经 allow 过滤拦截）
  const lateReheat = evalArm('late_reheat', () => armLateReheat(opts.trendFactors || null));
  const lateReheatCode = lateReheat.hit ? ['late_reheat'] : [];
  // T280e 买前涌入钱包过多（FP59：同款显式激活臂——恒算、不进常规臂链；仅
  //   policy factorCheckArmActivate 在场时并入候选集经 allow 过滤拦截）
  const crowdBuyIn = evalArm('crowd_buy_in', () => armCrowdBuyIn(opts.trendFactors || null));
  const crowdBuyInCode = crowdBuyIn.hit ? ['crowd_buy_in'] : [];
  // T283 买点正在下跌腿（FP60：同款显式激活臂——恒算、不进常规臂链；仅
  //   policy factorCheckArmActivate 在场时并入候选集经 allow 过滤拦截）
  const riseLegAbsent = evalArm('rise_leg_absent', () => armRiseLegAbsent(opts.trendFactors || null));
  const riseLegAbsentCode = riseLegAbsent.hit ? ['rise_leg_absent'] : [];
  // T289 买点是上涨腿的最后一跳（FP62：同款显式激活臂——恒算、不进常规臂链；仅
  //   policy factorCheckArmActivate 在场时并入候选集；激活方=unfired）
  const spikeEndEntry = evalArm('spike_end_entry', () => armSpikeEndEntry(opts.trendFactors || null));
  const spikeEndEntryCode = spikeEndEntry.hit ? ['spike_end_entry'] : [];
  // T292 上涨腿不足 30 秒 / 上涨腿起点过高（FP63：同款显式激活臂——恒算、不进常规臂链；仅
  //   policy factorCheckArmActivate 在场时并入候选集；激活方=steady / 弱庄）
  const riseLegTooShort = evalArm('rise_leg_too_short', () => armRiseLegTooShort(opts.trendFactors || null));
  const riseLegTooShortCode = riseLegTooShort.hit ? ['rise_leg_too_short'] : [];
  const riseLegStartHigh = evalArm('rise_leg_start_high', () => armRiseLegStartHigh(opts.trendFactors || null));
  const riseLegStartHighCode = riseLegStartHigh.hit ? ['rise_leg_start_high'] : [];
  // T293 最后一分钟涌入的买单大多是超小额（FP64：同款显式激活臂——恒算、不进常规臂链；仅
  //   policy factorCheckArmActivate 在场时并入候选集；激活方=steady / 弱庄）
  const tinyBuyCrowd = evalArm('tiny_buy_crowd', () => armTinyBuyCrowd(opts.trendFactors || null));
  const tinyBuyCrowdCode = tinyBuyCrowd.hit ? ['tiny_buy_crowd'] : [];
  // T294 最后一分钟买入多为超小额·靠尘埃单凑够（FP65：同款显式激活臂——恒算、不进常规臂链；仅
  //   policy factorCheckArmActivate 在场时并入候选集；激活方=steady / 弱庄）。读门层快照近窗（含尘 tick）+
  //   上一臂两键——两臂互补：上一臂命中则本臂不命中（T293 已拦的归 T293）
  const dustPaddedCrowd = evalArm('dust_padded_crowd', () => armDustPaddedCrowd(opts.trendFactors || null, snapshot));
  const dustPaddedCrowdCode = dustPaddedCrowd.hit ? ['dust_padded_crowd'] : [];
  // T295 开盘捆绑块占比过高→断头台（FP66：同款显式激活臂——恒算、不进常规臂链；仅
  //   policy factorCheckArmActivate 在场时并入候选集；激活方=steady / 弱庄）
  const launchBundleDom = evalArm('launch_bundle_dom', () => armLaunchBundleDom(snapshot));
  const launchBundleDomCode = launchBundleDom.hit ? ['launch_bundle_dom'] : [];
  // T304 dev 自买未清仓（FP67：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；仅
  //   policy factorCheckArmActivate 在场时并入候选集；激活方=steady / 弱庄）。显式激活臂末位
  const devUnwound = evalArm('dev_unwound', () => armDevUnwound(opts.trendFactors || null));
  const devUnwoundCode = devUnwound.hit ? ['dev_unwound'] : [];
  // T313 续四 做市买点帧门·买前卖压偏重（FP70：同款显式激活臂——恒算、不进常规臂链；仅 policy factorCheckArmActivate 激活才拦）
  const mmHeavySellPressure = evalArm('mm_heavy_sell_pressure', () => armMmHeavySellPressure(opts.trendFactors || null));
  const mmHeavySellPressureCode = mmHeavySellPressure.hit ? ['mm_heavy_sell_pressure'] : [];
  // T313 续五 做市买点帧门·臭名昭著钱包重仓（FP71：同款显式激活臂——恒算、不进常规臂链；仅 policy factorCheckArmActivate 激活才拦）
  const mmNotoriousHolder = evalArm('mm_notorious_holder', () => armMmNotoriousHolder(opts.trendFactors || null));
  const mmNotoriousHolderCode = mmNotoriousHolder.hit ? ['mm_notorious_holder'] : [];
  // T315 续十三 买点前短窗买入额过猛（FP72：同款显式激活臂——恒算、不进常规臂链；仅 policy factorCheckArmActivate 激活才拦；激活方=均匀释放臂）
  // T313 续七 巨大购买块（FP73：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；仅 policy factorCheckArmActivate 激活才拦）
  const mmGiantBuyBlock = evalArm('mm_giant_buy_block', () => armMmGiantBuyBlock(opts.trendFactors || null));
  const mmGiantBuyBlockCode = mmGiantBuyBlock.hit ? ['mm_giant_buy_block'] : [];
  // T313 续三十六 两个最大单块买入额之和（FP83：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；仅 policy factorCheckArmActivate 激活才拦）
  const mmDoubleGiantBlock = evalArm('mm_double_giant_block', () => armMmDoubleGiantBlock(opts.trendFactors || null));
  const mmDoubleGiantBlockCode = mmDoubleGiantBlock.hit ? ['mm_double_giant_block'] : [];
  // T313 续十 大单钱包已开始出货（FP74：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；仅 policy factorCheckArmActivate 激活才拦）
  const mmBigBuyerDumping = evalArm('mm_big_buyer_dumping', () => armMmBigBuyerDumping(opts.trendFactors || null));
  const mmBigBuyerDumpingCode = mmBigBuyerDumping.hit ? ['mm_big_buyer_dumping'] : [];
  // T313 续十三 前期买家已跑光（FP75：同款显式激活臂——恒算（门层快照全史 ticks，零 FA 键）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=famous 冷寂坑 / 信念坑）。显式激活臂末位
  const priorBuyersGone = evalArm('prior_buyers_gone', () => armPriorBuyersGone(snapshot));
  const priorBuyersGoneCode = priorBuyersGone.hit ? ['prior_buyers_gone'] : [];
  // T313 续十七 做市买点帧门·同块成对买入占比过高（FP76：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=新做市类型）。显式激活臂末位
  const mmPurePairShare = evalArm('mm_pure_pair_share', () => armMmPurePairShare(opts.trendFactors || null));
  const mmPurePairShareCode = mmPurePairShare.hit ? ['mm_pure_pair_share'] : [];
  // T313 续十八 做市买点帧门·两条点位形态臂（FP77：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=新做市类型）。显式激活臂末位两位
  const mmFastBlockPull = evalArm('mm_fast_block_pull', () => armMmFastBlockPull(opts.trendFactors || null));
  const mmFastBlockPullCode = mmFastBlockPull.hit ? ['mm_fast_block_pull'] : [];
  const mmPulseLeg = evalArm('mm_pulse_leg', () => armMmPulseLeg(opts.trendFactors || null));
  const mmPulseLegCode = mmPulseLeg.hit ? ['mm_pulse_leg'] : [];
  // T313 续二十一 续 持续上涨家族·大单买入（FP78：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=持续上涨 / 聪明钱持续上涨 / 疑似弱庄）。显式激活臂末位
  // T313 续二十五 持续上涨·参与密度低（FP79：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=持续上涨一个类型）。显式激活臂末位
  // T313 续二十七 做市买点帧门·短时突拉后流动性消减（FP80：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）。显式激活臂末位
  const mmBurstThenDry = evalArm('mm_burst_then_dry', () => armMmBurstThenDry(opts.trendFactors || null));
  const mmBurstThenDryCode = mmBurstThenDry.hit ? ['mm_burst_then_dry'] : [];
  // T313 续三十三 做市买点帧门·持有人增长停滞（FP81：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）。显式激活臂末位
  const mmHolderStall = evalArm('mm_holder_stall', () => armMmHolderStall(opts.trendFactors || null));
  const mmHolderStallCode = mmHolderStall.hit ? ['mm_holder_stall'] : [];
  // T317 续七 高点站住臂·冲高后流动性缩水（FP84：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldPeakDry = evalArm('high_hold_peak_dry', () => armHighHoldPeakDry(opts.trendFactors || null));
  const highHoldPeakDryCode = highHoldPeakDry.hit ? ['high_hold_peak_dry'] : [];
  // T317 续七 高点站住臂·买前长断档（FP84：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldLongGap = evalArm('high_hold_long_gap', () => armHighHoldLongGap(opts.trendFactors || null));
  const highHoldLongGapCode = highHoldLongGap.hit ? ['high_hold_long_gap'] : [];
  // T325 做市买点帧门·多钱包捆绑买盘占比过高（FP86：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币一个类型）。显式激活臂末位
  const mmMultiWalletBundle = evalArm('mm_multi_wallet_bundle', () => armMmMultiWalletBundle(opts.trendFactors || null));
  const mmMultiWalletBundleCode = mmMultiWalletBundle.hit ? ['mm_multi_wallet_bundle'] : [];
  // T317 续八 高点站住臂·60 秒涨幅倒 U 带（FP87：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldChg60Band = evalArm('high_hold_60s_band', () => armHighHoldChg60Band(opts.trendFactors || null));
  const highHoldChg60BandCode = highHoldChg60Band.hit ? ['high_hold_60s_band'] : [];
  // T326 做市买点帧门·原数买回原数卖回（FP88：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币一个类型）。显式激活臂末位
  const mmExactRoundtrip = evalArm('mm_exact_roundtrip', () => armMmExactRoundtrip(opts.trendFactors || null));
  const mmExactRoundtripCode = mmExactRoundtrip.hit ? ['mm_exact_roundtrip'] : [];
  // T329 做市买点帧门·单块大买单拉盘（FP89：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币一个类型；确认帧补门跳过）。显式激活臂末位
  const mmBigBlockBuy = evalArm('mm_big_block_buy', () => armMmBigBlockBuy(opts.trendFactors || null));
  const mmBigBlockBuyCode = mmBigBlockBuy.hit ? ['mm_big_block_buy'] : [];

  // T317 续九 高点站住臂·近 180 秒均价升水过高（FP90：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldMean180Premium = evalArm('high_hold_mean180_premium', () => armHighHoldMean180Premium(opts.trendFactors || null));
  const highHoldMean180PremiumCode = highHoldMean180Premium.hit ? ['high_hold_mean180_premium'] : [];
  // T334 做市买点帧门·首块急拉后买盘衰减（FP91：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币一个类型；确认帧补门跳过）。显式激活臂末位
  const mmFirstBlockPumpFade = evalArm('mm_first_block_pump_fade', () => armMmFirstBlockPumpFade(opts.trendFactors || null));
  const mmFirstBlockPumpFadeCode = mmFirstBlockPumpFade.hit ? ['mm_first_block_pump_fade'] : [];
  // T335 做市买点帧门·famous 买前参与过重（FP92：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币 + 早买确认；确认帧补门跳过）。显式激活臂末位
  const mmFamousHeavy = evalArm('mm_famous_heavy', () => armMmFamousHeavy(opts.trendFactors || null));
  const mmFamousHeavyCode = mmFamousHeavy.hit ? ['mm_famous_heavy'] : [];
  // T317 续十二 高点站住臂·买前机器钱包净买入过高（FP93：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldMachineNetBuy = evalArm('high_hold_machine_net_buy', () => armHighHoldMachineNetBuy(opts.trendFactors || null));
  const highHoldMachineNetBuyCode = highHoldMachineNetBuy.hit ? ['high_hold_machine_net_buy'] : [];
  // T336 做市买点帧门·早买点历史最高涨幅过高（FP94：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_confirm）。显式激活臂末位
  const mmEarlyHighAth = evalArm('mm_early_high_ath', () => armMmEarlyHighAth(opts.trendFactors || null));
  const mmEarlyHighAthCode = mmEarlyHighAth.hit ? ['mm_early_high_ath'] : [];
  // T337 做市买点帧门·早买前原数卖回占比过低（FP95：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_confirm）。显式激活臂末位
  const mmEarlyLowExactSell = evalArm('mm_early_low_exact_sell', () => armMmEarlyLowExactSell(opts.trendFactors || null));
  const mmEarlyLowExactSellCode = mmEarlyLowExactSell.hit ? ['mm_early_low_exact_sell'] : [];
  // 2026-12-21 Case 立门·早买前同钱包原数卖回离场（FP150：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；A/B 激活方=mm_early_confirm）。显式激活臂末位
  const mmEarlySameWalletRoundtrip = evalArm('mm_early_same_wallet_roundtrip', () => armMmEarlySameWalletRoundtrip(opts.trendFactors || null));
  const mmEarlySameWalletRoundtripCode = mmEarlySameWalletRoundtrip.hit ? ['mm_early_same_wallet_roundtrip'] : [];
  // 2026-12-21 Case 立门·早买巨块买单（FP151：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；A/B 激活方=mm_early_organic_momentum）。显式激活臂末位
  const mmEarlyHugeBlockBuy = evalArm('mm_early_huge_block_buy', () => armMmEarlyHugeBlockBuy(opts.trendFactors || null));
  const mmEarlyHugeBlockBuyCode = mmEarlyHugeBlockBuy.hit ? ['mm_early_huge_block_buy'] : [];
  // T446 做市买点帧门·小额多钱包买入块占比过高（FP152：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=做市系六类型）。显式激活臂末位
  const mmSmallBundleShareHigh = evalArm('mm_small_bundle_share_high', () => armMmSmallBundleShareHigh(opts.trendFactors || null));
  const mmSmallBundleShareHighCode = mmSmallBundleShareHigh.hit ? ['mm_small_bundle_share_high'] : [];
  // T448 做市买点帧门·峰后流动性枯竭且峰后买单小额主导（FP153：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=做市系六类型 + 停用 low_pit 同组）。显式激活臂末位
  const mmPostPeakSmallBuyDominant = evalArm('mm_post_peak_small_buy_dominant', () => armMmPostPeakSmallBuyDominant(opts.trendFactors || null));
  const mmPostPeakSmallBuyDominantCode = mmPostPeakSmallBuyDominant.hit ? ['mm_post_peak_small_buy_dominant'] : [];
  // P-20261221-1450 C1 early_pullback_hold_refined 因子优化：显式激活臂 epr_gmgn_crowd_high（gmgnUserPct>=75）
  const eprGmgnCrowdHigh = evalArm('epr_gmgn_crowd_high', () => armEprGmgnCrowdHigh(opts.trendFactors || null));
  const eprGmgnCrowdHighCode = eprGmgnCrowdHigh.hit ? ['epr_gmgn_crowd_high'] : [];
  // P-20261222-0230 early_pullback_hold_refined 价格区间：显式激活臂 epr_launch_below_140（currentVsLaunchPct<140）/ epr_launch_above_240（currentVsLaunchPct>240）
  const eprLaunchBelow140 = evalArm('epr_launch_below_140', () => armEprLaunchBelow140(opts.trendFactors || null));
  const eprLaunchBelow140Code = eprLaunchBelow140.hit ? ['epr_launch_below_140'] : [];
  const eprLaunchAbove240 = evalArm('epr_launch_above_240', () => armEprLaunchAbove240(opts.trendFactors || null));
  const eprLaunchAbove240Code = eprLaunchAbove240.hit ? ['epr_launch_above_240'] : [];
  // P-20261222-0006 early_pullback_hold_refined 第 3 轮：显式激活臂 epr_lifetime_volume_high（lifetimeTradeVolumeBnb>=30）
  const eprLifetimeVolumeHigh = evalArm('epr_lifetime_volume_high', () => armEprLifetimeVolumeHigh(opts.trendFactors || null));
  const eprLifetimeVolumeHighCode = eprLifetimeVolumeHigh.hit ? ['epr_lifetime_volume_high'] : [];
  // P-20261222-0335 early_pullback_hold_refined 首块过大：显式激活臂 epr_first_block_pump（firstBlockRiseFromLaunchPct>=150）
  const eprFirstBlockPump = evalArm('epr_first_block_pump', () => armEprFirstBlockPump(opts.trendFactors || null));
  const eprFirstBlockPumpCode = eprFirstBlockPump.hit ? ['epr_first_block_pump'] : [];
  // P-20261222-0400-reg-launch-bundle 普通做市币·首买簇独占早期买盘（FP162：显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；仅 policy factorCheckArmActivate 激活才拦；激活方=market_maker_regular_pit）。显式激活臂末位
  const mmRegLaunchBundleClusterDom = evalArm('mm_reg_launch_bundle_cluster_dom', () => armMmRegLaunchBundleClusterDom(opts.trendFactors || null));
  const mmRegLaunchBundleClusterDomCode = mmRegLaunchBundleClusterDom.hit ? ['mm_reg_launch_bundle_cluster_dom'] : [];
  // P-20261222-0400 高点站住臂·开盘大买单薄弱（FP163：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）
  const highHoldLaunchBigBuyThin = evalArm('high_hold_launch_big_buy_thin', () => armHighHoldLaunchBigBuyThin(opts.trendFactors || null));
  const highHoldLaunchBigBuyThinCode = highHoldLaunchBigBuyThin.hit ? ['high_hold_launch_big_buy_thin'] : [];
  // P-20261222-0400 high_hold_retail 上涨腿涨幅分散臂 high_hold_rise_concentration_low（riseConcentrationEndPct<=50.1）
  const highHoldRiseConcentrationLow = evalArm('high_hold_rise_concentration_low', () => armHighHoldRiseConcentrationLow(opts.trendFactors || null));
  const highHoldRiseConcentrationLowCode = highHoldRiseConcentrationLow.hit ? ['high_hold_rise_concentration_low'] : [];
  // P-20261222-0400 high_momentum_cool_turnover：显式激活臂 hmct_sybil_cluster_thin（sybilClusterHolderCircPct<=7.5 ∧ holdersExSybil<holders 证据门）
  const hmctSybilClusterThin = evalArm('hmct_sybil_cluster_thin', () => armHmctSybilClusterThin(opts.trendFactors || null));
  const hmctSybilClusterThinCode = hmctSybilClusterThin.hit ? ['hmct_sybil_cluster_thin'] : [];
  // P-20261222-0400 high_momentum_cool_turnover 显式激活臂 hmct_chg30_overextended（chg30Pct>=211.5）
  const hmctChg30Overextended = evalArm('hmct_chg30_overextended', () => armHmctChg30Overextended(opts.trendFactors || null));
  const hmctChg30OverextendedCode = hmctChg30Overextended.hit ? ['hmct_chg30_overextended'] : [];
  // P-20261223-1340 high_hold_retail 显式激活臂 hhr_price_vs_mean180_low（priceVsMean180Pct <= 1.56；null/缺键 fail-open）
  const hhrPriceVsMean180Low = evalArm('hhr_price_vs_mean180_low', () => armHhrPriceVsMean180Low(opts.trendFactors || null));
  const hhrPriceVsMean180LowCode = hhrPriceVsMean180Low.hit ? ['hhr_price_vs_mean180_low'] : [];
  // P-20261223-1340 high_momentum_cool_turnover 显式激活臂 hmct_holders_ex_dust_low（holdersExDust <= 21；null/缺键 fail-open）
  const hmctHoldersExDustLow = evalArm('hmct_holders_ex_dust_low', () => armHmctHoldersExDustLow(opts.trendFactors || null));
  const hmctHoldersExDustLowCode = hmctHoldersExDustLow.hit ? ['hmct_holders_ex_dust_low'] : [];
  // P-20261223-1340 mm_early_organic_momentum 显式激活臂 organic_dev_selfbuy_high（devSelfBuySupplyPct >= 7.5；null/缺键 fail-open）
  const organicDevSelfbuyHigh = evalArm('organic_dev_selfbuy_high', () => armOrganicDevSelfbuyHigh(opts.trendFactors || null));
  const organicDevSelfbuyHighCode = organicDevSelfbuyHigh.hit ? ['organic_dev_selfbuy_high'] : [];
  // P-20261224-0440Z-r2a quiet_hold_low_turnover 显式激活臂 quiet_hold_post_bigbuy_churn_high（tradesPerSecSinceFirstBigBuy05 >= 0.33；null/缺键 fail-open）
  const quietHoldPostBigbuyChurnHigh = evalArm('quiet_hold_post_bigbuy_churn_high', () => armQuietHoldPostBigbuyChurnHigh(opts.trendFactors || null));
  const quietHoldPostBigbuyChurnHighCode = quietHoldPostBigbuyChurnHigh.hit ? ['quiet_hold_post_bigbuy_churn_high'] : [];
  // P-20261224-0440Z quiet_hold_low_turnover 显式激活臂 quiet_hold_mcap_low（marketCap <= 15；null/缺键 fail-open；FP183 起 dormant）
  const quietHoldMcapLow = evalArm('quiet_hold_mcap_low', () => armQuietHoldMcapLow(opts.trendFactors || null));
  const quietHoldMcapLowCode = quietHoldMcapLow.hit ? ['quiet_hold_mcap_low'] : [];
  // P-20261224-0440Z quiet_hold_low_turnover 显式激活臂 quiet_hold_top2_concentrated（top2HolderCircPct >= 20；null/缺键 fail-open）
  const quietHoldTop2Concentrated = evalArm('quiet_hold_top2_concentrated', () => armQuietHoldTop2Concentrated(opts.trendFactors || null));
  const quietHoldTop2ConcentratedCode = quietHoldTop2Concentrated.hit ? ['quiet_hold_top2_concentrated'] : [];
  // P-20261224-0440Z high_hold_retail 显式激活臂 hhr_weak_rebound_low（reboundFromLow5sPct <= 7；null/缺键 fail-open）
  const hhrWeakReboundLow = evalArm('hhr_weak_rebound_low', () => armHhrWeakReboundLow(opts.trendFactors || null));
  const hhrWeakReboundLowCode = hhrWeakReboundLow.hit ? ['hhr_weak_rebound_low'] : [];
  // P-20261224-0009Z mm_early_organic_momentum 显式激活臂 organic_max_block_buy_wallets_low（maxBlockBuyWallets <= 4；null/缺键 fail-open）
  const organicMaxBlockBuyWalletsLow = evalArm('organic_max_block_buy_wallets_low', () => armOrganicMaxBlockBuyWalletsLow(opts.trendFactors || null));
  const organicMaxBlockBuyWalletsLowCode = organicMaxBlockBuyWalletsLow.hit ? ['organic_max_block_buy_wallets_low'] : [];
  // P-20261224-0009Z-wp-combo-k 四臂（null/缺键 fail-open）
  const confirmAgeStale = evalArm('confirm_age_stale', () => armConfirmAgeStale(opts.trendFactors || null));
  const confirmAgeStaleCode = confirmAgeStale.hit ? ['confirm_age_stale'] : [];
  const eprReboundChase5sHigh = evalArm('epr_rebound_chase_5s_high', () => armEprReboundChase5sHigh(opts.trendFactors || null));
  const eprReboundChase5sHighCode = eprReboundChase5sHigh.hit ? ['epr_rebound_chase_5s_high'] : [];
  const mmLateShapeBroken = evalArm('mm_late_shape_broken', () => armMmLateShapeBroken(opts.trendFactors || null));
  const mmLateShapeBrokenCode = mmLateShapeBroken.hit ? ['mm_late_shape_broken'] : [];
  const mmLateNoPitDrop = evalArm('mm_late_no_pit_drop', () => armMmLateNoPitDrop(opts.trendFactors || null));
  const mmLateNoPitDropCode = mmLateNoPitDrop.hit ? ['mm_late_no_pit_drop'] : [];
  // P-20261223-0157 eprabs 优化臂 epr_abs_max_block_buy_wallets_low（finite maxBlockBuyWallets <= 6；null/缺键 fail-open）
  const eprAbsMaxBlockBuyWalletsLow = evalArm('epr_abs_max_block_buy_wallets_low', () => armEprAbsMaxBlockBuyWalletsLow(opts.trendFactors || null));
  const eprAbsMaxBlockBuyWalletsLowCode = eprAbsMaxBlockBuyWalletsLow.hit ? ['epr_abs_max_block_buy_wallets_low'] : [];
  // P-20261223-0157 epr_absorption 显式激活臂 epr_abs_mcap_from_peak_high（mcapFromPeakPct >= 40；null/缺键 fail-open）
  const eprAbsMcapFromPeakHigh = evalArm('epr_abs_mcap_from_peak_high', () => armEprAbsMcapFromPeakHigh(opts.trendFactors || null));
  const eprAbsMcapFromPeakHighCode = eprAbsMcapFromPeakHigh.hit ? ['epr_abs_mcap_from_peak_high'] : [];  // P-20261223-0157 epr_absorption 显式激活臂 epr_abs_fall_stale（fallLegSec >= 9；null/缺键 fail-open）
  const eprAbsFallStale = evalArm('epr_abs_fall_stale', () => armEprAbsFallLegStale(opts.trendFactors || null));
  const eprAbsFallStaleCode = eprAbsFallStale.hit ? ['epr_abs_fall_stale'] : [];
  // P-20261223-0625 Round0h 显式激活臂 mm_early_fall_leg_stale（fallLegSec >= 0.55；null/缺键 fail-open）
  const mmEarlyFallLegStale = evalArm('mm_early_fall_leg_stale', () => armMmEarlyFallLegStale(opts.trendFactors || null));
  const mmEarlyFallLegStaleCode = mmEarlyFallLegStale.hit ? ['mm_early_fall_leg_stale'] : [];
  // P-20261222-0625 Round0g 显式激活臂 mm_early_sellpoint_famous_sell_high（recentFamousSellBnb>0.795；strict >，null/缺键 fail-open）
  const mmEarlySellpointFamousSellHigh = evalArm('mm_early_sellpoint_famous_sell_high', () => armMmEarlySellpointFamousSellHigh(opts.trendFactors || null));
  const mmEarlySellpointFamousSellHighCode = mmEarlySellpointFamousSellHigh.hit ? ['mm_early_sellpoint_famous_sell_high'] : [];
  // P-20261224-1510-early-sellpoint-launch-bundle-cluster-dom 显式激活臂 mm_early_launch_bundle_cluster_dom（launchBundleClusterSharePct >= 27.6；null/缺键 fail-open）
  const mmEarlyLaunchBundleClusterDom = evalArm('mm_early_launch_bundle_cluster_dom', () => armMmEarlyLaunchBundleClusterDom(opts.trendFactors || null));
  const mmEarlyLaunchBundleClusterDomCode = mmEarlyLaunchBundleClusterDom.hit ? ['mm_early_launch_bundle_cluster_dom'] : [];
  // T430 做市买点帧门·早买真实持币者过少（FP141：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=mm_early_confirm）。显式激活臂末位
  const mmEarlyRealHoldersThin = evalArm('mm_early_real_holders_thin', () => armMmEarlyRealHoldersThin(opts.trendFactors || null));
  const mmEarlyRealHoldersThinCode = mmEarlyRealHoldersThin.hit ? ['mm_early_real_holders_thin'] : [];
  const highHoldSellTickHeavy = evalArm('high_hold_sell_tick_heavy', () => armHighHoldSellTickHeavy(opts.trendFactors || null));
  const highHoldSellTickHeavyCode = highHoldSellTickHeavy.hit ? ['high_hold_sell_tick_heavy'] : [];
  const highHoldAct90Heavy = evalArm('high_hold_act90_heavy', () => armHighHoldAct90Heavy(opts.trendFactors || null));
  const highHoldAct90HeavyCode = highHoldAct90Heavy.hit ? ['high_hold_act90_heavy'] : [];
  const mmRegBlkNetBuyWeak = evalArm('mm_reg_blk_net_buy_weak', () => armMmRegBlkNetBuyWeak(opts.trendFactors || null));
  const mmRegBlkNetBuyWeakCode = mmRegBlkNetBuyWeak.hit ? ['mm_reg_blk_net_buy_weak'] : [];
  const mmRegAct15sOverheated = evalArm('mm_reg_act15s_overheated', () => armMmRegAct15sOverheated(opts.trendFactors || null));
  const mmRegAct15sOverheatedCode = mmRegAct15sOverheated.hit ? ['mm_reg_act15s_overheated'] : [];
  const mmRegPostGapBuyThin = evalArm('mm_reg_post_gap_buy_thin', () => armMmRegPostGapBuyThin(opts.trendFactors || null));
  const mmRegPostGapBuyThinCode = mmRegPostGapBuyThin.hit ? ['mm_reg_post_gap_buy_thin'] : [];
  // loop-20261220-1355Z P-7 行为等价拆分的 6 条独立原子臂（FP144）：显式激活臂，仅 policy factorCheckArmActivate 显式列出才拦
  const mmEarlyWaveCrowd = evalArm('mm_early_wave_crowd', () => armMmEarlyWaveCrowd(opts.trendFactors || null));
  const mmEarlyWaveCrowdCode = mmEarlyWaveCrowd.hit ? ['mm_early_wave_crowd'] : [];
  const mmEarlyFirstBlockPump = evalArm('mm_early_first_block_pump', () => armMmEarlyFirstBlockPump(opts.trendFactors || null));
  const mmEarlyFirstBlockPumpCode = mmEarlyFirstBlockPump.hit ? ['mm_early_first_block_pump'] : [];
  const mmEarlyWeakMomentum = evalArm('mm_early_weak_momentum', () => armMmEarlyWeakMomentum(opts.trendFactors || null));
  const mmEarlyWeakMomentumCode = mmEarlyWeakMomentum.hit ? ['mm_early_weak_momentum'] : [];
  const mmEarlyNeverDippedFloor = evalArm('mm_early_never_dipped_floor', () => armMmEarlyNeverDippedFloor(opts.trendFactors || null));
  const mmEarlyNeverDippedFloorCode = mmEarlyNeverDippedFloor.hit ? ['mm_early_never_dipped_floor'] : [];
  const mmEarlyLowBlockNetBuy = evalArm('mm_early_low_block_net_buy', () => armMmEarlyLowBlockNetBuy(opts.trendFactors || null));
  const mmEarlyLowBlockNetBuyCode = mmEarlyLowBlockNetBuy.hit ? ['mm_early_low_block_net_buy'] : [];
  const mmEarlyHoldersCrowded = evalArm('mm_early_holders_crowded', () => armMmEarlyHoldersCrowded(opts.trendFactors || null));
  const mmEarlyHoldersCrowdedCode = mmEarlyHoldersCrowded.hit ? ['mm_early_holders_crowded'] : [];
  const highHoldAnchorWhaleBuy = evalArm('high_hold_anchor_whale_buy', () => armHighHoldAnchorWhaleBuy(opts.trendFactors || null));
  const highHoldAnchorWhaleBuyCode = highHoldAnchorWhaleBuy.hit ? ['high_hold_anchor_whale_buy'] : [];
  const mmLateWeakReboundPit = evalArm('mm_late_weak_rebound_pit', () => armMmLateWeakReboundPit(opts.trendFactors || null));
  const mmLateWeakReboundPitCode = mmLateWeakReboundPit.hit ? ['mm_late_weak_rebound_pit'] : [];
  // loop-20261221-0018Z base-arms 4 条未激活显式激活臂（FP146）：恒算（fire 因子表透传零取数）、不进常规臂链
  const highHoldNetBuyNegative = evalArm('high_hold_net_buy_negative', () => armHighHoldNetBuyNegative(opts.trendFactors || null));
  const highHoldNetBuyNegativeCode = highHoldNetBuyNegative.hit ? ['high_hold_net_buy_negative'] : [];
  const mmEarlyPostPeakLiqHigh = evalArm('mm_early_post_peak_liq_high', () => armMmEarlyPostPeakLiqHigh(opts.trendFactors || null));
  const mmEarlyPostPeakLiqHighCode = mmEarlyPostPeakLiqHigh.hit ? ['mm_early_post_peak_liq_high'] : [];
  const mmEarlyMicroBundleSingle = evalArm('mm_early_micro_bundle_single', () => armMmEarlyMicroBundleSingle(opts.trendFactors || null));
  const mmEarlyMicroBundleSingleCode = mmEarlyMicroBundleSingle.hit ? ['mm_early_micro_bundle_single'] : [];
  const mmRegEffectiveBuyersThin = evalArm('mm_reg_effective_buyers_thin', () => armMmRegEffectiveBuyersThin(opts.trendFactors || null));
  const mmRegEffectiveBuyersThinCode = mmRegEffectiveBuyersThin.hit ? ['mm_reg_effective_buyers_thin'] : [];
  // loop-20261221-0237Z base-arms 4 条未激活显式激活臂（FP147）：恒算（fire 因子表透传零取数）、不进常规臂链
  const mmEarlyBlockLiqUniform = evalArm('mm_early_block_liq_uniform', () => armMmEarlyBlockLiqUniform(opts.trendFactors || null));
  const mmEarlyBlockLiqUniformCode = mmEarlyBlockLiqUniform.hit ? ['mm_early_block_liq_uniform'] : [];
  const mmEarlyFirstBlockShareHigh = evalArm('mm_early_first_block_share_high', () => armMmEarlyFirstBlockShareHigh(opts.trendFactors || null));
  const mmEarlyFirstBlockShareHighCode = mmEarlyFirstBlockShareHigh.hit ? ['mm_early_first_block_share_high'] : [];
  const highHoldSybilClusterOverhang = evalArm('high_hold_sybil_cluster_overhang', () => armHighHoldSybilClusterOverhang(opts.trendFactors || null));
  const highHoldSybilClusterOverhangCode = highHoldSybilClusterOverhang.hit ? ['high_hold_sybil_cluster_overhang'] : [];
  const highHoldBlockLiquidityHeavy = evalArm('high_hold_block_liquidity_heavy', () => armHighHoldBlockLiquidityHeavy(opts.trendFactors || null));
  const highHoldBlockLiquidityHeavyCode = highHoldBlockLiquidityHeavy.hit ? ['high_hold_block_liquidity_heavy'] : [];
  // loop-20261221-0635Z base-arms 2 条未激活显式激活臂（FP149）：恒算（fire 因子表透传零取数）、不进常规臂链
  const highHoldBurstWaveSellHeavy = evalArm('high_hold_burst_wave_sell_heavy', () => armHighHoldBurstWaveSellHeavy(opts.trendFactors || null));
  const highHoldBurstWaveSellHeavyCode = highHoldBurstWaveSellHeavy.hit ? ['high_hold_burst_wave_sell_heavy'] : [];
  const mmEarlyAgeSinceFirstBigBuyRecent = evalArm('mm_early_age_since_first_big_buy_recent', () => armMmEarlyAgeSinceFirstBigBuyRecent(opts.trendFactors || null));
  const mmEarlyAgeSinceFirstBigBuyRecentCode = mmEarlyAgeSinceFirstBigBuyRecent.hit ? ['mm_early_age_since_first_big_buy_recent'] : [];
  // T339 持续上涨臂·市场过热新币过多（FP96：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=持续上涨 / 聪明钱持续上涨 / 疑似弱庄）。显式激活臂末位
  const marketNewbornHot = evalArm('market_newborn_hot', () => armMarketNewbornHot(opts.trendFactors || null));
  const marketNewbornHotCode = marketNewbornHot.hit ? ['market_newborn_hot'] : [];
  // T344 高点站住臂·原数往返微单撑线 / 高市值低换手空心（FP99：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldThinRoundtrip = evalArm('high_hold_thin_roundtrip', () => armHighHoldThinRoundtrip(opts.trendFactors || null));
  const highHoldThinRoundtripCode = highHoldThinRoundtrip.hit ? ['high_hold_thin_roundtrip'] : [];
  const highHoldThinTurnover = evalArm('high_hold_thin_turnover', () => armHighHoldThinTurnover(opts.trendFactors || null));
  const highHoldThinTurnoverCode = highHoldThinTurnover.hit ? ['high_hold_thin_turnover'] : [];
  // T348 高点站住臂·买前1分钟均价深跌反抽（FP100：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldMa60DeepFall = evalArm('high_hold_ma60_deep_fall', () => armHighHoldMa60DeepFall(opts.trendFactors || null));
  const highHoldMa60DeepFallCode = highHoldMa60DeepFall.hit ? ['high_hold_ma60_deep_fall'] : [];
  // T349 高点站住臂·高市值贴近峰顶（FP101：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldNearPeakHighCap = evalArm('high_hold_near_peak_high_cap', () => armHighHoldNearPeakHighCap(opts.trendFactors || null));
  const highHoldNearPeakHighCapCode = highHoldNearPeakHighCap.hit ? ['high_hold_near_peak_high_cap'] : [];
  // T350 高点站住臂·峰后持币人数净减少（FP102：同款显式激活臂——恒算（门层快照全史 ticks，零 FA 键）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldHolderShrink = evalArm('high_hold_holder_shrink', () => armHighHoldHolderShrink(snapshot));
  const highHoldHolderShrinkCode = highHoldHolderShrink.hit ? ['high_hold_holder_shrink'] : [];
  // T357 做市买点帧门·前期两主买区块金额过小（FP107：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币 + mm_early_confirm）。显式激活臂末位
  const mmThinMainBlocks = evalArm('mm_thin_main_blocks', () => armMmThinMainBlocks(opts.trendFactors || null));
  const mmThinMainBlocksCode = mmThinMainBlocks.hit ? ['mm_thin_main_blocks'] : [];
  // T358 做市买点帧门·买点前尾窗买盘空白（FP108：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）。显式激活臂末位
  const mmTailQuiet = evalArm('mm_tail_quiet', () => armMmTailQuiet(opts.trendFactors || null));
  const mmTailQuietCode = mmTailQuiet.hit ? ['mm_tail_quiet'] : [];
  // T375 做市买点帧门·低单块成交额弱庄（FP114：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）。显式激活臂末位
  const mmLowBlockLiquidity = evalArm('mm_low_block_liquidity', () => armMmLowBlockLiquidity(opts.trendFactors || null));
  const mmLowBlockLiquidityCode = mmLowBlockLiquidity.hit ? ['mm_low_block_liquidity'] : [];
  // T383 做市买点帧门·连续小额多钱包捆绑块（FP117：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=做市系四类型）。显式激活臂末位
  const mmMicroBundleStreak = evalArm('mm_micro_bundle_streak', () => armMmMicroBundleStreak(opts.trendFactors || null));
  const mmMicroBundleStreakCode = mmMicroBundleStreak.hit ? ['mm_micro_bundle_streak'] : [];
  // T382 强势做市币·首块多钱包小额捆绑（FP118：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=强势做市币）。显式激活臂末位
  const mmFirstBlockSmallBundle = evalArm('mm_first_block_small_bundle', () => armMmFirstBlockSmallBundle(opts.trendFactors || null));
  const mmFirstBlockSmallBundleCode = mmFirstBlockSmallBundle.hit ? ['mm_first_block_small_bundle'] : [];
  // T389 做市买点帧门·买单额度同区间（单庄分仓）（FP122：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=做市系四类型）。显式激活臂末位
  const mmUniformBuyAmount = evalArm('mm_uniform_buy_amount', () => armMmUniformBuyAmount(opts.trendFactors || null));
  const mmUniformBuyAmountCode = mmUniformBuyAmount.hit ? ['mm_uniform_buy_amount'] : [];
  // T394 做市买点帧门·dev 自买仓已部分减持（FP126：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=做市系四类型）。显式激活臂末位
  const mmDevPartialSell = evalArm('mm_dev_partial_sell', () => armMmDevPartialSell(opts.trendFactors || null));
  const mmDevPartialSellCode = mmDevPartialSell.hit ? ['mm_dev_partial_sell'] : [];
  // 替换式 allowArms / 叠加式 addArms 已在顶部解析（T253b/T286；与 pruneInactiveArms 共用）
  // T393 做市买点帧门·首时点大买入后无像样买家（FP127：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）。显式激活臂末位
  const mmNoBuyerAfterFirstWave = evalArm('mm_no_buyer_after_first_wave', () => armMmNoBuyerAfterFirstWave(opts.trendFactors || null));
  const mmNoBuyerAfterFirstWaveCode = mmNoBuyerAfterFirstWave.hit ? ['mm_no_buyer_after_first_wave'] : [];
  // T395 做市买点帧门·近期单块急拉（FP128：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=仅后段做市 market_maker_late_pit）。显式激活臂末位
  const mmRecentBlockRise = evalArm('mm_recent_block_rise', () => armMmRecentBlockRise(opts.trendFactors || null));
  const mmRecentBlockRiseCode = mmRecentBlockRise.hit ? ['mm_recent_block_rise'] : [];
  // T402 续三 做市买点帧门·峰后流动性枯竭（FP129：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）。显式激活臂末位
  const mmPostPeakDry = evalArm('mm_post_peak_dry', () => armMmPostPeakDry(opts.trendFactors || null));
  const mmPostPeakDryCode = mmPostPeakDry.hit ? ['mm_post_peak_dry'] : [];
  // T402 续四 首个大买入块后有交易块数不足（FP130：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）。显式激活臂末位
  const mmFirstBigBuyBlocks = evalArm('mm_first_big_buy_blocks', () => armMmFirstBigBuyBlocks(opts.trendFactors || null));
  const mmFirstBigBuyBlocksCode = mmFirstBigBuyBlocks.hit ? ['mm_first_big_buy_blocks'] : [];
  // T402 续五 首个大买入块距今过久（FP131：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）。显式激活臂末位
  const mmFirstBigBuyStale = evalArm('mm_first_big_buy_stale', () => armMmFirstBigBuyStale(opts.trendFactors || null));
  const mmFirstBigBuyStaleCode = mmFirstBigBuyStale.hit ? ['mm_first_big_buy_stale'] : [];
  // T402 续六 长期交易后破发（FP132：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=仅 mm_early_confirm）。显式激活臂末位
  const mmLaunchBreakBigAge = evalArm('mm_launch_break_big_age', () => armMmLaunchBreakBigAge(opts.trendFactors || null));
  const mmLaunchBreakBigAgeCode = mmLaunchBreakBigAge.hit ? ['mm_launch_break_big_age'] : [];
  // T404 最近4个有成交块持有者净不增长（FP133：同款显式激活臂——恒算，不进常规臂链；仅早买待确认激活）
  const mmHolderRecent4NoGrowth = evalArm('mm_holder_recent4_no_growth', () => armMmHolderRecent4NoGrowth(opts.trendFactors || null));
  const mmHolderRecent4NoGrowthCode = mmHolderRecent4NoGrowth.hit ? ['mm_holder_recent4_no_growth'] : [];
  // T404 持有者快速深回撤又拉回（FP133：同款显式激活臂——恒算，不进常规臂链；仅早买待确认激活）
  const mmHolderFastDrawdownRebound = evalArm('mm_holder_fast_drawdown_rebound', () => armMmHolderFastDrawdownRebound(opts.trendFactors || null));
  const mmHolderFastDrawdownReboundCode = mmHolderFastDrawdownRebound.hit ? ['mm_holder_fast_drawdown_rebound'] : [];
  // T405 高点站住臂·交易途中90秒空窗（FP134：同款显式激活臂——恒算（fire 因子表透传零取数）、不进常规臂链；
  //   仅 policy factorCheckArmActivate 激活才拦；激活方=high_hold_retail）。显式激活臂末位
  const highHoldGap90 = evalArm('high_hold_gap90', () => armHighHoldGap90(opts.trendFactors || null));
  const highHoldGap90Code = highHoldGap90.hit ? ['high_hold_gap90'] : [];
  // T415 高点站住臂·首笔高市值回落（FP136：同款显式激活臂——恒算，不进常规臂链；仅 high_hold_retail 激活）
  const highHoldLaunchMcapDump = evalArm('high_hold_launch_mcap_dump', () => armHighHoldLaunchMcapDump(opts.trendFactors || null));
  const highHoldLaunchMcapDumpCode = highHoldLaunchMcapDump.hit ? ['high_hold_launch_mcap_dump'] : [];
  // T422 做市买点帧门·最近4块持有者上涨步数不足（FP137：同款显式激活臂——恒算（fire 因子表透传零取数）、
  //   不进常规臂链；仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）。显式激活臂末位
  const mmHolderRecent4Weak = evalArm('mm_holder_recent4_weak', () => armMmHolderRecent4Weak(opts.trendFactors || null));
  const mmHolderRecent4WeakCode = mmHolderRecent4Weak.hit ? ['mm_holder_recent4_weak'] : [];
  // T423 做市买点帧门·前两大捆绑簇持仓过低（FP138：同款显式激活臂——恒算（fire 因子表透传零取数）、
  //   不进常规臂链；仅 policy factorCheckArmActivate 激活才拦；激活方=后段做市）。显式激活臂末位
  const mmTop2BundleHoldLow = evalArm('mm_top2_bundle_hold_low', () => armMmTop2BundleHoldLow(opts.trendFactors || null));
  const mmTop2BundleHoldLowCode = mmTop2BundleHoldLow.hit ? ['mm_top2_bundle_hold_low'] : [];
  // T424 做市买点帧门·买前机器钱包净买入过重（FP140：同款显式激活臂——恒算（fire 因子表透传零取数）、
  //   不进常规臂链；仅 policy factorCheckArmActivate 激活才拦；激活方=普通做市币）。显式激活臂末位
  const mmMachineNetBuyHeavy = evalArm('mm_machine_net_buy_heavy', () => armMmMachineNetBuyHeavy(opts.trendFactors || null));
  const mmMachineNetBuyHeavyCode = mmMachineNetBuyHeavy.hit ? ['mm_machine_net_buy_heavy'] : [];
  // 替换式 allowArms / 叠加式 addArms 已在顶部解析（T253b/T286；与 pruneInactiveArms 共用）
  const onlyHits = [...washCode, ...splitBuyCode, ...gapSplitCode, ...lateReheatCode, ...crowdBuyInCode, ...riseLegAbsentCode, ...spikeEndEntryCode, ...riseLegTooShortCode, ...riseLegStartHighCode, ...tinyBuyCrowdCode, ...dustPaddedCrowdCode, ...launchBundleDomCode, ...devUnwoundCode, ...mmHeavySellPressureCode, ...mmNotoriousHolderCode, ...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];
  // P-20261223-0157 epr_absorption 显式激活臂（保持旧 onlyHits 字面量尾不变，追加新臂码；仅 armed allow 生效）
  // P-20261224-0440Z A1 Round2 三臂（保持旧 onlyHits 字面量尾不变，追加新臂码；仅 armed allow 生效）
  if (quietHoldPostBigbuyChurnHighCode.length) onlyHits.push(...quietHoldPostBigbuyChurnHighCode);
  if (quietHoldMcapLowCode.length) onlyHits.push(...quietHoldMcapLowCode);
  if (quietHoldTop2ConcentratedCode.length) onlyHits.push(...quietHoldTop2ConcentratedCode);
  if (hhrWeakReboundLowCode.length) onlyHits.push(...hhrWeakReboundLowCode);
  if (hhrPriceVsMean180LowCode.length) onlyHits.push(...hhrPriceVsMean180LowCode);
  if (hmctHoldersExDustLowCode.length) onlyHits.push(...hmctHoldersExDustLowCode);
  if (organicDevSelfbuyHighCode.length) onlyHits.push(...organicDevSelfbuyHighCode);
  if (organicMaxBlockBuyWalletsLowCode.length) onlyHits.push(...organicMaxBlockBuyWalletsLowCode);
  if (confirmAgeStaleCode.length) onlyHits.push(...confirmAgeStaleCode);
  if (eprReboundChase5sHighCode.length) onlyHits.push(...eprReboundChase5sHighCode);
  if (mmLateShapeBrokenCode.length) onlyHits.push(...mmLateShapeBrokenCode);
  if (mmLateNoPitDropCode.length) onlyHits.push(...mmLateNoPitDropCode);
  if (eprAbsFallStaleCode.length) onlyHits.push(...eprAbsFallStaleCode);
  // P-20261223-0157 eprabs 优化臂（在 epr_abs_fall_stale 之后追加，链序=policy 序）
  if (eprAbsMaxBlockBuyWalletsLowCode.length) onlyHits.push(...eprAbsMaxBlockBuyWalletsLowCode);
  // P-20261223-0157 epr_absorption 显式激活臂 epr_abs_mcap_from_peak_high（保持旧 onlyHits 字面量尾不变，追加新臂码；仅 armed allow 生效）
  if (eprAbsMcapFromPeakHighCode.length) onlyHits.push(...eprAbsMcapFromPeakHighCode);  // P-20261223-0625 Round0h 显式激活臂（保持旧 onlyHits 字面量尾不变，追加新臂码；仅 armed allow 生效）
  if (mmEarlyFallLegStaleCode.length) onlyHits.push(...mmEarlyFallLegStaleCode);
  if (mmEarlySellpointFamousSellHighCode.length) onlyHits.push(...mmEarlySellpointFamousSellHighCode);
  // P-20261224-1510-early-sellpoint-launch-bundle-cluster-dom 显式激活臂（保持既有 onlyHits 顺序不变，追加末位；仅 armed allow 生效）
  if (mmEarlyLaunchBundleClusterDomCode.length) onlyHits.push(...mmEarlyLaunchBundleClusterDomCode);
  const addHits = addArms
    ? onlyHits.filter((c) => addArms.includes(c) && !(Array.isArray(opts.armExempt) && opts.armExempt.includes(c)))
    : [];
  const { arms: effArms, reason } = filterArmsByClass({
    arms: allowArms ? arms.concat(onlyHits) : (addHits.length ? arms.concat(addHits) : arms),
    famousReason: famous.reason,
  }, armClass, opts.armExempt, allowArms, addArms);
  // T253 门行三元组：hit=原始判定（armHits 传过滤前命中码）；activated/blocked 由 gatePolicy 收口
  const allGates = buildFactorGates({ famous,
    wash, splitBuy, gapSplit, lateReheat, crowdBuyIn, riseLegAbsent, spikeEndEntry, riseLegTooShort, riseLegStartHigh, tinyBuyCrowd, dustPaddedCrowd, launchBundleDom, devUnwound, mmHeavySellPressure, mmNotoriousHolder, mmGiantBuyBlock, mmDoubleGiantBlock, mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, mmBurstThenDry, mmHolderStall, highHoldPeakDry, highHoldLongGap, mmMultiWalletBundle, highHoldChg60Band, mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,
    trendFactors: opts.trendFactors || null,
    gatePolicy: { armClass, exempt: Array.isArray(opts.armExempt) && opts.armExempt.length ? new Set(opts.armExempt) : null, blocking: effArms, reason, allow: allowArms, addOnly: addArms } });
  // T378/T447 按需裁剪：未激活臂既不计算也不生成门行（只保留本 pointType 激活的门）
  const gates = pruneInactive ? allGates.filter((r) => r.activated === true) : allGates;
  // rawHits：全部原始命中码（含被链序前臂遮蔽/被 policy 去活的臂）——展示与研究用，不进决策
  const rawHits = [...new Set(gates.filter((r) => r.hit === true && r.code).map((r) => r.code))];
  return { pass: reason === null, reason, version: FACTOR_PREBUY_VERSION, famous, arms: effArms,
    ...(armClass ? { armClass } : {}),
    gates, rawHits,
    trace: { fam: famous.branch } };
}

module.exports = {
  FACTOR_PREBUY_VERSION,
  CHEAT_CLASS_ARM_CODES, filterArmsByClass,
  BURST_CONTEXT_PRESEG_MIN_BNB, BURST_CONTEXT_PRESEG_MIN_TICKS, burstContextBackgroundCold,
  FAM_HOLDING_SOLD_RATIO, FAM_THIN_TOTAL_BUY_BNB, FAM_DUMPING_CHG30_PCT,
  FAM_THIN_FOLLOW_EXEMPT_MIN_BNB, FAM_THIN_FOLLOW_EXEMPT_MAX_BNB,
  judgeFamousDanger, buildFactorGates, GATE_ARM_CODES, gateActivated,
  judgeMaliciousDump, judgeCrashNumeric, judgeCrashForm,
  CRASHFORM_VS_ATH_MAX, CRASHFORM_CHG30_MAX, CRASHFORM_NEAR_DN5_MAX, CRASHFORM_MIN_GAP_MAX,
  CRASHFORM_CHG5_MAX, CRASHFORM_TAIL_BUY_N_MAX,
  FACTOR_GATE_CATEGORIES, FACTOR_GATE_CATEGORY_BY_ID, factorGateCategory,
  MD_MIN_SELL_BNB, MD_MIN_DROP_PCT, MD_MIN_SELLERS, MD_MAX_FOLLOW_RATIO,
  MD_WHALE_MIN_SELL_BNB, MD_WHALE_MIN_TOP_SELLER_PCT, MD_ANCHOR_MAX_SEC,
  MD_ANCHOR_MAX_BUY_RATIO, MD_TOTAL_VOLUME_EXEMPT_BNB,
  CRASH_CHG5_DEEP, CRASH_CHG_SAME_DEPTH_GAP, SWING_NEAR_SEC, SWING_VS_HIGH_PCT,
  SWING_RISE_MIN_SEC, SWING_RISE_MIN_PCT, DIP_WAVE_PCT, DIP_UNRECOVERED_PCT,
  DIP_MAX_SEC_AGO, DIP5_MIN_PCT, ARM_A_TAIL_SELL_BNB, ARM_A_DUST_BUY_BNB,
  ARM_A_MIN_BUY_N, ARM_A_BIG_SINGLE, ARM_A_NEAR_BUY_BNB,
  WASH_CLUSTER_MIN_BUY_RATIO_PCT, WASH_CLUSTER_MIN_WALLETS, armWashWalletCluster,
  SPLIT_BUY_MIN_N, SPLIT_BUY_MIN_BNB, SPLIT_BUY_MAX_BNB, SPLIT_BUY_SHARE_MIN_PCT, SPLIT_BUY_SHARE_MAX_PCT, armSplitBuyMid,
  GAP_SPLIT_MIN_SEC, GAP_SPLIT_MIN_RATIO_PCT, GAP_SPLIT_MAX_PRE_POST_RATIO_PCT, armGapSplitShape,
  LATE_REHEAT_MIN_AGE_SEC, LATE_REHEAT_MIN_ACT30_BNB, armLateReheat,
  ACTIVATION_ONLY_ARM_CODES,
  EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX, armEprAbsMaxBlockBuyWalletsLow,
  EPR_ABS_FALL_LEG_STALE_MIN_SEC, armEprAbsFallLegStale,
  EPR_ABS_MCAP_FROM_PEAK_HIGH_MIN_PCT, armEprAbsMcapFromPeakHigh,
  MM_EARLY_FALL_LEG_STALE_MIN_SEC, armMmEarlyFallLegStale,
  MM_EARLY_SELLPOINT_FAMOUS_SELL_HIGH, armMmEarlySellpointFamousSellHigh,
  MM_EARLY_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, armMmEarlyLaunchBundleClusterDom,
  SPIKE_END_ENTRY_MIN_SHARE_PCT, armSpikeEndEntry,
  RISE_LEG_TOO_SHORT_SEC, RISE_LEG_START_HIGH_PCT, armRiseLegTooShort, armRiseLegStartHigh,
  TINY_BUY_CROWD_MIN_BUYS, TINY_BUY_CROWD_MIN_SHARE_PCT, armTinyBuyCrowd,
  TINY_BUY_CROWD_WIN_SEC, TINY_BUY_CROWD_TINY_BNB, TINY_BUY_CROWD_DUST_BNB, lastMinBuyStatsAll, armDustPaddedCrowd,
  LAUNCH_BUNDLE_DOM_MIN_PCT, armLaunchBundleDom,
  DEV_UNWOUND_MIN_SELFBUY_PCT, DEV_UNWOUND_RETAIN_HIGH_PCT, DEV_UNWOUND_RETAIN_DUST_PCT, armDevUnwound,
  MM_SELL_PRESSURE_BLK_NET_MAX_PCT, MM_SELL_PRESSURE_EXEMPT_CV_PCT, armMmHeavySellPressure,
  MM_NOTORIOUS_MIN_CIRC_PCT, MM_NOTORIOUS_MIN_SUPPLY_PCT, armMmNotoriousHolder,
  MM_GIANT_BUY_BLOCK_MIN_BNB, armMmGiantBuyBlock,
  MM_DOUBLE_GIANT_BLOCK_MIN_BNB, armMmDoubleGiantBlock,
  MM_THIN_MAIN_BLOCKS_MIN_WAVES, MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS, MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB, armMmThinMainBlocks,
  MM_TAIL_QUIET_MAX_TAIL_BUY_BNB, MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS, armMmTailQuiet,
  MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB, MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT, MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS, armMmLowBlockLiquidity,
  MM_MICRO_BUNDLE_MIN_STREAK, armMmMicroBundleStreak,
  MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS, MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB, MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB, armMmFirstBlockSmallBundle,
  MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO, MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT, armMmUniformBuyAmount,
MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT, MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT, MM_DEV_PARTIAL_SELL_MIN_RETAIN_PCT, MM_DEV_PARTIAL_SELL_MAX_RETAIN_PCT, MM_DEV_PARTIAL_SELL_EPS_PCT, armMmDevPartialSell,
  MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB, MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB, armMmNoBuyerAfterFirstWave,
  MM_RECENT_BLOCK_RISE_WINDOW_SEC, MM_RECENT_BLOCK_RISE_MIN_PCT, armMmRecentBlockRise,
  MM_POST_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT, armMmPostPeakDry,
  MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT, armMmFirstBigBuyBlocks,
  MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC, armMmFirstBigBuyStale,
  MM_LAUNCH_BREAK_BIG_AGE_MAX_BIG_AGE_SEC, armMmLaunchBreakBigAge,
  MM_HOLDER_RECENT4_NO_GROWTH_MAX_NET_CHANGE, armMmHolderRecent4NoGrowth,
  MM_HOLDER_FAST_DRAWDOWN_MIN_ABS, MM_HOLDER_FAST_DRAWDOWN_MAX_DROP_BLOCKS,
  MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_BLOCKS, MM_HOLDER_FAST_DRAWDOWN_MAX_RECOVERY_MS,
  MM_HOLDER_FAST_DRAWDOWN_MIN_REBOUND_JUMP, armMmHolderFastDrawdownRebound,
  MM_BIG_BUYER_DUMP_MIN_BNB, MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC, armMmBigBuyerDumping,
  PRIOR_BUYERS_GONE_DECENT_BNB, PRIOR_BUYERS_GONE_MIN_WALLETS, PRIOR_BUYERS_GONE_MAX_HOLD_PCT,
  PRIOR_BUYERS_GONE_TRIGGER_SKIP_SEC, PRIOR_BUYERS_GONE_DUST_BNB, priorBuyersStats, armPriorBuyersGone,
  MM_PURE_PAIR_MIN_SHARE_PCT, MM_PURE_PAIR_EXEMPT, MM_PURE_PAIR_SOLO_SELL_EXEMPT, isMmPurePairExempt, isMmPurePairSoloSellExempt, armMmPurePairShare,
  MM_FAST_BLOCK_PULL_MIN_CHG_PCT, armMmFastBlockPull, MM_PULSE_LEG_MIN_CONC_PCT, armMmPulseLeg,
  MM_BURST_THEN_DRY_MIN_BLOCK_BUY_BNB, MM_BURST_THEN_DRY_MAX_POST_PEAK_LIQ_PCT, armMmBurstThenDry,
  armMmHolderStall, MM_MULTI_WALLET_BUNDLE_MIN_SHARE_PCT, MM_MULTI_WALLET_BUNDLE_SMALL_PER_WALLET_MEDIAN_BNB, armMmMultiWalletBundle, CONFIRM_GATE_SKIP_ARM_CODES, stripConfirmGateSkipArms,
  MM_EXACT_ROUNDTRIP_MIN_SELL_SHARE_PCT, MM_EXACT_ROUNDTRIP_MIN_CROSS_SELLS, armMmExactRoundtrip,
  MM_BIG_BLOCK_BUY_MIN_BNB, armMmBigBlockBuy,
  MM_FIRST_BLOCK_RISE_LAUNCH_MIN_PCT, MM_FIRST_BLOCK_BUY_AMOUNT_SHARE_MIN_PCT, armMmFirstBlockPumpFade,
  MM_FAMOUS_HEAVY_MIN_BUY_SHARE_PCT, armMmFamousHeavy,
  HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT, HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT, HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S,
  HIGH_HOLD_LONG_GAP_MIN_SEC, HIGH_HOLD_LONG_GAP_RECOVERY_SEC, armHighHoldPeakDry, armHighHoldLongGap,
  HIGH_HOLD_GAP90_MIN_SEC, HIGH_HOLD_GAP90_EARLY_TRADES, HIGH_HOLD_GAP90_FAMOUS_MIN, armHighHoldGap90,
  HIGH_HOLD_HIGH_LAUNCH_MIN_MCAP_BNB, HIGH_HOLD_HIGH_LAUNCH_MAX_EARLY_RETURN_PCT, armHighHoldLaunchMcapDump,
  MM_HOLDER_RECENT4_WEAK_MIN_RISES, armMmHolderRecent4Weak,
  MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT, MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB, armMmTop2BundleHoldLow,
  MM_MACHINE_NET_BUY_HEAVY_MIN_BNB, armMmMachineNetBuyHeavy,
  HIGH_HOLD_CHG60_MIN_PCT, HIGH_HOLD_CHG60_MAX_PCT, armHighHoldChg60Band,
  HIGH_HOLD_PRICE_VS_MEAN180_MAX_PCT, armHighHoldMean180Premium,
  HIGH_HOLD_MACHINE_NET_BUY_MIN_BNB, armHighHoldMachineNetBuy,
  MM_EARLY_HIGH_ATH_MIN_PCT, armMmEarlyHighAth,
  MM_EARLY_LOW_EXACT_SELL_MAX_PCT, armMmEarlyLowExactSell,
  MM_EARLY_REAL_HOLDERS_THIN_MAX, armMmEarlyRealHoldersThin,
  HIGH_HOLD_SELL_TICK_HEAVY_MAX_BUY_RATIO_PCT, armHighHoldSellTickHeavy,
  HIGH_HOLD_ACT90_HEAVY_MIN_BNB, armHighHoldAct90Heavy,
  MM_REG_BLK_NET_BUY_WEAK_MAX_PCT, armMmRegBlkNetBuyWeak,
  MM_REG_ACT15S_OVERHEATED_MIN_BNB, armMmRegAct15sOverheated,
  MM_REG_POST_GAP_BUY_THIN_MAX_BNB, armMmRegPostGapBuyThin,
  MM_EARLY_WAVE_CROWD_MIN_WALLETS, MM_EARLY_FIRST_BLOCK_PUMP_MIN_PCT, MM_EARLY_WEAK_MOMENTUM_MAX_PCT, MM_EARLY_NEVER_DIPPED_FLOOR_MIN_PCT, MM_EARLY_LOW_BLOCK_NET_BUY_MAX_PCT, MM_EARLY_HOLDERS_CROWDED_MIN, armMmEarlyWaveCrowd, armMmEarlyFirstBlockPump, armMmEarlyWeakMomentum, armMmEarlyNeverDippedFloor, armMmEarlyLowBlockNetBuy, armMmEarlyHoldersCrowded,
  HIGH_HOLD_ANCHOR_WHALE_BUY_MIN_BNB, armHighHoldAnchorWhaleBuy,
  MM_LATE_WEAK_REBOUND_PIT_MAX_PCT, armMmLateWeakReboundPit,
  HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT, armHighHoldNetBuyNegative,
  MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT, armMmEarlyPostPeakLiqHigh,
  MM_EARLY_MICRO_BUNDLE_SINGLE_MIN_STREAK, armMmEarlyMicroBundleSingle,
  MM_REG_EFFECTIVE_BUYERS_THIN_MAX, MM_REG_EFFECTIVE_BUYERS_THIN_MIN_BUY_COUNT_60S, armMmRegEffectiveBuyersThin,
  MM_EARLY_BLOCK_LIQ_UNIFORM_MAX_CV, armMmEarlyBlockLiqUniform,
  MM_EARLY_FIRST_BLOCK_SHARE_HIGH_MIN_PCT, armMmEarlyFirstBlockShareHigh,
  HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT, armHighHoldSybilClusterOverhang,
  HIGH_HOLD_BLOCK_LIQUIDITY_HEAVY_MIN_BNB, armHighHoldBlockLiquidityHeavy,
  HIGH_HOLD_BURST_WAVE_SELL_HEAVY_MIN_BNB, armHighHoldBurstWaveSellHeavy,
  MM_EARLY_AGE_SINCE_FIRST_BIG_BUY_RECENT_MAX_SEC, armMmEarlyAgeSinceFirstBigBuyRecent,
  MM_EARLY_SAME_WALLET_ROUNDTRIP_MIN_SELL_SHARE_PCT, MM_EARLY_SAME_WALLET_ROUNDTRIP_MAX_CROSS_SELLS, armMmEarlySameWalletRoundtrip,
  MM_EARLY_HUGE_BLOCK_BUY_MIN_BNB, MM_EARLY_HUGE_BLOCK_BUY_EXEMPT, armMmEarlyHugeBlockBuy,
  MM_SMALL_BUNDLE_SHARE_HIGH_MIN_SHARE_PCT, MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MIN_SINGLE_BNB, MM_SMALL_BUNDLE_SHARE_HIGH_EXEMPT_MAX_TOP1_PCT, armMmSmallBundleShareHigh,
  MM_POST_PEAK_SMALL_BUY_DOMINANT_MAX_LIQ_PCT, MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_BNB_SHARE_PCT, MM_POST_PEAK_SMALL_BUY_DOMINANT_MIN_CNT_SHARE_PCT, armMmPostPeakSmallBuyDominant,
  EPR_GMGN_CROWD_HIGH_THRESHOLD, armEprGmgnCrowdHigh,
  EPR_LAUNCH_BELOW_140_THRESHOLD, EPR_LAUNCH_ABOVE_240_THRESHOLD, armEprLaunchBelow140, armEprLaunchAbove240,
  EPR_LIFETIME_VOLUME_HIGH_THRESHOLD, armEprLifetimeVolumeHigh,
  EPR_FIRST_BLOCK_PUMP_MIN_PCT, armEprFirstBlockPump,
  MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, armMmRegLaunchBundleClusterDom,
  HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB, armHighHoldLaunchBigBuyThin,
  HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT, armHighHoldRiseConcentrationLow,
  HMCT_SYBIL_CLUSTER_THIN_MAX_PCT, armHmctSybilClusterThin,
  HMCT_CHG30_OVEREXTENDED_THRESHOLD, armHmctChg30Overextended,
  ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT, armOrganicDevSelfbuyHigh,
  ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX, armOrganicMaxBlockBuyWalletsLow,
  CONFIRM_AGE_STALE_MIN_SEC, armConfirmAgeStale,
  EP_REBOUND_CHASE_5S_HIGH_MIN_PCT, armEprReboundChase5sHigh,
  MM_LATE_SHAPE_BROKEN_MIN_SEC, armMmLateShapeBroken,
  MM_LATE_NO_PIT_DROP_MAX_PCT, armMmLateNoPitDrop,
  HMCT_HOLDERS_EX_DUST_LOW_MAX, armHmctHoldersExDustLow,
  HHR_PRICE_VS_MEAN180_LOW_MAX_PCT, armHhrPriceVsMean180Low,
  QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS, armQuietHoldPostBigbuyChurnHigh,
  QUIET_HOLD_MCAP_LOW_MAX_BNB, armQuietHoldMcapLow,
  QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT, armQuietHoldTop2Concentrated,
  HHR_WEAK_REBOUND_LOW_MAX_PCT, armHhrWeakReboundLow,
  MARKET_NEWBORN_HOT_MIN_COUNT, armMarketNewbornHot,
  HIGH_HOLD_THIN_ROUNDTRIP_MIN_SELL_SHARE_PCT, HIGH_HOLD_THIN_ROUNDTRIP_MIN_CROSS_SELLS, HIGH_HOLD_THIN_ROUNDTRIP_MAX_AVG_TRADE_RATIO, armHighHoldThinRoundtrip,
  HIGH_HOLD_THIN_TURNOVER_MIN_MCAP_BNB, HIGH_HOLD_THIN_TURNOVER_MAX_60S_RATIO, armHighHoldThinTurnover,
  HIGH_HOLD_MA60_DEEP_FALL_PCT, armHighHoldMa60DeepFall,
  HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MIN_MCAP_BNB, HIGH_HOLD_NEAR_PEAK_HIGH_CAP_MAX_PEAK_OFF_PCT, armHighHoldNearPeakHighCap,
  HIGH_HOLD_HOLDER_SHRINK_DUST_BNB, HIGH_HOLD_HOLDER_SHRINK_MIN_DELTA, HIGH_HOLD_HOLDER_SHRINK_MIN_GROWTH_PCT, holderShrinkStats, armHighHoldHolderShrink,
  HOLDER_TREND_SLOPE_MAX, HOLDER_TREND_GR_MIN,
  armHolderTrendLoss,
  evaluateFactorPreBuy,
};
