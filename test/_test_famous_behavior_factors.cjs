#!/usr/bin/env node
/**
 * T320 famous 行为分组命中因子单测（零 DB 零网络；名单文件与夹具都是仓库内真文件）。
 *
 * 背景（2026-12-15 用户「之前分析的 famous 分组（按 famous 钱包『行为习惯』分组），我建议可以先在 famous 名单中加入备注，
 * 然后完成各个类型 famous 命中的因子」）：
 *   ① 名单 config/rosters/famous-copy-wallets.json 加 behavior 段（钱包 → 分组 id）——极短收割 scalper / 中短波段 swing /
 *      长持 holder / 快进不清仓 partial / 样本不足 unknown（分组定义 behaviorTaxonomy；生成脚本
 *      scripts/famous-quality-study/13-build-behavior-roster.cjs）；
 *   ② FA 十六键 famous<Scalper|Swing|Holder|Partial>{BuyN,BuyBnb,HoldSharePct,SinceBuySec}：
 *      BuyN=该组已买过的 famous 钱包数（全史单调）/ BuyBnb=该组累计买入额（与 famousLifetimeBuyBnb 同触发同口径）/
 *      HoldSharePct=该组此刻正净持仓合计 ÷ Σ正净持仓 ×100 / SinceBuySec=距该组最近一笔买入的秒数（null=从未买）。
 *
 * 覆盖：
 *   A. 名单文件 + 真加载器（每个在册钱包都有合法分组；Map 规模 = 在册 − 样本不足；幂等；★失败形状：文件缺失=未启用不抛 /
 *      JSON 损坏 / 分组 id 拼错 / 段是数组 → 抛给引擎告警；多出名单之外的钱包只告警跳过）
 *   B. 解析纯函数的 schema 防线（拼错的分组 id 必须 throw，不能静默少算）
 *   C. 因子真值表（分组归属 / 钱包数 / 买额 / 在场占比 / 新鲜度 / 卖超按 0 / 未分组钱包只进合计 / ★键域小写对齐 /
 *      ★在场占比的分母 = Σ正净持仓 / 三参旧调用形状不写 undefined）
 *   D. 0 语义（名单无 behavior 段 / 未加载 → 十六键恒 0 / null）
 *   E. ★两阶段喂食恰计一次 ≡ 直推
 *   F. ★新键不改任何既有键（全因子表逐位）
 *   G. ★随机序列 × 独立参考实现逐步对拍
 *   H. ★案源帧回归（两张普通做市币买点 fire tick 之前的真实 tick 逐笔转写，真名单真分组）
 *   I. 快照透传 + 接线源码锁（FactorBuilder 白名单；FA 写点 / 读点 / 发射；两引擎加载；名单接口）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const { buildFactorValuesForTimeSeries } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
process.exitCode = 1; // 待定 promise 不保活时事件循环排空不以 0 假成功
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
const near = (a, b, eps = 1e-9) => a != null && b != null && Math.abs(a - b) <= eps;
const GROUPS = ['Scalper', 'Swing', 'Holder', 'Partial'];
const KEYS = GROUPS.flatMap((g) => [`famous${g}BuyN`, `famous${g}BuyBnb`, `famous${g}HoldSharePct`, `famous${g}SinceBuySec`]);
const ZERO = { buyN: 0, buyBnb: 0, hold: 0, since: null };
const grp = (f, g) => ({ buyN: f[`famous${g}BuyN`], buyBnb: f[`famous${g}BuyBnb`], hold: f[`famous${g}HoldSharePct`], since: f[`famous${g}SinceBuySec`] });
const sameGrp = (a, b, epsHold = 0.011, epsBnb = 1e-4, epsSince = 0.051) => a.buyN === b.buyN && near(a.buyBnb, b.buyBnb, epsBnb) && near(a.hold, b.hold, epsHold) && ((a.since == null && b.since == null) || near(a.since, b.since, epsSince));
const isZero = (a) => a.buyN === 0 && a.buyBnb === 0 && a.hold === 0 && a.since === null;

// ─────────── FA 夹具 ───────────
const TOK = '0xtokenfb';
const T0 = 1791200000000;
const E = '0xretail000000000000000000000000000000000001';   // 非 famous
const A = '0xfamous0000000000000000000000000000000000000a'; // scalper
const F = '0xfamous0000000000000000000000000000000000000f'; // scalper（第二个）
const B = '0xfamous0000000000000000000000000000000000000b'; // swing
const G = '0xfamous0000000000000000000000000000000000000c'; // holder
const C = '0xfamous0000000000000000000000000000000000000d'; // partial
const D = '0xfamous0000000000000000000000000000000000000e'; // famous 但没分组（样本不足之外的情形：名单新加的钱包）
const FAMOUS = new Set([A, F, B, G, C, D]);
const GROUPS_MAP = new Map([[A, 'scalper'], [F, 'scalper'], [B, 'swing'], [G, 'holder'], [C, 'partial']]);
let _blk = 100, _li = 0;
const mk = (o) => Object.assign({
    token_address: TOK, trade_type: 'buy', trader_address: null, sender_address: E,
    price_bnb: 1e-6, price_usd: 6e-4, bnb_amount: 0.1, token_amount: 1e5,
    block_number: ++_blk, timestamp: T0 + (_blk - 100) * 1000, tx_hash: '0xtx' + (++_li), log_index: _li, price_outlier: false,
}, o);
const newFA = () => { const fa = new FA({}, { info() {}, warn() {}, error() {} }); fa.registerToken(TOK, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null }); return fa; };
const tick = (w, type, bnb, tok) => mk({ sender_address: w, trade_type: type, bnb_amount: bnb, token_amount: tok });
const feed = (fa, ticks) => { for (const t of ticks) fa.processTick(t); };
const fm = (fa) => fa.buildFactorMap(TOK, T0 + (_blk - 100) * 1000 + 500);   // now = 末笔 tick 时刻 + 500ms
const all16 = (f) => GROUPS.map((g) => grp(f, g));
const reset = (groups) => { _blk = 100; _li = 0; FA.setFamousCopyWalletsForTest(FAMOUS); FA.setFamousBehaviorGroupsForTest(groups); };

// ─────────── A ───────────
console.log('A. 名单文件 + 真加载器');
const roster = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'famous-copy-wallets.json'), 'utf8'));
const wallets = (roster.wallets || []).map((w) => String(w).toLowerCase());
check('A1 名单：wallets 仍是字符串数组（加载器 schema 不变）；有 behaviorTaxonomy 与 behavior 两段；四组 + 样本不足的分组定义齐全', () => {
    assert.ok(Array.isArray(roster.wallets) && roster.wallets.length >= 40 && roster.wallets.every((w) => typeof w === 'string'));
    assert.ok(roster.version >= 18);
    for (const g of ['scalper', 'swing', 'holder', 'partial', 'unknown']) { assert.ok(roster.behaviorTaxonomy && roster.behaviorTaxonomy[g] && roster.behaviorTaxonomy[g].label, g); assert.ok(roster.behaviorTaxonomy[g].rule, g); }
    assert.deepStrictEqual([roster.behaviorTaxonomy.scalper.label, roster.behaviorTaxonomy.swing.label, roster.behaviorTaxonomy.holder.label, roster.behaviorTaxonomy.partial.label, roster.behaviorTaxonomy.unknown.label],
        ['极短收割', '中短波段', '长持', '快进不清仓', '样本不足']);
    assert.ok(roster.behavior && typeof roster.behavior === 'object' && !Array.isArray(roster.behavior));
});
check('A2 ★名单：每个在册钱包都有分组且分组 id 合法；behavior 段没有名单之外的键（拼错的分组 id = 命中因子静默永不发射，这里锁死）', () => {
    const known = new Set(['scalper', 'swing', 'holder', 'partial', 'unknown']);
    for (const w of wallets) { assert.ok(w === roster.behavior[w] || Object.prototype.hasOwnProperty.call(roster.behavior, w), `钱包 ${w} 没有分组`); assert.ok(known.has(roster.behavior[w]), `钱包 ${w} 的分组 ${roster.behavior[w]} 不在定义里`); }
    for (const k of Object.keys(roster.behavior)) assert.ok(wallets.includes(k), `behavior 段有名单之外的键 ${k}`);
    assert.ok(Object.values(roster.behavior).some((g) => g !== 'unknown'), '全部都是样本不足 = 分组因子永远不出数');
});
(async () => {
    // ── 真加载器（读仓库里的真名单）──
    FA.setFamousBehaviorGroupsForTest(null);
    await FA.loadFamousCopyWallets();
    const m1 = await FA.loadFamousBehaviorGroups();
    const m2 = await FA.loadFamousBehaviorGroups();
    const nUnknown = wallets.filter((w) => roster.behavior[w] === 'unknown').length;
    check('A3 真加载器：Map 规模 = 在册钱包数 − 样本不足数；二次调用返回同一个 Map（幂等）', () => {
        assert.ok(m1 instanceof Map);
        assert.strictEqual(m1.size, wallets.length - nUnknown);
        assert.strictEqual(m2, m1);
        for (const [a, g] of m1) { assert.ok(wallets.includes(a) && g !== 'unknown', `${a} → ${g}`); }
    });
    check('A4 真加载器：用户看得见的几个例子——西瓜 @XIGUA0903 = 中短波段、boring @boring616888 = 极短收割、蚂蚁仓镜像址 = 中短波段、@Ed_x0101 = 长持、@antpositions = 快进不清仓', () => {
        assert.strictEqual(m1.get('0x3472ccf6209925204b9cf352171ee150904fda7e'), 'swing');
        assert.strictEqual(m1.get('0xe3577dd395e5adf2b0ffac3b2f0efa47c6bb77c3'), 'scalper');
        assert.strictEqual(m1.get('0x85b605b47a5323912615cb8af834bb1c4716b794'), 'swing');
        assert.strictEqual(m1.get('0xc2c6acd377458010713e733e1b21dd6f670d091c'), 'holder');
        assert.strictEqual(m1.get('0xa83b73f5644cde337b61da79589f10ea15548811'), 'partial');
    });
    const realGroups = m1;

    // ── 真加载器的失败形状（fs 打桩——只拦名单文件这一个路径）：文件缺失不抛（未启用）；JSON 损坏 / schema 不符抛给调用方
    //    （两引擎 try/catch 告警后 fail-open——不在这里吞：吞了就分不清「名单没有分组」和「名单坏了」）──
    const realRead = fs.readFileSync;
    const ROSTER_PATH = path.join(ROOT, 'config', 'rosters', 'famous-copy-wallets.json');
    const stubRoster = (fn) => { fs.readFileSync = (p, ...rest) => (typeof p === 'string' && p.endsWith('famous-copy-wallets.json') ? fn() : realRead(p, ...rest)); };
    const attempt = async () => { try { const m = await FA.loadFamousBehaviorGroups(); return m; } catch (e) { return `THROW: ${e.message}`; } };
    try {
        FA.setFamousBehaviorGroupsForTest(null);
        stubRoster(() => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; });
        const mMissing = await attempt();
        check('A5 名单文件缺失 → 空 Map（未启用）不抛：十六键恒 0 / null', () => { assert.ok(mMissing instanceof Map && mMissing.size === 0, String(mMissing)); });

        FA.setFamousBehaviorGroupsForTest(null);
        stubRoster(() => '{ "wallets": [');   // JSON 损坏
        const mBad = await attempt();
        check('A6 名单 JSON 损坏 → 抛给调用方（引擎 try/catch 告警后 fail-open）', () => assert.ok(/^THROW:/.test(String(mBad)) && mBad !== 'THROW: undefined', String(mBad)));

        FA.setFamousBehaviorGroupsForTest(null);
        const rawRoster = JSON.parse(realRead(ROSTER_PATH, 'utf8'));
        const misspelled = { ...rawRoster.behavior }; misspelled[rawRoster.wallets[rawRoster.wallets.length - 1]] = 'scalpr';
        stubRoster(() => JSON.stringify({ ...rawRoster, behavior: misspelled }));
        const mSchema = await attempt();
        check('A7 ★真名单里有一个分组 id 拼错 → 加载器 throw（拼错 = 该钱包的命中因子静默永不发射；抛了 = 引擎告警 + 十六键全 0 一眼可见，而不是悄悄少算一个钱包）', () => assert.ok(/THROW: .*不在定义里/.test(String(mSchema)), String(mSchema)));

        FA.setFamousBehaviorGroupsForTest(null);
        stubRoster(() => JSON.stringify({ ...rawRoster, behavior: rawRoster.wallets }));   // behavior 段是数组
        const mArr = await attempt();
        check('A8 behavior 段是数组 → throw（schema 不符）', () => assert.ok(/THROW: .*schema 不符/.test(String(mArr)), String(mArr)));

        FA.setFamousBehaviorGroupsForTest(null);
        const extra = { ...rawRoster.behavior, '0x000000000000000000000000000000000000dead': 'holder' };
        const warnsA = []; const origWarn = FA._logWarn;
        stubRoster(() => JSON.stringify({ ...rawRoster, behavior: extra }));
        let mExtra = null;
        try { FA._logWarn = (s) => warnsA.push(s); mExtra = await attempt(); } finally { FA._logWarn = origWarn; }
        check('A9 behavior 段多出一个名单之外的钱包 → 只告警跳过，其余照常加载（规模不变）', () => {
            assert.ok(mExtra instanceof Map && mExtra.size === realGroups.size, String(mExtra));
            assert.ok(warnsA.some((s) => s.includes('不在名单 wallets 里')), JSON.stringify(warnsA));
        });
    } finally {
        fs.readFileSync = realRead;
        FA.setFamousBehaviorGroupsForTest(null);
        await FA.loadFamousBehaviorGroups();   // 还原成真名单加载态（后续 H 段用真分组）
    }
    check('A10 还原：打桩撤掉后重新加载 = 真名单（规模与 A3 相同）', () => assert.strictEqual(FA.setFamousBehaviorGroupsForTest().size, wallets.length - nUnknown));

    // ─────────── B ───────────
    console.log('B. 解析纯函数的 schema 防线');
    const parse = (raw, fw) => { const logs = [], warns = []; const m = FA._parseFamousBehaviorSection(raw, { rosterPath: 'x.json', famousWallets: fw, log: (s) => logs.push(s), warn: (s) => warns.push(s) }); return { m, logs, warns }; };
    check('B1 没有 behavior 段（旧版名单）→ 空 Map（未启用）并打一行说明', () => { const r = parse(null, FAMOUS); assert.strictEqual(r.m.size, 0); assert.ok(r.logs.some((s) => s.includes('无 behavior 段'))); });
    check('B2 behavior 段不是对象 → throw', () => { for (const bad of [[], 'scalper', 42]) assert.throws(() => parse(bad, FAMOUS), /behavior 段 schema 不符/); });
    check('B3 ★分组 id 拼错 → throw（拼错 = 该钱包命中因子静默永不发射，必须拒启）', () => {
        for (const bad of ['scalpr', 'Holder', '', 'long', 42, null]) assert.throws(() => parse({ '0xabc': bad }, FAMOUS), /不在定义里/, String(bad));
    });
    check('B4 样本不足的钱包不进表；键统一小写；不在 famous 名单 wallets 里的键告警跳过；名单未加载时不做这层过滤', () => {
        const r = parse({ '0XAA': 'scalper', '0xbb': 'unknown', '0xcc': 'swing' }, new Set(['0xaa', '0xbb']));
        assert.deepStrictEqual([...r.m.entries()], [['0xaa', 'scalper']]);
        assert.strictEqual(r.warns.length, 1); assert.ok(r.warns[0].includes('0xcc'));
        const r2 = parse({ '0xcc': 'swing' }, null);
        assert.deepStrictEqual([...r2.m.entries()], [['0xcc', 'swing']]);
    });
    check('B5 加载日志按分组计数', () => { const r = parse({ '0xaa': 'scalper', '0xbb': 'scalper', '0xcc': 'holder' }, null); assert.ok(r.logs.some((s) => s.includes('极短收割 2') && s.includes('长持 1'))); });

    // ─────────── C ───────────
    console.log('C. 因子真值表');
    reset(GROUPS_MAP);
    let fa = newFA();
    fa.processTick(tick(E, 'buy', 0.5, 5e8));
    check('C1 没有 famous 买过 → 十六键全 0 / null', () => { const f = fm(fa); for (const k of KEYS) assert.ok(k in f, k); assert.ok(all16(f).every(isZero)); });
    fa.processTick(tick(A, 'buy', 0.1, 1e8));       // scalper 买 0.1B / 1e8 token
    check('C2 scalper 钱包买入：BuyN=1、BuyBnb=0.1、HoldShare=1e8 ÷ (5e8+1e8)=16.67%、SinceBuy=0.5s；其余三组全 0', () => {
        const f = fm(fa); const [s, w, h, p] = all16(f);
        assert.ok(near(s.buyBnb, 0.1) && s.buyN === 1 && near(s.hold, 16.67) && near(s.since, 0.5), JSON.stringify(s));
        assert.ok(isZero(w) && isZero(h) && isZero(p));
        assert.strictEqual(f.famousLifetimeBuyN, 1); assert.ok(near(f.famousLifetimeBuyBnb, 0.1));
    });
    fa.processTick(tick(B, 'buy', 0.06, 6e7));      // swing 买 0.06B
    check('C3 swing 钱包买入：swing BuyN=1、0.06、6e7 ÷ 6.6e8=9.09%；scalper 的买额 / 钱包数不变、新鲜度随时间变长', () => {
        const f = fm(fa); const [s, w] = all16(f);
        assert.ok(w.buyN === 1 && near(w.buyBnb, 0.06) && near(w.hold, 9.09) && near(w.since, 0.5), JSON.stringify(w));
        assert.ok(s.buyN === 1 && near(s.buyBnb, 0.1) && near(s.since, 1.5), JSON.stringify(s));
        assert.strictEqual(f.famousLifetimeBuyN, 2);
    });
    fa.processTick(tick(A, 'sell', 0.05, 4e7)); fa.processTick(tick(A, 'buy', 0.02, 2e7));   // scalper 卖 4e7 又买 2e7
    check('C4 同组钱包再买：BuyBnb 累加到 0.12、BuyN 仍是 1（独立钱包数）；在场 = 8e7 ÷ 6.4e8=12.5%；新鲜度回到最近一笔', () => {
        const f = fm(fa); const s = grp(f, 'Scalper');
        // 卖出的 tick：0.05 B / 4e7 token = 1.25e-9（价位随成交变，不影响钱包口径）
        assert.ok(s.buyN === 1 && near(s.buyBnb, 0.12, 1e-4) && near(s.hold, 12.5, 0.011) && near(s.since, 0.5, 0.051), JSON.stringify(s));
        assert.ok(near(grp(f, 'Swing').hold, 9.375, 0.011));
    });
    fa.processTick(tick(F, 'buy', 0.03, 3e6));      // 第二个 scalper
    check('C5 同组第二个钱包：BuyN=2、BuyBnb 累加到 0.15、在场占比合并', () => {
        const s = grp(fm(fa), 'Scalper');
        assert.ok(s.buyN === 2 && near(s.buyBnb, 0.15) && near(s.hold, (8e7 + 3e6) / 6.43e8 * 100, 0.011), JSON.stringify(s));
    });
    fa.processTick(tick(D, 'buy', 0.05, 5e6));      // famous 但没分组
    check('C6 ★没分组的 famous 钱包：十六键一个不动——只进合计（各组之和 < famousLifetimeBuy*）', () => {
        const f = fm(fa); const [s, w, h, p] = all16(f);
        assert.ok(s.buyN === 2 && near(s.buyBnb, 0.15) && isZero(h) && isZero(p));
        assert.strictEqual(f.famousLifetimeBuyN, 4);
        const sumN = all16(f).reduce((q, x) => q + x.buyN, 0), sumB = all16(f).reduce((q, x) => q + x.buyBnb, 0);
        assert.strictEqual(sumN, 3); assert.ok(near(sumB, 0.21)); assert.ok(near(f.famousLifetimeBuyBnb, 0.26));
    });
    fa.processTick(tick(E, 'buy', 0.4, 4e7));       // 非 famous
    check('C7 非 famous 钱包买入：十六键不变（在场占比的分母变了所以各组占比被稀释）', () => {
        const f = fm(fa); const s = grp(f, 'Scalper');
        assert.ok(s.buyN === 2 && near(s.buyBnb, 0.15) && near(s.hold, 8.3e7 / 6.88e8 * 100, 0.011), JSON.stringify(s));
    });
    fa.processTick(tick(A, 'sell', 0.1, 9e7));      // A 把 8e7 全卖掉还多卖 1e7（卖超）
    check('C8 ★清仓 / 卖超：BuyN、BuyBnb 不变（全史单调）；A 的在场归 0、卖超部分不扣成负数', () => {
        const s = grp(fm(fa), 'Scalper');
        assert.ok(s.buyN === 2 && near(s.buyBnb, 0.15) && near(s.hold, 3e6 / 6.08e8 * 100, 0.011), JSON.stringify(s));
    });
    fa.processTick(tick(G, 'buy', 0.2, 2e8)); fa.processTick(tick(C, 'buy', 0.07, 7e7)); fa.processTick(tick(B, 'sell', 0.05, 5e7));
    check('C9 holder / partial 进场、swing 卖到只剩 1e7：四组同时有读数，各组之和 = famous 合计（减去没分组那个）', () => {
        const f = fm(fa); const [s, w, h, p] = all16(f);
        assert.ok(h.buyN === 1 && near(h.buyBnb, 0.2) && p.buyN === 1 && near(p.buyBnb, 0.07), `${JSON.stringify(h)} ${JSON.stringify(p)}`);
        assert.ok(w.buyN === 1 && near(w.buyBnb, 0.06) && near(w.hold, 1e7 / 8.28e8 * 100, 0.011), JSON.stringify(w));
        assert.ok(near(all16(f).reduce((q, x) => q + x.buyBnb, 0), f.famousLifetimeBuyBnb - 0.05, 1e-4));
        assert.strictEqual(all16(f).reduce((q, x) => q + x.buyN, 0), f.famousLifetimeBuyN - 1);
    });
    check('C10 精度：BuyBnb 保留 4 位小数、HoldSharePct 保留 2 位', () => {
        const st = fa._states.get(TOK); const raw = st._famousGrpBuyBnb.scalper; const f = fm(fa);
        assert.ok(near(f.famousScalperBuyBnb, Number(raw.toFixed(4)), 1e-12)); assert.strictEqual(String(f.famousScalperBuyBnb).split('.')[1].length <= 4, true);
        assert.ok(near(f.famousSwingHoldSharePct, Number(grp(f, 'Swing').hold.toFixed(2)), 1e-12));
    });
    check('C10b ★键域小写对齐：sender 带大写照样入组（买额 +0.03、在场并入该组）；此刻「四组在场占比之和 = famousHoldSharePct − 没分组钱包的占比」（存量口径同一个分子）', () => {
        const AUP = A.toUpperCase();   // 从常量派生——手敲 42 位地址多一个 0 就是另一个钱包（本条首版实犯）
        assert.ok(AUP !== A && AUP.toLowerCase() === A);
        fa.processTick(mk({ sender_address: AUP, trade_type: 'buy', bnb_amount: 0.03, token_amount: 3e7 }));
        const f = fm(fa); const [s, w, h, p] = all16(f);
        assert.ok(s.buyN === 2 && near(s.buyBnb, 0.18, 1e-4) && near(s.hold, (3e7 + 3e6) / 8.58e8 * 100, 0.011), `${JSON.stringify(s)} holdShare=${f.famousHoldSharePct}`);
        const sumHold = all16(f).reduce((q, x) => q + x.hold, 0);
        // 夹具里 D 是「有 famous 没分组」的钱包（在场 5e6）：四组之和 = famousHoldSharePct − D 的占比（真名单每个在册钱包都有分组时两者相等，A2 锁）
        const dShare = 5e6 / 8.58e8 * 100;
        assert.ok(Math.abs(sumHold - (f.famousHoldSharePct - dShare)) <= 0.031, `${sumHold} vs ${f.famousHoldSharePct} − ${dShare}`);   // 各自 2 位小数舍入的差
        // 合计键自己也认大写键（存量口径：在册 famous = 四组 + 没分组的 D）
        assert.ok(near(f.famousHoldSharePct, (3e7 + 3e6 + 1e7 + 2e8 + 7e7 + 5e6) / 8.58e8 * 100, 0.011), String(f.famousHoldSharePct));
    });
    check('C11 新鲜度的乱序防线：_noteFamousLifetimeBuy 直接灌一笔更早的 ts → 最近买入时刻不回拨', () => {
        const st = fa._states.get(TOK); const before = st._famousGrpLastBuyAt.scalper;
        fa._noteFamousLifetimeBuy(st, A, 0.01, before - 60000);
        assert.strictEqual(st._famousGrpLastBuyAt.scalper, before);
        assert.ok(st._famousGrpLastBuyAt.holder < before, '前置：holder 组的最近买入时刻确实更早（否则上面的断言分不清取的是哪一组）');
    });

    check('C11b 旧调用形状（三参、不带 ts）不许把 undefined 写进最近买入时刻：之后带 ts 的调用照常记上', () => {
        reset(GROUPS_MAP); const fx = newFA(); const stx = fx._states.get(TOK);
        fx._noteFamousLifetimeBuy(stx, F, 0.01);
        assert.ok(!('scalper' in (stx._famousGrpLastBuyAt || {})) || stx._famousGrpLastBuyAt.scalper != null, JSON.stringify(stx._famousGrpLastBuyAt));
        assert.strictEqual(fm(fx).famousScalperSinceBuySec, null);
        fx._noteFamousLifetimeBuy(stx, F, 0.01, T0);
        assert.ok(near(fm(fx).famousScalperSinceBuySec, 0.5), String(fm(fx).famousScalperSinceBuySec));
    });
    check('C12 ★在场占比的分母 = Σ正净持仓（与 famousHoldSharePct 同一个），不是 ÷circ 键的流通分母：无钱包买入把流通抬高后两者分家', () => {
        reset(GROUPS_MAP); const fy = newFA();
        fy.processTick(tick(E, 'buy', 0.5, 5e8)); fy.processTick(tick(A, 'buy', 0.1, 1e8));
        const f1 = fm(fy);
        assert.ok(near(f1.famousScalperHoldSharePct, 1e8 / 6e8 * 100, 0.011) && near(f1.famousCopyWalletCircPct, 1e8 / 6e8 * 100, 0.011), '前置：此时两个分母相同');
        fy.processTick(mk({ sender_address: null, trader_address: null, trade_type: 'buy', bnb_amount: 0.5, token_amount: 5e8 }));   // 无钱包行：流通 +5e8、钱包净持仓表不动
        const f2 = fm(fy); const st = fy._states.get(TOK);
        assert.strictEqual(st._circTokens, 1.1e9);
        assert.ok(near(f2.famousScalperHoldSharePct, 1e8 / 6e8 * 100, 0.011), `分组在场占比 ${f2.famousScalperHoldSharePct}`);
        assert.ok(near(f2.famousHoldSharePct, 1e8 / 6e8 * 100, 0.011) && near(f2.famousCopyWalletCircPct, 1e8 / 1.1e9 * 100, 0.011), `合计 ${f2.famousHoldSharePct} / 单钱包 ${f2.famousCopyWalletCircPct}`);
        assert.ok(f2.famousScalperBuyN === 1 && near(f2.famousScalperBuyBnb, 0.1));
    });

    // ─────────── D ───────────
    console.log('D. 0 语义');
    const seq = () => [tick(E, 'buy', 0.5, 5e8), tick(A, 'buy', 0.1, 1e8), tick(A, 'sell', 0.05, 5e7), tick(B, 'buy', 0.2, 2e8), tick(C, 'buy', 0.05, 5e7)];
    for (const [name, setFn] of [['名单没有 behavior 段（空表）', () => FA.setFamousBehaviorGroupsForTest(new Map())], ['分组表未加载（null）', () => FA.setFamousBehaviorGroupsForTest(null)]]) {
        reset(GROUPS_MAP); setFn(); const fx = newFA(); feed(fx, seq());
        check(`D ${name}：famous 明明买过（合计 >0），十六键仍恒 0 / null`, () => {
            const f = fm(fx);
            assert.ok(f.famousLifetimeBuyN >= 3 && f.famousLifetimeBuyBnb > 0.3, '前置：合计要 >0');
            assert.ok(all16(f).every(isZero), JSON.stringify(all16(f)));
        });
    }

    // ─────────── E ───────────
    console.log('E. ★两阶段喂食恰计一次 ≡ 直推（实时路径：价格段 deferWallet → 钱包段 applyWalletTick）');
    reset(GROUPS_MAP);
    const mk2 = () => [tick(E, 'buy', 0.5, 5e8), tick(A, 'buy', 0.1, 1e8), tick(A, 'sell', 0.04, 4e7), tick(B, 'buy', 0.2, 2e8), tick(F, 'buy', 0.05, 5e7), tick(E, 'buy', 0.2, 2e8), tick(A, 'buy', 0.03, 3e7), tick(C, 'buy', 0.05, 5e7), tick(G, 'buy', 0.1, 1e8)];
    const ticks2 = mk2();               // 同一批 tick 喂两个实例（mk2 每次调用都会新起块号）
    const direct = newFA(); feed(direct, ticks2);
    const two = newFA();
    for (const t of ticks2) {   // 实时同款：价格段（sender 未定值）→ 把价格段的 priceAccepted 透传到 wallet 段（collector 同款）→ 真 sender 补跑
        const base = { ...t };
        const r = two.processTick({ ...base, sender_address: null }, { deferWallet: true });
        base.price_accepted = !!(r && r.priceAccepted === true);
        two.applyWalletTick(base);
    }
    const fd = fm(direct), ft = fm(two);
    check('E1 十六键逐位相同（钱包段两段都计 = 买额翻倍，这里锁住恰计一次）', () => {
        for (let i = 0; i < 4; i++) { const a = all16(fd)[i], b = all16(ft)[i]; assert.ok(Object.is(a.buyN, b.buyN) && near(a.buyBnb, b.buyBnb, 1e-9) && near(a.hold, b.hold, 1e-9) && near(a.since, b.since, 1e-9), `${GROUPS[i]} ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); }
        assert.ok(near(fd.famousScalperBuyBnb, 0.18) && near(fd.famousSwingBuyBnb, 0.2), JSON.stringify(all16(fd)));
        assert.ok(fd.famousScalperBuyN === 2 && ft.famousScalperBuyN === 2);
    });

    // ─────────── F ───────────
    console.log('F. ★新键不改任何既有键（同一 tick 序列，分组表在 vs 空）');
    reset(GROUPS_MAP); const on = newFA(); feed(on, mk2());
    const f1 = fm(on);                     // 读数在读取时刻按当前分组表算——先读完再换表
    reset(new Map()); const off = newFA(); feed(off, mk2());
    const f2 = fm(off);
    check(`F1 除十六新键外全因子表逐位相同（${Object.keys(f1).length} 键）`, () => {
        assert.ok(f1.famousScalperBuyN === 2 && all16(f2).every(isZero), '前置：一侧有读数一侧全 0');
        for (const k of Object.keys(f1)) { if (KEYS.includes(k)) continue; assert.ok(Object.is(f1[k], f2[k]) && typeof f1[k] === typeof f2[k], `${k}: ${JSON.stringify(f1[k])} ≠ ${JSON.stringify(f2[k])}`); }
        assert.strictEqual(Object.keys(f2).length, Object.keys(f1).length);
    });

    // ─────────── G ───────────
    console.log('G. ★随机序列 × 独立参考实现逐步对拍');
    {
        const rng = (seed) => { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
        const POOL = [['E', E], ['A', A], ['F', F], ['B', B], ['G', G], ['C', C], ['D', D]];
        const GID = { A: 'Scalper', F: 'Scalper', B: 'Swing', G: 'Holder', C: 'Partial' };
        let steps = 0, bad = 0;
        for (let seed = 1; seed <= 40; seed++) {
            const rnd = rng(seed * 2654435761);
            reset(GROUPS_MAP); fa = newFA();
            const net = new Map(), bought = new Map(), gBnb = {}, gLast = {};
            const n = 20 + Math.floor(rnd() * 30);
            for (let i = 0; i < n; i++) {
                const [nm, w] = POOL[Math.floor(rnd() * POOL.length)];
                const buy = rnd() < 0.55, bn = +(0.005 + rnd() * 0.5).toFixed(4), tk = Math.round(bn / 1e-6);
                fa.processTick(tick(w, buy ? 'buy' : 'sell', bn, tk));
                net.set(w, (net.get(w) || 0) + (buy ? tk : -tk));
                const g = GID[nm];
                if (buy && g) { bought.set(nm, true); gBnb[g] = (gBnb[g] || 0) + bn; gLast[g] = _blk; }
                const f = fm(fa);
                let posAll = 0; for (const v of net.values()) if (v > 0) posAll += v;
                for (const g of GROUPS) {
                    const walletsInG = POOL.filter(([nm]) => GID[nm] === g);
                    let nB = 0, pos = 0; for (const [nm, w] of walletsInG) { if (bought.has(nm)) nB++; if ((net.get(w) || 0) > 0) pos += net.get(w); }
                    const want = { buyN: nB, buyBnb: Number((gBnb[g] || 0).toFixed(4)), hold: posAll > 0 ? Number((pos / posAll * 100).toFixed(2)) : 0, since: gLast[g] != null ? (T0 + (_blk - 100) * 1000 + 500 - (T0 + (gLast[g] - 100) * 1000)) / 1000 : null };
                    steps++;
                    if (!sameGrp(grp(f, g), want)) { bad++; if (bad <= 3) console.log(`    ✗ seed ${seed} step ${i} ${g}: FA ${JSON.stringify(grp(f, g))} ≠ 参考 ${JSON.stringify(want)}`); }
                }
            }
        }
        check(`G1 ${steps} 个「随机序列 × 逐步」读数上，十六键 = 独立参考实现（钱包数 / 买额 / 在场占比 / 新鲜度）`, () => assert.strictEqual(bad, 0));
    }

    // ─────────── H ───────────
    console.log('H. ★案源帧回归（两张普通做市币买点 fire tick 之前的真实 tick，真名单真分组）');
    const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', '_fixture_famous_behavior_cases.json'), 'utf8'));
    for (const [sym, c] of Object.entries(fixture.cases)) {
        reset(GROUPS_MAP); FA.setFamousCopyWalletsForTest(new Set(wallets)); FA.setFamousBehaviorGroupsForTest(realGroups);   // 真名单 + 真分组
        _blk = Math.floor(1e8); _li = 0;
        fa = newFA();
        let i = 0;
        for (const r of c.rows) {
            fa.processTick(mk({ sender_address: r.w, trade_type: r.buy ? 'buy' : 'sell', price_bnb: r.p, bnb_amount: r.bn, token_amount: r.tk, price_outlier: r.ok !== 1,
                block_number: r.blk, timestamp: T0 + r.dt, tx_hash: '0xf' + (++i), log_index: r.li }));
        }
        const f = fa.buildFactorMap(TOK, T0 + c.rows[c.rows.length - 1].dt);
        // 独立参考：按真名单分组，从转写的 tick 重算
        const net = new Map(), bought = new Set(), gBnb = {}, gLast = {};
        for (const r of c.rows) {
            net.set(r.w, (net.get(r.w) || 0) + (r.buy ? r.tk : -r.tk));
            const g = realGroups.get(r.w);
            if (r.buy && g) { bought.add(r.w); gBnb[g] = (gBnb[g] || 0) + r.bn; gLast[g] = T0 + r.dt; }
        }
        let posAll = 0; for (const v of net.values()) if (v > 0) posAll += v;
        const ref = {};
        for (const g of ['scalper', 'swing', 'holder', 'partial']) {
            let nB = 0, pos = 0;
            for (const w of realGroups.keys()) { if (realGroups.get(w) !== g) continue; if (bought.has(w)) nB++; if ((net.get(w) || 0) > 0) pos += net.get(w); }
            ref[g] = { buyN: nB, buyBnb: Number((gBnb[g] || 0).toFixed(4)), hold: posAll > 0 ? Number((pos / posAll * 100).toFixed(2)) : 0, since: gLast[g] != null ? (T0 + c.rows[c.rows.length - 1].dt - gLast[g]) / 1000 : null };
        }
        check(`H ${sym}：重放自检——合计键 = 引擎落库的 fire 快照（钱包数 ${c.expect.famousLifetimeBuyN} / 买额 ${c.expect.famousLifetimeBuyBnb.toFixed(4)} / 在场占比 ${c.expect.famousHoldSharePct}%）`, () => {
            assert.strictEqual(f.famousLifetimeBuyN, c.expect.famousLifetimeBuyN);
            assert.ok(near(f.famousLifetimeBuyBnb, c.expect.famousLifetimeBuyBnb, 5e-5), `${f.famousLifetimeBuyBnb} ≠ ${c.expect.famousLifetimeBuyBnb}`);
            assert.ok(near(f.famousHoldSharePct, c.expect.famousHoldSharePct, 0.011), `${f.famousHoldSharePct} ≠ ${c.expect.famousHoldSharePct}`);
        });
        check(`H ${sym}：四组读数 = 独立参考实现；各组之和 = famous 合计`, () => {
            for (const g of ['Scalper', 'Swing', 'Holder', 'Partial']) assert.ok(sameGrp(grp(f, g), ref[g.toLowerCase()]), `${g}: FA ${JSON.stringify(grp(f, g))} ≠ 参考 ${JSON.stringify(ref[g.toLowerCase()])}`);
            assert.strictEqual(all16(f).reduce((q, x) => q + x.buyN, 0), c.expect.famousLifetimeBuyN);
            assert.ok(near(all16(f).reduce((q, x) => q + x.buyBnb, 0), c.expect.famousLifetimeBuyBnb, 1e-4));
        });
        if (sym === '王杰克') {
            check('H 王杰克：买点前只有西瓜 @XIGUA0903（中短波段）买过 0.2469 B、在场 4.3%、1 秒前买的 → 只进 swing 一组', () => {
                const s = grp(f, 'Swing');
                assert.ok(s.buyN === 1 && near(s.buyBnb, 0.2469) && near(s.hold, 4.3, 0.011) && s.since != null && s.since >= 0.5 && s.since <= 2, JSON.stringify(s));
                assert.ok(isZero(grp(f, 'Scalper')) && isZero(grp(f, 'Holder')) && isZero(grp(f, 'Partial')));
            });
        } else {
            check('H 币安先生：四个 famous 分属三组——@yesp999（极短收割）买 0.3634 B 已全卖光（BuyN=1 在场 0）；蚂蚁仓 @antpositions（快进不清仓）在场；蚂蚁仓镜像址 + @okmetom（中短波段）BuyN=2', () => {
                const s = grp(f, 'Scalper'), w = grp(f, 'Swing'), h = grp(f, 'Holder'), p = grp(f, 'Partial');
                assert.ok(s.buyN === 1 && near(s.buyBnb, 0.3634, 1e-3) && s.hold === 0, JSON.stringify(s));
                assert.ok(w.buyN === 2 && near(w.buyBnb, 0.6336, 1e-3) && w.hold > 10, JSON.stringify(w));
                assert.ok(p.buyN === 1 && near(p.buyBnb, 0.3366, 1e-3) && p.hold > 6, JSON.stringify(p));
                assert.ok(isZero(h));
                assert.ok(near(f.famousCopyWalletCircPct, c.expect.famousCopyWalletCircPct, 0.011));   // 单钱包最大 = 蚂蚁仓镜像址（在场占比最大的那一组里）
            });
        }
    }
    FA.setFamousCopyWalletsForTest(FAMOUS);

    // ─────────── I ───────────
    console.log('I. 快照透传 + 接线源码锁');
    reset(GROUPS_MAP); fa = newFA(); feed(fa, mk2());
    check('I1 buildFactorValuesForTimeSeries：十六键随信号快照原值透传；FactorBuilder 显式白名单登记了这 16 键（旧 FA / 历史信号无键 → null 不掩盖）', () => {
        const f = fm(fa), s = buildFactorValuesForTimeSeries(f);
        assert.ok(f.famousScalperBuyN >= 1, '前置：有读数');
        for (const k of KEYS) assert.ok(Object.is(s[k], f[k]), `${k}: ${s[k]} ≠ ${f[k]}`);
        const fb = SRC('src/trading-engine/core/FactorBuilder.js');
        const cnt = (str, sub) => str.split(sub).length - 1;
        for (const k of KEYS) assert.strictEqual(cnt(fb, `${k}: factorResults.${k} ?? null,`), 1, `FactorBuilder 白名单缺 ${k}`);
        const bare = buildFactorValuesForTimeSeries({ age: 1 });   // 旧 FA（无这些键）：白名单键显式 null
        for (const k of KEYS) assert.ok(Object.prototype.hasOwnProperty.call(bare, k) && bare[k] === null, `${k}: ${JSON.stringify(bare[k])}`);
    });
    const faSrc = SRC('src/services/FourMemeFactorAggregator.js');
    const count = (s, sub) => s.split(sub).length - 1;
    check('I2 FA 写点：_noteFamousLifetimeBuy 带 ts；两个调用点（价格段 ts / 钱包段 tick.timestamp）各恰一次、无三参残留；分组累计挂在该函数体内', () => {
        assert.ok(faSrc.includes('_noteFamousLifetimeBuy(state, walletAddr, bnbAmount, ts) {'));
        assert.strictEqual(count(faSrc, 'this._noteFamousLifetimeBuy(state, walletAddr, bnbAmount, ts);'), 1);
        assert.strictEqual(count(faSrc, 'this._noteFamousLifetimeBuy(state, walletAddr, bnbAmount, tick.timestamp);'), 1);
        assert.strictEqual(count(faSrc, 'this._noteFamousLifetimeBuy(state, walletAddr, bnbAmount);'), 0);
        const i0 = faSrc.indexOf('_noteFamousLifetimeBuy(state, walletAddr, bnbAmount, ts) {'), i1 = faSrc.indexOf('\n    }\n', i0), body = faSrc.slice(i0, i1);
        assert.ok(body.includes('state._famousGrpBuyWallets[g].add(w);') && body.includes('state._famousGrpBuyBnb[g] = (state._famousGrpBuyBnb[g] || 0) + bnbAmount;') && body.includes('_famousGrpLastBuyAt[g] = ts;'), '分组累计不在 _noteFamousLifetimeBuy 体内');
        assert.strictEqual(count(faSrc, 'state._famousGrpBuyWallets[g].add(w);'), 1);
    });
    check('I3 FA 在场筹码写点：在 _walletNetTokens 写点之后、钱包段唯一汇合点内（先过 freshWalletHoldPct 的既有源码锁窗口）', () => {
        const iSet = faSrc.indexOf('state._walletNetTokens.set(walletAddr, _cur);');
        const iFresh = faSrc.indexOf('state._allHoldTokens += Math.max(0, _cur) - Math.max(0, _prev);', iSet);
        const iNote = faSrc.indexOf('this._noteSmartPosition(state, walletAddr, isBuy, bnbAmount, tokenAmount, _spSeq);', iSet);
        const iGrp = faSrc.indexOf('state._famousGrpPosNet[_g] = (state._famousGrpPosNet[_g] || 0) + _c0 - _b0;', iSet);
        const iHolder = faSrc.indexOf('if (_prev <= 0 && _cur > 0) state.holderCount++;', iSet);
        assert.ok(iSet > 0 && iFresh - iSet < 600 && iNote > iFresh && iGrp > iNote && iGrp < iHolder, `${iSet} ${iFresh} ${iNote} ${iGrp} ${iHolder}`);
        assert.strictEqual(count(faSrc, 'state._famousGrpPosNet[_g] = (state._famousGrpPosNet[_g] || 0) + _c0 - _b0;'), 1);
        // 探测顺序：分组表未启用 → 零开销（不进 toLowerCase）；启用 → 先 famous 名单 Set 探测、再查分组 Map；
        // 键域小写对齐 famousHoldSharePct 读点（命中侧 toLowerCase——四组之和 ≡ 它的分子）
        const probe = faSrc.slice(faSrc.lastIndexOf('if (_famousBehaviorGroups !== null && _famousBehaviorGroups.size > 0', iGrp), iGrp);
        assert.ok(probe.indexOf('const _wlc = walletAddr.toLowerCase();') < probe.indexOf('_famousCopyWallets.has(_wlc)') && probe.indexOf('_famousCopyWallets.has(_wlc)') < probe.indexOf('_famousBehaviorGroups.get(_wlc)'), probe);
        assert.strictEqual(count(faSrc, 'const _wlc = walletAddr.toLowerCase();'), 1);
    });
    check('I4 FA 读点与发射：四组 × 四键 = 16 个普通键（读 const 对象的字段，字面量里不展开——FA 热路径回归锁）；读点不读墙钟', () => {
        const m = faSrc.match(/^\s+famous(Scalper|Swing|Holder|Partial)(BuyN|BuyBnb|HoldSharePct|SinceBuySec): _f(Scalper|Swing|Holder|Partial)\.(buyN|buyBnb|hold|since),$/gm) || [];
        assert.strictEqual(m.length, 16);
        for (const x of m) { const [, g1, k, g2, fld] = x.match(/famous(\w+?)(BuyN|BuyBnb|HoldSharePct|SinceBuySec): _f(\w+?)\.(buyN|buyBnb|hold|since)/); assert.strictEqual(g1, g2); assert.strictEqual(fld, { BuyN: 'buyN', BuyBnb: 'buyBnb', HoldSharePct: 'hold', SinceBuySec: 'since' }[k]); }
        const a = faSrc.indexOf('// ── T320 famous 行为分组命中四键 × 四组'), b = faSrc.indexOf('const _fPartial = _fGrp ? _fGrp[3] : FAMOUS_GRP_ZERO;');
        assert.ok(a > 0 && b > a && !/Date\.now\s*\(/.test(faSrc.slice(a, b)));
        assert.ok(faSrc.slice(a, b).includes('_posNetSum > 0 ?'), '在场占比的分母须是 T91a 同一个 Σ正净持仓');
    });
    for (const f of ['src/trading-engine/implementations/BacktestEngine.js', 'src/trading-engine/implementations/FourMemeWssTradingEngine.js']) {
        check(`I5 两引擎加载（${path.basename(f)}）：loadFamousBehaviorGroups 恰一次、排在 loadFamousCopyWallets 之后、包在 try/catch 里 fail-open`, () => {
            const s = SRC(f);
            assert.strictEqual(count(s, 'await FourMemeFactorAggregator.loadFamousBehaviorGroups();'), 1);
            const i = s.indexOf('await FourMemeFactorAggregator.loadFamousBehaviorGroups();');
            assert.ok(s.indexOf('await FourMemeFactorAggregator.loadFamousCopyWallets();') < i);
            assert.ok(/try \{\s+await FourMemeFactorAggregator\.loadFamousBehaviorGroups\(\);\s+\} catch \(e\) \{\s+this\.logger\.warn\([^)]*famous 行为分组加载失败\(fail-open/.test(s));
        });
    }
    check('I6 名单接口 /api/rosters/famous-wallets：返回 behavior 与 behaviorTaxonomy（旧版名单没有 = 空对象）', () => {
        const s = SRC('src/web-server.js');
        const i = s.indexOf("this.app.get('/api/rosters/famous-wallets'");
        const seg = s.slice(i, s.indexOf('res.json({ success: true, data: rosterPayload });', i));
        assert.ok(i > 0, '找不到路由');
        // 逐字锁整行：非对象（旧版名单没有这一段 / 段是数组）→ 空对象；是对象 → 原样返回
        assert.strictEqual(count(s, "behavior: parsed.behavior && typeof parsed.behavior === 'object' && !Array.isArray(parsed.behavior) ? parsed.behavior : {},\n"), 1);
        assert.strictEqual(count(s, "behaviorTaxonomy: parsed.behaviorTaxonomy && typeof parsed.behaviorTaxonomy === 'object' && !Array.isArray(parsed.behaviorTaxonomy) ? parsed.behaviorTaxonomy : {},\n"), 1);
    });

    console.log(`\n${failed === 0 ? '✅' : '❌'} _test_famous_behavior_factors：通过 ${passed} / 失败 ${failed}`);
    if (failed > 0) process.exitCode = 1; else process.exitCode = 0;
})().catch((e) => { console.error('EXC', e.stack || e.message); process.exit(1); });
