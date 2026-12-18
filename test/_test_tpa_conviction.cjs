#!/usr/bin/env node
/**
 * TPA conviction-v1（庄散意愿评估，2026-12-18）单测——零 DB 零网络。
 *
 *   A. resolveConvictionConfig：默认值/覆盖/lines 合并/非法值 fail-fast
 *   B. computeConviction：精确数值（top1/top3/big 留存、投入饱和、散户留存/广度/承接/近期卖压、
 *      综合分）、尘 tick 过滤、asOf 截窗、缺账本/缺数据的 fail-open 形状
 *   C. evaluateConvictionGate：四类命中码优先级、≤ 恰线、unavailable fail-open
 *   D. evaluateTpaGate / buildTpaGateRow / buildTpaFactorsSnapshot：conviction 默认语义、
 *      legacy 回退、gmgnExempt 兼容、行文案与快照新键
 *   E. TpaGateService：token 索引建/灌/裁 + evaluate 端到端 conviction 结果
 *
 * 用法：node test/_test_tpa_conviction.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const C = require(path.join(ROOT, 'src/market-analysis/tpa-conviction.js'));
const TPA = require(path.join(ROOT, 'src/market-analysis/tpa-gate.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e.message}`); }
}

const T0 = 1760000000000;
const TOK = '0x7777777777777777777777777777777777777777';
const A = '0xaaaa111111111111111111111111111111111111';
const B = '0xbbbb222222222222222222222222222222222222';
const Cf = '0xcccc333333333333333333333333333333333333';
const D = '0xdddd444444444444444444444444444444444444';
const E = '0xeeee555555555555555555555555555555555555';
const F = '0xffff666666666666666666666666666666666666';
const G = '0x9999777777777777777777777777777777777777';
const X = '0x8888000000000000000000000000000000000000';

const mkTick = (addr, tok, ts, side = 'buy', bnb = 0.1, tokens = 1000) => ({
  token_address: tok, trade_type: side,
  trader_address: null, sender_address: addr,
  bnb_amount: bnb, price_usd: 0.5, price_bnb: 8e-10,
  token_amount: tokens,
  block_time: new Date(ts).toISOString(), timestamp: ts,
  block_number: Math.floor(ts / 3000), tx_hash: '0x' + ts.toString(16), log_index: 1,
});

// ── 标准场景（与 computeConviction 文字推导逐项对齐）──
const ASOF = T0 + 60000;
const SCENARIO_TICKS = [
  mkTick(A, TOK, T0 + 10000, 'buy', 0.5, 1000),   // top1：买 1000 卖 200 → net 800, holdFrac 0.8
  mkTick(A, TOK, T0 + 30000, 'sell', 0.12, 200),
  mkTick(B, TOK, T0 + 11000, 'buy', 0.3, 600),    // top2：holdFrac 1
  mkTick(Cf, TOK, T0 + 12000, 'buy', 0.2, 400),   // top3：holdFrac 1
  mkTick(D, TOK, T0 + 45000, 'buy', 0.15, 300),   // 散户仍持仓；近期买
  mkTick(E, TOK, T0 + 40000, 'buy', 0.25, 500),   // 散户已清仓（净 0）；近期买
  mkTick(E, TOK, T0 + 50000, 'sell', 0.2, 500),   // 近期卖
  mkTick(F, TOK, T0 + 20000, 'buy', 0.1, 200),    // 散户部分卖：买 200 卖 100 → net 100 holdFrac 0.5
  mkTick(F, TOK, T0 + 55000, 'sell', 0.06, 100),  // 近期卖
  mkTick(G, TOK, T0 + 59000, 'buy', 0.0001, 999), // 尘 tick（<0.001）应忽略
  mkTick(A, TOK, T0 + 70000, 'buy', 0.9, 5000),   // asOf 之后应忽略
];
const NET_MAP = new Map([[A, 800], [B, 600], [Cf, 400], [D, 300], [F, 100]]);

// 任何 DB 触碰都 throw 的假客户端（反证零 DB）
const throwingClient = {
  get from() { throw new Error('DB_ACCESS: from() 被触碰'); },
};

console.log('\nA. resolveConvictionConfig');

check('A1 默认配置（enabled=true / 3 / 5 / 15 / 2 / 30 / 0.001 / lines 65,60,60,0.8）', () => {
  const c = C.resolveConvictionConfig();
  assert.strictEqual(c.enabled, true);
  assert.strictEqual(c.zhuangTopN, 3);
  assert.strictEqual(c.bigSharePct, 5);
  assert.strictEqual(c.retailCountRef, 15);
  assert.strictEqual(c.top3BuyBnbRef, 2);
  assert.strictEqual(c.recentWindowSec, 30);
  assert.strictEqual(c.minTickBnb, 0.001);
  assert.deepStrictEqual(c.lines, { zhuangStrengthThr: 65, retailWillingnessThr: 60, convictionThr: 60, zhuangDumpLine: 0.8 });
});

check('A2 覆盖：enabled=false / lines 逐键合并 / 数值覆盖', () => {
  const c = C.resolveConvictionConfig({ enabled: false, zhuangTopN: 5, top3BuyBnbRef: 4, lines: { convictionThr: 70 } });
  assert.strictEqual(c.enabled, false);
  assert.strictEqual(c.zhuangTopN, 5);
  assert.strictEqual(c.top3BuyBnbRef, 4);
  assert.strictEqual(c.lines.convictionThr, 70);
  assert.strictEqual(c.lines.zhuangStrengthThr, 65); // 其余默认保留
  assert.strictEqual(c.lines.zhuangDumpLine, 0.8);
});

check('A3 非法值 fail-fast', () => {
  assert.throws(() => C.resolveConvictionConfig({ zhuangTopN: 0 }), /zhuangTopN 非法/);
  assert.throws(() => C.resolveConvictionConfig({ zhuangTopN: 1.5 }), /zhuangTopN 非法/);
  assert.throws(() => C.resolveConvictionConfig({ bigSharePct: 101 }), /bigSharePct 非法/);
  assert.throws(() => C.resolveConvictionConfig({ retailCountRef: 0 }), /retailCountRef 非法/);
  assert.throws(() => C.resolveConvictionConfig({ top3BuyBnbRef: 0 }), /top3BuyBnbRef 非法/);
  assert.throws(() => C.resolveConvictionConfig({ recentWindowSec: 0 }), /recentWindowSec 非法/);
  assert.throws(() => C.resolveConvictionConfig({ minTickBnb: -1 }), /minTickBnb 非法/);
  assert.throws(() => C.resolveConvictionConfig({ lines: { zhuangStrengthThr: 101 } }), /zhuangStrengthThr 非法/);
  assert.throws(() => C.resolveConvictionConfig({ lines: { retailWillingnessThr: NaN } }), /retailWillingnessThr 非法/);
  assert.throws(() => C.resolveConvictionConfig({ lines: { zhuangDumpLine: 0 } }), /zhuangDumpLine 非法/);
  assert.throws(() => C.resolveConvictionConfig({ lines: { zhuangDumpLine: 1.2 } }), /zhuangDumpLine 非法/);
});

console.log('\nB. computeConviction');

check('B1 标准场景精确数值（庄强度 69.7 / 散户意愿 42.3 / 综合 56.0）', () => {
  const r = C.computeConviction({ tokenTicks: SCENARIO_TICKS, netTokens: NET_MAP, asOfMs: ASOF });
  assert.strictEqual(r.available, true, JSON.stringify(r));
  assert.strictEqual(r.model, 'conviction-v1');
  assert.strictEqual(r.tickCount, 9); // 10 条场景 tick 去尘 1 条（G）；asOf 后 1 条已绕开
  assert.strictEqual(r.holderCount, 5);
  // 庄
  assert.strictEqual(r.zhuang.top1SharePct, 36.36); // 800/2200
  assert.strictEqual(r.zhuang.top3SharePct, 81.82); // 1800/2200
  assert.strictEqual(r.zhuang.bigCount, 4);         // A B C D（F 4.55%<5%）
  assert.strictEqual(r.zhuang.top1HoldFrac, 0.8);
  assert.strictEqual(r.zhuang.top3HoldFracAvg, 0.9333);
  assert.strictEqual(r.zhuang.bigHoldFracAvg, 0.95);
  assert.strictEqual(r.zhuang.retention, 0.8944);
  assert.strictEqual(r.zhuang.top3BuyBnbSum, 1);
  assert.strictEqual(r.zhuang.commitment, 0.5);
  assert.strictEqual(r.zhuang.strength, 69.7);
  assert.strictEqual(r.zhuangStrength, 69.7);
  // 散户
  assert.strictEqual(r.retail.holderCount, 2);     // D F
  assert.strictEqual(r.retail.buyerCount, 3);      // D E F
  assert.strictEqual(r.retail.buyersStillHold, 2); // D F
  assert.strictEqual(r.retail.buyerHoldRate, 0.6667);
  assert.strictEqual(r.retail.retention, 0.4);     // (300+0+100)/(300+500+200)
  assert.strictEqual(r.retail.breadth, 0.1333);    // 2/15
  assert.strictEqual(r.retail.recentWindowSec, 30);
  assert.strictEqual(r.retail.recentBuyBnb, 0.4);  // D 0.15 + E 0.25（G 尘已剔）
  assert.strictEqual(r.retail.recentSellBnb, 0.38); // A 0.12（恰在窗口起点） + E 0.2 + F 0.06
  assert.strictEqual(r.retail.recentSellRatio, 0.4872);
  assert.strictEqual(r.retail.recentBuyers, 2);
  assert.strictEqual(r.retail.recentBuyersStillHold, 1);
  assert.strictEqual(r.retail.recentHoldRate, 0.5);
  assert.strictEqual(r.retail.willingness, 42.3);
  assert.strictEqual(r.retailWillingness, 42.3);
  assert.strictEqual(r.convictionScore, 56);
});

check('B2 尘 tick 过滤反证：把 G 抬到 0.002 即计入散户买盘（buyerCount 4 / recentBuyers 3）', () => {
  const ticks = SCENARIO_TICKS.map(t => t.sender_address === G ? { ...t, bnb_amount: 0.002 } : t);
  const r = C.computeConviction({ tokenTicks: ticks, netTokens: NET_MAP, asOfMs: ASOF });
  assert.strictEqual(r.retail.buyerCount, 4);
  assert.strictEqual(r.retail.recentBuyers, 3);
  assert.strictEqual(r.retail.recentBuyBnb, 0.4); // 0.402 → _r2 0.4
});

check('B3 asOf 截窗反证：A 的 asOf 后买入不计入（holdFrac 仍 0.8）', () => {
  const r = C.computeConviction({ tokenTicks: SCENARIO_TICKS, netTokens: NET_MAP, asOfMs: ASOF });
  assert.strictEqual(r.zhuang.top1HoldFrac, 0.8);
  assert.strictEqual(r.zhuang.top3BuyBnbSum, 1);
});

check('B4 缺账本的持仓者：holdFrac null 被均摊忽略，available 仍 true', () => {
  const ticks = [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000)];
  const net = new Map([[A, 1000], [X, 50]]);
  const r = C.computeConviction({ tokenTicks: ticks, netTokens: net, asOfMs: ASOF });
  assert.strictEqual(r.available, true);
  assert.strictEqual(r.zhuang.top1HoldFrac, 1);
  assert.strictEqual(r.zhuang.top3HoldFracAvg, 1); // X null 被忽略 → A 的 1
  assert.strictEqual(r.zhuang.bigCount, 1); // A 95.24% ≥5%；X 4.76% <5%
  assert.strictEqual(r.zhuang.strength, 62.5); // retention 1 / commitment 0.25 → 100*(0.5+0.125)
});

check('B5 unavailable 形状：空 ticks / 全在 asOf 后或尘 / 无正持仓 / 非法 asOf / 无 netTokens', () => {
  assert.strictEqual(C.computeConviction({ tokenTicks: [], netTokens: NET_MAP, asOfMs: ASOF }).available, false);
  assert.strictEqual(C.computeConviction({ tokenTicks: [], netTokens: NET_MAP, asOfMs: ASOF }).reason, 'no_token_ticks');
  const future = [mkTick(A, TOK, ASOF + 1, 'buy', 0.5, 1000)];
  const rf = C.computeConviction({ tokenTicks: future, netTokens: NET_MAP, asOfMs: ASOF });
  assert.strictEqual(rf.available, false);
  assert.strictEqual(rf.reason, 'no_ticks_in_window');
  const dust = [mkTick(A, TOK, T0 + 1000, 'buy', 0.0001, 1000)];
  assert.strictEqual(C.computeConviction({ tokenTicks: dust, netTokens: NET_MAP, asOfMs: ASOF }).reason, 'no_ticks_in_window');
  const noHold = C.computeConviction({ tokenTicks: [mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 1000)], netTokens: new Map([[A, 0]]), asOfMs: ASOF });
  assert.strictEqual(noHold.available, false);
  assert.strictEqual(noHold.reason, 'no_positive_holders');
  assert.strictEqual(C.computeConviction({ tokenTicks: SCENARIO_TICKS, netTokens: NET_MAP, asOfMs: null }).reason, 'no_as_of_ms');
  assert.strictEqual(C.computeConviction({ tokenTicks: SCENARIO_TICKS, netTokens: null, asOfMs: ASOF }).reason, 'no_net_tokens');
});

console.log('\nC. evaluateConvictionGate');

const LINES = C.DEFAULT_CONVICTION_LINES;
const mkConv = (over = {}) => ({
  available: true,
  zhuang: { top1HoldFrac: 1 },
  retail: { willingness: 90 },
  zhuangStrength: 90,
  retailWillingness: 90,
  convictionScore: 90,
  ...over,
});

check('C1 pass 形状', () => {
  const r = C.evaluateConvictionGate(mkConv(), LINES);
  assert.deepStrictEqual(r, { hit: false, code: null, metric: null, value: null, thr: null });
});

check('C2 unavailable fail-open 不 hit', () => {
  assert.strictEqual(C.evaluateConvictionGate({ available: false, reason: 'no_token_ticks' }, LINES).hit, false);
  assert.strictEqual(C.evaluateConvictionGate(null, LINES).hit, false);
  assert.strictEqual(C.evaluateConvictionGate({ ...mkConv(), available: false }, LINES).code, null);
});

check('C3 zhuang_dumped：top1HoldFrac < 0.8 命中；=0.8 恰线不命中', () => {
  const hit = C.evaluateConvictionGate(mkConv({ zhuang: { top1HoldFrac: 0.7999 } }), LINES);
  assert.strictEqual(hit.hit, true);
  assert.strictEqual(hit.code, 'zhuang_dumped');
  assert.strictEqual(hit.metric, 'top1HoldFrac');
  const edge = C.evaluateConvictionGate(mkConv({ zhuang: { top1HoldFrac: 0.8 } }), LINES);
  assert.strictEqual(edge.hit, false);
});

check('C4 weak_zhuang ≤ 恰线；65.1 不命中', () => {
  assert.strictEqual(C.evaluateConvictionGate(mkConv({ zhuangStrength: 65 }), LINES).code, 'weak_zhuang');
  assert.strictEqual(C.evaluateConvictionGate(mkConv({ zhuangStrength: 65.1 }), LINES).hit, false);
});

check('C5 low_retail_willingness ≤ 恰线；60.1 不命中', () => {
  assert.strictEqual(C.evaluateConvictionGate(mkConv({ retail: { willingness: 60 } }), LINES).code, 'low_retail_willingness');
  assert.strictEqual(C.evaluateConvictionGate(mkConv({ retail: { willingness: 60.1 } }), LINES).hit, false);
});

check('C6 low_conviction ≤ 恰线；60.1 不命中', () => {
  assert.strictEqual(C.evaluateConvictionGate(mkConv({ convictionScore: 60 }), LINES).code, 'low_conviction');
  assert.strictEqual(C.evaluateConvictionGate(mkConv({ convictionScore: 60.1 }), LINES).hit, false);
});

check('C7 优先级：dumped > weak_zhuang > low_retail_willingness > low_conviction', () => {
  const all = { available: true, zhuang: { top1HoldFrac: 0.1 }, retail: { willingness: 10 }, zhuangStrength: 10, convictionScore: 10 };
  assert.strictEqual(C.evaluateConvictionGate(all, LINES).code, 'zhuang_dumped');
  const noDump = { ...all, zhuang: { top1HoldFrac: 1 } };
  assert.strictEqual(C.evaluateConvictionGate(noDump, LINES).code, 'weak_zhuang');
  const weakOk = { ...noDump, zhuangStrength: 90 };
  assert.strictEqual(C.evaluateConvictionGate(weakOk, LINES).code, 'low_retail_willingness');
  const retOk = { ...weakOk, retail: { willingness: 90 } };
  assert.strictEqual(C.evaluateConvictionGate(retOk, LINES).code, 'low_conviction');
});

console.log('\nD. evaluateTpaGate / 行 / 快照');

check('D1 legacy 调用（无 conviction）判定与文案逐位不变', () => {
  const r = TPA.evaluateTpaGate({ lines: TPA.DEFAULT_LINES, score: 1.2, ratio: null, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 5, topHoldersSummary: [], zhuang: {} });
  assert.strictEqual(r.hit, true);
  assert.strictEqual(r.code, 'low_score');
  assert.strictEqual(r.model, 'legacy');
  assert.strictEqual(r.conviction, null);
  const row = TPA.buildTpaGateRow('active', r);
  assert.ok(row.line.includes('score ≤ 2'));
});

check('D2 conviction 默认语义：pass → hit false code null；hit → 对应 code；legacyHit 保留观察', () => {
  const convPass = mkConv();
  const rPass = TPA.evaluateTpaGate({ lines: TPA.DEFAULT_LINES, score: 0.5, ratio: 0.1, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 5, topHoldersSummary: [], zhuang: {}, conviction: convPass, convictionEnabled: true, convictionLines: LINES });
  assert.strictEqual(rPass.hit, false);
  assert.strictEqual(rPass.code, null);
  assert.strictEqual(rPass.model, 'conviction-v1');
  assert.strictEqual(rPass.legacyHit, true);
  assert.strictEqual(rPass.legacyCode, 'low_score');
  assert.strictEqual(rPass.pass, !rPass.hit);
  const convHit = mkConv({ zhuang: { top1HoldFrac: 0.5 } });
  const rHit = TPA.evaluateTpaGate({ lines: TPA.DEFAULT_LINES, score: 4, ratio: 5, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 5, topHoldersSummary: [], zhuang: {}, conviction: convHit, convictionEnabled: true, convictionLines: LINES });
  assert.strictEqual(rHit.hit, true);
  assert.strictEqual(rHit.code, 'zhuang_dumped');
  const rOff = TPA.evaluateTpaGate({ lines: TPA.DEFAULT_LINES, score: 4, ratio: 5, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 5, topHoldersSummary: [], zhuang: {}, conviction: convHit, convictionEnabled: false, convictionLines: LINES });
  assert.strictEqual(rOff.model, 'legacy');
  assert.strictEqual(rOff.hit, false);
});

check('D3 gmgnExempt 仍强制 pass（conviction 模式兼容）', () => {
  const r = TPA.evaluateTpaGate({ lines: TPA.DEFAULT_LINES, score: 0.1, ratio: 0.1, ratioInfinite: false, gmgnExempt: true, holdersAnalyzed: 5, topHoldersSummary: [], zhuang: {}, conviction: mkConv({ zhuang: { top1HoldFrac: 0.1 } }), convictionEnabled: true, convictionLines: LINES });
  assert.strictEqual(r.hit, false);
  assert.strictEqual(r.code, 'gmgn_exempt');
});

check('D4 conviction 行文案与值（含庄强度/散户意愿/综合/最大持仓留存）', () => {
  const r = TPA.evaluateTpaGate({
    lines: TPA.DEFAULT_LINES, score: 3, ratio: 2, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 6, topHoldersSummary: [], zhuang: {},
    conviction: { available: true, zhuang: { top1HoldFrac: 0.8, retention: 0.9, top3BuyBnbSum: 1.2, bigCount: 4 }, retail: { retention: 0.4, holderCount: 2, recentSellRatio: 0.3, willingness: 44.1 }, zhuangStrength: 69.7, retailWillingness: 44.1, convictionScore: 56.9 },
    convictionEnabled: true, convictionLines: LINES,
  });
  assert.strictEqual(r.code, 'low_retail_willingness');
  const row = TPA.buildTpaGateRow('active', r);
  assert.ok(row.line.includes('庄强度 ≤ 65'));
  assert.ok(row.line.includes('最大持仓留存 < 0.8'));
  assert.ok(row.value.includes('庄强度 69.7'));
  assert.ok(row.value.includes('散户意愿 44.1'));
  assert.ok(row.value.includes('综合 56.9'));
  assert.ok(row.value.includes('最大持仓留存 0.80'));
  assert.strictEqual(row.hit, true);
  assert.strictEqual(row.blocked, true);
  assert.strictEqual(row.code, 'low_retail_willingness');
});

check('D5 unavailable conviction：行值明示 fail-open 放行，hit=false', () => {
  const r = TPA.evaluateTpaGate({ lines: TPA.DEFAULT_LINES, score: 0.5, ratio: 0.1, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 3, topHoldersSummary: [], zhuang: {}, conviction: { available: false, reason: 'no_token_ticks' }, convictionEnabled: true, convictionLines: LINES });
  assert.strictEqual(r.hit, false);
  assert.strictEqual(r.code, null);
  const row = TPA.buildTpaGateRow('active', r);
  assert.ok(row.value.includes('conviction 不可用'));
  assert.ok(row.value.includes('fail-open'));
});

check('D6 快照新增 conviction 键（新字段齐全，旧键保留）', () => {
  const base = { lines: TPA.DEFAULT_LINES, score: 1.5, ratio: 2.5, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 5, topHoldersSummary: [], zhuang: {}, durationMs: 9 };
  const conv = { available: true, zhuang: { retention: 0.8944, top3BuyBnbSum: 1, top1HoldFrac: 0.8 }, retail: { retention: 0.4, holderCount: 2, recentSellRatio: 0.3939 }, zhuangStrength: 69.7, retailWillingness: 44.1, convictionScore: 56.9 };
  const r = TPA.evaluateTpaGate({ ...base, conviction: conv, convictionEnabled: true, convictionLines: LINES });
  const s = TPA.buildTpaFactorsSnapshot(r);
  assert.strictEqual(s.TPAPre_tokenScore, 1.5); // 旧键保留
  assert.strictEqual(s.TPAPre_convictionModel, 'conviction-v1');
  assert.strictEqual(s.TPAPre_zhuangStrength, 69.7);
  assert.strictEqual(s.TPAPre_retailWillingness, 44.1);
  assert.strictEqual(s.TPAPre_convictionScore, 56.9);
  assert.strictEqual(s.TPAPre_zhuangHoldRetentionPct, 89.4);
  assert.strictEqual(s.TPAPre_zhuangCommitBnb, 1);
  assert.strictEqual(s.TPAPre_top1HoldFrac, 0.8);
  assert.strictEqual(s.TPAPre_retailHoldRetentionPct, 40);
  assert.strictEqual(s.TPAPre_retailHolders, 2);
  assert.strictEqual(s.TPAPre_retailSellRatioPct, 39.4);
});

console.log('\nE. TpaGateService 索引与端到端');

(async () => {
  await checkAsync('E1 setWalletTicksIndex 同步建 token 索引；init/ingest/trim 同步维护', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc.setWalletTicksIndex([
      mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 2000),
      mkTick(A, TOK, T0 + 2000, 'sell', 0.1, 500),
      mkTick(B, '0x8888888888888888888888888888888888888888', T0 + 1500, 'buy', 0.2, 100),
    ]);
    assert.strictEqual(svc._tokenTicksPreloaded.get(TOK).length, 2);
    assert.strictEqual(svc._walletTicksPreloaded.get(A).length, 2);
    // live buffer（注意：initWalletTicksBuffer 会置 start=Date.now，合成时钟须在其后覆写）
    const live = new TPA.TpaGateService({ liveTicksRetainHours: 24 }, {});
    live.initWalletTicksBuffer();
    live._liveTicksBufferStartMs = T0;
    live.ingestWalletTick(mkTick(A, TOK, T0 + 1000, 'buy', 0.5, 2000));
    live.ingestWalletTick(mkTick(A, TOK, T0 + 25 * 3600e3, 'buy', 0.5, 2000));
    assert.strictEqual(live._tokenTicksPreloaded.get(TOK).length, 2);
    const r = live.trimWalletTicksBuffer(T0 + 25 * 3600e3);
    assert.strictEqual(r.rows, 1);
    assert.strictEqual(live._tokenTicksPreloaded.get(TOK).length, 1);
    assert.strictEqual(live._walletTicksPreloaded.get(A).length, 1);
  });

  await checkAsync('E2 evaluate 端到端 conviction-v1：标准场景 → low_retail_willingness（零 DB）', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc._getClient = () => throwingClient;
    svc.setWalletTicksIndex(SCENARIO_TICKS);
    svc._tokenProfileCache.set(TOK, null);
    const faState = {
      _walletNetTokens: NET_MAP,
      _walletRoutedBuyBnb: new Map(),
      creatorAddress: null,
      totalSupply: 1e9,
      totalBuyTokens: 2500,
      totalSellTokens: 300,
    };
    const r = await svc.evaluate({ tokenAddress: TOK, faState, asOfMs: ASOF });
    assert.strictEqual(r.status, 'assessed', JSON.stringify(r));
    assert.strictEqual(r.model, 'conviction-v1');
    assert.strictEqual(r.conviction.available, true);
    assert.strictEqual(r.zhuangStrength, 69.7);
    assert.strictEqual(r.retailWillingness, 42.3);
    assert.strictEqual(r.convictionScore, 56);
    assert.strictEqual(r.hit, true);
    assert.strictEqual(r.code, 'low_retail_willingness');
    assert.strictEqual(r.pass, false);
  });

  await checkAsync('E3 evaluate 端到端：放行线 / 庄已出货 命中 / 回退 legacy（enabled=false）', async () => {
    const mkSvc = (cfg) => {
      const svc = new TPA.TpaGateService(cfg, {});
      svc._getClient = () => throwingClient;
      svc.setWalletTicksIndex(SCENARIO_TICKS);
      svc._tokenProfileCache.set(TOK, null);
      return svc;
    };
    const faState = { _walletNetTokens: NET_MAP, _walletRoutedBuyBnb: new Map(), creatorAddress: null, totalSupply: 1e9, totalBuyTokens: 2500, totalSellTokens: 300 };
    // 放宽线：全部过
    const loose = { zhuangStrengthThr: 50, retailWillingnessThr: 30, convictionThr: 30, zhuangDumpLine: 0.7 };
    const rPass = await mkSvc({ conviction: { lines: loose } }).evaluate({ tokenAddress: TOK, faState, asOfMs: ASOF });
    assert.strictEqual(rPass.hit, false);
    assert.strictEqual(rPass.code, null);
    // dumpLine 0.81 > top1HoldFrac 0.8 → zhuang_dumped（优先于渠道线）
    const rDump = await mkSvc({ conviction: { lines: { ...loose, zhuangDumpLine: 0.81 } } }).evaluate({ tokenAddress: TOK, faState, asOfMs: ASOF });
    assert.strictEqual(rDump.hit, true);
    assert.strictEqual(rDump.code, 'zhuang_dumped');
    // enabled=false → legacy（旧 score 低分命中形态不变）
    const rLegacy = await mkSvc({ conviction: { enabled: false } }).evaluate({ tokenAddress: TOK, faState, asOfMs: ASOF });
    assert.strictEqual(rLegacy.model, 'legacy');
    assert.ok(rLegacy.hit === true ? (rLegacy.code === 'low_score' || rLegacy.code === 'low_zhuang_ratio') : rLegacy.code === null);
  });

  await checkAsync('E4 token 索引缺失（无 ticks）→ conviction unavailable → fail-open 不 hit', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc._getClient = () => throwingClient;
    // 只存其它 token 的 tick，TOK 无 token 索引
    const OTHER = '0x8888888888888888888888888888888888888888';
    svc.setWalletTicksIndex([mkTick(A, OTHER, T0 + 1000, 'buy', 0.5, 2000)]);
    svc._tokenProfileCache.set(TOK, null);
    svc._tokenProfileCache.set(OTHER, null); // 旧画像管线需要（零 DB 反证）
    const faState = { _walletNetTokens: new Map([[A, 2000]]), _walletRoutedBuyBnb: new Map(), creatorAddress: null, totalSupply: 1e9, totalBuyTokens: 2000, totalSellTokens: 0 };
    const r = await svc.evaluate({ tokenAddress: TOK, faState, asOfMs: ASOF });
    assert.strictEqual(r.status, 'assessed');
    assert.strictEqual(r.model, 'conviction-v1');
    assert.strictEqual(r.conviction.available, false);
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.code, null);
    assert.ok(r.walletHistory && r.walletHistory.available === true);
  });

  // ═══════════ F. 钱包历史最高涨幅分（wallet-history） ═══════════
  console.log('\nF. 钱包历史最高涨幅分（wallet-history）');
  const mkP = (addr, tok, ts, side, priceUsd, bnb = 0.5, tokens = 1000) => {
    const t = mkTick(addr, tok, ts, side, bnb, tokens);
    return { ...t, price_usd: priceUsd, price_bnb: priceUsd * 1e-9 };
  };
  const seriesOf = (entries) => ({
    get: (tok) => entries[tok] || null,
    cat: () => null,
  });

  await checkAsync('F1 用户例：3 个 5x 的钱包分（6.966）> 5 个 2x/涨1倍（5.0）> 5 个 1x（0）', async () => {
    const mkWalletCase = (nToks, peakMult) => {
      const tokens = Array.from({ length: nToks }, (_, i) => `0xaaa${String(i).padStart(3, '0')}0000000000000000000000000000000000`);
      const walletTicks = tokens.map((tok) => mkP(A, tok, T0 + 10000, 'buy', 1));
      const series = {};
      for (const tok of tokens) series[tok] = [mkP(A, tok, T0 + 10000, 'buy', 1), mkP(B, tok, T0 + 20000, 'buy', peakMult)];
      const s = seriesOf(series);
      return C.computeWalletHistoryQuality({ walletTicks, getTokenTicks: s.get, getTokenCategory: s.cat, asOfMs: ASOF, currentTokenAddress: TOK });
    };
    const r3x5 = mkWalletCase(3, 5);
    const r5x2 = mkWalletCase(5, 2);
    const r5x1 = mkWalletCase(5, 1);
    assert.strictEqual(r3x5.score, 6.966);
    assert.strictEqual(r5x2.score, 5);
    assert.strictEqual(r5x1.score, 0);
    assert.ok(r3x5.score > r5x2.score && r5x2.score > r5x1.score);
    assert.strictEqual(r3x5.counted, 3);
    assert.strictEqual(r3x5.hit2x, 3);
    assert.strictEqual(r3x5.tokens, 3);
  });

  await checkAsync('F2 流水盘不算：wash / high_mcap_wash / pump_dump 类别的 10x 被剔除，normal 计入', async () => {
    const T = { w: '0xw1', h: '0xh1', p: '0xp1', n: '0xn1' };
    const tokens = Object.values(T);
    const walletTicks = tokens.map((tok) => mkP(A, tok, T0 + 10000, 'buy', 1));
    const series = {};
    for (const tok of tokens) series[tok] = [mkP(A, tok, T0 + 10000, 'buy', 1), mkP(B, tok, T0 + 20000, 'buy', 10)];
    const cats = { [T.w]: 'wash', [T.h]: 'high_mcap_wash', [T.p]: 'pump_dump', [T.n]: 'normal' };
    const r = C.computeWalletHistoryQuality({
      walletTicks,
      getTokenTicks: (tok) => series[tok],
      getTokenCategory: (tok) => cats[tok] || null,
      asOfMs: ASOF,
      currentTokenAddress: TOK,
    });
    assert.strictEqual(r.excluded, 3);
    assert.strictEqual(r.counted, 1);
    assert.strictEqual(r.score, 3.322); // log2(10) = 3.3219
    assert.strictEqual(r.hit2x, 1);
  });

  await checkAsync('F3 asOf 截窗 + 当前代币不计 + 未来买入不计', async () => {
    const H1 = '0xaaaa000000000000000000000000000000000001';
    const walletTicks = [
      mkP(A, H1, T0 + 10000, 'buy', 1),          // 历史买
      mkP(A, TOK, T0 + 10000, 'buy', 1),         // 当前代币（不计）
      mkP(A, '0xaaaa000000000000000000000000000000000002', T0 + 70000, 'buy', 1), // asOf 后买入（不计）
    ];
    const futurePeakTok = H1;
    const series = {
      [H1]: [mkP(A, H1, T0 + 10000, 'buy', 1), mkP(B, H1, T0 + 20000, 'buy', 2), mkP(B, H1, T0 + 70000, 'buy', 10)],
      [TOK]: [mkP(A, TOK, T0 + 10000, 'buy', 1), mkP(B, TOK, T0 + 20000, 'buy', 100)],
    };
    const r = C.computeWalletHistoryQuality({
      walletTicks,
      getTokenTicks: (tok) => series[tok] || null,
      getTokenCategory: () => null,
      asOfMs: ASOF,
      currentTokenAddress: TOK,
    });
    assert.strictEqual(r.tokens, 1); // 仅 H1（当前代币与 asOf 后买入不计）
    assert.strictEqual(r.counted, 1);
    assert.strictEqual(r.score, 1); // 只看到 2x（asOf 后 10x 不算）
  });

  await checkAsync('F4 outlier 价格跳过 + price_usd 缺失回落 price_bnb', async () => {
    const H1 = '0xaaaa000000000000000000000000000000000001';
    const buyT = { ...mkP(A, H1, T0 + 10000, 'buy', 0), price_usd: 0, price_bnb: 1e-8 };
    const t2 = { ...mkP(B, H1, T0 + 15000, 'buy', 0), price_usd: 0, price_bnb: 5e-8 };
    const badOut = { ...mkP(B, H1, T0 + 20000, 'buy', 0), price_usd: 0, price_bnb: 1e-6, price_outlier: true };
    const r = C.computeWalletHistoryQuality({
      walletTicks: [buyT],
      getTokenTicks: (tok) => tok === H1 ? [buyT, t2, badOut] : null,
      getTokenCategory: () => null,
      asOfMs: ASOF,
      currentTokenAddress: TOK,
    });
    assert.strictEqual(r.counted, 1);
    assert.strictEqual(r.score, 2.322); // log2(5)，outlier 1e-6 不计
  });

  await checkAsync('F5 配置校验与 disabled 形状', async () => {
    assert.throws(() => C.resolveConvictionConfig({ walletHistory: { excludeCategories: 'wash' } }), /excludeCategories 非法/);
    assert.throws(() => C.resolveConvictionConfig({ walletHistory: { excludeCategories: [''] } }), /excludeCategories 非法/);
    const r = C.computeWalletHistoryQuality({
      walletTicks: [mkP(A, '0xaaaa000000000000000000000000000000000001', T0 + 1000, 'buy', 1)],
      getTokenTicks: () => null,
      getTokenCategory: () => null,
      asOfMs: ASOF,
      currentTokenAddress: TOK,
      config: { walletHistory: { enabled: false } },
    });
    assert.strictEqual(r.available, false);
    assert.strictEqual(r.reason, 'disabled');
    const rNoTicks = C.computeWalletHistoryQuality({ walletTicks: [], getTokenTicks: () => null, asOfMs: ASOF });
    assert.strictEqual(rNoTicks.available, false);
    assert.strictEqual(rNoTicks.reason, 'no_wallet_ticks');
  });

  await checkAsync('F6 aggregateWalletHistoryQuality：净持仓加权 / top3 / holdersWithHistory', async () => {
    const agg = C.aggregateWalletHistoryQuality([
      { netTokens: 100, score: 10, counted: 1 },
      { netTokens: 100, score: 0, counted: 0 },
      { netTokens: 100, score: 5, counted: 2 },
      { netTokens: 100, score: 1, counted: 1 },
    ]);
    assert.strictEqual(agg.score, 4); // (10+0+5+1)/4
    assert.strictEqual(agg.top3Score, 5); // (10+0+5)/3
    assert.strictEqual(agg.holderCount, 4);
    assert.strictEqual(agg.holdersWithHistory, 3);
  });

  await checkAsync('F7 服务端到端：历史 token 计入 walletHistory，快照含新键', async () => {
    const OTHER = '0x8888888888888888888888888888888888888888';
    const svc = new TPA.TpaGateService({}, {});
    svc._getClient = () => throwingClient;
    svc.setWalletTicksIndex([
      mkP(A, OTHER, T0 + 10000, 'buy', 1, 0.5, 1000),
      mkP(B, OTHER, T0 + 20000, 'buy', 5, 0.2, 100), // 该 token 最高价 5
      mkP(A, TOK, T0 + 50000, 'buy', 1, 0.5, 1000),
    ]);
    svc._tokenProfileCache.set(TOK, null);
    svc._tokenProfileCache.set(OTHER, { category: 'normal', flashCrashPeriod: null, firstTickTime: null, classifiedAtMs: null, categoryVisibleAtMs: null });
    const faState = { _walletNetTokens: new Map([[A, 1000]]), _walletRoutedBuyBnb: new Map(), creatorAddress: null, totalSupply: 1e9, totalBuyTokens: 1000, totalSellTokens: 0 };
    const r = await svc.evaluate({ tokenAddress: TOK, faState, asOfMs: ASOF });
    assert.strictEqual(r.status, 'assessed');
    assert.strictEqual(r.walletHistory.available, true);
    assert.strictEqual(r.walletHistory.score, 2.322); // A 历史只买 OTHER：1→5x
    assert.strictEqual(r.walletHistory.top3Score, 2.322);
    assert.strictEqual(r.walletHistory.holdersWithHistory, 1);
    const snap = TPA.buildTpaFactorsSnapshot(r);
    assert.strictEqual(snap.TPAPre_walletHistoryScore, 2.322);
    assert.strictEqual(snap.TPAPre_walletHistoryTop3Score, 2.322);
    assert.strictEqual(snap.TPAPre_walletHistoryHolders, 1);
  });

  console.log(`\n${fail === 0 ? '✅' : '❌'} TPA conviction-v1 单测：${pass} 通过, ${fail} 失败`);
  if (fail > 0) process.exit(1);
})();
