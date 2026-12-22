#!/usr/bin/env node
'use strict';
/**
 * 实盘监督员核心（v0.2.24）：周期性地只读拉取「当前运行中的实盘实验」trades，
 * 按 FIFO 回合归因识别「已平仓损失票」，去重后落 case packet 并通过 team-bus
 * 立即通知 loop-case-analyst 与 loop-lead（loss_case_alert）。
 *
 * 只读：不写库、不改策略/配置/实验行、不操作实盘；只写 <RUN_DIR>/supervisor/ 与消息总线。
 *
 * 用法（本地小结果读取或 182 工作树；service key）：
 *   node plugins/strategy-loop/scripts/live-supervisor.cjs --once
 *   node plugins/strategy-loop/scripts/live-supervisor.cjs --loop --interval-sec 1200 \
 *        --run-dir strategy-loop-runs/live-supervision-<expId8>
 *
 * 选项：
 *   --exp <id>              指定 live 实验（缺省自动发现唯一 running/initializing 的 live 实验）
 *   --run-dir <dir>         监督 run 目录（缺省 <repo>/strategy-loop-runs/live-supervision-<expId8>）
 *   --once | --loop         单次 / 持续轮询（缺省 --once；--loop 可配 --max-polls N）
 *   --interval-sec <N>      轮询间隔秒（缺省 config.team.liveSupervisor.pollIntervalSec=1200）
 *   --loss-min-bnb <N>      损失票最小绝对亏损 BNB（缺省 0=任何已平仓亏损都报）
 *   --loss-min-pct <N>      损失票最小跌幅 %（缺省 0）
 *   --notify-targets <a,b>  通知对象（缺省 loop-case-analyst,loop-lead）
 *   --no-notify             不发 team-bus 消息（仍写 case/state，记为 notified:false）
 *   --dry-run               只读预演：不写任何文件、不发消息，仅输出检测结果
 *   --json                  输出 JSON
 *   --help
 *
 * 纯函数（零 DB 零网络，单测可直接 require）：
 *   isSuccessTrade / attributeTokenRounds / analyzeTrades / buildCaseKey /
 *   detectLossCases / buildCasePacket / buildAlertMessage / parseArgs
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 1;
const EPS = 1e-9;
const SUPERVISOR_AGENT = 'loop-live-supervisor';
const DEFAULT_NOTIFY_TARGETS = Object.freeze(['loop-case-analyst', 'loop-lead']);
const DEFAULT_SETTINGS = Object.freeze({
  pollIntervalSec: 1200,
  lossMinBnb: 0,
  lossMinPct: 0,
  notify: true,
  notifyTargets: ['loop-case-analyst', 'loop-lead'],
  notifyMessageType: 'loss_case_alert',
});

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function round2(v) { return Number.isFinite(v) ? +v.toFixed(2) : null; }
function round6(v) { return Number.isFinite(v) ? +v.toFixed(6) : null; }
function shortId(v, n = 8) { return String(v == null ? '' : v).replace(/[^A-Za-z0-9]/g, '').slice(0, n) || 'x'; }
function toIso(ms) { return Number.isFinite(ms) ? new Date(ms).toISOString() : null; }
function timeMs(t) {
  if (!t) return null;
  const raw = t.created_at || t.executed_at;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}
function cmpTrades(a, b) {
  return (new Date(a.created_at || a.executed_at) - new Date(b.created_at || b.executed_at)) ||
    (new Date(a.executed_at || 0) - new Date(b.executed_at || 0)) ||
    String(a.id).localeCompare(String(b.id));
}
/** 成交成功判定：与引擎官方统计 calculateTokenPnL 同口径（只看 trade_status/status） */
function isSuccessTrade(t) {
  return !!t && (t.trade_status === 'success' || t.status === 'success');
}
function isBuyTrade(t) {
  const d = String((t && (t.trade_direction || t.direction || t.action)) || '').toLowerCase();
  return d === 'buy';
}
function tradeToken(t) { return String((t && t.token_address) || '').toLowerCase(); }

/** 紧凑成交行（case packet 用；保留门链/点位/卡牌等关键 metadata，不塞整份因子表） */
function compactTrade(t) {
  const md = isObj(t.metadata) ? t.metadata : {};
  const pt = md.pointType;
  const pointType = pt && typeof pt === 'object' ? (pt.type || null) : (pt || null);
  const spt = md.sellPointType;
  const sellPointType = spt && typeof spt === 'object' ? (spt.type || null) : (spt || null);
  return {
    id: t.id || null,
    direction: t.trade_direction || t.direction || null,
    status: t.trade_status || t.status || (t.success === true ? 'success' : null),
    inputAmount: num(t.input_amount),
    outputAmount: num(t.output_amount),
    inputCurrency: t.input_currency || null,
    outputCurrency: t.output_currency || null,
    unitPrice: num(t.unit_price),
    createdAt: t.created_at || null,
    executedAt: t.executed_at || null,
    signalId: t.signal_id || null,
    pointType,
    sellPointType,
    sellPercentage: md.sellPercentage ?? null,
    bnbReceived: md.bnbReceived ?? null,
    amountInBnb: md.amountInBnb ?? null,
    cardTrade: md.cardTrade ?? null,
    method: md.method ?? null,
    txHash: md.txHash ?? null,
    sellGateBlocked: md.sellGateLayer && isObj(md.sellGateLayer) && typeof md.sellGateLayer.pass === 'boolean' ? !md.sellGateLayer.pass : null,
  };
}

