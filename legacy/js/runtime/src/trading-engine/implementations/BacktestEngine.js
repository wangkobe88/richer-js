/**
 * BacktestEngine（wss_price_ticks tick 回放版，Phase 4 重写）
 *
 * 数据源：源实验的 wss_price_ticks（全网 tick 留存，按 experiment_id 归属）
 *        + experiment_tokens（代币元数据：created_at / totalSupply / creator）。
 * 回放管线与实时 FourMemeWssTradingEngine 共享同一套组件与语义：
 *   FourMemeFactorAggregator.processTick（因子增量）→ StrategyEngine 分腿评估
 *   （actionFilter）→ PreBuyCheckService → PortfolioManager 虚拟记账 →
 *   TokenPool 状态推进 → TickDebouncer 买评估去抖（virtual 虚拟时钟模式）。
 *
 * 时钟：全程虚拟时钟（tick.block_time 驱动）。debounce 触发、信号/交易时间戳、
 * 持仓时长、组合快照节奏均以回放时点计算，与实时引擎在同一数据上的决策对齐
 * （parity：同 tick 同因子同策略，差异仅剩 debounce 触发边界的采样粒度）。
 *
 * 产物：strategy_signals / trades / experiment_tokens / portfolio_snapshots，
 *       终态 completed（失败 failed）。不写 experiment_time_series_data
 *       （回测从 tick 重算因子，时序表是实时引擎的 30s 快照产物）。
 *
 * 与旧回测引擎（experiment_time_series_data 轮次回放）的差异：
 *   - 数据源换为 tick 级（AVE 时代旧实验的时序数据不再是回测源，历史行不删）
 *   - 叙事评级直调（同实时引擎 narrativeCallCondition）：analyze 用当前语料分析
 *     历史 token（时序穿越），绝对收益不代表当时实时可得，结论看相对增量
 *   - C84 新模型腿（2026-10-17，narrativeTriggerCondition）：发起/重试轮状态机是
 *     实时引擎语义，回测无状态机——rating 预载为 FA token 常量（同上时序穿越
 *     声明）、retryDue 恒 0、fire 直调仅为取 gmgnRisk 快照
 */

const { TradingMode, EngineStatus } = require('../interfaces/ITradingEngine');
const { AbstractTradingEngine } = require('../core/AbstractTradingEngine');
const EP = require('../core/entry-premise');
const { isStallSellLeg, classifyExitKind, DEFAULT_STALLED_SCAN_AFTER_SEC, stallTriggerContext } = require('../core/stall-sell-leg');
const { BURST_COOLDOWN_DEFAULTS, evaluateBurstCooldown } = require('../core/burst-cooldown-exit');
// T263 卖腿去抖口径（腿级显式配置，无引擎级缺省）：分流结论 / 留痕段 / 启动摘要
const {
  resolveSellLegDebounce, sellDebounceBypassTrace, sellDebounceFireTrace, summarizeSellLegDebounce,
  sellDebouncerCtorParams, retiredSellDebounceKeys, maxSellDebounceMs,
} = require('../core/sell-debounce');
const { createReplayYielder } = require('../core/replay-yield');
const { ExperimentDataService } = require('../../web/services/ExperimentDataService');
const { ExperimentStatsService } = require('../../web/services/ExperimentStatsService');
const Logger = require('../../services/logger');
const Decimal = require('decimal.js');

const baseConfig = require('../../../config/default.json');
const crypto = require('crypto');

function sha1Hex(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex');
}

// 永久阻断条件编译缓存（批次 4c）：key=jsExpr\0keys（形参列表决定 fn），命中免每
// tick new Function。FIFO 1000 上限纯防呆（实际条目数=distinct(条件,键集)，极小）
const _permBlockFnCache = new Map();

const TICK_PAGE_SIZE = 500;       // keyset 分页页大小（单 token 长尾路径；必须 < Supabase
                                  // 默认 max rows 1000，否则响应被服务端截断、终止条件误判）
const TICK_UNORDERED_LIMIT = 1000; // 无序合一拉取上限（对齐 Supabase max rows 硬上限——
                                  // 服务端 max-rows 截断恰在此值，limit 再大也拿不到更多）
const MAX_TICK_PAGES = 2000;      // 分页保护上限（全局累计 100 万 tick）
const TOKEN_CHUNK_SIZE = 50;      // .in 批大小（探针 + 数据装载合一请求共用）。2026-10-09
                                  // 沿革：in(N)+gt(id)+ORDER BY id+limit 形状 planner 稳定选
                                  // id 顺序扫（36a2c12a 四启全死于 8s statement timeout，页级
                                  // 重试 3 次仍死=计划本身坏，与 (token,platform,id) 索引无关）；
                                  // 无序形状（无 ORDER BY）无 top-k 可贪、稳定走 token 索引
                                  //（探针 LIMIT 1 / count exact 实测皆 <100ms），装载已切锚定
                                  // 无序拉取（_fetchPlatformTicksRows）
const PAGE_ATTEMPTS = 3;          // 单页拉取重试上限（探针 PROBE_ATTEMPTS 同款；连续失败 throw）
const LOAD_POOL_CONCURRENCY = 5;  // 装载段批并发（P5，2026-10-12）：探针/fetch 外层 chunk/
                                  // graduation 三处共用（perf6 实测 fourmeme 探针 152s + fetch
                                  // 92s 全是 1915 批串行 RTT，flap 同构；5 与 P3d 龙头
                                  // candidateConcurrency 同值，对同一 Supabase 已实证安全）
const SNAPSHOT_INTERVAL_MS = 30 * 1000; // 组合快照虚拟时间桶（对齐实时引擎 30s）
// ticks 拉取列清单单一事实源：拉取查询与 BacktestTickCache columnsTag 同源
//（列变更时旧缓存自动判废重拉，不静默缺列）
// quote_token（2026-11-08 发行价口径修正）：flap 非 BNB 计价盘行级标记——FA
// state.quoteToken write-once 捕获 → 毕业阈值学习（per-quote）/PCS 二跳路由消费；
// curVs 常量锚 2026-11-09 起 quote 盘同 FL 常量不再分流。加列=tick 缓存
// columnsTag 漂移全量重拉一次（设计内）
const TICK_SELECT_COLUMNS = 'id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform, quote_token';

/**
 * 回放排序比较函数：链上真序 (block_number, log_index)，id 仅作最终 tie-breaker
 * （log_index 是区块内日志索引，(block_number, log_index) 全局唯一；id 只保证排序
 * 确定性）。2026-10-08 凑凑 0x8ea2…7777 案：原 raw.sort(id) 的 bigserial 分配序
 * ≠提交序——watcher 延迟落库让 07:45:38 的峰行 id 反而小于 07:45:35 的行，回放
 * 把未来 3 秒的峰提前喂进 FA 价格史，P11 据此算出回撤 -35% 提前全清（真实时序
 * 该刻峰值利润仅 +8.7% 不触发）。链上真序是回测有效性的前提。
 */

/**
 * 单票 token 集限定纯函数（2026-11-08 m4ga-v12 案用户裁定「只回测一个代币，只取
 * 这一个代币的数据」）：backtest.tokenAddresses 在场时把源实验 experiment_tokens
 * 元数据 Map 就地裁剪到该子集（_tokenMeta 是 token 集合唯一真相源——ticks 装载/
 * graduation/叙事预载全下游，单点裁剪即全链生效）。返回 { before, kept, removed,
 * missing }；missing=限定地址不在源表（调用方 loud warn 该地址将零 ticks 零信号，
 * 绝不静默）。地址比较恒小写归一。
 */
function filterTokenMetaByAddresses(metaMap, addresses) {
  const want = new Set((addresses || []).filter((a) => typeof a === 'string' && a).map((a) => a.toLowerCase()));
  const before = metaMap.size;
  const keyHit = new Map(); // lowerKey → 原键（DB 行恒小写，防御混大写键）
  for (const key of metaMap.keys()) keyHit.set(String(key).toLowerCase(), key);
  const missing = [];
  for (const a of want) if (!keyHit.has(a)) missing.push(a);
  let removed = 0;
  for (const [lowerKey, key] of keyHit) {
    if (!want.has(lowerKey)) { metaMap.delete(key); removed++; }
  }
  return { before, kept: metaMap.size, removed, missing: missing.sort() };
}

/**
 * 单票 token 集限定行级过滤（m4ga-v12 案二修 2026-11-08，59e77601 现场）：仅裁
 * _tokenMeta 不够——BacktestTickCache FRESH/STALE 命中返回缓存文件**全量行**
 *（getOrFetch 的 addresses 参数只做 meta.tokenCount 诊断，不参与行过滤；缓存文件
 * 按源实验粒度存全量供多实验共用）。首版单票实验 m4ga-v12s 实录：token 集限定
 * warn 打出「3629 票 → 1 票」但 ticks 装载 source=fresh 77429 行（污染版首跑 MISS
 * 写下的全量缓存），80 票照进主循环。修复=装载出口统一行级过滤，覆盖缓存/直拉
 * 两路径（直拉 fetchRows 本就按 addresses 拉取，此处幂等零差异）。filter 为空
 * 返回原数组引用（宽窗口实验零开销零拷贝）。
 */
function filterTickRowsByTokenSet(rows, filter) {
  if (!Array.isArray(filter) || !filter.length) return rows;
  const want = new Set(filter.map((a) => String(a).toLowerCase()));
  const out = [];
  for (const r of rows || []) {
    if (want.has(String((r && r.token_address) || '').toLowerCase())) out.push(r);
  }
  return out;
}

/**
 * 时间范围通道缓存 scope key（2026-11-15 回测双通道改造）：无源实验的新实验以
 * 窗口派生 key 代替 sourceExperimentId 作 BacktestTickCache 目录名。规范化走
 * ms→toISOString 单一出口（等价输入映射同一 key，防同窗分裂）；`win-` 前缀与
 * UUID 目录名无碰撞。注意 key 语义=缓存分组标识非时间过滤（ticks 窗口过滤
 * 仍是 _startTimeFilter/_endTimeFilter 内存口径，缓存「存全量、运行期过滤」
 * 语义不变）——同窗口克隆/对照实验共用一份缓存文件（保持主工作流效率）。
 */
/**
 * T148b 回测门链内存拉数（2026-11-16 前视+性能双修）：per-token 索引上按
 * anchorMs as-of 截窗（线性回扫）+ DB 路径逐位一致形状——tail 拉数帽（pullLimit
 * 3000）满帽补 head（headLimit 300 首段，launch 窗）去重拼接；返回
 * {rows, anchorTickCount, capped}（服务端 Array.isArray(mem.rows) 契约——
 * T148 首版返回裸数组=mem 恒 miss → 每次 600ms settle sleep+DB 查询=bt-v137
 * 50min 慢的根因；且服务端漏传 anchorMs=全窗口行含未来 ticks 前视。两处已修）。
 */
/**
 * 给回放 tick 对象补 block_time（T266 事故修复，2026-11-30）。
 * 事故现场：_loadWssTicks 组装的 tick 对象只带 timestamp、不带 block_time；TpaGateService 的钱包索引按
 * `t.block_time` 取时间（_fetchWalletTicksBatch 的 as-of 截窗 + buildProfileFromTicks 的 age / 砸盘段判定）——
 * 缺字段的行 `new Date(undefined)` = NaN，比较恒 false → 被静默过滤。只有被门层 memPullTicksFromIndex
 * （T148d）就地补过的行可见 → 钱包画像只剩「已出过买信号的票」上的 ticks，其余恒空。T264 / T266 的全部
 * 回测 TPA 臂（集合窗 389/390 拦、w1003 评估 453 票仅放行 3）都建立在这份残缺画像上。
 * live / virtual 不受影响（ingestWalletTick / preloadRecentWalletTicks 喂的是落表行形状，带 block_time）。
 * 格式与 T148d 同款（timestamp → ISO）；FA 只读 timestamp，零影响。
 * @param {Array<Object>} ticks 回放 tick 对象（就地补写）
 * @returns {number} 补写行数
 */
function ensureTicksBlockTime(ticks) {
  let n = 0;
  for (const t of ticks) {
    if (!t.block_time && t.timestamp != null) {
      t.block_time = new Date(t.timestamp).toISOString();
      n++;
    }
  }
  return n;
}

function memPullTicksFromIndex(index, tokenAddress, anchorMs) {
  const token = String(tokenAddress || '').toLowerCase();
  const rows = index ? index.get(token) : null;
  if (!rows || !rows.length) return { rows: [], anchorTickCount: 0, capped: false };
  // anchorMs 缺席=全量（回放主循环恒传 nowTs，缺席=防御形状）。
  // 行按链序装载、时间键单调不减（vt/timestamp 均随块前进），按时间键做上界二分：
  // 每个信号的锚点常远离末行（未来 tick 很多），线性回扫在长票上会白白扫完整个未来段。
  let cut = rows.length;
  if (anchorMs && Number.isFinite(anchorMs) && anchorMs > 0) {
    // T148c（2026-11-17 mem miss 根因修复）：用 timestamp（毫秒数字，主循环保证
    // 存在）替代 block_time（字符串）——tick 对象在引擎装载管线中不带 block_time
    // 属性（cache 行有但 _ticks 数组的变换对象没有），字符串比较 undefined<=iso
    // 恒 false → 全部行被过滤 → miss → 600ms sleep × 259 次/2h = 155s 性能损失
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      // T308 续：亚秒块时钟开着时行上带 vt（块级时刻）——按它截，否则同秒的后续块（timestamp 同为
      // 整秒）会被整秒 anchor 提前拉进来；行上没有 vt（时钟关 / 实时注入的行）回落 timestamp
      const ts = rows[mid].vt ?? rows[mid].timestamp
        ?? (rows[mid].block_time ? Date.parse(rows[mid].block_time) : Infinity);
      // 缺失/不可解析按 Infinity 处理（不满足 ts <= anchor → 排除）
      if (ts <= anchorMs) lo = mid + 1;
      else hi = mid;
    }
    cut = lo;
  }
  const asOf = rows.slice(0, cut);
  // T148d：索引行缺 block_time（引擎装载管线只留 timestamp）——cheat/BP 快照
  // 构建器需要 block_time 做时间分析，缺失导致分析全偏=cheat 门 100% 拒绝。
  // 从 timestamp 重建（toISOString 格式，语义等价 DB 的 +00:00 格式）。
  for (const r of asOf) {
    if (!r.block_time && r.timestamp != null) {
      r.block_time = new Date(r.timestamp).toISOString();
    }
  }
  const PULL_LIMIT = 3000, HEAD_LIMIT = 300;
  if (asOf.length <= PULL_LIMIT) {
    return { rows: asOf, anchorTickCount: asOf.length, capped: false };
  }
  const tail = asOf.slice(asOf.length - PULL_LIMIT);
  const headOnly = rows.slice(0, HEAD_LIMIT); // 索引升序=链上真序，head 恒早于 tail
  const seen = new Set(tail.map((r) => `${r.block_number}:${r.log_index}`));
  const head = headOnly.filter((r) => !seen.has(`${r.block_number}:${r.log_index}`));
  return { rows: head.concat(tail), anchorTickCount: tail.length, capped: true };
}

function buildWindowCacheScopeKey(startMs, endMs) {
  const compact = (ms) => new Date(ms).toISOString().toLowerCase().replace(/[^a-z0-9]/g, '');
  return `win-${compact(startMs)}_${compact(endMs)}`;
}

/**
 * Case 集合通道缓存 scope key（2026-11-20）：`case-<collectionId>`（uuid 小写）。
 * 对 cache 是不透明目录名——同集合克隆/对照实验共用一份缓存（data/tick-cache/
 * backtest/case-<uuid>/<platform>.jsonl.gz）；同集合补拉新数据后探针走 STALE
 * 增量（case_ticks id=IDENTITY 插入序单调，DDL 头注裁定 1）。
 */
function buildCaseCacheScopeKey(collectionId) {
  return `case-${String(collectionId).toLowerCase()}`;
}

function compareByChainOrder(a, b) {
  return (a.block_number - b.block_number) || (a.log_index - b.log_index) || (a.id - b.id);
}

class BacktestEngine extends AbstractTradingEngine {
  constructor(options = {}) {
    super({
      id: `backtest_${Date.now()}`,
      name: 'Fourmeme Backtest Engine (tick replay)',
      mode: TradingMode.BACKTEST,
      blockchain: 'bsc',
      ...options
    });

    this._sourceExperimentId = null;
    this._tickCacheScopeKey = null;     // 时间范围通道缓存键（win-<start>_<end>；_initializeDataSources 新通道分支赋值）
    this._ticks = [];
    this._tokenMeta = new Map();        // tokenAddress → { symbol, name, createdAtSec, totalSupply, creator }
    this._seenTokens = new Set();       // 已落库 experiment_tokens 的 tokenAddress
    this._buyingTokens = new Set();     // 买路径执行中防重入
    this._sellingTokens = new Set();    // 卖路径执行中防重入
    this._tokenBlacklist = new Map();   // 永久阻断
    this._routerGateState = new Map();  // router 门观察史 tokenAddress → { lowSideSeen, outCount }（pre-check/router-gate-state.js；回放逐 fire 累计与实时同源）
    this._lastSnapshotTs = null;        // 上一个组合快照的虚拟时刻
    this._inflightEvals = new Set();    // 回放中 fire-and-forget 的评估 promise（买评估/卖去抖 fire；drain 用）
    // 回放主循环事件循环协同让出（T253 写库挂起事故修复：纯微任务链饿死事件循环，
    // 挂起的落库 fetch/定时器排不上 → 72s 超时丢行；机制与事故现场见 core/replay-yield.js）
    this._replayYield = createReplayYielder();
    this._finalStatusSet = false;       // 回放终态已写（stop 保护用）

    // T117 signalGateReal 门链字段（2026-11-07 受控解禁；_initializeDataSources
    // 读 config 后 _signalGateReal=true 才构造服务）。门链方法本体在
    // core/AbstractTradingEngine（与实时引擎单一真相源）；字段形状对齐 FourMeme
    // ctor——缺省 null/空集=非 signalGateReal 实验零交互
    this._signalGateReal = false;
    this._cheatCheckService = null;
    this._buyPointCheckService = null;
    this._cheatGateAwaitMs = 15000;
    this._bpGateAwaitMs = 15000;
    this._cheatBlockedTokens = new Set();
    this._cheatProjectedTokens = new Set();
    this._signalSourceTriggerCounts = new Map();
    this._signalSourceLastTriggerAt = new Map();
    // T132 signalGate 触发腿 per-tick 评估排除集缓存（基类 _signalGatePerTickExcludedIds）
    this._sgPerTickExcludedIds = undefined;

    // graduation 事件回放（2026-10-10 虚拟↔回测一致性对齐，a21fa102 CZ 毕业票案）：
    // 毕业后 token ticks 停止，虚拟引擎有事件驱动全清（_handleGraduation →
    // _emitGraduationSell，断流前最后可靠价落袋），回测缺事件流时毕业持仓只能靠
    // 回放结束强平——同 token 同策略下卖出路径系统性分叉。此处从 wss_events
    // kind='graduation' 拉事件，按 tsMs 插入 tick 流回放（消费点/买入补卖/幂等
    // 标记后置三挂点对齐虚拟引擎，见各方法注释）
    this._graduationEvents = [];        // { token, tsMs, fundsBnb } 按 tsMs 升序
    this._gradEvtIdx = 0;               // 消费指针（卖出失败不推进 = 下轮重试，虚拟扫描兜底等价物）
    this._graduationSoldTokens = new Set(); // 幂等标记（后置到卖出成功，虚拟竞态修复同款）
    this._graduatedTokens = new Set();  // 事件已到达集合（买入成功点补卖判据——先于 FA 注册的边缘）

    // pumpfun 回迁批 2 闩锁 + 卖出确认去抖（token 级降维，语义同实时引擎）
    this._tokenLocks = new Set();       // 止损闩锁：lockTokenAfterSell 卖腿成交 → 该 token 永久禁买
    this._cumLossTotals = new Map();    // token → 已平仓轮 profitPercent 累计（盈亏同记）
    this._cumLossLockPct = null;        // 累亏闩锁阈值（卖腿 cumulativeLossLockPct 多腿取最严；null=未配置）
    this._maxSellDebounceMs = 0;        // 确认窗卖腿的最大冻结时间（T263 腿级配置；回放收尾 pending 到期用，_initializeDataSources 按包重读）
    // E5 多卖腿轮账本：tokenAddress → { buyUsd, sellUsdGross, buyTime, legCount }（记账货币 USD，
    // 与 trades 表同口径）。买入成功登记，每卖腿累计（含回放结束强平腿）；全清时
    // addCompletedPair 一次记整轮 pnl=Σ卖-买
    this._roundLedger = new Map();
    // 卡牌仓位（迁自 rich-js）：addr → 该 token 当前卡数。机制关闭时恒空 Map（零开销）；
    // 买/卖腿只在 positionManagement.perCardBNB 启用时读写（详见 _initializeDataSources）
    this._tokenCards = new Map();
    this._perCardBNB = null;
    this._cardsEnabled = false;

    this.initialBalance = 100;
    this._tradeAmount = 0.1;
    this._permanentBlockCondition = null;

    this.metrics = {
      totalTrades: 0,
      successfulTrades: 0,
      failedTrades: 0,
      totalSignals: 0,
      executedSignals: 0,
      processedDataPoints: 0,
      debounceFired: 0,
      debounceSuppressed: 0,
    };

    this.dataService = new ExperimentDataService();
    this.logger = new Logger({ dir: './logs', experimentId: null });
  }

  // ==================== 抽象方法实现 ====================

  async _updateComponentLoggers() {
    this.logger.setExperimentId(this._experimentId);
  }

  /**
   * 重写：backtest.initialBalance 必须在 base 创建 portfolio（_initializeComponents
   * 内）之前生效——base 用 this.initialBalance 建组合，配置若在 _initializeDataSources
   * 才读则为时已晚（旧回测引擎的既有缺陷，此处修正）。
   */
  async _initializeComponents() {
    const btConfig = this._experiment?.config?.backtest || {};
    if (btConfig.initialBalance) {
      this.initialBalance = btConfig.initialBalance;
    }
    await super._initializeComponents();
  }

  async _initializeDataSources() {
    // 1. 回测配置
    // token 宇宙双通道（2026-11-15 用户需求「回测实验不绑定虚拟实验，只选数据时间
    // 范围」；ticks 直连后源实验只剩提供 token 集一个实质作用）：
    //   旧通道=sourceExperimentId 在场 → experiment_tokens（存量 bt-v* 照常重跑，
    //   复制链经 hidden input 保真透传）；
    //   新通道=无源 id 且 startTime+endTime 均在 → 窗口内 wss_events token_create
    //   派生 token 集（与源实验口径语义等价：源实验集=其运行期间新创建的票）。
    // 起止必填 fail-fast；两口径皆缺=配置错误拒启。
    const backtestConfig = this._experiment.config?.backtest || {};
    this._sourceExperimentId = backtestConfig.sourceExperimentId;
    // 每票真实发行价 P₀ 忽略开关（A/B 对比 before 侧）：true=回测不载入 launchPriceBnb
    // （tokenMeta 置 null）→ FA/BP/CD 全回落平台常量，模拟旧口径；同时透传给 FA
    // 关掉 flap 惰性拟合（否则拟合会把 P₀ 重新落回 state 破坏对比）。
    this._ignoreLaunchPriceBnb = backtestConfig.ignoreLaunchPriceBnb === true;
    // Case 集合通道（2026-11-20 Case 集合管理系统）：backtest.caseCollectionId
    // 在场=代币宇宙取自集合成员快照（case_collection_tokens.token_meta），
    // ticks 改读集合专属副本表 case_ticks（快照语义：原 wss_price_ticks 被清理/
    // 删实验级联不影响 Case 资产）。与 sourceExperimentId 互斥 fail-fast（口径
    // 歧义防呆）；startTime/endTime 为可选回放窗（缺省全量——_startTimeFilter/
    // _endTimeFilter 与 _loadGraduationEvents 过滤均已 null-safe）。
    this._caseCollectionId = backtestConfig.caseCollectionId || null;
    this._casePlatforms = null;
    if (this._caseCollectionId) {
      if (this._sourceExperimentId) {
        throw new Error('backtest.caseCollectionId 与 sourceExperimentId 互斥（Case 集合通道 vs 源实验通道，同时配置=口径歧义）');
      }
      const caseSupabase = this._getClient();
      const { data: col, error: colErr } = await caseSupabase
        .from('case_collections').select('id, name').eq('id', this._caseCollectionId).maybeSingle();
      if (colErr) throw new Error(`读取 Case 集合失败: ${colErr.message}`);
      if (!col) throw new Error(`Case 集合不存在: ${this._caseCollectionId}`);
      const { data: members, error: mErr } = await caseSupabase
        .from('case_collection_tokens')
        .select('token_address, platform, sync_state')
        .eq('collection_id', this._caseCollectionId)
        .limit(1000);
      if (mErr) throw new Error(`读取 Case 集合成员失败: ${mErr.message}`);
      if (!members || !members.length) {
        throw new Error(`Case 集合为空（集合是显式资产，空集=配置错误，区别于窗口通道空集合法形状）: ${col.name}`);
      }
      // 未 synced 成员=回测将缺数据（比窗口通道漏票更隐蔽——集合是用户显式圈定
      // 的资产），显式豁免键放行（对齐 tokenAddresses 空数组 fail-fast 风格）
      const notSynced = members.filter((m) => m.sync_state !== 'synced');
      if (notSynced.length && backtestConfig.allowPartialCaseSync !== true) {
        const sample = notSynced.slice(0, 5).map((m) => m.token_address).join(', ');
        throw new Error(`Case 集合含 ${notSynced.length} 个未同步成员（${sample}${notSynced.length > 5 ? ' …' : ''}）——回测将缺该部分数据；确认接受请显式配 backtest.allowPartialCaseSync=true`);
      }
      // 平台并集覆盖 _platforms（免手动选错平台；代币级 platform 仍以行级/tick 级为权威）
      this._casePlatforms = [...new Set(members.map((m) => m.platform))];
      this._caseCollectionName = col.name;
      this._tickCacheScopeKey = buildCaseCacheScopeKey(this._caseCollectionId);
      this.logger.info(this._experimentId, 'BacktestEngine',
        `📊 Case 集合通道: ${col.name}（${members.length} 票，平台并集=${this._casePlatforms.join(',')}，未同步=${notSynced.length}${backtestConfig.allowPartialCaseSync === true ? '（allowPartialCaseSync 豁免）' : ''}）`);
    }
    if (!this._sourceExperimentId && !this._caseCollectionId) {
      const startMs = backtestConfig.startTime ? new Date(backtestConfig.startTime).getTime() : null;
      const endMs = backtestConfig.endTime ? new Date(backtestConfig.endTime).getTime() : null;
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        throw new Error('回测实验缺少 token 集口径：需 sourceExperimentId（旧通道）或 startTime+endTime（新通道，二者必填）');
      }
      if (startMs >= endMs) {
        throw new Error(`backtest.startTime 必须早于 endTime: ${backtestConfig.startTime} >= ${backtestConfig.endTime}`);
      }
      this._tickCacheScopeKey = buildWindowCacheScopeKey(startMs, endMs);
    }
    this._startTimeFilter = backtestConfig.startTime ? new Date(backtestConfig.startTime).getTime() : null;
    this._endTimeFilter = backtestConfig.endTime ? new Date(backtestConfig.endTime).getTime() : null;

    // T117 signalGateReal（2026-11-07 受控解禁「门在回测恒拒」2026-11-05 裁定）：
    // signalGate 腿回测真调门链（cheat 16 题+BP 题集 Jev）。缺省 false=恒拒现状
    // （其它回测实验零影响）；=true 时门链服务 persist:false 隔离注入（禁写
    // cheat_detection/buy_point_analyses 全局表+禁读生产 bootstrap，防污染生产
    // 判定域）+ 挂点 anchorMs=信号 fire 虚拟时刻（service DB 拉数 lte 截窗，
    // 防 DB 全史前视）
    this._signalGateReal = backtestConfig.signalGateReal === true;

    // 回测 normal 信号落库开关（2026-12-17 用户裁定：多数实验不关心 normal 信号，
    // 只有少数实验关心——实验层配置项，缺省不写 normal（点位类型兜底=未归入任何
    // 点位类型、丢弃不交易）信号行，必要时候在实验 config.backtest.writeNormalSignals
    // 设 true 打开（仍写 strategy_signals 行供 normal 桶分析）。仅跳过 strategy_signals
    // 行：触发记账（_sgRecordTrigger）/指标计数（totalSignals）/日志/回放结果零变化。
    this._writeNormalSignals = backtestConfig.writeNormalSignals === true;

    // 单票 token 集限定（2026-11-08 m4ga-v12 案用户裁定「只回测一个代币，只取这
    // 一个代币的数据」）：backtest.tokenAddresses 显式数组在场=源实验
    // experiment_tokens 裁剪到该子集——单 case 回测不再连带源实验全量 token
    //（bp46 谱系基底 token 表数百票，45min 窗口一筛 80 票同跑=Jev 配额浪费+
    // 共享资金池争抢污染目标票成交）。缺省 null=全量现状 bit 不变（宽窗口
    // 对比实验零影响）；显式空数组=配置错误 fail-fast 拒启（防静默退化全量误跑）
    if (Array.isArray(backtestConfig.tokenAddresses)) {
      const addrList = backtestConfig.tokenAddresses
        .map((a) => String(a).toLowerCase()).filter(Boolean);
      if (!addrList.length) {
        throw new Error('backtest.tokenAddresses 显式配置但为空——单票限定地址缺失，拒绝启动（防全量误跑）');
      }
      this._tokenAddressFilter = addrList;
    } else {
      this._tokenAddressFilter = null;
    }

    if (this._sourceExperimentId) {
      const { ExperimentFactory } = require('../factories/ExperimentFactory');
      const sourceExp = await ExperimentFactory.getInstance().load(this._sourceExperimentId);
      if (!sourceExp) {
        throw new Error(`源实验不存在: ${this._sourceExperimentId}`);
      }
      this.logger.info(this._experimentId, 'BacktestEngine',
        `📊 回测配置: 源实验=${this._sourceExperimentId}, 初始余额=${this.initialBalance}` +
        (this._startTimeFilter ? `, 起点=${new Date(this._startTimeFilter).toISOString()}` : '') +
        (this._endTimeFilter ? `, 终点=${new Date(this._endTimeFilter).toISOString()}` : ''));
    } else if (this._caseCollectionId) {
      // Case 通道专属文案（startTimeFilter/endTimeFilter null=全量；null 直接 toISOString
      // 会打 1970 误导——首跑实证旧文案误报「窗口派生」）
      this.logger.info(this._experimentId, 'BacktestEngine',
        `📊 回测配置: Case 集合=${this._caseCollectionName || this._caseCollectionId}` +
        (this._startTimeFilter ? `, 起点=${new Date(this._startTimeFilter).toISOString()}` : '') +
        (this._endTimeFilter ? `, 终点=${new Date(this._endTimeFilter).toISOString()}` : '（时间窗缺省=回放集合全部数据）') +
        `, 初始余额=${this.initialBalance}`);
    } else {
      this.logger.info(this._experimentId, 'BacktestEngine',
        `📊 回测配置: 时间范围=${new Date(this._startTimeFilter).toISOString()} ~ ${new Date(this._endTimeFilter).toISOString()}（窗口 token_create 派生 token 集）, 初始余额=${this.initialBalance}`);
    }

    // 2. 代币池（FA 自带趋势序列，无需历史缓存）
    const TokenPool = require('../../core/token-pool');
    this._tokenPool = new TokenPool(this.logger);

    // 3. 因子聚合器（回放不挂 factorsUpdated 事件，轮询 processTick 返回值）
    // 平台由回测实验 config.platform 声明（决定 wsConfig 段；FA 键名固定 fourmemeWs）；
    // 代币级 platform 以源实验 experiment_tokens.platform 为权威（_registerToken 处覆盖）
    const FourMemeFactorAggregator = require('../../services/FourMemeFactorAggregator');
    const { resolvePlatforms } = require('../core/platforms');
    this._platform = this._experiment?.config?.platform || 'fourmeme';
    // 平台集合（'both' → 双平台并集）：ticks .in 过滤 + token 级 fallback 用；
    // wsSection 选择仍用标量（'both' → fourmemeWs，与实时双平台引擎口径一致；gang → gangWs）
    // Case 集合通道（2026-11-20）：集合并集覆盖（集合成员可能跨平台，免手动选错；
    // 显式 config.platform 的 wsSection 语义不变——FA 键名恒 fourmemeWs）
    this._platforms = this._casePlatforms || resolvePlatforms(this._platform);
    this.logger.info(this._experimentId, 'BacktestEngine', `回放平台口径 | platforms=${this._platforms.join(',')}`);
    // 装载阶段缓存（提速 2026-12-17）：tick 缓存句柄提前到 token 元数据装载之前创建
    // （窗口 token 元数据 / graduation 事件 sidecar 复用同一 scope 目录）；frozen 只读
    // 模式（env BACKTEST_TICK_CACHE_FROZEN=1 或 backtest.frozenTickCache=true）为并行
    // 同窗多臂提供同一份装载快照：零探针/零 DB 装载拉取/零缓存写入，缺失即 fail-loud。
    {
      const _btCacheCfg = this._experiment?.config?.backtest || {};
      this._frozenTickCache = _btCacheCfg.frozenTickCache === true
        || process.env.BACKTEST_TICK_CACHE_FROZEN === '1';
      if (this._frozenTickCache && _btCacheCfg.cacheEnabled === false) {
        throw new Error('backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）');
      }
      if (this._frozenTickCache && _btCacheCfg.forceRefreshCache === true) {
        throw new Error('backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）');
      }
      if (_btCacheCfg.cacheEnabled !== false) {
        const { BacktestTickCache } = require('../core/BacktestTickCache');
        this._tickCache = new BacktestTickCache({ logger: this.logger, experimentId: this._experimentId });
        if (this._frozenTickCache) {
          this.logger.info(this._experimentId, 'BacktestEngine',
            '🧊 装载只读冻结模式（frozenTickCache）已启用：tick 缓存/窗口元数据只读既有快照，不探测/不增量拉取/不写缓存（缺失即 fail-loud）');
        }
      }
    }
    const wsSection = this._platform === 'flap' ? 'flapWs'
      : this._platform === 'gang' ? 'gangWs'
        : 'fourmemeWs';
    const wsConfig = {
      ...(baseConfig[wsSection] || {}),
      ...(this._experiment?.config?.[wsSection] || {}),
    };
    // T412 实验级硬出口开关（fourmemeWs/flapWs.sellHardExitsEnabled=false → 停 firstBlockExit/
    // noBuyExit/slamNoCoverExit；缺省/true=旧行为）。启动横幅打印供跑批闸门核对。
    this._sellHardExitsEnabled = wsConfig.sellHardExitsEnabled !== false;
    if (!this._sellHardExitsEnabled) {
      this.logger.info(this._experimentId, 'BacktestEngine',
        '⛔ 引擎卖侧硬出口已停用（sellHardExitsEnabled=false）：firstBlockExit / noBuyExit / slamNoCoverExit');
    }
    // P2b 死重维护开关（2026-10-12 回测性能案）：回测结构性不嵌 OPB（无写表副作用）→
    // 分类器轨迹（_clsTicks/_lastBigTickAt/afterFirst9s 族/_relHighestPriceUsd）恒零读关闭
    // P17 虚拟时钟 prune（2026-10-13 OOM 根治）：live 引擎 5min setInterval 调
    // pruneStaleTokens（FourMemeWssTradingEngine._runMainLoop），回测全文无调用——
    // 去世 token 的全史钱包结构（9 Map+3 Set per state）永久驻留，perf3/perf4 双双
    // 死于 2G heap。回测按 tick 虚拟时刻 prune（挂 30s 快照桶内、内部 5min 虚拟节流），
    // 时钟参数对齐 live 30min/5min 缺省。faPruneMaxAgeSec=0 关闭（回滚开关）。
    // ★maxTrackedTokens 必须对齐：live 默认 300 的容量上限淘汰逻辑在 prune 内部，
    // 回测窗口 token 数千起、不对齐会把活票按「最久未动」清掉（构造前注入——
    // FA 构造函数即刻读取该键）
    const btPrune = this._experiment?.config?.backtest || {};
    wsConfig.maxTrackedTokens = btPrune.maxTrackedTokens ?? 100000;
    this._faPruneMaxAgeMs = btPrune.faPruneMaxAgeSec != null ? btPrune.faPruneMaxAgeSec * 1000 : 30 * 60 * 1000;
    this._faPruneIntervalMs = btPrune.faPruneIntervalSec != null ? btPrune.faPruneIntervalSec * 1000 : 5 * 60 * 1000;
    this._lastFaPruneTs = null;
    this._faPrunedTotal = 0;

    this._factorAggregator = new FourMemeFactorAggregator({
      fourmemeWs: wsConfig,
      maintainClassifierTracks: false,
      ignoreLaunchPriceBnb: this._ignoreLaunchPriceBnb,
      // 2026-12-17 回测提速：flap 惰性 P₀ 拟合跨进程缓存（同窗口 A/B 两臂/重跑
      // 同票同输入直接命中；键含输入全精度串，输出逐位不变）
      flapP0CachePath: require('path').join(process.cwd(), 'data', 'tick-cache', 'flap-p0-fit-cache-v1.jsonl'),
    }, this.logger);

