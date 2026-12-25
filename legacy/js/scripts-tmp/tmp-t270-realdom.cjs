/**
 * T270 信号页真实 DOM 核对（零依赖：本机 Chrome headless + CDP over WebSocket）。
 * 2026-11-30 用户案源：实验 4fba02a1 票 0xb96de1cf…7777「下跌止损……在 debounce 的时候，价格已经开始回升了……至少不要卖在
 * 『买入』点位/价格超短期上涨上」——核对过滤臂启用后的卖信号卡与 ⓪ 类型卡标签在真实浏览器里的表现。
 * 前置：本地 web 实例已在跑（严禁在远程服务器起 web）。只读 GET，零落库。
 * 用法：node scripts/tmp-t270-realdom.cjs [baseUrl=http://localhost:3010] <expId> <tokenAddress> --blocked | --executed | --none
 *   --blocked   该票有一张被第六门拦的下跌止损卖信号卡（过滤臂启用 ∧ 证据 tick 是买入）：流水线「🚫 拦 strong_downtrend_hold」、
 *               第六门行值列「最近一笔=买入」chip、⓪ 类型卡标签「下跌止损过滤（未设强度线）；…；最近一笔是买入同样过滤」
 *   --executed  该票只有成交卖信号（缺省实验=事故现场：卖在坑底；或过滤臂启用后的陈旧快照盲卖）：「④ 执行 · 已卖出」、无拦截卡
 *   --none      该票没有卖信号（零证据不盲卖后条件翻假=没卖）
 * ⚠用 ?token= 而不是 #token=：只改 hash 的导航不触发重载。
 */