/**
 * 单代币 FIFO 回合归因（口径对齐 ExperimentStatsService.calculateTokenPnL / tmp-round-pnl）：
 * 买：input_amount=BNB 成本，output_amount=token 数量；卖：input_amount=token 数量，output_amount=BNB 所得。
 * 每笔买入开一个回合；卖出按 FIFO 摊到最早未卖完的回合。
 * 回合 closed = 该回合买入 token 已全部卖出（剩余量/剩余成本≈0）。
 */
function attributeTokenRounds(token, trades, opts = {}) {
  const addr = String(token || '').toLowerCase();
  const mine = (trades || [])
    .filter((t) => isSuccessTrade(t) && (!addr || tradeToken(t) === addr))
    .sort(cmpTrades);
  const queue = []; // { tokens, cost, round }
  const rounds = [];
  let spent = 0;
  let received = 0;
  let symbol = opts.symbol || null;
  let buyCount = 0;
  let sellCount = 0;

  for (const t of mine) {
    if (t.token_symbol) symbol = t.token_symbol;
    if (isBuyTrade(t)) {
      buyCount++;
      const out = num(t.output_amount);
      const cost = num(t.input_amount);
      if (!(out > 0)) continue; // 引擎同款：output<=0 的买入不计
      const ts = timeMs(t);
      const r = {
        roundKey: String(t.id || `buy-${rounds.length + 1}`),
        roundIndex: rounds.length,
        buyTradeId: t.id || null,
        buyAt: t.created_at || t.executed_at || null,
        buyAtMs: ts,
        buyTokens: out,
        costBnb: cost,
        buyPriceBnb: num(t.unit_price) > 0 ? num(t.unit_price) : (out > 0 ? cost / out : null),
        receivedBnb: 0,
        soldCost: 0,
        remainingCost: 0,
        soldTokens: 0,
        remainingTokens: out,
        realizedPnlBnb: 0,
        pnlBnb: 0,
        roiPct: 0,
        closed: false,
        firstSellAt: null,
        lastSellAt: null,
        sellTradeIds: [],
        sellAt: null,
        holdSec: null,
        buyTrade: compactTrade(t),
        sellTrades: [],
      };
      rounds.push(r);
      queue.push({ tokens: out, cost, round: r });
      spent += cost;
    } else {
      sellCount++;
      let amt = num(t.input_amount);
      let bnb = num(t.output_amount);
      const seg = [];
      let need = amt;
      for (let i = 0; i < queue.length && need > 0; i++) {
        const b = queue[i];
        const take = Math.min(need, b.tokens);
        if (take > 0) { seg.push({ b, take }); need -= take; }
      }
      const total = seg.reduce((s, x) => s + x.take, 0);
      if (total <= 0) { received += bnb; continue; } // 无持仓的卖出：计入票级、不归任何回合
      const touched = new Set();
      for (const { b, take } of seg) {
        const unit = b.cost / b.tokens;
        const tokCost = unit * take;
        b.tokens -= take;
        b.cost -= tokCost;
        b.round.receivedBnb += bnb * (take / total);
        b.round.soldCost += tokCost;
        b.round.soldTokens += take;
        if (!touched.has(b.round.roundKey)) {
          touched.add(b.round.roundKey);
          b.round.sellTradeIds.push(t.id || null);
          b.round.sellTrades.push(compactTrade(t));
          if (!b.round.firstSellAt) b.round.firstSellAt = t.created_at || t.executed_at || null;
          b.round.lastSellAt = t.created_at || t.executed_at || null;
          b.round.sellAt = b.round.lastSellAt;
        }
      }
      received += bnb;
      while (queue.length && queue[0].tokens <= 1e-11) queue.shift();
    }
  }

  for (const r of rounds) {
    r.remainingCost = Math.max(0, r.costBnb - r.soldCost);
    r.remainingTokens = Math.max(0, r.buyTokens - r.soldTokens);
    r.realizedPnlBnb = r.receivedBnb - r.soldCost;
    r.pnlBnb = r.receivedBnb + r.remainingCost - r.costBnb;
    r.roiPct = r.costBnb > 0 ? (r.pnlBnb / r.costBnb) * 100 : 0;
    const tokEps = Math.max(1e-9, r.buyTokens * 1e-9);
    const costEps = Math.max(1e-12, r.costBnb * 1e-9);
    r.closed = r.remainingTokens <= tokEps && r.remainingCost <= costEps && r.soldCost > 0;
    if (r.closed) {
      const sellMs = timeMs({ created_at: r.lastSellAt });
      if (r.buyAtMs != null && sellMs != null) r.holdSec = round2((sellMs - r.buyAtMs) / 1000);
    }
  }
  const remainingCost = queue.reduce((s, b) => s + b.cost, 0);
  const tokenPnl = received + remainingCost - spent;
  const closedRounds = rounds.filter((r) => r.closed);
  const winRounds = rounds.filter((r) => r.closed && r.pnlBnb > EPS);
  const lossRounds = rounds.filter((r) => r.closed && r.pnlBnb < -EPS);
  return {
    token: addr,
    symbol: symbol || null,
    rounds,
    tokenPnlBnb: tokenPnl,
    spentBnb: spent,
    receivedBnb: received,
    remainingCostBnb: remainingCost,
    buyCount,
    sellCount,
    closedRoundCount: closedRounds.length,
    openRoundCount: rounds.length - closedRounds.length,
    winRoundCount: winRounds.length,
    lossRoundCount: lossRounds.length,
  };
}

