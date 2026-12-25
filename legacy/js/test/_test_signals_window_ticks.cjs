// 单测：信号页「展示窗口区间补拉」（2026-12-08「X 轴/市值轴异常」事故修复）——零 DB 零网络。
//
// 事故现场：金狗集合回测（a890427c）信号页，逆袭羊/Troll/￥/myCoin 四张票的「Tick 交易散点图
// 与交易信号」X 轴显示整 24h 假范围、15 条信号线挤在最左、「市值 (BNB)」对数轴刻度到 1e10，
// 图上一个气泡都没有。
// 根因：页面 ticks 基数=最早一页（/api/ticks 单页上限 1000 条，block_time 升序），而默认展示
// 窗口=首末信号 ±5min、与页范围无关——这四张票出生数小时后才启动（信号落在页外），窗口过滤
// 后一条 tick 不剩；Chart.js 零数据点时时间轴退化成假 24h、对数轴刻度失真。同根因的轻一档
// 变体：页尾落在窗口中途（领头羊/小鼠航天员）=窗口后段 ticks 静默缺失、卖出成交标在空白处。
// 修复：渲染前判「基数是否覆盖展示窗口」，未覆盖按窗口时间范围精准补拉（/api/ticks from/to，
// 不拉全量）并作窗口数据源；补拉失败显式报错不冒充；窗口内确无 tick 时显式占位不画空图。
//
// 夹具=stub DOM 加载真实 experiment_signals.js（与 _test_signals_leg_lookup 同款），fetch 打桩
// 成「wss_price_ticks 内存模型」（单页上限 / from-to / offset 分页 / 失败注入）。
// 突变检验：RJ_PAGE_JS=<改动过的页面脚本副本> node test/_test_signals_window_ticks.cjs
const fs = require('fs');
const path = require('path');
// ★防「假成功」：待定的 promise 不为事件循环保活——用例链若在中途死等，进程会以事件循环排空
// 自然退出（退出码 0）而汇总根本没跑到（本测首版 [H] 段实犯）。先置 1，只有跑到汇总才按结果改写
process.exitCode = 1;
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const src = process.env.RJ_PAGE_JS
  ? fs.readFileSync(process.env.RJ_PAGE_JS, 'utf8')
  : read('src/web/static/js/experiment_signals.js');

// ── 最小浏览器环境 stub（按 id 稳定的元素：textContent / classList / appendChild 可回读）──
const els = new Map();
function makeEl(tag = 'div', id = '') {
  let _html = '';
  let _text = '';
  const classes = new Set();
  const queried = new Map();
  return {
    tagName: tag, id, className: '', style: {}, dataset: {}, children: [], parentElement: null, disabled: false, value: '',
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
    },
    get innerHTML() { return _html; },
    set innerHTML(v) { _html = String(v); },
    get textContent() { return _text; },
    set textContent(v) { _text = String(v); if (_html === '') _html = _text; },
    appendChild(c) { this.children.push(c); c.parentElement = this; if (c.id) els.set(c.id, c); return c; },
    removeChild() {}, insertBefore() {}, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    querySelector: (sel) => { if (!queried.has(sel)) queried.set(sel, makeEl()); return queried.get(sel); },
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 50 }),
    closest: () => null, contains: () => false, focus() {}, click() {},
    getContext: () => ({}),
  };
}
const CANVASES = new Set(['kline-chart', 'candle-chart', 'candle-volume-chart', 'holder-chart']);
const getEl = (id) => {
  if (!els.has(id)) els.set(id, makeEl(CANVASES.has(id) ? 'canvas' : 'div', id));
  return els.get(id);
};
getEl('kline-chart').parentElement = getEl('kline-chart-container');

global.location = { pathname: '/experiment/test-exp/signals', hash: '', search: '' };
global.window = global;
global.document = {
  createElement: (tag) => makeEl(tag),
  getElementById: (id) => getEl(id),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener(type, fn) { if (type === 'DOMContentLoaded') { try { fn(); } catch (e) { /* init 同步异常吞掉 */ } } },
  removeEventListener() {},
  body: makeEl(), documentElement: makeEl(),
};
// Node 23 起 globalThis.navigator 是只读 getter——须 defineProperty
Object.defineProperty(global, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true, writable: true });
const chartInstances = [];
global.Chart = function (ctx, config) {
  this.config = config; this.data = config.data; this.options = config.options; this.destroyed = false;
  chartInstances.push(this);
};
global.Chart.prototype.destroy = function () { this.destroyed = true; };
global.Chart.prototype.update = function () {};
global.Chart.prototype.resize = function () {};
global.Chart.register = () => {};
global.Chart.defaults = { plugins: { tooltip: {} }, scales: {} };
global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
global.setInterval = () => 0; global.clearInterval = () => {};

// ── fetch 打桩：wss_price_ticks 内存模型 ──
//   非 /api/ticks 一律 ok:false（同级接口都 fail-soft：成交/轮次/观察/反作弊缺席不阻塞主图）
//   /api/ticks 无 from/to = 单页基数（最早一页，上限 pageCap）；带 from/to = 区间补拉（offset 分页）
const db = new Map();          // tokenAddress → 全部 ticks（block_time 升序）
let pageCap = 1000;            // 托管层单页行数上限（真实=1000；个别场景调小让分页逻辑走多页）
let rangeMode = 'ok';          // ok | http500 | fail | ignoreRange | empty | defer
let rangeCalls = [];           // 区间补拉请求记录 [{from, to, offset}]
let gate = null;               // defer 模式的闸门
global.fetch = async (url) => {
  const u = String(url);
  if (!u.startsWith('/api/ticks?')) return { ok: false, status: 500, json: async () => ({}) };
  const q = new URLSearchParams(u.slice('/api/ticks?'.length));
  const limit = Math.min(Number(q.get('limit')) || 1000, pageCap);
  const offset = Number(q.get('offset')) || 0;
  const hasRange = q.has('from') && q.has('to');
  if (hasRange) {
    rangeCalls.push({ from: q.get('from'), to: q.get('to'), offset });
    if (rangeMode === 'http500') return { ok: false, status: 500, json: async () => ({}) };
    if (rangeMode === 'fail') return { ok: true, status: 200, json: async () => ({ success: false, error: '查询超时' }) };
    if (rangeMode === 'defer') await gate.promise;
  }
  const rows = db.get((q.get('tokenAddress') || '').toLowerCase()) || [];
  const from = (hasRange && rangeMode !== 'ignoreRange') ? Date.parse(q.get('from')) : -Infinity;
  const to = (hasRange && rangeMode !== 'ignoreRange') ? Date.parse(q.get('to')) : Infinity;
  const hit = (rangeMode === 'empty' && hasRange) ? [] : rows.filter((r) => {
    const ms = Date.parse(r.block_time);
    return ms >= from && ms <= to;
  });
  const page = hit.slice(offset, offset + limit);
  return { ok: true, status: 200, json: async () => ({ success: true, data: page, pagination: { total: hit.length, limit, offset } }) };
};

// eslint-disable-next-line no-eval
eval(src); // 尾部 window.experimentSignals = new ExperimentSignals()
const inst = global.experimentSignals;
if (!inst) { process.stderr.write('❌ 页面实例未创建\n'); process.exit(1); }

// 页面自身的 console 输出一律截获（init 拉数失败的告警、补拉失败的 console.error 都要按条数断言）
const errors = []; const warns = [];
console.error = (...a) => { errors.push(a.map((x) => (x && x.message) || String(x)).join(' ')); };
console.warn = (...a) => { warns.push(a.map(String).join(' ')); };
console.log = () => {}; console.info = () => {};

const out = (t) => process.stdout.write(t + '\n');
let passed = 0; let failed = 0;
function ok(cond, label) {
  if (cond) { passed++; out('  ✓ ' + label); } else { failed++; process.stderr.write('  ❌ FAIL: ' + label + '\n'); }
}
const MIN = 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const flush = () => new Promise((r) => setTimeout(r, 0));
const deferred = () => { let release; const promise = new Promise((r) => { release = r; }); return { promise, release: () => release() }; };

let seq = 0;
const tick = (ms, extra = {}) => ({
  block_time: iso(ms), block_number: 100000 + (seq++ % 50), price_bnb: 6e-9, price_usd: 6e-9 * 745,
  bnb_amount: 0.1, token_amount: 1e6, trade_type: 'buy',
  trader_address: '0x' + String(seq++ % 9).repeat(40), sender_address: null, tx_hash: '0x' + String(seq++),
  ...extra,
});
/** [fromMs, toMs] 等距 n 条（含两端；n=1 取 fromMs） */
const spread = (fromMs, toMs, n) => {
  if (n <= 0) return [];
  if (n === 1) return [tick(fromMs)];
  return Array.from({ length: n }, (_, i) => tick(Math.round(fromMs + (toMs - fromMs) * i / (n - 1))));
};
const sig = (addr, ms, extra = {}) => ({
  id: 'sig-' + (seq++), token_address: addr, timestamp: iso(ms), created_at: iso(ms),
  signal_type: 'BUY', action: 'buy', executed: false, execution_status: 'blocked', ...extra,
});
/** 等距 n 个时刻（含两端） */
const times = (fromMs, toMs, n) => (n <= 1 ? [fromMs] : Array.from({ length: n }, (_, i) => fromMs + Math.round((toMs - fromMs) * i / (n - 1))));

