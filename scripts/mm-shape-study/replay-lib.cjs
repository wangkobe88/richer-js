// 做市币识别·新旧形态差异研究——FA 重放公共件（零 DB 零网络；名单走仓库内 config/rosters 文件）
// 与回测同一取数路径：processTick(emitFactors:false) → buildFactorMap(addr, tick 时刻)。
// 口径对齐 BacktestEngine：链上真序喂食、尘 tick 门（<0.001B 不进因子，缺省开）、买评估=按块评估
//（块内末 tick 的因子表；T308 去抖 200ms < 块间隔 450ms → 评估单位=一个块）。
const path = require('path');
const FA = require('../../src/services/FourMemeFactorAggregator.js');
const { ConditionEvaluator } = require('../../src/strategies/ConditionEvaluator.js');
const { tokenMetaFromCreatePayload } = require('../../src/trading-engine/core/token-create-meta.js');
const { POINT_TYPES, POINT_TYPE_VERSION } = require('../../src/market-analysis/point-type-router.js');

const DUST_BNB = 0.001; // 回测尘 tick 门缺省（与 collector minTickBnb 同判式）

/** 各历史版本的做市类型判据全文（git 历史逐版提取，见 docs研究文档附录；现行版以注册表为准） */
const MM_VERSIONS = {
  PT69: 'tokenAgeSec >= 3 AND tokenAgeSec <= 60 AND actTotalBnb >= 0.1 AND tradesPerSecSinceLaunch >= 1.5 AND (blockGapLe1Pct64 >= 85 OR (mcapFromPeakPct >= 50 AND blockGapLe1Pct64 >= 75)) AND mcapFromPeakPct >= 40 AND currentVsLaunchPct >= 50 AND currentVsLaunchPct <= 200 AND (athVsLaunchPct < 400 OR chg30Pct > 20) AND chg30Pct >= 0 AND chg10Pct >= 0 AND chg5Pct >= -10 AND chg60Pct >= 0 AND chg300Pct >= 0 AND (gmgnProfiledBuyerPct <= 80 OR gmgnProfiledBuyerPct IS NULL) AND actTotalBnb30s <= 40',
  PT118: 'tokenAgeSec >= 3 AND actTotalBnb >= 0.1 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct64 >= 85',
  PT121: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct64 >= 85',
  PT126: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 50',
  PT127: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 50 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct <= 600',
  PT128: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 50 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600',
  PT129: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyShare < 0.25 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600',
  PT130: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyShare < 0.25 AND tradedBlkCount >= 8 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600',
  PT131: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyShare < 0.25 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600',
  PT132: 'tokenAgeSec >= 3 AND actTotalBnb >= 2.5 AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyShare < 0.25 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600',
  PT133: 'tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyShare < 0.25 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600',
  PT134: 'tokenAgeSec >= 3 AND (actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100) AND tradesPerSecSinceLaunch >= 1.5 AND blockGapLe1Pct16 >= 85 AND bundleBlockDensityPct >= 55 AND firstBlockBuyShare < 0.25 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8 AND bundle2WalletBnbSharePct >= 60 AND launchBundleClusterSharePct <= 40 AND currentVsLaunchPct >= 80 AND currentVsLaunchPct <= 600 AND sinceLaunchTrades <= 80 AND tradedBlkCount <= 20 AND famousBuySharePct <= 20 AND famousHoldSharePct <= 15 AND (famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100) AND top1HolderSupplyPct <= 15 AND top2HolderCircPct <= 40',
};
const VAL_KEYS = ['tokenAgeSec', 'actTotalBnb', 'currentVsLaunchPct', 'tradesPerSecSinceLaunch', 'blockGapLe1Pct16', 'blockGapLe1Pct64', 'bundleBlockDensityPct', 'firstBlockBuyShare', 'tradedBlkCount', 'minMaxBlockSpan', 'bundle2WalletBnbSharePct', 'launchBundleClusterSharePct', 'sinceLaunchTrades', 'famousBuySharePct', 'famousHoldSharePct', 'famousLifetimeBuyN', 'top1HolderSupplyPct', 'top2HolderCircPct', 'devSelfBuySupplyPct', 'devHoldSupplyPct', 'marketCap', 'lifetimeBuyVolumeBnb', 'buyVolumeBnb'];
const VERSION_ORDER = ['PT69', 'PT118', 'PT121', 'PT126', 'PT127', 'PT128', 'PT129', 'PT130', 'PT131', 'PT132', 'PT133', 'PT134', 'CURRENT'];

