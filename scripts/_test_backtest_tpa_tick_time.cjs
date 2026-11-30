/**
 * 回测 TPA 钱包索引的 tick 时间字段（T266 事故修复，2026-11-30）——零 DB 零网络
 *
 * 事故：BacktestEngine._loadWssTicks 组装的回放 tick 对象只带 timestamp、不带 block_time；
 *   TpaGateService.setWalletTicksIndex 注入后，_fetchWalletTicksBatch 的 as-of 截窗与 buildProfileFromTicks
 *   都按 t.block_time 取时间 → 缺字段的行 `new Date(undefined)`=NaN、比较恒 false → **静默过滤**。
 *   只有被门层 memPullTicksFromIndex（T148d）就地补过的行可见 → 钱包画像只剩「已出过买信号的票」上的 ticks。
 *   T264 / T266 的全部回测 TPA 臂（集合窗 389/390 拦、w1003 评估 453 票仅放行 3）建立在这份残缺画像上；
 *   live / virtual（ingestWalletTick / preloadRecentWalletTicks 喂落表行）不受影响。
 *
 *   A. 事故现场反证（真实 TpaGateService + 真实 memPullTicksFromIndex + 真实 buildProfileFromTicks / scoreProfile）
 *   B. 修复 ensureTicksBlockTime：行数 / 格式 / 幂等 / 既有 block_time 不动 / 两字段都缺不动
 *   C. 修复后画像 = 全量 ticks（含从未被门层 pull 过的票）；as-of 截窗照常生效；门层 mem pull 与修复互不干扰
 *   D. 源码锁：_runLoadPipeline 里 ensureTicksBlockTime 先于 setWalletTicksIndex；服务侧对缺字段行告警计数
 *
 * 打桩惯例同 _test_backtest_case_channel.cjs（require.cache 哨兵防 lazy require 拉起真实 collector 依赖链）。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

function stubModule(p, exportsObj) {
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj, children: [] };
}
stubModule(require.resolve('../src/collectors/flap-ankr-ws-collector'), { FLAP_TOTAL_SUPPLY: 1111111111 });
stubModule(require.resolve('../src/collectors/gang-ankr-ws-collector'), { GANG_TOTAL_SUPPLY: 2222222222 });

const ENGINE_PATH = path.join(__dirname, '..', 'src', 'trading-engine', 'implementations', 'BacktestEngine.js');
const TPA_PATH = path.join(__dirname, '..', 'src', 'market-analysis', 'tpa-gate.js');
const { ensureTicksBlockTime, memPullTicksFromIndex } = require(ENGINE_PATH);
const { TpaGateService } = require(TPA_PATH);

let pass = 0, fail = 0;
function check(label, fn) {
  try { fn(); pass++; console.log(`  ✓ ${label}`); }
  catch (e) { fail++; console.error(`  ✗ ${label}\n      ${e.message}`); }
}
async function checkAsync(label, fn) {
  try { await fn(); pass++; console.log(`  ✓ ${label}`); }
  catch (e) { fail++; console.error(`  ✗ ${label}\n      ${e.stack || e.message}`); }
}

// ── 夹具 ──
const W = '0x' + 'a'.repeat(40);            // 持仓钱包（sender=trader）
const TOK_A = '0x' + 'b'.repeat(40);        // 普通票
const TOK_B = '0x' + 'c'.repeat(40);        // 流水盘票（带砸盘归因段）
const T0 = Date.parse('2026-10-03T00:00:00Z');
const ASOF = T0 + 60_000;
/** 回放 tick 形状 = BacktestEngine._loadWssTicks 的 push 字面量：有 timestamp、无 block_time */
function replayTick(tok, ts, bnb, type, logIndex) {
  return {
    token_address: tok, trade_type: type, trader_address: W, sender_address: W,
    price_bnb: 1e-9, price_usd: 7.5e-7, bnb_amount: bnb, token_amount: bnb / 1e-9,
    block_number: 125000000, timestamp: ts, tx_hash: '0x' + 'f'.repeat(64), log_index: logIndex,
    price_outlier: false, platform: 'flap', quote_token: null,
  };
}
function freshTicks() {
  return [
    replayTick(TOK_A, T0 + 10_000, 0.5, 'buy', 1),
    replayTick(TOK_A, T0 + 20_000, 0.25, 'sell', 2),
    replayTick(TOK_B, T0 + 30_000, 0.3, 'buy', 3),     // TOK_B 从未被门层 pull 过
    replayTick(TOK_B, T0 + 40_000, 0.2, 'sell', 4),
  ];
}
const perTokenIndex = (ticks) => {
  const idx = new Map();
  for (const t of ticks) { if (!idx.has(t.token_address)) idx.set(t.token_address, []); idx.get(t.token_address).push(t); }
  return idx;
};
/** 分类行缓存（_normalizeTokenProfile 产物形状）——全命中 → _fetchTokenProfiles 零查询 */
const LABELS = new Map([
  [TOK_A, { category: 'normal', flashCrashPeriod: null, violentCrashBlocks: [], firstTickTime: T0 + 5_000, classifiedAtMs: T0 + 60_000, categoryVisibleAtMs: T0 + 60_000 }],
  [TOK_B, { category: 'wash', flashCrashPeriod: { peakTime: T0 + 25_000, floorTime: T0 + 50_000, peakPrice: 2e-9, floorPrice: 8e-10 }, violentCrashBlocks: [], firstTickTime: T0 + 25_000, classifiedAtMs: T0 + 60_000, categoryVisibleAtMs: T0 + 60_000 }],
]);
// 任何对 DB 的触碰立即抛出（索引注入后 DB 分支不可达——FAKE_CLIENT 反证同款）
const THROWING_CLIENT = { from: () => { throw new Error('DB 分支不可达（索引已注入）'); } };
function makeSvc(ticks, { logger } = {}) {
  const svc = new TpaGateService({ profileLookbackDays: 36500 }, { logger });
  svc._getClient = () => THROWING_CLIENT;
  svc._tokenProfileCache = new Map(LABELS);
  svc.setWalletTicksIndex(ticks);
  return svc;
}
const walletProfile = async (svc) => (await svc._computeWalletProfilesBatch([{ address: W, net: 1 }], ASOF))[0];
const FA = () => ({ _walletNetTokens: new Map([[W, 1000]]), creatorAddress: null, totalSupply: 1e9, totalBuyTokens: 1000, totalSellTokens: 0 });
// 捕获服务侧 console 日志（无 _logger 时 log() 走 console.log）
function captureLogs(fn) {
  const lines = []; const orig = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  try { return { ret: fn(), lines }; } finally { console.log = orig; }
}

