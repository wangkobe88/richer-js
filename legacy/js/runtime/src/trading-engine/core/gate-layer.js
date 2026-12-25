/**
 * 因子过滤门层·决策核（T253，2026-11-28 用户裁定三层模型归位）
 *
 * 买信号链路三层：
 *   ① 触发层——买腿 condition（FA 因子表达式）决定是否触发；
 *   ② 判断层——用同一份 fire 因子表归类 pointType，其 policy 即本信号的「门激活集」；
 *   ③ 因子过滤门层——**按 pointType policy 激活集裁剪**（T447）：只计算/展示本类型
 *      使用的门（FP 激活臂 + 需要的 AF/TPA/作弊门/BP 塞单门），未使用的门不算不展示；
 *      结论 = 链序首个「激活∧命中」的门。
 *
 * 本模块是③的纯函数决策核：零 DB 零网络、禁 Date.now（回测 as-of 由上游透传）。
 * 四个旧挂点（_factorGateEvaluate / _actFrontGateEvaluate / _cheatGateEvaluateBinary /
 * _bpGateEvaluate）的**有效结论**在此逐条转录——决策与旧门链逐位一致是硬约束：
 *   - policy 直通（factorCheckArms skip / actFront pass / cheatCheck skip / buyPoint skip）：
 *     门照算（computed 留痕）、不参与决策；
 *   - 首个有效拒之后的门：照算、留痕 status:'not_reached'、不参与决策；
 *   - 取数不足：FP / AF fail-open 放行，BP fail-closed 拒（BP10「数据不够就挡住」）；
 *   - 副作用产出（FA 投影 / BP 落行 / burst 资格）与旧挂点同规则。
 * 不变式由 test/_test_gate_layer.cjs C 段穷举对拍锁定（旧链决策函数转录为基线）。
 */
'use strict';

const { CHEAT_RULESET_IDS } = require('../../market-analysis/cheat-grade');
const { STUFFING_MAX_EQ_WALLETS } = require('../../market-analysis/buy-point-result-mapper');

/** 门层留痕形状版本（metadata.gateLayer.v） */
const GATE_LAYER_VERSION = 'GL2';
/** 门组链序（primary 取链序首个有效拒）；tpa=TPA 持仓因子门（FP 之后惰性计算，缺省 skip） */
const GATE_CHAIN = Object.freeze(['fp', 'tpa', 'af', 'cheat', 'bp']);
const AF_REJECT_PATHS = new Set(['reject_low', 'reject_ultra', 'reject_wash']);
const AF_SKIP_CHEAT_PATHS = new Set(['burst_exempt', 'restart_exempt', 'high_skip']);
const DEFAULT_BP_PASS_LEVELS = Object.freeze(['good', 'neutral']);

/**
 * pointType policy → 门激活集。与旧挂点的 policy 消费点逐条对应：
 *   factorCheckArms:'skip'（FP 整门直通）/ 'cheatOnly'（只留作弊类臂）/ factorCheckArmExempt（臂差集）
 *   factorCheckArmActivate（T253b：skip 下显式激活的臂码集——反作弊识别臂
 *     wash_wallet_cluster 的唯一激活通道；'all'/'cheatOnly' 不消费它）
 *   actFront:'pass' / cheatCheck:'skip' / buyPoint:'skip'|'stuffingOnly'
 *   tpaCheck:'active'（TPA 持仓因子门激活；缺键=skip=默认关，观察模式）
 * cheatRuleset（g23 系）仅 Jev 代消费——因子代下无消费点，这里只留痕不参与决策。
 */
function resolveGateActivation(policy) {
  const p = policy || {};
  return {
    fp: p.factorCheckArms === 'skip' ? 'skip' : (p.factorCheckArms === 'cheatOnly' ? 'cheatOnly' : 'all'),
    fpExempt: Array.isArray(p.factorCheckArmExempt) ? p.factorCheckArmExempt.slice() : [],
    // T253b：skip+显式激活臂集（armed 模式）——决策走 assessed 路径、只拦激活臂
    fpActiveArms: Array.isArray(p.factorCheckArmActivate) ? p.factorCheckArmActivate.slice() : [],
    // TPA 持仓因子门：policy 键 tpaCheck 显式 'active' 才激活（单一入口=registry policy，无实验级覆盖）
    tpa: p.tpaCheck === 'active' ? 'active' : 'skip',
    af: p.actFront === 'pass' ? 'pass' : 'active',
    cheat: p.cheatCheck === 'skip' ? 'skip' : 'active',
    cheatRuleset: CHEAT_RULESET_IDS.includes(p.cheatCheck) ? p.cheatCheck : 'g23',
    bp: p.buyPoint === 'skip' ? 'skip' : (p.buyPoint === 'stuffingOnly' ? 'stuffingOnly' : 'full'),
  };
}

