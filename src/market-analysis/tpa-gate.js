/**
 * TpaGateService — TPA 持仓因子门（单文件维护；2026-11-29 用户裁定重构）
 *
 * 定位：钱包画像信息作为统一门层（T253）的独立门段，链序在因子门 FP 之后、活跃度门 AF 之前。
 *   只在触发信号（且 FP 有效通过）时惰性计算——零信号零资源，效果可单独观察。
 *
 * 判定（旧，2026-12-18 起缺省被 conviction-v1 取代，仅 conviction.enabled=false 回退时生效）：
 *   信号触发时刻（asOf）该代币 top20 净持仓者（GMGN 用户剔除）的实时 as-of 钱包画像
 *   → 钱包评分（wallet-scorer，单一真相源）→ 代币总分 tokenScore + 庄散比 zhuangRetailRatio。
 *   hit ⇔ tokenScore ≤ lines.scoreThr ∨ zhuangRetailRatio ≤ lines.ratioThr
 *   （ratio=∞/null 不 hit；GMGN 主导盘豁免 gmgnExempt 强制 pass）。
 *   数据不足（无净持仓者）/计算失败 → fail-open pass（与 FP/AF 同向；BP 门 fail-closed 兜底不变）。
 *   现役缺省判定 = conviction-v1（庄强度 / 散户持仓意愿，见下方 2026-12-18 注记与 ./tpa-conviction.js）。
 *
 * 数据源（全内存，与统一门层零 DB 红线一致）：
 *   - live：initWalletTicksBuffer + preloadRecentWalletTicks（启动期唯一 tick 回填）+ collector
 *     _onTickBuffered 逐笔 ingestWalletTick + trimWalletTicksBuffer 窗口裁剪
 *   - 回测：setWalletTicksIndex（本实验全量 ticks 一次性建钱包索引，注入后 DB 分支不可达）
 *   - web：无索引 → 回退 DB 查询（analyzeWallet 复用画像函数，轻量工具路径）
 *   token_profiles 分类元数据：回测启动 preloadTokenProfiles 预载 / live 启动 prewarmTokenProfiles
 *   预热 + 运行期按需补查（分类行轻量，非 tick 流）
 *
 * 旧体系废除（用户裁定「block 体系一并废除」）：trigger 触发门 / checkAndTrigger / verdict /
 *   enforce / 落表 token_position_analyses / 离线画像三路径 / retention 冻结 / setAsofMs /
 *   bad-action 三观察特性——全部不迁（git 历史可找回）。wallet_offline_profiles 表与
 *   build-wallet-profiles.cjs 离线脚本保留（sniper-detector / EarlyParticipantCheckService 独立消费）。
 *
 * 纯函数核（resolveTpaLines/evaluateTpaGate/buildTpaGateRow/buildTpaFactorsSnapshot）零 DB 零网络
 *   禁 Date.now，可单测；service 壳（async）DB/网络只在此层。
 * 案史：案号分配后补台账；原始实现 git 历史 src/services/TokenPositionAnalyzer.js。
 *
 * ★2026-12-18 语义重构（conviction-v1，见 ./tpa-conviction.js）：
 *   旧判定（tokenScore≤scoreThr ∨ 庄散比≤ratioThr）建立在 wallet-scorer 的 maliciousCap
 *   （钱包历史 bad_action 靶向率——为流水盘/断头台暴跌盘设计）；流水盘已罕见，实盘买点
 *   要回答的是「庄强不强 / 散户有没有持仓意愿」。新判定默认（tpaGate.conviction.enabled!==false）
 *   改用 as-of 当前代币持仓者行为算 zhuangStrength / retailWillingness / convictionScore：
 *     hit ⇔ zhuang_dumped(top1 留存<线) ∨ weak_zhuang ∨ low_retail_willingness ∨ low_conviction
 *   旧 score/ratio/zhuangRetail 仍照算并保留在结果与 TPAPre_* 快照（观察/兼容）；
 *   设置 conviction.enabled=false 可回到旧判定（legacy）。
 */
'use strict';

const { HIGH_FREQ_THRESHOLD } = require('../../scripts/shared/wallet-category');
const {
  computeConviction,
  computeWalletHistoryQuality,
  aggregateWalletHistoryQuality,
  evaluateConvictionGate,
  resolveConvictionConfig,
  DEFAULT_CONVICTION_CONFIG,
  DEFAULT_CONVICTION_LINES,
  TPA_CONVICTION_MODEL,
} = require('./tpa-conviction');
// 钱包画像核心算法（buildProfileFromTicks）：实时 TPA / 离线 build-wallet-profiles.cjs 共用
// 同一算法（口径单一真相源）。mergeOfflineProfile 随离线体系退役不再引入。
const { buildProfileFromTicks } = require('../services/wallet-profile-builder');
// 庄散识别 + 评分（wallet-scorer：computeZhuangRetail/Ratio/scoreTokenFromHolders）
const {
  computeZhuangRetail, computeZhuangRetailRatio, scoreTokenFromHolders,
} = require('../services/wallet-scorer');

// ── 纯函数核：门线配置 ──
// 默认线沿用旧 zhuangCondition 初值（score≤2 ∨ ratio≤0.3 → hit 拦），配置化待引擎 A/B 校准。
// 线值参考（2026-11-29 本窗 383 票虚拟激活）：score 分档 ROI 全正（<1: 7.3% / [1,1.5): 13.8% /
//   [1.5,2): 24.8% / ≥2: 19.3%）；ratio<1 为唯一微负桶（6 票）。
const DEFAULT_LINES = Object.freeze({ scoreThr: 2, ratioThr: 0.3 });

/**
 * 解析门线（fail-fast 数值校验；cfg=experiment.config.tpaGate）。
 * @returns {{scoreThr:number, ratioThr:number}}
 */
function resolveTpaLines(cfg) {
  const src = (cfg && cfg.lines) || {};
  const scoreThr = src.scoreThr != null ? Number(src.scoreThr) : DEFAULT_LINES.scoreThr;
  const ratioThr = src.ratioThr != null ? Number(src.ratioThr) : DEFAULT_LINES.ratioThr;
  if (!Number.isFinite(scoreThr)) {
    throw new Error(`[TpaGate] tpaGate.lines.scoreThr 非法（=${src.scoreThr}，须有限数值）`);
  }
  if (!Number.isFinite(ratioThr)) {
    throw new Error(`[TpaGate] tpaGate.lines.ratioThr 非法（=${src.ratioThr}，须有限数值）`);
  }
  return { scoreThr, ratioThr };
}

/**
 * 纯函数判定核：把画像评估产物映射成门段结论。
 * hit ⇔ score≤scoreThr ∨ ratio≤ratioThr；ratio=∞ 不 hit；score/ratio null 不 hit；
 * gmgnExempt=1 → hit 强制 false（code='gmgn_exempt'）。
 * @param {Object} input { lines, score, ratio, ratioInfinite, zhuang, walletHoldingPct,
 *   gmgnUserPct, gmgnExempt, holdersAnalyzed, topHoldersSummary, durationMs }
 * @returns {Object} 门段原文：{ status:'assessed', pass, hit, code, …数值与摘要字段…, lines }
 */
function evaluateTpaGate(input) {
  const lines = input.lines || DEFAULT_LINES;
  const { score, ratio, ratioInfinite, gmgnExempt } = input;
  // ── legacy 判定（malicious 钱包分 / 庄散比）照算，供观察与回滚 ──
  let legacyHit = false;
  let legacyCode = null;
  if (gmgnExempt) {
    legacyCode = 'gmgn_exempt';
  } else if (score != null && score <= lines.scoreThr) {
    legacyHit = true;
    legacyCode = 'low_score';
  } else if (!ratioInfinite && ratio != null && ratio <= lines.ratioThr) {
    legacyHit = true;
    legacyCode = 'low_zhuang_ratio';
  }
  // ── conviction 判定（默认语义；enabled===false → 回退 legacy）──
  const convictionInput = input.conviction || null;
  const convictionEnabled = !!(convictionInput && input.convictionEnabled !== false);
  const convictionLines = input.convictionLines || DEFAULT_CONVICTION_LINES;
  let hit = false;
  let code = null;
  let legacyHitOut = legacyHit;
  let legacyCodeOut = legacyCode;
  if (convictionEnabled) {
    if (gmgnExempt) {
      // 配置显式开启的 GMGN 主导盘豁免仍优先（默认 gmgnFilter 关）；conviction 语义下
      //   正常散户里含 GMGN 用户，一般不该再启用该豁免——配置层面的选择保留兼容。
      code = 'gmgn_exempt';
    } else {
      const dec = evaluateConvictionGate(convictionInput, convictionLines);
      hit = dec.hit;
      code = dec.code;
    }
  } else {
    hit = legacyHit;
    code = legacyCode;
  }
  const z = input.zhuang || {};
  const c = convictionInput;
  return {
    status: 'assessed',
    pass: !hit,
    hit,
    code,
    model: convictionEnabled ? TPA_CONVICTION_MODEL : 'legacy',
    legacyHit: legacyHitOut,
    legacyCode: legacyCodeOut,
    conviction: c || null,
    convictionLines: convictionEnabled ? convictionLines : null,
    zhuangStrength: c && c.zhuangStrength != null ? c.zhuangStrength : null,
    retailWillingness: c && c.retailWillingness != null ? c.retailWillingness : null,
    convictionScore: c && c.convictionScore != null ? c.convictionScore : null,
    // 钱包历史最高涨幅分（用户思路；观察字段，不参与 hit 判定）
    walletHistory: input.walletHistory || null,
    score: score != null ? score : null,
    ratio: ratio != null ? ratio : null,
    ratioInfinite: !!ratioInfinite,
    walletHoldingPct: input.walletHoldingPct != null ? input.walletHoldingPct : null,
    zhuangScore: z.zhuangScore != null ? z.zhuangScore : null,
    retailScore: z.retailScore != null ? z.retailScore : null,
    newWalletScore: z.newWalletScore != null ? z.newWalletScore : null,
    neutralScore: z.neutralScore != null ? z.neutralScore : null,
    minZR: z.minZR != null ? z.minZR : null,
    gapZR: z.gapZR != null ? z.gapZR : null,
    zhuangPct: z.zhuangPct != null ? z.zhuangPct : null,
    newWalletPct: z.newWalletPct != null ? z.newWalletPct : null,
    retailPct: z.retailPct != null ? z.retailPct : null,
    neutralPct: z.neutralPct != null ? z.neutralPct : null,
    zhuangHolderCount: z.holderCount != null ? z.holderCount : 0,
    gmgnUserPct: input.gmgnUserPct != null ? input.gmgnUserPct : null,
    gmgnExempt: gmgnExempt ? 1 : 0,
    holdersAnalyzed: input.holdersAnalyzed != null ? input.holdersAnalyzed : 0,
    topHoldersSummary: input.topHoldersSummary || [],
    durationMs: input.durationMs != null ? input.durationMs : null,
    asOfMs: input.asOfMs != null ? input.asOfMs : null,
    lines,
  };
}

