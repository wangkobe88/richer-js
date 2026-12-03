// 冒烟：卖信号链路三层展示（SPT1/SG1，2026-11-29 用户裁定「卖出也制定一个 point Type，触发是触发，
// point Type 分类是分类，门控是门控」）——stub 最小 DOM 加载真实 experiment_signals.js，构造卖信号
// 样例调 createSignalCard，断言流水线 / ⓪类型卡 / 🛡卖出过滤门卡关键串在场。零 DB 零网络。
// 夹具=真实后端产物（core/sell-gate-layer.judgeSellGateLayer 的输出，与引擎写入同形）；
// 注册表=真实路由处理函数（strategy-library.routes 的 GET /sell-point-types）的响应。
// T265 续二（2026-11-30）：SG3=第七门「低活跃度断流过滤」+ 中等市值 blockIfUptrend + 按类型覆盖的去抖行（真实主包腿）。
// T265 续三（2026-11-30）：SG4=第八门「活跃度尚在不小亏离场」——**缺省关闭**（续三引擎 A/B 否证；显式写参数才启用，S15 经实验级 policy 启用）。
// T268：SG5=第九门「弱庄形态变热保持」（非弱庄时间腿不参与决策=行状态「—」）；T269：两条判据内豁免（S16，缺省关闭）。
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../src/web/static/js/experiment_signals.js'), 'utf8');

// ── 最小浏览器环境 stub（与 tmp-signals-five-layer-smoke 同款：textContent/innerHTML getter-setter 联动，
// _escapeHtml 靠它做转义）──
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
global.navigator = { clipboard: { writeText: async () => {} } };
global.Chart = function () { return { destroy() {}, update() {}, resize() {}, data: { datasets: [] }, options: {} }; };
global.Chart.register = () => {};
global.Chart.defaults = { plugins: { tooltip: {} }, scales: {} };
let fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
global.fetch = (...a) => fetchImpl(...a);
global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
global.setInterval = () => 0; global.clearInterval = () => {};

global.SellDebounce = require('../src/web/static/js/sell_debounce.js'); // T263：模板先挂的卖腿去抖口径模块（真实浏览器同款）
eval(src); // 尾部 window.experimentSignals = new ExperimentSignals()
const inst = global.experimentSignals;
if (!inst) { console.error('❌ 实例未创建'); process.exit(1); }

let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log('  ✓ ' + label); }
  else { failed++; console.error('  ❌ FAIL: ' + label); }
}
const count = (s, sub) => s.split(sub).length - 1;

