/**
 * 卖出过滤门层·决策核 + 引擎入口（SG1，2026-11-29 用户裁定卖信号链路三层归位）
 *
 * 卖信号链路三层（与买侧 T253 三层模型同构）：
 *   ① 卖出触发层——卖腿 condition（FA 因子表达式）决定是否触发（策略包）；
 *   ② 判断层——用同一份卖出评估时刻因子表归类「卖出点位类型」（sell-point-type-router），
 *      其 policy 即本信号的门激活集；
 *   ③ 卖出过滤门层——**每个卖信号恒算全部门**（泵失衡臂默认拦截 / famous 在场 / 聪明钱在场 /
 *      机器回调吸筹 / 低位回涨），门行三元组 hit / activated / blocked；未激活的门算了只展示
 *      不拦；结论 = 链序首个「激活 ∧ 命中」的门。
 *
 * 本模块零 DB 零网络、禁 Date.now。五个门的判据是 factor-sell-filter.js
 * `judgeFactorSellFilter` 的逐条转录，判据本身自 T260 起未改（scripts/_test_sell_gate_layer.cjs
 * B 段：测试侧按旧管辖规则注入 policy，与旧链 201,600+400,000 帧逐位对拍）；旧模块一行不改，
 * 留作对拍基线并继续提供配置归一化与拦截行 info 形状。
 *
 * 门激活集随卖出点位类型版本走：
 *   - SPT1（T260）：类型按浮盈 / 现价较发行价四类，默认激活表下整体决策与旧链逐位等价；
 *   - SPT2（T261，2026-11-29 用户裁定）：类型按**市值区间**五档（FA marketCap，BNB）——
 *     超高(≥27) / 高(≥13.4)：famous+聪明钱+机器在场门拦；中等(≥8.1)：只被 famous 在场拦；
 *     低(≥6) / 地板(兜底)：不被在场门拦；低位回涨门与泵失衡臂默认拦门五档全激活。
 *     这是行为变更（非重构），以引擎 A/B 验收。
 *
 * 激活判定：
 *   activated(门) = 类型 policy 激活 ∧ 实验级开关 ∧ 触发腿特例
 *   blocked(门)   = hit ∧ activated        不变式：pass === !rows.some(blocked)
 *
 * 判据里原样保留的两类规则（T260 纯重构裁定，SPT2 未动）：
 *   - 信号态豁免：做市亏损形态失去（T246）、下跌趋势确认 ∧ 亏损（T257b）→ famous/聪明钱不拦；
 *     famous 低价建仓止盈（T219）→ famous 不拦。
 *   - 触发腿特例（按触发腿 condition 签名识别，写在门里、不进策略包）：
 *       · 泵失衡臂默认拦截（T186）——pump_arm_hold 的判据本身就是「触发腿是泵失衡臂」；
 *       · 泵失衡臂触发腿无论类型门控恒受 famous/聪明钱/机器门管（T183；只在实验级关闭上一条
 *         时可达）；
 *       · 下跌趋势确认腿不被 famous/聪明钱门拦（T257）；
 *       · 断流腿不被低位回涨门拦（T233——断流期价格键冻结，不豁免会永久拦）。
 *     后三条本质是「分类依赖触发腿」，与按因子归类不同构，所以留在门内；将来是否改成独立
 *     类型另案。
 *
 * 第六门「强下跌趋势」（SG2，T265 续 2026-11-30 用户裁定「给高市值增加一个『强下跌趋势』的
 * 因子门，如果这个门检测到下跌趋势不够，那么就把这个信号过滤掉。还是维持 信号触发是触发，
 * 过滤是过滤的原则」）：
 *   - 管辖=触发腿是下跌止损腿（condition 引用 fallLegSec：下跌止损A 15s·15% / 下跌止损B 任意腿龄·25%）；
 *   - 判据=卖出评估时刻的下跌腿强度 `fallLegSec >= minLegSec ∧ fallLegDepthPct >= minDepthPct`，
 *     强度线取自**本信号卖出点位类型的 policy.strongDowntrend**（注册表；未设=本类型不激活该门）；
 *   - 下跌趋势不够强（含因子缺失——无证据不算强）→ 过滤掉该卖信号（被拦=视同腿未触发，
 *     T265 冷却 10s 后重试；强度够了再放行——腿本身不动，触发条件与过滤判据分离）。
 *   - 恒开随类型 policy（无实验级开关——与 famous_hold 同款：是否生效、强度线多少都是类型的事）。
 */
