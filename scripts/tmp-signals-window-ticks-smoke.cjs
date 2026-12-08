/**
 * 信号页「展示窗口区间补拉」——真实 DOM 冒烟（零依赖：本机 Chrome headless + CDP over WebSocket）。
 * 2026-12-08「X 轴/市值轴异常」事故修复后必跑（窗口落在已加载页之外 → 自动按窗口时间范围补拉；
 * 时间标注窗=展示窗口界——信号可能落在末笔 tick 之后）。配套零 DB 单测
 * test/_test_signals_window_ticks.cjs（机制/真值表/过期响应/源码锁/突变检验）；本脚本=真实页面落地验证。
 *
 * 前置：本地 web 实例已在跑（严禁在远程服务器起 web）。只读 GET，零落库。
 * 用法：node scripts/tmp-signals-window-ticks-smoke.cjs [baseUrl=http://localhost:3010] [expId]
 *       缺省实验=金狗集合回测 a890427c（事故四票所在）。期望值一律按接口数据现算，不写死。
 * 覆盖：W0 页面脚本版本/新方法在场 / W1 事故四票（页外窗口）自动补拉后三图同窗（各自轴范围落在窗口内
 *       且覆盖全部信号时刻）、市值轴正常、信号线齐全（含「信号落在末笔 tick 之后」的 Troll）、补拉请求
 *       from/to 逐字（窄窗不足 10 条=窄窗 + ±10min 两次）/ W2 已覆盖票零补拉（存量路径不变）/
 *       W3 跨页尾买入票（页外卖出成交落在真实 K 线上）/ W4 N 秒窗口跨出页尾→补拉、重置→复用 /
 *       W5 失败注入（HTTP 500 / 接口忽略时间范围）=状态条红字+占位、不冒充 / W6 区间内 0 条=占位写明 /
 *       W7 全程无未预期页面异常
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9333 + Math.floor(Math.random() * 400);
const BASE = process.argv[2] || 'http://localhost:3010';
const EXP = process.argv[3] || 'a890427c-93bc-4e00-bdb3-217229427be7';
const VIEW = { width: 1440, height: 1000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
let pass = 0, fail = 0;
const check = (name, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; log(`  ✓ ${name}`); } else { fail++; log(`  ✗ ${name}\n    期望 ${e}\n    实际 ${a}`); }
};
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60 * 1000;

(async () => {
  const j = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`); return r.json(); };
  /** 按时间范围拉全 ticks（与页面 _fetchTicksRange 同口径：offset 按实际返回条数推进） */
  const rangeTicks = async (tok, from, to) => {
    const all = []; let offset = 0;
    for (;;) {
      const r = await j(`${BASE}/api/ticks?tokenAddress=${tok}&from=${iso(from)}&to=${iso(to)}&limit=5000&offset=${offset}`);
      const page = r.data || []; all.push(...page); offset += page.length;
      const total = r.pagination && r.pagination.total;
      if (!page.length || (Number.isFinite(total) && all.length >= total)) break;
    }
    return all;
  };
  const sigMs = (s) => Date.parse(s.timestamp || s.created_at);
  const okPts = (t) => (parseFloat(t.bnb_amount) || 0) >= 0.005 && (parseFloat(t.price_bnb) || 0) > 0; // 页面气泡门槛 MIN_BNB=0.005
  /** 每票期望值（接口现算）：窗口界 / 放宽 / 窗口内 ticks / 足额气泡点 / 信号线 / 成交 */
  const expectOf = async (tok) => {
    const sigs = (await j(`${BASE}/api/experiment/${EXP}/signals?tokenAddress=${tok}&limit=10000`)).signals || [];
    const obs = (await j(`${BASE}/api/experiment/${EXP}/signals?tokenAddress=${tok}&signalType=OBSERVE&limit=200`)).signals || [];
    const trades = (await j(`${BASE}/api/experiment/${EXP}/trades?tokenAddress=${tok}&success=true&limit=1000`)).data || [];
    const baseR = await j(`${BASE}/api/ticks?tokenAddress=${tok}&limit=5000`);
    const base = baseR.data || [];
    const times = [...sigs, ...obs].map(sigMs).filter(Number.isFinite).sort((a, b) => a - b);
    if (!times.length) throw new Error(`票 ${tok} 无信号——本冒烟需要带信号的票`);
    const win = [times[0] - 5 * MIN, times[times.length - 1] + 5 * MIN];
    let range = win, ticks = await rangeTicks(tok, win[0], win[1]);
    const widened = ticks.length < 10; // 页面放宽规则：窄窗不足 10 条 → ±10min（窄窗、宽窗各补拉一次）
    if (widened) { range = [times[0] - 10 * MIN, times[times.length - 1] + 10 * MIN]; ticks = await rangeTicks(tok, range[0], range[1]); }
    const sigTimes = sigs.filter((x) => x.signal_type !== 'OBSERVE').map(sigMs).filter(Number.isFinite).sort((a, b) => a - b);
    const baseMs = base.map((t) => Date.parse(t.block_time));
    const complete = !!(baseR.pagination && Number.isFinite(baseR.pagination.total) && base.length >= baseR.pagination.total);
    return {
      sigs, trades, base, baseTotal: baseR.pagination ? baseR.pagination.total : null, win, range, ticks, widened, sigTimes,
      covered: complete || (baseMs.length ? Math.max(...baseMs) >= win[1] : false),
      pts: ticks.filter(okPts).length,
      sigLines: sigs.filter((s) => s.signal_type !== 'OBSERVE').length,
    };
  };

  const INCIDENT = ['0x8dc53d52c37818ef867cc98a97a7ec44eac67777', '0x91159c731b5309cce8645670c7ca101952307777',
    '0xddca1e50c7a039e1d2993d9b0d62b009a1597777', '0xee1535260b5184c67135e567ec896d1e746c7777'];
  const COVERED = ['0x80a9a3b689065a9dc6fb3eb648ad09de8bf87777', '0x435d3b5ae24181a5a0423c7c22ccdb0e66967777'];
  const STRADDLE = ['0x0eb0bd2c033d4498bd08fdb9c0bdc3b811de7777', '0x979d45859965e0bee9e0e82376f0789a73937777'];
  const E = {};
  for (const t of [...INCIDENT, ...COVERED, ...STRADDLE]) E[t] = await expectOf(t);
  for (const t of INCIDENT) if (E[t].covered || E[t].pts === 0) throw new Error(`事故票 ${t} 前提不成立（covered=${E[t].covered} pts=${E[t].pts}）`);
  for (const t of COVERED) if (!E[t].covered || E[t].pts === 0) throw new Error(`已覆盖票 ${t} 前提不成立（covered=${E[t].covered} pts=${E[t].pts}）`);
  for (const t of STRADDLE) if (E[t].covered || E[t].pts <= E[t].base.length || !E[t].trades.length) throw new Error(`跨页尾票 ${t} 前提不成立`);
  log(`实验 ${EXP}`);
  for (const t of [...INCIDENT, ...COVERED, ...STRADDLE]) {
    const e = E[t];
    const lastTick = Math.max(...e.ticks.map((x) => Date.parse(x.block_time)));
    log(`  ${t.slice(0, 10)} 信号 ${e.sigs.length} · 成交 ${e.trades.length} · 单页 ${e.base.length}/${e.baseTotal} 末条 ${iso(Math.max(...e.base.map((x) => Date.parse(x.block_time)))).slice(11, 19)}`
      + ` · 窗口 ${iso(e.win[0]).slice(11, 19)}~${iso(e.win[1]).slice(11, 19)}${e.widened ? '（放宽到 ±10min）' : ''}`
      + ` · 窗内 ${e.ticks.length} 条/${e.pts} 点 · 覆盖=${e.covered}`
      + (e.sigTimes.length && e.sigTimes[e.sigTimes.length - 1] > lastTick ? ` · ★末条信号 ${iso(e.sigTimes[e.sigTimes.length - 1]).slice(11, 19)} 在末笔 tick ${iso(lastTick).slice(11, 19)} 之后` : ''));
  }

  // ── 页面内 fetch 桩（透明计数；失败注入模式走 URL 参数 &_wt=——about:blank 上读不了 sessionStorage）──
  const STUB = `(() => {
    window.__wt = { range: [], base: 0, mode: new URLSearchParams(location.search).get('_wt') || '' };
    const orig = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const u = new URL(url, location.origin); const q = u.searchParams;
      if (u.pathname === '/api/ticks' && q.has('tokenAddress') && q.has('from') && q.has('to')) {
        window.__wt.range.push({ from: q.get('from'), to: q.get('to'), offset: q.get('offset') });
        const m = window.__wt.mode;
        const json = (obj, status) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
        if (m === 'http500') return json({}, 500);
        if (m === 'empty') return json({ success: true, data: [], pagination: { total: 0, limit: 5000, offset: 0 } }, 200);
        if (m === 'ignoreRange') { q.delete('from'); q.delete('to'); return orig(u.origin + u.pathname + '?' + q, init); } // 模拟旧进程：忽略时间范围回最早一页
      } else if (u.pathname === '/api/ticks') {
        window.__wt.base++;
      }
      return orig(input, init);
    };
  })();`;

  const prof = `/tmp/rj-cdp/prof-${Date.now()}`;
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', `--window-size=${VIEW.width},${VIEW.height}`, 'about:blank'], { stdio: 'ignore' });
  try {
    let target;
    for (let i = 0; i < 60 && !target; i++) {
      try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); target = list.find((t) => t.type === 'page'); } catch (e) { /* not up yet */ }
      if (!target) await sleep(250);
    }
    if (!target) throw new Error('Chrome 调试口未就绪');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0; const pending = new Map(); const pageErrors = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') pageErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') pageErrors.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
    };
    const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    const ev = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error('页面脚本异常: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
      return r.result.result.value;
    };
    const waitFor = async (expression, label, timeoutMs = 120000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) { if (await ev(expression)) return true; await sleep(250); }
      throw new Error('等待超时: ' + label);
    };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1, mobile: false });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
    const SIG_PAGE = `${BASE}/experiment/${EXP}/signals`;
    const IDLE = `!document.getElementById('window-ticks-status').textContent.includes('⏳')`;
    // 就绪=该票基数已画过（_lastToken 对上且 _lastTickData 已设：成功建图与占位两条路径都会设）
    const ready = (tok) => `!!(window.experimentSignals && window.experimentSignals._lastTickData && window.experimentSignals._lastToken && String(window.experimentSignals._lastToken.address).toLowerCase() === ${JSON.stringify(tok)} && ${IDLE})`;
    const nav = async (tok, mode = '') => {
      await send('Page.navigate', { url: `${SIG_PAGE}?token=${tok}&_cb=${Date.now()}${mode ? `&_wt=${mode}` : ''}` });
      await waitFor(ready(tok), '页面就绪 ' + tok.slice(0, 10));
      await sleep(900);
    };
    const state = () => ev(`(() => {
      const s = window.experimentSignals;
      const iso = (ms) => ms == null ? null : new Date(ms).toISOString();
      const xr = (ch) => (ch && ch.scales && ch.scales.x && ch.scales.x.min != null && Number.isFinite(ch.scales.x.min)) ? [iso(ch.scales.x.min), iso(ch.scales.x.max)] : null;
      const w = s._lastWindow || {};
      const legend = {};
      for (const d of (s.chart ? s.chart.data.datasets : [])) { const m = /^(.*) \\((\\d+)\\)$/.exec(d.label); if (m) legend[m[1]] = Number(m[2]); }
      const pts = Object.entries(legend).filter(([k]) => !k.startsWith('成交')).reduce((n, [, v]) => n + v, 0);
      const ph = document.getElementById('kline-chart-placeholder');
      const st = document.getElementById('window-ticks-status');
      // 买卖信号线=标注时刻落在该票买卖信号时刻集合里、且线宽 ≥2（信号线 2/3px；成交细线 1px、轮次 1.5px）。
      // ⚠不能按边框色数——标注插件初始化后会改写标注配置对象，颜色字段不再可靠
      const sigSet = new Set((s.signals || []).filter((x) => x.signal_type !== 'OBSERVE').map((x) => new Date(x.timestamp || x.created_at).getTime()).filter(Number.isFinite));
      const sigN = (ch) => ch ? ch.options.plugins.annotation.annotations.filter((a) => a.type === 'line' && Number(a.borderWidth) >= 2 && sigSet.has(a.xMin)).length : -1;
      const candleTimes = s.candleChart ? s.candleChart.data.datasets[0].data.map((c) => c.x) : [];
      return {
        token: s._lastToken ? String(s._lastToken.address).toLowerCase() : null,
        baseTicks: (s._lastTickData || []).length, complete: s._tickDataComplete,
        cache: s._windowTicks ? { from: iso(s._windowTicks.trimStart), to: iso(s._windowTicks.trimEnd), n: s._windowTicks.ticks.length } : null,
        err: s._windowTicksError,
        hasChart: !!s.chart, pts,
        x: { bubble: xr(s.chart), candle: xr(s.candleChart), holder: xr(s.holderChart) },
        y: (s.chart && Number.isFinite(s.chart.scales.y.min)) ? [s.chart.scales.y.min, s.chart.scales.y.max] : null,
        sigAnn: { bubble: sigN(s.chart), candle: sigN(s.candleChart), holder: sigN(s.holderChart) },
        annX: s.chart ? s.chart.options.plugins.annotation.annotations.map((a) => iso(a.xMin)) : [],
        tradeN: (legend['成交▲'] || 0) + (legend['成交▼'] || 0),
        tradeX: (() => { const o = []; for (const d of (s.chart ? s.chart.data.datasets : [])) if (d.label.startsWith('成交')) for (const p of d.data) o.push(p.x); return o.sort((a, b) => a - b).map(iso); })(),
        candleN: candleTimes.length, candleLast: candleTimes.length ? iso(Math.max(...candleTimes)) : null,
        candleShown: !document.getElementById('candle-chart-wrapper').classList.contains('hidden'),
        status: st.textContent, statusShown: !st.classList.contains('hidden'), statusColor: getComputedStyle(st).color,
        placeholder: (ph && getComputedStyle(ph).display !== 'none') ? ph.textContent.replace(/\\s+/g, ' ').trim() : null,
        tickWindowSec: s.tickWindowSec, full: s._fullTickRange, focus: s._tradeFocus,
        script: (document.querySelector('script[src*="experiment_signals.js"]') || {}).src || '',
        hasPrepare: typeof s._prepareWindowTicks === 'function',
      };
    })()`);
    const reqs = () => ev('window.__wt');
    const shot = async (name) => {
      const clip = await ev(`(() => { const r = document.getElementById('kline-chart-wrapper').getBoundingClientRect(); return { x: 0, y: Math.max(0, r.top - 8), width: ${VIEW.width}, height: Math.round(Math.min(${VIEW.height}, r.bottom - r.top + 16)) }; })()`);
      const r = await send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
      const f = `/tmp/rj-cdp/wt-${name}.png`;
      try { fs.mkdirSync('/tmp/rj-cdp', { recursive: true }); fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); return f; } catch (e) { return null; }
    };
    const inWin = (t, e) => Date.parse(t) >= e.win[0] && Date.parse(t) <= e.win[1];
    // 三图「同窗」=各自 X 轴落在展示窗口内、且覆盖全部信号时刻，且三图 X 轴逐位相同（三图都叠加
    // suggestedMin/Max=窗内 ticks 界 ∪ 标注位置：散点图只画足额 tick、Holder 点只在持有人变化处，不设则
    // 轴比窗口窄——Troll 的散点图会缩成 1 秒宽毫秒轴；标注位置必须并进建议范围，否则标注插件不再外扩、
    // 末笔 tick 之后的信号线被挡在轴外）
    const sameWindow = (st, e) => {
      const [s0, s1] = [e.sigTimes[0], e.sigTimes[e.sigTimes.length - 1]];
      const inWin = ['bubble', 'candle', 'holder'].map((k) => {
        const x = st.x[k];
        return !!x && Date.parse(x[0]) >= e.range[0] && Date.parse(x[1]) <= e.range[1] && Date.parse(x[0]) <= s0 && Date.parse(x[1]) >= s1;
      });
      // 三图 X 轴逐位相同：非钉轴模式三图都叠加「窗内 ticks 界 ∪ 标注位置」的建议范围
      return [...inWin, JSON.stringify(st.x.bubble) === JSON.stringify(st.x.candle), JSON.stringify(st.x.candle) === JSON.stringify(st.x.holder)];
    };
    const sigAnn = (e) => ({ bubble: e.sigLines, candle: e.sigLines, holder: e.sigLines });

    // ════════ W0 ════════
    log('\n[W0] 页面脚本版本与修复代码在场（防「静态 JS 新、页面吃缓存旧实现」）');
    await nav(INCIDENT[0]);
    let st = await state();
    const ver = /v=(\d+)/.exec(st.script);
    check('W0 脚本 ?v≥449 且实例带 _prepareWindowTicks', [ver ? Number(ver[1]) >= 449 : false, st.hasPrepare], [true, true]);

    // ════════ W1 ════════
    log('\n[W1] 事故四票：窗口全在已加载页之外 → 自动补拉；三图同窗、轴范围随数据、信号线/气泡齐全');
    for (const t of INCIDENT) {
      const e = E[t];
      await nav(t);
      st = await state();
      const r = await reqs();
      const [w0, w1, r0, r1] = [iso(e.win[0]), iso(e.win[1]), iso(e.range[0]), iso(e.range[1])];
      const expReqs = e.widened ? [[w0, w1], [r0, r1]] : Array.from({ length: Math.ceil(e.ticks.length / 1000) }, () => [r0, r1]);
      const expOffsets = e.widened ? [0, 0] : expReqs.map((_, i) => i * 1000);
      const tag = t.slice(0, 10);
      log(`  ── ${tag}：补拉 ${r.range.length} 个区间请求 · 窗内 ${e.ticks.length} 条/${e.pts} 点 · 信号线 ${e.sigLines}`);
      check(`W1 ${tag} 基数=单页 ${e.base.length} 条（未拉全量：基数请求恰 1 次）`, [st.baseTicks, r.base], [e.base.length, 1]);
      check(`W1 ${tag} 区间补拉请求 from/to 逐字（${e.widened ? '窄窗不足 10 条 → 窄窗 + ±10min 各一次' : `${expReqs.length} 页`}）`,
        [r.range.map((x) => [x.from, x.to]), r.range.map((x) => Number(x.offset))], [expReqs, expOffsets]);
      check(`W1 ${tag} 缓存范围=展示窗口、无报错、状态条隐藏`,
        [st.cache && st.cache.from, st.cache && st.cache.to, st.cache && st.cache.n, st.err, st.statusShown], [r0, r1, e.ticks.length, '', false]);
      check(`W1 ${tag} 散点图建成、tick 气泡点=窗内足额 ticks（接口现算 ${e.pts}）`, [st.hasChart, st.pts], [true, e.pts]);
      check(`W1 ${tag} 三图 X 轴同窗：落在展示窗口内、覆盖全部信号时刻（${iso(e.sigTimes[0]).slice(11, 19)}~${iso(e.sigTimes[e.sigTimes.length - 1])}）、三图逐位相同、不再是假 24h`,
        [sameWindow(st, e), st.x.bubble, ['bubble', 'candle', 'holder'].map((k) => st.x[k] && (Date.parse(st.x[k][1]) - Date.parse(st.x[k][0])) / MIN < 24 * 60)],
        [[true, true, true, true, true], st.x.candle, [true, true, true]]);
      check(`W1 ${tag} 市值轴范围有限且合理（0 < 轴 < 1000 BNB；事故时上限 1e10）`, !!st.y && st.y[0] > 0 && st.y[1] > st.y[0] && st.y[1] < 1000, true);
      check(`W1 ${tag} 三图画出全部买卖信号线（${e.sigLines}）`, [st.annX.length >= e.sigLines, st.sigAnn], [true, sigAnn(e)]);
      check(`W1 ${tag} K 线图显示`, [st.candleShown, st.candleN > 0], [true, true]);
      check(`W1 ${tag} 无占位`, st.placeholder, null);
      const lastTick = Math.max(...e.ticks.map((x) => Date.parse(x.block_time)));
      const lastSig = e.sigTimes[e.sigTimes.length - 1];
      if (lastSig > lastTick) {
        // 信号落在末笔 tick 之后（去抖等满上限才结算、其后无 tick）：按 tick 界过滤会丢这条线、轴也到不了信号处
        check(`W1 ${tag} ★信号落在末笔 tick 之后（信号 ${iso(lastSig).slice(11, 19)} > 末笔 tick ${iso(lastTick).slice(11, 19)}）：信号线仍画出、三图 X 轴右端 ≥ 信号时刻`,
          [true, ['bubble', 'candle', 'holder'].map((k) => Date.parse(st.x[k][1]) >= lastSig)], [true, [true, true, true]]);
      } else {
        log(`  （${tag} 末条信号不晚于末笔 tick，「信号落在末笔 tick 之后」的现场断言不适用）`);
      }
      if (t === INCIDENT[0] || t === INCIDENT[1]) log('  截图 ' + (await shot('w1-' + t.slice(2, 8))));
    }
    // ════════ W2 ════════
    log('\n[W2] 已覆盖票（信号窗口在已加载页内）：零补拉、直接渲染（存量路径不变）');
    for (const t of COVERED) {
      const e = E[t];
      await nav(t);
      st = await state();
      const r = await reqs();
      check(`W2 ${t.slice(0, 10)} 零区间请求、无缓存、散点图气泡点=窗内足额 ticks（${e.pts}）`,
        [r.range.length, st.cache, st.hasChart, st.pts, st.statusShown, st.placeholder], [0, null, true, e.pts, false, null]);
      check(`W2 ${t.slice(0, 10)} 三图 X 轴同窗 + 信号线齐全（${e.sigLines}）`, [sameWindow(st, e), st.sigAnn], [[true, true, true, true, true], sigAnn(e)]);
    }

    // ════════ W3 ════════
    log('\n[W3] 跨页尾买入票：页尾落在窗口中途 → 补齐后段；页外卖出成交落在真实 K 线上');
    for (const t of STRADDLE) {
      const e = E[t];
      const pageEnd = Math.max(...e.base.map((x) => Date.parse(x.block_time)));
      const tradeMs = e.trades.map((x) => Date.parse(x.created_at || x.executed_at)).filter(Number.isFinite).sort((a, b) => a - b);
      await nav(t);
      st = await state();
      const r = await reqs();
      check(`W3 ${t.slice(0, 10)} 补拉窗口（${Math.ceil(e.ticks.length / 1000)} 页）、窗内 ${e.ticks.length} 条（基数窗内只有 ${e.base.filter((x) => inWin(x.block_time, e)).length} 条）`,
        [r.range.length, st.hasChart && st.pts], [Math.ceil(e.ticks.length / 1000), e.pts]);
      check(`W3 ${t.slice(0, 10)} 成交▲▼=${e.trades.length} 笔、末笔在页尾之后（${iso(pageEnd).slice(11, 19)}）仍画出`,
        [st.tradeN, st.tradeX[st.tradeX.length - 1], tradeMs[tradeMs.length - 1] > pageEnd], [e.trades.length, iso(tradeMs[tradeMs.length - 1]), true]);
      check(`W3 ${t.slice(0, 10)} K 线覆盖到末笔成交之后（页外有蜡烛）`, st.candleLast >= iso(tradeMs[tradeMs.length - 1] - 1000), true);
      check(`W3 ${t.slice(0, 10)} 三图 X 轴同窗 + 信号线齐全（${e.sigLines}，含页外的卖出信号）`, [sameWindow(st, e), st.sigAnn], [[true, true, true, true, true], sigAnn(e)]);
      log('  截图 ' + (await shot('w3-' + t.slice(2, 8))));
    }

    // ════════ W4 ════════
    log('\n[W4] N 秒窗口跨出页尾 → 应用时补拉；重置回默认窗口 → 复用超集缓存零请求');
    {
      const t = INCIDENT[3]; const e = E[t]; // myCoin：单页 1000 条只覆盖出生后 6 分 27 秒
      await nav(t);
      const born = Math.min(...e.ticks.map((x) => Date.parse(x.block_time)), ...e.base.map((x) => Date.parse(x.block_time)));
      const dayEnd = born + 86400 * 1000;
      const dayTicks = await rangeTicks(t, born, dayEnd);
      const dayLast = Math.max(...dayTicks.map((x) => Date.parse(x.block_time)));
      await ev(`(() => { document.getElementById('tick-time-window').value = '86400'; document.getElementById('apply-tick-window').click(); return true; })()`);
      await waitFor(`window.experimentSignals.tickWindowSec === 86400 && window.experimentSignals._windowTicks && window.experimentSignals._lastWindow && window.experimentSignals._lastWindow.trimEnd === ${dayLast} && ${IDLE}`, '24h 窗口补拉生效');
      await sleep(700);
      st = await state();
      const r = await reqs();
      check('W4 应用 24h 窗口：跨出页尾 → 按 [首 tick, +24h] 补拉（分页）、图上点数=24h 内足额 ticks、X 轴右端越过页尾',
        [r.range.slice(1).every((x) => x.from === iso(born) && x.to === iso(dayEnd)), r.range.length - 1, st.pts, Date.parse(st.x.bubble[1]) > Date.parse(e.base[e.base.length - 1].block_time)],
        [true, Math.ceil(dayTicks.length / 1000), dayTicks.filter(okPts).length, true]);
      await ev(`window.__wt.range.length = 0; true`);
      await ev(`(() => { document.getElementById('reset-tick-window').click(); return true; })()`);
      await waitFor(`window.experimentSignals.tickWindowSec === null && window.experimentSignals._lastWindow && window.experimentSignals._lastWindow.trimEnd != null && window.experimentSignals._lastWindow.trimEnd <= ${e.win[1]} && ${IDLE}`, '重置回默认窗口');
      await sleep(700);
      st = await state();
      check('W4 重置 → 默认窗口（首末信号±5min）、点数回落、24h 缓存覆盖 → 零新请求、信号线齐全',
        [st.pts, st.tickWindowSec, await ev('window.__wt.range.length'), st.sigAnn], [e.pts, null, 0, sigAnn(e)]);
    }

    // ════════ W5 ════════
    log('\n[W5] 失败注入：HTTP 500 / 接口忽略时间范围（旧进程形状）→ 状态条红字 + 显式占位，不冒充');
    for (const [mode, re] of [['http500', /HTTP 500/], ['ignoreRange', /未按时间范围过滤/]]) {
      const t = INCIDENT[0];
      const before = pageErrors.length;
      await nav(t, mode);
      st = await state();
      const r = await reqs();
      check(`W5 ${mode}：状态条显示（红字）失败原因`, [st.statusShown, re.test(st.status), st.statusColor === 'rgb(248, 113, 113)'], [true, true, true]);
      check(`W5 ${mode}：不建图（无假刻度）、占位写明窗口无 tick+补拉失败`, [st.hasChart, /展示窗口内没有 tick 数据/.test(st.placeholder || ''), re.test(st.placeholder || ''), st.cache], [false, true, true, null]);
      check(`W5 ${mode}：K 线图隐藏`, st.candleShown, false);
      check(`W5 ${mode}：恰一条 console.error（展示窗口 ticks 补拉失败）`, [pageErrors.length - before, pageErrors.slice(before).every((x) => x.includes('展示窗口 ticks 补拉失败'))], [1, true]);
      check(`W5 ${mode}：接口形状防线逐页即检（${mode === 'ignoreRange' ? '旧进程回最早一页：第一页即拦' : '首个请求即败'}，区间请求恰 1 次）`, r.range.length, 1);
      if (mode === 'http500') log('  截图 ' + (await shot('w5-http500')));
    }

    // ════════ W6 ════════
    log('\n[W6] 区间内确无 tick（接口回 0 条）：占位写明「区间内没有记录」');
    {
      await nav(INCIDENT[0], 'empty');
      st = await state();
      check('W6 占位=窗口无 tick · 已按窗口时间范围查询 0 条；状态条不报错', [st.hasChart, /展示窗口内没有 tick 数据/.test(st.placeholder || ''), /区间内没有记录/.test(st.placeholder || ''), st.statusShown], [false, true, true, false]);
    }

    // ════════ W7 ════════
    log('\n[W7] 页面异常');
    const unexpected = pageErrors.filter((x) => !x.includes('展示窗口 ticks 补拉失败'));
    check('W7 全程无未预期页面异常（W5 失败注入的那两条除外）', unexpected, []);

    log(`\n${fail === 0 ? '✅' : '❌'} 展示窗口区间补拉冒烟：${pass} 通过 / ${fail} 失败`);
    if (fail) process.exitCode = 1;
  } finally { chrome.kill('SIGKILL'); }
})().catch((e) => { console.error('冒烟执行失败:', e); process.exit(1); });