/**
 * T447 门使用集（按 pointType policy 激活集裁剪）：只计算/展示本类型真正使用的门。
 *   fp    = 非 skip ∨ armed（skip + factorCheckArmActivate 非空）
 *   tpa   = tpaCheck:'active'
 *   af    = actFront ≠ 'pass'
 *   cheat = cheatCheck ≠ 'skip'
 *   bp    = buyPoint ≠ 'skip'（full / stuffingOnly 都使用塞单门）
 * 未使用的门既不计算（引擎编排器跳过服务调用）也不生成门行/留痕。
 */
function gateUsage(activation) {
  const a = activation || {};
  const fpActiveArms = Array.isArray(a.fpActiveArms) ? a.fpActiveArms : [];
  return {
    fp: !(a.fp === 'skip' && fpActiveArms.length === 0),
    tpa: a.tpa === 'active',
    af: a.af !== 'pass',
    cheat: a.cheat !== 'skip',
    bp: a.bp !== 'skip',
  };
}

/** 作弊门判定原文 → cheatCheck 段（放行 info 与拒路径共用形状；引擎 _cheatGateInfo 委托到此） */
function cheatGateInfo(res) {
  return {
    status: res.status, grade: res.grade, cached: res.cached === true,
    reasons: res.reasons || [], unhealthyGrades: res.unhealthyGrades ?? 0,
    levels: res.levels ?? null, buckets: res.buckets ?? null,
    anchors: res.anchors ?? null, // BP67：波三键/exitVs 数值锚随 info 透出
    strongbackerLike: res.strongbackerLike ?? 0,
    exempt: res.exempt ?? null, // CD379 活跃度豁免留痕 { code:'activity_<桶>', originalGrade }
    unblocked: res.unblocked === true, // CD381 翻案留痕
    // 因子代来源标记（Jev 代返回无此键，metadata 形状不变）
    ...(res.model ? { model: res.model } : {}),
  };
}

const isAfReject = (af) => !!(af && af.status === 'assessed' && AF_REJECT_PATHS.has(af.path));
const isAfSkipCheat = (af) => !!(af && af.status === 'assessed' && AF_SKIP_CHEAT_PATHS.has(af.path));
const isCheatReject = (cheat) => !!(cheat && (cheat.grade === 'cheat' || cheat.grade === 'unhealthy'));

/**
 * 作弊门「computed」留痕的紧凑版（未到达/直通/让位时嵌在 computed 里的那份）：因子代 CF1
 * 的 levels/buckets/anchors 是几十个 null 键的样板（每信号 ~2KB，全门恒算后每个被前门
 * 拒的信号都带一份）——全空的 map / 空数组 / 缺省旗标不落，有值才留。到达门的正式段
 * （cheatCheck 顶层）仍是与旧挂点同形的完整形状，不走本函数。
 */
function compactCheatComputed(info) {
  const out = { status: info.status, grade: info.grade ?? null };
  if (info.reasons && info.reasons.length) out.reasons = info.reasons;
  for (const k of ['levels', 'buckets', 'anchors']) {
    const v = info[k];
    if (v && typeof v === 'object' && Object.values(v).some((x) => x !== null && x !== undefined)) out[k] = v;
  }
  if (info.cached) out.cached = true;
  if (info.unhealthyGrades) out.unhealthyGrades = info.unhealthyGrades;
  if (info.strongbackerLike) out.strongbackerLike = info.strongbackerLike;
  if (info.exempt) out.exempt = info.exempt;
  if (info.unblocked) out.unblocked = true;
  if (info.model) out.model = info.model;
  return out;
}

