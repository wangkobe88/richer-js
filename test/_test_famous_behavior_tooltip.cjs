#!/usr/bin/env node
/**
 * T320 续 famous 标记浮框「分组」行单测（零 DB 零网络：两个页面脚本在最小 DOM 桩里真实加载，fetch 打桩）。
 *
 * 背景（2026-12-15 用户「信号页和 ticks 页上 famous 标记的浮框要不要显示分组名：要」）：
 *   价格图（散点气泡 / 区块 K 线）上 ⭐famous 操作标记的浮框，在推特名那一行之后多一行「分组: 中短波段」。
 *   数据源 = /api/rosters/famous-wallets 的 behavior / behaviorTaxonomy 两段（名单 v18）；
 *   口径模块 /static/js/famous_behavior.js（UMD，模板先于页面脚本加载）只做「钱包 → 分组中文名」。
 *
 * 覆盖：
 *   A. 口径模块真值表（normalize / groupLabel / groupLine；★对真名单：51 址全部有中文名、各组计数、点名钱包）
 *   B. 模板：口径模块先于页面脚本加载（两页）；页面脚本版本号已涨
 *   C. 信号页（真实 experiment_signals.js）：点位带 group / 散点气泡浮框 / 区块 K 线浮框 / 聪明钱与普通气泡浮框不受影响 /
 *      ★口径模块未加载（模板漏挂）不崩且不出分组行 / ★名单无 behavior 段不出分组行 / 样本不足照常显示
 *   D. ticks 页（真实 token-ticks.js）：点位带 group / 气泡图浮框 / K 线浮框 / ★模块未加载
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const FB = require(path.join(ROOT, 'src', 'web', 'static', 'js', 'famous_behavior.js'));

let passed = 0, failed = 0;
process.exitCode = 1; // 待定 promise 不保活时事件循环排空不以 0 假成功
const OUT = console.log.bind(console), OUT_ERR = console.error.bind(console);   // 页面脚本加载后 console 被静音（桩环境里 404 属预期噪音），测试自己的输出走这两个引用
function check(name, fn) {
    try { fn(); passed++; OUT(`  ✓ ${name}`); }
    catch (e) { failed++; OUT_ERR(`  ✗ ${name}\n    ${e.message}`); }
}
const count = (s, sub) => s.split(sub).length - 1;
const GROUP_LINE = 'if (f.group) lines.push(`分组: ${f.group}`);';

// ─────────── 真名单（地址一律从文件读，不手敲）───────────
const roster = JSON.parse(SRC('config/rosters/famous-copy-wallets.json'));
const walletOf = (group) => {
    const w = roster.wallets.find((x) => roster.behavior[String(x).toLowerCase()] === group);
    assert.ok(w, `名单里没有 ${group} 组的钱包`);
    return String(w).toLowerCase();
};
const W_SWING = walletOf('swing'), W_SCALPER = walletOf('scalper'), W_UNKNOWN = walletOf('unknown'), W_PARTIAL = walletOf('partial');
const RETAIL = '0x' + '11'.repeat(20);
const SMART = '0x' + 'bb'.repeat(20);
const fullPayload = () => ({
    version: roster.version, wallets: roster.wallets.slice(), behavior: JSON.parse(JSON.stringify(roster.behavior)),
    behaviorTaxonomy: JSON.parse(JSON.stringify(roster.behaviorTaxonomy)),
    profiles: { [W_SWING]: { twitterUsername: String(roster.behaviorNotes[W_SWING].twitter || '').replace(/^@/, '') } },
});
let rosterPayload = fullPayload;

// ─────────── A. 口径模块 ───────────
OUT('A. 口径模块 famous_behavior.js');
check('A1 导出三个纯函数', () => {
    assert.deepStrictEqual(Object.keys(FB).sort(), ['groupLabel', 'groupLine', 'normalize']);
    for (const k of Object.keys(FB)) assert.strictEqual(typeof FB[k], 'function', k);
});
check('A2 normalize：behavior 缺席 / 不是对象 / 是数组 → null（名单没有这一段 = 不出分组行）', () => {
    for (const bad of [null, undefined, 'scalper', 42, [], ['', 'holder']]) assert.strictEqual(FB.normalize(bad, { scalper: { label: '极短收割' } }), null, String(bad));
});
check('A3 normalize：钱包键统一小写；分组 id 不是非空字符串的条目跳过；重复键（大小写不同）首个为准', () => {
    const t = FB.normalize({ '0XAA': 'scalper', '0xaa': 'swing', '0xbb': 7, '0xcc': '', '0xdd': null }, null);
    assert.deepStrictEqual([...t.byWallet.entries()], [['0xaa', 'scalper']]);
});
check('A4 normalize：labels 只收 taxonomy 里带非空字符串 label 的分组；taxonomy 缺席 / 不是对象 / 是数组 → 空', () => {
    const t = FB.normalize({ '0xaa': 'scalper', '0xbb': 'swing', '0xcc': 'holder' }, { scalper: { label: '极短收割' }, swing: { label: '' }, holder: { rule: 'x' }, partial: 'not-an-object' });
    assert.deepStrictEqual(t.labels, { scalper: '极短收割' });
    assert.deepStrictEqual(FB.normalize({ '0xaa': 'scalper' }, ['x']).labels, {});
    assert.deepStrictEqual(FB.normalize({ '0xaa': 'scalper' }, null).labels, {});
});
check('A5 groupLabel：有分组 → 中文名；taxonomy 缺这个分组的 label → 原样分组 id（看得出来，不冒充成别的）；不在 behavior 段 / 表未加载 / 空钱包 → null；钱包大小写无关', () => {
    const t = FB.normalize({ '0xaa': 'scalper', '0xbb': 'swing' }, { scalper: { label: '极短收割' } });
    assert.strictEqual(FB.groupLabel(t, '0xaa'), '极短收割');
    assert.strictEqual(FB.groupLabel(t, '0XAA'), '极短收割');
    assert.strictEqual(FB.groupLabel(t, '0xbb'), 'swing');
    assert.strictEqual(FB.groupLabel(t, '0xzz'), null);
    assert.strictEqual(FB.groupLabel(null, '0xaa'), null);
    assert.strictEqual(FB.groupLabel(t, ''), null);
    assert.strictEqual(FB.groupLabel(FB.normalize(null, null), '0xaa'), null);
});
check('A6 groupLine：`分组: 中短波段`；没分组 / 表未加载 → null（调用方不加这一行）', () => {
    const t = FB.normalize(roster.behavior, roster.behaviorTaxonomy);
    assert.strictEqual(FB.groupLine(t, W_SWING), '分组: 中短波段');
    assert.strictEqual(FB.groupLine(t, RETAIL), null);
    assert.strictEqual(FB.groupLine(null, W_SWING), null);
});
check('A7 ★对真名单：51 个在册钱包全部有中文名；各组计数 = 名单 behavior 段的计数；点名钱包', () => {
    const t = FB.normalize(roster.behavior, roster.behaviorTaxonomy);
    const tally = {};
    for (const w of roster.wallets) {
        const label = FB.groupLabel(t, String(w).toLowerCase());
        assert.ok(label, `${w} 没有分组名`);
        assert.ok(Object.values(roster.behaviorTaxonomy).some((d) => d.label === label), `${w} → ${label} 不在 behaviorTaxonomy 里`);
        tally[label] = (tally[label] || 0) + 1;
    }
    const want = {};
    for (const g of Object.values(roster.behavior)) want[roster.behaviorTaxonomy[g].label] = (want[roster.behaviorTaxonomy[g].label] || 0) + 1;
    assert.deepStrictEqual(tally, want);
    assert.deepStrictEqual(tally, { 极短收割: 10, 中短波段: 12, 长持: 7, 快进不清仓: 12, 样本不足: 10 });
    assert.strictEqual(FB.groupLabel(t, W_SWING), '中短波段');
    assert.strictEqual(FB.groupLabel(t, W_SCALPER), '极短收割');
    assert.strictEqual(FB.groupLabel(t, W_UNKNOWN), '样本不足');
    assert.strictEqual(FB.groupLabel(t, W_PARTIAL), '快进不清仓');
});
check('A8 ★中文名只认名单 behaviorTaxonomy.label：模块里没有内置回落表（名单改名页面跟着变，不会显示旧名）', () => {
    const src = SRC('src/web/static/js/famous_behavior.js');
    for (const name of ['极短收割', '中短波段', '长持', '快进不清仓', '样本不足']) assert.ok(!src.includes(`'${name}'`) && !src.includes(`"${name}"`), `模块里写死了 ${name}`);
    const renamed = FB.normalize({ '0xaa': 'swing' }, { swing: { label: '波段（改名）' } });
    assert.strictEqual(FB.groupLine(renamed, '0xaa'), '分组: 波段（改名）');
});

// ─────────── B. 模板 ───────────
OUT('B. 模板：口径模块先于页面脚本加载');
for (const [tpl, pageJs, ver] of [['src/web/templates/experiment_signals.html', 'experiment_signals.js', 503], ['src/web/templates/token_ticks.html', 'token-ticks.js', '1.15']]) {
    check(`B ${path.basename(tpl)}：famous_behavior.js 恰一个标签且排在 ${pageJs} 之前；${pageJs} 版本号 = v${ver}`, () => {
        const html = SRC(tpl);
        const re = new RegExp(`<script src="/static/js/${pageJs.replace('.', '\\.')}\\?v=([^"]+)"></script>`);
        const m = html.match(re);
        assert.ok(m, `找不到 ${pageJs} 的 script 标签`);
        assert.strictEqual(m[1], String(ver), `版本号 ${m[1]} ≠ ${ver}`);
        assert.strictEqual(count(html, '<script src="/static/js/famous_behavior.js?v='), 1);
        assert.ok(html.indexOf('/static/js/famous_behavior.js?v=') < m.index, '口径模块必须排在页面脚本之前（页面脚本顶层读全局）');
    });
}

// ─────────── 最小 DOM 桩（shape 对齐 scripts/tmp-signals-five-layer-smoke.cjs）───────────
function makeEl() {
    let _html = '';
    let _text = '';
    const el = {
        tagName: 'div', className: '', style: {}, value: '',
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
        getContext: () => ({}),
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 100, height: 50 }),
        closest: () => null, contains: () => false, focus() {}, click() {},
    };
    return el;
}
global.window = global;
global.document = {
    createElement: () => makeEl(),
    getElementById: () => makeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) { if (type === 'DOMContentLoaded') { try { fn(); } catch (e) { /* init 同步异常吞掉——实例已赋值即可 */ } } },
    removeEventListener() {},
    body: makeEl(), documentElement: makeEl(),
};
// Node 21+ 的 global.navigator / localStorage 是只读 getter——defineProperty 覆盖（页面脚本只读 navigator.clipboard）
const setGlobal = (name, value) => Object.defineProperty(global, name, { value, configurable: true, writable: true });
setGlobal('navigator', { clipboard: { writeText: async () => {} } });
global.addEventListener = (type, fn) => { if (type === 'DOMContentLoaded') { try { fn(); } catch (e) { /* 同上 */ } } };
global.removeEventListener = () => {};
global.history = { replaceState() {} };
const chartCalls = [];
global.Chart = function (ctx, config) {
    chartCalls.push({ ctx: String(ctx), config });
    return { destroy() {}, update() {}, resize() {}, data: (config && config.data) || { datasets: [] }, options: (config && config.options) || {} };
};
global.Chart.register = () => {};
global.Chart.defaults = { plugins: { tooltip: {} }, scales: {} };
global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
setGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
global.setInterval = () => 0; global.clearInterval = () => {};