/** 现行判据的原子子句（扁平化拆到不可再分的合取项；与注册表全文的等价性由 assertAtomsEquivalent 暴力对锁） */
const MM_ATOMS = [
  ['age3', 'tokenAgeSec >= 3'],
  ['actOrCheap', '(actTotalBnb >= 3.75 OR currentVsLaunchPct <= 100)'],
  ['tps', 'tradesPerSecSinceLaunch >= 1.5'],
  ['gap16', 'blockGapLe1Pct16 >= 85'],
  ['density', 'bundleBlockDensityPct >= 55'],
  ['firstBlk', 'firstBlockBuyShare < 0.25'],
  ['blkCntGe8', 'tradedBlkCount >= 8'],
  ['span', 'minMaxBlockSpan >= 8'],
  ['bundle2', 'bundle2WalletBnbSharePct >= 60'],
  ['lbc', 'launchBundleClusterSharePct <= 40'],
  ['cvGe80', 'currentVsLaunchPct >= 80'],
  ['cvLe600', 'currentVsLaunchPct <= 600'],
  ['tradesLe80', 'sinceLaunchTrades <= 80'],
  ['blkCntLe20', 'tradedBlkCount <= 20'],
  ['famBuy', 'famousBuySharePct <= 20'],
  ['famHold', 'famousHoldSharePct <= 15'],
  ['famOrCheap', '(famousLifetimeBuyN >= 1 OR currentVsLaunchPct <= 100)'],
  ['top1', 'top1HolderSupplyPct <= 15'],
  ['top2', 'top2HolderCircPct <= 40'],
  ['dev', '(devSelfBuySupplyPct IS NULL OR devSelfBuySupplyPct < 7.5 OR devHoldSupplyPct <= 0 OR devHoldSupplyPct IS NULL)'],
];