/** 取数失败段（FP/AF 共用：fail-open 放行的留痕形状） */
function prepFailSection(prep) {
  const out = { status: prep.status, anchorTickCount: prep.anchorTickCount ?? 0 };
  if (prep.reason) out.reason = prep.reason;
  return out;
}
const normPrep = (prep) => (prep && prep.ok === true ? prep
  : (prep || { status: 'insufficient_history', reason: 'pullTicks_absent', anchorTickCount: 0 }));

/** 因子门有效结论（policy skip / 取数不足 / 未评估 = 放行；T253b armed 除外——skip+显式激活臂集走 assessed） */
function fpEffectivePass({ activation, prep, fp }) {
  if (!(prep && prep.ok === true)) return true;
  if (activation.fp === 'skip' && activation.fpActiveArms.length === 0) return true;
  return !(fp && fp.status === 'assessed' && fp.pass !== true);
}

/**
 * 门层四门的「到达」判定（BP 计划）：各门有效拒只在其被激活且被到达时成立。
 *   - TPA 有效拒：FP 放行 ∧ tpaCheck=active ∧ TPA assessed∧hit；
 *   - AF 有效拒：FP/TPA 放行 ∧ actFront≠pass ∧ AF reject_*；
 *   - 作弊门让位：FP/TPA 放行 ∧ AF 未拒 ∧ actFront≠pass ∧ AF 路由 burst/restart/high_skip；
 *   - 作弊门有效拒：未被让位 ∧ cheatCheck≠skip ∧ grade cheat/unhealthy；
 *   - 到达 BP：四门均无有效拒。落行集合与旧门链逐位相同：仅 BP 为全门 ∧ 到达 BP ∧ 取数成功才落行。
 */
function gateLayerBpPlan({ activation, prep, fp, tpa, af, cheat }) {
  const prepOk = !!(prep && prep.ok === true);
  const fpPass = fpEffectivePass({ activation, prep, fp });
  const tpaActive = fpPass && activation.tpa === 'active';
  const tpaReject = tpaActive && !!(tpa && tpa.status === 'assessed' && tpa.hit === true);
  const tpaPass = !tpaReject;
  const afActive = fpPass && tpaPass && activation.af !== 'pass' && prepOk;
  const afReject = afActive && isAfReject(af);
  const cheatSkippedByAf = afActive && !afReject && isAfSkipCheat(af);
  const cheatReject = fpPass && tpaPass && !afReject && activation.cheat !== 'skip' && !cheatSkippedByAf && isCheatReject(cheat);
  const reached = fpPass && tpaPass && !afReject && !cheatReject;
  return {
    reached,
    tpaPass,
    stuffingOnly: activation.bp === 'stuffingOnly',
    writeBpRow: reached && activation.bp === 'full' && prepOk,
    skipCheat: cheatSkippedByAf,
  };
}

/**
 * 门层决策（按 pointType 激活集裁剪后的结论合成：未使用的门入参可为 null，不参与决策/留痕）。入参 = 编排器算出的各门原文：
 *   prep  = BuyPointCheckService.prepareGateLayer 结果
 *   fp    = evaluateFactorPreBuy({prebuilt}) 结果（prep ok 时；否则 null）
 *   tpa   = TpaGateService.evaluate 结果（惰性：FP 有效通过且 tpaCheck=active 才算；否则 null）
 *   af    = evaluateActFront({prebuilt}) 结果（prep ok 时；否则 null）
 *   cheat = CheatCheckService.gateBuyPoint 因子代结果（CF1 不消费快照，恒在场）
 *   bp    = evaluateFactorBp 结果（按 gateLayerBpPlan 的旗标算出；prep 不 ok 时 null）
 *   trendFactors = fire 因子表（上涨趋势值门行；缺省不出行）
 * @returns {{pass:boolean, primary:{gate:string,code:string}|null, reason:string|null,
 *   sections:{factorCheck,tpaGate,actFrontGate,cheatCheck,buyPoint}, statusUpdate:{message,reason}|null,
 *   faProjection:{blocked:number,reason:string|null}|null, writeBpRow:boolean, t189SbwBurst:boolean,
 *   skipCheat:boolean, prep:Object}}
 */
