/**
 * 卖出点位类型辨别（sellPointType / SPT2，2026-11-29 用户裁定「也给卖出制定一个 point Type……
 * 对卖出的信号进行分类，分类之后再对应不同的门控」）——卖信号链路三层的②判断层，
 * 与买入侧 point-type-router.js 逐项同形：
 *
 *   ① 卖出触发层——卖腿 condition（策略包）决定是否触发；
 *   ② 判断层——同一份卖出时刻因子表归类「卖出点位类型」，类型 policy 即本信号的门激活集；
 *   ③ 卖出过滤门层——每个卖信号恒算全部门（core/sell-gate-layer.js），未激活的门算了只展示不拦。
 *
 * 三层分开优化（用户裁定「触发是触发，point Type 分类是分类，门控是门控」）：触发改策略包
 * 卖腿、分类改本注册表阶梯、门控改类型 policy 或门判据——互不牵连。**门控配置不进策略
 * 实体**：策略包里的卖腿只有触发条件，不绑定类型。无包级模块键（用户裁定「代码侧注册表
 * 恒生效」）：卖出类型不依赖 modules 声明，策略包零改动。
 *
 * SPT2＝按**市值区间**五档（2026-11-29 用户裁定「由基于『自己盈利多少』改为不同的市值区间……
 * 因子表达式使用 BNB 市值，但是备注中补充一下美元市值」）：
 *
 *   档位     判据（FA marketCap，BNB）   ≈美元（745 USD/BNB，只作备注）   门控
 *   超高     >= 27                       >= $20.1K   基本确认金狗         famous+聪明钱+机器在场门拦 + 强下跌趋势（30s·30%）
 *   高       >= 13.4                     $10K~$20K   已经大涨             同上 + 强下跌趋势（30s·20%）
 *   中等     >= 8.1                      $6K~$10K    小涨幅               只被 famous 在场拦
 *   低       >= 6                        $4.5K~$6K   尚未脱离地面         不被在场门拦
 *   地板     兜底（< 6 或市值不可得）      < $4.5K    接近发行价           不被在场门拦
 *
 * 低位回涨门与泵失衡臂默认拦门五档全激活（用户裁定）——它们不是「大户在场」类门：低位回涨=
 * 「这是买点不卖」，且只可能在地板/低市值档命中。
 *
 * 第六门「强下跌趋势」（T265 续，2026-11-30 用户裁定「给高市值增加一个『强下跌趋势』的因子门，
 * 如果这个门检测到下跌趋势不够，那么就把这个信号过滤掉。还是维持 信号触发是触发，过滤是
 * 过滤的原则」）：policy.strongDowntrend = {minLegSec, minDepthPct}（本类型的下跌强度线）——
 * 下跌止损腿（condition 引用 fallLegSec）的卖信号须 `fallLegSec >= minLegSec ∧ fallLegDepthPct >=
 * minDepthPct` 才放行，不够强就过滤（判据在 core/sell-gate-layer.js）。现行初值：高市值 30s·20%、
 * 超高市值 30s·30%（用户原话里的三条强度线 30s·20%/25%/30%——中等/低/地板未设=不激活，下跌止损
 * 照 15s·15% 触发即放行）；线值是待调初值，由用户看回测数据后逐档调整。
 *
 * 线的依据（集合 090d2d6d：382 张成交票 / 725 条卖信号，全档交易台账 T261）：
 *   - 入场市值 p5~p95 = 6.0~9.1（中位 7.5）→ 入场基本落在「低市值」档；6.0 以下 = 跌回发行价
 *     附近（flap 发行市值 5.546 BNB、four.meme 4.496 BNB）；
 *   - 晋级概率：到 27 的票 84% 最终 ≥ 6× 发行（+500%，金狗线）；到 20 的 55%；到 13.4 的票
 *     64% 最终 ≥ 3× 发行（到 10 的只有 35%）——27=「基本确认」，33.3（恰 6×）才是「已确认」；
 *   - 8.1 / 13.4 / 27 是现行卖腿已有的市值线，口径统一。
 *
 * SPT1（T260 初版，按浮盈 / 现价较发行价四类，与旧链逐位等价的最小切分）已被本案取代：
 * 实验配置 famousHold.minProfitPct / almostLaunchPct 自 SPT2 起**不再参与卖出门控**（只留在
 * 归一化与旧 info 里）。这是行为变更而非重构——按「门效果必须引擎 A/B」验收。
 *
 * 每类型带 `active` 布尔；实验级覆盖 config.sellPointTypes.active = {类型 id: 布尔}（T242 对应物：
 * resolveSellPointTypeOverride / effectiveSellPointTypeActive；normal 兜底不可停用）。未激活
 * 类型 = 分类跳过，信号回落后续类型——注意这会改变其信号的门控（落到后续类型的 policy），
 * 是按类型做 A/B 的杠杆，不是纯留痕开关。
 */