const T0 = Date.parse('2026-12-06T11:15:00Z');
const mkTick = (i, w, type, bn) => ({
    block_number: 100 + i, log_index: i, block_time: new Date(T0 + i * 1000).toISOString(), trade_type: type,
    trader_address: null, sender_address: w, price_bnb: 1e-9 * (1 + i * 0.01), price_usd: 7.45e-10 * (1 + i * 0.01),
    bnb_amount: String(bn), token_amount: String(bn / 1e-9),
});
const TICKS = [mkTick(0, RETAIL, 'buy', 0.5), mkTick(1, W_SWING, 'buy', 0.2469), mkTick(2, RETAIL, 'sell', 0.2), mkTick(3, W_SCALPER, 'sell', 0.3634), mkTick(4, W_UNKNOWN, 'buy', 0.3), mkTick(5, SMART, 'buy', 0.3)];
global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/rosters/famous-wallets')) return { ok: true, json: async () => ({ success: true, data: rosterPayload() }) };
    if (u.includes('/api/rosters/smart-money-wallets')) return { ok: true, json: async () => ({ success: true, data: { wallets: [SMART], profiles: { [SMART]: { twitterUsername: 'SmartTrader', tags: ['gmgn'] } }, meta: {} } }) };
    if (u.includes('/api/rosters/arb-bot-wallets')) return { ok: true, json: async () => ({ success: true, data: { wallets: [], profiles: {} } }) };
    if (u.startsWith('/api/ticks')) return { ok: true, json: async () => ({ success: true, data: TICKS, pagination: { total: TICKS.length } }) };
    if (u.startsWith('/api/buy-point-sets')) return { ok: true, json: async () => ({ success: true, data: [] }) };
    if (u.startsWith('/api/token-ticks/info')) return { ok: true, json: async () => ({ success: true, data: null }) };
    return { ok: false, status: 404, json: async () => ({}) };
};

