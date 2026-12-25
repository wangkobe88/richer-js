'use strict';

/**
 * swap-feed 链配置：常量 / 事件签名 / ABI / Ankr 端点推导。纯数据 + 纯函数，无 IO。
 *
 * 地址单一事实源 = trader 源码。下列常量为「抄录 + 标注出处」，不 require trader 模块
 * （避免守护进程加载整套 trader 依赖）；test/test-swap-feed-chain-config.js 会解析
 * trader 源码逐项比对，源码改动而此处未跟即测试失败。调用点一律引用本文件，不手抄地址。
 *
 * 其他 EVM 链后续接入 = 在 CHAINS 增加一条配置（factory / quotes / native / Ankr 链名）。
 * 解码器与链无关（标准 Uniswap V2/V3 事件）。本期只配 BSC。
 */
const { ethers } = require('ethers');

const lc = a => String(a).toLowerCase();

// ── PancakeSwap V2（出处：traders/implementations/PancakeSwapV2Trader.js:11-33）──
const PANCAKE_V2_ROUTER = '0x10ED43C718714eb63d5aA57B78B54704E256024E';
const PANCAKE_V2_FACTORY = '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73';
const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
// V2 trader 的 quote 候选（不含 WBNB，WBNB 在此单独置顶）。分布长尾——静态枚举约覆盖 76%，
// 权威源是实验 config 条目的 quoteAddress（发现时作为额外候选并入）
const V2_QUOTE_CANDIDATES = [
  '0x55d398326f99059ff775485246999027b3197955', // USDT
  '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c', // BTCB（flap 内盘 quote 常见）
  '0x7130d2a12f9bd5362f08013cd8c9bbe410505c1c', // BTCB（Binance-Peg 正身）
  '0x2170ed0880ac9c78564b509826e207999377226f', // ETH
  '0xe9e7cea3dedca5984780bafc599bd69add087d56', // BUSD
  '0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82', // CAKE
  '0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1', // SPCXB
  '0x205812cdbed920aff76c6580abd681a46d11efc7', // QQQB
  '0x7138b48df7d98d7e3cc221bfe7192d0a178182d8', // SPYB
];

// ── PancakeSwap V3（出处：traders/implementations/PancakeSwapV3Trader.js:53-67、UniversalRouterTrader.js:36-53）──
const PANCAKE_V3_SWAP_ROUTER = '0x1b81D678ffb9C0263b24A97847620C99d213eB14';
const PANCAKE_V3_FACTORY_CLASSIC = '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865';
// BSC 双 V3 生态并存：经典 factory + Binance Alpha 生态 factory
//（出处：tools/tmp-stock-pool-deepcheck.js:18；UniversalRouterTrader.js:47-50 注释）
const PANCAKE_V3_FACTORY_ALPHA = '0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7';
const PANCAKE_V3_FEE_TIERS = [100, 500, 2500, 5000, 10000];
const PANCAKE_UNIVERSAL_ROUTER = '0xd9C500DfF816a1Da21A48A732d3498Bf09dc9AEB';
const USDT = '0x55d398326f99059fF775485246999027B3197955';

const NATIVE_TOKEN_ADDRESS = '0x0000000000000000000000000000000000000000'; // quote=零地址 = 原生 BNB（等同 WBNB 池）

const CHAINS = Object.freeze({
  bsc: Object.freeze({
    key: 'bsc',
    chainId: 56,
    ankrChain: 'bsc',
    explorer: 'https://bscscan.com',
    nativeSymbol: 'BNB',
    avgBlockTimeSec: 0.45, // 平均出块间隔（历史回补按时间估块号用；2026-12-05 实测中位 451ms）
    wbnb: lc(WBNB),
    usdt: lc(USDT),
    v2Factory: lc(PANCAKE_V2_FACTORY),
    v2Router: lc(PANCAKE_V2_ROUTER),
    v3SwapRouter: lc(PANCAKE_V3_SWAP_ROUTER),
    v3Factories: Object.freeze([lc(PANCAKE_V3_FACTORY_CLASSIC), lc(PANCAKE_V3_FACTORY_ALPHA)]),
    v3FeeTiers: Object.freeze([...PANCAKE_V3_FEE_TIERS]),
    universalRouter: lc(PANCAKE_UNIVERSAL_ROUTER),
    // V2 枚举用的 quote 全集（WBNB 置顶）；V3 只枚举主流 quote（长尾 quote 上 V3 的主池未见实例）
    v2Quotes: Object.freeze([lc(WBNB), ...V2_QUOTE_CANDIDATES.map(lc)]),
    v3Quotes: Object.freeze([lc(WBNB), lc(USDT)]),
  }),
});

