#!/usr/bin/env node
/**
 * 新金狗集合「召回情况」取数（2026-12-11；只读、零写库；182 跑）
 *
 * 把一个 Case 集合通道回测实验在该集合上的召回情况一次取齐，产物 = 一个 JSON（拉回本地做分析）：
 *   ① 集合成员（含用户备注 note / 同步状态）+ token_profiles 涨幅分类 + 引擎官方票级盈亏（逐票对账）
 *   ② 全部 BUY 信号行（metadata 原样）+ 全部成交行 + 回合口径（FIFO，scripts/tmp-round-pnl.cjs 同款）
 *   ③ 零信号票的重放：按回测主循环同款喂法（链上真序 / 尘 tick 门 / 30s 快照桶内 5min 节流的 30min prune /
 *      复流重注册 / 九键注册 / 十份名单）把集合全部 tick 重放一遍 FA，逐 tick 评估买腿 condition，
 *      取每 (票, 腿) 首命中——零信号票据此分 D3（重放零命中）/ D4（重放命中但引擎无信号）；
 *      有信号的票拿「重放首命中时刻 vs 引擎首信号时刻」做重放保真自检。
 *   ④ 每票 tick 描述（首末 tick / 见顶用时 / 首次达 +100%~+1900% 的票龄）
 *
 * 闸门：树内版本须等于期望（缺省 PT149 / FP79），不过即中止（红线 15）。
 * 用法：RJ_ROOT=<工作树> node scripts/tmp-gd-recall-extract.cjs <实验id> <集合id> <tick 缓存目录> <输出 json>
 *   环境：EXPECT_PT / EXPECT_FP（缺省 PT149 / FP79）
 */
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const readline = require('readline');

const ROOT = path.resolve(process.env.RJ_ROOT || process.cwd());
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });

const [EXP, COLL, CACHE_DIR, OUT] = process.argv.slice(2);
if (!EXP || !COLL || !CACHE_DIR || !OUT) {
  console.error('用法：RJ_ROOT=<工作树> node scripts/tmp-gd-recall-extract.cjs <实验id> <集合id> <tick 缓存目录> <输出 json>');
  process.exit(2);
}

// ── 闸门：树内版本 ──
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FPC = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const SPT = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const EXPECT_PT = process.env.EXPECT_PT || 'PT149';
const EXPECT_FP = process.env.EXPECT_FP || 'FP79';
console.log(`VERSION_CHECK PT=${PTR.POINT_TYPE_VERSION} FP=${FPC.FACTOR_PREBUY_VERSION} SPT=${SPT.SELL_POINT_TYPE_VERSION} 期望 ${EXPECT_PT}/${EXPECT_FP}`);
if (PTR.POINT_TYPE_VERSION !== EXPECT_PT || FPC.FACTOR_PREBUY_VERSION !== EXPECT_FP) {
  console.error('✗ 树内版本与期望不符，中止');
  process.exit(3);
}

const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
const { ExperimentStatsService } = require(path.join(ROOT, 'src/web/services/ExperimentStatsService.js'));
const { attributeRounds } = require(path.join(ROOT, 'scripts/tmp-round-pnl.cjs'));
const { tokenMetaFromCreatePayload } = require(path.join(ROOT, 'src/trading-engine/core/token-create-meta.js'));
const { loadFreshWalletWinrates } = require(path.join(ROOT, 'src/core/fresh-wallet-profiles.js'));
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const {
  resolvePointTypeOverride, effectivePointTypeActive, assertLegPointTypeBindings,
} = PTR;
const baseConfig = require(path.join(ROOT, 'config/default.json'));

const EPS = 1e-9;
const SNAPSHOT_INTERVAL_MS = 30 * 1000; // BacktestEngine 同值
const lower = (s) => String(s || '').toLowerCase();
const isBuy = (t) => t.trade_type === 'buy' || t.trade_type === 'BUY' || t.trade_direction === 'buy' || t.trade_direction === 'BUY';

