/**
 * 策略引擎
 *
 * 管理基于因子的交易策略
 * 评估策略条件并选择最优策略
 */

const { ConditionEvaluator } = require('./ConditionEvaluator');

/**
 * 卡牌张数归一化（迁自 rich-js 卡牌仓位机制）
 * 正整数张数；卖腿额外接受 'all'（全清）；其余（含买腿 'all'、0/负/小数/空串）→ null=旧语义。
 * UI number/text 输入天然是字符串，'8' 归一为 8。
 * @param {*} raw - 配置原始值
 * @param {string} action - 'buy' | 'sell'
 * @returns {number|'all'|null}
 */
function normalizeCards(raw, action) {
    if (typeof raw === 'string') {
        const s = raw.trim().toLowerCase();
        if (s === 'all' && action === 'sell') return 'all';
        const n = Number(s);
        return Number.isInteger(n) && n > 0 ? n : null;
    }
    if (typeof raw === 'number') {
        return Number.isInteger(raw) && raw > 0 ? raw : null;
    }
    return null;
}

/**
 * 卖腿确认去抖段归一化（T109 2026-11-03 0x89e4 flap 止损臂案；T263 2026-11-29 起
 * 段是卖腿去抖的唯一载体——引擎级缺省已退役，整腿口径见 normalizeSellLegDebounce）：
 * 形状：plain object，键白名单 {minTicks, debounceMs, maxWaitMs, byType}，值为数值
 * （UI 字符串归 Number）；null/undefined 值键剔除。空段 {} / null → normalized=null。
 * byType（T265 续二 2026-11-30 用户「卖早了，市值中等，debounce 需要久一点」）= 按卖出点位
 * 类型的确认窗覆盖 `{类型 id: {debounceMs, minTicks, maxWaitMs}}`——某类型的卖信号用该类型的
 * 三键，其余类型用基础三键（引擎 touch 时按本信号卖出点位类型取，resolveSellLegDebounce）。
 * 本函数只做**段内**形状/值域归一（三键是否齐全由 normalizeSellLegDebounce 判）。
 * 非法形状/未知键/越界值 → error 字符串（loadStrategies throw 拒启 /
 * StrategyLibraryService.validateLegs 400，与 buyPhase T100 同款 fail-fast：
 * 配置错误显式报错优于静默忽略）。
 * @param {*} raw - 腿配置原始值
 * @returns {{normalized: Object|null, error: string|null}}
 */
function normalizeSellDebounce(raw) {
    if (raw == null) return { normalized: null, error: null };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { normalized: null, error: `sellDebounce 必须是对象（键：minTicks/debounceMs/maxWaitMs），实际 ${JSON.stringify(raw)}` };
    }
    // [下限, 上限, 须整数]：minTicks 证据门 0-1000；两时长 0-600000ms（10min）
    const LIMITS = {
        minTicks: [0, 1000, true],
        debounceMs: [0, 600000, false],
        maxWaitMs: [0, 600000, false],
    };
    const out = {};
    for (const k of Object.keys(raw)) {
        if (k === 'byType') {
            const bt = normalizeSellDebounceByType(raw.byType);
            if (bt.error) return { normalized: null, error: bt.error };
            if (bt.normalized) out.byType = bt.normalized;
            continue;
        }
        const lim = LIMITS[k];
        if (!lim) {
            return { normalized: null, error: `sellDebounce 未知键 "${k}"（仅支持 minTicks/debounceMs/maxWaitMs/byType）` };
        }
        const v = raw[k];
        if (v == null) continue; // 显式 null/undefined=值键剔除（段内缺键）
        const n = Number(v);
        const [lo, hi, intOnly] = lim;
        if (!Number.isFinite(n) || n < lo || n > hi || (intOnly && !Number.isInteger(n))) {
            return { normalized: null, error: `sellDebounce.${k} 非法值 ${JSON.stringify(v)}（须${intOnly ? '整数' : '数值'} ∈ [${lo}, ${hi}]）` };
        }
        out[k] = n;
    }
    return { normalized: Object.keys(out).length > 0 ? out : null, error: null };
}

/** 卖腿去抖段三键（顺序即报错/展示序） */
const SELL_DEBOUNCE_KEYS = ['debounceMs', 'minTicks', 'maxWaitMs'];

/**
 * sellDebounce.byType 归一化（T265 续二）：{卖出点位类型 id: 三键}——键须为卖出点位类型注册表内的
 * 类型 id；每条三键齐全且 debounceMs > 0（覆盖条目必须是完整确认窗，不做逐键合并——写了就须自洽）；
 * 未知键 / 未知类型 / 缺键 / 越界 → error（loadStrategies 拒启 / validateLegs 400）。
 * @param {*} raw - sellDebounce.byType 原始值
 * @returns {{normalized: Object|null, error: string|null}}
 */
function normalizeSellDebounceByType(raw) {
    if (raw == null) return { normalized: null, error: null };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { normalized: null, error: `sellDebounce.byType 必须是对象 {卖出点位类型 id: {debounceMs,minTicks,maxWaitMs}}，实际 ${JSON.stringify(raw)}` };
    }
    const { SELL_POINT_TYPES } = require('../market-analysis/sell-point-type-router');
    const known = SELL_POINT_TYPES.map((t) => t.id);
    const LIMITS = { minTicks: [0, 1000, true], debounceMs: [0, 600000, false], maxWaitMs: [0, 600000, false] };
    const out = {};
    for (const id of Object.keys(raw)) {
        const entry = raw[id];
        if (!known.includes(id)) {
            return { normalized: null, error: `sellDebounce.byType 未知卖出点位类型 "${id}"（可用：${known.join('/')}）` };
        }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            return { normalized: null, error: `sellDebounce.byType.${id} 必须是对象 {debounceMs,minTicks,maxWaitMs}，实际 ${JSON.stringify(entry)}` };
        }
        const missing = SELL_DEBOUNCE_KEYS.filter((k) => entry[k] == null);
        if (missing.length > 0) {
            return { normalized: null, error: `sellDebounce.byType.${id} 三键须齐全（覆盖条目是完整确认窗），缺：${missing.join('/')}` };
        }
        if (!(Number(entry.debounceMs) > 0)) {
            return { normalized: null, error: `sellDebounce.byType.${id}.debounceMs=${entry.debounceMs}（确认窗冻结时间须 >0）` };
        }
        const o = {};
        for (const k of Object.keys(entry)) {
            const lim = LIMITS[k];
            if (!lim) {
                return { normalized: null, error: `sellDebounce.byType.${id} 未知键 "${k}"（仅支持 minTicks/debounceMs/maxWaitMs）` };
            }
            const n = Number(entry[k]);
            const [lo, hi, intOnly] = lim;
            if (!Number.isFinite(n) || n < lo || n > hi || (intOnly && !Number.isInteger(n))) {
                return { normalized: null, error: `sellDebounce.byType.${id}.${k} 非法值 ${JSON.stringify(entry[k])}（须${intOnly ? '整数' : '数值'} ∈ [${lo}, ${hi}]）` };
            }
            o[k] = n;
        }
        out[id] = o;
    }
    return { normalized: Object.keys(out).length > 0 ? out : null, error: null };
}