function decideGateLayer(input) {
  const { activation, passLevels = DEFAULT_BP_PASS_LEVELS } = input;
  const usage = gateUsage(activation);
  const prep = normPrep(input.prep);
  const prepOk = prep.ok === true;
  const fp = prepOk ? input.fp : null;
  const tpa = input.tpa || null; // 引擎惰性计算（FP 有效通过且 tpaCheck=active 才算）；取数独立于门层快照
  const af = prepOk && usage.af ? input.af : null;
  const cheat = usage.cheat ? (input.cheat || null) : null;
  const bp = prepOk ? input.bp : null;
  const cheatComputed = usage.cheat ? (cheat ? cheatGateInfo(cheat) : { status: 'fail', reason: 'no_result' }) : null;
  const cheatCompact = cheatComputed ? compactCheatComputed(cheatComputed) : null; // computed 留痕用紧凑版

  // ── ① 因子门 FP（门链最前）──
  let factorCheck;
  let fpPass = true;
  let statusUpdate = null;
  let primary = null;
  let reasonText = null;
  let faProjection = null;
  // T253b armed 模式：skip+factorCheckArmActivate 非空——直通只让位给显式激活臂
  // （决策走下方 assessed 路径，fp.pass 已按 allow 过滤算出）
  const fpArmed = activation.fp === 'skip' && activation.fpActiveArms.length > 0;
  if (activation.fp === 'skip' && !fpArmed) {
    // T447 类型直通：本类型不使用因子门 → 不计算（引擎不调 FP）、不留 computed、不生成门行
    factorCheck = { status: 'policy_pass', policy: 'factorCheckArms:skip', pass: true };
  } else if (!prepOk) {
    factorCheck = prepFailSection(prep); // 数据不足/历史不完整/异常=放行（BP 门兜底）
  } else if (fp && fp.status === 'assessed') {
    const p = fp.pass === true;
    factorCheck = {
      status: 'assessed', pass: p, reason: fp.reason ?? null, version: fp.version ?? null,
      pvp: fp.pvp ?? null, arms: fp.arms ?? null, trace: fp.trace ?? null,
      gates: fp.gates ?? null, rawHits: fp.rawHits ?? [], observe: fp.observe ?? null,
    };
    faProjection = { blocked: p ? 0 : 1, reason: factorCheck.reason }; // 仅有效评估时投影（skip 不投影）
    if (!p) {
      fpPass = false;
      primary = { gate: 'fp', code: `factor_gate_${factorCheck.reason}` };
      reasonText = `因子门拒买（${factorCheck.reason}）`;
      statusUpdate = { message: `因子门拒买: ${factorCheck.reason}`, reason: primary.code };
    }
  } else {
    factorCheck = fp ? { ...fp } : { status: 'error', reason: 'no_result' }; // error → fail-open 放行
  }

  // ── ② TPA 持仓因子门（FP 之后惰性计算；缺省 skip=零资源零行为）──
  let tpaGate;
  let tpaPass = true;
  if (!fpPass) {
    // 引擎惰性约定：FP 拒则 TPA 未计算（tpa=null 或忽略）
    tpaGate = { status: 'not_reached' };
  } else if (activation.tpa === 'skip') {
    tpaGate = { status: 'policy_pass', policy: 'tpaCheck:skip' };
  } else if (tpa && tpa.status === 'assessed') {
    tpaGate = {
      status: 'assessed', pass: tpa.pass === true, hit: tpa.hit === true, code: tpa.code ?? null,
      score: tpa.score ?? null, ratio: tpa.ratio ?? null, ratioInfinite: !!tpa.ratioInfinite,
      zhuangScore: tpa.zhuangScore ?? null, retailScore: tpa.retailScore ?? null,
      newWalletScore: tpa.newWalletScore ?? null, neutralScore: tpa.neutralScore ?? null,
      minZR: tpa.minZR ?? null, gapZR: tpa.gapZR ?? null,
      zhuangPct: tpa.zhuangPct ?? null, newWalletPct: tpa.newWalletPct ?? null,
      retailPct: tpa.retailPct ?? null, neutralPct: tpa.neutralPct ?? null,
      zhuangHolderCount: tpa.zhuangHolderCount ?? 0,
      walletHoldingPct: tpa.walletHoldingPct ?? null,
      gmgnUserPct: tpa.gmgnUserPct ?? null, gmgnExempt: tpa.gmgnExempt ?? 0,
      holdersAnalyzed: tpa.holdersAnalyzed ?? 0, durationMs: tpa.durationMs ?? null,
      asOfMs: tpa.asOfMs ?? null, lines: tpa.lines ?? null,
    };
    if (tpa.hit === true) {
      tpaPass = false;
      primary = { gate: 'tpa', code: `tpa_gate_${tpa.code}` };
      reasonText = `TPA 持仓门拒买（${tpa.code === 'low_score' ? `score ${tpa.score}` : tpa.code === 'low_zhuang_ratio' ? `ratio ${tpa.ratio}` : tpa.code}）`;
      statusUpdate = { message: `TPA 持仓门拒买: ${tpa.code}`, reason: primary.code };
    }
  } else if (tpa && (tpa.status === 'insufficient_data' || tpa.status === 'fail')) {
    // 数据不足/计算失败 → fail-open 放行（与 FP/AF 同向；BP 门 fail-closed 兜底不变）
    tpaGate = { status: tpa.status, pass: true, reason: tpa.reason ?? null };
  } else {
    tpaGate = { status: 'error', reason: 'no_result' }; // 未计算/异常 → fail-open 放行
  }

  // ── ③ 活跃度门 AF ──
  const plan = gateLayerBpPlan({ activation, prep, fp, tpa, af, cheat });
  let actFrontGate;
  let afPass = true;
  // T447 未使用的门不算不留痕：actFront:pass → 引擎不调 evaluateActFront，本段不嵌 computed
  const afComputed = usage.af ? (prepOk ? (af || { status: 'fail', reason: 'no_result' }) : prepFailSection(prep)) : null;
  if (!fpPass || !tpaPass) {
    actFrontGate = usage.af ? { status: 'not_reached', computed: afComputed } : { status: 'not_reached' };
  } else if (activation.af === 'pass') {
    actFrontGate = { status: 'policy_pass', policy: 'actFront:pass' }; // 直通：作弊门照走
  } else if (!prepOk) {
    actFrontGate = prepFailSection(prep); // fail-open 放行进作弊门
  } else {
    actFrontGate = afComputed; // 原文（assessed 带 path/arm/trace；fail/error → 放行）
    if (isAfReject(af)) {
      afPass = false;
      primary = { gate: 'af', code: `act_front_${af.path.replace('reject_', '')}` };
      reasonText = `活跃度前置门拒买（${primary.code}）`;
      statusUpdate = { message: `活跃度前置门拒买: ${af.path}（act=${af.act}）`, reason: primary.code };
    }
  }

  // ── ④ 作弊门（因子代 CF1 恒 healthy；让位形状与旧挂点合成 info 同构）──
  let cheatCheck;
  let cheatPass = true;
  if (!fpPass || !tpaPass || !afPass) {
    cheatCheck = usage.cheat ? { status: 'not_reached', computed: cheatCompact } : { status: 'not_reached' };
  } else if (activation.cheat === 'skip') {
    // T447 本类型不使用作弊门 → 引擎不调 gateBuyPoint、不留 computed
    cheatCheck = { status: 'policy_pass', policy: 'cheatCheck:skip', levels: { stallBurstWave: null } };
  } else if (plan.skipCheat) {
    cheatCheck = {
      status: 'skipped_by_act_front', path: actFrontGate.path ?? null,
      act: actFrontGate.act ?? null, sbw: actFrontGate.sbw ?? null, wash: actFrontGate.wash ?? null,
      version: actFrontGate.version ?? null,
      levels: { stallBurstWave: actFrontGate.sbw === 'burst' ? 1 : null },
      computed: cheatCompact,
    };
  } else {
    cheatCheck = cheatComputed;
    if (isCheatReject(cheat)) {
      cheatPass = false;
      const reasonCodes = (cheat.reasons || []).map((r) => r.code).join(',');
      primary = { gate: 'cheat', code: `cheat_gate_${cheat.grade}` };
      reasonText = `作弊门拒买（${cheat.grade} [${reasonCodes}]）`;
      statusUpdate = { message: `作弊门拒买: ${cheat.grade} [${reasonCodes}]`, reason: primary.code };
    } // 无 grade（判定异常/检测层故障）= fail-open 放行进 BP（BP fail-closed 兜底）
  }

  // T189b 资格线载体：门链 sbw（levels.stallBurstWave==1）非 burst → 买入后不 arm burst 冷盘
  const t189SbwBurst = !!(cheatCheck.levels && cheatCheck.levels.stallBurstWave === 1);

  // ── ④ BP 塞单门（fail-closed——BP 是点位判定唯一来源，无据不买）──
  let buyPoint;
  let bpPass = true;
  const writeBpRow = plan.writeBpRow; // 给 BP 判定的落行旗标（到达 BP ∧ 全门 ∧ 取数成功）
  if (!plan.reached) {
    buyPoint = usage.bp ? { status: 'not_reached', computed: bpComputedSection(bp, passLevels) } : { status: 'not_reached' };
  } else if (activation.bp === 'skip') {
    buyPoint = { status: 'policy_pass', policy: 'buyPoint:skip' };
  } else if (!prepOk) {
    // BP10「数据不够就挡住」：tick 不足 / 行环历史不完整（D4）/ 取数异常 = 拒
    buyPoint = { ...prepFailSection(prep), passLevels, passed: false };
    bpPass = false;
    primary = { gate: 'bp', code: `bp_gate_${prep.status}` };
    reasonText = `BP 门拒买（${prep.status}${prep.reason ? `: ${prep.reason}` : ''}）`;
    statusUpdate = { message: bpFailMessage(buyPoint), reason: primary.code };
  } else if (bp && bp.status === 'assessed') {
    const bucket = bp.assessment?.bucket ?? null;
    bpPass = bucket != null && passLevels.includes(bucket);
    buyPoint = {
      status: 'assessed', assessment: bp.assessment ?? null,
      dimensions: bp.dimensions ?? null, anchors: bp.anchors ?? null,
      passLevels, passed: bpPass,
      model: bp.model ?? null, usage: bp.usage ?? null,
      ...(bp.participantProfile ? { participantProfile: bp.participantProfile } : {}),
      ...(bp.policy ? { policy: bp.policy } : {}),
      ...(bp.stuffingEqWallets != null ? { stuffingEqWallets: bp.stuffingEqWallets } : {}),
    };
    if (!bpPass) {
      primary = { gate: 'bp', code: 'bp_gate_assessment' };
      reasonText = `BP 门拒买（assessed: ${bucket}）`;
      statusUpdate = { message: `BP 门拒买: ${bucket}`, reason: primary.code };
    }
  } else {
    // fail / error / unknown → 全 fail-closed 拒
    buyPoint = bp
      ? { ...bp, passLevels, passed: false }
      : { status: 'insufficient_history', reason: 'no_result', anchorTickCount: prep.anchorTickCount ?? 0, passLevels, passed: false };
    bpPass = false;
    primary = { gate: 'bp', code: `bp_gate_${buyPoint.status}` };
    reasonText = `BP 门拒买（${buyPoint.status}${buyPoint.assessment?.bucket ? `: ${buyPoint.assessment.bucket}` : buyPoint.reason ? `: ${buyPoint.reason}` : ''}）`;
    statusUpdate = { message: bpFailMessage(buyPoint), reason: primary.code };
  }

  const gates = buildGateLayerRows({ fp, activation, tpa, af, cheat, bp, prep, passLevels });
  factorCheck = { ...factorCheck, gates };
  return {
    pass: fpPass && tpaPass && afPass && cheatPass && bpPass,
    primary,
    reason: reasonText,
    sections: { factorCheck, tpaGate, actFrontGate, cheatCheck, buyPoint },
    statusUpdate,
    faProjection,
    writeBpRow,
    t189SbwBurst,
    skipCheat: plan.skipCheat,
    prep,
  };
}

