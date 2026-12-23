#!/usr/bin/env node
/**
 * T175/AF1 前置活跃度门单测——零 DB 鞒网络
 *
 * 覆盖：
 * - actFrontRoute 纯函数全分支（low/ultra∧burst 豁免、reject_wash、high_skip、mid_full）
 * - AF1 题集：3 题组成、题面与 cheat 题集逐字一致（dynamic import ESM 本地文件）
 * - evaluateActFront 全路径（打桩 dbClient/loadLlm）：五路分流 / act 答案缺席
 *   fail-open / 未知桶 fail / Jev 失败+冷却 / insufficient_ticks / disabled /
 *   anchorMs 透传 / inflight join / awaitMs 竞速超时 / 不落表 / 不粘滞（每信号真调）
 * - 引擎 _actFrontGateEvaluate（call 打桩 this）：灰度关零调用 bit 一致 /
 *   灰度开分流消费（reject → fail、burst_exempt/high_skip → skipCheat）
 * - FP14 N 升格臂：routerEntryBuyPct <10 拒 / 恰 10.0 不触发 / null（<15 笔样本薄）不触发
 * 失败 exit 非零。
 */

const fs = require('fs');
const path = require('path');
const { CheatCheckService, actFrontRoute } = require('../src/market-analysis/CheatCheckService');
const { evaluateFactorPreBuy: fpJudge, FACTOR_PREBUY_VERSION } = require('../src/market-analysis/factor-pre-buy-check');

let passed = 0;
function ok(cond, label) {
  if (!cond) {
    console.error(`\n❌ FAIL: ${label}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ✓ ${label}`);
}

// ── 内存 DB 桩（cheat service 单测同款；AF 门只读 ticks 不落表）──
function makeDb({ ticks = [] } = {}) {
  const state = { tickQueries: 0, inserts: 0 };
  const client = {
    from(table) {
      const ops = [];
      const p = {
        select: (...a) => { ops.push(['select', a]); return p; },
        eq: (...a) => { ops.push(['eq', a]); return p; },
        lte: (...a) => { ops.push(['lte', a]); return p; },
        order: (...a) => { ops.push(['order', a]); return p; },
        limit: (...a) => { ops.push(['limit', a]); return p; },
        insert: () => { state.inserts++; return Promise.resolve({ error: null }); },
        then: (res, rej) => Promise.resolve(resultFor(table, ops)).then(res, rej),
      };
      return p;
    },
  };
  function resultFor(table) {
    if (table === 'wss_price_ticks') {
      state.tickQueries++;
      const sorted = [...ticks].sort((a, b) => (a.block_number - b.block_number) || (a.log_index - b.log_index));
      return { data: sorted.slice(-1000), error: null };
    }
    return { data: [], error: null }; // cheat_detection bootstrap（AF 门不做 bootstrap 但链共享 helper 兜底）
  }
  return { client, state };
}

function genTicks(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({
      block_time: new Date(1700000000000 + i * 2000).toISOString(),
      block_number: 100 + Math.floor(i / 2), log_index: i % 2,
      trade_type: i % 3 === 2 ? 'sell' : 'buy',
      bnb_amount: i % 3 === 2 ? 0.11 : 0.1, price_bnb: 1e-9, price_outlier: false,
      trader_address: `0xw${i % 10}`.padEnd(42, '0'),
      sender_address: `0xw${i % 10}`.padEnd(42, '0'),
      quote_token: null,
    });
  }
  return rows;
}

const LVL = ['none', 'weak', 'moderate', 'strong'];
const ACTL = ['low', 'mid', 'high', 'ultra'];
const SBWL = ['none', 'burst'];
const phAns = (bucket, p = 0.78) => ({ type: 'choice', choice: bucket, probabilities: Object.fromEntries(LVL.map((b) => [b, b === bucket ? p : (1 - p) / 3])) });
const actAns = (bucket, p = 0.81) => ({ type: 'choice', choice: bucket, probabilities: Object.fromEntries(ACTL.map((b) => [b, b === bucket ? p : (1 - p) / 3])) });
const sbwAns = (bucket, p = 0.8) => ({ type: 'choice', choice: bucket, probabilities: Object.fromEntries(SBWL.map((b) => [b, b === bucket ? p : 1 - p])) });