/**
 * 卖腿去抖整腿归一化（T263 2026-11-29 用户裁定「debounce 不要搞什么引擎级默认策略，
 * 每一个卖腿都要有自己的 debounce 策略跟冻结时间，都得配置，全部作为卖出策略的一部分」）：
 * 卖腿去抖是**卖出策略的一部分**——每条卖腿必须显式二选一，没有引擎级缺省可回落：
 *   - 立即卖：`bypassDebounce: true`（条件成立即发卖信号，不冻结）
 *   - 确认窗：`sellDebounce: { debounceMs, minTicks, maxWaitMs }` 三键齐全——
 *     debounceMs=冻结时间（>0；条件首次成立起冻结多久）、minTicks=冻结期间须见到的
 *     窗后新 tick 证据数（0=纯时间语义）、maxWaitMs=证据凑不齐时的等待上限
 * T109 时代的「腿级逐键覆盖实验级缺省」与实验配置 fourmemeWs/flapWs/gangWs 的
 * sellDebounceMs/sellDebounceMinTicks/sellDebounceMaxWaitMs 引擎级缺省一并退役：
 * 缺配置/缺键/两者并存 → error（loadStrategies throw 拒启 / validateLegs 400，
 * 与 sellPercentage 退役字段同款 fail-fast——静默回落=行为不可见，危险方向）。
 * 仅卖腿调用（买腿无逐腿去抖：买评估去抖是引擎级 signalDebounceMs，不在本案）。
 * @param {Object} leg - 腿配置原始值
 * byType（T265 续二）：sellDebounce.byType = 按卖出点位类型的确认窗覆盖（键=类型 id、值=三键齐全）——
 * 装载后挂 strategy.sellDebounceByType，引擎 touch 时按本信号类型取（无该类型条目=基础三键）。
 * @returns {{bypass: boolean, params: {debounceMs: number, minTicks: number, maxWaitMs: number}|null,
 *   byType: Object|null, error: string|null}}
 */
function normalizeSellLegDebounce(leg) {
    const bypass = !!leg && leg.bypassDebounce === true;
    const sd = normalizeSellDebounce(leg ? leg.sellDebounce : null);
    if (sd.error) return { bypass: false, params: null, error: sd.error };
    if (bypass && sd.normalized != null) {
        return { bypass: false, params: null, error: '卖腿同时携带 bypassDebounce:true 与 sellDebounce（互斥）：立即卖=只留 bypassDebounce；确认窗=去掉 bypassDebounce 并配齐 sellDebounce 三键' };
    }
    if (bypass) return { bypass: true, params: null, error: null };
    if (sd.normalized == null) {
        return { bypass: false, params: null, error: '卖腿未配置去抖（T263：卖腿去抖是卖出策略的一部分，无引擎级缺省）——二选一：bypassDebounce:true（立即卖）或 sellDebounce:{debounceMs,minTicks,maxWaitMs}（确认窗）' };
    }
    const missing = SELL_DEBOUNCE_KEYS.filter((k) => sd.normalized[k] == null);
    if (missing.length > 0) {
        return { bypass: false, params: null, error: `sellDebounce 三键须齐全（debounceMs=冻结时间 / minTicks=证据 tick 数 / maxWaitMs=等待上限；T263 起不再回落引擎级缺省），缺：${missing.join('/')}` };
    }
    if (!(sd.normalized.debounceMs > 0)) {
        return { bypass: false, params: null, error: `sellDebounce.debounceMs=${sd.normalized.debounceMs}（确认窗冻结时间须 >0；不冻结=立即卖请改用 bypassDebounce:true）` };
    }
    const params = {};
    for (const k of SELL_DEBOUNCE_KEYS) params[k] = sd.normalized[k];
    return { bypass: false, params, byType: sd.normalized.byType || null, error: null };
}

/**
 * 卖出信号二分类归一化（T29X 2026-12-03 用户裁定「卖出触发信号分为两类：主动卖出 vs 卖出状态检测」）：
 * 卖腿 `sellKind` 缺省 'proactive'（主动卖出——过滤门不拦即可通过）；'detection'=状态检测（过滤门不拦
 * 且通过门发现异常才执行）。检测腿须指定 `passGate`（通过门 id，白名单 SELL_PASS_GATE_IDS）；主动腿不得
 * 携带 passGate。非卖腿携带即 error（loadStrategies throw 拒启 / validateLegs 400 同源，防静默漂移）。
 * @param {Object} leg - 腿配置原始值
 * @param {string} action - 'buy' | 'sell'（loadStrategies 传 config.action / validateLegs 传 side）
 * @returns {{normalized: {sellKind:'proactive'|'detection', passGate:string|null}|null, error: string|null}}
 */
function normalizeSellKind(leg, action) {
    const rawKind = leg ? leg.sellKind : null;
    const rawPass = leg ? leg.passGate : null;
    const hasMarker = (rawKind != null && rawKind !== '') || (rawPass != null && rawPass !== '');
    if (action !== 'sell') {
        if (hasMarker) {
            return { normalized: null, error: `非卖腿携带 sellKind/passGate（卖出信号二分类）：该字段仅卖腿可配，拒绝启动` };
        }
        return { normalized: null, error: null };
    }
    const kind = (rawKind == null || rawKind === '' || rawKind === 'proactive') ? 'proactive'
        : (rawKind === 'detection' ? 'detection' : null);
    if (kind == null) {
        return { normalized: null, error: `sellKind 非法值 "${rawKind}"（仅支持 'proactive' | 'detection'）` };
    }
    const pass = (rawPass == null || rawPass === '') ? null : rawPass;
    if (kind === 'detection') {
        if (pass == null) {
            return { normalized: null, error: `检测腿（sellKind='detection'）必须指定 passGate（通过门 id）` };
        }
        const { SELL_PASS_GATE_IDS } = require('../trading-engine/core/sell-gate-layer');
        if (!SELL_PASS_GATE_IDS.includes(pass)) {
            return { normalized: null, error: `passGate 未知通过门 "${pass}"（可用：${SELL_PASS_GATE_IDS.join('/')}）` };
        }
        return { normalized: { sellKind: 'detection', passGate: pass }, error: null };
    }
    if (pass != null) {
        return { normalized: null, error: `主动腿（sellKind='proactive'）不得携带 passGate（通过门仅检测腿可用）` };
    }
    return { normalized: { sellKind: 'proactive', passGate: null }, error: null };
}

