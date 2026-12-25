/**
 * 抽象交易引擎基类
 * 提取 FourMemeWssTradingEngine 和 BacktestEngine 的共同逻辑
 *（生命周期、信号落库与执行、组合管理、快照与统计）
 *
 * @abstract
 * @class
 */
const { ITradingEngine, TradingMode, EngineStatus } = require('../interfaces/ITradingEngine');
const { Experiment } = require('../entities/Experiment');
const { dbManager } = require('../../services/dbManager');
const { BlockchainConfig } = require('../../utils/BlockchainConfig');
const Logger = require('../../services/logger');
const TelegramNotifier = require('../../services/TelegramNotifier');
const ExperimentEventService = require('../../web/services/ExperimentEventService');
const baseConfig = require('../../../config/default.json');
// T157 因子卖出过滤门 → SPT/SG1 卖出过滤门层引擎入口（卖出点位类型归类 + 五门恒算决策；
// core/factor-sell-filter 留作对拍基线与拦截行 info 来源——包装层决策来源唯一=本入口）
const { judgeSellGateLayer } = require('./sell-gate-layer');
const latencyTrace = require('./latency-trace');
// T319 续二 前提确认补门：确认帧 policy 跳过「只约束普通做市币触发帧」的臂（market-analysis 纯函数——无环）
const { stripConfirmGateSkipArms } = require('../../market-analysis/factor-pre-buy-check');
// T253 因子过滤门层决策核（纯函数）：全因子代包的买信号门链由 _gateLayerEvaluate 统一编排
const GL = require('./gate-layer');
// T319 续二 买入前提确认（纯函数：前提表解析 / 时限判定 / 前提条件求值器）
const EP = require('./entry-premise');
// T347 做市三类型清单（纯函数；无新买盘硬出口的激活面）
const { isMarketMakerBuyType } = require('../../market-analysis/market-maker-types');

// 延迟导入以避免循环依赖
let TokenPool = null;
let StrategyEngine = null;
let PortfolioManager = null;
let RoundSummary = null;

/**
 * 获取延迟导入的模块
 */
function getLazyModules() {
  if (!TokenPool) {
    TokenPool = require('../../core/token-pool');
    const SE = require('../../strategies/StrategyEngine');
    StrategyEngine = SE.StrategyEngine;
    const PM = require('../../portfolio/core/PortfolioManager');
    PortfolioManager = PM.PortfolioManager;
    const RS = require('../utils/RoundSummary');
    RoundSummary = RS.RoundSummary;
  }
  return { TokenPool, StrategyEngine, PortfolioManager, RoundSummary };
}