(async function main() {
  console.log('A. 事故现场反证（回放 tick 只带 timestamp）');
  await checkAsync('A1 注入后钱包画像恒空：4 笔 ticks 全部被 as-of 截窗静默过滤（tickCount 0、不抛错）', async () => {
    const svc = makeSvc(freshTicks());
    const m = await svc._fetchWalletTicksBatch(svc._getClient(), [W], new Date(T0 - 1000).toISOString(), new Date(ASOF).toISOString());
    assert.strictEqual(m.size, 0, '索引里有 4 笔，取数却为空');
    const p = await walletProfile(svc);
    assert.strictEqual(p.tickCount, 0); assert.strictEqual(p.tokenCount, 0); assert.strictEqual(p.totalBnb, 0);
  });
  await checkAsync('A2 空画像的分数签名 = 0.25（成交额 0 + 单笔 0 + 持仓 0.25，无案底可封顶）', async () => {
    const r = await makeSvc(freshTicks()).evaluate({ tokenAddress: TOK_A, faState: FA(), asOfMs: ASOF });
    assert.strictEqual(r.status, 'assessed'); assert.strictEqual(r.holdersAnalyzed, 1); assert.strictEqual(r.score, 0.25);
  });
  await checkAsync('A3 只有被门层 mem pull 过的票可见：对 TOK_A 做一次 memPullTicksFromIndex（T148d 就地补 block_time）→ 画像只剩 TOK_A 的 2 笔，TOK_B 的砸盘段卖出不可见', async () => {
    const ticks = freshTicks();
    const svc = makeSvc(ticks);
    memPullTicksFromIndex(perTokenIndex(ticks), TOK_A, ASOF);
    assert.strictEqual(ticks[0].block_time, new Date(T0 + 10_000).toISOString(), 'mem pull 就地补了 TOK_A 的行');
    assert.strictEqual(ticks[2].block_time, undefined, 'TOK_B 的行仍缺 block_time');
    const p = await walletProfile(svc);
    assert.strictEqual(p.tickCount, 2); assert.strictEqual(p.tokenCount, 1);
    assert.strictEqual(Math.round(p.totalBnb * 1e6) / 1e6, 0.75);
    assert.strictEqual(p.earlyLargeBuyCount, 1);
    assert.strictEqual(p.crashLargeSellCount, 0, 'TOK_B 的砸盘段卖出被静默过滤'); assert.strictEqual(p.badSellCount, 0);
  });

  console.log('B. 修复 ensureTicksBlockTime');
  check('B1 按 timestamp 就地补 block_time：返回补写行数 4', () => {
    const ticks = freshTicks();
    assert.strictEqual(ensureTicksBlockTime(ticks), 4);
    assert.ok(ticks.every((t) => typeof t.block_time === 'string'));
  });
  check('B2 格式 = timestamp 的 ISO（与 T148d 同款），解析回同一毫秒', () => {
    const ticks = freshTicks(); ensureTicksBlockTime(ticks);
    ticks.forEach((t) => { assert.strictEqual(t.block_time, new Date(t.timestamp).toISOString()); assert.strictEqual(Date.parse(t.block_time), t.timestamp); });
  });
  check('B3 幂等：二次调用补写 0 行；既有 block_time 原值不动；两字段都缺的行不动且不计', () => {
    const ticks = freshTicks(); ensureTicksBlockTime(ticks);
    const before = ticks.map((t) => t.block_time);
    const keep = { token_address: TOK_A, block_time: '2026-10-03T00:00:01+00:00', timestamp: T0 + 1000 };
    const none = { token_address: TOK_A };
    assert.strictEqual(ensureTicksBlockTime([...ticks, keep, none]), 0);
    ticks.forEach((t, i) => assert.strictEqual(t.block_time, before[i]));
    assert.strictEqual(keep.block_time, '2026-10-03T00:00:01+00:00');
    assert.ok(!('block_time' in none));
    assert.strictEqual(ensureTicksBlockTime([]), 0);
  });

  console.log('C. 修复后画像 = 全量 ticks');
  await checkAsync('C1 从未被门层 pull 的 TOK_B 也进画像：4 笔 / 2 票 / 1.25 BNB；早期买入候选 2、砸盘段卖出 1/1（TOK_B wash）', async () => {
    const ticks = freshTicks(); ensureTicksBlockTime(ticks);
    const p = await walletProfile(makeSvc(ticks));
    assert.strictEqual(p.tickCount, 4); assert.strictEqual(p.tokenCount, 2);
    assert.strictEqual(Math.round(p.totalBnb * 1e6) / 1e6, 1.25);
    assert.strictEqual(p.earlyLargeBuyCount, 2); assert.strictEqual(p.badBuyCount, 1);
    assert.strictEqual(p.crashLargeSellCount, 1); assert.strictEqual(p.badSellCount, 1);
  });
  await checkAsync('C2 票级分从空画像签名 0.25 变为真实画像：靶向率 max(1/2, 1/1)=1 → 恶意封顶 0.24', async () => {
    const ticks = freshTicks(); ensureTicksBlockTime(ticks);
    const r = await makeSvc(ticks).evaluate({ tokenAddress: TOK_A, faState: FA(), asOfMs: ASOF });
    assert.strictEqual(r.status, 'assessed'); assert.strictEqual(r.holdersAnalyzed, 1); assert.strictEqual(r.score, 0.24); assert.strictEqual(r.hit, true);
  });
  await checkAsync('C3 as-of 截窗照常生效（严格 since < t < asOf）：锚早于全部 ticks → 0 笔；锚恰在第 2 笔当刻 → 仅 1 笔（当刻行不含）；锚在第 2 笔之后 → 2 笔；锚在末笔之后 → 4 笔', async () => {
    const ticks = freshTicks(); ensureTicksBlockTime(ticks);
    const svc = makeSvc(ticks); const client = svc._getClient();
    const since = new Date(T0 - 1000).toISOString();
    const n = async (asOfMs) => { const m = await svc._fetchWalletTicksBatch(client, [W], since, new Date(asOfMs).toISOString()); return m.has(W) ? m.get(W).length : 0; };
    assert.strictEqual(await n(T0 + 5_000), 0);
    assert.strictEqual(await n(T0 + 20_000), 1);
    assert.strictEqual(await n(T0 + 21_000), 2);
    assert.strictEqual(await n(ASOF), 4);
    assert.strictEqual(await n(T0 + 1_000), 0, '窗内零行 → 不 set（与 DB 路径「仅非空 set」一致）');
  });
  await checkAsync('C4 与门层 mem pull 互不干扰：补过的行再被 mem pull，block_time 原值不动、返回行形状不变', async () => {
    const ticks = freshTicks(); ensureTicksBlockTime(ticks);
    const before = ticks.map((t) => t.block_time);
    const pulled = memPullTicksFromIndex(perTokenIndex(ticks), TOK_B, T0 + 35_000);
    assert.strictEqual(pulled.rows.length, 1); assert.strictEqual(pulled.rows[0].token_address, TOK_B);
    assert.strictEqual(pulled.rows[0].block_time, before[2]);
    ticks.forEach((t, i) => assert.strictEqual(t.block_time, before[i]));
  });

  console.log('D. 源码锁与告警');
  check('D1 BacktestEngine._runLoadPipeline：ensureTicksBlockTime(this._ticks) 先于 tpa.setWalletTicksIndex(this._ticks)，后者恰一处', () => {
    const src = fs.readFileSync(ENGINE_PATH, 'utf8');
    const body = src.slice(src.indexOf('async _runLoadPipeline()'), src.indexOf('async _preloadTpaTokenProfiles('));
    const iFix = body.indexOf('ensureTicksBlockTime(this._ticks)');
    const iInject = body.indexOf('tpa.setWalletTicksIndex(this._ticks)');
    assert.ok(iFix > 0, '未调用 ensureTicksBlockTime');
    assert.ok(iInject > iFix, 'setWalletTicksIndex 先于补 block_time');
    assert.strictEqual(src.split('tpa.setWalletTicksIndex(this._ticks)').length - 1, 1);
  });
  check('D2 服务侧 setWalletTicksIndex 对缺 block_time 的行告警计数（只告警不改写）；行齐全时无告警', () => {
    const bad = freshTicks();
    const c1 = captureLogs(() => makeSvc(bad));
    const warn = c1.lines.find((l) => l.includes('setWalletTicksIndex') && l.includes('缺 block_time'));
    assert.ok(warn, '缺字段未告警'); assert.ok(warn.includes('4/4'), `计数不符: ${warn}`);
    assert.ok(bad.every((t) => t.block_time === undefined), '服务侧不得改写入参');
    const good = freshTicks(); ensureTicksBlockTime(good);
    const c2 = captureLogs(() => makeSvc(good));
    assert.ok(!c2.lines.some((l) => l.includes('缺 block_time')), '行齐全仍告警');
  });

  console.log(`\n${fail === 0 ? '✅' : '❌'} 回测 TPA tick 时间字段单测：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