'use strict';

const { ConditionEvaluator } = require('../strategies/ConditionEvaluator');

const SELL_POINT_TYPE_VERSION = 'SPT2'; // SPT2=市值五档（2026-11-29 用户裁定）；SPT1=浮盈/发行价四类（T260 初版）

/** 五档市值线（BNB 市值 = FA `marketCap` = 现价 BNB × totalSupply，T84 量纲；改线须同步台账 T261） */
const SELL_CAP_LINES = Object.freeze({
    ultraCapBnb: 27,   // 超高：到线的票 84% 最终 ≥ 6× 发行
    highCapBnb: 13.4,  // 高：到线的票 64% 最终 ≥ 3× 发行
    midCapBnb: 8.1,    // 中等：入场市值 p75（8.16）附近；现行卖腿 P11 族市值线
    lowCapBnb: 6.0,    // 低：入场市值 p5（6.01）；flap 发行市值 +8%
});

/** 美元备注换算率（T84 换算率 745 USD/BNB）——**只用于展示备注**，判据一律 BNB 市值 */
const SELL_CAP_USD_PER_BNB = 745;

/** BNB 市值 → 美元备注（一位小数、去尾零） */
function sellCapUsdNote(bnb) {
    const k = Math.round(bnb * SELL_CAP_USD_PER_BNB / 100) / 10;
    return `$${k}K`;
}

/** policy 值域白名单（维度=卖出过滤门的实验级配置段名；仅 'skip'=本类型不激活该门；
 *  未列出的门 = 激活。改值域此处+头注同步）。
 *  例外：strongDowntrend 是对象维度 {minLegSec>0, minDepthPct>0}（本类型的下跌强度线；在场=激活
 *  第六门、缺席=不激活）——形状由 assertSellPointTypesValid 单独校验，不进本白名单。 */
const SELL_POLICY_VALUE_DOMAIN = {
    famousHold: ['skip'],
    smartHold: ['skip'],
    machineHold: ['skip'],
    recoveryHold: ['skip'],
    pumpArmHold: ['skip'],
};

/** 第六门「强下跌趋势」各类型强度线初值（T265 续；待用户按回测数据逐档调整）：
 *  下跌止损腿的卖信号须 腿龄 ≥ minLegSec ∧ 腿内跌幅 ≥ minDepthPct 才放行 */
const STRONG_DOWNTREND_LINES = Object.freeze({
    ultra_cap: Object.freeze({ minLegSec: 30, minDepthPct: 30 }),
    high_cap: Object.freeze({ minLegSec: 30, minDepthPct: 20 }),
});

/** 「不被大户在场门拦」policy（低 / 地板两档共用语义；各自独立字面量防共享引用） */
const NO_PRESENCE_HOLD = () => ({ famousHold: 'skip', smartHold: 'skip', machineHold: 'skip' });