function bpComputedSection(bp, passLevels) {
  if (!bp) return null;
  return { status: bp.status, ...(bp.assessment ? { assessment: bp.assessment } : {}), ...(bp.reason ? { reason: bp.reason } : {}),
    ...(bp.stuffingEqWallets != null ? { stuffingEqWallets: bp.stuffingEqWallets } : {}), passLevels, passed: false };
}
function bpFailMessage(info) {
  if (info.status === 'insufficient_ticks') return `BP 门拒买: 锚窗 tick 不足（${info.anchorTickCount ?? '?'}<minTicks，数据不足）`;
  if (info.status === 'insufficient_history') return `BP 门拒买: 内存行环历史不完整（${info.reason || '?'}），数据不足=挡住`;
  return `BP 门拒买: ${info.status}${info.reason ? ` (${info.reason})` : ''}`;
}

/** 取数失败段的 BP 版（塞单门行值） */
const prepFailText = (prep) => (prep.status === 'insufficient_ticks'
  ? `数据不足（锚窗 ${prep.anchorTickCount ?? 0} ticks）`
  : (prep.status === 'insufficient_history' ? `历史不完整（${prep.reason || '行环缺失'}）` : `取数异常（${prep.reason || prep.status}）`));

/**
 * 门层门行全集（追加进 metadata.factorCheck.gates 同一数组——信号页一张表）：
 * T447 起按 pointType 激活集裁剪——只保留激活 FP 臂行（纯函数产出）+ policy 使用中的
 * TPA / 活跃度 / 作弊门 / BP 塞单门行（各带 hit/activated/blocked 与 source/group）；
 * 趋势值门已移除；类型直通（FP skip 无 active 臂）时无 FP 行。
 */