async function allById(mk) {
  const out = [];
  let cur = null;
  for (;;) {
    let q = mk();
    if (cur !== null) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(error.message);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

async function loadCacheRows(dir) {
  const out = [];
  for (const plat of ['fourmeme', 'flap']) {
    for (const [name, gz] of [[`${plat}.jsonl.gz`, true], [`${plat}.delta.jsonl`, false]]) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) continue;
      const src = fs.createReadStream(f).pipe(gz ? zlib.createGunzip() : new (require('stream').PassThrough)());
      const rl = readline.createInterface({ input: src, crlfDelay: Infinity });
      for await (const line of rl) {
        if (!line) continue;
        const r = JSON.parse(line);
        r._ts = new Date(r.block_time).getTime();
        out.push(r);
      }
    }
  }
  // BacktestEngine.compareByChainOrder
  out.sort((a, b) => (a.block_number - b.block_number) || (a.log_index - b.log_index) || (a.id - b.id));
  return out;
}

function rowToTick(row) {
  // BacktestEngine._loadWssTicks 同款映射
  return {
    token_address: row.token_address,
    trade_type: row.trade_type,
    trader_address: row.trader_address,
    sender_address: row.sender_address || null,
    price_bnb: Number(row.price_bnb),
    price_usd: row.price_usd === null ? null : Number(row.price_usd),
    bnb_amount: Number(row.bnb_amount || 0),
    token_amount: Number(row.token_amount || 0),
    block_number: row.block_number,
    timestamp: row._ts,
    tx_hash: row.tx_hash,
    log_index: row.log_index,
    price_outlier: row.price_outlier || false,
    platform: row.platform,
    quote_token: row.quote_token || null,
  };
}

/** 每票 tick 描述：首末 tick / 见顶 / 首次达各涨幅档的票龄（基准=首个可用价 tick，与分类器同口径） */
function describeToken(rows, createdAtMs) {
  if (!rows.length) return null;
  const LEVELS = [100, 200, 300, 500, 900, 1900];
  let base = null;
  let peak = null;
  let usable = 0;
  let buyBnb = 0;
  let sellBnb = 0;
  const reach = {};
  const pending = new Set(LEVELS);
  for (const t of rows) {
    if (isBuy(t)) buyBnb += Number(t.bnb_amount) || 0;
    else sellBnb += Number(t.bnb_amount) || 0;
    if (!(Number(t.price_bnb) > 0) || t.price_outlier) continue;
    usable++;
    const p = Number(t.price_bnb);
    if (base === null) base = p;
    if (peak === null || p > peak.p) peak = { p, ts: t._ts };
    for (const k of [...pending]) {
      if (p >= base * (1 + k / 100)) {
        reach[k] = createdAtMs != null ? Math.round((t._ts - createdAtMs) / 1000) : null;
        pending.delete(k);
      }
    }
  }
  const first = rows[0]._ts;
  const last = rows[rows.length - 1]._ts;
  return {
    n: rows.length, usable,
    firstTs: first, lastTs: last, spanSec: Math.round((last - first) / 1000),
    basePriceBnb: base, peakPriceBnb: peak ? peak.p : null,
    peakGainPct: peak ? +((peak.p / base - 1) * 100).toFixed(1) : null,
    peakAgeSec: peak && createdAtMs != null ? Math.round((peak.ts - createdAtMs) / 1000) : null,
    peakRelFirstTickSec: peak ? Math.round((peak.ts - first) / 1000) : null,
    lastAgeSec: createdAtMs != null ? Math.round((last - createdAtMs) / 1000) : null,
    reachAgeSec: reach,
    buyBnb: +buyBnb.toFixed(4), sellBnb: +sellBnb.toFixed(4),
  };
}