'use strict';
const { spawn } = require('child_process');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9700 + Math.floor(Math.random() * 200);
const args = process.argv.slice(2);
const BASE = args[0] && args[0].startsWith('http') ? args.shift() : 'http://localhost:3010';
const EXP = args[0];
const TOK = (args[1] || '').toLowerCase();
const MODE = args.includes('--blocked') ? 'blocked' : args.includes('--none') ? 'none' : args.includes('--executed') ? 'executed' : null;
if (!EXP || !TOK || !MODE) { console.error('用法: node scripts/tmp-t270-realdom.cjs [baseUrl] <expId> <tokenAddress> --blocked | --executed | --none'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0; let fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? '\n    ' + String(detail).slice(0, 900) : ''}`); } };

(async () => {
  require('fs').mkdirSync('/tmp/rj-cdp', { recursive: true });
  const prof = `/tmp/rj-cdp/prof-t270-${Date.now()}`;
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1400,2200', 'about:blank'], { stdio: 'ignore' });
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
    };
    const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    const ev = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error('页面脚本异常: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
      return r.result.result.value;
    };
    const waitFor = async (expression, label, timeoutMs = 150000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) { if (await ev(expression)) return true; await sleep(300); }
      throw new Error('等待超时: ' + label);
    };
    await send('Page.enable'); await send('Runtime.enable');
    const url = `${BASE}/experiment/${EXP}/signals?token=${TOK}`;
    await send('Page.navigate', { url });
    const READY = `!!(window.experimentSignals && window.experimentSignals._experimentData && Array.isArray(window.experimentSignals.signals)
      && window.experimentSignals.experimentConfig && window.experimentSignals.experimentConfig.strategiesConfig
      && Array.isArray(window.experimentSignals.experimentConfig.strategiesConfig.sellStrategies)
      && window.experimentSignals._sellPointTypeRegistry)`;
    await waitFor(READY, '页面数据 / 策略包腿物化 / 卖出类型注册表就绪');
    await sleep(3000);
    const info = await ev(`(() => {
      const s = window.experimentSignals;
      const script = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('experiment_signals.js')) || '';
      const box = document.getElementById('signals-container');
      const cards = [...(box ? box.querySelectorAll('*') : [])].filter((e) => e.children.length === 0 && /^(SELL|BUY)$/.test((e.textContent || '').trim()));
      return {
        script: script.replace(location.origin, ''),
        text: box ? (box.innerText || '') : '',
        sigs: (s.signals || []).filter((x) => String(x.token_address || '').toLowerCase() === ${JSON.stringify(TOK)}).map((x) => {
          const m = x.metadata || {}; const d = m.sellDebounce || {}; const r = ((m.sellGateLayer || {}).rows || []).find((q) => q.id === 'strong_downtrend_hold') || null;
          return { action: x.action, at: String(x.created_at || x.signal_timestamp || '').slice(11, 23), leg: m.strategyName || null, status: m.execution_status || null,
            pp: m.profitPercent, debounce: d.mode === 'window' ? ('窗 ' + d.waitMs + 'ms·' + d.ticks + 'tick' + (d.forced ? '·强制' : '')) : (d.mode || null),
            spt: (m.sellPointType || {}).type || null, gate: r ? (r.blocked ? '🚫 ' : (r.hit ? '命中·未激活 ' : '')) + (r.value || '') : null };
        }),
      };
    })()`);
    console.log(`页面 ${url.replace(BASE, '')}`);
    console.log(`  脚本 ${info.script}`);
    console.log(`  该票信号 ${info.sigs.length} 条：`);
    for (const x of info.sigs) console.log(`    ${x.at} ${x.action} ${x.leg || ''} ${x.status || ''}${x.pp != null ? ' 浮盈 ' + Number(x.pp).toFixed(2) + '%' : ''}${x.debounce ? '｜去抖 ' + x.debounce : ''}${x.spt ? '｜' + x.spt : ''}${x.gate ? '｜第六门 ' + x.gate : ''}`);
    const t = info.text;
    const mVer = /experiment_signals\.js\?v=(\d+)/.exec(info.script);
    check('R1 页面加载的是带版本号的 signals 脚本（≥ v439：T270 标签版本）', !!mVer && Number(mVer[1]) >= 439, info.script);
    const sells = info.sigs.filter((x) => x.action === 'sell');
    if (MODE === 'none') {
      check('R2 该票没有卖信号卡（没卖）', sells.length === 0 && !/执行 · 已卖出|🚫 拦/.test(t), `sells=${sells.length}`);
    } else if (MODE === 'executed') {
      // 缺省 / 未开买入臂时，同一票可以有被第六门**强度线**拦的卡（注册表既有行为）——这里只要求：有成交卖信号、
      // 没有任何一张卡是被「最近一笔是买入」拦的（买入臂未启用 / 陈旧快照盲卖的表现）
      check('R2 该票卖信号=已卖出，且没有被「最近一笔是买入」拦的卡（事故现场缺省表现 / 陈旧快照盲卖）', sells.length > 0 && sells.some((x) => x.status === 'executed')
        && !sells.some((x) => x.status === 'blocked' && /最近一笔=买入/.test(x.gate || '')) && t.includes('④ 执行 · 已卖出'),
        t.slice(0, 600).replace(/\s+/g, ' ').slice(0, 300));
      check('R3 缺省 / 陈旧快照：⓪ 类型卡无「最近一笔是买入」标签或第六门行写「最近一笔=卖出」', !t.includes('最近一笔是买入同样过滤') || /最近一笔\s*卖出/.test(t), '');
    } else {
      const blk = sells.filter((x) => x.status === 'blocked' && /最近一笔=买入/.test(x.gate || ''));
      check('R2 ★ 该票有一张被第六门拦的下跌止损卖信号卡（证据 tick 是买入）：流水线「🚫 拦 strong_downtrend_hold」', blk.length >= 1 && t.includes('🚫 拦 strong_downtrend_hold'), sells.map((x) => x.status + '|' + x.gate).join(' ; ').slice(0, 600));
      check('R3 ★ 第六门行值列「最近一笔」chip=买入', /最近一笔\s*买入/.test(t), '');
      check('R4 ★ ⓪ 类型卡标签「下跌止损过滤（未设强度线）；短线在涨/主动买占优同样过滤；最近一笔是买入同样过滤」（低 / 地板市值只开过滤臂）'
        + ' 或「下跌强度线：…；最近一笔是买入同样过滤」（设了强度线的档）',
        t.includes('下跌止损过滤（未设强度线）；短线在涨/主动买占优同样过滤；最近一笔是买入同样过滤') || /下跌强度线：[^；]*；(?:短线在涨\/主动买占优同样过滤；)?最近一笔是买入同样过滤/.test(t), t.slice(0, 600));
      check('R5 线列写过滤臂说明（「…最近一笔是买入时同样过滤」或「…；最近一笔是买入时过滤」）', /最近一笔是买入时(?:同样)?过滤/.test(t), '');
    }
    check('R6 页面脚本零异常', pageErrors.length === 0, pageErrors.join(' | '));
  } finally {
    try { chrome.kill('SIGKILL'); } catch (e) { /* 已退出 */ }
  }
  console.log(`\n${fail === 0 ? '✅' : '❌'} T270 真实 DOM 核对：${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(2); });
