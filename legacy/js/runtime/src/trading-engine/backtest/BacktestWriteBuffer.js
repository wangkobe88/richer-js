/**
 * 回测批量写入缓冲区
 * 将信号、交易、快照的逐条 DB 写入改为每轮结束时批量 flush
 */

const BATCH_INSERT_LIMIT = 500;
// T253（2026-11-28）：strategy_signals 每批 100 行（单行 metadata 20~30KB——T245 起全量
// 因子表落库 + 门层五段恒在场；500 行/批≈12~15MB 单请求）。
// ⚠归因更正：本行当初作为「段边界 flush『批量插入 strategy_signals 失败: 请求超时
// （超过 72 秒）』+ 并发更新 fetch failed」的修复提交（227b78c1），**第三轮对拍（100 行/批）
// 挂在同一位置=该归因不成立**——服务端对新旧形状插入均 0.3~0.4s（curl 探测）。真根因=
// 回放主循环纯微任务链饿死事件循环（挂起的 fetch/定时器排不上，首次让出时集中超时），
// 修复在 core/replay-yield.js + BacktestEngine 主循环让出点。100 行/批保留为无害加固
// （单请求体更小、降级单条时的坏行爆炸半径更小），不是根因修复。其余轻行表维持 500。
const BATCH_INSERT_LIMIT_BY_TABLE = Object.freeze({ strategy_signals: 100 });
const batchLimitFor = (table) => BATCH_INSERT_LIMIT_BY_TABLE[table] || BATCH_INSERT_LIMIT;

// ── 写库瞬断重试与并发帽（2026-12-20 回测并发化 A）──
// 事故（t432ctl，MAX_CONCURRENT=2）：并发 flush 时 _batchSignalUpdates 把 200~480 条
// PATCH 一次性 Promise.all 打出去（无并发帽、无重试），叠加另一回测进程的并发写入后
// supabase-js 返回 fetch failed → 信号 metadata 更新丢 17/21/74 条、ERROR≠0 判失败。
// 修复：信号更新改有界并发 worker pool；所有写库调用统一走瞬断退避重试——重试成功只在
// 中间态记 WARN（不污染完整性三条的 ERROR 计数），最终失败才记 ERROR（口径不变）。
// 确定性 DB 错误（22xxx/23xxx/PGRST 等约束或类型错误）不重试，_batchInsert 仍按原路径
// 降级逐条定位坏行。
const DEFAULT_DB_WRITE_MAX_ATTEMPTS = 4;      // 1 次初试 + 3 次退避重试
const DEFAULT_DB_WRITE_RETRY_BASE_MS = 500;   // 500 / 1000 / 2000ms
const MAX_DB_WRITE_RETRY_DELAY_MS = 4000;
const DEFAULT_SIGNAL_UPDATE_CONCURRENCY = 8;

const _sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 是否瞬断（可重试）错误：网络/fetch/超时/5xx/429；PostgreSQL 22xxx/23xxx 与
 * PGRST 确定性错误不重试（重试只会重复失败并刷日志）。
 */
function isTransientDbError(err) {
  if (!err) return false;
  const msg = String(err.message || err);
  const code = err.code != null ? String(err.code) : '';
  const status = Number(err.status || err.statusCode || 0);
  if (/^(22|23)/.test(code)) return false;
  if (/^PGRST/.test(code) && !/timeout/i.test(msg)) return false;
  if (code === '57014') return true;
  if (status === 408 || status === 425 || status === 429 || (status >= 500 && status < 600)) return true;
  if (/fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENOTFOUND|socket hang up|UND_ERR|aborted|network|请求超时|超过 72 秒|timeout|timed out/i.test(msg)) return true;
  return false;
}

