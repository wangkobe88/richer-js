#!/usr/bin/env node

// 封存守卫（2026-12-25）：legacy JS 默认禁止触发；仅明确指令下 RICHER_ENABLE_LEGACY_JS=1 才可运行。
if (process.env.RICHER_ENABLE_LEGACY_JS !== '1') {
  console.error('⛔ JS 旧版运行时已封存（Rust 为默认语言），默认禁止触发。');
  console.error('   默认请使用 Rust 入口：bin/richer-cli / bin/richer-web；仅在明确指令下设置 RICHER_ENABLE_LEGACY_JS=1。');
  process.exit(2);
}

/**
 * Richer-js 主入口
 * 用于启动虚拟交易实验
 */

require('dotenv').config({ path: './config/.env' });
const { Command } = require('commander');
const fs = require('fs');
const path = require('path');

// 引入引擎相关模块
const { ExperimentFactory } = require('./src/trading-engine/factories/ExperimentFactory');
const { Experiment } = require('./src/trading-engine/entities/Experiment');
const { FourMemeWssTradingEngine } = require('./src/trading-engine/implementations/FourMemeWssTradingEngine');
const { FlapWssTradingEngine } = require('./src/trading-engine/implementations/FlapWssTradingEngine');
const { GangWssTradingEngine } = require('./src/trading-engine/implementations/GangWssTradingEngine');
const { BacktestEngine } = require('./src/trading-engine/implementations/BacktestEngine');
const { acquireExperimentLock, releaseExperimentLock, lockDeniedMessage } = require('./src/trading-engine/core/experiment-instance-lock');

const consoleLogger = {
  info: (msg) => console.log(msg),
  error: (msg) => console.error('❌', msg),
  success: (msg) => console.log('✅', msg)
};

/**
 * 虚拟交易系统
 */
class VirtualTradingSystem {
  constructor() {
    this.engine = null;
    this.isRunning = false;
    this.experimentId = null;
  }

  /**
   * 创建引擎（根据交易模式）
   * @private
   * @param {Object} experiment - 实验对象
   * @returns {Object} 交易引擎实例
   */
  _createEngine(experiment) {
    const tradingMode = experiment.tradingMode;
    const platform = experiment.config?.platform || 'fourmeme';

    switch (tradingMode) {
      case 'virtual': {
        const initialBalance = experiment.config?.virtual?.initialBalance || 100;
        if (platform === 'flap') {
          console.log(`🎮 创建 flap WSS 事件驱动虚拟交易引擎，初始余额: ${initialBalance}`);
          return new FlapWssTradingEngine({ tradingMode: 'virtual', initialBalance });
        }
        if (platform === 'gang') {
          console.log(`🎮 创建 gang WSS 事件驱动虚拟交易引擎，初始余额: ${initialBalance}`);
          return new GangWssTradingEngine({ tradingMode: 'virtual', initialBalance });
        }
        // 'fourmeme'（缺省）与 'both'（双平台 per-token 分派）都走基类引擎
        const dualNote = platform === 'both' ? '（双平台 fourmeme+flap）' : '';
        console.log(`🎮 创建 WSS 事件驱动虚拟交易引擎${dualNote}，初始余额: ${initialBalance}`);
        return new FourMemeWssTradingEngine({ tradingMode: 'virtual', initialBalance });
      }

      case 'live':
        // 双平台 live（2026-10-14 用户裁定改造）：基类引擎 per-platform trader map
        // （fourmeme→FourMemeDirectTrader / flap→FlapPortalTrader，同一钱包共享 nonce）
        if (platform === 'gang') {
          // gang live（2026-10-28 用户裁定「直接实盘」）：GangBawTrader（官方 gang CLI
          // 子进程 + BAW 审批流；买全自动/卖须 App 确认，半自动通道）；WSS 恒只订 gang
          console.log(`🔴 创建实盘交易引擎（gang 事件驱动 + GangBawTrader 半自动通道）`);
          return new GangWssTradingEngine({ tradingMode: 'live' });
        }
        if (platform === 'flap') {
          console.log(`🔴 创建实盘交易引擎（WSS 事件驱动 + FlapPortalTrader）`);
          return new FlapWssTradingEngine({ tradingMode: 'live' });
        }
        const dualLiveNote = platform === 'both' ? '（双平台 fourmeme+flap 双 trader）' : '';
        console.log(`🔴 创建实盘交易引擎（WSS 事件驱动 + FourMemeDirectTrader）${dualLiveNote}`);
        return new FourMemeWssTradingEngine({ tradingMode: 'live' });

      case 'backtest':
        console.log(`📊 创建回测引擎`);
        return new BacktestEngine();

      default:
        throw new Error(`不支持的交易模式: ${tradingMode}`);
    }
  }

