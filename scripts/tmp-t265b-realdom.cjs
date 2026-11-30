/**
 * T265 续二 真实 DOM 核对（零依赖：本机 Chrome headless + CDP over WebSocket；只读 GET——策略库页只点「编辑」不保存）。
 * 前置：本地 web 实例在跑（3010）且已是 dd7b71ba 之后的代码；主包已部署 v79（或核对对拍包 t265b-ab-v79）。
 * 核对点：信号页（按票：三层流水线 / 类型卡门 chips / 门卡行数随信号留痕版本〔SG3 七行 / SG4 八行〕/ 去抖行按类型覆盖）· 实验详情页卖腿一览十腿与逐类型覆盖行 ·
 *        策略库页（列表行「＋按类型」/ 卡片汇总 / 编辑器 byType JSON 框保真）· 创建页包信息卡。
 * 用法：node scripts/tmp-t265b-realdom.cjs <实验id> [票地址,票地址…]      截图落 /tmp/rj-sell-debounce/shots-t265b
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9700 + Math.floor(Math.random() * 200);
const BASE = 'http://localhost:3010';
const EXP = process.argv[2];
const TOKS = (process.argv[3] || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const SHOTS = '/tmp/rj-sell-debounce/shots-t265b';
if (!EXP) { console.error('用法: node scripts/tmp-t265b-realdom.cjs <实验id> [票地址,票地址…]'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0; let fail = 0;
const check = (name, ok, detail) => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? '\n    ' + String(detail).slice(0, 900) : ''}`); } };

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const prof = `/tmp/rj-sell-debounce/prof-${Date.now()}`;
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1500,1100', 'about:blank']);
  try {
    let target;
    for (let i = 0; i < 60 && !target; i++) {
      try { const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); target = list.find((t) => t.type === 'page'); } catch (e) { /* */ }
      if (!target) await sleep(250);
    }
    if (!target) throw new Error('Chrome 调试口未就绪');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0; const pending = new Map(); const pageErrors = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    };
    const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    const ev = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error('页面脚本异常: ' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
      return r.result.result.value;
    };
    const waitFor = async (expression, label, timeoutMs = 60000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) { if (await ev(expression)) return true; await sleep(300); }
      throw new Error('等待超时: ' + label);
    };
    const shot = async (name, clipExpr) => {
      let clip;
      if (clipExpr) {
        await ev(`(() => { const el = ${clipExpr}; if (el) el.scrollIntoView({ block: 'start' }); return !!el; })()`);
        await sleep(350);
        clip = await ev(`(() => { const el = ${clipExpr}; if (!el) return null; const r = el.getBoundingClientRect(); const x = Math.max(0, r.left - 8); const y = Math.max(0, r.top - 8); return { x: x + scrollX, y: y + scrollY, width: Math.min(r.width + 16, innerWidth - x), height: Math.min(r.height + 16, 2200), scale: 1 }; })()`);
      }
      const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
      fs.writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.result.data, 'base64'));
      return `${SHOTS}/${name}.png`;
    };
    // ── A. 信号页（逐票；每票一页）──
    console.log('A. 信号页（真实 DOM）');
    const READY = `!!(window.experimentSignals && window.experimentSignals.experimentConfig && window.experimentSignals.experimentConfig.strategiesConfig && Array.isArray(window.experimentSignals.experimentConfig.strategiesConfig.sellStrategies) && window.experimentSignals.experimentConfig.strategiesConfig.sellStrategies.length > 0 && window.experimentSignals._sellPointTypeRegistry && window.experimentSignals._sellPointTypeRegistry.gates.length === 9 && Array.isArray(window.experimentSignals.signals) && window.experimentSignals.signals.length > 0 && [...document.querySelectorAll('div.bg-blue-100')].some((d) => d.innerText.includes('📤 卖出策略检查') && d.offsetParent !== null))`;
    // 信号列表分页/异步渲染：条数连续三次轮询不变才算装载完（首屏只到部分信号时 DOM 还会继续长）
    const settle = async () => {
      let last = -1; let same = 0;
      for (let i = 0; i < 60 && same < 3; i++) { const n = await ev('(window.experimentSignals.signals || []).length + ":" + document.querySelectorAll("div.bg-blue-100").length'); if (n === last) same++; else { same = 0; last = n; } await sleep(700); }
      await sleep(1200);
    };
    const EXTRACT = `(() => {
      const s = window.experimentSignals;
      const norm = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
      const legs = s.experimentConfig.strategiesConfig.sellStrategies;
      const cards = [...document.querySelectorAll('div.bg-blue-100')].filter((d) => d.innerText.includes('📤 卖出策略检查') && d.offsetParent !== null);
      const rows = cards.map((c) => {
        const txt = c.innerText;
        const chainM = /③ 卖出过滤门 · ([^\\n]+)/.exec(txt);
        const typeM = /② 判断层 · ([^\\n]+)/.exec(txt);
        const head = [...c.querySelectorAll('span.font-semibold.text-blue-900')].find((el) => el.textContent.trim() === '⏱ 去抖');
        const dbRow = head ? norm(head.parentElement.innerText) : '';
        const gate = c.innerText.includes('🛡 卖出过滤门');
        const gateRows = gate ? [...c.querySelectorAll('table tbody tr')].map((tr) => { const tds = [...tr.querySelectorAll('td')]; return { gate: norm(tds[0] && tds[0].innerText), state: norm(tds[tds.length - 1] && tds[tds.length - 1].innerText) }; }) : [];
        const badge = norm((c.querySelector('.rounded-full') || {}).innerText);
        return { chain: norm(chainM && chainM[1]), type: norm(typeM && typeM[1]), dbRow, gate, gateRows, badge,
          dbChips: head ? [...head.parentElement.querySelectorAll('span')].map((x) => norm(x.innerText)).filter(Boolean) : [] };
      });
      const body = document.body.innerText;
      return { script: (performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('experiment_signals.js')) || '').replace(location.origin, ''),
        mod: (performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('sell_debounce.js')) || '').replace(location.origin, ''),
        modLoaded: typeof window.SellDebounce === 'object', legIds: legs.map((l) => l.id), sellCards: cards.length, rows,
        dbHeads: [...document.querySelectorAll('span.font-semibold.text-blue-900')].filter((el) => el.textContent.trim() === '⏱ 去抖').length,
        drift: (body.match(/策略包已改版/g) || []).length, note: s._packVersionNote || '', resolvedV: (s.experimentConfig.strategyResolved || {}).version,
        policy: JSON.stringify(((s.experimentConfig || {}).sellPointTypes || {}).policy || null), signalsN: (s.signals || []).length,
        sgv: (((s.signals || []).map((x) => (x || {}).metadata || {}).find((m) => m.sellGateLayer && m.sellGateLayer.v) || {}).sellGateLayer || {}).v || '' };
    })()`;
    let A = { sellCards: 0, bad: [], gateBad: [], byTypeBad: [], actBad: [] };
    let legsOk = null; let first = true;
    for (const tok of (TOKS.length ? TOKS : [''])) {
      await send('Page.navigate', { url: `${BASE}/experiment/${EXP}/signals${tok ? '?token=' + tok : ''}` }); // ?token=（整页加载）；只改 #hash 不触发重载
      await waitFor(READY, '信号页加载', 90000);
      await settle();
      const info = await ev(EXTRACT);
      if (first) {
        first = false;
        console.log(`  脚本 ${info.script} | 模块 ${info.mod} | SellDebounce=${info.modLoaded} | 包启动版 v${info.resolvedV} | 漂移注记「${info.note}」| 实验级 policy ${info.policy} | 信号 ${info.signalsN} 条 | 腿 id ${info.legIds.join(' ')}`);
        legsOk = JSON.stringify(info.legIds) === JSON.stringify(['sell_0_0', 'sell_1_1', 'sell_2_1', 'sell_3_1', 'sell_4_2', 'sell_5_3', 'sell_6_5', 'sell_7_7', 'sell_8_8', 'sell_9_1']);
        check('A1 ★ 包腿物化 = 10 条卖腿，位置 id sell_0_0…sell_8_8 + sell_9_1（F 追加末位，前 9 腿位置 id 与 v78 相同）', legsOk, info.legIds);
        check('A2 页面脚本 experiment_signals.js?v= 与口径模块 sell_debounce.js?v=2 已加载', /experiment_signals\.js\?v=\d+/.test(info.script) && /sell_debounce\.js\?v=2/.test(info.mod) && info.modLoaded, { script: info.script, mod: info.mod });
      }
      A.sellCards += info.sellCards;
      if (info.sellCards !== info.dbHeads) A.bad.push({ tok, sellCards: info.sellCards, dbHeads: info.dbHeads });
      console.log(`  票 ${tok || '(全部)'}：卖信号卡 ${info.sellCards} 张`);
      for (const r of info.rows) {
        console.log(`    ${r.badge} ｜ ${r.chain} ｜ ${r.type}`);
        console.log(`      去抖：${r.dbChips.join(' ｜ ')}`);
        const odd = r.gateRows.filter((g) => g.state !== '✓ 通过');
        if (odd.length) console.log(`      门：${odd.map((g) => `${g.gate}=${g.state}`).join(' ｜ ')}`);
        // 门卡行数随信号留痕版本：SG3 七行 / SG4 八行（T265 续三）/ SG5 九行（T268 第九门）
        const ROWS_BY_SGV = { SG3: 7, SG4: 8, SG5: 9 };
        if (r.gate && r.gateRows.length !== ROWS_BY_SGV[info.sgv]) A.gateBad.push({ tok, n: r.gateRows.length, sgv: info.sgv });
        const act = /放行（激活 (\d+) 门）/.exec(r.chain);
        const gateOn = /"stallQuietHold":\{/.test(info.policy); // 第七门缺省关闭：实验级 policy 写了参数对象才算开
        // T265 续三：第八门「活跃度尚在不小亏离场」**缺省关闭**——注册表缺省下各档门数不变；实验显式启用才多出门数，
        // 按实验实际配置用环境变量 ACT8 指定：mid=只开中等市值（对拍臂 coll-actmid）/ all=全类型（coll-actall）/ 缺省 off
        const ACT8 = { off: {}, mid: { '中等市值': 1 }, all: { '地板市值': 1, '低市值': 1, '中等市值': 1, '高市值': 1, '超高市值': 1 } }[process.env.ACT8 || 'off'] || {};
        // T268：弱庄时间腿的卖信号多一个激活的第九门（环境变量 WZ9=1 指定本实验查看的是弱庄腿信号）
        const WZ9 = process.env.WZ9 === '1' ? 1 : 0;
        const okN = {};
        for (const k of ['地板市值', '低市值', '中等市值', '高市值', '超高市值']) {
          okN[k] = (gateOn ? { '地板市值': 3, '低市值': 3, '中等市值': 5, '高市值': 7, '超高市值': 7 } : { '地板市值': 2, '低市值': 2, '中等市值': 4, '高市值': 6, '超高市值': 6 })[k] + (ACT8[k] || 0) + WZ9;
        }
        const tier = /^(超高|高|中等|低|地板)市值/.exec(r.type);
        if (act && (!tier || Number(act[1]) !== okN[tier[1] + '市值'])) A.actBad.push({ tok, chain: r.chain, type: r.type });
        const spt = /② 判断层 · (超高|高|中等|低|地板)市值/.exec(r.type);
        const hasByTypeLeg = /冻结 \d+ms · ≥\d+ tick · 上限 [\dms]+（(超高|高|中等|低|地板)市值覆盖；基础/.test(r.dbRow);
        const expectCov = spt && ['中等', '低', '地板'].includes(spt[1]) && /冻结 2500ms|（中等市值覆盖|（低市值覆盖|（地板市值覆盖/.test(r.dbRow);
        if (spt && expectCov && !hasByTypeLeg && !/覆盖；基础/.test(r.dbRow) === false) { /* 有覆盖且已展示 */ }
        if (spt && ['中等', '低', '地板'].includes(spt[1]) && /腿配置|冻结/.test(r.dbRow) && !hasByTypeLeg && /冻结 2500ms · ≥3 tick · 上限 60s(?!（)/.test(r.dbRow.replace(/基础 冻结 2500ms · ≥3 tick · 上限 60s/g, ''))) {
          A.byTypeBad.push({ tok, type: spt[1], dbRow: r.dbRow });
        }
      }
      if (tok === TOKS[0]) { const p = await shot('A-signals-first', "[...document.querySelectorAll('div.bg-blue-100')].find((d) => d.innerText.includes('📤 卖出策略检查') && d.offsetParent !== null) || null"); console.log('  截图 ' + p); }
    }
    check('A3 卖信号卡数 === 去抖行数（每张策略卖信号卡恒出一行；硬出口卡除外——本实验策略卖腿为主）', A.sellCards > 0 && A.bad.length === 0, A.bad);
    check('A4 ★ 门卡行数与信号留痕版本一致（SG3 七行 / SG4 八行 / SG5 九行=T268 起加弱庄形态变热保持）', A.gateBad.length === 0, A.gateBad);
    check('A5 流水线「放行（激活 N 门）」的门数与类型、实验级 policy 一致（第七门开：低·地板 3 / 中等 5 / 高·超高 7；关：2 / 4 / 6；第八门显式启用时按 ACT8 加）', A.actBad.length === 0, JSON.stringify(A.actBad));
    check('A6 ★ 中等 / 低 / 地板市值的下跌止损 A·B 卖信号：去抖行展示「（某市值覆盖；基础 2500ms…）」或留痕类型标记', A.byTypeBad.length === 0, A.byTypeBad.slice(0, 4));

    // ── B. 实验详情页 ──
    console.log('B. 实验详情页（真实 DOM）');
    await send('Page.navigate', { url: `${BASE}/experiment/${EXP}` });
    await waitFor(`!!document.querySelector('#pack-def-box table tbody tr')`, '卖腿一览表');
    await sleep(800);
    const infoB = await ev(`(() => {
      const box = document.getElementById('pack-def-box');
      const norm = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
      const summary = [...box.querySelectorAll('div')].map((d) => norm(d.textContent)).filter((t) => t.startsWith('卖腿去抖（策略的一部分）'))[0] || '';
      const warn = [...box.querySelectorAll('div')].map((d) => norm(d.textContent)).filter((t) => t.includes('条卖腿未按新口径'))[0] || '';
      const rows = [...box.querySelectorAll('tbody tr')].map((tr) => { const tds = [...tr.querySelectorAll('td')]; return { name: norm(tds[1] && tds[1].innerText), pri: norm(tds[2] && tds[2].innerText), cards: norm(tds[3] && tds[3].innerText), max: norm(tds[4] && tds[4].innerText), cd: norm(tds[5] && tds[5].innerText), db: norm(tds[6] && tds[6].innerText), cond: norm(tds[7] && tds[7].innerText), bt: [...tds[6].querySelectorAll('div')].map((d) => norm(d.innerText)) }; });
      const pick = (id) => rows.find((r) => r.name.includes(id)) || null;
      return { summary, warn, rowsN: rows.length, a: pick('downtrendStopA'), b: pick('downtrendStopB'), f: pick('downtrendStopF'), stall: pick('stallStop'), pack: norm(box.innerText).slice(0, 160) };
    })()`);
    console.log('  ' + infoB.pack);
    console.log('  汇总: ' + infoB.summary);
    for (const r of [infoB.stall, infoB.a, infoB.b, infoB.f]) if (r) console.log(`    ${r.name.slice(0, 30)} | P${r.pri} | ${r.cards} | ${r.max} | ${r.cd} | ${r.db} | ${r.bt.filter((x) => x.startsWith('↳')).join(' ; ')}`);
    check('B1 ★ 卖腿一览 10 行；汇总行=立即卖 ×2 ｜ 确认窗 ×8 ｜ 按类型覆盖（中等市值 ×2 / 低市值·地板市值 ×2）', infoB.rowsN === 10 && infoB.summary.includes('立即卖 ×2') && infoB.summary.includes('确认窗 ×8') && infoB.summary.includes('按类型覆盖 冻结 8000ms · ≥5 tick · 上限 60s（中等市值）×2') && infoB.summary.includes('冻结 1000ms · ≥1 tick · 上限 3000ms（低市值·地板市值）×2'), { rowsN: infoB.rowsN, summary: infoB.summary });
    check('B2 ★ 下跌止损A 行：基础 2500ms·≥3tick·60s + 逐类型覆盖三行（低市值 / 中等市值 / 地板市值）', !!infoB.a && infoB.a.db.startsWith('⏱ 冻结 2500ms · ≥3 tick · 上限 60s') && infoB.a.bt.filter((x) => x.startsWith('↳')).length === 3
      && infoB.a.bt.includes('↳ 中等市值：冻结 8000ms · ≥5 tick · 上限 60s') && infoB.a.bt.includes('↳ 低市值：冻结 1000ms · ≥1 tick · 上限 3000ms') && infoB.a.bt.includes('↳ 地板市值：冻结 1000ms · ≥1 tick · 上限 3000ms'), infoB.a);
    check('B3 下跌止损B 行：同 A（byType 同表）', !!infoB.b && infoB.b.bt.filter((x) => x.startsWith('↳')).length === 3, infoB.b && infoB.b.bt);
    check('B4 ★ 下跌止损F 行：P1 · all · 不限 · 冷却 10s · 冻结 1000ms · ≥1 tick · 上限 3000ms · 无覆盖行 · 条件 fallLegSec >= 5 AND fallLegDepthPct >= 15（与 A 同深度只缩腿龄）', !!infoB.f && infoB.f.pri === '1' && infoB.f.cards === 'all' && infoB.f.max === '不限' && infoB.f.cd === '10s' && infoB.f.db === '⏱ 冻结 1000ms · ≥1 tick · 上限 3000ms' && infoB.f.bt.filter((x) => x.startsWith('↳')).length === 0 && infoB.f.cond === 'fallLegSec >= 5 AND fallLegDepthPct >= 15', infoB.f);
    check('B5 合规包无「未按新口径」警示', infoB.warn === '', infoB.warn);
    const p2 = await shot('B-detail-table', "document.querySelector('#pack-def-box')");
    console.log('  截图 ' + p2);

    // ── C. 策略库页 ──
    console.log('C. 策略库页（真实 DOM；只点「编辑」不保存）');
    await send('Page.navigate', { url: `${BASE}/strategy-library` });
    await waitFor(`document.querySelectorAll('#lib-list > div').length > 0`, '策略包列表');
    await sleep(800);
    const MAINF = `[...document.querySelectorAll('#lib-list > div')].find((c) => c.querySelector('span.font-semibold') && c.querySelector('span.font-semibold').textContent.trim() === 'trading-standard-v1')`;
    const infoC = await ev(`(() => {
      const norm = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
      const main = ${MAINF};
      if (!main) return { found: false };
      const summary = [...main.querySelectorAll('div')].map((d) => norm(d.innerText)).filter((t) => t.startsWith('⏱ 卖腿去抖'))[0] || '';
      const verM = ((main.innerText.match(/卖\\d+\\s+v(\\d+)/) || [])[1] || '');
      const det = main.querySelector('details'); det.open = true;
      const lines = [...det.querySelectorAll('div.text-red-800')].map((d) => norm(d.textContent));
      return { found: true, summary, ver: verM ? 'v' + verM : '', lines, modLoaded: typeof window.SellDebounce === 'object' };
    })()`);
    console.log('  主包卡片版本: ' + infoC.ver + ' | 汇总: ' + infoC.summary);
    for (const l of (infoC.lines || []).filter((x) => /下跌止损|断流止损/.test(x))) console.log('    例: ' + l);
    check('C1 ★ 主包卡片=库 v80、汇总行=立即卖 ×2 ｜ 确认窗 ×8（…｜冻结 1000ms · ≥1 tick ×1）｜ 按类型覆盖（中等市值 ×2 / 低市值·地板市值 ×2）', infoC.found && infoC.ver === 'v80'
      && infoC.summary.includes('立即卖 ×2') && infoC.summary.includes('确认窗 ×8') && infoC.summary.includes('冻结 1000ms · ≥1 tick ×1')
      && infoC.summary.includes('按类型覆盖 冻结 8000ms · ≥5 tick · 上限 60s（中等市值）×2 ｜ 冻结 1000ms · ≥1 tick · 上限 3000ms（低市值·地板市值）×2'), infoC);
    const sellLines = (infoC.lines || []).filter((x) => x.includes('⏱'));
    console.log(`  逐腿行（带 ⏱）${sellLines.length} 条｜含「＋按类型 ×3」${sellLines.filter((x) => x.includes('＋按类型 ×3')).length} 条（列表行按条件文本识别 A/B）`);
    check('C2 ★ 逐腿行：卖 10 行全带去抖短文案；下跌止损A/B 带「＋按类型 ×3」、其余腿不带', sellLines.length === 10 && sellLines.filter((x) => x.includes('＋按类型 ×3')).length === 2
      && sellLines.filter((x) => /fallLegSec >= 15 AND fallLegDepthPct >= 15|fallLegSec >= 0 AND fallLegDepthPct >= 25/.test(x)).length === 2
      && sellLines.filter((x) => /fallLegSec >= 15 AND fallLegDepthPct >= 15|fallLegSec >= 0 AND fallLegDepthPct >= 25/.test(x)).every((x) => x.includes('＋按类型 ×3'))
      && sellLines.filter((x) => !/fallLegSec >= 15 AND fallLegDepthPct >= 15|fallLegSec >= 0 AND fallLegDepthPct >= 25/.test(x)).every((x) => !x.includes('按类型'))
      && sellLines.some((x) => /fallLegSec >= 5 AND fallLegDepthPct >= 15/.test(x) && !x.includes('按类型')), sellLines.map((x) => x.slice(0, 70)));
    await ev(`(() => { const main = ${MAINF}; [...main.querySelectorAll('button')].find((b) => /编辑/.test(b.textContent)).click(); return true; })()`);
    await waitFor(`!document.getElementById('lib-form-card').classList.contains('hidden') && document.querySelectorAll('#lib-sell-legs > div').length > 0`, '编辑表单卖腿');
    await sleep(800);
    const infoC3 = await ev(`(() => {
      const norm = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
      const rows = [...document.querySelectorAll('#lib-sell-legs > div')];
      const st = rows.map((r) => { const s = r.querySelector('[data-sd-status]'); return s ? norm(s.innerText) : '(无去抖段)'; });
      const modes = rows.map((r) => { const c = r.querySelector('input[data-k="sdMode"]:checked'); return c ? c.value : ''; });
      const bt = rows.map((r) => { const i = r.querySelector('[data-k="sdByTypeJson"]'); return i ? i.value : null; });
      const cond = rows.map((r) => (r.querySelector('[data-k="condition"]') || {}).value || '');
      return { sellRows: rows.length, okN: st.filter((t) => t.startsWith('✓')).length, badN: st.filter((t) => t.startsWith('⚠')).length, modes, bt, cond, st,
        inputsN: rows.map((r) => r.querySelectorAll('[data-sd-inputs]').length),
        fillBtn: !!document.getElementById('btn-fill-sell-debounce'),
        buyRowsWithSeg: [...document.querySelectorAll('#lib-buy-legs > div')].filter((r) => r.querySelector('[data-sd-status]')).length };
    })()`);
    console.log(`  编辑表单：卖腿 ${infoC3.sellRows} 行 | 状态 ✓ ${infoC3.okN} / ⚠ ${infoC3.badN} | 模式 ${JSON.stringify(infoC3.modes)}`);
    for (let i = 0; i < infoC3.sellRows; i++) if (/downtrend|stallStop/.test(infoC3.cond[i]) || i === 9) console.log(`    行 ${i + 1}：${infoC3.cond[i].slice(0, 44)} ｜ byType=${infoC3.bt[i] === null ? '(无框)' : infoC3.bt[i] || '(空)'} ｜ 状态 ${infoC3.st[i].slice(0, 150)}`);
    check('C3 ★ 编辑器 10 条卖腿全部合规（旁路 2）；买腿无去抖段；每行确认窗三框 + byType 框两个 [data-sd-inputs]', infoC3.sellRows === 10 && infoC3.okN === 10 && infoC3.badN === 0 && infoC3.modes.filter((m) => m === 'bypass').length === 2 && infoC3.buyRowsWithSeg === 0 && infoC3.inputsN.every((n) => n === 2), { n: infoC3.sellRows, ok: infoC3.okN, bad: infoC3.badN, inputs: infoC3.inputsN });
    const BT_JSON = '{"low_cap":{"debounceMs":1000,"minTicks":1,"maxWaitMs":3000},"normal":{"debounceMs":1000,"minTicks":1,"maxWaitMs":3000},"mid_cap":{"debounceMs":8000,"minTicks":5,"maxWaitMs":60000}}';
    const aIdx = infoC3.cond.findIndex((c) => c === 'fallLegSec >= 15 AND fallLegDepthPct >= 15');
    const bIdx = infoC3.cond.findIndex((c) => c === 'fallLegSec >= 0 AND fallLegDepthPct >= 25');
    const fIdx = infoC3.cond.findIndex((c) => c === 'fallLegSec >= 5 AND fallLegDepthPct >= 15');
    const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object') ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
    const sameJson = (txt, exp) => { try { return JSON.stringify(sortKeys(JSON.parse(txt))) === JSON.stringify(sortKeys(exp)); } catch (e) { return false; } }; // 库是 jsonb：键序被重排，按解析后的内容比
    console.log(`  A 行 byType 框初值: ${infoC3.bt[aIdx]}`);
    check('C4 ★★ 编辑器保真：下跌止损A/B 行 byType JSON 框初值 = 包内 byType（保存时由该框重建——没有它，页面保存一次就把主包的覆盖静默丢掉）', aIdx >= 0 && bIdx >= 0 && sameJson(infoC3.bt[aIdx], JSON.parse(BT_JSON)) && sameJson(infoC3.bt[bIdx], JSON.parse(BT_JSON))
      && infoC3.st[aIdx].includes('↳ 按类型覆盖：中等市值 冻结 8000ms · ≥5 tick · 上限 60s；低市值·地板市值 冻结 1000ms · ≥1 tick · 上限 3000ms'), { a: infoC3.bt[aIdx], b: infoC3.bt[bIdx], st: infoC3.st[aIdx] });
    console.log(`  F 行下标 ${fIdx}｜条件[9]=${JSON.stringify(infoC3.cond[9])}｜byType=${JSON.stringify(infoC3.bt[9])}｜状态=${infoC3.st[9]}`);
    check('C5 下跌止损F 行：无覆盖（框空）、快窗 1000ms·≥1tick', fIdx >= 0 && infoC3.bt[fIdx] === '' && infoC3.st[fIdx].startsWith('✓ 冻结 1000ms · ≥1 tick · 上限 3000ms'), fIdx >= 0 ? { bt: infoC3.bt[fIdx], st: infoC3.st[fIdx] } : 'F 行未找到');
    const p3 = await shot('C-library-editor-A', `document.querySelectorAll('#lib-sell-legs > div')[${aIdx}]`);
    console.log('  截图 ' + p3);
    // 编辑器预检：往 byType 框里写非法 JSON → 状态行红字点名（不保存）
    const badStatus = await ev(`(() => { const row = document.querySelectorAll('#lib-sell-legs > div')[${aIdx}]; const i = row.querySelector('[data-k="sdByTypeJson"]'); i.value = '{"midcap":{"debounceMs":8000,"minTicks":5,"maxWaitMs":60000}}'; i.dispatchEvent(new Event('input', { bubbles: true })); const s = row.querySelector('[data-sd-status]'); return String(s.innerText).replace(/\\s+/g, ' ').trim(); })()`);
    check('C6 编辑器预检：byType 未知类型 → 状态行红字点名（与服务端同文案），不出绿勾', badStatus.startsWith('⚠') && badStatus.includes('未知卖出点位类型') && !badStatus.includes('✓'), badStatus);

    // ── D. 创建页 ──
    console.log('D. 创建页（真实 DOM）');
    await send('Page.navigate', { url: `${BASE}/create-experiment` });
    await waitFor(`!!document.getElementById('strategy-pack-select') && document.querySelectorAll('#strategy-pack-select option').length > 1`, '策略包下拉');
    const infoD = await ev(`(async () => {
      const norm = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
      const sel = document.getElementById('strategy-pack-select');
      const opt = [...sel.options].find((o) => o.textContent.includes('trading-standard-v1'));
      if (!opt) return { found: false };
      sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 40 && !(document.getElementById('strategy-pack-info') || {}).textContent?.includes('卖腿去抖'); i++) await new Promise((r) => setTimeout(r, 250));
      const info = document.getElementById('strategy-pack-info');
      const sum = [...info.querySelectorAll('div')].map((d) => norm(d.innerText)).filter((t) => t.startsWith('⏱ 卖腿去抖'))[0] || '';
      const det = info.querySelector('details'); det.open = true;
      const txt = norm(det.innerText);
      return { found: true, sum, txt: txt.slice(0, 900), n: (txt.match(/\\[\\d+\\]/g) || []).length, btLines: (txt.match(/↳ (中等|低|地板)市值：冻结 [^ ]+ · ≥\\d+ tick · 上限 [\\dms]+/g) || []) };
    })()`);
    console.log('  包信息卡汇总: ' + infoD.sum);
    console.log('  逐腿一览: ' + (infoD.txt || '').slice(0, 700));
    check('D1 ★ 创建页包信息卡：汇总行（含按类型覆盖）+ 逐腿 10 行 + A/B 各带 3 行类型覆盖（共 6 行）', infoD.found && infoD.sum.includes('立即卖 ×2 ｜ 确认窗 ×8') && infoD.sum.includes('按类型覆盖') && infoD.n === 10 && infoD.btLines.length === 6 && infoD.txt.includes('下跌止损F-短腿快确认全清'), infoD);
    const p4 = await shot('D-create-pack', "document.getElementById('strategy-pack-info')");
    console.log('  截图 ' + p4);
    check('Z 全程页面脚本零异常', pageErrors.length === 0, pageErrors.join(' | '));
  } finally {
    chrome.kill();
  }
  console.log(`\nT265 续二 真实 DOM 核对：${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(2); });