class BacktestWriteBuffer {
  constructor(supabase, logger, opts = {}) {
    this._supabase = supabase;
    this._logger = logger;
    const maxAttempts = Number(opts.dbWriteMaxAttempts);
    this._dbWriteMaxAttempts = Number.isInteger(maxAttempts) && maxAttempts > 0
      ? maxAttempts : DEFAULT_DB_WRITE_MAX_ATTEMPTS;
    const retryBase = Number(opts.dbWriteRetryBaseMs);
    this._dbWriteRetryBaseMs = Number.isFinite(retryBase) && retryBase >= 0
      ? retryBase : DEFAULT_DB_WRITE_RETRY_BASE_MS;
    const conc = Number(opts.signalUpdateConcurrency);
    this._signalUpdateConcurrency = Number.isInteger(conc) && conc > 0
      ? conc : DEFAULT_SIGNAL_UPDATE_CONCURRENCY;

    this._pendingSignalInserts = [];
    this._pendingTradeInserts = [];
    this._pendingSnapshotInserts = [];
    this._pendingSignalUpdates = []; // { signalId, updateData }
    // T240 修复（2026-11-27 bt-v328 29/570 信号初始键丢失案，前身 bt-v274 27/900）：
    // 每信号累计全量 metadata——insert 与所有 update 的键在此持续合并，跨批 flush 后
    // 的 update 仍携带初始键（supabase update 整列覆盖，部分键会把 insert 已落库的
    // price/strategyId/strategyName/signalGate 抹掉）。Map 随 buffer 实例生命周期
    // （单次回测 ~千级信号 × 数 KB = MB 级，可接受）
    this._signalMetaAcc = new Map(); // signalId → 累计全量 metadata
    this._pendingTokenInserts = [];           // experiment_tokens INSERT 行（P1-3）
    this._pendingTokenStatusUpdates = [];     // { experimentId, tokenAddress, status }（P1-3，按入队序重放）
    this._flushChain = null;                  // inflight flush promise（串行化用，见 flush）
  }

  /**
   * 添加信号插入记录
   * @param {Object} dbData - toDatabaseFormat() 的输出
   */
  addSignalInsert(dbData) {
    this._pendingSignalInserts.push(dbData);
    // 播种累计器（insert 键为基底；理论不可达的 update-先到场景键序保留 update 优先）
    if (dbData && dbData.id && dbData.metadata) {
      const prev = this._signalMetaAcc.get(dbData.id) || {};
      this._signalMetaAcc.set(dbData.id, { ...dbData.metadata, ...prev });
    }
  }

  /**
   * 添加交易插入记录
   * @param {Object} dbData - toDatabaseFormat() 的输出
   */
  addTradeInsert(dbData) {
    this._pendingTradeInserts.push(dbData);
  }

  /**
   * 添加快照插入记录
   * @param {Object} snapshotData
   */
  addSnapshotInsert(snapshotData) {
    this._pendingSnapshotInserts.push(snapshotData);
  }

  /**
   * 添加 experiment_tokens INSERT 记录（P1-3，bc4f756e 性能案）：行形状由引擎侧
   * 构造（镜像 ExperimentDataService.saveToken 的字段组装；material_id 提取省略
   * ——回放 raw_api_data 无 URL 字段，提取恒 null）。flush 与其他 INSERT 同段并行
   */
  addTokenInsert(dbData) {
    this._pendingTokenInserts.push(dbData);
  }

  /**
   * 添加 token 状态更新（P1-3）：{ experimentId, tokenAddress, status }。
   * flush 末段按入队序串行重放（同 token 可能 monitoring→bought→sold→bought
   * 多轮迁移，乱序/并行会丢中间态）
   */
  addTokenStatusUpdate(entry) {
    this._pendingTokenStatusUpdates.push(entry);
  }