'use strict';

const Legacy = require('./factor-sell-filter');
const { STALL_SIGNATURE_FACTOR } = require('./stall-sell-leg');
const { classifySellPointType } = require('../../market-analysis/sell-point-type-router');

/** 门层留痕形状版本（metadata.sellGateLayer.v；SG2=五门 + 强下跌趋势门，T265 续） */
const SELL_GATE_LAYER_VERSION = 'SG2';
/** 门链序（primary = 链序首个「激活 ∧ 命中」；前五门与旧链留痕序 pump>famous>smart>machine>recovery
 *  相同；第六门「强下跌趋势」排末位——下跌止损腿本就不受 famous/聪明钱门管，链序对它无影响） */
const SELL_GATE_CHAIN = Object.freeze(['pump_arm_hold', 'famous_hold', 'smart_hold', 'machine_hold', 'recovery_hold', 'strong_downtrend_hold']);

/** 门注册表：id → 名称 + 类型 policy 维度键（前五门=实验级 fourmemeWs.factorSellFilter 段名；
 *  strong_downtrend_hold 的维度键=类型 policy.strongDowntrend {minLegSec,minDepthPct}，无实验级段） */
const SELL_GATES = Object.freeze({
    pump_arm_hold: Object.freeze({ label: '泵失衡臂默认拦截', policyKey: 'pumpArmHold' }),
    famous_hold: Object.freeze({ label: 'famous 在场不卖', policyKey: 'famousHold' }),
    smart_hold: Object.freeze({ label: '聪明钱在场不卖', policyKey: 'smartHold' }),
    machine_hold: Object.freeze({ label: '机器回调吸筹不卖', policyKey: 'machineHold' }),
    recovery_hold: Object.freeze({ label: '低位回涨（买点）不卖', policyKey: 'recoveryHold' }),
    strong_downtrend_hold: Object.freeze({ label: '强下跌趋势（下跌止损信号须够强）', policyKey: 'strongDowntrend' }),
});

/** T183 泵失衡臂签名键（condition 引用该因子=泵失衡全清家族 T113 腿） */
const PUMP_ARM_SIGNATURE_FACTOR = Legacy.PUMP_ARM_SIGNATURE_FACTOR;
/** T257 下跌趋势确认腿签名键 */
const DOWNTREND_LEG_SIGNATURE_FACTOR = 'fallLegSec';
/** T257b 下跌趋势确认线（与包内下跌趋势腿同线——旧模块导出，单一来源；T265 起包内腿 =
 *  下跌止损A `fallLegSec >= 15 AND fallLegDepthPct >= 15`，深度线 12 → 15 两处同改） */
const DOWNTREND_CONFIRM_SEC = Legacy.DOWNTREND_CONFIRM_SEC;
const DOWNTREND_CONFIRM_DEPTH_PCT = Legacy.DOWNTREND_CONFIRM_DEPTH_PCT;
/** T246 做市亏损形态失去豁免线——与 factor-sell-filter.js 模块内同值常量一致（旧模块为对拍
 *  基线一行不改、该常量未导出，故此处另立同值；单测用行为探针锁两者相等：gap64=75 不豁免 /
 *  74.99 豁免，idle=55 豁免 / 54.99 不豁免）。改线两处同改。 */
const MM_LOSS_BROKEN_GAP64_PCT = 75;
const MM_LOSS_BROKEN_IDLE_SEC = 55;

