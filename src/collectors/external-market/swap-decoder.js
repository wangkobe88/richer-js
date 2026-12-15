'use strict';

/**
 * swap-feed 解码器：纯函数（无 IO、无 Date.now），test/test-swap-decoder.js 直接断言。
 *
 *  - V2 `Sync`  → 储备（uint112 ×2）：现价 = 储备比。 PancakeSwap V2 同一笔交易内
 *    `Sync` 先于 `Swap` 触发（pair.swap 先 _update 再 emit Swap；2026-12-05 主池实测 27/27），
 *    故处理到某笔 Swap 时，池跟踪态已是该笔成交后的储备——行内现价取跟踪态即可。
 *  - V2 `Swap`  → 方向 / 数量 / 成交均价。
 *  - V3 `Swap`  → 方向 / 数量 / 成交均价 + 成交后现价（sqrtPriceX96，绝对值幂等）。
 *
 * 数值：原始量全程 bigint，人类单位用独立 Decimal 实例（精度 60）——sqrtPriceX96 的分母
 * 2^192 有 58 位，Number 必溢出；numeric(38,18) 要求 1e-12 级价格仍有足够有效位。
 */
const { classifyTopic0 } = require('./chain-configs');

// 独立 Decimal 实例（精度 60），不改全局配置
const Decimal = require('decimal.js').clone({ precision: 60 });

const Q192 = new Decimal(2).pow(192);
const UINT256_MOD = 1n << 256n;
const INT256_SIGN = 1n << 255n;

/** 32 字节 topic → 地址（小写） */
function topicAddress(word) {
  return '0x' + String(word).slice(26).toLowerCase();
}

/** 日志 data 按 32 字节切词 → bigint[] */
function dataWords(data) {
  const hex = String(data).toLowerCase().replace(/^0x/, '');
  const out = [];
  for (let i = 0; i + 64 <= hex.length; i += 64) out.push(BigInt('0x' + hex.slice(i, i + 64)));
  return out;
}

/** 256 位补码 → 有符号 bigint */
function toInt256(v) {
  return v >= INT256_SIGN ? v - UINT256_MOD : v;
}

