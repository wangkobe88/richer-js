/**
 * 买前 GMGN Token API 观测采集服务（T316，2026-12-14 用户裁定）
 *
 * 定位与原则：
 * - 挂在实时引擎（FourMemeWssTradingEngine 系：virtual / live）买路径的**最末端**——
 *   全部买前拦截环节（触发/短路/节流/pointType normal 丢弃/统一门层 FP·AF·CF·BP/
 *   legacy 门/manualBuyLock）全部放行、**确认要买入且在执行下单之前**同步调一次
 *   GMGN `GET /v1/token/info`；前面任一环节拦截均绝不调用（配额最小化）。
 * - 只对虚拟实验 / 实盘实验按 `fourmemeWs.gmgnPreBuy.enabled === true` 开启；
 *   **BacktestEngine 零接线**（完全不影响回测实验）。
 * - 当前为纯观测模式（`passed: true`，fail-open 不拦买），结构化摘要（含
 *   `visiting_count`、`holder_count`、`wallet_tags_stat`、`stat` 反作弊比率、
 *   `dev`、`link`、注意力比值）与完整原始响应 `raw`（实测约 4.5KB）落入
 *   `strategy_signals.metadata.gmgnPreBuy`，供反作弊分析与后续无缝升级为买前过滤门。
 * - 与旧买腿第三层 `GmgnRiskCheckService`（legacy `gmgnCheckCondition`，与 `signalGate`
 *   互斥）刻意独立：① 不改动旧层语义与既有单测；② 不受 `extractGmgnRisk` 的
 *   「dev/wallet_tags_stat 全缺时即使 visiting_count 有值也判 not_indexed」限制——
 *   只要 GMGN 返回有效 token 对象，所有字段（含 `visiting_count` 与 `raw`）完整留存；
 *   ③ 显式硬超时竞速（`Promise.race` 兜底 `BaseGMGNAPI` 429 自动重试），买前等待
 *   绝不超过 `timeoutMs`（默认 3000ms）。
 */
'use strict';

const DEFAULTS = {
  timeoutMs: 3000,
  perTokenTtlMs: 5000,
  failCooldownMs: 10000,
  saveRaw: true,
};

