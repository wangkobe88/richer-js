#!/usr/bin/env node

// 封存守卫（2026-12-25）：legacy JS 默认禁止触发；仅明确指令下 RICHER_ENABLE_LEGACY_JS=1 才可运行（require 加载 oracle 模块除外）。
if (require.main === module && process.env.RICHER_ENABLE_LEGACY_JS !== '1') {
  console.error('⛔ JS 旧版运行时已封存（Rust 为默认语言），默认禁止触发。');
  console.error('   默认请使用 Rust 入口：bin/richer-cli / bin/richer-web；仅在明确指令下设置 RICHER_ENABLE_LEGACY_JS=1。');
  process.exit(2);
}

/**
 * richer-js Web服务器
 * 用于 fourmeme 交易实验的Web监控界面
 */

require('dotenv').config({ path: '../config/.env' });
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const cookieParser = require('cookie-parser');
const Logger = require('./services/logger');

// 导入实验管理组件
const { ExperimentFactory } = require('./trading-engine/factories/ExperimentFactory');
const { ExperimentDataService } = require('./web/services/ExperimentDataService');
const { WalletDataService } = require('./web/services/WalletDataService');
const { TokenHolderDataService } = require('./web/services/TokenHolderDataService');
const { WalletAnalysisDataService } = require('./web/services/WalletAnalysisDataService');
const { TwitterService } = require('./services/TwitterService');
const PriceRefreshService = require('./web/services/price-refresh-service');
const { buildHolderSeries } = require('./web/services/holder-series');
const { buildPriceSeries } = require('./web/services/price-series');
const { CryptoUtils } = require('./utils/CryptoUtils');
const narrativeRoutes = require('./web/routes/narrative.routes');
const strategyLibraryRoutes = require('./web/routes/strategy-library.routes');
// T202 策略库二期：创建实验时校验 strategyId 对应策略包存在且 definition 合法
const { StrategyLibraryService, validatePack, validateExperimentPointTypes } = require('./web/services/StrategyLibraryService');
const strategyLibraryService = new StrategyLibraryService();
const newsRoutes = require('./web/routes/news.routes');
const executorsRoutes = require('./web/routes/executors.routes');
const apiStatusRoutes = require('./web/routes/api-status.routes');
const manualTradeRoutes = require('./web/routes/manual-trades.routes');
const experimentHourlyStatsRoutes = require('./web/routes/experiment-hourly-stats.routes');
// Case 集合管理（2026-11-20：多集合×多代币 CRUD + ticks/events 复制 + 按集合回测）
const caseCollectionsRoutes = require('./web/routes/case-collections.routes');
const { CaseCollectionService } = require('./web/services/CaseCollectionService');
const caseCollectionService = new CaseCollectionService();

// buildLLMAnalysis 是 ESM 模块，首次使用时动态导入并缓存
let _buildLLMAnalysis = null;
async function getBuildLLMAnalysis() {
  if (!_buildLLMAnalysis) {
    const mod = await import('./narrative/analyzer/parsers/response-parser.mjs');
    _buildLLMAnalysis = mod.buildLLMAnalysis;
  }
  return _buildLLMAnalysis;
}

/**
 * Web服务器类
 */
class RicherJsWebServer {
  constructor() {
    this.app = express();
    this.port = process.env.WEB_PORT || 3000;
    this.logger = new Logger({ dir: './logs', experimentId: 'web-server' });
    this.setupMiddleware();
    this.initializeServices();
    this.setupRoutes();
  }

  /**
   * 设置中间件
   */
  setupMiddleware() {
    // CORS配置
    this.app.use(cors({
      origin: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000'],
      credentials: true
    }));

    // JSON解析
    this.app.use(express.json({ limit: '50mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '50mb' }));

    // Cookie 解析
    this.app.use(cookieParser());

    // API Token 认证（如果配置了 API_TOKEN）
    this._setupTokenAuth();

    // 静态文件服务（禁用缓存）
    this.app.use('/static', express.static(path.join(__dirname, 'web/static'), {
      maxAge: 0,
      etag: false,
      lastModified: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.js')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        }
      }
    }));

    // 请求日志
    this.app.use((req, res, next) => {
      this.logger.info('WebServer', `${new Date().toISOString()} ${req.method} ${req.path}`);
      next();
    });
  }

  /**
   * 设置 API Token 认证中间件
   * 基于 cookie，前端零改动：首次通过 ?token=xxx 认证，之后自动 cookie 维持
   * 不设置 API_TOKEN 时不启用认证（向后兼容）
   */
  _setupTokenAuth() {
    const apiToken = process.env.API_TOKEN;
    if (!apiToken) return;

    this.app.use((req, res, next) => {
      // 静态资源不需要认证
      if (req.path.startsWith('/static')) {
        return next();
      }

      const cookieToken = req.cookies?.api_token;
      const queryToken = req.query?.token;

      // URL 带 token 参数且有效 → 认证成功，设置 cookie
      if (queryToken && queryToken === apiToken) {
        res.cookie('api_token', queryToken, {
          httpOnly: true,
          maxAge: 7 * 24 * 3600 * 1000,
          sameSite: 'strict'
        });
        return next();
      }

      // cookie 中的 token 有效 → 放行
      if (cookieToken === apiToken) {
        return next();
      }

      // 无有效认证
      if (req.path.startsWith('/api/')) {
        return res.status(401).json({ error: '未授权访问，请在 URL 中添加 ?token=xxx' });
      }
      return res.status(401).send('未授权访问，请在 URL 中添加 ?token=xxx');
    });
  }

  /**
   * 初始化服务
   */
  initializeServices() {
    this.experimentFactory = ExperimentFactory.getInstance();
    this.dataService = new ExperimentDataService();
    this.walletService = new WalletDataService();
    this.tokenHolderService = new TokenHolderDataService();
    this.walletAnalysisService = new WalletAnalysisDataService();
    this.twitterService = new TwitterService(console);
    this.priceRefreshService = new PriceRefreshService(
      console,
      this.dataService.supabase,
      require('../config/default.json')
    );
    this.logger.info('WebServer', '✅ Web服务初始化完成');
  }

  /**
   * 设置路由
   */
  setupRoutes() {
    // 主页 - 重定向到实验监控
    this.app.get('/', (req, res) => {
      res.redirect('/experiments');
    });

    // 健康检查
    this.app.get('/health', (req, res) => {
      res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        service: 'richer-js'
      });
    });

    // API文档
    this.app.get('/api', (req, res) => {
      res.json({
        name: 'Richer-js Web API',
        description: 'Fourmeme 交易实验系统',
        endpoints: {
          experiments: {
            'GET /api/experiments': '获取实验列表',
            'GET /api/experiment/:id': '获取实验详情',
            'POST /api/experiments': '创建新实验',
            'PUT /api/experiment/:id': '更新实验信息',
            'PUT /api/experiment/:id/status': '更新实验状态',
            'DELETE /api/experiment/:id': '删除实验'
          },
          data: {
            'GET /api/experiment/:id/signals': '获取交易信号',
            'GET /api/experiment/:id/narrative-rounds': '获取叙事分析轮次（C84）',
            'GET /api/experiment/:id/trades': '获取交易记录',
            'GET /api/experiment/:id/metrics': '获取运行时指标',
            'GET /api/experiment/:id/stats': '获取实验统计'
          },
          stats: {
            'GET /api/stats': '获取系统统计',
            'DELETE /api/experiments/clear-all': '清空所有数据'
          }
        }
      });
    });

    // ============ 页面路由 ============

    // 实验监控页面
    this.app.get('/experiments', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiments.html'));
    });