function hexToNumber(hex, name) {
  const n = parseInt(hex, 16);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} 非法: ${hex}`);
  return n;
}

const parseBlockNumber = log => hexToNumber(log.blockNumber, 'blockNumber');
const parseLogIndex = log => hexToNumber(log.logIndex, 'logIndex');

/** 把一笔日志归类到解码器可处理的种类（白名单外返回 null） */
function classifyLog(log) {
  if (!log || !Array.isArray(log.topics) || log.topics.length === 0) return null;
  return classifyTopic0(String(log.topics[0]).toLowerCase());
}

function decodeV2Sync(log) {
  const w = dataWords(log.data);
  if (w.length < 2) throw new Error(`V2 Sync data 不足 2 字: ${w.length}`);
  return { reserve0: w[0], reserve1: w[1], blockTimestampLast: w.length >= 3 ? Number(w[2]) : null };
}

function decodeV2Swap(log) {
  const w = dataWords(log.data);
  if (w.length < 4) throw new Error(`V2 Swap data 不足 4 字: ${w.length}`);
  if (log.topics.length < 3) throw new Error('V2 Swap topics 不足 3 项');
  return {
    sender: topicAddress(log.topics[1]),
    recipient: topicAddress(log.topics[2]),
    amount0In: w[0],
    amount1In: w[1],
    amount0Out: w[2],
    amount1Out: w[3],
  };
}

/** 7 参与 9 参（带 feeGrowth）两种 V3 Swap 共用：前 5 字含义相同 */
function decodeV3Swap(log) {
  const w = dataWords(log.data);
  if (w.length < 5) throw new Error(`V3 Swap data 不足 5 字: ${w.length}`);
  if (log.topics.length < 3) throw new Error('V3 Swap topics 不足 3 项');
  return {
    sender: topicAddress(log.topics[1]),
    recipient: topicAddress(log.topics[2]),
    amount0: toInt256(w[0]),
    amount1: toInt256(w[1]),
    sqrtPriceX96: w[2],
    liquidity: w[3],
    tick: Number(toInt256(w[4])),
  };
}

const pow10 = n => new Decimal(10).pow(n);
const human = (raw, decimals) => new Decimal(raw.toString()).div(pow10(decimals));

/**
 * 池元数据（发现/重锚时从链上读）：
 *   { token0, token1, decimals0, decimals1, token, quote } —— 地址全部小写；
 *   token = 交易对象，quote = 计价资产，二者各为 token0/token1 之一。
 */
function tokenIs0(pool) {
  return pool.token0 === pool.token;
}

/** 池内某资产（'token' 交易对象 / 'quote' 计价资产）的 decimals */
function decimalsOf(pool, which) {
  const addr = which === 'token' ? pool.token : pool.quote;
  return addr === pool.token0 ? pool.decimals0 : pool.decimals1;
}

/** V2 现价（quote / 枚）。任一侧储备为 0 → null */
function spotFromReserves(pool, reserve0, reserve1) {
  if (!(reserve0 > 0n) || !(reserve1 > 0n)) return null;
  const t0 = tokenIs0(pool);
  const rToken = t0 ? reserve0 : reserve1;
  const rQuote = t0 ? reserve1 : reserve0;
  return human(rQuote, decimalsOf(pool, 'quote')).div(human(rToken, decimalsOf(pool, 'token')));
}

/** V3 现价（quote / 枚）。raw = (sqrtPriceX96 / 2^96)^2 = token1/token0 原始单位 */
function spotFromSqrtPriceX96(pool, sqrtPriceX96) {
  if (!(sqrtPriceX96 > 0n)) return null;
  const raw = new Decimal(sqrtPriceX96.toString()).pow(2).div(Q192);
  const token1PerToken0 = raw.times(pow10(pool.decimals0 - pool.decimals1));
  return tokenIs0(pool) ? token1PerToken0 : new Decimal(1).div(token1PerToken0);
}

/**
 * 由 token0/token1 的原始量推出「相对交易对象」的数量（原始单位 bigint）。
 * 返回 { tokenIn, tokenOut, quoteIn, quoteOut }；V2 传入非负的 in/out，V3 传入有符号量（负=流出）。
 */
function orientAmounts(pool, { token0InRaw, token0OutRaw, token1InRaw, token1OutRaw }) {
  if (tokenIs0(pool)) {
    return { tokenIn: token0InRaw, tokenOut: token0OutRaw, quoteIn: token1InRaw, quoteOut: token1OutRaw };
  }
  return { tokenIn: token1InRaw, tokenOut: token1OutRaw, quoteIn: token0InRaw, quoteOut: token0OutRaw };
}

function buildSwap(pool, o) {
  // quote 流入池 = 有人付 quote 买走代币；quote 流出池 = 有人卖代币换走 quote
  const side = o.quoteIn > 0n ? 'buy' : 'sell';
  const amountToken = human(side === 'buy' ? o.tokenOut : o.tokenIn, decimalsOf(pool, 'token'));
  const amountQuote = human(side === 'buy' ? o.quoteIn : o.quoteOut, decimalsOf(pool, 'quote'));
  const priceQuote = amountToken.isZero() ? null : amountQuote.div(amountToken);
  return { side, amountToken, amountQuote, priceQuote };
}

/** V2 Swap → { side, amountToken, amountQuote, priceQuote }（人类单位 Decimal） */
function swapFromV2(decoded, pool) {
  const o = orientAmounts(pool, {
    token0InRaw: decoded.amount0In,
    token0OutRaw: decoded.amount0Out,
    token1InRaw: decoded.amount1In,
    token1OutRaw: decoded.amount1Out,
  });
  // V2 单笔 Swap 只有一个方向：另一侧的 in/out 必为 0
  const contradictory = (o.quoteIn > 0n && o.quoteOut > 0n) || (o.tokenIn > 0n && o.tokenOut > 0n);
  if (contradictory || (o.quoteIn === 0n && o.quoteOut === 0n)) {
    throw new Error('V2 Swap 数量自相矛盾（in/out 同侧非零或 quote 两侧皆 0）');
  }
  return buildSwap(pool, o);
}

/** V3 Swap → { side, amountToken, amountQuote, priceQuote, spot }（spot = 成交后池现价） */
function swapFromV3(decoded, pool) {
  const neg = v => (v < 0n ? -v : 0n);
  const pos = v => (v > 0n ? v : 0n);
  const o = orientAmounts(pool, {
    token0InRaw: pos(decoded.amount0),
    token0OutRaw: neg(decoded.amount0),
    token1InRaw: pos(decoded.amount1),
    token1OutRaw: neg(decoded.amount1),
  });
  if (o.quoteIn === 0n && o.quoteOut === 0n) throw new Error('V3 Swap quote 两侧皆 0');
  return { ...buildSwap(pool, o), spot: spotFromSqrtPriceX96(pool, decoded.sqrtPriceX96) };
}

/**
 * Decimal → numeric(38,18) 字符串（定点 18 位小数）。四舍五入后为 0（低于列分辨率）→ null。
 */
function formatNumeric(d, places = 18) {
  if (d == null || !d.isFinite()) return null;
  const s = d.toFixed(places);
  return new Decimal(s).isZero() ? null : s;
}

module.exports = {
  Decimal,
  topicAddress,
  dataWords,
  toInt256,
  parseBlockNumber,
  parseLogIndex,
  classifyLog,
  decodeV2Sync,
  decodeV2Swap,
  decodeV3Swap,
  spotFromReserves,
  spotFromSqrtPriceX96,
  swapFromV2,
  swapFromV3,
  formatNumeric,
};