/** 各历史版本 = 原子子句的组合（现行原子键 + 少量变体键），用于「哪一版开始丢」归因 */
const VERSION_ATOMS = {
  PT118: ['age3', 'actGe0.1', 'tps', 'gap64'],
  PT121: ['age3', 'actGe2.5', 'tps', 'gap64'],
  PT126: ['age3', 'actGe2.5', 'tps', 'gap16', 'density50'],
  PT127: ['age3', 'actGe2.5', 'tps', 'gap16', 'density50', 'lbc', 'cvLe600'],
  PT128: ['age3', 'actGe2.5', 'tps', 'gap16', 'density50', 'lbc', 'cvGe80', 'cvLe600'],
  PT129: ['age3', 'actGe2.5', 'tps', 'gap16', 'density', 'firstBlk', 'lbc', 'cvGe80', 'cvLe600'],
  PT130: ['age3', 'actGe2.5', 'tps', 'gap16', 'density', 'firstBlk', 'blkCntGe8', 'lbc', 'cvGe80', 'cvLe600'],
  PT131: ['age3', 'actGe2.5', 'tps', 'gap16', 'density', 'firstBlk', 'blkCntGe8', 'span', 'lbc', 'cvGe80', 'cvLe600'],
  PT132: ['age3', 'actGe2.5', 'tps', 'gap16', 'density', 'firstBlk', 'blkCntGe8', 'span', 'bundle2', 'lbc', 'cvGe80', 'cvLe600'],
  PT133: ['age3', 'actOrCheap', 'tps', 'gap16', 'density', 'firstBlk', 'blkCntGe8', 'span', 'bundle2', 'lbc', 'cvGe80', 'cvLe600'],
  PT134: ['age3', 'actOrCheap', 'tps', 'gap16', 'density', 'firstBlk', 'blkCntGe8', 'span', 'bundle2', 'lbc', 'cvGe80', 'cvLe600', 'tradesLe80', 'blkCntLe20', 'famBuy', 'famHold', 'famOrCheap', 'top1', 'top2'],
  CURRENT: ['age3', 'actOrCheap', 'tps', 'gap16', 'density', 'firstBlk', 'blkCntGe8', 'span', 'bundle2', 'lbc', 'cvGe80', 'cvLe600', 'tradesLe80', 'blkCntLe20', 'famBuy', 'famHold', 'famOrCheap', 'top1', 'top2', 'dev'],
};
/** 研究用变体（不是历史版本、不做全文对锁）——在节奏人群上测「把捆绑密度换成同块≥2钱包占比」等调整的方向 */
const VARIANT_ATOMS = {
  V_ID2: ['age3', 'actGe2.5', 'tps', 'gap16', 'bundle2'],
  V_ID2_BAND: ['age3', 'actGe2.5', 'tps', 'gap16', 'bundle2', 'lbc', 'cvGe80', 'cvLe600'],
  V_ID2_BAND_SHAPE: ['age3', 'actGe2.5', 'tps', 'gap16', 'bundle2', 'lbc', 'cvGe80', 'cvLe600', 'blkCntGe8', 'span'],
  V_PT133_NO_DENSITY: ['age3', 'actOrCheap', 'tps', 'gap16', 'firstBlk', 'blkCntGe8', 'span', 'bundle2', 'lbc', 'cvGe80', 'cvLe600'],
  V_PT134_NO_DENSITY: ['age3', 'actOrCheap', 'tps', 'gap16', 'firstBlk', 'blkCntGe8', 'span', 'bundle2', 'lbc', 'cvGe80', 'cvLe600', 'tradesLe80', 'blkCntLe20', 'famBuy', 'famHold', 'famOrCheap', 'top1', 'top2'],
  V_CUR_NO_DENSITY: ['age3', 'actOrCheap', 'tps', 'gap16', 'firstBlk', 'blkCntGe8', 'span', 'bundle2', 'lbc', 'cvGe80', 'cvLe600', 'tradesLe80', 'blkCntLe20', 'famBuy', 'famHold', 'famOrCheap', 'top1', 'top2', 'dev'],
  V_ID2_BAND_SHAPE_WIN: ['age3', 'actGe2.5', 'tps', 'gap16', 'bundle2', 'lbc', 'cvGe80', 'cvLe600', 'blkCntGe8', 'span', 'tradesLe80', 'blkCntLe20'],
  V_PT126_ONLY_DENSITY2: ['age3', 'actGe2.5', 'tps', 'gap16', 'bundle2'],
  // T313 续 B 臂：A2（识别层换口径）+ 逐条加回旧买点子句（按块重放=与引擎触发同语义，用来预估触发面）
  V_B1_FIRSTBLK: ['age3', 'actGe2.5', 'tps', 'gap16', 'bundle2', 'firstBlk', 'lbc', 'cvGe80', 'cvLe600', 'blkCntGe8', 'span'],
  V_TOP12: ['age3', 'actGe2.5', 'tps', 'gap16', 'bundle2', 'top1', 'top2', 'lbc', 'cvGe80', 'cvLe600', 'blkCntGe8', 'span'],
  V_B1_TOP12: ['age3', 'actGe2.5', 'tps', 'gap16', 'bundle2', 'firstBlk', 'top1', 'top2', 'lbc', 'cvGe80', 'cvLe600', 'blkCntGe8', 'span'],
};
const EVAL_VERSIONS = [...VERSION_ORDER.filter((v) => v !== 'PT69'), ...Object.keys(VARIANT_ATOMS)];
const EXTRA_ATOMS = [
  ['actGe0.1', 'actTotalBnb >= 0.1'],
  ['actGe2.5', 'actTotalBnb >= 2.5'],
  ['gap64', 'blockGapLe1Pct64 >= 85'],
  ['density50', 'bundleBlockDensityPct >= 50'],
];

let _ev = null, _atomAst = null, _versionAst = null;

/** 名单加载（与 BacktestEngine 同一组文件型名单；DB 型 smart_bot/sniper 与做市判据无关不载） */
async function initRosters() {
  const out = {};
  const load = async (name) => {
    try { const r = await FA[name](); out[name] = Array.isArray(r) ? r.length : (r && r.size != null ? r.size : 'ok'); }
    catch (e) { out[name] = 'FAIL: ' + e.message; }
  };
  await load('loadCopyWalletRoster');
  await load('loadFamousCopyWallets');
  await load('loadNotoriousWallets');
  await load('loadSmartMoneyWallets');
  await load('loadMachineWallets');
  await load('loadSybilClusters');
  await load('loadCheatCrewWallets');
  await load('loadGmgnProfiledWallets');
  return out;
}

