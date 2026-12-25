/**
 * 信号页「腿 id → 条件串」——真实 DOM 核对（零依赖：本机 Chrome headless + CDP over WebSocket）。
 * 2026-11-29 用户案源：实验页显示「策略: 下跌趋势确认-趋势丧失全清(steady) (sell_3_1)」但因子表达式是
 * 断流腿的 `idleSecSinceLastSubstantialTick >= 90 AND currentVsLaunchPct <= 10`。
 * 前置：本地 web 实例已在跑（严禁在远程服务器起 web）。只读 GET，零落库。
 * 用法：node scripts/tmp-signals-leg-lookup-realdom.cjs [baseUrl=http://localhost:3010] <expId> <tokenAddress>
 * 核对：R1 页面实际加载的脚本版本 / R2 物化腿 id=位置 id / R3 实例查询命中本腿 / R4 该票每条带腿信号
 *       的卡片「卖出条件配置」与该腿条件一致（逐条对账，不写死）/ R5 卡上无「不展示条件」提示（无漂移时）。
 */
'use strict';
const { spawn } = require('child_process');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9700 + Math.floor(Math.random() * 200);
const BASE = process.argv[2] || 'http://localhost:3010';
const EXP = process.argv[3];
const TOK = (process.argv[4] || '').toLowerCase();
if (!EXP || !TOK) { console.error('用法: node scripts/tmp-signals-leg-lookup-realdom.cjs [baseUrl] <expId> <tokenAddress>'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0; let fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? '\n    ' + detail : ''}`); } };

(async () => {
  require('fs').mkdirSync('/tmp/rj-cdp', { recursive: true });
  // M6 Gate 6：可复用已缓存 CDN 的 Chrome profile 并禁止解析非 loopback 主机（零外网跑真实 DOM）
  const prof = process.env.CHROME_PROFILE_DIR || `/tmp/rj-cdp/prof-leg-${Date.now()}`;
  const args = ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1440,1000'];
  if (process.env.NO_EXTERNAL_NET === '1') args.push('--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1', '--disable-background-networking');
  args.push('about:blank');
  const chrome = spawn(CHROME, args, { stdio: 'ignore', detached: process.platform !== 'win32' });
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
    const url = `${BASE}/experiment/${EXP}/signals#token=${TOK}`;
    await send('Page.navigate', { url });
    const READY = `!!(window.experimentSignals && window.experimentSignals._experimentData && Array.isArray(window.experimentSignals.signals)
      && window.experimentSignals.experimentConfig && window.experimentSignals.experimentConfig.strategiesConfig
      && Array.isArray(window.experimentSignals.experimentConfig.strategiesConfig.sellStrategies))`;
    await waitFor(READY, '页面数据与策略包腿物化就绪');
    await sleep(2500);
    const info = await ev(`(() => {
      const s = window.experimentSignals;
      const cfg = s.experimentConfig || {};
      const sc = cfg.strategiesConfig || {};
      const script = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('experiment_signals.js')) || '';
      return {
        script: script.replace(location.origin, ''),
        pack: { id: cfg.strategyId || null, resolved: (cfg.strategyResolved || {}).version || null, note: s._packVersionNote || '', materialized: s._packLegsMaterialized },
        sellIds: (sc.sellStrategies || []).map((l) => l.id),
        buyIds: (sc.buyStrategies || []).map((l) => l.id),
        signals: (s.signals || []).filter((x) => String(x.token_address || '').toLowerCase() === ${JSON.stringify(TOK)}).map((x) => ({
          id: (x.metadata || {}).strategyId || null, name: (x.metadata || {}).strategyName || x.strategy_name || null,
          action: x.action, executed: x.executed === true || x.executed === 'true', status: (x.metadata || {}).execution_status || x.execution_status || null,
          at: String(x.created_at || x.signal_timestamp || '').slice(11, 19),
        })),
      };
    })()`);
    console.log(`页面 ${url.replace(BASE, '')}`);
    console.log(`  脚本 ${info.script} | 包 ${String(info.pack.id).slice(0, 8)}…（启动解析 v${info.pack.resolved}）| 漂移注记「${info.pack.note}」| 物化=${info.pack.materialized}`);
    console.log(`  该票信号 ${info.signals.length} 条：` + info.signals.map((x) => `${x.at} ${x.action}${x.id ? '(' + x.id + ')' : ''}${x.executed ? '' : '[' + x.status + ']'}`).join('  '));

    check('R1 页面加载的脚本带版本号', /\?v=\d+/.test(info.script), info.script);
    const posRe = /^(buy|sell)_\d+_\d+$/;
    check('R2 物化腿 id 全部是引擎位置 id（buy/sell_<序号>_<优先级>）', info.sellIds.length > 0 && info.buyIds.length > 0
      && info.sellIds.every((id, i) => posRe.test(id) && id.startsWith('sell_' + i + '_')) && info.buyIds.every((id, i) => posRe.test(id) && id.startsWith('buy_' + i + '_')),
      JSON.stringify(info.sellIds.slice(0, 6)));

    // 逐条对账：该票每条带腿 id 的卖/买信号，卡上「条件配置」必须等于物化腿的条件
    const rows = await ev(`(() => {
      const s = window.experimentSignals;
      const sc = s.experimentConfig.strategiesConfig;
      const posRe = /^(buy|sell)_\\d+_\\d+$/;
      const out = [];
      for (const x of (s.signals || [])) {
        if (String(x.token_address || '').toLowerCase() !== ${JSON.stringify(TOK)}) continue;
        const id = (x.metadata || {}).strategyId || null;
        if (!id || !posRe.test(id)) continue;
        const action = id.startsWith('sell_') ? 'sell' : 'buy';
        const heads = [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim() === '(' + id + ')');
        for (const h of heads) {
          let c = h; let depth = 0;
          while (c.parentElement && depth < 14 && !/条件配置|不展示条件/.test(c.innerText || '')) { c = c.parentElement; depth++; }
          const t = c.innerText || '';
          const at = t.indexOf('(' + id + ')');
          const label = action === 'sell' ? '卖出条件配置' : '买入条件配置';
          // 标签须紧跟在本卡头部之后（同卡内）；隔着别的卡才出现的标签不算本卡的
          const li0 = t.indexOf(label, at);
          const li = li0 >= 0 && li0 - at < 1500 ? li0 : -1;
          const ni0 = t.indexOf('不展示条件', at);
          const ni = ni0 >= 0 && ni0 - at < 1500 ? ni0 : -1;
          out.push({ id, action, labelAt: li >= 0, missAt: ni >= 0, condText: li >= 0 ? t.slice(li, li + 6000) : '', missText: ni >= 0 ? t.slice(Math.max(at, ni - 60), ni + 90) : '' });        }
      }
      return out;
    })()`);
    const legsById = Object.fromEntries([...(await ev('window.experimentSignals.experimentConfig.strategiesConfig.sellStrategies.map((l) => [l.id, l.condition])')),
      ...(await ev('window.experimentSignals.experimentConfig.strategiesConfig.buyStrategies.map((l) => [l.id, l.condition])'))]);
    const unescape = (t) => t.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
    let checked = 0;
    const norm = (t) => unescape(t).replace(/\s+/g, ' ');
    for (const r of rows) {
      const leg = legsById[r.id];
      const hit = leg && norm(r.condText).includes(norm(leg));
      check(`R4 ${r.id} 卡上条件 === 本腿条件`, !!hit, hit ? '' : `本腿「${leg}」\n    卡上「${norm(r.condText).slice(0, 300)}」`);
      checked++;
    }
    check(`R4 汇总：该票带腿信号 ${checked} 条全部与物化腿条件一致`, checked > 0 && rows.every((r) => legsById[r.id] && norm(r.condText).includes(norm(legsById[r.id]))),
      JSON.stringify(rows.map((r) => r.id)));
    const missRows = rows.filter((r) => r.missAt);
    check('R5 卡上无「不展示条件」提示（本实验包未改版）', missRows.length === 0, missRows.map((r) => r.id + ': ' + r.missText).join(' | '));
    // 事故串：任何一张卡的「条件配置」代码块都不该是别的腿的条件——逐条已对账，这里再看首腿条件是否出现在 sell_3_1 卡的条件位
    const tl = rows.find((r) => r.id === 'sell_3_1');
    if (tl) check('R6 sell_3_1 卡的条件位不含断流腿条件（事故串）', !unescape(tl.condText).includes('idleSecSinceLastSubstantialTick >= 90 AND currentVsLaunchPct <= 10'), unescape(tl.condText).slice(0, 200));
    check('R7 全程无页面异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  } catch (e) {
    fail++; console.log('  ✗ 执行失败: ' + (e && e.stack || e));
  } finally {
    try {
      if (process.platform !== 'win32') process.kill(-chrome.pid, 'SIGKILL'); else chrome.kill('SIGKILL');
    } catch (e) { try { chrome.kill('SIGKILL'); } catch (e2) { /* ignore */ } }
  }
  console.log(`\n真实 DOM 核对：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
