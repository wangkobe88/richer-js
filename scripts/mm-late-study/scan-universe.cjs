#!/usr/bin/env node
// 做市币-后段形成（market_maker_late）候选形态·全窗静态扫描（只读、零 DB、零网络）
//   node scripts/mm-late-study/scan-universe.cjs <tick 缓存窗目录> <输出 jsonl.gz>
//
// 输入：182 回测 tick 缓存窗目录（win-…：flap/fourmeme *.jsonl.gz + *.delta.jsonl + token-meta-*.json）
// 输出：每个「粗形态帧」（按块评估：块末 as-of）一行——后段做市候选判据的候选超集，供离线选线/看结局：
//   粗形态 = age≥3 ∧ 近10s笔速≥1.5 ∧ 近10s成交≥2.5B ∧ blockGapLe1Pct16≥80
//            ∧ (近16闭合买入块双钱包占比≥60 ∨ 累计双钱包占比≥60) ∧ (20/30/60s 有交易块数≥8) ∧ minMaxBlockSpan≥8
//   另附各窗口口径的候选值（b2w8/16、blkW20/30/60、launch 两键、价格/动量键、结局 ret30..ret600/max600/min600）
// 口径对齐 FA/BacktestEngine：链上真序 (block_number, log_index)、尘 tick 门 0.001、块末评估、
// 活动环窗 [now-10s, now]（下界闭）、blockGapLe1Pct16=相邻 tick 块差≤1 占比（最近16个 gap，长度≥2 才出值）、
// bundle2Win=最近 K 个已闭合买入块（排除当前最大买入块；bnb≥earlyUniformDustBnb 0.01 的买单入块表）双钱包 BNB 占比、
// minMaxBlockSpan=有交易块末价链（保留≤40 块）最低价块↔最高价块跨度、launch 簇=出生 90s 窗首买簇（尘线 0.015）。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');

const dir = process.argv[2];
const outPath = process.argv[3];
if (!dir || !outPath) { console.error('用法: node scan-universe.cjs <缓存窗目录> <输出.jsonl.gz>'); process.exit(2); }

const DUST = 0.001;              // 回测尘 tick 门缺省
const BUY_BLOCK_DUST = 0.01;     // 买入块表尘线（earlyUniformDustBnb 缺省）
const HOLDER_DUST = 0.015;       // launch 簇 sized 尘线（holderDustBnb 缺省）
const LAUNCH_WIN_MS = 90000;
const TRADED_KEEP = 40, TRADED_PRUNE = 60;
const REL_KEEP_MS = 650000;      // _relPriceTrend 保留窗（2×300s 余量）
const FOURMEME_P0 = 4496173469e-18;
const FLAP_P0 = 6.14 / (107036752 + 1e9);

function num(v) { if (typeof v === 'number') return Number.isFinite(v) ? v : null; if (typeof v === 'string' && v !== '' && Number.isFinite(Number(v))) return Number(v); return null; }
const chainKey = (a, b) => (a.bn - b.bn) || (a.li - b.li);

function findMetaFile() {
  const f = fs.readdirSync(dir).find((x) => /^token-meta-.*\.json$/.test(x));
  if (!f) throw new Error('缺 token-meta sidecar: ' + dir);
  return path.join(dir, f);
}

async function loadAllTicks(startMs, endMs) {
  const byToken = new Map();
  let rawRows = 0, kept = 0;
  const readOne = async (file, gz) => {
    if (!fs.existsSync(file)) return;
    const src = fs.createReadStream(file);
    const stream = gz ? src.pipe(zlib.createGunzip()) : src;
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      rawRows++;
      const t = JSON.parse(line);
      const ms = Date.parse(t.block_time);
      if (!(ms >= startMs && ms <= endMs)) continue;
      const a = String(t.token_address).toLowerCase();
      let arr = byToken.get(a);
      if (!arr) { arr = []; byToken.set(a, arr); }
      const bn = num(t.block_number), li = num(t.log_index);
      arr.push({
        ms,
        p: num(t.price_bnb) || 0,
        bnb: num(t.bnb_amount) || 0,
        tok: num(t.token_amount) || 0,
        buy: t.trade_type === 'BUY' || t.trade_type === 'buy',
        bn: bn === null ? null : bn,
        li: li === null ? null : li,
        w: String(t.sender_address || t.trader_address || '').toLowerCase() || null,
        out: t.price_outlier === true,
      });
      kept++;
    }
  };
  for (const plat of ['fourmeme', 'flap']) {
    await readOne(path.join(dir, `${plat}.jsonl.gz`), true);
    await readOne(path.join(dir, `${plat}.delta.jsonl`), false);
  }
  return { byToken, rawRows, kept };
}

