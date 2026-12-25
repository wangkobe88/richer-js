/**
 * 卖腿去抖——引擎侧口径单一真相源（T263 2026-11-29 用户裁定「debounce 不要搞什么引擎级默认
 * 策略，每一个卖腿都要有自己的 debounce 策略跟冻结时间，都得配置，全部作为卖出策略的一部分」）。
 *
 * 零 DB 零网络零状态纯函数。分工：
 *   - 配置形状校验（缺配置/缺键/并存 → 拒启 / 400）= StrategyEngine.normalizeSellLegDebounce
 *     （loadStrategies 与 validateLegs 同源）
 *   - 装载后 strategy 对象的分流结论 + 卖信号留痕段 = 本模块（两引擎 _evaluateSellPath 同款消费）
 *
 * 口径：每条卖腿必有其一——
 *   - 立即卖：strategy.bypassDebounce === true（条件成立即发卖信号，不冻结）
 *   - 确认窗：strategy.sellDebounce 三键齐全——debounceMs=冻结时间（>0，条件首次成立起
 *     冻结多久）/ minTicks=冻结期间须见到的窗后新 tick 证据数（0=纯时间语义）/
 *     maxWaitMs=证据凑不齐时的等待上限（仅 minTicks>0 时武装）
 * T109 时代的引擎级缺省（实验配置 ws 段 sellDebounceMs/sellDebounceMinTicks/sellDebounceMaxWaitMs）
 * 已退役：SellConfirmDebouncer 构造值只是中性占位，每次 touch 必带腿级三键。
 *
 * 按卖出点位类型的确认窗覆盖（T265 续二 2026-11-30 用户「卖早了，市值中等，debounce 需要久一点」）：
 * sellDebounce.byType = {类型 id: 三键}——引擎 touch 时按**本信号卖出点位类型**取该类型的三键，
 * 无该类型条目=基础三键（resolveSellLegDebounce(strategy, typeKey)）。首真起算时固化的三键进 pending
 * entry（窗口内不改门），所用类型随 entry 带进 fire 留痕（metadata.sellDebounce.type）。
 *
 * ⚠ 不设兜底：装载后的卖腿既非旁路也无三键齐全确认窗 = 只可能是绕过 loadStrategies 的手构
 *   对象——resolveSellLegDebounce 直接 throw（静默回落=行为不可见，危险方向）。
 */
'use strict';

/** 已退役的引擎级卖确认去抖键（实验 config ws 段携带=被忽略，启动告警一次） */
const RETIRED_WS_SELL_DEBOUNCE_KEYS = ['sellDebounceMs', 'sellDebounceMinTicks', 'sellDebounceMaxWaitMs'];

/**
 * 实验 config 自带 ws 段里在场的已退役键（T263）——只看实验段自身，不看 baseConfig
 * （default.json 的同名列随代码一并清理；存量实验克隆标准段普遍带 sellDebounceMinTicks:5）。
 * @param {Object} [wsSection] - 实验 config 的 fourmemeWs/flapWs/gangWs 段
 * @returns {string[]} 在场的退役键（按 RETIRED_WS_SELL_DEBOUNCE_KEYS 序）
 */
function retiredSellDebounceKeys(wsSection) {
  const s = wsSection && typeof wsSection === 'object' ? wsSection : {};
  return RETIRED_WS_SELL_DEBOUNCE_KEYS.filter((k) => Object.prototype.hasOwnProperty.call(s, k));
}

/**
 * 卖去抖器构造参数（T263 起无引擎级缺省）：中性占位——debounceMs 0 = 构造值下 touch 即 fire，
 * 引擎永不依赖（_evaluateSellPath 分流后每次 touch 必带腿级三键；旁路腿根本不进 touch）。
 * @param {'real'|'virtual'} mode
 * @param {Function} onFire - (tokenAddress, tick, fireTs, info) => void（info 见 sellDebounceFireTrace）
 */
function sellDebouncerCtorParams(mode, onFire) {
  return { debounceMs: 0, minTicks: 0, maxWaitMs: 120000, mode, onFire };
}

