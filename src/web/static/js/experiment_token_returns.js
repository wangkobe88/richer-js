/**
 * 代币收益汇总页面
 */

// 标注分类映射
const CATEGORY_MAP = {
  fake_pump: { label: '流水盘', emoji: '🎭', colorClass: 'text-red-400', bgClass: 'bg-red-900', borderClass: 'border-red-700' },
  no_user: { label: '无人玩', emoji: '👻', colorClass: 'text-gray-400', bgClass: 'bg-gray-700', borderClass: 'border-gray-600' },
  low_quality: { label: '低质量', emoji: '📉', colorClass: 'text-orange-400', bgClass: 'bg-orange-900', borderClass: 'border-orange-700' },
  mid_quality: { label: '中质量', emoji: '📊', colorClass: 'text-blue-400', bgClass: 'bg-blue-900', borderClass: 'border-blue-700' },
  high_quality: { label: '高质量', emoji: '🚀', colorClass: 'text-green-400', bgClass: 'bg-green-900', borderClass: 'border-green-700' }
};

// 叙事评级映射
const NARRATIVE_RATING_MAP = {
  1: { label: '低质量', emoji: '📉', colorClass: 'text-orange-400', bgClass: 'bg-orange-900', borderClass: 'border-orange-700' },
  2: { label: '中质量', emoji: '📊', colorClass: 'text-blue-400', bgClass: 'bg-blue-900', borderClass: 'border-blue-700' },
  3: { label: '高质量', emoji: '🚀', colorClass: 'text-green-400', bgClass: 'bg-green-900', borderClass: 'border-green-700' },
  9: { label: '未评级', emoji: '❓', colorClass: 'text-gray-400', bgClass: 'bg-gray-700', borderClass: 'border-gray-600' }
};

// 叙事分类映射（token_narrative.token_category：标准路径 'event:<A~W>' + prestage 三类；
// 语义对齐 jev-questions event_category 题集）
const NARRATIVE_CATEGORY_MAP = {
  'event:A': { label: '形象IP', cls: 'text-purple-300', title: 'A · 形象 IP：meme 角色/吉祥物/虚拟形象/卡通 IP/表情包角色' },
  'event:B': { label: '产品', cls: 'text-indigo-300', title: 'B · 非 Web3 产品：app/游戏/硬件/网站/消费品发布或更新' },
  'event:C': { label: '个人', cls: 'text-teal-300', title: 'C · 个人声明：个人身份发言（非机构官方口径）' },
  'event:D': { label: '机构', cls: 'text-blue-300', title: 'D · 机构行动：公司/组织官方账号公告或行动' },
  'event:E': { label: '热点', cls: 'text-orange-300', title: 'E · 社会热点：正在平台传播的趋势/病毒内容/热梗' },
  'event:F': { label: '发现', cls: 'text-cyan-300', title: 'F · 发现：作者原创的隐藏模式/数据洞察/叙事发现' },
  'event:G': { label: '预测', cls: 'text-yellow-300', title: 'G · 预测：未来事件预测（有推理但证据不足）' },
  'event:W': { label: 'Web3', cls: 'text-green-300', title: 'W · Web3 项目：区块链/加密产品发布或更新' },
  'project':               { label: '项目', cls: 'text-pink-300', title: 'prestage · 项目币/发行方自发' },
  'account_based_meme':    { label: '账号型', cls: 'text-fuchsia-300', title: 'prestage · 账号型 meme（账号/社区 token）' },
  'web3_native_ip_early':  { label: '原生IP', cls: 'text-lime-300', title: 'prestage · Web3 原生 IP 早期' },
  // C83 快车道删除前的旧行（分支保留防御旧行重放），历史行仍可能读到
  'super_ip_fast':         { label: '快车道', cls: 'text-rose-300', title: '已废弃 · superIP 快车道（C83 前旧行）' },
};

// 点位类型短名（T216 pointType：信号 fire 时刻的分类，落 strategy_signals.metadata.pointType）
// 收益表列宽有限——徽章显示短名，信号自带的完整 label 进 tooltip；未收录的 type id
// （模块新增类型）直接显示信号自带 label，不依赖本表。⚠短名一律 ≤4 个汉字不带英文：
// 本表容器宽度恒定（max-w-7xl），加列的空间只能从相邻列挤——列宽由最宽短名决定，
// 带英文前缀（famous 参与坑）实测把列撑到 117px 并挤竖排相邻表头
const POINT_TYPE_SHORT = {
  famous_holder_cold_pit:   '黄金坑',
  strongbacker_solo_dance:  '独舞',
  steady_trend_climb:       '持续趋势',
  // T268 疑似弱庄币类型立版时漏补短名（对锁单测存量失败，T272 顺手补齐）
  suspected_weak_zhuang:    '弱庄',
  // T305 聪明钱已买入的持续上涨（steady 子集类型：steady 判据全文 ∧ 聪明钱买过，排 steady 前优先认领；2026-12-05）
  smart_money_trend_climb:  '聪明钱',
  // T313 做市识别两版并存（2026-12-10）：旧类型改名「强势做市币」（缺省不激活、留档）；新类型「普通做市币」
  //   （短名表规则=≤4 全角宽：这里去掉「币」字，注册表 label 里是全名）
  market_maker_rhythm_pit:  '强势做市',
  // T409 低位做市币（强势做市币 T405 拆分出的低位弱做市臂；短名 ≤4 全角宽）
  market_maker_low_pit:     '低位做市',
  market_maker_regular_pit: '普通做市',
  // T319 续二 做市币-早买待确认（2026-12-15 落地；普通做市币判据放宽三条先买 + 3 秒不确认即离场）
  mm_early_confirm:         '早买确认',
  // P-20261222-0625-sellpoint-buy 卖点早买（active:false 试验期；短名 ≤4 全角宽）
  mm_early_sellpoint_block: '卖点早买',
  // P-20261222-0625-sellpoint-buy Round0d 卖点派发（active:false 试验期；短名 ≤4 全角宽）
  mm_early_sellpoint_famous: '卖点派发',
    mm_early_sellpoint_peakcap: '卖点峰限',
    early_sell_absorption_rebound: '承接反弹',
    mm_early_sellpoint_effective_buy: '卖点买额',
    mm_early_absorption_rebound: '做市承接',
    mm_early_sellpoint: '卖点精选',
  // T363 做市币-后段做市（2026-12-17；滚动窗口版做市识别，针对发出后一段时间才形成做市形态的票）
  market_maker_late_pit:    '后段做市',
  late_pit_shakeout_reclaim: '波段坑位',
  // T244 活跃度三类型（2026-11-26；注册表每个类型都要有短名——本表与注册表对锁）
  // T287（2026-12-02）：activity_high 改名 high_activity_pullback_low「高活跃度票持续交易中的回调低点」——短名跟着换
  //   （旧 id 的历史信号行不在本表，按既有规则直接显示信号自带 label）
  // T272 低活跃度类型（2026-12-01；原 normal 兜底里的低活跃面立成明确类型）
  unfired_low_activity:     '未火低活',
  // Golden G1（2026-12-24；active:true 缺省激活；短名 ≤4 全角宽）
  quiet_hold_low_turnover:  '安静站住',
  // T317 高点站住的散户票（2026-12-14；active:false 试验期）
  high_hold_retail:         '高点站住',
  // P-20261223-0157-epr-absorption-v2（2026-12-23；active:false 试验期；短名 ≤4 全角宽）
  epr_absorption:           '回踩承接',
  // P-20261221-1208-early-pullback-hold-refined（2026-12-21；active:false 试验期；短名 ≤4 全角宽）
  early_pullback_hold_refined: '回落再启',
  // T429 五窗金狗漏放复盘新增两类型（2026-12-20；active:false 试验期；短名 ≤4 全角宽）
  mm_early_organic_momentum: '强动早买',
  // P-20261223-0927-mm-early-organic-absorption（2026-12-23；active:false 试验期；短名 ≤4 全角宽）
  mm_early_organic_absorption: '强动承接',
  high_momentum_cool_turnover: '强势换手',
  // T387 高市值后程票坑位反弹（active:false 试验臂；与注册表对锁）
  // T279 再点火回补类型（2026-12-01；active:false 未激活——每个类型都要有短名，与注册表对锁）
  // 纠正过错式买入两臂（2026-12-02；active:false 未激活——短名与注册表对锁）
  downtrend_recovery_reentry: '跌后回补',
  stall_recovery_reentry:     '断流回补',
  // T353 做市离场后·涨势恢复回补（2026-12-17；active:true 缺省激活——做市专属卖腿清仓后回升回补一次）
  normal:                   '普通',
};

/** 字符串全角宽度估算（CJK=1，其余≈0.55）——点位类型徽章单行/折行判据 */
function fullWidth(s) {
  let n = 0;
  for (const ch of String(s)) n += ch.charCodeAt(0) > 0x2e7f ? 1 : 0.55;
  return n;
}

/** HTML 转义（点位类型列的文本/tooltip 来源=DB JSONB） */
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

class ExperimentTokenReturns {
  constructor() {
    this.experimentId = null;
    this.judgeExperimentId = null; // 用于保存标注的实际实验ID（回测时为源实验ID）
    this.experimentData = null;
    this.tradesData = [];
    this.tokenReturns = []; // { tokenAddress, symbol, pnl, ... }
    this.filteredReturns = [];
    this.sortField = 'returnRate';
    this.sortOrder = 'desc'; // 'asc' or 'desc'

    // 黑名单统计
    this.blacklistStats = null;
    this.blacklistTokenMap = new Map();
    // 白名单统计
    this.whitelistTokenMap = new Map();
    // 标注数据
    this.judgesData = new Map();
    // 平台数据
    this.tokenPlatformMap = new Map();
    // 数据来源
    this.tokenDataSourceMap = new Map();
    // 最高涨幅数据
    this.tokenMaxChangeMap = new Map();
    // 叙事分析数据
    this.narrativeDataMap = new Map();
    // 代币符号映射（从 experiment_tokens 回补）
    this.tokenSymbolMap = new Map();
    this.tokenTaxMap = new Map();
    // 代币分类（token_profiles：wash/pump_dump/high_mcap_wash/quality/high_mcap/normal/low_quality/low_activity）
    this.tokenCategoryMap = new Map();
    // 点位类型（T216）：买入信号 id → metadata.pointType（null=信号无该段）；后置加载到达即补渲染
    this.pointTypeBySignalId = new Map();
    this.pointTypeState = 'idle';   // idle | loading | ready | error（error=列内显式标「加载失败」）
    this.pointTypeError = null;
    this.tokenBuySignalIdsMap = new Map(); // tokenAddress → 成功买入成交的 signal_id（成交时间正序去重）
    // 当前编辑的代币地址
    this.currentEditingToken = null;

    // 手动交易（2026-10-22 双支持批）：live/virtual 渲染按钮，backtest 不渲染
    this.tradingMode = null;
    this.cardsEnabled = false;   // config.positionManagement.perCardBNB > 0
    this.perCardBNB = null;
    this.tradeAmount = null;     // 无卡实验退化用（买入显式金额）
    this.tokenCardsMap = new Map();   // addr → 当前卡数（trades cardTrade 重放，与引擎同口径）
    this.manualSellLocks = new Set(); // experiment_tokens.manual_sell_locked 镜像
    this.manualBuyLocks = new Set();  // experiment_tokens.manual_buy_locked 镜像（2026-10-29）
    this.manualStatusTimer = null;
    this.manualStatusActive = false;  // 上轮是否有 pending/executing 命令

    this.init();
  }

  async init() {
    // 从 URL 获取实验 ID
    const pathParts = window.location.pathname.split('/');
    this.experimentId = pathParts[pathParts.length - 2]; // /experiment/:id/token-returns

    if (!this.experimentId) {
      this.showError('无法获取实验 ID');
      return;
    }

    // 绑定事件
    this.bindEvents();

    // 加载数据
    await this.loadData();
  }