class AbstractTradingEngine extends ITradingEngine {
  /**
   * 构造函数
   * @param {Object} config - 配置对象
   * @param {string} config.id - 引擎ID
   * @param {string} config.name - 引擎名称
   * @param {string} config.mode - 交易模式 (TradingMode.LIVE/VIRTUAL/BACKTEST)
   * @param {string} config.blockchain - 区块链类型
   */
  constructor(config = {}) {
    super();

    // 基本属性
    this._id = config.id || `engine_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    this._name = config.name || 'AbstractTradingEngine';
    this._mode = config.mode || TradingMode.VIRTUAL;
    this._blockchain = config.blockchain || 'bsc';
    this._status = EngineStatus.STOPPED;

    // 核心组件（延迟初始化）
    this._tokenPool = null;
    this._strategyEngine = null;
    this._portfolioManager = null;
    this._roundSummary = null;
    this._logger = null;
    // T242 点位类型有效激活表（_resolveStrategyPack 解析；null=包未启用 modules.pointType）
    this._pointTypeActiveById = null;
    this._pointTypeDisabledLegs = [];
    // 实验级点位类型卡牌额度覆盖（config.pointTypes.cardQuota；null=无覆盖=全额）
    this._pointTypeCardQuota = null;
    // SPT 卖出点位类型有效激活表（_resolveStrategyPack 解析 config.sellPointTypes 覆盖；
    // null=尚未解析=注册表缺省——卖出类型注册表代码侧恒生效，无包级模块键）
    this._sellPointTypeActiveById = null;
    this._sellPointTypePolicyById = null; // T265 续二：实验级类型 policy 覆盖（config.sellPointTypes.policy）
    // T319 续二 买入前提确认（entry premise）：本实验生效的前提表 {类型 id: {confirmTypeId, timeoutMs}} 与求值器。
    // _premiseEnabled=false（注册表无激活类型带 premise / 包无绑定它的买腿）= 机制零行为
    this._premiseEnabled = false;
    this._premiseByType = null;
    this._premiseEval = null;
    this._lastPremiseScanTs = null;
    // T319 续二 续：前提腿 / 确认腿的引擎腿 id（让位判定 + 早买发射不占冷却）
    this._premiseLegIds = new Set();
    this._premiseLegTypeByLegId = new Map();
    this._premiseConfirmLegIds = new Map(); // 回测时限扫描的虚拟时钟节流锚（与 _lastBurstCdScanTs 同款）
    // 本包是否存在 premiseFailExit 卖腿（T412：停用前提失效卖腿时不再按时限扫描强评卖路径；
    // 前提确认/让位机制本身仍保留）
    this._premiseFailExitActive = false;
    // 引擎级卖侧硬出口开关（T412：fourmemeWs/flapWs.sellHardExitsEnabled 显式 false 关闭
    // firstBlockExit / noBuyExit / slamNoCoverExit 三个硬出口；缺省/true=旧行为）
    this._sellHardExitsEnabled = true;

    // 实验相关
    this._experiment = null;
    this._experimentId = null;
    this._portfolioId = null;

    // 运行状态
    this._loopCount = 0;
    this._isStopped = true;

    // 配置
    this._config = config;

    // Telegram 通知器（延迟初始化，需要实验配置）
    this._telegramNotifier = null;

    // 统计相关
    this._statsInterval = null;      // 统计间隔（毫秒）
    this._lastStatsTime = null;      // 上次统计时间
    this._statsEnabled = true;       // 是否启用定期统计

    // Per-token 买入通知追踪
    // key: tokenAddress(lowercase), value: { buySignalCount }
    this._tokenBuyNotificationState = new Map();

    // signal 行进程内缓存（批次 4a）：key: signalId, value: 完整行（INSERT 回读）
    // 登记点=save 后；_updateSignalMetadata/_updateSignalStatus 缓存命中免 SELECT 基底读；
    // UPDATE 失败 delete（绝不以缓存遮蔽落库失败）；终态（_updateSignalStatus）通知后
    // delete。前提：实验进程是 signal 行唯一写者（单进程直连架构，web 只读）
    this._signalRowCache = new Map();
    // 2026-12-16 执行提速 P0-6：metadata 写串行链（signalId → 末次写 promise）——
    // 门层/买前观测等留痕写不再阻塞下单，但仍按 signal 串行，_updateSignalStatus 先等
    // 链尾再写终态（防并发 merge 丢字段 / 乱序覆写）
    this._signalMetaWriteChains = new Map();
    // LAT-11：异步 signal 行插入等待表（signalId → Promise<{ok}>）——live 买/卖信号
    // INSERT 不再阻塞门层/广播；元数据/终态写入口先等本表（未插完先排队），失败则跳过写
    this._signalInsertWaits = new Map();

    // 事件写入服务
    this._eventService = new ExperimentEventService();

    // 事件记录配置
    const eventConfig = this._config?.strategiesConfig?.eventRecording;
    this._eventRecordingConfig = {
      enabled: eventConfig?.enabled !== false,
      buySignalIndices: this._parseSignalIndices(eventConfig?.buySignalIndices),
      sellSignals: eventConfig?.sellSignals === 'none' ? 'none' : 'all',
      onlyExecuted: eventConfig?.onlyExecuted === true
    };
  }

  // ==================== Getter 方法 ====================

  /** @type {string} */
  get id() {
    return this._id;
  }

  /** @type {string} */
  get name() {
    return this._name;
  }

  /** @type {string} */
  get mode() {
    return this._mode;
  }

  /** @type {string} */
  get status() {
    return this._status;
  }

  /** @type {Experiment} */
  get experiment() {
    return this._experiment;
  }

  /** @type {boolean} */
  get isStopped() {
    return this._isStopped;
  }

  // ==================== 生命周期方法 ====================

  /**
   * 初始化引擎
   * @param {import('../entities/Experiment').Experiment|string} experimentOrId - 实验实体或ID
   * @returns {Promise<void>}
   */
  async initialize(experimentOrId) {
    getLazyModules();

    // 加载实验
    if (typeof experimentOrId === 'string') {
      const supabase = dbManager.getClient();
      const { data, error } = await supabase
        .from('experiments')
        .select('*')
        .eq('id', experimentOrId)
        .single();

      if (error || !data) {
        throw new Error(`实验加载失败: ${error?.message || '未找到实验'}`);
      }

      this._experiment = new Experiment(data);
    } else {
      this._experiment = experimentOrId;
    }

    this._experimentId = this._experiment.id;
    this._portfolioId = `portfolio_${this._experimentId}`;
    this._blockchain = this._experiment.config?.blockchain || this._experiment.blockchain || 'bsc';

    // 初始化日志记录器（必须在 _logger 使用之前）
    this._logger = new Logger({ experimentId: this._experimentId });
    await this._logger.initialize();

    // 调试：输出 config 内容
    this._logger.info('实验 config 内容', { config: this._experiment.config });

    // T202 策略库二期（2026-11-20）：实验只存 config.strategyId，启动时从库解析
    // 策略包（买/卖腿+stallClose/burstCooldown+四检测模块版本键，取最新 version
    // ——用户裁定）；解析结果写回 config.strategyResolved 审计。旧内嵌腿形状
    // （strategiesConfig.buy/sellStrategies）不前向兼容=此处拒启。必须在
    // _initializeDataSources 之前完成：门链构造/策略组装/stall/burst 读点全消费
    // this._strategyDefinition
    await this._resolveStrategyPack();

    // 通知子类更新组件的 logger（如果有）
    if (typeof this._updateComponentLoggers === 'function') {
      await this._updateComponentLoggers();
    }

    // 初始化核心组件
    await this._initializeComponents();

    // 初始化数据源（子类实现）
    await this._initializeDataSources();

    // 设置引擎状态
    this._status = EngineStatus.STOPPED;
    this._isStopped = true;

    this._logger.info(`引擎初始化完成`, {
      engine: this._name,
      mode: this._mode,
      blockchain: this._blockchain
    });
  }

  /**
   * 初始化核心组件
   * @private
   * @returns {Promise<void>}
   */
  async _initializeComponents() {
    const { TokenPool, StrategyEngine, PortfolioManager, RoundSummary } = getLazyModules();

    // TokenPool - 代币池管理
    this._tokenPool = new TokenPool({
      blockchain: this._blockchain
    });
    await this._tokenPool.initialize();

    // StrategyEngine - 策略引擎（由子类在各自的方法中初始化）
    // 留空，子类会覆盖或在 _initializeDataSources 中初始化

    // PortfolioManager - 投资组合管理
    this._portfolioManager = new PortfolioManager();
    await this._portfolioManager.initialize();

    // TelegramNotifier - 电报通知（根据实验配置初始化）
    await this._initializeTelegramNotifier();

    // 统计配置
    await this._initializeStatsConfig();

    // 创建实验投资组合
    // 优先使用子类设置的 initialBalance，再回退到实验配置中的 initial_capital
    const initialBalance = this.initialBalance || this._experiment.initial_capital || 10;
    const portfolioConfig = {
      id: this._portfolioId,
      blockchain: this._blockchain,
      initialCapital: initialBalance
    };
    this._portfolioId = await this._portfolioManager.createPortfolio(
      initialBalance,
      portfolioConfig
    );

    // RoundSummary - 轮次总结
    this._roundSummary = new RoundSummary(this._experimentId, this._logger, this._blockchain);
  }

  /**
   * 启动引擎
   * @returns {Promise<void>}
   */
  async start() {
    if (!this._experiment) {
      throw new Error('引擎未初始化，请先调用 initialize()');
    }

    if (this._status === EngineStatus.RUNNING) {
      this._logger.warn('引擎已在运行中');
      return;
    }

    this._status = EngineStatus.RUNNING;
    this._isStopped = false;

    // 更新实验状态
    await this._updateExperimentStatus('running');

    this._logger.info('引擎启动', { mode: this._mode });

    // 运行主循环（子类实现）
    await this._runMainLoop();
  }

  /**
   * 停止引擎
   * @returns {Promise<void>}
   */
  async stop() {
    if (this._isStopped) {
      return;
    }

    this._isStopped = true;
    this._status = EngineStatus.STOPPED;

    this._logger.info('引擎停止', {
      loopCount: this._loopCount,
      totalTrades: this._roundSummary ? this._roundSummary.totalSignals : 0
    });

    // 创建最终快照
    await this._createPortfolioSnapshot();

    // 更新实验状态
    await this._updateExperimentStatus('stopped');
  }

  // ==================== 抽象方法（子类必须实现）====================

  /**
   * 初始化数据源
   * @abstract
   * @protected
   * @returns {Promise<void>}
   */
  async _initializeDataSources() {
    throw new Error('_initializeDataSources() 必须由子类实现');
  }

  /**
   * 初始化 Telegram 通知器（实盘前置批 2026-10-13 重接）
   *
   * 仅 live 模式 + config/default.json telegram.liveAlerts.enabled=true + env
   * 凭证齐全时构造；virtual/backtest 恒 null（_notifyLiveAlert 判空跳过，行为
   * 与死链期一致）。凭证读 env TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID（TelegramNotifier
   * 构造内），缺失时 notifier.enabled=false 只 warn 不 throw——告警通道尽最大努力
   * 不阻断交易流。
   */
  async _initializeTelegramNotifier() {
    const telegramConfig = (baseConfig.telegram || {}).liveAlerts || {};
    if (this._mode !== TradingMode.LIVE || telegramConfig.enabled !== true) {
      return; // virtual/backtest/未配置：通知器保持 null
    }

    this._telegramNotifier = new TelegramNotifier({ enabled: true });
    this._telegramNotifier.setDbManager(dbManager);

    if (this._telegramNotifier.enabled) {
      this._logger.info('Telegram 通知已启用');
    } else {
      // enabled 显式要求但凭证缺失：降级 warn（notifier 构造内已 console.warn 一次）
      this._logger.warn('Telegram', 'telegram.liveAlerts.enabled=true 但缺少凭证 env（TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID），live 告警不可达');
    }
  }

  /**
   * 初始化统计配置
   * @private
   * @returns {Promise<void>}
   */
  async _initializeStatsConfig() {
    if (!this._experiment || !this._experiment.config) {
      // 没有实验配置，使用默认值
      this._statsInterval = 30 * 60 * 1000; // 默认30分钟
      this._statsEnabled = true;
      return;
    }

    // 从实验配置的 strategiesConfig 中读取统计配置
    const strategiesConfig = this._experiment.config.strategiesConfig || {};
    const statsConfig = strategiesConfig.stats || {};

    this._statsInterval = statsConfig.interval || 30 * 60 * 1000; // 默认30分钟
    this._statsEnabled = statsConfig.enabled !== false; // 默认启用

    this._logger.info('统计配置已初始化', {
      interval: `${this._statsInterval / 60000}分钟`,
      enabled: this._statsEnabled
    });
  }

  /**
   * 运行主循环
   * @abstract
   * @protected
   * @returns {Promise<void>}
   */
  async _runMainLoop() {
    throw new Error('_runMainLoop() 必须由子类实现');
  }

  /**
   * 同步持仓数据
   * @abstract
   * @protected
   * @returns {Promise<void>}
   */
  async _syncHoldings() {
    throw new Error('_syncHoldings() 必须由子类实现');
  }

  /**
   * 执行买入
   * @abstract
   * @protected
   * @param {Object} signal - 交易信号
   * @param {string} signalId - 信号ID
   * @param {Object} metadata - 元数据
   * @returns {Promise<Object>} 交易结果
   */
  async _executeBuy(signal, signalId, metadata) {
    throw new Error('_executeBuy() 必须由子类实现');
  }

  /**
   * 执行卖出
   * @abstract
   * @protected
   * @param {Object} signal - 交易信号
   * @param {string} signalId - 信号ID
   * @param {Object} metadata - 元数据
   * @returns {Promise<Object>} 交易结果
   */
  async _executeSell(signal, signalId, metadata) {
    throw new Error('_executeSell() 必须由子类实现');
  }

  // ==================== 策略构建方法（共同逻辑）====================

  /**
   * 解析策略包（T202 策略库二期，2026-11-20）：config.strategyId →
   * strategy_library.definition，缓存 this._strategyDefinition（腿+机制段+
   * modules 版本键）与 this._strategyResolved（审计）。启动时取最新 version
   * （用户裁定——改库重启实验即生效，库是交易策略唯一真相源）。
   *
   * fail-fast 三分支：库缺行/definition 非法/modules 未知版本键 → throw 拒启；
   * 旧内嵌腿形状（strategiesConfig.buy/sellStrategies）→ throw（不前向兼容，
   * 2026-11-20 用户裁定；克隆脚本 --pack 承担旧基底转换）。
   * strategyResolved 写回 best-effort：失败仅 warn 不阻塞启动（丢审计不丢交易）。
   * @protected
   */
  async _resolveStrategyPack() {
    const cfg = this._experiment.config || {};
    // SPT 卖出点位类型实验级激活覆盖（T242 对应物）：config.sellPointTypes.active 逐类型
    // 覆盖注册表缺省——同一份表管卖出信号分类（=门激活集来源）。卖出类型注册表代码侧恒生效
    // （无包级模块键），故先于策略包分支解析：脏覆盖（未知类型/非布尔/空段/停用 normal）
    // throw 拒启，与 T242 同款。不配该段=注册表缺省=存量实验零变化
    this._sellPointTypeActiveById = null;
    this._sellPointTypePolicyById = null; // T265 续二：实验级类型 policy 覆盖（config.sellPointTypes.policy）
    const {
      resolveSellPointTypeOverride, effectiveSellPointTypeActive, SELL_POINT_TYPE_VERSION, resolveSellPointTypePolicyOverride,
    } = require('../../market-analysis/sell-point-type-router');
    const sellPtOverride = resolveSellPointTypeOverride(cfg.sellPointTypes);
    this._sellPointTypeActiveById = effectiveSellPointTypeActive(sellPtOverride);
    // T265 续二：实验级类型 policy 覆盖（config.sellPointTypes.policy）——卖出过滤门各判据读
    // **分类产物里的有效 policy**（强度线 / 低活跃度断流过滤门参数 / 各门启停），对拍只差实验 config。
    // 脏覆盖 throw 拒启（同款启动防线）；不配=注册表 policy
    this._sellPointTypePolicyById = resolveSellPointTypePolicyOverride(cfg.sellPointTypes && cfg.sellPointTypes.policy);
    const sellPtAudit = {
      version: SELL_POINT_TYPE_VERSION,
      source: sellPtOverride ? 'experiment' : 'registry',
      active: Object.keys(this._sellPointTypeActiveById).filter((id) => this._sellPointTypeActiveById[id] === true),
      inactive: Object.keys(this._sellPointTypeActiveById).filter((id) => this._sellPointTypeActiveById[id] === false),
      // T265 续二：实验级 policy 覆盖（逐类型维度；null=无覆盖）
      policyOverride: this._sellPointTypePolicyById,
    };
    // T242 点位类型有效激活表/停用专属腿：入口归零（早退路径同样不留上一轮残留）
    this._pointTypeActiveById = null;
    this._pointTypeDisabledLegs = [];
    this._pointTypeCardQuota = null;
    // T319 续二 买入前提确认：入口归零（早退路径同样不留上一轮残留）
    this._premiseEnabled = false;
    this._premiseByType = null;
    this._premiseEval = null;
    this._premiseLegIds = new Set();
    this._premiseLegTypeByLegId = new Map();
    this._premiseConfirmLegIds = new Map();
    this._premiseFailExitActive = false;
    const legacyLegs = cfg.strategiesConfig
      && (Array.isArray(cfg.strategiesConfig.buyStrategies) || Array.isArray(cfg.strategiesConfig.sellStrategies));
    if (!cfg.strategyId) {
      if (legacyLegs) {
        throw new Error(
          `[T202] 实验 ${this._experimentId} 携带旧内嵌策略腿（strategiesConfig.buy/sellStrategies）——已不前向兼容。` +
          `请在策略库建/选交易策略包，并把实验 config 换为顶层 strategyId` +
          `（克隆脚本 clone-experiment.cjs --pack <包名> 可转换；存量实验行不迁移不删除）`);
      }
      return; // 无 strategyId 且无旧腿 → 留给 _buildStrategyConfig 报「没有配置交易策略」
    }
    const supabase = dbManager.getClient();
    const { data, error } = await supabase
      .from('strategy_library')
      .select('id, name, version, definition')
      .eq('id', cfg.strategyId)
      .single();
    if (error || !data) {
      throw new Error(`[T202] 策略包解析失败（strategyId=${cfg.strategyId}）: ${error?.message || '未找到'}`);
    }
    const def = data.definition;
    if (!def || typeof def !== 'object' || !Array.isArray(def.buyLegs) || def.buyLegs.length === 0
      || !Array.isArray(def.sellLegs) || def.sellLegs.length === 0) {
      throw new Error(`[T202] 策略包 ${data.name} definition 非法（buyLegs/sellLegs 须为非空数组）`);
    }
    // modules 版本键 → 具体代码版本（未知模块名/版本键 throw 拒启——绝不静默跑错代次）
    const { resolveModules } = require('../../market-analysis/module-registry');
    const modulesResolved = await resolveModules(def.modules);
    // T216 pointType 启动防线：类型 condition 全量校验（未知因子/语法 throw 拒启——
    // 三防线同款；分类层坏=全部门控路由错，绝不静默）
    if (def.modules && def.modules.pointType) {
      const { assertPointTypesValid } = require('../../market-analysis/point-type-router');
      const FourMemeFactorAggregator = require('../../services/FourMemeFactorAggregator');
      assertPointTypesValid(new FourMemeFactorAggregator({}).getFactorKeys());
      this._logger.info(this._experimentId, this.constructor.name,
        `🧭 pointType 模块启用 | ${require('../../market-analysis/point-type-router').POINT_TYPE_VERSION}`);
    }
    // T242 实验级点位类型激活（2026-11-26 用户指令「将 pointType 的开关激活改为实验层面
    // 可配置项」）：有效激活表 = 注册表缺省 ∪ 实验 config.pointTypes.active 覆盖。同一份
    // 表管分类（_classifyPointType）与专属触发腿（携带 pointType 绑定的买腿类型未激活即
    // 不组装——_buildStrategyConfig 过滤）。启动防线三条 throw 拒启：实验携覆盖段但包未
    // 启用模块 / 覆盖段脏（未知类型/非布尔/停用 normal）/ 腿绑定非法或绑定而无模块；
    // 另：覆盖把买腿清空 = 永不触发，拒启。审计落 strategyResolved.pointTypes。
    const pointTypeModuleOn = !!(def.modules && def.modules.pointType);
    const {
      resolvePointTypeOverride, resolvePointTypeCardQuota, effectivePointTypeActive, assertLegPointTypeBindings,
    } = require('../../market-analysis/point-type-router');
    if (cfg.pointTypes !== undefined && cfg.pointTypes !== null && !pointTypeModuleOn) {
      throw new Error(
        '[pointType] 实验 config.pointTypes 在场但策略包未启用 modules.pointType——点位类型激活覆盖无消费点，'
        + '拒启（请换用启用 pointType 的策略包或删除该段）');
    }
    const legBindings = assertLegPointTypeBindings(def.buyLegs, pointTypeModuleOn);
    let pointTypeAudit = null;
    if (pointTypeModuleOn) {
      const override = resolvePointTypeOverride(cfg.pointTypes);
      this._pointTypeActiveById = effectivePointTypeActive(override);
      this._pointTypeCardQuota = resolvePointTypeCardQuota(cfg.pointTypes);
      this._pointTypeDisabledLegs = legBindings
        .filter((b) => this._pointTypeActiveById[b.pointType] === false)
        .map((b) => b.priority);
      if (def.buyLegs.every((leg) => leg.pointType && this._pointTypeActiveById[leg.pointType] === false)) {
        throw new Error(
          `[pointType] 实验 ${this._experimentId} 的点位类型激活覆盖使买腿清空（专属腿 P${this._pointTypeDisabledLegs.join('/P')} 全部停用）——永不触发，拒启`);
      }
      pointTypeAudit = {
        source: override ? 'experiment' : 'registry',
        active: Object.keys(this._pointTypeActiveById).filter((id) => this._pointTypeActiveById[id] === true),
        inactive: Object.keys(this._pointTypeActiveById).filter((id) => this._pointTypeActiveById[id] === false),
        disabledLegs: [...this._pointTypeDisabledLegs],
        // 2026-12-20：实验级卡牌额度覆盖（比例；null=无覆盖=各类型全额）
        cardQuota: this._pointTypeCardQuota,
      };
      this._logger.info(this._experimentId, this.constructor.name,
        `🧭 pointType 激活（${pointTypeAudit.source === 'experiment' ? '实验级覆盖' : '注册表缺省'}）| 激活 ${pointTypeAudit.active.join('/')}`
        + ` | 未激活 ${pointTypeAudit.inactive.join('/') || '无'}`
        + ` | 专属腿停用 ${this._pointTypeDisabledLegs.length ? 'P' + this._pointTypeDisabledLegs.join('/P') : '无'}`
        + (this._pointTypeCardQuota
          ? ` | 卡牌额度 ${Object.entries(this._pointTypeCardQuota).map(([k, v]) => `${k}×${v}`).join('/')}`
          : ' | 卡牌额度 全额默认'));
    }
    // T412：本包是否携带 premiseFailExit 因子卖腿（condition 引用 entryPremiseFailed）。
    // 无此腿时前提确认/让位仍按 P29 语义运行，但不再定时限扫描强制评估卖路径（避免 1s 扫描
    // 在没有新 tick 时以陈旧因子表触发其它卖腿）。
    this._premiseFailExitActive = (def.sellLegs || []).some((l) => EP.isPremiseFailLeg(l));
    // T319 续二 买入前提确认：本实验生效的前提表 = 有效激活表里携带 premise 的类型 ∩ 包里绑定它的买腿。
    // 无 → 机制不启用（存量实验零行为）；有 → 启动横幅留痕（跑在什么机制上必须可指认）
    this._premiseEnabled = false;
    this._premiseByType = {};
    if (pointTypeModuleOn) {
      const { POINT_TYPES } = require('../../market-analysis/point-type-router');
      const premise = EP.resolveEnginePremise(POINT_TYPES, this._pointTypeActiveById, def.buyLegs);
      this._premiseByType = premise.byType;
      if (premise.enabled) {
        this._premiseEval = EP.createPremiseEvaluator(POINT_TYPES);
        // T319 续二 续：前提腿 / 确认腿的引擎腿 id（腿 id 规则 = 两引擎组装点 buy_<组装序号>_<priority>）
        const legIds = EP.resolvePremiseLegIds(def.buyLegs, this._pointTypeActiveById, premise.byType);
        this._premiseLegIds = legIds.premiseLegIds;
        this._premiseLegTypeByLegId = legIds.legTypeById;
        this._premiseConfirmLegIds = legIds.confirmLegIdsByType;
        this._premiseEnabled = true;
        this._logger.info(this._experimentId, this.constructor.name,
          `🧷 买入前提确认已启用 | ${Object.entries(premise.byType).map(([id, p]) => `${id} → ${p.confirmTypeId} ≤${p.timeoutMs / 1000}s`).join('；')}`
          + (this._premiseFailExitActive
            ? '（买入后前提未在时限内成立 = 因子卖腿 premiseFailExit 全清）'
            : '（本包无 premiseFailExit 卖腿：不因前提超时强平，仅保留确认/让位）'));
      }
    }
    // T233 stallClose 段退役 fail-fast（2026-11-24 腿化）：v16 及更早包携带 stallClose
    // 段 → 拒启防静默失去断流保护（危险方向——stall 卖腿是新的唯一载体）
    if (def.stallClose) {
      throw new Error(
        `[T233] 策略包 ${data.name} v${data.version} 携带已退役段 stallClose——断流卖出已腿化` +
        `（stall 签名卖腿 condition 含 idleSecSinceLastSubstantialTick）。` +
        `请将包升级为 stall 卖腿形态（deploy-trading-strategy.cjs 最新版产物）`);
    }
    // T263 卖腿去抖启动防线（2026-11-29 用户裁定「每一个卖腿都要有自己的 debounce 策略跟
    // 冻结时间，都得配置，全部作为卖出策略的一部分」）：引擎级缺省已退役，每条卖腿必须显式
    // 二选一（bypassDebounce:true 立即卖 / sellDebounce 三键齐全确认窗）。loadStrategies 只报
    // 首条坏腿——这里整包逐腿过一遍打齐全部不合规腿（迁移清单），同一校验函数
    {
      const { normalizeSellLegDebounce } = require('../../strategies/StrategyEngine');
      const bad = [];
      (def.sellLegs || []).forEach((leg, i) => {
        const r = normalizeSellLegDebounce(leg || {});
        if (r.error) bad.push(`卖腿[${i}]${leg && leg.id ? `(${leg.id})` : ''} ${r.error}`);
      });
      if (bad.length > 0) {
        throw new Error(
          `[T263] 策略包 ${data.name} v${data.version} 有 ${bad.length}/${def.sellLegs.length} 条卖腿未按新口径配置去抖`
          + `（卖腿去抖是卖出策略的一部分，无引擎级缺省）——拒绝启动：\n  ${bad.join('\n  ')}`
          + `\n（存量包可用 scripts/migrate-sell-debounce-legs.cjs 补齐，或在策略库页逐腿配置）`);
      }
    }
    // T29X 卖出信号二分类启动防线（2026-12-03 用户裁定「卖出触发信号分为两类：主动卖出 vs 状态检测」）：
    // 检测腿（sellKind='detection'）必须指定已注册通过门（passGate）、主动腿不得携带；整包逐腿过一遍打齐全部坏腿
    {
      const { normalizeSellKind } = require('../../strategies/StrategyEngine');
      const bad = [];
      (def.sellLegs || []).forEach((leg, i) => {
        const r = normalizeSellKind(leg || {}, 'sell');
        if (r.error) bad.push(`卖腿[${i}]${leg && leg.id ? `(${leg.id})` : ''} ${r.error}`);
      });
      if (bad.length > 0) {
        throw new Error(
          `[T29X] 策略包 ${data.name} v${data.version} 有 ${bad.length} 条卖腿卖出信号二分类配置非法——拒绝启动：\n  ${bad.join('\n  ')}`);
      }
    }
    this._strategyDefinition = def;
    this._strategyResolved = {
      id: data.id,
      name: data.name,
      version: data.version,
      resolvedAt: new Date().toISOString(),
      modules: modulesResolved,
      // 2026-12-21：启动时腿定义快照（buyLegs/sellLegs 原样）——策略库条目原地改版后
      // （增删腿 / 换位 / 改 condition），旧实验信号页仍能按**启动时**腿序与条件展示
      // strategyId 对应的腿（位置 id = 启动时数组序）。库不存历史版；无快照的旧实验
      // 信号页仍走当前库版 + 漂移注记/未命中提示。
      legs: { buyLegs: def.buyLegs, sellLegs: def.sellLegs },
      // T242：包启用 pointType 才带（有效激活表审计——回测复现/对拍核对的依据）
      ...(pointTypeAudit ? { pointTypes: pointTypeAudit } : {}),
      // SPT：卖出点位类型有效激活表审计（注册表缺省 ∪ 实验 config.sellPointTypes.active 覆盖——
      // 类型 policy 即卖出信号的门激活集，对拍核对依据）
      sellPointTypes: sellPtAudit,
    };
    this._logger.info(this._experimentId, this.constructor.name,
      `📦 策略包解析 | ${data.name} v${data.version} | 买${def.buyLegs.length - this._pointTypeDisabledLegs.length}/${def.sellLegs.length} 腿` +
      (this._pointTypeDisabledLegs.length ? `（包 ${def.buyLegs.length} 买腿，专属腿停用 P${this._pointTypeDisabledLegs.join('/P')}）` : '') +
      ` | burstCooldown=${def.burstCooldown != null ? 'on' : 'off'}` +
      ` | modules=${Object.entries(modulesResolved).map(([k, v]) => `${k}:${v}`).join(' ') || '无（四门全关）'}` +
      ` | 卖出点位类型 ${sellPtAudit.version}（${sellPtAudit.source === 'experiment' ? '实验级覆盖' : '注册表缺省'}）：激活 ${sellPtAudit.active.join('/')}`
      + (sellPtAudit.inactive.length ? ` 停用 ${sellPtAudit.inactive.join('/')}` : ''));
    // 审计写回（best-effort）：整 config 替换，竞态窗口=启动瞬间 web 端同改 config
    // （实际不存在）；失败方向=丢审计不丢交易
    try {
      const merged = { ...cfg, strategyResolved: this._strategyResolved };
      const { ExperimentFactory } = require('../factories/ExperimentFactory');
      const result = await ExperimentFactory.getInstance().updateConfig(this._experimentId, merged);
      if (result && result.success === false) {
        this._logger.warn(this._experimentId, this.constructor.name,
          `strategyResolved 审计写回失败（不影响启动）: ${result.error || '未知错误'}`);
      } else {
        this._experiment.config = merged;
      }
    } catch (e) {
      this._logger.warn(this._experimentId, this.constructor.name,
        `strategyResolved 审计写回异常（不影响启动）: ${e.message}`);
    }
  }

  /**
   * 构建策略配置（T202 起薄读 _resolveStrategyPack 的缓存——腿唯一来源是
   * 策略库包，两引擎组装点（FourMemeWss:709 / Backtest:459）零改动）
   * T242：携带 pointType 绑定的买腿，其类型在有效激活表里未激活 → 不组装（专属腿
   * 停用）。包未启用 pointType（_pointTypeActiveById=null）= 包数组原引用零变化。
   * @protected
   * @returns {Object} 策略配置 {buyStrategies, sellStrategies}
   * @throws {Error} 如果实验没有配置交易策略
   */
  _buildStrategyConfig() {
    if (this._strategyDefinition) {
      const activeById = this._pointTypeActiveById;
      const buyLegs = this._strategyDefinition.buyLegs;
      return {
        buyStrategies: activeById
          ? buyLegs.filter((leg) => !(leg.pointType && activeById[leg.pointType] === false))
          : buyLegs,
        sellStrategies: this._strategyDefinition.sellLegs,
      };
    }

    // 不允许使用硬编码策略，必须明确配置
    throw new Error(
      `实验 ${this._experimentId} 没有配置交易策略。` +
      `请在实验配置中设置顶层 config.strategyId（策略库交易策略包）。`
    );
  }

  // ==================== 信号处理方法（共同逻辑）====================

  /**
   * 处理策略信号
   * @param {Object} signal - 策略信号
   * @param {string} signal.tokenAddress - 代币地址
   * @param {string} signal.symbol - 代币符号
   * @param {string} signal.action - 动作 (buy/sell)
   * @param {number} [signal.confidence] - 置信度
   * @param {string} [signal.reason] - 原因
   * @param {Object} [signal.metadata] - 元数据
   * @returns {Promise<Object>} 处理结果
   */
  async processSignal(signal) {
    // 调试：记录 processSignal 被调用
    this._logger.info('processSignal 被调用', { symbol: signal.symbol, action: signal.action, token: signal.tokenAddress });

    if (!this._experiment) {
      this._logger.error('processSignal: this._experiment 为 null');
      throw new Error('引擎未初始化');
    }

    const { TradeSignal } = require('../entities');

    // 检查引擎状态
    if (this._isStopped) {
      return { success: false, message: '引擎已停止' };
    }

    // 创建信号实体 - 合并 factors 到 metadata
    const signalMetadata = {
      ...signal.metadata,
      ...(signal.factors || {}),
      price: signal.price,
      strategyId: signal.strategyId,
      strategyName: signal.strategyName
    };

    const tradeSignal = new TradeSignal({
      experimentId: this._experimentId,
      tokenAddress: signal.tokenAddress,
      tokenSymbol: signal.symbol,
      signalType: signal.action.toUpperCase(),
      action: signal.action.toLowerCase(),
      confidence: signal.confidence || 0.5,
      reason: signal.reason || '',
      chain: signal.chain || this._blockchain,
      metadata: signalMetadata,
      createdAt: signal.timestamp || new Date()  // 使用信号中的时间戳（回测使用历史时间）
    });

    // 保存信号到数据库
    const signalId = await tradeSignal.save();
    this._registerSignalRow(signalId, tradeSignal._insertedRow);
    this._logger.info('信号已保存', { symbol: signal.symbol, action: signal.action, signalId });
    this._logger.info('信号已保存', {
      signalId,
      action: signal.action,
      symbol: signal.symbol,
      tokenAddress: signal.tokenAddress
    });

    // 执行交易
    let result = { success: false, message: '交易未执行' }; // 初始化 result
    // 使用 signal 中的时间戳（如果有），否则使用当前时间
    // 回测引擎会传入历史数据时间，虚拟引擎使用当前时间
    const signalTime = signal.timestamp || new Date();
    const metadata = {
      signalId,
      loopCount: this._loopCount,
      timestamp: signalTime instanceof Date ? signalTime.toISOString() : signalTime,
      factors: signal.factors || null  // 保存 factors 到交易 metadata
    };

    try {
      if (signal.action.toLowerCase() === 'buy') {
        result = await this._executeBuy(signal, signalId, metadata);
      } else if (signal.action.toLowerCase() === 'sell') {
        result = await this._executeSell(signal, signalId, metadata);
      } else {
        result = { success: false, message: `未知动作: ${signal.action}` };
      }

      // 更新信号状态（signalRow=INSERT 回读行，通知侧免 SELECT * 重复读）
      await this._updateSignalStatus(signalId, result.success ? 'executed' : 'failed', result,
        tradeSignal._insertedRow || null);

    } catch (error) {
      this._logger.error('信号执行失败', {
        signalId,
        error: error.message,
        stack: error.stack,
        errorName: error.name,
        errorCause: error.cause
      });

      // 确保 result 有正确的值
      result = {
        success: false,
        message: error.message || '未知错误',
        reason: error.message || '未知错误',
        error: error.message || '未知错误'
      };

      try {
        await this._updateSignalStatus(signalId, 'failed', result, tradeSignal._insertedRow || null);
      } catch (updateError) {
        this._logger.error('更新信号状态失败', {
          signalId,
          error: updateError.message,
          stack: updateError.stack
        });
      }
    }

    return result;
  }

  /**
   * 更新信号状态
   * @private
   * @param {string} signalId - 信号ID
   * @param {string} status - 新状态 ('executed' | 'failed')
   * @param {Object} result - 执行结果
   * @param {Object|null} [signalRow] - 信号完整行（INSERT .select() 回读；缺省走
   *        SELECT 兜底——批次 4a 通知侧去重复读）
   * @returns {Promise<void>}
   */
  /**
   * 排队写 signal metadata（2026-12-16 执行提速 P0-6）：
   *   - 同一 signal 的多次 metadata 写按顺序串行（前一次落库再合并下一次，防乱序覆写）；
   *   - 不阻塞调用方（门层留痕/买前观测写可与下单/成交并行）；
   *   - _updateSignalStatus 入口 await 链尾 → 终态 metadata 合并包含全部排队写入；
   *   - 内部吞异常并 warn（与原 await 路径同向：留痕失败不阻断交易）。
   * 返回永 resolve 的 promise。
   */
  _queueSignalMetadataWrite(signalId, metadata) {
    if (!this._signalMetaWriteChains) this._signalMetaWriteChains = new Map();
    const prev = this._signalMetaWriteChains.get(signalId);
    const run = () => this._updateSignalMetadata(signalId, metadata);
    const p = prev ? prev.then(run, run) : run();
    const tracked = p.then(
      () => {},
      (error) => {
        this._logger.warn('更新信号元数据失败', { signalId, error: error && error.message ? error.message : String(error) });
      },
    );
    this._signalMetaWriteChains.set(signalId, tracked);
    const cleanup = () => {
      if (this._signalMetaWriteChains && this._signalMetaWriteChains.get(signalId) === tracked) {
        this._signalMetaWriteChains.delete(signalId);
      }
    };
    tracked.then(cleanup, cleanup);
    return tracked;
  }

  async _updateSignalStatus(signalId, status, result, signalRow = null) {
    // 等待该 signal 排队中的 metadata 写落库（终态合并必须看到全量留痕字段）
    if (this._signalMetaWriteChains) {
      const pending = this._signalMetaWriteChains.get(signalId);
      if (pending) {
        await pending;
        this._signalMetaWriteChains.delete(signalId);
      }
    }
    // LAT-11：异步 signal INSERT 未完成时先等它；失败则跳终态写（大声留痕）
    if (this._signalInsertWaits && this._signalInsertWaits.has(signalId)) {
      const ins = await this._signalInsertWaits.get(signalId);
      if (!ins || ins.ok !== true) {
        this._logger.error('信号行未落库，终态更新跳过', { signalId, status });
        return;
      }
    }
    const supabase = dbManager.getClient();

    // 确保 result 是一个对象
    if (!result || typeof result !== 'object') {
      result = { success: false, message: 'Invalid result object' };
    }

    // 当前 metadata 基底：进程内缓存命中免 SELECT（批次 4a；本方法即终态更新，
    // 通知后 delete——买腿 fire 链的 2-3 轮 _updateSignalMetadata 已把缓存行喂热）
    const cachedRow = this._signalRowCache.get(signalId);
    let currentMetadata;
    if (cachedRow) {
      currentMetadata = cachedRow.metadata || {};
    } else {
      const { data: currentSignal, error: fetchError } = await supabase
        .from('strategy_signals')
        .select('metadata')
        .eq('id', signalId)
        .single();

      if (fetchError) {
        this._logger.error('获取信号数据失败', { signalId, error: fetchError.message });
        return;
      }
      currentMetadata = currentSignal.metadata || {};
    }

    // 准备更新数据
    const updateData = {
      executed: status === 'executed'
    };

    // 合并 metadata 并添加 execution_reason
    const newMetadata = { ...currentMetadata };

    // 将执行原因记录到 metadata 中（安全访问）
    if (result && result.message) {
      newMetadata.execution_reason = result.message;
    }
    if (result && result.reason) {
      newMetadata.execution_reason = result.reason;
    }
    if (result && result.error) {
      newMetadata.execution_error = result.error;
    }
    // 添加执行时间戳
    newMetadata.executed_at = new Date().toISOString();
    newMetadata.execution_status = status;

    // 交易结果（安全访问）
    if (result && (result.trade || result.success !== undefined)) {
      newMetadata.tradeResult = {
        success: result.success ?? false,
        tradeId: result.tradeId || null,
        // 失败原因进 tradeResult（2026-10-16 蓝蛙案：旧形状只有 execution_reason，
        // signals 页失败卡片无从展示 revert 现场原因）
        reason: result.reason || null,
        trade: (result.trade && typeof result.trade === 'object') ? {
          id: result.trade.id || null,
          tokenSymbol: result.trade.tokenSymbol || 'UNKNOWN',
          tradeDirection: result.trade.tradeDirection || 'unknown',
          inputAmount: result.trade.inputAmount || '0',
          outputAmount: result.trade.outputAmount || '0',
          unitPrice: result.trade.unitPrice || '0',
          success: result.trade.success ?? false
        } : null
      };
    }

    updateData.metadata = newMetadata;

    const { error } = await supabase
      .from('strategy_signals')
      .update(updateData)
      .eq('id', signalId);

    if (error) {
      this._logger.error('更新信号状态失败', { signalId, error: error.message });
      // 缓存失效：绝不以缓存遮蔽落库失败，下次回退 SELECT
      this._signalRowCache.delete(signalId);
      return;
    }

    // 数据库更新成功后，发送 Telegram 通知（带过滤逻辑）。signalRow 已知（或缓存
    // 命中）时本地组装完整行（消费字段闭包：metadata/action/executed/token_address/
    // token_symbol/chain/experiment_id/created_at——createEvent/_shouldSendBuyNotification
    // 已核）免去通知侧 SELECT * 重复读（该行刚 UPDATE 完，值即 updateData+newMetadata）
    const baseRow = signalRow || cachedRow || null;
    const composedSignal = baseRow
      ? { ...baseRow, metadata: newMetadata, executed: updateData.executed }
      : null;
    await this._sendSignalNotificationWithFilter(signalId, newMetadata, composedSignal);
    // 终态：通知后 delete（缓存有界；signal 行至此不再有本进程写点）
    this._signalRowCache.delete(signalId);
  }

  /**
   * 带过滤条件的信号通知
   * - 买入信号：仅在该代币第一个被执行的信号时通知，或第3个信号（如果均未执行）
   * - 卖出信号：每次都通知
   * @private
   * @param {string} signalId - 信号ID
   * @param {Object} metadata - 信号元数据
   * @param {Object|null} [composedSignal] - 本地组装的完整信号行（批次 4a）；缺省
   *        SELECT 兜底（既有调用形状零变化）
   * @returns {Promise<void>}
   */
  async _sendSignalNotificationWithFilter(signalId, metadata, composedSignal = null) {
    try {
      // 回测模式不需要实时通知和事件记录
      if (this._mode === TradingMode.BACKTEST) {
        return;
      }

      // 事件记录总开关
      if (!this._eventRecordingConfig.enabled) {
        return;
      }

      // 完整信号行：调用方组装（免重复读）或 SELECT 兜底
      let signal = composedSignal;
      if (!signal) {
        const supabase = dbManager.getClient();
        const { data, error } = await supabase
          .from('strategy_signals')
          .select('*')
          .eq('id', signalId)
          .single();

        if (error || !data) {
          this._logger.warn('获取信号数据失败，跳过通知', { signalId, error: error?.message });
          return;
        }
        signal = data;
      }

      const isExecuted = signal.executed === true;

      // 仅记录已执行的信号
      if (this._eventRecordingConfig.onlyExecuted && !isExecuted) {
        this._logger.debug('信号未执行，跳过事件记录', { signalId, action: signal.action });
        return;
      }

      // === 通知过滤逻辑 ===
      if (signal.action === 'buy') {
        const shouldNotify = await this._shouldSendBuyNotification(signal, isExecuted);
        if (!shouldNotify) {
          this._logger.debug('买入信号跳过通知', {
            signalId,
            tokenAddress: signal.token_address
          });
          return;
        }
      } else if (signal.action === 'sell') {
        // 卖出信号过滤
        if (this._eventRecordingConfig.sellSignals === 'none') {
          this._logger.debug('卖出信号已配置不记录，跳过', {
            signalId,
            tokenAddress: signal.token_address
          });
          return;
        }
      }

      // 构建实验信息
      const experimentInfo = {
        id: this._experimentId,
        mode: this._mode,
        name: this._experiment?.experimentName || this._experiment?.config?.name || null,
        blockchain: this._blockchain === 'all' ? 'bsc' : (this._blockchain || this._experiment?.blockchain || 'bsc')
      };

      // 写入事件表
      await this._eventService.createEvent(signal, experimentInfo);

    } catch (notifyError) {
      this._logger.warn('发送信号通知失败', {
        signalId,
        error: notifyError.message
      });
    }
  }

  /**
   * 检查买入信号是否应触发通知
   * 根据配置的 buySignalIndices 决定记录哪些序号的买入信号
   * @private
   * @param {Object} signal - 完整信号数据
   * @param {boolean} isExecuted - 信号是否执行成功
   * @returns {Promise<boolean>} 是否应发送通知
   */
  async _shouldSendBuyNotification(signal, isExecuted) {
    const tokenAddress = (signal.token_address || '').toLowerCase();
    if (!tokenAddress) return false;

    // 从内存状态获取，没有则初始化
    let state = this._tokenBuyNotificationState.get(tokenAddress);
    if (!state) {
      state = await this._initTokenNotificationState(tokenAddress, signal.experiment_id);
    }

    // 安全上限：超过50个信号不再追踪（防内存膨胀）
    if (state.buySignalCount >= 50) {
      return false;
    }

    // 递增买入信号计数
    state.buySignalCount += 1;

    // 根据配置的序号集合判断是否记录
    if (this._eventRecordingConfig.buySignalIndices.has(state.buySignalCount)) {
      return true;
    }

    return false;
  }

  /**
   * 从数据库初始化 token 通知状态（处理引擎重启的情况）
   * @private
   * @param {string} tokenAddress - 代币地址（小写）
   * @param {string} experimentId - 实验ID
   * @returns {Promise<Object>} 通知状态对象
   */
  async _initTokenNotificationState(tokenAddress, experimentId) {
    const state = {
      buySignalCount: 0
    };

    this._tokenBuyNotificationState.set(tokenAddress, state);
    return state;
  }

  /**
   * 解析信号序号字符串为 Set
   * @param {string} str - 如 "1/3" 或 "1/5/10"
   * @returns {Set<number>} 序号集合
   * @private
   */
  _parseSignalIndices(str) {
    if (!str || typeof str !== 'string') {
      return new Set([1, 3]); // 默认值
    }
    const indices = str.split('/')
      .map(s => parseInt(s.trim(), 10))
      .filter(n => !isNaN(n) && n > 0);
    return indices.length > 0 ? new Set(indices) : new Set([1, 3]);
  }

  /**
   * 计算并保存统计数据
   * @private
   * @returns {Promise<void>}
   */
  async _calculateAndSaveStats() {
    if (!this._statsEnabled) return;

    try {
      const { ExperimentStatsService } = require('../../web/services/ExperimentStatsService');
      const statsService = new ExperimentStatsService();

      // 计算统计数据
      const stats = await statsService.calculateExperimentStats(this._experimentId);

      // 保存到数据库
      const supabase = dbManager.getClient();
      const { error } = await supabase
        .from('experiments')
        .update({ stats })
        .eq('id', this._experimentId);

      if (error) {
        throw new Error(`保存统计数据失败: ${error.message}`);
      }

      this._logger.info(this._experimentId, 'Stats', '统计数据已更新', {
        tokenCount: stats.tokenCount,
        totalReturn: stats.totalReturn,
        winRate: stats.winRate
      });

      // 发送电报通知（如果启用）
      // await this._sendStatsNotification(stats); // 暂时关闭统计报告通知

    } catch (error) {
      this._logger.error('计算统计数据失败', { error: error.message });
    }
  }

  /**
   * 发送统计数据通知
   * @private
   * @param {Object} stats - 统计数据
   * @returns {Promise<void>}
   */
  async _sendStatsNotification(stats) {
    if (!this._telegramNotifier) return;

    try {
      // 获取实验名称，提供多个后备选项
      const experimentName = this._experiment?.experimentName ||
                             this._experiment?.config?.name ||
                             `实验 ${this._experimentId?.substring(0, 8)}`;

      await this._telegramNotifier.sendStatsNotification(
        this._experimentId,
        experimentName,
        stats,
        this._mode
      );
    } catch (error) {
      this._logger.warn('发送统计通知失败', { error: error.message });
    }
  }

  /**
   * 检查是否需要统计（虚拟/实盘用）
   * @protected
   * @returns {Promise<void>}
   */
  async _checkAndCalculateStats() {
    if (!this._statsEnabled || !this._statsInterval) return;

    const now = Date.now();
    if (!this._lastStatsTime || now - this._lastStatsTime >= this._statsInterval) {
      await this._calculateAndSaveStats();
      this._lastStatsTime = now;
    }
  }

  /**
   * 检查是否需要统计（回测用）
   * @protected
   * @param {number} virtualTime - 当前虚拟时间戳
   * @returns {Promise<void>}
   */
  async _checkAndCalculateStatsForBacktest(virtualTime) {
    if (!this._statsEnabled || !this._statsInterval) return;

    if (!this._lastStatsTime || virtualTime - this._lastStatsTime >= this._statsInterval) {
      await this._calculateAndSaveStats();
      this._lastStatsTime = virtualTime;
    }
  }

  /**
   * 登记 signal 完整行进进程内缓存（save 后调用；批次 4a）
   * @private
   * @param {string} signalId - 信号ID
   * @param {Object|null} row - INSERT .select() 回读行
   */
  /**
   * LAT-11：异步插入 signal 行（live 关键路径零 DB 等待）。
   * - signalId 用 TradeSignal 构造器已生成的 UUID（`tradeSignal.id`），立即可用于
   *   门层留痕/BP 行/trade.signal_id；
   * - INSERT 在后台跑（失败重试 1 次，仍失败打 SignalRowLost error，不 throw）；
   * - 插入期间/之后到达的 `_updateSignalMetadata` 与 `_updateSignalStatus` 先 await
   *   本表（pending 时等行就绪，失败则跳过写并留 warning），成功时登记 `_signalRowCache`。
   * - 调用方把 `ready` 挂到 `signal._signalRowReady`；`_executeBuyLive/_executeSellLive`
   *   在写 trade 行（有 signal_id 外键）前 await 它（在回执等待之后，通常早已完成）。
   * @returns {{signalId:string, ready:Promise<{ok:boolean, id?:string}>}}
   */
  _enqueueSignalInsert(tradeSignal) {
    if (!this._signalInsertWaits) this._signalInsertWaits = new Map();
    const signalId = tradeSignal.id;
    const saveOnce = async () => {
      try {
        const id = await tradeSignal.save();
        const finalId = id || signalId;
        this._registerSignalRow(finalId, tradeSignal._insertedRow || null);
        return { ok: true, id: finalId };
      } catch (err) {
        return { ok: false, error: err };
      }
    };
    const p = (async () => {
      const first = await saveOnce();
      if (first.ok) return first;
      const logger = this._logger || this.logger;
      if (logger && logger.error) {
        logger.error('信号行异步落库失败（150ms 后重试一次）', { signalId, error: first.error && first.error.message ? first.error.message : String(first.error) });
      }
      await new Promise((r) => setTimeout(r, 150));
      const second = await saveOnce();
      if (!second.ok) {
        const msg = second.error && second.error.message ? second.error.message : String(second.error);
        if (logger && logger.error) logger.error('SignalRowLost', { signalId, error: msg });
      }
      return second;
    })();
    this._signalInsertWaits.set(signalId, p);
    const cleanup = () => {
      if (this._signalInsertWaits && this._signalInsertWaits.get(signalId) === p) {
        this._signalInsertWaits.delete(signalId);
      }
    };
    p.then(cleanup, cleanup);
    return { signalId, ready: p };
  }

  _registerSignalRow(signalId, row) {
    if (!signalId || !row || typeof row !== 'object') return;
    // FIFO 有界防线：极端滞留路径（网络异常 throw 双失败未走到终态 delete）下
    // 最多积压 1024 条，淘汰后自动回退 SELECT 零正确性影响
    if (this._signalRowCache.size >= 1024) {
      this._signalRowCache.delete(this._signalRowCache.keys().next().value);
    }
    this._signalRowCache.set(signalId, row);
  }

  /**
   * 更新信号元数据（用于添加预检查因子等）
   * @private
   * @param {string} signalId - 信号ID
   * @param {Object} additionalMetadata - 要添加的元数据
   * @param {Object} directFields - 直接更新的表字段（非metadata），如 gmgn_security_raw_data
   * @returns {Promise<void>}
   */
  async _updateSignalMetadata(signalId, additionalMetadata, directFields = null) {
    const supabase = dbManager.getClient();

    if (!additionalMetadata || typeof additionalMetadata !== 'object') {
      this._logger.warn('无效的元数据对象', { signalId });
      return;
    }

    // LAT-11：异步 signal INSERT 未完成时先等它；失败则跳过本次写（不误写/不报 SELECT 错）
    if (this._signalInsertWaits && this._signalInsertWaits.has(signalId)) {
      const ins = await this._signalInsertWaits.get(signalId);
      if (!ins || ins.ok !== true) {
        this._logger.warn('信号行未落库，跳过元数据更新', { signalId });
        return;
      }
    }

    // 当前 metadata 基底：进程内缓存命中免 SELECT（批次 4a；命中行由本进程 save 登记，
    // 值与 DB 行一致——实验进程是 signal 行唯一写者）
    const cachedRow = this._signalRowCache.get(signalId);
    let currentMetadata;
    if (cachedRow) {
      currentMetadata = cachedRow.metadata || {};
    } else {
      const { data: currentSignal, error: fetchError } = await supabase
        .from('strategy_signals')
        .select('metadata')
        .eq('id', signalId)
        .single();

      if (fetchError) {
        this._logger.error('获取信号数据失败', { signalId, error: fetchError.message });
        return;
      }
      currentMetadata = currentSignal.metadata || {};
    }

    // 合并 metadata
    const newMetadata = { ...currentMetadata, ...additionalMetadata };

    // 构建更新数据
    const updateData = { metadata: newMetadata };

    // 如果有直接字段需要更新，添加到更新数据中
    if (directFields && typeof directFields === 'object') {
      if (directFields.gmgn_security_raw_data !== undefined) {
        updateData.gmgn_security_raw_data = directFields.gmgn_security_raw_data;
      }
      if (directFields.gmgn_token_info_raw_data !== undefined) {
        updateData.gmgn_token_info_raw_data = directFields.gmgn_token_info_raw_data;
      }
    }

    const { error } = await supabase
      .from('strategy_signals')
      .update(updateData)
      .eq('id', signalId);

    if (error) {
      this._logger.error('更新信号元数据失败', { signalId, error: error.message });
      // 缓存失效：绝不以缓存遮蔽落库失败，下次回退 SELECT
      this._signalRowCache.delete(signalId);
      return;
    }

    // UPDATE 成功才提交缓存（缓存条目与 DB 终态同步）
    if (cachedRow) {
      cachedRow.metadata = newMetadata;
      for (const k of ['gmgn_security_raw_data', 'gmgn_token_info_raw_data']) {
        if (updateData[k] !== undefined) cachedRow[k] = updateData[k];
      }
    }
  }

  // ==================== 交易执行方法（共同逻辑）====================

  /**
   * 执行交易（统一入口）
   * @param {Object} tradeRequest - 交易请求
   * @param {string} tradeRequest.tokenAddress - 代币地址
   * @param {string} tradeRequest.symbol - 代币符号
   * @param {string} tradeRequest.direction - 交易方向 (buy/sell)
   * @param {string|number} tradeRequest.amount - 数量
   * @param {string|number} [tradeRequest.price] - 价格
   * @param {Object} [tradeRequest.metadata] - 元数据
   * @returns {Promise<Object>} 交易结果
   */
  async executeTrade(tradeRequest) {
    const { Trade } = require('../entities');

    // 获取当前持仓
    const portfolio = this._portfolioManager.getPortfolio(this._portfolioId);
    if (!portfolio) {
      throw new Error('投资组合不存在');
    }

    const position = portfolio.positions.get(tradeRequest.tokenAddress.toLowerCase());
    const currentPrice = tradeRequest.price || (position ? position.currentPrice : 0);

    // 创建交易实体 (使用 input/output 模式)
    const isBuy = tradeRequest.direction.toLowerCase() === 'buy';
    const tokenAmount = parseFloat(tradeRequest.amount);
    const price = parseFloat(currentPrice);

    // 计算正确的 input/output 金额
    // 买入: input = BNB金额, output = 代币数量
    // 卖出: input = 代币数量, output = BNB金额
    const inputAmount = isBuy ? (tokenAmount * price) : tokenAmount;
    const outputAmount = isBuy ? tokenAmount : (tokenAmount * price);

    const trade = new Trade({
      experimentId: this._experimentId,
      signalId: tradeRequest.signalId || null,
      tokenAddress: tradeRequest.tokenAddress,
      tokenSymbol: tradeRequest.symbol,
      direction: tradeRequest.direction.toLowerCase(),
      // 买入: BNB -> 代币, 卖出: 代币 -> BNB
      inputCurrency: isBuy ? 'BNB' : tradeRequest.symbol,
      outputCurrency: isBuy ? tradeRequest.symbol : 'BNB',
      inputAmount: String(inputAmount),
      outputAmount: String(outputAmount),
      unitPrice: String(price),
      txHash: tradeRequest.txHash || null,
      metadata: tradeRequest.metadata || {}
    });

    // 调用投资组合管理器执行交易
    let result;
    try {
      result = await this._portfolioManager.executeTrade(
        this._portfolioId,
        tradeRequest.tokenAddress,
        tradeRequest.direction.toLowerCase(),
        tradeRequest.amount,
        currentPrice
      );

      this.logger.info('PortfolioManager.executeTrade 返回', {
        success: result?.success,
        hasPortfolio: !!result?.portfolio,
        error: result?.error || result?.message || 'none'
      });
    } catch (pmError) {
      // PortfolioManager.executeTrade 抛出了异常
      this.logger.error('PortfolioManager.executeTrade 异常', {
        error: pmError.message,
        errorName: pmError.name,
        stack: pmError.stack,
        symbol: tradeRequest.symbol,
        tokenAddress: tradeRequest.tokenAddress,
        amount: tradeRequest.amount,
        price: currentPrice,
        errorCause: pmError.cause,
        pmErrorString: String(pmError)
      });

      // 标记交易为失败
      trade.markAsFailed(pmError.message || '交易执行异常');

      return {
        success: false,
        message: pmError.message || '交易执行异常',
        reason: pmError.message || '交易执行异常',
        error: pmError.message || '交易执行异常'
      };
    }

    // 检查 result 是否存在
    if (!result) {
      this.logger.error('PortfolioManager.executeTrade 返回 null/undefined');
      return {
        success: false,
        message: 'PortfolioManager.executeTrade 返回空值',
        error: 'PortfolioManager.executeTrade 返回空值'
      };
    }

    if (result.success) {
      // 标记交易为成功
      trade.markAsSuccess();

      // 保存交易记录
      await trade.save();
      this._logger.info('交易已执行', {
        tradeId: trade.id,
        direction: tradeRequest.direction,
        symbol: tradeRequest.symbol,
        amount: tradeRequest.amount,
        price: currentPrice
      });

      return {
        success: true,
        tradeId: trade.id,
        trade: trade,
        portfolio: result.portfolio  // 只提取 portfolio，不覆盖 trade
      };
    } else {
      // 标记交易为失败
      const failureReason = result.message || result.reason || result.error || '未知失败原因';
      trade.markAsFailed(failureReason);

      this._logger.error('交易执行失败', {
        symbol: tradeRequest.symbol,
        error: failureReason,
        resultKeys: result ? Object.keys(result) : 'result is null/undefined',
        resultSuccess: result?.success,
        hasMessage: !!result?.message,
        hasReason: !!result?.reason,
        hasError: !!result?.error
      });

      return {
        success: false,
        message: failureReason,
        reason: failureReason,
        error: failureReason
      };
    }
  }

  // ==================== 辅助方法 ====================

  /**
   * 获取原生货币
   * @protected
   * @returns {string} 原生货币符号
   */
  _getNativeCurrency() {
    const tokenConfig = BlockchainConfig.getNativeToken(this._blockchain);
    return tokenConfig?.symbol || 'BNB';
  }

  /**
   * 获取指标
   * @returns {Object} 指标对象
   */
  getMetrics() {
    const portfolio = this._portfolioManager?.getPortfolio(this._portfolioId);

    return {
      engine: {
        id: this._id,
        name: this._name,
        mode: this._mode,
        status: this._status,
        loopCount: this._loopCount,
        blockchain: this._blockchain
      },
      portfolio: portfolio ? {
        totalValue: portfolio.totalValue,
        availableBalance: portfolio.availableBalance,
        totalInvested: portfolio.totalInvested,
        totalPnL: portfolio.totalPnL,
        totalPnLPercentage: portfolio.totalPnLPercentage,
        positionCount: portfolio.positions.size
      } : null,
      summary: this._roundSummary ? {
        totalSignals: this._roundSummary.totalSignals,
        buySignals: this._roundSummary.buySignals,
        sellSignals: this._roundSummary.sellSignals,
        executedTrades: this._roundSummary.executedTrades
      } : null
    };
  }

  /**
   * 获取状态
   * @returns {string} 引擎状态
   */
  getStatus() {
    return this._status;
  }

  /**
   * 创建投资组合快照
   * @protected
   * @returns {Promise<void>}
   */
  async _createPortfolioSnapshot() {
    const portfolio = this._portfolioManager?.getPortfolio(this._portfolioId);
    if (!portfolio) {
      return;
    }

    const supabase = dbManager.getClient();

    const snapshot = {
      experiment_id: this._experimentId,
      snapshot_time: new Date().toISOString(),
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
        timestamp: new Date().toISOString()
      })
    };

    const { error } = await supabase
      .from('portfolio_snapshots')
      .insert([snapshot]);

    if (error) {
      this._logger.error('创建投资组合快照失败', { error: error.message });
    } else {
      this._logger.info('投资组合快照已创建', {
        totalValue: portfolio.totalValue,
        totalPnL: portfolio.totalPnL
      });
    }
  }

  /**
   * 更新实验状态
   * @private
   * @param {string} status - 新状态
   * @returns {Promise<void>}
   */
  async _updateExperimentStatus(status) {
    const supabase = dbManager.getClient();

    const updateData = {
      status,
      updated_at: new Date().toISOString()
    };

    // 切到 running 时写开始时间（对齐 ExperimentFactory.updateStatus 口径，
    // run-engine.js 路径此前漏写导致 started_at=null）；并清掉上一次停机的
    // stopped_at——重启时若不清，running 实验残留 stopped_at < started_at，
    // 统计监控页窗口 end<=start 恒空、详情页 duration 恒负
    if (status === 'running') {
      updateData.started_at = new Date().toISOString();
      updateData.stopped_at = null;
    }

    if (status === 'stopped' || status === 'completed' || status === 'error') {
      updateData.stopped_at = new Date().toISOString();
    }

    const { error } = await supabase
      .from('experiments')
      .update(updateData)
      .eq('id', this._experimentId);

    if (error) {
      this._logger.error('更新实验状态失败', { status, error: error.message });
    }
  }

  /**
   * 计算买入数量
   * @protected
   * @param {Object} signal - 交易信号
   * @returns {string|number} 买入数量
   */
  _calculateBuyAmount(signal) {
    const portfolio = this._portfolioManager.getPortfolio(this._portfolioId);

    // 默认使用可用余额的 20%
    const buyPercentage = signal.buyPercentage || 0.2;
    const amount = portfolio.availableBalance * buyPercentage;

    return amount;
  }

  /**
   * 获取持仓
   * @protected
   * @param {string} tokenAddress - 代币地址
   * @returns {Object|null} 持仓信息
   */
  _getHolding(tokenAddress) {
    const portfolio = this._portfolioManager?.getPortfolio(this._portfolioId);
    if (!portfolio) {
      return null;
    }

    return portfolio.positions.get(tokenAddress.toLowerCase()) || null;
  }

  /**
   * 获取所有持仓
   * @protected
   * @returns {Array} 持仓数组
   */
  _getAllHoldings() {
    const portfolio = this._portfolioManager?.getPortfolio(this._portfolioId);
    if (!portfolio) {
      return [];
    }

    return Array.from(portfolio.positions.values());
  }

  /**
   * 构建投资组合摘要
   * @protected
   * @returns {Object} 投资组合摘要
   */
  _buildPortfolioSummary() {
    const portfolio = this._portfolioManager?.getPortfolio(this._portfolioId);
    if (!portfolio) {
      return {};
    }

    // 兼容处理：PortfolioManager 使用 cashBalance，但某些地方可能期望 availableBalance
    const cashBalance = portfolio.cashBalance || portfolio.availableBalance || 0;

    return {
      totalValue: portfolio.totalValue,
      cashBalance: cashBalance,
      availableBalance: cashBalance, // 兼容性字段
      totalInvested: portfolio.totalInvested || 0,
      totalPnL: portfolio.totalPnL || 0,
      totalPnLPercentage: portfolio.totalPnLPercentage || 0,
      positionCount: portfolio.positions.size,
      positions: Array.from(portfolio.positions.values()).map(p => ({
        tokenAddress: p.tokenAddress,
        symbol: p.symbol,
        amount: p.amount,
        averagePurchasePrice: p.averagePurchasePrice,
        currentPrice: p.currentPrice,
        value: p.value,
        pnl: p.pnl,
        pnlPercentage: p.pnlPercentage
      }))
    };
  }

  // ============ T117 信号源门链（2026-11-05 立法；2026-11-07 自
  // FourMemeWssTradingEngine 搬基类共享——BacktestEngine backtest.signalGateReal
  // 真调链路复用同款单一真相源；this.logger/_experimentId/_cheatCheckService/
  // _buyPointCheckService/_cheatGateAwaitMs/_bpGateAwaitMs/_cheatBlockedTokens/
  // _cheatProjectedTokens/_signalSourceTriggerCounts/_tokenPool/_factorAggregator/
  // _sellingTokens/_buyingTokens 由子类 ctor 保证） ============
  //
  // 因子代（Jev 退役，2026-11-25 用户裁定）：策略包 modules.{cheatCheck,actFrontGate,
  // buyPointCheck} 取因子代键时，service 以 deps.factorMode 注入——AF1 / cheat / BP
  // 三门的结论改由 market-analysis/factor-responders 产出（零 Jev），返回形状与
  // Jev 代同构，本文件四门挂点零分叉。signalGateReal 在因子代下的含义=门链真评估
  // （不再是「真调 Jev」）。

  /** signalGate 腿触发计数查询（per token×legId；进程态重启归零） */
  _sgTriggerCount(tokenAddress, legId) {
    return this._signalSourceTriggerCounts.get(tokenAddress)?.get(legId) ?? 0;
  }

  /** signalGate 腿触发记账 +1（触发即消耗：门拒/超时不返还；signal 落库成功后调）；T370 同时记触发时刻供腿级冷却 */
  _sgRecordTrigger(tokenAddress, legId, nowMs) {
    let m = this._signalSourceTriggerCounts.get(tokenAddress);
    if (!m) {
      m = new Map();
      this._signalSourceTriggerCounts.set(tokenAddress, m);
    }
    m.set(legId, (m.get(legId) || 0) + 1);
    if (Number.isFinite(nowMs)) {
      let t = this._signalSourceLastTriggerAt.get(tokenAddress);
      if (!t) {
        t = new Map();
        this._signalSourceLastTriggerAt.set(tokenAddress, t);
      }
      t.set(legId, nowMs);
    }
  }

  // ============ T203 FP 拒后门内重试（2026-11-21 用户裁定立法）============
  // 「因子过滤不通过之后的重试作为信号触发条件之内的事情（交易策略的一部分，
  // 不作为实验配置的一部分，但是实验引擎要支持）」+「冷却机制是信号触发条件
  // 之间的」——重试不走 T110 发射冷却、不另落信号行、不消耗新触发：FP 拒后
  // pending 挂起，后续 tick 到点以新时刻为锚重评 FP（snapshot 锚=拉取窗末 tick
  // =重评 tick，尾 7s 窗随点火发育自然翻转——案源 bt-v164 0xb6ee…7777 FP28
  // 误拦：t7N=2 被拒，+1s 即 N=4）。重评过=同一信号续跑 actFront→cheat→BP→
  // 执行（入场锚=重评 tick 现价）；Jev 只花在重评通过（真有可能买）的信号上。
  // fpRetry 归策略包 signalGate（缺省 0=零行为）；状态机纯逻辑 FpRetryTracker
  // 零 DB 零网络，时钟注入（实时=Date.now / 回测=tick 虚拟时刻——回测红线）。

  /** 懒初始化 tracker（两引擎共用；常量缺省 2s 间隔/30s 地平线） */
  _fpRetryEnsure() {
    if (!this.__fpRetryTracker) {
      const { FpRetryTracker } = require('./FpRetryTracker');
      this.__fpRetryTracker = new FpRetryTracker();
    }
    return this.__fpRetryTracker;
  }

  /**
   * FP 门拒后的登记点（signalGate 链 FP 拒分支调用；fpRetry 缺省 0=no-op 存量
   * 零变化）。同 token 旧 pending 被覆盖=最新信号接管（单仓语义）。登记即落
   * metadata.fpRetry 骨架段（预算可感知）。
   */
  async _fpRetryOnReject(tokenAddress, strategy, signalId, { nowMs, strategyName, firePriceBnb, signalCreatedAt }) {
    const budget = strategy && strategy.signalGate ? Number(strategy.signalGate.fpRetry) : 0;
    if (!(budget > 0) || signalId == null) return;
    const p = this._fpRetryEnsure().register(tokenAddress, {
      legId: strategy.id, signalId, budget: Number(strategy.signalGate.fpRetry), nowMs, strategyName,
    });
    if (!p) return;
    this.logger.info(this._experimentId, 'FpRetry',
      `${(strategyName || tokenAddress.slice(0, 10))} FP 拒后挂起重试 | budget=${budget} signalId=${String(signalId).slice(0, 8)}`);
    try {
      await this._updateSignalMetadata(signalId, {
        fpRetry: { budget, firePriceBnb: firePriceBnb ?? null, signalCreatedAt: signalCreatedAt ?? null, attempts: [] },
      });
    } catch (e) {
      this.logger.warn(this._experimentId, 'FpRetry', `重试登记留痕失败（已吞） | ${tokenAddress.slice(0, 10)} ${e.message}`);
    }
  }

  /**
   * 重试 tick 主体（两引擎挂点调用；腿对象查现策略集——重启才换策略，查无=丢弃）。
   * @param {(pending)=>void} dispatchResume 重评通过后的续跑发射（引擎各自形状：
   *   实时=_evaluateBuyPath(token,factors,tick,{resume})；回测=同签名+fireTs+inflight）
   * @returns {Promise<boolean>} true=本 tick 已续跑（挂点 return 接管）
   */
  async _fpRetryTick(tokenAddress, token, factors, nowMs, dispatchResume, fpCtx = {}) {
    const tr = this._fpRetryEnsure();
    const st = tr.tickCheck(tokenAddress, nowMs);
    if (!st) return false;
    const p = tr.pendingOf(tokenAddress);
    if (!p) return false;
    // 防重入：重评 await（service 拉数/慢评估）期间下一 tick 到来不得双派发
    // （双跑=双倍预算消耗+潜在双续跑——单仓锁只能挡续跑之后）
    if (!this.__fpRetryInflight) this.__fpRetryInflight = new Set();
    if (this.__fpRetryInflight.has(tokenAddress)) return false;
    this.__fpRetryInflight.add(tokenAddress);
    try {
      return await this.__fpRetryTickInner(tokenAddress, token, factors, nowMs, dispatchResume, fpCtx, tr, st, p);
    } finally {
      this.__fpRetryInflight.delete(tokenAddress);
    }
  }

  /**
   * T203d 重评资格门控纯读：以当刻 factors 复评腿触发条件（strategy.condition
   * =loadStrategies 存的 AST；factors=挂点传入的全量因子表——实时=factorsUpdated
   * 发射物/回测=buildFactorMap(addr, tickTs)，与触发评估同源同表）。翻假/评估
   * 异常 → false（跳过本次重评，保守方向不烧预算不启动下游门链——对齐门链
   * 「条件评估异常 fail-closed 拒」）。腿无 condition（理论不可达：signalGate
   * 腿经 validateLegs 恒有触发条件）→ true 保持 T203 原语义（无门可评）。
   */
  _fpRetryLegConditionPasses(strategy, factors, tokenAddress) {
    if (!strategy || !strategy.condition) return true;
    try {
      if (!this.__fpRetryCondEval) {
        const { ConditionEvaluator } = require('../../strategies/ConditionEvaluator');
        this.__fpRetryCondEval = new ConditionEvaluator();
      }
      return this.__fpRetryCondEval.evaluate(strategy.condition, factors) === true;
    } catch (e) {
      this.logger.warn(this._experimentId, 'FpRetry',
        `腿条件复评异常（保守跳过本次重评） | ${tokenAddress.slice(0, 10)} ${e.message}`);
      return false;
    }
  }

  async __fpRetryTickInner(tokenAddress, token, factors, nowMs, dispatchResume, fpCtx, tr, st, p) {
    if (st.kind === 'expired') {
      tr.clear(tokenAddress);
      try {
        await this._updateSignalMetadata(p.signalId, {
          fpRetry: { budget: st.budget, attempts: st.attempts, ...(p.skips > 0 ? { skipped: p.skips } : {}), expired: true },
        });
      } catch (e) { /* 留痕失败不阻断（行早已 failed 终态） */ }
      return false;
    }
    const strategy = (this._strategyEngine.getAllStrategies() || [])
      .find(s => s.action === 'buy' && s.signalGate && s.id === p.legId);
    if (!strategy) { // 理论上仅重启换策略后发生——旧腿 pending 丢弃
      tr.clear(tokenAddress);
      return false;
    }
    // T203d 重评资格门控（2026-11-22 用户裁定「每一个条件的重试，也是要满足
    // 因子表达式条件的基础上进行的」；案源 GWC 0xb712…7777 bt-v179：FP 第 2 次
    // 重评锚恰落拉升波首 tick，curVs +31.4% 已破腿门 28.5 线=腿条件当刻翻假，
    // 重评两头皆死路——FP 拒=白烧一发预算 / FP 过=被 BP 统一位置门（≤+28.5
    // 已拉离拒）拦下还白烧 cheat/BP Jev 配额）。翻假=跳过本次重评：不烧预算、
    // pending 保留（30s 地平线照旧兜底终态），条件回真的下一个到点 tick 照常
    // 评。刻意不做成「翻假即终态」：T203 案源 0xb6ee 形状=FP 证据发育期价格
    // 快速上移、腿条件短暂翻假是常态，终态会把 T203 的救回面砍掉。
    if (this._fpRetryLegConditionPasses(strategy, factors, tokenAddress) === false) {
      tr.noteSkip(tokenAddress);
      this.logger.debug(this._experimentId, 'FpRetry',
        `${(p.strategyName || tokenAddress.slice(0, 10))} 腿条件当刻已翻假——跳过本次 FP 重评（不烧预算）| skipped=${p.skips}`);
      return false;
    }
    // 重评（锚=当前时刻：实时无 anchorMs=拉到最新 tick；回测 anchorMs=虚拟时刻截窗）
    const faState = this._factorAggregator.getTokenState(tokenAddress);
    let fpPass;
    let fpReason;
    let gateLayerEval = null;
    if (this._gateLayerUnified === true) {
      // T253 统一门层：重评走同一编排器——以重评 tick 因子重分类（T203d「以当刻为准」）并
      // **带类型 policy**（修存量不一致 F6：此前重评调 _factorGateEvaluate 不带 pointTypePolicy，
      // 豁免类型〔黄金坑 cheatOnly+差集 / 独舞差集〕的重评按全臂评、比首评更严）；同一份
      // 快照四门恒算、五段一次落痕；FP 有效拒才耗预算，过则把本次评估带给续跑（零二次取数）。
      const _ptInfo = this._classifyPointType(factors);
      gateLayerEval = await this._gateLayerEvaluate(tokenAddress, token, faState, p.signalId, strategy, factors, {
        firePriceBnb: factors.currentPriceBnb || 0,
        strategyName: p.strategyName,
        signalCreatedAt: nowMs,
        pointTypePolicy: _ptInfo ? _ptInfo.policy : null,
        fireFactors: factors,
        pointTypeInfo: _ptInfo,
        ...fpCtx,
      });
      // 刻意不在这里覆写 metadata.pointType：重评仍拒=信号终态，类型留痕保持触发时刻的
      // 分类（与旧链一致——按类型统计的口径不随重评漂移）；本次重评所用的类型随
      // gateLayer.pointType 留痕。重评通过→续跑路径照旧重分类并覆写（成交挂钩
      // markBoughtByPointType 依赖续跑时刻的分类）
      fpPass = !(gateLayerEval.primary && gateLayerEval.primary.gate === 'fp');
      fpReason = fpPass ? null : `因子门拒买（${gateLayerEval.sections.factorCheck.reason}）`;
    } else {
      const gate = await this._factorGateEvaluate(tokenAddress, token, faState, p.signalId, {
        firePriceBnb: factors.currentPriceBnb || 0,
        strategyName: p.strategyName,
        signalCreatedAt: nowMs,
        fireFactors: factors,
        ...fpCtx,
      });
      fpPass = gate.pass === true;
      fpReason = fpPass ? null : gate.reason;
    }
    const rec = tr.recordResult(tokenAddress, fpPass, fpReason, nowMs);
    if (!rec) return false;
    try {
      await this._updateSignalMetadata(p.signalId, {
        fpRetry: { budget: p.budget, attempts: rec.attempts, ...(p.skips > 0 ? { skipped: p.skips } : {}), ...(rec.exhausted ? { exhausted: true } : {}) },
      });
    } catch (e) { /* 同上 */ }
    if (rec.pass) {
      this.logger.info(this._experimentId, 'FpRetry',
        `${(p.strategyName || tokenAddress.slice(0, 10))} FP 重评通过（第 ${rec.attempts.length} 次）→ 续跑门链`);
      // signalRegisteredAt（T265 续二）=原信号的登记时刻（两引擎各自的时钟）：续跑成交点的
      // 「买入点位时刻」锚。两引擎续跑都重建 signal（回测 fireTs=重评 tick；实时 _evaluateBuyPath
      // 每次调用 signal.timestamp=new Date()=重试时刻），不带回去则 entryActTotalBnb30s 锁存到
      // 重试时刻的 30s 窗（2026-12-04 修实时侧漏消费——此前注释称「实时持原 signal 对象不消费」不实）
      dispatchResume({ strategy, signalId: p.signalId, ...(gateLayerEval ? { gateLayer: gateLayerEval } : {}), signalRegisteredAt: p.registeredAt });
      return true;
    }
    this.logger.info(this._experimentId, 'FpRetry',
      `${(p.strategyName || tokenAddress.slice(0, 10))} FP 重评仍拒（剩 ${rec.remaining} 次）${rec.exhausted ? '——预算耗尽终态' : ''}`);
    return false;
  }

  /**
   * 触发耗尽腿排除集（T117 阶梯接棒）：signalGate 且计数 ≥ maxTriggers 的腿 id
   * Set，传 evaluate 第 6 参（跳过=次腿顶上）；非 signalGate 腿恒在集外。
   * 返回 null=无排除（evaluate 短路零开销）。
   */
  _signalGateExcludedIds(tokenAddress, nowMs) {
    const counts = this._signalSourceTriggerCounts.get(tokenAddress);
    if (!counts || counts.size === 0) return null;
    const lastAtMap = this._signalSourceLastTriggerAt.get(tokenAddress);
    const excluded = new Set();
    for (const s of this._strategyEngine.getAllStrategies()) {
      if (!s.signalGate) continue;
      if ((counts.get(s.id) ?? 0) >= (s.signalGate.maxTriggers ?? 1)) { excluded.add(s.id); continue; }
      const cdSec = Number(s.signalGate.triggerCooldownSec);
      if (Number.isFinite(cdSec) && cdSec > 0 && lastAtMap && Number.isFinite(nowMs)) {
        const last = lastAtMap.get(s.id);
        if (last != null && nowMs - last < cdSec * 1000) excluded.add(s.id);
      }
    }
    return excluded.size > 0 ? excluded : null;
  }

  /**
   * T132 signalGate 触发腿 per-tick 评估排除集：全部**非** signalGate 买腿 id
   * 数组（per-tick 路径只评触发腿，legacy 腿防提前触发绕 debounce——混合腿实验
   * 下 legacy 腿行为 bit 不变）。返回 null=实验无 signalGate 买腿（per-tick 挂点
   * 快速 no-op）；空数组=全 signalGate（不排除）。
   *
   * 动机（ea78 t0 案）：买腿 debounce 是「burst 内每 tick 重置 + fire 时以 fire
   * 时刻最新状态重读因子」语义——对真窗只有单笔 tick 的极早触发形状结构性失明
   * （n=7 +21.6% 与 n=8 +27.8% 同秒到达合并进同一 burst，fire 时因子已含 n=8 →
   * curVs 破 27.5 线翻假，t0 立法点位被吃掉；实时引擎同形状同样 miss）。signalGate
   * 腿自带触发即消耗（maxTriggers）+ T110 发射节流 + cheat/BP 门链 fail-closed
   * 兜底，debounce 的防毛刺职能对触发腿冗余 → 触发腿绕过 debounce per-tick 评估；
   * legacy 腿（condition+直调链）不受影响照走 debounce。
   *
   * 进程级缓存（loadStrategies 后策略集不变；首次调用在买腿评估挂点=策略必已装载）。
   */
  _signalGatePerTickExcludedIds() {
    if (this._sgPerTickExcludedIds !== undefined) return this._sgPerTickExcludedIds;
    let has = false;
    const ids = [];
    for (const s of this._strategyEngine.getAllStrategies()) {
      if (s.action !== 'buy') continue;
      if (s.signalGate) has = true;
      else ids.push(s.id);
    }
    // Set（与 _signalGateExcludedIds 同型）：StrategyEngine.evaluate
    // excludeStrategyIds 消费 .has——数组在此 TypeError（T132b 回测首跑实锤）
    this._sgPerTickExcludedIds = has ? new Set(ids) : null;
    return this._sgPerTickExcludedIds;
  }

  /**
   * cheat 拉黑硬拒共用段（CD158 条件版与 T117 二元版共用）：拉黑+清仓+signal
   * failed。nowMs：清仓 factors 时刻——生产缺省 Date.now()；回测 signalGateReal
   * 链路传信号 fire 虚拟时刻（前视红线）。
   * res：service 判定原文（grade/reasons/levels/buckets…）——在场时拒前先落
   * signal metadata.cheatCheck 段（与放行 info 同构；拒行可观测性——2026-11-07
   * 用户要求拒因给具体通道/档位，此前拒路径只落 execution_reason 一值）。
   */
  async _cheatGateHardReject(tokenAddress, token, signalId, reasonCodes, nowMs = Date.now(), res = null) {
    if (res) await this._updateSignalMetadata(signalId, { cheatCheck: this._cheatGateInfo(res) });
    this._cheatBlockedTokens.add(tokenAddress);
    this.logger.warn(this._experimentId, 'CheatGate',
      `🚫 作弊盘门拉黑 | ${token.symbol || tokenAddress.slice(0, 10)} ${tokenAddress} [${reasonCodes}]`);
    await this._cheatExitPosition(tokenAddress, 'cheat 判定', nowMs);
    await this._updateSignalStatus(signalId, 'failed',
      { message: `作弊盘门拒买: cheat [${reasonCodes}]`, reason: 'cheat_gate_cheat' });
    return { pass: false, reason: `作弊盘门拒买（cheat 拉黑+持仓清仓联动 [${reasonCodes}]）` };
  }

  /**
   * service 判定原文 → signal metadata.cheatCheck 段（放行 info 与拒路径共用形状）。
   * T253 起单一出口在 core/gate-layer.js cheatGateInfo（统一门层决策核同款）——此处薄委托。
   */
  _cheatGateInfo(res) {
    return GL.cheatGateInfo(res);
  }

  /**
   * BP67（2026-11-10 用户裁定）：cheat 门 burst 判定 → BP activity_level burst
   * 输入桶。「cheat 模块给 burst，买入检查给 low，非常明显的矛盾……不要重复
   * 检测，把 burst 信息输入到买入检查模块，活跃度给新增一个选项：burst，这个
   * 选项不 block 买入」——BP 不重复检测 burst（CD380「不重复」同思路），采信
   * 上游 sbw（levels.stallBurstWave==1，D3.x 二桶题）；ba5e 案（v100 07:52 两行
   * cheat sbw=burst 豁免放行 vs BP act low(0.9) activity_gate 拒）。无 levels
   * （跳过/故障/超时放行进 BP 的 info）=无 burst 证据返 null——BP act 照常判
   * （宁拦不冒充，与上游 fail 方向一致）。
   */
  _cheatBurstForBp(cheatInfo) {
    if (!cheatInfo || !cheatInfo.levels || cheatInfo.levels.stallBurstWave !== 1) return null;
    const an = cheatInfo.anchors || {};
    return {
      source: 'cheat', sbw: 1,
      maxGapSec: an.burstMaxGapSec ?? null,
      waveBuyBnb: an.burstWaveBuyBnb ?? null,
      waveWallets: an.burstWaveWallets ?? null,
      exitVsLaunchPct: an.burstExitVsLaunchPct ?? null,
      // D3.67/CD397 单段绑定十键 additive 透传（2026-11-11 用户四条裁定——跨度/
      // 尘埃/流向/位置四判轴事实；旧全窗波两键语义不动=strongbacker 口径保护）
      lastGapSec: an.burstLastGapSec ?? null,
      exitWaveBuyBnb: an.burstExitWaveBuyBnb ?? null,
      exitWaveWallets: an.burstExitWaveWallets ?? null,
      secSinceWaveEnd: an.burstSecSinceWaveEnd ?? null,
      waveWalletNetBnb: an.burstWaveWalletNetBnb ?? null,
      waveSellBackPct: an.burstWaveSellBackPct ?? null,
      waveWalletAvgBnb: an.burstWaveWalletAvgBnb ?? null,
      waveWalletMedianBnb: an.burstWaveWalletMedianBnb ?? null,
    };
  }

  /**
   * 因子过滤门层·统一编排（T253，2026-11-28 用户裁定三层模型归位）——仅**全因子代包**
   * （`_gateLayerUnified`：cheatCheck/actFrontGate/buyPointCheck 三模块皆因子代 ∧ 启用）走本
   * 入口；Jev 代 / 混代包仍走下方四个旧挂点（回滚基线，逐字不动）。
   *
   * 用户裁定「每一个信号都要计算所有的因子过滤门……只是不同的 pointType 激活的门并不一致」
   * +「共用一次取数，并且不要有任何数据库取数，都应该是使用内存中的 ticks」：
   *   ① 取数**一次**（BuyPointCheckService.prepareGateLayer：settle → 内存行环/tick 索引 → 快照；
   *      零 DB 读）；
   *   ② 按 pointType policy 激活集裁剪（T447）：只计算本类型使用的门——FP（pruneInactiveArms
   *      只算激活臂）+ 活跃度门 AF3（actFront≠pass）+ 作弊门 CF1（cheatCheck≠skip）+ BP 塞单门
   *      （buyPoint≠skip）+ TPA 持仓门（tpaCheck=active ∧ FP 有效通过惰性算）；未使用的门不调服务、
   *      不落门行/不留 computed；
   *   ③ 结论 = pointType 激活集下的链序首个有效拒（core/gate-layer.js decideGateLayer：
   *      四个旧挂点的有效结论逐条转录，决策逐位一致——_test_gate_layer C 段穷举对拍）；
   *   ④ 一次写六段（factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint 恒在场 + gateLayer
   *      层汇总）+ tpaFactors 快照（仅 assessed）+ 终态；副作用（FA 投影 / BP 落行 /
   *      burst 资格）与旧挂点同规则。
   * 续跑（ctx 无、opts.resume.gateLayer 在场）由调用方直传重评结果，零二次取数。
   * @param {Object} strategy 触发腿（bpPassLevels 取 signalGate.bpPassLevels）
   * @param {Object} ctx { anchorMs?, firePriceBnb, strategyName, signalCreatedAt, pointTypePolicy, fireFactors,
   *   pointTypeInfo? }（pointTypeInfo=本次评估所用的分类结果，落 gateLayer.pointType）
   * @returns {Promise<{pass:boolean, reason:string|null, primary:{gate,code}|null,
   *   t189SbwBurst:boolean, activation:Object, gateLayer:Object, sections:Object}>}
   */
  async _gateLayerEvaluate(tokenAddress, token, faState, signalId, strategy, factorResults, ctx = {}) {
    latencyTrace.markActive(tokenAddress, 'gateStartAt');
    const bpSvc = this._buyPointCheckService;
    const cheatSvc = this._cheatCheckService;
    const activation = GL.resolveGateActivation(ctx.pointTypePolicy);
    // T447 按 pointType 激活集裁剪：只计算本类型使用的门（未使用的门不调服务、不落门行）
    const usage = GL.gateUsage(activation);
    const anchorMs = Number.isFinite(ctx.anchorMs) && ctx.anchorMs > 0 ? ctx.anchorMs : null;
    const sym = token.symbol || tokenAddress.slice(0, 10);
    const meta = {
      address: token.token,
      symbol: token.symbol || null,
      name: token.name || null,
      platform: token.platform || faState?.platform || null,
      createdAtMs: token.createdAt ? token.createdAt * 1000 : null,
      // creator 取内存（TokenPool 记录 / FA state）——门层零 DB 读，不查 wss_events 兜底
      creatorAddress: token.creatorAddress || (faState && faState.creatorAddress) || null,
      totalSupply: faState?.totalSupply ?? null,
    };
    const context = {
      experimentId: this._experimentId, signalId,
      signalCreatedAt: ctx.signalCreatedAt ?? null,
      firePriceBnb: ctx.firePriceBnb ?? null,
      strategyName: ctx.strategyName ?? null,
    };

    // ① 取数一次（实时=collector 行环 _cheatRingPull / 回测=tick 索引 memPullTicksFromIndex）
    const prep = await bpSvc.prepareGateLayer(tokenAddress, meta, context, {
      pullTicks: (t, a) => this._gateLayerPullTicks(t, a),
      ...(anchorMs ? { anchorMs } : {}),
    });
    latencyTrace.markActive(tokenAddress, 'prepareDoneAt');
    const prepOk = prep.ok === true;

    // ② 按 pointType 激活集裁剪调用（T447：只算 usage 门；未使用的门不调服务不落门行）。
    //    FP：类型直通且无显式臂 → 不计算；作弊类/臂差集=旧挂点同款过滤入参（门行三元组由纯函数收口）
    let fp = null;
    let af = null;
    let cheat = null;
    let bp = null;
    if (prepOk && usage.fp) {
      fp = await bpSvc.evaluateFactorPreBuy(tokenAddress, meta, context, {
        prebuilt: prep,
        ...(activation.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
        ...(activation.fp !== 'skip' && activation.fpExempt.length ? { armExempt: activation.fpExempt } : {}),
        // T253b：skip+显式激活臂集（factorCheckArmActivate）——反作弊识别臂唯一激活通道（替换式：只拦 allow 内臂码）
        // T286：按 fp 模式分派——此前不分成见就传 armAllow，全臂链类型（unfired，T282 起）带激活清单时
        //   ①因子门评估抛 TypeError 被 fail-open 放行 ②即便不崩也是常规臂链被整条替换；现全臂链/cheatOnly
        //   类型改走 armAdd（叠加式：常规臂链照常 + 显式激活臂并入有效拦截集）
        ...(activation.fp === 'skip' && activation.fpActiveArms.length ? { armAllow: activation.fpActiveArms } : {}),
        ...(activation.fp !== 'skip' && activation.fpActiveArms.length ? { armAdd: activation.fpActiveArms } : {}),
        // T376/T447 因子门按需裁剪：只算当前 policy 会激活/拦截的臂与常规臂链（未激活臂不算不展示）
        pruneInactiveArms: true,
        trendFactors: ctx.fireFactors,
      });
    }
    if (prepOk) {
      latencyTrace.markActive(tokenAddress, 'fpDoneAt');
      if (usage.af && this._actFrontGateEnabled === true) {
        af = await cheatSvc.evaluateActFront(tokenAddress, meta, context, { prebuilt: prep });
      }
      latencyTrace.markActive(tokenAddress, 'afDoneAt');
    }
    if (usage.cheat) {
      try {
        cheat = await cheatSvc.gateBuyPoint(tokenAddress, {}, { experimentId: this._experimentId, signalId }, {});
      } catch (e) {
        cheat = { status: 'fail', reason: 'factor_error' };
      }
    }
    latencyTrace.markActive(tokenAddress, 'cheatDoneAt');
    // ②b TPA 持仓因子门（惰性：仅 policy 激活 ∧ FP 有效通过才计算——资源只在信号上消耗；
    //     取数独立于门层快照：live=内存 tick 缓冲 / 回测=内存钱包索引，信号时刻零 DB）
    let tpa = null;
    if (activation.tpa === 'active' && GL.fpEffectivePass({ activation, prep, fp })) {
      const tpaSvc = this._tpaGateService;
      if (!tpaSvc) {
        tpa = { status: 'fail', reason: 'tpa_service_absent', lines: null };
      } else {
        try {
          // asOfMs=回测虚拟锚；null（实时）=service 内取墙钟——编排器决策路径禁 Date.now（D8e 锁）
          tpa = await tpaSvc.evaluate({ tokenAddress, faState, asOfMs: anchorMs });
        } catch (e) {
          tpa = { status: 'fail', reason: String(e?.message || e), lines: null };
        }
      }
    }

    // BP 计划：到达（前四门无有效拒）∧ 全门才落行；未使用 BP（buyPoint=skip）不计算不出行
    const plan = GL.gateLayerBpPlan({ activation, prep, fp, tpa, af, cheat });
    if (prepOk && usage.bp) {
      bp = await bpSvc.evaluateFactorBp(prep, context, { stuffingOnly: plan.stuffingOnly, writeRow: plan.writeBpRow, ...(this._isLive === true ? { deferWriteRow: true } : {}) });
    }
    latencyTrace.markActive(tokenAddress, 'bpDoneAt');

    // ③ 激活集决策
    const sg = (strategy && strategy.signalGate) || null;
    const passLevels = Array.isArray(sg && sg.bpPassLevels) && sg.bpPassLevels.length > 0
      ? sg.bpPassLevels : ['good', 'neutral'];
    const dec = GL.decideGateLayer({ activation, prep, fp, tpa, af, cheat, bp, passLevels });

    // ④ 落痕：一次写六段（factorCheck/tpaGate/actFrontGate/cheatCheck/buyPoint 恒在场
    //    + gateLayer 层汇总）+ 终态 + FA 投影；tpaFactors 快照仅 assessed 才写
    //    （TPAPre_* 键名与旧体系全兼容，signals 页 tpaFactors 块零改动）
    const gateLayer = GL.buildGateLayerSection({
      activation, prep, rows: dec.sections.factorCheck.gates, primary: dec.primary, pass: dec.pass,
      pointTypeInfo: ctx.pointTypeInfo || null,
    });
    if (signalId) {
      const { buildTpaFactorsSnapshot } = require('../../market-analysis/tpa-gate');
      const metaUpdate = { ...dec.sections, gateLayer };
      const tpaSnap = buildTpaFactorsSnapshot(tpa);
      if (tpaSnap) metaUpdate.tpaFactors = tpaSnap;
      try {
        // 2026-12-16 执行提速 P0-6：五段门层留痕不阻塞下单（排队写；终态写前等待落库）
        this._queueSignalMetadataWrite(signalId, metaUpdate);
      } catch (updateError) {
        this.logger.warn(this._experimentId, 'SignalGate', `更新信号元数据失败 | ${sym} ${updateError.message}`);
      }
    }
    if (dec.statusUpdate) {
      await this._updateSignalStatus(signalId, 'failed', dec.statusUpdate);
    }
    if (dec.faProjection) {
      try {
        require('../../services/FourMemeFactorAggregator').setFactorPreBuyFactors(tokenAddress, dec.faProjection);
      } catch (projectionError) {
        this.logger.warn(this._experimentId, 'SignalGate',
          `因子门 FA 投影失败（已吞） | ${tokenAddress.slice(0, 10)} ${projectionError.message}`);
      }
    }
    const sm = gateLayer.summary;
    this.logger.info(this._experimentId, 'SignalGate',
      `🧮 因子过滤门层 ${gateLayer.v} | ${sym} ${dec.pass ? '放行' : `拒 ${dec.primary ? dec.primary.code : '?'}`}`
      + ` · ${sm.total} 门/激活 ${sm.activated}/命中 ${sm.hit}/拦 ${sm.blocked}`
      + (prepOk ? ` · 锚窗 ${prep.pull.anchorTickCount} ticks` : ` · 取数 ${prep.status}${prep.reason ? `(${prep.reason})` : ''}`));
    if (dec.primary && dec.primary.gate === 'fp') {
      this.logger.info(this._experimentId, 'SignalGate', `因子门拒买 | ${sym} ${dec.sections.factorCheck.reason}`);
    } else if (dec.primary && dec.primary.gate === 'tpa') {
      const t = dec.sections.tpaGate;
      this.logger.info(this._experimentId, 'SignalGate',
        `TPA 持仓门拒买 | ${sym} ${t.code}（score ${t.score ?? '-'} / ratio ${t.ratioInfinite ? '∞' : (t.ratio ?? '-')} / holders ${t.holdersAnalyzed}）`);
    } else if (dec.primary && dec.primary.gate === 'af') {
      const a = dec.sections.actFrontGate;
      this.logger.info(this._experimentId, 'SignalGate',
        `前置活跃度门拒买 | ${sym} act=${a.act} sbw=${a.sbw ?? '-'} wash=${a.wash ?? '-'} path=${a.path}`);
    } else if (dec.primary && dec.primary.gate === 'cheat') {
      this.logger.warn(this._experimentId, 'CheatGate', `作弊门拒买 | ${sym} grade=${dec.sections.cheatCheck.grade}`);
    } else if (dec.primary && dec.primary.gate === 'bp' && dec.statusUpdate) {
      this.logger.info(this._experimentId, 'SignalGate', dec.statusUpdate.message);
    }
    return {
      pass: dec.pass, reason: dec.reason, primary: dec.primary, t189SbwBurst: dec.t189SbwBurst,
      activation, gateLayer, sections: dec.sections,
    };
  }

  /**
   * T117 信号源门链·作弊门——**因子代挂点**（Jev 退役 T241 Phase 4，2026-11-26 用户
   * 指令「因子路径里为 Jev 留的竞速、粘滞接线请清理」）：纯计算每信号现评。
   * 不做的事（= Jev 代挂点 _cheatGateEvaluateBinary 后半段的整部状态机接线）：
   * awaitMs 竞速与迟到结果消费 / 拉黑 Set 与持仓清仓联动 / 重检翻案
   * （signalGate.recheckCondition 不求值——该字段只服务 Jev 代）/ CD381
   * almost_launch 重锚 / FA cheat 键投影（因子代下 56 键不投影恒 null——条件串
   * 引用须带 IS NULL 臂）。
   * 语义：grade=cheat/unhealthy = **本信号**拒（per-signal，与因子门同构，不落任何
   * 进程态）；healthy 放行进 BP；无 grade（判定异常 / 检测层故障）fail-open 放行
   * 进 BP（BP 门 fail-closed 兜底，与 Jev 代同向）。policy 直通与 service 缺席两道
   * 前置检查与 Jev 代共用（_cheatGateEvaluateBinary 顶部）。
   */
  async _cheatGateFactorEvaluate(tokenAddress, token, signalId) {
    let res;
    try {
      res = await this._cheatCheckService.gateBuyPoint(tokenAddress, {},
        { experimentId: this._experimentId, signalId }, {});
    } catch (e) {
      this.logger.warn(this._experimentId, 'SignalGate',
        `作弊门异常放行 | ${token.symbol || tokenAddress.slice(0, 10)} ${e?.message || e}`);
      return { pass: true, info: { status: 'error', reason: e?.message || String(e) } };
    }
    if (!res || !res.grade) {
      return { pass: true, info: res || { status: 'unknown' } };
    }
    if (res.grade === 'cheat' || res.grade === 'unhealthy') {
      const reasonCodes = (res.reasons || []).map((r) => r.code).join(',');
      if (signalId) {
        await this._updateSignalMetadata(signalId, { cheatCheck: this._cheatGateInfo(res) });
        await this._updateSignalStatus(signalId, 'failed',
          { message: `作弊门拒买: ${res.grade} [${reasonCodes}]`, reason: `cheat_gate_${res.grade}` });
      }
      return { pass: false, reason: `作弊门拒买（${res.grade} [${reasonCodes}]）` };
    }
    return { pass: true, info: this._cheatGateInfo(res) };
  }

  /**
   * T117 信号源门链·作弊门（二元版，与 _cheatGateEvaluate 条件表达式版并列）：
   * grade 直接决策不走腿表达式——unhealthy 拒（cheatRecheck=true 下个买信号
   * 自动重判；=false service 侧粘滞秒回拒省配额）；cheat=拉黑+清仓+硬拒；
   * 检测层故障 fail-open 放行进 BP（BP 门 fail-closed 全拒正是下游兜底）。
   * grade 均投影 FA（cheat 键快照/卖腿可消费）。
   * **CD381 重判条件表达式化（2026-11-08 用户裁定）**：signalGate.recheckCondition
   * （FA 因子表达式，fire 因子表评估）真 → gateBuyPoint 带 forceRecheck——
   * 绕 service 拉黑秒回/粘滞秒回真调重判（主键 preCheatResult=上次 grade 字符串、
   * priceBackToAlmostLaunch=自上次评估价格回到过 almost_launch≤+10%）；重检
   * 不再判 cheat → service _maybeUnblock 解除拉黑+引擎侧 Set 同步解除（含 cheat
   * 翻案）。表达式评估异常 warn+按假（保守不重检——表达式错误是配置问题，
   * loadStrategies 三防线已拦键集外因子，此处兜运行期异常）。
   * 每次评估点（含秒回）FA.markCheatGateEvaluated 重锚 almost_launch 窗
   * （检测后价格轨迹从该点重新起算）。
   * @param {Object} signalGate 腿归一化 signalGate 段（cheatRecheck/recheckCondition）
   * @param {Object} [ctx] { anchorMs, factorResults }——anchorMs=回测 as-of 锚
   *   （backtest.signalGateReal 链路传信号 fire 虚拟时刻；生产不传=service DB
   *   tail「最新」现状语义）；factorResults=fire 因子表（recheckCondition 评估
   *   与重锚 vsLaunch 取值）
   */
  async _cheatGateEvaluateBinary(tokenAddress, token, faState, signalId, signalGate, ctx = {}) {
    // T216 类型级门控：cheatCheck='skip' → 跳 16 题 Jev 判定（引擎拉黑短路在门链
    // 外层=保留；unhealthy 重判语义随 skip 一并跳过）
    if (ctx.pointTypePolicy && ctx.pointTypePolicy.cheatCheck === 'skip') {
      const info = { status: 'policy_pass', policy: 'cheatCheck:skip', levels: { stallBurstWave: null } };
      if (signalId) {
        try { await this._updateSignalMetadata(signalId, { cheatCheck: info }); } catch (e) {
          this.logger.warn(this._experimentId, 'SignalGate', `更新信号元数据失败 | ${token.symbol || tokenAddress.slice(0, 10)} ${e.message}`);
        }
      }
      return { pass: true, info };
    }
    if (!this._cheatCheckService || !this._cheatCheckService.enabled) {
      // 配置矛盾（signalGate 腿在跑但策略包 modules.cheatCheck 缺席）——检测层
      // 不可用不拦买点，fail-open 放行进 BP（cheatCheckCondition 版 skipped 同向；warn 留痕）
      this.logger.warn(this._experimentId, 'SignalGate',
        `信号源门链腿在跑但策略包 modules.cheatCheck 缺席（作弊门跳过放行进 BP） | ${token.symbol || tokenAddress.slice(0, 10)}`);
      return { pass: true, info: { status: 'skipped', reason: 'service_disabled' } };
    }
    // 因子代（Jev 退役；T241 Phase 4）：走独立挂点——本方法后半段（CD381 重判条件
    // 求值 / awaitMs / 重检翻案 / almost_launch 重锚 / FA cheat 键投影 / 拉黑+清仓 /
    // 迟到结果消费）是 Jev 判定状态机的接线，因子路径不进入
    if (this._cheatCheckService.factorMode === true) {
      return this._cheatGateFactorEvaluate(tokenAddress, token, signalId);
    }
    const meta = {
      address: token.token,
      symbol: token.symbol || null,
      name: token.name || null,
      platform: token.platform || faState?.platform || null,
      createdAtMs: token.createdAt ? token.createdAt * 1000 : null,
      creatorAddress: token.creatorAddress || null,
      totalSupply: faState?.totalSupply ?? null,
    };
    // CD381 重判条件评估（fire 因子表；异常按假=保守不重检，warn 留痕）
    let recheckDue = false;
    const _recheckCond = signalGate.recheckCondition;
    if (_recheckCond && ctx.factorResults) {
      try {
        const { ConditionEvaluator: _CE } = require('../../strategies/ConditionEvaluator');
        const _ev = new _CE();
        recheckDue = _ev.evaluate(_ev.parseCondition(_recheckCond), ctx.factorResults) === true;
      } catch (e) {
        this.logger.warn(this._experimentId, 'SignalGate',
          `重判条件评估异常按假（不重检） | ${token.symbol || tokenAddress.slice(0, 10)} ${e?.message || e}`);
        recheckDue = false;
      }
    }
    let res;
    try {
      res = await this._cheatCheckService.gateBuyPoint(tokenAddress, meta,
        { experimentId: this._experimentId, signalId },
        {
          awaitMs: this._cheatGateAwaitMs, recheckUnhealthy: signalGate.cheatRecheck === true,
          ...(recheckDue ? { forceRecheck: true } : {}), // CD381：绕拉黑/粘滞秒回真调重判
          ...(Number.isFinite(ctx.anchorMs) && ctx.anchorMs > 0 ? { anchorMs: ctx.anchorMs } : {}),
          // T217 观测级门控：pointType 规则集（g23=现行；g23NoSlowGrind=retail 差集；
          // 服务侧缺省 g23 零变化）
          ...(ctx.pointTypePolicy && ctx.pointTypePolicy.cheatCheck
            && ctx.pointTypePolicy.cheatCheck !== 'skip'
            ? { ruleset: ctx.pointTypePolicy.cheatCheck } : {}),
        });
    } catch (e) {
      this.logger.warn(this._experimentId, 'SignalGate',
        `作弊门异常放行 | ${token.symbol || tokenAddress.slice(0, 10)} ${e?.message || e}`);
      return { pass: true, info: { status: 'error', reason: e?.message || String(e) } };
    }

    // CD381 重锚：评估点重置 almost_launch 窗（fire 时刻现价起算——锚数据
    // 锚定 fire 时点 anchorMs，非完成时刻；fail/insufficient 无 grade 不重锚，
    // 重检窗保持武装下轮信号自动重试）
    const _vsLaunchAtFire = Number.isFinite(ctx.factorResults?.currentVsLaunchPct)
      ? ctx.factorResults.currentVsLaunchPct : null;

    if (res && res.grade) {
      require('../../services/FourMemeFactorAggregator')
        .markCheatGateEvaluated(tokenAddress, _vsLaunchAtFire);
      if (res.unblocked === true) {
        // CD381 翻案：重检不再判 cheat → service 已解除拉黑，引擎侧 Set 同步解除
        this._cheatBlockedTokens.delete(tokenAddress);
        this.logger.warn(this._experimentId, 'CheatGate',
          `♻️ 作弊盘拉黑解除（almost_launch 重检不再判 cheat） | ${tokenAddress.slice(0, 10)} grade=${res.grade}`);
      }
      this._projectCheatFactors(tokenAddress, res);
      const reasonCodes = (res.reasons || []).map((r) => r.code).join(',');
      if (res.grade === 'cheat') {
        const _nowMs = Number.isFinite(ctx.anchorMs) && ctx.anchorMs > 0 ? ctx.anchorMs : Date.now();
        return this._cheatGateHardReject(tokenAddress, token, signalId, reasonCodes, _nowMs, res);
      }
      if (res.grade === 'unhealthy') {
        // 唯一非拉黑级硬拒档：signal failed；cheatRecheck=true 下个买信号重判、
        // =false 下个买信号粘滞秒回（service 侧同判拒，零 Jev 配额）。
        // 拒前先落 cheatCheck 段（拒行可观测性：通道/档位明细进 signal metadata）
        const n = res.unhealthyGrades ?? 0;
        this.logger.info(this._experimentId, 'SignalGate',
          `作弊门拒买 | ${token.symbol || tokenAddress.slice(0, 10)} grade=unhealthy` +
          `${res.cached === true ? '（粘滞秒回，cheatRecheck=false）' : `（第 ${n} 次判定${signalGate.cheatRecheck === true ? '，下个买信号自动重判' : ''}）`}` +
          ` [${reasonCodes}]`);
        await this._updateSignalMetadata(signalId, { cheatCheck: this._cheatGateInfo(res) });
        await this._updateSignalStatus(signalId, 'failed',
          { message: `作弊门拒买: unhealthy [${reasonCodes}]`, reason: 'cheat_gate_unhealthy' });
        return { pass: false, reason: `作弊门拒买（unhealthy [${reasonCodes}]）` };
      }
      // healthy → 放行进 BP（info 由调用方落 signal metadata cheatCheck 段）
      // BP42 pump 豁免票打标 pumpExempt 已随 BP55 退役（2026-11-09 用户裁定「这个
      // 已经不需要特殊处理了，现在庄盘也不接受价格高于 40%」）：BP48 起①⑤⑧位置
      // 门同线 ≤+40，pump 豁免票走盘型桶位置门即可，专属透传链整段删除（历史
      // pumpExempt 打标/位置门行为见 git 历史与台账 BP42/CD380 四修）
      return { pass: true, info: this._cheatGateInfo(res) };
    }

    if (res && res.status === 'timeout_fail_open') {
      this.logger.warn(this._experimentId, 'SignalGate',
        `作弊门竞速超时放行（${this._cheatGateAwaitMs}ms，本笔放行进 BP、迟到结果下轮生效） | ${token.symbol || tokenAddress.slice(0, 10)}`);
      res.late.then((late) => this._cheatGateLateConsume(tokenAddress, late, _vsLaunchAtFire))
        .catch(() => {});
      return { pass: true, info: { status: 'timeout_fail_open', awaitMs: this._cheatGateAwaitMs } };
    }

    // CD393（2026-11-09）：CD384 reset_insufficient_ticks 硬拒随 CD382 截窗整链退役
    // （用户裁定 6a1e4567 案「ticks 不够，更买入不了了」）；天然短窗 insufficient_ticks
    // fail-open 放行进 BP 语义不变（下方统一出口）。

    // insufficient_ticks / fail / unknown 无 grade → fail-open 放行进 BP（BP 门兜底）
    return { pass: true, info: res || { status: 'unknown' } };
  }

  /**
   * T117 信号源门链·买入点位门（BP 门，fail-closed——BP 是点位判定唯一来源
   * 无据不买；cheat 层 fail-open 放行的下游兜底正是本门）：
   * assessed → bucket ∈ bpPassLevels（默认 good/neutral）过 / 否则拒
   * （bp_gate_assessment）；timeout / fail / disabled → 拒
   * （disabled=配置矛盾 loud warn）。**insufficient_ticks 拒（BP10 翻案）**
   * （2026-11-07 用户裁定「数据不够就挡住，而不是放行」——推翻 BP9 2026-11-05
   * 放行裁定；例票 0x18cf6407 anchorTickCount=3 放行买入 15s 后止损）：
   * 锚窗 tick<minTicks=数据不足不判定，宁拦不冒充拒单
   * （bp_gate_insufficient_ticks）；minTicks 预门保留在 service（不烧 Jev
   * 配额），info 带 anchorTickCount 留痕。通过/拒绝均落 signal metadata `buyPoint` 段
   * （研究主数据）；timeout 的 late 链在 service 内部落行（引擎零消费无副作用）。   * 本方法不抛错（service 不抛；catch 兜底接线级异常=fail-closed 拒——与 cheat
   * 门 catch 放行刻意不同向）。ctx.anchorMs=回测 as-of 锚（生产不传=现状）。
   */
  async _bpGateEvaluate(tokenAddress, token, faState, signalId, signalGate, ctx = {}) {
    // T216 类型级门控：buyPoint='skip' → BP 整门直通（policy_pass 留痕）
    if (ctx.pointTypePolicy && ctx.pointTypePolicy.buyPoint === 'skip') {
      const info = { status: 'policy_pass', policy: 'buyPoint:skip' };
      if (signalId) {
        try { await this._updateSignalMetadata(signalId, { buyPoint: info }); } catch (e) {
          this.logger.warn(this._experimentId, 'SignalGate', `更新信号元数据失败 | ${token.symbol || tokenAddress.slice(0, 10)} ${e.message}`);
        }
      }
      return { pass: true, reason: null, info };
    }
    const passLevels = Array.isArray(signalGate.bpPassLevels) && signalGate.bpPassLevels.length > 0
      ? signalGate.bpPassLevels : ['good', 'neutral'];
    let info;
    let pass = false;
    if (!this._buyPointCheckService || !this._buyPointCheckService.enabled) {
      this.logger.warn(this._experimentId, 'SignalGate',
        `⚠️ 信号源门链腿在跑但策略包 modules.buyPointCheck 缺席（BP 门不可用=配置矛盾，fail-closed 拒） | ${token.symbol || tokenAddress.slice(0, 10)}`);
      info = { status: 'disabled', reason: 'service_disabled' };
      // signal 已落库，拒买须打终态 failed 可归因（与其余全拒分支同构——不打=
      // 行滞留 pending 状态页不可归因）
      await this._updateSignalStatus(signalId, 'failed',
        { message: 'BP 门不可用（策略包 modules.buyPointCheck 缺席，配置矛盾），fail-closed 拒', reason: 'bp_gate_disabled' });
    } else {
      const meta = {
        address: token.token,
        symbol: token.symbol || null,
        name: token.name || null,
        platform: token.platform || faState?.platform || null,
        createdAtMs: token.createdAt ? token.createdAt * 1000 : null,
        creatorAddress: token.creatorAddress || null,
        totalSupply: faState?.totalSupply ?? null,
      };
      try {
        const res = await this._buyPointCheckService.gateBuyPoint(tokenAddress, meta, {
          experimentId: this._experimentId,
          signalId,
          signalCreatedAt: ctx.signalCreatedAt ?? null,
          firePriceBnb: ctx.firePriceBnb ?? null,
          strategyName: ctx.strategyName ?? null,
        }, {
          // 因子代（Jev 退役；T241 Phase 4）：BP 门因子路径无竞速——awaitMs 不传
          //（service 因子入口直接跑链，不产出 timeout/late）
          ...(this._buyPointCheckService.factorMode === true ? {} : { awaitMs: this._bpGateAwaitMs }),
          ...(Number.isFinite(ctx.anchorMs) && ctx.anchorMs > 0 ? { anchorMs: ctx.anchorMs } : {}),
          // BP67：cheat 门 burst 判定输入（activity_level burst 桶证据行；null=无证据不注入）
          ...(ctx.cheatBurst ? { cheatBurst: ctx.cheatBurst } : {}),
          // T216 类型级门控：BP 只评塞单门（盘型/点位/活跃度/筹码全放行）
          ...(ctx.pointTypePolicy?.buyPoint === 'stuffingOnly' ? { stuffingOnly: true } : {}),
        });
        if (res && res.status === 'assessed') {
          const bucket = res.assessment?.bucket ?? null;
          pass = bucket != null && passLevels.includes(bucket);
          info = {
            status: 'assessed', assessment: res.assessment ?? null,
            // BP48 两质量题退役：qualities 键随服务返回删除（signal metadata 不再携带）
            dimensions: res.dimensions ?? null, anchors: res.anchors ?? null,
            passLevels, passed: pass,
            model: res.model ?? null, usage: res.usage ?? null,
            // T193 参与者画像观察键（additive；灰度关/回测=缺省不序列化）
            ...(res.participantProfile ? { participantProfile: res.participantProfile } : {}),
          };
          this.logger.info(this._experimentId, 'SignalGate',
            `BP 门${pass ? '放行' : '拒买'} | ${token.symbol || tokenAddress.slice(0, 10)} assessment=${bucket}（pass=[${passLevels.join('/')}]）`);
          if (!pass) {
            await this._updateSignalStatus(signalId, 'failed',
              { message: `BP 门拒买: ${bucket}`, reason: 'bp_gate_assessment' });
          }
        } else if (res && res.status === 'timeout') {
          info = { status: 'timeout', awaitMs: this._bpGateAwaitMs };
          this.logger.warn(this._experimentId, 'SignalGate',
            `BP 门竞速超时拒买（${this._bpGateAwaitMs}ms fail-closed；迟到结果落表下个买信号可见） | ${token.symbol || tokenAddress.slice(0, 10)}`);
          await this._updateSignalStatus(signalId, 'failed',
            { message: `BP 门竞速超时拒买（${this._bpGateAwaitMs}ms）`, reason: 'bp_gate_timeout' });
        } else if (res && res.status === 'insufficient_ticks') {
          // BP10 翻案（2026-11-07 用户裁定「数据不够就挡住，而不是放行」）：
          // 锚窗 tick<minTicks=数据不足不判定，fail-closed 拒（宁拦不冒充）
          pass = false;
          info = {
            status: 'insufficient_ticks', anchorTickCount: res.anchorTickCount ?? null,
            passLevels, passed: false,
          };
          this.logger.info(this._experimentId, 'SignalGate',
            `BP 门拒买（锚窗 tick 不足 ${res.anchorTickCount ?? '?'}<minTicks，数据不足=挡住） | ${token.symbol || tokenAddress.slice(0, 10)}`);
          await this._updateSignalStatus(signalId, 'failed',
            { message: `BP 门拒买: 锚窗 tick 不足（${res.anchorTickCount ?? '?'}<minTicks，数据不足）`, reason: 'bp_gate_insufficient_ticks' });
        } else {
          // fail（llm_load/cooldown/jev_timeout/jev_error/mapper_error/chain_error）/
          // unknown → 全 fail-closed 拒
          info = res ? { ...res } : { status: 'unknown' };
          await this._updateSignalStatus(signalId, 'failed',
            {
              message: `BP 门拒买: ${info.status}${info.reason ? ` (${info.reason})` : ''}`,
              reason: `bp_gate_${info.status}`,
            });
        }
      } catch (e) {
        // 接线级异常：fail-closed 拒（BP 无下游兜底——与 cheat 门 catch 放行不同向）
        info = { status: 'error', reason: e?.message || String(e) };
        await this._updateSignalStatus(signalId, 'failed',
          { message: `BP 门异常拒买: ${info.reason}`, reason: 'bp_gate_error' });
      }
    }
    if (signalId) {
      try {
        await this._updateSignalMetadata(signalId, { buyPoint: info });
      } catch (updateError) {
        this.logger.warn(this._experimentId, 'SignalGate',
          `更新信号元数据失败 | ${token.symbol || tokenAddress.slice(0, 10)} ${updateError.message}`);
      }
    }
    return pass
      ? { pass: true, info }
      : {
          pass: false,
          reason: `BP 门拒买（${info.status}${
            info.assessment?.bucket ? `: ${info.assessment.bucket}`
              : info.reason ? `: ${info.reason}` : ''}）`,
        };
  }

  /**
   * 竞速超时后迟到结果消费（本笔已放行）：补投影；cheat 补拉黑+清仓（下轮生效）。
   * CD381：迟到结果同样重锚 almost_launch 窗（vsLaunchAtFire=fire 时刻值透传）；
   * forceRecheck 重检迟到翻正（unblocked）同步解除引擎侧拉黑。
   */
  _cheatGateLateConsume(tokenAddress, late, vsLaunchAtFire = null) {
    if (!late || !late.grade) return;
    require('../../services/FourMemeFactorAggregator')
      .markCheatGateEvaluated(tokenAddress, Number.isFinite(vsLaunchAtFire) ? vsLaunchAtFire : null);
    if (late.unblocked === true) {
      this._cheatBlockedTokens.delete(tokenAddress);
      this.logger.warn(this._experimentId, 'CheatGate',
        `♻️ 作弊盘拉黑解除（迟到重检不再判 cheat） | ${tokenAddress.slice(0, 10)} grade=${late.grade}`);
    }
    this._projectCheatFactors(tokenAddress, late);
    if (late.grade === 'cheat') {
      this._cheatBlockedTokens.add(tokenAddress);
      this.logger.warn(this._experimentId, 'CheatGate',
        `🚫 作弊盘门迟到判定拉黑（竞速超时已放行本笔，持仓则清仓） | ${tokenAddress.slice(0, 10)} ${(late.reasons || []).map((r) => r.code).join(',')}`);
      this._cheatExitPosition(tokenAddress, 'cheat 迟到判定').catch(() => {});
    }
  }

  /**
   * T143 因子购买前检查门（FP1，门链最前——duanju 案立法，用户裁定「因子门的
   * 代价最小，在最前面」）：纯代码零 Jev（PVP 判定树+CD400/401/403/405 升格门）。
   * 方向语义：灰度关（factorCheck.enabled 缺省 false）/insufficient_ticks/error=
   * **fail-open 放行**（检测层故障方向对齐 cheat 门——下游 cheat/BP 门接管）；
   * assessed 且 reason≠null=拒（`factor_gate_<code>` 域）。FA 投影两键走独立通道
   * setFactorPreBuyFactors（cheat 门 _projectCheatFactors 整包 set 会覆盖——不共
   * 用通道）。metadata 落 factorCheck 段。ctx.anchorMs=回测 as-of 锚（同 BP 门）。
   */
  /**
   * T216 点位类型辨别与对应策略（pointType 模块）：信号 fire 时刻纯因子分类。
   * 包携带 modules.pointType 才启用；返回 null=未启用=门链全现行 bit 不变。
   * 引擎启动防线（assertPointTypesValid）在 _resolveStrategyPack 尾部。
   * T242：传有效激活表（注册表缺省 ∪ 实验 config.pointTypes.active 覆盖）——未激活
   * 类型不分类（信号回落后续类型/normal 兜底）。
   */
  _classifyPointType(factorResults) {
    if (!this._strategyResolved || !this._strategyResolved.modules || !this._strategyResolved.modules.pointType) {
      return null;
    }
    const { classifyPointType } = require('../../market-analysis/point-type-router');
    return classifyPointType(factorResults, this._pointTypeActiveById);
  }

  /**
   * 2026-12-20 用户裁定：pointType 单独设置卡牌额度（config.pointTypes.cardQuota）。
   * 返回本信号的额度信息：{type, ratio, configured}。ratio=1 未配置/全额；0.5=半额。
   * 只影响买入金额（perCardBNB×cards×ratio / tradeAmount×ratio），不改变卡账本张数
   * （卖腿 cards 仍按原腿张数比例卖，避免买半额后「卖半腿」语义漂移）。
   * 无 pointType（模块未启用/legacy/手工单）或该类型未转配额 → ratio=1（存量零变化）。
   */
  _pointTypeCardQuotaFor(signal) {
    const type = signal && signal.metadata && signal.metadata.pointType
      ? signal.metadata.pointType.type
      : null;
    if (!type || !this._pointTypeCardQuota || !Object.prototype.hasOwnProperty.call(this._pointTypeCardQuota, type)) {
      return { type: type || null, ratio: 1, configured: false };
    }
    return { type, ratio: this._pointTypeCardQuota[type], configured: true };
  }

  async _factorGateEvaluate(tokenAddress, token, faState, signalId, ctx = {}) {
    // T216 类型级门控：factorCheckArms='skip' → FP 整门直通（policy_pass 留痕）
    if (ctx.pointTypePolicy && ctx.pointTypePolicy.factorCheckArms === 'skip') {
      const info = { status: 'policy_pass', policy: 'factorCheckArms:skip' };
      if (signalId) {
        try { await this._updateSignalMetadata(signalId, { factorCheck: info }); } catch (e) {
          this.logger.warn(this._experimentId, 'SignalGate', `更新信号元数据失败 | ${token.symbol || tokenAddress.slice(0, 10)} ${e.message}`);
        }
      }
      return { pass: true, reason: null, info };
    }
    const svc = this._buyPointCheckService;
    let info;
    let pass = true;
    if (!svc || !svc.enabled || !svc.factorEnabled) {
      info = { status: 'disabled' }; // 灰度缺省关=零行为（不 warn——常态）
    } else {
      const meta = {
        address: token.token,
        symbol: token.symbol || null,
        name: token.name || null,
        platform: token.platform || faState?.platform || null,
        createdAtMs: token.createdAt ? token.createdAt * 1000 : null,
        creatorAddress: token.creatorAddress || null,
        totalSupply: faState?.totalSupply ?? null,
      };
      try {
        const _fp4T0 = Date.now();
        const res = await svc.evaluateFactorPreBuy(tokenAddress, meta, {
          experimentId: this._experimentId,
          signalId,
          signalCreatedAt: ctx.signalCreatedAt ?? null,
          firePriceBnb: ctx.firePriceBnb ?? null,
          strategyName: ctx.strategyName ?? null,
        }, {
          ...(Number.isFinite(ctx.anchorMs) && ctx.anchorMs > 0 ? { anchorMs: ctx.anchorMs } : {}),
          // T216 类型级门控：FP 只留严重作弊臂；T217 臂差集（如 retail 去 slow_pump_unload）
          ...(ctx.pointTypePolicy?.factorCheckArms === 'cheatOnly' ? { armClass: 'cheat' } : {}),
          ...(Array.isArray(ctx.pointTypePolicy?.factorCheckArmExempt) && ctx.pointTypePolicy.factorCheckArmExempt.length
            ? { armExempt: ctx.pointTypePolicy.factorCheckArmExempt } : {}),
          // T245 上涨趋势十键观察门（fire 因子表透传——信号页「上涨趋势」子块展示）
          ...(ctx.fireFactors ? { trendFactors: ctx.fireFactors } : {}),
        });
        const _fp4Dt = Date.now() - _fp4T0;
        if (_fp4Dt > 300) this.logger.info(this._experimentId, 'SignalGate',
          `FP4 慢评估 ${_fp4Dt}ms | ${token.symbol || tokenAddress.slice(0, 10)}`);
        if (res && res.status === 'assessed') {
          pass = res.pass === true;
          info = {
            status: 'assessed', pass, reason: res.reason ?? null,
            version: res.version ?? null,
            pvp: res.pvp ?? null, arms: res.arms ?? null, trace: res.trace ?? null,
            gates: res.gates ?? null, observe: res.observe ?? null, // FP6 门/值对（信号页展示）+ 观察臂标记（不拦截）
          };
          this.logger.info(this._experimentId, 'SignalGate',
            `因子门${pass ? '放行' : '拒买'} | ${token.symbol || tokenAddress.slice(0, 10)}${pass ? '' : ` ${res.reason}`}`);
          if (!pass) {
            await this._updateSignalStatus(signalId, 'failed',
              { message: `因子门拒买: ${res.reason}`, reason: `factor_gate_${res.reason}` });
          }
        } else if (res && res.status === 'insufficient_ticks') {
          // 数据不足放行——BP 门 insufficient_ticks 兜底拒（BP10），因子门不双拒
          info = { status: 'insufficient_ticks', anchorTickCount: res.anchorTickCount ?? null };
        } else {
          // disabled（服务内二次判）/error → fail-open 放行（检测层故障，下游接管）
          info = res ? { ...res } : { status: 'unknown' };
        }
      } catch (e) {
        // 接线级异常：fail-open 放行（与 cheat 门同向——与 BP 门 fail-closed 刻意不同）
        info = { status: 'error', reason: e?.message || String(e) };
        this.logger.warn(this._experimentId, 'SignalGate',
          `因子门异常（fail-open 放行） | ${token.symbol || tokenAddress.slice(0, 10)} ${info.reason}`);
      }
    }
    if (info.status === 'assessed') {
      try {
        require('../../services/FourMemeFactorAggregator').setFactorPreBuyFactors(tokenAddress, {
          blocked: pass ? 0 : 1, reason: info.reason,
        });
      } catch (projectionError) {
        this.logger.warn(this._experimentId, 'SignalGate',
          `因子门 FA 投影失败（已吞） | ${tokenAddress.slice(0, 10)} ${projectionError.message}`);
      }
    }
    if (signalId) {
      try {
        await this._updateSignalMetadata(signalId, { factorCheck: info });
      } catch (updateError) {
        this.logger.warn(this._experimentId, 'SignalGate',
          `更新信号元数据失败 | ${token.symbol || tokenAddress.slice(0, 10)} ${updateError.message}`);
      }
    }
    return pass
      ? { pass: true, info }
      : { pass: false, reason: `因子门拒买（${info.reason}）` };
  }

  /**
   * T175/AF1 信号源门链·前置活跃度门（FP 因子门之后、cheat 门之前的分流门；
   * 2026-11-18 用户提案「活跃度检测（含对倒）放到 cheat/BP 前面——高→跳过
   * cheat 直接购买前检查、低/过高直接拒、中→再进 cheat+BP」）。
   *
   * 分流（service actFrontRoute 单一真相源；数据验证三窗 554 首判 low 54%/
   * mid 19%/high 25%/ultra 2%，Jev 题数省 ~52%）：
   * - reject_low/reject_ultra（低/过高 ∧ sbw≠burst）→ 拒（act_front_*）
   * - reject_wash（high ∧ 对倒 strong——CD380 denied 臂语义搬家）→ 拒
   * - burst_exempt（低/过高 ∧ sbw=burst——ba5e 立法保持）→ skipCheat 直进 BP
   * - restart_exempt（T210：low ∧ 停滞再启动形状命中〔stall-restart.js〕→ 与 burst
   *   同等 skipCheat 直进 BP——cheat/unhealthy 一并豁免，用户知情；sbw 保持 none）
   * - high_skip（high ∧ wash≠strong——CD379 豁免显性化省 10 题）→ skipCheat
   * - mid_full → 照走 cheat 门全 10 题；fail_open（检测层故障/答案缺席）→
   *   fail-open 放行进 cheat 全链（GMGN「数据不可用不得拦买点」同向）
   *
   * 拉黑票漂移面闭合：cheat 拉黑短路在信号链前段（本门之前）——low∧cheat
   * 拉黑票后续信号漂 high 也被短路硬拒，跳过 cheat 不放行拉黑票。
   * 灰度：cheatCheck.actFrontGate.enabled 缺省 false=零行为（现行全链 bit 不变）。
   * 跳过路径 FA cheat 键族不投影（无 cheat 判定值不冒充；研究轨迹在 signal
   * metadata actFrontGate/cheatCheck.status=skipped_by_act_front 两段）。
   * ctx.anchorMs=回测 as-of 锚（T121 同款防前视）。
   */
  async _actFrontGateEvaluate(tokenAddress, token, faState, signalId, ctx = {}) {
    if (this._actFrontGateEnabled !== true || !this._cheatCheckService || !this._cheatCheckService.enabled) {
      return { pass: true, skipCheat: false, info: null };
    }
    // T216 类型级门控：actFront='pass' → AF1 直通（坑位时刻天然低活跃，
    // 活跃度要求随类型撤；cheat 门照走——skipCheat 恒 false）
    if (ctx.pointTypePolicy && ctx.pointTypePolicy.actFront === 'pass') {
      const info = { status: 'policy_pass', policy: 'actFront:pass' };
      if (signalId) {
        try {
          await this._updateSignalMetadata(signalId, { actFrontGate: info });
        } catch (updateError) {
          this.logger.warn(this._experimentId, 'SignalGate',
            `更新信号元数据失败 | ${token.symbol || tokenAddress.slice(0, 10)} ${updateError.message}`);
        }
      }
      return { pass: true, skipCheat: false, info };
    }
    // 因子代（Jev 退役）：AF3 判档因子版（act-judge）——拉数需要 token meta 与
    // anchorMs 同 Jev 链（拉数锚=回测 as-of）；awaitMs 竞速上限仅 Jev 链消费
    const _factorAf = this._cheatCheckService.factorMode === true;
    const meta = {
      address: token.token,
      symbol: token.symbol || null,
      name: token.name || null,
      platform: token.platform || faState?.platform || null,
      createdAtMs: token.createdAt ? token.createdAt * 1000 : null,
      creatorAddress: token.creatorAddress || null,
      totalSupply: faState?.totalSupply ?? null,
    };
    let res;
    try {
      res = await this._cheatCheckService.evaluateActFront(tokenAddress, meta,
        { experimentId: this._experimentId, signalId },
        {
          ...(!_factorAf ? { awaitMs: this._cheatGateAwaitMs } : {}),
          ...(Number.isFinite(ctx.anchorMs) && ctx.anchorMs > 0 ? { anchorMs: ctx.anchorMs } : {}),
        });
    } catch (e) {
      this.logger.warn(this._experimentId, 'SignalGate',
        `前置活跃度门异常（fail-open 放行进 cheat） | ${token.symbol || tokenAddress.slice(0, 10)} ${e?.message || e}`);
      return { pass: true, skipCheat: false, info: { status: 'error', reason: e?.message || String(e) } };
    }

    if (signalId && res) {
      try {
        await this._updateSignalMetadata(signalId, { actFrontGate: res });
      } catch (updateError) {
        this.logger.warn(this._experimentId, 'SignalGate',
          `更新信号元数据失败 | ${token.symbol || tokenAddress.slice(0, 10)} ${updateError.message}`);
      }
    }

    if (res && res.status === 'assessed' && res.path
        && (res.path === 'reject_low' || res.path === 'reject_ultra' || res.path === 'reject_wash')) {
      const reason = `act_front_${res.path.replace('reject_', '')}`;
      this.logger.info(this._experimentId, 'SignalGate',
        `前置活跃度门拒买 | ${token.symbol || tokenAddress.slice(0, 10)} act=${res.act} sbw=${res.sbw ?? '-'} wash=${res.wash ?? '-'} path=${res.path}`);
      await this._updateSignalStatus(signalId, 'failed',
        { message: `活跃度前置门拒买: ${res.path}（act=${res.act}）`, reason });
      return { pass: false, reason: `活跃度前置门拒买（${reason}）`, info: res };
    }
    const skipCheat = !!(res && res.status === 'assessed'
      && (res.path === 'burst_exempt' || res.path === 'restart_exempt' || res.path === 'high_skip')); // restart_exempt=T210 停滞再启动通路（与 burst 同等跳过作弊门）
    return { pass: true, skipCheat, info: res };
  }

  /**
   * T157/T157b 因子卖出过滤门初始化（实验级 fourmemeWs.factorSellFilter 段，
   * flap/gang 经各自 ws 段同键）：归一化（core/factor-sell-filter 单点）+ arms
   * 管辖臂清单语法/因子域校验（ConditionEvaluator+FA 因子集——arms 写错因子名
   * =匹配静默失配=危险方向，fail-fast 拒启）。缺段/null=机制关零行为。
   * 由两引擎 ctor 显式调用（实时=_mergedWsConfig().factorSellFilter，
   * 回测=wsConfig.factorSellFilter——段名跟随平台）。
   */
  _initFactorSellFilter(rawCfg) {
    this._factorSellFilterCfg = null;
    if (rawCfg == null) return;
    const { normalizeFactorSellFilterConfig } = require('./factor-sell-filter');
    const r = normalizeFactorSellFilterConfig(rawCfg);
    if (r.error) throw new Error(`factorSellFilter 配置非法：${r.error}，拒绝启动`);
    this._factorSellFilterCfg = r.normalized;
    // 卖出点位类型启动防线：注册表判据全量校验（未知因子/语法 throw 拒启——三防线同款）。
    // 卖出类型注册表代码侧恒生效（无包级模块键）：卖出过滤启用即按
    // 「卖出触发 → 卖出点位类型归类 → 类型 policy 进门层」执行。SPT2（T261）起类型按市值
    // 五档分档门控——这是行为变更（SPT1/T260 初版与旧链逐位等价的口径已被取代）
    const {
      assertSellPointTypesValid, SELL_POINT_TYPE_VERSION, SELL_POINT_TYPES, effectiveSellPointTypePolicy, ACTIVITY_HOLD_DEFAULTS,
    } = require('../../market-analysis/sell-point-type-router');
    const { SELL_GATE_LAYER_VERSION } = require('./sell-gate-layer');
    assertSellPointTypesValid(new (require('../../services/FourMemeFactorAggregator'))({}).getFactorKeys());
    const _spPolicyNote = (p) => {
      // T269：spikeExempt 是豁免开关不是门——'skip'（=不豁免）不进「不拦」清单，'active' 单独打一句
      const skip = Object.keys(p).filter((k) => p[k] === 'skip' && k !== 'spikeExempt');
      // T269：冲高落袋腿（尖刺上涨 1 卡）不受在场门拦——缺省关闭，显式 'active' 才打
      const spikeEx = p.spikeExempt === 'active' ? '冲高落袋腿不受在场门拦' : '';
      const quiet = p.stallQuietHold && p.stallQuietHold !== 'skip' ? `断流过滤 ${JSON.stringify(p.stallQuietHold)}` : '断流过滤关'; // 缺省关闭：缺席或 'skip'
      // T265 续三：第八门「活跃度尚在不小亏离场」（对象维度，缺省关闭——五档皆未列，续三 A/B 否证；启用才打）。
      // 实验级覆盖可只给部分键（如 {"*":{"activityHold":{}}}）——缺键取缺省后再打（首版直接读 p.activityHold.minActBnb30s 会打出 undefined）
      const actHoldOn = p.activityHold && p.activityHold !== 'skip' ? { ...ACTIVITY_HOLD_DEFAULTS, ...p.activityHold } : null;
      const actHold = actHoldOn ? `活跃度尚在不小亏离场（30s 成交≥${actHoldOn.minActBnb30s}B ∧ 浮盈 −${actHoldOn.maxLossPct}%~0 时拦）` : '';
      return [skip.length ? `不拦 ${skip.join('/')}` : '在场门全拦', quiet, actHold, spikeEx].filter(Boolean).join('；');
    };
    // T265 续二：逐类型打**有效** policy（注册表 ∪ 实验级覆盖）——部署核对锚一眼看准本实验实际生效的门控
    const sellPtLine = SELL_POINT_TYPES
      .map((t) => `${t.id}[${t.note}；${_spPolicyNote(effectiveSellPointTypePolicy(t, this._sellPointTypePolicyById))}]`).join(' ')
      + (this._sellPointTypePolicyById ? ` ｜ 实验级 policy 覆盖: ${JSON.stringify(this._sellPointTypePolicyById)}` : '');
    const sh = r.normalized.smartHold;
    const rh = r.normalized.recoveryHold;
    const fh = r.normalized.famousHold;
    this.logger.info(this._experimentId, 'SellEval',
      `卖出点位类型 ${SELL_POINT_TYPE_VERSION}（按市值分档，判据=marketCap BNB）：${sellPtLine}` +
      ` | 因子卖出过滤门启用：famousHold（${fh.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${fh.sellReleaseBnb} → 拦截；或仍持仓 ∧ ${fh.releaseNoBuySec}s 内任意新入场）` +
      ` | smartHold${sh && sh.enabled ? `（聪明钱 ${sh.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${sh.sellReleaseBnb} → 拦截，T183）` + (sh.unwoundReleasePct > 0 ? `；大持仓剩余 ≤${sh.unwoundReleasePct}% 时放行（T318）` : '') : ' 关'}` +
      ` | recoveryHold${rh && rh.enabled ? `（peak≥${rh.minPeakProfitPct} ∧ curVs≤${rh.maxLaunchPct} ∧ chg5>${rh.minChg5Pct}=暴跌后低位回涨=买点不卖，T185）` : ' 关'}` +
      ` | 过滤门层 ${SELL_GATE_LAYER_VERSION}（各门恒算，类型 policy 未激活的门只展示不拦；实验配置 famousHold.minProfitPct/almostLaunchPct 自 SPT2 起不参与门控）`);
  }

  /**
   * T157/T157b 因子卖出过滤门（famous HOLD 迁移案）：**所有卖信号统一过本门**
   * （纯代码零 Jev/零网络；判定+管辖臂匹配单一真相源 core/factor-sell-filter）。
   * 消费点=两引擎 _evaluateSellPath（evaluate 返回触发腿后、bypass/去抖分流前）
   * 与 _reconfirmAndSell（去抖 fire 重评）——拦截=视同腿未触发（与原条件串释放
   * 臂假=evaluate 不返回该腿 bit 对齐：首评拦截清 pending、放行后重新首真起算）。
   * T157c 管辖门：**所有卖出臂统一过门**——管辖判定=profitPercent ≥ minProfitPct
   * (50，T211 2026-11-22 起 100→50) 本身（pp<50 的卖信号恒放行）+ smartHold 聪明钱臂
   * （famousHold 同构，FA sinceLastSmartBigBuySec/recentSmartSellBnb 载体）。
   * bypass 保命腿同样受管（famous 还在入场=HOLD 语义一致适用）。拦截留痕：连续拦截 per (token,腿)
   * 只落首行 SELL 信号行（execution_status='blocked'+factorSellFilter 判据段，
   * signals 页展示）；日志同 key 去重。
   * SPT/SG1（2026-11-29 卖信号链路三层归位）：决策改出自 core/sell-gate-layer——卖出评估
   * 时刻因子表先归类「卖出点位类型」（SPT2 起按市值五档），类型 policy 即门激活集，五门恒算
   * （未激活的门算了只展示不拦）。本方法的
   * 名字/签名/返回形状 {blocked, rule, info} 不变，只多带 pointType / gateLayer 两个留痕段
   * （成交与被拦的卖信号都落）。两条约束：放行路径不加日志（单测锁放行前后的日志条数）；
   * 不新增对 this 其它方法的调用（单测以裸对象调用本方法，logger 只有 info/warn）。
   * @param {number} nowTs - 信号时刻（实时=Date.now()；回测=虚拟时钟——落行
   *   created_at 与其它回测信号行同源）
   * @returns {{blocked:boolean, rule:string|null, info:Object|null,
   *   pointType?:Object, gateLayer?:Object}}
   */
  /**
   * 确认窗卖腿的按类型覆盖解析（T265 续二）：本信号卖出点位类型 id——腿无 sellDebounceByType 时
   * 恒 null（零开销）；有覆盖表时优先取门层分类产物 fsf.pointType.type（同一份因子表、同一份
   * 有效 policy），门层未启用/未带分类（卖出过滤关）则现分类一次（注册表缺省 policy）。
   * @protected
   * @param {Object} factors - 卖出评估时刻因子表
   * @param {Object|null} fsf - _factorSellFilterEvaluate 产物
   * @param {Object} strategy - 触发卖腿（装载后）
   * @returns {string|null}
   */
  _sellDebounceTypeKey(factors, fsf, strategy) {
    if (!strategy || !strategy.sellDebounceByType) return null;
    if (fsf && fsf.pointType && typeof fsf.pointType.type === 'string') return fsf.pointType.type;
    const { classifySellPointType } = require('../../market-analysis/sell-point-type-router');
    const pt = classifySellPointType(factors || {}, { activeById: this._sellPointTypeActiveById });
    return pt ? pt.type : null;
  }

  _factorSellFilterEvaluate(token, strategy, factors, nowTs) {
    // 无配置早退只对**非检测腿**成立：检测腿（sellKind==='detection'）恒过通过门 weak_zhuang——
    // 通过门是检测腿语义的一部分，不随 factorSellFilter 配置开关（judgeSellGateLayer 对
    // 「无配置 + 检测腿」形状同样进决策核）。事故现场（2026-12-04）：web 创建页建的 live 实验
    // 无 factorSellFilter 段 → 本早退把通过门一并短路 → 非弱庄票 +12% 持有 61s 被
    // weakZhuangTime60（realHoldDuration >= 60 宽条件）全清。非检测腿保持逐键原形状、零日志。
    const _detectionLeg = !!(strategy && strategy.sellKind === 'detection');
    if (!this._factorSellFilterCfg && !_detectionLeg) return { blocked: false, rule: null, info: null };
    // SPT/SG1：卖出点位类型归类（同一份卖出评估时刻因子表）→ 类型 policy 进门层五门恒算
    // 决策（未激活的门算了只展示不拦）；有效激活表=this._sellPointTypeActiveById（实验级覆盖
    // ∪ 注册表缺省；裸对象调用时 undefined=注册表缺省）。strategy 腿对象原样透传（evaluate
    // 返回携带 condition 字段——触发腿特例按 conditionText 签名识别）
    const res = judgeSellGateLayer(this._factorSellFilterCfg, factors, strategy, this._sellPointTypeActiveById, this._sellPointTypePolicyById);
    if (!res.blocked) {
      if (this._factorSellFilterLogSeen) {
        this._factorSellFilterLogSeen.delete(`${token?.token}|${strategy?.id}`);
      }
      return res;
    }
    const key = `${token?.token}|${strategy?.id}`;
    if (!this._factorSellFilterLogSeen) this._factorSellFilterLogSeen = new Map();
    if (this._factorSellFilterLogSeen.get(key) === res.rule) return res; // 持续拦截静默（日志+落行同 key 去重）
    this._factorSellFilterLogSeen.set(key, res.rule);
    const _wzRow = res.rule === 'weak_zhuang' && res.gateLayer && Array.isArray(res.gateLayer.rows)
      ? res.gateLayer.rows.find((r) => r.id === 'weak_zhuang') : null;
    if (_wzRow) {
      // 通过门拦截行（无配置时 info=null，旧 info 形状面向过滤门判据值）：值列取门层通过门行
      this.logger.info(this._experimentId, 'SellEval',
        `🛡 弱庄检测腿未通过通过门（weak_zhuang）| ${token?.symbol || String(token?.token || '').slice(0, 10)} 腿=${strategy?.name}` +
        ` | ${_wzRow.value}——未检出弱庄 / 已变热=拦截留痕持有`);
    } else {
      const i = res.info || {};
      const recoveryLine = res.rule === 'recovery_hold'
        ? `（T185 低位回涨=买点不卖：peak=${i.peakProfitPct}≥${i.recoveryMinPeakProfitPct} ∧ curVs=${i.currentVsLaunchPct}≤${i.recoveryMaxLaunchPct} ∧ chg5=${i.chg5Pct}>${i.recoveryMinChg5Pct}——放行=证据缺席/非低位/未回涨）`
        : `${i.recoveryHoldEnabled ? ` [recoveryHold peak=${i.peakProfitPct} curVs=${i.currentVsLaunchPct} chg5=${i.chg5Pct} 未中]` : ''}` +
          `（HOLD=famous ${i.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${i.sellReleaseBnb} ∧ pp≥${i.minProfitPct}${i.smartHoldEnabled ? ` ∨ 聪明钱 ${i.smartMaxSinceBuySec}s 内大买 ∧ 卖出 <${i.smartSellReleaseBnb}` : ''}——放行=出窗/撤退达线/跌破保护域）`;
      this.logger.info(this._experimentId, 'SellEval',
        `🛡 因子卖出过滤拦截（${res.rule}）| ${token?.symbol || String(token?.token || '').slice(0, 10)} 腿=${strategy?.name}` +
        ` | pp=${i.profitPercent} sinceLastFamousBigBuySec=${i.sinceLastFamousBigBuySec} recentFamousSellBnb=${i.recentFamousSellBnb}` +
        ` sinceLastSmartBigBuySec=${i.sinceLastSmartBigBuySec} recentSmartSellBnb=${i.recentSmartSellBnb}` +
        `${recoveryLine}`);
    }
    // 拦截留痕：落 SELL blocked 行（fire-and-forget——失败 warn 不阻塞卖评估路径）
    try {
      this._persistFactorSellFilterSignal(token, strategy, factors, res, nowTs)
        .catch((e) => this.logger.warn(this._experimentId, 'SellEval',
          `因子卖出过滤拦截行落库失败（已吞） | ${token?.symbol || String(token?.token || '').slice(0, 10)} ${e?.message || e}`));
    } catch (e) {
      this.logger.warn(this._experimentId, 'SellEval',
        `因子卖出过滤拦截行构造失败（已吞） | ${token?.symbol || ''} ${e?.message || e}`);
    }
    return res;
  }

  /**
   * 拦截留痕行（T157b 信号页可观测性）：SELL 信号行 executed=false +
   * metadata.execution_status='blocked' + factorSellFilter 判据段——signals 页
   * 蓝紫「已拦截」徽章+判据明细展示。created_at=nowTs（回测虚拟时钟同源）。
   * SPT/SG1：新包装层产物在场时另附 sellPointType（判断层类型+判据快照）与
   * sellGateLayer（五门恒算门行）两段；手构 res（无这两键）零污染。
   */
  async _persistFactorSellFilterSignal(token, strategy, factors, res, nowTs) {
    const { TradeSignal } = require('../entities/TradeSignal');
    const reason = `因子卖出过滤拦截（${res.rule}）`;
    // T233 stall 签名腿：blocked 行附 stallClose 上下文（与触发行同形状）——
    // 信号页「断流: Ns·档」extra-info 对拦截行同样可见（被 famous 拦在断流 93s 时）
    const { isStallSellLeg, stallTriggerContext } = require('./stall-sell-leg');
    const stallCtx = isStallSellLeg(strategy) ? stallTriggerContext(factors, strategy) : null;
    const sig = new TradeSignal({
      experimentId: this._experimentId,
      tokenAddress: token?.token,
      tokenSymbol: token?.symbol || null,
      chain: 'bsc',
      signalType: 'SELL',
      action: 'sell',
      confidence: 0,
      reason: `🛡 ${reason}`,
      metadata: {
        execution_status: 'blocked',
        execution_reason: reason,
        factorSellFilter: res.info,
        strategyId: strategy?.id || null,
        strategyName: strategy?.name || null,
        price: factors?.currentPrice ?? null,
        currentPrice: factors?.currentPrice ?? null,
        profitPercent: factors?.profitPercent ?? null,
        ...(stallCtx ? { stallClose: stallCtx } : {}),
        ...(res.pointType ? { sellPointType: res.pointType } : {}),
        ...(res.gateLayer ? { sellGateLayer: res.gateLayer } : {}),
      },
      executed: false,
      createdAt: new Date(Number.isFinite(nowTs) ? nowTs : Date.now()),
    });
    await sig.save();
  }

  /** FA 因子投影（grade 三键+题档+锚+CD159 观察臂；值=最近一次判定；stop 逐 token 清） */
  _projectCheatFactors(tokenAddress, res) {
    require('../../services/FourMemeFactorAggregator').setCheatFactors(tokenAddress, {
      grade: res.grade ?? null,
      unhealthyGrades: res.unhealthyGrades ?? 0,
      blocked: res.grade === 'cheat' || this._cheatBlockedTokens.has(tokenAddress),
      levels: res.levels ?? null,
      anchors: res.anchors ?? null,
      strongbackerLike: res.strongbackerLike ?? 0, // CD159 观察臂（service 曾经命中粘滞值，0/1）
      codeLevels: res.codeLevels ?? null, // FP47 影子档位预判（门侧零消费观察键）
    });
    this._cheatProjectedTokens.add(tokenAddress);
  }

  /**
   * cheat 拉黑清仓联动（「代币不再交易」含离场）：_emitSellSignal 全清链
   * （stallClose 同构零新执行逻辑）。卖/买执行中跳过（不重入）；无持仓/无
   * factors 静默跳过（fail-open——清仓失败不阻塞拉黑主路径，warn 留痕）。
   * nowMs：factors 时刻——实时引擎缺省 Date.now()；回测引擎传虚拟时钟
   * （回测路径禁 Date.now 前视红线）。
   */
  async _cheatExitPosition(tokenAddress, why, nowMs = Date.now()) {
    try {
      if (this._sellingTokens.has(tokenAddress) || this._buyingTokens.has(tokenAddress)) return;
      const token = this._tokenPool.getToken(tokenAddress, 'bsc');
      if (!token || token.status !== 'bought') return;
      const factors = this._factorAggregator.buildFactorMap(tokenAddress, nowMs);
      if (!factors) return;
      const strategy = {
        id: 'cheatExit', name: `作弊盘门全清(${why})`,
        action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
        priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
      };
      this.logger.warn(this._experimentId, 'CheatGate',
        `作弊盘门清仓联动 | ${token.symbol || tokenAddress.slice(0, 10)} ${why} | profitPercent=${factors.profitPercent?.toFixed(1)}%`);
      await this._emitSellSignal(token, strategy, factors, null);
    } catch (e) {
      this.logger.warn(this._experimentId, 'CheatGate',
        `cheat 清仓联动异常（已吞，拉黑不受影响） | ${tokenAddress} ${e?.message || e}`);
    }
  }

  // ── T319 续二 买入前提确认（entry premise；实时/虚拟与回测同款）──
  /**
   * 策略买成交点（两引擎同款；紧随 markEntryWeakZhuang）：买入信号类型带 premise（注册表）→ 锁存
   * 「待确认」（sinceMs=成交时刻：实时=墙钟、回测=成交虚拟时刻）；不带 → 清（覆盖写=每个仓位各自一份）。
   * 机制未启用 → 直接返回（锁存永不为空，存量实验零开销）。
   * T354：`confirmGate` 随前提一起锁存（p.confirmGate 来自 normalizePremise；false = 前提成立直接确认、不过确认帧补门；
   * 缺省 undefined → FA 归一为 true 保持旧行为）。
   * @returns {boolean} 是否锁存了前提
   */
  _premiseArmAtFill(tokenAddress, pointTypeId, fillMs) {
    if (!this._premiseEnabled) return false;
    const p = pointTypeId ? this._premiseByType[pointTypeId] : null;
    if (!p) {
      this._factorAggregator.setEntryPremise(tokenAddress, null);
      return false;
    }
    const ok = this._factorAggregator.setEntryPremise(tokenAddress,
      { confirmTypeId: p.confirmTypeId, sinceMs: fillMs, timeoutMs: p.timeoutMs,
        confirmGate: p.confirmGate, confirmCondition: p.confirmCondition });
    if (ok) {
      this.logger.info(this._experimentId, 'EntryPremise',
        `早买待确认 | ${tokenAddress.slice(0, 10)} 前提=${p.confirmTypeId} 时限=${p.timeoutMs / 1000}s（超时未成立=因子卖腿 premiseFailExit 全清）`);
    }
    return ok;
  }

  /**
   * T319 续二 续（2026-12-15 首轮对拍后）：前提腿（早买腿）的发射不占用该票的 3 秒冷却——两引擎买路径在 T110
   * admit 放行后立即调用（撤回本次发射的冷却锚；次数帽不回退）。非前提腿 / 机制未启用 = no-op。
   * ★为什么：早买信号随后被因子门拒时，确认腿（普通做市腿）须仍能在**基线买点**发射——首轮对拍金狗 190：早买被
   *   门拒 → 普通做市腿在原买点被冷却吞掉 → 冷却结束后再评估又被别的门臂拒 → 两张基线大赢家（+0.60 / +0.22 B）没买到。
   * @returns {boolean} 是否撤回了冷却锚
   */
  _premiseThrottleUnanchor(strategy, tokenAddress, nowMs) {
    if (!this._premiseEnabled || !strategy || !this._premiseLegIds.has(strategy.id)) return false;
    return this._buySignalThrottle.unanchor(tokenAddress, nowMs) === true;
  }

  /**
   * T319 续二 续：前提腿让位——它的确认腿已对这一票发过信号（被门拒也算）就不再早买（「触发是触发、过滤是过滤」：
   * 确认腿拒过的票不从早买侧门再进；确认腿成交过的票已持仓，走不到买评估）。两引擎买路径在 T110 之前调用：
   * 让位 = 不发射、不占冷却、不耗触发。
   * @returns {string|null} 让位时的确认腿 id（不让位=null）
   */
  _premiseLegYields(legId, tokenAddress) {
    if (!this._premiseEnabled) return null;
    return EP.premiseLegYields(legId, tokenAddress, {
      premiseLegIds: this._premiseLegIds, legTypeById: this._premiseLegTypeByLegId, confirmLegIdsByType: this._premiseConfirmLegIds,
    }, this._premiseByType, (id) => this._sgTriggerCount(tokenAddress, id));
  }

  /**
   * T319 续二 续：前提未确认离场成交后，撤掉这次全清记下的「已完成交易对」——买入前提没成立 = 这一轮不算数，
   * 该票对首买腿（含普通做市腿）重新可见，之后在它自己的买点照常评估。首轮对拍金狗 190：早买 → 前提离场 → 这一票
   * 被记成已完成一个回合 → 首买腿对它不可见 → 基线靠普通做市腿赚 0.53 B 的票只拿到 3%。撤不掉只告警不重试
   *（宁多留一个回合记录 = 少一次回补，也不去动别的回合）。
   * @returns {boolean} 是否撤回
   */
  _revertPremiseRound(token, sellTimeMs) {
    if (!this._premiseEnabled) return false;
    const ok = this._tokenPool.removeLastCompletedPair(token.token, token.chain || 'bsc', sellTimeMs);
    if (ok) {
      // 这一轮不算数 = 入场锚类状态一并复位：再买回来的仓位重新成为「首买」（否则继承早买那一轮的捆绑拉盘簇计数等，
      //      捆绑拉盘离场腿会在再买仓位上误触发——第二轮对拍金狗 190 0xbdbc5a1b）
      this._factorAggregator.revertEntryAnchors(token.token);
    }
    if (!ok) {
      this.logger.warn(this._experimentId, 'EntryPremise',
        `${token.symbol || token.token.slice(0, 10)} 前提离场后撤回「已完成交易对」失败（该票对首买腿保持不可见）| sellTime=${sellTimeMs}`);
    }
    return ok;
  }

  /**
   * 持仓因子表构建后调用（每 tick 路径 + 时限扫描）：
   *   'none'      无待确认前提（未启用 / 无前提 / 已确认）——调用方照常评估卖腿
   *   'confirmed' 前提条件成立，已锁存（仅当不需要确认帧补门：premise.confirmGate=false 或包非全因子代）——调用方照常评估卖腿
   *   'holds'    ★前提条件刚成立、须确认帧补门——调用方 await _premiseConfirmGate（过=已确认；确认腿会拒=置 failed）
   *   'wait'      时限未到——调用方照常评估卖腿
   *   'due'       ★前提已判失效（时限已过仍未确认 / 确认腿门拒置 failed）——交由因子卖腿 premiseFailExit 离场
   * 只读因子表 + 写一次确认锁存；求值异常在求值器内归 false（= 未确认，时限到了照常离场）。
   */
  _premiseObserve(tokenAddress, factors, nowMs) {
    if (!this._premiseEnabled) return 'none';
    const p = this._factorAggregator.getEntryPremise(tokenAddress);
    if (!p || p.confirmed || p.checking) return 'none';   // 评估中：等这次确认帧补门的结论（不重复发起、不按时限判断）
    if (p.failed) return 'due';                           // 确认腿门拒终态（写一次）：不再确认，交由因子卖腿
    if (factors && this._premiseEval && this._premiseEval.holds(p.confirmTypeId, factors, p.confirmCondition)) {
      // 确认帧补门（缺省开）：前提成立的那一刻按确认类型的 policy 过一遍统一门层——交给调用方 _premiseConfirmGate（async）
      if (p.confirmGate !== false && this._gateLayerUnified === true) {
        return this._factorAggregator.markEntryPremiseChecking(tokenAddress) ? 'holds' : 'none';
      }
      this._factorAggregator.confirmEntryPremise(tokenAddress, nowMs);
      this.logger.info(this._experimentId, 'EntryPremise',
        `前提已确认 | ${tokenAddress.slice(0, 10)} 前提=${p.confirmTypeId} 持有=${((nowMs - p.sinceMs) / 1000).toFixed(1)}s`);
      return 'confirmed';
    }
    return EP.premiseOverdue(p, nowMs) ? 'due' : 'wait';
  }

  /**
   * 前提失效卖路径（T367：硬出口改为策略包普通因子卖腿 premiseFailExit，经正常卖信号链路离场）：
   * 子类实现——回测=_evaluateSellPathAt(虚拟时刻)；实时=_evaluateSellPath(墙钟, tick=null)。
   * 仅在无 tick 的时限扫描路径调用（tick 路径天然走正常卖腿评估，无需重复调）。
   */
  async _premiseEvaluateSellPath(_token, _factors, _nowMs) {
    throw new Error('子类须实现 _premiseEvaluateSellPath');
  }

  /**
   * 时限扫描（实时 1s 墙钟定时器 / 回测主循环虚拟时钟 1s 节流）：只看「待确认」仓位——买入后没有新 tick
   * 的票 tick 路径永不评估，须在这里按时限判前提并走正常卖路径（因子 as-of=扫描时刻）；因子 entryPremiseFailed=1
   * 时策略包卖腿 premiseFailExit 触发。已确认 / 无前提的仓位零开销。
   */
  async _scanPremiseExit(nowMs) {
    if (!this._premiseEnabled) return;
    if (this._premiseFailExitActive === false) return; // T412：包内无 premiseFailExit 卖腿时不强评卖路径
    for (const holding of this._getAllHoldings()) {
      const tokenAddress = holding.tokenAddress;
      if (!tokenAddress) continue;
      const p = this._factorAggregator.getEntryPremise(tokenAddress);
      if (!p || p.confirmed) continue;
      if (this._sellingTokens.has(tokenAddress) || this._buyingTokens.has(tokenAddress)) continue;
      const token = this._tokenPool.getToken(tokenAddress, 'bsc');
      if (!token || token.status !== 'bought') continue;
      const factors = this._factorAggregator.buildFactorMap(tokenAddress, nowMs);
      if (!factors) continue;
      const verdict = this._premiseObserve(tokenAddress, factors, nowMs);
      if (verdict === 'due') {
        await this._premiseEvaluateSellPath(token, factors, nowMs);
      } else if (verdict === 'holds') {
        const _cg = await this._premiseConfirmGate(token, factors, nowMs);
        if (_cg === 'due') {
          const f2 = this._factorAggregator.buildFactorMap(tokenAddress, nowMs);
          if (f2) await this._premiseEvaluateSellPath(token, f2, nowMs);
        }
      }
    }
  }

  /** 确认帧补门的取数锚：回测=虚拟时刻（子类覆盖）；实时=null（service 内取墙钟）——与两引擎首次门层评估同口径 */
  _premiseGateAnchorMs(_nowMs) {
    return null;
  }

  /** 带前提的类型里，确认类型 = confirmTypeId 的那一个（多个类型共用同一确认类型时取第一个）——确认腿 id 集以「带前提的类型」为键 */
  _premiseTypeOfConfirm(confirmTypeId) {
    const hit = Object.entries(this._premiseByType).find(([, p]) => p && p.confirmTypeId === confirmTypeId);
    return hit ? hit[0] : null;
  }

  /** 确认帧补门用的「确认腿」策略对象：只取 bpPassLevels（同一确认类型的腿该配置相同；找不到=缺省 ['good','neutral']） */
  _premiseConfirmLegStrategy(typeId) {
    const ids = typeId ? this._premiseConfirmLegIds.get(typeId) : null;
    const leg = ids && [...ids].length > 0
      ? (this._strategyEngine.getAllStrategies() || []).find((s) => ids.has(s.id)) : null;
    return leg ? { id: leg.id, signalGate: leg.signalGate || null } : { signalGate: null };
  }

  /**
   * 确认帧补门（T319 续二 续二，2026-12-15 首轮对拍后）：前提条件刚成立的那一刻就是确认腿的买点——按**此刻分类出的类型 policy**
   * 把统一门层再过一遍（与确认腿此刻若发信号所过的是同一个门层、同一份取数）：确认腿会拒的票，早买仓位立即硬出口全清；
   * 过 = 锁存已确认，此后与普通仓位无异。★为什么：门臂是在严格帧上校准的——早买帧上证据不足的臂（如须 ≥11 块的近 10 块
   * 涨幅键）fail-open 放行，同一批票在严格帧上会被拒；不补门 = 早买绕过了确认腿的门（首轮对拍 w2/w3「早买持有 ∧ 基线做市腿
   * 被拒」10 张全亏）。补门不是一次新信号：不写信号行（signalId=null + 屏蔽信号状态/元数据写入）、不记触发、不占冷却、
   * 不登记 FP 重试。评估异常 = 按未确认处理（时限到了照常离场），不冒充通过。
   * T367：门拒 = 置前提 failed（写一次）并返回 'due'——由因子卖腿 premiseFailExit 经正常卖信号链路离场
   *（调用方 due 后按新因子表评估卖路径）。
   * @returns {Promise<'confirmed'|'due'|'none'|'error'>} due=已置前提失效（待因子卖腿离场）
   */
  async _premiseConfirmGate(token, factors, nowMs) {
    const tokenAddress = token.token;
    const p = this._factorAggregator.getEntryPremise(tokenAddress);
    if (!this._premiseEnabled || !p || p.confirmed || !p.checking) return 'none';
    const sym = token.symbol || tokenAddress.slice(0, 10);
    try {
      // 类型 policy = **此刻的分类结果**（与确认腿此刻若发信号走的是同一条路：阶梯先匹配的类型定门激活集——严格帧上若被
      // 更靠前的形状类型认领，基线用的就是那个类型的 policy）；包未启用 pointType=null（与买路径同处理）
      const _ptInfo = this._classifyPointType(factors);
      // T325：确认帧补门跳过「只约束普通做市币触发帧」的臂（CONFIRM_GATE_SKIP_ARM_CODES：
      //   多钱包捆绑买盘占比臂在早买确认帧上方向相反——早买赢家多为该形状）
      const pointTypePolicy = stripConfirmGateSkipArms(_ptInfo ? _ptInfo.policy : null);
      const anchorMs = this._premiseGateAnchorMs(nowMs);
      // 不写信号行：以本引擎对象为原型的浅代理屏蔽两处信号写入，其余（取数 / 四门服务 / 日志）原样
      const self = Object.create(this);
      self._updateSignalMetadata = async () => {};
      self._updateSignalStatus = async () => {};
      const gl = await self._gateLayerEvaluate(tokenAddress, token, this._factorAggregator.getTokenState(tokenAddress), null,
        this._premiseConfirmLegStrategy(this._premiseTypeOfConfirm(p.confirmTypeId)), factors, {
          ...(anchorMs != null ? { anchorMs } : {}),
          firePriceBnb: factors.currentPriceBnb || 0,
          strategyName: '前提确认补门',
          signalCreatedAt: nowMs,
          pointTypePolicy,
          fireFactors: factors,
          pointTypeInfo: _ptInfo || { type: p.confirmTypeId, label: p.confirmTypeId, policy: pointTypePolicy, version: null, snapshot: {} },
        });
      if (!this._factorAggregator.getEntryPremise(tokenAddress)) return 'none';   // 评估期间仓位已被别的腿平掉
      if (!(gl && gl.pass === true)) {
        const code = gl && gl.primary ? `${gl.primary.gate}:${gl.primary.code}` : '无结论';
        this._factorAggregator.markEntryPremiseFailed(tokenAddress);
        this.logger.info(this._experimentId, 'EntryPremise',
          `前提不成立 | ${sym} 确认腿的门在确认帧拒（${code}）→ 置前提失效交因子卖腿离场（premiseFailExit） | 持有=${((nowMs - p.sinceMs) / 1000).toFixed(1)}s`);
        return 'due';
      }
      this._factorAggregator.confirmEntryPremise(tokenAddress, nowMs);
      this.logger.info(this._experimentId, 'EntryPremise',
        `前提已确认（确认帧补门通过） | ${sym} 前提=${p.confirmTypeId} 持有=${((nowMs - p.sinceMs) / 1000).toFixed(1)}s`);
      return 'confirmed';
    } catch (e) {
      this.logger.warn(this._experimentId, 'EntryPremise',
        `前提确认补门评估异常（按未确认处理：时限到了照常离场） | ${sym} ${e?.message || e}`);
      return 'error';
    } finally {
      this._factorAggregator.releaseEntryPremiseChecking(tokenAddress);
    }
  }

  /**
   * T333 首块买入钱包清仓硬出口（卖侧；仅普通做市币持仓）：持仓后 3 秒内首块买入钱包（首块内买额
   * ≥0.1 BNB 且买前仍持有）卖到净持仓≈0 → 返回事件 { atMs, wallet }，否则 null。
   * 两引擎持仓 tick 路径在 premise 处理之后、引擎级止损之前调用（_emitFirstBlockExitSell 硬出口）。
   * T361 下跌趋势确认（2026-12-17 用户裁定「需要形成一定的下跌趋势……如果无下跌趋势就不要做」）：
   * 还须当刻因子满足「当前下跌腿已成形（fallLegSec ≥ minLegSec ∧ fallLegDepthPct ≥ minDepthPct）
   * ∧ 近 3 秒净下跌（chg3Pct < maxChg3Pct）」才触发；不满足（含缺键 / 非有限数）=无下跌趋势证据 →
   * 本次清仓不做，并清掉 FA 本次锁存（防后续陈旧触发；同仓其它首块钱包再清仓可重新评估）。
   * 参数单一真相源 = FA 静态 FIRST_BLOCK_BUYER_EXIT_DOWNTREND。
   */
  _firstBlockExitHit(tokenAddress, factors) {
    if (this._sellHardExitsEnabled === false) return null; // T412 实验级停用
    if (!factors || factors.boughtByPointType !== 'market_maker_regular_pit') return null;
    const hit = this._factorAggregator.getFirstBlockBuyerExit(tokenAddress);
    if (!hit) return null;
    const dt = require('../../services/FourMemeFactorAggregator').FIRST_BLOCK_BUYER_EXIT_DOWNTREND;
    const legSec = factors.fallLegSec;
    const legDepth = factors.fallLegDepthPct;
    const chg3 = factors.chg3Pct;
    const downTrend = typeof legSec === 'number' && Number.isFinite(legSec) && legSec >= dt.minLegSec
      && typeof legDepth === 'number' && Number.isFinite(legDepth) && legDepth >= dt.minDepthPct
      && typeof chg3 === 'number' && Number.isFinite(chg3) && chg3 < dt.maxChg3Pct;
    if (!downTrend) {
      this._factorAggregator.clearFirstBlockBuyerExit(tokenAddress);
      return null;
    }
    return hit;
  }

  /** 硬出口卖腿定义（两引擎 _emitFirstBlockExitSell 共用）：全清、立即卖、不过确认窗与过滤门 */
  _firstBlockExitStrategy(tokenAddress, hit = null) {
    return {
      id: 'firstBlockExit', name: '首块买入钱包清仓离场',
      action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
      priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
    };
  }

  /**
   * T347 做市币成交后无新买盘硬出口（卖侧；做市三类型持仓）：成交后 MIN_WAIT~WINDOW 内，任一 tick
   * 到达时若「成交后累计外部买入额 < MAX_BUY_BNB」→ 返回 { elapsedMs, cumBuyBnb, anchorMs }，否则 null。
   * 两引擎持仓 tick 路径在 premise / T333 之后、引擎级止损之前调用（_emitNoBuyExitSell 硬出口）。
   * 参数单一真相源=FA 静态 MM_NO_BUY_EXIT（minWaitMs 5000 / windowMs 8000 / maxBuyBnb 0.02；T408 改 5s）。
   */
  _noBuyExitHit(tokenAddress, factors, nowMs) {
    if (this._sellHardExitsEnabled === false) return null; // T412 实验级停用
    if (!factors || !isMarketMakerBuyType(factors.boughtByPointType)) return null;
    if (!Number.isFinite(nowMs)) return null;
    // T347 续（首轮引擎 A/B w3 暴露）：待确认前提的早买仓位交给 premise 机制（3s 未确认 = premiseExit 且
    // 撤回回合记录 → 首买腿可回补；本硬出口若抢跑全清不回退回合 → 首买腿不可见丢掉后续回补轮，案源
    // ISO13133：base 前提离场后由普通做市腿回补到毕业 +0.73 B / 破烂青蛙 −0.08 B）。前提确认后照常生效。
    const premise = this._factorAggregator.getEntryPremise(tokenAddress);
    if (premise && !premise.confirmed) return null;
    const { MM_NO_BUY_EXIT } = require('../../services/FourMemeFactorAggregator');
    const st = this._factorAggregator.getPostFillBuyStats(tokenAddress);
    if (!st || !Number.isFinite(st.anchorMs)) return null;
    const elapsedMs = nowMs - st.anchorMs;
    if (!(elapsedMs >= MM_NO_BUY_EXIT.minWaitMs && elapsedMs <= MM_NO_BUY_EXIT.windowMs)) return null;
    if (!(st.cumBuyBnb < MM_NO_BUY_EXIT.maxBuyBnb)) return null;
    return { elapsedMs, cumBuyBnb: st.cumBuyBnb, anchorMs: st.anchorMs };
  }

  /** 硬出口卖腿定义（两引擎 _emitNoBuyExitSell 共用）：全清、立即卖、不过确认窗与过滤门 */
  _noBuyExitStrategy(tokenAddress, hit = null) {
    const h = hit || this._factorAggregator.getPostFillBuyStats(tokenAddress);
    const desc = h && Number.isFinite(h.elapsedMs)
      ? `成交后 ${(h.elapsedMs / 1000).toFixed(1)}s 累计外部买 ${Number(h.cumBuyBnb || 0).toFixed(3)}B`
      : '成交后无新买盘';
    return {
      id: 'noBuyExit', name: `做市币无新买盘离场(${desc})`,
      action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
      priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
    };
  }


  /**
   * T379 早期做市「单块砸盘太狠 + 没有像样承接 → 立即全清」硬出口（卖侧；2026-12-18 用户裁定落定）：
   *   适用=早期做市三类型（mm_early_confirm / market_maker_regular_pit / market_maker_rhythm_pit）∧
   *   票龄 ≤30s；砸盘块前全史非尘成交额 ≤20 BNB；单块累计卖出 ≥0.8 BNB ∧ 最大单卖方 ≥0.3 BNB ∧
   *   最新价自块前价跌 ≥15% → 观察 2s（承接买额 / 砸盘额 <50%）=没有像样承接 → 立即全清（不过确认窗/过滤门）。
   *   判据重放在 FA.getSlamNoCoverExit（纯函数读 _slamRing，只认命中发生在当 tick=as-of）；本方法做类型/票龄门。
   */
  _slamNoCoverExitHit(tokenAddress, factors, nowMs) {
    if (this._sellHardExitsEnabled === false) return null; // T412 实验级停用
    if (!factors) return null;
    const FA = require('../../services/FourMemeFactorAggregator');
    const types = FA.SLAM_NO_COVER_TYPES;
    if (!Array.isArray(types) || !types.includes(factors.boughtByPointType)) return null;
    const age = factors.tokenAgeSec;
    if (!(typeof age === 'number' && Number.isFinite(age) && age <= FA.SLAM_NO_COVER.maxTokenAgeSec)) return null;
    return this._factorAggregator.getSlamNoCoverExit(tokenAddress, nowMs);
  }

  /** 硬出口卖腿定义（两引擎 _emitSlamNoCoverExitSell 共用）：全清、立即卖、不过确认窗与过滤门 */
  _slamNoCoverExitStrategy(tokenAddress, hit = null) {
    const desc = hit && Number.isFinite(hit.sellBnb)
      ? `砸${hit.sellBnb.toFixed(2)}B/跌${Math.abs(hit.dropPct).toFixed(1)}%/承接${(hit.cover * 100).toFixed(0)}%`
      : '单块砸盘无承接';
    return {
      id: 'slamNoCoverExit', name: `早期做市单块砸盘无承接离场(${desc})`,
      action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
      priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
    };
  }

  /**
   * post-fill wash exit（卖侧硬出口；P-20261222-238a-postwash，Boss 裁定 k=3）：
   *   做市系 6 类型（isMarketMakerBuyType）持仓后，成交后可观测到的「同块卖→买精确同额 BNB 对倒对」
   *   累计 >= POST_FILL_WASH_EXIT.minPairs(3) ∧ 当前 profitPercent < maxProfitPct(5)（未拉起=伪买盘
   *   无真承接）→ 返回 { pairCountDelta, anchorMs }，否则 null。
   *   防线：_sellHardExitsEnabled===false 停用（T412）；premise 未确认（如 mm_early_confirm）跳过，
   *   避免抢跑 premiseExit（仿 _noBuyExitHit T347 续）；缺价格（buyPriceBnb/currentPriceBnb<=0 或
   *   非有限）或 profitPercent 非有限 → 跳过 fail-open（_positionFactors 缺价 profitPercent 默认 0，
   *   不能只读 profitPercent）。
   *   两引擎持仓 tick 路径在 slamNoCover 之后、引擎级止损之前调用（_emitPostFillWashExitSell）。
   */
  _postFillWashExitHit(tokenAddress, factors) {
    if (this._sellHardExitsEnabled === false) return null;
    if (!factors || !isMarketMakerBuyType(factors.boughtByPointType)) return null;
    const premise = this._factorAggregator.getEntryPremise(tokenAddress);
    if (premise && !premise.confirmed) return null;
    const { POST_FILL_WASH_EXIT } = require('../../services/FourMemeFactorAggregator');
    const st = this._factorAggregator.getPostFillWashStats(tokenAddress);
    if (!st || !(st.pairCountDelta >= POST_FILL_WASH_EXIT.minPairs)) return null;
    const buyPx = factors.buyPriceBnb;
    const curPx = factors.currentPriceBnb;
    if (!(typeof buyPx === 'number' && Number.isFinite(buyPx) && buyPx > 0)) return null;
    if (!(typeof curPx === 'number' && Number.isFinite(curPx) && curPx > 0)) return null;
    if (!(typeof factors.profitPercent === 'number' && Number.isFinite(factors.profitPercent))) return null;
    if (!(factors.profitPercent < POST_FILL_WASH_EXIT.maxProfitPct)) return null;
    return { pairCountDelta: st.pairCountDelta, anchorMs: st.anchorMs };
  }

  /** 硬出口卖腿定义（两引擎 _emitPostFillWashExitSell 共用）：全清、立即卖、不过确认窗与过滤门 */
  _postFillWashExitStrategy(tokenAddress, hit = null) {
    const h = hit || this._factorAggregator.getPostFillWashStats(tokenAddress);
    const desc = h && Number.isFinite(h.pairCountDelta)
      ? `成交后同额对倒 ${h.pairCountDelta} 对`
      : '成交后同额对倒';
    return {
      id: 'postFillWashExit', name: `做市币对倒洗盘离场(${desc})`,
      action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
      priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
    };
  }

  /**
   * post-fill rt wave exit（卖侧硬出口；P-20261222-4163-rtwave，Boss 裁定 k=4）：
   *   做市系 6 类型（isMarketMakerBuyType）持仓后，成交后 ≤10s 早窗内出现「同块进→同块原数卖回」波次
   *   （getPostFillRtWaveStats(token, 'default', nowMs).rtWaveMax >= minCount(4)：同钱包原数卖回 own 按
   *   (买入块, 卖出块) 分组、早窗 [0, windowMs] 由 FA 状态与读点过滤）∧ 当前 profitPercent <
   *   maxProfitPct(5)（未拉起=早窗对倒成波、无真承接）→ 返回 { rtWaveMax, anchorMs }，否则 null。
   *   ⚠ 引擎条件只有两条（rtWaveMax>=4 ∧ profitPercent<5）：≤10s 早窗折进 FA 因子/读点语义
   *   （见 FA _roundTripNoteTick / getPostFillRtWaveStats）。
   *   防线：_sellHardExitsEnabled===false 停用（T412）；premise 未确认（如 mm_early_confirm）跳过，
   *   避免抢跑 premiseExit（仿 _noBuyExitHit T347 续）；nowMs 非有限 → getPostFillRtWaveStats 返回
   *   null fail-closed；缺价格（buyPriceBnb/currentPriceBnb<=0 或非有限）或 profitPercent 非有限 →
   *   跳过 fail-open（仿 _postFillWashExitHit）。
   *   两引擎持仓 tick 路径在 postFillWashExit 之后、引擎级止损之前调用（_emitPostFillRtWaveExitSell）。
   */
  _postFillRtWaveExitHit(tokenAddress, factors, nowMs) {
    if (this._sellHardExitsEnabled === false) return null;
    if (!factors || !isMarketMakerBuyType(factors.boughtByPointType)) return null;
    const premise = this._factorAggregator.getEntryPremise(tokenAddress);
    if (premise && !premise.confirmed) return null;
    const { POST_FILL_RT_WAVE_EXIT } = require('../../services/FourMemeFactorAggregator');
    if (!Number.isFinite(nowMs)) return null;
    const st = this._factorAggregator.getPostFillRtWaveStats(tokenAddress, 'default', nowMs);
    if (!st || !Number.isFinite(st.anchorMs)) return null;
    if (!(st.rtWaveMax >= POST_FILL_RT_WAVE_EXIT.minCount)) return null;
    const buyPx = factors.buyPriceBnb;
    const curPx = factors.currentPriceBnb;
    if (!(typeof buyPx === 'number' && Number.isFinite(buyPx) && buyPx > 0)) return null;
    if (!(typeof curPx === 'number' && Number.isFinite(curPx) && curPx > 0)) return null;
    if (!(typeof factors.profitPercent === 'number' && Number.isFinite(factors.profitPercent))) return null;
    if (!(factors.profitPercent < POST_FILL_RT_WAVE_EXIT.maxProfitPct)) return null;
    return { rtWaveMax: st.rtWaveMax, anchorMs: st.anchorMs };
  }

  /** 硬出口卖腿定义（两引擎 _emitPostFillRtWaveExitSell 共用）：全清、立即卖、不过确认窗与过滤门 */
  _postFillRtWaveExitStrategy(tokenAddress, hit = null) {
    const h = hit || this._factorAggregator.getPostFillRtWaveStats(tokenAddress);
    const desc = h && Number.isFinite(h.rtWaveMax)
      ? `成交后同块原数对倒 ${h.rtWaveMax} 笔`
      : '成交后同块原数对倒';
    return {
      id: 'postFillRtWaveExit', name: `做市币早期原数对倒离场(${desc})`,
      action: 'sell', sellPercentage: 1, cards: 'all', bypassDebounce: true,
      priority: 0, lockTokenAfterSell: false, maxExecutions: null, cumulativeLossLockPct: null,
    };
  }
}

module.exports = { AbstractTradingEngine };
