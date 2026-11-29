/**
 * 卖出点位类型辨别（sellPointType / SPT1，2026-11-29 用户裁定「也给卖出制定一个 point Type……
 * 对卖出的信号进行分类，分类之后再对应不同的门控」）——卖信号链路三层的②判断层，
 * 与买入侧 point-type-router.js 逐项同形：
 *
 *   ① 卖出触发层——卖腿 condition（策略包）决定是否触发；
 *   ② 判断层——同一份卖出时刻因子表归类「卖出点位类型」，类型 policy 即本信号的门激活集；
 *   ③ 卖出过滤门层——每个卖信号恒算全部门（core/sell-gate-layer.js），未激活的门算了只展示不拦。
 *
 * 三层分开优化（用户裁定「触发是触发，point Type 分类是分类，门控是门控」）：触发改策略包
 * 卖腿、分类改本注册表阶梯、门控改类型 policy 或门判据——互不牵连。**门控配置不进策略
 * 实体**：策略包里的卖腿只有触发条件，不绑定类型。
 *
 * 与买入侧的两处刻意差别：
 *   - 无包级模块键（用户裁定「代码侧注册表恒生效」）：卖出类型不依赖 modules 声明，策略包
 *     零改动、存量实验行为逐位等价——未声明的包若走另一套路径，等于把「漏升包=静默换路径」
 *     的风险引进卖出侧；
 *   - 判据阈值参数化：大幅盈利线 / 已拉离发行价线沿用实验级 fourmemeWs.factorSellFilter.
 *     famousHold 的 minProfitPct / almostLaunchPct（SPT1 四类的前两类并集 = 旧链管辖范围
 *     「浮盈 ≥ minProfitPct ∨ 现价较发行价 ≥ almostLaunchPct」，后两类 = 管辖外——逐位等价
 *     的前提），分类线与门层管辖线恒同源，不产生第二个真相源。
 *
 * SPT1 初版=用户裁定「最小切分四类」：桶线全部沿用现行管辖线，不引入新线；以后按数据加桶、
 * 逐桶调门（T244 活跃度三类型「只拆分类、零行为变化」先例）。
 *
 * 每类型带 `active` 布尔；实验级覆盖 config.sellPointTypes.active = {类型 id: 布尔}（T242 对应物：
 * resolveSellPointTypeOverride / effectiveSellPointTypeActive；normal 兜底不可停用）。未激活
 * 类型 = 分类跳过，信号回落后续类型——注意这会改变其信号的门控（落到后续类型的 policy），
 * 是按类型做 A/B 的杠杆，不是纯留痕开关。
 */
'use strict';

const { ConditionEvaluator } = require('../strategies/ConditionEvaluator');

const SELL_POINT_TYPE_VERSION = 'SPT1'; // SPT1=初版四类阶梯（2026-11-29 用户裁定「最小切分四类」）

/** 判据阈值缺省——与 core/factor-sell-filter FACTOR_SELL_FILTER_DEFAULTS 的 minProfitPct /
 *  almostLaunchPct 同值（运行时由实验级配置传入；单测锁两者相等） */
const SELL_POINT_TYPE_DEFAULT_THRESHOLDS = Object.freeze({ minProfitPct: 50, almostLaunchPct: 10 });

/** policy 值域白名单（维度=卖出过滤门的实验级配置段名；仅 'skip'=本类型不激活该门；
 *  未列出的门 = 激活。改值域此处+头注同步） */
const SELL_POLICY_VALUE_DOMAIN = {
    famousHold: ['skip'],
    smartHold: ['skip'],
    machineHold: ['skip'],
    recoveryHold: ['skip'],
    pumpArmHold: ['skip'],
};

/**
 * 类型注册表（有序=优先级阶梯，首匹配胜出；normal 兜底恒在末位）。
 * condition 为阈值参数化的判据模板（t = {minProfitPct, almostLaunchPct}）；normal 为 null。
 */
const SELL_POINT_TYPES = [
    {
        id: 'big_profit',
        active: true,
        label: '大幅盈利状态',
        condition: (t) => `profitPercent >= ${t.minProfitPct}`,
        // 全门激活（未列出的维度 = 该门激活）
        policy: {},
    },
    {
        id: 'above_launch',
        active: true,
        label: '已拉离发行价·未达大幅盈利',
        // T219 第二把尺：价格已经拉起来了，不管浮盈——famous/聪明钱/机器门照管
        condition: (t) => `currentVsLaunchPct >= ${t.almostLaunchPct}`,
        policy: {},
    },
    {
        id: 'break_even_near_launch',
        active: true,
        label: '小幅盈利·贴近发行价（刚回本）',
        condition: () => 'profitPercent >= 0',
        policy: { famousHold: 'skip', smartHold: 'skip', machineHold: 'skip' },
    },
    {
        id: 'normal',
        active: true,
        label: '浮亏·贴近或破发',
        condition: null,
        policy: { famousHold: 'skip', smartHold: 'skip', machineHold: 'skip' },
    },
];