/** signalGate 允许的 BP 综合判定桶全集（与 buy-point 题集综合题四桶同域） */
const SIGNAL_GATE_BP_LEVELS = ['good', 'neutral', 'poor', 'insufficient'];

/**
 * 信号源门链段归一化（T117 2026-11-05 买入策略整体调整）：
 * 腿携带 signalGate = 初始买入信号源腿——condition 语义变为「触发条件」，触发后
 * 依次过作弊检测门 → 买入点位分析（BP）门，两门都过才买（纯盘面，无叙事/GMGN/
 * preBuy 层）。
 * 形状：plain object，键白名单 {maxTriggers, cheatRecheck, recheckCondition, bpPassLevels, fpRetry, triggerCooldownSec}：
 *   - maxTriggers：正整数，per (token, leg) 触发上限（触发即消耗——门拒不返还），
 *     缺省 1（用户裁定「默认只触发一次」）
 *   - cheatRecheck：bool，unhealthy 结论是否重判（true=重判≈CD158 现行；
 *     false=unhealthy 粘滞秒回拒省配额；healthy 同版本粘滞/cheat 拉黑终态两态不变），
 *     缺省 false。**CD381（2026-11-08）起为回落兼容字段——recheckCondition 在场
 *     时本键被覆盖**（表达式真=重检，含翻案；假=粘滞/拉黑保持）
 *   - recheckCondition（CD381 2026-11-08 用户裁定「cheat 重判条件因子表达式化」）：
 *     FA 因子表达式字符串（如 `preCheatResult == 'unhealthy' OR
 *     priceBackToAlmostLaunch == 1`）——门链评估点以 fire 因子表求值，真=绕过
 *     粘滞与拉黑秒回真调重检（价格回到 almost_launch 重检可翻 cheat 案）、
 *     假=沿用粘滞/拉黑态。缺省 null=回落 cheatRecheck 布尔语义（存量腿 bit 不变）；
 *     表达式键域校验走 FA 因子集（condition 同款三防线，loadStrategies throw /
 *     validateLegs 400）
 *   - bpPassLevels：BP 综合判定放行桶数组 ⊆ 四桶非空，缺省 ['good','neutral']
 *     （用户裁定 2026-11-05）
 *   - fpRetry（T203 2026-11-21 用户裁定「FP 拒后的重试是信号触发条件之内的事，
 *     作为交易策略的一部分，不作为实验层配置」）：FP 因子门拒后的门内重评次数
 *     上限，整数 ∈ [0,10]，缺省 0=零行为（存量腿 bit 不变）。重评=同一信号门链
 *     延续（不另落信号行/不消耗新触发/不走 T110 发射冷却——冷却管的是触发条件
 *     之间的发射，重试在触发之内）；重评通过才进 cheat/BP（Jev 只花在可能买的
 *     信号上）。效果好坏由策略层负责（用户原话「相当于给实验运行打补丁，效果
 *     不好只能怪效果层面没做好」）——机制件与效果解耦，本键=效果层旋钮。
 *   - triggerCooldownSec（T370 2026-12-17 腿级触发冷却；T377 2026-12-18 用户裁定
 *     「买入信号触发层也加一个冷却吧，冷却1秒」→ 缺省 null → 1；T386 2026-12-18
 *     用户看 t384-w0 票 ONE 0x3160de…7777「早期买入策略，冷却时间一秒依然不够，
 *     信号发出的太密集」→ 缺省 1 → 3）：上次触发（含门拒/丢弃）起算 N 秒内该腿
 *     不再评估（与 maxTriggers 独立）；腿显式值覆盖缺省（如 P27/P31 显式 30s 不变）。
 * 非法形状/未知键/越界值 → error 字符串（loadStrategies throw 拒启 /
 * StrategyLibraryService.validateLegs 400，sellDebounce 同款 fail-fast）。
 * @param {*} raw - 腿配置原始值
 * @returns {{normalized: Object|null, error: string|null}}
 */
function normalizeSignalGate(raw) {
    if (raw == null) return { normalized: null, error: null };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        return { normalized: null, error: `signalGate 必须是对象（键：maxTriggers/cheatRecheck/bpPassLevels），实际 ${JSON.stringify(raw)}` };
    }
    const out = { maxTriggers: 1, cheatRecheck: false, recheckCondition: null, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3, fpRetry: 0 };
    for (const k of Object.keys(raw)) {
        if (!['maxTriggers', 'cheatRecheck', 'recheckCondition', 'bpPassLevels', 'fpRetry', 'triggerCooldownSec'].includes(k)) {
            return { normalized: null, error: `signalGate 未知键 "${k}"（仅支持 maxTriggers/cheatRecheck/recheckCondition/bpPassLevels/fpRetry/triggerCooldownSec）` };
        }
    }
    if (raw.maxTriggers != null) {
        const n = Number(raw.maxTriggers);
        if (!Number.isInteger(n) || n < 1 || n > 100) {
            return { normalized: null, error: `signalGate.maxTriggers 非法值 ${JSON.stringify(raw.maxTriggers)}（须整数 ∈ [1, 100]）` };
        }
        out.maxTriggers = n;
    }
    if (raw.cheatRecheck != null) {
        if (typeof raw.cheatRecheck !== 'boolean') {
            return { normalized: null, error: `signalGate.cheatRecheck 非法值 ${JSON.stringify(raw.cheatRecheck)}（须 bool）` };
        }
        out.cheatRecheck = raw.cheatRecheck;
    }
    // CD381 重判条件表达式（非空字符串；键域/语法校验在 loadStrategies FA 因子集
    // 校验点做——normalize 只锁类型与长度，空串/null=回落 cheatRecheck 布尔语义）
    if (raw.recheckCondition != null) {
        if (typeof raw.recheckCondition !== 'string' || !raw.recheckCondition.trim()) {
            return { normalized: null, error: `signalGate.recheckCondition 非法值 ${JSON.stringify(raw.recheckCondition)}（须非空字符串因子表达式）` };
        }
        if (raw.recheckCondition.length > 500) {
            return { normalized: null, error: `signalGate.recheckCondition 超长（${raw.recheckCondition.length} > 500 字符）` };
        }
        out.recheckCondition = raw.recheckCondition;
    }
    if (raw.bpPassLevels != null) {
        const arr = Array.isArray(raw.bpPassLevels) ? raw.bpPassLevels : [raw.bpPassLevels];
        if (arr.length === 0 || !arr.every((x) => SIGNAL_GATE_BP_LEVELS.includes(x))) {
            return { normalized: null, error: `signalGate.bpPassLevels 非法值 ${JSON.stringify(raw.bpPassLevels)}（须 ${SIGNAL_GATE_BP_LEVELS.join('/')} 的非空子集）` };
        }
        out.bpPassLevels = arr.slice();
    }
    // T370 腿级触发冷却（秒）：上次触发（含门拒/丢弃）起算 N 秒内该腿不再评估（与 maxTriggers 独立；T377 缺省 1→T386 缺省 3=触发层默认冷却 3 秒，腿显式值覆盖）
    if (raw.triggerCooldownSec != null) {
        const n = Number(raw.triggerCooldownSec);
        if (!Number.isFinite(n) || n <= 0 || n > 3600) {
            return { normalized: null, error: `signalGate.triggerCooldownSec 非法值 ${JSON.stringify(raw.triggerCooldownSec)}（须 (0, 3600] 数值，单位秒）` };
        }
        out.triggerCooldownSec = n;
    }
    // T203 FP 拒后门内重试次数（0=关；上限 10 防手滑巨值拖长 pending 窗）
    if (raw.fpRetry != null) {
        const n = Number(raw.fpRetry);
        if (!Number.isInteger(n) || n < 0 || n > 10) {
            return { normalized: null, error: `signalGate.fpRetry 非法值 ${JSON.stringify(raw.fpRetry)}（须整数 ∈ [0, 10]）` };
        }
        out.fpRetry = n;
    }
    return { normalized: out, error: null };
}

