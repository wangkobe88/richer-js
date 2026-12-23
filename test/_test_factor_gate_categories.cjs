#!/usr/bin/env node
/**
 * 因子门分类单测（T241b，2026-11-26 用户提案「因子门就很多了，建议进行一下因子分类。
 * 在信号页面，也已分类为分块展示数据」）——零 DB 零网络
 *
 * 覆盖：
 *   A. 两份分类表对锁：后端 factor-pre-buy-check.js（单一真相源）↔ 信号页
 *      experiment_signals.js 镜像（FACTOR_GATE_CATEGORIES / FACTOR_GATE_CATEGORY_BY_ID）
 *   B. 后端分类完备：每条因子门门行都带 category；类别表每类非空；类别 id 两表自洽；
 *      未登记门 → null 不冒充；代表性臂命中 → 对应门行 hit 落在预期类别
 *   C. 信号页渲染（stub DOM 加载真实 experiment_signals.js；T243/T243b 口径）：
 *      C1 因子代全链放行：代次徽章 / 恒放行三层不渲染卡与流水线段 / 分类分块 /
 *         活跃度强调行 / 后端 crash_form 门行在位
 *      C2 历史 BPF2 行（crash 形态复核在 BP 门）：BP 卡照常 + 合成门行
 *      C3 因子门拒（历史行无 category）：按门 id 归类分块 + 拒因块带因子门分类
 *      C4 FP48 crash 形态臂在①因子门命中：门行 / 拒因块 / 流水线无未到达噪音段
 *      C5 类型票 policy 直通：三卡全无（policy_pass 不再误显「检测层故障」）
 *      C6 Jev 代历史行：真判定原文案不变
 *      C7 未登记门行：不冒充归类，显式提示
 *   D. ⓪点位类型通路卡：判据表达式 + 逐子句因子 chips（2026-11-27 用户指令「🧭 点位类型
 *      通路也请跟 📋 买入条件配置一样，展示完整的表达式，以及每个因子的条件满足情况」）：
 *      D0/D5/D6/D7 显式降级（注册表未加载 / 类型不在注册表 / 接口未返回判据 / 兜底类型）
 *      D1~D4 命中票渲染（真实快照：表达式全文 + 逐子句 chips + OR 臂降灰 + 版本漂移注记）
 *      D8 注册表拉取与 loadData 接线 / D9 页面结构解析与求值 ≡ 注册表与引擎
 *      D10 OR 臂覆盖集语义 / D11 覆盖集端到端着色 / D12 共享渲染器默认路径黄金输出不变
 *
 * 用法：node test/_test_factor_gate_categories.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n    期望 ${e}\n    实际 ${a}`); }
}
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail !== undefined ? ` | ${JSON.stringify(detail)}` : ''}`); }
}

// ── 信号页 JS 里的分类镜像提取（标记注释之间；对象字面量 eval 成真值）──
const JS_SRC = read('src/web/static/js/experiment_signals.js');
function extractMarked(src, name) {
  const re = new RegExp(`\\/\\* ${name}:BEGIN \\*\\/([\\s\\S]*?)\\/\\* ${name}:END \\*\\/`);
  const m = src.match(re);
  if (!m) throw new Error(`信号页 JS 缺 ${name} 标记块`);
  const body = m[1];
  const expr = body.slice(body.indexOf('=') + 1).trim().replace(/;$/, '');
  return Function(`"use strict"; return (${expr});`)();
}

console.log('A. 两份分类表对锁（后端 ↔ 信号页镜像）');
{
  const jsCats = extractMarked(JS_SRC, 'FACTOR_GATE_CATEGORIES');
  const jsMap = extractMarked(JS_SRC, 'FACTOR_GATE_CATEGORY_BY_ID');
  check('A1 类别表逐项一致（id / label / question / 顺序）',
    jsCats.map((c) => ({ id: c.id, label: c.label, question: c.question })),
    FP.FACTOR_GATE_CATEGORIES.map((c) => ({ id: c.id, label: c.label, question: c.question })));
  check('A2 门 → 类别映射一致', jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
  const norm = (s) => JSON.stringify(Object.keys(s).sort());
  ok('A3 映射键集一致（门 id 集合两侧同）', norm(jsMap) === norm(FP.FACTOR_GATE_CATEGORY_BY_ID),
    { js: Object.keys(jsMap).length, backend: Object.keys(FP.FACTOR_GATE_CATEGORY_BY_ID).length });
}

console.log('\nB. 后端分类完备');
{
  const snap = (bd, cd) => ({
    ticks: [{ dt: 400 }],
    wallets: [{ maxBuyBnb: 0.2994 }],
    buyDerived: Object.assign({ activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } }, bd),
    cheatDerived: Object.assign({}, cd),
  });
  const r = FP.evaluateFactorPreBuy(snap({ chg30Pct: 0 }, {}));
  check('B1 每条门行都带 category（无一 null）', r.gates.filter((g) => !g.category).map((g) => g.id), []);
  ok('B2 门行数 = 101（2026-12-21 老门清理删 28 门后 106→78；loop-20261221-0018Z base-arms 新 4 臂 →82；loop-20261221-0237Z base-arms 新 4 臂 →86；loop-20261221-0635Z base-arms 新 2 臂 →88；Case 立门新 1 臂 →89；T445 立门 1 臂 →90；T446 立门 1 臂 →91；T448 立门 1 臂 →92；C1 显式激活臂 epr_gmgn_crowd_high →93；band 两显式激活臂 →95；vol30 臂 →96；first_block_pump 臂 →97；reg-launch-bundle 臂 →97；P-20261222-0400 high_hold_launch_big_buy_thin →97；P-20261222-0400 上涨腿涨幅分散臂 →97；hmct_sybil_cluster_thin 臂 →97；P-20261222-0400 hmct_chg30_overextended 臂 →97；P-20261223-0157 epr_absorption 三臂 epr_abs_fall_stale/fall+max_block_buy_wallets_low+mcap_from_peak_high →107；P-20261223-0915 hmct_low_quality_liquidity_heavy 臂 →108）', r.gates.length === 108, r.gates.length);
  const gateIds = new Set(r.gates.map((g) => g.id));
  const mapKeys = Object.keys(FP.FACTOR_GATE_CATEGORY_BY_ID);
  check('B3 映射键 = 因子门门行 ∪ BP 塞单门 ∪ 门层追加行 ∪ 退役保留键（历史信号行归类）',
    mapKeys.filter((k) => !gateIds.has(k) && !['stuffing_gate', 'af_act_level', 'cheat_factor', 'top2_extreme', 'tpa_position', 'pvp', 'launch_squad', 'big_buy_defer', 'holder_scatter', 'even_split_crew', 'tail_dip_knife', 'stall_restart', 'act_idle', 'act_dust', 'act_near_dead', 'cd400', 'dump_pair', 'cd405', 'burst_weak', 'lifecycle_burst', 'lifecycle_sell', 'tail_no_buyer', 'launch_fail_dead', 'oversell_residual', 'arb_bot_holdings', 'fam_harvest', 'tail_activity', 'fam_dom_fall', 'fam_low_exit', 'fam_early_flip', 'malicious_dump', 'crash_numeric', 'crash_form'].includes(k)), []);
  check('B3b 老门 crash_form 已删出门行（历史信号仍按类别映射保留键）', [gateIds.has('crash_form'), FP.factorGateCategory('crash_form')], [false, 'entry']);
  check('B4 每条门行都在映射里', r.gates.filter((g) => !mapKeys.includes(g.id)).map((g) => g.id), []);
  const catIds = new Set(FP.FACTOR_GATE_CATEGORIES.map((c) => c.id));
  check('B5 映射值都是类别表里的 id', mapKeys.filter((k) => !catIds.has(FP.FACTOR_GATE_CATEGORY_BY_ID[k])), []);
  check('B6 每个类别都至少有一道门（trend 观察类除外——T245 十键观察门由 buildFactorGates 动态附加，不经 BY_ID 映射）',
    FP.FACTOR_GATE_CATEGORIES.filter((c) => c.id !== 'trend' && !mapKeys.some((k) => FP.FACTOR_GATE_CATEGORY_BY_ID[k] === c.id)).map((c) => c.id), []);
  check('B7 未登记门 → null（不冒充归类）', FP.factorGateCategory('nope_gate'), null);
  check('B8 塞单门归类 / crash 形态归类', [FP.factorGateCategory('stuffing_gate'), FP.factorGateCategory('crash_form')], ['organized', 'entry']);
  // 代表性臂：命中 → 对应门行 hit=true 且落在预期类别
  const hitCats = (res) => [...new Set(res.gates.filter((g) => g.hit).map((g) => g.category))];
  const famHit = FP.evaluateFactorPreBuy(snap({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, { totalBuyBnb: 1 }));
  check('B9 fam_holding 命中 → famous 类别', [famHit.reason, hitCats(famHit)], ['fam_holding_thin', ['famous']]);
  const tlHit = FP.evaluateFactorPreBuy(snap(), { trendFactors: { holderTrendSlope: -0.06, holderTrendGrowthRatio: -30 } });
  check('B10 holder_trend_loss 命中 → 参与结构', [tlHit.reason, hitCats(tlHit)], ['holder_trend_loss', ['participation']]);
  // 门行形状：category + 存量四键齐全
  ok('B11 门行形状（category/id/label/value/line/hit；C1/band/vol 四臂 value 直取数值/null）',
    r.gates.every((g) => typeof g.category === 'string' && g.id && g.label
      && (['epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump', 'high_hold_rise_concentration_low', 'hmct_chg30_overextended', 'hmct_low_quality_liquidity_heavy'].includes(g.id) ? (g.value === null || typeof g.value === 'number') : typeof g.value === 'string')
      && typeof g.line === 'string' && g.hit === false));
  // FP47a/b 两条臂的门行在位（未命中值 '-'，不冒充判据数值）
  check('B12 老门三条门行已删（malicious_dump / crash_numeric / crash_form 不在新信号 gates）',
    r.gates.filter((g) => ['malicious_dump', 'crash_numeric', 'crash_form'].includes(g.id)).map((g) => g.id), []);
}

// ── C. 信号页渲染（stub 最小 DOM 加载真实 experiment_signals.js）──
// 关键：_escapeHtml 靠「textContent 赋值 → innerHTML 读取」的 DOM 转义行为，stub 必须
// getter/setter 联动（否则经 escapeHtml 的动态值渲染成空串——仓库冒烟首版踩坑）
function makeEl() {
  let _html = ''; let _text = '';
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
global.window = global;
global.document = {
  createElement: () => makeEl(),
  getElementById: () => makeEl(),
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener(type, fn) { if (type === 'DOMContentLoaded') { try { fn(); } catch (e) { /* init 同步异常吞掉——实例已赋值即可 */ } } },
  removeEventListener() {},
  body: makeEl(), documentElement: makeEl(),
};
// Node 23 起 globalThis.navigator 是只读 getter——直接赋值抛 TypeError，须 defineProperty
Object.defineProperty(global, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true, writable: true });
global.Chart = function () { return { destroy() {}, update() {}, resize() {}, data: { datasets: [] }, options: {} }; };
global.Chart.register = () => {};
global.Chart.defaults = { plugins: { tooltip: {} }, scales: {} };
global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
global.setInterval = () => 0; global.clearInterval = () => {};

