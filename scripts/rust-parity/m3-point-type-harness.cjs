'use strict';
/**
 * M3 point-type-routing fixture harness（零 DB 零网络）。
 *
 * 职责：
 *   1. 执行 record-m3-point-type-fixtures.cjs 录制的 fixtures（ops/expect 协议，schemaVersion 1，
 *      复用 scripts/rust-parity/core-fixture-codec.cjs 的 $jsNumber/$jsUndefined/$jsMap/$jsSet/$jsThrow）。
 *   2. 所有期望均由真实 require / Module._compile 加载 JS 源码执行得出，禁止手算。
 *
 * 坏注册表 / 坏 AST 注入方式（不修改仓库任何 JS 文件）：
 *   - 负例/坏注册表：用 Module._compile 重新加载 point-type-router.js / sell-point-type-router.js 的
 *     原始源码文本（独立模块实例，模块级 _astCache/_refCache 干净），在内存中修改导出数组
 *     POINT_TYPES / SELL_POINT_TYPES（mutations ops：set_active/set_condition/set_note/set_policy/
 *     set_premise/set_condition_text/set_condition_raw/set_raw_field/delete_field/reorder_normal），
 *     调真实 assertPointTypesValid / assertSellPointTypesValid / classify* 后丢弃该模块实例。
 *   - _refsOf 是模块私有函数：通过读取源码文本并追加 `module.exports.__m3Hooks = { refsOf: _refsOf, astOf: _astOf }`
 *     再由 Module._compile 编译（同样不落盘、不改仓库文件），只用于暴露 JS 真实 refs 数组（快照键序真相源）。
 *   - 原型链 jsOnly 用例：Object.create(proto) 与临时 Object.prototype 污染（finally 原样恢复），
 *     结果标 jsOnly + divergence DIV-M3-001，Rust 不据此判失败。
 *
 * 数据流约定：executeFixture(def) 接收已解码（$js* → JS 值）的 def；recorder 用 codec.decode 回放自检。
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const codec = require('./core-fixture-codec.cjs');

const { encode, decode, validateEncoded, sha256 } = codec;
const ROOT = path.resolve(__dirname, '..', '..');

const POINT_PATH = 'src/market-analysis/point-type-router.js';
const SELL_PATH = 'src/market-analysis/sell-point-type-router.js';

function hasOwn(obj, k) {
    return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, k);
}

function loadModuleFromSource(relPath, appendSrc) {
    const abs = path.join(ROOT, relPath);
    let src = fs.readFileSync(abs, 'utf8');
    if (appendSrc) src += '\n' + appendSrc + '\n';
    const m = new Module(abs, module);
    m.filename = abs;
    m.paths = Module._nodeModulePaths(path.dirname(abs));
    m._compile(src, abs);
    return m.exports;
}

function loadInstrumentedPointRouter() {
    return loadModuleFromSource(POINT_PATH, 'module.exports.__m3Hooks = { refsOf: _refsOf, astOf: _astOf };');
}
function loadInstrumentedSellRouter() {
    return loadModuleFromSource(SELL_PATH, 'module.exports.__m3Hooks = { refsOf: _refsOf, astOf: _astOf };');
}
function loadFreshPointRouter() {
    return loadModuleFromSource(POINT_PATH, null);
}
function loadFreshSellRouter() {
    return loadModuleFromSource(SELL_PATH, null);
}

function getEntry(list, m, label) {
    if (hasOwn(m, 'id')) {
        const e = list.find((t) => t && t.id === m.id);
        if (!e) throw new Error(`[harness] ${label} 找不到 id=${m.id}`);
        return e;
    }
    if (hasOwn(m, 'index')) {
        const e = list[m.index];
        if (!e) throw new Error(`[harness] ${label} 越界 index=${m.index}`);
        return e;
    }
    throw new Error(`[harness] ${label} mutation 缺 id/index`);
}

/**
 * 在内存注册表数组上应用 mutations（spec §5.1 ops）：
 *   set_active / set_condition / set_note / set_policy / set_premise /
 *   set_condition_text（sell 专用：condition = () => text）/
 *   set_condition_raw（condition = raw value，可造非函数）/ set_raw_field / delete_field /
 *   reorder_normal（{position:'first'|'middle'|'secondLast'}）/ append_type
 */