/** 类型判据文本（阈值代入后的表达式原文；normal=null）——web 注册表接口与 AST 缓存键共用 */
function sellPointTypeConditionText(type, thresholds) {
    if (!type || type.condition == null) return null;
    const t = { ...SELL_POINT_TYPE_DEFAULT_THRESHOLDS, ...(thresholds || {}) };
    const text = type.condition(t);
    return typeof text === 'string' ? text : null;
}

// ── 内部：condition 一次性解析缓存（evaluator 无缓存，模块级 Map 防每信号重解析；
//    键=判据文本——阈值随实验级配置变，文本变即另建 AST）──
const _evaluator = new ConditionEvaluator();
const _astCache = new Map();
function _astOf(type, thresholds) {
    const text = sellPointTypeConditionText(type, thresholds);
    let ast = _astCache.get(text);
    if (ast === undefined) {
        ast = _evaluator.parseCondition(text);
        _astCache.set(text, ast);
    }
    return ast;
}

// condition 引用因子提取（快照用——标识符 token ∩ 传入因子键集；阈值只改数字不改因子名）
const _refCache = new Map();
function _refsOf(type) {
    let refs = _refCache.get(type.id);
    if (refs === undefined) {
        const text = sellPointTypeConditionText(type, SELL_POINT_TYPE_DEFAULT_THRESHOLDS) || '';
        refs = [...new Set((text.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [])
            .filter((t) => !['AND', 'OR', 'IS', 'NOT', 'NULL'].includes(t)))];
        _refCache.set(type.id, refs);
    }
    return refs;
}

/**
 * 启动防线（三防线同款）：全类型 condition 跑 validateCondition——未知因子/语法 throw
 * 拒启（绝不静默恒真/恒假）。引擎 _initFactorSellFilter 在卖出过滤启用时调用
 * （缺省阈值版判据——阈值只改数字，因子名与语法不随阈值变）。
 * @param {Iterable<string>} factorKeys - FA getFactorKeys() 产物
 */
function assertSellPointTypesValid(factorKeys) {
    const known = new Set(factorKeys);
    for (const type of SELL_POINT_TYPES) {
        if (typeof type.active !== 'boolean') {
            throw new Error(`[sellPointType] 类型 ${type.id} 缺 active 布尔字段`);
        }
        if (type.condition == null) continue;
        const ast = _astOf(type, SELL_POINT_TYPE_DEFAULT_THRESHOLDS);
        const v = _evaluator.validateCondition(ast, known);
        if (v && v.valid === false) {
            throw new Error(`[sellPointType] 类型 ${type.id} condition 非法：${(v.errors || []).join('；')}`);
        }
        for (const dim of Object.keys(type.policy)) {
            if (!SELL_POLICY_VALUE_DOMAIN[dim]) {
                throw new Error(`[sellPointType] 类型 ${type.id} policy 携带未知维度 ${dim}`);
            }
            if (!SELL_POLICY_VALUE_DOMAIN[dim].includes(type.policy[dim])) {
                throw new Error(`[sellPointType] 类型 ${type.id} policy.${dim} 非法值 "${type.policy[dim]}"（可用：${SELL_POLICY_VALUE_DOMAIN[dim].join('/')}）`);
            }
        }
    }
    if (SELL_POINT_TYPES[SELL_POINT_TYPES.length - 1].id !== 'normal') {
        throw new Error('[sellPointType] normal 兜底类型必须位于阶梯末位');
    }
}

/**
 * 实验级激活覆盖解析（纯函数；引擎 _resolveStrategyPack 调用，启动防线同款 throw
 * 拒启——脏覆盖静默生效=实验跑的不是所配的类型集）。T242 resolvePointTypeOverride 的
 * 卖出侧对应物。
 * @param {*} cfgSellPointTypes - 实验 config.sellPointTypes（undefined/null = 无覆盖段）
 * @returns {Object|null} null=无覆盖段；否则=覆盖表 {类型 id: 布尔}（仅实验列出的键）
 * @throws {Error} 形状非法 / 未知键 / 未知类型 id / 非布尔 / normal 停用 / 空覆盖
 */