/** 豁免码 → 展示文案（信号页直接取用，不另维护镜像） */
const SELL_GATE_EXEMPT_LABELS = Object.freeze({
    mm_loss_broken: '做市亏损形态失去（T246）',
    downtrend_confirmed: '下跌趋势确认且亏损（T257b）',
    famous_cheap_exit: 'famous 低价建仓止盈（T219）',
});

/** 未激活原因码 → 展示文案 */
const SELL_GATE_OFFBY_LABELS = Object.freeze({
    policy_skip: '本类型未激活该门',
    config_off: '实验级配置关闭',
});

/**
 * 腿条件原文读取（factor-sell-filter legConditionText 同款双形状兼容：引擎 loadStrategies
 * 腿对象 condition=AST 对象，原文在 conditionText；字符串腿〔手构/重放〕读 condition）。
 */
function legConditionText(leg) {
    if (leg == null) return null;
    if (typeof leg.condition === 'string') return leg.condition;
    if (typeof leg.conditionText === 'string') return leg.conditionText;
    return null;
}

/**
 * 卖出点位类型 policy → 门激活集。policy 维度=实验级配置段名；值 'skip'=本类型不激活该门，
 * 未列出的维度 = 激活（SELL_POLICY_VALUE_DOMAIN 白名单由 assertSellPointTypesValid 锁）。
 * 第六门 strongDowntrend 是对象维度 {minLegSec,minDepthPct}（本类型的下跌强度线）：在场=激活、
 * 缺席=本类型不激活（该类型下所有下跌止损信号照常放行）。
 * @param {Object|null} policy - classifySellPointType 产物的 policy
 * @returns {{pumpArmHold:'active'|'skip', famousHold:…, smartHold:…, machineHold:…, recoveryHold:…,
 *   strongDowntrend:'active'|'skip'}}（维度键与门注册表 policyKey 同名——页面 chips 按 policyKey 取）
 */