/**
 * 类型注册表（有序=优先级阶梯，首匹配胜出；normal 兜底恒在末位）。
 * condition 读注册表市值线；每条带 note（美元备注，随分类产物落 metadata.sellPointType.note）。
 */
const SELL_POINT_TYPES = [
    {
        id: 'ultra_cap',
        active: true,
        label: '超高市值（基本确认金狗）',
        condition: () => `marketCap >= ${SELL_CAP_LINES.ultraCapBnb}`,
        note: `≥ ${SELL_CAP_LINES.ultraCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.ultraCapBnb)}`,
        // 全门激活（未列出的维度 = 该门激活）+ 强下跌趋势门（下跌止损信号须 ≥30s ∧ ≥30%）
        policy: { strongDowntrend: STRONG_DOWNTREND_LINES.ultra_cap },
    },
    {
        id: 'high_cap',
        active: true,
        label: '高市值（已经大涨）',
        condition: () => `marketCap >= ${SELL_CAP_LINES.highCapBnb}`,
        note: `${SELL_CAP_LINES.highCapBnb} ~ ${SELL_CAP_LINES.ultraCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.highCapBnb)} ~ ${sellCapUsdNote(SELL_CAP_LINES.ultraCapBnb)}`,
        // 全门激活 + 强下跌趋势门（下跌止损信号须 ≥30s ∧ ≥20%）
        policy: { strongDowntrend: STRONG_DOWNTREND_LINES.high_cap },
    },
    {
        id: 'mid_cap',
        active: true,
        label: '中等市值（小涨幅）',
        condition: () => `marketCap >= ${SELL_CAP_LINES.midCapBnb}`,
        note: `${SELL_CAP_LINES.midCapBnb} ~ ${SELL_CAP_LINES.highCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.midCapBnb)} ~ ${sellCapUsdNote(SELL_CAP_LINES.highCapBnb)}`,
        // 只被 famous 在场拦（用户裁定「中等市值只被 famous 临近买入 block」）
        policy: { smartHold: 'skip', machineHold: 'skip' },
    },
    {
        id: 'low_cap',
        active: true,
        label: '低市值（尚未脱离地面）',
        condition: () => `marketCap >= ${SELL_CAP_LINES.lowCapBnb}`,
        note: `${SELL_CAP_LINES.lowCapBnb} ~ ${SELL_CAP_LINES.midCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.lowCapBnb)} ~ ${sellCapUsdNote(SELL_CAP_LINES.midCapBnb)}`,
        policy: NO_PRESENCE_HOLD(),
    },
    {
        id: 'normal',
        active: true,
        label: '地板市值（接近发行价）',
        condition: null,
        // 兜底：低于低市值线，或 marketCap 不可得（totalSupply 缺失 → 0 / null）——
        // 条件表达式对 0 / null 比较恒假，自然落本档，不受在场门拦（fail-open 方向与原 pp 尺一致）
        note: `< ${SELL_CAP_LINES.lowCapBnb} BNB ≈ ${sellCapUsdNote(SELL_CAP_LINES.lowCapBnb)} 以下（或市值不可得）`,
        policy: NO_PRESENCE_HOLD(),
    },
];

/** 类型判据文本（注册表市值线代入后的表达式原文；normal=null）——web 注册表接口与 AST 缓存键共用 */
function sellPointTypeConditionText(type) {
    if (!type || type.condition == null) return null;
    const text = type.condition();
    return typeof text === 'string' ? text : null;
}

// ── 内部：condition 一次性解析缓存（evaluator 无缓存，模块级 Map 防每信号重解析）──
const _evaluator = new ConditionEvaluator();
const _astCache = new Map();
function _astOf(type) {
    const text = sellPointTypeConditionText(type);
    let ast = _astCache.get(text);
    if (ast === undefined) {
        ast = _evaluator.parseCondition(text);
        _astCache.set(text, ast);
    }
    return ast;
}