/** 与 FA _chgOfWindow 同口径（_relPriceTrend 链序可靠价） */
function chgOfWindow(arr, winSec) {
  if (!arr || !arr.length) return null;
  const last = arr[arr.length - 1];
  if (!(last.price > 0)) return null;
  const cutoff = last.ts - winSec * 1000;
  let prev = null;
  for (const p of arr) if (p.ts <= cutoff) prev = p.price;
  if (prev === null) prev = arr[0].price;
  if (!(prev > 0)) return null;
  return parseFloat(((last.price / prev - 1) * 100).toFixed(2));
}

/** 与 FA _dualWindowFloorStats 近似同口径：窗口 [now-180s, now] 可靠价均值；不足点用首点 */
function mean180Of(arr, now) {
  if (!arr || !arr.length) return null;
  let sum = 0, n = 0, lastP = null;
  for (let i = arr.length - 1; i >= 0; i--) {
    const pt = arr[i];
    if (pt.ts > now) continue;
    if (!(pt.price > 0)) continue;
    if (pt.ts > now - 180000) { sum += pt.price; n++; }
    else { lastP = pt.price; break; }
  }
  if (!n && lastP == null) return null;
  if (n === 0) return lastP;
  return sum / n;
}

/** 结局（对齐 scripts/mm-gate-audit/audit.cjs outcomes：链上序、可靠价 p>0 && !out） */
function computeOutcome(arr, cutIdx) {
  if (cutIdx < 0 || cutIdx >= arr.length) return null;
  const cut = arr[cutIdx];
  const cutKey = [cut.bn, cut.li];
  // entry = 截止 tick 往回最近的非尘可靠 tick
  let entry = null;
  for (let i = cutIdx; i >= 0; i--) {
    const x = arr[i];
    if ((x.bn > cutKey[0] || (x.bn === cutKey[0] && x.li > cutKey[1]))) continue;
    if (x.p > 0 && !x.out && x.bnb >= DUST) { entry = x.p; break; }
  }
  if (entry === null) return { entry: null, stale: true };
  const after = [];
  for (let i = cutIdx + 1; i < arr.length; i++) {
    const x = arr[i];
    if (chainKey(x, cut) <= 0) continue;
    if (x.p > 0 && !x.out) after.push(x);
  }
  if (!after.length) return { entry, stale: true };
  const tMs = cut.ms;
  const o = { entry, stale: false };
  for (const T of [30, 60, 120, 300, 600]) {
    let last = null;
    for (const x of after) {
      if (x.ms <= tMs + T * 1000) last = x;
      else break;
    }
    o['ret' + T] = last ? +((last.p / entry - 1) * 100).toFixed(3) : 0;
  }
  let mx = entry, mn = entry;
  for (const x of after) {
    if (x.ms > tMs + 600 * 1000) break;
    if (x.p > mx) mx = x.p;
    if (x.p < mn) mn = x.p;
  }
  o.max600 = +((mx / entry - 1) * 100).toFixed(3);
  o.min600 = +((mn / entry - 1) * 100).toFixed(3);
  return o;
}

