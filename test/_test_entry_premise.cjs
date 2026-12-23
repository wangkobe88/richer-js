#!/usr/bin/env node
/**
 * 单测：买入前提确认（entry premise，T319 续二 2026-12-15）——零 DB 零网络。
 *
 * 用户裁定：「我们买入是因为它是"做市币"，但如果这个前提不成立了，那么确实应该快速卖出而不是一直拿着」。
 * 机制：点位类型注册表条目可选字段 premise={confirmType,timeoutSec,confirmGate?,confirmCondition?}；策略买成交点锁存「待确认」
 * → 每次持仓因子表构建先判前提（成立=已确认）→ 时限（严格大于）已过仍未确认 / 确认腿门拒 = 置 FA 因子
 * entryPremiseFailed=1 → 策略包普通因子卖腿 premiseFailExit 经正常卖信号链路全清（T367；原硬出口 premiseExit 退役）。
 *
 *   A premise 形状校验（normalizePremise）：合法归一化 / 不带=null / 八种非法形状 throw
 *   B 前提表解析（resolvePremiseByType / resolveEnginePremise）：激活过滤 / 实验级停用 / 须被买腿绑定
 *   C 时限判定（premiseOverdue）：严格大于边界 / 已确认不再超时
 *   D 求值器（createPremiseEvaluator）：成立 / 不成立 / 空值比较恒 false / 未知类型 / 空因子表
 *   E 注册表启动防线（assertPointTypesValid）：合法 premise 放行、脏 premise 拒启；现行注册表恰一类型带 premise（mm_early_confirm，T319 续二 落地）
 *   F FA 锁存（set/get/confirmEntryPremise/markEntryPremiseFailed）：覆盖写 / 清除 / 形状非法 no-op / 写一次 /
 *     ★仓位全清即清 / 因子 entryPremiseFailed（T367）
 *   G 引擎行为（桩 this 调 AbstractTradingEngine 真方法）：未启用零行为 / 待确认→已确认 / ★时限当刻先判确认 /
 *     ★已确认后不再离场 / 前提失效→因子卖腿（扫描走正常卖路径）/ 时限扫描只看待确认仓位
 *   H 两引擎接线：买成交点 / 持仓路径 / 时限扫描 / 前提失效卖路径（源码锁 + 引擎真方法行为）+ 端到端（真 FA 因子表）
 *   I A/B 对拍包构造纯函数（ab-definition-confirm.cjs）
 *   J 早买腿不得妨碍确认腿（续：冷却锚撤回 / 让位 / 撤回回合）——首轮对拍三种妨碍的事故现场反证
 *   K 确认帧补门（续二机制保留；T354 起现行注册表 mm_early_confirm 设 confirmGate:false 关闭：前提成立直接确认）
 *   L 前提离场撤回回合时复位入场锚（续三：再买回来的仓位重新成为首买；★捆绑拉盘离场腿误触发事故现场反证）
 *
 * 用法：node test/_test_entry_premise.cjs
 */
'use strict';
process.exitCode = 1; // 防「待定 promise 不保活 → 事件循环排空以 0 假成功」
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ══ 打桩：dbManager（先于引擎模块加载；母版 _test_gmgn_prebuy）══
const DB_PATH = require.resolve(path.join(ROOT, 'src/services/dbManager'));
require.cache[DB_PATH] = {
  id: DB_PATH, filename: DB_PATH, loaded: true,
  exports: { dbManager: { getClient() { throw new Error('单测禁 DB'); } } },
};

const EP = require('../src/trading-engine/core/entry-premise');
const FP = require('../src/market-analysis/factor-pre-buy-check');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const PTR = require('../src/market-analysis/point-type-router');
const MM = require('../src/market-analysis/market-maker-types');
const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
const { BacktestEngine } = require('../src/trading-engine/implementations/BacktestEngine');
const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');

