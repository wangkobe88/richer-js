/**
 * 卖腿去抖——页面侧描述与预检（T263，2026-11-29 用户裁定「debounce 不要搞什么引擎级默认策略，
 * 每一个卖腿都要有自己的 debounce 策略跟冻结时间，都得配置，全部作为卖出策略的一部分」）。
 *
 * 口径：卖腿去抖是策略包卖腿的一部分，每条卖腿显式二选一——
 *   - 立即卖：bypassDebounce: true（条件成立即发卖信号，不冻结）
 *   - 确认窗：sellDebounce: { debounceMs, minTicks, maxWaitMs } 三键齐全
 *       debounceMs = 冻结时间（>0，条件首次成立起冻结多久）
 *       minTicks   = 冻结期间须见到的窗后新 tick 证据数（0 = 纯时间语义）
 *       maxWaitMs  = 证据凑不齐时的等待上限（仅 minTicks > 0 时武装）
 * 引擎级缺省（实验配置 ws 段 sellDebounceMs / sellDebounceMinTicks / sellDebounceMaxWaitMs）已退役。
 *
 * 本文件零 DOM 零网络：只做「腿 → 去抖描述」「腿 → 保存前预检」「信号留痕 → 文案」。
 * ⚠ 预检规则是服务端的镜像（真相源 = src/strategies/StrategyEngine.js normalizeSellLegDebounce，
 *   loadStrategies 拒启 / validateLegs 400 同源）——单测 scripts/_test_sell_debounce_leg_config.cjs
 *   对锁两侧逐形状一致；改规则两侧同步。
 * UMD 形态——浏览器挂 window.SellDebounce，Node 下 module.exports 供单测。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SellDebounce = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** 普通确认窗（现行主包各确认窗卖腿的通用值；编辑器「填普通值」用——不是引擎缺省，落库前只是建议值） */
  var ORDINARY = { debounceMs: 3500, minTicks: 5, maxWaitMs: 120000 };

  var KEYS = ['debounceMs', 'minTicks', 'maxWaitMs'];
  // [下限, 上限, 须整数]——与 normalizeSellDebounce LIMITS 逐值相同
  var LIMITS = { minTicks: [0, 1000, true], debounceMs: [0, 600000, false], maxWaitMs: [0, 600000, false] };
  var KEY_LABEL = { debounceMs: '冻结时间', minTicks: '证据 tick 数', maxWaitMs: '等待上限' };

  // 与服务端同款 Number() 归一（null/undefined=键缺席由调用方剔除；其余一律 Number——'' → 0、true → 1 与服务端一致）
  function num(v, lo, hi, intOnly) {
    if (v == null) return null;
    var n = Number(v);
    if (!isFinite(n) || n < lo || n > hi || (intOnly && Math.floor(n) !== n)) return undefined;
    return n;
  }

  /**
   * 腿 → 保存前预检错误（null = 合规）。镜像 normalizeSellLegDebounce 的拒启 / 400 条件。
   * @param {Object} [leg]
   * @returns {string|null}
   */
  function error(leg) {
    var l = leg && typeof leg === 'object' && !Array.isArray(leg) ? leg : {};
    var bypass = l.bypassDebounce === true;
    var sd = l.sellDebounce;
    if (sd != null && (typeof sd !== 'object' || Array.isArray(sd))) {
      return 'sellDebounce 必须是对象（键：debounceMs/minTicks/maxWaitMs）';
    }
    var vals = {};
    var present = 0;
    var ks = sd ? Object.keys(sd) : [];
    for (var i = 0; i < ks.length; i++) {
      var k = ks[i];
      var lim = LIMITS[k];
      if (!lim) return 'sellDebounce 未知键 "' + k + '"（仅支持 debounceMs/minTicks/maxWaitMs）';
      if (sd[k] == null) continue;
      var n = num(sd[k], lim[0], lim[1], lim[2]);
      if (n === undefined) {
        return 'sellDebounce.' + k + ' 非法值 ' + JSON.stringify(sd[k]) + '（须' + (lim[2] ? '整数' : '数值') + ' ∈ [' + lim[0] + ', ' + lim[1] + ']）';
      }
      vals[k] = n;
      present++;
    }
    if (bypass && present > 0) return '卖腿同时配置了立即卖（bypassDebounce）与确认窗（sellDebounce）——二选一';
    if (bypass) return null;
    if (present === 0) return '卖腿未配置去抖——二选一：立即卖 或 确认窗（冻结时间 / 证据 tick 数 / 等待上限）';
    var missing = [];
    for (var j = 0; j < KEYS.length; j++) if (vals[KEYS[j]] == null) missing.push(KEY_LABEL[KEYS[j]]);
    if (missing.length) return '确认窗三键须齐全，缺：' + missing.join(' / ');
    if (!(vals.debounceMs > 0)) return '确认窗冻结时间须 > 0（不冻结请选立即卖）';
    return null;
  }

  /**
   * 腿 → 去抖形态。
   * @returns {'bypass'|'window'|'invalid'|null} null = 非卖腿 / 非对象
   */
  function state(leg) {
    if (!leg || typeof leg !== 'object' || Array.isArray(leg)) return null;
    if (leg.action != null && leg.action !== 'sell') return null;
    return error(leg) !== null ? 'invalid' : (leg.bypassDebounce === true ? 'bypass' : 'window');
  }

  /** 时长文案：整十秒以上写秒（120s），其余写毫秒（3500ms）——配置值用 */
  function fmtMs(ms) {
    var n = Number(ms);
    if (!isFinite(n)) return '—';
    return n >= 10000 && n % 1000 === 0 ? (n / 1000) + 's' : n + 'ms';
  }

  /** 实测时长文案（信号留痕的「实际冻结」）：≥10s 写一位小数秒（12.0s），其余写毫秒（3512ms） */
  function fmtDur(ms) {
    var n = Number(ms);
    if (!isFinite(n)) return '—';
    return n >= 10000 ? (Math.round(n / 100) / 10) + 's' : Math.round(n) + 'ms';
  }

  /**
   * 腿 → 展示文案。
   * @returns {{state: string, text: string, title: string, params: Object|null, error: string|null}}
   *   text  短文案（列表行 / 徽章）
   *   title 悬浮说明（完整口径）
   */
  function describe(leg) {
    var st = state(leg);
    var err = error(leg);
    if (st === 'invalid') {
      return { state: st, text: '⏱ 去抖未合规', title: '⚠ ' + err, params: null, error: err };
    }
    if (st === 'bypass') {
      return { state: st, text: '⏱ 立即卖（不冻结）', title: 'bypassDebounce: true——条件成立即发卖信号，不冻结', params: null, error: null };
    }
    var p = leg.sellDebounce;
    var params = { debounceMs: Number(p.debounceMs), minTicks: Number(p.minTicks), maxWaitMs: Number(p.maxWaitMs) };
    var pure = params.minTicks === 0;
    return {
      state: st,
      text: pure
        ? '⏱ 冻结 ' + fmtMs(params.debounceMs) + '（纯时间）'
        : '⏱ 冻结 ' + fmtMs(params.debounceMs) + ' · ≥' + params.minTicks + ' tick · 上限 ' + fmtMs(params.maxWaitMs),
      title: pure
        ? '确认窗：条件首次成立起冻结 ' + fmtMs(params.debounceMs) + '，到期重评仍成立才卖（不要求 tick 证据）'
        : '确认窗：条件首次成立起冻结 ' + fmtMs(params.debounceMs) + '，冻结期间须见 ≥' + params.minTicks
          + ' 笔新 tick 证据（同一笔链上 tick 只算一份），到期证据也齐才重评、仍成立才卖；证据凑不齐最多等 '
          + fmtMs(params.maxWaitMs) + ' 后强制重评',
      params: params,
      error: null,
    };
  }

  /**
   * 卖腿列表 → 汇总（库页 / 创建页 / 实验页一行打齐）。
   * @returns {{total: number, bypass: number, window: number, invalid: number, groups: Array<{label: string, n: number}>}}
   */
  function summarize(sellLegs) {
    var out = { total: 0, bypass: 0, window: 0, invalid: 0, groups: [] };
    var idx = {};
    var legs = Array.isArray(sellLegs) ? sellLegs : [];
    for (var i = 0; i < legs.length; i++) {
      out.total++;
      var st = state(legs[i]);
      if (st === 'bypass') { out.bypass++; continue; }
      if (st === 'invalid') { out.invalid++; continue; }
      out.window++;
      var p = legs[i].sellDebounce;
      var label = '冻结 ' + fmtMs(p.debounceMs) + (Number(p.minTicks) > 0 ? ' · ≥' + Number(p.minTicks) + ' tick' : '（纯时间）');
      if (idx[label] == null) { idx[label] = out.groups.length; out.groups.push({ label: label, n: 0 }); }
      out.groups[idx[label]].n++;
    }
    return out;
  }

  /**
   * 卖信号留痕（metadata.sellDebounce，T263 起策略卖腿必有）→ 文案。
   * @returns {{short: string, title: string}|null} 留痕缺席 / 形状不认 = null（调用方显式提示，不猜）
   */
  function trace(trace) {
    if (!trace || typeof trace !== 'object') return null;
    if (trace.mode === 'bypass') {
      return { short: '立即卖（旁路，未冻结）', title: 'bypassDebounce 腿：条件成立即发卖信号，不经确认窗' };
    }
    if (trace.mode === 'window') {
      var wait = Number(trace.waitMs);
      var ticks = Number(trace.ticks);
      var need = Number(trace.minTicks);
      var parts = [];
      if (isFinite(wait)) parts.push('实际冻结 ' + fmtDur(wait));
      if (isFinite(ticks)) parts.push('证据 ' + ticks + (isFinite(need) && need > 0 ? ' / ≥' + need : '') + ' tick');
      var short = '确认窗 ' + fmtMs(trace.debounceMs) + ' · ' + (parts.length ? parts.join(' · ') + ' · ' : '') + '到期重评仍成立';
      if (trace.forced === true) short += '（到等待上限强制重评）';
      return {
        short: short,
        title: '确认窗腿：条件首次成立起冻结 ' + fmtMs(trace.debounceMs) + (need > 0 ? '，期间须见 ≥' + need + ' 笔新 tick 证据' : '')
          + '；' + (isFinite(wait) ? '实际冻结 ' + fmtDur(wait) : '—') + '、证据 ' + (isFinite(ticks) ? ticks : '—') + ' tick'
          + (trace.forced === true ? '；证据未凑齐，到等待上限 ' + fmtMs(trace.maxWaitMs) + ' 强制重评' : '')
          + '。到期重读因子重评，条件仍成立才发卖信号',
      };
    }
    return null;
  }

  return {
    ORDINARY: ORDINARY,
    KEYS: KEYS,
    KEY_LABEL: KEY_LABEL,
    error: error,
    state: state,
    describe: describe,
    summarize: summarize,
    fmtMs: fmtMs,
    fmtDur: fmtDur,
    trace: trace,
  };
}));
