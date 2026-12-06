#!/usr/bin/env node
/**
 * 回测尘 tick 门单测（backtest.dustTickGate，2026-12-06；零 DB 零网络）
 *
 * 背景：实时/虚拟/live 的 collector `_feedFa`/`_feedWallet` 对 bnbAmount < minTickBnb 的
 * 尘 tick 直接 return null——尘 tick 只落表不进因子。回测此前把表里每一行都喂
 * processTick → 计数类因子（sinceLaunchTrades / tradeCount / actTraders…）多算了尘单，
 * 带笔数上限的判据（unfired_low_activity 的 tradeCount <= 35）在回测里系统性更严。
 * 实证（虚拟↔回测同策略同数据对拍，臂 A）：𓃵²⁰²⁷ 03:32:17 表里 75 行 = 足额 32 + 尘 43；
 * 虚拟 sinceLaunchTrades=32（成交）、回测=74（落 normal 丢弃）。
 *
 * 覆盖：
 *  A. 真实 FA 行为：同一批 tick（足额 + 尘）在「门关 / 门开」下 sinceLaunchTrades 等计数因子
 *     的值 —— 门开 = 只喂足额 tick 的结果（与实时逐字等价）；价格类因子两臂一致（尘不进可靠价链）
 *  B. 主循环行为（打桩驱动真实 _runMainLoop）：显式关全喂 / 开只喂足额 / 计数器累计 /
 *     缺省=开（2026-12-06 用户裁定「尘门缺省翻开」）/ 首见注册与入池不受门影响（只跳过 processTick
 *     这一行）/ 恰线不跳（严格小于）
 *  C. 源码口径防线：与 collector 同判式（< this._minTickBnb）/ 阈值取 ws 段同键 /
 *     只包 processTick 一行（registerToken 与后续路径在门外）/ 缺省 !== false 形状
 *  D. 事故现场反证：同一批 tick 下「正确的门 / 没有门 / 门写反」三种喂法的真实 FA 笔数两两不同（5 / 9 / 4）——A 段期望能同时抓住「没门」与「方向写反」
 */
'use strict';
const fs = require('fs');
const path = require('path');

const BE_PATH = path.join(__dirname, '..', 'src', 'trading-engine', 'implementations', 'BacktestEngine.js');
const FA_PATH = path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js');
const COL_F_PATH = path.join(__dirname, '..', 'src', 'collectors', 'flap-ankr-ws-collector.js');
const COL_M_PATH = path.join(__dirname, '..', 'src', 'collectors', 'fourmeme-ankr-ws-collector.js');
const { createReplayYielder } = require(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'replay-yield.js'));
const FourMemeFactorAggregator = require(FA_PATH);

