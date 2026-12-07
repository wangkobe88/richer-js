/**
 * 实验数据服务层 - 统一管理信号与交易实体
 * 用于 fourmeme 交易实验
 */

const { Trade } = require('../../trading-engine/entities/Trade');
const { TradeSignal } = require('../../trading-engine/entities/TradeSignal');
const { dbManager } = require('../../services/dbManager');
const Logger = require('../../services/logger');
const { extractNarrativeMaterialId } = require('../../narrative/utils/material-id-extractor.mjs');
const { buildLLMAnalysis } = require('../../narrative/analyzer/parsers/response-parser.mjs');
const { deriveSuperIpLabels } = require('../../core/narrative/superip-labels.js');

// .in 批量/分页拉取的并发上限：VPN 链路下串行批次往返是万级 token 页面的耗时大头
// （2026-10-09 token-returns 慢页实测：~110 个串行往返 ≈ 474s）
const DB_BATCH_CONCURRENCY = 8;

// 信号 ID 形状（strategy_signals.id=uuid 主键，trades.signal_id 为其外键）——
// POST /signals/point-types 入参门用。⚠RFC 4122 五段 8-4-4-4-12（事故：首版误写成
// 六段，合法 ID 全被 400——入参门必须被单测直调覆盖，见 _test_token_returns_point_type A5）
const SIGNAL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 实验数据服务类
 * @class
 */
class ExperimentDataService {
  constructor() {
    this.supabase = dbManager.getClient();
    this.logger = new Logger({ dir: './logs', experimentId: 'data-service' });
  }