class StrategyEngine {
    /**
     * @param {Object} config - 策略引擎配置
     * @param {Array} config.strategies - 策略定义数组
     */
    constructor(config = {}) {
        this._strategies = [];
        this._evaluator = new ConditionEvaluator();

        // 初始化策略
        if (config.strategies) {
            this.loadStrategies(config.strategies);
        }
    }

    /**
     * 加载策略定义
     * @param {Array<Object>} strategyConfigs - 策略配置数组
     * @param {Set<string>|null} availableFactorIds - 可用的因子ID集合；null=不校验
     *   （constructor 便捷路径与单测用；引擎路径必须显式传入）
     * @param {Set<string>|null} preBuyAvailableFactorIds - preBuy/repeat 买检查条件的
     *   可用因子集合（PreBuyCheckService.getConditionFactorKeys()）。缺省 null =
     *   preBuy 系条件跳过校验（不能拿 FA 因子集去校 preBuy 专有键，会误报）。
     *   ⚠️ 2026-10-03 hg55 事故裁定（用户）：条件引用未知因子 = 因子名写错，
     *   fail-fast throw 拒绝启动——原 console.warn 放行让 (X >= 55 OR X IS NULL)
     *   形状的写错门恒真，hg55 门配对回测整组作废。
     */
    loadStrategies(strategyConfigs, availableFactorIds = null, preBuyAvailableFactorIds = null, gmgnAvailableFactorIds = null) {
        this._strategies = [];

        for (let i = 0; i < strategyConfigs.length; i++) {
            const config = strategyConfigs[i];

            try {
                // 验证必需字段
                if (!config.id) {
                    throw new Error(`策略[${i}]缺少id`);
                }
                if (!config.name) {
                    throw new Error(`策略[${i}]缺少name`);
                }
                if (!config.action) {
                    throw new Error(`策略[${i}]缺少action`);
                }
                if (!config.condition) {
                    throw new Error(`策略[${i}]缺少condition`);
                }
                if (config.priority === undefined) {
                    throw new Error(`策略[${i}]缺少priority`);
                }

                // 验证 action
                if (!['buy', 'sell'].includes(config.action)) {
                    throw new Error(`策略[${config.id}]的action必须是 'buy' 或 'sell'`);
                }

                // 已删除机制的配置字段 fail-fast（cycle 分桶路由 2026-10-15 删除）：
                // groups/cycle 字段静默失效 = 腿从分桶可见变恒可见，是危险方向的静默
                // 变化——携带旧字段的存量实验/库条目直接拒绝启动，由用户清理后重跑
                const _legacyFields = [];
                if (config.groups != null && String(config.groups).trim() !== '') _legacyFields.push('groups');
                if (config.cycle != null) _legacyFields.push('cycle');
                // sellPercentage 退役（2026-10-24 用户裁定：卡牌 cards 是唯一卖 sizing）：
                // 静默失效 = sizing 静默变全清（卖更多，危险方向），携带即拒启
                if (config.action === 'sell' && config.sellPercentage != null) _legacyFields.push('sellPercentage');
                if (_legacyFields.length > 0) {
                    throw new Error(`策略[${config.id}] 携带已删除机制的配置字段 ${_legacyFields.join('/')}（groups/cycle=cycle 周期分桶路由 2026-10-15 删除；sellPercentage=比例卖出 2026-10-24 退役）——静默失效会让腿行为偏危险方向，拒绝启动；请删除该字段（sizing 改用 cards 卡牌张数，活跃度维度改用 act* 滑窗因子族）`);
                }

                // 解析条件
                const condition = this._evaluator.parseCondition(config.condition);

                // 验证条件（availableFactorIds 传入才校验；未知因子 = 写错名 → throw）
                if (availableFactorIds) {
                    const validation = this._evaluator.validateCondition(condition, availableFactorIds);
                    if (!validation.valid) {
                        throw new Error(`策略[${config.id}] condition 引用未知因子: ${validation.errors.join(', ')}——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动`);
                    }
                }

                // 附属条件字段校验（2026-10-03 hg55 事故同款防线；空串跳过）：
                //   preBuyCheckCondition / repeatBuyCheckCondition 的评估上下文是
                //   PreBuyCheckService 组装的 preBuy 因子表（narrativeRating /
                //   earlyTrades* / platform 等），用 preBuy 键集校验；两集未传则跳过。
                //   narrativeCallCondition 的评估上下文与主 condition 同为 fire
                //   factors（FA 因子表），用 availableFactorIds 校验。
                if (preBuyAvailableFactorIds) {
                    for (const field of ['preBuyCheckCondition', 'repeatBuyCheckCondition']) {
                        const raw = config[field];
                        if (typeof raw !== 'string' || raw.trim() === '') continue;
                        const v = this._evaluator.validateCondition(
                            this._evaluator.parseCondition(raw), preBuyAvailableFactorIds);
                        if (!v.valid) {
                            throw new Error(`策略[${config.id}] ${field} 引用未知因子: ${v.errors.join(', ')}——因子名写错会让子句静默失效，拒绝启动`);
                        }
                    }
                }
                if (availableFactorIds) {
                    // narrativePrefetchCondition（N3 预触发，2026-10-13 叙事提速案）：
                    // 评估上下文与 narrativeCallCondition 同为 fire factors，同集校验；
                    // narrativeTriggerCondition（C84 2026-10-17 叙事发起条件）同集；
                    // cheatCheckCondition（CD158 2026-11-03 买信号驱动作弊门）同集——
                    // 评估上下文=fire 因子快照+门注入的 cheat 43 键（FA setCheatFactors
                    // 投影后 getFactorKeys 探针自动在 FA 域内，零新键集）
                    for (const field of ['narrativeCallCondition', 'narrativePrefetchCondition', 'narrativeTriggerCondition', 'cheatCheckCondition']) {
                        const raw = config[field];
                        if (typeof raw === 'string' && raw.trim() !== '') {
                            const v = this._evaluator.validateCondition(
                                this._evaluator.parseCondition(raw), availableFactorIds);
                            if (!v.valid) {
                                throw new Error(`策略[${config.id}] ${field} 引用未知因子: ${v.errors.join(', ')}——因子名写错会让子句静默失效，拒绝启动`);
                            }
                        }
                    }
                    // CD381（2026-11-08）signalGate.recheckCondition 重判条件表达式：
                    // 评估上下文=门链评估点 fire 因子表（preCheatResult/
                    // priceBackToAlmostLaunch 已进 FA 键域），同集校验；键域校验在
                    // normalizeSignalGate 归一化产物上做（signalGate 段内字段非腿顶层）
                    if (config.signalGate && typeof config.signalGate === 'object') {
                        const rc = config.signalGate.recheckCondition;
                        if (typeof rc === 'string' && rc.trim() !== '') {
                            const v = this._evaluator.validateCondition(
                                this._evaluator.parseCondition(rc), availableFactorIds);
                            if (!v.valid) {
                                throw new Error(`策略[${config.id}] signalGate.recheckCondition 引用未知因子: ${v.errors.join(', ')}——因子名写错会让重判条件静默恒假（永不重检），拒绝启动`);
                            }
                        }
                    }
                }

                // C84 互斥 fail-fast（2026-10-17）：narrativeTriggerCondition（新模型：
                // 触发轮后台分析+单一买条件）与 narrativeCallCondition（legacy：fire 同步
                // 直调）语义互斥——同腿并存 = 旧链同步直调块与新链状态机同时激活，
                // 行为未定义。groups/cycle 先例风格：携带即拒启，由用户清理
                if (String(config.narrativeTriggerCondition || '').trim() !== ''
                    && String(config.narrativeCallCondition || '').trim() !== '') {
                    throw new Error(`策略[${config.id}] 同时携带 narrativeTriggerCondition 与 narrativeCallCondition（C84 互斥）：前者=触发轮后台分析+单一买条件新链，后者=fire 同步直调旧链，拒绝启动`);
                }

                // gmgnCheckCondition（买腿第三层 GMGN 条件，FAKER 团伙盘案 2026-10-14）：
                // 评估上下文是 GmgnRiskCheckService 的固定键集（gmgnIssuerTokenCount /
                // gmgnBundlerWalletRatio / gmgnRiskCovered / gmgnVisitingCount /
                // T76 注意力空转 gmgnVisitorsPerBuyer 等透传键），
                // 独立键集校验；未传集则跳过
                if (gmgnAvailableFactorIds) {
                    const raw = config.gmgnCheckCondition;
                    if (typeof raw === 'string' && raw.trim() !== '') {
                        const v = this._evaluator.validateCondition(
                            this._evaluator.parseCondition(raw), gmgnAvailableFactorIds);
                        if (!v.valid) {
                            throw new Error(`策略[${config.id}] gmgnCheckCondition 引用未知因子: ${v.errors.join(', ')}——因子名写错会让子句静默失效，拒绝启动`);
                        }
                    }
                }

                // 首买/再买路由标记（T100 2026-10-29 Sprout 0x3319 借壳案）：buyPhase
                // 只对买腿有意义——'first'=仅 round 0（从未全清）可见，'repeat'=仅
                // 全清后（round>=1）可见，缺省 null=不限（存量 bit 一致）。卖腿携带
                // 即拒启（无消费点，显式报错优于静默忽略，groups/cycle 先例风格）
                if (config.buyPhase != null && config.buyPhase !== '') {
                    if (config.action !== 'buy') {
                        throw new Error(`策略[${config.id}] 非买腿携带 buyPhase（T100 首买/再买路由）：该字段仅买腿可配，拒绝启动`);
                    }
                    if (config.buyPhase !== 'first' && config.buyPhase !== 'repeat') {
                        throw new Error(`策略[${config.id}] buyPhase 非法值 "${config.buyPhase}"（T100）：仅支持 'first' | 'repeat'，拒绝启动`);
                    }
                }

                // cheatCheckCondition（CD158 2026-11-03 作弊门重构）：买腿专属——
                // 买信号发射后、GMGN 前的最后一层买条件（因子表达式，cheat 43 键域）。
                // 卖腿携带即拒启（无消费点，buyPhase 先例风格）
                if (String(config.cheatCheckCondition || '').trim() !== '' && config.action !== 'buy') {
                    throw new Error(`策略[${config.id}] 非买腿携带 cheatCheckCondition（买信号驱动作弊门条件）：该字段仅买腿可配，拒绝启动`);
                }

                // signalGate 信号源门链段（T117 2026-11-05 买入策略整体调整）：
                // 买腿专属；携带 = 初始买入信号源腿（condition=触发条件，触发后依次过
                // 作弊门→BP 门两门都过才买）。形状/值域 fail-fast（normalizeSignalGate
                // 单点，与 validateLegs 同源）；与七个旧门字段互斥（旧门块的消费点在
                // 信号落库后的中段，signalGate 腿走独立门链，并存=两套门行为未定义）
                const sg = normalizeSignalGate(config.signalGate);
                if (sg.error) {
                    throw new Error(`策略[${config.id}] ${sg.error}（T117 信号源门链），拒绝启动`);
                }
                if (sg.normalized != null && config.action !== 'buy') {
                    throw new Error(`策略[${config.id}] 非买腿携带 signalGate（T117 信号源门链）：该字段仅买腿可配，拒绝启动`);
                }
                if (sg.normalized != null) {
                    const _sgConflicts = ['narrativeTriggerCondition', 'narrativeCallCondition',
                        'narrativePrefetchCondition', 'preBuyCheckCondition', 'repeatBuyCheckCondition',
                        'gmgnCheckCondition', 'cheatCheckCondition']
                        .filter((f) => String(config[f] || '').trim() !== '');
                    if (_sgConflicts.length > 0) {
                        throw new Error(`策略[${config.id}] signalGate 与 ${_sgConflicts.join('/')} 互斥（T117）：signalGate 腿=纯盘面门链（触发→cheat 门→BP 门→执行），旧门字段属旧链路（fire 后中段消费），并存=两套门并发行为未定义，拒绝启动`);
                    }
                }

                // 卖腿去抖（T109 腿级段 → T263 整腿显式配置）：仅卖腿可配，且每条卖腿
                // 必须显式二选一——bypassDebounce:true（立即卖）/ sellDebounce 三键齐全
                // （确认窗）；引擎级缺省已退役，缺配置即拒启（normalizeSellLegDebounce
                // 单点校验，与 validateLegs 同源）。确认窗三键首真起算时固化进 pending
                // entry（窗口内不改门）。非卖腿携带 sellDebounce 同样拒启
                let sellLegDebounce = null;
                if (config.action === 'sell') {
                    const sld = normalizeSellLegDebounce(config);
                    if (sld.error) {
                        throw new Error(`策略[${config.id}] ${sld.error}（T109/T263 卖腿去抖），拒绝启动`);
                    }
                    sellLegDebounce = sld;
                } else {
                    const sdNonSell = normalizeSellDebounce(config.sellDebounce);
                    if (sdNonSell.error) {
                        throw new Error(`策略[${config.id}] ${sdNonSell.error}（T109 卖腿确认去抖段），拒绝启动`);
                    }
                    if (sdNonSell.normalized != null) {
                        throw new Error(`策略[${config.id}] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖）：该字段仅卖腿可配，拒绝启动`);
                    }
                }

                // 因子卖出过滤门（T157 2026-11-17；T157b 同日全腿化二修）：卖腿字段
                // factorSellFilter 已退役——所有卖出信号统一过模块（实验级
                // fourmemeWs.factorSellFilter 配置，famous 阻挡的管辖臂清单在模块
                // 内圈定，不逐腿标记）。携带即拒启（显式报错优于静默忽略——存量
                // 误解防线，sellPercentage/groups 先例风格）
                if (config.factorSellFilter !== undefined && config.factorSellFilter !== null) {
                    throw new Error(`策略[${config.id}] 携带已退役字段 factorSellFilter（T157b 全腿化：卖出过滤=实验级 fourmemeWs.factorSellFilter 配置全腿生效，管辖臂清单在模块 arms 内圈定，不逐腿标记），拒绝启动`);
                }

                // 卖出信号二分类（T29X）：卖腿 sellKind='proactive'|'detection' + 检测腿 passGate（通过门 id）。
                // 缺省 proactive；检测腿必须指定已注册通过门、主动腿不得携带 passGate（normalizeSellKind
                // 单点，与 validateLegs 同源）
                const sellKindNorm = normalizeSellKind(config, config.action);
                if (sellKindNorm.error) {
                    throw new Error(`策略[${config.id}] ${sellKindNorm.error}（T29X 卖出信号二分类），拒绝启动`);
                }

                // 构建策略对象
                const strategy = {
                    id: config.id,
                    name: config.name,
                    description: config.description || '',
                    action: config.action, // 'buy' | 'sell'
                    priority: config.priority,
                    condition,
                    // T183a（2026-11-18 d345 熊二/狸花猫漏拦案）：condition=parseCondition
                    // 的 AST 对象——因子卖出过滤门 pump 臂签名管辖（factor-sell-filter
                    // legConditionText）需要**原始条件字符串**做子串匹配，此处保留
                    // 原文；AST 腿无此键=签名管辖失效（pp<100 的泵失衡臂漏拦方向），
                    // 引擎路径恒在此装载（手构字符串腿不受影响）
                    conditionText: config.condition,
                    enabled: config.enabled !== false,
                    maxExecutions: config.maxExecutions || null,
                    // 首买/再买路由（T100）：见上方值域校验注释；null=不限轮次
                    buyPhase: config.buyPhase || null,
                    preBuyCheckCondition: config.preBuyCheckCondition || null,
                    repeatBuyCheckCondition: config.repeatBuyCheckCondition || null,
                    // 买腿第三层 GMGN 条件（FAKER 团伙盘案 2026-10-14）：前两层全过、
                    // 下单前实时调 GMGN API 构建因子评估；API 不可用→fail-open 放行
                    // （2026-10-20 乌龟案裁定）。null=零调用
                    gmgnCheckCondition: config.gmgnCheckCondition || null,
                    // 买信号驱动作弊门条件（CD158 2026-11-03 重构）：信号发射后、GMGN
                    // 前评估——cheat 判定=拉黑硬拒（唯一硬逻辑）；healthy/unhealthy
                    // 注入 cheat 43 键后评本表达式定买否；service 关/无数据/超时→
                    // fail-open 放行（GMGN 同向）；表达式异常→fail-closed 拒。
                    // 粘滞：cheat/healthy 同版本不再重判，unhealthy 每信号重判；
                    // 信号发射受 BuySignalThrottle 冷却/上限节流（默认 3s/5 次）。
                    // 回测零接线 fail-open 放行。null=零门零调用
                    cheatCheckCondition: config.cheatCheckCondition || null,
                    // 信号源门链段（T117 2026-11-05）：null=普通腿（零变化）；携带 =
                    // 初始买入信号源腿（condition=触发条件；触发即消耗 per-token 计数，
                    // 门链=cheat 门→BP 门两门都过才买；回测恒拒——BacktestEngine 全量
                    // 排除本腿）。归一化形状 {maxTriggers, cheatRecheck, bpPassLevels}
                    signalGate: sg.normalized,
                    narrativeCallCondition: config.narrativeCallCondition || null,
                    // 叙事预触发条件（N3，2026-10-13 叙事提速案）：不配 = 预触发用
                    // narrativeCallCondition；配更宽松条件 = 更早发起（API 消耗与提前量
                    // 由策略侧权衡）；fire 时直调仍按 narrativeCallCondition
                    narrativePrefetchCondition: config.narrativePrefetchCondition || null,
                    // 叙事分析发起条件（C84 2026-10-17 买腿重构）：FA 因子表达式（如
                    // `buyVolumeBnb >= 0.5 OR narrativeRetryDue == 1`）满足即后台发起
                    // 叙事分析（触发态状态机驱动，含账号型重试轮）；携带此字段的腿 =
                    // 新模型腿（无 fire 同步直调/无 preBuy 检查，narrativeRating 门在
                    // 主 condition 内）。与 narrativeCallCondition 互斥（上方 fail-fast）
                    narrativeTriggerCondition: config.narrativeTriggerCondition || null,
                    // 去抖分流（两引擎 _evaluateSellPath → core/sell-debounce resolveSellLegDebounce）：
                    // 卖腿=T263 显式配置，必有其一——立即卖（bypass=true）/ 确认窗（sellDebounce
                    // 三键齐全）；买腿=无逐腿去抖（恒 false / null——买评估去抖是引擎级
                    // signalDebounceMs，不在 T263 范围）
                    bypassDebounce: sellLegDebounce ? sellLegDebounce.bypass : false,
                    sellDebounce: sellLegDebounce ? sellLegDebounce.params : null,
                    // T265 续二：按卖出点位类型的确认窗覆盖 {类型 id: 三键}（无=null=只用基础三键）
                    sellDebounceByType: sellLegDebounce ? (sellLegDebounce.byType || null) : null,
                    lockTokenAfterSell: !!config.lockTokenAfterSell,
                    cumulativeLossLockPct: typeof config.cumulativeLossLockPct === 'number'
                        ? config.cumulativeLossLockPct : null,
                    // E5 卖侧：sellPercentage 已退役（2026-10-24，卡牌 cards 唯一 sizing）——
                    // 策略对象不再携带该键（sizing 读点已删）；存量腿携带由上方 fail-fast 拒启
                    // 卡牌仓位（迁自 rich-js）：本腿买/卖张数；卖腿 'all'=全清。实验未配置
                    // positionManagement.perCardBNB 时引擎侧整体忽略（null=旧语义）
                    cards: normalizeCards(config.cards, config.action),
                    // 冷却（秒，独立于卡牌可用）：本腿卖信号发出后 N 秒内不再触发，期满可再触发
                    // （T265：成交 与 被卖出过滤门拦截 都算发出——lastExecuted 由 recordStrategyExecution
                    // / touchStrategyCooldown 写入）；与 maxExecutions 共存（限间隔 vs 限总次数）。
                    // 正数否则 null=不冷却
                    cooldownSec: (() => {
                        const n = Number(config.cooldownSec);
                        return Number.isFinite(n) && n > 0 ? n : null;
                    })(),
                    // T233 stall 断流驱动预扫门（秒）：仅 stall 签名卖腿消费（isStallSellLeg）；
                    // 正数否则 null=驱动用缺省 DEFAULT_STALLED_SCAN_AFTER_SEC
                    stalledScanAfterSec: (() => {
                        const n = Number(config.stalledScanAfterSec);
                        return Number.isFinite(n) && n > 0 ? n : null;
                    })(),
                    // T29X 卖出信号二分类：主动卖出（proactive）vs 状态检测（detection）+ 通过门 binding。
                    // 检测腿的宽条件须恒过通过门（弱庄且未热）才执行；主动腿零变化
                    sellKind: sellKindNorm.normalized ? sellKindNorm.normalized.sellKind : 'proactive',
                    passGate: sellKindNorm.normalized ? sellKindNorm.normalized.passGate : null,
                };

                this._strategies.push(strategy);

                // 输出策略加载信息
                const enabledText = strategy.enabled ? '启用' : '禁用';
                const actionText = strategy.action === 'buy' ? '买入' : '卖出';
                const maxExecText = strategy.maxExecutions ? ` ×${strategy.maxExecutions}` : '';
                const cardsText = strategy.cards != null
                    ? (strategy.cards === 'all' ? ' | 全清卡' : ` | ${strategy.cards}卡`) : '';
                const cooldownText = strategy.cooldownSec != null ? ` | 冷却${strategy.cooldownSec}s` : '';
                // T263：卖腿去抖逐腿打齐（每条卖腿必有显式配置——启动日志即核对锚）
                const sdText = strategy.action !== 'sell' ? ''
                    : (strategy.bypassDebounce ? ' | 去抖=立即卖'
                        : ` | 去抖=确认窗(冻结${strategy.sellDebounce.debounceMs}ms/证据${strategy.sellDebounce.minTicks}tick/上限${strategy.sellDebounce.maxWaitMs}ms)`);
                console.log(`✅ [${enabledText}] ${strategy.name}: ${actionText}${maxExecText} | 优先级:${strategy.priority}${cardsText}${cooldownText}${sdText}`);
                console.log(`   条件: ${config.condition}`);

            } catch (error) {
                console.error(`❌ 加载策略失败 [${i}]: ${error.message}`);
                throw error;
            }
        }

        // 按优先级排序（数值越小优先级越高）
        this._strategies.sort((a, b) => a.priority - b.priority);

        console.log(`📊 加载了 ${this._strategies.length} 个策略`);
    }

