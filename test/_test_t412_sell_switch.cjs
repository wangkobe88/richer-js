#!/usr/bin/env node
/**
 * 单测：T412 卖侧停用开关（零 DB 零网络）
 *   A 引擎三硬出口 firstBlockExit / noBuyExit / slamNoCoverExit：sellHardExitsEnabled=false 一律 return null
 *     （缺省/未设=旧行为）
 *   B 前提失效卖腿停用：_premiseFailExitActive=false 时 _scanPremiseExit 不扫描不强评
 *   C 两引擎读取实验级 wsConfig.sellHardExitsEnabled（显式 false 才关）
 *   D 策略包解析按 EP.isPremiseFailLeg 判本包是否携带 premiseFailExit
 *
 * 用法：node test/_test_t412_sell_switch.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');

const ROOT = path.resolve(__dirname, '..');
const SRC = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

(async () => {
  console.log('A. 三硬出口实验级开关');
  {
    const hit = { atMs: 1, wallet: '0xw' };
    let cleared = 0;
    const faStub = {
      getFirstBlockBuyerExit: () => hit,
      clearFirstBlockBuyerExit: () => { cleared++; },
      getEntryPremise: () => null,
      getPostFillBuyStats: () => ({ anchorMs: 1000, cumBuyBnb: 0 }),
      getSlamNoCoverExit: () => hit,
    };
    const factorsFb = { boughtByPointType: 'market_maker_regular_pit', fallLegSec: 2, fallLegDepthPct: 10, chg3Pct: -1 };
    const factorsMb = { boughtByPointType: 'mm_early_confirm' };
    const mk = (enabled) => ({
      _sellHardExitsEnabled: enabled,
      _factorAggregator: faStub,
    });

    check('A1 firstBlockExit：显式 false 返回 null 且不消费锁存', () => {
      const ctx = mk(false);
      assert.strictEqual(AbstractTradingEngine.prototype._firstBlockExitHit.call(ctx, '0xt', factorsFb), null);
      assert.strictEqual(cleared, 0);
    });
    check('A2 firstBlockExit：缺省/true 保持旧行为命中', () => {
      const ctx = mk(true);
      assert.deepStrictEqual(AbstractTradingEngine.prototype._firstBlockExitHit.call(ctx, '0xt', factorsFb), hit);
      const legacy = { _factorAggregator: faStub };
      assert.deepStrictEqual(AbstractTradingEngine.prototype._firstBlockExitHit.call(legacy, '0xt', factorsFb), hit);
    });
    check('A3 noBuyExit：显式 false 返回 null；true 命中（窗口内低承接）', () => {
      const ctxOff = mk(false);
      assert.strictEqual(AbstractTradingEngine.prototype._noBuyExitHit.call(ctxOff, '0xt', factorsMb, 6000), null);
      const ctxOn = mk(true);
      const r = AbstractTradingEngine.prototype._noBuyExitHit.call(ctxOn, '0xt', factorsMb, 6000);
      assert.ok(r && r.elapsedMs === 5000 && r.cumBuyBnb === 0, JSON.stringify(r));
    });
    check('A4 slamNoCoverExit：显式 false 返回 null；true 命中', () => {
      const f = { boughtByPointType: 'mm_early_confirm', tokenAgeSec: 10 };
      assert.strictEqual(AbstractTradingEngine.prototype._slamNoCoverExitHit.call(mk(false), '0xt', f, 1), null);
      assert.deepStrictEqual(AbstractTradingEngine.prototype._slamNoCoverExitHit.call(mk(true), '0xt', f, 1), hit);
    });
    check('A5 基类构造缺省 _sellHardExitsEnabled=true（旧行为）', () => {
      const eng = new AbstractTradingEngine({ id: 't412', name: 't412', mode: 'virtual' });
      assert.strictEqual(eng._sellHardExitsEnabled, true);
      assert.strictEqual(eng._premiseFailExitActive, false);
    });
  }

  console.log('B. 前提失效卖腿停用后的时限扫描门');
  await checkAsync('B1 _premiseFailExitActive=false → _scanPremiseExit 直接返回（不触达持仓循环）', async () => {
    let calls = 0;
    const ctx = {
      _premiseEnabled: true,
      _premiseFailExitActive: false,
      _getAllHoldings: () => { calls++; return []; },
    };
    await AbstractTradingEngine.prototype._scanPremiseExit.call(ctx, 1000);
    assert.strictEqual(calls, 0);
  });
  await checkAsync('B2 _premiseFailExitActive=true → 照常扫持仓（旧行为）', async () => {
    let calls = 0;
    const ctx = {
      _premiseEnabled: true,
      _premiseFailExitActive: true,
      _getAllHoldings: () => { calls++; return []; },
    };
    await AbstractTradingEngine.prototype._scanPremiseExit.call(ctx, 1000);
    assert.strictEqual(calls, 1);
  });
  await checkAsync('B3 未带该字段（存量单测裸 ctx）→ 旧行为扫描', async () => {
    let calls = 0;
    const ctx = { _premiseEnabled: true, _getAllHoldings: () => { calls++; return []; } };
    await AbstractTradingEngine.prototype._scanPremiseExit.call(ctx, 1000);
    assert.strictEqual(calls, 1);
  });

  console.log('C. 两引擎实验级配置读取 + 源码锁');
  {
    const ABS = SRC('src/trading-engine/core/AbstractTradingEngine.js');
    const BT = SRC('src/trading-engine/implementations/BacktestEngine.js');
    const FM = SRC('src/trading-engine/implementations/FourMemeWssTradingEngine.js');
    check('C1 Abstract：三硬出口命中函数均先判 _sellHardExitsEnabled === false', () => {
      for (const anchor of ['_firstBlockExitHit(tokenAddress, factors) {', '_noBuyExitHit(tokenAddress, factors, nowMs) {', '_slamNoCoverExitHit(tokenAddress, factors, nowMs) {']) {
        const i = ABS.indexOf(anchor);
        assert.ok(i >= 0, anchor);
        const seg = ABS.slice(i, i + 260);
        assert.ok(seg.includes('if (this._sellHardExitsEnabled === false) return null;'), anchor + ' 缺开关守卫');
      }
    });
    check('C2 BacktestEngine / FourMemeWssTradingEngine 读 wsConfig.sellHardExitsEnabled !== false 并打印停用横幅', () => {
      assert.ok(BT.includes('this._sellHardExitsEnabled = wsConfig.sellHardExitsEnabled !== false;'));
      assert.ok(BT.includes('引擎卖侧硬出口已停用'));
      assert.ok(FM.includes('this._sellHardExitsEnabled = this._wsConfig.sellHardExitsEnabled !== false;'));
      assert.ok(FM.includes('引擎卖侧硬出口已停用'));
    });
    check('C3 _scanPremiseExit 有 _premiseFailExitActive === false 早退', () => {
      assert.ok(ABS.includes('if (this._premiseFailExitActive === false) return;'));
    });
    check('C4 _resolveStrategyPack 按 EP.isPremiseFailLeg 判 _premiseFailExitActive', () => {
      assert.ok(ABS.includes('this._premiseFailExitActive = (def.sellLegs || []).some((l) => EP.isPremiseFailLeg(l));'));
    });
  }

  console.log(`\nT412 卖侧开关单测：${passed} 通过，${failed} 失败`);
  process.exit(failed > 0 ? 1 : 0);
})();
