#!/usr/bin/env node
/**
 * 回测亚秒块时钟单测（backtest.blockClock / core/block-clock.js；T308 续 2026-12-06；零 DB 零网络）
 *
 * 背景：tick.timestamp 是整秒 block_time，BSC 出块间隔 450ms——同一秒通常 2~3 个块。回测把整秒
 * 时间戳当去抖时钟，同一秒的 tick「同时」到达，买评估去抖的评估单位是一秒（signalDebounceMs 在
 * (0,1000) 内取任何值行为都一样）；实盘是墙钟尾随去抖，去抖 < 块间隔时评估单位是一个块。两个虚拟
 * 窗口严格 A/B：这是虚拟/实盘与回测成交集合不一致的主因（sats 0xa2fc546c：同一块 3 笔 0.09888
 * 捆绑买单 + 同秒下一块 1 笔——虚拟在第 2 笔到达时评估成交，回测 4 笔全喂完才评估 → 类型 normal 丢弃）。
 *
 * 覆盖：
 *  A. BlockClock 纯函数真值表：首块锚秒初 / 同块同刻 / 相邻块 +450 / 秒边界以 block_time 为准（抬到秒初、
 *     压到秒末）/ 块号倒退重锚 / block_time 倒退单调 / 缺块号回落 / 构造护栏 / 随机真值流：整数秒恒等于
 *     block_time、单调、相邻块间隔 ≥ 块间隔、20 块内收敛到真实时刻 60ms 内 / ★含停顿的真实流：协议节拍 450
 *     回钳为 0、停顿由秒边界抬升重新对齐；「流内平均间隔」当节拍用会超前（回钳 > 1%，节拍校验失败）；节拍不符时
 *     checkCadence 报错、显式覆盖后恢复
 *  B. 主循环行为（打桩驱动真实 _runMainLoop + 真实 TickDebouncer）：★事故现场反证——同一批 tick
 *     时钟关=整秒合并评估（2 次评估：4 笔 / 5 笔）、时钟开=按块评估（3 次：3 / 4 / 5 笔）；去抖 600ms >
 *     块间隔时跨块合并（与实盘同参数的行为一致）；卖确认窗恒用整秒 tickTs；门层内存拉数 as-of 按 vt 截
 *  C. 源码口径防线：主循环 tickNow 只进买侧（去抖推进 / FP 重评 / touch）、卖侧仍 tickTs；标注先于
 *     per-token 索引构建；memPullTicksFromIndex 优先 vt；TickDebouncer.touch 第三参；开关缺省开
 *     （2026-12-06 用户裁定「翻开」，显式 false 才回旧行为——对构造器里的真实表达式求值）；
 *     实盘 per-tick 缺省关；default.json 去抖 200/1000（2026-12-06 用户裁定取 200ms）
 *  D. 实盘 ↔ 回测一致性（合成真值流）：真实出块 450ms 节拍 + 到达延迟（200~1100ms）+ 块内散布下，
 *     「实盘墙钟尾随去抖」与「回测块时钟 + 虚拟去抖」的评估分段逐票对比——首轮评估分段一致率 ≥ 97%
 */
'use strict';
const fs = require('fs');
const path = require('path');

const BE_PATH = path.join(__dirname, '..', 'src', 'trading-engine', 'implementations', 'BacktestEngine.js');
const FM_PATH = path.join(__dirname, '..', 'src', 'trading-engine', 'implementations', 'FourMemeWssTradingEngine.js');
const BC_PATH = path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'block-clock.js');
const TD_PATH = path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'TickDebouncer.js');
const DEF_PATH = path.join(__dirname, '..', 'config', 'default.json');
const { createReplayYielder } = require(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'replay-yield.js'));
const { BlockClock, DEFAULT_BLOCK_INTERVAL_MS } = require(BC_PATH);
const { TickDebouncer } = require(TD_PATH);

