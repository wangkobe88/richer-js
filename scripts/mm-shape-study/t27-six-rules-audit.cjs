#!/usr/bin/env node
// t27：验证用户看 A2 最亏 20 票后提出的 6 条规律（本地零 DB）
//   1) 拒绝首块买太多 (0x4728... 安安羊)
//   2) 不要破发的 (0x2caf... FlapTVM)
//   3) 从高点暴跌下来的不要 (0x3144... HODL)
//   4) 额度太小没钱的盘面不要 (0x53f6... 靖锅神社)
//   5) 小交易零散进行、捆绑不够多不是做市币 (0xbb3b... 马大嫂)
//   6) 买卖力量均衡：持续买买买没有卖出的不太好
// 对象：A2G80 全局两窗 166 张做市首买票（w1 64c7d53a + w2 494a9dc0）+ 金狗集合 68（5bf7ed7f）
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const R = require('./replay-lib.cjs');
const FA = require('../../src/services/FourMemeFactorAggregator.js');

const OUT = path.join(L.DATA_DIR, 'out');
const MM = 'market_maker_rhythm_pit';
const DUST_BNB = 0.001;
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const f1 = (x) => (x == null || Number.isNaN(x) ? '—' : x.toFixed(1));
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);

const FIVE_CASES = [
  ['1.安安羊(首块多)', '0x472820f73f9d18289477eba6a23c9615c6027777'],
  ['2.FlapTVM(破发)', '0x2cafed1f8acbfa613cb44bd08e8b9f8db4cc7777'],
  ['3.HODL(高点跌)', '0x31442d89063fe9f6fc12db9b3f5c109b2ce37777'],
  ['4.靖锅神社(没钱)', '0x53f6644fab7296037fa847b8753b76d5af8d7777'],
  ['5.马大嫂(零散)', '0xbb3bd9f26b518249a492752f510805692f4b7777'],
];