(async () => {
  const Legacy = require(path.join(__dirname, '../src/trading-engine/core/factor-sell-filter.js'));
  const SGL = require(path.join(__dirname, '../src/trading-engine/core/sell-gate-layer.js'));
  const SPTR = require(path.join(__dirname, '../src/market-analysis/sell-point-type-router.js'));
  const CFG = Legacy.normalizeFactorSellFilterConfig({ enabled: true }).normalized;

  // ── 注册表：真实路由处理函数的响应（零网络）→ 再经页面自己的 loader 装进实例 ──
  const routeJson = (() => {
    const router = require(path.join(__dirname, '../src/web/routes/strategy-library.routes.js'));
    const layer = router.stack.find((l) => l.route && l.route.path === '/sell-point-types' && l.route.methods.get);
    if (!layer) throw new Error('路由 GET /sell-point-types 未注册');
    let out = null;
    layer.route.stack[0].handle({ query: { include: 'condition' } }, { status() { return this; }, json(x) { out = x; } });
    return out;
  })();
  ok(routeJson && routeJson.success === true && routeJson.data.version === 'SPT2' && routeJson.data.types.length === 5
    && routeJson.data.gates.length === 9 && routeJson.data.types.every((t) => typeof t.note === 'string' && t.note.includes('≈ $'))
    && routeJson.data.lines.ultraCapBnb === 27 && routeJson.data.lines.usdPerBnb === 745
    && routeJson.data.gates[0].id === 'weak_zhuang' && routeJson.data.gates[0].kind === 'pass'
    && routeJson.data.gates[6].id === 'stall_quiet_hold' && routeJson.data.gates[7].id === 'strong_downtrend_hold'
    && routeJson.data.gates[8].id === 'activity_hold' && routeJson.data.gates[8].label === '活跃度尚在不小亏离场',
    'R1 路由 GET /sell-point-types：五档 + 九门注册表（SG6：通过门 weak_zhuang 排链首 + 八过滤门）+ 每档美元备注 + 市值线');

  fetchImpl = async (url) => {
    if (!String(url).includes('/api/strategy-library/sell-point-types')) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => routeJson };
  };
  await inst._loadSellPointTypeRegistry();
  ok(inst._sellPointTypeRegistry && inst._sellPointTypeRegistry.version === 'SPT2'
    && inst._sellPointTypeRegistry.byId.size === 5 && inst._sellPointTypeRegistry.gates.length === 9
    && inst._sellPointTypeRegistryError === '',
    'R2 页面 loader：注册表装进实例（version/byId/gates）');
  ok(/await sellPointTypeRegistryLoaded;/.test(src) && /const sellPointTypeRegistryLoaded = this\._loadSellPointTypeRegistry\(\);/.test(src),
    'R3 loadData 渲染信号前 await 卖出注册表（源码锁）');

  // ── 样例工厂：与引擎写入同形的卖信号 metadata ──
  // T265 续二：第七门缺省关闭（A/B 否证）——验第七门的用例经第四参显式启用（ON）
  const ON = SPTR.resolveSellPointTypePolicyOverride({ '*': { stallQuietHold: { mode: 'filter' } } });
  const md = (factors, leg, cfg = CFG, policyById = null) => {
    const r = SGL.judgeSellGateLayer(cfg, factors, leg, null, policyById);
    return {
      sellPointType: r.pointType, sellGateLayer: r.gateLayer,
      strategyId: (leg && leg.id) || 'sell_3_7', strategyName: '卖出策略 P7',
      price: 1e-8, profitPercent: factors.profitPercent ?? null,
      execution_status: r.blocked ? 'blocked' : 'executed',
      ...(r.blocked ? { execution_reason: `因子卖出过滤拦截（${r.rule}）`, factorSellFilter: r.info } : {}),
    };
  };
  const mkSell = (m, extra = {}) => ({
    id: 'sig-s', action: 'sell', signal_type: 'SELL',
    signal_timestamp: '2026-11-29T08:00:00Z', token_symbol: 'TEST', token_address: '0xabc123',
    executed: m.execution_status === 'executed', execution_status: m.execution_status,
    strategy_name: m.strategyName, price: m.price, metadata: m, ...extra,
  });
  const render = (m, extra) => {
    const card = inst.createSignalCard(mkSell(m, extra));
    return card.innerHTML || '';
  };
  const LEGACY_BOX = ['🛡 famous HOLD 拦截:', '🧠 聪明钱 HOLD 拦截:', '🤖 机器钱包 HOLD 拦截:', '🛡 因子卖出过滤拦截:'];
  const noLegacyBox = (h) => LEGACY_BOX.every((s) => !h.includes(s));
  // 汇总行预期从夹具的真实 rows 推导（过滤门卡只统计 kind!=='pass' 的门；不手抄数字）
  const sumLine = (m) => {
    const fr = (m.sellGateLayer.rows || []).filter((r) => r.kind !== 'pass');
    const act = fr.filter((r) => r.activated).length;
    const hit = fr.filter((r) => r.hit).length;
    const blk = fr.filter((r) => r.blocked).length;
    const ex = fr.filter((r) => r.exempt).length;
    return `过滤门（拒绝型：在场/趋势等不卖）· 共 ${fr.length} 门 · 本信号激活 ${act} · 命中 ${hit}${ex > 0 ? ` · 豁免 ${ex}` : ''} · 拦 ${blk} · 判据取自卖出评估时刻因子表`;
  };
  const sumIs = (m, a, h, b) => m.sellGateLayer.summary.total === 9 && m.sellGateLayer.summary.activated === a // 九门=T268 起（非弱庄时间腿第九门不参与决策）
    && m.sellGateLayer.summary.hit === h && m.sellGateLayer.summary.blocked === b;

  // S1 成交放行（超高市值档；famous 超窗未入场 → 六门全激活全通过；SG2 起超高市值多一道强下跌趋势门〔非下跌止损腿=不命中〕）
  {
    const m = md({ marketCap: 30, profitPercent: 105, currentVsLaunchPct: 60, sinceLastFamousBigBuySec: 200, recentFamousSellBnb: 0 }, null);
    m.tradeResult = { trade: { success: true, inputAmount: 1000, outputAmount: 0.012, unitPrice: 1.2e-8 } };
    const h = render(m);
    ok(m.sellGateLayer.pass === true && m.sellPointType.type === 'ultra_cap' && sumIs(m, 6, 0, 0), 'S1 夹具：超高市值档 · 激活 6 门（第七门缺省关） · 命中 0 · 拦 0');
    ok(h.includes('卖信号链路（三层）') && h.includes('① 卖出触发 · 条件成立') && h.includes('② 判断层 · 超高市值（基本确认金狗）')
      && h.includes('③ 卖出过滤门 · 放行（激活 6 门）') && h.includes('④ 执行 · 已卖出'),
      'S1 成交放行：三层流水线（卖出触发 → 判断层·超高市值 → 卖出过滤门·放行 → 执行·已卖出）');
    ok(h.includes('🛡 卖出过滤门') && h.includes('✅ 放行') && h.includes(sumLine(m))
      && count(h, '✓ 通过') === 6 && !h.includes('🚫 拦') && h.includes('低活跃度断流过滤（价格未跌先不卖）</td>'),
      'S1 门卡：汇总行 + 八行（六行 ✓ 通过——激活且未命中；第七门缺省关、第八门未列=「—」）+ 无拦');
    ok(h.includes('🧭 判断层 · 卖出点位类型') && h.includes('卖出类型判据:')
      && h.includes('break-all">marketCap >= 27</code>')
      && h.includes('famous 在场不卖 ✓') && h.includes('聪明钱在场不卖 ✓') && h.includes('机器回调吸筹不卖 ✓')
      && h.includes('低位回涨（买点）不卖 ✓') && h.includes('泵失衡臂默认拦截 ✓') && h.includes('强下跌趋势（下跌止损信号须够强） ✓')
      && h.includes('低活跃度断流过滤（价格未跌先不卖） ✗') && h.includes('活跃度尚在不小亏离场 ✗')
      && h.includes('>下跌强度线：腿龄 ≥30s ∧ 跌幅 ≥30%</span>'),
      'S1 ⓪类型卡：超高市值档 + 八门 chips（六门激活 ✓ / 第七门缺省关·第八门未列 ✗）+ 下跌强度线标签 30s·30% + 注册表判据全文（BNB 市值）');
    ok(h.includes('title="美元备注（判据本身是 BNB 市值）">≥ 27 BNB ≈ $20.1K</span>'),
      'S1a 类型卡带美元备注 chip（判据用 BNB 市值、备注补美元——用户裁定）');
    ok(h.includes('marketCap = 30.00 >= 27') && noLegacyBox(h) && h.includes('✅ 已执行'),
      'S1 判据因子 chip（值取分类快照）在场；旧拦截明细盒不渲染');
    ok(h.includes('浮盈</span><span class="font-mono font-semibold">105%</span>')
      && h.includes('现价较发行价</span><span class="font-mono font-semibold">60%</span>'),
      'S1b 门行值列：证据串按「 · 」拆成「键 值」紧凑 chip（真实浏览器里整串塞一列会折成多行）');
  }

  // S2 被拦（高市值档，famous 在场）——blocked 行
  {
    const m = md({ marketCap: 20, profitPercent: 105, sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287 }, null);
    const h = render(m);
    ok(m.execution_status === 'blocked' && m.sellGateLayer.pass === false && m.sellGateLayer.primary.code === 'famous_hold'
      && sumIs(m, 6, 1, 1),
      'S2 夹具：被拦行 · 主拦门 famous_hold · 命中 1 · 拦 1');
    ok(h.includes('③ 卖出过滤门 · 拦 famous_hold') && h.includes('🚫 拦 famous_hold')
      && h.includes('④ 执行 · 未卖出') && h.includes('🛡 被 famous_hold 拦截'),
      'S2 被拦：③ 拦 famous_hold + 执行·未卖出 + 块头徽章「被 famous_hold 拦截」');
    ok(count(h, '🚫 拦') === 2 && h.includes(sumLine(m)) && noLegacyBox(h),
      'S2 门卡：famous 行 🚫 拦 + 卡头「🚫 拦 famous_hold」徽章（其余四门照算 ✓）；旧拦截明细盒让位给门卡');
  }

  // S3 命中·未激活（用户裁定：低市值档不被 famous/聪明钱门拦）
  {
    const h = render(md({ marketCap: 7, profitPercent: 10, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, null),
      { executed: true });
    ok(h.includes('② 判断层 · 低市值（尚未脱离地面）') && h.includes('③ 卖出过滤门 · 放行（激活 2 门）')
      && h.includes('break-all">marketCap >= 6</code>'),
      'S3 低市值档：流水线标类型 + 判据 marketCap >= 6 + 激活 2 门（低位回涨 / 泵失衡臂；强下跌趋势门未设线、第七门缺省关、第八门未列）');
    ok(h.includes('低活跃度断流过滤（价格未跌先不卖） ✗') && h.includes('强下跌趋势（下跌止损信号须够强） ✗') && h.includes('活跃度尚在不小亏离场 ✗'),
      'S3a 低市值档 chips：第七门缺省关 ✗ / 强下跌趋势门未设线 ✗ / 第八门未列 ✗（下跌止损 A/B/F 在低市值不过滤；断流止损照常）');
    ok(h.includes('命中·未激活') && h.includes('famous 在场不卖 ✗') && h.includes('聪明钱在场不卖 ✗')
      && h.includes('低位回涨（买点）不卖 ✓') && h.includes('本类型未激活该门') && !h.includes('🚫 拦'),
      'S3 famous 在场证据成立但本档未激活该门 → 命中·未激活（悬浮注明「本类型未激活该门」），照常放行');
    ok(h.includes('>6 ~ 8.1 BNB ≈ $4.5K ~ $6K</span>'), 'S3a 低市值档美元备注 chip');
  }

  // S3b 中等市值档：仅聪明钱在场 → 放行（用户裁定「中等市值只被 famous 临近买入 block」）
  {
    const m = md({ marketCap: 10, profitPercent: -5, sinceLastSmartBigBuySec: 5, recentSmartSellBnb: 0 }, null);
    const h = render(m, { executed: true });
    ok(m.sellPointType.type === 'mid_cap' && m.sellGateLayer.pass === true && h.includes('② 判断层 · 中等市值（小涨幅）')
      && h.includes('③ 卖出过滤门 · 放行（激活 4 门）'),
      'S3b 中等市值档：仅聪明钱在场 → 放行（激活 4 门：famous / 低位回涨 / 泵失衡臂 / 强下跌趋势〔续二补线〕；第八门缺省关）');
    ok(h.includes('famous 在场不卖 ✓') && h.includes('聪明钱在场不卖 ✗') && h.includes('机器回调吸筹不卖 ✗') && h.includes('活跃度尚在不小亏离场 ✗')
      && h.includes('命中·未激活') && h.includes('>8.1 ~ 13.4 BNB ≈ $6K ~ $10K</span>'),
      'S3b 门 chips：famous 激活 / 聪明钱与机器未激活；美元备注 chip');
  }

  // S3c 中等市值档：famous 在场 → 拦
  {
    const m = md({ marketCap: 10, profitPercent: -5, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, null);
    const h = render(m);
    ok(m.sellPointType.type === 'mid_cap' && m.sellGateLayer.pass === false && h.includes('③ 卖出过滤门 · 拦 famous_hold')
      && h.includes('🛡 被 famous_hold 拦截'),
      'S3c 中等市值档：famous 在场 → 拦 famous_hold');
  }

  // S4 豁免行（T246 做市亏损形态失去；高市值档门激活）
  {
    const m4 = md({ marketCap: 20, boughtByPointType: 'market_maker_rhythm_pit', profitPercent: -64.09, idleSecSinceLastSubstantialTick: 90,
      currentVsLaunchPct: 30, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, null);
    const h = render(m4, { executed: true });
    ok(h.includes('② 判断层 · 高市值（已经大涨）') && h.includes('⏭ 豁免') && h.includes('做市亏损形态失去（T246）')
      && h.includes('豁免：做市亏损形态失去（T246）') && h.includes('③ 卖出过滤门 · 放行'),
      'S4 T246 帧：高市值档（门激活）但被做市亏损形态失去豁免 → ⏭ 豁免 + 豁免原因');
    ok(m4.sellGateLayer.summary.exempt === 1 && h.includes('命中 0 · 豁免 1 · 拦 0'),
      'S4b 汇总行单列豁免数（命中 0 · 豁免 1——本帧 famous 在场证据成立但被豁免；「命中」恒指若激活则会拦）');
  }

  // S5 断流腿：T233 触发腿特例留痕
  {
    const stallLeg = { id: 'sell_0_0', conditionText: 'idleSecSinceLastSubstantialTick >= 90 AND currentVsLaunchPct <= 10' };
    const m = md({ marketCap: 7, profitPercent: 20.25, peakProfitPct: 118, currentVsLaunchPct: 5, chg5Pct: 3, idleSecSinceLastSubstantialTick: 93.4 }, stallLeg);
    m.stallClose = { stalledSec: 93, tier: 'almost', effectiveSec: 90 };
    const h = render(m, { executed: true });
    ok(h.includes('T233 断流腿：不受本门管') && h.includes('断流: 93s') && h.includes('触发腿 <code>sell_0_0</code>')
      && h.includes('③ 卖出过滤门 · 放行'),
      'S5 断流腿：低位回涨门行留痕 T233 特例，流水线标触发腿，断流上下文照常');
  }

  // S6 硬出口（引擎级止损合成腿，不过门）
  {
    const h = render({ strategyId: 'stopLossTime', strategyName: '止损(时间)', price: 1e-8, profitPercent: -12, execution_status: 'executed' },
      { executed: true });
    ok(h.includes('🚪 硬出口卖出') && h.includes('触发 · 引擎级时间止损') && h.includes('卖出过滤门 · 不经过') && h.includes('🚪 硬出口')
      && h.includes('④ 执行 · 已卖出'),
      'S6 硬出口：触发 → 卖出过滤门·不经过 → 执行；块头徽章「硬出口」');
    ok(!h.includes('🛡 卖出过滤门') && !h.includes('卖信号链路（三层）') && !h.includes('判断层 · 卖出点位类型'),
      'S6 硬出口不出三层流水线 / 类型卡 / 门卡');
    // 门层留痕在场=确实过了门——留痕优先，不按硬出口展示（合成腿从不过门、恒无留痕；此处为优先级锁）
    const both = render(md({ marketCap: 7 }, { id: 'stopLossTime', name: '时间止损' }), { executed: true });
    ok(both.includes('卖信号链路（三层）') && !both.includes('硬出口卖出') && both.includes('🛡 卖出过滤门'),
      'S6b 门层留痕在场时不按硬出口展示（留痕=确实过了门）');
  }

  // S7 历史行（无 sellGateLayer 的旧拦截行）：原渲染一字不动
  {
    const h = render({ strategyId: 'sell_3_7', strategyName: '卖出策略 P7', price: 1e-8, profitPercent: 105, execution_status: 'blocked',
      execution_reason: '因子卖出过滤拦截（famous_hold）',
      factorSellFilter: { sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.287, smartHoldEnabled: true } });
    ok(h.includes('🛡 famous HOLD 拦截:') && h.includes('📊 决策信息') && h.includes('🛡 已拦截'),
      'S7 历史拦截行：旧拦截明细盒 + 旧徽章照常');
    ok(!h.includes('🛡 卖出过滤门') && !h.includes('卖信号链路（三层）') && !h.includes('判断层 · 卖出点位类型'),
      'S7 历史行不出新卡（无留痕段不冒充）');
  }

  // S8 兜底档（地板市值）与「市值不可得」
  {
    const h = render(md({ marketCap: 5, profitPercent: -20 }, null), { executed: true });
    ok(h.includes('② 判断层 · 地板市值（接近发行价）') && h.includes('兜底档——< 6 BNB ≈ $4.5K 以下（或市值不可得）')
      && h.includes('③ 卖出过滤门 · 放行（激活 2 门）') && h.includes('>< 6 BNB ≈ $4.5K 以下（或市值不可得）</span>'),
      'S8 地板市值兜底档：兜底说明 + 美元备注 chip，激活 2 门（低位回涨 / 泵失衡默认拦）');
    const h0 = render(md({ profitPercent: 30, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, null), { executed: true });
    ok(h0.includes('② 判断层 · 地板市值（接近发行价）') && h0.includes('命中·未激活'),
      'S8b 市值不可得（因子表无 marketCap）→ 落地板兜底档，不受在场门拦');
  }

  // S9 注册表未加载：类型卡显式提示，门卡仍完整（行自带 label/line）
  {
    const saved = inst._sellPointTypeRegistry;
    inst._sellPointTypeRegistry = null;
    inst._sellPointTypeRegistryError = 'HTTP 500';
    let h = '';
    let warn = '';
    const origWarn = console.warn;
    console.warn = (...a) => { warn += a.join(' '); };
    try {
      h = render(md({ marketCap: 7, sinceLastFamousBigBuySec: 5, recentFamousSellBnb: 0 }, null), { executed: true });
    } finally { console.warn = origWarn; }
    ok(h.includes('⚠ 判据表达式不可展示：卖出点位类型注册表未加载（HTTP 500）') && h.includes('🛡 卖出过滤门')
      && h.includes('famous 在场不卖') && h.includes('命中·未激活') && h.includes('>6 ~ 8.1 BNB ≈ $4.5K ~ $6K</span>'),
      'S9 注册表未加载：类型卡显式报因、美元备注取信号留痕自带的 note；门卡靠行自带文案照常渲染');
    inst._sellPointTypeRegistry = saved;
    inst._sellPointTypeRegistryError = '';
    fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
    console.warn = () => {};
    await inst._loadSellPointTypeRegistry();
    console.warn = origWarn;
    ok(inst._sellPointTypeRegistry === null && inst._sellPointTypeRegistryError === 'HTTP 500',
      'S9b loader 失败不抛：落 _sellPointTypeRegistryError');
  }

  // S10 历史行（SPT1 时代的类型留痕）：类型不在当前注册表 → 显式提示；旧兜底行不冒充新版备注
  {
    // S9b 把注册表清空了——本段要验「注册表已加载但类型不在其中」，先经 loader 重新装回
    fetchImpl = async (url) => {
      if (!String(url).includes('/api/strategy-library/sell-point-types')) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => routeJson };
    };
    await inst._loadSellPointTypeRegistry();
    const base = md({ marketCap: 30, sinceLastFamousBigBuySec: 200, recentFamousSellBnb: 0 }, null);
    const oldRow = (st) => render({ ...base, sellPointType: st }, { executed: true });
    const h1 = oldRow({ type: 'big_profit', label: '大幅盈利状态', policy: {}, version: 'SPT1', snapshot: { profitPercent: 105 } });
    ok(h1.includes('大幅盈利状态') && h1.includes('不在当前注册表（SPT2）') && h1.includes('<span class="text-gray-500">SPT1</span>')
      && !h1.includes('$20.1K'),
      'S10 SPT1 旧类型行：类型不在当前注册表 → 显式提示 + 徽章旁标信号分类版 SPT1，不冒充新版美元备注');
    const h2 = oldRow({ type: 'normal', label: '浮亏·贴近或破发', policy: {}, version: 'SPT1', snapshot: {} });
    ok(h2.includes('兜底类型无判据表达式') && !h2.includes('$4.5K'),
      'S10b SPT1 旧兜底行（当时的语义是「浮亏」）：只给通用兜底说明，不套新版「地板市值」备注');
  }

  // S11 SG2（T265 续 2026-11-30 用户裁定「给高市值增加一个『强下跌趋势』的因子门，如果这个门检测到下跌趋势不够，
  //     那么就把这个信号过滤掉。还是维持 信号触发是触发，过滤是过滤的原则」）：高市值档下跌止损腿 15s·15%（不够强）被过滤；40s·22% 放行
  {
    const A = { id: 'sell_2_1', conditionText: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' };
    const mk = (cap, f) => {
      const m = md({ marketCap: cap, profitPercent: 60, currentVsLaunchPct: 200, peakProfitPct: 70, chg5Pct: -3, chg30Pct: -9, ...f }, A);
      m.strategyName = '下跌止损A-趋势确认全清';
      return m;
    };
    const weak = mk(20, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 });
    const h = render(weak);
    ok(weak.execution_status === 'blocked' && weak.sellGateLayer.primary.code === 'strong_downtrend_hold' && sumIs(weak, 6, 1, 1)
      && weak.factorSellFilter && weak.execution_reason === '因子卖出过滤拦截（strong_downtrend_hold）',
      'S11 夹具：高市值档 · 下跌止损A 15s·15% 被强下跌趋势门过滤（八门中激活 6 · 命中 1 · 拦 1 · rule strong_downtrend_hold）');
    ok(h.includes('③ 卖出过滤门 · 拦 strong_downtrend_hold') && h.includes('🚫 拦 strong_downtrend_hold') && h.includes('④ 执行 · 未卖出')
      && h.includes('强度</span><span class="font-mono font-semibold">不够</span>')
      && h.includes('腿龄 ≥30s ∧ 腿内跌幅 ≥20%') && h.includes('>下跌强度线：腿龄 ≥30s ∧ 跌幅 ≥20%</span>'),
      'S11 被过滤：流水线标拦 strong_downtrend_hold + 执行·未卖出 + 门行「强度 不够」+ 线=本类型强度线 + 类型卡强度线标签 30s·20%');
    const strong = mk(20, { fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 22 });
    const h2 = render(strong, { executed: true });
    ok(strong.sellGateLayer.pass === true && sumIs(strong, 6, 0, 0) && h2.includes('③ 卖出过滤门 · 放行（激活 6 门）')
      && h2.includes('强度</span><span class="font-mono font-semibold">够</span>'),
      'S11b 同腿 40s·22%（够强）→ 放行（腿不动，只是过滤判据变了）');
    const mid = mk(10, { fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 });
    const h3 = render(mid, { executed: true });
    ok(mid.sellGateLayer.pass === true && mid.sellGateLayer.summary.activated === 4 && h3.includes('③ 卖出过滤门 · 放行（激活 4 门）')
      && h3.includes('>下跌强度线：腿龄 ≥15s ∧ 跌幅 ≥15%；短线在涨/主动买占优同样过滤</span>'),
      'S11c 中等市值档（T265 续二：线=腿线 15s·15% + blockIfUptrend）：同一 15s·15% 且未在涨的信号照常放行，类型卡强度线标签带「短线在涨/主动买占优同样过滤」');
    // S11d T265 续二：中等市值同一条线但短线在涨 → 被 blockIfUptrend 过滤（「卖出的时候不能是买入/或者短线上涨趋势」）
    const midUp = mk(10, { fallLegSecAfterEntry: 20, fallLegDepthPctAfterEntry: 18, chg5Pct: 2, actBuyBnb: 0.2, actSellBnb: 0.35 });
    const h4 = render(midUp);
    ok(midUp.execution_status === 'blocked' && midUp.sellGateLayer.primary.code === 'strong_downtrend_hold' && sumIs(midUp, 4, 1, 1)
      && h4.includes('③ 卖出过滤门 · 拦 strong_downtrend_hold') && h4.includes('🛡 被 strong_downtrend_hold 拦截')
      && h4.includes('强度</span><span class="font-mono font-semibold">够</span>')
      && h4.includes('短线</span><span class="font-mono font-semibold">上涨</span>')
      && h4.includes('主动买/卖10s</span><span class="font-mono font-semibold">0.2/0.35B</span>')
      && h4.includes('；短线在涨或主动买占优时同样过滤'),
      'S11d ★ 中等市值：强度够（20s·18%）但短线在涨 → 过滤（门行值列「强度=够 · 短线=上涨 · 主动买/卖10s=0.2/0.35B」，线列带 blockIfUptrend 说明）');
    // S11e 低市值：短腿快确认 F（5s·15%，与 A 同深度只缩腿龄）不过滤（未设线）
    const F = { id: 'sell_9_1', conditionText: 'fallLegSec >= 5 AND fallLegDepthPct >= 15' };
    const lowF = md({ marketCap: 7, profitPercent: -6, currentVsLaunchPct: 5, chg5Pct: -2, chg30Pct: -4, fallLegSecAfterEntry: 6, fallLegDepthPctAfterEntry: 16 }, F);
    const h5 = render(lowF, { executed: true });
    ok(lowF.sellGateLayer.pass === true && h5.includes('③ 卖出过滤门 · 放行（激活 2 门）')
      && h5.includes('强度</span><span class="font-mono font-semibold">—</span>') && h5.includes('本类型未设下跌强度线（该门不激活）')
      && h5.includes('触发腿 <code>sell_9_1</code>'),
      'S11e 低市值：下跌止损F 6s·16% 不过滤（门行如实写未设线、强度=—），流水线标触发腿 sell_9_1');
  }

  // S12 T265 续二 第七门「低活跃度断流过滤」（用户裁定「增加一个低活跃度代币断流信号过滤门，如果代币在买入点位之前，
  //     活跃度就很低，那么它的断流在价格基本不降的前提下，就要宽松些……价格如果降低明显，则接受断流卖出」）
  {
    const STALL = { id: 'sell_0_0', conditionText: 'idleSecSinceLastSubstantialTick >= 55' };
    const base = { marketCap: 7, profitPercent: 1.9, currentVsLaunchPct: 3, peakProfitPct: 2.5, chg5Pct: 0, chg30Pct: 0.5,
      idleSecSinceLastSubstantialTick: 55.2, entryActTotalBnb30s: 0.3, drawdownFromHighestSinceLastBuy: -0.6 };
    const mkQ = (f, pol = ON) => { const m = md({ ...base, ...f }, STALL, CFG, pol); m.strategyName = '断流止损-无成交超时55s全清'; return m; };
    const held = mkQ({});
    const h = render(held);
    ok(held.execution_status === 'blocked' && held.sellGateLayer.primary.code === 'stall_quiet_hold' && sumIs(held, 3, 1, 1)
      && held.execution_reason === '因子卖出过滤拦截（stall_quiet_hold）',
      'S12 夹具（显式启用第七门）：买入点位前 30s 成交 0.3B（<0.49）∧ 断流时价格未跌（距买入后峰值 −0.6%）→ 断流信号被第七门过滤（rule stall_quiet_hold）');
    ok(h.includes('③ 卖出过滤门 · 拦 stall_quiet_hold') && h.includes('🚫 拦 stall_quiet_hold') && h.includes('🛡 被 stall_quiet_hold 拦截')
      && h.includes('④ 执行 · 未卖出') && h.includes('触发腿 <code>sell_0_0</code>'),
      'S12 被过滤：流水线标拦 stall_quiet_hold + 执行·未卖出 + 块头徽章「被 stall_quiet_hold 拦截」（触发是触发、过滤是过滤）');
    ok(h.includes('低活跃度断流过滤（价格未跌先不卖）') && h.includes('买点前30s成交</span><span class="font-mono font-semibold">0.3B</span>')
      && h.includes('距买入后峰值</span><span class="font-mono font-semibold">-0.6%</span>')
      && h.includes('买入点位前 30s 成交 ') && h.includes('0.49B ∧ 断流时价格未跌（距买入后峰值回撤 ≤3%）→ 过滤断流信号（价格跌了才放行）'),
      'S12 门行：值列=买点前30s成交 0.3B · 距买入后峰值 -0.6% · 断流 55.2s（紧凑 chip）；线列=判据全文');
    const dropped = mkQ({ drawdownFromHighestSinceLastBuy: -3.5 });
    const h2 = render(dropped, { executed: true });
    ok(dropped.sellGateLayer.pass === true && h2.includes('③ 卖出过滤门 · 放行（激活 3 门）') && h2.includes('④ 执行 · 已卖出')
      && h2.includes('距买入后峰值</span><span class="font-mono font-semibold">-3.5%</span>'),
      'S12b 价格跌了（−3.5%）→ 接受断流卖出（同一断流信号放行，门行照出证据）');
    const lively = mkQ({ entryActTotalBnb30s: 0.8 });
    const h3 = render(lively, { executed: true });
    ok(lively.sellGateLayer.pass === true && h3.includes('买点前30s成交</span><span class="font-mono font-semibold">0.8B</span>'),
      'S12c 买入点位前活跃度不低（0.8B/30s）→ 同一断流信号照常卖出');
    // S12d ★ 缺省（无任何覆盖=第七门关，A/B 否证后的缺省）：同一低活跃未跌的断流信号照常立即卖出；门卡七行仍在、第七门行=「—」、线列如实写未启用
    const dflt = mkQ({}, null);
    const h4 = render(dflt, { executed: true });
    const offRow = dflt.sellGateLayer.rows.find((r) => r.id === 'stall_quiet_hold');
    ok(dflt.sellGateLayer.pass === true && dflt.execution_status === 'executed' && sumIs(dflt, 2, 1, 0) // 命中 1=第七门原始判定照算、拦 0
      && offRow.hit === true && offRow.activated === false && offRow.offBy.join(',') === 'policy_skip' && offRow.line === '本类型未启用低活跃度断流过滤（该门不激活）'
      && h4.includes('③ 卖出过滤门 · 放行（激活 2 门）') && h4.includes('④ 执行 · 已卖出')
      && h4.includes('低活跃度断流过滤（价格未跌先不卖） ✗') && count(h4, '✓ 通过') === 2,
      'S12d ★ 缺省（第七门关；A/B 否证：集合窗 filter −1.24pt / extend −0.78pt，FLAP人生 0x7955…7777 开门后 +0.004 → −0.043 B）：同一断流信号照常卖出；门卡七行在场、第七门行=—（命中·未激活）、线列写未启用', { row: offRow, sum: dflt.sellGateLayer.summary });
  }

  // S13 SG2 时代的历史信号（activation 无第七门键）：类型卡如实标「—」=该信号产生时门层尚无此门，不按「未列=激活」冒充
  {
    const m = md({ marketCap: 30, profitPercent: 105, currentVsLaunchPct: 60, sinceLastFamousBigBuySec: 200, recentFamousSellBnb: 0 }, null);
    // SG2 时代的留痕：无第七、第八门两行，activation 也无这两个键
    const sg2 = { ...m, sellGateLayer: { ...m.sellGateLayer, v: 'SG2', rows: m.sellGateLayer.rows.filter((r) => r.id !== 'stall_quiet_hold' && r.id !== 'activity_hold'),
      activation: Object.fromEntries(Object.entries(m.sellGateLayer.activation).filter(([k]) => k !== 'stallQuietHold' && k !== 'activityHold')) } };
    const h = render(sg2, { executed: true });
    ok(h.includes('低活跃度断流过滤（价格未跌先不卖） —</span>') && h.includes('活跃度尚在不小亏离场 —</span>') && h.includes('title="该信号产生时门层尚无此门"')
      && !h.includes('低活跃度断流过滤（价格未跌先不卖） ✓') && !h.includes('活跃度尚在不小亏离场 ✓') && count(h, '✓ 通过') === 6,
      'S13 ★ SG2 历史信号：第七门 / 第八门 chip 标「—」（该信号产生时门层尚无此门），不冒充激活；门卡仍按留痕行数渲染六行');
    // S13b SG3 时代的历史信号（activation 无第八门键）：第八门 chip 同样标「—」；门卡按留痕渲染七行
    // SG3 时代的留痕=七行（五门 + 第七门 + 强下跌趋势门）：第八门（T265 续三）与第九门（T268）两行都剔掉才是那个时代的形状
    const sg3 = { ...m, sellGateLayer: { ...m.sellGateLayer, v: 'SG3', rows: m.sellGateLayer.rows.filter((r) => r.id !== 'activity_hold' && r.id !== 'weak_zhuang'),
      activation: Object.fromEntries(Object.entries(m.sellGateLayer.activation).filter(([k]) => k !== 'activityHold')) } };
    const h3 = render(sg3, { executed: true });
    ok(h3.includes('活跃度尚在不小亏离场 —</span>') && h3.includes('低活跃度断流过滤（价格未跌先不卖） —</span>') === false
      && !h3.includes('活跃度尚在不小亏离场 ✓') && h3.includes('低活跃度断流过滤（价格未跌先不卖） ✗') && sg3.sellGateLayer.rows.length === 7,
      'S13b SG3 历史信号：第八门 chip 标「—」（不按「未列=激活」冒充）；门卡按留痕渲染七行');
  }

  // S14 T265 续二 按类型覆盖的去抖行：真实主包腿（下跌止损A 带 byType）× 本信号卖出点位类型
  {
    const { PACK_DEFINITION: PACK } = require('./deploy-trading-strategy.cjs');
    fetchImpl = async (url) => {
      if (String(url).includes('/api/strategy-library/sell-point-types')) return { ok: true, status: 200, json: async () => routeJson };
      if (!String(url).startsWith('/api/strategy-library/pack-1')) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'pack-1', name: 'trading-standard-v1', version: 79, definition: PACK } }) };
    };
    // 装载日志静音（只静这一次 await；失败信息照常打印）
    const _log = console.log; const _warn = console.warn; const _err = console.error;
    console.log = () => {}; console.warn = () => {}; console.error = () => {};
    inst.experimentConfig = { strategyId: 'pack-1', strategiesConfig: {}, strategyResolved: { version: 79 } };
    try { await inst._loadStrategyPackLegs(); } finally { console.log = _log; console.warn = _warn; console.error = _err; }
    ok(inst._packLegsMaterialized === true && !inst._packVersionNote, 'S14 夹具：真实主包 v79 十条卖腿已物化（库版=启动版，无改版注记）');
    const mkD = (cap, tr) => {
      const m = md({ marketCap: cap, profitPercent: -5, currentVsLaunchPct: 5, chg5Pct: -2, chg30Pct: -4, fallLegSecAfterEntry: 20, fallLegDepthPctAfterEntry: 18 },
        { id: 'sell_2_1', conditionText: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' });
      m.strategyName = '下跌止损A-趋势确认全清';
      m.sellDebounce = tr;
      return m;
    };
    const midTr = { mode: 'window', debounceMs: 8000, minTicks: 5, maxWaitMs: 60000, waitMs: 8012, ticks: 6, type: 'mid_cap' };
    const hMid = render(mkD(10, midTr), { executed: true });
    const rowMid = (hMid.match(/⏱ 去抖[\s\S]{0,330}/) || [''])[0];
    ok((hMid.match(/⏱ 去抖/g) || []).length === 1
      && hMid.includes('>冻结 8000ms · ≥5 tick · 上限 60s（中等市值覆盖；基础 冻结 2500ms · ≥3 tick · 上限 60s）<')
      && hMid.includes('本信号：确认窗［中等市值］8000ms · 实际冻结 8012ms · 证据 6 / ≥5 tick · 到期重评仍成立'),
      'S14 ★ 按类型覆盖的去抖行：中等市值信号 → 腿配置=该类型实际生效窗（8000ms·≥5tick·60s）+ 基础窗并陈；本信号留痕标出类型', rowMid);
    const lowTr = { mode: 'window', debounceMs: 1000, minTicks: 1, maxWaitMs: 60000, waitMs: 1102, ticks: 2, type: 'low_cap' }; // T270：主包 v82 起等待上限 60s
    const hLow = render(mkD(7, lowTr), { executed: true });
    ok(hLow.includes('>冻结 1000ms · ≥1 tick · 上限 60s（低市值覆盖；基础 冻结 2500ms · ≥3 tick · 上限 60s）<')
      && hLow.includes('本信号：确认窗［低市值］1000ms · 实际冻结 1102ms · 证据 2 / ≥1 tick · 到期重评仍成立'),
      'S14b 低市值信号 → 快窗 1000ms·≥1tick·上限 60s（T265 续二快窗 + T270 等待上限 3s → 60s）');
    const hHigh = render(mkD(20, { mode: 'window', debounceMs: 2500, minTicks: 3, maxWaitMs: 60000, waitMs: 2512, ticks: 4 }), { executed: true });
    ok(hHigh.includes('>冻结 2500ms · ≥3 tick · 上限 60s<') && !hHigh.includes('覆盖；基础')
      && hHigh.includes('本信号：确认窗 2500ms · 实际冻结 2512ms · 证据 4 / ≥3 tick · 到期重评仍成立'),
      'S14c 高市值信号（无覆盖条目）→ 腿配置=基础三键、留痕不带类型标记');
    const fLeg = { id: 'sell_9_1', conditionText: 'fallLegSec >= 5 AND fallLegDepthPct >= 15' };
    const mF = md({ marketCap: 5, profitPercent: -8, currentVsLaunchPct: -2, chg5Pct: -3, chg30Pct: -5, fallLegSecAfterEntry: 6, fallLegDepthPctAfterEntry: 16 }, fLeg);
    mF.strategyName = '下跌止损F-短腿快跌全清';
    mF.sellDebounce = { mode: 'window', debounceMs: 1000, minTicks: 1, maxWaitMs: 60000, waitMs: 1300, ticks: 1 }; // T270：零证据不再强制（主包 v82）
    const hF = render(mF, { executed: true });
    ok(hF.includes('>冻结 1000ms · ≥1 tick · 上限 60s<') && hF.includes('本信号：确认窗 1000ms · 实际冻结 1300ms · 证据 1 / ≥1 tick · 到期重评仍成立')
      && hF.includes('触发腿 <code>sell_9_1</code>'),
      'S14d 地板市值 · 下跌止损F（短腿快确认 5s·15%）：腿位置 id sell_9_1 + 快窗留痕（上限 60s）');
  }

  // S15 T265 续三 第八门「活跃度尚在不小亏离场」（用户裁定「『中等市值卖早了』，如果活跃度失去了，我认为卖了也对，但是
  //     活跃度尚在则不应该接受小亏离场」）：中等市值下跌止损腿 ∧ 近 30s 成交 ≥0.49B ∧ 浮盈在 (−10%, 0) → 过滤。
  //     缺省关闭（续三引擎 A/B 否证：只开中等市值 −0.14pt〔0 好 / 4 差〕、全类型 −0.43pt〔9 / 35〕）——S15a~d 经实验级 policy 显式启用，S15e 验缺省
  {
    const A = { id: 'sell_2_1', conditionText: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' };
    const base = { marketCap: 10, profitPercent: -5, currentVsLaunchPct: 60, peakProfitPct: 12, chg5Pct: -1, chg30Pct: -6, fallLegSecAfterEntry: 20, fallLegDepthPctAfterEntry: 20, actTotalBnb30s: 1.14 };
    const ON8 = SPTR.resolveSellPointTypePolicyOverride({ mid_cap: { activityHold: {} } }); // 显式只启用中等市值
    const mk8 = (f, leg = A) => { const m = md({ ...base, ...f }, leg, CFG, ON8); m.strategyName = '下跌止损A-趋势确认全清'; return m; };
    const held = mk8({});
    const h = render(held);
    ok(held.execution_status === 'blocked' && held.sellGateLayer.primary.code === 'activity_hold' && sumIs(held, 5, 1, 1)
      && held.execution_reason === '因子卖出过滤拦截（activity_hold）',
      'S15 夹具：中等市值 · 下跌止损A · 小亏 −5% · 近 30s 成交 1.14B（活跃度尚在）→ 被第八门过滤（激活 5 · 命中 1 · 拦 1 · rule activity_hold）');
    ok(h.includes('③ 卖出过滤门 · 拦 activity_hold') && h.includes('🚫 拦 activity_hold') && h.includes('🛡 被 activity_hold 拦截')
      && h.includes('④ 执行 · 未卖出') && h.includes('触发腿 <code>sell_2_1</code>') && h.includes('🚫 拦 activity_hold'),
      'S15 被过滤：流水线标拦 activity_hold + 执行·未卖出 + 块头徽章「被 activity_hold 拦截」（触发是触发、过滤是过滤）');
    ok(h.includes('活跃度尚在不小亏离场') && h.includes('近30s成交</span><span class="font-mono font-semibold">1.14B</span>')
      && h.includes('活跃度</span><span class="font-mono font-semibold">尚在</span>')
      && h.includes('活跃度尚在（近 30s 成交 ≥0.49B）且小亏（浮盈在 -10%~0）→ 不接受下跌止损离场；活跃度失去或亏损超过 -10% 才放行')
      && h.includes('活跃度尚在不小亏离场 ✓'),
      'S15 门行：值列=近30s成交 1.14B · 活跃度 尚在 · 浮盈 -5%（紧凑 chip）；线列=判据全文；类型卡第八门 chip ✓');
    const lost = mk8({ actTotalBnb30s: 0.2 });
    const h2 = render(lost, { executed: true });
    ok(lost.sellGateLayer.pass === true && lost.execution_status === 'executed' && sumIs(lost, 5, 0, 0)
      && h2.includes('③ 卖出过滤门 · 放行（激活 5 门）') && h2.includes('④ 执行 · 已卖出')
      && h2.includes('活跃度</span><span class="font-mono font-semibold">失去</span>'),
      'S15b ★ 活跃度失去（0.2B/30s）→ 卖了也对：同一小亏下跌止损信号照常放行（门行如实写「失去」）');
    const deep = mk8({ profitPercent: -11 });
    ok(deep.sellGateLayer.pass === true && deep.sellGateLayer.rows.find((r) => r.id === 'activity_hold').hit === false,
      'S15c 亏得更多（−11%，超出小亏带）→ 放行（不拿小亏线一直扛）');
    const low = mk8({ marketCap: 7 });
    const h3 = render(low, { executed: true });
    const lowRow = low.sellGateLayer.rows.find((r) => r.id === 'activity_hold');
    ok(low.sellGateLayer.pass === true && low.sellGateLayer.summary.activated === 2 && h3.includes('③ 卖出过滤门 · 放行（激活 2 门）')
      && lowRow.hit === true && lowRow.activated === false && h3.includes('活跃度尚在不小亏离场 ✗')
      && h3.includes('本类型未启用「活跃度尚在不小亏离场」（该门不激活）'),
      'S15d 低市值同帧（命中·未激活）：显式只启用中等市值——原始判定照算只展示，照常放行', { row: lowRow });
    // S15e ★ 缺省（无任何覆盖=第八门关；续三 A/B 否证后的缺省）：同一「小亏 ∧ 活跃度尚在」帧照常卖出；门卡八行在场、第八门行=命中·未激活
    const dflt = md({ ...base }, A); dflt.strategyName = '下跌止损A-趋势确认全清';
    const h5 = render(dflt, { executed: true });
    const dRow = dflt.sellGateLayer.rows.find((r) => r.id === 'activity_hold');
    ok(dflt.sellGateLayer.pass === true && dflt.execution_status === 'executed' && sumIs(dflt, 4, 1, 0) // 命中 1=第八门原始判定照算、拦 0
      && dRow.hit === true && dRow.activated === false && dRow.offBy.join(',') === 'policy_skip'
      && h5.includes('③ 卖出过滤门 · 放行（激活 4 门）') && h5.includes('④ 执行 · 已卖出')
      && h5.includes('活跃度尚在不小亏离场 ✗') && h5.includes('本类型未启用「活跃度尚在不小亏离场」（该门不激活）') && count(h5, '🚫 拦') === 0,
      'S15e ★ 缺省（第八门关；续三 A/B 否证：只开中等市值 −0.14pt〔变好 0 / 变差 4〕、全类型 −0.43pt〔9 / 35〕）：同一帧照常卖出；门卡八行在场、第八门行=命中·未激活、线列写未启用', { row: dRow });
  }

  // S16 T269 两条判据内豁免（2026-11-30 用户逐票复盘：「这种作弊倾向的直线砸盘，不要被强下跌趋势门过滤」「这种快速拉升点位，要卖一张卡」）
  //     两条都**缺省关闭**（2026-11-30 用户看完引擎 A/B〔冲高落袋腿豁免 +0.31pt、直线砸盘豁免 −0.48pt〕后裁定「都不开」）——
  //     经实验级 policy 显式启用后才出豁免行
  {
    const SPK = { id: 'sell_6_5', conditionText: 'chg5Pct >= 30 AND profitPercent >= 20' };
    const BL = { id: 'sell_3_1', conditionText: 'fallLegSec >= 0 AND fallLegDepthPct >= 25' };
    // Gigacz 现场帧：高市值、浮盈 +92.9%、chg5 +35%，famous 42s 前大买——缺省被 famous_hold 拦
    const gigacz = { marketCap: 20, profitPercent: 92.9, currentVsLaunchPct: 150, peakProfitPct: 95, chg5Pct: 35, chg30Pct: 40,
      sinceLastFamousBigBuySec: 42, recentFamousSellBnb: 0.1 };
    const onSpike = md({ ...gigacz }, SPK, CFG, SPTR.resolveSellPointTypePolicyOverride({ '*': { spikeExempt: 'active' } }));
    const m0 = onSpike; m0.strategyName = '尖刺上涨-冲高落袋1卡';
    const h = render(m0, { executed: true });
    ok(!onSpike.blocked && h.includes('⏭ 豁免') && h.includes('冲高落袋 1 卡腿（T269）') && h.includes('豁免：冲高落袋 1 卡腿（T269）')
      && h.includes('famous 在场不卖') && !h.includes('🚫 拦 famous_hold') && h.includes('③ 卖出过滤门 · 放行') && h.includes('触发腿 <code>sell_6_5</code>'),
      'S16 ★ 冲高落袋腿豁免（显式启用）：famous 在场行=⏭ 豁免「冲高落袋 1 卡腿（T269）」，信号放行，流水线标触发腿 sell_6_5');
    const offSpike = md({ ...gigacz }, SPK); // 注册表缺省（无覆盖）
    offSpike.strategyName = '尖刺上涨-冲高落袋1卡';
    const h0 = render(offSpike);
    ok(offSpike.execution_status === 'blocked' && h0.includes('🚫 拦 famous_hold') && !h0.includes('豁免：冲高落袋 1 卡腿（T269）') && offSpike.sellGateLayer.rows.every((r) => r.exempt === null),
      'S16b ★ 缺省（未启用）：同一帧照旧被 famous_hold 拦，门行无豁免码（用户裁定「都不开」后的缺省表现；豁免码图例照常列出全部码）');
    // 牛牛 现场帧：中等市值、下跌腿龄 3s、腿内跌幅 27.3%（全部在腿内一个 3 秒窗口里砸出）
    const L = SPTR.STRONG_DOWNTREND_LINES;
    const niuniu = { marketCap: 10, profitPercent: 16.6, currentVsLaunchPct: 60, peakProfitPct: 61.5, chg5Pct: -30, chg30Pct: -20,
      actBuyBnb: 0, actSellBnb: 1.3, fallLegSecAfterEntry: 3, fallLegDepthPctAfterEntry: 27.3, fallLegMaxDrop3sPct: 27.3 };
    const dumpPol = SPTR.resolveSellPointTypePolicyOverride({ mid_cap: { strongDowntrend: { ...L.mid_cap, dumpDropPct: 25 } } });
    const onDump = md({ ...niuniu }, BL, CFG, dumpPol);
    onDump.strategyName = '下跌止损B-短腿深跌全清';
    const h2 = render(onDump, { executed: true });
    ok(!onDump.blocked && h2.includes('⏭ 豁免') && h2.includes('直线砸盘腿（T269）') && h2.includes('豁免：直线砸盘腿（T269）')
      && h2.includes('腿内3秒最大跌幅</span><span class="font-mono font-semibold">27.3%</span>')
      && h2.includes('直线砸盘（腿内任意 3 秒跌幅 ≥25%）不过滤') && !h2.includes('🚫 拦 strong_downtrend_hold')
      && h2.includes('>下跌强度线：腿龄 ≥15s ∧ 跌幅 ≥15%；短线在涨/主动买占优同样过滤；直线砸盘（腿内任意 3 秒跌幅 ≥25%）不过滤</span>'),
      'S16c ★ 直线砸盘腿豁免（显式启用）：强下跌趋势行=⏭ 豁免「直线砸盘腿（T269）」，值列带「腿内3秒最大跌幅 27.3%」chip、线列带豁免说明，⓪ 类型卡强度线标签带豁免后缀，信号放行');
    const hOff = render(md({ ...niuniu }, BL));
    ok(hOff.includes('>下跌强度线：腿龄 ≥15s ∧ 跌幅 ≥15%；短线在涨/主动买占优同样过滤</span>'),
      'S16e 缺省（未启用）：⓪ 类型卡强度线标签不带直线砸盘后缀');
    const offDump = md({ ...niuniu }, BL);
    offDump.strategyName = '下跌止损B-短腿深跌全清';
    const h3 = render(offDump);
    ok(offDump.execution_status === 'blocked' && h3.includes('🚫 拦 strong_downtrend_hold') && !h3.includes('豁免：直线砸盘腿（T269）') && !h3.includes('腿内3秒最大跌幅')
      && offDump.sellGateLayer.rows.every((r) => r.exempt === null),
      'S16d 缺省（未启用）：同一帧照旧被强下跌趋势门拦，门行无豁免码、无「腿内3秒最大跌幅」chip');
  }

  // S17 T270 下跌止损「不卖在买入 / 超短期上涨上」（2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777：「下跌止损……在 debounce
  //     的时候，价格已经开始回升了。给下跌止损带上一些限制吧，至少不要卖在『买入』点位/价格超短期上涨上」）——
  //     第六门过滤臂 blockIfBuyTick（最近一笔 tick 是买入）+ 强度线可缺（低 / 地板市值可只开过滤臂）；**缺省关闭**（注册表
  //     五档未写 blockIfBuyTick、低 / 地板未列 strongDowntrend）——经实验级 policy 显式启用后才拦
  {
    const BL = { id: 'sell_3_1', conditionText: 'fallLegSec >= 0 AND fallLegDepthPct >= 25' };
    // 案源帧（零证据强制 fire 的陈旧快照，取实验 4fba02a1 卖信号 94910868 留痕原值）：低市值 6.57、浮盈 +9.19%、
    // 下跌腿 17s·16.02%、最近一笔=卖出、chg5 −16.02%、10s 主动买 0 / 卖 0.5261
    const scene = { marketCap: 6.5676, profitPercent: 9.1939, currentVsLaunchPct: 51.97, peakProfitPct: 30.0165, chg5Pct: -16.02, chg30Pct: 22.83,
      actBuyBnb: 0, actSellBnb: 0.5261, anchorTickIsBuy: 0, fallLegSecAfterEntry: 17, fallLegDepthPctAfterEntry: 16.02 };
    // 深跌 + 最新一笔是小买入帧：chg5 仍 −9.5、10s 买 0.3 < 卖 0.53——「短线在涨 / 主动买占优」都不成立，只有「最近一笔=买入」成立
    const smallBuy = { ...scene, fallLegDepthPctAfterEntry: 27.3, chg5Pct: -9.5, actBuyBnb: 0.3, actSellBnb: 0.53, anchorTickIsBuy: 1 };
    const dflt = md({ ...smallBuy }, BL); dflt.strategyName = '下跌止损B-短腿深跌全清';
    const h0 = render(dflt, { executed: true });
    ok(dflt.sellGateLayer.pass === true && dflt.execution_status === 'executed' && sumIs(dflt, 2, 0, 0)
      && h0.includes('③ 卖出过滤门 · 放行（激活 2 门）') && h0.includes('④ 执行 · 已卖出')
      && !h0.includes('下跌强度线：') && !h0.includes('下跌止损过滤') && !h0.includes('最近一笔</span>')
      && h0.includes('本类型未设下跌强度线（该门不激活）'),
      'S17 ★ 缺省（未启用；T270 机制缺省关闭）：低市值下跌止损信号卖在最新一笔买入上——照常放行卖出（事故现场的缺省表现；⓪ 类型卡无强度线 / 过滤臂标签，第六门行=—）');
    const P_ALL = SPTR.resolveSellPointTypePolicyOverride({ '*': { strongDowntrend: { blockIfUptrend: true, blockIfBuyTick: true } } });
    const on = md({ ...smallBuy }, BL, CFG, P_ALL); on.strategyName = '下跌止损B-短腿深跌全清';
    const h = render(on);
    const row = on.sellGateLayer.rows.find((r) => r.id === 'strong_downtrend_hold');
    ok(on.sellGateLayer.pass === false && on.execution_status === 'blocked' && row.blocked === true && row.activated === true && sumIs(on, 3, 1, 1)
      && h.includes('🚫 拦 strong_downtrend_hold') && h.includes('③ 卖出过滤门 · 拦 strong_downtrend_hold')
      && h.includes('最近一笔</span><span class="font-mono font-semibold">买入</span>')
      && h.includes('短线</span><span class="font-mono font-semibold">未涨</span>')
      && h.includes('主动买/卖10s</span><span class="font-mono font-semibold">0.3/0.53B</span>')
      && h.includes('本类型未设强度线（不按强度过滤）；短线在涨或主动买占优时过滤；最近一笔是买入时过滤')
      && h.includes('强下跌趋势（下跌止损信号须够强） ✓'),
      'S17b ★ 显式启用（实验级覆盖两臂）：卖在买入点位上被拦——强下跌趋势行 🚫 拦、值列带「最近一笔=买入」「短线=未涨」「主动买/卖10s」chip、线列写「未设强度线…最近一笔是买入时过滤」、类型卡门 chip 强下跌趋势 ✓', { row });
    ok(h.includes('>下跌止损过滤（未设强度线）；短线在涨/主动买占优同样过滤；最近一笔是买入同样过滤</span>')
      && !h.includes('下跌强度线：'),
      'S17c ⓪ 类型卡标签：只开过滤臂的类型打「下跌止损过滤（未设强度线）；短线在涨/主动买占优同样过滤；最近一笔是买入同样过滤」（不出强度线标签）');
    // 案源陈旧快照帧：显式启用后仍放行——门看到的是「最近一笔=卖出、短线未涨」，拦不住零证据强制 fire（那一半由确认窗上限承担）
    const blind = md({ ...scene }, { id: 'sell_2_1', conditionText: 'fallLegSec >= 15 AND fallLegDepthPct >= 15' }, CFG, P_ALL);
    const hb = render(blind, { executed: true });
    ok(blind.sellGateLayer.pass === true && hb.includes('④ 执行 · 已卖出')
      && hb.includes('最近一笔</span><span class="font-mono font-semibold">卖出</span>')
      && hb.includes('短线</span><span class="font-mono font-semibold">未涨</span>'),
      'S17d ★ 边界如实：案源陈旧快照帧（最近一笔=卖出、chg5 −16%）显式启用后仍卖出——门拦不住零证据强制 fire（值列如实写「最近一笔=卖出」）');
    // 只开买入臂
    const onBuy = md({ ...smallBuy }, BL, CFG, SPTR.resolveSellPointTypePolicyOverride({ '*': { strongDowntrend: { blockIfBuyTick: true } } }));
    const hb2 = render(onBuy);
    ok(onBuy.sellGateLayer.pass === false && hb2.includes('>下跌止损过滤（未设强度线）；最近一笔是买入同样过滤</span>')
      && hb2.includes('本类型未设强度线（不按强度过滤）；最近一笔是买入时过滤') && !hb2.includes('短线</span>'),
      'S17e 只开「最近一笔是买入」臂：标签 / 线列只带买入臂说明，值列不出短线 chip');
  }

  console.log(`\n${failed === 0 ? '✅' : '❌'} 卖信号链路三层展示冒烟：${passed} 通过 / ${failed} 失败`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('冒烟执行异常', e); process.exit(2); });
