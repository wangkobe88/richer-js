'use strict';
/**
 * 买入前提确认（entry premise）——纯函数模块（T319 续二，2026-12-15）。
 *
 * 用户裁定：「我们买入是因为它是"做市币"，但如果这个前提不成立了，那么确实应该快速卖出而不是一直拿着」。
 *
 * 点位类型注册表条目可选字段 `premise = { confirmType, timeoutSec, confirmGate?, confirmCondition? }`：
 *   「本类型买入的前提 = confirmType 类型的判据（或 premise.confirmCondition 显式覆盖的因子表达式）在买入后
 *    timeoutSec 秒内成立，且在成立的那一刻（= 确认腿的买点）确认腿的门不拒它」——confirmGate 缺省 true：
 *    前提成立时按确认类型的 policy 把统一门层再过一遍（确认帧补门），确认腿会拒的票立即交因子卖腿离场
 *    （否则早买 = 绕过确认腿的门：门臂是在严格帧上校准的，早买帧上证据不足的臂 fail-open 放行）。
 * 引擎侧（AbstractTradingEngine，实时/虚拟与回测同款）：
 *   ① 策略买成交点锁存「待确认」（FA setEntryPremise；买入类型不带 premise = 清）；
 *   ② 之后每次持仓因子表构建先判前提：成立 → 锁存「已确认」，此后与普通仓位无异（常规卖腿体系接管）；
 *   ③ **超过时限（严格大于）仍未确认 / 确认腿门拒 → 由因子卖腿离场**：FA 因子 entryPremiseFailed=1
 *      （= 待确认 ∧ 未确认 ∧ 超时或已判失效；写点 buildFactorMap），策略包普通卖腿 `entryPremiseFailed == 1`
 *      经正常卖信号链路（卖点类型/卖出过滤门/落库）触发全清；无 tick 的票由时限扫描（实时 1s 墙钟 /
 *      回测虚拟时钟 1s 节流）调用卖路径兜住。
 * 本模块不含状态：锁存态在 FA per-token state。注册表里没有任何激活类型携带 premise、或包里没有绑定它的买腿
 * → 机制不启用（_premiseEnabled=false）= 存量实验零行为。
 */
const { ConditionEvaluator } = require('../../strategies/ConditionEvaluator');

const PREMISE_KEYS = Object.freeze(['confirmType', 'timeoutSec']);
/** 可选键：confirmGate（布尔，缺省 true）——前提成立的那一刻按确认类型的 policy 把统一门层再过一遍（确认帧补门）；
 *  confirmCondition（非空字符串）——覆盖确认判据（由注册表从普通做市币判据派生并去掉指定子句；缺省=用 confirmType 的判据） */
const PREMISE_OPTIONAL_KEYS = Object.freeze(['confirmGate', 'confirmCondition']);
/** 前提失效因子键（FA buildFactorMap 发射；策略包因子卖腿的触发条件）：1=待确认 ∧ 未确认 ∧（已超时 ∨ 确认腿门拒） */
const PREMISE_FAIL_FACTOR = 'entryPremiseFailed';
/** 卖腿签名判定：触发腿条件引用 entryPremiseFailed（= 前提失效因子卖腿，须撤回回合记录并复位入场锚） */
function isPremiseFailLeg(leg) {
    if (!leg) return false;
    const text = typeof leg.condition === 'string' ? leg.condition
        : (typeof leg.conditionText === 'string' ? leg.conditionText : '');
    return text.includes(PREMISE_FAIL_FACTOR);
}
/** timeoutSec 上界（秒）：前提确认是「早买几秒」的保命时限，不是持仓周期 */
const PREMISE_MAX_TIMEOUT_SEC = 60;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isActiveBy = (type, activeById) => (activeById && Object.prototype.hasOwnProperty.call(activeById, type.id)
    ? activeById[type.id] === true
    : type.active !== false);

/**
 * 校验并归一化一个类型的 premise。
 * @param {Object} type - 注册表条目
 * @param {Array<Object>} registry - 全注册表（confirmType 须指向其中「带判据的另一个类型」）
 * @returns {{confirmTypeId:string, timeoutMs:number}|null} null=该类型不带 premise
 * @throws {Error} 形状非法 / confirmType 不是带判据的其它类型 / timeoutSec 非法（启动防线 fail-fast）
 */