  /**
   * 并发受限的批处理（保持结果与输入同序）
   * @private
   * @param {Array} items - 待处理项
   * @param {number} limit - 并发上限
   * @param {Function} fn - async (item, index) => result
   * @returns {Promise<Array>} 结果数组
   */
  async _mapLimit(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i], i);
      }
    });
    await Promise.all(workers);
    return results;
  }

  /**
   * 获取实验的交易数据
   * @param {string} experimentId - 实验ID
   * @param {Object} options - 查询选项
   * @returns {Promise<Trade[]>} 交易实体数组
   */
  async getTrades(experimentId, options = {}) {
    try {
      // 🔥 Supabase 单次查询最多返回 1000 行，需要分页获取
      const offset = parseInt(options.offset) || 0;
      const maxLimit = 10000; // 设置最大返回数量上限
      let limit = parseInt(options.limit) || 100;

      // 防止 limit 过大导致性能问题
      if (limit > maxLimit) {
        this.logger.warn('DataService', `[getTrades] 请求的 limit (${limit}) 超过最大限制 (${maxLimit})，已自动调整为 ${maxLimit}`);
        limit = maxLimit;
      }

      // Supabase 分页大小限制
      const PAGE_SIZE = 1000;
      const allData = [];
      let currentOffset = offset;
      let remaining = limit;

      // 循环获取数据，直到获取足够数量或没有更多数据
      while (remaining > 0) {
        const pageSize = Math.min(PAGE_SIZE, remaining);

        let query = this.supabase
          .from('trades')
          .select('*')
          .eq('experiment_id', experimentId);

        // 添加筛选条件
        if (options.success !== undefined) {
          query = query.eq('success', options.success === 'true');
        }
        // 列名以 trades 表为准（2026-10-19 实测）：trade_direction（旧代码误写 'direction'，
        // 传参必报 PGRST 42703）；trade_type 列不存在（前端无人传，死分支已删）
        if (options.direction) {
          query = query.eq('trade_direction', options.direction);
        }
        // token 过滤（2026-10-15 双口径图表：信号页按 token 拉 trades 画成交标记）
        if (options.tokenAddress) {
          query = query.eq('token_address', options.tokenAddress);
        }

        // 分页
        query = query.range(currentOffset, currentOffset + pageSize - 1);

        // 排序
        query = query.order('created_at', { ascending: false });

        const { data, error } = await query;

        if (error) throw error;

        if (!data || data.length === 0) {
          break; // 没有更多数据
        }

        allData.push(...data);
        remaining -= data.length;
        currentOffset += data.length;

        // 如果返回的数据少于请求的数量，说明已经到末尾了
        if (data.length < pageSize) {
          break;
        }
      }

      // 转换为Trade实体
      return allData.map(tradeData => Trade.fromDatabaseFormat(tradeData));

    } catch (error) {
      this.logger.error('DataService', '获取交易数据失败:', { details: error });
      return [];
    }
  }

  /**
   * 获取实验的信号数据
   * @param {string} experimentId - 实验ID
   * @param {Object} options - 查询选项
   * @returns {Promise<TradeSignal[]>} 信号实体数组
   */
  async getSignals(experimentId, options = {}) {
    try {
      // 🔥 Supabase 单次查询最多返回 1000 行，需要分页获取
      const offset = parseInt(options.offset) || 0;
      const maxLimit = 10000; // 设置最大返回数量上限
      let limit = parseInt(options.limit) || 1000;

      // 提高默认 limit 以确保 BUY 信号不被遗漏
      if (!options.limit && limit === 100) {
        limit = 1000;
      }

      // 防止 limit 过大导致性能问题
      if (limit > maxLimit) {
        this.logger.warn('DataService', `[getSignals] 请求的 limit (${limit}) 超过最大限制 (${maxLimit})，已自动调整为 ${maxLimit}`);
        limit = maxLimit;
      }

      // Supabase 分页大小限制
      const PAGE_SIZE = 1000;
      const allData = [];
      let currentOffset = offset;
      let remaining = limit;

      // 循环获取数据，直到获取足够数量或没有更多数据
      while (remaining > 0) {
        const pageSize = Math.min(PAGE_SIZE, remaining);

        let query = this.supabase
          .from('strategy_signals')
          .select('*')
          .eq('experiment_id', experimentId);

        // 添加筛选条件
        if (options.tokenAddress) {
          query = query.eq('token_address', options.tokenAddress);
        }
        if (options.action) {
          query = query.eq('action', options.action);
        }
        if (options.signalType) {
          query = query.eq('signal_type', options.signalType);
        }
        // 观察信号（2026-10-23）：默认视图排除 OBSERVE——全量排序 order('action',desc)
        // 字母序 sell>hold>buy，action='hold' 的观察行会把 BUY 挤出首页 limit
        if (options.excludeSignalType) {
          query = query.neq('signal_type', options.excludeSignalType);
        }

        // 分页
        query = query.range(currentOffset, currentOffset + pageSize - 1);

        // 排序：当指定了tokenAddress时，只按时间排序；否则优先显示BUY信号
        if (options.tokenAddress) {
          // 按特定代币查询时，按时间降序排列（买入和卖出信号混合）
          query = query.order('created_at', { ascending: false });
        } else {
          // 查询全部信号时，优先显示BUY信号，然后按时间降序
          query = query.order('action', { ascending: false })
                    .order('created_at', { ascending: false });
        }

        const { data, error } = await query;

        if (error) throw error;

        if (!data || data.length === 0) {
          break; // 没有更多数据
        }

        allData.push(...data);
        remaining -= data.length;
        currentOffset += data.length;

        // 如果返回的数据少于请求的数量，说明已经到末尾了
        if (data.length < pageSize) {
          break;
        }
      }

      // 转换为TradeSignal实体
      return allData.map(signalData => TradeSignal.fromDatabaseFormat(signalData));

    } catch (error) {
      this.logger.error('DataService', '获取信号数据失败:', { details: error });
      return [];
    }
  }

  /**
   * 获取格式化的交易数据（用于前端API）
   * @param {string} experimentId - 实验ID
   * @param {Object} options - 查询选项
   * @returns {Promise<Object>} 格式化的响应数据
   */
  async getFormattedTrades(experimentId, options = {}) {
    const trades = await this.getTrades(experimentId, options);

    return {
      success: true,
      data: trades.map(trade => trade.toJSON()),
      trades: trades.map(trade => trade.toJSON()),
      count: trades.length,
      metadata: {
        experimentId,
        timestamp: new Date().toISOString(),
        filters: options
      }
    };
  }

  /**
   * 获取格式化的信号数据（用于前端API）
   * @param {string} experimentId - 实验ID
   * @param {Object} options - 查询选项
   * @returns {Promise<Object>} 格式化的响应数据
   */
  async getFormattedSignals(experimentId, options = {}) {
    const signals = await this.getSignals(experimentId, options);

    return {
      success: true,
      signals: signals.map(signal => signal.toJSON()),
      count: signals.length,
      metadata: {
        experimentId,
        timestamp: new Date().toISOString(),
        filters: options
      }
    };
  }

  /**
   * 信号 ID 形状校验（POST /signals/point-types 入参门）：非法=调用方错误 → 400，
   * 不放行到 DB 让 PostgREST 报 uuid 语法错冒充服务端 500
   * @param {*} v - 待验值
   * @returns {boolean}
   */
  static isSignalId(v) {
    return typeof v === 'string' && SIGNAL_ID_RE.test(v);
  }

  /**
   * 按信号 ID 批量取点位类型（token-returns 页「点位类型」列数据源，T216）
   *
   * 关联链：trades.signal_id → strategy_signals.metadata.pointType（信号 fire 时刻
   * 分类结果 {type,label,policy,version,snapshot}）。只取该 JSON 子键——PostgREST
   * `metadata->pointType` 把子键摊平到行顶层（键=pointType，缺段时键不出现）；
   * 整行 select(*) 会拉 metadata 全量因子表与 gmgn raw data 大列。
   * @param {string} experimentId - 实验 ID（trades 与其 signal 行同实验）
   * @param {string[]} signalIds - 信号 ID（可重复）
   * @returns {Promise<Array<{signal_id:string,token_address:string,point_type:Object|null}>>}
   *          point_type=null：信号无 pointType 段（卖信号/包未启用模块/非 signalGate 腿/
   *          初始元数据未留存——回测写缓冲跨批 UPDATE 整列覆盖形状，bt-v274 实证 27/900）
   * @throws {Error} DB 查询失败原样抛出（调用方转 500——「查询失败」不冒充「无类型」）
   */
  async getSignalPointTypesBySignalIds(experimentId, signalIds) {
    if (!Array.isArray(signalIds) || signalIds.length === 0) return [];
    const ids = [...new Set(signalIds.filter((s) => typeof s === 'string' && s))];
    if (ids.length === 0) return [];

    // 100/批：.in 列表进 URL（UUID 36 字符），远低于 undici 头部上限与 max-rows 1000
    const batches = [];
    for (let i = 0; i < ids.length; i += 100) batches.push(ids.slice(i, i + 100));
    const pages = await this._mapLimit(batches, DB_BATCH_CONCURRENCY, async (batch) => {
      const { data, error } = await this.supabase
        .from('strategy_signals')
        .select('id, token_address, metadata->pointType')
        .eq('experiment_id', experimentId)
        .in('id', batch);
      if (error) throw error;
      return data || [];
    });
    return pages.flat().map((r) => ({
      signal_id: r.id,
      token_address: r.token_address,
      point_type: r.pointType ?? null,
    }));
  }

  /**
   * 获取实验的叙事分析轮次（C84 买腿重构 2026-10-17：新模型腿后台叙事分析留痕，
   * 信号页叙事事件列表/图表标注数据源）。上限护栏：单次 ≤2000 行（轮次表按
   * token 轮数膨胀，远小于 signals；分 token 查询时更小），超限截断由调用方
   * 分 token 拉——不引入 offset 翻页（该表消费面是「本实验全部轮次」小结果）。
   * @param {string} experimentId - 实验ID
   * @param {Object} [options] - { tokenAddress } 可选过滤
   * @returns {Promise<Array>} 轮次行（experiment_id, token_address, round_no,
   *   trigger_reason, started_at, completed_at, rating, from_cache, error）
   */
  async getExperimentNarrativeRounds(experimentId, options = {}) {
    let query = this.supabase
      .from('narrative_analysis_rounds')
      .select('id, token_address, round_no, trigger_reason, started_at, completed_at, rating, from_cache, error, created_at')
      .eq('experiment_id', experimentId)
      .order('started_at', { ascending: true })
      .limit(2000);
    if (options.tokenAddress) {
      query = query.eq('token_address', options.tokenAddress);
    }
    const { data, error } = await query;
    if (error) throw new Error(`叙事轮次查询失败: ${error.message}`);
    return data || [];
  }

  /**
   * 获取实验的统计数据
   * @param {string} experimentId - 实验ID
   * @returns {Promise<Object>} 统计数据
   */
  async getExperimentStats(experimentId) {
    try {
      // 并行获取交易和信号数据
      const [trades, signals] = await Promise.all([
        this.getTrades(experimentId, { limit: 10000 }),
        this.getSignals(experimentId, { limit: 10000 })
      ]);

      // 计算交易统计
      const totalTrades = trades.length;
      const successfulTrades = trades.filter(trade => trade.success).length;
      const buyTrades = trades.filter(trade => trade.direction === 'buy').length;
      const sellTrades = trades.filter(trade => trade.direction === 'sell').length;
      const virtualTrades = trades.filter(trade => trade.tradeType === 'virtual').length;
      const liveTrades = trades.filter(trade => trade.tradeType === 'live').length;

      // 计算信号统计
      const totalSignals = signals.length;
      const buySignals = signals.filter(signal => signal.signalType === 'BUY').length;
      const sellSignals = signals.filter(signal => signal.signalType === 'SELL').length;

      // 计算成功率
      const successRate = totalTrades > 0 ? (successfulTrades / totalTrades * 100).toFixed(2) : '0';

      return {
        trades: {
          total: totalTrades,
          successful: successfulTrades,
          failed: totalTrades - successfulTrades,
          successRate: parseFloat(successRate),
          buy: buyTrades,
          sell: sellTrades,
          virtual: virtualTrades,
          live: liveTrades
        },
        signals: {
          total: totalSignals,
          buy: buySignals,
          sell: sellSignals
        },
        summary: {
          totalTrades,
          totalSignals,
          successRate: parseFloat(successRate)
        }
      };

    } catch (error) {
      this.logger.error('DataService', '获取实验统计数据失败:', { details: error });
      return {
        trades: { total: 0, successful: 0, failed: 0, successRate: 0, buy: 0, sell: 0, virtual: 0, live: 0 },
        signals: { total: 0, buy: 0, sell: 0 },
        summary: { totalTrades: 0, totalSignals: 0, successRate: 0 }
      };
    }
  }

  /**
   * 保存交易信号
   * @param {TradeSignal} signal - 信号实体
   * @returns {Promise<boolean>} 是否保存成功
   */
  async saveSignal(signal) {
    try {
      const { error } = await this.supabase
        .from('strategy_signals')
        .insert(signal.toDatabaseFormat());

      if (error) throw error;
      return true;

    } catch (error) {
      this.logger.error('DataService', '保存信号失败:', { details: error });
      return false;
    }
  }

  /**
   * 批量保存交易信号
   * @param {TradeSignal[]} signals - 信号实体数组
   * @returns {Promise<number>} 成功保存的数量
   */
  async saveSignals(signals) {
    try {
      const dbData = signals.map(s => s.toDatabaseFormat());
      const { error } = await this.supabase
        .from('strategy_signals')
        .insert(dbData);

      if (error) throw error;
      return signals.length;

    } catch (error) {
      this.logger.error('DataService', '批量保存信号失败:', { details: error });
      return 0;
    }
  }

  /**
   * 更新交易信号
   * @param {TradeSignal} signal - 信号实体
   * @returns {Promise<boolean>} 是否更新成功
   */
  async updateSignal(signal) {
    try {
      const { error } = await this.supabase
        .from('strategy_signals')
        .update(signal.toDatabaseFormat())
        .eq('id', signal.id);

      if (error) throw error;
      return true;

    } catch (error) {
      this.logger.error('DataService', '更新信号失败:', { details: error });
      return false;
    }
  }

  /**
   * 保存交易记录
   * @param {Trade} trade - 交易实体
   * @returns {Promise<boolean>} 是否保存成功
   */
  async saveTrade(trade) {
    try {
      const { error } = await this.supabase
        .from('trades')
        .insert(trade.toDatabaseFormat());

      if (error) throw error;
      return true;

    } catch (error) {
      this.logger.error('DataService', '保存交易失败:', { details: error });
      return false;
    }
  }

  /**
   * 批量保存交易记录
   * @param {Trade[]} trades - 交易实体数组
   * @returns {Promise<number>} 成功保存的数量
   */
  async saveTrades(trades) {
    try {
      const dbData = trades.map(t => t.toDatabaseFormat());
      const { error } = await this.supabase
        .from('trades')
        .insert(dbData);

      if (error) throw error;
      return trades.length;

    } catch (error) {
      this.logger.error('DataService', '批量保存交易失败:', { details: error });
      return 0;
    }
  }

  /**
   * 更新交易记录
   * @param {string} tradeId - 交易ID
   * @param {Object} updates - 要更新的字段
   * @returns {Promise<boolean>} 是否更新成功
   */
  async updateTrade(tradeId, updates) {
    try {
      const { error } = await this.supabase
        .from('trades')
        .update(updates)
        .eq('id', tradeId);

      if (error) throw error;
      return true;

    } catch (error) {
      this.logger.error('DataService', '更新交易记录失败:', { details: error });
      return false;
    }
  }

  /**
   * 清理实验数据
   * @param {string} experimentId - 实验ID
   * @returns {Promise<boolean>} 是否清理成功
   */
  /**
   * 获取投资组合快照数据
   * @param {string} experimentId - 实验ID
   * @param {Object} options - 查询选项
   * @returns {Promise<Object>} 投资组合快照数据
   */
  async getPortfolioSnapshots(experimentId, options = {}) {
    try {
      const limit = parseInt(options.limit) || 1000;

      // 尝试从数据库获取
      let query = this.supabase
        .from('portfolio_snapshots')
        .select('*')
        .eq('experiment_id', experimentId)
        .order('snapshot_time', { ascending: true })
        .limit(limit);

      const { data, error } = await query;

      if (error) {
        // 如果表不存在，返回空数组
        if (error.code === '42P01') {
          this.logger.info('DataService', 'portfolio_snapshots 表不存在，返回空数据');
          return {
            success: true,
            snapshots: [],
            count: 0
          };
        }
        throw error;
      }

      return {
        success: true,
        snapshots: data || [],
        count: (data || []).length
      };

    } catch (error) {
      this.logger.error('DataService', '获取投资组合快照失败:', { details: error });
      return {
        success: false,
        error: error.message,
        snapshots: [],
        count: 0
      };
    }
  }

  /**
   * 保存投资组合快照
   * @param {string} experimentId - 实验ID
   * @param {Object} snapshot - 快照数据
   * @returns {Promise<boolean>} 是否保存成功
   */
  async savePortfolioSnapshot(experimentId, snapshot) {
    try {
      const { error } = await this.supabase
        .from('portfolio_snapshots')
        .insert({
          experiment_id: experimentId,
          snapshot_time: new Date(snapshot.timestamp).toISOString(),
          total_value: snapshot.totalValue?.toString() || '0',
          total_value_change: snapshot.totalValueChange?.toString() || '0',
          total_value_change_percent: snapshot.totalValueChangePercent?.toString() || '0',
          cash_balance: snapshot.cashBalance?.toString() || '0',
          cash_native_balance: snapshot.cashBalance?.toString() || '0',
          total_portfolio_value_native: snapshot.totalValue?.toString() || '0',
          token_positions: JSON.stringify(snapshot.positions || []),
          positions_count: snapshot.positions?.length || 0,
          metadata: snapshot.metadata || {},
          created_at: new Date().toISOString()
        });

      if (error) {
        // 如果表不存在，尝试创建
        if (error.code === '42P01') {
          this.logger.info('DataService', 'portfolio_snapshots 表不存在，跳过保存');
          return false;
        }
        throw error;
      }

      return true;

    } catch (error) {
      this.logger.error('DataService', '保存投资组合快照失败:', { details: error });
      return false;
    }
  }

  // ========== 代币相关方法 ==========

  /**
   * 记录代币被发现
   * @param {string} experimentId - 实验ID
   * @param {Object} token - 代币信息
   * @returns {Promise<boolean>} 是否保存成功
   */
  async saveToken(experimentId, token) {
    try {
      const insertData = {
        experiment_id: experimentId,
        token_address: token.token,
        token_symbol: token.symbol || '',
        blockchain: token.chain || 'bsc',
        platform: token.platform || 'fourmeme',
        data_source: token.data_source || null,
        discovered_at: new Date(token.created_at * 1000).toISOString(),
        status: token.status || 'monitoring'
      };

      // 如果有原始 API 数据，添加到插入数据中
      if (token.raw_api_data) {
        insertData.raw_api_data = token.raw_api_data;
      }

      // 如果有合约安全数据，添加到插入数据中
      if (token.contract_security_raw_data) {
        insertData.contract_security_raw_data = token.contract_security_raw_data;
      }

      // 如果有创建者地址，添加到插入数据中
      if (token.creator_address) {
        insertData.creator_address = token.creator_address;
      }

      // 自动提取叙事表征语料ID
      if (token.raw_api_data) {
        try {
          const materialId = extractNarrativeMaterialId(token.raw_api_data);
          if (materialId) {
            insertData.narrative_material_id = materialId;
          }
        } catch (err) {
          this.logger.warn('DataService', '[ExperimentDataService] 提取narrative_material_id失败:', { details: err.message });
        }
      }

      const { error } = await this.supabase
        .from('experiment_tokens')
        .insert(insertData);

      if (error) {
        // 如果是唯一约束冲突，说明已存在，返回成功
        if (error.code === '23505') {
          return true;
        }
        throw error;
      }

      return true;

    } catch (error) {
      this.logger.error('DataService', '保存代币失败:', { details: error });
      return false;
    }
  }

  /**
   * 更新代币状态
   * @param {string} experimentId - 实验ID
   * @param {string} tokenAddress - 代币地址
   * @param {string} status - 状态 (monitoring, bought, exited)
   * @returns {Promise<boolean>} 是否更新成功
   */
  async updateTokenStatus(experimentId, tokenAddress, status) {
    try {
      const { error } = await this.supabase
        .from('experiment_tokens')
        .update({ status: status, updated_at: new Date().toISOString() })
        .eq('experiment_id', experimentId)
        .eq('token_address', tokenAddress);

      if (error) throw error;
      return true;

    } catch (error) {
      this.logger.error('DataService', '更新代币状态失败:', { details: error });
      return false;
    }
  }

  /**
   * 更新代币的 creator_address
   * @param {string} experimentId - 实验ID
   * @param {string} tokenAddress - 代币地址
   * @param {string} creatorAddress - 创建者地址
   * @returns {Promise<boolean>} 是否更新成功
   */
  async updateTokenCreatorAddress(experimentId, tokenAddress, creatorAddress) {
    try {
      const { error } = await this.supabase
        .from('experiment_tokens')
        .update({ creator_address: creatorAddress, updated_at: new Date().toISOString() })
        .eq('experiment_id', experimentId)
        .eq('token_address', tokenAddress);

      if (error) throw error;
      return true;

    } catch (error) {
      this.logger.error('DataService', '更新代币 creator_address 失败:', { details: error });
      return false;
    }
  }

  /**
   * 合并更新代币的叙事语料字段进 raw_api_data（TokenCorpusEnricher 补采结果落库）
   *
   * raw_api_data 只在 saveToken 时 insert 一次，此后无更新路径；本方法读-合-写
   * （Supabase 无 JSON 字段合并原语）。合并后重算 narrative_material_id
   * （saveToken 时链上字段无 URL 提不出，语料补齐后才有值；提不出时保留原值）。
   *
   * @param {string} experimentId - 实验ID
   * @param {string} tokenAddress - 代币地址
   * @param {Object} corpusFields - 语料字段（twitterUrl/webUrl/description/intro_en/corpus 等）
   * @returns {Promise<boolean>} 是否更新成功
   */
  async updateTokenCorpus(experimentId, tokenAddress, corpusFields) {
    try {
      const { data: row, error: selectError } = await this.supabase
        .from('experiment_tokens')
        .select('id, raw_api_data')
        .eq('experiment_id', experimentId)
        .eq('token_address', tokenAddress)
        .limit(1)
        .maybeSingle();

      if (selectError) throw selectError;
      if (!row) {
        // 行不存在（saveToken 失败或被清理）：语料无处可写，丢弃记日志
        this.logger.warn('DataService', '更新语料的代币行不存在:', { details: { experimentId, tokenAddress } });
        return false;
      }

      const merged = { ...(row.raw_api_data || {}), ...(corpusFields || {}) };
      const updateData = { raw_api_data: merged, updated_at: new Date().toISOString() };

      try {
        const materialId = extractNarrativeMaterialId(merged);
        if (materialId) updateData.narrative_material_id = materialId;
      } catch (err) {
        this.logger.warn('DataService', '[ExperimentDataService] 合并后提取narrative_material_id失败:', { details: err.message });
      }

      const { error } = await this.supabase
        .from('experiment_tokens')
        .update(updateData)
        .eq('id', row.id);

      if (error) throw error;
      return true;

    } catch (error) {
      this.logger.error('DataService', '更新代币语料失败:', { details: error });
      return false;
    }
  }

  /**
   * 批量补充代币的叙事表征语料ID
   * 增量更新：跳过已有 narrative_material_id 的 token
   * @param {string} experimentId - 实验ID
   * @returns {Promise<Object>} 补充结果统计
   */
  async backfillNarrativeMaterialId(experimentId) {
    try {
      const pageSize = 1000;
      let offset = 0;
      let hasMore = true;
      let allTokens = [];

      // 分页查询所有缺少 material_id 的代币
      while (hasMore) {
        const { data, error } = await this.supabase
          .from('experiment_tokens')
          .select('id, token_address, token_symbol, raw_api_data')
          .eq('experiment_id', experimentId)
          .is('narrative_material_id', null)
          .range(offset, offset + pageSize - 1);

        if (error) throw new Error(`查询代币失败: ${error.message}`);
        if (data && data.length > 0) {
          allTokens = allTokens.concat(data);
          offset += pageSize;
          hasMore = data.length === pageSize;
        } else {
          hasMore = false;
        }
      }

      this.logger.info('DataService', `[MaterialID补全] 实验下共 ${allTokens.length} 个代币缺少 material_id`);

      let updated = 0;
      let skipped = 0;
      let failed = 0;

      for (const token of allTokens) {
        if (!token.raw_api_data) {
          skipped++;
          continue;
        }

        try {
          const materialId = extractNarrativeMaterialId(token.raw_api_data);
          if (materialId) {
            const { error: updateError } = await this.supabase
              .from('experiment_tokens')
              .update({ narrative_material_id: materialId })
              .eq('id', token.id);

            if (updateError) {
              failed++;
              this.logger.warn('DataService', `[MaterialID补全] 更新失败 ${token.token_symbol}: ${updateError.message}`);
            } else {
              updated++;
            }
          } else {
            skipped++;
          }
        } catch (err) {
          failed++;
          this.logger.warn('DataService', `[MaterialID补全] 提取失败 ${token.token_symbol}: ${err.message}`);
        }
      }

      this.logger.info('DataService', `[MaterialID补全] 完成: 更新${updated}, 跳过${skipped}, 失败${failed}`);

      return {
        success: true,
        data: { total: allTokens.length, updated, skipped, failed }
      };
    } catch (error) {
      this.logger.error('DataService', '[MaterialID补全] 失败:', { details: error });
      return { success: false, error: error.message };
    }
  }

  /**
   * 获取实验的代币列表
   * @param {string} experimentId - 实验ID
   * @param {Object} options - 查询选项
   * @returns {Promise<Array>} 代币列表
   */
  async getTokens(experimentId, options = {}) {
    try {
      // 🔥 对于回测实验，自动使用源实验的代币数据
      const targetExperimentId = await this._getTargetExperimentIdForTokens(experimentId);

      const sortBy = options.sortBy || 'discovered_at';
      const sortOrder = options.sortOrder || 'desc';
      const offset = parseInt(options.offset) || 0;
      const maxLimit = 10000; // 设置最大返回数量上限
      let limit = parseInt(options.limit) || 100;

      // 防止 limit 过大导致性能问题
      if (limit > maxLimit) {
        this.logger.warn('DataService', `请求的 limit (${limit}) 超过最大限制 (${maxLimit})，已自动调整为 ${maxLimit}`);
        limit = maxLimit;
      }

      // 如果 limit <= 1000，直接查询
      if (limit <= 1000) {
        return await this._getTokensSingleQuery(targetExperimentId, options, offset, limit);
      }

      // 否则使用分页循环获取所有数据（按轮并发：万级 token 串行 10+ 页
      // = 10+ 个 VPN 往返；每轮并发 DB_BATCH_CONCURRENCY 页，短页即到尾）
      const pageSize = 1000;
      let allTokens = [];
      let currentOffset = offset;
      let remaining = limit;
      let done = false;

      while (remaining > 0 && !done) {
        const offsets = [];
        for (let i = 0; i < DB_BATCH_CONCURRENCY && i * pageSize < remaining; i++) {
          offsets.push(currentOffset + i * pageSize);
        }
        const pages = await this._mapLimit(offsets, DB_BATCH_CONCURRENCY, (off) =>
          this._getTokensSingleQuery(targetExperimentId, options, off, Math.min(pageSize, limit - (off - offset)))
        );
        for (const pageTokens of pages) {
          allTokens = allTokens.concat(pageTokens);
          if (pageTokens.length < pageSize) {
            done = true; // 没有更多数据了
          }
        }
        currentOffset += offsets.length * pageSize;
        remaining = limit - allTokens.length;
        if (remaining <= 0) done = true;
      }

      // limit 截断（并发轮可能略超量拉取）
      return allTokens.slice(0, limit);

    } catch (error) {
      this.logger.error('DataService', '获取代币列表失败:', { details: error });
      return [];
    }
  }

  /**
   * 按代币地址批量查询元数据（platform, data_source 等）
   * 用于 token-returns 页面，避免全量拉取所有代币
   * @param {string} experimentId - 实验ID
   * @param {string[]} addresses - 代币地址列表
   * @returns {Promise<Object[]>} 代币元数据列表
   */
  async getTokenMetadataByAddresses(experimentId, addresses) {
    if (!addresses || addresses.length === 0) return [];

    try {
      const targetExperimentId = await this._getTargetExperimentIdForTokens(experimentId);

      // 分批查询：.in 500 个地址时 URL 超长触发 undici UND_ERR_HEADERS_OVERFLOW（实测 300 以下正常），留余量取 200
      const BATCH_SIZE = 200;
      const allResults = [];

      for (let i = 0; i < addresses.length; i += BATCH_SIZE) {
        const batch = addresses.slice(i, i + BATCH_SIZE);
        const { data, error } = await this.supabase
          .from('experiment_tokens')
          .select('token_address, platform, data_source, raw_api_data, human_judges')
          .eq('experiment_id', targetExperimentId)
          .in('token_address', batch);

        if (error) throw error;
        if (data) allResults.push(...data);
      }

      // 合并代币分类 + 涨幅（token_profiles 全局表）
      const profileMap = await this.getTokenProfilesByAddresses(addresses);
      for (const r of allResults) {
        const p = profileMap.get(r.token_address);
        if (p) {
          r.token_category = p.category;
          r.peak_mcap_usd = p.peak_mcap_usd;
          r.max_change_percent = p.max_change_percent ?? null;
          r.final_change_percent = p.final_change_percent ?? null;
        }
      }

      return allResults;
    } catch (error) {
      this.logger.error('DataService', '按地址查询代币元数据失败:', { details: error });
      return [];
    }
  }

  /**
   * 重启恢复专用：按地址批量查持仓代币的元数据（registerToken/addToken 所需字段）。
   * 刻意不走 getTokenMetadataByAddresses：① 不做回测源实验重定向（恢复持仓只发生在
   * virtual/live，回测无此路径）；② 不 join token_profiles（恢复链路零页面展示口径，
   * 避免被 profile 查询拖慢）。失败 fail-soft 返回 []（与 getTokenMetadataByAddresses
   * 同款）——恢复不因元数据查询失败而中断启动，token 以空 meta 降级进池。
   * @param {string} experimentId - 实验 ID
   * @param {string[]} addresses - 代币地址列表
   * @returns {Promise<Object[]>} 元数据行（token_address/token_symbol/created_at/raw_api_data/creator_address/platform）
   */
  async getTokensMetaForRestore(experimentId, addresses) {
    if (!addresses || addresses.length === 0) return [];
    try {
      // 分批查询（.in 超长 URL 触发 undici UND_ERR_HEADERS_OVERFLOW，同 getTokenMetadataByAddresses）
      const BATCH_SIZE = 200;
      const all = [];
      for (let i = 0; i < addresses.length; i += BATCH_SIZE) {
        const { data, error } = await this.supabase
          .from('experiment_tokens')
          .select('token_address, token_symbol, created_at, raw_api_data, creator_address, platform')
          .eq('experiment_id', experimentId)
          .in('token_address', addresses.slice(i, i + BATCH_SIZE));
        if (error) throw error;
        if (data) all.push(...data);
      }
      return all;
    } catch (error) {
      this.logger.error('DataService', '恢复持仓元数据查询失败:', { details: error });
      return [];
    }
  }

  /**
   * 获取代币数据的实际实验ID（回测实验使用源实验ID）
   * @private
   * @param {string} experimentId - 实验ID
   * @returns {Promise<string>} 目标实验ID
   */
  async _getTargetExperimentIdForTokens(experimentId) {
    try {
      const { data: expConfig, error } = await this.supabase
        .from('experiments')
        .select('config')
        .eq('id', experimentId)
        .single();

      if (error || !expConfig) {
        return experimentId;
      }

      let config = expConfig.config;
      if (typeof config === 'string') {
        config = JSON.parse(config);
      }

      if (config?.backtest?.sourceExperimentId) {
        return config.backtest.sourceExperimentId;
      }

      return experimentId;
    } catch (error) {
      this.logger.error('DataService', `[getTokens] 判断源实验ID失败: ${error.message}`, { details: error });
      return experimentId;
    }
  }

  /**
   * 单次查询获取代币列表
   * @private
   */
  async _getTokensSingleQuery(experimentId, options, offset, limit) {
    try {
      // 轻列模式（view=light）：消费方（token-returns 页）只读以下小字段；
      // select('*') 会拉 raw_api_data 等大列（~1.4KB/行，万行 ≈ 14MB、27.8MB 响应、30s+）。
      // 注意只列真实列——token_category/涨幅等是 getFormattedTokens 合并 token_profiles
      // 后才出现的字段，不是表列；manual_sell_locked=停止卖出锁态（2026-10-22 手动操作批）；
      // manual_buy_locked=禁止买入锁态（2026-10-29 手动操作批）
      const LIGHT_COLUMNS = 'token_address, token_symbol, platform, data_source, human_judges, status, manual_sell_locked, manual_buy_locked';
      let query = this.supabase
        .from('experiment_tokens')
        .select(options.light ? LIGHT_COLUMNS : '*')
        .eq('experiment_id', experimentId);

      // 状态筛选
      if (options.status) {
        query = query.eq('status', options.status);
      }

      // 排序
      const sortBy = options.sortBy || 'discovered_at';
      const sortOrder = options.sortOrder || 'desc';
      query = query.order(sortBy, { ascending: sortOrder === 'asc' });

      // 分页
      query = query.range(offset, offset + limit - 1);

      const { data, error } = await query;

      if (error) {
        // 如果表不存在，返回空数组
        if (error.code === '42P01') {
          return [];
        }
        throw error;
      }

      return data || [];

    } catch (error) {
      this.logger.error('DataService', '获取代币列表失败:', { details: error });
      return [];
    }
  }

  /**
   * 获取格式化的代币数据（用于前端API）
   * @param {string} experimentId - 实验ID
   * @param {Object} options - 查询选项
   * @returns {Promise<Object>} 格式化的响应数据
   */
  async getFormattedTokens(experimentId, options = {}) {
    const tokens = await this.getTokens(experimentId, options);

    // 合并代币分类 + 涨幅（token_profiles 全局表，offline/online 皆可写；涨幅自 bsc-v2 起由分类管线产出）
    const profileMap = await this.getTokenProfilesByAddresses(tokens.map(t => t.token_address).filter(Boolean));
    for (const t of tokens) {
      const p = profileMap.get(t.token_address);
      if (p) {
        t.token_category = p.category;
        t.peak_mcap_usd = p.peak_mcap_usd;
        t.max_change_percent = p.max_change_percent ?? null;
        t.final_change_percent = p.final_change_percent ?? null;
      }
    }

    // 统计各状态数量
    const stats = {
      total: tokens.length,
      monitoring: tokens.filter(t => t.status === 'monitoring').length,
      bought: tokens.filter(t => t.status === 'bought').length,
      exited: tokens.filter(t => t.status === 'exited').length
    };

    return {
      success: true,
      // 注意：不再同时返回 data（同一数组的第二份序列化曾让响应体翻倍，
      // 27.8MB 里 14.4MB 是 data 拷贝；所有前端消费者均读 tokens 键）
      tokens: tokens,
      count: tokens.length,
      stats: stats,
      metadata: {
        experimentId,
        timestamp: new Date().toISOString(),
        filters: options
      }
    };
  }

  /**
   * 按地址批量查询代币分类（token_profiles，token_address 全局 PK）
   * @param {string[]} addresses - 代币地址列表
   * @returns {Promise<Map<string, Object>>} token_address → { category, peak_mcap_usd, classifier_version }
   */
  async getTokenProfilesByAddresses(addresses) {
    if (!addresses || addresses.length === 0) return new Map();
    try {
      const map = new Map();
      const BATCH_SIZE = 200; // 同上：.in 批量 500 会 UND_ERR_HEADERS_OVERFLOW
      const batches = [];
      for (let i = 0; i < addresses.length; i += BATCH_SIZE) {
        batches.push(addresses.slice(i, i + BATCH_SIZE));
      }
      // 批次并行（万级地址串行 50 批 = 50 个 VPN 往返）
      const results = await this._mapLimit(batches, DB_BATCH_CONCURRENCY, async (batch) => {
        const { data, error } = await this.supabase
          .from('token_profiles')
          .select('token_address, category, peak_mcap_usd, max_change_percent, final_change_percent, classifier_version')
          .in('token_address', batch);
        if (error) throw error;
        return data || [];
      });
      for (const rows of results) {
        for (const r of rows) map.set(r.token_address, r);
      }
      return map;
    } catch (error) {
      this.logger.error('DataService', '查询代币分类失败:', { details: error });
      return new Map();
    }
  }

  /**
   * 获取单个代币详情
   * @param {string} experimentId - 实验ID
   * @param {string} tokenAddress - 代币地址
   * @returns {Promise<Object|null>} 代币详情
   */
  async getToken(experimentId, tokenAddress) {
    try {
      // 🔥 对于回测实验，使用源实验的代币数据
      const targetExperimentId = await this._getTargetExperimentIdForTokens(experimentId);

      const { data, error } = await this.supabase
        .from('experiment_tokens')
        .select('*')
        .eq('experiment_id', targetExperimentId)
        .eq('token_address', tokenAddress)
        .single();

      if (error) {
        if (error.code === 'PGRST116') {
          return null;
        }
        throw error;
      }

      return data;

    } catch (error) {
      this.logger.error('DataService', '获取代币详情失败:', { details: error });
      return null;
    }
  }

  /**
   * 获取代币列表（包含信号标记）
   * 从 experiment_tokens 表获取所有代币，同时关联 strategy_signals 表标记哪些代币有交易信号
   * @param {string} experimentId - 实验ID
   * @returns {Promise<Object>} 代币列表及信号信息
   */
  async getTokensWithSignals(experimentId) {
    try {
      // 检查是否是回测实验，如果是则使用源实验的代币列表
      let dataExperimentId = experimentId;
      const { data: experiment } = await this.supabase
        .from('experiments')
        .select('config')
        .eq('id', experimentId)
        .single();

      if (experiment?.config?.backtest?.sourceExperimentId) {
        dataExperimentId = experiment.config.backtest.sourceExperimentId;
        this.logger.info('DataService', `getTokensWithSignals: 回测实验 ${experimentId}，使用源实验 ${dataExperimentId} 的代币列表`);
      }

      // 获取所有代币
      const tokens = await this.getTokens(dataExperimentId, { limit: 10000 });

      // 获取所有信号（使用源实验的信号）
      const signals = await this.getSignals(dataExperimentId, { limit: 10000 });

      // 统计每个代币的信号数量
      const tokenSignalMap = new Map();
      for (const signal of signals) {
        const addr = signal.tokenAddress;
        if (!tokenSignalMap.has(addr)) {
          tokenSignalMap.set(addr, {
            total: 0,
            buy: 0,
            sell: 0
          });
        }
        const stats = tokenSignalMap.get(addr);
        stats.total++;
        if (signal.signalType === 'BUY') stats.buy++;
        if (signal.signalType === 'SELL') stats.sell++;
      }

      // 组合数据
      const tokensWithSignals = tokens.map(token => {
        const signalStats = tokenSignalMap.get(token.token_address) || { total: 0, buy: 0, sell: 0 };
        return {
          token_address: token.token_address,
          token_symbol: token.token_symbol || token.raw_api_data?.symbol || 'Unknown',
          address: token.token_address,  // 兼容旧字段名
          symbol: token.token_symbol || token.raw_api_data?.symbol || 'Unknown',  // 兼容旧字段名
          status: token.status,
          discovered_at: token.discovered_at,
          discoveredAt: token.discovered_at,  // 兼容旧字段名
          hasSignals: signalStats.total > 0,
          signalCount: signalStats.total,
          buySignalCount: signalStats.buy,
          sellSignalCount: signalStats.sell,
          raw_api_data: token.raw_api_data
        };
      });

      // 按发现时间倒序排序
      tokensWithSignals.sort((a, b) => new Date(b.discoveredAt) - new Date(a.discoveredAt));

      return {
        success: true,
        data: tokensWithSignals,
        count: tokensWithSignals.length
      };

    } catch (error) {
      this.logger.error('DataService', '获取代币列表（含信号）失败:', { details: error });
      return {
        success: false,
        error: error.message,
        data: [],
        count: 0
      };
    }
  }

  /**
   * 获取代币统计（关联交易数据）
   * @param {string} experimentId - 实验ID
   * @returns {Promise<Object>} 统计数据
   */
  async getTokenStats(experimentId) {
    try {
      // 获取所有代币
      const tokens = await this.getTokens(experimentId, { limit: 10000 });

      // 获取所有交易
      const trades = await this.getTrades(experimentId, { limit: 10000 });

      // 为每个代币统计交易次数
      const tokenTradeStats = {};
      trades.forEach(trade => {
        const addr = trade.tokenAddress;
        if (!tokenTradeStats[addr]) {
          tokenTradeStats[addr] = { buyCount: 0, sellCount: 0 };
        }
        if (trade.direction === 'buy') tokenTradeStats[addr].buyCount++;
        if (trade.direction === 'sell') tokenTradeStats[addr].sellCount++;
      });

      // 组合数据
      const tokensWithStats = tokens.map(token => ({
        ...token,
        tradeCount: (tokenTradeStats[token.token_address]?.buyCount || 0) +
                     (tokenTradeStats[token.token_address]?.sellCount || 0),
        buyCount: tokenTradeStats[token.token_address]?.buyCount || 0,
        sellCount: tokenTradeStats[token.token_address]?.sellCount || 0
      }));

      // 计算总体统计
      return {
        total: tokensWithStats.length,
        monitoring: tokensWithStats.filter(t => t.status === 'monitoring').length,
        bought: tokensWithStats.filter(t => t.status === 'bought').length,
        exited: tokensWithStats.filter(t => t.status === 'exited').length,
        buyRate: tokens.length > 0 ? (tokensWithStats.filter(t => t.status === 'bought').length / tokens.length * 100).toFixed(1) : '0',
        tokens: tokensWithStats
      };

    } catch (error) {
      this.logger.error('DataService', '获取代币统计失败:', { details: error });
      return {
        total: 0,
        monitoring: 0,
        bought: 0,
        exited: 0,
        buyRate: '0',
        tokens: []
      };
    }
  }

  /**
   * 获取拒绝信号统计
   * @param {string} experimentId - 实验ID
   * @returns {Promise<Object>} 拒绝统计数据
   */
  async getRejectionStats(experimentId) {
    try {
      // 获取所有信号（在JavaScript中过滤，因为Supabase JSONB查询不稳定）
      const { data, error } = await this.supabase
        .from('strategy_signals')
        .select('id, metadata, reason')
        .eq('experiment_id', experimentId);

      if (error) throw error;

      const byReason = {};
      let totalRejected = 0;

      if (data && data.length > 0) {
        // 过滤出被拒绝的信号
        const rejectedSignals = data.filter(signal =>
          signal.metadata?.execution_status === 'failed'
        );

        totalRejected = rejectedSignals.length;

        for (const signal of rejectedSignals) {
          let reason = signal.metadata?.execution_reason || signal.reason || '未知原因';

          // 简化和分类拒绝原因
          const category = this._categorizeRejectionReason(reason);
          byReason[category] = (byReason[category] || 0) + 1;
        }
      }

      return {
        totalRejected,
        byReason
      };

    } catch (error) {
      this.logger.error('DataService', '获取拒绝统计失败:', { details: error });
      return {
        totalRejected: 0,
        byReason: {}
      };
    }
  }

  /**
   * 分类拒绝原因
   * @private
   * @param {string} reason - 原始拒绝原因
   * @returns {string} 分类后的原因
   */
  _categorizeRejectionReason(reason) {
    if (!reason) return '未知原因';

    const r = reason.toLowerCase();

    if (r.includes('negative_dev') || r.includes('负面dev')) return 'Dev钱包负面';
    if (r.includes('黑名单') || r.includes('blacklist')) return '黑/白名单检查';
    if (r.includes('早期参与者') || r.includes('pretrader') || r.includes('volumepermin') || r.includes('countpermin') || r.includes('highvaluepermin')) {
      return '早期参与者指标';
    }
    if (r.includes('dev持仓') || r.includes('devholding')) return 'Dev持仓超标';
    if (r.includes('大额持仓') || r.includes('maxholding') || r.includes('largeholding')) return '大额持仓超标';
    if (r.includes('预检查失败')) return '预检查失败';

    // 如果原始原因比较短，直接使用
    if (reason.length < 30) return reason;

    return '其他原因';
  }

  /**
   * 获取实验的叙事分析数据
   * @param {string} experimentId - 实验ID
   * @param {Object} options - { addresses?: string[] } 传入即走地址子集模式（POST /narrative）
   * @returns {Promise<Object>} 叙事数据
   */
  async getExperimentNarratives(experimentId, options = {}) {
    try {
      // 对于回测实验，使用源实验的代币数据
      const targetExperimentId = await this._getTargetExperimentIdForTokens(experimentId);

      // 地址子集模式（POST /narrative，token-returns 页按 trades 地址取）：
      // 有交易的代币（几百）远少于实验全集（万级 token 回测源实验全量拉取
      // 要 ~110 个串行 VPN 往返，2026-10-09 实测 474s）。
      // 传空数组 = 明确的空子集，直接返回空（落全量路径会把上万 token 白拉一遍）
      if (Array.isArray(options.addresses) && options.addresses.length === 0) {
        return {
          success: true,
          data: [],
          count: 0,
          stats: {
            total_tokens: 0, narrative_tokens: 0,
            high_quality_count: 0, mid_quality_count: 0,
            low_quality_count: 0, unrated_count: 0, avg_max_change: 0
          }
        };
      }
      const addressFilter = Array.isArray(options.addresses)
        ? [...new Set(options.addresses.filter(a => typeof a === 'string' && a))]
        : null;

      // 轻量列查询：只取本接口用到的字段，不拉 raw_api_data 等大列。
      // （走 getTokens(select *) 时 6161 行 ≈17MB、接口 17s+，页面叙事列长时间显示 "-"）
      const TOKEN_LIGHT_COLUMNS = 'token_address, token_symbol, platform, blockchain, discovered_at, human_judges';

      let tokens;
      if (addressFilter && addressFilter.length > 0) {
        // 子集路径：按地址批查 experiment_tokens（200/批并行）
        const tokenBatches = [];
        for (let i = 0; i < addressFilter.length; i += 200) {
          tokenBatches.push(addressFilter.slice(i, i + 200));
        }
        const pages = await this._mapLimit(tokenBatches, DB_BATCH_CONCURRENCY, async (batch) => {
          const { data, error } = await this.supabase
            .from('experiment_tokens')
            .select(TOKEN_LIGHT_COLUMNS)
            .eq('experiment_id', targetExperimentId)
            .in('token_address', batch);
          if (error) {
            if (error.code === '42P01') return []; // 表不存在：与 getTokens 行为一致，返回空
            throw error;
          }
          return data || [];
        });
        tokens = pages.flat();
      } else {
        // 实验级全量（GET /narrative，narrative/signal-stats/tokens 页的评级分布统计语义）。
        // 分页按轮并发（万级 token 串行 10+ 页 = 10+ 个串行往返）：每轮并发拉
        // DB_BATCH_CONCURRENCY 页，出现短页（<1000）即到尾，其后空页无害
        tokens = [];
        let offset = 0;
        let done = false;
        while (!done) {
          const offsets = [];
          for (let i = 0; i < DB_BATCH_CONCURRENCY; i++) offsets.push(offset + i * 1000);
          const pages = await this._mapLimit(offsets, DB_BATCH_CONCURRENCY, async (off) => {
            const { data: pageTokens, error: pageError } = await this.supabase
              .from('experiment_tokens')
              .select(TOKEN_LIGHT_COLUMNS)
              .eq('experiment_id', targetExperimentId)
              .range(off, off + 999);
            if (pageError) {
              if (pageError.code === '42P01') return []; // 表不存在：与 getTokens 行为一致，返回空
              throw pageError;
            }
            return pageTokens || [];
          });
          for (const p of pages) {
            tokens.push(...p);
            if (p.length < 1000) done = true;
          }
          offset += offsets.length * 1000;
        }
      }

      // 涨幅来自 token_profiles（分类管线产出，bsc-v2 起）。注意用原始大小写地址查 map
      // （token_profiles 键 = experiment_tokens 原值；下方 narrative 查询才转小写）。
      const profileMap = await this.getTokenProfilesByAddresses(tokens.map(t => t.token_address));

      if (tokens.length === 0) {
        return {
          success: true,
          data: [],
          count: 0,
          stats: {
            total_tokens: 0,
            narrative_tokens: 0,
            high_quality_count: 0,
            mid_quality_count: 0,
            low_quality_count: 0,
            unrated_count: 0,
            avg_max_change: 0
          }
        };
      }

      // 转换为小写地址，因为 token_narrative 表的 token_address 存储为小写
      const addresses = tokens.map(t => t.token_address.toLowerCase());

      // 分批查询叙事数据（避免 URL 过长导致 414 错误）
      // 列裁剪：Jev 迁移后 jev_prompt 列携带 state+questions 全文（最大 ~70k 字符），
      // 批量接口只消费 *_result 与 jev_raw_output，select * 会把上百行 × 数十 k 的
      // prompt 全文拉回来（getTokens 17MB/17s 的同款教训）；详情页 prompt 展示走
      // /api/narrative/result。2026-10-24 列名重构：stage1/2/3 → 评估链语义名，
      // legacy_* 段 raw 无读点不拉（新行恒 null，历史行=同 Jev 响应拷贝）
      const NARRATIVE_LIGHT_COLUMNS = [
        'token_address', 'analyzed_at', 'is_valid', 'prompt_version',
        'token_category',
        'pre_check_result', 'prestage_result', 'prestage_raw_output',
        'event_result', 'jev_raw_output',
        'event_score_result',
        'relation_result',
        'final_result',
      ].join(',');
      const batchSize = 200;
      const narrativeBatches = [];
      for (let i = 0; i < addresses.length; i += batchSize) {
        narrativeBatches.push(addresses.slice(i, i + batchSize));
      }
      // 批次并行（万级地址串行 50 批 = 50 个串行 VPN 往返）
      const narrativePages = await this._mapLimit(narrativeBatches, DB_BATCH_CONCURRENCY, async (batch) => {
        const { data: batchNarratives, error: batchError } = await this.supabase
          .from('token_narrative')
          .select(NARRATIVE_LIGHT_COLUMNS)
          .in('token_address', batch);

        if (batchError) {
          this.logger.error('DataService', '获取叙事数据失败:', { details: batchError });
          throw batchError;
        }

        return batchNarratives || [];
      });

      const narratives = narrativePages.flat();

      // 构建叙事数据映射（键使用小写地址，保留最新的记录）
      const narrativeMap = new Map();
      for (const narrative of (narratives || [])) {
        const addr = narrative.token_address.toLowerCase();
        const existing = narrativeMap.get(addr);
        // 如果没有记录，或者新记录的 analyzed_at 更新，则替换
        if (!existing || new Date(narrative.analyzed_at) > new Date(existing.analyzed_at)) {
          narrativeMap.set(addr, narrative);
        }
      }

      this.logger.info('DataService', `[getExperimentNarratives] narrativeMap.size=${narrativeMap.size}`);

      // 组合数据：只返回有叙事数据的代币
      const combinedData = tokens
        .filter(token => narrativeMap.has(token.token_address.toLowerCase()))
        .map(token => {
          const narrative = narrativeMap.get(token.token_address.toLowerCase());

          // 使用统一结果生成模块构建 llmAnalysis
          const llmAnalysis = buildLLMAnalysis(narrative);
          const rating = llmAnalysis?.summary?.numericRating ?? null;

          return {
            token_address: token.token_address,
            token_symbol: token.token_symbol || 'Unknown',
            platform: token.platform || 'fourmeme',
            blockchain: token.blockchain || 'bsc',
            discovered_at: token.discovered_at,
            narrative: {
              rating: rating,
              analyzed_at: narrative.analyzed_at,
              // 叙事分类（deriveTokenCategory：'event:<A~W>' 或 prestage 三类；null=precheck fail/no_data）
              token_category: narrative.token_category ?? null,
              // C88 超级IP两标签（2026-10-18 CZ 出书簇）：NARRATIVE_LIGHT_COLUMNS 已含
              // event/event_score 列零额外查询，superip-labels 零列推导；1/0/null 三态
              ...deriveSuperIpLabels(narrative.event_result, narrative.event_score_result),
              llmAnalysis: llmAnalysis
            },
            human_judge: token.human_judges || null,
            max_change_percent: profileMap.get(token.token_address)?.max_change_percent ?? null,
            // 涨幅面板 additive 两键（2026-10-18 叙事结果页展开明细用；profileMap 已取回零额外查询）
            final_change_percent: profileMap.get(token.token_address)?.final_change_percent ?? null,
            peak_mcap_usd: profileMap.get(token.token_address)?.peak_mcap_usd ?? null
          };
        });

      // 计算统计数据
      const stats = {
        total_tokens: tokens.length,
        narrative_tokens: combinedData.length,
        high_quality_count: combinedData.filter(d => d.narrative.rating === 3).length,
        mid_quality_count: combinedData.filter(d => d.narrative.rating === 2).length,
        low_quality_count: combinedData.filter(d => d.narrative.rating === 1).length,
        unrated_count: combinedData.filter(d => d.narrative.rating === 9).length
      };

      // 计算平均最大涨幅（只统计有值的）
      const validMaxChanges = combinedData
        .map(d => d.max_change_percent)
        .filter(v => v !== null && v !== undefined && !isNaN(v));
      stats.avg_max_change = validMaxChanges.length > 0
        ? (validMaxChanges.reduce((a, b) => a + b, 0) / validMaxChanges.length).toFixed(2)
        : 0;

      return {
        success: true,
        data: combinedData,
        count: combinedData.length,
        stats: stats
      };

    } catch (error) {
      this.logger.error('DataService', '获取实验叙事数据失败:', { details: error });
      return {
        success: false,
        error: error.message,
        data: [],
        count: 0,
        stats: {
          total_tokens: 0,
          narrative_tokens: 0,
          high_quality_count: 0,
          mid_quality_count: 0,
          low_quality_count: 0,
          unrated_count: 0,
          avg_max_change: 0
        }
      };
    }
  }
}

module.exports = { ExperimentDataService };