function applyMutations(list, mutations, label) {
    if (!Array.isArray(mutations)) throw new Error(`[harness] ${label} mutations 须为数组`);
    for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (!m || typeof m !== 'object') throw new Error(`[harness] ${label} mutations[${i}] 非法`);
        if (m.op === 'reorder_normal') {
            const idx = list.findIndex((t) => t && t.id === 'normal');
            if (idx < 0) throw new Error(`[harness] ${label} reorder_normal: 找不到 normal`);
            const [n] = list.splice(idx, 1);
            const pos = m.position === 'middle' ? Math.floor(list.length / 2)
                : (m.position === 'secondLast' ? Math.max(0, list.length - 1) : 0);
            list.splice(pos, 0, n);
            continue;
        }
        if (m.op === 'append_type') {
            list.push(m.entry);
            continue;
        }
        const e = getEntry(list, m, label);
        switch (m.op) {
            case 'set_active': e.active = m.value; break;
            case 'set_condition': e.condition = m.value; break;
            case 'set_condition_text': e.condition = () => m.value; break;
            case 'set_condition_raw': e.condition = m.value; break;
            case 'set_note': e.note = m.value; break;
            case 'set_policy': e.policy = m.value; break;
            case 'set_premise': e.premise = m.value; break;
            case 'set_raw_field': e[m.field] = m.value; break;
            case 'delete_field': delete e[m.field]; break;
            default:
                throw new Error(`[harness] ${label} 未知 mutation op: ${m.op}`);
        }
    }
}

/** REGULAR_ARM_CODES = 全部子码 − ACTIVATION_ONLY（与 factor-pre-buy-check.js L3386 同式；两常量均为 JS 导出） */
function deriveRegularArmCodes(FP) {
    const all = [];
    for (const codes of Object.values(FP.GATE_ARM_CODES)) for (const c of codes) if (!all.includes(c)) all.push(c);
    const only = FP.ACTIVATION_ONLY_ARM_CODES;
    return all.filter((c) => !only.has(c));
}

function gateModeOf(activation) {
    if (activation.fp === 'skip') return activation.fpActiveArms.length > 0 ? 'armed' : 'skip';
    if (activation.fpActiveArms.length > 0) return activation.fp === 'cheatOnly' ? 'cheatOnly_additive' : 'additive';
    return activation.fp; // 'all' | 'cheatOnly'
}

function withObjectPrototypePollution(protoFactors, fn) {
    const keys = Object.keys(protoFactors);
    const saved = keys.map((k) => ({
        k,
        had: Object.prototype.hasOwnProperty.call(Object.prototype, k),
        desc: Object.getOwnPropertyDescriptor(Object.prototype, k),
    }));
    try {
        for (const k of keys) {
            Object.defineProperty(Object.prototype, k, {
                value: protoFactors[k], writable: true, configurable: true, enumerable: true,
            });
        }
        return fn();
    } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
            const s = saved[i];
            if (s.had) Object.defineProperty(Object.prototype, s.k, s.desc);
            else delete Object.prototype[s.k];
        }
    }
}

class M3PointTypeFixtureRunner {
    constructor(def) {
        this.def = def;
        this.PTR = require(path.join(ROOT, POINT_PATH));
        this.SPTR = require(path.join(ROOT, SELL_PATH));
        this.MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
        this.GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
        this.FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
        this.EP = require(path.join(ROOT, 'src/trading-engine/core/entry-premise.js'));
        // 独立实例（_refsOf/_astOf 私有函数经源码追加导出；__proto__ 等原型污染用例不污染此实例缓存以外的状态）
        this.PTR_HOOKS = loadInstrumentedPointRouter();
        this.SPTR_HOOKS = loadInstrumentedSellRouter();
        this.REGULAR_ARM_CODES = new Set(deriveRegularArmCodes(this.FP));
        this.expect = {};
        this.opCount = 0;
    }

    _activeTable(ref) {
        const tables = this.def.activeTables;
        if (!tables || !hasOwn(tables, ref)) throw new Error(`[harness] activeTables 缺 ${ref}`);
        return tables[ref];
    }

