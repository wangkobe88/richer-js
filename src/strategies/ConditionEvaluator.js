/**
 * 条件评估器
 *
 * 解析和评估策略条件表达式
 * 参考 rich-js strategies/core/ConditionEvaluator.js 的简化版本
 *
 * 支持的条件语法:
 * - 比较运算: age < 1, profitPercent >= 30, currentPrice > 0
 * - 空值检查: holders IS NULL, holders IS NOT NULL
 * - 逻辑运算: condition1 AND condition2, condition1 OR condition2
 * - 括号分组: (condition1 AND condition2) OR condition3
 * - 字符串等值比较（2026-10-02 platform 分门）: 右操作数单引号字面量
 *   platform != 'flap' / platform == 'fourmeme'——仅 ==/!=，字符串参与
 *   > < >= <= 恒 false（防 JS 字典序误判）；左操作数取因子表字符串值
 */

const _TRI_UNKNOWN = Symbol('tri_unknown');

class ConditionEvaluator {
    constructor() {
        // 缓存已解析的条件
        this._cache = new Map();
        // T234 回测提速第四批：evaluateTri 编译缓存（AST 对象 → 无分配闭包）
        this._triCompiled = new WeakMap();
    }

    /**
     * 解析条件表达式为AST
     * @param {string} condition - 条件表达式
     * @returns {Object} AST
     */
    parseCondition(condition) {
        if (!condition || typeof condition !== 'string') {
            throw new Error('条件表达式必须是字符串');
        }

        const trimmed = condition.trim();

        // 检查缓存
        if (this._cache.has(trimmed)) {
            return this._cache.get(trimmed);
        }

        const ast = this._parseCondition(trimmed);
        this._cache.set(trimmed, ast);
        return ast;
    }