async function main() {
  const t0 = Date.now();
  const metaJson = JSON.parse(fs.readFileSync(findMetaFile(), 'utf8'));
  const metaMap = new Map();
  for (const [addr, m] of metaJson.entries || []) metaMap.set(String(addr).toLowerCase(), m);
  const startMs = metaJson.startMs, endMs = metaJson.endMs;
  if (!(startMs > 0) || !(endMs > startMs)) throw new Error('token-meta sidecar startMs/endMs 缺失');
  const { byToken, rawRows, kept } = await loadAllTicks(startMs, endMs);
  console.log(`[scan] 窗 ${metaJson.scopeKey}｜原始行 ${rawRows}｜窗内 ${kept}｜token ${byToken.size}｜meta ${metaMap.size}（${((Date.now() - t0) / 1000).toFixed(1)}s）`);

  const gz = zlib.createGzip({ level: 6 });
  const out = fs.createWriteStream(outPath);
  gz.pipe(out);
  const writeRow = (obj) => { gz.write(JSON.stringify(obj) + '\n'); };

  let tokensWithRows = 0, totalRows = 0, tokensSeen = 0;
  const funnel = { total: 0, hasTicks: 0, age3: 0, act: 0, gap: 0, b2: 0, blkW: 0, span: 0, coarse: 0 };

  for (const [addr, rawArr] of byToken) {
    const meta = metaMap.get(addr);
    if (!meta) continue;
    tokensSeen++;
    funnel.total++;
    // 尘 tick 门 + 链上真序
    const arr = rawArr.filter((t) => t.bnb >= DUST);
    if (!arr.length) continue;
    arr.sort(chainKey);
    const createdMs = meta.createdAtSec != null ? Number(meta.createdAtSec) * 1000 : null;
    const totalSupply = Number(meta.totalSupply) || 0;
    const platform = meta.platform || null;
    const launchConst = platform === 'flap' ? FLAP_P0 : platform === 'fourmeme' ? FOURMEME_P0 : null;
    funnel.hasTicks++;

    // ── 状态 ──
    let firstTickAt = null, firstBlockNumber = null;
    let firstBlockBuyTokens = 0;
    let launchFirstBuys = new Map();       // w -> {w, bn, bnb}
    let launchWalletBuys = new Map();      // w -> 累计买入（窗内）
    let launchBuyBnb = 0;
    let launchBlockTs = new Map();         // 出生窗块首行 ts（备用）
    const launchFirstBuysList = [];
    let launchFrozen = null;
    const blockGapRing = [];               // 最近 16 个相邻 tick 块差
    let lastTickBn = null;
    const evs = [];                        // 活动事件环 {ts,bn,w,buy,bnb}
    let evsHead = 0;
    const buyBlocks = new Map();           // bn -> {bn, bnb, wallets:Set}
    let buyMaxBlock = null;
    const closedBuyRing = [];              // 最近 16 个已闭合买入块 {bn,bnb,twoBnb}
    let totalBuyBlockBnb = 0, totalBuyBlockTwoBnb = 0;
    const tradedChain = [];                // {bn, ts, price}（保留≤40）
    let tradedBlkCount = 0;
    const relTrend = [];                   // {ts, price, blk}（可靠价链序）
    let relHead = 0;
    let minRelPrice = Infinity, firstBuyPrice = null;
    let maxRelPrice = 0;
    let max5sRisePct = 0;
    // 最近有交易块列表（用于窗口块计数） {bn,lastTs}
    const recentBlocks = [];

    const closeBuyBlock = (bn) => {
      const e = buyBlocks.get(bn);
      if (!e) return;
      const twoBnb = e.wallets.size >= 2 ? e.bnb : 0;
      totalBuyBlockBnb += e.bnb;
      totalBuyBlockTwoBnb += twoBnb;
      closedBuyRing.push({ bn, bnb: e.bnb, twoBnb });
      if (closedBuyRing.length > 64) closedBuyRing.shift();
    };

    const launchStats = () => {
      if (launchFrozen) return launchFrozen;
      // 同块首买簇（sized = 出生窗累计买入 ≥ holderDust）
      const sized = launchFirstBuysList.filter((e) => (launchWalletBuys.get(e.w) || 0) >= HOLDER_DUST);
      const byBlk = new Map();
      for (const e of sized) {
        let c = byBlk.get(e.bn);
        if (!c) { c = { bnb: 0, n: 0 }; byBlk.set(e.bn, c); }
        c.bnb += e.bnb; c.n++;
      }
      let best = null;
      for (const [blk, c] of byBlk) {
        if (!best || c.n > best.c.n || (c.n === best.c.n && (c.bnb > best.c.bnb || (c.bnb === best.c.bnb && blk < best.blk)))) best = { blk, c };
      }
      const size = best ? best.c.n : 0;
      const sharePct = best && launchBuyBnb > 0 ? parseFloat((best.c.bnb / launchBuyBnb * 100).toFixed(2)) : 0;
      return { size, sharePct };
    };

    // ── 逐块处理 ──
    let i = 0;
    let framesWritten = 0;
    while (i < arr.length) {
      const bn = arr[i].bn;
      let j = i;
      while (j < arr.length && arr[j].bn === bn) j++;
      // 喂入本块所有 tick
      for (let k = i; k < j; k++) {
        const t = arr[k];
        const now = t.ms;
        if (firstTickAt === null) {
          firstTickAt = now;
          firstBlockNumber = bn;
          if (launchConst === null) {/* gang 无常量锚：floor 用首可靠价（近似） */}
        }
        // 出生窗冻结判定（FA 在窗推进时冻结；之后 launch 值固定）
        const inLaunchWin = (now - firstTickAt) <= LAUNCH_WIN_MS;
        if (!inLaunchWin && !launchFrozen) {
          launchFrozen = launchStats();
        }
        // 块间隔环（每个非尘 tick 都推）
        if (bn != null) {
          if (lastTickBn !== null) {
            const gap = Math.max(0, bn - lastTickBn);
            blockGapRing.push(gap);
            if (blockGapRing.length > 16) blockGapRing.shift();
          }
          lastTickBn = bn;
        }
        // 首块买入量（token）
        if (t.buy && firstBlockNumber !== null && bn === firstBlockNumber) firstBlockBuyTokens += t.tok;
        // 出生窗买入累计（近似 FA：窗开时买入计入）
        if (inLaunchWin && t.buy) {
          launchBuyBnb += t.bnb;
          if (!launchBlockTs.has(bn)) launchBlockTs.set(bn, now);
          if (t.w) {
            launchWalletBuys.set(t.w, (launchWalletBuys.get(t.w) || 0) + t.bnb);
            if (!launchFirstBuys.has(t.w)) {
              const e = { w: t.w, bn, bnb: t.bnb };
              launchFirstBuys.set(t.w, e);
              launchFirstBuysList.push(e);
            }
          }
        }
        // 活动事件环
        evs.push({ ts: now, bn, w: t.w, buy: t.buy, bnb: t.bnb });
        // 事件环裁剪（保留 360s + 余量；FA 保留 max(2×activityWinMs, activityWinLongMs)=360s）
        while (evsHead < evs.length && evs[evsHead].ts < now - 380000) evsHead++;
        if (evsHead > 2048) { evs.splice(0, evsHead); evsHead = 0; }
        // 最近有交易块
        if (bn != null) {
          const rb = recentBlocks[recentBlocks.length - 1];
          if (rb && rb.bn === bn) rb.lastTs = now;
          else recentBlocks.push({ bn, lastTs: now });
          while (recentBlocks.length > 200) recentBlocks.shift();
        }
        // 买入块表（FA 只认 walletAddr 非空 ∧ bnb≥earlyUniformDustBnb ∧ buy）
        if (t.buy && t.w && t.bnb >= BUY_BLOCK_DUST && bn != null) {
          if (buyMaxBlock === null || bn > buyMaxBlock) {
            if (buyMaxBlock !== null) closeBuyBlock(buyMaxBlock);
            buyMaxBlock = bn;
          }
          if (bn <= buyMaxBlock) {
            let e = buyBlocks.get(bn);
            if (!e) { e = { bn, bnb: 0, wallets: new Set() }; buyBlocks.set(bn, e); }
            e.bnb += t.bnb;
            e.wallets.add(t.w);
          }
        }
        // 可靠价链
        if (t.p > 0 && !t.out) {
          const lastRel = relTrend[relTrend.length - 1];
          // _relPriceTrend：链序每笔可靠 tick 入列（同块/同 ts 也保留）
          relTrend.push({ ts: now, price: t.p, blk: bn });
          if (minRelPrice > t.p) minRelPrice = t.p;
          if (t.p > maxRelPrice) maxRelPrice = t.p;
          // 裁剪 650s
          while (relHead < relTrend.length && relTrend[relHead].ts < now - REL_KEEP_MS) relHead++;
          if (relHead > 2048) { relTrend.splice(0, relHead); relHead = 0; }
          // max5sRisePct 近似（全史最大 5s 涨幅：当前价 / 5s 内最早可靠价）
          for (let q = relTrend.length - 1; q >= relHead; q--) {
            if (relTrend[q].ts >= now - 5000) {
              if (relTrend[q].price > 0) {
                const r = (t.p / relTrend[q].price - 1) * 100;
                if (r > max5sRisePct) max5sRisePct = r;
              }
            } else break;
          }
          // 有交易块链（同块末笔更新 / 新块 push，保留 40）
          const lastB = tradedChain.length ? tradedChain[tradedChain.length - 1] : null;
          if (lastB && lastB.bn === bn) { lastB.ts = now; lastB.price = t.p; }
          else {
            tradedChain.push({ bn, ts: now, price: t.p });
            tradedBlkCount++;
            if (tradedChain.length > TRADED_PRUNE) tradedChain.splice(0, tradedChain.length - TRADED_KEEP);
          }
          // 首买价（仅买入可靠价）
          if (t.buy && firstBuyPrice === null) firstBuyPrice = t.p;
        }
      }
      // ── 块末评估（as-of 本块末 tick）──
      const now = arr[j - 1].ms;
      const lastT = arr[j - 1];
      const age = createdMs !== null ? (now - createdMs) / 1000 : null;
      // 10s 活动窗
      let actTotal = 0, actTrades = 0;
      for (let e = evs.length - 1; e >= evsHead; e--) {
        if (evs[e].ts < now - 10000) break;
        actTotal += evs[e].bnb; actTrades++;
      }
      const actPs = actTrades / 10;
      // blockGap16
      let gap16 = null;
      if (blockGapRing.length >= 2) {
        let c = 0;
        for (const g of blockGapRing) if (g <= 1) c++;
        gap16 = parseFloat((100 * c / blockGapRing.length).toFixed(2));
      }
      // 窗口有交易块数（最近 20/30/60s）
      let blkW20 = 0, blkW30 = 0, blkW60 = 0;
      for (let q = recentBlocks.length - 1; q >= 0; q--) {
        const rb = recentBlocks[q];
        if (rb.lastTs >= now - 60000) blkW60++;
        if (rb.lastTs >= now - 30000) blkW30++;
        if (rb.lastTs >= now - 20000) blkW20++;
      }
      // 闭合买入块窗口对买占比
      const b2Share = (K) => {
        if (!closedBuyRing.length) return null;
        const ring = closedBuyRing.slice(Math.max(0, closedBuyRing.length - K));
        let tot = 0, two = 0;
        for (const x of ring) { tot += x.bnb; two += x.twoBnb; }
        return tot > 0 ? parseFloat((100 * two / tot).toFixed(2)) : null;
      };
      const b2w16 = b2Share(16), b2w8 = b2Share(8), b2w32 = b2Share(32);
      const b2cum = totalBuyBlockBnb > 0 ? parseFloat((100 * totalBuyBlockTwoBnb / totalBuyBlockBnb).toFixed(2)) : null;
      // 30s 活跃度（同环扫描）
      let actTot30 = 0, actTr30 = 0;
      for (let e = evs.length - 1; e >= evsHead; e--) {
        if (evs[e].ts < now - 30000) break;
        actTot30 += evs[e].bnb; actTr30++;
      }
      // 块级相邻块覆盖（最近 16 个有交易块跃迁中块差 ≤1 占比）
      let blkGap16 = null;
      if (recentBlocks.length >= 2) {
        const tail = recentBlocks.slice(-17);
        let c = 0;
        for (let r = 1; r < tail.length; r++) if (tail[r].bn - tail[r - 1].bn <= 1) c++;
        blkGap16 = parseFloat((100 * c / (tail.length - 1)).toFixed(2));
      }
      // 当前价相对近 180s 最低可靠价 %
      let curVsMin180 = null;
      if (lastT.p > 0) {
        let mn = Infinity;
        for (let q = relTrend.length - 1; q >= relHead; q--) {
          if (relTrend[q].ts < now - 180000) { if (relTrend[q].price > 0 && relTrend[q].price < mn) mn = relTrend[q].price; break; }
          if (relTrend[q].price > 0 && relTrend[q].price < mn) mn = relTrend[q].price;
        }
        if (mn > 0 && mn < Infinity) curVsMin180 = parseFloat(((lastT.p / mn - 1) * 100).toFixed(2));
      }
      // 有交易块链最近 5/10 块涨幅
      const blkChgOf = (N) => {
        if (tradedChain.length < N + 1) return null;
        const lastP = tradedChain[tradedChain.length - 1].price;
        const baseP = tradedChain[tradedChain.length - 1 - N].price;
        return baseP > 0 && lastP > 0 ? parseFloat(((lastP / baseP - 1) * 100).toFixed(2)) : null;
      };
      const blkChg5 = blkChgOf(5), blkChg10 = blkChgOf(10);
      // minMaxBlockSpan（有交易块链）
      let span = null;
      if (tradedChain.length >= 2) {
        let minIdx = 0, maxIdx = 0;
        for (let q = 1; q < tradedChain.length; q++) {
          if (tradedChain[q].price < tradedChain[minIdx].price) minIdx = q;
          if (tradedChain[q].price > tradedChain[maxIdx].price) maxIdx = q;
        }
        span = Math.abs(maxIdx - minIdx) + 1;
      }
      // 粗形态漏斗计数（每块末统计）
      const ageOk = age != null && age >= 3;
      const actOk = actPs >= 1.0 && actTotal >= 1.0;
      const gapOk = gap16 != null && gap16 >= 60;
      const b2Ok = (b2w16 != null && b2w16 >= 50) || (b2cum != null && b2cum >= 50);
      const blkWOk = blkW20 >= 6 || blkW30 >= 6 || blkW60 >= 6;
      const spanOk = span != null && span >= 8;
      if (ageOk) funnel.age3++;
      if (ageOk && actOk) funnel.act++;
      if (ageOk && actOk && gapOk) funnel.gap++;
      if (ageOk && actOk && gapOk && b2Ok) funnel.b2++;
      if (ageOk && actOk && gapOk && b2Ok && blkWOk) funnel.blkW++;
      if (ageOk && actOk && gapOk && b2Ok && blkWOk && spanOk) funnel.span++;
      const coarse = ageOk && actOk && gapOk && b2Ok && blkWOk && spanOk;
      if (coarse) {
        funnel.coarse++;
        if (framesWritten < 2000) {
          const ls = launchFrozen || launchStats();
          const fbSup = totalSupply > 0 && firstBlockNumber !== null
            ? parseFloat((firstBlockBuyTokens / totalSupply * 100).toFixed(4)) : null;
          const floor = launchConst !== null
            ? Math.min(launchConst, (minRelPrice < Infinity ? minRelPrice : launchConst), (firstBuyPrice || Infinity))
            : (minRelPrice < Infinity ? minRelPrice : null);
          const curPrice = lastT.p > 0 ? lastT.p : null;
          const curVs = curPrice && floor ? parseFloat(((curPrice / floor - 1) * 100).toFixed(2)) : null;
          const ddHigh = curPrice && maxRelPrice > 0 ? parseFloat(((curPrice / maxRelPrice - 1) * 100).toFixed(2)) : null;
          const relSlice = relTrend.slice(relHead);
          const m180 = mean180Of(relSlice, now);
          const pvMean180 = curPrice && m180 > 0 ? parseFloat(((curPrice / m180 - 1) * 100).toFixed(2)) : null;
          const cutIdx = j - 1;
          const oc = computeOutcome(arr, cutIdx);
          const row = {
            a: addr, w: metaJson.scopeKey, sym: meta.symbol || '', ts: now, bn, age: age != null ? +age.toFixed(2) : null,
            actTot: +actTotal.toFixed(4), actTr: actTrades, actPs: +actPs.toFixed(2),
            actTot30: +actTot30.toFixed(4), actTr30, actPs30: +(actTr30 / 30).toFixed(2),
            gap16, blkGap16, b2w16, b2w8, b2w32, b2cum, blkW20, blkW30, blkW60, blkTot: tradedBlkCount,
            span, fbSup, lSize: ls.size, lShare: ls.sharePct,
            price: curPrice, curVs, curVsMin180, chg5: chgOfWindow(relSlice, 5), chg10: chgOfWindow(relSlice, 10),
            chg30: chgOfWindow(relSlice, 30), chg60: chgOfWindow(relSlice, 60),
            blkChg5, blkChg10, pvMean180, ddHigh, max5s: parseFloat(max5sRisePct.toFixed(2)),
            ret30: oc.ret30, ret60: oc.ret60, ret120: oc.ret120, ret300: oc.ret300, ret600: oc.ret600,
            max600: oc.max600, min600: oc.min600, stale: oc.stale,
          };
          writeRow(row);
          totalRows++; framesWritten++;
        }
      }
      i = j;
    }
    if (framesWritten > 0) tokensWithRows++;
  }
  await new Promise((resolve) => { gz.end(); out.on('close', resolve); });
  console.log(`[scan] 完成 ${metaJson.scopeKey}｜有粗形态帧 token ${tokensWithRows}｜粗形态帧 ${funnel.coarse}（写出 ${totalRows}，每 token 上限 2000）｜漏斗 ${JSON.stringify(funnel)}｜总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s → ${outPath}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