function buildGateLayerRows({ fp, activation, tpa, af, cheat, bp, prep, passLevels }) {
  const { buildTpaGateRow } = require('../../market-analysis/tpa-gate');
  const p = normPrep(prep);
  const prepOk = p.ok === true;
  // T447：只保留本 pointType 激活的门行（未激活 FP 臂不算不展示；趋势值门已移除）
  const fpUsed = gateUsage(activation).fp;
  const rows = fpUsed && Array.isArray(fp && fp.gates)
    ? fp.gates.filter((r) => r && r.activated === true).map((r) => ({ ...r }))
    : [];
  // 只有 policy 使用的门才生成门行：TPA 仅 tpaCheck=active；AF 仅 actFront≠pass；
  // 作弊门仅 cheatCheck≠skip；塞单门仅 buyPoint≠skip
  if (activation.tpa === 'active') rows.push(buildTpaGateRow(activation.tpa, tpa));
  if (activation.af !== 'pass') rows.push(afGateRow(activation, prepOk ? af : null, p));
  if (activation.cheat !== 'skip') rows.push(cheatGateRow(activation, isAfSkipCheat(af) && activation.af !== 'pass', cheat));
  if (activation.bp !== 'skip') rows.push(stuffingGateRow(activation, prepOk, prepOk ? bp : null, p));
  return rows;
}

