#!/usr/bin/env node
/**
 * 因子过滤门层（T253，2026-11-28 用户裁定三层模型归位）单测——零 DB 零网络
 *
 *   A. FP 纯函数层：全臂恒算 + 门行三元组 hit/activated/blocked
 *      - 决策不变量「结论 === 策略过滤(原始命中)」：对夹具与模糊生成的数百份快照 × 四种
 *        policy，按旧 else-if 链语义重建命中集（独立臂全量 + 链序首命中 + act/tail/famous），
 *        断言 arms/reason 与 filterArmsByClass 参考逐位相等——旧链决策逐位不变的结构性证明
 *      - 不变式：pass === !gates.some(blocked)、blocked ⇒ hit ∧ activated、policy 不改原始判定
 *      - 三元组真值表（cheatOnly / 多码门部分豁免 / 双豁免 / cheatOnly+差集）
 *      - 短路等价守卫（原链不可达的判定抛错=吞；可达=上抛，与旧链同向）
 *      - 上涨趋势值门行形状；GATE_ARM_CODES 与门行 id 集合一致
 *   B. service 层：门层统一取数 prepareGateLayer（纯内存一次取数、零 DB 读、三种短路形状、
 *      共享快照 cheatDerived ≡ cheat 快照 derived 逐位对锁）+ 因子门/BP/活跃度门判定段
 *      （prebuilt ≡ 旧入口；落行开关；arm/trace 透出；旧入口形状不变）
 *   C. 决策核 core/gate-layer.js：四个旧挂点的有效结论逐条转录为基线 legacyDecide，对各门
 *      状态 × 取数状态 × 19 种 policy（11 类型注册表真实 policy + 自定义）的笛卡尔积穷举
 *      对拍——pass / 拒因 / FA 投影 / 落行旗标 / burst 资格 / 四段有效 status 逐位相等
 *      （未到达=旧链段缺席 ↔ 新链 not_reached）；门行全集形状与汇总
 *   D. 引擎编排器 AbstractTradingEngine._gateLayerEvaluate + fpRetry 重评（原型借调 + 真 service
 *      + 内存拉数桩，零 DB）：五段恒在场、各拒因、让位形状、残缺环拒、全豁类型全行未激活、
 *      FA 投影、F6 重评带 policy 反证、续跑零二次取数、落行规则、零 DB 读、两引擎分派源码锁
 *
 * 用法：node test/_test_gate_layer.cjs
 */
'use strict';

const path = require('path');

const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}\n    期望 ${e}\n    实际 ${a}`); }
}
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail !== undefined ? ` | ${JSON.stringify(detail)}` : ''}`); }
}

// ── 2026-12-21 老门清理后：常规臂链只剩 famous 一法（fam_holding）+ holder_trend_loss ──
const POLICIES = [
  { name: '缺省', armClass: null, armExempt: null },
  { name: 'cheatOnly', armClass: 'cheat', armExempt: null },
  { name: '臂差集(thin)', armClass: null, armExempt: ['fam_holding_thin'] },
  { name: 'allow 对倒', armAllow: ['wash_wallet_cluster'], pruneInactiveArms: true },
];

/** 基线快照（全门不中）——各夹具在其上叠加命中键 */
const base = (bd = {}, cd = {}) => ({
  ticks: [{ dt: 400 }],
  wallets: [{ maxBuyBnb: 0.2994 }],
  buyDerived: Object.assign({ activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } }, bd),
  cheatDerived: Object.assign({}, cd),
});
const row = (r, id) => r.gates.find((g) => g.id === id);

/**
 * 对单份快照断言全部不变量（四种 policy）。返回 {fails, hits}。
 */
function invariantFailures(snap, tag) {
  const fails = [];
  const r0 = FP.evaluateFactorPreBuy(snap);
  const ids = r0.gates.map((g) => g.id);
  if (JSON.stringify([...ids].sort()) !== JSON.stringify(Object.keys(FP.GATE_ARM_CODES).sort())) {
    fails.push(`${tag} 门行 id 集 !== GATE_ARM_CODES 键集`);
  }
  const hitCodes = r0.gates.filter((g) => g.hit === true && g.code).map((g) => g.code);
  if (!hitCodes.every((c) => r0.rawHits.includes(c))) fails.push(`${tag} rawHits 漏门行命中码 ${JSON.stringify({ rawHits: r0.rawHits, hitCodes })}`);
  for (const pol of POLICIES) {
    const opts = {};
    if (pol.armClass) opts.armClass = pol.armClass;
    if (pol.armExempt) opts.armExempt = pol.armExempt;
    if (pol.armAllow) { opts.armAllow = pol.armAllow; opts.pruneInactiveArms = true; }
    let r;
    try { r = FP.evaluateFactorPreBuy(snap, opts); }
    catch (e) { fails.push(`${tag} [${pol.name}] 抛错 ${e && e.message}`); continue; }
    if (r.pass !== !r.gates.some((g) => g.blocked)) fails.push(`${tag} [${pol.name}] 不变式破：pass=${r.pass} reason=${r.reason}`);
    if (!r.gates.every((g) => !g.blocked || (g.hit === true && g.activated === true))) fails.push(`${tag} [${pol.name}] blocked 但非 (hit ∧ activated)`);
    if (!r.gates.every((g) => g.source && g.group && typeof g.activated === 'boolean' && typeof g.blocked === 'boolean'
      && (g.hit === true || g.hit === false || g.hit === null))) fails.push(`${tag} [${pol.name}] 门行形状不全`);
    if (r.reason && !r.arms.includes(r.reason)) fails.push(`${tag} [${pol.name}] reason 不在 arms`);
    if (r.pass && r.reason !== null) fails.push(`${tag} [${pol.name}] pass 但 reason 非空`);
    if (!r.pass && r.reason === null) fails.push(`${tag} [${pol.name}] 拒但 reason 空`);
    if (!r.pass && !r.gates.some((g) => g.blocked)) fails.push(`${tag} [${pol.name}] 拒但无 blocked 门行`);
  }
  return { fails, hits: new Set(r0.rawHits) };
}

// ── 模糊快照生成（固定种子）──
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261128);
const rv = (lo, hi) => (rnd() < 0.15 ? null : +(lo + (hi - lo) * rnd()).toFixed(4));
function randSnapshot() {
  const bd = {
    activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 },
    chg30Pct: rv(-40, 40),
    famousTraces: rnd() < 0.7 ? {
      wallets: ['0xf1'], groupBuyBnb: rv(0, 3), groupSellBnb: rv(0, 3),
      famousFollowBnb: rv(0, 0.4), presenceNetBnb: rv(-0.5, 1),
    } : null,
  };
  const cd = { totalBuyBnb: rv(0, 6) };
  return Object.assign(base(bd, cd), { wallets: rnd() < 0.2 ? [] : [{ maxBuyBnb: 0.2994 }] });
}