  /**
   * 添加信号更新（替代逐条 _directUpdateSignal 的即时写入）
   * 同一个 signalId 的多次更新会被合并；update 的 metadata 与尚未 flush 的
   * insert 行 metadata 深合并（supabase update 整列覆盖，部分键会把 insert 时
   * 写入的 price/strategyId/strategyName 等丢掉）
   * @param {string} signalId
   * @param {Object} updateData
   */
  addSignalUpdate(signalId, updateData) {
    // 与 insert 缓冲中的原始 metadata 合并（update 键优先；toDatabaseFormat 的
    // metadata 恒为对象）
    if (updateData.metadata) {
      const insertRow = this._pendingSignalInserts.find(r => r.id === signalId);
      if (insertRow && insertRow.metadata) {
        const merged = { ...insertRow.metadata, ...updateData.metadata };
        insertRow.metadata = merged;
        updateData = { ...updateData, metadata: { ...merged } };
      }
      // 累计器合并（跨批关键：insert 已 flush 后 insertRow 找不到，累计器仍持有
      // insert 时播种的初始键 → 本 update 发出全量 metadata，整列覆盖无丢失）
      const acc = this._signalMetaAcc.get(signalId) || {};
      const mergedAcc = { ...acc, ...updateData.metadata };
      this._signalMetaAcc.set(signalId, mergedAcc);
      updateData = { ...updateData, metadata: { ...mergedAcc } };
    }

    const existing = this._pendingSignalUpdates.find(u => u.signalId === signalId);
    if (existing) {
      // 合并：新数据覆盖旧数据，metadata 深度合并
      if (updateData.metadata && existing.updateData.metadata) {
        existing.updateData = {
          ...existing.updateData,
          ...updateData,
          metadata: { ...existing.updateData.metadata, ...updateData.metadata }
        };
      } else {
        existing.updateData = { ...existing.updateData, ...updateData };
      }
    } else {
      this._pendingSignalUpdates.push({ signalId, updateData: { ...updateData } });
    }
  }

  /**
   * 获取待处理数量
   */
  get pendingCount() {
    return this._pendingSignalInserts.length
      + this._pendingTradeInserts.length
      + this._pendingSnapshotInserts.length
      + this._pendingSignalUpdates.length
      + this._pendingTokenInserts.length
      + this._pendingTokenStatusUpdates.length;
  }

  /**
   * 批量刷新所有缓冲数据到数据库（P4c 异步化，2026-10-12 perf5 画像）
   *
   * perf5 定因：回放主循环每 5000 ticks 段边界同步 await flush，96 次等待共
   * 254.9s ≈ 有效回放墙钟 25%。本方法改为 swap-then-write：调用点可
   * fire-and-forget（引擎段边界已切，见 BacktestEngine），DB 写入与回放并行。
   *
   * 两道防线：
   * - 串行化：并发 flush 排队（while 等 inflight）——批与批之间保持
   *   「signals INSERT → 其余 → updates → token status」全序，DB 慢于生产时
   *   退化为背压等待（与旧同步语义等价，故障窗不再放大）
   * - swap：开头同步摘走全部 pending 数组再写库。主循环此后的新 add 落在新
   *   数组进下一批，与本批无竞争。旧版「flush 期间 add 的行在尾部清空时被
   *   丢弃」窗口在旧同步 await 调用序下不可达；swap 使其在任何调用序下
   *   structurally 不可达
   *
   * insert/update 同批性前提（已核实，勿破坏）：引擎 _advanceDebouncer 每 tick
   * drain inflight 评估，signal 的 insert+update 恒同 tick 入队 → 进同一
   * pending 批 → addSignalUpdate 的「合并进 pending insert 行」锚点不受 swap
   * 影响（跨批分离 = update 部分键覆盖丢 metadata，理论不可达形状）
   *
   * @param {string} experimentId - 用于日志
   * @returns {Promise<Object>} flush 结果统计（await 返回 = 本调用时点的全部
   *   pending 连同此前 inflight 批已写完——尾部/停机点依赖此语义收尾）
   */
  async flush(experimentId) {
    // 串行化：等 inflight 批完成（正常时早已完成零等待）
    while (this._flushChain) await this._flushChain;

    // 同步 swap：摘走当前全部 pending（微秒级，无 await）
    const batch = {
      signalInserts: this._pendingSignalInserts,
      tradeInserts: this._pendingTradeInserts,
      snapshotInserts: this._pendingSnapshotInserts,
      signalUpdates: this._pendingSignalUpdates,
      tokenInserts: this._pendingTokenInserts,
      tokenStatusUpdates: this._pendingTokenStatusUpdates,
    };
    this._pendingSignalInserts = [];
    this._pendingTradeInserts = [];
    this._pendingSnapshotInserts = [];
    this._pendingSignalUpdates = [];
    this._pendingTokenInserts = [];
    this._pendingTokenStatusUpdates = [];

    let release;
    this._flushChain = new Promise(r => { release = r; });
    try {
      return await this._doFlush(batch, experimentId);
    } finally {
      release();
      this._flushChain = null;
    }
  }