/** 整个实验 trades → 逐 token 回合归因 + 总览统计 */
function analyzeTrades(trades, opts = {}) {
  const list = Array.isArray(trades) ? trades : [];
  const success = list.filter(isSuccessTrade);
  const failed = list.filter((t) => !isSuccessTrade(t));
  const byToken = new Map();
  for (const t of success) {
    const addr = tradeToken(t);
    if (!addr) continue;
    if (!byToken.has(addr)) byToken.set(addr, []);
    byToken.get(addr).push(t);
  }
  const tokens = [];
  for (const [addr, rows] of byToken.entries()) {
    tokens.push(attributeTokenRounds(addr, rows, { symbol: opts.symbols && opts.symbols[addr] }));
  }
  tokens.sort((a, b) => {
    const at = Math.min(...a.rounds.map((r) => r.buyAtMs ?? Infinity));
    const bt = Math.min(...b.rounds.map((r) => r.buyAtMs ?? Infinity));
    return at - bt || a.token.localeCompare(b.token);
  });
  const allRounds = tokens.flatMap((tk) => tk.rounds);
  const closed = allRounds.filter((r) => r.closed);
  const totals = {
    tradeCount: list.length,
    successTradeCount: success.length,
    failedTradeCount: failed.length,
    tokenCount: tokens.length,
    roundCount: allRounds.length,
    closedRoundCount: closed.length,
    openRoundCount: allRounds.length - closed.length,
    winRoundCount: closed.filter((r) => r.pnlBnb > EPS).length,
    lossRoundCount: closed.filter((r) => r.pnlBnb < -EPS).length,
    realizedPnlBnb: closed.reduce((s, r) => s + r.pnlBnb, 0),
    totalPnlBnb: tokens.reduce((s, tk) => s + tk.tokenPnlBnb, 0),
  };
  return { tokens, totals };
}

/** 损失票 caseKey：exp8 + token10 + buyTradeId8（同一代币不同买入回合各自独立） */
function buildCaseKey({ expId, token, roundKey }) {
  return `loss-${shortId(expId, 8)}-${shortId(token, 10)}-${shortId(roundKey, 8)}`;
}

/**
 * 检出已平仓损失票（closed && pnlBnb < 0）。
 * opts = { expId, lossMinBnb=0, lossMinPct=0, seen={} }
 * 返回 { analysis, lossCases[], newCases[] }；每个 case 含 caseKey/isNew/token/symbol/round/tokenSummary。
 */
function detectLossCases(trades, opts = {}) {
  const expId = opts.expId || null;
  const lossMinBnb = Math.max(0, num(opts.lossMinBnb));
  const lossMinPct = Math.max(0, num(opts.lossMinPct));
  const seen = isObj(opts.seen) ? opts.seen : {};
  const analysis = analyzeTrades(trades, opts);
  const lossCases = [];
  const newCases = [];
  for (const tk of analysis.tokens) {
    const tokenSummary = {
      token: tk.token,
      symbol: tk.symbol,
      tokenPnlBnb: round6(tk.tokenPnlBnb),
      spentBnb: round6(tk.spentBnb),
      receivedBnb: round6(tk.receivedBnb),
      remainingCostBnb: round6(tk.remainingCostBnb),
      roundCount: tk.rounds.length,
      closedRoundCount: tk.closedRoundCount,
      openRoundCount: tk.openRoundCount,
      winRoundCount: tk.winRoundCount,
      lossRoundCount: tk.lossRoundCount,
    };
    for (const r of tk.rounds) {
      if (!r.closed) continue;
      if (!(r.pnlBnb < 0)) continue;
      if (lossMinBnb > 0 && (-r.pnlBnb) < lossMinBnb - EPS) continue;
      if (lossMinPct > 0 && (-r.roiPct) < lossMinPct - 1e-9) continue;
      const caseKey = buildCaseKey({ expId, token: tk.token, roundKey: r.roundKey });
      const item = {
        caseKey,
        expId,
        token: tk.token,
        symbol: tk.symbol,
        isNew: !seen[caseKey],
        round: r,
        tokenSummary,
      };
      lossCases.push(item);
      if (item.isNew) newCases.push(item);
    }
  }
  return { analysis, lossCases, newCases, thresholds: { lossMinBnb, lossMinPct } };
}