function normalizePremise(type, registry) {
    const typeId = type && type.id;
    if (!type || type.premise === undefined || type.premise === null) return null;
    const bad = (why) => new Error(`[pointType] 类型 ${typeId} premise 非法：${why}`);
    const p = type.premise;
    if (!isPlainObject(p)) throw bad('须为对象 {confirmType, timeoutSec}');
    const keys = Object.keys(p);
    const extra = keys.filter((k) => !PREMISE_KEYS.includes(k) && !PREMISE_OPTIONAL_KEYS.includes(k));
    const missing = PREMISE_KEYS.filter((k) => !keys.includes(k));
    if (extra.length || missing.length) {
        throw bad(`键须恰为 {${PREMISE_KEYS.join(', ')}}（缺 ${missing.join('/') || '无'}；多 ${extra.join('/') || '无'}）`);
    }
    if (typeof type.condition !== 'string' || !type.condition) throw bad('携带 premise 的类型自身须有判据（normal 兜底不可携带）');
    const target = (registry || []).find((t) => t && t.id === p.confirmType) || null;
    if (typeof p.confirmType !== 'string' || !target) throw bad(`confirmType "${String(p.confirmType)}" 不是注册表内的类型`);
    if (target.id === typeId) throw bad('confirmType 不能是类型自己（前提永远与触发同时成立 = 无意义）');
    if (typeof target.condition !== 'string' || !target.condition) throw bad(`confirmType ${target.id} 没有判据（兜底类型不可作前提）`);
    if (typeof p.timeoutSec !== 'number' || !Number.isFinite(p.timeoutSec) || p.timeoutSec <= 0) throw bad('timeoutSec 须为正有限数（秒）');
    if (p.timeoutSec > PREMISE_MAX_TIMEOUT_SEC) throw bad(`timeoutSec 不得大于 ${PREMISE_MAX_TIMEOUT_SEC}`);
    if (keys.includes('confirmGate') && typeof p.confirmGate !== 'boolean') throw bad('confirmGate 须为布尔（true=确认帧补门）');
    let confirmCondition;
    if (keys.includes('confirmCondition')) {
        if (typeof p.confirmCondition !== 'string' || !p.confirmCondition.trim()) throw bad('confirmCondition 须为非空字符串');
        try {
            _evaluator.parseCondition(p.confirmCondition);
        } catch (e) {
            throw bad(`confirmCondition 语法非法：${e.message}`);
        }
        confirmCondition = p.confirmCondition;
    }
    return {
        confirmTypeId: target.id,
        timeoutMs: p.timeoutSec * 1000,
        confirmGate: p.confirmGate !== false,
        ...(confirmCondition !== undefined ? { confirmCondition } : {}),
    };
}

/** 注册表内全部 premise 的启动防线（assertPointTypesValid 调用；不带 premise 的类型零变化） */
function assertRegistryPremisesValid(registry) {
    for (const type of registry) normalizePremise(type, registry);
}

/**
 * 本实验生效的前提表：激活（有效激活表）∧ 携带 premise 的类型 → {类型 id: 归一化 premise}。
 * @param {Array<Object>} registry - POINT_TYPES
 * @param {Object|null} activeById - 有效激活表（effectivePointTypeActive 产物；null=按注册表 active）
 */
function resolvePremiseByType(registry, activeById) {
    const out = {};
    for (const type of registry) {
        if (!type || type.premise === undefined || type.premise === null) continue;
        if (!isActiveBy(type, activeById)) continue;
        out[type.id] = normalizePremise(type, registry);
    }
    return out;
}

/**
 * 引擎启用判定（_resolveStrategyPack 调用）：有效激活表里携带 premise 的类型 ∩ 包里绑定它的买腿。
 * 只认「被买腿绑定」的——类型带前提但包里没有它的腿 = 永不成交 = 不启用。
 * @param {Array<Object>} buyLegs - 策略包买腿数组（库内定义原样）
 * @returns {{enabled:boolean, byType:Object}} byType 只含被买腿绑定的类型
 */
function resolveEnginePremise(registry, activeById, buyLegs) {
    const all = resolvePremiseByType(registry, activeById);
    const bound = {};
    for (const leg of buyLegs || []) {
        if (leg && leg.pointType && all[leg.pointType]) bound[leg.pointType] = all[leg.pointType];
    }
    return { enabled: Object.keys(bound).length > 0, byType: bound };
}

/**
 * 前提腿 / 确认腿的引擎腿 id（T319 续二 续，2026-12-15：早买腿不得妨碍确认腿）。腿 id 规则 = 两引擎组装点的逐腿编号
 * `buy_<组装序号>_<priority>`（FourMemeWssTradingEngine / BacktestEngine 的 strategyArray 映射）；组装 = 包买腿按序剔除
 * 「绑定了未激活类型」的腿（与 AbstractTradingEngine._buildStrategyConfig 同一过滤——单测对锁两处模板）。
 * @param {Array<Object>} buyLegs 策略包买腿数组（库内定义原样）
 * @param {Object|null} activeById 有效激活表（null=包未启用 pointType）
 * @param {Object} premiseByType resolveEnginePremise().byType
 * @returns {{premiseLegIds:Set<string>, legTypeById:Map<string,string>, confirmLegIdsByType:Map<string,Set<string>>}}
 *   premiseLegIds=带前提的腿 id；legTypeById=腿 id→类型 id；confirmLegIdsByType=类型 id→它的确认腿 id 集
 */