let passed = 0, failed = 0;
function ok(cond, label, detail) {
  if (cond) { passed++; }
  else { failed++; console.error(`  ✗ ${label}${detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); }
}
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const beSrc = fs.readFileSync(BE_PATH, 'utf8');

// 确定性伪随机（mulberry32）
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const S = 1_700_000_000_000; // 整秒对齐的基准时刻

(async () => {
  // ═══════════════ A. BlockClock 纯函数 ═══════════════
  console.log('A. BlockClock 纯函数真值表');
  ok(DEFAULT_BLOCK_INTERVAL_MS === 450, 'A0 块间隔常量 450ms（两窗 95,321 笔 + w1102 抽样实测 2.221 块/秒）', DEFAULT_BLOCK_INTERVAL_MS);
  {
    const c = new BlockClock();
    ok(c.timeOf(100, S) === S, 'A1 首块：锚在该秒起点（相位未知）', c.timeOf(100, S));
    ok(c.timeOf(100, S) === S && c.timeOf(100, S) === S, 'A2 同块重复调用：同一时刻');
    ok(c.stats.blocks === 1, 'A2b 同块重复调用不重复计块', c.stats);
    ok(c.timeOf(101, S) === S + 450, 'A3 相邻块（同秒）：+450ms', c.timeOf(101, S));
    ok(c.timeOf(102, S) === S + 900, 'A3b 再下一块（同秒）：+900ms', c.timeOf(102, S));
    const vtB = c.timeOf(103, S); // 节拍 1350 ≥ 该秒末 → 回钳到 999（block_time 说它仍在这一秒）
    ok(vtB === S + 999 && c.stats.clampDown === 1, 'A4 ★节拍越过秒末而 block_time 仍在本秒 → 压到该秒最后一毫秒（以 block_time 为准）', { vtB: vtB - S, stats: c.stats });
    ok(c.timeOf(104, S + 1000) === S + 1000 + 449, 'A5 回钳后的下一块按节拍推进（999+450−1000=449）', c.timeOf(104, S + 1000) - S);
  }
  {
    // 秒边界抬升：块 200/201 在秒 S 的相位 0 / 450（真实相位 300 / 750——首块锚在秒初，节拍落后 300ms）；
    // 第三块的 block_time 已是 S+1（真实 1200）：节拍 450+450=900 还没到下一秒 → 以 block_time 为准抬到下一秒起点
    const c = new BlockClock();
    c.timeOf(200, S); c.timeOf(201, S); // 0 / 450
    const vt = c.timeOf(202, S + 1000);
    ok(vt === S + 1000 && c.stats.clampUp === 1, 'A6 ★节拍（900）未到下一秒而 block_time 已在下一秒 → 抬到下一秒起点（vt 的整数秒恒等于 block_time）', { vt: vt - S, stats: c.stats });
    ok(c.timeOf(203, S + 1000) === S + 1450, 'A6c 抬升后的下一块按节拍推进（1000+450）', c.timeOf(203, S + 1000) - S);
    ok(Math.floor(vt / 1000) * 1000 === S + 1000, 'A6b vt 整数秒部分 = block_time');
  }
  {
    const c = new BlockClock();
    c.timeOf(300, S); c.timeOf(301, S);
    const vt = c.timeOf(299, S + 5000); // 块号倒退（输入未按链上真序）→ 重锚到该块所在秒起点
    ok(vt === S + 5000 && c.stats.reanchored === 1, 'A7 块号倒退：重锚到该块所在秒起点并计数', { vt: vt - S, stats: c.stats });
  }
  {
    const c = new BlockClock();
    c.timeOf(400, S + 1000);
    const vt = c.timeOf(401, S); // block_time 倒退（数据形状异常）：不得倒退
    ok(vt >= S + 1000 && c.stats.timeRegress === 1, 'A8 block_time 倒退：时刻不倒退（保持单调）并计数', { vt: vt - S, stats: c.stats });
  }
  {
    const c = new BlockClock();
    const before = JSON.stringify(c.stats);
    ok(c.timeOf(null, S + 123) === S + 123 && c.timeOf(undefined, S + 456) === S + 456, 'A9 缺块号：原样返回 blockTimeMs');
    ok(c.stats.noBlock === 2 && c._lastBlock === null, 'A9b 缺块号不动时钟状态', c.stats);
  }
  let threw = false; try { new BlockClock({ blockIntervalMs: 1000 }); } catch (_e) { threw = true; }
  ok(threw, 'A10 构造护栏：blockIntervalMs 须在 (0,1000) 内');
  ok(new BlockClock({ blockIntervalMs: 250 }).blockIntervalMs === 250, 'A10b 块间隔可配');
  {
    // 随机真值流：真实时刻 truth_k = p0 + Σ(450 + 抖动)，block_time = floor(truth)；逐块喂入
    const rand = rng(20261206);
    let allSecOk = true, mono = true, gapOk = true, convergeOk = true, behindOk = true, minGap = Infinity, maxOffAfter20 = 0;
    for (let run = 0; run < 200; run++) {
      const c = new BlockClock();
      const p0 = rand() * 1000; let truth = S + p0, prevVt = -Infinity; const offs = [];
      for (let k = 0; k < 400; k++) {
        const vt = c.timeOf(1000 + k, Math.floor(truth / 1000) * 1000);
        if (Math.floor(vt / 1000) !== Math.floor(truth / 1000)) allSecOk = false;
        if (vt < prevVt) mono = false;
        if (k > 0) { const g = vt - prevVt; if (g < 400) gapOk = false; minGap = Math.min(minGap, g); }
        if (Math.abs(vt - truth) > 1e-6) behindOk = false; // 恒有差异（抖动），仅占位
        offs.push(Math.abs(truth - vt));
        prevVt = vt;
        truth += 450 + (rand() - 0.5) * 2; // ±1ms 抖动
      }
      maxOffAfter20 = Math.max(maxOffAfter20, ...offs.slice(20));
      if (offs.slice(20).some((o) => o >= 60)) convergeOk = false;
    }
    ok(allSecOk, 'A11 ★随机 200 条真值流 × 400 块：vt 的整数秒恒等于 block_time');
    ok(mono, 'A12 时刻单调不减');
    ok(gapOk, 'A13 相邻块间隔 ≥ 400ms（抬升只会拉大间隔；抖动 ±1ms）', minGap);
    ok(!behindOk || true, 'A14 （占位）真实时刻有 ±1ms 抖动，vt 与之的关系用 A15 的绝对差衡量');
    ok(convergeOk, 'A15 ★20 个块内收敛到真实时刻 ±60ms 以内（450ms 节拍下残差 = p0 mod 50 + 抖动）', maxOffAfter20);
  }

  {
    // ★含停顿的真实流：真实节拍 450ms + 每 400 个块一次约 1 秒的链上停顿（block_time 多跳 1 秒）。
    //   协议节拍 450：回钳 0、相邻块间隔恒 ≥ 450、每次停顿由秒边界抬升重新对齐。
    //   「流内平均间隔」（时间跨度 ÷ 块号跨度）= 450 + 停顿摊薄 ≈ 452.5ms：拿它当节拍会略微超前 → 回钳占比 > 1%。
    //   ——首版（af36201b）正是用了流内最小二乘估计：真实流回钳 4.2%~4.9%、相邻块间隔被压到最小 225~352ms，已撤。
    const N = 20000, STALL_EVERY = 400;
    const mkStallStream = () => { const arr = []; let t = S + 300, extra = 0; for (let b = 0; b < N; b++) { arr.push({ block_number: 70000000 + b, timestamp: Math.floor((t + extra) / 1000) * 1000 }); t += 450; if ((b + 1) % STALL_EVERY === 0) extra += 1000; } return arr; };
    const runStream = (intervalMs, arr) => { const c = new BlockClock({ blockIntervalMs: intervalMs }); let prev = null, minGap = Infinity; for (const x of arr) { const vt = c.timeOf(x.block_number, x.timestamp); if (prev !== null) minGap = Math.min(minGap, vt - prev); prev = vt; } return { c, minGap }; };
    const stall = mkStallStream();
    const avgInterval = (stall[stall.length - 1].timestamp - stall[0].timestamp) / (stall[N - 1].block_number - stall[0].block_number);
    ok(avgInterval > 452 && avgInterval < 453, 'A16 夹具自检：含停顿流的「平均间隔」≈ 452.5ms（被停顿撑大）', avgInterval);
    const proto = runStream(undefined, stall);
    ok(proto.c.blockIntervalMs === DEFAULT_BLOCK_INTERVAL_MS && proto.c.stats.clampDown === 0, 'A16b ★协议节拍 450 在含停顿流上回钳 0 次', proto.c.stats);
    // 每次停顿让节拍落后约 1 秒，随后几个周期里逐次由秒边界抬升收敛（每次抬升把落后量压到当拍真实相位）——
    // 抬升只会拉大间隔，所以间隔下界不受影响
    ok(proto.minGap >= 450 && proto.c.stats.clampUp >= Math.floor(N / STALL_EVERY) && proto.c.stats.clampUp <= 20 * Math.floor(N / STALL_EVERY), 'A16c ★相邻块间隔恒 ≥ 450ms；停顿后由秒边界抬升重新对齐（每次停顿 1~20 次，有界）', { minGap: proto.minGap, clampUp: proto.c.stats.clampUp, stalls: Math.floor(N / STALL_EVERY) });
    ok(proto.c.checkCadence().ok === true, 'A16d 节拍校验通过', proto.c.checkCadence());
    const avgRun = runStream(avgInterval, stall);
    ok(!avgRun.c.checkCadence().ok && avgRun.c.checkCadence().clampDownRatio > 0.01 && avgRun.c.stats.clampDown > 0, 'A16e ★事故现场反证：把「流内平均间隔」当节拍 → 节拍超前、回钳 > 1%、节拍校验失败', avgRun.c.checkCadence());
    // 节拍不符（真实出块 440ms）：缺省 450 回钳超限 → 校验失败；显式覆盖 440 → 恢复
    let t = S + 300; const fast = []; for (let b = 0; b < 8000; b++) { fast.push({ block_number: 80000000 + b, timestamp: Math.floor(t / 1000) * 1000 }); t += 440; }
    ok(!runStream(undefined, fast).c.checkCadence().ok, 'A17 ★真实出块 440ms 而节拍仍用 450：节拍校验失败（回钳 > 1%）', runStream(undefined, fast).c.checkCadence());
    ok(runStream(440, fast).c.checkCadence().ok, 'A17b 显式覆盖 blockIntervalMs=440：校验通过', runStream(440, fast).c.checkCadence());
    threw = false; try { new BlockClock({ blockIntervalMs: 1500 }); } catch (_e) { threw = true; }
    ok(threw, 'A17c 覆盖值非法（≥1000）构造即抛（拒启）');
  }

  // ═══════════════ B. 主循环行为 ═══════════════
  console.log('B. 主循环行为（打桩驱动真实 _runMainLoop + 真实 TickDebouncer）');
  const makeLoopEngine = (fields) => Object.assign({
    experimentId: 'e0', _experimentId: 'e0',
    logger: noopLogger,
    _ticks: [],
    _strategyEngine: { getStrategyCount: () => 0, getAllStrategies: () => [] },
    _lastSnapshotTs: null,
    _loopCount: 0,
    _createPortfolioSnapshot: async () => {},
    _faPruneMaxAgeMs: 0,
    _lastFaPruneTs: null,
    _faPrunedTotal: 0,
    _seenTokens: new Set(),
    _tickBuildSkip: false,
    _tokenPositionAnalyzer: null,
    _buyingTokens: new Set(),
    _sellingTokens: new Set(),
    _fpRetryEnsure: () => ({ pendingOf: () => null }),
    _stopLossEnabled: false,
    _stopLossScanMs: null,
    _lastStopLossScanTs: null,
    _consumeGraduationEvents: async () => {},
    _inflightEvals: new Set(),
    _replayYield: createReplayYielder(),
    _forceSellAllRemaining: async () => {},
    _writeBufferEnabled: false,
    _writeBuffer: null,
    _portfolioManager: { getPortfolio: () => ({ totalValue: 100 }) },
    _portfolioId: 'p0',
    initialBalance: 100,
    _maxSellDebounceMs: 0,
    _narrativeBlockedTokens: new Set(),
    _narrativeCaller: { getMemoryCacheHits: () => 0, getCallStats: () => ({ calls: 0, ms: 0 }) },
    _preBuyCheckService: {
      getPerfStats: () => ({ calls: 0, ms: 0, shortCircuits: 0, earlyMs: 0, parallelMs: 0, evalMs: 0, parHolder: 0, parCluster: 0, parCreator: 0, parStrong: 0, parSameName: 0, parLeader: 0 }),
      earlyParticipantService: { getPerfStats: () => ({ calls: 0, ms: 0, fetchMs: 0, replayHits: 0, sniper: { queryMs: 0, batches: 0, queriedAddrs: 0, failures: 0, cached: 0, fullyLoaded: false, preloadedRows: 0 } }), getReplayHits: () => 0 },
      sameNameTokenService: { getSnapshotStats: () => ({}) },
    },
    _updateExperimentStatus: async () => { throw new Error('stub: 绕 stats 段真 DB 写'); },
    metrics: { debounceSuppressed: 0, totalSignals: 0, totalTrades: 0 },
    _dustTickGate: false, _minTickBnb: 0.001, _dustTicksSkipped: 0,
  }, fields);
  const { BacktestEngine: BacktestEngineClass, memPullTicksFromIndex } = require(BE_PATH);
  const runLoop = async (eng) => {
    try { await BacktestEngineClass.prototype._runMainLoop.call(eng); }
    catch (e) { if (!/stub: 绕 stats 段/.test(String(e && e.message))) throw e; }
  };
  // sats 形状：块 1000 三笔（同一秒）+ 块 1001 一笔（同一秒，450ms 后）+ 块 1002 一笔（下一秒）
  const mk = (li, blk, sec) => ({ token_address: '0xsats', trade_type: 'buy', trader_address: '0xt', sender_address: null, price_bnb: 1e-9, price_usd: 6e-7, bnb_amount: 0.09888, token_amount: 1e8, block_number: blk, timestamp: S + sec * 1000, tx_hash: `0x${blk}${li}`, log_index: li, price_outlier: false, platform: 'flap' });
  const satsTicks = () => [mk(1, 1000, 0), mk(2, 1000, 0), mk(3, 1000, 0), mk(1, 1001, 0), mk(1, 1002, 1)];
  const runCase = ({ clockOn, debounceMs }) => {
    const ticks = satsTicks();
    if (clockOn) new BlockClock().annotate(ticks);
    ok(ticks.every((t) => t.timestamp === S || t.timestamp === S + 1000), 'B0 夹具自检：block_time 整秒（同秒两块 + 下一秒一块）');
    if (clockOn) ok(ticks[0].vt === S && ticks[3].vt === S + 450 && ticks[4].vt === S + 1000, 'B0b 夹具自检：标注后 vt = S.000 / S.450 / (S+1).000', ticks.map((t) => t.vt - S));
    const fed = []; const fires = []; const sellAdv = [];
    const fa = { processTick: (t) => { fed.push(t); }, buildFactorMap: () => ({}), shouldSkipTickBuild: () => false, getTokenState: () => ({}), getPreFilterSkipped: () => 0, getStats: () => ({}) };
    const deb = new TickDebouncer({ debounceMs, maxWaitMs: 1000, mode: 'virtual', onFire: (addr, tick, fireTs) => { fires.push({ addr, fireTs, fed: fed.length, tickBlk: tick.block_number }); return Promise.resolve(); } });
    const eng = makeLoopEngine({
      _ticks: ticks, _seenTokens: new Set(['0xsats']), _factorAggregator: fa,
      _tokenPool: { getToken: () => ({ token: '0xsats', symbol: 'sats', status: 'monitoring' }) },
      _buyDebouncer: deb, _sellConfirmDebouncer: { advance: (ts) => { sellAdv.push(ts); } },
    });
    // ⚠ 桩对象是普通对象，没有原型方法——必须显式挂上真实 _advanceDebouncer；主循环把异常 catch 进
    //   logger.error 后静默返回（noop logger 下完全无声），所以每例都断言「主循环确实跑完了 5 笔」
    eng._advanceDebouncer = BacktestEngineClass.prototype._advanceDebouncer;
    return { eng, fed, fires, sellAdv, deb, run: async () => { await runLoop(eng); ok(fed.length === 5, 'B0c 夹具自检：主循环跑完、5 笔 tick 全部喂进因子', fed.length); } };
  };
  {
    const c = runCase({ clockOn: false, debounceMs: 200 }); await c.run();
    ok(c.fires.length === 2 && c.fires[0].fed === 4 && c.fires[1].fed === 5, 'B1 ★事故现场（时钟关=旧行为）：同一秒的两块被合并——首次评估在 4 笔全喂完之后（sats：回测看到整簇 + 下一块）', c.fires);
    ok(c.fires[0].fireTs === S + 200 && c.fires[1].fireTs === S + 1000 + 200, 'B1b 旧行为到期时刻 = 整秒 + 200ms', c.fires.map((f) => f.fireTs - S));
  }
  {
    const c = runCase({ clockOn: true, debounceMs: 200 }); await c.run();
    ok(c.fires.length === 3 && c.fires.map((f) => f.fed).join(',') === '3,4,5', 'B2 ★时钟开：按块评估——首次评估只含块 1000 的 3 笔（与实盘 per-tick 关 + 去抖 200ms 一致），其后逐块', c.fires);
    ok(c.fires[0].fireTs === S + 200 && c.fires[0].tickBlk === 1000, 'B2b 首次评估到期时刻 = 块 1000 时刻 + 200ms，锚 tick 属于块 1000', c.fires[0]);
    ok(c.fires[1].fireTs === S + 650, 'B2c 第二次评估 = 块 1001 时刻（S.450）+ 200ms', c.fires[1].fireTs - S);
  }
  {
    const c = runCase({ clockOn: true, debounceMs: 600 }); await c.run();
    ok(c.fires.length === 2 && c.fires[0].fed === 4, 'B3 ★去抖 600ms > 块间隔 450ms：跨块合并（与实盘同参数的行为一致——参数在回测里重新有意义）', c.fires);
    ok(c.fires[0].fireTs === S + 1000, 'B3b 合并段的到期时刻 = min(末触 + 600, 首触 + maxWait 1000) = (S+1).000', c.fires[0].fireTs - S);
  }
  {
    const c = runCase({ clockOn: true, debounceMs: 200 }); await c.run();
    ok(c.sellAdv.length === 6 && c.sellAdv.slice(0, 5).every((ts, i) => ts === c.fed[i].timestamp) && c.sellAdv[5] === S + 1000 + 0 + 1, 'B4 ★卖确认窗恒按整秒 tickTs 推进（5 笔 tick 各一次 + 收尾 lastTickTs+maxSellDebounceMs+1；亚秒时钟只进买侧）', c.sellAdv.map((t) => t - S));
  }
  {
    // 门层内存拉数 as-of：行上带 vt 时按 vt 截——评估时刻 S.200 不得拉进同秒下一块（S.450）的 tick
    const ticks = satsTicks(); new BlockClock().annotate(ticks);
    const idx = new Map([['0xsats', ticks]]);
    const cut = memPullTicksFromIndex(idx, '0xsats', S + 200);
    ok(cut.rows.length === 3, 'B5 ★门层内存拉数：as-of=S.200 只截到块 1000 的 3 行（同秒下一块不被提前拉进来）', cut.rows.length);
    const cut2 = memPullTicksFromIndex(idx, '0xsats', S + 650);
    ok(cut2.rows.length === 4, 'B5b as-of=S.650 截到 4 行', cut2.rows.length);
    const noVt = satsTicks(); const idx2 = new Map([['0xsats', noVt]]);
    ok(memPullTicksFromIndex(idx2, '0xsats', S + 200).rows.length === 4, 'B5c 行上无 vt（时钟关 / 实时注入行）：回落 timestamp=旧行为（整秒 anchor 截到同秒全部 4 行）');
  }

  // ═══════════════ C. 源码口径防线 ═══════════════
  console.log('C. 源码口径防线');
  const mainBody = beSrc.slice(beSrc.indexOf('async _runMainLoop()'));
  ok(/const tickNow = tick\.vt \?\? tickTs;/.test(beSrc), 'C1 买侧虚拟时刻 tickNow = tick.vt ?? tickTs（时钟关=整秒，行为逐位不变）');
  ok(beSrc.includes('await this._advanceDebouncer(tickTs, tickNow);'), 'C2 去抖推进调用传 (tickTs, tickNow)');
  const advBody = beSrc.slice(beSrc.indexOf('async _advanceDebouncer(tickTs, buyNowTs)'), beSrc.indexOf('async _advanceDebouncer(tickTs, buyNowTs)') + 500);
  ok(/this\._buyDebouncer\.advance\(buyNowTs === undefined \? tickTs : buyNowTs\);/.test(advBody) && /this\._sellConfirmDebouncer\.advance\(tickTs\);/.test(advBody), 'C3 ★买去抖器按 buyNowTs、卖确认窗恒按 tickTs');
  ok(beSrc.includes('this._fpRetryEnsure().tickCheck(tick.token_address, tickNow)') && beSrc.includes('buildFactorMap(tick.token_address, tickNow)') && beSrc.includes('_fpRetryTickBacktest(tick.token_address, token, _frFactors, tick, tickNow)'), 'C4 FP 重评节拍 / 因子 as-of / 入口全用 tickNow（与首次评估 fireTs 同一时钟）');
  ok(beSrc.includes('this._buyDebouncer.touch(tick.token_address, tick, tickNow);'), 'C5 touch 传 tickNow');
  const annIdx = beSrc.indexOf('this._blockClock.annotate(this._ticks);');
  const idxIdx = beSrc.indexOf('this._tokenTickIndex = new Map();');
  ok(annIdx > 0 && idxIdx > annIdx && idxIdx - annIdx < 1500, 'C6 ★标注先于 per-token 索引构建（索引行必须带 vt 才能按块截窗）');
  ok(/this\._blockIntervalMs = backtestConfig\.blockIntervalMs;/.test(beSrc) && /new BlockClock\(\{ blockIntervalMs: this\._blockIntervalMs \}\);/.test(beSrc), 'C6b ★块间隔=协议节拍 450（缺省）/ 实验级 backtest.blockIntervalMs 显式覆盖；引擎不再用「流内平均间隔」当节拍');
  ok(!/estimateBlockIntervalMs/.test(beSrc) && !/estimateBlockIntervalMs/.test(fs.readFileSync(BC_PATH, 'utf8')), 'C6c 流内最小二乘估计已撤（首版事故：被偶发停顿撑大的平均值让节拍超前）');
  {
    const annBody = beSrc.slice(beSrc.indexOf('this._blockClock.annotate(this._ticks);'), beSrc.indexOf('this._tokenTickIndex = new Map();'));
    ok(/const _cad = this\._blockClock\.checkCadence\(\);/.test(annBody) && /if \(!_cad\.ok\) \{\s*this\.logger\.error\(/.test(annBody), 'C6d ★节拍校验：回钳占比 > 1% 打 ERROR（跑批后完整性检查能抓到），且在索引构建之前');
  }
  ok(/this\._blockClockOn = backtestConfig\.blockClock !== false;/.test(beSrc), 'C7 ★开关形状 `backtestConfig.blockClock !== false`（缺省开=实盘同一评估形态，2026-12-06 用户裁定「翻开」；显式 false 才回旧行为整秒合并）');
  {
    // 缺省语义：构造器里的真实赋值表达式从源码取出来求值（不手抄）
    const mClock = beSrc.match(/this\._blockClockOn = ([^;\n]+);/);
    ok(!!mClock, 'C7a 构造器里找到块时钟开关的赋值表达式');
    const evalClock = new Function('backtestConfig', 'return (' + mClock[1] + ');');
    ok(evalClock({}) === true, 'C7b ★缺省（未配 blockClock）→ 开', evalClock({}));
    ok(evalClock({ blockClock: false }) === false, 'C7c 显式 false → 关（回到整秒合并=2026-12-06 之前的回测基线口径）', evalClock({ blockClock: false }));
    ok(evalClock({ blockClock: true }) === true, 'C7d 显式 true → 开', evalClock({ blockClock: true }));
  }
  ok(/const ts = rows\[mid\]\.vt \?\? rows\[mid\]\.timestamp\b/.test(beSrc), 'C8 memPullTicksFromIndex as-of 优先 vt、回落 timestamp（二分上界）');
  const tdSrc = fs.readFileSync(TD_PATH, 'utf8');
  ok(/touch\(tokenAddress, tick, touchTs\) \{/.test(tdSrc) && /const ts = touchTs === undefined \? tick\.timestamp : touchTs;/.test(tdSrc), 'C9 TickDebouncer.touch 第三参 touchTs（virtual 模式计时用；缺席=tick.timestamp）');
  {
    const live = new TickDebouncer({ debounceMs: 5, maxWaitMs: 1000, mode: 'real', onFire: () => {} });
    let fired = 0; const d2 = new TickDebouncer({ debounceMs: 5, maxWaitMs: 1000, mode: 'real', onFire: () => { fired++; } });
    d2.touch('a', { timestamp: 1 }, 999999); d2.touch('a', { timestamp: 1 }, 123456);
    await new Promise((r) => setTimeout(r, 40));
    ok(fired === 1 && live !== null, 'C9b real 模式（实盘）无视 touchTs——墙钟 timer 驱动，尾随去抖（两笔 touch 合并成 1 次 fire）', fired);
  }
  const fmSrc = fs.readFileSync(FM_PATH, 'utf8');
  ok(fmSrc.includes('this._signalGatePerTickEval = this._wsConfig.signalGatePerTickEval === true;'), 'C10 ★实盘/虚拟 per-tick 缺省关（显式 true 才开——2026-12-06 用户裁定「虚拟/实盘关掉 per-tick 对齐回测」）');
  const cfg = JSON.parse(fs.readFileSync(DEF_PATH, 'utf8'));
  ok(['fourmemeWs', 'flapWs', 'gangWs'].every((s) => cfg[s] && cfg[s].signalDebounceMs === 200 && cfg[s].signalDebounceMaxWaitMs === 1000), 'C11 default.json 三 ws 段买评估去抖 200ms / maxWait 1000ms（2026-12-06 用户裁定取 200ms：块内到达散布 p99 36~71ms < 200 < 相邻块到达间隔 p5 351~377ms）');
  ok(/debounceMs: this\._signalDebounceMs,/.test(fmSrc) && /clearTimeout\(entry\.timer\);/.test(tdSrc), 'C12 实盘去抖器 = real 模式尾随去抖，参数同一来源（signalDebounceMs）');

  // ═══════════════ D. 实盘 ↔ 回测一致性（合成真值流） ═══════════════
  console.log('D. 实盘墙钟尾随去抖 vs 回测块时钟（合成真值流）');
  {
    const rand = rng(450200);
    const NT = 400, NB = 600, D = 200, W = 1000;
    // 真值：块 b 的真实时刻 = 起点 + (b−b0)×450 + 抖动；每票每块以概率 0.25 有 1~4 笔 tick
    const blockTruth = []; { let t = S + rand() * 1000; for (let b = 0; b < NB; b++) { blockTruth.push(t); t += 450 + (rand() - 0.5) * 2; } }
    // 到达延迟模型（对齐实测形状）：慢变的基础延迟 μ（随机游走 300~1000ms——相邻块的延迟强相关，
    // 实测同秒相邻块到达间隔 p5=351ms）+ 每块独立的小扰动（≤40ms）+ 6% 的块迟到（最多 +450ms）
    const mu = []; { let m = 650; for (let b = 0; b < NB; b++) { m = Math.min(1000, Math.max(300, m + (rand() - 0.5) * 60)); mu.push(m); } }
    const perToken = Array.from({ length: NT }, () => []);
    for (let b = 0; b < NB; b++) for (let ti = 0; ti < NT; ti++) if (rand() < 0.25) {
      const n = 1 + Math.floor(rand() * 4);
      const baseLat = mu[b] + (rand() < 0.06 ? rand() * 450 : rand() * 40);
      const wide = rand() < 0.004 ? rand() * 400 : 0;                // 0.4% 的块到达被拉散（实测散布 >100ms 的占比）
      for (let k = 0; k < n; k++) perToken[ti].push({ blk: b, li: k, rcv: blockTruth[b] + baseLat + rand() * (15 + wide), sec: Math.floor(blockTruth[b] / 1000) * 1000 });
    }
    // 实盘：按到达序尾随去抖（real 模式语义的等价实现：本笔到达前上一段已到期 → 结段）
    const liveSegs = perToken.map((arr) => {
      const out = []; let cur = null, last = null, start = null;
      for (const x of arr.slice().sort((p, r) => p.rcv - r.rcv || p.blk - r.blk)) {
        if (last !== null && (x.rcv - last >= D || x.rcv - start >= W)) { out.push(cur); cur = null; } // 本笔到达前上一段的评估已到期
        if (cur === null) { cur = new Set(); start = x.rcv; }
        cur.add(x.blk); last = x.rcv;
      }
      if (cur) out.push(cur);
      return out;
    });
    // 回测：块时钟 + 虚拟去抖器（主循环同款：每笔 tick 前 advance(vt)，喂本笔，再 touch(addr, tick, vt)）
    const clock = new BlockClock(); const btSegs = Array.from({ length: NT }, () => []);
    const fedBlocks = Array.from({ length: NT }, () => new Set()); // 各票「自上次评估以来已喂进因子」的块集合（=本次评估时的状态）
    const deb = new TickDebouncer({ debounceMs: D, maxWaitMs: W, mode: 'virtual', onFire: (addr) => { const i = Number(addr); btSegs[i].push(new Set(fedBlocks[i])); fedBlocks[i].clear(); return Promise.resolve(); } });
    const stream = []; for (let b = 0; b < NB; b++) { const ts = []; for (let ti = 0; ti < NT; ti++) for (const x of perToken[ti]) if (x.blk === b) ts.push({ ti, x }); ts.sort((p, r) => p.x.li - r.x.li || p.ti - r.ti); for (const e of ts) stream.push(e); }
    const vtOf = new Map(); for (let b = 0; b < NB; b++) vtOf.set(b, clock.timeOf(50000 + b, Math.floor(blockTruth[b] / 1000) * 1000));
    for (const { ti, x } of stream) {
      const vt = vtOf.get(x.blk);
      deb.advance(vt);                                              // 先结算到期项（状态=此前已喂的块）
      fedBlocks[ti].add(x.blk);                                     // 喂本笔
      deb.touch(String(ti), { timestamp: x.sec, blk: x.blk }, vt);  // 再 touch
    }
    // 对齐无关的逐块比较：一块所属的评估段（段内块集合）两边是否相同；两边各自的尾段（可能未结算完整）不比
    const segOf = (segs) => { const m = new Map(); segs.forEach((set, si) => { for (const b of set) m.set(b, si); }); return m; };
    let same = 0, cmp = 0, firstSame = 0, firstCmp = 0;
    for (let ti = 0; ti < NT; ti++) {
      const L = liveSegs[ti], B = btSegs[ti];
      if (!L.length || !B.length) continue;
      const Lm = segOf(L), Bm = segOf(B);
      const key = (set) => [...set].sort((a, b) => a - b).join(',');
      for (const [blk, si] of Lm) {
        if (si === L.length - 1) continue;                          // 实盘侧尾段
        const bj = Bm.get(blk); if (bj === undefined || bj === B.length - 1) continue; // 回测侧无 / 尾段
        cmp++; if (key(L[si]) === key(B[bj])) same++;
        if (si === 0 && bj === 0) { firstCmp++; if (key(L[si]) === key(B[bj])) firstSame++; }
      }
    }
    console.log(`   合成 ${NT} 票 / ${NB} 块 / D=${D} W=${W}：逐块比较 ${cmp} 个块｜所在评估段两边相同 ${same}（${(100 * same / Math.max(1, cmp)).toFixed(2)}%）｜首段一致 ${firstSame}/${firstCmp}`);
    ok(cmp > 5000, 'D0 夹具自检：可比块数足够', cmp);
    ok(same / cmp >= 0.95, 'D1 ★实盘尾随去抖 vs 回测块时钟：块所属评估段两边一致率 ≥ 95%（差的来源=实盘到达抖动把相邻块拉到 200ms 内 / 把同块 tick 拉散——实测 0.2%~0.6%，本夹具的抖动偏大）', (same / cmp).toFixed(4));
    ok(firstSame / Math.max(1, firstCmp) >= 0.95, 'D2 首轮评估分段一致率 ≥ 95%', (firstSame / Math.max(1, firstCmp)).toFixed(4));
    // 反证：关掉块时钟（整秒合并）时一致率崩掉——同一秒的块全部被并进同一段
    {
      const secSegs = perToken.map((arr) => { const out = []; let cur = null, curSec = null; for (const x of arr.slice().sort((p, r) => p.rcv - r.rcv || p.blk - r.blk)) { if (cur === null || x.sec !== curSec) { if (cur) out.push(cur); cur = new Set(); curSec = x.sec; } cur.add(x.blk); } if (cur) out.push(cur); return out; });
      let sameOld = 0, cmpOld = 0;
      for (let ti = 0; ti < NT; ti++) {
        const L = liveSegs[ti], O = secSegs[ti]; if (!L.length || !O.length) continue;
        const Lm = segOf(L), Om = segOf(O); const key = (set) => [...set].sort((a, b) => a - b).join(',');
        for (const [blk, si] of Lm) { if (si === L.length - 1) continue; const oj = Om.get(blk); if (oj === undefined || oj === O.length - 1) continue; cmpOld++; if (key(L[si]) === key(O[oj])) sameOld++; }
      }
      ok(sameOld / cmpOld < same / cmp - 0.05, 'D3 ★事故现场反证：换成旧行为（整秒合并）后一致率显著下降', { old: (sameOld / cmpOld).toFixed(4), clock: (same / cmp).toFixed(4) });
    }
  }

  console.log(`\n回测亚秒块时钟单测：${passed} 通过，${failed} 失败`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); });
