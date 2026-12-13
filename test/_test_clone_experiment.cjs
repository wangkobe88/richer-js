#!/usr/bin/env node
/**
 * clone-experiment.cjs 纯函数单测（T202 策略库二期 2026-11-20 重写）——零 DB 零网络
 *
 * 锁定面：
 *   A. bt→live 转换链：剥 backtest/virtual 段 / settleDelayMs 两处显式 delete /
 *      钱包+live 段注入 / Tier2 live ops 标准段逐键在位（**不含门链 enabled——T202
 *      归策略包 modules，LIVE_STD 不再有五 enabled 键与 stallClose/burstCooldown**）
 *   B. 深合并保基底键（浅合并陷阱反证）：cheatCheck.gate 自定义键保留 /
 *      factorParams 单键 merge 保基底其余键
 *   C. 等值零噪音：基底已带标准值 → changes 不含该键
 *   D. live→live（同模式）：不转换段不要求钱包，Tier2 仍确保
 *   E. fail-fast：bt→live 无钱包 throw
 *   F. --mode virtual：剥回测段+加 virtual 段、无 Tier2
 *   G. 不转换（modeArg=null 回测克隆）：零改动
 *   H. stripPackOwnedKeys：ws 段四 enabled 键+顶层 stallClose/burstCooldown 剥离
 *      留痕；ops 键（gate/memSource/settleDelayMs）保留
 *   I. applyPackReference：旧形状无 --pack throw / --pack 转换剥旧腿+libraryRefs /
 *      新形状缺省沿用 strategyId / strategyResolved 恒剥（陈旧审计）/
 *      stats·eventRecording·permanentBlockCondition 恒保留
 *   L. T242 applyPointTypes：--point-types 只激活列出的类型（全注册表布尔表）/ default 剥段 /
 *      fail-fast（未知 id / 漏 normal / 空串）/ 源码锁
 *
 * 用法：node test/_test_clone_experiment.cjs
 */
'use strict';
const path = require('path');
const { LIVE_STD_WS, LIVE_STD_TOP, ensureLiveStandardSections, convertMode, stripPackOwnedKeys, applyPackReference } = require('../scripts/clone-experiment.cjs');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail !== undefined ? ` | ${JSON.stringify(detail)}` : ''}`); }
}
function throwsWith(name, fn, needle) {
  try { fn(); fail++; console.log(`  ✗ ${name}（未 throw）`); }
  catch (e) {
    if (String(e.message).includes(needle)) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name}（消息不含「${needle}」: ${e.message}）`); }
  }
}

const PACK_ID = '00000000-0000-0000-0000-0000000000aa';

function btBaseConfig() {
  return {
    platform: 'fourmeme',
    strategyId: PACK_ID,
    strategiesConfig: { stats: { enabled: true }, eventRecording: { enabled: false }, permanentBlockCondition: 'x > 1' },
    backtest: { startTime: '2026-11-01T00:00:00Z', endTime: '2026-11-02T00:00:00Z', signalGateReal: true, sourceExperimentId: 'abc' },
    fourmemeWs: {
      cheatCheck: { settleDelayMs: 0, gate: { awaitMs: 60000, alwaysRecheck: true, activityExemptLevels: ['high'], customGateKey: 1 } },
      buyPointCheck: { settleDelayMs: 0, gate: { awaitMs: 60000 }, factorCheck: { participantProfile: { enabled: true } } },
      factorParams: { netBuyWinTrades: 20, quietThresholdMs: 45000 },
    },
  };
}

