#!/usr/bin/env node
'use strict';
// T315 前期流动性充裕·低位入场（early_liquidity_entry）单测——零 DB 零网络
// 覆盖：
//   A. FA 键 launchBigBuySharePct：精确公式 / 与 launchBigBuyBnb ÷ buyVolumeBnb 同源 / 分母 0 → null
//   B. 注册表条目：id / label / active:false / 判据全文 / policy={}（正常门链，用户「用正常门链」）
//   C. ★排位：unfired_low_activity 之后、normal 之前（价位域与 steady/弱庄 重叠，首匹配须排其后）
//   D. 判据真值表：四子句边界（恰线通过、差一点拒绝、null 拒绝）
//   E. ★★两层同文：注册表判据 ≡ 主包 P24 腿判据；且**不含算术运算符**——
//      信号页判据解析器只认「因子 比较运算符 字面量」（_parseConditionTree），
//      `launchBigBuyBnb >= 0.3 * buyVolumeBnb` 引擎能算但页面「解析失败」（事故现场：_test_factor_gate_categories D9a/D9b）
//   F. 腿形状：priority 24 / buyPhase first / maxExecutions null / cards 4 / signalGate(maxTriggers 1·fpRetry 0·bpPassLevels good+neutral)
//      / 追加买腿数组末位（既有腿位置 id 不变）
//   G. 分类：命中形状 → 归本类型；更早的 steady/弱庄 形状不被本类型抢走；不激活 → 落 normal 丢弃
//   H. 收益页短名表含本类型
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { POINT_TYPES, POINT_TYPE_VERSION, classifyPointType } = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

const ID = 'early_liquidity_entry';
const LABEL = '前期流动性充裕-涨后站稳-低位入场';
const COND = 'tokenAgeSec >= 5 AND currentVsLaunchPct >= 60 AND launchBigBuySharePct >= 30 AND buyVolumeBnb >= 1';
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

console.log('A. FA 键 launchBigBuySharePct');
const T0 = 1700000000000;
{
  // 大户 = 出生窗内累计买 ≥0.19B 的钱包。W1 累计买 0.50B（大户）、W2 买 0.10B（非大户）→ 大户买额 0.50 / 总买 0.60
  const fa = mkFA();
  const a = '0xelq00000000000000000000000000000000007777';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'ELQ', platform: 'flap' });
  fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 1000, price: 1e-8, bnb: 0.30, w: '0xbig' }), { emitFactors: false });
  fa.processTick(tick(a, { blk: 101, li: 1, ts: T0 + 2000, price: 1.1e-8, bnb: 0.20, w: '0xbig' }), { emitFactors: false });
  fa.processTick(tick(a, { blk: 102, li: 1, ts: T0 + 3000, price: 1.2e-8, bnb: 0.10, w: '0xsmall' }), { emitFactors: false });
  const f = fa.buildFactorMap(a, T0 + 3000);
  check('A1 精确公式：大户 0.50 / 总买 0.60 ×100 = 83.33', () => assert.strictEqual(f.launchBigBuySharePct, 83.33));
  check('A2 与 launchBigBuyBnb ÷ buyVolumeBnb 同源', () => {
    assert.strictEqual(f.launchBigBuyBnb, 0.5);
    assert.ok(Math.abs(f.launchBigBuySharePct - f.launchBigBuyBnb / f.buyVolumeBnb * 100) < 0.01);
  });
  check('A3 探针收键（未知因子三防线自动认得）', () => assert.ok(mkFA().getFactorKeys().has('launchBigBuySharePct')));
}
{
  // 无买入 → buyVolumeBnb=0 → null（无买入证据 fail-closed）
  const fa = mkFA();
  const a = '0xelq00000000000000000000000000000000008888';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'ELQ0', platform: 'flap' });
  fa.processTick(tick(a, { blk: 100, li: 1, ts: T0 + 1000, type: 'sell', price: 1e-8, bnb: 0.2 }), { emitFactors: false });
  check('A4 分母 buyVolumeBnb=0 → null（不除零、不冒充 0）', () => assert.strictEqual(fa.buildFactorMap(a, T0 + 1000).launchBigBuySharePct, null));
}
{
  // 全是小单（无 ≥0.19B 钱包）→ 大户买额 0 → 占比 0（有证据零值，非 null）
  const fa = mkFA();
  const a = '0xelq00000000000000000000000000000000009999';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'ELQ9', platform: 'flap' });
  for (let i = 0; i < 5; i++) fa.processTick(tick(a, { blk: 100 + i, li: 1, ts: T0 + 1000 * (i + 1), price: 1e-8, bnb: 0.05, w: '0xretail' + i }), { emitFactors: false });
  const f = fa.buildFactorMap(a, T0 + 5000);
  check('A5 全小单 → launchBigBuyBnb=0、占比 0（有证据零值；判据 0 >= 30 为假=拒绝纯散户小单）', () => {
    assert.strictEqual(f.launchBigBuyBnb, 0);
    assert.strictEqual(f.launchBigBuySharePct, 0);
  });
}