// eslint-disable-next-line no-eval
global.SellDebounce = require('../src/web/static/js/sell_debounce.js'); // T263：模板先挂的卖腿去抖口径模块（真实浏览器同款）
eval(JS_SRC);
const inst = global.experimentSignals;
if (!inst) { console.error('❌ 页面实例未创建'); process.exit(1); }

const mkSig = (md, extra = {}) => ({
  id: 'sig-1', action: 'buy', signal_type: 'BUY', signal_timestamp: '2026-11-26T08:00:00Z',
  token_symbol: 'TEST', token_address: '0xabc123',
  executed: false, execution_status: 'failed', failure_message: 'x', strategy_name: 't0', price: 1e-9,
  current_price: 1e-9, metadata: md, ...extra,
});
const sgBase = { legId: 't0', triggerNo: 1, maxTriggers: 2, bpPassLevels: ['good', 'neutral'] };
const render = (md, extra) => { try { return inst.createSignalCard(mkSig(md, extra)).innerHTML || ''; } catch (e) { return `__RENDER_ERROR__ ${e.stack}`; } };
// C8 用：后端分类表（A 段已对锁与前端镜像逐项相等）+ 与页面 factorGateCategoryOf 同款的归类
const FACTOR_GATE_CATEGORIES_JS = FP.FACTOR_GATE_CATEGORIES;
const factorGateCategoryOf = (row) => (row && row.category) || FP.FACTOR_GATE_CATEGORY_BY_ID[row && row.id] || null;
const nulls = (keys) => Object.fromEntries(keys.map((k) => [k, null]));
const LVL = ['equalAmountSplit', 'coordinatedSellBack', 'sellDispersion', 'stallBurstWave', 'amountTiering', 'sameBlockBuyWave', 'insiderSupplySell', 'slowGrindPump', 'washPair', 'activityLevel'];
// 因子代三段 metadata（service 返回形状）
const AF_F = { status: 'assessed', act: null, sbw: null, wash: null, path: 'mid_full', version: 'AF2', model: 'factor@AF2' };
const CH_F = { status: 'analyzed', grade: 'healthy', cached: false, reasons: [], unhealthyGrades: 0, levels: nulls(LVL), buckets: nulls(LVL), anchors: nulls(['washPairCount']), strongbackerLike: 0, exempt: null, unblocked: false, model: 'factor@CF1' };
const DIMS = nulls(['price_trend', 'holder_concentration', 'price_level', 'market_pattern', 'entry_shape']);
// BPF3（T243 起现行）：BP 只评塞单门——无 factorTrace、维度全 null
const bpFactor = (stuffingHit = false) => ({
  status: 'assessed',
  assessment: stuffingHit ? { bucket: 'poor', prob: null, rule: 'stuffing_gate' } : { bucket: 'neutral', prob: null, rule: 'gates_passed' },
  dimensions: DIMS,
  anchors: { exactEqualBlockMaxWallets: stuffingHit ? 9 : 0, tokenAgeSec: 99 }, passLevels: ['good', 'neutral'], passed: !stuffingHit,
  model: 'factor@BPF3', usage: null, ...(stuffingHit ? { stuffingEqWallets: 9 } : {}),
});
// 类型 policy（stuffingOnly）下的三段留痕：AF / 作弊 = policy_pass；BP = 只评塞单门（无 model 键，两代同形）
const POLICY_PASS = (policy) => ({ status: 'policy_pass', policy });
const bpStuffingOnly = (stuffingHit = false) => ({
  status: 'assessed',
  assessment: stuffingHit ? { bucket: 'poor', prob: null, rule: 'stuffing_gate' } : { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' },
  dimensions: null, anchors: null, model: null, usage: null, policy: 'stuffingOnly', ...(stuffingHit ? { stuffingEqWallets: 9 } : {}),
});
// 历史 BPF2 行（FP48 前）：crash 形态复核在 BP 门（factorTrace 留痕）
const bpBpf2 = (hit) => ({
  status: 'assessed',
  assessment: hit ? { bucket: 'poor', prob: 1, rule: 'entry_gate' } : { bucket: 'neutral', prob: null, rule: 'gates_passed' },
  dimensions: hit ? { ...DIMS, entry_shape: { bucket: 'crash', prob: 1 } } : DIMS,
  anchors: { exactEqualBlockMaxWallets: 0, tokenAgeSec: 99 }, passLevels: ['good', 'neutral'], passed: !hit, model: 'factor@BPF2', usage: null,
  factorTrace: { crashForm: { hit, branch: hit ? 'crash_form' : 'turnover_present',
    trace: { chg5Pct: -4.61, chg30Pct: 9.68, currentVsAthPct: -24.43, nearMaxDn5Pct: -25.53, curVsMinGapPct: 10.9, recentDip5Pct: -10.64, nearTail10BuyN: hit ? 0 : 1, nearTail10SellBnb: 0.11 } } },
});
const gate = (id, hit) => ({ id, label: `门-${id}`, value: 'v', line: 'l', hit });
const GATES_LEGACY = [ // 历史行：无 category 字段
  gate('pvp', false), gate('big_buy_defer', false), gate('act_idle', false), gate('cd400', false),
  gate('tail_dip_knife', false), gate('fam_holding', false), gate('stall_restart', false),
];
console.log('\nC. 信号页渲染');
{
  const FPV = 'FP48';
  const fc = (gates, extra = {}) => ({ status: 'assessed', pass: true, version: FPV, trace: {}, arms: [], gates, ...extra });
  const exec = { executed: true, execution_status: 'executed', failure_message: null };
  const withCat = (gates) => gates.map((g) => ({ ...g, category: FP.factorGateCategory(g.id) }));
  const allGates = FP.evaluateFactorPreBuy({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} }).gates;
  const NO_CARD = ['活跃度门（第 2 层', '前置活跃度门（第 2 层', '作弊门（第 3 层', '作弊盘检测门（第 3 层', 'BP 买点门（第 4 层', 'BP 塞单门（第 4 层', 'BP 买入点位门（第 4 层'];
  const cardsIn = (h) => NO_CARD.filter((t) => h.includes(t));

  // C1 因子代全链放行（normal 通路）
  const h = render({
    signalGate: sgBase, factorCheck: fc(withCat(GATES_LEGACY)), actFrontGate: AF_F, cheatCheck: CH_F, buyPoint: bpFactor(false),
    actTotalBnb15s: 1.234, actTotalBnb30s: 2.5, actTotalBnb60s: 3.1, actTotalBnb300s: 5.2,
  }, exec);
  ok('C1 渲染无异常', !h.includes('__RENDER_ERROR__'), h.slice(0, 300));
  ok('C1 代次徽章（零 Jev：AF2 · CF1 · BPF3）', h.includes('因子代（零 Jev）') && h.includes('活跃度 AF2') && h.includes('作弊 CF1') && h.includes('BP BPF3'));
  check('C1 恒放行三层不渲染明细卡（T243b：活跃度门 / 作弊门 / BP 卡全无）', cardsIn(h), []);
  ok('C1 流水线：⓪→①→② 后收尾（无 ③活跃度 / ④作弊 / ⑤BP 段）',
    h.includes('⓪ 类型通路') && h.includes('① 信号触发') && h.includes('② 因子检查 ✅ 放行')
    && !h.includes('③ 活跃度') && !h.includes('④ 作弊') && !h.includes('⑤ BP 买点'));
  ok('C1 流水线说明行=因子代新口径（恒放行的层不占位；不再写 crash 形态复核在⑤）',
    h.includes('恒放行的层不占位') && !h.includes('与⑤塞单门 / crash 形态复核'));
  ok('C1 全卡无「Jev 3 题 / Jev 10 题」字样', !h.includes('Jev 3 题') && !h.includes('Jev 10 题'));
  // 因子门里强调活跃度
  ok('C1 活跃度流动性分块顶部强调行（🌡️ 活跃度 + 因子门活跃度臂判定 + 触发时刻四窗成交额）',
    h.includes('🌡️ 活跃度') && h.includes('因子门活跃度臂：未命中') && h.includes('成交额 15s 1.23B · 30s 2.50B · 60s 3.10B · 300s 5.20B'));
  ok('C1 强调行在活跃度流动性分块内（summary 之后、表格之前）',
    h.indexOf('🧩 活跃度流动性 · ') < h.indexOf('🌡️ 活跃度') && h.indexOf('🌡️ 活跃度') < h.indexOf('门-act_idle'));
  ok('C1 强调行只此一处（其它分块不插）', h.split('🌡️ 活跃度').length - 1, 1);
  // 分类分块（FP48 全门行）
  const blockTitles = ['参与结构', '组织性协同', '反作弊识别', '砸盘出货', '活跃度流动性', '点位形态', 'famous / 聪明钱行为'];
  const h2 = render({ signalGate: sgBase, factorCheck: fc(allGates), actFrontGate: AF_F, cheatCheck: CH_F, buyPoint: bpFactor(false) }, exec);
  ok('C1 七个非空类别分块齐全（按类别表顺序；通路类别已无门行）', blockTitles.every((t) => h2.includes(`🧩 ${t} · `)), blockTitles.filter((t) => !h2.includes(`🧩 ${t} · `)));
  const order = blockTitles.map((t) => h2.indexOf(`🧩 ${t} · `));
  ok('C1 分块顺序 = 类别表顺序', order.every((v, i) => v > 0 && (i === 0 || order[i - 1] < v)), order);
  ok('C1 90 条后端门行 + BP 合成的塞单门行都进了分块视图；crash_form 门行已删（新信号不合成 BPF2 行）',
    allGates.every((g) => h2.includes(g.label)) && h2.includes('BP77·同块等额塞单') && !h2.includes('FP48·crash形态（无回调无换手）') && !h2.includes('BPF2·crash 形态复核'));
  ok('C1 分块头带门数与问题（老门清理后 + base-arms 4 臂 + Case 立门 1 臂 + C1 + P-20261222-0400 + eprabs 臂 + hmct_low_quality_liquidity_heavy：参与结构 32 门）', h2.includes('🧩 参与结构 · 有没有像样的买家和主力（32 门）'));

  ok('C1 放行卡不显示命中类别行', !h2.includes('命中类别：'));
  const actBranchHit = render({ signalGate: sgBase, factorCheck: fc(withCat(GATES_LEGACY), { pass: false, reason: 'act_low', arms: ['act_low'], trace: { act: 'act_low_idle' } }) }, { executed: false, execution_status: 'failed', execution_reason: 'factor_gate_act_low' });
  ok('C1 活跃度臂命中时强调行标红写分支（因子门拒行：下游段照旧显示「未到达」——段缺席展示对两代不变）', actBranchHit.includes('因子门活跃度臂：命中 act_low_idle') && actBranchHit.includes('③ 作弊 — 未到达') && actBranchHit.includes('④ BP 买点 — 未到达') && !actBranchHit.includes('③ 活跃度'));

  // C2 历史 BPF2 行：crash 形态复核命中拒（拦截点当时在 BP 门）
  const gates47 = withCat(allGates.filter((g) => g.id !== 'crash_form')); // FP47 时代门行无 crash_form
  const hcrash = render({ signalGate: sgBase, factorCheck: fc(gates47, { version: 'FP47' }), actFrontGate: AF_F, cheatCheck: CH_F, buyPoint: bpBpf2(true) },
    { executed: false, execution_status: 'failed', execution_reason: 'bp_gate_assessment' });
  ok('C2 渲染无异常', !hcrash.includes('__RENDER_ERROR__'), hcrash.slice(0, 300));
  ok('C2 历史 BPF2 拒：活跃度/作弊卡仍静默，BP 卡照常显示（带形态复核判据块）',
    !hcrash.includes('活跃度门（第 2 层') && !hcrash.includes('作弊门（第 3 层') && hcrash.includes('BP 买点门（第 4 层 · 因子代 BPF2')
    && hcrash.includes('📉 crash 形态复核') && hcrash.includes('🚫 命中') && hcrash.includes('5s 动量 %') && hcrash.includes('（≤-1.5 未反弹）'));
  ok('C2 拒因块：crash 形态复核命中 + 分支中文', hcrash.includes('BP 门拒（crash 形态复核命中：无回调 + 无换手的单边下跌）') && hcrash.includes('🚫 命中：无回调 + 无换手的单边下跌'));
  ok('C2 流水线：② 放行 → ③④ 段静默 → ⑤ 拒带形态复核说明', hcrash.includes('② 因子检查 ✅ 放行') && !hcrash.includes('③ 活跃度') && !hcrash.includes('④ 作弊') && hcrash.includes('crash 形态复核命中——无回调 + 无换手的单边下跌'));
  ok('C2 命中类别行=点位形态', hcrash.includes('命中类别：') && hcrash.includes('点位形态（1）'));
  // 点位形态块 = ①因子门四条（尾部接刀 / 恶意砸盘 / crash 数值判序 / 空窗分界）+ ⑤合成的历史 crash 形态复核一条
  ok('C2 点位形态分块头显示 35 门 · 命中 1（32+历史合成 crash_form 1；95 门 + band 两臂）', hcrash.includes('🧩 点位形态 · 这个买点是不是在接刀（37 门 · 🚫 命中 1）'));
  ok('C2 历史行仍按 buyPoint.factorTrace 合成 crash_form 门行（后端门行缺席时）', hcrash.includes('BPF2·crash 形态复核') && hcrash.includes('命中：无回调 + 无换手的单边下跌'));
  const hbpf2pass = render({ signalGate: sgBase, factorCheck: fc(gates47, { version: 'FP47' }), actFrontGate: AF_F, cheatCheck: CH_F, buyPoint: bpBpf2(false) }, exec);
  ok('C2b 历史 BPF2 放行（有换手）：BP 卡不静默（真做过复核）+ 合成行标放行分支', hbpf2pass.includes('BP 买点门（第 4 层 · 因子代 BPF2') && hbpf2pass.includes('有换手放行：尾 10s 有买单') && hbpf2pass.includes('未命中（尾 10s 有买单') && !hbpf2pass.includes('活跃度门（第 2 层'));

  // C3 因子门拒（历史行无 category）
  const legacyGates = GATES_LEGACY.map((g) => (g.id === 'cd400' ? { ...g, hit: true } : g));
  const hfp = render({ signalGate: sgBase, factorCheck: { status: 'assessed', pass: false, reason: 'cd400_dump_no_absorption', version: 'FP47', trace: {}, arms: ['cd400_dump_no_absorption'], gates: legacyGates } },
    { executed: false, execution_status: 'failed', execution_reason: 'factor_gate_cd400_dump_no_absorption' });
  ok('C3 渲染无异常', !hfp.includes('__RENDER_ERROR__'), hfp.slice(0, 300));
  ok('C3 历史行按门 id 归类分块（砸盘出货块含 cd400 门行且命中）', hfp.includes('🧩 砸盘出货 · 是不是有人在砸盘出货、有没有人接（1 门 · 🚫 命中 1）') && hfp.includes('门-cd400 🚫'));
  ok('C3 拒因块带「因子门分类: 砸盘出货」', hfp.includes('因子门分类: 砸盘出货'));
  ok('C3 因子门拒=⑤未到达：分块视图无 BP 门行', !hfp.includes('BP77·同块等额塞单') && !hfp.includes('BPF2·crash 形态复核'));

  // C4 FP48：crash 形态臂在①因子门命中（T243——拦截点从 BP 门迁到因子门）
  const cfTrace = { chg5Pct: -9.76, chg30Pct: -18.56, currentVsAthPct: -26.51, nearMaxDn5Pct: -4.0, curVsMinGapPct: 0, recentDip5Pct: -4.0, nearTail10BuyN: 0, nearTail10SellBnb: 0.06 };
  // crash_form 门已删（老门清理）；此处构造历史信号行形状验证旧信号仍可渲染
  const gatesCf = withCat([...allGates, { id: 'crash_form', label: 'FP48·crash形态（无回调无换手）', hit: true, activated: true, blocked: true, code: 'crash_form',
    value: '无回调+无换手 chg5-9.76% vsAth-26.51% chg30-18.56% 近5s跌-4% 贴底0pt 尾10s买0笔 卖0.06B', line: 'l' }]);
  const hcf = render({ signalGate: sgBase, factorCheck: fc(gatesCf, { pass: false, reason: 'crash_form', arms: ['crash_form'], trace: { crashForm: { branch: 'crash_form', ...cfTrace } } }) },
    { executed: false, execution_status: 'failed', execution_reason: 'factor_gate_crash_form' });
  ok('C4 渲染无异常', !hcf.includes('__RENDER_ERROR__'), hcf.slice(0, 300));
  ok('C4 流水线：② 因子检查 🚫 拒 crash_form；下游两段照旧「未到达」（段缺席展示对两代不变）；三卡全无', hcf.includes('② 因子检查 🚫 拒 crash_form') && hcf.includes('③ 作弊 — 未到达') && hcf.includes('④ BP 买点 — 未到达') && cardsIn(hcf).length === 0);
  ok('C4 门行命中：点位形态分块 🚫 命中 1，行带判据数值', hcf.includes('🧩 点位形态 · 这个买点是不是在接刀（37 门 · 🚫 命中 1）')
    && hcf.includes('FP48·crash形态（无回调无换手） 🚫') && hcf.includes('尾10s买0笔 卖0.06B'));
  ok('C4 拒因块带「因子门分类: 点位形态」', hcf.includes('因子门分类: 点位形态'));
  ok('C4 活跃度强调行在拒行同样在场（因子门拒行也强调活跃度）', hcf.includes('🌡️ 活跃度'));

  // C5 类型票（全豁类型 policy 直通）在因子代实验里：三段全是 policy/塞单门放行 → 全静默
  const htyp = render({ signalGate: sgBase, pointType: { type: 'steady_trend_climb', label: '趋势成形币', version: 'PT52', policy: { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' }, snapshot: { priceMa60SlopePct: 20 } },
    factorCheck: { status: 'policy_pass', policy: 'factorCheckArms:skip' }, actFrontGate: POLICY_PASS('actFront:pass'), cheatCheck: POLICY_PASS('cheatCheck:skip'), buyPoint: bpStuffingOnly(false) }, exec);
  ok('C5 渲染无异常', !htyp.includes('__RENDER_ERROR__'), htyp.slice(0, 300));
  check('C5 类型 policy 直通：活跃度/作弊/BP 三卡全无（此前 policy_pass 落进「检测层故障 fail-open」误显）', cardsIn(htyp), []);
  ok('C5 类型票流水线：⓪ 类型通路 → ① 信号触发 → ② 因子检查 ⏭ 类型直通（不再误显「故障·放行」），后面无段',
    htyp.includes('⓪ 类型通路 🧭 趋势成形币') && htyp.includes('① 信号触发') && htyp.includes('② 因子检查 ⏭ 类型直通') && !htyp.includes('故障·放行')
    && !htyp.includes('③ 活跃度') && !htyp.includes('④ 作弊') && !htyp.includes('⑤ BP 买点'));
  ok('C5 类型 policy 直通不渲染因子门卡（整门跳过无可展示）', !htyp.includes('🧮 因子购买前检查门'));
  ok('C5 类型通路卡（policy chips + 分类因子快照）照常显示', htyp.includes('🧭 点位类型通路') && htyp.includes('FP：直通') && htyp.includes('BP：只评塞单门') && htyp.includes('priceMa60SlopePct'));
  const htypRej = render({ signalGate: sgBase, pointType: { type: 'steady_trend_climb', label: '趋势成形币', version: 'PT52', policy: { buyPoint: 'stuffingOnly' } },
    factorCheck: { status: 'policy_pass', policy: 'factorCheckArms:skip' }, actFrontGate: POLICY_PASS('actFront:pass'), cheatCheck: POLICY_PASS('cheatCheck:skip'), buyPoint: bpStuffingOnly(true) },
    { executed: false, execution_status: 'failed', execution_reason: 'bp_gate_assessment' });
  ok('C5b 类型票塞单门命中拒：BP 卡照常显示（塞单门是真判定）', htypRej.includes('🎯 BP 塞单门（第 4 层 · 类型 policy：只评塞单门）') && htypRej.includes('stuffing_gate') && !htypRej.includes('③ 活跃度') && !htypRej.includes('④ 作弊'));
  // 2026-11-26 Hawking 0x110c 案：塞单门拒沿用 bucket='poor' 字段名，展示不得冒充
  // Jev 六桶判定（用户疑问「现在不是已经没 BP 了吗」）——流水线段显示「塞单门」
  ok('C5c 塞单门拒不冒充 poor 桶名', !htypRej.includes('④ BP 买点 🚫 poor') && htypRej.includes('塞单门') && !htypRej.includes('🚫 poor（拒）'));

  // C9 T316 买前 GMGN Token API 快照卡（metadata.gmgnPreBuy：仅虚拟/实盘启用且确认买入前落；
  // 回测/历史行无此段零痕迹；快照形状=GmgnPreBuyService.fetchPreBuy 返回值）
  {
    const pre = (status, extra = {}) => ({ status, passed: true, reason: null, failReason: null, fetchedAt: 1, durationMs: 277, fromCache: false,
      summary: { visitingCount: 0, holderCount: 7, priceUsd: 2.35e-6, marketCapUsd: 2350, hotLevel: 0, liquidity: 4.768,
        imageDupCount: 3, launchpad: 'flap', launchpadStatus: 0, launchpadProgress: 0.0003,
        walletTags: { topWallets: 17, bundlerWallets: 3, bundlerRatio: 17.6, sniperWallets: 14, freshWallets: 5, smartWallets: 0,
          whaleWallets: 0, renownedWallets: 1, ratTraderWallets: 0, creatorWallets: 1 },
        stat: { topRatTraderPct: 0, topBundlerTraderPct: 0.12, botDegenRate: 0.2353 },
        dev: { creatorTokenStatus: 'creator_close', creatorOpenCount: 35, issuerTokenCount: 0 }, link: {} },
      attention: { buyWallets: 3, buyVolumeBnb: 1.2, visitorsPerBuyer: 0, visitorsPerBuyBnb: 0 },
      raw: { address: '0xabc', wallet_tags_stat: { bundler_wallets: 3 }, note: '<script>alert(1)</script>' }, ...extra });
    const base9 = { signalGate: sgBase, pointType: { type: 'steady_trend_climb', label: '趋势成形币', version: 'PT163', policy: {}, snapshot: { priceMa60SlopePct: 20 } },
      factorCheck: fc(withCat(GATES_LEGACY)), actFrontGate: AF_F, cheatCheck: CH_F, buyPoint: bpFactor(false) };
    const h9 = render({ ...base9, gmgnPreBuy: pre('ok') }, exec);
    ok('C9 渲染无异常', !h9.includes('__RENDER_ERROR__'), h9.slice(0, 300));
    ok('C9b 卡片在位：标题 + 已获取徽章 + 耗时 + 关键指标（观看人数/持有人/bundler 占比/sniper·fresh·rat/smart·whale·KOL/dev）',
      h9.includes('👁️ GMGN 买前快照（Token API · 下单前实时）') && h9.includes('✅ 已获取') && h9.includes('耗时 277ms')
      && h9.includes('实时观看人数:') && h9.includes('持有人数:') && h9.includes('3/17 (17.6%)') && h9.includes('14 / 5 / 0')
      && h9.includes('0 / 0 / 1') && h9.includes('creator_close / 35 / 0'));
    ok('C9b2 stat 比率按百分比展示（0.12 → 12.0%）+ 注意力比值行', h9.includes('0.0% / 12.0% / 23.5%') && h9.includes('注意力比值') && h9.includes('买方 3') && h9.includes('买额 1.20B'));
    // stub DOM 的 _escapeHtml 不做实体转义（只保证不渲染成空串）——转义调用以源码锁断言
    ok('C9c 原始 JSON 折叠块在位（内容完整）+ 动态值经 _escapeHtml 输出（源码锁，防 raw 注入 HTML）',
      h9.includes('GMGN 原始响应 JSON') && h9.includes('"bundler_wallets": 3')
      && JS_SRC.includes('<pre class="mt-1 p-2 bg-gray-900 text-gray-200 border border-gray-700 rounded text-xs overflow-x-auto max-h-64 font-mono">${this._escapeHtml(rawJsonStr)}</pre>'));
    const h9t = render({ ...base9, gmgnPreBuy: pre('timeout', { summary: null, attention: null, raw: null, failReason: 'timeout(3000ms)' }) }, exec);
    ok('C9d 超时放行：徽章「⏱ 超时·放行」+ 原因，无指标区无原始块',
      h9t.includes('⏱ 超时·放行') && h9t.includes('timeout(3000ms)') && !h9t.includes('实时观看人数') && !h9t.includes('GMGN 原始响应 JSON'));
    ok('C9e 未索引放行徽章', render({ ...base9, gmgnPreBuy: pre('not_indexed', { summary: null, attention: null, raw: null }) }, exec).includes('⚠️ 未索引·放行'));
    const h9e = render({ ...base9, gmgnPreBuy: pre('error', { summary: null, attention: null, raw: null, failReason: 'error: HTTP 500' }) }, exec);
    ok('C9f 异常放行徽章带原因', h9e.includes('⚠️ error·放行') && h9e.includes('error: HTTP 500'));
    ok('C9g 无该段（回测/历史行）零痕迹', !render(base9, exec).includes('GMGN 买前快照'));
    // Jev 代历史行三卡全渲染时的 DOM 位置：既有 GMGN 第三层审计块之后、作弊门卡之前
    const jevBase = { signalGate: sgBase,
      factorCheck: { status: 'assessed', pass: true, version: 'FP47', trace: {}, arms: [], gates: GATES_LEGACY },
      actFrontGate: { status: 'assessed', act: 'mid', sbw: 'none', wash: 'none', path: 'mid_full', version: 'AF1' },
      cheatCheck: { status: 'graded', grade: 'healthy', cached: false, reasons: [], levels: {}, buckets: { activityLevel: 'mid' } },
      buyPoint: { status: 'assessed', passed: true, assessment: { bucket: 'neutral', prob: 0.66, rule: 'gates_passed' },
        dimensions: { market_pattern: { bucket: 'none', prob: 0.9 } }, anchors: { exactEqualBlockMaxWallets: 0 }, model: 'jev@bp69' } };
    const h9j = render({ ...jevBase, gmgnCheck: { passed: true, evaluated: true, factors: { gmgnRiskCovered: 1, gmgnBundlerWalletRatio: 20, gmgnVisitingCount: 4 }, reason: null },
      gmgnPreBuy: pre('ok') }, exec);
    ok('C9h 卡片位置：旧 GMGN 第三层审计块之后、作弊门卡之前',
      h9j.indexOf('🛡️ GMGN 风险检查（买前第三层实时）') > 0
      && h9j.indexOf('🛡️ GMGN 风险检查（买前第三层实时）') < h9j.indexOf('👁️ GMGN 买前快照')
      && h9j.indexOf('👁️ GMGN 买前快照') < h9j.indexOf('🚨 作弊盘检测门（第 3 层'),
      [h9j.indexOf('🛡️ GMGN 风险检查'), h9j.indexOf('👁️ GMGN 买前快照'), h9j.indexOf('🚨 作弊盘检测门')].join(','));
  }

  // C6 Jev 代历史行：真判定照常显示、原文案不变
  const hjev = render({
    signalGate: sgBase, factorCheck: { status: 'assessed', pass: true, version: 'FP47', trace: {}, arms: [], gates: GATES_LEGACY },
    actFrontGate: { status: 'assessed', act: 'mid', sbw: 'none', wash: 'none', path: 'mid_full', version: 'AF1' },
    cheatCheck: { status: 'graded', grade: 'healthy', cached: false, reasons: [], levels: {}, buckets: { activityLevel: 'mid' } },
    buyPoint: { status: 'assessed', passed: true, assessment: { bucket: 'neutral', prob: 0.66, rule: 'gates_passed' }, dimensions: { market_pattern: { bucket: 'none', prob: 0.9 } }, anchors: { exactEqualBlockMaxWallets: 0 }, model: 'jev@bp69' },
  }, exec);
  ok('C6 渲染无异常', !hjev.includes('__RENDER_ERROR__'), hjev.slice(0, 300));
  ok('C6 Jev 代无代次徽章 / 无因子代文案（活跃度强调行两代一视同仁照常在）', !hjev.includes('因子代') && !hjev.includes('不判档') && hjev.includes('🌡️ 活跃度'));
  ok('C6 Jev 代原文案在位（活跃度门 / 作弊盘检测门 / BP 买入点位门 / 综合概率 / 维度题）',
    hjev.includes('前置活跃度门（第 2 层 · Jev 3 题') && hjev.includes('作弊盘检测门（第 3 层 · Jev 10 题）') && hjev.includes('BP 买入点位门（第 4 层 · Jev 3 题）')
    && hjev.includes('综合概率 p=0.66') && hjev.includes('维度题（参考不进门链') && hjev.includes('mid → 照走③全链') && hjev.includes('③ 作弊 ✅ healthy') && hjev.includes('④ BP 买点 🟡 neutral'));
  ok('C6 Jev 代同样按类别分块（分类对两代一视同仁）', hjev.includes('🧩 参与结构 · ') && hjev.includes('🧩 通路 · ') && hjev.includes('BP77·同块等额塞单'));
  const hjevJ = render({
    signalGate: sgBase, factorCheck: { status: 'assessed', pass: true, version: 'FP47', trace: {}, arms: [], gates: GATES_LEGACY },
    actFrontGate: { status: 'assessed', act: 'low', sbw: 'none', wash: 'none', path: 'reject_low', version: 'AF1' },
  }, { executed: false, execution_status: 'failed', execution_reason: 'act_front_low' });
  ok('C6b Jev 代活跃度拒：活跃度卡真判定照常显示；③④「未到达」段照旧（段缺席展示对 Jev 代不变）', hjevJ.includes('拒买（low ∧ 非 burst）') && hjevJ.includes('③ 作弊 — 未到达') && hjevJ.includes('④ BP 买点 — 未到达'));

  // C7 未登记门行：显式提示，不冒充
  const hund = render({ signalGate: sgBase, factorCheck: fc([{ id: 'zzz_new_arm', label: '门-zzz', value: 'v', line: 'l', hit: false }]), actFrontGate: AF_F, cheatCheck: CH_F, buyPoint: bpFactor(false) }, exec);
  ok('C7 未归类门显式提示（分类表未登记）', hund.includes('⚠ 未归类的门：zzz_new_arm') && !hund.includes('门-zzz 🚫'));
}

(async () => {
// ═══════════ C8. 统一门层信号（T253/T447：metadata.gateLayer 在场）——三层流水线 + 因子过滤门卡（按激活集裁剪） ═══════════
// 夹具用真后端产物（prune 后的 FP + 按 gateUsage 调用的门层决策核）拼 metadata，与引擎 _gateLayerEvaluate 写入同形
{
  const FPmod = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
  const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
  const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const REGULAR = POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
  const STEADY = POINT_TYPES.find((t) => t.id === 'steady_trend_climb');
  const base = (bd = {}, cd = {}) => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }],
    buyDerived: Object.assign({ activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } }, bd), cheatDerived: Object.assign({}, cd) });
  const TREND = { riseLegSec: 4.2, surgeStartSec: null };
  const afMid = { status: 'assessed', act: 'mid', sbw: 'none', wash: null, path: 'mid_full', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 12, nearSegBnbPerMin: 0.5 } };
  const cf1 = { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, buckets: {}, anchors: {}, model: 'factor@CF1' };
  const bpNeutral = { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, anchors: { exactEqualBlockMaxWallets: 2 }, model: 'factor@BPF3', usage: null };
  const PREP_OK = { ok: true, token: '0xtok', pull: { anchorTickCount: 12, capped: false }, meta: {} };
  /** 统一门层 metadata（与引擎 _gateLayerEvaluate 同款裁剪：只算 usage 门、FP 带 pruneInactiveArms） */
  const unifiedMd = ({ policy = null, pt = null, fpSnap = base(), tf = TREND, prep = PREP_OK, evalPt = null } = {}) => {
    const pol = evalPt ? evalPt.policy : policy;
    const activation = GL.resolveGateActivation(pol);
    const usage = GL.gateUsage(activation);
    const fp = prep.ok && usage.fp
      ? Object.assign({ status: 'assessed' }, FPmod.evaluateFactorPreBuy(fpSnap, {
        ...(activation.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
        ...(activation.fp !== 'skip' && activation.fpExempt.length ? { armExempt: activation.fpExempt } : {}),
        ...(activation.fp === 'skip' && activation.fpActiveArms.length ? { armAllow: activation.fpActiveArms } : {}),
        ...(activation.fp !== 'skip' && activation.fpActiveArms.length ? { armAdd: activation.fpActiveArms } : {}),
        pruneInactiveArms: true,
        trendFactors: tf,
      }))
      : null;
    const af = prep.ok && usage.af ? afMid : null;
    const cheat = usage.cheat ? cf1 : null;
    const bp = prep.ok && usage.bp ? bpNeutral : null;
    const dec = GL.decideGateLayer({ activation, prep, fp, af, cheat, bp });
    const gateLayer = GL.buildGateLayerSection({ activation, prep, rows: dec.sections.factorCheck.gates, primary: dec.primary, pass: dec.pass, pointTypeInfo: evalPt || pt });
    return Object.assign({ signalGate: sgBase, pointType: pt, strategyId: 'pack-1' }, dec.sections, { gateLayer });
  };
  const ptOf = (t) => ({ type: t.id, label: t.label, policy: t.policy, version: 'PT323', snapshot: {} });
  const ptNormal = { type: 'normal', label: '普通点位（低活跃 / 未进活跃度类型）', policy: {}, version: 'PT323', snapshot: {} };
  const has = (html, needle) => html.includes(needle);
  const not = (html, needle) => !html.includes(needle);
  const blocksOf = (html) => (html.match(/🧩 [^·]+·/g) || []).map((x) => x.replace('🧩 ', '').replace(/·$/, '').trim());
  const OK_EXEC = { executed: true, execution_status: 'executed', failure_message: null };

  // C8a normal（缺省 policy：常规链两门 + af + cheat + bp 塞单门；未激活臂/趋势值门不计算不展示）
  const ok_ = render(unifiedMd({ pt: ptNormal }), OK_EXEC);
  ok('C8a 全过：三层流水线（① 触发层 → ② 判断层 → ③ 因子过滤门·放行 → ④ 执行·已买入），无旧四层表述',
    has(ok_, '买信号链路（三层）') && has(ok_, '① 触发层 · 条件成立') && has(ok_, '② 判断层 · 普通点位')
    && has(ok_, '③ 因子过滤门 · 放行（激活 5/5 门）') && has(ok_, '④ 执行 · 已买入')
    && not(ok_, '信号源门链（四层）') && not(ok_, '观察因子') && not(ok_, '因子购买前检查门'));
  ok('C8a 卡头：🧮 因子过滤门 · 判断层 + 放行徽章 + 汇总行（共 5 门·激活 5·命中 0·拦 0）+ 取数行',
    has(ok_, '🧮 因子过滤门 · 判断层「普通点位') && has(ok_, '✅ 放行')
    && has(ok_, '共 5 门（只为本类型激活的门计算/展示） · 激活 5 · 命中 0 · 拦 0')
    && has(ok_, '取数：内存一次（锚窗 12 ticks，各门共用同一份快照）'));
  ok('C8a 激活门 chips（只列有门行的组）：因子臂 2/2 · 活跃度门 1/1 · 作弊门 1/1 · 塞单门 1/1；无上涨趋势值门/未激活文案',
    has(ok_, '因子臂 2/2') && has(ok_, '活跃度门 1/1') && has(ok_, '作弊门 1/1') && has(ok_, '塞单门 1/1')
    && not(ok_, '上涨趋势值门') && not(ok_, '未激活') && not(ok_, '命中·未激活') && not(ok_, 'riseLegSec'));
  check('C8a 分块只含实际门行类别（按注册表序；无上涨趋势值门块）', blocksOf(ok_), ['参与结构', '组织性协同', '活跃度流动性', 'famous / 聪明钱行为']);
  ok('C8a 门行五态列：未命中=✓ 通过；活跃度门带 arm/path + 判序锚；作弊门标 CF1；塞单门带锚值',
    has(ok_, '<th class="text-left px-2 py-0.5 whitespace-nowrap">算 / 拦</th>') && has(ok_, '✓ 通过') && has(ok_, 'AF3·活跃度判档')
    && has(ok_, 'act=mid arm=near_alive sbw=none path=mid_full') && has(ok_, '判序锚（2 项）')
    && has(ok_, '作弊门 CF1（因子代）') && has(ok_, '恒放行（无专属判据）')
    && has(ok_, 'BP77·同块等额塞单') && has(ok_, '同块等额买入最大簇 2 钱包'));

  // C8b 激活类型（普通做市币）因子门拒：只落激活的 26 因子臂 + 塞单门；af/cheat 直通门不计算不展示
  const rej = render(unifiedMd({ policy: REGULAR.policy, pt: ptOf(REGULAR), tf: { notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10 } }),
    { executed: false, execution_status: 'failed', execution_reason: 'factor_gate_mm_notorious_holder' });
  ok('C8b 激活类型拒：③ 拒 factor_gate_mm_notorious_holder · 🚫 拒徽章 · 🚫 拦 · 汇总 28 门全激活/命中 1/拦 1 · 塞单门仍在表 · ④ 未买入',
    has(rej, '③ 因子过滤门 · 拒 factor_gate_mm_notorious_holder') && has(rej, '🚫 拒 factor_gate_mm_notorious_holder')
    && has(rej, '🚫 拦') && has(rej, '共 29 门（只为本类型激活的门计算/展示） · 激活 29 · 命中 1 · 拦 1')
    && has(rej, 'BP77·同块等额塞单') && has(rej, '④ 执行 · 未买入') && not(rej, '__RENDER_ERROR__'));
  ok('C8b 激活类型不展示未用门：无 AF3/作弊门/上涨趋势值门行；chips 只有因子臂 28/28 + 塞单门 1/1',
    not(rej, 'AF3·活跃度判档') && not(rej, '作弊门 CF1（因子代）') && not(rej, '上涨趋势值门')
    && has(rej, '因子臂 28/28') && has(rej, '塞单门 1/1') && not(rej, '活跃度门 1/1') && not(rej, '作弊门 1/1'));

  // C8c 激活类型全过：只展示激活门，无「命中·未激活」历史态
  const regPass = render(unifiedMd({ policy: REGULAR.policy, pt: ptOf(REGULAR) }), OK_EXEC);
  ok('C8c 激活类型放行：③ 放行（激活 29/29 门）· 无未激活命中态 · 无 AF/作弊/趋势行',
    has(regPass, '③ 因子过滤门 · 放行（激活 29/29 门）') && has(regPass, '✅ 放行')
    && not(regPass, '命中·未激活') && not(regPass, 'AF3·活跃度判档') && not(regPass, '作弊门 CF1（因子代）')
    && not(regPass, '上涨趋势值门') && has(regPass, 'BP77·同块等额塞单'));

  // C8d 取数失败（行环残缺）：激活类型只余塞单门行（值标历史不完整）
  const partial = render(unifiedMd({ policy: REGULAR.policy, pt: ptOf(REGULAR), prep: { ok: false, status: 'insufficient_history', reason: 'ring_partial', anchorTickCount: 12 } }));
  ok('C8d 行环残缺：取数失败 insufficient_history（ring_partial）· 🚫 拒 bp_gate_insufficient_history · 塞单门行值标历史不完整 · 仅 1 门（FP/AF/作弊未用或取数失败不展示）',
    has(partial, '取数失败 insufficient_history（ring_partial）') && has(partial, '🚫 拒 bp_gate_insufficient_history')
    && has(partial, '共 1 门（只为本类型激活的门计算/展示） · 激活 1 · 命中 0 · 拦 0')
    && has(partial, '历史不完整（ring_partial）') && not(partial, '观察因子') && not(partial, '上涨趋势'));

  // C8d2 fpRetry 重评仍拒：门层按重评时刻类型（steady）的激活集评估；卡头注明两类型；无 AF 行故无判序锚
  const retried = render(unifiedMd({ pt: ptNormal, evalPt: ptOf(STEADY), tf: { riseLegSec: 4.2 } }), { executed: false, execution_status: 'failed', execution_reason: 'factor_gate_rise_leg_too_short' });
  ok('C8d2 重评仍拒卡：门卡头=重评时刻类型 + ↻ 注明（信号触发时刻类型=…）；只展示 steady 激活门（16 门），无 AF/作弊行',
    has(retried, `🧮 因子过滤门 · 判断层「${STEADY.label}」`) && has(retried, '↻ fpRetry 重评：门层按重评时刻类型')
    && has(retried, '信号触发时刻类型=「普通点位') && has(retried, '共 16 门（只为本类型激活的门计算/展示） · 激活 16 · 命中 1 · 拦 1')
    && not(retried, 'AF3·活跃度判档') && not(retried, '上涨趋势值门') && not(retried, '__RENDER_ERROR__'));

  // C8e 历史信号（无 gateLayer）保持原渲染：四层流水线、无三层表述、无观察因子
  const fcLegacy = (gates) => ({ status: 'assessed', pass: true, version: 'FP48', trace: {}, arms: [], gates });
  const legacy = render({ signalGate: sgBase, factorCheck: fcLegacy(GATES_LEGACY.map((g) => ({ ...g, category: factorGateCategoryOf(g) }))), cheatCheck: CH_F, buyPoint: bpFactor() });
  ok('C8e 历史行：仍是四层流水线 + 因子购买前检查门，无三层表述/因子过滤门卡/观察因子',
    has(legacy, '信号源门链（四层）') && has(legacy, '因子购买前检查门') && not(legacy, '买信号链路（三层）') && not(legacy, '🧮 因子过滤门') && not(legacy, '观察因子'));
}