/**
 * 门层行构建（gate-layer buildGateLayerRows 惰性 require 调用，与其它门行同形状）。
 * @param {string} activation resolveGateActivation 产出的激活态（'active'|'skip'）
 * @param {Object|null} tpa evaluate() 产物（null=未达/直通未计算）
 * @returns {Object} 门层行 { category,id,group,source,label,value,line,hit,activated,blocked,code }
 */
function buildTpaGateRow(activation, tpa) {
  const activated = activation === 'active';
  const assessed = !!(tpa && tpa.status === 'assessed');
  const hit = !!(assessed && tpa.hit);
  const isConviction = !!(tpa && tpa.model === TPA_CONVICTION_MODEL);
  const lines = (tpa && tpa.lines) || DEFAULT_LINES;
  const convLines = (tpa && tpa.convictionLines) || DEFAULT_CONVICTION_LINES;
  const line = isConviction
    ? `庄强度 ≤ ${convLines.zhuangStrengthThr} ∨ 散户意愿 ≤ ${convLines.retailWillingnessThr} ∨ 综合意愿 ≤ ${convLines.convictionThr} ∨ 最大持仓留存 < ${convLines.zhuangDumpLine}（庄已出货）`
    : `score ≤ ${lines.scoreThr} ∨ ratio ≤ ${lines.ratioThr}`;
  let value = null;
  let code = null;
  if (assessed) {
    if (isConviction) {
      const c = tpa.conviction || {};
      if (c.available === true) {
        const fmt = (v, d = 1) => (v == null ? 'null' : Number(v).toFixed(d));
        const hf = c.zhuang && c.zhuang.top1HoldFrac;
        value = `庄强度 ${fmt(tpa.zhuangStrength)} / 散户意愿 ${fmt(tpa.retailWillingness)} / 综合 ${fmt(tpa.convictionScore)} / 最大持仓留存 ${fmt(hf, 2)} / holders ${tpa.holdersAnalyzed}`;
      } else {
        value = `conviction 不可用(${c.reason || 'unknown'}，fail-open 放行) / holders ${tpa.holdersAnalyzed}`;
      }
    } else {
      const scoreDisp = tpa.score == null ? 'null' : Number(tpa.score.toFixed(2));
      const ratioDisp = tpa.ratioInfinite ? '∞' : (tpa.ratio == null ? 'null' : Number(tpa.ratio.toFixed(2)));
      value = `score ${scoreDisp} / ratio ${ratioDisp} / holders ${tpa.holdersAnalyzed}`;
    }
    code = tpa.code;
  } else if (tpa && tpa.status === 'insufficient_data') {
    value = '数据不足（fail-open 放行）';
    code = 'insufficient_data';
  } else if (tpa && tpa.status === 'fail') {
    value = '计算失败（fail-open 放行）';
    code = 'fail';
  }
  return {
    category: 'participation',
    id: 'tpa_position',
    group: 'tpa',
    source: 'gate',
    label: 'TPA·持仓因子门',
    value,
    line,
    hit,
    activated,
    blocked: hit && activated,
    code,
  };
}

/**
 * metadata `tpaFactors` 快照构建——键名与旧 TPAPre_* 全兼容（signals 页 tpaFactors 块零改动）。
 * TPAPre_retention / TPAPre_asofRelFirst 恒 null（冻结概念随旧体系退役）。
 * 非 assessed（insufficient_data/fail/未算）→ null 不落快照。
 * @param {Object|null} tpa evaluate() 产物
 * @returns {Object|null}
 */
function buildTpaFactorsSnapshot(tpa) {
  if (!tpa || tpa.status !== 'assessed') return null;
  return {
    TPAPre_tokenScore: tpa.score,
    TPAPre_zhuangRetailRatio: tpa.ratio,
    TPAPre_zhuangRetailRatioInfinite: tpa.ratioInfinite ? true : false,
    TPAPre_zhuangScore: tpa.zhuangScore,
    TPAPre_retailScore: tpa.retailScore,
    TPAPre_newWalletScore: tpa.newWalletScore,
    TPAPre_neutralScore: tpa.neutralScore,
    TPAPre_minZR: tpa.minZR,
    TPAPre_gapZR: tpa.gapZR,
    TPAPre_zhuangPct: tpa.zhuangPct,
    TPAPre_newWalletPct: tpa.newWalletPct,
    TPAPre_retailPct: tpa.retailPct,
    TPAPre_neutralPct: tpa.neutralPct,
    TPAPre_zhuangHolderCount: tpa.zhuangHolderCount,
    TPAPre_walletHoldingPct: tpa.walletHoldingPct,
    TPAPre_gmgnUserPct: tpa.gmgnUserPct,
    TPAPre_gmgnExempt: tpa.gmgnExempt,
    TPAPre_retention: null,
    TPAPre_asofRelFirst: null,
    TPAPre_analyzeDurationMs: tpa.durationMs,
    // ── 2026-12-18 conviction-v1 新语义字段（旧字段照留兼容）──
    TPAPre_convictionModel: tpa.model || 'legacy',
    TPAPre_zhuangStrength: tpa.zhuangStrength != null ? tpa.zhuangStrength : null,
    TPAPre_retailWillingness: tpa.retailWillingness != null ? tpa.retailWillingness : null,
    TPAPre_convictionScore: tpa.convictionScore != null ? tpa.convictionScore : null,
    TPAPre_zhuangHoldRetentionPct: tpa.conviction && tpa.conviction.zhuang && tpa.conviction.zhuang.retention != null
      ? Number((tpa.conviction.zhuang.retention * 100).toFixed(1)) : null,
    TPAPre_zhuangCommitBnb: tpa.conviction && tpa.conviction.zhuang && tpa.conviction.zhuang.top3BuyBnbSum != null
      ? tpa.conviction.zhuang.top3BuyBnbSum : null,
    TPAPre_top1HoldFrac: tpa.conviction && tpa.conviction.zhuang && tpa.conviction.zhuang.top1HoldFrac != null
      ? tpa.conviction.zhuang.top1HoldFrac : null,
    TPAPre_retailHoldRetentionPct: tpa.conviction && tpa.conviction.retail && tpa.conviction.retail.retention != null
      ? Number((tpa.conviction.retail.retention * 100).toFixed(1)) : null,
    TPAPre_retailHolders: tpa.conviction && tpa.conviction.retail && tpa.conviction.retail.holderCount != null
      ? tpa.conviction.retail.holderCount : null,
    TPAPre_retailSellRatioPct: tpa.conviction && tpa.conviction.retail && tpa.conviction.retail.recentSellRatio != null
      ? Number((tpa.conviction.retail.recentSellRatio * 100).toFixed(1)) : null,
    TPAPre_walletHistoryScore: tpa.walletHistory && tpa.walletHistory.available === true ? tpa.walletHistory.score : null,
    TPAPre_walletHistoryTop3Score: tpa.walletHistory && tpa.walletHistory.available === true ? tpa.walletHistory.top3Score : null,
    TPAPre_walletHistoryHolders: tpa.walletHistory && tpa.walletHistory.available === true ? tpa.walletHistory.holdersWithHistory : null,
    // 旧快照的「已检测」旗标（signals 页 tpaFactors 块状态行消费；新快照只在 assessed
    // 时产出 → 恒 1=已评估，与旧语义「TPA 已产出结果」等价）
    TPAAnalyzed: 1,
  };
}

/**
 * 默认配置（实验级配置存 experiments.config JSONB 的 tpaGate 字段，与本默认值合并）。
 * 门线 lines 是唯一判定参数；其余为画像管线参数（旧 TPA 同名键迁移）。
 * 引擎无条件轻量构造（无 tpaGate 段=全默认；门激活由 pointType policy 决定，见 gate-layer）。
 */
const DEFAULT_CONFIG = {
  profileLookbackDays: 14,
  walletProfileCacheTtlMs: 600000, // 钱包画像缓存 TTL=10min（实时性优先：搞实时机制即求实时性）
  // top N 持仓者分析上限（按 net 持仓量降序取 top N）。
  maxHoldersToAnalyze: 20,
  // 门线：hit ⇔ tokenScore≤scoreThr ∨ 庄散比≤ratioThr（ratio=∞ 不 hit）。默认=旧 zhuangCondition 初值。
  lines: { ...DEFAULT_LINES },
  // 钱包评分→代币持仓评分（tokenScore 恒算）。⚠️ params 阈值单一真相源 = wallet-scorer.js
  //   DEFAULT_PARAMS；实验需覆盖时在 config.walletScore.params 显式传，浅合并覆盖对应键。
  walletScore: {
    enabled: false,
    strategy: 'v1', // 多策略 dispatch（src/services/wallet-scorer.js STRATEGIES）
    topN: 20, // breakdown 明细/子页面展示的 per-wallet 行数（不参与 totalScore）
    topNMode: 'all', // totalScore 用 'all'(全 holders,∈[0,5]) 还是 'top'(topN)
  },
  // GMGN 用户剔除 + 主导盘豁免（2026-10-11 用户裁定）：TPA 本意 = 防早期流动性来自习惯性作恶
  //   的庄家；GMGN 用户是第一大交易站的正常散户，非 TPA 判定对象。判定口径 = 本盘行为：本盘内经
  //   聚合路由买入 >0 的钱包（FA `_walletRoutedBuyBnb`，零画像库依赖）。top20 取集剔除 +
  //   GMGN 占比（净持仓量加权）≥ exemptPct 的主导盘豁免 = hit 强制 false（gmgnExempt=1）。
  //   缺省关 = 存量零变化。
  gmgnFilter: { enabled: false, exemptPct: 60 },
  // 2026-12-18 conviction-v1（庄强不强 / 散户持仓意愿）：替换旧 malicious 钱包分门判定；
  //   enabled=false 回退 legacy（score/ratio）；其余为指标构造参数（见 ./tpa-conviction.js）。
  conviction: DEFAULT_CONVICTION_CONFIG,
  // live 缓冲预载窗口：0=auto（离线体系已退役，auto 回退 liveTicksPreloadMaxMinutes）、
  //   >0=固定分钟、-1=关闭。运行期零 DB ticks 查询——启动一次性加载 + collector tick 增量补充。
  liveTicksPreloadMinutes: 0,
  liveTicksPreloadMaxMinutes: 1440,
  // live ticks 缓冲窗口裁剪：null=不裁（默认）；>0=保留窗小时数（建议 24），引擎 5min prune
  //   周期调 trimWalletTicksBuffer 生效。非法值（非正数/非有限）fail-fast 构造期暴露。
  liveTicksRetainHours: null,
};