// ── 事件签名与 topic0 ──
const EVENT_SIGS = Object.freeze({
  // UniswapV2Pair：indexed 不参与签名哈希
  V2_SWAP: 'Swap(address,uint256,uint256,uint256,uint256,address)',
  V2_SYNC: 'Sync(uint112,uint112)',
  V3_SWAP: 'Swap(address,address,int256,int256,uint160,uint128,int24)',
  // PancakeSwapV3Trader.js:44 ABI 里的带 feeGrowth 变体：data 前 5 字与 7 参版相同，一并纳入白名单
  V3_SWAP_EXT: 'Swap(address,address,int256,int256,uint160,uint128,int24,uint128,uint128)',
});

const TOPIC0 = Object.freeze({
  V2_SWAP: ethers.id(EVENT_SIGS.V2_SWAP),
  V2_SYNC: ethers.id(EVENT_SIGS.V2_SYNC),
  V3_SWAP: ethers.id(EVENT_SIGS.V3_SWAP),
  V3_SWAP_EXT: ethers.id(EVENT_SIGS.V3_SWAP_EXT),
});

/** 某池版本的日志订阅 topic0 白名单（Ankr 按推送条数计费，服务端按 topics 过滤） */
function topicsForVersion(version) {
  if (version === 2) return [TOPIC0.V2_SWAP, TOPIC0.V2_SYNC];
  if (version === 3) return [TOPIC0.V3_SWAP, TOPIC0.V3_SWAP_EXT];
  throw new Error(`未知的池版本: ${version}`);
}

/** 日志分类：'v2-swap' | 'v2-sync' | 'v3-swap' | null（白名单外） */
function classifyTopic0(topic0) {
  switch (topic0) {
    case TOPIC0.V2_SWAP: return 'v2-swap';
    case TOPIC0.V2_SYNC: return 'v2-sync';
    case TOPIC0.V3_SWAP:
    case TOPIC0.V3_SWAP_EXT: return 'v3-swap';
    default: return null;
  }
}

// ── ABI（最小集；出处：PancakeSwapV2Trader.js PAIR_ABI / PancakeSwapV3Trader.js POOL_ABI / UniversalRouterTrader.js）──
const ABI = Object.freeze({
  ERC20: [
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
    'function balanceOf(address) view returns (uint256)',
  ],
  FACTORY_V2: ['function getPair(address,address) view returns (address)'],
  FACTORY_V3: ['function getPool(address,address,uint24) view returns (address)'],
  PAIR: [
    'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
    'function token0() view returns (address)',
    'function token1() view returns (address)',
  ],
  POOL_V3: [
    // PancakeSwap V3 slot0 比 Uniswap V3 多一个 feeProtocol：前三位（sqrtPriceX96/tick/observationIndex）一致
    'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
    'function liquidity() view returns (uint128)',
    'function token0() view returns (address)',
    'function token1() view returns (address)',
    'function observations(uint256) view returns (uint32 blockTimestamp, uint56 tickCumulative, uint56 secondsPerLiquidityCumulativeX128, bool initialized)',
  ],
});

/**
 * 由环境变量推导 Ankr 端点（对齐 richer-js sender-resolver.js:83-89）。
 * ANKR_WS_URL 必填（形如 wss://rpc.ankr.com/bsc/ws/<key>）；HTTP 端点取尾段 key 拼出。
 * @returns {{ wsUrl: string, httpUrl: string }}
 */
function resolveAnkrUrls(chainCfg) {
  const wsUrl = (process.env.ANKR_WS_URL || '').trim();
  if (!wsUrl) throw new Error('ANKR_WS_URL 环境变量必须设置（形如 wss://rpc.ankr.com/bsc/ws/<key>）');
  const key = wsUrl.replace(/\/+$/, '').split('/').pop();
  if (!key || key.length < 20) {
    throw new Error('ANKR_WS_URL 格式不符：末段应为 Ankr API key（wss://rpc.ankr.com/<chain>/ws/<key>）');
  }
  const httpUrl = `https://rpc.ankr.com/${chainCfg.ankrChain}/${key}`;
  return { wsUrl, httpUrl };
}

module.exports = {
  CHAINS,
  EVENT_SIGS,
  TOPIC0,
  ABI,
  NATIVE_TOKEN_ADDRESS,
  topicsForVersion,
  classifyTopic0,
  resolveAnkrUrls,
  // 供漂移测试比对
  SOURCES: Object.freeze({
    PANCAKE_V2_ROUTER,
    PANCAKE_V2_FACTORY,
    WBNB,
    V2_QUOTE_CANDIDATES: Object.freeze([...V2_QUOTE_CANDIDATES]),
    PANCAKE_V3_SWAP_ROUTER,
    PANCAKE_V3_FACTORY_CLASSIC,
    PANCAKE_V3_FACTORY_ALPHA,
    PANCAKE_V3_FEE_TIERS: Object.freeze([...PANCAKE_V3_FEE_TIERS]),
    PANCAKE_UNIVERSAL_ROUTER,
    USDT,
  }),
};