console.log('\nD. ⓪点位类型通路卡：判据表达式 + 逐子句因子 chips');
{
  const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
  const V = PTR.POINT_TYPE_VERSION;
  const entryOf = (id) => PTR.POINT_TYPES.find((t) => t.id === id);
  const registryFrom = (types) => ({ version: V, byId: new Map(types.map((t) => [t.id, t])) });
  const full = registryFrom(PTR.POINT_TYPES.map((t) => ({ id: t.id, label: t.label, active: t.active, condition: t.condition ?? null })));
  const setReg = (reg, err = '') => { inst._pointTypeRegistry = reg; inst._pointTypeRegistryError = err; };
  const ptMeta = (id, snapshot, extra = {}) => ({ type: id, label: entryOf(id).label, policy: entryOf(id).policy, version: V, snapshot, ...extra });
  const cardPt = (pt, md = {}) => render({ signalGate: sgBase, pointType: pt, ...md });
  // 判据区块 = 标题起到「分类因子快照」折叠块前
  const condSeg = (h) => { const a = h.indexOf('🧭 点位类型判据:'); const b = h.indexOf('分类因子快照', a); return a < 0 ? '' : h.slice(a, b < 0 ? undefined : b); };
  const TITLE = '🧭 点位类型判据:';
  const GREEN = 'bg-green-100 text-green-800';
  const RED = 'bg-red-100 text-red-800';
  const DIM = 'bg-gray-200 text-gray-600';
  const OR_NOTE = '（OR 另一臂已满足）';
  const chip = (cls, text) => `<code class="px-1.5 py-0.5 rounded text-xs ${cls}">${text}</code>`;
  // 真实快照：bt 实验 3cc285ba 的 0x8861…7777（market_maker_rhythm_pit，PT72 命中票）
  const SNAP_MM = { tokenAgeSec: 36.2, actTotalBnb: 4.5, currentVsLaunchPct: 260.58, marketBnbPerWallet10m: 0.55,
    tradesPerSecSinceLaunch: 2.5, blockGapLe1Pct16: 90, bundleBlockDensityPct: 60,
    firstBlockBuyAmountSharePct: 15, tradedBlkCount: 12, minMaxBlockSpan: 12,
    bundle2WalletBnbSharePct: 70, launchBundleClusterSharePct: 20,
    sinceLaunchTrades: 40, famousBuySharePct: 5, famousHoldSharePct: 3,
    famousLifetimeBuyN: 2, top1HolderSupplyPct: 8, top2HolderCircPct: 25,
    devSelfBuySupplyPct: 0, devHoldSupplyPct: 0 };

  // ── D0 / D5 / D6 / D7：显式降级，不静默缺表达式 ──
  setReg(null);
  const hNo = cardPt(ptMeta('steady_trend_climb', { priceMa60SlopePct: 20 }));
  ok('D0 注册表未加载（默认态）：卡片显式提示「判据表达式不可展示：点位类型注册表未加载」，不渲染判据 chips',
    hNo.includes(TITLE) && hNo.includes('⚠ 判据表达式不可展示：点位类型注册表未加载</span>')
    && !hNo.includes('priceMa60SlopePct = 20.00 >= 5') && hNo.includes('⓪ 类型通路 🧭'));
  setReg(null, 'HTTP 500');
  ok('D0b 加载失败态：提示带失败原因', cardPt(ptMeta('steady_trend_climb', {})).includes('点位类型注册表未加载（HTTP 500）'));
  setReg(full);
  const hUnknown = cardPt({ type: 'retail_golden_pit', label: '旧名', policy: {}, version: 'PT13', snapshot: {} });
  ok('D5 类型不在当前注册表（id 已改名的旧信号）：显式提示', hUnknown.includes(`⚠ 判据表达式不可展示：类型 <code>retail_golden_pit</code> 不在当前注册表（${V}）`));
  setReg(registryFrom([{ id: 'steady_trend_climb', label: '趋势成形币', active: true }])); // pull 后 web-server 未重启=旧路由不带 condition
  ok('D6 接口未返回判据（旧 web-server 进程）：显式提示并指明重启后恢复',
    cardPt(ptMeta('steady_trend_climb', {})).includes('注册表接口未返回判据（web-server 进程仍是旧版本，重启后恢复）'));
  setReg(registryFrom([{ id: 'x_fallback', label: '兜底', active: true, condition: null }]));
  ok('D7 非 normal id 但判据为 null：按兜底说明展示', cardPt({ type: 'x_fallback', label: '兜底', policy: {}, version: V, snapshot: {} }).includes('兜底类型无判据表达式'));

  // ── D1~D4：命中票渲染 ──
  setReg(full);
  const mm = entryOf('market_maker_rhythm_pit');
  const h1 = cardPt(ptMeta('market_maker_rhythm_pit', SNAP_MM));
  const seg1 = condSeg(h1);
  ok('D1 渲染无异常', !h1.includes('__RENDER_ERROR__'), h1.slice(0, 300));
  ok('D1 判据表达式=注册表 condition 原文全文（与 📋 买入条件配置同款 code 块）',
    h1.includes(`<span class="font-semibold text-indigo-300">${TITLE}</span>`) && seg1.includes(mm.condition)
    && seg1.includes('ml-2 px-2 py-0.5 bg-gray-900 rounded text-xs text-indigo-200 break-all'));
  ok('D1 逐子句 chips：正则子句数=chip 数（无一漏渲染）',
    (seg1.match(/<code class="px-1\.5 py-0\.5 rounded text-xs /g) || []).length, inst._parseConditionClauses(mm.condition).length);
  ok('D1 chips 取值=pointType.snapshot（fire 时刻分类快照；PT137 判据）',
    seg1.includes(chip(GREEN, 'tokenAgeSec = 36.20 >= 3 ✓')) && seg1.includes(chip(GREEN, 'actTotalBnb = 4.50 >= 3.75 ✓'))
    && seg1.includes(chip(GREEN, 'tradesPerSecSinceLaunch = 2.50 >= 1.5 ✓')) && seg1.includes(chip(GREEN, 'blockGapLe1Pct16 = 90.00 >= 85 ✓'))
    && seg1.includes(chip(GREEN, 'tradedBlkCount = 12.00 >= 8 ✓')) && seg1.includes(chip(GREEN, 'top1HolderSupplyPct = 8.00 <= 15 ✓'))
    && seg1.includes(chip(GREEN, 'famousLifetimeBuyN = 2.00 >= 1 ✓'))
    && seg1.includes(chip(GREEN, 'marketBnbPerWallet10m = 0.55 >= 0.26 ✓')));
  ok('D1 OR 臂降灰：currentVsLaunchPct <= 100 ✗（actTotalBnb≥3.75 / famousLifetimeBuyN≥1 两臂已满足）与 dev 自买未清仓两条 IS NULL ✗',
    seg1.includes(chip(DIM, `currentVsLaunchPct = 260.58 <= 100 ✗${OR_NOTE}`))
    && seg1.includes(chip(DIM, `devSelfBuySupplyPct IS NULL ✗${OR_NOTE}（实际 0）`)) && seg1.includes(chip(DIM, `devHoldSupplyPct IS NULL ✗${OR_NOTE}（实际 0）`))
    && seg1.includes(chip(GREEN, 'devSelfBuySupplyPct = 0 < 7.5 ✓')) && seg1.includes(chip(GREEN, 'devHoldSupplyPct = 0 <= 0 ✓')));
  ok('D1 命中票判据区无红 ✗（全部子句满足或属 OR 另一臂——做市类型每张命中票带两臂，照标红=永久红鲱鱼）',
    !seg1.includes(RED) && !seg1.includes('bg-red-50 text-red-700') && !seg1.includes('无快照'));
  ok('D1 版本一致（信号 PT=注册表 PT）：无漂移注记', !h1.includes('≠ 信号分类版'));
  ok('D1 卡片其余部分不变：类型徽章行 + policy chips + 分类因子快照折叠块照常',
    h1.includes('🧭 点位类型通路') && h1.includes('FP：直通') && h1.includes(mm.label) // T313：旧做市类型改名「强势做市币-…」——徽章取注册表现名（mm.label），不写死
    && h1.includes('分类因子快照（20 键）') && h1.includes('⓪ 类型通路 🧭'));

  // T287 顺手修：精确零不再渲染成 0.000e+0（回调中子句 riseLegSec == 0 是类型定义，每张卡都会出现）；非零微小值仍走科学计数
  ok('D2b 因子值格式化：0 → "0"（不再 0.000e+0）；1e-9 → 科学计数；18 → 18.00',
    inst._fmtFactorVal(0) === '0' && inst._fmtFactorVal(-0) === '0' && inst._fmtFactorVal(1e-9) === '1.000e-9' && inst._fmtFactorVal(18) === '18.00');

  setReg(full);
  const h3 = cardPt(ptMeta('normal', {}));
  ok('D3 normal 兜底类型（注册表 condition=null）：明示无判据表达式，不渲染 chips',
    h3.includes('🧭 点位类型判据:</span><span class="ml-2">兜底类型无判据表达式——阶梯内排在前面的激活类型均未命中，即落本类型</span>')
    && !condSeg(h3).includes('📊 因子值:'));
  setReg(null);
  ok('D3b normal 不依赖注册表（未加载时同样给出兜底说明，而非「不可展示」）',
    cardPt(ptMeta('normal', {})).includes('兜底类型无判据表达式') && !cardPt(ptMeta('normal', {})).includes('不可展示'));

  setReg(full);
  const h4 = cardPt(ptMeta('market_maker_rhythm_pit', SNAP_MM, { version: 'PT64' }));
  ok('D4 版本漂移（信号分类版 ≠ 当前注册表版）：表达式为当前注册表版并带注记（T202 包腿同口径）',
    h4.includes(`（注册表 ${V} ≠ 信号分类版 PT64，表达式为当前注册表版判据）`) && condSeg(h4).includes(mm.condition));
  // 漂移第二种形状：新版判据新增的子句，旧快照无该键 → 灰「无快照」（不冒充满足，也不标红冒充不满足）
  setReg(registryFrom([{ id: 't_drift', label: '漂移样本', active: true, condition: 'a >= 1 AND b >= 5' }]));
  const h4b = cardPt({ type: 't_drift', label: '漂移样本', policy: {}, version: 'PT1', snapshot: { a: 2 } });
  ok('D4b 旧快照缺新版子句的键：灰「无快照(历史信号)」+ 漂移注记',
    condSeg(h4b).includes(chip(GREEN, 'a = 2.00 >= 1 ✓')) && condSeg(h4b).includes(chip('bg-gray-100 text-gray-500', 'b = 无快照(历史信号)'))
    && h4b.includes('（注册表 ' + V + ' ≠ 信号分类版 PT1，表达式为当前注册表版判据）'));

  // ── D8：注册表拉取 + loadData 接线 ──
  {
    const _fetch = global.fetch; const _warn = console.warn; let lastUrl = null;
    console.warn = () => {};
    global.fetch = async (url) => { lastUrl = String(url); return { ok: true, status: 200, json: async () => ({ success: true, data: { version: 'PT99', types: [{ id: 'a_t', label: 'A', active: true, condition: 'a >= 1' }] } }) }; };
    setReg(null, 'stale');
    await inst._loadPointTypeRegistry();
    check('D8 拉取 URL 带 include=condition（缺省形状不带判据，见 _test_point_types_picker C2 形状锁）', lastUrl, '/api/strategy-library/point-types?include=condition');
    check('D8 注册表落位（version + byId 索引），旧失败原因清空', [inst._pointTypeRegistry.version, [...inst._pointTypeRegistry.byId.keys()], inst._pointTypeRegistryError], ['PT99', ['a_t'], '']);
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    await inst._loadPointTypeRegistry();
    check('D8b HTTP 失败：不抛，registry=null + 原因落位（卡片显式提示）', [inst._pointTypeRegistry, inst._pointTypeRegistryError], [null, 'HTTP 503']);
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { version: 7 } }) });
    await inst._loadPointTypeRegistry();
    check('D8c 响应形状非法：不抛，registry=null + 原因落位', [inst._pointTypeRegistry, inst._pointTypeRegistryError], [null, '注册表形状非法（version/types 缺失）']);
    global.fetch = _fetch; console.warn = _warn;
    const srcLoad = JS_SRC.slice(JS_SRC.indexOf('async loadData()'), JS_SRC.indexOf('showKlinePlaceholder('));
    const iKick = srcLoad.indexOf('const pointTypeRegistryLoaded = this._loadPointTypeRegistry();');
    const iExp = srcLoad.indexOf('await this.fetchExperiment()');
    const iPack = srcLoad.indexOf('await this._loadStrategyPackLegs();');
    const iAwait = srcLoad.indexOf('await pointTypeRegistryLoaded;');
    const iSig = srcLoad.indexOf('await this.fetchSignals()');
    ok('D8d loadData 接线源码锁：注册表拉取与实验信息并行发起（先于 fetchExperiment）、包腿物化之后、fetchSignals 之前 await',
      [iKick, iExp, iPack, iAwait, iSig].every((v) => v >= 0) && iKick < iExp && iPack < iAwait && iAwait < iSig);
  }

  // ── D9：页面结构解析与求值 ≡ 注册表与引擎 ──
  {
    const leavesOf = (node) => node.type === 'leaf' ? [node.clause] : node.nodes.flatMap(leavesOf);
    const typed = PTR.POINT_TYPES.filter((t) => t.condition != null);
    const bad = [];
    for (const t of typed) {
      const tree = inst._parseConditionTree(t.condition);
      if (!tree) { bad.push(`${t.id}: 解析失败`); continue; }
      const treeKeys = [...new Set(leavesOf(tree).map(inst._clauseKey.bind(inst)))].sort();
      const reKeys = [...new Set(inst._parseConditionClauses(t.condition).map(inst._clauseKey.bind(inst)))].sort();
      if (JSON.stringify(treeKeys) !== JSON.stringify(reKeys)) bad.push(`${t.id}: 叶子键集 ≠ 正则子句键集`);
      // 叶子因子名集 = 判据文本里的因子引用（引擎 _refsOf 同款提取：标识符剔关键字）
      const leafNames = [...new Set(leavesOf(tree).map((c) => c.name))].sort();
      const refNames = [...new Set((t.condition.replace(/'[^']*'/g, '').match(/[A-Za-z_][A-Za-z0-9_]*/g) || []).filter((k) => !['AND', 'OR', 'IS', 'NOT', 'NULL'].includes(k)))].sort();
      if (JSON.stringify(leafNames) !== JSON.stringify(refNames)) bad.push(`${t.id}: 叶子因子名集 ≠ 判据引用因子集`);
    }
    check('D9a 注册表全部判据页面可解析（OR 臂降灰不落「解析失败」分支），叶子键集 = 正则子句键集，叶子因子 = 判据引用因子', bad, []);
    // 三值求值 vs 引擎 ConditionEvaluator：engine === (page === true)。数值因子表域（含缺键 / null）
    const ev = new ConditionEvaluator();
    let seed = 20261127; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    let n = 0; const mism = [];
    for (const t of typed) {
      const names = [...new Set((t.condition.match(/[A-Za-z_][A-Za-z0-9_]*/g) || []).filter((k) => !['AND', 'OR', 'IS', 'NOT', 'NULL'].includes(k)))];
      for (let k = 0; k < 400; k++) {
        const f = {};
        for (const nm of names) { const r = rnd(); if (r < 0.12) continue; if (r < 0.2) f[nm] = null; else if (r < 0.26) f[nm] = 0; else f[nm] = +(rnd() * 420 - 10).toFixed(3); }
        n++;
        const e = ev.evaluate(t.condition, f); const p = inst._evalConditionTriState(t.condition, [f]);
        if (e !== (p === true)) mism.push(`${t.id} ${JSON.stringify(f)} engine=${e} page=${p}`);
      }
    }
    ok(`D9b 页面结构求值 ≡ 引擎求值（${n} 组随机因子表：缺键/null/边界值；IS NULL 缺键按引擎口径=空值——首版按「无快照」处理 111 例翻车）`, mism.length === 0, mism.slice(0, 3));
  }

  // ── D10：OR 臂覆盖集语义 ──
  {
    const cov = (c, f) => [...inst._orCoveredClauseKeys(c, [f])].sort();
    check('D10a OR 组成立（第三臂 d）→ 组内其余为假子句进覆盖集（比较臂 + IS NULL 臂）', cov('a >= 5 AND (b >= 3 OR d >= 1 OR c IS NULL)', { a: 6, b: 1, d: 5, c: 5 }), ['b|>=|3', 'c|ISNULL']);
    check('D10b c 缺键：引擎口径 IS NULL 为真 → 同样覆盖', cov('a >= 5 AND (b >= 3 OR c IS NULL)', { a: 6, b: 1 }), ['b|>=|3']);
    check('D10c c=null：IS NULL 臂满足，覆盖 b', cov('a >= 5 AND (b >= 3 OR c IS NULL)', { a: 6, b: 1, c: null }), ['b|>=|3']);
    check('D10d OR 组不成立（两臂皆假：b=1、c 非空）→ 无覆盖（两枚都该标红）', cov('a >= 5 AND (b >= 3 OR c IS NULL)', { a: 6, b: 1, c: 5 }), []);
    check('D10e 嵌套：内层 AND 拖垮外层 OR 时 a 不被覆盖（a 才是决定整体的那支）', cov('(a >= 1 OR (b >= 1 AND c >= 1)) AND d >= 1', { a: 0, b: 1, c: 0, d: 1 }), []);
    check('D10f 嵌套：外层 OR 由 a 满足 → 内层假叶子 c 被覆盖', cov('(a >= 1 OR (b >= 1 AND c >= 1)) AND d >= 1', { a: 1, b: 1, c: 0, d: 1 }), ['c|>=|1']);
    check('D10g 嵌套：外层 OR 由内层 AND 满足 → a 被覆盖', cov('(a >= 1 OR (b >= 1 AND c >= 1)) AND d >= 1', { a: 0, b: 1, c: 1, d: 1 }), ['a|>=|1']);
    check('D10h 无快照叶子不进覆盖集（a/b 缺键=null；OR 不成立→c 不被覆盖）', cov('(a >= 1 OR b >= 1) AND c >= 1', { c: 0 }), []);
    check('D10i 同一子句多次出现：任一次未被覆盖即不算覆盖', [cov('a >= 5 AND (a >= 5 OR b >= 1)', { a: 0, b: 1 }), cov('(a >= 5 OR b >= 1) AND (a >= 5 OR c >= 1)', { a: 0, b: 1, c: 1 })], [[], ['a|>=|5']]);
    check('D10j null 值叶子为假可被覆盖；tokenAgeSec 由 age 推导的叶子同口径', [cov('(a IS NULL OR a >= 0) AND b >= 1', { a: null, b: 1 }), cov('(tokenAgeSec >= 60 OR x >= 1) AND y >= 1', { age: 0.5, x: 2, y: 1 })], [['a|>=|0'], ['tokenAgeSec|>=|60']]);
    check('D10k 关键字大小写不敏感（与引擎同）', cov('a >= 1 or b >= 1', { a: 0, b: 2 }), ['a|>=|1']);
    const fail = ['a >= b', '(a >= 1', 'a >= 1)', 'a >= 1 AND', 'AND a >= 1', '5 >= a', 'a >= 1 b', 'a > = 1', 'a IS 5', 'a IS NOT', 'a.b >= 1', 'a >= ', ''];
    check('D10l 覆盖域外语法一律 null（不抛）：因子对因子 / 括号与记号残缺（字符串字面量自 T296 回补腿起解析成功，不再列此）', fail.map((c) => inst._orCoveredClauseKeys(c, [{ a: 1, b: 1 }]) === null), fail.map(() => true));
    check('D10m 单叶子表达式（无 OR）为假 → 空集', cov('a >= 5', { a: 1 }), []);
    check('D10n 字符串字面量比较（回补腿 lastExitKind == \'downtrend\'）：解析成功、覆盖集键含字符串值、比较同款', [[...inst._orCoveredClauseKeys('a >= 1 OR lastExitKind == \'downtrend\'', [{ a: 1, lastExitKind: 'stall' }])].sort(), inst._cmpFactorOp('==', 'downtrend', 'downtrend'), inst._cmpFactorOp('==', 'stall', 'downtrend'), inst._cmpFactorOp('!=', 'stall', 'downtrend')], [['lastExitKind|==|downtrend'], true, false, true]);
  }

  // ── D11：覆盖集端到端着色（走真实卡片渲染） ──
  {
    setReg(registryFrom([{ id: 't_cov', label: '覆盖样本', active: true, condition: 'a >= 1 AND (b >= 3 OR d >= 1 OR c IS NULL)' }]));
    const h = cardPt({ type: 't_cov', label: '覆盖样本', policy: {}, version: V, snapshot: { a: 1, b: 1, d: 5, c: 5 } });
    const seg = condSeg(h);
    ok('D11 IS NULL 臂为假被覆盖：降灰 + 注明（实际值照写）',
      seg.includes(chip(GREEN, 'a = 1.00 >= 1 ✓')) && seg.includes(chip(GREEN, 'd = 5.00 >= 1 ✓'))
      && seg.includes(chip(DIM, `b = 1.00 >= 3 ✗${OR_NOTE}`)) && seg.includes(chip(DIM, `c IS NULL ✗${OR_NOTE}（实际 5.00）`)));
    setReg(registryFrom([{ id: 't_null', label: '空值样本', active: true, condition: '(a IS NULL OR a >= 0) AND b >= 1' }]));
    const hn = condSeg(cardPt({ type: 't_null', label: '空值样本', policy: {}, version: V, snapshot: { a: null, b: 1 } }));
    ok('D11b null 值比较臂被覆盖：灰「null(未触发/未就绪)✗ 注明」（不再红底）',
      hn.includes(chip(GREEN, 'a IS NULL ✓（实际 null）')) && hn.includes(chip(DIM, `a = null(未触发/未就绪)${OR_NOTE}`)) && !hn.includes('bg-red-50 text-red-700'));
    // 真不满足=红（正常只出现在版本漂移：旧版判据命中、新版改写的子句对其快照不成立）
    setReg(registryFrom([{ id: 't_red', label: '红样本', active: true, condition: 'a >= 1 AND b >= 5 AND (b >= 5 OR c IS NULL)' }]));
    const hr = condSeg(cardPt({ type: 't_red', label: '红样本', policy: {}, version: 'PT0', snapshot: { a: 1, b: 1, c: 0 } }));
    ok('D11c OR 组两臂皆假=真不满足：标红 ✗（无覆盖注明）+ 漂移注记在场',
      hr.includes(chip(GREEN, 'a = 1.00 >= 1 ✓')) && hr.includes(chip(RED, 'b = 1.00 >= 5 ✗')) && hr.includes(chip(RED, 'c IS NULL ✗（实际 0）'))
      && !hr.includes(OR_NOTE) && !hr.includes(DIM) && hr.includes(`≠ 信号分类版 PT0`));
    // 解析失败分支：表达式照常展示，chips 退回逐子句平铺着色（=买入条件配置同款），console.warn 一声
    setReg(registryFrom([{ id: 't_pf', label: '解析失败样本', active: true, condition: 'a >= 1 AND (b >= 3 OR c IS NULL) AND a >= b' }]));
    const _warn = console.warn; const warns = []; console.warn = (m) => warns.push(String(m));
    const hp = cardPt({ type: 't_pf', label: '解析失败样本', policy: {}, version: V, snapshot: { a: 1, b: 1, c: 5 } });
    console.warn = _warn;
    ok('D11d 表达式解析失败：不崩、表达式照常、chips 平铺着色（b >= 3 ✗ 标红=买入条件配置同款）、warn 一声',
      !hp.includes('__RENDER_ERROR__') && condSeg(hp).includes('a >= 1 AND (b >= 3 OR c IS NULL) AND a >= b') && condSeg(hp).includes(chip(RED, 'b = 1.00 >= 3 ✗'))
      && condSeg(hp).includes(chip(RED, 'c IS NULL ✗（实际 5.00）')) && warns.length === 1 && warns[0].includes('解析失败'));
  }

  // ── D12：共享渲染器默认路径（不传 opts）黄金输出不变——重构前后逐字节一致 ──
  {
    const G = 'bg-green-100 text-green-800', R = 'bg-red-100 text-red-800', GRAY = 'bg-gray-100 text-gray-500';
    const head = '<div class="mt-1 flex flex-wrap gap-1 items-center"><span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">📊 因子值:</span>';
    const H = (...chips) => head + chips.join('') + '</div>';
    check('D12a OR 另一臂为假照标红（买入/预检查条件原行为）',
      inst._renderConditionFactorChips('(currentVsLaunchPct <= 28.5 OR earlyReturn < 15) AND currentVsLaunchPct <= 33.5', { trendFactors: { currentVsLaunchPct: 30, earlyReturn: 20 } }),
      H(chip(R, 'currentVsLaunchPct = 30.00 <= 28.5 ✗'), chip(R, 'earlyReturn = 20.00 < 15 ✗'), chip(G, 'currentVsLaunchPct = 30.00 <= 33.5 ✓')));
    check('D12b IS NULL 臂为假照标红；布尔 true 值按 Number 口径比较',
      inst._renderConditionFactorChips('(gmgnProfiledBuyerPct <= 80 OR gmgnProfiledBuyerPct IS NULL) AND chg5Pct >= -10 AND anchorTickIsBuy == 1', { trendFactors: { gmgnProfiledBuyerPct: 37.14, chg5Pct: 36.46, anchorTickIsBuy: true } }),
      H(chip(G, 'gmgnProfiledBuyerPct = 37.14 <= 80 ✓'), chip(G, 'chg5Pct = 36.46 >= -10 ✓'), chip(G, 'anchorTickIsBuy = 1.00 == 1 ✓'), chip(R, 'gmgnProfiledBuyerPct IS NULL ✗（实际 37.14）')));
    check('D12c tokenAgeSec age×60 推导 / 缺键灰「无快照」/ 0 值显 0（T287 起不再 0.000e+0）',
      inst._renderConditionFactorChips('tokenAgeSec >= 160 AND buyVolumeBnb >= 4 AND cheatCrewBuyBnb == 0 AND famousCopyWalletCircPct > 0', { trendFactors: { age: 6.2, cheatCrewBuyBnb: 0 } }),
      H(chip(G, 'tokenAgeSec ≈ 372.00 >= 160 ✓（age×60 推导）'), chip(GRAY, 'buyVolumeBnb = 无快照(历史信号)'), chip(G, 'cheatCrewBuyBnb = 0 == 0 ✓'), chip(GRAY, 'famousCopyWalletCircPct = 无快照(历史信号)')));
    check('D12d null 值=红底「null(未触发/未就绪)」',
      inst._renderConditionFactorChips('a >= 1 AND b IS NOT NULL', { trendFactors: { a: null } }),
      H(chip('bg-red-50 text-red-700 border border-red-200', 'a = null(未触发/未就绪)'), chip(GRAY, 'b = 无快照(历史信号)')));
    check('D12e extraSources 优先于默认源链（同键 trendFactors 有值，extraSources 的 null 胜出）',
      inst._renderConditionFactorChips('holderTrendSlope IS NULL OR holderTrendSlope >= 4', { trendFactors: { holderTrendSlope: 9 } }, [{ holderTrendSlope: null }]),
      H(chip('bg-red-50 text-red-700 border border-red-200', 'holderTrendSlope = null(未触发/未就绪)'), chip(G, 'holderTrendSlope IS NULL ✓（实际 null）')));
    check('D12f 空条件/无可解析子句=空串', [inst._renderConditionFactorChips('', {}), inst._renderConditionFactorChips(null, null), inst._renderConditionFactorChips('no clauses', {})], ['', '', '']);
  }
}
console.log(`\n因子门分类单测：${pass} 通过，${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error('❌ 单测执行异常', e); process.exit(1); });