  bindEvents() {
    // 刷新按钮
    document.getElementById('refresh-btn')?.addEventListener('click', () => {
      this.loadData();
    });

    // 重试按钮
    document.getElementById('retry-btn')?.addEventListener('click', () => {
      this.loadData();
    });

    // 状态筛选
    document.getElementById('status-filter')?.addEventListener('change', (e) => {
      this.applyFilterAndSort();
    });

    // 排序按钮
    document.querySelectorAll('.sort-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const field = e.target.dataset.sort;
        if (this.sortField === field) {
          this.sortOrder = this.sortOrder === 'asc' ? 'desc' : 'asc';
        } else {
          this.sortField = field;
          this.sortOrder = 'desc';
        }
        this.updateSortButtons();
        this.applyFilterAndSort();
      });
    });

    // 导出 CSV
    document.getElementById('export-btn')?.addEventListener('click', () => {
      this.exportToCSV();
    });

    // 标注模态框事件
    document.getElementById('judge-cancel-btn')?.addEventListener('click', () => {
      this.closeJudgeModal();
    });

    document.getElementById('judge-save-btn')?.addEventListener('click', () => {
      this.saveJudge();
    });

    const judgeModal = document.getElementById('judge-modal');
    if (judgeModal) {
      judgeModal.addEventListener('click', (e) => {
        if (e.target === judgeModal) {
          this.closeJudgeModal();
        }
      });
    }
  }

  async loadData() {
    this.showLoading(true);

    try {
      // 并行加载实验数据、交易数据和早期交易者黑名单统计
      // tokens 用轻列模式（view=light）：本页只读 platform/symbol/judges/分类涨幅等
      // 小字段，select * 会拉 raw_api_data 大列（万级 token ≈ 27.8MB 响应、30s+）
      const [experimentRes, tradesRes, blacklistRes, tokensRes] = await Promise.all([
        fetch(`/api/experiment/${this.experimentId}`),
        fetch(`/api/experiment/${this.experimentId}/trades?limit=10000`),
        fetch(`/api/experiment/${this.experimentId}/early-trader-blacklist-stats`),
        fetch(`/api/experiment/${this.experimentId}/tokens?limit=10000&view=light`)
      ]);

      if (!experimentRes.ok || !tradesRes.ok) {
        throw new Error('加载数据失败');
      }

      const experimentData = await experimentRes.json();
      const tradesData = await tradesRes.json();

      if (!experimentData.success || !tradesData.success) {
        throw new Error('数据格式错误');
      }

      this.experimentData = experimentData.data;
      this.tradesData = tradesData.trades || [];

      // 手动交易上下文（trading_mode + 卡牌机制解析；backtest 不渲染按钮）
      this.tradingMode = this.experimentData.trading_mode || this.experimentData.tradingMode || null;
      const pm = this.experimentData.config?.positionManagement;
      this.perCardBNB = Number(pm?.perCardBNB) > 0 ? Number(pm.perCardBNB) : null;
      this.cardsEnabled = this.perCardBNB != null;
      this.tradeAmount = Number(this.experimentData.config?.tradeAmount) > 0
        ? Number(this.experimentData.config.tradeAmount) : null;
      this.buildTokenCardsMap();
      // 点位类型：先建买入信号 ID 索引并置 loading 态（首屏列内显示「…」，数据到达后补渲染）
      this.buildTokenBuySignalIdsMap();
      this.pointTypeState = 'loading';
      this.manualSellLocks.clear(); // 全量重建（行截断/解锁都能正确收敛）
      this.manualBuyLocks.clear();

      // 检查是否是回测实验，获取标注数据时使用源实验ID
      this.judgeExperimentId = this.experimentId;
      if (this.experimentData.config?.backtest?.sourceExperimentId) {
        this.judgeExperimentId = this.experimentData.config.backtest.sourceExperimentId;
        console.log(`回测实验，标注将保存到源实验: ${this.judgeExperimentId}`);
      }

      // 加载标注数据和平台数据（全量加载，用于标注等）
      if (tokensRes.ok) {
        const tokensData = await tokensRes.json();
        if (tokensData.success && tokensData.tokens) {
          tokensData.tokens.forEach(token => {
            if (token.human_judges) {
              this.judgesData.set(token.token_address, token.human_judges);
            }
            // 停止卖出锁态镜像（light 列 manual_sell_locked；补全/metadata 路径无此列=
            // 显示层缺省未锁，引擎侧 DB 刷新为准不受影响）
            if (token.manual_sell_locked) {
              this.manualSellLocks.add(token.token_address);
            } else {
              this.manualSellLocks.delete(token.token_address);
            }
            // 禁止买入锁态镜像（2026-10-29，同上显示层缺省未锁）
            if (token.manual_buy_locked) {
              this.manualBuyLocks.add(token.token_address);
            } else {
              this.manualBuyLocks.delete(token.token_address);
            }
            // 保存平台信息
            if (token.platform) {
              this.tokenPlatformMap.set(token.token_address, token.platform);
            }
            // 保存数据来源（优先用 raw_api_data 原始值，fallback 到顶层字段）
            const ds = token.raw_api_data?.data_source || token.data_source;
            if (ds) {
              this.tokenDataSourceMap.set(token.token_address, ds);
            }
            // 保存最高涨幅（token_profiles 分类管线产出）
            if (token.max_change_percent !== undefined && token.max_change_percent !== null) {
              this.tokenMaxChangeMap.set(token.token_address, token.max_change_percent);
            }
            // 保存代币符号
            if (token.token_symbol) {
              this.tokenSymbolMap.set(token.token_address, token.token_symbol);
            }
            if (token.token_tax) {
              this.tokenTaxMap.set(token.token_address, token.token_tax);
            }
            // 保存代币分类（token_profiles）
            if (token.token_category) {
              this.tokenCategoryMap.set(token.token_address, { category: token.token_category, peakMcapUsd: token.peak_mcap_usd });
            }
          });
        }
      }

      // 按交易代币地址精确查询元数据（补全全量加载可能遗漏的代币）
      const tradeTokenAddresses = [...new Set(this.tradesData.map(t => t.token_address))];
      const missingAddresses = tradeTokenAddresses.filter(addr => !this.tokenPlatformMap.has(addr));
      if (missingAddresses.length > 0) {
        try {
          const metadataRes = await fetch(`/api/experiment/${this.judgeExperimentId}/tokens/metadata`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addresses: missingAddresses })
          });
          if (metadataRes.ok) {
            const metadataResult = await metadataRes.json();
            if (metadataResult.success && metadataResult.data) {
              metadataResult.data.forEach(token => {
                if (token.platform && !this.tokenPlatformMap.has(token.token_address)) {
                  this.tokenPlatformMap.set(token.token_address, token.platform);
                }
                if (token.token_category && !this.tokenCategoryMap.has(token.token_address)) {
                  this.tokenCategoryMap.set(token.token_address, { category: token.token_category, peakMcapUsd: token.peak_mcap_usd });
                }
                const ds = token.raw_api_data?.data_source || token.data_source;
                if (ds && !this.tokenDataSourceMap.has(token.token_address)) {
                  this.tokenDataSourceMap.set(token.token_address, ds);
                }
                if (token.max_change_percent !== undefined && token.max_change_percent !== null && !this.tokenMaxChangeMap.has(token.token_address)) {
                  this.tokenMaxChangeMap.set(token.token_address, token.max_change_percent);
                }
                if (token.human_judges && !this.judgesData.has(token.token_address)) {
                  this.judgesData.set(token.token_address, token.human_judges);
                }
              });
            }
          }
        } catch (e) {
          console.warn('按地址查询代币元数据失败，使用已有数据:', e);
        }
      }

      // 如果是回测且当前实验没有标注数据，尝试从源实验加载
      if (this.judgeExperimentId !== this.experimentId && (this.judgesData.size === 0 || this.tokenPlatformMap.size === 0 || this.tokenMaxChangeMap.size === 0 || this.tokenSymbolMap.size === 0)) {
        try {
          const sourceTokensRes = await fetch(`/api/experiment/${this.judgeExperimentId}/tokens?limit=10000&view=light`);
          if (sourceTokensRes.ok) {
            const sourceTokensData = await sourceTokensRes.json();
            if (sourceTokensData.success && sourceTokensData.tokens) {
              sourceTokensData.tokens.forEach(token => {
                if (token.human_judges) {
                  this.judgesData.set(token.token_address, token.human_judges);
                }
                // 同时加载平台数据
                if (token.platform) {
                  this.tokenPlatformMap.set(token.token_address, token.platform);
                }
                // 同时加载数据来源（优先用 raw_api_data 原始值，fallback 到顶层字段）
                const ds = token.raw_api_data?.data_source || token.data_source;
                if (ds) {
                  this.tokenDataSourceMap.set(token.token_address, ds);
                }
                // 同时加载最高涨幅数据（token_profiles 分类管线产出）
                if (token.max_change_percent !== undefined && token.max_change_percent !== null) {
                  this.tokenMaxChangeMap.set(token.token_address, token.max_change_percent);
                }
                // 同时加载代币符号
                if (token.token_symbol && !this.tokenSymbolMap.has(token.token_address)) {
                  this.tokenSymbolMap.set(token.token_address, token.token_symbol);
                }
                if (token.token_tax && !this.tokenTaxMap.has(token.token_address)) {
                  this.tokenTaxMap.set(token.token_address, token.token_tax);
                }
              });
              console.log(`从源实验加载了 ${this.judgesData.size} 条标注数据`);
              console.log(`从源实验加载了 ${this.tokenPlatformMap.size} 条平台数据`);
              console.log(`从源实验加载了 ${this.tokenMaxChangeMap.size} 条最高涨幅数据`);
              console.log(`从源实验加载了 ${this.tokenSymbolMap.size} 条代币符号数据`);
            }
          }
        } catch (error) {
          console.error('从源实验加载标注数据失败:', error);
        }
      }

      // 加载黑名单/白名单统计
      if (blacklistRes.ok) {
        const blacklistData = await blacklistRes.json();
        if (blacklistData.success) {
          this.blacklistStats = blacklistData.data;
          // 建立代币到黑名单状态的映射
          this.blacklistTokenMap = new Map(
            (blacklistData.data.blacklistedTokenList || []).map(t => [t.token, t])
          );
          // 建立代币到白名单状态的映射
          this.whitelistTokenMap = new Map(
            (blacklistData.data.whitelistedTokenList || []).map(t => [t.token, t])
          );
        }
      }

      // 计算所有代币收益
      this.calculateAllTokensPnL();

      // 更新页面
      this.updateHeader();
      this.updateStats();
      this.applyFilterAndSort();

      this.showContent(true);

      // 叙事数据后置加载、到达后补渲染（2026-10-09 慢页修复：
      // 实验级全量叙事拉取在万级 token 回测源实验上要数分钟，此前硬阻塞首屏——
      // 叙事评级列先渲染为「点击分析」，数据到达即重绘）
      this.loadNarrativeData()
        .then(() => this.applyFilterAndSort())
        .catch(() => {});

      // 点位类型后置加载（同叙事列不阻塞首屏）；失败置 error 态列内显式标「加载失败」——
      // 查询失败不冒充「无类型」
      this.loadPointTypeData()
        .then(() => this.applyFilterAndSort())
        .catch((e) => {
          console.error('加载点位类型失败:', e);
          this.pointTypeError = e.message || String(e);
          this.pointTypeState = 'error';
          this.applyFilterAndSort();
        });

      // 手动交易命令状态轮询（有 pending/executing 时 2s 加速，否则 10s 巡检）
      this.startManualStatusPolling();
    } catch (error) {
      console.error('加载数据失败:', error);
      this.showError(error.message);
    } finally {
      this.showLoading(false);
    }
  }

  /**
   * 计算所有代币的盈亏
   */
  calculateAllTokensPnL() {
    // 获取所有有交易的代币
    const tokenAddresses = [...new Set(this.tradesData.map(t => t.token_address))];

    this.tokenReturns = tokenAddresses.map(tokenAddress => {
      const pnl = this.calculateTokenPnL(tokenAddress);

      // 获取代币符号（优先从交易记录，其次从 experiment_tokens 数据）
      const tokenTrades = this.tradesData.filter(t => t.token_address === tokenAddress);
      const tradesSymbol = tokenTrades[0]?.token_symbol?.trim();
      // "0x" + 6位hex + "..." 是回测强平腿写入的截断地址（PM getTokenSymbol 降级值），
      // 不是有效 symbol——让 experiment_tokens 的正确 symbol 接管
      const isTruncatedAddress = /^0x[0-9a-fA-F]{6}\.\.\.$/.test(tradesSymbol || '');
      const validTradesSymbol = tradesSymbol && !isTruncatedAddress ? tradesSymbol : null;
      const symbol = validTradesSymbol || this.tokenSymbolMap.get(tokenAddress) || 'Unknown';

      const expChain = this.experimentData?.blockchain;
      const chain = (expChain && expChain !== 'all')
        ? expChain
        : (tokenTrades[0]?.chain || 'bsc');

      return {
        tokenAddress,
        symbol,
        chain,
        pnl
      };
    }).filter(item => item.pnl !== null); // 过滤掉没有有效数据的代币
  }

  /**
   * 计算单个代币的盈亏（返回交易对明细）
   * @param {string} tokenAddress - 代币地址
   * @returns {Object|null} 盈亏信息（包含交易对明细）
   */
  calculateTokenPnL(tokenAddress) {
    // 获取该代币的所有成功交易，按时间排序
    const tokenTrades = this.tradesData
      .filter(t => t.token_address === tokenAddress && (t.status === 'success' || t.trade_status === 'success'))
      .sort((a, b) => (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at))
        || (new Date(a.executed_at || a.created_at) - new Date(b.executed_at || b.created_at)));

    if (tokenTrades.length === 0) {
      return null;
    }

    // FIFO 队列跟踪买入（增加买入信息）
    const buyQueue = []; // { amount, cost, price, trade, buyTime }
    let totalRealizedPnL = 0;
    let totalBNBSpent = 0;
    let totalBNBReceived = 0;

    // 交易对数组
    const tradePairs = [];
    let pairIndex = 0;
    // 引擎全清卖标记（sellPercentage>=1 或 cardTrade.after===0）——循环内只记标记，
    // 残量归零吸收放到全部行处理完之后（见循环后），防同秒多笔卖单乱序误伤
    let fullCloseSeen = false;

    tokenTrades.forEach(trade => {
      const direction = trade.trade_direction || trade.direction || trade.action;
      const isBuy = direction === 'buy' || direction === 'BUY';
      const tradeTime = trade.created_at || trade.executed_at;

      if (isBuy) {
        // 买入：记录到队列
        const inputAmount = parseFloat(trade.input_amount || 0); // BNB 花费
        const outputAmount = parseFloat(trade.output_amount || 0); // 代币数量
        const unitPrice = parseFloat(trade.unit_price || 0);

        if (outputAmount > 0) {
          buyQueue.push({
            amount: outputAmount,
            cost: inputAmount,
            price: unitPrice,
            trade: trade,
            buyTime: tradeTime
          });
          totalBNBSpent += inputAmount;
        }
      } else {
        // 卖出：FIFO 匹配，记录交易对
        const inputAmount = parseFloat(trade.input_amount || 0); // 代币数量
        const outputAmount = parseFloat(trade.output_amount || 0); // BNB 收到
        const sellPrice = parseFloat(trade.unit_price || 0);

        let remainingToSell = inputAmount;
        let pairCost = 0; // 本次匹配的总成本
        let pairAmount = 0; // 本次匹配的总数量

        // 记录本次卖出的所有匹配买入（用于部分匹配场景）
        const matchedBuys = [];

        while (remainingToSell > 0 && buyQueue.length > 0) {
          const oldestBuy = buyQueue[0];
          const sellAmount = Math.min(remainingToSell, oldestBuy.amount);

          const unitCost = oldestBuy.cost / oldestBuy.amount;
          pairCost += unitCost * sellAmount;
          pairAmount += sellAmount;

          matchedBuys.push({
            amount: sellAmount,
            cost: unitCost * sellAmount,
            buyTime: oldestBuy.buyTime,
            buyPrice: oldestBuy.price,
            signalId: oldestBuy.trade?.signal_id || null // 点位类型列：回溯该对买入信号的类型
          });

          remainingToSell -= sellAmount;
          oldestBuy.amount -= sellAmount;
          oldestBuy.cost -= unitCost * sellAmount;

          if (oldestBuy.amount <= 0.00000001) {
            buyQueue.shift();
          }
        }

        // 全清卖只记标记（2026-11-26 Темир 0x00498f 案：两笔同秒半仓卖单 created_at
        // 全等，循环内清零会把尚未处理的兄弟半仓成本并进本对——全清卖先到→本对成本
        // 翻倍 0.2、收益率误显 −48.13%；残量归零吸收移到最后，防顺序依赖）
        if (Number(trade.metadata?.sellPercentage) >= 1
          || Number(trade.metadata?.cardTrade?.after) === 0) {
          fullCloseSeen = true;
        }

        // 创建交易对
        if (pairAmount > 0) {
          const pairPnL = outputAmount - pairCost;
          const pairReturnRate = (pairPnL / pairCost) * 100;
          const buyTime = matchedBuys[0]?.buyTime;
          const buyPrice = matchedBuys[0]?.buyPrice;

          const holdDuration = buyTime
            ? Math.floor((new Date(tradeTime) - new Date(buyTime)) / 1000 / 60) // 分钟
            : null;

          tradePairs.push({
            pairIndex: ++pairIndex,
            buyTime,
            sellTime: tradeTime,
            holdDuration, // 分钟
            buyPrice,
            sellPrice,
            signalIds: [...new Set(matchedBuys.map(b => b.signalId).filter(Boolean))], // 该对匹配买入的信号 ID（点位类型列用）
            amount: pairAmount,
            cost: pairCost,
            received: outputAmount,
            returnRate: pairReturnRate,
            pnl: pairPnL
          });

          totalBNBReceived += outputAmount;
          totalRealizedPnL += pairPnL;
        }
      }
    });

    // 全清腿残量归零（2026-10-28 普通人 0x934b…7777 案：flap 税币买侧余额差法
    // 实收 717,544，25 分钟后链上余额被税/反射抽剩 699,608——live 卖出行
    // input_amount=链上实际卖量 < 买入量，FIFO 尾巴 17,936 被误判「持仓中」
    // 并误渲染「卖出全部」按钮）。★吸收必须在全部行处理完后做：两笔同秒半仓
    // 卖单顺序不稳定，循环内清零会把未处理的兄弟半仓成本并进本对（Темир 案）；
    // 全部行处理完后队列剩余只可能是真税损尾巴——税损已实现，成本并入最后一对
    //（不再计入剩余持仓估值），兄弟半仓早被各自循环匹配完、此时吸收=0
    if (fullCloseSeen && buyQueue.length > 0 && tradePairs.length > 0) {
      const lastPair = tradePairs[tradePairs.length - 1];
      let tailCost = 0;
      buyQueue.forEach(buy => { tailCost += buy.cost; });
      lastPair.cost += tailCost;
      lastPair.pnl = lastPair.received - lastPair.cost;
      lastPair.returnRate = (lastPair.pnl / lastPair.cost) * 100;
      buyQueue.length = 0;
    }

    // 计算剩余持仓（未完成交易的买入）
    let remainingAmount = 0;
    let remainingCost = 0;
    buyQueue.forEach(buy => {
      remainingAmount += buy.amount;
      remainingCost += buy.cost;
    });

    // 计算收益率
    const totalCost = totalBNBSpent || 1;
    const totalValue = totalBNBReceived + remainingCost;
    const returnRate = ((totalValue - totalCost) / totalCost) * 100;

    // 确定状态
    let status = 'monitoring';
    if (buyQueue.length === 0 && tradePairs.length > 0) {
      status = 'exited';
    } else if (totalBNBReceived > 0) {
      status = 'bought';
    }

    const firstTradeTime = tokenTrades[0]?.created_at || tokenTrades[0]?.executed_at || null;
    const symbol = tokenTrades[0]?.token_symbol || 'Unknown';

    return {
      // 汇总数据（兼容原有字段）
      returnRate,
      realizedPnL: totalRealizedPnL,
      totalSpent: totalBNBSpent,
      totalReceived: totalBNBReceived,
      remainingAmount,
      remainingCost,
      buyCount: tradePairs.length + (remainingAmount > 0 ? 1 : 0), // 交易对数 + 持仓中的买入
      sellCount: tradePairs.length,
      firstTradeTime,
      status,
      symbol,

      // 新增：交易对明细
      tradePairs,
      pairCount: tradePairs.length,
      hasUnmatchedBuy: remainingAmount > 0.00000001 // 是否有未匹配的买入（持仓中）
    };
  }

  applyFilterAndSort() {
    const statusFilter = document.getElementById('status-filter')?.value || 'all';

    // 应用筛选
    let filtered = [...this.tokenReturns];

    if (statusFilter !== 'all') {
      filtered = filtered.filter(item => {
        const pnl = item.pnl;
        switch (statusFilter) {
          case 'profit':
            return pnl.returnRate > 0;
          case 'loss':
            return pnl.returnRate < 0;
          case 'holding':
            return pnl.status !== 'exited';
          case 'exited':
            return pnl.status === 'exited';
          default:
            return true;
        }
      });
    }

    this.filteredReturns = filtered;

    // 应用排序
    this.sortData();

    // 渲染表格
    this.renderTable();
  }

  sortData() {
    this.filteredReturns.sort((a, b) => {
      let aVal, bVal;

      switch (this.sortField) {
        case 'symbol':
          aVal = a.symbol.toLowerCase();
          bVal = b.symbol.toLowerCase();
          break;
        case 'maxChange':
          aVal = this.tokenMaxChangeMap.get(a.tokenAddress) || -999;
          bVal = this.tokenMaxChangeMap.get(b.tokenAddress) || -999;
          break;
        case 'returnRate':
          aVal = a.pnl.returnRate;
          bVal = b.pnl.returnRate;
          break;
        case 'realizedPnL':
          aVal = a.pnl.realizedPnL;
          bVal = b.pnl.realizedPnL;
          break;
        case 'totalSpent':
          aVal = a.pnl.totalSpent;
          bVal = b.pnl.totalSpent;
          break;
        case 'totalReceived':
          aVal = a.pnl.totalReceived;
          bVal = b.pnl.totalReceived;
          break;
        default:
          return 0;
      }

      if (typeof aVal === 'string') {
        return this.sortOrder === 'asc' ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      }

      return this.sortOrder === 'asc' ? aVal - bVal : bVal - aVal;
    });
  }

  updateSortButtons() {
    document.querySelectorAll('.sort-btn').forEach(btn => {
      const field = btn.dataset.sort;
      btn.classList.toggle('active', field === this.sortField);
      // 可以添加排序箭头指示
    });
  }

  renderTable() {
    const tbody = document.getElementById('returns-table-body');
    const emptyState = document.getElementById('empty-state');

    if (!tbody) return;

    if (this.filteredReturns.length === 0) {
      tbody.innerHTML = '';
      emptyState?.classList.remove('hidden');
      document.getElementById('pagination-container').innerHTML = '';
      return;
    }

    emptyState?.classList.add('hidden');

    // 生成表格行（主行 + 可展开的交易对明细行）
    const allRows = this.filteredReturns.flatMap(item => {
      const pnl = item.pnl;
      const rows = [];

      // 计算是否默认展开（多个交易对或持仓中）
      const defaultExpanded = (pnl.pairCount || 0) > 1 || pnl.hasUnmatchedBuy;

      // === 主行（汇总） ===
      rows.push(this.renderMainRow(item, defaultExpanded));

      // === 交易对明细行 ===
      if (pnl.tradePairs && pnl.tradePairs.length > 0) {
        pnl.tradePairs.forEach(pair => {
          rows.push(this.renderTradePairRow(item, pair, defaultExpanded));
        });
      }

      // === 未匹配买入提示行 ===
      if (pnl.hasUnmatchedBuy) {
        rows.push(this.renderUnmatchedBuyRow(item, defaultExpanded));
      }

      return rows;
    });

    tbody.innerHTML = allRows.join('');
    if (window.TokenTax) TokenTax.hydrate(tbody);

    // 绑定事件
    this.bindCopyButtons();
    this.bindJudgeButtons();
    this.bindToggleButtons();
    this.bindManualTradeButtons();

    // 清空分页容器
    document.getElementById('pagination-container').innerHTML = '';
  }

  /**
   * 渲染代币主行（汇总行）
   */
  renderMainRow(item, defaultExpanded = false) {
    const pnl = item.pnl;

    // 格式化数值
    const returnRateClass = pnl.returnRate > 0 ? 'profit-positive' : pnl.returnRate < 0 ? 'profit-negative' : 'profit-neutral';
    const returnRateSign = pnl.returnRate > 0 ? '+' : '';
    const pnlClass = pnl.realizedPnL > 0 ? 'profit-positive' : pnl.realizedPnL < 0 ? 'profit-negative' : 'profit-neutral';
    const pnlSign = pnl.realizedPnL > 0 ? '+' : '';

    // 状态徽章
    let statusBadge = '';
    switch (pnl.status) {
      case 'monitoring':
        statusBadge = '<span class="status-badge status-monitoring">监控中</span>';
        break;
      case 'bought':
        statusBadge = '<span class="status-badge status-bought">已买入</span>';
        break;
      case 'exited':
        statusBadge = '<span class="status-badge status-exited">已退出</span>';
        break;
    }

    // 检查黑名单/白名单
    const blacklistInfo = this.blacklistTokenMap?.get(item.tokenAddress);
    const hasBlacklist = blacklistInfo && blacklistInfo.hasBlacklist;
    const blacklistBadge = hasBlacklist
      ? '<span class="token-badge bg-red-900 text-red-400 border border-red-700" title="命中早期交易者黑名单">⚠️</span>'
      : '';

    const whitelistInfo = this.whitelistTokenMap?.get(item.tokenAddress);
    const hasWhitelist = whitelistInfo && whitelistInfo.hasWhitelist;
    const whitelistBadge = hasWhitelist
      ? '<span class="token-badge bg-green-900 text-green-400 border border-green-700" title="命中早期交易者白名单">✨</span>'
      : '';

    // 展开/收起按钮（多次交易默认展开）
    const hasTradePairs = pnl.tradePairs && pnl.tradePairs.length > 0;
    const expandBtn = hasTradePairs
      ? `<button class="toggle-pairs-btn text-gray-400 hover:text-white transition-colors mr-1" data-token="${item.tokenAddress}" title="${defaultExpanded ? '收起' : '展开'}交易对详情">
          <svg class="w-4 h-4 transform transition-transform duration-200 ${defaultExpanded ? 'rotate-90' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/>
          </svg>
        </button>`
      : '';

    return `
      <tr class="table-row main-row ${hasBlacklist ? 'bg-red-900/20' : ''}" data-token="${item.tokenAddress}" data-main-row="true">
        <td class="px-2 py-2 token-symbol-cell">
          <div class="flex items-center justify-between mb-1 symbol-line">
            <div class="flex items-center min-w-0">
              ${expandBtn}
              <span class="font-medium text-white text-sm symbol-text">${item.symbol}</span>
              ${(blacklistBadge || whitelistBadge) ? `<div class="token-badges ml-1">${blacklistBadge}${whitelistBadge}</div>` : ''}
              <span class="token-tax-inline" data-tax-addr="${item.tokenAddress}" data-tax-compact="true"></span>
            </div>
            <div class="flex items-center space-x-1 flex-shrink-0">
              <button class="copy-addr-btn text-gray-400 hover:text-blue-400 transition-colors p-0.5"
                      data-address="${item.tokenAddress}"
                      title="复制代币地址">
                <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/>
                </svg>
              </button>
              <a href="https://gmgn.ai/${this._gmgnChain(item.chain)}/token/${item.tokenAddress}" target="_blank" rel="noopener noreferrer"
                 class="text-gray-400 hover:text-purple-400 transition-colors p-0.5"
                 title="在 GMGN 查看">
                <img src="/static/gmgn.png" alt="GMGN" class="w-3 h-3">
              </a>
            </div>
          </div>
          <div class="text-xs text-gray-500 font-mono flex items-center justify-between">
            <span class="text-xs">${item.tokenAddress.slice(0, 6)}...${item.tokenAddress.slice(-4)}</span>
            <div class="flex items-center gap-1">
              ${hasBlacklist ? '<span class="text-red-400 text-xs" title="' + (blacklistInfo.blacklistedTraders || 0) + '个黑名单早期交易者">' + (blacklistInfo.blacklistedTraders || 0) + '⚠️</span>' : ''}
              ${hasWhitelist ? '<span class="text-green-400 text-xs" title="' + (whitelistInfo.whitelistedTraders || 0) + '个白名单早期交易者">' + (whitelistInfo.whitelistedTraders || 0) + '✨</span>' : ''}
            </div>
          </div>
        </td>
        <td class="px-2 py-2 text-center">
          ${this.renderPlatformBadge(item.tokenAddress)}
        </td>
        <td class="px-2 py-2 text-center">
          ${this.renderTokenCategoryBadge(item.tokenAddress)}
        </td>
        <td class="px-2 py-2 text-center">
          ${this.renderNarrativeRating(item.tokenAddress)}
        </td>
        <td class="px-2 py-2 text-center">
          <div class="flex flex-col items-center gap-0.5">
            ${this.renderPointTypeCell(this.tokenBuySignalIdsMap.get(item.tokenAddress))}
          </div>
        </td>
        <td class="px-2 py-2 text-right">
          ${this.renderMaxChange(item.tokenAddress)}
        </td>
        <td class="px-2 py-2 text-right">
          <span class="${returnRateClass} text-sm">${returnRateSign}${pnl.returnRate.toFixed(2)}%</span>
        </td>
        <td class="px-2 py-2 text-right">
          <span class="${pnlClass} text-sm">${pnlSign}${pnl.realizedPnL.toFixed(4)} BNB</span>
        </td>
        <td class="px-2 py-2 text-right text-gray-400 text-sm">
          ${pnl.totalSpent.toFixed(4)}
        </td>
        <td class="px-2 py-2 text-right text-gray-400 text-sm">
          ${pnl.totalReceived.toFixed(4)}
        </td>
        <td class="px-2 py-2 text-center text-amber-400 text-sm">
          ${pnl.pairCount || 0}对
        </td>
        <td class="px-2 py-2 text-center text-gray-400 text-xs">
          ${this.formatBeijingTime(pnl.firstTradeTime)}
        </td>
        <td class="px-2 py-2 text-center">
          ${statusBadge}
        </td>
        <td class="px-2 py-2 text-center">
          ${this.renderJudgeColumn(item.tokenAddress, item.symbol)}
        </td>
        <td class="px-2 py-2 text-center">
          <div class="action-links">
            <a href="/experiment/${this.experimentId}/trades#token=${item.tokenAddress}" target="_blank" class="action-link text-blue-400 hover:text-blue-300">
              查看交易
            </a>
            <a href="/experiment/${this.experimentId}/signals#token=${item.tokenAddress}" target="_blank" class="action-link text-purple-400 hover:text-purple-300">
              查看信号
            </a>
            <a href="/token-holders?experiment=${this.experimentId}&token=${item.tokenAddress}" target="_blank" class="action-link text-cyan-400 hover:text-cyan-300">
              持有者
            </a>
            <a href="/token-detail?experiment=${this.experimentId}&address=${item.tokenAddress}" target="_blank" class="action-link text-indigo-400 hover:text-indigo-300">
              代币详情
            </a>
            <a href="/token-ticks?token=${item.tokenAddress}" target="_blank" class="action-link text-green-400 hover:text-green-300">
              Ticks 浏览
            </a>
          </div>
          ${this.renderManualTradeButtons(item, pnl)}
        </td>
      </tr>
    `;
  }

  /**
   * 渲染交易对明细行
   */
  renderTradePairRow(item, pair, defaultExpanded) {
    const returnRateClass = pair.returnRate > 0 ? 'profit-positive' : pair.returnRate < 0 ? 'profit-negative' : 'profit-neutral';
    const returnRateSign = pair.returnRate > 0 ? '+' : '';
    const pnlClass = pair.pnl > 0 ? 'profit-positive' : pair.pnl < 0 ? 'profit-negative' : 'profit-neutral';
    const pnlSign = pair.pnl > 0 ? '+' : '';

    return `
      <tr class="table-row pair-row ${defaultExpanded ? '' : 'hidden'}" data-token="${item.tokenAddress}" data-pair-row="true">
        <td class="px-2 py-2 pl-8 text-gray-400">
          <div class="flex items-center">
            <svg class="w-3 h-3 mr-2 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 5l7 7-7 7M5 5l7 7-7 7"/>
            </svg>
            <span class="text-xs">第${pair.pairIndex}对</span>
            <span class="text-gray-600 ml-2 text-xs">(${pair.holdDuration !== null ? pair.holdDuration.toFixed(0) + '分钟' : '-'})</span>
          </div>
        </td>
        <td class="px-2 py-2 text-center text-gray-600">-</td>
        <td class="px-2 py-2 text-center text-gray-600">-</td>
        <td class="px-2 py-2 text-center text-gray-600">-</td>
        <td class="px-2 py-2 text-center">
          <div class="flex flex-col items-center gap-0.5">
            ${this.renderPointTypeCell(pair.signalIds)}
          </div>
        </td>
        <td class="px-2 py-2 text-right text-gray-600 text-xs">
          买入: $${pair.buyPrice?.toFixed(8) || 'N/A'}<br>
          卖出: $${pair.sellPrice?.toFixed(8) || 'N/A'}
        </td>
        <td class="px-2 py-2 text-right">
          <span class="${returnRateClass} text-xs">${returnRateSign}${pair.returnRate.toFixed(2)}%</span>
        </td>
        <td class="px-2 py-2 text-right">
          <span class="${pnlClass} text-xs">${pnlSign}${pair.pnl.toFixed(5)} BNB</span>
        </td>
        <td class="px-2 py-2 text-right text-gray-600 text-xs">
          ${pair.cost.toFixed(5)}
        </td>
        <td class="px-2 py-2 text-right text-gray-600 text-xs">
          ${pair.received.toFixed(5)}
        </td>
        <td class="px-2 py-2 text-center text-gray-600 text-xs">-</td>
        <td class="px-2 py-2 text-center text-gray-500 text-xs">
          ${this.formatBeijingTime(pair.buyTime)}
        </td>
        <td class="px-2 py-2 text-center">-</td>
        <td class="px-2 py-2 text-center">-</td>
        <td class="px-2 py-2 text-center">-</td>
      </tr>
    `;
  }

  /**
   * 渲染未匹配买入提示行
   */
  renderUnmatchedBuyRow(item, defaultExpanded = false) {
    return `
      <tr class="table-row pair-row ${defaultExpanded ? '' : 'hidden'}" data-token="${item.tokenAddress}" data-unmatched-row="true">
        <td class="px-2 py-2 pl-8 text-gray-400" colspan="15">
          <div class="flex items-center text-xs">
            <svg class="w-3 h-3 mr-2 text-yellow-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
            </svg>
            <span class="text-yellow-400">持仓中</span>
            <span class="text-gray-500 ml-2">尚未卖出的买入</span>
          </div>
        </td>
      </tr>
    `;
  }

  /**
   * 绑定展开/收起按钮事件
   */
  bindToggleButtons() {
    document.querySelectorAll('.toggle-pairs-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();

        const tokenAddress = btn.dataset.token;
        const svg = btn.querySelector('svg');
        const isExpanded = svg.classList.contains('rotate-90');

        // 切换图标旋转
        svg.classList.toggle('rotate-90');

        // 切换明细行显示
        const pairRows = document.querySelectorAll(`tr[data-token="${tokenAddress}"][data-pair-row="true"], tr[data-token="${tokenAddress}"][data-unmatched-row="true"]`);
        pairRows.forEach(row => {
          row.classList.toggle('hidden');
        });
      });
    });
  }

  bindCopyButtons() {
    document.querySelectorAll('.copy-addr-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        const address = btn.dataset.address;

        try {
          await navigator.clipboard.writeText(address);

          // 显示成功提示
          const originalHTML = btn.innerHTML;
          btn.innerHTML = `<svg class="w-4 h-4 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/>
          </svg>`;

          setTimeout(() => {
            btn.innerHTML = originalHTML;
          }, 1500);
        } catch (err) {
          console.error('复制失败:', err);
          // 降级方案：使用传统方法
          const textArea = document.createElement('textarea');
          textArea.value = address;
          textArea.style.position = 'fixed';
          textArea.style.opacity = '0';
          document.body.appendChild(textArea);
          textArea.select();
          try {
            document.execCommand('copy');
          } catch (e) {
            console.error('降级复制也失败:', e);
          }
          document.body.removeChild(textArea);
        }
      });
    });
  }

  updateHeader() {
    const nameEl = document.getElementById('experiment-name');
    const idEl = document.getElementById('experiment-id');
    const blockchainEl = document.getElementById('experiment-blockchain');
    const countEl = document.getElementById('token-count');
    const linkDetail = document.getElementById('link-detail');
    const linkSignals = document.getElementById('link-signals');
    const linkTrades = document.getElementById('link-trades');
    const linkBack = document.getElementById('link-back');

    if (nameEl) {
      const name = this.experimentData.experimentName || this.experimentData.name || '未命名实验';
      nameEl.textContent = name;
    }
    if (idEl) idEl.textContent = `ID: ${this.experimentId.slice(0, 8)}...`;
    if (blockchainEl) blockchainEl.textContent = `区块链: ${this.experimentData.blockchain || 'BSC'}`;
    if (countEl) countEl.textContent = `交易代币: ${this.tokenReturns.length}`;

    const baseUrl = `/experiment/${this.experimentId}`;
    if (linkDetail) linkDetail.href = `${baseUrl}`;
    if (linkSignals) linkSignals.href = `${baseUrl}/signals`;
    if (linkTrades) linkTrades.href = `${baseUrl}/trades`;
    if (linkBack) linkBack.href = '/experiments';
  }

  updateStats() {
    // 更新全部代币统计
    this.updateAllTokensStats();

    // 更新干净代币统计
    this.updateCleanTokensStats();

    // 更新非流水盘代币统计
    this.updateNoFakePumpTokensStats();

    // 更新黑名单统计
    this.updateBlacklistStats();
  }

  /**
   * 更新全部代币统计
   */
  updateAllTokensStats() {
    const totalTokens = this.tokenReturns.length;
    const profitCount = this.tokenReturns.filter(t => t.pnl.returnRate > 0).length;
    const lossCount = this.tokenReturns.filter(t => t.pnl.returnRate < 0).length;
    const winRate = totalTokens > 0 ? (profitCount / totalTokens * 100) : 0;

    // 计算总收益率（所有代币的总花费和总收回）
    let totalSpent = 0;
    let totalReceived = 0;
    this.tokenReturns.forEach(t => {
      totalSpent += t.pnl.totalSpent;
      totalReceived += t.pnl.totalReceived + t.pnl.remainingCost;
    });
    const totalReturn = totalSpent > 0 ? ((totalReceived - totalSpent) / totalSpent * 100) : 0;

    // 计算 BNB 总增减（净盈亏）
    const bnbChange = totalReceived - totalSpent;

    const totalReturnEl = document.getElementById('stat-total-return');
    totalReturnEl.textContent = `${totalReturn > 0 ? '+' : ''}${totalReturn.toFixed(2)}%`;
    totalReturnEl.className = `text-2xl font-bold ${totalReturn > 0 ? 'text-green-600' : totalReturn < 0 ? 'text-red-500' : 'text-gray-600'}`;

    // BNB 总增减显示
    const bnbChangeEl = document.getElementById('stat-bnb-change');
    bnbChangeEl.textContent = `${bnbChange > 0 ? '+' : ''}${bnbChange.toFixed(4)} BNB`;
    bnbChangeEl.className = `text-2xl font-bold ${bnbChange > 0 ? 'text-green-600' : bnbChange < 0 ? 'text-red-500' : 'text-gray-600'}`;

    document.getElementById('stat-total-tokens').textContent = totalTokens;
    document.getElementById('stat-profit-count').textContent = profitCount;
    document.getElementById('stat-loss-count').textContent = lossCount;
    document.getElementById('stat-win-rate').textContent = `${winRate.toFixed(1)}%`;
  }

  /**
   * 更新干净代币统计（无早期交易者黑名单命中）
   */
  updateCleanTokensStats() {
    // 筛选未命中黑名单的代币
    const cleanTokens = this.tokenReturns.filter(item => {
      const blacklistInfo = this.blacklistTokenMap?.get(item.tokenAddress);
      return !blacklistInfo || !blacklistInfo.hasBlacklist;
    });

    const totalTokens = cleanTokens.length;
    const profitCount = cleanTokens.filter(t => t.pnl.returnRate > 0).length;
    const lossCount = cleanTokens.filter(t => t.pnl.returnRate < 0).length;
    const winRate = totalTokens > 0 ? (profitCount / totalTokens * 100) : 0;

    // 计算总收益率
    let totalSpent = 0;
    let totalReceived = 0;
    cleanTokens.forEach(t => {
      totalSpent += t.pnl.totalSpent;
      totalReceived += t.pnl.totalReceived + t.pnl.remainingCost;
    });
    const totalReturn = totalSpent > 0 ? ((totalReceived - totalSpent) / totalSpent * 100) : 0;

    // 计算 BNB 总增减
    const bnbChange = totalReceived - totalSpent;

    const totalReturnEl = document.getElementById('stat-clean-total-return');
    totalReturnEl.textContent = `${totalReturn > 0 ? '+' : ''}${totalReturn.toFixed(2)}%`;
    totalReturnEl.className = `text-2xl font-bold ${totalReturn > 0 ? 'text-green-600' : totalReturn < 0 ? 'text-red-500' : 'text-gray-600'}`;

    const bnbChangeEl = document.getElementById('stat-clean-bnb-change');
    bnbChangeEl.textContent = `${bnbChange > 0 ? '+' : ''}${bnbChange.toFixed(4)} BNB`;
    bnbChangeEl.className = `text-2xl font-bold ${bnbChange > 0 ? 'text-green-600' : bnbChange < 0 ? 'text-red-500' : 'text-gray-600'}`;

    document.getElementById('stat-clean-total-tokens').textContent = totalTokens;
    document.getElementById('stat-clean-profit-count').textContent = profitCount;
    document.getElementById('stat-clean-loss-count').textContent = lossCount;
    document.getElementById('stat-clean-win-rate').textContent = `${winRate.toFixed(1)}%`;
  }

  /**
   * 更新非流水盘代币统计（去除人工标注为fake_pump的代币）
   */
  updateNoFakePumpTokensStats() {
    // 筛选未标注为 fake_pump 的代币
    const noFakeTokens = this.tokenReturns.filter(item => {
      const judgeData = this.judgesData.get(item.tokenAddress);
      // 如果没有标注数据，或者标注类别不是 fake_pump，则计入非流水盘代币
      return !judgeData || !judgeData.category || judgeData.category !== 'fake_pump';
    });

    const totalTokens = noFakeTokens.length;
    const profitCount = noFakeTokens.filter(t => t.pnl.returnRate > 0).length;
    const lossCount = noFakeTokens.filter(t => t.pnl.returnRate < 0).length;
    const winRate = totalTokens > 0 ? (profitCount / totalTokens * 100) : 0;

    // 计算总收益率
    let totalSpent = 0;
    let totalReceived = 0;
    noFakeTokens.forEach(t => {
      totalSpent += t.pnl.totalSpent;
      totalReceived += t.pnl.totalReceived + t.pnl.remainingCost;
    });
    const totalReturn = totalSpent > 0 ? ((totalReceived - totalSpent) / totalSpent * 100) : 0;

    // 计算 BNB 总增减
    const bnbChange = totalReceived - totalSpent;

    const totalReturnEl = document.getElementById('stat-nofake-total-return');
    totalReturnEl.textContent = `${totalReturn > 0 ? '+' : ''}${totalReturn.toFixed(2)}%`;
    totalReturnEl.className = `text-2xl font-bold ${totalReturn > 0 ? 'text-green-600' : totalReturn < 0 ? 'text-red-500' : 'text-gray-600'}`;

    const bnbChangeEl = document.getElementById('stat-nofake-bnb-change');
    bnbChangeEl.textContent = `${bnbChange > 0 ? '+' : ''}${bnbChange.toFixed(4)} BNB`;
    bnbChangeEl.className = `text-2xl font-bold ${bnbChange > 0 ? 'text-green-600' : bnbChange < 0 ? 'text-red-500' : 'text-gray-600'}`;

    document.getElementById('stat-nofake-total-tokens').textContent = totalTokens;
    document.getElementById('stat-nofake-profit-count').textContent = profitCount;
    document.getElementById('stat-nofake-loss-count').textContent = lossCount;
    document.getElementById('stat-nofake-win-rate').textContent = `${winRate.toFixed(1)}%`;
  }

  /**
   * 更新黑名单统计
   */
  updateBlacklistStats() {
    if (this.blacklistStats) {
      // 黑名单统计
      document.getElementById('stat-collected-tokens').textContent = this.blacklistStats.totalTokens || 0;
      document.getElementById('stat-blacklisted-tokens').textContent = this.blacklistStats.blacklistedTokens || 0;
      document.getElementById('stat-blacklist-wallets').textContent = this.blacklistStats.blacklistWalletCount || 0;

      const rate = this.blacklistStats.totalTokens > 0
        ? (this.blacklistStats.blacklistedTokens / this.blacklistStats.totalTokens * 100)
        : 0;
      document.getElementById('stat-blacklist-rate').textContent = `${rate.toFixed(2)}%`;

      // 白名单统计
      document.getElementById('stat-whitelist-collected-tokens').textContent = this.blacklistStats.totalTokens || 0;
      document.getElementById('stat-whitelisted-tokens').textContent = this.blacklistStats.whitelistedTokens || 0;
      document.getElementById('stat-whitelist-wallets').textContent = this.blacklistStats.whitelistWalletCount || 0;

      const wRate = this.blacklistStats.totalTokens > 0
        ? (this.blacklistStats.whitelistedTokens / this.blacklistStats.totalTokens * 100)
        : 0;
      document.getElementById('stat-whitelist-rate').textContent = `${wRate.toFixed(2)}%`;
    }
  }

  exportToCSV() {
    const headers = ['代币', '交易对序号', '买入时间', '卖出时间', '持仓时长(分钟)', '买入价格', '卖出价格', '数量', '成本(BNB)', '收入(BNB)', '收益率(%)', '盈亏(BNB)'];

    const rows = this.filteredReturns.flatMap(item => {
      const pnl = item.pnl;
      const rows = [];

      // 如果有交易对明细，导出每个交易对
      if (pnl.tradePairs && pnl.tradePairs.length > 0) {
        pnl.tradePairs.forEach(pair => {
          rows.push([
            item.symbol,
            `第${pair.pairIndex}对`,
            this.formatBeijingTime(pair.buyTime),
            this.formatBeijingTime(pair.sellTime),
            pair.holdDuration?.toFixed(0) || '-',
            pair.buyPrice?.toFixed(8) || 'N/A',
            pair.sellPrice?.toFixed(8) || 'N/A',
            pair.amount?.toFixed(2) || 'N/A',
            pair.cost?.toFixed(6) || '0',
            pair.received?.toFixed(6) || '0',
            pair.returnRate?.toFixed(2) || '0',
            pair.pnl?.toFixed(6) || '0'
          ]);
        });
      } else {
        // 没有交易对明细，导出汇总行
        let statusText = '';
        switch (pnl.status) {
          case 'monitoring': statusText = '监控中'; break;
          case 'bought': statusText = '已买入'; break;
          case 'exited': statusText = '已退出'; break;
        }
        rows.push([
          item.symbol,
          '汇总',
          '-',
          '-',
          '-',
          '-',
          '-',
          '-',
          pnl.totalSpent?.toFixed(4) || '0',
          pnl.totalReceived?.toFixed(4) || '0',
          pnl.returnRate?.toFixed(2) || '0',
          pnl.realizedPnL?.toFixed(4) || '0'
        ]);
      }

      // 如果有未匹配的买入，添加持仓行
      if (pnl.hasUnmatchedBuy) {
        rows.push([
          item.symbol,
          '持仓中',
          '-',
          '-',
          '-',
          '-',
          '-',
          pnl.remainingAmount?.toFixed(2) || '0',
          pnl.remainingCost?.toFixed(6) || '0',
          '0',
          '0',
          '-'
        ]);
      }

      return rows;
    });

    const csvContent = [headers, ...rows]
      .map(row => row.map(cell => `"${cell}"`).join(','))
      .join('\n');

    const blob = new Blob(['\ufeff' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `token-returns-${this.experimentId.slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  showLoading(show) {
    const loading = document.getElementById('loading');
    if (loading) {
      loading.classList.toggle('hidden', !show);
    }
  }

  showContent(show) {
    const content = document.getElementById('returns-content');
    if (content) {
      content.classList.toggle('hidden', !show);
    }
  }

  showError(message) {
    const errorEl = document.getElementById('error-message');
    const errorText = document.getElementById('error-text');
    if (errorText) errorText.textContent = message;
    if (errorEl) errorEl.classList.remove('hidden');
    this.showLoading(false);
    this.showContent(false);
  }

  /**
   * 渲染平台徽章
   * @param {string} tokenAddress - 代币地址
   * @returns {string} 平台徽章 HTML
   */
  renderPlatformBadge(tokenAddress) {
    // 根据 experiment blockchain 配置推断默认平台
    const blockchainDefaultPlatform = {
      bsc: 'fourmeme',
      base: 'bankr',
      solana: 'pumpfun',
      eth: 'ave',
      all: 'fourmeme',
    };
    const defaultPlatform = blockchainDefaultPlatform[this.experimentData?.blockchain] || 'fourmeme';
    const platform = this.tokenPlatformMap.get(tokenAddress) || defaultPlatform;
    const platformConfig = {
        fourmeme: { label: 'Four.meme', cls: 'bg-blue-600' },
        flap:     { label: 'Flap', cls: 'bg-purple-600' },
        bankr:    { label: 'Bankr', cls: 'bg-orange-600' },
        pumpfun:  { label: 'Pump.fun', cls: 'bg-green-600' },
        ave:      { label: 'AVE', cls: 'bg-teal-600' },
        gmgn:     { label: 'GMGN', cls: 'bg-yellow-600 text-black' },
    };
    const info = platformConfig[platform] || platformConfig.fourmeme;
    const platformBadge = `<span class="px-2 py-0.5 rounded text-xs font-medium ${info.cls} text-white">${info.label}</span>`;

    // data_source badge
    const dsConfig = {
      wss:      { label: 'WSS', cls: 'bg-cyan-700 text-cyan-200' },
      ave_api:  { label: 'AVE', cls: 'bg-gray-600 text-gray-200' },
      gmgn_api: { label: 'GMGN', cls: 'bg-yellow-700 text-yellow-200' },
    };
    const ds = this.tokenDataSourceMap.get(tokenAddress);
    const dsInfo = ds ? dsConfig[ds] : null;
    const dsBadge = dsInfo ? `<span class="px-1 py-0.5 rounded text-[9px] font-medium ${dsInfo.cls} ml-0.5">${dsInfo.label}</span>` : '';

    return platformBadge + dsBadge;
  }

  /**
   * 渲染代币分类徽章（token_profiles，bsc-v1 分类器：流水盘/高市值等）
   * @param {string} tokenAddress - 代币地址
   * @returns {string} 分类徽章 HTML（无分类数据返回 '-'）
   */
  renderTokenCategoryBadge(tokenAddress) {
    const info = this.tokenCategoryMap.get(tokenAddress);
    if (!info) return '<span class="text-gray-600 text-xs">-</span>';
    const cfg = {
      wash:           { label: '流水盘',       cls: 'bg-red-700',        title: '闪崩急跌+起不来（4K≤峰值市值<15K）' },
      pump_dump:      { label: '拉高出货',     cls: 'bg-red-900',        title: '拉高出货（graduation 断流/内盘砸盘）' },
      high_mcap_wash: { label: '高市值流水',   cls: 'bg-orange-700',     title: '高市值闪崩但有真实拉升且非暴力砸盘（中性）' },
      high_mcap:      { label: '高市值',       cls: 'bg-blue-700',       title: '峰值市值 ≥ $15K' },
      quality:        { label: '优质',         cls: 'bg-green-700',      title: '峰值市值 $8K~$15K' },
      normal:         { label: '普通',         cls: 'bg-gray-600',       title: '无闪崩无拉高出货，市值 $6K~$8K' },
      low_quality:    { label: '低质',         cls: 'bg-yellow-800',     title: '峰值市值 < $6K' },
      low_activity:   { label: '低活跃',       cls: 'bg-gray-800',       title: '成交笔数低于分类门槛' },
    }[info.category];
    if (!cfg) return `<span class="text-gray-500 text-xs">${info.category}</span>`;
    const mcap = info.peakMcapUsd != null ? `，峰值市值 $${Math.round(info.peakMcapUsd).toLocaleString()}` : '';
    return `<span class="px-2 py-0.5 rounded text-xs font-medium ${cfg.cls} text-white cursor-help" title="${cfg.title}${mcap}">${cfg.label}</span>`;
  }

  /**
   * 渲染最高涨幅
   * @param {string} tokenAddress - 代币地址
   * @returns {string} 最高涨幅 HTML
   */
  renderMaxChange(tokenAddress) {
    const maxChange = this.tokenMaxChangeMap.get(tokenAddress);
    if (maxChange === undefined || maxChange === null) {
      return '<span class="text-gray-500">-</span>';
    }
    const changeClass = maxChange > 0 ? 'text-green-400' : maxChange < 0 ? 'text-red-400' : 'text-gray-400';
    const sign = maxChange > 0 ? '+' : '';
    return `<span class="${changeClass}">${sign}${maxChange.toFixed(2)}%</span>`;
  }

  /**
   * 格式化北京时间
   * @param {string} timeStr - ISO 时间字符串
   * @returns {string} 格式化后的北京时间
   */
  formatBeijingTime(timeStr) {
    if (!timeStr) return '-';
    try {
      const date = new Date(timeStr);

      // 转换为北京时间 (UTC+8)
      // 使用 UTC 方法避免本地时区干扰
      let beijingHours = date.getUTCHours() + 8;
      let beijingDate = date.getUTCDate();
      let beijingMonth = date.getUTCMonth() + 1;
      let beijingYear = date.getUTCFullYear();

      // 处理跨日
      if (beijingHours >= 24) {
        beijingHours -= 24;
        beijingDate += 1;
        const tempDate = new Date(Date.UTC(beijingYear, beijingMonth - 1, beijingDate));
        beijingDate = tempDate.getUTCDate();
        beijingMonth = tempDate.getUTCMonth() + 1;
        beijingYear = tempDate.getUTCFullYear();
      }

      // 获取时段
      let period = '';
      if (beijingHours >= 0 && beijingHours < 6) {
        period = '凌晨';
      } else if (beijingHours >= 6 && beijingHours < 12) {
        period = '上午';
      } else if (beijingHours >= 12 && beijingHours < 18) {
        period = '下午';
      } else {
        period = '晚上';
      }

      // 格式化日期时间
      const month = String(beijingMonth).padStart(2, '0');
      const day = String(beijingDate).padStart(2, '0');
      const hours = String(beijingHours).padStart(2, '0');
      const minutes = String(date.getUTCMinutes()).padStart(2, '0');
      const seconds = String(date.getUTCSeconds()).padStart(2, '0');

      return `${month}-${day} ${period}${hours}:${minutes}:${seconds}`;
    } catch (e) {
      return '-';
    }
  }

  /**
   * 渲染标注列
   */
  renderJudgeColumn(tokenAddress, symbol) {
    const judgeData = this.judgesData.get(tokenAddress);

    if (!judgeData || !judgeData.category) {
      return `<button class="judge-btn px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded text-xs text-white" data-token-address="${tokenAddress}" data-symbol="${symbol}">标注</button>`;
    }

    const category = CATEGORY_MAP[judgeData.category];
    if (!category) {
      return `<button class="judge-btn px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded text-xs text-white" data-token-address="${tokenAddress}" data-symbol="${symbol}">标注</button>`;
    }

    return `
      <div class="flex items-center justify-center gap-1">
        <span class="px-2 py-1 rounded text-xs ${category.bgClass} ${category.colorClass} border ${category.borderClass}" title="${judgeData.note || ''}">
          ${category.emoji} ${category.label}
        </span>
        <button class="edit-judge-btn text-blue-400 hover:text-blue-300 text-xs" data-token-address="${tokenAddress}" data-symbol="${symbol}" title="编辑">✏️</button>
        <button class="delete-judge-btn text-red-400 hover:text-red-300 text-xs" data-token-address="${tokenAddress}" title="删除">🗑️</button>
      </div>
    `;
  }

  /**
   * 绑定标注按钮事件
   */
  bindJudgeButtons() {
    // 标注按钮
    document.querySelectorAll('.judge-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tokenAddress = btn.dataset.tokenAddress;
        this.openJudgeModal(tokenAddress, btn.dataset.symbol);
      });
    });

    // 编辑标注按钮
    document.querySelectorAll('.edit-judge-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tokenAddress = btn.dataset.tokenAddress;
        this.openJudgeModal(tokenAddress, btn.dataset.symbol);
      });
    });

    // 删除标注按钮
    document.querySelectorAll('.delete-judge-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tokenAddress = btn.dataset.tokenAddress;
        this.deleteJudge(tokenAddress);
      });
    });
  }

  // ==================== 手动交易（2026-10-22 双支持批：live/virtual）====================

  /** 卡账本前端重建：trades 时间正序重放 metadata.cardTrade.after（含 0=清空），
   * 与引擎重启重放同口径；该页已拉全量 trades 无需新 API */
  buildTokenCardsMap() {
    this.tokenCardsMap.clear();
    const sorted = [...this.tradesData].sort((a, b) => {
      const ta = new Date(a.executed_at || a.created_at || 0).getTime();
      const tb = new Date(b.executed_at || b.created_at || 0).getTime();
      return ta - tb;
    });
    for (const t of sorted) {
      const ct = t.metadata?.cardTrade;
      if (ct && t.token_address) {
        this.tokenCardsMap.set(t.token_address, ct.after || 0);
      }
    }
  }

  /** 操作列手动交易按钮组（tradingMode ∈ live/virtual 渲染；backtest 返回空） */
  renderManualTradeButtons(item, pnl) {
    if (this.tradingMode !== 'live' && this.tradingMode !== 'virtual') return '';
    const addr = item.tokenAddress;
    const holding = !!(pnl && pnl.hasUnmatchedBuy); // 持仓判定：未匹配买入>0（status 会落 monitoring）
    const locked = this.manualSellLocks.has(addr);
    const cards = this.tokenCardsMap.get(addr) || 0;
    const sym = item.symbol || '';
    const isLive = this.tradingMode === 'live';
    const parts = [];

    if (this.cardsEnabled) {
      parts.push(`<button class="manual-btn manual-buy" data-mt="buy-card" data-token="${addr}"
        title="按 perCardBNB=${this.perCardBNB} 买入 1 张卡${holding ? '（加仓）' : ''}，可重复点击，不受买腿卡数上限约束">
        买入1卡≈${this.perCardBNB}BNB</button>`);
    } else if (this.tradeAmount != null) {
      parts.push(`<button class="manual-btn manual-buy" data-mt="buy-amount" data-token="${addr}"
        title="按 tradeAmount=${this.tradeAmount} BNB ${isLive ? '真实' : '模拟'}买入${holding ? '（加仓）' : ''}">
        买入${this.tradeAmount}BNB</button>`);
    }
    // 禁止买入锁（2026-10-29）：恒渲染不依赖持仓——核心场景=清仓票拦 repeat-buy 再入场
    // 与监控票拦策略买入；手动买入不受限（手动意志最高）
    {
      const buyLocked = this.manualBuyLocks.has(addr);
      parts.push(`<button class="manual-btn ${buyLocked ? 'manual-buyunlock' : 'manual-buylock'}" data-mt="buylock" data-token="${addr}"
        data-locked="${buyLocked ? '1' : '0'}" title="${buyLocked ? '恢复引擎自动买入（策略买腿/repeat-buy 再入场），约 2s 生效' : '拦截引擎一切自动买入（策略买腿/repeat-buy 再入场），手动买入不受限，约 2s 生效'}">
        ${buyLocked ? '恢复买入' : '禁止买入'}</button>`);
    }
    if (holding) {
      if (this.cardsEnabled && cards > 0) {
        parts.push(`<button class="manual-btn manual-sell" data-mt="sell-card" data-token="${addr}"
          title="卖出 1 张卡（当前 ${cards} 卡）">卖1卡(${cards}卡)</button>`);
      }
      parts.push(`<button class="manual-btn manual-sell" data-mt="sell-all" data-token="${addr}"
        title="全清余仓">卖出全部</button>`);
      parts.push(`<button class="manual-btn ${locked ? 'manual-unlock' : 'manual-lock'}" data-mt="lock" data-token="${addr}"
        data-locked="${locked ? '1' : '0'}" title="${locked ? '恢复引擎自动卖出' : '拦截引擎一切自动卖出（策略卖腿/止损/毕业卖），手动卖出不受限，约 2s 生效'}">
        ${locked ? '恢复卖出' : '停止卖出'}</button>`);
    }
    if (!parts.length) return '';
    const buyLocked = this.manualBuyLocks.has(addr);
    return `<div class="manual-trade-group">${locked ? '<span class="manual-lock-badge" title="停止卖出锁定中">🔒</span>' : ''}${buyLocked ? '<span class="manual-lock-badge" title="禁止买入锁定中">🚫</span>' : ''}${parts.join('')}</div>`;
  }

  bindManualTradeButtons() {
    document.querySelectorAll('.manual-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        e.preventDefault();
        const kind = btn.dataset.mt;
        const addr = btn.dataset.token;
        if (!kind || !addr) return;
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          if (kind === 'lock') {
            await this.toggleSellLock(addr, btn.dataset.locked === '0');
          } else if (kind === 'buylock') {
            await this.toggleBuyLock(addr, btn.dataset.locked === '0');
          } else {
            await this.submitManualTrade(kind, addr);
          }
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  async submitManualTrade(kind, addr) {
    const sym = this.tokenSymbolMap.get(addr) || addr.slice(0, 8);
    const isLive = this.tradingMode === 'live';
    let body, msg;
    if (kind === 'buy-card') {
      body = { tokenAddress: addr, direction: 'buy', cards: 1 };
      msg = `买入 ${sym} 1 张卡（≈${this.perCardBNB} BNB ${isLive ? '真实成交' : '模拟'}，可重复点击累加）`;
    } else if (kind === 'buy-amount') {
      body = { tokenAddress: addr, direction: 'buy', amountBnb: this.tradeAmount };
      msg = `买入 ${sym} ${this.tradeAmount} BNB（${isLive ? '真实成交' : '模拟'}）`;
    } else if (kind === 'sell-card') {
      body = { tokenAddress: addr, direction: 'sell', cards: 1 };
      msg = `卖出 ${sym} 1 张卡`;
    } else if (kind === 'sell-all') {
      body = { tokenAddress: addr, direction: 'sell' };
      msg = `卖出 ${sym} 全部余仓`;
    } else {
      return;
    }
    if (!window.confirm(`${msg}？命令将由实验进程 2s 内消费执行`)) return;
    try {
      const resp = await fetch(`/api/experiment/${this.experimentId}/manual-trade`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await resp.json();
      if (!json.success) throw new Error(json.error || '落命令失败');
      if (json.warning) alert(`⚠️ ${json.warning}`);
      this.flashManualStatus(`已提交：${msg}（引擎 2s 内消费）`);
      this.refreshManualStatus(true);
    } catch (err) {
      alert(`落命令失败：${err.message}`);
    }
  }

  async toggleSellLock(addr, lock) {
    const sym = this.tokenSymbolMap.get(addr) || addr.slice(0, 8);
    const msg = lock
      ? `停止卖出 ${sym}：拦截引擎一切自动卖出（策略卖腿/止损/毕业卖），手动卖出不受限，约 2s 生效`
      : `恢复卖出 ${sym}：引擎自动卖出恢复（约 2s 生效）`;
    if (!window.confirm(`${msg}？`)) return;
    try {
      const resp = await fetch(`/api/experiment/${this.experimentId}/manual-sell-lock`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenAddress: addr, locked: lock }),
      });
      const json = await resp.json();
      if (!json.success) throw new Error(json.error || '写锁失败');
      if (lock) this.manualSellLocks.add(addr); else this.manualSellLocks.delete(addr);
      this.applyFilterAndSort(); // 🔒 徽章/按钮态重绘
      this.flashManualStatus(lock ? `🔒 已停止卖出 ${sym}（2s 内生效）` : `已恢复卖出 ${sym}（2s 内生效）`);
    } catch (err) {
      alert(`停止/恢复卖出失败：${err.message}`);
    }
  }

  /** 禁止买入/恢复买入（2026-10-29，与 toggleSellLock 同构） */
  async toggleBuyLock(addr, lock) {
    const sym = this.tokenSymbolMap.get(addr) || addr.slice(0, 8);
    const msg = lock
      ? `禁止买入 ${sym}：拦截引擎一切自动买入（策略买腿/repeat-buy 再入场），手动买入不受限，约 2s 生效`
      : `恢复买入 ${sym}：引擎自动买入恢复（约 2s 生效）`;
    if (!window.confirm(`${msg}？`)) return;
    try {
      const resp = await fetch(`/api/experiment/${this.experimentId}/manual-buy-lock`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenAddress: addr, locked: lock }),
      });
      const json = await resp.json();
      if (!json.success) throw new Error(json.error || '写锁失败');
      if (lock) this.manualBuyLocks.add(addr); else this.manualBuyLocks.delete(addr);
      this.applyFilterAndSort(); // 🚫 徽章/按钮态重绘
      this.flashManualStatus(lock ? `🚫 已禁止买入 ${sym}（2s 内生效）` : `已恢复买入 ${sym}（2s 内生效）`);
    } catch (err) {
      alert(`禁止/恢复买入失败：${err.message}`);
    }
  }

  /** 命令状态轮询：pending/executing 在场 2s、空闲 10s；命令全部终态后刷新表格
   * （trades/卡数/持仓变化落地）；backtest 不轮询 */
  startManualStatusPolling() {
    if (this.tradingMode !== 'live' && this.tradingMode !== 'virtual') return;
    this.refreshManualStatus();
  }

  async refreshManualStatus(immediate = false) {
    if (this.manualStatusTimer) clearTimeout(this.manualStatusTimer);
    let hasActive = false;
    try {
      const resp = await fetch(`/api/experiment/${this.experimentId}/manual-trades`);
      const json = await resp.json();
      const rows = (json.success && json.data) || [];
      const active = rows.filter(r => r.status === 'pending' || r.status === 'executing');
      hasActive = active.length > 0;
      this.renderManualStatusBar(rows);
      // 上一轮有活跃命令、本轮全部终态 → 表格刷新（trades 已落地）
      if (this.manualStatusActive && !hasActive) {
        this.loadData();
      }
    } catch (e) {
      // 轮询失败静默重试（状态条非关键路径）
    }
    this.manualStatusActive = hasActive;
    this.manualStatusTimer = setTimeout(() => this.refreshManualStatus(),
      hasActive ? 2000 : 10000);
  }

  renderManualStatusBar(rows) {
    const bar = document.getElementById('manual-status-bar');
    if (!bar) return;
    const recent = rows.slice(0, 5);
    if (!recent.length) {
      bar.classList.add('hidden');
      return;
    }
    const STATUS_TEXT = {
      pending: '⏳排队', executing: '⚡执行中', success: '✅成交',
      failed: '❌失败', expired: '⌛过期',
    };
    bar.innerHTML = recent.map(r => {
      const param = r.cards != null
        ? `${r.cards}卡`
        : (r.direction === 'buy' ? `${Number(r.amount_bnb)}BNB` : `${Math.round((r.sell_pct ?? 1) * 100)}%`);
      const sym = this.tokenSymbolMap.get(r.token_address) || r.token_address.slice(0, 8);
      const cls = r.status === 'success' ? 'ms-ok' : (r.status === 'failed' || r.status === 'expired') ? 'ms-bad' : 'ms-wait';
      const errTip = r.error ? ` title="${String(r.error).replace(/"/g, '&quot;').slice(0, 200)}"` : '';
      return `<span class="ms-item ${cls}"${errTip}>${r.direction === 'buy' ? '买' : '卖'} ${sym} ${param} ${STATUS_TEXT[r.status] || r.status}</span>`;
    }).join('');
    bar.classList.remove('hidden');
  }

  flashManualStatus(text) {
    const bar = document.getElementById('manual-status-bar');
    if (!bar) return;
    bar.innerHTML = `<span class="ms-item ms-wait">${text}</span>`;
    bar.classList.remove('hidden');
  }

  /**
   * 打开标注模态框
   */
  openJudgeModal(tokenAddress, symbol) {
    this.currentEditingToken = tokenAddress;

    const modal = document.getElementById('judge-modal');
    const symbolEl = document.getElementById('modal-token-symbol');
    const addressEl = document.getElementById('modal-token-address');
    const noteEl = document.getElementById('judge-note');

    if (symbolEl) symbolEl.textContent = symbol || tokenAddress;
    if (addressEl) addressEl.textContent = tokenAddress;

    const judgeData = this.judgesData.get(tokenAddress);
    const categoryRadios = document.querySelectorAll('input[name="judge-category"]');
    categoryRadios.forEach(radio => {
      radio.checked = radio.value === (judgeData?.category || '');
    });

    if (noteEl) noteEl.value = judgeData?.note || '';

    if (modal) modal.classList.remove('hidden');
  }

  /**
   * 关闭标注模态框
   */
  closeJudgeModal() {
    const modal = document.getElementById('judge-modal');
    if (modal) modal.classList.add('hidden');

    const categoryRadios = document.querySelectorAll('input[name="judge-category"]');
    categoryRadios.forEach(radio => {
      radio.checked = false;
    });

    const noteEl = document.getElementById('judge-note');
    if (noteEl) noteEl.value = '';

    this.currentEditingToken = null;
  }

  /**
   * 保存标注
   */
  async saveJudge() {
    if (!this.currentEditingToken) return;

    const selectedRadio = document.querySelector('input[name="judge-category"]:checked');
    if (!selectedRadio) {
      alert('请选择一个分类');
      return;
    }

    const category = selectedRadio.value;
    const noteEl = document.getElementById('judge-note');
    const note = noteEl?.value || '';

    try {
      const response = await fetch(`/api/experiment/${this.judgeExperimentId}/tokens/${this.currentEditingToken}/judge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category, note })
      });

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const result = await response.json();
      if (!result.success) throw new Error(result.error || '保存失败');

      this.judgesData.set(this.currentEditingToken, result.data.human_judges);
      this.closeJudgeModal();
      this.renderTable();
    } catch (error) {
      console.error('保存标注失败:', error);
      alert('保存失败: ' + error.message);
    }
  }

  /**
   * 删除标注
   */
  async deleteJudge(tokenAddress) {
    if (!confirm('确定要删除这个标注吗？')) return;

    try {
      const response = await fetch(`/api/experiment/${this.judgeExperimentId}/tokens/${tokenAddress}/judge`, {
        method: 'DELETE'
      });

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const result = await response.json();
      if (!result.success) throw new Error(result.error || '删除失败');

      this.judgesData.delete(tokenAddress);
      this.renderTable();
    } catch (error) {
      console.error('删除标注失败:', error);
      alert('删除失败: ' + error.message);
    }
  }

  // ==================== 点位类型列（T216 pointType）====================

  /**
   * 每 token 的买入信号 ID 索引：成功买入成交按成交时间正序、同信号多笔成交去重
   * （与 calculateTokenPnL 同口径：只认 success 行、同款排序键）——点位类型列按买入顺序展示
   */
  buildTokenBuySignalIdsMap() {
    const buys = this.tradesData
      .filter(t => {
        const direction = t.trade_direction || t.direction || t.action;
        return (direction === 'buy' || direction === 'BUY')
          && (t.status === 'success' || t.trade_status === 'success')
          && t.signal_id && t.token_address;
      })
      .sort((a, b) => (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at))
        || (new Date(a.executed_at || a.created_at) - new Date(b.executed_at || b.created_at)));
    const map = new Map();
    for (const t of buys) {
      const list = map.get(t.token_address);
      if (!list) {
        map.set(t.token_address, [t.signal_id]);
      } else if (!list.includes(t.signal_id)) {
        list.push(t.signal_id);
      }
    }
    this.tokenBuySignalIdsMap = map;
  }

  /**
   * 加载点位类型（按买入成交的 signal_id 子集 POST——只取 metadata.pointType 子键，
   * 不拉整行大列；与叙事列同款后置加载）。失败由调用方置 error 态。
   */
  async loadPointTypeData() {
    const signalIds = [...new Set([...this.tokenBuySignalIdsMap.values()].flat())];
    if (signalIds.length === 0) {
      this.pointTypeState = 'ready';
      return;
    }
    const response = await fetch(`/api/experiment/${this.experimentId}/signals/point-types`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signalIds })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    if (!result.success || !Array.isArray(result.data)) throw new Error(result.error || '响应格式错误');
    for (const row of result.data) {
      this.pointTypeBySignalId.set(row.signal_id, row.point_type ?? null);
    }
    this.pointTypeState = 'ready';
  }

  /**
   * 点位类型列单元（主行=该代币全部买入信号的类型；明细行=该交易对匹配买入的类型），
   * 按信号顺序去重展示。各态互不冒充：类型徽章 /「-」信号无该段（策略包未启用
   * pointType 模块、非 signalGate 腿）/「⚠ 类型缺失」实验包已启用模块但信号无该段 /
   *「…」加载中 /「⚠ 信号缺失」成交关联的信号行查不到
   * @param {string[]} signalIds - 买入信号 ID（成交时间正序）
   * @returns {string} 单元 HTML
   */
  renderPointTypeCell(signalIds) {
    if (this.pointTypeState === 'error') {
      return `<span class="text-red-400 text-xs cursor-help" title="${escapeHtml(this.pointTypeError)}">加载失败</span>`;
    }
    if (!signalIds || signalIds.length === 0) {
      return '<span class="text-gray-600 text-xs" title="买入成交未关联信号（手工买入等无触发信号）">-</span>';
    }
    const seen = new Set();
    const parts = [];
    for (const signalId of signalIds) {
      const frag = this._pointTypeFragment(signalId);
      if (seen.has(frag.key)) continue;
      seen.add(frag.key);
      parts.push(frag.html);
    }
    return parts.join('');
  }

  /**
   * 单个买入信号的点位类型片段 {key, html}（key=去重键：类型 id 或占位态）
   * 字段逐键校验类型——API JSONB 形状不可控，异常显式标「数据异常」不中断整表渲染
   */
  _pointTypeFragment(signalId) {
    const pt = this.pointTypeBySignalId.get(signalId);
    if (pt === undefined) {
      // ready 态仍查无=服务端未返回该信号行；否则=加载中（刷新期命中旧缓存照常显示）
      return this.pointTypeState === 'ready'
        ? { key: '_missing', html: '<span class="text-yellow-400 text-xs cursor-help" title="成交关联的信号行未找到（trades.signal_id 在 strategy_signals 无对应行）">⚠ 信号缺失</span>' }
        : { key: '_loading', html: '<span class="text-gray-500 text-xs" title="点位类型加载中">…</span>' };
    }
    if (pt === null) {
      // 实验包已启用模块却无类型段=信号初始元数据未留存（异常形状，显式标记不冒充「无类型」；
      // 实证：bt-v274 27/900 BUY 信号初始键全丢——回测写缓冲跨批 UPDATE 整列覆盖）
      const moduleVersion = this.experimentData?.config?.strategyResolved?.modules?.pointType;
      if (typeof moduleVersion === 'string' && moduleVersion) {
        return { key: '_lost', html: `<span class="text-yellow-400 text-xs cursor-help" title="${escapeHtml(`实验策略包已启用 pointType（${moduleVersion}），但该信号行无类型段：信号初始元数据未留存`)}">⚠ 类型缺失</span>` };
      }
      return { key: '_none', html: '<span class="text-gray-600 text-xs" title="信号无点位类型段（策略包未启用 pointType 模块，或非 signalGate 买腿触发）">-</span>' };
    }
    const type = typeof pt.type === 'string' ? pt.type : '';
    const label = typeof pt.label === 'string' ? pt.label : '';
    if (!type || !label) {
      return { key: '_bad', html: `<span class="text-yellow-400 text-xs cursor-help" title="${escapeHtml('点位类型段形状异常：' + JSON.stringify(pt).slice(0, 200))}">⚠ 数据异常</span>` };
    }
    const version = typeof pt.version === 'string' ? pt.version : '';
    const isNormal = type === 'normal';
    const name = POINT_TYPE_SHORT[type] || label;
    const cls = isNormal ? 'bg-gray-600 text-white' : 'bg-indigo-900 text-indigo-100 border border-indigo-400';
    // 短名（全角宽 ≤4）单行；长名（未收录类型的完整 label）限宽折行——列宽不被长 label 撑开
    const wrapCls = fullWidth(name) <= 4
      ? 'whitespace-nowrap'
      : 'inline-block max-w-[7.5rem] whitespace-normal text-center leading-tight';
    const title = `${isNormal ? '普通点位：未命中任何类型，门链按现行全链走' : label}（${type}${version ? ' · ' + version : ''}）`;
    return {
      key: type,
      html: `<span class="px-2 py-0.5 rounded text-xs font-medium cursor-help ${wrapCls} ${cls}" title="${escapeHtml(title)}">${escapeHtml(name)}</span>`
    };
  }

  /**
   * 加载叙事分析数据（按 trades 地址子集 POST——本页只有有交易的代币有行，
   * 实验级全量接口在万级 token 回测源实验上要数分钟；后端自动处理回测→源实验）
   */
  async loadNarrativeData() {
    try {
      const addresses = [...new Set(this.tradesData.map(t => t.token_address))];
      if (addresses.length === 0) return;

      const response = await fetch(`/api/experiment/${this.experimentId}/narrative`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ addresses })
      });
      if (!response.ok) {
        console.warn(`加载叙事分析数据失败: HTTP ${response.status}`);
        return;
      }
      const result = await response.json();
      if (result.success && Array.isArray(result.data)) {
        for (const item of result.data) {
          this.narrativeDataMap.set(item.token_address, item);
        }
      }
      console.log(`加载了 ${this.narrativeDataMap.size} 条叙事分析数据`);
    } catch (error) {
      console.error('加载叙事分析数据失败:', error);
    }
  }

  /**
   * 渲染叙事评级列（Jev 方案：numericRating 3/2/1/9，reason/score 在 summary）
   * @param {string} tokenAddress - 代币地址
   * @returns {string} 叙事评级 HTML
   */
  renderNarrativeRating(tokenAddress) {
    const narrative = this.narrativeDataMap.get(tokenAddress);

    if (!narrative || !narrative.narrative?.llmAnalysis?.summary) {
      // 没有数据时，显示可点击的链接去分析
      return `
        <div class="flex items-center justify-center">
          <a href="/narrative-analyzer?address=${tokenAddress}"
             target="_blank"
             class="text-gray-500 text-xs hover:text-blue-400 transition-colors"
             title="点击进行叙事分析">
            点击分析
          </a>
        </div>
      `;
    }

    const summary = narrative.narrative.llmAnalysis.summary;
    const rating = summary.numericRating ?? 9;
    const ratingInfo = NARRATIVE_RATING_MAP[rating] || NARRATIVE_RATING_MAP[9];

    // 评级理由（Jev mapper 代码端拼接的模板串）
    const summaryStr = summary.reason || '';
    const summaryTitle = summaryStr ? summaryStr.slice(0, 200) + (summaryStr.length > 200 ? '...' : '') : '';

    // score 契约：number 或 null（历史行曾出现对象/字符串，非数字一律不显示分数，避免渲染中断）
    const totalScore = summary.score;
    const scoreText = (typeof totalScore === 'number' && !isNaN(totalScore)) ? ` (${totalScore.toFixed(0)}分)` : '';

    // 叙事分类（event:A~W / prestage 三类；null = precheck fail/no_data 未走到分类环节）
    const tokenCategory = narrative.narrative.token_category;
    const catInfo = tokenCategory ? NARRATIVE_CATEGORY_MAP[tokenCategory] : null;
    const categoryHtml = tokenCategory
      ? `<div class="mt-0.5 text-[10px] leading-tight cursor-help ${catInfo ? catInfo.cls : 'text-gray-400'}" title="${catInfo ? catInfo.title : tokenCategory}">${catInfo ? catInfo.label : tokenCategory}</div>`
      : '';

    // C88 超级IP两标签（2026-10-18 CZ 出书簇）：super_ip===1 显「超级IP」badge，
    // 口号票（五腿全中）再显「口号」小标；0/null 不显示（null=未分析/旧行无键）
    const superIp = narrative.narrative.narrativeSuperIp;
    const recognizedEntitySlogan = narrative.narrative.narrativeSuperIpSlogan;
    const superIpHtml = superIp === 1
      ? `<div class="mt-0.5 text-[10px] leading-tight cursor-help text-amber-400" title="名字指代超级IP（bsc_meme_user_name_entity_acceptance accepted≥0.5${recognizedEntitySlogan === 1 ? '；五腿全中：关联含引申+口号性 mem≥2+事件新鲜+web3共鸣' : ''}）">超级IP${recognizedEntitySlogan === 1 ? '<span class="ml-0.5 text-emerald-400">口号</span>' : ''}</div>`
      : '';

    return `
      <div class="flex flex-col items-center justify-center">
        <a href="/narrative-analyzer?address=${tokenAddress}"
           target="_blank"
           class="px-2 py-1 rounded text-xs ${ratingInfo.bgClass} ${ratingInfo.colorClass} border ${ratingInfo.borderClass} hover:opacity-80 transition-opacity"
           title="${summaryTitle || ratingInfo.label + '，点击查看详情'}"
           style="cursor: pointer; text-decoration: none;">
          ${ratingInfo.emoji} ${rating}${scoreText}
        </a>
        ${categoryHtml}
        ${superIpHtml}
      </div>
    `;
  }

  _gmgnChain(tokenChain) {
    const map = { bsc: 'bsc', eth: 'eth', ethereum: 'eth', solana: 'sol', sol: 'sol', base: 'base' };
    return map[(tokenChain || this.experimentData?.blockchain || 'bsc').toLowerCase()] || 'bsc';
  }
}

// 初始化
document.addEventListener('DOMContentLoaded', () => {
  new ExperimentTokenReturns();
});