console.log('A. FP 纯函数层：保留臂恒算 + 门行三元组');
{
  // ── A1 夹具：fam_holding / holder_trend_loss / 显式激活臂 ──
  const famThin = base({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, { totalBuyBnb: 1 });
  const famDump = base({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 }, chg30Pct: -20 }, { totalBuyBnb: 10 });
  for (const [nm, s] of [['famThin', famThin], ['famDump', famDump]]) {
    const r = FP.evaluateFactorPreBuy(s);
    ok(`A1 夹具 ${nm} 前置：确有原始命中（${JSON.stringify(r.rawHits)}）`, r.rawHits.length > 0, r.rawHits);
    const { fails } = invariantFailures(s, `夹具 ${nm}`);
    ok(`A1 夹具 ${nm}：四种 policy 下全部不变量成立（${fails.length} 违反）`, fails.length === 0, fails);
  }

  // ── A2 三元组真值表 ──
  const t = row(FP.evaluateFactorPreBuy(famThin), 'fam_holding');
  check('A2a 缺省 policy：fam_holding 命中 thin → hit/activated/blocked 全 true，code=命中支', [t.hit, t.activated, t.blocked, t.code], [true, true, true, 'fam_holding_thin']);
  const rb = FP.evaluateFactorPreBuy(famThin, { armExempt: ['fam_holding_thin'] });
  const tb = row(rb, 'fam_holding');
  check('A2b 独舞差集（豁免 thin）：thin 命中=hit 真但不拦（blocked 假）、dumping 仍可拦（activated 真）、放行',
    [rb.pass, rb.reason, tb.hit, tb.activated, tb.blocked], [true, null, true, true, false]);
  const rc = FP.evaluateFactorPreBuy(famThin, { armExempt: ['fam_holding_thin', 'fam_holding_dumping'] });
  check('A2c 双豁免：门整体未激活（activated 假），原始命中仍在', [rc.pass, row(rc, 'fam_holding').hit, row(rc, 'fam_holding').activated, row(rc, 'fam_holding').blocked], [true, true, false, false]);
  const rd = FP.evaluateFactorPreBuy(famDump, { armExempt: ['fam_holding_thin'] });
  check('A2d 只豁免 thin、dumping 命中 → 照拦', [rd.pass, rd.reason, row(rd, 'fam_holding').code, row(rd, 'fam_holding').blocked], [false, 'fam_holding_dumping', 'fam_holding_dumping', true]);
  const re = FP.evaluateFactorPreBuy(famThin, { armClass: 'cheat' });
  check('A2e cheatOnly：非作弊类臂 thin=命中·未激活（算了不拦）→ 放行；rawHits 仍含 thin',
    [re.pass, re.reason, row(re, 'fam_holding').hit, row(re, 'fam_holding').activated, row(re, 'fam_holding').blocked, re.rawHits.includes('fam_holding_thin')],
    [true, null, true, false, false, true]);

  // ── A3 holder_trend_loss + 臂序（holder 先于 famous）──
  {
    const both = base({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, { totalBuyBnb: 1 });
    const r = FP.evaluateFactorPreBuy(both, { trendFactors: { holderTrendSlope: -0.06, holderTrendGrowthRatio: -30 } });
    check('A3a holder_trend_loss 与 fam_holding 同中：arms 含两码，拒因走 famous 通道（fam_holding_thin）', [r.pass, r.reason, r.arms], [false, 'fam_holding_thin', ['holder_trend_loss', 'fam_holding_thin']]);
    check('A3b 两门行均 hit/activated/blocked 真（blocking=effArms 含两码）', [row(r, 'holder_trend_loss').hit, row(r, 'holder_trend_loss').activated, row(r, 'holder_trend_loss').blocked, row(r, 'fam_holding').blocked], [true, true, true, true]);
  }

  // ── A4 上涨趋势值门 ──
  const rt = FP.evaluateFactorPreBuy(base(), { trendFactors: { riseLegSec: 4.2, surgeStartSec: null } });
  const trendRows = rt.gates.filter((g) => g.category === 'trend');
  check('A4a 趋势值门 11 行恒在链首、hit=null（未设判据）、activated/blocked 恒 false、source=trigger',
    [trendRows.length, rt.gates.slice(0, 11).every((g) => g.category === 'trend'), trendRows.every((g) => g.hit === null && g.activated === false && g.blocked === false && g.source === 'trigger' && g.group === 'trend' && g.code === null)], [11, true, true]);
  check('A4b 趋势值门取值（继承触发层因子；缺证据 \'-\'）', [trendRows[0].id, trendRows[0].value, trendRows[1].value], ['riseLegSec', '4.2s', '-']);
  check('A4c 趋势值门不进决策：rawHits 不含趋势键、放行（短腿帧另带原始命中码 rise_leg_too_short：hit 真 / activated 假 / blocked 假）', [rt.pass, rt.rawHits.includes('riseLegSec'), rt.rawHits.includes('rise_leg_too_short'), row(rt, 'rise_leg_too_short').hit, row(rt, 'rise_leg_too_short').activated, row(rt, 'rise_leg_too_short').blocked], [true, false, true, true, false, false]);
  check('A4d 不传 trendFactors=零行', FP.evaluateFactorPreBuy(base()).gates.filter((g) => g.category === 'trend').length, 0);

  // ── A5 门 id ↔ 臂码表一致（88 门）──
  const ids = FP.evaluateFactorPreBuy(base()).gates.map((g) => g.id);
  check('A5a GATE_ARM_CODES 键集 === 因子门门行 id 集（91 门）', [ids.length, JSON.stringify([...ids].sort()) === JSON.stringify(Object.keys(FP.GATE_ARM_CODES).sort())], [91, true]);
  check('A5b 已删门 gateActivated 恒 false', [FP.gateActivated('stall_restart', null, null), FP.gateActivated('fam_dom_fall', null, null), FP.gateActivated('pvp', null, null)], [false, false, false]);
  check('A5c T253b 显式激活臂：非 allow 恒不激活；allow 在场才激活', [FP.gateActivated('wash_wallet', null, null), FP.gateActivated('wash_wallet', 'cheat', null), FP.gateActivated('wash_wallet', null, null, ['wash_wallet_cluster'])], [false, false, true]);

  // ── A6 模糊：300 份随机快照 × 四种 policy ──
  const allFails = [];
  const hitCodes = new Set();
  const N = 300;
  for (let i = 0; i < N; i++) {
    const s = randSnapshot();
    let res;
    try { res = invariantFailures(s, `fuzz#${i}`); }
    catch (e) { allFails.push(`fuzz#${i} 抛错 ${e.message}`); continue; }
    for (const f of res.fails) allFails.push(f);
    for (const c of res.hits) hitCodes.add(c);
  }
  ok(`A6 模糊 ${N} 份 × 4 policy：全部不变量成立（${allFails.length} 违反）`, allFails.length === 0, allFails.slice(0, 5));
  ok(`A6b 模糊覆盖：fam_holding 命中样本在场（${[...hitCodes].join(',')}）`, [...hitCodes].some((c) => c === 'fam_holding_thin' || c === 'fam_holding_dumping'), [...hitCodes]);
}

console.log('\nB. service 层：门层统一取数（纯内存零 DB）+ 判定段拆分');
(async () => {
  const { BuyPointCheckService } = require(path.join(ROOT, 'src/market-analysis/BuyPointCheckService.js'));
  const { CheatCheckService } = require(path.join(ROOT, 'src/market-analysis/CheatCheckService.js'));
  const FR = require(path.join(ROOT, 'src/market-analysis/factor-responders.js'));
  const { buildSnapshotFromRows } = require(path.join(ROOT, 'src/market-analysis/cheat-snapshot.js'));
  const T0 = Date.parse('2026-11-25T10:00:00.000Z');
  const at = (dt) => new Date(T0 + dt * 1000).toISOString();
  const w = (n) => '0x' + String(n).padStart(4, '0') + 'aa'.repeat(18);
  const prow = (i, side, bnb, price, o = {}) => ({
    block_time: at(i), block_number: o.block ?? 1000 + Math.floor(i / 3), log_index: o.li ?? i % 3,
    trade_type: side, trader_address: w(o.wallet ?? (i % 10)), sender_address: w(o.wallet ?? (i % 10)),
    bnb_amount: bnb, token_amount: 1e9 * bnb / price, price_bnb: price, price_outlier: false,
    tx_hash: '0xtx' + (o.tx ?? i), quote_token: null,
  });
  // 健康形状（_test_crash_form_gate normalTicks 同款）：六钱包各一笔买 + 三笔稀疏小卖
  const normalTicks = [
    ...[0.22, 0.08, 0.24, 0.09, 0.12, 0.1].map((bnb, k) => prow(k * 2, 'buy', bnb, (1.0 + k * 0.012) * 1e-8, { wallet: 200 + k })),
    ...[[20, 1.05], [30, 1.04], [40, 1.03]].map(([tt, p], k) => prow(tt, 'sell', 0.03, p * 1e-8, { wallet: 260 + k })),
  ];
  // 塞单形状：同块 8 钱包等额买入
  const stuffingTicks = normalTicks.concat([0, 1, 2, 3, 4, 5, 6, 7].map((i) => prow(50 + i, 'buy', 0.05, 1.03e-8, { wallet: 500 + i, block: 1001, li: i })));
  const META = { symbol: 'TST', name: 'Test', platform: 'flap', createdAtMs: T0, creatorAddress: '0xcreator', totalSupply: 1e9 };
  const SILENT = { info() {}, warn() {}, error() {}, debug() {} };
  const neverLlm = async () => { throw new Error('no llm in factor mode'); };
  /** DB 桩：记录 from() 调用的表名与 insert 行（select/eq/order/limit 链最小实现） */
  const mkDb = () => {
    const tables = [], inserts = [];
    const client = {
      from: (t) => {
        tables.push(t);
        const q = { select: () => q, eq: () => q, lte: () => q, order: () => q, limit: async () => ({ data: [], error: null }) };
        q.insert = async (rows) => { inserts.push({ table: t, rows }); return { error: null }; };
        return q;
      },
    };
    return { client, tables, inserts };
  };
  const memPull = (rows, extra = {}) => async () => ({ rows, anchorTickCount: rows.length, capped: false, ...extra });
  const pullOf = (rows, extra) => async () => ({ rows, anchorTickCount: rows.length, capped: false, ...extra });

  // ── B1 prepareGateLayer：纯内存一次取数，零 DB 读 ──
  const db1 = mkDb();
  const bp1 = new BuyPointCheckService({ enabled: true, settleDelayMs: 0, factorCheck: { enabled: true } }, SILENT,
    { dbClient: db1.client, factorMode: true, loadLlm: neverLlm, now: () => T0, arbBotWallets: new Set(), pullTicks: pullOf(normalTicks) });
  const prep = await bp1.prepareGateLayer('0xtok', META, {}, { pullTicks: pullOf(normalTicks) });
  check('B1a prepareGateLayer：ok + 快照/拉数/meta 在场', [prep.ok, prep.token, !!prep.snapshot, prep.pull.anchorTickCount, prep.pull.fromMem, prep.pull.partial], [true, '0xtok', true, normalTicks.length, true, false]);
  check('B1b 门层取数零 DB 读（from() 零调用）', db1.tables, []);
  check('B1c 共享快照的 cheatDerived ≡ buildSnapshotFromRows 同 rows 同 meta 的 derived（逐位）——活跃度门可直接复用',
    JSON.stringify(prep.snapshot.cheatDerived) === JSON.stringify(buildSnapshotFromRows(normalTicks, prep.meta, { capped: false, anchorTickCount: normalTicks.length }).derived), true);
  // 反证：旧入口（非 prebuilt）经 _loadCreateMeta 读 wss_events——门层读 DB 的现状事实
  const legacyFp = await bp1.evaluateFactorPreBuy('0xtok', META, {}, {});
  ok('B1d 反证：旧入口 evaluateFactorPreBuy 会读 wss_events（creator 兜底）——统一门层入口不读', legacyFp.status === 'assessed' && db1.tables.includes('wss_events') && !db1.tables.includes('wss_price_ticks'), db1.tables);

  // ── B2 三种短路形状 ──
  const db2 = mkDb();
  const bp2 = new BuyPointCheckService({ enabled: true, settleDelayMs: 0 }, SILENT,
    { dbClient: db2.client, factorMode: true, loadLlm: neverLlm, now: () => T0, arbBotWallets: new Set() });
  const rAbsent = await bp2.prepareGateLayer('0xtok', META, {}, {});
  const rMiss = await bp2.prepareGateLayer('0xtok', META, {}, { pullTicks: async () => null });
  const rPartial = await bp2.prepareGateLayer('0xtok', META, {}, { pullTicks: pullOf(normalTicks, { partial: true }) });
  const rFew = await bp2.prepareGateLayer('0xtok', META, {}, { pullTicks: pullOf(normalTicks.slice(0, 3)) });
  check('B2a pullTicks 未注入 → insufficient_history/pullTicks_absent（绝不回落 DB）', [rAbsent.ok, rAbsent.status, rAbsent.reason], [false, 'insufficient_history', 'pullTicks_absent']);
  check('B2b 行环无该票 → insufficient_history/ring_miss', [rMiss.ok, rMiss.status, rMiss.reason], [false, 'insufficient_history', 'ring_miss']);
  check('B2c 行环残缺（被清过环又复活，D4）→ insufficient_history/ring_partial', [rPartial.ok, rPartial.status, rPartial.reason, rPartial.anchorTickCount], [false, 'insufficient_history', 'ring_partial', normalTicks.length]);
  check('B2d tick 数不足 minTicks → insufficient_ticks（沿用本服务阈值）', [rFew.ok, rFew.status, rFew.anchorTickCount], [false, 'insufficient_ticks', 3]);
  check('B2e 计数：insufficientHistory ×3 / gateLayerPrepared ×4，全程零 DB', [bp2.stats.insufficientHistory, bp2.stats.gateLayerPrepared, db2.tables], [3, 4, []]);

  // ── B3 因子门判定段：prebuilt 与旧入口同 rows 结论一致 ──
  const preFp = await bp1.evaluateFactorPreBuy('0xtok', META, {}, { prebuilt: prep });
  check('B3 因子门 prebuilt 判定 ≡ 旧入口（pass/reason/arms）且不新增 DB 读',
    [preFp.status, preFp.pass, preFp.reason, preFp.arms, JSON.stringify([preFp.pass, preFp.reason, preFp.arms]) === JSON.stringify([legacyFp.pass, legacyFp.reason, legacyFp.arms]), db1.tables.filter((t) => t === 'wss_events').length],
    ['assessed', true, null, [], true, 1]);

  // ── B4 BP 判定段：塞单门/全门/落行开关 ──
  const db4 = mkDb();
  const bp4 = new BuyPointCheckService({ enabled: true, settleDelayMs: 0 }, SILENT,
    { dbClient: db4.client, factorMode: true, loadLlm: neverLlm, now: () => T0, arbBotWallets: new Set() });
  const prepOK = await bp4.prepareGateLayer('0xtok', META, { signalId: 's1', experimentId: 'e1' }, { pullTicks: pullOf(normalTicks) });
  const prepStuff = await bp4.prepareGateLayer('0xtok', META, { signalId: 's2', experimentId: 'e1' }, { pullTicks: pullOf(stuffingTicks) });
  ok('B4 前置：塞单形状 eqWallets ≥8', prepStuff.snapshot.buyDerived.exactEqualBlockMaxWallets >= 8, prepStuff.snapshot.buyDerived.exactEqualBlockMaxWallets);
  const soClear = await bp4.evaluateFactorBp(prepOK, {}, { stuffingOnly: true });
  const soHit = await bp4.evaluateFactorBp(prepStuff, {}, { stuffingOnly: true });
  check('B4a stuffingOnly：未命中=neutral/policy_stuffing_only、不落行', [soClear.status, soClear.assessment, soClear.policy, db4.inserts.length], ['assessed', { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, 'stuffingOnly', 0]);
  check('B4b stuffingOnly：命中=poor/stuffing_gate（与 _chain 同形）+ 携带塞单锚值', [soHit.assessment.rule, soHit.assessment.bucket, soHit.stuffingEqWallets >= 8], ['stuffing_gate', 'poor', true]);
  const fullClear = await bp4.evaluateFactorBp(prepOK, {}, { writeRow: false });
  const fullHit = await bp4.evaluateFactorBp(prepStuff, {}, { writeRow: false });
  check('B4c 全门（BPF3）：塞单未命中=neutral/gates_passed；命中=poor/stuffing_gate——BPF3 唯一拒因', [fullClear.assessment, fullHit.assessment, fullClear.model], [{ bucket: 'neutral', prob: null, rule: 'gates_passed' }, { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, 'factor@BPF3']);
  check('B4d writeRow=false 不落行；writeRow=true 落一行 buy_point_analyses（model=factor@BPF3、无 participantProfile、signal_id 透传）', [db4.inserts.length, (await bp4.evaluateFactorBp(prepOK, { signalId: 's1', experimentId: 'e1' }, { writeRow: true })).status, db4.inserts.length, db4.inserts[0].table, db4.inserts[0].rows[0].signal_id, db4.inserts[0].rows[0].answers_raw.model, db4.inserts[0].rows[0].snapshot_digest.participantProfile], [0, 'assessed', 1, 'buy_point_analyses', 's1', 'factor@BPF3', null]);
  const bpNoPersist = new BuyPointCheckService({ enabled: true, settleDelayMs: 0, persist: false }, SILENT,
    { dbClient: mkDb().client, factorMode: true, loadLlm: neverLlm, now: () => T0, arbBotWallets: new Set() });
  await bpNoPersist.evaluateFactorBp(prepOK, {}, { writeRow: true });
  check('B4e persist=false（回测隔离）：writeRow=true 也不落行', bpNoPersist.stats.rowsWritten, 0);

  // ── B5 活跃度门判定段：prebuilt ≡ 旧入口 + arm/trace 透出 ──
  const db5 = mkDb();
  const cs = new CheatCheckService({ enabled: true, settleDelayMs: 0 }, SILENT,
    { dbClient: db5.client, factorMode: true, loadLlm: neverLlm, now: () => T0, pullTicks: memPull(normalTicks) });
  const afLegacy = await cs.evaluateActFront('0xtok', META, {}, { anchorMs: 1 });
  const afPre = await cs.evaluateActFront('0xtok', META, {}, { prebuilt: prep });
  const pick = (o) => JSON.stringify({ status: o.status, act: o.act, sbw: o.sbw, wash: o.wash, path: o.path, version: o.version, model: o.model });
  check('B5a 活跃度门 prebuilt ≡ 旧入口（status/act/sbw/wash/path/version/model）——本夹具 AF3 判 low（锚前稀疏小卖）', [pick(afPre) === pick(afLegacy), afLegacy.status, afLegacy.act, afLegacy.path], [true, 'assessed', 'low', 'reject_low']);
  ok('B5b prebuilt 入口多带 arm（命中臂名）与 trace（判序数值锚）', typeof afPre.arm === 'string' && afPre.arm.length > 0 && afPre.trace && typeof afPre.trace === 'object', { arm: afPre.arm, trace: afPre.trace });
  check('B5c 旧入口形状不变（无 arm/trace 键——G1 深比较锁）', ['arm' in afLegacy, 'trace' in afLegacy], [false, false]);
  const afFew = await cs.evaluateActFront('0xtok', META, {}, { prebuilt: await bp2.prepareGateLayer('0xtok', META, {}, { pullTicks: pullOf(normalTicks.slice(0, 9)) }) });
  const db5b = mkDb();
  const csFew = new CheatCheckService({ enabled: true, settleDelayMs: 0, minTicks: 20 }, SILENT, { dbClient: db5b.client, factorMode: true, loadLlm: neverLlm, now: () => T0, arbBotWallets: new Set() });
  const afFew20 = await csFew.evaluateActFront('0xtok', META, {}, { prebuilt: prep });
  check('B5d minTicks 预门用 cheat 服务自身阈值（与 BP 服务各自阈值作用于同一锚计数）：不足=fail_open', [afFew.status, afFew.path ?? null, afFew20.status, afFew20.path], ['assessed', 'reject_low', 'insufficient_ticks', undefined]);

  // ── B6 应答器形状 ──
  check('B6a judgeActFrontFactor(null) 四键（旧形状）', FR.judgeActFrontFactor(null), { act: null, sbw: null, wash: null, model: 'factor@AF3' });
  check('B6b judgeActFrontFactorFull(null) 六键', FR.judgeActFrontFactorFull(null), { act: null, sbw: null, wash: null, arm: null, trace: null, model: 'factor@AF3' });
  const full = FR.judgeActFrontFactorFull({ derived: prep.snapshot.cheatDerived });
  const four = FR.judgeActFrontFactor({ derived: prep.snapshot.cheatDerived });
  check('B6c 同一判定：四键版 ≡ 全文版取四键', [four.act === full.act && four.sbw === full.sbw && four.model === full.model, typeof full.arm, typeof full.trace], [true, 'string', 'object']);

console.log('\nC. 决策核 gate-layer.js：与旧门链有效结论穷举对拍');
{
  const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
  const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));

  // ── 旧门链决策转录（基线）：逐字对照 AbstractTradingEngine 四挂点的有效结论 ──
  // 口径：各门自取数在单快照前提下用同一份取数结果代表；取数失败的新形状
  // （insufficient_history / error）旧链无对应——FP/AF 按 fail-open、BP 按 fail-closed 映射
  const AF_REJECT = new Set(['reject_low', 'reject_ultra', 'reject_wash']);
  const AF_SKIP = new Set(['burst_exempt', 'restart_exempt', 'high_skip']);
  function legacyDecide(st) {
    const pol = st.policy || {};
    const prep = st.prep || { status: 'insufficient_history', reason: 'pullTicks_absent', anchorTickCount: 0 };
    const prepOk = prep.ok === true;
    const fp = prepOk ? st.fp : null;
    const af = prepOk ? st.af : null;
    const cheat = st.cheat;
    const bp = prepOk ? st.bp : null;
    const out = { pass: true, code: null, proj: null, writeBp: false, t189: false, st: {} };
    let fpPass = true;
    // _factorGateEvaluate
    // T253b armed：skip+factorCheckArmActivate 非空 → 决策走 assessed（只拦显式激活臂）
    if (pol.factorCheckArms === 'skip' && !(Array.isArray(pol.factorCheckArmActivate) && pol.factorCheckArmActivate.length)) out.st.fp = 'policy_pass';
    else {
      const res = prepOk ? fp : { status: prep.status };
      out.st.fp = res.status;
      if (res.status === 'assessed') {
        fpPass = res.pass === true;
        out.proj = { blocked: fpPass ? 0 : 1, reason: res.reason };
        if (!fpPass) out.code = `factor_gate_${res.reason}`;
      }
    }
    // _actFrontGateEvaluate（模块在场；段缺席=未到达）
    let afPass = true;
    let skipCheat = false;
    if (!fpPass) out.st.af = 'ABSENT';
    else if (pol.actFront === 'pass') out.st.af = 'policy_pass';
    else {
      const res = prepOk ? af : { status: prep.status };
      out.st.af = res.status;
      if (res.status === 'assessed') {
        if (AF_REJECT.has(res.path)) { afPass = false; out.code = `act_front_${res.path.replace('reject_', '')}`; }
        skipCheat = AF_SKIP.has(res.path);
      }
    }
    // _cheatGateEvaluateBinary → _cheatGateFactorEvaluate（因子代 per-signal）
    let cheatPass = true;
    if (!(fpPass && afPass)) out.st.cheat = 'ABSENT';
    else if (pol.cheatCheck === 'skip') out.st.cheat = 'policy_pass';
    else if (skipCheat) out.st.cheat = 'skipped_by_act_front';
    else {
      out.st.cheat = cheat ? cheat.status : 'unknown';
      if (cheat && (cheat.grade === 'cheat' || cheat.grade === 'unhealthy')) { cheatPass = false; out.code = `cheat_gate_${cheat.grade}`; }
    }
    // T189b：sbw 取作弊门 info.levels——旧链前门拒即 return，作弊门未到达时 t189SbwBurst 保持初值 false
    const cheatLevels = out.st.cheat === 'ABSENT' ? null
      : (out.st.cheat === 'policy_pass' ? { stallBurstWave: null } // 旧挂点 policy_pass 合成 levels
        : (out.st.cheat === 'skipped_by_act_front' ? { stallBurstWave: af.sbw === 'burst' ? 1 : null }
          : (cheat ? cheat.levels : null)));
    out.t189 = !!(cheatLevels && cheatLevels.stallBurstWave === 1);
    // _bpGateEvaluate（fail-closed）
    let bpPass = true;
    if (!(fpPass && afPass && cheatPass)) out.st.bp = 'ABSENT';
    else if (pol.buyPoint === 'skip') out.st.bp = 'policy_pass';
    else {
      out.writeBp = prepOk && pol.buyPoint !== 'stuffingOnly'; // 全门路径才有落行资格
      const res = prepOk ? bp : (prep.status === 'insufficient_ticks' ? { status: 'insufficient_ticks' } : { status: 'fail' });
      out.st.bp = res.status;
      if (res.status === 'assessed') {
        const bucket = res.assessment && res.assessment.bucket;
        bpPass = bucket != null && ['good', 'neutral'].includes(bucket);
        if (!bpPass) out.code = 'bp_gate_assessment';
      } else if (res.status === 'insufficient_ticks') { bpPass = false; out.code = 'bp_gate_insufficient_ticks'; }
      else { bpPass = false; out.code = `bp_gate_${res.status}`; }
    }
    out.pass = fpPass && afPass && cheatPass && bpPass;
    return out;
  }

  // ── 状态集 ──
  const TREND = { riseLegSec: 4.2 };
  const famThinFix = base({ famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, { totalBuyBnb: 1 });
  /** policy → 因子门判定入参（旧挂点 _factorGateEvaluate 同款：cheatOnly→armClass，臂差集→armExempt；
   *  T253b armed：skip+factorCheckArmActivate→armAllow） */
  const fpOptsOf = (policy, extra = {}) => {
    const o = { ...extra };
    if (policy && policy.factorCheckArms === 'cheatOnly') o.armClass = 'cheat';
    if (policy && Array.isArray(policy.factorCheckArmExempt) && policy.factorCheckArmExempt.length) o.armExempt = policy.factorCheckArmExempt;
    if (policy && Array.isArray(policy.factorCheckArmActivate) && policy.factorCheckArmActivate.length) o.armAllow = policy.factorCheckArmActivate;
    return o;
  };
  // service 返回形状（status:'assessed' + 纯函数产物）——编排器拿到的就是它
  const svc = (r) => ({ status: 'assessed', ...r });
  /** 某 policy 下的因子门五态：过 / 作弊类臂拒 / 非作弊类臂拒（cheatOnly 下转放行）/
   *  T253b 对倒臂命中（armed 下拒、其余 policy 放行）/ 异常 */
  const WASH_FIX = { riseLegSec: 4.2, buyCountRatioPct: 81.6, washWalletCount: 6 };
  const fpStatesOf = (policy) => ([
    ['pass', svc(FP.evaluateFactorPreBuy(base(), fpOptsOf(policy, { trendFactors: TREND })))],
    ['rejectThin', svc(FP.evaluateFactorPreBuy(famThinFix, fpOptsOf(policy, { trendFactors: TREND })))],
    ['rejectWash', svc(FP.evaluateFactorPreBuy(base(), fpOptsOf(policy, { trendFactors: WASH_FIX })))],
    ['error', { status: 'error', reason: 'x' }],
  ]);
  const FP_RAW = Object.fromEntries(fpStatesOf(null));
  const afRaw = (path, o = {}) => ({ status: 'assessed', act: 'mid', sbw: 'none', wash: null, path, version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 12 }, ...o });
  const AF_RAW = {
    reject_low: afRaw('reject_low', { act: 'low', arm: 'near_dead' }),
    reject_ultra: afRaw('reject_ultra', { act: 'ultra', arm: 'whole_window_ultra' }),
    reject_wash: afRaw('reject_wash', { act: 'high', wash: 'strong' }),
    burst_exempt: afRaw('burst_exempt', { act: 'low', sbw: 'burst' }),
    restart_exempt: afRaw('restart_exempt', { act: 'low' }),
    high_skip: afRaw('high_skip', { act: 'high' }),
    high_skip_burst: afRaw('high_skip', { act: 'high', sbw: 'burst' }),
    mid_full: afRaw('mid_full'),
    fail_open: afRaw('fail_open', { act: null, sbw: null }),
    insufficient: { status: 'insufficient_ticks', anchorTickCount: 3 },
    fail: { status: 'fail', reason: 'cooldown' },
    error: { status: 'error', reason: 'x' },
  };
  const CHEAT_RAW = {
    healthy: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    healthyBurst: { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: 1 }, model: 'factor@CF1' },
    unhealthy: { status: 'analyzed', grade: 'unhealthy', reasons: [{ code: 'E_act_low' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    cheat: { status: 'analyzed', grade: 'cheat', reasons: [{ code: 'A_coordinated' }], levels: { stallBurstWave: null }, model: 'factor@CF1' },
    fail: { status: 'fail', reason: 'factor_error' },
  };
  const BP_RAW = {
    good: { status: 'assessed', assessment: { bucket: 'good', prob: null, rule: 'gates_passed' }, anchors: { exactEqualBlockMaxWallets: 2 } },
    neutral: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'gates_passed' }, anchors: { exactEqualBlockMaxWallets: 2 } },
    poorStuffing: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, anchors: { exactEqualBlockMaxWallets: 9 } },
    poorOther: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'entry_gate' }, anchors: {} },
    insufficient: { status: 'insufficient_ticks', anchorTickCount: 3 },
    fail: { status: 'fail', reason: 'chain_error' },
    error: { status: 'error', reason: 'x' },
  };
  const BP_STUFFING_ONLY = {
    soClear: { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, policy: 'stuffingOnly', stuffingEqWallets: 2 },
    soHit: { status: 'assessed', assessment: { bucket: 'poor', prob: null, rule: 'stuffing_gate' }, policy: 'stuffingOnly', stuffingEqWallets: 9 },
  };
  const PREPS = {
    ok: { ok: true, token: '0xtok', snapshot: {}, pull: { anchorTickCount: 12, capped: false }, meta: {} },
    few: { ok: false, status: 'insufficient_ticks', anchorTickCount: 3 },
    partial: { ok: false, status: 'insufficient_history', reason: 'ring_partial', anchorTickCount: 12 },
    err: { ok: false, status: 'error', reason: 'boom' },
    absent: null,
  };
  const POLICIES = [
    ...POINT_TYPES.map((t) => ({ name: `注册表:${t.id}`, policy: t.policy })),
    { name: '空', policy: {} },
    { name: 'FP直通', policy: { factorCheckArms: 'skip' } },
    { name: 'FP作弊类', policy: { factorCheckArms: 'cheatOnly' } },
    { name: 'AF直通', policy: { actFront: 'pass' } },
    { name: '作弊门跳过', policy: { cheatCheck: 'skip' } },
    { name: 'BP直通', policy: { buyPoint: 'skip' } },
    { name: '全直通', policy: { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' } },
    { name: 'FP直通+BP全门', policy: { factorCheckArms: 'skip', actFront: 'pass', buyPoint: 'stuffingOnly' } },
  ];

  // 状态归一：新链对取数失败新形状的映射（旧链无对应，按方向等价比较）
  const normNew = (status, legacyStatus) => {
    if (legacyStatus === 'ABSENT') return status === 'not_reached' ? 'ABSENT' : status;
    if (legacyStatus === 'fail' && ['insufficient_history', 'error'].includes(status)) return 'fail';
    return status;
  };
  const normCode = (code, legacyCode, prepName) => {
    // 取数失败新形状的拒因码：旧链按 fail 映射
    if (prepName !== 'ok' && legacyCode === 'bp_gate_fail' && ['bp_gate_insufficient_history', 'bp_gate_error'].includes(code)) return 'bp_gate_fail';
    return code;
  };

  let combos = 0;
  const fails = [];
  let skipCheatSeen = 0, notReachedSeen = 0;
  for (const [prepName, prep] of Object.entries(PREPS)) {
    const prepOk = prepName === 'ok';
    for (const pol of POLICIES) {
      const activation = GL.resolveGateActivation(pol.policy);
      const fpStates = prepOk ? fpStatesOf(pol.policy) : [['none', null]];
      const afStates = prepOk ? Object.entries(AF_RAW) : [['none', null]];
      const bpStates = prepOk
        ? [...Object.entries(BP_RAW), ...Object.entries(BP_STUFFING_ONLY)]
        : [['none', null]];
      for (const [fpName, fpRaw] of fpStates) {
        for (const [afName, afRawRes] of afStates) {
          for (const [cheatName, cheatRaw] of Object.entries(CHEAT_RAW)) {
            for (const [bpName, bpRaw] of bpStates) {
              // 入参形状防线：fp/af/bp 的非 assessed 形状（error/fail/insufficient）没有 gates/path 等键——decide 须容缺不抛
              const st = { policy: pol.policy, prep, fp: fpRaw, af: afRawRes, cheat: cheatRaw, bp: bpRaw };
              const legacy = legacyDecide(st);
              const dec = GL.decideGateLayer({ activation, prep, fp: fpRaw, af: afRawRes, cheat: cheatRaw, bp: bpRaw, trendFactors: { riseLegSec: 4.2 } });
              combos++;
              const tag = `${prepName}|${pol.name}|fp=${fpName}|af=${afName}|cheat=${cheatName}|bp=${bpName}`;
              const bad = [];
              if (dec.pass !== legacy.pass) bad.push(`pass ${dec.pass} ≠ ${legacy.pass}`);
              const code = dec.primary ? dec.primary.code : null;
              if (normCode(code, legacy.code, prepName) !== legacy.code) bad.push(`code ${code} ≠ ${legacy.code}`);
              if (JSON.stringify(dec.faProjection) !== JSON.stringify(legacy.proj)) bad.push(`proj ${JSON.stringify(dec.faProjection)} ≠ ${JSON.stringify(legacy.proj)}`);
              if (dec.writeBpRow !== legacy.writeBp) bad.push(`writeBp ${dec.writeBpRow} ≠ ${legacy.writeBp}`);
              if (dec.t189SbwBurst !== legacy.t189) bad.push(`t189 ${dec.t189SbwBurst} ≠ ${legacy.t189}`);
              const S = dec.sections;
              const stNew = {
                fp: normNew(S.factorCheck.status, legacy.st.fp),
                af: normNew(S.actFrontGate.status, legacy.st.af),
                cheat: normNew(S.cheatCheck.status, legacy.st.cheat),
                bp: normNew(S.buyPoint.status, legacy.st.bp),
              };
              if (JSON.stringify(stNew) !== JSON.stringify(legacy.st)) bad.push(`段 status ${JSON.stringify(stNew)} ≠ ${JSON.stringify(legacy.st)}`);
              // 不变式：拒 ⇒ 存在有效拦截门行，或主拒门是 BP 的数据类拒（无门可命中）
              const rows = S.factorCheck.gates;
              if (!dec.pass && !rows.some((r) => r.blocked) && !(dec.primary && dec.primary.gate === 'bp')) bad.push('拒但无 blocked 门行且主拒门非 BP');
              if (dec.pass && rows.some((r) => r.blocked) && dec.primary === null) {
                // 放行却有 blocked 行：只许是「前序门直通/让位后该门未被激活」之外的情形——
                // blocked 行在放行信号上只可能来自首个有效拒之前被 policy 去活的臂，而那些臂 blocked 恒 false
                bad.push('放行却存在 blocked 门行');
              }
              if (!rows.every((r) => !r.blocked || (r.hit === true && r.activated === true))) bad.push('blocked 但非 (hit ∧ activated)');
              if (dec.skipCheat) skipCheatSeen++;
              if (S.buyPoint.status === 'not_reached') notReachedSeen++;
              if (bad.length) fails.push(`${tag} → ${bad.join('; ')}`);
            }
          }
        }
      }
    }
  }
  ok(`C1 穷举对拍 ${combos} 组（取数 5 态 × policy ${POLICIES.length} 种 × FP/AF/作弊/BP 各态）：pass/拒因/FA 投影/落行旗标/burst 资格/四段有效 status 与旧门链转录逐位相等（${fails.length} 不符）`, fails.length === 0, fails.slice(0, 6));
  ok(`C1b 样本量 > 30000 组`, combos > 30000, combos);
  ok(`C2 覆盖：作弊门让位（skipCheat）与未到达（not_reached）形状均有样本`, skipCheatSeen > 0 && notReachedSeen > 0, { skipCheatSeen, notReachedSeen });

  // ── 门行全集与汇总 ──
  const activation0 = GL.resolveGateActivation(null);
  const dec0 = GL.decideGateLayer({ activation: activation0, prep: PREPS.ok, fp: FP_RAW.pass, af: AF_RAW.mid_full, cheat: CHEAT_RAW.healthy, bp: BP_RAW.neutral, trendFactors: { riseLegSec: 4.2 } });
  const rows0 = dec0.sections.factorCheck.gates;
  const byGroup = (rows) => rows.reduce((m, r) => { m[r.group] = (m[r.group] || 0) + 1; return m; }, {});
  check('C3a 全过信号的门行全集：趋势值门 11 + 因子臂 91 + TPA 持仓门 1 + 活跃度门 1 + 作弊门 1 + 塞单门 1 = 106 行（老门清理后 + base-arms 8 臂 + 0635Z 2 臂 + Case 立门 1 臂 + T445 立门 1 臂）', [rows0.length, byGroup(rows0)], [106, { trend: 11, fp: 91, tpa: 1, af: 1, cheat: 1, bp: 1 }]);
  const afRow = rows0.find((r) => r.id === 'af_act_level');
  check('C3b 活跃度门行：mid_full → 未命中、已激活、值带 act/arm/sbw/path、类别 liquidity；判序锚 trace 只在 actFrontGate 段留一份（门行不带——防 metadata 双份）',
    [afRow.hit, afRow.activated, afRow.blocked, afRow.value, afRow.category, afRow.source, 'trace' in afRow, dec0.sections.actFrontGate.trace, dec0.sections.actFrontGate.arm],
    [false, true, false, 'act=mid arm=near_alive sbw=none path=mid_full', 'liquidity', 'gate', false, { idlePct: 12 }, 'near_alive']);
  const cheatRow = rows0.find((r) => r.id === 'cheat_factor');
  check('C3c 作弊门行：CF1 恒放行（hit 假）、已激活、如实标「无专属判据」', [cheatRow.hit, cheatRow.activated, cheatRow.blocked, cheatRow.value, cheatRow.category], [false, true, false, '恒放行（无专属判据）', 'organized']);
  const stuffRow = rows0.find((r) => r.id === 'stuffing_gate');
  check('C3d 塞单门行：全门路径锚值取 anchors.exactEqualBlockMaxWallets', [stuffRow.value, stuffRow.hit, stuffRow.activated], ['同块等额买入最大簇 2 钱包', false, true]);
  const gl0 = GL.buildGateLayerSection({ activation: activation0, prep: PREPS.ok, rows: rows0, primary: dec0.primary, pass: dec0.pass });
  check('C3e gateLayer 段：v=GL2 · source=memory · 取数快照 · 汇总（106 行 / 激活 5=fam_holding+holder_trend_loss+活跃度门+作弊门+塞单门；TPA skip 不激活；显式激活臂未 allow 不激活 / 命中 1〔rise_leg_too_short 只展示〕/ 拦 0）',
    [gl0.v, gl0.source, gl0.snapshot, gl0.summary, gl0.primary], ['GL2', 'memory', { anchorTickCount: 12, capped: false, complete: true }, { total: 106, activated: 5, hit: 1, blocked: 0, valueGates: 11 }, null]);
  const unactIds = rows0.filter((r) => r.group === 'fp' && !r.activated).map((r) => r.id).sort();
  const expectUnact = Object.keys(FP.GATE_ARM_CODES).filter((k) => !['fam_holding', 'holder_trend_loss'].includes(k)).sort();
  check('C3f 缺省 policy 只有常规两门（fam_holding / holder_trend_loss）激活；其余 80 个显式激活臂非 allow 不激活', [rows0.filter((r) => r.group === 'fp' && r.activated).map((r) => r.id).sort(), JSON.stringify(unactIds) === JSON.stringify(expectUnact)], [['fam_holding', 'holder_trend_loss'], true]);

  // ── steady 类型（T253b armed：skip+factorCheckArmActivate=[wash_wallet_cluster]——
  //    其余 FP 臂保持直通、对倒臂显式激活）+ 各门原始命中 ──
  const steady = POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
  const actSteady = GL.resolveGateActivation(steady);
  const fpSteady = Object.fromEntries(fpStatesOf(steady));
  // 本段考的是「high_hold_60s_band 原始命中但 allow 外臂未激活 → 放行」：成熟腿帧 89s + chg60Pct=30 触发该臂
  const decS = GL.decideGateLayer({ activation: actSteady, prep: PREPS.ok, fp: svc(FP.evaluateFactorPreBuy(base(), fpOptsOf(steady, { trendFactors: { riseLegSec: 89, chg60Pct: 30 } }))), af: AF_RAW.reject_low, cheat: CHEAT_RAW.healthy, bp: BP_RAW.neutral, trendFactors: {} });
  const rowsS = decS.sections.factorCheck.gates;
  const hhRow = rowsS.find((r) => r.id === 'high_hold_60s_band');
  const washRowS = rowsS.find((r) => r.id === 'wash_wallet');
  const afRowS = rowsS.find((r) => r.id === 'af_act_level');
  const cheatRowS = rowsS.find((r) => r.id === 'cheat_factor');
  check('C4a armed 类型：FP 原始命中 high_hold_60s_band 但 allow 外臂未激活 → hit 真 / activated 假 / blocked 假（算了不拦）；fam_holding+holder_trend_loss 常规门激活但未命中；放行',
    [decS.pass, decS.primary, hhRow.hit, hhRow.activated, hhRow.blocked, rowsS.filter((r) => r.group === 'fp' && r.activated).map((r) => r.id),
      washRowS.hit, washRowS.activated, washRowS.blocked], [true, null, true, false, false, ['fam_holding', 'holder_trend_loss', 'wash_wallet', 'split_buy', 'gap_split', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'mm_holder_stall', 'market_newborn_hot'],
      false, true, false]);
  check('C4c armed 类型的决策留痕：FP=assessed（armed 走有效评估路径，policy_pass ×2 + assessed ×2）',
    [decS.sections.factorCheck.status, decS.sections.factorCheck.pass, decS.sections.factorCheck.computed, decS.sections.actFrontGate.status, decS.sections.actFrontGate.computed.path, decS.sections.cheatCheck.status, decS.sections.buyPoint.status],
    ['assessed', true, undefined, 'policy_pass', 'reject_low', 'policy_pass', 'assessed']);
  const glS = GL.buildGateLayerSection({ activation: actSteady, prep: PREPS.ok, rows: rowsS, primary: decS.primary, pass: decS.pass,
    pointTypeInfo: { type: 'steady_trend_climb', label: '趋势成形', version: 'PT82', policy: steady, snapshot: {} } });
  check('C4e gateLayer.pointType 记本次评估所用类型（首评=触发时刻类型）', glS.pointType, { type: 'steady_trend_climb', label: '趋势成形', version: 'PT82' });
  check('C4d 汇总：总 106 行 / 命中 2（high_hold_60s_band+活跃度门原始命中）/ 拦 0 / 激活 16（15 个 steady allow 门行 + 塞单门）', glS.summary, { total: 106, activated: 16, hit: 2, blocked: 0, valueGates: 11 });
  // T253b 对倒臂命中 → 因子门拒（armed 下唯一可拦的 FP 臂）
  const decW = GL.decideGateLayer({ activation: actSteady, prep: PREPS.ok, fp: fpSteady.rejectWash, af: AF_RAW.mid_full, cheat: CHEAT_RAW.healthy, bp: BP_RAW.neutral, trendFactors: {} });
  const washRowW = decW.sections.factorCheck.gates.find((r) => r.id === 'wash_wallet');
  check('C4f 对倒臂命中（armed）：因子门拒 factor_gate_wash_wallet_cluster；wash 门行 hit/activated/blocked 全真；FA 投影 blocked=1',
    [decW.pass, decW.primary, decW.sections.factorCheck.status, decW.sections.factorCheck.reason, decW.faProjection,
      washRowW.hit, washRowW.activated, washRowW.blocked, washRowW.value],
    [false, { gate: 'fp', code: 'factor_gate_wash_wallet_cluster' }, 'assessed', 'wash_wallet_cluster', { blocked: 1, reason: 'wash_wallet_cluster' },
      true, true, true, '买笔81.6% 对倒6户']);

  // ── 让位与未到达 ──
  const decB = GL.decideGateLayer({ activation: activation0, prep: PREPS.ok, fp: FP_RAW.pass, af: AF_RAW.burst_exempt, cheat: CHEAT_RAW.healthy, bp: BP_RAW.neutral, trendFactors: {} });
  check('C5a 活跃度门 burst 路由 → 作弊门让位：skipped_by_act_front（与旧挂点合成 info 同构）+ sbw=burst → burst 资格',
    [decB.pass, decB.skipCheat, decB.sections.cheatCheck, decB.t189SbwBurst], [true, true, { status: 'skipped_by_act_front', path: 'burst_exempt', act: 'low', sbw: 'burst', wash: null, version: 'AF3', levels: { stallBurstWave: 1 }, computed: { status: 'analyzed', grade: 'healthy', model: 'factor@CF1' } }, true]);
  // computed 紧凑化：CF1 的全空 levels/buckets/anchors 样板不落（每信号省 ~2KB）；有值的键照留
  const decNB = GL.decideGateLayer({ activation: activation0, prep: PREPS.ok, fp: FP_RAW.rejectThin, af: AF_RAW.mid_full, cheat: CHEAT_RAW.healthyBurst, bp: BP_RAW.neutral, trendFactors: {} });
  check('C5a2 computed 紧凑化：有值的 levels（stallBurstWave=1）保留、全空的 buckets/anchors 不落；到达门的正式段仍是完整形状',
    [decNB.sections.cheatCheck.computed, dec0.sections.cheatCheck], [{ status: 'analyzed', grade: 'healthy', levels: { stallBurstWave: 1 }, model: 'factor@CF1' }, GL.cheatGateInfo(CHEAT_RAW.healthy)]);
  const decR = GL.decideGateLayer({ activation: activation0, prep: PREPS.ok, fp: FP_RAW.rejectThin, af: AF_RAW.reject_low, cheat: CHEAT_RAW.cheat, bp: BP_RAW.poorStuffing, trendFactors: {} });
  check('C5b 因子门先拒：后续三门恒算留痕 not_reached（computed 带原始判定），不参与决策',
    [decR.pass, decR.primary, decR.sections.actFrontGate.status, decR.sections.actFrontGate.computed.path, decR.sections.cheatCheck.status, decR.sections.cheatCheck.computed.grade, decR.sections.buyPoint.status, decR.sections.buyPoint.computed.assessment.bucket, decR.writeBpRow, decR.faProjection],
    [false, { gate: 'fp', code: 'factor_gate_fam_holding_thin' }, 'not_reached', 'reject_low', 'not_reached', 'cheat', 'not_reached', 'poor', false, { blocked: 1, reason: 'fam_holding_thin' }]);
  check('C5c 因子门先拒的终态与拒因文案（与旧挂点同款）', [decR.statusUpdate, decR.reason], [{ message: '因子门拒买: fam_holding_thin', reason: 'factor_gate_fam_holding_thin' }, '因子门拒买（fam_holding_thin）']);

  // ── 取数失败：FP/AF fail-open、BP fail-closed（含 D4 历史不完整）──
  const decP = GL.decideGateLayer({ activation: activation0, prep: PREPS.partial, fp: null, af: null, cheat: CHEAT_RAW.healthy, bp: null, trendFactors: { riseLegSec: 4.2 } });
  check('C6a 行环残缺（D4）：FP/AF 放行留痕、BP 拒 bp_gate_insufficient_history、门行=趋势值门 11 + 三行（值标数据不足）',
    [decP.pass, decP.primary, decP.sections.factorCheck.status, decP.sections.actFrontGate.status, decP.sections.buyPoint.status, decP.sections.factorCheck.gates.length,
      decP.sections.factorCheck.gates.find((r) => r.id === 'af_act_level').value, decP.sections.factorCheck.gates.find((r) => r.id === 'stuffing_gate').value, decP.statusUpdate.message],
    [false, { gate: 'bp', code: 'bp_gate_insufficient_history' }, 'insufficient_history', 'insufficient_history', 'insufficient_history', 15, '历史不完整（ring_partial）', '历史不完整（ring_partial）', 'BP 门拒买: 内存行环历史不完整（ring_partial），数据不足=挡住']);
  const decF = GL.decideGateLayer({ activation: activation0, prep: PREPS.few, fp: null, af: null, cheat: CHEAT_RAW.healthy, bp: null, trendFactors: {} });
  check('C6b tick 不足：BP 拒 bp_gate_insufficient_ticks（BP10 数据不够就挡住）', [decF.pass, decF.primary.code, decF.sections.buyPoint.passed, decF.sections.buyPoint.passLevels], [false, 'bp_gate_insufficient_ticks', false, ['good', 'neutral']]);

  // ── 落行旗标：仅到达 BP ∧ 全门 ──
  const planCases = [
    ['全门+到达', { activation: activation0, prep: PREPS.ok, fp: FP_RAW.pass, af: AF_RAW.mid_full, cheat: CHEAT_RAW.healthy }, { reached: true, writeBpRow: true, stuffingOnly: false }],
    ['全门+前门拒', { activation: activation0, prep: PREPS.ok, fp: FP_RAW.rejectThin, af: AF_RAW.mid_full, cheat: CHEAT_RAW.healthy }, { reached: false, writeBpRow: false, stuffingOnly: false }],
    ['stuffingOnly 类型', { activation: GL.resolveGateActivation({ buyPoint: 'stuffingOnly' }), prep: PREPS.ok, fp: FP_RAW.pass, af: AF_RAW.mid_full, cheat: CHEAT_RAW.healthy }, { reached: true, writeBpRow: false, stuffingOnly: true }],
    ['BP 直通类型', { activation: GL.resolveGateActivation({ buyPoint: 'skip' }), prep: PREPS.ok, fp: FP_RAW.pass, af: AF_RAW.mid_full, cheat: CHEAT_RAW.healthy }, { reached: true, writeBpRow: false, stuffingOnly: false }],
  ];
  for (const [nm, inp, exp] of planCases) {
    const plan = GL.gateLayerBpPlan(inp);
    check(`C7 BP 计划 ${nm}`, [plan.reached, plan.writeBpRow, plan.stuffingOnly], [exp.reached, exp.writeBpRow, exp.stuffingOnly]);
  }
  // cheatGateInfo 与引擎 _cheatGateInfo 同形（引擎方法委托到此——D 段另锁源码）
  const { AbstractTradingEngine } = require(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'));
  const engProto = AbstractTradingEngine.prototype;
  const sample = { status: 'analyzed', grade: 'healthy', cached: true, reasons: [{ code: 'x' }], unhealthyGrades: 2, levels: { a: 1 }, buckets: { b: 2 }, anchors: { c: 3 }, strongbackerLike: 1, exempt: { code: 'activity_high' }, unblocked: true, model: 'factor@CF1' };
  check('C8 cheatGateInfo ≡ 引擎 _cheatGateInfo 输出（同输入同形）', GL.cheatGateInfo(sample), engProto._cheatGateInfo.call({}, sample));
  ok('C9 决策核源码零 Date.now / 零 DB / 零网络', !/Date\.now\(/.test(require('fs').readFileSync(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'), 'utf8').replace(/\/\/.*$/gm, '')));
}

console.log('\nD. 引擎编排器：_gateLayerEvaluate + fpRetry 重评');
{
  const { AbstractTradingEngine } = require(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'));
  const { FourMemeWssTradingEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'));
  const { BacktestEngine } = require(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'));
  const { FpRetryTracker } = require(path.join(ROOT, 'src/trading-engine/core/FpRetryTracker.js'));
  const FAMod = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
  const { POINT_TYPES } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
  const GOLDEN = POINT_TYPES.find((t) => t.id === 'famous_holder_cold_pit').policy;
  const STEADY = POINT_TYPES.find((t) => t.id === 'steady_trend_climb').policy;
  const TOK = { token: '0xtok', symbol: 'TST', name: 'Test', platform: 'flap', createdAt: T0 / 1000, creatorAddress: '0xcreator', totalSupply: 1e9 };
  const midJudge = () => ({ act: 'mid', sbw: 'none', wash: null, arm: 'near_alive', trace: { idlePct: 12 }, model: 'factor@AF3' });
  const burstLowJudge = () => ({ act: 'low', sbw: 'burst', wash: null, arm: 'near_dead', trace: {}, model: 'factor@AF3' });

  /** 编排器测试台：真 service（因子代）+ dbClient 桩 + 内存拉数桩 + 留痕桩 */
  function mkEng({ ticks, partial = false, afJudge = midJudge, inject = {} } = {}) {
    const db = mkDb();
    let pulls = 0;
    const bp = new BuyPointCheckService({ enabled: true, settleDelayMs: 0, persist: true, factorCheck: { enabled: true } }, SILENT,
      Object.assign({ dbClient: db.client, factorMode: true, loadLlm: neverLlm, now: () => T0, arbBotWallets: new Set() }, inject.bp || {}));
    const cs = new CheatCheckService({ enabled: true, settleDelayMs: 0 }, SILENT,
      Object.assign({ dbClient: db.client, factorMode: true, loadLlm: neverLlm, now: () => T0, actFrontFactorJudgeFull: afJudge }, inject.cs || {}));
    const metas = [], statuses = [];
    const eng = Object.create(AbstractTradingEngine.prototype);
    Object.assign(eng, {
      _experimentId: 't253', logger: SILENT, _actFrontGateEnabled: true,
      _cheatCheckService: cs, _buyPointCheckService: bp,
      _gateLayerPullTicks: async () => { pulls++; return { rows: ticks, anchorTickCount: ticks.length, capped: false, ...(partial ? { partial: true } : {}) }; },
      _updateSignalMetadata: async (id, data) => { metas.push(data); },
      _updateSignalStatus: async (id, status, meta) => { statuses.push({ status, reason: meta.reason, message: meta.message }); },
      ...(inject.eng || {}),
    });
    return { eng, db, metas, statuses, pulls: () => pulls };
  }
  const run = (h, policy, fire = { riseLegSec: 4.2 }) => h.eng._gateLayerEvaluate('0xtok', TOK, {}, 'sig-1', { signalGate: { maxTriggers: 1 } }, fire,
    { firePriceBnb: 1e-8, strategyName: 'leg0', signalCreatedAt: T0, pointTypePolicy: policy, fireFactors: fire });
  const secOf = (h) => h.metas[0];
  const rowOf = (h, id) => secOf(h).factorCheck.gates.find((r) => r.id === id);

  // ── D1 全过（活跃度 mid）：五段恒在场、一次 metadata、无终态、无落行、零 DB 读 ──
  const h1 = mkEng({ ticks: normalTicks });
  const g1 = await run(h1, null);
  check('D1a 全过：pass / primary null / burst 资格 false', [g1.pass, g1.primary, g1.t189SbwBurst], [true, null, false]);
  check('D1b 六段一次写全：factorCheck assessed / tpaGate policy_pass（缺省 skip）/ actFrontGate assessed / cheatCheck analyzed(CF1) / buyPoint assessed neutral / gateLayer GL2',
    [h1.metas.length, Object.keys(secOf(h1)).sort(), secOf(h1).factorCheck.status, secOf(h1).tpaGate.status, secOf(h1).actFrontGate.status, secOf(h1).actFrontGate.arm,
      secOf(h1).cheatCheck.status, secOf(h1).cheatCheck.model, secOf(h1).buyPoint.status, secOf(h1).buyPoint.assessment.bucket, secOf(h1).gateLayer.v, secOf(h1).gateLayer.snapshot],
    [1, ['actFrontGate', 'buyPoint', 'cheatCheck', 'factorCheck', 'gateLayer', 'tpaGate'], 'assessed', 'policy_pass', 'assessed', 'near_alive', 'analyzed', 'factor@CF1', 'assessed', 'neutral', 'GL2', { anchorTickCount: normalTicks.length, capped: false, complete: true }]);
  check('D1c 全过：无终态更新；到达 BP ∧ 全门 → 落一行 buy_point_analyses；门层零 DB 读（无 wss_events / wss_price_ticks）',
    [h1.statuses.length, h1.db.tables.filter((t) => t !== 'buy_point_analyses'), h1.db.inserts.length], [0, [], 1]);
  check('D1d 门行：106 行（趋势 11+因子臂 91+TPA 行+三行；老门清理后 + base-arms 8 臂 + 0635Z 2 臂 + Case 立门 1 臂 + T445 立门 1 臂），全三元组在场；取数恰一次', [secOf(h1).factorCheck.gates.length, h1.pulls()], [106, 1]);

  // ── D1t TPA 门激活路径（回归：fpEffectivePass 未导出事故——skip 短路下惰性分支
  //    从未被执行，A/B 臂零交易才暴露；此处锁激活路径的 fail-open 与 full 命中形状）──
  {
    const { evaluateTpaGate, DEFAULT_LINES } = require(path.join(ROOT, 'src/market-analysis/tpa-gate.js'));
    // ① service 缺席：fail-open 放行（tpa_service_absent）——不抛 TypeError、交易照走
    const hNoSvc = mkEng({ ticks: normalTicks });
    const gNoSvc = await run(hNoSvc, { tpaCheck: 'active' });
    ok('D1t 激活+service 缺席：fail-open 放行（tpa_service_absent），零异常零 Type 错误',
      gNoSvc.pass === true && secOf(hNoSvc).tpaGate.status === 'fail' && secOf(hNoSvc).tpaGate.reason === 'tpa_service_absent'
      && !secOf(hNoSvc).tpaFactors && rowOf(hNoSvc, 'tpa_position').value.includes('计算失败'));
    // ② service 命中：assessed hit → primary=tpa + tpaFactors 快照（TPAPre_ 键兼容）
    const tpaHit = evaluateTpaGate({ lines: DEFAULT_LINES, score: 1.2, ratio: null, ratioInfinite: false, gmgnExempt: false, holdersAnalyzed: 5, topHoldersSummary: [], zhuang: {}, asOfMs: T0 });
    const hHit = mkEng({ ticks: normalTicks, inject: { eng: { _tpaGateService: { evaluate: async () => tpaHit } } } });
    const gHit = await run(hHit, { tpaCheck: 'active' });
    check('D1t2 激活+命中：primary=tpa_gate_low_score / tpaGate assessed / 后三门 not_reached / 门行拦',
      [gHit.pass, gHit.primary, secOf(hHit).tpaGate.status, secOf(hHit).tpaGate.pass, secOf(hHit).actFrontGate.status,
        secOf(hHit).cheatCheck.status, secOf(hHit).buyPoint.status, rowOf(hHit, 'tpa_position').blocked],
      [false, { gate: 'tpa', code: 'tpa_gate_low_score' }, 'assessed', false, 'not_reached', 'not_reached', 'not_reached', true]);
    ok('D1t3 命中时 tpaFactors 快照落 metadata（TPAPre_ 键兼容 + TPAAnalyzed=1）',
      secOf(hHit).tpaFactors && secOf(hHit).tpaFactors.TPAPre_tokenScore === 1.2
      && secOf(hHit).tpaFactors.TPAAnalyzed === 1 && secOf(hHit).tpaFactors.TPAPre_retention === null);
    // ③ service 数据不足：insufficient_data → fail-open（pass:true，不拦）
    const hIns = mkEng({ ticks: normalTicks, inject: { eng: { _tpaGateService: { evaluate: async () => ({ status: 'insufficient_data', reason: 'no_positive_holders', lines: DEFAULT_LINES }) } } } });
    const gIns = await run(hIns, { tpaCheck: 'active' });
    ok('D1t4 激活+数据不足：fail-open 放行（tpaGate=insufficient_data pass:true，不拦）',
      gIns.pass === true && secOf(hIns).tpaGate.status === 'insufficient_data' && secOf(hIns).tpaGate.pass === true);
  }

  // ── D2 因子门拒：后三门恒算留痕（not_reached + computed），终态 factor_gate_* ──
  // D2 用 holder_trend_loss（常规臂）构造因子门拒帧
  const dumpTicks = normalTicks.concat([
    prow(50, 'buy', 0.05, 1.02e-8, { wallet: 650 }), prow(51, 'sell', 0.6, 1.0e-8, { wallet: 651 }), prow(52, 'sell', 0.6, 0.98e-8, { wallet: 652 }),
    prow(53, 'sell', 0.6, 0.96e-8, { wallet: 653 }), prow(54, 'sell', 0.6, 0.94e-8, { wallet: 654 }), prow(55, 'sell', 0.6, 0.92e-8, { wallet: 655 }),
    prow(56, 'sell', 0.6, 0.90e-8, { wallet: 656 }), prow(57, 'sell', 0.6, 0.88e-8, { wallet: 657 }), prow(58, 'sell', 0.6, 0.86e-8, { wallet: 658 }),
    prow(59, 'sell', 0.2, 0.85e-8, { wallet: 659 }),
  ]);
  const h2b = mkEng({ ticks: normalTicks });
  const g2 = await run(h2b, null, { riseLegSec: 4.2, holderTrendSlope: -0.06, holderTrendGrowthRatio: -30 });
  ok('D2 前置：砸盘形状被因子门有效拒（primary=fp）', g2.pass === false && g2.primary && g2.primary.gate === 'fp', { primary: g2.primary, reason: g2.reason });
  check('D2a 因子门拒：终态 reason=factor_gate_<code>（与旧挂点同款文案）',
    [h2b.statuses.length, h2b.statuses[0].status, h2b.statuses[0].reason, h2b.statuses[0].message.startsWith('因子门拒买: ')],
    [1, 'failed', g2.primary.code, true]);
  check('D2b 因子门拒后三门恒算留痕：not_reached + computed 带原始判定（活跃度门/作弊门/BP 都有值）',
    [secOf(h2b).actFrontGate.status, secOf(h2b).actFrontGate.computed.status, secOf(h2b).cheatCheck.status, secOf(h2b).cheatCheck.computed.grade, secOf(h2b).buyPoint.status, secOf(h2b).buyPoint.computed.status],
    ['not_reached', 'assessed', 'not_reached', 'healthy', 'not_reached', 'assessed']);
  check('D2c 因子门拒：不落 BP 行（落行集合不变）；FA 投影 blocked=1', [h2b.db.inserts.length, g2.activation.fp], [0, 'all']);
  const projSpy = [];
  const origProj = FAMod.setFactorPreBuyFactors;
  FAMod.setFactorPreBuyFactors = (addr, v) => { projSpy.push([addr, v]); };
  try { await run(mkEng({ ticks: normalTicks }), null, { riseLegSec: 4.2, holderTrendSlope: -0.06, holderTrendGrowthRatio: -30 }); } finally { FAMod.setFactorPreBuyFactors = origProj; }
  check('D2d FA 投影（因子门有效评估）：blocked=1 + reason', projSpy, [['0xtok', { blocked: 1, reason: g2.primary.code.replace('factor_gate_', '') }]]);

  // ── D3 活跃度门拒 / D3b burst 让位 ──
  const h3 = mkEng({ ticks: normalTicks, afJudge: () => ({ act: 'low', sbw: 'none', wash: null, arm: 'near_dead', trace: {}, model: 'factor@AF3' }) });
  const g3 = await run(h3, null);
  check('D3a 活跃度门拒：act_front_low；作弊门/BP 留痕 not_reached；活跃度门行 hit/activated/blocked', [g3.primary, h3.statuses[0].reason, secOf(h3).cheatCheck.status, secOf(h3).buyPoint.status, [rowOf(h3, 'af_act_level').hit, rowOf(h3, 'af_act_level').activated, rowOf(h3, 'af_act_level').blocked]],
    [{ gate: 'af', code: 'act_front_low' }, 'act_front_low', 'not_reached', 'not_reached', [true, true, true]]);
  const h3b = mkEng({ ticks: normalTicks, afJudge: burstLowJudge });
  const g3b = await run(h3b, null);
  check('D3b 活跃度门 burst 路由 → 作弊门让位 skipped_by_act_front（sbw=burst → burst 资格 true）；放行', [g3b.pass, g3b.t189SbwBurst, secOf(h3b).cheatCheck.status, secOf(h3b).cheatCheck.levels, secOf(h3b).cheatCheck.computed.grade, rowOf(h3b, 'cheat_factor').activated, rowOf(h3b, 'af_act_level').blocked],
    [true, true, 'skipped_by_act_front', { stallBurstWave: 1 }, 'healthy', false, false]);

  // ── D4 塞单门拒：bp_gate_assessment；落行（到达且全门）──
  // 同块等额 8 钱包簇同时是 CD405 捆绑收割形状（因子门作弊类臂先认领）——本例用「因子门直通
  // + BP 全门」的 policy 单独验证 BP 塞单门拒（全豁类型实为 stuffingOnly，见 D6）
  const h4 = mkEng({ ticks: stuffingTicks });
  const g4 = await run(h4, { factorCheckArms: 'skip' });
  check('D4a 塞单门拒：primary=bp_gate_assessment；塞单门行命中且拦', [g4.pass, g4.primary, h4.statuses[0].reason, rowOf(h4, 'stuffing_gate').hit, rowOf(h4, 'stuffing_gate').blocked, rowOf(h4, 'stuffing_gate').value],
    [false, { gate: 'bp', code: 'bp_gate_assessment' }, 'bp_gate_assessment', true, true, '同块等额买入最大簇 8 钱包']);
  check('D4b 塞单门拒仍落行（旧门链同：BP 评估即落）；前三门段=正常形状', [h4.db.inserts.length, secOf(h4).factorCheck.status, secOf(h4).factorCheck.computed.pass, secOf(h4).actFrontGate.status, secOf(h4).cheatCheck.status],
    [1, 'policy_pass', true, 'assessed', 'analyzed']);
  check('D4c 塞单门拒后信号页可读：buyPoint 带 stuffingEqWallets（全门路径锚值）与 passLevels', [secOf(h4).buyPoint.anchors.exactEqualBlockMaxWallets, secOf(h4).buyPoint.passLevels, secOf(h4).buyPoint.passed], [8, ['good', 'neutral'], false]);

  // ── D5 残缺环（D4 行环裁定）：BP 拒 insufficient_history；FP/AF 放行留痕 ──
  const h5 = mkEng({ ticks: normalTicks, partial: true });
  const g5 = await run(h5, null);
  check('D5 残缺环：BP 拒 bp_gate_insufficient_history（不拿残缺历史冒充完整）；FP/AF 段 insufficient_history 放行；趋势值门照常 11 行；不落行',
    [g5.pass, g5.primary.code, secOf(h5).factorCheck.status, secOf(h5).actFrontGate.status, secOf(h5).buyPoint.status, secOf(h5).factorCheck.gates.filter((r) => r.group === 'trend').length, h5.db.inserts.length],
    [false, 'bp_gate_insufficient_history', 'insufficient_history', 'insufficient_history', 'insufficient_history', 11, 0]);

  // ── D6 steady（T253b armed）：各门原始命中但仅对倒臂激活 → 放行，policy_pass ×2 留痕 ──
  const h6 = mkEng({ ticks: dumpTicks, afJudge: () => ({ act: 'low', sbw: 'none', wash: null, arm: 'near_dead', trace: {}, model: 'factor@AF3' }) });
  // T292 起 steady 激活 rise_leg_too_short：缺省 fire 帧的 riseLegSec=4.2 是短腿（会被拦，见 D6e），本段考「原始命中但仅对倒臂激活 → 放行」用成熟腿帧
  const g6 = await run(h6, STEADY, { riseLegSec: 89, chg60Pct: 30 });
  check('D6a armed 类型：原始命中（因子门/活跃度门）但未激活（对倒键缺席）→ 放行；四段有效 status = assessed(FP armed) + policy_pass ×2 + assessed',
    [g6.pass, secOf(h6).factorCheck.status, secOf(h6).factorCheck.pass, secOf(h6).actFrontGate.status, secOf(h6).actFrontGate.computed.path, secOf(h6).cheatCheck.status, secOf(h6).buyPoint.status, secOf(h6).buyPoint.policy],
    [true, 'assessed', true, 'policy_pass', 'reject_low', 'policy_pass', 'assessed', 'stuffingOnly']);
  check('D6b armed 类型门行：因子臂 fam_holding+参与结构三臂+对倒门行激活（allow 外臂 prune 不计算 → hit 全假；无 blocked）；活跃度门行未激活；塞单门行已激活；汇总拦 0',
    [secOf(h6).factorCheck.gates.filter((r) => r.group === 'fp' && r.activated).map((r) => r.id), secOf(h6).factorCheck.gates.filter((r) => r.blocked).length,
      secOf(h6).factorCheck.gates.filter((r) => r.group === 'fp' && r.hit === true).length === 0, rowOf(h6, 'af_act_level').activated, rowOf(h6, 'stuffing_gate').activated, secOf(h6).gateLayer.summary.blocked,
      [rowOf(h6, 'wash_wallet').hit, rowOf(h6, 'wash_wallet').activated, rowOf(h6, 'wash_wallet').blocked]], // 期望的激活行自 T280e 起含 crowd_buy_in
    [['fam_holding', 'holder_trend_loss', 'wash_wallet', 'split_buy', 'gap_split', 'late_reheat', 'crowd_buy_in', 'rise_leg_too_short', 'rise_leg_start_high', 'tiny_buy_crowd', 'dust_padded_crowd', 'launch_bundle_dom', 'dev_unwound', 'mm_holder_stall', 'market_newborn_hot'], 0, true, false, true, 0, [false, true, false]]); // PT152 回退 steady_big_order / steady_low_density 后恢复 14 因子门行

  // ── D6e~g T292 持续上涨「高而短的上涨腿」两臂：引擎编排器端到端（_gateLayerEvaluate + 真 service 因子代）──
  const UNFIRED_POLICY = POINT_TYPES.find((t) => t.id === 'unfired_low_activity').policy;
  const h6s = mkEng({ ticks: normalTicks });
  const g6s = await run(h6s, STEADY, { riseLegSec: 24.2, riseLegStartVsFirstPct: 46.82 }); // 마찌 0x176c64a2…7777 形状：两臂同命中
  check('D6e ★★ T292 steady + 短腿 fire 帧（24.2s / +46.82%）→ 因子门拒 factor_gate_rise_leg_too_short（腿龄臂领拒、起点臂门行同 blocked）；下游三段未到达',
    [g6s.pass, g6s.primary, rowOf(h6s, 'rise_leg_too_short').hit, rowOf(h6s, 'rise_leg_too_short').activated, rowOf(h6s, 'rise_leg_too_short').blocked, rowOf(h6s, 'rise_leg_start_high').blocked,
      secOf(h6s).factorCheck.pass, secOf(h6s).factorCheck.reason, secOf(h6s).actFrontGate.status, secOf(h6s).cheatCheck.status, secOf(h6s).buyPoint.status],
    [false, { gate: 'fp', code: 'factor_gate_rise_leg_too_short' }, true, true, true, true, false, 'rise_leg_too_short', 'not_reached', 'not_reached', 'not_reached']);
  const h6h = mkEng({ ticks: normalTicks });
  const g6h = await run(h6h, STEADY, { riseLegSec: 111.2, riseLegStartVsFirstPct: 31.8 }); // 페비콘 0xd73e07b5…7777 形状：腿龄足、起点 >30%
  check('D6f ★★ T292 steady + 腿龄足但起点 >30% fire 帧（111.2s / +31.8%）→ 因子门拒 factor_gate_rise_leg_start_high；腿龄臂未命中',
    [g6h.pass, g6h.primary, rowOf(h6h, 'rise_leg_too_short').hit, rowOf(h6h, 'rise_leg_too_short').blocked, rowOf(h6h, 'rise_leg_start_high').hit, rowOf(h6h, 'rise_leg_start_high').activated, rowOf(h6h, 'rise_leg_start_high').blocked],
    [false, { gate: 'fp', code: 'factor_gate_rise_leg_start_high' }, false, false, true, true, true]);
  const h6m = mkEng({ ticks: normalTicks });
  const g6m = await run(h6m, STEADY, { riseLegSec: 40.2, riseLegStartVsFirstPct: 19.89 }); // Moonbix 0xdf4059f6…7777（用户点名的「高而短」案源：两线之外）
  check('D6g ★T292 案源边界：Moonbix 帧（40.2s / +19.89%）两臂都不命中 → 因子门放行（30~45s ∧ +15~20% 档不在本案权内）；两门行已激活未命中',
    [g6m.pass, g6m.primary, rowOf(h6m, 'rise_leg_too_short').hit, rowOf(h6m, 'rise_leg_too_short').activated, rowOf(h6m, 'rise_leg_start_high').hit, rowOf(h6m, 'rise_leg_start_high').activated],
    [true, null, false, true, false, true]);
  const h6u = mkEng({ ticks: normalTicks });
  const g6u = await run(h6u, UNFIRED_POLICY, { riseLegSec: 4.2, riseLegStartVsFirstPct: 46.82 }); // unfired 现行形状（PT113）+ 两臂都命中的帧
  check('D6h ★T292 只针对持续上涨：unfired 现行形状下同一帧（4.2s / +46.82%）两臂未激活且不计算（T376 按需裁剪）→ 因子门放行（未火低活的短腿是常态：三窗 23 张 48% 胜 +0.0973 B）',
    [g6u.pass, g6u.primary, rowOf(h6u, 'rise_leg_too_short').hit, rowOf(h6u, 'rise_leg_too_short').activated, rowOf(h6u, 'rise_leg_too_short').blocked, rowOf(h6u, 'rise_leg_start_high').hit, rowOf(h6u, 'rise_leg_start_high').activated, rowOf(h6u, 'rise_leg_start_high').blocked],
    [true, null, false, false, false, false, false, false]);

  // ── D6i~l T293 最后一分钟涌入的买单大多是超小额：引擎编排器端到端（_gateLayerEvaluate + 真 service 因子代）──
  const h6t = mkEng({ ticks: normalTicks });
  const g6t = await run(h6t, STEADY, { riseLegSec: 89, riseLegStartVsFirstPct: 5, buyCount60s: 13, tinyBuySharePct60s: 84.62 }); // 案源 链上领头羊 0xc2867c3e…7777 fire 帧
  check('D6i ★★ T293 steady + 案源 fire 帧（13 笔 / 84.62%）→ 因子门拒 factor_gate_tiny_buy_crowd（三元组全真、不变式成立）；下游三段未到达',
    [g6t.pass, g6t.primary, rowOf(h6t, 'tiny_buy_crowd').hit, rowOf(h6t, 'tiny_buy_crowd').activated, rowOf(h6t, 'tiny_buy_crowd').blocked, rowOf(h6t, 'tiny_buy_crowd').category, rowOf(h6t, 'tiny_buy_crowd').value,
      secOf(h6t).factorCheck.pass, secOf(h6t).factorCheck.reason, secOf(h6t).actFrontGate.status, secOf(h6t).cheatCheck.status, secOf(h6t).buyPoint.status],
    [false, { gate: 'fp', code: 'factor_gate_tiny_buy_crowd' }, true, true, true, 'participation', '买前60s买入13笔 超小额占比84.62%', false, 'tiny_buy_crowd', 'not_reached', 'not_reached', 'not_reached']);
  const h6n = mkEng({ ticks: normalTicks });
  const g6n = await run(h6n, STEADY, { riseLegSec: 89, riseLegStartVsFirstPct: 5, buyCount60s: 24, tinyBuySharePct60s: 45.83 }); // 成交多但占比 <75%（黑洞燃烧之外的对照形状）
  check('D6j ★T293 成交多但不是超小额（24 笔 / 45.83%）→ 因子门放行；门行已激活未命中',
    [g6n.pass, g6n.primary, rowOf(h6n, 'tiny_buy_crowd').hit, rowOf(h6n, 'tiny_buy_crowd').activated, rowOf(h6n, 'tiny_buy_crowd').blocked],
    [true, null, false, true, false]);
  const h6u2 = mkEng({ ticks: normalTicks });
  const g6u2 = await run(h6u2, UNFIRED_POLICY, { riseLegSec: 89, riseLegStartVsFirstPct: 5, buyCount60s: 13, tinyBuySharePct60s: 84.62 });
  check('D6k ★T293 只针对持续上涨 / 弱庄：unfired 现行形状下同一帧未激活且不计算（T376 按需裁剪）→ 因子门放行（未火类型唯一命中是一张赢家 蝴蝶神火 +8.7%）',
    [g6u2.pass, g6u2.primary, rowOf(h6u2, 'tiny_buy_crowd').hit, rowOf(h6u2, 'tiny_buy_crowd').activated, rowOf(h6u2, 'tiny_buy_crowd').blocked],
    [true, null, false, false, false]);
  const WEAK_POLICY = POINT_TYPES.find((t) => t.id === 'suspected_weak_zhuang').policy;
  const h6w = mkEng({ ticks: normalTicks });
  const g6w = await run(h6w, WEAK_POLICY, { riseLegSec: 89, riseLegStartVsFirstPct: 5, buyCount60s: 9, tinyBuySharePct60s: 88.89 }); // ヤントウ羊头 0xabdb3a40…7777 形状
  check('D6l ★T293 弱庄（policy 同 steady）+ 命中帧（9 笔 / 88.89%）→ 同样拒 factor_gate_tiny_buy_crowd（三窗弱庄 5 张 1 胜 Σ −0.0951 B）',
    [g6w.pass, g6w.primary, rowOf(h6w, 'tiny_buy_crowd').blocked], [false, { gate: 'fp', code: 'factor_gate_tiny_buy_crowd' }, true]);
  const h6z = mkEng({ ticks: normalTicks });
  const g6z = await run(h6z, STEADY, { riseLegSec: 89, riseLegStartVsFirstPct: 5 }); // 键缺席（旧 FA / 快照缺键）
  check('D6m T293 键缺席 fail-open：steady + 无两键帧 → 因子门放行、门行已激活未命中',
    [g6z.pass, rowOf(h6z, 'tiny_buy_crowd').hit, rowOf(h6z, 'tiny_buy_crowd').activated, rowOf(h6z, 'tiny_buy_crowd').blocked], [true, false, true, false]);

  // ── D6n~s T294 最后一分钟买入多为超小额·靠尘埃单凑够：引擎编排器端到端（_gateLayerEvaluate + 真 service 因子代 + 真快照构建）──
  //   heyi 0x4dd170e3…7777 形状（w1019，−22.7%）：最后 60 秒两笔大额之外全是 0.00099 尘买单——FA 两键 4 笔 / 50%（T293 够不着），
  //   门层快照近窗（含尘）18 笔 / 超小额 16（88.89%）/ 尘埃单 14。[距买点秒, 单笔 BNB, 钱包]（dt=110−距买点秒）
  const HEYI_BUYS = [[58, 0.0187173, 906], [54, 0.0000766764, 904], [46, 0.00759096, 902], [42.6, 0.000989971, 905], [42.3, 0.000989971, 905], [42, 0.000989971, 905],
    [41, 0.000990158, 905], [40.4, 0.000990146, 905], [40, 0.000990046, 905], [39.3, 0.0000128770, 904], [39, 0.000990048, 905], [10.4, 0.000990044, 905],
    [10, 0.000990044, 905], [9, 0.000989971, 905], [8, 0.00000279498, 904], [4, 0.395084, 903], [1, 0.00155150, 902], [0, 0.198033, 901]];
  const dustTicks = normalTicks.concat(HEYI_BUYS.map(([secAgo, bnb, wallet], k) => prow(110 - secAgo, 'buy', bnb, 1.02e-8, { wallet, block: 3000 + k, li: 0 })));
  const HEYI_FIRE = { riseLegSec: 89, riseLegStartVsFirstPct: 5, buyCount60s: 4, tinyBuySharePct60s: 50 };
  const h6d = mkEng({ ticks: dustTicks });
  const g6d = await run(h6d, STEADY, HEYI_FIRE);
  check('D6n ★★ T294 steady + heyi fire 帧（FA 4 笔 / 50%；快照含尘 18 笔 / 88.89% / 尘埃单 14）→ 因子门拒 factor_gate_dust_padded_crowd（三元组全真、读数与类别）；上一臂 tiny_buy_crowd 已激活未命中（互补）；下游三段未到达；终态 failed',
    [g6d.pass, g6d.primary, rowOf(h6d, 'dust_padded_crowd').hit, rowOf(h6d, 'dust_padded_crowd').activated, rowOf(h6d, 'dust_padded_crowd').blocked, rowOf(h6d, 'dust_padded_crowd').category, rowOf(h6d, 'dust_padded_crowd').value,
      rowOf(h6d, 'tiny_buy_crowd').hit, rowOf(h6d, 'tiny_buy_crowd').activated, rowOf(h6d, 'tiny_buy_crowd').blocked,
      secOf(h6d).factorCheck.pass, secOf(h6d).factorCheck.reason, secOf(h6d).actFrontGate.status, secOf(h6d).cheatCheck.status, secOf(h6d).buyPoint.status, h6d.statuses.length && h6d.statuses[0].reason],
    [false, { gate: 'fp', code: 'factor_gate_dust_padded_crowd' }, true, true, true, 'participation', '含尘买入18笔（尘埃单14笔）超小额占比88.89%｜不计尘埃单4笔/50%',
      false, true, false, false, 'dust_padded_crowd', 'not_reached', 'not_reached', 'not_reached', 'factor_gate_dust_padded_crowd']);
  const h6d2 = mkEng({ ticks: dustTicks });
  const g6d2 = await run(h6d2, STEADY, { riseLegSec: 89, riseLegStartVsFirstPct: 5, buyCount60s: 13, tinyBuySharePct60s: 84.62 }); // T293 已命中的帧（链上领头羊 13 笔 / 84.62%）
  check('D6o ★两臂互补：同一含尘快照 + T293 命中帧 → 由 tiny_buy_crowd 拒（归 T293），本臂门行不命中、不同时 blocked',
    [g6d2.pass, g6d2.primary, rowOf(h6d2, 'tiny_buy_crowd').blocked, rowOf(h6d2, 'dust_padded_crowd').hit, rowOf(h6d2, 'dust_padded_crowd').activated, rowOf(h6d2, 'dust_padded_crowd').blocked],
    [false, { gate: 'fp', code: 'factor_gate_tiny_buy_crowd' }, true, false, true, false]);
  const h6du = mkEng({ ticks: dustTicks });
  const g6du = await run(h6du, UNFIRED_POLICY, HEYI_FIRE);
  check('D6p ★T294 只针对持续上涨 / 弱庄（与 T293 同激活面）：unfired 现行形状下同一含尘快照未激活且不计算（T376 按需裁剪）→ 因子门放行',
    [g6du.pass, g6du.primary, rowOf(h6du, 'dust_padded_crowd').hit, rowOf(h6du, 'dust_padded_crowd').activated, rowOf(h6du, 'dust_padded_crowd').blocked],
    [true, null, false, false, false]);
  const h6dw = mkEng({ ticks: dustTicks });
  const g6dw = await run(h6dw, WEAK_POLICY, HEYI_FIRE);
  check('D6q T294 弱庄（policy 同 steady）+ heyi 帧 → 同样拒 factor_gate_dust_padded_crowd', [g6dw.pass, g6dw.primary, rowOf(h6dw, 'dust_padded_crowd').blocked], [false, { gate: 'fp', code: 'factor_gate_dust_padded_crowd' }, true]);
  const h6dz = mkEng({ ticks: dustTicks });
  const g6dz = await run(h6dz, STEADY, { riseLegSec: 89, riseLegStartVsFirstPct: 5 }); // FA 两键缺席（旧 FA / 快照缺键）
  check('D6r ★FA 键缺席不留缝：上一臂无从判断，本臂独自按含尘口径拒（并集恒等于含尘口径）', [g6dz.pass, g6dz.primary, rowOf(h6dz, 'dust_padded_crowd').blocked, rowOf(h6dz, 'tiny_buy_crowd').hit], [false, { gate: 'fp', code: 'factor_gate_dust_padded_crowd' }, true, false]);
  const h6dn = mkEng({ ticks: normalTicks });
  const g6dn = await run(h6dn, STEADY, HEYI_FIRE);
  check('D6s 无尘买单的票不误拦：健康形状（最后 60 秒买入 0 笔）+ 同一 FA 帧 → 因子门放行；本臂门行已激活未命中', [g6dn.pass, g6dn.primary, rowOf(h6dn, 'dust_padded_crowd').hit, rowOf(h6dn, 'dust_padded_crowd').activated, rowOf(h6dn, 'dust_padded_crowd').blocked], [true, null, false, true, false]);

  // ── D7 F6 事故现场反证：fpRetry 重评带类型 policy ──
  // service 桩模拟「臂差集生效」：opts.armExempt 含 holder_trend_loss → 放行；否则按全臂拒
  const policyAwareFp = async (token, meta, ctx, opts) => ({
    status: 'assessed', pass: Array.isArray(opts.armExempt) && opts.armExempt.includes('holder_trend_loss'),
    reason: Array.isArray(opts.armExempt) && opts.armExempt.includes('holder_trend_loss') ? null : 'holder_trend_loss',
    arms: [], rawHits: ['holder_trend_loss'], gates: FP.evaluateFactorPreBuy(base(), { trendFactors: opts.trendFactors }).gates.map((r) => (r.id === 'holder_trend_loss' ? { ...r, hit: true } : r)),
    trace: {}, pvp: {}, version: 'FP48',
  });
  async function retryRun(unified) {
    const h = mkEng({ ticks: normalTicks });
    h.eng._buyPointCheckService.evaluateFactorPreBuy = policyAwareFp;
    const tr = new FpRetryTracker();
    tr.register('0xtok', { legId: 'p16', signalId: 'sig-f6', budget: 2, nowMs: T0, strategyName: 'p16' });
    const leg = { id: 'p16', action: 'buy', signalGate: { maxTriggers: 1, fpRetry: 2 } };
    const dispatched = [];
    Object.assign(h.eng, {
      _gateLayerUnified: unified,
      _fpRetryEnsure: () => tr,
      _strategyEngine: { getAllStrategies: () => [leg] },
      _factorAggregator: { getTokenState: () => ({}) },
      _classifyPointType: () => ({ type: 'famous_holder_cold_pit', label: 'x', policy: GOLDEN, version: 'PT82', snapshot: {} }),
    });
    const resumed = await h.eng.__fpRetryTickInner('0xtok', TOK, { currentPriceBnb: 1e-8 }, T0 + 500,
      (r) => dispatched.push(r), {}, tr, tr.tickCheck('0xtok', T0 + 500), tr.pendingOf('0xtok'));
    return { h, tr, dispatched, resumed };
  }
  const legacyRun = await retryRun(false);
  const legacyAtt = (legacyRun.h.metas.find((m) => m.fpRetry) || {}).fpRetry;
  check('D7a 反证（旧链重评不带 policy）：豁免类型的重评按全臂评 → 仍拒、烧掉一次预算、不续跑',
    [legacyRun.resumed, legacyRun.dispatched.length, legacyAtt && legacyAtt.attempts.length, legacyAtt && legacyAtt.attempts[0].verdict, legacyRun.tr.pendingOf('0xtok') !== null],
    [false, 0, 1, 'reject', true]);
  const unifiedRun = await retryRun(true);
  check('D7b 统一门层重评带类型 policy（修 F6）：豁免臂不拦 → 重评通过 → 续跑并携带本次评估（零二次取数）',
    [unifiedRun.resumed, unifiedRun.dispatched.length, !!unifiedRun.dispatched[0].gateLayer, unifiedRun.dispatched[0].gateLayer.pass, unifiedRun.tr.pendingOf('0xtok') === null,
      unifiedRun.h.metas.some((m) => m.gateLayer && m.gateLayer.pointType && m.gateLayer.pointType.type === 'famous_holder_cold_pit'), unifiedRun.h.metas.some((m) => m.pointType)],
    [true, 1, true, true, true, true, false]);
  check('D7c 重评只取数一次（续跑复用重评结果=零二次取数）', unifiedRun.h.pulls(), 1);
  // 重评仍被拒：同样不覆写 metadata.pointType（信号终态保持触发时刻类型——与旧链一致，
  // 按类型统计的口径不随重评漂移）；本次重评所用类型只随 gateLayer.pointType 留痕
  {
    const h = mkEng({ ticks: normalTicks });
    h.eng._buyPointCheckService.evaluateFactorPreBuy = async () => ({ status: 'assessed', pass: false, reason: 'act_low', arms: ['act_low'], rawHits: ['act_low'], gates: FP.evaluateFactorPreBuy(base(), { trendFactors: {} }).gates, trace: {}, pvp: {}, version: 'FP48' });
    const tr = new FpRetryTracker();
    tr.register('0xtok', { legId: 'p16', signalId: 'sig-f6r', budget: 2, nowMs: T0, strategyName: 'p16' });
    Object.assign(h.eng, {
      _gateLayerUnified: true, _fpRetryEnsure: () => tr,
      _strategyEngine: { getAllStrategies: () => [{ id: 'p16', action: 'buy', signalGate: { maxTriggers: 1, fpRetry: 2 } }] },
      _factorAggregator: { getTokenState: () => ({}) },
      _classifyPointType: () => ({ type: 'famous_holder_cold_pit', label: 'x', policy: GOLDEN, version: 'PT82', snapshot: {} }),
    });
    const dispatched = [];
    const resumed = await h.eng.__fpRetryTickInner('0xtok', TOK, { currentPriceBnb: 1e-8 }, T0 + 500, (r) => dispatched.push(r), {}, tr, tr.tickCheck('0xtok', T0 + 500), tr.pendingOf('0xtok'));
    check('D7d 重评仍拒：不续跑、不覆写 metadata.pointType（只写五段+gateLayer）、gateLayer.pointType 记重评时刻类型',
      [resumed, dispatched.length, h.metas.some((m) => m.pointType), h.metas.some((m) => m.gateLayer && m.gateLayer.pointType && m.gateLayer.pointType.type === 'famous_holder_cold_pit' && m.gateLayer.pass === false), tr.pendingOf('0xtok') !== null],
      [false, 0, false, true, true]);
  }

  // ── D8 源码锁：两引擎分派 + 原门链保留 + 续跑复用 ──
  const fs = require('fs');
  const liveSrc = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
  const btSrc = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
  const absSrc = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
  for (const [nm, src] of [['实时', liveSrc], ['回测', btSrc]]) {
    ok(`D8a ${nm}引擎：统一门层旗标（三模块皆因子代 ∧ 启用）`, /this\._gateLayerUnified = !!\([\s\S]{0,420}_packFactor\('cheatCheck'\)[\s\S]{0,80}_packFactor\('actFrontGate'\)[\s\S]{0,80}_packFactor\('buyPointCheck'\)/.test(src));
    ok(`D8b ${nm}引擎：买路径按旗标分派，续跑优先复用 opts.resume.gateLayer（零二次取数）`, /if \(this\._gateLayerUnified === true\) \{[\s\S]{0,260}opts\.resume && opts\.resume\.gateLayer\) \? opts\.resume\.gateLayer\s*\n\s*: await this\._gateLayerEvaluate\(/.test(src));
    ok(`D8c ${nm}引擎：原门链（Jev 代/混代包回滚基线）仍在旗标 else 分支（_sgRecordTrigger→_factorGateEvaluate→_bpGateEvaluate 全在）`,
      /\} else \{\s*\n\s*\/\/ ↓↓↓ Jev 代 \/ 混代包：原门链（逐字保留[^\n]*\n\s*if \(!opts\.resume\) \{[\s\S]{0,400}?this\._sgRecordTrigger\([\s\S]{0,6000}?this\._factorGateEvaluate\([\s\S]{0,9000}?this\._bpGateEvaluate\([\s\S]{0,1400}?\/\/ ↑↑↑ 原门链结束 ↑↑↑/.test(src));
    ok(`D8d ${nm}引擎：统一门层不传 legacy 四挂点专用入参（awaitMs/cheatBurst），原挂点方法原样在场`, ['_factorGateEvaluate(', '_actFrontGateEvaluate(', '_cheatGateEvaluateBinary(', '_bpGateEvaluate('].every((m) => src.includes(m)));
  }
  ok('D8e 编排器零 Date.now（决策时钟全由入参/回测虚拟时刻承载；日志计时除外）', !/Date\.now\(/.test(absSrc.slice(absSrc.indexOf('async _gateLayerEvaluate('), absSrc.indexOf('T117 信号源门链·作弊门——**因子代挂点**'))));
  ok('D8f fpRetry 重评：统一分支带 pointTypePolicy+pointTypeInfo、旧分支原样', /_gateLayerUnified === true\) \{[\s\S]{0,1100}pointTypePolicy: _ptInfo \? _ptInfo\.policy : null,[\s\S]{0,120}pointTypeInfo: _ptInfo,[\s\S]{0,900}\} else \{[\s\S]{0,300}await this\._factorGateEvaluate\(tokenAddress/.test(absSrc));
  ok('D8h 重评路径不覆写 metadata.pointType（信号终态保持触发时刻类型）', !/if \(_ptInfo && p\.signalId\) \{\s*\n\s*try \{ await this\._updateSignalMetadata\(p\.signalId, \{ pointType: _ptInfo \}\)/.test(absSrc));
  ok('D8g 两引擎 service 构造未改（factorMode 注入各两处=cheatCheck/buyPointCheck 各一，未新增——G5 锁同源）', [(liveSrc.match(/factorMode:\s*_packFactor\(/g) || []).length, (btSrc.match(/factorMode:\s*_packFactor\(/g) || []).length], [2, 2]);
  void FourMemeWssTradingEngine; void BacktestEngine;
}
})().catch((e) => { fail++; console.error(e && e.stack || e); }).finally(() => {
  console.log(`\n${'='.repeat(60)}\n因子过滤门层单测：${pass} 通过，${fail} 失败`);
  process.exit(fail > 0 ? 1 : 0);
});