/** 浅合并：exp 配置覆盖默认（walletScore/gmgnFilter 子对象浅合并）。 */
function mergeConfig(exp) {
  if (!exp || typeof exp !== 'object') return { ...DEFAULT_CONFIG };
  const merged = { ...DEFAULT_CONFIG, ...exp };
  if (exp.walletScore === null) {
    merged.walletScore = null; // 显式关闭评分
  } else if (exp.walletScore !== undefined) {
    merged.walletScore = {
      ...DEFAULT_CONFIG.walletScore,
      ...exp.walletScore,
      params: { ...DEFAULT_CONFIG.walletScore.params, ...(exp.walletScore.params || {}) },
    };
  }
  // GMGN 用户剔除 + 主导盘豁免：浅合并（enabled + exemptPct 整体覆盖）
  if (exp.gmgnFilter !== undefined) {
    merged.gmgnFilter = { ...DEFAULT_CONFIG.gmgnFilter, ...exp.gmgnFilter };
  }
  // conviction-v1：浅合并 + lines 子对象逐键合并
  if (exp.conviction === null) {
    merged.conviction = { ...DEFAULT_CONVICTION_CONFIG, enabled: false };
  } else if (exp.conviction !== undefined) {
    merged.conviction = {
      ...DEFAULT_CONVICTION_CONFIG,
      ...exp.conviction,
      lines: { ...DEFAULT_CONVICTION_CONFIG.lines, ...((exp.conviction && exp.conviction.lines) || {}) },
    };
  }
  return merged;
}

// ── 简易 logger（与 OnlineProfileBuilder 同范式）──
let _logger = null;
function log(level, msg, data) {
  const prefix = '[TpaGate]';
  if (_logger) {
    // data 未传时不传第二参——引擎 logger 的 (module, message) 分支会把显式
    // undefined 当 message 打成行尾 "undefined"（单参走简单分支才正确）
    if (data !== undefined) _logger[level](`${prefix} ${msg}`, data);
    else _logger[level](`${prefix} ${msg}`);
  } else {
    console.log(`${prefix} [${level}] ${msg}`, data || '');
  }
}

class TpaGateService {
  /**
   * @param {Object} [expConfig] 实验级配置（experiments.config.tpaGate），与 DEFAULT_CONFIG 浅合并
   * @param {Object} [deps]
   * @param {Object} [deps.logger]
   * @param {boolean} [deps.alignClassifiedAsOf] 回测对齐实盘分类可见时刻（防 look-ahead）
   */
  constructor(expConfig = {}, deps = {}) {
    const config = mergeConfig(expConfig);
    this._lines = resolveTpaLines(config);
    this._convictionConfig = resolveConvictionConfig(config.conviction); // 2026-12-18 conviction-v1 新语义配置
    this._profileLookbackDays = config.profileLookbackDays;
    this._cacheTtlMs = config.walletProfileCacheTtlMs;
    this._maxHolders = config.maxHoldersToAnalyze;

    // 钱包评分配置（tokenScore 恒算；enabled 历史遗留字段保留对齐 wallet-scorer）
    this._walletScore = config.walletScore;
    this._walletScoreEnabled = !!(config.walletScore && config.walletScore.enabled);
    this._walletScoreParams = this._walletScoreEnabled ? config.walletScore.params : null;

    // GMGN 用户剔除 + 主导盘豁免配置（2026-10-11 用户裁定）。disabled 存 null（falsy——
    //   判定/取集/豁免全链 `!!this._gmgnFilter` 短路 = 存量零变化）；enabled 判定显式
    //   `=== true`（脏值保守关）；exemptPct 数值校验 0-100 fail-fast（构造期暴露配置错误）。
    this._gmgnFilter = null;
    if (config.gmgnFilter && config.gmgnFilter.enabled === true) {
      const pct = Number(config.gmgnFilter.exemptPct);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        throw new Error(`[TpaGate] tpaGate.gmgnFilter.exemptPct 非法（=${config.gmgnFilter.exemptPct}，须 0-100）`);
      }
      this._gmgnFilter = { enabled: true, exemptPct: pct };
    }

    this._walletProfileCache = new Map(); // cacheKey=address → { ts(asOfTime), profile }，TTL=walletProfileCacheTtlMs(10min)
    this._tokenProfileCache = new Map(); // token → { category, flashCrashPeriod, firstTickTime } | null（token_profiles 表；分类属性稳定，缓存不过期）
    this._walletTicksPreloaded = null; // Map<wallet(sender||trader),tick[]>|null：回测 setWalletTicksIndex（本实验全量 ticks）一次填充 / 实时引擎 initWalletTicksBuffer 空表起步 + preloadRecentWalletTicks 预载 + collector tick 逐笔累积；web 保持 null → 走 DB 分支。
    this._tokenTicksPreloaded = null; // Map<token_address,tick[]>|null：conviction-v1 庄散意愿评估用（与钱包索引同源、同步建/灌/裁）
    this._liveTicksBufferStartMs = null; // live 缓冲覆盖起点（initWalletTicksBuffer 置启动时刻，preloadRecentWalletTicks 向前扩）。null=非 live 缓冲路径（回测/web）→ 缺口计数不生效
    this._liveTicksPreloadMinutes = config.liveTicksPreloadMinutes != null ? Number(config.liveTicksPreloadMinutes) : 0; // 0=auto（回退上限）/-1=off/>0=固定分钟
    this._liveTicksPreloadMaxMinutes = config.liveTicksPreloadMaxMinutes != null ? Number(config.liveTicksPreloadMaxMinutes) : 1440;
    // live ticks 缓冲窗口裁剪（旧批次 3b 长跑内存防线）：null=不裁（默认）；>0=保留窗小时数。
    this._liveTicksRetainHours = config.liveTicksRetainHours != null ? Number(config.liveTicksRetainHours) : null;
    if (this._liveTicksRetainHours != null && (!Number.isFinite(this._liveTicksRetainHours) || this._liveTicksRetainHours <= 0)) {
      throw new Error(`[TpaGate] tpaGate.liveTicksRetainHours 非法（=${config.liveTicksRetainHours}，须正数小时或 null 不裁）`);
    }
    this._liveTicksTrimmedRows = 0; // 累计裁掉行数（观察计数）
    this._fetchTicksPreBufferN = 0; // 缓冲窗口缺口计数（fail-loud 暴露，不静默吞）

    _logger = deps.logger || null;