const AB = SRC('src/trading-engine/core/AbstractTradingEngine.js');
const BT = SRC('src/trading-engine/implementations/BacktestEngine.js');
const FM = SRC('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
const count = (s, sub) => s.split(sub).length - 1;
/** 取 `async name(` 方法体（到下一个顶格两空格 `  }` 行） */
const methodBody = (src, sig) => {
  const i = src.indexOf(sig);
  assert.ok(i >= 0, `找不到方法 ${sig}`);
  const j = src.indexOf('\n  }\n', i);
  return src.slice(i, j + 4);
};

let passed = 0;
const pending = [];   // 异步用例（事件按时间顺序喂真 FA）须全部落定后才算通过
function check(name, fn) {
  const fail = (e) => { console.error(`  ✗ ${name}\n    ${e.message}`); process.exit(1); };
  let r;
  try { r = fn(); } catch (e) { fail(e); }
  if (r && typeof r.then === 'function') {
    pending.push(r.then(() => { passed++; console.log(`  ✓ ${name}`); }, fail));
  } else {
    passed++; console.log(`  ✓ ${name}`);
  }
}
const ADDR = '0xpremise';
const T0 = 1700000000000;
const newFA = () => {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {}, debug() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
  return fa;
};
const mkLogger = () => {
  const lines = [];
  const lg = (lvl) => (id, tag, msg) => lines.push(`${lvl} ${tag} ${msg}`);
  return { info: lg('info'), warn: lg('warn'), error: lg('error'), debug: lg('debug'), lines };
};
/** 桩 this：真 FA + 引擎真方法（原型挂载）+ 可 spy 的前提失效卖路径 */
function mkEngineCtx(fa, { enabled = true, timeoutMs = 3000, condition = 'actTotalBnb >= 2.5', holdings } = {}) {
  const ctx = {
    _experimentId: 'exp-test',
    logger: mkLogger(),
    _factorAggregator: fa,
    _premiseEnabled: enabled,
    _premiseByType: { early: { confirmTypeId: 'mm', timeoutMs } },
    _premiseEval: EP.createPremiseEvaluator([{ id: 'mm', condition }]),
    _sellingTokens: new Set(), _buyingTokens: new Set(),
    _tokenPool: { getToken: (a) => (a === ADDR ? { token: ADDR, status: 'bought', symbol: 'T' } : null) },
    _getAllHoldings: () => (holdings || [{ tokenAddress: ADDR }]),
    emitted: [],
  };
  for (const m of ['_premiseArmAtFill', '_premiseObserve', '_scanPremiseExit', '_premiseConfirmGate']) {
    ctx[m] = AbstractTradingEngine.prototype[m];
  }
  ctx._premiseEvaluateSellPath = async (token, factors, nowMs) => { ctx.emitted.push({ token, factors, nowMs }); return { success: true }; };
  return ctx;
}

// ───────────────────────── A ─────────────────────────
console.log('A. premise 形状校验（normalizePremise）');
const REG = [
  { id: 'early', active: true, condition: 'actTotalBnb >= 1.4', premise: { confirmType: 'mm', timeoutSec: 3 } },
  { id: 'mm', active: true, condition: 'actTotalBnb >= 2.5' },
  { id: 'bare', active: true, condition: null, policy: {} },
];
{
  const norm = (entry, registry = REG) => EP.normalizePremise(entry, registry);
  const throws = (entry, why, registry) => assert.throws(() => norm(entry, registry), (e) => /premise 非法/.test(e.message) && e.message.includes(why));
  check('A1 不带 premise（缺键 / undefined / null）→ null', () => {
    assert.strictEqual(norm(REG[1]), null);
    assert.strictEqual(norm({ id: 'x', condition: 'a >= 1', premise: undefined }), null);
    assert.strictEqual(norm({ id: 'x', condition: 'a >= 1', premise: null }), null);
  });
  check('A2 合法 → {confirmTypeId, timeoutMs}（秒→毫秒；不回传原对象键）', () => {
    assert.deepStrictEqual(norm(REG[0]), { confirmTypeId: 'mm', timeoutMs: 3000, confirmGate: true }, 'confirmGate 缺省 true');
    assert.deepStrictEqual(Object.keys(norm(REG[0])).sort(), ['confirmGate', 'confirmTypeId', 'timeoutMs']);
  });
  check('A3 非对象 → throw', () => throws({ id: 'x', condition: 'a >= 1', premise: 'mm' }, '须为对象'));
  check('A4 缺键 / 多余键 → throw', () => {
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm' } }, '缺 timeoutSec');
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3, extra: 1 } }, '多 extra');
  });
  check('A5 ★自带前提的类型自身必须有判据（normal 兜底不可携带）→ throw', () =>
    throws({ id: 'x', condition: null, premise: { confirmType: 'mm', timeoutSec: 3 } }, '自身须有判据'));
  check('A6 confirmType 须是注册表内「另一个带判据的类型」→ throw（未知 / 自己 / 无判据的兜底）', () => {
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'zz', timeoutSec: 3 } }, '不是注册表内的类型');
    throws({ id: 'mm', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3 } }, '不能是类型自己');
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'bare', timeoutSec: 3 } }, '没有判据');
  });
  check('A7 timeoutSec：0 / 负 / 非数 / NaN / 字符串 → throw', () => {
    for (const v of [0, -1, '3', NaN, null, undefined]) {
      throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: v } }, 'timeoutSec 须为正有限数');
    }
  });
  check('A8 timeoutSec 上界：恰 60 放行、60.5 → throw（上界常量单一真相源）', () => {
    assert.deepStrictEqual(norm({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: EP.PREMISE_MAX_TIMEOUT_SEC } }), { confirmTypeId: 'mm', timeoutMs: 60000, confirmGate: true });
  });
  check('A10 可选键 confirmGate：布尔（false=前提成立直接确认、不补门）；非布尔 → throw', () => {
    assert.strictEqual(norm({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3, confirmGate: false } }).confirmGate, false);
    assert.strictEqual(norm({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3, confirmGate: true } }).confirmGate, true);
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3, confirmGate: 'yes' } }, 'confirmGate 须为布尔');
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 60.5 } }, '不得大于');
  });
  check('A11 可选键 confirmCondition（T367）：非空因子表达式覆盖确认判据；空串/非串/语法错 → throw；不带则归一化对象无该键', () => {
    assert.strictEqual(norm({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3, confirmCondition: 'actTotalBnb >= 1.4' } }).confirmCondition, 'actTotalBnb >= 1.4');
    assert.strictEqual('confirmCondition' in norm(REG[0]), false, '未提供不补键（旧形状零变化）');
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3, confirmCondition: '' } }, 'confirmCondition 须为非空字符串');
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3, confirmCondition: 5 } }, 'confirmCondition 须为非空字符串');
    throws({ id: 'x', condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 3, confirmCondition: 'actTotalBnb >=' } }, 'confirmCondition 语法非法');
  });
  check('A9 现行注册表：恰四个类型带 premise（mm_early_sellpoint_block / Round0d famous / Round0e peakcap / mm_early_confirm → market_maker_regular_pit ≤3s）；存量实验（未绑定早买腿或不激活该类型）零行为', () => {
    const withPremise = PTR.POINT_TYPES.filter((t) => t.premise !== undefined && t.premise !== null);
    assert.deepStrictEqual(withPremise.map((t) => t.id), ['mm_early_sellpoint_block', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_confirm']);
    for (const t of withPremise) {
      assert.deepStrictEqual(EP.normalizePremise(t, PTR.POINT_TYPES),
        { confirmTypeId: 'market_maker_regular_pit', timeoutMs: 3000, confirmGate: false, confirmCondition: PTR.MM_EARLY_CONFIRM_CONDITION },
        'P-20261222-0625：新类型 premise 逐字复制 mm_early_confirm（3s regular confirmGate:false）');
    }
    assert.deepStrictEqual(EP.normalizePremise(withPremise[6], PTR.POINT_TYPES),
      { confirmTypeId: 'market_maker_regular_pit', timeoutMs: 3000, confirmGate: false, confirmCondition: PTR.MM_EARLY_CONFIRM_CONDITION },
      'T354 起 confirmGate:false；T367 起 confirmCondition=普通做市币判据去掉两条累积子句（tradedBlkCount>=8 / minMaxBlockSpan>=8）；T418 再放宽四条确认线（act 2.1 / tps 1.3 / gap 75 / curVs 75）');
    const cc = PTR.MM_EARLY_CONFIRM_CONDITION;
    assert.ok(!cc.includes('tradedBlkCount >= 8') && !cc.includes('minMaxBlockSpan >= 8'), '两条累积子句已去');
    assert.ok(cc.includes('tradedBlkCount <= 70') && cc.includes('blockGapLe1Pct16 >= 75') && cc.includes('tradesPerSecSinceLaunch >= 1.3')
      && cc.includes('actTotalBnb >= 2.1') && cc.includes('currentVsLaunchPct >= 75') && cc.includes('currentVsLaunchPct <= 300'), 'T418 放宽四条确认线且其余形态/节奏子句保留');
    assert.ok(!cc.includes('actTotalBnb >= 2.5') && !cc.includes('tradesPerSecSinceLaunch >= 1.5')
      && !cc.includes('blockGapLe1Pct16 >= 80') && !cc.includes('currentVsLaunchPct >= 80'), '旧四条确认线不再出现在 confirmCondition');
    assert.strictEqual(PTR.MM_REGULAR_PIT_CONDITION, PTR.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').condition, '普通做市币判据本身不动');
    assert.ok(PTR.MM_REGULAR_PIT_CONDITION.includes('tradedBlkCount >= 8') && PTR.MM_REGULAR_PIT_CONDITION.includes('AND minMaxBlockSpan >= 8'));
    assert.strictEqual(withPremise[0].active, false, '新类型 active:false 试验期');
    assert.strictEqual(withPremise[1].active, false, 'Round0d 新类型 active:false 试验期');
    assert.strictEqual(withPremise[2].active, false, 'Round0e peakcap active:false 试验期');
    assert.strictEqual(withPremise[3].active, false, 'Round0f effective_buy active:false');
    assert.strictEqual(withPremise[4].active, false, 'Round0f mm_absorption active:false');
    assert.strictEqual(withPremise[5].active, true, '2026-12-23 落定 mm_early_sellpoint active:true');
    assert.strictEqual(withPremise[6].active, true, 'T465 补充：mm_early_sellpoint 与 mm_early_confirm 并存（都缺省激活）');
    EP.assertRegistryPremisesValid(PTR.POINT_TYPES);
  });
}

// ───────────────────────── B ─────────────────────────
console.log('B. 前提表解析（resolvePremiseByType / resolveEnginePremise）');
{
  const reg = [...REG, { id: 'off', active: false, condition: 'a >= 1', premise: { confirmType: 'mm', timeoutSec: 2 } }];
  check('B1 resolvePremiseByType：只收带 premise 的类型；注册表缺省激活表下停用类型不收', () => {
    assert.deepStrictEqual(EP.resolvePremiseByType(reg, null), { early: { confirmTypeId: 'mm', timeoutMs: 3000, confirmGate: true } });
  });
  check('B2 实验级停用覆盖（T242 有效激活表）优先于注册表缺省', () => {
    assert.deepStrictEqual(EP.resolvePremiseByType(reg, { early: false, off: true }), { off: { confirmTypeId: 'mm', timeoutMs: 2000, confirmGate: true } });
    assert.deepStrictEqual(EP.resolvePremiseByType(reg, { early: false }), {});
  });
  check('B3 ★引擎启用判定：类型带前提但包里没有绑定它的买腿 = 不启用（永不成交的前提不该挂定时器）', () => {
    assert.deepStrictEqual(EP.resolveEnginePremise(reg, null, [{ pointType: 'mm' }, { pointType: 'early' }]),
      { enabled: true, byType: { early: { confirmTypeId: 'mm', timeoutMs: 3000, confirmGate: true } } });
    assert.deepStrictEqual(EP.resolveEnginePremise(reg, null, [{ pointType: 'mm' }]), { enabled: false, byType: {} });
    assert.deepStrictEqual(EP.resolveEnginePremise(reg, null, []), { enabled: false, byType: {} });
    assert.deepStrictEqual(EP.resolveEnginePremise(reg, null, undefined), { enabled: false, byType: {} });
  });
  check('B4 ★现行注册表：包里没有绑定早买类型的腿 → 不启用（存量实验零行为）；主包含 P29 早买腿 + P40 卖点精选腿 → 启用 mm_early_confirm 与 mm_early_sellpoint（T465 起并存）', () => {
    const legs = [{ pointType: 'market_maker_regular_pit' }, { pointType: 'steady_trend_climb' }, { pointType: 'early' }];
    assert.deepStrictEqual(EP.resolveEnginePremise(PTR.POINT_TYPES, null, legs), { enabled: false, byType: {} });
    const { PACK_DEFINITION } = require('../scripts/deploy-trading-strategy.cjs');
    const prem = { confirmTypeId: 'market_maker_regular_pit', timeoutMs: 3000, confirmGate: false, confirmCondition: PTR.MM_EARLY_CONFIRM_CONDITION };
    assert.deepStrictEqual(EP.resolveEnginePremise(PTR.POINT_TYPES, null, PACK_DEFINITION.buyLegs), {
      enabled: true,
      byType: { mm_early_confirm: prem, mm_early_sellpoint: prem },
    });
    assert.deepStrictEqual(EP.resolveEnginePremise(PTR.POINT_TYPES, { mm_early_sellpoint: false }, PACK_DEFINITION.buyLegs),
      { enabled: true, byType: { mm_early_confirm: prem } }, '实验级停用卖点精选 → 早买待确认前提仍启用');
    assert.deepStrictEqual(EP.resolveEnginePremise(PTR.POINT_TYPES, { mm_early_sellpoint: false, mm_early_confirm: false }, PACK_DEFINITION.buyLegs),
      { enabled: false, byType: {} }, '早买两类型都停用 → 不启用');
  });
}

// ───────────────────────── C ─────────────────────────
console.log('C. 时限判定（premiseOverdue）');
{
  const P = { confirmTypeId: 'mm', sinceMs: 1000, timeoutMs: 3000, confirmed: false };
  check('C1 严格大于：时限当刻（=4000）未过、其后 1ms 即过', () => {
    assert.strictEqual(EP.premiseOverdue(P, 3999), false);
    assert.strictEqual(EP.premiseOverdue(P, 4000), false);
    assert.strictEqual(EP.premiseOverdue(P, 4001), true);
  });
  check('C2 ★已确认的前提永不超时（已确认的仓位 = 普通仓位，常规卖腿接管）', () => {
    assert.strictEqual(EP.premiseOverdue({ ...P, confirmed: true }, 99999999), false);
  });
  check('C3 无前提 / 非法时刻 → false', () => {
    assert.strictEqual(EP.premiseOverdue(null, 99999999), false);
    assert.strictEqual(EP.premiseOverdue(P, NaN), false);
    assert.strictEqual(EP.premiseOverdue(P, undefined), false);
  });
}

// ───────────────────────── D ─────────────────────────
console.log('D. 求值器（createPremiseEvaluator）');
{
  const ev = EP.createPremiseEvaluator([{ id: 'mm', condition: 'actTotalBnb >= 2.5 AND tradedBlkCount >= 8' }]);
  check('D1 前提条件成立 / 不成立 / 空值比较恒 false（与 ConditionEvaluator 同语义 = 未确认）', () => {
    assert.strictEqual(ev.holds('mm', { actTotalBnb: 3, tradedBlkCount: 9 }), true);
    assert.strictEqual(ev.holds('mm', { actTotalBnb: 3, tradedBlkCount: 7 }), false);
    assert.strictEqual(ev.holds('mm', { actTotalBnb: 3, tradedBlkCount: null }), false);
    assert.strictEqual(ev.holds('mm', { actTotalBnb: null, tradedBlkCount: 9 }), false);
  });
  check('D2 未知类型 / 空因子表 → false（= 未确认，时限到了照常离场——宁走不冒充）', () => {
    assert.strictEqual(ev.holds('zz', { actTotalBnb: 3, tradedBlkCount: 9 }), false);
    assert.strictEqual(ev.holds('mm', null), false);
    assert.strictEqual(ev.holds('mm', undefined), false);
  });
  check('D3 ★求值异常归 false 不抛（坏判据不让持仓路径崩；判据合法性由启动防线保证）', () => {
    const bad = EP.createPremiseEvaluator([{ id: 'mm', condition: 'actTotalBnb >= 2.5 AND tradedBlkCount >= 8' }]);
    const evil = { get actTotalBnb() { throw new Error('boom'); } };
    assert.strictEqual(bad.holds('mm', evil), false);
    assert.strictEqual(bad.holds('mm', { actTotalBnb: 3, tradedBlkCount: 9 }), true);
  });
  check('D4 T367 confirmCondition 覆盖：给了覆盖判据就用它（原 confirmType 判据不再参与），未给仍用 confirmType 判据', () => {
    const ov = EP.createPremiseEvaluator([{ id: 'mm', condition: 'actTotalBnb >= 2.5 AND tradedBlkCount >= 8' }]);
    const cond = 'actTotalBnb >= 2.5 AND tradedBlkCount <= 70';
    assert.strictEqual(ov.holds('mm', { actTotalBnb: 3, tradedBlkCount: 5 }, cond), true, '覆盖判据过（5 块）；严格判据本不过');
    assert.strictEqual(ov.holds('mm', { actTotalBnb: 3, tradedBlkCount: 5 }), false, '不传覆盖=回落 confirmType 判据');
    assert.strictEqual(ov.holds('mm', { actTotalBnb: 3, tradedBlkCount: 99 }, cond), false, '覆盖判据不过仍 false');
  });
}

// ───────────────────────── E ─────────────────────────
console.log('E. 注册表启动防线（assertPointTypesValid）');
{
  const KEYS = new FourMemeFactorAggregator({}).getFactorKeys();
  /** 在 normal 之前临时插一个类型（用完即撤；normal 恒须在阶梯末位） */
  const withTemp = (entry, fn) => {
    const arr = PTR.POINT_TYPES;
    const at = arr.length - 1;
    assert.strictEqual(arr[at].id, 'normal');
    arr.splice(at, 0, entry);
    try { return fn(); } finally { arr.splice(at, 1); }
  };
  check('E1 合法 premise：启动防线放行（现有多类型带判据/无判据的条目不受影响）', () => {
    withTemp({ id: 'zz_premise_ok', active: true, label: 'x', condition: 'actTotalBnb >= 1.4', policy: {}, premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 3 } },
      () => PTR.assertPointTypesValid(KEYS));
  });
  check('E2 ★事故现场反证：脏 premise（confirmType 指向自己 / 时限为 0）必须拒启——静默生效 = 仓位带着永不确认或永不超时的前提', () => {
    withTemp({ id: 'zz_premise_bad', active: true, label: 'x', condition: 'actTotalBnb >= 1.4', policy: {}, premise: { confirmType: 'zz_premise_bad', timeoutSec: 3 } },
      () => assert.throws(() => PTR.assertPointTypesValid(KEYS), /zz_premise_bad premise 非法.*不能是类型自己/));
    withTemp({ id: 'zz_premise_bad', active: true, label: 'x', condition: 'actTotalBnb >= 1.4', policy: {}, premise: { confirmType: 'market_maker_regular_pit', timeoutSec: 0 } },
      () => assert.throws(() => PTR.assertPointTypesValid(KEYS), /timeoutSec 须为正有限数/));
  });
  check('E3 ★停用类型带脏 premise 同样拒启（启动防线不看 active——以后翻 true 不用再补防线）', () => {
    withTemp({ id: 'zz_premise_off', active: false, label: 'x', condition: 'actTotalBnb >= 1.4', policy: {}, premise: { confirmType: 'no_such_type', timeoutSec: 3 } },
      () => assert.throws(() => PTR.assertPointTypesValid(KEYS), /不是注册表内的类型/));
  });
  check('E4 撤去临时条目后注册表复原（末位仍 normal、零 premise、防线照常放行）', () => {
    assert.strictEqual(PTR.POINT_TYPES[PTR.POINT_TYPES.length - 1].id, 'normal');
    assert.strictEqual(PTR.POINT_TYPES.some((t) => String(t.id).startsWith('zz_premise')), false);
    PTR.assertPointTypesValid(KEYS);
  });
  check('E5 源码锁：启动防线先过 premise 形状校验（恰一处，位于逐类型循环之前）', () => {
    const R = SRC('src/market-analysis/point-type-router.js');
    const fn = R.slice(R.indexOf('function assertPointTypesValid('), R.indexOf('function resolvePointTypeOverride('));
    assert.strictEqual(count(fn, 'assertRegistryPremisesValid(POINT_TYPES)'), 1);
    assert.ok(fn.indexOf('assertRegistryPremisesValid(POINT_TYPES)') < fn.indexOf('for (const type of POINT_TYPES)'));
  });
}

// ───────────────────────── F ─────────────────────────
console.log('F. FA 锁存（setEntryPremise / getEntryPremise / confirmEntryPremise）');
{
  const prem = { confirmTypeId: 'mm', sinceMs: T0 + 1500, timeoutMs: 3000 };
  check('F1 未锁存 = null；set 后读回 {confirmTypeId, sinceMs, timeoutMs, confirmed:false, confirmedAtMs:null}', () => {
    const fa = newFA();
    assert.strictEqual(fa.getEntryPremise(ADDR), null);
    assert.strictEqual(fa.setEntryPremise(ADDR, prem), true);
    assert.deepStrictEqual(fa.getEntryPremise(ADDR), { ...prem, confirmGate: true, confirmCondition: null, failed: false, confirmed: false, confirmedAtMs: null, checking: false });
  });
  check('F2 ★覆盖写：不带前提的策略买（set null）即清——早买离场后同一票被普通做市腿再买 = 新仓位无前提', () => {
    const fa = newFA();
    fa.setEntryPremise(ADDR, prem);
    assert.strictEqual(fa.setEntryPremise(ADDR, null), true);
    assert.strictEqual(fa.getEntryPremise(ADDR), null);
    fa.setEntryPremise(ADDR, prem);
    assert.strictEqual(fa.setEntryPremise(ADDR, undefined), true);
    assert.strictEqual(fa.getEntryPremise(ADDR), null);
  });
  check('F3 形状非法 → no-op 返回 false、原值不动（不写脏值）', () => {
    const fa = newFA();
    assert.strictEqual(fa.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: NaN, timeoutMs: 3000 }), false);
    assert.strictEqual(fa.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 0 }), false);
    assert.strictEqual(fa.setEntryPremise(ADDR, { confirmTypeId: '', sinceMs: T0, timeoutMs: 3000 }), false);
    assert.strictEqual(fa.setEntryPremise(ADDR, 'mm'), false);
    assert.strictEqual(fa.getEntryPremise(ADDR), null);
    fa.setEntryPremise(ADDR, prem);
    assert.strictEqual(fa.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: -1 }), false);
    assert.deepStrictEqual(fa.getEntryPremise(ADDR), { ...prem, confirmGate: true, confirmCondition: null, failed: false, confirmed: false, confirmedAtMs: null, checking: false });
  });
  check('F4 getEntryPremise 返回副本（调用方改动不污染锁存）；未注册 token → null / false', () => {
    const fa = newFA();
    fa.setEntryPremise(ADDR, prem);
    fa.getEntryPremise(ADDR).confirmed = true;
    assert.strictEqual(fa.getEntryPremise(ADDR).confirmed, false);
    assert.strictEqual(fa.getEntryPremise('0xunknown'), null);
    assert.strictEqual(fa.setEntryPremise('0xunknown', prem), false);
    assert.strictEqual(fa.confirmEntryPremise('0xunknown', T0), false);
  });
  check('F5 confirm：待确认 → 已确认（记确认时刻），写一次；无前提时 no-op', () => {
    const fa = newFA();
    assert.strictEqual(fa.confirmEntryPremise(ADDR, T0), false, '无前提');
    fa.setEntryPremise(ADDR, prem);
    assert.strictEqual(fa.confirmEntryPremise(ADDR, T0 + 2900), true);
    assert.deepStrictEqual(fa.getEntryPremise(ADDR), { ...prem, confirmGate: true, confirmCondition: null, failed: false, checking: false, confirmed: true, confirmedAtMs: T0 + 2900 });
    assert.strictEqual(fa.confirmEntryPremise(ADDR, T0 + 9900), false, '写一次');
    assert.strictEqual(fa.getEntryPremise(ADDR).confirmedAtMs, T0 + 2900, '确认时刻不被改写');
  });
  check('F6 ★事故现场反证：仓位全清即清——陈旧前提不得作用到下一个仓位（手工买 / 再买不经策略买成交点）', () => {
    const fa = newFA();
    fa.setBuyState(ADDR, { buyPriceBnb: 1e-9, buyTime: prem.sinceMs });
    fa.setEntryPremise(ADDR, prem);
    fa.clearBuyState(ADDR);
    assert.strictEqual(fa.getEntryPremise(ADDR), null, '全清后前提须被清除');
  });
  check('F7 T367 因子 entryPremiseFailed：无前提=0；待确认未超时=0；严格超时=1；已确认=0；failed 置位=1（写一次）；键恒在因子表', () => {
    const fa = newFA();
    fa.processTick({ token_address: ADDR, trade_type: 'buy', trader_address: 'w', sender_address: null, price_bnb: 1e-9, price_usd: 1, bnb_amount: 1, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0 }, {});
    fa.setBuyState(ADDR, { buyPriceBnb: 1e-9, buyTime: T0 + 1500 });
    assert.strictEqual(fa.buildFactorMap(ADDR, T0 + 1900).entryPremiseFailed, 0, '无前提=0');
    fa.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: T0 + 1500, timeoutMs: 3000, confirmCondition: 'actTotalBnb >= 2.5' });
    assert.strictEqual(fa.buildFactorMap(ADDR, T0 + 4500).entryPremiseFailed, 0, '时限当刻（=）仍未超（严格大于）');
    assert.strictEqual(fa.buildFactorMap(ADDR, T0 + 4501).entryPremiseFailed, 1, '严格超过时限=1');
    fa.confirmEntryPremise(ADDR, T0 + 2000);
    assert.strictEqual(fa.buildFactorMap(ADDR, T0 + 9999).entryPremiseFailed, 0, '已确认=0');
    const fa2 = newFA();
    fa2.processTick({ token_address: ADDR, trade_type: 'buy', trader_address: 'w', sender_address: null, price_bnb: 1e-9, price_usd: 1, bnb_amount: 1, token_amount: 1e6, block_number: 1, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0 }, {});
    fa2.setBuyState(ADDR, { buyPriceBnb: 1e-9, buyTime: T0 + 1500 });
    fa2.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: T0 + 1500, timeoutMs: 3000 });
    assert.strictEqual(fa2.buildFactorMap(ADDR, T0 + 2000).entryPremiseFailed, 0);
    assert.strictEqual(fa2.markEntryPremiseFailed(ADDR), true);
    assert.strictEqual(fa2.markEntryPremiseFailed(ADDR), false, '写一次');
    assert.strictEqual(fa2.buildFactorMap(ADDR, T0 + 2000).entryPremiseFailed, 1, '门拒置 failed 后即便未超时也=1');
    fa2.clearBuyState(ADDR);
    assert.strictEqual(fa2.buildFactorMap(ADDR, T0 + 5000).entryPremiseFailed, 0, '仓位全清前提清除 → 0');
  });
}