// condition 引用因子提取（快照用——标识符 token ∩ 传入因子键集）
const _refCache = new Map();
function _refsOf(type) {
    let refs = _refCache.get(type.id);
    if (refs === undefined) {
        const text = sellPointTypeConditionText(type) || '';
        refs = [...new Set((text.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [])
            .filter((t) => !['AND', 'OR', 'IS', 'NOT', 'NULL'].includes(t)))];
        _refCache.set(type.id, refs);
    }
    return refs;
}

/**
 * 启动防线（三防线同款）：全类型 condition 跑 validateCondition——未知因子/语法 throw
 * 拒启（绝不静默恒真/恒假）。引擎 _initFactorSellFilter 在卖出过滤启用时调用。
 * @param {Iterable<string>} factorKeys - FA getFactorKeys() 产物
 */
function assertSellPointTypesValid(factorKeys) {
    const known = new Set(factorKeys);
    for (const type of SELL_POINT_TYPES) {
        if (typeof type.active !== 'boolean') {
            throw new Error(`[sellPointType] 类型 ${type.id} 缺 active 布尔字段`);
        }
        if (typeof type.note !== 'string' || !type.note) {
            throw new Error(`[sellPointType] 类型 ${type.id} 缺 note（美元备注——用户裁定「备注中补充美元市值」）`);
        }
        if (type.condition == null) continue;
        const ast = _astOf(type);
        const v = _evaluator.validateCondition(ast, known);
        if (v && v.valid === false) {
            throw new Error(`[sellPointType] 类型 ${type.id} condition 非法：${(v.errors || []).join('；')}`);
        }
        for (const dim of Object.keys(type.policy)) {
            if (dim === 'strongDowntrend') {
                // 对象维度（第六门强度线）：两键皆正数——非法线静默生效=门形同虚设或恒拦，拒启
                const v = type.policy[dim];
                if (!v || typeof v !== 'object' || Array.isArray(v)
                    || !(typeof v.minLegSec === 'number' && Number.isFinite(v.minLegSec) && v.minLegSec > 0)
                    || !(typeof v.minDepthPct === 'number' && Number.isFinite(v.minDepthPct) && v.minDepthPct > 0)) {
                    throw new Error(`[sellPointType] 类型 ${type.id} policy.strongDowntrend 非法：须为 {minLegSec>0, minDepthPct>0}，实际 ${JSON.stringify(v)}`);
                }
                continue;
            }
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
 *   @returns {{type:string,label:string,policy:Object,version:string,snapshot:Object,note:string}|
 *            null} null=不可达（normal 兜底恒在；仅当调用方传入停用 normal 的手构激活表时
 *            出现——引擎侧 resolveSellPointTypeOverride 拒绝该形状）。
 */
function classifySellPointType(factorResults, opts = {}) {
    const activeById = opts.activeById || null;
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
                hit = _evaluator.evaluate(_astOf(type), f) === true;
            } catch (_e) {
                hit = false; // 评估异常=不命中（宁走后续类型/normal 不误配门控——fail-safe 方向）
            }
        }
        if (hit) {
            for (const k of _refsOf(type)) {
                if (k in f) snapshot[k] = f[k];
            }
            return {
                type: type.id,
                label: type.label,
                policy: type.policy,
                version: SELL_POINT_TYPE_VERSION,
                snapshot,
                note: type.note,
            };
        }
    }
    return null; // 不可达（normal 兜底恒 active——resolveSellPointTypeOverride 拒绝停用 normal）
}

module.exports = {
    SELL_POINT_TYPE_VERSION,
    SELL_CAP_LINES,
    SELL_CAP_USD_PER_BNB,
    SELL_POLICY_VALUE_DOMAIN,
    STRONG_DOWNTREND_LINES,
    SELL_POINT_TYPES,
    sellCapUsdNote,
    sellPointTypeConditionText,
    classifySellPointType,
    assertSellPointTypesValid,
    resolveSellPointTypeOverride,
    effectiveSellPointTypeActive,
};
