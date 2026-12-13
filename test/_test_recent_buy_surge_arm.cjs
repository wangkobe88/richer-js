#!/usr/bin/env node
'use strict';
// T315 续十三：买点前短窗买入额过猛臂 recent_buy_surge（FP72 / PT141）零 DB 零网络单测
//   2026-12-09 用户「做一轮因子过滤优化吧，基于当前的 3 窗，试试看有没有可以优化的点」→ 因子扫描（台账 T315 续十二）
//   →「第一条先做成因子门臂，跑对拍看看」。
//   判据：买点前最近 20 笔成交（FA netBuyWinTrades 缺省）里的**买入额** tradesNetBuyShortWinBnb >= 2.8 B → 触发帧当场拒、不推迟。
//   ⚠键名带 NetBuy 但口径是短窗 Σ买（FA _netBuyWinFactors：不减卖出；净买比在 tradesNetBuyRatioShortWin）——
//     臂 id 用 recent_buy_surge，不沿用键名，防读成净额。
//   显式激活臂（ACTIVATION_ONLY）：不进常规臂链，仅 policy factorCheckArmActivate 激活才拦——激活方=even_liquidity_release。
// 覆盖：
//   A. 纯函数真值表（含 ★案源帧回归：T315g 基线实验真实 fire 帧，引擎落库快照转写）
//   B. 门层显式激活约束（常规 / armed / cheatOnly / 门行位置〔FP73 起末位让给巨大购买块臂〕/ 链序）
//   C. 注册表激活范围（恰均匀释放一类；★真 policy 经真门层分派；突变；★不变式；★事故现场式反证）
//   D. FA 键源（探针 / 环空=0 / ★口径=窗内买入额不减卖出）+ 信号页镜像 + 模板脚本版本
//   E. 接线源码锁（因子门 / 引擎分派 / 主包不变——触发是触发、过滤是过滤）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const { PACK_DEFINITION } = require('../scripts/deploy-trading-strategy.cjs');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ARM = 'recent_buy_surge';
const KEY = 'tradesNetBuyShortWinBnb';
const arm = (v) => FP.armRecentBuySurge(v === undefined ? {} : { [KEY]: v });
const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

