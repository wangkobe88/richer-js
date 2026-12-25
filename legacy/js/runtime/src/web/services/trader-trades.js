/**
 * 交易者详情页：钱包全历史交易记录检索（GET /api/trader/:address/trades 数据源）
 *
 * 数据源 = wss_price_ticks 全历史（跨所有实验/代币）。钱包口径 = sender_address || trader_address
 *   （sender 非空行归 sender、sender NULL 的旧行按 trader 归）——与 FA 钱包口径地图、画像
 *   TpaGateService._fetchWalletTicks（同一过滤串）、入口页 token-ticks 钱包列同一语义。
 *
 * 查询形状：主键 id 倒序游标分页，零 ORDER BY 非索引列。
 *   2026-11-30 事故现场（trader 详情页交易记录/实验分布恒空）：旧形状
 *   `trader_address = X AND price_outlier = false ORDER BY block_time DESC`——trader_address
 *   无索引，wss_price_ticks 1100 万行时全表扫描 + 全表排序必撞 statement timeout（8s）
 *   → 接口 500。另：trader 口径漏掉经聚合路由的全部交易（入口传的是 sender EOA，
 *   trader=路由合约），即使查得回也不全。
 *   id 与写入时序单调（PK 索引）；取回后 JS 按 block_time 倒序还原展示序。
 *
 * ⚠ 按地址过滤依赖索引 idx_wss_ticks_sender_id / idx_wss_ticks_trader_id
 *   （scripts/sql/create-index-wss-ticks-wallet.sql）。无索引时：近期活跃钱包=PK 倒序扫描
 *   早停仍可取回；久未活跃钱包（匹配行在表中部）=扫描到超时——显式抛 statement_timeout，
 *   不吞（吞错=「该钱包无交易」假象）。
 *
 * ⚠ 地址拼入 PostgREST .or() 过滤串（归户口径无 COALESCE，只能如此）——必须先过
 *   assertEvmAddress，否则 URL 参数可改写过滤语义。
 */

'use strict';

const DEFAULT_MAX_ROWS = 10000; // 上限保护，防机器人超大 trader
const PAGE_SIZE = 1000;        // PostgREST 单次 cap

const SELECT_COLS = 'id, block_time, token_address, trade_type, bnb_amount, price_usd, experiment_id, tx_hash, platform';

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/** 校验钱包地址（0x + 40 位 hex）；非法抛 status=400。原样返回（大小写精确匹配，库内地址=事件参数小写 hex）。 */
function assertEvmAddress(address) {
  if (typeof address !== 'string' || !EVM_ADDRESS_RE.test(address)) {
    const err = new Error('非法钱包地址（须 0x + 40 位 hex）');
    err.status = 400;
    throw err;
  }
  return address;
}

/** 钱包口径过滤串（与 TpaGateService._fetchWalletTicks 逐字同款）：sender 非空行归 sender，sender NULL 旧行按 trader 归。 */
function walletTicksFilter(address) {
  return `and(sender_address.is.null,trader_address.eq.${address}),sender_address.eq.${address}`;
}

function isStatementTimeoutError(err) {
  const msg = err && err.message != null ? err.message : err;
  return /statement timeout/i.test(String(msg));
}

/** 按地址检索超时时的可读说明（交易记录 / 画像两个接口共用）。 */
const ADDR_INDEX_HINT = '按钱包地址检索 wss_price_ticks 依赖 sender_address / trader_address 索引'
  + '（scripts/sql/create-index-wss-ticks-wallet.sql）；索引缺失时，成交不在表尾附近的钱包会查询超时。';

/** 接口返回的口径说明（前端原样展示）。 */
const WALLET_CALIBER = 'sender_address || trader_address';

function blockTimeMs(row) {
  const v = Date.parse(row.block_time);
  return Number.isFinite(v) ? v : 0;
}

/**
 * 取某钱包的全历史 ticks（id 倒序 keyset 分页，至多 maxRows 行）。
 * @param {Object} supabase service key 客户端（wss_price_ticks 被 anon RLS 静默过滤）
 * @param {string} address
 * @param {{maxRows?:number, pageSize?:number}} [opts]
 * @returns {Promise<{trades:Array, truncated:boolean, pages:number}>} trades 按 block_time 倒序
 * @throws {Error} statement_timeout → err.code='statement_timeout'；其它查询错误 message 原样
 */
async function fetchWalletTrades(supabase, address, opts = {}) {
  assertEvmAddress(address);
  const maxRows = Number.isFinite(opts.maxRows) && opts.maxRows > 0 ? Math.floor(opts.maxRows) : DEFAULT_MAX_ROWS;
  const pageSize = Number.isFinite(opts.pageSize) && opts.pageSize > 0 ? Math.floor(opts.pageSize) : PAGE_SIZE;

  const rows = [];
  let lastId = null; // null=首页（不带上界）
  let pages = 0;
  let truncated = false;
  while (true) {
    if (rows.length >= maxRows) { truncated = true; break; }
    const lim = Math.min(pageSize, maxRows - rows.length);
    let query = supabase
      .from('wss_price_ticks')
      .select(SELECT_COLS)
      .or(walletTicksFilter(address))
      .eq('price_outlier', false)
      .order('id', { ascending: false })
      .limit(lim);
    if (lastId !== null) query = query.lt('id', lastId);
    const { data, error } = await query;
    if (error) {
      if (isStatementTimeoutError(error)) {
        const err = new Error('查询超时：按钱包地址检索交易记录未能按时完成');
        err.code = 'statement_timeout';
        err.cause = error;
        throw err;
      }
      throw new Error(error.message);
    }
    const page = data || [];
    if (page.length === 0) break;
    pages++;
    rows.push(...page);
    // limit 作用于过滤后的匹配行集：不足一页 = 匹配行已取完
    if (page.length < lim) break;
    lastId = page[page.length - 1].id;
  }

  const trades = rows.slice(0, maxRows);
  const tsCache = new Map(trades.map(r => [r, blockTimeMs(r)]));
  trades.sort((a, b) => tsCache.get(b) - tsCache.get(a)); // 稳定排序：同 block_time 保持 id 倒序
  return { trades, truncated, pages };
}

module.exports = {
  fetchWalletTrades,
  assertEvmAddress,
  walletTicksFilter,
  isStatementTimeoutError,
  ADDR_INDEX_HINT,
  WALLET_CALIBER,
  DEFAULT_MAX_ROWS,
  PAGE_SIZE,
  SELECT_COLS,
};