function ensureEvaluator() {
  if (_ev) return;
  _ev = new ConditionEvaluator();
  _atomAst = {};
  for (const [k, c] of [...MM_ATOMS, ...EXTRA_ATOMS]) _atomAst[k] = { ast: _ev.parseCondition(c), text: c };
  _versionAst = {};
  for (const [v, c] of Object.entries(MM_VERSIONS)) _versionAst[v] = { ast: _ev.parseCondition(c), text: c };
  const cur = POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit');
  _versionAst.CURRENT = { ast: _ev.parseCondition(cur.condition), text: cur.condition };
  if (cur.condition !== MM_ATOMS.map((a) => a[1]).join(' AND ')) {
    throw new Error('MM_ATOMS 拼接 ≠ 注册表判据（注册表已改，本文件需同步）');
  }
}

function evalAst(a, factors) {
  try { return _ev.evaluate(a, factors) === true; } catch (e) { return false; }
}
const g = (f, k) => (f && typeof f.get === 'function' ? f.get(k) : f ? f[k] : undefined);

/** 原子子句 ∧ 拼接 ≡ 注册表判据 的暴力等价对锁（全输入域随机 + null + 线值邻域） */
function assertAtomsEquivalent(seed = 7) {
  ensureEvaluator();
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const keys = ['tokenAgeSec', 'actTotalBnb', 'currentVsLaunchPct', 'tradesPerSecSinceLaunch', 'blockGapLe1Pct16', 'bundleBlockDensityPct', 'firstBlockBuyShare', 'tradedBlkCount', 'minMaxBlockSpan', 'bundle2WalletBnbSharePct', 'launchBundleClusterSharePct', 'sinceLaunchTrades', 'famousBuySharePct', 'famousHoldSharePct', 'famousLifetimeBuyN', 'top1HolderSupplyPct', 'top2HolderCircPct', 'devSelfBuySupplyPct', 'devHoldSupplyPct'];
  const lines = { tokenAgeSec: [3], actTotalBnb: [3.75], currentVsLaunchPct: [80, 100, 600], tradesPerSecSinceLaunch: [1.5], blockGapLe1Pct16: [85], bundleBlockDensityPct: [55], firstBlockBuyShare: [0.25], tradedBlkCount: [8, 20], minMaxBlockSpan: [8], bundle2WalletBnbSharePct: [60], launchBundleClusterSharePct: [40], sinceLaunchTrades: [80], famousBuySharePct: [20], famousHoldSharePct: [15], famousLifetimeBuyN: [1], top1HolderSupplyPct: [15], top2HolderCircPct: [40], devSelfBuySupplyPct: [7.5], devHoldSupplyPct: [0] };
  let n = 0;
  for (let i = 0; i < 400000; i++) {
    const f = new Map();
    for (const k of keys) {
      const r = rnd();
      if (r < 0.2) { f.set(k, null); continue; }
      const L = lines[k];
      if (r < 0.6 && L) { f.set(k, L[Math.floor(rnd() * L.length)] + (rnd() < 0.5 ? -1 : 1) * rnd() * 0.01); continue; }
      f.set(k, rnd() * (k === 'tokenAgeSec' ? 4000 : k === 'tradesPerSecSinceLaunch' ? 20 : 200));
    }
    let all = true;
    for (const [k, c] of MM_ATOMS) { if (!evalAst(_atomAst[k].ast, f)) { all = false; break; } }
    if (all !== evalAst(_versionAst.CURRENT.ast, f)) throw new Error(`原子子句拼接 ≠ 注册表判据 @ 第 ${i} 组随机输入`);
    n++;
  }
  // 各历史版本的原子组合 ≡ 版本全文
  for (const v of Object.keys(VERSION_ATOMS)) {
    if (v === 'CURRENT') continue;
    for (let i = 0; i < 150000; i++) {
      const f = new Map();
      for (const k of [...keys, 'blockGapLe1Pct64']) {
        const r = rnd();
        if (r < 0.2) { f.set(k, null); continue; }
        const L = lines[k] || [85];
        if (r < 0.6) { f.set(k, L[Math.floor(rnd() * L.length)] + (rnd() < 0.5 ? -1 : 1) * rnd() * 0.01); continue; }
        f.set(k, rnd() * 200);
      }
      let all = true;
      for (const k of VERSION_ATOMS[v]) { if (!evalAst(_atomAst[k].ast, f)) { all = false; break; } }
      if (all !== evalAst(_versionAst[v].ast, f)) throw new Error(`版本 ${v} 的原子组合 ≠ 全文 @ 第 ${i} 组`);
    }
  }
  return n;
}