  /**
   * 实际写库（flush 摘走的批快照上执行；数组引用全部来自 batch，不触碰
   * this._pending* —— 与主循环后续 add 无共享可变状态）
   * @private
   */
  async _doFlush(batch, experimentId) {
    const _flushT0 = Date.now();
    const stats = {
      signalsInserted: 0,
      tradesInserted: 0,
      snapshotsInserted: 0,
      signalsUpdated: 0,
      analysesUpserted: 0,
      tokensInserted: 0,
      tokenStatusUpdated: 0,
      durationMs: 0,
      errors: []
    };

    // 第一阶段：信号先落库（trades.signal_id 外键引用
    // strategy_signals，并行发出时 trades 请求可能先到 → FK 23503 整批丢弃，
    // 降级单条也在同一竞态窗口内失败——必须等 signals INSERT 完成后再插其余）
    if (batch.signalInserts.length > 0) {
      stats.signalsInserted = await this._batchInsert(
        'strategy_signals',
        batch.signalInserts,
        experimentId
      );
    }

    // 第二阶段：其余 INSERT 并行执行（表间无外键依赖）
    const insertTasks = [];

    // 批量插入交易
    if (batch.tradeInserts.length > 0) {
      insertTasks.push(this._batchInsert(
        'trades',
        batch.tradeInserts,
        experimentId
      ).then(count => { stats.tradesInserted = count; }));
    }

    // 批量插入快照
    if (batch.snapshotInserts.length > 0) {
      insertTasks.push(this._batchInsert(
        'portfolio_snapshots',
        batch.snapshotInserts,
        experimentId
      ).then(count => { stats.snapshotsInserted = count; }));
    }

    // 批量插入 experiment_tokens 行（P1-3；experiment_id FK 指向早已存在的实验行，
    // 与其他表无依赖，同段并行；状态 UPDATE 在末段等 INSERT 完成后按序重放）
    if (batch.tokenInserts.length > 0) {
      insertTasks.push(this._batchInsert(
        'experiment_tokens',
        batch.tokenInserts,
        experimentId
      ).then(count => { stats.tokensInserted = count; }));
    }

    await Promise.all(insertTasks);

    // 第三阶段：信号更新（必须等 INSERT 完成，否则 UPDATE 找不到记录）
    if (batch.signalUpdates.length > 0) {
      const count = await this._batchSignalUpdates(batch.signalUpdates, experimentId);
      stats.signalsUpdated = count;
    }

    // 第四阶段：token 状态更新——按入队序串行重放（同 token 多轮迁移保序；
    // 且必须等 experiment_tokens INSERT 落地，否则 UPDATE 空匹配）
    if (batch.tokenStatusUpdates.length > 0) {
      stats.tokenStatusUpdated = await this._batchTokenStatusUpdates(batch.tokenStatusUpdates, experimentId);
    }

    stats.durationMs = Date.now() - _flushT0;
    if (this._logger && (stats.signalsInserted || stats.tradesInserted || stats.snapshotsInserted || stats.signalsUpdated || stats.analysesUpserted || stats.tokensInserted || stats.tokenStatusUpdated)) {
      this._logger.info(experimentId, 'BacktestWriteBuffer',
        `flush 完成 | signals=${stats.signalsInserted}, trades=${stats.tradesInserted}, snapshots=${stats.snapshotsInserted}, signalUpdates=${stats.signalsUpdated}, analyses=${stats.analysesUpserted}, tokens=${stats.tokensInserted}, tokenStatus=${stats.tokenStatusUpdated} | 用时 ${stats.durationMs}ms`);
    }

    return stats;
  }