/** AF 答案工厂（3 题） */
const afAnswers = (act, sbw = 'none', wash = 'none') => ({
  activity_level: act ? actAns(act) : undefined,
  stall_burst_wave: sbwAns(sbw),
  wash_pair: phAns(wash),
});

/** LLM 桩：AF 题集工厂带全键（生产路径 5b 兜底不触发）；ask 计数可控 */
function makeLlm({ answers, hang = false, reject = null } = {}) {
  const calls = { afAsk: 0, cheatAsk: 0 };
  return {
    mod: {
      JevClient: {
        ask: async (_state, questions, opts) => {
          if (opts && opts.label === 'act-front') {
            calls.afAsk++;
            calls.afQuestions = questions;
            if (hang) await new Promise(() => {});
            if (reject) throw new Error(reject);
            return { model: 'fake', answers, usage: { total: 1 } };
          }
          calls.cheatAsk++;
          return { model: 'fake', answers: {}, usage: { total: 1 } };
        },
      },
      buildCheatQuestions: () => ({}),
      buildActFrontQuestions: () => ({ activity_level: { type: 'choice' }, wash_pair: { type: 'choice' }, stall_burst_wave: { type: 'choice' } }),
      ACT_FRONT_QUESTIONS_VERSION: 'AF-test',
      CHEAT_QUESTIONS_VERSION: 'D3-test',
    },
    calls,
  };
}

function makeSvc(db, llm, config = {}, nowRef = { t: 1000000 }) {
  return new CheatCheckService(
    { enabled: true, settleDelayMs: 0, timeoutMs: 500, minTicks: 6, ...config },
    null,
    { dbClient: db.client, now: () => nowRef.t, loadLlm: async () => llm.mod },
  );
}

const META = { address: '0xtok', symbol: 'S', name: 'S', platform: 'fourmeme', createdAtMs: 1700000000000, creatorAddress: null };

