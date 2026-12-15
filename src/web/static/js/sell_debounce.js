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
 *     可选 byType（T265 续二 2026-11-30 用户「卖早了，市值中等，debounce 需要久一点」）=
 *       {卖出点位类型 id: 三键}——某类型的卖信号用该类型的确认窗，其余类型用基础三键。
 * 引擎级缺省（实验配置 ws 段 sellDebounceMs / sellDebounceMinTicks / sellDebounceMaxWaitMs）已退役。
 *
 * 本文件零 DOM 零网络：只做「腿 → 去抖描述」「腿 → 保存前预检」「腿 × 类型 → 生效三键」「信号留痕 → 文案」。
 * ⚠ 预检规则是服务端的镜像（真相源 = src/strategies/StrategyEngine.js normalizeSellLegDebounce /
 *   normalizeSellDebounceByType；生效窗 = src/trading-engine/core/sell-debounce.js resolveSellLegDebounce；
 *   loadStrategies 拒启 / validateLegs 400 同源）——单测 test/_test_sell_debounce_leg_config.cjs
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
  /** 卖出点位类型 id → 短名（键集与顺序镜像 src/market-analysis/sell-point-type-router.js SELL_POINT_TYPES；
   *  单测对锁；byType 的合法键即此处的键） */
  var TYPE_SHORT = { market_maker_loss: '做市币止损', mega_cap: '极高市值', ultra_cap: '超高市值', high_cap: '高市值', mid_cap: '中等市值', low_cap: '低市值', normal: '地板市值' };
  var TYPES = Object.keys(TYPE_SHORT);

  // 与服务端同款 Number() 归一（null/undefined=键缺席由调用方剔除；其余一律 Number——'' → 0、true → 1 与服务端一致）
  function num(v, lo, hi, intOnly) {
    if (v == null) return null;
    var n = Number(v);
    if (!isFinite(n) || n < lo || n > hi || (intOnly && Math.floor(n) !== n)) return undefined;
    return n;
  }

  /** 确认窗三键形状（>0 冻结 / ≥0 证据 / ≥0 上限，皆有限数）——resolveSellLegDebounce _isWindowParams 同款 */
  function isWindow(p) {
    return !!p && typeof p === 'object' && !Array.isArray(p)
      && isFinite(Number(p.debounceMs)) && Number(p.debounceMs) > 0
      && isFinite(Number(p.minTicks)) && Number(p.minTicks) >= 0
      && isFinite(Number(p.maxWaitMs)) && Number(p.maxWaitMs) >= 0;
  }

  /**
   * sellDebounce.byType 预检（镜像 normalizeSellDebounceByType）：键=卖出点位类型 id；每条三键齐全且
   * 冻结时间 > 0；未知键 / 未知类型 / 缺键 / 越界 → 错误串。检查顺序与错误文案与服务端逐字相同
   * （单测 G1b 对锁）。
   * @returns {string|null}
   */
  function byTypeError(raw) {
    if (raw == null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      return 'sellDebounce.byType 必须是对象 {卖出点位类型 id: {debounceMs,minTicks,maxWaitMs}}，实际 ' + JSON.stringify(raw);
    }
    var ids = Object.keys(raw);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      var entry = raw[id];
      if (TYPES.indexOf(id) < 0) return 'sellDebounce.byType 未知卖出点位类型 "' + id + '"（可用：' + TYPES.join('/') + '）';
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return 'sellDebounce.byType.' + id + ' 必须是对象 {debounceMs,minTicks,maxWaitMs}，实际 ' + JSON.stringify(entry);
      }
      var missing = [];
      for (var j = 0; j < KEYS.length; j++) if (entry[KEYS[j]] == null) missing.push(KEY_LABEL[KEYS[j]]);
      if (missing.length) return 'sellDebounce.byType.' + id + ' 三键须齐全（覆盖条目是完整确认窗），缺：' + KEYS.filter((k) => entry[k] == null).join('/');
      if (!(Number(entry.debounceMs) > 0)) return 'sellDebounce.byType.' + id + '.debounceMs=' + entry.debounceMs + '（确认窗冻结时间须 >0）';
      var ek = Object.keys(entry);
      for (var m = 0; m < ek.length; m++) {
        var k = ek[m];
        var lim = LIMITS[k];
        if (!lim) return 'sellDebounce.byType.' + id + ' 未知键 "' + k + '"（仅支持 minTicks/debounceMs/maxWaitMs）';
        if (num(entry[k], lim[0], lim[1], lim[2]) === undefined) {
          return 'sellDebounce.byType.' + id + '.' + k + ' 非法值 ' + JSON.stringify(entry[k]) + '（须' + (lim[2] ? '整数' : '数值') + ' ∈ [' + lim[0] + ', ' + lim[1] + ']）';
        }
      }
    }
    return null;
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
      return 'sellDebounce 必须是对象（键：debounceMs/minTicks/maxWaitMs[/byType]）';
    }
    var vals = {};
    var present = 0;
    var hasByType = false;
    var ks = sd ? Object.keys(sd) : [];
    for (var i = 0; i < ks.length; i++) {
      var k = ks[i];
      if (k === 'byType') {
        var btErr = byTypeError(sd.byType);
        if (btErr) return btErr;
        if (sd.byType && Object.keys(sd.byType).length > 0) hasByType = true;
        continue;
      }
      var lim = LIMITS[k];
      if (!lim) return 'sellDebounce 未知键 "' + k + '"（仅支持 debounceMs/minTicks/maxWaitMs/byType）';
      if (sd[k] == null) continue;
      var n = num(sd[k], lim[0], lim[1], lim[2]);
      if (n === undefined) {
        return 'sellDebounce.' + k + ' 非法值 ' + JSON.stringify(sd[k]) + '（须' + (lim[2] ? '整数' : '数值') + ' ∈ [' + lim[0] + ', ' + lim[1] + ']）';
      }
      vals[k] = n;
      present++;
    }
    if (bypass && (present > 0 || hasByType)) return '卖腿同时配置了立即卖（bypassDebounce）与确认窗（sellDebounce）——二选一';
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

  /** 类型短名（未知 id 原样返回——不猜） */
  function typeLabel(id) {
    return Object.prototype.hasOwnProperty.call(TYPE_SHORT, id) ? TYPE_SHORT[id] : String(id);
  }

  /** 确认窗三键 → 短文案（describe 的 text 去掉「⏱ 」前缀）：冻结 3500ms · ≥5 tick · 上限 120s */
  function windowText(p) {
    var pure = Number(p.minTicks) === 0;
    return pure
      ? '冻结 ' + fmtMs(p.debounceMs) + '（纯时间）'
      : '冻结 ' + fmtMs(p.debounceMs) + ' · ≥' + Number(p.minTicks) + ' tick · 上限 ' + fmtMs(p.maxWaitMs);
  }

  /** 腿的按类型覆盖表（原始腿读 sellDebounce.byType；装载后腿读 sellDebounceByType——sellLegDebounceByType 同款）；无=null */
  function byTypeTable(leg) {
    if (!leg || typeof leg !== 'object') return null;
    if (leg.sellDebounceByType && typeof leg.sellDebounceByType === 'object') return leg.sellDebounceByType;
    var p = leg.sellDebounce;
    return p && typeof p === 'object' && p.byType && typeof p.byType === 'object' ? p.byType : null;
  }

  /** 合规确认窗腿的按类型覆盖条目（按注册表类型序）：[{type, label, params}]；无=[] */
  function byTypeEntries(leg) {
    var bt = byTypeTable(leg);
    if (!bt) return [];
    var out = [];
    for (var i = 0; i < TYPES.length; i++) {
      var e = bt[TYPES[i]];
      if (!isWindow(e)) continue;
      out.push({ type: TYPES[i], label: typeLabel(TYPES[i]), params: { debounceMs: Number(e.debounceMs), minTicks: Number(e.minTicks), maxWaitMs: Number(e.maxWaitMs) } });
    }
    return out;
  }

  /** 按类型覆盖长文案：相同三键的类型并作一组——「中等市值 8000ms·≥5 tick·上限 60s；低市值·地板市值 1000ms·≥1 tick·上限 3s」 */
  function byTypeLongText(entries) {
    var groups = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var w = windowText(e.params);
      var g = null;
      for (var j = 0; j < groups.length; j++) if (groups[j].w === w) { g = groups[j]; break; }
      if (!g) { g = { w: w, labels: [] }; groups.push(g); }
      g.labels.push(e.label);
    }
    return groups.map((g) => g.labels.join('·') + ' ' + g.w).join('；');
  }

  /**
   * 腿 → 展示文案。
   * @returns {{state: string, text: string, title: string, params: Object|null, error: string|null,
   *   byType: Array<{type:string,label:string,params:Object}>, byTypeText: string, byTypeShort: string}}
   *   text        短文案（基础三键；列表行 / 徽章）
   *   byTypeText  按类型覆盖长文案（无覆盖=''）
   *   byTypeShort 按类型覆盖短标记（无覆盖=''；有='＋按类型 ×N'，N=覆盖的类型数）
   *   title       悬浮说明（完整口径，含按类型覆盖）
   */
  function describe(leg) {
    var st = state(leg);
    var err = error(leg);
    if (st === 'invalid') {
      return { state: st, text: '⏱ 去抖未合规', title: '⚠ ' + err, params: null, error: err, byType: [], byTypeText: '', byTypeShort: '' };
    }
    if (st === 'bypass') {
      return { state: st, text: '⏱ 立即卖（不冻结）', title: 'bypassDebounce: true——条件成立即发卖信号，不冻结', params: null, error: null, byType: [], byTypeText: '', byTypeShort: '' };
    }
    var p = leg.sellDebounce;
    var params = { debounceMs: Number(p.debounceMs), minTicks: Number(p.minTicks), maxWaitMs: Number(p.maxWaitMs) };
    var pure = params.minTicks === 0;
    var bt = byTypeEntries(leg);
    var btText = byTypeLongText(bt);
    var btShort = bt.length > 0 ? '＋按类型 ×' + bt.length : '';
    var title = pure
      ? '确认窗：条件首次成立起冻结 ' + fmtMs(params.debounceMs) + '，到期重评仍成立才卖（不要求 tick 证据）'
      : '确认窗：条件首次成立起冻结 ' + fmtMs(params.debounceMs) + '，冻结期间须见 ≥' + params.minTicks
        + ' 笔新 tick 证据（同一笔链上 tick 只算一份），到期证据也齐才重评、仍成立才卖；证据凑不齐最多等 '
        + fmtMs(params.maxWaitMs) + ' 后强制重评';
    if (btText) {
      title += '。按卖出点位类型覆盖（T265 续二）：' + btText + '——本信号属于哪个类型就用哪个确认窗，'
        + '无该类型条目用上方基础三键；条件首次成立起算时按当刻类型固化';
    }
    return {
      state: st,
      text: '⏱ ' + windowText(params),
      title: title,
      params: params,
      error: null,
      byType: bt,
      byTypeText: btText,
      byTypeShort: btShort,
    };
  }

  /**
   * 腿 × 卖出点位类型 → 本类型实际生效的确认窗（resolveSellLegDebounce(strategy, typeKey) 的镜像）：
   * 有该类型的覆盖条目 → 其三键；无 → 基础三键。
   * @param {Object} leg - 卖腿（原始腿 / 装载后腿）
   * @param {string|null} [type] - 本信号卖出点位类型 id
   * @returns {{state: string, params: Object|null, typeKey: string|null, label: string}}
   *   state='window' 时 params=生效三键；typeKey=命中的覆盖类型（null=基础三键）；label=该类型短名
   */
  function effectiveForType(leg, type) {
    var st = state(leg);
    if (st !== 'window') return { state: st, params: null, typeKey: null, label: '' };
    var tk = type == null ? null : String(type);
    var bt = tk ? byTypeTable(leg) : null;
    var ov = bt && Object.prototype.hasOwnProperty.call(bt, tk) ? bt[tk] : null;
    var useOv = isWindow(ov);
    var p = useOv ? ov : leg.sellDebounce;
    return {
      state: 'window',
      params: { debounceMs: Number(p.debounceMs), minTicks: Number(p.minTicks), maxWaitMs: Number(p.maxWaitMs) },
      typeKey: useOv ? tk : null,
      label: useOv ? typeLabel(tk) : '',
    };
  }

  /**
   * 卖腿列表 → 汇总（库页 / 创建页 / 实验页一行打齐）。
   * @returns {{total: number, bypass: number, window: number, invalid: number,
   *   groups: Array<{label: string, n: number}>,
   *   byType: Array<{label: string, n: number, types: string[]}>}}
   *   groups  基础三键分组（按腿序首现排列）
   *   byType  按类型覆盖分组：相同三键并作一组，n=带该组条目的腿数，types=组内类型 id（注册表序）
   */
  function summarize(sellLegs) {
    var out = { total: 0, bypass: 0, window: 0, invalid: 0, groups: [], byType: [] };
    var idx = {};
    var btIdx = {};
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
      var bt = byTypeEntries(legs[i]);
      var seen = {};
      for (var j = 0; j < bt.length; j++) {
        var w = windowText(bt[j].params);
        if (btIdx[w] == null) {
          btIdx[w] = out.byType.length;
          out.byType.push({ label: w, n: 0, types: [] });
        }
        var g = out.byType[btIdx[w]];
        // 组内类型清单逐条目登记（同一腿的两个类型同窗=两个类型都在清单里）；腿数每腿每组只计一次
        if (g.types.indexOf(bt[j].type) < 0) {
          // 类型序保持注册表序：插入到第一个「注册表序更靠后」的现有类型之前
          var at = g.types.length;
          for (var t = 0; t < g.types.length; t++) if (TYPES.indexOf(g.types[t]) > TYPES.indexOf(bt[j].type)) { at = t; break; }
          g.types.splice(at, 0, bt[j].type);
        }
        if (seen[w]) continue; // 同一腿同组多条目只计一次腿数
        seen[w] = true;
        g.n++;
      }
    }
    return out;
  }

  /** 汇总里「按类型覆盖」一段的文案（无覆盖=''）：按类型覆盖 冻结 1000ms · ≥1 tick · 上限 3s（低市值·地板市值）×2 ｜ … */
  function byTypeSummaryText(sm) {
    if (!sm || !sm.byType || !sm.byType.length) return '';
    return sm.byType.map((g) => g.label + '（' + g.types.map(typeLabel).join('·') + '）×' + g.n).join(' ｜ ');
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
      // T265 续二：本信号生效的是某类型的覆盖窗（metadata.sellDebounce.type=卖出点位类型 id）——文案标出类型
      var byType = typeof trace.type === 'string' && trace.type ? trace.type : null;
      var typeTag = byType ? '［' + typeLabel(byType) + '］' : '';
      var short = '确认窗' + (typeTag || ' ') + fmtMs(trace.debounceMs) + ' · ' + (parts.length ? parts.join(' · ') + ' · ' : '') + '到期重评仍成立';
      if (trace.forced === true) short += '（到等待上限强制重评）';
      return {
        short: short,
        title: '确认窗腿：条件首次成立起冻结 ' + fmtMs(trace.debounceMs) + (need > 0 ? '，期间须见 ≥' + need + ' 笔新 tick 证据' : '')
          + (byType ? '（本信号按卖出点位类型「' + typeLabel(byType) + '」的覆盖窗 ' + trace.type + '）' : '')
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
    TYPE_SHORT: TYPE_SHORT,
    error: error,
    state: state,
    describe: describe,
    effectiveForType: effectiveForType,
    summarize: summarize,
    byTypeSummaryText: byTypeSummaryText,
    windowText: windowText,
    typeLabel: typeLabel,
    fmtMs: fmtMs,
    fmtDur: fmtDur,
    trace: trace,
  };
}));