// ───────────────────────── G ─────────────────────────
console.log('G. 引擎行为（AbstractTradingEngine 真方法 × 桩 this）');
{
  const FILL = T0 + 1500;
  const F_NO = { actTotalBnb: 1.4 };   // 前提不成立
  const F_YES = { actTotalBnb: 2.5 };  // 前提成立
  check('G1 ★机制未启用：买成交点不写锁存、持仓观察恒 none、时限扫描零动作（存量实验零行为）', () => {
    const fa = newFA();
    const ctx = mkEngineCtx(fa, { enabled: false });
    assert.strictEqual(ctx._premiseArmAtFill(ADDR, 'early', FILL), false);
    assert.strictEqual(fa.getEntryPremise(ADDR), null);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, FILL + 99999), 'none');
    return (async () => {
      await ctx._scanPremiseExit(FILL + 99999);
      assert.strictEqual(ctx.emitted.length, 0);
    })();
  });
  check('G2 买成交点：类型带前提 → 锁存待确认（sinceMs=成交时刻）；类型不带前提 / 无类型 → 清；并打留痕', () => {
    const fa = newFA();
    const ctx = mkEngineCtx(fa);
    assert.strictEqual(ctx._premiseArmAtFill(ADDR, 'early', FILL), true);
    assert.deepStrictEqual(fa.getEntryPremise(ADDR), { confirmTypeId: 'mm', sinceMs: FILL, timeoutMs: 3000, confirmGate: true, confirmCondition: null, failed: false, confirmed: false, confirmedAtMs: null, checking: false });
    assert.ok(ctx.logger.lines.some((l) => l.includes('早买待确认') && l.includes('时限=3s') && l.includes('premiseFailExit')));
    assert.strictEqual(ctx._premiseArmAtFill(ADDR, 'plain', FILL), false, '绑定了另一个类型但不带前提');
    assert.strictEqual(fa.getEntryPremise(ADDR), null);
    ctx._premiseArmAtFill(ADDR, 'early', FILL);
    assert.strictEqual(ctx._premiseArmAtFill(ADDR, 'no_such_type', FILL), false);
    assert.strictEqual(fa.getEntryPremise(ADDR), null);
    ctx._premiseArmAtFill(ADDR, 'early', FILL);
    assert.strictEqual(ctx._premiseArmAtFill(ADDR, null, FILL), false);
    assert.strictEqual(fa.getEntryPremise(ADDR), null);
  });
  check('G2b ★T354：_premiseArmAtFill 透传 confirmGate（false 落锁存；不给/true 缺省 true）', () => {
    const fa = newFA();
    const ctx = mkEngineCtx(fa);
    ctx._premiseByType.early.confirmGate = false;
    assert.strictEqual(ctx._premiseArmAtFill(ADDR, 'early', FILL), true);
    assert.strictEqual(fa.getEntryPremise(ADDR).confirmGate, false, 'confirmGate:false 随前提锁存（T354 修：原只传三字段丢 confirmGate）');
    const fa2 = newFA(); const ctx2 = mkEngineCtx(fa2);
    ctx2._premiseByType.early.confirmGate = true;
    ctx2._premiseArmAtFill(ADDR, 'early', FILL);
    assert.strictEqual(fa2.getEntryPremise(ADDR).confirmGate, true);
  });
  check('G3 待确认：时限内前提不成立 = wait；前提成立 = confirmed（写一次，记确认时刻）；此后恒 none', () => {
    const fa = newFA();
    const ctx = mkEngineCtx(fa);
    ctx._premiseArmAtFill(ADDR, 'early', FILL);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_NO, FILL + 1000), 'wait');
    assert.strictEqual(fa.getEntryPremise(ADDR).confirmed, false);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, FILL + 2000), 'confirmed');
    assert.deepStrictEqual(fa.getEntryPremise(ADDR), { confirmTypeId: 'mm', sinceMs: FILL, timeoutMs: 3000, confirmGate: true, confirmCondition: null, failed: false, confirmed: true, confirmedAtMs: FILL + 2000, checking: false });
    assert.ok(ctx.logger.lines.some((l) => l.includes('前提已确认') && l.includes('持有=2.0s')));
    assert.strictEqual(ctx._premiseObserve(ADDR, F_NO, FILL + 2500), 'none');
    assert.strictEqual(ctx._premiseObserve(ADDR, F_NO, FILL + 30001), 'none', '★已确认后过了时限也不离场');
  });
  check('G4 ★事故现场反证（时限当刻先判确认）：时限当刻（=时限）前提成立 → confirmed 不是 due；当刻不成立 → 仍未过（wait）；其后 1ms → due', () => {
    const fa = newFA();
    const ctx = mkEngineCtx(fa);
    ctx._premiseArmAtFill(ADDR, 'early', FILL);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_NO, FILL + 3000), 'wait');
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, FILL + 3000), 'confirmed', '时限当刻仍可确认');
    const fa2 = newFA(); const ctx2 = mkEngineCtx(fa2);
    ctx2._premiseArmAtFill(ADDR, 'early', FILL);
    assert.strictEqual(ctx2._premiseObserve(ADDR, F_NO, FILL + 3000), 'wait');
    assert.strictEqual(ctx2._premiseObserve(ADDR, F_NO, FILL + 3001), 'due');
    assert.strictEqual(fa2.getEntryPremise(ADDR).confirmed, false);
  });
  check('G5 ★事故现场反证（买了就成立）：买成交时前提已成立（放宽帧与严格帧相邻）→ 首次观察即确认，永不离场', () => {
    const fa = newFA();
    const ctx = mkEngineCtx(fa);
    ctx._premiseArmAtFill(ADDR, 'early', FILL);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, FILL), 'confirmed');
    assert.strictEqual(ctx._premiseObserve(ADDR, F_NO, FILL + 5000), 'none');
  });
  check('G6 T367 前提失效不走硬出口：扫描 due → 调 _premiseEvaluateSellPath（正常卖路径）；卖出/买入执行中不调；退役硬出口方法不存在', async () => {
    const fa = newFA();
    const ctx = mkEngineCtx(fa);
    assert.strictEqual(typeof AbstractTradingEngine.prototype._premiseExit, 'undefined', '原硬出口 _premiseExit 已退役');
    assert.strictEqual(typeof AbstractTradingEngine.prototype._premiseExitStrategy, 'undefined', '原硬出口策略定义已退役');
    ctx._premiseArmAtFill(ADDR, 'early', FILL);
    await ctx._scanPremiseExit(FILL + 3001);
    assert.strictEqual(ctx.emitted.length, 1);
    assert.strictEqual(ctx.emitted[0].token.token, ADDR);
    assert.strictEqual(ctx.emitted[0].nowMs, FILL + 3001);
    ctx._emitted0_factors = ctx.emitted[0].factors;
    ctx._sellingTokens.add(ADDR);
    await ctx._scanPremiseExit(FILL + 4001);
    assert.strictEqual(ctx.emitted.length, 1, '卖出执行中不重入');
    ctx._sellingTokens.delete(ADDR); ctx._buyingTokens.add(ADDR);
    await ctx._scanPremiseExit(FILL + 5001);
    assert.strictEqual(ctx.emitted.length, 1, '买入执行中不发');
  });
  check('G7 T367 因子卖腿定义：策略包 premiseFailExit（condition `entryPremiseFailed == 1`、全清、立即卖、无冷却、末位追加）', () => {
    const { PREMISE_FAIL_EXIT_SELL_LEG, PREMISE_FAIL_EXIT_CONDITION } = require('../src/market-analysis/premise-fail-exit');
    const { PACK_DEFINITION } = require('../scripts/deploy-trading-strategy.cjs');
    const s = PREMISE_FAIL_EXIT_SELL_LEG;
    assert.strictEqual(s.id, 'premiseFailExit');
    assert.strictEqual(s.condition, 'entryPremiseFailed == 1');
    assert.strictEqual(PREMISE_FAIL_EXIT_CONDITION, s.condition);
    assert.strictEqual(s.action, 'sell'); assert.strictEqual(s.cards, 'all'); assert.strictEqual(s.bypassDebounce, true);
    assert.strictEqual(s.priority, 0); assert.strictEqual(s.cooldownSec, null); assert.strictEqual(s.maxExecutions, null);
    // T387 方案A 续三：dipBounceExit 追加；T399：mmStrongShapeLostExit；T409：mmInnerTradesExit；T443：entrySmallSellBundleExit；P-20261222-0406：highProfitNoBackingExit 末位追加
    const _pfi = PACK_DEFINITION.sellLegs.findIndex((l) => l.id === 'premiseFailExit');
    assert.strictEqual(_pfi, PACK_DEFINITION.sellLegs.length - 6, 'premiseFailExit 位于 dipBounceExit 之前');
    assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 5].id, 'dipBounceExit', 'dipBounceExit 倒数第五');
    assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 4].id, 'mmStrongShapeLostExit', 'T399 mmStrongShapeLostExit');
    assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 3].id, 'mmInnerTradesExit', 'T409 mmInnerTradesExit');
    assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 2].id, 'entrySmallSellBundleExit', 'T443 entrySmallSellBundleExit');
    assert.strictEqual(PACK_DEFINITION.sellLegs[PACK_DEFINITION.sellLegs.length - 1].id, 'highProfitNoBackingExit', 'P-20261222-0406 highProfitNoBackingExit 末位追加');
    assert.strictEqual(PACK_DEFINITION.sellLegs[_pfi].condition, 'entryPremiseFailed == 1');
    assert.strictEqual(EP.isPremiseFailLeg({ conditionText: s.condition }), true);
    assert.strictEqual(EP.isPremiseFailLeg({ conditionText: 'profitPercent <= -30' }), false);
  });
  check('G8 ★时限扫描只看「待确认」仓位：待确认且已过时限 → 建因子表并离场；已确认 / 无前提 / 执行中 / 非 bought → 不建因子表', async () => {
    const fa = newFA();
    fa.registerToken('0xconfirmed', { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', creatorAddress: null });   // 第二张票：已确认的前提
    const built = [];
    let next = { actTotalBnb: 1.4 };
    fa.buildFactorMap = (a) => { built.push(a); return next; };   // 计数桩：谁建了因子表
    const holdings = [{ tokenAddress: ADDR }, { tokenAddress: '0xconfirmed' }, { tokenAddress: '0xnone' }];
    const ctx = mkEngineCtx(fa, { holdings });
    const statuses = {};
    ctx._tokenPool.getToken = (a) => ({ token: a, status: statuses[a] || 'bought', symbol: a });
    fa.setEntryPremise('0xconfirmed', { confirmTypeId: 'mm', sinceMs: FILL, timeoutMs: 3000 });
    fa.confirmEntryPremise('0xconfirmed', FILL + 1000);
    assert.strictEqual(fa.getEntryPremise('0xconfirmed').confirmed, true, '已确认票的前提须真的在 FA 里');
    ctx._premiseArmAtFill(ADDR, 'early', FILL);
    await ctx._scanPremiseExit(FILL + 4000);
    assert.deepStrictEqual(built, [ADDR], '只有待确认的那一张建了因子表');
    assert.strictEqual(ctx.emitted.length, 1);
    assert.strictEqual(ctx.emitted[0].nowMs, FILL + 4000);
    // 时限未到：建表但不离场
    built.length = 0; ctx.emitted.length = 0;
    fa.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: FILL + 5000, timeoutMs: 3000 });
    await ctx._scanPremiseExit(FILL + 6000);
    assert.deepStrictEqual(built, [ADDR]);
    assert.strictEqual(ctx.emitted.length, 0);
    // 扫描中前提成立 → 确认（买入后没有新 tick 的票不靠 tick 路径也能确认）
    built.length = 0; next = { actTotalBnb: 2.5 };
    await ctx._scanPremiseExit(FILL + 7000);
    assert.strictEqual(fa.getEntryPremise(ADDR).confirmed, true);
    assert.strictEqual(ctx.emitted.length, 0);
    // 卖出执行中 / 非 bought：不建表
    built.length = 0; next = { actTotalBnb: 1.4 };
    fa.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: FILL, timeoutMs: 3000 });
    ctx._sellingTokens.add(ADDR);
    await ctx._scanPremiseExit(FILL + 8000);
    assert.deepStrictEqual(built, []);
    ctx._sellingTokens.delete(ADDR);
    statuses[ADDR] = 'sold';
    await ctx._scanPremiseExit(FILL + 8000);
    assert.deepStrictEqual(built, []);
    assert.strictEqual(ctx.emitted.length, 0);
  });
}