console.log('A. bt→live 转换链');
{
  const cfg = btBaseConfig();
  const { cfg: out, mode, changes } = convertMode(cfg, 'backtest', 'live', {
    wallet: { executorId: 'exec-1', address: '0x1234567890abcdef1234567890abcdef12345678' },
    liveParams: { reserveNative: 0.01, slippageTolerance: 20, maxGasPrice: 10, maxPositionTokens: 0 },
  });
  ok('mode=live', mode === 'live');
  ok('剥 backtest 段（含 signalGateReal/窗口）', out.backtest === undefined);
  ok('wallet 注入（executor 形状）', out.wallet.executorId === 'exec-1' && out.wallet.address.startsWith('0x12345678'));
  ok('live 执行段落位 fourmemeWs.live', out.fourmemeWs.live.slippageTolerance === 20);
  ok('settleDelayMs 两处被剥（回测直通值→live 回落 4000 waitIdle 帽）',
    !('settleDelayMs' in out.fourmemeWs.cheatCheck) && !('settleDelayMs' in out.fourmemeWs.buyPointCheck));
  ok('剥段留痕', changes.some(c => c.includes('剥 backtest 段')) && changes.some(c => c.includes('settleDelayMs')));
  // Tier2 ops 全套逐键（T202：无门链 enabled / 无 stallClose / 无 burstCooldown）
  ok('buySignalMaxPerToken=15（防阶梯截断）', out.fourmemeWs.buySignalMaxPerToken === 15);
  ok('T263：不再注入引擎级 sellDebounceMinTicks（卖腿去抖归策略包卖腿 sellDebounce/bypassDebounce）',
    out.fourmemeWs.sellDebounceMinTicks === undefined && !('sellDebounceMinTicks' in LIVE_STD_WS));
  ok('cheatCheck.gate.awaitMs=60000 + alwaysRecheck=true + activityExemptLevels=[high]',
    out.fourmemeWs.cheatCheck.gate.awaitMs === 60000 && out.fourmemeWs.cheatCheck.gate.alwaysRecheck === true &&
    JSON.stringify(out.fourmemeWs.cheatCheck.gate.activityExemptLevels) === '["high"]');
  ok('T202：LIVE_STD 不含 cheatCheck.enabled / actFrontGate（归策略包）',
    !('enabled' in out.fourmemeWs.cheatCheck) && !('actFrontGate' in out.fourmemeWs.cheatCheck) &&
    !('enabled' in out.fourmemeWs.buyPointCheck) && !('enabled' in out.fourmemeWs.buyPointCheck.factorCheck));
  ok('buyPointCheck.gate.awaitMs=60000', out.fourmemeWs.buyPointCheck.gate.awaitMs === 60000);
  ok('factorSellFilter.enabled=true（T157/T183/T186 卖保护）', out.fourmemeWs.factorSellFilter.enabled === true);
  ok('accountHealthCheck.enabled=true', out.fourmemeWs.accountHealthCheck.enabled === true);
  ok('observationSignals 全键', out.fourmemeWs.observationSignals.enabled === true && out.fourmemeWs.observationSignals.marketCapThreshold === 27);
  ok('positionManagement.perCardBNB=0.05（张数在包腿上）', out.positionManagement.perCardBNB === 0.05);
  ok('T202：live 标准段不写顶层 stallClose/burstCooldown（归策略包）',
    out.stallClose === undefined && out.burstCooldown === undefined);
  ok('signalGatePerTickEval=false（对齐回测 T154 debounce 形态）', out.fourmemeWs.signalGatePerTickEval === false);
}

console.log('B. 深合并保基底键（浅合并陷阱反证）');
{
  const cfg = btBaseConfig();
  const { cfg: out } = convertMode(cfg, 'backtest', 'live', {
    wallet: { executorId: 'e', address: '0x1111111111111111111111111111111111111111' },
    liveParams: {},
  });
  ok('cheatCheck.gate 自定义键保留', out.fourmemeWs.cheatCheck.gate.customGateKey === 1);
  ok('factorParams 单键 merge：netBuyWinTrades 20→12 且 quietThresholdMs 保留',
    out.fourmemeWs.factorParams.netBuyWinTrades === 12 && out.fourmemeWs.factorParams.quietThresholdMs === 45000);
  ok('memSource.enabled=false 注入且不顶掉基底其它子段', out.fourmemeWs.cheatCheck.memSource.enabled === false);
  ok('buyPointCheck.factorCheck 非键子段保留（participantProfile 观察键）',
    out.fourmemeWs.buyPointCheck.factorCheck.participantProfile.enabled === true);
}

