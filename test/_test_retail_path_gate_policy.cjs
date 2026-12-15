#!/usr/bin/env node
/**
 * T213b 好散户币通路包策略单测（零 DB 零网络）：
 *   A. filterArmsByClass 决策核：null=现行语义 bit 不变 / 'cheat'=效果类全撤+作弊类保留
 *      + act_ultra 死分支已随 PT174 删除
 *   B. evaluateFactorPreBuy armClass 透传（最小快照端到端：quality 臂不拒）
 *   C. validatePack gatePolicy 白名单（合法过 / 未知键拒 / 非法值拒）
 */
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const {
  filterArmsByClass, CHEAT_CLASS_ARM_CODES, evaluateFactorPreBuy,
} = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));

let passed = 0;
function check(name, fn) { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exit(1); } }

console.log('A. filterArmsByClass 决策核');
{
  check('A1 null=现行优先级语义（act_low 优先）', () => {
    const r = filterArmsByClass({ arms: ['cd400_dump_no_absorption'], pvpReason: null, actLevel: 'low', tailReason: null, famousReason: null }, null);
    assert.deepStrictEqual(r, { arms: ['cd400_dump_no_absorption'], reason: 'act_low' });
  });
  check('A2 null=arms[0] 兜底', () => {
    const r = filterArmsByClass({ arms: ['holder_scatter'], pvpReason: null, actLevel: null, tailReason: null, famousReason: null }, null);
    assert.strictEqual(r.reason, 'holder_scatter');
  });
  check('A3 cheat=效果类臂被滤（tail_no_buyer/act_low/pvp/famous 全撤 → pass）', () => {
    const r = filterArmsByClass({ arms: ['tail_no_buyer_pressure', 'holder_scatter'], pvpReason: 'pvp_no_big_participation', actLevel: 'low', tailReason: null, famousReason: 'fam_harvested_dump' }, 'cheat');
    assert.deepStrictEqual(r.arms, []);
    assert.strictEqual(r.reason, null);
  });
  check('A4 cheat=作弊臂保留（cd400 拒因）', () => {
    const r = filterArmsByClass({ arms: ['tail_no_buyer_pressure', 'cd400_dump_no_absorption'], pvpReason: null, actLevel: 'low', tailReason: null, famousReason: null }, 'cheat');
    assert.deepStrictEqual(r.arms, ['cd400_dump_no_absorption']);
    assert.strictEqual(r.reason, 'cd400_dump_no_absorption');
  });
  check('A5 act_ultra 死分支已删（CHEAT_CLASS 不含 act_ultra；cheat 类只留真实作弊臂）', () => {
    assert.strictEqual(CHEAT_CLASS_ARM_CODES.has('act_ultra'), false);
    const r = filterArmsByClass({ arms: ['launch_squad_dominance'], pvpReason: null, actLevel: 'ultra', tailReason: null, famousReason: null }, 'cheat');
    assert.strictEqual(r.reason, 'launch_squad_dominance');
  });
  check('A6 作弊类全集 7 码（防误改；FP85 精简后删 cd403/cd412/cd414/slow_pump_unload；PT174 起删 act_ultra 死分支）', () => {
    assert.strictEqual(CHEAT_CLASS_ARM_CODES.size, 7);
    for (const c of ['launch_squad_dominance', 'even_split_crew', 'oversell_residual', 'arb_bot_holdings',
      'cd400_dump_no_absorption', 'dump_pair_low_absorption',
      'cd405_burst_bundled_wave']) assert.ok(CHEAT_CLASS_ARM_CODES.has(c), c);
  });
}

console.log('B. evaluateFactorPreBuy armClass 端到端（最小快照）');
{
  const snap = { cheatDerived: {}, buyDerived: {} };
  const base = evaluateFactorPreBuy(snap, {});
  check('B1 无策略=现行行为（空快照 act_low 拒；无 armClass 字段）', () => {
    assert.strictEqual(base.pass, false);
    assert.strictEqual(base.armClass, undefined);
  });
  const cheat = evaluateFactorPreBuy(snap, { armClass: 'cheat' });
  check('B2 armClass=cheat 同快照放行（act_low 属效果类被滤）+ 透传字段在场', () => {
    assert.strictEqual(cheat.armClass, 'cheat');
    assert.strictEqual(cheat.pass, true);
  });
}

console.log('A2b. filterArmsByClass exempt 臂差集（T217）');
{
  const parts = { arms: ['cd400_dump_no_absorption', 'dump_pair_low_absorption', 'act_low'], pvpReason: null, actLevel: 'low', tailReason: null, famousReason: null };
  check('A2b1 cheat+exempt dump_pair：双块臂被差集剔除其余照拦', () => {
    const r = filterArmsByClass(parts, 'cheat', ['dump_pair_low_absorption']);
    assert.deepStrictEqual(r.arms, ['cd400_dump_no_absorption']);
    assert.strictEqual(r.reason, 'cd400_dump_no_absorption');
  });
  check('A2b2 exempt 空=与无参逐字等价', () => {
    const a = filterArmsByClass(parts, 'cheat');
    const b = filterArmsByClass(parts, 'cheat', []);
    assert.deepStrictEqual(a, b);
  });
  check('A2b3 全臂语义同享差集（normal 也可携）', () => {
    const r = filterArmsByClass(parts, null, ['dump_pair_low_absorption']);
    assert.deepStrictEqual(r.arms, ['cd400_dump_no_absorption', 'act_low']);
  });
}

console.log('C. validatePack gatePolicy 退役（T216 迁 modules.pointType）');
{
  const mk = (gp) => ({
    buyLegs: [{ action: 'buy', condition: 'tokenAgeSec >= 15', cards: 1 }],
    // T263：卖腿必须显式配置去抖（本测不涉去抖→立即卖）
    sellLegs: [{ action: 'sell', condition: 'profitPercent > 100', cards: 'all', bypassDebounce: true }],
    ...(gp ? { gatePolicy: gp } : {}),
  });
  check('C1 无 gatePolicy=合法（现状包不受影响）', () => assert.strictEqual(validatePack(mk(null)).valid, true));
  check('C2 携带 gatePolicy=拒（退役引导迁移 pointType 模块）', () => {
    const r = validatePack(mk({ factorCheckArms: 'cheatOnly', actFront: 'pass', buyPoint: 'stuffingOnly' }));
    assert.strictEqual(r.valid, false);
    assert.ok(r.errors.some((e) => String(e).includes('已退役')));
  });
  check('C3 空对象 gatePolicy 同拒', () => assert.strictEqual(validatePack(mk({})).valid, false));
}
console.log(`\n全部通过 ${passed}/${passed}`);
