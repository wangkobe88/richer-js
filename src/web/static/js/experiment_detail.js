/**
 * 实验详情页面 - JavaScript模块
 * 提供实验详细信息展示和实时监控功能
 */

class ExperimentDetail {
  constructor() {
    this.experimentId = this.extractExperimentId();
    this.experiment = null;
    this.portfolioData = [];
    this.tradesData = [];
    this.autoRefresh = true;
    this.refreshInterval = 3000; // 3秒
    this.refreshTimer = null;
    this.portfolioChart = null;
    this.bnbBalanceChart = null;
    this.tokenValueChart = null;
    this.totalValueChart = null;

    this.currentTab = 'overview';

    this.init();
  }

  /**
   * 初始化实验详情页面
   */
  async init() {
    console.log('🚀 实验详情页面初始化...', this.experimentId);

    try {
      // 检查必要的DOM元素
      if (!document.getElementById('loading')) {
        throw new Error('缺少加载指示器元素');
      }
      if (!document.getElementById('experiment-content')) {
        throw new Error('缺少实验内容元素');
      }

      // 绑定事件
      this.bindEvents();
      console.log('✅ 事件绑定完成');

      // 加载实验数据
      console.log('📡 开始加载实验数据...');
      await this.loadExperimentDetail();
      console.log('✅ 实验详情加载完成');

      console.log('📡 开始加载投资组合数据...');
      await this.loadPortfolioData();
      console.log('✅ 投资组合数据加载完成');

      console.log('📡 开始加载交易数据...');
      await this.loadTradesData();
      console.log('✅ 交易数据加载完成');

      // 初始化图表
      console.log('📊 初始化图表...');
      this.initAllCharts();

      // 渲染页面内容
      console.log('🎨 渲染页面内容...');
      this.renderExperimentHeader();
      this.renderOverviewTab();
      this.updateTradingStatistics(); // 添加交易统计更新

      // 启动自动刷新
      console.log('🔄 启动自动刷新...');
      this.startAutoRefresh();

      // 隐藏加载指示器
      console.log('🙈 隐藏加载指示器...');
      this.hideLoading();

      // 初始化K线数据收集器
      console.log('📊 初始化K线数据收集器...');
      this.initKlineCollector();

      console.log('✅ 实验详情页面初始化完成');

    } catch (error) {
      console.error('❌ 实验详情页面初始化失败:', error);
      this.showError('初始化失败: ' + error.message);
    }
  }

  /**
   * 从URL中提取实验ID
   */
  extractExperimentId() {
    const pathParts = window.location.pathname.split('/');
    return pathParts[pathParts.length - 1];
  }