console.log('C. 等值零噪音');
{
  const cfg = {
    platform: 'fourmeme',
    fourmemeWs: JSON.parse(JSON.stringify(LIVE_STD_WS)),
    positionManagement: { perCardBNB: 0.05 },
  };
  const changes = [];
  ensureLiveStandardSections(cfg, 'fourmemeWs', changes);
  ok('基底已带全套标准值 → 零改动零噪音', changes.length === 0, changes);
}

console.log('D. live→live（同模式）');
{
  const cfg = { platform: 'fourmeme', strategyId: PACK_ID, fourmemeWs: {}, wallet: { address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', privateKey: 'cipher' } };
  const { mode, changes } = convertMode(cfg, 'live', 'live', {});
  ok('mode=live 保持', mode === 'live');
  ok('不要求钱包重注入（整包复制已带）', changes.every(c => !c.includes('wallet 注入')));
  ok('Tier2 仍确保（live 产物自足）', cfg.fourmemeWs.buySignalMaxPerToken === 15);
}

console.log('E. fail-fast');
{
  throwsWith('bt→live 无钱包 throw（--executor/--reuse-wallet 必择一）',
    () => convertMode(btBaseConfig(), 'backtest', 'live', {}), '缺钱包');
  throwsWith('bt→live 钱包缺 address throw',
    () => convertMode(btBaseConfig(), 'backtest', 'live', { wallet: { executorId: 'x' } }), '缺钱包');
}

console.log('F. --mode virtual');
{
  const cfg = btBaseConfig();
  const { cfg: out, mode } = convertMode(cfg, 'backtest', 'virtual', {});
  ok('mode=virtual', mode === 'virtual');
  ok('剥 backtest 段', out.backtest === undefined);
  ok('virtual 段注入（冒烟用）', out.virtual.initialBalance === 100 && out.virtual.tradeAmount === 0.1);
  ok('无 Tier2（virtual 产物不带 live 标准段）', out.fourmemeWs.buySignalMaxPerToken === undefined);
}

console.log('G. 不转换（modeArg=null 回测克隆）');
{
  const cfg = btBaseConfig();
  const { mode, changes } = convertMode(cfg, 'backtest', null, {});
  ok('mode=继承基底', mode === 'backtest');
  ok('零改动', changes.length === 0, changes);
  ok('backtest 段原样保留', cfg.backtest.signalGateReal === true);
}

console.log('H. both 基底只注入 fourmemeWs（引擎 _wsConfigSectionName 只读单段）');
{
  const cfg = btBaseConfig(); cfg.platform = 'both'; cfg.flapWs = { reconnect: {} };
  const { cfg: out } = convertMode(cfg, 'backtest', 'live', {
    wallet: { executorId: 'e', address: '0x2222222222222222222222222222222222222222' }, liveParams: {},
  });
  ok('标准段落 fourmemeWs', out.fourmemeWs.buySignalMaxPerToken === 15);
  ok('flapWs 不带 ops 键（仅 collector 侧 per-platform 覆盖用途）', out.flapWs.buySignalMaxPerToken === undefined && out.flapWs.cheatCheck === undefined);
}

console.log('I. stripPackOwnedKeys（T202 归包键剥离）');
{
  const cfg = btBaseConfig();
  // 模拟旧形状基底的归包键残留
  cfg.fourmemeWs.cheatCheck.enabled = true;
  cfg.fourmemeWs.cheatCheck.actFrontGate = { enabled: true };
  cfg.fourmemeWs.buyPointCheck.enabled = true;
  cfg.fourmemeWs.buyPointCheck.factorCheck.enabled = true;
  cfg.stallClose = { stallMs: 50000, minTickBnb: 0.01 };
  cfg.burstCooldown = {};
  const changes = [];
  stripPackOwnedKeys(cfg, changes);
  ok('四 enabled 键剥净', !('enabled' in cfg.fourmemeWs.cheatCheck)
    && !('actFrontGate' in cfg.fourmemeWs.cheatCheck)
    && !('enabled' in cfg.fourmemeWs.buyPointCheck)
    && !('enabled' in cfg.fourmemeWs.buyPointCheck.factorCheck));
  ok('顶层 stallClose/burstCooldown 剥净', cfg.stallClose === undefined && cfg.burstCooldown === undefined);
  ok('ops 键保留（gate/memSource/settleDelayMs/participantProfile）',
    cfg.fourmemeWs.cheatCheck.gate.awaitMs === 60000 && cfg.fourmemeWs.buyPointCheck.factorCheck.participantProfile.enabled === true);
  ok('六处剥离留痕', changes.filter(c => c.includes('归策略包')).length === 6, changes);
  // 幂等：重复剥离零噪音
  const changes2 = [];
  stripPackOwnedKeys(cfg, changes2);
  ok('幂等（已净 config 零改动）', changes2.length === 0, changes2);
}

console.log('J. applyPackReference（策略包引用转换）');
{
  // J1 旧形状无 --pack → throw
  throwsWith('旧形状无 --pack throw（T202 腿不迁移）', () => {
    const cfg = { strategiesConfig: { buyStrategies: [{ condition: 'a > 1' }], sellStrategies: [{ condition: 'b > 1' }] } };
    applyPackReference(cfg, null, []);
  }, '--pack');
  // J2 旧形状 + --pack → 转换
  {
    const cfg = {
      strategiesConfig: {
        buyStrategies: [{ condition: 'a > 1' }, { condition: 'a > 2' }],
        sellStrategies: [{ condition: 'b > 1' }],
        libraryRefs: [{ libId: 'x', name: 'old', version: 3 }],
        stats: { enabled: true }, eventRecording: { enabled: false }, permanentBlockCondition: 'x > 1',
      },
    };
    const changes = [];
    const ref = applyPackReference(cfg, PACK_ID, changes);
    ok('strategyId 落位', cfg.strategyId === PACK_ID && ref.strategyId === PACK_ID && ref.isLegacy === true);
    ok('旧腿+libraryRefs 剥净（stats/eventRecording/permanentBlockCondition 保留）',
      cfg.strategiesConfig.buyStrategies === undefined && cfg.strategiesConfig.sellStrategies === undefined
      && cfg.strategiesConfig.libraryRefs === undefined && cfg.strategiesConfig.stats.enabled === true
      && cfg.strategiesConfig.eventRecording.enabled === false && cfg.strategiesConfig.permanentBlockCondition === 'x > 1');
    ok('转换留痕', changes.some(c => c.includes('旧腿形状转换')) && changes.some(c => c.includes('剥旧内嵌腿 3 条')));
  }
  // J3 新形状缺省沿用 + strategyResolved 剥离
  {
    const cfg = { strategyId: PACK_ID, strategyResolved: { id: PACK_ID, version: 7 } };
    const changes = [];
    const ref = applyPackReference(cfg, null, changes);
    ok('缺省沿用 strategyId', cfg.strategyId === PACK_ID && ref.isLegacy === false);
    ok('strategyResolved 陈旧审计剥除', cfg.strategyResolved === undefined);
  }
  // J4 新形状换包
  {
    const cfg = { strategyId: '00000000-0000-0000-0000-0000000000bb' };
    const changes = [];
    applyPackReference(cfg, PACK_ID, changes);
    ok('换包落位+留痕', cfg.strategyId === PACK_ID && changes.some(c => c.includes('换包')));
  }
}

// K. 回测三通道断言（2026-11-20 Case 集合通道；断言在 main 流程 DB 路径——源码锁）
{
  console.log('K. trading_mode 断言三通道口径（源码锁）');
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '../scripts/clone-experiment.cjs'), 'utf8');
  ok('K1 三通道任一在场即过（source/case/window）',
    /hasSource = !!cfg\.backtest\.sourceExperimentId/.test(src)
    && /hasCase = !!cfg\.backtest\.caseCollectionId/.test(src)
    && /hasWindow = !!cfg\.backtest\.startTime && !!cfg\.backtest\.endTime/.test(src)
    && /三通道均缺席/.test(src));
  ok('K2 caseCollectionId 通道校验集合存在（防克隆出拒启产物）',
    /case_collections/.test(src) && /无对应集合（可能已删）/.test(src));
  ok('K3 case 来源留痕', /Case 集合来源: /.test(src));
  // 旧版只认 startTime/endTime 曾误拒 sourceExperimentId-only 克隆——确认旧文案已退役
  ok('K4 旧双通道文案退役', !/回测基底缺 startTime\/endTime（缺一 fail-fast 拒启）/.test(src));
}