/**
 * 事故票夹具：page=最早一页 1000 条（[born, pageEnd]）；其后依次是 页外窗口前的空档 ticks、
 * 窗口内 ticks（每信号 1 条 + 首信号前/末信号后垫段各 20 条，其中 1 条尘额、1/3 为卖）、
 * 窗口后的长尾 ticks——总数对齐票的真实 tick 总数
 */
function buildCase(c) {
  const born = Date.parse(c.born), pageEnd = Date.parse(c.pageEnd);
  const sigMs = c.sigs.map(Date.parse);
  const firstSig = sigMs[0], lastSig = sigMs[sigMs.length - 1];
  const win = [firstSig - 5 * MIN, lastSig + 5 * MIN];
  const page = spread(born, pageEnd, 1000);
  const inWin = [
    ...sigMs.map((ms) => tick(ms)),
    ...spread(win[0], firstSig - 1000, 20),
    ...spread(lastSig + 1000, win[1], 20),
  ].map((t, i) => (i % 3 === 2 ? { ...t, trade_type: 'sell' } : t));
  inWin[1] = { ...inWin[1], bnb_amount: 0.001 }; // 尘额 tick：裁剪保留、不进气泡（MIN_BNB=0.005）
  const rest = c.total - 1000 - inWin.length;
  const gapN = Math.ceil(rest / 2), postN = rest - gapN;
  const gap = gapN > 0 ? spread(pageEnd + 1000, win[0] - 1000, gapN) : [];
  const post = postN > 0 ? spread(win[1] + 60000, win[1] + 3600000, postN) : [];
  return {
    ...c, addr: c.addr.toLowerCase(), born, pageEnd, sigMs, firstSig, lastSig, win,
    ticks: [...page, ...gap, ...inWin, ...post].sort((a, b) => Date.parse(a.block_time) - Date.parse(b.block_time)),
    base: page, inWin,
    expPts: inWin.filter((t) => t.bnb_amount >= 0.005).length,
  };
}
// 四张事故票的真实时刻（信号时间=实验 a890427c 的 strategy_signals.created_at；单页末条/tick 总数=2026-12-08 03:45Z
// 接口快照——之后补数会变，本测只借形状：窗口内的 ticks 全部落在单页之外）
const CASES = [
  { sym: '逆袭羊', addr: '0x8dc53d52c37818ef867cc98a97a7ec44eac67777', born: '2026-12-07T12:11:21Z', pageEnd: '2026-12-07T13:45:30Z', total: 3050,
    sigs: ['2026-12-08T00:04:37.750Z', '2026-12-08T00:05:20.950Z', '2026-12-08T00:07:31.200Z', '2026-12-08T00:08:10.450Z', '2026-12-08T00:09:26.950Z',
      '2026-12-08T00:10:39.900Z', '2026-12-08T00:11:28.050Z', '2026-12-08T00:15:51.300Z', '2026-12-08T00:18:25.200Z', '2026-12-08T00:35:08.250Z',
      '2026-12-08T00:37:49.500Z', '2026-12-08T00:38:12.900Z', '2026-12-08T00:38:18.750Z', '2026-12-08T00:38:24.200Z', '2026-12-08T00:40:49.100Z'] },
  { sym: 'Troll', addr: '0x91159c731b5309cce8645670c7ca101952307777', born: '2026-12-07T14:30:15Z', pageEnd: '2026-12-07T14:48:44Z', total: 1595,
    sigs: ['2026-12-07T23:10:41Z'] },
  { sym: '￥', addr: '0xddca1e50c7a039e1d2993d9b0d62b009a1597777', born: '2026-12-07T09:38:54Z', pageEnd: '2026-12-07T10:12:53Z', total: 2271,
    nSig: 15, sigRange: ['2026-12-07T22:19:40.300Z', '2026-12-08T01:35:14.600Z'] },
  { sym: 'myCoin', addr: '0xee1535260b5184c67135e567ec896d1e746c7777', born: '2026-12-07T18:18:24Z', pageEnd: '2026-12-07T18:24:51Z', total: 2177,
    nSig: 8, sigRange: ['2026-12-07T20:00:25.550Z', '2026-12-07T22:49:00.500Z'] },
].map((c) => buildCase(c.sigs ? c : { ...c, sigs: times(Date.parse(c.sigRange[0]), Date.parse(c.sigRange[1]), c.nSig).map(iso) }));

/** 每个用例前的状态复位（页面实例是单例，窗口缓存/模式/错误都不跨用例残留） */
function reset(addr = 'all') {
  inst._windowTicks = null; inst._windowTicksFetch = null; inst._windowTicksError = ''; inst._windowTicksSeq++;
  inst._tradeFocus = false; inst._tradeFocusTicks = null; inst._tradeFocusError = ''; inst._tradeFocusFetch = null;
  inst._fullTickRange = false; inst.tickWindowSec = null; inst._tickDataComplete = false;
  inst._lastObserveSignals = []; inst._lastTokenTrades = []; inst.signals = []; inst._isBacktest = true;
  inst.chart && inst.chart.destroy(); inst.chart = null;
  inst.selectedToken = addr;
  els.get('kline-chart-placeholder') && els.delete('kline-chart-placeholder');
  getEl('kline-chart-container').children.length = 0;
  getEl('kline-chart').style = {};
  rangeCalls = []; rangeMode = 'ok'; pageCap = 1000; gate = null;
  errors.length = 0; warns.length = 0;
}
const token = (c) => ({ address: c.addr, symbol: c.sym });
const setSignals = (c) => { inst.signals = c.sigMs.map((ms) => sig(c.addr, ms)); db.set(c.addr, c.ticks); };
const bubblePts = (chart) => (chart ? chart.data.datasets : []).filter((d) => !d.label.startsWith('成交')).reduce((n, d) => n + d.data.length, 0);
const statusEl = () => getEl('window-ticks-status');
const placeholderText = () => getEl('kline-chart-placeholder').querySelector('.text-gray-400, .text-gray-600').textContent;
const inRange = (t, a, b) => { const ms = Date.parse(t.block_time); return ms >= a && ms <= b; };