    /**
     * 评估所有策略，返回触发的最优策略
     * @param {Map<string, Object>|Object} factorResults - 因子计算结果
     * @param {string} tokenAddress - 代币地址
     * @param {number} timestamp - 当前时间戳
     * @param {Object} tokenData - 代币数据（用于检查执行次数）
     * @param {string|null} [actionFilter] - 只评估指定动作的策略（'buy'|'sell'），null 为混合（旧语义）
     * @param {Object} [opts] - 附加选项：excludeStrategyIds=Set<string> 被排除的
     *   策略 id 集合（T117 信号源腿触发次数耗尽后由次腿顶上——阶梯接棒；跳过
     *   语义与 maxExecutions 同构：高优先级腿被滤掉 → 次优先级腿可顶上）。现有
     *   调用点不传零影响
     * @returns {Object|null} 触发的策略对象，如果没有则返回null
     */
    evaluate(factorResults, tokenAddress, timestamp = Date.now(), tokenData = null, actionFilter = null, opts = null) {
        const triggeredStrategies = [];
        const excludeIds = opts && opts.excludeStrategyIds ? opts.excludeStrategyIds : null;

        for (const strategy of this._strategies) {
            if (!this._isStrategyEligible(strategy, tokenData, timestamp, actionFilter, excludeIds)) {
                continue;
            }

            // 评估条件
            const conditionMet = this._evaluator.evaluate(strategy.condition, factorResults);

            if (conditionMet) {
                triggeredStrategies.push(strategy);
            }
        }

        // 如果没有触发的策略
        if (triggeredStrategies.length === 0) {
            return null;
        }

        // 返回优先级最高的策略（数组已排序，第一个就是最高优先级）
        return triggeredStrategies[0];
    }