/** case 记录（落 supervisor/cases/<caseKey>.json） */
function buildCasePacket({
  expId, token, symbol, round, tokenSummary, caseKey, detectedAt,
  thresholds, runDir, source = SUPERVISOR_AGENT,
}) {
  const now = detectedAt || new Date().toISOString();
  const key = caseKey || buildCaseKey({ expId, token, roundKey: round.roundKey });
  const loss = {
    pnlBnb: round6(round.pnlBnb),
    roiPct: round2(round.roiPct),
    costBnb: round6(round.costBnb),
    receivedBnb: round6(round.receivedBnb),
    closed: round.closed,
    holdSec: round.holdSec,
    buyAt: round.buyAt,
    firstSellAt: round.firstSellAt,
    lastSellAt: round.lastSellAt,
    buyTradeId: round.buyTradeId,
    sellTradeIds: round.sellTradeIds,
  };
  const compactRound = {
    roundKey: round.roundKey,
    buyTradeId: round.buyTradeId,
    buyAt: round.buyAt,
    buyTokens: round.buyTokens,
    buyPriceBnb: round.buyPriceBnb,
    costBnb: round.costBnb,
    receivedBnb: round.receivedBnb,
    soldCost: round.soldCost,
    remainingCost: round.remainingCost,
    remainingTokens: round.remainingTokens,
    realizedPnlBnb: round.realizedPnlBnb,
    pnlBnb: round.pnlBnb,
    roiPct: round.roiPct,
    closed: round.closed,
    holdSec: round.holdSec,
    firstSellAt: round.firstSellAt,
    lastSellAt: round.lastSellAt,
    sellTradeIds: round.sellTradeIds,
    buyTrade: round.buyTrade,
    sellTrades: round.sellTrades,
  };
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: 'live_loss_case',
    caseKey: key,
    caseFileKey: key,
    detectedAt: now,
    source,
    status: 'detected',
    expId,
    expId8: shortId(expId, 8),
    token,
    symbol: symbol || null,
    caseRef: {
      expId,
      token,
      symbol: symbol || null,
      origin: 'live_supervision',
      sourceUrl: expId ? `http://localhost:3010/experiment/${expId}/signals#token=${token}` : null,
      question: `实盘监督发现已平仓损失票 ${symbol || token}（pnl ${loss.pnlBnb} BNB / ROI ${loss.roiPct}%）：请定位问题并给出最终解决方案。`,
    },
    loss,
    round: compactRound,
    tokenSummary,
    thresholds: thresholds || null,
    supervisor: { agent: source, runDir: runDir || null, detectedAt: now },
    requiredFlow: {
      flowDoc: 'docs/agent-playbooks/flow-experiment-case-analysis.md',
      playbook: 'docs/agent-playbooks/loop-case-analyst.md',
      analysisScript: 'plugins/strategy-loop/scripts/case-inspect.cjs',
      requiredAnswers: ['participationAssessment', 'pricePointAssessment'],
      factorCapabilityAssessmentRequired: true,
      mustPayCostRule: '必须支付成本（单票噪声/正常止损/滑点税/大盘同跌/正确拦截等）不改，写 noChangeReasons[]；仅普遍/显著+机制可解释+火帧可得+误伤反证才立候选',
      fullLoopRequired: true,
      fullLoopSteps: [
        'case-inspect 深挖（182 只读，expId + token）',
        '两项必答问题 + 因子体系能力评估',
        '区分必须支付成本 vs 普遍/显著问题',
        '系统性成立 → 候选（通常原子门臂）→ proposal_ready 给 loop-lead',
        'Lead 建提案 → skeptic pre_ab → ab-plan → executor 隔离实现+单测 → 五窗 A/B → post_ab → 最终方案',
        'Lead 向 Boss 汇报最终方案/必须支付成本结论 + 下一步决策待 Boss 裁定',
      ],
      bossDecisionRequired: true,
    },
    lifecycle: [{ at: now, status: 'detected', by: source, note: 'detected closed losing round' }],
  };
}

function fmtBnb(v) { return (v >= 0 ? '+' : '') + Number(v).toFixed(6); }
function fmtPct(v) { return (v >= 0 ? '+' : '') + Number(v).toFixed(2) + '%'; }

