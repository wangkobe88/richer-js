/**
 * T189 burst 承接冷盘两批卖出——单测（零 DB 零网络）
 *
 * 覆盖：
 * 1. locateBurstCrew 波窗定位 + crew 冻结（四主案夹具：577c 同块捆绑波/583a fire
 *    在波中段/6bd2 单块农场/c97a 波尾延续+跟进承接）
 * 2. buildBurstCooldownView 承接分桶（crew 剔除/ownWallet 排除/null wallet 行/
 *    defer 乱序容忍）
 * 3. evaluateBurstCooldown 状态机（批1 触发/免疫、批2 快线 c97a 反证、批2 兜底
 *    583a 反证、release、未到时点 none）
 * 4. FA 集成（ring 记录开关/arm/view/clearBuyState 同步清理/defer 两段喂食）
 * 5. 配置缺省（BURST_COOLDOWN_DEFAULTS 甜点线值锁定 X=0.1/Y=0.05——Y=0.1 会
 *    误杀 c97a〔nb2=0.098〕，线值敏感点留档）
 */
'use strict';

const assert = require('assert');
const path = require('path');
const {
  BURST_COOLDOWN_DEFAULTS,
  locateBurstCrew,
  buildBurstCooldownView,
  evaluateBurstCooldown,
} = require('../src/trading-engine/core/burst-cooldown-exit');