    /**
     * 策略是否具备本次评估资格（evaluate 与三值预筛 mayTrigger 共用，防过滤语义漂移）：
     * 动作过滤 / T117 信号源腿耗尽排除 / enabled / 首买-再买路由 buyPhase /
     * maxExecutions 上限 / cooldownSec 冷却（回测虚拟时钟 timestamp）。
     */
    _isStrategyEligible(strategy, tokenData, timestamp, actionFilter, excludeIds) {
        // 动作过滤（事件驱动引擎分腿评估用：持仓中只看卖腿，避免同优先级买策略遮蔽卖出）
        if (actionFilter && strategy.action !== actionFilter) return false;

        // 触发次数耗尽排除（T117 2026-11-05）：excludeStrategyIds 内的腿直接跳过
        // （信号源腿 maxTriggers 耗尽集，由引擎组装传入）
        if (excludeIds && excludeIds.has(strategy.id)) return false;

        // 检查是否启用
        if (!strategy.enabled) return false;

        // 首买/再买路由（T100 2026-10-29 Sprout 0x3319 借壳案）：与 evaluate 原判据逐字一致
        if (strategy.buyPhase != null) {
            const completedPairs = tokenData && Array.isArray(tokenData.completedPairs)
                ? tokenData.completedPairs.length : 0;
            if (strategy.buyPhase === 'first' && completedPairs > 0) return false;
            if (strategy.buyPhase === 'repeat' && completedPairs === 0) return false;
        }

        // 检查执行次数限制
        if (strategy.maxExecutions && tokenData && tokenData.strategyExecutions) {
            const execution = tokenData.strategyExecutions[strategy.id];
            if (execution && execution.count >= strategy.maxExecutions) return false;
        }

        // 检查冷却（迁自 rich-js 卡牌机制；timestamp 为本次评估时刻，回测=虚拟时钟）
        if (strategy.cooldownSec != null && tokenData && tokenData.strategyExecutions) {
            const execution = tokenData.strategyExecutions[strategy.id];
            if (execution && execution.lastExecuted != null
                && (timestamp - execution.lastExecuted) < strategy.cooldownSec * 1000) return false;
        }

        return true;
    }