    // 创建实验页面
    this.app.get('/create-experiment', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/create_experiment.html'));
    });

    // 钱包管理页面
    this.app.get('/wallets', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/wallets.html'));
    });

    // 钱包分析页面
    this.app.get('/wallet-analysis', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/wallet_analysis.html'));
    });

    // AVE钱包API查询页面
    this.app.get('/wallet-ave-query', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/wallet_ave_query.html'));
    });

    // 代币持有者页面
    this.app.get('/token-holders', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/token-holders.html'));
    });

    // 平台标签代币页面
    this.app.get('/platform-tokens', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/platform_tokens.html'));
    });

    // 实验子页面（必须在 /experiment/:id 之前定义）
    // 信号统计页面（新增）
    this.app.get('/experiment/:id/signal-stats', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_signal_stats.html'));
    });

    // 信号页面（详情页，支持 ?token=xxx 参数）
    this.app.get('/experiment/:id/signals', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_signals.html'));
    });

    // 交易页面
    this.app.get('/experiment/:id/trades', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_trades.html'));
    });

    // 代币观察页面
    this.app.get('/experiment/:id/tokens', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_tokens.html'));
    });

    // 代币收益汇总页面
    this.app.get('/experiment/:id/token-returns', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_token_returns.html'));
    });

    // 实验叙事分析页面
    this.app.get('/experiment/:id/narrative', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_narrative.html'));
    });

    // 持仓分析页面（pumpfun 回迁批 4：TokenPositionAnalyzer 落表结果展示）
    this.app.get('/experiment/:id/position-analysis', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_position_analysis.html'));
    });

    // 反作弊分析页面（CD1 G12：cheat_detection 判定轨迹/门拦截/通道与题档分布 实验级总览）
    this.app.get('/experiment/:id/cheat-analysis', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_cheat_analysis.html'));
    });

    // 统计监控页面（按小时 × 平台：新票/出内盘/热度标签）
    this.app.get('/experiment/:id/hourly-stats', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_hourly_stats.html'));
    });

    // 代币详情页面（独立页面，不在实验子路由下）
    this.app.get('/token-detail', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/token_detail.html'));
    });

    // 代币 ticks 浏览页面（全历史 wss_price_ticks，全局口径不挂实验；
    // 移植自 pumpfun-wss-trader /token/:address，BSC 区块/BNB 计价适配）
    this.app.get('/token-ticks', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/token_ticks.html'));
    });

    // 交易者详情页（全局钱包行为/画像页，跨所有实验；token-ticks 等页钱包链接指向这里。
    // 移植自 pumpfun-wss-trader /trader/:address，BSC/BNB 口径适配）
    this.app.get('/trader/:address', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/trader_detail.html'));
    });

    // 叙事分析页面（独立页面，不在实验子路由下）
    this.app.get('/narrative-analyzer', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/narrative-analyzer.html'));
    });

    // 叙事分析任务管理页面
    this.app.get('/narrative-tasks', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/narrative_tasks.html'));
    });

    // 事件监控页面
    this.app.get('/monitor', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/monitor.html'));
    });

    // Daily 更新流程监控页（daily-model-update 例行编排 step3/step4，纯只读——cron 专属无手动触发）
    this.app.get('/model-metrics', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/model_metrics.html'));
    });

    // 策略库管理页面（策略库一期，2026-09-28：条目 CRUD + 从实验导入，全局不挂实验）
    this.app.get('/strategy-library', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/strategy-library.html'));
    });

    // Case 集合管理页面（2026-11-20：集合/代币 CRUD + 数据复制同步 + 按集合创建回测）
    this.app.get('/case-collections', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/case-collections.html'));
    });

    // 新闻监控页面（news_monitor 项目收编，2026-09-30：小时报告 + 事件流 + 监控账号）
    this.app.get('/news-monitor', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/news-monitor.html'));
    });

    // 执行器（交易钱包）管理页面（实盘前置批，2026-10-13，迁移自 rich-js）
    this.app.get('/executors', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/executors.html'));
    });

    // API 现状页面（各 API 提供方余额/可用性总览）
    this.app.get('/api-status', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/api-status.html'));
    });

    this.app.get('/news-accounts', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/news-accounts.html'));
    });

    // 手工交易面板（P0-C 实盘前置批，live 实验应急处置：持仓卖/手工买/命令历史）
    this.app.get('/experiment/:id/manual', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_manual.html'));
    });

    // 实验详情页面（必须放在最后，作为默认路由）
    this.app.get('/experiment/:id', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/experiment_detail.html'));
    });

    // ============ API路由：叙事分析 ============
    this.app.use('/api/narrative', narrativeRoutes);

    // ============ API路由：策略库（策略库一期，2026-09-28）============
    this.app.use('/api/strategy-library', strategyLibraryRoutes);

    // ============ API路由：Case 集合（2026-11-20：CRUD + 复制同步 + 派生实验）============
    this.app.use('/api/case-collections', caseCollectionsRoutes);

    // ============ API路由：新闻监控（news_monitor 收编，2026-09-30）============
    this.app.use('/api/news', newsRoutes);

    // ============ API路由：执行器（交易钱包，实盘前置批 2026-10-13）============
    this.app.use('/api/executors', executorsRoutes);

    // ============ API路由：API 现状（各提供方余额/可用性查询）============
    this.app.use('/api/api-status', apiStatusRoutes);

    // ============ API路由：手工交易命令队列（P0-C 实盘前置批，路径含 /experiment/:id 前缀）============
    this.app.use('/api', manualTradeRoutes);

    // ============ API路由：实验统计监控（按小时 × 平台，per-experiment 60s 缓存）============
    this.app.use('/api', experimentHourlyStatsRoutes);

    // ============ API路由：事件监控 ============

    // 获取 Supabase 前端配置（用于 Realtime 订阅）
    this.app.get('/api/supabase-config', (req, res) => {
      res.json({
        supabaseUrl: process.env.SUPABASE_URL,
        supabaseAnonKey: process.env.SUPABASE_ANON_KEY
      });
    });

    // 获取事件列表
    this.app.get('/api/events', async (req, res) => {
      try {
        const { experiment_id, action, limit = 50, offset = 0 } = req.query;

        let query = this.dataService.supabase
          .from('experiment_events')
          .select('*', { count: 'exact' })
          .order('created_at', { ascending: false });

        if (experiment_id) {
          query = query.eq('experiment_id', experiment_id);
        }
        if (action) {
          query = query.eq('action', action);
        }

        query = query.range(parseInt(offset), parseInt(offset) + parseInt(limit) - 1);

        const { data, error, count } = await query;

        if (error) throw error;

        const events = data || [];

        // 用实验表的 blockchain 字段修正事件的 chain（历史数据可能不准确）
        const expIds = [...new Set(events.map(e => e.experiment_id).filter(Boolean))];
        if (expIds.length > 0) {
          const { data: exps } = await this.dataService.supabase
            .from('experiments')
            .select('id, blockchain')
            .in('id', expIds);
          const expMap = new Map((exps || []).map(e => [e.id, e.blockchain]));
          for (const ev of events) {
            const expChain = expMap.get(ev.experiment_id);
            // 多链实验 ('all') 不覆盖事件自身的 chain，只修正单链实验的历史数据
            if (expChain && expChain !== 'all') ev.chain = expChain;
          }
        }

        // 动态填充叙事数据
        await this._enrichEventsWithNarrative(events);

        res.json({
          success: true,
          data: events,
          pagination: {
            total: count || 0,
            limit: parseInt(limit),
            offset: parseInt(offset)
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '获取事件列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 清空指定时间段外的事件
    this.app.delete('/api/events/purge', async (req, res) => {
      try {
        const { keepHours, purgeAll } = req.body;

        if (purgeAll) {
          // 全部清空
          const { count, error } = await this.dataService.supabase
            .from('experiment_events')
            .delete()
            .neq('id', '00000000-0000-0000-0000-000000000000') // 匹配所有行
            .select('id');

          if (error) throw error;

          res.json({
            success: true,
            deleted: count || 0
          });
        } else {
          // 按时间保留
          if (!keepHours || keepHours <= 0) {
            return res.status(400).json({ success: false, error: '请提供有效的保留小时数' });
          }

          const cutoff = new Date(Date.now() - keepHours * 3600000).toISOString();
          const { count, error } = await this.dataService.supabase
            .from('experiment_events')
            .delete()
            .lt('created_at', cutoff)
            .select('id');

          if (error) throw error;

          res.json({
            success: true,
            deleted: count || 0,
            cutoff
          });
        }
      } catch (error) {
        this.logger.error('WebServer', '清空事件失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ===== Daily 更新流程指标（model_iteration_metrics，pumpfun 迁移批：step3/4 两步）=====
    this.app.get('/api/model-metrics', async (req, res) => {
      try {
        const { status, limit = 50, offset = 0 } = req.query;
        let query = this.dataService.supabase
          .from('model_iteration_metrics')
          .select('*', { count: 'exact' })
          .order('iteration_no', { ascending: false, nullsFirst: false });
        if (status) query = query.eq('status', status);
        const pageLimit = Math.min(parseInt(limit) || 50, 500);
        const pageOffset = parseInt(offset) || 0;
        query = query.range(pageOffset, pageOffset + pageLimit - 1);
        const { data, error, count } = await query;
        if (error) throw error;
        res.json({ success: true, data: data || [], pagination: { total: count || 0, limit: pageLimit, offset: pageOffset } });
      } catch (error) {
        this.logger.error('WebServer', '获取 Daily 迭代指标失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });
    this.app.get('/api/model-metrics/:id', async (req, res) => {
      try {
        const { data, error } = await this.dataService.supabase
          .from('model_iteration_metrics')
          .select('*').eq('id', req.params.id).single();
        if (error) throw error;
        res.json({ success: true, data });
      } catch (error) {
        this.logger.error('WebServer', '获取 Daily 迭代指标详情失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：实验管理 ============

    // 获取实验列表
    this.app.get('/api/experiments', async (req, res) => {
      try {
        const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 500);
        const offset = Math.max(parseInt(req.query.offset) || 0, 0);
        const filters = {
          status: req.query.status,
          tradingMode: req.query.mode || req.query.tradingMode,
          blockchain: req.query.blockchain,
          virtualExpId: req.query.virtualExpId,
          limit,
          offset
        };

        const { experiments, total } = await this.experimentFactory.listPage(filters);
        res.json({
          success: true,
          data: experiments.map(exp => exp.toJSON()),
          count: experiments.length,
          total,
          limit,
          offset
        });
      } catch (error) {
        this.logger.error('WebServer', '获取实验列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    this.app.get('/api/experiment/position-analysis', async (req, res) => {
      try {
        const { experimentId, verdict, limit, offset, profileCategory, search, expression } = req.query;
        if (!experimentId) {
          return res.status(400).json({ success: false, error: '缺少必需参数: experimentId' });
        }
        const { PositionAnalysisService } = require('./web/services/PositionAnalysisService');
        const service = new PositionAnalysisService();
        const result = await service.getAnalyses(experimentId, {
          verdict, limit, offset, profileCategory, search, expression,
        });
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '持仓分析列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 持仓分析单代币详情（pumpfun 回迁批 4）：必须在 /api/experiment/:id 之前定义，避免路由冲突
    this.app.get('/api/experiment/position-analysis/detail', async (req, res) => {
      try {
        const { experimentId, tokenAddress } = req.query;
        if (!experimentId || !tokenAddress) {
          return res.status(400).json({ success: false, error: '缺少必需参数: experimentId, tokenAddress' });
        }
        const { PositionAnalysisService } = require('./web/services/PositionAnalysisService');
        const service = new PositionAnalysisService();
        const result = await service.getAnalysis(experimentId, tokenAddress);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '持仓分析详情失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 历史 live 实验钱包列表（钱包复用下拉数据源；只回地址/实验元信息，绝不回传私钥）
    this.app.get('/api/live-wallets', async (req, res) => {
      try {
        const experiments = await this.experimentFactory.list({ tradingMode: 'live', limit: 200 });
        const seen = new Set();
        const wallets = [];
        for (const exp of experiments) {
          const wallet = exp.config?.wallet;
          if (!wallet?.address || wallet?.executorId) continue;
          const addr = wallet.address.toLowerCase();
          if (seen.has(addr)) continue; // 同钱包去重（保留最新实验——list 已按 created_at 倒序）
          seen.add(addr);
          wallets.push({
            experimentId: exp.id,
            experimentName: exp.experimentName || exp.config?.name || exp.id,
            address: wallet.address,
            // source 区分 EOA（有私钥，四平台可用）/ BAW（address-only，仅 gang——
            // Binance Agentic Wallet 半自动通道，无 EOA 签名链）
            source: wallet.privateKey ? 'eoa' : 'baw',
          });
        }
        res.json({ success: true, data: wallets });
      } catch (error) {
        this.logger.error('WebServer', '获取 live 钱包列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取实验详情
    this.app.get('/api/experiment/:id', async (req, res) => {
      try {
        const experiment = await this.experimentFactory.load(req.params.id);
        if (!experiment) {
          return res.status(404).json({ success: false, error: '实验不存在' });
        }
        res.json({
          success: true,
          data: experiment.toJSON()
        });
      } catch (error) {
        this.logger.error('WebServer', '获取实验详情失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 创建实验
    this.app.post('/api/experiments', async (req, res) => {
      try {
        const {
          experiment_name,
          experiment_description,
          trading_mode,
          kline_type,
          platform,
          initial_balance,
          strategy,
          virtual,
          backtest,
          wallet,
          reserveNative,
          maxPositionTokens,
          // 引擎级高级段（2026-09-28 复制保真）：表单无输入 UI，由复制链路携带
          stopLoss,
          // TPA 持仓因子门段（2026-11-29 重构：旧 tokenPositionAnalyzer 触发段已退役，
          // 新段 tpaGate=门线+画像参数；旧段存量实验静默忽略——不校验不拒启）
          tpaGate,
          fourmemeWs,
          // flapWs（2026-10-15 数据预取门起创建页 UI 也会提交：flap 单平台实验的
          // ws 段覆盖；此前复制链路只透传 fourmemeWs——flap 段一直是脚本/手配路径）
          flapWs,
          // gangWs（2026-10-27 gang 接入：gang 单平台实验的 ws 段覆盖，同 flapWs 语义）
          gangWs,
          // T242 点位类型激活（实验级覆盖，可选）：{active: {类型 id: 布尔}}——创建页
          // 「点位类型激活」开关提交；形状与包模块校验见策略包解析段（入库即拦）
          pointTypes,
          // stallClose（T104/T118/T170；2026-11-24 T233 腿化=包内 stall 签名卖腿）与
          // burstCooldown（T189/T189b）：引擎级保命卖出——均为策略包内容，实验层
          // 携带即 400（见下方拒收分支）；此处解构仅为拒收判断
          stallClose,
          burstCooldown
        } = req.body;

        // 构建实验配置（BSC-only：ankr WSS 事件驱动，无轮询收集/监控配置）
        // platform：内盘平台 fourmeme（默认）| flap | gang（2026-10-27 接入，采集+虚拟+回测）| both（双平台：单引擎 per-token 分派；'both' 语义不含 gang）
        const VALID_PLATFORMS = ['fourmeme', 'flap', 'gang', 'both'];
        const resolvedPlatform = platform || 'fourmeme';
        if (!VALID_PLATFORMS.includes(resolvedPlatform)) {
          return res.status(400).json({ success: false, error: `不支持的 platform: ${resolvedPlatform}（可选 fourmeme / flap / gang / both）` });
        }
        // gang live（2026-10-28 用户裁定「直接实盘」放行）：GangBawTrader 半自动通道
        // （官方 gang CLI + BAW 审批流；引擎侧 _liveTraderTypeFor('gang')='gang'）
        const config = {
          name: experiment_name,
          description: experiment_description,
          blockchain: 'bsc',
          platform: resolvedPlatform,
          kline_type: kline_type || '1m'
        };

        // 根据交易模式添加特定配置
        if (trading_mode === 'virtual') {
          config.virtual = {
            initialBalance: virtual?.initialBalance || parseFloat(initial_balance) || 100,
            tradeAmount: strategy?.tradeAmount !== undefined ? parseFloat(strategy.tradeAmount) : 0.1
          };
        } else if (trading_mode === 'backtest') {
          // 回测 token 宇宙双通道（2026-11-15 用户需求「回测实验不绑定虚拟实验，只选
          // 数据时间范围」）：sourceExperimentId 在场=旧通道透传（复制链保真——存量
          // bt-v* 复制件不漂移成 now-24h 窗口）；否则=时间范围通道，窗口内 wss_events
          // token_create 事件派生 token 集，起止必填（引擎侧同款 fail-fast，此处 400
          // 先拦给前端友好报错）。minMaxChangePercent 死字段随双通道改造删除（引擎
          // 从未读取）。
          const backtestConfig = {
            initialBalance: backtest?.initialBalance || parseFloat(initial_balance) || 100
          };
          if (backtest?.sourceExperimentId) {
            backtestConfig.sourceExperimentId = backtest.sourceExperimentId;
          } else if (backtest?.caseCollectionId) {
            // Case 集合通道（2026-11-20 Case 集合管理系统）：代币宇宙=集合成员快照，
            // ticks 读集合专属 case_ticks 副本表。引擎 _initializeDataSources 同款
            // 校验双保险（此处 400 先拦给前端友好报错）；startTime/endTime=可选回放
            // 窗（缺省全量）；平台并集由引擎侧覆盖，实验 platform 统一 both 免选错。
            let caseDetail;
            try {
              caseDetail = await caseCollectionService.getDetail(backtest.caseCollectionId);
            } catch (err) {
              return res.status(400).json({ success: false, error: `Case 集合不可用: ${err.message}` });
            }
            if (!caseDetail.tokens || !caseDetail.tokens.length) {
              return res.status(400).json({ success: false, error: 'Case 集合为空（先在集合页添加代币）' });
            }
            const notSynced = caseDetail.tokens.filter((t) => t.sync_state !== 'synced');
            if (backtest.allowPartialCaseSync !== true && notSynced.length) {
              const sample = notSynced.slice(0, 5).map((t) => t.token_address).join(', ');
              return res.status(400).json({
                success: false,
                error: `Case 集合含 ${notSynced.length} 个未同步成员（${sample}${notSynced.length > 5 ? ' …' : ''}）——回测将缺该部分数据；确认接受请显式配 backtest.allowPartialCaseSync=true`,
              });
            }
            backtestConfig.caseCollectionId = backtest.caseCollectionId;
            // 每票真实发行价 P₀ 忽略开关（A/B 对比 before 侧）：true=回落平台常量模拟旧口径
            if (backtest?.ignoreLaunchPriceBnb === true) backtestConfig.ignoreLaunchPriceBnb = true;
            const caseStartMs = backtest?.startTime ? new Date(backtest.startTime).getTime() : null;
            const caseEndMs = backtest?.endTime ? new Date(backtest.endTime).getTime() : null;
            if (Number.isFinite(caseStartMs)) backtestConfig.startTime = new Date(caseStartMs).toISOString();
            if (Number.isFinite(caseEndMs)) backtestConfig.endTime = new Date(caseEndMs).toISOString();
            if (backtestConfig.startTime && backtestConfig.endTime && caseStartMs >= caseEndMs) {
              return res.status(400).json({ success: false, error: 'backtest.startTime 必须早于 endTime' });
            }
            config.platform = 'both';
          } else {
            const startMs = backtest?.startTime ? new Date(backtest.startTime).getTime() : NaN;
            const endMs = backtest?.endTime ? new Date(backtest.endTime).getTime() : NaN;
            if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
              return res.status(400).json({ success: false, error: '回测实验缺少数据时间范围（backtest.startTime / backtest.endTime 二者必填）' });
            }
            if (startMs >= endMs) {
              return res.status(400).json({ success: false, error: 'backtest.startTime 必须早于 endTime' });
            }
            backtestConfig.startTime = new Date(startMs).toISOString();
            backtestConfig.endTime = new Date(endMs).toISOString();
          }
          config.backtest = backtestConfig;
        } else if (trading_mode === 'live') {
          // 双平台 live（2026-10-14 改造放开）：per-platform 双 trader 同一钱包，
          // live 执行参数 both 时落 fourmemeWs.live（引擎恒读该段，见 _wsConfigSectionName）
          // 实盘交易配置：钱包三源择一——执行器 executorId（推荐，私钥单一真相源在
          // executors 表，实验 config 只落引用+地址）/ 复用历史 live 实验的已加密私钥
          // （reuseExperimentId；密文服务端拷贝）/ 前端明文（服务端加密）。私钥永不回传前端
          const { CryptoUtils } = require('../src/utils/CryptoUtils');
          const cryptoUtils = new CryptoUtils();
          let encryptedPrivateKey = null;

          if (wallet?.executorId) {
            // 执行器表校验（service key——executors 表 RLS 对 anon 全拒，红线③）
            const { dbManager } = require('../src/services/dbManager');
            const { data: executor, error: execError } = await dbManager.getClient()
              .from('executors')
              .select('name, address, blockchain, reserve_native')
              .eq('id', wallet.executorId)
              .single();
            if (execError || !executor) {
              return res.status(400).json({ success: false, error: `执行器不存在: ${wallet.executorId}` });
            }
            if (executor.blockchain !== 'bsc') {
              return res.status(400).json({ success: false, error: `执行器区块链不符: ${executor.blockchain}（BSC-only）` });
            }
            if (wallet.address && wallet.address.toLowerCase() !== executor.address.toLowerCase()) {
              return res.status(400).json({ success: false, error: `执行器地址不匹配: 表 ${executor.address} ≠ 提交 ${wallet.address}` });
            }
            // 私钥密文不落实验 config——引擎启动时按 executorId 现查现解
            config.wallet = { executorId: wallet.executorId, address: executor.address };
          } else if (wallet?.reuseExperimentId) {
            const sourceExperiment = await this.experimentFactory.load(wallet.reuseExperimentId);
            const sourceWallet = sourceExperiment?.config?.wallet;
            if (!sourceWallet?.privateKey || !sourceWallet?.address) {
              return res.status(400).json({ success: false, error: `源实验 ${wallet.reuseExperimentId} 无钱包配置，无法复用` });
            }
            if (wallet.address && wallet.address.toLowerCase() !== sourceWallet.address.toLowerCase()) {
              return res.status(400).json({ success: false, error: `复用钱包地址不匹配：源实验 ${sourceWallet.address} ≠ 提交 ${wallet.address}` });
            }
            encryptedPrivateKey = sourceWallet.privateKey; // 已是密文，直接拷贝
            config.wallet = { address: sourceWallet.address, privateKey: encryptedPrivateKey };
          } else if (wallet && wallet.privateKey) {
            encryptedPrivateKey = cryptoUtils.encrypt(wallet.privateKey); // 只加密私钥
            config.wallet = { address: wallet.address, privateKey: encryptedPrivateKey };
          } else if (wallet?.address && resolvedPlatform === 'gang') {
            // BAW address-only 第四源（仅 gang，2026-10-28 live 放行）：无 privateKey——
            // GangBawTrader 经官方 gang CLI + BAW 审批流签名，引擎 BAW 第三形态只须
            // 地址（walletSource='baw'）；fourmeme/flap 配 address-only 仍拒（EOA
            // trader 缺 privateKey 必炸 fail-closed）
            if (!/^0x[0-9a-fA-F]{40}$/.test(wallet.address)) {
              return res.status(400).json({ success: false, error: `BAW 钱包地址格式无效: ${wallet.address}` });
            }
            config.wallet = { address: wallet.address };
          } else {
            return res.status(400).json({ success: false, error: resolvedPlatform === 'gang'
              ? 'gang 实盘需要 BAW 钱包地址（或钱包私钥/复用历史钱包）'
              : '实盘交易需要选择执行器（或提供钱包私钥/复用历史钱包）' });
          }

          // live 执行层参数（引擎读实验 config 的对应平台 ws 段 live；仅落用户可调项，
          // 加固参数 minOutRatio/熔断/超时走 config/default.json 默认）
          // 缺省值读 config/default.json 对应平台 live 段（单一真相源）——BI 案滑点 5→20 教训：
          // 表单兜底硬编码 5 曾覆盖 default 的 20，实验级显式值反向压过用户裁定
          // gang 段查表接入（2026-10-28 live 放行；slippageTolerance/maxGasPrice 对
          // gang CLI 通道无操作面但落段无害——CLI 自带 --slippage，gas 由 BAW 定）
          const liveSectionName = ({ flap: 'flapWs', gang: 'gangWs' })[resolvedPlatform] || 'fourmemeWs';
          const liveDefaults = require('../config/default.json')[liveSectionName]?.live || {};
          const liveParams = {
            reserveNative: reserveNative !== undefined ? parseFloat(reserveNative) : liveDefaults.reserveNative ?? 0.01,
            slippageTolerance: strategy?.live?.slippageTolerance ?? liveDefaults.slippageTolerance ?? 20,
            maxGasPrice: strategy?.live?.maxGasPrice ?? liveDefaults.maxGasPrice ?? 10,
            maxPositionTokens: maxPositionTokens !== undefined ? parseInt(maxPositionTokens, 10) || 0 : 0
          };
          if (resolvedPlatform === 'flap') {
            config.flapWs = { live: liveParams };
          } else if (resolvedPlatform === 'gang') {
            config.gangWs = { live: liveParams };
          } else {
            config.fourmemeWs = { live: liveParams };
          }
        } else {
          // 兼容旧格式
          config.virtual = {
            initialBalance: parseFloat(initial_balance) || 100,
            tradeAmount: strategy?.tradeAmount !== undefined ? parseFloat(strategy.tradeAmount) : 0.1
          };
        }

        // T202 策略库二期（2026-11-20）：stallClose/burstCooldown 归策略包 definition
        // （断流卖出 2026-11-24 T233 腿化=包内 stall 签名卖腿；冷盘卖出=机制段）——
        // 实验层不再接受这两段，携带即 400（静默忽略=复制旧实验后行为大变，fail-fast 纪律）
        if (stallClose !== undefined || burstCooldown !== undefined) {
          return res.status(400).json({
            success: false,
            error: 'stallClose/burstCooldown 已归策略包（T202 策略库二期：断流卖出=包内 stall 卖腿〔T233〕，冷盘卖出=definition burstCooldown），实验层不再接受这两段'
          });
        }

        // 引擎级高级段透传（2026-09-28 复制保真）：stopLoss（止损双腿）/
        // tpaGate（TPA 持仓因子门段：lines 门线+画像参数）/ fourmemeWs（onlineProfile
        // 等实验级 ws 段）/ flapWs（flap 单平台实验的对应段）/ gangWs（gang 单平台实验
        // 的对应段，2026-10-27 接入）。表单部分无输入 UI——
        // 复制链路经创建页暂存携带；形状校验 fail-fast（脏对象 400，不静默丢弃——
        // 静默丢=复制件行为大变）。tokenCycle 段已随 cycle 分桶路由机制删除
        // （2026-10-15）不再透传。旧 tokenPositionAnalyzer 段（2026-11-29 退役）
        // 不再透传——存量实验静默忽略该段。live 分支已写 fourmemeWs/flapWs={live} 时合并不覆盖
        const advancedSections = { stopLoss, tpaGate, fourmemeWs, flapWs, gangWs };
        for (const [key, val] of Object.entries(advancedSections)) {
          if (val === undefined || val === null) continue;
          if (typeof val !== 'object' || Array.isArray(val)) {
            return res.status(400).json({ success: false, error: `${key} 段形状非法（须为对象）` });
          }
          if (key === 'fourmemeWs' || key === 'flapWs' || key === 'gangWs') {
            config[key] = { ...val, ...(config[key] || {}) };
          } else {
            config[key] = val;
          }
        }

        // 数据预取门校验已随 dataPrefetch 机制退役删除（C84 2026-10-17——分析提前到
        // 叙事发起条件触发时刻，预取链路整体退役；存量实验携带该段=新代码静默忽略，
        // 上线前 SQL 前置核查）

        // narrativeRetry 形状校验（C70，2026-10-15 bunker 案——「叙事未通过→重取数
        // →重析」实验级配置）：enabled 布尔 / intervalMs∈[1000,600000]（穿透 TTL 毫秒）/
        // maxAnalyses∈[1,50]（含首析的真跑上限）/ windowSec∈[60,7200]（叙事否决豁免
        // 窗秒）均须整数。无条件表达式字段，不进未知因子三防线。both/fourmeme 配
        // fourmemeWs.narrativeRetry、flap 单平台配 flapWs.narrativeRetry（引擎
        // _wsConfigSectionName 分段读）；缺段=引擎默认开（enabled!==false）
        {
          const intInRange = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
          for (const secKey of ['fourmemeWs', 'flapWs', 'gangWs']) {
            const nr = (config[secKey] || {}).narrativeRetry;
            if (nr === undefined || nr === null) continue;
            if (typeof nr !== 'object' || Array.isArray(nr)) {
              return res.status(400).json({ success: false, error: `${secKey}.narrativeRetry 段形状非法（须为对象）` });
            }
            if (nr.enabled !== undefined && typeof nr.enabled !== 'boolean') {
              return res.status(400).json({ success: false, error: `${secKey}.narrativeRetry.enabled 须为布尔` });
            }
            if (nr.intervalMs !== undefined && !intInRange(nr.intervalMs, 1000, 600000)) {
              return res.status(400).json({ success: false, error: `${secKey}.narrativeRetry.intervalMs 须为整数 [1000,600000]（穿透 TTL 毫秒）` });
            }
            if (nr.maxAnalyses !== undefined && !intInRange(nr.maxAnalyses, 1, 50)) {
              return res.status(400).json({ success: false, error: `${secKey}.narrativeRetry.maxAnalyses 须为整数 [1,50]（含首析的真跑上限）` });
            }
            if (nr.windowSec !== undefined && !intInRange(nr.windowSec, 60, 7200)) {
              return res.status(400).json({ success: false, error: `${secKey}.narrativeRetry.windowSec 须为整数 [60,7200]（秒；不得低于 worker retryWindowSec——拉黑先于重析翻正=误拉黑且无撤销路径）` });
            }
            // C162 零语料补轮臂节奏键（60s×8 缺省；与 intervalMs/maxAnalyses 同段独立）
            if (nr.noCorpusIntervalMs !== undefined && !intInRange(nr.noCorpusIntervalMs, 1000, 600000)) {
              return res.status(400).json({ success: false, error: `${secKey}.narrativeRetry.noCorpusIntervalMs 须为整数 [1000,600000]（零语料臂补轮间隔毫秒）` });
            }
            if (nr.noCorpusMaxAnalyses !== undefined && !intInRange(nr.noCorpusMaxAnalyses, 1, 50)) {
              return res.status(400).json({ success: false, error: `${secKey}.narrativeRetry.noCorpusMaxAnalyses 须为整数 [1,50]（零语料臂含首析的真跑上限）` });
            }
          }
        }

        // observationSignals 形状校验（2026-10-23 ₿DOG 案观察信号机制）：enabled 布尔
        // （默认关，enabled===true 才开）/ maxPerToken∈[1,10] / intervalMs∈[5000,3600000]
        //（间隔补采毫秒）/ marketCapThreshold∈[0,1000000]（USD，严格大于）均须整数。
        // both/fourmeme 配 fourmemeWs 段、flap 单平台配 flapWs 段（_mergedWsConfig
        // 同键）；缺段=关（引擎侧 enabled===true 才构造）
        {
          const intInRange = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
          for (const secKey of ['fourmemeWs', 'flapWs', 'gangWs']) {
            const obs = (config[secKey] || {}).observationSignals;
            if (obs === undefined || obs === null) continue;
            if (typeof obs !== 'object' || Array.isArray(obs)) {
              return res.status(400).json({ success: false, error: `${secKey}.observationSignals 段形状非法（须为对象）` });
            }
            if (obs.enabled !== undefined && typeof obs.enabled !== 'boolean') {
              return res.status(400).json({ success: false, error: `${secKey}.observationSignals.enabled 须为布尔` });
            }
            if (obs.maxPerToken !== undefined && !intInRange(obs.maxPerToken, 1, 10)) {
              return res.status(400).json({ success: false, error: `${secKey}.observationSignals.maxPerToken 须为整数 [1,10]（每票观察行上限）` });
            }
            if (obs.intervalMs !== undefined && !intInRange(obs.intervalMs, 5000, 3600000)) {
              return res.status(400).json({ success: false, error: `${secKey}.observationSignals.intervalMs 须为整数 [5000,3600000]（间隔补采毫秒）` });
            }
            if (obs.marketCapThreshold !== undefined && !intInRange(obs.marketCapThreshold, 0, 1000000)) {
              return res.status(400).json({ success: false, error: `${secKey}.observationSignals.marketCapThreshold 须为整数 [0,1000000]（USD 市值臂阈值）` });
            }
          }
        }

        // cheatCheck/buyPointCheck ops 键校验（T202 策略库二期后两段只承载 ops
        // 旋钮）：cheatCheck.gate.awaitMs∈[1000,120000] / gate.alwaysRecheck 布尔；
        // **四 enabled 键已归策略包 modules——携带即 400**（cheatCheck.enabled /
        // cheatCheck.actFrontGate / buyPointCheck.enabled / buyPointCheck.factorCheck.enabled，
        // 静默忽略=用户以为门开着实际没开，fail-fast 纪律）。**退役键容忍忽略**
        //（gate.enabled/unhealthyReanalyses/prefetchCondition/reanalyzeCondition 随
        // 预触发通道/顶帽/升级拉黑退役——克隆存量实验携带不断链）。
        // both/fourmeme 配 fourmemeWs 段、flap 单平台配 flapWs 段（_mergedWsConfig 同键）
        {
          const intInRange = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
          for (const secKey of ['fourmemeWs', 'flapWs', 'gangWs']) {
            const cd = (config[secKey] || {}).cheatCheck;
            if (cd === undefined || cd === null) continue;
            if (typeof cd !== 'object' || Array.isArray(cd)) {
              return res.status(400).json({ success: false, error: `${secKey}.cheatCheck 段形状非法（须为对象）` });
            }
            if (cd.enabled !== undefined) {
              return res.status(400).json({ success: false, error: `${secKey}.cheatCheck.enabled 已归策略包 modules.cheatCheck（T202）——实验层不再接受该键` });
            }
            if (cd.actFrontGate !== undefined && cd.actFrontGate !== null) {
              return res.status(400).json({ success: false, error: `${secKey}.cheatCheck.actFrontGate 已归策略包 modules.actFrontGate（T202）——实验层不再接受该段` });
            }
            if (cd.gate !== undefined && cd.gate !== null) {
              if (typeof cd.gate !== 'object' || Array.isArray(cd.gate)) {
                return res.status(400).json({ success: false, error: `${secKey}.cheatCheck.gate 段形状非法（须为对象）` });
              }
              if (cd.gate.awaitMs !== undefined && !intInRange(cd.gate.awaitMs, 1000, 120000)) {
                return res.status(400).json({ success: false, error: `${secKey}.cheatCheck.gate.awaitMs 须为整数 [1000,120000]（买点竞速毫秒）` });
              }
              // CD389（2026-11-09）每信号重判布尔：true=cheat 门秒回点（拉黑/粘滞/
              // bootstrap 复检）全绕过恒真调 Jev；缺省 false 生产零变化
              if (cd.gate.alwaysRecheck !== undefined && typeof cd.gate.alwaysRecheck !== 'boolean') {
                return res.status(400).json({ success: false, error: `${secKey}.cheatCheck.gate.alwaysRecheck 须为布尔（CD389 每信号重判）` });
              }
            }
            // 买信号发射节流（T110 2026-11-03「全局买信号机制」，回测同步生效）：
            // 冷却双门（毫秒 [0,3600000] AND ticks [0,10000]，0=各关各的）/
            // 每 token 发射帽 [0,100]（0=不限）
            const sec = config[secKey] || {};
            if (sec.buySignalCooldownMs !== undefined && !intInRange(sec.buySignalCooldownMs, 0, 3600000)) {
              return res.status(400).json({ success: false, error: `${secKey}.buySignalCooldownMs 须为整数 [0,3600000]（买信号冷却毫秒，0=关）` });
            }
            if (sec.buySignalCooldownTicks !== undefined && !intInRange(sec.buySignalCooldownTicks, 0, 10000)) {
              return res.status(400).json({ success: false, error: `${secKey}.buySignalCooldownTicks 须为整数 [0,10000]（买信号冷却 tick 增量门，0=关）` });
            }
            if (sec.buySignalMaxPerToken !== undefined && !intInRange(sec.buySignalMaxPerToken, 0, 100)) {
              return res.status(400).json({ success: false, error: `${secKey}.buySignalMaxPerToken 须为整数 [0,100]（每 token 买信号发射上限，0=不限）` });
            }
            // BP 段 ops 键（gate.awaitMs/memSource/settleDelayMs/participantProfile
            // 透传不校验细节）；两个 enabled 键归包——携带即 400
            const bp = (config[secKey] || {}).buyPointCheck;
            if (bp !== undefined && bp !== null && typeof bp === 'object' && !Array.isArray(bp)) {
              if (bp.enabled !== undefined) {
                return res.status(400).json({ success: false, error: `${secKey}.buyPointCheck.enabled 已归策略包 modules.buyPointCheck（T202）——实验层不再接受该键` });
              }
              if (bp.factorCheck !== undefined && bp.factorCheck !== null
                && typeof bp.factorCheck === 'object' && bp.factorCheck.enabled !== undefined) {
                return res.status(400).json({ success: false, error: `${secKey}.buyPointCheck.factorCheck.enabled 已归策略包 modules.factorCheck（T202）——实验层不再接受该键` });
              }
            }
          }
        }

        // burstCooldown 形状校验已随 T202 策略库二期迁入 StrategyLibraryService.validatePack；
        // stallClose 段已退役（T233 腿化）——定义层 400 引导，实验层携带即 400（见上方拒收分支）

        // T202 策略库二期（2026-11-20）：交易策略唯一来源=策略库策略包——实验
        // config 只存顶层 strategyId（引擎启动查库解析，启动时取最新 version）。
        // 旧内嵌腿形状不前向兼容（用户裁定）：携带即 400 指引换包
        if (strategy && (strategy.buyStrategies || strategy.sellStrategies || Array.isArray(strategy.libraryRefs))) {
          return res.status(400).json({
            success: false,
            error: '旧内嵌策略腿形状（buyStrategies/sellStrategies/libraryRefs）已退役（T202 策略库二期）：交易策略请在策略库建/选策略包，创建页提交 strategyId'
          });
        }
        if (strategy) {
          // 策略引用：strategyId 必填（uuid）+ 库存在性 + definition 形状校验
          //（引擎启动解析同款 fail-fast，此处 400 给前端友好报错双保险）
          const strategyId = strategy.strategyId;
          const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
          if (typeof strategyId !== 'string' || !UUID_RE.test(strategyId)) {
            return res.status(400).json({ success: false, error: 'strategy.strategyId 必填（策略库交易策略包 id，uuid）' });
          }
          let packRow;
          try {
            packRow = await strategyLibraryService.getById(strategyId);
          } catch (e) {
            return res.status(400).json({ success: false, error: `strategyId 对应策略包不存在或不可读: ${e.message}` });
          }
          const packCheck = validatePack(packRow.definition);
          if (!packCheck.valid) {
            return res.status(400).json({ success: false, error: `策略包 ${packRow.name} definition 非法: ${packCheck.errors.join('; ')}` });
          }
          config.strategyId = strategyId;

          // T242 点位类型激活覆盖（实验级）：入库即拦——形状与「引用包须启用 pointType」
          // 两道走 StrategyLibraryService.validateExperimentPointTypes 单点（与引擎
          // _resolveStrategyPack 拒启、clone-experiment.cjs 克隆阶段同口径）。深拷贝
          // 入库防请求体复用污染
          if (pointTypes !== undefined && pointTypes !== null) {
            const ptCheck = validateExperimentPointTypes(pointTypes, packRow.definition);
            if (!ptCheck.valid) {
              return res.status(400).json({ success: false, error: `pointTypes 非法：${ptCheck.errors.join('；')}` });
            }
            config.pointTypes = JSON.parse(JSON.stringify(pointTypes));
          }

          // 交易金额配置
          if (strategy.tradeAmount) {
            config.tradeAmount = strategy.tradeAmount;
          }

          // 卡牌仓位机制（T202 起张数在包腿上、每卡 BNB 额度留实验层）：perCardBNB
          // 存在且 >0 才写入（引擎据此开关卡牌模式：买入金额=perCardBNB×本腿张数、
          // 卖腿按卡数比例卖余仓）
          if (strategy.positionManagement) {
            const _perCard = parseFloat(strategy.positionManagement.perCardBNB);
            if (Number.isFinite(_perCard) && _perCard > 0) {
              config.positionManagement = { perCardBNB: _perCard };
            }
          }

          // 统计配置
          if (strategy.stats) {
            config.strategiesConfig = config.strategiesConfig || {};
            config.strategiesConfig.stats = strategy.stats;
          }

          // 合约审计风控配置（兼容旧数据）
          if (strategy.contractRiskCheck) {
            config.strategiesConfig = config.strategiesConfig || {};
            config.strategiesConfig.contractRiskCheck = strategy.contractRiskCheck;
          }

          // 事件记录配置
          if (strategy.eventRecording !== undefined) {
            config.strategiesConfig = config.strategiesConfig || {};
            config.strategiesConfig.eventRecording = strategy.eventRecording;
          }

          // 永久阻断条件
          if (strategy.permanentBlockCondition) {
            config.strategiesConfig = config.strategiesConfig || {};
            config.strategiesConfig.permanentBlockCondition = strategy.permanentBlockCondition;
          }
        } else {
          // strategy 载荷整缺 → 同样拒（策略引用是必填项；旧 config.strategy
          // 简单策略参数回退已随 T202 退役）
          return res.status(400).json({ success: false, error: '缺少 strategy 载荷（strategy.strategyId 必填——策略库交易策略包）' });
        }

        const experiment = await this.experimentFactory.createFromConfig(config, trading_mode);
        res.json({
          success: true,
          data: experiment.toJSON()
        });
      } catch (error) {
        this.logger.error('WebServer', '创建实验失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 更新实验信息
    this.app.put('/api/experiment/:id', async (req, res) => {
      try {
        const { experiment_name, experiment_description } = req.body;
        const result = await this.experimentFactory.updateConfig(
          req.params.id,
          null, // config
          {
            experimentName: experiment_name,
            experimentDescription: experiment_description
          }
        );

        if (result.success) {
          res.json({ success: true });
        } else {
          res.status(500).json({ success: false, error: result.error });
        }
      } catch (error) {
        this.logger.error('WebServer', '更新实验失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 更新实验名字
    this.app.put('/api/experiment/:id/name', async (req, res) => {
      try {
        const { experimentName } = req.body;

        if (!experimentName || typeof experimentName !== 'string') {
          return res.status(400).json({ success: false, error: '无效的实验名字' });
        }

        if (experimentName.trim().length === 0) {
          return res.status(400).json({ success: false, error: '实验名字不能为空' });
        }

        if (experimentName.length > 100) {
          return res.status(400).json({ success: false, error: '实验名字不能超过100个字符' });
        }

        // 直接更新 experiment_name 字段，不改变 config
        const { error } = await this.experimentFactory.supabase
          .from('experiments')
          .update({ experiment_name: experimentName.trim() })
          .eq('id', req.params.id);

        if (error) {
          throw error;
        }

        res.json({ success: true });
      } catch (error) {
        this.logger.error('WebServer', '更新实验名字失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 更新实验状态
    this.app.put('/api/experiment/:id/status', async (req, res) => {
      try {
        const { status } = req.body;
        const success = await this.experimentFactory.updateStatus(req.params.id, status);

        if (success) {
          res.json({ success: true });
        } else {
          res.status(500).json({ success: false, error: '更新状态失败' });
        }
      } catch (error) {
        this.logger.error('WebServer', '更新实验状态失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 删除实验
    this.app.delete('/api/experiment/:id', async (req, res) => {
      try {
        // 实验数据由 DB 层 FK ON DELETE CASCADE 连带删除
        // （前置：scripts/sql/migrate-experiment-cascade-delete.sql 已执行）
        const success = await this.experimentFactory.delete(req.params.id);

        if (success) {
          res.json({ success: true });
        } else {
          res.status(500).json({ success: false, error: '删除实验失败' });
        }
      } catch (error) {
        this.logger.error('WebServer', '删除实验失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });
    // 批量补充代币的叙事表征语料ID
    this.app.post('/api/experiment/:id/backfill-material-id', async (req, res) => {
      try {
        const { id: experimentId } = req.params;
        this.logger.info('WebServer', `[MaterialID补全] 开始为实验 ${experimentId} 补全 narrative_material_id...`);

        const result = await this.dataService.backfillNarrativeMaterialId(experimentId);

        if (result.success) {
          res.json(result);
        } else {
          res.status(500).json(result);
        }
      } catch (error) {
        this.logger.error('WebServer', '[MaterialID补全] 失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 分析所有实验的统计数据
    this.app.post('/api/experiments/analyze-all', async (req, res) => {
      try {
        const { ExperimentStatsService } = require('./web/services/ExperimentStatsService');
        const statsService = new ExperimentStatsService();

        // 获取所有实验
        const filters = {
          limit: 1000,
          offset: 0
        };
        const experiments = await this.experimentFactory.list(filters);

        this.logger.info('WebServer', `📊 开始分析 ${experiments.length} 个实验的统计数据...`);

        const results = {
          total: experiments.length,
          processed: 0,
          failed: 0,
          skipped: 0,
          details: []
        };

        for (const experiment of experiments) {
          try {
            const expData = experiment.toJSON();

            // 如果已经有统计数据（tokenCount > 0 表示有实际交易被分析过），跳过
            if (expData.stats && expData.stats.tokenCount > 0) {
              results.skipped++;
              results.details.push({
                id: experiment.id,
                name: expData.experimentName,
                status: 'skipped',
                reason: '已有统计数据'
              });
              continue;
            }

            // 只分析已停止或已完成的实验
            if (expData.status !== 'stopped' && expData.status !== 'completed') {
              results.skipped++;
              results.details.push({
                id: experiment.id,
                name: expData.experimentName,
                status: 'skipped',
                reason: '实验未完成'
              });
              continue;
            }

            // 计算统计数据
            const stats = await statsService.calculateExperimentStats(experiment.id);

            // 保存到数据库
            const { error } = await this.dataService.supabase
              .from('experiments')
              .update({ stats })
              .eq('id', experiment.id);

            if (error) {
              throw new Error(`保存统计数据失败: ${error.message}`);
            }

            results.processed++;
            results.details.push({
              id: experiment.id,
              name: expData.experimentName,
              status: 'success',
              stats
            });

            this.logger.info('WebServer', `✅ 已分析实验: ${expData.experimentName}`);

          } catch (error) {
            results.failed++;
            results.details.push({
              id: experiment.id,
              name: experiment.experimentName || '未知',
              status: 'failed',
              error: error.message
            });
            this.logger.error('WebServer', `❌ 分析实验失败 ${experiment.id}:`, { details: error.message });
          }
        }

        this.logger.info('WebServer', `📊 分析完成: 成功 ${results.processed}, 失败 ${results.failed}, 跳过 ${results.skipped}`);

        res.json({
          success: true,
          data: results
        });
      } catch (error) {
        this.logger.error('WebServer', '分析实验统计数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 更新单个实验的统计数据
    this.app.put('/api/experiment/:id/stats', async (req, res) => {
      try {
        const { ExperimentStatsService } = require('./web/services/ExperimentStatsService');
        const statsService = new ExperimentStatsService();

        const stats = await statsService.calculateExperimentStats(req.params.id);

        // 保存到数据库
        const { error } = await this.dataService.supabase
          .from('experiments')
          .update({ stats })
          .eq('id', req.params.id);

        if (error) {
          throw new Error(`保存统计数据失败: ${error.message}`);
        }

        res.json({
          success: true,
          data: stats
        });
      } catch (error) {
        this.logger.error('WebServer', '更新实验统计数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：钱包管理 ============

    // 获取钱包列表
    this.app.get('/api/wallets', async (req, res) => {
      try {
        const wallets = await this.walletService.getWallets();
        res.json({
          success: true,
          data: wallets
        });
      } catch (error) {
        this.logger.error('WebServer', '获取钱包列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 创建钱包
    this.app.post('/api/wallets', async (req, res) => {
      try {
        this.logger.info('WebServer', '创建钱包请求体:', { details: req.body });
        const { address, name, category } = req.body;

        if (!address) {
          return res.status(400).json({ success: false, error: '钱包地址不能为空' });
        }

        const wallet = await this.walletService.createWallet({ address, name, category });
        res.json({
          success: true,
          data: wallet
        });
      } catch (error) {
        this.logger.error('WebServer', '创建钱包失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 更新钱包
    this.app.put('/api/wallets/:id', async (req, res) => {
      try {
        const { name, category } = req.body;
        const wallet = await this.walletService.updateWallet(req.params.id, { name, category });
        res.json({
          success: true,
          data: wallet
        });
      } catch (error) {
        this.logger.error('WebServer', '更新钱包失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 批量根据地址删除钱包
    this.app.post('/api/wallets/batch-delete', async (req, res) => {
      try {
        const { addresses } = req.body;

        if (!addresses || !Array.isArray(addresses) || addresses.length === 0) {
          return res.status(400).json({ success: false, error: '钱包地址列表不能为空' });
        }

        this.logger.info('WebServer', `🗑️ 批量删除钱包请求: ${addresses.length} 个`);
        const results = await this.walletService.deleteWalletsByAddresses(addresses);
        this.logger.info('WebServer', '✅ 批量删除结果:', { details: results });
        res.json({
          success: true,
          message: `已删除 ${results.deleted} 个钱包${results.notFound > 0 ? `，${results.notFound} 个未找到` : ''}`,
          data: results
        });
      } catch (error) {
        this.logger.error('WebServer', '批量删除钱包失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 根据地址删除钱包（必须在 /api/wallets/:id 之前定义）
    this.app.delete('/api/wallets/address/:address', async (req, res) => {
      try {
        const { address } = req.params;

        this.logger.info('WebServer', '🗑️ 删除钱包请求:', { details: address });

        if (!address) {
          return res.status(400).json({ success: false, error: '钱包地址不能为空' });
        }

        // 先检查钱包是否存在
        const existing = await this.walletService.getWalletByAddress(address);
        this.logger.info('WebServer', '🔍 查找结果:', { details: existing });
        if (!existing) {
          return res.status(404).json({ success: false, error: '钱包不存在' });
        }

        const deleted = await this.walletService.deleteWalletByAddress(address);
        this.logger.info('WebServer', '✅ 删除结果:', { details: deleted });
        res.json({
          success: true,
          message: '钱包已从黑名单中删除'
        });
      } catch (error) {
        this.logger.error('WebServer', '❌ 删除钱包失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 删除钱包（按ID）
    this.app.delete('/api/wallets/:id', async (req, res) => {
      try {
        await this.walletService.deleteWallet(req.params.id);
        res.json({ success: true });
      } catch (error) {
        this.logger.error('WebServer', '删除钱包失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 添加单个钱包到流水盘
    this.app.post('/api/wallets/add-single', async (req, res) => {
      try {
        const { address, name, category } = req.body;

        if (!address) {
          return res.status(400).json({ success: false, error: '钱包地址不能为空' });
        }

        // 检查钱包是否已存在
        const existing = await this.walletService.getWalletByAddress(address);
        if (existing) {
          return res.json({
            success: true,
            message: '钱包已存在',
            data: existing,
            alreadyExists: true
          });
        }

        // 创建钱包
        const result = await this.walletService.createWallet({
          address,
          name: name || '流水盘钱包',
          category: category || 'pump_group'
        });

        if (result.alreadyExists) {
          return res.json({
            success: true,
            message: '钱包已存在',
            data: result.data,
            alreadyExists: true
          });
        }

        if (!result.success) {
          return res.status(500).json({ success: false, error: result.error || '创建钱包失败' });
        }

        res.json({
          success: true,
          message: '钱包已添加',
          data: result.data
        });
      } catch (error) {
        this.logger.error('WebServer', '添加单个钱包失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：钱包分析 ============

    // 获取标注代币总数
    this.app.get('/api/wallet-analysis/token-count', async (req, res) => {
      try {
        const tokens = await this.walletAnalysisService.getAnnotatedTokens(null);
        res.json({ success: true, data: { count: tokens.length } });
      } catch (error) {
        this.logger.error('WebServer', '获取标注代币数量失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取可用实验列表
    this.app.get('/api/wallet-analysis/experiments', async (req, res) => {
      try {
        const experiments = await this.walletAnalysisService.getAvailableExperiments();
        res.json({ success: true, data: experiments });
      } catch (error) {
        this.logger.error('WebServer', '获取实验列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 生成钱包画像（使用所有实验的标注代币）
    this.app.post('/api/wallet-analysis/generate-profiles', async (req, res) => {
      try {
        const taskId = Date.now().toString();

        // 异步执行分析，传入 taskId
        this.walletAnalysisService.generateProfiles(taskId, (progress) => {
          this.logger.info('WebServer', `[钱包分析] ${taskId}: ${progress.progress}% - ${progress.message}`);
        }).then(result => {
          this.logger.info('WebServer', `[钱包分析] ${taskId} 完成`, { stats: result.stats });
        }).catch(error => {
          this.logger.error('WebServer', `[钱包分析] ${taskId} 失败:`, { details: error });
        });

        res.json({ success: true, taskId });
      } catch (error) {
        this.logger.error('WebServer', '生成钱包画像失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取生成任务状态
    this.app.get('/api/wallet-analysis/generate-profiles/:taskId/status', async (req, res) => {
      try {
        const taskId = req.params.taskId;
        const taskStatus = this.walletAnalysisService.getTaskStatus(taskId);

        if (taskStatus.status === 'not_found') {
          // 任务不存在，可能是已完成的旧任务
          const stats = await this.walletAnalysisService.getStats();
          res.json({
            success: true,
            data: {
              status: 'completed',
              progress: 100,
              message: '完成',
              stats: {
                totalWallets: stats.totalProfiles
              }
            }
          });
        } else {
          // 返回实际任务状态
          res.json({
            success: true,
            data: taskStatus
          });
        }
      } catch (error) {
        this.logger.error('WebServer', '获取任务状态失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 生成钱包标签
    this.app.post('/api/wallet-analysis/generate-labels', async (req, res) => {
      try {
        const { algorithmConfig } = req.body;
        const result = await this.walletAnalysisService.generateLabels(algorithmConfig);
        res.json({ success: true, data: result });
      } catch (error) {
        this.logger.error('WebServer', '生成标签失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 同步到 wallets 表
    this.app.post('/api/wallet-analysis/sync-to-wallets', async (req, res) => {
      try {
        const { mode = 'upsert' } = req.body;
        const result = await this.walletAnalysisService.syncToWallets(mode);
        res.json({ success: true, data: result });
      } catch (error) {
        this.logger.error('WebServer', '同步失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取钱包画像列表
    this.app.get('/api/wallet-analysis/profiles', async (req, res) => {
      try {
        const filters = {
          label: req.query.label,
          dominant_category: req.query.dominant_category,
          search: req.query.search,
          page: parseInt(req.query.page) || 1,
          limit: parseInt(req.query.limit) || 50
        };
        const result = await this.walletAnalysisService.getProfiles(filters);
        res.json({ success: true, data: result });
      } catch (error) {
        this.logger.error('WebServer', '获取钱包画像失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取钱包画像详情
    this.app.get('/api/wallet-analysis/profiles/:address', async (req, res) => {
      try {
        const blockchain = req.query.blockchain || 'bsc';
        const profile = await this.walletAnalysisService.getProfile(req.params.address, blockchain);
        if (!profile) {
          return res.status(404).json({ success: false, error: '钱包画像不存在' });
        }
        res.json({ success: true, data: profile });
      } catch (error) {
        this.logger.error('WebServer', '获取钱包画像详情失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取统计概览
    this.app.get('/api/wallet-analysis/stats', async (req, res) => {
      try {
        const stats = await this.walletAnalysisService.getStats();
        res.json({ success: true, data: stats });
      } catch (error) {
        this.logger.error('WebServer', '获取统计失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：代币持有者 ============

    // 获取代币持有者数据
    this.app.get('/api/token-holders/:tokenAddress', async (req, res) => {
      try {
        const { tokenAddress } = req.params;
        if (!tokenAddress) {
          return res.status(400).json({ success: false, error: '代币地址不能为空' });
        }
        const data = await this.tokenHolderService.getTokenHolders(tokenAddress);
        res.json({ success: true, data });
      } catch (error) {
        this.logger.error('WebServer', '获取代币持有者失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取有持有者数据的代币列表
    this.app.get('/api/token-holders', async (req, res) => {
      try {
        const { experiment } = req.query;
        const tokens = await this.tokenHolderService.getTokenList(experiment || null);
        res.json({ success: true, data: tokens });
      } catch (error) {
        this.logger.error('WebServer', '获取代币列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 批量添加流水盘钱包到黑名单
    this.app.post('/api/token-holders/add-pump-group', async (req, res) => {
      try {
        const { holders, snapshotDate } = req.body;

        if (!holders || !Array.isArray(holders)) {
          return res.status(400).json({ success: false, error: '持有者数据格式错误' });
        }

        // 排除 LP 地址
        const EXCLUDE_ADDRESSES = [
          '0x5c952063c7fc8610ffdb798152d69f0b9550762b', // fourmeme LP
          '0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0'  // slap.sh LP
        ].map(addr => addr.toLowerCase());

        // 筛选有效钱包
        const targetWallets = holders.filter(h => {
          // 排除 LP 地址
          if (EXCLUDE_ADDRESSES.includes(h.address?.toLowerCase())) {
            return false;
          }

          // 如果没有 balance_ratio 字段（来自早期交易页面），不过滤持仓比例
          if (h.balance_ratio === undefined || h.balance_ratio === null) {
            return h.address && h.address.length > 0;
          }

          // 有 balance_ratio 字段时，筛选持仓比例大于0.05%的钱包
          let ratio = 0;
          if (typeof h.balance_ratio === 'number') {
            ratio = h.balance_ratio;
          } else if (typeof h.balance_ratio === 'string') {
            const cleaned = h.balance_ratio.replace('%', '').trim();
            ratio = (parseFloat(cleaned) || 0) / 100;
          }
          return ratio > 0.0005; // 大于0.05%
        });

        if (targetWallets.length === 0) {
          return res.json({
            success: true,
            message: '没有符合条件的新钱包需要添加',
            data: { success: 0, skipped: 0, wallets: [] }
          });
        }

        // 生成钱包名称（使用日期）
        const dateStr = snapshotDate
          ? new Date(snapshotDate).toISOString().split('T')[0].replace(/-/g, '')
          : new Date().toISOString().split('T')[0].replace(/-/g, '');
        const walletName = `流水盘钱包群-${dateStr}`;

        // 批量创建钱包
        const walletsToCreate = targetWallets.map(h => ({
          address: h.address,
          name: walletName,
          category: 'pump_group'
        }));

        const result = await this.walletService.bulkCreateWallets(walletsToCreate);

        res.json({
          success: true,
          message: `成功添加 ${result.success} 个钱包，跳过 ${result.skipped} 个已存在的钱包`,
          data: {
            success: result.success,
            skipped: result.skipped,
            skippedWallets: result.skippedWallets || [],
            walletName: walletName,
            wallets: result.details
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '批量添加流水盘钱包失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 批量添加好持有者到白名单
    this.app.post('/api/token-holders/add-good-holders', async (req, res) => {
      try {
        const { holders, snapshotDate } = req.body;

        if (!holders || !Array.isArray(holders)) {
          return res.status(400).json({ success: false, error: '持有者数据格式错误' });
        }

        // 排除 LP 地址
        const EXCLUDE_ADDRESSES = [
          '0x5c952063c7fc8610ffdb798152d69f0b9550762b', // fourmeme LP
          '0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0'  // slap.sh LP
        ].map(addr => addr.toLowerCase());

        // 筛选所有有效钱包（白名单不筛选持仓比例）
        const targetWallets = holders.filter(h => {
          if (EXCLUDE_ADDRESSES.includes(h.address?.toLowerCase())) {
            return false;
          }
          return h.address && h.address.length > 0;
        });

        if (targetWallets.length === 0) {
          return res.json({
            success: true,
            message: '没有符合条件的新钱包需要添加',
            data: { success: 0, skipped: 0, wallets: [] }
          });
        }

        // 生成钱包名称（使用日期）
        const dateStr = snapshotDate
          ? new Date(snapshotDate).toISOString().split('T')[0].replace(/-/g, '')
          : new Date().toISOString().split('T')[0].replace(/-/g, '');
        const walletName = `好持有者-${dateStr}`;

        // 批量创建钱包
        const walletsToCreate = targetWallets.map(h => ({
          address: h.address,
          name: walletName,
          category: 'good_holder'
        }));

        const result = await this.walletService.bulkCreateWallets(walletsToCreate);

        res.json({
          success: true,
          message: `成功添加 ${result.success} 个好持有者，跳过 ${result.skipped} 个已存在的钱包`,
          data: {
            success: result.success,
            skipped: result.skipped,
            skippedWallets: result.skippedWallets || [],
            walletName: walletName,
            wallets: result.details
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '批量添加好持有者失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取实验的持有者黑名单统计
    this.app.get('/api/experiment/:id/holder-blacklist-stats', async (req, res) => {
      try {
        let experimentId = req.params.id;

        // 🔥 如果是回测实验，使用源实验ID查询黑名单数据
        const { data: expConfig } = await this.dataService.supabase
          .from('experiments')
          .select('config, blockchain')
          .eq('id', experimentId)
          .single();

        const experimentChain = expConfig?.blockchain || 'bsc';

        if (expConfig?.config?.backtest?.sourceExperimentId) {
          const sourceExperimentId = expConfig.config.backtest.sourceExperimentId;
          this.logger.info('WebServer', `📊 [黑名单统计] 回测实验，使用源实验ID: ${sourceExperimentId}`);
          experimentId = sourceExperimentId;
        }

        // 获取黑名单钱包（使用分页获取全部，按链过滤）
        const pageSize = 1000;
        const blacklistSet = new Set();
        let offset = 0;
        let hasMore = true;

        while (hasMore) {
          let blacklistQuery = this.dataService.supabase
            .from('wallets')
            .select('address')
            .in('category', ['dev', 'pump_group', 'negative_holder']);

          if (experimentChain !== 'all') {
            blacklistQuery = blacklistQuery.eq('chain', experimentChain);
          }

          const { data: blacklistWallets } = await blacklistQuery
            .range(offset, offset + pageSize - 1);

          if (blacklistWallets && blacklistWallets.length > 0) {
            blacklistWallets.forEach(w => blacklistSet.add(w.address.toLowerCase()));
            offset += pageSize;
            hasMore = blacklistWallets.length === pageSize;
          } else {
            hasMore = false;
          }
        }

        // 获取白名单钱包（使用分页获取全部，按链过滤）
        offset = 0;
        hasMore = true;
        const whitelistSet = new Set();

        while (hasMore) {
          let whitelistQuery = this.dataService.supabase
            .from('wallets')
            .select('address')
            .eq('category', 'good_holder');

          if (experimentChain !== 'all') {
            whitelistQuery = whitelistQuery.eq('chain', experimentChain);
          }

          const { data: whitelistWallets } = await whitelistQuery
            .range(offset, offset + pageSize - 1);

          if (whitelistWallets && whitelistWallets.length > 0) {
            whitelistWallets.forEach(w => whitelistSet.add(w.address.toLowerCase()));
            offset += pageSize;
            hasMore = whitelistWallets.length === pageSize;
          } else {
            hasMore = false;
          }
        }

        // 获取该实验的所有持有者快照（按代币去重，避免多快照重复计数）
        offset = 0;
        hasMore = true;
        const tokenStats = new Map();

        while (hasMore) {
          const { data: snapshots } = await this.dataService.supabase
            .from('token_holders')
            .select('token_address, holder_data')
            .eq('experiment_id', experimentId)
            .range(offset, offset + pageSize - 1);

          if (snapshots && snapshots.length > 0) {
            for (const snapshot of snapshots) {
              const tokenAddr = snapshot.token_address;
              if (!tokenStats.has(tokenAddr)) {
                tokenStats.set(tokenAddr, {
                  hasBlacklist: false,
                  blacklistedHolders: 0,
                  hasWhitelist: false,
                  whitelistedHolders: 0,
                  _seenBlacklist: new Set(),
                  _seenWhitelist: new Set()
                });
              }
              const stats = tokenStats.get(tokenAddr);

              if (snapshot.holder_data?.holders) {
                for (const holder of snapshot.holder_data.holders) {
                  const addr = holder.address?.toLowerCase();
                  if (addr) {
                    // 检查黑名单（去重）
                    if (blacklistSet.has(addr) && !stats._seenBlacklist.has(addr)) {
                      stats._seenBlacklist.add(addr);
                      stats.hasBlacklist = true;
                      stats.blacklistedHolders++;
                    }
                    // 检查白名单（去重）
                    if (whitelistSet.has(addr) && !stats._seenWhitelist.has(addr)) {
                      stats._seenWhitelist.add(addr);
                      stats.hasWhitelist = true;
                      stats.whitelistedHolders++;
                    }
                  }
                }
              }
            }
            offset += pageSize;
            hasMore = snapshots.length === pageSize;
          } else {
            hasMore = false;
          }
        }

        // 清理临时 Set
        for (const stats of tokenStats.values()) {
          delete stats._seenBlacklist;
          delete stats._seenWhitelist;
        }

        const tokensWithBlacklist = Array.from(tokenStats.entries())
          .filter(([_, stats]) => stats.hasBlacklist)
          .map(([tokenAddr, stats]) => ({ token: tokenAddr, ...stats }));

        const tokensWithWhitelist = Array.from(tokenStats.entries())
          .filter(([_, stats]) => stats.hasWhitelist)
          .map(([tokenAddr, stats]) => ({ token: tokenAddr, ...stats }));

        const totalTokens = tokenStats.size;

        res.json({
          success: true,
          data: {
            totalTokens: totalTokens,
            blacklistedTokens: tokensWithBlacklist.length,
            blacklistedTokenList: tokensWithBlacklist,
            blacklistWalletCount: blacklistSet.size,
            whitelistedTokens: tokensWithWhitelist.length,
            whitelistedTokenList: tokensWithWhitelist,
            whitelistWalletCount: whitelistSet.size
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '获取黑名单统计失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取早期交易者黑白名单统计（基于信号 metadata.preBuyCheckFactors）
    this.app.get('/api/experiment/:id/early-trader-blacklist-stats', async (req, res) => {
      try {
        let experimentId = req.params.id;

        // 如果是回测实验，使用源实验ID
        const { data: expConfig } = await this.dataService.supabase
          .from('experiments')
          .select('config, blockchain')
          .eq('id', experimentId)
          .single();

        const experimentChain = expConfig?.blockchain || 'bsc';

        if (expConfig?.config?.backtest?.sourceExperimentId) {
          const sourceExperimentId = expConfig.config.backtest.sourceExperimentId;
          this.logger.info('WebServer', `📊 [早期交易者黑名单统计] 回测实验，使用源实验ID: ${sourceExperimentId}`);
          experimentId = sourceExperimentId;
        }

        // 从 strategy_signals 表获取该实验的所有买入信号
        const pageSize = 1000;
        let offset = 0;
        let hasMore = true;
        const tokenStats = new Map();

        while (hasMore) {
          const { data: signals } = await this.dataService.supabase
            .from('strategy_signals')
            .select('token_address, metadata, action')
            .eq('experiment_id', experimentId)
            .eq('action', 'buy')
            .range(offset, offset + pageSize - 1);

          if (signals && signals.length > 0) {
            for (const signal of signals) {
              const tokenAddr = signal.token_address;
              if (!tokenAddr) continue;

              const preBuyCheckFactors = signal.metadata?.preBuyCheckFactors;
              if (!preBuyCheckFactors) continue;

              const blacklistCount = preBuyCheckFactors.earlyTraderBlacklistCount || 0;
              const whitelistCount = preBuyCheckFactors.earlyTraderWhitelistCount || 0;

              if (!tokenStats.has(tokenAddr)) {
                tokenStats.set(tokenAddr, {
                  hasBlacklist: blacklistCount > 0,
                  blacklistedTraders: blacklistCount,
                  hasWhitelist: whitelistCount > 0,
                  whitelistedTraders: whitelistCount,
                  uniqueParticipants: preBuyCheckFactors.earlyTraderUniqueParticipants || 0
                });
              } else {
                // 如果有多个买入信号，取最大值（最严格）
                const existing = tokenStats.get(tokenAddr);
                if (blacklistCount > existing.blacklistedTraders) {
                  existing.blacklistedTraders = blacklistCount;
                  existing.hasBlacklist = blacklistCount > 0;
                }
                if (whitelistCount > existing.whitelistedTraders) {
                  existing.whitelistedTraders = whitelistCount;
                  existing.hasWhitelist = whitelistCount > 0;
                }
              }
            }
            offset += pageSize;
            hasMore = signals.length === pageSize;
          } else {
            hasMore = false;
          }
        }

        // 获取黑名单/白名单钱包总数（用于统计展示，按链过滤）
        let blacklistWalletCount = 0;
        let whitelistWalletCount = 0;

        let blacklistCountQuery = this.dataService.supabase
          .from('wallets')
          .select('*', { count: 'exact', head: true })
          .in('category', ['dev', 'pump_group', 'negative_holder']);

        if (experimentChain !== 'all') {
          blacklistCountQuery = blacklistCountQuery.eq('chain', experimentChain);
        }
        const { count: bCount } = await blacklistCountQuery;

        let whitelistCountQuery = this.dataService.supabase
          .from('wallets')
          .select('*', { count: 'exact', head: true })
          .eq('category', 'good_holder');

        if (experimentChain !== 'all') {
          whitelistCountQuery = whitelistCountQuery.eq('chain', experimentChain);
        }
        const { count: wCount } = await whitelistCountQuery;

        blacklistWalletCount = bCount || 0;
        whitelistWalletCount = wCount || 0;

        const tokensWithBlacklist = Array.from(tokenStats.entries())
          .filter(([_, stats]) => stats.hasBlacklist)
          .map(([tokenAddr, stats]) => ({ token: tokenAddr, ...stats }));

        const tokensWithWhitelist = Array.from(tokenStats.entries())
          .filter(([_, stats]) => stats.hasWhitelist)
          .map(([tokenAddr, stats]) => ({ token: tokenAddr, ...stats }));

        const totalTokens = tokenStats.size;

        res.json({
          success: true,
          data: {
            totalTokens,
            blacklistedTokens: tokensWithBlacklist.length,
            blacklistedTokenList: tokensWithBlacklist,
            blacklistWalletCount,
            whitelistedTokens: tokensWithWhitelist.length,
            whitelistedTokenList: tokensWithWhitelist,
            whitelistWalletCount
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '获取早期交易者黑名单统计失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：实验数据 ============

    // 获取交易信号
    this.app.get('/api/experiment/:id/signals', async (req, res) => {
      try {
        const options = {
          action: req.query.action,
          signalType: req.query.signalType,
          excludeSignalType: req.query.excludeSignalType,  // 观察信号：默认视图排除 OBSERVE
          tokenAddress: req.query.tokenAddress,  // 新增：按代币地址过滤
          limit: parseInt(req.query.limit) || 100,
          offset: parseInt(req.query.offset) || 0
        };

        const data = await this.dataService.getFormattedSignals(req.params.id, options);
        res.json(data);
      } catch (error) {
        this.logger.error('WebServer', '获取信号失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 按信号 ID 子集取点位类型（token-returns 页「点位类型」列：trades.signal_id →
    // strategy_signals.metadata.pointType，T216）。POST 走请求体——成交信号的 ID 数量
    // 可达数千，放 query string 会超 URL 长度；只回该 JSON 子键不拉整行大列
    this.app.post('/api/experiment/:id/signals/point-types', async (req, res) => {
      try {
        const signalIds = req.body?.signalIds;
        // ID 形状严格校验（trades.signal_id=uuid 外键列，合法数据恒满足）：非法形状是
        // 调用方错误 → 400，不放行到 DB 让 PostgREST 报 uuid 语法错冒充服务端 500
        if (!Array.isArray(signalIds) || !signalIds.every(ExperimentDataService.isSignalId)) {
          return res.status(400).json({ success: false, error: 'signalIds 须为信号 ID（uuid）数组', data: [] });
        }
        const data = await this.dataService.getSignalPointTypesBySignalIds(req.params.id, signalIds);
        res.json({ success: true, data, count: data.length });
      } catch (error) {
        this.logger.error('WebServer', '获取信号点位类型失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, data: [] });
      }
    });

    // 获取叙事分析轮次（C84 买腿重构 2026-10-17：新模型腿后台分析留痕——
    // 信号页叙事事件列表/图表标注数据源；被拒 token 的分析轨迹也可查）
    this.app.get('/api/experiment/:id/narrative-rounds', async (req, res) => {
      try {
        const rounds = await this.dataService.getExperimentNarrativeRounds(req.params.id, {
          tokenAddress: req.query.tokenAddress,
        });
        res.json({ success: true, rounds, count: rounds.length });
      } catch (error) {
        this.logger.error('WebServer', '获取叙事分析轮次失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 反作弊盘面检测结果（CD1；signal-stats 页「反作弊」列/反作弊分析页/单票
    // signals 页图表标注共用数据源）：cheat_detection 按 source_experiment_id 拉
    // 行（token 级全局表无实验 FK，行内 source_experiment_id=发起分析的实验），
    // 瘦列不拉 answers_raw/jev_prompt 大列；每 token 多行=as-of 增量重判轨迹，
    // 前端按 analyzed_at 取最新。?tokenAddress= 单票过滤（signals 页只拉本票，
    // 免整实验行集）。digest 展开键 additive（grade_* 三键旧消费者不变）
    this.app.get('/api/experiment/:id/cheat-detections', async (req, res) => {
      try {
        const supabase = this.dataService.supabase; // dbManager service key（RLS 红线）
        let query = supabase
          .from('cheat_detection')
          .select('token_address,platform,verdict,fail_reason,analyzed_at,snapshot_digest')
          .eq('source_experiment_id', req.params.id)
          .order('analyzed_at', { ascending: false })
          .limit(10000);
        if (req.query.tokenAddress) {
          query = query.eq('token_address', req.query.tokenAddress);
        }
        const { data, error } = await query;
        if (error) throw new Error(error.message);
        const rows = (data || []).map((r) => {
          const d = r.snapshot_digest || {};
          return {
            token_address: r.token_address,
            platform: r.platform || null,
            verdict: r.verdict || null,
            fail_reason: r.fail_reason || null,
            analyzed_at: r.analyzed_at,
            grade: d.grade ?? null,
            grade_reasons: d.gradeReasons ?? null,
            grade_version: d.gradeVersion ?? null,
            // 反作弊分析页（实验级）瘦键：digest 现成字段直传，题档/数值锚/活跃度
            tick_count: d.tickCount ?? null,
            capped: d.capped === true,
            buy_bnb: d.buyBnb ?? null,
            sell_bnb: d.sellBnb ?? null,
            phenomena: d.phenomena ?? null,
            ext_levels: d.extLevels ?? null,
            activity_level: d.activityLevel ?? null,
            bundled_dominance: d.bundledDominance ?? null,
            abnormal_behavior: d.abnormalBehavior ?? null,
            participation: d.participation ?? null, // D3.38 前旧档键（real_participation 断代——历史行渲染用）
            anchors: d.anchors ?? null,
            activity: d.activity ?? null,
            famous: d.famous ?? null,
            anchor_sell_count: d.anchorSellCount ?? null,
          };
        });
        res.json({ success: true, data: rows, count: rows.length });
      } catch (error) {
        this.logger.error('WebServer', '获取反作弊检测结果失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, data: [] });
      }
    });

    // 获取拒绝信号统计
    this.app.get('/api/experiment/:id/rejection-stats', async (req, res) => {
      try {
        const stats = await this.dataService.getRejectionStats(req.params.id);
        res.json({
          success: true,
          data: stats
        });
      } catch (error) {
        this.logger.error('WebServer', '获取拒绝统计失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取交易记录
    this.app.get('/api/experiment/:id/trades', async (req, res) => {
      try {
        const options = {
          success: req.query.success,
          direction: req.query.direction,
          tokenAddress: req.query.tokenAddress,
          limit: parseInt(req.query.limit) || 100,
          offset: parseInt(req.query.offset) || 0
        };

        const data = await this.dataService.getFormattedTrades(req.params.id, options);
        res.json(data);
      } catch (error) {
        this.logger.error('WebServer', '获取交易记录失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // GMGN 钱包画像批量查询（信号页图表气泡 hover tooltip，2026-11-26 用户需求
    // 「鼠标放到图表交易圆圈上展示 GMGN 画像」）：wallets=addr1,addr2,…（≤100）
    // → gmgn_wallet_profiles 画像 map。service key（anon RLS 静默空——红线 3）。
    // 零画像钱包缺键=前端显示「无画像」。
    this.app.get('/api/gmgn-wallet-profiles', async (req, res) => {
      try {
        const { wallets } = req.query;
        const list = String(wallets || '').split(',')
          .map((w) => String(w).trim().toLowerCase())
          .filter((w) => /^0x[0-9a-f]{40}$/.test(w));
        if (!list.length) return res.status(400).json({ success: false, error: 'wallets 参数缺失或非法' });
        if (list.length > 100) return res.status(400).json({ success: false, error: '单次最多 100 个钱包' });
        const { dbManager } = require('../src/services/dbManager');
        const client = dbManager.getClient();
        const { data, error } = await client.from('gmgn_wallet_profiles')
          .select('address, tags, created_at_sec, stats_period, buy_count, sell_count, token_num, realized_profit, winrate')
          .in('address', list);
        if (error) throw new Error('画像查询失败: ' + error.message);
        const profiles = {};
        for (const p of data || []) profiles[String(p.address).toLowerCase()] = p;
        res.json({ success: true, data: profiles });
      } catch (error) {
        this.logger.error('WebServer', 'GMGN 钱包画像批量查询失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取运行时指标
    this.app.get('/api/experiment/:id/metrics', async (req, res) => {
      try {
        const options = {
          metricName: req.query.metricName,
          limit: parseInt(req.query.limit) || 100,
          offset: parseInt(req.query.offset) || 0
        };

        const metrics = await this.dataService.getRuntimeMetrics(req.params.id, options);
        res.json({
          success: true,
          data: metrics,
          count: metrics.length
        });
      } catch (error) {
        this.logger.error('WebServer', '获取运行时指标失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取实验统计
    this.app.get('/api/experiment/:id/stats', async (req, res) => {
      try {
        const stats = await this.dataService.getExperimentStats(req.params.id);
        res.json({
          success: true,
          data: stats
        });
      } catch (error) {
        this.logger.error('WebServer', '获取实验统计失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取投资组合数据
    this.app.get('/api/experiment/:id/portfolio', async (req, res) => {
      try {
        const options = {
          limit: parseInt(req.query.limit) || 1000
        };

        const result = await this.dataService.getPortfolioSnapshots(req.params.id, options);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '获取投资组合数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, snapshots: [] });
      }
    });

    // ============ API路由：实验时序数据 ============

    // ============ API路由：代币管理 ============

    // 获取实验代币列表（包含信号标记）
    // 从 experiment_tokens 表获取所有代币，同时关联 strategy_signals 表标记哪些代币有交易信号
    this.app.get('/api/experiment/:id/tokens-with-signals', async (req, res) => {
      try {
        const result = await this.dataService.getTokensWithSignals(req.params.id);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '获取代币列表（含信号）失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, data: [] });
      }
    });

    // 获取实验代币列表
    this.app.get('/api/experiment/:id/tokens', async (req, res) => {
      try {
        const options = {
          status: req.query.status,
          limit: parseInt(req.query.limit) || 100,
          offset: parseInt(req.query.offset) || 0,
          // 轻列模式：只取 token-returns 页消费的小字段，不拉 raw_api_data 等大列
          light: req.query.view === 'light'
        };

        const result = await this.dataService.getFormattedTokens(req.params.id, options);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '获取代币列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, tokens: [] });
      }
    });

    // 按地址批量查询代币元数据（platform, data_source 等）
    this.app.post('/api/experiment/:id/tokens/metadata', async (req, res) => {
      try {
        const { addresses } = req.body;
        if (!Array.isArray(addresses) || addresses.length === 0) {
          return res.json({ success: true, data: [] });
        }
        const result = await this.dataService.getTokenMetadataByAddresses(req.params.id, addresses);
        res.json({ success: true, data: result });
      } catch (error) {
        this.logger.error('WebServer', '批量查询代币元数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, data: [] });
      }
    });

    // 获取实验代币统计
    this.app.get('/api/experiment/:id/tokens/stats', async (req, res) => {
      try {
        const stats = await this.dataService.getTokenStats(req.params.id);
        res.json({
          success: true,
          data: stats
        });
      } catch (error) {
        this.logger.error('WebServer', '获取代币统计失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取实验叙事分析数据
    this.app.get('/api/experiment/:id/narrative', async (req, res) => {
      try {
        const result = await this.dataService.getExperimentNarratives(req.params.id);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '获取实验叙事数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, data: [], count: 0 });
      }
    });

    // 按地址子集取叙事数据（token-returns 页只取有交易的代币——实验级全量拉取
    // 在万级 token 回测源实验上要数百个串行往返，2026-10-09 实测 474s）
    this.app.post('/api/experiment/:id/narrative', async (req, res) => {
      try {
        const addresses = Array.isArray(req.body?.addresses) ? req.body.addresses : null;
        const result = await this.dataService.getExperimentNarratives(req.params.id, { addresses });
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '获取实验叙事数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, data: [], count: 0 });
      }
    });

    // 刷新实验代币的实时价格
    this.app.post('/api/experiment/:id/tokens/refresh-prices', async (req, res) => {
      try {
        const result = await this.priceRefreshService.refreshTokenPrices(req.params.id);

        if (result.success) {
          res.json({
            success: true,
            updated: result.updated,
            failed: result.failed,
            duration: result.duration,
            message: result.message
          });
        } else {
          res.status(500).json({
            success: false,
            error: result.error || '价格刷新失败'
          });
        }
      } catch (error) {
        this.logger.error('WebServer', '刷新价格失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取单个代币详情
    this.app.get('/api/experiment/:id/tokens/:address', async (req, res) => {
      try {
        const token = await this.dataService.getToken(req.params.id, req.params.address);
        if (!token) {
          return res.status(404).json({ success: false, error: '代币不存在' });
        }
        res.json({
          success: true,
          data: token
        });
      } catch (error) {
        this.logger.error('WebServer', '获取代币详情失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 更新代币状态
    this.app.put('/api/experiment/:id/tokens/:address', async (req, res) => {
      try {
        const { status } = req.body;
        if (!status || !['monitoring', 'bought', 'exited'].includes(status)) {
          return res.status(400).json({ success: false, error: '无效的状态' });
        }

        const success = await this.dataService.updateTokenStatus(req.params.id, req.params.address, status);
        if (success) {
          res.json({ success: true });
        } else {
          res.status(500).json({ success: false, error: '更新失败' });
        }
      } catch (error) {
        this.logger.error('WebServer', '更新代币状态失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ 代币人工标注 API ============

    // 保存/更新代币标注
    this.app.post('/api/experiment/:experimentId/tokens/:address/judge', async (req, res) => {
      try {
        const { experimentId, address } = req.params;
        const { category, note } = req.body;

        // 验证 category
        const validCategories = ['fake_pump', 'no_user', 'low_quality', 'mid_quality', 'high_quality'];
        if (!category || !validCategories.includes(category)) {
          return res.status(400).json({ success: false, error: '无效的类别' });
        }

        const judgeData = {
          category,
          note: note || null,
          judge_at: new Date().toISOString()
        };

        const { error } = await this.dataService.supabase
          .from('experiment_tokens')
          .update({ human_judges: judgeData })
          .eq('experiment_id', experimentId)
          .eq('token_address', address);

        if (error) throw error;

        res.json({
          success: true,
          data: {
            token_address: address,
            human_judges: judgeData
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '保存代币标注失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 删除代币标注
    this.app.delete('/api/experiment/:experimentId/tokens/:address/judge', async (req, res) => {
      try {
        const { experimentId, address } = req.params;

        const { error } = await this.dataService.supabase
          .from('experiment_tokens')
          .update({ human_judges: null })
          .eq('experiment_id', experimentId)
          .eq('token_address', address);

        if (error) throw error;

        res.json({
          success: true,
          message: '标注已删除'
        });
      } catch (error) {
        this.logger.error('WebServer', '删除代币标注失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取单个代币标注
    this.app.get('/api/experiment/:experimentId/tokens/:address/judge', async (req, res) => {
      try {
        const { experimentId, address } = req.params;

        const { data, error } = await this.dataService.supabase
          .from('experiment_tokens')
          .select('human_judges')
          .eq('experiment_id', experimentId)
          .eq('token_address', address)
          .single();

        if (error) {
          if (error.code === 'PGRST116') {
            // 记录不存在，返回未标注
            return res.json({ success: true, data: null });
          }
          throw error;
        }

        res.json({
          success: true,
          data: data.human_judges
        });
      } catch (error) {
        this.logger.error('WebServer', '获取代币标注失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：Twitter功能 ============

    // 从代币描述提取推文
    this.app.post('/api/twitter/description/extract', async (req, res) => {
      try {
        const { description } = req.body;
        if (!description) {
          return res.status(400).json({ success: false, error: '缺少description参数' });
        }

        const tweets = this.twitterService.extractTweetsFromDescription(description);
        res.json({
          success: true,
          data: tweets
        });
      } catch (error) {
        this.logger.error('WebServer', '从描述提取推文失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 从代币描述提取推文（含详情）
    this.app.post('/api/twitter/description/extract-detail', async (req, res) => {
      try {
        const { description } = req.body;
        if (!description) {
          return res.status(400).json({ success: false, error: '缺少description参数' });
        }

        const result = await this.twitterService.extractTweetsFromDescriptionWithDetails(description);
        res.json({
          success: true,
          data: result
        });
      } catch (error) {
        this.logger.error('WebServer', '从描述提取推文详情失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 搜索代币地址的推文
    this.app.get('/api/twitter/token/:address/search', async (req, res) => {
      try {
        const { address } = req.params;
        const options = {
          minTweetCount: parseInt(req.query.minTweetCount) || 2,
          maxRetries: parseInt(req.query.maxRetries) || 3,
          timeout: parseInt(req.query.timeout) || 30000
        };

        const result = await this.twitterService.searchTokenAddress(address, options);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '搜索代币地址推文失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 提取代币的Twitter特征
    this.app.get('/api/twitter/token/:address/extract', async (req, res) => {
      try {
        const { address } = req.params;
        const options = {
          minTweetCount: parseInt(req.query.minTweetCount) || 2,
          maxRetries: parseInt(req.query.maxRetries) || 3,
          timeout: parseInt(req.query.timeout) || 30000
        };

        const result = await this.twitterService.extractTokenTwitterFeatures(address, options);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '提取代币Twitter特征失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取推文详情
    this.app.get('/api/twitter/tweet/:id', async (req, res) => {
      try {
        const { id } = req.params;
        const result = await this.twitterService.getTweetDetail(id);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '获取推文详情失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取用户信息
    this.app.get('/api/twitter/user/:handle', async (req, res) => {
      try {
        const { handle } = req.params;
        const result = await this.twitterService.getUserInfo(handle);
        res.json(result);
      } catch (error) {
        this.logger.error('WebServer', '获取用户信息失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取代币的完整Twitter信息（包含描述推文和可选的地址搜索）
    this.app.get('/api/experiment/:id/tokens/:address/twitter', async (req, res) => {
      try {
        const { id, address } = req.params;
        const { searchAddress = 'false' } = req.query;

        // 获取代币数据
        const token = await this.dataService.getToken(id, address);
        if (!token) {
          return res.status(404).json({ success: false, error: '代币不存在' });
        }

        // 获取基础Twitter信息（包含描述推文）
        const result = await this.twitterService.getTokenTwitterInfo(token);

        // 如果需要搜索地址
        if (searchAddress === 'true') {
          try {
            const addressSearchResult = await this.twitterService.extractTokenTwitterFeatures(address, { minTweetCount: 1 });
            result.addressSearchResults = addressSearchResult;
          } catch (error) {
            result.addressSearchResults = { error: error.message };
          }
        }

        res.json({
          success: true,
          data: result
        });
      } catch (error) {
        this.logger.error('WebServer', '获取代币Twitter信息失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：统计信息 ============

    // 获取系统统计
    this.app.get('/api/stats', async (req, res) => {
      try {
        const stats = await this.experimentFactory.getStats();
        res.json({
          success: true,
          data: stats
        });
      } catch (error) {
        this.logger.error('WebServer', '获取系统统计失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 清空所有实验数据
    this.app.delete('/api/experiments/clear-all', async (req, res) => {
      try {
        const experiments = await this.experimentFactory.list({ limit: 1000 });
        let cleared = 0;

        for (const exp of experiments) {
          await this.experimentFactory.delete(exp.id);
          cleared++;
        }

        res.json({
          success: true,
          message: `已清空 ${cleared} 个实验`
        });
      } catch (error) {
        this.logger.error('WebServer', '清空数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：Tick 原始数据（信号页散点图/区块K线数据源） ============

    // 查询代币的原始 ticks（block_time 升序，分页）
    // 与 tick-kline-service 同口径：price_outlier 剔除、null price_usd 剔除、
    // 按 token_address 全市场聚合（tick 表 UNIQUE(tx_hash, log_index) 全网去重）
    // BP 测试集（本地 set JSON 文件——纯文件读零 DB；set 构建在 182 跑后 scp 回本地）
    this.app.get('/api/buy-point-sets', (req, res) => {
      try {
        const bpSets = require('./web/services/BuyPointSetService');
        res.json({ success: true, data: bpSets.listSets() });
      } catch (e) {
        res.status(500).json({ success: false, error: e.message });
      }
    });

    this.app.get('/api/buy-point-set', (req, res) => {
      try {
        const { set, token } = req.query;
        if (!set) return res.status(400).json({ success: false, error: '缺少必需参数: set' });
        const bpSets = require('./web/services/BuyPointSetService');
        res.json({ success: true, data: bpSets.getSet(set, token || null) });
      } catch (e) {
        res.status(e.status || 500).json({ success: false, error: e.message });
      }
    });

    this.app.get('/api/ticks', async (req, res) => {
      try {
        const { tokenAddress, from, to, tradeType, limit, offset, withinSeconds } = req.query;

        if (!tokenAddress) {
          return res.status(400).json({ success: false, error: '缺少必需参数: tokenAddress' });
        }

        const supabase = this.dataService.supabase;

        let query = supabase
          .from('wss_price_ticks')
          .select('block_time, block_number, price_usd, price_bnb, bnb_amount, token_amount, trade_type, trader_address, sender_address, tx_hash', { count: 'exact' })
          .eq('token_address', tokenAddress)
          .eq('price_outlier', false)
          .not('price_usd', 'is', null)
          .order('block_time', { ascending: true });

        if (from) query = query.gte('block_time', from);
        if (to) query = query.lte('block_time', to);
        if (tradeType) query = query.eq('trade_type', tradeType);

        // 🔥 代币发出后 N 秒内的 ticks：以该 token 首个 tick 的 block_time 为基准加 upper bound
        // （移植自 pumpfun-wss-trader）。与主查询同口径（price_outlier=false、price_usd 非空），
        // 分页 count 自动反映窗口内总量。
        const winSec = Number(withinSeconds);
        if (Number.isFinite(winSec) && winSec > 0) {
          const { data: firstTick } = await supabase
            .from('wss_price_ticks')
            .select('block_time')
            .eq('token_address', tokenAddress)
            .eq('price_outlier', false)
            .not('price_usd', 'is', null)
            .order('block_time', { ascending: true })
            .limit(1);
          if (firstTick && firstTick[0] && firstTick[0].block_time) {
            const windowEnd = new Date(new Date(firstTick[0].block_time).getTime() + winSec * 1000).toISOString();
            query = query.lte('block_time', windowEnd);
          }
        }

        const pageLimit = Math.min(parseInt(limit) || 1000, 5000);
        const pageOffset = parseInt(offset) || 0;
        query = query.range(pageOffset, pageOffset + pageLimit - 1);

        const { data, error, count } = await query;

        if (error) throw error;

        res.json({
          success: true,
          data: data || [],
          pagination: { total: count || 0, limit: pageLimit, offset: pageOffset },
        });
      } catch (error) {
        this.logger.error('WebServer', '获取tick数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 著名钱包名单（famous-copy-wallets.json，FA famousCopyWalletCircPct 同源用户点名
    // 集合）+ GMGN 身份档案（famous-wallet-profiles.json，scripts/gmgn-kol/
    // fetch-famous-profiles.cjs 采集——twitter_username/twitter_name 等，tooltip 展示）：
    // signals 页价格图 famous 操作标记的数据源。两文件均极小，mtime 组合缓存
    // （名单/档案随案迭代更新，重启不必）；roster 读取失败=空名单（前端零标记
    // fail-open）；profiles 缺失=只回名单（tooltip 回落地址缩写）
    this.app.get('/api/rosters/famous-wallets', (req, res) => {
      try {
        const rosterPath = path.resolve(__dirname, '..', 'config', 'rosters', 'famous-copy-wallets.json');
        const profilesPath = path.resolve(__dirname, '..', 'config', 'rosters', 'famous-wallet-profiles.json');
        const rosterStat = fs.statSync(rosterPath);
        const profilesStat = fs.existsSync(profilesPath) ? fs.statSync(profilesPath) : null;
        const cacheKey = `${rosterStat.mtimeMs}|${profilesStat ? profilesStat.mtimeMs : 'none'}`;
        if (!this._famousRosterCache || this._famousRosterCache.cacheKey !== cacheKey) {
          const parsed = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
          const wallets = Array.isArray(parsed.wallets)
            ? parsed.wallets.map((w) => String(w).toLowerCase()) : [];
          let profiles = {};
          if (profilesStat) {
            const parsedProfiles = JSON.parse(fs.readFileSync(profilesPath, 'utf8'));
            if (parsedProfiles && typeof parsedProfiles.profiles === 'object' && parsedProfiles.profiles) {
              profiles = parsedProfiles.profiles;
            }
          }
          // T320（2026-12-15）：名单文件的 behavior（钱包 → 行为分组 id）与 behaviorTaxonomy（分组定义）
          // 一并返回——signals 页 famous 标记 / 外部工具可按分组展示；旧版名单没有这两段 = 空对象
          this._famousRosterCache = {
            cacheKey,
            version: parsed.version || null,
            wallets,
            behavior: parsed.behavior && typeof parsed.behavior === 'object' && !Array.isArray(parsed.behavior) ? parsed.behavior : {},
            behaviorTaxonomy: parsed.behaviorTaxonomy && typeof parsed.behaviorTaxonomy === 'object' && !Array.isArray(parsed.behaviorTaxonomy) ? parsed.behaviorTaxonomy : {},
            profiles,
          };
        }
        const { cacheKey: _ck, ...rosterPayload } = this._famousRosterCache;
        res.json({ success: true, data: rosterPayload });
      } catch (error) {
        this.logger.error('WebServer', '读取 famous 名单失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 🧠 聪明钱钱包名单（config/rosters/smartmoney-accum.json——GMGN /v1/user/smartmoney
    // 流快照 union 累积，scripts/gmgn-kol/tmp-smartmoney-accumulate.cjs 182 持续采集；
    // 2026-12-03 起随其他 roster 进 git）：signals 页价格图聪明钱操作标记的数据源（famous 同款机制）。
    // sources.kol 为对照流计数进 meta 不进名单（KOL 载体=famous roster，防止双语义）；
    // 文件缺席=空名单 200（研究工件非必配，前端零标记 fail-open）；mtime 缓存
    // （累积器重跑/换文件重启不必）。
    this.app.get('/api/rosters/smart-money-wallets', (req, res) => {
      try {
        const dataPath = path.resolve(__dirname, '..', 'config', 'rosters', 'smartmoney-accum.json');
        if (!fs.existsSync(dataPath)) {
          return res.json({ success: true, data: { wallets: [], profiles: {}, meta: { reason: 'file_missing' } } });
        }
        const stat = fs.statSync(dataPath);
        if (!this._smartMoneyCache || this._smartMoneyCache.cacheKey !== stat.mtimeMs) {
          const parsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
          const sources = (parsed && parsed.sources && typeof parsed.sources === 'object') ? parsed.sources : {};
          const smartSrc = (sources.smartmoney && typeof sources.smartmoney === 'object') ? sources.smartmoney : {};
          const kolSrc = (sources.kol && typeof sources.kol === 'object') ? sources.kol : {};
          const wallets = [];
          const profiles = {};
          for (const [addr, info] of Object.entries(smartSrc)) {
            const w = String(addr).toLowerCase();
            wallets.push(w);
            profiles[w] = {
              twitterUsername: (info && info.twitter) || null,
              name: (info && info.name) || null,
              tags: (info && Array.isArray(info.tags)) ? info.tags : [],
              hits: Number(info && info.hits) || 0,
              usd: Number(info && info.usd) || 0,
              lastSeen: (info && info.lastSeen) || null,
            };
          }
          this._smartMoneyCache = {
            cacheKey: stat.mtimeMs,
            wallets,
            profiles,
            meta: {
              snapshots: Number(parsed && parsed.snapshots) || 0,
              startedAt: (parsed && parsed.startedAt) || null,
              smartmoney: Object.keys(smartSrc).length,
              kol: Object.keys(kolSrc).length, // 对照流计数（不进名单）
            },
          };
        }
        const { cacheKey: _smk, ...smartPayload } = this._smartMoneyCache;
        res.json({ success: true, data: smartPayload });
      } catch (error) {
        this.logger.error('WebServer', '读取聪明钱名单失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ⚙️ 机器钱包名单（T198/FP30 arbBot 集同源）：gmgn_wallet_profiles tags ∩
    // {arbitrager, sandwich_bot, wash_trader}（BuyPointCheckService._loadArbBotWallets
    // 同一口径——signals 页价格图机器成交标记）。数据源=Supabase 全局表（RLS 红线：
    // 走 dataService.supabase service key）；进程缓存 10min TTL（画像库离线增量回填，
    // 无需跟随紧时效；查询失败 fail-open 空名单=图上零标记不阻塞）。
    this.app.get('/api/rosters/arb-bot-wallets', async (req, res) => {
      try {
        const ARB_BOT_TAGS = new Set(['arbitrager', 'sandwich_bot', 'wash_trader']);
        const TTL_MS = 10 * 60 * 1000;
        const cached = this._arbBotRosterCache;
        if (cached && Date.now() - cached.loadedAt < TTL_MS) {
          return res.json({ success: true, data: cached.payload });
        }
        const supabase = this.dataService.supabase; // dbManager service key（RLS 红线）
        const wallets = [];
        const profiles = {};
        let after = null;
        for (;;) {
          let q = supabase.from('gmgn_wallet_profiles')
            .select('address,tags,buy_count,sell_count,token_num,winrate,realized_profit')
            .order('address').limit(1000);
          if (after) q = q.gt('address', after);
          const { data, error } = await q;
          if (error) throw new Error(error.message);
          if (!data || !data.length) break;
          for (const r of data) {
            if (!Array.isArray(r.tags) || !r.tags.some((t) => ARB_BOT_TAGS.has(t))) continue;
            const w = String(r.address || '').toLowerCase();
            if (!w) continue;
            wallets.push(w);
            profiles[w] = {
              tags: r.tags.filter((t) => ARB_BOT_TAGS.has(t)),
              buyCount: Number(r.buy_count) || 0,
              sellCount: Number(r.sell_count) || 0,
              tokenNum: Number(r.token_num) || 0,
              winrate: Number.isFinite(Number(r.winrate)) ? Number(r.winrate) : null,
              realizedProfitUsd: Number.isFinite(Number(r.realized_profit)) ? Number(r.realized_profit) : null,
            };
          }
          after = data[data.length - 1].address;
          if (data.length < 1000) break;
        }
        const payload = {
          wallets,
          profiles,
          meta: { source: 'gmgn_wallet_profiles', tags: [...ARB_BOT_TAGS] },
        };
        this._arbBotRosterCache = { loadedAt: Date.now(), payload };
        this.logger.info('WebServer', `arbBot 机器名单加载: ${wallets.length} 址（signals 图标记）`);
        res.json({ success: true, data: payload });
      } catch (error) {
        this.logger.error('WebServer', '读取机器钱包名单失败:', { details: error });
        // fail-open 空名单：图上零标记，不阻塞页面
        res.json({ success: true, data: { wallets: [], profiles: {}, meta: { reason: 'load_failed' } } });
      }
    });

    // 按地址批查代币分类/最高涨幅（token_profiles 全局表）。消费方=signal-stats 页
    // 涨幅补全：tokens 接口 discovered_at desc 10000 行截断 + narrative 兜底只覆盖
    // 有 token_narrative 行的票——万级 token 回测实验的早窗信号票两条链都 miss，
    // 最高涨幅列 null 排序沉底（2026-11-21 铁匠 0x39ed…7777 实测 +1050.7% 沉底）。
    // 信号票全集千级远小于实验全集，POST 地址批查而非取全量代币数据。
    this.app.post('/api/tokens/profiles', async (req, res) => {
      try {
        const raw = Array.isArray(req.body?.addresses) ? req.body.addresses : [];
        const addresses = [...new Set(raw.filter(a => typeof a === 'string' && a))]
          .map(a => a.trim()).filter(Boolean).slice(0, 2000); // 护栏：单次 ≤2000，超出由调用方分批
        if (!addresses.length) {
          return res.json({ success: true, data: {}, count: 0 });
        }
        const profileMap = await this.dataService.getTokenProfilesByAddresses(addresses);
        const data = {};
        for (const [addr, p] of profileMap) {
          data[addr] = {
            max_change_percent: p.max_change_percent ?? null,
            category: p.category ?? null,
          };
        }
        res.json({ success: true, data, count: Object.keys(data).length });
      } catch (error) {
        this.logger.error('WebServer', '批量查询代币分类失败:', { details: error });
        res.status(500).json({ success: false, error: error.message, data: {} });
      }
    });

    // Holder 走势图数据（2026-10-15 ticks 化重建）：单 token 全量 ticks 重放 holderCount
    // 时序，口径与 FA _applyWalletAggregation bit 一致（五要素见 holder-series.js 头注）。
    // 全局口径不挂实验（holderCount 是 token 全局属性，虚拟/回测实验同图同值）；
    // 不复用 /api/ticks（其 price_outlier/price_usd 过滤是价格图口径，holder 重放须含全行）。
    this.app.get('/api/tokens/holder-series', async (req, res) => {
      try {
        const { tokenAddress } = req.query;
        if (!tokenAddress) {
          return res.status(400).json({ success: false, error: '缺少必需参数: tokenAddress' });
        }

        const supabase = this.dataService.supabase; // dbManager service key（RLS 红线）

        const PAGE = 5000;
        const MAX_ROWS = 500000; // 行数护栏 fail-loud：静默截断会画失真曲线
        const rows = [];
        let offset = 0;
        while (true) {
          // offset 按实际返回推进 + count total 终止：单页可能被托管层截到 < PAGE，
          // 按 page.length < PAGE 提前退出会漏页（signals 页加载全量同款坑）
          const { data, error, count } = await supabase
            .from('wss_price_ticks')
            .select('block_time, block_number, log_index, trade_type, token_amount, bnb_amount, sender_address, trader_address', { count: 'exact' })
            .eq('token_address', tokenAddress)
            .order('block_time', { ascending: true })
            .range(offset, offset + PAGE - 1);
          if (error) throw error;

          const page = data || [];
          rows.push(...page);
          offset += page.length;
          const total = Number.isFinite(count) ? count : null;
          if (!page.length || (total !== null && rows.length >= total)) break;
          if (rows.length > MAX_ROWS) {
            return res.status(400).json({
              success: false,
              error: `token ticks 行数超护栏 ${MAX_ROWS}（已拉 ${rows.length}），拒绝重建`,
            });
          }
        }

        const series = buildHolderSeries(rows);
        this.logger.info('WebServer', `holder-series 重建: ${tokenAddress} rows=${series.totalRows} points=${series.points.length} holders=${series.holders}`);
        res.json({
          success: true,
          data: series.points,
          meta: { totalRows: series.totalRows, holders: series.holders },
        });
      } catch (error) {
        this.logger.error('WebServer', 'holder-series 重建失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 价格线序列（2026-10-15 ticks 化重建）：trades 页时序价格线图数据源，
    // 价格图口径（price_outlier=false + price_usd 非空，与 /api/ticks 同），
    // 全局按 token 不挂实验 + 服务端降采样（瘦传输：≤2000 点而非全量行）。
    this.app.get('/api/tokens/price-series', async (req, res) => {
      try {
        const { tokenAddress } = req.query;
        if (!tokenAddress) {
          return res.status(400).json({ success: false, error: '缺少必需参数: tokenAddress' });
        }

        const supabase = this.dataService.supabase; // dbManager service key（RLS 红线）

        const PAGE = 5000;
        const MAX_ROWS = 500000; // 行数护栏 fail-loud：静默截断会画失真曲线
        const rows = [];
        let offset = 0;
        while (true) {
          // offset 按实际返回推进 + count total 终止（分页坑同 holder-series 端点头注）
          const { data, error, count } = await supabase
            .from('wss_price_ticks')
            .select('block_time, price_usd', { count: 'exact' })
            .eq('token_address', tokenAddress)
            .eq('price_outlier', false)
            .not('price_usd', 'is', null)
            .order('block_time', { ascending: true })
            .range(offset, offset + PAGE - 1);
          if (error) throw error;

          const page = data || [];
          rows.push(...page);
          offset += page.length;
          const total = Number.isFinite(count) ? count : null;
          if (!page.length || (total !== null && rows.length >= total)) break;
          if (rows.length > MAX_ROWS) {
            return res.status(400).json({
              success: false,
              error: `token ticks 行数超护栏 ${MAX_ROWS}（已拉 ${rows.length}），拒绝重建`,
            });
          }
        }

        const series = buildPriceSeries(rows);
        this.logger.info('WebServer', `price-series 重建: ${tokenAddress} rows=${series.totalRows} points=${series.points.length}`);
        res.json({
          success: true,
          data: series.points,
          meta: { totalRows: series.totalRows },
        });
      } catch (error) {
        this.logger.error('WebServer', 'price-series 重建失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 代币基本信息（ticks 浏览页用，全局口径不挂实验）：experiment_tokens 按地址
    // 取最近一条（同地址可能被多个实验发现），轻量列，不带 raw_api_data
    this.app.get('/api/token-ticks/info', async (req, res) => {
      try {
        const { token } = req.query;
        if (!token) {
          return res.status(400).json({ success: false, error: '缺少必需参数: token' });
        }

        const supabase = this.dataService.supabase;
        const { data, error } = await supabase
          .from('experiment_tokens')
          .select('token_address, token_symbol, creator_address, platform, blockchain, discovered_at, experiment_id')
          .eq('token_address', token)
          .order('discovered_at', { ascending: false })
          .limit(1);

        if (error) throw error;

        res.json({ success: true, data: data && data.length ? data[0] : null });
      } catch (error) {
        this.logger.error('WebServer', '获取代币信息失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ 交易者（钱包）详情 API：移植自 pumpfun-wss-trader，BSC/BNB 口径适配 ============

    // 查询单个钱包（按地址精确匹配，trader 详情页画像 meta 展示）
    // richer-js wallets 列：address/name/category/chain（无母版 nickname/source/tags 等列）
    this.app.get('/api/wallets/:address', async (req, res) => {
      try {
        const supabase = this.dataService.supabase;
        const { data, error } = await supabase
          .from('wallets')
          .select('address, name, category, chain')
          .eq('address', req.params.address)
          .limit(1);
        if (error) throw error;
        res.json({ success: true, data: (data && data[0]) || null });
      } catch (error) {
        this.logger.error('WebServer', '查询钱包失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 按需分析单个钱包的全局 as-off 画像（trader 详情页自动触发）：
    // TPA._fetchAndBuildProfile 离线 profile 命中则增量合并，否则实时 14d 窗口算
    this.app.post('/api/trader/:address/analyze-position', async (req, res) => {
      try {
        const { PositionAnalysisService } = require('./web/services/PositionAnalysisService');
        const svc = new PositionAnalysisService();
        const result = await svc.analyzeWallet(req.params.address);
        if (!result.success) return res.status(500).json(result);
        res.json(result);
      } catch (e) {
        res.status(500).json({ success: false, error: e.message });
      }
    });

    // 交易者全局交易记录（跨所有实验/代币，wss_price_ticks 按 trader_address）
    this.app.get('/api/trader/:address/trades', async (req, res) => {
      try {
        const address = req.params.address;
        const supabase = this.dataService.supabase;

        // 循环分页拉取该 trader 的全部 ticks（PostgREST 单次 cap 1000）
        const PAGE = 1000;
        const MAX_ROWS = 10000; // 上限保护，防机器人超大 trader
        const all = [];
        let offset = 0;
        let truncated = false;
        while (true) {
          if (all.length >= MAX_ROWS) { truncated = true; break; }
          const { data, error } = await supabase
            .from('wss_price_ticks')
            .select('block_time, token_address, trade_type, bnb_amount, price_usd, experiment_id, tx_hash, platform')
            .eq('trader_address', address)
            .eq('price_outlier', false)
            .order('block_time', { ascending: false })
            .range(offset, offset + PAGE - 1);
          if (error) {
            return res.status(500).json({ success: false, error: error.message });
          }
          if (!data || data.length === 0) break;
          all.push(...data);
          if (data.length < PAGE) break; // 最后一页
          offset += PAGE;
        }
        const trades = all.slice(0, MAX_ROWS);

        // 批量查代币 symbol + platform（experiment_tokens 同地址多实验取最近 discovered_at 的非空值；
        // in() 走 GET URL，batch 过大会超网关 URL 长度限制，分批并行拉取）
        const tokenSet = [...new Set(trades.map(t => t.token_address).filter(Boolean))];
        const tokenSymbols = {};
        const tokenPlatforms = {};
        const SYMBOL_BATCH = 200;
        const symbolBatches = [];
        for (let i = 0; i < tokenSet.length; i += SYMBOL_BATCH) {
          symbolBatches.push(tokenSet.slice(i, i + SYMBOL_BATCH));
        }
        const symbolResults = await Promise.all(symbolBatches.map(async (batch, idx) => {
          const { data: tk, error: symErr } = await supabase
            .from('experiment_tokens')
            .select('token_address, token_symbol, platform, discovered_at')
            .in('token_address', batch)
            .order('discovered_at', { ascending: false });
          if (symErr) {
            this.logger.warn('WebServer', '交易者 symbol 批量查询失败', { batchIdx: idx, details: symErr.message });
          }
          return tk || [];
        }));
        for (const tk of symbolResults) {
          for (const row of tk) {
            if (row.token_symbol && !tokenSymbols[row.token_address]) {
              tokenSymbols[row.token_address] = row.token_symbol;
            }
            if (row.platform && !tokenPlatforms[row.token_address]) {
              tokenPlatforms[row.token_address] = row.platform;
            }
          }
        }

        // 代币分类（token_profiles 全局表，离线/OPB 崩盘后定性）：交易记录代币列 badge 展示。
        // 复用 PositionAnalysisService.getTokenProfileByAddresses（service key + 200 分批，
        // 查询失败降级空 map 不阻断主列表——对齐 pumpfun 母版 tokenClassifications 字段）
        const { PositionAnalysisService } = require('./web/services/PositionAnalysisService');
        const tokenClassifications = await new PositionAnalysisService()
          .getTokenProfileByAddresses(tokenSet);

        // 实验 name + 模式（virtual/backtest/live）：交易记录列 + 实验分布面板展示用
        const experimentInfo = {};
        const expIds = [...new Set(trades.map(t => t.experiment_id).filter(Boolean))];
        for (let i = 0; i < expIds.length; i += 200) { // in() 分批 200，防 URL 超长
          const { data: exps } = await supabase.from('experiments')
            .select('id, experiment_name, trading_mode').in('id', expIds.slice(i, i + 200));
          for (const e of (exps || [])) experimentInfo[e.id] = { name: e.experiment_name, mode: e.trading_mode };
        }

        res.json({
          success: true,
          traderAddress: address,
          total: trades.length,
          truncated,
          tokenSymbols,
          tokenPlatforms,
          tokenClassifications,
          experimentInfo,
          data: trades,
        });
      } catch (error) {
        this.logger.error('WebServer', '获取交易者交易记录失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ API路由：K线数据 ============

    // 获取K线数据（用于信号/交易页面图表显示）
    this.app.get('/api/experiment/:id/kline', async (req, res) => {
      try {
        const { tokenId, source = 'signals' } = req.query;

        // 加载实验信息
        const experiment = await this.experimentFactory.load(req.params.id);
        if (!experiment) {
          return res.status(404).json({ success: false, error: '实验不存在' });
        }

        // 确定要查询的代币地址
        let targetTokenAddress = null;
        let targetTokenSymbol = null;

        if (tokenId) {
          // 使用指定的代币
          targetTokenAddress = tokenId;
          // 从代币表获取符号
          const tokenData = await this.dataService.getToken(req.params.id, tokenId);
          targetTokenSymbol = tokenData?.token_symbol || 'Unknown';
        } else {
          // 获取实验的第一个代币（优先选择已买入的）
          const tokens = await this.dataService.getTokens(req.params.id, {
            sortBy: 'discovered_at',
            sortOrder: 'asc',
            limit: 1
          });

          if (!tokens || tokens.length === 0) {
            return res.json({
              success: true,
              kline_data: [],
              signals: [],
              trades_on_chart: [],
              interval_minutes: 1,
              token: { symbol: 'N/A', address: null },
              time_range: { start_date: '-', end_date: '-' }
            });
          }

          targetTokenAddress = tokens[0].token_address;
          targetTokenSymbol = tokens[0].token_symbol;
        }

        // 构建 tokenId 格式：{address}-{chain}
        const blockchain = experiment.blockchain || 'bsc';

        // tick 源 K线（Phase 6：wss_price_ticks 聚合，去 AVE）
        const TickKlineService = require('./web/services/tick-kline-service');
        const tickKlineService = new TickKlineService(console);

        // 确定时间范围：显式 query 参数（信号前后窗口，token 详情模式）>
        // 回测实验的回放窗口（tick block_time 是历史时间，与实验运行时刻错位，
        // 用 startedAt 查恒为空）> 实验运行时间范围
        let experimentStartTime;
        let experimentEndTime;
        if (req.query.startTime && req.query.endTime) {
          experimentStartTime = Number(req.query.startTime);
          experimentEndTime = Number(req.query.endTime);
        } else if (experiment.tradingMode === 'backtest' && experiment.config?.backtest?.startTime) {
          experimentStartTime = new Date(experiment.config.backtest.startTime).getTime();
          experimentEndTime = experiment.config.backtest.endTime
            ? new Date(experiment.config.backtest.endTime).getTime()
            : Date.now();
        } else {
          experimentStartTime = new Date(experiment.startedAt || experiment.createdAt).getTime();
          experimentEndTime = experiment.stoppedAt
            ? new Date(experiment.stoppedAt).getTime()
            : Date.now();
        }

        // 获取实验时间范围内的 1 分钟 K线（按代币全市场聚合 tick）
        const klineData = await tickKlineService.getKline(this.dataService.supabase, {
            tokenAddress: targetTokenAddress,
            startTimeMs: experimentStartTime,
            endTimeMs: experimentEndTime,
            intervalMinutes: 1
        });

        // 获取信号数据（用于图表标记）
        let signalsForChart = [];
        if (source === 'signals') {
          const signals = await this.dataService.getSignals(req.params.id, { limit: 100 });
          signalsForChart = signals.map(s => s.toJSON());
        }

        // 计算时间范围（使用实验的实际时间范围）
        const timeRange = {
          start_date: new Date(experimentStartTime).toISOString().split('T')[0],
          end_date: new Date(experimentEndTime).toISOString().split('T')[0],
          start_timestamp: Math.floor(experimentStartTime / 1000),
          end_timestamp: Math.floor(experimentEndTime / 1000)
        };

        // 如果没有K线数据，时间范围仍然显示实验的时间范围
        if (klineData.length > 0) {
          timeRange.data_start_date = new Date(klineData[0].timestamp * 1000).toISOString().split('T')[0];
          timeRange.data_end_date = new Date(klineData[klineData.length - 1].timestamp * 1000).toISOString().split('T')[0];
        }

        res.json({
          success: true,
          kline_data: klineData,
          signals: signalsForChart,
          trades_on_chart: [], // fourmeme暂不使用交易标记
          interval_minutes: 1,
          token: {
            symbol: targetTokenSymbol,
            address: targetTokenAddress,
            blockchain: blockchain
          },
          time_range: timeRange
        });

      } catch (error) {
        this.logger.error('WebServer', '获取K线数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ 平台标签代币 API ============

    // 获取平台标签代币列表
    this.app.get('/api/platform/tokens', async (req, res) => {
      try {
        const { AveTokenAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { tag, chain = 'bsc', limit = 100, orderby = 'created_at' } = req.query;

        if (!tag) {
          return res.status(400).json({
            success: false,
            error: 'tag 参数是必需的'
          });
        }

        const apiKey = process.env.AVE_API_KEY;
        if (!apiKey) {
          return res.status(500).json({
            success: false,
            error: 'AVE_API_KEY 未配置'
          });
        }

        const aveApi = new AveTokenAPI(
          config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey
        );

        const tokens = await aveApi.getPlatformTokens(tag, chain, parseInt(limit), orderby);

        res.json({
          success: true,
          tokens: tokens,
          count: tokens?.length || 0,
          requestParams: { tag, chain, limit, orderby }
        });
      } catch (error) {
        this.logger.error('WebServer', '获取平台标签代币失败:', { details: error });
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // ============ AVE 交易API测试端点 ============

    // 获取交换交易记录
    this.app.post('/api/ave-tx/swap', async (req, res) => {
      try {
        const { AveTxAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, pairId, limit = 10, sort = 'asc', fromTime = null, toTime = null } = req.body;

        const aveApi = new AveTxAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const transactions = await aveApi.getSwapTransactions(pairId, limit, fromTime, toTime, sort);

        res.json({
          success: true,
          data: {
            count: transactions.length,
            transactions: transactions
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '获取交换交易记录失败:', { details: error });
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // 获取流动性变化记录
    this.app.post('/api/ave-tx/liquidity', async (req, res) => {
      try {
        const { AveTxAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, pairId, limit = 10, type = 'all' } = req.body;

        const aveApi = new AveTxAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const transactions = await aveApi.getLiquidityTransactions(pairId, limit, null, null, 'asc', type);

        res.json({
          success: true,
          data: {
            count: transactions.length,
            transactions: transactions
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '获取流动性变化记录失败:', { details: error });
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // 获取地址交易记录
    this.app.post('/api/ave-tx/address', async (req, res) => {
      try {
        const { AveTxAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, walletAddress, chain, tokenAddress, pageSize = 50 } = req.body;

        const aveApi = new AveTxAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const result = await aveApi.getAddressTransactions(walletAddress, chain, tokenAddress, null, null, pageSize);

        res.json({
          success: true,
          data: {
            count: result.transactions.length,
            hasMore: result.has_more,
            nextCursor: result.next_cursor,
            transactions: result.transactions
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '获取地址交易记录失败:', { details: error });
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // 搜索代币 (searchTokens)
    this.app.post('/api/ave-token/search', async (req, res) => {
      try {
        const { AveTokenAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, keyword, chain = null, limit = 50, orderby = null } = req.body;

        if (!keyword) {
          return res.status(400).json({
            success: false,
            error: '搜索关键词不能为空'
          });
        }

        const finalApiKey = apiKey || process.env.AVE_API_KEY;
        const finalBaseURL = baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com';

        const tokenAPI = new AveTokenAPI(finalBaseURL, 30000, finalApiKey);

        const tokens = await tokenAPI.searchTokens(keyword, chain, limit, orderby);

        res.json({
          success: true,
          data: {
            keyword,
            chain,
            count: tokens.length,
            tokens
          }
        });
      } catch (error) {
        this.logger.error('WebServer', '搜索代币失败:', { details: error });
        res.status(500).json({
          success: false,
          error: error.message
        });
      }
    });

    // ============ AVE Token API 测试端点 ============

    // 获取平台代币列表
    this.app.post('/api/ave-token/platform', async (req, res) => {
      try {
        const { AveTokenAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, tag, chain = 'bsc', limit = 100, orderby = 'created_at' } = req.body;

        const tokenAPI = new AveTokenAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const tokens = await tokenAPI.getPlatformTokens(tag, chain, limit, orderby);

        res.json({ success: true, data: { tag, chain, count: tokens.length, tokens } });
      } catch (error) {
        this.logger.error('WebServer', '获取平台代币列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取代币详情
    this.app.post('/api/ave-token/detail', async (req, res) => {
      try {
        const { AveTokenAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, tokenId } = req.body;

        if (!tokenId) {
          return res.status(400).json({ success: false, error: 'tokenId不能为空' });
        }

        const tokenAPI = new AveTokenAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const detail = await tokenAPI.getTokenDetail(tokenId);

        res.json({ success: true, data: detail });
      } catch (error) {
        this.logger.error('WebServer', '获取代币详情失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 批量获取代币价格
    this.app.post('/api/ave-token/prices', async (req, res) => {
      try {
        const { AveTokenAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, tokenIds, tvlMin = 1000, tx24hVolumeMin = 0 } = req.body;

        if (!tokenIds || !Array.isArray(tokenIds) || tokenIds.length === 0) {
          return res.status(400).json({ success: false, error: 'tokenIds必须是非空数组' });
        }

        const tokenAPI = new AveTokenAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const prices = await tokenAPI.getTokenPrices(tokenIds, tvlMin, tx24hVolumeMin);

        res.json({ success: true, data: { count: Object.keys(prices).length, prices } });
      } catch (error) {
        this.logger.error('WebServer', '批量获取代币价格失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取TOP100持有者
    this.app.post('/api/ave-token/top-holders', async (req, res) => {
      try {
        const { AveTokenAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, tokenId, limit = 100 } = req.body;

        if (!tokenId) {
          return res.status(400).json({ success: false, error: 'tokenId不能为空' });
        }

        const tokenAPI = new AveTokenAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const holders = await tokenAPI.getTokenTop100Holders(tokenId, limit);

        res.json({ success: true, data: { count: holders.length, holders } });
      } catch (error) {
        this.logger.error('WebServer', '获取TOP100持有者失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取合约风险信息
    this.app.post('/api/ave-token/contract-risk', async (req, res) => {
      try {
        const { AveTokenAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, tokenId } = req.body;

        if (!tokenId) {
          return res.status(400).json({ success: false, error: 'tokenId不能为空' });
        }

        const tokenAPI = new AveTokenAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const risk = await tokenAPI.getContractRisk(tokenId);

        res.json({ success: true, data: risk });
      } catch (error) {
        this.logger.error('WebServer', '获取合约风险信息失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ AVE Kline API 测试端点 ============

    // 获取K线数据
    this.app.post('/api/ave-kline/data', async (req, res) => {
      try {
        const { AveKlineAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, tokenId, interval = 1, limit = 100 } = req.body;

        if (!tokenId) {
          return res.status(400).json({ success: false, error: 'tokenId不能为空' });
        }

        const klineAPI = new AveKlineAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const klineData = await klineAPI.getKlineDataByToken(tokenId, interval, limit);

        res.json({ success: true, data: klineData });
      } catch (error) {
        this.logger.error('WebServer', '获取K线数据失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取最新价格
    this.app.post('/api/ave-kline/latest-price', async (req, res) => {
      try {
        const { AveKlineAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, tokenId } = req.body;

        if (!tokenId) {
          return res.status(400).json({ success: false, error: 'tokenId不能为空' });
        }

        const klineAPI = new AveKlineAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const priceInfo = await klineAPI.getLatestPriceByToken(tokenId);

        res.json({ success: true, data: priceInfo });
      } catch (error) {
        this.logger.error('WebServer', '获取最新价格失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // ============ AVE Wallet API 测试端点 ============

    // 获取钱包盈亏
    this.app.post('/api/ave-wallet/pnl', async (req, res) => {
      try {
        const { AveWalletAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, walletAddress, chain, tokenAddress, fromTime = -1, toTime = -1, pageSize = 100, lastId = null } = req.body;

        if (!walletAddress) {
          return res.status(400).json({ success: false, error: 'walletAddress不能为空' });
        }
        if (!chain) {
          return res.status(400).json({ success: false, error: 'chain不能为空' });
        }
        if (!tokenAddress) {
          return res.status(400).json({ success: false, error: 'tokenAddress不能为空' });
        }

        const walletAPI = new AveWalletAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const pnl = await walletAPI.getWalletPnL(walletAddress, chain, tokenAddress, fromTime, toTime, pageSize, lastId);

        res.json({ success: true, data: pnl });
      } catch (error) {
        this.logger.error('WebServer', '获取钱包盈亏失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取钱包信息
    this.app.post('/api/ave-wallet/info', async (req, res) => {
      try {
        const { AveWalletAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, walletAddress, chain } = req.body;

        if (!walletAddress) {
          return res.status(400).json({ success: false, error: 'walletAddress不能为空' });
        }
        if (!chain) {
          return res.status(400).json({ success: false, error: 'chain不能为空' });
        }

        const walletAPI = new AveWalletAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const walletInfo = await walletAPI.getWalletInfo(walletAddress, chain);

        res.json({ success: true, data: walletInfo });
      } catch (error) {
        this.logger.error('WebServer', '获取钱包信息失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取钱包持仓代币
    this.app.post('/api/ave-wallet/tokens', async (req, res) => {
      try {
        const { AveWalletAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, walletAddress, chain, sort = 'profit_usd', sortDir = 'desc', hideSold = false, hideSmall = false, pageSize = 100, pageNo = 1 } = req.body;

        if (!walletAddress) {
          return res.status(400).json({ success: false, error: 'walletAddress不能为空' });
        }
        if (!chain) {
          return res.status(400).json({ success: false, error: 'chain不能为空' });
        }

        const walletAPI = new AveWalletAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const tokens = await walletAPI.getWalletTokens(walletAddress, chain, sort, sortDir, hideSold, hideSmall, pageSize, pageNo);

        res.json({ success: true, data: { count: tokens.length, tokens } });
      } catch (error) {
        this.logger.error('WebServer', '获取钱包持仓代币失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // 获取智能钱包列表
    this.app.post('/api/ave-wallet/smart-wallets', async (req, res) => {
      try {
        const { AveWalletAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { apiKey, baseURL, chain, sort = 'total_profit', sortDir = 'desc' } = req.body;

        if (!chain) {
          return res.status(400).json({ success: false, error: 'chain不能为空' });
        }

        const walletAPI = new AveWalletAPI(
          baseURL || config.ave?.apiUrl || 'https://prod.ave-api.com',
          config.ave?.timeout || 30000,
          apiKey || process.env.AVE_API_KEY
        );

        const wallets = await walletAPI.getSmartWallets(chain, sort, sortDir);

        res.json({ success: true, data: { count: wallets.length, wallets } });
      } catch (error) {
        this.logger.error('WebServer', '获取智能钱包列表失败:', { details: error });
        res.status(500).json({ success: false, error: error.message });
      }
    });

    // AVE TX 测试页面
    this.app.get('/ave-tx-test', (req, res) => {
      res.sendFile(path.join(__dirname, 'web/templates/ave-tx-test.html'));
    });

    // ============ 钱包分析 API ============

    // 查询钱包信息
    this.app.post('/api/wallet/query', async (req, res) => {
      try {
        const { AveWalletAPI } = require('./core/ave-api');
        const config = require('../config/default.json');

        const { walletAddress, chain } = req.body;

        if (!walletAddress) {
          return res.status(400).json({
            success: false,
            error: '钱包地址不能为空'
          });
        }

        if (!chain) {
          return res.status(400).json({
            success: false,
            error: '区块链不能为空'
          });
        }

        const finalApiKey = process.env.AVE_API_KEY;
        const finalBaseURL = config.ave?.apiUrl || 'https://prod.ave-api.com';

        const walletAPI = new AveWalletAPI(finalBaseURL, 30000, finalApiKey);

        // 并行获取钱包信息和代币列表
        const [walletInfo, tokens] = await Promise.all([
          walletAPI.getWalletInfo(walletAddress, chain),
          walletAPI.getWalletTokens(walletAddress, chain, 'balance_usd', 'desc')
        ]);

        res.json({
          success: true,
          data: {
            walletInfo,
            tokens,
            raw: { walletInfo, tokens }
          }
        });

      } catch (error) {
        this.logger.error('WebServer', '钱包查询失败:', { details: error });
        res.status(500).json({
          success: false,
          error: error.message || '查询失败'
        });
      }
    });

    // 404处理
    this.app.use((req, res) => {
      res.status(404).json({ success: false, error: 'Not found' });
    });

    // 错误处理
    this.app.use((err, req, res, next) => {
      this.logger.error('WebServer', '服务器错误:', { details: err });
      res.status(500).json({ success: false, error: err.message });
    });
  }

  /**
   * 动态填充事件的叙事数据
   * 从 token_narrative 表批量查询，用 buildLLMAnalysis() 构建前端展示格式
   * @private
   */
  async _enrichEventsWithNarrative(events) {
    if (!events || events.length === 0) return;

    // 收集买入事件的唯一 token_address
    const buyEvents = events.filter(e => e.action === 'buy');
    if (buyEvents.length === 0) return;

    const tokenAddresses = [...new Set(buyEvents.map(e => e.token_address).filter(Boolean))];
    if (tokenAddresses.length === 0) return;

    try {
      const supabase = this.dataService.supabase;
      const buildLLMAnalysis = await getBuildLLMAnalysis();

      // 批量查询 token_narrative（取每个 token 最新的记录）
      const { data: narratives, error } = await supabase
        .from('token_narrative')
        .select('*')
        .in('token_address', tokenAddresses)
        .order('analyzed_at', { ascending: false });

      if (error || !narratives || narratives.length === 0) return;

      // 构建 token_address → 最新叙事记录 的映射
      const narrativeMap = {};
      for (const n of narratives) {
        if (!narrativeMap[n.token_address]) {
          narrativeMap[n.token_address] = n;
        }
      }

      // 收集需要查询的 tweet URL（用于 tweetContents）
      const allTweetUrls = [];
      for (const n of Object.values(narrativeMap)) {
        if (n.classified_urls?.twitter) {
          for (const u of n.classified_urls.twitter) {
            if (u.type === 'tweet' && u.url) {
              allTweetUrls.push(u.url);
            }
          }
        }
      }

      // 批量查询推文内容
      let tweetContentMap = {};
      if (allTweetUrls.length > 0) {
        const { data: tweetData } = await supabase
          .from('external_resource_cache')
          .select('url, content')
          .in('url', allTweetUrls);

        if (tweetData) {
          for (const d of tweetData) {
            if (d.content && (d.content.text || d.content.full_text)) {
              tweetContentMap[d.url] = {
                url: d.url,
                text: (d.content.text || d.content.full_text || '').substring(0, 500),
                author: d.content.author_name || d.content.author_screen_name || null,
                authorFollowers: d.content.author_followers_count || null
              };
            }
          }
        }
      }

      // 为每个买入事件填充叙事数据
      for (const event of buyEvents) {
        const narrative = narrativeMap[event.token_address];
        if (!narrative) continue;

        const analysis = buildLLMAnalysis(narrative);
        if (!analysis) continue;

        if (!event.summary) event.summary = {};
        if (!event.details) event.details = {};

        const ns = analysis.summary || {};

        // 叙事评级
        if (ns.rating) event.summary.narrativeRating = ns.rating;
        if (ns.numericRating != null) event.summary.narrativeNumericRating = ns.numericRating;
        if (ns.score != null) event.summary.narrativeScore = ns.score;

        // 不完整检测
        const hasAnyStageData = narrative.pre_check_result || narrative.prestage_result
          || narrative.event_result || narrative.event_score_result || narrative.relation_result;
        if (!narrative.final_result && hasAnyStageData && !narrative.prestage_result?.category?.includes('super_ip_fast')) {
          event.summary.narrativeIncomplete = true;
          const completedStages = [];
          if (narrative.pre_check_result) completedStages.push('preCheck');
          if (narrative.prestage_result) completedStages.push('prestage');
          if (narrative.event_result) completedStages.push('event');
          if (narrative.event_score_result) completedStages.push('eventScore');
          if (narrative.relation_result) completedStages.push('relation');
          const incompleteReason = completedStages.length > 0
            ? `叙事分析进行到 ${completedStages.join(' → ')} 后中断，等待重试完成`
            : '叙事分析尚未开始';
          event.details.narrativeIncompleteReason = incompleteReason;
          if (!event.details.narrativeReason) {
            event.details.narrativeReason = incompleteReason;
          }
        }

        // 叙事原因
        if (ns.reason) {
          event.details.narrativeReason = ns.reason;
        }

        // 阶段摘要
        const stageOrder = ['preCheck', 'prestage', 'stage1', 'stage2', 'stage3'];
        const stageSummaries = {};
        for (const name of stageOrder) {
          const stage = analysis[name];
          if (stage) {
            const stageEntry = {
              pass: stage.pass,
              score: stage.score ?? null,
              category: stage.category || null,
              reason: stage.reason || null
            };
            if (name === 'preCheck' && stage.details) {
              stageEntry.details = stage.details;
            }
            stageSummaries[name] = stageEntry;
          }
        }
        if (Object.keys(stageSummaries).length > 0) {
          event.details.stageSummaries = stageSummaries;
        }

        // 语料来源
        if (narrative.classified_urls) {
          const sourceUrls = {};
          for (const [platform, urls] of Object.entries(narrative.classified_urls)) {
            if (Array.isArray(urls) && urls.length > 0) {
              sourceUrls[platform] = urls.map(u => ({ url: u.url, type: u.type }));
            }
          }
          if (Object.keys(sourceUrls).length > 0) {
            event.details.sourceUrls = sourceUrls;
          }
        }

        // 推文内容
        if (narrative.classified_urls?.twitter) {
          const tweetUrls = narrative.classified_urls.twitter
            .filter(u => u.type === 'tweet' && u.url)
            .map(u => u.url);
          const tweetContents = tweetUrls
            .map(url => tweetContentMap[url])
            .filter(Boolean);
          if (tweetContents.length > 0) {
            event.details.tweetContents = tweetContents;
          }
        }
      }
    } catch (err) {
      this.logger.error('WebServer', '[Events API] 叙事数据填充失败:', { details: err.message });
      // 填充失败不影响事件列表返回，只是缺少叙事数据
    }
  }

  /**
   * 启动服务器
   */
  start() {
    this.app.listen(this.port, () => {
      // separator line
      this.logger.info('WebServer', '========================================');
      this.logger.info('WebServer', '🚀 Richer-js Web服务器已启动');
      this.logger.info('WebServer', '========================================');
      this.logger.info('WebServer', `📊 监控面板: http://localhost:${this.port}/experiments`);
      this.logger.info('WebServer', `🔧 API文档: http://localhost:${this.port}/api`);
      this.logger.info('WebServer', `💚 健康检查: http://localhost:${this.port}/health`);
      this.logger.info('WebServer', '========================================');
      // separator line
    });
  }
}

// 启动服务器
if (require.main === module) {
  const server = new RicherJsWebServer();
  server.start();

  // 优雅关闭
  process.on('SIGINT', () => {
    server.logger.info('WebServer', '\n👋 收到关闭信号，正在关闭服务器...');
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    server.logger.info('WebServer', '\n👋 收到关闭信号，正在关闭服务器...');
    process.exit(0);
  });
}

module.exports = RicherJsWebServer;