// L. T242 applyPointTypes（2026-11-26 用户指令「将 pointType 的开关激活改为实验层面可配置项」；
//    clone --point-types <default|id,…>）
{
  console.log('L. T242 applyPointTypes：--point-types 只激活列出的类型');
  const { applyPointTypes } = require('../scripts/clone-experiment.cjs');
  const { POINT_TYPES } = require('../src/market-analysis/point-type-router');
  const IDS = POINT_TYPES.map((t) => t.id);
  {
    const cfg = {}; const changes = [];
    const a = applyPointTypes(cfg, 'normal', changes);
    ok('L1 只激活 normal → 全注册表布尔表（仅 normal true，其余显式 false）',
      Object.keys(a).join(',') === IDS.join(',') && IDS.every((id) => a[id] === (id === 'normal')));
    ok('L2 落 config.pointTypes.active + 留痕', cfg.pointTypes.active === a && changes.length === 1 && changes[0].includes('config.pointTypes.active='));
  }
  {
    const cfg = {}; const changes = [];
    const a = applyPointTypes(cfg, ' normal , steady_trend_climb,steady_trend_climb ', changes);
    ok('L3 多类型+空白+重复 id → normal/steady_trend_climb 激活，其余显式 false（含注册表 active:true 者）',
      a.normal === true && a.steady_trend_climb === true && a.famous_holder_cold_pit === false
      && a.market_maker_rhythm_pit === false && a.even_liquidity_release === false);
  }
  {
    const cfg = { pointTypes: { active: { normal: true } } }; const changes = [];
    const a = applyPointTypes(cfg, 'default', changes);
    ok('L4 default → 剥段回落注册表缺省+留痕', a === null && !('pointTypes' in cfg) && changes.length === 1);
    const cfg2 = {}; const ch2 = [];
    ok('L5 default 而基底无段 → 零改动', applyPointTypes(cfg2, 'default', ch2) === null && ch2.length === 0 && !('pointTypes' in cfg2));
  }
  throwsWith('L6 未知类型 throw（信息列可用 id）', () => applyPointTypes({}, 'normal,nope', []), '未知类型 nope');
  throwsWith('L7 漏 normal throw', () => applyPointTypes({}, 'steady_trend_climb', []), '必须包含 normal');
  throwsWith('L8 空串 throw', () => applyPointTypes({}, ' , ', []), '须为 default');
  {
    const cfg = { strategyId: 'x', backtest: { startTime: 'a', endTime: 'b' } };
    const before = JSON.stringify(cfg);
    applyPointTypes(cfg, 'normal', []);
    ok('L9 只动 pointTypes 段（其余 config 原样）', JSON.stringify({ ...cfg, pointTypes: undefined }) === before);
  }
  {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '../scripts/clone-experiment.cjs'), 'utf8');
    ok('L10 源码锁：--point-types 接线 + 引用包未启用 pointType 时克隆阶段 fail-fast',
      /applyPointTypes\(cfg, pointTypesArg, changes\)/.test(src)
      && /未启用 modules\.pointType——点位类型激活覆盖无消费点/.test(src)
      && /点位类型激活（实验级覆盖/.test(src));
  }
}