/** DB 行 → 回测 tick 形状（mine-ladder rowToTick 同款映射 + quote_token） */
function rowToTick(row) {
  return {
    token_address: row.token_address,
    trade_type: row.trade_type,
    trader_address: row.trader_address,
    sender_address: row.sender_address || null,
    price_bnb: Number(row.price_bnb),
    price_usd: row.price_usd != null ? Number(row.price_usd) : null,
    bnb_amount: Number(row.bnb_amount || 0),
    token_amount: Number(row.token_amount || 0),
    block_number: row.block_number != null ? Number(row.block_number) : null,
    timestamp: Date.parse(row.block_time),
    tx_hash: row.tx_hash,
    log_index: row.log_index != null ? Number(row.log_index) : null,
    price_outlier: row.price_outlier || false,
    platform: row.platform || null,
    quote_token: row.quote_token || null,
  };
}

function metaFromCreate(platform, payload, blockTime) {
  const m = tokenMetaFromCreatePayload(platform, payload, blockTime);
  return {
    createdAtMs: m.createdAtSec != null ? m.createdAtSec * 1000 : null,
    totalSupply: m.totalSupply, symbol: m.symbol, creatorAddress: m.creator, platform: m.platform,
    graduationThresholdBnb: m.graduationThresholdBnb, createTxHash: m.createTxHash, launchPriceBnb: m.launchPriceBnb,
  };
}

/**
 * 单 token 重放。
 * @param {Object} tok { addr, meta:{createdAtMs,totalSupply,symbol,creatorAddress,platform,graduationThresholdBnb,createTxHash,launchPriceBnb}, ticksAsc }
 * @returns 每个评估点（按块：块内末 tick）的原子子句真值位图 + 各版本首中年龄 + 关键因子时间序列
 */