/** 确认窗三键形状（>0 冻结 / ≥0 证据 / ≥0 上限，皆有限数） */
function _isWindowParams(p) {
  return !!(p && typeof p === 'object' && Number.isFinite(p.debounceMs) && p.debounceMs > 0
    && Number.isFinite(p.minTicks) && p.minTicks >= 0 && Number.isFinite(p.maxWaitMs) && p.maxWaitMs >= 0);
}

/** 腿的按类型覆盖表：装载后 strategy.sellDebounceByType（loadStrategies 归一产物）；原始腿/手构腿读段内
 * sellDebounce.byType（形状由 normalizeSellLegDebounce 校验，这里只读不验——非法条目视同无覆盖回落基础三键） */
function sellLegDebounceByType(strategy) {
  if (!strategy || typeof strategy !== 'object') return null;
  if (strategy.sellDebounceByType && typeof strategy.sellDebounceByType === 'object') return strategy.sellDebounceByType;
  const p = strategy.sellDebounce;
  return p && typeof p === 'object' && p.byType && typeof p.byType === 'object' ? p.byType : null;
}

/**
 * 装载后卖腿 → 去抖分流结论（两引擎 _evaluateSellPath 同款）。
 * @param {Object} strategy - loadStrategies 装载后的 strategy（bypassDebounce / sellDebounce [/ sellDebounceByType]）
 * @param {string|null} [typeKey] - 本信号卖出点位类型 id（T265 续二）：有该类型的覆盖条目 → 用其三键；
 *          null / 无条目 → 基础三键
 * @returns {{immediate: boolean, params: {debounceMs: number, minTicks: number, maxWaitMs: number}|null, typeKey: string|null}}
 *   immediate=true 立即卖（params=null）；false=确认窗（params=touch 用的三键）；typeKey=本次生效的覆盖类型
 *   （null=基础三键）
 * @throws {Error} 既非旁路也无三键齐全确认窗（loadStrategies 应已拒启——不兜底）
 */
function resolveSellLegDebounce(strategy, typeKey = null) {
  if (strategy && strategy.bypassDebounce === true) return { immediate: true, params: null, typeKey: null };
  const bt = typeKey ? sellLegDebounceByType(strategy) : null;
  const ov = bt && Object.prototype.hasOwnProperty.call(bt, typeKey) ? bt[typeKey] : null;
  const useOv = _isWindowParams(ov);
  const p = useOv ? ov : (strategy ? strategy.sellDebounce : null);
  if (_isWindowParams(p)) {
    return { immediate: false, params: { debounceMs: p.debounceMs, minTicks: p.minTicks, maxWaitMs: p.maxWaitMs }, typeKey: useOv ? typeKey : null };
  }
  throw new Error(
    `卖腿[${strategy ? strategy.id : '?'}] 去抖配置非法（T263：卖腿去抖是卖出策略的一部分——须 bypassDebounce:true 立即卖，`
    + `或 sellDebounce 三键齐全 {debounceMs>0,minTicks,maxWaitMs} 确认窗；引擎级缺省已退役）: `
    + JSON.stringify({ bypassDebounce: strategy ? strategy.bypassDebounce : undefined, sellDebounce: p }));
}

/**
 * 立即卖留痕（metadata.sellDebounce）——旁路腿首评即发卖信号。
 * @returns {{mode: 'bypass'}}
 */
function sellDebounceBypassTrace() {
  return { mode: 'bypass' };
}

/**
 * 确认窗 fire 留痕（metadata.sellDebounce）：SellConfirmDebouncer onFire 第 4 参 info
 * （entry 快照：startTs 首真起算时刻 / ticksSeen 窗后新 tick 证据数 / 固化的三键 / forced 是否
 * 到等待上限强制 fire）→ 实际冻结时长与证据数。fire 后仍重评，条件翻假不发卖信号=本段不落。
 * @param {Object} info - SellConfirmDebouncer fire entry 快照
 * @param {number} fireTs - fire 时刻（ms；real=Date.now、virtual=虚拟时钟）
 * @returns {{mode: 'window', debounceMs: number, minTicks: number, maxWaitMs: number, waitMs: number, ticks: number,
 *   type?: string, forced?: true}} type=本次生效的按类型覆盖（T265 续二；基础三键不带该键）
 */
