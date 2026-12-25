#!/usr/bin/env node
/**
 * T213b 好散户币通路包策略单测（零 DB 零网络）：
 *   A. filterArmsByClass 决策核：null=现行语义 bit 不变 / 'cheat'=效果类全撤+作弊类保留
 *      + act_ultra 死分支已随 PT175 删除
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

console.log('A. filterArmsByClass 决策核（老门清理后：只剩 famous/holder_trend_loss 常规臂与显式激活臂）');
{
  check('A1 null 语义：famousReason 优先于 arms[0]', () => {
    const r = filterArmsByClass({ arms: ['holder_trend_loss'], famousReason: 'fam_holding_thin' }, null);
    assert.deepStrictEqual(r, { arms: ['holder_trend_loss'], reason: 'fam_holding_thin' });
  });
  check('A2 null=arms[0] 兜底（无 famousReason）', () => {
    const r = filterArmsByClass({ arms: ['holder_trend_loss'], famousReason: null }, null);
    assert.strictEqual(r.reason, 'holder_trend_loss');
  });
  check('A3 cheat=常规臂全部滤掉（fam_holding_thin 等非作弊类 → 放行）', () => {
    const r = filterArmsByClass({ arms: ['holder_trend_loss', 'fam_holding_thin'], famousReason: 'fam_holding_thin' }, 'cheat');
    assert.deepStrictEqual(r.arms, []);
    assert.strictEqual(r.reason, null);
  });
  check('A4 cheat=叠加 add 内的显式激活臂仍保留（add 外滤）', () => {
    const r = filterArmsByClass({ arms: ['holder_trend_loss', 'wash_wallet_cluster'], famousReason: null }, 'cheat', [], null, ['wash_wallet_cluster']);
    assert.deepStrictEqual(r.arms, ['wash_wallet_cluster']);
    assert.strictEqual(r.reason, 'wash_wallet_cluster');
  });
  check('A5 allow 替换式：只留 allow 内臂码；差集可撤', () => {
    const r = filterArmsByClass({ arms: ['holder_trend_loss', 'wash_wallet_cluster'], famousReason: 'fam_holding_thin' }, null, null, ['wash_wallet_cluster']);
    assert.deepStrictEqual(r, { arms: ['wash_wallet_cluster'], reason: 'wash_wallet_cluster' });
    const r2 = filterArmsByClass({ arms: ['holder_trend_loss', 'wash_wallet_cluster'] }, null, ['wash_wallet_cluster'], ['wash_wallet_cluster']);
    assert.deepStrictEqual(r2, { arms: [], reason: null });
  });
  check('A6 作弊类全集 0 码（老作弊类臂随 2026-12-21 老门清理全删）', () => {
    assert.strictEqual(CHEAT_CLASS_ARM_CODES.size, 0);
  });
}

console.log('B. evaluateFactorPreBuy armClass 端到端（最小快照）');
{
  const snap = { cheatDerived: {}, buyDerived: {} };
  const base = evaluateFactorPreBuy(snap, {});
  check('B1 无策略=现行行为（空快照无旧臂命中 → 放行；无 armClass 字段）', () => {
    assert.strictEqual(base.pass, true);
    assert.strictEqual(base.armClass, undefined);
  });
  const cheat = evaluateFactorPreBuy(snap, { armClass: 'cheat' });
  check('B2 armClass=cheat 同快照放行 + 透传字段在场', () => {
    assert.strictEqual(cheat.armClass, 'cheat');
    assert.strictEqual(cheat.pass, true);
  });
}

console.log('A2b. filterArmsByClass exempt 臂差集（T217）');
{
  const parts = { arms: ['holder_trend_loss', 'fam_holding_thin'], famousReason: 'fam_holding_thin' };
  check('A2b1 exempt famous：famous 通道被撤、剩余常规臂照拦', () => {
    const r = filterArmsByClass(parts, null, ['fam_holding_thin']);
    assert.deepStrictEqual(r.arms, ['holder_trend_loss']);
    assert.strictEqual(r.reason, 'holder_trend_loss');
  });
  check('A2b2 exempt 空=与无参等价', () => {
    const a = filterArmsByClass(parts, 'cheat');
    const b = filterArmsByClass(parts, 'cheat', []);
    assert.deepStrictEqual(a, b);
  });
  check('A2b3 全臂语义同享差集（normal 也可携）', () => {
    const r = filterArmsByClass(parts, null, ['holder_trend_loss']);
    assert.deepStrictEqual(r.arms, ['fam_holding_thin']);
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