    /**
     * 收集条件 AST 引用的全部因子键（买腿触发子集构建用：ConditionEvaluator
     * 支持字段为左操作数、IS NULL/IS NOT NULL 的 operand、以及非字面量的右操作数）。
     * @param {string|Object} condition - 条件表达式字符串或已解析 AST
     * @returns {Set<string>}
     */
    static collectFactorKeys(condition) {
        const out = new Set();
        let ast = condition;
        if (typeof condition === 'string') {
            ast = new ConditionEvaluator().parseCondition(condition);
        }
        const isNumericLiteral = (v) => {
            if (v == null) return false;
            const s = String(v).trim();
            return s !== '' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s);
        };
        const walk = (node) => {
            if (!node) return;
            if (node.type === 'AND' || node.type === 'OR') {
                walk(node.left);
                walk(node.right);
                return;
            }
            if (node.type === 'IS_NULL' || node.type === 'IS_NOT_NULL') {
                if (node.operand != null) out.add(String(node.operand));
                return;
            }
            if (node.type === 'COMPARISON') {
                if (node.left != null) out.add(String(node.left));
                if (node.rightString !== true && node.right != null && !isNumericLiteral(node.right)) {
                    out.add(String(node.right));
                }
            }
        };
        if (ast && ast.type) walk(ast);
        return out;
    }

    /**
     * 从 buy condition 表达式提取 age 的范围上下界，供 FactorAggregator
     * preFilter 粗筛（pumpfun 回迁：跳过 condition 本就会拒绝的 tick 的因子
     * 构建，纯提效）。age 口径 = 分钟（与 FA buildFactorMap 的 age 因子同锚
     * 同单位：锚 createdAtMs）。
     *
     * 仅提取 AND 链中的 age 比较子句；OR 分支无法确定单一范围 → 返回 null
     * 安全降级（不过滤）。阈值 = condition 实际范围，绝不偏紧（偏紧会漏买）。
     * 调用方（FA）用「严格大于上界 / 严格小于下界」判定跳过，保证对 < 与
     * <= operator 都不漏买（边界值交回 condition 评估）。
     *
     * @param {string|Object} condition - 条件表达式字符串或已解析 AST。
     *        ★AST 输入兼容（2026-10-12 修复）：StrategyEngine.loadStrategies 存进
     *        strategy.condition 的是 parseCondition 产物（AST 对象非字符串）——
     *        BacktestEngine preFilter 注入点原 `String(s.condition)` 把 AST 化成
     *        "[object Object]" → parse 抛错 → 恒 null，任何 condition 都「无可提取」
     *        （e50 3fcea181 三次实测日志均此形状，preFilterSkipped=0）。此处直接
     *        接受 AST（有 type 字段的对象视为已解析），字符串照旧走 parse。
     * @returns {{minAgeMinutes?:number, maxAgeMinutes?:number}|null}
     *          整体 null 表示无法提取（不过滤）；字段缺省由调用方填 -Infinity/Infinity
     *          （下界绝不能填 0——age 锚是发现墙钟，负 age tick 真实存在）
     */
    static extractBuyRangeFromCondition(condition) {
        if (!condition) return null;
        try {
            const ast = typeof condition === 'string'
                ? new ConditionEvaluator().parseCondition(condition)
                : (condition.type ? condition : null);
            if (!ast) return null;
            return ConditionEvaluator._walkBuyRange(ast);
        } catch {
            return null; // 语法错/认不出 → 不过滤（fail-open 方向）
        }
    }

    /** 递归提取 age 范围；AND 取最紧（上界取小/下界取大）；OR 取并包络（2026-10-12 修复：
     *  原遇 OR 整体 null 降级——主流 condition 全带 IS NULL 豁免 OR 臂（如
     *  `holderTrendGrowthRatio >= 55 OR … IS NULL`，与 age 无关）→ 提取恒 null，
     *  preFilter 名存实亡（e50 3fcea181 实测日志「无可提取 age 区间」）。
     *  安全语义：preFilter 跳过 age ∉「condition 可能为真的 age 包络」——
     *  OR 为真的集合 ⊆ 各臂包络之并（下界取小/上界取大）；任一臂无 age 约束
     *  （IS_NULL/非 age 比较臂）→ 该 OR 对任意 age 可能真 → 不贡献约束（返回 null，
     *  AND 侧既有逻辑忽略之，其余 AND 臂的约束仍生效） */
    static _walkBuyRange(node) {
        if (!node) return null;
        if (node.type === 'AND') {
            const l = ConditionEvaluator._walkBuyRange(node.left);
            const r = ConditionEvaluator._walkBuyRange(node.right);
            if (!l && !r) return null;
            if (!l) return r;
            if (!r) return l;
            const TIGHTER = { maxAgeMinutes: Math.min, minAgeMinutes: Math.max };
            const out = {};
            for (const k of new Set([...Object.keys(l), ...Object.keys(r)])) {
                const a = l[k], b = r[k];
                const v = a == null ? b : (b == null ? a : TIGHTER[k](a, b));
                if (v != null) out[k] = v;
            }
            return out;
        }
        if (node.type === 'OR') {
            const l = ConditionEvaluator._walkBuyRange(node.left);
            const r = ConditionEvaluator._walkBuyRange(node.right);
            if (!l || !r) return null;
            // 并包络：两侧均有区间才可能收紧「恒假补集」；±∞ 侧不设键（= 该侧无界）
            const out = {};
            const lo = Math.min(l.minAgeMinutes ?? -Infinity, r.minAgeMinutes ?? -Infinity);
            const hi = Math.max(l.maxAgeMinutes ?? Infinity, r.maxAgeMinutes ?? Infinity);
            if (Number.isFinite(lo)) out.minAgeMinutes = lo;
            if (Number.isFinite(hi)) out.maxAgeMinutes = hi;
            return out; // 空对象 = 完全无约束（AND 合并时不贡献键，语义安全）
        }
        if (node.type === 'COMPARISON') {
            const num = Number(node.right);
            if (!Number.isFinite(num)) return null;
            if (node.left === 'age') {
                if (node.operator === '<' || node.operator === '<=') return { maxAgeMinutes: num };
                if (node.operator === '>' || node.operator === '>=') return { minAgeMinutes: num };
            }
            // tokenAgeSec：秒口径（与 age 同锚点，/60 归一到 FA 的分钟 age 后参与同一区间合并）
            if (node.left === 'tokenAgeSec') {
                if (node.operator === '<' || node.operator === '<=') return { maxAgeMinutes: num / 60 };
                if (node.operator === '>' || node.operator === '>=') return { minAgeMinutes: num / 60 };
            }
            return null;
        }
        return null; // IS_NULL 等其他节点
    }

    /**
     * 解析条件表达式（递归下降解析器）
     * @private
     * @param {string} input - 输入字符串
     * @returns {Object} AST
     */
    _parseCondition(input) {
        let pos = 0;

        const skipWhitespace = () => {
            while (pos < input.length && /\s/.test(input[pos])) {
                pos++;
            }
        };

        const parseOr = () => {
            let left = parseAnd();

            while (pos < input.length) {
                skipWhitespace();
                if (pos + 2 <= input.length && input.substr(pos, 2).toUpperCase() === 'OR') {
                    pos += 2;
                    skipWhitespace();
                    const right = parseAnd();
                    left = { type: 'OR', left, right };
                } else {
                    break;
                }
            }

            return left;
        };

        const parseAnd = () => {
            let left = parsePrimary();

            while (pos < input.length) {
                skipWhitespace();
                if (pos + 3 <= input.length && input.substr(pos, 3).toUpperCase() === 'AND') {
                    pos += 3;
                    skipWhitespace();
                    const right = parsePrimary();
                    left = { type: 'AND', left, right };
                } else {
                    break;
                }
            }

            return left;
        };

        const parsePrimary = () => {
            skipWhitespace();

            // 括号分组
            if (pos < input.length && input[pos] === '(') {
                pos++; // 跳过 '('
                const expr = parseOr();
                skipWhitespace();
                if (pos < input.length && input[pos] === ')') {
                    pos++; // 跳过 ')'
                    return expr;
                }
                throw new Error('括号不匹配');
            }

            // 简单比较表达式
            return parseComparison();
        };

        const parseComparison = () => {
            skipWhitespace();

            // 解析左操作数（变量名）
            const start = pos;
            while (pos < input.length && /[\w.]/.test(input[pos])) {
                pos++;
            }
            const leftOperand = input.substring(start, pos).trim();

            if (!leftOperand) {
                throw new Error('期望操作数');
            }

            skipWhitespace();

            // 检查 IS NULL / IS NOT NULL
            if (pos + 6 <= input.length && input.substr(pos, 6).toUpperCase() === 'IS NOT') {
                pos += 6;
                skipWhitespace();
                if (pos + 4 <= input.length && input.substr(pos, 4).toUpperCase() === 'NULL') {
                    pos += 4;
                    return { type: 'IS_NOT_NULL', operand: leftOperand };
                }
                throw new Error('IS NOT 后期望 NULL');
            }
            if (pos + 2 <= input.length && input.substr(pos, 2).toUpperCase() === 'IS') {
                pos += 2;
                skipWhitespace();
                if (pos + 4 <= input.length && input.substr(pos, 4).toUpperCase() === 'NULL') {
                    pos += 4;
                    return { type: 'IS_NULL', operand: leftOperand };
                }
                throw new Error('IS 后期望 NULL');
            }

            // 解析比较运算符
            let operator = null;
            if (pos + 1 <= input.length) {
                const twoChar = input.substr(pos, 2);
                if (twoChar === '>=' || twoChar === '<=' || twoChar === '==' || twoChar === '!=') {
                    operator = twoChar;
                    pos += 2;
                }
            }

            if (!operator && pos < input.length) {
                const oneChar = input[pos];
                if (oneChar === '>' || oneChar === '<' || oneChar === '=') {
                    operator = oneChar;
                    pos++;
                }
            }

            if (!operator) {
                throw new Error('期望比较运算符');
            }

            skipWhitespace();

            // 单引号字符串字面量（platform 分门：platform != 'flap'）。
            // right 存去引号字面值 + rightString: true 标记；求值侧仅 ==/!=。
            if (pos < input.length && input[pos] === "'") {
                const close = input.indexOf("'", pos + 1);
                if (close === -1) {
                    throw new Error('字符串字面量未闭合（缺右单引号）');
                }
                const strValue = input.substring(pos + 1, close);
                pos = close + 1;
                return {
                    type: 'COMPARISON',
                    operator,
                    left: leftOperand,
                    right: strValue,
                    rightString: true
                };
            }

            // 解析右操作数（数字或变量名，支持负数）
            const rightStart = pos;
            // 匹配负号、数字、字母、下划线、点号
            while (pos < input.length && /[-\w.]/.test(input[pos])) {
                pos++;
            }
            const rightOperand = input.substring(rightStart, pos).trim();

            if (!rightOperand) {
                throw new Error('期望右操作数');
            }

            return {
                type: 'COMPARISON',
                operator,
                left: leftOperand,
                right: rightOperand
            };
        };

        return parseOr();
    }

    /**
     * 验证条件表达式
     * @param {Object} ast - AST
     * @param {Set<string>} availableFactorIds - 可用的因子ID集合
     * @returns {Object} 验证结果
     */
    validateCondition(ast, availableFactorIds = new Set()) {
        const errors = [];

        const validateNode = (node) => {
            if (!node) return;

            if (node.type === 'AND' || node.type === 'OR') {
                validateNode(node.left);
                validateNode(node.right);
            } else if (node.type === 'IS_NULL' || node.type === 'IS_NOT_NULL') {
                // IS NULL 系子句 operand 同样是因子引用（2026-10-03 hg55 事故：
                // holderTrendGrowth IS NULL 的未知 operand 原先绕过校验，配 OR 恒真）
                if (!availableFactorIds.has(node.operand)) {
                    errors.push(`未知因子: ${node.operand}`);
                }
            } else if (node.type === 'COMPARISON') {
                // 检查左操作数
                const leftVar = node.left;
                const rightVar = node.right;

                // 如果操作数不是数字，检查是否在可用因子中
                const leftIsNumber = !isNaN(parseFloat(leftVar));
                const rightIsNumber = !isNaN(parseFloat(rightVar));

                if (!leftIsNumber && !availableFactorIds.has(leftVar)) {
                    errors.push(`未知因子: ${leftVar}`);
                }

                // 字符串字面量右操作数是常量，不是因子引用，跳过检查
                if (node.rightString !== true && !rightIsNumber && !availableFactorIds.has(rightVar)) {
                    errors.push(`未知因子: ${rightVar}`);
                }
            }
        };

        validateNode(ast);

        return {
            valid: errors.length === 0,
            errors
        };
    }

    /**
     * 评估条件表达式
     * @param {Object|string} condition - 条件表达式或AST
     * @param {Map<string, number>|Object} factorResults - 因子计算结果
     * @returns {boolean} 评估结果
     */
    evaluate(condition, factorResults) {
        let ast = condition;

        // 如果是字符串，先解析
        if (typeof condition === 'string') {
            ast = this.parseCondition(condition);
        }

        return this._evaluateNode(ast, factorResults);
    }

    /**
     * 三值评估（回测提速第三批：低成本因子预筛）：knownKeys 为本次因子表实际计算过
     * 的键集；条件引用未计算键 → UNKNOWN（null），AND/OR 按 Kleene 三值逻辑短路：
     * 任一子项确定 false（AND）/ true（OR）即可定论，只有全部子项 UNKNOWN 或无定论
     * 子项时才返回 null。结果 false 表示「在已计算键与全量因子表一致」的前提下该
     * 条件绝不可能成立；true/null 表示可能成立（需构建完整触发因子表后复核）。
     * 与 evaluate 的取值/比较/null/字符串语义逐字一致。
     * @param {Object|string} condition
     * @param {Map<string, number>|Object} factorResults
     * @param {Set<string>|null} knownKeys
     * @returns {boolean|null} true / false / null(UNKNOWN)
     */
    evaluateTri(condition, factorResults, knownKeys) {
        let ast = condition;
        if (typeof condition === 'string') {
            ast = this.parseCondition(condition);
        }
        let fn = (ast && typeof ast === 'object') ? this._triCompiled.get(ast) : null;
        if (!fn) {
            fn = this._compileTriNode(ast);
            if (ast && typeof ast === 'object') this._triCompiled.set(ast, fn);
        }
        return fn(factorResults, knownKeys);
    }

    /** 三值操作数求值闭包：数值字面量→常量；因子键→knownKeys 判定 + 直接读取（语义同 _getOperandTri） */
    _compileTriOperand(operand) {
        if (!isNaN(parseFloat(operand))) {
            const literal = parseFloat(operand);
            return () => literal;
        }
        return (factorResults, knownKeys) => {
            if (knownKeys && !knownKeys.has(operand)) return _TRI_UNKNOWN;
            if (factorResults instanceof Map) {
                return factorResults.get(operand);
            }
            return factorResults[operand];
        };
    }

    /** 三值求值闭包编译（与旧 _evaluateNodeTri 逐字同语义：Kleene AND/OR 短路、null 比较 false、字符串仅等值） */
    _compileTriNode(node) {
        if (!node) return () => false;
        switch (node.type) {
            case 'AND': {
                const left = this._compileTriNode(node.left);
                const right = this._compileTriNode(node.right);
                return (f, k) => {
                    const l = left(f, k);
                    if (l === false) return false;
                    const r = right(f, k);
                    if (r === false) return false;
                    return (l === true && r === true) ? true : null;
                };
            }
            case 'OR': {
                const left = this._compileTriNode(node.left);
                const right = this._compileTriNode(node.right);
                return (f, k) => {
                    const l = left(f, k);
                    if (l === true) return true;
                    const r = right(f, k);
                    if (r === true) return true;
                    return (l === false && r === false) ? false : null;
                };
            }
            case 'IS_NULL': {
                const op = this._compileTriOperand(node.operand);
                return (f, k) => {
                    const v = op(f, k);
                    return v === _TRI_UNKNOWN ? null : (v == null);
                };
            }
            case 'IS_NOT_NULL': {
                const op = this._compileTriOperand(node.operand);
                return (f, k) => {
                    const v = op(f, k);
                    return v === _TRI_UNKNOWN ? null : (v != null);
                };
            }
            case 'COMPARISON': {
                const left = this._compileTriOperand(node.left);
                const right = node.rightString === true
                    ? () => node.right
                    : this._compileTriOperand(node.right);
                const operator = node.operator;
                const isEqOp = operator === '==' || operator === '=' || operator === '!=';
                return (f, k) => {
                    const lv = left(f, k);
                    if (lv === _TRI_UNKNOWN) return null;
                    const rv = right(f, k);
                    if (rv === _TRI_UNKNOWN) return null;
                    if (lv == null || rv == null) return false;
                    if (!isEqOp && (typeof lv === 'string' || typeof rv === 'string')) return false;
                    switch (operator) {
                        case '>': return lv > rv;
                        case '<': return lv < rv;
                        case '>=': return lv >= rv;
                        case '<=': return lv <= rv;
                        case '==':
                        case '=':
                            return lv === rv;
                        case '!=':
                            return lv !== rv;
                        default:
                            return false;
                    }
                };
            }
            default:
                return () => false;
        }
    }

    _evaluateNodeTri(node, factorResults, knownKeys) {
        if (!node) return false;
        switch (node.type) {
            case 'AND': {
                const left = this._evaluateNodeTri(node.left, factorResults, knownKeys);
                if (left === false) return false;
                const right = this._evaluateNodeTri(node.right, factorResults, knownKeys);
                if (right === false) return false;
                return (left === true && right === true) ? true : null;
            }
            case 'OR': {
                const left = this._evaluateNodeTri(node.left, factorResults, knownKeys);
                if (left === true) return true;
                const right = this._evaluateNodeTri(node.right, factorResults, knownKeys);
                if (right === true) return true;
                return (left === false && right === false) ? false : null;
            }
            case 'IS_NULL': {
                const v = this._getOperandTri(node.operand, factorResults, knownKeys);
                return v.known ? (v.value == null) : null;
            }
            case 'IS_NOT_NULL': {
                const v = this._getOperandTri(node.operand, factorResults, knownKeys);
                return v.known ? (v.value != null) : null;
            }
            case 'COMPARISON': {
                const left = this._getOperandTri(node.left, factorResults, knownKeys);
                if (!left.known) return null;
                const right = node.rightString === true
                    ? { known: true, value: node.right }
                    : this._getOperandTri(node.right, factorResults, knownKeys);
                if (!right.known) return null;
                const leftValue = left.value;
                const rightValue = right.value;
                if (leftValue == null || rightValue == null) return false;
                const isEqOp = node.operator === '==' || node.operator === '=' || node.operator === '!=';
                if (!isEqOp && (typeof leftValue === 'string' || typeof rightValue === 'string')) return false;
                switch (node.operator) {
                    case '>': return leftValue > rightValue;
                    case '<': return leftValue < rightValue;
                    case '>=': return leftValue >= rightValue;
                    case '<=': return leftValue <= rightValue;
                    case '==':
                    case '=':
                        return leftValue === rightValue;
                    case '!=':
                        return leftValue !== rightValue;
                    default:
                        return false;
                }
            }
            default:
                return false;
        }
    }

    _getOperandTri(operand, factorResults, knownKeys) {
        if (!isNaN(parseFloat(operand))) {
            return { known: true, value: parseFloat(operand) };
        }
        if (!knownKeys || !knownKeys.has(operand)) {
            return { known: false, value: undefined };
        }
        if (factorResults instanceof Map) {
            return { known: true, value: factorResults.get(operand) };
        }
        const value = factorResults[operand];
        return { known: true, value: value !== undefined ? value : undefined };
    }

    /**
     * 评估AST节点
     * @private
     * @param {Object} node - AST节点
     * @param {Map<string, number>|Object} factorResults - 因子计算结果
     * @returns {boolean} 评估结果
     */
    _evaluateNode(node, factorResults) {
        if (!node) {
            return false;
        }

        switch (node.type) {
            case 'AND':
                return this._evaluateNode(node.left, factorResults) &&
                       this._evaluateNode(node.right, factorResults);

            case 'OR':
                return this._evaluateNode(node.left, factorResults) ||
                       this._evaluateNode(node.right, factorResults);

            case 'IS_NULL': {
                const val = this._getOperandValue(node.operand, factorResults);
                return val == null;
            }

            case 'IS_NOT_NULL': {
                const val = this._getOperandValue(node.operand, factorResults);
                return val != null;
            }

            case 'COMPARISON':
                return this._evaluateComparison(node, factorResults);

            default:
                return false;
        }
    }

    /**
     * 评估比较表达式
     * @private
     * @param {Object} node - 比较节点
     * @param {Map<string, number>|Object} factorResults - 因子计算结果
     * @returns {boolean} 评估结果
     */
    _evaluateComparison(node, factorResults) {
        const leftValue = this._getOperandValue(node.left, factorResults);
        // 右操作数为字符串字面量时直接取字面值（不经因子表/parseFloat）
        const rightValue = node.rightString === true
            ? node.right
            : this._getOperandValue(node.right, factorResults);

        // 如果任何一边是 undefined 或 null，条件无法评估，返回 false
        // （JS 中 null < number 会隐式转换为 0 < number，导致误判）
        if (leftValue == null || rightValue == null) {
            return false;
        }

        // 字符串操作数仅支持等值比较（==/!=）；> < >= <= 对字符串恒 false
        // （防 JS 字典序隐式比较：'flap' > 5 / 'a' < 'b' 都是可比较但无意义）
        const isEqOp = node.operator === '==' || node.operator === '=' || node.operator === '!=';
        if (!isEqOp && (typeof leftValue === 'string' || typeof rightValue === 'string')) {
            return false;
        }

        switch (node.operator) {
            case '>':
                return leftValue > rightValue;
            case '<':
                return leftValue < rightValue;
            case '>=':
                return leftValue >= rightValue;
            case '<=':
                return leftValue <= rightValue;
            case '==':
            case '=':
                return leftValue === rightValue;
            case '!=':
                return leftValue !== rightValue;
            default:
                return false;
        }
    }

    /**
     * 获取操作数的值
     * @private
     * @param {string} operand - 操作数
     * @param {Map<string, number>|Object} factorResults - 因子计算结果
     * @returns {number|undefined} 值，如果不存在则返回 undefined
     */
    _getOperandValue(operand, factorResults) {
        // 尝试解析为数字
        if (!isNaN(parseFloat(operand))) {
            return parseFloat(operand);
        }

        // 从因子结果中获取
        if (factorResults instanceof Map) {
            const value = factorResults.get(operand);
            return value !== undefined ? value : undefined;
        }

        const value = factorResults[operand];
        return value !== undefined ? value : undefined;
    }

    /**
     * 评估条件表达式并返回满足比例
     * 适用于 AND 连接的多个条件，计算满足条件的百分比
     * @param {string} condition - 条件表达式
     * @param {Map<string, number>|Object} factorResults - 因子计算结果
     * @returns {number} 满足比例（0-100）
     */
    evaluateWithScore(condition, factorResults) {
        const ast = this.parseCondition(condition);
        const leafConditions = this._extractLeafConditions(ast);

        if (leafConditions.length === 0) {
            return 0;
        }

        let satisfiedCount = 0;
        for (const cond of leafConditions) {
            try {
                if (this._evaluateComparison(cond, factorResults)) {
                    satisfiedCount++;
                }
            } catch (e) {
                // 条件评估失败（例如字段不存在），视为不满足
            }
        }

        return (satisfiedCount / leafConditions.length) * 100;
    }

    /**
     * 提取AST中的所有叶子条件（COMPARISON节点）
     * @private
     * @param {Object} node - AST节点
     * @returns {Array} 叶子条件数组
     */
    _extractLeafConditions(node) {
        const conditions = [];

        if (!node) {
            return conditions;
        }

        switch (node.type) {
            case 'AND':
            case 'OR':
                // 递归提取左右子树的叶子条件
                conditions.push(...this._extractLeafConditions(node.left));
                conditions.push(...this._extractLeafConditions(node.right));
                break;

            case 'COMPARISON':
                // 叶子节点，直接添加
                conditions.push(node);
                break;
        }

        return conditions;
    }

    /**
     * 清除缓存
     */
    clearCache() {
        this._cache.clear();
    }
}

module.exports = { ConditionEvaluator };
