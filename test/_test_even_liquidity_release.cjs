#!/usr/bin/env node
'use strict';
// T315 续七 「流动性均匀释放」子类型（even_liquidity_release）单测——零 DB 零网络
// 覆盖：
//   A. FA 键 postPeakLiqPct（峰后流动性比 %）：纯函数真值表 / 真 FA 端到端 / ★两阶段喂食恰计一次 /
//      首 10 分钟后冻结 / 负秒不计 / 探针收键
//   B. 注册表条目：id / label / active:false / 判据全文 / policy = 原臂全豁免四键 + factorCheckArmActivate ['recent_buy_surge']
//      （T315 续十三 买点前短窗买入额过猛臂，PT141）/ 版本
//   C. ★排位：unfired_low_activity → 本类型 → early_liquidity_entry → normal（本类型判据是原臂的超集，
//      首匹配须排在它前面，排后面永远轮不到）
//   D. 判据真值表：六子句边界 / null 拒（fail-closed）
//   E. ★★两层同文：注册表判据 ≡ 主包 P25 腿判据；不含算术运算符；页面词法可解析
//   F. 腿形状：priority 25 / buyPhase first / maxExecutions null / cards 4 / signalGate / 追加买腿数组末位
//      / ★preFilter 票龄区间与原臂相同（红线 14：并集不变）
//   G. 分类：未激活落 normal / 两臂都激活时命中形状先归本类型 / ★子集性暴力对拍（归本类型 ⟹ 必满足原臂判据）/
//      快照含判据六键 / 真 FA 端到端
//   H. 收益页短名表含本类型
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { POINT_TYPES, POINT_TYPE_VERSION, classifyPointType } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

const ID = 'even_liquidity_release';
const BASE_ID = 'early_liquidity_entry';
const LABEL = '前期流动性充裕-流动性均匀释放-低位入场';
const COND = 'tokenAgeSec >= 5 AND currentVsLaunchPct >= 60 AND launchBigBuySharePct >= 30 '
  + 'AND buyVolumeBnb >= 1 AND marketCap >= 10 AND postPeakLiqPct >= 25';
const KEYS6 = ['tokenAgeSec', 'currentVsLaunchPct', 'launchBigBuySharePct', 'buyVolumeBnb', 'marketCap', 'postPeakLiqPct'];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
const tick = (addr, { type = 'buy', blk, li = 1, ts, price, bnb = 0.2, w = '0xw1' } = {}) => ({
  token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0, block_number: blk, log_index: li,
  timestamp: ts, tx_hash: `0x${blk}_${li}_${w}`, platform: 'flap',
});
const T0 = 1700000000000;
const P = FA.postPeakLiqPctOf;

