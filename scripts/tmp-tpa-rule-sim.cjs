#!/usr/bin/env node
/**
 * TPA 规则模拟（本地纯计算·零 DB）——买入线 / 卖出线 / 买入时间窗 / wash 识别放宽 的效果
 *
 * 引擎侧：真实 TpaGateService.evaluate（注入 ticks 索引 + token_profiles 缓存，零 DB），在两窗基线臂
 *   每张成交票的首个买入时刻评估——等价于「TPA 门在该信号点会不会拦」。
 *   阈值通过「编译期替换常量的 wallet-profile-builder 副本」注入 require.cache（生产文件零改动）。
 * 钱包侧：真实 buildProfileFromTicks + scoreProfile 的全窗口径案底/惩罚区统计。
 * wash 放宽：在现有闪崩判据之外，加「≤N 个连续 block 内自上一 block 末价跌幅 ≤X%（不看回弹）」→ wash。
 *
 * 用法：node --max-old-space-size=6144 scripts/tmp-tpa-rule-sim.cjs <cacheDir> <shapeDir> <input.json> <crews.json> <creators.json> [--step=labels|tpa|wallets|all]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const Module = require('module');

const REPO = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const CACHE = argv[0], SHAPE = argv[1], INPUT = argv[2], CREWS_F = argv[3], CREATORS_F = argv[4];
const STEP = (argv.find((a) => a.startsWith('--step=')) || '--step=all').split('=')[1];
const UNIVERSE = (argv.find((a) => a.startsWith('--universe=')) || '--universe=all').split('=')[1];
const LOOKBACK_ARG = argv.find((a) => a.startsWith('--lookback-days='));
const LOOKBACK_DAYS = LOOKBACK_ARG ? Number(LOOKBACK_ARG.split('=')[1]) : null;
const DUMP = (argv.find((a) => a.startsWith('--dump=')) || '').split('=')[1] || null;
const LABELS_F = (argv.find((a) => a.startsWith('--labels=')) || '').split('=')[1] || null;   // --labels=<file>：库内 token_profiles 导出（引擎同源标签+可见时刻），替代「形状普查+模拟块砸盘」标签
const ENG_F = (argv.find((a) => a.startsWith('--engine=')) || '').split('=')[1] || null;
const ALL_FA = argv.includes('--all-fa');   // 给全部票建持仓态数组（默认只给成交票；--step=fidelity 需要引擎评估过的非成交票）     // --engine=<file>：引擎臂逐票首个评估信号导出（tmp-t266-eng-scores.cjs 产物，保真度对拍用）   // --dump=<file>：--step=lines 逐票落 {arm,tok,at,status,score,ratio,ratioInfinite}（引擎对拍用）   // null=服务缺省 14 天；Infinity=不限   // all=窗口+集合（live 近似）| case=仅集合缓存（=集合通道回测引擎里 TPA 的钱包历史）
const CASE_SCOPE = 'case-090d2d6d-3c98-46db-bc8d-bea9dc761425';
const WIN_SCOPES = fs.readdirSync(CACHE).filter((d) => d.startsWith('win-')).sort();
const MIN_PX_BNB = 0.002;   // 分类器价格可用门 MIN_PRICE_UPDATE_BNB
const DUST_SIM = 0.002;
const DUST = 0.001;         // collector 尘门
const MC_FLOOR = 4000;      // washMinMarketCap
const CASE_TOK = '0x4651d249efbfe7508456a3e4c13ec69926f77777';
const C = require(path.join(REPO, 'scripts/shared/token-classifier'));

// ── 输入 ──
const input = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
const creators = JSON.parse(fs.readFileSync(CREATORS_F, 'utf8'));
const CREWS = JSON.parse(fs.readFileSync(CREWS_F, 'utf8'));
const crewAll = new Set(CREWS.groups.flatMap((g) => g.members));
const crewBig = new Set(CREWS.groups.filter((g) => [0, 1, 3, 4].includes(g.idx)).flatMap((g) => g.members));
const shape = new Map();
// 窗口缓存（票全史）优先于集合缓存（同步时刻冻结快照）
const shapeFiles = fs.readdirSync(SHAPE).filter((x) => x.endsWith('.tokens.jsonl')).sort((a, b) => (a.startsWith('win-') ? 0 : 1) - (b.startsWith('win-') ? 0 : 1));
for (const f of shapeFiles) {
  for (const l of fs.readFileSync(path.join(SHAPE, f), 'utf8').split('\n').filter(Boolean)) {
    const t = JSON.parse(l);
    if (!shape.has(t.tok)) shape.set(t.tok, t);
  }
}
const traded = new Map(); // tok → { at, arms: Map(arm → pnl), fa }
for (const [arm, key] of [['集合窗', 'collBase'], ['w1003', 'wBase']]) {
  const byTok = new Map();
  for (const t of input[key].trades) {
    if (t.trade_status !== 'success') continue;
    const tok = (t.token_address || '').toLowerCase();
    let e = byTok.get(tok); if (!e) { e = { buy: 0, sell: 0, firstBuy: null }; byTok.set(tok, e); }
    if (t.trade_direction === 'buy') { e.buy += Number(t.input_amount) || 0; if (!e.firstBuy || t.created_at < e.firstBuy) e.firstBuy = t.created_at; } else e.sell += Number(t.output_amount) || 0;
  }
  for (const [tok, e] of byTok) {
    const at = new Date(e.firstBuy).getTime();
    let x = traded.get(tok); if (!x) { x = { at, arms: new Map(), fa: null }; traded.set(tok, x); }
    x.at = Math.min(x.at, at);
    x.arms.set(arm, e.sell - e.buy);
  }
}

// ── ticks 载入 ──
const tokInfo = new Map();     // tok → { arr: Float64Array stride 7 [ts,blk,li,px,bnb,tamt,flags], ord: 链上真序行号, t0, t1, plat, w?: 钱包数组（仅成交票）, buy?: Uint8Array（仅成交票） }
const walletIndex = new Map(); // wallet → DB 行形状 ticks[]
const strPool = new Map();
const intern = (s) => { const v = strPool.get(s); if (v !== undefined) return v; strPool.set(s, s); return s; };
async function* gzLines(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  for await (const l of rl) if (l) yield l;
}
const windowToks = new Set();   // 已从窗口缓存加载的票（集合缓存据此判重叠）
async function loadAll() {
  const scopes = UNIVERSE === 'case' ? [CASE_SCOPE]
    : UNIVERSE === 'w1003' ? WIN_SCOPES.filter((x) => x.startsWith('win-20261003'))
    : [...WIN_SCOPES, CASE_SCOPE];
  for (const scope of scopes) {
    for (const plat of ['flap', 'fourmeme']) {
      const base = path.join(CACHE, scope, `${plat}.jsonl.gz`);
      if (!fs.existsSync(base)) continue;
      const isCase = scope === CASE_SCOPE && UNIVERSE !== 'case';   // case 宇宙：集合缓存独占，不跳重叠
      let kept = 0, skipped = 0;
      const handle = (l) => {
        const r = JSON.parse(l);
        const tok = intern(r.token_address);
        // 集合缓存只补窗口缓存没有的票：跳过条件=「该票已从窗口缓存加载」（不是「tokInfo 已存在」——
        // 后者会把集合独有票的后续行也跳掉，首版 bug：95 张集合独有票只剩 1 行）
        if (!isCase) windowToks.add(tok);
        else if (windowToks.has(tok)) { skipped++; return; }
        const ts = new Date(r.block_time).getTime();
        let info = tokInfo.get(tok);
        const isTraded = traded.has(tok) || ALL_FA;
        if (!info) { info = { tmp: [], t0: ts, t1: ts, plat, w: isTraded ? [] : null, buy: isTraded ? [] : null, ord: null }; tokInfo.set(tok, info); }
        if (ts < info.t0) info.t0 = ts; if (ts > info.t1) info.t1 = ts;
        info.tmp.push(ts, r.block_number, r.log_index, Number(r.price_bnb) || 0, Number(r.bnb_amount) || 0, Number(r.token_amount) || 0, r.price_outlier ? 1 : 0);
        const sa = r.sender_address ? intern(r.sender_address) : null;
        const ta = intern(r.trader_address);
        const w = sa || ta;
        const isBuy = String(r.trade_type).toLowerCase() === 'buy';
        if (info.w) { info.w.push(w); info.buy.push(isBuy ? 1 : 0); }
        let arr = walletIndex.get(w);
        if (!arr) { arr = []; walletIndex.set(w, arr); }
        arr.push({ token_address: tok, bnb_amount: Number(r.bnb_amount) || 0, trade_type: isBuy ? 'buy' : 'sell', block_time: r.block_time,
          price_usd: r.price_usd == null ? null : Number(r.price_usd), block_number: r.block_number, sender_address: sa, trader_address: ta });
        kept++;
      };
      for (const p of [base, path.join(CACHE, scope, `${plat}.delta.jsonl`)]) {
        if (!fs.existsSync(p)) continue;
        if (p.endsWith('.gz')) { for await (const l of gzLines(p)) handle(l); } else for (const l of fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)) handle(l);
      }
      console.log(`  载入 ${scope.slice(0, 34)}/${plat}: 保留 ${kept}${skipped ? '，集合重叠跳过 ' + skipped : ''}`);
    }
  }
  let total = 0;
  for (const [w, arr] of walletIndex) {   // 钱包内按时间排序（=引擎索引的时序形状）
    arr.sort((a, b) => new Date(a.block_time) - new Date(b.block_time));
    total += arr.length;
  }
  for (const info of tokInfo.values()) {
    info.arr = Float64Array.from(info.tmp);
    delete info.tmp;
    const n = info.arr.length / 7;
    const ord = Array.from({ length: n }, (_, i) => i);
    ord.sort((a, b) => { const A = info.arr, x = a * 7, y = b * 7; return A[x] - A[y] || A[x + 1] - A[y + 1] || A[x + 2] - A[y + 2]; });
    info.ord = ord;
    if (info.buy) info.buy = Uint8Array.from(info.buy);
  }
  console.log(`ticks：票 ${tokInfo.size} / 钱包 ${walletIndex.size} / 行 ${total}`);
}

// ── 标签工具 ──
const usable = (info, i) => { const o = i * 7; return info.arr[o + 6] === 0 && info.arr[o + 3] > 0 && info.arr[o + 4] >= MIN_PX_BNB; };
function peakTs(info) {
  let best = -1, bt = null;
  for (const i of info.ord) if (usable(info, i) && info.arr[i * 7 + 3] > best) { best = info.arr[i * 7 + 3]; bt = info.arr[i * 7]; }
  return bt;
}
/** ≤maxBlocks 个连续 block，自上一 block 末价的跌幅 ≤thr%（不看回弹）。返回最早命中的窗。 */
function findBlockDump(info, maxBlocks, thr, pkTs) {
  const blocks = [];
  for (const i of info.ord) {
    if (!usable(info, i)) continue;
    const o = i * 7, bn = info.arr[o + 1], px = info.arr[o + 3], ts = info.arr[o];
    const last = blocks[blocks.length - 1];
    if (last && last.bn === bn) { last.px = px; last.ts = ts; } else blocks.push({ bn, px, ts });
  }
  for (let i = 1; i < blocks.length; i++) {
    const prev = blocks[i - 1];
    let end = i;
    for (let k = 1; k < maxBlocks; k++) { if (i + k < blocks.length && blocks[i + k].bn === blocks[i + k - 1].bn + 1) end = i + k; else break; }
    const drop = (blocks[end].px / prev.px - 1) * 100;
    if (drop <= thr) return { peakTime: prev.ts, peakPrice: prev.px, floorTime: blocks[end].ts, floorPrice: blocks[end].px, drop, afterPeak: prev.ts >= pkTs };
  }
  return null;
}
const bdCache = new Map();
const blockDump = (tok, maxBlocks, thr) => {
  const k = `${tok}|${maxBlocks}|${thr}`;
  if (!bdCache.has(k)) bdCache.set(k, findBlockDump(tokInfo.get(tok), maxBlocks, thr, peakTs(tokInfo.get(tok))));
  return bdCache.get(k);
};
const visCache = new Map();
function visibleAt(tok) {  // 分类可见时刻：首个 idle 可见时刻（分类器口径，与回测 alignClassifiedAsOf 同理）；无空窗 → 末 tick + 60s
  if (!visCache.has(tok)) {
    const info = tokInfo.get(tok);
    const slim = [];
    for (let o = 0; o < info.arr.length; o += 7) slim.push({ ts: info.arr[o], bnbAmount: info.arr[o + 4] });
    visCache.set(tok, C.computeFirstIdleVisibleAt(slim) ?? (info.t1 + 60000));
  }
  return visCache.get(tok);
}
let buildLabels = function (variant) {
  const labels = new Map();
  const stat = { toWashFromNeutral: 0, toWashNew: 0, afterPeak: 0 };
  for (const [tok, info] of tokInfo) {
    const s = shape.get(tok);
    let cat = s ? s.cat : 'low_activity';
    let period = s && s.flash ? { peakTime: info.t0 + s.flash[0] * 1000, peakPrice: null, floorTime: info.t0 + s.flash[1] * 1000, floorPrice: null } : null;
    if (variant && s) {
      const bd = blockDump(tok, variant.maxBlocks, variant.thr);
      if (bd && s.maxMC >= MC_FLOOR && cat !== 'wash') {
        if (cat === 'high_mcap_wash') stat.toWashFromNeutral++; else { stat.toWashNew++; period = { peakTime: bd.peakTime, peakPrice: bd.peakPrice, floorTime: bd.floorTime, floorPrice: bd.floorPrice }; }
        cat = 'wash';
        if (bd.afterPeak) stat.afterPeak++;
      }
      // 生产 classifyToken 对齐：归因窗口=闪崩段优先，无闪崩段时回落块砸盘段——**不限市值**（<4K 的块砸盘票
      // 类别不变，但 flash_crash_period 仍记块砸盘段 → 段内卖出进靶向率分母）。首版模拟只给转 wash 的票记了窗口。
      if (bd && !period) period = { peakTime: bd.peakTime, peakPrice: bd.peakPrice, floorTime: bd.floorTime, floorPrice: bd.floorPrice };
    }
    const vis = visibleAt(tok);
    labels.set(tok, { category: cat, flashCrashPeriod: period, violentCrashBlocks: [], firstTickTime: info.t0, classifiedAtMs: vis, categoryVisibleAtMs: vis });
  }
  return { labels, stat };
}