function resolveSellPointTypeOverride(cfgSellPointTypes) {
    if (cfgSellPointTypes === undefined || cfgSellPointTypes === null) return null;
    if (typeof cfgSellPointTypes !== 'object' || Array.isArray(cfgSellPointTypes)) {
        throw new Error('[sellPointType] 实验 config.sellPointTypes 须为对象 {active: {类型 id: 布尔}}');
    }
    const unknownKeys = Object.keys(cfgSellPointTypes).filter((k) => k !== 'active');
    if (unknownKeys.length > 0) {
        throw new Error(`[sellPointType] 实验 config.sellPointTypes 携带未知键 ${unknownKeys.join('/')}（仅支持 active）`);
    }
    const active = cfgSellPointTypes.active;
    if (!active || typeof active !== 'object' || Array.isArray(active)) {
        throw new Error('[sellPointType] 实验 config.sellPointTypes.active 须为对象 {类型 id: 布尔}');
    }
    const ids = Object.keys(active);
    if (ids.length === 0) {
        throw new Error('[sellPointType] 实验 config.sellPointTypes.active 为空（无覆盖请删除该段）');
    }
    const known = SELL_POINT_TYPES.map((t) => t.id);
    for (const id of ids) {
        if (!known.includes(id)) {
            throw new Error(`[sellPointType] 实验 config.sellPointTypes.active 未知类型 "${id}"（可用：${known.join('/')}）`);
        }
        if (typeof active[id] !== 'boolean') {
            throw new Error(`[sellPointType] 实验 config.sellPointTypes.active.${id} 须为布尔，实际 ${JSON.stringify(active[id])}`);
        }
    }
    if (active.normal === false) {
        throw new Error('[sellPointType] normal 兜底类型不可停用——未命中任何类型的卖出信号恒走 normal，'
            + '停用只会丢分类留痕（要停的是各类型时 normal 恒保留）');
    }
    return { ...active };
}

/**
 * 有效激活表（纯函数）：注册表缺省 ∪ 实验覆盖 → 全注册表类型的布尔表。
 * @param {Object|null} override - resolveSellPointTypeOverride 产物
 * @returns {Object} {类型 id: 布尔}（注册表每个类型恰一键）
 */
function effectiveSellPointTypeActive(override) {
    const out = {};
    for (const type of SELL_POINT_TYPES) {
        out[type.id] = override && Object.prototype.hasOwnProperty.call(override, type.id)
            ? override[type.id] === true
            : type.active !== false;
    }
    return out;
}

/**
 * 卖出点位类型分类（纯函数，卖出评估时刻 FA 因子表求值——回测/虚拟/live 三态同源）。
 *   @param {Object} factorResults - 卖出评估时刻 FA 因子表（与卖腿条件同一张表）
 *   @param {Object} [opts]
 *   @param {Object|null} [opts.activeById] - 有效激活表（effectiveSellPointTypeActive 产物；
 *          省略=注册表缺省）
 *   @param {{minProfitPct:number, almostLaunchPct:number}} [opts.thresholds] - 判据阈值
 *          （实验级 factorSellFilter.famousHold；缺省=50/10）
 *   @returns {{type:string,label:string,policy:Object,version:string,snapshot:Object,
 *             thresholds?:{minProfitPct:number,almostLaunchPct:number}}|null}
 *            thresholds 仅在非缺省时附带（信号页注记「本实验阈值」用）。
 *            null=不可达（normal 兜底恒在；仅当调用方传入停用 normal 的手构激活表时出现——
 *            引擎侧 resolveSellPointTypeOverride 拒绝该形状）。
 */
function classifySellPointType(factorResults, opts = {}) {
    const activeById = opts.activeById || null;
    const thresholds = { ...SELL_POINT_TYPE_DEFAULT_THRESHOLDS, ...(opts.thresholds || {}) };
    const f = factorResults || {};
    for (const type of SELL_POINT_TYPES) {
        const active = activeById && Object.prototype.hasOwnProperty.call(activeById, type.id)
            ? activeById[type.id] === true
            : type.active !== false;
        if (!active) continue; // 未激活类型（注册表 active:false / 实验级停用）：不分类不生效
        const snapshot = {};
        let hit = true;
        if (type.condition != null) {
            try {
                hit = _evaluator.evaluate(_astOf(type, thresholds), f) === true;
            } catch (_e) {
                hit = false; // 评估异常=不命中（宁走后续类型/normal 不误配门控——fail-safe 方向）
            }
        }
        if (hit) {
            for (const k of _refsOf(type)) {
                if (k in f) snapshot[k] = f[k];
            }
            const nonDefault = thresholds.minProfitPct !== SELL_POINT_TYPE_DEFAULT_THRESHOLDS.minProfitPct
                || thresholds.almostLaunchPct !== SELL_POINT_TYPE_DEFAULT_THRESHOLDS.almostLaunchPct;
            return {
                type: type.id,
                label: type.label,
                policy: type.policy,
                version: SELL_POINT_TYPE_VERSION,
                snapshot,
                ...(nonDefault ? { thresholds: { minProfitPct: thresholds.minProfitPct, almostLaunchPct: thresholds.almostLaunchPct } } : {}),
            };
        }
    }
    return null; // 不可达（normal 兜底恒 active——resolveSellPointTypeOverride 拒绝停用 normal）
}

module.exports = {
    SELL_POINT_TYPE_VERSION,
    SELL_POINT_TYPE_DEFAULT_THRESHOLDS,
    SELL_POLICY_VALUE_DOMAIN,
    SELL_POINT_TYPES,
    sellPointTypeConditionText,
    classifySellPointType,
    assertSellPointTypesValid,
    resolveSellPointTypeOverride,
    effectiveSellPointTypeActive,
};