function sellDebounceFireTrace(info, fireTs) {
  const out = {
    mode: 'window',
    debounceMs: info.debounceMs,
    minTicks: info.minTicks,
    maxWaitMs: info.maxWaitMs,
    waitMs: Math.max(0, Math.round(fireTs - info.startTs)),
    ticks: info.ticksSeen,
  };
  if (info.typeKey) out.type = info.typeKey;
  if (info.forced === true) out.forced = true;
  return out;
}

/** 窗口标签（启动摘要用）：冻结{ms}ms·证据{n}tick·上限{s}s */
function _windowLabel(p) {
  return `冻结${p.debounceMs}ms·证据${p.minTicks}tick·上限${Math.round(p.maxWaitMs / 1000)}s`;
}

/**
 * 装载后腿列表 → 卖腿去抖分布摘要（两引擎启动日志核对锚：每条卖腿必有显式配置，
 * 启动时一行打齐——旁路腿条数 + 各确认窗三键组合的条数）。
 * 例：`立即卖×6 ｜ 冻结3500ms·证据5tick·上限120s×12 ｜ 冻结2000ms·证据2tick·上限120s×1`
 * @param {Array<Object>} strategies - loadStrategies 装载后的腿（买腿忽略）
 * @returns {string}
 */
function summarizeSellLegDebounce(strategies) {
  let bypass = 0;
  const groups = new Map();
  for (const s of strategies || []) {
    if (!s || s.action !== 'sell') continue;
    const r = resolveSellLegDebounce(s);
    if (r.immediate) { bypass++; continue; }
    const p = r.params;
    const label = _windowLabel(p);
    groups.set(label, (groups.get(label) || 0) + 1);
  }
  const parts = [];
  if (bypass > 0) parts.push(`立即卖×${bypass}`);
  for (const [label, n] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) parts.push(`${label}×${n}`);
  // T265 续二：按类型的确认窗覆盖（类型:窗口×条数）
  const byType = new Map();
  for (const s of strategies || []) {
    if (!s || s.action !== 'sell' || s.bypassDebounce === true) continue;
    const bt = sellLegDebounceByType(s);
    for (const [k, v] of Object.entries(bt || {})) {
      if (!_isWindowParams(v)) continue;
      const key = `${k}:${_windowLabel(v)}`;
      byType.set(key, (byType.get(key) || 0) + 1);
    }
  }
  if (byType.size > 0) {
    parts.push('按类型覆盖 ' + [...byType].sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => `${k}×${n}`).join(' + '));
  }
  return parts.join(' ｜ ');
}

/**
 * 装载后腿列表 → 确认窗卖腿的最大冻结时间（ms；无确认窗腿=0）。回测收尾把残留 pending
 * 的虚拟时钟推进到 lastTickTs + 本值 + 1（T263 前是引擎级单值 sellDebounceMs 的同一用途）。
 * @param {Array<Object>} strategies - loadStrategies 装载后的腿
 * @returns {number}
 */
function maxSellDebounceMs(strategies) {
  let max = 0;
  for (const s of strategies || []) {
    if (!s || s.action !== 'sell') continue;
    const r = resolveSellLegDebounce(s);
    if (!r.immediate && r.params.debounceMs > max) max = r.params.debounceMs;
    // T265 续二：按类型的覆盖窗口同样计入（收尾推进须覆盖最长的那个）
    for (const v of Object.values(sellLegDebounceByType(s) || {})) {
      if (_isWindowParams(v) && v.debounceMs > max) max = v.debounceMs;
    }
  }
  return max;
}

module.exports = {
  RETIRED_WS_SELL_DEBOUNCE_KEYS,
  retiredSellDebounceKeys,
  sellDebouncerCtorParams,
  resolveSellLegDebounce,
  sellLegDebounceByType,
  sellDebounceBypassTrace,
  sellDebounceFireTrace,
  summarizeSellLegDebounce,
  maxSellDebounceMs,
};