    _resolveActiveById(op) {
        if (hasOwn(op, 'activeByIdRef')) return this._activeTable(op.activeByIdRef);
        if (hasOwn(op, 'activeByIdProto')) return Object.create(op.activeByIdProto);
        if (hasOwn(op, 'activeById')) return op.activeById;
        return undefined;
    }

    _factorKeys(op) {
        if (hasOwn(op, 'factorKeys')) return op.factorKeys;
        if (Array.isArray(this.def.factorKeys)) return this.def.factorKeys;
        throw new Error('[harness] 缺 factorKeys（op 与 fixture 顶层均无）');
    }

    _policyOf(op) {
        if (hasOwn(op, 'policy')) return op.policy;
        if (hasOwn(op, 'policyId')) {
            const t = this.PTR.POINT_TYPES.find((x) => x.id === op.policyId);
            if (!t) throw new Error(`[harness] policyId 不存在: ${op.policyId}`);
            return t.policy;
        }
        throw new Error('[harness] 需要 policy 或 policyId');
    }

    /** 引擎统一门层的 FP opts 分派（AbstractTradingEngine._gateLayerEvaluate L2152-2165 镜像） */
    _engineFpOpts(activation, pruneInactiveArms) {
        return {
            ...(activation.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
            ...(activation.fp !== 'skip' && activation.fpExempt.length ? { armExempt: activation.fpExempt } : {}),
            ...(activation.fp === 'skip' && activation.fpActiveArms.length ? { armAllow: activation.fpActiveArms } : {}),
            ...(activation.fp !== 'skip' && activation.fpActiveArms.length ? { armAdd: activation.fpActiveArms } : {}),
            pruneInactiveArms,
        };
    }

    _evaluateFactorPreBuyProbe(op) {
        const policy = this._policyOf(op);
        const activation = this.GL.resolveGateActivation(policy);
        const usage = this.GL.gateUsage(activation);
        const pruneInactiveArms = op.pruneInactiveArms !== false;
        if (!usage.fp) {
            return {
                fpCalled: false, pass: true, reason: null, arms: [], rawHits: [], version: null,
                gates: [], activatedGateIds: [], blockedGateIds: [], usage,
            };
        }
        const opts = { ...this._engineFpOpts(activation, pruneInactiveArms), trendFactors: op.trendFactors };
        const r = this.FP.evaluateFactorPreBuy(op.snapshot, opts);
        const selectedIds = Array.isArray(op.gateIds) ? op.gateIds : [];
        const gates = [];
        if (Array.isArray(r.gates)) {
            for (const g of r.gates) {
                if (selectedIds.includes(g.id)) {
                    gates.push({ id: g.id, hit: g.hit === true, activated: g.activated === true, blocked: g.blocked === true, code: g.code ?? null });
                }
            }
        }
        const allRows = Array.isArray(r.gates) ? r.gates : [];
        return {
            fpCalled: true,
            pass: r.pass === true,
            reason: r.reason ?? null,
            arms: Array.isArray(r.arms) ? r.arms.slice() : [],
            rawHits: Array.isArray(r.rawHits) ? r.rawHits.slice() : [],
            version: r.version ?? null,
            gates,
            activatedGateIds: allRows.filter((g) => g.activated === true).map((g) => g.id),
            blockedGateIds: allRows.filter((g) => g.blocked === true).map((g) => g.id),
            usage,
        };
    }

    _runOp(op) {
        const kind = op.op;
        switch (kind) {
            // ── 注册表 / 常量 dump ──
            case 'getRegistryDump': {
                const entries = this.PTR.POINT_TYPES.map((t) => {
                    const o = {};
                    for (const k of Object.keys(t)) o[k] = t[k];
                    return o;
                });
                return {
                    version: this.PTR.POINT_TYPE_VERSION,
                    count: entries.length,
                    exportKeys: Object.keys(this.PTR),
                    entries,
                    entryKeys: this.PTR.POINT_TYPES.map((t) => Object.keys(t)),
                    premiseKeyPresent: this.PTR.POINT_TYPES.map((t) => ({
                        id: t.id, premiseKeyPresent: Object.prototype.hasOwnProperty.call(t, 'premise'),
                    })),
                };
            }
            case 'getPointConstants': {
                const out = {};
                for (const k of Object.keys(this.PTR)) {
                    if (k === 'POINT_TYPES') continue;
                    const v = this.PTR[k];
                    if (typeof v === 'function') continue;
                    out[k] = v;
                }
                return out;
            }
            case 'getSellRegistryDump': {
                const entries = this.SPTR.SELL_POINT_TYPES.map((t) => ({
                    id: t.id,
                    active: t.active,
                    label: t.label,
                    conditionText: this.SPTR.sellPointTypeConditionText(t),
                    conditionIsFunction: typeof t.condition === 'function',
                    note: t.note,
                    policy: t.policy,
                    keys: Object.keys(t),
                }));
                return {
                    version: this.SPTR.SELL_POINT_TYPE_VERSION,
                    count: entries.length,
                    exportKeys: Object.keys(this.SPTR),
                    entries,
                };
            }
            case 'getSellConstants': {
                const keys = ['SELL_POINT_TYPE_VERSION', 'MEGA_CAP_FIRST_REACH_MAX_AGE_SEC', 'SELL_CAP_LINES',
                    'SELL_CAP_USD_PER_BNB', 'SELL_POLICY_VALUE_DOMAIN', 'STALL_QUIET_HOLD_MODES',
                    'STALL_QUIET_HOLD_DEFAULTS', 'ACTIVITY_HOLD_DEFAULTS'];
                const out = {};
                for (const k of keys) out[k] = this.SPTR[k];
                return out;
            }
            case 'getMarketMakerInfo':
                return {
                    types: this.MM.MARKET_MAKER_BUY_TYPES.slice(),
                    setSize: this.MM.MARKET_MAKER_BUY_TYPE_SET.size,
                    setMembers: [...this.MM.MARKET_MAKER_BUY_TYPE_SET],
                    condition: this.MM.marketMakerBuyTypeCondition(),
                    notCondition: this.MM.notMarketMakerBuyTypeCondition(),
                    exportKeys: Object.keys(this.MM),
                };
            case 'isMarketMakerBuyType':
                return this.MM.isMarketMakerBuyType(op.value);
            case 'getGateArmCodes': {
                const codes = this.FP.GATE_ARM_CODES;
                const all = [];
                for (const arr of Object.values(codes)) for (const c of arr) if (!all.includes(c)) all.push(c);
                return {
                    gateArmCodes: codes,
                    gateIds: Object.keys(codes),
                    gateIdCount: Object.keys(codes).length,
                    uniqueSubcodes: all,
                    uniqueSubcodeCount: all.length,
                    activationOnlyArmCodes: [...this.FP.ACTIVATION_ONLY_ARM_CODES],
                    activationOnlyCount: this.FP.ACTIVATION_ONLY_ARM_CODES.size,
                    regularArmCodes: [...this.REGULAR_ARM_CODES],
                    regularArmCodeCount: this.REGULAR_ARM_CODES.size,
                    cheatClassArmCodes: [...this.FP.CHEAT_CLASS_ARM_CODES],
                    cheatClassArmCodeCount: this.FP.CHEAT_CLASS_ARM_CODES.size,
                    derivedNote: 'regularArmCodes = 全部子码 − ACTIVATION_ONLY_ARM_CODES（与 factor-pre-buy-check.js REGULAR_ARM_CODES 同式）',
                };
            }
            case 'policyRefCounts': {
                const activateRefs = [];
                const exemptRefs = [];
                for (const t of this.PTR.POINT_TYPES) {
                    const p = t.policy || {};
                    if (Array.isArray(p.factorCheckArmActivate)) activateRefs.push(...p.factorCheckArmActivate);
                    if (Array.isArray(p.factorCheckArmExempt)) exemptRefs.push(...p.factorCheckArmExempt);
                }
                const subcodes = [];
                for (const arr of Object.values(this.FP.GATE_ARM_CODES)) for (const c of arr) if (!subcodes.includes(c)) subcodes.push(c);
                const uniq = (arr) => [...new Set(arr)];
                const union = uniq([...activateRefs, ...exemptRefs]);
                return {
                    activateRefCount: activateRefs.length,
                    activateUniqueNames: uniq(activateRefs),
                    exemptRefCount: exemptRefs.length,
                    exemptUniqueNames: uniq(exemptRefs),
                    unionUniqueCount: union.length,
                    refsNotInGateSubcodes: union.filter((c) => !subcodes.includes(c)),
                    dormantGateSubcodes: subcodes.filter((c) => !union.includes(c)),
                };
            }

            // ── 条件文本 / refs / derive ──
            case 'refsOf': {
                const mod = op.target === 'sell' ? this.SPTR_HOOKS : this.PTR_HOOKS;
                const list = op.target === 'sell' ? mod.SELL_POINT_TYPES : mod.POINT_TYPES;
                const t = list.find((x) => x.id === op.id);
                if (!t) throw new Error(`[harness] refsOf 找不到 id=${op.id}`);
                // JS 私有 _refsOf(type) 对 point normal（condition===null）直调 `type.condition.match` 会 TypeError；
                // 但 classifyPointType 的 normal 分支在 snapshot 循环前直接返回 {}，从不调用 _refsOf。
                // spec 附录 B 记 normal refs=0；Rust PointTypeRuntime.refs(normal) 应为 []。除非显式 rawRefsOf 才复现直调 throw。
                if (op.target !== 'sell' && t.condition == null && op.rawRefsOf !== true) return [];
                return mod.__m3Hooks.refsOf(t).slice();
            }
            case 'sellConditionText': {
                const t = this.SPTR.SELL_POINT_TYPES.find((x) => x.id === op.id);
                if (!t) throw new Error(`[harness] 找不到 sellPointType id=${op.id}`);
                return this.SPTR.sellPointTypeConditionText(t);
            }
            case 'sellConditionTextRaw': {
                let t;
                switch (op.mode) {
                    case 'null': t = null; break;
                    case 'undefined': t = undefined; break;
                    case 'emptyObject': t = {}; break;
                    case 'nullCondition': t = { condition: null }; break;
                    case 'nonString': t = { condition: () => 42 }; break;
                    case 'nullReturn': t = { condition: () => null }; break;
                    case 'undefinedReturn': t = { condition: () => undefined }; break;
                    case 'throwInCondition': t = { condition: () => { throw new Error('m3 condition boom'); } }; break;
                    default: throw new Error(`[harness] 未知 sellConditionTextRaw mode=${op.mode}`);
                }
                return this.SPTR.sellPointTypeConditionText(t);
            }
            case 'sellCapUsdNote':
                return this.SPTR.sellCapUsdNote(op.bnb);
            case 'deriveEarlyConfirmCondition':
                if (hasOwn(op, 'regularCondition')) return this.PTR.deriveEarlyConfirmCondition(op.regularCondition);
                return this.PTR.deriveEarlyConfirmCondition();
            case 'premiseNormalize': {
                const t = this.PTR.POINT_TYPES.find((x) => x.id === op.id);
                if (!t) throw new Error(`[harness] premiseNormalize 找不到 id=${op.id}`);
                return this.EP.normalizePremise(t, this.PTR.POINT_TYPES);
            }

            // ── 分类 ──
            case 'classifyPointType':
                return this.PTR.classifyPointType(op.factors, this._resolveActiveById(op));
            case 'classifySellPointType': {
                const factors = op.factors;
                if (hasOwn(op, 'opts')) return this.SPTR.classifySellPointType(factors, op.opts);
                if (op.oneArgOnly) return this.SPTR.classifySellPointType(factors);
                const opts = {};
                if (hasOwn(op, 'activeByIdRef')) opts.activeById = this._activeTable(op.activeByIdRef);
                if (hasOwn(op, 'activeById')) opts.activeById = op.activeById;
                if (hasOwn(op, 'policyById')) opts.policyById = op.policyById;
                return this.SPTR.classifySellPointType(factors, opts);
            }
            case 'classifyPointTypeWithMutations': {
                const mod = loadFreshPointRouter();
                applyMutations(mod.POINT_TYPES, op.mutations || [], 'point');
                return mod.classifyPointType(op.factors, this._resolveActiveById(op));
            }
            case 'classifySellPointTypeWithMutations': {
                const mod = loadFreshSellRouter();
                applyMutations(mod.SELL_POINT_TYPES, op.mutations || [], 'sell');
                if (hasOwn(op, 'opts')) return mod.classifySellPointType(op.factors, op.opts);
                const opts = {};
                if (hasOwn(op, 'activeByIdRef')) opts.activeById = this._activeTable(op.activeByIdRef);
                if (hasOwn(op, 'activeById')) opts.activeById = op.activeById;
                if (hasOwn(op, 'policyById')) opts.policyById = op.policyById;
                return mod.classifySellPointType(op.factors, opts);
            }
            case 'classifyPointTypeProtoInherited': {
                const obj = Object.create(op.protoFactors);
                if (op.ownFactors && typeof op.ownFactors === 'object') {
                    for (const k of Object.keys(op.ownFactors)) obj[k] = op.ownFactors[k];
                }
                return this.PTR.classifyPointType(obj, this._resolveActiveById(op));
            }
            case 'classifySellPointTypeProtoInherited': {
                const obj = Object.create(op.protoActiveById);
                if (op.ownActiveById && typeof op.ownActiveById === 'object') {
                    for (const k of Object.keys(op.ownActiveById)) obj[k] = op.ownActiveById[k];
                }
                const opts = { activeById: obj };
                if (hasOwn(op, 'policyById')) opts.policyById = op.policyById;
                return this.SPTR.classifySellPointType(op.factors, opts);
            }
            case 'classifyPointTypeObjectPrototypePollution':
                return withObjectPrototypePollution(op.prototypeFactors, () =>
                    this.PTR.classifyPointType(op.factors, this._resolveActiveById(op)));
            case 'classifySellPointTypeObjectPrototypePollution':
                return withObjectPrototypePollution(op.prototypeFactors, () =>
                    this.SPTR.classifySellPointType(op.factors, op.opts === undefined ? {} : op.opts));
            case 'classifyPointTypeThrowingGetter': {
                const obj = {};
                for (const k of Object.keys(op.ownFactors || {})) obj[k] = op.ownFactors[k];
                Object.defineProperty(obj, op.getterKey, {
                    enumerable: true, configurable: true,
                    get() { throw new Error('m3 getter boom'); },
                });
                return this.PTR.classifyPointType(obj, this._resolveActiveById(op));
            }

            // ── 启动防线 / 校验 / 覆盖 ──
            case 'assertPointTypesValid':
                return this.PTR.assertPointTypesValid(this._factorKeys(op));
            case 'assertPointTypesValidWithMutations': {
                const mod = loadFreshPointRouter();
                applyMutations(mod.POINT_TYPES, op.mutations || [], 'point');
                return mod.assertPointTypesValid(this._factorKeys(op));
            }
            case 'assertSellPointTypesValid':
                return this.SPTR.assertSellPointTypesValid(this._factorKeys(op));
            case 'assertSellPointTypesValidWithMutations': {
                const mod = loadFreshSellRouter();
                applyMutations(mod.SELL_POINT_TYPES, op.mutations || [], 'sell');
                return mod.assertSellPointTypesValid(this._factorKeys(op));
            }
            case 'assertLegPointTypeBindings':
                return this.PTR.assertLegPointTypeBindings(op.buyLegs, op.moduleEnabled);
            case 'resolvePointTypeOverride':
                return hasOwn(op, 'cfg') ? this.PTR.resolvePointTypeOverride(op.cfg) : this.PTR.resolvePointTypeOverride();
            case 'resolvePointTypeCardQuota':
                return hasOwn(op, 'cfg') ? this.PTR.resolvePointTypeCardQuota(op.cfg) : this.PTR.resolvePointTypeCardQuota();
            case 'effectivePointTypeActive':
                return hasOwn(op, 'override') ? this.PTR.effectivePointTypeActive(op.override) : this.PTR.effectivePointTypeActive();
            case 'resolveSellPointTypeOverride':
                return hasOwn(op, 'cfg') ? this.SPTR.resolveSellPointTypeOverride(op.cfg) : this.SPTR.resolveSellPointTypeOverride();
            case 'resolveSellPointTypePolicyOverride':
                return hasOwn(op, 'cfgPolicy') ? this.SPTR.resolveSellPointTypePolicyOverride(op.cfgPolicy) : this.SPTR.resolveSellPointTypePolicyOverride();
            case 'effectiveSellPointTypeActive':
                return hasOwn(op, 'override') ? this.SPTR.effectiveSellPointTypeActive(op.override) : this.SPTR.effectiveSellPointTypeActive();
            case 'effectiveSellPointTypePolicy': {
                const t = this.SPTR.SELL_POINT_TYPES.find((x) => x.id === op.id);
                if (!t) throw new Error(`[harness] effectiveSellPointTypePolicy 找不到 id=${op.id}`);
                return this.SPTR.effectiveSellPointTypePolicy(t, op.policyById === undefined ? null : op.policyById);
            }
            case 'effectiveSellPointTypePolicyRefIdentity': {
                const t = this.SPTR.SELL_POINT_TYPES.find((x) => x.id === op.id);
                if (!t) throw new Error(`[harness] refIdentity 找不到 id=${op.id}`);
                return this.SPTR.effectiveSellPointTypePolicy(t, op.policyById === undefined ? null : op.policyById) === t.policy;
            }
            case 'effectivePolicyObject':
                return hasOwn(op, 'defaults')
                    ? this.SPTR.effectivePolicyObject(op.policy, op.dim, op.defaults)
                    : this.SPTR.effectivePolicyObject(op.policy, op.dim);
            case 'validatePolicyDims': {
                const where = hasOwn(op, 'where') ? op.where : '类型 test policy';
                return hasOwn(op, 'dims') ? this.SPTR.validatePolicyDims(op.dims, where) : this.SPTR.validatePolicyDims(undefined, where);
            }

            // ── 门层 policy → activation / usage / FP 臂激活 ──
            case 'resolveGateActivation':
                return this.GL.resolveGateActivation(hasOwn(op, 'policy') ? op.policy : null);
            case 'gateUsage':
                return this.GL.gateUsage(hasOwn(op, 'activation') ? op.activation : null);
            case 'gateProbe': {
                const policy = this._policyOf(op);
                const activation = this.GL.resolveGateActivation(policy);
                const usage = this.GL.gateUsage(activation);
                const regularArmsInAllow = activation.fpActiveArms.filter((c) => this.REGULAR_ARM_CODES.has(c));
                let regularNeeded = false;
                if (usage.fp) {
                    if (activation.fp === 'cheatOnly') regularNeeded = false;
                    else if (activation.fp !== 'skip') regularNeeded = true;
                    else regularNeeded = activation.fpActiveArms.some((c) => this.REGULAR_ARM_CODES.has(c));
                }
                return {
                    activation,
                    usage,
                    mode: gateModeOf(activation),
                    regularArmsInAllow,
                    regularNeededPruneTrue: regularNeeded,
                };
            }
            case 'gateActivated':
                return this.FP.gateActivated(
                    op.gateId,
                    hasOwn(op, 'armClass') ? op.armClass : null,
                    hasOwn(op, 'exempt') ? op.exempt : [],
                    hasOwn(op, 'allow') ? op.allow : null,
                    hasOwn(op, 'addOnly') ? op.addOnly : null,
                );
            case 'filterArmsByClass':
                return this.FP.filterArmsByClass(
                    op.parts,
                    hasOwn(op, 'armClass') ? op.armClass : null,
                    hasOwn(op, 'exempt') ? op.exempt : [],
                    hasOwn(op, 'allow') ? op.allow : null,
                    hasOwn(op, 'add') ? op.add : null,
                );
            case 'evaluateFactorPreBuyProbe':
                return this._evaluateFactorPreBuyProbe(op);

            default:
                throw new Error(`[harness] 未知 op: ${kind}`);
        }
    }

    run() {
        const ops = Array.isArray(this.def.ops) ? this.def.ops : [];
        for (let i = 0; i < ops.length; i++) {
            const op = ops[i];
            if (!op || typeof op.op !== 'string') throw new Error(`[harness] ops[${i}] 非法`);
            let result;
            let thrown = null;
            try {
                result = this._runOp(op);
            } catch (e) {
                thrown = e;
            }
            if (op.expectId !== undefined) {
                if (hasOwn(this.expect, op.expectId)) {
                    throw new Error(`[harness] ops[${i}] expectId 重复: ${op.expectId}`);
                }
                if (thrown) {
                    this.expect[op.expectId] = encode(thrown instanceof Error ? thrown : new Error(String(thrown)));
                } else {
                    this.expect[op.expectId] = encode(result);
                }
                this.opCount++;
            } else if (thrown) {
                throw new Error(`[harness] ops[${i}] ${op.op} 未声明 expectId 但抛错: ${thrown && thrown.message}`);
            }
        }
        return this;
    }
}

function validateFixtureShape(def) {
    if (!Array.isArray(def.ops)) throw new Error('[harness] def.ops 须为数组');
    const declared = def.expectIds;
    if (declared !== undefined) {
        if (!Array.isArray(declared)) throw new Error('[harness] expectIds 须为数组');
        const set = new Set(declared);
        if (set.size !== declared.length) throw new Error('[harness] expectIds 有重复');
        const fromOps = [];
        for (const op of def.ops) if (op.expectId !== undefined) fromOps.push(op.expectId);
        if (fromOps.length !== set.size) throw new Error(`[harness] expectIds 数量 ${set.size} != ops expectId ${fromOps.length}`);
        for (const id of fromOps) if (!set.has(id)) throw new Error(`[harness] expectIds 少声明 ${id}`);
        for (const id of declared) if (!fromOps.includes(id)) throw new Error(`[harness] expectIds 多声明 ${id}`);
    }
    const jsOnly = def.jsOnlyExpectIds;
    if (jsOnly !== undefined) {
        if (!Array.isArray(jsOnly)) throw new Error('[harness] jsOnlyExpectIds 须为数组');
        const fromOps = def.ops.filter((o) => o.jsOnly === true).map((o) => o.expectId);
        if (new Set(jsOnly).size !== jsOnly.length) throw new Error('[harness] jsOnlyExpectIds 有重复');
        if (fromOps.length !== jsOnly.length || fromOps.some((id, i) => !jsOnly.includes(id))) {
            throw new Error(`[harness] jsOnlyExpectIds 与 ops jsOnly 不一致: ops=${JSON.stringify(fromOps)} header=${JSON.stringify(jsOnly)}`);
        }
    } else {
        for (const op of def.ops) {
            if (op.jsOnly === true) throw new Error(`[harness] op ${op.expectId} 标 jsOnly 但缺 jsOnlyExpectIds`);
        }
    }
}

/**
 * 执行已解码 fixture（def.ops 内参数为 JS 值，$js* 已还原）。
 * 返回 { expect, expectIds, jsOnlyExpectIds }；若 def.expect 存在则逐键严格比对。
 */
function executeFixture(def, options = {}) {
    validateFixtureShape(def);
    const runner = new M3PointTypeFixtureRunner(def);
    runner.run();
    const out = {
        expect: runner.expect,
        expectIds: Object.keys(runner.expect),
        jsOnlyExpectIds: Array.isArray(def.jsOnlyExpectIds) ? def.jsOnlyExpectIds.slice() : [],
    };
    if (def.expect !== undefined && options.verify !== false) {
        const expected = def.expect;
        if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) {
            throw new Error('[harness] def.expect 须为对象');
        }
        const expKeys = Object.keys(expected);
        if (expKeys.length !== out.expectIds.length) {
            throw new Error(`[harness] expect 键数 ${expKeys.length} != 实际 ${out.expectIds.length}`);
        }
        for (const k of expKeys) {
            if (!hasOwn(out.expect, k)) throw new Error(`[harness] 实际缺 expect 键 ${k}`);
            const a = JSON.stringify(out.expect[k]);
            const b = JSON.stringify(expected[k]);
            if (a !== b) throw new Error(`[harness] expect[${k}] 不符:\n  actual=${a}\n  fixture=${b}`);
        }
        for (const k of out.expectIds) {
            if (!hasOwn(expected, k)) throw new Error(`[harness] fixture.expect 缺键 ${k}`);
        }
    }
    return out;
}

module.exports = {
    ROOT, POINT_PATH, SELL_PATH,
    encode, decode, validateEncoded, sha256,
    loadModuleFromSource, loadInstrumentedPointRouter, loadInstrumentedSellRouter,
    loadFreshPointRouter, loadFreshSellRouter,
    applyMutations, deriveRegularArmCodes, gateModeOf,
    M3PointTypeFixtureRunner, executeFixture,
};
