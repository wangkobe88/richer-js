// 单测：信号页「腿 id → 条件串」查询（2026-11-29 事故修复）——零 DB 零网络。
// 事故现场：用户在实验页看到「策略: 下跌趋势确认-趋势丧失全清(steady) (sell_3_1)」下面挂着的
// 因子表达式却是断流腿的 `idleSecSinceLastSubstantialTick >= 90 AND currentVsLaunchPct <= 10`。
// 根因两层：① 页面物化策略包腿时保留了包腿自带的 id（库条目名 trendLostSell / stallClose* /
// mmShapeBreak），查询处 `s.id || 位置 id`——而引擎给信号写的 strategyId 永远是位置 id
// （sell_<序号>_<优先级>），这四条带 id 的腿永远查不中；② 查不中时静默回退首腿条件
// （把 bug 盖成了「看起来有条件」）。引擎级硬出口信号（stopLossPrice / graduationSell…）
// 的合成 id 同样走了这条回退——止损信号下面挂的也是断流腿条件。
// 夹具=真实主包（scripts/deploy-trading-strategy.cjs 的 PACK_DEFINITION）；stub DOM 加载真实
// experiment_signals.js（与 tmp-signals-sell-gate-smoke 同款）。
// T265（2026-11-30 卖出体系重整，卖腿 20 → 9）夹具同步：主包 9 条卖腿全部自带库内 id；首腿=断流
// 止损单腿（55s）；「下跌趋势腿」位置由下跌止损A 接替（sell_2_1）。查询口径（位置 id 恒覆盖包内
// id / 未命中不回退首腿）一字未改——本测锁的是口径，夹具随包演进。
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const PAGE = 'src/web/static/js/experiment_signals.js';
const src = read(PAGE);

function makeEl() {
  let _html = '';
  let _text = '';
  const el = {
    tagName: 'div', className: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    dataset: {}, children: [],
    get innerHTML() { return _html; },
    set innerHTML(v) { _html = String(v); },
    get textContent() { return _text; },
    set textContent(v) { _text = String(v); if (_html === '') _html = _text; },
    appendChild(c) { this.children.push(c); return c; },
    removeChild() {}, insertBefore() {}, setAttribute() {}, getAttribute: () => null,
    addEventListener() {}, removeEventListener() {},
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 50 }),
    closest: () => null, contains: () => false, focus() {}, click() {},
  };
  return el;
}
global.location = { pathname: '/experiment/test-exp/signals' };
global.window = global;
global.document = {
  createElement: () => makeEl(),
  getElementById: () => makeEl(),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener(type, fn) { if (type === 'DOMContentLoaded') { try { fn(); } catch (e) { /* init 同步异常吞掉 */ } } },
  removeEventListener() {},
  body: makeEl(), documentElement: makeEl(),
};
// Node 23 起 globalThis.navigator 是只读 getter——须 defineProperty
Object.defineProperty(global, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true, writable: true });
global.Chart = function () { return { destroy() {}, update() {}, resize() {}, data: { datasets: [] }, options: {} }; };
global.Chart.register = () => {};
global.Chart.defaults = { plugins: { tooltip: {} }, scales: {} };
let fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
let fetchCalls = [];
global.fetch = async (...a) => { fetchCalls.push(String(a[0])); return fetchImpl(...a); };
global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
global.setInterval = () => 0; global.clearInterval = () => {};

// eslint-disable-next-line no-eval
global.SellDebounce = require('../src/web/static/js/sell_debounce.js'); // T263：模板先挂的卖腿去抖口径模块（真实浏览器同款）
eval(src); // 尾部 window.experimentSignals = new ExperimentSignals()
const inst = global.experimentSignals;
if (!inst) { console.error('❌ 页面实例未创建'); process.exit(1); }

const { PACK_DEFINITION: PACK } = require('../scripts/deploy-trading-strategy.cjs');
const MM_TYPES = require('../src/market-analysis/market-maker-types');
const Legacy = require('../src/trading-engine/core/factor-sell-filter.js');
const SGL = require('../src/trading-engine/core/sell-gate-layer.js');
const StallLeg = require('../src/trading-engine/core/stall-sell-leg.js'); // T265：D4b 用真实 stallTriggerContext(单腿) 产 metadata.stallClose
const CFG = Legacy.normalizeFactorSellFilterConfig({ enabled: true }).normalized;