async function main() {
  // ═══════════════ A. actFrontRoute 纯函数全分支 ═══════════════
  console.log('A. actFrontRoute 分流纯函数');
  ok(actFrontRoute('low', false, 'none') === 'reject_low', 'low∧¬burst → reject_low');
  ok(actFrontRoute('low', true, 'none') === 'burst_exempt', 'low∧burst → burst_exempt（ba5e 立法保持）');
  ok(actFrontRoute('ultra', false, 'none') === 'reject_ultra', 'ultra∧¬burst → reject_ultra');
  ok(actFrontRoute('ultra', true, 'strong') === 'burst_exempt', 'ultra∧burst → burst_exempt（burst 豁免优先于档位拒）');
  ok(actFrontRoute('high', false, 'strong') === 'reject_wash', 'high∧wash=strong → reject_wash（CD380 denied 搬家）');
  ok(actFrontRoute('high', false, 'none') === 'high_skip', 'high∧wash=none → high_skip');
  ok(actFrontRoute('high', true, 'moderate') === 'high_skip', 'high∧wash=moderate → high_skip（strong 唯一拒线）');
  ok(actFrontRoute('high', false, null) === 'high_skip', 'high∧wash 答案缺席 → high_skip（EXT 容缺 null≠strong）');
  ok(actFrontRoute('mid', false, 'none') === 'mid_full', 'mid → mid_full（照走 cheat 全链）');
  ok(actFrontRoute('mid', true, 'strong') === 'mid_full', 'mid∧burst∧wash=strong → mid_full（分流与档位唯一决定，wash 拒线只在 high 档）');

  // ═══════════════ B. AF1 题集组成与题面一致（单一真相源）═══════════════
  console.log('B. AF1 题集（dynamic import ESM 本地文件）');
  {
    const q = await import('../src/market-analysis/llm/cheat-questions.mjs');
    const af = q.buildActFrontQuestions();
    const keys = Object.keys(af);
    ok(keys.length === 3 && keys.includes('activity_level') && keys.includes('wash_pair') && keys.includes('stall_burst_wave'),
      `AF1 题集恰 3 题（activity_level/wash_pair/stall_burst_wave；实际 ${keys.join(',')}）`);
    const full = q.buildCheatQuestions();
    for (const k of keys) {
      ok(JSON.stringify(af[k]) === JSON.stringify(full[k]), `AF1 题面与 cheat 题集逐字一致（${k}）`);
    }
    ok(q.ACT_FRONT_QUESTIONS_VERSION === 'AF1', `AF1 版本常量（实际 ${q.ACT_FRONT_QUESTIONS_VERSION}）`);
  }

  // ═══════════════ C. evaluateActFront 全路径 ═══════════════
  console.log('C. evaluateActFront 分流/故障路径');
  {
    const db = makeDb({ ticks: genTicks(20) });
    const svc = new CheatCheckService({ enabled: false }, null, { dbClient: db.client });
    const r = await svc.evaluateActFront('0xtok', META, {});
    ok(r.status === 'disabled' && db.state.tickQueries === 0, 'enabled=false → disabled 零链路');
  }
  const CASES = [
    ['low', 'none', 'none', 'reject_low'],
    ['low', 'burst', 'none', 'burst_exempt'],
    ['ultra', 'none', 'strong', 'reject_ultra'],
    ['high', 'none', 'strong', 'reject_wash'],
    ['high', 'none', 'none', 'high_skip'],
    ['mid', 'none', 'none', 'mid_full'],
  ];
  for (const [act, sbw, wash, path] of CASES) {
    const db = makeDb({ ticks: genTicks(20) });
    const llm = makeLlm({ answers: afAnswers(act, sbw, wash) });
    const svc = makeSvc(db, llm);
    const r = await svc.evaluateActFront('0xtok', META, {});
    ok(r.status === 'assessed' && r.path === path && r.act === act && r.sbw === sbw && r.wash === wash,
      `分流 ${act}/sbw=${sbw}/wash=${wash} → ${path}（实际 ${r.status}/${r.path}/${r.act}/${r.sbw}/${r.wash}）`);
    ok(db.state.inserts === 0, `${path}：不落 cheat_detection 表（非 cheat 判定）`);
    ok(Object.keys(llm.calls.afQuestions || {}).length === 3, `${path}：Jev 调用恰 3 题`);
  }
  {
    // act 答案缺席（Jev 没答 activity_level）→ fail_open 放行进 cheat
    const db = makeDb({ ticks: genTicks(20) });
    const llm = makeLlm({ answers: afAnswers(null, 'none') });
    const svc = makeSvc(db, llm);
    const r = await svc.evaluateActFront('0xtok', META, {});
    ok(r.status === 'assessed' && r.act === null && r.path === 'fail_open',
      `act 答案缺席 → path=fail_open（宁跑全链不误拒；实际 ${r.path}）`);
  }
  {
    // 未知桶 → 读档 throw → fail（fail-open 放行进 cheat）
    const bad = { activity_level: { type: 'choice', probabilities: { extreme: 1.0 } }, stall_burst_wave: sbwAns('none'), wash_pair: phAns('none') };
    const db = makeDb({ ticks: genTicks(20) });
    const llm = makeLlm({ answers: bad });
    const svc = makeSvc(db, llm);
    const r = await svc.evaluateActFront('0xtok', META, {});
    ok(r.status === 'fail' && String(r.reason).includes('未知桶名'), `未知桶名 → fail+reason（实际 ${r.status}/${r.reason}）`);
  }
  {
    // Jev reject → fail + 冷却（第二次调用 cooldown）
    const db = makeDb({ ticks: genTicks(20) });
    const llm = makeLlm({ answers: afAnswers('mid'), reject: 'boom' });
    const nowRef = { t: 1000000 };
    const svc = makeSvc(db, llm, {}, nowRef);
    const r1 = await svc.evaluateActFront('0xtok', META, {});
    nowRef.t += 1000; // 冷却 10s 内
    const r2 = await svc.evaluateActFront('0xtok', META, {});
    ok(r1.status === 'fail' && r2.status === 'fail' && r2.reason === 'cooldown' && llm.calls.afAsk === 1,
      `Jev 失败 → fail；冷却期内二次调用 cooldown 秒回零 Jev（${r1.status}/${r2.status}/${r2.reason}/ask=${llm.calls.afAsk}）`);
  }
  {
    // insufficient_ticks → fail-open 放行进 cheat（不双拒）
    const db = makeDb({ ticks: genTicks(3) });
    const llm = makeLlm({ answers: afAnswers('mid') });
    const svc = makeSvc(db, llm);
    const r = await svc.evaluateActFront('0xtok', META, {});
    ok(r.status === 'insufficient_ticks' && r.anchorTickCount === 3 && llm.calls.afAsk === 0,
      `minTicks 不足 → insufficient_ticks 零 Jev（cheat 门同款预门兜底；实际 ${r.status}/${r.anchorTickCount}）`);
  }
  {
    // 不粘滞：同 token 连续两次评估两次真调
    const db = makeDb({ ticks: genTicks(20) });
    const llm = makeLlm({ answers: afAnswers('mid') });
    const svc = makeSvc(db, llm);
    await svc.evaluateActFront('0xtok', META, {});
    const r2 = await svc.evaluateActFront('0xtok', META, {});
    ok(llm.calls.afAsk === 2 && r2.path === 'mid_full', `每信号真调不粘滞（ask=${llm.calls.afAsk}）`);
  }
  {
    // inflight join：并发两调用共享一次链
    const db = makeDb({ ticks: genTicks(20) });
    const llm = makeLlm({ answers: afAnswers('mid') });
    const svc = makeSvc(db, llm);
    const [a, b] = await Promise.all([
      svc.evaluateActFront('0xtok', META, {}),
      svc.evaluateActFront('0xtok', META, {}),
    ]);
    ok(llm.calls.afAsk === 1 && a.path === 'mid_full' && b.path === 'mid_full' && svc.stats.actFrontJoined === 1,
      `inflight join（ask=${llm.calls.afAsk} joined=${svc.stats.actFrontJoined}）`);
  }
  {
    // awaitMs 竞速超时 → timeout_fail_open（不等待 hang 的链）
    const db = makeDb({ ticks: genTicks(20) });
    const llm = makeLlm({ answers: afAnswers('mid'), hang: true });
    const svc = makeSvc(db, llm, { timeoutMs: 10000 });
    const t0 = Date.now();
    const r = await svc.evaluateActFront('0xtok', META, {}, { awaitMs: 50 });
    ok(r.status === 'timeout_fail_open' && Date.now() - t0 < 500, `竞速超时 fail-open（${r.status} ${Date.now() - t0}ms）`);
  }

  // ═══════════════ D. 引擎 _actFrontGateEvaluate（call 打桩 this）═══════════════
  console.log('D. 引擎侧灰度与分流消费');
  const ENGINE_SRC = fs.readFileSync(path.join(__dirname, '../src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
  ok(ENGINE_SRC.includes('_actFrontGateEvaluate') && ENGINE_SRC.includes('_actFrontGateEnabled !== true'),
    '引擎源码口径：AF 门挂点+灰度关短路在场');
  const FM_SRC = fs.readFileSync(path.join(__dirname, '../src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
  const BT_SRC = fs.readFileSync(path.join(__dirname, '../src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
  ok(FM_SRC.includes('await this._actFrontGateEvaluate(') && BT_SRC.includes('await this._actFrontGateEvaluate('),
    '两引擎门链段 AF 调用点在场');
  ok(FM_SRC.includes('skipped_by_act_front') && BT_SRC.includes('skipped_by_act_front'),
    '跳过路径 cheatCheck.info=skipped_by_act_front 留痕在场');
  ok(FM_SRC.includes("_packMod('actFrontGate')")
      && BT_SRC.includes("_packMod('actFrontGate')"),
    '装载=策略包 modules.actFrontGate（T202 两引擎；旧 config 灰度旗已退役）');
  {
    // 灰度关：service 零调用、skipCheat=false（现行 bit 一致）
    const calls = { n: 0 };
    const mini = Object.create(require('../src/trading-engine/core/AbstractTradingEngine').AbstractTradingEngine.prototype);
    Object.assign(mini, {
      _actFrontGateEnabled: false,
      _cheatCheckService: { enabled: true, evaluateActFront: async () => { calls.n++; return { status: 'assessed', path: 'reject_low' }; } },
      logger: { warn: () => {}, info: () => {} },
      _updateSignalMetadata: async () => {},
      _updateSignalStatus: async () => {},
    });
    const res = await mini._actFrontGateEvaluate('0xtok', { token: '0xtok', symbol: 'S' }, null, null, {});
    ok(res.pass === true && res.skipCheat === false && res.info === null && calls.n === 0,
      `灰度关 → pass+不跳cheat+零 service 调用（${JSON.stringify(res)} calls=${calls.n}）`);
  }
  {
    // 灰度开+reject：拒+signal failed
    const statusCalls = [];
    const mini = Object.create(require('../src/trading-engine/core/AbstractTradingEngine').AbstractTradingEngine.prototype);
    Object.assign(mini, {
      _actFrontGateEnabled: true,
      _cheatCheckService: { enabled: true, evaluateActFront: async () => ({ status: 'assessed', act: 'low', sbw: 'none', wash: 'none', path: 'reject_low', version: 'AF1' }) },
      logger: { warn: () => {}, info: () => {} },
      _updateSignalMetadata: async () => {},
      _updateSignalStatus: async (sid, st, info) => { statusCalls.push({ sid, st, info }); },
    });
    const res = await mini._actFrontGateEvaluate('0xtok', { token: '0xtok', symbol: 'S' }, null, 42, {});
    ok(res.pass === false && res.reason.includes('act_front_low'), `reject_low → 拒 reason=${res.reason}`);
    ok(statusCalls.length === 1 && statusCalls[0].st === 'failed' && statusCalls[0].info.reason === 'act_front_low',
      'signal status=failed reason=act_front_low');
  }
  {
    // 灰度开+high_skip：pass+skipCheat；mid_full：pass+不跳；timeout：pass+不跳
    const mk = (path, status = 'assessed') => {
      const mini = Object.create(require('../src/trading-engine/core/AbstractTradingEngine').AbstractTradingEngine.prototype);
      Object.assign(mini, {
        _actFrontGateEnabled: true,
        _cheatCheckService: { enabled: true, evaluateActFront: async () => ({ status, act: 'high', sbw: 'none', wash: 'none', path, version: 'AF1' }) },
        logger: { warn: () => {}, info: () => {} },
        _updateSignalMetadata: async () => {},
        _updateSignalStatus: async () => {},
      });
      return mini;
    };
    ok((await mk('high_skip')._actFrontGateEvaluate('0xtok', { token: '0xtok' }, null, null, {})).skipCheat === true, 'high_skip → skipCheat=true');
    ok((await mk('burst_exempt')._actFrontGateEvaluate('0xtok', { token: '0xtok' }, null, null, {})).skipCheat === true, 'burst_exempt → skipCheat=true');
    ok((await mk('mid_full')._actFrontGateEvaluate('0xtok', { token: '0xtok' }, null, null, {})).skipCheat === false, 'mid_full → skipCheat=false（照走 cheat）');
    ok((await mk(null, 'timeout_fail_open')._actFrontGateEvaluate('0xtok', { token: '0xtok' }, null, null, {})).skipCheat === false,
      'timeout_fail_open → skipCheat=false（fail-open 进 cheat 全链）');
  }

  // ═══════════════ E. FP N 升格臂证伪撤回（对拍 2026-11-18 同日）═══════════════
  console.log('E. FP N 通道升格臂撤回（对拍证伪）');
  // ⚠ 版本锁随 FP 演进同步（存量漂移：2026-11-20 FP28、11-21/22 FP35/FP38、11-22 T210 FP44、
  //   2026-11-25 Jev 退役·因子代立项时 FP47〔T237 四题〕——断言先于 E 段其余用例失败即整件 exit，
  //   漂移须第一时间修）
  ok(FACTOR_PREBUY_VERSION === 'FP177', `FP 版本=FP51（T255 修正 fam 3B→2B；断言随版本演进同步——历史：11-20 FP28、11-21/22 FP35/FP38、11-22 T210 FP44、11-25 FP47、11-26 FP48、11-28 FP49/FP50）（实际 ${FACTOR_PREBUY_VERSION}）`);
  {
    // 最小 snapshot 直调：N 臂无条件拦会误伤 A_strong∧high 豁免票（萨摩耶 N=6.3
    // −0.014/我画地为牢 N=0.0 +0.0875/PAYAI N=9.5 +0.0762，净 −0.15 > FFFF
    // 0x6af6cd7f 单 token 0 成交损失）——N 免疫语义活在 cheat 豁免链 A 主判
    // 优先域，无条件臂超范围
    const mkSnap = (routerEntryBuyPct) => ({ cheatDerived: { routerEntryBuyPct, buyN: 20, sellN: 5, totalBuyBnb: 2, totalSellBnb: 0.5 }, buyDerived: { activity: {} } });
    ok(fpJudge(mkSnap(0.0)).arms.includes('n_no_retail_entry') === false,
      'N=0.0 也不在 FP 拦（AF1 跳过路径接受丢失面=「act 恒 high∧纯 N」票，三窗 0 成交实证）');
    const FP_SRC = fs.readFileSync(path.join(__dirname, '../src/market-analysis/factor-pre-buy-check.js'), 'utf8');
    ok(!FP_SRC.includes('NO_RETAIL_ENTRY_PCT') && !FP_SRC.includes('n_no_retail_entry'),
      'FP 源码：N 臂常量/臂码绝迹');
  }

  // ═══════════════ F. T205/fix① 阶段前提（金狗 GWC 0xb71209cb…7777 案） ═══════════════
  // 灰度 cheatCheck.gate.actStageColdExempt（缺省 false=零行为）：未火过（锚前
  // ATH<80，cheat snapshot 新键 athVsLaunchPct 地板锚）票 act=low 由 reject_low
  // 改走 mid_full（照走 cheat 全链）；burst 豁免/ultra/wash/high 路由不动。
  console.log('F. T205 AF1 阶段前提（未火过 low 让位）');
  {
    // F1 纯函数（第 4 参）
    ok(actFrontRoute('low', false, 'none', true) === 'mid_full', 'coldStage：low∧¬burst → mid_full（让位走全链）');
    ok(actFrontRoute('low', false, 'none', false) === 'reject_low', '非 cold（火过/灰度关）→ reject_low（旧语义）');
    ok(actFrontRoute('low', true, 'none', true) === 'burst_exempt', 'coldStage：burst 豁免优先级不动');
    ok(actFrontRoute('ultra', false, 'none', true) === 'reject_ultra', 'coldStage：ultra 照拒（协同出货=当下事实）');
    ok(actFrontRoute('mid', false, 'none', true) === 'mid_full', 'coldStage 与 mid 无交互');

    // F2 全路径：冷票（平价 1e-9=锚窗 ATH 0% vs 地板 launch 1e-9——cheat snapshot
    // 地板锚=min(平台常量, 窗内最低可靠价)）灰度开 → mid_full + stageCold 留痕
    const coldSvc = makeSvc(makeDb({ ticks: genTicks(10) }), makeLlm({ answers: afAnswers('low') }),
      { gate: { actStageColdExempt: true } });
    const rCold = await coldSvc.evaluateActFront('0xtok', META, {}, {});
    ok(rCold.status === 'assessed' && rCold.path === 'mid_full',
      `全路径冷票 low 灰度开 → mid_full（实际 ${rCold.path}）`);
    ok(rCold.stageCold === true && rCold.athVsLaunchPct === 0,
      `stageCold/athVsLaunchPct 留痕（实际 ${rCold.stageCold}/${rCold.athVsLaunchPct}）`);

    // F3 灰度关（缺省）→ reject_low（FP34 前行为 bit 不变）
    const offSvc = makeSvc(makeDb({ ticks: genTicks(10) }), makeLlm({ answers: afAnswers('low') }), {});
    const rOff = await offSvc.evaluateActFront('0xtok', META, {}, {});
    ok(rOff.path === 'reject_low' && rOff.stageCold === undefined,
      '灰度关 → reject_low 且无 stageCold 键');

    // F4 热票（平价 1e-8 → launch=fourmeme 常量 4.496e-9（窗内 min>常量），ATH≈+122%）
    // 灰度开 → 照拒 reject_low（火过一轮=low 语义恢复）
    const hotTicks = genTicks(10).map((r) => ({ ...r, price_bnb: 1e-8 }));
    const hotSvc = makeSvc(makeDb({ ticks: hotTicks }), makeLlm({ answers: afAnswers('low') }),
      { gate: { actStageColdExempt: true } });
    const rHot = await hotSvc.evaluateActFront('0xtok', META, {}, {});
    ok(rHot.path === 'reject_low' && rHot.stageCold === false && rHot.athVsLaunchPct > 80,
      `热票灰度开 → 照拒（实际 ${rHot.path}/${rHot.stageCold}/${rHot.athVsLaunchPct}）`);

    // F5 burst 票冷阶段 → burst_exempt（豁免链优先于阶段前提）
    const burstSvc = makeSvc(makeDb({ ticks: genTicks(10) }), makeLlm({ answers: afAnswers('low', 'burst') }),
      { gate: { actStageColdExempt: true } });
    const rBurst = await burstSvc.evaluateActFront('0xtok', META, {}, {});
    ok(rBurst.path === 'burst_exempt', '冷票 low∧burst → burst_exempt（豁免优先）');
  }

  // ═══════════════ G. 因子代（Jev 退役，2026-11-25 用户裁定）：AF 门零 I/O 直通 ═══════════════
  // 策略包 modules.actFrontGate 取因子代键 → 引擎 deps.factorMode 注入：AF2 精简代不判档
  // （act/sbw/wash 全 null）——零 Jev、零拉数、无竞速、每信号现评；分流仍走 actFrontRoute
  // （act 缺席 = mid_full 照走 cheat 门）。低活跃的极端形状由门链最前的 FP act_low 臂承接。
  console.log('G. 因子代 AF 门（Jev 退役）');
  {
    // G1 service 全路径：LLM 桩即便会给 low 也绝不被问（Jev 代同一桩在 A 段产 reject_low）
    // （T245 AF2→AF3 判档因子版：拉数链与 Jev 链同款、判定纯函数——夹具 10 笔判 high → high_skip）
    const db = makeDb({ ticks: genTicks(10) });
    const llm = makeLlm({ answers: afAnswers('low') });
    const svc = new CheatCheckService({ enabled: true, settleDelayMs: 0, timeoutMs: 500, minTicks: 6 }, null,
      { dbClient: db.client, now: () => 1000000, loadLlm: async () => llm.mod, factorMode: true });
    const r1 = await svc.evaluateActFront('0xtok', META, {}, { awaitMs: 1 });
    ok(r1.status === 'assessed' && r1.path === 'high_skip' && r1.act === 'high' && r1.sbw === 'none' && r1.wash === null,
      `因子代 AF3 判档（夹具 10 笔 → high/high_skip）（实际 ${JSON.stringify(r1)}）`);
    ok(r1.version === 'AF3' && r1.model === 'factor@AF3' && r1.stageCold === undefined && r1.stallRestart === undefined,
      '版本 AF3 + 来源标记；无 stageCold / stallRestart 留痕');
    ok(db.state.tickQueries === 1 && llm.calls.afAsk === 0 && llm.calls.cheatAsk === 0,
      `拉数恰一次零 Jev（tickQueries=${db.state.tickQueries} afAsk=${llm.calls.afAsk}）`);
    const r2 = await svc.evaluateActFront('0xtok', META, {}, { awaitMs: 1 });
    ok(r2.path === 'high_skip' && svc.stats.actFrontFactorJudged === 2 && svc.stats.actFrontNoted === 2
      && svc.stats.actFrontRouted.high_skip === 2 && svc.stats.actFrontTimeouts === 0,
      '每信号现评、awaitMs=1 也不竞速超时（纯计算即时返回）');
    // G2 灰度键不影响因子代：actStageColdExempt 开关在 AF3 判档链无作用面（判档不消费阶段前提）
    const svcCold = new CheatCheckService({ enabled: true, settleDelayMs: 0, gate: { actStageColdExempt: true } }, null,
      { dbClient: db.client, now: () => 1000000, factorMode: true });
    ok((await svcCold.evaluateActFront('0xtok', META, {}, {})).path === 'high_skip', 'actStageColdExempt 开关在因子代无作用面');
    // G3 引擎挂点 × 真 service：pass / 不跳 cheat / metadata 落 actFrontGate 段（Jev 代同构）
    const { AbstractTradingEngine } = require('../src/trading-engine/core/AbstractTradingEngine');
    const metas = [], statuses = [];
    const mini = Object.create(AbstractTradingEngine.prototype);
    Object.assign(mini, {
      _actFrontGateEnabled: true, _cheatCheckService: svc,
      logger: { warn: () => {}, info: () => {} },
      _updateSignalMetadata: async (id, data) => { metas.push({ id, keys: Object.keys(data), data }); },
      _updateSignalStatus: async (id, st, info) => { statuses.push({ id, st, info }); },
    });
    const res = await mini._actFrontGateEvaluate('0xtok', { token: '0xtok', symbol: 'S' }, null, 'sig-g', {});
    ok(res.pass === true && res.skipCheat === true && res.info.path === 'high_skip',
      `引擎挂点：pass + 跳 cheat（high_skip 路由）（实际 ${JSON.stringify(res)}）`);
    ok(statuses.length === 0 && metas.length === 1 && metas[0].keys[0] === 'actFrontGate'
      && metas[0].data.actFrontGate.model === 'factor@AF3',
      '无拒买状态；metadata.actFrontGate 段带来源标记');
    // G4 类型 policy actFront:'pass' 优先级不变（类型直通留痕 policy_pass，因子代同样不问判定）
    const resP = await mini._actFrontGateEvaluate('0xtok', { token: '0xtok', symbol: 'S' }, null, 'sig-g2',
      { pointTypePolicy: { actFront: 'pass' } });
    ok(resP.pass === true && resP.skipCheat === false && resP.info.policy === 'actFront:pass'
      && metas[metas.length - 1].data.actFrontGate.status === 'policy_pass',
      'pointType policy actFront:pass → policy_pass 直通（类型豁免优先于门本体）');
    // G5 反证：因子判定若给 low → 引擎挂点照常拒（后续活跃度因子分类器接入即生效）
    const lowSvc = new CheatCheckService({ enabled: true, settleDelayMs: 0 }, null,
      { dbClient: db.client, now: () => 1000000, factorMode: true,
        actFrontFactorJudge: () => ({ act: 'low', sbw: 'none', wash: 'none', model: 'factor@AF2' }) });
    const miniLow = Object.create(AbstractTradingEngine.prototype);
    Object.assign(miniLow, {
      _actFrontGateEnabled: true, _cheatCheckService: lowSvc,
      logger: { warn: () => {}, info: () => {} },
      _updateSignalMetadata: async () => {},
      _updateSignalStatus: async (id, st, info) => { statuses.push({ id, st, info }); },
    });
    const resLow = await miniLow._actFrontGateEvaluate('0xtok', { token: '0xtok', symbol: 'S' }, null, 'sig-g3', {});
    ok(resLow.pass === false && resLow.reason.includes('act_front_low')
      && statuses.length === 1 && statuses[0].info.reason === 'act_front_low',
      '反证：因子判 low → 引擎挂点拒买 reason=act_front_low（分流函数未旁路）');
  }

  console.log(`\n✅ _test_act_front_gate 全部通过（${passed} 断言）`);
}

main().catch((e) => { console.error(e); process.exit(1); });