// ── 参数化加载（生产文件零改动：编译期替换 builder 三常量）──
const BUILDER_PATH = require.resolve(path.join(REPO, 'src/services/wallet-profile-builder.js'));
const BUILDER_SRC = fs.readFileSync(BUILDER_PATH, 'utf8');
const SCORER_PATH = require.resolve(path.join(REPO, 'src/services/wallet-scorer.js'));
const SCORER_SRC = fs.readFileSync(SCORER_PATH, 'utf8');
function loadStack(badBuy, badSell, earlyMs, buyCats, ratioMode, capMinEvents = 1) {   // capMinEvents>1：探索臂——恶意封顶要求同侧案底 ≥N 次（生产=候选 ≥1 即施罚）
  let src = BUILDER_SRC;
  const rep = (re, val) => { if (!re.test(src)) throw new Error(`常量未命中 ${re}`); src = src.replace(re, val); };
  rep(/^const BAD_BUY_BNB = .*$/m, `const BAD_BUY_BNB = ${badBuy};`);
  rep(/^const BAD_SELL_BNB = .*$/m, `const BAD_SELL_BNB = ${badSell};`);
  rep(/^const BAD_BUY_EARLY_MS = .*$/m, `const BAD_BUY_EARLY_MS = ${earlyMs};`);
  // 买入案底的 token 类别集合（缺省=现行四类 wash/pump_dump/low_quality/low_activity）
  if (buyCats) rep(/^const BAD_BUY_CATEGORIES = .*$/m, `const BAD_BUY_CATEGORIES = ${JSON.stringify(buyCats)};`);
  for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(REPO, 'src'))) delete require.cache[k];
  const m = new Module(BUILDER_PATH, null);
  m.filename = BUILDER_PATH; m.paths = Module._nodeModulePaths(path.dirname(BUILDER_PATH));
  require.cache[BUILDER_PATH] = m;
  m._compile(src, BUILDER_PATH);
  // 靶向率口径注入（生产现行=T266 两侧独立取大 max(buyRatio,sellRatio)；由计数现算）：
  //   'pooled' = 回放 T266 前的合并口径 (badBuy+badSell)/(earlyBuy+crashSell)（对照臂）
  //   'sell'   = 只看卖出侧（去掉买入案底的探索臂）
  //   null/'max' = 不动生产代码
  const reNew = /^(\s*)const effBadRatio = hasDenom \? Math\.max\(buyRatio, sellRatio\) : 0;.*$/m;
  const reDenom = /^(\s*)const hasDenom = buyRatioOk \|\| sellRatioOk;.*$/m;
  let scorerSrc = SCORER_SRC;
  if (ratioMode === 'pooled' || ratioMode === 'sell') {
    if (!reNew.test(scorerSrc)) throw new Error('评分器靶向率行未命中（生产应为 T266 max 形态）');
    const expr = ratioMode === 'pooled'
      ? '(hasDenom && totalCand > 0) ? totalBad / totalCand : 0'
      : 'sellRatioOk ? sellRatio : 0';
    scorerSrc = scorerSrc.replace(reNew, `$1const effBadRatio = ${expr};`);
  }
  if (capMinEvents > 1) {
    if (!reDenom.test(scorerSrc)) throw new Error('评分器 hasDenom 行未命中');
    scorerSrc = scorerSrc.replace(reDenom, `$1const hasDenom = (buyRatioOk && badBuyN >= ${capMinEvents}) || (sellRatioOk && badSellN >= ${capMinEvents});`);
  }
  if (scorerSrc !== SCORER_SRC) {
    const sm = new Module(SCORER_PATH, null);
    sm.filename = SCORER_PATH; sm.paths = Module._nodeModulePaths(path.dirname(SCORER_PATH));
    require.cache[SCORER_PATH] = sm;
    sm._compile(scorerSrc, SCORER_PATH);
  }
  const gate = require(path.join(REPO, 'src/market-analysis/tpa-gate.js'));
  const scorer = require(path.join(REPO, 'src/services/wallet-scorer.js'));
  return { TpaGateService: gate.TpaGateService, scorer, builder: m.exports };
}
function makeService(stack, labels) {
  const svc = new stack.TpaGateService(LOOKBACK_DAYS == null ? {} : { profileLookbackDays: LOOKBACK_DAYS }, { alignClassifiedAsOf: true });
  svc._getClient = () => null;                      // 索引 + 标签缓存全命中 → 零 DB
  svc._walletTicksPreloaded = walletIndex;
  svc._tokenProfileCache = new Map(labels);
  return svc;
}
// faState：买入时刻的净持仓者（钱包净 token 量；尘 tick 不计，同 live collector 门）
function faStateOf(tok, at) {
  const info = tokInfo.get(tok); const arr = info.arr;
  const net = new Map(); let buyT = 0, sellT = 0;
  for (let i = 0, n = arr.length / 7; i < n; i++) {
    const o = i * 7;
    if (arr[o] > at || arr[o + 4] < DUST) continue;
    const tamt = arr[o + 5];
    if (tamt <= 0) continue;
    const w = info.w[i];
    if (info.buy[i]) { net.set(w, (net.get(w) || 0) + tamt); buyT += tamt; } else { net.set(w, (net.get(w) || 0) - tamt); sellT += tamt; }
  }
  const cr = creators[tok] || {};
  return { _walletNetTokens: net, creatorAddress: cr.creator || null, totalSupply: cr.supply > 0 ? cr.supply : (info.plat === 'flap' ? 1e9 : 0), totalBuyTokens: buyT, totalSellTokens: sellT };
}