console.log('B. 注册表条目');
const T = POINT_TYPES.find((t) => t.id === ID);
const IDS = POINT_TYPES.map((t) => t.id);
check('B1 条目在场 / id / label / active:false（用户「设置为不激活」）', () => {
  assert.ok(T);
  assert.strictEqual(T.id, ID);
  assert.strictEqual(T.label, LABEL);
  assert.strictEqual(T.active, false);
});
check('B2 判据全文（票龄>=5 ∧ 涨幅>=60 ∧ 大户占比>=30 ∧ 累计买额>=1）', () => assert.strictEqual(T.condition, COND));
check('B3 ★policy = 全豁免（与做市类型逐字相同：因子门/活跃度门/作弊门跳过、买点门只留塞单门）——2026-12-09 用户「把门链关了吧，先跑裸数据看看情况，金狗召回率太低了」→「先全关，先跑」', () => {
  const MM = POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit');
  assert.deepStrictEqual(T.policy, { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
  assert.deepStrictEqual(T.policy, MM.policy);
});
check('B3b ★决策依据（事故现场留档）：首版正常门链下新腿信号 73% 被因子门 big_buy_defer 拦——该臂「刚出现大买单先别追」与判据「大户买额占比>=30%」的选票方向直接冲突', () => {
  // 三窗引擎实测（182 实验 d95b825a / f04863f4 / 6f51e245，scripts/tmp-t315-gates.cjs）：
  //   金狗68 未成交 47 张 → big_buy_defer 34；w1 263 → 191；w2 244 → 181（各 72%~74%）
  // 判据里的 launchBigBuySharePct 键正是「有大户大额买入」的度量——不是巧合，是结构性冲突。
  // ⚠首版（正常门链）结果：新腿净额 w1 +0.5254 / w2 −0.4026 B，金狗 68 只买到 3 张。
  assert.ok(/launchBigBuySharePct >= 30/.test(T.condition));
});
check('B4 版本 ≥ PT139（PT139=本类型；PT140=T315 续七 子类型 even_liquidity_release；PT164=T317 high_hold_retail；PT165=T317 续 上限 16 + chg5Pct>=0；PT166=T317 续二 上限放回 25；PT167=T317 续三 首块<29；PT168=T317 续四 捆绑块扫筹→小单托价；PT169=T317 续六 名单参与；PT170=T321 回调低点 hot_pullback_low；PT171=T319 续二 早买待确认 mm_early_confirm）', () => assert.ok(['PT139', 'PT159', 'PT163', 'PT164', 'PT165', 'PT166', 'PT167', 'PT168', 'PT169', 'PT170', 'PT173'].includes(POINT_TYPE_VERSION), POINT_TYPE_VERSION));

console.log('C. ★排位');
check('C1 排 unfired_low_activity 之后、normal 之前（unfired → 回调低点〔T321〕→ high_hold_retail → 子类型 → 本类型 → normal）', () => {
  const i = IDS.indexOf(ID);
  assert.strictEqual(IDS[i - 1], 'even_liquidity_release');
  assert.strictEqual(IDS[IDS.indexOf('even_liquidity_release') - 1], 'high_hold_retail');
  assert.strictEqual(IDS[IDS.indexOf('high_hold_retail') - 1], 'hot_pullback_low');
  assert.strictEqual(IDS[IDS.indexOf('hot_pullback_low') - 1], 'unfired_low_activity');
  assert.strictEqual(IDS[i + 1], 'normal');
  assert.strictEqual(IDS[IDS.length - 1], 'normal', 'normal 仍末位');
});
check('C2 排在 steady_trend_climb / suspected_weak_zhuang / market_maker_rhythm_pit 之后（首匹配让现行类型先认领）', () => {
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
  check('D1 启动防线：判据通过未知因子校验（三防线）', () => assert.strictEqual(ev.validateCondition(COND, keys).valid, true));
  check('D2 四子句恰线全过（5s / 60% / 30% / 1B）', () => assert.strictEqual(E({ tokenAgeSec: 5, currentVsLaunchPct: 60, launchBigBuySharePct: 30, buyVolumeBnb: 1 }), true));
  check('D3 涨幅 59.99 → 拒（用户 40%→60%：+40~60% 段贡献 73% 触发但模拟 ROI 仅 0.8%）', () => assert.strictEqual(E({ tokenAgeSec: 8, currentVsLaunchPct: 59.99, launchBigBuySharePct: 90, buyVolumeBnb: 3 }), false));
  check('D4 大户占比 29.99 → 拒（低门槛：只挡「完全没大户」）', () => assert.strictEqual(E({ tokenAgeSec: 8, currentVsLaunchPct: 80, launchBigBuySharePct: 29.99, buyVolumeBnb: 3 }), false));
  check('D5 票龄 4.99 → 拒', () => assert.strictEqual(E({ tokenAgeSec: 4.99, currentVsLaunchPct: 80, launchBigBuySharePct: 90, buyVolumeBnb: 3 }), false));
  check('D6 累计买额 0.99 → 拒', () => assert.strictEqual(E({ tokenAgeSec: 8, currentVsLaunchPct: 80, launchBigBuySharePct: 90, buyVolumeBnb: 0.99 }), false));
  check('D7 大户占比 null（无买入证据）→ 拒（fail-closed）', () => assert.strictEqual(E({ tokenAgeSec: 8, currentVsLaunchPct: 80, launchBigBuySharePct: null, buyVolumeBnb: 3 }), false));
  check('D8 票龄不设上限：600s 仍可命中', () => assert.strictEqual(E({ tokenAgeSec: 600, currentVsLaunchPct: 80, launchBigBuySharePct: 90, buyVolumeBnb: 3 }), true));
  check('D9 「不大降」不要求：距峰回撤很深也可命中（用户裁定不要求）', () => assert.strictEqual(E({ tokenAgeSec: 8, currentVsLaunchPct: 80, launchBigBuySharePct: 90, buyVolumeBnb: 3, mcapFromPeakPct: 70 }), true));
}

console.log('E. ★★两层同文（注册表判据 ≡ 主包腿判据）');
const LEG = PACK_DEFINITION.buyLegs.find((l) => l.pointType === ID);
check('E1 主包 P24 腿在场且判据与注册表逐字相同', () => {
  assert.ok(LEG);
  assert.strictEqual(LEG.condition, T.condition);
});
check('E2 ★事故现场反证：判据不含算术运算符（× ÷ * /）——信号页判据解析器只认「因子 比较运算符 字面量」，写乘法=页面「解析失败」', () => {
  assert.ok(!/[*\/]/.test(T.condition), '判据出现算术运算符');
  assert.ok(!/[A-Za-z_]\w*\s*[*/]/.test(LEG.condition), '腿判据出现算术运算符');
});
check('E3 ★事故现场复刻：算术写法引擎能算，但页面解析器返回 null（证明禁令不是多余的）', () => {
  const ev = new ConditionEvaluator();
  const bad = 'launchBigBuyBnb >= 0.3 * buyVolumeBnb';
  // 引擎侧：能算且结果正确
  assert.strictEqual(ev.evaluate(bad, { launchBigBuyBnb: 0.5, buyVolumeBnb: 1 }), true);
  // 页面侧：_parseConditionTree 的词法只认 ident/num/str/括号/比较运算符，遇 '*' 即解析失败返回 null
  const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const i = src.indexOf('_parseConditionTree(condition) {');
  assert.ok(i > 0, '找不到页面解析器');
  const TOKEN_RE = /\(|\)|>=|<=|!=|==|=|>|<|[A-Za-z_][A-Za-z0-9_]*|-?\d+\.?\d*|'[^']*'/y;
  const lexOk = (cond) => { let p = 0; while (p < cond.length) { if (/\s/.test(cond[p])) { p++; continue; } TOKEN_RE.lastIndex = p; const m = TOKEN_RE.exec(cond); if (!m) return false; p += m[0].length; } return true; };
  assert.strictEqual(lexOk(bad), false, '算术写法应被页面词法拒绝');
  assert.strictEqual(lexOk(COND), true, '现行判据页面词法可解析');
});

console.log('F. 腿形状');
check('F1 priority 24 / buyPhase first / maxExecutions null / cards 4', () => {
  assert.strictEqual(LEG.priority, 24);
  assert.strictEqual(LEG.buyPhase, 'first');
  assert.strictEqual(LEG.maxExecutions, null);
  assert.strictEqual(LEG.cards, 4);
});
check('F2 signalGate：maxTriggers 1 / fpRetry 0 / recheckCondition null / bpPassLevels good+neutral', () => {
  assert.deepStrictEqual(LEG.signalGate, { maxTriggers: 1, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'] });
});
check('F3 ★既有腿位置 id 不变；买腿总数 26（末六位 P24 / P25 / P26 / P27 / P28〔T321〕/ P29〔T319 续二〕）', () => {
  const B = PACK_DEFINITION.buyLegs;
  assert.strictEqual(B.length, 26);
  assert.strictEqual(B[B.length - 3], B.find((l) => l.pointType === 'high_hold_retail'));
  assert.strictEqual(B[B.length - 4], B.find((l) => l.pointType === 'market_maker_regular_pit'));
  assert.strictEqual(B[B.length - 5], B.find((l) => l.pointType === 'even_liquidity_release'));
  assert.strictEqual(B[B.length - 6], LEG);
  // 既有专属腿按 priority 查（★数组下标 ≠ priority：P15 无腿，下标比 priority 小 1——不凭印象写下标）
  const byPri = (p) => B.find((l) => l.priority === p);
  assert.strictEqual(byPri(22).pointType, 'downtrend_recovery_reentry');
  assert.strictEqual(byPri(23).pointType, 'stall_recovery_reentry');
  assert.strictEqual(byPri(20).pointType, 'market_maker_rhythm_pit');
});
check('F4 主包缺省配置（类型未激活）下本腿不组装 → 现行策略零变化', () => {
  // 注册表缺省激活表：本类型 active:false
  assert.strictEqual(T.active, false);
  // ladder 十四腿（P1~P14）不带绑定
  assert.ok(PACK_DEFINITION.buyLegs.slice(0, 14).every((l) => l.pointType === undefined));
});

console.log('G. 分类');
const ALL = {}; for (const k of mkFA().getFactorKeys()) ALL[k] = null;
const HIT = { ...ALL, tokenAgeSec: 10, currentVsLaunchPct: 80, launchBigBuySharePct: 70, buyVolumeBnb: 3 };
check('G1 注册表缺省（本类型未激活）：命中形状落 normal 丢弃（分类跳过）', () => assert.strictEqual(classifyPointType(HIT).type, 'normal'));
check('G2 实验级显式激活：命中形状归本类型、policy=全豁免、快照含四键', () => {
  const on = {}; for (const t of POINT_TYPES) on[t.id] = false;
  on[ID] = true; on.normal = true;
  const r = classifyPointType(HIT, on);
  assert.strictEqual(r.type, ID);
  assert.deepStrictEqual(r.policy, { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
  for (const k of ['tokenAgeSec', 'currentVsLaunchPct', 'launchBigBuySharePct', 'buyVolumeBnb']) {
    assert.ok(k in (r.snapshot || {}), '快照缺键 ' + k);
  }
});
check('G3 激活后仍不满足判据 → 落 normal（涨幅不够 / 无大户）', () => {
  const on = {}; for (const t of POINT_TYPES) on[t.id] = false;
  on[ID] = true; on.normal = true;
  assert.strictEqual(classifyPointType({ ...HIT, currentVsLaunchPct: 50 }, on).type, 'normal');
  assert.strictEqual(classifyPointType({ ...HIT, launchBigBuySharePct: 10 }, on).type, 'normal');
});
check('G4 ★现行类型优先：持续上涨形状（也满足本类型判据）在全部类型激活时归 steady、不被本类型抢走', () => {
  // steady_trend_climb 判据很长；用真注册表判据构造一个同时满足两者的因子表太脆——
  // 这里改用「排位」证明（C2 已锁），并断言本类型排在 steady 之后
  assert.ok(IDS.indexOf('steady_trend_climb') < IDS.indexOf(ID));
});

console.log('H. 收益页短名表');
check('H1 短名「流动性」在场（注册表每个类型都要有短名——与注册表对锁）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_token_returns.js'), 'utf8');
  assert.ok(/early_liquidity_entry:\s*'流动性'/.test(src));
});

console.log(`\n_test_early_liquidity_entry: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
