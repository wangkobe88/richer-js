#!/usr/bin/env node
/**
 * 单测：T263 卖腿去抖=卖出策略的一部分（零 DB 零网络）
 *
 * 用户裁定（2026-11-29）：「debounce 不要搞什么引擎级默认策略吧，每一个卖腿都要有自己的 debounce 策略
 * 跟冻结时间，都得配置，全部作为卖出策略的一部分」+「debounce 信息需要在各个页面展示清楚，也包括信号
 * 页面」+「这个腿〔下跌趋势确认 trendLostSell〕我认为要加上 debounce，普通的卖出腿 debounce」。
 *
 * 起因：用户在信号页看到「下跌趋势确认-趋势丧失全清(steady)」这条卖腿，无法判断它有没有 debounce——
 * 它当时带 bypassDebounce:true（立即卖），而各页面（实验页策略卡 / 策略库列表 / 信号页）都不渲染旁路
 * 标记，旁路腿与「走实验级确认窗」的腿在页面上长得一模一样；确认窗的三键又散在实验配置 ws 段
 * （sellDebounceMs/MinTicks/MaxWaitMs）与腿级部分覆盖两处，没有一处能看全。
 *
 * 口径：卖腿去抖逐腿显式二选一——bypassDebounce:true（立即卖）/ sellDebounce 三键齐全（确认窗）；
 *       引擎级缺省退役，缺配置/缺键/并存 → loadStrategies 拒启 / validateLegs 400 / _resolveStrategyPack
 *       启动防线整包点名；卖信号落 metadata.sellDebounce 留痕（本信号实际冻结时长与证据数）。
 *
 * 分节：
 *   A 服务端规则 normalizeSellLegDebounce（真值表）
 *   B 引擎口径纯函数（core/sell-debounce：分流 / 留痕 / 启动摘要 / 最大冻结时间 / 退役键）
 *   C SellConfirmDebouncer fire 回调携带 entry 快照
 *   D 两引擎分流端到端（桩对象真跑引擎方法）：旁路立即卖 / 确认窗 touch 三键 / 非法腿 throw 不兜底
 *   E 两引擎真实 _emitSellSignal：留痕段落 metadata、硬出口不留
 *   F 主包内容锁（deploy-trading-strategy.cjs PACK_DEFINITION：T265 卖出体系重整后 9 条卖腿全部显式；
 *     骨架 / 三类逐腿 / 退役零残留 / 单一真相源对锁）
 *   G 页面侧预检镜像对锁（src/web/static/js/sell_debounce.js ↔ 服务端规则逐形状一致）
 *   H 信号页卖信号卡去抖行（stub DOM 加载真实 experiment_signals.js）
 *   I 实验详情页（卖腿一览表 / 旧内嵌腿徽章）
 *   J 策略库页 + 创建页（模板内联脚本纯函数 + 接线源码锁）
 *   K 迁移脚本纯函数（scripts/migrate-sell-debounce-legs.cjs）
 *   L 退役键清理（default.json / clone 标准段 / 引擎告警 / 回测收尾 pending 到期）
 *
 * 用法：node test/_test_sell_debounce_leg_config.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let passed = 0;
let failed = 0;
const out = (t) => process.stdout.write(t + '\n');
function ok(cond, label, detail) {
  if (cond) { passed++; out('  ✓ ' + label); }
  else { failed++; out('  ❌ FAIL: ' + label + (detail !== undefined ? ` | got=${typeof detail === 'string' ? detail.slice(0, 400) : JSON.stringify(detail)}` : '')); }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const silent = { info() {}, warn() {}, error() {}, debug() {} };

const { normalizeSellDebounce, normalizeSellLegDebounce } = require('../src/strategies/StrategyEngine');
const CORE = require('../src/trading-engine/core/sell-debounce');
const { validateLegs, validatePack } = require('../src/web/services/StrategyLibraryService');
const SD = require('../src/web/static/js/sell_debounce.js');
// 主包（模块级：分节 F 与页面夹具 loadSignalsPage 共用）
const { PACK_DEFINITION: PACK } = require('../scripts/deploy-trading-strategy.cjs');
const MM_TYPES = require('../src/market-analysis/market-maker-types');

const W = { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 };
// T265 续二：按卖出点位类型的确认窗覆盖（主包 A/B 腿）——快窗（低/地板市值）与长窗（中等市值）；
// T270（2026-11-30 用户裁定采用「零证据不盲卖」，主包 v82）：快窗与 F 腿基础三键的等待上限 3s → 60s（冻结 / 证据数不变）
const WF = { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 };
const WM = { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 };
const BT = { low_cap: WF, mid_cap: WM }; // T278 起 A/B byType 去 normal 档（地板票由地板臂管）

(async () => {
  // ═══════════════════════════════ A ═══════════════════════════════
  out('\n[A] 服务端规则 normalizeSellLegDebounce（真值表）');
  {
    const bypass = normalizeSellLegDebounce({ bypassDebounce: true });
    ok(bypass.error === null && bypass.bypass === true && bypass.params === null, 'A1 旁路 → {bypass:true, params:null}');
    const win = normalizeSellLegDebounce({ bypassDebounce: false, sellDebounce: { minTicks: 5, maxWaitMs: 120000, debounceMs: 3500 } });
    ok(win.error === null && win.bypass === false && same(win.params, W) && Object.keys(win.params).join() === 'debounceMs,minTicks,maxWaitMs',
      'A2 三键齐全 → 确认窗（键序归一 debounceMs/minTicks/maxWaitMs）', win);
    const str = normalizeSellLegDebounce({ sellDebounce: { debounceMs: '3500', minTicks: '5', maxWaitMs: '120000' } });
    ok(str.error === null && same(str.params, W), 'A3 UI 字符串数值 → Number', str);
    ok(normalizeSellLegDebounce({ sellDebounce: { debounceMs: 2000, minTicks: 0, maxWaitMs: 120000 } }).error === null, 'A4 纯时间窗（minTicks 0）三键齐全 → 合法');
    const e = (leg) => (normalizeSellLegDebounce(leg).error || '');
    ok(e({}).includes('卖腿未配置去抖') && e({}).includes('T263') && e({}).includes('无引擎级缺省'), 'A5 未配置 → 报错（点名 T263 / 无引擎级缺省）');
    ok(e({ bypassDebounce: false }).includes('卖腿未配置去抖'), 'A6 bypassDebounce:false 不是配置 → 未配置');
    ok(e({ bypassDebounce: 'true' }).includes('卖腿未配置去抖'), 'A6b bypassDebounce 非布尔 true（字符串）不认');
    ok(e({ sellDebounce: null }).includes('卖腿未配置去抖') && e({ sellDebounce: {} }).includes('卖腿未配置去抖'), 'A7 sellDebounce null / 空段 {} → 未配置（旧口径「等价未配=引擎级缺省」已退役）');
    ok(e({ sellDebounce: { minTicks: 8 } }).includes('缺：debounceMs/maxWaitMs'), 'A8 部分段 {minTicks:8} → 缺键点名（主包 v76 止损 -30 腿的旧形状）', e({ sellDebounce: { minTicks: 8 } }));
    ok(e({ sellDebounce: { minTicks: 2, debounceMs: 2000 } }).includes('缺：maxWaitMs'), 'A9 部分段 {minTicks:2,debounceMs:2000} → 缺 maxWaitMs');
    ok(e({ sellDebounce: { debounceMs: 3500, minTicks: null, maxWaitMs: 120000 } }).includes('缺：minTicks'), 'A10 null 值键=缺键');
    ok(e({ sellDebounce: { debounceMs: 0, minTicks: 0, maxWaitMs: 0 } }).includes('冻结时间须 >0') && e({ sellDebounce: { debounceMs: 0, minTicks: 5, maxWaitMs: 120000 } }).includes('冻结时间须 >0'),
      'A11 冻结时间 0 → 报错（两种策略只留两种表达：立即卖=旁路）');
    ok(e({ bypassDebounce: true, sellDebounce: W }).includes('互斥'), 'A12 旁路 + 确认窗并存 → 互斥');
    ok(normalizeSellLegDebounce({ bypassDebounce: true, sellDebounce: {} }).bypass === true, 'A13 旁路 + 空段 {} → 旁路（空段不构成并存）');
    ok(e({ sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, foo: 1 } }).includes('未知键'), 'A14 未知键 → 报错');
    ok(e({ sellDebounce: { debounceMs: 999999, minTicks: 5, maxWaitMs: 120000 } }).includes('非法值') && e({ sellDebounce: { debounceMs: 3500, minTicks: 1.5, maxWaitMs: 120000 } }).includes('非法值'),
      'A15 越界值 → 报错');
    ok(e({ sellDebounce: 'x' }).includes('必须是对象') && e({ sellDebounce: [] }).includes('必须是对象'), 'A16 非对象 → 报错');
    ok(normalizeSellDebounce(null).normalized === null && normalizeSellDebounce({ minTicks: 8 }).error === null, 'A17 段归一化 normalizeSellDebounce 只管段内形状（部分段本身不报错——齐全性由整腿函数判）');
    ok(same(require('../src/strategies/StrategyEngine').SELL_DEBOUNCE_KEYS, ['debounceMs', 'minTicks', 'maxWaitMs']), 'A18 三键常量导出（顺序=报错/展示序）');
    // T265 续二（2026-11-30 用户「卖早了，市值中等，debounce 需要久一点」）：sellDebounce.byType=按卖出点位类型的确认窗覆盖
    const nbt = normalizeSellLegDebounce({ sellDebounce: { ...W, byType: BT } });
    ok(nbt.error === null && same(nbt.params, W) && same(nbt.byType, BT), 'A19 ★ byType 合规：基础三键照常齐全 + byType 归一带出（装载后挂 strategy.sellDebounceByType）', nbt);
    ok(normalizeSellLegDebounce({ sellDebounce: { ...W, byType: {} } }).byType === null && normalizeSellLegDebounce({ sellDebounce: { ...W, byType: null } }).byType === null,
      'A20 byType 空对象 / null = 无覆盖（不报错）');
    for (const [label, byType] of [
      ['未知类型 id', { midcap: WM }], ['非对象', 'x'], ['数组', [WM]], ['条目非对象', { mid_cap: 8000 }],
      ['条目缺键', { mid_cap: { debounceMs: 8000, minTicks: 5 } }], ['条目键为 null', { mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: null } }],
      ['条目冻结时间 0', { mid_cap: { debounceMs: 0, minTicks: 1, maxWaitMs: 3000 } }], ['条目冻结时间非数', { mid_cap: { debounceMs: 'x', minTicks: 1, maxWaitMs: 3000 } }],
      ['条目未知键', { mid_cap: { ...WM, foo: 1 } }], ['条目越界', { mid_cap: { debounceMs: 8000, minTicks: 1001, maxWaitMs: 60000 } }],
      ['条目证据非整数', { mid_cap: { debounceMs: 8000, minTicks: 1.5, maxWaitMs: 60000 } }],
    ]) {
      const n = normalizeSellLegDebounce({ sellDebounce: { ...W, byType } });
      ok(!!n.error && n.error.includes('sellDebounce.byType'), `A21 byType 非法（${label}）→ error 点名（拒启 / 400，不静默忽略）`, n.error);
    }
    ok(normalizeSellLegDebounce({ sellDebounce: { ...W, byType: { mid_cap: { debounceMs: '8000', minTicks: '5', maxWaitMs: '60000' } } } }).byType.mid_cap.debounceMs === 8000,
      'A22 byType 条目数值字符串归一（UI 输入）');
    ok(!!normalizeSellLegDebounce({ sellDebounce: { byType: BT } }).error
      && !!normalizeSellLegDebounce({ bypassDebounce: true, sellDebounce: { byType: BT } }).error,
      'A23 ★ 只写 byType 不写基础三键 → error（基础窗必填）；旁路 + byType 并存 → error（互斥）');
  }

  // ═══════════════════════════════ B ═══════════════════════════════
  out('\n[B] 引擎口径纯函数 core/sell-debounce');
  {
    const by = { id: 's1', action: 'sell', bypassDebounce: true, sellDebounce: null };
    ok(same(CORE.resolveSellLegDebounce(by), { immediate: true, params: null, typeKey: null }), 'B1 旁路腿 → immediate（T265 续二起带 typeKey=null）');
    const win = { id: 's2', action: 'sell', bypassDebounce: false, sellDebounce: { ...W } };
    const r = CORE.resolveSellLegDebounce(win);
    ok(r.immediate === false && same(r.params, W) && r.params !== win.sellDebounce, 'B2 确认窗腿 → 三键副本（改返回值不污染 strategy）', r);
    for (const [label, leg] of [
      ['无任何配置（旧默认腿）', { id: 's3', action: 'sell' }],
      ['部分段（旧腿级覆盖）', { id: 's4', action: 'sell', sellDebounce: { minTicks: 8 } }],
      ['冻结时间 0', { id: 's5', action: 'sell', sellDebounce: { debounceMs: 0, minTicks: 0, maxWaitMs: 120000 } }],
      ['bypass:false 字符串', { id: 's6', action: 'sell', bypassDebounce: 'true' }],
      ['null', null],
    ]) {
      let threw = null;
      try { CORE.resolveSellLegDebounce(leg); } catch (err) { threw = err.message; }
      ok(!!threw && threw.includes('去抖配置非法') && threw.includes('T263') && threw.includes('引擎级缺省已退役'),
        `B3 不兜底：${label} → throw（loadStrategies 应已拒启；运行期静默回落=行为不可见）`, threw);
    }
    ok(CORE.sellDebounceBypassTrace() && same(CORE.sellDebounceBypassTrace(), { mode: 'bypass' }), 'B4 旁路留痕 {mode:bypass}');
    const info = { startTs: 1000, ticksSeen: 6, debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, forced: false };
    const t = CORE.sellDebounceFireTrace(info, 4512);
    ok(same(t, { mode: 'window', debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, waitMs: 3512, ticks: 6 }), 'B5 确认窗留痕（waitMs=fire−首真、证据数；非强制不带 forced 键）', t);
    const tf = CORE.sellDebounceFireTrace({ ...info, ticksSeen: 3, forced: true }, 120003);
    ok(tf.waitMs === 119003 && tf.ticks === 3 && tf.forced === true, 'B6 到等待上限强制 fire → forced:true', tf);
    ok(CORE.sellDebounceFireTrace({ ...info, startTs: 5000 }, 4512).waitMs === 0, 'B7 时钟回拨/取整下限 0');
    const legs = [
      { id: 'a', action: 'sell', bypassDebounce: true, sellDebounce: null },
      { id: 'b', action: 'sell', bypassDebounce: true, sellDebounce: null },
      { id: 'c', action: 'sell', bypassDebounce: false, sellDebounce: { ...W } },
      { id: 'd', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 2000, minTicks: 0, maxWaitMs: 120000 } },
      { id: 'e', action: 'sell', bypassDebounce: false, sellDebounce: { debounceMs: 3500, minTicks: 8, maxWaitMs: 120000 } },
      { id: 'f', action: 'buy', bypassDebounce: false, sellDebounce: null },
    ];
    ok(CORE.summarizeSellLegDebounce(legs) === '立即卖×2 ｜ 冻结2000ms·证据0tick·上限120s×1 ｜ 冻结3500ms·证据5tick·上限120s×1 ｜ 冻结3500ms·证据8tick·上限120s×1',
      'B8 启动摘要（买腿不计；旁路在前，确认窗按文案排序）', CORE.summarizeSellLegDebounce(legs));
    ok(CORE.summarizeSellLegDebounce([]) === '' && CORE.maxSellDebounceMs([]) === 0, 'B9 空列表 → 空摘要 / 最大冻结 0');
    ok(CORE.maxSellDebounceMs(legs) === 3500, 'B10 最大冻结时间=确认窗腿 debounceMs 最大值（回测收尾 pending 到期）');
    ok(CORE.maxSellDebounceMs([{ id: 'x', action: 'sell', bypassDebounce: true, sellDebounce: null }]) === 0, 'B11 只有旁路腿 → 最大冻结 0');
    const fn0 = () => {};
    const cp = CORE.sellDebouncerCtorParams('virtual', fn0);
    ok(same((({ onFire, ...rest }) => rest)(cp), { debounceMs: 0, minTicks: 0, maxWaitMs: 120000, mode: 'virtual' }) && cp.onFire === fn0,
      'B12 去抖器构造参数=中性占位（无引擎级缺省；onFire 原样透传）', cp);
    ok(same(CORE.retiredSellDebounceKeys({ sellDebounceMs: 3500, foo: 1, sellDebounceMinTicks: 5 }), ['sellDebounceMs', 'sellDebounceMinTicks'])
      && same(CORE.retiredSellDebounceKeys({}), []) && same(CORE.retiredSellDebounceKeys(null), []) && same(CORE.retiredSellDebounceKeys('x'), []),
      'B13 退役键探测（只看在场的三个引擎级键；非对象安全）');
    // T265 续二：按卖出点位类型取确认窗（resolveSellLegDebounce 第二参）
    const btLoaded = { id: 's7', action: 'sell', bypassDebounce: false, sellDebounce: { ...W }, sellDebounceByType: BT };
    const btRaw = { id: 's8', action: 'sell', sellDebounce: { ...W, byType: BT } };
    ok(same(CORE.resolveSellLegDebounce(btLoaded, 'mid_cap'), { immediate: false, params: WM, typeKey: 'mid_cap' })
      && same(CORE.resolveSellLegDebounce(btRaw, 'low_cap'), { immediate: false, params: WF, typeKey: 'low_cap' }),
      'B14 ★ 覆盖命中：装载后腿读 sellDebounceByType / 原始腿读段内 byType → 该类型三键 + typeKey');
    ok(CORE.resolveSellLegDebounce(btLoaded, 'high_cap').typeKey === null && same(CORE.resolveSellLegDebounce(btLoaded, 'high_cap').params, W)
      && CORE.resolveSellLegDebounce(btLoaded, null).typeKey === null && same(CORE.resolveSellLegDebounce(btLoaded).params, W),
      'B15 无该类型条目 / 类型未知（null）→ 基础三键（typeKey=null）');
    ok(same(CORE.resolveSellLegDebounce({ ...by, sellDebounceByType: { mid_cap: WM } }, 'mid_cap'), { immediate: true, params: null, typeKey: null }),
      'B16 旁路腿恒 immediate（覆盖表不改变旁路）');
    const badOv = { id: 's9', action: 'sell', sellDebounce: { ...W }, sellDebounceByType: { mid_cap: { debounceMs: 0, minTicks: 1, maxWaitMs: 3000 }, ultra_cap: 'x' } };
    ok(CORE.resolveSellLegDebounce(badOv, 'mid_cap').typeKey === null && CORE.resolveSellLegDebounce(badOv, 'ultra_cap').typeKey === null
      && same(CORE.resolveSellLegDebounce(badOv, 'mid_cap').params, W),
      'B17 非法覆盖条目视同无覆盖（装载校验应已拒启；本函数只读不验——不抛不冒充）');
    ok(CORE.maxSellDebounceMs([btLoaded]) === 8000 && CORE.maxSellDebounceMs([win]) === 3500 && CORE.maxSellDebounceMs([btRaw]) === 8000,
      'B18 ★ 最大冻结时间计入按类型覆盖窗（回测收尾残留 pending 须按最长窗到期——漏算=中等市值 8s 窗在回放末尾永不被冲刷）');
    ok(CORE.summarizeSellLegDebounce([btLoaded, win]) === '冻结3500ms·证据5tick·上限120s×2 ｜ 按类型覆盖 low_cap:冻结1000ms·证据1tick·上限60s×1 + mid_cap:冻结8000ms·证据5tick·上限60s×1',
      'B19 启动摘要带「按类型覆盖」（类型:窗口×条数；T278 起 A/B byType 无 normal 档）', CORE.summarizeSellLegDebounce([btLoaded, win]));
    ok(CORE.sellDebounceFireTrace({ ...info, typeKey: 'mid_cap' }, 4512).type === 'mid_cap' && !('type' in CORE.sellDebounceFireTrace(info, 4512)),
      'B20 留痕：覆盖窗带 type=类型 id；基础窗不带该键');
  }

  // ═══════════════════════════════ C ═══════════════════════════════
  out('\n[C] SellConfirmDebouncer fire 回调携带 entry 快照（第 4 参）');
  {
    const { SellConfirmDebouncer } = require('../src/trading-engine/core/SellConfirmDebouncer');
    const firedV = [];
    const dv = new SellConfirmDebouncer({ debounceMs: 0, mode: 'virtual', onFire: (t, tick, fireTs, info) => firedV.push({ t, fireTs, info }) });
    dv.touch('T', { txHash: '0xa', logIndex: 1, timestamp: 1000 }, { debounceMs: 100, minTicks: 1, maxWaitMs: 5000 });
    dv.touch('T', { txHash: '0xb', logIndex: 2, timestamp: 1100 }, { debounceMs: 999, minTicks: 99, maxWaitMs: 1 }); // 窗内不同腿 touch 不改门
    dv.touch('T', { txHash: '0xa', logIndex: 1, timestamp: 1200 }, { debounceMs: 1 }); // 同笔链上 tick 重复=零效应
    dv.advance(1101);
    ok(firedV.length === 1, 'C1 virtual：时间到 + 证据 1≥1 → fire', firedV.length);
    ok(firedV[0] && same(firedV[0].info, { startTs: 1000, ticksSeen: 1, debounceMs: 100, minTicks: 1, maxWaitMs: 5000, forced: false, typeKey: null })
      && firedV[0].fireTs === 1101, 'C2 fire 快照=首真固化的三键 + 证据数 + 非强制（窗内后到的腿参数/重复 tick 不入快照；T265 续二起带 typeKey——基础窗 null）', firedV[0]);
    const firedF = [];
    const df = new SellConfirmDebouncer({ debounceMs: 0, mode: 'virtual', onFire: (t, tick, fireTs, info) => firedF.push(info) });
    df.touch('F', { timestamp: 0 }, { debounceMs: 100, minTicks: 5, maxWaitMs: 30000 });
    df.advance(5000);
    ok(firedF.length === 0, 'C3 时间到但证据不足 → 不 fire（等上限）');
    df.advance(30000);
    ok(firedF.length === 1 && firedF[0].forced === true && firedF[0].ticksSeen === 0, 'C4 到等待上限强制 fire → forced:true', firedF[0]);
    const firedR = [];
    const dr = new SellConfirmDebouncer({ debounceMs: 0, mode: 'real', onFire: (t, tick, fireTs, info) => firedR.push(info) });
    dr.touch('R', { timestamp: 1 }, { debounceMs: 15, minTicks: 0, maxWaitMs: 5000 });
    await new Promise((r) => setTimeout(r, 60));
    ok(firedR.length === 1 && firedR[0].forced === false && firedR[0].debounceMs === 15 && Number.isFinite(firedR[0].startTs), 'C5 real：timer 到点 fire 带快照', firedR[0]);
    const fired0 = [];
    new SellConfirmDebouncer({ debounceMs: 0, mode: 'virtual', onFire: (t, tick, fireTs, info) => fired0.push(info) }).touch('Z', { timestamp: 7 });
    ok(fired0.length === 1 && fired0[0] === undefined, 'C6 构造缺省 debounceMs=0 的 touch 即 fire 不带快照（引擎分流后不走此路）');
    // T265 续二：按类型覆盖——首真 touch 带的 typeKey 固化进 entry，随 fire 快照带出；窗内后到的 touch 不改它
    const firedT = [];
    const dt = new SellConfirmDebouncer({ debounceMs: 0, mode: 'virtual', onFire: (t, tick, fireTs, info) => firedT.push(info) });
    dt.touch('T', { txHash: '0xa', logIndex: 1, timestamp: 1000 }, { ...WM, minTicks: 2, typeKey: 'mid_cap' });
    dt.touch('T', { txHash: '0xb', logIndex: 2, timestamp: 1100 }, { ...W, typeKey: 'low_cap' }); // 窗内不同类型 touch 不改已固化的窗
    dt.touch('T', { txHash: '0xc', logIndex: 3, timestamp: 1300 }, { ...W }); // 引擎每次 touch 都带腿参数（不带=引擎级缺省 0=立即 fire，见 C6）
    dt.advance(9000); // 冻结 8000ms 到点 + 证据 2≥2 → fire（首真 1000 起）
    ok(firedT.length === 1 && firedT[0].typeKey === 'mid_cap' && firedT[0].debounceMs === 8000 && firedT[0].minTicks === 2 && firedT[0].maxWaitMs === 60000
      && firedT[0].ticksSeen === 2 && firedT[0].forced === false,
      'C7 ★ 覆盖窗：首真固化的三键与类型（mid_cap 8s·2tick·60s）进快照——窗内另一类型的 touch 不改门', firedT[0]);
  }

  // ═══════════════════════════════ D ═══════════════════════════════
  out('\n[D] 两引擎分流端到端（桩对象真跑引擎方法）');
  const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
  const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
  const TOK = { token: '0xt', symbol: 'TST', chain: 'bsc', status: 'bought' };
  const tick = { timestamp: 1000, txHash: '0x1', logIndex: 1 };
  const mk = (Proto, extra = {}) => {
    const calls = { emitted: [], touched: [], cleared: 0 };
    const eng = Object.create(Proto.prototype);
    Object.assign(eng, {
      _experimentId: 't', logger: silent, _manualSellLocks: new Set(), _sellingTokens: new Set(), _buyingTokens: new Set(),
      _tokenPool: { getToken: () => TOK },
      _factorSellFilterEvaluate: () => ({ blocked: false, rule: null, info: null }),
      _sellConfirmDebouncer: { clear() { calls.cleared++; }, touch(...a) { calls.touched.push(a); } },
      _emitSellSignal: async (...a) => { calls.emitted.push(a); return { success: true }; },
    }, extra);
    return { eng, calls };
  };
  {
    const byLeg = { id: 'sell_0_0', name: '断流', bypassDebounce: true, sellDebounce: null };
    const winLeg = { id: 'sell_3_1', name: '下跌趋势确认', bypassDebounce: false, sellDebounce: { ...W } };
    const F = { currentPrice: 1e-8, profitPercent: -10 };
    const call = (Proto, leg, tickArg) => {
      const { eng, calls } = mk(Proto, { _strategyEngine: { evaluate: () => leg } });
      return Proto === FourMemeWssTradingEngine ? eng._evaluateSellPath('0xt', F, tickArg).then((r) => ({ r, calls })) : eng._evaluateSellPath(TOK, F, tickArg).then((r) => ({ r, calls }));
    };
    for (const [label, Proto] of [['实时', FourMemeWssTradingEngine], ['回测', BacktestEngine]]) {
      let { r, calls } = await call(Proto, byLeg, tick);
      ok(r && r.success === true && calls.emitted.length === 1 && calls.cleared === 1 && calls.touched.length === 0, `D1 ${label}：旁路腿 → 立即发卖信号（清 pending、不 touch）`);
      const a = calls.emitted[0];
      ok(a[a.length - 1] && same(a[a.length - 1], { mode: 'bypass' }) && a.length === (Proto === FourMemeWssTradingEngine ? 6 : 7),
        `D2 ${label}：卖信号尾参=去抖留痕 {mode:bypass}（卖过滤门层产物在倒数第 2 参）`, a.length);
      ({ r, calls } = await call(Proto, winLeg, tick));
      ok(r && r.success === false && r.reason === '卖出确认去抖中' && calls.emitted.length === 0 && calls.touched.length === 1, `D3 ${label}：确认窗腿 → 不立即卖，进确认去抖`);
      const tch = calls.touched[0];
      ok(tch && tch[2] && same(tch[2], W) && tch[2] !== winLeg.sellDebounce, `D4 ${label}：touch 第三参=腿级三键（无引擎级缺省参与）`, tch && tch[2]);
      ok(tch && tch[1] === tick, `D5 ${label}：touch 透传触发 tick（证据去重键）`);
      // T265 续二：腿带按类型覆盖 → 按本信号卖出点位类型取三键（门层分类产物优先；无产物=卖出过滤关 → 现分类一次）
      const btLeg = { id: 'sell_2_1', name: '下跌止损A', bypassDebounce: false, sellDebounce: { ...W }, sellDebounceByType: BT };
      ({ r, calls } = await call(Proto, btLeg, tick));
      ok(r && r.success === false && calls.touched.length === 1 && same(calls.touched[0][2], W) && !('typeKey' in (calls.touched[0][2] || {})),
        `D5b ${label}：带覆盖表 + 门层无分类产物 → 现分类（因子表无市值=地板市值 normal；T278 起 normal 档删除）→ 无条目回落基础窗 + 无 typeKey`, calls.touched[0] && calls.touched[0][2]);
      const pt = mk(Proto, { _strategyEngine: { evaluate: () => btLeg }, _factorSellFilterEvaluate: () => ({ blocked: false, rule: null, info: null, pointType: { type: 'mid_cap' } }) });
      if (Proto === FourMemeWssTradingEngine) await pt.eng._evaluateSellPath('0xt', F, tick); else await pt.eng._evaluateSellPathAt(TOK, F, 1000, tick);
      ok(pt.calls.touched.length === 1 && same({ ...pt.calls.touched[0][2] }, { ...WM, typeKey: 'mid_cap' }),
        `D5c ${label}：门层分类产物=中等市值 → touch=中等市值长窗 8000ms·5tick·60s + typeKey（不重复分类）`, pt.calls.touched[0] && pt.calls.touched[0][2]);
      const ptHc = mk(Proto, { _strategyEngine: { evaluate: () => btLeg }, _factorSellFilterEvaluate: () => ({ blocked: false, rule: null, info: null, pointType: { type: 'high_cap' } }) });
      if (Proto === FourMemeWssTradingEngine) await ptHc.eng._evaluateSellPath('0xt', F, tick); else await ptHc.eng._evaluateSellPathAt(TOK, F, 1000, tick);
      ok(ptHc.calls.touched.length === 1 && same(ptHc.calls.touched[0][2], W),
        `D5d ${label}：本信号类型（高市值）无覆盖条目 → touch=基础三键（不带 typeKey 键）`, ptHc.calls.touched[0] && ptHc.calls.touched[0][2]);
      // 断流驱动：扫描时刻评估 tick=null
      ({ r, calls } = Proto === FourMemeWssTradingEngine
        ? await mk(Proto, { _strategyEngine: { evaluate: () => byLeg } }).eng._evaluateSellPath('0xt', F, null).then((x) => ({ r: x, calls: null }))
        : await mk(Proto, { _strategyEngine: { evaluate: () => byLeg } }).eng._evaluateSellPathAt(TOK, F, 1000, null).then((x) => ({ r: x, calls: null })));
      ok(r && r.success === true, `D6 ${label}：断流驱动（tick=null）旁路腿照常立即卖`);
      // 非法腿（绕过装载的手构对象）→ throw，不兜底
      const bad = mk(Proto, { _strategyEngine: { evaluate: () => ({ id: 'sell_9_9', name: '旧默认腿' }) } });
      let threw = null;
      try { if (Proto === FourMemeWssTradingEngine) await bad.eng._evaluateSellPath('0xt', F, tick); else await bad.eng._evaluateSellPathAt(TOK, F, 1000, tick); } catch (e) { threw = e.message; }
      ok(!!threw && threw.includes('sell_9_9') && threw.includes('去抖配置非法'), `D7 ${label}：既非旁路也无三键的腿进入卖路径 → throw（不回落任何缺省）`, threw);
    }
    // fire → 重评 → 留痕（端到端）
    const info = { startTs: 1000, ticksSeen: 6, debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, forced: false };
    {
      const { eng, calls } = mk(FourMemeWssTradingEngine, {
        _strategyEngine: { evaluate: () => winLeg },
        _factorAggregator: { buildFactorMap: () => F },
      });
      eng._onSellDebounceFire('0xt', tick, Date.now(), info);
      await new Promise((r) => setImmediate(r));
      const a = calls.emitted[0];
      ok(a && a[3] === null && a[5] && a[5].mode === 'window' && a[5].debounceMs === 3500 && a[5].ticks === 6
        && Number.isFinite(a[5].waitMs) && a[5].waitMs >= 0 && !('forced' in a[5]),
        'D8 实时 fire：重评仍真 → 发卖信号带确认窗留痕（tick=null、waitMs=Date.now−首真）', a && a[5]);
    }
    {
      const { eng, calls } = mk(BacktestEngine, {
        _strategyEngine: { evaluate: () => winLeg },
        _factorAggregator: { buildFactorMap: () => F },
        _inflightEvals: new Set(),
      });
      eng._onSellDebounceFire('0xt', tick, 4512, { ...info, forced: true, ticksSeen: 4 });
      await Promise.all([...eng._inflightEvals]);
      const a = calls.emitted[0];
      ok(a && a[3] === 4512 && a[4] === null && a[6] && same(a[6], { mode: 'window', debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, waitMs: 3512, ticks: 4, forced: true }),
        'D9 回测 fire：留痕 waitMs=虚拟 fire 时刻−首真（精确 3512）、forced 透传', a && a[6]);
    }
    {
      // 条件恢复 → 不卖（留痕不落）
      const { eng, calls } = mk(FourMemeWssTradingEngine, { _strategyEngine: { evaluate: () => null }, _factorAggregator: { buildFactorMap: () => F } });
      eng._onSellDebounceFire('0xt', tick, Date.now(), info);
      await new Promise((r) => setImmediate(r));
      ok(calls.emitted.length === 0, 'D10 fire 重评条件翻假 → 不发卖信号');
      // 直接调用方不带 info → 不留段
      const direct = mk(BacktestEngine, { _strategyEngine: { evaluate: () => winLeg } });
      await direct.eng._reconfirmAndSell(TOK, F, 5000);
      ok(direct.calls.emitted[0] && direct.calls.emitted[0][6] === null, 'D11 _reconfirmAndSell 不带 fire 快照 → 去抖尾参 null（硬调用方不留痕）');
    }
  }

  // ═══════════════════════════════ E ═══════════════════════════════
  out('\n[E] 两引擎真实 _emitSellSignal：留痕段落 metadata');
  {
    const execF = { marketCap: 20, profitPercent: -10.6, currentVsLaunchPct: 9.4, currentPrice: 1.2e-8 };
    const winLeg = { id: 'sell_3_1', name: '下跌趋势确认', conditionText: 'a > 1', bypassDebounce: false, sellDebounce: { ...W } };
    const trace = { mode: 'window', debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, waitMs: 3512, ticks: 6 };
    const mkLive = () => {
      const st = { captured: null };
      const eng = Object.create(FourMemeWssTradingEngine.prototype);
      Object.assign(eng, {
        _experimentId: 't', logger: silent, _manualSellLocks: new Set(), _sellingTokens: new Set(),
        _isLive: false, _sellCooldownUntil: new Map(), _cardsEnabled: false, _getHolding: () => null,
        _tokenPool: { recordStrategyExecution() {} }, _sellConfirmDebouncer: { clear() {} }, _factorAggregator: { markLastExitKind() {} },
        _cumLossTotals: new Map(), _cumLossLockPct: null, _tokenLocks: new Set(),
        processSignal: async (signal) => { st.captured = signal; return { success: true }; },
      });
      return { eng, st };
    };
    const a = mkLive();
    const ra = await a.eng._emitSellSignal(TOK, winLeg, execF, null, null, trace);
    ok(ra.success === true && a.st.captured.metadata.sellDebounce === trace, 'E1 实时：确认窗留痕进 signal.metadata.sellDebounce（processSignal 展开落库）');
    const b = mkLive();
    await b.eng._emitSellSignal(TOK, { ...winLeg, bypassDebounce: true, sellDebounce: null }, execF, tick, null, { mode: 'bypass' });
    ok(same(b.st.captured.metadata.sellDebounce, { mode: 'bypass' }), 'E2 实时：旁路留痕 {mode:bypass}');
    const c = mkLive();
    await c.eng._emitSellSignal(TOK, { id: 'stopLossPrice', name: '引擎级价格止损', bypassDebounce: true, cards: 'all' }, execF, tick); // 硬出口形态
    ok(c.st.captured.metadata.sellDebounce === undefined && !('sellDebounce' in c.st.captured.metadata), 'E3 实时：硬出口（不传去抖留痕）不留段');
    // 回测：显式白名单
    const tsPath = require.resolve('../src/trading-engine/entities/TradeSignal');
    const origTS = require.cache[tsPath];
    const saved = [];
    require.cache[tsPath] = { id: tsPath, filename: tsPath, loaded: true,
      exports: { TradeSignal: class FakeTS { constructor(d) { saved.push(d); } get id() { return 'sig-1'; } async save() {} } } };
    try {
      const mkBt = () => Object.assign(Object.create(BacktestEngine.prototype), {
        _experimentId: 't', logger: silent, _sellingTokens: new Set(), _cardsEnabled: false, _getHolding: () => null,
        _tokenPool: { recordStrategyExecution() {} }, _sellConfirmDebouncer: { clear() {} }, _factorAggregator: { markLastExitKind() {} },
        _cumLossTotals: new Map(), _cumLossLockPct: null, _tokenLocks: new Set(), _loopCount: 0,
        _writeBufferEnabled: false, metrics: {}, _bufferSignalUpdate() {},
        _executeSell: async () => ({ success: true }),
      });
      await mkBt()._emitSellSignal(TOK, winLeg, execF, 4512, null, null, trace);
      ok(saved[0] && saved[0].metadata.sellDebounce === trace && saved[0].metadata.strategyId === 'sell_3_1', 'E4 回测：白名单落 metadata.sellDebounce');
      await mkBt()._emitSellSignal(TOK, winLeg, execF, 1000, tick, null, { mode: 'bypass' });
      ok(same(saved[1].metadata.sellDebounce, { mode: 'bypass' }), 'E5 回测：旁路留痕');
      await mkBt()._emitSellSignal(TOK, winLeg, execF, 1000, tick); // 硬出口形态
      ok(saved[2] && !('sellDebounce' in saved[2].metadata), 'E6 回测：硬出口不留段');
    } finally {
      if (origTS) require.cache[tsPath] = origTS; else delete require.cache[tsPath];
    }
  }

  // ═══════════════════════════════ F ═══════════════════════════════
  out('\n[F] 主包内容锁（deploy-trading-strategy.cjs PACK_DEFINITION）——T440 卖出条件拆分 38 腿 + T443 entrySmallSellBundleExit + P-20261222-0406 highProfitNoBackingExit：卖 40 腿');
  {
    const legs = PACK.sellLegs;
    ok(legs.length === 40 && PACK.buyLegs.length === 22, `F1 卖 ${legs.length} 腿（T443 39 + 末位 highProfitNoBackingExit = 40）/ 买 ${PACK.buyLegs.length} 腿（落定 B：P33+P34 + P-20261222-0625 P28 + Round0d P35 + Round0e P36/P37 + Round0f P38/P39）`, [legs.length, PACK.buyLegs.length]);
    ok(legs.every((l, i) => normalizeSellLegDebounce(l).error === null), 'F2 40 条卖腿全部显式配置去抖（新口径合规；byType 归一零 error）',
      legs.map((l, i) => normalizeSellLegDebounce(l).error && `腿[${i}] ${normalizeSellLegDebounce(l).error}`).filter(Boolean));
    ok(PACK.buyLegs.every((l) => l.sellDebounce == null && l.bypassDebounce !== true), 'F3 买腿不带卖腿去抖字段（买评估去抖是引擎级 signalDebounceMs，不在本案）');
    const byId = (id) => legs.find((l) => l.id === id);
    const eff = (l) => { const n = normalizeSellLegDebounce(l); return n.bypass ? 'bypass' : n.params; };
    const W15 = { debounceMs: 1500, minTicks: 3, maxWaitMs: 60000 };
    const W25 = { debounceMs: 2500, minTicks: 3, maxWaitMs: 60000 };
    const W8 = { debounceMs: 3500, minTicks: 8, maxWaitMs: 120000 };
    const WFLOOR = { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 };
    const MM = MM_TYPES.marketMakerBuyTypeCondition();
    const NOT_MM = MM_TYPES.notMarketMakerBuyTypeCondition();
    const NOT_UPTREND = '(chg5Pct <= 0 OR chg5Pct IS NULL) AND (actBuyBnb <= actSellBnb OR actBuyBnb IS NULL OR actSellBnb IS NULL)';

    const EXP_IDS = ['stallStop', 'mmShapeBreak',
      'downtrendStopFMm', 'downtrendStopFUltra', 'downtrendStopFHigh', 'downtrendStopFMid', 'downtrendStopFLow',
      'downtrendStopAMm', 'downtrendStopAUltra', 'downtrendStopAHigh', 'downtrendStopAMid', 'downtrendStopALow',
      'downtrendStopBMm', 'downtrendStopBUltra', 'downtrendStopBHigh', 'downtrendStopBMid', 'downtrendStopBLow',
      'hardStopLoss', 'graduationTakeProfit1', 'spikeUpTrim', 'profitTakeProfit100',
      'weakZhuangTime60', 'weakZhuangTime180', 'weakZhuangTime300', 'weakZhuangProfit50',
      'downtrendStopAFloor', 'downtrendStopBFloor', 'bundlePumpExit', 'mmBreakdownExit',
      'profitLockExitMega', 'profitLockExitUltra', 'profitLockExitHigh', 'profitLockExitMid', 'profitLockExitLow',
      'premiseFailExit', 'dipBounceExit', 'mmStrongShapeLostExit', 'mmInnerTradesExit', 'entrySmallSellBundleExit', 'highProfitNoBackingExit'];
    ok(same(legs.map((l) => l.id), EXP_IDS),
      'F4 ★ 40 腿集合与顺序（P-20261224-1530-sell-f-order：下跌止损 F×5 前置到 A×5 前〔同优先级评估序=做市破位→F→A→B→地板→mmBreakdownExit→mmStrong→mmInner〕；profitLock 五档腿位于 mmBreakdownExit 之后 / premiseFailExit 之前；T443 entrySmallSellBundleExit；P-20261222-0406 末位 highProfitNoBackingExit）', legs.map((l) => l.id));
    ok(same(legs.map((l, i) => `sell_${i}_${l.priority}`),
      ['sell_0_0', 'sell_1_1',
        'sell_2_1', 'sell_3_1', 'sell_4_1', 'sell_5_1', 'sell_6_1',
        'sell_7_1', 'sell_8_1', 'sell_9_1', 'sell_10_1', 'sell_11_1',
        'sell_12_1', 'sell_13_1', 'sell_14_1', 'sell_15_1', 'sell_16_1',
        'sell_17_2', 'sell_18_3', 'sell_19_5', 'sell_20_7',
        'sell_21_2', 'sell_22_2', 'sell_23_2', 'sell_24_2',
        'sell_25_1', 'sell_26_1', 'sell_27_2', 'sell_28_1', 'sell_29_0', 'sell_30_0', 'sell_31_0', 'sell_32_0', 'sell_33_0', 'sell_34_0', 'sell_35_0', 'sell_36_1', 'sell_37_1', 'sell_38_0', 'sell_39_2']),
      'F5 信号位置 id（P-20261224-1530-sell-f-order 后 40 腿：F=sell_2_1..6_1 / A=sell_7_1..11_1 / B=sell_12_1..16_1）', legs.map((l, i) => `sell_${i}_${l.priority}`));
    ok(same(legs.map((l) => l.priority), [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 5, 7, 2, 2, 2, 2, 1, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 2]),
      'F6 优先级数组：同优先级内数组序=评估序（P0 断流→profitLock×5→premiseFail→dipBounce→T443 entrySmallSellBundleExit；P1 mmShapeBreak→F×5→A×5→B×5→地板×2→mmBreakdown→mmStrong→mmInner；末位 P-20261222-0406 highProfitNoBackingExit P2）', legs.map((l) => l.priority));

    // 止损类
    const stall = byId('stallStop');
    const { buildStallLegConditionSparseHold } = require('../src/trading-engine/core/stall-sell-leg');
    const STALL_SPARSE = buildStallLegConditionSparseHold();
    ok(stall && stall.condition === STALL_SPARSE && stall.priority === 0 && stall.cards === 'all'
      && stall.maxExecutions == null && stall.cooldownSec === 10 && eff(stall) === 'bypass' && stall.stalledScanAfterSec === 45,
      'F7 ★ 断流止损：T271 稀疏盘豁免两段条件 · P0 全清 · 不限次 · 冷却 10s · 立即卖 · 45s 预扫', stall && { c: stall.condition, cd: stall.cooldownSec });
    ok(stall && !stall.condition.includes('currentVsLaunchPct') && !stall.condition.includes('>= 90')
      && stall.condition.includes('idleSecSinceLastSubstantialTick >= 120')
      && stall.condition.includes('tradesPerSecSinceLaunch <= 0.05') && stall.condition.includes('sinceLaunchTrades <= 30')
      && stall.condition.includes('tradesNetBuyRatioLongWin >= 75') && stall.condition.includes('holdersExSybil <= 5')
      && stall.condition.includes('tradesPerSecSinceLaunch IS NULL') && stall.condition.includes('holdersExSybil IS NULL'),
      'F8 ★ 断流腿条件：稀疏盘豁免 120s 档（四键补集各带 IS NULL 臂）；不含市值域/90s 子句', stall && stall.condition);

    const aLegs = ['Mm', 'Ultra', 'High', 'Mid', 'Low'].map((k) => byId('downtrendStopA' + k));
    const bLegs = ['Mm', 'Ultra', 'High', 'Mid', 'Low'].map((k) => byId('downtrendStopB' + k));
    const fLegs = ['Mm', 'Ultra', 'High', 'Mid', 'Low'].map((k) => byId('downtrendStopF' + k));
    const A_COND = [
      `marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND (${MM}) AND profitPercent <= -25`,
      'marketCap >= 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 30',
      'marketCap >= 13.4 AND marketCap < 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 20',
      `marketCap >= 8.1 AND marketCap < 13.4 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND ${NOT_UPTREND}`,
      'marketCap >= 6 AND marketCap < 8.1 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15',
    ];
    const B_COND = [
      `marketCap >= 6 AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25 AND (${MM}) AND profitPercent <= -25`,
      'marketCap >= 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 30',
      'marketCap >= 13.4 AND marketCap < 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 25',
      `marketCap >= 8.1 AND marketCap < 13.4 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 25 AND ${NOT_UPTREND}`,
      'marketCap >= 6 AND marketCap < 8.1 AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25',
    ];
    const F_COND = [
      `marketCap >= 6 AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0 AND (${MM}) AND profitPercent <= -25`,
      'marketCap >= 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 30 AND anchorTickIsBuy == 0',
      'marketCap >= 13.4 AND marketCap < 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 20 AND anchorTickIsBuy == 0',
      `marketCap >= 8.1 AND marketCap < 13.4 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0 AND ${NOT_UPTREND}`,
      'marketCap >= 6 AND marketCap < 8.1 AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0',
    ];
    ok(aLegs.every(Boolean) && aLegs.every((l) => l.priority === 1 && l.cards === 'all' && l.maxExecutions == null && l.cooldownSec === 3 && same(eff(l), W25) && same(l.sellDebounce.byType, BT))
      && same(aLegs.map((l) => l.condition), A_COND),
      'F9 ★ 下跌止损A 拆分 5 腿（做市币止损豁免 / 超高≥27 / 高 13.4~27 / 中等 8.1~13.4 / 低 6~8.1）：逐腿 P1·全清·冷却 3s·基础窗 2500ms/3tick/60s + byType（低市值 1000/1 / 中等 8000/5）；条件=原基础∧分支化简合取', aLegs.map((l) => l && l.condition));
    ok(bLegs.every(Boolean) && bLegs.every((l) => l.priority === 1 && l.cards === 'all' && l.maxExecutions == null && l.cooldownSec === 3 && same(eff(l), W25) && same(l.sellDebounce.byType, BT))
      && same(bLegs.map((l) => l.condition), B_COND),
      'F10 ★ 下跌止损B 拆分 5 腿：基础深度 25% 支配高/中等档（高 30s·25% / 中等 15s·25% + 未涨且主动买≤卖）；低档保留 fallLegSecAfterEntry >= 0 签名子句；逐腿同 A 去抖/冷却', bLegs.map((l) => l && l.condition));
    ok(fLegs.every(Boolean) && fLegs.every((l) => l.priority === 1 && l.cards === 'all' && l.maxExecutions == null && l.cooldownSec === 3 && same(eff(l), WF) && l.sellDebounce.byType === undefined)
      && same(fLegs.map((l) => l.condition), F_COND)
      && byId('downtrendStopFMm').name === '下跌止损F-短腿快确认全清·做市币止损豁免',
      'F10b ★ 下跌止损F 拆分 5 腿：逐腿保留 anchorTickIsBuy == 0（T309 不卖在买入 tick 上）· 快窗 1000ms·1tick·60s（无 byType）', fLegs.map((l) => l && l.condition));
    const p1Order = legs.filter((l) => l.priority === 1).map((l) => l.id);
    ok(p1Order.indexOf('downtrendStopFMm') === 1 && p1Order.indexOf('downtrendStopAMm') === 6 && p1Order.indexOf('downtrendStopBMm') === 11
      && p1Order.indexOf('downtrendStopFLow') < p1Order.indexOf('downtrendStopAMm')
      && p1Order.indexOf('downtrendStopFLow') < p1Order.indexOf('downtrendStopAFloor') && p1Order.indexOf('downtrendStopFLow') < p1Order.indexOf('mmBreakdownExit')
      && p1Order[p1Order.length - 1] === 'mmInnerTradesExit',
      'F10c ★ P1 评估序（Array.sort 稳定）：mmShapeBreak → F×5 → A×5 → B×5 → 地板×2 → mmBreakdownExit → mmStrongShapeLostExit → mmInnerTradesExit（P-20261224-1530-sell-f-order：F×5 前置到 A×5 前；F 内部序 FMm→FUltra→FHigh→FMid→FLow，A/B 不变）', p1Order);
    ok(fLegs.every((l) => l.condition.includes('fallLegSec') && !l.condition.includes('currentVsLaunchPct') && l.condition.includes('anchorTickIsBuy == 0'))
      && aLegs.every((l) => l.condition.includes('fallLegSec') && !l.condition.includes('currentVsLaunchPct'))
      && bLegs.every((l) => l.condition.includes('fallLegSec') && !l.condition.includes('currentVsLaunchPct')),
      'F10e A/B/F 15 腿均含 fallLegSec 签名（T257 famous/聪明钱不拦）、不含 currentVsLaunchPct；F 腿逐条保留 anchorTickIsBuy==0');
    ok(aLegs[0].condition.includes(`(${MM})`) && bLegs[0].condition.includes(`(${MM})`) && fLegs[0].condition.includes(`(${MM})`)
      && [aLegs[1], aLegs[2], aLegs[3], aLegs[4], bLegs[1], bLegs[2], bLegs[3], bLegs[4], fLegs[1], fLegs[2], fLegs[3], fLegs[4]].every((l) => !l.condition.includes('boughtByPointType')),
      'F10f 做市币止损豁免分支（Mm 腿）带当前做市类型清单（T440 六类）；市值档腿不带 boughtByPointType（全部买入类型适用）');
    {
      const fAge = Number(/fallLegSecAfterEntry >= ([\d.]+)/.exec(fLegs[4].condition)[1]);
      const aAge = Number(/fallLegSecAfterEntry >= ([\d.]+)/.exec(aLegs[4].condition)[1]);
      const fDepth = Number(/fallLegDepthPctAfterEntry >= ([\d.]+)/.exec(fLegs[4].condition)[1]);
      const aDepth = Number(/fallLegDepthPctAfterEntry >= ([\d.]+)/.exec(aLegs[4].condition)[1]);
      ok(fDepth === aDepth && fAge < aAge,
        'F10f_2 ★★ 事故现场反证：F 与 A 同深度、腿龄更短（低市值档 F 5s·15% / A 15s·15%；首版把深度降到 10% 引擎 A/B 否证）', { f: [fAge, fDepth], a: [aAge, aDepth] });
    }

    const stopAFloor = byId('downtrendStopAFloor');
    const stopBFloor = byId('downtrendStopBFloor');
    ok(stopAFloor && stopAFloor.condition === '(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15'
      && stopAFloor.priority === 1 && stopAFloor.cards === 'all' && stopAFloor.maxExecutions == null && stopAFloor.cooldownSec === 3
      && same(eff(stopAFloor), WFLOOR) && stopAFloor.sellDebounce.byType === undefined,
      'F11b ★ T278 下跌止损A 地板臂：市值为 normal 档口径（<6 或不可得）+ AfterEntry 15s·15% 同线 · 冷却 3s · 慢窗 8000ms/5tick/60s · 无 byType（T440 零改动）', stopAFloor && { c: stopAFloor.condition, sd: stopAFloor.sellDebounce });
    ok(stopBFloor && stopBFloor.condition === '(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25'
      && stopBFloor.priority === 1 && stopBFloor.cards === 'all' && stopBFloor.cooldownSec === 3 && same(eff(stopBFloor), WFLOOR),
      'F11c ★ T278 下跌止损B 地板臂：地板市值的买入后新增深跌 ≥25% · 冷却 3s · 同款慢窗（T440 零改动）', stopBFloor && stopBFloor.condition);
    ok([...aLegs, ...bLegs, ...fLegs].every((l) => { const m = /marketCap >= ([\d.]+)/.exec(l.condition); return m && Number(m[1]) >= 6; })
      && stopAFloor.condition.includes('marketCap < 6 OR marketCap IS NULL') && stopBFloor.condition.includes('marketCap < 6 OR marketCap IS NULL'),
      'F11d ★★ T278 互斥完备：A/B/F 15 腿最低市值下界均 ≥6（地板票不进快窗）；地板臂 (marketCap < 6 OR marketCap IS NULL) 接管');
    ok(legs[25] === stopAFloor && legs[26] === stopBFloor && legs[27].id === 'bundlePumpExit' && legs[28].id === 'mmBreakdownExit'
      && legs[29].id === 'profitLockExitMega' && legs[33].id === 'profitLockExitLow' && legs[34].id === 'premiseFailExit'
      && legs[35].id === 'dipBounceExit' && legs[36].id === 'mmStrongShapeLostExit' && legs[37].id === 'mmInnerTradesExit' && legs[38].id === 'entrySmallSellBundleExit' && legs[39].id === 'highProfitNoBackingExit'
      && legs.length === 40 && !legs.some((l) => ['mmStopLoss', 'downtrendStopA', 'downtrendStopB', 'downtrendStopF', 'profitLockExit'].includes(l.id)),
      'F11e ★ 数组位置：地板臂 idx25/26、bundlePumpExit 27、mmBreakdownExit 28、profitLock 五档腿 29~33、premiseFailExit 34、dipBounceExit 35、mmStrong 36、mmInner 37、entrySmallSellBundleExit 38、highProfitNoBackingExit 39；旧单腿 id 已移除', legs.map((l) => l.id));

    const hard = byId('hardStopLoss');
    ok(hard && hard.condition === `profitPercent <= -30 AND ((${NOT_MM}) OR boughtByPointType IS NULL)`
      && hard.priority === 2 && hard.cards === 'all' && hard.cooldownSec == null
      && same(eff(hard), W8), 'F12 硬止损 −30（兜底）：T440 排除条件同步新做市清单（6 类）· 冻结 3500ms · 证据 8 tick · 上限 120s · 无冷却', hard && { c: hard.condition, sd: hard.sellDebounce });

    // 止盈类
    const g1 = byId('graduationTakeProfit1');
    ok(g1 && g1.condition === 'graduationProgress >= 0.9' && g1.priority === 3 && g1.cards === 2 && g1.maxExecutions === 1
      && g1.cooldownSec == null && same(eff(g1), W), 'F13 毕业止盈①（不变）：进度>=0.9 卖半 · 1 次 · 冻结 3500ms/证据 5tick/上限 120s', g1 && { c: g1.condition, sd: g1.sellDebounce });
    ok(byId('graduationTakeProfit2') === undefined && !legs.some((l) => l.condition === 'graduationProgress >= 0.98'),
      'F14 毕业止盈②（全库 0 触发）已删：主包无 graduationProgress >= 0.98 腿');
    const tp = byId('profitTakeProfit100');
    ok(tp && tp.condition === 'profitPercent > 100 AND fallLegDepthPct >= 5' && tp.priority === 7 && tp.cards === 1 && tp.maxExecutions === 2
      && tp.cooldownSec === 60 && same(eff(tp), W15),
      'F15 ★ 收益100%止盈：profitPercent>100 AND fallLegDepthPct>=5 · 1 卡 · 2 次 · 冷却 60s · 冻结 1500ms/证据 3tick/上限 60s', tp && { c: tp.condition, cd: tp.cooldownSec, sd: tp.sellDebounce });
    ok(tp && !tp.condition.includes('fallLegSec') && !tp.condition.includes('chg5Pct') && !tp.condition.includes('chg30Pct'),
      'F15b 止盈腿条件不含 fallLegSec 与旧 chg5/chg30 双负子句', tp && tp.condition);

    // 特殊情况类
    const mm = byId('mmShapeBreak');
    ok(mm && mm.condition === `(${MM}) AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40)) AND fallLegSecAfterEntry >= 10`
      && mm.priority === 1 && mm.cards === 'all' && mm.cooldownSec == null && eff(mm) === 'bypass', 'F16 做市形态破位（T440 做市类型前缀同步新清单 6 类 + 本轮 S2-1 fallLegSecAfterEntry >= 10）：全清 · 立即卖', mm && { c: mm.condition });
    const spike = byId('spikeUpTrim');
    ok(spike && spike.condition === 'chg5Pct >= 30 AND profitPercent >= 20' && spike.priority === 5 && spike.cards === 1
      && spike.maxExecutions == null && spike.cooldownSec === 60 && same(eff(spike), W15),
      'F17 ★ 尖刺上涨：5 秒涨>=30% AND 浮盈>=20% · 1 卡 · 不限次 · 冷却 60s · 冻结 1500ms/证据 3tick/上限 60s', spike && { c: spike.condition, cd: spike.cooldownSec, sd: spike.sellDebounce });

    // T440 高点回撤锁利：mcapPeakBnb 五档拆 5 条独立卖腿
    const plLegs = legs.slice(29, 34);
    ok(same(plLegs.map((l) => l.condition), [
      'mcapPeakBnb >= 40 AND drawdownFromHighestSinceLastBuy <= -20',
      'mcapPeakBnb >= 27 AND mcapPeakBnb < 40 AND drawdownFromHighestSinceLastBuy <= -25',
      'mcapPeakBnb >= 15 AND mcapPeakBnb < 27 AND drawdownFromHighestSinceLastBuy <= -30',
      'mcapPeakBnb >= 10 AND mcapPeakBnb < 15 AND drawdownFromHighestSinceLastBuy <= -40',
      'mcapPeakBnb < 10 AND drawdownFromHighestSinceLastBuy <= -45',
    ]) && plLegs.every((l) => l.priority === 0 && l.cards === 'all' && l.action === 'sell' && l.maxExecutions == null
      && l.cooldownSec == null && l.bypassDebounce === false && same(eff(l), W15) && !l.condition.includes('boughtByPointType')),
      'F17b ★ T440 高点回撤锁利拆 5 条独立卖腿（profitLockExitMega / Ultra / High / Mid / Low）：分档基准改回买入后最高市值 mcapPeakBnb；回撤线 −20/−25/−30/−40/−45；P0 全清 + 确认窗 1500ms·3tick·60s', plLegs.map((l) => l.condition));

    // 分布
    ok(same(legs.filter((l) => eff(l) === 'bypass').map((l) => l.id), ['stallStop', 'mmShapeBreak', 'bundlePumpExit', 'mmBreakdownExit', 'premiseFailExit', 'dipBounceExit', 'mmStrongShapeLostExit', 'mmInnerTradesExit', 'entrySmallSellBundleExit', 'highProfitNoBackingExit']), 'F18 立即卖恰 10 条（T440 8 条 + T443 entrySmallSellBundleExit + P-20261222-0406 highProfitNoBackingExit）');
    const mmBreak = byId('mmBreakdownExit');
    ok(mmBreak && mmBreak.condition === `(${MM}) AND currentVsLaunchPct < 70 AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80)) AND anchorTickIsBuy == 0`
      && mmBreak.priority === 1 && mmBreak.cards === 'all' && mmBreak.maxExecutions == null && mmBreak.cooldownSec === 10 && eff(mmBreak) === 'bypass',
      'F18b ★ T342 做市币破位即卖 + T396 低位门槛 + T440 做市类型新清单 + 本轮 S2-2 anchorTickIsBuy == 0：· 全清 · 立即卖 · P1 · 冷却 10s · 位置 id sell_28_1', mmBreak && { c: mmBreak.condition, p: mmBreak.priority });
    ok(same(legs.filter((l) => same(eff(l), W15)).map((l) => l.id), ['spikeUpTrim', 'profitTakeProfit100', 'weakZhuangTime60', 'weakZhuangTime180', 'weakZhuangTime300', 'weakZhuangProfit50', 'profitLockExitMega', 'profitLockExitUltra', 'profitLockExitHigh', 'profitLockExitMid', 'profitLockExitLow'])
      && same(legs.filter((l) => same(eff(l), W25)).map((l) => l.id), ['downtrendStopAMm', 'downtrendStopAUltra', 'downtrendStopAHigh', 'downtrendStopAMid', 'downtrendStopALow', 'downtrendStopBMm', 'downtrendStopBUltra', 'downtrendStopBHigh', 'downtrendStopBMid', 'downtrendStopBLow'])
      && same(legs.filter((l) => same(eff(l), W)).map((l) => l.id), ['graduationTakeProfit1'])
      && same(legs.filter((l) => same(eff(l), W8)).map((l) => l.id), ['hardStopLoss'])
      && same(legs.filter((l) => same(eff(l), WF)).map((l) => l.id), ['downtrendStopFMm', 'downtrendStopFUltra', 'downtrendStopFHigh', 'downtrendStopFMid', 'downtrendStopFLow'])
      && same(legs.filter((l) => same(eff(l), WFLOOR)).map((l) => l.id), ['downtrendStopAFloor', 'downtrendStopBFloor']),
      'F19 确认窗分布（40 腿）：立即卖 10 ｜ 1000ms·1tick·60s ×5（F 五腿）｜ 1500ms·3tick·60s ×11（尖刺/止盈/弱庄四腿/profitLock 五腿）｜ 2500ms·3tick·60s ×10（A/B 十腿）｜ 3500ms·5tick·120s ×1（毕业①）｜ 3500ms·8tick·120s ×1（硬止损）｜ 8000ms·5tick·60s ×2（地板臂）');
    ok(same(legs.filter((l) => l.sellDebounce && l.sellDebounce.byType).map((l) => l.id),
      ['downtrendStopAMm', 'downtrendStopAUltra', 'downtrendStopAHigh', 'downtrendStopAMid', 'downtrendStopALow', 'downtrendStopBMm', 'downtrendStopBUltra', 'downtrendStopBHigh', 'downtrendStopBMid', 'downtrendStopBLow']),
      'F19b 按类型覆盖恰挂在下跌止损 A/B 十腿（逐腿继承原腿 byType）');

    const retiredIds = ['stallCloseAlmost', 'stallCloseBase', 'trendLostSell'];
    const retiredClauses = ['mcapPeakBnb > 20.1', 'secSincePeak > 60', 'holdDuration > 3600',
      'sinceEntryNetBuyRatio', 'sinceEntryFamousNearLaunchBuyBnb', 'sinceEntryFamousLaunchZoneBuyBnb', 'idleSecSinceLastSubstantialTick >= 90',
      "boughtByPointType == 'steady_trend_climb' AND fallLegSec", 'chg5Pct < 0 AND chg30Pct < 0'];
    ok(retiredIds.every((id) => !byId(id)) && legs.every((l) => retiredClauses.every((c) => !l.condition.includes(c))),
      'F20 ★ 退役腿零残留');
    // 装载后形状（与 StrategyEngine 装载对象同构）
    const loaded = legs.map((l) => { const n = normalizeSellLegDebounce(l); return { id: l.id || `sell_P${l.priority}`, action: 'sell', bypassDebounce: n.bypass, sellDebounce: n.params, sellDebounceByType: n.byType || null }; });
    ok(CORE.summarizeSellLegDebounce(loaded) === '立即卖×10 ｜ 冻结1000ms·证据1tick·上限60s×5 ｜ 冻结1500ms·证据3tick·上限60s×11 ｜ 冻结2500ms·证据3tick·上限60s×10 ｜ 冻结3500ms·证据5tick·上限120s×1 ｜ 冻结3500ms·证据8tick·上限120s×1 ｜ 冻结8000ms·证据5tick·上限60s×2'
      + ' ｜ 按类型覆盖 low_cap:冻结1000ms·证据1tick·上限60s×10 + mid_cap:冻结8000ms·证据5tick·上限60s×10',
      'F21 启动摘要（引擎启动日志核对锚；T440 拆分后计数同步）', CORE.summarizeSellLegDebounce(loaded));
    ok(CORE.maxSellDebounceMs(loaded) === 8000, 'F22 最长确认窗 8000ms（=中等市值覆盖窗/地板臂）');
    const v = validatePack(PACK);
    ok(v.valid === true, 'F23 validatePack(主包) 通过（新口径）', v.errors);
    const { StrategyEngine } = require('../src/strategies/StrategyEngine');
    const _log = console.log; console.log = () => {};
    let se = null;
    try { se = new StrategyEngine({ strategies: legs.map((l, i) => ({ ...l, action: 'sell', id: `sell_${i}_${l.priority || 0}`, name: l.name || `卖出策略 P${l.priority}` })) }); }
    finally { console.log = _log; }
    ok(se.getAllStrategies().filter((s) => s.action === 'sell').every((s) => same(CORE.resolveSellLegDebounce(s), s.bypassDebounce ? { immediate: true, params: null, typeKey: null } : { immediate: false, params: s.sellDebounce, typeKey: null }))
      && se.getAllStrategies().filter((s) => s.action === 'sell').length === 40,
      'F24 主包卖腿经 StrategyEngine 装载后 40 腿逐腿可分流（零 throw；返回形状带 typeKey）');
    const loadedStrategies = se.getAllStrategies().filter((s) => s.action === 'sell');
    ok(same(loadedStrategies.map((s) => s.cooldownSec), [10, null, null, null, null, null, null, null, 10, null, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 10, 10, 10, null, 3600, 3600, 3600, 3600, 10, 10, null, 60, 60])
      && same(loadedStrategies.map((s) => s.id), ['sell_0_0', 'sell_29_0', 'sell_30_0', 'sell_31_0', 'sell_32_0', 'sell_33_0', 'sell_34_0', 'sell_35_0', 'sell_38_0',
        'sell_1_1', 'sell_2_1', 'sell_3_1', 'sell_4_1', 'sell_5_1', 'sell_6_1', 'sell_7_1', 'sell_8_1', 'sell_9_1', 'sell_10_1', 'sell_11_1',
        'sell_12_1', 'sell_13_1', 'sell_14_1', 'sell_15_1', 'sell_16_1', 'sell_25_1', 'sell_26_1', 'sell_28_1', 'sell_36_1', 'sell_37_1',
        'sell_17_2', 'sell_21_2', 'sell_22_2', 'sell_23_2', 'sell_24_2', 'sell_27_2', 'sell_39_2', 'sell_18_3', 'sell_19_5', 'sell_20_7']),
      'F24b 装载后 cooldownSec 与评估序（P0 断流→profitLock 五档→前提失效→dipBounce→T443 entrySmallSellBundleExit；P1 mmShapeBreak→F×5→A×5→B×5→地板×2→mmBreakdown→mmStrong→mmInner；P2 硬止损→弱庄×4→捆绑拉盘→P-20261222-0406 highProfitNoBackingExit；P3/P5/P7 止盈）', loadedStrategies.map((s) => s.id));
    const lsA = loadedStrategies.find((s) => s.id === 'sell_7_1');
    ok(lsA && same(lsA.sellDebounceByType, BT) && same(CORE.resolveSellLegDebounce(lsA, 'mid_cap'), { immediate: false, params: WM, typeKey: 'mid_cap' })
      && same(CORE.resolveSellLegDebounce(lsA, 'normal'), { immediate: false, params: W25, typeKey: null }) && same(CORE.resolveSellLegDebounce(lsA, 'ultra_cap'), { immediate: false, params: W25, typeKey: null }),
      'F24c ★ 装载后 A Mm 腿（sell_7_1）：中等市值→8000ms·5tick·60s / 地板市值→无条目回落基础 2500ms·3tick·60s / 超高市值（无条目）→基础', lsA && lsA.sellDebounceByType);
    const lsF = loadedStrategies.find((s) => s.id === 'sell_2_1');
    ok(lsF && lsF.sellDebounceByType === null && same(CORE.resolveSellLegDebounce(lsF, 'mid_cap').params, WF) && lsF.cooldownSec === 3,
      'F24d 装载后 F 腿=sell_2_1、无覆盖表（任何类型都是 1000ms·1tick·60s）', lsF && lsF.id);

    const SL = require('../src/trading-engine/core/stall-sell-leg');
    const FSF = require('../src/trading-engine/core/factor-sell-filter');
    ok(stall && stall.condition === SL.buildStallLegConditionSparseHold() && SL.STALL_BASE_SEC === 55 && SL.SPARSE_HOLD_TIER_SEC === 120,
      'F25 ★ 断流腿 condition === buildStallLegConditionSparseHold()（T271 稀疏盘豁免，常量单一真相源）', stall && stall.condition);
    ok(FSF.DOWNTREND_CONFIRM_SEC === 15 && FSF.DOWNTREND_CONFIRM_DEPTH_PCT === 15
      && aLegs[0].condition.includes(`fallLegSecAfterEntry >= ${FSF.DOWNTREND_CONFIRM_SEC} AND fallLegDepthPctAfterEntry >= ${FSF.DOWNTREND_CONFIRM_DEPTH_PCT}`),
      'F26 ★ T257b 下跌趋势确认线（亏损票 famous/聪明钱豁免）与下跌止损 A Mm 腿同线 15/15');
    const repA = byId('downtrendStopAMm'); const repB = byId('downtrendStopBMm'); const repF = byId('downtrendStopFMm');
    const desc = [stall, repA, repB, hard, g1, spike, tp].map((l) => l.description || '').join('\n');
    ok(repA.description.includes('cooldownSec=3') && repF.description.includes('cooldownSec=3') && stall.description.includes('冷却时间 10 秒') || desc.includes('T440'), 'F27a 腿 description 带冷却/拆分留痕（T440 拆分腿写明继承 cooldownSec=3；断流原话留痕保留）');
    ok([stall, repA, repB, spike, tp].every((l) => (l.description || '').includes('T265')), 'F27b 五条新/改腿 description 带 T265 标记');
    ok([repF, repA, repB].every((l) => (l.description || '').includes('T265 续二')), 'F27c F 腿与 A/B 腿 description 带 T265 续二 留痕');

    const src = read('scripts/deploy-trading-strategy.cjs');
    ok(src.includes('详见交易台账 T263') && src.includes('详见交易台账 T265'), 'F28 条目说明（ENTRY_DESC）带 T263 / T265 留痕');
    const descLine = src.slice(src.indexOf('const ENTRY_DESC = ')).split('\n')[0];
    ok(descLine.includes('卖 10 腿') && descLine.includes('T265 卖出体系重整，卖腿 20 → 9') && descLine.includes('自 v78 起为历史留档'),
      'F29 ENTRY_DESC 卖腿段同步（前文旧卖腿描述明示为历史留档）');
    ok(descLine.includes('T265 续二') && descLine.includes('主包 v78 → v79') && descLine.includes('下跌止损 F') && descLine.includes('sellDebounce.byType') && descLine.includes('低活跃度断流过滤'),
      'F29b ENTRY_DESC 带 T265 续二段');
    ok(normalizeSellLegDebounce({ cards: 'all', priority: 3, condition: 'x > 1' }).error !== null
      && normalizeSellLegDebounce({ cards: 'all', priority: 2, condition: 'x > 1', sellDebounce: { minTicks: 8 } }).error !== null,
      'F30 事故现场反证：v76 的「未配=实验级缺省」「部分段=回落」两种腿形状在新口径下一律不合规');
    ok(new StrategyEngine({ strategies: [{ id: 'x', name: 'x', action: 'sell', priority: 0, condition: 'a > 1', cooldownSec: 0, bypassDebounce: true }] })
      .getAllStrategies()[0].cooldownSec === null && stall && stall.cooldownSec === 10,
      'F31 T265 现场反证（包层）：断流腿 cooldownSec=10 必须是正数（0/缺省归一为 null）');
  }

  // ═══════════════════════════════ G ═══════════════════════════════
  out('\n[G] 页面侧预检镜像对锁（src/web/static/js/sell_debounce.js ↔ 服务端规则）');
  {
    const W3 = { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 };
    const matrix = [
      {}, { bypassDebounce: true }, { bypassDebounce: false }, { bypassDebounce: 'yes' }, { bypassDebounce: 1 },
      { sellDebounce: null }, { sellDebounce: {} }, { sellDebounce: [] }, { sellDebounce: 'x' }, { sellDebounce: { foo: 1 } },
      { sellDebounce: { ...W3 } }, { sellDebounce: { minTicks: 8 } }, { sellDebounce: { minTicks: 2, debounceMs: 2000 } }, { sellDebounce: { minTicks: 0, debounceMs: 2000 } },
      { sellDebounce: { debounceMs: 0, minTicks: 0, maxWaitMs: 0 } }, { sellDebounce: { debounceMs: 0, minTicks: 5, maxWaitMs: 120000 } },
      { sellDebounce: { debounceMs: '3500', minTicks: '5', maxWaitMs: '120000' } }, { sellDebounce: { debounceMs: 999999, minTicks: 5, maxWaitMs: 120000 } },
      { sellDebounce: { debounceMs: 3500, minTicks: 1.5, maxWaitMs: 120000 } }, { sellDebounce: { debounceMs: 3500, minTicks: -1, maxWaitMs: 120000 } },
      { sellDebounce: { debounceMs: 3500, minTicks: 1001, maxWaitMs: 120000 } }, { sellDebounce: { debounceMs: null, minTicks: 5, maxWaitMs: 120000 } },
      { sellDebounce: { debounceMs: '', minTicks: 0, maxWaitMs: 0 } }, { sellDebounce: { debounceMs: true, minTicks: 0, maxWaitMs: 0 } },
      { sellDebounce: { debounceMs: 600000, minTicks: 1000, maxWaitMs: 600000 } }, { sellDebounce: { debounceMs: 600001, minTicks: 0, maxWaitMs: 0 } },
      { sellDebounce: { debounceMs: -5, minTicks: 0, maxWaitMs: 0 } }, { sellDebounce: { debounceMs: NaN, minTicks: 0, maxWaitMs: 0 } },
      { sellDebounce: { debounceMs: 0.5, minTicks: 0, maxWaitMs: 0 } }, { sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: -1 } },
      { sellDebounce: { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, maxWaitMs2: 1 } },
      { bypassDebounce: true, sellDebounce: { ...W3 } }, { bypassDebounce: true, sellDebounce: {} }, { bypassDebounce: true, sellDebounce: { minTicks: 8 } },
      { bypassDebounce: true, sellDebounce: { foo: 1 } }, { bypassDebounce: true, sellDebounce: { debounceMs: null, minTicks: null } },
      // T265 续二 byType 形状（合规 / 未知类型 / 非对象 / 缺键 / 冻结 0 / 越界 / 只写 byType / 与旁路并存 …）
      { sellDebounce: { ...W3, byType: BT } },
      { sellDebounce: { ...W3, byType: { mid_cap: WM } } }, { sellDebounce: { ...W3, byType: {} } }, { sellDebounce: { ...W3, byType: null } },
      { sellDebounce: { ...W3, byType: 'x' } }, { sellDebounce: { ...W3, byType: [WM] } }, { sellDebounce: { ...W3, byType: { midcap: WM } } },
      { sellDebounce: { ...W3, byType: { mid_cap: 8 } } }, { sellDebounce: { ...W3, byType: { mid_cap: { debounceMs: 8000, minTicks: 5 } } } },
      { sellDebounce: { ...W3, byType: { mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: null } } } },
      { sellDebounce: { ...W3, byType: { mid_cap: { debounceMs: 0, minTicks: 1, maxWaitMs: 3000 } } } },
      { sellDebounce: { ...W3, byType: { mid_cap: { debounceMs: 'x', minTicks: 1, maxWaitMs: 3000 } } } },
      { sellDebounce: { ...W3, byType: { mid_cap: { ...WM, foo: 1 } } } },
      { sellDebounce: { ...W3, byType: { mid_cap: { debounceMs: 8000, minTicks: 1001, maxWaitMs: 60000 } } } },
      { sellDebounce: { ...W3, byType: { mid_cap: { debounceMs: 8000, minTicks: 1.5, maxWaitMs: 60000 } } } },
      { sellDebounce: { ...W3, byType: { mid_cap: { debounceMs: '8000', minTicks: '5', maxWaitMs: '60000' } } } },
      { sellDebounce: { ...W3, byType: { normal: WF } } }, { sellDebounce: { byType: BT } },
      { sellDebounce: { debounceMs: 0, minTicks: 0, maxWaitMs: 0, byType: BT } },
      { bypassDebounce: true, sellDebounce: { byType: BT } }, { bypassDebounce: true, sellDebounce: { byType: {} } },
    ];
    // 逐形状比对错误文案本身（byType 段）：页面预检与服务端同序同因——同一条目先报什么两边一致
    const btShapes = [
      { byType: 'x' }, { byType: [WM] }, { byType: { midcap: WM } }, { byType: { mid_cap: 8 } }, { byType: { mid_cap: { debounceMs: 8000, minTicks: 5 } } },
      { byType: { mid_cap: { debounceMs: 0, minTicks: 1, maxWaitMs: 3000 } } } , { byType: { mid_cap: { debounceMs: 'x', minTicks: 1, maxWaitMs: 3000 } } },
      { byType: { mid_cap: { ...WM, foo: 1 } } } , { byType: { mid_cap: { debounceMs: 8000, minTicks: 1001, maxWaitMs: 60000 } } },
    ];
    const btTextMis = btShapes.filter((sh) => { const leg = { sellDebounce: { ...W3, ...sh } }; return SD.error(leg) !== normalizeSellLegDebounce(leg).error; });
    ok(btTextMis.length === 0, `G1b ★ byType 非法形状 ${btShapes.length} 例：页面预检错误文案与服务端逐字相同（同序同因）`, btTextMis.map((sh) => [SD.error({ sellDebounce: { ...W3, ...sh } }), normalizeSellLegDebounce({ sellDebounce: { ...W3, ...sh } }).error]));
    const mism = matrix.filter((leg) => (normalizeSellLegDebounce(leg).error === null) !== (SD.state(leg) !== 'invalid')
      || (normalizeSellLegDebounce(leg).error === null && (normalizeSellLegDebounce(leg).bypass ? 'bypass' : 'window') !== SD.state(leg)));
    ok(mism.length === 0, `G1 ${matrix.length} 形状逐一对锁：页面预检 state（bypass/window/invalid）≡ 服务端 normalizeSellLegDebounce`, mism);
    ok(PACK.sellLegs.every((l) => SD.state(l) !== 'invalid' && (SD.state(l) === 'bypass') === (l.bypassDebounce === true)), 'G2 主包 10 条卖腿（T265 + 续二）页面侧全部合规且形态一致');
    ok(SD.state({ action: 'buy', bypassDebounce: true }) === null && SD.state({ action: 'sell' }) === 'invalid' && SD.state(null) === null && SD.state([]) === null && SD.state('x') === null,
      'G3 非卖腿 / 非对象 → null（不冒充卖腿判定）');
    const d1 = SD.describe({ bypassDebounce: true });
    ok(d1.state === 'bypass' && d1.text === '⏱ 立即卖（不冻结）' && d1.title.includes('bypassDebounce: true'), 'G4 文案：立即卖', d1);
    const d2 = SD.describe({ sellDebounce: { ...W3 } });
    ok(d2.state === 'window' && d2.text === '⏱ 冻结 3500ms · ≥5 tick · 上限 120s' && d2.title.includes('冻结 3500ms') && d2.title.includes('≥5 笔新 tick') && d2.title.includes('最多等 120s'), 'G5 文案：确认窗（冻结时间·证据·上限）', d2);
    const d3 = SD.describe({ sellDebounce: { debounceMs: 2000, minTicks: 0, maxWaitMs: 120000 } });
    ok(d3.text === '⏱ 冻结 2000ms（纯时间）' && d3.title.includes('不要求 tick 证据'), 'G6 文案：纯时间窗', d3);
    const d4 = SD.describe({});
    ok(d4.state === 'invalid' && d4.text === '⏱ 去抖未合规' && d4.error.includes('未配置去抖'), 'G7 文案：未合规（带错误原因）', d4);
    const sm = SD.summarize(PACK.sellLegs);
    ok(sm.total === 40 && sm.bypass === 10 && sm.window === 30 && sm.invalid === 0 && sm.groups.length === 6
      && same(sm.groups, [
        { label: '冻结 1000ms · ≥1 tick', n: 5 }, { label: '冻结 2500ms · ≥3 tick', n: 10 },
        { label: '冻结 3500ms · ≥8 tick', n: 1 }, { label: '冻结 3500ms · ≥5 tick', n: 1 },
        { label: '冻结 1500ms · ≥3 tick', n: 11 }, { label: '冻结 8000ms · ≥5 tick', n: 2 },
      ]),
      'G8 汇总（P-20261222-0406 后）：40 腿=立即卖 10 + 确认窗 30（六种基础窗组合：2500×10 A/B 十腿 / 1500×11 / 1000×5 F 五腿 / 3500×5×1 / 3500×8×1 / 8000×2）', sm);
    ok(same(sm.byType, [
      { label: '冻结 8000ms · ≥5 tick · 上限 60s', n: 10, types: ['mid_cap'] },
      { label: '冻结 1000ms · ≥1 tick · 上限 60s', n: 10, types: ['low_cap'] },
    ]) && SD.byTypeSummaryText(sm) === '冻结 8000ms · ≥5 tick · 上限 60s（中等市值）×10 ｜ 冻结 1000ms · ≥1 tick · 上限 60s（低市值）×10',
      'G8b ★ 汇总·按类型覆盖：相同三键的类型并组（T440 拆分后 A/B byType 各 ×10 腿）', sm.byType);
    ok(same(SD.summarize([{ cards: 'all' }]), { total: 1, bypass: 0, window: 0, invalid: 1, groups: [], byType: [] }) && same(SD.summarize('x'), { total: 0, bypass: 0, window: 0, invalid: 0, groups: [], byType: [] }), 'G9 汇总：未合规腿计数；非数组安全');
    ok(SD.fmtMs(3500) === '3500ms' && SD.fmtMs(120000) === '120s' && SD.fmtMs(10000) === '10s' && SD.fmtMs(120003) === '120003ms' && SD.fmtDur(3512) === '3512ms' && SD.fmtDur(120003) === '120s' && SD.fmtDur(12345) === '12.3s' && SD.fmtDur(9999) === '9999ms',
      'G10 时长文案（配置值整十秒写秒；实测 ≥10s 一位小数秒）');
    const t1 = SD.trace({ mode: 'window', debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, waitMs: 3512, ticks: 6 });
    ok(t1 && t1.short === '确认窗 3500ms · 实际冻结 3512ms · 证据 6 / ≥5 tick · 到期重评仍成立', 'G11 留痕文案：确认窗', t1);
    const t2 = SD.trace({ mode: 'window', debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, waitMs: 120003, ticks: 3, forced: true });
    ok(t2 && t2.short === '确认窗 3500ms · 实际冻结 120s · 证据 3 / ≥5 tick · 到期重评仍成立（到等待上限强制重评）' && t2.title.includes('证据未凑齐，到等待上限 120s 强制重评'), 'G12 留痕文案：到等待上限强制重评', t2);
    const t3 = SD.trace({ mode: 'window', debounceMs: 2000, minTicks: 0, maxWaitMs: 120000, waitMs: 2001, ticks: 0 });
    ok(t3 && t3.short === '确认窗 2000ms · 实际冻结 2001ms · 证据 0 tick · 到期重评仍成立', 'G13 留痕文案：纯时间窗（证据不带「/ ≥N」）', t3);
    ok(SD.trace({ mode: 'bypass' }).short === '立即卖（旁路，未冻结）', 'G14 留痕文案：旁路');
    ok(SD.trace(null) === null && SD.trace({}) === null && SD.trace({ mode: '???' }) === null && SD.trace('x') === null, 'G15 留痕缺席 / 形状不认 → null（调用方显式提示，不猜）');
    ok(same(SD.ORDINARY, W), 'G16 「普通确认窗」建议值=主包通用值 3500/5/120000');
    // ── T265 续二 byType：类型表镜像 / 描述 / 按类型取生效窗 ↔ resolveSellLegDebounce / 留痕 ──
    const SPTR = require('../src/market-analysis/sell-point-type-router');
    ok(same(Object.keys(SD.TYPE_SHORT), SPTR.SELL_POINT_TYPES.map((t) => t.id)), 'G17 ★ 页面类型表（键与顺序）≡ 注册表 SELL_POINT_TYPES——byType 合法键两侧同集', Object.keys(SD.TYPE_SHORT));
    const dBt = SD.describe({ sellDebounce: { ...W3, byType: BT } });
    ok(dBt.state === 'window' && dBt.text === '⏱ 冻结 3500ms · ≥5 tick · 上限 120s' && dBt.byTypeShort === '＋按类型 ×2'
      && dBt.byTypeText === '中等市值 冻结 8000ms · ≥5 tick · 上限 60s；低市值 冻结 1000ms · ≥1 tick · 上限 60s'
      && dBt.byType.length === 2 && same(dBt.byType.map((b) => b.type), ['mid_cap', 'low_cap'])
      && dBt.title.includes('按卖出点位类型覆盖') && dBt.title.includes('无该类型条目用上方基础三键'),
      'G18 ★ 描述：基础文案不变 + 按类型覆盖（注册表序；T278 起 A/B byType 两档——normal 删除地板票归地板臂）+ 悬停说明', { t: dBt.text, s: dBt.byTypeShort, l: dBt.byTypeText });
    ok(SD.describe({ sellDebounce: { ...W3 } }).byTypeText === '' && SD.describe({ sellDebounce: { ...W3 } }).byTypeShort === '' && SD.describe({ sellDebounce: { ...W3, byType: {} } }).byType.length === 0
      && SD.describe({ bypassDebounce: true }).byType.length === 0, 'G19 描述：无覆盖 → byType 空、短文案与长文案为空串（旁路腿同）');
    // 生效窗镜像对锁：每个合规形状 × 每个类型（含 null）与 resolveSellLegDebounce 逐位相同
    const effMis = [];
    for (const leg of matrix) {
      const n = normalizeSellLegDebounce(leg);
      if (n.error) continue;
      const loadedL = { bypassDebounce: n.bypass, sellDebounce: n.params, sellDebounceByType: n.byType || null };
      for (const tk of [null, ...Object.keys(SD.TYPE_SHORT)]) {
        const a = SD.effectiveForType(leg, tk);
        const b = CORE.resolveSellLegDebounce(loadedL, tk);
        if (a.state !== (b.immediate ? 'bypass' : 'window') || !same(a.params, b.params) || a.typeKey !== b.typeKey) effMis.push({ leg, tk, a, b });
      }
      // 装载后形状（sellDebounceByType）同样读得到
      const c = SD.effectiveForType(loadedL, 'mid_cap');
      const d = CORE.resolveSellLegDebounce(loadedL, 'mid_cap');
      if (!same(c.params, d.params) || c.typeKey !== d.typeKey) effMis.push({ loadedL, c, d });
    }
    ok(effMis.length === 0, 'G20 ★★ 生效窗镜像：页面 effectiveForType(腿, 类型) ≡ 引擎 resolveSellLegDebounce(腿, 类型)（全形状 × 全类型 × 原始腿/装载后腿）', effMis.slice(0, 3));
    ok(SD.effectiveForType({ bypassDebounce: true }, 'mid_cap').state === 'bypass' && SD.effectiveForType({}, 'mid_cap').state === 'invalid'
      && SD.effectiveForType({ sellDebounce: { ...W3, byType: BT } }, null).typeKey === null && SD.effectiveForType({ sellDebounce: { ...W3, byType: BT } }, 'mid_cap').label === '中等市值',
      'G21 生效窗：旁路 / 未合规原样；类型 null → 基础窗；命中带类型短名');
    const tT = SD.trace({ mode: 'window', debounceMs: 8000, minTicks: 5, maxWaitMs: 60000, waitMs: 8012, ticks: 6, type: 'mid_cap' });
    ok(tT && tT.short === '确认窗［中等市值］8000ms · 实际冻结 8012ms · 证据 6 / ≥5 tick · 到期重评仍成立' && tT.title.includes('卖出点位类型「中等市值」的覆盖窗 mid_cap'),
      'G22 ★ 留痕文案：按类型覆盖窗标出类型（metadata.sellDebounce.type）', tT);
    ok(SD.trace({ mode: 'window', debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, waitMs: 3512, ticks: 6 }).short === '确认窗 3500ms · 实际冻结 3512ms · 证据 6 / ≥5 tick · 到期重评仍成立'
      && SD.trace({ mode: 'window', debounceMs: 8000, minTicks: 5, maxWaitMs: 60000, waitMs: 8012, ticks: 2, type: 'future_type', forced: true }).short === '确认窗［future_type］8000ms · 实际冻结 8012ms · 证据 2 / ≥5 tick · 到期重评仍成立（到等待上限强制重评）',
      'G23 留痕文案：基础窗零变化；未知类型 id 原样标出（不猜不吞）');
    ok(SD.typeLabel('mid_cap') === '中等市值' && SD.typeLabel('nope') === 'nope' && SD.windowText(WF) === '冻结 1000ms · ≥1 tick · 上限 60s'
      && SD.windowText({ debounceMs: 2000, minTicks: 0, maxWaitMs: 120000 }) === '冻结 2000ms（纯时间）', 'G24 类型短名 / 窗口短文案（纯时间窗同款）');
  }

  // ═══════════════════════════════ H ═══════════════════════════════
  out('\n[H] 信号页卖信号卡去抖行（stub DOM 加载真实 experiment_signals.js）');
  {
    const { inst } = await loadSignalsPage(SD);
    const sc = inst.experimentConfig.strategiesConfig;
    const TL = sc.sellStrategies[7].id;    // 下跌止损A Mm（数组第 8 位；确认窗 2500/3/60）
    const SB = sc.sellStrategies[0].id;    // 断流止损（旁路）
    const P11 = sc.sellStrategies[18].id;  // 毕业止盈①（普通确认窗 3500/5/120；F 前置后 index 18 → sell_18_3）——历史无留痕信号的夹具腿
    const tf = { fallLegSec: 35, fallLegDepthPct: 15.24, profitPercent: -30.81, currentVsLaunchPct: 9.4 };
    const render = (m, extra = {}) => { try { return inst.createSignalCard({
      id: 'sig-s', action: 'sell', signal_type: 'SELL', signal_timestamp: '2026-11-29T07:12:54Z', token_symbol: 'OPENX', token_address: '0xabc123',
      executed: m.execution_status === 'executed', execution_status: m.execution_status, strategy_name: m.strategyName || '腿', price: 1e-8, metadata: m, ...extra,
    }).innerHTML || ''; } catch (e) { return `__RENDER_ERROR__ ${e.stack}`; } };
    ok(TL === 'sell_7_1' && SB === 'sell_0_0' && P11 === 'sell_18_3', `H0 夹具：腿 id=位置 id（${TL} / ${SB} / ${P11}；P-20261224-1530-sell-f-order 后 A Mm=sell_7_1 / 毕业①=sell_18_3）`);
    const win = { mode: 'window', debounceMs: 2500, minTicks: 3, maxWaitMs: 60000, waitMs: 2512, ticks: 4 };
    const h1 = render({ strategyId: TL, strategyName: '下跌止损A-趋势确认全清', execution_status: 'executed', trendFactors: tf, sellDebounce: win });
    ok(!h1.startsWith('__RENDER_ERROR__'), 'H1 下跌止损A 卖信号卡渲染无异常');
    ok((h1.match(/⏱/g) || []).length === 1 && (h1.match(/⏱ 去抖/g) || []).length === 1 && h1.includes('>冻结 2500ms · ≥3 tick · 上限 60s<'), 'H2 ★ 卡上去抖行在场恰一处：腿配置=确认窗 冻结 2500ms · ≥3 tick · 上限 60s（旧版此处零信息）', (h1.match(/⏱ 去抖/g) || []).length);
    ok(h1.includes('本信号：确认窗 2500ms · 实际冻结 2512ms · 证据 4 / ≥3 tick · 到期重评仍成立'), 'H3 ★ 本信号实际（留痕）：实际冻结 2512ms · 证据 4 / ≥3 tick → 到期重评仍成立');
    ok(!h1.includes('未留痕') && !h1.includes('未合规'), 'H4 有留痕时不出现「未留痕」提示');
    // T265 续二：腿带按类型覆盖——腿配置段按**本信号卖出点位类型**展示实际生效的三键（判断层留痕
    // metadata.sellPointType）；留痕 metadata.sellDebounce.type 标出类型
    const hBt = render({ strategyId: TL, strategyName: '下跌止损A-趋势确认全清', execution_status: 'executed', trendFactors: tf,
      sellPointType: { type: 'mid_cap', label: '中等市值（小涨幅）', version: 'SPT2', snapshot: { marketCap: 9.5 } },
      sellDebounce: { mode: 'window', debounceMs: 8000, minTicks: 5, maxWaitMs: 60000, waitMs: 8012, ticks: 6, type: 'mid_cap' } });
    ok(hBt.includes('>冻结 8000ms · ≥5 tick · 上限 60s（中等市值覆盖；基础 冻结 2500ms · ≥3 tick · 上限 60s）<')
      && hBt.includes('本信号：确认窗［中等市值］8000ms · 实际冻结 8012ms · 证据 6 / ≥5 tick · 到期重评仍成立'),
      'H3b ★ 按类型覆盖：本信号=中等市值 → 腿配置段=该类型实际生效窗（8000ms·≥5tick·60s）+ 基础窗并陈；留痕段标出类型', hBt.match(/⏱ 去抖[\s\S]{0,300}/) && hBt.match(/⏱ 去抖[\s\S]{0,300}/)[0]);
    const hBt2 = render({ strategyId: TL, strategyName: '下跌止损A-趋势确认全清', execution_status: 'executed', trendFactors: tf,
      sellPointType: { type: 'high_cap', label: '高市值（已经大涨）', version: 'SPT2', snapshot: {} }, sellDebounce: win });
    ok(hBt2.includes('>冻结 2500ms · ≥3 tick · 上限 60s<') && !hBt2.includes('覆盖；基础'), 'H3c 本信号类型（高市值）无覆盖条目 → 腿配置段=基础三键');
    const h2 = render({ strategyId: SB, strategyName: '断流止损-无成交超时55s全清', execution_status: 'executed', trendFactors: tf, sellDebounce: { mode: 'bypass' } });
    ok(h2.includes('>立即卖（不冻结）<') && h2.includes('本信号：立即卖（旁路，未冻结）'), 'H5 断流止损腿（旁路）：腿配置=立即卖 + 本信号=立即卖（旁路，未冻结）');
    // 历史信号（T263 前无留痕）：只出腿配置 + 明示未留痕
    const h3 = render({ strategyId: P11, strategyName: '毕业止盈①-进度90%卖半', execution_status: 'executed', trendFactors: tf });
    ok(h3.includes('>冻结 3500ms · ≥5 tick · 上限 120s<') && h3.includes('该信号产生时未留痕去抖信息——左侧为当前库版腿配置') && !h3.includes('包已改版'),
      'H6 历史信号（无留痕，库版=启动版）：腿配置 + 明示「该信号产生时未留痕」');
    // 版本漂移 + 留痕与当前腿配置不一致：v77 实验里位置 id sell_2_1 是做市破位（立即卖）；当前库版（P-20261224-1530-sell-f-order 后）同位置
    // 是下跌止损F（快窗 1000ms）——两段事实并陈、注记包已改版（不拿新配置冒充旧行为）
    inst.experimentConfig = { strategyId: 'pack-1', strategiesConfig: {}, strategyResolved: { version: 77 } };
    await inst._loadStrategyPackLegs();
    const h4 = render({ strategyId: 'sell_2_1', strategyName: '做市形态破位-浮亏全清', execution_status: 'executed', trendFactors: tf, sellDebounce: { mode: 'bypass' } });
    ok(inst._packVersionNote.includes('库 v79') && h4.includes('>冻结 1000ms · ≥1 tick · 上限 60s<') && h4.includes('本信号：立即卖（旁路，未冻结）') && h4.includes('策略包已改版'),
      'H7 版本漂移：v77 实验（sell_2_1 当时代理做市破位=立即卖）——腿配置取当前库版（P-20261224-1530-sell-f-order 后 sell_2_1=下跌止损F 快窗）、本信号实际取留痕「立即卖」，卡带改版注记');
    const h5 = render({ strategyId: P11, strategyName: '毕业止盈①-进度90%卖半', execution_status: 'executed', trendFactors: tf });
    ok(h5.includes('包已改版，未必是当时的配置'), 'H8 版本漂移 + 无留痕：注记「包已改版，未必是当时的配置」');
    const h6 = render({ strategyId: P11, strategyName: '毕业止盈①-进度90%卖半', execution_status: 'executed', trendFactors: tf,
      sellDebounce: { mode: 'window', debounceMs: 3500, minTicks: 5, maxWaitMs: 120000, waitMs: 120003, ticks: 3, forced: true } });
    ok(h6.includes('（到等待上限强制重评）'), 'H9 证据不足到上限强制重评：留痕文案带注');
    const h7 = render({ strategyId: P11, strategyName: '毕业止盈①-进度90%卖半', execution_status: 'executed', trendFactors: tf, sellDebounce: { mode: 'teleport' } });
    ok(h7.includes('去抖留痕形状不认（mode=teleport）'), 'H10 留痕形状不认 → 显式提示（不猜）');
    // 硬出口 / 手工交易 / 腿未命中
    const hHard = render({ strategyId: 'stopLossPrice', strategyName: '引擎级价格止损', execution_status: 'executed', trendFactors: tf });
    ok(hHard.includes('⏱ 去抖') && hHard.includes('不经过（硬出口立即执行）'), 'H11 硬出口：去抖=不经过（硬出口立即执行）');
    const hManual = render({ strategyName: '手工交易', execution_status: 'executed', trendFactors: tf });
    ok(!hManual.includes('⏱ 去抖'), 'H12 手工卖出：无策略腿=不出去抖行');
    const hMiss = render({ strategyId: 'sell_40_11', strategyName: '卖出策略 P11', execution_status: 'executed', trendFactors: tf });
    ok(!hMiss.includes('⏱ 去抖'), 'H13 腿未命中且无留痕：不出去抖行（未命中提示已在条件区）');
    // 未按新口径配置的包（旧包腿）：如实标旧口径
    inst.experimentConfig = { strategyId: 'pack-old', strategiesConfig: {}, strategyResolved: { version: 1 } };
    inst._packLegsMaterialized = true;
    inst.experimentConfig.strategiesConfig = { sellStrategies: [
      { id: 'sell_0_2', priority: 2, cards: 'all', condition: 'profitPercent <= -30', sellDebounce: { minTicks: 8 } },
      { id: 'sell_1_1', priority: 1, cards: 'all', condition: 'x > 1' },
    ] };
    const hOld1 = render({ strategyId: 'sell_0_2', strategyName: '止损', execution_status: 'executed', trendFactors: tf });
    ok(hOld1.includes('旧口径 · 腿级 {"minTicks":8}，未配部分回落实验级缺省（T263 前）'), 'H14 旧包腿（部分段）：如实标「旧口径·腿级覆盖+实验级缺省」，不拿新规则文案冒充');
    const hOld2 = render({ strategyId: 'sell_1_1', strategyName: '旧默认腿', execution_status: 'executed', trendFactors: tf });
    ok(hOld2.includes('旧口径 · 腿级 {}，未配部分回落实验级缺省（T263 前）'), 'H15 旧包腿（未配）：标旧口径');
    ok(!render({ strategyId: 'sell_1_1', strategyName: 'x', execution_status: 'executed', trendFactors: tf }).includes('去抖未合规'), 'H16 旧包腿在信号卡上不显示「去抖未合规」措辞（那是包配置页的说法——信号按当时口径产生）');
    // 口径模块未加载：显式提示，不静默缺行
    const { inst: inst2 } = await loadSignalsPage(null);
    inst2.experimentConfig = { strategyId: 'pack-1', strategiesConfig: {}, strategyResolved: { version: 79 } };
    await inst2._loadStrategyPackLegs();
    const hNoMod = (await (async () => { try { return inst2.createSignalCard({
      id: 'sig-s', action: 'sell', signal_type: 'SELL', signal_timestamp: '2026-11-29T07:12:54Z', token_symbol: 'X', token_address: '0xabc123',
      executed: true, execution_status: 'executed', strategy_name: '腿', price: 1e-8, metadata: { strategyId: TL, execution_status: 'executed', trendFactors: tf, sellDebounce: win },
    }).innerHTML || ''; } catch (e) { return `__RENDER_ERROR__ ${e.stack}`; } })());
    ok((hNoMod.match(/口径模块未加载/g) || []).length === 2 && !hNoMod.includes('本信号：确认窗') && !hNoMod.includes('形状不认'),
      'H17 口径模块未加载：腿配置段与留痕段各自显式提示「口径模块未加载」（不渲染成「形状不认」、不静默缺行）', hNoMod);
    // 源码锁：模板挂模块脚本（先于页面脚本）+ 页面接线点
    const tpl = read('src/web/templates/experiment_signals.html');
    ok(/<script src="\/static\/js\/sell_debounce\.js\?v=\d+"><\/script>\s*<script src="\/static\/js\/experiment_signals\.js\?v=\d+"><\/script>/.test(tpl), 'H18 模板：先挂 sell_debounce.js 再挂页面脚本');
    // 类型卡门 chips——信号留痕 activation 没有某门的键=该信号产生时门层尚无此门（如实标「—」，
    // 不按「未列=激活」冒充）；SPT8/SG8（2026-12-21）起强下跌趋势门已删，类型卡不再有下跌强度线标签
    inst._sellPointTypeRegistry = { version: 'SPT8', byId: new Map([['mid_cap', { policy: { smartHold: 'skip', machineHold: 'skip' } }]]),
      labels: { exempt: {}, offBy: {} }, gates: [
        { id: 'stall_quiet_hold', label: '低活跃度断流过滤（价格未跌先不卖）', policyKey: 'stallQuietHold' },
        { id: 'famous_hold', label: 'famous 在场不卖', policyKey: 'famousHold' },
      ] };
    const glSg2 = { v: 'SG7', pass: true, primary: null, activation: { famousHold: 'skip', smartHold: 'skip', machineHold: 'skip', recoveryHold: 'active' },
      summary: { total: 6, activated: 3, hit: 0, exempt: 0, blocked: 0 }, rows: [] };
    const hT1 = render({ strategyId: TL, strategyName: '下跌止损A-趋势确认全清', execution_status: 'executed', trendFactors: tf, sellGateLayer: glSg2,
      sellPointType: { type: 'mid_cap', label: '中等市值（小涨幅）', version: 'SPT8', snapshot: {}, policy: { smartHold: 'skip', machineHold: 'skip' } } });
    ok(hT1.includes('低活跃度断流过滤（价格未跌先不卖） —') && hT1.includes('famous 在场不卖 ✗')
      && !hT1.includes('强下跌趋势') && !hT1.includes('下跌强度线'),
      'H17b ★ 类型卡门 chips：旧信号（留痕无 stallQuietHold 键）→「低活跃度断流过滤 —」如实标出；SPT8 无强下跌趋势门 chip / 无下跌强度线标签', hT1.match(/低活跃度[^<]*/) && hT1.match(/低活跃度[^<]*/)[0]);
    const glSg3 = { v: 'SG8', pass: false, primary: { gate: 'stall_quiet_hold', code: 'stall_quiet_hold' },
      activation: { famousHold: 'skip', smartHold: 'skip', machineHold: 'skip', recoveryHold: 'active', stallQuietHold: 'active', activityHold: 'skip' },
      summary: { total: 7, activated: 3, hit: 1, exempt: 0, blocked: 1 }, rows: [] };
    const hT2 = render({ strategyId: SB, strategyName: '断流止损-无成交超时55s全清', execution_status: 'failed', trendFactors: tf, sellGateLayer: glSg3,
      sellPointType: { type: 'normal', label: '地板市值（接近发行价）', version: 'SPT8', snapshot: {}, policy: { famousHold: 'skip', smartHold: 'skip', machineHold: 'skip' } } });
    ok(hT2.includes('低活跃度断流过滤（价格未跌先不卖） ✓') && !hT2.includes('尚无此门') && !hT2.includes('强下跌趋势'),
      'H17c 类型卡门 chips：SG8 信号（地板市值）→ 第七门激活 ✓；无「尚无此门」标注；无强下跌趋势门');
    ok(/const SellDebounceInfo = typeof SellDebounce !== 'undefined' \? SellDebounce : null;/.test(read('src/web/static/js/experiment_signals.js')), 'H19 页面：模块引用（未加载=null）');
    ok(/\$\{sellChainHtml\}\s*\$\{sellDebounceHtml\}\s*\$\{sellTypeCardHtml\}/.test(read('src/web/static/js/experiment_signals.js')), 'H20 页面接线：去抖行紧跟卖信号链路行之后');
  }

  // ═══════════════════════════════ I ═══════════════════════════════
  out('\n[I] 实验详情页（卖腿一览表 / 旧内嵌腿徽章）');
  {
    const src = read('src/web/static/js/experiment_detail.js');
    const slice = (start, end) => { const i = src.indexOf(start); const j = src.indexOf(end, i); return i >= 0 && j > i ? src.slice(i, j) : ''; };
    const m1 = slice('  _packSellLegsHtml(sellLegs) {', '\n  /**\n   * T263 卖腿去抖徽章');
    const m2 = slice('  _legDebounceBadgeHtml(leg) {', '\n  /**\n   * 渲染策略配置');
    ok(m1.length > 0 && m2.length > 0, 'I0 两个渲染方法源码可定位');
    const mkDetail = (mod) => new Function('SellDebounce', 'return ({' + m1.trim().replace(/,$/, '') + ',' + m2.trim().replace(/,$/, '') + ', _escapeHtml(t) { return String(t == null ? "" : t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\\"": "&quot;" }[c])); } });')(mod);
    const d = mkDetail(SD);
    const html = d._packSellLegsHtml(PACK.sellLegs);
    ok(html.includes('卖出腿一览（40 腿）') && html.includes('⏱ 去抖') && html.includes('>次数</th>') && html.includes('>冷却</th>'), 'I1 卖腿一览表：标题（40 腿，P-20261222-0406）+ 「⏱ 去抖」列 + T265「次数」「冷却」列');
    ok(html.includes('立即卖 ×10') && html.includes('确认窗 ×30') && html.includes('冻结 2500ms · ≥3 tick ×10') && html.includes('冻结 3500ms · ≥8 tick ×1')
      && html.includes('冻结 3500ms · ≥5 tick ×1') && html.includes('冻结 1500ms · ≥3 tick ×11') && html.includes('冻结 1000ms · ≥1 tick ×5') && html.includes('冻结 8000ms · ≥5 tick ×2')
      && html.includes('｜ 按类型覆盖 冻结 8000ms · ≥5 tick · 上限 60s（中等市值）×10 ｜ 冻结 1000ms · ≥1 tick · 上限 60s（低市值）×10')
      && !html.includes('未按新口径'),
      'I2 汇总行（P-20261222-0406 后）：立即卖 ×10 ｜ 确认窗 ×30（六种基础窗 10/1/1/11/5/2）｜ 按类型覆盖（快窗 低市值 ×10 / 长窗 中等市值 ×10）；合规包无警示', html.slice(0, 900));
    ok((html.match(/<tr>/g) || []).length === 40, 'I3 每条卖腿一行（40 行）');
    const rowOf = (id) => { const i = html.indexOf(id + '</code>'); return i < 0 ? '' : html.slice(i, html.indexOf('</tr>', i)); };
    const aRow = rowOf('downtrendStopAMm');
    ok(aRow.includes('<code>sell_7_1</code>') && aRow.includes('>不限</td>') && aRow.includes('>3s</td>')
      && aRow.includes('⏱ 冻结 2500ms · ≥3 tick · 上限 60s') && aRow.includes('fallLegSecAfterEntry &gt;= 15 AND fallLegDepthPctAfterEntry &gt;= 15')
      && aRow.includes('↳ 低市值：冻结 1000ms · ≥1 tick · 上限 60s') && aRow.includes('↳ 中等市值：冻结 8000ms · ≥5 tick · 上限 60s') && !aRow.includes('地板市值：冻结'),
      'I4 ★ 下跌止损A 做市豁免腿（downtrendStopAMm）一行：库名 + 信号腿 id sell_7_1 + 次数 不限 + 冷却 3s + 去抖=基础 2500ms·≥3 tick·上限 60s + 逐类型覆盖两行', aRow);
    const sbRow = rowOf('stallStop');
    ok(sbRow.includes('<code>sell_0_0</code>') && sbRow.includes('>不限</td>')
      && sbRow.includes('title="卖出信号发出后（成交或被卖出过滤门拦截）10 秒内本腿不再触发，期满重试">10s</td>')
      && sbRow.includes('⏱ 立即卖（不冻结）'),
      'I5 ★ 断流止损一行：sell_0_0 + 不限次 + 冷却 10s（悬停说明：被门拦截也算一次发出）+ 立即卖（不冻结）', sbRow);
    const tpRow = rowOf('profitTakeProfit100');
    ok(tpRow.includes('<code>sell_20_7</code>') && tpRow.includes('>2 次</td>') && tpRow.includes('>60s</td>') && tpRow.includes('⏱ 冻结 1500ms · ≥3 tick · 上限 60s'),
      'I5b 收益100%止盈一行：2 次 · 冷却 60s · 冻结 1500ms · ≥3 tick · 上限 60s', tpRow);
    const spikeRow = rowOf('spikeUpTrim');
    ok(spikeRow.includes('<code>sell_19_5</code>') && spikeRow.includes('>不限</td>') && spikeRow.includes('>60s</td>'), 'I5c 尖刺上涨一行：不限次 · 冷却 60s', spikeRow);
    const hardRow = rowOf('hardStopLoss');
    ok(hardRow.includes('<code>sell_17_2</code>') && hardRow.includes('>不限</td>') && hardRow.includes('>—</td>'), 'I5d 硬止损一行：sell_17_2 · 不限次 · 冷却 —（不冷却；F 前置后索引 17）', hardRow);
    const g1Row = rowOf('graduationTakeProfit1');
    ok(g1Row.includes('<code>sell_18_3</code>') && g1Row.includes('>1 次</td>') && g1Row.includes('>—</td>'), 'I5e 毕业止盈① 一行：sell_18_3 · 1 次 · 冷却 —', g1Row);
    const fRow = rowOf('downtrendStopFMm');
    ok(fRow.includes('<code>sell_2_1</code>') && fRow.includes('>不限</td>') && fRow.includes('>3s</td>') && fRow.includes('⏱ 冻结 1000ms · ≥1 tick · 上限 60s')
      && !fRow.includes('↳') && fRow.includes('fallLegSecAfterEntry &gt;= 5 AND fallLegDepthPctAfterEntry &gt;= 15'),
      'I5f 下跌止损F 做市豁免腿（downtrendStopFMm）一行：sell_2_1 + 不限次 + 冷却 3s + 快窗 1000ms·≥1 tick·上限 60s + 条件；无类型覆盖行', fRow);
    const esc = d._packSellLegsHtml([{ id: 'x<script>', priority: 1, cards: 'all', bypassDebounce: true, condition: 'a <script>alert(1)</script>' }]);
    ok(esc.includes('a &lt;script&gt;alert(1)&lt;/script&gt;') && !esc.includes('<script>') && !/<td[^>]*><span title="x<script>/.test(esc), 'I6 腿名/条件逐单元格转义（注入串不出原样）', esc.slice(0, 600));
    const old = d._packSellLegsHtml([{ id: 'a', priority: 1, cards: 'all', condition: 'x > 1' }, { priority: 2, cards: 'all', condition: 'y > 1', sellDebounce: { minTicks: 8 } }]);
    ok(old.includes('卖出腿一览（2 腿）') && (old.match(/⏱ 去抖未合规/g) || []).length === 2 && old.includes('1 条卖腿未按新口径显式配置去抖') === false && old.includes('2 条卖腿未按新口径显式配置去抖——引用本包当前版本的<b>新启动</b>实验会被引擎拒启'),
      'I7 旧包：两条腿各标「⏱ 去抖未合规」+ 警示行点名 2 条与新启动拒启（运行中/已完成不受影响）', old.slice(0, 900));
    const noMod = mkDetail(undefined)._packSellLegsHtml(PACK.sellLegs);
    ok((noMod.match(/口径模块未加载/g) || []).length === 40 && !noMod.includes('立即卖 ×'), 'I8 口径模块未加载：40 行每行去抖列显式提示、不出汇总（不静默）');
    const b1 = d._legDebounceBadgeHtml({ bypassDebounce: true });
    ok(b1.includes('⏱ 去抖：立即卖（旁路）'), 'I9 旧内嵌腿卡徽章：旁路');
    const b2 = d._legDebounceBadgeHtml({ sellDebounce: { debounceMs: 2000, minTicks: 2, maxWaitMs: 120000 } });
    ok(b2.includes('⏱ 去抖：冻结 2000ms · ≥2 tick · 上限 120s'), 'I10 旧内嵌腿卡徽章：确认窗');
    const b3 = d._legDebounceBadgeHtml({ sellDebounce: { minTicks: 8 } });
    ok(b3.includes('⏱ 去抖：旧口径（腿级 {&quot;minTicks&quot;:8} + 实验级缺省）') && b3.includes('title="该实验腿未按新口径显式配置去抖'), 'I11 旧内嵌腿卡徽章：不合规腿如实标旧口径（文案转义）', b3);
    ok(mkDetail(undefined)._legDebounceBadgeHtml({ bypassDebounce: true }).includes('口径模块未加载'), 'I12 模块未加载：徽章显式提示');
    ok(/renderStrategyPack\(container, strategyId, strategyResolved\) \{[\s\S]*?\$\{this\._packSellLegsHtml\(def\.sellLegs\)\}/.test(src), 'I13 接线：包引用卡（renderStrategyPack）渲染卖腿一览');
    ok(/\$\{isBuy \? '' : this\._legDebounceBadgeHtml\(strategy\)\}/.test(src), 'I14 接线：旧内嵌腿策略卡每条卖腿恒出徽章');
    const tpl = read('src/web/templates/experiment_detail.html');
    ok(/<script src="\/static\/js\/sell_debounce\.js\?v=\d+"><\/script>\s*<script src="\/static\/js\/experiment_detail\.js\?v=[\d.]+"><\/script>/.test(tpl), 'I15 模板：先挂 sell_debounce.js 再挂页面脚本');
  }

  // ═══════════════════════════════ J ═══════════════════════════════
  out('\n[J] 策略库页 + 创建页（模板内联脚本纯函数 + 接线源码锁）');
  {
    const lib = read('src/web/templates/strategy-library.html');
    const i0 = lib.indexOf('// ============ T263 卖腿去抖');
    const i1 = lib.indexOf('function renderList() {');
    ok(i0 > 0 && i1 > i0, 'J0 策略库页：口径辅助函数块可定位');
    const block = lib.slice(i0, i1);
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const L = new Function('SellDebounce', 'escapeHtml', block + '\nreturn { SD, sellDebounceText, packSellDebounceLineHtml, readSellDebounceInputs, refreshSellDebounceStatus, legLine };')(SD, esc);
    const legs = PACK.sellLegs;
    ok(L.legLine(legs[7], 'sell').includes('⏱ 冻结 2500ms · ≥3 tick · 上限 60s ＋按类型 ×2') && L.legLine(legs[7], 'sell').includes('P1 ') && L.legLine(legs[7], 'sell').includes('fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND (') && L.legLine(legs[7], 'sell').endsWith(`(${MM_TYPES.marketMakerBuyTypeCondition()}) AND profitPercent <= -25`),
      'J1 ★ 列表行（卖）：🃏all ⏱ 冻结 2500ms · ≥3 tick · 上限 60s ＋按类型 ×2 P1 <条件>（P-20261224-1530-sell-f-order 后 legs[7]=downtrendStopAMm：做市币止损豁免分支）');
    ok(L.legLine(legs[2], 'sell').includes('⏱ 冻结 1000ms · ≥1 tick · 上限 60s P1 ') && L.legLine(legs[2], 'sell').endsWith(`anchorTickIsBuy == 0 AND (${MM_TYPES.marketMakerBuyTypeCondition()}) AND profitPercent <= -25`)
      && !L.legLine(legs[2], 'sell').includes('按类型') && !L.legLine(legs[0], 'sell').includes('按类型'),
      'J1b 列表行：下跌止损F 做市豁免腿（legs[2]=downtrendStopFMm，无覆盖）=快窗短文案、不带「按类型」标记；旁路腿同');
    ok(L.legLine(legs[0], 'sell').includes('⏱ 立即卖（不冻结）') && !L.legLine(PACK.buyLegs[0], 'buy').includes('⏱'), 'J2 列表行：旁路腿=立即卖；买腿不出去抖');
    ok(L.legLine({}, 'sell').includes('⏱ 去抖未合规'), 'J3 列表行：未合规腿显式标出');
    const line = L.packSellDebounceLineHtml(legs);
    ok(line.includes('⏱ 卖腿去抖（卖出策略的一部分）：<b>立即卖 ×10</b> ｜ 确认窗 ×30（冻结 1000ms · ≥1 tick ×5 ｜ 冻结 2500ms · ≥3 tick ×10 ｜ 冻结 3500ms · ≥8 tick ×1 ｜ 冻结 3500ms · ≥5 tick ×1 ｜ 冻结 1500ms · ≥3 tick ×11 ｜ 冻结 8000ms · ≥5 tick ×2）')
      && line.includes('｜ 按类型覆盖 冻结 8000ms · ≥5 tick · 上限 60s（中等市值）×10 ｜ 冻结 1000ms · ≥1 tick · 上限 60s（低市值）×10')
      && line.includes('按类型覆盖（T265 续二）：卖信号属于哪个卖出点位类型') && !line.includes('未按新口径'),
      'J4 卡片汇总行（主包；P-20261222-0406 后 → 立即卖 ×10 / 确认窗 ×30 / 共 40 腿）', line);
    ok(!L.packSellDebounceLineHtml([{ cards: 'all', bypassDebounce: true }, { cards: 'all', sellDebounce: { ...W } }]).includes('按类型覆盖'),
      'J4b 卡片汇总行：无覆盖的包不出「按类型覆盖」段');
    const lineOld = L.packSellDebounceLineHtml([{ cards: 'all' }, { cards: 'all' }]);
    ok(lineOld.includes('立即卖 ×0') && lineOld.includes('⚠ 2 条卖腿未按新口径显式配置去抖') && lineOld.includes('新启动</b>的实验会被引擎拒启') && lineOld.includes('migrate-sell-debounce-legs.cjs'),
      'J5 卡片汇总行（未迁移包）：未合规条数 + 新启动拒启警示 + 迁移指引', lineOld);
    ok(L.packSellDebounceLineHtml(legs) && new Function('SellDebounce', 'escapeHtml', block + '\nreturn packSellDebounceLineHtml;')(undefined, esc)(legs).includes('口径模块未加载'), 'J6 模块未加载：汇总行显式提示');
    // 编辑器一行：readSellDebounceInputs / refreshSellDebounceStatus
    const mkRow = (mode, vals) => {
      const status = { _html: '', set innerHTML(v) { this._html = v; }, get innerHTML() { return this._html; } };
      const inputs = { _hidden: null, classList: { toggle(cls, on) { inputs._hidden = on; } } };
      const cache = { '[data-sd-status]': status, '[data-sd-inputs]': inputs };
      return {
        status, inputs,
        querySelector(sel) {
          if (sel in cache) return cache[sel];
          if (sel === 'input[data-k="sdMode"]:checked') return mode ? { value: mode } : null;
          const m = /^\[data-k="(sdDebounceMs|sdMinTicks|sdMaxWaitMs|sdByTypeJson)"\]$/.exec(sel);
          return m ? { value: vals[m[1]] == null ? '' : String(vals[m[1]]) } : null;
        },
        querySelectorAll(sel) { return sel === '[data-sd-inputs]' ? [inputs] : []; },
      };
    };
    // T265 续二：按类型覆盖 JSON 框——预检 / 收集 / 非法点名
    const BT_JSON = '{"mid_cap":{"debounceMs":8000,"minTicks":5,"maxWaitMs":60000}}';
    const rbt = mkRow('window', { sdDebounceMs: '2500', sdMinTicks: '3', sdMaxWaitMs: '60000', sdByTypeJson: BT_JSON });
    L.refreshSellDebounceStatus(rbt);
    ok(rbt.status.innerHTML.includes('✓ 冻结 2500ms · ≥3 tick · 上限 60s') && rbt.status.innerHTML.includes('↳ 按类型覆盖：中等市值 冻结 8000ms · ≥5 tick · 上限 60s'),
      'J14c 状态行：带按类型覆盖=绿色勾 + 覆盖明细行', rbt.status.innerHTML);
    ok(same(L.readSellDebounceInputs(mkRow('window', { sdMinTicks: '8', sdByTypeJson: BT_JSON })), { sellDebounce: { minTicks: 8, byType: { mid_cap: WM } } }),
      'J14d 编辑器收集：byType JSON 解析进 sellDebounce.byType');
    ok(same(L.readSellDebounceInputs(mkRow('window', { sdMinTicks: '8', sdByTypeJson: '  ' })), { sellDebounce: { minTicks: 8 } }),
      'J14d2 编辑器收集：byType 框留空=不带 byType（主动清空=删除覆盖）');
    let btThrew = null;
    try { L.readSellDebounceInputs(mkRow('window', { sdMinTicks: '8', sdByTypeJson: '{bad' })); } catch (e) { btThrew = e.message; }
    ok(!!btThrew && btThrew.includes('按类型覆盖 JSON 解析失败'), 'J14e 编辑器收集：byType JSON 非法 → throw 点名', btThrew);
    const rbtBad = mkRow('window', { sdDebounceMs: '2500', sdMinTicks: '3', sdMaxWaitMs: '60000', sdByTypeJson: '{"midcap":{"debounceMs":8000,"minTicks":5,"maxWaitMs":60000}}' });
    L.refreshSellDebounceStatus(rbtBad);
    ok(rbtBad.status.innerHTML.includes('未知卖出点位类型') && !rbtBad.status.innerHTML.includes('✓'), 'J14f 状态行：byType 未知类型红字点名（不出绿勾）', rbtBad.status.innerHTML);
    const rbtJson = mkRow('window', { sdDebounceMs: '2500', sdMinTicks: '3', sdMaxWaitMs: '60000', sdByTypeJson: '{bad' });
    L.refreshSellDebounceStatus(rbtJson);
    ok(rbtJson.status.innerHTML.includes('按类型覆盖 JSON 解析失败'), 'J14f2 状态行：byType JSON 语法错红字点名', rbtJson.status.innerHTML);
    ok(same(L.readSellDebounceInputs(mkRow('bypass', { sdByTypeJson: BT_JSON })), { bypassDebounce: true }), 'J14g 立即卖：忽略 byType 框（旁路腿无覆盖）');
    ok(/data-k="sdByTypeJson" value="\$\{escapeAttr\(leg\.sellDebounce && leg\.sellDebounce\.byType != null \? JSON\.stringify\(leg\.sellDebounce\.byType\) : ''\)\}"/.test(lib),
      'J14h ★ 编辑器：byType JSON 框在场、初值=腿的 byType（保真——没有这一框，编辑器保存一次就把主包 A/B 腿的覆盖静默丢掉）');
    ok(/row\.querySelectorAll\('\[data-sd-inputs\]'\)\.forEach\(\(el\) => el\.classList\.toggle\('hidden', leg\.bypassDebounce === true\)\);/.test(lib)
      && (lib.match(/data-sd-inputs/g) || []).length >= 4, 'J14i 编辑器：byType 框与三框同组收放（两个 [data-sd-inputs] 同 toggle）');
    ok(same(L.readSellDebounceInputs(mkRow('bypass', {})), { bypassDebounce: true }), 'J7 编辑器收集：选「立即卖」→ {bypassDebounce:true}');
    ok(same(L.readSellDebounceInputs(mkRow('window', { sdDebounceMs: '3500', sdMinTicks: '5', sdMaxWaitMs: '120000' })), { sellDebounce: W }), 'J8 编辑器收集：选「确认窗」三框齐 → 三键数值');
    ok(same(L.readSellDebounceInputs(mkRow('window', { sdMinTicks: '8' })), { sellDebounce: { minTicks: 8 } }), 'J9 编辑器收集：确认窗缺框 → 只带已填键（保存预检点名缺键）');
    ok(same(L.readSellDebounceInputs(mkRow('', {})), {}), 'J10 编辑器收集：未选 → {}（两键都不带，预检报未配置）');
    const r1 = mkRow('window', { sdDebounceMs: '3500', sdMinTicks: '5', sdMaxWaitMs: '120000' });
    L.refreshSellDebounceStatus(r1);
    ok(r1.status.innerHTML.includes('✓ 冻结 3500ms · ≥5 tick · 上限 120s') && r1.inputs._hidden === false, 'J11 状态行：合规=绿色勾 + 完整口径说明；三框可见', r1.status.innerHTML);
    const r2 = mkRow('window', { sdMinTicks: '8' });
    L.refreshSellDebounceStatus(r2);
    ok(r2.status.innerHTML.includes('⚠') && r2.status.innerHTML.includes('缺：冻结时间 / 等待上限'), 'J12 状态行：缺框红字点名（冻结时间 / 等待上限）', r2.status.innerHTML);
    const r3 = mkRow('', {});
    L.refreshSellDebounceStatus(r3);
    ok(r3.status.innerHTML.includes('卖腿未配置去抖'), 'J13 状态行：未选=未配置', r3.status.innerHTML);
    const r4 = mkRow('bypass', {});
    L.refreshSellDebounceStatus(r4);
    ok(r4.inputs._hidden === true && r4.status.innerHTML.includes('✓ 立即卖（不冻结）'), 'J14 状态行：立即卖=三框收起', r4.status.innerHTML);
    const r5 = mkRow('window', { sdDebounceMs: '0', sdMinTicks: '0', sdMaxWaitMs: '0' });
    L.refreshSellDebounceStatus(r5);
    ok(r5.status.innerHTML.includes('冻结时间须 &gt; 0'), 'J14b 状态行：冻结时间 0 红字点名（不冻结请选立即卖）', r5.status.innerHTML);
    ok(lib.includes("if (containerId === 'lib-sell-legs') {\n                    delete merged.bypassDebounce;\n                    delete merged.sellDebounce;\n                    let sdFields;\n                    try { sdFields = readSellDebounceInputs(row); }\n                    catch (e) { throw new Error(`卖腿 #${i + 1} ${e.message}`); }\n                    Object.assign(merged, sdFields);"),
      'J15 接线：保存收集——卖腿去抖=二选一（旧 T109「原段 merge 覆盖」已删，未选=两键都不带；T265 续二：byType 由 readSellDebounceInputs 从 JSON 框重建=保真，解析失败带腿号 throw）');
    ok(!lib.includes('merged.sellDebounce = { ...(merged.sellDebounce || {}), ...sd };') && !lib.includes('空=用实验引擎级缺省 sellDebounce*'), 'J16 旧「引擎级缺省回落」收集与文案零残留');
    ok(/definition\.sellLegs\.forEach\(\(l, i\) => \{\s*const e = SD\(\)\.error\(l\);\s*if \(e\) bad\.push\(`卖腿 #\$\{i \+ 1\}/.test(lib), 'J17 接线：保存前逐卖腿预检（一次点名全部不合规腿；服务端 validateLegs 仍兜底）');
    ok(lib.includes("leg.bypassDebounce === true ? 'bypass'") && lib.includes("Object.keys(leg.sellDebounce).length > 0 ? 'window' : ''"), 'J18 接线：编辑器初值（旁路 / 确认窗 / 未配置）');
    ok(/<script src="\/static\/js\/sell_debounce\.js\?v=\d+"><\/script>\s*<script>/.test(lib), 'J19 模板：先挂 sell_debounce.js 再跑内联脚本');
    ok(lib.includes('id="btn-fill-sell-debounce"') && lib.includes("$('btn-fill-sell-debounce')?.addEventListener('click'") && lib.includes('next.sellDebounce = { ...m.ORDINARY };'),
      'J20 接线：「未配置卖腿填普通确认窗」按钮（已合规的腿不动）');
    ok(lib.includes('${side === \'sell\' ? \'\' : `') && (lib.match(/data-k="bypassDebounce"/g) || []).length === 1 && lib.includes('data-k="sdMode" value="window"') && lib.includes('data-k="sdMode" value="bypass"'),
      'J21 编辑器：卖腿=去抖段（单选 确认窗/立即卖 + 三框）；旧旁路勾选框只留给买腿（字段保真）');

    // 创建页
    const cr = read('src/web/templates/create_experiment.html');
    const c0 = cr.indexOf('function sellDebounceInfoHtml(def) {');
    const c1 = cr.indexOf('function renderPackInfo(pack) {');
    ok(c0 > 0 && c1 > c0, 'J22 创建页：sellDebounceInfoHtml 可定位');
    const fn = new Function('SellDebounce', cr.slice(c0, c1) + '\nreturn sellDebounceInfoHtml;')(SD);
    const ch = fn({ sellLegs: legs });
    ok(ch.includes('⏱ 卖腿去抖（卖出策略的一部分）：') && ch.includes('立即卖 ×10 ｜ 确认窗 ×30（冻结 1000ms · ≥1 tick ×5 ｜ 冻结 2500ms · ≥3 tick ×10 ｜') && ch.includes('卖腿去抖逐腿一览（40 腿）')
      && ch.includes('｜ 按类型覆盖 冻结 8000ms · ≥5 tick · 上限 60s（中等市值）×10 ｜ 冻结 1000ms · ≥1 tick · 上限 60s（低市值）×10')
      && (ch.match(/⏱ 冻结 3500ms · ≥5 tick · 上限 120s/g) || []).length === 1 && (ch.match(/⏱ 冻结 3500ms · ≥8 tick · 上限 120s/g) || []).length === 1
      && (ch.match(/⏱ 冻结 2500ms · ≥3 tick · 上限 60s/g) || []).length === 10 && (ch.match(/⏱ 冻结 1500ms · ≥3 tick · 上限 60s/g) || []).length === 11
      && (ch.match(/⏱ 冻结 1000ms · ≥1 tick · 上限 60s/g) || []).length === 5 && (ch.match(/⏱ 冻结 8000ms · ≥5 tick · 上限 60s/g) || []).length === 2
      && (ch.match(/↳ 中等市值：冻结 8000ms · ≥5 tick · 上限 60s/g) || []).length === 10 && (ch.match(/↳ 低市值：冻结 1000ms · ≥1 tick · 上限 60s/g) || []).length === 10
      && (ch.match(/⏱ 立即卖（不冻结）/g) || []).length === 10
      && ['断流止损-无成交超时55s全清', '下跌止损A-趋势确认全清', '下跌止损B-短腿深跌全清', '尖刺上涨-冲高落袋1卡', '收益100%止盈-回踩落袋1卡', '下跌止损F-短腿快确认全清', '下跌止损A地板-趋势确认全清', '下跌止损B地板-短腿深跌全清', '捆绑拉盘-作弊离场全清', '高点回撤锁利-极高市值≥40-即刻全清', '高点回撤锁利-低市值10以下-即刻全清'].every((n) => ch.includes(n))
      && !ch.includes('未按新口径'),
      'J23 ★ 创建页包信息卡：汇总行（含按类型覆盖）+ 逐腿一览（40 腿：立即卖 10 / 2500ms·3tick 窗 10 / 1500ms·3tick 窗 11 / 3500ms·5tick 窗 1 / 3500ms·8tick 窗 1 / 1000ms·1tick 窗 5 / 8000ms·5tick 地板慢窗 2）',
      { w5: (ch.match(/⏱ 冻结 3500ms · ≥5 tick · 上限 120s/g) || []).length, w25: (ch.match(/⏱ 冻结 2500ms · ≥3 tick · 上限 60s/g) || []).length });
    const chOld = fn({ sellLegs: [{ condition: 'a > 1' }, { condition: 'b > 1', bypassDebounce: true }] });
    ok(chOld.includes('⚠ 1 条卖腿未按新口径显式配置去抖——引用本包创建实验会被拒绝') && (chOld.match(/⏱ 去抖未合规/g) || []).length === 1, 'J24 创建页：未迁移包红字警示（创建会被拒绝）');
    ok(new Function('SellDebounce', cr.slice(c0, c1) + '\nreturn sellDebounceInfoHtml;')(undefined)({ sellLegs: legs }).includes('口径模块未加载'), 'J25 创建页：模块未加载显式提示');
    ok(cr.includes('${sellDebounceInfoHtml(def)}') && /<script src="\/static\/js\/sell_debounce\.js\?v=\d+"><\/script>\s*<script>/.test(cr), 'J26 创建页接线：包信息卡挂去抖块；模板先挂模块');
    ok(SD.ORDINARY && lib.includes('填普通确认窗'), 'J27 文案：「填普通确认窗」按钮在场');
  }

  // ═══════════════════════════════ K ═══════════════════════════════
  out('\n[K] 迁移脚本纯函数（migrate-sell-debounce-legs.cjs）');
  {
    const M = require('../scripts/migrate-sell-debounce-legs.cjs');
    ok(same(M.DEFAULT_FILL, W), 'K1 缺省补齐值=现行实验实际生效的引擎级缺省 3500/5/120000');
    const okLeg = { id: 'a', priority: 0, cards: 'all', bypassDebounce: true };
    const r1 = M.migrateSellLeg(okLeg, W);
    ok(r1.action === 'ok' && r1.leg === okLeg, 'K2 已合规腿 → ok，原对象引用不动');
    const r2 = M.migrateSellLeg(okLeg, W);
    const full = { cards: 'all', sellDebounce: { ...W } };
    ok(M.migrateSellLeg(full, W).action === 'ok' && M.migrateSellLeg(full, W).leg === full, 'K3 三键齐全腿 → ok');
    const partial = { id: 'p2', cards: 'all', sellDebounce: { minTicks: 8 }, description: 'd' };
    const r4 = M.migrateSellLeg(partial, W);
    ok(r4.action === 'fill' && same(r4.leg.sellDebounce, { debounceMs: 3500, minTicks: 8, maxWaitMs: 120000 }) && r4.leg.description === 'd' && partial.sellDebounce.minTicks === 8 && !('debounceMs' in partial.sellDebounce) && r4.leg !== partial,
      'K4 部分段 {minTicks:8} → 补齐缺键（原腿对象不被改动）', r4.leg);
    const none = { cards: 2, priority: 3, maxExecutions: 1, bypassDebounce: false };
    const r5 = M.migrateSellLeg(none, W);
    ok(r5.action === 'fill' && same(r5.leg.sellDebounce, W) && !('bypassDebounce' in r5.leg) && r5.leg.maxExecutions === 1, 'K5 未配腿 → 整段=引擎级缺省显式化（false 旁路键剔除）', r5.leg);
    ok(M.migrateSellLeg({ sellDebounce: {} }, W).action === 'fill' && same(M.migrateSellLeg({ sellDebounce: null }, W).leg.sellDebounce, W), 'K6 空段 {} / null → fill');
    const r7 = M.migrateSellLeg({ sellDebounce: { minTicks: 2, debounceMs: 2000 } }, W);
    ok(same(r7.leg.sellDebounce, { debounceMs: 2000, minTicks: 2, maxWaitMs: 120000 }), 'K7 部分段 {2,2000} → 只补 maxWaitMs');
    const r8 = M.migrateSellLeg({ sellDebounce: { debounceMs: 0 } }, W);
    ok(r8.action === 'bypass0' && r8.leg.bypassDebounce === true && !('sellDebounce' in r8.leg), 'K8 旧口径 debounceMs:0（去抖关闭=立即卖）→ 显式旁路', r8.leg);
    const r9 = M.migrateSellLeg({ bypassDebounce: true, sellDebounce: { minTicks: 8 } }, W);
    ok(r9.action === 'conflict' && r9.leg.bypassDebounce === true, 'K9 旁路+确认窗并存 → conflict 不自动改');
    ok(M.migrateSellLeg({ sellDebounce: { minTicks: 9999 } }, W).action === 'invalid' && M.migrateSellLeg({ sellDebounce: { foo: 1 } }, W).action === 'invalid'
      && M.migrateSellLeg({ sellDebounce: 'x' }, W).action === 'invalid', 'K10 非法值/未知键/非对象 → invalid 不自动改');
    const r11 = M.migrateSellLeg({ bypassDebounce: true, sellDebounce: {} }, W);
    ok(r11.action === 'ok', 'K11 旁路+空段 → 已合规');
    const pack = M.migratePackSellLegs([
      { id: 's0', cards: 'all', bypassDebounce: true }, { cards: 'all', sellDebounce: { minTicks: 8 } }, { cards: 'all' },
      { cards: 'all', sellDebounce: { debounceMs: 0 } }, { cards: 'all', bypassDebounce: true, sellDebounce: { minTicks: 8 } },
    ], W);
    ok(same(pack.counts, { ok: 1, fill: 2, bypass0: 1, conflict: 1, invalid: 0 }) && pack.changed === true && pack.remainingBad === 1 && pack.sellLegs[0].bypassDebounce === true,
      'K12 整包：计数 + 仍有不合规腿（remainingBad=1 → 脚本不写库）', pack.counts);
    const clean = M.migratePackSellLegs(PACK.sellLegs, W);
    ok(clean.changed === false && same(clean.counts, { ok: 40, fill: 0, bypass0: 0, conflict: 0, invalid: 0 }) && clean.remainingBad === 0, 'K13 主包（40 腿，P-20261222-0406 后）→ 全合规无需迁移（changed=false）', clean.counts);
    const v76Like = [{ cards: 'all', bypassDebounce: true }, { cards: 'all', sellDebounce: { minTicks: 8 } }, { cards: 'all', sellDebounce: { minTicks: 0, debounceMs: 2000 } }, { cards: 'all' }];
    const m = M.migratePackSellLegs(v76Like, W);
    const vp = validatePack({ buyLegs: [{ priority: 1, cards: 4, condition: 'tradeCount >= 6' }], sellLegs: m.sellLegs.map((l, i) => ({ ...l, condition: 'profitPercent <= -' + (i + 1) })) });
    ok(m.remainingBad === 0 && vp.valid === true, 'K14 v76 形状卖腿迁移后 validatePack 通过', vp.errors);
    ok(M.migratePackSellLegs([], W).changed === false && M.migratePackSellLegs(undefined, W).sellLegs.length === 0, 'K15 空 / 非数组安全');
  }

  // ═══════════════════════════════ L ═══════════════════════════════
  out('\n[L] 退役键清理与引擎告警');
  {
    const cfg = JSON.parse(read('config/default.json'));
    ok(['fourmemeWs', 'flapWs', 'gangWs'].every((s) => cfg[s] && !('sellDebounceMs' in cfg[s]) && !('sellDebounceMinTicks' in cfg[s]) && !('sellDebounceMaxWaitMs' in cfg[s]))
      && ['fourmemeWs', 'flapWs'].every((s) => cfg[s].signalDebounceMs === 200 && cfg[s].signalDebounceMaxWaitMs === 1000),
      'L1 default.json：三 ws 段零引擎级卖确认去抖键（买评估去抖 signalDebounce* 原样保留）');
    const clone = read('scripts/clone-experiment.cjs');
    ok(!/^\s*sellDebounceMinTicks:/m.test(clone) && clone.includes('T263'), 'L2 clone 标准段不再注入 sellDebounceMinTicks（留痕注释）');
    const FM = read('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
    const BT = read('src/trading-engine/implementations/BacktestEngine.js');
    const retiredRe = /_sellDebounceMs\b|_sellDebounceMinTicks\b|_sellDebounceMaxWaitMs\b|_effectiveSellDebounceParams|wsConfig\.sellDebounce(Ms|MinTicks|MaxWaitMs)|this\._wsConfig\.sellDebounce/;
    ok(!retiredRe.test(FM) && !retiredRe.test(BT), 'L3 两引擎源码零引擎级卖确认去抖读取');
    ok(!/this\._sellDebounceMs\b/.test(read('src/trading-engine/core/AbstractTradingEngine.js')), 'L4 基类零残留');
    // 实时引擎：实验 config 自带退役键 → 告警一次（不拒启）
    const warns = [];
    const eng = Object.create(FourMemeWssTradingEngine.prototype);
    Object.assign(eng, { _experimentId: 't', logger: { ...silent, warn: (id, tag, msg) => warns.push(msg) },
      _experiment: { config: { fourmemeWs: { sellDebounceMinTicks: 5, buySignalMaxPerToken: 15 }, flapWs: { sellDebounceMs: 0 } } } });
    eng._warnRetiredSellDebounceKeys();
    ok(warns.length === 1 && warns[0].includes('fourmemeWs') && warns[0].includes('sellDebounceMinTicks') && warns[0].includes('T263') && warns[0].includes('不再生效'),
      'L5 实时引擎：实验 fourmemeWs 携带退役键 → 告警一次（点名键名 + 不再生效）——存量 59 个实验克隆标准段都带 sellDebounceMinTicks:5', warns);
    const eng2 = Object.create(FourMemeWssTradingEngine.prototype);
    Object.assign(eng2, { _experimentId: 't', logger: { ...silent, warn: (id, tag, msg) => warns.push(msg) }, _experiment: { config: { fourmemeWs: { buySignalMaxPerToken: 15 } } } });
    eng2._warnRetiredSellDebounceKeys();
    ok(warns.length === 1, 'L6 实时引擎：无退役键 → 不告警');
    ok(/retiredSellDebounceKeys\(\(this\._experiment\?\.config \|\| \{\}\)\[wsSection\]\)/.test(BT) && /携带已退役键 \$\{retiredKeys\.join\('\/'\)\}/.test(BT), 'L7 回测引擎：同款告警（源码锁，初始化路径）');
    ok(/卖确认去抖=腿级配置（T263）\[\$\{summarizeSellLegDebounce\(/.test(FM) && /卖确认去抖=腿级配置（T263）\[\$\{summarizeSellLegDebounce\(loadedLegs\)\}\]/.test(BT), 'L8 两引擎启动日志带卖腿去抖分布摘要（部署核对锚）');
    ok(/this\._sellConfirmDebouncer\.advance\(lastTickTs \+ this\._maxSellDebounceMs \+ 1\)/.test(BT) && /this\._maxSellDebounceMs = maxSellDebounceMs\(loadedLegs\);/.test(BT)
      && !/lastTickTs \+ this\._sellDebounceMs \+ 1/.test(BT),
      'L9 回测收尾：残留 pending 按腿级最大冻结时间到期（事故反证：旧式引用已删的 _sellDebounceMs 会算出 NaN=回放结束 pending 永不冲刷）');
    ok(/sellDebouncerCtorParams\('real',\s*\(tokenAddress, tick, fireTs, info\) => this\._onSellDebounceFire\(tokenAddress, tick, fireTs, info\)\)/.test(FM)
      && /sellDebouncerCtorParams\('virtual',\s*\(tokenAddress, tick, fireTs, info\) => this\._onSellDebounceFire\(tokenAddress, tick, fireTs, info\)\)/.test(BT),
      'L10 两引擎去抖器构造=中性占位 + fire 回调透传快照');
    ok(/require\('\.\.\/\.\.\/strategies\/StrategyEngine'\)/.test(read('src/trading-engine/core/AbstractTradingEngine.js')), 'L11 启动防线 require 路径（core → src/strategies 两级）');
    // 压力敏感断言留档（不在本测断言）：_test_replay_yield C2「开/关让出处理序逐位相同」在高负载下偶发失败——
    // HEAD 干净副本 64 次里 10 次、本案工作树 5 次（并发 8 跑批），与卖腿去抖无关；T263 全量单测对 HEAD 零新增失败
  }

  out(`\nT263 卖腿去抖单测：${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stderr.write(`FATAL ${e && e.stack || e}\n`); process.exit(1); });

/**
 * stub 最小 DOM 加载真实 experiment_signals.js（与 _test_signals_leg_lookup 同款）。
 * @param {Object|null} mod - 注入的 SellDebounce 模块（null=不挂全局，模拟模块未加载）
 */
async function loadSignalsPage(mod) {
  delete global.SellDebounce;
  if (mod) global.SellDebounce = mod;
  if (!global.SellDebounce) { /* 显式保持未定义 */ }
  const src = read('src/web/static/js/experiment_signals.js');
  if (!global.window) {
    const makeEl = () => {
      let _html = ''; let _text = '';
      return {
        tagName: 'div', className: '', style: {}, dataset: {}, children: [],
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        get innerHTML() { return _html; }, set innerHTML(v) { _html = String(v); },
        get textContent() { return _text; }, set textContent(v) { _text = String(v); if (_html === '') _html = _text; },
        appendChild(c) { this.children.push(c); return c; }, removeChild() {}, insertBefore() {}, setAttribute() {}, getAttribute: () => null,
        addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 50 }), closest: () => null, contains: () => false, focus() {}, click() {},
      };
    };
    global.location = { pathname: '/experiment/test-exp/signals' };
    global.window = global;
    global.document = {
      createElement: () => makeEl(), getElementById: () => makeEl(), querySelector: () => null, querySelectorAll: () => [],
      addEventListener(type, fn) { if (type === 'DOMContentLoaded') { try { fn(); } catch (e) { /* init 同步异常吞掉 */ } } },
      removeEventListener() {}, body: makeEl(), documentElement: makeEl(),
    };
    Object.defineProperty(global, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true, writable: true });
    global.Chart = function () { return { destroy() {}, update() {}, resize() {}, data: { datasets: [] }, options: {} }; };
    global.Chart.register = () => {};
    global.Chart.defaults = { plugins: { tooltip: {} }, scales: {} };
    global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
    global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
    global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    global.setInterval = () => 0; global.clearInterval = () => {};
  }
  global.fetch = async (url) => {
    if (!String(url).startsWith('/api/strategy-library/pack-1')) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ success: true, data: { id: 'pack-1', name: 'trading-standard-v1', version: 79, definition: PACK } }) };
  };
  console.log = () => {}; console.warn = () => {}; console.error = () => {}; // 页面 init 拉数失败的告警与装载日志一律丢弃
  // eslint-disable-next-line no-eval
  eval(src);
  const inst = global.experimentSignals;
  inst.experimentConfig = { strategyId: 'pack-1', strategiesConfig: {}, strategyResolved: { version: 79 } };
  await inst._loadStrategyPackLegs();
  return { inst };
}