// 页面自身的 console 输出（逐信号调试日志、stub 环境下 init 拉数失败的告警与堆栈）一律丢弃；
// 测试输出直写 process.stdout / process.stderr
console.log = () => {}; console.error = () => {}; console.warn = () => {};
const out = (t) => process.stdout.write(t + "\n");
let passed = 0; let failed = 0;
function ok(cond, label) {
  if (cond) { passed++; out('  ✓ ' + label); } else { failed++; process.stderr.write('  ❌ FAIL: ' + label + "\n"); }
}
const posId = (kind, leg, idx) => `${kind}_${idx}_${leg.priority || 0}`;
const namedIdx = (libId) => PACK.sellLegs.findIndex((l) => l.id === libId);
const STALL_FIRST = PACK.sellLegs[0].condition; // 断流止损腿=首腿=原回退 beneficiary（T271 起稀疏盘豁免两段式）
const STALL_COND = StallLeg.buildStallLegConditionSparseHold(); // 断流腿条件单一真相源（T271）
// T277/T278 起下跌止损A 条件（买入后有效腿两键 + 非地板市值域）；本锁 T268/T271/T277/T278/T280g 期间漏同步，T286 补
// T440：下跌止损 A 拆 5 腿后位置 id sell_2_1 = downtrendStopAMm（做市币止损豁免分支）
const TL_COND = `marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND (${MM_TYPES.marketMakerBuyTypeCondition()}) AND profitPercent <= -25`;
const SELL_N = PACK.sellLegs.length; // 21 = T265 续二十腿 + T268 弱庄四腿 + T278 地板两腿 + T280g 捆绑拉盘离场腿 + T342 做市币破位即卖 + T360 高点回撤锁利 + T367 早买前提失效因子卖腿（T373 删做市币止损 mmStopLoss）