// M. SPT1 applySellPointTypes（2026-11-29 用户裁定「卖出也制定一个 point Type」；
//    clone --sell-point-types <default|id,…>——T242 applyPointTypes 的卖出侧对应物）
{
  console.log('M. SPT1 applySellPointTypes：--sell-point-types 只激活列出的卖出类型');
  const { applySellPointTypes } = require('../scripts/clone-experiment.cjs');
  const { SELL_POINT_TYPES } = require('../src/market-analysis/sell-point-type-router');
  const IDS = SELL_POINT_TYPES.map((t) => t.id);
  {
    const cfg = {}; const changes = [];
    const a = applySellPointTypes(cfg, 'normal', changes);
    ok('M1 只激活 normal → 全注册表布尔表（仅 normal true，其余显式 false）',
      Object.keys(a).join(',') === IDS.join(',') && IDS.every((id) => a[id] === (id === 'normal')));
    ok('M2 落 config.sellPointTypes.active + 留痕', cfg.sellPointTypes.active === a && changes.length === 1 && changes[0].includes('config.sellPointTypes.active='));
  }
  {
    const cfg = {}; const changes = [];
    const a = applySellPointTypes(cfg, ' normal , ultra_cap,ultra_cap ', changes);
    ok('M3 多类型+空白+重复 id → normal/ultra_cap 激活，其余显式 false',
      a.normal === true && a.ultra_cap === true && a.high_cap === false && a.mid_cap === false && a.low_cap === false);
  }
  {
    const cfg = { sellPointTypes: { active: { normal: true } } }; const changes = [];
    ok('M4 default → 剥段回落注册表缺省+留痕', applySellPointTypes(cfg, 'default', changes) === null && !('sellPointTypes' in cfg) && changes.length === 1);
    const cfg2 = {}; const ch2 = [];
    ok('M5 default 而基底无段 → 零改动', applySellPointTypes(cfg2, 'default', ch2) === null && ch2.length === 0 && !('sellPointTypes' in cfg2));
  }
  throwsWith('M6 未知卖出类型 throw（信息列可用 id）', () => applySellPointTypes({}, 'normal,nope', []), '未知卖出类型 nope');
  throwsWith('M7 漏 normal throw', () => applySellPointTypes({}, 'mid_cap', []), '必须包含 normal');
  throwsWith('M7b SPT1 旧类型 id throw（不留静默失效的旧覆盖段）', () => applySellPointTypes({}, 'big_profit,normal', []), '未知卖出类型 big_profit');
  throwsWith('M8 空串 throw', () => applySellPointTypes({}, ' , ', []), '须为 default');
  {
    // 产物过引擎同口径校验（克隆阶段拦脏段；有效表=注册表每类型恰一键）
    const { resolveSellPointTypeOverride, effectiveSellPointTypeActive } = require('../src/market-analysis/sell-point-type-router');
    const cfg = {}; applySellPointTypes(cfg, 'mid_cap,normal', []);
    const eff = effectiveSellPointTypeActive(resolveSellPointTypeOverride(cfg.sellPointTypes));
    ok('M9 产物过引擎覆盖校验（有效表=注册表每类型恰一键）',
      IDS.every((id) => typeof eff[id] === 'boolean') && eff.mid_cap === true && eff.normal === true && eff.ultra_cap === false);
  }
  {
    const cfg = { strategyId: 'x', pointTypes: { active: {} }, backtest: { startTime: 'a', endTime: 'b' } };
    const before = JSON.stringify(cfg);
    applySellPointTypes(cfg, 'normal', []);
    ok('M10 只动 sellPointTypes 段（买入 pointTypes 段与其余 config 原样）', JSON.stringify({ ...cfg, sellPointTypes: undefined }) === before);
  }
  {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '../scripts/clone-experiment.cjs'), 'utf8');
    ok('M11 源码锁：--sell-point-types 接线 + 覆盖段引擎同口径校验 + 可观测性输出',
      /applySellPointTypes\(cfg, sellPointTypesArg, changes\)/.test(src)
      && /resolveSellPointTypeOverride\(cfg\.sellPointTypes\)/.test(src)
      && /卖出点位类型激活（实验级覆盖/.test(src));
  }
}