// ───────────────────────── H ─────────────────────────
console.log('H. 两引擎接线');
{
  check('H1 ★两引擎策略买成交点：紧随 markEntryWeakZhuang 各恰一处——回测传成交虚拟时刻 nowTs、实时传成交墙钟 Date.now()', () => {
    const b = 'this._premiseArmAtFill(token.token, signal?.metadata?.pointType?.type || null, nowTs);';
    const f = 'this._premiseArmAtFill(token.token, signal?.metadata?.pointType?.type || null, Date.now());';
    assert.strictEqual(count(BT, '_premiseArmAtFill('), 1); assert.strictEqual(count(BT, b), 1);
    assert.strictEqual(count(FM, '_premiseArmAtFill('), 1); assert.strictEqual(count(FM, f), 1);
    for (const [src, call] of [[BT, b], [FM, f]]) {
      const i = src.indexOf(call);
      const j = src.lastIndexOf('this._factorAggregator.markEntryWeakZhuang(token.token,', i);
      assert.ok(j > 0 && i - j < 700, `须在 markEntryWeakZhuang 之后（距离 ${i - j}）`);
      const k = src.indexOf("if (strategy.buyPhase === 'repeat') {", i);
      assert.ok(k > i && k - i < 700, '须在回补腿 rebought 标记之前（同一买成交点段内）');
    }
  });
  check('H1b ★事故现场反证：手工买 / 重启恢复持仓不得锁存前提（两引擎 _premiseArmAtFill 调用各恰一处 = 只在策略买成交点）', () => {
    assert.strictEqual(count(BT, 'setEntryPremise('), 0); assert.strictEqual(count(FM, 'setEntryPremise('), 0), '引擎不得绕过 _premiseArmAtFill 直接写锁存';
  });
  check('H2 ★回测主循环持仓路径：先判前提；holds=确认帧补门（本 tick 不走卖腿）；due/confirmed 后按新因子表走正常卖腿（因子 as-of=tickTs）', () => {
    const i = BT.indexOf("if (heldTick && !this._buyingTokens.has(tick.token_address)) {");
    const seg = BT.slice(i, BT.indexOf("perf.sell += Date.now() - _p0;", i));
    assert.ok(seg.includes("const _premiseVerdict = this._premiseEnabled ? this._premiseObserve(tick.token_address, factors, tickTs) : 'none';"), '机制未启用恒 none');
    assert.ok(seg.includes("if (_premiseVerdict === 'holds') {") && seg.includes('const _cg = await this._premiseConfirmGate(token, factors, tickTs);'));
    assert.ok(seg.includes("if (_cg === 'due') {\n              factors = this._factorAggregator.buildFactorMap(tick.token_address, tickTs) || factors;\n            } else {\n              _premiseSkipSell = true;\n            }"), '补门通过/异常本 tick 不走卖腿；门拒置失效→重建因子表走卖腿');
    assert.ok(seg.includes("} else if (_premiseVerdict === 'confirmed') {\n            // 刚确认"), '刚确认重建因子表清 entryPremiseFailed');
    assert.ok(seg.includes('if (!_premiseSkipSell) {'));
    assert.ok(seg.includes('const _slHit = this._stopLossHit(factors);'), '止损/卖腿原路径保留');
    assert.ok(seg.includes('await this._evaluateSellPath(token, factors, tick);'));
    assert.ok(!seg.includes('_premiseExit'), '不走硬出口');
  });
  check('H3 ★回测时限扫描：虚拟时钟 1s 节流、_premiseEnabled 门、位于 processTick 之前（burst 承接冷盘同摆位）', () => {
    assert.strictEqual(count(BT, 'await this._scanPremiseExit(tickTs);'), 1);
    const i = BT.indexOf('await this._scanPremiseExit(tickTs);');
    const guard = BT.slice(BT.lastIndexOf('\n\n', i), i);
    assert.ok(guard.includes('if (this._premiseEnabled &&'), '须受 _premiseEnabled 门');
    assert.ok(/_lastPremiseScanTs === null \|\| tickTs - this\._lastPremiseScanTs >= 1000/.test(guard), '1s 虚拟时钟节流');
    assert.ok(guard.includes('this._lastPremiseScanTs = tickTs;'));
    assert.ok(i < BT.indexOf('this._factorAggregator.processTick(tick, { emitFactors: false });'), '先扫后喂（与 burst 承接冷盘同摆位）');
    assert.ok(BT.indexOf('await this._scanBurstCooldown(tickTs);') < i, '紧随 burst 承接冷盘扫描之后');
  });
  check('H4 ★实时持仓路径：_onFactorsUpdated 持仓分支先判前提，holds → 确认补门并 return；due/confirmed 后按新因子表走正常卖腿', () => {
    const i = FM.indexOf("if (token.status === 'bought' && !this._buyingTokens.has(tokenAddress)) {");
    const seg = FM.slice(i, FM.indexOf('this._evaluateSellPath(tokenAddress, factors, tick)', i));
    assert.ok(seg.includes("const _nowPremise = Date.now();\n        const _premiseVerdict = this._premiseObserve(tokenAddress, factors, _nowPremise);"));
    assert.ok(/if \(_premiseVerdict === 'holds'\) \{[\s\S]*?this\._premiseConfirmGate\(token, factors, _nowPremise\)\s*\.catch\([\s\S]*?return;\s*\}/.test(seg), 'holds 补门异常接住并 return（本 tick 不走卖腿）');
    assert.ok(seg.includes("if (_premiseVerdict === 'confirmed') {") && seg.includes('factors = this._factorAggregator.buildFactorMap(tokenAddress, _nowPremise) || factors;'), '刚确认重建因子表清 entryPremiseFailed');
    assert.ok(seg.includes('// T333 首块买入钱包清仓硬出口'), '其余情形落回原路径');
    assert.ok(!seg.includes('_premiseExit'), '不走硬出口');
    assert.strictEqual(count(FM, '_premiseObserve('), 1);
  });
  check('H5 ★实时 1s 时限扫描定时器：只在机制启用时挂（存量实验不挂）；stop 清理走 _intervals 通用清理', () => {
    const i = FM.indexOf('this._intervals.premiseExit = setInterval(');
    assert.ok(i > 0);
    const guard = FM.slice(FM.lastIndexOf('if (this._premiseEnabled) {', i), i);
    assert.strictEqual(guard.trim(), 'if (this._premiseEnabled) {', '定时器须紧贴 _premiseEnabled 判断之内');
    const seg = FM.slice(i, i + 400);
    assert.ok(seg.includes('this._scanPremiseExit(Date.now()).catch(') && seg.includes('}, 1000);'));
    assert.ok(FM.includes('clearInterval(this._intervals[key]);'), '_intervals 通用清理在场');
  });
  check('H6 ★T367 接线：两引擎原 _emitPremiseExitSell 已删；新增 _premiseEvaluateSellPath（回测=_evaluateSellPathAt(nowTs)；实时=_evaluateSellPath(tokenAddress, factors, null)）', () => {
    assert.strictEqual(count(BT, '_emitPremiseExitSell'), 0); assert.strictEqual(count(FM, '_emitPremiseExitSell'), 0);
    const bt = methodBody(BT, 'async _premiseEvaluateSellPath(');
    const fm = methodBody(FM, 'async _premiseEvaluateSellPath(');
    assert.ok(bt.includes('return this._evaluateSellPathAt(token, factors, nowMs);'));
    assert.ok(fm.includes('return this._evaluateSellPath(token.token, factors, null);'));
    assert.strictEqual(count(AB, 'async _premiseEvaluateSellPath('), 1, '基类声明恰一处');
  });
  check('H6b 引擎真方法行为：_premiseEvaluateSellPath 原样透传参数到正常卖路径（回测虚拟时刻 / 实时 tick=null）', async () => {
    const calls = [];
    const factorObj = { profitPercent: -6.5 };
    const token = { token: ADDR, symbol: 'T' };
    const btCtx = { _evaluateSellPathAt: async (...a) => { calls.push(a); return { success: true }; } };
    const r1 = await BacktestEngine.prototype._premiseEvaluateSellPath.call(btCtx, token, factorObj, T0 + 3400);
    assert.deepStrictEqual(r1, { success: true });
    assert.strictEqual(calls[0][0], token); assert.strictEqual(calls[0][1], factorObj); assert.strictEqual(calls[0][2], T0 + 3400);
    const fmCtx = { _evaluateSellPath: async (...a) => { calls.push(a); return { success: true }; } };
    const r2 = await FourMemeWssTradingEngine.prototype._premiseEvaluateSellPath.call(fmCtx, token, factorObj, Date.now());
    assert.deepStrictEqual(r2, { success: true });
    assert.strictEqual(calls[1][0], ADDR); assert.strictEqual(calls[1][1], factorObj); assert.strictEqual(calls[1][2], null);
  });
  check('H7 ★启用判定源码锁：_resolveStrategyPack 入口归零 → 启用只可能来自 resolveEnginePremise（有效激活表 × 包买腿绑定）', () => {
    const i = AB.indexOf('async _resolveStrategyPack() {');
    assert.ok(AB.slice(i, i + 2500).includes('this._premiseEnabled = false;\n    this._premiseByType = null;\n    this._premiseEval = null;'), '入口归零');
    assert.strictEqual(count(AB, 'this._premiseEnabled = true;'), 1, '置 true 恰一处');
    const j = AB.indexOf('this._premiseEnabled = true;');
    const seg = AB.slice(AB.lastIndexOf('if (pointTypeModuleOn) {', j), j);
    assert.ok(seg.includes('EP.resolveEnginePremise(POINT_TYPES, this._pointTypeActiveById, def.buyLegs)'), '须用有效激活表 × 包买腿');
    assert.ok(seg.includes('if (premise.enabled) {') && seg.includes('EP.createPremiseEvaluator(POINT_TYPES)'));
    assert.ok(AB.includes('this._premiseEnabled = false;\n    this._premiseByType = null;'), '构造函数缺省关');
    assert.ok(AB.includes("const EP = require('./entry-premise');"));
    assert.ok(AB.includes('🧷 买入前提确认已启用'), '启用须打启动横幅（跑在什么机制上必须可指认）');
  });
  check('H8 ★端到端（真 FA 因子表 + 引擎真方法）：前提在时限内成立 → 确认后过时限不离场；始终不成立 → 时限后首次观察即离场', async () => {
    const FILL = T0 + 1500;   // 买成交时刻；时限 = +4500
    // 事件按时间顺序喂（与引擎主循环同构：先喂 tick、再按当刻建因子表、再观察——活跃度窗读点不设 as-of 上界，
    // 「未来行不可达」靠调用顺序成立，所以不能先把 tick 全喂完再回头建过去的因子表）
    const run = async (postBnb) => {
      const fa = newFA();
      const ctx = mkEngineCtx(fa, { condition: 'actTotalBnb >= 2.5' });   // 前提 = 真 FA 键（近 10 秒成交额）
      const tick = (dt, i, bnb) => fa.processTick({ token_address: ADDR, trade_type: 'buy', trader_address: 'w' + i, sender_address: null, price_bnb: 1e-9, price_usd: 1, bnb_amount: bnb, token_amount: 1e6, block_number: i, timestamp: T0 + dt, tx_hash: '0xtx' + i, log_index: 0 }, {});
      tick(1000, 1, 0.3); tick(1400, 2, 0.3);                            // 买成交前
      fa.setBuyState(ADDR, { buyPriceBnb: 1e-9, buyTime: FILL });
      ctx._premiseArmAtFill(ADDR, 'early', FILL);                        // 策略买成交点
      const token = { token: ADDR, status: 'bought', symbol: 'T' };
      const seq = [];
      const events = [[2000, 3], [2900, 4], [3300, 5], [4400, 6], [4500, null], [4501, null], [6000, null]];
      for (const [t, i] of events) {
        if (i != null) tick(t, i, postBnb);                              // 持仓期 tick
        const f = fa.buildFactorMap(ADDR, T0 + t);
        const verdict = ctx._premiseObserve(ADDR, f, T0 + t);
        seq.push([t - (FILL - T0), verdict, f ? f.entryPremiseFailed : null]);
        if (verdict === 'due') { await ctx._premiseEvaluateSellPath(token, f, T0 + t); break; }
      }
      return { seq, emitted: ctx.emitted.length, confirmed: fa.getEntryPremise(ADDR).confirmed };
    };
    const a = await run(1.0);   // 首次观察窗内 0.6+1.0=1.6 B 未达线；+2900 时 2.6 B 过线 → 确认
    assert.deepStrictEqual(a.seq.map((x) => x.slice(0, 2)), [[500, 'wait'], [1400, 'confirmed'], [1800, 'none'], [2900, 'none'], [3000, 'none'], [3001, 'none'], [4500, 'none']]);
    assert.ok(a.seq.every((x) => x[2] === 0), '确认/未超时 entryPremiseFailed 恒 0');
    assert.strictEqual(a.emitted, 0); assert.strictEqual(a.confirmed, true);
    const b = await run(0.4);   // 窗内最多 2.2 B < 2.5 → 始终不成立
    assert.deepStrictEqual(b.seq.map((x) => x.slice(0, 2)), [[500, 'wait'], [1400, 'wait'], [1800, 'wait'], [2900, 'wait'], [3000, 'wait'], [3001, 'due']]);
    assert.deepStrictEqual(b.seq.map((x) => x[2]), [0, 0, 0, 0, 0, 1], 'due 帧 entryPremiseFailed=1（其余 0）');
    assert.strictEqual(b.emitted, 1, '时限后首次观察即进入正常卖路径（持有 3001ms）；离场后不再观察');
    assert.strictEqual(b.confirmed, false);
  });
}

// ───────────────────────── I ─────────────────────────
console.log('I. A/B 对拍包构造纯函数（scripts/mm-early-study/ab-definition-confirm.cjs）');
{
  const DEF = require('../scripts/mm-early-study/ab-definition-confirm.cjs');
  check('I1 判据 = 普通做市币判据只改三个数（片段各恰替换一次；反向替换逐字还原）；policy = 普通做市币 policy 去掉「只约束普通触发帧」臂（T325）', () => {
    assert.strictEqual(DEF.CONDITION, DEF.deriveCondition(DEF.REGULAR_CONDITION));
    for (const [a, b] of DEF.RELAXED) { assert.ok(!DEF.CONDITION.includes(a), `仍含 ${a}`); assert.ok(DEF.CONDITION.includes(b), `缺 ${b}`); }
    let back = DEF.CONDITION;
    for (const [a, b] of DEF.RELAXED) back = back.replace(b, a);
    assert.strictEqual(back, DEF.REGULAR_CONDITION);
    const regularPolicy = PTR.POINT_TYPES.find((t) => t.id === DEF.CONFIRM_TYPE_ID).policy;
    const earlyPolicy = PTR.POINT_TYPES.find((t) => t.id === DEF.TYPE_ID).policy;
    assert.deepStrictEqual(DEF.POLICY, earlyPolicy);
    assert.strictEqual(DEF.POLICY.factorCheckArmActivate.length >= 10, true);
    assert.ok(regularPolicy.factorCheckArmActivate.includes('mm_multi_wallet_bundle'), '普通做市币 policy 带 T325 新臂');
    assert.ok(!earlyPolicy.factorCheckArmActivate.includes('mm_multi_wallet_bundle'), '早买待确认 policy 不带 T325 新臂');
    // 线值钉死（对拍臂就是这三条三个数；改线=改对拍定义，须连同静态分析台账一起动）
    assert.deepStrictEqual(DEF.RELAXED.map((x) => x[1]), ['tokenAgeSec >= 4', 'actTotalBnb >= 2.1', 'tradedBlkCount >= 5', 'minMaxBlockSpan >= 5']);
    assert.strictEqual(DEF.TIMEOUT_SEC, 3);
  });
  check('I2 ★事故现场反证：普通做市币判据改了（片段不再恰出现一次）→ 构造即 throw（判据漂移后对拍臂静默失真）', () => {
    assert.throws(() => DEF.deriveCondition('actTotalBnb >= 3 AND tradedBlkCount >= 8 AND minMaxBlockSpan >= 8'), /恰出现一次/);
    assert.throws(() => DEF.deriveCondition(DEF.REGULAR_CONDITION + ' AND tradedBlkCount >= 8'), /恰出现一次/);
    assert.throws(() => DEF.deriveCondition(''), /恰出现一次/);
  });
  check('I3 注册表条目：active:true、premise 恰为 {confirmType: 普通做市币, timeoutSec: 3} 且过启动防线归一化；★落地后 main 注册表里的条与对拍定义逐字段相同', () => {
    const e = DEF.buildEntry();
    assert.strictEqual(e.id, DEF.TYPE_ID); assert.strictEqual(e.active, true);
    assert.deepStrictEqual(e.premise, { confirmType: DEF.CONFIRM_TYPE_ID, timeoutSec: 3, confirmGate: false, confirmCondition: PTR.MM_EARLY_CONFIRM_CONDITION });
    assert.deepStrictEqual(EP.normalizePremise(e, [...PTR.POINT_TYPES.slice(0, -1), e, PTR.POINT_TYPES[PTR.POINT_TYPES.length - 1]]),
      { confirmTypeId: DEF.CONFIRM_TYPE_ID, timeoutMs: 3000, confirmGate: false, confirmCondition: PTR.MM_EARLY_CONFIRM_CONDITION }, 'T354 confirmGate:false；T367 confirmCondition 覆盖判据');
    assert.strictEqual(e.condition, DEF.CONDITION);
    const live = PTR.POINT_TYPES.find((t) => t.id === DEF.TYPE_ID);
    assert.ok(live, '落地后 main 注册表应有早买类型');
    assert.strictEqual(live.active, true); assert.strictEqual(live.label, e.label);
    assert.strictEqual(live.condition, e.condition);
    assert.deepStrictEqual(live.policy, e.policy);
    assert.deepStrictEqual(live.premise, e.premise);
    const ids = PTR.POINT_TYPES.map((t) => t.id);
    assert.strictEqual(ids[ids.indexOf('mm_early_confirm') + 1], 'late_pit_shakeout_reclaim');
    assert.strictEqual(ids[ids.indexOf('late_pit_shakeout_reclaim') + 1], 'market_maker_late_pit');
    assert.strictEqual(ids[ids.indexOf('mm_early_confirm') - 1], 'market_maker_regular_pit');
  });
  const mmMain = DEF.mmTypeCondition(DEF.MM_TYPES_MAIN), notMain = DEF.notMmTypeCondition(DEF.MM_TYPES_MAIN);
  const mmAb = DEF.mmTypeCondition(DEF.MM_TYPES_AB), notAb = DEF.notMmTypeCondition(DEF.MM_TYPES_AB);
  const legs = () => [
    { id: 'mmShapeBreak', action: 'sell', condition: `(${mmMain}) AND blockGapLe1Pct64 < 75 AND profitPercent <= -20`, sellDebounce: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 } },
    { id: 'mmStopLoss', action: 'sell', condition: `(${mmMain}) AND profitPercent <= -25 AND anchorTickIsBuy == 0`, bypassDebounce: true },
    { id: 'hardStopLoss', action: 'sell', condition: `profitPercent <= -30 AND ((${notMain}) OR boughtByPointType IS NULL)`, bypassDebounce: true },
    { id: 'stallClose', action: 'sell', condition: 'idleSecSinceLastSubstantialTick >= 55' },
  ];
  check('I4 三条做市卖腿：只把做市类型清单段换成补丁后清单（其余字面不动）；形状 = 单测 _test_mm_regular_type D2 同款', () => {
    const input = legs(); const snapshot = JSON.stringify(input);
    const out = DEF.extendMmSellLegs(input, DEF.MM_TYPES_MAIN, DEF.MM_TYPES_AB);
    assert.strictEqual(JSON.stringify(input), snapshot, '输入不被改动');
    assert.strictEqual(out[0].condition, `(${mmAb}) AND blockGapLe1Pct64 < 75 AND profitPercent <= -20`);
    assert.strictEqual(out[1].condition, `(${mmAb}) AND profitPercent <= -25 AND anchorTickIsBuy == 0`);
    assert.strictEqual(out[2].condition, `profitPercent <= -30 AND ((${notAb}) OR boughtByPointType IS NULL)`);
    assert.strictEqual(out[3].condition, 'idleSecSinceLastSubstantialTick >= 55');
    assert.deepStrictEqual(out[0].sellDebounce, { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 }, '去抖配置不动');
    assert.strictEqual(out[1].bypassDebounce, true);
    assert.ok(mmAb.endsWith(` OR boughtByPointType == '${DEF.TYPE_ID}'`) && notAb.endsWith(` AND boughtByPointType != '${DEF.TYPE_ID}'`));
  });
  check('I5 ★事故现场反证：清单外的卖腿引用了做市类型 / 清单文本缺失或重复 → throw（漏改一条 = 早买仓位少一条做市卖腿保护）', () => {
    assert.throws(() => DEF.extendMmSellLegs([...legs(), { id: 'x', condition: `profitPercent <= -10 AND (${mmMain})` }], DEF.MM_TYPES_MAIN, DEF.MM_TYPES_AB), /不在改造清单里/);
    assert.throws(() => DEF.extendMmSellLegs([{ id: 'mmShapeBreak', condition: 'profitPercent <= -20' }], DEF.MM_TYPES_MAIN, DEF.MM_TYPES_AB), /恰出现一次/);
    assert.throws(() => DEF.extendMmSellLegs([{ id: 'hardStopLoss', condition: `a AND ((${notMain}) OR b) AND c AND ((${notMain}) OR d)` }], DEF.MM_TYPES_MAIN, DEF.MM_TYPES_AB), /恰出现一次/);
    // 基底包里这三条腿的字面已不是单测锁定的形状（主包改版）→ 改造后的形状校验须拒（不许静默产出一条不一样的卖腿）
    const alt = legs(); alt[1].condition = `(${mmMain}) AND profitPercent <= -25`;
    assert.throws(() => DEF.extendMmSellLegs(alt, DEF.MM_TYPES_MAIN, DEF.MM_TYPES_AB), /mmStopLoss 改造后形状不符/);
    const alt2 = legs(); alt2[0].condition = `(${mmMain}) AND blockGapLe1Pct64 < 75`;
    assert.throws(() => DEF.extendMmSellLegs(alt2, DEF.MM_TYPES_MAIN, DEF.MM_TYPES_AB), /mmShapeBreak 改造后形状不符/);
  });
  check('I6 新买腿：照抄普通做市币专属腿（signalGate 等全同），只换 priority / pointType / condition / description；原腿不被改动', () => {
    const regular = { action: 'buy', priority: 26, pointType: DEF.CONFIRM_TYPE_ID, condition: 'x >= 1', maxExecutions: null, buyPhase: 'first',
      signalGate: { maxTriggers: 1, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] }, description: 'd', cards: 4, cooldownSec: 30 };
    const snapshot = JSON.stringify(regular);
    const leg = DEF.buildEarlyLeg(JSON.parse(JSON.stringify(regular)), 27);
    assert.strictEqual(JSON.stringify(regular), snapshot);
    assert.deepStrictEqual({ ...leg, priority: 26, pointType: DEF.CONFIRM_TYPE_ID, condition: 'x >= 1', description: 'd' }, regular);
    assert.strictEqual(leg.priority, 27); assert.strictEqual(leg.pointType, DEF.TYPE_ID); assert.strictEqual(leg.condition, DEF.CONDITION);
    assert.ok(leg.description.includes('前提不成立'));
    assert.deepStrictEqual(leg.signalGate, regular.signalGate); assert.strictEqual(leg.cards, 4); assert.strictEqual(leg.buyPhase, 'first');
  });
  check('I7 ★T440 主库做市类型清单按当前在役买入臂重列（6 类，含早买类型，不含停用 low_pit / late_pit_shakeout_reclaim）；对拍定义（历史 T319 清单）保持留档', () => {
    assert.deepStrictEqual([...MM.MARKET_MAKER_BUY_TYPES], ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', DEF.TYPE_ID, 'market_maker_late_pit']);
    assert.strictEqual(MM.isMarketMakerBuyType(DEF.TYPE_ID), true);
    assert.deepStrictEqual([...DEF.MM_TYPES_AB], [...DEF.MM_TYPES_MAIN, DEF.TYPE_ID]);
    assert.strictEqual(MM.marketMakerBuyTypeCondition(), "boughtByPointType == 'market_maker_rhythm_pit' OR boughtByPointType == 'mm_early_organic_momentum' OR boughtByPointType == 'high_momentum_cool_turnover' OR boughtByPointType == 'market_maker_regular_pit' OR boughtByPointType == 'mm_early_confirm' OR boughtByPointType == 'market_maker_late_pit'");
  });
}