function replayToken(tok, opts = {}) {
  const keepSeries = opts.series !== false;
  const keepEvals = opts.evals !== false; // 标签集要逐评估点位图；全量重放只要汇总
  ensureEvaluator();
  const rows = tok.ticksAsc;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const addr = tok.addr;
  const meta = tok.meta || {};
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 100000 }, maintainClassifierTracks: false }, null);
  const bornMs = Number.isFinite(meta.createdAtMs) ? meta.createdAtMs : Date.parse(rows[0].block_time);
  fa.registerToken(addr, {
    createdAtMs: bornMs, totalSupply: meta.totalSupply || 0, symbol: meta.symbol || '', creatorAddress: meta.creatorAddress || null,
    platform: meta.platform || rows[0].platform || null, graduationThresholdBnb: meta.graduationThresholdBnb ?? null,
    createTxHash: meta.createTxHash || null, launchPriceBnb: meta.launchPriceBnb ?? null,
  });
  const atomKeys = Object.keys(_atomAst);
  const atomIdx = new Map(atomKeys.map((k, i) => [k, i]));
  const N = atomKeys.length;
  const N_CUR = MM_ATOMS.length; // 现行 20 原子（位图前 N_CUR 位）；其后 4 位=历史版本变体原子
  const evals = []; // 每个块一个评估点
  const firstHit = {}; // version → {age, tickIdx}
  for (const v of VERSION_ORDER) firstHit[v] = null;
  for (const v of Object.keys(VARIANT_ATOMS)) firstHit[v] = null;
  const atomFirst = {}; // 现行原子子句首真（块级）年龄
  const atomEver = {};
  // 关键因子时间序列（每个评估点一行；年龄 + VAL_KEYS）
  const ser = { age: [], vals: [] };
  let evalIdx = 0;
  let best60 = null, bestAll = null;
  const extra = Array.isArray(opts.extraConds) && opts.extraConds.length
    ? opts.extraConds.map((c) => ({ name: c.name, ast: _ev.parseCondition(c.text) })) : null;
  const extraHit = {};
  const snapBest = (age, nTrue, bits, keys, f) => ({
    age: +age.toFixed(2), nTrue: 0,
    fail: keys.slice(0, N_CUR).filter((k, a) => !bits[a]),
    v: Object.fromEntries(VAL_KEYS.map((k) => [k, g(f, k)])),
  });
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const ts = Date.parse(row.block_time);
    if (!Number.isFinite(ts)) continue;
    const bnb = Number(row.bnb_amount || 0);
    if (!(bnb < DUST_BNB)) fa.processTick(rowToTick(row), { emitFactors: false });
    const isBlkEnd = i === rows.length - 1 || Number(rows[i + 1].block_number) !== Number(row.block_number);
    if (!isBlkEnd) continue; // 按块评估：块内末 tick
    const f = fa.buildFactorMap(addr, ts);
    if (!f) continue;
    const age = (ts - bornMs) / 1000;
    // 原子子句位图
    const bits = new Uint8Array(N);
    for (let a = 0; a < N; a++) bits[a] = evalAst(_atomAst[atomKeys[a]].ast, f) ? 1 : 0;
    if (keepEvals) evals.push({ age, bits });
    for (let a = 0; a < N; a++) {
      if (bits[a]) { if (atomFirst[atomKeys[a]] == null) atomFirst[atomKeys[a]] = age; atomEver[atomKeys[a]] = (atomEver[atomKeys[a]] || 0) + 1; }
    }
    // 最接近点（现行 20 原子里为真个数最多的评估点；龄 ≤60s 与全史各一个）——归因用
    let nTrue = 0; for (let a = 0; a < N_CUR; a++) nTrue += bits[a];
    if (age <= 60 && (!best60 || nTrue > best60.nTrue)) best60 = { ...snapBest(age, nTrue, bits, atomKeys, f), nTrue };
    if (!bestAll || nTrue > bestAll.nTrue) bestAll = { ...snapBest(age, nTrue, bits, atomKeys, f), nTrue };
    for (const v of EVAL_VERSIONS) {
      if (firstHit[v]) continue;
      const atomsV = VERSION_ATOMS[v] || VARIANT_ATOMS[v];
      let hit = true;
      for (const k of atomsV) { if (!bits[atomIdx.get(k)]) { hit = false; break; } }
      if (hit) firstHit[v] = { age, tickIdx: i, cv: g(f, 'currentVsLaunchPct'), evalIdx };
    }
    // PT69（T240 终版）单独用全文评（含已退役键）
    if (!firstHit.PT69 && evalAst(_versionAst.PT69.ast, f)) firstHit.PT69 = { age, tickIdx: i, cv: g(f, 'currentVsLaunchPct'), evalIdx };
    // 研究用附加条件（opts.extraConds=[{name,text}]）：每评估点评一次，记首中年龄/价格
    if (extra) {
      for (const c of extra) {
        if (extraHit[c.name]) continue;
        if (evalAst(c.ast, f)) extraHit[c.name] = { age: +age.toFixed(2), cvFloor: g(f, 'currentVsFloorPct'), cv: g(f, 'currentVsLaunchPct'), ddPeak: g(f, 'mcapFromPeakPct'), ath: g(f, 'athVsFloorPct'), trades: g(f, 'sinceLaunchTrades') };
      }
    }
    if (keepSeries) {
      ser.age.push(+age.toFixed(3));
      ser.vals.push(VAL_KEYS.map((k) => { const v = g(f, k); return v == null || Number.isNaN(v) ? null : v; }));
    }
    evalIdx++;
  }
  // 清理实例态（防跨 token 泄漏；每 token 新建 FA 故此处只是显式）
  fa._states.delete(addr);
  return { addr, bornMs, nTicks: rows.length, nEvals: evals.length, evals, atomKeys, firstHit, atomFirst, atomEver, best60, bestAll, extraHit, ser: keepSeries ? ser : null };
}

module.exports = {
  MM_VERSIONS, VERSION_ORDER, MM_ATOMS, VAL_KEYS, VARIANT_ATOMS, VERSION_ATOMS, EXTRA_ATOMS, POINT_TYPE_VERSION,
  initRosters, ensureEvaluator, assertAtomsEquivalent, replayToken, metaFromCreate, rowToTick, evalAst, g,
};