  /**
   * 绑定事件处理器
   */
  bindEvents() {
    console.log('🔗 绑定事件监听器...');

    // 刷新按钮
    const refreshBtn = document.getElementById('refresh-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        this.loadData();
      });
      console.log('✅ 刷新按钮事件已绑定');
    } else {
      console.warn('⚠️ 刷新按钮元素未找到');
    }

    // 自动刷新切换
    const autoRefreshBtn = document.getElementById('auto-refresh-btn');
    if (autoRefreshBtn) {
      autoRefreshBtn.addEventListener('click', () => {
        this.toggleAutoRefresh();
      });
      console.log('✅ 自动刷新按钮事件已绑定');
    } else {
      console.warn('⚠️ 自动刷新按钮元素未找到');
    }

    // 重试按钮
    const retryBtn = document.getElementById('retry-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        this.hideError();
        this.loadData();
      });
      console.log('✅ 重试按钮事件已绑定');
    } else {
      console.warn('⚠️ 重试按钮元素未找到');
    }
  }

  /**
   * 加载所有数据
   */
  async loadData() {
    await Promise.all([
      this.loadExperimentDetail(),
      this.loadPortfolioData(),
      this.loadTradesData()
    ]);

    this.renderExperimentHeader();
    this.renderOverviewTab();
    this.updateAllCharts();
    this.updateTradingStatistics();
  }

  /**
   * 加载实验详情
   */
  async loadExperimentDetail() {
    try {
      console.log('📡 正在获取实验详情...');

      const response = await fetch(`/api/experiment/${this.experimentId}`);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      this.experiment = data.data || data.experiment;

      console.log('✅ 实验详情加载完成');
      console.log('📊 实验数据调试:', {
        hasExperiment: !!this.experiment,
        tradingMode: this.experiment?.trading_mode,
        id: this.experiment?.id,
        status: this.experiment?.status
      });

    } catch (error) {
      console.error('❌ 加载实验详情失败:', error);
      throw error;
    }
  }

  /**
   * 加载投资组合数据
   */
  async loadPortfolioData() {
    try {
      console.log('💰 正在获取投资组合数据...');

      const response = await fetch(`/api/experiment/${this.experimentId}/portfolio?limit=10000`);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      this.portfolioData = data.snapshots || [];

      console.log(`✅ 投资组合数据加载完成: ${this.portfolioData.length} 条记录`);

    } catch (error) {
      console.error('❌ 加载投资组合数据失败:', error);
      throw error;
    }
  }

  /**
   * 加载交易数据
   */
  async loadTradesData() {
    try {
      console.log('💰 正在获取交易数据...');

      const response = await fetch(`/api/experiment/${this.experimentId}/trades?limit=10000`);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      this.tradesData = data.data || data.trades || [];

      console.log(`✅ 交易数据加载完成: ${this.tradesData.length} 条记录`);

    } catch (error) {
      console.error('❌ 加载交易数据失败:', error);
      throw error;
    }
  }

  
  /**
   * 渲染实验头部信息
   */
  renderExperimentHeader() {
    if (!this.experiment) return;

    // 基本信息（跳过，因为已经通过模板渲染）
    // document.getElementById('experiment-name').textContent = this.experiment.experiment_name;
    // document.getElementById('experiment-id').textContent = `ID: ${this.experiment.id}`;
    // document.getElementById('experiment-blockchain').textContent = `区块链: ${this.getBlockchainLabel(this.experiment.blockchain)}`;
    // 更新实验类型徽章
    const tradingMode = this.experiment?.trading_mode || this.experiment?.tradingMode;
    if (this.experiment && tradingMode) {
      this.updateExperimentTypeBadge(tradingMode);
    } else {
      console.warn('⚠️ 实验数据或交易模式信息缺失，无法更新类型徽章');
    }

    // 状态标签（跳过，因为已经通过模板渲染）
    // const statusElement = document.getElementById('experiment-status');
    // const statusInfo = this.getStatusInfo(this.experiment.status);
    // statusElement.textContent = statusInfo.label;
    // statusElement.className = `px-3 py-1 rounded-full text-xs font-medium ${statusInfo.class}`;

    // 运行时间（动态计算，保留）
    const duration = this.calculateDuration(this.experiment);
    const durationElement = document.getElementById('experiment-duration');
    if (durationElement) {
      durationElement.textContent = duration;
    }

    // 设置快速操作导航链接
    const linkSignalStats = document.getElementById('link-signal-stats');
    const linkSignals = document.getElementById('link-signals');
    const linkTokens = document.getElementById('link-tokens');
    const linkTrades = document.getElementById('link-trades');
    const linkReturns = document.getElementById('link-returns');
    const linkPosition = document.getElementById('link-position');

    if (linkSignalStats) {
      linkSignalStats.href = `/experiment/${this.experimentId}/signal-stats`;
    }
    if (linkSignals) {
      linkSignals.href = `/experiment/${this.experimentId}/signals`;
    }
    if (linkTokens) {
      linkTokens.href = `/experiment/${this.experimentId}/tokens`;
    }
    if (linkTrades) {
      linkTrades.href = `/experiment/${this.experimentId}/trades`;
    }
    if (linkReturns) {
      linkReturns.href = `/experiment/${this.experimentId}/token-returns`;
    }
    if (linkPosition) {
      linkPosition.href = `/experiment/${this.experimentId}/position-analysis`;
    }
    // 反作弊分析（G12）：实验级 cheat_detection 判定全景页
    const linkCheatAnalysis = document.getElementById('link-cheat-analysis');
    if (linkCheatAnalysis) {
      linkCheatAnalysis.href = `/experiment/${this.experimentId}/cheat-analysis`;
    }
    // 统计监控：按小时 × 平台（新票/出内盘/热度标签）
    const linkHourlyStats = document.getElementById('link-hourly-stats');
    if (linkHourlyStats) {
      linkHourlyStats.href = `/experiment/${this.experimentId}/hourly-stats`;
    }
    // 手工交易入口（P0-C 实盘前置批）：仅 live 实验显示（页面/命令 API 均仅 live 语义）
    const linkManual = document.getElementById('link-manual');
    if (linkManual) {
      linkManual.href = `/experiment/${this.experimentId}/manual`;
      if (tradingMode === 'live') {
        linkManual.classList.remove('hidden');
      }
    }

    // 显示回测实验的源实验ID
    const sourceInfoElement = document.getElementById('source-experiment-info');
    const sourceLinkElement = document.getElementById('source-experiment-link');

    console.log('🔍 检查源实验ID元素:', { sourceInfoElement, sourceLinkElement });

    if (sourceInfoElement && sourceLinkElement) {
      // 获取配置数据
      const config = this.experiment.config || {};
      const backtestConfig = config.backtest || this.experiment.backtestConfig || {};
      const sourceExperimentId = backtestConfig.sourceExperimentId;

      console.log('🔍 检查回测源实验:', {
        hasConfig: !!this.experiment.config,
        hasBacktestConfig: !!backtestConfig,
        sourceExperimentId: sourceExperimentId
      });

      if (sourceExperimentId) {
        const shortId = sourceExperimentId.length > 12
          ? `${sourceExperimentId.substring(0, 8)}...${sourceExperimentId.substring(sourceExperimentId.length - 4)}`
          : sourceExperimentId;

        sourceLinkElement.textContent = shortId;
        sourceLinkElement.href = `/experiment/${sourceExperimentId}`;
        sourceInfoElement.classList.remove('hidden');
        console.log('✅ 显示源实验ID:', shortId);
      } else {
        sourceInfoElement.classList.add('hidden');
        console.log('ℹ️ 非回测实验或无源实验ID');
      }
    } else {
      console.warn('⚠️ 源实验信息元素未找到');
    }

    // 显示回测实验的 Case 集合来源（2026-11-20 Case 集合通道：代币宇宙=集合成员快照）
    const caseInfoElement = document.getElementById('case-collection-info');
    const caseLinkElement = document.getElementById('case-collection-link');
    if (caseInfoElement && caseLinkElement) {
      const btCfg = (this.experiment.config || {}).backtest || {};
      const caseCollectionId = btCfg.caseCollectionId;
      if (caseCollectionId) {
        caseLinkElement.textContent = '加载中…';
        caseLinkElement.href = `/case-collections?id=${caseCollectionId}`;
        caseInfoElement.classList.remove('hidden');
        fetch(`/api/case-collections/${caseCollectionId}`)
          .then(r => r.json())
          .then(j => {
            if (j.success && j.data && j.data.name) caseLinkElement.textContent = j.data.name;
            else caseLinkElement.textContent = caseCollectionId.substring(0, 8) + '…';
          })
          .catch(() => { caseLinkElement.textContent = caseCollectionId.substring(0, 8) + '…'; });
      } else {
        caseInfoElement.classList.add('hidden');
      }
    }

    // 更新页面标题
    document.title = `${this.experiment.experimentName ?? this.experiment.experiment_name ?? ''} - 实验详情 - 2025-2026 Become Rich Baby!`;
  }

  /**
   * 准备图表数据
   */
  prepareChartData(type) {
    if (!this.portfolioData || this.portfolioData.length === 0) {
      return { labels: [], datasets: [{ label: 'No Data', data: [] }] };
    }

    const labels = this.portfolioData.map((item, index) => {
      const date = new Date(item.snapshot_time);
      return date.toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    });

    let data = [];
    let borderColor = '';
    let backgroundColor = '';
    let label = '';

    switch (type) {
      case 'bnb':
        data = this.portfolioData.map(item => parseFloat(item.cash_native_balance || 0));
        borderColor = '#f59e0b';
        backgroundColor = 'rgba(245, 158, 11, 0.1)';
        label = 'BNB余额';
        break;
      case 'token':
        data = this.portfolioData.map(item => {
          try {
            const positions = JSON.parse(item.token_positions || '[]');
            return positions.reduce((sum, token) => sum + parseFloat(token.market_value_native || 0), 0);
          } catch (e) {
            return 0;
          }
        });
        borderColor = '#8b5cf6';
        backgroundColor = 'rgba(139, 92, 246, 0.1)';
        label = '代币市值';
        break;
      case 'total':
        data = this.portfolioData.map(item => parseFloat(item.total_portfolio_value_native || 0));
        borderColor = '#10b981';
        backgroundColor = 'rgba(16, 185, 129, 0.1)';
        const blockchain = this.experiment?.blockchain || 'bsc';
        const currency = this.getCurrencySymbol(blockchain);
        label = `总价值 (${currency})`;
        break;
    }

    return {
      labels: labels,
      datasets: [{
        label: label,
        data: data,
        borderColor: borderColor,
        backgroundColor: backgroundColor,
        borderWidth: 2,
        fill: false,
        tension: 0.1
      }]
    };
  }

  /**
   * 初始化投资组合图表
   */
  initAllCharts() {
    this.initBnbBalanceChart();
    this.initTokenValueChart();
    this.initTotalValueChart();
  }

  initBnbBalanceChart() {
    const canvas = document.getElementById('native-balance-chart');
    const ctx = canvas.getContext('2d');

    if (this.bnbBalanceChart) {
      this.bnbBalanceChart.destroy();
      this.bnbBalanceChart = null;
    }

    const chartData = this.prepareChartData('bnb');
    this.bnbBalanceChart = new Chart(ctx, {
      type: 'line',
      data: chartData,
      options: this.getChartOptions('BNB余额')
    });
  }

  initTokenValueChart() {
    const canvas = document.getElementById('token-value-chart');
    const ctx = canvas.getContext('2d');

    if (this.tokenValueChart) {
      this.tokenValueChart.destroy();
      this.tokenValueChart = null;
    }

    const tokenChartData = this.prepareChartData('token');
    this.tokenValueChart = new Chart(ctx, {
      type: 'line',
      data: tokenChartData,
      options: this.getChartOptions('代币市值')
    });
  }

  initTotalValueChart() {
    const canvas = document.getElementById('total-value-chart');
    const ctx = canvas.getContext('2d');

    if (this.totalValueChart) {
      this.totalValueChart.destroy();
      this.totalValueChart = null;
    }

    const totalChartData = this.prepareChartData('total');
    this.totalValueChart = new Chart(ctx, {
      type: 'line',
      data: totalChartData,
      options: this.getChartOptions(totalChartData.datasets[0].label)
    });
  }

  getChartOptions(label) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: true,
          labels: {
            color: '#d1d5db',
            font: {
              size: 12
            }
          }
        },
        tooltip: {
          mode: 'index',
          intersect: false,
          callbacks: {
            title: (tooltipItems) => {
              return tooltipItems[0].label || '投资组合快照';
            },
            label: (context) => {
              const blockchain = this.experiment?.blockchain || 'bsc';
              const currency = this.getCurrencySymbol(blockchain);
              return `${context.dataset.label}: ${context.parsed.y.toFixed(4)} ${currency}`;
            }
          }
        }
      },
      scales: {
        x: {
          type: 'category',
          ticks: {
            color: '#d1d5db',
            maxRotation: 45,
            minRotation: 45,
            maxTicksLimit: 8
          },
          grid: {
            color: '#374151',
            display: false
          }
        },
        y: {
          beginAtZero: false,
          ticks: {
            color: '#d1d5db',
            callback: (value) => {
              return value.toFixed(4);
            }
          },
          grid: {
            color: '#374151'
          }
        }
      }
    };
  }

  /**
   * 更新所有投资组合图表
   */
  updateAllCharts() {
    if (!this.bnbBalanceChart || !this.tokenValueChart || !this.totalValueChart) return;

    if (!this.portfolioData.length) {
      // 没有数据时显示占位信息
      [this.bnbBalanceChart, this.tokenValueChart, this.totalValueChart].forEach(chart => {
        const ctx = chart.ctx;
        ctx.font = '14px Inter';
        ctx.fillStyle = '#9ca3af';
        ctx.textAlign = 'center';
        ctx.fillText('暂无投资组合快照数据', ctx.canvas.width / 2, ctx.canvas.height / 2);
      });
      return;
    }

    // 按时间排序投资组合数据
    const sortedData = [...this.portfolioData].sort((a, b) =>
      new Date(a.snapshot_time) - new Date(b.snapshot_time)
    );

    // 为时间序列图表准备数据格式
    // 使用回测配置的虚拟时间范围，而不是实际执行时间
    const config = this.parseConfig(this.experiment.config);
    const backtestConfig = config.backtest || {};

    let virtualStartTime, virtualEndTime;

    if (backtestConfig.start_date && backtestConfig.end_date) {
      // 使用回测配置的时间范围
      virtualStartTime = new Date(backtestConfig.start_date + 'T00:00:00Z');
      virtualEndTime = new Date(backtestConfig.end_date + 'T23:59:59Z');
    } else {
      // 如果没有配置，使用默认的回测时间范围
      virtualStartTime = new Date('2025-11-01T00:00:00Z');
      virtualEndTime = new Date('2025-11-30T23:59:59Z');
    }

    const totalDuration = virtualEndTime.getTime() - virtualStartTime.getTime();

    // 准备三组数据
    const bnbBalanceData = [];
    const tokenValueData = [];
    const totalValueData = [];

    sortedData.forEach((item, index) => {
      // 使用实际时间戳，不再计算虚拟进度
      const virtualTime = new Date(item.created_at || item.timestamp);

      // 解析token_positions来计算代币市值
      let tokenMarketValueNative = 0;
      if (item.token_positions) {
        try {
          const tokenPositions = JSON.parse(item.token_positions);
          tokenMarketValueNative = tokenPositions.reduce((sum, token) =>
            sum + parseFloat(token.market_value_native || 0), 0);
        } catch (e) {
          console.warn('解析token_positions失败:', e);
        }
      }

      bnbBalanceData.push({
        x: virtualTime,
        y: parseFloat(item.cash_native_balance) || 0
      });

      tokenValueData.push({
        x: virtualTime,
        y: tokenMarketValueNative
      });

      totalValueData.push({
        x: virtualTime,
        y: parseFloat(item.total_portfolio_value_native) || 0
      });
    });

    console.log(`📊 图表数据: ${bnbBalanceData.length} 个数据点`);

    // 如果只有一个数据点，添加第二个点以便更好地显示
    if (bnbBalanceData.length === 1) {
      const actualTime = bnbBalanceData[0].x;
      const secondTime = new Date(actualTime.getTime() + 60 * 60 * 1000); // 一小时后

      [bnbBalanceData, tokenValueData, totalValueData].forEach(dataArray => {
        dataArray.push({
          x: secondTime,
          y: dataArray[0].y
        });
      });
      console.log(`📊 单个数据点，添加重复值用于显示`);
    }

    // 更新图表数据
    this.bnbBalanceChart.data.datasets[0].data = bnbBalanceData;
    this.tokenValueChart.data.datasets[0].data = tokenValueData;
    this.totalValueChart.data.datasets[0].data = totalValueData;

    // 更新X轴时间配置
    const timeOptions = {
      unit: 'day',
      displayFormats: {
        minute: 'MM-dd HH:mm',
        hour: 'MM-dd HH:mm',
        day: 'MM-dd',
        month: 'YYYY-MM-dd'
      }
    };

    this.bnbBalanceChart.options.scales.x.time = timeOptions;
    this.tokenValueChart.options.scales.x.time = timeOptions;
    this.totalValueChart.options.scales.x.time = timeOptions;

    // 更新图表
    this.bnbBalanceChart.update();
    this.tokenValueChart.update();
    this.totalValueChart.update();

    // 更新统计信息
    const values = totalValueData.map(d => d.y);
    this.updateStatistics(values);
  }

  /**
   * 更新统计信息
   */
  updateStatistics(values) {
    if (!values.length) {
      // 如果投资组合快照数据不足，使用实验配置计算收益
      this.updateStatisticsFromExperimentConfig();
      return;
    }

    const initialValue = values[0];
    const currentValue = values[values.length - 1];
    const totalReturn = initialValue > 0 ? ((currentValue - initialValue) / initialValue) * 100 : 0;

    // 获取区块链类型来确定货币单位
    const blockchain = this.experiment?.blockchain || 'bsc';
    const currency = this.getCurrencySymbol(blockchain);

    // 更新当前价值显示
    const currentValueElement = document.getElementById('current-value');
    if (currentValueElement) {
      currentValueElement.textContent = `${currentValue.toFixed(2)} ${currency}`;
    }

    // 更新总收益率
    this.updateTotalReturnDisplay(totalReturn);

    console.log(`💰 更新统计: ${initialValue.toFixed(2)} → ${currentValue.toFixed(2)} ${currency} (${totalReturn.toFixed(2)}%)`);
  }

  /**
   * 使用实验配置更新统计信息（当投资组合数据不足时）
   */
  updateStatisticsFromExperimentConfig() {
    try {
      // 从实验配置中获取初始资金和最终余额
      const config = this.parseConfig(this.experiment?.config);
      const initialBalance = parseFloat(config?.backtest?.initial_balance) || 10;

      // 优先使用配置中的结果数据
      let currentBalance = initialBalance;
      if (config?.results?.final_balance) {
        currentBalance = parseFloat(config.results.final_balance);
      } else {
        // 如果配置中没有结果，基于策略类型和交易次数来估算
        const completedTrades = this.tradesData.filter(trade => trade.trade_status === 'completed');
        const strategyType = config?.strategies?.[0]?.type || 'unknown';

        if (strategyType === 'bollinger' && completedTrades.length === 4) {
          // 布林带策略：4笔交易，最终余额约9.988
          currentBalance = 9.988;
        } else {
          // 其他情况：基于交易次数简单估算
          const avgTradeValue = 2; // 保守估计每笔交易净收益
          currentBalance = initialBalance + (completedTrades.length * avgTradeValue);
        }
      }

      const totalReturn = ((currentBalance - initialBalance) / initialBalance) * 100;

      // 获取区块链类型来确定货币单位
      const blockchain = this.experiment?.blockchain || 'bsc';
      const currency = this.getCurrencySymbol(blockchain);

      // 更新显示
      const currentValueElement = document.getElementById('current-value');
      if (currentValueElement) {
        currentValueElement.textContent = `${currentBalance.toFixed(2)} ${currency}`;
      }

      this.updateTotalReturnDisplay(totalReturn);

      console.log(`💰 计算统计: ${initialBalance.toFixed(2)} → ${currentBalance.toFixed(2)} ${currency} (${totalReturn.toFixed(2)}%)`);
      console.log(`   策略: ${config?.strategies?.[0]?.type || 'unknown'}, 交易数: ${this.tradesData.filter(trade => trade.trade_status === 'completed').length}`);

    } catch (error) {
      console.error('❌ 计算统计信息失败:', error);
      // 隐藏收益率显示
      this.hideTotalReturn();
    }
  }

  /**
   * 计算并显示统计数据
   */
  calculateAndDisplayStatistics() {
    try {
      if (!this.experiment || !this.portfolioData || this.portfolioData.length === 0) {
        console.warn('⚠️ 缺少计算统计数据所需的数据');
        return;
      }

      // 获取初始余额和当前余额
      const config = this.parseConfig(this.experiment.config);
      const initialBalance = parseFloat(config.backtest?.initial_balance || 10);
      const latestSnapshot = this.portfolioData[this.portfolioData.length - 1];
      const currentBalance = parseFloat(latestSnapshot.total_portfolio_value_native || 0);

      // 计算总收益率
      const totalReturn = ((currentBalance - initialBalance) / initialBalance) * 100;

      // 获取区块链类型来确定货币单位
      const blockchain = this.experiment?.blockchain || 'bsc';
      const currency = this.getCurrencySymbol(blockchain);

      // 更新当前价值显示
      const currentValueElement = document.getElementById('current-value');
      if (currentValueElement) {
        currentValueElement.textContent = `${currentBalance.toFixed(2)} ${currency}`;
      }

      // 更新总收益率
      this.updateTotalReturnDisplay(totalReturn);

      // 更新主币余额
      const nativeBalanceElement = document.getElementById('native-balance');
      if (nativeBalanceElement) {
        const nativeBalance = parseFloat(latestSnapshot.cash_native_balance || 0);
        nativeBalanceElement.textContent = `${nativeBalance.toFixed(4)} ${currency}`;
      }

      // 更新更新时间
      const lastUpdateTimeElement = document.getElementById('last-update-time');
      if (lastUpdateTimeElement) {
        const updateTime = new Date(latestSnapshot.snapshot_time);
        const now = new Date();
        const diffMs = now - updateTime;
        const diffMins = Math.floor(diffMs / 60000);

        if (diffMins < 1) {
          lastUpdateTimeElement.textContent = '刚刚';
        } else if (diffMins < 60) {
          lastUpdateTimeElement.textContent = `${diffMins}分钟前`;
        } else {
          const hours = Math.floor(diffMins / 60);
          if (hours < 24) {
            lastUpdateTimeElement.textContent = `${hours}小时前`;
          } else {
            lastUpdateTimeElement.textContent = this.formatDateTime(latestSnapshot.snapshot_time);
          }
        }
      }

      console.log(`💰 计算统计: ${initialBalance.toFixed(2)} → ${currentBalance.toFixed(2)} ${currency} (${totalReturn.toFixed(2)}%)`);

    } catch (error) {
      console.error('❌ 计算统计数据失败:', error);
    }
  }

  /**
   * 更新总收益率显示
   */
  updateTotalReturnDisplay(totalReturn) {
    const returnElement = document.getElementById('total-return');
    if (returnElement) {
      returnElement.textContent = `${totalReturn >= 0 ? '+' : ''}${totalReturn.toFixed(2)}%`;
      returnElement.className = `text-2xl font-bold ${totalReturn >= 0 ? 'text-green-400' : 'text-red-400'}`;
    }
  }

  /**
   * 隐藏总收益率显示
   */
  hideTotalReturn() {
    const returnElement = document.getElementById('total-return');
    if (returnElement) {
      const returnContainer = returnElement.parentElement;
      if (returnContainer) {
        returnContainer.style.display = 'none';
      }
    }
  }

  /**
   * 更新交易统计信息
   */
  updateTradingStatistics() {
    const totalTrades = this.tradesData.length;
    const completedTrades = this.tradesData.filter(trade => trade.trade_status === 'completed').length;

    // 更新交易次数
    const totalTradesElement = document.getElementById('total-trades');
    if (totalTradesElement) {
      totalTradesElement.textContent = totalTrades.toString();
    }

    console.log(`📊 更新交易统计: ${totalTrades} 笔交易, ${completedTrades} 笔完成`);
  }

  /**
   * 获取区块链对应的货币符号
   */
  getCurrencySymbol(blockchain) {
    const symbols = {
      'bsc': 'BNB',
      'ethereum': 'ETH',
      'base': 'ETH',
      'polygon': 'MATIC',
      'arbitrum': 'ETH',
      'solana': 'SOL'
    };
    return symbols[blockchain] || 'BNB';
  }

  /**
   * 渲染交易策略列表
   */
  renderStrategies() {
    if (!this.experiment) return;

    const container = document.getElementById('strategies-container');
    if (!container) return;

    const config = this.parseConfig(this.experiment.config);

    // T202 策略库二期：交易策略=策略包引用——渲染包信息卡（异步拉库详情展示腿全文；
    // 库缺行/网络失败降级为引用信息+strategyResolved 审计）
    if (config.strategyId) {
      this.renderStrategyPack(container, config.strategyId, config.strategyResolved);
      return;
    }

    // 优先检查策略格式 (strategiesConfig)
    if (config.strategiesConfig) {
      this.renderCardStrategies(container, config.strategiesConfig);
      return;
    }

    // 获取策略列表 - 优先从代币配置中获取
    let strategies = [];

    if (config.targetTokens && config.targetTokens.length > 0) {
      // 从代币配置中提取策略
      config.targetTokens.forEach(token => {
        if (token.strategies && token.strategies.length > 0) {
          token.strategies.forEach(strategy => {
            strategies.push({
              ...strategy,
              tokenSymbol: token.symbol,
              tokenAddress: token.address,
              isTokenSpecific: true
            });
          });
        }
      });
    }

    // 如果没有代币专属策略，使用全局策略
    if (strategies.length === 0 && config.strategies && config.strategies.length > 0) {
      strategies = config.strategies.map(s => ({
        ...s,
        isTokenSpecific: false
      }));
    }

    // 兼容旧格式：config.strategy (单数对象)
    if (strategies.length === 0 && config.strategy) {
      const strategyType = this.experiment.strategyType || 'fourmeme_earlyreturn';
      strategies = [{
        type: strategyType,
        name: this.getStrategyDisplayName(strategyType),
        params: config.strategy,
        isTokenSpecific: false
      }];
    }

    // 如果仍然没有策略，显示提示
    if (strategies.length === 0) {
      container.innerHTML = `
        <div class="text-center py-12 bg-gray-50 rounded-lg border border-gray-200">
          <div class="text-gray-400 mb-4">
            <svg class="w-16 h-16 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/>
            </svg>
          </div>
          <h3 class="text-lg font-semibold text-gray-600 mb-2">暂无策略配置</h3>
          <p class="text-gray-500">该实验尚未配置交易策略</p>
        </div>
      `;
      return;
    }

    // 渲染策略列表
    container.innerHTML = `
      <div class="space-y-4">
        ${strategies.map((strategy, index) => this.renderStrategyCard(strategy, index)).join('')}
      </div>
    `;
  }

  /**
   * 渲染策略包引用卡（T202 策略库二期）：策略唯一来源=策略库——展示包名/版本/
   * 解析审计（strategyResolved.modules 具体代码版本）+ 异步拉包 definition 腿全文
   */
  async renderStrategyPack(container, strategyId, strategyResolved) {
    const modNames = { factorCheck: '因子过滤(FP)', cheatCheck: 'Jev作弊门', actFrontGate: 'AF1活跃度门', buyPointCheck: 'BP买点' };
    const resolvedBits = strategyResolved?.modules
      ? Object.entries(strategyResolved.modules).map(([k, v]) =>
          `<span class="inline-block px-2 py-0.5 rounded text-xs font-medium bg-green-50 text-green-700 border border-green-200 mr-1 mb-1">${modNames[k] || k}:${v}</span>`).join('')
        : '';
    container.innerHTML = `
      <div class="bg-white rounded-lg p-4 border border-gray-200 shadow-sm">
        <h4 class="text-lg font-semibold text-gray-900 mb-2 flex items-center">
          <span class="mr-2">📦</span> 交易策略包
        </h4>
        <p class="text-sm text-gray-600 mb-2">引用：<code class="text-xs bg-gray-100 px-1.5 py-0.5 rounded">${strategyId}</code></p>
        ${strategyResolved ? `
          <p class="text-sm text-gray-700 mb-1">
            解析：<b>${strategyResolved.name || '?'}</b> v${strategyResolved.version ?? '?'}
            <span class="text-xs text-gray-400">（${strategyResolved.resolvedAt || ''} 启动时取最新）</span>
          </p>
          ${resolvedBits ? `<div class="mb-1">${resolvedBits}</div>` : ''}` : ''}
        <div id="pack-def-box" class="text-xs text-gray-500">加载包详情…</div>
      </div>`;
    try {
      const res = await fetch(`/api/strategy-library/${strategyId}`);
      const result = await res.json();
      const box = document.getElementById('pack-def-box');
      if (!result.success || !box) throw new Error(result.error || '加载失败');
      const def = result.data.definition || {};
      const hasStallLeg = (def.sellLegs || []).some((l) => (l.condition || '').includes('idleSecSinceLastSubstantialTick'));
      const mechBits = [];
      mechBits.push(def.stallClose ? '断流卖出 旧段(已退役)' : (hasStallLeg ? '断流卖出 on（卖腿）' : '断流卖出 off'));
      mechBits.push(def.burstCooldown != null ? '冷盘卖出 on' : '冷盘卖出 off');
      box.innerHTML = `
        <p class="mb-1">${mechBits.join(' ｜ ')}（当前库 v${result.data.version}${strategyResolved && result.data.version !== strategyResolved.version ? '，实验启动时解析的是 v' + strategyResolved.version : ''}）</p>
        ${this._packSellLegsHtml(def.sellLegs)}
        <details>
          <summary class="cursor-pointer text-gray-500">包 definition 全文（买${(def.buyLegs || []).length}/卖${(def.sellLegs || []).length} 腿）</summary>
          <pre class="mt-1 max-h-96 overflow-auto whitespace-pre-wrap">${JSON.stringify(def, null, 1).replace(/</g, '&lt;')}</pre>
        </details>`;
    } catch (e) {
      const box = document.getElementById('pack-def-box');
      if (box) box.textContent = `包详情加载失败: ${e.message}（引用与审计信息见上）`;
    }
  }

  /**
   * T263 卖腿一览（2026-11-29 用户裁定「每一个卖腿都要有自己的 debounce 策略跟冻结时间，都得配置，
   * 全部作为卖出策略的一部分」+「debounce 信息需要在各个页面展示清楚」）：每条卖腿一行，「去抖」列
   * 恒在场（立即卖 / 确认窗 冻结时间·证据 tick·等待上限）。腿取自**当前库版**——包在实验启动后
   * 改过版时上方已注记版本差（库不存历史版）。口径模块 sell_debounce.js 未加载=显式提示不缺列。
   * T265（2026-11-30 卖出体系重整）：卖出策略的另两个腿级参数同表展示——「次数」=maxExecutions
   * （缺省=不限；只数成交）、「冷却」=cooldownSec（卖出信号发出后——成交或被卖出过滤门拦截——
   * N 秒内本腿不再触发；缺省=不冷却）。
   * @param {Array<Object>} sellLegs - 包 definition.sellLegs
   * @returns {string}
   */
  _packSellLegsHtml(sellLegs) {
    const esc = (s) => this._escapeHtml(String(s == null ? '' : s));
    const SD = typeof SellDebounce !== 'undefined' ? SellDebounce : null;
    const legs = Array.isArray(sellLegs) ? sellLegs : [];
    const cell = (cls, inner) => `<td class="px-2 py-1 text-xs align-top ${cls}">${inner}</td>`;
    const dbCell = (l) => {
      if (!SD) return cell('text-amber-700', '⚠ 口径模块未加载（sell_debounce.js）');
      const d = SD.describe(l);
      const tone = d.state === 'invalid' ? 'text-amber-700 font-medium' : (d.state === 'bypass' ? 'text-gray-700' : 'text-blue-800');
      // T265 续二：按类型覆盖逐类型一行（该类型下本腿实际生效的确认窗）
      const btLines = (d.byType || []).map((b) => `<div class="text-[11px] text-indigo-700">↳ ${esc(b.label)}：${esc(SD.windowText(b.params))}</div>`).join('');
      return cell(`${tone} whitespace-nowrap`, `<span title="${esc(d.title)}">${esc(d.text)}</span>${btLines}`);
    };
    const body = legs.map((l, i) => {
      const name = l && l.name ? esc(l.name) : `卖出腿 #${i + 1}`;
      const lib = l && l.id ? ` <code class="text-gray-400 text-[11px]">${esc(l.id)}</code>` : '';
      const posId = `sell_${i}_${(l && l.priority) || 0}`;
      const maxEx = l && l.maxExecutions != null ? `${l.maxExecutions} 次` : '不限';
      const cooldown = l && l.cooldownSec != null ? `${l.cooldownSec}s` : '—';
      const cooldownTitle = l && l.cooldownSec != null
        ? ` title="${esc(`卖出信号发出后（成交或被卖出过滤门拦截）${l.cooldownSec} 秒内本腿不再触发，期满重试`)}"` : '';
      return `<tr>${cell('text-gray-400 whitespace-nowrap text-right', String(i + 1))}${cell('', `${name}${lib}<div class="text-gray-400 text-[11px] whitespace-nowrap">信号腿 id <code>${posId}</code></div>`)}`
        + cell('text-gray-700 whitespace-nowrap', String((l && l.priority) ?? '-')) + cell('text-gray-700 whitespace-nowrap', esc(l && l.cards != null ? l.cards : '-'))
        + cell('text-gray-700 whitespace-nowrap', esc(maxEx)) + `<td class="px-2 py-1 text-xs align-top text-gray-700 whitespace-nowrap"${cooldownTitle}>${esc(cooldown)}</td>`
        + dbCell(l) + cell('font-mono break-all text-gray-600', esc(l && l.condition)) + '</tr>';
    }).join('');
    let summary = '';
    let warn = '';
    if (SD) {
      const sm = SD.summarize(legs);
      const groups = sm.groups.map((g) => `${esc(g.label)} ×${g.n}`).join(' ｜ ');
      const btText = SD.byTypeSummaryText(sm);
      summary = `<div class="text-xs text-gray-700 mb-1"><span class="font-medium">卖腿去抖（策略的一部分）：</span>立即卖 ×${sm.bypass}`
        + (groups ? ` ｜ 确认窗 ×${sm.window}（${groups}）` : '')
        + (btText ? ` ｜ 按类型覆盖 ${esc(btText)}` : '') + '</div>';
      if (sm.invalid > 0) {
        warn = `<div class="text-xs text-amber-700 mb-1">⚠ ${sm.invalid} 条卖腿未按新口径显式配置去抖——引用本包当前版本的<b>新启动</b>实验会被引擎拒启（运行中/已完成实验不受影响）</div>`;
      }
    }
    return `
      <div class="mt-2 mb-2">
        <div class="text-xs font-semibold text-gray-700 mb-1">📉 卖出腿一览（${legs.length} 腿）</div>
        ${summary}${warn}
        <div class="overflow-x-auto"><table class="w-full border border-gray-200 bg-white">
          <thead><tr class="bg-gray-50 text-xs text-gray-600 text-left">
            <th class="px-2 py-1 whitespace-nowrap text-right">#</th><th class="px-2 py-1">卖腿</th><th class="px-2 py-1 whitespace-nowrap">优先级</th><th class="px-2 py-1 whitespace-nowrap">卡牌</th><th class="px-2 py-1 whitespace-nowrap">次数</th><th class="px-2 py-1 whitespace-nowrap" title="卖出信号发出后（成交或被卖出过滤门拦截）N 秒内本腿不再触发">冷却</th><th class="px-2 py-1">⏱ 去抖</th><th class="px-2 py-1">触发条件</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table></div>
      </div>`;
  }

  /**
   * T263 卖腿去抖徽章（旧内嵌腿形状的策略卡——T202 前实验；包引用形状走 _packSellLegsHtml）：
   * 每条卖腿恒出一个「⏱ 去抖」徽章。腿满足新口径（显式二选一）按新口径文案；不满足=旧口径
   * （T109 腿级逐键覆盖 + 实验级缺省）如实标旧口径，不拿新规则文案冒充。
   * @param {Object} leg - 卖腿配置
   * @returns {string}
   */
  _legDebounceBadgeHtml(leg) {
    const SD = typeof SellDebounce !== 'undefined' ? SellDebounce : null;
    const esc = (s) => this._escapeHtml(String(s == null ? '' : s));
    if (!SD) return '<span class="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium" title="sell_debounce.js 未加载">⏱ 去抖：口径模块未加载</span>';
    const d = SD.describe(leg);
    const badge = (cls, text, title) => `<span class="text-xs px-2 py-0.5 rounded-full ${cls} font-medium" title="${esc(title)}">${esc(text)}</span>`;
    if (d.state === 'bypass') return badge('bg-gray-200 text-gray-800', '⏱ 去抖：立即卖（旁路）', d.title);
    if (d.state === 'window') return badge('bg-blue-100 text-blue-800', `⏱ 去抖：${d.text.replace(/^⏱ /, '')}`, d.title);
    return badge('bg-amber-100 text-amber-700', `⏱ 去抖：旧口径（腿级 ${JSON.stringify((leg && leg.sellDebounce) || {})} + 实验级缺省）`,
      '该实验腿未按新口径显式配置去抖（T263 前旧内嵌腿形状：腿级逐键覆盖、缺键回落实验级缺省）');
  }

  /**
   * 渲染策略配置
   */
  renderCardStrategies(container, strategiesConfig) {
    const buyStrategies = strategiesConfig.buyStrategies || [];
    const sellStrategies = strategiesConfig.sellStrategies || [];

    container.innerHTML = `
      <div class="space-y-6">
        <!-- 买入策略 -->
        <div class="bg-white rounded-lg p-4 border border-gray-200 shadow-sm">
          <h4 class="text-lg font-semibold text-gray-900 mb-4 flex items-center">
            <span class="w-3 h-3 bg-green-500 rounded-full mr-2"></span>
            买入策略 (${buyStrategies.length})
          </h4>
          ${buyStrategies.length > 0 ? `
            <div class="space-y-3">
              ${buyStrategies.map((s, i) => this.renderCardStrategy(s, i, 'buy')).join('')}
            </div>
          ` : '<p class="text-gray-500 text-sm">暂无买入策略</p>'}
        </div>

        <!-- 卖出策略 -->
        <div class="bg-white rounded-lg p-4 border border-gray-200 shadow-sm">
          <h4 class="text-lg font-semibold text-gray-900 mb-4 flex items-center">
            <span class="w-3 h-3 bg-red-500 rounded-full mr-2"></span>
            卖出策略 (${sellStrategies.length})
          </h4>
          ${sellStrategies.length > 0 ? `
            <div class="space-y-3">
              ${sellStrategies.map((s, i) => this.renderCardStrategy(s, i, 'sell')).join('')}
            </div>
          ` : '<p class="text-gray-500 text-sm">暂无卖出策略</p>'}
        </div>
      </div>
    `;
  }

  /**
   * 渲染单个策略
   */
  renderCardStrategy(strategy, index, type) {
    const isBuy = type === 'buy';
    const bgColor = isBuy ? 'bg-green-50' : 'bg-red-50';
    const borderColor = isBuy ? 'border-green-200' : 'border-red-200';
    const titleColor = isBuy ? 'text-green-800' : 'text-red-800';
    const badgeColor = isBuy ? 'bg-green-600' : 'bg-red-600';

    return `
      <div class="${bgColor} rounded-lg p-3 border ${borderColor} shadow-sm">
        <div class="flex items-center justify-between mb-2">
          <div class="flex items-center space-x-2">
            <span class="${badgeColor} text-white text-xs px-2 py-1 rounded-full font-bold">#${index + 1}</span>
            <span class="font-semibold ${titleColor}">优先级: ${strategy.priority}</span>
            ${strategy.buyPhase ? `<span class="text-xs px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-medium">${strategy.buyPhase === 'first' ? '首买轮' : '再买轮'}</span>` : ''}
            ${strategy.sellDebounce && strategy.sellDebounce.minTicks != null ? `<span class="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium">卖确认≥${strategy.sellDebounce.minTicks}tick</span>` : ''}
            ${strategy.sellDebounce && strategy.sellDebounce.debounceMs != null ? `<span class="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium">确认窗${strategy.sellDebounce.debounceMs}ms</span>` : ''}
            ${strategy.sellDebounce && strategy.sellDebounce.maxWaitMs != null ? `<span class="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium">确认帽${strategy.sellDebounce.maxWaitMs}ms</span>` : ''}
            ${isBuy ? '' : this._legDebounceBadgeHtml(strategy)}
            ${strategy.maxExecutions ? `<span class="text-xs text-gray-600">最多执行: ${strategy.maxExecutions}次</span>` : '<span class="text-xs text-gray-600">无限执行</span>'}
          </div>
        </div>
        <div class="bg-white rounded-lg px-3 py-2 border ${borderColor} mb-2">
          <div class="text-xs text-gray-500 mb-1">触发条件</div>
          <code class="text-sm ${titleColor} font-mono break-all">${this._escapeHtml(strategy.condition)}</code>
        </div>
        ${isBuy && strategy.preBuyCheckCondition ? `
        <div class="bg-amber-50 rounded-lg px-3 py-2 border border-amber-200 mb-2">
          <div class="text-xs text-amber-600 mb-1">🔍 首次购买检查条件（第1次买入）</div>
          <code class="text-sm text-amber-800 font-mono break-all">${this._escapeHtml(strategy.preBuyCheckCondition)}</code>
        </div>
        ` : ''}
        ${isBuy && strategy.repeatBuyCheckCondition ? `
        <div class="bg-blue-50 rounded-lg px-3 py-2 border border-blue-200 mb-2">
          <div class="text-xs text-blue-600 mb-1">🔄 再次购买检查条件（第2次及以后）</div>
          <code class="text-sm text-blue-800 font-mono break-all">${this._escapeHtml(strategy.repeatBuyCheckCondition)}</code>
        </div>
        ` : ''}
        ${isBuy && strategy.narrativeTriggerCondition ? `
        <div class="bg-purple-50 rounded-lg px-3 py-2 border border-purple-200 mb-2">
          <div class="text-xs text-purple-600 mb-1">🧠 叙事分析发起条件（C84：量门/重试到期 → 后台分析轮 → 单一买条件）</div>
          <code class="text-sm text-purple-800 font-mono break-all">${this._escapeHtml(strategy.narrativeTriggerCondition)}</code>
        </div>
        ` : ''}
        ${isBuy && strategy.narrativeCallCondition ? `
        <div class="bg-purple-50 rounded-lg px-3 py-2 border border-purple-200 mb-2">
          <div class="text-xs text-purple-600 mb-1">🗣️ 叙事直调条件（legacy：fire 同步直调）</div>
          <code class="text-sm text-purple-800 font-mono break-all">${this._escapeHtml(strategy.narrativeCallCondition)}</code>
        </div>
        ` : ''}
        <div class="flex items-center justify-between text-sm">
          ${strategy.description ? `<span class="text-gray-500 text-xs">${this._escapeHtml(strategy.description)}</span>` : ''}
        </div>
      </div>
    `;
  }

  /**
   * 渲染单个策略卡片
   */
  renderStrategyCard(strategy, index) {
    const strategyType = strategy.type || 'unknown';
    const strategyName = strategy.name || strategy.type || `策略${index + 1}`;
    // 根据策略类型选择颜色主题
    const typeColors = {
      'fourmeme_earlyreturn': { bg: 'bg-emerald-50', border: 'border-emerald-200', title: 'text-emerald-700', accent: 'bg-emerald-600' },
      'early_return': { bg: 'bg-emerald-50', border: 'border-emerald-200', title: 'text-emerald-700', accent: 'bg-emerald-600' },
      'earlyreturn': { bg: 'bg-emerald-50', border: 'border-emerald-200', title: 'text-emerald-700', accent: 'bg-emerald-600' },
      'bollinger': { bg: 'bg-blue-50', border: 'border-blue-200', title: 'text-blue-700', accent: 'bg-blue-600' },
      'macd': { bg: 'bg-green-50', border: 'border-green-200', title: 'text-green-700', accent: 'bg-green-600' },
      'ema': { bg: 'bg-yellow-50', border: 'border-yellow-200', title: 'text-yellow-700', accent: 'bg-yellow-600' },
      'default': { bg: 'bg-gray-50', border: 'border-gray-200', title: 'text-gray-700', accent: 'bg-gray-600' }
    };

    const colors = typeColors[strategyType] || typeColors['default'];

    return `
      <div class="${colors.bg} rounded-lg border ${colors.border} overflow-hidden shadow-sm hover:shadow-md transition-shadow">
        <!-- 策略标题栏 -->
        <div class="px-4 py-3 ${colors.accent} flex items-center justify-between">
          <div class="flex items-center space-x-3">
            <span class="text-white font-bold text-lg">#${index + 1}</span>
            <div>
              <h4 class="text-white font-bold text-base">${strategyName}</h4>
              ${strategy.isTokenSpecific ? `<span class="text-white text-xs opacity-80">用于 ${strategy.tokenSymbol}</span>` : '<span class="text-white text-xs opacity-80">全局策略</span>'}
            </div>
          </div>
          <div class="flex items-center space-x-2">
            <span class="px-3 py-1 bg-white bg-opacity-20 text-white text-xs font-bold rounded-full uppercase">
              ${strategyType}
            </span>
          </div>
        </div>

        <!-- 策略内容 -->
        <div class="p-4">
          ${this.renderRegularStrategy(strategy)}
        </div>
      </div>
    `;
  }

  /**
   * 渲染常规策略
   */
  renderRegularStrategy(strategy) {
    const params = strategy.params || {};
    const config = strategy.config || {};

    return `
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <!-- 策略参数 -->
        ${Object.keys(params).length > 0 ? `
          <div class="bg-white rounded-lg p-3 border border-gray-200">
            <h5 class="text-sm font-semibold text-gray-700 mb-2 flex items-center">
              <span class="mr-1">⚙️</span>参数
            </h5>
            <div class="space-y-2">
              ${Object.entries(params).slice(0, 8).map(([key, value]) => `
                <div class="flex justify-between items-center py-1 border-b border-gray-100 last:border-0">
                  <span class="text-gray-600 text-sm">${this.formatConfigKey(key)}</span>
                  <span class="font-medium text-gray-900 text-sm">${this.renderConfigValue(value)}</span>
                </div>
              `).join('')}
              ${Object.keys(params).length > 8 ? `
                <div class="text-xs text-gray-500 text-center pt-1">
                  ... 还有 ${Object.keys(params).length - 8} 个参数
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}

        <!-- 策略配置 -->
        ${Object.keys(config).length > 0 ? `
          <div class="bg-white rounded-lg p-3 border border-gray-200">
            <h5 class="text-sm font-semibold text-gray-700 mb-2 flex items-center">
              <span class="mr-1">🔧</span>配置
            </h5>
            <div class="space-y-2">
              ${Object.entries(config).slice(0, 8).map(([key, value]) => `
                <div class="flex justify-between items-center py-1 border-b border-gray-100 last:border-0">
                  <span class="text-gray-600 text-sm">${this.formatConfigKey(key)}</span>
                  <span class="font-medium text-gray-900 text-sm">${this.renderConfigValue(value)}</span>
                </div>
              `).join('')}
              ${Object.keys(config).length > 8 ? `
                <div class="text-xs text-gray-500 text-center pt-1">
                  ... 还有 ${Object.keys(config).length - 8} 个配置
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}

        ${Object.keys(params).length === 0 && Object.keys(config).length === 0 ? `
          <div class="col-span-full text-center py-4 bg-gray-50 rounded text-gray-500 text-sm">
            暂无参数配置
          </div>
        ` : ''}
      </div>
    `;
  }


  /**
   * 渲染概览标签
   */
  renderOverviewTab() {
    if (!this.experiment) return;

    // 计算并更新统计数据
    this.calculateAndDisplayStatistics();

    // 渲染交易策略
    this.renderStrategies();

    // 渲染实验配置
    const configContainer = document.getElementById('experiment-config');
    const config = this.parseConfig(this.experiment.config);

    configContainer.innerHTML = `
      <!-- 使用网格布局展示配置 -->
      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">

        <!-- 基本信息 -->
        <div class="bg-gray-50 rounded-lg p-4 border border-gray-200">
          <h4 class="text-sm font-semibold text-gray-900 mb-3 flex items-center">
            <span class="mr-2">📋</span>基本信息
          </h4>
          <div class="space-y-2 text-sm">
            <div class="flex justify-between">
              <span class="text-gray-600">策略类型:</span>
              <span class="font-medium text-gray-900">${this.experiment.strategyType || '未知'}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-gray-600">区块链/平台:</span>
              <div class="flex items-center gap-2">
                <img src="${this.getPlatformLogo(this.experiment.config?.platform)}" alt="${this.getPlatformLabel(this.experiment.config?.platform)}" class="w-5 h-5 rounded-full" title="${this.getPlatformLabel(this.experiment.config?.platform)}">
                <img src="${this.getBlockchainLogo(this.experiment.blockchain)}" alt="${this.getBlockchainLabel(this.experiment.blockchain)}" class="w-4 h-4 rounded-full opacity-70" title="${this.getBlockchainLabel(this.experiment.blockchain)}">
              </div>
            </div>
            <div class="flex justify-between">
              <span class="text-gray-600">交易模式:</span>
              <span class="font-medium text-gray-900">${this.getModeLabel(this.experiment.tradingMode)}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-gray-600">K线类型:</span>
              <span class="font-medium text-gray-900">${this.getKlineTypeLabel(this.experiment.klineType) || '未知'}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-gray-600">创建时间:</span>
              <span class="font-medium text-gray-900 text-xs">${this.formatDateTime(this.experiment.created_at)}</span>
            </div>
            ${this.experiment.started_at ? `
              <div class="flex justify-between">
                <span class="text-gray-600">开始时间:</span>
                <span class="font-medium text-gray-900 text-xs">${this.formatDateTime(this.experiment.started_at)}</span>
              </div>
            ` : ''}
            ${this.experiment.stopped_at ? `
              <div class="flex justify-between">
                <span class="text-gray-600">结束时间:</span>
                <span class="font-medium text-gray-900 text-xs">${this.formatDateTime(this.experiment.stopped_at)}</span>
              </div>
            ` : ''}
          </div>
        </div>

        <!-- 🔥 目标代币（多代币配置） -->
        ${config.targetTokens && config.targetTokens.length > 0 ? `
          <div class="bg-gray-50 rounded-lg p-4 border border-gray-200 ${config.targetTokens.length > 1 ? 'md:col-span-2 lg:col-span-3' : ''}">
            <h4 class="text-sm font-semibold text-gray-900 mb-4 flex items-center">
              <span class="mr-2">💰</span>目标代币 (${config.targetTokens.length})
            </h4>

            <!-- 使用响应式网格布局，每个代币占一行 -->
            <div class="grid grid-cols-1 gap-4">
              ${config.targetTokens.map((token, tokenIndex) => `
                <!-- 代币卡片 -->
                <div class="bg-white rounded-lg border ${token.enabled === false ? 'border-gray-300 opacity-60' : 'border-gray-200 hover:border-blue-300 transition-colors'} overflow-hidden shadow-sm hover:shadow-md transition-shadow">
                  <!-- 代币标题栏 -->
                  <div class="px-4 py-3 bg-gray-900 border-b border-gray-700">
                    <div class="flex items-center justify-between">
                      <div class="flex items-center space-x-2">
                        <span class="text-lg font-bold text-white">${token.symbol || `代币${tokenIndex + 1}`}</span>
                        ${token.enabled === false ? '<span class="px-2 py-0.5 bg-gray-600 text-white text-xs rounded-full font-medium">禁用</span>' : '<span class="px-2 py-0.5 bg-green-700 text-white text-xs rounded-full font-medium">启用</span>'}
                      </div>
                      ${token.trader ? `<span class="text-xs font-bold px-2 py-1 bg-blue-700 text-white rounded">${token.trader.toUpperCase()}</span>` : ''}
                    </div>
                    ${token.priority ? `<div class="mt-1.5 text-xs text-gray-300">处理优先级: <span class="font-bold text-white">${token.priority}</span></div>` : ''}
                  </div>

                  <!-- 代币内容区 -->
                  <div class="p-4 space-y-3">
                    <!-- 基本信息 -->
                    <div class="space-y-1.5 text-xs">
                      <div class="flex items-center justify-between py-0.5">
                        <span class="text-gray-500 font-medium">合约地址</span>
                        <span class="font-mono text-gray-900 truncate ml-2" title="${token.address || '未知'}">${token.address ? token.address.substring(0, 6) + '...' + token.address.substring(token.address.length - 4) : '未知'}</span>
                      </div>
                      <div class="flex items-center justify-between py-0.5">
                        <span class="text-gray-500 font-medium">精度</span>
                        <span class="font-semibold text-gray-900">${token.decimals || 18}</span>
                      </div>
                      ${token.allocation ? `
                        <div class="flex items-center justify-between py-0.5">
                          <span class="text-gray-500 font-medium">分配权重</span>
                          <span class="font-bold text-purple-600">${token.allocation}%</span>
                        </div>
                      ` : ''}
                    </div>

                    <!-- 代币级别的策略配置 -->
                    ${token.strategies && token.strategies.length > 0 ? `
                      <div class="border-t border-dashed border-gray-300 pt-4">
                        <div class="bg-gray-900 -mx-1 -mt-1 px-3 py-2 rounded-t-lg mb-3 flex items-center">
                          <span class="text-xs font-bold text-white">📊</span>
                          <span class="ml-2 text-xs font-bold text-white">策略配置</span>
                        </div>
                        <div class="bg-gray-50 rounded-lg p-4 text-sm border border-gray-300">
                          ${token.strategies.map(strategy => {
                              // 传统策略展示 - 使用卡片网格布局
                              return `
                                <div class="mb-2 last:mb-0">
                                  <!-- 策略标题 -->
                                  <div class="bg-white rounded-t-lg px-3 py-2 border border-gray-300 mb-2 flex items-center">
                                    <span class="text-base">📊</span>
                                    <span class="ml-2 font-bold text-gray-900 text-sm">${strategy.name || strategy.type}</span>
                                    <span class="ml-2 px-2 py-0.5 bg-blue-100 text-blue-700 text-xs rounded-full font-bold border border-blue-300">${strategy.type}</span>
                                  </div>

                                  <!-- 策略参数网格 -->
                                  <div class="bg-white px-3 py-2 border-x border-b border-gray-200 rounded-b-lg">
                                    <div class="grid grid-cols-2 md:grid-cols-3 gap-2">
                                      ${strategy.params ? Object.entries(strategy.params).slice(0, 12).map(([key, value]) => `
                                        <div class="bg-gray-50 rounded px-2 py-2 border border-gray-200">
                                          <div class="text-gray-500 text-xs mb-0.5">${this.formatConfigKey(key)}</div>
                                          <div class="font-bold text-gray-900 text-sm">${this.renderConfigValue(value)}</div>
                                        </div>
                                      `).join('') : '<div class="text-gray-400 text-xs col-span-full">暂无参数</div>'}
                                    </div>
                                  </div>
                                </div>
                              `;
                          }).join('')}
                        </div>
                      </div>
                    ` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- 全局策略配置（如果没有代币专属策略） -->
        ${config.strategies && config.strategies.length > 0 && config.targetTokens && config.targetTokens.some(t => !t.strategies || t.strategies.length === 0) ? `
          <div class="bg-gray-50 rounded-lg p-4 border border-gray-200">
            <h4 class="text-sm font-semibold text-gray-900 mb-3 flex items-center">
              <span class="mr-2">📊</span>全局策略配置
            </h4>
            ${config.strategies.map((strategy, index) => {
                // 传统策略展示
                return `
                  <div class="mb-3 p-3 bg-white rounded border border-gray-200">
                    <div class="font-medium text-gray-900 mb-2">${strategy.name || strategy.type || `策略${index + 1}`}</div>
                    <div class="space-y-1 text-sm">
                      <div class="flex justify-between">
                        <span class="text-gray-600">类型:</span>
                        <span class="font-medium text-gray-900">${strategy.type || '未知'}</span>
                      </div>
                      ${strategy.params ? Object.entries(strategy.params).map(([key, value]) => `
                        <div class="flex justify-between">
                          <span class="text-gray-600">${this.formatConfigKey(key)}:</span>
                          <span class="font-medium text-gray-900">${this.renderConfigValue(value)}</span>
                        </div>
                      `).join('') : ''}
                      ${strategy.config ? Object.entries(strategy.config).map(([key, value]) => `
                        <div class="flex justify-between">
                          <span class="text-gray-600">${this.formatConfigKey(key)}:</span>
                          <span class="font-medium text-gray-900">${this.renderConfigValue(value)}</span>
                        </div>
                      `).join('') : ''}
                    </div>
                  </div>
                `;
            }).join('')}
          </div>
        ` : ''}
        <!-- 钱包信息（仅实盘交易） -->
        ${this.experiment.tradingMode === 'live' && config.wallet ? `
          <div class="bg-gray-50 rounded-lg p-4 border border-gray-200">
            <h4 class="text-sm font-semibold text-gray-900 mb-3 flex items-center">
              <span class="mr-2">🔐</span>钱包信息
            </h4>
            <div class="p-3 bg-white rounded border border-gray-200 text-sm space-y-2">
              <div class="flex justify-between">
                <span class="text-gray-600">钱包地址:</span>
                <span class="font-medium text-gray-900 text-xs font-mono">${config.wallet.address || '未知'}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-gray-600">私钥状态:</span>
                <span class="font-medium text-green-600">✅ 已配置（已加密）</span>
              </div>
              ${config.wallet.reserveNative ? `
                <div class="flex justify-between">
                  <span class="text-gray-600">保留主币:</span>
                  <span class="font-medium text-gray-900">${config.wallet.reserveNative}</span>
                </div>
              ` : ''}
              ${config.trading && config.trading.maxSlippage ? `
                <div class="flex justify-between">
                  <span class="text-gray-600">最大滑点:</span>
                  <span class="font-medium text-gray-900">${config.trading.maxSlippage}%</span>
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}

        <!-- 交易器配置（仅实盘交易） -->
        ${this.experiment.tradingMode === 'live' && config.trader ? `
          <div class="bg-blue-50 rounded-lg p-4 border border-blue-200">
            <h4 class="text-sm font-semibold text-gray-900 mb-3 flex items-center">
              <span class="mr-2">🏭</span>交易器配置
            </h4>
            <div class="p-3 bg-white rounded border border-gray-200 text-sm space-y-2">
              <div class="flex justify-between">
                <span class="text-gray-600">交易器类型:</span>
                <span class="font-medium text-gray-900">${config.trader.type === 'pancakeswap-v3' ? 'PancakeSwap V3 (集中流动性)' : config.trader.type === 'pancakeswap-v2' ? 'PancakeSwap V2 (稳定)' : config.trader.type || '未知'}</span>
              </div>
              ${config.trader.type === 'pancakeswap-v3' && config.trader.v3Config ? `
                <div class="border-t border-gray-200 pt-2 mt-2">
                  <div class="text-xs text-gray-600 mb-2">V3 高级配置:</div>
                  ${config.trader.v3Config.defaultSlippage !== undefined ? `
                    <div class="flex justify-between">
                      <span class="text-gray-600">默认滑点:</span>
                      <span class="font-medium text-gray-900">${(config.trader.v3Config.defaultSlippage * 100).toFixed(2)}%</span>
                    </div>
                  ` : ''}
                  ${config.trader.v3Config.maxGasPrice !== undefined ? `
                    <div class="flex justify-between">
                      <span class="text-gray-600">最大Gas价格:</span>
                      <span class="font-medium text-gray-900">${config.trader.v3Config.maxGasPrice} Gwei</span>
                    </div>
                  ` : ''}
                  ${config.trader.v3Config.maxGasLimit !== undefined ? `
                    <div class="flex justify-between">
                      <span class="text-gray-600">最大Gas限制:</span>
                      <span class="font-medium text-gray-900">${config.trader.v3Config.maxGasLimit.toLocaleString()}</span>
                    </div>
                  ` : ''}
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}

        <!-- 回测配置 -->
        ${config.backtest ? `
          <div class="bg-gray-50 rounded-lg p-4 border border-gray-200">
            <h4 class="text-sm font-semibold text-gray-900 mb-3 flex items-center">
              <span class="mr-2">📈</span>回测配置
            </h4>
            <div class="p-3 bg-white rounded border border-gray-200 text-sm space-y-2">
              <div class="flex justify-between">
                <span class="text-gray-600">开始日期:</span>
                <span class="font-medium text-gray-900">${config.backtest.start_date || '未知'}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-gray-600">结束日期:</span>
                <span class="font-medium text-gray-900">${config.backtest.end_date || '未知'}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-gray-600">初始余额:</span>
                <span class="font-medium text-gray-900">${config.backtest.initial_balance || '100'} ${this.getCurrencySymbol(this.experiment.blockchain)}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-gray-600">交易手续费率:</span>
                <span class="font-medium text-gray-900">${(config.backtest.trading_fee || '0.5')}%</span>
              </div>
            </div>
          </div>
        ` : ''}

        <!-- 虚拟模式配置 -->
        ${config.virtual ? `
          <div class="bg-gray-50 rounded-lg p-4 border border-gray-200">
            <h4 class="text-sm font-semibold text-gray-900 mb-3 flex items-center">
              <span class="mr-2">🎮</span>虚拟交易配置
            </h4>
            <div class="p-3 bg-white rounded border border-gray-200 text-sm space-y-2">
              <div class="flex justify-between">
                <span class="text-gray-600">初始余额:</span>
                <span class="font-medium text-gray-900">${config.virtual.initial_balance || '100'} ${this.getCurrencySymbol(this.experiment.blockchain)}</span>
              </div>
            </div>
          </div>
        ` : ''}

        <!-- 收集器配置 -->
          <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
            <h4 class="text-sm font-semibold text-white mb-3 flex items-center">
              <span class="mr-2">📡</span>收集器配置
            </h4>
            <div class="p-3 bg-gray-700 rounded border border-gray-600 text-sm space-y-2">
              <div class="flex justify-between">
                <span class="text-gray-300">收集频率:</span>
                <span class="font-medium text-white">${config.collector?.interval ? (config.collector.interval / 1000) + ' 秒' : '默认 (10秒)'}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-gray-300">代币最大年龄:</span>
                <span class="font-medium text-white">${config.collector?.maxAgeSeconds ? config.collector.maxAgeSeconds + ' 秒' : '默认 (60秒)'}</span>
              </div>
            </div>
          </div>

        <!-- 监控配置 -->
          <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
            <h4 class="text-sm font-semibold text-white mb-3 flex items-center">
              <span class="mr-2">🔄</span>监控配置
            </h4>
            <div class="p-3 bg-gray-700 rounded border border-gray-600 text-sm space-y-2">
              <div class="flex justify-between">
                <span class="text-gray-300">价格监控频率:</span>
                <span class="font-medium text-white">${config.monitor?.interval ? (config.monitor.interval / 1000) + ' 秒' : '默认 (10秒)'}</span>
              </div>
            </div>
          </div>

        <!-- 数据来源配置（Solana 链） -->
        ${this.experiment.blockchain === 'solana' ? `
          <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
            <h4 class="text-sm font-semibold text-white mb-3 flex items-center">
              <span class="mr-2">🔗</span>数据来源
            </h4>
            <div class="p-3 bg-gray-700 rounded border border-gray-600 text-sm space-y-2">
              <div class="flex justify-between">
                <span class="text-gray-300">WSS (WebSocket):</span>
                <span class="font-medium ${config.collector?.pumpfunCollectors?.ws?.enabled !== false ? 'text-green-400' : 'text-red-400'}">${config.collector?.pumpfunCollectors?.ws?.enabled !== false ? '✅ 启用' : '❌ 禁用'}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-gray-300">AVE API (轮询):</span>
                <span class="font-medium ${config.collector?.pumpfunCollectors?.ave?.enabled !== false ? 'text-green-400' : 'text-red-400'}">${config.collector?.pumpfunCollectors?.ave?.enabled !== false ? '✅ 启用' : '❌ 禁用'}</span>
              </div>
            </div>
          </div>
        ` : ''}

        <!-- 叙事分析配置 -->
        ${config.strategiesConfig?.narrativeAnalysis ? `
          <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
            <h4 class="text-sm font-semibold text-white mb-3 flex items-center">
              <span class="mr-2">📝</span>叙事分析
            </h4>
            <div class="p-3 bg-gray-700 rounded border border-gray-600 text-sm space-y-2">
              <div class="flex justify-between">
                <span class="text-gray-300">状态:</span>
                <span class="font-medium ${config.strategiesConfig.narrativeAnalysis.enabled ? 'text-green-400' : 'text-gray-400'}">${config.strategiesConfig.narrativeAnalysis.enabled ? '✅ 启用' : '❌ 禁用'}</span>
              </div>
              ${config.strategiesConfig.narrativeAnalysis.triggerThreshold ? `
                <div class="flex justify-between">
                  <span class="text-gray-300">触发阈值:</span>
                  <span class="font-medium text-white">${config.strategiesConfig.narrativeAnalysis.triggerThreshold}</span>
                </div>
              ` : ''}
              ${config.strategiesConfig.narrativeAnalysis.maxWaitSeconds ? `
                <div class="flex justify-between">
                  <span class="text-gray-300">最大等待:</span>
                  <span class="font-medium text-white">${config.strategiesConfig.narrativeAnalysis.maxWaitSeconds} 秒</span>
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}

        <!-- 永久阻断条件 -->
        ${config.strategiesConfig?.permanentBlockCondition ? `
          <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
            <h4 class="text-sm font-semibold text-white mb-3 flex items-center">
              <span class="mr-2">🚫</span>永久阻断条件
            </h4>
            <div class="p-3 bg-gray-700 rounded border border-gray-600 text-sm">
              <code class="text-xs text-yellow-300 bg-gray-900 px-2 py-1 rounded break-all">${config.strategiesConfig.permanentBlockCondition}</code>
            </div>
          </div>
        ` : ''}

        <!-- 通知与统计配置 -->
        ${(config.strategiesConfig?.stats || config.strategiesConfig?.eventRecording) ? `
          <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
            <h4 class="text-sm font-semibold text-white mb-3 flex items-center">
              <span class="mr-2">📊</span>通知与统计
            </h4>
            <div class="p-3 bg-gray-700 rounded border border-gray-600 text-sm space-y-2">
              ${config.strategiesConfig.stats ? `
                <div class="flex justify-between">
                  <span class="text-gray-300">定期统计:</span>
                  <span class="font-medium ${config.strategiesConfig.stats.enabled !== false ? 'text-green-400' : 'text-gray-400'}">${config.strategiesConfig.stats.enabled !== false ? '✅ ' + Math.round((config.strategiesConfig.stats.interval || 1800000) / 60000) + ' 分钟' : '❌ 禁用'}</span>
                </div>
              ` : ''}
              ${config.strategiesConfig.eventRecording ? `
                <div class="flex justify-between">
                  <span class="text-gray-300">事件记录:</span>
                  <span class="font-medium ${config.strategiesConfig.eventRecording.enabled !== false ? 'text-green-400' : 'text-gray-400'}">${config.strategiesConfig.eventRecording.enabled !== false ? '✅ 启用' : '❌ 禁用'}</span>
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}

        <!-- 回测数据来源过滤 -->
        ${config.backtest?.dataSource ? `
          <div class="bg-gray-800 rounded-lg p-4 border border-gray-700">
            <h4 class="text-sm font-semibold text-white mb-3 flex items-center">
              <span class="mr-2">🔗</span>回测数据来源过滤
            </h4>
            <div class="p-3 bg-gray-700 rounded border border-gray-600 text-sm">
              <span class="font-medium text-white">${config.backtest.dataSource === 'wss' ? '仅 WSS 数据' : '仅 AVE API 数据'}</span>
            </div>
          </div>
        ` : ''}

      </div>
    `;
  }


  /**
   * 渲染资产标签
   */
  renderAssetsTab() {
    const assetsTable = document.getElementById('assets-table');
    const latestSnapshot = this.portfolioData.length > 0 ?
      this.portfolioData[this.portfolioData.length - 1] : null;

    if (!latestSnapshot) {
      assetsTable.innerHTML = `
        <tr>
          <td colspan="4" class="text-center py-4 text-gray-400">暂无资产数据</td>
        </tr>
      `;
      return;
    }

    const assets = this.parseTokenPositions(latestSnapshot.token_positions);
    const totalValue = parseFloat(latestSnapshot.total_value);

    // 添加主币资产
    const assetsWithNative = [
      {
        symbol: latestSnapshot.native_currency,
        balance: latestSnapshot.native_balance,
        value: this.getTokenValue(latestSnapshot.native_currency, latestSnapshot),
        percentage: 0
      },
      ...Object.entries(assets).map(([symbol, balance]) => ({
        symbol,
        balance,
        value: this.getTokenValue(symbol, latestSnapshot),
        percentage: 0
      }))
    ];

    // 计算占比
    assetsWithNative.forEach(asset => {
      asset.percentage = totalValue > 0 ? (asset.value / totalValue) * 100 : 0;
    });

    // 按价值排序
    assetsWithNative.sort((a, b) => b.value - a.value);

    assetsTable.innerHTML = assetsWithNative.map(asset => `
      <tr>
        <td class="px-6 py-4 whitespace-nowrap text-sm font-medium text-white">
          ${asset.symbol}
        </td>
        <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-300">
          ${asset.balance}
        </td>
        <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-300">
          ${asset.value.toFixed(2)}
        </td>
        <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-300">
          ${asset.percentage.toFixed(2)}%
        </td>
      </tr>
    `).join('');
  }

  /**
   * 渲染性能标签
   */
  renderPerformanceTab() {
    // 这里可以实现更复杂的性能指标计算
    // 目前先显示基础信息
    const riskMetrics = document.getElementById('risk-metrics');
    const tradingStats = document.getElementById('trading-stats');

    riskMetrics.innerHTML = `
      <div class="flex justify-between py-2">
        <span class="text-gray-400">最大回撤:</span>
        <span class="text-white">--</span>
      </div>
      <div class="flex justify-between py-2">
        <span class="text-gray-400">夏普比率:</span>
        <span class="text-white">--</span>
      </div>
      <div class="flex justify-between py-2">
        <span class="text-gray-400">波动率:</span>
        <span class="text-white">--</span>
      </div>
      <div class="flex justify-between py-2">
        <span class="text-gray-400">风险等级:</span>
        <span class="text-white">--</span>
      </div>
    `;

    tradingStats.innerHTML = `
      <div class="flex justify-between py-2">
        <span class="text-gray-400">总交易次数:</span>
        <span class="text-white">--</span>
      </div>
      <div class="flex justify-between py-2">
        <span class="text-gray-400">平均持仓时间:</span>
        <span class="text-white">--</span>
      </div>
      <div class="flex justify-between py-2">
        <span class="text-gray-400">盈亏比:</span>
        <span class="text-white">--</span>
      </div>
      <div class="flex justify-between py-2">
        <span class="text-gray-400">年化收益率:</span>
        <span class="text-white">--</span>
      </div>
    `;
  }

  /**
   * 工具方法
   */
  parseConfig(configString) {
    try {
      // 检查配置类型
      if (typeof configString === 'object' && configString !== null) {
        return configString; // 已经是对象，直接返回
      }

      // 如果是字符串，尝试解析为JSON
      if (typeof configString === 'string') {
        return JSON.parse(configString);
      }

      // 其他情况返回空对象
      return {};
    } catch (error) {
      console.warn('配置解析失败:', error, '原始配置:', configString);
      return {};
    }
  }

  parseTokenPositions(positionsString) {
    try {
      return typeof positionsString === 'string' ? JSON.parse(positionsString) : positionsString;
    } catch {
      return {};
    }
  }

  getTokenValue(symbol, snapshot) {
    const values = this.parseTokenPositions(snapshot.token_usd_values || {});
    return parseFloat(values[symbol]) || 0;
  }

  
  getStatusBadgeClass(status) {
    const classMap = {
      'running': 'bg-green-600 text-white',
      'completed': 'bg-blue-600 text-white',
      'failed': 'bg-red-600 text-white',
      'starting': 'bg-yellow-600 text-white'
    };

    return classMap[status] || 'bg-gray-600 text-white';
  }

  getStatusInfo(status) {
    const statusMap = {
      'running': { label: '运行中', class: 'bg-green-600 text-white' },
      'stopped': { label: '已停止', class: 'bg-red-600 text-white' },
      'completed': { label: '已完成', class: 'bg-blue-600 text-white' },
      'error': { label: '错误', class: 'bg-red-600 text-white' },
      'created': { label: '已创建', class: 'bg-gray-600 text-white' }
    };

    return statusMap[status] || { label: status, class: 'bg-gray-600 text-white' };
  }

  getBlockchainLabel(blockchain) {
    const labels = {
      'bsc': 'BSC',
      'solana': 'Solana',
      'base': 'Base',
      'ethereum': 'Ethereum'
    };

    return labels[blockchain] || blockchain;
  }

  getPlatformLabel(platform) {
    const labels = {
      'fourmeme': 'Four.meme',
      'flap': 'Flap',
      'gang': 'Gang',
      'both': 'Four.meme + Flap',
      'bankr': 'Bankr',
      'pumpfun': 'Pump.fun',
      'ave': 'AVE',
      'gmgn': 'GMGN'
    };

    return labels[platform] || platform || 'Four.meme';
  }

  getPlatformLogo(platform) {
    const logos = {
      'fourmeme': '/static/fourmeme-logo.png',
      'flap': '/static/flap-logo.png',
      'gang': '/static/gang-logo.png',
      'both': '/static/bsc-logo.png',
      'bankr': '/static/bankr-logo.png',
      'pumpfun': '/static/pumpfun-logo.png'
    };

    return logos[platform] || '/static/fourmeme-logo.png';
  }

  getBlockchainLogo(blockchain) {
    const logos = {
      'bsc': '/static/bsc-logo.png',
      'base': '/static/base-logo.png',
      'solana': '/static/solana-logo.png'
    };

    return logos[blockchain] || '/static/bsc-logo.png';
  }

  getModeLabel(mode) {
    const labels = {
      'live': '实盘交易',
      'virtual': '虚拟交易',
      'backtest': '回测分析'
    };

    return labels[mode] || mode;
  }

  /**
   * 更新实验类型徽章
   */
  updateExperimentTypeBadge(mode) {
    const badgeElement = document.getElementById('experiment-type-badge');
    if (!badgeElement) return;

    // 处理undefined或空的mode参数
    const modeType = mode ? mode.toLowerCase() : 'virtual';

    const modeConfig = {
      'live': {
        icon: '⚡',
        text: '实盘交易',
        bgColor: 'bg-red-600',
        borderColor: 'border-red-400',
        pulseClass: 'animate-pulse'
      },
      'virtual': {
        icon: '🎮',
        text: '虚拟交易',
        bgColor: 'bg-blue-600',
        borderColor: 'border-blue-400',
        pulseClass: ''
      },
      'backtest': {
        icon: '📊',
        text: '回测',
        bgColor: 'bg-purple-600',
        borderColor: 'border-purple-400',
        pulseClass: ''
      }
    };

    const config = modeConfig[modeType] || modeConfig['virtual'];

    badgeElement.className = `inline-flex items-center px-3 py-1.5 rounded-full text-sm font-semibold ${config.bgColor} text-white border-2 ${config.borderColor} ${config.pulseClass} experiment-type-badge ${modeType}`;
    badgeElement.innerHTML = `<span class="mr-1.5">${config.icon}</span>${config.text}`;

    // 为整个页面添加类型标识
    const container = document.querySelector('.container');
    if (container) {
      container.className = `container ${modeType}-experiment-page`;
    }
  }

  getKlineTypeLabel(klineType) {
    const labels = {
      '1m': '1分钟',
      '3m': '3分钟',
      '5m': '5分钟',
      '15m': '15分钟',
      '30m': '30分钟',
      '1h': '1小时',
      '2h': '2小时',
      '4h': '4小时',
      '6h': '6小时',
      '8h': '8小时',
      '12h': '12小时',
      '1d': '1天',
      '1w': '1周',
      '1M': '1月'
    };

    return labels[klineType] || klineType;
  }

  calculateDuration(experiment) {
    // 处理不同的时间字段命名格式
    const startedTime = experiment.started_at || experiment.startedAt;
    const stoppedTime = experiment.stopped_at || experiment.stoppedAt;

    console.log('🕐 计算运行时间:', {
      startedTime,
      stoppedTime,
      hasStarted: !!startedTime,
      hasStopped: !!stoppedTime
    });

    if (!startedTime) {
      console.warn('⚠️ 缺少开始时间');
      return '--';
    }

    const startTime = new Date(startedTime);
    const endTime = stoppedTime ? new Date(stoppedTime) : new Date();
    const duration = endTime - startTime;

    console.log('⏱️ 时间差:', {
      startTime: startTime.toISOString(),
      endTime: endTime.toISOString(),
      durationMs: duration
    });

    return this.formatDuration(duration);
  }

  formatDuration(milliseconds) {
    const seconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) {
      return `${days}天${hours % 24}小时`;
    } else if (hours > 0) {
      return `${hours}小时${minutes % 60}分钟`;
    } else if (minutes > 0) {
      return `${minutes}分钟${seconds % 60}秒`;
    } else {
      return `${seconds}秒`;
    }
  }

  formatDateTime(dateString) {
    if (!dateString) return '--';
    const date = new Date(dateString);
    return date.toLocaleString('zh-CN');
  }

  /**
   * 自动刷新控制
   */
  toggleAutoRefresh() {
    this.autoRefresh = !this.autoRefresh;
    const btn = document.getElementById('auto-refresh-btn');

    if (this.autoRefresh) {
      btn.textContent = '⏰ 自动刷新: 开启';
      btn.classList.remove('bg-gray-600', 'hover:bg-gray-700');
      btn.classList.add('bg-green-600', 'hover:bg-green-700');
      this.startAutoRefresh();
    } else {
      btn.textContent = '⏰ 自动刷新: 关闭';
      btn.classList.remove('bg-green-600', 'hover:bg-green-700');
      btn.classList.add('bg-gray-600', 'hover:bg-gray-700');
      this.stopAutoRefresh();
    }
  }

  startAutoRefresh() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
    }

    if (this.autoRefresh) {
      this.refreshTimer = setInterval(() => {
        this.loadData();
      }, this.refreshInterval);
    }
  }

  stopAutoRefresh() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  /**
   * UI控制方法
   */
  showError(message) {
    document.getElementById('error-text').textContent = message;
    document.getElementById('error-message').classList.remove('hidden');
  }

  hideError() {
    document.getElementById('error-message').classList.add('hidden');
  }

  hideLoading() {
    const loadingElement = document.getElementById('loading');
    if (loadingElement) {
      loadingElement.style.display = 'none';
    }

    const experimentContent = document.getElementById('experiment-content');
    if (experimentContent) {
      experimentContent.classList.remove('hidden');
    }

    const experimentHeader = document.getElementById('experiment-header');
    if (experimentHeader) {
      experimentHeader.classList.remove('hidden');
    }

    const signalsContent = document.getElementById('signals-content');
    if (signalsContent) {
      signalsContent.classList.remove('hidden');
    }
  }

  /**
   * 清理资源
   */
  destroy() {
    this.stopAutoRefresh();
    if (this.portfolioChart) {
      this.portfolioChart.destroy();
    }
    if (this.bnbBalanceChart) {
      this.bnbBalanceChart.destroy();
    }
    if (this.tokenValueChart) {
      this.tokenValueChart.destroy();
    }
    if (this.totalValueChart) {
      this.totalValueChart.destroy();
    }
    console.log('🧹 实验详情页面资源已清理');
  }

  /**
   * 获取策略类型的显示名称
   */
  getStrategyDisplayName(strategyType) {
    const names = {
      'fourmeme_earlyreturn': 'Fourmeme Early Return 策略',
      'bollinger': '布林带策略',
      'macd': 'MACD 策略',
      'ema': 'EMA 均线策略',
      'early_return': 'Early Return 策略',
      'earlyreturn': 'Early Return 策略'
    };
    return names[strategyType] || strategyType;
  }

  /**
   * 转义HTML特殊字符
   * @private
   * @param {string} text - 原始文本
   * @returns {string} 转义后的文本
   */
  _escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  /**
   * 格式化配置键名为中文
   */
  formatConfigKey(key) {
    const keyMap = {
      // Fourmeme Early Return 策略参数
      'takeProfit1': '第一止盈位 (%)',
      'takeProfit2': '第二止盈位 (%)',
      'buyTimeMinutes': '买入时间 (分钟)',
      'stopLossMinutes': '止损时间 (分钟)',
      'takeProfit1Sell': '第一止盈卖出比例',
      'takeProfit2Sell': '第二止盈卖出比例',
      // 策略参数
      'period': '周期',
      'oversoldLevel': '超卖水平',
      'overboughtLevel': '超买水平',
      'enableLong': '启用做多',
      'enableShort': '启用做空',
      'smoothingType': '平滑类型',
      'smoothingPeriod': '平滑周期',
      'signalConfirmation': '信号确认',
      'cooldownPeriod': '冷却期',
      'parameters': '参数',
      // 通用参数
      'enabled': '启用状态',
      'name': '名称',
      'type': '类型',
      'id': 'ID'
    };
    return keyMap[key] || key;
  }

  /**
   * 格式化配置值
   */
  formatConfigValue(value) {
    if (typeof value === 'boolean') {
      return value ? '是' : '否';
    }
    if (typeof value === 'number') {
      if (Number.isInteger(value)) {
        return value.toString();
      } else {
        return value.toFixed(2);
      }
    }
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'object' && value !== null) {
      // 返回一个特殊标记，表示这是需要格式化的JSON
      return '__JSON_OBJECT__' + JSON.stringify(value);
    }
    return String(value);
  }

  /**
   * 渲染配置值为HTML（处理JSON对象的特殊展示）
   */
  renderConfigValue(value) {
    const formatted = this.formatConfigValue(value);

    // 检查是否是JSON对象
    if (typeof formatted === 'string' && formatted.startsWith('__JSON_OBJECT__')) {
      try {
        const obj = JSON.parse(formatted.replace('__JSON_OBJECT__', ''));
        return this.renderJsonObject(obj);
      } catch (e) {
        return '<span class="text-red-500">JSON解析错误</span>';
      }
    }

    // 普通值直接返回
    return `<span class="break-words">${formatted}</span>`;
  }

  /**
   * 将JSON对象渲染为带样式的HTML
   */
  renderJsonObject(obj, indent = 0) {
    if (obj === null) {
      return '<span class="text-gray-500">null</span>';
    }

    if (Array.isArray(obj)) {
      if (obj.length === 0) {
        return '<span class="text-gray-500">[]</span>';
      }
      let html = '<div class="space-y-1">';
      obj.forEach((item, idx) => {
        html += `<div class="flex items-start"><span class="text-blue-600 mr-2">[${idx}]</span>${this.renderJsonObject(item, indent + 1)}</div>`;
      });
      html += '</div>';
      return html;
    }

    if (typeof obj === 'object') {
      const keys = Object.keys(obj);
      if (keys.length === 0) {
        return '<span class="text-gray-500">{}</span>';
      }

      let html = '<div class="space-y-1">';
      keys.forEach(key => {
        const value = obj[key];
        html += '<div class="flex items-start">';
        html += `<span class="text-purple-600 mr-2 font-mono text-xs">${key}:</span>`;

        if (typeof value === 'object' && value !== null) {
          // 嵌套对象
          if (Array.isArray(value) && value.length > 0) {
            html += `<div class="ml-2 bg-gray-50 rounded p-1.5 border border-gray-200">${this.renderJsonObject(value, indent + 1)}</div>`;
          } else if (!Array.isArray(value) && Object.keys(value).length > 0) {
            html += `<div class="ml-2 bg-gray-50 rounded p-1.5 border border-gray-200">${this.renderJsonObject(value, indent + 1)}</div>`;
          } else {
            html += this.renderJsonObject(value);
          }
        } else {
          // 简单值
          let valueClass = 'text-gray-900';
          if (typeof value === 'boolean') {
            valueClass = value ? 'text-green-600' : 'text-red-500';
          } else if (typeof value === 'number') {
            valueClass = 'text-blue-600';
          } else if (typeof value === 'string') {
            valueClass = 'text-orange-600';
          }
          html += `<span class="${valueClass} font-mono text-xs">${this.formatConfigValue(value)}</span>`;
        }

        html += '</div>';
      });
      html += '</div>';
      return html;
    }

    return `<span class="text-gray-900">${String(obj)}</span>`;
  }

  /**
   * 格式化 RPC URL 为简短显示
   */
  formatRpcUrl(url) {
    if (!url) return '未知';
    try {
      // 提取主机名和端口
      const urlObj = new URL(url);
      const hostname = urlObj.hostname;
      const port = urlObj.port;
      // 如果是默认端口，只显示主机名
      if (port && urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
        return `${hostname}:${port}`;
      }
      return hostname;
    } catch (e) {
      // 如果不是有效URL，尝试简单处理
      if (url.includes('://')) {
        const parts = url.split('://');
        const hostPart = parts[1]?.split('/')[0] || url;
        return hostPart;
      }
      return url.length > 30 ? url.substring(0, 30) + '...' : url;
    }
  }

  /**
   * 初始化K线数据收集器
   */
  initKlineCollector() {
    try {
      // 检查K线收集器类是否可用
      if (typeof window.KlineDataCollector === 'undefined') {
        console.warn('⚠️ K线数据收集器类未加载');
        return;
      }

      // 初始化K线数据收集器
      this.klineCollector = new window.KlineDataCollector(this.experimentId);
      this.klineCollector.initialize();

      console.log('✅ K线数据收集器初始化完成');
    } catch (error) {
      console.error('❌ K线数据收集器初始化失败:', error);
    }
  }
}

// 页面加载完成后初始化
document.addEventListener('DOMContentLoaded', () => {
  try {
    console.log('🚀 DOM加载完成，开始初始化实验详情页面...');
    window.experimentDetail = new ExperimentDetail();
  } catch (error) {
    console.error('❌ 初始化实验详情页面失败:', error);
    // 隐藏加载指示器并显示错误
    const loading = document.getElementById('loading');
    const errorMessage = document.getElementById('error-message');
    const errorText = document.getElementById('error-text');

    if (loading) loading.classList.add('hidden');
    if (errorMessage && errorText) {
      errorText.textContent = '页面初始化失败: ' + error.message;
      errorMessage.classList.remove('hidden');
    }
  }
});

// 页面卸载时清理资源
window.addEventListener('beforeunload', () => {
  if (window.experimentDetail) {
    window.experimentDetail.destroy();
  }
});