    // ★对齐实盘消除 look-ahead（仅回测 BacktestEngine 传 deps.alignClassifiedAsOf=true）：bad_action
    //   只用 asOf 时已分类的 token（category_visible_at≤asOf），事后分类视为 null →
    //   buildProfileFromTicks bad_action 循环 continue，与实盘同口径。实盘 asOf=now、web 默认 false → 零影响。
    this._alignClassifiedAsOf = !!deps.alignClassifiedAsOf;
  }

  /**
   * 注入本实验 historical ticks，预建 wallet(sender||trader)→ticks 索引（仅回测 BacktestEngine）。
   * 之后 _fetchWalletTicksBatch 读索引零 DB round-trip。⚠️注入后 DB 分支不可达（单测 FAKE_CLIENT 反证）。
   * 口径注记：注入 = BacktestEngine._loadWssTicks 的实验口径（platform 过滤后）；
   *   DB 直查路径（live/web）天然跨平台（钱包画像跨平台全局）。★须注入过滤前的原始全量
   *   （token 集合全集），勿再窄化——漏 tick 会丢 bad 计数。
   * ★行形状契约：本服务按 `t.block_time` 取时间（_fetchWalletTicksBatch 的 as-of 截窗 + buildProfileFromTicks
   *   的 age / 砸盘段判定）——缺 block_time 的行 `new Date(undefined)`=NaN、比较恒 false，被**静默过滤**
   *   （钱包画像恒空）。T266 事故（2026-11-30）：回放 tick 对象只带 timestamp，T264 起的全部回测 TPA 臂画像残缺；
   *   引擎侧修复 = BacktestEngine.ensureTicksBlockTime（注入前按 timestamp 就地补 block_time）。
   *   本方法只对缺字段的行告警计数，不改写。
   * @param {Array<Object>} ticks 本实验全量 ticks（按 block_time 序）
   * @returns {number} 索引内钱包数（wallet 口径，二期 2026-10-10）
   */
  setWalletTicksIndex(ticks) {
    if (!Array.isArray(ticks) || !ticks.length) {
      this._walletTicksPreloaded = null;
      this._tokenTicksPreloaded = null;
      return 0;
    }
    const idx = new Map();
    const tidx = new Map();
    let noBlockTime = 0;
    for (const t of ticks) {
      if (t.block_time == null) noBlockTime++;
      if (t.token_address) {
        let tarr = tidx.get(t.token_address);
        if (!tarr) { tarr = []; tidx.set(t.token_address, tarr); }
        tarr.push(t);
      }
      const w = t.sender_address || t.trader_address; // wallet 口径（与 FA/画像库同批切）
      if (!w) continue;
      let arr = idx.get(w);
      if (!arr) { arr = []; idx.set(w, arr); }
      arr.push(t);
    }
    if (noBlockTime > 0) {
      log('warn', `setWalletTicksIndex: ${noBlockTime}/${ticks.length} 行 tick 缺 block_time——这些行会被钱包画像的 as-of 截窗全部过滤（T266 事故形状；回测引擎须先 ensureTicksBlockTime）`);
    }
    this._walletTicksPreloaded = idx;
    this._tokenTicksPreloaded = tidx;
    if (process.env.DBG_WALLET) {
      const _a = idx.get(process.env.DBG_WALLET);
      console.error(`[DBG_SETHIST] ${process.env.DBG_WALLET.slice(0, 10)} injected=${_a ? _a.length : 0} ticks / ${idx.size} wallets`);
    }
    return idx.size;
  }

  /**
   * 实时引擎（virtual/live 同一引擎类）：初始化内存 ticks 缓冲。
   * 启动后 collector 每笔落表 tick 经 _onTickBuffered 回调累积到此，_fetchWalletTicksBatch
   * 命中内存零 DB round-trip。
   * 口径=回测 setWalletTicksIndex（wallet→ticks[]，二期 sender||trader），区别：回测一次灌本实验
   * 全量（platform 过滤后），实时逐笔累积 [启动,now] 全平台 + preloadRecentWalletTicks 向前补重启前窗口。
   * 回测走 setWalletTicksIndex 不调本方法；web 不调 → _walletTicksPreloaded 保持 null 走 DB。
   */
  initWalletTicksBuffer() {
    this._walletTicksPreloaded = new Map();
    this._tokenTicksPreloaded = new Map();
    this._liveTicksBufferStartMs = Date.now();
  }

  /**
   * 实时引擎：累积一笔 collector tick 到内存索引。由引擎经 collector._onTickBuffered 回调逐笔
   * 调用（同步 Map push，µs 级不阻塞 WSS 解析）。
   * ⚠️累积源=collector _tickBuffer 落表行（bnb_amount 原始 BNB 值，含 < minTickBnb 尘 tick），
   *   非 FA processTick tick（后者经尘 tick 门过滤）——离线画像/DB 直查路径口径=全量落表行，
   *   用 FA tick 会让缓冲与两者口径漂移（尘 tick 计数丢失）。分组键 = sender||trader（二期
   *   2026-10-10 与 FA/画像库同批切——GMGN 路由行按真实买家 EOA 归户）。
   */
  ingestWalletTick(tick) {
    if (!this._walletTicksPreloaded) return;
    if (tick && tick.token_address) {
      if (!this._tokenTicksPreloaded) this._tokenTicksPreloaded = new Map();
      let tarr = this._tokenTicksPreloaded.get(tick.token_address);
      if (!tarr) { tarr = []; this._tokenTicksPreloaded.set(tick.token_address, tarr); }
      tarr.push(tick);
    }
    const w = tick?.sender_address || tick?.trader_address;
    if (!w) return;
    let arr = this._walletTicksPreloaded.get(w);
    if (!arr) { arr = []; this._walletTicksPreloaded.set(w, arr); }
    arr.push(tick);
  }

  /**
   * 实时引擎：live ticks 缓冲窗口裁剪（默认 null 不裁）。
   * 长跑实验 _walletTicksPreloaded 无界增长——liveTicksRetainHours 显式配置时由引擎
   * 5min prune 周期调用，删各钱包数组中 block_time 早于 [now - retainHours] 的行
   * （filter 重建，乱序晚到旧行一并清理）；删空的钱包条目从 Map 移除（与
   * _fetchWalletTicksBatch「仅非空 set」的读取口径一致）。★同步推进
   * _liveTicksBufferStartMs 至裁剪线：不推进=后续 since 早于旧起点的请求不再触发
   * 缺口计数（_fetchTicksPreBufferN）=裁剪造成的缺口被掩盖。miss 请求走既有缺口
   * 计数分支 fail-loud（不回退 DB——被裁窗口的画像按缺口如实降级）。
   * 回测/网页路径天然 inert：_liveTicksBufferStartMs===null 早返（setWalletTicksIndex
   * 注入的实验全量索引绝不能裁）。
   * @param {number} [nowMs] 当前时刻（默认 Date.now；collector/实时组件，非 FA 回测路径）
   * @returns {{rows:number,wallets:number}|null} null=未生效（未配置/非 live 缓冲路径/裁剪线未过起点）
   */
  trimWalletTicksBuffer(nowMs = Date.now()) {
    if (this._liveTicksRetainHours == null) return null;
    if (this._walletTicksPreloaded == null || this._liveTicksBufferStartMs == null) return null;
    const cutoffMs = nowMs - this._liveTicksRetainHours * 3600000;
    if (cutoffMs <= this._liveTicksBufferStartMs) return { rows: 0, wallets: 0 }; // 裁剪线未过覆盖起点（buffer 内无更老行）
    let removedRows = 0, removedWallets = 0;
    const tsOf = (t) => {
      if (t == null) return NaN;
      if (typeof t.timestamp === 'number' && Number.isFinite(t.timestamp)) return t.timestamp;
      return new Date(t.block_time).getTime();
    };
    for (const [w, arr] of this._walletTicksPreloaded) {
      const kept = arr.filter(t => tsOf(t) >= cutoffMs);
      const removed = arr.length - kept.length;
      if (removed === 0) continue; // 零裁剪：保留原数组引用（ingest 进行中的 push 目标不变）
      removedRows += removed;
      if (kept.length) this._walletTicksPreloaded.set(w, kept);
      else { this._walletTicksPreloaded.delete(w); removedWallets++; }
    }
    // token 索引（conviction-v1 用）同窗裁剪：与钱包索引同源同步
    if (this._tokenTicksPreloaded) {
      for (const [tok, arr] of this._tokenTicksPreloaded) {
        const kept = arr.filter(t => tsOf(t) >= cutoffMs);
        if (kept.length === arr.length) continue;
        if (kept.length) this._tokenTicksPreloaded.set(tok, kept);
        else this._tokenTicksPreloaded.delete(tok);
      }
    }
    // ★起点推进到裁剪线（max 单调：preload 向前扩的窗口不因空裁剪回拨）
    this._liveTicksBufferStartMs = Math.max(this._liveTicksBufferStartMs, cutoffMs);
    this._liveTicksTrimmedRows += removedRows;
    if (removedRows > 0 || removedWallets > 0) {
      log('info', `trimWalletTicksBuffer: 删 ${removedRows} 行 / 清 ${removedWallets} 空钱包，缓冲起点推进至 ${new Date(cutoffMs).toISOString()}（累计删 ${this._liveTicksTrimmedRows} 行）`);
    }
    return { rows: removedRows, wallets: removedWallets };
  }

  /**
   * 实时引擎：启动预载近期 DB ticks 到内存缓冲（重启连续性：无此预载时跨重启存活 token 的
   * holder 增量 / miss 钱包历史全丢——内存缓冲只盖 [启动,now]）。
   * 设计原则：运行期零 DB ticks 查询——启动一次性加载 + collector tick 增量补充，画像构建只读内存。
   * 窗口：liveTicksPreloadMinutes>0=固定分钟；0=auto——离线体系已退役（无 data_through 参考），
   *   auto 回退 liveTicksPreloadMaxMinutes（与旧「offline 未预载」回退路径同款）。
   * 扫描方式：主键 id 倒序游标分页（id 与写入时序单调，走 PK 索引比按 block_time 过滤扫全表快
   *   一个量级）；全表扫无 platform 过滤——钱包画像跨平台全局，与 DB 直查路径同口径。
   * COLS 与 _fetchWalletTicksBatch DB 路径逐字一致（BSC：bnb_amount/block_number）。
   * @param {Object} supabase 引擎持有的 supabase client
   * @returns {Promise<{rows:number,pages:number,ms:number,sinceIso:string}|null>} null=已关闭(-1)
   */
  async preloadRecentWalletTicks(supabase) {
    if (this._liveTicksPreloadMinutes < 0) return null;
    if (!this._walletTicksPreloaded) throw new Error('preloadRecentWalletTicks: 缓冲未初始化（须先 initWalletTicksBuffer）');
    if (!supabase) throw new Error('preloadRecentWalletTicks: supabase client 未传入');
    const t0 = Date.now();
    const nowMs = Date.now();
    let sinceMs;
    if (this._liveTicksPreloadMinutes > 0) {
      sinceMs = nowMs - this._liveTicksPreloadMinutes * 60000;
    } else {
      // auto：离线体系已退役，无 max(data_through) 参考 → 回退窗口上限（旧行为同款回退）
      sinceMs = nowMs - this._liveTicksPreloadMaxMinutes * 60000;
    }
    const floorMs = nowMs - this._liveTicksPreloadMaxMinutes * 60000;
    if (sinceMs < floorMs) sinceMs = floorMs;
    const sinceIso = new Date(sinceMs).toISOString();
    const COLS = 'id,trader_address,sender_address,token_address,bnb_amount,price_usd,trade_type,block_time,block_number';
    const rows = [];
    let lastId = null;
    let pages = 0;
    const MAX_PAGES = 4000; // 护栏：4000 页 × 1000 = 400 万行；触顶如实收缩+warn
    {
      const { data, error } = await supabase.from('wss_price_ticks').select('id').order('id', { ascending: false }).limit(1);
      if (error) throw error;
      if (!data || !data.length) return { rows: 0, pages: 0, ms: Date.now() - t0, sinceIso };
      lastId = data[0].id;
    }
    let oldestCoveredMs = nowMs;
    while (pages < MAX_PAGES) {
      const { data, error } = await supabase.from('wss_price_ticks').select(COLS)
        .lt('id', lastId).order('id', { ascending: false }).limit(1000);
      if (error) throw error;
      if (!data || data.length === 0) break;
      pages++;
      lastId = data[data.length - 1].id;
      let pageOldest = Infinity;
      for (const r of data) {
        const bt = new Date(r.block_time).getTime();
        if (bt < pageOldest) pageOldest = bt;
        if (bt >= sinceMs) rows.push(r);
      }
      if (pageOldest !== Infinity && pageOldest < oldestCoveredMs) oldestCoveredMs = pageOldest;
      if (pageOldest < sinceMs) break; // 本页已越过窗口起点 → 覆盖完毕
    }
    if (pages >= MAX_PAGES) {
      log('warn', `preloadRecentWalletTicks: 触顶 MAX_PAGES=${MAX_PAGES}，窗口收缩到实际覆盖 ${new Date(oldestCoveredMs).toISOString()}（如实记录不静默）`);
      sinceMs = oldestCoveredMs;
    }
    // block_time 升序灌入（保持 per-wallet 数组时序；引擎侧调用时序保证预载先于 collector.start，无 live tick 交错）
    rows.sort((a, b) => new Date(a.block_time).getTime() - new Date(b.block_time).getTime());
    for (const r of rows) this.ingestWalletTick(r);
    this._liveTicksBufferStartMs = Math.min(this._liveTicksBufferStartMs, sinceMs);
    const ms = Date.now() - t0;
    log('info', `preloadRecentWalletTicks: ${rows.length} 行 / ${pages} 页 / ${(ms / 1000).toFixed(1)}s（窗口自 ${new Date(sinceMs).toISOString()}）`);
    return { rows: rows.length, pages, ms, sinceIso: new Date(sinceMs).toISOString() };
  }

  /**
   * 批量预加载 token profile 塞满 _tokenProfileCache（两条路径共用）：
   * - 回测：BacktestEngine 加载管线在 setWalletTicksIndex 后调一次（本实验全部 token 一次预载 →
   *   之后 _fetchTokenProfiles 全 cache 命中零 DB）。回测数据冻结，token 分类客观稳定（缓存不过期）。
   * - live 预热：启动序列 preloadRecentWalletTicks 后调 prewarmTokenProfiles。
   * .has() 过滤已缓存 token（幂等）。
   * @param {string[]} tokenAddrs unique token_address 数组
   * @param {object} supabase
   * @returns {Promise<number>} 预加载后 _tokenProfileCache 内 token 数
   */
  async preloadTokenProfiles(tokenAddrs, supabase) {
    if (!Array.isArray(tokenAddrs) || !tokenAddrs.length) return this._tokenProfileCache.size;
    const missing = tokenAddrs.filter(a => !this._tokenProfileCache.has(a));
    if (!missing.length) return this._tokenProfileCache.size;
    const t0 = Date.now();
    // 并发预载：chunk=100（防 .in() URL 超长静默吞错）× 8 worker 池（每 token 只进一个 chunk → Map.set 无竞争）。
    //   单批失败 warn 后不写 cache（该批 token 运行期仍可按需重查；宁慢，勿把 token 永久卡成 null）。
    const chunks = [];
    for (let i = 0; i < missing.length; i += 100) chunks.push(missing.slice(i, i + 100));
    let next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        const batch = chunks[next++];
        const resolved = await this._queryTokenProfileChunk(batch, supabase);
        if (resolved === null) continue; // 查询失败：不写 cache（该批 token 留待运行期按需查）
        for (const a of batch) this._tokenProfileCache.set(a, this._normalizeTokenProfile(resolved.get(a) || null)); // miss 写 null 防重查
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, chunks.length) }, worker));
    log('info', `preloadTokenProfiles: ${missing.length} token（${chunks.length} 批）/ ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return this._tokenProfileCache.size;
  }

  /**
   * live 预热：从 _walletTicksPreloaded 收集 distinct token_address → preloadTokenProfiles 一次预载
   * （消除信号时刻 _fetchTokenProfiles 冷 token 串行 DB 往返；启动序列 await 调用）。
   * 窗口后全新 token 运行期按需冷查（分类行轻量，非 tick 流）。
   * @param {object} supabase
   * @returns {Promise<{tokens:number,cached:number,ms:number}|null>} null=缓冲未初始化/无 token
   */
  async prewarmTokenProfiles(supabase) {
    if (!this._walletTicksPreloaded || this._walletTicksPreloaded.size === 0) return null;
    const tokens = new Set();
    for (const ticks of this._walletTicksPreloaded.values()) {
      for (const t of ticks) tokens.add(t.token_address);
    }
    if (!tokens.size) return null;
    const t0 = Date.now();
    const cached = await this.preloadTokenProfiles([...tokens], supabase);
    return { tokens: tokens.size, cached, ms: Date.now() - t0 };
  }

  // ── 门段评估（统一门层惰性调用：FP 有效通过后、活跃度门之前）──

  /**
   * 信号触发时刻 as-of 实时评估：top20 持仓者 as-of 画像 → 评分/庄散聚合 → 纯函数判定核。
   * 绝不 throw（异常 → {status:'fail'} fail-open）；无净持仓者 → {status:'insufficient_data'}。
   * @param {Object} p
   * @param {string} p.tokenAddress
   * @param {Object} p.faState FactorAggregator token state（_walletNetTokens/_walletRoutedBuyBnb/creatorAddress/totalSupply/…）
   * @param {number} p.asOfMs as-of 毫秒时间戳（信号触发时刻；实时=Date.now，回测=虚拟时钟）
   * @returns {Promise<Object>} evaluateTpaGate 门段原文 | {status:'insufficient_data'|'fail', …}
   */
  async evaluate({ tokenAddress, faState, asOfMs }) {
    const t0 = Date.now();
    // asOfMs=评估时刻：回测=信号虚拟锚（调用方传）；null/非法（实时）=墙钟。
    // service 壳层允许 Date.now（纯函数核 evaluateTpaGate 禁）。
    const asOf = Number.isFinite(asOfMs) && asOfMs > 0 ? asOfMs : Date.now();
    try {
      // 1-4. holders top N → as-of 画像 → 评分/庄散聚合（共享管线）。
      const topHolders = this._collectTopHolders(faState);
      if (!topHolders.length) {
        return { status: 'insufficient_data', reason: 'no_positive_holders', lines: this._lines, durationMs: Date.now() - t0 };
      }
      const metrics = await this._computeHolderMetrics(topHolders, faState, asOf);
      const { walletProfiles, walletScoreSummary, zhuangRetail, zhuangRetailRatio, walletHoldingPct } = metrics;

      // 5. GMGN 主导盘豁免（2026-10-11 用户裁定）：前期参与者基本都是 GMGN 用户（占比 ≥ exemptPct，
      //    净持仓量加权）时 TPA 分数不参考——hit 强制 false（tokenScore 照常计算仅审计）。
      //    统一判据 = 占比达标即豁免；disabled（_gmgnFilter=null）恒不触发。
      let gmgnUserPct = null;
      if (this._gmgnFilter) gmgnUserPct = this._gmgnShareStats(faState)?.gmgnUserPct ?? null;
      const gmgnExempt = !!(this._gmgnFilter && gmgnUserPct != null && gmgnUserPct >= this._gmgnFilter.exemptPct);

      // 6. top5 摘要（metadata 防膨胀：只落前 5 持仓者）
      const topHoldersSummary = walletProfiles.slice(0, 5).map(p => ({
        address: p.address ?? null,
        netTokens: p.netTokens ?? null,
        floatPct: p.floatPct != null ? p.floatPct : null,
        score: p.score != null ? p.score : null,
        className: p.className ?? null,
        isCreator: !!p.isCreator,
      }));

      // 6b. conviction-v1（2026-12-18 新语义）：as-of 当前代币持仓者行为 → 庄强度 / 散户持仓意愿。
      //     数据 = _tokenTicksPreloaded（与钱包索引同源）；缺 token 索引/无 ticks → available:false
      //     → 判定核 fail-open 不 hit（与旧 insufficient/fail 同向）。
      let conviction;
      try {
        const tokTicks = this._tokenTicksPreloaded ? this._tokenTicksPreloaded.get(tokenAddress) : null;
        if (!tokTicks || !tokTicks.length) {
          conviction = { model: TPA_CONVICTION_MODEL, available: false, reason: 'no_token_ticks' };
        } else {
          conviction = computeConviction({
            tokenTicks: tokTicks,
            netTokens: faState._walletNetTokens,
            asOfMs: asOf,
            config: this._convictionConfig,
          });
        }
      } catch (e) {
        conviction = { model: TPA_CONVICTION_MODEL, available: false, reason: `conviction_error:${String(e && e.message || e)}` };
      }

      // 6c. 钱包历史最高涨幅分（2026-12-18 用户思路；观察字段，不进 hit）：
      //     top20 净持仓者逐个用 _walletTicksPreloaded 历史买入 → _tokenTicksPreloaded 最高价
      //     → log2(multiple)，流水盘三类类别（_tokenProfileCache）剔除，当前代币不计；净持仓加权。
      let walletHistory;
      try {
        const whCfg = this._convictionConfig.walletHistory;
        if (!whCfg || whCfg.enabled === false || !this._walletTicksPreloaded || !this._tokenTicksPreloaded) {
          walletHistory = { available: false, reason: 'disabled_or_no_index', score: null };
        } else {
          const allH = [];
          for (const [addr, netRaw] of (faState._walletNetTokens || new Map())) {
            const net = Number(netRaw);
            if (Number.isFinite(net) && net > 0) allH.push({ address: addr, net });
          }
          allH.sort((a, b) => b.net - a.net);
          const topH = allH.slice(0, this._maxHolders);
          const items = [];
          for (const h of topH) {
            const wTicks = this._walletTicksPreloaded.get(h.address);
            let q;
            if (!wTicks || !wTicks.length) {
              q = { score: 0, counted: 0 };
            } else {
              q = computeWalletHistoryQuality({
                walletTicks: wTicks,
                getTokenTicks: (tok) => this._tokenTicksPreloaded.get(tok),
                getTokenCategory: (tok) => {
                  const tp = this._tokenProfileCache.get(tok);
                  return tp && tp.category ? tp.category : null;
                },
                asOfMs: asOf,
                currentTokenAddress: tokenAddress,
                config: { walletHistory: whCfg },
              });
            }
            items.push({ netTokens: h.net, score: q.score, counted: q.counted });
          }
          const aggW = aggregateWalletHistoryQuality(items);
          walletHistory = { available: true, score: aggW.score, top3Score: aggW.top3Score, holderCount: aggW.holderCount, holdersWithHistory: aggW.holdersWithHistory };
        }
      } catch (e) {
        walletHistory = { available: false, reason: `wallet_history_error:${String(e && e.message || e)}`, score: null };
      }

      const ratioInfinite = !Number.isFinite(zhuangRetailRatio);
      return evaluateTpaGate({
        lines: this._lines,
        score: walletScoreSummary?.totalScore ?? null,
        ratio: ratioInfinite ? null : zhuangRetailRatio,
        ratioInfinite,
        zhuang: zhuangRetail,
        walletHoldingPct,
        gmgnUserPct,
        gmgnExempt,
        holdersAnalyzed: walletProfiles.length,
        topHoldersSummary,
        durationMs: Date.now() - t0,
        asOfMs: asOf,
        conviction,
        convictionLines: this._convictionConfig.lines,
        convictionEnabled: this._convictionConfig.enabled,
        walletHistory,
      });
    } catch (err) {
      return { status: 'fail', reason: String(err?.message || err), lines: this._lines, durationMs: Date.now() - t0 };
    }
  }

  // ── 共享 holder 指标管线 ──

  /** 步骤1：holders（net>0）按持仓量降序取 top N（maxHoldersToAnalyze，默认 20）。
   *  wallet 口径（二期）：GMGN 路由行拆散成真实买家 EOA——trader 口径下 top20 被路由合并像
   *  独占，散户画像全部缺席，tokenScore/庄散比失真。
   *  gmgnFilter 开启（2026-10-11 用户裁定）时剔除 GMGN 用户：TPA 本意是防习惯性作恶庄家，
   *  GMGN 用户（本盘经聚合路由买入 >0）是第一大交易站的正常散户，非 TPA 判定对象——
   *  下游评分/庄散比/floatPct 全链自动纯化（_computeHolderMetrics 共享管线）。 */
  _collectTopHolders(faState) {
    const holders = [];
    if (faState._walletNetTokens) {
      for (const [addr, net] of faState._walletNetTokens) {
        if (net > 0 && !this._isGmgnUser(faState, addr)) holders.push({ address: addr, net });
      }
    }
    holders.sort((a, b) => b.net - a.net);
    return holders.slice(0, this._maxHolders);
  }

  /** GMGN 用户判定（本盘行为口径，2026-10-11 用户裁定）：本盘内经聚合路由买入 >0 的钱包。
   *  disabled（_gmgnFilter=null）或 routed map 缺失恒 false = 全保留（存量零变化）。
   *  sender NULL 回退行 walletAddr=trader=路由地址 → 路由地址自身的残留合并像天然命中剔除。 */
  _isGmgnUser(faState, addr) {
    if (!this._gmgnFilter || !addr || !faState._walletRoutedBuyBnb) return false;
    return (faState._walletRoutedBuyBnb.get(addr) || 0) > 0;
  }

  /** GMGN 用户占比（净持仓量加权）+ 非 GMGN 净持仓者计数：Σ(GMGN 用户 net>0)/Σ(net>0)×100。
   *  量加权非钱包计数（大户 10 BNB 与尘埃 0.01 BNB 不同权）；posTotal=0（全员清仓）→ 0。
   *  双 map 缺一 → null（判定证据不足：不豁免）。 */
  _gmgnShareStats(faState) {
    if (!faState._walletNetTokens || !faState._walletRoutedBuyBnb) return null;
    let posTotal = 0, gmgnPos = 0, nonGmgnCount = 0;
    for (const [addr, net] of faState._walletNetTokens) {
      if (net <= 0) continue;
      posTotal += net;
      if ((faState._walletRoutedBuyBnb.get(addr) || 0) > 0) gmgnPos += net;
      else nonGmgnCount++;
    }
    return {
      nonGmgnCount,
      gmgnUserPct: posTotal > 0 ? Number(((gmgnPos / posTotal) * 100).toFixed(2)) : 0,
    };
  }

  /**
   * 步骤2-4：per-holder as-of 画像（批量）→ floatPct/isCreator 打标 → 钱包评分 + 庄散聚合。
   * 输出无前缀标量；_computeWalletScores 消费 holdingFactors.TPAPre_walletHoldingPct
   * （scorer 公共接口键映射的历史口径，shim 仅本地使用）。
   */
  async _computeHolderMetrics(topHolders, faState, asOfTime) {
    // 2. per-holder as-of 画像（批量：内存缓冲/索引截窗；web 无索引走 DB 分支）
    const walletProfiles = await this._computeWalletProfilesBatch(topHolders, asOfTime);

    // 3. floatTotal（Σ topHolders netTokens，供 floatPct 归一化口径一致）+ holding 因子（仅 walletHoldingPct）。
    const floatTotal = this._computeFloatStats(topHolders);
    const holdingFactors = this._buildHoldingFactors(faState);
    const walletHoldingPct = holdingFactors.TPAPre_walletHoldingPct;

    // 补 floatPct（集中度惩罚用）+ isCreator（classifyHolder creator 豁免 sniper：发币者持仓
    // 集中抛售是控盘行为。⚠️flap creator=工厂共享地址 → isCreator 事实失效，真实操纵者不获豁免=更严方向）。
    const _creatorAddr = faState.creatorAddress || null;
    for (const p of walletProfiles) {
      p.floatPct = floatTotal > 0 ? Number(((p.netTokens / floatTotal) * 100).toFixed(2)) : 0;
      p.isCreator = !!(_creatorAddr && p.address && p.address === _creatorAddr);
    }

    // 4. 钱包评分(token 总分) + 庄散聚合（tokenScore/zhuangRetailRatio 是门判定的唯二操作数）。
    //    scoreTokenFromHolders 已将 per-holder score 写回 walletProfiles；computeZhuangRetail 依赖之。
    const walletScoreSummary = this._computeWalletScores(walletProfiles, holdingFactors);
    const zhuangRetailAgg = computeZhuangRetail(walletProfiles);
    const zhuangRetailRatioVal = computeZhuangRetailRatio(zhuangRetailAgg);
    return { walletProfiles, floatTotal, walletHoldingPct, walletScoreSummary, zhuangRetail: zhuangRetailAgg, zhuangRetailRatio: zhuangRetailRatioVal };
  }

  // ── per-holder as-of 画像 ──

  /**
   * 算某钱包截至 asOf 的画像（带 (wallet) TTL 缓存）。web 单 holder 路径（analyzeWallet）用。
   * @returns {Promise<Object>} { address, rawTotal, tokenCount, buckets, ..., source }
   */
  async _computeWalletProfile(address, asOfTime, opts = {}) {
    const cacheKey = address; // TTL(10min) 已保证时效，无需 asOfDay 分桶
    const cached = this._walletProfileCache.get(cacheKey);
    if (cached && (asOfTime - cached.ts) < this._cacheTtlMs) {
      return { ...cached.profile, address };
    }

    const profile = await this._fetchAndBuildProfile(address, asOfTime, opts);

    this._walletProfileCache.set(cacheKey, { ts: asOfTime, profile });
    // 缓存无界增长保护：粗 cap（web 单请求 holder 有限）
    if (this._walletProfileCache.size > 200000) {
      this._walletProfileCache.clear();
    }
    return { ...profile, address };
  }

  /**
   * 算某钱包截止 asOf 的画像（单一全实时路径）：
   *   fetch [asOf-lookback, asOf] 全量 → buildProfileFromTicks。
   * ⚠️画像收口：不读 wallets.category/tags/clusters，bad_action 口径单一源 = buildProfileFromTicks。
   * collectBreakdown（trader 详情页展示）：离线栏随离线体系退役恒 null，全量实时在 inc 栏。
   */
  async _fetchAndBuildProfile(address, asOfTime, opts = {}) {
    const supabase = this._getClient();
    const asOfIso = new Date(asOfTime).toISOString();
    const lookbackIso = new Date(asOfTime - this._profileLookbackDays * 86400000).toISOString();
    const ticks = await this._fetchWalletTicks(supabase, address, lookbackIso, asOfIso);
    const built = await this._buildProfileFromTicks(ticks, supabase, asOfTime);
    const profile = this._packProfile(built, { source: 'realtime' });
    const breakdown = opts.collectBreakdown ? { offline: null, inc: built } : null;
    if (breakdown) return { profile, breakdown };
    return profile;
  }

  /**
   * 打包 profile（builder 产出 + 运行时来源）→ 内存标准对象（喂 scorer / 落表）。
   * ★isSniper 不作为字段：使用点从 tokenCount >= HIGH_FREQ_THRESHOLD(200) 现算。
   * ⚠️画像收口后不含 tags/category/clusterIds；badAction 单一源 = buildProfileFromTicks。
   * @param {Object} built buildProfileFromTicks 产出（统计量；无 perToken）
   * @param {Object} [runtime] { source }
   */
  _packProfile(built, runtime = {}) {
    const tokenCount = built.tokenCount ?? built.rawTotal ?? 0;
    const isHighFreq = tokenCount >= HIGH_FREQ_THRESHOLD; // ★isSniper 使用点（>=200 现算）
    return {
      rawTotal: built.rawTotal ?? tokenCount,
      tokenCount,                                      // distinct token 数（isSniper/新钱包判定源；rawTotal 同值兼容历史）
      buckets: isHighFreq ? null : (built.buckets ?? null),   // 高频钱包不算桶（避免与 dust/lowAll 桶双重计数）
      dustRatio: isHighFreq ? 0 : (built.dustRatio ?? 0),
      lowRatio: isHighFreq ? 0 : (built.lowRatio ?? 0),
      lowTinyRatio: isHighFreq ? 0 : (built.lowTinyRatio ?? 0),
      badAction: !!built.badAction,
      // 钱包评分 raw 统计量（BNB 浮点，scorer 直读无转换）
      totalBnb: built.totalBnb ?? 0,
      tickCount: built.tickCount ?? 0,
      aggregatedTradeCount: built.aggregatedTradeCount ?? null, // ★连续同向聚合后意图数（avg 分母；展示用，scorer 不读）
      avgBnb: built.avgBnb ?? 0,
      buyCount: built.buyCount ?? 0,
      sellCount: built.sellCount ?? 0,
      largeTradeCount: built.largeTradeCount ?? 0,
      effectiveTradeCount: built.effectiveTradeCount ?? 0,
      // ★Tier2 暴力block集中抛售（wallet-scorer multiplier 衰减用）
      tier2CrashBlockSellCount: built.tier2CrashBlockSellCount ?? 0,
      tier2Ratio: built.tier2Ratio ?? null, // null=effectiveTradeCount=0 低频钱包无分母（count 必=0 不触发衰减）
      badCount14d: built.badCount14d ?? 0,
      badRatio: built.badRatio ?? 0,
      earlyLargeBuyCount: built.earlyLargeBuyCount ?? 0,
      crashLargeSellCount: built.crashLargeSellCount ?? 0,
      badBuyCount: built.badBuyCount ?? 0,
      badSellCount: built.badSellCount ?? 0,
      badBuyRatio: built.badBuyRatio ?? 0,
      badSellRatio: built.badSellRatio ?? 0,
      // 持仓时间（per-token 大额 FIFO 配对；null=无已平仓较大额 token 口径失效）
      avgHoldSeconds: built.avgHoldSeconds ?? 0,
      medianHoldSeconds: built.medianHoldSeconds ?? null,
      firstSeenMs: built.firstSeenMs ?? null,
      source: runtime.source || null,                  // 现行恒 'realtime'（展示/诊断）
      dataThroughMs: null,                             // 离线 profile 截止时间（离线体系退役恒 null）
    };
  }

  /**
   * id 分页取钱包 ticks（PostgREST cap 1000，须 id 游标分页）。web 单 holder 路径用
   * （引擎路径走 _fetchWalletTicksBatch 内存分支）。
   * 只取算画像所需列（bnb_amount BNB 浮点 + block_number Tier2 用）。跨平台全局：无 platform 过滤
   *   （钱包画像是地址属性）。
   * 钱包口径过滤（二期 2026-10-10）：sender 非空行按 sender 归、旧行（sender NULL）按 trader 归——
   *   PostgREST 无 COALESCE，用 .or(and(sender.is.null,trader.eq.X),sender.eq.X) 表达，语义与
   *   FA `sender||trader` 单点一致。
   * @param {string} sinceIso 起始 block_time（asOf-lookback）
   * @param {string} asOfIso 截止 block_time（exclusive，防泄漏）
   * @returns {Promise<Array>} ticks
   */
  async _fetchWalletTicks(supabase, address, sinceIso, asOfIso) {
    const COLS = 'id,token_address,bnb_amount,price_usd,trade_type,block_time,block_number';
    const rows = [];
    let lastId = 0; // ★wss_price_ticks.id 是 BIGINT IDENTITY；id asc 数字游标分页（首页 .gt('id',0) 返回全部）
    let guard = 0;
    while (guard++ < 200) {
      const page = await supabase
        .from('wss_price_ticks')
        .select(COLS)
        .or(`and(sender_address.is.null,trader_address.eq.${address}),sender_address.eq.${address}`)
        .gt('block_time', sinceIso)
        .lt('block_time', asOfIso)
        .gt('id', lastId)
        .order('id', { ascending: true })
        .limit(1000);
      // ★查询失败显式 throw（母版 2026-09-02 教训照搬）：静默吞错会把超时/网络错误当成"窗口内 0 笔"
      //   → noTicks → 该钱包无分。throw 让上层可区分"查询失败"与"真无 ticks"（暴露问题勿遮蔽）。
      if (page.error) throw new Error(`fetchWalletTicks 失败 ${address.slice(0, 10)}: ${page.error.message}`);
      const data = page.data || [];
      if (data.length === 0) break;
      for (const r of data) rows.push(r);
      lastId = data[data.length - 1].id;
      if (data.length < 1000) break; // 取完
    }
    return rows;
  }

  /**
   * 批量取多钱包 ticks（钱包口径，batch 100 防 URL 超长）。
   * 内存命中 → 零 DB round-trip：回测注入本实验全量 ticks（setWalletTicksIndex）；
   *   live=启动预载 + collector tick 逐笔累积（initWalletTicksBuffer），
   *   窗口外请求不回退 DB、只计数暴露（见下方缺口段）。
   * web（无索引）→ 下方 DB 分支（id 游标分页）。
   * 返回按钱包口径分组的 ticks（sender 非空行归 sender、旧行 sender NULL 归 trader——与
   *   FA/画像库二期口径一致；.or() 形状同 _fetchWalletTicks）。
   * @returns {Promise<Map<string,Array>>} address → ticks[]
   */
  async _fetchWalletTicksBatch(supabase, addresses, sinceIso, asOfIso) {
    // 索引命中 → 内存读零 DB round-trip。
    if (this._walletTicksPreloaded) {
      // live 缓冲窗口缺口可视化（设计原则：运行期零 DB ticks 查询，缺口不补只计数暴露）。
      //   回测路径 _liveTicksBufferStartMs===null 天然 inert。
      const sinceMs = new Date(sinceIso).getTime(); // 声明须在下方缺口检查之前
      if (this._liveTicksBufferStartMs != null && sinceMs < this._liveTicksBufferStartMs) {
        this._fetchTicksPreBufferN = (this._fetchTicksPreBufferN || 0) + 1;
        if (this._fetchTicksPreBufferN <= 5 || this._fetchTicksPreBufferN % 100 === 0) {
          log('warn', `_fetchWalletTicksBatch: 请求窗口起点 ${sinceIso} 早于缓冲覆盖起点 ${new Date(this._liveTicksBufferStartMs).toISOString()}，缺口段被截断（第 ${this._fetchTicksPreBufferN} 次）`);
        }
      }
      const byAddr = new Map();
      const asOfMs = new Date(asOfIso).getTime();
      for (const a of addresses) {
        const all = this._walletTicksPreloaded.get(a);
        if (a === process.env.DBG_WALLET) {
          const f0 = all ? all.filter(t => { const ms = new Date(t.block_time).getTime(); return ms > sinceMs && ms < asOfMs; }) : null;
          console.error(`[DBG_FETCHTICKS] ${a.slice(0, 10)} window(${sinceIso} → ${asOfIso}) preloaded.all=${all ? all.length : 0} filtered=${f0 ? f0.length : 0}`);
        }
        if (all) {
          const f = all.filter(t => { const ms = new Date(t.block_time).getTime(); return ms > sinceMs && ms < asOfMs; });
          if (f.length) byAddr.set(a, f); // mimic DB：仅非空 set（与 DB 路径 byAddr 行为一致）
        }
      }
      return byAddr;
    }
    const COLS = 'id,trader_address,sender_address,token_address,bnb_amount,price_usd,trade_type,block_time,block_number';
    const byAddr = new Map();
    for (let i = 0; i < addresses.length; i += 100) {
      const batch = addresses.slice(i, i + 100);
      const addrList = batch.join(',');
      let lastId = 0; let guard = 0;
      while (guard++ < 200) {
        const page = await supabase.from('wss_price_ticks').select(COLS)
          .or(`and(sender_address.is.null,trader_address.in.(${addrList})),sender_address.in.(${addrList})`)
          .gt('block_time', sinceIso).lt('block_time', asOfIso)
          .gt('id', lastId).order('id', { ascending: true }).limit(1000);
        // 查询失败显式 throw（同 _fetchWalletTicks：吞错会把超时伪装成"窗口内 0 笔"）
        if (page.error) throw new Error(`fetchWalletTicksBatch 失败 batch@${lastId}: ${page.error.message}`);
        const data = page.data || [];
        if (data.length === 0) break;
        for (const r of data) {
          const w = r.sender_address || r.trader_address; // wallet 口径（与查询过滤同一语义）
          if (!w) continue;
          let arr = byAddr.get(w);
          if (!arr) { arr = []; byAddr.set(w, arr); }
          arr.push(r);
        }
        lastId = data[data.length - 1].id;
        if (data.length < 1000) break; // 取完
      }
    }
    return byAddr;
  }

  /**
   * 批量算多 holder 的 as-of 画像（evaluate 专用，替代串行 _computeWalletProfile 循环）。
   * 编排（单一全实时路径，离线三路径已退役）：cache 过滤 → 批量拉 ticks（内存缓冲/索引，
   *   web 回退 DB）→ 预热 token_profiles 缓存 → 逐个 buildProfileFromTicks（CPU 无 DB）→ pack + 回填 cache。
   * web 单 holder 路径继续用 _computeWalletProfile（不变）。
   * @param {Array<{address:string,net:number}>} holders 已 top-N 截断
   * @returns {Promise<Array<Object>>} walletProfiles（按 holders 顺序；含 address/netTokens + _packProfile 字段）
   */
  async _computeWalletProfilesBatch(holders, asOfTime) {
    const supabase = this._getClient();
    const results = new Array(holders.length);

    // a. _walletProfileCache 过滤（同 _computeWalletProfile：cacheKey=address，TTL=cacheTtlMs）
    const uncachedIdx = [];
    for (let i = 0; i < holders.length; i++) {
      const h = holders[i];
      const cached = this._walletProfileCache.get(h.address);
      if (cached && (asOfTime - cached.ts) < this._cacheTtlMs) {
        results[i] = { ...cached.profile, address: h.address, netTokens: h.net };
      } else {
        uncachedIdx.push(i);
      }
    }
    if (!uncachedIdx.length) return results;

    const uncachedAddrs = uncachedIdx.map(i => holders[i].address);

    // b. 批量拉 ticks（全实时 [asOf-lookback, asOf]；引擎路径=内存缓冲/索引零 DB，web=DB 分支）
    const asOfIso = new Date(asOfTime).toISOString();
    const lookbackIso = new Date(asOfTime - this._profileLookbackDays * 86400000).toISOString();
    const ticksMap = await this._fetchWalletTicksBatch(supabase, uncachedAddrs, lookbackIso, asOfIso);

    // c. 预热 token_profiles 缓存（所有 ticks 涉及 token 一次 _fetchTokenProfiles，后续逐个 build 缓存命中零查询）
    const allTickTokens = new Set();
    for (const ticks of ticksMap.values()) for (const t of ticks) if (t.token_address) allTickTokens.add(t.token_address);
    if (allTickTokens.size) await this._fetchTokenProfiles([...allTickTokens], supabase);

    // d. 逐个 build（CPU 无 DB）+ pack + 回填 cache
    for (const i of uncachedIdx) {
      const addr = holders[i].address;
      const ticks = ticksMap.get(addr) || [];
      const built = await this._buildProfileFromTicks(ticks, supabase, asOfTime, { cachedOnly: true });
      if (addr === process.env.DBG_WALLET) console.error(`[DBG_BUILD_REALTIME] ${addr.slice(0, 10)} ticks=${ticks.length} bad14d=${built.badCount14d} badAction=${built.badAction}`);
      const profile = this._packProfile(built, { source: 'realtime' });
      this._walletProfileCache.set(addr, { ts: asOfTime, profile });
      results[i] = { ...profile, address: addr, netTokens: holders[i].net };
    }

    // cache 无界增长保护（同 _computeWalletProfile）
    if (this._walletProfileCache.size > 200000) this._walletProfileCache.clear();
    return results;
  }

  /**
   * 从钱包 as-of ticks 算完整 profile（薄壳）：批量查 token_profiles → 调共享 buildProfileFromTicks。
   * 算法（rawTotal/金额桶/bad_action/持仓时间）在 ./wallet-profile-builder，实时/离线共用。
   * @param {Array} ticks wss_price_ticks 行
   * @param {Object} supabase supabase client
   * @param {number} asOfMs 评估时间戳(ms)；badAction24h 用 asOfMs-24h 作 recentSince（null → 不算 24h 布尔）
   * @returns {Object} profile（camelCase；统计量 + 持仓时间；无 perToken）
   */
  async _buildProfileFromTicks(ticks, supabase, asOfMs, { cachedOnly = false } = {}) {
    const tokens = [...new Set((ticks || []).map(t => t.token_address).filter(Boolean))];
    // cachedOnly=true：_computeWalletProfilesBatch 路径专用。该路径已用 allTickTokens 预热
    //   _tokenProfileCache，而本 holder ticks 的 tokens ⊆ allTickTokens，故直读 cache 与
    //   _fetchTokenProfiles 返回值逐 key 一致（含 miss 写 null 防重查）；省去补查开销。
    //   web 单 holder 路径无预热，默认 cachedOnly=false 走原 _fetchTokenProfiles。
    let tokenProfiles;
    if (cachedOnly) {
      tokenProfiles = new Map();
      for (const a of tokens) tokenProfiles.set(a, this._tokenProfileCache.get(a) || null);
    } else {
      tokenProfiles = await this._fetchTokenProfiles(tokens, supabase);
    }
    // ★对齐实盘（_alignClassifiedAsOf，仅回测 BacktestEngine=true）：分类可见时刻 > asOf 的 token 视为
    //   未分类 → null。根因：bad_buy 窗口 age∈[0,3s)，但 token 分类需 idle 后才能算 category（maxMC/
    //   drawdown/flashCrash 都要代币跑完才知）。回测 _tokenProfileCache 预加载含【事后分类】→
    //   buildProfileFromTicks 算出 bad_action → 实盘决策时根本拿不到（物理矛盾）= look-ahead。
    //   null 后 builder bad_action 循环 if(!prof)continue → 未分类 token 上的买入/抛售不计 bad_action。
    if (this._alignClassifiedAsOf && asOfMs) {
      for (const [a, p] of tokenProfiles) {
        if (!p) continue;
        // 优先 category_visible_at（firstIdle 口径）；老数据无此字段回退 classified_at
        const visMs = p.categoryVisibleAtMs ?? p.classifiedAtMs;
        if (visMs != null && visMs > asOfMs) tokenProfiles.set(a, null);
      }
    }
    // largeTradeBnb=大额笔数阈值（profile.largeTradeCount；仅参考口径 badRatio 的分母，不进恶意 cap 链）。
    // 与 bad_action 阈值解耦：T266 起 BAD_BUY_BNB=0.1，此处恒 1.0（BSC 大额笔），不再「对齐 BAD_BUY_BNB」。
    const largeTradeBnb = (this._walletScoreParams && this._walletScoreParams.largeTradeBnb != null)
      ? this._walletScoreParams.largeTradeBnb : 1.0;
    return buildProfileFromTicks(ticks, tokenProfiles, { largeTradeBnb, asOfMs });
  }

  /**
   * token_profiles DB 行原始形状（category 顶层列 + profile JSONB snake_case）→ 内部缓存形状（camelCase）。
   * 单一源：_queryTokenProfileChunk（DB 读回）与旧 upsertTokenProfileCache（OPB 在线分类喂入，已随
   * 旧体系删除）共用。r 为空返回 null（miss 语义）。
   * first_tick_time 落库为 ISO 字符串（TIMESTAMPTZ 惯例，build-token-profiles.cjs / OPB 写入）→
   *   此处归一 ms（builder 数字比较口径）；flash_crash_period 的 peakTime/floorTime 是
   *   token-classifier 产的 ms 数字，原样透传。
   */
  _normalizeTokenProfile(r) {
    if (!r) return null;
    const p = (r.profile && typeof r.profile === 'object') ? r.profile : {};
    const ftRaw = p.first_tick_time;
    return {
      category: r.category || p.category || null,
      flashCrashPeriod: p.flash_crash_period || null, // {peakTime,peakPrice,floorTime,floorPrice}（ms 数字）
      violentCrashBlocks: p.violent_crash_blocks || [], // Tier2 暴力集中抛售 block（number[]；分类时算）
      firstTickTime: ftRaw != null ? (typeof ftRaw === 'string' ? Date.parse(ftRaw) : ftRaw) : null,
      classifiedAtMs: (r.classified_at || p.classified_at) ? Date.parse(r.classified_at || p.classified_at) : null, // 分类时刻（老 token 无 category_visible_at 时的回退过滤基准）
      categoryVisibleAtMs: (r.category_visible_at || p.category_visible_at) ? Date.parse(r.category_visible_at || p.category_visible_at) : null, // ★分类可见时刻（firstIdle 口径，_alignClassifiedAsOf 优先用）
    };
  }

  /**
   * 单 chunk（≤100 token，防 .in() URL 超长）查 token_profiles 表（token_address 全局 PK，每 token 一行）。
   * ⚠️batch=100 非 500：.in('token_address', batch) 地址 URL 超 nginx 限制会 fetch failed 静默返空 →
   *   token 分类全读成 null → 评分靶向率全 0（母版 FEZ7 案实证）。此处对齐 100。
   * 返回 Map(addr→token_profiles DB 行)；查询失败返回 null（区别于空 Map=查到全 miss）。
   */
  async _queryTokenProfileChunk(batch, supabase) {
    const { data, error } = await supabase.from('token_profiles')
      .select('token_address,category,profile,classified_at,category_visible_at')
      .in('token_address', batch);
    if (error) {
      log('warn', `token_profiles 批量查询失败（${batch.length} token）: ${error.message}`);
      return null;
    }
    const resolved = new Map();
    for (const r of (data || [])) {
      if (r && !resolved.has(r.token_address)) resolved.set(r.token_address, r); // PK 唯一行
    }
    return resolved;
  }

  /**
   * 批量查 token_profiles → { category, flashCrashPeriod, firstTickTime }。
   * token 分类属性（category/闪崩段/t0）客观稳定，缓存不过期（同实验跨 holder / 跨盘共享，命中率高）。
   * 缓存 miss（token 无行，如未分类的新 token）写 null 防重查。
   */
  async _fetchTokenProfiles(tokenAddrs, supabase) {
    const missing = tokenAddrs.filter(a => !this._tokenProfileCache.has(a));
    if (missing.length) {
      for (let i = 0; i < missing.length; i += 100) {
        const batch = missing.slice(i, i + 100);
        // 查询失败（null）按原语义与全 miss 同途：整批写 null 防重查（fail-closed 缓存，行为与母版一致）。
        const resolved = (await this._queryTokenProfileChunk(batch, supabase)) || new Map();
        for (const a of batch) {
          // 无行（未分类新 token）→ _normalizeTokenProfile(null)=null 防重查
          this._tokenProfileCache.set(a, this._normalizeTokenProfile(resolved.get(a) || null));
        }
      }
    }
    const map = new Map();
    for (const a of tokenAddrs) map.set(a, this._tokenProfileCache.get(a) || null);
    return map;
  }

  // ── floatTotal：topHolders netTokens 之和，供 floatPct 归一化（评分集中度用）──
  _computeFloatStats(holders) {
    let floatTotal = 0;
    for (const { net } of holders) floatTotal += net;
    return floatTotal;
  }

  _buildHoldingFactors(faState) {
    // 低流通降权信号（wallet-scorer 消费）：
    //   walletHoldingPct=代币从池子流入钱包占比 %（Σ(买−卖)token / totalSupply ×100，全量无 skip）。
    //   分母 totalSupply（four.meme=TokenCreate d[5] / flap=1e9 固定，FA.registerToken 回填）；
    //   缺失(=0) → null fail-closed。
    const supply = faState.totalSupply || 0;
    const netTokens = (faState.totalBuyTokens || 0) - (faState.totalSellTokens || 0);
    return {
      TPAPre_walletHoldingPct: supply > 0 ? Number(((netTokens) / supply * 100).toFixed(2)) : null,
    };
  }

  /**
   * 钱包评分（独立维度）：对每个 holder profile 调 WalletScorer 算 score，按 floatPct 加权累加代币总评分。
   * 委托 wallet-scorer.scoreTokenFromHolders（评分逻辑唯一真相源；TPA/web/分析脚本共用，根治分叉）。
   * @param {Array} walletProfiles _computeWalletProfilesBatch 产出（已补 floatPct）
   * @returns {Object} walletScoreSummary
   */
  _computeWalletScores(walletProfiles, holdingFactors) {
    // ★scorer 入参键映射：holdingFactors 已改 TPAPre_ 前缀，scorer 公共接口仍期望 walletHoldingPct
    //   （web/分析脚本共用 scorer，不改其入参键），在此单点映射。
    return scoreTokenFromHolders(walletProfiles, { walletHoldingPct: holdingFactors?.TPAPre_walletHoldingPct }, this._walletScore, this._walletScoreParams);
  }

  _getClient() {
    const { dbManager } = require('../services/dbManager');
    return dbManager.getClient();
  }

  destroy() {
    this._walletProfileCache.clear();
    this._tokenProfileCache.clear();
    this._walletTicksPreloaded = null;
    this._tokenTicksPreloaded = null;
    this._liveTicksBufferStartMs = null;
  }
}

module.exports = {
  TpaGateService,
  resolveTpaLines,
  evaluateTpaGate,
  buildTpaGateRow,
  buildTpaFactorsSnapshot,
  DEFAULT_LINES,
  DEFAULT_CONFIG,
  mergeConfig,
  // conviction-v1（庄散意愿新语义；见 ./tpa-conviction.js）
  resolveConvictionConfig,
  computeConviction,
  computeWalletHistoryQuality,
  aggregateWalletHistoryQuality,
  evaluateConvictionGate,
  DEFAULT_CONVICTION_CONFIG,
  DEFAULT_CONVICTION_LINES,
  TPA_CONVICTION_MODEL,
};