function replayToFirstAt(addr, meta, rows, targetMs) {
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 100000 }, maintainClassifierTracks: false }, null);
  const bornMs = Number.isFinite(meta?.createdAtMs) ? meta.createdAtMs : Date.parse(rows[0].block_time);
  fa.registerToken(addr, {
    createdAtMs: bornMs, totalSupply: meta?.totalSupply || 0, symbol: meta?.symbol || '',
    creatorAddress: meta?.creatorAddress || null, platform: meta?.platform || rows[0].platform || null,
    graduationThresholdBnb: meta?.graduationThresholdBnb ?? null, createTxHash: meta?.createTxHash || null,
    launchPriceBnb: meta?.launchPriceBnb ?? null,
  });
  // 目标时间向上取整秒末（因 blockClock 可能是 ss.85，而 rows.block_time 是整秒 ss.00）
  const targetSec = Math.floor(targetMs / 1000) * 1000;
  let lastTs = bornMs;
  const preTicks = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const ts = Date.parse(row.block_time);
    if (!Number.isFinite(ts)) continue;
    if (ts > targetSec) break;
    const bnb = Number(row.bnb_amount || 0);
    if (!(bnb < DUST_BNB)) {
      fa.processTick(R.rowToTick(row), { emitFactors: false });
      preTicks.push(row);
    }
    lastTs = ts;
  }
  const f = fa.buildFactorMap(addr, targetMs);
  const g = (k) => (f ? (typeof f.get === 'function' ? f.get(k) : f[k]) : null);

  // ── 买点前原始 tick 衍生特征（全部严格 as-of <= 触发秒）──
  const launchP = g('launchPriceBnb') || (meta?.launchPriceBnb ?? null);
  let minP = Infinity, maxP = -Infinity, firstP = null;
  let buyCnt = 0, sellCnt = 0, buyBnb = 0, sellBnb = 0;
  let bigBuy01 = 0, bigBuy02 = 0, bigBuy03 = 0, smallBuy005 = 0;
  const buySizes = [];
  const byBlk = new Map(); // blk -> { buyWallets:Set, buyCnt, buyBnb, sellCnt, sellBnb, amounts:[] }
  let firstBlk = null;
  for (const r of preTicks) {
    const p = Number(r.price_bnb);
    const bnb = Number(r.bnb_amount || 0);
    const blk = Number(r.block_number);
    if (firstBlk == null) firstBlk = blk;
    if (!r.price_outlier && p > 0) {
      if (firstP == null) firstP = p;
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
    }
    const isBuy = r.trade_type === 'buy';
    const w = (r.sender_address || r.trader_address || '').toLowerCase();
    if (!byBlk.has(blk)) byBlk.set(blk, { buyWallets: new Set(), buyCnt: 0, buyBnb: 0, sellCnt: 0, sellBnb: 0, amounts: [] });
    const b = byBlk.get(blk);
    if (isBuy) {
      buyCnt++; buyBnb += bnb; buySizes.push(bnb);
      if (bnb >= 0.1) bigBuy01++;
      if (bnb >= 0.2) bigBuy02++;
      if (bnb >= 0.3) bigBuy03++;
      if (bnb < 0.05) smallBuy005++;
      b.buyWallets.add(w); b.buyCnt++; b.buyBnb += bnb; b.amounts.push(bnb);
    } else {
      sellCnt++; sellBnb += bnb;
      b.sellCnt++; b.sellBnb += bnb;
    }
  }
  const curP = preTicks.filter((r) => !r.price_outlier && Number(r.price_bnb) > 0).slice(-1)[0];
  const curPrice = curP ? Number(curP.price_bnb) : null;
  // 地板发行价（与 FA currentVsLaunchPct 同口径）
  const pFloor = curPrice != null && g('currentVsLaunchPct') != null
    ? curPrice / (1 + g('currentVsLaunchPct') / 100) : (launchP || firstP);
  const minVsLaunchPct = pFloor && Number.isFinite(minP) ? (minP / pFloor - 1) * 100 : null;
  const minVsFirstPct = firstP && Number.isFinite(minP) ? (minP / firstP - 1) * 100 : null;
  const athVsLaunchPct = g('athVsLaunchPct');
  const ddFromAthPct = curPrice && Number.isFinite(maxP) && maxP > 0 ? (curPrice / maxP - 1) * 100 : null;

  // 块级统计
  let buyBlks = 0, blksGe2W = 0, blksGe3W = 0, eqPairBlks = 0;
  for (const [, b] of byBlk) {
    if (b.buyCnt === 0) continue;
    buyBlks++;
    if (b.buyWallets.size >= 2) blksGe2W++;
    if (b.buyWallets.size >= 3) blksGe3W++;
    if (b.buyWallets.size >= 2) {
      // 检查是否含近似等额钱包对（差 <= 5%）
      const amts = [...b.amounts].sort((x, y) => x - y);
      let hasEq = false;
      for (let j = 1; j < amts.length; j++) {
        if (amts[j] >= 0.02 && (amts[j] - amts[j - 1]) / amts[j] <= 0.05) { hasEq = true; break; }
      }
      if (hasEq) eqPairBlks++;
    }
  }
  const firstBlkRec = byBlk.get(firstBlk) || { buyBnb: 0, buyWallets: new Set(), buyCnt: 0 };
  buySizes.sort((a, b) => a - b);
  const medBuyBnb = buySizes.length ? buySizes[Math.floor(buySizes.length / 2)] : 0;
  const avgBuyBnb = buyCnt ? buyBnb / buyCnt : 0;
  const totalBnb = buyBnb + sellBnb;
  const sellToBuyBnbPct = buyBnb > 0 ? (sellBnb / buyBnb) * 100 : 0;
  const sellCntPct = (buyCnt + sellCnt) > 0 ? (sellCnt / (buyCnt + sellCnt)) * 100 : 0;
  const actSellSharePct = g('actTotalBnb') > 0 ? (g('actSellBnb') / g('actTotalBnb')) * 100 : 0;

  return {
    // FA 现成键
    age: g('tokenAgeSec'),
    cv: g('currentVsLaunchPct'),
    athVsLaunch: athVsLaunchPct,
    mcapFromPeak: g('mcapFromPeakPct'),
    max10sDrop: g('max10sDropPct'),
    fallLegDepth: g('fallLegDepthPct'),
    firstBlkShare: g('firstBlockBuyShare'),
    firstBlkBnb: firstBlkRec.buyBnb,
    firstBlkWallets: firstBlkRec.buyWallets.size,
    actTotal: g('actTotalBnb'),
    actBuy: g('actBuyBnb'),
    actSell: g('actSellBnb'),
    act30: g('actTotalBnb30s'),
    lifeBuyBnb: g('lifetimeBuyVolumeBnb') ?? buyBnb,
    lifeVolBnb: g('lifetimeTradeVolumeBnb') ?? totalBnb,
    density3: g('bundleBlockDensityPct'),
    bundle2Share: g('bundle2WalletBnbSharePct'),
    lbc: g('launchBundleClusterSharePct'),
    blkCnt: g('tradedBlkCount'),
    span: g('minMaxBlockSpan'),
    gap16: g('blockGapLe1Pct16'),
    netLong: g('tradesNetBuyRatioLongWin'),
    netShort: g('tradesNetBuyRatioShortWin'),
    buyCntRatio: g('buyCountRatioPct'),
    tinyShare60: g('tinyBuySharePct60s'),
    top1Sup: g('top1HolderSupplyPct'),
    top2Circ: g('top2HolderCircPct'),
    // 原始 tick 衍生
    minVsLaunchPct,
    minVsFirstPct,
    ddFromAthPct,
    buyCnt, sellCnt, buyBnb, sellBnb,
    sellToBuyBnbPct, sellCntPct, actSellSharePct,
    avgBuyBnb, medBuyBnb,
    bigBuy01, bigBuy02, bigBuy03,
    smallBuyPct: buyCnt ? (smallBuy005 / buyCnt) * 100 : 0,
    buyBlks, blksGe2W, blksGe3W, eqPairBlks,
    blksGe2Pct: buyBlks ? (blksGe2W / buyBlks) * 100 : 0,
  };
}