function _num(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function _round1(x) {
  return Math.round(x * 10) / 10;
}

function _str(v) {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

/**
 * 从 GMGN `GET /v1/token/info` 原始响应提取买前结构化摘要（纯函数；按 2026-12-14 182 实测响应形状对齐）。
 * 只要 `info` 是非空对象即返回摘要（哪怕 dev / wallet_tags_stat 尚未填充，
 * 顶层 visiting_count / holder_count 等也完整保留，不丢数据）。
 * @param {Object|null} info - GMGN getTokenInfo 返回的 data 对象
 * @returns {Object|null}
 */
function extractGmgnPreBuySummary(info) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
  if (Object.keys(info).length === 0) return null;

  const priceObj = (info.price && typeof info.price === 'object') ? info.price : null;
  const dev = (info.dev && typeof info.dev === 'object') ? info.dev : {};
  const stat = (info.stat && typeof info.stat === 'object') ? info.stat : {};
  const tags = (info.wallet_tags_stat && typeof info.wallet_tags_stat === 'object') ? info.wallet_tags_stat : {};
  const link = (info.link && typeof info.link === 'object') ? info.link : {};

  // GMGN 实测 info.price 为嵌套对象 { price, hot_level, buys_1m, ... }；兼容标量形状
  const priceUsd = priceObj ? _num(priceObj.price) : _num(info.price);
  const circSupply = _num(info.circulating_supply);
  const marketCapUsd = (priceUsd != null && circSupply != null && circSupply > 0)
    ? priceUsd * circSupply
    : _num(info.market_cap);

  const topWallets = _num(tags.top_wallets);
  const bundlerWallets = _num(tags.bundler_wallets);
  const bundlerRatio = (topWallets != null && topWallets > 0 && bundlerWallets != null)
    ? _round1((bundlerWallets / topWallets) * 100)
    : null;

  const walletTags = {
    topWallets,
    bundlerWallets,
    bundlerRatio,
    sniperWallets: _num(tags.sniper_wallets),
    freshWallets: _num(tags.fresh_wallets),
    smartWallets: _num(tags.smart_wallets),
    whaleWallets: _num(tags.whale_wallets),
    renownedWallets: _num(tags.renowned_wallets),
    ratTraderWallets: _num(tags.rat_trader_wallets),
    creatorWallets: _num(tags.creator_wallets),
  };

  // GMGN stat 段反作弊核心指标（实测 17 键中的比率与计数）
  const statInfo = {
    signalCount: _num(stat.signal_count),
    degenCallCount: _num(stat.degen_call_count),
    topRatTraderPct: _num(stat.top_rat_trader_percentage),
    topBundlerTraderPct: _num(stat.top_bundler_trader_percentage),
    topEntrapmentTraderPct: _num(stat.top_entrapment_trader_percentage),
    topBotDegenPct: _num(stat.top_bot_degen_percentage),
    botDegenCount: _num(stat.bot_degen_count),
    botDegenRate: _num(stat.bot_degen_rate),
    freshWalletRate: _num(stat.fresh_wallet_rate),
    top10HolderRate: _num(stat.top_10_holder_rate ?? dev.top_10_holder_rate),
    devTeamHoldRate: _num(stat.dev_team_hold_rate),
    creatorHoldRate: _num(stat.creator_hold_rate),
    creatorCreatedCount: _num(stat.creator_created_count),
    privateVaultHoldRate: _num(stat.private_vault_hold_rate),
    top70SniperHoldRate: _num(stat.top70_sniper_hold_rate),
  };

  const devInfo = {
    creatorAddress: _str(dev.creator_address),
    creatorTokenStatus: _str(dev.creator_token_status),
    creatorOpenCount: _num(dev.creator_open_count),
    issuerTokenCount: _num(dev.twitter_create_token_count),
    twitterDelPostTokenCount: _num(dev.twitter_del_post_token_count),
    fundFrom: _str(dev.fund_from),
    top10HolderRate: _num(dev.top_10_holder_rate ?? stat.top_10_holder_rate),
  };

  const linkInfo = {
    twitterUsername: _str(link.twitter_username),
    websiteUrl: _str(link.website ?? link.website_url),
    telegram: _str(link.telegram),
  };

  return {
    visitingCount: _num(info.visiting_count),
    holderCount: _num(info.holder_count ?? stat.holder_count),
    priceUsd,
    marketCapUsd,
    hotLevel: priceObj ? _num(priceObj.hot_level) : null,
    liquidity: _num(info.liquidity),
    imageDupCount: _num(info.image_dup_count),
    launchpad: _str(info.launchpad),
    launchpadStatus: _num(info.launchpad_status),
    launchpadProgress: _num(info.launchpad_progress),
    walletTags,
    stat: statInfo,
    dev: devInfo,
    link: linkInfo,
  };
}

/**
 * 买点注意力空转比值（纯函数）：用 GMGN 实时 visiting_count 对照 fire 时刻买盘。
 * visitingCount 为 null 时返回 null（区分「无观测」与「0 人观看」）。
 * @param {number|null} visitingCount
 * @param {{ buyWallets?: number, buyVolumeBnb?: number }|null} buyContext
 * @returns {{ buyWallets: number, buyVolumeBnb: number, visitorsPerBuyer: number, visitorsPerBuyBnb: number }|null}
 */
function computePreBuyAttention(visitingCount, buyContext) {
  if (visitingCount == null || !Number.isFinite(visitingCount)) return null;
  if (!buyContext || typeof buyContext !== 'object') return null;
  const wallets = Number.isFinite(buyContext.buyWallets) && buyContext.buyWallets > 0 ? buyContext.buyWallets : 0;
  const volume = Number.isFinite(buyContext.buyVolumeBnb) && buyContext.buyVolumeBnb > 0 ? buyContext.buyVolumeBnb : 0;
  const vc = visitingCount > 0 ? visitingCount : 0;
  return {
    buyWallets: wallets,
    buyVolumeBnb: volume,
    visitorsPerBuyer: wallets > 0 ? _round1(vc / wallets) : vc,
    visitorsPerBuyBnb: volume > 0 ? _round1(vc / volume) : vc,
  };
}

class GmgnPreBuyService {
  /**
   * @param {Object} [config] - fourmemeWs.gmgnPreBuy 段
   * @param {Object} [logger] - 引擎 logger（可选）
   */
  constructor(config = {}, logger = null) {
    this._timeoutMs = Number.isFinite(config.timeoutMs) && config.timeoutMs > 0
      ? config.timeoutMs : DEFAULTS.timeoutMs;
    this._ttlMs = Number.isFinite(config.perTokenTtlMs) && config.perTokenTtlMs >= 0
      ? config.perTokenTtlMs : DEFAULTS.perTokenTtlMs;
    this._failCooldownMs = Number.isFinite(config.failCooldownMs) && config.failCooldownMs >= 0
      ? config.failCooldownMs : DEFAULTS.failCooldownMs;
    this._saveRaw = config.saveRaw !== false;
    this._logger = logger;
    this._cache = new Map();     // tokenKey → { at, ok, entry }
    this._inflight = new Map();  // tokenKey → Promise<entry>
  }

  /**
   * 确认买入前同步拉取 GMGN Token API 数据。永不抛错，失败/超时一律 fail-open（passed: true）。
   * @param {string} tokenAddress
   * @param {string} [chain='bsc']
   * @param {{ buyWallets?: number, buyVolumeBnb?: number }|null} [buyContext=null]
   * @returns {Promise<Object>}
   */
  async fetchPreBuy(tokenAddress, chain = 'bsc', buyContext = null) {
    const tokenKey = `${chain}:${String(tokenAddress || '').toLowerCase()}`;
    const startedAt = Date.now();

    const cached = this._cache.get(tokenKey);
    if (cached && cached.ok && this._ttlMs > 0 && (startedAt - cached.at) < this._ttlMs) {
      return this._withContext(cached.entry, buyContext, {
        durationMs: 0,
        fromCache: true,
      });
    }
    if (cached && !cached.ok && (startedAt - cached.at) < this._failCooldownMs) {
      return this._failResult('cooldown', 'cooldown', 0);
    }

    let p = this._inflight.get(tokenKey);
    if (!p) {
      p = this._fetch(tokenKey, chain, tokenAddress, startedAt)
        .finally(() => {
          if (this._inflight.get(tokenKey) === p) this._inflight.delete(tokenKey);
        });
      this._inflight.set(tokenKey, p);
    }
    const entry = await p;
    return this._withContext(entry, buyContext);
  }

  async _fetch(tokenKey, chain, tokenAddress, startedAt) {
    const apiKey = process.env.GMGN_API_KEY;
    if (!apiKey) {
      // 未配置 API key 不写失败冷却，配置热修后立即可用
      return this._failResult('no_api_key', 'no_api_key', 0);
    }

    let timer = null;
    let entry;
    try {
      // 惰性 require（GmgnRiskCheckService/GmgnEntryCheckService 同款）：
      // ① 单测先污染 require cache 即可打桩 GMGNTokenAPI；② 未启用/无 key 零加载代理链
      const { GMGNTokenAPI } = require('../../core/gmgn-api');
      const api = new GMGNTokenAPI({ apiKey, timeout: this._timeoutMs });

      const reqPromise = Promise.resolve().then(() => api.getTokenInfo(chain, tokenAddress));
      // 防止超时后底层 Promise 迟到 reject 触发 unhandledRejection
      reqPromise.catch(() => {});

      const TIMEOUT_SENTINEL = Symbol('GMGN_PREBUY_TIMEOUT');
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT_SENTINEL), this._timeoutMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });

      const info = await Promise.race([reqPromise, timeoutPromise]);
      const durationMs = Date.now() - startedAt;

      if (info === TIMEOUT_SENTINEL) {
        entry = this._failResult('timeout', `timeout(${this._timeoutMs}ms)`, durationMs);
      } else {
        const summary = extractGmgnPreBuySummary(info);
        if (summary) {
          entry = {
            status: 'ok',
            passed: true,
            reason: null,
            failReason: null,
            fetchedAt: Date.now(),
            durationMs,
            fromCache: false,
            summary,
            attention: null,
            raw: this._saveRaw ? info : null,
          };
        } else {
          entry = this._failResult('not_indexed', 'not_indexed', durationMs);
        }
      }
    } catch (e) {
      const durationMs = Date.now() - startedAt;
      entry = this._failResult('error', `error: ${e?.message || e}`, durationMs);
    } finally {
      if (timer) clearTimeout(timer);
    }

    this._cache.set(tokenKey, { at: Date.now(), ok: entry.status === 'ok', entry });
    return entry;
  }

  _withContext(entry, buyContext, overrides = null) {
    const out = overrides ? { ...entry, ...overrides } : { ...entry };
    if (out.status === 'ok' && out.summary) {
      out.attention = computePreBuyAttention(out.summary.visitingCount, buyContext);
    } else {
      out.attention = null;
    }
    return out;
  }

  _failResult(status, failReason, durationMs) {
    return {
      status,
      passed: true,
      reason: null,
      failReason,
      fetchedAt: Date.now(),
      durationMs,
      fromCache: false,
      summary: null,
      attention: null,
      raw: null,
    };
  }

  destroy() {
    this._cache.clear();
    this._inflight.clear();
  }
}

module.exports = {
  GmgnPreBuyService,
  GMGN_PREBUY_DEFAULTS: DEFAULTS,
  extractGmgnPreBuySummary,
  computePreBuyAttention,
};