// 规则 = [名称, 买线, 卖线, 买入窗 ms, wash 放宽 [最多块数, 跌幅%], 买入案底类别集合(null=现行四类)]
const MANIP = ['wash', 'pump_dump']; // 买入案底只认操纵类票（不含 low_quality/low_activity）
// 规则表 = 台账 T266 效果表 + 买入侧单杠杆 + 决策网格（--step=tpa 可复现台账数字）
const RULES = [
  ['旧口径（现行前：1.0/2.0/3s·合并比率·旧标签）', 1.0, 2.0, 3000, null, null, 'pooled'],
  ['T266 落码值（0.1·0.02·60s·两侧独立·bsc-v3 标签）', 0.1, 0.02, 60000, [2, -30], null, null],
];
const fmt2 = (v) => (v == null ? '-' : v.toFixed(2));
const sumP = (arr) => arr.reduce((s, x) => s + x, 0);
const labOf = (lab) => (lab ? { maxBlocks: lab[0], thr: lab[1] } : null);

(async () => {
  console.log(`钱包历史宇宙: ${{ case: '仅集合缓存（=集合通道回测引擎）', w1003: '仅 w1003 窗口缓存（=w1003 窗口通道回测引擎）', all: '窗口+集合（live 近似）' }[UNIVERSE] || UNIVERSE}`);
  console.log(`输入：成交票 ${traded.size}（集合窗 ${[...traded.values()].filter((x) => x.arms.has('集合窗')).length} / w1003 ${[...traded.values()].filter((x) => x.arms.has('w1003')).length}）`);
  await loadAll();
  // 库内标签：形状与 TpaGateService._normalizeTokenProfile 一致（无行=null=未分类，builder 跳过该票）
  const dbLabels = LABELS_F ? new Map(fs.readFileSync(LABELS_F, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.token_address, r.row]; })) : null;
  if (dbLabels) { let nn = 0; for (const v of dbLabels.values()) if (v === null) nn++; console.log(`库内标签：${dbLabels.size} 票（无行/null ${nn}）← ${LABELS_F}`); }
  const buildLabelsOrig = buildLabels;
  buildLabels = (variant) => (dbLabels ? { labels: dbLabels, stat: { toWashFromNew: 0, toWashNew: 0, afterPeak: 0, db: true } } : buildLabelsOrig(variant));
  let noTicks = 0;
  for (const [tok, x] of traded) { if (tokInfo.has(tok)) x.fa = faStateOf(tok, x.at); else { traded.delete(tok); noTicks++; } }
  if (noTicks) console.log(`⚠ 无 ticks 的成交票 ${noTicks}（已剔除）`);
  const tradedList = [...traded.entries()].sort((a, b) => a[1].at - b[1].at);

  if (STEP === 'labels' || STEP === 'all') {
    console.log('\n══ ① wash 识别放宽：票数（4 窗口 + 集合票）');
    const base = buildLabels(null).labels;
    const cnt = (labels) => { const c = { wash: [0, 0], hmw: 0 }; for (const [tok, L] of labels) { if (L.category === 'wash') c.wash[tokInfo.get(tok).plat === 'flap' ? 0 : 1]++; else if (L.category === 'high_mcap_wash') c.hmw++; } return c; };
    const b0 = cnt(base);
    console.log(`   现行：wash ${b0.wash[0] + b0.wash[1]}（flap ${b0.wash[0]} / fourmeme ${b0.wash[1]}）| high_mcap_wash ${b0.hmw} | 案源票=${base.get(CASE_TOK).category}`);
    for (const [maxBlocks, thr] of [[1, -30], [1, -25], [2, -30], [2, -25], [2, -20], [3, -30], [4, -30], [4, -25], [6, -30], [6, -25]]) {
      const t0 = Date.now();
      const { labels, stat } = buildLabels({ maxBlocks, thr });
      const c = cnt(labels);
      console.log(`   ≤${maxBlocks} 块跌 ≥${-thr}%：wash ${c.wash[0] + c.wash[1]}（+${c.wash[0] + c.wash[1] - b0.wash[0] - b0.wash[1]}；flap ${c.wash[0]} / fourmeme ${c.wash[1]}）= 新增 ${stat.toWashNew} + 中性类转 wash ${stat.toWashFromNeutral} | high_mcap_wash 余 ${c.hmw} | 转 wash 的里发生在全局最高价之后 ${stat.afterPeak} | 案源票=${labels.get(CASE_TOK).category} | ${Date.now() - t0}ms`);
    }
  }

  if (STEP === 'tpa' || STEP === 'all') {
    console.log('\n══ ② TPA 门效果（真实 TpaGateService.evaluate；两窗基线臂每票首个买入时刻；默认线 score≤2 ∨ ratio≤0.3；分类可见时刻对齐=回测口径）');
    for (const arm of ['集合窗', 'w1003']) {
      const list = tradedList.filter(([, x]) => x.arms.has(arm));
      const all = list.map(([, x]) => x.arms.get(arm));
      console.log(`\n【${arm}】成交票 ${list.length}：亏 ${all.filter((v) => v < -1e-9).length}（Σ${fmt2(sumP(all.filter((v) => v < -1e-9)))}） 赢 ${all.filter((v) => v > 1e-9).length}（Σ${fmt2(sumP(all.filter((v) => v > 1e-9)))}） | 基线 ROI ${((sumP(all) / (all.length * 0.2)) * 100).toFixed(2)}%`);
      console.log('   规则                               拦/放   放行集 亏/赢（Σpnl）          拦截集 亏/赢（Σpnl）         | 放行ROI | 持仓者里：卖出案底 买入案底 团伙在场 | 未评估');
      for (const [name, b, sl, t, lab, cats, rm] of RULES) {
        const stack = loadStack(b, sl, t, cats, rm);
        const { labels } = buildLabels(labOf(lab));
        const svc = makeService(stack, labels);
        const res = new Map();
        for (const [tok, x] of list) {
          svc._walletProfileCache.clear();   // 每票按其买入时刻精确评估（不留 TTL 缓存跨票串用）
          const r = await svc.evaluate({ tokenAddress: tok, faState: x.fa, asOfMs: x.at });
          let bs = 0, bb = 0, cw = 0;
          for (const h of svc._collectTopHolders(x.fa)) {
            const c = svc._walletProfileCache.get(h.address); const p = c && c.profile;
            if (p) { if ((p.badSellCount || 0) > 0) bs++; if ((p.badBuyCount || 0) > 0) bb++; }
            if (crewAll.has(h.address)) cw++;
          }
          res.set(tok, { hit: r.status === 'assessed' ? !!r.hit : false, status: r.status, code: r.code, bs, bb, cw });
        }
        const pass = list.filter(([tok]) => !res.get(tok).hit).map(([, x]) => x.arms.get(arm));
        const hit = list.filter(([tok]) => res.get(tok).hit).map(([, x]) => x.arms.get(arm));
        const pl = pass.filter((v) => v < -1e-9), pw = pass.filter((v) => v > 1e-9), hl = hit.filter((v) => v < -1e-9), hw = hit.filter((v) => v > 1e-9);
        const vs = list.filter(([tok]) => res.get(tok).bs > 0).length, vb = list.filter(([tok]) => res.get(tok).bb > 0).length, vc = list.filter(([tok]) => res.get(tok).cw > 0).length;
        const na = list.filter(([tok]) => res.get(tok).status !== 'assessed').length;
        const cLs = list.filter(([tok]) => res.get(tok).code === 'low_score').length, cZr = list.filter(([tok]) => res.get(tok).code === 'low_zhuang_ratio').length;
        const roi = pass.length ? (sumP(pass) / (pass.length * 0.2)) * 100 : 0;   // 每票投入按 0.2 BNB
        console.log(`   ${name.padEnd(32)} ${String(hit.length).padStart(3)}/${String(pass.length).padStart(3)}  ${String(pl.length).padStart(3)}/${String(pw.length).padStart(3)}（${fmt2(sumP(pl))}|${fmt2(sumP(pw))}）   ${String(hl.length).padStart(3)}/${String(hw.length).padStart(3)}（${fmt2(sumP(hl))}|${fmt2(sumP(hw))}） | ${roi.toFixed(1).padStart(6)}% |   ${String(vs).padStart(3)}      ${String(vb).padStart(3)}      ${String(vc).padStart(3)}   | ${na}  [低分 ${cLs} / 庄散比 ${cZr}]`);
      }
    }
  }

  if (STEP === 'parity') {
    // 生产实现 vs 模拟实现对拍：分类器 findBlockDump（生产，输入打乱+带 logIndex） vs 本脚本 findBlockDump（模拟，链上真序）
    const C = require(path.join(REPO, 'scripts/shared/token-classifier'));
    let n = 0, bothNull = 0, bothHitSame = 0, mismatch = 0, catMismatch = 0;
    const samples = [];
    const catCount = { prod: {}, sim: {} };
    const catTrans = {};
    const { labels: simLabels } = buildLabels({ maxBlocks: 2, thr: -30 });   // 模拟标签一次性构建
    for (const [tok, info] of tokInfo) {
      const sim = findBlockDump(info, 2, -30, peakTs(info));
      // 美元价：用 BNB/USD 常数比例 K 使 maxMarketCap 恰等于形状普查的 maxMC（同一市值口径比类别）
      const sh0 = shape.get(tok);
      let hi = 0;
      for (const i of info.ord) if (usable(info, i) && info.arr[i * 7 + 3] > hi) hi = info.arr[i * 7 + 3];
      const K = (sh0 && sh0.maxMC > 0 && hi > 0) ? sh0.maxMC / (sh0.supply * hi) : 0;
      const slim = [];
      for (let i = 0, len = info.arr.length / 7; i < len; i++) {
        const o = i * 7;
        slim.push({ ts: info.arr[o], isBuy: true, bnbAmount: info.arr[o + 4], priceBnb: info.arr[o + 3], priceUsd: info.arr[o + 3] * K,
          blockNumber: info.arr[o + 1], logIndex: info.arr[o + 2], priceReliable: info.arr[o + 6] === 0 && info.arr[o + 3] > 0 && info.arr[o + 4] >= DUST_SIM });
      }
      const slimOrdered = info.ord.map((i) => slim[i]);   // 链上真序副本（classifyToken 要求 ts 升序）——先于打乱生成
      // 打乱输入序（仅 findBlockDump：生产实现内部按 (blockNumber, logIndex, ts) 稳定排序）
      for (let i = slim.length - 1; i > 0; i--) { const j = (i * 2654435761 + slim.length) % (i + 1); [slim[i], slim[j]] = [slim[j], slim[i]]; }
      const prod = C.findBlockDump(slim);
      n++;
      const same = (!!prod === !!sim) && (!prod || (prod.peakTime === sim.peakTime && prod.peakPrice === sim.peakPrice && prod.floorTime === sim.floorTime && prod.floorPrice === sim.floorPrice && Math.abs(prod.dropPct - sim.drop) < 1e-9));
      if (!prod && !sim) bothNull++; else if (same) bothHitSame++; else { mismatch++; if (samples.length < 8) samples.push({ tok, prod, sim }); }
      // 类别对拍：生产 classifyToken（全量判据）vs 模拟标签（buildLabels(≤2块-30%)）
      const sh = shape.get(tok);
      if (sh && sh.n >= 10 && sh.maxMC > 0) {
        const r = C.classifyToken(slimOrdered, { totalSupply: sh.supply });
        const simCat = simLabels.get(tok).category;
        catCount.prod[r.category] = (catCount.prod[r.category] || 0) + 1;
        catCount.sim[simCat] = (catCount.sim[simCat] || 0) + 1;
        if (r.category !== simCat) { catMismatch++; const k = `${sh.cat}→生产 ${r.category} / 模拟 ${simCat}`; catTrans[k] = (catTrans[k] || 0) + 1; if (catMismatch <= 8) samples.push({ cat: true, tok, prod: r.category, sim: simCat, shCat: sh.cat, nRows: info.arr.length / 7, shN: sh.n, shMC: sh.maxMC, prodMC: Math.round(r.maxMarketCap), shFlash: sh.flash, prodFlash: r.flashCrashPeriod && [r.flashCrashPeriod.peakTime - info.t0, r.flashCrashPeriod.floorTime - info.t0], shV: sh.violent, reason: (r.reason || '').slice(0, 120) }); }
      }
      if (n % 20000 === 0) console.log(`  已对拍 ${n} 票（块砸盘不一致 ${mismatch}，类别不一致 ${catMismatch}）`);
    }
    console.log(`\n══ 生产 vs 模拟 对拍（${n} 票）：块砸盘段 两边皆无 ${bothNull} / 两边命中且相同 ${bothHitSame} / 不一致 ${mismatch}；类别不一致 ${catMismatch}`);
    console.log('   生产类别分布:', JSON.stringify(catCount.prod));
    console.log('   模拟类别分布:', JSON.stringify(catCount.sim));
    console.log('   类别迁移（原类别→生产/模拟）:', JSON.stringify(Object.entries(catTrans).sort((x, y) => y[1] - x[1]).slice(0, 12)));
    for (const x of samples) console.log('   样例:', JSON.stringify(x));
  }

  if (STEP === 'lines') {
    // 线扫描（T266 落码口径·生产常量直跑·画像回看 14 天缺省）：每个信号只评估一次，取 score/ratio 后离线套各条线
    const stack = loadStack(0.1, 0.02, 60000, null, null);
    const { labels } = buildLabels({ maxBlocks: 2, thr: -30 });
    const svc = makeService(stack, labels);
    const THRS = [0.3, 0.4, 0.5, 0.6, 0.8, 1.0, 1.2, 1.5, 2.0, 2.5, 3.0];
    const q = (arr, p) => { const a = arr.filter((v) => v != null && Number.isFinite(v)).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null; };
    for (const arm of ['集合窗', 'w1003']) {
      const list = tradedList.filter(([, x]) => x.arms.has(arm));
      if (!list.length) { console.log(`\n【${arm}】本宇宙下无成交票可评估`); continue; }
      const res = new Map(); const tokScores = new Map();
      const hTot = [], hScore = [], tokScore = [];
      for (const [tok, x] of list) {
        svc._walletProfileCache.clear();
        const r = await svc.evaluate({ tokenAddress: tok, faState: x.fa, asOfMs: x.at });
        res.set(tok, r);
        if (r.status !== 'assessed') continue;
        tokScore.push(r.score);
        const hs = svc._collectTopHolders(x.fa).map((h) => svc._walletProfileCache.get(h.address) && svc._walletProfileCache.get(h.address).profile).filter(Boolean);
        if (!hs.length) continue;
        // 持仓量加权：top 持仓钱包（首位）的成交额与分数
        const top = hs[0];
        hTot.push(top.totalBnb || 0); hScore.push(stack.scorer.scoreProfile(top).score);   // 缓存里的画像未带 score（evaluate 写在副本上）→ 现算
        tokScores.set(tok, { score: r.score, ratio: r.ratio, ratioInfinite: r.ratioInfinite, topTotal: top.totalBnb || 0, topScore: stack.scorer.scoreProfile(top).score, holders: hs.length });
      }
      const all = list.map(([, x]) => x.arms.get(arm));
      if (DUMP) fs.appendFileSync(DUMP, list.map(([tok, x]) => JSON.stringify({ arm, tok, at: new Date(x.at).toISOString(), status: res.get(tok).status, score: res.get(tok).score ?? null, ratio: res.get(tok).ratio ?? null, ratioInfinite: !!res.get(tok).ratioInfinite, pnl: x.arms.get(arm) })).join('\n') + '\n');
      console.log(`\n══ 线扫描【${arm}】（宇宙=${UNIVERSE}；画像回看=${LOOKBACK_DAYS == null ? '缺省14天' : LOOKBACK_DAYS}；可评估票 ${tokScore.length}/${list.length}）`);
      console.log(`   票级分数分位 p10/p25/p50/p75/p90: ${[0.1, 0.25, 0.5, 0.75, 0.9].map((p) => q(tokScore, p)?.toFixed(2)).join(' / ')}`);
      console.log(`   首位持仓钱包：成交额(totalBnb)分位 p25/p50/p75/p90: ${[0.25, 0.5, 0.75, 0.9].map((p) => q(hTot, p)?.toFixed(2)).join(' / ')} BNB | 其分数分位 p25/p50/p75/p90: ${[0.25, 0.5, 0.75, 0.9].map((p) => q(hScore, p)?.toFixed(2)).join(' / ')}`);
      console.log(`   基线全部成交票: ${all.length} 张 | 胜率 ${pct2(all.filter((v) => v > 1e-9).length, all.filter((v) => Math.abs(v) > 1e-9).length)} | ROI ${roi2(all)}`);
      console.log('   scoreThr   放行票   亏/赢       胜率      放行ROI    净额(BNB)');
      for (const thr of THRS) {
        const pass = list.filter(([tok]) => { const r = res.get(tok); return r.status === 'assessed' && !(r.score <= thr || (!r.ratioInfinite && r.ratio != null && r.ratio <= 0.3)); }).map(([, x]) => x.arms.get(arm));
        const l = pass.filter((v) => v < -1e-9), w = pass.filter((v) => v > 1e-9);
        console.log(`   ${String(thr).padEnd(9)} ${String(pass.length).padStart(5)}    ${String(l.length).padStart(3)}/${String(w.length).padStart(3)}     ${pct2(w.length, l.length + w.length).padStart(7)}   ${roi2(pass).padStart(8)}    ${SIG2(pass.reduce((a, b) => a + b, 0))}`);
      }
    }
    function pct2(a, b) { return b > 0 ? (a / b * 100).toFixed(1) + '%' : '-'; }
    function roi2(arr) { const buy = arr.length * 0.2; const pnl = arr.reduce((a, b) => a + b, 0); return buy > 0 ? (pnl / buy * 100).toFixed(1) + '%' : '-'; }
    function SIG2(v) { return (v >= 0 ? '+' : '') + v.toFixed(3); }
  }

  if (STEP === 'badshare') {
    // 案底轴扫描（T266 落码口径·生产常量直跑）：不看总分线，看「买入时刻 top 持仓者里有案底 / 受罚的钱包数与持仓占比」
    // 与票级盈亏的关系——总分 = 钱包累计成交额主导（随钱包历史深浅漂移），案底占比是 T266 直接作用的那一维。
    //   省面 = 拦截集里亏损票的亏损合计（拦下即省）；误伤 = 拦截集里盈利票的盈利合计（拦下即丢）；净 = 省面 − 误伤（>0 拦了才划算）
    // --rules=old|t266（缺省 t266）：old=归因重定前的 1.0 / 2.0 / 3s·合并比率·无块砸盘判据——对照 T266 把分数挪了多少
    const OLD = (argv.find((a) => a.startsWith('--rules=')) || '--rules=t266').split('=')[1] === 'old';
    const CAP_MIN_EVENTS = Number((argv.find((a) => a.startsWith('--cap-min-events=')) || '--cap-min-events=1').split('=')[1]);   // 探索臂：封顶要求同侧案底 ≥N 次
    const stack = OLD ? loadStack(1.0, 2.0, 3000, null, 'pooled', CAP_MIN_EVENTS) : loadStack(0.1, 0.02, 60000, null, null, CAP_MIN_EVENTS);
    const { labels } = OLD ? buildLabels(null) : buildLabels({ maxBlocks: 2, thr: -30 });
    const svc = makeService(stack, labels);
    const sgn = (v) => (v >= 0 ? '+' : '') + v.toFixed(3);
    const row = (name, arr, baseLossRate) => {
      const l = arr.filter((v) => v < -1e-9), w = arr.filter((v) => v > 1e-9);
      const ls = sumP(l), ws = sumP(w);
      const lr = l.length + w.length > 0 ? (l.length / (l.length + w.length) * 100) : null;
      const lrTxt = lr == null ? '     -' : lr.toFixed(1).padStart(5) + '%' + (lr > baseLossRate ? '↑' : ' ');
      return `   ${name.padEnd(22)} ${String(arr.length).padStart(4)}   ${String(l.length).padStart(3)}/${String(w.length).padStart(3)}  ${lrTxt}  ${fmt2(ls).padStart(7)}   +${fmt2(ws).padStart(6)}   ${sgn(ls + ws).padStart(8)}`;
    };
    for (const arm of ['集合窗', 'w1003']) {
      const list = tradedList.filter(([, x]) => x.arms.has(arm));
      if (!list.length) { console.log(`\n【${arm}】本宇宙下无成交票可评估`); continue; }
      const all = list.map(([, x]) => x.arms.get(arm));
      const baseLossRate = all.filter((v) => v < -1e-9).length / all.filter((v) => Math.abs(v) > 1e-9).length * 100;
      const feat = new Map();
      const capT = { holders: 0, lowVol: 0, mal: 0, ll: 0, tl: 0, ext: 0, human: 0, tier2: 0, any: 0 };   // 持仓钱包评分里各封顶的命中数（可同时命中多个）
      const dim = { vol: 0, avg: 0, before: 0, after: 0, tot: [], avgBnb: [], newW: 0, volZero: 0, creator: 0 };   // 缺省锚点下各维度分均值 + 持仓钱包画像概貌
      let lowFloatToks = 0;
      for (const [tok, x] of list) {
        svc._walletProfileCache.clear();
        const r = await svc.evaluate({ tokenAddress: tok, faState: x.fa, asOfMs: x.at });
        const hs = svc._collectTopHolders(x.fa);
        const totNet = hs.reduce((s, h) => s + h.net, 0) || 1;
        if ((svc._buildHoldingFactors(x.fa).TPAPre_walletHoldingPct ?? 99) < 12) lowFloatToks++;
        const f = { n: 0, bs: 0, bs3: 0, pen: 0, penOnly: 0, crew: 0, bsW: 0, bs3W: 0, penW: 0, score: r.status === 'assessed' ? r.score : null, status: r.status };
        for (const h of hs) {
          const c = svc._walletProfileCache.get(h.address);
          if (!c || !c.profile) continue;
          const p = c.profile;
          const wt = Math.max(0, h.net) / totNet;
          f.n++;
          const sc = stack.scorer.scoreProfile(p);
          const bd = sc.breakdown;
          capT.holders++;
          dim.vol += (bd.volume && bd.volume.score) || 0; dim.avg += (bd.avg && bd.avg.score) || 0;
          dim.before += bd.totalBeforeCap || 0; dim.after += sc.score;
          dim.tot.push(p.totalBnb || 0); dim.avgBnb.push(p.avgBnb || 0);
          if ((p.tokenCount ?? 0) <= 1) dim.newW++;
          if ((p.totalBnb || 0) <= 0.4) dim.volZero++;
          if (p.isCreator) dim.creator++;
          if (bd.lowVolumeCap && bd.lowVolumeCap.applied) capT.lowVol++;
          if (bd.maliciousCap && bd.maliciousCap.applied) capT.mal++;
          if (bd.lowLevelCap && bd.lowLevelCap.applied) capT.ll++;
          if (bd.tinyLevelCap && bd.tinyLevelCap.applied) capT.tl++;
          if (bd.lltlExtCap && bd.lltlExtCap.applied) capT.ext++;
          if (bd.badActionByHumanCap && bd.badActionByHumanCap.applied) capT.human++;
          if (bd.tier2Penalty && bd.tier2Penalty.applied) capT.tier2++;
          if (bd.totalBeforeCap - sc.score > 1e-9) capT.any++;
          const mc = bd.maliciousCap || {};
          const pen = mc.capValue != null && !mc.incidentalExempt;
          if ((p.badSellCount || 0) > 0) { f.bs++; f.bsW += wt; }
          if ((p.badSellCount || 0) >= 3) { f.bs3++; f.bs3W += wt; }
          if (pen) { f.pen++; f.penW += wt; }
          if (crewAll.has(h.address)) f.crew++;
        }
        feat.set(tok, f);
      }
      const pnl = (tok) => traded.get(tok).arms.get(arm);
      const of = (pred) => list.filter(([tok]) => pred(feat.get(tok))).map(([tok]) => pnl(tok));
      console.log(`\n══ 案底轴扫描【${arm}】（宇宙=${UNIVERSE}；${OLD ? '旧口径（T266 前）' : 'T266 落码口径'}${CAP_MIN_EVENTS > 1 ? '·封顶要求同侧案底 ≥' + CAP_MIN_EVENTS + ' 次' : ''}；成交票 ${list.length}，基线亏损率 ${baseLossRate.toFixed(1)}%、ROI ${((sumP(all) / (all.length * 0.2)) * 100).toFixed(2)}%、净额 ${sgn(sumP(all))}）`);
      // 分桶：按「有卖出案底的持仓钱包数」
      console.log('   ① 按 top 持仓者里「有卖出案底」钱包数分桶（每桶：票数 亏/赢 亏损率 亏损合计 盈利合计 净额）');
      for (const [name, lo, hi] of [['0 个', 0, 0], ['1 个', 1, 1], ['2 个', 2, 2], ['3~5 个', 3, 5], ['6~9 个', 6, 9], ['≥10 个', 10, 1e9]]) {
        console.log(row(name, of((f) => f.bs >= lo && f.bs <= hi), baseLossRate));
      }
      console.log('   ② 按「有卖出案底」钱包的持仓占比分桶');
      for (const [name, lo, hi] of [['<10%', 0, 0.1], ['10~25%', 0.1, 0.25], ['25~50%', 0.25, 0.5], ['≥50%', 0.5, 1.01]]) {
        console.log(row(name, of((f) => f.bsW >= lo && f.bsW < hi), baseLossRate));
      }
      console.log('   ③ 按「受恶意封顶（进惩罚区）」钱包数分桶');
      for (const [name, lo, hi] of [['0 个', 0, 0], ['1 个', 1, 1], ['2 个', 2, 2], ['3~4 个', 3, 4], ['5~9 个', 5, 9], ['≥10 个', 10, 1e9]]) {
        console.log(row(name, of((f) => f.pen >= lo && f.pen <= hi), baseLossRate));
      }
      // 盈亏不对称决定的盈亏平衡亏损率：avg赢×(1−p) = avg亏×p → p* = avg赢/(avg赢+avg亏)。拦截集亏损率须高于 p* 拦截才不亏本金
      const avgW = sumP(all.filter((v) => v > 1e-9)) / all.filter((v) => v > 1e-9).length, avgL = -sumP(all.filter((v) => v < -1e-9)) / all.filter((v) => v < -1e-9).length;
      console.log(`   盈亏不对称：平均赢 ${avgW.toFixed(4)} BNB / 平均亏 ${avgL.toFixed(4)} BNB（${(avgW / avgL).toFixed(1)}:1）→ 拦截集亏损率须 > ${(avgW / (avgW + avgL) * 100).toFixed(1)}% 拦截才不丢净额`);
      console.log('   ④ 门判据扫描：满足即拦（拦截集：票数 亏/赢 亏损率[↑=高于基线] 省面 误伤 净=省面−误伤 | 余下放行集：票数 ROI 净额）');
      const gates = [
        ['卖出案底钱包 ≥1', (f) => f.bs >= 1], ['卖出案底钱包 ≥2', (f) => f.bs >= 2], ['卖出案底钱包 ≥3', (f) => f.bs >= 3], ['卖出案底钱包 ≥5', (f) => f.bs >= 5],
        ['卖出案底持仓占比 ≥25%', (f) => f.bsW >= 0.25], ['卖出案底持仓占比 ≥50%', (f) => f.bsW >= 0.5],
        ['惯犯(≥3次卖出案底) ≥1', (f) => f.bs3 >= 1], ['惯犯 ≥2', (f) => f.bs3 >= 2], ['惯犯持仓占比 ≥25%', (f) => f.bs3W >= 0.25],
        ['受罚钱包 ≥1', (f) => f.pen >= 1], ['受罚钱包 ≥2', (f) => f.pen >= 2], ['受罚钱包 ≥3', (f) => f.pen >= 3],
        ['受罚持仓占比 ≥25%', (f) => f.penW >= 0.25], ['受罚持仓占比 ≥50%', (f) => f.penW >= 0.5],
        ['已知砸盘团伙成员 ≥1', (f) => f.crew >= 1],
        ['案底 ≥3 且占比 ≥50%', (f) => f.bs >= 3 && f.bsW >= 0.5],
      ];
      for (const [name, pred] of gates) {
        const b = of(pred);
        const pass = list.filter(([tok]) => !pred(feat.get(tok))).map(([tok]) => pnl(tok));
        console.log(row(name, b, baseLossRate) + `   |  ${String(pass.length).padStart(3)}  ${pass.length ? ((sumP(pass) / (pass.length * 0.2)) * 100).toFixed(1).padStart(6) + '%' : '     -'}  ${sgn(sumP(pass)).padStart(8)}`);
      }
      const avg = (k) => { const a = [...feat.values()]; return a.length ? a.reduce((s, f) => s + f[k], 0) / a.length : NaN; };
      console.log(`   均值（每票）：top 持仓者 ${avg('n').toFixed(2)} 个 | 有卖出案底 ${avg('bs').toFixed(2)} 个 / 持仓占比 ${(avg('bsW') * 100).toFixed(0)}% | 惯犯 ${avg('bs3').toFixed(2)} 个 | 受罚 ${avg('pen').toFixed(2)} 个 / 持仓占比 ${(avg('penW') * 100).toFixed(0)}% | 已知团伙成员 ${avg('crew').toFixed(2)} 个`);
      const pc = (k) => (capT.holders ? (capT[k] / capT.holders * 100).toFixed(1) : '-');
      const qd = (arr, f) => { const a = [...arr].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * f))] : NaN; };
      const nH = capT.holders || 1;
      console.log(`   持仓钱包画像概貌（${capT.holders} 个钱包×票）：累计成交 p25/p50/p75/p90 ${[0.25, 0.5, 0.75, 0.9].map((f) => qd(dim.tot, f).toFixed(2)).join(' / ')} BNB | 单笔均额 ${[0.25, 0.5, 0.75, 0.9].map((f) => qd(dim.avgBnb, f).toFixed(3)).join(' / ')} BNB | 只交易过本票（新钱包）${(dim.newW / nH * 100).toFixed(1)}% | 累计成交 ≤0.4 BNB（成交额维度 0 分）${(dim.volZero / nH * 100).toFixed(1)}% | creator ${(dim.creator / nH * 100).toFixed(1)}%`);
      console.log(`   缺省锚点下钱包分构成（均值）：成交额维度 ${(dim.vol / nH).toFixed(2)} + 单笔均额维度 ${(dim.avg / nH).toFixed(2)} + 0.25 → 封顶前 ${(dim.before / nH).toFixed(2)} → 封顶后 ${(dim.after / nH).toFixed(2)}`);
      { const scs = list.map(([tok]) => feat.get(tok).score).filter((v) => v != null);
        const pass2 = scs.filter((v) => v > 2).length;
        console.log(`   票级分 p10/p25/p50/p75/p90: ${[0.1, 0.25, 0.5, 0.75, 0.9].map((f) => qd(scs, f).toFixed(2)).join(' / ')} | 线 2 放行 ${pass2}/${scs.length}`); }
      console.log(`   持仓钱包评分封顶命中（${capT.holders} 个钱包×票，可同时命中多个）：任一封顶压低总分 ${pc('any')}% | 低交易额中性化（累计成交 <4 BNB）${pc('lowVol')}% | 恶意封顶 ${pc('mal')}% | low-level ${pc('ll')}% | tiny-level ${pc('tl')}% | ll/tl 扩展 ${pc('ext')}% | 人工名单 ${pc('human')}% | Tier2 衰减 ${pc('tier2')}% || 票级低流通降权（流入钱包占比 <12%）${lowFloatToks} 票`);
    }
  }

  if (STEP === 'tokens') {
    // 导出本宇宙全部票地址（供 182 导出库内标签）：--dump=<file>
    if (!DUMP) throw new Error('--step=tokens 须给 --dump=<file>');
    fs.writeFileSync(DUMP, [...tokInfo.keys()].join('\n') + '\n');
    console.log(`票地址 ${tokInfo.size} → ${DUMP}`);
  }

  if (STEP === 'fidelity') {
    // 与引擎臂逐票对拍：--engine=<file>（tmp-t266-eng-scores.cjs：每票首个被 TPA 评估的买信号 {tok,at,score,hit}）
    //   模拟侧对同一批票在「引擎首个评估时刻」评估（不是基线首买时刻）——时刻、标签、钱包 ticks 三者都对齐后才比分数
    if (!ENG_F) throw new Error('--step=fidelity 须给 --engine=<file>');
    const eng = new Map(fs.readFileSync(ENG_F, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return [r.tok, r]; }));
    const stack = loadStack(0.1, 0.02, 60000, null, null);
    const { labels } = buildLabels({ maxBlocks: 2, thr: -30 });
    const svc = makeService(stack, labels);
    let n = 0, same = 0, close = 0; const diffs = [];
    let engPass = 0, simPassAtEng = 0, agreePass = 0;
    for (const [tok, e] of eng) {
      // 该票在模拟里的持仓态：取任一臂的成交记录（faStateOf 只依赖 ticks 与时刻）
      if (!tokInfo.has(tok)) continue;   // 该票不在本宇宙缓存里（引擎与模拟器的票宇宙不同）
      const at = Date.parse(e.at);
      svc._walletProfileCache.clear();
      const r = await svc.evaluate({ tokenAddress: tok, faState: faStateOf(tok, at), asOfMs: at });
      n++;
      if (r.status !== 'assessed') { diffs.push({ tok: tok.slice(0, 10), why: 'sim ' + r.status, eng: e.score }); continue; }
      const d = Math.abs(r.score - e.score);
      if (d <= 1e-6) same++; else if (d <= 0.02) close++;
      else if (diffs.length < 10) diffs.push({ tok: tok.slice(0, 10), at: e.at, sim: r.score, eng: e.score, simHit: !!r.hit, engHit: e.hit });
      const sp = !(r.score <= 2 || (!r.ratioInfinite && r.ratio != null && r.ratio <= 0.3)), ep = !e.hit;
      if (ep) engPass++; if (sp) simPassAtEng++; if (sp === ep) agreePass++;
    }
    console.log(`\n══ 与引擎逐票对拍（${n} 票；标签=${dbLabels ? '库内' : '模拟'}；宇宙=${UNIVERSE}）══`);
    console.log(`   分数逐位相同 ${same} / 差 ≤0.02 ${close} / 差更大 ${n - same - close}${diffs.length ? ' | 样例 ' + JSON.stringify(diffs) : ''}`);
    console.log(`   线 2 结论：引擎放行 ${engPass} / 模拟（同一时刻）放行 ${simPassAtEng} / 逐票结论一致 ${agreePass}/${n}`);
    process.exit(0);
  }

  if (STEP === 'ttl') {
    // 引擎复现（w1003 窗口通道）：按引擎臂「全部被评估买信号」的时序逐个评估，且不清钱包画像缓存——
    //   TpaGateService 自带画像缓存 TTL（walletProfileCacheTtlMs 缺省 10min，按虚拟时钟）：同一钱包 10min 内复用旧画像
    //   （缺最近 ≤10min 的 ticks）。模拟器此前每票清缓存=「新鲜画像」，与引擎不同。
    //   输入：--engine=<file>=tmp-t266-eng-scores.cjs 的 *-all.jsonl；--labels=<file> 库内标签（与引擎 preloadTokenProfiles 同源）
    if (!ENG_F) throw new Error('--step=ttl 须给 --engine=<…-all.jsonl>');
    const sigs = fs.readFileSync(ENG_F, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const stack = loadStack(0.1, 0.02, 60000, null, null);
    const { labels } = buildLabels({ maxBlocks: 2, thr: -30 });
    const svc = makeService(stack, labels);
    const fresh = makeService(stack, labels);   // 对照：每信号清缓存（新鲜画像）
    const out = [];
    let n = 0, same = 0, close = 0; const diffs = [];
    const dSum = { ttl: 0, fresh: 0 };
    for (const g of sigs) {
      if (!tokInfo.has(g.tok)) continue;
      const at = Date.parse(g.at);
      const fa = faStateOf(g.tok, at);
      const rT = await svc.evaluate({ tokenAddress: g.tok, faState: fa, asOfMs: at });            // TTL 缓存（=引擎）
      fresh._walletProfileCache.clear();
      const rF = await fresh.evaluate({ tokenAddress: g.tok, faState: fa, asOfMs: at });           // 新鲜
      n++;
      const sT = rT.status === 'assessed' ? rT.score : null, sF = rF.status === 'assessed' ? rF.score : null;
      dSum.ttl += sT - g.score; dSum.fresh += sF - g.score;
      if (sT != null && Math.abs(sT - g.score) <= 1e-6) same++; else if (sT != null && Math.abs(sT - g.score) <= 0.02) close++;
      else if (diffs.length < 8) diffs.push({ tok: g.tok.slice(0, 10), at: g.at, eng: g.score, ttl: sT, fresh: sF, holders: g.holders });
      out.push({ tok: g.tok, at: g.at, eng: g.score, engHit: g.hit, ttl: sT, ttlHit: rT.status === 'assessed' ? !!rT.hit : null, fresh: sF, executed: g.executed });
    }
    console.log(`\n══ 引擎复现（w1003 TPA 臂；${n} 个被评估买信号；库内标签；宇宙=${UNIVERSE}）══`);
    console.log(`   TTL 缓存画像（=引擎口径）vs 引擎分数：逐位相同 ${same} / 差 ≤0.02 ${close} / 差更大 ${n - same - close} | 平均差（复现−引擎）${(dSum.ttl / n).toFixed(3)}`);
    console.log(`   新鲜画像 vs 引擎分数：平均差 ${(dSum.fresh / n).toFixed(3)}${diffs.length ? ' | 样例 ' + JSON.stringify(diffs) : ''}`);
    const qd = (arr, f) => { const a = arr.filter((v) => v != null).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * f))].toFixed(2) : '-'; };
    console.log(`   分数分位 p10/p50/p90：引擎 ${[0.1, 0.5, 0.9].map((f) => qd(out.map((o) => o.eng), f)).join(' / ')} | TTL 复现 ${[0.1, 0.5, 0.9].map((f) => qd(out.map((o) => o.ttl), f)).join(' / ')} | 新鲜 ${[0.1, 0.5, 0.9].map((f) => qd(out.map((o) => o.fresh), f)).join(' / ')}`);
    if (DUMP) fs.writeFileSync(DUMP, out.map((o) => JSON.stringify(o)).join('\n') + '\n');
    process.exit(0);
  }

  if (STEP === 'debug') {
    // 单票调试（模拟器保真度）：--tok=<addr> [--arm=w1003]——打印该票基线首买时刻的 TPA 评估与逐持仓钱包画像
    const tokArg = ((argv.find((a) => a.startsWith('--tok=')) || '').split('=')[1] || '').toLowerCase();
    const armArg = (argv.find((a) => a.startsWith('--arm=')) || '--arm=w1003').split('=')[1];
    const ent = tradedList.find(([t, x]) => t === tokArg && x.arms.has(armArg));
    if (!ent) { console.log('未找到该票（本宇宙无 ticks 或不在成交票里）'); process.exit(2); }
    const [tok, x] = ent;
    const stack = loadStack(0.1, 0.02, 60000, null, null);
    const { labels } = buildLabels({ maxBlocks: 2, thr: -30 });
    const svc = makeService(stack, labels);
    svc._walletProfileCache.clear();
    const r = await svc.evaluate({ tokenAddress: tok, faState: x.fa, asOfMs: x.at });
    console.log(JSON.stringify({ tok, at: new Date(x.at).toISOString(), status: r.status, score: r.score, ratio: r.ratio, holders: r.holdersAnalyzed, walletHoldingPct: svc._buildHoldingFactors(x.fa).TPAPre_walletHoldingPct, creator: x.fa.creatorAddress, supply: x.fa.totalSupply, buyT: x.fa.totalBuyTokens, sellT: x.fa.totalSellTokens, label: labels.get(tok) }, null, 1));
    for (const h of svc._collectTopHolders(x.fa)) {
      const c = svc._walletProfileCache.get(h.address);
      const p = c && c.profile;
      if (!p) { console.log(h.address, '无画像'); continue; }
      const sc = stack.scorer.scoreProfile(p);
      console.log(h.address, 'net', h.net.toFixed(0), '| totalBnb', p.totalBnb, 'avgBnb', p.avgBnb, 'tokenCount', p.tokenCount, 'ticks', p.tickCount, '| badSell', p.badSellCount, '/', p.crashLargeSellCount, 'badBuy', p.badBuyCount, '/', p.earlyLargeBuyCount, '| score', sc.score, 'beforeCap', sc.breakdown.totalBeforeCap, JSON.stringify({ mal: sc.breakdown.maliciousCap.applied, malWhy: sc.breakdown.maliciousCap.reason, lowVol: sc.breakdown.lowVolumeCap.applied }));
    }
    process.exit(0);
  }

  if (STEP === 'anchors') {
    // 锚点扫描（T266 落码口径）：钱包分的成交额 / 单笔均额锚点是母版 SOL 量 ×0.4 直搬（volCeil 80 BNB=母版 200 SOL、
    // avgCeil 4 BNB=母版 10 SOL）——BSC 票的持仓钱包够不着：干净钱包的基础分本身就在线 2 之下，案底封顶无从体现。
    // 这里把两个上界锚点缩到 BSC 量级后重扫门线（封顶链 / 低交易额中性化的绝对分值不动）。
    //   每票只走一次真实 evaluate（取 as-of 持仓钱包画像），各锚点组合用生产 scoreTokenFromHolders 离线重算票级分；
    //   缺省锚点下离线分与 evaluate 的 score 逐票对拍。只扫分数臂（庄散比臂在 T266 口径下基本不命中）。
    const stack = loadStack(0.1, 0.02, 60000, null, null);
    const { labels } = buildLabels({ maxBlocks: 2, thr: -30 });
    const svc = makeService(stack, labels);
    const THRS = [1.5, 2, 2.5, 3, 3.5];
    const GRID = [];
    for (const volCeil of [2, 4, 8, 20, 80]) for (const avgCeil of [0.4, 1, 4]) GRID.push({ volCeil, avgCeil });
    const sgnA = (v) => (v >= 0 ? '+' : '') + v.toFixed(3);
    const qA = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : NaN; };
    for (const arm of ['集合窗', 'w1003']) {
      const list = tradedList.filter(([, x]) => x.arms.has(arm));
      if (!list.length) { console.log(`\n【${arm}】本宇宙下无成交票可评估`); continue; }
      const all = list.map(([, x]) => x.arms.get(arm));
      const dec = all.filter((v) => Math.abs(v) > 1e-9);
      const baseLossRate = all.filter((v) => v < -1e-9).length / dec.length * 100;
      const avgW = sumP(all.filter((v) => v > 1e-9)) / all.filter((v) => v > 1e-9).length;
      const avgL = -sumP(all.filter((v) => v < -1e-9)) / all.filter((v) => v < -1e-9).length;
      const toks = []; let parityBad = 0, notAssessed = 0;
      for (const [tok, x] of list) {
        svc._walletProfileCache.clear();
        const r = await svc.evaluate({ tokenAddress: tok, faState: x.fa, asOfMs: x.at });
        if (r.status !== 'assessed') { notAssessed++; continue; }
        const hs = svc._collectTopHolders(x.fa);
        const floatTotal = hs.reduce((s2, h) => s2 + h.net, 0);
        const hf = { walletHoldingPct: svc._buildHoldingFactors(x.fa).TPAPre_walletHoldingPct };
        const profs = [];
        for (const h of hs) {
          const c = svc._walletProfileCache.get(h.address);
          if (!c || !c.profile) continue;
          const pf = { ...c.profile, address: h.address, netTokens: h.net };
          pf.floatPct = floatTotal > 0 ? Number(((pf.netTokens / floatTotal) * 100).toFixed(2)) : 0;
          pf.isCreator = !!(x.fa.creatorAddress && h.address === x.fa.creatorAddress);
          profs.push(pf);
        }
        const def = stack.scorer.scoreTokenFromHolders(profs.map((pf) => ({ ...pf })), hf, svc._walletScore, null).totalScore;
        if (!(Math.abs(def - r.score) <= 1e-6)) parityBad++;
        toks.push({ pnl: traded.get(tok).arms.get(arm), profs, hf, whp: hf.walletHoldingPct });
      }
      // 低流通降权（scorer lowFloat：代币流入钱包占比 < 12% → 票级分压到 2.0）在买入时刻的覆盖面
      const whps = toks.map((t) => t.whp).filter((v) => v != null && Number.isFinite(v));
      const lowFloat = toks.filter((t) => t.whp != null && t.whp < 12);
      const lfL = lowFloat.filter((t) => t.pnl < -1e-9).length, lfW = lowFloat.filter((t) => t.pnl > 1e-9).length;
      const hfToks = toks.filter((t) => t.whp != null && t.whp >= 12);
      const hfL = hfToks.filter((t) => t.pnl < -1e-9).length, hfW = hfToks.filter((t) => t.pnl > 1e-9).length;
      console.log(`\n══ 锚点扫描【${arm}】（宇宙=${UNIVERSE}；T266 落码口径；成交票 ${list.length}，基线亏损率 ${baseLossRate.toFixed(1)}%、ROI ${((sumP(all) / (all.length * 0.2)) * 100).toFixed(2)}%、净额 ${sgnA(sumP(all))}；盈亏平衡亏损率 ${(avgW / (avgW + avgL) * 100).toFixed(1)}%）`);
      console.log(`   离线重算对拍（缺省锚点 volCeil 80 / avgCeil 4）：票级分与 evaluate 一致 ${toks.length - parityBad}/${toks.length}${parityBad ? ' ⚠不一致 ' + parityBad : ''}；未评估 ${notAssessed}`);
      console.log(`   买入时刻「代币流入钱包占比」walletHoldingPct 分位 p10/p25/p50/p75/p90: ${[0.1, 0.25, 0.5, 0.75, 0.9].map((p2) => qA(whps, p2).toFixed(1)).join(' / ')}%（缺值 ${toks.length - whps.length}）| <12%（scorer 低流通降权：票级分压到 ≤2.0）${lowFloat.length} 票 亏/赢 ${lfL}/${lfW} 净额 ${sgnA(sumP(lowFloat.map((t) => t.pnl)))} | ≥12% ${hfToks.length} 票 亏/赢 ${hfL}/${hfW} 亏损率 ${hfL + hfW ? (hfL / (hfL + hfW) * 100).toFixed(1) : '-'}% 净额 ${sgnA(sumP(hfToks.map((t) => t.pnl)))}`);
      console.log('   锚点 volCeil/avgCeil  票级分 p10/p25/p50/p75/p90   线     放行   拦截 亏/赢  拦截亏损率[↑=高于基线]   省面    误伤    净=省面−误伤  | 放行ROI   放行净额');
      for (const g of GRID) {
        const params = { volCeil: g.volCeil, avgCeil: g.avgCeil };
        const scores = toks.map((t) => stack.scorer.scoreTokenFromHolders(t.profs.map((pf) => ({ ...pf })), t.hf, svc._walletScore, params).totalScore);
        const qs = [0.1, 0.25, 0.5, 0.75, 0.9].map((p2) => qA(scores, p2).toFixed(2)).join('/');
        let head = `   ${String(g.volCeil).padStart(3)}/${String(g.avgCeil).padEnd(4)}          ${qs.padEnd(30)}`;
        for (const thr of THRS) {
          const blocked = toks.filter((t, i) => scores[i] <= thr).map((t) => t.pnl);
          const pass = toks.filter((t, i) => scores[i] > thr).map((t) => t.pnl);
          const bl = blocked.filter((v) => v < -1e-9), bw = blocked.filter((v) => v > 1e-9);
          const lr = bl.length + bw.length > 0 ? bl.length / (bl.length + bw.length) * 100 : NaN;
          console.log(`${head}  ${String(thr).padEnd(4)}  ${String(pass.length).padStart(4)}   ${String(blocked.length).padStart(4)} ${String(bl.length).padStart(3)}/${String(bw.length).padStart(3)}   ${(Number.isNaN(lr) ? '   -' : lr.toFixed(1).padStart(5)) + '%' + (Number.isNaN(lr) ? ' ' : lr > baseLossRate ? '↑' : ' ')}        ${fmt2(-sumP(bl)).padStart(6)}  ${fmt2(sumP(bw)).padStart(6)}   ${sgnA(-sumP(blocked)).padStart(8)}   |  ${(pass.length ? (sumP(pass) / (pass.length * 0.2) * 100).toFixed(1) : '-').padStart(6)}%  ${sgnA(sumP(pass)).padStart(8)}`);
          head = `   ${' '.repeat(12)}${' '.repeat(30)}`;
        }
      }
    }
  }

  if (STEP === 'wallets' || STEP === 'all') {
    console.log('\n══ ③ 钱包侧（全窗口径·真实 buildProfileFromTicks + scoreProfile；4 窗口 + 集合票）');
    console.log('   规则                            有卖出案底  有买入案底  进惩罚区  其中仅1次事件 | 四大团伙 116：有卖出案底/进惩罚区 | 全部团伙 178：有卖出案底/进惩罚区');
    for (const [name, b, sl, t, lab, cats, rm] of RULES) {
      const stack = loadStack(b, sl, t, cats, rm);
      const { labels } = buildLabels(labOf(lab));
      const svc = makeService(stack, labels);
      let bs = 0, bb = 0, pen = 0, single = 0, bigS = 0, bigP = 0, allS = 0, allP = 0;
      for (const [w, rows] of walletIndex) {
        const built = stack.builder.buildProfileFromTicks(rows, labels, { largeTradeBnb: 1.0, asOfMs: null });
        const hasS = built.badSellCount > 0, hasB = built.badBuyCount > 0;
        if (hasS) bs++; if (hasB) bb++;
        const isBig = crewBig.has(w), isCrew = crewAll.has(w);
        if (hasS) { if (isBig) bigS++; if (isCrew) allS++; }
        if (!hasS && !hasB) continue;
        const prof = svc._packProfile(built, { source: 'realtime' }); prof.address = w;
        const mc = stack.scorer.scoreProfile(prof).breakdown.maliciousCap;
        if (mc.capValue != null && !mc.incidentalExempt) { pen++; if (built.badSellCount + built.badBuyCount === 1) single++; if (isBig) bigP++; if (isCrew) allP++; }
      }
      console.log(`   ${name.padEnd(28)} ${String(bs).padStart(8)}   ${String(bb).padStart(8)}   ${String(pen).padStart(7)}    ${String(single).padStart(8)}    |          ${String(bigS).padStart(3)} / ${String(bigP).padStart(3)}           |          ${String(allS).padStart(3)} / ${String(allP).padStart(3)}`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