let passed = 0, failed = 0;
function ok(cond, label, detail) {
  if (cond) { passed++; }
  else { failed++; console.error(`  ✗ ${label}${detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); }
}
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };

const T0 = 1_700_000_000_000;
const MIN_TICK = 0.001;
let seq = 0;
function mkTick(addr, ts, bnbAmount, extra = {}) {
  const px = 1e-9;
  const amt = bnbAmount / px;
  return {
    token_address: addr,
    trade_type: 'buy',
    trader_address: `0xabc${String(++seq).padStart(36, '0')}`,
    sender_address: null,
    price_bnb: px,
    price_usd: px * 600,
    bnb_amount: bnbAmount,
    token_amount: amt,
    block_number: 100 + Math.floor((ts - T0) / 1000),
    timestamp: ts,
    tx_hash: '0x' + String(seq).padStart(8, '0'),
    log_index: seq,
    price_outlier: false,
    platform: 'fourmeme',
    ...extra,
  };
}
// 与主循环同判式（从 BacktestEngine 源码读出来跑，不手抄——见 C 段）
const beSrc = fs.readFileSync(BE_PATH, 'utf8');
function feedWith(fa, tick, gateOn, minTick) {
  if (gateOn && Number(tick.bnb_amount) < minTick) return false;
  fa.processTick(tick, { emitFactors: false });
  return true;
}

(async () => {
  // ═══════════════ A. 真实 FA 行为 ═══════════════
  console.log('A. 真实 FA：门关（旧行为，全喂）vs 门开（只喂足额）');
  {
    const big = [0.5, 0.3, 0.2, 0.05, 0.002];          // 足额（≥ 0.001）
    const dust = [0.0009, 0.0005, 0.0001, 0.00001];     // 尘（< 0.001）
    const mkFA = () => { const fa = new FourMemeFactorAggregator({}, noopLogger); fa.registerToken('0xdust', { createdAtMs: T0, totalSupply: 1e9, symbol: 'D' }); return fa; };
    const faOff = mkFA(), faOn = mkFA(), faBigOnly = mkFA();
    let ts = T0 + 1000;
    const seqTicks = [];
    // 交错排列：big, dust, big, dust, big, dust, big, dust, big
    for (let i = 0; i < big.length; i++) {
      seqTicks.push(mkTick('0xdust', ts, big[i])); ts += 1000;
      if (i < dust.length) { seqTicks.push(mkTick('0xdust', ts, dust[i])); ts += 1000; }
    }
    for (const t of seqTicks) feedWith(faOff, t, false, MIN_TICK);          // 旧行为：全喂
    for (const t of seqTicks) feedWith(faOn, t, true, MIN_TICK);            // 门开
    for (const t of seqTicks.filter((t) => t.bnb_amount >= MIN_TICK)) faBigOnly.processTick(t, { emitFactors: false }); // 基准：只喂足额
    const now = ts;
    const fOff = faOff.buildFactorMap('0xdust', now), fOn = faOn.buildFactorMap('0xdust', now), fRef = faBigOnly.buildFactorMap('0xdust', now);
    ok(fOff.sinceLaunchTrades === 9, 'A1 门关：全史笔数 = 9（足额 5 + 尘 4）', fOff.sinceLaunchTrades);
    ok(fOn.sinceLaunchTrades === 5, 'A2 ★门开：全史笔数 = 5（只计足额）', fOn.sinceLaunchTrades);
    ok(fOn.sinceLaunchTrades === fRef.sinceLaunchTrades, 'A3 ★门开 ≡「只喂足额」基准（与实时 collector 逐字等价）');
    ok(fOn.currentVsLaunchPct === fRef.currentVsLaunchPct && fOff.currentVsLaunchPct === fRef.currentVsLaunchPct, 'A4 价格类因子两臂一致（尘 tick 本就不进可靠价链）', { on: fOn.currentVsLaunchPct, off: fOff.currentVsLaunchPct, ref: fRef.currentVsLaunchPct });
    ok(fOn.holders === fRef.holders, 'A5 holders 族：门开 ≡ 只喂足额', { on: fOn.holders, ref: fRef.holders });
    ok(fOff.holders !== fRef.holders, 'A6 ★事故现场：门关 holders 多算了 4 个尘单钱包', { off: fOff.holders, ref: fRef.holders });
  }

  // ═══════════════ B. 主循环行为 ═══════════════
  console.log('B. 主循环行为（打桩驱动真实 _runMainLoop）');
  const makeLoopEngine = (fields) => Object.assign({
    experimentId: 'e0', _experimentId: 'e0',
    logger: noopLogger,
    _ticks: [],
    _strategyEngine: { getStrategyCount: () => 0, getAllStrategies: () => [] },
    _advanceDebouncer: async () => {},
    _lastSnapshotTs: null,
    _loopCount: 0,
    _createPortfolioSnapshot: async () => {},
    _faPruneMaxAgeMs: 0,
    _lastFaPruneTs: null,
    _faPrunedTotal: 0,
    _seenTokens: new Set(),
    _tickBuildSkip: true,
    _tokenPositionAnalyzer: null,
    _buyingTokens: new Set(),
    _sellingTokens: new Set(),
    _buyDebouncer: { pending: new Set(), touch: () => {}, advance: () => {} },
    _sellConfirmDebouncer: { advance: () => {} },
    _sellDebounceMs: 0,
    _stopLossEnabled: false,
    _stopLossScanMs: null,
    _lastStopLossScanTs: null,
    _stopLossHit: () => null,
    _consumeGraduationEvents: async () => {},
    _inflightEvals: new Set(),
    _replayYield: createReplayYielder(),
    _forceSellAllRemaining: async () => {},
    _writeBufferEnabled: false,
    _writeBuffer: null,
    _portfolioManager: { getPortfolio: () => ({ totalValue: 100 }) },
    _portfolioId: 'p0',
    initialBalance: 100,
    _narrativeBlockedTokens: new Set(),
    _narrativeCaller: { getMemoryCacheHits: () => 0, getCallStats: () => ({ calls: 0, ms: 0 }) },
    _preBuyCheckService: {
      getPerfStats: () => ({ calls: 0, ms: 0, shortCircuits: 0, earlyMs: 0, parallelMs: 0, evalMs: 0, parHolder: 0, parCluster: 0, parCreator: 0, parStrong: 0, parSameName: 0, parLeader: 0 }),
      earlyParticipantService: { getPerfStats: () => ({ calls: 0, ms: 0, fetchMs: 0, replayHits: 0, sniper: { queryMs: 0, batches: 0, queriedAddrs: 0, failures: 0, cached: 0, fullyLoaded: false, preloadedRows: 0 } }), getReplayHits: () => 0 },
      sameNameTokenService: { getSnapshotStats: () => ({}) },
    },
    _updateExperimentStatus: async () => { throw new Error('stub: 绕 stats 段真 DB 写'); },
    metrics: { debounceSuppressed: 0, totalSignals: 0, totalTrades: 0 },
  }, fields);
  // ⚠ BacktestEngine.js 是命名导出 { BacktestEngine, compareByChainOrder, … }——必须解构出类；
   //   首版直接 require(...).prototype → undefined → call 抛 TypeError → 被 catch 吞掉 → 主循环一次没跑、
   //   B 段全「喂了 0 行」（静默空转事故现场）。runLoop 只吞桩故意抛的那一个错误，其余异常照常上抛。
  const { BacktestEngine: BacktestEngineClass } = require(BE_PATH);
  const runLoop = async (eng) => {
    try { await BacktestEngineClass.prototype._runMainLoop.call(eng); }
    catch (e) { if (!/stub: 绕 stats 段/.test(String(e && e.message))) throw e; }
  };
  const loopTicks = [
    mkTick('0xmm', T0 + 100, 0.5),       // 足额
    mkTick('0xmm', T0 + 200, 0.0004),    // 尘
    mkTick('0xmm', T0 + 300, 0.002),     // 足额（> 线）
    mkTick('0xmm', T0 + 400, 0.001),     // ★恰线：不跳（严格小于）
    mkTick('0xmm', T0 + 500, 0.00099),   // 尘（线下一点）
    mkTick('0xmm', T0 + 600, 0.02),      // 足额
  ];
  const mkFakeFA = () => { const fed = []; return { fed, processTick: (t) => { fed.push(t); }, buildFactorMap: () => null, shouldSkipTickBuild: () => true, getTokenState: () => ({}), getPreFilterSkipped: () => 0, getStats: () => ({}) }; };
  {
    // B1 显式关（backtest.dustTickGate=false，2026-12-06 之前的回测基线口径）：6 行全喂
    const fa = mkFakeFA();
    const eng = makeLoopEngine({ _ticks: loopTicks.map((t) => ({ ...t })), _seenTokens: new Set(['0xmm']), _factorAggregator: fa, _tokenPool: { getToken: () => ({ token: '0xmm', symbol: 'MM', status: 'monitoring' }) }, _dustTickGate: false, _minTickBnb: MIN_TICK, _dustTicksSkipped: 0 });
    await runLoop(eng);
    ok(fa.fed.length === 6, 'B1 门关：6 行全喂 processTick（= 旧行为）', fa.fed.length);
    ok(eng._dustTicksSkipped === 0, 'B1b 门关：跳过计数 = 0', eng._dustTicksSkipped);
  }
  {
    // B2 门开：只喂足额（0.5 / 0.002 / 0.001 恰线 / 0.02 = 4 行），跳 2 行
    const fa = mkFakeFA();
    const eng = makeLoopEngine({ _ticks: loopTicks.map((t) => ({ ...t })), _seenTokens: new Set(['0xmm']), _factorAggregator: fa, _tokenPool: { getToken: () => ({ token: '0xmm', symbol: 'MM', status: 'monitoring' }) }, _dustTickGate: true, _minTickBnb: MIN_TICK, _dustTicksSkipped: 0 });
    await runLoop(eng);
    ok(fa.fed.length === 4, 'B2 ★门开：只喂 4 行足额', fa.fed.length);
    ok(eng._dustTicksSkipped === 2, 'B2b 门开：跳过计数 = 2', eng._dustTicksSkipped);
    ok(fa.fed.every((t) => Number(t.bnb_amount) >= MIN_TICK), 'B2c 门开：喂进去的没有一行是尘');
    ok(fa.fed.some((t) => t.bnb_amount === 0.001), 'B2d ★恰线 0.001 不跳（严格小于，与 collector 同判式）');
    ok(!fa.fed.some((t) => t.bnb_amount === 0.00099), 'B2e 线下一点 0.00099 跳');
  }
  {
    // B3 首见注册不受门影响：尘 tick 作为某票的第一笔 tick，仍走 _registerToken / 入池
    const fa = mkFakeFA(); const registered = []; const saved = [];
    const eng = makeLoopEngine({
      _ticks: [mkTick('0xnew', T0 + 100, 0.0002), mkTick('0xnew', T0 + 200, 0.3)], _seenTokens: new Set(), _factorAggregator: fa,
      _tokenPool: { getToken: () => null, addToken: (rec) => { saved.push(rec); return { token: rec.token || rec.address }; } },
      _registerToken: async (t) => { registered.push(t.token_address); },
      _dustTickGate: true, _minTickBnb: MIN_TICK, _dustTicksSkipped: 0,
      _dataService: { saveToken: async () => {} },
    });
    await runLoop(eng);
    ok(registered.includes('0xnew'), 'B3 ★门开：尘 tick 作为首见 tick 仍触发 _registerToken（只跳 processTick，注册在门外）', registered);
    ok(fa.fed.length === 1 && fa.fed[0].bnb_amount === 0.3, 'B3b 门开：首见的尘 tick 不喂 FA，第二笔足额喂', fa.fed.map((t) => t.bnb_amount));
  }
  {
    // B4 缺省=开（2026-12-06 用户裁定「尘门缺省翻开」）：构造器里的真实赋值表达式从源码取出来求值
    //    （不手抄），再把求值结果当主循环的门状态跑——缺省配置下尘 tick 被跳过
    const m = beSrc.match(/this\._dustTickGate = ([^;\n]+);/);
    ok(!!m, 'B4a 构造器里找到尘门开关的赋值表达式');
    const evalGate = new Function('backtestConfig', 'return (' + m[1] + ');');
    ok(evalGate({}) === true, 'B4b ★缺省（未配 dustTickGate）→ 开', evalGate({}));
    ok(evalGate({ dustTickGate: false }) === false, 'B4c 显式 false → 关（回到 2026-12-06 之前的全量喂口径）', evalGate({ dustTickGate: false }));
    ok(evalGate({ dustTickGate: true }) === true, 'B4d 显式 true → 开', evalGate({ dustTickGate: true }));
    const fa = mkFakeFA();
    const eng = makeLoopEngine({ _ticks: [mkTick('0xmm', T0 + 100, 0.000001), mkTick('0xmm', T0 + 200, 0.5)], _seenTokens: new Set(['0xmm']), _factorAggregator: fa, _tokenPool: { getToken: () => ({ token: '0xmm', symbol: 'MM', status: 'monitoring' }) }, _dustTickGate: evalGate({}), _minTickBnb: MIN_TICK, _dustTicksSkipped: 0 });
    await runLoop(eng);
    ok(fa.fed.length === 1 && fa.fed[0].bnb_amount === 0.5 && eng._dustTicksSkipped === 1, 'B4e ★缺省配置下主循环跳过尘 tick（跳 1 行、喂 1 行足额）', { fed: fa.fed.map((t) => t.bnb_amount), skipped: eng._dustTicksSkipped });
  }

  // ═══════════════ C. 源码口径防线 ═══════════════
  console.log('C. 源码口径防线');
  const mainBody = beSrc.slice(beSrc.indexOf('async _runMainLoop()'));
  const feedIdx = mainBody.indexOf('this._factorAggregator.processTick(tick, { emitFactors: false });');
  ok(feedIdx > 0, 'C1 主循环喂 processTick 的那一行在');
  const gateIdx = mainBody.lastIndexOf('if (this._dustTickGate && Number(tick.bnb_amount) < this._minTickBnb) {', feedIdx);
  ok(gateIdx > 0 && gateIdx < feedIdx && feedIdx - gateIdx < 400, 'C2 ★门紧包 processTick（同一 if/else 块内）');
  const colF = fs.readFileSync(COL_F_PATH, 'utf8'), colM = fs.readFileSync(COL_M_PATH, 'utf8');
  ok(/decoded\.bnbAmount < this\._minTickBnb\) return null;/.test(colF) && (colF.match(/decoded\.bnbAmount < this\._minTickBnb\) return null;/g) || []).length === 2, 'C3 flap collector 尘门判式两处（_feedFa/_feedWallet）在场');
  ok(/decoded\.bnbAmount < this\._minTickBnb\) return null;/.test(colM) && (colM.match(/decoded\.bnbAmount < this\._minTickBnb\) return null;/g) || []).length === 2, 'C3b four.meme collector 尘门判式两处在场');
  ok(/bnb_amount: decoded\.bnbAmount,/.test(colF) && /bnb_amount: decoded\.bnbAmount,/.test(colM), 'C3c ★collector 落表的 bnb_amount 与喂 FA/尘门比较的是同一个 decoded.bnbAmount（回测用表列做判式与实时等价的前提）');
  ok(/this\._minTickBnb = Number\.isFinite\(Number\(wsConfig\.minTickBnb\)\) && Number\(wsConfig\.minTickBnb\) >= 0\s*\n\s*\? Number\(wsConfig\.minTickBnb\) : 0\.001;/.test(beSrc), 'C4 阈值取 ws 段同键 minTickBnb（缺省 0.001 = collector 缺省）');
  ok(/this\._minTickBnb = this\.config\.minTickBnb \?\? 0\.001;/.test(colF) && /this\._minTickBnb = this\.config\.minTickBnb \?\? 0\.001;/.test(colM), 'C4b collector 缺省 0.001（两处同值）');
  ok(/this\._dustTickGate = backtestConfig\.dustTickGate !== false;/.test(beSrc), 'C5 开关形状 `backtestConfig.dustTickGate !== false`（缺省开；显式 false 才关——2026-12-06 用户裁定）');
  ok(/this\._dustTicksSkipped \+= 1;|this\._dustTicksSkipped\+\+;/.test(beSrc), 'C6 跳过计数累计（收尾可观测）');
  // 门在 registerToken 分支之后：首见注册不受门影响
  const regIdx = mainBody.indexOf('await this._registerToken(tick);');
  ok(regIdx > 0 && regIdx < gateIdx, 'C7 ★门在首见注册分支之后（注册/入池在门外）');
  // collector 侧没有「回测专用」分叉：collector 判式不读 backtest 配置
  ok(!/dustTickGate/.test(colF) && !/dustTickGate/.test(colM), 'C8 collector 不认识 dustTickGate（实验级开关只作用于回测）');
  // FA.processTick 自身没有尘门（尘门在 collector；回测门是它的镜像）
  const faSrc = fs.readFileSync(FA_PATH, 'utf8');
  const ptBody = faSrc.slice(faSrc.indexOf('    processTick(tick, opts = {})'));
  ok(!/minTickBnb/.test(ptBody.slice(0, 4000)), 'C9 FA.processTick 自身无尘门（尘门职责在喂食方——回测门=collector 门的镜像，不是第二套口径）');

  // ═══════════════ D. 事故现场反证 ═══════════════
  console.log('D. 事故现场反证');
  {
    // 同一批 tick（足额 5 笔 + 尘 4 笔，交错），三种喂法各自的真实 FA 全史笔数：
    //   正确的门（跳 < 线）= 5 ｜ 没有门（旧回测）= 9 ｜ 写反的门（跳 >= 线）= 4
    // A 段以「门开 → 5」为期望：没门得 9、写反得 4，两种错误都会让 A2 失败。
    const amounts = [0.5, 0.0009, 0.3, 0.0005, 0.2, 0.0001, 0.05, 0.00001, 0.002];
    const BIG = amounts.filter((a) => a >= MIN_TICK).length, DUST = amounts.length - BIG;
    const countWith = (skip) => {
      const fa = new FourMemeFactorAggregator({}, noopLogger); fa.registerToken('0xd2', { createdAtMs: T0, totalSupply: 1e9 });
      let ts = T0;
      for (const a of amounts) { const t = mkTick('0xd2', ts += 1000, a); if (skip(t)) continue; fa.processTick(t, { emitFactors: false }); }
      return fa.buildFactorMap('0xd2', ts).sinceLaunchTrades;
    };
    ok(BIG === 5 && DUST === 4, 'D0 夹具自检：足额 5 笔 / 尘 4 笔', { BIG, DUST });
    ok(countWith((t) => Number(t.bnb_amount) < MIN_TICK) === BIG, 'D1 正确的门（跳 < 线）→ 笔数 5 = 足额数');
    ok(countWith(() => false) === BIG + DUST, 'D2 没有门（旧回测行为）→ 笔数 9（多算 4 笔尘单）');
    ok(countWith((t) => Number(t.bnb_amount) >= MIN_TICK) === DUST, 'D3 ★门写反（跳 >= 线）→ 笔数 4 ≠ 5：A2 的期望不成立，方向错误可被抓住');
  }

  console.log(`\n回测尘 tick 门单测：${passed} 通过，${failed} 失败`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); });