console.log('A. 纯函数真值表 armRecentBuySurge');
check('A1 版本=FP74（本臂落地时 FP72；FP73=T313 续七 巨大购买块臂、FP74=T313 续十 大单钱包出货臂在其后追加）/ 常量 2.8 / 注册三件（显式激活臂集成员〔FP74 起退为第三位〕、门码、类别=活跃度流动性）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP81');
  assert.strictEqual(FP.RECENT_BUY_SURGE_MIN_BNB, 2.8);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'liquidity');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'liquidity');
});
check('A2 恰线边界：2.8 → hit；2.79 / 0 / -1 → 不命中；null / undefined / NaN / 字符串 / Infinity → fail-open 不命中且值如实 null', () => {
  assert.deepStrictEqual(arm(2.8), { hit: true, buyBnb: 2.8 });
  assert.deepStrictEqual(arm(2.79), { hit: false, buyBnb: 2.79 });
  assert.deepStrictEqual(arm(0), { hit: false, buyBnb: 0 });
  assert.deepStrictEqual(arm(-1), { hit: false, buyBnb: -1 });
  for (const v of [null, undefined, NaN, '3.2', Infinity, {}]) assert.deepStrictEqual(arm(v), { hit: false, buyBnb: null }, String(v));
  assert.deepStrictEqual(FP.armRecentBuySurge(null), { hit: false, buyBnb: null });
});
// 案源帧 = T315g 均匀释放臂基线版四窗（主包 v110 / PT140，famous 冻结关）成交信号 fire 时刻因子表（tradesNetBuyShortWinBnb，引擎落库快照转写）
const HIT_FRAMES = [
  ['BNBCAT 0x2350865d…7777（留出窗 −0.1195 B）', 6.3433], ['CRACK 0xfbca926a…7777（w1 −0.1019 B）', 6.216],
  ['🤚 0xbaf9bc92…7777（留出窗 −0.1122 B）', 3.9555], ['ALM 0xbae12725…7777（留出窗 −0.1271 B）', 3.7819],
  ['520 0x520dab11…7777（留出窗 −0.1171 B）', 3.125], ['秦始皇（同名的另一张票）0x0e89c180…7777（w1 −0.1169 B）', 3.146],
];
const PASS_FRAMES = [
  ['龙井 0x16d25779…7777（+0.2713 B，贴线下）', 2.7245], ['张多多 0x148f6e04…7777（+0.2224 B）', 2.7008], ['平等熊猫 0xfab8a3d6…7777（+0.1450 B）', 2.6239],
  ['秦始皇 0x515d1185…7777（用户正例）', 0.5665], ['春绿蛙 0x1c615957…7777（用户正例）', 1.5926],
  ['FTVM 0xaf1cd411…7777（用户正例）', 1.9508], ['ALM 0x1d8f5af0…7777（用户正例）', 1.348],
];
check('A3 ★案源帧回归：用户 review 过的 6 张亏票买点帧全部命中；线下赢家与 4 张点名正例全部放行', () => {
  for (const [name, v] of HIT_FRAMES) assert.strictEqual(arm(v).hit, true, name);
  for (const [name, v] of PASS_FRAMES) assert.strictEqual(arm(v).hit, false, name);
});
check('A4 ★金狗代价如实：两张金狗赢家也会被拦（币安先生 3.0988 / Ollie 2.8057）——已知代价，不是缺陷', () => {
  assert.strictEqual(arm(3.0988).hit, true);
  assert.strictEqual(arm(2.8057).hit, true);
});
check('A5 ★绝对额才是信号（线值不做比例）：买入额 ÷ 10 秒窗成交额同样的占比，绝对额不同 → 结论不同', () => {
  // 10 秒窗成交额 5 B、买入额占比 60% → 买入额 3.0 命中；10 秒窗成交额 1.5 B、占比 60% → 买入额 0.9 不命中
  assert.strictEqual(arm(5 * 0.6).hit, true);
  assert.strictEqual(arm(1.5 * 0.6).hit, false);
});