  /**
   * 单次写库调用 + 瞬断退避重试（不抛错，返回 { ok, error, attempts }）。
   * 只有 isTransientDbError 判真的错误才重试；中间重试记 WARN，最终失败由调用方记 ERROR。
   */
  async _dbCallWithRetry(fn, { op, table, experimentId }) {
    let lastError = null;
    for (let attempt = 1; attempt <= this._dbWriteMaxAttempts; attempt++) {
      try {
        const res = await fn();
        const err = res && res.error ? res.error : null;
        if (!err) return { ok: true, error: null, attempts: attempt };
        lastError = err;
      } catch (e) {
        lastError = {
          message: e && e.message ? e.message : String(e),
          code: e && e.code,
          status: e && e.status,
        };
      }
      if (!isTransientDbError(lastError) || attempt >= this._dbWriteMaxAttempts) {
        return { ok: false, error: lastError, attempts: attempt };
      }
      if (this._logger && typeof this._logger.warn === 'function') {
        this._logger.warn(experimentId, 'BacktestWriteBuffer',
          `${op} ${table} 瞬断重试 ${attempt}/${this._dbWriteMaxAttempts}: ${lastError.message}`);
      }
      const delay = Math.min(MAX_DB_WRITE_RETRY_DELAY_MS, this._dbWriteRetryBaseMs * Math.pow(2, attempt - 1));
      if (delay > 0) await _sleep(delay);
    }
    return { ok: false, error: lastError, attempts: this._dbWriteMaxAttempts };
  }

  /**
   * 分批 INSERT（Supabase 单次 INSERT 建议不超过 500 条）。
   * 瞬断错误：批级退避重试；耗尽后不再降级逐条（网络故障逐条同样失败且放大 N 倍请求）。
   * 确定性错误：沿用原行为降级逐条定位坏行（varchar(50) 超长等）。
   */
  async _batchInsert(table, records, experimentId) {
    let inserted = 0;
    const limit = batchLimitFor(table);
    for (let i = 0; i < records.length; i += limit) {
      const batch = records.slice(i, i + limit);
      const batchNo = Math.floor(i / limit) + 1;
      const r = await this._dbCallWithRetry(
        () => this._supabase.from(table).insert(batch),
        { op: '批量插入', table, experimentId });
      if (r.ok) {
        inserted += batch.length;
        continue;
      }
      const error = r.error;
      const attemptNote = r.attempts > 1 ? `，已尝试${r.attempts}次` : '';
      if (this._logger) {
        this._logger.error(experimentId, 'BacktestWriteBuffer',
          `批量插入 ${table} 失败: ${error.message} (batch ${batchNo}${attemptNote})`);
      }
      if (isTransientDbError(error)) continue;
      // 降级为逐条插入（确定性错误：定位坏行，好行照常落库）
      for (const record of batch) {
        const sr = await this._dbCallWithRetry(
          () => this._supabase.from(table).insert([record]),
          { op: '单条插入', table, experimentId });
        if (!sr.ok) {
          if (this._logger) {
            const singleError = sr.error;
            // 诊断（T242 对比时发现）：trades 多列 varchar(50)，批内个别行超长 → 整批回退逐条后
            // 该行被丢；日志列出超 50 字符的字符串列，否则无从得知丢的是哪列哪行
            const longCols = Object.entries(record || {})
              .filter(([, v]) => typeof v === 'string' && v.length > 50)
              .map(([k, v]) => `${k}(${v.length})`);
            this._logger.error(experimentId, 'BacktestWriteBuffer',
              `单条插入 ${table} 失败: ${singleError.message}, id=${record.id}`
              + (longCols.length ? ` | 超 50 字符列: ${longCols.join(' ')}` : ''));
          }
        } else {
          inserted++;
        }
      }
    }
    return inserted;
  }