/** 活跃度门行（AF3）：hit=路由为 reject_*；activated=actFront≠pass */
function afGateRow(activation, af, prep) {
  const prepOk = prep.ok === true;
  const hit = isAfReject(af);
  const assessed = !!(af && af.status === 'assessed');
  return {
    category: 'liquidity', id: 'af_act_level', group: 'af', source: 'gate',
    label: 'AF3·活跃度判档',
    value: assessed
      ? `act=${af.act} arm=${af.arm ?? '-'} sbw=${af.sbw ?? '-'} path=${af.path}`
      : (prepOk ? `未判定（${af ? af.status : 'no_result'}${af && af.reason ? `: ${af.reason}` : ''}）` : prepFailText(prep)),
    line: 'low/ultra ∧ sbw≠burst → 拒；low ∧ burst / 停滞再启动 → 豁免作弊门；high → 跳过作弊门；mid → 照走',
    hit,
    activated: activation.af !== 'pass',
    blocked: hit && activation.af !== 'pass',
    code: hit ? `act_front_${af.path.replace('reject_', '')}` : null,
    // 判序锚 trace 只在 actFrontGate 段留一份（顶层或 computed），门行不重复携带
  };
}

/** 作弊门行（因子代 CF1：无专属判据恒放行；activated=policy≠skip ∧ 未被活跃度门让位） */
function cheatGateRow(activation, skippedByAf, cheat) {
  const grade = cheat && cheat.grade;
  const hit = isCheatReject(cheat);
  const activated = activation.cheat !== 'skip' && !skippedByAf;
  return {
    category: 'organized', id: 'cheat_factor', group: 'cheat', source: 'gate',
    label: '作弊门 CF1（因子代）',
    value: cheat
      ? (grade === 'healthy' ? '恒放行（无专属判据）' : `${grade}${skippedByAf ? '·活跃度门让位' : ''}`)
      : `未判定（${cheat && cheat.status}${cheat && cheat.reason ? `: ${cheat.reason}` : ''}）`,
    line: '因子代作弊门不产拒（组织性作弊形状由因子门作弊类臂承接）；数值门另立案',
    hit,
    activated,
    blocked: hit && activated,
    code: hit ? `cheat_gate_${grade}` : null,
  };
}