(async () => {
  // 页面 init 的异步拉数链在 stub 环境下以失败收尾（外部接口缺席）——等它落定再开用例
  await flush(); await flush();
  const noise = errors.length;

  // ════════ A. 事故现场：四张票 ════════
  out(`\n[A] 事故现场（实验 a890427c 四张票的真实时刻）：基数=最早一页 1000 条 / 默认窗口=首末信号±5min`);
  ok(noise >= 0 && errors.every((e) => !e.includes('展示窗口 ticks')), 'A0 stub 环境落定（init 链的接口缺席告警不属于本机制）');
  for (const c of CASES) {
    reset(c.addr); setSignals(c); const tk = token(c);
    out(`  ── ${c.sym} ${c.addr}｜页 ${iso(c.born).slice(11, 19)}→${iso(c.pageEnd).slice(11, 19)}｜信号 ${c.sigMs.length} 条 ${iso(c.firstSig).slice(11, 19)}→${iso(c.lastSig).slice(11, 19)}`);
    ok(c.ticks.length === c.total && c.base.length === 1000 && Date.parse(c.base[999].block_time) === c.pageEnd
      && c.pageEnd < c.win[0] && c.ticks.filter((t) => inRange(t, c.win[0], c.win[1])).length === c.inWin.length,
      `A1 夹具自检：tick 总数=${c.total}、页尾早于窗口起点、窗口内 ${c.inWin.length} 条全在页外`);

    // 事故现场反证：没有区间补拉（缓存为空）时窗口过滤后 0 条——就是用户看到的空图（假 24h 轴）
    const r0 = inst._trimTicksByWindow(c.base, tk);
    ok(r0.trimmed.length === 0 && r0.trimStart === null && r0.trimEnd === null,
      `A2 反证：仅凭最早一页裁剪=窗口内 0 条 tick（trimStart/trimEnd=null → Chart.js 零数据点空图）`);

    const okFlag = await inst._prepareWindowTicks(tk, c.base);
    ok(okFlag === true && rangeCalls.length === 1 && rangeCalls[0].from === iso(c.win[0]) && rangeCalls[0].to === iso(c.win[1]) && rangeCalls[0].offset === 0,
      `A3 补拉恰一次：from/to=首信号−5min ~ 末信号+5min（${rangeCalls.map((r) => r.from.slice(11, 19) + '~' + r.to.slice(11, 19)).join(' | ')}）`);
    ok(inst._windowTicksError === '' && statusEl().classList.contains('hidden') && statusEl().textContent === '',
      'A4 补拉成功：无报错、状态条隐藏');

    const r1 = inst._trimTicksByWindow(c.base, tk);
    ok(r1.trimmed.length === c.inWin.length && r1.trimmed.every((t) => inRange(t, c.win[0], c.win[1])),
      `A5 修复后窗口内 ticks=${c.inWin.length}（窗口外空档/长尾 ticks 不混入）`);
    ok(r1.source === inst._windowTicks.ticks && r1.source !== c.base && r1.source.length === c.inWin.length,
      'A6 窗口数据源=区间补拉的 ticks（不是基数）');
    ok(r1.annStart === c.win[0] && r1.annEnd === c.win[1] && inst._lastWindow.annStart === c.win[0] && inst._lastWindow.annEnd === c.win[1],
      'A6b 时间标注窗=展示窗口界（买卖信号线/观察/轮次/反作弊按它过滤，不按窗内 ticks 界）');
    ok(r1.trimmed.length > 0 && r1.trimStart === Date.parse(r1.trimmed[0].block_time)
      && r1.trimEnd === Date.parse(r1.trimmed[r1.trimmed.length - 1].block_time)
      && r1.trimStart >= c.win[0] && r1.trimEnd <= c.win[1],
      'A7 窗口边界=窗内首末 tick 时刻（轴范围随数据，不再退化成假 24h）');

    inst.initBubbleChart(c.base, tk);
    ok(inst.chart && !inst.chart.destroyed && bubblePts(inst.chart) === c.expPts,
      `A8 散点图画出 ${c.expPts} 个 tick 气泡（窗口内足额 ticks；尘额 1 条不进气泡）`);
    ok(inst.chart.config.options.plugins.annotation.annotations.length === c.sigMs.length
      && inst.chart.options.scales.x.min === undefined && inst.chart.options.scales.x.max === undefined,
      `A9 信号线 ${c.sigMs.length} 条全在窗内、X 轴未钉死（由数据定范围）`);
    ok(inst.chart.options.scales.x.suggestedMin === r1.trimStart && inst.chart.options.scales.x.suggestedMax === r1.trimEnd,
      'A9b 散点图 X 轴建议范围=窗内 ticks 界 ∪ 标注位置（此处标注全在界内）');
    inst.initCandleChart(c.base, tk);
    ok(inst.candleChart && inst.candleChart.data.datasets[0].data.length === new Set(r1.trimmed.map((t) => t.block_number)).size,
      'A10 K 线图同窗（区块蜡烛数=窗内区块数）');
    inst._lastHolderSeries = [{ t: r1.trimStart, holders: 5 }, { t: r1.trimEnd, holders: 6 }];
    inst._renderHolderForWindow();
    const sx = (ch) => ch && ch.options.scales && ch.options.scales.x ? [ch.options.scales.x.suggestedMin, ch.options.scales.x.suggestedMax] : null;
    ok(sx(inst.chart) && JSON.stringify(sx(inst.chart)) === JSON.stringify(sx(inst.candleChart))
      && JSON.stringify(sx(inst.candleChart)) === JSON.stringify(sx(inst.holderChart)),
      'A10b 三图 X 轴建议范围逐位相同（散点图只画足额 tick、Holder 点只在持有人变化处——轴仍与窗口 ticks 界对齐）');
  }
  // 去掉修复即复现：清掉区间补拉缓存（=没有这次补拉）窗口立刻回到 0 条
  {
    const c = CASES[0]; reset(c.addr); setSignals(c); const tk = token(c);
    await inst._prepareWindowTicks(tk, c.base);
    inst._windowTicks = null;
    const r = inst._trimTicksByWindow(c.base, tk);
    ok(r.trimmed.length === 0 && r.source === c.base, 'A11 突变反证：拿掉补拉缓存（=撤回修复）窗口内回到 0 条 tick');
  }

  // ════════ A2. 信号落在末笔 tick 之后（Troll 真实形状） ════════
  out(`\n[A2] 信号落在末笔 tick 之后：末笔 tick 23:10:40、信号 23:10:41（去抖等满 1000ms 上限才结算）、其后无 tick——按 tick 界过滤会丢线`);
  {
    const addr = CASES[1].addr; reset(addr);
    const born = Date.parse('2026-12-07T14:30:15Z'), pageEnd = Date.parse('2026-12-07T14:48:44Z');
    const tickMs = Date.parse('2026-12-07T23:10:40Z'), sigMs2 = tickMs + 1000;
    const page = spread(born, pageEnd, 1000);
    const last = [tick(Date.parse('2026-12-07T23:04:15Z'), { trade_type: 'sell' }), tick(tickMs, { trade_type: 'sell', bnb_amount: 0.1347 })];
    db.set(addr, [...page, ...last]); inst.signals = [sig(addr, sigMs2)];
    const tk = { address: addr, symbol: 'Troll' };
    await inst._prepareWindowTicks(tk, page);
    const r = inst._trimTicksByWindow(page, tk);
    ok(r.trimmed.length === 2 && r.trimEnd === tickMs && r.trimEnd < sigMs2,
      `A2-1 窄窗不足 10 条 → 放宽 ±10min：窗内 ${r.trimmed.length} 条、末笔 tick 23:10:40 早于信号 23:10:41（事故面：窗口界取自 ticks 时信号在窗外）`);
    ok(r.annStart === sigMs2 - 10 * MIN && r.annEnd === sigMs2 + 10 * MIN && inst._lastWindow.annEnd === r.annEnd,
      'A2-2 时间标注窗=放宽后的展示窗口界（不是窗内 ticks 界）');
    const kept = inst._buildSignalAnnotations(r.tokenSignals, r.annStart, r.annEnd);
    const byTickBounds = inst._buildSignalAnnotations(r.tokenSignals, r.trimStart, r.trimEnd);
    ok(kept.length === 1 && kept[0].xMin === sigMs2 && byTickBounds.length === 0,
      'A2-3 信号线保留；（反证）同一窗口按 ticks 界过滤=0 条——就是修复前 Troll 图上信号线消失的现场');
    inst.initBubbleChart(page, tk);
    ok(inst.chart && inst.chart.config.options.plugins.annotation.annotations.length === 1
      && inst.chart.config.options.plugins.annotation.annotations[0].xMin === sigMs2, 'A2-4 散点图画出这条 BUY 信号线');
    const xs = inst.chart.options.scales.x;
    ok(xs.min === undefined && xs.max === undefined && xs.suggestedMin === Date.parse('2026-12-07T23:04:15Z') && xs.suggestedMax === sigMs2,
      'A2-4b 足额气泡只有 1 笔（另一笔尘额不画气泡）：X 轴建议范围铺满窗内 ticks 界 ∪ 标注位置（10 分钟宽），不缩成 1 秒宽的毫秒轴');
    ok(inst._suggestedXRange([{ xMin: tickMs }]).suggestedMax === tickMs && inst._suggestedXRange([{ xMin: sigMs2 }]).suggestedMax === sigMs2
      && inst._suggestedXRange([{ type: 'box' }, { xMin: NaN }]).suggestedMax === r.trimEnd,
      'A2-4c ★建议范围并入标注位置：标注插件见到 suggestedMin 就不再外扩轴（3.0.1 adjustScaleRange）——不并进来，末笔 tick 之后的信号线会被挡在轴外；无 xMin 的标注不计');
    inst.initCandleChart(page, tk);
    ok(inst.candleChart && inst.candleChart.config.options.plugins.annotation.annotations.filter((a) => a.xMin === sigMs2).length === 1, 'A2-5 K 线图同画');
    inst._lastHolderSeries = [{ t: Date.parse('2026-12-07T23:04:15Z'), holders: 5 }, { t: tickMs, holders: 6 }];
    inst.initHolderChart(inst._lastHolderSeries, tk, inst._lastWindow);
    ok(inst.holderChart && inst.holderChart.config.options.plugins.annotation.annotations.filter((a) => a.xMin === sigMs2).length === 1,
      'A2-6 Holder 图同画（标注窗取 win.annStart/annEnd）');
    inst._lastTokenTrades = [{ trade_direction: 'sell', created_at: iso(sigMs2), executed_at: null, unit_price: '0.0000032', signal_id: null }];
    const tm = inst._buildTradeAnnotations(inst._lastTokenTrades, r.tokenSignals, r.trimStart, r.trimEnd, r.source);
    ok(tm.sellPoints.length === 1 && tm.sellPoints[0].x === sigMs2, 'A2-7 成交标注口径不变（窗内 ticks 界 +5min 缓冲）：信号后 1s 的成交照画');
    inst._lastTokenTrades = [{ trade_direction: 'sell', created_at: iso(r.trimEnd + 6 * MIN), executed_at: null, unit_price: '0.0000032', signal_id: null }];
    ok(inst._buildTradeAnnotations(inst._lastTokenTrades, r.tokenSignals, r.trimStart, r.trimEnd, r.source).sellPoints.length === 0,
      'A2-8 成交在 ticks 界 +5min 之外仍剔除（防长尾撑轴，存量语义保持）');
  }

  // ════════ B. 跨页尾（部分覆盖）：领头羊形状——窗口后段 ticks 缺失、卖出成交标在空白处 ════════
  out('\n[B] 跨页尾：页尾 07:00:00 落在窗口 [06:47:12, 07:25:44] 中途（领头羊 0x0eb0bd2c…，+204% 卖出在页外）');
  {
    const addr = '0x0eb0bd2c033d4498bd08fdb9c0bdc3b811de7777';
    const born = Date.parse('2026-12-05T06:51:02Z'), pageEnd = Date.parse('2026-12-05T07:00:00Z');
    const sigMs = times(Date.parse('2026-12-05T06:52:12Z'), Date.parse('2026-12-05T07:20:44Z'), 19);
    const win = [sigMs[0] - 5 * MIN, sigMs[sigMs.length - 1] + 5 * MIN];
    const page = spread(born, pageEnd, 1000); // 页内汇率 1/745（tick 缺省）
    const after = [...sigMs.filter((ms) => ms > pageEnd).map((ms) => tick(ms, { trade_type: 'sell' })),
      ...spread(pageEnd + 2000, win[1] - 2000, 60)].map((t) => ({ ...t, price_usd: t.price_bnb * 700 })); // 页外汇率 1/700
    const c = { addr, sym: '领头羊', ticks: [...page, ...after], base: page, win, sigMs };
    reset(addr); setSignals(c); const tk = { address: addr, symbol: '领头羊' };
    const sellMs = Date.parse('2026-12-05T07:07:45Z');
    inst._lastTokenTrades = [{ trade_direction: 'sell', created_at: iso(sellMs), executed_at: iso(Date.now()), unit_price: '0.0035', signal_id: null }];

    const r0 = inst._trimTicksByWindow(c.base, tk);
    ok(r0.trimmed.length === 1000 && Date.parse(r0.trimmed[r0.trimmed.length - 1].block_time) === pageEnd,
      'B1 事故面：仅凭基数=窗口前半段有 1000 条、07:00:00 之后空白（窗口尾 07:25:44）');
    await inst._prepareWindowTicks(tk, c.base);
    const r1 = inst._trimTicksByWindow(c.base, tk);
    const expWinN = 1000 + after.length;
    ok(rangeCalls.length === Math.ceil(expWinN / 1000) && rangeCalls.map((x) => x.offset).join(',') === '0,1000'
      && r1.trimmed.length === expWinN && r1.trimEnd === win[1] - 2000,
      `B2 补拉后窗口内 ${r1.trimmed.length} 条（页外 ${after.length} 条补齐：含页外 ${sigMs.filter((ms) => ms > pageEnd).length} 个信号时刻的 tick；超单页上限分 ${rangeCalls.length} 次请求）`);
    inst.initBubbleChart(c.base, tk);
    inst.initCandleChart(c.base, tk);
    const yBubble = inst.chart.data.datasets.find((d) => d.label.startsWith('成交▼')).data[0].y;
    const yCandle = inst.candleChart.data.datasets.find((d) => d.label.startsWith('成交▼')).data[0].y;
    ok(Math.abs(yBubble - 0.0035 / 700) < 1e-12 && Math.abs(yCandle - 0.0035 / 700) < 1e-12,
      `B3 页外卖出成交价的 USD→BNB 换算用窗口内最近 tick 汇率（1/700 → y=${yBubble.toExponential(3)}），不借用页尾 1/745`);
  }

  // ════════ C. 覆盖判定真值表 ════════
  out('\n[C] 覆盖判定 _rangeCovered（单页基数=最早一页连续前缀：窗尾 ≤ 末条 tick 即覆盖）');
  {
    const a = CASES[0].addr; reset(a);
    const win = { trimStart: 0, trimEnd: 1000 };
    const at = (ms) => [tick(0), tick(ms)]; // 末条不在数组末位也按时刻判（不假设有序）
    inst._tickDataComplete = false;
    ok(inst._rangeCovered(win, at(999)) === false, 'C1 末条 999 < 窗尾 1000 → 未覆盖');
    ok(inst._rangeCovered(win, at(1000)) === true, 'C2 末条 1000 = 窗尾 → 覆盖（闭区间）');
    ok(inst._rangeCovered(win, at(5000)) === true, 'C3 末条 5000 > 窗尾 → 覆盖');
    ok(inst._rangeCovered(win, []) === false, 'C4 空基数 → 未覆盖');
    inst._tickDataComplete = true;
    ok(inst._rangeCovered(win, []) === true && inst._rangeCovered(win, at(1)) === true, 'C5 完整基数（加载全量）恒覆盖');
    inst._tickDataComplete = false;
    ok([true, true, false].every((exp, i) => inst._tradeFocusCovered({ trimStart: 0, trimEnd: [5, 10, 11][i] }, [tick(3), tick(10)]) === exp),
      'C6 成交聚焦覆盖判定 _tradeFocusCovered 与 _rangeCovered 同口径（末条 10：窗尾 5/10 覆盖、11 未覆盖）');
  }

  // ════════ D. 已覆盖=零请求 ════════
  out('\n[D] 基数已覆盖展示窗口：零补拉请求、数据源=基数（存量票零行为变化）');
  {
    const c = CASES[0]; reset(c.addr);
    const born = c.born;
    const sigMs = times(born + 2 * MIN, born + 6 * MIN, 12);
    const ticks = spread(born, born + 20 * MIN, 300);
    const cc = { addr: c.addr, sym: '早启动票', ticks, sigMs };
    setSignals(cc); const tk = token(cc);
    const okFlag = await inst._prepareWindowTicks(tk, ticks);
    const r = inst._trimTicksByWindow(ticks, tk);
    ok(okFlag === true && rangeCalls.length === 0 && inst._windowTicks === null, 'D1 窗尾早于末条 tick → 不补拉');
    ok(r.source === ticks && r.trimmed.length === ticks.filter((t) => inRange(t, sigMs[0] - 5 * MIN, sigMs[11] + 5 * MIN)).length,
      'D2 数据源=基数本身（同一引用）、窗口裁剪照旧');
    inst._fullTickRange = true; inst._tickDataComplete = true; inst.signals = []; rangeCalls = [];
    const ok2 = await inst._prepareWindowTicks(tk, ticks);
    const r2 = inst._trimTicksByWindow(ticks, tk);
    ok(ok2 === true && rangeCalls.length === 0 && r2.trimmed === ticks, 'D3 全量模式（基数完整、无信号）直接放行：零请求、全量展示');
  }

  // ════════ E. 放宽规则 ════════
  out('\n[E] 默认窗口放宽规则：窗内不足 10 条 → 连 ±10min 一并补拉（放宽要落在补拉数据上）');
  {
    const c = CASES[0]; reset(c.addr);
    const born = c.born, s = born + 5 * 60 * MIN;
    const page = spread(born, born + 10 * MIN, 1000);
    const mk = (narrowN) => [
      ...page,
      ...times(s - 4 * MIN, s - MIN, narrowN).map((ms) => tick(ms)),
      ...times(s + 5 * MIN + 1000, s + 9 * MIN, 9).map((ms) => tick(ms)),   // 只在放宽档内
    ].sort((x, y) => Date.parse(x.block_time) - Date.parse(y.block_time));
    const run = async (narrowN) => {
      reset(c.addr); const ticks = mk(narrowN);
      db.set(c.addr, ticks); inst.signals = [sig(c.addr, s)]; const tk = { address: c.addr, symbol: '稀疏票' };
      await inst._prepareWindowTicks(tk, page);
      const r = inst._trimTicksByWindow(page, tk);
      return { r, n: rangeCalls.length, wide: rangeCalls[1] ? [rangeCalls[1].from, rangeCalls[1].to] : null };
    };
    let x = await run(3);
    ok(x.n === 2 && x.wide[0] === iso(s - 10 * MIN) && x.wide[1] === iso(s + 10 * MIN) && x.r.trimmed.length === 12,
      `E1 窄窗 3 条（<10）→ 补拉两次：窄窗 + ±10min；放宽后窗内 ${x.r.trimmed.length} 条`);
    ok(inst._windowTicks.trimStart === s - 10 * MIN && inst._windowTicks.trimEnd === s + 10 * MIN, 'E2 缓存范围=放宽档 ±10min');
    x = await run(9);
    ok(x.n === 2 && x.r.trimmed.length === 18, 'E3 窄窗 9 条（恰差 1）→ 仍放宽');
    x = await run(10);
    ok(x.n === 1 && x.r.trimmed.length === 10, 'E4 窄窗恰 10 条 → 不放宽、只补拉一次');
  }

  // ════════ F. N 秒窗口 ════════
  out('\n[F] N 秒窗口（只显示代币发出后 N 秒内的 ticks）：窗口跨出页尾同样补拉');
  {
    const c = CASES[3]; reset(c.addr); setSignals(c); const tk = token(c);   // myCoin：单页 1000 条只覆盖出生后 6 分 27 秒
    const born = c.born;
    const inSec = (n) => c.ticks.filter((t) => Date.parse(t.block_time) <= born + n * 1000).length; // 夹具现算：N 秒内 tick 数
    inst.tickWindowSec = 300;
    let okFlag = await inst._prepareWindowTicks(tk, c.base);
    ok(okFlag === true && rangeCalls.length === 0, 'F1 300 秒窗口在页内（页覆盖出生后 387 秒）→ 零请求');
    inst.tickWindowSec = 400;
    okFlag = await inst._prepareWindowTicks(tk, c.base);
    const r400 = inst._trimTicksByWindow(c.base, tk);
    ok(okFlag === true && rangeCalls.length === Math.ceil(inSec(400) / 1000) && rangeCalls[0].from === iso(born)
      && rangeCalls.every((x) => x.to === iso(born + 400 * 1000)) && r400.trimmed.length === inSec(400) && inSec(400) > 1000,
      `F1b 400 秒窗口已跨出页尾 → 按 [首 tick, 首 tick+400s] 补拉（${inSec(400)} 条分 ${rangeCalls.length} 页），窗内 ${r400.trimmed.length} 条`);
    rangeCalls = [];
    inst.tickWindowSec = 86400;
    okFlag = await inst._prepareWindowTicks(tk, c.base);
    const r = inst._trimTicksByWindow(c.base, tk);
    ok(okFlag === true && rangeCalls.length === Math.ceil(c.ticks.length / 1000) && rangeCalls[0].from === iso(c.born)
      && rangeCalls[rangeCalls.length - 1].to === iso(c.born + 86400 * 1000),
      `F2 86400 秒窗口（400 秒缓存盖不住）→ 按 [首 tick, 首 tick+24h] 再补拉（${c.ticks.length} 条分 ${rangeCalls.length} 页）`);
    ok(r.trimmed.length === c.ticks.length && Date.parse(r.trimmed[r.trimmed.length - 1].block_time) > c.pageEnd,
      `F3 窗口内 ticks=${c.ticks.length}（24h 内全量，含页外 ${c.ticks.length - 1000} 条）`);
    inst.tickWindowSec = null; rangeCalls = [];
    okFlag = await inst._prepareWindowTicks(tk, c.base);
    ok(okFlag === true && rangeCalls.length === 0 && inst._trimTicksByWindow(c.base, tk).trimmed.length === c.inWin.length,
      'F4 切回默认窗口：24h 缓存是默认窗口的超集 → 零请求直接复用');
  }

  // ════════ G. 失败显式不冒充 ════════
  out('\n[G] 补拉失败：显式报错、不拿基数/伪响应冒充；空窗口显式占位；重试成功后清除');
  {
    const c = CASES[0]; const tk = token(c);
    const modes = [
      ['http500', /HTTP 500/], ['fail', /查询超时/], ['ignoreRange', /未按时间范围过滤/],
    ];
    for (const [mode, re] of modes) {
      reset(c.addr); setSignals(c); rangeMode = mode;
      const okFlag = await inst._prepareWindowTicks(tk, c.base);
      const st = statusEl();
      ok(okFlag === true && rangeCalls.length === 1 && inst._windowTicks === null && re.test(inst._windowTicksError),
        `G1 ${mode}：补拉失败 → 渲染继续（true）、不落缓存、原因「${inst._windowTicksError}」`);
      ok(st.textContent.includes('⚠') && re.test(st.textContent) && !st.classList.contains('hidden') && st.classList.contains('text-red-400'),
        `G2 ${mode}：状态条红字显示失败原因`);
      ok(errors.filter((e) => e.includes('展示窗口 ticks 补拉失败')).length === 1, `G3 ${mode}：恰一条 console.error（补拉失败）`);
      inst.initBubbleChart(c.base, tk);
      ok(inst.chart === null && placeholderText().includes('展示窗口内没有 tick 数据') && re.test(placeholderText()),
        `G4 ${mode}：窗口内无 tick → 显式占位（不建图、不出假刻度）`);
    }
    // 接口忽略 from/to（旧进程）回的最早一页不得混入
    reset(c.addr); setSignals(c); rangeMode = 'ignoreRange';
    await inst._prepareWindowTicks(tk, c.base);
    ok(inst._trimTicksByWindow(c.base, tk).trimmed.length === 0, 'G5 伪响应（最早一页）不采用：窗口内仍 0 条，不冒充窗口数据');

    // 重试成功
    rangeMode = 'ok';
    const okFlag = await inst._prepareWindowTicks(tk, c.base);
    inst.initBubbleChart(c.base, tk);
    ok(okFlag === true && inst._windowTicksError === '' && statusEl().textContent === '' && statusEl().classList.contains('hidden')
      && inst.chart && bubblePts(inst.chart) === c.expPts && getEl('kline-chart').style.display === 'block'
      && getEl('kline-chart-placeholder').style.display === 'none',
      'G6 重试成功：报错清除、状态条隐藏、散点图恢复、占位隐藏');

    // 跨页尾票补拉失败：照画基数里落在窗内的部分 + 状态条报错（不出占位）
    const addr = '0x979d45859965e0bee9e0e82376f0789a73937777'; // 小鼠航天员形状：页尾 23:44:06 在窗口 [23:17:49, 00:03:06] 中途
    const born = Date.parse('2026-12-06T23:20:46Z'), pageEnd = Date.parse('2026-12-06T23:44:06Z');
    const sigMs = times(Date.parse('2026-12-06T23:22:49Z'), Date.parse('2026-12-06T23:58:06Z'), 13);
    const page = spread(born, pageEnd, 1000);
    const cc = { addr, sym: '小鼠航天员', ticks: [...page, ...spread(pageEnd + 5000, Date.parse('2026-12-07T00:00:00Z'), 200)], sigMs };
    reset(addr); setSignals(cc); rangeMode = 'http500';
    const tk2 = { address: addr, symbol: '小鼠航天员' };
    const ok2 = await inst._prepareWindowTicks(tk2, page);
    inst.initBubbleChart(page, tk2);
    ok(ok2 === true && /HTTP 500/.test(statusEl().textContent) && inst.chart && bubblePts(inst.chart) === 1000
      && !getEl('kline-chart-container').children.some((x) => x.id === 'kline-chart-placeholder'),
      'G7 跨页尾票补拉失败：照画基数里落在窗内的 1000 条 + 状态条报错（有数据可画时不出占位）');
  }

  // ════════ H. 过期响应 ════════
  out('\n[H] 过期响应：等待期间换票 / 换窗口模式 / 进成交聚焦 / 加载全量 → 不落缓存、放弃本次渲染');
  {
    const c = CASES[0]; const tk = token(c);
    // ⚠ 不能在 async 函数里 `return p`（返回值是被采纳的 promise=跟着一起等，闸门永不放=死等）；
    // 包一层对象把「进行中的调用」原样交回
    const startDeferred = async (t, base) => {
      rangeMode = 'defer'; gate = deferred();
      const p = inst._prepareWindowTicks(t, base);
      await flush();
      ok(rangeCalls.length === 1 && inst._windowTicksFetch !== null, 'H0 补拉请求已发出、仍在进行中（未落缓存）');
      return { p };
    };

    reset(c.addr); setSignals(c); inst.selectedToken = c.addr;
    let { p } = await startDeferred(tk, c.base);
    ok(statusEl().textContent.includes('补拉中') && !statusEl().classList.contains('hidden'), 'H1 补拉中：状态条给进度提示');
    inst.selectedToken = CASES[1].addr; rangeMode = 'ok'; gate.release();
    ok((await p) === false && inst._windowTicks === null, 'H1 等待期间换票 → 返回 false（放弃渲染）、不落缓存');

    reset(c.addr); setSignals(c);
    ({ p } = await startDeferred(tk, c.base));
    inst.tickWindowSec = 86400; rangeMode = 'ok'; // 切到跨出页尾的 N 秒窗口（600 秒在 94 分钟的页内=不补拉，验不出缓存隔离）
    ok((await inst._prepareWindowTicks(tk, c.base)) === true && rangeCalls.length === 1 + Math.ceil(c.ticks.length / 1000),
      `H2 等待期间切到 24h N 秒窗口：新窗口自己补拉成功（等待中的默认窗口 1 次 + 24h 窗口 ${Math.ceil(c.ticks.length / 1000)} 页）`);
    gate.release();
    const cacheAfter = inst._windowTicks;
    ok((await p) === false && inst._windowTicks === cacheAfter && cacheAfter.trimEnd === c.born + 86400 * 1000,
      'H2 默认窗口的迟到响应不落缓存（不覆盖/不污染 N 秒窗口的缓存）');

    reset(c.addr); setSignals(c);
    ({ p } = await startDeferred(tk, c.base));
    inst.signals[0].executed = true; inst._tradeFocus = true; rangeMode = 'ok'; gate.release();
    ok((await p) === false && inst._windowTicks === null, 'H3 等待期间进成交聚焦 → 放弃本次渲染、不落缓存');
    rangeCalls = [];
    ok((await inst._prepareWindowTicks(tk, c.base)) === true && rangeCalls.length === 0, 'H3 成交聚焦模式下本机制直接放行（其窗口由 _prepareTradeFocus 负责）');

    reset(c.addr); setSignals(c);
    ({ p } = await startDeferred(tk, c.base));
    inst._fullTickRange = true; inst._tickDataComplete = true; rangeMode = 'ok'; gate.release();
    ok((await p) === false && inst._windowTicks === null, 'H4 等待期间加载全量 → 放弃本次渲染、不落缓存');
    rangeCalls = [];
    ok((await inst._prepareWindowTicks(tk, c.base)) === true && rangeCalls.length === 0, 'H4 全量模式下直接放行（基数覆盖任何窗口）');
  }

  // ════════ I. 并发合一 + 分页 ════════
  out('\n[I] 同窗口并发请求合一；区间补拉按 offset 分页拉全');
  {
    const c = CASES[0]; reset(c.addr); setSignals(c); const tk = token(c);
    pageCap = Math.ceil(c.inWin.length / 3) + 1; // 让窗口内 ticks 跨 3 页
    const [a, b] = await Promise.all([inst._prepareWindowTicks(tk, c.base), inst._prepareWindowTicks(tk, c.base)]);
    const offsets = rangeCalls.map((r) => r.offset);
    ok(a === false && b === true && rangeCalls.every((r) => r.from === iso(c.win[0]) && r.to === iso(c.win[1]))
      && offsets.length === 3 && offsets.every((o, i) => i === 0 || o > offsets[i - 1]),
      `I1 两次并发调用共 ${rangeCalls.length} 个区间请求（offset ${offsets.join('/')}）——同一份请求合一、分页按实际返回条数推进；结果 [先 ${a}, 后 ${b}]=只有最新调用负责重绘`);
    ok(inst._windowTicks.ticks.length === c.inWin.length && inst._windowTicksFetch === null, 'I2 缓存=窗口内全部 ticks、进行中请求已清');
    const again = await inst._prepareWindowTicks(tk, c.base);
    ok(again === true && rangeCalls.length === 3, 'I3 缓存已覆盖 → 再调用零请求');
  }

  // ════════ J. 成交聚焦不受影响 ════════
  out('\n[J] 成交聚焦（既有机制）：区间补拉通用化后行为不变；关闭聚焦回默认窗口时同样保证窗口 ticks');
  {
    const c = CASES[0]; reset(c.addr); setSignals(c); const tk = token(c);
    inst.signals[3].executed = true;
    inst._tradeFocus = true;
    const focus = inst._tradeFocusWindow(tk);
    await inst._fetchTradeFocusTicks(tk, focus);
    ok(rangeCalls.length === 1 && rangeCalls[0].from === iso(focus.trimStart) && rangeCalls[0].to === iso(focus.trimEnd),
      'J1 _fetchTradeFocusTicks 请求 from/to=成交锚 ±60s（逐字）');
    inst._tradeFocusTicks = { key: inst._tradeFocusKey(tk, focus), ticks: [tick(c.sigMs[3])] };
    inst._windowTicks = { token: c.addr, trimStart: c.win[0], trimEnd: c.win[1], ticks: [tick(c.win[0]), tick(c.win[1])] }; // 默认窗口缓存不得混入
    const r = inst._trimTicksByWindow(c.base, tk);
    ok(inst._lastWindow.pinned === true && r.trimStart === focus.trimStart && r.trimEnd === focus.trimEnd && r.source === inst._tradeFocusTicks.ticks,
      'J2 聚焦窗口钉轴、数据源=成交区间缓存（默认窗口缓存不参与）');
    inst.initBubbleChart(c.base, tk);
    inst.initCandleChart(c.base, tk);
    ok(inst.chart.options.scales.x.min === focus.trimStart && inst.chart.options.scales.x.max === focus.trimEnd
      && inst.chart.options.scales.x.suggestedMin === undefined && inst.chart.options.scales.x.suggestedMax === undefined
      && inst.candleChart.options.scales.x.min === focus.trimStart && inst.candleChart.options.scales.x.suggestedMax === undefined,
      'J2b 聚焦钉轴模式：X 轴 min/max=窗口两端、不带 suggested（钉轴语义不变；标注插件照常把窗外标注挡在轴外）');

    // 关闭聚焦 → 回默认窗口：基数未覆盖 → 补拉 → 重绘
    rangeCalls = []; inst._tradeFocus = false; inst._tradeFocusTicks = null; inst._windowTicks = null;
    inst._lastToken = tk; inst._lastTickData = c.base;
    await inst._applyTradeFocus();
    ok(rangeCalls.length === 1 && rangeCalls[0].from === iso(c.win[0]) && inst.chart && bubblePts(inst.chart) === c.expPts,
      'J3 关闭聚焦 → 默认窗口补拉一次、散点图画出窗口 ticks（直接重绘=空图/缺数据的缺口已补）');

    // 进聚焦：默认窗口的补拉失败提示不残留
    inst._windowTicksError = 'HTTP 500'; inst._updateWindowTicksUi();
    ok(!statusEl().classList.contains('hidden'), 'J4 前置：默认窗口报错显示中');
    inst._tradeFocus = true;
    await inst._applyTradeFocus();
    ok(statusEl().classList.contains('hidden') && statusEl().textContent === '', 'J5 进成交聚焦 → 默认窗口的报错/补拉中提示清除');

    // 回归锁：全量模式下开→关聚焦，关闭后必须重绘回全量窗口（首版 _prepareWindowTicks 在全量模式
    // 返回 false=调用方放弃重绘，图钉死在聚焦窗口——本测 D3 抓出）
    inst._fullTickRange = true; inst._tickDataComplete = true; inst._lastTickData = c.ticks; inst._windowTicks = null; rangeCalls = [];
    inst.chart && inst.chart.destroy(); inst.chart = null;
    await inst._applyTradeFocus(); // 聚焦仍开（J5 置位）：按成交锚钉窗
    const pinnedOn = !!(inst._lastWindow && inst._lastWindow.pinned) && !!inst.chart;
    inst._tradeFocus = false;
    inst.chart && inst.chart.destroy(); inst.chart = null;
    await inst._applyTradeFocus(); // 关聚焦
    ok(pinnedOn === true && inst._lastWindow && !inst._lastWindow.pinned && inst.chart && !inst.chart.destroyed
      && rangeCalls.length === 0 && inst._lastWindow.trimEnd === c.win[1],
      'J6 全量模式下开→关聚焦：关闭后重绘回非钉轴的全量窗口（零补拉）');
    inst._fullTickRange = false; inst._tickDataComplete = false;
  }

  // ════════ K. 空窗口占位的三种原因 ════════
  out('\n[K] 窗口内确无 tick：占位写明原因（查到 0 条 / 未补拉 / 补拉失败见 G）');
  {
    const c = CASES[0]; const tk = token(c);
    reset(c.addr); setSignals(c); rangeMode = 'empty';
    await inst._prepareWindowTicks(tk, c.base);
    inst.initBubbleChart(c.base, tk);
    const t1 = placeholderText();
    ok(warns.filter((w) => w.includes('展示窗口内没有 tick，散点图显示占位')).length === 1, 'K1b 占位时恰一条 console.warn（可诊断）');
    ok(inst.chart === null && t1.includes('展示窗口内没有 tick 数据') && t1.includes('区间内没有记录')
      && t1.includes(new Date(c.win[0]).toLocaleString('zh-CN', { hour12: false })),
      `K1 区间补拉成功但 0 条 → 「已按窗口时间范围查询 wss_price_ticks，区间内没有记录」（含窗口时刻）`);
    reset(c.addr); setSignals(c); inst._tickDataComplete = true; // 完整基数里窗口内就是没有 tick（信号时刻无 tick 记录）
    const okFlag = await inst._prepareWindowTicks(tk, c.base);
    inst.initBubbleChart(c.base, tk);
    const t2 = placeholderText();
    ok(okFlag === true && rangeCalls.length === 0 && inst.chart === null && t2.includes(`已加载的 ${c.base.length} 条 ticks 均不在窗口内`),
      `K2 未补拉（基数完整/已覆盖）→ 「已加载的 ${c.base.length} 条 ticks 均不在窗口内」`);
    reset(c.addr); setSignals(c);
    await inst._prepareWindowTicks(tk, c.base);
    inst.initBubbleChart(c.base, tk);
    ok(inst.chart && getEl('kline-chart-placeholder').style.display === 'none' && getEl('kline-chart').style.display === 'block',
      'K4 之后有数据的渲染：占位隐藏、canvas 恢复显示');
    inst.initCandleChart(c.base, tk);
    ok(inst.candleChart && !inst.candleChart.destroyed, 'K5 K 线图随窗口数据恢复');

    // 空窗口提前返回路径的收尾：钱包聚焦条「切票才清」——建图路径在图建好后清上一张票的聚焦；占位路径提前
    // 返回，须自己清（否则上一张票的聚焦条残留在占位图上方）；本票的聚焦保留（与建图路径同语义）
    const FOCUS_W = '0x' + 'a'.repeat(40);
    reset(c.addr); setSignals(c); rangeMode = 'empty';
    inst._walletFocus = FOCUS_W; inst._walletFocusToken = '0x' + 'b'.repeat(40); // 属于另一张票
    await inst._prepareWindowTicks(tk, c.base);
    inst.initBubbleChart(c.base, tk);
    ok(inst.chart === null && inst._walletFocus === null && inst._walletFocusToken === null && getEl('wallet-focus-chip').classList.contains('hidden'),
      'K6 空窗口占位路径：上一张票的钱包聚焦条清除（不跨票残留在占位图上方）');
    reset(c.addr); setSignals(c); rangeMode = 'empty';
    inst._walletFocus = FOCUS_W; inst._walletFocusToken = c.addr; // 本票的聚焦
    await inst._prepareWindowTicks(tk, c.base);
    inst.initBubbleChart(c.base, tk);
    ok(inst.chart === null && inst._walletFocus === FOCUS_W, 'K7 空窗口占位路径：本票的钱包聚焦保留（「切票才清」，与建图路径同语义）');
  }

  // ════════ L. 窗口界单一真相源 + 观察信号并入 ════════
  out('\n[L] 窗口界唯一公式：裁剪与补拉同界（边界 tick 恰在界内/界外 1ms）；观察信号时刻并入窗口');
  {
    const c = CASES[0]; reset(c.addr);
    const s0 = c.born + 60 * MIN, s1 = s0 + 10 * MIN;
    const a = s0 - 5 * MIN, b = s1 + 5 * MIN;
    const ticks = [tick(a - 1), tick(a), ...times(a + 1000, b - 1000, 8).map((ms) => tick(ms)), tick(b), tick(b + 1)];
    inst._tickDataComplete = true; db.set(c.addr, ticks);
    inst.signals = [sig(c.addr, s0), sig(c.addr, s1)];
    const tk = token(c);
    const win = inst._displayWindowBounds(tk, ticks);
    const r = inst._trimTicksByWindow(ticks, tk);
    ok(win.trimStart === a && win.trimEnd === b && r.trimmed.length === 10 && r.trimStart === a && r.trimEnd === b
      && Date.parse(r.trimmed[0].block_time) === a && Date.parse(r.trimmed[9].block_time) === b,
      'L1 首末信号 ±5min：界上 tick 在窗内、界外 1ms 的不在（裁剪界 ≡ _displayWindowBounds）');
    inst._lastObserveSignals = [{ timestamp: iso(s1 + 30 * MIN), signal_type: 'OBSERVE' }];
    const win2 = inst._displayWindowBounds(tk, ticks);
    const r2 = inst._trimTicksByWindow(ticks, tk);
    ok(win2.trimStart === a && win2.trimEnd === s1 + 35 * MIN && r2.trimmed.length === 11 && r2.trimEnd === b + 1,
      'L2 观察信号时刻并入窗口框架（末界后移到观察时刻+5min：原界外 1ms 的那条 tick 进窗，10 → 11 条）——存量语义保持');
    inst._lastObserveSignals = []; inst.signals = [];
    ok(inst._displayWindowBounds(tk, ticks) === null, 'L3 无信号 → 无展示窗口（不补拉，按全量展示）');
    const rAll = inst._trimTicksByWindow(ticks, tk);
    ok(rAll.annStart === rAll.trimStart && rAll.annEnd === rAll.trimEnd, 'L4 无展示窗口：时间标注窗回落窗内 ticks 界（存量语义）');
    inst._fullTickRange = true; inst.signals = [sig(c.addr, s0), sig(c.addr, s1)];
    const rFull = inst._trimTicksByWindow(ticks, tk);
    ok(rFull.annStart === a && rFull.annEnd === b && rFull.trimStart === a && rFull.trimEnd === b, 'L5 全量模式：窗口与时间标注窗同为首末信号 ±5min（信号界，存量语义）');
    inst._fullTickRange = false; inst.tickWindowSec = 9 * 60; inst.signals = []; // 单位=秒
    const rN = inst._trimTicksByWindow(ticks, tk);
    const wN = inst._displayWindowBounds(tk, ticks);
    ok(rN.annStart === wN.trimStart && rN.annEnd === wN.trimEnd && wN.trimEnd === a - 1 + 9 * MIN, 'L6 N 秒窗口：时间标注窗=[首 tick, 首 tick+N 秒]');
  }

  // ════════ M. 端到端：换票加载链 ════════
  out('\n[M] 端到端 loadKlineForToken（换票加载链）：渲染前先补拉');
  {
    const c = CASES[0];
    reset(c.addr); setSignals(c);
    inst._experimentId = 'test-exp'; inst.selectedToken = c.addr;
    await inst.loadKlineForToken({ address: c.addr, symbol: c.sym, signalCount: c.sigMs.length });
    // 该链在 stub 环境下只有外部接口缺席的告警（成交/轮次/观察/反作弊/Holder/叙事）
    ok(!errors.some((e) => e.includes('加载 tick 数据失败')) && !errors.some((e) => e.includes('展示窗口 ticks 补拉失败')),
      `M1 换票加载链无异常（接口缺席告警 ${errors.length} 条均非本机制）`);
    ok(inst._tickDataComplete === false && rangeCalls.length === 1 && inst._windowTicks && inst._windowTicks.ticks.length === c.inWin.length,
      'M2 单页基数（1000/<总数）判为不完整 → 恰一次区间补拉 → 落缓存');
    ok(inst.chart && bubblePts(inst.chart) === c.expPts && inst._lastToken.address === c.addr && inst._lastTickData.length === 1000,
      `M3 散点图画出窗口内 ${c.expPts} 个气泡；页面缓存的基数仍是单页 1000 条（窗口切换不重新拉基数）`);

    // 已覆盖的票：零补拉
    const d = CASES[0]; reset(d.addr);
    const born = d.born;
    const early = spread(born, born + 20 * MIN, 300);
    db.set(d.addr, early);
    inst.signals = times(born + 2 * MIN, born + 6 * MIN, 12).map((ms) => sig(d.addr, ms));
    await inst.loadKlineForToken({ address: d.addr, symbol: '早启动票' });
    ok(rangeCalls.length === 0 && inst.chart && bubblePts(inst.chart) > 0, 'M4 窗口在页内的票：零补拉、直接渲染（存量路径不变）');

    // 应用 N 秒窗口 / 重置：走 _renderWindowMode（先保证窗口 ticks 再重绘）
    reset(c.addr); setSignals(c); const tk = token(c);
    inst._lastToken = tk; inst._lastTickData = c.base;
    await inst._prepareWindowTicks(tk, c.base); inst.initBubbleChart(c.base, tk); rangeCalls = [];
    getEl('tick-time-window').value = '86400';
    inst.applyTickWindow();
    await flush();
    const cut = c.born + 86400 * 1000; // 24h 覆盖该票全部 ticks（含窗口后长尾）
    const expDay = c.ticks.filter((t) => Date.parse(t.block_time) <= cut && t.bnb_amount >= 0.005).length;
    ok(inst.tickWindowSec === 86400 && rangeCalls.length === Math.ceil(c.ticks.length / 1000)
      && rangeCalls[0].from === iso(c.born) && rangeCalls[rangeCalls.length - 1].to === iso(cut) && bubblePts(inst.chart) === expDay,
      `M5 「应用」24 小时窗口：跨出页尾 → 先补拉（${c.ticks.length} 条分 ${rangeCalls.length} 页）再重绘，图上 ${expDay} 点`);
    const ptsBeforeReset = bubblePts(inst.chart);
    rangeCalls = [];
    inst.resetTickWindow();
    await flush();
    ok(ptsBeforeReset === expDay && inst.tickWindowSec === null && rangeCalls.length === 0 && bubblePts(inst.chart) === c.expPts,
      `M6 「重置」回默认窗口：24h 窗口图 ${ptsBeforeReset} 点 → 默认窗口图 ${c.expPts} 点；24h 缓存覆盖默认窗口 → 零请求`);

    // 默认窗口缓存盖不住更大的 N 秒窗口 → 「应用」时照常补拉（不拿旧缓存冒充）
    inst._windowTicks = null; rangeCalls = [];
    inst.resetTickWindow(); // 缓存清空后重置：默认窗口重新补拉（缓存=默认窗口 55 条）
    await flush();
    const nDefault = rangeCalls.length;
    getEl('tick-time-window').value = '86400';
    rangeCalls = [];
    inst.applyTickWindow();
    await flush();
    ok(nDefault === 1 && rangeCalls.length === Math.ceil(c.ticks.length / 1000) && bubblePts(inst.chart) === expDay,
      `M7 默认窗口缓存（${c.inWin.length} 条）盖不住 24h 窗口 → 「应用」重新补拉 ${rangeCalls.length} 页（不拿旧缓存冒充）`);
    inst.resetTickWindow();
    await flush();
  }

  // ════════ N. 源码锁：接线点 ════════
  out('\n[N] 源码锁：接线点（去掉任一处即失败）');
  {
    const body = (name) => { const i = src.indexOf(`\n  ${name}(`); if (i < 0) return ''; const j = src.indexOf('\n  }\n', i); return src.slice(i, j + 4); };
    const load = body('async loadKlineForToken');
    const iPrep = load.indexOf('if (!(await this._prepareWindowTicks(token, tickResponse.data))) return;');
    const iRender = load.indexOf('this.initBubbleChart(tickResponse.data, token);');
    const iEmpty = load.indexOf('if (!tickResponse?.success || !tickResponse?.data?.length) {');
    ok(iPrep > iEmpty && iPrep < iRender && load.includes('this._windowTicks = null;') && load.indexOf('this._windowTicks = null;') < iEmpty,
      'N1 loadKlineForToken：换票清窗口缓存 → 无 tick 早退之后、initBubbleChart 之前 await _prepareWindowTicks');
    const apply = body('applyTickWindow'); const resetFn = body('resetTickWindow');
    ok(/this\._setTradeFocus\(false\);[^\n]*\n\s*this\._renderWindowMode\(\);\s*\}$/.test(apply.trimEnd()) && /this\._setTradeFocus\(false\);[^\n]*\n\s*this\._renderWindowMode\(\);\s*\}$/.test(resetFn.trimEnd())
      && !apply.includes('initBubbleChart(') && !resetFn.includes('initBubbleChart('),
      'N2 应用/重置：统一走 _renderWindowMode（不再直接重绘）');
    const rwm = body('async _renderWindowMode');
    ok(rwm.indexOf('await this._prepareWindowTicks(this._lastToken, this._lastTickData)') > 0
      && rwm.indexOf('await this._prepareWindowTicks(this._lastToken, this._lastTickData)') < rwm.indexOf('this._rerenderTickCharts();'),
      'N3 _renderWindowMode：先 _prepareWindowTicks 再重绘');
    const atf = body('async _applyTradeFocus');
    ok(/: await this\._prepareWindowTicks\(token, this\._lastTickData\);\s*\n\s*if \(!ok\) return;/.test(atf) && atf.includes('if (this._tradeFocus) this._clearWindowTicksStatus();'),
      'N4 _applyTradeFocus：关闭聚焦分支同样保证窗口 ticks；进聚焦清窗口状态条');
    const lfr = body('async loadFullTickRange');
    ok(lfr.includes('this._windowTicks = null;') && lfr.includes('this._clearWindowTicksStatus();') && lfr.includes('this._tickDataComplete = true;'),
      'N5 loadFullTickRange：基数换全量后窗口缓存作废、状态条清除');
    const trim = body('_trimTicksByWindow');
    const returns = trim.match(/return \{[^\n]*\};/g) || [];
    ok(returns.length === 4 && returns.every((r) => r.includes('source:')) && trim.includes('tickData = this._windowTicksSource(token, base);'),
      'N6 _trimTicksByWindow：四条返回路径（聚焦/全量有信号/全量无信号/默认）全部带 source（汇率序列数据源不缺项）+ 数据源取 _windowTicksSource');
    const bub = body('initBubbleChart'); const cnd = body('initCandleChart');
    ok(bub.includes('this._buildTradeAnnotations(this._lastTokenTrades, tokenSignals, trimStart, trimEnd, source);')
      && cnd.includes('this._buildTradeAnnotations(this._lastTokenTrades, tokenSignals, trimStart, trimEnd, source);')
      && !src.includes('trimStart, trimEnd, tickData);'),
      'N7 散点图/K 线图的成交标注汇率序列取 source（不再传基数 tickData）');
    ok(bub.indexOf('if (!trimmedTickData.length) {') > 0 && bub.indexOf('if (!trimmedTickData.length) {') < bub.indexOf('this.chart = new Chart(ctx, {')
      && bub.includes('this._showEmptyWindowPlaceholder(token, tickData);'),
      'N8 initBubbleChart：空窗口占位先于建图');
    ok(/const seq = \+\+this\._windowTicksSeq;[\s\S]*?const isCurrent = \(\) => seq === this\._windowTicksSeq && this\.selectedToken === token\.address\s*\n\s*&& !this\._tradeFocus && !this\._fullTickRange;/.test(src)
      && /return isCurrent\(\);\s*\n\s*\}\s*\n\s*\n\s*\/\*\*\s*\n\s*\* 🎯 保证展示窗口有 ticks/.test(src),
      'N9 _prepareWindowTicks：序号+换票+换模式四条件判「仍为最新调用」，返回值=该判定');
    ok(/if \(this\.selectedToken !== token\.address \|\| this\._tradeFocus \|\| this\._fullTickRange\) return;\s*\n\s*const now = this\._displayWindowBounds\(token, tickData\);\s*\n\s*if \(!now \|\| now\.trimStart < win\.trimStart \|\| now\.trimEnd > win\.trimEnd\) return;/.test(src),
      'N10 _ensureWindowTicks：过期响应（换票/进聚焦/全量/展示窗口已不在补拉范围内）不落缓存');
    const tpl = read('src/web/templates/experiment_signals.html');
    const v = Number((/\/static\/js\/experiment_signals\.js\?v=(\d+)/.exec(tpl) || [])[1]);
    ok(tpl.includes('id="window-ticks-status"') && src.includes("getElementById('window-ticks-status')") && v >= 449,
      `N11 模板含 #window-ticks-status、脚本 ?v=${v}（≥449：改 JS 必须 bump 缓存键）`);
    ok(['TICK_WINDOW_MS', 'TICK_WINDOW_WIDE_MS', 'TICK_WINDOW_MIN_TICKS'].every((k) => (src.match(new RegExp(`\\b${k}\\b`, 'g')) || []).length >= 2),
      'N12 窗口口径三常量定义且均被使用（无闲置常量）');
    const fr = body('async _fetchTicksRange');
    const iLoop = fr.indexOf('while (true) {'), iGuard = fr.indexOf('ticks 接口未按时间范围过滤'), iPush = fr.indexOf('all.push(...page);');
    ok(iLoop > 0 && iLoop < iGuard && iGuard < iPush, 'N13 区间补拉的接口形状防线在分页循环内、先于入列（逐页即检，旧进程下不翻全史）');
    ok(/if \(this\._fullTickRange\) return true; \/\/ 全量基数覆盖任何窗口，无需补拉\n\s*(?:\/\/[^\n]*\n\s*)*const seq = \+\+this\._windowTicksSeq;/.test(src),
      'N14 _prepareWindowTicks：全量模式先于序号判定直接放行（返回 true=调用方照常重绘）');
    const MARK = ['_buildSignalAnnotations(tokenSignals, annStart, annEnd)', '_buildNarrativeRoundAnnotations(this._lastNarrativeRounds, annStart, annEnd)',
      '_buildObserveAnnotations(this._lastObserveSignals, annStart, annEnd)', '_buildCheatAnnotations(this._lastCheatDetections, annStart, annEnd)'];
    ok(MARK.every((m) => bub.includes(m) && cnd.includes(m))
      && (bub.includes('_buildTradeAnnotations(this._lastTokenTrades, tokenSignals, trimStart, trimEnd, source);') && cnd.includes('_buildTradeAnnotations(this._lastTokenTrades, tokenSignals, trimStart, trimEnd, source);'))
      && !src.includes('_buildSignalAnnotations(tokenSignals, trimStart, trimEnd)\n') && !/_build(?:NarrativeRound|Observe|Cheat)Annotations\([^)]*, trimStart, trimEnd\);/.test(src),
      'N15 散点图/K 线图：四类时间标注按时间标注窗 annStart/annEnd 过滤；成交标注仍按窗内 ticks 界 trimStart/trimEnd');
    ok(/const annStart = win \? \(win\.annStart != null \? win\.annStart : win\.trimStart\) : null;\s*\n\s*const annEnd = win \? \(win\.annEnd != null \? win\.annEnd : win\.trimEnd\) : null;/.test(src)
      && /if \(annStart != null && annEnd != null && \(signalTime < annStart \|\| signalTime > annEnd\)\) return;/.test(src),
      'N16 Holder 图：时间标注窗取 win.annStart/annEnd（旧形状回落 ticks 界），信号线按它过滤');
    ok(/\.\.\.this\._pinnedXRange\(\),[^\n]*\n\s*\.\.\.this\._suggestedXRange\(annotations\),/.test(bub)
      && cnd.includes('...this._pinnedXRange(), ...this._suggestedXRange(signalAnnotations),')
      && /\.\.\.\(win && win\.pinned \? \{ min: win\.trimStart, max: win\.trimEnd \} : \{\}\),\s*\n\s*\.\.\.this\._suggestedXRange\(annotations\),/.test(src)
      && /_suggestedXRange\(annotations\) \{\s*\n\s*const win = this\._lastWindow;\s*\n\s*if \(!win \|\| win\.pinned \|\| win\.trimStart == null \|\| win\.trimEnd == null\) return \{\};\s*\n\s*let lo = win\.trimStart, hi = win\.trimEnd;\s*\n\s*for \(const a of \(annotations \|\| \[\]\)\) \{\s*\n\s*const x = a && a\.xMin;\s*\n\s*if \(Number\.isFinite\(x\)\) \{ if \(x < lo\) lo = x; if \(x > hi\) hi = x; \}/.test(src),
      'N18 三图 X 轴：钉轴范围之后叠加 _suggestedXRange(本图标注)（非钉轴模式 suggestedMin/Max=窗内 ticks 界 ∪ 标注位置，钉轴/无窗口=空对象）');
    ok(returns.length === 4 && returns.every((r) => /\bannStart\b/.test(r) && /\bannEnd\b/.test(r)) && /const annStart = win \? win\.trimStart : trimStart;\s*\n\s*const annEnd = win \? win\.trimEnd : trimEnd;\s*\n\s*this\._lastWindow = \{ trimStart, trimEnd, annStart, annEnd \};/.test(src),
      'N17 _trimTicksByWindow：四条返回路径全部带 annStart/annEnd；有展示窗口=窗口界、无=窗内 ticks 界');
  }

  // 汇总行落盘后再退出（macOS 管道 stdout 异步，write 后立刻 exit 可能截断）
  process.stdout.write(`\n信号页展示窗口区间补拉单测：${passed} 通过, ${failed} 失败\n`, () => process.exit(failed ? 1 : 0));
})().catch((e) => { process.stderr.write('FATAL ' + String((e && e.stack) || e) + '\n', () => process.exit(1)); });