/** 浮框行断言：分组行恰一条、排在推特名之后 / 钱包之前（或 wantGroup=null 时一条都没有），其余行与「无分组版」逐行相同 */
function assertTooltip(lines, wantGroup, label, desc) {
    assert.ok(Array.isArray(lines) && lines.length, `${desc}: 浮框不是数组`);
    const groupLines = lines.filter((l) => String(l).startsWith('分组: '));
    if (wantGroup == null) { assert.strictEqual(groupLines.length, 0, `${desc}: 不该有分组行 ${JSON.stringify(lines)}`); return; }
    assert.deepStrictEqual(groupLines, [`分组: ${wantGroup}`], `${desc}: ${JSON.stringify(lines)}`);
    const iG = lines.indexOf(`分组: ${wantGroup}`), iW = lines.findIndex((l) => String(l).startsWith('钱包: '));
    assert.ok(iW > iG, `${desc}: 分组行须在钱包行之前 ${JSON.stringify(lines)}`);
    if (label != null) assert.ok(lines.indexOf(label) < iG, `${desc}: 分组行须在推特名之后 ${JSON.stringify(lines)}`);
}
/** 在一批 Chart 调用里找价格图配置（气泡图 = type 'bubble' 且数据集含 ⭐Famous买；K 线 = type 'candlestick' 且数据集含 ⭐Famous买）——
 *  从后往前找：页面实例 init() 的异步加载在桩里还会建别的图 */