function resolvePremiseLegIds(buyLegs, activeById, premiseByType) {
    const disabled = (leg) => !!(leg && leg.pointType && activeById
        && Object.prototype.hasOwnProperty.call(activeById, leg.pointType) && activeById[leg.pointType] === false);
    const premiseLegIds = new Set();
    const legTypeById = new Map();
    const confirmLegIdsByType = new Map();
    for (const typeId of Object.keys(premiseByType)) confirmLegIdsByType.set(typeId, new Set());
    (buyLegs || []).filter((leg) => !disabled(leg)).forEach((leg, idx) => {
        const id = `buy_${idx}_${leg.priority || 0}`;
        const premise = leg.pointType ? premiseByType[leg.pointType] : null;
        if (premise) {
            premiseLegIds.add(id);
            legTypeById.set(id, leg.pointType);
        }
        for (const [typeId, p] of Object.entries(premiseByType)) {
            if (leg.pointType === p.confirmTypeId) confirmLegIdsByType.get(typeId).add(id);
        }
    });
    return { premiseLegIds, legTypeById, confirmLegIdsByType };
}

/**
 * 前提腿让位判定（纯函数）：该腿是否带前提 ∧ 它的确认腿已对这一票发过信号（被门拒也算——「触发是触发、过滤是过滤」，
 * 确认腿拒过的票不从早买侧门再进；成交过的票已持仓走不到买评估）。
 * @param {string} legId 本次触发的腿 id
 * @param {string} tokenAddress
 * @param {{premiseLegIds:Set, legTypeById:Map, confirmLegIdsByType:Map}} legIds resolvePremiseLegIds 产物
 * @param {Object} premiseByType 类型 id→{confirmTypeId,…}
 * @param {(legId:string)=>number} triggerCountOf 该票某腿的已发射信号数
 * @returns {string|null} 让位时的确认腿 id（不让位=null）
 */
function premiseLegYields(legId, tokenAddress, legIds, premiseByType, triggerCountOf) {
    const typeId = legIds.legTypeById.get(legId);
    if (!typeId) return null;
    // confirmLegIdsByType 以「带前提的类型」为键（= 它的确认腿 id 集）
    const confirmLegs = legIds.confirmLegIdsByType.get(typeId);
    if (!confirmLegs) return null;
    for (const id of confirmLegs) {
        if (triggerCountOf(id) > 0) return id;
    }
    return null;
}

/** 时限已过：严格大于——时限当刻先判确认（= 时限的 tick 仍可确认；tick 时间戳整秒时 = 「时限之后第一笔 tick 离场」） */
function premiseOverdue(premise, nowMs) {
    return !!premise && !premise.confirmed
        && typeof nowMs === 'number' && Number.isFinite(nowMs)
        && nowMs > premise.sinceMs + premise.timeoutMs;
}

const _evaluator = new ConditionEvaluator();

/**
 * 前提条件求值器（每个引擎实例一个；判据 AST 按 confirmTypeId + confirmCondition 覆盖缓存，不每次重解析）。
 * holds(confirmTypeId, factors, confirmCondition?)：前提条件在该因子表上是否成立。提供了 confirmCondition
 * 则用覆盖判据（注册表 premise.confirmCondition），否则回落 confirmType 的判据。评估异常 / 找不到类型 = false
 *（= 未确认——时限到了照常离场，宁走不冒充；与 classifyPointType「评估异常=不命中」同向）。判据本身的合法性由启动防线保证。
 */
function createPremiseEvaluator(registry) {
    const asts = new Map();
    return {
        holds(confirmTypeId, factors, confirmCondition = null) {
            if (!factors) return false;
            const override = typeof confirmCondition === 'string' && confirmCondition ? confirmCondition : null;
            const key = `${confirmTypeId}\u0000${override || ''}`;
            let ent = asts.get(key);
            if (ent === undefined) {
                let cond = override;
                if (!cond) {
                    const t = (registry || []).find((x) => x && x.id === confirmTypeId);
                    cond = (t && typeof t.condition === 'string' && t.condition) ? t.condition : null;
                }
                ent = cond ? { ast: _evaluator.parseCondition(cond) } : null;
                asts.set(key, ent);
            }
            if (!ent) return false;
            try {
                return _evaluator.evaluate(ent.ast, factors) === true;
            } catch (_e) {
                return false;
            }
        },
    };
}

module.exports = {
    PREMISE_KEYS,
    PREMISE_OPTIONAL_KEYS,
    PREMISE_FAIL_FACTOR,
    isPremiseFailLeg,
    PREMISE_MAX_TIMEOUT_SEC,
    normalizePremise,
    assertRegistryPremisesValid,
    resolvePremiseByType,
    resolveEnginePremise,
    resolvePremiseLegIds,
    premiseLegYields,
    premiseOverdue,
    createPremiseEvaluator,
};