async function main() {
  await R.initRosters();
  const readTok = (f) => fs.readFileSync(path.join(OUT, f), 'utf8').split('\n').filter((l) => l.startsWith('TOKENS_RESULT=')).map((l) => JSON.parse(l.slice(14)));
  const toks = new Map([...readTok('t313-tokens-a2g80.txt'), ...readTok('t313-tokens-stage2.txt')].map((r) => [r.exp.slice(0, 8), r.tokens]));
  const SN = new Map(JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json'))).map((f) => [f.addr, f]));
  const neo = L.loadNewEra();
  const mmPnl = (t) => t.rounds.filter((r) => r.type === MM).reduce((s, r) => s + r.pnl, 0);
  const mmCost = (t) => t.rounds.filter((r) => r.type === MM).reduce((s, r) => s + (r.cost || 0.2), 0);

  // 加载 A2G80 w1(64c7d53a) + w2(494a9dc0) + coll(5bf7ed7f) 的做市首买票并重放到 firstAt
  const loadSet = (exp8, tag) => {
    const out = [];
    for (const t of toks.get(exp8).filter((x) => x.firstType === MM)) {
      const rows = neo.ticksByToken.get(t.a);
      if (!rows || !rows.length) continue;
      const c = neo.createByAddr.get(t.a);
      const meta = c ? R.metaFromCreate(c.platform, c.payload || {}, c.block_time) : null;
      const feat = replayToFirstAt(t.a, meta, rows, Date.parse(t.firstAt));
      out.push({ tag, a: t.a, sym: t.sym, pnl: mmPnl(t), cost: mmCost(t), isGold: (SN.get(t.a) || {}).mx >= 500, mx: (SN.get(t.a) || {}).mx ?? -1, feat });
    }
    return out;
  };
  const w1 = loadSet('64c7d53a', 'w1');
  const w2 = loadSet('494a9dc0', 'w2');
  const all = [...w1, ...w2];
  const coll = loadSet('5bf7ed7f', 'coll');
  console.log(`已重放 A2G80 做市首买票：w1=${w1.length} + w2=${w2.length} = ${all.length}（做市回合合计 ${f4(sum(all, (x) => x.pnl))} B，金狗 ${all.filter((x) => x.isGold).length}）｜coll=${coll.length}\n`);

  // ── 表 1：5 张点名票逐维解剖 ──
  console.log('================ 表 1：用户点名的 5 张票买点帧解剖 ================');
  for (const [label, addr] of FIVE_CASES) {
    const item = all.find((x) => x.a === addr);
    if (!item) { console.log(label, addr, '不在 A2G80 成交池'); continue; }
    const f = item.feat;
    console.log(`\n【${label}】${item.sym} ${addr}（${item.tag}，做市盈亏 ${f4(item.pnl)} B）`);
    console.log(`  ① 首块：firstBlkShare=${f.firstBlkShare == null ? 'null' : f.firstBlkShare.toFixed(3)}，首块买额=${f.firstBlkBnb.toFixed(2)}B（${f.firstBlkWallets}钱包），lbc=${f1(f.lbc)}%`);
    console.log(`  ② 破发：minVsLaunch=${f1(f.minVsLaunchPct)}%，minVsFirst=${f1(f.minVsFirstPct)}%，买点cv=+${f1(f.cv)}%`);
    console.log(`  ③ 高点回撤：athVsLaunch=+${f1(f.athVsLaunch)}%，ddFromAth=${f1(f.ddFromAthPct)}%，mcapFromPeak=${f1(f.mcapFromPeak)}%，max10sDrop=${f1(f.max10sDrop)}%，fallLegDepth=${f1(f.fallLegDepth)}%`);
    console.log(`  ④ 盘面钱量：act10s=${f.actTotal?.toFixed(2)}B，lifeBuy=${f.lifeBuyBnb.toFixed(2)}B，lifeVol=${f.lifeVolBnb.toFixed(2)}B，均买=${f.avgBuyBnb.toFixed(3)}B，中位买=${f.medBuyBnb.toFixed(3)}B，≥0.1B买=${f.bigBuy01}笔 / ≥0.2B=${f.bigBuy02}笔 / ≥0.3B=${f.bigBuy03}笔`);
    console.log(`  ⑤ 零散/捆绑：buyCnt=${f.buyCnt}(小单<0.05B占${f1(f.smallBuyPct)}%)，buyBlks=${f.buyBlks}，≥2w块=${f.blksGe2W}(${f1(f.blksGe2Pct)}%)，≥3w块=${f.blksGe3W}，等额对块=${f.eqPairBlks}，density3=${f1(f.density3)}%，bundle2Share=${f1(f.bundle2Share)}%`);
    console.log(`  ⑥ 买卖均衡：buy=${f.buyCnt}笔/${f.buyBnb.toFixed(2)}B vs sell=${f.sellCnt}笔/${f.sellBnb.toFixed(2)}B（卖/买额=${f1(f.sellToBuyBnbPct)}%，卖笔占=${f1(f.sellCntPct)}%），netLong=${f1(f.netLong)}，netShort=${f1(f.netShort)}，actSell/act10s=${f1(f.actSellSharePct)}%`);
  }

  // ── 表 2：6 条规则静态买点帧门扫描 ──
  const testRule = (group, rules) => {
    console.log(`\n================ ${group} ================`);
    console.log('规则（被拦条件=真则拒）                     | 拦截(金狗) | 拦截盈亏   | 保留(胜/金狗) | 保留净额(ROI)     | Δw1      | Δw2      | 同向 | coll拦(26)');
    for (const [name, rejectFn] of rules) {
      const rej = all.filter((x) => rejectFn(x.feat));
      const keep = all.filter((x) => !rejectFn(x.feat));
      const rw1 = w1.filter((x) => rejectFn(x.feat));
      const rw2 = w2.filter((x) => rejectFn(x.feat));
      const dw1 = -sum(rw1, (x) => x.pnl);
      const dw2 = -sum(rw2, (x) => x.pnl);
      const keepPnl = sum(keep, (x) => x.pnl);
      const keepCost = sum(keep, (x) => x.cost);
      const collRej = coll.filter((x) => rejectFn(x.feat)).length;
      const sameDir = (dw1 > 0 && dw2 > 0) ? '两窗正✓' : (dw1 < 0 && dw2 < 0) ? '两窗负✗' : '分歧';
      console.log([
        name.padEnd(40),
        `${String(rej.length).padStart(3)}(${String(rej.filter((x) => x.isGold).length).padStart(2)})`,
        f4(sum(rej, (x) => x.pnl)).padStart(9),
        `${String(keep.length).padStart(3)}(${String(keep.filter((x) => x.pnl > 0).length).padStart(2)}/${String(keep.filter((x) => x.isGold).length).padStart(2)})`,
        `${f4(keepPnl)} (${keepCost ? (keepPnl / keepCost * 100).toFixed(1) : '—'}%)`.padEnd(17),
        f4(dw1).padStart(8),
        f4(dw2).padStart(8),
        sameDir.padEnd(6),
        String(collRej).padStart(2),
      ].join(' | '));
    }
  };

  testRule('规则 1：拒绝第一个块买太多（案源 安安羊）', [
    ['firstBlockBuyShare >= 0.25', (f) => f.firstBlkShare != null && f.firstBlkShare >= 0.25],
    ['firstBlockBuyShare >= 0.30', (f) => f.firstBlkShare != null && f.firstBlkShare >= 0.30],
    ['firstBlockBuyShare >= 0.35', (f) => f.firstBlkShare != null && f.firstBlkShare >= 0.35],
    ['firstBlockBuyShare >= 0.40', (f) => f.firstBlkShare != null && f.firstBlkShare >= 0.40],
    ['firstBlockBuyShare >= 0.50', (f) => f.firstBlkShare != null && f.firstBlkShare >= 0.50],
    ['首块买额 >= 1.5 BNB', (f) => f.firstBlkBnb >= 1.5],
    ['首块买额 >= 2.0 BNB', (f) => f.firstBlkBnb >= 2.0],
    ['首块买额 >= 3.0 BNB', (f) => f.firstBlkBnb >= 3.0],
    ['首块买额 >= 5.0 BNB', (f) => f.firstBlkBnb >= 5.0],
  ]);

  testRule('规则 2：不要破发的（案源 FlapTVM）', [
    ['买前最低价 < 发行价 (minVsLaunch < 0%)', (f) => f.minVsLaunchPct != null && f.minVsLaunchPct < 0],
    ['买前最低价 < 发行价 -2%', (f) => f.minVsLaunchPct != null && f.minVsLaunchPct < -2],
    ['买前最低价 < 发行价 -5%', (f) => f.minVsLaunchPct != null && f.minVsLaunchPct < -5],
    ['买前最低价 < 发行价 -10%', (f) => f.minVsLaunchPct != null && f.minVsLaunchPct < -10],
    ['买前最低价 < 首笔价 -5% (minVsFirst<-5)', (f) => f.minVsFirstPct != null && f.minVsFirstPct < -5],
    ['买前最低价 < 首笔价 -15%', (f) => f.minVsFirstPct != null && f.minVsFirstPct < -15],
  ]);

  testRule('规则 3：从高点暴跌下来的不要（案源 HODL）', [
    ['ddFromAth <= -10% (距买前高点跌>=10%)', (f) => f.ddFromAthPct != null && f.ddFromAthPct <= -10],
    ['ddFromAth <= -15%', (f) => f.ddFromAthPct != null && f.ddFromAthPct <= -15],
    ['ddFromAth <= -20%', (f) => f.ddFromAthPct != null && f.ddFromAthPct <= -20],
    ['ddFromAth <= -25%', (f) => f.ddFromAthPct != null && f.ddFromAthPct <= -25],
    ['ddFromAth <= -30%', (f) => f.ddFromAthPct != null && f.ddFromAthPct <= -30],
    ['mcapFromPeakPct >= 20', (f) => f.mcapFromPeak != null && f.mcapFromPeak >= 20],
    ['mcapFromPeakPct >= 30', (f) => f.mcapFromPeak != null && f.mcapFromPeak >= 30],
    ['max10sDropPct >= 20', (f) => f.max10sDrop != null && f.max10sDrop >= 20],
    ['max10sDropPct >= 30', (f) => f.max10sDrop != null && f.max10sDrop >= 30],
    ['fallLegDepthPct >= 15', (f) => f.fallLegDepth != null && f.fallLegDepth >= 15],
  ]);

  testRule('规则 4：额度太小没钱的盘面不要（案源 靖锅神社）', [
    ['actTotalBnb < 3.0', (f) => f.actTotal != null && f.actTotal < 3.0],
    ['actTotalBnb < 3.5', (f) => f.actTotal != null && f.actTotal < 3.5],
    ['actTotalBnb < 4.0', (f) => f.actTotal != null && f.actTotal < 4.0],
    ['lifetimeBuyVolumeBnb < 4.0', (f) => f.lifeBuyBnb < 4.0],
    ['lifetimeBuyVolumeBnb < 5.0', (f) => f.lifeBuyBnb < 5.0],
    ['lifetimeBuyVolumeBnb < 6.0', (f) => f.lifeBuyBnb < 6.0],
    ['单笔均买额 avgBuyBnb < 0.10', (f) => f.avgBuyBnb < 0.10],
    ['单笔均买额 avgBuyBnb < 0.15', (f) => f.avgBuyBnb < 0.15],
    ['单笔中位买额 medBuyBnb < 0.05', (f) => f.medBuyBnb < 0.05],
    ['单笔中位买额 medBuyBnb < 0.08', (f) => f.medBuyBnb < 0.08],
    ['>=0.2B 大买单 < 3 笔', (f) => f.bigBuy02 < 3],
    ['>=0.3B 大买单 < 2 笔', (f) => f.bigBuy03 < 2],
  ]);

  testRule('规则 5：小交易零散进行、捆绑不够多（案源 马大嫂）', [
    ['小单(<0.05B)买笔占比 >= 50%', (f) => f.smallBuyPct >= 50],
    ['小单(<0.05B)买笔占比 >= 60%', (f) => f.smallBuyPct >= 60],
    ['小单(<0.05B)买笔占比 >= 70%', (f) => f.smallBuyPct >= 70],
    ['同块>=2钱包 块数占比 < 40%', (f) => f.blksGe2Pct < 40],
    ['同块>=2钱包 块数占比 < 50%', (f) => f.blksGe2Pct < 50],
    ['同块>=2钱包 块数 < 5 块', (f) => f.blksGe2W < 5],
    ['同块>=3钱包 块数 < 2 块', (f) => f.blksGe3W < 2],
    ['等额钱包对块数 == 0', (f) => f.eqPairBlks === 0],
    ['等额钱包对块数 < 2', (f) => f.eqPairBlks < 2],
    ['bundleBlockDensityPct < 30', (f) => f.density3 != null && f.density3 < 30],
    ['bundleBlockDensityPct < 40', (f) => f.density3 != null && f.density3 < 40],
    ['tinyBuySharePct60s >= 60', (f) => f.tinyShare60 != null && f.tinyShare60 >= 60],
    ['tinyBuySharePct60s >= 70', (f) => f.tinyShare60 != null && f.tinyShare60 >= 70],
  ]);

  testRule('规则 6：买卖力量均衡（持续纯买无卖不好）', [
    ['卖/买额比 == 0% (全程零卖出)', (f) => f.sellToBuyBnbPct === 0],
    ['卖/买额比 < 5%', (f) => f.sellToBuyBnbPct < 5],
    ['卖/买额比 < 10%', (f) => f.sellToBuyBnbPct < 10],
    ['卖/买额比 < 15%', (f) => f.sellToBuyBnbPct < 15],
    ['卖/买额比 < 20%', (f) => f.sellToBuyBnbPct < 20],
    ['卖/买额比 < 25%', (f) => f.sellToBuyBnbPct < 25],
    ['卖笔占比 < 10% (买笔>90%)', (f) => f.sellCntPct < 10],
    ['卖笔占比 < 15% (买笔>85%)', (f) => f.sellCntPct < 15],
    ['卖笔占比 < 20% (买笔>80%)', (f) => f.sellCntPct < 20],
    ['卖笔占比 < 25% (买笔>75%)', (f) => f.sellCntPct < 25],
    ['tradesNetBuyRatioLongWin >= 90', (f) => f.netLong != null && f.netLong >= 90],
    ['tradesNetBuyRatioLongWin >= 80', (f) => f.netLong != null && f.netLong >= 80],
    ['tradesNetBuyRatioLongWin >= 70', (f) => f.netLong != null && f.netLong >= 70],
    ['tradesNetBuyRatioLongWin >= 60', (f) => f.netLong != null && f.netLong >= 60],
    ['tradesNetBuyRatioShortWin >= 90', (f) => f.netShort != null && f.netShort >= 90],
    ['tradesNetBuyRatioShortWin >= 80', (f) => f.netShort != null && f.netShort >= 80],
    ['近10s卖额占比 actSell/act10s < 5%', (f) => f.actSellSharePct < 5],
    ['近10s卖额占比 actSell/act10s < 10%', (f) => f.actSellSharePct < 10],
    ['近10s卖额占比 actSell/act10s < 15%', (f) => f.actSellSharePct < 15],
    ['反向检查：卖/买额比 >= 50% (卖盘太重)', (f) => f.sellToBuyBnbPct >= 50],
    ['反向检查：tradesNetBuyRatioLongWin < 20', (f) => f.netLong != null && f.netLong < 20],
  ]);

  // 顺手打印规则 6 按卖/买额比分桶的完整曲线，看清真实形态（单调还是倒U）
  console.log('\n================ 附：规则 6「卖/买额比」分桶曲线（A2G80 166 票）================');
  const buckets = [
    ['[0%, 5%) 几乎纯买', (f) => f.sellToBuyBnbPct < 5],
    ['[5%, 15%) 极少卖出', (f) => f.sellToBuyBnbPct >= 5 && f.sellToBuyBnbPct < 15],
    ['[15%, 30%) 有一定卖出', (f) => f.sellToBuyBnbPct >= 15 && f.sellToBuyBnbPct < 30],
    ['[30%, 50%) 买卖较均衡', (f) => f.sellToBuyBnbPct >= 30 && f.sellToBuyBnbPct < 50],
    ['[50%, 80%) 卖压偏重', (f) => f.sellToBuyBnbPct >= 50 && f.sellToBuyBnbPct < 80],
    ['[80%, ∞) 净卖出/砸盘', (f) => f.sellToBuyBnbPct >= 80],
  ];
  for (const [bname, fn] of buckets) {
    const sub = all.filter((x) => fn(x.feat));
    const sw1 = w1.filter((x) => fn(x.feat)), sw2 = w2.filter((x) => fn(x.feat));
    const p = sum(sub, (x) => x.pnl), c = sum(sub, (x) => x.cost);
    console.log(`  ${bname.padEnd(22)} | ${String(sub.length).padStart(3)}票 ${String(sub.filter((x) => x.pnl > 0).length).padStart(2)}胜 金狗${String(sub.filter((x) => x.isGold).length).padStart(2)} | 合计 ${f4(p)} B (${c ? (p / c * 100).toFixed(1) : '—'}%) | w1 ${f4(sum(sw1, (x) => x.pnl))} (${sw1.length}) / w2 ${f4(sum(sw2, (x) => x.pnl))} (${sw2.length})`);
  }
}

main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
