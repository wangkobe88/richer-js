#!/usr/bin/env node
/**
 * T316 买前 GMGN Token API 同步观测采集单测（2026-12-14 用户裁定「对于买入的票，在买入之前，
 * 获取一下 GMGN 的 token api 数据……只确认要购买的代币采取获取，一旦被之前任何一个环节拦截，
 * 则不需要进行这个环节……只对虚拟实验/实盘实验开启……完全不影响回测实验」）——本地零 DB 零网络。
 *
 * 链路：全部买前拦截放行 → 确认买入 → manualBuyLock 复查之后、processSignal 之前
 * → GmgnPreBuyService.fetchPreBuy（同步 await，硬超时 3s）→ 结果落 signal metadata.gmgnPreBuy
 * → 执行下单。失败/超时/429/未索引/无 key 一律 fail-open（passed:true 不拦买）。
 *
 * 覆盖：
 *   A. extractGmgnPreBuySummary 纯函数（2026-12-14 182 实测响应形状）+ ★旧提取盲区反证
 *   B. computePreBuyAttention 注意力比值
 *   C. Service：ok / not_indexed / 异常 / 429 / ★硬超时竞速（迟到 reject 零 unhandledRejection）/
 *      无 key / TTL 复用 / TTL=0 / 失败冷却 / inflight join / saveRaw / destroy
 *   D. 引擎 _evaluateBuyPath 行为端到端（桩对象驱动真方法）：前置拦截零调用 /
 *      调用序 fetchPreBuy < processSignal / metadata 落位 / fail-open / resume 续跑 / 关=零调用
 *   E. 源码锁：挂点顺序 / 回测零接线 / 默认关物化 / stop 清理 / default.json 段形状 /
 *      既有 GMGN 第三层源码锁不受影响 / 信号页卡片
 *
 * 零 DB 零网络：GMGNTokenAPI require.cache 预污染（母版 _test_gmgn_check_layer）
 * + dbManager 预污染（母版 _test_account_recheck_engine）+ TradeSignal.save 打桩。
 * 用法：node test/_test_gmgn_prebuy.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

process.exitCode = 1; // 待定 promise 不保活时防「事件循环排空以 0 假成功」

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ══ 打桩 1：GMGN API（先污染 gmgn-api 模块，service 惰性 require 拿 stub）══
const gmgnMod = require('../src/core/gmgn-api');
const apiCalls = [];
let stubBehavior = null; // { response } | { error } | { delayMs, response|error } | function
class StubGMGNTokenAPI {
  constructor(opts) { this.opts = opts; }
  async getTokenInfo(chain, address) {
    apiCalls.push({ chain, address, timeout: this.opts.timeout, at: Date.now() });
    const b = typeof stubBehavior === 'function' ? stubBehavior() : stubBehavior;
    if (b && b.delayMs) {
      await new Promise((r) => setTimeout(r, b.delayMs));
    }
    if (b && b.error) throw b.error;
    return b ? b.response : null;
  }
}
gmgnMod.GMGNTokenAPI = StubGMGNTokenAPI;

// ══ 打桩 2：dbManager（先于引擎模块加载）══
const DB_PATH = require.resolve(path.join(ROOT, 'src/services/dbManager'));
require.cache[DB_PATH] = {
  id: DB_PATH, filename: DB_PATH, loaded: true,
  exports: { dbManager: { getClient() { throw new Error('单测禁 DB'); } } },
};

const {
  GmgnPreBuyService, GMGN_PREBUY_DEFAULTS, extractGmgnPreBuySummary, computePreBuyAttention,
} = require('../src/trading-engine/core/GmgnPreBuyService');
const { extractGmgnRisk } = require('../src/core/gmgn-api/risk-fields');
const { FourMemeWssTradingEngine } =
  require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
const { TradeSignal } = require('../src/trading-engine/entities');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.error(`  ❌ ${name}${detail ? ` | ${detail}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADDR = '0x4136e492bc6bec2820ad5d62714a1f90f1c37777'; // CI（flap，2026-12-13 虚拟实验实买票）

// GMGN getTokenInfo 响应形状：顶层/wallet_tags_stat/dev/link 键集与取值 = 2026-12-14 182 实测
// （CI 0x4136…7777，raw ≈ 4.5KB）；price / stat 两段按键形状构造样例值（实测只核了键集）
const CI_INFO = {
  address: ADDR, symbol: 'CI', name: 'Chinese Inu', decimals: 18,
  holder_count: 7,
  circulating_supply: '1000000000', total_supply: '1000000000', max_supply: '1000000000',
  liquidity: '4.768036345917751',
  creation_timestamp: 1797202705,
  trade_fee: '0.05242670905590342', total_fee: '0.11401134337642861',
  og: false, image_dup_count: 3, visiting_count: 0,
  launchpad: 'flap', launchpad_status: 0, launchpad_progress: 0.0003, launchpad_platform: 'flap',
  migration_market_cap: 1287.374996326001, ath_price: 0.0000056217575, locked_ratio: 0,
  price: { address: ADDR, price: 0.00000235, price_1m: 0, price_5m: 0, price_1h: 0, price_6h: 0, price_24h: 0,
    buys_1m: 0, buys_5m: 2, buys_1h: 9, buys_6h: 9, buys_24h: 9, sells_1m: 0, sells_5m: 1, sells_1h: 7, sells_6h: 7, sells_24h: 7,
    volume_1m: 0, volume_5m: 0.5, volume_1h: 2.4, volume_6h: 2.4, volume_24h: 2.4,
    buy_volume_1m: 0, buy_volume_5m: 0.3, buy_volume_1h: 1.5, buy_volume_6h: 1.5, buy_volume_24h: 1.5,
    sell_volume_1m: 0, sell_volume_5m: 0.2, sell_volume_1h: 0.9, sell_volume_6h: 0.9, sell_volume_24h: 0.9,
    swaps_1m: 0, swaps_5m: 3, swaps_1h: 16, swaps_6h: 16, swaps_24h: 16, hot_level: 0 },
  dev: { address: ADDR, creator_address: '0xd41feaa24dede516a501862cf1f376defb811772',
    creator_token_balance: '0', creator_token_status: 'creator_close', twitter_name_change_history: [],
    top_10_holder_rate: '0.0008', dexscr_ad: 0, cto_flag: 0, twitter_del_post_token_count: 0,
    twitter_create_token_count: 0, fund_from: '', creator_open_count: 35, offchain: false },
  link: { address: ADDR, gmgn: 'https://gmgn.ai/bsc/token/' + ADDR, geckoterminal: '',
    twitter_username: 'WatcherGuru/status/2132248613426184444', website: '', telegram: '', description: '', verify_status: 0 },
  stat: { holder_count: 7, signal_count: 0, degen_call_count: 0, top_rat_trader_percentage: 0,
    top_bundler_trader_percentage: 0.12, top_entrapment_trader_percentage: 0, top_bot_degen_percentage: 0.3,
    creator_created_count: 35, bot_degen_count: 4, bot_degen_rate: 0.2353, fresh_wallet_rate: 0.2941,
    top_10_holder_rate: '0.0008', dev_team_hold_rate: 0, creator_hold_rate: 0, creator_token_balance: '0',
    private_vault_hold_rate: 0, top70_sniper_hold_rate: 0.4 },
  wallet_tags_stat: { smart_wallets: 0, fresh_wallets: 5, renowned_wallets: 1, creator_wallets: 1,
    sniper_wallets: 14, rat_trader_wallets: 0, whale_wallets: 0, top_wallets: 17, bundler_wallets: 3 },
};

const SAVED_KEY = process.env.GMGN_API_KEY;
async function withKey(fn) {
  process.env.GMGN_API_KEY = 'test-key';
  try { return await fn(); } finally { process.env.GMGN_API_KEY = SAVED_KEY; }
}

(async () => {
  console.log('A. extractGmgnPreBuySummary（182 实测响应形状）');
  {
    const s = extractGmgnPreBuySummary(CI_INFO);
    check('A1 顶层：visitingCount=0（有效观测非 null）/ holderCount=7 / liquidity / imageDupCount / launchpad',
      s && s.visitingCount === 0 && s.holderCount === 7 && s.liquidity === 4.768036345917751
      && s.imageDupCount === 3 && s.launchpad === 'flap' && s.launchpadStatus === 0 && s.launchpadProgress === 0.0003,
      JSON.stringify(s));
    check('A1b 市值=嵌套 price.price × circulating_supply（GMGN 无顶层 market_cap）',
      s && Math.abs(s.marketCapUsd - 0.00000235 * 1e9) < 1e-6 && s.priceUsd === 0.00000235, String(s && s.marketCapUsd));
    check('A2 walletTags 全键 + bundlerRatio=3/17=17.6%',
      s && s.walletTags.bundlerWallets === 3 && s.walletTags.topWallets === 17 && s.walletTags.bundlerRatio === 17.6
      && s.walletTags.sniperWallets === 14 && s.walletTags.freshWallets === 5 && s.walletTags.smartWallets === 0
      && s.walletTags.whaleWallets === 0 && s.walletTags.renownedWallets === 1 && s.walletTags.ratTraderWallets === 0
      && s.walletTags.creatorWallets === 1, JSON.stringify(s && s.walletTags));
    check('A3 dev 段（creatorAddress / creator_close / creatorOpenCount 35 / issuerTokenCount 0 / fundFrom 空串→null）',
      s && s.dev.creatorAddress === '0xd41feaa24dede516a501862cf1f376defb811772' && s.dev.creatorTokenStatus === 'creator_close'
      && s.dev.creatorOpenCount === 35 && s.dev.issuerTokenCount === 0 && s.dev.fundFrom === null
      && s.dev.top10HolderRate === 0.0008, JSON.stringify(s && s.dev));
    check('A4 stat 反作弊比率（数值串与数值两种形状都解析；百分比原值不乘 100）',
      s && s.stat.topBundlerTraderPct === 0.12 && s.stat.botDegenRate === 0.2353 && s.stat.botDegenCount === 4
      && s.stat.freshWalletRate === 0.2941 && s.stat.top70SniperHoldRate === 0.4 && s.stat.creatorCreatedCount === 35
      && s.stat.top10HolderRate === 0.0008, JSON.stringify(s && s.stat));
    check('A5 link 段（twitter_username 原值 / website 空串→null / telegram 空串→null）',
      s && s.link.twitterUsername === 'WatcherGuru/status/2132248613426184444' && s.link.websiteUrl === null && s.link.telegram === null,
      JSON.stringify(s && s.link));

    // ★事故现场反证（旧层盲区）：仅 visiting_count 有值、dev/wallet_tags_stat 全缺的票，
    // 旧 extractGmgnRisk 返回 null（被当「未索引」丢掉注意力数据）——新层必须保留
    const vcOnly = { address: ADDR, visiting_count: 5, holder_count: 3 };
    check('A6 ★盲区反证：旧 extractGmgnRisk 对「仅 visiting_count」票返回 null（既有行为如实陈述，作对照）',
      extractGmgnRisk(vcOnly) === null);
    const s6 = extractGmgnPreBuySummary(vcOnly);
    check('A6b ★新层保留：仅 visiting_count/holder_count 的票摘要非 null，visitingCount=5、holderCount=3，其余键 null（不冒充 0）',
      s6 && s6.visitingCount === 5 && s6.holderCount === 3 && s6.walletTags.bundlerWallets === null
      && s6.walletTags.bundlerRatio === null && s6.dev.creatorAddress === null && s6.stat.botDegenRate === null,
      JSON.stringify(s6));
    check('A7 null / {} / 数组 / 非对象 → null', extractGmgnPreBuySummary(null) === null
      && extractGmgnPreBuySummary({}) === null && extractGmgnPreBuySummary([]) === null && extractGmgnPreBuySummary('x') === null);
    const s8 = extractGmgnPreBuySummary({ ...CI_INFO, price: 0.00000235 });
    check('A8 price 为标量的兼容形状同样解析', s8.priceUsd === 0.00000235 && s8.hotLevel === null);
  }

  console.log('B. computePreBuyAttention');
  {
    check('B1 visitingCount null → null（无观测≠0 人观看）', computePreBuyAttention(null, { buyWallets: 3, buyVolumeBnb: 1.2 }) === null);
    check('B2 无 buyContext → null', computePreBuyAttention(12, null) === null);
    const a = computePreBuyAttention(12, { buyWallets: 3, buyVolumeBnb: 1.2 });
    check('B3 访客/买家=12/3=4、访客/BNB=12/1.2=10', a && a.visitorsPerBuyer === 4 && a.visitorsPerBuyBnb === 10
      && a.buyWallets === 3 && a.buyVolumeBnb === 1.2, JSON.stringify(a));
    const a0 = computePreBuyAttention(12, { buyWallets: 0, buyVolumeBnb: 0 });
    check('B4 零买家/零买额 → 取 vc（零买家=全额空转上限，有数不 null）', a0 && a0.visitorsPerBuyer === 12 && a0.visitorsPerBuyBnb === 12);
    const az = computePreBuyAttention(0, { buyWallets: 4, buyVolumeBnb: 2 });
    check('B5 vc=0（死盘）→ 两比值 0', az && az.visitorsPerBuyer === 0 && az.visitorsPerBuyBnb === 0);
    check('B6 一位小数', computePreBuyAttention(5, { buyWallets: 3, buyVolumeBnb: 1 }).visitorsPerBuyer === 1.7);
  }

  console.log('C. GmgnPreBuyService');
  await withKey(async () => {
    const mk = (cfg = {}) => new GmgnPreBuyService(cfg, { info() {}, warn() {}, error() {} });
    const CTX = { buyWallets: 3, buyVolumeBnb: 1.2 };

    apiCalls.length = 0; stubBehavior = { response: CI_INFO };
    let r = await mk().fetchPreBuy(ADDR, 'bsc', CTX);
    check('C1 ok：status/passed=true/summary/raw（默认存原始响应）/attention',
      r.status === 'ok' && r.passed === true && r.failReason === null && r.summary && r.summary.holderCount === 7
      && r.raw && r.raw.wallet_tags_stat && r.attention && r.attention.visitorsPerBuyer === 0
      && r.fromCache === false && Number.isFinite(r.durationMs), JSON.stringify(r).slice(0, 200));
    check('C1b 调用参数：chain=bsc + 原地址 + api timeout=默认 3000ms',
      apiCalls.length === 1 && apiCalls[0].chain === 'bsc' && apiCalls[0].address === ADDR && apiCalls[0].timeout === 3000,
      JSON.stringify(apiCalls));
    check('C1c 缺省常量：3000 / 5000 / 10000 / saveRaw',
      GMGN_PREBUY_DEFAULTS.timeoutMs === 3000 && GMGN_PREBUY_DEFAULTS.perTokenTtlMs === 5000
      && GMGN_PREBUY_DEFAULTS.failCooldownMs === 10000 && GMGN_PREBUY_DEFAULTS.saveRaw === true);

    apiCalls.length = 0;
    r = await mk({ saveRaw: false }).fetchPreBuy(ADDR, 'bsc', CTX);
    check('C2 saveRaw:false → raw=null（摘要仍在）', r.status === 'ok' && r.raw === null && r.summary != null);

    apiCalls.length = 0; stubBehavior = null; // stub 无 response → getTokenInfo 返回 null（GMGN 未索引）
    r = await mk().fetchPreBuy(ADDR, 'bsc', CTX);
    check('C3 未索引（null）→ status=not_indexed，passed=true（fail-open 放行），summary/raw/attention 皆 null',
      r.status === 'not_indexed' && r.passed === true && r.summary === null && r.raw === null && r.attention === null, JSON.stringify(r));

    stubBehavior = { error: new Error('socket hang up') };
    r = await mk().fetchPreBuy('0xerr1', 'bsc', CTX);
    check('C4 API 异常 → status=error，passed=true，failReason 带 message（永不抛错）',
      r.status === 'error' && r.passed === true && /error: socket hang up/.test(r.failReason), JSON.stringify(r));

    // ★事故现场反证（乌龟案 0x0adad648…7777，2026-10-19：GMGN IP 级 RATE_LIMIT_BANNED，
    // fail-closed 连拒三枪、恢复后价格已涨 21%）——本层对任何失败形状恒 passed:true
    stubBehavior = { error: new Error('GET /v1/token/info failed: HTTP 429 code=429 error=RATE_LIMIT_BANNED '
      + 'message=IP is temporarily banned due to repeated rate limit violations.') };
    r = await mk().fetchPreBuy('0xerr2', 'bsc', CTX);
    check('C5 ★事故现场反证：GMGN 429 RATE_LIMIT_BANNED → passed=true（观测层永不拦买）',
      r.status === 'error' && r.passed === true && /RATE_LIMIT_BANNED/.test(r.failReason), JSON.stringify(r));

    // ★硬超时竞速：底层接口慢于 timeoutMs → 准时返回 timeout；迟到的 reject 不得成为 unhandledRejection
    // （main.js 顶层 unhandledRejection → process.exit(1)，一次迟到失败就能杀掉实盘进程）
    {
      let unhandled = 0;
      const onUnhandled = () => { unhandled++; };
      process.on('unhandledRejection', onUnhandled);
      stubBehavior = { delayMs: 400, error: new Error('late failure') };
      const t0 = Date.now();
      r = await mk({ timeoutMs: 60 }).fetchPreBuy('0xslow1', 'bsc', CTX);
      const waited = Date.now() - t0;
      await sleep(600); // 等迟到 reject 真正发生
      process.removeListener('unhandledRejection', onUnhandled);
      check('C6 ★硬超时：60ms 上限内准时返回 status=timeout（实测 ' + waited + 'ms），passed=true',
        r.status === 'timeout' && r.passed === true && /timeout\(60ms\)/.test(r.failReason) && waited < 300, JSON.stringify(r));
      check('C6b ★迟到 reject 零 unhandledRejection（实盘进程不被杀）', unhandled === 0, `unhandled=${unhandled}`);
    }
    {
      // 超时后底层成功迟到：结果丢弃不回写（买点已过，不冒充买前快照）
      stubBehavior = { delayMs: 300, response: CI_INFO };
      r = await mk({ timeoutMs: 50 }).fetchPreBuy('0xslow2', 'bsc', CTX);
      check('C6c 超时后迟到的成功响应不采用（status 仍 timeout、summary null）', r.status === 'timeout' && r.summary === null);
      await sleep(350);
    }

    delete process.env.GMGN_API_KEY;
    apiCalls.length = 0;
    r = await mk().fetchPreBuy('0xnokey', 'bsc', CTX);
    check('C7 无 GMGN_API_KEY → status=no_api_key，passed=true，零 API 调用', r.status === 'no_api_key' && r.passed === true && apiCalls.length === 0);
    process.env.GMGN_API_KEY = 'test-key';

    {
      const svc = mk({ perTokenTtlMs: 5000 });
      apiCalls.length = 0; stubBehavior = { response: CI_INFO };
      const r1 = await svc.fetchPreBuy('0xttl', 'bsc', { buyWallets: 4, buyVolumeBnb: 2 });
      const r2 = await svc.fetchPreBuy('0xTTL', 'bsc', { buyWallets: 2, buyVolumeBnb: 1 }); // 地址大小写归一
      check('C8 TTL 内复用：第二次零 API 调用 + fromCache=true + attention 按本次买盘重算（缓存条目不被污染）',
        apiCalls.length === 1 && r2.fromCache === true && r2.attention.buyWallets === 2 && r1.attention.buyWallets === 4
        && r1.attention.visitorsPerBuyBnb === 0, JSON.stringify([r1.attention, r2.attention]));
      check('C8b 返回对象是副本（改返回值不污染缓存）', r1 !== r2 && r1.summary === r2.summary);
      const svc0 = mk({ perTokenTtlMs: 0 });
      apiCalls.length = 0;
      await svc0.fetchPreBuy('0xttl0', 'bsc', null); await svc0.fetchPreBuy('0xttl0', 'bsc', null);
      check('C9 TTL=0 → 每次硬调', apiCalls.length === 2);
    }
    {
      const svc = mk({ failCooldownMs: 10000 });
      apiCalls.length = 0; stubBehavior = { error: new Error('boom') };
      const r1 = await svc.fetchPreBuy('0xcool', 'bsc', null);
      const r2 = await svc.fetchPreBuy('0xcool', 'bsc', null);
      check('C10 失败冷却：冷却期内 status=cooldown、零重打、passed=true', r1.status === 'error' && r2.status === 'cooldown'
        && r2.passed === true && apiCalls.length === 1, JSON.stringify([r1.status, r2.status, apiCalls.length]));
    }
    {
      const svc = mk();
      apiCalls.length = 0; stubBehavior = { delayMs: 80, response: CI_INFO };
      const [a, b] = await Promise.all([svc.fetchPreBuy('0xjoin', 'bsc', null), svc.fetchPreBuy('0xjoin', 'bsc', null)]);
      check('C11 inflight join：同票并发合一次请求', apiCalls.length === 1 && a.status === 'ok' && b.status === 'ok');
      svc.destroy();
      check('C12 destroy 清缓存', svc._cache.size === 0 && svc._inflight.size === 0);
    }
    check('C13 配置非法值回落缺省（timeoutMs 负数 / 字符串）',
      mk({ timeoutMs: -1 })._timeoutMs === 3000 && mk({ perTokenTtlMs: 'x' })._ttlMs === 5000 && mk({ failCooldownMs: NaN })._failCooldownMs === 10000);
  });

  console.log('D. 引擎 _evaluateBuyPath 挂点行为（桩对象驱动真方法）');
  {
    // TradeSignal.save 打桩（真 save 走 DB）
    const origSave = TradeSignal.prototype.save;
    let saveCount = 0;
    TradeSignal.prototype.save = async function () { saveCount++; this._insertedRow = { id: 'sig-1' }; return 'sig-1'; };

    const mkEng = (over = {}) => {
      const calls = [];
      const eng = Object.create(FourMemeWssTradingEngine.prototype);
      Object.assign(eng, {
        _experimentId: 'exp-t316',
        calls,
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        _buyingTokens: new Set(), _buyBlockedTokens: new Set(), _cheatBlockedTokens: new Set(),
        _narrativeBlockedTokens: new Set(), _tokenBlacklist: new Map(), _manualBuyLocks: new Set(),
        _narrativeTriggerStates: new Map(),
        _cheatCheckService: { enabled: false },
        _buySignalThrottle: { admit: () => ({ ok: true }) },
        metrics: { buySignalThrottled: 0 },
        _signalGateExcludedIds: () => null,
        _sgTriggerCount: () => 0,
        _sgRecordTrigger: () => calls.push('sgRecordTrigger'),
        _strategyEngine: { evaluate: () => STRAT },
        _factorAggregator: {
          getTokenState: () => ({}), markBuyFire() {}, clearBuyFire() {}, setBuyState() {},
          markBoughtByPointType() {}, markEntryActivity() {}, markEntryWeakZhuang() {},
        },
        _tokenPool: { getCurrentRound: () => 0, markAsBought() {}, recordStrategyExecution() {} },
        dataService: { updateTokenStatus: async () => {} },
        _gateLayerUnified: true,
        _classifyPointType: () => ({ type: 'steady_trend_climb', label: '趋势成形币', version: 'PT163', policy: {}, snapshot: {} }),
        _gateLayerEvaluate: async () => ({ pass: true, t189SbwBurst: false, primary: null, reason: null }),
        _fpRetryOnReject: async () => { calls.push('fpRetryOnReject'); },
        _registerSignalRow: () => {}, // 进程内 signal 行缓存（真实现读 _signalRowCache）
        _updateSignalMetadata: async (sid, patch) => { calls.push('updateSignalMetadata'); eng.metaWrites.push({ sid, patch }); },
        _updateSignalStatus: async (sid, st) => { calls.push('updateSignalStatus:' + st); },
        processSignal: async () => { calls.push('processSignal'); return { success: false, reason: 'stub-no-buy' }; },
        _resetAccountRecheckFor() {}, _resetGmgnEntryFor() {}, _recordGmgnEntryBuyObs() {},
        _burstCooldown: null, _isLive: false, _cardsEnabled: true, _buyAmountFor: () => 0.2,
        metaWrites: [],
      }, over);
      // currentBalance 在原型上是只读 getter（Object.assign 赋不了）——成功路径日志读它，实例级覆盖
      Object.defineProperty(eng, 'currentBalance', { value: 100, configurable: true, writable: true });
      if (!over._gmgnPreBuyService) eng._gmgnPreBuyService = new GmgnPreBuyService({ timeoutMs: 1000 }, null);
      return eng;
    };
    const STRAT = { id: 'buy_0_19', name: '买入策略 P19', action: 'buy', priority: 19, cards: 4,
      signalGate: { maxTriggers: 1, cheatRecheck: false, bpPassLevels: ['good', 'neutral'] } };
    const TOKEN = { token: ADDR, chain: 'bsc', symbol: 'CI', strategyExecutions: { preset: 1 } };
    const FACTORS = { currentPrice: 2.35e-6, currentPriceBnb: 3.1e-9, age: 0.9, tradeCount: 40, buyWallets: 3, buyVolumeBnb: 1.2 };
    const run = (eng, opts) => FourMemeWssTradingEngine.prototype._evaluateBuyPath.call(eng, TOKEN, FACTORS, { platform: 'flap' }, opts);
    const order = (eng) => { calls.push('gmgnPreBuy'); }; // 占位（真实次序断言见下）

    await withKey(async () => {
      // D1 全链放行：恰一次 GMGN 调用、早于 processSignal、metadata 落位
      apiCalls.length = 0; stubBehavior = { response: CI_INFO };
      let eng = mkEng({ _gmgnPreBuyEnabled: true });
      const svcFetch = eng._gmgnPreBuyService.fetchPreBuy.bind(eng._gmgnPreBuyService);
      eng._gmgnPreBuyService.fetchPreBuy = async (...a) => { eng.calls.push('gmgnPreBuy'); return svcFetch(...a); };
      let r = await run(eng);
      const gp = eng.metaWrites.find((w) => w.patch.gmgnPreBuy);
      check('D1 全链放行 → GMGN 恰一次调用，且早于 processSignal（下单之前）',
        apiCalls.length === 1 && eng.calls.indexOf('gmgnPreBuy') > -1
        && eng.calls.indexOf('gmgnPreBuy') < eng.calls.indexOf('processSignal'), JSON.stringify(eng.calls));
      check('D1b gmgnPreBuy 落 signal metadata（status=ok + summary + raw + attention；买盘上下文来自 fire 因子表）',
        gp && gp.sid === 'sig-1' && gp.patch.gmgnPreBuy.status === 'ok' && gp.patch.gmgnPreBuy.summary.holderCount === 7
        && gp.patch.gmgnPreBuy.raw.wallet_tags_stat.bundler_wallets === 3 && gp.patch.gmgnPreBuy.attention.buyWallets === 3
        && gp.patch.gmgnPreBuy.attention.buyVolumeBnb === 1.2, JSON.stringify(gp && Object.keys(gp.patch)));
      check('D1c 与既有通过路径合并为同一次 metadata 写（不新增 DB 往返）',
        eng.metaWrites.filter((w) => w.patch.gmgnPreBuy).length === 1
        && gp.patch.preBuyCheckResult && gp.patch.trendFactors && ('gmgnCheck' in gp.patch));
      check('D1d 买路径继续执行到下单（processSignal 恰一次）',
        eng.calls.filter((c) => c === 'processSignal').length === 1 && r.success === false && r.reason === 'stub-no-buy', JSON.stringify(r));
      check('D1e 调用链=bsc 原地址', apiCalls.length === 1 && apiCalls[0].chain === 'bsc' && apiCalls[0].address === ADDR);

      // D2 pointType normal 丢弃 → 零 GMGN 调用
      apiCalls.length = 0; stubBehavior = { response: CI_INFO };
      eng = mkEng({ _gmgnPreBuyEnabled: true, _classifyPointType: () => ({ type: 'normal', label: '兜底', policy: {} }) });
      r = await run(eng);
      check('D2 前置拦截·pointType normal 丢弃 → 零 GMGN 调用、不下单',
        apiCalls.length === 0 && !eng.calls.includes('processSignal') && /未归入任何点位类型/.test(r.reason));

      // D3 统一门层拒（FP 拒 → 登记 fpRetry）→ 零 GMGN 调用
      apiCalls.length = 0;
      eng = mkEng({ _gmgnPreBuyEnabled: true,
        _gateLayerEvaluate: async () => ({ pass: false, primary: { gate: 'fp', reason: 'act_low' }, reason: 'factor_gate_act_low' }) });
      r = await run(eng);
      check('D3 前置拦截·统一门层拒（FP）→ 零 GMGN 调用、登记 fpRetry、不下单',
        apiCalls.length === 0 && eng.calls.includes('fpRetryOnReject') && !eng.calls.includes('processSignal'), JSON.stringify(eng.calls));

      // D3b 非 FP 拒（BP fail-closed）→ 同样零调用、不登记 fpRetry
      apiCalls.length = 0;
      eng = mkEng({ _gmgnPreBuyEnabled: true,
        _gateLayerEvaluate: async () => ({ pass: false, primary: { gate: 'bp', reason: 'bp_gate_insufficient_history' }, reason: 'bp_gate_insufficient_history' }) });
      r = await run(eng);
      check('D3b 前置拦截·统一门层拒（BP）→ 零 GMGN 调用、不登记 fpRetry', apiCalls.length === 0 && !eng.calls.includes('fpRetryOnReject'));

      // D3c Jev 代/混代包（非统一门层）：旧门链 FP 拒 → 零调用
      apiCalls.length = 0;
      eng = mkEng({ _gmgnPreBuyEnabled: true, _gateLayerUnified: false,
        _factorGateEvaluate: async () => ({ pass: false, reason: 'factor_gate_act_low' }) });
      r = await run(eng);
      check('D3c 前置拦截·旧门链（非统一门层）FP 拒 → 零 GMGN 调用',
        apiCalls.length === 0 && !eng.calls.includes('processSignal'), JSON.stringify(eng.calls));

      // D4 T110 节流拦截 → 零调用
      apiCalls.length = 0;
      eng = mkEng({ _gmgnPreBuyEnabled: true, _buySignalThrottle: { admit: () => ({ ok: false, reason: 'cooldown' }) } });
      r = await run(eng);
      check('D4 前置拦截·T110 节流 → 零 GMGN 调用', apiCalls.length === 0 && /节流/.test(r.reason));

      // D5 manualBuyLock（检查窗内上锁，执行前收口）→ 零调用
      apiCalls.length = 0; stubBehavior = { response: CI_INFO };
      eng = mkEng({ _gmgnPreBuyEnabled: true });
      eng._manualBuyLocks.add(ADDR);
      r = await run(eng);
      check('D5 前置拦截·禁止买入锁（执行前收口）→ 零 GMGN 调用、信号置 failed',
        apiCalls.length === 0 && !eng.calls.includes('processSignal') && eng.calls.includes('updateSignalStatus:failed'), JSON.stringify(eng.calls));

      // D6 fail-open 三形状：未索引 / 超时 / 异常 → 照常下单，metadata 如实记录
      for (const [label, behavior, expectStatus] of [
        ['未索引', { response: null }, 'not_indexed'],
        ['超时', { delayMs: 400 }, 'timeout'],
        ['异常', { error: new Error('HTTP 500') }, 'error'],
      ]) {
        apiCalls.length = 0; stubBehavior = behavior;
        eng = mkEng({ _gmgnPreBuyEnabled: true, _gmgnPreBuyService: new GmgnPreBuyService({ timeoutMs: 60 }, null) });
        r = await run(eng);
        const w = eng.metaWrites.find((x) => x.patch.gmgnPreBuy);
        check(`D6 fail-open·${label} → processSignal 照常恰一次，metadata.gmgnPreBuy.status=${expectStatus}`,
          eng.calls.filter((c) => c === 'processSignal').length === 1 && w && w.patch.gmgnPreBuy.status === expectStatus
          && w.patch.gmgnPreBuy.passed === true, JSON.stringify(w && w.patch.gmgnPreBuy && w.patch.gmgnPreBuy.status));
      }

      // D6b ★事故现场反证：GMGN 429 RATE_LIMIT_BANNED 不得拦买（乌龟案 0x0adad648…7777）
      apiCalls.length = 0;
      stubBehavior = { error: new Error('GET /v1/token/info failed: HTTP 429 code=429 error=RATE_LIMIT_BANNED') };
      eng = mkEng({ _gmgnPreBuyEnabled: true });
      r = await run(eng);
      check('D6b ★事故现场反证：GMGN 429 封禁 → 仍下单（processSignal 恰一次）',
        eng.calls.filter((c) => c === 'processSignal').length === 1);

      // D7 service 自身抛错（接线级异常）→ 吞掉放行 + warn 留痕
      apiCalls.length = 0;
      const warns = [];
      eng = mkEng({ _gmgnPreBuyEnabled: true,
        logger: { info() {}, warn: (_e, mod, msg) => warns.push(`${mod}|${msg}`), error() {}, debug() {} },
        _gmgnPreBuyService: { fetchPreBuy: async () => { throw new Error('wiring exploded'); } } });
      r = await run(eng);
      const w7 = eng.metaWrites.find((x) => x.patch.gmgnPreBuy);
      check('D7 fetchPreBuy 抛错 → 吞掉放行仍下单 + warn 留痕 + metadata 记 error',
        eng.calls.filter((c) => c === 'processSignal').length === 1 && warns.some((x) => x.includes('买前 GMGN 采集异常放行') && x.includes('wiring exploded'))
        && w7 && w7.patch.gmgnPreBuy.status === 'error' && /wiring exploded/.test(w7.patch.gmgnPreBuy.failReason), JSON.stringify(warns));

      // D8 机制关（enabled 缺省/false）→ 零调用、metadata 无 gmgnPreBuy 键
      apiCalls.length = 0; stubBehavior = { response: CI_INFO };
      eng = mkEng({ _gmgnPreBuyEnabled: false, _gmgnPreBuyService: null });
      r = await run(eng);
      const w8 = eng.metaWrites.find((x) => x.patch.preBuyCheckResult);
      check('D8 机制关 → 零 GMGN 调用、通过路径 metadata 无 gmgnPreBuy 键、照常下单',
        apiCalls.length === 0 && eng.calls.filter((c) => c === 'processSignal').length === 1 && w8 && !('gmgnPreBuy' in w8.patch));

      // D9 FP 重试续跑（opts.resume）：同一信号续跑到确认买入 → 同样采集，metadata 写回原信号行
      apiCalls.length = 0; stubBehavior = { response: CI_INFO };
      eng = mkEng({ _gmgnPreBuyEnabled: true });
      saveCount = 0;
      r = await run(eng, { resume: { strategy: STRAT, signalId: 'sig-9', gateLayer: { pass: true, t189SbwBurst: false }, signalRegisteredAt: Date.now() } });
      const w9 = eng.metaWrites.find((x) => x.patch.gmgnPreBuy);
      check('D9 续跑（FP 重评通过）→ 不重复落信号行、GMGN 恰一次、快照写回原信号 sig-9、下单',
        saveCount === 0 && apiCalls.length === 1 && w9 && w9.sid === 'sig-9' && eng.calls.filter((c) => c === 'processSignal').length === 1,
        JSON.stringify([saveCount, apiCalls.length, w9 && w9.sid]));

      // D10 买入成功路径：采集之后的成功分支照常走完
      apiCalls.length = 0; stubBehavior = { response: CI_INFO };
      eng = mkEng({ _gmgnPreBuyEnabled: true,
        processSignal: async () => { eng.calls.push('processSignal'); return { success: true, priceUsd: 2.4e-6, priceBnb: 3.2e-9 }; } });
      r = await run(eng);
      check('D10 下单成功路径 → {success:true}（采集不改变成功语义）', r.success === true && apiCalls.length === 1, JSON.stringify(r));

      TradeSignal.prototype.save = origSave;
    });
  }

  console.log('E. 源码锁');
  {
    const ENG_SRC = read('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
    const BT_SRC = read('src/trading-engine/implementations/BacktestEngine.js');
    const SVC_SRC = read('src/trading-engine/core/GmgnPreBuyService.js');
    const DEF = JSON.parse(read('config/default.json'));

    const iGate = ENG_SRC.indexOf('const gl = (opts.resume && opts.resume.gateLayer)');
    const iPreBuyReject = ENG_SRC.indexOf('预检查失败: ${blockReason}');
    const iGmgnLayer = ENG_SRC.indexOf('第三层：GMGN 条件');
    const iLock = ENG_SRC.indexOf('预检查通过但禁止买入锁定中（检查窗内上锁）');
    const iPreBuyHook = ENG_SRC.indexOf('this._gmgnPreBuyService.fetchPreBuy(');
    const iPass = ENG_SRC.indexOf('预检查通过：补全信号元数据后执行');
    const iOrder = ENG_SRC.indexOf('const result = await this.processSignal(signal, signalId)');
    check('E1 ★挂点顺序：统一门层 → 预检查拒 → 旧 GMGN 第三层 →（通过路径注释）→ 禁止买入锁收口 → ★买前采集 → processSignal',
      [iGate, iPreBuyReject, iGmgnLayer, iLock, iPreBuyHook, iPass, iOrder].every((v) => v > 0)
      && iGate < iLock && iPreBuyReject < iLock && iGmgnLayer < iPass && iPass < iLock
      && iLock < iPreBuyHook && iPreBuyHook < iOrder,
      [iGate, iPreBuyReject, iGmgnLayer, iPass, iLock, iPreBuyHook, iOrder].join(','));
    check('E1b 买前采集恰一个调用点（无第二处旁路调用）', (ENG_SRC.match(/_gmgnPreBuyService\.fetchPreBuy\(/g) || []).length === 1);
    check('E2 ★回测零接线：BacktestEngine 全文无 gmgnPreBuy / GmgnPreBuy 引用',
      !/gmgnPreBuy|GmgnPreBuy/i.test(BT_SRC));
    check('E3 仅虚拟/实盘实时引擎接入（引擎文件构造点 + enabled === true 物化）',
      /this\._gmgnPreBuyEnabled = gpbCfg\.enabled === true/.test(ENG_SRC)
      && /this\._mergedWsConfig\(\)\.gmgnPreBuy \|\| \{\}/.test(ENG_SRC)
      && /new \(require\('\.\.\/core\/GmgnPreBuyService'\)\.GmgnPreBuyService\)\(gpbCfg, this\.logger\)/.test(ENG_SRC));
    check('E4 启动横幅行 + stop 清理',
      ENG_SRC.includes('👁️ GMGN 买前观测已启用 | timeout=') && ENG_SRC.includes('if (this._gmgnPreBuyService) this._gmgnPreBuyService.destroy();'));
    check('E5 default.json 段形状（缺省关 + 3000/5000/10000/saveRaw）与实盘告警开关',
      DEF.fourmemeWs.gmgnPreBuy && DEF.fourmemeWs.gmgnPreBuy.enabled === false
      && DEF.fourmemeWs.gmgnPreBuy.timeoutMs === 3000 && DEF.fourmemeWs.gmgnPreBuy.perTokenTtlMs === 5000
      && DEF.fourmemeWs.gmgnPreBuy.failCooldownMs === 10000 && DEF.fourmemeWs.gmgnPreBuy.saveRaw === true
      && DEF.telegram.liveAlerts.enabled === true, JSON.stringify([DEF.fourmemeWs.gmgnPreBuy, DEF.telegram]));
    check('E6 ★既有 GMGN 第三层源码锁不受影响（_test_gmgn_check_layer D 段同款）',
      iPreBuyReject !== -1 && iGmgnLayer > iPreBuyReject && iPass > iGmgnLayer && iOrder > iPass
      && (ENG_SRC.match(/gmgnCheck: gmgnCheckInfo/g) || []).length === 2);
    check('E7 service 永不 passed:false（观测层；升级过滤门时须显式立法）',
      (SVC_SRC.match(/passed:\s*(true|false)/g) || []).every((m) => m === 'passed: true'));
    check('E8 service 迟到 rejection 防线（catch 兜底 + 硬超时竞速）',
      SVC_SRC.includes('reqPromise.catch(() => {});') && SVC_SRC.includes('Promise.race([reqPromise, timeoutPromise])'));

    // 信号页卡片
    const JS_SRC = read('src/web/static/js/experiment_signals.js');
    const TPL_SRC = read('src/web/templates/experiment_signals.html');
    check('E9 信号页：读取 metadata.gmgnPreBuy + 卡片 + 原始 JSON 折叠 + 模板版本号已 bump（460）',
      JS_SRC.includes('const gmgnPreBuyInfo = metadata.gmgnPreBuy || null;')
      && JS_SRC.includes('👁️ GMGN 买前快照（Token API · 下单前实时）')
      && JS_SRC.includes('GMGN 原始响应 JSON') && JS_SRC.includes('${gmgnPreBuyHtml}')
      && TPL_SRC.includes('/static/js/experiment_signals.js?v=471'));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed === 0) process.exitCode = 0;
})().catch((e) => { console.error(e); process.exit(1); });