// N. SPT 实验级类型 policy 覆盖（T265 续二 2026-11-30；clone --sell-policy '<json>'——对拍只差实验 config；
//    强度线 / 低活跃度断流过滤门参数 / 各门启停在实验层逐类型覆盖，与 --sell-point-types〔激活〕互不影响）
{
  console.log('N. T265 续二 applySellPointTypePolicy：--sell-policy 实验级卖出点位类型 policy 覆盖');
  const { applySellPointTypePolicy, applySellPointTypes } = require('../scripts/clone-experiment.cjs');
  const { resolveSellPointTypeOverride, resolveSellPointTypePolicyOverride, classifySellPointType } = require('../src/market-analysis/sell-point-type-router');
  {
    const cfg = {}; const changes = [];
    const p = applySellPointTypePolicy(cfg, '{"*":{"stallQuietHold":"skip"},"mid_cap":{"strongDowntrend":{"minLegSec":20,"minDepthPct":18,"blockIfUptrend":true}}}', changes);
    ok('N1 落 config.sellPointTypes.policy（只写 policy 键，无 active）+ 留痕',
      p['*'].stallQuietHold === 'skip' && p.mid_cap.strongDowntrend.minLegSec === 20 && p.mid_cap.strongDowntrend.blockIfUptrend === true
      && cfg.sellPointTypes.policy === p && !('active' in cfg.sellPointTypes) && changes.length === 1 && changes[0].startsWith('config.sellPointTypes.policy='));
    ok('N2 产物过引擎同口径校验：激活表无覆盖（resolveSellPointTypeOverride=null）、policy 归一',
      resolveSellPointTypeOverride(cfg.sellPointTypes) === null
      && resolveSellPointTypePolicyOverride(cfg.sellPointTypes.policy).mid_cap.strongDowntrend.minLegSec === 20);
    const cls = classifySellPointType({ marketCap: 10 }, { policyById: resolveSellPointTypePolicyOverride(cfg.sellPointTypes.policy) });
    const clsLow = classifySellPointType({ marketCap: 7 }, { policyById: resolveSellPointTypePolicyOverride(cfg.sellPointTypes.policy) });
    ok('N3 分类产物带有效 policy（门层各判据读它）：类型专属覆盖 + * 通配',
      cls.type === 'mid_cap' && cls.policy.strongDowntrend.blockIfUptrend === true && cls.policy.smartHold === 'skip'
      && clsLow.type === 'low_cap' && clsLow.policy.stallQuietHold === 'skip');
  }
  throwsWith('N4 JSON 非法 throw（点名）', () => applySellPointTypePolicy({}, '{bad', []), 'JSON');
  throwsWith('N5 空对象 throw', () => applySellPointTypePolicy({}, '{}', []), '为空');
  throwsWith('N6 未知类型 throw', () => applySellPointTypePolicy({}, '{"big_profit":{"famousHold":"skip"}}', []), '未知类型或通配');
  throwsWith('N7 维度非法 throw', () => applySellPointTypePolicy({}, '{"*":{"stallQuietHold":{"mode":"x"}}}', []), 'mode 非法值');
  throwsWith('N8 数组 JSON throw', () => applySellPointTypePolicy({}, '[1]', []), '须为对象');
  throwsWith('N9 标量 JSON throw', () => applySellPointTypePolicy({}, '5', []), '须为对象');
  throwsWith('N9b 某类型空对象 throw', () => applySellPointTypePolicy({}, '{"mid_cap":{}}', []), '为空对象');
  {
    // 与 --sell-point-types（激活覆盖）互不影响：各写各键
    const cfg = {}; const changes = [];
    applySellPointTypes(cfg, 'normal,mid_cap', changes);
    applySellPointTypePolicy(cfg, '{"*":{"stallQuietHold":"skip"}}', changes);
    ok('N10 激活覆盖 + policy 覆盖共存（同段两键）', cfg.sellPointTypes.active.mid_cap === true && cfg.sellPointTypes.policy['*'].stallQuietHold === 'skip');
    const ov = resolveSellPointTypeOverride(cfg.sellPointTypes);
    ok('N11 产物过引擎校验（激活表 + policy）', !!ov && ov.mid_cap === true
      && resolveSellPointTypePolicyOverride(cfg.sellPointTypes.policy)['*'].stallQuietHold === 'skip');
    applySellPointTypes(cfg, 'normal', changes);
    ok('N12 ★ 改激活覆盖不动 policy', cfg.sellPointTypes.active.mid_cap === false && cfg.sellPointTypes.policy['*'].stallQuietHold === 'skip');
    applySellPointTypes(cfg, 'default', changes);
    ok('N13 ★ default 只剥 active、policy 保留（段不删）', !('active' in cfg.sellPointTypes) && cfg.sellPointTypes.policy['*'].stallQuietHold === 'skip');
    const cfg2 = {}; applySellPointTypes(cfg2, 'default', []);
    ok('N14 基底无段 + default → 零改动', !('sellPointTypes' in cfg2));
    // 事故现场反证：旧 applySellPointTypes 整段重建 / 整段删除——带 policy 的基底克隆时覆盖被静默丢掉
    // （实验跑的不是所配的门控）；现行：改激活只动 active 键
    const cfg3 = { sellPointTypes: { policy: { '*': { stallQuietHold: 'skip' } } } }; const ch3 = [];
    applySellPointTypes(cfg3, 'mid_cap,normal', ch3);
    ok('N15 ★★ 事故现场反证：继承基底的 policy 覆盖在显式激活清单下保留（旧实现 cfg.sellPointTypes={active} 整段重建=覆盖静默丢失）',
      cfg3.sellPointTypes.policy['*'].stallQuietHold === 'skip' && cfg3.sellPointTypes.active.mid_cap === true);
    const cfg4 = { sellPointTypes: { active: { mid_cap: false }, policy: { '*': { stallQuietHold: 'skip' } } } }; const ch4 = [];
    applySellPointTypes(cfg4, 'default', ch4);
    ok('N16 ★ default 剥激活后段内只剩 policy（不为空、不删段）', !('active' in cfg4.sellPointTypes) && Object.keys(cfg4.sellPointTypes).join(',') === 'policy');
    const cfg5 = { strategyId: 'x', pointTypes: { active: {} }, backtest: { startTime: 'a', endTime: 'b' } };
    const before5 = JSON.stringify(cfg5);
    applySellPointTypePolicy(cfg5, '{"high_cap":{"strongDowntrend":"skip"}}', []);
    ok('N17 只动 sellPointTypes.policy（买入 pointTypes 段与其余 config 原样）', JSON.stringify({ ...cfg5, sellPointTypes: undefined }) === before5);
  }
  {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(__dirname, '../scripts/clone-experiment.cjs'), 'utf8');
    ok('N18 源码锁：--sell-policy 接线（排在激活覆盖之后）+ 引擎同口径校验 + 可观测性输出',
      /const sellPolicyArg = arg\('sell-policy'\);/.test(src)
      && /const sellPolicyOverride = sellPolicyArg !== undefined \? applySellPointTypePolicy\(cfg, sellPolicyArg, changes\) : null;/.test(src)
      && /_r\.resolveSellPointTypePolicyOverride\(cfg\.sellPointTypes\.policy\)/.test(src)
      && /卖出点位类型 policy 覆盖（实验级/.test(src)
      && /--sell-policy '<json>'/.test(src));
  }
}

console.log(`\n${'='.repeat(60)}`);
console.log(`clone-experiment 转换链单测：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
