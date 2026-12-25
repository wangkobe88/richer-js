'use strict';
/**
 * M2-T9 independent coverage fixtures (backtest-engine.md §6.3 / §10 T9 / §11.3).
 *
 * Every expected value is produced by executing the REAL JS oracle modules
 * (zero hand-computed expectations, zero DB/network):
 *
 *   bt-pt-<id>-001  (29)  pointType classification through real
 *                         `point-type-router.js#classifyPointType` + real
 *                         `core/gate-layer.js#resolveGateActivation/gateUsage`.
 *                         Inputs are the plain-JSON cases from the M3 truth set
 *                         (`rust/fixtures/analysis/point-type/classify_point_truth.json`),
 *                         re-executed here; all hit+near-miss ops per target type
 *                         are covered (171 cases total).
 *   bt-spt-<id>-001 (7)   sellPointType classification with real
 *                         `sell-point-type-router.js#classifySellPointType` /
 *                         `resolveSellPointTypePolicyOverride`, plus the sell-path
 *                         gate-layer oracle (`core/sell-gate-layer.js#judgeSellGateLayer`
 *                         after real `core/factor-sell-filter.js#normalizeFactorSellFilterConfig`).
 *                         Also records the exact factors/config for the M2 runtime
 *                         sell-path replay test (`m2_t9_fixtures.rs`).
 *   bt-arm-<code>-001 (119) per gate arm: M2 unified gate-layer seam oracle =
 *                         real `factor-pre-buy-check.js#evaluateFactorPreBuy`
 *                         wrapped like `BuyPointCheckService` (`{status:'assessed',...}`)
 *                         + real `gate-layer.js#decideGateLayer/buildGateLayerSection`
 *                         with policy activation from the M3 factor-check op
 *                         (`rust/fixtures/analysis/factor-checks/**`, plain JSON
 *                         snapshot/opts) — hit case (arm activated ∧ hit, blocked)
 *                         + inactive case (policy skips FP: no arm row, pass).
 *   bt-key-*  (2)         full 490-key FA factor map through real
 *                         `FactorBuilder.buildFactorValuesForTimeSeries` (fire frame
 *                         key order + pass-through/type values + 490-key set hash).
 *
 * Scope note (honest): the bt-arm fixtures exercise the M2 gate-layer seam
 * (`richer_backtest::backtest_runtime` calls the same `evaluate_gate_layer_pure`
 * + `FactorChecksGateKernel` + `FactorChecksPreBuyJudge` wiring) with a prebuilt
 * snapshot (no tick→snapshot rebuild); bt-pt/bt-key are backtest factor/classifier
 * stages; bt-spt fixtures additionally drive the real M2 `ReplayEngine` +
 * `BacktestRuntime` buy→sell path. Full ReplayEngine tick replay for all 119 arms
 * and 182 large windows remain open T9 gaps (reported in m2-coverage-report.json).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256Hex(s) {
    return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function readJson(relRoot, rel) {
    return JSON.parse(fs.readFileSync(path.join(relRoot, rel), 'utf8'));
}

function plainRoundTrip(v, what) {
    // Inputs feeding JSON fixtures must be plain JSON (no $js codec tokens / NaN / undefined).
    const s = JSON.stringify(v);
    if (s === undefined) throw new Error(`not JSON-serializable: ${what}`);
    if (s.includes('$js')) throw new Error(`codec-encoded value in ${what}`);
    return JSON.parse(s);
}

function collectArmCandidates(root) {
    const FP = require(path.join(root, 'src/market-analysis/factor-pre-buy-check.js'));
    const codec = require(path.join(root, 'scripts/rust-parity/core-fixture-codec.cjs'));
    const dir = path.join(root, 'rust/fixtures/analysis/factor-checks');
    const out = [];
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json') && x !== 'index.json').sort()) {
        const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        for (const fx of d.fixtures || []) {
            for (const o of fx.ops || []) {
                if (o.op !== 'fp.evaluateSummary') continue;
                const exp = (fx.expect || {})[o.expectId];
                if (!exp) continue;
                out.push({ file: f, fixtureId: fx.id, expectId: o.expectId, op: o, exp });
            }
        }
    }
    return { FP, codec, candidates: out };
}

/** Build a gate-layer policy from an M3 factor-check op opts (mirror of
 *  AbstractTradingEngine._gateLayerEvaluate FP opts dispatch, inverted).
 *  Returns { policy, note } or null when opts cannot be expressed. */