const priceChart = (calls, type) => {
    for (let i = calls.length - 1; i >= 0; i--) {
        const c = calls[i];
        if (c.config.type !== type) continue;
        if ((c.config.data.datasets || []).some((d) => String(d.label || '').includes('⭐Famous买'))) return c;
    }
    return null;
};
const TOKEN = { address: '0x' + 'cc'.repeat(20), symbol: 'TST' };

(async () => {
    // ─────────── C. 信号页 ───────────
    OUT('C. 信号页（真实 experiment_signals.js）');
    global.SellDebounce = require(path.join(ROOT, 'src', 'web', 'static', 'js', 'sell_debounce.js'));   // 模板先挂的两个口径模块（真实浏览器同款）
    global.FamousBehavior = FB;
    global.location = { pathname: '/experiment/x/signals', search: '' };
    rosterPayload = fullPayload;
    console.log = () => {}; console.warn = () => {}; console.error = () => {}; console.info = () => {}; console.debug = () => {};
    eval(SRC('src/web/static/js/experiment_signals.js'));
    const sig = global.experimentSignals;
    if (!sig) { OUT_ERR('❌ 信号页实例未创建'); process.exit(1); }
    await Promise.all([sig.ensureFamousRoster(), sig.ensureSmartRoster()]);

    check('C1 名单加载后：分组查询表在；按钱包取分组中文名（中短波段 / 极短收割 / 样本不足 / 非名单 → null）', () => {
        assert.ok(sig._famousBehavior, '查询表未建');
        assert.strictEqual(sig._famousGroup(W_SWING), '中短波段');
        assert.strictEqual(sig._famousGroup(W_SCALPER), '极短收割');
        assert.strictEqual(sig._famousGroup(W_UNKNOWN), '样本不足');
        assert.strictEqual(sig._famousGroup(RETAIL), null);
    });
    const fp = sig._buildFamousPoints(TICKS);
    check('C2 famous 点位带 group：中短波段钱包买 / 极短收割钱包卖 / 样本不足钱包买；非名单钱包不进点位', () => {
        assert.strictEqual(fp.buyPoints.length, 2);
        assert.strictEqual(fp.sellPoints.length, 1);
        const byW = new Map([...fp.buyPoints, ...fp.sellPoints].map((p) => [p._famous.wallet, p._famous]));
        assert.strictEqual(byW.get(W_SWING).group, '中短波段');
        assert.strictEqual(byW.get(W_SCALPER).group, '极短收割');
        assert.strictEqual(byW.get(W_UNKNOWN).group, '样本不足');
        assert.ok(!byW.has(RETAIL) && !byW.has(SMART));
        assert.strictEqual(byW.get(W_SWING).label, `@${String(roster.behaviorNotes[W_SWING].twitter || '').replace(/^@/, '')}`);
    });

    // 散点气泡图：捕获 Chart 配置 → 真实 tooltip 回调
    sig._trimTicksByWindow = () => ({ trimmed: TICKS, trimStart: 0, trimEnd: Date.now() + 1e9, annStart: 0, annEnd: Date.now() + 1e9, tokenSignals: [], source: null });
    const nBubble = chartCalls.length;
    sig.initBubbleChart(TICKS, TOKEN);
    const bubbleCfg = priceChart(chartCalls.slice(nBubble), 'bubble');
    check('C3 散点气泡图：famous 数据集里的点带 group', () => {
        assert.ok(bubbleCfg, '气泡图没建出来');
        const famDs = bubbleCfg.config.data.datasets.filter((d) => String(d.label || '').includes('⭐Famous'));
        const pts = famDs.flatMap((d) => d.data);
        assert.strictEqual(pts.length, 3);
        assert.ok(pts.every((p) => p._famous && typeof p._famous.group === 'string'));
    });
    const swingPt = fp.buyPoints.find((p) => p._famous.wallet === W_SWING);
    const bubbleLabel = bubbleCfg && bubbleCfg.config.options.plugins.tooltip.callbacks.label;
    const bubbleLinesWith = bubbleLabel && bubbleLabel({ raw: swingPt });
    check('C4 ★散点气泡浮框：famous 点多一行「分组: 中短波段」，在推特名之后、钱包之前；首行与市值行不变', () => {
        assert.ok(bubbleLabel, '气泡图 tooltip label 回调缺席');
        assertTooltip(bubbleLinesWith, '中短波段', swingPt._famous.label, '西瓜点');
        assert.ok(bubbleLinesWith[0].startsWith('⭐Famous 买 | 0.2469 BNB'), bubbleLinesWith[0]);
        assert.ok(String(bubbleLinesWith[1]).startsWith('市值: '), bubbleLinesWith[1]);
        assertTooltip(bubbleLabel({ raw: fp.sellPoints[0] }), '极短收割', null, '极短收割点（无推特名：分组行紧随市值行）');
        assertTooltip(bubbleLabel({ raw: fp.buyPoints.find((p) => p._famous.wallet === W_UNKNOWN) }), '样本不足', null, '样本不足点');
    });
    check('C5 散点气泡浮框：聪明钱点 / 名单外普通气泡不出分组行（只改了 famous 分支）', () => {
        const smPt = sig._buildSmartPoints(TICKS).buyPoints[0];
        assert.ok(smPt && smPt._smart, '聪明钱点没建出来');
        assertTooltip(bubbleLabel({ raw: smPt }), null, null, '聪明钱点');
        assert.ok(bubbleLabel({ raw: smPt }).some((l) => String(l).includes('@SmartTrader')));
        const mainPt = bubbleCfg.config.data.datasets.filter((d) => /^Buy \(|^Sell \(/.test(String(d.label || ''))).flatMap((d) => d.data).find((p) => p && p._raw);
        assert.ok(mainPt, '主气泡点没建出来');
        assertTooltip(bubbleLabel({ raw: mainPt }), null, null, '普通气泡');
    });

    // 区块 K 线图
    const nCandle = chartCalls.length;
    let candleErr = null;
    try { sig._lastTokenTrades = []; sig.initCandleChart(TICKS, TOKEN); } catch (e) { candleErr = e; }
    const candleCfg = priceChart(chartCalls.slice(nCandle), 'candlestick');
    const candleLabel = candleCfg && candleCfg.config.options.plugins.tooltip.callbacks.label;
    check('C6 ★区块 K 线浮框：famous 点同样多一行「分组」（与散点图同款）', () => {
        assert.ok(!candleErr, `K 线图在桩里建不出来：${candleErr && candleErr.message}`);
        assert.ok(candleLabel, 'K 线图 tooltip label 回调缺席');
        const ds = candleCfg.config.data.datasets.filter((d) => String(d.label || '').includes('⭐Famous')).flatMap((d) => d.data);
        const pt = ds.find((p) => p._famous && p._famous.wallet === W_SWING);
        assert.ok(pt && pt._famous.group === '中短波段', 'K 线 famous 点没带 group');
        assertTooltip(candleLabel({ raw: pt }), '中短波段', pt._famous.label, 'K 线西瓜点');
        const ohlc = candleLabel({ raw: { x: T0, o: 1, h: 2, l: 0.5, c: 1.5, blockSeq: 3 } });
        assertTooltip(ohlc, null, null, 'K 线 OHLC 行');
        assert.ok(/^▲ O [\d.]+\s+H [\d.]+/.test(String(ohlc[0])), String(ohlc[0]));
    });
    check('C7 源码锁：两处 famous 浮框分支（散点 / K 线）各恰一行分组行，且都排在推特名行之后', () => {
        const s = SRC('src/web/static/js/experiment_signals.js');
        assert.strictEqual(count(s, GROUP_LINE), 2);
        assert.strictEqual(count(s, "if (f.label) lines.push(f.label);\n                    " + GROUP_LINE) + count(s, "if (f.label) lines.push(f.label);\n                " + GROUP_LINE), 2);
        assert.strictEqual(count(s, "this._famousBehavior = FamousBehaviorInfo ? FamousBehaviorInfo.normalize(json?.data?.behavior, json?.data?.behaviorTaxonomy) : null;"), 1);
    });

    // ★口径模块未加载（模板漏挂 / 加载失败）：不崩、点位 group=null、浮框不出分组行、其余行逐行相同
    delete global.FamousBehavior;
    eval(SRC('src/web/static/js/experiment_signals.js'));
    const sig2 = global.experimentSignals;
    await sig2.ensureFamousRoster();
    const fp2 = sig2._buildFamousPoints(TICKS);
    sig2._trimTicksByWindow = sig._trimTicksByWindow;
    const nB2 = chartCalls.length;
    sig2.initBubbleChart(TICKS, TOKEN);
    const bubbleCfg2 = priceChart(chartCalls.slice(nB2), 'bubble');
    const bubbleLabel2 = bubbleCfg2 && bubbleCfg2.config.options.plugins.tooltip.callbacks.label;
    check('C8 ★口径模块未加载：不崩；点位 group=null；浮框没有分组行，其余行与已加载版逐行相同', () => {
        assert.strictEqual(sig2._famousBehavior, null);
        assert.ok(fp2.buyPoints.every((p) => p._famous.group === null));
        const a = bubbleLabel2({ raw: fp2.buyPoints.find((p) => p._famous.wallet === W_SWING) });
        assertTooltip(a, null, null, '模块未加载');
        assert.deepStrictEqual(a, bubbleLinesWith.filter((l) => !String(l).startsWith('分组: ')));
    });

    // ★名单没有 behavior 段（旧版名单 / 旧版接口）
    global.FamousBehavior = FB;
    const saved = rosterPayload;
    rosterPayload = () => { const d = fullPayload(); delete d.behavior; delete d.behaviorTaxonomy; return d; };
    eval(SRC('src/web/static/js/experiment_signals.js'));
    const sig3 = global.experimentSignals;
    await sig3.ensureFamousRoster();
    rosterPayload = saved;
    sig3._trimTicksByWindow = sig._trimTicksByWindow;
    const nB3 = chartCalls.length;
    sig3.initBubbleChart(TICKS, TOKEN);
    const bubbleCfg3 = priceChart(chartCalls.slice(nB3), 'bubble');
    const bubbleLabel3 = bubbleCfg3 && bubbleCfg3.config.options.plugins.tooltip.callbacks.label;
    check('C9 ★名单无 behavior 段：famous 标记照常出（钱包数不变）、浮框不出分组行、不崩', () => {
        assert.strictEqual(sig3._famousBehavior, null);
        const pts = sig3._buildFamousPoints(TICKS);
        assert.strictEqual(pts.buyPoints.length + pts.sellPoints.length, 3);
        const a = bubbleLabel3({ raw: pts.buyPoints.find((p) => p._famous.wallet === W_SWING) });
        assertTooltip(a, null, null, '名单无 behavior 段');
        assert.deepStrictEqual(a, bubbleLinesWith.filter((l) => !String(l).startsWith('分组: ')));
    });

    // ─────────── D. ticks 页 ───────────
    OUT('D. ticks 页（真实 token-ticks.js）');
    const loadTicksPage = async () => {
        global.location = { search: `?token=${TOKEN.address}` };
        const n0 = chartCalls.length;
        eval(SRC('src/web/static/js/token-ticks.js'));
        await new Promise((r) => setTimeout(r, 300));   // 等 init() 全链路（名单 → BP → 图表 → 表格）
        return chartCalls.slice(n0);
    };
    let calls = await loadTicksPage();
    const ticksBubble = () => priceChart(calls, 'bubble');
    const ticksCandle = () => priceChart(calls, 'candlestick');
    check('D1 气泡图 / K 线图都建出来了，famous 数据集里的点带 group', () => {
        assert.ok(ticksBubble() && ticksCandle(), `图表缺失：${calls.map((c) => c.config.type).join(',')}`);
        for (const cfg of [ticksBubble(), ticksCandle()]) {
            const pts = cfg.config.data.datasets.filter((d) => String(d.label || '').includes('⭐Famous')).flatMap((d) => d.data);
            assert.strictEqual(pts.length, 3, `${cfg.config.type}: famous 点数 ${pts.length}`);
            const byW = new Map(pts.map((p) => [p._famous.wallet, p._famous.group]));
            assert.deepStrictEqual(byW.get(W_SWING), '中短波段');
            assert.deepStrictEqual(byW.get(W_SCALPER), '极短收割');
            assert.deepStrictEqual(byW.get(W_UNKNOWN), '样本不足');
        }
    });
    const tb = ticksBubble() && ticksBubble().config.options.plugins.tooltip.callbacks.label;
    const tc = ticksCandle() && ticksCandle().config.options.plugins.tooltip.callbacks.label;
    const tp = (cfg) => cfg.config.data.datasets.filter((d) => String(d.label || '').includes('⭐Famous')).flatMap((d) => d.data).find((p) => p._famous.wallet === W_SWING);
    const bubbleTicksLines = tb && tb({ raw: tp(ticksBubble()) });
    const candleTicksLines = tc && tc({ raw: tp(ticksCandle()) });
    check('D2 ★气泡图浮框：famous 点多一行「分组: 中短波段」（推特名之后、钱包之前）', () => {
        assert.ok(tb && bubbleTicksLines, '气泡图 tooltip 回调缺席');
        assertTooltip(bubbleTicksLines, '中短波段', tp(ticksBubble())._famous.label, 'ticks 气泡');
        assert.ok(bubbleTicksLines[0].startsWith('⭐Famous 买 | 0.2469 BNB'), bubbleTicksLines[0]);
    });
    check('D3 ★K 线浮框：同款分组行；OHLC 行不受影响', () => {
        assert.ok(tc && candleTicksLines, 'K 线 tooltip 回调缺席');
        assertTooltip(candleTicksLines, '中短波段', tp(ticksCandle())._famous.label, 'ticks K 线');
        assertTooltip(tc({ raw: { x: T0, o: 1, h: 2, l: 0.5, c: 1.5, blockSeq: 3 } }), null, null, 'ticks K 线 OHLC');
    });
    check('D4 聪明钱点 / 普通气泡浮框不出分组行', () => {
        const smPt = ticksBubble().config.data.datasets.filter((d) => String(d.label || '').includes('🧠聪明钱')).flatMap((d) => d.data)[0];
        assert.ok(smPt && smPt._smart, '聪明钱点没建出来');
        assertTooltip(tb({ raw: smPt }), null, null, 'ticks 聪明钱点');
        const mainPt = ticksBubble().config.data.datasets.filter((d) => /^Buy \(|^Sell \(/.test(String(d.label || ''))).flatMap((d) => d.data).find((p) => p && p._raw);
        assert.ok(mainPt, 'ticks 主气泡点没建出来');
        assertTooltip(tb({ raw: mainPt }), null, null, 'ticks 普通气泡');
    });
    check('D5 源码锁：两处 famous 浮框分支各恰一行分组行；查询表只从口径模块建', () => {
        const s = SRC('src/web/static/js/token-ticks.js');
        assert.strictEqual(count(s, GROUP_LINE), 2);
        assert.strictEqual(count(s, "this._famousBehavior = FAMOUS_BEHAVIOR_INFO ? FAMOUS_BEHAVIOR_INFO.normalize(json?.data?.behavior, json?.data?.behaviorTaxonomy) : null;"), 1);
        assert.strictEqual(count(s, "typeof FamousBehavior !== 'undefined' ? FamousBehavior : null"), 1);
    });
    delete global.FamousBehavior;
    calls = await loadTicksPage();
    const tb2 = ticksBubble() && ticksBubble().config.options.plugins.tooltip.callbacks.label;
    const ticksNoModuleLines = tb2 && tb2({ raw: tp(ticksBubble()) });
    check('D6 ★口径模块未加载：页面照常建图、famous 标记照常出；浮框没有分组行，其余行逐行相同', () => {
        assert.ok(tb2 && ticksNoModuleLines, '模块未加载时气泡图没建出来');
        assert.ok(tp(ticksBubble()), 'famous 点缺席');
        assertTooltip(ticksNoModuleLines, null, null, 'ticks 模块未加载');
        assert.deepStrictEqual(ticksNoModuleLines, bubbleTicksLines.filter((l) => !String(l).startsWith('分组: ')));
    });

    OUT(`\n${failed === 0 ? '✅' : '❌'} _test_famous_behavior_tooltip：通过 ${passed} / 失败 ${failed}`);
    if (failed > 0) process.exitCode = 1; else process.exitCode = 0;
    process.exit(process.exitCode);
})().catch((e) => { OUT_ERR('EXC', e.stack || e.message); process.exit(1); });