/** 告警消息输入（喂 team-bus.sendMessage；id 确定性，重跑不重复发） */
function buildAlertMessage(packet, target, opts = {}) {
  const sym = packet.symbol || packet.token;
  const l = packet.loss || {};
  const subject = `[实盘损失票] ${sym} ${fmtBnb(l.pnlBnb || 0)} BNB (${fmtPct(l.roiPct || 0)}) · exp ${packet.expId8}`;
  let instruction;
  if (target === 'loop-case-analyst') {
    instruction = [
      '你是该实盘损失票 Case 的 owner：请立即按 docs/agent-playbooks/flow-experiment-case-analysis.md + docs/agent-playbooks/loop-case-analyst.md 完成端到端闭环：',
      '1) 在 182 只读运行 case-inspect.cjs（--exp <expId> --token <token>）深挖买入/卖出信号、门链、前期 ticks、1m/5m K 线、参与结构；',
      '2) 必答两项问题（participationAssessment / pricePointAssessment）+ 因子体系能力评估（factorCapabilityAssessments[]）；',
      '3) 区分「必须支付成本」（不改，写 noChangeReasons[]）与「普遍/显著问题」；系统性成立 → 产出候选（通常原子门臂）并用 proposal_ready 推动 loop-lead 建提案；',
      '4) 推动走完 skeptic pre_ab → ab-plan → executor 实现 → 五窗 A/B → post_ab，得到最终解决方案（若 A/B 否决/必要支付成本，给出明确结论与证据，不得停在分析报告）；',
      '5) 每个阶段用 team-bus/原生消息向 loop-lead 报 status/proposal_ready/final_conclusion，最终由 Lead 向 Boss 汇报并等待下一步决策。',
    ].join('\n');
  } else if (target === 'loop-lead') {
    instruction = [
      '请协调并跟踪该实盘损失票 Case 直到闭环：确保 loop-case-analyst 完成分析→定性→候选，系统性成立则建提案并推进 skeptic pre_ab → ab-plan → executor 实现 → 五窗 A/B → post_ab 得到最终方案；',
      '必须支付成本/无候选时记录 noChangeReasons 与证据；最终方案（落定建议/不落/必须支付成本）必须写入 report.md 并向 Boss 发 escalation/final_conclusion 汇报，由 Boss 做下一步决策（实盘上线/落定不自动执行）。',
      '同时更新 supervisor/cases/<caseKey>.json 的 status/lifecycle（proposalId/ab/finalSolution/bossDecision），直至 case 关闭。',
    ].join('\n');
  } else {
    instruction = '请按 docs/agent-playbooks/flow-live-supervision.md 处理该实盘损失票 Case。';
  }
  const caseFilePath = opts.caseFile
    || (packet.supervisor && packet.supervisor.runDir
      ? path.join(packet.supervisor.runDir, 'supervisor', 'cases', `${packet.caseKey}.json`)
      : `${packet.caseKey}.json`);
  const body = [
    `实盘实验 ${packet.expId}（${packet.expId8}）发现已平仓损失票：`,
    `- 代币：${sym} (${packet.token})`,
    `- 回合：买入 ${packet.round.buyAt} → 卖出 ${packet.round.lastSellAt}（持有 ${packet.round.holdSec ?? '?'}s）`,
    `- 成本 ${fmtBnb(packet.round.costBnb)} BNB → 实收 ${fmtBnb(packet.round.receivedBnb)} BNB`,
    `- 盈亏：${fmtBnb(l.pnlBnb)} BNB（${fmtPct(l.roiPct)}）`,
    `- Case 文件：${caseFilePath}`,
    `- signals 页：${packet.caseRef.sourceUrl}`,
    '',
    instruction,
  ].join('\n');
  return {
    id: `msg-${packet.caseKey}-${target}`.slice(0, 120),
    from: SUPERVISOR_AGENT,
    to: target,
    type: opts.messageType || 'loss_case_alert',
    priority: 'high',
    runId: opts.runId || null,
    subject,
    body,
    payload: {
      kind: 'live_loss_case',
      caseKey: packet.caseKey,
      caseFile: opts.caseFile || null,
      expId: packet.expId,
      expId8: packet.expId8,
      token: packet.token,
      symbol: packet.symbol,
      loss: packet.loss,
      tokenSummary: packet.tokenSummary,
      signalUrl: packet.caseRef.sourceUrl,
      supervisorRunDir: packet.supervisor ? packet.supervisor.runDir : null,
      requiredFlow: packet.requiredFlow,
    },
  };
}

// ───────────────────────── 文件/总线（仅 CLI 运行期） ─────────────────────────

function atomicWriteJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}
function appendJsonLine(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + '\n');
}
function freshState(nowIso) {
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: 'live_supervisor_state',
    createdAt: nowIso,
    updatedAt: nowIso,
    pollCount: 0,
    pid: process.pid,
    host: os.hostname(),
    activeExpId: null,
    experiments: {},
  };
}
function ensureExpState(state, expId, nowIso) {
  if (!isObj(state.experiments)) state.experiments = {};
  if (!isObj(state.experiments[expId])) {
    state.experiments[expId] = {
      expId,
      firstSeenAt: nowIso,
      lastPollAt: null,
      pollCount: 0,
      lastTradeCount: 0,
      lastTradeId: null,
      seenCases: {},
    };
  }
  if (!isObj(state.experiments[expId].seenCases)) state.experiments[expId].seenCases = {};
  return state.experiments[expId];
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function loadSettings(repoRoot) {
  try {
    const { loadMergedConfig } = require('./config.cjs');
    const cfg = loadMergedConfig({ repoRoot });
    const ls = (cfg.team && cfg.team.liveSupervisor) || {};
    return { ...DEFAULT_SETTINGS, ...ls };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

function parseArgs(argv) {
  const out = {
    loop: false, once: false, dryRun: false, notify: null, json: false,
    exp: null, runDir: null, intervalSec: null, lossMinBnb: null, lossMinPct: null,
    notifyTargets: null, maxPolls: null, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--once') out.once = true;
    else if (a === '--loop') out.loop = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-notify') out.notify = false;
    else if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--exp') out.exp = argv[++i];
    else if (a === '--run-dir') out.runDir = argv[++i];
    else if (a === '--interval-sec') out.intervalSec = Number(argv[++i]);
    else if (a === '--loss-min-bnb') out.lossMinBnb = Number(argv[++i]);
    else if (a === '--loss-min-pct') out.lossMinPct = Number(argv[++i]);
    else if (a === '--max-polls') out.maxPolls = Number(argv[++i]);
    else if (a === '--notify-targets') out.notifyTargets = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`未知参数: ${a}`);
  }
  if (out.once && out.loop) throw new Error('--once 与 --loop 不能同时指定');
  return out;
}

async function loadRuntime(repoRoot) {
  const dotenvPath = path.join(repoRoot, 'config', '.env');
  try {
    require(require.resolve('dotenv', { paths: [repoRoot] })).config({ path: dotenvPath });
  } catch (_) { /* dotenv 缺失由 dbManager 报错 */ }
  const { dbManager } = require(path.join(repoRoot, 'src', 'services', 'dbManager.js'));
  return { db: dbManager.getClient() };
}

async function discoverLiveExperiment(db, expArg) {
  if (expArg) {
    const { data, error } = await db.from('experiments')
      .select('id,experiment_name,trading_mode,status,updated_at')
      .eq('id', expArg).limit(1);
    if (error) throw new Error(`查询 experiments 失败: ${error.message}`);
    const e = data && data[0];
    if (!e) throw new Error(`实验不存在: ${expArg}`);
    if (e.trading_mode !== 'live') throw new Error(`实验 ${expArg} 不是 live 实验（trading_mode=${e.trading_mode}）`);
    return { id: e.id, name: e.experiment_name, status: e.status, tradingMode: e.trading_mode, multiple: false, candidates: [e.id] };
  }
  const { data, error } = await db.from('experiments')
    .select('id,experiment_name,trading_mode,status,updated_at')
    .eq('trading_mode', 'live')
    .in('status', ['running', 'initializing'])
    .order('updated_at', { ascending: false });
  if (error) throw new Error(`查询 experiments 失败: ${error.message}`);
  const rows = data || [];
  if (!rows.length) return null;
  const multiple = rows.length > 1;
  return {
    id: rows[0].id,
    name: rows[0].experiment_name,
    status: rows[0].status,
    tradingMode: 'live',
    multiple,
    candidates: rows.map((r) => r.id),
  };
}

async function fetchTrades(db, expId) {
  const cols = 'id,experiment_id,token_symbol,token_address,trade_direction,trade_status,success,input_amount,output_amount,input_currency,output_currency,unit_price,created_at,executed_at,signal_id,metadata';
  const byId = new Map();
  const pageSize = 1000;
  for (let off = 0; off < 200000; off += pageSize) {
    const { data, error } = await db.from('trades')
      .select(cols)
      .eq('experiment_id', expId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(off, off + pageSize - 1);
    if (error) throw new Error(`查询 trades 失败: ${error.message}`);
    if (!data || !data.length) break;
    for (const row of data) {
      if (row && row.id != null && !byId.has(String(row.id))) byId.set(String(row.id), row);
    }
    if (data.length < pageSize) break;
  }
  return Array.from(byId.values());
}

function summarizeTokensForLatest(analysis) {
  return analysis.tokens.map((tk) => ({
    token: tk.token,
    symbol: tk.symbol,
    tokenPnlBnb: round6(tk.tokenPnlBnb),
    closedRoundCount: tk.closedRoundCount,
    openRoundCount: tk.openRoundCount,
    winRoundCount: tk.winRoundCount,
    lossRoundCount: tk.lossRoundCount,
    rounds: tk.rounds.map((r) => ({
      roundKey: r.roundKey,
      buyAt: r.buyAt,
      lastSellAt: r.lastSellAt,
      pnlBnb: round6(r.pnlBnb),
      roiPct: round2(r.roiPct),
      closed: r.closed,
    })),
  }));
}

/** 单次轮询（driven by CLI）。纯 I/O 编排：发现 live → 拉 trades → 检测 → 落盘/通知 → 写 state/latest */
async function pollOnce(ctx) {
  const { db, repoRoot, settings, args } = ctx;
  const nowIso = new Date().toISOString();
  const live = await discoverLiveExperiment(db, args.exp || null);
  if (!live) {
    const empty = {
      schemaVersion: SCHEMA_VERSION, kind: 'live_supervisor_poll', generatedAt: nowIso,
      status: 'no_live_experiment', readOnly: true,
      note: '当前没有 running/initializing 的 live 实验；等待下次轮询。',
    };
    if (!args.dryRun) writeLatestAndLog(ctx, live, empty, null);
    return empty;
  }
  if (live.multiple) {
    throw new Error(`multiple_running_live_experiments: ${live.candidates.join(',')}`);
  }
  const expId = live.id;
  const expId8 = shortId(expId, 8);
  const runDir = args.runDir
    ? path.resolve(args.runDir)
    : path.join(repoRoot, 'strategy-loop-runs', `live-supervision-${expId8}`);
  const lossMinBnb = args.lossMinBnb != null ? args.lossMinBnb : num(settings.lossMinBnb);
  const lossMinPct = args.lossMinPct != null ? args.lossMinPct : num(settings.lossMinPct);
  const notify = args.notify === false ? false : settings.notify !== false;
  const notifyTargets = (args.notifyTargets && args.notifyTargets.length)
    ? args.notifyTargets
    : (Array.isArray(settings.notifyTargets) && settings.notifyTargets.length ? settings.notifyTargets : [...DEFAULT_NOTIFY_TARGETS]);
  const messageType = settings.notifyMessageType || 'loss_case_alert';
  const stateFile = path.join(runDir, 'supervisor', 'state.json');

  const trades = await fetchTrades(db, expId);
  const state = readJson(stateFile, null) || freshState(nowIso);
  const expState = ensureExpState(state, expId, nowIso);
  const detected = detectLossCases(trades, { expId, lossMinBnb, lossMinPct, seen: expState.seenCases });

  const newCases = [];
  for (const c of detected.newCases) {
    const packet = buildCasePacket({
      expId, token: c.token, symbol: c.symbol, round: c.round, tokenSummary: c.tokenSummary,
      caseKey: c.caseKey, detectedAt: nowIso, thresholds: detected.thresholds, runDir,
    });
    const caseFile = path.join(runDir, 'supervisor', 'cases', `${c.caseKey}.json`);
    const item = {
      caseKey: c.caseKey, token: c.token, symbol: c.symbol,
      pnlBnb: round6(c.round.pnlBnb), roiPct: round2(c.round.roiPct),
      caseFile, notified: false, targets: [], messageIds: {},
    };
    if (!args.dryRun) {
      atomicWriteJson(caseFile, packet);
      const messageIds = {};
      if (notify) {
        const teamBus = require('./team-bus.cjs');
        if (!fs.existsSync(path.join(runDir, 'team', 'bus.json'))) teamBus.init(runDir);
        for (const target of notifyTargets) {
          const input = buildAlertMessage(packet, target, {
            messageType, runId: path.basename(runDir), caseFile,
          });
          let msg;
          try {
            msg = teamBus.sendMessage(runDir, input);
          } catch (e) {
            if (/已存在/.test(String(e.message))) {
              const existing = path.join(runDir, 'team', 'messages', `${input.id}.json`);
              msg = fs.existsSync(existing) ? JSON.parse(fs.readFileSync(existing, 'utf8')) : { id: input.id };
            } else throw e;
          }
          messageIds[target] = msg.id;
        }
        appendJsonLine(path.join(runDir, 'supervisor', 'events.jsonl'), {
          ts: nowIso, type: 'loss_case_alert', caseKey: c.caseKey, expId, token: c.token,
          symbol: c.symbol, pnlBnb: round6(c.round.pnlBnb), roiPct: round2(c.round.roiPct),
          caseFile, targets: notifyTargets, messageIds,
        });
      }
      expState.seenCases[c.caseKey] = {
        firstSeenAt: nowIso,
        notifiedAt: notify ? nowIso : null,
        notified: notify,
        caseFile,
        token: c.token,
        symbol: c.symbol,
        pnlBnb: round6(c.round.pnlBnb),
        roiPct: round2(c.round.roiPct),
        messageIds,
      };
      item.notified = notify;
      item.targets = notify ? notifyTargets : [];
      item.messageIds = messageIds;
    }
    newCases.push(item);
  }

  const lastTrade = trades.length ? trades[trades.length - 1] : null;
  const latest = {
    schemaVersion: SCHEMA_VERSION,
    kind: 'live_supervisor_poll',
    generatedAt: nowIso,
    status: 'ok',
    exp: { id: expId, name: live.name, status: live.status, expId8 },
    runDir,
    readOnly: true,
    thresholds: detected.thresholds,
    ...detected.analysis.totals,
    lossRoundCount: detected.lossCases.length,
    lossCaseKeys: detected.lossCases.map((c) => c.caseKey),
    newLossCaseCount: newCases.length,
    newCases: newCases.map((c) => ({
      caseKey: c.caseKey, token: c.token, symbol: c.symbol, pnlBnb: c.pnlBnb, roiPct: c.roiPct,
      caseFile: c.caseFile, notified: c.notified, targets: c.targets, messageIds: c.messageIds,
    })),
    tokens: summarizeTokensForLatest(detected.analysis),
    lastTradeAt: lastTrade ? (lastTrade.created_at || lastTrade.executed_at || null) : null,
    note: '只读监督轮询；损失票仅含已平仓（closed）FIFO 回合且 pnl<0（未计 gas，与引擎官方口径一致）。',
  };

  if (!args.dryRun) {
    expState.lastPollAt = nowIso;
    expState.pollCount = (expState.pollCount || 0) + 1;
    expState.lastTradeCount = trades.length;
    expState.lastTradeId = lastTrade ? lastTrade.id : null;
    expState.lastLossRoundCount = detected.lossCases.length;
    state.activeExpId = expId;
    state.pollCount = (state.pollCount || 0) + 1;
    state.updatedAt = nowIso;
    state.pid = process.pid;
    state.host = os.hostname();
    atomicWriteJson(stateFile, state);
    atomicWriteJson(path.join(runDir, 'supervisor', 'latest.json'), latest);
  }
  return latest;
}

function writeLatestAndLog(ctx, live, latest, err) {
  // 无 live 实验时也尽量落 latest（仅当 run-dir 已指定或已有默认目录无法确定时跳过）
  if (!ctx.args.runDir) return;
  const runDir = path.resolve(ctx.args.runDir);
  try {
    atomicWriteJson(path.join(runDir, 'supervisor', 'latest.json'), latest);
    if (err) {
      appendJsonLine(path.join(runDir, 'supervisor', 'events.jsonl'), {
        ts: new Date().toISOString(), type: 'error', message: String(err.message || err),
      });
    }
  } catch (_) { /* 不因写 latest 失败掩盖主错误 */ }
}

function printSummary(res, asJson) {
  if (asJson) { console.log(JSON.stringify(res, null, 2)); return; }
  if (res.status === 'no_live_experiment') {
    console.log(`SUPERVISE_NO_LIVE ${res.generatedAt}`);
    return;
  }
  console.log(`SUPERVISE_OK exp=${res.exp.expId8} trades=${res.tradeCount} tokens=${res.tokenCount} rounds=${res.roundCount} closed=${res.closedRoundCount} open=${res.openRoundCount} wins=${res.winRoundCount} losses=${res.lossRoundCount} new=${res.newLossCaseCount} notified=${res.newCases.reduce((s, c) => s + c.targets.length, 0)} runDir=${res.runDir}`);
  for (const c of res.newCases) {
    console.log(`  NEW_LOSS_CASE ${c.caseKey} ${c.symbol || ''} ${c.token} pnl=${c.pnlBnb} roi=${c.roiPct}% targets=${c.targets.join(',')} caseFile=${c.caseFile}`);
  }
}

async function mainLoop(ctx) {
  const { args, repoRoot, settings } = ctx;
  const intervalSec = args.intervalSec != null ? args.intervalSec : num(settings.pollIntervalSec || 1200);
  let stopping = false;
  const onSignal = () => { stopping = true; };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  let poll = 0;
  if (args.runDir && !args.dryRun) {
    fs.mkdirSync(path.resolve(args.runDir, 'supervisor'), { recursive: true });
  }
  while (!stopping) {
    poll++;
    try {
      const res = await pollOnce(ctx);
      printSummary(res, args.json);
    } catch (e) {
      const msg = String(e && e.message || e);
      console.error(`SUPERVISE_ERROR ${new Date().toISOString()} ${msg}`);
      try {
        const runDir = args.runDir ? path.resolve(args.runDir) : null;
        if (runDir) writeLatestAndLog(ctx, null, {
          schemaVersion: SCHEMA_VERSION, kind: 'live_supervisor_poll', generatedAt: new Date().toISOString(),
          status: 'error', error: msg, readOnly: true,
        }, e);
      } catch (_) { /* ignore */ }
    }
    if (args.maxPolls != null && poll >= args.maxPolls) break;
    if (stopping) break;
    await sleep(Math.max(5, intervalSec) * 1000);
  }
  return 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法: node live-supervisor.cjs [--once|--loop] [--exp <id>] [--run-dir <dir>] [--interval-sec N] [--loss-min-bnb N] [--loss-min-pct N] [--notify-targets a,b] [--no-notify] [--dry-run] [--json] [--max-polls N]');
    return;
  }
  const repoRoot = process.env.RJ_ROOT || path.resolve(__dirname, '..', '..', '..');
  const settings = loadSettings(repoRoot);
  const { db } = await loadRuntime(repoRoot);
  const ctx = { db, repoRoot, settings, args };
  if (args.loop) {
    await mainLoop(ctx);
    return;
  }
  const res = await pollOnce(ctx);
  printSummary(res, args.json);
}

module.exports = {
  SCHEMA_VERSION, DEFAULT_SETTINGS, DEFAULT_NOTIFY_TARGETS, SUPERVISOR_AGENT,
  isSuccessTrade, isBuyTrade, compactTrade, attributeTokenRounds, analyzeTrades,
  buildCaseKey, detectLossCases, buildCasePacket, buildAlertMessage,
  parseArgs, loadSettings,
};

if (require.main === module) {
  main().catch((e) => { console.error(`SUPERVISE_FATAL ${e && (e.stack || e.message)}`); process.exit(1); });
}