(async () => {
  // ── 夹具自检：主包里确有自带 id 的卖腿（否则本单测的「事故面」为空、形同虚设）──
  const named = PACK.sellLegs.map((l, i) => (l.id ? [i, l.id] : null)).filter(Boolean);
  out('\n[A] 夹具：主包自带 id 的卖腿 = ' + named.map(([i, id]) => `${id}@${posId('sell', PACK.sellLegs[i], i)}`).join(' / '));
  ok(named.length === 40 && SELL_N === 40 && ['stallStop', 'mmShapeBreak', 'downtrendStopAMm', 'downtrendStopAUltra', 'downtrendStopAHigh', 'downtrendStopAMid', 'downtrendStopALow',
    'downtrendStopBMm', 'downtrendStopBUltra', 'downtrendStopBHigh', 'downtrendStopBMid', 'downtrendStopBLow', 'downtrendStopFMm', 'downtrendStopFUltra', 'downtrendStopFHigh', 'downtrendStopFMid', 'downtrendStopFLow',
    'weakZhuangTime60', 'weakZhuangTime180', 'weakZhuangTime300', 'weakZhuangProfit50', 'downtrendStopAFloor', 'downtrendStopBFloor', 'bundlePumpExit', 'mmBreakdownExit',
    'profitLockExitMega', 'profitLockExitUltra', 'profitLockExitHigh', 'profitLockExitMid', 'profitLockExitLow', 'premiseFailExit', 'dipBounceExit', 'mmStrongShapeLostExit', 'mmInnerTradesExit', 'entrySmallSellBundleExit', 'highProfitNoBackingExit'].every((id) => namedIdx(id) >= 0)
    && ['mmStopLoss', 'downtrendStopA', 'downtrendStopB', 'downtrendStopF', 'profitLockExit'].every((id) => namedIdx(id) < 0),
    'A1 主包 40 条卖腿全部自带库内 id（T440 拆分：下跌止损 A/B/F 各 5 腿 + 高点回撤锁利五档 5 腿 + T443 entrySmallSellBundleExit + P-20261222-0406 highProfitNoBackingExit；旧单腿 id 已移除）');
  ok(named.every(([i]) => i < SELL_N) && STALL_FIRST === STALL_COND,
    'A2 首腿=断流止损腿，条件===buildStallLegConditionSparseHold()（T271 稀疏盘豁免两段式——历史上被错挂到别的腿上的那条「首腿条件」');

  // ── B. 物化：位置 id 恒覆盖包内 id（与引擎组装点同构）──
  fetchCalls = [];
  fetchImpl = async (url) => {
    if (!String(url).startsWith('/api/strategy-library/pack-1')) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'pack-1', name: 'trading-standard-v1', version: 78, definition: PACK } }) };
  };
  inst.experimentConfig = { strategyId: 'pack-1', strategiesConfig: {}, strategyResolved: { version: 78 } };
  await inst._loadStrategyPackLegs();
  const sc = inst.experimentConfig.strategiesConfig;
  const packFetches = () => fetchCalls.filter((u) => u.startsWith('/api/strategy-library/pack-1'));
  ok(packFetches().length === 1 && packFetches()[0] === '/api/strategy-library/pack-1' && inst._packLegsMaterialized === true,
    'B1 拉包恰一次 + 物化标记置位');
  ok(sc.sellStrategies.length === PACK.sellLegs.length && sc.buyStrategies.length === PACK.buyLegs.length, 'B2 腿数与包一致（买 ' + PACK.buyLegs.length + ' / 卖 ' + PACK.sellLegs.length + '）');
  ok(sc.sellStrategies.every((l, i) => l.id === posId('sell', PACK.sellLegs[i], i)) && sc.buyStrategies.every((l, i) => l.id === posId('buy', PACK.buyLegs[i], i)),
    'B3 每条腿 id === 引擎位置 id（买/卖全量）');
  ok(sc.sellStrategies.every((l, i) => l.packLegId === (PACK.sellLegs[i].id || null)) && !sc.sellStrategies.some((l) => l.id === 'downtrendStopA') && sc.sellStrategies[2].packLegId === 'downtrendStopFMm',
    'B4 包内原名留 packLegId、不再占用 id 位');
  ok(inst._packVersionNote === '', 'B5 库版本==启动解析版本：无漂移注记');

  // ── C. 事故现场反证：查询 ──
  for (const libId of ['stallStop', 'mmShapeBreak', 'downtrendStopAMm', 'downtrendStopBMm']) {
    const i = namedIdx(libId);
    const cond = inst._getBuyCondition('sell', posId('sell', PACK.sellLegs[i], i));
    ok(cond === PACK.sellLegs[i].condition && inst._legLookupMiss === null, `C ${libId} → ${posId('sell', PACK.sellLegs[i], i)} 查到自己的条件`);
  }
  const tl = namedIdx('downtrendStopAMm');
  const TL_ID = posId('sell', PACK.sellLegs[tl], tl);
  const tlCond = inst._getBuyCondition('sell', TL_ID);
  ok(TL_ID === 'sell_7_1' && tlCond === TL_COND && !tlCond.includes('idleSecSinceLastSubstantialTick'),
    `C1 ${TL_ID}（下跌止损A·做市币止损豁免腿）条件=基础线+T440 拆分后的做市币止损分支、不含断流因子`);
  const sb = namedIdx('stallStop');
  const sbCond = inst._getBuyCondition('sell', posId('sell', PACK.sellLegs[sb], sb));
  ok(posId('sell', PACK.sellLegs[sb], sb) === 'sell_0_0' && sbCond === STALL_FIRST && sbCond === STALL_COND,
    `C2 ${posId('sell', PACK.sellLegs[sb], sb)}（断流止损单腿）查到自己的条件`);
  const chips = inst._renderConditionFactorChips(tlCond, { trendFactors: { marketCap: 6.07, fallLegSecAfterEntry: 35, fallLegDepthPctAfterEntry: 15.24, profitPercent: -30.81, currentVsLaunchPct: 9.4 } });
  ok(String(chips).includes('fallLegDepthPctAfterEntry') && String(chips).includes('15.24') && !String(chips).includes('idleSecSinceLastSubstantialTick'),
    'C3 因子 chips 按该腿条件取因子（fallLegDepthPctAfterEntry=15.24 在场、断流因子不在场）');

  // ── D. 事故现场反证：整卡渲染 ──
  const tf = { fallLegSec: 35, fallLegDepthPct: 15.24, fallLegSecAfterEntry: 35, fallLegDepthPctAfterEntry: 15.24, riseLegSec: 0, profitPercent: -30.81, currentVsLaunchPct: 9.4, marketCap: 6.07,
    buyPriceBnb: 1e-8, currentPriceBnb: 0.7e-8, holdDuration: 65000, age: 11, drawdownFromHighestSinceLastBuy: -45.36, peakProfitPct: 26.6 };
  const gateOf = (leg) => {
    const r = SGL.judgeSellGateLayer(CFG, { ...tf, boughtByPointType: 'steady_trend_climb' }, leg);
    return { sellPointType: r.pointType, sellGateLayer: r.gateLayer, ...(r.blocked ? { factorSellFilter: r.info } : {}) };
  };
  const render = (m) => renderCard(m, 'sell');
  const renderCard = (m, action = 'sell', type = null) => { try { return inst.createSignalCard({
    id: 'sig-s', action, signal_type: type || action.toUpperCase(), signal_timestamp: '2026-10-04T07:12:54Z', token_symbol: 'OPENX', token_address: '0xabc123',
    executed: m.execution_status === 'executed', execution_status: m.execution_status, strategy_name: m.strategyName, price: 1e-8, metadata: m,
  }).innerHTML || ''; } catch (e) { return `__RENDER_ERROR__ ${e.stack}`; } };
  const legObj = (i) => ({ ...sc.sellStrategies[i], conditionText: PACK.sellLegs[i].condition });
  const hTl = render({ strategyId: TL_ID, strategyName: '下跌止损A-趋势确认全清', price: 1e-8, profitPercent: -30.81,
    execution_status: 'executed', trendFactors: tf, tradeResult: { trade: { success: true } }, ...gateOf(legObj(tl)) });
  ok(!hTl.startsWith('__RENDER_ERROR__'), 'D0 卖信号卡渲染无异常');
  ok(hTl.includes('📋 卖出条件配置') && hTl.includes(TL_COND), 'D1 卡内「卖出条件配置」= 下跌止损A 腿的条件');
  ok(!hTl.includes(STALL_FIRST), 'D2 卡内不再出现断流腿条件（事故串）');
  ok(!hTl.includes('不展示条件'), 'D3 命中腿不留未命中提示');
  // 断流止损腿的成交卡：单腿 55s 条件
  const sbId = posId('sell', PACK.sellLegs[sb], sb);
  const hSb = render({ strategyId: sbId, strategyName: '断流止损-无成交超时55s全清', price: 1e-8, profitPercent: 0.2,
    execution_status: 'executed', trendFactors: { ...tf, idleSecSinceLastSubstantialTick: 56, profitPercent: 0.2 }, tradeResult: { trade: { success: true } }, ...gateOf(legObj(sb)),
    stallClose: StallLeg.stallTriggerContext({ idleSecSinceLastSubstantialTick: 56, currentVsLaunchPct: 5 }, legObj(sb)) });
  ok(hSb.includes('📋 卖出条件配置') && hSb.includes('idleSecSinceLastSubstantialTick >= 55') && !hSb.includes('>= 90'),
    'D4 断流止损腿的卡显示单腿 55s 条件');
  ok(hSb.includes('断流: 56s') && !hSb.includes('almost_launch域延长'), 'D4b 断流止损卡的断流上下文不带「almost_launch 域延长」字样（T265 单腿 tier=null）');

  // ── E. 未命中：不再静默回退首腿 ──
  ok(inst._getBuyCondition('sell', 'sell_99_1') === null, 'E1 未知腿 id → null（不回退首腿）');
  let miss = inst._takeLegLookupMiss('sell', 'sell_99_1');
  ok(miss && miss.reason === 'not_found' && miss.strategyId === 'sell_99_1', 'E2 未命中留痕取走 {reason:not_found}');
  ok(inst._takeLegLookupMiss('sell', 'sell_99_1') === null && inst._legLookupMiss === null, 'E3 留痕单次消费（第二次取走=null）');
  inst._getBuyCondition('sell', 'sell_98_1');
  ok(inst._takeLegLookupMiss('sell', TL_ID) === null && inst._legLookupMiss === null, 'E4 陈旧留痕不串到别的腿 id（不同 id 取走=null 且清空）');
  inst._getBuyCondition('sell', 'sell_97_1');
  ok(inst._getBuyCondition('sell', TL_ID) === tlCond && inst._legLookupMiss === null, 'E4b 新查询先清陈旧留痕（命中后不留痕）');
  ok(inst._getBuyCondition('sell', null) === STALL_FIRST && inst._getBuyCondition('buy') === PACK.buyLegs[0].condition && inst._legLookupMiss === null,
    'E5 不带腿 id 的调用点=有意取首腿条件（观察信号卡「买入条件（对拍）」依赖），不留未命中痕');
  // 观察信号卡（观察票无策略归属，2026-10-25 用户要求）：有意用实验首条买腿条件驱动对拍 chips——收窄修复不得碰坏
  const hObs = renderCard({ strategyName: '观察信号',
    observation: { trigger: 'narrative', rating: 3, marketCap: 13000, marketCapThreshold: 12000, index: 1, maxPerToken: 3 },
    trendFactors: { tradeCount: 7, currentVsLaunchPct: 10 } }, 'hold', 'OBSERVE');
  ok(!hObs.startsWith('__RENDER_ERROR__') && hObs.includes('买入条件（对拍）') && hObs.includes(PACK.buyLegs[0].condition)
    && !hObs.includes('不展示条件'),
    'E5b 观察信号卡：仍用首条买腿条件 + 因子 chips 驱动「为何只观察没买」对拍（有意行为保持）');
  ok(inst._getBuyCondition('buy', 'buy_99_1') === null && inst._takeLegLookupMiss('buy', 'buy_99_1') !== null, 'E7 买侧同口径：未知腿 id → null + 留痕');
  ok(inst._getBuyCondition('buy', sc.buyStrategies[0].id) === PACK.buyLegs[0].condition, 'E8 买腿命中照常返回条件');

  // 未命中的卡：显式提示 + 不出现别的腿的条件
  const hMiss = render({ strategyId: 'sell_40_11', strategyName: '卖出策略 P11', price: 1e-8, profitPercent: -5,
    execution_status: 'executed', trendFactors: tf, tradeResult: { trade: { success: true } } });
  ok(hMiss.includes('不展示条件') && hMiss.includes('sell_40_11') && !hMiss.includes(STALL_FIRST) && !hMiss.includes('📋 卖出条件配置'),
    'E9 未命中腿的卡：显式「不展示条件」提示、无首腿条件');
  // 无腿 id 的非手工信号：保持原行为（首腿条件）——与观察信号卡同一有意路径，本次不动
  const hNoId = render({ strategyName: '卖出', price: 1e-8, profitPercent: -5, execution_status: 'executed', trendFactors: tf });
  ok(hNoId.includes('📋 卖出条件配置') && hNoId.includes(STALL_FIRST) && !hNoId.includes('不展示条件'), 'E10 无腿 id 的非手工信号：保持原行为（首腿条件）、无未命中提示');
  // 手工交易（引擎写 strategyId=null、strategyName=手工交易）：按设计不带策略腿——调用点不查询，不提示、不挂条件
  //（事故面：原先经「无腿 id→首腿」回退，手工卖出的卡上挂着断流腿条件）
  const hManual = render({ strategyName: '手工交易', price: 1e-8, profitPercent: 5, execution_status: 'executed',
    trendFactors: { ...tf, profitPercent: 5 }, tradeResult: { trade: { success: true } } });
  ok(!hManual.includes('不展示条件') && !hManual.includes(STALL_FIRST) && !hManual.includes('📋 卖出条件配置') && hManual.includes('手工交易'),
    'E13 手工卖出：无未命中提示、不挂任何策略腿条件');
  const hManualBuy = renderCard({ strategyName: '手工交易', execution_status: 'executed', trendFactors: { tradeCount: 7, currentVsLaunchPct: 10 } }, 'buy');
  ok(!hManualBuy.startsWith('__RENDER_ERROR__') && !hManualBuy.includes('不展示条件') && !hManualBuy.includes('买入条件配置') && hManualBuy.includes('手工交易'),
    'E14 手工买入：无未命中提示、不挂首腿条件');
  // 引擎级硬出口（合成 id，不是策略腿）：不提示、也不挂首腿条件
  const hHard = render({ strategyId: 'stopLossPrice', strategyName: '引擎级价格止损', price: 1e-8, profitPercent: -31.5,
    execution_status: 'executed', trendFactors: { ...tf, profitPercent: -31.5 }, tradeResult: { trade: { success: true } } });
  ok(!hHard.includes('不展示条件') && !hHard.includes(STALL_FIRST) && !hHard.includes('📋 卖出条件配置') && hHard.includes('引擎级价格止损'),
    'E11 硬出口信号（stopLossPrice）：无未命中提示、不挂任何策略腿条件、链路行照标硬出口');
  // GMGN 第三层：同口径
  const gm = PACK.buyLegs[0].gmgnCheckCondition;
  ok(inst._getGmgnCheckCondition('buy_99_1') === null && (gm ? inst._getGmgnCheckCondition(sc.buyStrategies[0].id) === gm : true),
    'E12 GMGN 条件查询：未知腿 id → null（不回退首腿）；命中腿照常');

  // ── F. 版本漂移（包在实验启动后改版）：命中腿带醒目注记、未命中腿说明原因 ──
  // 页面每次加载只物化一次（腿已在 config 即早退）——这里重置 config 模拟「另一次页面加载」
  inst.experimentConfig = { strategyId: 'pack-1', strategiesConfig: {}, strategyResolved: { version: 77 } };
  fetchCalls = [];
  await inst._loadStrategyPackLegs();
  ok(inst._packVersionNote.includes('库 v78') && inst._packVersionNote.includes('v77') && inst._packVersionNote.includes('未必是这条信号触发时的腿'),
    'F1 库 v78 ≠ 启动 v77：漂移注记写明「条件取自当前库版、未必是触发时的腿」');
  const hDrift = render({ strategyId: 'sell_10_11', strategyName: '卖出策略 P11', price: 1e-8, profitPercent: -5,
    execution_status: 'executed', trendFactors: tf, tradeResult: { trade: { success: true } } });
  ok(hDrift.includes('sell_10_11') && hDrift.includes('策略包在实验启动后改过版') && hDrift.includes('不展示条件') && !hDrift.includes(STALL_FIRST),
    'F2 旧版才有的腿 id（v77 的 sell_10_11——回撤保护减卡腿，T265 退役）：提示「包已改版、触发时的腿已对不上」，不拿首腿条件顶替');
  const hTlDrift = render({ strategyId: TL_ID, strategyName: '下跌止损A-趋势确认全清', price: 1e-8, profitPercent: -30.81,
    execution_status: 'executed', trendFactors: tf, ...gateOf(legObj(tl)) });
  ok(hTlDrift.includes(TL_COND) && hTlDrift.includes('⚠ 策略包已改版'),
    'F3 漂移下命中腿照常展示条件，并带改版注记');
  const hSwap = render({ strategyId: 'sell_7_1', strategyName: '做市形态破位-浮亏全清', price: 1e-8, profitPercent: -21,
    execution_status: 'executed', trendFactors: tf, tradeResult: { trade: { success: true } } });
  ok(hSwap.includes(TL_COND) && hSwap.includes('⚠ 策略包已改版'),
    'F3b 位置 id 两版都在但腿已换（v77 的 sell_2_1=做市破位 → P-20261224-1530-sell-f-order 后 sell_2_1=下跌止损F；此处取 A Mm=sell_7_1）：展示当前库版条件 + 改版注记（不冒充触发时的腿）');

  // ── G. 停用专属腿后的买腿序号（引擎 _buildStrategyConfig 过滤后编号，同构保持）──
  const bound = PACK.buyLegs.map((l, i) => (l.pointType ? i : -1)).filter((i) => i >= 0);
  if (bound.length >= 2) {
    const drop = bound[0];
    inst.experimentConfig = { strategyId: 'pack-1', strategiesConfig: {}, strategyResolved: { version: 78, pointTypes: { disabledLegs: [PACK.buyLegs[drop].priority] } } };
    await inst._loadStrategyPackLegs();
    const kept = PACK.buyLegs.filter((l) => l.priority !== PACK.buyLegs[drop].priority);
    const sc2 = inst.experimentConfig.strategiesConfig;
    ok(sc2.buyStrategies.length === kept.length && sc2.buyStrategies.every((l, i) => l.id === posId('buy', kept[i], i)),
      `G1 停用专属腿 P${PACK.buyLegs[drop].priority} 后：其后买腿 id 整体前移一位（与引擎过滤后编号同构）`);
    ok(sc2.sellStrategies.every((l, i) => l.id === posId('sell', PACK.sellLegs[i], i)), 'G2 卖腿不受买腿过滤影响');
  } else {
    ok(false, 'G 主包无 pointType 绑定买腿——夹具与预期不符');
  }

  // ── J. 启动腿快照（strategyResolved.legs，2026-12-21）：库条目改版后旧实验仍按启动时腿展示 ──
  // 事故现场：实盘 76853db3 启动于主包 v175（22 条卖腿，index 17 = profitLockExit P0 → sell_17_0），
  // 库改版 v177（38 条卖腿，index 17 = downtrendStopFUltra P1 → sell_17_1）后 sell_17_0 查无此腿。
  // 引擎启动时把腿定义快照进 strategyResolved.legs → 页面优先用快照物化（零库拉取、无漂移注记）。
  {
    const OLD_COND_17_0 = 'mcapPeakBnb >= 1 AND drawdownFromHighestSinceLastBuy <= -20';
    const OLD_SELL = Array.from({ length: 22 }, (_, i) => ({
      priority: i === 17 ? 0 : 1, cards: 'all',
      ...(i === 17 ? { sellDebounce: { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 } } : { bypassDebounce: true }),
      condition: i === 17 ? OLD_COND_17_0 : `profitPercent <= -${40 + i}`,
    }));
    const snapInst = new inst.constructor();
    snapInst.experimentConfig = {
      strategyId: 'pack-1', strategiesConfig: {},
      strategyResolved: {
        name: 'trading-standard-v1', version: 175,
        legs: { buyLegs: PACK.buyLegs.slice(0, 5), sellLegs: OLD_SELL },
        pointTypes: { disabledLegs: [] },
      },
    };
    fetchCalls = [];
    await snapInst._loadStrategyPackLegs();
    const ssc = snapInst.experimentConfig.strategiesConfig;
    ok(!fetchCalls.some((u) => u.startsWith('/api/strategy-library/pack-1')) && snapInst._packLegsMaterialized === true,
      'J1 启动快照在场：零库拉取、直接物化');
    ok(ssc.sellStrategies.length === 22 && ssc.sellStrategies[17].id === 'sell_17_0'
      && ssc.sellStrategies[17].condition === OLD_COND_17_0 && ssc.buyStrategies.length === 5,
      'J2 快照卖腿按启动时数组序套位置 id（index 17 / P0 → sell_17_0）');
    ok(snapInst._packVersionNote === '', 'J3 快照=启动时腿定义本身，无漂移注记');
    ok(snapInst._getBuyCondition('sell', 'sell_17_0') === OLD_COND_17_0 && snapInst._legLookupMiss === null,
      'J4 sell_17_0 查到启动时腿的条件（不落 not_found 留痕）');
    ok(snapInst._findSellLeg('sell_17_0') && snapInst._findSellLeg('sell_17_0').sellDebounce.debounceMs === 1500,
      'J4b 去抖行腿查询同源命中（_findSellLeg 走同一份物化腿）');
    const hSnap = (() => { try { return snapInst.createSignalCard({
      id: 'sig-snap', action: 'sell', signal_type: 'SELL', signal_timestamp: '2026-12-21T08:06:49Z', token_symbol: 'VOYAGE', token_address: '0xc5b62b8f162a40f508f0958af3b30851c6ca7777',
      executed: true, execution_status: 'executed', strategy_name: '卖出策略 P0', price: 1e-8,
      metadata: { strategyId: 'sell_17_0', strategyName: '卖出策略 P0', price: 1e-8, profitPercent: 10,
        execution_status: 'executed', trendFactors: { mcapPeakBnb: 22, drawdownFromHighestSinceLastBuy: -25, profitPercent: 10 },
        sellDebounce: { mode: 'window', ticks: 6, waitMs: 2244, minTicks: 3, maxWaitMs: 60000, debounceMs: 1500 },
        tradeResult: { trade: { success: true } } },
    }).innerHTML || ''; } catch (e) { return `__RENDER_ERROR__ ${e.stack}`; } })();
    ok(!hSnap.startsWith('__RENDER_ERROR__') && hSnap.includes(OLD_COND_17_0) && hSnap.includes('📋 卖出条件配置')
      && !hSnap.includes('不展示条件') && !hSnap.includes('策略包在实验启动后改过版'),
      'J5 sell_17_0 信号卡展示启动时腿条件、无「不展示条件」/改版提示');
    // 快照买腿同样按审计 disabledLegs 过滤（与库拉取路径同口径）
    const boundJ = PACK.buyLegs.map((l, i) => (l.pointType ? i : -1)).filter((i) => i >= 0);
    if (boundJ.length >= 1) {
      const snapInst2 = new inst.constructor();
      snapInst2.experimentConfig = {
        strategyId: 'pack-1', strategiesConfig: {},
        strategyResolved: { name: 'trading-standard-v1', version: 175,
          legs: { buyLegs: PACK.buyLegs, sellLegs: PACK.sellLegs },
          pointTypes: { disabledLegs: [PACK.buyLegs[boundJ[0]].priority] } },
      };
      await snapInst2._loadStrategyPackLegs();
      ok(snapInst2.experimentConfig.strategiesConfig.buyStrategies.length === PACK.buyLegs.length - 1,
        'J6 快照买腿同样按 strategyResolved.pointTypes.disabledLegs 剔除停用专属腿');
    }
    // 快照形状非法 → 显式拒绝（不静默回落首腿/当前库）
    const badInst = new inst.constructor();
    badInst.experimentConfig = { strategyId: 'pack-1', strategiesConfig: {}, strategyResolved: { version: 175, legs: { buyLegs: [], sellLegs: [] } } };
    await badInst._loadStrategyPackLegs();
    ok(badInst._packLegsMaterialized === false && badInst.experimentConfig.strategiesConfig.buyStrategies === undefined,
      'J7 快照形状非法（空数组）：不物化、不冒充');
  }

  // ── H. 旧内嵌腿形状（T202 前实验）：零变化——不拉包、保留原回退 ──
  const legacy = new inst.constructor();
  legacy.experimentConfig = { strategyId: 'pack-embedded-must-not-fetch', strategiesConfig: { buyStrategies: [{ priority: 1, condition: 'a >= 1' }], sellStrategies: [{ id: 's1', priority: 1, condition: 'a >= 1' }, { priority: 2, condition: 'b >= 2' }] } };
  fetchCalls = [];
  await legacy._loadStrategyPackLegs();
  ok(!fetchCalls.some((u) => u.includes('pack-embedded-must-not-fetch')) && legacy._packLegsMaterialized === false, 'H1 内嵌腿形状：带 strategyId 也不拉包、物化标记不置位');
  ok(legacy._getBuyCondition('sell', 's1') === 'a >= 1' && legacy._getBuyCondition('sell', 'sell_1_2') === 'b >= 2', 'H2 内嵌腿：自带 id / 无 id 腿都能查到自己的条件');
  ok(legacy._getBuyCondition('sell', 'nope') === 'a >= 1' && legacy._getBuyCondition('sell', null) === 'a >= 1' && legacy._legLookupMiss === null,
    'H3 内嵌腿形状保留原回退（未知 id / 无 id → 首腿条件）、不留未命中痕');

  // ── I. 源码锁：引擎位置 id 形状 + 页面接线点 ──
  const fm = read('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
  const bt = read('src/trading-engine/implementations/BacktestEngine.js');
  ok(/id: `buy_\$\{idx\}_\$\{s\.priority \|\| 0\}`/.test(fm) && /id: `sell_\$\{idx\}_\$\{s\.priority \|\| 0\}`/.test(fm), 'I1 实时引擎腿 id=buy_/sell_<序号>_<优先级>（位置 id 覆盖包内 id）');
  ok(/id: `\$\{kind\}_\$\{idx\}_\$\{s\.priority \|\| 0\}`/.test(bt), 'I2 回测引擎腿 id 同形');
  ok(/buyStrategies: buyLegs\.map\(withPositionalId\('buy'\)\),\s*sellStrategies: def\.sellLegs\.map\(withPositionalId\('sell'\)\),/.test(src), 'I3 页面物化：买/卖腿都套位置 id');
  ok(/id: `\$\{kind\}_\$\{idx\}_\$\{\(leg && leg\.priority\) \|\| 0\}`,/.test(src), 'I4 页面位置 id 表达式（序号_优先级||0）');
  ok(/const isManualTrade = strategyName === '手工交易';\s*const buyCondition = isManualTrade \? null : this\._getBuyCondition\('buy', strategyId\);\s*(?:\/\/[^\n]*\n\s*)*const buyLegMiss = this\._takeLegLookupMiss\('buy', strategyId\);/.test(src), 'I5 买侧接线：手工交易短路 + 查询后（只隔注释）紧跟取走未命中留痕');
  ok(/const sellIsManualTrade = strategyName === '手工交易';\s*const sellCondition = sellIsManualTrade \? null : this\._getBuyCondition\('sell', strategyId\);[\s\S]{0,260}const sellLegMiss = this\._takeLegLookupMiss\('sell', strategyId\);/.test(src), 'I6 卖侧接线：手工交易短路 + 查询后紧跟取走未命中留痕');
  ok(/if \(this\._packLegsMaterialized\) \{[\s\S]{0,520}this\._legLookupMiss = \{ action, strategyId: String\(strategyId\), reason: 'not_found' \};\s*return null;\s*\}/.test(src), 'I7 包腿形状未命中：留痕 + 返回 null（先于旧形状回退分支）');
  ok(/_getBuyCondition\(action, strategyId = null\) \{\s*(?:\/\/[^\n]*\n\s*)*this\._legLookupMiss = null;/.test(src), 'I7b 每次查询先清陈旧留痕');
  const tpl = read('src/web/templates/experiment_signals.html');
  ok(/\/static\/js\/experiment_signals\.js\?v=\d+/.test(tpl), 'I8 模板引用页面脚本（带版本号）');

  out(`信号页腿 id 查询单测：${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stderr.write('FATAL ' + String(e && e.stack || e) + "\n"); process.exit(1); });