  /**
   * token 状态更新按入队序串行重放（P1-3）：逐条 UPDATE（不可并行——同 token
   * monitoring→bought→sold→bought 多轮迁移，乱序会丢中间态/终态错乱；量级
   * ~每买卖轮 2 条，串行无性能压力）。失败仅记日志不中断（与直写路径的
   * updateTokenStatus 吞错返回 false 语义一致）
   */
  async _batchTokenStatusUpdates(tokenStatusUpdates, experimentId) {
    let updated = 0;
    for (const u of tokenStatusUpdates) {
      const r = await this._dbCallWithRetry(
        () => this._supabase
          .from('experiment_tokens')
          .update({ status: u.status, updated_at: new Date().toISOString() })
          .eq('experiment_id', u.experimentId)
          .eq('token_address', u.tokenAddress),
        { op: 'token status UPDATE', table: 'experiment_tokens', experimentId });
      if (!r.ok) {
        if (this._logger) {
          this._logger.error(experimentId, 'BacktestWriteBuffer',
            `token status UPDATE 失败: ${u.tokenAddress} → ${u.status}: ${r.error.message}`);
        }
      } else {
        updated++;
      }
    }
    return updated;
  }

  /**
   * 分批 UPSERT（回迁批 4，token_position_analyses 专用）：批级 3 次退避重试
   * （500ms×attempt，对抗 fetch failed 瞬断——supabase-js 网络错误整批丢弃），
   * 耗尽后降级逐条 upsert（定位坏行：好行仍写入，与 _batchInsert 降级语义一致）
   */
  async _batchUpsert(table, records, onConflict, experimentId, maxRetries = 3) {
    let upserted = 0;
    for (let i = 0; i < records.length; i += BATCH_INSERT_LIMIT) {
      const batch = records.slice(i, i + BATCH_INSERT_LIMIT);
      const batchNo = Math.floor(i / BATCH_INSERT_LIMIT) + 1;
      let lastError = null;
      let ok = false;
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const { error } = await this._supabase
          .from(table)
          .upsert(batch, { onConflict });
        if (!error) { ok = true; break; }
        lastError = error;
        if (this._logger) {
          this._logger.error(experimentId, 'BacktestWriteBuffer',
            `批量 upsert ${table} 失败 (尝试 ${attempt}/${maxRetries}): ${error.message} (batch ${batchNo})`);
        }
        await new Promise(resolve => setTimeout(resolve, 500 * attempt));
      }
      if (ok) {
        upserted += batch.length;
        continue;
      }
      // 重试耗尽 → 降级逐条（确定性 DB 错误在此定位坏行）
      if (this._logger) {
        this._logger.error(experimentId, 'BacktestWriteBuffer',
          `批量 upsert ${table} 重试耗尽，降级单条: ${lastError ? lastError.message : 'unknown'} (batch ${batchNo})`);
      }
      for (const record of batch) {
        const { error: singleError } = await this._supabase
          .from(table)
          .upsert([record], { onConflict });
        if (singleError) {
          if (this._logger) {
            this._logger.error(experimentId, 'BacktestWriteBuffer',
              `单条 upsert ${table} 失败: ${singleError.message}, token=${record.token_address}`);
          }
        } else {
          upserted++;
        }
      }
    }
    return upserted;
  }

  /**
   * 批量信号更新（有界并发 worker pool + 瞬断重试；操作 flush 摘走的批快照，
   * 不触碰 this._pending*）。每条 updateData 是累计全量 metadata，重试幂等。
   */
  async _batchSignalUpdates(signalUpdates, experimentId) {
    let updated = 0;
    let nextIdx = 0;
    const concurrency = Math.max(1, Math.min(this._signalUpdateConcurrency, signalUpdates.length));
    const worker = async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= signalUpdates.length) return;
        const { signalId, updateData } = signalUpdates[idx];
        const r = await this._dbCallWithRetry(
          () => this._supabase.from('strategy_signals').update(updateData).eq('id', signalId),
          { op: '更新信号', table: 'strategy_signals', experimentId });
        if (r.ok) {
          updated++;
          continue;
        }
        if (this._logger) {
          this._logger.error(experimentId, 'BacktestWriteBuffer',
            `更新信号失败: ${r.error.message}, signalId=${signalId}`
            + (r.attempts > 1 ? `（已尝试${r.attempts}次）` : ''));
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return updated;
  }
}

module.exports = { BacktestWriteBuffer };