// ───────────────────────── J ─────────────────────────
console.log('J. 早买腿不得妨碍确认腿（T319 续二 续：首轮对拍三种妨碍的修复）');
{
  const { BuySignalThrottle } = require('../src/trading-engine/core/BuySignalThrottle');
  const TokenPool = require('../src/core/token-pool');
  const TP = SRC('src/core/token-pool.js');
  const SE = SRC('src/strategies/StrategyEngine.js');
  // 对拍包形状的腿数组：钉包腿 + 早买腿；绑定了未激活类型的三条腿在组装时被剔除（序号随之前移）
  const LEGS = [{ priority: 0 }, { priority: 1 }, { priority: 20, pointType: 'market_maker_rhythm_pit' }, { priority: 19, pointType: 'steady_trend_climb' },
    { priority: 26, pointType: 'market_maker_regular_pit' }, { priority: 27, pointType: 'high_hold_retail' }, { priority: 27, pointType: 'mm_early_confirm' }];
  const ACTIVE = { market_maker_rhythm_pit: false, steady_trend_climb: true, market_maker_regular_pit: true, high_hold_retail: false, mm_early_confirm: true };
  const BY_TYPE = { mm_early_confirm: { confirmTypeId: 'market_maker_regular_pit', timeoutMs: 3000 } };
  const LEG_IDS = EP.resolvePremiseLegIds(LEGS, ACTIVE, BY_TYPE);
  const mkPool = () => {
    const p = new TokenPool(mkLogger(), null, null, {});
    p.addToken({ token: ADDR, chain: 'bsc', symbol: 'T' });
    return p;
  };

  check('J1 冷却锚撤回（BuySignalThrottle.unanchor）：早买发射后撤回 → 3 秒内确认腿照常发射；次数帽不回退；只能撤一次', () => {
    const t = new BuySignalThrottle(3000, 5, 0);
    assert.deepStrictEqual(t.admit(ADDR, 1000), { ok: true, fireCount: 1 });            // 早买腿发射
    assert.strictEqual(t.unanchor(ADDR, 1000), true);
    assert.deepStrictEqual(t.admit(ADDR, 1500), { ok: true, fireCount: 2 }, '★早买后 0.5s 确认腿仍能发射（= 基线买点）');
    assert.strictEqual(t.admit(ADDR, 2000).ok, false, '确认腿自己的发射照常起冷却');
    assert.strictEqual(t.unanchor(ADDR, 1000), false, '第二次撤回：撤不到');
    // 帽照算：早买 + 确认腿各占一次
    const c = new BuySignalThrottle(3000, 2, 0);
    assert.deepStrictEqual(c.admit(ADDR, 0), { ok: true, fireCount: 1 }); c.unanchor(ADDR, 0);
    assert.deepStrictEqual(c.admit(ADDR, 1), { ok: true, fireCount: 2 });
    assert.strictEqual(c.admit(ADDR, 99999).ok, false, '次数帽（2 次）仍封顶');
  });
  check('J2 ★事故现场反证（金狗 190 首轮对拍）：不撤回冷却锚 = 早买信号把确认腿在基线买点的发射吞掉（冷却结束后再评估又被别的门臂拒 → 两张大赢家没买到）', () => {
    const bad = new BuySignalThrottle(3000, 5, 0);
    bad.admit(ADDR, 1000);                                                            // 早买腿发射（随后被门拒）
    const r = bad.admit(ADDR, 1600);                                                  // 确认腿 0.6s 后在基线买点发射
    assert.strictEqual(r.ok, false); assert.match(r.reason, /冷却中/);
    const good = new BuySignalThrottle(3000, 5, 0);
    good.admit(ADDR, 1000); good.unanchor(ADDR, 1000);
    assert.strictEqual(good.admit(ADDR, 1600).ok, true);
  });
  check('J2b 撤回只认「刚发射的那一次」：未知票 / 时刻早于锚 / 距锚超过 2s / 非数值 → false 且锚不动', () => {
    const t = new BuySignalThrottle(3000, 5, 0);
    assert.strictEqual(t.unanchor('0xnone', 1000), false, '无发射记录');
    t.admit(ADDR, 1000);                                                              // 一次普通发射（锚=1000）
    assert.strictEqual(t.unanchor(ADDR, 999), false, '时刻早于锚');
    assert.strictEqual(t.unanchor(ADDR, 3001), false, '距锚超过 2s（不是刚发射的那一次）');
    assert.strictEqual(t.unanchor(ADDR, NaN), false); assert.strictEqual(t.unanchor(ADDR, undefined), false);
    assert.strictEqual(t.admit(ADDR, 2500).ok, false, '锚仍在 → 冷却照拦');
    assert.strictEqual(t.admit(ADDR, 4000).ok, true, '满 3 秒照常放行');
  });
  check('J3 腿 id 规则：前提腿 / 确认腿的引擎腿 id = buy_<组装序号>_<priority>（剔除未激活类型的专属腿后编号）——与两引擎组装模板对锁', () => {
    assert.deepStrictEqual([...LEG_IDS.premiseLegIds], ['buy_4_27']);
    assert.deepStrictEqual([...LEG_IDS.confirmLegIdsByType.get('mm_early_confirm')], ['buy_3_26']);
    assert.strictEqual(LEG_IDS.legTypeById.get('buy_4_27'), 'mm_early_confirm');
    assert.ok(BT.includes('id: `${kind}_${idx}_${s.priority || 0}`'), '回测引擎腿 id 模板');
    assert.ok(FM.includes('id: `buy_${idx}_${s.priority || 0}`'), '实时引擎腿 id 模板');
    assert.ok(AB.includes('buyLegs.filter((leg) => !(leg.pointType && activeById[leg.pointType] === false))'), '_buildStrategyConfig 的剔除规则（腿 id 规则的前提）');
    // 早买类型被实验级停用 → 它的腿不组装 → 不在任何集合里
    const off = EP.resolvePremiseLegIds(LEGS, { ...ACTIVE, mm_early_confirm: false }, {});
    assert.strictEqual(off.premiseLegIds.size, 0);
    assert.deepStrictEqual([...EP.resolvePremiseLegIds(undefined, ACTIVE, BY_TYPE).premiseLegIds], []);
  });
  check('J4 让位判定（纯函数）：前提腿 ∧ 确认腿已对该票发过信号（≥1，被门拒也算）→ 返回确认腿 id；否则 null', () => {
    const fired = { '0xa': { 'buy_3_26': 1 }, '0xb': {} };
    const cnt = (tok) => (id) => (fired[tok][id] || 0);
    assert.strictEqual(EP.premiseLegYields('buy_4_27', '0xa', LEG_IDS, BY_TYPE, cnt('0xa')), 'buy_3_26', '确认腿发过（被门拒）→ 让位');
    assert.strictEqual(EP.premiseLegYields('buy_4_27', '0xb', LEG_IDS, BY_TYPE, cnt('0xb')), null, '确认腿没发过 → 不让位');
    assert.strictEqual(EP.premiseLegYields('buy_3_26', '0xa', LEG_IDS, BY_TYPE, cnt('0xa')), null, '确认腿自己不受限');
    assert.strictEqual(EP.premiseLegYields('buy_0_0', '0xa', LEG_IDS, BY_TYPE, cnt('0xa')), null, '普通腿不受限');
    assert.strictEqual(EP.premiseLegYields('buy_9_9', '0xa', LEG_IDS, BY_TYPE, cnt('0xa')), null, '未知腿');
  });
  const mkYieldCtx = (enabled = true) => {
    const ctx = {
      _premiseEnabled: enabled, _premiseByType: BY_TYPE,
      _premiseLegIds: LEG_IDS.premiseLegIds, _premiseLegTypeByLegId: LEG_IDS.legTypeById, _premiseConfirmLegIds: LEG_IDS.confirmLegIdsByType,
      _signalSourceTriggerCounts: new Map(),
      _signalSourceLastTriggerAt: new Map(),
    };
    ctx._sgTriggerCount = AbstractTradingEngine.prototype._sgTriggerCount;
    ctx._sgRecordTrigger = AbstractTradingEngine.prototype._sgRecordTrigger;
    ctx._premiseLegYields = AbstractTradingEngine.prototype._premiseLegYields;
    return ctx;
  };
  check('J5 ★引擎让位（真方法 + 真触发记账）：确认腿对该票发过信号后早买腿让位；别的票不受影响；机制未启用恒不让位', () => {
    const ctx = mkYieldCtx();
    assert.strictEqual(ctx._premiseLegYields('buy_4_27', ADDR), null, '确认腿还没发过');
    ctx._sgRecordTrigger(ADDR, 'buy_3_26');                                           // 确认腿发过一次（无论被门拒还是成交）
    assert.strictEqual(ctx._premiseLegYields('buy_4_27', ADDR), 'buy_3_26');
    assert.strictEqual(ctx._premiseLegYields('buy_4_27', '0xother'), null, '按票判');
    assert.strictEqual(ctx._premiseLegYields('buy_3_26', ADDR), null);
    assert.strictEqual(mkYieldCtx(false)._premiseLegYields('buy_4_27', ADDR), null);
  });
  check('J6 ★引擎不占冷却（真方法 + 真节流器）：只有前提腿的发射撤回冷却锚；普通腿的发射照常起冷却；机制未启用不撤', () => {
    const ctx = { _premiseEnabled: true, _premiseLegIds: LEG_IDS.premiseLegIds, _buySignalThrottle: new BuySignalThrottle(3000, 5, 0),
      _premiseThrottleUnanchor: AbstractTradingEngine.prototype._premiseThrottleUnanchor };
    ctx._buySignalThrottle.admit(ADDR, 1000);
    assert.strictEqual(ctx._premiseThrottleUnanchor({ id: 'buy_4_27' }, ADDR, 1000), true, '前提腿：撤回');
    assert.strictEqual(ctx._buySignalThrottle.admit(ADDR, 1200).ok, true, '确认腿在 0.2s 后照常发射');
    assert.strictEqual(ctx._premiseThrottleUnanchor({ id: 'buy_3_26' }, ADDR, 1201), false, '普通腿：不撤（哪怕紧跟着调）');
    assert.strictEqual(ctx._buySignalThrottle.admit(ADDR, 2000).ok, false, '普通腿的冷却仍在');
    const off = { _premiseEnabled: false, _premiseLegIds: LEG_IDS.premiseLegIds, _buySignalThrottle: new BuySignalThrottle(3000, 5, 0),
      _premiseThrottleUnanchor: AbstractTradingEngine.prototype._premiseThrottleUnanchor };
    off._buySignalThrottle.admit('0xx', 1000);
    assert.strictEqual(off._premiseThrottleUnanchor({ id: 'buy_4_27' }, '0xx', 1000), false);
    assert.strictEqual(off._buySignalThrottle.admit('0xx', 1500).ok, false, '机制未启用 = 节流器行为原样');
    assert.strictEqual(ctx._premiseThrottleUnanchor({ id: 'no-such-leg' }, ADDR, 99999), false);
    assert.strictEqual(ctx._premiseThrottleUnanchor(null, ADDR, 99999), false);
  });
  check('J7 TokenPool.removeLastCompletedPair：只认「该票唯一的一个回合 ∧ 卖出时刻 ≤ 传入时刻 ∧ 距今 ≤5 分钟」；旧回合 / 多回合 / 时刻对不上 → 不动', () => {
    const p = mkPool();
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', T0), false, '没有回合');
    p.addCompletedPair(ADDR, 'bsc', { buyTime: T0 - 600000, sellTime: T0 - 600000, returnRate: 50, pnl: 0.1 });
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', T0), false, '是 10 分钟前的旧回合（不是刚成交的这一轮）→ 不动');
    assert.strictEqual(p.getLastPairReturnRate(ADDR, 'bsc'), 50);
    p.getToken(ADDR, 'bsc').completedPairs.length = 0;
    p.addCompletedPair(ADDR, 'bsc', { buyTime: T0, sellTime: T0 + 3600, returnRate: 2.9, pnl: 0.006 });
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', T0 + 3300), false, '传入时刻早于卖出成交时刻 → 不动');
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', T0 + 3600), true, '回测：同一虚拟时刻');
    assert.strictEqual(p.getToken(ADDR, 'bsc').completedPairs.length, 0);
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', T0 + 3600), false, '已被撤过');
    p.addCompletedPair(ADDR, 'bsc', { buyTime: T0, sellTime: T0 + 4000, returnRate: 1, pnl: 0 });
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', T0 + 4500), true, '实时：成交后调入（传入时刻晚于成交时刻）');
    p.addCompletedPair(ADDR, 'bsc', { buyTime: T0, sellTime: T0 + 5000, returnRate: 1, pnl: 0 });
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', NaN), false);
    assert.strictEqual(p.removeLastCompletedPair('0xnone', 'bsc', T0), false);
    p.getToken(ADDR, 'bsc').completedPairs.length = 0;
    p.addCompletedPair(ADDR, 'bsc', { buyTime: T0, sellTime: T0 + 6000, returnRate: 1, pnl: 0 });
    p.addCompletedPair(ADDR, 'bsc', { buyTime: T0, sellTime: T0 + 7000, returnRate: 1, pnl: 0 });
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', T0 + 7000), false, '不止一个回合 → 不动');
    assert.strictEqual(p.getToken(ADDR, 'bsc').completedPairs.length, 2);
  });
  check('J8 ★首买腿可见性（回合路由判据对锁）：首买腿仅 completedPairs==0 可见 → 前提离场撤回回合后首买腿（含普通做市腿）对该票重新可见', () => {
    assert.ok(SE.includes("if (strategy.buyPhase === 'first' && completedPairs > 0) return false;") || SE.includes("if (strategy.buyPhase === 'first' && completedPairs > 0) continue;"), 'StrategyEngine 首买腿路由判据');
    assert.ok(SE.includes('_isStrategyEligible(strategy, tokenData, timestamp, actionFilter, excludeIds)'), 'evaluate/mayTrigger 共用 _isStrategyEligible 过滤判据');
    const p = mkPool();
    const visibleToFirst = () => !((p.getToken(ADDR, 'bsc').completedPairs || []).length > 0);
    assert.strictEqual(visibleToFirst(), true, 'round 0');
    p.addCompletedPair(ADDR, 'bsc', { buyTime: T0, sellTime: T0 + 3600, returnRate: 2.9, pnl: 0.006 });
    assert.strictEqual(visibleToFirst(), false, '★事故现场：前提离场记了一个回合 → 首买腿不可见 → 基线靠普通做市腿赚 0.53 B 的票买不回来');
    assert.strictEqual(p.removeLastCompletedPair(ADDR, 'bsc', T0 + 3600), true);
    assert.strictEqual(visibleToFirst(), true, '撤回后重新可见');
    assert.ok(TP.includes('removeLastCompletedPair(tokenAddress, chain, sellTimeMs) {'));
  });
  check('J9 ★两引擎接线（源码锁）：让位在 T110 之前；不占冷却在 admit 放行之后、受 _premiseEnabled 门；硬出口成功后撤回回合', () => {
    for (const [src, now] of [[BT, 'nowTs'], [FM, 'Date.now()']]) {
      const y = "if (!opts.resume && this._premiseEnabled) {\n        const _premiseYieldTo = this._premiseLegYields(strategy.id, tokenAddress);";
      assert.strictEqual(count(src, y), 1);
      assert.strictEqual(count(src, "return { success: false, reason: `前提腿让位: 确认腿 ${_premiseYieldTo} 已对该票发过信号` };"), 1, '让位须打留痕并返回');
      assert.ok(src.includes('前提腿让位 | 确认腿 ${_premiseYieldTo} 已对该票发过信号（被门拒也算）'), '让位留痕日志');
      const iYield = src.indexOf(y);
      const iNoTrig = src.indexOf("return { success: false, reason: '无触发买入策略' };");
      const iThrottle = src.indexOf('const _throttleAdmit = this._buySignalThrottle.admit(');
      assert.ok(iNoTrig < iYield && iYield < iThrottle, '无触发 → 让位 → T110');
      const u = `if (this._premiseEnabled) this._premiseThrottleUnanchor(strategy, tokenAddress, ${now});`;
      assert.strictEqual(count(src, u), 1);
      const iUn = src.indexOf(u);
      assert.ok(iThrottle < iUn && iUn - iThrottle < 900, '撤回紧随 admit');
      const blk = src.slice(iThrottle, iUn);
      assert.ok(/if \(!_throttleAdmit\.ok\) \{[\s\S]*return \{ success: false, reason: `买信号节流拦截:/.test(blk), '只在 admit 放行之后（被拦 return 在前）');
      assert.ok(src.slice(src.lastIndexOf('\n', src.lastIndexOf('if (!opts.resume) {', iThrottle)), iThrottle).includes('if (!opts.resume) {'), '在 !opts.resume 之内');
      // 存量零依赖：两处新调用都带 _premiseEnabled 门（机制未启用的实验/桩对象不依赖新方法）
      assert.strictEqual(count(src, 'this._premiseThrottleUnanchor('), 1);
      assert.strictEqual(count(src, 'this._revertPremiseRound('), 1);
      assert.ok(src.includes(`if (EP.isPremiseFailLeg(strategy)) this._revertPremiseRound(token, ${now});`), '前提失效因子卖腿成交成功后撤回本轮（T367 移入正常卖腿成功分支）');
      assert.strictEqual(count(src, '_buySignalThrottle'), 4, 'T110 调用点不增不减（_test_buy_signal_throttle 的锁）');
    }
    // 基类：启用时解析腿 id；入口归零
    assert.ok(AB.includes('const legIds = EP.resolvePremiseLegIds(def.buyLegs, this._pointTypeActiveById, premise.byType);'));
    assert.strictEqual(count(AB, 'this._premiseLegIds = legIds.premiseLegIds;'), 1, '前提腿 id 集须落到引擎字段');
    assert.strictEqual(count(AB, 'this._premiseLegTypeByLegId = legIds.legTypeById;'), 1);
    assert.strictEqual(count(AB, 'this._premiseConfirmLegIds = legIds.confirmLegIdsByType;'), 1, '确认腿 id 集须落到引擎字段');
    assert.strictEqual(count(AB, 'this._premiseLegIds = new Set();'), 2, '构造函数 + 包解析入口归零');
  });
  check('J10 ★T367 因子卖腿触发与撤回接线：包内 premiseFailExit 条件由 entryPremiseFailed 因子驱动；仅该腿成交成功后才撤回本轮', () => {
    const PACK = require('../scripts/deploy-trading-strategy.cjs').PACK_DEFINITION;
    const leg = PACK.sellLegs.find((l) => l.id === 'premiseFailExit');
    const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator');
    const EV = new ConditionEvaluator();
    assert.strictEqual(EV.evaluate(EV.parseCondition(leg.condition), { entryPremiseFailed: 1 }), true);
    assert.strictEqual(EV.evaluate(EV.parseCondition(leg.condition), { entryPremiseFailed: 0 }), false);
    assert.strictEqual(EP.isPremiseFailLeg({ conditionText: leg.condition }), true);
    assert.strictEqual(EP.isPremiseFailLeg({ conditionText: 'profitPercent <= -30' }), false);
    // 两引擎 _emitSellSignal 成功分支各恰一处撤回（且带 EP.isPremiseFailLeg 门）
    for (const [src, now] of [[BT, 'nowTs'], [FM, 'Date.now()']]) {
      const call = `if (EP.isPremiseFailLeg(strategy)) this._revertPremiseRound(token, ${now});`;
      assert.strictEqual(count(src, call), 1);
      assert.strictEqual(count(src, 'this._revertPremiseRound('), 1);
    }
    // 撤回行为本身（真 TokenPool）：卖出成功时 premise fail 腿 → 撤回；其它腿（L3 已覆盖失败方向）由签名门排除
    assert.strictEqual(count(BT, 'if (EP.isPremiseFailLeg(strategy)) this._revertPremiseRound'), 1);
    assert.strictEqual(count(FM, 'if (EP.isPremiseFailLeg(strategy)) this._revertPremiseRound'), 1);
  });
  check('J11 撤回失败只告警不抛：回合记录对不上（期间又有别的全清）→ false + warn 留痕', () => {
    const pool = mkPool();
    pool.addCompletedPair(ADDR, 'bsc', { buyTime: T0, sellTime: T0 + 999999, returnRate: 99, pnl: 1 });
    const ctx = { _premiseEnabled: true, _experimentId: 'e', logger: mkLogger(), _tokenPool: pool,
      _revertPremiseRound: AbstractTradingEngine.prototype._revertPremiseRound };
    assert.strictEqual(ctx._revertPremiseRound({ token: ADDR, chain: 'bsc', symbol: 'T' }, T0 + 3600), false);
    assert.ok(ctx.logger.lines.some((l) => l.startsWith('warn') && l.includes('撤回「已完成交易对」失败')));
    assert.strictEqual(pool.getToken(ADDR, 'bsc').completedPairs.length, 1, '别人的回合不动');
    assert.strictEqual({ _premiseEnabled: false, _revertPremiseRound: AbstractTradingEngine.prototype._revertPremiseRound }
      ._revertPremiseRound({ token: ADDR }, T0), false);
  });
}


// ───────────────────────── K ─────────────────────────
console.log('K. 确认帧补门（T319 续二 续二：前提成立的那一刻 = 确认腿的买点，按确认类型的 policy 再过一遍门）');
{
  const OK = { pass: true, reason: null, primary: null };
  const REJECT = { pass: false, reason: '因子门拒买（mm_pulse_leg）', primary: { gate: 'fp', code: 'mm_pulse_leg' } };
  const mkGateCtx = ({ gateResult = OK } = {}) => {
    const fa = newFA();
    const ctx = mkEngineCtx(fa, { enabled: true });
    ctx._gateLayerUnified = true;
    ctx._premiseByType = { early: { confirmTypeId: 'market_maker_regular_pit', timeoutMs: 3000 } };
    ctx._premiseEval = EP.createPremiseEvaluator([{ id: 'market_maker_regular_pit', condition: 'actTotalBnb >= 2.5' }]);
    for (const m of ['_premiseConfirmGate', '_premiseGateAnchorMs', '_premiseConfirmLegStrategy', '_premiseTypeOfConfirm']) ctx[m] = AbstractTradingEngine.prototype[m];
    // 确认帧分类（真引擎 _classifyPointType 按注册表阶梯在此刻的因子表上分类）：桩 = 普通做市币（基线此刻若发信号所用类型）
    ctx.classifyCalls = 0;
    ctx._classifyPointType = (f) => { ctx.classifyCalls++; return ctx.classified || { type: 'market_maker_regular_pit', label: '普通做市币', policy: REG_POLICY, version: 'x', snapshot: {} }; };
    ctx._premiseConfirmLegIds = new Map([['early', new Set(['buy_3_26'])]]);
    ctx._strategyEngine = { getAllStrategies: () => [{ id: 'buy_3_26', signalGate: { bpPassLevels: ['neutral'] } }, { id: 'buy_4_27', signalGate: { bpPassLevels: ['good'] } }] };
    ctx.gateCalls = []; ctx.writes = [];
    ctx._updateSignalMetadata = async () => { ctx.writes.push('META'); };
    ctx._updateSignalStatus = async () => { ctx.writes.push('STATUS'); };
    ctx._gateLayerEvaluate = async function (...args) {
      const [tokenAddress, token, faState, signalId, strategy, factors, c] = args;
      ctx.gateCalls.push({ selfIsProxy: this !== ctx, tokenAddress, signalId, strategy, factors, c, hasServices: ['_buyPointCheckService', '_cheatCheckService', 'logger'].every((k) => this[k] === ctx[k]) });
      await this._updateSignalMetadata(1, {}); await this._updateSignalStatus(1, 'failed', {});   // 真门层内部的两次信号写入
      if (gateResult instanceof Error) throw gateResult;
      return gateResult;
    };
    ctx.arm = (sinceMs = T0 + 1000) => { ctx._premiseArmAtFill(ADDR, 'early', sinceMs); return ctx; };
    return ctx;
  };
  const F_YES = { actTotalBnb: 2.5, currentPriceBnb: 1e-9 }; const F_NO = { actTotalBnb: 1.4 };
  const TOKEN = { token: ADDR, chain: 'bsc', symbol: 'T', status: 'bought' };
  const REG_POLICY = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').policy;
  const REG_POLICY_CONFIRM = FP.stripConfirmGateSkipArms(REG_POLICY);
  // mkGateCtx 的分类桩在调用时读 REG_POLICY（常量定义于此、首次调用在其后）

  const faChecking = (ctx) => ctx._factorAggregator.getEntryPremise(ADDR).checking;
  check('K1 全因子代包 ∧ confirmGate 缺省开：前提成立 → holds（不再直接确认）；评估中再观察恒 none（不重复发起、已过时限也不离场——等这次评估的结论）', () => {
    const ctx = mkGateCtx().arm(T0);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, T0 + 500), 'holds');
    assert.strictEqual(faChecking(ctx), true);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, T0 + 600), 'none', '评估中不重复发起');
    assert.strictEqual(ctx._premiseObserve(ADDR, F_NO, T0 + 99999), 'none', '★评估中不按时限离场');
  });
  check('K2 ★补门通过 → confirmed：锁存已确认、评估标记解除；门层入参 = 此刻分类的类型 policy / signalId=null / 确认腿 bpPassLevels / 当前因子表 / 取数锚', async () => {
    const ctx = mkGateCtx().arm(T0);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, T0 + 500), 'holds');
    assert.strictEqual(await ctx._premiseConfirmGate(TOKEN, F_YES, T0 + 500), 'confirmed', ctx.logger.lines.filter((l) => l.startsWith('warn')).join(' ||'));
    assert.deepStrictEqual(ctx._factorAggregator.getEntryPremise(ADDR), { confirmTypeId: 'market_maker_regular_pit', sinceMs: T0, timeoutMs: 3000, confirmGate: true, confirmCondition: null, failed: false, confirmed: true, confirmedAtMs: T0 + 500, checking: false });
    assert.strictEqual(ctx.gateCalls.length, 1);
    const g = ctx.gateCalls[0];
    assert.strictEqual(g.selfIsProxy, true, '以引擎对象为原型的浅代理调用');
    assert.deepStrictEqual(g.strategy, { id: 'buy_3_26', signalGate: { bpPassLevels: ['neutral'] } }, '确认腿（不是早买腿）的 bpPassLevels');
    assert.strictEqual(g.signalId, null, '补门不是一次新信号');
    assert.strictEqual(g.factors, F_YES); assert.strictEqual(g.c.fireFactors, F_YES);
    assert.deepStrictEqual(g.c.pointTypePolicy, REG_POLICY_CONFIRM, '此刻分类类型（普通做市币）的 policy，剔除确认帧跳过臂（T325 mm_multi_wallet_bundle）');
    assert.ok(REG_POLICY.factorCheckArmActivate.includes('mm_multi_wallet_bundle') && !g.c.pointTypePolicy.factorCheckArmActivate.includes('mm_multi_wallet_bundle'), '确认帧补门跳过 T325 新臂');
    assert.notStrictEqual(g.c.pointTypePolicy, REG_POLICY, '不原地改注册表 policy');
    assert.strictEqual(g.c.pointTypeInfo.type, 'market_maker_regular_pit');
    assert.strictEqual(ctx.classifyCalls, 1, '确认帧上分类恰一次（同一份因子表）');
    assert.ok(ctx.logger.lines.some((l) => l.includes('前提已确认（确认帧补门通过）') && l.includes('持有=0.5s')));
    assert.strictEqual(ctx.emitted.length, 0);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_NO, T0 + 99999), 'none', '已确认后过时限也不离场');
  });
  check('K2b ★门激活集跟此刻的分类走：严格帧上若被更靠前的形状类型认领，基线用的是那个类型的 policy——补门同样（不是写死确认类型的 policy）；包未启用 pointType=null', async () => {
    const other = { type: 'steady_trend_climb', label: '持续上涨', policy: { factorCheckArms: 'cheatOnly' }, version: 'x', snapshot: {} };
    const ctx = mkGateCtx().arm(T0); ctx.classified = other;
    ctx._premiseObserve(ADDR, F_YES, T0 + 500);
    assert.strictEqual(await ctx._premiseConfirmGate(TOKEN, F_YES, T0 + 500), 'confirmed');
    assert.strictEqual(ctx.gateCalls[0].c.pointTypePolicy, other.policy); assert.strictEqual(ctx.gateCalls[0].c.pointTypeInfo, other);
    const off = mkGateCtx().arm(T0); off._classifyPointType = () => null;
    off._premiseObserve(ADDR, F_YES, T0 + 500);
    await off._premiseConfirmGate(TOKEN, F_YES, T0 + 500);
    assert.strictEqual(off.gateCalls[0].c.pointTypePolicy, null, '未启用 pointType=null（与买路径同处理）');
    assert.strictEqual(off.gateCalls[0].c.pointTypeInfo.type, 'market_maker_regular_pit', '留痕类型回落为确认类型');
  });
  check('K3 ★T367 补门被拒 → 置前提 failed 终态 + 返回 due（交因子卖腿 premiseFailExit）；确认标记解除；此后即便判据成立也恒 due 不翻案', async () => {
    const ctx = mkGateCtx({ gateResult: REJECT }).arm(T0);
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, T0 + 500), 'holds');
    assert.strictEqual(await ctx._premiseConfirmGate(TOKEN, F_YES, T0 + 500), 'due');
    const pp = ctx._factorAggregator.getEntryPremise(ADDR);
    assert.strictEqual(pp.failed, true, '确认腿门拒 = 前提失效写一次');
    assert.strictEqual(pp.confirmed, false);
    assert.strictEqual(faChecking(ctx), false);
    assert.ok(ctx.logger.lines.some((l) => l.includes('前提不成立 | T 确认腿的门在确认帧拒（fp:mm_pulse_leg）→ 置前提失效交因子卖腿离场（premiseFailExit）')));
    assert.strictEqual(ctx._premiseObserve(ADDR, F_YES, T0 + 600), 'due', 'failed 终态：不再确认，交因子卖腿');
    assert.strictEqual(ctx._premiseObserve(ADDR, F_NO, T0 + 700), 'due');
    // 对照：不补门（首版）= 这张票被当成「已确认」一直拿着
    const naive = mkGateCtx().arm(T0); naive._gateLayerUnified = false;
    assert.strictEqual(naive._premiseObserve(ADDR, F_YES, T0 + 500), 'confirmed');
    assert.strictEqual(naive.gateCalls.length, 0, '★首版形状：前提成立即确认，确认腿的门根本没过');
  });
  check('K4 ★不写信号行：真门层内部的信号元数据/状态写入在补门里被屏蔽；引擎对象上的两个方法不被改动', async () => {
    const ctx = mkGateCtx().arm(T0);
    ctx._premiseObserve(ADDR, F_YES, T0 + 500);
    await ctx._premiseConfirmGate(TOKEN, F_YES, T0 + 500);
    assert.strictEqual(ctx.writes.length, 0, '补门不得写任何信号行');
    assert.strictEqual(ctx._updateSignalMetadata === mkGateCtx()._updateSignalMetadata, false, '（占位）每个 ctx 各有自己的桩');
    const raw = mkEngineCtx(newFA(), { enabled: true });
    const probe = Object.create(raw); probe._updateSignalMetadata = async () => {}; probe._updateSignalStatus = async () => {};
    assert.notStrictEqual(raw._updateSignalMetadata, probe._updateSignalMetadata, '代理上的屏蔽不回写原型（引擎对象）');
  });
  check('K5 门层无结论 / 评估抛异常 → 不冒充通过：返回 error、未确认、评估标记解除 → 下一次观察可再发起，时限到了照常离场', async () => {
    const a = mkGateCtx({ gateResult: null }).arm(T0);
    a._premiseObserve(ADDR, F_YES, T0 + 500);
    assert.strictEqual(await a._premiseConfirmGate(TOKEN, F_YES, T0 + 500), 'due', '无结论=不通过=置前提失效（fail-closed）');
    assert.strictEqual(a._factorAggregator.getEntryPremise(ADDR).failed, true);
    assert.strictEqual(a._premiseObserve(ADDR, F_YES, T0 + 600), 'due');
    const b = mkGateCtx({ gateResult: new Error('取数炸了') }).arm(T0);
    b._premiseObserve(ADDR, F_YES, T0 + 500);
    assert.strictEqual(await b._premiseConfirmGate(TOKEN, F_YES, T0 + 500), 'error');
    assert.strictEqual(b._factorAggregator.getEntryPremise(ADDR).confirmed, false); assert.strictEqual(b._factorAggregator.getEntryPremise(ADDR).failed, false);
    assert.strictEqual(faChecking(b), false, '异常后评估标记解除');
    assert.ok(b.logger.lines.some((l) => l.startsWith('warn') && l.includes('前提确认补门评估异常')));
    assert.strictEqual(b._premiseObserve(ADDR, F_YES, T0 + 900), 'holds', '下一次观察可再发起');
    assert.strictEqual(b._premiseObserve(ADDR, F_NO, T0 + 3001), 'none', '评估中');
    b._factorAggregator.releaseEntryPremiseChecking(ADDR);
    assert.strictEqual(b._premiseObserve(ADDR, F_NO, T0 + 3001), 'due', '解除后时限已过 → 照常离场');
  });
  check('K6 不需要补门的两种情形：premise.confirmGate=false 或包非全因子代（_gateLayerUnified≠true）→ 前提成立直接 confirmed（零门层调用）', async () => {
    const off = mkGateCtx().arm(T0);
    off._premiseArmAtFill(ADDR, 'early', T0);
    off._factorAggregator.setEntryPremise(ADDR, { confirmTypeId: 'market_maker_regular_pit', sinceMs: T0, timeoutMs: 3000, confirmGate: false });
    assert.strictEqual(off._premiseObserve(ADDR, F_YES, T0 + 500), 'confirmed');
    const legacy = mkGateCtx().arm(T0); legacy._gateLayerUnified = false;
    assert.strictEqual(legacy._premiseObserve(ADDR, F_YES, T0 + 500), 'confirmed');
    assert.strictEqual(off.gateCalls.length + legacy.gateCalls.length, 0);
    // 没有前提 / 已确认 → 调补门也是 no-op
    assert.strictEqual(await off._premiseConfirmGate(TOKEN, F_YES, T0 + 600), 'none', '已确认（无评估标记）→ 补门 no-op');
  });
  check('K6b ★T354/T367/T418 现行注册表 mm_early_confirm（confirmGate:false + confirmCondition 去两条累积子句 + 放宽四条确认线）全链路：gap=70 → wait；act2.1/tps1.3/gap75/curVs75 + tradedBlkCount=5 帧直接 confirmed（普通做市币严格判据本不过）', () => {
    const live0 = PTR.POINT_TYPES.find((t) => t.id === 'mm_early_confirm');
    const np = EP.normalizePremise(live0, PTR.POINT_TYPES);
    assert.strictEqual(np.confirmGate, false, '现行注册表 mm_early_confirm confirmGate:false');
    assert.strictEqual(np.confirmCondition, PTR.MM_EARLY_CONFIRM_CONDITION);
    const mkFrame = (over = {}) => ({
      tokenAgeSec: 10, actTotalBnb: 3, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90,
      bundle2WalletBnbSharePct: 70, firstBlockBuySupplyPct: 10, launchBundleClusterSharePct: 10,
      currentVsLaunchPct: 120, tradedBlkCount: 5, ...over,
    });
    const ctx = mkGateCtx();
    ctx._premiseByType = { early: { ...np } };
    ctx._premiseEval = EP.createPremiseEvaluator(PTR.POINT_TYPES);
    ctx.arm(T0);
    assert.strictEqual(ctx._factorAggregator.getEntryPremise(ADDR).confirmGate, false, '锁存保留 confirmGate:false');
    assert.strictEqual(ctx._factorAggregator.getEntryPremise(ADDR).confirmCondition, PTR.MM_EARLY_CONFIRM_CONDITION, '锁存覆盖判据');
    assert.strictEqual(ctx._premiseObserve(ADDR, mkFrame({ blockGapLe1Pct16: 70 }), T0 + 500), 'wait', 'blockGap=70<75 形态不成立');
    assert.strictEqual(ctx._premiseObserve(ADDR, mkFrame({ actTotalBnb: 2.1, tradesPerSecSinceLaunch: 1.3, blockGapLe1Pct16: 75, currentVsLaunchPct: 75, tradedBlkCount: 5 }), T0 + 600), 'confirmed', 'T418 放宽线（act2.1/tps1.3/gap75/curVs75）+ tradedBlkCount=5 帧成立——普通做市币严格判据本不过');
    assert.strictEqual(ctx._factorAggregator.getEntryPremise(ADDR).confirmed, true);
    assert.strictEqual(ctx.gateCalls.length, 0, '零统一门层调用（不再过因子过滤门臂）');
    assert.strictEqual(ctx.classifyCalls, 0, '零确认帧分类调用');
  });
  check('K7 评估期间仓位被别的腿平掉（锁存已清）→ none：不确认、不离场', async () => {
    const ctx = mkGateCtx().arm(T0);
    ctx._premiseObserve(ADDR, F_YES, T0 + 500);
    ctx._gateLayerEvaluate = async () => { ctx._factorAggregator.clearBuyState(ADDR); ctx._factorAggregator.setEntryPremise(ADDR, null); return OK; };
    assert.strictEqual(await ctx._premiseConfirmGate(TOKEN, F_YES, T0 + 500), 'none');
    assert.strictEqual(ctx.emitted.length, 0); assert.strictEqual(ctx._factorAggregator.getEntryPremise(ADDR), null);
    assert.strictEqual(await ctx._premiseConfirmGate(TOKEN, F_YES, T0 + 600), 'none', '无前提 → no-op');
  });
  check('K8 确认腿策略对象：取该确认类型第一条腿的 bpPassLevels；包里没有确认腿 → {signalGate:null}（门层按缺省档）', () => {
    const ctx = mkGateCtx();
    assert.deepStrictEqual(ctx._premiseConfirmLegStrategy('early'), { id: 'buy_3_26', signalGate: { bpPassLevels: ['neutral'] } });
    ctx._premiseConfirmLegIds = new Map([['early', new Set(['buy_9_9'])]]);
    assert.deepStrictEqual(ctx._premiseConfirmLegStrategy('early'), { signalGate: null });
    ctx._premiseConfirmLegIds = new Map();
    assert.deepStrictEqual(ctx._premiseConfirmLegStrategy('early'), { signalGate: null });
  });
  check('K9 取数锚：回测 = 虚拟时刻 nowMs（与首次门层评估 anchorMs 同口径）；基类缺省 = null（实时 service 内取墙钟）', () => {
    assert.strictEqual(AbstractTradingEngine.prototype._premiseGateAnchorMs(T0), null);
    assert.strictEqual(BacktestEngine.prototype._premiseGateAnchorMs(T0 + 5), T0 + 5);
    assert.ok(FM.includes('_premiseGateAnchorMs(nowMs) {') === false, '实时引擎不覆盖（走基类 null）');
  });
  check('K10 ★两引擎接线（源码锁，T367 版）：持仓路径 holds→确认帧补门（本 tick 不走卖腿）/ due·confirmed→按新因子表走正常卖腿；扫描 due→_premiseEvaluateSellPath 正常卖路径', () => {
    // 回测
    const i = BT.indexOf("if (heldTick && !this._buyingTokens.has(tick.token_address)) {");
    const seg = BT.slice(i, BT.indexOf("perf.sell += Date.now() - _p0;", i));
    assert.ok(seg.includes("const _premiseVerdict = this._premiseEnabled ? this._premiseObserve(tick.token_address, factors, tickTs) : 'none';"));
    assert.ok(seg.includes("if (_premiseVerdict === 'holds') {") && seg.includes('const _cg = await this._premiseConfirmGate(token, factors, tickTs);'));
    assert.ok(seg.includes('if (!_premiseSkipSell) {') && seg.includes('const _slHit = this._stopLossHit(factors);') && seg.includes('await this._evaluateSellPath(token, factors, tick);'));
    assert.ok(!seg.includes('_premiseExit'), '无硬出口调用');
    // 实时
    const j = FM.indexOf("if (token.status === 'bought' && !this._buyingTokens.has(tokenAddress)) {");
    const fseg = FM.slice(j, FM.indexOf('this._evaluateSellPath(tokenAddress, factors, tick)', j));
    assert.ok(fseg.includes("const _premiseVerdict = this._premiseObserve(tokenAddress, factors, _nowPremise);"));
    assert.ok(/if \(_premiseVerdict === 'holds'\) \{[\s\S]*?this\._premiseConfirmGate\(token, factors, _nowPremise\)\s*\.catch\([\s\S]*?return;\s*\}/.test(fseg), '补门异常须被接住且 return（本 tick 不走卖腿）');
    assert.ok(fseg.includes("if (_premiseVerdict === 'confirmed') {") && fseg.includes('factors = this._factorAggregator.buildFactorMap(tokenAddress, _nowPremise) || factors;'));
    assert.ok(fseg.includes('// T333 首块买入钱包清仓硬出口'), '其余情形落回原路径');
    assert.ok(!fseg.includes('_premiseExit'), '无硬出口调用');
    assert.strictEqual(count(FM, '_premiseObserve('), 1); assert.strictEqual(count(BT, '_premiseObserve('), 1);
    // 扫描：due → 正常卖路径；holds 补门 due → 重建因子表后正常卖路径
    assert.ok(AB.includes("if (verdict === 'due') {\n        await this._premiseEvaluateSellPath(token, factors, nowMs);\n      } else if (verdict === 'holds') {"));
    assert.ok(AB.includes("const _cg = await this._premiseConfirmGate(token, factors, nowMs);\n        if (_cg === 'due') {") && AB.includes('await this._premiseEvaluateSellPath(token, f2, nowMs);'));
    assert.ok(!AB.includes('_premiseExit('), '基类无硬出口');
    assert.ok(!AB.includes('_premiseExitStrategy'), '基类无硬出口策略定义');
  });
  check('K11 FA markEntryPremiseFailed：写一次（待确认∧未确认才置位）；已确认 / 无前提 → false', () => {
    const fa = newFA();
    assert.strictEqual(fa.markEntryPremiseFailed(ADDR), false, '无前提');
    fa.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 });
    assert.strictEqual(fa.getEntryPremise(ADDR).failed, false);
    assert.strictEqual(fa.markEntryPremiseFailed(ADDR), true);
    assert.strictEqual(fa.getEntryPremise(ADDR).failed, true);
    assert.strictEqual(fa.markEntryPremiseFailed(ADDR), false, '写一次');
    const fa2 = newFA();
    fa2.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 });
    fa2.confirmEntryPremise(ADDR, T0 + 100);
    assert.strictEqual(fa2.markEntryPremiseFailed(ADDR), false, '已确认不可翻案为失效');
    assert.strictEqual(fa2.getEntryPremise(ADDR).failed, false);
  });
  check('K12 FA 评估标记：markEntryPremiseChecking 写一次（待确认 ∧ 未在评估才 true）；release 后可再 mark；已确认 / 无前提恒 false', () => {
    const fa = newFA();
    assert.strictEqual(fa.markEntryPremiseChecking(ADDR), false, '无前提');
    fa.setEntryPremise(ADDR, { confirmTypeId: 'mm', sinceMs: T0, timeoutMs: 3000 });
    assert.strictEqual(fa.getEntryPremise(ADDR).checking, false);
    assert.strictEqual(fa.markEntryPremiseChecking(ADDR), true);
    assert.strictEqual(fa.markEntryPremiseChecking(ADDR), false, '已在评估');
    assert.strictEqual(fa.getEntryPremise(ADDR).checking, true);
    fa.releaseEntryPremiseChecking(ADDR);
    assert.strictEqual(fa.getEntryPremise(ADDR).checking, false);
    fa.confirmEntryPremise(ADDR, T0);
    assert.strictEqual(fa.markEntryPremiseChecking(ADDR), false, '已确认');
    fa.releaseEntryPremiseChecking('0xunknown');
  });
}


// ───────────────────────── L ─────────────────────────
console.log('L. 前提离场撤回回合时复位入场锚（T319 续二 续三：再买回来的仓位重新成为「首买」）');
{
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator');
  const PACK = require('../scripts/deploy-trading-strategy.cjs').PACK_DEFINITION;
  const LEG = PACK.sellLegs.find((l) => l.id === 'bundlePumpExit');
  const EV = new ConditionEvaluator();
  const A2 = '0xreentry';   // 与外层 ADDR 不同票
  const mkF = () => {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {}, debug() {} });
    fa.registerToken(A2, { createdAtMs: T0, totalSupply: 1e9, symbol: 'R', creatorAddress: null });
    return fa;
  };
  let li = 0;
  const mk = (ts, bn, bnb, w, buy = true) => ({ token_address: A2, trade_type: buy ? 'buy' : 'sell', trader_address: w, sender_address: null, price_bnb: 1e-9, price_usd: 1, bnb_amount: bnb, token_amount: 1e6, block_number: bn, timestamp: ts, tx_hash: '0xl' + (++li), log_index: 0 });
  /** 一个簇：同块 n 个钱包各买 per BNB */
  const cluster = (fa, ts, bn, n, per = 0.1) => { for (let i = 0; i < n; i++) fa.processTick(mk(ts + i * 100, bn, per, `w${bn}_${i}`), {}); };
  /** 下一块的一笔散买 → 让上一块闭合（块号前进才判簇） */
  const flushAt = (fa, ts, bn) => fa.processTick(mk(ts, bn, 0.01, `wf${bn}`), {});
  const buyAt = (fa, t) => fa.setBuyState(A2, { buyPriceBnb: 1e-9, buyTime: t, buySignalAt: t });
  const sellTick = (fa, ts, bn) => fa.processTick(mk(ts, bn, 0.05, `ws${bn}`, false), {});
  const fire = (fa, t) => EV.evaluate(LEG.condition, fa.buildFactorMap(A2, t));

  /** 早买 → 簇1 → 前提离场（全清）→ [revert ? 复位入场锚 : 不复位] → 再买 → 簇2（在早买与再买之间？不是——在再买之前）→ 一笔卖出 tick */
  const run = (revert) => {
    const fa = mkF();
    fa.processTick(mk(T0 + 1000, 100, 0.05, 'w0'), {});
    buyAt(fa, T0 + 2000);                                        // 早买成交（首买锚 = 2000）
    cluster(fa, T0 + 4000, 200, 5); flushAt(fa, T0 + 5000, 201); // 簇1（入场后）
    fa.clearBuyState(A2);                                        // 前提未确认离场：全清
    if (revert) fa.revertEntryAnchors(A2);
    buyAt(fa, T0 + 6000);                                        // 普通做市腿再买（基线买点）
    cluster(fa, T0 + 7000, 202, 5); flushAt(fa, T0 + 8000, 203); // 簇2（再买之后）
    const before = { n: fa.buildFactorMap(A2, T0 + 8500).entryBundleBuyClusters, since: fa._states.get(A2)._bundleCountingSince };
    sellTick(fa, T0 + 9000, 204);                                // 最新一笔是卖出
    return { fa, before, m: fa.buildFactorMap(A2, T0 + 9500), fired: fire(fa, T0 + 9500) };
  };
  check('L1 ★事故现场反证（第二轮对拍金狗 190 `0xbdbc5a1b`：前提离场 → 再买 13 秒后被捆绑拉盘离场腿全清 +5%，基线拿到毕业 +264%）：不复位入场锚 = 再买仓位继承早买那一轮的簇 → 误触发', () => {
    const bad = run(false);
    assert.strictEqual(bad.before.since, T0 + 2000, '首买锚仍是早买时刻（全清不重置）');
    assert.strictEqual(bad.m.entryBundleBuyClusters, 2, '★簇1（早买那一轮）被算进再买仓位的「入场后」');
    assert.strictEqual(Number(bad.m.entryBundlePairGapSec), 3);
    assert.strictEqual(bad.fired, true, '★再买仓位上捆绑拉盘离场腿条件为真（误触发）');
    const good = run(true);
    assert.strictEqual(good.before.since, T0 + 6000, '再买重新成为首买（锚 = 再买时刻）');
    assert.strictEqual(good.m.entryBundleBuyClusters, 1, '只计再买之后的簇');
    assert.strictEqual(good.m.entryBundlePairGapSec, null);
    assert.strictEqual(good.fired, false, '不误触发');
  });
  check('L1b 复位不伤机制本身：复位 + 再买之后新出现两簇（间距 ≤30s）+ 最新一笔是卖出 → 捆绑拉盘离场腿照常触发', () => {
    const fa = mkF();
    fa.processTick(mk(T0 + 1000, 100, 0.05, 'w0'), {});
    buyAt(fa, T0 + 2000); cluster(fa, T0 + 4000, 200, 5); flushAt(fa, T0 + 5000, 201);
    fa.clearBuyState(A2); fa.revertEntryAnchors(A2); buyAt(fa, T0 + 6000);
    cluster(fa, T0 + 7000, 202, 5); flushAt(fa, T0 + 8000, 203);
    cluster(fa, T0 + 8500, 205, 5); flushAt(fa, T0 + 9500, 206);
    sellTick(fa, T0 + 10000, 207);
    const m = fa.buildFactorMap(A2, T0 + 10500);
    assert.strictEqual(m.entryBundleBuyClusters, 2); assert.strictEqual(Number(m.entryBundlePairGapSec), 1.5);
    assert.strictEqual(EV.evaluate(LEG.condition, m), true);
  });
  check('L2 复位范围恰为入场锚类七键（捆绑拉盘簇计数 / 首买锚 / 相邻间距 / 簇时刻表 / 买入臂 / 买入点位活跃度 / 弱庄标记）；其余状态键不动', () => {
    const fa = mkF();
    fa.processTick(mk(T0 + 1000, 100, 0.05, 'w0'), {});
    buyAt(fa, T0 + 2000); cluster(fa, T0 + 4000, 200, 5); flushAt(fa, T0 + 5000, 201); cluster(fa, T0 + 5100, 202, 5); flushAt(fa, T0 + 5200, 203);
    fa.markBoughtByPointType(A2, 'mm_early_confirm'); fa.markEntryActivity(A2, T0 + 2000); fa.markEntryWeakZhuang(A2, true); fa.markLastExitKind(A2, 'other', T0 + 5600);
    const s0 = fa._states.get(A2);
    const keep = { tradeCount: s0.tradeCount, lastTickAt: s0.lastTickAt, lastExitKind: s0._lastExitKind, prem: fa.getEntryPremise(A2), map0: fa.buildFactorMap(A2, T0 + 6000) };
    assert.strictEqual(s0._boughtByPointType, 'mm_early_confirm'); assert.strictEqual(s0._entryWeakZhuangShape, 1);
    assert.strictEqual(fa.revertEntryAnchors(A2), true);
    const s1 = fa._states.get(A2);
    assert.strictEqual(s1._bundleCountingSince, null); assert.strictEqual(s1._entryBundleBuyClusters, 0); assert.strictEqual(s1._entryBundlePairMinGapSec, null); assert.strictEqual(s1._bundleClusterTs, null);
    assert.strictEqual(s1._boughtByPointType, null); assert.strictEqual(s1._entryActTotalBnb30s, null); assert.strictEqual(s1._entryWeakZhuangShape, null);
    assert.strictEqual(s1.tradeCount, keep.tradeCount); assert.strictEqual(s1.lastTickAt, keep.lastTickAt); assert.strictEqual(s1._lastExitKind, 'other', '最近一次卖出腿 kind 不动');
    assert.deepStrictEqual(fa.getEntryPremise(A2), keep.prem);
    const m1 = fa.buildFactorMap(A2, T0 + 6000);
    const changed = Object.keys(keep.map0).filter((k) => keep.map0[k] !== m1[k]);
    assert.deepStrictEqual(changed.sort(), ['boughtByPointType', 'entryActTotalBnb30s', 'entryWeakZhuangShape', 'entryBundleBuyClusters', 'entryBundlePairGapSec'].sort(), '因子表只有入场锚类键变化');
    assert.strictEqual(fa.revertEntryAnchors('0xunknown'), false);
  });
  check('L3 ★引擎 _revertPremiseRound：撤回回合成功 → 入场锚复位恰一次；撤回失败（回合记录对不上）→ 不复位', () => {
    const run = (pairsOk) => {
      const fa = mkF(); const pool = new (require('../src/core/token-pool'))(mkLogger(), null, null, {});
      pool.addToken({ token: A2, chain: 'bsc', symbol: 'R' });
      fa.markBoughtByPointType(A2, 'mm_early_confirm'); fa.processTick(mk(T0 + 1000, 100, 0.05, 'w0'), {}); buyAt(fa, T0 + 2000);
      cluster(fa, T0 + 4000, 200, 5); flushAt(fa, T0 + 5000, 201);
      pool.addCompletedPair(A2, 'bsc', { buyTime: T0 + 2000, sellTime: pairsOk ? T0 + 5600 : T0 - 600000, returnRate: 3, pnl: 0 });
      const ctx = { _premiseEnabled: true, _experimentId: 'e', logger: mkLogger(), _tokenPool: pool, _factorAggregator: fa,
        _revertPremiseRound: AbstractTradingEngine.prototype._revertPremiseRound };
      const r = ctx._revertPremiseRound({ token: A2, chain: 'bsc', symbol: 'R' }, T0 + 5600);
      return { r, since: fa._states.get(A2)._bundleCountingSince, n: fa._states.get(A2)._entryBundleBuyClusters, bpt: fa._states.get(A2)._boughtByPointType };
    };
    assert.deepStrictEqual(run(true), { r: true, since: null, n: 0, bpt: null });
    assert.deepStrictEqual(run(false), { r: false, since: T0 + 2000, n: 1, bpt: 'mm_early_confirm' });
  });
  check('L4 复位后由再买重新写入「写一次」的买入臂锁存（再买信号的类型 / 买入点位活跃度 / 弱庄标记）', () => {
    const fa = mkF();
    fa.processTick(mk(T0 + 1000, 100, 0.05, 'w0'), {});
    fa.markBoughtByPointType(A2, 'mm_early_confirm'); fa.markBoughtByPointType(A2, 'market_maker_regular_pit');
    assert.strictEqual(fa._states.get(A2)._boughtByPointType, 'mm_early_confirm', '写一次：首买定终身');
    fa.revertEntryAnchors(A2);
    fa.markBoughtByPointType(A2, 'market_maker_regular_pit'); fa.markEntryActivity(A2, T0 + 6000); fa.markEntryWeakZhuang(A2, false);
    assert.strictEqual(fa._states.get(A2)._boughtByPointType, 'market_maker_regular_pit', '★再买仓位的买入臂 = 再买信号的类型');
    assert.strictEqual(typeof fa._states.get(A2)._entryActTotalBnb30s, 'number'); assert.strictEqual(fa._states.get(A2)._entryWeakZhuangShape, 0);
  });
}

Promise.all(pending).then(() => {
  console.log(`\n买入前提确认单测：${passed} 通过`);
  process.exitCode = 0;
});