let passed = 0, failed = 0;
function T(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

const CFG = { ...BURST_COOLDOWN_DEFAULTS };
const t0 = 1_700_000_000_000;

// ── 夹具工厂：tick 行（ms 偏移、钱包、方向、额）──
const rows = (arr) => arr.map(([dms, side, w, bnb]) => ({ ms: t0 + dms, side, w, bnb }));
const B = (dms, w, bnb) => [dms, 'buy', w, bnb];
const S = (dms, w, bnb) => [dms, 'sell', w, bnb];

console.log('== 1. locateBurstCrew 波窗定位 ==');

T('577c 形状：fire 前静默后同块捆绑波 → crew=波内买钱包（fire 后波尾 1 笔也在窗内）', () => {
  // 历史：t-90s 首买/首卖；波：t-1s~t+1s 7 笔（fire=波第 6 笔=t0）；fire 后砸盘卖
  const ring = rows([
    S(-90000, 'w_early', 0.288), B(-90000, 'w_first', 0.3),
    // 波（3 块 7 笔）
    B(-1000, 'w_c1', 0.1485), B(-1000, 'w_c2', 0.1485),
    B(-500, 'w_b1', 0.10), B(-500, 'w_b2', 0.15), B(-500, 'w_b3', 0.0594), B(-500, 'w_b4', 0.13),
    B(+1000, 'w_top', 0.177), // fire 后 1s 波尾（END_GRACE 5s 内）
    S(+4000, 'w_top', 0.17), B(+5000, 'w_late', 0.069),
  ]);
  const crew = locateBurstCrew(ring, t0);
  assert.ok(crew, '应定位到波窗');
  assert.strictEqual(crew.crewSet.size, 7, `波成员 7（含 fire 后 1s 波尾），实际 ${crew.crewSet.size}`);
  assert.ok(crew.crewSet.has('w_top'), '波尾笔钱包在 crew（fire+5s 宽限内）');
  assert.ok(!crew.crewSet.has('w_first'), '60s 外的首买不进 crew');
});

T('583a 形状：fire 在波中段 → 波后半段的续买钱包全是 crew（自拉延续不算承接）', () => {
  const ring = rows([
    B(-2000, 'w_p1', 0.55), B(-1000, 'w_p2', 0.22),
    // fire=t0 后波继续（同波钱包续买 + 新成员——全部在 fire+5s 宽限窗内=crew）
    B(+500, 'w_p3', 0.30), B(+1500, 'w_p4', 0.28), B(+2000, 'w_p2', 0.22),
    S(+30000, 'w_dump', 0.5),
  ]);
  const crew = locateBurstCrew(ring, t0);
  assert.ok(crew.crewSet.has('w_p3') && crew.crewSet.has('w_p4'), 'fire 后 2s 内的波成员在 crew');
  // +2s 的 w_p2 续买在窗内（同波）；承接视图应把这些全部剔除
  const arm = { t0Ms: t0, ownWallets: new Set() };
  const view = buildBurstCooldownView(ring, arm, CFG);
  assert.strictEqual(view.w1Bnb, 0, `fire 后波内续买被 crew 剔除，w1 承接=0，实际 ${view.w1Bnb}`);
});

T('fire 前无行、fire+1s 单行 → 宽限窗内单行成窗（crew=该钱包，承接空=量门兜底）', () => {
  const ring = rows([B(+1000, 'w_a', 0.01)]); // fire 后才有行（宽限窗内）
  const crew = locateBurstCrew(ring, t0);
  assert.ok(crew && crew.crewSet.size === 1, '宽限窗内行参与波窗定位（fire 波中段语义）');
  const view = buildBurstCooldownView(ring, { t0Ms: t0, ownWallets: new Set() }, CFG);
  assert.strictEqual(view.w1Bnb, 0, '唯一行是 crew 自身 → 承接 0（量门兜底判定，宁不拦不冒充由放行余量保障）');
});

// ── T199c 平手破除（2026-11-20 修复，0x4509 案立法）──
// 旧形状 `n > best.n` 严格大于 = first-found 判更早窗；新 = n 并列依次比
// 窗内买力大者 → 窗末更晚。以下四夹具锁死破除序。
T('T199c·0x4509 事故现场：贴 fire 真波 0.4159B vs 13s 前旧回补簇（含恰 5s 边界卖单）→ crew=真波四户', () => {
  const ring = rows([
    // 旧簇：t-47s 两笔卖（老持仓出货）+ t-42s 同钱包回补——[−47s,−42s] 恰好 5s
    // 边界（≤WIN 含端点）凑出 4 行簇，first-found 旧逻辑判它赢（crewBnb 0.0988）
    S(-47000, 'w_old1', 0.1185), S(-47000, 'w_old2', 0.1321),
    B(-42000, 'w_old1', 0.0494), B(-42000, 'w_old2', 0.0494),
    B(-38000, 'w_old1', 0.0247), B(-38000, 'w_old2', 0.0247),
    // 真波：t-1s~t0 四户 0.4159B——触发本买的波
    B(-1000, 'w_c1', 0.0988), B(-1000, 'w_c2', 0.0989),
    B(0, 'w_c3', 0.1292), B(0, 'w_c4', 0.0890),
  ]);
  const crew = locateBurstCrew(ring, t0);
  assert.strictEqual(crew.crewSet.size, 4, `真波四户，实际 ${crew.crewSet.size}`);
  assert.ok(crew.crewSet.has('w_c3') && crew.crewSet.has('w_c4'), 't0 同秒波成员在 crew');
  assert.ok(!crew.crewSet.has('w_old1') && !crew.crewSet.has('w_old2'), '旧回补钱包不进 crew');
  assert.ok(Math.abs(crew.crewBnb - 0.4159) < 1e-9, `crewBnb=0.4159，实际 ${crew.crewBnb}`);
  // 事故反证：同秒波内续买（旧逻辑误计承接 0.218B 救活批1）→ 现在 w1=0、批1 15s 即触发
  //（修复救不了本案——判死更早是记账正确化的知情效果）
  const view = buildBurstCooldownView(ring, { t0Ms: t0, ownWallets: new Set() }, CFG);
  assert.strictEqual(view.w1Bnb, 0, `波内续买剔除后 w1=0，实际 ${view.w1Bnb}`);
  const v = evaluateBurstCooldown(view, t0 + 15000, CFG);
  assert.ok(v && v.action === 'sell' && v.batch === 'w1', '批1 15s 触发');
});

T('T199c·买力第一序：平手时旧窗买力 0.5B > 贴 fire 窗 0.296B → crew 判旧窗（不盲信「更晚」）', () => {
  const ring = rows([
    B(-40000, 'w_a', 0.125), B(-40000, 'w_b', 0.125),
    B(-36000, 'w_a', 0.125), B(-36000, 'w_b', 0.125),
    B(-1000, 'w_c', 0.074), B(-1000, 'w_d', 0.074),
    B(0, 'w_c', 0.074), B(0, 'w_d', 0.074),
  ]);
  const crew = locateBurstCrew(ring, t0);
  assert.ok(crew.crewSet.has('w_a') && crew.crewSet.has('w_b') && crew.crewSet.size === 2, '买力更强的旧窗胜');
  assert.ok(Math.abs(crew.crewBnb - 0.5) < 1e-9);
});

T('T199c·等买力兜底：n 与买力全平 → 窗末更晚（贴 fire）者胜', () => {
  const ring = rows([
    B(-50000, 'w_x1', 0.1), B(-50000, 'w_x2', 0.1),
    B(-46000, 'w_x1', 0.1), B(-46000, 'w_x2', 0.1),
    B(-1000, 'w_y1', 0.1), B(-1000, 'w_y2', 0.1),
    B(0, 'w_y1', 0.1), B(0, 'w_y2', 0.1),
  ]);
  const crew = locateBurstCrew(ring, t0);
  assert.ok(crew.crewSet.has('w_y1') && crew.crewSet.has('w_y2') && crew.crewSet.size === 2, '同买力取更贴 fire 的窗');
});

T('T199c·卖单簇不产空 crew：前卖簇（0 买力）与后买簇平密度 → 买簇胜（旧 first-found 判卖簇→crew 空=承接全量误计）', () => {
  const ring = rows([
    S(-40000, 'w_dump1', 0.3), S(-40000, 'w_dump2', 0.3),
    S(-36000, 'w_dump1', 0.2), S(-36000, 'w_dump2', 0.2),
    B(-1000, 'w_b1', 0.15), B(-1000, 'w_b2', 0.15),
    B(0, 'w_b3', 0.15), B(0, 'w_b4', 0.15),
  ]);
  const crew = locateBurstCrew(ring, t0);
  assert.strictEqual(crew.crewSet.size, 4, `买簇四户，实际 ${crew.crewSet.size}`);
  assert.ok(crew.crewSet.has('w_b1') && !crew.crewSet.has('w_dump1'), '卖单簇钱包不进 crew');
  assert.ok(Math.abs(crew.crewBnb - 0.6) < 1e-9);
});

console.log('== 2. buildBurstCooldownView 承接分桶 ==');

T('crew/own/null-wallet 三重排除 + w1/w2 分桶 + lastAbs 时刻', () => {
  const ring = rows([
    B(-1000, 'crew_a', 0.5),            // 波成员（crew）
    B(+2000, 'crew_a', 0.2),            // crew 续买 → 不计
    B(+3000, 'own_me', 0.25),           // 自己的钱包 → 不计（live 自买防豁免）
    B(+4000, null, 0.3),                // null wallet 行 → 计量不计人（不进承接）
    B(+10000, 'absorb1', 0.12),         // w1 承接
    B(+12000, 'absorb1', 0.06),         // w1 承接（lastAbs1=12s）
    B(+20000, 'absorb2', 0.07),         // w2 承接（lastAbs2=20s）
  ]);
  const view = buildBurstCooldownView(ring, { t0Ms: t0, ownWallets: new Set(['own_me']) }, CFG);
  assert.strictEqual(view.w1Bnb, 0.18, `w1=0.12+0.06，实际 ${view.w1Bnb}`);
  assert.strictEqual(view.w2Bnb, 0.07, `w2=0.07，实际 ${view.w2Bnb}`);
  assert.strictEqual(view.lastAbs1Ms, t0 + 12000);
  assert.strictEqual(view.lastAbs2Ms, t0 + 20000);
  // crew 窗=[-1000,+4000]（宽限 5s 内 4 行）→ crew_a+own_me 都在窗内（own 进 crew
  // 无碍——own 集合本就排除）；null wallet 行计量不计人不进
  assert.strictEqual(view.crewSize, 2);
});

T('defer 乱序容忍：ring 无序排列 → 按 ms 过滤分桶不变', () => {
  const mk = (d, w, b) => ({ ms: t0 + d, side: 'buy', w, bnb: b });
  const ordered = [mk(-1000, 'crew', 0.5), mk(5000, 'a1', 0.1), mk(16000, 'a2', 0.2)];
  const shuffled = [mk(16000, 'a2', 0.2), mk(-1000, 'crew', 0.5), mk(5000, 'a1', 0.1)];
  const v1 = buildBurstCooldownView(ordered, { t0Ms: t0, ownWallets: new Set() }, CFG);
  const v2 = buildBurstCooldownView(shuffled, { t0Ms: t0, ownWallets: new Set() }, CFG);
  assert.deepStrictEqual({ w1: v1.w1Bnb, w2: v1.w2Bnb }, { w1: v2.w1Bnb, w2: v2.w2Bnb });
  assert.strictEqual(v1.w1Bnb, 0.1);
});

console.log('== 3. evaluateBurstCooldown 状态机 ==');

T('批1：15s 承接 0.069<0.1 → sell-w1（577c 案）', () => {
  const view = { t0Ms: t0, crewSize: 7, crewBnb: 0.91, w1Bnb: 0.069, w2Bnb: 0.05, w2SoFarBnb: 0.05, lastAbs1Ms: t0 + 5000, lastAbs2Ms: null };
  const v = evaluateBurstCooldown(view, t0 + 15000, CFG);
  assert.ok(v && v.action === 'sell' && v.batch === 'w1');
  assert.strictEqual(v.info.w1Bnb, 0.069);
});

T('批1 免疫：c97a w1=0.17≥0.1 → 不触发批1（回落其它分支判定）', () => {
  const view = { t0Ms: t0, crewSize: 5, crewBnb: 0.8, w1Bnb: 0.17, w2Bnb: 0.098, w2SoFarBnb: 0.098, lastAbs1Ms: t0 + 3000, lastAbs2Ms: t0 + 19000 };
  const v = evaluateBurstCooldown(view, t0 + 15000, CFG);
  assert.strictEqual(v, null, '15s 时点：w1 过线 → 无动作（未到 23s 快线）');
});

T('批2 快线 c97a 反证：t+19s 承接 0.098≥Y → 23s 枯竭判定不触发（量门免疫）', () => {
  // 23s 时点：w2 累计（截至 ring 末）=0.098（t+19 已发生）≥0.05 → 快线量门拦截
  const view = { t0Ms: t0, crewSize: 5, crewBnb: 0.8, w1Bnb: 0.17, w2Bnb: 0.098, w2SoFarBnb: 0.098, lastAbs1Ms: t0 + 3000, lastAbs2Ms: t0 + 19000 };
  const v = evaluateBurstCooldown(view, t0 + 23000, CFG);
  assert.strictEqual(v, null, `23s：lastAbs2=19s 距 23s 仅 4s<8s 且量 0.098≥0.05 → none，实际 ${JSON.stringify(v)}`);
});

T('批2 快线命中：段内承接 0.02<Y ∧ 枯竭 8s → 23s sell-w2-fast', () => {
  const view = { t0Ms: t0, crewSize: 6, crewBnb: 1.8, w1Bnb: 0.25, w2Bnb: 0.02, w2SoFarBnb: 0.02, lastAbs1Ms: t0 + 4000, lastAbs2Ms: t0 + 16000 };
  const v = evaluateBurstCooldown(view, t0 + 24000, CFG);
  assert.ok(v && v.action === 'sell' && v.batch === 'w2-fast', `实际 ${JSON.stringify(v)}`);
});

T('批2 兜底：30s 段末承接 0<0.05 → sell-w2-final（583a 案两窗全零）', () => {
  const view = { t0Ms: t0, crewSize: 8, crewBnb: 1.34, w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: null, lastAbs2Ms: null };
  // 注意 w1=0<0.1 → 批1 先触发（583a 实际形状 fire 在波中段 w1 被 crew 吃光）
  const v1 = evaluateBurstCooldown(view, t0 + 15000, CFG);
  assert.ok(v1 && v1.batch === 'w1', '583a 形状批1 即触发');
  // w1 过线的兜底形状（w1=0.15、w2=0）：
  const view2 = { ...view, w1Bnb: 0.15 };
  const v2 = evaluateBurstCooldown(view2, t0 + 30000, CFG);
  assert.ok(v2 && v2.action === 'sell' && v2.batch === 'w2-final', `实际 ${JSON.stringify(v2)}`);
});

T('release：30s 段末承接 0.098≥0.05 → 解除（c97a 案）', () => {
  const view = { t0Ms: t0, crewSize: 5, crewBnb: 0.8, w1Bnb: 0.17, w2Bnb: 0.098, w2SoFarBnb: 0.098, lastAbs1Ms: t0 + 3000, lastAbs2Ms: t0 + 19000 };
  const v = evaluateBurstCooldown(view, t0 + 30000, CFG);
  assert.ok(v && v.action === 'release');
});

T('未到时点：14s → null（含批1 前）', () => {
  const view = { t0Ms: t0, crewSize: 7, crewBnb: 0.9, w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: null, lastAbs2Ms: null };
  assert.strictEqual(evaluateBurstCooldown(view, t0 + 14000, CFG), null);
});

T('批1 迟到扫描仍有效：20s 扫描点 w1 仍不足 → sell-w1（1s 粒度不丢批1）', () => {
  const view = { t0Ms: t0, crewSize: 7, crewBnb: 0.9, w1Bnb: 0.03, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: t0 + 2000, lastAbs2Ms: null };
  const v = evaluateBurstCooldown(view, t0 + 20000, CFG);
  assert.ok(v && v.batch === 'w1');
});

T('线值锁定：默认 X=0.1/Y=0.05/15s/8s/30s（c97a nb2=0.098 与 Y 间余量 0.048——Y=0.1 误杀 c97a 案）', () => {
  assert.strictEqual(BURST_COOLDOWN_DEFAULTS.check1Sec, 15);
  assert.strictEqual(BURST_COOLDOWN_DEFAULTS.check1MinAbsorbBnb, 0.1);
  assert.strictEqual(BURST_COOLDOWN_DEFAULTS.check2ConfirmSec, 8);
  assert.strictEqual(BURST_COOLDOWN_DEFAULTS.check2Sec, 30);
  assert.strictEqual(BURST_COOLDOWN_DEFAULTS.check2MinAbsorbBnb, 0.05);
});

console.log('== 4. FA 集成（ring/arm/view/clear） ==');

const FA_PATH = path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js');
const FourMemeFactorAggregator = require(FA_PATH);

const mkFa = (enabled) => {
  const fa = new FourMemeFactorAggregator({}, null);
  if (enabled) fa.setBurstCrewRingEnabled(true);
  return fa;
};
const tk = (fa, token, ms, side, wallet, bnb) => fa.processTick({
  token_address: token, timestamp: ms, trade_type: side,
  sender_address: wallet, trader_address: wallet || 'fallback_trader',
  bnb_amount: bnb, token_amount: 1, block_number: 1, price_bnb: 5e-9,
}, { emitFactors: false });

T('FA ring 记录 + arm + view 全链（577c 夹具端到端）', () => {
  const fa = mkFa(true);
  const tok = 'tok_a';
  tk(fa, tok, t0 - 90000, 'sell', 'w_early', 0.288);
  for (const [w, b] of [['w_c1', 0.1485], ['w_c2', 0.1485]]) tk(fa, tok, t0 - 1000, 'buy', w, b);
  for (const [w, b] of [['w_b1', 0.10], ['w_b2', 0.15], ['w_b3', 0.0594], ['w_b4', 0.13]]) tk(fa, tok, t0 - 500, 'buy', w, b);
  tk(fa, tok, t0 + 1000, 'buy', 'w_top', 0.177);
  // 买入成交（t0）→ arm
  fa.setBuyState(tok, { buyPriceBnb: 6.9e-9, buyPriceUsd: 1, buyTime: t0 });
  assert.strictEqual(fa.armBurstCooldown(tok, t0, []), true);
  // fire 后承接：0.069（新钱包）+ 卖单
  tk(fa, tok, t0 + 4000, 'sell', 'w_top', 0.17);
  tk(fa, tok, t0 + 5000, 'buy', 'w_late', 0.069);
  const view = fa.getBurstCooldownView(tok, CFG);
  assert.strictEqual(view.crewSize, 7, `波成员 7，实际 ${view.crewSize}`);
  assert.strictEqual(view.w1Bnb, 0.069, `承接=0.069（波尾 0.177 是 crew 不计），实际 ${view.w1Bnb}`);
  const v = evaluateBurstCooldown(view, t0 + 15000, CFG);
  assert.ok(v && v.batch === 'w1', '577c 案批1 触发');
});

T('FA ownWallet 排除（live 自买 0.2B 不豁免机制）', () => {
  const fa = mkFa(true);
  const tok = 'tok_b';
  tk(fa, tok, t0 - 1000, 'buy', 'w_crew', 0.5);
  fa.setBuyState(tok, { buyPriceBnb: 5e-9, buyPriceUsd: 1, buyTime: t0 });
  fa.armBurstCooldown(tok, t0, ['0xOWN']);
  tk(fa, tok, t0 + 2000, 'buy', '0xOWN', 0.2); // 自己的链上买
  const view = fa.getBurstCooldownView(tok, CFG);
  assert.strictEqual(view.w1Bnb, 0, 'own 买不计承接（若计入 0.2>0.1 直接豁免）');
});

T('FA defer 两段喂食：wallet 段（applyWalletTick）后 ring/crew 正确', () => {
  const fa = mkFa(true);
  const tok = 'tok_c';
  // 价格段先行（sender null → wallet=trader 不可靠——ring 挂 wallet 段）
  fa.processTick({ token_address: tok, timestamp: t0 - 1000, trade_type: 'buy', sender_address: null, trader_address: 'agg_router', bnb_amount: 0.4, token_amount: 1, block_number: 1, price_bnb: 5e-9 }, { emitFactors: false, deferWallet: true });
  // wallet 段补喂（sender 真值）
  fa.applyWalletTick({ token_address: tok, timestamp: t0 - 1000, trade_type: 'buy', sender_address: 'w_real', trader_address: 'agg_router', bnb_amount: 0.4, token_amount: 1, block_number: 1, price_bnb: 5e-9 });
  fa.setBuyState(tok, { buyPriceBnb: 5e-9, buyPriceUsd: 1, buyTime: t0 });
  fa.armBurstCooldown(tok, t0, []);
  const view = fa.getBurstCooldownView(tok, CFG);
  assert.strictEqual(view.crewSize, 1, 'ring 记的是 wallet 段行（sender 真值 w_real）');
  assert.ok(view.crewBnb > 0);
});

T('FA clearBuyState 全清 → arm 同步解除（卖出后不再观测）', () => {
  const fa = mkFa(true);
  const tok = 'tok_d';
  tk(fa, tok, t0 - 1000, 'buy', 'w_crew', 0.5);
  fa.setBuyState(tok, { buyPriceBnb: 5e-9, buyPriceUsd: 1, buyTime: t0 });
  fa.armBurstCooldown(tok, t0, []);
  assert.ok(fa.getBurstCooldownView(tok, CFG));
  fa.clearBuyState(tok);
  assert.strictEqual(fa.getBurstCooldownView(tok, CFG), null, '清仓解除观测');
});

T('FA 机制关（ring 未启用）→ view 无 crew（null crew 退化为全量承接判定）', () => {
  const fa = mkFa(false);
  const tok = 'tok_e';
  tk(fa, tok, t0 - 1000, 'buy', 'w_crew', 0.5);
  fa.setBuyState(tok, { buyPriceBnb: 5e-9, buyPriceUsd: 1, buyTime: t0 });
  fa.armBurstCooldown(tok, t0, []);
  const view = fa.getBurstCooldownView(tok, CFG);
  assert.strictEqual(view.crewSize, 0, 'ring 空 → crew 空（引擎关=不 arm 不扫，此形状不会出现，防御性断言）');
});

// ── T189b 源码口径锁（2026-11-19 用户裁定「burst 需要 sbw 确认」）──
// 资格线在引擎 arm 点（非纯函数层）：两引擎 armBurstCooldown 调用必须以
// t189SbwBurst（门链 sbw==1 判定）为前置条件。0xe9e8 天狗/0x419c 圆圆两案
// （sbw=none 却被 burst 卖出）立法；重构丢掉资格线=此断言失败。
T('T189b 源码锁：两引擎 arm 点资格线在场（sbw 未确认不 arm）', () => {
  const fs = require('fs');
  const path = require('path');
  for (const f of [
    'src/trading-engine/implementations/FourMemeWssTradingEngine.js',
    'src/trading-engine/implementations/BacktestEngine.js',
  ]) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const arms = [...src.matchAll(/armBurstCooldown\(/g)];
    assert.ok(arms.length > 0, `${f} 应有 armBurstCooldown 调用点`);
    for (const m of arms) {
      // 取调用点前方 200 字符窗口，须含 t189SbwBurst 条件（arm 资格线）
      const before = src.slice(Math.max(0, m.index - 200), m.index);
      assert.ok(before.includes('t189SbwBurst'),
        `${f} armBurstCooldown 调用点缺 t189SbwBurst 资格条件（T189b sbw 确认线被丢？）`);
    }
    // sbw 判定式在场（levels.stallBurstWave === 1 → t189SbwBurst）
    assert.ok(/t189SbwBurst = !!\(cheatGate\.info && cheatGate\.info\.levels/.test(src),
      `${f} 缺 sbw 判定赋值（门链 sbw → t189SbwBurst）`);
  }
});

// ── D6 回测引擎 _scanBurstCooldown / _emitBurstCooldownSell 恢复（0c748efd 误删复归）──
console.log('== 5. D6 回测引擎 _scanBurstCooldown 存在性与虚拟时钟行为 ==');
const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');

T('U1 ★事故现场反证：BacktestEngine.prototype 定义 _scanBurstCooldown 与 _emitBurstCooldownSell（修复前 undefined → 首个节流 tick 即 TypeError）', () => {
  const fs = require('fs');
  const btSrc = fs.readFileSync(path.join(__dirname, '..', 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
  assert.strictEqual(typeof BacktestEngine.prototype._scanBurstCooldown, 'function');
  assert.strictEqual(typeof BacktestEngine.prototype._emitBurstCooldownSell, 'function');
  assert.strictEqual(btSrc.split('await this._scanBurstCooldown(tickTs);').length - 1, 1);
});

(async () => {
  const tok = '0xbc00000000000000000000000000000000007777';
  const mkSelf = (view, bcCfg = CFG) => {
    const emitted = [], cleared = [];
    const self = {
      _experimentId: 'bt-d6',
      _burstCooldown: bcCfg,
      _sellingTokens: new Set(),
      _buyingTokens: new Set(),
      _getAllHoldings: () => [{ tokenAddress: tok }],
      _tokenPool: { getToken: () => ({ token: tok, symbol: 'BC', status: 'bought' }) },
      _factorAggregator: {
        getBurstCooldownView: () => view,
        clearBurstCooldown: (a) => cleared.push(a),
        buildFactorMap: () => ({ profitPercent: -5.2 }),
      },
      logger: { info() {}, warn() {}, error() {} },
      _emitBurstCooldownSell: BacktestEngine.prototype._emitBurstCooldownSell,
      _emitSellSignal: async (token, strategy, factors, nowTs, tick) => {
        emitted.push({ token, strategy, factors, nowTs, tick });
        return { success: true };
      },
    };
    return { self, emitted, cleared };
  };

  try {
    // U2a sell 批1：w1 承接不足 → bypass 全清，传虚拟时钟 nowTs
    const a = mkSelf({ t0Ms: t0, crewSize: 5, crewBnb: 0.8, w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: null, lastAbs2Ms: null });
    await BacktestEngine.prototype._scanBurstCooldown.call(a.self, t0 + 16000);
    assert.strictEqual(a.emitted.length, 1);
    assert.strictEqual(a.emitted[0].strategy.id, 'burstCooldown');
    assert.strictEqual(a.emitted[0].strategy.bypassDebounce, true);
    assert.strictEqual(a.emitted[0].strategy.cards, 'all');
    assert.strictEqual(a.emitted[0].nowTs, t0 + 16000);
    assert.strictEqual(a.emitted[0].tick, null);
    console.log('  ✅ U2a 回测 _scanBurstCooldown w1 触发 → bypass 全清且透传虚拟时钟 nowTs');
    passed++;

    // U2b release：30s 承接足够 → clearBurstCooldown 且不卖
    const b = mkSelf({ t0Ms: t0, crewSize: 5, crewBnb: 0.8, w1Bnb: 0.2, w2Bnb: 0.1, w2SoFarBnb: 0.1, lastAbs1Ms: t0 + 3000, lastAbs2Ms: t0 + 20000 });
    await BacktestEngine.prototype._scanBurstCooldown.call(b.self, t0 + 30000);
    assert.strictEqual(b.emitted.length, 0);
    assert.deepStrictEqual(b.cleared, [tok]);
    console.log('  ✅ U2b 回测 _scanBurstCooldown release → clearBurstCooldown 不卖');
    passed++;

    // U2c _burstCooldown == null → no-op
    const c = mkSelf({ t0Ms: t0, crewSize: 5, crewBnb: 0.8, w1Bnb: 0, w2Bnb: 0, w2SoFarBnb: 0, lastAbs1Ms: null, lastAbs2Ms: null }, null);
    await BacktestEngine.prototype._scanBurstCooldown.call(c.self, t0 + 16000);
    assert.strictEqual(c.emitted.length, 0);
    console.log('  ✅ U2c 回测 _burstCooldown=null → no-op');
    passed++;
  } catch (e) {
    failed++;
    console.error('  ❌ U2 回测 _scanBurstCooldown 行为失败:', e.message);
  }

  console.log(`\n结果: ${passed} 通过 / ${failed} 失败`);
  process.exit(failed ? 1 : 0);
})();