function resolveSellGateActivation(policy) {
    const p = policy || {};
    const state = (k) => (p[k] === 'skip' ? 'skip' : 'active');
    return {
        pumpArmHold: state('pumpArmHold'),
        famousHold: state('famousHold'),
        smartHold: state('smartHold'),
        machineHold: state('machineHold'),
        recoveryHold: state('recoveryHold'),
        strongDowntrend: p.strongDowntrend ? 'active' : 'skip',
    };
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
/** 数值守卫：有限数且 ≤ 上限（null/undefined/NaN → false）——旧链 _freshWithin 逐字同款 */
function _freshWithin(value, maxSec) {
    return value != null && typeof value === 'number' && Number.isFinite(value) && value <= maxSec;
}
/** 释放守卫：窗内卖出合计达线（null/非有限数不构成释放）——旧链 _released 逐字同款 */
function _released(recentSell, releaseBnb) {
    return typeof recentSell === 'number' && Number.isFinite(recentSell) && recentSell >= releaseBnb;
}
const fmt = (v) => (isNum(v) ? String(Math.round(v * 1e4) / 1e4) : '—');

/**
 * 五门判据恒算（policy 无关的原始判定 + 证据）。各配置段按缺席守卫——未激活的门也要算判据，
 * 不能因为实验级关了某臂就抛异常。第六门「强下跌趋势」的判据依赖本类型强度线（policy.strongDowntrend），
 * 经第四参传入（缺省 null=无强度线 → 该门 hit 恒假）。
 * @returns {{pumpArmLeg:boolean, stallLeg:boolean, downtrendLeg:boolean,
 *   mmLossBrokenExempt:boolean, downtrendConfirmedExempt:boolean,
 *   famous:{hit:boolean,exempt:string|null}, smart:{…}, machine:{hit:boolean,exempt:null},
 *   recovery:{hit:boolean,exempt:null}, strongDowntrend:{hit:boolean,line:Object|null,strong:boolean|null}}}
 */
function evaluateSellGateArms(cfg, factors, leg, policy = null) {
    const f = factors || {};
    const fh = cfg && cfg.famousHold;
    const sh = cfg && cfg.smartHold;
    const rh = cfg && cfg.recoveryHold;
    const mh = cfg && cfg.machineHold;

    const pp = f.profitPercent;
    const curVs = f.currentVsLaunchPct;
    const peakPct = f.peakProfitPct;
    const chg5 = f.chg5Pct;
    const chg30 = f.chg30Pct;
    const sinceLast = f.sinceLastFamousBigBuySec;
    const recentSell = f.recentFamousSellBnb;
    const famousCirc = f.famousCopyWalletCircPct;
    const sinceAnyBuy = f.sinceLastFamousAnyBuySec;
    const nearBuy = f.sinceEntryFamousNearLaunchBuyBnb;
    const smartSinceLast = f.sinceLastSmartBigBuySec;
    const smartRecentSell = f.recentSmartSellBnb;
    const smartCirc = f.smartCopyWalletCircPct;
    const smartAnyBuy = f.sinceLastSmartAnyBuySec;
    const machNet = f.machineNetBuy180;
    const boughtPType = f.boughtByPointType;
    const gap64 = f.blockGapLe1Pct64;
    const idleSub = f.idleSecSinceLastSubstantialTick;
    const fallSec = f.fallLegSec;
    const fallDepth = f.fallLegDepthPct;

    // ── 触发腿签名（腿身份事实：头注「触发腿特例」）──
    const condText = legConditionText(leg);
    const pumpArmLeg = !!(condText && condText.includes(PUMP_ARM_SIGNATURE_FACTOR));
    const stallLeg = !!(condText && condText.includes(STALL_SIGNATURE_FACTOR));
    const downtrendLeg = !!(condText && condText.includes(DOWNTREND_LEG_SIGNATURE_FACTOR));

    // ── 信号态豁免（T246 做市亏损形态失去 / T257b 下跌趋势确认 ∧ 亏损；null fail-closed 于豁免）──
    const mmLossBrokenExempt = boughtPType === 'market_maker_rhythm_pit'
        && isNum(pp) && pp < 0
        && ((isNum(gap64) && gap64 < MM_LOSS_BROKEN_GAP64_PCT) || (isNum(idleSub) && idleSub >= MM_LOSS_BROKEN_IDLE_SEC));
    const downtrendConfirmedExempt = isNum(pp) && pp <= 0
        && isNum(fallSec) && fallSec >= DOWNTREND_CONFIRM_SEC
        && isNum(fallDepth) && fallDepth >= DOWNTREND_CONFIRM_DEPTH_PCT;

    // ── famous_hold（时间窗臂 T157 + 状态臂 T227d；豁免 T246 / T257b / T219 低价建仓止盈）──
    const famousCheapExit = !!fh && fh.cheapExitBuyBnb > 0
        && isNum(nearBuy) && nearBuy >= fh.cheapExitBuyBnb
        && isNum(recentSell) && recentSell > 0;
    const famousStateHit = !!fh && fh.releaseNoBuySec > 0
        && isNum(famousCirc) && famousCirc > 0
        && _freshWithin(sinceAnyBuy, fh.releaseNoBuySec);
    const famousEvidence = !!fh
        && (!_released(recentSell, fh.sellReleaseBnb) || famousStateHit)
        && (_freshWithin(sinceLast, fh.maxSinceBuySec) || famousStateHit);
    const famousExempt = !famousEvidence ? null
        : (mmLossBrokenExempt ? 'mm_loss_broken'
            : (downtrendConfirmedExempt ? 'downtrend_confirmed'
                : (famousCheapExit ? 'famous_cheap_exit' : null)));
    const famousHit = famousEvidence && !mmLossBrokenExempt && !downtrendConfirmedExempt && !downtrendLeg && !famousCheapExit;

    // ── smart_hold（T183 时间窗臂 + T228 状态臂；豁免 T246 / T257b，无低价建仓镜像）──
    const smartStateHit = !!sh && sh.releaseNoBuySec > 0
        && isNum(smartCirc) && smartCirc > 0
        && _freshWithin(smartAnyBuy, sh.releaseNoBuySec);
    const smartEvidence = !!sh
        && (!_released(smartRecentSell, sh.sellReleaseBnb) || smartStateHit)
        && (_freshWithin(smartSinceLast, sh.maxSinceBuySec) || smartStateHit);
    const smartExempt = !smartEvidence ? null
        : (mmLossBrokenExempt ? 'mm_loss_broken' : (downtrendConfirmedExempt ? 'downtrend_confirmed' : null));
    const smartHit = smartEvidence && !mmLossBrokenExempt && !downtrendConfirmedExempt && !downtrendLeg;

    // ── machine_hold（T228k）──
    const machineHit = !!mh && isNum(machNet) && machNet >= mh.minNetBuyBnb
        && isNum(chg30) && chg30 <= mh.maxChg30Pct;

    // ── recovery_hold（T185 独立管辖；T233 断流腿豁免）──
    const recoveryEvidence = !!rh
        && isNum(peakPct) && peakPct >= rh.minPeakProfitPct
        && isNum(curVs) && curVs <= rh.maxLaunchPct
        && isNum(chg5) && chg5 > rh.minChg5Pct;
    const recoveryHit = recoveryEvidence && !stallLeg;

    // ── strong_downtrend_hold（SG2：下跌止损腿须达到本类型的下跌强度线；因子缺失=无证据不算强）──
    const sd = policy && policy.strongDowntrend;
    const strongLine = sd && isNum(sd.minLegSec) && isNum(sd.minDepthPct) ? { minLegSec: sd.minLegSec, minDepthPct: sd.minDepthPct } : null;
    const downtrendStrong = !strongLine ? null
        : (isNum(fallSec) && fallSec >= strongLine.minLegSec && isNum(fallDepth) && fallDepth >= strongLine.minDepthPct);
    const strongDowntrendHit = !!strongLine && downtrendLeg && downtrendStrong !== true;

    return {
        pumpArmLeg, stallLeg, downtrendLeg,
        mmLossBrokenExempt, downtrendConfirmedExempt,
        famous: { hit: famousHit, exempt: famousExempt },
        smart: { hit: smartHit, exempt: smartExempt },
        machine: { hit: machineHit, exempt: null },
        recovery: { hit: recoveryHit, exempt: null },
        strongDowntrend: { hit: strongDowntrendHit, line: strongLine, strong: downtrendStrong },
        // 证据值（门行「值」列）
        ev: { pp, curVs, peakPct, chg5, chg30, sinceLast, recentSell, famousCirc, sinceAnyBuy,
            smartSinceLast, smartRecentSell, smartCirc, smartAnyBuy, machNet, fallSec, fallDepth },
    };
}

/**
 * 门层决策（五门恒算后的结论合成）。
 *   @param {Object} p
 *   @param {Object|null} p.cfg - normalizeFactorSellFilterConfig 归一化产物
 *   @param {Object} p.factors - 卖出评估时刻 FA 因子表
 *   @param {Object|null} p.leg - 触发卖腿对象
 *   @param {Object|null} p.policy - 卖出点位类型 policy（classifySellPointType 产物）
 *   @returns {{pass:boolean, rule:string|null, primary:{gate:string,code:string}|null,
 *     activation:Object, rows:Array<Object>, summary:{total,activated,hit,exempt,blocked}}}
 */
function decideSellGateLayer({ cfg, factors, leg, policy }) {
    const activation = resolveSellGateActivation(policy);
    const arms = evaluateSellGateArms(cfg, factors, leg, policy);
    const hasCfg = !!(cfg && cfg.famousHold);
    const sec = (k) => (cfg && cfg[k]) || null;
    const policyOn = (gateId) => activation[SELL_GATES[gateId].policyKey] === 'active';
    // T183 触发腿特例：泵失衡臂触发腿无论类型门控恒受 famous/聪明钱/机器门管
    const presenceForced = arms.pumpArmLeg;

    const offBy = {
        pump_arm_hold: [
            ...(!policyOn('pump_arm_hold') ? ['policy_skip'] : []),
            ...(!(sec('pumpArmHold') && sec('pumpArmHold').enabled) ? ['config_off'] : []),
        ],
        famous_hold: (policyOn('famous_hold') || presenceForced) ? [] : ['policy_skip'],
        smart_hold: [
            ...(!(policyOn('smart_hold') || presenceForced) ? ['policy_skip'] : []),
            ...(!(sec('smartHold') && sec('smartHold').enabled) ? ['config_off'] : []),
        ],
        machine_hold: [
            ...(!(policyOn('machine_hold') || presenceForced) ? ['policy_skip'] : []),
            ...(!(sec('machineHold') && sec('machineHold').enabled) ? ['config_off'] : []),
        ],
        recovery_hold: [
            ...(!policyOn('recovery_hold') ? ['policy_skip'] : []),
            ...(!(sec('recoveryHold') && sec('recoveryHold').enabled) ? ['config_off'] : []),
        ],
        // 强下跌趋势门：恒开随类型 policy（无实验级段）——未设强度线=本类型不激活
        strong_downtrend_hold: [
            ...(!policyOn('strong_downtrend_hold') ? ['policy_skip'] : []),
        ],
    };
    const activated = {
        pump_arm_hold: offBy.pump_arm_hold.length === 0,
        famous_hold: offBy.famous_hold.length === 0,
        smart_hold: offBy.smart_hold.length === 0,
        machine_hold: offBy.machine_hold.length === 0,
        recovery_hold: offBy.recovery_hold.length === 0,
        strong_downtrend_hold: offBy.strong_downtrend_hold.length === 0,
    };
    // 归一化契约外的配置（缺 famousHold 段）= 旧链早退恒放行：全门不激活
    if (!hasCfg) {
        for (const id of SELL_GATE_CHAIN) { activated[id] = false; offBy[id] = ['config_off']; }
    }

    const hits = {
        pump_arm_hold: arms.pumpArmLeg,
        famous_hold: arms.famous.hit,
        smart_hold: arms.smart.hit,
        machine_hold: arms.machine.hit,
        recovery_hold: arms.recovery.hit,
        strong_downtrend_hold: arms.strongDowntrend.hit,
    };
    const rows = SELL_GATE_CHAIN.map((id) => {
        const blocked = hasCfg && hits[id] && activated[id];
        return {
            id, label: SELL_GATES[id].label, group: 'sell', source: 'gate',
            value: rowValue(id, cfg, arms),
            line: rowLine(id, cfg, arms),
            hit: hasCfg ? hits[id] : false,
            activated: activated[id],
            blocked,
            offBy: offBy[id],
            exempt: id === 'famous_hold' ? arms.famous.exempt : (id === 'smart_hold' ? arms.smart.exempt : null),
            triggerRule: triggerRuleOf(id, arms),
            code: blocked ? id : null,
        };
    });
    const primaryRow = rows.find((r) => r.blocked) || null;
    const primary = primaryRow ? { gate: primaryRow.id, code: primaryRow.id } : null;
    return {
        pass: !primaryRow,
        rule: primaryRow ? primaryRow.id : null,
        primary,
        activation,
        rows,
        summary: summarizeSellGateLayer(rows),
    };
}

/** 触发腿特例留痕（门行用；无特例=null） */
function triggerRuleOf(id, arms) {
    if (id === 'famous_hold' || id === 'smart_hold') {
        if (arms.downtrendLeg) return 'T257 下跌趋势确认腿：不受本门管';
        if (arms.pumpArmLeg) return 'T183 泵失衡臂：无论类型门控恒受本门管';
    }
    if (id === 'recovery_hold' && arms.stallLeg) return 'T233 断流腿：不受本门管';
    return null;
}

/** 门行「值」列（判据证据：统一「键=值 · 键=值」串——信号页按「 · 」拆成紧凑 chip） */
function rowValue(id, cfg, arms) {
    const e = arms.ev;
    if (id === 'pump_arm_hold') return arms.pumpArmLeg ? '触发腿=泵失衡臂' : '触发腿=非泵失衡臂';
    if (id === 'famous_hold') {
        return `浮盈=${fmt(e.pp)}% · 现价较发行价=${fmt(e.curVs)}% · 大买距今=${fmt(e.sinceLast)}s · 60s卖出=${fmt(e.recentSell)}B · 持仓占比=${fmt(e.famousCirc)}% · 任意买距今=${fmt(e.sinceAnyBuy)}s`;
    }
    if (id === 'smart_hold') {
        return `大买距今=${fmt(e.smartSinceLast)}s · 60s卖出=${fmt(e.smartRecentSell)}B · 持仓占比=${fmt(e.smartCirc)}% · 任意买距今=${fmt(e.smartAnyBuy)}s`;
    }
    if (id === 'machine_hold') return `180s机器净买=${fmt(e.machNet)}B · chg30=${fmt(e.chg30)}%`;
    if (id === 'strong_downtrend_hold') {
        if (!arms.downtrendLeg) return '触发腿=非下跌止损腿';
        return `腿龄=${fmt(e.fallSec)}s · 腿内跌幅=${fmt(e.fallDepth)}% · 强度=${arms.strongDowntrend.strong === true ? '够' : (arms.strongDowntrend.strong === false ? '不够' : '—')}`;
    }
    return `峰值浮盈=${fmt(e.peakPct)}% · 现价较发行价=${fmt(e.curVs)}% · chg5=${fmt(e.chg5)}%`;
}

/** 门行「线」列（判据与阈值；配置段缺席时只给判据骨架。arms=判据产物——强下跌趋势门的强度线
 *  来自本类型 policy，随判据传入） */
function rowLine(id, cfg, arms) {
    const sec = (k) => (cfg && cfg[k]) || null;
    const fh = sec('famousHold');
    const sh = sec('smartHold');
    const mh = sec('machineHold');
    const rh = sec('recoveryHold');
    if (id === 'pump_arm_hold') return '触发腿 condition 引用 sinceEntryNetBuyRatio（T113 泵失衡全清家族）→ 默认拦截（T186）';
    if (id === 'famous_hold') return fh
        ? `${fh.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${fh.sellReleaseBnb}；或仍持仓 ∧ ${fh.releaseNoBuySec}s 内任意新入场`
        : 'famous 在场（配置段缺席）';
    if (id === 'smart_hold') return sh
        ? `${sh.maxSinceBuySec}s 内大买 ∧ 60s 卖出 <${sh.sellReleaseBnb}；或仍持仓 ∧ ${sh.releaseNoBuySec}s 内任意新入场`
        : '聪明钱在场（配置段缺席）';
    if (id === 'machine_hold') return mh
        ? `180s 机器净买 ≥${mh.minNetBuyBnb} ∧ chg30 ≤${mh.maxChg30Pct}`
        : '机器回调吸筹（配置段缺席）';
    if (id === 'strong_downtrend_hold') {
        const l = arms && arms.strongDowntrend && arms.strongDowntrend.line;
        return l
            ? `下跌止损腿须达到本类型强度线：腿龄 ≥${l.minLegSec}s ∧ 腿内跌幅 ≥${l.minDepthPct}%（不够强=过滤掉该卖信号）`
            : '本类型未设下跌强度线（该门不激活）';
    }
    return rh
        ? `峰值浮盈 ≥${rh.minPeakProfitPct} ∧ 现价较发行价 ≤${rh.maxLaunchPct} ∧ chg5 >${rh.minChg5Pct}`
        : '低位回涨（配置段缺席）';
}

/** 门层汇总（信号页头部一行）。exempt=在场证据成立但被信号态豁免的行数（hit 不计豁免行——
 *  「命中」恒指「若激活则会拦」；豁免数单列，免得表里有豁免行而汇总显示命中 0 造成误读） */
function summarizeSellGateLayer(rows) {
    const list = Array.isArray(rows) ? rows : [];
    return {
        total: list.length,
        activated: list.filter((r) => r.activated === true).length,
        hit: list.filter((r) => r.hit === true).length,
        exempt: list.filter((r) => r.exempt).length,
        blocked: list.filter((r) => r.blocked === true).length,
    };
}

/**
 * metadata.sellGateLayer 段（层级留痕：版本/结论/所用类型/激活集/汇总/门行全集）
 * @param {Object} dec - decideSellGateLayer 产物
 * @param {Object|null} pointType - classifySellPointType 产物
 */
function buildSellGateLayerSection(dec, pointType) {
    return {
        v: SELL_GATE_LAYER_VERSION,
        pass: dec.pass === true,
        sellPointType: pointType
            ? { type: pointType.type, label: pointType.label, version: pointType.version }
            : null,
        activation: dec.activation,
        summary: dec.summary,
        primary: dec.primary,
        rows: dec.rows,
    };
}

/**
 * 引擎唯一入口（AbstractTradingEngine._factorSellFilterEvaluate）：归类卖出点位类型 →
 * 类型 policy 进门层决策；返回形状兼容旧包装层 {blocked, rule, info} 并多带
 * pointType / gateLayer 两个留痕段。
 *   - 决策与 rule 出自本模块决策核；info 取旧函数 judgeFactorSellFilter 的产物（拦截行
 *     metadata.factorSellFilter 形状不变，取证脚本兼容）。SPT2 起两者决策**不再一致**
 *     （类型 policy 按市值五档分档，是设计内的行为变更）；判据层与合成逻辑的等价性由
 *     单测 B 段（注入旧管辖 policy）锁定。
 *   - cfg 须为 normalizeFactorSellFilterConfig 归一化产物（引擎路径恒如此）。
 *   @param {Object|null} cfg - 归一化配置；null / 缺 famousHold 段 = 恒放行无留痕
 *   @param {Object} factors - 卖出评估时刻 FA 因子表
 *   @param {Object|null} leg - 触发卖腿对象
 *   @param {Object|null} [activeById] - 卖出点位类型有效激活表（T242 对应物；缺省=注册表缺省）
 *   @returns {{blocked:boolean, rule:string|null, info:Object|null,
 *     pointType:Object|null, gateLayer:Object|null}}
 */
function judgeSellGateLayer(cfg, factors, leg, activeById = null) {
    const legacy = Legacy.judgeFactorSellFilter(cfg, factors, leg);
    const fh = cfg && cfg.famousHold;
    if (!fh) {
        return { blocked: false, rule: null, info: legacy.info, pointType: null, gateLayer: null };
    }
    // SPT2：按市值五档归类（判据=注册表市值线，BNB；不再读实验配置的 pp / curVs 管辖线）
    const pointType = classifySellPointType(factors || {}, { activeById });
    const dec = decideSellGateLayer({ cfg, factors, leg, policy: pointType ? pointType.policy : null });
    return {
        blocked: !dec.pass,
        rule: dec.rule,
        info: legacy.info,
        pointType,
        gateLayer: buildSellGateLayerSection(dec, pointType),
    };
}

module.exports = {
    SELL_GATE_LAYER_VERSION, SELL_GATE_CHAIN, SELL_GATES,
    SELL_GATE_EXEMPT_LABELS, SELL_GATE_OFFBY_LABELS,
    MM_LOSS_BROKEN_GAP64_PCT, MM_LOSS_BROKEN_IDLE_SEC,
    PUMP_ARM_SIGNATURE_FACTOR, DOWNTREND_LEG_SIGNATURE_FACTOR,
    resolveSellGateActivation, evaluateSellGateArms, decideSellGateLayer,
    summarizeSellGateLayer, buildSellGateLayerSection, judgeSellGateLayer,
};