  /**
   * 通过实验ID启动交易引擎
   * @param {string} experimentId - 实验ID
   * @param {boolean} force - 强制重启，忽略当前状态
   */
  async startByExperimentId(experimentId, force = false) {
    try {
      console.log(``);
      console.log(`========================================`);
      console.log(`🚀 Richer-js 交易系统`);
      console.log(`========================================`);
      console.log(``);
      console.log(`🔍 启动实验: ${experimentId}`);

      // 0. 单实例锁（2026-10-18 双跑事故防线）：--force 只绕过 DB status 校验，
      //    不检测同实验活进程——旧进程未 kill 就重启=双跑（v21/1018 两次复发）。
      //    必须在任何 DB 状态改动之前：被拒时实验状态保持旧进程的管理不受污染。
      //    刻意不受 --force 影响（防双跑是硬防线，绕过它 --force 就失去意义）。
      const lock = acquireExperimentLock(experimentId);
      if (!lock.ok) {
        const err = new Error(lockDeniedMessage(lock));
        err.code = 'EXPERIMENT_LOCK_HELD';
        throw err;
      }

      // 1. 加载实验配置
      const experimentFactory = ExperimentFactory.getInstance();
      const experiment = await experimentFactory.load(experimentId);

      if (!experiment) {
        throw new Error(`实验不存在: ${experimentId}`);
      }

      console.log(`📋 实验名称: ${experiment.experimentName}`);
      console.log(`🎯 交易模式: ${experiment.tradingMode}`);
      console.log(`📊 当前状态: ${experiment.status}`);
      console.log(`⛓️  区块链: ${experiment.blockchain}`);
      console.log(`📈 K线类型: ${experiment.klineType}`);

      // 2. 检查实验状态
      if (experiment.status !== 'initializing') {
        if (force) {
          console.log(`⚠️  实验当前状态: ${experiment.status}，强制重启中...`);
          await experimentFactory.updateStatus(experimentId, 'initializing');
          experiment.status = 'initializing';
        } else {
          const statusMap = {
            'running': '已在运行中',
            'completed': '已完成',
            'failed': '启动失败',
            'stopped': '已停止'
          };
          const reason = statusMap[experiment.status] || '状态异常';
          throw new Error(`实验${reason}，不能启动。只有 initializing 状态的实验才能启动。使用 --force 强制重启。`);
        }
      }

      console.log(`✅ 实验状态检查通过`);

      // 3. 根据交易模式创建引擎
      const engineNameMap = {
        'virtual': '虚拟交易',
        'live': '实盘交易',
        'backtest': '回测'
      };
      console.log(`🎯 交易模式: ${engineNameMap[experiment.tradingMode] || experiment.tradingMode}`);

      // 4. 创建对应的引擎
      this.engine = this._createEngine(experiment);

      // 5. 初始化引擎
      console.log(`⚙️  正在初始化引擎...`);
      await this.engine.initialize(experimentId);
      console.log(`✅ 引擎初始化完成`);

      // 6. 启动引擎
      console.log(`🚀 正在启动引擎...`);

      // 对于回测模式，引擎内部会管理状态（running -> completed/failed）
      // 对于其他模式，需要在启动前设置为 running
      if (experiment.tradingMode !== 'backtest') {
        await experimentFactory.updateStatus(experimentId, 'running');
      }

      await this.engine.start();
      this.isRunning = true;
      this.experimentId = experimentId;

      console.log(`✅ 引擎已启动`);

      // 7. 打印引擎信息
      this.printStatus(experiment);

      // 8. 对于非回测模式，设置优雅退出
      if (experiment.tradingMode !== 'backtest') {
        this.setupGracefulShutdown();

        console.log(``);
        console.log(`========================================`);
        console.log(`✅ 引擎运行中，按 Ctrl+C 停止`);
        console.log(`========================================`);
        console.log(``);

        // 保持运行
        process.stdin.resume();
      } else {
        // 回测模式会自动运行完成
        console.log(``);
        console.log(`========================================`);
        console.log(`📊 回测运行中...`);
        console.log(`========================================`);
        console.log(``);
      }

    } catch (error) {
      console.error(``);
      console.error(`❌ 启动失败: ${error.message}`);
      console.error(``);

      // 锁拒启不动实验状态——旧进程还在跑，status 由它管理（置 failed 会污染）
      if (error.code === 'EXPERIMENT_LOCK_HELD') {
        process.exit(1);
      }

      // 如果已经加载了实验，更新状态为失败（锁已拿到但启动失败：释放防自堵）
      releaseExperimentLock(experimentId);
      if (experimentId) {
        const factory = ExperimentFactory.getInstance();
        await factory.updateStatus(experimentId, 'failed');
      }

      process.exit(1);
    }
  }

