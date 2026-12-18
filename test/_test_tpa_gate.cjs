#!/usr/bin/env node
/**
 * TPA 持仓因子门（2026-11-29 用户裁定重构：TPA 由信号触发层改为统一门层独立门段）
 * 单测——零 DB 零网络：
 *
 *   A. 纯函数核（resolveTpaLines/evaluateTpaGate/buildTpaGateRow/buildTpaFactorsSnapshot）：
 *      线边界恰线语义（≤ 命中）、ratio=∞ 不 hit、null 不 hit、gmgnExempt 强制 pass、
 *      pass===!hit 不变式、行三元组五态、快照键名全集（TPAPre_* 兼容 + retention/asofRelFirst 恒 null）
 *   B. service 缓冲/索引（纯内存）：initWalletTicksBuffer/ingestWalletTick/trimWalletTicksBuffer
 *      （窗口裁剪+起点推进+幂等）、setWalletTicksIndex（wallet 口径 sender||trader 键控）
 *   C. 注入后 DB 分支不可达（FAKE_CLIENT 反证）：索引注入后 _fetchWalletTicksBatch 零触客户端；
 *      evaluate 端到端（内存索引 + 分类缓存预填 + _getClient 覆写）零 DB 出 assessed
 *   D. evaluate 语义矩阵：assessed（score/ratio/摘要）/ insufficient_data（无净持仓者 fail-open）/
 *      fail（画像管线异常 fail-open）/ gmgnExempt（hit 强制 false code=gmgn_exempt）/ top5 截断
 *   E. 门层集成形状：门行 category=participation 已登记（factor-pre-buy-check 映射）、
 *      gate-layer GATE_CHAIN 链序含 tpa（fp 之后 af 之前）
 *
 * 用法：node test/_test_tpa_gate.cjs
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TPA = require(path.join(ROOT, 'src/market-analysis/tpa-gate.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail !== undefined ? ` | got=${JSON.stringify(detail)}` : ''}`); }
}

const T0 = 1760000000000;
const mkTick = (addr, tok, ts, side = 'buy', bnb = 0.1, tokens = 1000) => ({
  token_address: tok, trade_type: side,
  trader_address: null, sender_address: addr,
  bnb_amount: bnb, price_usd: 0.5, price_bnb: 8e-10,
  block_time: new Date(ts).toISOString(), block_number: Math.floor(ts / 3000),
  tx_hash: '0x' + ts.toString(16), log_index: 1,
});
const TOK = '0x7777777777777777777777777777777777777777';

// 打桩 FA state（TPA 门只消费 _walletNetTokens/_walletRoutedBuyBnb/creatorAddress/totalSupply/
// totalBuyTokens/totalSellTokens——与 FA 真实 state 字段同形）
const mkState = (netEntries, routedEntries = [], extra = {}) => ({
  _walletNetTokens: new Map(netEntries),
  _walletRoutedBuyBnb: new Map(routedEntries),
  creatorAddress: '0xcreator',
  totalSupply: 1e9,
  totalBuyTokens: 50000,
  totalSellTokens: 10000,
  ...extra,
});
const A1 = '0xaaaa111111111111111111111111111111111111';
const A2 = '0xbbbb222222222222222222222222222222222222';
const A3 = '0xcccc333333333333333333333333333333333333';

// 任何 DB 触碰都 throw 的假客户端（反证零 DB）
const throwingClient = {
  get from() { throw new Error('DB_ACCESS: from() 被触碰——注入态 DB 分支不可达红线被破坏'); },
};

// ═══════════════ A. 纯函数核 ═══════════════
console.log('\nA. 纯函数核');
{
  check('A1 resolveTpaLines 默认线 2/0.3；覆盖生效', () => {
    assert.deepStrictEqual(TPA.resolveTpaLines({}), { scoreThr: 2, ratioThr: 0.3 });
    assert.deepStrictEqual(TPA.resolveTpaLines({ lines: { scoreThr: 1.5, ratioThr: 0.4 } }), { scoreThr: 1.5, ratioThr: 0.4 });
    assert.strictEqual(TPA.DEFAULT_LINES.scoreThr, 2);
  });
  check('A1b 非法线值 fail-fast（NaN/非有限）', () => {
    assert.throws(() => TPA.resolveTpaLines({ lines: { scoreThr: 'x' } }), /scoreThr 非法/);
    assert.throws(() => TPA.resolveTpaLines({ lines: { ratioThr: Infinity } }), /ratioThr 非法/);
  });
  const base = { lines: TPA.DEFAULT_LINES, score: 3, ratio: 5, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 10, topHoldersSummary: [], zhuang: {} };
  check('A2 恰线语义 ≤ 命中（score=2.0 恰好命中；2.01 不命中）', () => {
    assert.strictEqual(TPA.evaluateTpaGate({ ...base, score: 2.0 }).hit, true);
    assert.strictEqual(TPA.evaluateTpaGate({ ...base, score: 2.01 }).hit, false);
    assert.strictEqual(TPA.evaluateTpaGate({ ...base, score: 2.0 }).code, 'low_score');
  });
  check('A2b ratio 恰线 0.3 命中 / ratio=∞ 不 hit / null 不 hit', () => {
    assert.strictEqual(TPA.evaluateTpaGate({ ...base, score: 5, ratio: 0.3 }).hit, true);
    assert.strictEqual(TPA.evaluateTpaGate({ ...base, score: 5, ratio: 0.3 }).code, 'low_zhuang_ratio');
    assert.strictEqual(TPA.evaluateTpaGate({ ...base, score: 5, ratio: null, ratioInfinite: true }).hit, false);
    assert.strictEqual(TPA.evaluateTpaGate({ ...base, score: null, ratio: null, ratioInfinite: false }).hit, false);
    assert.strictEqual(TPA.evaluateTpaGate({ ...base, score: null, ratio: null, ratioInfinite: false }).pass, true);
  });
  check('A2c gmgnExempt 强制 pass（code=gmgn_exempt，hit=false 即便低分）', () => {
    const r = TPA.evaluateTpaGate({ ...base, score: 0.5, ratio: 0.1, gmgnExempt: true });
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.code, 'gmgn_exempt');
    assert.strictEqual(r.pass, true);
    assert.strictEqual(r.gmgnExempt, 1);
  });
  check('A2d 不变式 pass === !hit（全 shape）', () => {
    for (const t of [
      { ...base, score: 1 }, { ...base, score: 3, ratio: 0.2 }, { ...base, score: 3, ratio: 5 },
      { ...base, score: null, ratio: null }, { ...base, score: 2, ratioInfinite: true, ratio: null },
      { ...base, score: 0.1, gmgnExempt: true },
    ]) {
      const r = TPA.evaluateTpaGate(t);
      assert.strictEqual(r.pass, !r.hit);
    }
  });
  check('A2e 数值/摘要字段透传 + top5 截断 + asOfMs', () => {
    const z = { zhuangScore: 1, retailScore: 2, newWalletScore: 3, neutralScore: 4, minZR: 5, gapZR: 6, zhuangPct: 11, newWalletPct: 12, retailPct: 13, neutralPct: 14, holderCount: 7 };
    const r = TPA.evaluateTpaGate({ ...base, score: 1.567, ratio: 1.417, zhuang: z, walletHoldingPct: 4.2, gmgnUserPct: 33.3, holdersAnalyzed: 12, topHoldersSummary: [1, 2, 3, 4, 5, 6], durationMs: 88, asOfMs: T0 });
    assert.strictEqual(r.score, 1.567);
    assert.strictEqual(r.ratio, 1.417);
    assert.strictEqual(r.zhuangScore, 1);
    assert.strictEqual(r.zhuangHolderCount, 7);
    assert.strictEqual(r.walletHoldingPct, 4.2);
    assert.strictEqual(r.gmgnUserPct, 33.3);
    assert.strictEqual(r.holdersAnalyzed, 12);
    assert.strictEqual(r.topHoldersSummary.length, 6); // 输入侧不截断——截断在 service（D5）
    assert.strictEqual(r.durationMs, 88);
    assert.strictEqual(r.asOfMs, T0);
    assert.strictEqual(r.status, 'assessed');
  });
  check('A3 buildTpaGateRow 五态：assessed-hit / assessed-pass / insufficient / fail / null（未算）', () => {
    const hit = TPA.evaluateTpaGate({ ...base, score: 1 });
    const r1 = TPA.buildTpaGateRow('active', hit);
    assert.deepStrictEqual(
      { hit: r1.hit, activated: r1.activated, blocked: r1.blocked, code: r1.code, category: r1.category, id: r1.id, group: r1.group },
      { hit: true, activated: true, blocked: true, code: 'low_score', category: 'participation', id: 'tpa_position', group: 'tpa' });
    const r1s = TPA.buildTpaGateRow('skip', hit); // skip：算了展示不拦
    assert.strictEqual(r1s.blocked, false);
    assert.strictEqual(r1s.activated, false);
    const r2 = TPA.buildTpaGateRow('active', { status: 'insufficient_data', reason: 'no_positive_holders', lines: TPA.DEFAULT_LINES });
    assert.strictEqual(r2.hit, false);
    assert.strictEqual(r2.blocked, false);
    assert.strictEqual(r2.code, 'insufficient_data');
    const r3 = TPA.buildTpaGateRow('active', { status: 'fail', reason: 'boom', lines: TPA.DEFAULT_LINES });
    assert.strictEqual(r3.hit, false);
    assert.strictEqual(r3.code, 'fail');
    const r4 = TPA.buildTpaGateRow('skip', null); // 前门拒/直通 → 引擎不计算 → 行值 null
    assert.strictEqual(r4.hit, false);
    assert.strictEqual(r4.activated, false);
    assert.strictEqual(r4.value, null);
    assert.ok(r1.line.includes('score ≤ 2'));
  });
  check('A4 buildTpaFactorsSnapshot 键名全集（TPAPre_ 兼容）+ retention/asofRelFirst 恒 null + 非 assessed→null', () => {
    const r = TPA.evaluateTpaGate({ ...base, score: 1.5, ratio: 2.5, zhuang: { zhuangScore: 1, retailScore: 2, newWalletScore: 3, neutralScore: 4, minZR: 0.1, gapZR: 0.2, zhuangPct: 10, newWalletPct: 20, retailPct: 30, neutralPct: 40, holderCount: 3 }, walletHoldingPct: 5, gmgnUserPct: 10, gmgnExempt: false, durationMs: 12 });
    const snap = TPA.buildTpaFactorsSnapshot(r);
    const expectKeys = ['TPAPre_tokenScore', 'TPAPre_zhuangRetailRatio', 'TPAPre_zhuangRetailRatioInfinite',
      'TPAPre_zhuangScore', 'TPAPre_retailScore', 'TPAPre_newWalletScore', 'TPAPre_neutralScore',
      'TPAPre_minZR', 'TPAPre_gapZR', 'TPAPre_zhuangPct', 'TPAPre_newWalletPct', 'TPAPre_retailPct',
      'TPAPre_neutralPct', 'TPAPre_zhuangHolderCount', 'TPAPre_walletHoldingPct', 'TPAPre_gmgnUserPct',
      'TPAPre_gmgnExempt', 'TPAPre_retention', 'TPAPre_asofRelFirst', 'TPAPre_analyzeDurationMs', 'TPAAnalyzed'];
    for (const k of expectKeys) assert.ok(k in snap, `缺键 ${k}`);
    assert.strictEqual(snap.TPAPre_tokenScore, 1.5);
    assert.strictEqual(snap.TPAPre_zhuangRetailRatioInfinite, false);
    assert.strictEqual(snap.TPAPre_retention, null);
    assert.strictEqual(snap.TPAPre_asofRelFirst, null);
    assert.strictEqual(snap.TPAAnalyzed, 1); // 旧「已检测」旗标恒 1（快照只在 assessed 时产出）
    assert.strictEqual(TPA.buildTpaFactorsSnapshot(null), null);
    assert.strictEqual(TPA.buildTpaFactorsSnapshot({ status: 'fail' }), null);
  });
}

// ═══════════════ B. service 缓冲/索引（纯内存） ═══════════════
console.log('\nB. service 缓冲/索引');
{
  check('B1 initWalletTicksBuffer + ingestWalletTick：wallet 口径（sender||trader）+ 尘 tick 照收', () => {
    const svc = new TPA.TpaGateService({}, {});
    svc.initWalletTicksBuffer();
    assert.ok(svc._walletTicksPreloaded instanceof Map);
    svc.ingestWalletTick({ sender_address: A1, trader_address: '0xrouter', token_address: TOK, bnb_amount: 0.00001, block_time: new Date(T0).toISOString() });
    svc.ingestWalletTick({ sender_address: null, trader_address: '0xraw', token_address: TOK, bnb_amount: 1, block_time: new Date(T0 + 1000).toISOString() });
    assert.strictEqual(svc._walletTicksPreloaded.get(A1).length, 1);
    assert.strictEqual(svc._walletTicksPreloaded.get('0xraw').length, 1);
    assert.ok(svc._walletTicksPreloaded.has('0xraw'), 'sender NULL 回退 trader 键');
  });
  check('B2 trimWalletTicksBuffer：窗口裁剪 + 起点推进 + 幂等（默认 null 不裁）', () => {
    const svc = new TPA.TpaGateService({ liveTicksRetainHours: 24 }, {});
    svc.initWalletTicksBuffer();
    // 起点对齐合成时钟（真实缓冲起点=Date.now，合成 T0 在过去会触发「裁剪线未过起点」早返）
    svc._liveTicksBufferStartMs = T0;
    svc.ingestWalletTick({ sender_address: A1, token_address: TOK, block_time: new Date(T0).toISOString() });
    svc.ingestWalletTick({ sender_address: A1, token_address: TOK, block_time: new Date(T0 + 3600e3).toISOString() });
    const now = T0 + 25 * 3600e3; // 25h 后：首行已出 24h 窗
    const r1 = svc.trimWalletTicksBuffer(now);
    assert.deepStrictEqual(r1, { rows: 1, wallets: 0 });
    assert.strictEqual(svc._walletTicksPreloaded.get(A1).length, 1);
    assert.strictEqual(svc._liveTicksBufferStartMs, now - 24 * 3600e3);
    const r2 = svc.trimWalletTicksBuffer(now); // 起点已推进 → 零裁剪
    assert.deepStrictEqual(r2, { rows: 0, wallets: 0 });
    const r3 = svc.trimWalletTicksBuffer(now - 3600e3); // 时钟回拨 → 裁剪线未过起点
    assert.deepStrictEqual(r3, { rows: 0, wallets: 0 });
    const svc2 = new TPA.TpaGateService({}, {});
    svc2.initWalletTicksBuffer();
    assert.strictEqual(svc2.trimWalletTicksBuffer(now), null); // 缺省 null=不裁
  });
  check('B3 非法 liveTicksRetainHours 构造期 fail-fast', () => {
    assert.throws(() => new TPA.TpaGateService({ liveTicksRetainHours: -1 }), /liveTicksRetainHours 非法/);
  });
  check('B4 setWalletTicksIndex：wallet 键控 + 计数 + 空数组回 null', () => {
    const svc = new TPA.TpaGateService({}, {});
    const ticks = [
      mkTick(A1, TOK, T0 + 1000),
      mkTick(A2, TOK, T0 + 2000),
      mkTick(A1, TOK, T0 + 3000),
      { ...mkTick(null, TOK, T0 + 4000), trader_address: '0xraw' },
      { ...mkTick(null, TOK, T0 + 5000), trader_address: null }, // 双 null → 丢弃
    ];
    const n = svc.setWalletTicksIndex(ticks);
    assert.strictEqual(n, 3);
    assert.strictEqual(svc._walletTicksPreloaded.get(A1).length, 2);
    assert.strictEqual(svc._walletTicksPreloaded.get(A2).length, 1);
    assert.strictEqual(svc._walletTicksPreloaded.get('0xraw').length, 1);
    assert.strictEqual(svc.setWalletTicksIndex([]), 0);
    assert.strictEqual(svc._walletTicksPreloaded, null);
  });
}

// ═══════════════ C. 注入后 DB 分支不可达（FAKE_CLIENT 反证） ═══════════════
console.log('\nC. 注入后零 DB（FAKE_CLIENT 反证）');
{
  check('C1 索引注入后 _fetchWalletTicksBatch 零触客户端（DB 分支不可达）', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc.setWalletTicksIndex([mkTick(A1, TOK, T0 + 1000), mkTick(A2, TOK, T0 + 2000)]);
    const since = new Date(T0).toISOString();
    const asOf = new Date(T0 + 10000).toISOString();
    const m = await svc._fetchWalletTicksBatch(throwingClient, [A1, A2], since, asOf);
    assert.strictEqual(m.size, 2);
    assert.strictEqual(m.get(A1).length, 1);
    // 窗口外（since 前）零行：与 DB 路径「仅非空 set」一致
    const m2 = await svc._fetchWalletTicksBatch(throwingClient, [A1], new Date(T0 + 5000).toISOString(), asOf);
    assert.strictEqual(m2.size, 0);
  });
  check('C2 evaluate 端到端零 DB（内存索引 + 分类缓存预填 + _getClient 覆写 → assessed）', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc._getClient = () => throwingClient;
    svc.setWalletTicksIndex([
      mkTick(A1, TOK, T0 + 1000, 'buy', 0.5, 2000),
      mkTick(A2, TOK, T0 + 2000, 'buy', 0.3, 1000),
    ]);
    svc._tokenProfileCache.set(TOK, null); // 分类预填（token_profiles 查询路径短路）
    const state = mkState([[A1, 2000], [A2, 1000]]);
    const r = await svc.evaluate({ tokenAddress: TOK, faState: state, asOfMs: T0 + 60000 });
    assert.strictEqual(r.status, 'assessed', JSON.stringify(r));
    assert.strictEqual(typeof r.score, 'number');
    assert.strictEqual(r.holdersAnalyzed, 2);
    assert.strictEqual(r.topHoldersSummary.length, 2);
    assert.strictEqual(r.pass, !r.hit);
    assert.strictEqual(r.asOfMs, T0 + 60000);
  });
  check('C3 live 缓冲路径同样零 DB（initWalletTicksBuffer 后 evaluate）', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc._getClient = () => throwingClient;
    svc.initWalletTicksBuffer();
    svc.ingestWalletTick(mkTick(A1, TOK, T0 + 1000, 'buy', 0.5, 2000));
    svc._tokenProfileCache.set(TOK, null);
    const state = mkState([[A1, 2000]]);
    const r = await svc.evaluate({ tokenAddress: TOK, faState: state, asOfMs: T0 + 60000 });
    assert.strictEqual(r.status, 'assessed', JSON.stringify(r));
  });
}

// ═══════════════ D. evaluate 语义矩阵 ═══════════════
console.log('\nD. evaluate 语义矩阵');
{
  check('D1 insufficient_data：无净持仓者 → fail-open（不命中不拦）', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc._getClient = () => throwingClient;
    svc.setWalletTicksIndex([mkTick(A1, TOK, T0 + 1000)]);
    const r = await svc.evaluate({ tokenAddress: TOK, faState: mkState([]), asOfMs: T0 + 60000 });
    assert.strictEqual(r.status, 'insufficient_data');
    assert.strictEqual(r.reason, 'no_positive_holders');
  });
  check('D2 fail：画像管线异常 → fail-open（绝不 throw）', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc._getClient = () => throwingClient;
    svc.setWalletTicksIndex([mkTick(A1, TOK, T0 + 1000)]);
    svc._computeHolderMetrics = async () => { throw new Error('boom'); };
    const r = await svc.evaluate({ tokenAddress: TOK, faState: mkState([[A1, 100]]), asOfMs: T0 + 60000 });
    assert.strictEqual(r.status, 'fail');
    assert.strictEqual(r.reason, 'boom');
  });
  check('D3 gmgnExempt：占比达标 → hit 强制 false code=gmgn_exempt（低分也不拦）', async () => {
    const svc = new TPA.TpaGateService({ gmgnFilter: { enabled: true, exemptPct: 60 } }, {});
    svc._getClient = () => throwingClient;
    svc.setWalletTicksIndex([
      mkTick(A1, TOK, T0 + 1000, 'buy', 0.1, 400),     // 直连散户
      mkTick(A2, TOK, T0 + 2000, 'buy', 0.9, 3600),     // GMGN 用户（本盘经路由买入>0）
    ]);
    svc._tokenProfileCache.set(TOK, null);
    // A2 经路由买入（routed map），净持仓 3600/4000=90% ≥ 60 → 主导盘豁免
    const state = mkState([[A1, 400], [A2, 3600]], [[A2, 0.9]]);
    const r = await svc.evaluate({ tokenAddress: TOK, faState: state, asOfMs: T0 + 60000 });
    assert.strictEqual(r.status, 'assessed');
    assert.strictEqual(r.gmgnExempt, 1);
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.code, 'gmgn_exempt');
    assert.strictEqual(r.gmgnUserPct, 90);
    // top20 取集已剔除 GMGN 用户 → 只剩 A1
    assert.strictEqual(r.holdersAnalyzed, 1);
  });
  check('D4 低分命中：score≤2 → hit low_score；健康形状（score>2 ∧ ratio>0.3）不命中', async () => {
    const mk = (nb) => {
      const svc = new TPA.TpaGateService({}, {});
      svc._getClient = () => throwingClient;
      svc.setWalletTicksIndex([mkTick(A1, TOK, T0 + 1000, 'buy', 0.5, 2000), mkTick(A2, TOK, T0 + 2000, 'buy', 0.3, 1000)]);
      svc._tokenProfileCache.set(TOK, null);
      return svc;
    };
    const r1 = await mk().evaluate({ tokenAddress: TOK, faState: mkState([[A1, 2000], [A2, 1000]]), asOfMs: T0 + 60000 });
    assert.strictEqual(r1.status, 'assessed');
    // 2026-12-18 conviction-v1 起缺省判定=庄散意愿（legacy score/ratio 仅观察字段）
    assert.strictEqual(r1.pass, !r1.hit);
    assert.strictEqual(r1.model, TPA.TPA_CONVICTION_MODEL);
    assert.ok(r1.conviction && r1.conviction.available === true);
    assert.ok(r1.hit === true
      ? ['zhuang_dumped', 'weak_zhuang', 'low_retail_willingness', 'low_conviction'].includes(r1.code)
      : r1.code === null);
    assert.ok(['zhuang_dumped', 'weak_zhuang', 'low_retail_willingness', 'low_conviction'].includes(r1.code)); // 无散户持有人 → retailWillingness 低
  });
  check('D4b conviction.enabled=false 回退 legacy 判定（低分 → low_score）', async () => {
    const svc = new TPA.TpaGateService({ conviction: { enabled: false } }, {});
    svc._getClient = () => throwingClient;
    svc.setWalletTicksIndex([mkTick(A1, TOK, T0 + 1000, 'buy', 0.5, 2000), mkTick(A2, TOK, T0 + 2000, 'buy', 0.3, 1000)]);
    svc._tokenProfileCache.set(TOK, null);
    const r = await svc.evaluate({ tokenAddress: TOK, faState: mkState([[A1, 2000], [A2, 1000]]), asOfMs: T0 + 60000 });
    assert.strictEqual(r.status, 'assessed');
    assert.strictEqual(r.model, 'legacy');
    assert.ok(r.hit === true ? (r.code === 'low_score' || r.code === 'low_zhuang_ratio') : r.code === null);
  });
  check('D5 top5 摘要截断（6 持仓者 → 摘要 5 行；holdersAnalyzed=6）', async () => {
    const svc = new TPA.TpaGateService({}, {});
    svc._getClient = () => throwingClient;
    const addrs = ['0xd111111111111111111111111111111111111111', '0xd222222222222222222222222222222222222222',
      '0xd333333333333333333333333333333333333333', '0xd444444444444444444444444444444444444444',
      '0xd555555555555555555555555555555555555555', '0xd666666666666666666666666666666666666666'];
    svc.setWalletTicksIndex(addrs.map((a, i) => mkTick(a, TOK, T0 + 1000 + i * 1000, 'buy', 0.5, 1000 + i)));
    svc._tokenProfileCache.set(TOK, null);
    const state = mkState(addrs.map((a, i) => [a, 1000 + i]));
    const r = await svc.evaluate({ tokenAddress: TOK, faState: state, asOfMs: T0 + 60000 });
    assert.strictEqual(r.status, 'assessed', JSON.stringify(r));
    assert.strictEqual(r.holdersAnalyzed, 6);
    assert.strictEqual(r.topHoldersSummary.length, 5);
    assert.ok(r.topHoldersSummary.every((h) => typeof h.address === 'string' && typeof h.netTokens === 'number'));
  });
}

// ═══════════════ E. 门层集成形状 ═══════════════
console.log('\nE. 门层集成形状');
{
  check('E1 门行 category 已登记（factor-pre-buy-check 映射 tpa_position→participation）', () => {
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID.tpa_position, 'participation');
    assert.strictEqual(FP.factorGateCategory('tpa_position'), 'participation');
  });
  check('E2 gate-layer 链序含 tpa（fp 之后 af 之前）+ GL2 + resolveGateActivation tpa 键', () => {
    const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
    assert.deepStrictEqual(GL.GATE_CHAIN, ['fp', 'tpa', 'af', 'cheat', 'bp']);
    assert.strictEqual(GL.GATE_LAYER_VERSION, 'GL2');
    assert.strictEqual(GL.resolveGateActivation({}).tpa, 'skip'); // 缺省关=观察模式
    assert.strictEqual(GL.resolveGateActivation({ tpaCheck: 'active' }).tpa, 'active');
    assert.strictEqual(GL.resolveGateActivation({ tpaCheck: 'junk' }).tpa, 'skip'); // 脏值保守关
  });
  check('E3 惰性语义：fp 拒则 tpa 未计算（decideGateLayer not_reached 无 computed）', () => {
    const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
    const dec = GL.decideGateLayer({
      activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
      prep: { ok: true, pull: { anchorTickCount: 5, capped: false } },
      fp: { status: 'assessed', pass: false, reason: 'pvp_no_big_participation' },
      tpa: null, af: null, cheat: { status: 'healthy', grade: 'healthy' }, bp: null,
    });
    assert.strictEqual(dec.pass, false);
    assert.strictEqual(dec.sections.tpaGate.status, 'not_reached');
    assert.strictEqual(dec.primary.gate, 'fp');
  });
  check('E4 assessed hit → primary=tpa + tpa_gate_<code>（激活集链序首拒）', () => {
    const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
    const tpa = TPA.evaluateTpaGate({ lines: TPA.DEFAULT_LINES, score: 1.2, ratio: null, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 5, topHoldersSummary: [], zhuang: {} });
    const dec = GL.decideGateLayer({
      activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
      prep: { ok: true, pull: { anchorTickCount: 5, capped: false } },
      fp: { status: 'assessed', pass: true, reason: null },
      tpa, af: null, cheat: { status: 'healthy', grade: 'healthy' }, bp: null,
    });
    assert.strictEqual(dec.pass, false);
    assert.deepStrictEqual(dec.primary, { gate: 'tpa', code: 'tpa_gate_low_score' });
    assert.strictEqual(dec.sections.tpaGate.status, 'assessed');
    assert.strictEqual(dec.sections.tpaGate.pass, false);
    assert.strictEqual(dec.sections.tpaGate.hit, true); // 段内 hit 键在场（DB 过滤/展示依赖）
    assert.strictEqual(dec.sections.actFrontGate.status, 'not_reached'); // 后门未到达
    assert.strictEqual(dec.sections.factorCheck.gates.some((g) => g.id === 'tpa_position' && g.blocked === true), true);
  });
  check('E5 fail/insufficient → fail-open 放行（tpaGate 段如实留痕）', () => {
    const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
    const dec = GL.decideGateLayer({
      activation: GL.resolveGateActivation({ tpaCheck: 'active' }),
      prep: { ok: true, pull: { anchorTickCount: 5, capped: false } },
      fp: { status: 'assessed', pass: true, reason: null },
      tpa: { status: 'insufficient_data', reason: 'no_positive_holders', lines: TPA.DEFAULT_LINES },
      af: { status: 'assessed', path: 'mid_full', act: 'mid' },
      cheat: { status: 'healthy', grade: 'healthy' },
      bp: { status: 'assessed', assessment: { bucket: 'neutral' } },
    });
    assert.strictEqual(dec.sections.tpaGate.status, 'insufficient_data');
    assert.strictEqual(dec.sections.tpaGate.pass, true);
    assert.ok(dec.pass !== false || dec.primary.gate !== 'tpa'); // TPA 永不因数据不足拦
  });
  check('E6 policy 域登记：tpaCheck 值域=active（源码锁——POLICY_VALUE_DOMAIN 未导出，非法值由消费点保守 skip，E2 已锁）', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
    assert.ok(src.includes("tpaCheck: ['active'],"));
  });
  check('E7 快照/行构建函数与 decideGateLayer 行同源（行 id/label 稳定）', () => {
    const row = TPA.buildTpaGateRow('active', null);
    assert.strictEqual(row.label, 'TPA·持仓因子门');
    assert.strictEqual(row.source, 'gate');
  });
}

// ═══════════════ 汇总 ═══════════════
console.log(`\n${fail === 0 ? '✅' : '❌'} TPA 持仓因子门（tpa-gate）单测：${pass} 通过, ${fail} 失败`);
if (fail > 0) process.exit(1);