(async () => {
  const t0 = Date.now();
  const db = dbManager.getClient();

  // ── 1) 实验行 ──
  const { data: expRows, error: e1 } = await db.from('experiments').select('*').eq('id', EXP).limit(1);
  if (e1) throw new Error(e1.message);
  if (!expRows || !expRows.length) throw new Error('实验不存在: ' + EXP);
  const exp = expRows[0];
  const cfg = exp.config || {};
  const bt = cfg.backtest || {};
  if (lower(bt.caseCollectionId) !== lower(COLL)) throw new Error(`实验通道不是该集合：backtest.caseCollectionId=${bt.caseCollectionId}`);

  // ── 2) 策略包 + 有效买腿（与引擎 _buildStrategyConfig 同款过滤，并与其审计段对账）──
  const { data: packRows, error: e2 } = await db.from('strategy_library').select('id,name,version,definition').eq('id', cfg.strategyId).limit(1);
  if (e2) throw new Error(e2.message);
  if (!packRows || !packRows.length) throw new Error('策略包不存在: ' + cfg.strategyId);
  const pack = packRows[0];
  const legsAll = pack.definition.buyLegs;
  const override = resolvePointTypeOverride(cfg.pointTypes);
  const activeById = effectivePointTypeActive(override);
  const bindings = assertLegPointTypeBindings(legsAll, true);
  const disabledPr = bindings.filter((b) => activeById[b.pointType] === false).map((b) => b.priority);
  const auditDisabled = ((cfg.strategyResolved || {}).pointTypes || {}).disabledLegs;
  if (Array.isArray(auditDisabled) && [...auditDisabled].sort((x, y) => x - y).join(',') !== [...disabledPr].sort((x, y) => x - y).join(',')) {
    throw new Error(`停用腿对账失配：现算 ${disabledPr.join('/')} ≠ 实验审计段 ${auditDisabled.join('/')}`);
  }
  const legsEnabled = legsAll.filter((leg) => !(leg.pointType && activeById[leg.pointType] === false));
  const legsDisabled = legsAll.filter((leg) => leg.pointType && activeById[leg.pointType] === false);
  if (legsEnabled.length + legsDisabled.length !== legsAll.length) throw new Error('有效腿 + 停用腿 ≠ 包买腿数');
  console.log(`策略包 ${pack.name} v${pack.version}｜买腿 ${legsAll.length}（有效 ${legsEnabled.length} / 停用 ${legsDisabled.length}：P${disabledPr.join('/P') || '无'}）｜实验审计段 停用 P${(auditDisabled || []).join('/P') || '无'}`);

  // ── 3) 集合成员 + profiles ──
  const { data: memberRows, error: e3, count } = await db.from('case_collection_tokens').select('*', { count: 'exact' })
    .eq('collection_id', COLL);
  if (e3) throw new Error(e3.message);
  const members = memberRows || [];
  if (count != null && count !== members.length) throw new Error(`集合成员对账失配 count=${count} 取回=${members.length}`);
  const { data: collRows } = await db.from('case_collections').select('id,name,description,created_at,updated_at').eq('id', COLL).limit(1);
  const profileBy = new Map();
  for (let i = 0; i < members.length; i += 200) {
    const batch = members.slice(i, i + 200).map((m) => m.token_address);
    const { data: profs, error: ep } = await db.from('token_profiles')
      .select('token_address, category, max_change_percent, final_change_percent, peak_mcap_usd, classifier_version')
      .in('token_address', batch);
    if (ep) throw new Error(ep.message);
    for (const p of profs || []) profileBy.set(lower(p.token_address), p);
  }

  // ── 4) 信号 / 成交 / experiment_tokens / 毕业事件 ──
  const sigs = await allById(() => db.from('strategy_signals').select('*').eq('experiment_id', EXP).eq('signal_type', 'BUY'));
  const trades = await allById(() => db.from('trades').select('*').eq('experiment_id', EXP));
  const { data: expTokRows } = await db.from('experiment_tokens').select('token_address,status').eq('experiment_id', EXP);
  const { data: gradRows, error: eg } = await db.from('case_events').select('token_address, kind, block_time')
    .eq('collection_id', COLL).eq('kind', 'graduation');
  if (eg) throw new Error(eg.message);
  const memberSet = new Set(members.map((m) => lower(m.token_address)));
  const sigsIn = sigs.filter((s) => memberSet.has(lower(s.token_address)));
  if (sigsIn.length !== sigs.length) console.log(`⚠ 实验里有 ${sigs.length - sigsIn.length} 条 BUY 信号不在集合成员内（已剔除）`);
  console.log(`信号 ${sigsIn.length} 条 BUY / 成交行 ${trades.length} / experiment_tokens ${(expTokRows || []).length} 行 / 毕业事件 ${(gradRows || []).length} 行`);

  // ── 5) 回合口径 + 引擎官方票级盈亏（逐票对账）──
  const svc = new ExperimentStatsService();
  const engineOk = (t) => t.status === 'success' || t.trade_status === 'success';
  const flagOk = (t) => t.success === true || t.success === 'true';
  const mismatch = trades.filter((t) => engineOk(t) !== flagOk(t)).length;
  if (mismatch > 0) throw new Error(`成交成功字段不一致：${mismatch} 行的 success 列 ≠ trade_status 列`);
  const okT = trades.filter(engineOk);
  const tokenAddrs = [...new Set(okT.map((t) => t.token_address))];
  const sigById = new Map(sigsIn.map((s) => [String(s.id), s]));
  const rounds = [];
  const tokenPnl = [];
  let unmatched = 0;
  for (const a of tokenAddrs) {
    const rows = okT.filter((t) => t.token_address === a);
    const official = svc.calculateTokenPnL(a, trades);
    const offPnl = official ? (official.totalReceived + official.remainingCost - official.totalSpent) : 0;
    const mine = attributeRounds(rows, (buy) => {
      const sid = buy.metadata && buy.metadata.signalId ? String(buy.metadata.signalId) : null;
      if (!sid || !sigById.has(sid)) { unmatched++; return null; }
      return { type: sid };
    });
    if (Math.abs(mine.tokenPnl - offPnl) > EPS) throw new Error(`对账失败 票 ${a}：回合口径 ${mine.tokenPnl} ≠ 引擎官方 ${offPnl}`);
    const buyMs = rows.filter((t) => t.trade_direction === 'buy' || t.trade_direction === 'BUY').map((t) => Date.parse(t.created_at));
    tokenPnl.push({
      a: lower(a), pnl: +offPnl.toFixed(6), spent: official ? official.totalSpent : 0,
      received: official ? official.totalReceived : 0, remainingCost: official ? official.remainingCost : 0,
      returnRate: official ? official.returnRate : null, rounds: mine.rounds.length,
      firstBuyMs: Math.min(...buyMs), lastTradeMs: Math.max(...rows.map((t) => Date.parse(t.created_at))),
    });
    mine.rounds.forEach((r, i) => {
      const s = sigById.get(r.type);
      rounds.push({
        a: lower(a), sigId: r.type, first: i === 0,
        type: (s && s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'unknown',
        at: null, cost: r.cost, received: r.received, remainingCost: r.remainingCost, pnl: +r.pnl.toFixed(6), roiPct: +r.roiPct.toFixed(2),
      });
    });
  }
  // 回合买入时刻 = 该回合买成交行的 created_at（成交行 metadata.signalId → 信号）
  const roundAt = {};
  for (const t of okT) {
    if (!(t.trade_direction === 'buy' || t.trade_direction === 'BUY')) continue;
    const sid = t.metadata && t.metadata.signalId ? String(t.metadata.signalId) : null;
    if (sid && roundAt[sid] === undefined) roundAt[sid] = t.created_at;
  }
  for (const r of rounds) r.at = roundAt[r.sigId] || null;
  const stats = svc.calculateStatsFromReturns(tokenAddrs.map((a) => svc.calculateTokenPnL(a, trades)).filter(Boolean));
  console.log(`引擎官方：${stats.totalTokens} 票 胜 ${stats.profitCount}（${Number(stats.winRate).toFixed(1)}%）净额 ${stats.bnbChange >= 0 ? '+' : ''}${stats.bnbChange.toFixed(4)} B 收益率 ${Number(stats.totalReturn).toFixed(2)}%｜回合 ${rounds.length}｜买成交未配信号 ${unmatched}`);

  // ── 6) tick 缓存 + 重放 ──
  const raw = await loadCacheRows(CACHE_DIR);
  const rawByToken = new Map();
  for (const r of raw) {
    const a = lower(r.token_address);
    if (!memberSet.has(a)) continue;
    if (!rawByToken.has(a)) rawByToken.set(a, []);
    rawByToken.get(a).push(r);
  }
  const metaBy = new Map();
  for (const m of members) {
    const tm = m.token_meta || {};
    if (!tm.payload || !('blockTimeIso' in tm)) throw new Error(`成员 token_meta 非正式快照形状: ${m.token_address}`);
    const payload = bt.ignoreLaunchPriceBnb === true ? { ...tm.payload, launchPriceBnb: null } : tm.payload;
    const mm = tokenMetaFromCreatePayload(tm.platform || m.platform, payload, tm.blockTimeIso || null);
    metaBy.set(lower(m.token_address), {
      symbol: mm.symbol, name: mm.name, platform: mm.platform, createdAtMs: mm.createdAtSec != null ? mm.createdAtSec * 1000 : null,
      totalSupply: mm.totalSupply, creator: mm.creator, graduationThresholdBnb: mm.graduationThresholdBnb,
      createTxHash: mm.createTxHash, launchPriceBnb: mm.launchPriceBnb,
    });
  }
  const platform = cfg.platform || 'fourmeme';
  const wsSection = platform === 'flap' ? 'flapWs' : platform === 'gang' ? 'gangWs' : 'fourmemeWs';
  const wsConfig = { ...(baseConfig[wsSection] || {}), ...(cfg[wsSection] || {}) };
  wsConfig.maxTrackedTokens = bt.maxTrackedTokens ?? 100000;
  const faPruneMaxAgeMs = bt.faPruneMaxAgeSec != null ? bt.faPruneMaxAgeSec * 1000 : 30 * 60 * 1000;
  const faPruneIntervalMs = bt.faPruneIntervalSec != null ? bt.faPruneIntervalSec * 1000 : 5 * 60 * 1000;
  const dustGate = bt.dustTickGate !== false;
  const minTickBnb = Number.isFinite(Number(wsConfig.minTickBnb)) && Number(wsConfig.minTickBnb) >= 0 ? Number(wsConfig.minTickBnb) : 0.001;

  // 名单十份：与 BacktestEngine 初始化同入口同顺序（fail-open + 留痕）
  FourMemeFactorAggregator.setMarketFeedEnabled(true);
  const loads = [
    ['smartBot', (db) => FourMemeFactorAggregator.loadSmartBotWallets(db, (wsConfig.factorParams || {}).smartBotCategory)],
    ['sniper', (db) => FourMemeFactorAggregator.loadSniperWallets(db)],
    ['copyRoster', () => FourMemeFactorAggregator.loadCopyWalletRoster()],
    ['famous', () => FourMemeFactorAggregator.loadFamousCopyWallets()],
    ['notorious', () => FourMemeFactorAggregator.loadNotoriousWallets()],
    ['smartMoney', () => FourMemeFactorAggregator.loadSmartMoneyWallets()],
    ['machine', () => FourMemeFactorAggregator.loadMachineWallets()],
    ['sybil', () => FourMemeFactorAggregator.loadSybilClusters()],
    ['cheatCrew', () => FourMemeFactorAggregator.loadCheatCrewWallets()],
    ['gmgnProfiled', () => FourMemeFactorAggregator.loadGmgnProfiledWallets()],
  ];
  const loaded = [];
  for (const [name, fn] of loads) {
    try { await fn(db); loaded.push(name); } catch (e) { console.log(`⚠ 名单 ${name} 加载失败（fail-open，同引擎）: ${e.message}`); }
  }
  const fa = new FourMemeFactorAggregator({ fourmemeWs: wsConfig, maintainClassifierTracks: false, ignoreLaunchPriceBnb: bt.ignoreLaunchPriceBnb === true }, null);
  fa.setFreshWalletProfiles(await loadFreshWalletWinrates(db));
  // preFilter（与引擎同款：每条有效买腿 condition 的 age 区间）
  const ev = new ConditionEvaluator();
  const ranges = [];
  for (const leg of legsEnabled) {
    if (!leg.condition) continue;
    const pf = ConditionEvaluator.extractBuyRangeFromCondition(leg.condition);
    if (pf) ranges.push(pf);
  }
  fa.setPreFilter(ranges.length ? ranges : null);

  // 腿表：有效腿（引擎 id = buy_<过滤后下标>_<priority>）+ 停用专属腿（只作观察）
  const legDefs = [];
  legsEnabled.forEach((leg, i) => legDefs.push({
    key: `buy_${i}_${leg.priority}`, id: leg.id || null, pr: leg.priority, pt: leg.pointType || null,
    label: leg.label || leg.description || leg.name || '', buyPhase: leg.buyPhase || null, disabled: false,
    ast: ev.parseCondition(leg.condition), condition: leg.condition,
  }));
  for (const leg of legsDisabled) legDefs.push({
    key: `off_${leg.priority}`, id: leg.id || null, pr: leg.priority, pt: leg.pointType || null,
    label: leg.label || leg.description || leg.name || '', buyPhase: leg.buyPhase || null, disabled: true,
    ast: ev.parseCondition(leg.condition), condition: leg.condition,
  });
  console.log(`名单已载 ${loaded.join(',')}｜重放腿表：${legDefs.filter((l) => !l.disabled).length} 有效 + ${legDefs.filter((l) => l.disabled).length} 停用｜尘门 ${dustGate}（< ${minTickBnb}）｜prune ${faPruneMaxAgeMs / 60000}min / 节流 ${faPruneIntervalMs / 60000}min｜preFilter 区间 ${ranges.length} 个`);

  // 引擎每 (票, 腿) 首信号时刻（按 legId 末段 = priority 对腿）
  const sigFirstBy = new Map();
  for (const s of sigsIn) {
    const a = lower(s.token_address);
    const legId = (s.metadata && s.metadata.signalGate && s.metadata.signalGate.legId) || '';
    const pr = Number(String(legId).split('_').pop());
    if (!Number.isFinite(pr)) continue;
    const k = `${a}|${pr}`;
    const ms = Date.parse(s.created_at);
    if (!sigFirstBy.has(k) || ms < sigFirstBy.get(k)) sigFirstBy.set(k, ms);
  }
  // 首买时刻（之后状态含持仓，不再比对）
  const firstBuyBy = new Map();
  for (const r of tokenPnl) firstBuyBy.set(r.a, r.firstBuyMs);

  // prune 保护集：持仓区间 [首买, 末笔成交] ∪ 尚未消费的毕业事件
  const heldBy = new Map();
  for (const r of tokenPnl) heldBy.set(r.a, [r.firstBuyMs, r.lastTradeMs]);
  const gradEvts = (gradRows || []).map((g) => ({ a: lower(g.token_address), ms: Date.parse(g.block_time) })).filter((g) => Number.isFinite(g.ms)).sort((x, y) => x.ms - y.ms);

  const pendingBy = new Map(); // a → Set(腿下标)
  for (const m of members) {
    const a = lower(m.token_address);
    if (rawByToken.has(a)) pendingBy.set(a, new Set(legDefs.map((_, i) => i)));
  }
  const hits = [];
  const seen = new Set();
  let lastSnapshotTs = null;
  let lastFaPruneTs = null;
  let gradIdx = 0;
  let pruned = 0;
  let dustSkipped = 0;
  let built = 0;
  let reflow = 0;
  let fed = 0;
  const t1 = Date.now();
  for (const row of raw) {
    const a = lower(row.token_address);
    if (!memberSet.has(a)) continue;
    const meta = metaBy.get(a);
    if (!meta) continue;
    const tickTs = row._ts;
    // ── 快照桶 + prune（与引擎同摆位：先于本 tick 的注册与喂因子）──
    if (lastSnapshotTs === null || tickTs - lastSnapshotTs >= SNAPSHOT_INTERVAL_MS) {
      lastSnapshotTs = tickTs;
      if (faPruneMaxAgeMs > 0 && (lastFaPruneTs === null || tickTs - lastFaPruneTs >= faPruneIntervalMs)) {
        lastFaPruneTs = tickTs;
        while (gradIdx < gradEvts.length && gradEvts[gradIdx].ms <= tickTs) gradIdx++;
        const protectedSet = new Set();
        for (let i = gradIdx; i < gradEvts.length; i++) protectedSet.add(gradEvts[i].a);
        for (const [h, iv] of heldBy) if (iv[0] <= tickTs && tickTs <= iv[1]) protectedSet.add(h);
        pruned += fa.pruneStaleTokens(faPruneMaxAgeMs, protectedSet, tickTs);
      }
    }
    // ── 首见注册 / 复流重注册（九键，BacktestEngine._registerToken 同款）──
    const reg = {
      createdAtMs: (meta.createdAtMs != null && Number.isFinite(meta.createdAtMs)) ? meta.createdAtMs : Math.floor(tickTs / 1000) * 1000,
      totalSupply: meta.totalSupply || 0, symbol: meta.symbol || '', creatorAddress: meta.creator || null,
      createTxHash: meta.createTxHash || null, platform: row.platform || null,
      graduationThresholdBnb: meta.graduationThresholdBnb ?? null, launchPriceBnb: meta.launchPriceBnb ?? null,
    };
    if (!seen.has(a)) {
      fa.registerToken(a, reg);
      seen.add(a);
    } else if (faPruneMaxAgeMs > 0 && !fa.getTokenState(a)) {
      fa.registerToken(a, reg);
      reflow++;
    }
    // ── 尘 tick 门 + 喂因子 ──
    if (dustGate && Number(row.bnb_amount) < minTickBnb) {
      dustSkipped++;
    } else {
      fa.processTick(rowToTick(row), { emitFactors: false });
      fed++;
    }
    // ── 评估（有信号的票：首买之前才比对；零信号票：全程）──
    const pend = pendingBy.get(a);
    if (!pend || pend.size === 0) continue;
    const fb = firstBuyBy.get(a);
    if (fb !== undefined && tickTs > fb) { pend.clear(); continue; }
    const f = fa.buildFactorMap(a, tickTs);
    if (!f) continue;
    built++;
    const get = (k) => { const v = f.get ? f.get(k) : f[k]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
    for (const li of [...pend]) {
      const d = legDefs[li];
      let pass = false;
      try { pass = ev.evaluate(d.ast, f) === true; } catch (e) { pass = false; }
      if (!pass) continue;
      pend.delete(li);
      hits.push({
        a, legKey: d.key, pr: d.pr, pt: d.pt, disabled: d.disabled, buyPhase: d.buyPhase, ts: row.block_time, ms: tickTs,
        ageSec: get('tokenAgeSec'), curVs: get('currentVsLaunchPct'), mcap: get('marketCap'), actTotalBnb: get('actTotalBnb'),
        sinceLaunchTrades: get('sinceLaunchTrades'), priceBnb: get('currentPriceBnb'),
      });
    }
  }
  FourMemeFactorAggregator.setMarketFeedEnabled(false);
  console.log(`重放：tick ${raw.length} 行 / ${rawByToken.size} 票｜喂 FA ${fed} 行｜尘 tick 跳过 ${dustSkipped}｜prune ${pruned} 票次｜复流重注册 ${reflow} 次｜构建因子表 ${built} 次｜首命中 ${hits.length} 条｜耗时 ${((Date.now() - t1) / 1000).toFixed(1)}s`);

  const descBy = new Map();
  for (const m of members) {
    const a = lower(m.token_address);
    const mm = metaBy.get(a);
    descBy.set(a, describeToken(rawByToken.get(a) || [], mm ? mm.createdAtMs : null));
  }

  const strip = ({ ast, condition, ...r }) => r;
  const out = {
    at: new Date().toISOString(),
    versions: { pt: PTR.POINT_TYPE_VERSION, fp: FPC.FACTOR_PREBUY_VERSION, spt: SPT.SELL_POINT_TYPE_VERSION, listsLoaded: loaded },
    exp: {
      id: exp.id, status: exp.status, trading_mode: exp.trading_mode, name: exp.name ?? exp.experiment_name ?? null,
      created_at: exp.created_at, started_at: exp.started_at, stopped_at: exp.stopped_at, row: exp, config: cfg, stats,
    },
    collection: collRows && collRows[0] ? collRows[0] : null,
    pack: { id: pack.id, name: pack.name, version: pack.version, definition: pack.definition },
    legs: {
      enabled: legDefs.filter((l) => !l.disabled).map(strip),
      disabled: legDefs.filter((l) => l.disabled).map(strip),
      activeTypes: Object.keys(activeById).filter((k) => activeById[k] === true),
      inactiveTypes: Object.keys(activeById).filter((k) => activeById[k] === false),
    },
    replayParams: {
      wsSection, dustGate, minTickBnb, faPruneMaxAgeMs, faPruneIntervalMs, pruned, reflow, fed, dustSkipped, built,
      buySignalMaxPerToken: wsConfig.buySignalMaxPerToken ?? null, buySignalCooldownMs: wsConfig.buySignalCooldownMs ?? null,
      signalDebounceMs: wsConfig.signalDebounceMs ?? null, signalDebounceMaxWaitMs: wsConfig.signalDebounceMaxWaitMs ?? null,
      blockClock: bt.blockClock !== false, factorParams: wsConfig.factorParams || null,
    },
    members: members.map((m) => {
      const a = lower(m.token_address);
      const meta = metaBy.get(a);
      return {
        a, platform: m.platform, note: m.note || '', sync_state: m.sync_state, tick_count: m.tick_count,
        last_synced_at: m.last_synced_at, added_at: m.added_at,
        symbol: meta ? meta.symbol : '', createdAtMs: meta ? meta.createdAtMs : null, profile: profileBy.get(a) || null,
        expTokenStatus: (expTokRows || []).find((r) => lower(r.token_address) === a)?.status ?? null,
        desc: descBy.get(a) || null, cacheTicks: (rawByToken.get(a) || []).length,
      };
    }),
    signals: sigsIn, trades, rounds, tokenPnl,
    sigFirstBy: [...sigFirstBy.entries()].map(([k, ms]) => ({ k, ms })),
    hits, graduation: gradEvts,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`GD_RECALL_OK ${OUT}｜成员 ${members.length}｜信号 ${sigsIn.length}｜成交票 ${tokenPnl.length}｜回合 ${rounds.length}｜重放首命中 ${hits.length}｜总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
})().then(() => process.exit(0)).catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