/** BP 塞单门行：同块等额买入最大簇 ≥8 钱包；activated=buyPoint≠skip */
function stuffingGateRow(activation, prepOk, bp, prep) {
  const eqW = stuffingEqWallets(bp);
  const hit = eqW !== null && eqW >= STUFFING_MAX_EQ_WALLETS;
  return {
    category: 'organized', id: 'stuffing_gate', group: 'bp', source: 'gate',
    label: 'BP77·同块等额塞单',
    value: prepOk
      ? (eqW === null ? '同块等额买入最大簇 —（锚缺席）' : `同块等额买入最大簇 ${eqW} 钱包`)
      : prepFailText(prep),
    line: '同一区块 ∧ 金额四位小数全等 ∧ ≥8 钱包（BP 门，纯代码）',
    hit,
    activated: activation.bp !== 'skip',
    blocked: hit && activation.bp !== 'skip',
    code: hit ? 'stuffing_gate' : null,
  };
}

/** 塞单锚值：BP 判定原文优先（stuffingOnly 路径带 stuffingEqWallets；全门路径在 anchors） */
function stuffingEqWallets(bp) {
  if (!bp) return null;
  if (typeof bp.stuffingEqWallets === 'number') return bp.stuffingEqWallets;
  if (bp.anchors && typeof bp.anchors.exactEqualBlockMaxWallets === 'number') return bp.anchors.exactEqualBlockMaxWallets;
  return null;
}

/** 门层汇总（信号页头部一行） */
function summarizeGateLayer(rows, primary) {
  const list = Array.isArray(rows) ? rows : [];
  return {
    total: list.length,
    activated: list.filter((r) => r.activated === true).length,
    hit: list.filter((r) => r.hit === true).length,
    blocked: list.filter((r) => r.blocked === true).length,
    valueGates: list.filter((r) => r.hit === null).length,
  };
}

/** metadata.gateLayer 段（层级留痕：来源/取数/激活集/汇总/主拒门） */
function buildGateLayerSection({ activation, prep, rows, primary, pass, pointTypeInfo }) {
  const p = normPrep(prep);
  return {
    v: GATE_LAYER_VERSION,
    source: 'memory',
    pass,
    // 本次门层评估所用的 pointType（激活集的来源）。通常=信号触发时刻的类型；fpRetry 重评
    // 仍被拒时=重评时刻的类型（此时 metadata.pointType 保持触发时刻类型不覆写——与旧链一致）
    pointType: pointTypeInfo
      ? { type: pointTypeInfo.type ?? null, label: pointTypeInfo.label ?? null, version: pointTypeInfo.version ?? null }
      : null,
    snapshot: p.ok === true
      ? { anchorTickCount: p.pull.anchorTickCount, capped: p.pull.capped === true, complete: true }
      : { status: p.status, reason: p.reason ?? null, anchorTickCount: p.anchorTickCount ?? 0, complete: false },
    activation,
    summary: summarizeGateLayer(rows, primary),
    primary,
  };
}

module.exports = {
  GATE_LAYER_VERSION, GATE_CHAIN, AF_REJECT_PATHS, AF_SKIP_CHEAT_PATHS, DEFAULT_BP_PASS_LEVELS,
  resolveGateActivation, gateUsage, cheatGateInfo, gateLayerBpPlan, fpEffectivePass, decideGateLayer,
  buildGateLayerRows, summarizeGateLayer, buildGateLayerSection, stuffingEqWallets,
};