  /**
   * 打印状态信息
   */
  printStatus(experiment) {
    console.log(``);
    console.log(`📊 引擎状态:`);
    console.log(`   实验ID: ${this.experimentId}`);
    console.log(`   实验名称: ${experiment.experimentName}`);
    console.log(`   交易模式: ${experiment.tradingMode}`);
    console.log(`   策略类型: ${experiment.strategyType}`);
    console.log(`   区块链: ${experiment.blockchain}`);
    console.log(`   K线类型: ${experiment.klineType}`);

    // 根据交易模式显示不同的初始余额
    if (experiment.tradingMode === 'live') {
      // 实盘：显示钱包余额（从引擎获取）
      const walletBalance = this.engine._walletBalance;
      if (walletBalance) {
        console.log(`   钱包余额: ${walletBalance.toFixed(4)} ${experiment.blockchain.toUpperCase()}`);
      }
    } else {
      // 虚拟盘：显示配置的初始余额
      console.log(`   初始余额: ${experiment.config?.virtual?.initialBalance || 100} ${experiment.blockchain.toUpperCase()}`);
    }
    console.log(``);
  }

  /**
   * 设置优雅退出
   */
  setupGracefulShutdown() {
    const shutdown = async (signal) => {
      console.log(``);
      console.log(`收到 ${signal} 信号，正在停止...`);

      try {
        await this.stop();
        console.log(``);
        console.log(`========================================`);
        console.log(`✅ 引擎已停止`);
        console.log(`========================================`);
        console.log(``);
      } catch (error) {
        console.error(`❌ 停止失败: ${error.message}`);
      }

      process.exit(0);
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  }

  /**
   * 停止引擎
   */
  async stop() {
    if (!this.isRunning || !this.engine) {
      console.log(`⚠️ 引擎未在运行`);
      return;
    }

    try {
      // 停止引擎
      await this.engine.stop();
      this.isRunning = false;

      // 单实例锁释放（引擎停止后；stop 抛错时锁残留由 stale 检测自愈）
      if (this.experimentId) {
        releaseExperimentLock(this.experimentId);
      }

      // 更新实验状态
      if (this.experimentId) {
        const experimentFactory = ExperimentFactory.getInstance();
        await experimentFactory.updateStatus(this.experimentId, 'stopped');
      }

      // 获取最终指标
      const metrics = this.engine.getMetrics();
      console.log(``);
      console.log(`📈 最终统计:`);

      // 从 metrics 中提取数据
      const summary = metrics.summary || {};
      const portfolio = metrics.portfolio || {};
      const engine = metrics.engine || {};

      console.log(`   引擎状态: ${engine.status || 'unknown'}`);
      console.log(`   循环次数: ${engine.loopCount || 0}`);
      console.log(`   总信号数: ${summary.totalSignals || 0}`);
      console.log(`   买入信号: ${summary.buySignals || 0}`);
      console.log(`   卖出信号: ${summary.sellSignals || 0}`);
      console.log(`   执行交易: ${summary.executedTrades || 0}`);
      if (portfolio.totalValue !== undefined) {
        console.log(`   总价值: ${portfolio.totalValue} BNB`);
      }
      if (portfolio.availableBalance !== undefined) {
        console.log(`   可用余额: ${portfolio.availableBalance} BNB`);
      }
      if (portfolio.totalPnL !== undefined) {
        console.log(`   总盈亏: ${portfolio.totalPnL} BNB`);
      }

    } catch (error) {
      console.error(`❌ 停止失败: ${error.message}`);
      throw error;
    }
  }
}

/**
 * CLI 命令行接口
 */
async function main() {
  const program = new Command();

  program
    .name('richer-js')
    .description('Richer-js - Fourmeme 虚拟交易系统')
    .version('1.0.0');

  // 启动实验命令
  program
    .command('start-experiment')
    .description('通过实验ID启动虚拟交易引擎')
    .requiredOption('-e, --experiment-id <id>', '实验ID')
    .option('-f, --force', '强制重启（忽略实验当前状态，重置为 initializing 后启动）')
    .action(async (options) => {
      const tradingSystem = new VirtualTradingSystem();
      await tradingSystem.startByExperimentId(options.experimentId, options.force);
    });

  // 解析命令行参数
  program.parse();

  // 如果没有提供命令，显示帮助
  if (process.argv.length <= 2) {
    program.outputHelp();
  }
}

// 错误处理
process.on('uncaughtException', (error) => {
  console.error('❌ 未捕获的异常:', error.message);
  console.error(error.stack);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ 未处理的Promise拒绝:', reason);
  process.exit(1);
});

// 启动应用
if (require.main === module) {
  main();
}

module.exports = { VirtualTradingSystem };