    /**
     * 三值预筛（回测提速第三批）：用只含低成本键的因子表 + knownKeys 判断是否
     * 「可能」有任一具备资格的策略条件成立（evaluateTri !== false）。全部策略都
     * 确定 false 时返回 false，引擎可跳过昂贵的触发因子子集构建；返回 true 时
     * 仍须构建完整触发因子表再走 evaluate（不会漏触达）。
     * 过滤语义与 evaluate 共用 _isStrategyEligible；评估异常按可能触发处理（安全侧）。
     */
    mayTrigger(factorResults, tokenAddress, timestamp = Date.now(), tokenData = null, actionFilter = null, opts = null, knownKeys = null) {
        const excludeIds = opts && opts.excludeStrategyIds ? opts.excludeStrategyIds : null;
        for (const strategy of this._strategies) {
            if (!this._isStrategyEligible(strategy, tokenData, timestamp, actionFilter, excludeIds)) {
                continue;
            }
            try {
                if (this._evaluator.evaluateTri(strategy.condition, factorResults, knownKeys) !== false) {
                    return true;
                }
            } catch (_e) {
                return true;
            }
        }
        return false;
    }

    /**
     * 评估任意条件表达式（fire 因子上下文）
     * 供买腿叙事直调触发（narrativeCallCondition）等按需评估场景复用，
     * 与策略 condition 用同一评估器（ConditionEvaluator，含 AST 缓存）。
     * fail-closed：表达式损坏/因子缺失时返回 false（不触发）。
     * @param {string} condition - 条件表达式（语法同策略 condition：AND/OR、比较、括号、IS NULL）
     * @param {Object} factorResults - 因子计算结果（fire 时点因子）
     * @returns {boolean} 是否满足
     */
    evaluateCondition(condition, factorResults) {
        try {
            return !!this._evaluator.evaluate(condition, factorResults);
        } catch (error) {
            console.warn(`[StrategyEngine] 条件表达式评估失败(fail-closed): ${condition} - ${error.message}`);
            return false;
        }
    }