    // 新钱包判定画像集注入（2026-11-26 用户裁定「无 GMGN 画像/胜率为 0 全部视为
    // 新钱包」+「砍 ≥80% 一刀」）：gmgn_wallet_profiles 30d 快照一次性加载——
    // 须首 tick 前（增量维护归属不变前提）；失败 throw 拒启（键 null=条件全拒，
    // 宁拒启不静默）。DB 一次查询与回放/订阅无前视关系（静态快照）。
    try {
      const { loadFreshWalletWinrates } = require('../../core/fresh-wallet-profiles');
      const { dbManager } = require('../../services/dbManager');
      this._factorAggregator.setFreshWalletProfiles(await loadFreshWalletWinrates(dbManager.getClient()));
    } catch (e) {
      throw new Error('新钱包画像集注入失败（freshWalletHoldPct 依赖）: ' + (e && e.message));
    }
    // T157/T157b 因子卖出过滤门（2026-11-17 famous HOLD 迁移+全腿化）：回测同款
    // 接线（配置键跟随平台 ws 段——flap/gang 实验配在各自 ws 段）；缺段=关零行为；
    // 配置非法/arms 引用未知因子 throw 拒启（fail-fast，归一化+校验单点在基类）
    this._initFactorSellFilter(wsConfig.factorSellFilter);
    // 市场 regime 截面 feed 显式 opt-in（回迁批 2.6 观察版：与 WSS 引擎同入口同截面口径，
    // 回放 tick ts 自动成为决策时钟；回测不落表（不污染观察史）。红线同 WSS 引擎：condition 不引用 market*）
    FourMemeFactorAggregator.setMarketFeedEnabled(true);