console.log('B. 门层显式激活约束');
const r0 = FP.evaluateFactorPreBuy(clean(), { trendFactors: { [KEY]: 3.9555 } });
check('B1 常规模式（无 armAllow）：命中照算展示 hit=true / activated=false / blocked=false，不拦、pass=true', () => {
  assert.deepStrictEqual([r0.pass, ...triple(r0, ARM), row(r0, ARM).category], [true, true, false, false, 'liquidity']);
  assert.ok(!r0.arms.includes(ARM));
  assert.strictEqual(r0.pass, !r0.gates.some((g) => g.blocked));
});
const r1 = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: { [KEY]: 3.9555 } });
check('B2 armed 模式（armAllow=[recent_buy_surge]）：命中 → 拒、reason=recent_buy_surge、三元组全真；线下（2.79）→ 放行且门行已激活未命中', () => {
  assert.deepStrictEqual([r1.pass, r1.reason, r1.arms, ...triple(r1, ARM)], [false, ARM, [ARM], true, true, true]);
  assert.strictEqual(r1.pass, !r1.gates.some((g) => g.blocked));
  const rLow = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: { [KEY]: 2.79 } });
  assert.deepStrictEqual([rLow.pass, rLow.reason, ...triple(rLow, ARM)], [true, null, false, true, false]);
});
check('B3 cheatOnly 不激活（显式激活臂不进常规臂链）', () => {
  const r = FP.evaluateFactorPreBuy(clean(), { armClass: 'cheat', trendFactors: { [KEY]: 3.9555 } });
  assert.deepStrictEqual([...triple(r, ARM)], [true, false, false]);
  assert.strictEqual(r.pass, true);
});
check('B4 ★门行位置=recent_buy_surge（mm_notorious_holder 之后、mm_giant_buy_block 之前——FP73 起末位让给巨大购买块臂，FP74 起再让给大单钱包出货臂）；展示：label / 值保留两位小数 / 判据线含 >=2.8 且写明口径', () => {
  const ids = r1.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 7], 'mm_pure_pair_share'); /* FP76 起末位=同块成对买入占比臂 */
  assert.strictEqual(ids[ids.length - 5], 'mm_pulse_leg'); /* FP77 起末位=整条腿一个桶臂 */
  assert.strictEqual(ids[ids.length - 4], 'steady_big_order'); /* FP78 起末位=持续上涨家族·大单买入臂 */
  assert.strictEqual(ids[ids.length - 3], 'steady_low_density'); /* FP79 起末位=持续上涨·参与密度低臂 */
  assert.strictEqual(ids[ids.length - 2], 'mm_burst_then_dry'); /* FP80 起门行末位=做市·短时突拉后流动性消减臂 */
  assert.strictEqual(ids[ids.length - 1], 'mm_holder_stall'); /* FP81 起门行末位=做市·持有人增长停滞臂 */
  assert.strictEqual(ids[ids.length - 6], 'mm_fast_block_pull'); /* FP77 起次末位=区块角度拉盘过快臂 */
  assert.strictEqual(ids[ids.length - 8], 'prior_buyers_gone');
  assert.strictEqual(ids[ids.length - 9], 'mm_big_buyer_dumping');
  assert.strictEqual(ids[ids.length - 10], 'mm_giant_buy_block');
  assert.strictEqual(ids[ids.length - 11], ARM);
  assert.strictEqual(ids[ids.length - 12], 'mm_notorious_holder');
  assert.strictEqual(ids[ids.length - 13], 'mm_heavy_sell_pressure');
  assert.strictEqual(row(r1, ARM).label, '活跃度·买点前短窗买入额过猛');
  assert.strictEqual(row(r1, ARM).value, '最近20笔买入额3.96B');
  assert.ok(row(r1, ARM).line.includes('>=2.8B') && row(r1, ARM).line.includes('买入额'), row(r1, ARM).line);
  assert.strictEqual(row(r1, ARM).line.includes('净买入'), false, '不得写成净买入（口径是 Σ买）');
  // 键缺席时值列如实「-」
  const rMiss = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: {} });
  assert.strictEqual(row(rMiss, ARM).value, '最近20笔买入额-');
});
check('B5 链序：与做市双门同命中 → 领拒因=链序在前的臂；本臂仍计入拦截集', () => {
  const both = FP.evaluateFactorPreBuy(clean(), {
    armAllow: [ARM, 'mm_heavy_sell_pressure', 'mm_notorious_holder'],
    trendFactors: { [KEY]: 3.9555, tradesNetBuyRatioLongWin: 30, currentVsLaunchPct: 150, notoriousWalletCircPct: 15.05 },
  });
  assert.strictEqual(both.reason, 'mm_heavy_sell_pressure');
  assert.deepStrictEqual(both.arms, ['mm_heavy_sell_pressure', 'mm_notorious_holder', ARM]);
  assert.deepStrictEqual([...triple(both, ARM)], [true, true, true]);
});