function policyFromFpOpts(opts) {
    const O = opts || {};
    const base = { actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' };
    if (O.armClass === 'cheat') {
        return { policy: { ...base, factorCheckArms: 'cheatOnly' }, note: 'armClass=cheat -> factorCheckArms=cheatOnly' };
    }
    const hasAllow = Array.isArray(O.armAllow) && O.armAllow.length > 0;
    const hasAdd = Array.isArray(O.armAdd) && O.armAdd.length > 0;
    const hasExempt = Array.isArray(O.armExempt) && O.armExempt.length > 0;
    if (hasAllow) {
        const p = { ...base, factorCheckArms: 'skip', factorCheckArmActivate: O.armAllow.slice() };
        return {
            policy: p,
            note: hasAdd
                ? 'M3 op carried both armAllow and armAdd; M2 gate-layer policy uses skip+armActivate (armAllow)'
                : 'skip+factorCheckArmActivate (armed mode)',
        };
    }
    if (hasAdd) {
        const p = { ...base, factorCheckArms: 'all', factorCheckArmActivate: O.armAdd.slice() };
        if (hasExempt) p.factorCheckArmExempt = O.armExempt.slice();
        return { policy: p, note: 'factorCheckArms=all + factorCheckArmActivate (armAdd)' };
    }
    return { policy: { ...base, factorCheckArms: 'all' }, note: 'regular arm chain (no armAllow/armAdd)' };
}

/** JS mirror of the FP service + pure gate-layer decision for prebuilt snapshots.
 *  `GL` = core/gate-layer.js, `FP` = factor-pre-buy-check.js. */
function oracleFpArmCase(GL, FP, policy, snapshot, trendFactors, prepAnchorTickCount) {
    const activation = GL.resolveGateActivation(policy);
    const usage = GL.gateUsage(activation);
    const prep = {
        ok: true,
        status: 'ok',
        pull: { anchorTickCount: prepAnchorTickCount, capped: false, complete: true },
        snapshot,
        anchorTickCount: prepAnchorTickCount,
        capped: false,
    };
    let fp = null;
    if (usage.fp) {
        const fpOpts = {
            prebuilt: prep,
            ...(activation.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
            ...(activation.fp !== 'skip' && activation.fpExempt.length ? { armExempt: activation.fpExempt } : {}),
            ...(activation.fp === 'skip' && activation.fpActiveArms.length ? { armAllow: activation.fpActiveArms } : {}),
            ...(activation.fp !== 'skip' && activation.fpActiveArms.length ? { armAdd: activation.fpActiveArms } : {}),
            pruneInactiveArms: true,
            trendFactors: trendFactors || {},
        };
        // BuyPointCheckService.evaluateFactorPreBuy wraps the judge verdict:
        //   return { status: 'assessed', ...verdict };
        fp = { status: 'assessed', ...FP.evaluateFactorPreBuy(snapshot, fpOpts) };
    }
    const dec = GL.decideGateLayer({
        activation, prep, fp, tpa: null, af: null, cheat: null, bp: null,
        passLevels: ['good', 'neutral'],
    });
    const gateLayer = GL.buildGateLayerSection({
        activation, prep, rows: dec.sections.factorCheck.gates,
        primary: dec.primary, pass: dec.pass, pointTypeInfo: null,
    });
    const metaUpdate = { ...dec.sections, gateLayer };
    return plainRoundTrip({
        pass: dec.pass,
        reason: dec.reason ?? null,
        primary: dec.primary ?? null,
        t189SbwBurst: dec.t189SbwBurst === true,
        statusUpdate: dec.statusUpdate ?? null,
        faProjection: dec.faProjection ?? null,
        sections: dec.sections,
        gateLayer,
        metaUpdate,
        activation,
        usage,
    }, 'arm oracle output');
}

function buildPointTypeFixtures(root, baseDoc) {
    const PTR = require(path.join(root, 'src/market-analysis/point-type-router.js'));
    const GL = require(path.join(root, 'src/trading-engine/core/gate-layer.js'));
    const truth = readJson(root, 'rust/fixtures/analysis/point-type/classify_point_truth.json');
    const docs = [];
    for (const pt of PTR.POINT_TYPES) {
        const id = pt.id;
        const ops = truth.ops.filter((o) => o.targetType === id && o.factors
            && typeof o.factors === 'object' && !Array.isArray(o.factors)
            && !JSON.stringify(o.factors).includes('$js'));
        if (ops.length === 0) throw new Error(`no plain-JSON truth ops for pointType ${id}`);
        const activeTables = {};
        const cases = [];
        let hasHit = false;
        let hasMiss = false;
        for (const o of ops) {
            let ref;
            let activeById;
            if (o.activeByIdRef) {
                if (!truth.activeTables || !truth.activeTables[o.activeByIdRef]) {
                    throw new Error(`missing active table ${o.activeByIdRef} for ${id}`);
                }
                ref = o.activeByIdRef;
                activeById = truth.activeTables[ref];
                activeTables[ref] = activeById;
            } else {
                ref = `inline:${o.expectId}`;
                activeById = o.activeById || null;
                if (activeById) activeTables[ref] = activeById;
            }
            const result = PTR.classifyPointType(o.factors, activeById);
            const activation = GL.resolveGateActivation(result && result.policy);
            const usage = GL.gateUsage(activation);
            if (result && result.type === id) hasHit = true;
            else hasMiss = true;
            const truthExp = truth.expect && truth.expect[o.expectId];
            if (truthExp === undefined) throw new Error(`truth expect missing ${o.expectId}`);
            // Re-executed real JS must reproduce the recorded M3 truth value.
            if (JSON.stringify(result) !== JSON.stringify(truthExp)) {
                throw new Error(`pointType truth drift ${o.expectId}: ${JSON.stringify(result)} != ${JSON.stringify(truthExp)}`);
            }
            cases.push(plainRoundTrip({
                name: o.expectId,
                factors: o.factors,
                activeRef: ref,
                result,
                activation,
                usage,
            }, `bt-pt ${id} case ${o.expectId}`));
        }
        if (!hasHit || !hasMiss) throw new Error(`bt-pt ${id}: need both hit and miss cases (hit=${hasHit} miss=${hasMiss})`);
        const fid = `bt-pt-${id}-001`;
        docs.push(baseDoc(
            fid,
            { kind: 'point_type_classify', activeTables, cases },
            {
                cases: cases.map((c) => ({
                    name: c.name, result: c.result, activation: c.activation, usage: c.usage,
                })),
                notes: 'Real JS point-type-router.classifyPointType + core/gate-layer resolveGateActivation/gateUsage; inputs from classify_point_truth (re-executed, truth cross-checked). Rust replay runs the M2 backtest classifier (richer_strategy::classify_point_type) and M3 gate-layer activation/gate_usage.',
            },
            { coverage: { pointTypes: { [id]: [fid] }, sellPointTypes: {}, gateArms: {}, factorKeys: {} } },
        ));
    }
    return docs;
}

function pickSptFactors(root, id, SPTR, wantHit) {
    const codec = require(path.join(root, 'scripts/rust-parity/core-fixture-codec.cjs'));
    const truth = readJson(root, 'rust/fixtures/analysis/point-type/classify_sell_truth.json');
    const used = new Set();
    const picked = [];
    for (const o of truth.ops) {
        let factors;
        try { factors = codec.decode(o.factors); } catch { continue; }
        if (!factors || typeof factors !== 'object' || Array.isArray(factors)) continue;
        if (JSON.stringify(factors).includes('$js')) continue;
        let rt;
        try { rt = JSON.parse(JSON.stringify(factors)); } catch { continue; }
        if (rt === null || typeof rt !== 'object' || JSON.stringify(rt) !== JSON.stringify(factors)) continue;
        let res;
        try { res = SPTR.classifySellPointType(rt); } catch { continue; }
        if (!res || typeof res.type !== 'string') continue;
        const hit = res.type === id;
        if (hit !== wantHit) continue;
        const key = JSON.stringify(rt);
        if (used.has(key)) continue;
        used.add(key);
        picked.push({ factors: rt, result: res, sourceExpectId: o.expectId });
        if (picked.length >= (wantHit ? 4 : 1)) break;
    }
    return picked;
}

function buildSellPointTypeFixtures(root, baseDoc) {
    const SPTR = require(path.join(root, 'src/market-analysis/sell-point-type-router.js'));
    const SGL = require(path.join(root, 'src/trading-engine/core/sell-gate-layer.js'));
    const FSF = require(path.join(root, 'src/trading-engine/core/factor-sell-filter.js'));
    // Real sell-path runtime scenario template (M2 ReplayEngine buy -> sell).
    const fsfConfig = { enabled: true };
    const norm = FSF.normalizeFactorSellFilterConfig(fsfConfig);
    if (!norm.normalized) throw new Error('factorSellFilter {enabled:true} failed to normalize');
    const sellLeg = {
        id: 'sell_1', name: 'Sell', action: 'sell', priority: 1,
        condition: 'currentPrice > 0', bypassDebounce: true,
    };
    const buyLeg = {
        id: 'buy_1', name: 'Buy', action: 'buy', priority: 1,
        condition: 'currentPrice > 0',
    };
    const baseFactors = {
        currentPrice: 0.5, currentPriceBnb: 0.5, profitPercent: 0, currentVsLaunchPct: 5,
        peakProfitPct: 0, chg5Pct: 0, actTotalBnb30s: 0, tradeCount: 1, tokenAgeSec: 30,
        realHoldDuration: 0,
    };
    const scenarioByType = {
        market_maker_loss: { boughtByPointType: 'market_maker_regular_pit', profitPercent: -30, marketCap: 5 },
        mega_cap: { boughtByPointType: 'market_maker_regular_pit', marketCap: 45, tokenAgeAtMcap40Sec: 100 },
        ultra_cap: { boughtByPointType: 'normal', marketCap: 30, tokenAgeAtMcap40Sec: 100 },
        high_cap: { marketCap: 15 },
        mid_cap: { marketCap: 10 },
        low_cap: { marketCap: 7 },
        normal: { marketCap: 5 },
    };
    const docs = [];
    for (const t of SPTR.SELL_POINT_TYPES) {
        const id = t.id;
        const hits = pickSptFactors(root, id, SPTR, true);
        const misses = pickSptFactors(root, id, SPTR, false);
        if (hits.length === 0) throw new Error(`no plain-object hit factors for sellPointType ${id}`);
        if (misses.length === 0) throw new Error(`no plain-object miss factors for sellPointType ${id}`);
        // Policy override: '*' star + per-type own dims (exercises merge + validation).
        const policyCfg = { '*': { smartHold: 'skip' }, [id]: { famousHold: 'skip', spikeExempt: 'active' } };
        const policyById = SPTR.resolveSellPointTypePolicyOverride(policyCfg);
        const activeById = SPTR.effectiveSellPointTypeActive(null);
        const classifyCases = [];
        for (const c of [...hits, ...misses]) {
            const result = SPTR.classifySellPointType(c.factors, { activeById, policyById });
            classifyCases.push(plainRoundTrip({
                name: c.sourceExpectId,
                factors: c.factors,
                result,
            }, `bt-spt ${id} classify`));
        }
        const hitResult = classifyCases[0].result;
        if (!hitResult || hitResult.type !== id) throw new Error(`bt-spt ${id} hit classification mismatch`);
        const factors = { ...baseFactors, ...(scenarioByType[id] || {}) };
        const oracle = SGL.judgeSellGateLayer(norm.normalized, factors, sellLeg, activeById, policyById);
        if (!oracle.pointType || oracle.pointType.type !== id) {
            throw new Error(`bt-spt ${id} scenario classifies as ${oracle.pointType && oracle.pointType.type}`);
        }
        if (oracle.blocked) throw new Error(`bt-spt ${id} scenario unexpectedly blocked: ${oracle.rule}`);
        const fid = `bt-spt-${id}-001`;
        docs.push(baseDoc(
            fid,
            {
                kind: 'sell_point_type_runtime',
                activeById,
                policyCfg,
                factors,
                factorSellFilter: fsfConfig,
                buyLeg,
                sellLeg,
                classifyCases,
            },
            {
                classifyCases: classifyCases.map((c) => ({ name: c.name, result: c.result })),
                runtime: {
                    pointType: oracle.pointType,
                    gateLayer: oracle.gateLayer,
                    blocked: oracle.blocked,
                    rule: oracle.rule,
                },
                notes: 'classifyCases from real JS sell-point-type-router.classifySellPointType (active table + policy override); runtime from real JS sell-gate-layer.judgeSellGateLayer on normalizeFactorSellFilterConfig output. Rust m2_t9 test drives ReplayEngine+BacktestRuntime buy->sell and asserts sell signal metadata.sellPointType/sellGateLayer against runtime oracle (id/executed_at rows not asserted in this fixture).',
            },
            { coverage: { pointTypes: {}, sellPointTypes: { [id]: [fid] }, gateArms: {}, factorKeys: {} } },
        ));
    }

    // Active-table fallback + dirty-config rejection (honest error text parity).
    {
        const fid = 'bt-spt-active-fallback-001';
        const cfgActive = { active: { high_cap: false, mid_cap: false } };
        const override = SPTR.resolveSellPointTypeOverride(cfgActive);
        const activeTable = SPTR.effectiveSellPointTypeActive(override);
        const cases = [
            { name: 'fallback_mid_to_low', factors: { marketCap: 15 }, expectType: 'low_cap' },
            { name: 'floor_normal', factors: { marketCap: 5 }, expectType: 'normal' },
        ].map((c) => ({ name: c.name, factors: c.factors, result: SPTR.classifySellPointType(c.factors, { activeById: activeTable }) }));
        if (cases[0].result.type !== 'low_cap' || cases[1].result.type !== 'normal') {
            throw new Error('bt-spt-active-fallback oracle mismatch');
        }
        const tryThrow = (fn) => { try { fn(); return null; } catch (e) { return { name: e.name, message: e.message }; } };
        const dirty = [
            { name: 'dirty_active_unknown_type', op: 'resolveSellPointTypeOverride', input: { active: { no_such_type: false } } },
            { name: 'dirty_active_normal_false', op: 'resolveSellPointTypeOverride', input: { active: { normal: false } } },
            { name: 'dirty_policy_unknown_type', op: 'resolveSellPointTypePolicyOverride', input: { no_such_type: { famousHold: 'skip' } } },
            { name: 'dirty_policy_bad_value', op: 'resolveSellPointTypePolicyOverride', input: { high_cap: { famousHold: 'nope' } } },
            { name: 'dirty_policy_empty', op: 'resolveSellPointTypePolicyOverride', input: {} },
        ].map((c) => ({
            name: c.name, op: c.op, input: c.input,
            throws: tryThrow(() => (c.op === 'resolveSellPointTypeOverride'
                ? SPTR.resolveSellPointTypeOverride(c.input)
                : SPTR.resolveSellPointTypePolicyOverride(c.input))),
        }));
        for (const d of dirty) if (!d.throws) throw new Error(`expected throw for ${d.name}`);
        docs.push(baseDoc(
            fid,
            { kind: 'sell_point_type_active_policy', activeCfg: cfgActive, cases, dirty },
            {
                activeTable,
                cases: cases.map((c) => ({ name: c.name, result: c.result })),
                dirty: dirty.map((d) => ({ name: d.name, op: d.op, input: d.input, throws: d.throws })),
                notes: 'Real JS resolveSellPointTypeOverride/effectiveSellPointTypeActive + classifySellPointType fallback; dirty override/policy throws captured verbatim (name/message) from real JS.',
            },
            { coverage: { pointTypes: {}, sellPointTypes: { ['low_cap']: [fid], ['normal']: [fid] }, gateArms: {}, factorKeys: {} } },
        ));
    }
    return docs;
}

function buildArmFixtures(root, baseDoc) {
    const GL = require(path.join(root, 'src/trading-engine/core/gate-layer.js'));
    const FP = require(path.join(root, 'src/market-analysis/factor-pre-buy-check.js'));
    const MATRIX = readJson(root, 'docs/rust-migration/pointtype-arm-matrix.json');
    const { codec, candidates } = collectArmCandidates(root);
    const prepAnchorTickCount = 3;
    const docs = [];
    for (const code of MATRIX.gateArms.codes) {
        let picked = null;
        for (const cand of candidates) {
            const ids = new Set([
                ...(cand.exp.arms || []), ...(cand.exp.rawHits || []),
                cand.exp.row && cand.exp.row.id, cand.exp.row && cand.exp.row.code,
            ].filter(Boolean));
            if (!ids.has(code)) continue;
            const decoded = codec.decode(cand.op.input);
            const args = (decoded && decoded.args) || [];
            if (args.length < 2) continue;
            let snapshot;
            let opts;
            try {
                snapshot = plainRoundTrip(args[0], `arm ${code} snapshot`);
                opts = plainRoundTrip(args[1], `arm ${code} opts`);
            } catch (_e) { continue; }
            if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) continue;
            if (!opts || typeof opts !== 'object' || Array.isArray(opts)) continue;
            const mapped = policyFromFpOpts(opts);
            const trendFactors = (opts.trendFactors && typeof opts.trendFactors === 'object' && !Array.isArray(opts.trendFactors))
                ? opts.trendFactors : {};
            const oracle = oracleFpArmCase(GL, FP, mapped.policy, snapshot, trendFactors, prepAnchorTickCount);
            const rows = oracle.sections.factorCheck.gates || [];
            const armRow = rows.find((r) => r.id === code);
            if (!armRow || armRow.activated !== true || armRow.hit !== true) continue;
            if (oracle.pass !== false) throw new Error(`arm ${code} hit case unexpectedly passes`);
            picked = {
                source: { file: cand.file, fixtureId: cand.fixtureId, expectId: cand.expectId },
                policyNote: mapped.note,
                policy: mapped.policy,
                snapshot,
                trendFactors,
                oracle,
            };
            break;
        }
        if (!picked) throw new Error(`no gate-layer hit op for arm ${code}`);
        const inactivePolicy = { factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' };
        const inactiveOracle = oracleFpArmCase(GL, FP, inactivePolicy, {}, {}, prepAnchorTickCount);
        if (inactiveOracle.pass !== true) throw new Error(`arm ${code} inactive case must pass`);
        if ((inactiveOracle.sections.factorCheck.gates || []).length !== 0) {
            throw new Error(`arm ${code} inactive case must have no gate rows`);
        }
        const fid = `bt-arm-${code}-001`;
        docs.push(baseDoc(
            fid,
            {
                kind: 'gate_layer_arm',
                token: {
                    token: '0x' + '11'.repeat(20), symbol: 'ARM', name: 'Arm Probe', platform: 'fourmeme',
                    createdAt: 1700000000, creatorAddress: '0x' + '22'.repeat(20),
                },
                faState: { totalSupply: 1000000, platform: 'fourmeme', creatorAddress: '0x' + '22'.repeat(20) },
                strategy: { id: 'bt_arm_probe', name: 'BT Arm Probe', action: 'buy' },
                signalId: `sig-${fid}`,
                experimentId: 'exp-bt-arm',
                prep: { anchorTickCount: prepAnchorTickCount, capped: false },
                source: picked.source,
                cases: [
                    { name: 'hit', policy: picked.policy, snapshot: picked.snapshot, trendFactors: picked.trendFactors },
                    { name: 'inactive', policy: inactivePolicy, snapshot: {}, trendFactors: {} },
                ],
            },
            {
                cases: [
                    { name: 'hit', ...picked.oracle },
                    { name: 'inactive', ...inactiveOracle },
                ],
                notes: `M2 gate-layer seam oracle (real JS evaluateFactorPreBuy wrapped as BuyPointCheckService assessed + real gate-layer decideGateLayer/buildGateLayerSection; source ${picked.source.file}#${picked.source.expectId}; ${picked.policyNote}). prep is synthetic prebuilt {ok:true,snapshot,pull.anchorTickCount=3,capped:false} (mirrors BuyPointCheckService.prepareGateLayer ok shape; no tick->snapshot rebuild). Rust replay calls evaluate_gate_layer_pure + FactorChecksGateKernel + real BuyPointCheckService(prebuilt) + FactorChecksPreBuyJudge with that snapshot, asserts five sections/gateLayer/rows/pass/metaUpdate/activation/usage and zero AF/cheat/BP/TPA service calls for pruned gates.`,
            },
            { coverage: { pointTypes: {}, sellPointTypes: {}, gateArms: { [code]: [fid] }, factorKeys: {} } },
        ));
    }
    return docs;
}

function buildKeyFixtures(root, baseDoc) {
    const FB = require(path.join(root, 'src/trading-engine/core/FactorBuilder.js'));
    const MATRIX = readJson(root, 'docs/rust-migration/pointtype-arm-matrix.json');
    // The 490-key universe source is the M1 acceptance matrix (its SHA is
    // cross-checked against live FA.getFactorKeys() by check-m2-coverage.cjs
    // and M1's fa-t4e-keys-001 fullKeysSha256). Avoid calling FA.getFactorKeys
    // here: it reads Date.now() outside the 7 small-fixture observation sites
    // and the recorder fail-fasts on unmapped no-arg Date sites.
    const keys = MATRIX.factorKeys.keys.slice().sort();
    if (keys.length !== 490) throw new Error(`matrix factorKeys len=${keys.length}`);
    const keySetSha256 = sha256Hex(keys.join('\n'));
    const expectSha = '07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039';
    if (keySetSha256 !== expectSha) throw new Error(`490 key-set sha mismatch: ${keySetSha256}`);

    function buildCase(name, typed) {
        const input = {};
        const baseVal = (i) => (i % 2 === 0 ? i : (i % 3));
        keys.forEach((k, i) => { input[k] = baseVal(i); });
        for (const s of ['cheatFamousDominancePct', 'cheatFamousDominance']) input[s] = null;
        input.firstPrice = 1e-6;
        input.collectionPrice = 1e-6;
        input.launchPrice = 1e-6;
        input.age = 2;
        input.currentPrice = 2e-6;
        if (typed) {
            input.boughtByPointType = 'market_maker_regular_pit';
            input.lastExitKind = 'stall';
            input.platform = 'fourmeme';
            input.dipActive = true;
            input.shakeoutReclaim = false;
            input.firstPrice = 3;
            input.collectionPrice = 3;
            input.launchPrice = 3;
            input.age = 5;
            input.currentPrice = 4;
        }
        // Order keys exactly like the real FactorBuilder output so both JS and
        // Rust pass-through paths observe the real fire-frame key order.
        const firstPass = JSON.parse(JSON.stringify(FB.buildFactorValuesForTimeSeries(input)));
        const ordered = {};
        for (const k of Object.keys(firstPass)) ordered[k] = Object.prototype.hasOwnProperty.call(input, k) ? input[k] : firstPass[k];
        const out = JSON.parse(JSON.stringify(FB.buildFactorValuesForTimeSeries(ordered)));
        for (const k of keys) {
            if (!(k in out)) throw new Error(`trendFactors lost key ${k} (${name})`);
        }
        const entries = Object.keys(ordered).map((k) => {
            const v = ordered[k];
            if (typeof v === 'number') return [k, 'num', v];
            if (typeof v === 'string') return [k, 'str', v];
            if (typeof v === 'boolean') return [k, 'bool', v];
            if (v === null) return [k, 'null', null];
            throw new Error(`unsupported factor value type for ${k}: ${typeof v}`);
        });
        if (entries.length !== 492) throw new Error(`expected 492 entries (490 + 2 shadow), got ${entries.length}`);
        return {
            name,
            entries,
            expected: {
                name,
                keys: Object.keys(out),
                trendFactors: out,
            },
        };
    }

    const base = buildCase('base', false);
    const typed = buildCase('typed', true);
    const coverage = { pointTypes: {}, sellPointTypes: {}, gateArms: {}, factorKeys: {} };
    for (const k of keys) coverage.factorKeys[k] = ['bt-key-full-490-001', 'bt-key-types-001'];
    const mk = (fid, cases, note) => baseDoc(
        fid,
        { kind: 'factor_adapter_keys', cases: cases.map((c) => ({ name: c.name, entries: c.entries })) },
        {
            cases: cases.map((c) => c.expected),
            keySet: keys,
            keyCount: keys.length,
            keySetSha256,
            notes: `${note} Real JS FactorBuilder.buildFactorValuesForTimeSeries expected (490 FA keys + 2 shadow keys = 492 ordered entries). Rust replay builds richer_fa::FactorMap from entries, runs richer_engine::factor_adapter::adapter_for_frame -> factor_results_to_jsval -> build_factor_values_for_time_series (same calls as backtest_runtime), asserts ordered key list + exact value/type equality + 490 key-set sha.`,
        },
        { coverage: JSON.parse(JSON.stringify(coverage)) },
    );
    return [
        mk('bt-key-full-490-001', [base], 'All 490 FA keys in fire-frame order (integer values).'),
        mk('bt-key-types-001', [typed], 'All 490 FA keys with string/boolean values + altered numeric anchors (adapter type mapping).'),
    ];
}

function generateCoverageDocs(root, baseDoc) {
    const docs = [];
    docs.push(...buildPointTypeFixtures(root, baseDoc));
    docs.push(...buildSellPointTypeFixtures(root, baseDoc));
    docs.push(...buildArmFixtures(root, baseDoc));
    docs.push(...buildKeyFixtures(root, baseDoc));
    return docs;
}

module.exports = { generateCoverageDocs };