    // 名单因子名单加载（回迁批 3.3）：与 WSS 引擎同入口同名单（回测/live 因子同构 parity）。
    // 两加载均 fail-open+warn：smartBotCount 恒 0 / sniperHolderShare 恒 null（fail-closed 门不放行），
    // 后果方向在因子层已定。⚠母版此处 sniper 是 fail-fast（A/B B 臂引用该键，静默 null 的空统计
    // 比死 run 更糟）；richer-js 无 A/B 装置且新键无存量策略引用，统一 fail-open 偏离存案。
    try {
      await FourMemeFactorAggregator.loadSmartBotWallets(this._getClient(),
        (wsConfig.factorParams || {}).smartBotCategory);
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `smart_bot 名单加载失败(fail-open): ${e.message}`);
    }
    try {
      await FourMemeFactorAggregator.loadSniperWallets(this._getClient());
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `sniper 名单加载失败(fail-open, sniperHolderShare 将恒 null): ${e.message}`);
    }
    // 跟单簇名单（2026-10-16 FLY 案）：读文件，与 WSS 引擎同入口同名单（parity）。
    // ⚠回测前视声明：名单是扫描时点的静态快照（含全史跟单关系），历史窗口回测引用
    // 它有前视面——与 sniper 名单「启动加载当前态」同款已接受近似；实盘无此问题。
    try {
      await FourMemeFactorAggregator.loadCopyWalletRoster();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `跟单簇名单加载失败(fail-closed, maxCopyWalletHolderCircPct 将恒 null=门拦): ${e.message}`);
    }
    // 极著名钱包子集（famousCopyWalletCircPct 原料）：与 WSS 引擎同入口同集合（parity）；
    // fail-open 同款（加载失败/文件缺失 → 因子恒 0=裸比较放行，快照同形；2026-10-22 去 NULL）
    try {
      await FourMemeFactorAggregator.loadFamousCopyWallets();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `极著名钱包名单加载失败(fail-open, famousCopyWalletCircPct 恒 0=裸比较放行): ${e.message}`);
    }
    // famous 行为分组（T320：名单 behavior 段 → famous<Scalper|Swing|Holder|Partial>{BuyN,BuyBnb,HoldSharePct,
    // SinceBuySec} 十六键的原料；须在 famous 名单之后加载）：两引擎同入口同集合（parity）；fail-open 同款
    // （无 behavior 段 / 加载失败 → 空 Map → 十六键恒 0 / null，裸比较不拦；静态快照——名单改了要重启才生效）
    try {
      await FourMemeFactorAggregator.loadFamousBehaviorGroups();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `famous 行为分组加载失败(fail-open, 分组命中因子恒 0 / null): ${e.message}`);
    }
    // 臭名昭著钱包集合（T222 notoriousWalletCircPct 原料）：famous 同款 fail-open
    try {
      await FourMemeFactorAggregator.loadNotoriousWallets();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `臭名昭著钱包集合加载失败(fail-open, notoriousWalletCircPct 恒 0=放行): ${e.message}`);
    }
    // 聪明钱名单（T183 smartHold 卖出过滤臂原料）：与 WSS 引擎同入口同集合（parity）；
    // fail-open 同款（文件缺失/失败 → 空 Set → smartHold 恒放行）。⚠回测前视声明：
    // 名单是采集时点的静态快照，历史窗口回测引用有前视面——与 copy/sniper/famous
    // 名单「启动加载当前态」同款已接受近似（famous roster 历史对拍同语义）；实盘无此问题
    try {
      await FourMemeFactorAggregator.loadSmartMoneyWallets();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `聪明钱名单加载失败(fail-open, smartHold 卖出过滤臂恒放行): ${e.message}`);
    }
    // 机器钱包名单（T228k machineHold 卖出过滤臂原料）：与 WSS 引擎同入口同名单（parity）；
    // fail-open 同 smart（文件缺失 → 空 Set → machineNetBuy180 恒 0 → 臂不命中放行）。
    // ★2026-12-04 补接：T228k 立法（11-24）起回测一直没装载名单 → machine_hold 在回测恒不拦、
    //   实盘会拦（ultra_cap/high_cap policy）——此前全部回测基线的卖侧结论皆在该门关闭下产出
    try {
      await FourMemeFactorAggregator.loadMachineWallets();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `机器钱包名单加载失败(fail-open, machineHold 卖出过滤臂恒放行): ${e.message}`);
    }
    // sybil 大簇钱包并集（2026-10-20 乌龟案用户裁定）：与 WSS 引擎同入口同集合（parity）；
    // fail-open 同款（加载失败/文件缺失 → 因子恒 0=裸比较放行，2026-10-22 去 NULL 同批）
    try {
      await FourMemeFactorAggregator.loadSybilClusters();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `sybil 大簇名单加载失败(fail-open, sybilClusterHolderCircPct 恒 0=裸比较放行): ${e.message}`);
    }
    // 做市/作弊团队黑名单（T179 bt-v147 瞬时V案）：与 WSS 引擎同入口同集合（parity）；
    // fail-open 同款（加载失败/文件缺失 → 因子恒 0=`cheatCrewBuyBnb == 0` 裸比较放行）
    try {
      await FourMemeFactorAggregator.loadCheatCrewWallets();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `做市/作弊团队名单加载失败(fail-open, cheatCrewBuyBnb 恒 0=裸比较放行): ${e.message}`);
    }
    // GMGN 画像钱包集合（T240 v13 做市臂「散户包场保护」原料）：fail-open 同 smart
    // （文件缺失 → 空 Set → gmgnProfiledBuyerPct 恒 0=保护门全开）。⚠回测前视声明：
    // 名单=「现在」的 30d 画像库快照，历史窗口回测引用有前视面——与 copy/smart/
    // famous 名单「启动加载当前态」同款已接受近似；实盘无此问题
    try {
      await FourMemeFactorAggregator.loadGmgnProfiledWallets();
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine', `GMGN 画像钱包名单加载失败(fail-open, 散户包场保护门恒放行): ${e.message}`);
    }

    // 4. 策略引擎（buy/sell 扁平化，与实时引擎同构；分腿评估语义）
    const { StrategyEngine } = require('../../strategies/StrategyEngine');
    const strategiesConfig = this._buildStrategyConfig();
    this._strategyEngine = new StrategyEngine({ strategies: strategiesConfig });

    const { getAvailableFactorIds } = require('../core/FactorBuilder');
    const availableFactorIds = getAvailableFactorIds();

    const strategyArray = [];
    for (const [kind, list] of [['buy', strategiesConfig.buyStrategies], ['sell', strategiesConfig.sellStrategies]]) {
      if (!Array.isArray(list)) continue;
      list.forEach((s, idx) => {
        strategyArray.push({
          id: `${kind}_${idx}_${s.priority || 0}`,
          // T100：带 buyPhase 的腿名加后缀（与实时引擎同步，signals/回测日志区分首买/再买臂）
          // T240 拆分腿归属：显式 name 优先（与 live 引擎同款）
          name: s.name || `${kind === 'buy' ? '买入' : '卖出'}策略 P${s.priority || 0}${kind === 'buy' && s.buyPhase === 'first' ? '·首买' : kind === 'buy' && s.buyPhase === 'repeat' ? '·再买' : ''}`,
          description: s.description || '',
          action: kind,
          condition: s.condition,
          priority: s.priority || 0,
          maxExecutions: s.maxExecutions || null,
          // 首买/再买路由标记（T100 2026-10-29 Sprout 借壳案，与实时引擎同坑）：
          // 'first'=仅 round 0 可见 / 'repeat'=仅全清后可见（判据 completedPairs
          // 回测同构）。★白名单漏透传 = 回测路由失效两臂恒竞争（v15 GMGN 透传
          // 事故同款形状），单测锁两处透传
          buyPhase: s.buyPhase || null,
          preBuyCheckCondition: s.preBuyCheckCondition || null,
          repeatBuyCheckCondition: s.repeatBuyCheckCondition || null,
          // 买腿第三层 GMGN 条件（FAKER 团伙盘案 2026-10-14；买腿消费，卖腿携带不
          // 生效与 preBuy* 对称）。★此白名单映射漏透传=回测第三层同样静默失效
          //（v15 事故 2026-10-15 与实时引擎同坑，单测已锁两处透传）
          gmgnCheckCondition: s.gmgnCheckCondition || null,
          // CD158 买信号驱动作弊门条件（2026-11-03）：**回测零接线不消费**（门字段
          // 回测 fail-open 放行，cheat 43 键回测恒 null——「cheat 因子条件的腿回测
          // 天然不触发」既有约定同源）；此处透传只为 loadStrategies FA 域校验可见
          //（漏透传=未知因子校验失明=v15 GMGN 事故同款形状）
          cheatCheckCondition: s.cheatCheckCondition || null,
          // T117 信号源门链段（2026-11-05）：**回测恒拒**（用户裁定：门链=cheat 门→
          // BP 门的实时盘面判定，回测无接线=全 signalGate 买腿被排除、天然零买信号）；
          // 此处透传只为 loadStrategies 校验/排除集组装可见（漏透传=排除集失明，
          // signalGate 腿在回测裸买=v15 GMGN 透传事故同款形状），单测锁两处透传
          signalGate: s.signalGate || null,
          narrativeCallCondition: s.narrativeCallCondition || null,
          // C84 新模型腿（2026-10-17）：叙事发起条件——与 narrativeCallCondition 同为
          // FA 集条件字段（loadStrategies 第四集校验+互斥）。★此白名单映射漏透传=
          // 回测触发腿失明（v15 GMGN 透传事故同坑，单测锁两处透传）
          narrativeTriggerCondition: s.narrativeTriggerCondition || null,
          // pumpfun 回迁批 2 卖腿机制字段（卖腿消费；买腿携带不生效，与 preBuy* 字段对称）
          bypassDebounce: !!s.bypassDebounce,
          lockTokenAfterSell: !!s.lockTokenAfterSell,
          cumulativeLossLockPct: typeof s.cumulativeLossLockPct === 'number' ? s.cumulativeLossLockPct : null,
          // T109 腿级卖确认去抖覆盖段：原样透传（归一化/校验在 loadStrategies
          // normalizeSellDebounce 单点）。★白名单漏透传=腿级覆盖在实验路径静默
          // 失效（T165 发现：T109 立法至 2026-11-17 组装层一直没透传，T163b
          // 库部署的 2s 延迟腿全部死配置——v15 GMGN 透传事故同款形状）
          sellDebounce: s.sellDebounce,
          // sellPercentage 已退役（2026-10-24）：刻意原样透传（勿归一化吞掉）——
          // loadStrategies fail-fast 靠它识别携带旧字段的存量实验并拒启（groups/cycle
          // 同款防线；与实时引擎同坑，单测锁两处透传）
          sellPercentage: s.sellPercentage,
          // 卡牌仓位（迁自 rich-js）：cards/cooldownSec 原样透传，loadStrategies 内归一化
          //（正整数/卖腿 'all'，脏值 → null=旧语义）；cooldownSec 独立于卡牌机制生效
          cards: s.cards,
          cooldownSec: s.cooldownSec,
          // T29X 卖出信号二分类（2026-12-03）：sellKind（proactive/detection）+ passGate
          //（通过门 id）——★白名单漏透传 = 检测腿退化为主动腿、通过门恒 offBy=
          // not_detection_signal、弱庄检测腿（宽条件 realHoldDuration>=60）对一切持仓票
          // 无条件卖出（T297 回测事故：AMC 非弱庄票 80s 被 weakZhuangTime60 全清 −0.69B），
          // 与 v15 gmgnCheckCondition 透传事故同款形状——单测锁两处透传
          sellKind: s.sellKind || null,
          passGate: s.passGate || null,
          // 已删除机制的 legacy 字段（cycle 分桶路由 2026-10-15 删除）刻意原样透传：
          // loadStrategies fail-fast 靠它识别携带旧字段的存量实验并拒启（剥掉这里
          // = fail-fast 失明 = 腿静默恒可见，危险方向）
          groups: s.groups,
          cycle: s.cycle,
          enabled: true,
        });
      });
    }
    // 未知因子 fail-fast（2026-10-03 hg55 事故裁定）：condition/narrativeCall 用 FA
    // 因子集校验；preBuy/repeat 买检查用 PreBuyCheckService 评估上下文键集校验；
    // gmgnCheckCondition 用第三层固定三键集校验（FAKER 团伙盘案 2026-10-14）
    //（别名防与第 5 步的 PreBuyCheckService 声明重复）
    const { PreBuyCheckService: _PreBuyCheckService } = require('../pre-check/PreBuyCheckService');
    const { GmgnRiskCheckService: _GmgnRiskCheckService } = require('../pre-check/GmgnRiskCheckService');
    this._strategyEngine.loadStrategies(strategyArray, availableFactorIds,
      new Set(_PreBuyCheckService.getConditionFactorKeys()),
      new Set(_GmgnRiskCheckService.getConditionFactorKeys()));

    // 2026-12-15 回测提速第二批：收集生效买腿触发 condition 引用的因子键集合——
    // 去抖 fire 先只构建这个触发子集（跳过仅卖腿/门层/观察消费的昂贵计算），
    // 条件真触发后再补建完整因子表供 _evaluateBuyPath 门层/分类/metadata 使用。
    {
      const { ConditionEvaluator } = require('../../strategies/ConditionEvaluator');
      const _buyTriggerKeySet = new Set();
      for (const _s of this._strategyEngine.getAllStrategies()) {
        if (_s.action !== 'buy' || !_s.condition) continue;
        try {
          for (const k of ConditionEvaluator.collectFactorKeys(_s.condition)) _buyTriggerKeySet.add(k);
        } catch (_e) { /* 非法条件已由 loadStrategies 拒启；此处保守忽略，缺键时全量兜底 */ }
      }
      this._buyTriggerKeys = _buyTriggerKeySet.size > 0 ? _buyTriggerKeySet : null;
      // 2026-12-15 回测提速第三批：低成本预筛键集 = 触发键 ∩ FA 标量直接可读键
      // （跳过活动环/趋势扫描/钱包循环/启动簇/扫块统计等昂贵 helper）。去抖 fire
      // 先构建这张廉价表做三值预筛，全部买腿确定 false 时直接跳过触发子集构建。
      const FourMemeFactorAggregator = require('../../services/FourMemeFactorAggregator');
      const _cheapKeySet = new Set();
      const _cheapList = FourMemeFactorAggregator.TRIGGER_CHEAP_KEYS || [];
      for (const _k of _cheapList) {
        if (_buyTriggerKeySet.has(_k)) _cheapKeySet.add(_k);
      }
      this._triggerCheapKeys = _cheapKeySet.size > 0 ? _cheapKeySet : null;
    }

    // T117 signalGate 腿回测排除集（2026-11-05 用户裁定「门在回测恒拒」；2026-11-07
    // signalGateReal 受控解禁——真调链路不组装）：缺省 loadStrategies 后一次性组装
    // （计数无关——门链零接线时带腿即全排除），买 evaluate 第 6 参传入；
    // 空集 null=零开销（非 signalGate 实验零影响）
    const _sgIds = this._signalGateReal ? [] : this._strategyEngine.getAllStrategies()
      .filter(s => s.signalGate).map(s => s.id);
    this._sgExcludedIds = _sgIds.length > 0 ? new Set(_sgIds) : null;

    // T117 signalGateReal 门链服务（2026-11-07 受控解禁，仅 signalGateReal=true 构造）：
    // 构造隔离注入——persist:false（服务 _writeRow 跳过+cheat _bootstrapHistory 直返，
    // 绝不读写 cheat_detection/buy_point_analyses 全局表=生产 bootstrap/粘滞判定域
    // 零污染）；settleDelayMs:0（无 collector/resolver——回放数据已在 DB，无 flush
    // 边界零等待）；**T148 deps 注入 pullTicks（per-token tick 索引内存直读=零 DB 查询，
    // 三门共享）**；per-signal
    // anchorMs lte 截窗防全史前视）。gate awaitMs 读实验 config（回测实验配 60s——
    // Jev 秒级竞速超时几乎不触发；缺省 15s 与生产同）；拉黑清仓联动依赖的
    // _tokenPool/_factorAggregator/_emitSellSignal 引擎既有件（Abstract 门链共用）
    if (this._signalGateReal) {
      const _wsCfg = this._experiment.config?.fourmemeWs || {};
      const { CheatCheckService } = require('../../market-analysis/CheatCheckService');
      const { BuyPointCheckService } = require('../../market-analysis/BuyPointCheckService');
      // T148 门链内存源：per-token 索引直读（零 DB 查询）——与 DB 查询返回逐位
      // 一致的行（cache 原始行）；anchorMs 毫秒→ISO 截窗（block_time≤锚行数）
      const _memDeps = { pullTicks: (tokenAddress, anchorMs) =>
        memPullTicksFromIndex(this._tokenTickIndex, tokenAddress, anchorMs) };
      // 调试：检查闭包看到的索引
      const _origPull = _memDeps.pullTicks;
      _memDeps.pullTicks = (t, a) => { const _r = _origPull(t, a); if (!_r || !_r.rows || _r.rows.length === 0) { { const _idx = this._tokenTickIndex; const _tok = String(t||'').toLowerCase();
          const _rows = _idx?.get(_tok);
          const _anchorIso = a ? new Date(a).toISOString() : 'null';
          console.error(`[MEM-MISS-DEBUG] idxSize=${_idx?.size ?? 'NULL'} token=${t} has=${_idx?.has(_tok)} anchor=${a} anchorIso=${_anchorIso} firstBT=${_rows?.[0]?.block_time ?? 'N/A'} lastBT=${_rows?.[_rows.length-1]?.block_time ?? 'N/A'} rowCount=${_rows?.length ?? 0}`);
        } } return _r; };
      // T202 策略库二期：四门 enabled 归策略包 modules（键在场=启用）；ops 旋钮
      // （gate.awaitMs 等）仍读实验 config.fourmemeWs
      const _packMod = (m) => this._strategyDefinition?.modules?.[m] != null;
      // Jev 退役·因子代（2026-11-25 用户裁定）：模块版本键 = 因子代键 → service 以
      // deps.factorMode 注入（结论出自 factor-responders，零 Jev——回测不再被 Jev
      // 真调拖住，且确定性可复跑）；三键独立判定（混代包合法）
      const { FACTOR_GENERATION_KEY, isFactorGeneration } = require('../../market-analysis/module-registry');
      const _packFactor = (m) => this._strategyDefinition?.modules?.[m] === FACTOR_GENERATION_KEY;
      this._cheatCheckService = new CheatCheckService(
        { ...(_wsCfg.cheatCheck || {}), persist: false, settleDelayMs: 0, enabled: _packMod('cheatCheck') }, this.logger,
        { ..._memDeps, factorMode: _packFactor('cheatCheck') });
      this._buyPointCheckService = new BuyPointCheckService(
        { ...(_wsCfg.buyPointCheck || {}), persist: false, settleDelayMs: 0,
          enabled: _packMod('buyPointCheck'),
          factorCheck: { ...(_wsCfg.buyPointCheck?.factorCheck || {}), enabled: _packMod('factorCheck') } }, this.logger,
        { ..._memDeps, factorMode: _packFactor('buyPointCheck') });
      const _cgAw = _wsCfg.cheatCheck?.gate?.awaitMs;
      const _bpAw = _wsCfg.buyPointCheck?.gate?.awaitMs;
      this._cheatGateAwaitMs = Number.isFinite(_cgAw) && _cgAw > 0 ? _cgAw : 15000;
      this._bpGateAwaitMs = Number.isFinite(_bpAw) && _bpAw > 0 ? _bpAw : 15000;
      // T175/AF1 前置活跃度门（T202 起 enabled 归策略包 modules.actFrontGate）
      this._actFrontGateEnabled = _packMod('actFrontGate');
      // 因子代三键清单（启动日志核对锚：哪几门已不走 Jev）
      const _modsRaw = this._strategyDefinition?.modules || {};
      // T253 因子过滤门层统一编排（与实时引擎同款旗标）：仅全因子代包启用——买信号门链走
      // _gateLayerEvaluate（一次内存取数〔tick 索引，anchorMs 虚拟时刻截窗〕→ 四门恒算 →
      // 激活集决策）；Jev 代/混代包仍走四个旧挂点（回滚基线）。回测门层零 DB 读。
      this._gateLayerUnified = !!(
        _packFactor('cheatCheck') && _packFactor('actFrontGate') && _packFactor('buyPointCheck')
        && this._cheatCheckService.factorMode === true && this._cheatCheckService.enabled
        && this._buyPointCheckService.factorMode === true && this._buyPointCheckService.enabled
        && this._buyPointCheckService.factorEnabled
      );
      const _factorMods = ['cheatCheck', 'actFrontGate', 'buyPointCheck']
        .filter((m) => isFactorGeneration(_modsRaw[m]));
      this.logger.info(this._experimentId, 'BacktestEngine',
        `🚪 signalGateReal 门链真调已启用：cheat awaitMs=${this._cheatGateAwaitMs} / BP awaitMs=${this._bpGateAwaitMs}${this._actFrontGateEnabled ? ' / AF1 前置门=开' : ''}（persist:false 隔离+anchorMs 截窗；四门 enabled=策略包 modules）` +
        (_factorMods.length ? ` | ⚡因子代（零 Jev）：${_factorMods.join('/')}` : ''));
    }

    // 累亏闩锁阈值：取卖腿 cumulativeLossLockPct 最大值（多腿并存最严者先锁，fail-closed 方向）；
    // 未配置任何腿 = null = 机制关闭（存量实验零变化，语义同实时引擎）
    const _cumLocks = this._strategyEngine.getAllStrategies()
      .filter(s => s.action === 'sell' && s.cumulativeLossLockPct != null)
      .map(s => s.cumulativeLossLockPct);
    this._cumLossLockPct = _cumLocks.length > 0 ? Math.max(..._cumLocks) : null;

    this.logger.info(this._experimentId, 'BacktestEngine',
      `✅ 策略引擎初始化完成，加载了 ${this._strategyEngine.getStrategyCount()} 个策略`);

    // 6.1 FA preFilter（pumpfun 回迁；**默认开**——2026-10-12 用户裁定，显式
    // backtest.faPreFilter===false 关闭）：从每个买腿 condition AST 提取 age 区间
    // （分钟，与 FA age 因子同锚同单位），多策略取【并集】注入 FA——未持仓 token 的
    // age 落在全部区间外 → buildFactorMap 跳过因子构建（纯提效：AND 链 condition 出
    // age 区间必 false，不漏买；持仓票豁免 = 卖腿/止损因子不受影响）。
    if (backtestConfig.faPreFilter !== false) {
      const { ConditionEvaluator } = require('../../strategies/ConditionEvaluator');
      const ranges = [];
      for (const s of this._strategyEngine.getAllStrategies()) {
        if (s.action !== 'buy') continue;
        // ★s.condition 是 loadStrategies 存的 AST 对象（非字符串）——原 String(s.condition)
        // 化成 "[object Object]" → parse 恒 throw → 提取恒 null，任何 condition 都「无可提取」
        // （e50 3fcea181 三次实测均此形状，preFilter 从未生效）。extractBuyRangeFromCondition
        // 已改双形状入口（string|AST），此处直传
        const pf = s.condition ? ConditionEvaluator.extractBuyRangeFromCondition(s.condition) : null;
        if (pf) ranges.push(pf);
      }
      this._factorAggregator.setPreFilter(ranges.length > 0 ? ranges : null);
      if (ranges.length > 0) {
        const fmt = pf => `age∈[${pf.minAgeMinutes ?? '-∞'},${pf.maxAgeMinutes ?? '∞'})`;
        this.logger.info(this._experimentId, 'preFilter',
          `FA preFilter 已启用（默认开，backtest.faPreFilter=false 可关）：${ranges.length} 个买腿区间并集 ${ranges.map(fmt).join(' | ')}`);
      } else {
        this.logger.info(this._experimentId, 'preFilter',
          'FA preFilter 开启但无可提取 age 区间的买腿（OR 结构/无 age 子句）→ 不过滤');
      }
    }

    // 5. 购买前检查服务（与实时引擎同源构建）
    const { PreBuyCheckService } = require('../pre-check/PreBuyCheckService');
    const { dbManager } = require('../../services/dbManager');
    const supabase = dbManager.getClient();
    const preBuyCheckConfig = {
      ...baseConfig.preBuyCheck,
      ...(this._experiment?.config?.preBuyCheck || {}),
      // P4a 已知因子合取项短路（2026-10-12 回测性能第三层画像）：回测默认开
      // （44.5% 检查 rating=1 恒拦仍走全链 ≈墙钟 23% 纯浪费）；live 默认关
      // 零变化。优先级：backtest.knownFactorShortCircuit > preBuyCheck.
      // knownFactorShortCircuit > 默认 true
      knownFactorShortCircuit: backtestConfig.knownFactorShortCircuit
        ?? this._experiment?.config?.preBuyCheck?.knownFactorShortCircuit ?? true,
    };
    // P1-2 日志降噪（bc4f756e 性能案：PreBuyCheck+EarlyParticipant per-signal 明细
    // 占日志量 73%、其中严格同名 DEBUG 大对象行占墙钟 15.2%）：config.backtest.
    // logMinLevel（'DEBUG'|'INFO'|'WARN'|'ERROR'，默认 null=现状全量）时给 pre-buy
    // 服务链（PreBuyCheck→EarlyParticipant/WalletCluster/SameName 等子服务共用）
    // 传独立降级 Logger——判级短路发生在 JSON.stringify 之前；引擎主日志
    // （BuyEval 触发/否决登记/直调/龙头/成交决策行）不动。两 Logger 写同一文件
    const _logMinLevel = backtestConfig.logMinLevel || null;
    const preBuyLogger = _logMinLevel
      ? new Logger({ dir: './logs', experimentId: this._experimentId, minLevel: _logMinLevel })
      : this.logger;
    this._preBuyCheckService = new PreBuyCheckService(supabase, preBuyLogger, preBuyCheckConfig);
    if (this._usesLegacyPreBuy()) {
      await this._preBuyCheckService.initialize('bsc');
      this.logger.info(this._experimentId, 'BacktestEngine',
        `✅ 购买前检查服务初始化完成 (earlyParticipantFilterEnabled=${preBuyCheckConfig.earlyParticipantFilterEnabled})`);
    } else {
      // 无 legacy preBuy 买腿 → performAllChecks/_evaluateKnownFalseTerm 均不可达（_evaluateBuyPath
      // 由 shouldPerformPreCheck 守卫）；钱包黑白名单/标签缓存初始化（~1.2s 两次全表拉取）
      // 无消费者，跳过。服务对象仍构造（收尾统计/门链组件引用不变）
      this.logger.info(this._experimentId, 'BacktestEngine',
        '🧹 跳过 PreBuyCheckService 钱包/标签缓存初始化（无买腿携带 preBuyCheckCondition/repeatBuyCheckCondition）');
    }

    // 5.5 叙事评级直调（同实时引擎：策略 narrativeCallCondition 触发时同步调
    // NarrativeAnalyzer.analyze，Jev 秒级；失败/超时=9 放行）。memoryCacheResults
    // 回测专属开启（bc4f756e 性能案 2026-09-28）：终态 PASS 结果进程内缓存，
    // 消除暖缓存下每次直调的 token_narrative 表 DB 往返；live 构造点不传=零变化
    const { NarrativeDirectCaller, mapGmgnRiskFactors, shouldBlockOnNarrative } = require('../pre-check/NarrativeDirectCaller');
    this._narrativeCaller = new NarrativeDirectCaller({ memoryCacheResults: true });
    // C84：回测无叙事触发状态机（发起/重试轮=实时引擎语义）——FA 叙事因子 config
    // 关死 retry（intervalMs=Infinity/maxAnalyses=0 → narrativeRetryDue 恒 0）。
    // 各键恒全传：防同进程先跑回测再起实时（或反向）时继承对方 config 串台
    // （C162 零语料臂 noCorpus* 两键同批锁死——回测禁补轮=语料前视防线不变）
    require('../../services/FourMemeFactorAggregator')
      .setNarrativeFactorConfig({ intervalMs: Infinity, maxAnalyses: 0, noCorpusIntervalMs: Infinity, noCorpusMaxAnalyses: 0 });
    // 挂 this：解构是函数级作用域，_evaluateBuyPath 裸引用会 ReferenceError（同实时引擎蝴蝶轮回案）
    this._mapGmgnRiskFactors = mapGmgnRiskFactors;
    // 叙事否决短路集（镜像实时引擎 _narrativeBlockedTokens，2026-09-27 用户裁定：
    // 叙事评级 low 终态的代币不再重复生成买信号——检测多少次都没用）。回测此前漏接，
    // 导致已否决 token 每次 fire 重复整链（bc4f756e 实证：222 token 重复 10,564 条
    // BUY 信号，98.9% rating=1，占 67.7min 回放的主导耗时）。内存语义同实时引擎：
    // 重启丢失后首 fire 缓存命中秒回重新登记，代价一条 signal 行
    this._narrativeBlockedTokens = new Set();
    this._shouldBlockOnNarrative = shouldBlockOnNarrative;

    // 5.6 同叙事龙头已火检查（同实时引擎：narrativeLeaderHot 因子，火门槛 5x + 首达后 24h 窗；
    // checkTimeSec 用回放时点，涨幅只算 block_time<=t 的 ticks，无未来函数）
    // P6 回测内存行源（2026-10-13，perf7 画像：龙头 3049 次 sum 178s≈回放段 25%，
    // 其中 ~75% 是 p50 40ms 级纯 RTT 空转）：候选集首次确定时预拉全窗口 ticks 进
    // 内存，此后首查/批量增量零 RTT（行处理循环逐字不动）。装载上界=回放终点；
    // 无终点实验不设上界=装载时点快照（迟到行不可见，fail-open 方向，与叙事预载
    // /负缓存同族口径）。实时引擎不注入=零变化
    const { SameNarrativeLeaderService } = require('../pre-check/SameNarrativeLeaderService');
    this._sameNarrativeLeaderService = new SameNarrativeLeaderService(supabase, this.logger);
    this._sameNarrativeLeaderService.enableReplayRowSource({
      endTimeIso: this._endTimeFilter ? new Date(this._endTimeFilter).toISOString() : null,
    });

    // 6. 交易金额 / 永久阻断 / 卡牌仓位
    const experimentConfig = this._experiment?.config || {};
    this._tradeAmount = experimentConfig.tradeAmount || 0.1;
    this._permanentBlockCondition = experimentConfig.strategiesConfig?.permanentBlockCondition || null;
    // 卡牌机制开关（迁自 rich-js）：positionManagement.perCardBNB 存在且 >0 才启用。
    // 启用：买入金额 = perCardBNB × 本腿张数（cards ?? 1），卖腿配 cards 按卡数比例
    // 卖余仓（_emitSellSignal sizing）；未配置 = 全部卡牌字段忽略（存量实验零变化）
    const _pmPerCard = Number((experimentConfig.positionManagement || {}).perCardBNB);
    this._perCardBNB = Number.isFinite(_pmPerCard) && _pmPerCard > 0 ? _pmPerCard : null;
    this._cardsEnabled = this._perCardBNB != null;
    if (this._cardsEnabled) {
      this.logger.info(this._experimentId, 'BacktestEngine',
        `🃏 卡牌仓位模式启用: perCardBNB=${this._perCardBNB}（买入金额=perCardBNB×本腿张数，卖腿按卡数比例卖余仓）`);
    }

    // P18 tick 路径 build 条件化（2026-10-13 回测性能案）：未持仓票中「买窗内」票
    // 不再全量 build（buildFactorMap 段主体 ~49 万次全量构建是纯 CPU 大头）。
    // tb0 对拍收口（2026-10-13）后**默认开**：显式 tickBuildSkip:false 恢复恒 build
    // 旧行为；出窗票走 FA.shouldSkipTickBuild（与现状 build-null continue 副作用
    // 序列等价）。旧 cycle 分桶互斥防线已随机制删除（2026-10-15）
    this._tickBuildSkip = backtestConfig.tickBuildSkip !== false;

    // ── 回测尘 tick 门（backtest.dustTickGate，2026-12-06 用户裁定「可以先加这个尘 tick
    // 门，然后回测 3 窗看看」；缺省 false=旧行为全量喂 FA）──
    // 实时/虚拟/live：collector `_feedFa`/`_feedWallet` 对 bnbAmount < minTickBnb 的
    // 尘 tick 直接 return null——**尘 tick 只落表不进因子**（flap-ankr-ws-collector /
    // four.meme-ankr-ws-collector 同一句）。回测此前从表读到的每一行都喂 processTick，
    // 没有这道门 → 计数类因子（sinceLaunchTrades / tradeCount / actTraders…）比实时多算
    // 了尘单；带笔数上限的判据（unfired_low_activity 的 tradeCount <= 35 等）在回测里
    // 系统性更严。实证（虚拟↔回测同策略同数据对拍，臂 A）：𓃵²⁰²⁷ 03:32:17 表里 75 行 =
    // 足额 32 + 尘 43；虚拟 sinceLaunchTrades=32（成交）、回测=74（落 normal 丢弃）。
    // 开=true：喂 FA 前按同一判式（< minTickBnb，阈值取 ws 段同键，缺省 0.001）跳过。
    // ★只跳过 processTick 这一行——主循环其余部分（首见注册/入池/落库/卖腿扫描/
    // 止损扫描/门层取数）照常，与实时「tick 三路输出、只有 FA 不喂」逐字对齐。
    // 2026-12-06 用户裁定「尘门缺省翻开」：缺省开（= 实时 collector 口径）；三窗 A/B
    // 324 票 +19.2394 B → 327 票 +19.1842 B（−0.0552 B，几乎中性），两个虚拟窗口严格 A/B
    // 显示尘 tick 不是虚拟↔回测的主要区别（主因=买腿评估时机，见 block-clock）。要回到旧行为
    // （全量喂，2026-12-06 之前的全部回测基线口径）须显式 backtest.dustTickGate=false。
    this._dustTickGate = backtestConfig.dustTickGate !== false;
    this._minTickBnb = Number.isFinite(Number(wsConfig.minTickBnb)) && Number(wsConfig.minTickBnb) >= 0
      ? Number(wsConfig.minTickBnb) : 0.001;
    this._dustTicksSkipped = 0;
    this.logger.info(this._experimentId, 'BacktestEngine', this._dustTickGate
      ? `🧹 回测尘 tick 门已启用（缺省；backtest.dustTickGate=false 可关）：bnb_amount < ${this._minTickBnb} 的 tick 不进因子（与实时 collector 同判式），其余路径照常`
      : '🧹 回测尘 tick 门：关（backtest.dustTickGate=false=旧行为，尘 tick 全量喂 FA——2026-12-06 之前的回测基线口径）');

    // ── 回测亚秒块时钟（backtest.blockClock；T308 续 2026-12-06）──
    // tick.timestamp 是整秒 block_time：同一秒的 tick 在去抖器时钟上「同时」到达，买评估去抖
    // 的评估单位是一秒（signalDebounceMs 在 (0,1000) 内取任何值行为都一样）；实盘是墙钟尾随
    // 去抖，去抖 < 块间隔（450ms）时评估单位是一个块——两个虚拟窗口严格 A/B 的主因。
    // 开（缺省）：按 core/block-clock 给每个块一个亚秒时刻（同块同刻、相邻块间隔 450ms），买评估
    // 去抖 / FP 重评节拍 / 门层内存拉数 as-of 截窗都用它；卖侧时钟不变（仍用整秒 tickTs）。
    // 2026-12-06 用户裁定「翻开」（先看效率代价）：缺省开 = 回测采用与实盘同一评估形态；
    // 三窗 A/B 整秒合并 327 票 +19.1842 B → 按块评估 343 票 +18.8497 B。显式
    // backtest.blockClock=false 才回到旧行为（整秒合并评估 = 2026-12-06 之前全部回测基线的口径）。
    this._blockClockOn = backtestConfig.blockClock !== false;
    this._blockClock = null;
    // 块间隔：缺省协议出环节拍 450ms（core/block-clock 头注：流内平均间隔被偶发停顿撑大，不能当节拍用）；
    // 实验级 backtest.blockIntervalMs 显式覆盖（链上出块速度变了才需要；非法值 BlockClock 构造即抛）
    this._blockIntervalMs = backtestConfig.blockIntervalMs;
    this.logger.info(this._experimentId, 'BacktestEngine', this._blockClockOn
      ? `⏱ 回测亚秒块时钟已启用（缺省；backtest.blockClock=false 可关）：同一块 tick 同一时刻、相邻块间隔 ${this._blockIntervalMs === undefined ? '协议节拍 450' : this._blockIntervalMs}ms——买评估去抖 ${wsConfig.signalDebounceMs ?? 1500}ms < 块间隔即按块评估（对齐实盘墙钟尾随去抖）`
      : `⏱ 回测亚秒块时钟：关（backtest.blockClock=false=旧行为：买评估去抖 ${wsConfig.signalDebounceMs ?? 1500}ms 按整秒合并评估，参数在 (0,1000) 内不改变行为——2026-12-06 之前的回测基线口径）`);

    // 6.7 引擎级止损双腿（虚拟↔回测一致性 2026-10-10 对齐，a21fa102 配对案）：语义
    //     与实时引擎 FourMemeWssTradingEngine 完全一致——不配 stopLoss 段 = 机制完全
    //     关闭（存量回测实验零变化）。回测形态差异：触发时刻全部用 tick 虚拟时钟
    //     （tick 路径=tickTs；扫描路径=当前回放到的 tickTs，等价实时的墙钟扫描）；
    //     毕业兜底不走扫描（虚拟的扫描挂点在回放里由事件消费指针的重试语义等价
    //     覆盖——卖出失败不推进指针每 tick 重试，见 _consumeGraduationEvents）
    const _sl = experimentConfig.stopLoss || {};
    const _slTimeMin = Number(_sl.timeStopMinutes);
    const _slPricePct = Number(_sl.priceStopPercent);
    this._stopLossTimeSec = Number.isFinite(_slTimeMin) && _slTimeMin > 0 ? _slTimeMin * 60 : null;
    this._stopLossPricePct = Number.isFinite(_slPricePct) && _slPricePct < 0 ? _slPricePct : null;
    const _slScanSec = Number(_sl.scanIntervalSec);
    this._stopLossScanMs = Number.isFinite(_slScanSec) && _slScanSec > 0 ? _slScanSec * 1000 : null;
    this._stopLossEnabled = !!(this._stopLossTimeSec || this._stopLossPricePct);
    this._lastStopLossScanTs = null;
    if (this._stopLossEnabled) {
      this.logger.info(this._experimentId, 'BacktestEngine',
        `🛡️ 止损双腿已启用(回测) | ${this._stopLossTimeSec != null ? `时间止损: 持有>${Math.round(this._stopLossTimeSec / 60)}min仍浮亏或持平全清 ` : ''}` +
        `${this._stopLossPricePct != null ? `价格止损: 现价≤成本${this._stopLossPricePct}%全清 ` : ''}` +
        `| 持仓扫描=${this._stopLossScanMs != null ? this._stopLossScanMs / 1000 + 's(虚拟时钟)' : '未配置（仅 tick 路径）'}`);
    }

    // 6.7b 流动性止损已随 T233 腿化退役（2026-11-24）——stallClose 段由
    // _resolveStrategyPack fail-fast 拒启；断流卖出=stall 签名卖腿。
    // T233 stall 断流卖腿驱动（回测侧，与实时同款）：存在 stall 签名卖腿 → 主循环
    // 1s 节流驱动启用（评估全部卖腿——补「回测断流票其它卖腿永不评估」的 parity
    // 缺口向 live 对齐）；与旧 stallClose 机制互斥共存（v13 包走旧、v14 包走新）
    const _btSellLegs = this._strategyEngine ? this._strategyEngine.getAllStrategies().filter(x => x.action === 'sell') : [];
    const _btStallLegs = _btSellLegs.filter(lg => isStallSellLeg(lg));
    this._stalledSellLegScanEnabled = _btStallLegs.length > 0;
    this._stalledScanAfterSec = (() => {
        for (const lg of _btStallLegs) {
            if (typeof lg.stalledScanAfterSec === 'number' && lg.stalledScanAfterSec > 0) return lg.stalledScanAfterSec;
        }
        return DEFAULT_STALLED_SCAN_AFTER_SEC;
    })();
    this._lastStalledSellLegScanTs = null;
    if (this._stalledSellLegScanEnabled) {
      this.logger.info(this._experimentId, 'BacktestEngine',
        `⏱️ 断流卖腿 1s 驱动已启用(回测) | stall 腿=${_btStallLegs.length} 预扫门=${this._stalledScanAfterSec}s（虚拟时钟）`);
    }

    // 6.9b T189 burst 承接冷盘（与实时引擎同配置同判据，回测 parity 红线；虚拟时钟
    //     版挂主循环 stallClose 同位 1s 节流——ring 由 FA processTick 统一记录）
    const _bcCfg = this._strategyDefinition ? this._strategyDefinition.burstCooldown : undefined;
    this._burstCooldown = _bcCfg ? {
      check1Sec: Number.isFinite(Number(_bcCfg.check1Sec)) ? Number(_bcCfg.check1Sec) : BURST_COOLDOWN_DEFAULTS.check1Sec,
      check1MinAbsorbBnb: Number.isFinite(Number(_bcCfg.check1MinAbsorbBnb)) ? Number(_bcCfg.check1MinAbsorbBnb) : BURST_COOLDOWN_DEFAULTS.check1MinAbsorbBnb,
      check2ConfirmSec: Number.isFinite(Number(_bcCfg.check2ConfirmSec)) ? Number(_bcCfg.check2ConfirmSec) : BURST_COOLDOWN_DEFAULTS.check2ConfirmSec,
      check2Sec: Number.isFinite(Number(_bcCfg.check2Sec)) ? Number(_bcCfg.check2Sec) : BURST_COOLDOWN_DEFAULTS.check2Sec,
      check2MinAbsorbBnb: Number.isFinite(Number(_bcCfg.check2MinAbsorbBnb)) ? Number(_bcCfg.check2MinAbsorbBnb) : BURST_COOLDOWN_DEFAULTS.check2MinAbsorbBnb,
    } : null;
    if (this._burstCooldown) {
      this._factorAggregator.setBurstCrewRingEnabled(true);
      this._lastBurstCdScanTs = null;
      this.logger.info(this._experimentId, 'BacktestEngine',
        `🛡️ burst承接冷盘已启用(回测) | 批1:${this._burstCooldown.check1Sec}s承接<${this._burstCooldown.check1MinAbsorbBnb}B 立即清仓` +
        `｜批2:${this._burstCooldown.check1Sec}~${this._burstCooldown.check2Sec}s承接<${this._burstCooldown.check2MinAbsorbBnb}B（虚拟时钟 1s 节流扫描）`);
    }

    // 7. 批量写入缓冲区
    const { BacktestWriteBuffer } = require('../backtest/BacktestWriteBuffer');
    this._writeBuffer = new BacktestWriteBuffer(supabase, this.logger);
    this._writeBufferEnabled = experimentConfig.backtest?.writeBufferEnabled !== false;
    this.logger.info(this._experimentId, 'BacktestEngine', this._writeNormalSignals
      ? '🧹 回测 normal 信号落库：开（backtest.writeNormalSignals=true——未归入任何点位类型的信号仍写 strategy_signals 行）'
      : '🧹 回测 normal 信号不落库（缺省；backtest.writeNormalSignals=true 可打开——仅跳过 strategy_signals 行，触发记账/回放结果零变化）');

    // 7.5 TPA 持仓因子门（2026-11-29 用户裁定重构：旧 trigger 触发层+block 体系废除，
    //     改为统一门层独立门段）。无条件轻量构造（config.tpaGate 缺省=全默认；门激活由
    //     pointType policy 的 tpaCheck 键决定，缺省 skip=零资源零行为）；回测信号时刻
    //     零 DB——setWalletTicksIndex 内存索引（见 _runLoadPipeline，ticks 装载完成后）。
    //     _alignClassifiedAsOf=true（防前视：分类可见时刻>asOf 的 token 不计 bad_action）。
    const { TpaGateService } = require('../../market-analysis/tpa-gate');
    this._tpaGateService = new TpaGateService(experimentConfig.tpaGate || {}, {
      logger: this.logger,
      alignClassifiedAsOf: true,
    });

    // 8. 买评估去抖（虚拟时钟模式：回放循环每 tick 前 advance 推进）
    const { TickDebouncer } = require('../core/TickDebouncer');
    this._buyDebouncer = new TickDebouncer({
      debounceMs: wsConfig.signalDebounceMs ?? 1500,
      maxWaitMs: wsConfig.signalDebounceMaxWaitMs ?? 5000,
      mode: 'virtual',
      onFire: (tokenAddress, tick, fireTs) => this._runBuyEvaluation(tokenAddress, tick, fireTs),
    });

    // 8b. 买信号发射节流（T110 2026-11-03 用户裁定「全局买信号机制」——回测同步
    // 生效）：per-token 冷却双门（时间 AND 新 ticks）+发射帽，时钟=fireTs 虚拟
    // 时钟（本类禁 Date.now 前视红线同源，semantics 与实时引擎逐字一致——检查点
    // 即记账，门拒/执行失败不退还）
    const { BuySignalThrottle } = require('../core/BuySignalThrottle');
    this._buySignalThrottle = new BuySignalThrottle(
      wsConfig.buySignalCooldownMs, wsConfig.buySignalMaxPerToken, wsConfig.buySignalCooldownTicks);

    // 8.5 卖出确认去抖（虚拟时钟模式：首真 tick 起计不重置；minTicks 双门同键透传——
    // virtual 时钟只在 tick 到达时推进，maxWait 强制门对死票无法触发（时钟静止），
    // 活票 advance 检查等价 real，见 SellConfirmDebouncer 头注）。
    // T263（2026-11-29 用户裁定「每一个卖腿都要有自己的 debounce 策略跟冻结时间……全部作为
    // 卖出策略的一部分」）：引擎级缺省（wsConfig.sellDebounce*）退役——去抖配置在策略包
    // 卖腿上（bypassDebounce 立即卖 / sellDebounce 三键确认窗），每次 touch 必带腿级三键；
    // 构造值是中性占位。回测单段喂食天然无重复 tick
    const { SellConfirmDebouncer } = require('../core/SellConfirmDebouncer');
    this._sellConfirmDebouncer = new SellConfirmDebouncer(sellDebouncerCtorParams('virtual',
      (tokenAddress, tick, fireTs, info) => this._onSellDebounceFire(tokenAddress, tick, fireTs, info)));
    const retiredKeys = retiredSellDebounceKeys((this._experiment?.config || {})[wsSection]);
    if (retiredKeys.length > 0) {
      this.logger.warn(this._experimentId, 'BacktestEngine',
        `⚠ 实验配置 ${wsSection} 携带已退役键 ${retiredKeys.join('/')}（T263：卖腿去抖是策略包卖腿的一部分，`
        + `逐腿看 sellDebounce/bypassDebounce——这三个键不再生效）`);
    }
    const loadedLegs = this._strategyEngine ? this._strategyEngine.getAllStrategies() : [];
    this._maxSellDebounceMs = maxSellDebounceMs(loadedLegs);
    this.logger.info(this._experimentId, 'BacktestEngine',
      `交易金额配置 | tradeAmount=${this._tradeAmount}，debounce=${wsConfig.signalDebounceMs ?? 1500}ms` +
      `，卖确认去抖=腿级配置（T263）[${summarizeSellLegDebounce(loadedLegs)}]`);

    // 9. 加载回放数据 + 预载流水线（P13，2026-10-13 perf13 装载画像定因：9-9.5
    //     预载串行链 74s——叙事 29.7 + graduation 17.1 + 索引/sniper 25.5 + TPA 1.3，
    //     其中三项不依赖 ticks，可与 ticks 拉取 165s 并行藏入）
    await this._loadTokenMetadata();
    await this._runLoadPipeline();
  }

  /**
   * 装载段流水线（P13，2026-10-13）：_loadTokenMetadata 之后的全装载编排。
   * 组 A（不依赖 _ticks：叙事预载 9.1 / AVE 快照 9.3 / sniper 画像 9.4.5 / TPA 门
   * token 分类预载——各自方法头有完整背景注释）与 ticks 拉取并行；
   * 组 B（graduation 批间 IO + EarlyParticipant 回放索引纯 CPU，两项互补）在 ticks
   * 完成后并行；TPA 门钱包索引注入最后（setWalletTicksIndex 消费 _ticks，
   * 纯 CPU 建索引，注入后信号时刻零 DB）。失败语义与串行版逐字一致：叙事预载/
   * graduation 失败 throw 阻断启动，AVE/sniper/TPA 门预载内部 fail-open 不 reject
   * （preloadTokenProfiles 单批失败 warn 不写 cache，语义见 TpaGateService）；
   * Promise.all 对每个输入挂 handler，无 unhandled rejection 面。
   * DB 并发峰值 = ticks 装载（双平台并行后 5+5）+ 五条预载分页流 ≈ 15（全部
   * 只读页查询；P5 实证 5 并发安全、P3d 龙头 5 并发共存，双平台并发翻倍属
   * P14b 实证范围，超时重试 PAGE_ATTEMPTS=3 兜底 fail-loud 不静默）。
   * 2026-12-15 回测提速：无 legacy preBuy 买腿时跳过 AVE 同名快照 / sniper 画像 /
   * EarlyParticipant 回放索引；无激活点位类型 tpaCheck=active 时跳过 TPA token
   * 分类预载与钱包索引（两项都只跳过无消费点的预载，运行时链路零变化）。
   */
  /**
   * legacy preBuy 链路是否被本实验的买腿使用（旧字段全空 → 三个旧预载白做：
   * sniper 画像全表扫描 / AVE 同名快照装载 / EarlyParticipant 回放索引）。
   */
  _usesLegacyPreBuy() {
    const strategies = this._strategyEngine && typeof this._strategyEngine.getAllStrategies === 'function'
      ? this._strategyEngine.getAllStrategies() : [];
    return strategies.some((s) => s && s.action === 'buy' && (
      (s.preBuyCheckCondition && String(s.preBuyCheckCondition).trim() !== '')
      || (s.repeatBuyCheckCondition && String(s.repeatBuyCheckCondition).trim() !== '')
    ));
  }

  /**
   * 有效点位类型里是否存在 tpaCheck === 'active'（与 _classifyPointType 同一份激活表：
   * 注册表缺省 ∪ 实验 config.pointTypes.active 覆盖）；无 → TPA 预载与钱包索引全部跳过。
   * 可选 pointTypes 参数仅供单测注入。
   */
  _isTpaGateActiveForLoad(pointTypes = null) {
    if (!this._strategyResolved || !this._strategyResolved.modules || !this._strategyResolved.modules.pointType) {
      return false;
    }
    const types = pointTypes || require('../../market-analysis/point-type-router').POINT_TYPES;
    const active = this._pointTypeActiveById;
    for (const t of types || []) {
      const on = active && Object.prototype.hasOwnProperty.call(active, t.id)
        ? active[t.id] === true : t.active !== false;
      if (on && t.policy && t.policy.tpaCheck === 'active') return true;
    }
    return false;
  }

  async _runLoadPipeline() {
    const tpa = this._tpaGateService;
    const legacyPreBuy = this._usesLegacyPreBuy();
    const tpaLoadActive = !!(tpa && this._isTpaGateActiveForLoad());
    const groupA = [
      this._loadWssTicks(),
      this._preloadNarrativeRows(),
      // graduation 只依赖 _tokenMeta（不依赖 _ticks）：与 tick 拉取并行，不再放在
      // ticks 全部完成后的组 B 里串行等 8 秒（2026-12-15 回测提速第二批）。
      this._loadGraduationEvents(),
    ];
    if (legacyPreBuy) {
      groupA.push(this._loadSameNameSnapshots(), this._preloadSniperFlagsSafe());
    } else {
      this.logger.info(this._experimentId, 'BacktestEngine',
        '🧹 跳过 legacy preBuy 预载（无买腿携带 preBuyCheckCondition/repeatBuyCheckCondition）：AVE 同名快照 / sniper 画像 / EarlyParticipant 回放索引不加载');
    }
    if (tpaLoadActive) {
      groupA.push(this._preloadTpaTokenProfiles(tpa));
    } else if (tpa) {
      this.logger.info(this._experimentId, 'BacktestEngine',
        '🧹 跳过 TPA 门预载与钱包索引（无激活点位类型 tpaCheck=active）');
    }
    await Promise.all(groupA);
    this.logger.info(this._experimentId, 'BacktestEngine',
      `📊 回放数据就绪: ${this._ticks.length} 笔 tick，${this._tokenMeta.size} 个代币元数据`);

    // T148 per-token tick 索引（门链三服务 pullTicks 内存源——回测引擎刻意不注入
    // pullTicks 导致因子/cheat/BP 三门每信号各查一次 Supabase DB=回测最大瓶颈，
    // bt-v135 实测 3 交易/20min vs 预期 15min/149 交易）。索引=Map<lower(token),
    // tick[]>（_ticks 全局按 block_time 排序→per-token 子列天然时序；锚截窗用
    // 线性回扫尾行计数——服务侧锚语义=block_time≤anchorMs 行数宁多勿少近似）。
    // anchorMs 参数=毫秒时间戳（服务侧 _pullTicks 传法）；行格式=cache 原始行
    // 与 DB 查询返回逐位一致（buildBuyPointSnapshot/buildSnapshotFromRows 直消费）。
    // T308 续 亚秒块时钟标注：开关开 → 给全量回放数组逐笔写 t.vt（块级亚秒时刻）。必须在
    // per-token 索引构建之前——索引行与 _ticks 是同一批对象，门层内存拉数的 as-of 截窗按 vt
    // 截（memPullTicksFromIndex），晚于评估时刻的同秒后续块不得被拉进来。
    if (this._blockClockOn) {
      const { BlockClock } = require('../core/block-clock');
      // ⚠块间隔=协议节拍 450ms（首版曾用「流内最小二乘实测」450.1~450.2ms：被偶发停顿撑大的平均值，节拍
      // 略微超前 → 回钳 4.2%~4.9%、相邻块间隔被压到最小 225~352ms；固定 450 在三个时期真实流上回钳为 0）
      this._blockClock = new BlockClock({ blockIntervalMs: this._blockIntervalMs });
      const n = this._blockClock.annotate(this._ticks);
      const st = this._blockClock.stats;
      this.logger.info(this._experimentId, 'BacktestEngine',
        `⏱ 亚秒块时钟标注完成: ${n} tick / ${st.blocks} 块（块间隔 ${this._blockClock.blockIntervalMs}ms${this._blockIntervalMs === undefined ? '=协议节拍' : '=实验级覆盖'}；` +
        `秒边界对齐 ${st.clampUp} 次 / 回钳 ${st.clampDown} 次 / 块号倒退重锚 ${st.reanchored} 次` +
        `${st.timeRegress ? ` / block_time 倒退 ${st.timeRegress} 次` : ''}${st.noBlock ? ` / 缺块号回落整秒 ${st.noBlock} 行` : ''}）`);
      // 节拍校验：回钳占比 > 1% = 所用块间隔与这条流的真实出环节拍不符——ERROR 留痕（不中断回放；
      // 跑批后的完整性检查「ERROR 全为 0」会抓到）
      const _cad = this._blockClock.checkCadence();
      if (!_cad.ok) {
        this.logger.error(this._experimentId, 'BacktestEngine',
          `⏱ 亚秒块时钟节拍校验失败：回钳 ${_cad.clampDown} / ${_cad.blocks} 块 = ${(_cad.clampDownRatio * 100).toFixed(2)}%（> 1%）——` +
          `块间隔 ${this._blockClock.blockIntervalMs}ms 与该窗口的真实出环节拍不符，按块评估的语义可能退化（回钳把相邻块间隔压小）。` +
          `核对链上出块速度；确需覆盖用 backtest.blockIntervalMs 显式给出`);
      }
    }
    this._tokenTickIndex = new Map();
    for (const t of this._ticks) {
      const addr = String(t.token_address || '').toLowerCase();
      if (!addr) continue;
      let arr = this._tokenTickIndex.get(addr);
      if (!arr) { arr = []; this._tokenTickIndex.set(addr, arr); }
      arr.push(t);
    }
    this.logger.info(this._experimentId, 'BacktestEngine',
      `📋 per-token tick 索引就绪: ${this._tokenTickIndex.size} tokens（门链 pullTicks 内存源）`);

    if (legacyPreBuy) await this._buildEarlyReplayIndex();

    // TPA 门钱包索引注入（2026-11-29 重构后唯一消费 _ticks 的 TPA 步）：本实验全量
    // ticks 建 wallet→ticks 索引——注入后信号时刻 DB 分支不可达（零 DB 红线；
    // 口径=注入实验口径 ticks，平台过滤后——架构性偏离 #4 已接受）
    // ★先补 block_time（T266 事故修复）：钱包索引按 t.block_time 取时间，回放 tick 对象只带 timestamp——
    //   缺字段的行被静默过滤，钱包画像只剩「已被门层 mem pull 就地补过的票」上的 ticks（见 ensureTicksBlockTime）
    if (tpaLoadActive) {
      const annotated = ensureTicksBlockTime(this._ticks);
      const traders = tpa.setWalletTicksIndex(this._ticks);
      this.logger.info(this._experimentId, 'BacktestEngine',
        `TPA 门钱包索引注入: ${this._ticks.length} 笔 → ${traders} wallets（补 block_time ${annotated} 笔）`);
    }
  }

  /** TPA 门 token 分类预载（P14 抽方法入组 A）：token_profiles 批量入 cache，
   *  信号时刻全命中零 DB。单批失败 warn 不写 cache 该批运行期按需重查（fail-open） */
  async _preloadTpaTokenProfiles(tpa) {
    const cachedTps = await tpa.preloadTokenProfiles([...this._tokenMeta.keys()], this._getClient());
    this.logger.info(this._experimentId, 'BacktestEngine',
      `TPA 门 token 分类预载: ${this._tokenMeta.size} token → cache ${cachedTps}`);
  }

  /**
   * 9.1 叙事结果预载（回测性能 2026-10-12；P13 抽方法入组 A）：带
   * narrativeCallCondition / narrativeTriggerCondition（C84 触发腿）的实验回放中
   * 每 token 首次直调走 analyze 缓存命中路径 = 2 次 DB 往返（token_narrative 行 +
   * 语料推文缓存行）≈34ms×N 串行（e50 实测 4007 次命中=137s）。装载时按 token
   * 集合批量预拉灌内存层，组装代码不变只换数据源——行为 bit-identical；无叙事
   * 条件字段的实验不预载（无直调 = 预载白拉）
   */
  async _preloadNarrativeRows() {
    if (!this._strategyEngine.getAllStrategies().some(s => s.action === 'buy'
      && (s.narrativeCallCondition || s.narrativeTriggerCondition))) {
      return;
    }
    const _npT0 = Date.now();
    const _np = await this._narrativeCaller.preload([...this._tokenMeta.keys()]);
    // C84 新模型腿：预载行灌 FA 叙事因子常量（单一买 condition 内 narrativeRating
    // 门的数据源）。rating=token 级全局快照——时序穿越与 narrativeRating 直调同
    // 声明（当前语料分析历史 token，结论只看相对增量）；数值链与 caller 命中路径
    // 同源（categoryToRating(resolveFinalRating(row))，非 1/2/3 归 9）。键用
    // _tokenMeta 原键（FA state 键=registerToken 实参原样），rowCache 小写查表。
    // 缺行 token 不注入 → narrativeRating=null → 条件恒 false 不买（fail-closed，
    // 与实时「分析未完成不交易」同向）
    let _injected = 0;
    if (this._strategyEngine.getAllStrategies().some(s => s.action === 'buy' && s.narrativeTriggerCondition)) {
      const FourMemeFactorAggregator = require('../../services/FourMemeFactorAggregator');
      const { deriveSuperIpLabels } = require('../../core/narrative/superip-labels.js');
      const { resolveFinalRating, categoryToRating } = await import('../../narrative/utils/rating-utils.mjs');
      for (const addr of this._tokenMeta.keys()) {
        const row = _np.rowCache.get(String(addr).toLowerCase());
        if (!row) continue;
        const _n = categoryToRating(resolveFinalRating(row));
        // C88 超级IP两标签常量注入（2026-10-18 CZ 出书簇）：rowCache select('*') 已含
        // event/event_score 列零额外查询，superip-labels 零列推导（与实时状态机回填
        // 三态同形；C88 前旧行无 hit 键 → slogan null）
        const _sip = deriveSuperIpLabels(row.event_result, row.event_score_result);
        FourMemeFactorAggregator.setNarrativeFactors(addr, {
          rating: [1, 2, 3].includes(_n) ? _n : 9,
          rounds: 1,
          completedAt: row.analyzed_at ? Date.parse(row.analyzed_at) : null,
          accountOnly: false,
          inFlight: false,
          // 叙事类型常量注入（Nightshift 案 2026-10-17）：rowCache select('*') 已含
          // token_category 列零额外查询；GMGN 条件层 narrativeCategory 因子源
          category: row.token_category ?? null,
          superIp: _sip.narrativeSuperIp ?? null,
          recognizedEntitySlogan: _sip.narrativeSuperIpSlogan ?? null,
        });
        _injected++;
      }
    }
    this.logger.info(this._experimentId, 'BacktestEngine',
      `叙事预载: ${_np.rowCache.size}/${this._tokenMeta.size} 行 + 语料推文 ${_np.tweetRows} 行` +
      `（${Date.now() - _npT0}ms${_injected ? `，FA 叙事常量注入 ${_injected}` : ''}）`);
  }

  /**
   * 9.4.5 sniper 画像全表预载（P12，2026-10-13 perf12 探针定因；P13 抽方法入
   * 组 A）：回放期 early 检查的 sniper 标志 miss 现查是碎 RTT 堆积（perf12
   * 实测 1626 批 / 5072 址 / 52428ms = earlySvc 96.5%，纯 CPU 仅 ~1.2s）。
   * 启动期一次全表 SELECT（TPA preloadOfflineProfiles 同款 cursor 分页形状）
   * 灌 boolean 缓存，运行期 miss 集归零（miss=不在表=无行=非 sniper，与现查
   * 空行 bit 一致）。失败 fail-open 运行期现查（不设全表标志=行为同未优化）；
   * 实时引擎不注入（单 token 低频 miss，实例缓存已够）
   */
  async _preloadSniperFlagsSafe() {
    const _spT0 = Date.now();
    try {
      const _sp = await this._preBuyCheckService.earlyParticipantService.preloadSniperFlags(this._getClient());
      this.logger.info(this._experimentId, 'BacktestEngine',
        `sniper 画像预载: ${_sp.rows} 行（${Date.now() - _spT0}ms）→ 运行期 miss 零查询`);
    } catch (e) {
      this.logger.warn(this._experimentId, 'BacktestEngine',
        `sniper 画像预载失败（fail-open，运行期现查）: ${e.message}`);
    }
  }

  /**
   * 9.4 EarlyParticipant 回放 ticks 索引（bc4f756e 性能案 2026-09-28；P13 抽方法
   * 入组 B）：回测期每触发买信号的早期参与者检查原本现查 wss_price_ticks（90s
   * 窗，一 signal 一次 DB 往返）；回放数据已全量在内存——按 token 分桶预建索引
   * 注入检查服务（TPA setHistoricalTicks 同款形态）。桶内 (timestamp, log_index)
   * 升序对齐 SQL order by block_time, log_index；查询语义（闭区间/outlier=false/
   * usd 非空/过滤后截断/桶 miss=空统计）见服务侧注释
   */
  async _buildEarlyReplayIndex() {
    const _epIdx = new Map();
    for (const t of this._ticks) {
      let arr = _epIdx.get(t.token_address);
      if (!arr) { arr = []; _epIdx.set(t.token_address, arr); }
      arr.push(t);
    }
    for (const arr of _epIdx.values()) {
      arr.sort((a, b) => (a.timestamp - b.timestamp) || ((a.log_index ?? 0) - (b.log_index ?? 0)));
    }
    this._preBuyCheckService.earlyParticipantService.setReplayTicksIndex(_epIdx);
    this.logger.info(this._experimentId, 'BacktestEngine',
      `EarlyParticipant 回放索引注入: ${this._ticks.length} 笔 → ${_epIdx.size} 个 token 桶`);
  }

  /**
   * token 宇宙元数据装载路由（FA registerToken / 落库 / totalSupply 用）。
   * 三通道：sourceExperimentId 在场=旧通道 experiment_tokens；
   * caseCollectionId 在场=Case 集合通道（2026-11-20，case_collection_tokens
   * .token_meta 快照）；否则=时间范围通道 wss_events token_create 派生。
   * tokenAddresses 单票裁剪在各通道汇合点统一生效（_tokenMeta 是 token 集合
   * 唯一真相源；可与 Case 集合叠加=集合内再选子集）。
   */
  async _loadTokenMetadata() {
    const supabase = this._getClient();
    if (this._sourceExperimentId) {
      await this._loadTokenMetadataFromSourceExperiment(supabase);
    } else if (this._caseCollectionId) {
      await this._loadTokenMetadataFromCaseSet(supabase);
    } else {
      await this._loadTokenMetadataFromEvents(supabase);
    }
    // 单票 token 集限定（m4ga-v12 案）：_tokenMeta 是 token 集合唯一真相源
    //（ticks 装载/graduation/叙事预载全下游）——此处单点裁剪即全链生效
    if (this._tokenAddressFilter) {
      const res = filterTokenMetaByAddresses(this._tokenMeta, this._tokenAddressFilter);
      const missNote = res.missing.length
        ? `；⚠️ ${res.missing.length} 个限定地址不在回测 token 集（将零 ticks 零信号）: ${res.missing.join(', ')}`
        : '';
      this.logger.warn(this._experimentId, 'BacktestEngine',
        `token 集限定 (backtest.tokenAddresses): token 集 ${res.before} 票 → ${res.kept} 票${missNote}`);
    }
  }

  /** 旧通道：源实验 experiment_tokens → 代币元数据 */
  async _loadTokenMetadataFromSourceExperiment(supabase) {
    let from = 0;
    for (;;) {
      const { data, error } = await supabase
        .from('experiment_tokens')
        .select('token_address, token_symbol, created_at, raw_api_data, creator_address, platform, launch_price_bnb')
        .eq('experiment_id', this._sourceExperimentId)
        .order('created_at', { ascending: true })
        .range(from, from + TICK_PAGE_SIZE - 1);
      if (error) throw new Error(`读取源实验代币元数据失败: ${error.message}`);
      for (const row of data || []) {
        this._tokenMeta.set(row.token_address, {
          symbol: row.token_symbol || '',
          name: row.raw_api_data?.name || '',
          platform: row.platform || 'fourmeme',
          createdAtSec: row.created_at ? new Date(row.created_at).getTime() / 1000 : null,
          totalSupply: Number(row.raw_api_data?.totalSupply) || 0,
          creator: row.creator_address || row.raw_api_data?.creator || null,
          // gang 毕业阈值 BNB 化（2026-10-27 接入：raw_api_data.gradAmtBnb 由
          // _buildGangTokenRecord 落档；非 gang 行无此键 → null 不影响 flap/fourmeme）
          graduationThresholdBnb: Number(row.raw_api_data?.gradAmtBnb) > 0
            ? Number(row.raw_api_data?.gradAmtBnb) : null,
          // T304 dev 筹码两键识别锚：raw_api_data=collector info 本体（txHash 原生字段；缺键=null fail-open）
          createTxHash: row.raw_api_data?.txHash || null,
          // 每票真实发行价 P₀（回填列；null → FA 回落平台常量；ignoreLaunchPriceBnb 时强制 null）
          launchPriceBnb: this._ignoreLaunchPriceBnb ? null : (Number(row.launch_price_bnb) > 0 ? Number(row.launch_price_bnb) : null),
        });
      }
      if (!data || data.length < TICK_PAGE_SIZE) break;
      from += TICK_PAGE_SIZE;
      if (from > MAX_TICK_PAGES * TICK_PAGE_SIZE) throw new Error('源实验代币数超出分页保护上限');
    }
  }

  /**
   * 时间范围通道：窗口内 wss_events kind='token_create' 事件 → 代币元数据
   * （payload=collector info 本体，与 experiment_tokens.raw_api_data 字段名刻意
   * 一致——FourMemeWssTradingEngine「字段名两边刻意一致」约定，映射逐键对齐旧
   * 通道 _tokenMeta 形状）。
   * 查询纪律（对齐 ticks 装载 _fetchPlatformTicksRows 同款）：wss_events 表禁
   * ORDER BY 形状（同表 gang 首跑 .order('id') 组合过滤 8.2s statement timeout
   * 实证，红线 11 同款）——count exact + 无序 limit 一次拉全并对账（count ≤ 页
   * 上限且行数==count）；count > 上限时**不可**用 id-cursor keyset 翻页（无序页
   * 是任意子集，afterId=max(页) 会跳过 id≤max 未返回的行——gang _loadTokenMapFromDb
   * 的 keyset 形状安全仅因 gang token 数远小于页大小），改窗口时间中点二分递归
   *（ms 整数分割无重无漏：左 [s,mid] lte / 右 [mid+1,e] gte）；叶子窗口（≤1s，
   * BSC 0.75s 出块同秒千级新 token 物理不可能）仍 count>上限 / count≤上限但行数
   * 失配 → throw fail-loud（对账机制防漏不兜底）。platform 单值 .eq 顺序循环
   *（红线：勿 .in 多值）。
   * 表无唯一约束（多实验并发重复行）→ 按 token_address 去重取最早 block_time 行
   *（PrecheckFailRetryService / backtest-token-case 同口径）。
   * flap/gang info 不带 totalSupply 键 → 固定 1e9（常量从两 collector 模块 lazy
   * require，避免顶层引入重依赖）。
   */
  async _loadTokenMetadataFromEvents(supabase) {
    const EVENT_PAGE_LIMIT = 1000; // = Supabase max-rows 硬上限（gang 同表先例同值）
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // 装载提速（2026-12-17）：窗口 token_create 派生集 sidecar（与 tick 缓存同 scope 目录）。
    // 正常模式：查询后原子写快照（含派生九键 meta，重启/重跑免再查）；frozen 只读模式：
    // 只读快照（零 DB 查询；缺失/形状不符 fail-loud——同窗多臂须用同一份 token 集）。
    const _metaPlatformKey = this._platforms.slice().sort().join('+');
    const _metaSidecarFile = `token-meta-${sha1Hex(`${this._tickCacheScopeKey}|${_metaPlatformKey}`).slice(0, 16)}.json`;
    const _canUseMetaSidecar = !!(this._tickCache && this._tickCacheScopeKey
      && !this._sourceExperimentId && !this._caseCollectionId);
    if (this._frozenTickCache === true && _canUseMetaSidecar) {
      const _cached = this._tickCache.readMetaJson(this._tickCacheScopeKey, _metaSidecarFile);
      if (!_cached) {
        throw new Error(`frozen 只读模式缺少窗口 token 元数据快照（${this._tickCacheScopeKey}/${_metaSidecarFile}）——请先用正常模式（不设 BACKTEST_TICK_CACHE_FROZEN）跑一次预热缓存`);
      }
      if (_cached.version !== 1 || _cached.scopeKey !== this._tickCacheScopeKey
        || _cached.platformKey !== _metaPlatformKey
        || _cached.startMs !== this._startTimeFilter || _cached.endMs !== this._endTimeFilter
        || !Array.isArray(_cached.entries)
        || !_cached.platformCounts || typeof _cached.platformCounts !== 'object') {
        throw new Error(`窗口 token 元数据快照形状不符（${this._tickCacheScopeKey}/${_metaSidecarFile}）：清掉该 sidecar 后用正常模式重跑预热`);
      }
      for (const _p of this._platforms) {
        if (typeof _cached.platformCounts[_p] !== 'number') {
          throw new Error(`窗口 token 元数据快照缺平台计数 ${_p}（${this._tickCacheScopeKey}/${_metaSidecarFile}）`);
        }
      }
      for (const _entry of _cached.entries) {
        if (!Array.isArray(_entry) || _entry.length !== 2 || !_entry[1] || typeof _entry[1] !== 'object') {
          throw new Error(`窗口 token 元数据快照条目形状不符（${this._tickCacheScopeKey}/${_metaSidecarFile}）`);
        }
        this._tokenMeta.set(_entry[0], _entry[1]);
      }
      for (const _p of this._platforms) {
        this.logger.info(this._experimentId, 'BacktestEngine',
          `时间范围通道 token 集 (${_p}): 窗口 token_create ${_cached.platformCounts[_p]} 票`);
      }
      this.logger.info(this._experimentId, 'BacktestEngine',
        `🧊 token 元数据 frozen 快照命中: ${_cached.entries.length} 票（${_metaSidecarFile}，零 DB 查询；savedAt=${_cached.savedAt || '?'}）`);
      if (this._tokenMeta.size === 0) {
        this.logger.warn(this._experimentId, 'BacktestEngine',
          `窗口内无 token_create 事件（${new Date(this._startTimeFilter).toISOString()} ~ ${new Date(this._endTimeFilter).toISOString()}）——空 token 集合法形状，回放将零信号`);
      }
      return;
    }
    const loadPlatform = async (platform) => {
      const collected = new Map();   // token_address → 行（重复事件行去重取最早 block_time）
      const absorb = (rows) => {
        for (const row of rows) {
          const prev = collected.get(row.token_address);
          if (!prev || new Date(row.block_time).getTime() < new Date(prev.block_time).getTime()) {
            collected.set(row.token_address, row);
          }
        }
      };
      const fetchWindowOnce = async (startMs, endMs) => {
        for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt++) {
          const res = await supabase
            .from('wss_events')
            .select('id, token_address, platform, payload, block_time', { count: 'exact' })
            .eq('kind', 'token_create')
            .eq('platform', platform)
            .gte('block_time', new Date(startMs).toISOString())
            .lte('block_time', new Date(endMs).toISOString())
            .limit(EVENT_PAGE_LIMIT);
          if (!res.error) return res;
          if (attempt === PAGE_ATTEMPTS) {
            throw new Error(`读取窗口 token_create 事件失败（${platform} ${new Date(startMs).toISOString()}~${new Date(endMs).toISOString()}，连续 ${PAGE_ATTEMPTS} 次）: ${res.error.message}`);
          }
          await sleep(1000);
        }
      };
      // 二分递归左右分支并行（装载提速）：每个 platform 最多 2 并发计数查询（两平台并行 =
      // 最多 4 并发，≤ 既有 LOAD_POOL_CONCURRENCY=5 先例）；吸收 Map 与顺序无关（按 block_time
      // 取最早行），空窗口/失配/叶子异常语义逐字不变。
      const WINDOW_FETCH_CONCURRENCY = 2;
      let _active = 0;
      const _waiters = [];
      const runLimited = (fn) => new Promise((resolve, reject) => {
        const start = () => {
          _active += 1;
          Promise.resolve().then(fn).then((v) => {
            _active -= 1;
            const next = _waiters.shift();
            if (next) next();
            resolve(v);
          }, (err) => {
            _active -= 1;
            const next = _waiters.shift();
            if (next) next();
            reject(err);
          });
        };
        if (_active < WINDOW_FETCH_CONCURRENCY) start();
        else _waiters.push(start);
      });
      const loadWindow = async (startMs, endMs) => {
        const res = await runLimited(() => fetchWindowOnce(startMs, endMs));
        if (res.count == null) {
          throw new Error(`wss_events token_create count 形状异常（null）: platform=${platform}`);
        }
        const data = res.data || [];
        if (res.count === 0) return;
        if (res.count <= EVENT_PAGE_LIMIT) {
          if (data.length !== res.count) {
            throw new Error(`窗口 token_create 对账失配（无序页 ${data.length} ≠ count ${res.count}）: platform=${platform} ${new Date(startMs).toISOString()}~${new Date(endMs).toISOString()}`);
          }
          absorb(data);
          return;
        }
        if (endMs - startMs < 1000) {
          throw new Error(`窗口二分到 ≤1s 仍 ${res.count} 行 > 页上限（数据形状异常，宁拒不漏）: platform=${platform} ${new Date(startMs).toISOString()}~${new Date(endMs).toISOString()}`);
        }
        const mid = Math.floor((startMs + endMs) / 2);
        // 左半 [start, mid]（lte）/ 右半 [mid+1, end]（gte）——ms 整数分割无重无漏
        await Promise.all([
          loadWindow(startMs, mid),
          loadWindow(mid + 1, endMs),
        ]);
      };
      await loadWindow(this._startTimeFilter, this._endTimeFilter);
      return { platform, collected };
    };
    // 双平台 token_create 查询互相独立 → 并行（保存约一个平台的查询 RTT）；结果按
    // _platforms 原序归并，保持与旧串行路径相同的 _tokenMeta 写入序/日志序（同地址跨
    // 平台覆盖语义不变）。
    const results = await Promise.all(this._platforms.map((p) => loadPlatform(p)));
    // 七键映射抽共享纯函数（2026-11-20 Case 集合通道 _loadTokenMetadataFromCaseSet
    // 共用同一映射，防两通道漂移；此处为纯重构，形状与原内嵌实现逐键一致）
    const { tokenMetaFromCreatePayload } = require('../core/token-create-meta');
    const _platformCounts = {};
    const _entries = [];
    for (const { platform, collected } of results) {
      _platformCounts[platform] = collected.size;
      for (const [address, row] of collected) {
        const _meta = tokenMetaFromCreatePayload(row.platform, row.payload, row.block_time);
        this._tokenMeta.set(address, _meta);
        _entries.push([address, _meta]);
      }
      this.logger.info(this._experimentId, 'BacktestEngine',
        `时间范围通道 token 集 (${platform}): 窗口 token_create ${collected.size} 票`);
    }
    if (_canUseMetaSidecar) {
      for (const _p of this._platforms) {
        if (typeof _platformCounts[_p] !== 'number') _platformCounts[_p] = 0;
      }
      try {
        this._tickCache.writeMetaJson(this._tickCacheScopeKey, _metaSidecarFile, {
          version: 1,
          scopeKey: this._tickCacheScopeKey,
          platformKey: _metaPlatformKey,
          startMs: this._startTimeFilter,
          endMs: this._endTimeFilter,
          savedAt: new Date().toISOString(),
          platformCounts: _platformCounts,
          entries: _entries,
        });
      } catch (e) {
        this.logger.warn(this._experimentId, 'BacktestEngine',
          `窗口 token 元数据 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: ${e.message}`);
      }
    }
    if (this._tokenMeta.size === 0) {
      this.logger.warn(this._experimentId, 'BacktestEngine',
        `窗口内无 token_create 事件（${new Date(this._startTimeFilter).toISOString()} ~ ${new Date(this._endTimeFilter).toISOString()}）——空 token 集合法形状，回放将零信号`);
    }
  }

  /**
   * Case 集合通道（2026-11-20 Case 集合管理系统）：case_collection_tokens
   * .token_meta（wss_events token_create 原始 payload 冻结快照）→ 七键 _tokenMeta。
   * 映射经 core/token-create-meta.js 共享纯函数——与窗口通道逐字节同映射（防两
   * 通道漂移，快照不预映射）。count exact + 无序 limit 一次拉全对账（集合=人管理
   * 量级远小于页上限；超限/失配 fail-loud 宁拒不漏，对齐窗口通道纪律）。
   * 空集合已在 _initializeDataSources 拒启（集合是显式资产，空集=配置错误）。
   */
  async _loadTokenMetadataFromCaseSet(supabase) {
    // JG-6c（2026-11-21）：崩塌域门族全集 2489 票打破「人管理量级」假设——分页
    // 拉全（page 500）+ 总护栏 5000（超限仍 fail-loud 宁拒不漏）；对账=count exact。
    const CASE_MEMBER_LIMIT = 5000, PAGE = 500;
    const { count, error: cErr } = await supabase
      .from('case_collection_tokens')
      .select('id', { count: 'exact', head: true })
      .eq('collection_id', this._caseCollectionId);
    if (cErr) throw new Error(`读取 Case 集合成员数失败: ${cErr.message}`);
    if (count != null && count > CASE_MEMBER_LIMIT) {
      throw new Error(`Case 集合成员 ${count} 超总上限 ${CASE_MEMBER_LIMIT}（数据形状异常，宁拒不漏）`);
    }
    const list = [];
    for (let from = 0; from < count; from += PAGE) {
      const { data: page, error } = await supabase
        .from('case_collection_tokens')
        .select('token_address, platform, token_meta')
        .eq('collection_id', this._caseCollectionId)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`读取 Case 集合成员元数据失败: ${error.message}`);
      if (!page || !page.length) break;
      list.push(...page);
      if (page.length < PAGE) break;
    }
    if (list.length !== (count || 0)) {
      throw new Error(`Case 集合成员对账失配（分页累计 ${list.length} ≠ count ${count}）`);
    }
    const { tokenMetaFromCreatePayload } = require('../core/token-create-meta');
    for (const row of list) {
      const meta = row.token_meta || {};
      // 形状防线（2026-11-22 T205 OOS 复发案）：token_meta 必须是
      // buildTokenMetaSnapshot 正式形状（{payload, blockTimeIso,…}）。临时建集合
      // 脚本写旧扁平直铺形状（{address,symbol,name,…}）时 meta.payload 落空 →
      // symbol/name/creator 全空 + createdAtSec=null（出生锚回落首 tick）静默
      // 跑完（bt-v175/176 两臂 375×2 行 token_symbol='' → 页面 Unknown）。
      // 宁拒不漏：非正式形状 fail-loud 拒启，迁移走
      // scripts/migrate-jg6-token-meta.cjs --collection <集合>。
      if (!meta.payload || !('blockTimeIso' in meta)) {
        throw new Error(`Case 集合成员 token_meta 非正式快照形状（缺 payload/blockTimeIso 键）: ${row.token_address}——旧扁平直铺形状会让装载静默落空（symbol=Unknown+出生锚回落首 tick），先跑 scripts/migrate-jg6-token-meta.cjs --collection <集合uuid|name> 迁移（宁拒不漏）`);
      }
      const casePayload = (this._ignoreLaunchPriceBnb && meta.payload)
        ? { ...meta.payload, launchPriceBnb: null }
        : (meta.payload || {});
      this._tokenMeta.set(row.token_address, tokenMetaFromCreatePayload(
        meta.platform || row.platform,
        casePayload,
        meta.blockTimeIso || null,
      ));
    }
    this.logger.info(this._experimentId, 'BacktestEngine',
      `Case 集合通道 token 集: ${list.length} 票（${this._caseCollectionName || this._caseCollectionId}）`);
  }

  /**
   * 回放 tick 载入（watcher 架构口径：token 集合 + platform，不再按 experiment_id——
   * 新行 experiment_id=NULL，旧口径会漏掉全部 watcher 写入的行）。
   * raw 行装载走 _loadRawTickRows：默认经 BacktestTickCache 本地缓存（jsonl.gz，
   * (sourceExperimentId, platform) 一文件全时段；配对回测/多轮验证免重复全量拉取，
   * 2026-09-29 参照 pumpfun TickDataCache 机制），backtest.cacheEnabled === false 时
   * 直拉（缓存路径只换数据来源，后续处理零差异）。
   * 全部载入后全局按 id 归并排序，再内存过滤时间窗。
   */
  async _loadWssTicks() {
    const supabase = this._getClient();
    const addresses = [...this._tokenMeta.keys()];
    // 配对回测对照臂开关（2026-10-01 GMGN 案 B 验证，H0/H1）：stripSenderAddress=true →
    // 回放 tick 不透传 sender_address → 消费侧全部 COALESCE 点（FA holders 族 + pre-buy
    // top1/sniper/netBuy）null 回退 trader，与修正前口径 bit-identical（单测 B4 机器证明）。
    // 只剥内存回放对象；BacktestTickCache 存的是 raw DB 行不动 → H0/H1 两臂共用同一缓存文件。
    const stripSender = this._experiment?.config?.backtest?.stripSenderAddress === true;
    const raw = await this._loadRawTickRows(supabase, addresses);
    // 链上真序回放（2026-10-08 凑凑案：id 分配序≠提交序，乱序回放=把未来 tick
    // 提前喂进因子状态的前视，见 compareByChainOrder 注释）
    raw.sort(compareByChainOrder);
    let tsRegressions = 0;
    let prevTs = null;
    for (const row of raw) {
      const ts = new Date(row.block_time).getTime();
      if (this._startTimeFilter && ts < this._startTimeFilter) continue;
      if (this._endTimeFilter && ts > this._endTimeFilter) continue;
      // 链序下 block_time 应非递减（BSC timestamp 协议保证单调）；倒退=数据形状
      // 异常，WARN 留痕不中断（观测口径，非兜底）
      if (prevTs !== null && ts < prevTs) tsRegressions++;
      prevTs = ts;
      this._ticks.push({
        token_address: row.token_address,
        trade_type: row.trade_type,
        trader_address: row.trader_address,
        sender_address: stripSender ? null : (row.sender_address || null),  // 真实买家 tx.from（0x1de460 案 2026-09-30）；NULL 回退 trader（消费侧 COALESCE）；H0 臂剥离复现旧口径
        price_bnb: Number(row.price_bnb),
        price_usd: row.price_usd === null ? null : Number(row.price_usd),
        bnb_amount: Number(row.bnb_amount || 0),
        token_amount: Number(row.token_amount || 0),
        block_number: row.block_number,
        timestamp: ts,
        tx_hash: row.tx_hash,
        log_index: row.log_index,
        price_outlier: row.price_outlier || false,
        platform: row.platform,   // token 级 fallback 证据（_registerToken/_evaluateBuyPath）
        // flap 非 BNB 计价盘行级标记（T127）：FA state.quoteToken write-once 捕获 →
        // 毕业阈值学习（per-quote）/PCS 二跳路由消费；curVs 常量锚 2026-11-09 起
        // quote 盘同 FL 常量不再分流。
        // 断链事故（2026-11-09）：TICK_SELECT_COLUMNS 加列但此处组装漏透传 → quote 盘
        // 全部误判 BNB 盘用 FL 常量分母（bt-v85 128/162 token curVs 失真）——单测
        // _test_backtest_quote_token_passthrough 锁死
        quote_token: row.quote_token || null,
      });
    }
    if (tsRegressions > 0) {
      this.logger.warn(this._experimentId, 'BacktestEngine',
        `⚠️ 链上真序下 block_time 倒退 ${tsRegressions} 行（block_number/log_index 序与 block_time 不一致，需排查数据源）`);
    }
    // wss_price_ticks 表无 offers/funds_bnb 列：FA 仅在 tick.funds_bnb > 0 时更新
    // lastFundsBnb（回放恒保持 0），tvl 因子因此恒 0——策略 condition 引用 tvl 时需知情
  }

  /**
   * raw 行装载路由：缓存（默认）或直拉。双平台并行（P14b，2026-10-13 perf14 装载
   * 画像：fourmeme 64s + flap 83s 串行 = ticks 拉取窗 166s，两平台缓存文件/查询
   * 全独立）。开关：config.backtest.cacheEnabled（默认开启，=== false 才直拉）+
   * backtest.forceRefreshCache（默认 false，跳过缓存读强制重拉重建）。
   * 并行护栏口径：maxTickRows 原「全局累计」在双平台并行下退化为「每平台独立
   * 起算」（fetchRows 闭包创建时 raw 尚空）——护栏防「拉错集合」意外非正确性
   * 机制（行数对账保证无重复无遗漏），上限放宽 ×平台数可接受。
   */
  async _loadRawTickRows(supabase, addresses) {
    const btConfig = this._experiment?.config?.backtest || {};
    const frozen = this._frozenTickCache === true || btConfig.frozenTickCache === true
      || process.env.BACKTEST_TICK_CACHE_FROZEN === '1';
    if (btConfig.cacheEnabled === false) {
      if (frozen) {
        throw new Error('backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）');
      }
      const perPlatform = await Promise.all(this._platforms.map(platform =>
        this._fetchPlatformTicksRows(supabase, addresses, platform, 0, 0)));
      const raw = [];
      for (const rows of perPlatform) for (const r of rows) raw.push(r);   // 禁 spread（大数组展开参数溢出风险）
      // 单票限定行级过滤（幂等：直拉已按 addresses 拉取；统一出口防路径差异）
      return filterTickRowsByTokenSet(raw, this._tokenAddressFilter);
    }
    if (!this._tickCache) {
      const { BacktestTickCache } = require('../core/BacktestTickCache');
      this._tickCache = new BacktestTickCache({ logger: this.logger, experimentId: this._experimentId });
    }
    const forceRefresh = btConfig.forceRefreshCache === true;
    const perPlatform = await Promise.all(this._platforms.map(async (platform) => {   // both → 两 platform 并行（缓存文件独立）
      const { rows, source } = await this._tickCache.getOrFetch({
        // 缓存 scope key 双通道：旧=源实验 id；新通道=win-<start>_<end> 窗口串
        //（对 cache 是不透明目录名；缓存「存全量、运行期过滤」语义不变，同窗口
        // 克隆/对照实验共用一份缓存文件）
        sourceExperimentId: this._sourceExperimentId || this._tickCacheScopeKey,
        platform,
        addresses,
        forceRefresh,
        frozen,
        columnsTag: TICK_SELECT_COLUMNS,
        fetchRows: (afterId) => this._fetchPlatformTicksRows(supabase, addresses, platform, afterId, 0),
        probeMaxId: (anchor) => this._probeIncrementalTickId(supabase, addresses, platform, anchor),
        anchorExists: (id) => this._anchorRowExists(supabase, id),
      });
      // FRESH/frozen 纯读文件不经过 _fetchPlatformTicksRows（拉取行已在方法内计数），此处补计；
      // miss/stale/bypass 均经过 fetchRows 已计，按 source 区分防双计
      // 单票限定行级过滤（m4ga-v12s 现场根因：缓存文件存源实验全量行，FRESH 命中
      // 返回全量——滤后行数才是本实验装载语义的行数（日志/护栏/processedDataPoints））
      const kept = filterTickRowsByTokenSet(rows, this._tokenAddressFilter);
      if (source === 'fresh' || source === 'frozen') this.metrics.processedDataPoints += kept.length;
      this.logger.info(this._experimentId, 'BacktestEngine',
        `${platform}: raw ticks 装载 source=${source}, ${kept.length} 行${kept.length !== rows.length ? `（token 集限定过滤 ${rows.length} → ${kept.length}）` : ''}`);
      return kept;
    }));
    const raw = [];
    for (const rows of perPlatform) for (const r of rows) raw.push(r);
    return raw;
  }

  /**
   * 单 platform 锚定无序拉取（2026-10-09 终版，36a2c12a 五连折教训）。
   * MISS 传 afterId=0，STALE 增量传缓存 meta.maxId。
   *
   * 形状沿革：in(N)+gt(id)+ORDER BY id+limit 形状 planner 稳定选 pkey 顺序扫
   * （ORDER BY id 的 top-k 贪心；in(100)/in(50) 皆 8s statement timeout 且页级
   * 重试 3 次仍死=计划本身坏，与 (token,platform,id) 索引无关）；逐 token eq 稳定
   * 但 95k token 串行 ~48min/平台不可接受。无序形状（count exact 79-91ms / 无序
   * limit 49-71ms，182 实测）无 top-k 可贪、planner 稳定走 token 索引——本方法
   * 全部请求无 ORDER BY（唯一例外：单 token eq keyset，等值选择性强制索引）。
   *
   * headAnchor 时变竞态封死：装载开始锚表头 id，全部请求 .lte(id, headAnchor)
   * 闭区间——count 与 fetch 之间采集器新写的行（id > headAnchor）不进区间，
   * 行数对账在固定区间上确定性一致（无序 limit N=count 数学无损）；锚后新行由
   * 下次 STALE 增量正常补齐（探针 gt(meta.maxId)）。
   *
   * 每 chunk(50) 合一请求（count exact + 无序 limit 1000）：count=0 → 跳过；
   * count≤1000 且 len==count → 一次拉全；count>1000（热门聚集）或对账失配 →
   * 拆半递归；单 token（长尾/失配定位）→ eq+keyset 拉全并对账 count，失配
   * throw fail-loud。禁 spread push。
   */
  async _fetchPlatformTicksRows(supabase, addresses, platform, afterId, priorRowCount) {
    // 全局累计护栏上限 config 可配（backtest.maxTickRows）：默认 100 万防「拉错集合」
    // 意外；多天大窗口（36a2c12a 4 天 both 全窗口回测 flap 即 90 万+）按实验显式
    // 放宽——护栏是防意外不是正确性机制（行数对账保证无重复无遗漏）。
    const maxTickRows = this._experiment.config?.backtest?.maxTickRows || MAX_TICK_PAGES * TICK_PAGE_SIZE;
    const rows = [];
    const headAnchor = await this._fetchHeadTickId(supabase);
    this.logger.info(this._experimentId, 'BacktestEngine',
      `${platform} ticks 装载锚定 headId=${headAnchor}（闭区间 (${afterId}, ${headAnchor}]，${addresses.length} token）`);

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const guardMaxRows = () => {
      if (priorRowCount + rows.length > maxTickRows) {
        throw new Error(`回放 tick 总量超出分页保护上限（${maxTickRows}）`);
      }
    };

    // 合一请求：count exact + 无序 limit（无 ORDER BY——planner 无 top-k 可贪）
    const countFetch = async (chunk) => {
      for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt++) {
        const res = await this._tickScopeEq(this._tickSourceQuery(supabase)
          .select(TICK_SELECT_COLUMNS, { count: 'exact' }))
          .in('token_address', chunk)
          .eq('platform', platform)
          .gt('id', afterId)
          .lte('id', headAnchor)
          .limit(TICK_UNORDERED_LIMIT);
        if (!res.error) return res;
        if (attempt === PAGE_ATTEMPTS) {
          throw new Error(`读取 wss_price_ticks 失败（连续 ${PAGE_ATTEMPTS} 次）: ${res.error.message}`);
        }
        await sleep(1000);
      }
    };

    // 单 token keyset（eq 等值形状，唯一允许 ORDER BY：等值选择性强制 token 索引）
    const keysetFetchToken = async (token, expectedCount) => {
      let cursor = afterId;
      let got = 0;
      for (let page = 0; page < MAX_TICK_PAGES; page++) {
        let data = null;
        let error = null;
        for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt++) {
          const r = await this._tickScopeEq(this._tickSourceQuery(supabase)
            .select(TICK_SELECT_COLUMNS))
            .eq('token_address', token)
            .eq('platform', platform)
            .gt('id', cursor)
            .lte('id', headAnchor)
            .order('id', { ascending: true })
            .limit(TICK_PAGE_SIZE);
          if (!r.error) { data = r.data; break; }
          error = r.error;
          if (attempt < PAGE_ATTEMPTS) await sleep(1000);
        }
        if (error) throw new Error(`读取 wss_price_ticks 失败（连续 ${PAGE_ATTEMPTS} 次）: ${error.message}`);
        if (!data || data.length === 0) break;
        for (const row of data) rows.push(row);
        got += data.length;
        this.metrics.processedDataPoints += data.length;
        guardMaxRows();
        if (data.length < TICK_PAGE_SIZE) break;
        cursor = data[data.length - 1].id;
      }
      if (got !== expectedCount) {
        throw new Error(`wss_price_ticks 单 token 对账失配（keyset 拉到 ${got} ≠ count ${expectedCount}）: ${token}`);
      }
    };

    // 自适应拆分：count≤limit 且对账一致（len==count）→ 一次拉全（含单 token 小批，
    // 省一次 keyset）；count>limit（热门聚集）或对账失配（闭区间下不该发生）→ 多
    // token 拆半递归 / 单 token 走 keyset 拉全并对账 count，仍失配 throw fail-loud
    const loadChunk = async (chunk) => {
      const res = await countFetch(chunk);
      if (res.count == null) {
        throw new Error(`wss_price_ticks count 形状异常（null）: platform=${platform}${res.error ? ' ' + res.error.message : ''}`);
      }
      const count = res.count;
      if (count === 0) return;
      const data = res.data || [];
      if (count <= TICK_UNORDERED_LIMIT && data.length === count) {
        for (const row of data) rows.push(row);
        this.metrics.processedDataPoints += data.length;
        guardMaxRows();
        return;
      }
      if (chunk.length === 1) {
        await keysetFetchToken(chunk[0], count);
        return;
      }
      const mid = chunk.length >> 1;
      await loadChunk(chunk.slice(0, mid));
      await loadChunk(chunk.slice(mid));
    };

    // 外层 chunk 并发（P5）：chunk 间独立（共享 rows 数组只 push，行序由调用方全局
    // 排序兜底）；单 chunk 内部递归拆分/keyset 仍串行。maxTickRows 护栏在并发下
    // 允许 ≤ limit×1000 行的过冲才触发（护栏防「拉错集合」意外，非正确性机制——
    // 行数对账保证无重复无遗漏，见方法头注释）
    const chunks = [];
    for (let ci = 0; ci < addresses.length; ci += TOKEN_CHUNK_SIZE) {
      chunks.push(addresses.slice(ci, ci + TOKEN_CHUNK_SIZE));
    }
    let doneChunks = 0;
    await this._mapPool(chunks, LOAD_POOL_CONCURRENCY, async (chunk) => {
      await loadChunk(chunk);
      doneChunks++;
      if (doneChunks % 200 === 0) {
        this.logger.info(this._experimentId, 'BacktestEngine',
          `⏳ ${platform} ticks 无序拉取进度: token ${doneChunks * TOKEN_CHUNK_SIZE}/${addresses.length}（已取 ${rows.length} 行）`);
      }
    });
    return rows;
  }

  /**
   * 表头锚（锚定无序拉取配套）：无 where 的 ORDER BY id DESC LIMIT 1，pkey
   * 反向树最右叶子恒毫秒级（死的形状是「IN 列表 + 过滤 + ORDER BY DESC」的
   * top-k 贪心；无过滤表头 top-1 不扫区间）。空表返回 0（lte(id,0) 匹配 0 行
   * = 空装载，空表语义而非兜底）。
   */
  async _fetchHeadTickId(supabase) {
    for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt++) {
      const res = await this._tickScopeEq(this._tickSourceQuery(supabase)
        .select('id'))
        .order('id', { ascending: false })
        .limit(1);
      if (!res.error) {
        return res.data && res.data[0] ? Number(res.data[0].id) : 0;
      }
      if (attempt === PAGE_ATTEMPTS) {
        throw new Error(`wss_price_ticks 表头锚获取失败（连续 ${PAGE_ATTEMPTS} 次）: ${res.error.message}`);
      }
      await new Promise(r => setTimeout(r, 1000));
    }
  }

  /**
   * 新鲜度探针（锚定 + 无序形状，2026-10-08 计划翻转事故两轮改造）：
   * chunk × platform 查 `id > afterId` 增量区间**任意一行**（无 ORDER BY 的
   * LIMIT 1 存在性判定）。形状选择依据（182 真实 6f92e2f9 地址集实测）：
   * ① 旧无锚 `IN(N>3) + ORDER BY id DESC LIMIT 1` 表涨 150 万行后 planner 稳定
   *    选 id 反向扫描扫表头无关行 → 8s statement timeout（in20/in50 同死）；
   * ② 锚定 `gt(meta.maxId) + ORDER DESC LIMIT 1` 只救活 token 集仍活跃（锚近表头）
   *    的平台；token 集已死（锚=集内最后行 id，如 fourmeme 10-04 死）时区间
   *    (锚, 表头] 全为无关行，反向扫照样 8s——锚定对死集无效；
   * ③ 无序 LIMIT 1 无排序需求，planner 无 top-k 反向扫可贪，稳定走
   *    (token_address, platform, id) 索引 probe（每 probe O(log n) 与区间长度
   *    无关）——fourmeme 死集旧锚最坏情形 242 批 0 错、最慢 132ms。
   * 返回值：区间有行 → 观测到的行 id（跨批取 max，仅诊断日志用；真实 max 由
   * STALE 增量拉取后 _writeSorted 重算）；无行 → null。afterId 空/0 = 无锚全
   * 区间形状。单批失败重试 2 次（间隔 1s）：491 批长循环里单批撞 DB 负载抖动
   * （实测同形状 47ms~2s 波动、偶发 >8s statement timeout，2026-10-02 d46b1b6c
   * 案）不该让整个探针 throw → bypass 落回 keyset 慢形状直拉（flap 稀疏平台必
   * 超时）；连续 3 次失败仍 throw 保持 bypass 语义（真故障不掩盖）。
   */
  async _probeIncrementalTickId(supabase, addresses, platform, afterId) {
    const anchored = Number.isFinite(afterId) && afterId > 0;
    const PROBE_ATTEMPTS = 3;
    // 单批探测（P5：批间并发，批内重试语义不变——锚定无序 LIMIT 1 形状逐请求不动）
    const probeChunk = async (chunk) => {
      let data = null;
      for (let attempt = 1; attempt <= PROBE_ATTEMPTS; attempt++) {
        let q = this._tickScopeEq(this._tickSourceQuery(supabase)
          .select('id'))
          .in('token_address', chunk)
          .eq('platform', platform);
        if (anchored) q = q.gt('id', afterId);
        const res = await q.limit(1);
        if (!res.error) { data = res.data; break; }
        if (attempt === PROBE_ATTEMPTS) {
          throw new Error(`wss_price_ticks 增量探针失败（连续 ${PROBE_ATTEMPTS} 次）: ${res.error.message}`);
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      return data && data.length > 0 ? Number(data[0].id) : null;
    };
    const chunks = [];
    for (let ci = 0; ci < addresses.length; ci += TOKEN_CHUNK_SIZE) {
      chunks.push(addresses.slice(ci, ci + TOKEN_CHUNK_SIZE));
    }
    // 聚合取 max 与串行版等价（结果按输入序返回 + max 可交换）
    const observed = await this._mapPool(chunks, LOAD_POOL_CONCURRENCY, probeChunk);
    let maxId = null;
    for (const id of observed) {
      if (id != null && (maxId === null || id > maxId)) maxId = id;
    }
    return maxId;
  }

  /**
   * 锚行 PK 存在性核验（2026-10-08 锚定探针配套）：`where id = meta.maxId limit 1`
   * 主键单行查询恒快。锚定探针返回 null（增量区间无行）时区分 FRESH 与
   * 清表/删行回缩——gt 锚形状下「DB max < 锚」结构性探不到，回缩检测责任在此。
   */
  async _anchorRowExists(supabase, id) {
    // Case 通道必须带 collection_id（case_ticks id 全表不唯一，漏带会误验别集合锚行）
    const { data, error } = await this._tickScopeEq(this._tickSourceQuery(supabase)
      .select('id'))
      .eq('id', id)
      .limit(1);
    if (error) throw new Error(`wss_price_ticks 锚行核验失败: ${error.message}`);
    return !!(data && data.length > 0);
  }

  _getClient() {
    const { dbManager } = require('../../services/dbManager');
    return dbManager.getClient();
  }

  /**
   * ticks 装载表源（2026-11-20 Case 集合通道）：Case 通道读集合专属副本表
   * case_ticks，其余通道 wss_price_ticks 现状不变。
   * ⚠️supabase-js 2.x 形状约束（bt-v165 首跑实证）：`from()` 返回 QueryBuilder
   * **只有 select/insert/update/upsert/delete**——filter 方法（eq/gt/order/…）
   * 在 `.select()` 返回的 builder 上。故本辅助只换表名；集合维度过滤由
   * `_tickScopeEq`（select 之后调用）注入，两辅助配套使用：
   *   this._tickScopeEq(this._tickSourceQuery(supabase).select(列[, {count}])).in(...)
   * case 表 id 全表不唯一，漏带 collection_id 会读到别集合行。
   * 形状论证（DDL 复合 PK (collection_id,id)+索引 (collection_id,platform,
   * token_address,id)）：headAnchor=单列等值+ORDER BY id DESC LIMIT 1=集合子树
   * 反向最右叶（非禁用形状「IN+过滤 top-k 贪心」）；probe=索引前缀等值无
   * ORDER BY；keyset=三前缀等值后索引供 id 序（唯一例外形状）；anchorExists=
   * 复合 PK 单行。TICK_SELECT_COLUMNS 不变（case_ticks 同名列，id=case 自有
   * id——scopeKey case-<id> 隔离缓存目录无碰撞）。
   */
  _tickSourceQuery(supabase) {
    return supabase.from(this._caseCollectionId ? 'case_ticks' : 'wss_price_ticks');
  }

  /** Case 通道集合维度过滤（必须在 .select() 之后调用——见 _tickSourceQuery 形状注） */
  _tickScopeEq(builder) {
    return this._caseCollectionId ? builder.eq('collection_id', this._caseCollectionId) : builder;
  }

  /**
   * 有界并发池（P5 装载段并发化，2026-10-12）：items 经 fn 逐个处理，任意时刻
   * 在飞任务 ≤ limit；结果按输入序返回（与串行 map 等价，调用方排序/聚合不感知
   * 并发——装载三处全部 order-independent：fetch 行序由 _loadWssTicks 全局排序、
   * 探针聚合取 max、graduation 装载后按 tsMs 排序）。
   * 错误语义对齐串行版 fail-loud：首个错误停止派发新任务、等在飞任务 settle
   * （全部只读请求无副作用需取消）后 rethrow 首错。
   */
  async _mapPool(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    let firstErr = null;
    const worker = async () => {
      while (next < items.length && !firstErr) {
        const i = next++;
        try {
          results[i] = await fn(items[i], i);
        } catch (e) {
          if (!firstErr) firstErr = e;
        }
      }
    };
    const n = Math.max(1, Math.min(limit, items.length));
    await Promise.all(Array.from({ length: n }, () => worker()));
    if (firstErr) throw firstErr;
    return results;
  }

  /**
   * 回放主循环：tick 按时间升序逐笔驱动（debounce advance → 首见入池 →
   * FA 增量 → 分腿路由），虚拟 30s 桶写组合快照；结束强平 + 终态。
   */
  async _runMainLoop() {
    const startTime = Date.now();
    let completedSuccessfully = false;

    try {
      this.logger.info(this._experimentId, 'BacktestEngine',
        `📊 开始回放：${this._ticks.length} 笔 tick，${this._strategyEngine.getStrategyCount()} 个策略`);

      // P1 分段计时探针（2026-10-12 回测性能案）：六段累计定位 130 万 tick 回放的耗时
      // 分布。advance=debounce fire 全链（买/卖评估+叙事直调+preBuy+执行，直调与
      // preBuy 各有子计数器分解，见 NarrativeDirectCaller/PreBuyCheckService）；
      // other=快照/注册/touch/扫描/毕业等主循环杂项；六段总和对账回放总时长。
      // 探针开销：每 tick 6 次 Date.now()（~780 万次 ≈ 0.5s），70min 回放可忽略
      const perf = this._perf = {
        advance: 0, processTick: 0, buildFactorMap: 0, sell: 0, other: 0,
        fireCalls: 0, fireBuild: 0, fireEval: 0, gateLayer: 0,
        fireFullCount: 0, fireFullBuild: 0,
        fireCheapBuild: 0, fireCheapEval: 0, fireCheapSkip: 0,
      };
      let _p0;

      let processed = 0;
      for (const tick of this._ticks) {
        const tickTs = tick.timestamp;
        // T308 续 买侧虚拟时刻：亚秒块时钟开着时=tick.vt（块级亚秒时刻；缺省关=tickTs 整秒）。
        // 只用于买评估去抖 / FP 重评节拍 / 门层 as-of 锚；卖侧（卖确认窗/止损/断流扫描）恒用 tickTs
        const tickNow = tick.vt ?? tickTs;

        // T253 事件循环协同让出（事故根因=主循环纯微任务链饿死事件循环，见 core/replay-yield.js）：
        // tick 体最顶=先于本函数内一切 continue 路径，每 tick 必经；未到时间片返回
        // undefined 零 await 开销。决策中性——墙钟只决定何时让出，不进任何回放判定
        const _yieldP = this._replayYield.tick();
        if (_yieldP) await _yieldP;

        // T233 stall 断流卖腿驱动（虚拟时钟 1s 节流，stallClose 同位同摆位）。
        // T246（2026-11-27 bt-v337 GLEAF 案修复）：
        // ①断流期零 tick=驱动停摆——实时 1s setInterval 照常评估，回测 tick 驱动
        //   把 stall 卖出推迟到复活 tick（GLEAF 23:17:45 断流 → 23:23:16 复活 tick
        //   才触发，卖点拖 331s）。改为逐秒追赶：从上次扫描时刻逐秒推进到 tickTs，
        //   断流跳变段每虚拟秒评估一次与实时对齐；密集 tick（<1s 间隔）不推进=
        //   现状节流行为不变。评估量有界：stall 55s/90s 两臂覆盖全 curVs 域 →
        //   断流持仓 ≤90s 内必触发（被 famous/smart 拦最长 180s 衰减），预扫门
        //   未过的空转秒零 buildFactorMap（O(持仓) 纯 JS 检查）。
        // ②摆位必须在本 tick 的 _advanceDebouncer **之前**（processTick 之前还不够）：
        //   复活 tick 的 advance 会先走卖确认窗 maxWait 强制门（GLEAF 案：23:17:44
        //   P2 破发后不管辖 touch、断流 332s ≥ maxWait 120s → 复活 tick advance
        //   先 force fire 卖掉，追赶段的 stall 早卖面被抢）——先追赶后 advance，
        //   断流期 stall 触发（虚拟时刻=断流+55/90s）先于一切去抖 fire。
        if (this._stalledSellLegScanEnabled) {
          let scanTs = this._lastStalledSellLegScanTs;
          if (scanTs === null) {
            scanTs = tickTs;
            await this._scanStalledSellLegs(scanTs);
          } else {
            while (scanTs + 1000 <= tickTs) {
              scanTs += 1000;
              await this._scanStalledSellLegs(scanTs);
            }
          }
          this._lastStalledSellLegScanTs = scanTs;
        }

        // 虚拟时钟推进：fire 到期的买评估（用截至上一笔 tick 的状态 + 本 tick 时刻）
        // T308 续：买去抖器按 tickNow（块时钟开=亚秒，评估单位=块；关=整秒）推进，卖确认窗仍按 tickTs
        _p0 = Date.now();
        await this._advanceDebouncer(tickTs, tickNow);
        perf.advance += Date.now() - _p0;

        _p0 = Date.now();
        // 组合快照 30s 虚拟桶（loopCount 随桶自增，对齐实时引擎时序轮次语义）
        if (this._lastSnapshotTs === null || tickTs - this._lastSnapshotTs >= SNAPSHOT_INTERVAL_MS) {
          this._lastSnapshotTs = tickTs;
          this._loopCount++;
          await this._createPortfolioSnapshot(tickTs);

          // P17 虚拟时钟 prune（OOM 根治，见 _initializeDataSources 构造注释）：挂 30s
          // 快照桶、内部 _faPruneIntervalMs 虚拟节流（对齐 live 5min setInterval），
          // 判定时钟=tickTs 虚拟时刻（非墙钟——5 天回放窗口若按墙钟 5min 节流会退化成
          // ~10 次 prune 挂一漏万）。失败 fail-open 对齐 live（:809 同款 catch 不中断回放）
          if (this._faPruneMaxAgeMs > 0 &&
              (this._lastFaPruneTs === null || tickTs - this._lastFaPruneTs >= this._faPruneIntervalMs)) {
            this._lastFaPruneTs = tickTs;
            try {
              const pruned = this._factorAggregator.pruneStaleTokens(
                this._faPruneMaxAgeMs, this._buildFaPruneProtectedSet(), tickTs);
              if (pruned > 0) this._faPrunedTotal += pruned;
            } catch (err) {
              this.logger.error(this._experimentId, 'Prune', `FA 清理失败: ${err.message}`);
            }
          }
        }

        // 首见代币：FA 注册 + 入池 + 落库；已见但 FA state 缺失 = prune 后复流首 tick
        //（P17 复流重锚，2026-10-13 pr1 分叉根因修复）：processTick 自动建 state 的锚
        // = 复流 tick 时刻 → age 归零回进买窗（卡骆驰 0x2d145db9 案：46min 断流复流后
        // 14:19:46 出 perf16 没有的信号 +121；且 build 成功不 continue 连带止损扫描
        // 网格相位漂移 → 7 笔时间止损卖出时刻差 2-21s）。此处按源实验 meta 权威锚
        // 重新 registerToken：买窗 max（preFilter 提取，perf16 系 1.5min）≪ prune 窗
        // 30min → 复流票真实 age 恒出窗 → build-null continue → 与无 prune 行为
        // bit 一致。tokenPool/落库不重复（_seenTokens 门）；live 零变化（live 复流票
        // 由 token_create 事件带锚注册，不走本分支）
        if (!this._seenTokens.has(tick.token_address)) {
          await this._registerToken(tick);
        } else if (this._faPruneMaxAgeMs > 0 && !this._factorAggregator.getTokenState(tick.token_address)) {
          const meta = this._tokenMeta.get(tick.token_address) || {};
          this._factorAggregator.registerToken(tick.token_address, {
            createdAtMs: (meta.createdAtSec || Math.floor(tick.timestamp / 1000)) * 1000,
            totalSupply: meta.totalSupply || 0,
            symbol: meta.symbol || '',
            creatorAddress: meta.creator || null,
            platform: tick.platform || null,
            graduationThresholdBnb: meta.graduationThresholdBnb ?? null, // gang 毕业阈值（同 _registerToken）
            // T304 同 _registerToken 主路径：创建交易哈希透传（⚠复流后 _devSelfBuyTokens 从 0 起——见 FA 写点注记）
            createTxHash: meta.createTxHash || null,
            launchPriceBnb: meta.launchPriceBnb ?? null,
          });
        }
        perf.other += Date.now() - _p0;

        // T189 burst 承接冷盘（虚拟时钟扫描，stallClose 同位同节流）：必须在
        // processTick 之前（本 token 观测窗边缘的 tick 到达顺序与判定无关——
        // 视图回溯按 ms 过滤，先扫后喂/先喂后扫等价；与 stallClose 同摆位）
        if (this._burstCooldown != null &&
            (this._lastBurstCdScanTs === null || tickTs - this._lastBurstCdScanTs >= 1000)) {
          this._lastBurstCdScanTs = tickTs;
          await this._scanBurstCooldown(tickTs);
        }

        // T319 续二 买入前提确认：时限扫描（虚拟时钟 1s 节流，burst 承接冷盘同摆位）——买入后没有新 tick 的
        // 待确认仓位在这里按时限离场（因子 as-of=扫描时刻）；有 tick 的仓位由下方持仓路径逐 tick 判。
        // 机制未启用（存量实验）= 一次布尔判断，零行为
        if (this._premiseEnabled &&
            (this._lastPremiseScanTs === null || tickTs - this._lastPremiseScanTs >= 1000)) {
          this._lastPremiseScanTs = tickTs;
          await this._scanPremiseExit(tickTs);
        }

        // 因子增量（emitFactors:false 只推进状态不构建），随后 buildFactorMap 按
        // tick 虚拟时刻取因子快照——与实时引擎 _runBuyEvaluation 同一取数路径
        _p0 = Date.now();
        // 回测尘 tick 门（backtest.dustTickGate，缺省关）：实时 collector 对尘 tick
        // （bnbAmount < minTickBnb）不喂 FA——开启时回测同款跳过，只跳过这一行
        if (this._dustTickGate && Number(tick.bnb_amount) < this._minTickBnb) {
          this._dustTicksSkipped++;
        } else {
          this._factorAggregator.processTick(tick, { emitFactors: false });
        }
        perf.processTick += Date.now() - _p0;

        // P18 tick 路径 build 条件化（backtest.tickBuildSkip，默认 false=现状恒
        // build）：held 票恒全量（卖腿/止损/信号快照链）；未持仓票先过
        // shouldSkipTickBuild——出窗票 continue（与现状 build-null 的副作用序列
        // 等价：TPA/touch/止损扫描/graduation 消费全跳），买窗内票不再全量 build
        // （buildFactorMap 段主体 = ~49 万次窗内未持仓全量构建，纯 CPU 大头）。
        // C 类（窗内未持仓）票现状也走 touch/止损扫描/毕业消费（三段均不读
        // factors），下方保留防行为分叉。
        // getToken 提前（纯 Map 读，registerToken 保证首见入池）
        _p0 = Date.now();
        const token = this._tokenPool.getToken(tick.token_address, 'bsc');
        if (!token) { perf.other += Date.now() - _p0; continue; }
        const heldTick = token.status === 'bought';
        let factors = null;
        if (heldTick || !this._tickBuildSkip) {
          const _b0 = Date.now();
          factors = this._factorAggregator.buildFactorMap(tick.token_address, tick.timestamp);
          perf.buildFactorMap += Date.now() - _b0;
          if (!factors) continue;
        } else if (this._factorAggregator.shouldSkipTickBuild(tick.token_address, tick.timestamp)) {
          perf.other += Date.now() - _p0;
          continue;
        }
        perf.other += Date.now() - _p0;

        // 分腿路由（与实时引擎 _onFactorsUpdated 同构）
        _p0 = Date.now();
        if (heldTick && !this._buyingTokens.has(tick.token_address)) {
          // T319 续二 / T367 买入前提确认：待确认仓位先判前提——成立=锁存确认；时限已过（严格大于）仍未成立 /
          // 确认腿门拒 = entryPremiseFailed=1，交由正常卖路径里的策略包因子卖腿 premiseFailExit 离场
          //（与实时 _onFactorsUpdated 同构挂点，因子 as-of=tickTs）。confirmGate=true 的确认补门帧本 tick 不走卖腿。
          const _premiseVerdict = this._premiseEnabled ? this._premiseObserve(tick.token_address, factors, tickTs) : 'none';
          let _premiseSkipSell = false;
          if (_premiseVerdict === 'holds') {
            // 前提条件刚成立 = 确认腿的买点：确认帧补门（过=已确认；确认腿会拒=置前提失效交因子卖腿）
            const _cg = await this._premiseConfirmGate(token, factors, tickTs);
            if (_cg === 'due') {
              factors = this._factorAggregator.buildFactorMap(tick.token_address, tickTs) || factors;
            } else {
              _premiseSkipSell = true;
            }
          } else if (_premiseVerdict === 'confirmed') {
            // 刚确认（可能发生在超时后的持有 tick）：重建因子表清掉可能已置位的 entryPremiseFailed，
            // 否则同 tick 正常卖路径会按陈旧因子表误触发前提失效卖腿
            factors = this._factorAggregator.buildFactorMap(tick.token_address, tickTs) || factors;
          }
          if (!_premiseSkipSell) {
          // T333 首块买入钱包清仓硬出口（普通做市币）：持仓后 3 秒内首块买入钱包清仓 → 立即全清
          const _fbExitHit = this._firstBlockExitHit(tick.token_address, factors);
          if (_fbExitHit) {
            await this._emitFirstBlockExitSell(token, factors, tickTs, _fbExitHit);
          } else {
          // T347 做市币成交后无新买盘硬出口（做市三类型）：成交后 5~8 秒内累计外部买入 < 0.02 BNB → 立即全清（T408 改 5s）
          const _nbExitHit = this._noBuyExitHit(tick.token_address, factors, tickTs);
          if (_nbExitHit) {
            await this._emitNoBuyExitSell(token, factors, tickTs, _nbExitHit);
          } else {
          // T379 早期做市单块砸盘无承接硬出口（早期做市三类型 ∧ 票龄 ≤30s）：触发即全清（不过确认窗/过滤门）
          const _slamHit = this._slamNoCoverExitHit(tick.token_address, factors, tickTs);
          if (_slamHit) {
            await this._emitSlamNoCoverExitSell(token, factors, tickTs, _slamHit);
          } else {
          // post-fill wash exit（做市系 6 类型）：成交后同块卖→买精确同额 BNB 对倒累计 >=3 对 ∧ 浮盈<5% → 立即全清
          const _pwHit = this._postFillWashExitHit(tick.token_address, factors);
          if (_pwHit) {
            await this._emitPostFillWashExitSell(token, factors, tickTs, _pwHit);
          } else {
          // post-fill rt wave exit（做市系 6 类型）：成交后 ≤10s 内同块进→同块原数卖回波次 >=4 笔 ∧ 浮盈<5% → 立即全清
          // 早窗 elapsed 与卖信号时刻均用 tickNow（虚拟块时钟，与 buyTime=fireTs 同域）：硬出口可在成交执行同 tick
          // 触发（fireTs=lastTouch+200ms 落在秒内，下一块 vt=fireTs+250ms），若卖信号用整秒 tickTs 会早于买入
          // createdAt（回测回合 FIFO 配对错位/官方对账 mismatch）→ 用 tickNow 保证卖信号时刻晚于买入信号。
          const _prwHit = this._postFillRtWaveExitHit(tick.token_address, factors, tickNow);
          if (_prwHit) {
            await this._emitPostFillRtWaveExitSell(token, factors, tickNow, _prwHit);
          } else {
          // 引擎级止损双腿（tick 即时路径，对齐实时挂点）：命中优先于策略腿——保命腿不等策略评估
          const _slHit = this._stopLossHit(factors);
          if (_slHit) {
            await this._emitStopLossSell(token, factors, _slHit, tickTs, tick);
          } else {
            await this._evaluateSellPath(token, factors, tick);
          }
          }
          }
          }
          }
          }
          }
          perf.sell += Date.now() - _p0;
        } else if (!this._buyingTokens.has(tick.token_address) && token.status !== 'bought') {
          // T203 FP 拒后门内重试（signalGate.fpRetry>0 才有 pending；虚拟时钟 tickTs
          // 驱动——本类禁 Date.now 前视红线；到点本 tick 由重试路径接管防同 tick 双
          // 路径竞发，spacing 未到照常 debounce。tickBuildSkip 跳过 build 的 C 类票
          // pending 在场时补 build——pending ≤30s 地平线内罕见票，性能面可忽略）
          // T308 续：FP 重评的节拍 / 因子 as-of / 门层锚一律用买侧虚拟时刻 tickNow（与首次评估
          // 的 fireTs 同一时钟——首次评估在块级亚秒时刻到期，重评节拍 200ms 也须按块时钟量）
          if (this._fpRetryEnsure().pendingOf(tick.token_address)
              && this._fpRetryEnsure().tickCheck(tick.token_address, tickNow)) {
            const _frFactors = factors || this._factorAggregator.buildFactorMap(tick.token_address, tickNow);
            if (_frFactors) {
              const _frP = this._fpRetryTickBacktest(tick.token_address, token, _frFactors, tick, tickNow)
                .catch(e => this.logger.error(this._experimentId, 'FpRetry',
                  `${token.symbol || tick.token_address.slice(0, 10)} FP 重评异常(回放): ${e.message}`));
              this._inflightEvals.add(_frP);
              _frP.finally(() => this._inflightEvals.delete(_frP));
              perf.other += Date.now() - _p0;
              continue;
            }
          }
          // 所有买腿（含 signalGate）统一走 debounce——T132 per-tick 绕 debounce
          // 已撤销（2026-11-17 用户裁定「debounce 是对的，只是加了预检不应改架构」）：
          // per-tick 使信号量 ×3 → 门链阻塞 ×3 = 54min 性能事故的第二因子
          if (this._buyDebouncer.pending.has(tick.token_address)) this.metrics.debounceSuppressed++;
          this._buyDebouncer.touch(tick.token_address, tick, tickNow);
          perf.other += Date.now() - _p0;
        }

        // 止损持仓扫描（虚拟时钟节流，断流票兜底——对齐实时 setInterval(scanIntervalSec)）：
        // 无 tick 的持仓在 tick 路径永不评估；到达扫描周期时以当前 tickTs 全持仓扫一遍，
        // buildFactorMap(addr, tickTs) 保证断流期 holdDuration 继续走（实时扫描用墙钟，
        // 回放里 tickTs 即墙钟等价物）
        _p0 = Date.now();
        if (this._stopLossEnabled && this._stopLossScanMs != null &&
            (this._lastStopLossScanTs === null || tickTs - this._lastStopLossScanTs >= this._stopLossScanMs)) {
          this._lastStopLossScanTs = tickTs;
          await this._scanHoldingsStopLoss(tickTs);
        }

        // graduation 事件消费（tick 尾部：本 tick 已注册/进 FA，毕业断流前最后价就绪）。
        // 毕业后 ticks 停止 → 下一 tick 可能几小时后或不来，尾部 drain 兜底（见下）
        await this._consumeGraduationEvents(tickTs);
        perf.other += Date.now() - _p0;

        processed++;
        if (processed % 5000 === 0) {
          this.logger.info(this._experimentId, 'BacktestEngine',
            `回放进度: ${processed}/${this._ticks.length}（${(processed / this._ticks.length * 100).toFixed(1)}%）` +
            ` 信号=${this.metrics.totalSignals} 交易=${this.metrics.totalTrades}`);
          // 定期冲刷：长回放不能只在结束时 flush（内存堆积 + 中途崩溃全丢）。
          // P4c 异步化（2026-10-12 perf5 画像）：96 次段边界同步 await flush 等待
          // 254.9s ≈ 有效墙钟 25%——writeBuffer 侧 swap-then-write 后 DB 写入与
          // 回放并行，此处 fire-and-forget 零等待；尾部/停机点的 await flush 兜底
          // 收尾（writeBuffer 内部串行化，inflight 批先落库）。flush 内部已逐批
          // 处理 DB 错误（降级单条+日志），catch 仅兜意外异常防 unhandled rejection
          if (this._writeBufferEnabled && this._writeBuffer && this._writeBuffer.pendingCount > 0) {
            this._writeBuffer.flush(this._experimentId).catch(err => {
              this.logger.error(this._experimentId, 'BacktestEngine',
                `段边界异步 flush 意外异常: ${err.message}`);
            });
          }
        }
      }

      // 冲刷残留 pending：买评估 burst 尾部（maxWait 覆盖，+10min 到期）；卖出去抖按
      // lastTs + 卖腿确认窗冻结时间精确到期（fire 重评仍真才卖——强平前最后一次策略卖；
      // 强平走 force_sell 不置闩锁——无策略上下文）。T263 起冻结时间是腿级配置：取各确认窗
      // 卖腿的最大值（原引擎级单值 sellDebounceMs 的等价物——现行包最长窗=普通窗 3500ms，
      // 与旧行为同一到期时刻；更短的窗随同到期=旧腿级覆盖时代的既有行为）
      const lastTickTs = this._ticks[this._ticks.length - 1]?.timestamp || Date.now();
      // T246 收尾追赶（GLEAF 案第二半）：断流持仓在最后 tick 之后无 tick 可到，
      // 主循环追赶永不唤醒——实时引擎 setInterval 在数据结束后仍逐秒评估直到
      // 卖出。此处把虚拟时钟推进到 lastTickTs + 预扫门 45s + stall 90s 臂 +
      // famous/smart 衰减 180s + 5s 余量：stall 腿触发（价格=断流前冻结价，与
      // 实时断流形状同价）或 factorSellFilter 拦到衰减完放行；上限外仍持仓的
      // 票交给 _forceSellAllRemaining 强平兜底。
      if (this._stalledSellLegScanEnabled && this._lastStalledSellLegScanTs !== null) {
        const STALL_CATCHUP_HORIZON_MS = (45 + 90 + 180) * 1000 + 5000;
        const endTs = lastTickTs + STALL_CATCHUP_HORIZON_MS;
        let scanTs = this._lastStalledSellLegScanTs;
        while (scanTs + 1000 <= endTs) {
          scanTs += 1000;
          await this._scanStalledSellLegs(scanTs);
        }
        this._lastStalledSellLegScanTs = scanTs;
      }
      this._buyDebouncer.advance(lastTickTs + 10 * 60 * 1000);
      this._sellConfirmDebouncer.advance(lastTickTs + this._maxSellDebounceMs + 1);
      if (this._inflightEvals.size > 0) {
        await Promise.all([...this._inflightEvals]);
      }

      // graduation 尾部 drain：毕业后 ticks 停止，尾部事件（tsMs > 最后一笔 tick）
      // 在 tick 循环里永远等不到消费点——窗口内的剩余事件全部处理后再强平
      //（强平前最后一次毕业卖出尝试，语义对齐虚拟「断流前最后可靠价落袋」）
      await this._consumeGraduationEvents(Infinity);

      // 回放结束：强平所有持仓（沿用旧回测语义）
      await this._forceSellAllRemaining();

      if (this._writeBufferEnabled && this._writeBuffer && this._writeBuffer.pendingCount > 0) {
        await this._writeBuffer.flush(this._experimentId);
      }

      const duration = Date.now() - startTime;
      // 让出观测量（T253）：次数 + 相邻两次让出间最长墙钟占用——饿死事故的运行期反证指标
      const _ry = this._replayYield.stats();

      const portfolio = this._portfolioManager.getPortfolio(this._portfolioId);
      const finalBalance = portfolio?.totalValue || this.initialBalance;
      const finalBalanceValue = typeof finalBalance === 'number' ? finalBalance : finalBalance.toNumber();
      const profit = finalBalanceValue - this.initialBalance;
      const profitPercent = ((profit / this.initialBalance) * 100).toFixed(2);

      this.logger.info(this._experimentId, 'BacktestEngine',
        `✅ 回放完成，耗时 ${duration}ms | 初始 ${this.initialBalance} → 最终 ${finalBalanceValue.toFixed(4)} BNB | ` +
        `收益 ${profit.toFixed(4)} (${profitPercent > 0 ? '+' : ''}${profitPercent}%) | ` +
        `信号 ${this.metrics.totalSignals}/${this.metrics.executedSignals} | 交易 ${this.metrics.totalTrades}` +
        `（成功 ${this.metrics.successfulTrades} 失败 ${this.metrics.failedTrades}）| debounceFired=${this.metrics.debounceFired}` +
        ` | narrativeBlocked=${this._narrativeBlockedTokens.size}` +
        ` | memCacheHit=${this._narrativeCaller.getMemoryCacheHits()}` +
        ` | earlyReplayHit=${this._preBuyCheckService.earlyParticipantService.getReplayHits()}` +
        ` | preFilterSkipped=${this._factorAggregator.getPreFilterSkipped()}` +
        ` | faPruned=${this._faPrunedTotal}` +
        ` | 事件循环让出=${_ry.yields}次(最长占用${_ry.maxGapMs}ms)`);

      completedSuccessfully = true;
    } catch (error) {
      this.logger.error(this._experimentId, 'BacktestEngine', `❌ 回放执行失败: ${error.message}`);
      this.logger.error(this._experimentId, 'BacktestEngine', 'Stack trace', { stack: error.stack });
    } finally {
      // P1 分段计时汇总（2026-10-12 回测性能案）：失败路径也打（半程分布同样有诊断
      // 价值）；直调/preBuy 子计数器从各自服务读——advance 段减去两者 ≈ 策略评估+执行
      if (this._perf) {
        const p = this._perf;
        const nc = this._narrativeCaller.getCallStats();
        const pc = this._preBuyCheckService.getPerfStats();
        // P7 子服务拆分（2026-10-13 preBuy 284s 定因）：earlySvc=早期参与者全链
        //（fetch=回放桶切片+映射，ms-fetch≈因子纯 CPU）/ sameName AVE 真调次数与
        // 耗时（快照 hit/fallback 与 TTL 缓存命中的分布见 _stats）
        const es = this._preBuyCheckService.earlyParticipantService.getPerfStats();
        const ss = this._preBuyCheckService.sameNameTokenService.getSnapshotStats();
        const perfTotal = p.advance + p.processTick + p.buildFactorMap + p.sell + p.other;
        this.logger.info(this._experimentId, 'BacktestEngine',
          `⏱️ 回放耗时分布（段合计 ${perfTotal}ms）: advance=${p.advance}（debounce fire 全链）` +
          ` processTick=${p.processTick} buildFactorMap=${p.buildFactorMap} sell=${p.sell}` +
          ` other=${p.other}` +
          ` | fire=${p.fireCalls} fireBuild=${p.fireBuild}ms fireEval=${p.fireEval}ms gateLayer=${p.gateLayer}ms` +
          ` fireFull=${p.fireFullCount} fireFullBuild=${p.fireFullBuild}ms` +
          ` fireCheap=${p.fireCheapBuild}ms+${p.fireCheapEval}ms skip=${p.fireCheapSkip}` +
          ` | 叙事直调 ${nc.calls} 次 ${nc.ms}ms（dbCache ${nc.dbCacheHits || 0} / 真跑 ${nc.realRuns || 0}）` +
          ` | preBuy ${pc.calls} 次 ${pc.ms}ms` +
          `（短路 ${pc.shortCircuits} | early ${pc.earlyMs} | 五项并发 ${pc.parallelMs} | 评估 ${pc.evalMs}）` +
          ` | 五项 holder=${pc.parHolder} cluster=${pc.parCluster} creator=${pc.parCreator}` +
          ` strong=${pc.parStrong} sameName=${pc.parSameName} label=${pc.labelMs}` +
          ` | earlySvc ${es.calls} 次 ${es.ms}ms（fetch ${es.fetchMs} | replayHits ${es.replayHits}）` +
          ` | sniper画像 ${es.sniper.queryMs}ms（批 ${es.sniper.batches} / 址 ${es.sniper.queriedAddrs} / 败 ${es.sniper.failures} / 缓存 ${es.sniper.cached}` +
          `${es.sniper.fullyLoaded ? ` / 预载 ${es.sniper.preloadedRows} 行` : ''}）` +
          ` | sameName AVE ${ss.aveCalls || 0} 次 ${ss.aveMs || 0}ms（snapHit ${ss.snapshotHits} / fallback ${ss.fallbacks}）`);
      }

      // 市场截面 feed 关闭 + 模块级单例清除（防同进程下一实验继承回放累积的截面）
      require('../../services/FourMemeFactorAggregator').setMarketFeedEnabled(false);

      // TPA 门清理（画像/索引缓存释放）
      if (this._tpaGateService) {
        this._tpaGateService.destroy();
      }

      const finalStatus = completedSuccessfully ? 'completed' : 'failed';
      try {
        await this._updateExperimentStatus(finalStatus);
        this._finalStatusSet = true;
        this.logger.info(this._experimentId, 'BacktestEngine', `📊 实验终态: ${finalStatus}`);
      } catch (updateError) {
        this.logger.error(this._experimentId, 'BacktestEngine', `更新实验状态失败: ${updateError.message}`);
      }

      // 回测结束即算收益（2026-10-01）：completed 后立即计算 stats 写 experiments.stats，
      // 免手动点首页「分析」按钮（analyze-all 见 stats.tokenCount>0 自动跳过，幂等）。
      // 仅 completed 算：failed 时强平腿未执行、尾部 trades 未必 flush，半程数据
      // 算出的收益会误导。失败只记日志不动终态——分析按钮仍是手动补救路径。
      if (finalStatus === 'completed' && this._finalStatusSet) {
        try {
          const statsService = new ExperimentStatsService();
          const stats = await statsService.calculateExperimentStats(this._experimentId);
          const { error: statsError } = await this._getClient()
            .from('experiments')
            .update({ stats })
            .eq('id', this._experimentId);
          if (statsError) throw new Error(statsError.message);
          this.logger.info(this._experimentId, 'BacktestEngine',
            `📊 收益统计已写入: ${stats.tokenCount} 票 | 胜率 ${Number(stats.winRate).toFixed(1)}% | ` +
            `净额 ${stats.bnbChange >= 0 ? '+' : ''}${Number(stats.bnbChange).toFixed(4)} BNB | ` +
            `收益率 ${stats.totalReturn >= 0 ? '+' : ''}${Number(stats.totalReturn).toFixed(2)}%`);
        } catch (statsError) {
          this.logger.error(this._experimentId, 'BacktestEngine',
            `回测结束 stats 计算失败（终态不受影响）: ${statsError.message}`);
        }
      }
    }
  }

  async _syncHoldings() {
    // 回测持仓由 PortfolioManager 在回放中记账，无需外部同步
  }

  // ==================== graduation 事件回放（虚拟↔回测一致性 2026-10-10）====================

  /**
   * 拉取回放 token 集合内的毕业事件（wss_events kind='graduation'，token 级全局
   * 表不挂实验维度；both 采集器写的行全量可见）。行 payload 形状（collector
   * onGraduation info 原样）：{ token, offers, quote, fundsBnb, blockNumber,
   * blockTimeMs, txHash }；block_time 列兜底定时锚。窗口 [startTime, endTime]
   * 过滤后按 tsMs 升序——回放消费按时序插入 tick 流。
   */
  async _loadGraduationEvents() {
    const addresses = [...this._tokenMeta.keys()];
    // 装载提速（2026-12-17）：graduation 事件 sidecar（与 tick 缓存同 scope 目录）。
    // key 含 token 集摘要 + 时间窗 + 平台，避免不同 token 集/窗口误命中。正常模式：
    // 查询后原子写；frozen 只读模式：只读快照（零 DB 查询；缺失/摘要不符 fail-loud）。
    const _canUseGradSidecar = !!(this._tickCache && this._tickCacheScopeKey);
    const _gradPlatformKey = _canUseGradSidecar ? (this._platforms || []).slice().sort().join('+') : '';
    const _gradAddrDigest = _canUseGradSidecar ? sha1Hex(addresses.slice().sort().join(',')) : '';
    const _gradSidecarFile = _canUseGradSidecar
      ? `graduation-${sha1Hex(`${this._tickCacheScopeKey}|${_gradPlatformKey}|${this._startTimeFilter}|${this._endTimeFilter}|${_gradAddrDigest}`).slice(0, 16)}.json`
      : null;
    if (this._frozenTickCache === true && _canUseGradSidecar) {
      const _cachedGrad = this._tickCache.readMetaJson(this._tickCacheScopeKey, _gradSidecarFile);
      if (!_cachedGrad) {
        throw new Error(`frozen 只读模式缺少 graduation 事件快照（${this._tickCacheScopeKey}/${_gradSidecarFile}）——请先用正常模式（不设 BACKTEST_TICK_CACHE_FROZEN）跑一次预热缓存`);
      }
      if (_cachedGrad.version !== 1 || _cachedGrad.addrDigest !== _gradAddrDigest
        || _cachedGrad.startMs !== this._startTimeFilter || _cachedGrad.endMs !== this._endTimeFilter
        || _cachedGrad.platformKey !== _gradPlatformKey || !Array.isArray(_cachedGrad.events)) {
        throw new Error(`graduation 事件快照形状不符（${this._tickCacheScopeKey}/${_gradSidecarFile}）——清掉该 sidecar 后用正常模式重跑预热`);
      }
      for (const _ev of _cachedGrad.events) {
        if (!_ev || typeof _ev.token !== 'string' || !Number.isFinite(_ev.tsMs)) {
          throw new Error(`graduation 事件快照条目形状不符（${this._tickCacheScopeKey}/${_gradSidecarFile}）`);
        }
        this._graduationEvents.push({
          token: _ev.token,
          tsMs: _ev.tsMs,
          fundsBnb: _ev.fundsBnb ?? null,
          quoteToken: _ev.quoteToken ?? null,
        });
      }
      this._graduationEvents.sort((a, b) => a.tsMs - b.tsMs);
      this.logger.info(this._experimentId, 'BacktestEngine',
        `🎓 graduation 事件装载: ${this._graduationEvents.length} 个（token 集合 ${addresses.length}，窗口内；frozen 快照，零 DB 查询）`);
      return;
    }
    const supabase = this._getClient();
    // 批 50（对齐 TOKEN_CHUNK_SIZE）：.in() 参数走 URL，批 500 时 500×43 字符 ≈ 21.5KB
    // 超网关 8KB 限制 → fetch failed（74444a0c 首启实证：连续 3 次重试全死）。
    // 批间并发（P5，2026-10-12）：kind 无索引的全局形状 8s 超时毙掉（3.95M 行顺序扫），
    // 现行 .in(50)+kind 形状每批 ~40ms 健康只是串行 RTT 堆积（1915 批 ≈ 85s 取 311 行）
    const BATCH = 50;
    const fetchGradBatch = async (batch) => {
      let data = null;
      for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt++) {
        // Case 集合通道（2026-11-20）读集合专属镜像 case_events（快照自包含，
        // 防源表未来清理/裁剪）；行形状（token_address/payload/block_time）镜像一致。
        // ⚠️supabase-js 形状：filter 在 select 之后（bt-v165 首跑同款坑）
        let gradQ = supabase.from(this._caseCollectionId ? 'case_events' : 'wss_events')
          .select('token_address, payload, block_time');
        if (this._caseCollectionId) gradQ = gradQ.eq('collection_id', this._caseCollectionId);
        const res = await gradQ
          .eq('kind', 'graduation')
          .in('token_address', batch);
        if (!res.error) { data = res.data; break; }
        if (attempt === PAGE_ATTEMPTS) {
          throw new Error(`读取 wss_events graduation 失败（连续 ${PAGE_ATTEMPTS} 次）: ${res.error.message}`);
        }
        await new Promise(r => setTimeout(r, 1000));
      }
      return data || [];
    };
    const batches = [];
    for (let i = 0; i < addresses.length; i += BATCH) {
      batches.push(addresses.slice(i, i + BATCH));
    }
    const batchRows = await this._mapPool(batches, LOAD_POOL_CONCURRENCY, fetchGradBatch);
    let total = 0;
    for (const rows of batchRows) {
      for (const row of rows) {
        const payload = row.payload || {};
        const tsMs = Number(payload.blockTimeMs)
          || (row.block_time ? new Date(row.block_time).getTime() : 0);
        if (!tsMs) {
          this.logger.warn(this._experimentId, 'BacktestEngine',
            `graduation 事件缺时间锚，跳过 | ${row.token_address}`);
          continue;
        }
        if (this._startTimeFilter && tsMs < this._startTimeFilter) continue;
        if (this._endTimeFilter && tsMs > this._endTimeFilter) continue;
        this._graduationEvents.push({
          token: row.token_address,
          tsMs,
          fundsBnb: Number(payload.fundsBnb) || null,
          quoteToken: payload.quoteToken ?? null,
        });
        total++;
      }
    }
    this._graduationEvents.sort((a, b) => a.tsMs - b.tsMs);
    if (_canUseGradSidecar) {
      try {
        this._tickCache.writeMetaJson(this._tickCacheScopeKey, _gradSidecarFile, {
          version: 1,
          scopeKey: this._tickCacheScopeKey,
          platformKey: _gradPlatformKey,
          startMs: this._startTimeFilter,
          endMs: this._endTimeFilter,
          addrDigest: _gradAddrDigest,
          savedAt: new Date().toISOString(),
          events: this._graduationEvents,
        });
      } catch (e) {
        this.logger.warn(this._experimentId, 'BacktestEngine',
          `graduation 事件 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: ${e.message}`);
      }
    }
    this.logger.info(this._experimentId, 'BacktestEngine',
      `🎓 graduation 事件装载: ${total} 个（token 集合 ${addresses.length}，窗口内）`);
  }

  /**
   * AVE 同名快照装载（9.3，2026-10-12 用户裁定）：拉 ave_same_name_snapshots
   * searched_at <= 回放终点的全量行（表级全局资产，与 token 集合无关——兜底实时
   * 调用写入的行同样供未来回测 as-of），(chain, search_term) 分桶、桶内
   * searchedAtMs 升序注入 SameNameTokenService。fail-open：装载失败只 warn
   * （表未建/网络异常 → 同名检查退回兜底实时+发布前过滤，不阻断回测启动）。
   */
  async _loadSameNameSnapshots() {
    const t0 = Date.now();
    try {
      const supabase = this._getClient();
      const untilIso = this._endTimeFilter ? new Date(this._endTimeFilter).toISOString() : null;
      const idx = new Map();
      let from = 0;
      let rows = 0;
      for (;;) {
        // (searched_at, id) 双键稳定排序：同刻多行时分页边界不漂移
        let q = supabase
          .from('ave_same_name_snapshots')
          .select('chain, search_term, searched_at, row_count, results')
          .order('searched_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + 999);
        if (untilIso) q = q.lte('searched_at', untilIso);
        const { data, error } = await q;
        if (error) throw new Error(error.message);
        for (const r of data || []) {
          const key = `${r.chain}:${r.search_term}`;
          let arr = idx.get(key);
          if (!arr) { arr = []; idx.set(key, arr); }
          arr.push({
            searchedAtMs: new Date(r.searched_at).getTime(),
            rowCount: r.row_count,
            results: r.results || [],
          });
        }
        rows += (data || []).length;
        if (!data || data.length < 1000) break;
        from += 1000;
      }
      this._preBuyCheckService.sameNameTokenService.setHistoricalSnapshots(idx);
      this.logger.info(this._experimentId, 'BacktestEngine',
        `AVE 同名快照装载: ${rows} 行 → ${idx.size} 桶（${Date.now() - t0}ms` +
        `${untilIso ? `，截止 ${untilIso}` : '，全表'}）`);
    } catch (e) {
      this._preBuyCheckService.sameNameTokenService.setHistoricalSnapshots(null);
      this.logger.warn(this._experimentId, 'BacktestEngine',
        `AVE 同名快照装载失败（fail-open 退回兜底实时调用）: ${e.message}`);
    }
  }

  /**
   * 消费到期毕业事件（主循环每 tick 尾部 + 回放收尾 drain 调用）：
   *   - 事件时刻 ≤ upToTs 的依次处理：noteGraduation（FA 防前视：此后的
   *     graduationProgress 判定不受影响，毕业臂策略腿语义不变）
   *   - 持仓票 → _emitGraduationSell 全清（断流前最后可靠价 = buildFactorMap(evtTs)，
   *     毕业后无新 tick，evtTs 时刻取值即最后价格史——虚拟引擎同款）
   *   - 未持仓 → 仅标记推进（后续买入由买入成功点补卖覆盖）
   *   - 卖出失败不推进指针（每 tick 重试，虚拟「扫描兜底」的回放等价物）；
   *     持续失败最终由回放结束强平收尾
   * 消费点在 tick 处理之后：同块「首 tick + 毕业事件」时首见注册已完成
   * （noteGraduation 需要 FA state 存在）。
   */
  async _consumeGraduationEvents(upToTs) {
    while (this._gradEvtIdx < this._graduationEvents.length) {
      const evt = this._graduationEvents[this._gradEvtIdx];
      if (evt.tsMs > upToTs) break;
      // noteGraduation（2026-10-24 资金口径）：置 graduated + 学习 per-quote 毕业阈值
      //（回放内 as-of 合法——事件按时间序消费，后续同 quote 池用学习值）。
      // fundsBnb 缺失（quote 盘换算不可得行）只标记不学习
      this._factorAggregator.noteGraduation({ token: evt.token, fundsBnb: evt.fundsBnb, quoteToken: evt.quoteToken });
      // 事件到达标记在消费点填充（74444a0c 数据点 B 前视事故：装载即填会把「未来
      // 毕业」提前暴露给买入成功点补卖判据——CZ 买入 fireTs 16:39:04 查到 14s 后
      // 才毕业的标记直接补卖@买价 0%，虚拟引擎对应标记是事件墙钟到达才置。
      // 挪到消费点后「事件先于首 tick」边缘仍覆盖：集合独立于 FA state 存在性）
      this._graduatedTokens.add(evt.token);
      const token = this._tokenPool.getToken(evt.token, 'bsc');
      if (token && token.status === 'bought' && !this._graduationSoldTokens.has(evt.token)) {
        const result = await this._emitGraduationSell(token, evt);
        if (!result || !result.success) break;   // 失败不推进指针，下轮重试
      }
      this._gradEvtIdx++;
    }
  }

  /**
   * 毕业事件驱动全清（虚拟引擎 _emitGraduationSell 的回放版，语义逐字对齐）：
   * 构造等价 strategy（与止损腿同构：cards='all'/sellPercentage=1/bypassDebounce）
   * 走 _emitSellSignal 全清链——signals/trades/卡账本/累亏记账副作用全复用。
   * 卖出价 = 断流前最后可靠价（buildFactorMap(evtTs)）。幂等标记后置到卖出成功；
   * 并发双调被 _emitSellSignal 内 _sellingTokens 挡住。
   */
  async _emitGraduationSell(token, evt) {
    const tokenAddress = token.token;
    if (this._graduationSoldTokens.has(tokenAddress)) return { success: true };
    const factors = this._factorAggregator.buildFactorMap(tokenAddress, evt.tsMs);
    if (!factors) return { success: false, reason: '无因子（价格史空）' };
    const strategy = {
      id: 'graduationSell', name: '毕业事件全清',
      action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
      priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
    };
    this.logger.info(this._experimentId, 'Graduation',
      `${token.symbol || tokenAddress.slice(0, 10)} 毕业事件驱动全清(回放) | funds=${evt.fundsBnb} BNB ` +
      `余仓按断流前最后可靠价落袋 graduationProgress=${factors.graduationProgress?.toFixed(3)}`);
    const result = await this._emitSellSignal(token, strategy, factors, evt.tsMs, null);
    if (result && result.success) this._graduationSoldTokens.add(tokenAddress);
    return result;
  }

  /**
   * 重写：回放已终态（completed/failed）后到达的停机信号不再覆盖状态、
   * 不补写真实时间快照（回放快照均已按虚拟时间落库）。
   * 中途停机（finalStatusSet=false，回放进行中）：先刷残留写缓冲（周期 flush
   * 间隔内积累的 pending 行，随进程退出即丢）再走基类写 stopped——信号处理器
   * 在回放期间即已注册（run-engine.js 2026-10-11 修复，此前注册在 start()
   * 之后，回测回放期间形同虚设）。flush 失败原样上抛（fail-loud，由信号
   * 处理器留痕后退出，stopped 不落库提示停机不完整）。
   */
  async stop() {
    if (this._finalStatusSet) {
      this._isStopped = true;
      this._status = EngineStatus.STOPPED;
      this.logger.info(this._experimentId, 'BacktestEngine', '回放已终态，停机信号仅置本地标志');
      return;
    }
    if (this._writeBufferEnabled && this._writeBuffer && this._writeBuffer.pendingCount > 0) {
      await this._writeBuffer.flush(this._experimentId);
    }
    // C84：清 FA 叙事常量注入（模块级 Map 单例，防同进程下一引擎继承上轮回测的
    // 预载 rating；与实时引擎 stop 清 _narrativeTriggerStates 同族防线）
    const FourMemeFactorAggregator = require('../../services/FourMemeFactorAggregator');
    for (const addr of this._tokenMeta.keys()) FourMemeFactorAggregator.clearNarrativeFactors(addr);
    // T110：清买信号发射节流计数（同进程接续下一轮回测不继承发射计数）
    if (this._buySignalThrottle) this._buySignalThrottle.clear();
    await super.stop();
  }

  /**
   * 虚拟时钟推进 + drain：advance 同步触发 onFire → _runBuyEvaluation /
   * _onSellDebounceFire（async fire-and-forget，与实时引擎同构）；回放串行语义
   * 要求评估在下一笔 tick 前完成（含预检查网络调用），drain 后再继续。
   */
  // 效率终极仪表：主循环阻塞 vs tick 处理累计

  async _advanceDebouncer(tickTs, buyNowTs) {
    // T308 续：买去抖器按 buyNowTs（亚秒块时钟开=tick.vt；缺席/关=tickTs）推进；卖确认窗恒按 tickTs
    this._buyDebouncer.advance(buyNowTs === undefined ? tickTs : buyNowTs);
    this._sellConfirmDebouncer.advance(tickTs);
    if (this._inflightEvals.size > 0) {
      await Promise.all([...this._inflightEvals]);
    }
  }

  // ==================== 回放代币注册 ====================

  async _registerToken(tick) {
    const tokenAddress = tick.token_address;
    this._seenTokens.add(tokenAddress);
    const meta = this._tokenMeta.get(tokenAddress) || {};
    const createdAtSec = meta.createdAtSec || Math.floor(tick.timestamp / 1000);

    this._factorAggregator.registerToken(tokenAddress, {
      createdAtMs: createdAtSec * 1000,
      totalSupply: meta.totalSupply || 0,
      symbol: meta.symbol || '',
      creatorAddress: meta.creator || null,
      // T304 dev 筹码两键识别锚（创建交易哈希；窗口 / Case 通道经 token-create-meta 映射、源实验通道取 raw_api_data.txHash）
      createTxHash: meta.createTxHash || null,
      // 平台透传（FA platform 因子 + preBuy 分门）：tick 行级权威（分平台 .eq 装载
      // 恒有值）。刻意不兜 meta.platform——_loadTokenMetadata 是 `row.platform ||
      // 'fourmeme'` 兜底，并集容器行 platform 多为 null 时会把 flap 票错标
      // fourmeme = 豁免 router 门 = 漏拦（危险方向）；null 时分门走 fail-closed
      // （platform != 'flap' null 比较 false → 落回 router 区间门）
      platform: tick.platform || null,
      // gang 毕业阈值透传（FA registerToken set-once >0 才写；非 gang 行 null 零影响）
      graduationThresholdBnb: meta.graduationThresholdBnb ?? null,
      // 每票真实发行价 P₀（源实验通道回填列；窗口/Case 通道 null → FA 回落平台常量）
      launchPriceBnb: meta.launchPriceBnb ?? null,
    });
    this._tokenPool.addToken({
      token: tokenAddress,
      chain: 'bsc',
      // fallback 链：meta（源实验行级）→ tick 行（源实验缺行的罕见路径）→ 实验主平台；
      // 'both' 不落库——集合首元素 fourmeme 是缺省主平台
      platform: meta.platform || tick.platform || this._platforms[0],
      data_source: 'wss',
      name: meta.name || meta.symbol || '',
      symbol: meta.symbol || '',
      created_at: createdAtSec,
      current_price_usd: null,
      creator_address: meta.creator || null,
    });

    try {
      if (this._writeBufferEnabled && this._writeBuffer) {
        // P1-3（bc4f756e 性能案）：experiment_tokens 逐 token 直写（5,495 次 roundtrip）
        // 改 buffer 批量。行构造镜像 ExperimentDataService.saveToken 字段组装；
        // narrative_material_id 提取省略——回放 raw_api_data 无 URL 字段，提取恒 null
        // （语义安全，plan 已核）；唯一冲突（--force 重跑残留旧行）走 _batchInsert
        // 降级路径记日志跳过，与直写 saveToken 的 23505 吞掉语义等价
        const tokenRow = {
          experiment_id: this._experimentId,
          token_address: tokenAddress,
          token_symbol: meta.symbol || '',
          blockchain: 'bsc',
          platform: meta.platform || tick.platform || this._platforms[0],
          data_source: 'wss',
          discovered_at: new Date(createdAtSec * 1000).toISOString(),
          status: 'monitoring',
          raw_api_data: { source: 'wss_tick_replay', totalSupply: meta.totalSupply || 0, creator: meta.creator },
        };
        if (meta.creator) tokenRow.creator_address = meta.creator;
        this._writeBuffer.addTokenInsert(tokenRow);
      } else {
        await this.dataService.saveToken(this._experimentId, {
          token: tokenAddress,
          symbol: meta.symbol || '',
          chain: 'bsc',
          platform: meta.platform || tick.platform || this._platforms[0],
          data_source: 'wss',
          created_at: createdAtSec,
          raw_api_data: { source: 'wss_tick_replay', totalSupply: meta.totalSupply || 0, creator: meta.creator },
          creator_address: meta.creator || null,
          status: 'monitoring',
        });
      }
    } catch (error) {
      this.logger.error(this._experimentId, 'BacktestEngine',
        `回放代币落库失败 | ${tokenAddress} ${error.message}`);
    }
  }

  // ==================== 买路径（虚拟时钟版，结构与实时引擎对齐）====================

  _runBuyEvaluation(tokenAddress, tick, fireTs) {
    this.metrics.debounceFired++;
    if (this._perf) this._perf.fireCalls++;

    // 无需因子的早退检查前置（token 状态/买入中/黑名单/止损·累亏闩锁）——这些情形
    // 与因子无关，先判掉避免每次 debounce fire 白做一次全量 buildFactorMap；
    // status === 'bought' 仍留在 build 之后（build 会推进持仓 peakProfitPct，保留原 side-effect 序）。
    const token = this._tokenPool.getToken(tokenAddress, 'bsc');
    if (!token) return Promise.resolve();
    if (this._buyingTokens.has(tokenAddress)) return Promise.resolve();
    if (this._tokenBlacklist.has(tokenAddress)) return Promise.resolve();
    if (this._tokenLocks.has(tokenAddress)) return Promise.resolve();
    if (this._cumLossLockPct != null
        && (this._cumLossTotals.get(tokenAddress) ?? 0) <= this._cumLossLockPct) return Promise.resolve();

    const _useTriggerMap = !!(this._buyTriggerKeys && this._buyTriggerKeys.size > 0
      && token.status !== 'bought' && typeof this._factorAggregator.buildTriggerFactorMap === 'function');
    // 回测提速第三批：廉价标量因子三值预筛——只在触发子集路径启用；全部买腿确定
    // false 时不构建昂贵触发子集（与全量评估结果等价：evaluateTri=false 的子句在
    // 完整因子表上逐位相同，AND/OR 已由确定子句短路）。
    if (_useTriggerMap && this._triggerCheapKeys && this._strategyEngine
        && typeof this._strategyEngine.mayTrigger === 'function') {
      const _cbT0 = this._perf ? Date.now() : 0;
      const _cheapFactors = this._factorAggregator.buildTriggerFactorMap(
        tokenAddress, fireTs, this._triggerCheapKeys);
      if (this._perf) this._perf.fireCheapBuild += Date.now() - _cbT0;
      if (!_cheapFactors) return Promise.resolve();
      const _ceT0 = this._perf ? Date.now() : 0;
      let _cheapPossible = true;
      try {
        const _exclCheap = this._signalGateReal
          ? this._signalGateExcludedIds(tokenAddress, fireTs)
          : this._sgExcludedIds;
        _cheapPossible = this._strategyEngine.mayTrigger(
          _cheapFactors, tokenAddress, fireTs, token, 'buy',
          _exclCheap ? { excludeStrategyIds: _exclCheap } : null, this._triggerCheapKeys);
      } catch (_e) {
        _cheapPossible = true;
      }
      if (this._perf) this._perf.fireCheapEval += Date.now() - _ceT0;
      if (!_cheapPossible) {
        if (this._perf) this._perf.fireCheapSkip++;
        return Promise.resolve();
      }
    }
    const _fbT0 = this._perf ? Date.now() : 0;
    const factors = _useTriggerMap
      ? this._factorAggregator.buildTriggerFactorMap(tokenAddress, fireTs, this._buyTriggerKeys)
      : this._factorAggregator.buildFactorMap(tokenAddress, fireTs);
    if (this._perf) this._perf.fireBuild += Date.now() - _fbT0;
    if (!factors) return Promise.resolve();
    if (token.status === 'bought') return Promise.resolve();

    const p = this._evaluateBuyPath(token, factors, tick, fireTs, _useTriggerMap ? { triggerOnly: true } : {})
      .catch(e => this.logger.error(this._experimentId, 'BuyEval',
        `${token.symbol || tokenAddress.slice(0, 10)} 回放买腿评估异常: ${e.message}`));
    // 收集 inflight promise：回放主循环 drain 后才推进下一笔 tick / 强平
    this._inflightEvals.add(p);
    p.finally(() => this._inflightEvals.delete(p));
    return p;
  }

  /**
   * T253 统一门层内存拉数（回测）：per-token tick 索引按 anchorMs as-of 截窗（与 T148b
   * memPullTicksFromIndex 同一函数——回测索引恒全量，永不 partial）。
   */
  _gateLayerPullTicks(token, anchorMs) {
    return memPullTicksFromIndex(this._tokenTickIndex, token, anchorMs);
  }

  /**
   * T203 FP 拒后门内重试·回测 glue（主循环买分支挂点调用）：gateToken 形状适配
   * （_evaluateBuyPath 同款 _tokenMeta 兜底）→ 共享 _fpRetryTick（anchorMs=tickTs
   * as-of 截窗防前视；时钟全程虚拟 tickTs 非墙钟）。重评通过 → 续跑原信号门链
   * （inflight 收集=回放串行语义保持：drain 后才推进下一笔 tick）。
   */
  _fpRetryTickBacktest(tokenAddress, token, factors, tick, tickTs) {
    const _meta = this._tokenMeta.get(tokenAddress) || {};
    const gateToken = {
      ...token,
      symbol: token.symbol ?? (_meta.symbol || null),
      name: token.name ?? (_meta.name || null),
      platform: token.platform ?? null,
      createdAt: token.createdAt ?? (token.created_at ?? _meta.createdAtSec ?? null),
      creatorAddress: token.creatorAddress ?? (token.creator_address ?? (_meta.creator || null)),
    };
    return this._fpRetryTick(tokenAddress, gateToken, factors, tickTs, (resume) => {
      const p = this._evaluateBuyPath(token, factors, tick, tickTs, { resume })
        .catch(e => this.logger.error(this._experimentId, 'BuyEval',
          `${token.symbol || tokenAddress.slice(0, 10)} FP 重试续跑异常(回放): ${e.message}`));
      this._inflightEvals.add(p);
      p.finally(() => this._inflightEvals.delete(p));
    }, { anchorMs: tickTs });
  }

  async _evaluateBuyPath(token, factorResults, tick, fireTs, opts = {}) {
    const tokenAddress = token.token;
    const { buildFactorValuesForTimeSeries, buildPreBuyCheckFactorValues } = require('../core/FactorBuilder');
    const nowTs = fireTs;
    const _evalPerfT0 = this._perf ? Date.now() : 0;

    this._buyingTokens.add(tokenAddress);
    try {
      if (!token.strategyExecutions || Object.keys(token.strategyExecutions).length === 0) {
        const strategyIds = this._strategyEngine.getAllStrategies().map(s => s.id);
        this._tokenPool.initStrategyExecutions(token.token, token.chain || 'bsc', strategyIds);
      }

      // 分腿评估（只看买腿；T117 signalGate 腿两态：signalGateReal=false 全量排除
      // ——回测恒拒 2026-11-05 用户裁定（门链=cheat 门→BP 门的实时盘面判定，回测
      // 无接线；带 signalGate 买腿的实验回测零买信号=预期形状，排除集
      // loadStrategies 后一次性组装）；=true 受控解禁——signalGate 腿正常评估，
      // 排除集按触发计数组装（阶梯接棒，与实时引擎同语义，signal 落库成功后记账）
      // T132 opts.evalExcludeIds：per-tick 发起路径限定只评 signalGate 腿（防 legacy
      // 腿借 per-tick 路径提前触发绕 debounce——混合腿实验 legacy 行为 bit 不变）
      const _exclBase = this._signalGateReal
        ? this._signalGateExcludedIds(tokenAddress, nowTs)
        : this._sgExcludedIds;
      const _excl = (opts.evalExcludeIds && opts.evalExcludeIds.size > 0)
        ? (_exclBase ? new Set([..._exclBase, ...opts.evalExcludeIds]) : opts.evalExcludeIds)
        : _exclBase;
      const _sgOpts = _excl ? { excludeStrategyIds: _excl } : null;
      // T203 opts.resume：FP 拒后重评通过的续跑——跳过条件评估/T110/落行/触发
      // 记账/FP 门（同一信号门链延续，strategy=原腿直传；实时引擎同款）
      const strategy = opts.resume
        ? opts.resume.strategy
        : this._strategyEngine.evaluate(factorResults, token.token, nowTs, token, 'buy', _sgOpts);
      if (!strategy) {
        return { success: false, reason: '无触发买入策略' };
      }
      // 触发判断用的是按需子集因子表；确认有腿触发后才补建完整因子表（门层/点位分类/
      // 信号 metadata 全量键）。仅几千次真实触发，成本远小于每次 fire 全量构建。
      if (opts.triggerOnly && !opts.resume) {
        const _fullT0 = this._perf ? Date.now() : 0;
        const _fullFactors = this._factorAggregator.buildFactorMap(tokenAddress, nowTs);
        if (this._perf) {
          this._perf.fireFullBuild += Date.now() - _fullT0;
          this._perf.fireFullCount = (this._perf.fireFullCount || 0) + 1;
        }
        if (_fullFactors) factorResults = _fullFactors;
      }
      // T319 续二 续：前提腿让位——它的确认腿已对这一票发过信号（被门拒也算）就不再早买；放在 T110 之前 =
      // 让位不发射、不占冷却、不耗触发（与另一引擎同构挂点）
      if (!opts.resume && this._premiseEnabled) {
        const _premiseYieldTo = this._premiseLegYields(strategy.id, tokenAddress);
        if (_premiseYieldTo !== null) {
          this.logger.info(this._experimentId, 'EntryPremise',
            `${token.symbol || tokenAddress.slice(0, 10)} 前提腿让位 | 确认腿 ${_premiseYieldTo} 已对该票发过信号（被门拒也算）`);
          return { success: false, reason: `前提腿让位: 确认腿 ${_premiseYieldTo} 已对该票发过信号` };
        }
      }

      this.logger.info(this._experimentId, 'BuyEval',
        `${token.symbol} 触发买入策略(回放): ${strategy.name} | price=${factorResults.currentPrice?.toExponential(4)}` +
        ` earlyReturn=${factorResults.earlyReturn?.toFixed(1)}% age=${factorResults.age?.toFixed(2)}min tick=y`);
      const _segT0 = Date.now(); // 效率仪表：fire→三门全链分段计时

      // ── 叙事否决短路（镜像实时引擎，2026-09-27 用户裁定）──
      // 叙事评级已确认为 low（终态，检测多少次都没用）的代币不再生成买信号——
      // 不落 signal 行、不跑叙事直调/preBuyCheck；仅对配置了 narrativeCallCondition
      // （叙事直调链路启用）的策略生效，未配叙事的策略零影响。address-fail 宣告
      // 竞态盘的豁免在登记侧把关（shouldBlockOnNarrative，重试窗内不登记）
      const narrativeGateEnabled = !!(strategy.narrativeCallCondition && String(strategy.narrativeCallCondition).trim() !== '');
      if (narrativeGateEnabled && this._narrativeBlockedTokens.has(tokenAddress)) {
        return { success: false, reason: '叙事否决短路（评级 low 终态，不再生成信号）' };
      }

      // ── T110 买信号发射节流（2026-11-03 用户裁定「全局买信号机制」——回测同步）──
      // 时钟=nowTs 虚拟时钟（fireTs；本类禁 Date.now 前视红线）；冷却双门
      // （时间 AND 新 ticks，tick 口径=FA state.tradeCount 同源）；检查点即记账
      //（门拒/执行失败不退还——与实时引擎 admit 一体同语义）。拦截=不落 signal 行
      // T203 FP 重试续跑不走本层（用户裁定：冷却管触发之间的发射，重试在触发内）
      if (!opts.resume) {
        const _throttleAdmit = this._buySignalThrottle.admit(tokenAddress, nowTs, factorResults.tradeCount);
        if (!_throttleAdmit.ok) {
          return { success: false, reason: `买信号节流拦截: ${_throttleAdmit.reason}` };
        }
        // T319 续二 续：前提腿（早买腿）的发射不占用该票的 3 秒冷却——撤回本次发射的冷却锚（次数帽不回退）。
        // 早买信号随后被门拒时，确认腿（普通做市腿）仍能在基线买点发射（与另一引擎同构挂点）；机制未启用不调
        if (this._premiseEnabled) this._premiseThrottleUnanchor(strategy, tokenAddress, nowTs);
      }

      const latestPrice = factorResults.currentPrice || 0;
      if (!(latestPrice > 0)) {
        return { success: false, reason: '无有效价格' };
      }

      // 双口径对称（2026-10-15）：fire 时刻标记 pending 峰——串行回放 mark 与
      // setBuyState 之间零 tick（inflight evals await 后才进下一 processTick），
      // pending 峰恒=fire 价 → setBuyState 回填 max(fire,current)=旧行为 bit 一致
      this._factorAggregator.markBuyFire(token.token, factorResults.currentPriceBnb || 0);

      // 点位类型预分类（T216；T365 提前到信号落库前——normal 不落库开关需要先知道
      // 分类才能跳过 insert；同一次纯函数求值，后续门链复用同一 _ptInfo）。
      // 仅 signalGateReal 腿走分类（与下方门链块原有条件逐字同源）。
      const _signalGateLegReal = !!(strategy.signalGate && this._signalGateReal);
      const _ptInfo = _signalGateLegReal ? this._classifyPointType(factorResults) : null;
      const _skipNormalSignalWrite = !opts.resume && !!_ptInfo && _ptInfo.type === 'normal'
        && this._writeNormalSignals !== true;

      // 信号先落库（预检查失败也留痕），时间戳用回放时点
      const signal = {
        action: 'buy',
        symbol: token.symbol,
        tokenAddress: token.token,
        chain: token.chain || 'bsc',
        price: latestPrice,
        confidence: 80,
        reason: strategy.name,
        strategyId: strategy.id,
        strategyName: strategy.name,
        cards: strategy.cards, // 卡牌（迁自 rich-js）：本腿买入张数（_calculateBuyAmount/_executeBuy 消费）
        factors: { trendFactors: buildFactorValuesForTimeSeries(factorResults) },
        timestamp: new Date(nowTs),
      };

      let signalId = null;
      if (!opts.resume) {
      try {
        if (_skipNormalSignalWrite) {
          // T365 normal 信号不落库：触发记账/计数/日志照旧，仅不建 strategy_signals 行
          this.metrics.totalSignals++;
        } else {
        const { TradeSignal } = require('../entities');
        const tradeSignal = new TradeSignal({
          experimentId: this._experimentId,
          tokenAddress: signal.tokenAddress,
          tokenSymbol: signal.symbol,
          signalType: 'BUY',
          action: 'buy',
          confidence: signal.confidence,
          reason: signal.reason,
          chain: signal.chain,
          metadata: {
            price: signal.price,
            strategyId: signal.strategyId,
            strategyName: signal.strategyName,
            // T117 信号源门链触发留痕（signalGateReal 腿；triggerNo=落库前预读+1，
            // 门链块随后正式记账——门拒/超时均不返还，与实时引擎同形状）
            ...(strategy.signalGate && this._signalGateReal ? {
              signalGate: {
                legId: strategy.id,
                triggerNo: this._sgTriggerCount(tokenAddress, strategy.id) + 1,
                maxTriggers: strategy.signalGate.maxTriggers ?? 1,
                cheatRecheck: strategy.signalGate.cheatRecheck === true,
                // CD381 重判条件表达式留痕（真=本信号真调重检绕粘滞/拉黑秒回）
                recheckCondition: strategy.signalGate.recheckCondition || null,
                bpPassLevels: strategy.signalGate.bpPassLevels || ['good', 'neutral'],
              },
            } : {}),
            ...signal.factors,
          },
          createdAt: signal.timestamp,
        });
        signalId = tradeSignal.id;
        if (this._writeBufferEnabled && this._writeBuffer) {
          this._writeBuffer.addSignalInsert(tradeSignal.toDatabaseFormat());
        } else {
          await tradeSignal.save();
        }
        this.metrics.totalSignals++;
        }
      } catch (saveError) {
        this.logger.error(this._experimentId, 'BuyEval', `信号保存失败 | ${token.symbol} ${saveError.message}`);
        return { success: false, reason: `信号保存失败: ${saveError.message}` };
      }
      }

      // ── T117 signalGateReal 门链（2026-11-07 受控解禁；挂点/序对齐实时引擎：
      // signal 落库成功后、preBuy 前）── signalGate 腿两门串行：①触发即消耗
      // （计数 +1 不返还——落库失败上面已 return 不消耗，门拒/超时均消耗=阶梯
      // 多次机会设计）②作弊门（二元版，检测层故障 fail-open 放行进 BP）③BP 门
      // （fail-closed 全拒；insufficient_ticks 唯一例外放行）。anchorMs=nowTs
      // 虚拟时刻透传两门（service DB 拉数 lte(block_time) 截窗——DB 已有全史，
      // 不截=锚窗吃信号后数据=马后炮）；gateToken 组装=回测 token 形状适配
      // （created_at 秒/creator_address 双形状 + _tokenMeta 兜底 meta 缺行——
      // createdAt 锚缺失会让 cheat 题面锚窗退化，尽量补齐）
      // T189b 资格线载体：门链 sbw（买点时刻二桶题判定）非 burst → 买入后不 arm
      // burst 承接冷盘（2026-11-19 用户裁定「burst 需要 sbw 确认」；fail-closed）
      // T203 opts.resume（FP 拒后重评通过的续跑）：signalId 直传原信号行，跳过
      // 落库/触发记账/FP 门（重评刚过——同一信号门链延续，实时引擎同款）
      if (opts.resume && opts.resume.signalId) signalId = opts.resume.signalId;
      let t189SbwBurst = false;
      if (strategy.signalGate && this._signalGateReal) {
        const _meta = this._tokenMeta.get(tokenAddress) || {};
        const gateToken = {
          ...token,
          symbol: token.symbol ?? (_meta.symbol || null),
          name: token.name ?? (_meta.name || null),
          platform: token.platform ?? null,
          createdAt: token.createdAt ?? (token.created_at ?? _meta.createdAtSec ?? null),
          creatorAddress: token.creatorAddress ?? (token.creator_address ?? (_meta.creator || null)),
        };
        const firePriceBnb = factorResults.currentPriceBnb || 0;

        // 两门第三参=FA state（实时侧 FourMemeWssTradingEngine 同姿势）——门内
        // snapshot meta 的 totalSupply/platform 等锚取自 state 而非因子表（回测
        // 曾错传 factorResults → BP 市值族/CD supply 族锚恒 null，bt-v83/v84 702/702）
        const faState = this._factorAggregator.getTokenState(tokenAddress);

        // T203b 作用域修复：_fp4T0/_fp4Dt 声明在 resume 块外——原 T203 形状把
        // const 包进 if (!opts.resume) 块，块外慢分解段（_preFp4 计算行）在
        // **正常路径**同样 ReferenceError（块作用域静态语义：块内 const 块外恒
        // 不可见，与块是否执行无关）→ 全链放行的买入在成交前最后一步炸掉被
        // catch 静默吞=不成交（JG-6 对拍 bt-v166 首跑实锤 20 次「_fp4T0 is not
        // defined」全为 BP 放行后炸）。resume 路径恒 0=慢分解日志退化不计时。
        let _fp4T0 = 0, _fp4Dt = 0;
        // T216 点位类型辨别（模块启用才分类；null=未启用全现行）——分类一次、
        // policy 线穿四门 ctx（挂 resume 块外：续跑路径同样分类）；metadata pointType 段。
        // T365：_ptInfo 已在信号落库前求得（normal 不落库开关需要），此处复用
        // T240 做市专属卖腿：分类结果同步盖到内存 signal 对象（_updateSignalMetadata
        // 只写 DB/buffer，成交挂钩读的是内存对象——不盖章 markBoughtByPointType
        // 恒 null，卖腿惰性失效；bt-v323/324 Δ=0 事故根因。回测 signal 是扁平对象
        // 无 metadata 字段——缺则建（bt-v324 守卫跳过第二坑））
        if (_ptInfo && signal) {
          signal.metadata = { ...(signal.metadata || {}), pointType: _ptInfo };
        }
        if (_ptInfo && signalId) {
          try {
            await this._updateSignalMetadata(signalId, { pointType: _ptInfo });
          } catch (updateError) {
            this.logger.warn(this._experimentId, 'SignalGate',
              `更新信号元数据失败 | ${token.symbol} ${updateError.message}`);
          }
        }
        // T274 未归入任何点位类型 → 丢弃不交易（2026-12-01 用户裁定「没有被任何一个
        // pointType 捕捉到的形态，丢弃掉，不进行交易」；PT96 起 normal 兜底语义从
        // 「全门照走」改为「丢弃」）：触发预算照常消耗（与门拒同位），信号照记
        // （execution_status=blocked 可观测），不进门层不执行。pointType 模块未启用
        // （_ptInfo=null）的存量实验全现行不受影响。
        if (_ptInfo && _ptInfo.type === 'normal') {
          // T365：normal 信号落库开关缺省关=_skipNormalSignalWrite 时 signalId=null
          // （无 insert/无 update，仅内存态与日志照旧）；writeNormalSignals=true 时保持旧形状
          if (!opts.resume) this._sgRecordTrigger(tokenAddress, strategy.id, nowTs);
          if (signal) {
            signal.metadata = { ...(signal.metadata || {}), execution_status: 'blocked', execution_reason: '未归入任何点位类型（丢弃不交易）' };
          }
          if (signalId) {
            try {
              await this._updateSignalMetadata(signalId, { execution_status: 'blocked', execution_reason: '未归入任何点位类型（丢弃不交易）' });
            } catch (updateError) {
              this.logger.warn(this._experimentId, 'SignalGate',
                `更新信号元数据失败 | ${token.symbol} ${updateError.message}`);
            }
          }
          this.logger.info(this._experimentId, 'BuyEval', `🚫 点位类型未捕捉，丢弃不交易 | ${token.symbol || tokenAddress.slice(0, 10)}`);
          return { success: false, reason: '未归入任何点位类型（丢弃不交易）' };
        }
        const pointTypePolicy = _ptInfo ? _ptInfo.policy : null;
        // ── T253 因子过滤门层统一编排（全因子代包；与实时引擎同款）：一次内存取数 → 四门
        // 恒算 → 激活集决策；metadata 五段恒在场；续跑直传重评结果=零二次取数 ──
        if (this._gateLayerUnified === true) {
          if (!opts.resume) this._sgRecordTrigger(tokenAddress, strategy.id, nowTs);
          const _preGl = _fp4T0 - _segT0; // fire 日志→门层调用前的同步段
          const _glT0 = Date.now();
          const gl = (opts.resume && opts.resume.gateLayer) ? opts.resume.gateLayer
            : await this._gateLayerEvaluate(tokenAddress, gateToken, faState, signalId, strategy, factorResults, {
              anchorMs: nowTs,
              firePriceBnb,
              strategyName: strategy.name,
              signalCreatedAt: nowTs,
              pointTypePolicy,
              fireFactors: factorResults,
              pointTypeInfo: _ptInfo,
            });
          _fp4Dt = Date.now() - _glT0;
          if (this._perf) this._perf.gateLayer += _fp4Dt;
          if (_preGl + _fp4Dt > 400) {
            this.logger.info(this._experimentId, 'SignalGate',
              `链路慢分解 preFP4=${_preGl}ms 门层=${_fp4Dt}ms | ${token.symbol || tokenAddress.slice(0, 10)}`);
          }
          t189SbwBurst = gl.t189SbwBurst === true;
          if (!gl.pass) {
            // T203 FP 有效拒 → fpRetry>0 时登记 pending（与旧门链同位；续跑路径不重复登记）
            if (!opts.resume && gl.primary && gl.primary.gate === 'fp') {
              await this._fpRetryOnReject(tokenAddress, strategy, signalId, {
                nowMs: nowTs, strategyName: strategy.name, firePriceBnb, signalCreatedAt: nowTs,
              });
            }
            return { success: false, reason: gl.reason };
          }
        } else {
        // ↓↓↓ Jev 代 / 混代包：原门链（逐字保留——缩进刻意不动；T253 起仅非统一包走）↓↓↓
        if (!opts.resume) {
        this._sgRecordTrigger(tokenAddress, strategy.id, nowTs);

        // T143 因子购买前检查门（FP1，门链最前——纯代码零 Jev；anchorMs=回放
        // as-of 截窗防前视；灰度 factorCheck.enabled 缺省关=fail-open 放行）
        // T203 FP 拒 → fpRetry>0 时登记 pending（后续 tick 虚拟时钟门内重评——
        // 案源 bt-v164 0xb6ee…7777 FP28 锚相位误拦；nowMs=nowTs 非墙钟）
        _fp4T0 = Date.now();
        const factorGate = await this._factorGateEvaluate(
          tokenAddress, gateToken, faState, signalId, {
            anchorMs: nowTs,
            firePriceBnb,
            strategyName: strategy.name,
            signalCreatedAt: nowTs,
            pointTypePolicy,
            fireFactors: factorResults,
          });
        _fp4Dt = Date.now() - _fp4T0;
        if (!factorGate.pass) {
          await this._fpRetryOnReject(tokenAddress, strategy, signalId, {
            nowMs: nowTs, strategyName: strategy.name, firePriceBnb, signalCreatedAt: nowTs,
          });
          return { success: false, reason: factorGate.reason };
        }
        }

        // T175/AF1 前置活跃度门（FP 之后 cheat 之前分流；anchorMs=回放 as-of 锚）
        const actFront = await this._actFrontGateEvaluate(
          tokenAddress, gateToken, faState, signalId, { anchorMs: nowTs, factorResults, pointTypePolicy });
        if (!actFront.pass) return { success: false, reason: actFront.reason };

        const _chT0 = Date.now();
        let cheatGate;
        if (actFront.skipCheat) {
          cheatGate = {
            pass: true,
            info: {
              status: 'skipped_by_act_front', path: actFront.info?.path ?? null,
              act: actFront.info?.act ?? null, sbw: actFront.info?.sbw ?? null, wash: actFront.info?.wash ?? null,
              version: actFront.info?.version ?? null,
              levels: { stallBurstWave: actFront.info?.sbw === 'burst' ? 1 : null },
            },
          };
          if (signalId) {
            try {
              await this._updateSignalMetadata(signalId, { cheatCheck: cheatGate.info });
            } catch (updateError) {
              this.logger.warn(this._experimentId, 'SignalGate',
                `更新信号元数据失败 | ${token.symbol} ${updateError.message}`);
            }
          }
        } else {
          cheatGate = await this._cheatGateEvaluateBinary(
            tokenAddress, gateToken, faState, signalId, strategy.signalGate,
            { anchorMs: nowTs, factorResults, pointTypePolicy });
        }
        const _chDt = Date.now() - _chT0;
        // T189b：sbw=levels.stallBurstWave==1 才 arm T189（同实时引擎；AF1 skip
        // 路径合成同键；sbw 缺席=无 burst 证据不 arm fail-closed）
        t189SbwBurst = !!(cheatGate.info && cheatGate.info.levels
          && cheatGate.info.levels.stallBurstWave === 1);
        if (!cheatGate.pass) return { success: false, reason: cheatGate.reason };
        if (cheatGate.info && signalId && cheatGate.info.status !== 'skipped_by_act_front') {
          try {
            await this._updateSignalMetadata(signalId, { cheatCheck: cheatGate.info });
          } catch (updateError) {
            this.logger.warn(this._experimentId, 'SignalGate',
              `更新信号元数据失败 | ${token.symbol} ${updateError.message}`);
          }
        }

        const _bpT0 = Date.now();
        const bpGate = await this._bpGateEvaluate(
          tokenAddress, gateToken, faState, signalId, strategy.signalGate, {
            anchorMs: nowTs,
            firePriceBnb,
            strategyName: strategy.name,
            signalCreatedAt: nowTs,
            // BP67：cheat 门 burst 判定输入 BP（activity_level burst 桶不拦）
            cheatBurst: this._cheatBurstForBp(cheatGate.info),
            pointTypePolicy,
          });
        const _bpDt = Date.now() - _bpT0;
        const _preFp4 = _fp4T0 - _segT0; // fire 日志→FP4 调用前的同步段
        if (_preFp4 + _fp4Dt + _chDt + _bpDt > 400) {
          this.logger.info(this._experimentId, 'SignalGate',
            `链路慢分解 preFP4=${_preFp4}ms fp4=${_fp4Dt}ms cheat=${_chDt}ms bp=${_bpDt}ms | ${token.symbol || tokenAddress.slice(0, 10)}`);
        }
        if (!bpGate.pass) return { success: false, reason: bpGate.reason };
        }
        // ↑↑↑ 原门链结束 ↑↑↑
      }

      // ── 购买前检查（与实时引擎同构；checkTime 用回放时点）──
      let preCheckPassed = true;
      let blockReason = null;
      let preBuyCheckResult = null;

      const creatorAddress = token.creator_address || token.creatorAddress || null;
      const currentRound = this._tokenPool.getCurrentRound(token.token, token.chain || 'bsc');
      let shouldPerformPreCheck = false;
      if (currentRound === 0) {
        shouldPerformPreCheck = !!(strategy.preBuyCheckCondition && String(strategy.preBuyCheckCondition).trim() !== '');
      } else {
        shouldPerformPreCheck = !!(strategy.repeatBuyCheckCondition && String(strategy.repeatBuyCheckCondition).trim() !== '');
      }

      if (this._tokenBlacklist.has(token.token)) {
        preCheckPassed = false;
        blockReason = this._tokenBlacklist.get(token.token).reason;
      }

      // ── 叙事评级直调（同实时引擎：narrativeCallCondition 满足才同步调 analyze；
      // 结果为代币级全局缓存（不挂实验名下）；超时挂钟等待 30s，虚拟时钟回放下视为该 tick 时点的决策；
      // 失败/超时=9 放行）──
      let narrativeCallInfo = null;
      let narrativeLeaderInfo = null;
      // P4b 单源上移（2026-10-12）：lastPairReturnRate / 早晚票语料滞后秒的计算从
      // preBuy options 组装处上移——引擎层短路判定与 preBuy options 两处消费同一份
      // （纯内存读，上移零行为差异；防两处计算逻辑漂移）。narrativeCorpusLagSec
      // 依赖直调结果，直调块内赋值，preBuy 块消费；直调未进/缺锚保持 null 同原版
      const lastPairReturnRate = this._tokenPool.getLastPairReturnRate(token.token, token.chain || 'bsc');
      const faBirthMs = this._factorAggregator.getTokenState(token.token)?.createdAtMs ?? null;
      let narrativeCorpusLagSec = null;
      const narrativeCallCondition = strategy.narrativeCallCondition && String(strategy.narrativeCallCondition).trim() !== ''
        ? String(strategy.narrativeCallCondition).trim() : null;
      // C84 新模型腿（2026-10-17）：narrativeTriggerCondition 触发腿——发起/重试轮由
      // 实时引擎状态机驱动，回测无状态机；narrativeRating 门在单一买 condition 内由
      // FA 预载常量承担（_preloadNarrativeRows 注入）。fire 链不评触发条件直接
      // getRating（预载后 memoryCache≈0ms）仅为取 gmgnRisk 供 GMGN 快照层——刻意
      // 不登记拉黑/不算 lag/不跑 P4b 与同叙事龙头检查（新条件未引用这些键；拉黑语义
      // =条件即门、重试预算=轮次状态机，回测均无对应物）
      const narrativeTriggerCondition = strategy.narrativeTriggerCondition && String(strategy.narrativeTriggerCondition).trim() !== ''
        ? String(strategy.narrativeTriggerCondition).trim() : null;
      if (preCheckPassed && narrativeTriggerCondition) {
        narrativeCallInfo = await this._narrativeCaller.getRating(token.token);
        this.logger.info(this._experimentId, 'BuyEval',
          `叙事直调(触发腿,回放) | ${token.symbol} rating=${narrativeCallInfo.numericRating}(${narrativeCallInfo.rating})` +
          ` ${narrativeCallInfo.durationMs}ms fromCache=${narrativeCallInfo.fromCache}` +
          (narrativeCallInfo.error ? ` error=${narrativeCallInfo.error}` : ''));
      } else if (narrativeCallCondition && preCheckPassed
          && this._strategyEngine.evaluateCondition(narrativeCallCondition, factorResults)) {
        narrativeCallInfo = await this._narrativeCaller.getRating(token.token);
        this.logger.info(this._experimentId, 'BuyEval',
          `叙事评级直调(回放) | ${token.symbol} rating=${narrativeCallInfo.numericRating}(${narrativeCallInfo.rating})` +
          ` ${narrativeCallInfo.durationMs}ms fromCache=${narrativeCallInfo.fromCache}` +
          (narrativeCallInfo.error ? ` error=${narrativeCallInfo.error}` : ''));

        // ── 叙事否决短路登记（镜像实时引擎）──
        // rating=low（终态）→ 登记短路集，本 token 后续 fire 不再生成买信号；
        // address-fail（宣告竞态，重试窗内可能被 PrecheckFailRetryService 翻正）豁免；
        // age 取 fire 因子（分钟、锚 token 创建时刻，与实时引擎同源同单位）
        if (this._shouldBlockOnNarrative(
          narrativeCallInfo.numericRating,
          narrativeCallInfo.precheckStage,
          factorResults.age ?? null,
        )) {
          this._narrativeBlockedTokens.add(tokenAddress);
          this.logger.info(this._experimentId, 'BuyEval',
            `叙事否决登记(回放) | ${token.symbol} rating=low${narrativeCallInfo.precheckStage ? `(${narrativeCallInfo.precheckStage})` : ''}` +
            ' → 后续买信号短路（address-fail 重试窗内已豁免的除外）');
        }

        // 早晚票语料滞后秒（0fed29f9 案，与实时引擎同口径）：FA 出生锚（回测 =
        // discovered_at）− corpusTs。时序穿越声明同 narrativeRating：语料是当前
        // 快照分析历史 token，lag 只看相对增量。null = 晚票门 fail-closed
        narrativeCorpusLagSec = faBirthMs && narrativeCallInfo.corpusTs
          ? Math.round((faBirthMs - narrativeCallInfo.corpusTs) / 1000)
          : null;

        // ── P4b 引擎层已知因子恒假短路（2026-10-12，龙头检查之前）──
        // P4a 短路在 performAllChecks 内部，挡不住引擎层同叙事龙头检查（perf4 实测
        // 龙头 6767 次与 perf3 全等 avg 72ms ≈ 段墙钟 23% 纯浪费）。此处判定上移到
        // 龙头之前：命中恒假项 → 跳过龙头+preBuy 直接拒绝。等价性：判定所用键值
        // 全部在直调后定型（narrativeRating/lag/GMGN=直调产物、fire 因子快照、
        // router 观察史本 fire 内无回填），龙头检查只读不写这些键 → 此处评估与
        // performAllChecks 处评估 bit 相同。龙头三键此时无值——从已知集排除
        // （含龙头键的项不评 fail-open 走全链，由 P4a 内层在龙头跑完后接管），
        // 防 narrativeLeaderHot == 0 类条件被默认值 0 误短路。直调块内判定恰好
        // 与龙头检查的先行条件对齐（有直调才有龙头检查）
        if (shouldPerformPreCheck && this._preBuyCheckService) {
          const { routerGateFactors } = require('../pre-check/router-gate-state');
          const engineShortCircuitTerm = this._preBuyCheckService._evaluateKnownFalseTerm(
            String(currentRound === 0
              ? strategy.preBuyCheckCondition
              : strategy.repeatBuyCheckCondition || '').trim(),
            {
              drawdownFromHighest: factorResults.drawdownFromHighest || null,
              buyRound: currentRound + 1,
              lastPairReturnRate: lastPairReturnRate ?? 0,
              narrativeRating: narrativeCallInfo.numericRating,
              narrativeCorpusLagSec,
              earlyReturn: factorResults.earlyReturn ?? null,
              // gmgnUserPct（2026-10-16 u40 门挪层）：P4b 判定与 performAllChecks 必须
              // 同值透传——漏传则恒取 ?? null 默认，gmgnUserPct >= 40 单项恒假会在
              // 回测侧误触发引擎层短路（单测第 6 节源码防线防此漏）
              gmgnUserPct: factorResults.gmgnUserPct ?? null,
              ...this._mapGmgnRiskFactors(narrativeCallInfo.gmgnRisk),
              tweetAuthorType: factorResults.tweetAuthorType ?? 0,
              dataCollectionRound: factorResults.dataCollectionRound ?? 0,
              platform: token.platform || factorResults.platform || null,
              ...routerGateFactors(this._routerGateState.get(token.token)),
            },
            ['narrativeLeaderHot', 'narrativeLeaderCount', 'narrativeLeaderMaxMultiple'],
          );
          if (engineShortCircuitTerm) {
            preCheckPassed = false;
            blockReason = `已知因子恒假短路(引擎层): ${engineShortCircuitTerm}`;
            this.logger.info(this._experimentId, 'BuyEval',
              `已知因子恒假短路(引擎层,跳过龙头+preBuy) | ${token.symbol} term=${engineShortCircuitTerm}`);
          }
        }

        // ── 同叙事龙头已火检查（回放：checkTimeSec 用回放时点，与下方 performAllChecks checkTime 同源；
        // 无 sourceTweetId→因子 0 放行；候选 material_id 映射为当前状态属已知穿越，涨幅计算无前视）──
        if (preCheckPassed && narrativeCallInfo.sourceTweetId) {
          narrativeLeaderInfo = await this._sameNarrativeLeaderService.check({
            tokenAddress: token.token,
            sourceTweetId: narrativeCallInfo.sourceTweetId,
            checkTimeSec: Math.floor(nowTs / 1000),
          });
          this.logger.info(this._experimentId, 'BuyEval',
            `同叙事龙头检查(回放) | ${token.symbol} hot=${narrativeLeaderInfo.factors.narrativeLeaderHot}` +
            ` count=${narrativeLeaderInfo.factors.narrativeLeaderCount}` +
            ` max=${narrativeLeaderInfo.factors.narrativeLeaderMaxMultiple}x` +
            ` ${narrativeLeaderInfo.detail.durationMs}ms tweet=${narrativeCallInfo.sourceTweetId}` +
            (narrativeLeaderInfo.detail.error ? ` error=${narrativeLeaderInfo.detail.error}` : ''));
        }
      }

      if (preCheckPassed && shouldPerformPreCheck && this._preBuyCheckService) {
        try {
          const { updateRouterGateState, routerGateFactors } = require('../pre-check/router-gate-state');
          const tokenPlatform = token.platform || tick.platform || this._platforms[0];
          const tokenInfo = {
            address: token.token,
            symbol: token.symbol,
            name: this._tokenMeta.get(token.token)?.name || token.name || '',
            chain: 'bsc',
            platform: tokenPlatform,
            launchAt: token.createdAt || null,
            innerPair: `${token.token}_${tokenPlatform === 'flap' ? 'fl' : tokenPlatform === 'gang' ? 'ga' : 'fo'}`,
          };
          let preBuyCheckCondition = currentRound === 0
            ? strategy.preBuyCheckCondition
            : strategy.repeatBuyCheckCondition;
          preBuyCheckCondition = String(preBuyCheckCondition).trim();

          const meta = this._tokenMeta.get(token.token) || {};
          let totalSupply = meta.totalSupply || 0;
          if (totalSupply <= 0 && factorResults.fdv > 0 && factorResults.currentPrice > 0) {
            totalSupply = factorResults.fdv / factorResults.currentPrice;
          }

          preBuyCheckResult = await this._preBuyCheckService.performAllChecks(
            token.token,
            creatorAddress,
            this._experimentId,
            signalId,
            'bsc',
            tokenInfo,
            preBuyCheckCondition,
            {
              checkTime: Math.floor(nowTs / 1000),
              tokenBuyTime: token.buyTime || null,
              drawdownFromHighest: factorResults.drawdownFromHighest || null,
              buyRound: currentRound + 1,
              lastPairReturnRate: lastPairReturnRate ?? 0,
              narrativeRating: narrativeCallInfo?.numericRating ?? 9, // 直调链路（时序穿越：当前语料分析历史 token）；未配置/未触发/失败/超时=9
              narrativeCorpusLagSec, // 早晚票分级（上方注释）；null=晚票门 fail-closed
              // earlyReturn 注入 preBuy context（实时引擎同款；晚票门右臂证据）
              earlyReturn: factorResults.earlyReturn ?? null,
              // gmgnUserPct 注入（2026-10-16 u40 门挪层，实时引擎同款 fire 时点快照）
              gmgnUserPct: factorResults.gmgnUserPct ?? null,
              narrativeLeaderHot: narrativeLeaderInfo?.factors?.narrativeLeaderHot ?? 0, // 同叙事龙头链路；无 tweet/失败=0 放行
              narrativeLeaderCount: narrativeLeaderInfo?.factors?.narrativeLeaderCount ?? 0,
              narrativeLeaderMaxMultiple: narrativeLeaderInfo?.factors?.narrativeLeaderMaxMultiple ?? 0,
              // GMGN 风险因子（x-0 案）：同 narrativeRating 直调链路；时序穿越同声明
              // （GMGN 是当前快照——历史 token 的 issuerTokenCount 含其后所有发币，
              // 偏拦方向；bundler 是当前 holder 群体）——只看相对增量，绝对值不代表实时可得
              ...this._mapGmgnRiskFactors(narrativeCallInfo?.gmgnRisk),
              tweetAuthorType: factorResults.tweetAuthorType ?? 0,
              dataCollectionRound: factorResults.dataCollectionRound ?? 0,
              totalSupply,
              // 平台标签（router 平台分门）：tick 行级真值（同 _registerToken 口径）
              platform: token.platform || factorResults.platform || null,
              // router 门观察史（2026-10-03）：截至上次 fire 的状态——本次 fire 的 rp
              // 由下方回填进状态、本次评估不消费（本次出界由区间门拦，无双计数）
              ...routerGateFactors(this._routerGateState.get(token.token)),
            },
          );

          // router 门观察史回填（fire 后）：flap 且 rp 非空才累计（宁漏不误）
          if (preBuyCheckResult && preBuyCheckResult.earlyTradesRouterPct != null) {
            this._routerGateState.set(token.token, updateRouterGateState(
              this._routerGateState.get(token.token),
              tokenPlatform,
              preBuyCheckResult.earlyTradesRouterPct,
            ));
          }

          if (!preBuyCheckResult.canBuy) {
            this.logger.warn(this._experimentId, 'BuyEval',
              `购买前检查失败(回放) | ${token.symbol} reason=${preBuyCheckResult.checkReason}`);
            preCheckPassed = false;
            blockReason = preBuyCheckResult.checkReason || 'pre_buy_check_failed';
          }

          if (this._permanentBlockCondition && preBuyCheckResult) {
            const blockResult = this._evaluatePermanentBlock(preBuyCheckResult, this._permanentBlockCondition);
            if (blockResult.blocked) {
              this._tokenBlacklist.set(token.token, { reason: blockResult.reason, timestamp: nowTs });
              if (preCheckPassed) {
                preCheckPassed = false;
                blockReason = blockResult.reason;
              }
            }
          }
        } catch (checkError) {
          this.logger.error(this._experimentId, 'BuyEval',
            `购买前检查异常(回放): ${token.symbol} - ${checkError.message}`);
          preCheckPassed = false;
          blockReason = `购买前检查异常: ${checkError.message}`;
        }
      } else if (!shouldPerformPreCheck) {
        preBuyCheckResult = { canBuy: true, checkReason: '跳过购买前检查' };
      }

      const tokenCreateTime = token.createdAt || null;

      if (!preCheckPassed) {
        if (signalId) {
          this._bufferSignalUpdate(signalId, {
            metadata: {
              tokenCreateTime,
              trendFactors: buildFactorValuesForTimeSeries(factorResults),
                narrativeCall: narrativeCallInfo,
              narrativeLeaderCheck: narrativeLeaderInfo,
              preBuyCheckFactors: {
                ...buildPreBuyCheckFactorValues(preBuyCheckResult || {}),
                permanentBlockTriggered: this._tokenBlacklist.has(token.token),
                permanentBlockCondition: this._permanentBlockCondition || null,
              },
              preBuyCheckResult: {
                canBuy: false,
                reason: blockReason,
              },
              execution_status: 'failed',
            },
            executed: false,
          });
        }
        return { success: false, reason: `预检查失败: ${blockReason}` };
      }

      // ── 第三层：GMGN 条件（FAKER 0xc6ee…7777 团伙盘案，同实时引擎 2026-10-14；
      // 2026-10-20 乌龟案改 fail-open）：回测**不真调 API**——数据=叙事直调
      // gmgnRisk 快照映射（预载行 gmgn_info 优先、缺行时直调链路已真打且有既有时序
      // 穿越声明）；直调未触发/GMGN 未拿到 → covered=0 同款 fail-open 放行。回放
      // 同一管线：同层同键同判语义，差异仅「实时多一次新鲜调用」。repeat 轮与首轮
      // 统一同一条件串 ──
      let gmgnCheckInfo = null;
      const gmgnCheckCondition = String(strategy.gmgnCheckCondition || '').trim();
      if (gmgnCheckCondition) {
        const { GmgnRiskCheckService } = require('../pre-check/GmgnRiskCheckService');
        const { GmgnWalletStatsService } = require('../pre-check/GmgnWalletStatsService');
        gmgnCheckInfo = {
          ...GmgnRiskCheckService.evaluateFactors(
            {
              ...this._mapGmgnRiskFactors(narrativeCallInfo?.gmgnRisk),
              // 叙事类型从 fire 因子表透传（Nightshift 案 2026-10-17）：与实时引擎
              // checkAndEvaluate 第四参同刻同源——preload 注入的 token 级常量
              narrativeCategory: factorResults?.narrativeCategory ?? null,
              // gwp 钱包画像键显式 null（2026-10-18）：回测不接线——gwp 动态计数
              //（buy_count 等）是今日取值，对历史 fire 时刻是已知时序穿越，跳过比
              // 穿越诚实（IS NULL 臂放行；结论口径=「不含 gwp 门的相对增量」）
              ...GmgnWalletStatsService.emptyFactors(),
              // T76 2026-10-27 注意力空转四键：与实时 checkAndEvaluate 第六参同构
              //（快照 vc 是 token 级常量=已知时序穿越，与 narrativeCategory 同款
              // 声明——比值结论只看相对增量；buyWallets/buyVolumeBnb 回测 FA 同源
              // 重放=fire 时刻真值无穿越）；
              // T82 2026-10-28 marketCap：fire 因子表市值同刻同源（重放=fire 时刻
              // 真值无穿越；null=缺失不豁免与实时同向）
              marketCap: factorResults?.marketCap ?? null,
              ...GmgnRiskCheckService.computeGmgnAttentionFactors(
                this._mapGmgnRiskFactors(narrativeCallInfo?.gmgnRisk),
                factorResults?.buyWallets ?? 0,
                factorResults?.buyVolumeBnb ?? 0),
            }, gmgnCheckCondition),
          condition: gmgnCheckCondition,
        };
        if (!gmgnCheckInfo.passed) {
          this.logger.info(this._experimentId, 'BuyEval',
            `GMGN 条件拒买(回放) | ${token.symbol} ${gmgnCheckInfo.reason}`);
          if (signalId) {
            this._bufferSignalUpdate(signalId, {
              metadata: { gmgnCheck: { ...gmgnCheckInfo, execution_status: 'failed' } },
              executed: false,
            });
          }
          return { success: false, reason: `GMGN 条件未过: ${gmgnCheckInfo.reason}` };
        }
      }

      // 预检查通过：补全元数据后执行
      if (signalId) {
        this._bufferSignalUpdate(signalId, {
          metadata: {
            tokenCreateTime,
            trendFactors: buildFactorValuesForTimeSeries(factorResults),
            narrativeCall: narrativeCallInfo,
            narrativeLeaderCheck: narrativeLeaderInfo,
            // 第三层轨迹（通过路径；拒买路径在上方已单独落；回测无新鲜调用=快照口径）
            gmgnCheck: gmgnCheckInfo,
            preBuyCheckFactors: buildPreBuyCheckFactorValues(preBuyCheckResult),
            preBuyCheckResult: {
              canBuy: true,
              reason: preBuyCheckResult.checkReason || 'passed',
            },
          },
        });
      }

      const metadata = {
        signalId,
        loopCount: this._loopCount,
        timestamp: signal.timestamp.toISOString(),
        factors: signal.factors || null,
      };
      const buyAmt = this._calculateBuyAmount(signal); // 卡牌模式下逐腿金额不同，日志用实际值
      const result = await this._executeBuy(signal, signalId, metadata, nowTs);

      if (result && result.success) {
        this._tokenPool.markAsBought(token.token, token.chain, {
          buyPrice: latestPrice,
          buyTime: nowTs,
        });
        // 虚拟时钟：冷却/次数计数都要记回放时点（挂钟会让回测冷却判据失真）
        this._tokenPool.recordStrategyExecution(token.token, token.chain, strategy.id, nowTs);
        // P1-3：状态更新走 buffer（flush 末段按入队序重放）；buffer 关时保留直写
        if (this._writeBufferEnabled && this._writeBuffer) {
          this._writeBuffer.addTokenStatusUpdate({
            experimentId: this._experimentId, tokenAddress: token.token, status: 'bought',
          });
        } else {
          await this.dataService.updateTokenStatus(this._experimentId, token.token, 'bought');
        }

        const faState = this._factorAggregator.getTokenState(token.token);
        this._factorAggregator.setBuyState(token.token, {
          buyPriceBnb: faState?.currentPriceBnb || 0,
          buyPriceUsd: latestPrice,
          buyTime: nowTs,
          // 双口径对称（2026-10-15）：fire==成交同 tick → signalAt=buyTime（holdDuration
          // 公式 bit 一致）；回测执行=信号价无独立执行价 → buyExecutedPriceBnb 缺省 null
          buySignalAt: nowTs,
        });
        // T240 做市专属卖腿：买入臂 pointType 写一次（买成交点；signal.metadata.pointType
        // =信号页 pointType 段同源；null=非 pointType 路径 → no-op）
        this._factorAggregator.markBoughtByPointType(token.token,
          signal?.metadata?.pointType?.type || null);
        // T265 续二 低活跃度断流过滤门：锁存**买入点位（信号 fire）时刻**前 30s 成交额（写一次；
        // 与实时 signal.timestamp 同语义）。回测首评 fire==成交同 tick → asOf=nowTs；T203 续跑路径
        // 的 fireTs 是重评 tick ≠ 原 fire → 取 resume.signalRegisteredAt（原信号登记时刻）
        this._factorAggregator.markEntryActivity(token.token,
          opts.resume && Number.isFinite(opts.resume.signalRegisteredAt) ? opts.resume.signalRegisteredAt : nowTs);
        // T268 疑似弱庄币：锁存买入成交信号 pointType 是否 suspected_weak_zhuang（写一次）
        this._factorAggregator.markEntryWeakZhuang(token.token,
          signal?.metadata?.pointType?.type === 'suspected_weak_zhuang');
        // T319 续二 买入前提确认：买入信号类型带 premise（注册表）→ 锁存「待确认」（sinceMs=成交虚拟时刻；
        // 首评 fire==成交同 tick）；不带 → 清（覆盖写=每个仓位各自一份）
        this._premiseArmAtFill(token.token, signal?.metadata?.pointType?.type || null, nowTs);
        // 纠正过错式买入：回补腿（buyPhase=repeat）成交 → 置 rebought（跨腿每票补一次去重）
        if (strategy.buyPhase === 'repeat') {
          this._factorAggregator.markRebought(token.token);
        }
        // T189 burst 承接冷盘 arm（t0=虚拟成交时刻；回测无自己链上 tick → own 空）
        // T189b：sbw 未确认 burst 不 arm（资格判定见门链段注释）
        if (this._burstCooldown && t189SbwBurst) {
          this._factorAggregator.armBurstCooldown(token.token, nowTs, []);
        } else if (this._burstCooldown) {
          this.logger.info(this._experimentId, 'BurstCooldown',
            `⏭️ sbw 未确认 burst → 不 arm 承接冷盘 | ${token.symbol}（买点门链 sbw=none/缺席）`);
        }
        if (this._burstCooldown && signalId) {
          this._bufferSignalUpdate(signalId, { metadata: { burstCooldownArm: { armed: t189SbwBurst } } });
        }

        this._bufferSignalUpdate(signalId, { executed: true, metadata: { execution_status: 'executed' } });
        this.metrics.executedSignals++;
        this.logger.info(this._experimentId, 'BuyEval',
          `✅ 买入成功(回放) | ${token.symbol} price=${latestPrice.toExponential(4)} amount=${buyAmt}${this._cardsEnabled ? `(${signal.cards ?? 1}卡)` : ''} 余额=${this.currentBalance.toFixed(4)}`);

        // 毕业事件先于买入的消费竞态补卖（虚拟引擎三挂点之一，盘古案 2026-09-28）：
        // graduation 事件消费时 status!=='bought' no-op，买入成功点查 FA graduated
        // 标记（或事件集合——事件先于首 tick 的边缘 noteGraduation 会 no-op）直接补
        // 毕业全清。回放串行直接 await（虚拟为 fire-and-forget，效果等价）
        if (faState?.graduated || this._graduatedTokens.has(token.token)) {
          if (!this._graduationSoldTokens.has(token.token)) {
            await this._emitGraduationSell(token, {
              token: token.token, tsMs: nowTs, fundsBnb: faState?.lastFundsBnb ?? null,
            });
          }
        }
        return { success: true };
      }

      this._bufferSignalUpdate(signalId, { executed: false, metadata: { execution_status: 'failed', tradeResult: result } });
      return { success: false, reason: result?.reason || result?.message || '交易执行失败' };
    } finally {
      if (this._perf) this._perf.fireEval += Date.now() - _evalPerfT0;
      this._buyingTokens.delete(tokenAddress);
      // pending fire 峰兜底清理（成功路径 setBuyState 已消费；失败/异常防残峰）
      this._factorAggregator.clearBuyFire(tokenAddress);
    }
  }

  // ==================== 卖路径（虚拟时钟版）====================

  /**
   * 引擎级止损双腿判定（与实时引擎 FourMemeWssTradingEngine._stopLossHit 逐字一致；
   * 配置 stopLoss 段启用；纯读 factors 不动状态）。返回命中描述或 null；price 先判
   * （两条同时命中时标注更深的那条，全清同效）。因子口径与策略腿同源：
   * profitPercent=相对 FA buyState 成本（%）/ realHoldDuration=物理持有秒
   * （2026-10-15 双口径：holdDuration 已改信号口径起算，回测两值恒等零影响）。
   * 时间腿 <=0 而非 <0。
   */
  _stopLossHit(factors) {
    if (!this._stopLossEnabled) return null;
    const profit = factors.profitPercent;
    const hold = factors.realHoldDuration;
    if (this._stopLossPricePct != null && Number.isFinite(profit) && profit <= this._stopLossPricePct) {
      return { kind: 'price', profitPercent: profit };
    }
    if (this._stopLossTimeSec != null && Number.isFinite(hold) && hold > this._stopLossTimeSec
        && Number.isFinite(profit) && profit <= 0) {
      return { kind: 'time', profitPercent: profit, holdDuration: hold };
    }
    return null;
  }

  /**
   * 止损卖出：构造等价 strategy 走 _emitSellSignal 全清链——signals/trades/卡账本
   * （cards='all'→全清 sellPct=1）/累亏记账副作用全复用（实时引擎同款，零新执行逻辑）。
   * 回测签名差异：多 nowTs（虚拟时钟，去抖/评估路径统一传法）。
   */
  async _emitStopLossSell(token, factors, hit, nowTs, tick) {
    const common = {
      action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
      priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
    };
    const strategy = hit.kind === 'price'
      ? { id: 'stopLossPrice', name: `止损-价格跌破成本线(${this._stopLossPricePct}%)`, ...common }
      : { id: 'stopLossTime', name: `止损-持有超时仍亏损(${Math.round(this._stopLossTimeSec / 60)}min)`, ...common };
    this.logger.info(this._experimentId, 'StopLoss',
      `${token.symbol || token.token.slice(0, 10)} 触发${strategy.name}(回放) | profitPercent=${hit.profitPercent?.toFixed(1)}%` +
      `${hit.kind === 'time' ? ` holdDuration=${(hit.holdDuration / 60).toFixed(1)}min` : ''}`);
    return this._emitSellSignal(token, strategy, factors, nowTs, tick);
  }

  /**
   * 持仓止损扫描（虚拟时钟版，实时 _scanHoldingsStopLoss 的回放等价）：主循环按
   * scanIntervalMs 虚拟节流调用，断流持仓在此兜底。只判止损双腿不跑策略腿
   * （P 腿断流「不评估」语义维持）。串行逐 token await（对齐实时，避免卖出风暴）。
   * 毕业兜底不在扫描嵌（虚拟版有）：回放的毕业事件消费指针自带重试语义等价覆盖。
   */
  async _scanHoldingsStopLoss(nowTs) {
    for (const holding of this._getAllHoldings()) {
      const tokenAddress = holding.tokenAddress;
      if (!tokenAddress) continue;
      const token = this._tokenPool.getToken(tokenAddress, 'bsc');
      if (!token || token.status !== 'bought') continue;
      if (this._sellingTokens.has(tokenAddress) || this._buyingTokens.has(tokenAddress)) continue;
      const factors = this._factorAggregator.buildFactorMap(tokenAddress, nowTs);
      if (!factors) continue;
      const hit = this._stopLossHit(factors);
      if (hit) {
        await this._emitStopLossSell(token, factors, hit, nowTs, null);
      }
    }
  }

  /**
   * T189 burst 承接冷盘扫描（虚拟时钟版，与实时引擎同判据；主循环 1s 节流驱动）：
   * per 持仓票回溯视图 → 状态机 → sell=bypass 全清 / release=解除。因子 asOf=
   * 检测时点 tickTs（与 stallClose 的检测点重锚同语义）。
   * ★0c748efd 误删本方法与 _emitBurstCooldownSell（主循环调用点与配置块仍在）——
   *   主包 burstCooldown:null 掩盖；任何带 burstCooldown 段的包首个节流 tick 即 TypeError。2026-12-04 补回
   */
  async _scanBurstCooldown(nowTs) {
    if (this._burstCooldown == null) return;
    for (const holding of this._getAllHoldings()) {
      const tokenAddress = holding.tokenAddress;
      if (!tokenAddress) continue;
      if (this._sellingTokens.has(tokenAddress) || this._buyingTokens.has(tokenAddress)) continue;
      const token = this._tokenPool.getToken(tokenAddress, 'bsc');
      if (!token || token.status !== 'bought') continue;
      const view = this._factorAggregator.getBurstCooldownView(tokenAddress, this._burstCooldown);
      if (!view) continue;
      const verdict = evaluateBurstCooldown(view, nowTs, this._burstCooldown);
      if (!verdict) continue;
      if (verdict.action === 'release') {
        this._factorAggregator.clearBurstCooldown(tokenAddress);
        continue;
      }
      const factors = this._factorAggregator.buildFactorMap(tokenAddress, nowTs);
      if (!factors) continue;
      await this._emitBurstCooldownSell(token, factors, verdict, nowTs);
    }
  }

  /** T189 卖出（回测版，stallClose 回放版同构：bypass 立即全清） */
  async _emitBurstCooldownSell(token, factors, verdict, nowTs) {
    const strategy = {
      id: 'burstCooldown',
      name: `burst承接冷盘(${verdict.batch === 'w1'
        ? `${this._burstCooldown.check1Sec}s承接${verdict.info.w1Bnb}<${this._burstCooldown.check1MinAbsorbBnb}B`
        : verdict.batch === 'w2-fast'
          ? `段内承接枯竭${this._burstCooldown.check2ConfirmSec}s`
          : `${this._burstCooldown.check2Sec}s承接${verdict.info.w2Bnb}<${this._burstCooldown.check2MinAbsorbBnb}B`})`,
      action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
      priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
      burstCooldownInfo: { ...verdict.info, reason: verdict.reason },
    };
    this.logger.info(this._experimentId, 'BurstCooldown',
      `${token.symbol || token.token.slice(0, 10)} 触发${strategy.name}(回放) | 波成员=${verdict.info.crewSize} 承接w1=${verdict.info.w1Bnb}B/w2=${verdict.info.w2Bnb}B | profitPercent=${factors.profitPercent?.toFixed(1)}%`);
    return this._emitSellSignal(token, strategy, factors, nowTs, null);
  }

  /** 确认帧补门的取数锚 = 虚拟时刻（与首次门层评估的 anchorMs: nowTs 同口径） */
  _premiseGateAnchorMs(nowMs) {
    return nowMs;
  }

  /**
   * T367：前提失效卖路径（无 tick 时限扫描路径调用）= 正常卖路径评估（虚拟时刻 nowMs，tick=null）——
   * 策略包因子卖腿 premiseFailExit（condition `entryPremiseFailed == 1`）经正常卖信号链路触发全清。
   */
  async _premiseEvaluateSellPath(token, factors, nowMs) {
    return this._evaluateSellPathAt(token, factors, nowMs);
  }

  /**
   * T333 首块买入钱包清仓硬出口（回测版；前提离场同族：bypass 立即全清，不走卖确认窗 / 卖出过滤门）。
   */
  async _emitFirstBlockExitSell(token, factors, nowTs, hit = null) {
    const strategy = this._firstBlockExitStrategy(token.token, hit);
    const h = hit || this._factorAggregator.getFirstBlockBuyerExit(token.token);
    this.logger.info(this._experimentId, 'FirstBlockExit',
      `${token.symbol || token.token.slice(0, 10)} 触发${strategy.name}(回放) | 钱包=${h ? String(h.wallet).slice(0, 10) : '?'} | profitPercent=${factors.profitPercent?.toFixed(1)}%`);
    return this._emitSellSignal(token, strategy, factors, nowTs, null);
  }

  /**
   * T347 做市币成交后无新买盘硬出口（回测版；前提离场 / T333 同族：bypass 立即全清，不走卖确认窗 /
   * 卖出过滤门）。
   */
  async _emitNoBuyExitSell(token, factors, nowTs, hit = null) {
    const strategy = this._noBuyExitStrategy(token.token, hit);
    this.logger.info(this._experimentId, 'NoBuyExit',
      `${token.symbol || token.token.slice(0, 10)} 触发${strategy.name}(回放) | profitPercent=${factors.profitPercent?.toFixed(1)}%`);
    return this._emitSellSignal(token, strategy, factors, nowTs, null);
  }

  /**
   * T379 早期做市单块砸盘无承接硬出口（回测版；T333 / T347 同族：bypass 立即全清，不走卖确认窗 / 卖出过滤门）。
   */
  async _emitSlamNoCoverExitSell(token, factors, nowTs, hit = null) {
    const h = hit || this._factorAggregator.getSlamNoCoverExit(token.token, nowTs);
    const strategy = this._slamNoCoverExitStrategy(token.token, h);
    this.logger.info(this._experimentId, 'SlamNoCoverExit',
      `${token.symbol || token.token.slice(0, 10)} 触发${strategy.name}(回放) | profitPercent=${factors.profitPercent?.toFixed(1)}%`);
    return this._emitSellSignal(token, strategy, factors, nowTs, null);
  }

  /**
   * post-fill wash exit（回测版；slamNoCover 同族：bypass 立即全清，不走卖确认窗 / 卖出过滤门）。
   */
  async _emitPostFillWashExitSell(token, factors, nowTs, hit = null) {
    const strategy = this._postFillWashExitStrategy(token.token, hit);
    this.logger.info(this._experimentId, 'PostFillWashExit',
      `${token.symbol || token.token.slice(0, 10)} 触发${strategy.name}(回放) | profitPercent=${factors.profitPercent?.toFixed(1)}%`);
    return this._emitSellSignal(token, strategy, factors, nowTs, null);
  }

  /**
   * post-fill rt wave exit（回测版；postFillWashExit 同族：bypass 立即全清，不走卖确认窗 / 卖出过滤门）。
   */
  async _emitPostFillRtWaveExitSell(token, factors, nowTs, hit = null) {
    const strategy = this._postFillRtWaveExitStrategy(token.token, hit);
    this.logger.info(this._experimentId, 'PostFillRtWaveExit',
      `${token.symbol || token.token.slice(0, 10)} 触发${strategy.name}(回放) | profitPercent=${factors.profitPercent?.toFixed(1)}%`);
    return this._emitSellSignal(token, strategy, factors, nowTs, null);
  }

  /**
   * T233 stall 断流卖腿驱动（回测，虚拟时钟）：主循环 1s 节流调用。与实时同款——
   * 预扫门（lastTickAt 全量口径）后 buildFactorMap(tickTs) → _evaluateSellPathAt
   * 走卖腿→filter→bypass 全链。评估全部卖腿（与 live 对齐，补既有 parity 缺口）。
   * asOf 语义：nowTs=虚拟时钟扫描时刻（断流期价格键冻结，与旧机制检测点同价；
   * 时间键快照差 sub-静默窗，见 T233 方案论证）。
   */
  async _scanStalledSellLegs(tickTs) {
    if (!this._stalledSellLegScanEnabled) return;
    const preScanMs = this._stalledScanAfterSec * 1000;
    for (const holding of this._getAllHoldings()) {
      const tokenAddress = holding.tokenAddress;
      if (!tokenAddress) continue;
      if (this._sellingTokens.has(tokenAddress) || this._buyingTokens.has(tokenAddress)) continue;
      const token = this._tokenPool.getToken(tokenAddress, 'bsc');
      if (!token || token.status !== 'bought') continue;
      const st = this._factorAggregator.getTokenState(tokenAddress);
      // 廉价预扫门：足额水位优先（lastSubstantialTickAt——与旧 stallClose 同判据，
      // 尘埃 tick 不算流动性证据；BIBI 案全量 lastTickAt 被尘埃喂饱致驱动饿死）；
      // 足额水位 null（阈值关）回落 lastTickAt
      const waterAt = st ? (st.lastSubstantialTickAt ?? st.lastTickAt) : null;
      if (waterAt == null) continue;
      if (tickTs - waterAt <= preScanMs) continue;
      const factors = this._factorAggregator.buildFactorMap(tokenAddress, tickTs);
      if (!factors) continue;
      await this._evaluateSellPathAt(token, factors, tickTs);
    }
  }

  /**
   * FA prune 保护集（P17 虚拟时钟 prune 配套）：state 被 prune 的 token 在后续
   * buildFactorMap 会拿 null——凡「回放中仍可能对该 token 取因子」的形状必须保护。
   *
   * 构成（FA 内部另有 `_positions.size > 0` 自查，与引擎侧互补）：
   * 1. 全部账面持仓（_getAllHoldings，与 live prune 保护集同源同 API）——止损扫描/
   *    毕业卖/卖腿评估都是持仓票全量 buildFactorMap；
   * 2. 买入/卖出执行中（_buyingTokens/_sellingTokens）——执行链 await 完成后仍要
   *    走卖腿/止损路径（fire 评估链的 buildFactorMap 在虚拟时刻 dequeue 点附近，
   *    30min 窗内不受 prune 影响，此两项是执行期防御）；
   * 3. 未消费 graduation 事件涉及 token（_gradEvtIdx 起）——毕业卖
   *    buildFactorMap(evt.tsMs) 在事件消费点调用。对「未持仓票」事件消费仅推进
   *    指针不取因子（正确性上与持仓保护重叠），此项是防御性冗余：毕业卖出失败
   *    不推进指针跨 tick 重试期间票恒为持仓（被 1 覆盖），保留是为防未来消费路径
   *    改动引入的 state 依赖（成本=每 5min 一次 O(未消费事件数) 收集）。
   *
   * 复流重锚（2026-10-13 pr1 分叉根因修复）：死票 prune 后复流首 tick，主循环
   * 首见注册段按源实验 meta 权威锚重新 registerToken（见 _runMainLoop）——防
   * processTick 自动建 state 的锚=复流 tick 时刻导致 age 归零回进买窗（卡骆驰
   * 0x2d145db9 案：46min 断流复流出 +121 信号 + 止损扫描网格相位漂移 7 笔卖出
   * 时刻差 2-21s）。live 复流票由 token_create 事件带锚注册，无此问题。
   */
  _buildFaPruneProtectedSet() {
    const held = new Set(this._getAllHoldings().map(h => h.tokenAddress?.toLowerCase()));
    for (const addr of this._buyingTokens) held.add(addr.toLowerCase());
    for (const addr of this._sellingTokens) held.add(addr.toLowerCase());
    for (let i = this._gradEvtIdx; i < this._graduationEvents.length; i++) {
      held.add(String(this._graduationEvents[i].token).toLowerCase());
    }
    return held;
  }

  /**
   * 卖腿评估（pumpfun 回迁批 2，与实时引擎同构）：每 tick 实时评估不去抖，
   * hit 后分流——旁路腿（bypassDebounce:true）→ 立即卖；确认窗腿 →
   * SellConfirmDebouncer touch（首真起计不重置）；条件 false → clear。
   * T109（2026-11-03）：tick 去重（回测 tick=snake_case，debouncer tickIdentity 双命名支持）。
   * T263（2026-11-29）：去抖配置=策略包卖腿的一部分（腿级显式二选一，引擎级缺省已退役），
   * 分流与 touch 三键同出 resolveSellLegDebounce（与实时 _evaluateSellPath 同构）
   */
  async _evaluateSellPath(token, factors, tick) {
    // T233：nowTs 参数化——断流驱动（_scanStalledSellLegs）在无 tick 的虚拟时刻
    // 评估时走 _evaluateSellPathAt(token, factors, tickTs)，per-tick 路径委托本处
    return this._evaluateSellPathAt(token, factors, tick.timestamp, tick);
  }

  /** 卖腿评估核心（nowTs=虚拟时钟时刻；tick 路径=当前 tick 时刻，断流驱动=扫描时刻
   *  → tick=null：去抖 touch 不计证据/emit 透传 null 与 live 扫描路径同构） */
  async _evaluateSellPathAt(token, factors, nowTs, tick = null) {
    const tokenAddress = token.token;
    if (token.status !== 'bought') return { success: false, reason: '非持有状态' };
    if (this._sellingTokens.has(tokenAddress)) return { success: false, reason: '卖出执行中' };

    const strategy = this._strategyEngine.evaluate(factors, tokenAddress, nowTs, token, 'sell');
    if (!strategy) {
      this._sellConfirmDebouncer.clear(tokenAddress); // 条件 false（趋势恢复）→ 取消 pending
      return { success: false, reason: '无触发卖出策略' };
    }

    // T157/T157b 因子卖出过滤门（全腿）：拦截 → 视同腿未触发（与原条件串释放臂
    // 假=evaluate 不返回该腿 bit 对齐：清 pending、放行后重新首真起算）
    const fsf = this._factorSellFilterEvaluate(token, strategy, factors, nowTs);
    if (fsf.blocked) {
      this._sellConfirmDebouncer.clear(tokenAddress);
      // T265：被拦=一次已发出的卖信号——按腿冷却起算（虚拟时钟；冷却中低优先级腿可顶上）
      this._startSellLegCooldown(token, strategy, nowTs);
      return { success: false, reason: `因子卖出过滤拦截（${fsf.rule}）` };
    }

    // T263 分流（腿级显式配置，无引擎级缺省——配置非法即 throw，不兜底）：
    // 旁路腿 → 立即卖；确认窗腿 → 进确认去抖（三键首真固化）
    // T265 续二：腿带按类型覆盖（sellDebounce.byType）时按本信号卖出点位类型取确认窗三键（与实时同构）
    const sd = resolveSellLegDebounce(strategy, this._sellDebounceTypeKey(factors, fsf, strategy));
    if (sd.immediate) {
      this._sellConfirmDebouncer.clear(tokenAddress);
      // SPT/SG1：门层留痕随卖信号落库（fsf.gateLayer 缺席=卖出过滤未启用=不留）；
      // 尾参=去抖留痕（立即卖）
      return this._emitSellSignal(token, strategy, factors, nowTs, tick, fsf, sellDebounceBypassTrace());
    }

    this._sellConfirmDebouncer.touch(tokenAddress, tick, sd.typeKey ? { ...sd.params, typeKey: sd.typeKey } : sd.params);
    return { success: false, reason: '卖出确认去抖中' };
  }

  /**
   * 卖腿被卖出过滤门拦截后的冷却起算（T265，与实时引擎 _startSellLegCooldown 同构）：
   * 被拦 = 一次已发出的卖信号——带 cooldownSec 的腿写 lastExecuted（不计 count），
   * evaluate 在冷却内跳过该腿（低优先级腿可顶上），期满重试。nowTs 必须是传给 evaluate
   * 的同一个虚拟时刻（冷却比较 timestamp − lastExecuted 用同一时钟）
   */
  _startSellLegCooldown(token, strategy, nowTs) {
    if (!strategy || strategy.cooldownSec == null) return;
    this._tokenPool.touchStrategyCooldown(token.token, token.chain, strategy.id, nowTs);
  }

  /** 卖出去抖 fire：fireTs 虚拟时刻重读因子重评（窗口内可能已恢复/sold）；
   * info=fire entry 快照（实际冻结时长/证据数/是否到上限强制）→ 随卖信号留痕 */
  _onSellDebounceFire(tokenAddress, tick, fireTs, info = null) {
    const factors = this._factorAggregator.buildFactorMap(tokenAddress, fireTs);
    if (!factors) return;
    const token = this._tokenPool.getToken(tokenAddress, 'bsc');
    if (!token || token.status !== 'bought') return;
    if (this._buyingTokens.has(tokenAddress)) return; // 与卖腿路由门同口径

    const p = this._reconfirmAndSell(token, factors, fireTs, info)
      .catch(e => this.logger.error(this._experimentId, 'SellEval',
        `${token.symbol || tokenAddress.slice(0, 10)} 回放卖出去抖 fire 异常: ${e.message}`));
    this._inflightEvals.add(p);
    p.finally(() => this._inflightEvals.delete(p));
  }

  /** fire 重评：条件仍真才卖（恢复→不卖，等下次触发重新起算） */
  async _reconfirmAndSell(token, factors, nowTs, fireInfo = null) {
    const tokenAddress = token.token;
    if (this._sellingTokens.has(tokenAddress)) return { success: false, reason: '卖出执行中' };

    const strategy = this._strategyEngine.evaluate(factors, tokenAddress, nowTs, token, 'sell');
    if (!strategy) return { success: false, reason: '条件恢复，不卖' };

    // T157/T157b 因子卖出过滤门（fire 重评点，与首评同口径：原条件串释放臂参与重评）
    const fsf = this._factorSellFilterEvaluate(token, strategy, factors, nowTs);
    if (fsf.blocked) {
      // T265：fire 重评被拦与首评被拦同款——按腿冷却起算
      this._startSellLegCooldown(token, strategy, nowTs);
      return { success: false, reason: `因子卖出过滤拦截（${fsf.rule}）` };
    }

    // 确认窗留痕（entry 快照 × fire 虚拟时刻；直接调用方不带 info=不留段）
    const trace = fireInfo ? sellDebounceFireTrace(fireInfo, nowTs) : null;
    return this._emitSellSignal(token, strategy, factors, nowTs, null, fsf, trace);
  }

  /**
   * 构造卖出信号并执行（立即卖 / 去抖 fire 共用；从原 _evaluateSellPath 抽取）。
   * 成功后：累亏闩锁记账（盈亏同记）+ lockTokenAfterSell 止损闩锁置位。
   * @param {Object|null} tick - 触发 tick（去抖 fire 路径为 null）
   * @param {Object|null} [sellGate] - 卖出过滤门层产物（_factorSellFilterEvaluate 返回值：
   *   带 pointType / gateLayer 时落 metadata.sellPointType / sellGateLayer——SPT/SG1 判断层
   *   类型 + 五门恒算门行；显式白名单透传）。硬出口（引擎级止损/毕业卖/强平）不传=不过门、
   *   不留段；卖出过滤未启用的实验 gateLayer 缺席同样不留（与实时引擎同构）
   * @param {Object|null} [debounce] - 去抖留痕（T263：策略卖腿必有——旁路 {mode:'bypass'} /
   *   确认窗 {mode:'window',…实际冻结时长与证据数}；显式白名单落 metadata.sellDebounce。
   *   硬出口不传=不留段
   */
  async _emitSellSignal(token, strategy, factors, nowTs, tick, sellGate = null, debounce = null) {
    const tokenAddress = token.token;
    if (this._sellingTokens.has(tokenAddress)) return { success: false, reason: '卖出执行中' };

    this._sellingTokens.add(tokenAddress);
    try {
      this.logger.info(this._experimentId, 'SellEval',
        `${token.symbol} 触发卖出策略(回放): ${strategy.name}${tick ? '' : '（去抖确认后）'} | ` +
        `profitPercent=${factors.profitPercent?.toFixed(1)}%`);

      const latestPrice = factors.currentPrice || 0;
      if (!(latestPrice > 0)) {
        return { success: false, reason: '无有效价格' };
      }

      const { buildFactorValuesForTimeSeries } = require('../core/FactorBuilder');
      const holding = this._getHolding(tokenAddress);
      const buyPrice = holding?.averagePurchasePrice || token.buyPrice || null;

      // 卡牌 sizing（与实时引擎同构）：soldN = 'all'→全清 / min(cards, 余卡) 钳制；
      // soldN>=tokenCards 时 sellPct 恒精确 1（IEEE T/T）→ Decimal.mul(1) 精确直通，
      // PM remainingAmount.eq(0) 删仓判据成立（E5d 僵尸仓教训）。sellPercentage 已
      // 退役（2026-10-24）：sizing 唯一表达=cards；腿无 cards/机制关/无卡 → 全清
      // （机制关闭/腿未配卡/无卡均不拦截）。cardTrade.after 为信号构造时点算好的
      // 绝对值，随 trade metadata 落库（_executeSell 成功分支写回 Map）
      let cardTrade = null;
      let sellPct = 1;
      if (this._cardsEnabled && strategy.cards != null) {
        const tokenCards = this._tokenCards.get(tokenAddress) || 0;
        if (tokenCards > 0) {
          const soldN = strategy.cards === 'all' ? tokenCards : Math.min(strategy.cards, tokenCards);
          sellPct = soldN >= tokenCards ? 1 : soldN / tokenCards;
          cardTrade = { cards: soldN, before: tokenCards, after: tokenCards - soldN };
        }
      }

      const signal = {
        action: 'sell',
        symbol: token.symbol,
        tokenAddress: token.token,
        chain: token.chain || 'bsc',
        price: latestPrice,
        confidence: 80,
        reason: strategy.name,
        strategyId: strategy.id,
        strategyName: strategy.name,
        buyPrice,
        profitPercent: buyPrice && latestPrice ? ((latestPrice - buyPrice) / buyPrice * 100) : null,
        holdDuration: token.buyTime ? ((nowTs - token.buyTime) / 1000) : null,
        sellPercentage: sellPct, // E5：本腿卖出比例（执行时点余仓；卡牌模式=卡数比例）
        cardTrade,
        factors: { trendFactors: buildFactorValuesForTimeSeries(factors) },
        timestamp: new Date(nowTs),
      };

      let signalId = null;
      try {
        const { TradeSignal } = require('../entities');
        const tradeSignal = new TradeSignal({
          experimentId: this._experimentId,
          tokenAddress: signal.tokenAddress,
          tokenSymbol: signal.symbol,
          signalType: 'SELL',
          action: 'sell',
          confidence: signal.confidence,
          reason: signal.reason,
          chain: signal.chain,
          metadata: {
            price: signal.price,
            strategyId: signal.strategyId,
            strategyName: signal.strategyName,
            buyPrice: signal.buyPrice,
            profitPercent: signal.profitPercent,
            holdDuration: signal.holdDuration,
            ...signal.factors,
            // T170b stallClose 断流上下文（显式白名单透传——signals 页「断流: Ns·档位」）；
            // T233 stall 签名腿：从触发时刻因子快照重建同形状上下文（前端零改动）
            ...(isStallSellLeg(strategy) ? { stallClose: stallTriggerContext(factors, strategy) } : {}),
            // SPT/SG1 卖出过滤门层留痕（显式白名单透传——与实时引擎 signal.metadata 同键）：
            // 判断层「卖出点位类型」+ 五门恒算门行；sellGate.gateLayer 缺席（硬出口 / 卖出
            // 过滤未启用）不留
            ...(sellGate && sellGate.gateLayer
              ? { sellPointType: sellGate.pointType, sellGateLayer: sellGate.gateLayer }
              : {}),
            // T263 去抖留痕（显式白名单透传——与实时引擎 signal.metadata 同键）：策略卖腿必有
            // （旁路/确认窗实际冻结时长与证据数）；硬出口不传=不留
            ...(debounce ? { sellDebounce: debounce } : {}),
          },
          createdAt: signal.timestamp,
        });
        signalId = tradeSignal.id;
        if (this._writeBufferEnabled && this._writeBuffer) {
          this._writeBuffer.addSignalInsert(tradeSignal.toDatabaseFormat());
        } else {
          await tradeSignal.save();
        }
        this.metrics.totalSignals++;
      } catch (saveError) {
        this.logger.error(this._experimentId, 'SellEval', `信号保存失败 | ${token.symbol} ${saveError.message}`);
        return { success: false, reason: `信号保存失败: ${saveError.message}` };
      }

      const metadata = { signalId, loopCount: this._loopCount, timestamp: signal.timestamp.toISOString() };
      const result = await this._executeSell(signal, signalId, metadata, nowTs);

      if (result && result.success) {
        // 虚拟时钟：冷却判据（lastExecuted）必须记回放时点
        this._tokenPool.recordStrategyExecution(token.token, token.chain, strategy.id, nowTs);
        this._sellConfirmDebouncer.clear(tokenAddress);
        // T367 前提失效因子卖腿离场 = 这一轮不算数：撤回本轮「已完成交易对」并复位入场锚
        //（T319 续二 续语义保留；原硬出口钩子移到普通卖腿成功分支）
        if (EP.isPremiseFailLeg(strategy)) this._revertPremiseRound(token, nowTs);

        // 纠正过错式买入（2026-12-02）：锁存最近一次策略卖出腿 kind（覆盖写）+ 卖出时刻
        // （secSinceLastExit 现算原料）——与实时引擎同款；回测用虚拟时钟 nowTs
        const _exitKind = classifyExitKind(strategy);
        this._factorAggregator.markLastExitKind(tokenAddress, _exitKind, nowTs);
        // T296 续三（2026-12-03）：断流卖出时锁存弱庄无承接通过门命中（weak_zhuang hit）
        // ——断流回补腿据此排除「卖出时确认弱庄无承接」的票。
        if (_exitKind === 'stall') {
          const _wzHit = !!(sellGate && sellGate.gateLayer && Array.isArray(sellGate.gateLayer.rows)
            && sellGate.gateLayer.rows.some((r) => r.id === 'weak_zhuang' && r.hit === true));
          this._factorAggregator.markLastExitWeakZhuang(tokenAddress, _wzHit);
        }

        // 累亏闩锁记账：卖出成交 → 该 token 已平仓轮 profitPercent 累计（盈亏同记）。
        // signal.profitPercent 缺失时从 token.buyPrice 现算（双缺失才跳过记账）；
        // E5 部分卖按腿折算（本腿只动了 sellPercentage 比例的仓位）
        let _pct = Number(signal.profitPercent);
        if (!Number.isFinite(_pct) && latestPrice > 0 && token.buyPrice > 0) {
          _pct = (latestPrice - token.buyPrice) / token.buyPrice * 100;
        }
        if (Number.isFinite(_pct)) {
          _pct = _pct * (signal.sellPercentage ?? 1);
          const _cum = (this._cumLossTotals.get(tokenAddress) || 0) + _pct;
          this._cumLossTotals.set(tokenAddress, _cum);
          if (this._cumLossLockPct != null && _cum <= this._cumLossLockPct) {
            this.logger.info(this._experimentId, 'cumLossLock',
              `[cumLossLock] ${token.symbol} 累计盈亏 ${_cum.toFixed(1)}% ≤ ${this._cumLossLockPct}%，该 token 禁买`);
          }
        }

        // 止损闩锁：lockTokenAfterSell 卖腿成交 → 该 token 永久禁买
        if (strategy.lockTokenAfterSell) {
          this._tokenLocks.add(tokenAddress);
          this.logger.info(this._experimentId, 'stopLossLock',
            `[stopLossLock] ${token.symbol} 止损腿[${strategy.id}]成交，该 token 禁买`);
        }

        this._bufferSignalUpdate(signalId, { executed: true, metadata: { execution_status: 'executed' } });
        this.metrics.executedSignals++;
        return { success: true };
      }
      this._bufferSignalUpdate(signalId, { executed: false, metadata: { execution_status: 'failed', tradeResult: result } });
      return { success: false, reason: result?.reason || result?.message || '卖出执行失败' };
    } finally {
      this._sellingTokens.delete(tokenAddress);
    }
  }

  // ==================== 交易执行（历史时间戳落库）====================

  async _executeBuy(signal, signalId = null, metadata = {}, timestamp = null) {
    try {
      const amountInBNB = this._calculateBuyAmount(signal);
      if (amountInBNB <= 0) {
        return { success: false, reason: '余额不足或计算金额为0' };
      }

      // 卡账本（迁自 rich-js）：机制启用时所有买入都是卡牌计价（本腿 cards ?? 1 张）。
      // after 为成交时点绝对值，先写进 trade metadata（重放/诊断），成功才落 Map
      let cardTrade = null;
      if (this._cardsEnabled) {
        const cardsN = signal.cards != null ? signal.cards : 1;
        const before = this._tokenCards.get(signal.tokenAddress) || 0;
        cardTrade = { cards: cardsN, before, after: before + cardsN };
      }

      const price = signal.price || 0;
      const tokenAmount = price > 0 ? new Decimal(amountInBNB).div(price).toNumber() : 0;

      // metadata.timestamp 驱动 Trade.createdAt（历史时间）；executedAt 为回测运行时刻
      const _ptQuota = this._pointTypeCardQuotaFor(signal);
      const result = await this.executeTrade({
        tokenAddress: signal.tokenAddress,
        symbol: signal.symbol,
        direction: 'buy',
        amount: tokenAmount,
        price,
        signalId,
        metadata: {
          ...metadata,
          timestamp: timestamp !== null ? new Date(timestamp).toISOString() : undefined,
          ...(_ptQuota.configured ? { pointTypeCardQuota: { type: _ptQuota.type, ratio: _ptQuota.ratio, legCards: signal.cards != null ? signal.cards : 1 } } : {}),
          ...(cardTrade ? { cardTrade } : {}),
        },
      });

      this.metrics.totalTrades++;
      if (result && result.success) {
        this.metrics.successfulTrades++;
        if (cardTrade) {
          this._tokenCards.set(signal.tokenAddress, cardTrade.after);
        }
        // E5 轮账本开轮：买入成功登记成本（记账货币 USD；回测 tradeAmount 即此口径）
        this._roundLedger.set(signal.tokenAddress, {
          buyUsd: amountInBNB,
          sellUsdGross: 0,
          buyTime: timestamp !== null ? timestamp : Date.now(),
          legCount: 0,
        });
      } else {
        this.metrics.failedTrades++;
        this.logger.error(this._experimentId, '_executeBuy',
          `买入失败(回放) | ${signal.symbol} reason=${result?.reason || result?.message || '未知'}`);
      }
      return result || { success: false, reason: 'executeTrade 返回空值' };
    } catch (error) {
      this.metrics.totalTrades++;
      this.metrics.failedTrades++;
      this.logger.error(this._experimentId, '_executeBuy', `异常(回放) | ${error.message}`);
      return { success: false, reason: error.message };
    }
  }

  async _executeSell(signal, signalId = null, metadata = {}, timestamp = null) {
    try {
      const holding = this._getHolding(signal.tokenAddress);
      if (!holding || holding.amount <= 0) {
        return { success: false, reason: '无持仓' };
      }
      const sellPct = (typeof signal.sellPercentage === 'number'
        && signal.sellPercentage > 0 && signal.sellPercentage <= 1) ? signal.sellPercentage : 1;
      // P-3 快照（与实时引擎同构）：PM 部分卖原地改写 holding.amount，成交后此引用即余量
      const qtyBefore = Number(holding.amount);

      // E5d 修复（精度）：amountToSell 保持 Decimal 精确值，不经 Number 往返——
      // 部分卖后 PM 余仓是 20 位精度 Decimal，Number 化可能向上失真，全清腿（sellPct=1）
      // 会以「Insufficient token balance」被 PM 拒绝（E5d BRX1600 实测：P2 每 tick 重触发
      // 40+ 次全失败、强平腿静默跳过、6140 token 成僵尸仓）。executeTrade/PM 均接受
      // Decimal 实例，currentAmount.lt(tradeAmount) 精确相等不再误抛。
      const amountToSell = new Decimal(holding.amount).mul(sellPct);
      const price = signal.price || 0;

      const result = await this.executeTrade({
        tokenAddress: signal.tokenAddress,
        symbol: signal.symbol,
        direction: 'sell',
        amount: amountToSell,
        price,
        signalId,
        metadata: {
          ...metadata,
          timestamp: timestamp !== null ? new Date(timestamp).toISOString() : undefined,
          buyPrice: signal.buyPrice,
          profitPercent: signal.profitPercent,
          holdDuration: signal.holdDuration,
          sellPercentage: sellPct,
          ...(signal.cardTrade ? { cardTrade: signal.cardTrade } : {}),
        },
      });

      this.metrics.totalTrades++;
      if (result && result.success) {
        this.metrics.successfulTrades++;
        const qtySold = amountToSell; // 虚拟成交=请求数量（Decimal，腿所得精确累计）
        const legProceedsUsd = price > 0 ? new Decimal(qtySold).mul(price).toNumber() : 0;

        // 全清判定用 PM 余仓（部分卖保持 bought，卖腿继续评估、FA 锚不清——硬底分母保住）
        const fullyClosed = (Number(this._getHolding(signal.tokenAddress)?.amount ?? 0) <= 0);

        // 卡账本写回（迁自 rich-js）：成交才扣卡（失败腿不烧卡）。配卡腿写 after 绝对值
        //（0 → 删卡）；不带 cardTrade 的腿在全清时也删卡（强平腿/sellPct=1 腿走此处，
        // 仓位清零卡随清，防重买后卡数虚高）；部分比例卖不动卡数（比例/卡数两套口径并行）
        if (signal.cardTrade) {
          if (signal.cardTrade.after > 0) {
            this._tokenCards.set(signal.tokenAddress, signal.cardTrade.after);
          } else {
            this._tokenCards.delete(signal.tokenAddress);
          }
        } else if (fullyClosed) {
          this._tokenCards.delete(signal.tokenAddress);
        }

        // E5 轮账本：每卖腿累计所得；全清时一次记整轮 pnl=Σ卖-买（含回放结束强平腿）
        const ledger = this._roundLedger.get(signal.tokenAddress)
          || { buyUsd: 0, sellUsdGross: 0, buyTime: Date.now(), legCount: 0 };
        ledger.sellUsdGross = new Decimal(ledger.sellUsdGross).plus(legProceedsUsd).toNumber();
        ledger.legCount = (ledger.legCount || 0) + 1;

        const token = this._tokenPool.getToken(signal.tokenAddress, signal.chain || 'bsc');
        if (fullyClosed) {
          if (token && token.buyTime) {
            const sellTime = timestamp !== null ? timestamp : Date.now();
            const returnRate = ledger.buyUsd > 0
              ? (ledger.sellUsdGross - ledger.buyUsd) / ledger.buyUsd * 100 : 0;
            this._tokenPool.addCompletedPair(signal.tokenAddress, signal.chain, {
              buyTime: token.buyTime,
              sellTime,
              returnRate,
              pnl: new Decimal(ledger.sellUsdGross).minus(ledger.buyUsd).toNumber(),
            });
            this.logger.info(this._experimentId, '_executeSell',
              `已完成交易对(回放，全清 ${ledger.legCount} 腿归并) | ${signal.symbol} returnRate=${returnRate.toFixed(2)}%`);
          }
          this._roundLedger.delete(signal.tokenAddress);

          this._tokenPool.markAsSold(signal.tokenAddress, signal.chain);
          // P1-3：状态更新走 buffer（flush 末段按入队序重放）；buffer 关时保留直写
          if (this._writeBufferEnabled && this._writeBuffer) {
            this._writeBuffer.addTokenStatusUpdate({
              experimentId: this._experimentId, tokenAddress: signal.tokenAddress, status: 'sold',
            });
          } else {
            await this.dataService.updateTokenStatus(this._experimentId, signal.tokenAddress, 'sold');
          }
          this._factorAggregator.clearBuyState(signal.tokenAddress, 'default');
        } else {
          this._roundLedger.set(signal.tokenAddress, ledger);
          this.logger.info(this._experimentId, '_executeSell',
            `部分卖出(回放) ${(sellPct * 100).toFixed(0)}% | ${signal.symbol} 腿所得=${legProceedsUsd.toFixed(6)} 余仓=${Number(this._getHolding(signal.tokenAddress)?.amount ?? 0).toFixed(4)}${signal.cardTrade ? ` 余卡=${signal.cardTrade.after}` : ''}`);
        }
      } else {
        this.metrics.failedTrades++;
        // E5d 修复（可观测）：卖出失败原为静默（BRX1600 强平腿跳过即由此漏诊）
        this.logger.error(this._experimentId, '_executeSell',
          `卖出失败(回放) | ${signal.symbol} reason=${result?.reason || result?.message || '未知'}`);
      }
      return result;
    } catch (error) {
      this.metrics.totalTrades++;
      this.metrics.failedTrades++;
      this.logger.error(this._experimentId, '_executeSell', `异常(回放) | ${signal.symbol} ${error.message}`);
      return { success: false, reason: error.message };
    }
  }

  _calculateBuyAmount(signal) {
    // 卡牌模式（迁自 rich-js）：金额 = perCardBNB × 本腿张数（cards ?? 1）；
    // 现金不足返 0=买失败，不降张（rich-js 原味语义）
    // 2026-12-20：pointType 卡牌额度（config.pointTypes.cardQuota）只缩放买入金额；
    // ratio=1/未配置走原表达式（存量回测逐位不变）
    const quota = this._pointTypeCardQuotaFor(signal);
    if (this._cardsEnabled) {
      const cards = signal.cards != null ? signal.cards : 1;
      const amt = quota.ratio === 1
        ? new Decimal(this._perCardBNB).mul(cards).toNumber()
        : new Decimal(this._perCardBNB).mul(cards).mul(quota.ratio).toNumber();
      return this.currentBalance >= amt ? amt : 0;
    }
    if (quota.ratio !== 1) {
      const amt = new Decimal(this._tradeAmount).mul(quota.ratio).toNumber();
      return this.currentBalance >= amt ? amt : 0;
    }
    if (this.currentBalance < this._tradeAmount) {
      return 0;
    }
    return this._tradeAmount;
  }

  /** 当前可用余额 */
  get currentBalance() {
    try {
      const portfolio = this._portfolioManager?.getPortfolio(this._portfolioId);
      if (portfolio) {
        const cashBalance = portfolio.cashBalance;
        return typeof cashBalance === 'number' ? cashBalance : cashBalance?.toNumber?.() ?? this.initialBalance;
      }
    } catch {}
    return this.initialBalance;
  }

  // ==================== 回放收尾 ====================

  /**
   * 回放结束强平所有持仓（沿用旧回测语义）：按 FA 最后价全额卖出，
   * 信号/交易落库（时间=最后一笔 tick），保证组合终值可核算。
   */
  async _forceSellAllRemaining() {
    const holdings = this._getAllHoldings();
    if (!holdings || holdings.length === 0) return;

    const lastTs = this._ticks[this._ticks.length - 1]?.timestamp || Date.now();
    this.logger.info(this._experimentId, 'BacktestEngine', `回放结束，强平 ${holdings.length} 个持仓`);

    const { buildFactorValuesForTimeSeries } = require('../core/FactorBuilder');
    for (const holding of holdings) {
      const tokenAddress = holding.tokenAddress;
      const token = this._tokenPool.getToken(tokenAddress, 'bsc');
      const factors = this._factorAggregator.buildFactorMap(tokenAddress, lastTs);
      const price = factors?.currentPrice || 0;
      if (!(price > 0)) {
        this.logger.warn(this._experimentId, 'BacktestEngine',
          `强平跳过（无价格）| ${token?.symbol || tokenAddress}`);
        continue;
      }

      const buyPrice = holding.averagePurchasePrice || token?.buyPrice || null;
      const signal = {
        action: 'sell',
        // tokenPool 的 symbol 来自 wss_events payload（权威）；holding.tokenSymbol 是
        // PM getTokenSymbol 的降级值（targetTokens 未配置时恒为地址前 8 位+'...'）
        symbol: token?.symbol || holding.tokenSymbol || '',
        tokenAddress,
        chain: 'bsc',
        price,
        confidence: 80,
        reason: '回放结束强平',
        strategyId: 'force_sell',
        strategyName: '回放结束强平',
        buyPrice,
        profitPercent: buyPrice && price ? ((price - buyPrice) / buyPrice * 100) : null,
        holdDuration: token?.buyTime ? ((lastTs - token.buyTime) / 1000) : null,
        sellPercentage: 1, // E5：强平腿=余仓全清（冻结估值口径，analyze 分列）
        factors: factors ? { trendFactors: buildFactorValuesForTimeSeries(factors) } : {},
        timestamp: new Date(lastTs),
      };

      let signalId = null;
      try {
        const { TradeSignal } = require('../entities');
        const tradeSignal = new TradeSignal({
          experimentId: this._experimentId,
          tokenAddress,
          tokenSymbol: signal.symbol,
          signalType: 'SELL',
          action: 'sell',
          confidence: 80,
          reason: signal.reason,
          chain: 'bsc',
          metadata: { price, reason: signal.reason, strategyId: signal.strategyId, strategyName: signal.strategyName, ...signal.factors },
          createdAt: signal.timestamp,
        });
        signalId = tradeSignal.id;
        if (this._writeBufferEnabled && this._writeBuffer) {
          this._writeBuffer.addSignalInsert(tradeSignal.toDatabaseFormat());
        } else {
          await tradeSignal.save();
        }
        this.metrics.totalSignals++;
      } catch (e) {
        this.logger.error(this._experimentId, 'BacktestEngine', `强平信号保存失败 | ${tokenAddress} ${e.message}`);
        continue;
      }

      const result = await this._executeSell(signal, signalId, { signalId, timestamp: signal.timestamp.toISOString() }, lastTs);
      if (result && result.success) {
        this._bufferSignalUpdate(signalId, { executed: true, metadata: { execution_status: 'executed' } });
        this.metrics.executedSignals++;
      }
    }
  }

  // ==================== 快照与交易落库（writeBuffer + 虚拟时间重写）====================

  /**
   * 创建投资组合快照（重写基类：snapshot_time 用回放虚拟时刻，走 writeBuffer 批量）。
   * @param {number} [virtualTs] - 虚拟时刻（ms）；缺省退回当前真实时间（不应发生）
   */
  async _createPortfolioSnapshot(virtualTs) {
    const portfolio = this._portfolioManager?.getPortfolio(this._portfolioId);
    if (!portfolio) {
      return;
    }
    const snapshotTime = new Date(virtualTs ?? Date.now()).toISOString();

    const snapshot = {
      experiment_id: this._experimentId,
      snapshot_time: snapshotTime,
      total_value: String(portfolio.totalValue || 0),
      total_value_change: '0',
      total_value_change_percent: '0',
      cash_balance: String(portfolio.cashBalance || portfolio.availableBalance || 0),
      cash_native_balance: String(portfolio.cashBalance || portfolio.availableBalance || 0),
      total_portfolio_value_native: String(portfolio.totalValue || 0),
      token_positions: '[]',
      positions_count: portfolio.positions ? portfolio.positions.size : 0,
      metadata: JSON.stringify({
        loop_count: this._loopCount,
        availableBalance: String(portfolio.availableBalance || 0),
        totalInvested: String(portfolio.totalInvested || 0),
        totalPnL: String(portfolio.totalPnL || 0),
        timestamp: snapshotTime,
      }),
    };

    if (this._writeBufferEnabled && this._writeBuffer) {
      this._writeBuffer.addSnapshotInsert(snapshot);
    } else {
      // 缓冲关闭（仅调试用）：直写（时间用真实时钟，与基类一致）
      await super._createPortfolioSnapshot();
    }
  }

  /**
   * 执行交易（重写基类：成功后 writeBuffer.addTradeInsert 批量落库，
   * 替代逐条 trade.save()）。Trade.createdAt 经 metadata.timestamp 取回放历史时间。
   */
  async executeTrade(tradeRequest) {
    const { Trade } = require('../entities');

    const portfolio = this._portfolioManager.getPortfolio(this._portfolioId);
    if (!portfolio) {
      throw new Error('投资组合不存在');
    }

    const position = portfolio.positions.get(tradeRequest.tokenAddress.toLowerCase());
    const currentPrice = tradeRequest.price || (position ? position.currentPrice : 0);

    const isBuy = tradeRequest.direction.toLowerCase() === 'buy';
    // amount 可为 Decimal 实例（E5 卖腿精确链）；String() 得精确数字串，parseFloat 仅用于
    // inputAmount/outputAmount 成交记录（double 精度足够，无比较语义）
    const tokenAmount = parseFloat(String(tradeRequest.amount));
    const price = parseFloat(currentPrice);
    const inputAmount = isBuy ? (tokenAmount * price) : tokenAmount;
    const outputAmount = isBuy ? tokenAmount : (tokenAmount * price);

    const trade = new Trade({
      experimentId: this._experimentId,
      signalId: tradeRequest.signalId || null,
      tokenAddress: tradeRequest.tokenAddress,
      tokenSymbol: tradeRequest.symbol,
      direction: tradeRequest.direction.toLowerCase(),
      inputCurrency: isBuy ? 'BNB' : tradeRequest.symbol,
      outputCurrency: isBuy ? tradeRequest.symbol : 'BNB',
      inputAmount: String(inputAmount),
      outputAmount: String(outputAmount),
      unitPrice: String(price),
      txHash: tradeRequest.txHash || null,
      metadata: tradeRequest.metadata || {},
    });

    let result;
    try {
      result = await this._portfolioManager.executeTrade(
        this._portfolioId,
        tradeRequest.tokenAddress,
        tradeRequest.direction.toLowerCase(),
        tradeRequest.amount,
        currentPrice,
      );
    } catch (pmError) {
      // E5d 修复（可观测）：PM 异常原为静默 return（Insufficient 被吞导致漏诊）
      this.logger.error(this._experimentId, 'executeTrade',
        `PM 交易异常(回放) | ${tradeRequest.symbol} ${tradeRequest.direction} ${pmError.message}`);
      trade.markAsFailed(pmError.message || '交易执行异常');
      return {
        success: false,
        message: pmError.message || '交易执行异常',
        reason: pmError.message || '交易执行异常',
        error: pmError.message || '交易执行异常',
      };
    }

    if (!result) {
      return {
        success: false,
        message: 'PortfolioManager.executeTrade 返回空值',
        reason: 'PortfolioManager.executeTrade 返回空值',
      };
    }

    if (result.success) {
      trade.markAsSuccess();

      if (this._writeBufferEnabled && this._writeBuffer) {
        this._writeBuffer.addTradeInsert(trade.toDatabaseFormat());
      } else {
        await trade.save();
      }

      return { success: true, tradeId: trade.id, trade, portfolio: result.portfolio };
    }

    const failureReason = result.message || result.reason || result.error || '未知失败原因';
    trade.markAsFailed(failureReason);
    return { success: false, message: failureReason, reason: failureReason, error: failureReason };
  }

  // ==================== 辅助 ====================

  /** 信号增量更新（走 writeBuffer 批量或直写） */
  _bufferSignalUpdate(signalId, updateData) {
    if (!signalId) return;
    if (this._writeBufferEnabled && this._writeBuffer) {
      this._writeBuffer.addSignalUpdate(signalId, updateData);
    }
    // writeBuffer 关闭时信号已即时落库，此处无直写路径（与旧回测一致：缓冲关闭仅调试用）
  }

  /**
   * 覆写（T117 signalGateReal 门链接线 2026-11-07）：signal 状态/metadata 更新
   * 转发 writeBuffer 批量路径——基类实现 DB 直 UPDATE，writeBuffer 模式下刚
   * addSignalInsert 的行尚未 flush 会打空（0 行 match 静默丢=failed 状态/
   * execution_reason/门链 metadata 段全部丢失）；buffer 的 addSignalUpdate 与
   * pending insert 行深合并+flush 批量 UPDATE。副作用=回测全部信号终态更新
   * （买执行结果等）从「打空丢」变「可靠落库」——signals 页回测信号开始可见
   * 终态与归因（丢更新修复方向，addSignalUpdate 设计意图即此）。
   * 基类墙钟 executed_at 不带（回测落库时刻非虚拟时钟，无观测价值）。
   */
  async _updateSignalStatus(signalId, status, result, signalRow = null) {
    const metadata = { execution_status: status };
    if (result && typeof result === 'object') {
      if (result.message) metadata.execution_reason = result.message;
      if (result.reason) metadata.execution_reason = result.reason;
      if (result.error) metadata.execution_error = result.error;
    }
    this._bufferSignalUpdate(signalId, { executed: status === 'executed', metadata });
  }

  /** 覆写同款：metadata 增量合并转发 buffer（cheatCheck/buyPoint 门链段落库路径） */
  async _updateSignalMetadata(signalId, additionalMetadata, directFields = null) {
    if (!additionalMetadata || typeof additionalMetadata !== 'object') return;
    const updateData = { metadata: additionalMetadata };
    if (directFields && typeof directFields === 'object') {
      if (directFields.gmgn_security_raw_data !== undefined) {
        updateData.gmgn_security_raw_data = directFields.gmgn_security_raw_data;
      }
      if (directFields.gmgn_token_info_raw_data !== undefined) {
        updateData.gmgn_token_info_raw_data = directFields.gmgn_token_info_raw_data;
      }
    }
    this._bufferSignalUpdate(signalId, updateData);
  }

  /** 永久阻断条件评估（扁平标量上下文上的 JS 表达式，AND/OR/NOT 语法糖） */
  _evaluatePermanentBlock(preBuyCheckResult, condition) {
    if (!condition || String(condition).trim() === '') {
      return { blocked: false, reason: '' };
    }
    try {
      const context = {};
      for (const [key, value] of Object.entries(preBuyCheckResult)) {
        if (typeof value !== 'object' && typeof value !== 'function') {
          context[key] = value;
        }
      }
      const jsExpr = String(condition)
        .replace(/\bAND\b/gi, '&&')
        .replace(/\bOR\b/gi, '||')
        .replace(/\bNOT\b/gi, '!');
      const keys = Object.keys(context);
      const values = Object.values(context);
      const cacheKey = `${jsExpr}\0${keys.join(',')}`;
      let fn = _permBlockFnCache.get(cacheKey);
      if (!fn) {
        fn = new Function(...keys, `return ${jsExpr};`);
        if (_permBlockFnCache.size >= 1000) {
          _permBlockFnCache.delete(_permBlockFnCache.keys().next().value);
        }
        _permBlockFnCache.set(cacheKey, fn);
      }
      const blocked = fn(...values);
      return blocked
        ? { blocked: true, reason: `永久阻断: ${condition}` }
        : { blocked: false, reason: '' };
    } catch (error) {
      this.logger.error(this._experimentId, '_evaluatePermanentBlock', `条件评估失败: ${error.message}`);
      return { blocked: false, reason: '' };
    }
  }

  getStats() {
    return {
      engine: { id: this._id, mode: this._mode, status: this._status, loopCount: this._loopCount },
      metrics: { ...this.metrics },
      replay: {
        sourceExperimentId: this._sourceExperimentId,
        window: this._sourceExperimentId ? null : {
          startTime: this._startTimeFilter ? new Date(this._startTimeFilter).toISOString() : null,
          endTime: this._endTimeFilter ? new Date(this._endTimeFilter).toISOString() : null,
        },
        totalTicks: this._ticks.length,
        tokenCount: this._seenTokens.size,
        debouncePending: this._buyDebouncer ? this._buyDebouncer.size : 0,
        sellDebouncePending: this._sellConfirmDebouncer ? this._sellConfirmDebouncer.size : 0,
      },
      tokenPool: this._tokenPool ? this._tokenPool.getStats() : null,
      balance: this.currentBalance,
    };
  }
}

module.exports = { BacktestEngine, compareByChainOrder, filterTokenMetaByAddresses, filterTickRowsByTokenSet, buildWindowCacheScopeKey, buildCaseCacheScopeKey, memPullTicksFromIndex, ensureTicksBlockTime };