console.log('C. 注册表激活范围');
const TYPE = PTR.POINT_TYPES.find((t) => t.id === 'even_liquidity_release');
const BASE = PTR.POINT_TYPES.find((t) => t.id === 'early_liquidity_entry');
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy && policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(clean(), { ...engineOpts(policy), trendFactors: tf });
check('C1 ★激活方恰 even_liquidity_release 一类（注册表全类型防线）；清单恰 [recent_buy_surge]；版本 PT141', () => {
  const who = PTR.POINT_TYPES.filter((t) => t && t.policy && (t.policy.factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(who, ['even_liquidity_release']);
  assert.deepStrictEqual(TYPE.policy.factorCheckArmActivate, [ARM]);
  assert.strictEqual(TYPE.policy.factorCheckArms, 'skip');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT159');
  assert.ok(!(BASE.policy.factorCheckArmActivate || []).length, '原臂不激活');
  const a = GL.resolveGateActivation(TYPE.policy);
  assert.strictEqual(a.fp, 'skip');
  assert.deepStrictEqual(a.fpActiveArms, [ARM]);
});
const rs = viaReg(TYPE.policy, { [KEY]: 3.9555 });
check('C2 ★注册表真 policy 经真门层分派：均匀释放类型 + 命中帧 → 拒 reason=recent_buy_surge（三元组全真）；原臂类型同一帧放行', () => {
  assert.deepStrictEqual([rs.pass, rs.reason, rs.arms, ...triple(rs, ARM)], [false, ARM, [ARM], true, true, true]);
  const rb = viaReg(BASE.policy, { [KEY]: 3.9555 });
  assert.deepStrictEqual([rb.pass, rb.reason, ...triple(rb, ARM)], [true, null, true, false, false]);
});
check('C3 突变：清单撤掉本臂 → 同一帧放行（拦截完全来自注册表激活）；差集可撤（armExempt 列出本臂 → 只展示）', () => {
  const noAct = { ...TYPE.policy, factorCheckArmActivate: [] };
  assert.strictEqual(viaReg(noAct, { [KEY]: 3.9555 }).pass, true);
  const re = viaReg({ ...TYPE.policy, factorCheckArmExempt: [ARM] }, { [KEY]: 3.9555 });
  assert.deepStrictEqual([re.pass, ...triple(re, ARM)], [true, true, false, false]);
});
check('C4 其余类型逐个经真门层分派：同一命中帧一律放行且本臂不激活（含 steady / 弱庄 替换式、unfired 叠加式、做市双门、normal）', () => {
  let n = 0;
  for (const t of PTR.POINT_TYPES) {
    if (!t || !t.policy || t.id === 'even_liquidity_release') continue;
    n++;
    const r = viaReg(t.policy, { [KEY]: 3.9555 });
    assert.strictEqual(r.pass, true, `${t.id} 不应被本臂拦`);
    assert.strictEqual(row(r, ARM).activated, false, `${t.id} 不应激活本臂`);
    assert.strictEqual(row(r, ARM).blocked, false, `${t.id}`);
  }
  assert.ok(n >= 15, '类型数 ' + n);
});
check('C5 ★不变式：本臂激活不激活任何其它门——均匀释放 armed 下，未命中帧 = 无任何门拦（pass / 无 blocked / 其余门行全部未激活，等价于原臂的因子门直通放行）；命中帧 = 被拦的门行恰只有本臂', () => {
  // 原臂 policy = skip 且无激活清单 → 引擎的因子门整段直通（门层 fpEffectivePass），不评估；所以基线语义就是「放行」。
  //   本断言锁的是：armed 只多出本臂这一道可拦的门，其余门（全豁免）仍是只算展示。
  const othersNotActivated = (r) => r.gates.filter((g) => g.id !== ARM).every((g) => g.activated === false && g.blocked === false);
  for (const tf of [{}, { [KEY]: 2.79 }, { [KEY]: 0 }, { [KEY]: 2.7245, bundleBlockDensityPct: 80, actTotalBnb30s: 6 }]) {
    const a = viaReg(TYPE.policy, tf);
    assert.deepStrictEqual([a.pass, a.reason, a.arms], [true, null, []], JSON.stringify(tf));
    assert.deepStrictEqual(a.gates.filter((g) => g.blocked).map((g) => g.id), [], JSON.stringify(tf));
    assert.ok(othersNotActivated(a), JSON.stringify(tf));
    assert.strictEqual(a.pass, !a.gates.some((g) => g.blocked));
  }
  const hitRun = viaReg(TYPE.policy, { [KEY]: 3.9555 });
  assert.deepStrictEqual(hitRun.gates.filter((g) => g.blocked).map((g) => g.id), [ARM]);
  assert.ok(othersNotActivated(hitRun));
});
check('C6 ★事故现场式反证：用户 review 过的亏票帧（BNBCAT / 520 / 秦始皇〔另一张〕/ CRACK / 🤚）——原臂 policy 放行 → 均匀释放 policy 拦；点名正例帧两边都放行', () => {
  for (const [, v] of HIT_FRAMES) {
    assert.strictEqual(viaReg(BASE.policy, { [KEY]: v }).pass, true, '原臂放行 ' + v);
    assert.strictEqual(viaReg(TYPE.policy, { [KEY]: v }).reason, ARM, '均匀释放拦 ' + v);
  }
  for (const [, v] of PASS_FRAMES) {
    assert.strictEqual(viaReg(TYPE.policy, { [KEY]: v }).pass, true, '正例放行 ' + v);
  }
});

console.log('D. FA 键源 + 信号页镜像');
check('D1 FA：tradesNetBuyShortWinBnb 在探针键集；环空 → 0（有证据零值 → 不命中）；★口径=最近 20 笔成交里的买入额（不减卖出、窗外不计）', () => {
  const fa = new FA({});
  assert.ok(fa.getFactorKeys().has(KEY));
  assert.strictEqual(fa._netBuyWinFactors({ _activityEvents: [] })[KEY], 0);
  assert.strictEqual(arm(fa._netBuyWinFactors({ _activityEvents: [] })[KEY]).hit, false);
  // 环尾 20 笔：窗外 5 笔大买（每笔 5 B）不计；窗内 16 买 ×0.2 + 4 卖 ×9（卖单再大也不减买入额）→ 3.2
  const evts = [];
  for (let i = 0; i < 5; i++) evts.push({ buy: true, bnb: 5 });
  for (let i = 0; i < 16; i++) evts.push({ buy: true, bnb: 0.2 });
  for (let i = 0; i < 4; i++) evts.push({ buy: false, bnb: 9 });
  const v = fa._netBuyWinFactors({ _activityEvents: evts })[KEY];
  assert.strictEqual(v, +(16 * 0.2).toFixed(4));
  assert.strictEqual(arm(v).hit, true);
  // 对照：窗内买入额 2.79 → 不命中
  const small = [];
  for (let i = 0; i < 20; i++) small.push({ buy: true, bnb: 0.1395 });
  assert.strictEqual(arm(fa._netBuyWinFactors({ _activityEvents: small })[KEY]).hit, false);
});
check('D2 信号页类别镜像含 recent_buy_surge: liquidity，且镜像键集 ≡ 后端类别表键集', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/recent_buy_surge:\s*'liquidity'/.test(js));
  const m = js.match(/const FACTOR_GATE_CATEGORY_BY_ID\s*=\s*\{([\s\S]*?)\n\s*\};/);
  assert.ok(m, '前端镜像对象 FACTOR_GATE_CATEGORY_BY_ID');
  const keys = [...m[1].matchAll(/(?:^|[\s,{])([a-z0-9_]+):\s*'/g)].map((g) => g[1]).sort();
  assert.deepStrictEqual(keys, Object.keys(FP.FACTOR_GATE_CATEGORY_BY_ID).sort());
});
check('D3 信号页模板脚本版本已 bump（≥450）', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 450, 'v=' + v);
});

console.log('E. 接线源码锁');
const FP_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
check('E1 因子门：臂读 fire 因子表（opts.trendFactors）/ 命中码并入 onlyHits / buildFactorGates parts 含本臂 / 门行 / 导出；常规臂链绝不含', () => {
  assert.ok(/const recentBuySurge = armRecentBuySurge\(opts\.trendFactors \|\| null\);/.test(FP_SRC));
  assert.ok(/\.\.\.mmNotoriousHolderCode, \.\.\.recentBuySurgeCode, \.\.\.mmGiantBuyBlockCode, \.\.\.mmBigBuyerDumpingCode, \.\.\.priorBuyersGoneCode, \.\.\.mmPurePairShareCode, \.\.\.mmFastBlockPullCode, \.\.\.mmPulseLegCode, \.\.\.steadyBigOrderCode, \.\.\.steadyLowDensityCode, \.\.\.mmBurstThenDryCode, \.\.\.mmHolderStallCode\]/.test(FP_SRC)); // FP73 起末位让给巨大购买块臂、FP74 起再让给大单钱包出货臂、FP75 起让给前期买家已跑光臂、FP76 起让给同块成对买入占比臂
  assert.ok(/mmNotoriousHolder, recentBuySurge, mmGiantBuyBlock, mmBigBuyerDumping, priorBuyersGone, mmPurePairShare, mmFastBlockPull, mmPulseLeg, steadyBigOrder, steadyLowDensity, mmBurstThenDry, mmHolderStall, holderTrendLoss/.test(FP_SRC));
  assert.ok(/id: 'recent_buy_surge', label: '活跃度·买点前短窗买入额过猛'/.test(FP_SRC));
  assert.ok(/RECENT_BUY_SURGE_MIN_BNB, armRecentBuySurge,/.test(FP_SRC));
  const set = FP_SRC.match(/const ACTIVATION_ONLY_ARM_CODES = new Set\(\[([^\]]*)\]\)/)[1];
  const codes = [...set.matchAll(/'([a-z0-9_]+)'/g)].map((g) => g[1]);
  assert.strictEqual(codes[codes.length - 11], ARM); // FP73 起显式激活臂集末位=mm_giant_buy_block、FP74 起=mm_big_buyer_dumping、FP75 起=prior_buyers_gone、FP76 起=mm_pure_pair_share、FP77 起=两条点位形态臂，本臂退为第七位
  assert.strictEqual(codes[codes.length - 10], 'mm_giant_buy_block');
  assert.strictEqual(codes[codes.length - 9], 'mm_big_buyer_dumping');
  assert.strictEqual(codes[codes.length - 8], 'prior_buyers_gone');
  assert.strictEqual(codes[codes.length - 7], 'mm_pure_pair_share');
  assert.strictEqual(codes[codes.length - 5], 'mm_pulse_leg');
  assert.strictEqual(codes[codes.length - 4], 'steady_big_order'); /* FP78 起末位=持续上涨家族·大单买入臂 */
  assert.strictEqual(codes[codes.length - 3], 'steady_low_density'); /* FP79 起末位=持续上涨·参与密度低臂 */
  assert.strictEqual(codes[codes.length - 2], 'mm_burst_then_dry'); /* FP80 起门行末位=做市·短时突拉后流动性消减臂 */
  assert.strictEqual(codes[codes.length - 1], 'mm_holder_stall'); /* FP81 起门行末位=做市·持有人增长停滞臂 */
  assert.strictEqual(codes[codes.length - 6], 'mm_fast_block_pull');
  assert.strictEqual(new Set(codes).size, codes.length);
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP81');
});
check('E2 引擎分派：类型 policy 的 fpActiveArms → skip 走 armAllow（替换式）、其余走 armAdd（叠加式）；两条通用通路源码在场', () => {
  const eng = fs.readFileSync(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'), 'utf8');
  assert.ok(/activation\.fp === 'skip' && activation\.fpActiveArms\.length \? \{ armAllow: activation\.fpActiveArms \} : \{\}/.test(eng));
  assert.ok(/activation\.fp !== 'skip' && activation\.fpActiveArms\.length \? \{ armAdd: activation\.fpActiveArms \} : \{\}/.test(eng));
  const gl = fs.readFileSync(path.join(__dirname, '..', 'src', 'trading-engine', 'core', 'gate-layer.js'), 'utf8');
  assert.ok(/fpActiveArms: Array\.isArray\(p\.factorCheckArmActivate\) \? p\.factorCheckArmActivate\.slice\(\) : \[\]/.test(gl));
});
check('E3 ★主包不变：P25 腿 condition ≡ 注册表判据（两层同文），不含买入额子句——触发是触发、过滤是过滤；腿仍绑定 even_liquidity_release', () => {
  const p25 = PACK_DEFINITION.buyLegs.find((b) => b.priority === 25);
  assert.strictEqual(p25.pointType, 'even_liquidity_release');
  assert.strictEqual(p25.condition, TYPE.condition);
  assert.strictEqual(p25.condition.includes(KEY), false);
  assert.strictEqual(TYPE.condition.includes(KEY), false);
  // 腿的触发预算不动：maxTriggers 1 / fpRetry 0（被本臂拒=消耗预算，不做门内重评）
  assert.strictEqual(p25.signalGate.maxTriggers, 1);
  assert.strictEqual(p25.signalGate.fpRetry, 0);
});

console.log(`_test_recent_buy_surge_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