console.log('A. FA 键 postPeakLiqPct（峰后流动性比 %）');
check('A1 纯函数：空 / null / 峰值在末秒 → null（峰值秒之后没有有成交的秒 = 流动性正集中在此刻）', () => {
  assert.strictEqual(P(null), null); assert.strictEqual(P([]), null); assert.strictEqual(P(undefined), null);
  assert.strictEqual(P([1, 2, 3]), null);
  assert.strictEqual(P([0, 0, 1.5]), null);
});
check('A2 纯函数·公式：峰值秒之后有成交各秒成交额的中位数 ÷ 峰值 ×100（空秒不进中位数）', () => {
  assert.strictEqual(P([1.0, 0.4, 0.2]), 30);            // after=[0.4,0.2] → 0.3 / 1.0
  assert.strictEqual(P([1.0, 0, 0, 0.5]), 50);           // 空秒不算：after=[0.5]
  assert.strictEqual(P([1.0, 0.4, 0, 0.2]), 30);
  assert.strictEqual(P([1.0, 0.1, 0.3, 0.2, 0.9]), 25);  // 偶数个取中间平均：(0.2+0.3)/2
});
check('A3 纯函数·峰值并列取首个；可越过 100 的假象不存在（比值恒 ≤100）', () => {
  assert.strictEqual(P([1, 3, 3, 0.3]), 55);             // 首个 3 为峰（下标 1）：after=[3,0.3] → 中位 (0.3+3)/2=1.65 → 1.65 ÷ 3
  assert.ok(Math.abs(P([1, 3, 3, 0.3]) - (0.3 + 3) / 2 / 3 * 100) < 1e-9);
  for (const v of [[1], [1, 1], [5, 5, 5], [0.1, 0.1, 0.1, 0.1]]) assert.ok(P(v) <= 100, JSON.stringify(v));
});
check('A4 ★案源形状（2026-12-09 用户点的六张票，逐秒买+卖成交额转写）', () => {
  // 春绿蛙 / 秦始皇 = 正例；SEPE = 要滤掉的（内层比值取自 182 ticks 原料，T315 续五）
  const chun = P([1.525 + 0, 1.237, 1.174, 1.002 + 1.415, 0, 0, 1.182]);   // 峰=第 3 秒（含 1.415 卖）
  const qin = P([1.28, 1.98, 3.341 + 2.892, 1.604 + 0.019, 2.53 + 0.259, 0.178 + 0.906]);
  const sepe = P([4.188, 0.822 + 0.697, 0.463 + 0.021, 0.16 + 0.16, 0, 0.247 + 1.077]);
  assert.strictEqual(chun, 48.9);   // 1.182 / 2.417
  assert.strictEqual(qin, 26.04);
  assert.strictEqual(sepe, parseFloat((((0.484 + 1.324) / 2) / 4.188 * 100).toFixed(2)));   // (0.484+1.324)/2 / 4.188
  assert.ok(chun >= 25 && qin >= 25 && sepe < 25, '正例过线、SEPE 被滤');
});
check('A5 探针收键（未知因子三防线自动认得）', () => assert.ok(mkFA().getFactorKeys().has('postPeakLiqPct')));
{
  // 真 FA 端到端：第 0 秒两笔买 0.5+0.5；第 1 秒一笔买 0.4；第 2 秒一笔卖 0.2 → 逐秒 [1.0, 0.4, 0.2] → 30
  const fa = mkFA();
  const a = '0xelr00000000000000000000000000000000007777';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'ELR', platform: 'flap' });
  fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, price: 1e-8, bnb: 0.5, w: '0xa' }), { emitFactors: false });
  fa.processTick(tick(a, { blk: 100, li: 2, ts: T0 + 600, price: 1e-8, bnb: 0.5, w: '0xb' }), { emitFactors: false });
  check('A6 只有峰值秒（第 0 秒）→ null；判据 null >= 25 为假 = fail-closed 不买', () => {
    const f = fa.buildFactorMap(a, T0 + 700);
    assert.strictEqual(f.postPeakLiqPct, null);
    assert.strictEqual(new ConditionEvaluator().evaluate(COND, { ...f, marketCap: 12 }), false);
  });
  fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 1100, price: 1.1e-8, bnb: 0.4, w: '0xc' }), { emitFactors: false });
  fa.processTick(tick(a, { blk: 102, li: 1, ts: T0 + 2100, price: 1.2e-8, bnb: 0.2, w: '0xd', type: 'sell' }), { emitFactors: false });
  check('A7 第 1、2 秒各一笔 → 逐秒 [1.0,0.4,0.2] → 30（买+卖都计；同一秒多笔累加）', () => assert.strictEqual(fa.buildFactorMap(a, T0 + 2200).postPeakLiqPct, 30));
  check('A9 比首笔更早的 tick 后到（负秒）不计：逐秒表不出现负下标、因子不变', () => {
    fa.processTick(tick(a, { blk: 90, li: 1, ts: T0 - 1000, price: 1e-8, bnb: 5, w: '0xf' }), { emitFactors: false });
    const arr = fa._states.get(a)._secVol;
    assert.strictEqual(arr['-2'], undefined);
    assert.strictEqual(arr.length, 3);
    assert.strictEqual(fa.buildFactorMap(a, T0 + 2300).postPeakLiqPct, 30);
  });
  check('A8 ★首 10 分钟后冻结：距首笔第 602 秒再来 5B 不计入（买点因子，之后不再累计——不受之后的巨量影响）', () => {
    // 首笔在 T0+100：T0+602500 = 距首笔 602.4 秒 → 秒格 602 > 600
    fa.processTick(tick(a, { blk: 900, li: 1, ts: T0 + 602500, price: 1e-8, bnb: 5, w: '0xe' }), { emitFactors: false });
    assert.strictEqual(fa.buildFactorMap(a, T0 + 602600).postPeakLiqPct, 30);
  });
  check('A8b 窗口内（距首笔第 599 秒）的巨量照常计入并成为新峰值 → 峰后无成交 → null', () => {
    fa.processTick(tick(a, { blk: 901, li: 1, ts: T0 + 599500, price: 1e-8, bnb: 5, w: '0xg' }), { emitFactors: false });
    assert.strictEqual(fa.buildFactorMap(a, T0 + 599600).postPeakLiqPct, null);
  });
}
{
  // ★两阶段喂食：价格段先到（deferWallet）、钱包段后回填——逐秒成交额写点在价格段 → 恰计一次
  const rows = [
    { blk: 100, li: 1, ts: T0 + 100, bnb: 0.5, type: 'buy', w: '0xa' },
    { blk: 100, li: 2, ts: T0 + 600, bnb: 0.5, type: 'buy', w: '0xb' },
    { blk: 101, li: 1, ts: T0 + 1100, bnb: 0.4, type: 'buy', w: '0xc' },
    { blk: 102, li: 1, ts: T0 + 2100, bnb: 0.2, type: 'sell', w: '0xd' },
    { blk: 103, li: 1, ts: T0 + 3100, bnb: 0.1, type: 'buy', w: '0xe' },
  ];
  const direct = mkFA(); const deferred = mkFA();
  const A1 = '0xelr00000000000000000000000000000000008888', A2 = '0xelr00000000000000000000000000000000009999';
  direct.registerToken(A1, { createdAtMs: T0, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
  deferred.registerToken(A2, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
  for (const r of rows) {
    direct.processTick(tick(A1, { ...r, price: 1e-8 }), { emitFactors: false });
    deferred.processTick(tick(A2, { ...r, price: 1e-8 }), { deferWallet: true, emitFactors: false });
  }
  const mid = deferred.buildFactorMap(A2, T0 + 4000).postPeakLiqPct;
  for (const r of [...rows].reverse()) deferred.applyWalletTick(tick(A2, { ...r, price: 1e-8, w: r.w + 'real' }), { emitFactors: false });
  check('A10 ★两阶段喂食：价格段全到、钱包段未回填 → 已出值 20（after=[0.4,0.2,0.1] 中位 0.2 ÷ 1.0）', () => assert.strictEqual(mid, 20));
  check('A11 ★钱包段乱序回填后仍 20（写点只在价格段，回填不重复计）≡ 直推路径', () => {
    assert.strictEqual(deferred.buildFactorMap(A2, T0 + 4000).postPeakLiqPct, 20);
    assert.strictEqual(direct.buildFactorMap(A1, T0 + 4000).postPeakLiqPct, 20);
  });
}

console.log('B. 注册表条目');
const T = POINT_TYPES.find((t) => t.id === ID);
const BASE = POINT_TYPES.find((t) => t.id === BASE_ID);
const IDS = POINT_TYPES.map((t) => t.id);
check('B1 条目在场 / id / label / active:false', () => {
  assert.ok(T); assert.strictEqual(T.id, ID); assert.strictEqual(T.label, LABEL); assert.strictEqual(T.active, false);
});
check('B2 判据全文 = 原臂四子句 + marketCap>=10 + postPeakLiqPct>=25', () => assert.strictEqual(T.condition, COND));
check('B3 ★基线版不带三条亏损标记（用户「先不加测试一个基线，然后把它们命中的票向我展示几轮，我 review 没问题后再加上或者调整」）', () => {
  for (const k of ['bundleBlockDensityPct', 'actTotalBnb30s']) assert.ok(!T.condition.includes(k), '基线版不应含 ' + k);
  const ev = new ConditionEvaluator();
  // 三条标记命中的帧仍能命中本类型（标记未进判据）
  assert.strictEqual(ev.evaluate(T.condition, { tokenAgeSec: 8, currentVsLaunchPct: 80, launchBigBuySharePct: 70, buyVolumeBnb: 6, marketCap: 14, postPeakLiqPct: 30, bundleBlockDensityPct: 80, actTotalBnb30s: 6 }), true);
});
// PT141 起（T315 续十三）：原臂的全豁免四键原样 + 显式激活臂 recent_buy_surge（买点前最近 20 笔成交里的买入额 ≥2.8 B 当帧拒）；
// 判据不动（触发是触发、过滤是过滤）。臂本体见 test/_test_recent_buy_surge_arm.cjs。
const FULL_EXEMPT = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' };
check('B4 policy = 原臂全豁免四键（recent_buy_surge 臂已于简化清理删除，policy 无 factorCheckArmActivate）', () => {
  assert.deepStrictEqual(BASE.policy, FULL_EXEMPT);
  assert.deepStrictEqual(T.policy, FULL_EXEMPT);
});
check('B5 版本 PT171（PT169=T317 续六；PT170=T321 回调低点；PT171=T319 续二 早买待确认）', () => assert.strictEqual(POINT_TYPE_VERSION, 'PT173'));

console.log('C. ★排位');
check('C1 unfired_low_activity → hot_pullback_low（T321）→ high_hold_retail → 本类型 → early_liquidity_entry → normal', () => {
  const i = IDS.indexOf(ID);
  assert.strictEqual(IDS[i - 1], 'high_hold_retail');
  assert.strictEqual(IDS[i - 2], 'hot_pullback_low');
  assert.strictEqual(IDS[i - 3], 'unfired_low_activity');
  assert.strictEqual(IDS[i + 1], BASE_ID);
  assert.strictEqual(IDS[IDS.indexOf(BASE_ID) + 1], 'normal');
  assert.strictEqual(IDS[IDS.length - 1], 'normal');
});
check('C2 排在 steady / 弱庄 / 聪明钱 / 做市之后（首匹配让现行类型先认领）', () => {
  const i = IDS.indexOf(ID);
  for (const id of ['steady_trend_climb', 'suspected_weak_zhuang', 'smart_money_trend_climb', 'market_maker_rhythm_pit']) {
    assert.ok(IDS.indexOf(id) < i, `${id} 须排在本类型之前`);
  }
});

console.log('D. 判据真值表');
{
  const ev = new ConditionEvaluator();
  const keys = mkFA().getFactorKeys();
  const E = (f) => ev.evaluate(COND, f);
  const OK = { tokenAgeSec: 8, currentVsLaunchPct: 80, launchBigBuySharePct: 70, buyVolumeBnb: 3, marketCap: 12, postPeakLiqPct: 30 };
  check('D1 启动防线：判据通过未知因子校验（三防线）', () => assert.strictEqual(ev.validateCondition(COND, keys).valid, true));
  check('D2 六子句恰线全过（5s / 60% / 30% / 1B / 10 B / 25）', () => {
    assert.strictEqual(E({ tokenAgeSec: 5, currentVsLaunchPct: 60, launchBigBuySharePct: 30, buyVolumeBnb: 1, marketCap: 10, postPeakLiqPct: 25 }), true);
  });
  check('D3 入场市值 9.99 → 拒；市值 null（不可得）→ 拒（fail-closed）', () => {
    assert.strictEqual(E({ ...OK, marketCap: 9.99 }), false);
    assert.strictEqual(E({ ...OK, marketCap: null }), false);
    assert.strictEqual(E({ ...OK, marketCap: 9.0, currentVsLaunchPct: 300 }), false, '涨得再多、市值不到 10 也不买');
  });
  check('D4 峰后流动性比 24.99 → 拒；null → 拒（流动性正集中在此刻）', () => {
    assert.strictEqual(E({ ...OK, postPeakLiqPct: 24.99 }), false);
    assert.strictEqual(E({ ...OK, postPeakLiqPct: null }), false);
    assert.strictEqual(E({ ...OK, postPeakLiqPct: 0 }), false);
  });
  check('D5 原臂四子句原样生效：涨幅 59.99 / 大户占比 29.99 / 票龄 4.99 / 买额 0.99 各拒', () => {
    assert.strictEqual(E({ ...OK, currentVsLaunchPct: 59.99 }), false);
    assert.strictEqual(E({ ...OK, launchBigBuySharePct: 29.99 }), false);
    assert.strictEqual(E({ ...OK, tokenAgeSec: 4.99 }), false);
    assert.strictEqual(E({ ...OK, buyVolumeBnb: 0.99 }), false);
  });
}

console.log('E. ★★两层同文（注册表判据 ≡ 主包腿判据）');
const LEG = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
check('E1 主包 P25 腿在场且判据与注册表逐字相同', () => {
  assert.ok(LEG);
  assert.strictEqual(LEG.condition, T.condition);
});
check('E2 ★事故现场反证：判据不含算术运算符（峰后流动性比做成独立键——信号页判据解析器只认「因子 比较运算符 字面量」）', () => {
  assert.ok(!/[*\/]/.test(T.condition));
  assert.ok(!/[A-Za-z_]\w*\s*[*/]/.test(LEG.condition));
});
check('E3 页面词法可解析现行判据；算术写法被拒（复刻 _parseConditionTree 的词法）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(src.indexOf('_parseConditionTree(condition) {') > 0, '找不到页面解析器');
  const TOKEN_RE = /\(|\)|>=|<=|!=|==|=|>|<|[A-Za-z_][A-Za-z0-9_]*|-?\d+\.?\d*|'[^']*'/y;
  const lexOk = (cond) => { let p = 0; while (p < cond.length) { if (/\s/.test(cond[p])) { p++; continue; } TOKEN_RE.lastIndex = p; const m = TOKEN_RE.exec(cond); if (!m) return false; p += m[0].length; } return true; };
  assert.strictEqual(lexOk(COND), true);
  assert.strictEqual(lexOk('postPeakLiqPct >= 25 AND medianAfterPeak / peak >= 0.25'), false);
});

console.log('F. 腿形状');
check('F1 priority 25 / buyPhase first / maxExecutions null / cards 4', () => {
  assert.strictEqual(LEG.priority, 25);
  assert.strictEqual(LEG.buyPhase, 'first');
  assert.strictEqual(LEG.maxExecutions, null);
  assert.strictEqual(LEG.cards, 4);
});
check('F2 signalGate：maxTriggers 1 / fpRetry 0 / recheckCondition null / bpPassLevels good+neutral', () => {
  assert.deepStrictEqual(LEG.signalGate, { maxTriggers: 1, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] });
});
check('F3 ★既有腿位置 id 不变；买腿总数 26（末五位 P25 / P26 / P27 / P28〔T321〕/ P29〔T319 续二〕）', () => {
  const B = PACK_DEFINITION.buyLegs;
  assert.strictEqual(B.length, 26);
  assert.strictEqual(B[B.length - 3], B.find((l) => l.pointType === 'high_hold_retail'));
  assert.strictEqual(B[B.length - 4], B.find((l) => l.pointType === 'market_maker_regular_pit'));
  assert.strictEqual(B[B.length - 5], LEG);
  const byPri = (p) => B.find((l) => l.priority === p);
  assert.strictEqual(byPri(24).pointType, BASE_ID);
  assert.strictEqual(byPri(23).pointType, 'stall_recovery_reentry');
  assert.strictEqual(byPri(22).pointType, 'downtrend_recovery_reentry');
  assert.strictEqual(byPri(20).pointType, 'market_maker_rhythm_pit');
  assert.ok(B.slice(0, 14).every((l) => l.pointType === undefined), 'ladder 十四腿不带绑定');
});
check('F4 ★preFilter 票龄区间（红线 14）：本腿与原臂同为下界 5 秒、无上界——并集不变', () => {
  const P24 = PACK_DEFINITION.buyLegs.find((l) => l.pointType === BASE_ID);
  const lower = (c) => { const m = c.match(/tokenAgeSec\s*>=\s*([\d.]+)/); return m ? Number(m[1]) : null; };
  assert.strictEqual(lower(LEG.condition), lower(P24.condition));
  assert.strictEqual(lower(LEG.condition), 5);
  assert.ok(!/tokenAgeSec\s*</.test(LEG.condition) && !/tokenAgeSec\s*</.test(P24.condition), '两腿都不设票龄上限');
});

console.log('G. 分类');
const ALL = {}; for (const k of mkFA().getFactorKeys()) ALL[k] = null;
const HIT = { ...ALL, tokenAgeSec: 10, currentVsLaunchPct: 80, launchBigBuySharePct: 70, buyVolumeBnb: 3, marketCap: 12, postPeakLiqPct: 30 };
const on = (list) => { const o = {}; for (const t of POINT_TYPES) o[t.id] = false; for (const id of list) o[id] = true; o.normal = true; return o; };
check('G1 注册表缺省（未激活）：命中形状落 normal 丢弃', () => assert.strictEqual(classifyPointType(HIT).type, 'normal'));
check('G2 只激活本臂：命中形状归本类型、policy=全豁免四键、快照含判据六键', () => {
  const r = classifyPointType(HIT, on([ID]));
  assert.strictEqual(r.type, ID);
  assert.deepStrictEqual(r.policy, FULL_EXEMPT);
  for (const k of KEYS6) assert.ok(k in (r.snapshot || {}), '快照缺键 ' + k);
});
check('G3 ★两臂都激活：命中形状先归本类型（排位在前），不被原臂抢走；只激活原臂 → 同一形状归原臂', () => {
  assert.strictEqual(classifyPointType(HIT, on([ID, BASE_ID])).type, ID);
  assert.strictEqual(classifyPointType(HIT, on([BASE_ID])).type, BASE_ID);
});
check('G4 激活后不满足新子句 → 落 normal（市值 9 / 峰后比 null）——即便原臂四子句都满足', () => {
  const o = on([ID]);
  assert.strictEqual(classifyPointType({ ...HIT, marketCap: 9 }, o).type, 'normal');
  assert.strictEqual(classifyPointType({ ...HIT, postPeakLiqPct: null }, o).type, 'normal');
});
check('G5 ★子集性暴力对拍：随机 2 万帧，「归本类型」⟹「必满足原臂判据」；两臂都激活时归本类型的帧原臂判据恒真', () => {
  const ev = new ConditionEvaluator();
  let seed = 20261209;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let nEven = 0, nBaseOnly = 0;
  for (let i = 0; i < 20000; i++) {
    const f = { ...ALL,
      tokenAgeSec: rnd() < 0.1 ? null : +(rnd() * 30 - 2).toFixed(2),
      currentVsLaunchPct: rnd() < 0.05 ? null : +(rnd() * 300).toFixed(2),
      launchBigBuySharePct: rnd() < 0.05 ? null : +(rnd() * 100).toFixed(2),
      buyVolumeBnb: rnd() < 0.05 ? null : +(rnd() * 8).toFixed(3),
      marketCap: rnd() < 0.05 ? null : +(rnd() * 24).toFixed(3),
      postPeakLiqPct: rnd() < 0.15 ? null : +(rnd() * 120).toFixed(2) };
    const evenTrue = ev.evaluate(COND, f) === true;
    const baseTrue = ev.evaluate(BASE.condition, f) === true;
    if (evenTrue) { nEven++; assert.ok(baseTrue, '归本类型却不满足原臂判据：' + JSON.stringify(f)); }
    const r = classifyPointType(f, on([ID, BASE_ID]));
    if (evenTrue) assert.strictEqual(r.type, ID, JSON.stringify(f));
    else if (baseTrue) { nBaseOnly++; assert.strictEqual(r.type, BASE_ID, JSON.stringify(f)); }
    else assert.strictEqual(r.type, 'normal', JSON.stringify(f));
  }
  assert.ok(nEven > 500 && nBaseOnly > 500, `样本不足 even=${nEven} baseOnly=${nBaseOnly}`);
});
check('G6 真 FA 端到端：逐秒喂出峰后流动性比后，真因子表过判据（探针 → 分类）', () => {
  const fa = mkFA();
  const a = '0xelr0000000000000000000000000000000000aaaa';
  fa.registerToken(a, { createdAtMs: T0 - 10000, totalSupply: 1e9, symbol: 'Z', platform: 'flap' });   // 票龄 12.4s（首笔 tick 仍在 T0+100）
  // 第 0 秒 1.0B 买入（拉到 +80%），第 1 秒 0.4B，第 2 秒买 0.2 + 卖 0.2 → 逐秒 [1.0, 0.4, 0.4] → 40；市值 = 价 × 1e9
  fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 100, price: 2.5e-8, bnb: 0.5, w: '0xa' }), { emitFactors: false });
  fa.processTick(tick(a, { blk: 100, li: 2, ts: T0 + 600, price: 2.5e-8, bnb: 0.5, w: '0xb' }), { emitFactors: false });
  fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 1100, price: 2.7e-8, bnb: 0.4, w: '0xc' }), { emitFactors: false });
  fa.processTick(tick(a, { blk: 102, li: 1, ts: T0 + 2100, price: 2.8e-8, bnb: 0.2, w: '0xd' }), { emitFactors: false });
  fa.processTick(tick(a, { blk: 102, li: 2, ts: T0 + 2300, price: 2.8e-8, bnb: 0.2, w: '0xe', type: 'sell' }), { emitFactors: false });
  const f = fa.buildFactorMap(a, T0 + 2400);
  assert.strictEqual(f.postPeakLiqPct, 40);
  assert.strictEqual(f.marketCap, 28);                     // 2.8e-8 × 1e9
  assert.strictEqual(new ConditionEvaluator().evaluate(COND, f), true, JSON.stringify({ age: f.tokenAgeSec, vs: f.currentVsLaunchPct, sh: f.launchBigBuySharePct, vol: f.buyVolumeBnb }));
  assert.strictEqual(classifyPointType(f, on([ID, BASE_ID])).type, ID);
  assert.strictEqual(classifyPointType(f).type, 'normal', '缺省未激活 → 丢弃');
});

console.log('H. 收益页短名表');
check('H1 短名「均匀释放」在场（注册表每个类型都要有短名——与注册表对锁）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
  assert.ok(/even_liquidity_release:\s*'均匀释放'/.test(src));
});

console.log(`\n_test_even_liquidity_release: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