    /**
     * 获取策略
     * @param {string} strategyId - 策略ID
     * @returns {Object|undefined}
     */
    getStrategy(strategyId) {
        return this._strategies.find(s => s.id === strategyId);
    }

    /**
     * 获取所有策略
     * @returns {Array<Object>}
     */
    getAllStrategies() {
        return [...this._strategies];
    }

    /**
     * 启用/禁用策略
     * @param {string} strategyId - 策略ID
     * @param {boolean} enabled - 是否启用
     * @returns {boolean} 操作是否成功
     */
    setStrategyEnabled(strategyId, enabled) {
        const strategy = this.getStrategy(strategyId);
        if (strategy) {
            strategy.enabled = enabled;
            console.log(`${enabled ? '启用' : '禁用'}策略: ${strategy.name}`);
            return true;
        }
        return false;
    }

    /**
     * 获取策略状态
     * @param {string} strategyId - 策略ID
     * @param {string} tokenAddress - 代币地址
     * @param {number} timestamp - 当前时间戳
     * @returns {Object|null}
     */
    getStrategyStatus(strategyId, tokenAddress, timestamp = Date.now()) {
        const strategy = this.getStrategy(strategyId);
        if (!strategy) {
            return null;
        }

        return {
            id: strategy.id,
            name: strategy.name,
            action: strategy.action,
            priority: strategy.priority,
            enabled: strategy.enabled
        };
    }

    /**
     * 获取所有策略状态
     * @param {string} tokenAddress - 代币地址
     * @param {number} timestamp - 当前时间戳
     * @returns {Array<Object>}
     */
    getAllStrategiesStatus(tokenAddress, timestamp = Date.now()) {
        return this._strategies.map(strategy =>
            this.getStrategyStatus(strategy.id, tokenAddress, timestamp)
        );
    }

    /**
     * 获取策略数量
     * @returns {number}
     */
    getStrategyCount() {
        return this._strategies.length;
    }

    /**
     * 获取状态摘要
     * @returns {Object}
     */
    getStatusSummary() {
        return {
            totalStrategies: this._strategies.length,
            enabledStrategies: this._strategies.filter(s => s.enabled).length,
            strategies: this._strategies.map(s => ({
                id: s.id,
                name: s.name,
                action: s.action,
                maxExecutions: s.maxExecutions,
                priority: s.priority,
                enabled: s.enabled
            }))
        };
    }
}

module.exports = {
    StrategyEngine,
    normalizeSellDebounce,
    normalizeSellLegDebounce,
    normalizeSellDebounceByType,
    normalizeSellKind,
    normalizeSignalGate,
    SIGNAL_GATE_BP_LEVELS,
    SELL_DEBOUNCE_KEYS,
};
