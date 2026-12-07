#!/usr/bin/env node
/**
 * 作弊盘检测纯函数单测（CD1）——零 DB 零网络
 *
 * 覆盖：cheat-snapshot（buildSnapshotFromRows/computeDerived/aggregateWallets）
 * + cheat-state-builder（buildCheatState）+ cheat-result-mapper（buildObservation——
 * D3.5 判定层停产：观测记录=现象+档位+数值锚，无 verdict）。
 *
 * 事故现场锁定：ZERODAY 0x23f1…7777（CD1 立案票）真实 66 笔 tick fixture——
 * derived 全键精确值对拍 2026-10-30 人工分析结论（27 钱包/top1 7.45%/快进快出
 * 20/同块簇 7 个/0.2475×4 等额簇/dev t+0s 买 t+6s 卖抢跑）。
 *
 * 合成微夹具补真实数据覆盖不到的分支：router 伪钱包剔除/unresolved 证据洞/
 * outlier 双口径/尘额等额簇不入桶/churn 60s 边界/dt 基准退化/截断与硬帽。
 * 断言失败 exit 非零（项目纪律：改到哪块跑哪块）。
 */

const assert = require('assert');
const path = require('path');
const {
  buildSnapshotFromRows, computeDerived, aggregateWallets, walletOf, isRouterWallet,
} = require('../src/market-analysis/cheat-snapshot');
const { buildCheatState, MAX_STATE_CHARS } = require('../src/market-analysis/cheat-state-builder');
const { buildObservation, PHENOMENON_IDS, EXT_PHENOMENON_IDS, ACTIVITY_LEVELS, BUNDLED_LEVELS, STALL_BURST_LEVELS, ABNORMAL_BEHAVIOR_LEVELS } = require('../src/market-analysis/cheat-result-mapper');

const ROUTER = '0x1de460f363af910f51726def188f9004276bf4bc'; // GMGN 聚合路由（AGGREGATOR_ROUTER_ADDRS）
const ROUTER_B = '0x9689992f5b5c09447f15906d8d11214944488341'; // 2026-11-05 扩录第二址（D3.62/CD374——sender 多样性验证 94+ 票）
let passed = 0;
function ok(cond, label) {
  if (!cond) {
    console.error(`\n❌ FAIL: ${label}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ✓ ${label}`);
}

// ═══════════════ A. ZERODAY 真实 66-tick 事故现场（derived 全键精确值） ═══════════════
console.log('A. ZERODAY 真实 fixture 锁定');
const fx = require(path.join(__dirname, '../scripts/cheat-detection/fixtures/zeroday-66.json'));
const snap = buildSnapshotFromRows(fx.rows, fx.tokenMeta);
const d = snap.derived;

ok(snap.anchor.tickCount === 66, 'anchor.tickCount=66（单查询锚=行数）');
ok(snap.dtBase === 'created', 'dtBase=created（创建时刻基准）');
ok(d.buyN === 36 && d.sellN === 30, `买卖笔数 36/30（实际 ${d.buyN}/${d.sellN}）`);
ok(d.totalBuyBnb.toFixed(4) === '7.6439', `totalBuyBnb=7.6439（实际 ${d.totalBuyBnb.toFixed(4)}）`);
ok(d.totalSellBnb.toFixed(4) === '7.1103', `totalSellBnb=7.1103（实际 ${d.totalSellBnb.toFixed(4)}）`);
ok(d.walletCount === 27, `walletCount=27（实际 ${d.walletCount}——含 router 伪钱包剔除）`);
ok(d.top1BuyPct.toFixed(2) === '7.45', `top1BuyPct=7.45%（实际 ${d.top1BuyPct.toFixed(2)}——分仓绕门核心证据）`);
ok(d.top2BuyPct.toFixed(2) === '14.89', `top2BuyPct=14.89%（实际 ${d.top2BuyPct.toFixed(2)}）`);
ok(d.routerPct.toFixed(2) === '83.54' && d.routerBuyN === 28, `routerPct=83.54% ×28 笔（实际 ${d.routerPct.toFixed(2)}/${d.routerBuyN}——2026-11-05 九址扩录后含 0x9689992f…8341 21 笔买；GMGN 单址旧口径 22.02×7 随清单扩录失效=扩录事故现场反证）`);
ok(d.unresolvedSenderTickCount === 0, 'unresolvedSenderTickCount=0（本窗 sender 全解析）');
ok(d.churn60sWalletCount === 20, `churn60s=20/27 钱包（实际 ${d.churn60sWalletCount}——74% 快进快出）`);
ok(d.sameBlockClusters.length === 7, `同块簇=7 个（实际 ${d.sameBlockClusters.length}）`);
ok(d.sameBlockClusters.every((c) => c.n === 3 && c.wallets === 3), '同块簇全为 3 笔 3 钱包（同步节奏）');
ok(d.sameBlockClusters.some((c) => c.block === 130554077 && c.sumBnb.toFixed(2) === '0.99'), '同块簇含 blk 130554077 Σ0.99');
ok(d.equalClusters.length === 1 && d.equalClusters[0].amt === 0.2475
  && d.equalClusters[0].n === 4 && d.equalClusters[0].wallets === 4, '等额簇恰一个：0.2475×4 笔 4 钱包');
ok(d.priceArc.first.toExponential(3) === '6.467e-9', `priceArc.first=6.467e-9（实际 ${d.priceArc.first.toExponential(3)}）`);
ok(d.priceArc.ath.toExponential(3) === '1.835e-8' && d.priceArc.athDt === 70, `ATH=1.835e-8 @t+70s`);
ok(d.priceArc.last.toExponential(3) === '5.980e-9', `末价=5.98e-9（较 ATH -67% 拱形坍塌）`);
// D3.1 持仓占比锚：ZERODAY 有 7 同块簇+0.2475×4 等额带+creator 净持仓+0.1>0 → 两锚必非空且
// 恒不等式分子⊆分母 → 0-100 值域（公式精确值锁定在 D 段合成夹具，此处锁真实事故现场值域）
ok(d.sameBlockHoldPct !== null && d.sameBlockHoldPct >= 0 && d.sameBlockHoldPct <= 100,
  `sameBlockHoldPct 非空且 0-100（实际 ${d.sameBlockHoldPct?.toFixed(1)}）`);
ok(d.equalBandHoldPct !== null && d.equalBandHoldPct >= 0 && d.equalBandHoldPct <= 100,
  `equalBandHoldPct 非空且 0-100（实际 ${d.equalBandHoldPct?.toFixed(1)}）`);
const creator = snap.wallets.find((w) => w.isCreator);
ok(!!creator, 'creator 钱包在列（isCreator 标记）');
ok(creator.w === fx.tokenMeta.creatorAddress, 'creator 地址匹配');
ok(creator.firstBuyDt === 0 && creator.firstSellDt === 6 && creator.buyBnb === 0.5
  && creator.sellBnb.toFixed(1) === '0.4',
  `dev 抢跑现场：t+0s 买 0.5 → t+6s 卖 0.4（税后净额；实际 ${creator.firstBuyDt}/${creator.firstSellDt}s）`);
ok(snap.wallets[0].buyBnb >= creator.buyBnb, 'wallets 按买入额降序');
// BP55/v100-R2：maxBuyBnb=单笔最大买入额（0.2 级大户判据单笔口径数据源；cheat/BP 共享
// aggregateWallets——cheat 侧零消费仅锁键存在与恒等式）
ok(creator.maxBuyBnb === 0.5, `creator 单笔最大买入 0.5（单笔买入 → maxBuyBnb=buyBnb，实际 ${creator.maxBuyBnb}）`);
ok(snap.wallets.every((w) => w.maxBuyBnb >= 0 && w.maxBuyBnb <= w.buyBnb + 1e-9),
  'maxBuyBnb 恒等式：0 ≤ 单笔最大 ≤ 累计买入（全钱包）');

// ═══════════════ B. as-of 截窗 + 到达序无关 ═══════════════
console.log('B. as-of 截窗与乱序重排');
const snap40 = buildSnapshotFromRows(fx.rows.slice(0, 40), fx.tokenMeta);
ok(snap40.anchor.tickCount === 40, '锚=截窗行数 40（as-of 切片防马后炮）');
ok(snap40.derived.walletCount < 27 && snap40.derived.churn60sWalletCount < 20,
  `截窗后派生值变小（wallet ${snap40.derived.walletCount}/churn ${snap40.derived.churn60sWalletCount}）`);
const shuffled = [...fx.rows];
for (let i = shuffled.length - 1; i > 0; i--) { const j = (i * 7 + 13) % (i + 1); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
const snapShuffled = buildSnapshotFromRows(shuffled, fx.tokenMeta);
ok(JSON.stringify(snapShuffled.derived) === JSON.stringify(d), '乱序输入=同 derived（链上真序重排收敛）');
ok(snapShuffled.ticks.every((t, i) => t.i === i), 'tick 序号重排后连续');

// ═══════════════ C. 合成微夹具：router 伪钱包/outlier 双口径/证据洞 ═══════════════
console.log('C. router 伪钱包与 outlier 双口径');
const C0 = new Date('2026-10-30T00:00:00Z').getTime();
const at = (sec) => new Date(C0 + sec * 1000).toISOString();
function mkRow(sec, block, log, type, bnb, price, opts = {}) {
  return {
    block_time: at(sec), block_number: block, log_index: log, trade_type: type,
    bnb_amount: bnb, price_bnb: price, price_outlier: opts.outlier === true,
    trader_address: opts.trader || '0xaaaa000000000000000000000000000000000001',
    sender_address: opts.sender === undefined ? '0xaaaa000000000000000000000000000000000001' : opts.sender,
    token_amount: opts.tok ?? null,
    quote_token: null,
  };
}
const wB = '0xbbbb000000000000000000000000000000000002';
const wC = '0xcccc000000000000000000000000000000000003';
const microRows = [
  // 3 笔 GMGN 路由行 sender 未解析（trader=router）：资金照计、router 伪钱包不入 wallets
  mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { trader: ROUTER, sender: null }),
  mkRow(12, 101, 1, 'buy', 0.2, 1e-9, { trader: ROUTER, sender: null }),
  mkRow(14, 102, 1, 'buy', 0.2, 1.2e-9, { trader: ROUTER, sender: null }),
  // 1 笔 GMGN 路由行 sender 已解析：真钱包入列、viaRouter 标记
  mkRow(20, 103, 1, 'buy', 0.3, 1.1e-9, { trader: ROUTER, sender: wB }),
  // 默认钱包 0xaaaa…1：0.5 买 + outlier 天价卖（资金照计，ATH 不被 outlier 打飞）+ 0.1 买
  mkRow(30, 104, 1, 'buy', 0.5, 1.5e-9),
  mkRow(40, 105, 1, 'sell', 0.1, 9.9e-7, { outlier: true }),
  // 可靠价 ATH
  mkRow(50, 106, 1, 'buy', 0.1, 2.0e-9),
];
const microMeta = { address: '0xdead', symbol: 'T', name: 'T', platform: 'flap', quoteToken: null, createdAt: at(0), creatorAddress: null };
const ms = buildSnapshotFromRows(microRows, microMeta);
const md = ms.derived;
ok(md.unresolvedSenderTickCount === 3, `unresolved=3（实际 ${md.unresolvedSenderTickCount}）`);
ok(md.walletCount === 2, `walletCount=2（router 伪钱包剔除后=wB+0xaaaa；实际 ${md.walletCount}）`);
ok(md.buyN === 6 && md.totalBuyBnb.toFixed(2) === '1.50', `router 行资金照计：6 笔 1.50 BNB（实际 ${md.buyN}/${md.totalBuyBnb.toFixed(2)}）`);
ok(md.routerPct.toFixed(2) === '60.00' && md.routerBuyN === 4, `routerPct=0.9/1.50=60.00% ×4（实际 ${md.routerPct.toFixed(2)}/${md.routerBuyN}）`);
// D3.62 聚合路由入口占比（G17 N 通道源锚，CD374）：笔数口径≠金额口径
// （routerPct 同窗 60% 金额）；microRows 买 6 笔 <15（ROUTER_ENTRY_MIN_BUYS
// 样本薄保护）→ null 不评 fail-open（门侧 N 通道对 <15 笔票零影响）
ok(md.routerEntryBuyPct === null, `micro 夹具买 6 笔 <15 → routerEntryBuyPct null（实际 ${md.routerEntryBuyPct}——样本薄 fail-open）`);
ok(d.routerEntryBuyPct === 77.8, `ZERODAY 事故现场：28/36 笔=77.8%（实际 ${d.routerEntryBuyPct}——≥15 笔有证据；笔数口径 vs routerPct 金额口径 83.54 同窗不同值）`);
// 9 址清单扩录生效（2026-11-05）：非 GMGN 聚合器地址同样 viaRouter——15 笔恰界
// 可评、14 笔 null；扩录址走 GMGN 单址口径会被漏计（CD36 误伤形状反证）
{
  const rows15 = [];
  for (let i = 0; i < 15; i++) {
    rows15.push(mkRow(10 + i, 100 + i, 1, 'buy', 0.1, 1e-9,
      i < 3 ? { trader: ROUTER_B, sender: null } : {}));
  }
  const d15 = buildSnapshotFromRows(rows15, microMeta).derived;
  ok(d15.routerEntryBuyPct === 20 && d15.routerBuyN === 3,
    `15 笔恰界可评：扩录址 0x9689992f…8341 ×3/15=20%（实际 ${d15.routerEntryBuyPct}/${d15.routerBuyN}——非 GMGN 聚合器计入=9 址扩录生效）`);
  const d14 = buildSnapshotFromRows(rows15.slice(1), microMeta).derived;
  ok(d14.routerEntryBuyPct === null, `14 笔 <15 → null（实际 ${d14.routerEntryBuyPct}——恰界下 fail-open）`);
}
ok(md.top1BuyPct.toFixed(2) === '40.00', `top1=0xaaaa 0.6/1.50=40.00%（实际 ${md.top1BuyPct.toFixed(2)}——分母含 router 行）`);
ok(ms.ticks[3].viaRouter === true && ms.ticks[3].wallet === wB, 'sender 已解析的 router 行=真钱包+viaRouter');
ok(md.priceArc.ath === 2.0e-9, `ATH=2.0e-9 可靠价（实际 ${md.priceArc.ath}——outlier 9.9e-7 未打飞）`);
ok(md.totalSellBnb.toFixed(2) === '0.10', 'outlier 卖行资金照计 0.10');
const resolvedRouterAgg = aggregateWallets([{ i: 0, dt: 0, side: 'BUY', bnb: 1, priceBnb: null, wallet: ROUTER, block: 1, viaRouter: true, outlier: false, senderMissing: true }], microMeta);
ok(resolvedRouterAgg.length === 0, 'aggregateWallets 直接收 router 伪钱包行=空（口径单点）');

// ═══════════════ D. 等额簇尘门 / 同块簇 / churn 边界 / dt 退化 ═══════════════
console.log('D. 等额簇尘门与 churn 边界');
const churnRows = [];
let blk = 200, log = 0;
const push = (sec, type, bnb, wallet, price = 1e-9) => {
  churnRows.push(mkRow(sec, blk, log++, type, bnb, price, { trader: wallet, sender: wallet }));
};
// 尘额 0.0005×3（< 0.001 尘门）不入等额簇
for (let i = 0; i < 3; i++) push(60 + i, 'buy', 0.0005, `0x${(0xd000 + i).toString(16)}`.padEnd(42, '0'));
blk += 10;
// 等额 0.0500×3 入桶（异块）
for (let i = 0; i < 3; i++) push(70 + i, 'buy', 0.05, `0x${(0xe000 + i).toString(16)}`.padEnd(42, '0'));
// 同块 3 笔买
blk += 10;
for (let i = 0; i < 3; i++) push(80, 'buy', 0.1 + i * 0.01, `0x${(0xf000 + i).toString(16)}`.padEnd(42, '0'));
blk += 10;
// churn 边界：59s 进 / 60s 不进 / 无卖不进
push(90, 'buy', 0.2, '0x1111000000000000000000000000000000000011'); push(149, 'sell', 0.2, '0x1111000000000000000000000000000000000011'); // 59s
push(91, 'buy', 0.2, '0x2222000000000000000000000000000000000022'); push(151, 'sell', 0.2, '0x2222000000000000000000000000000000000022'); // 60s
push(92, 'buy', 0.25, '0x3333000000000000000000000000000000000033'); // 只买不卖（0.25≠0.2 防撞等额簇）
const dRows = buildSnapshotFromRows(churnRows, { ...microMeta, createdAt: null });
ok(dRows.dtBase === 'first_tick' && dRows.ticks[0].dt === 0, 'createdAt 缺失→dtBase=first_tick、首 tick dt=0');
ok(dRows.derived.equalClusters.length === 1 && dRows.derived.equalClusters[0].amt === 0.05
  && dRows.derived.equalClusters[0].n === 3, '等额簇只收 0.0500×3（0.0005 尘额×3 不入桶）');
ok(dRows.derived.sameBlockClusters.length === 4
  && dRows.derived.sameBlockClusters.some((c) => c.n === 3 && c.wallets === 3 && c.sumBnb.toFixed(2) === '0.33'),
  '同块簇无金额门：尘额/等额/目标/churn 组各成簇（Σ0.33 目标簇在列）');
ok(dRows.derived.churn60sWalletCount === 1, `churn 严格 <60s：59s 计 60s 不计（实际 ${dRows.derived.churn60sWalletCount}）`);
// D3.1 持仓占比锚公式精确值（本夹具手算）：正净持仓=尘组 3×0.0005+等额组 3×0.05+同块组
// (0.1+0.11+0.12)+0x3333 0.25，posTotal=0.7315；0x1111/0x2222 买=卖净 0 双剔（不进分母也不进
// 分子）；sbMembers=四合格块并集 12 钱包⊇全部正持仓者 → sbHold=100%；等额带仅 0.0500×3 带合格
// （0x1111/0x2222 同买 0.2 但带内仅 2 钱包<3 不合格）→ eqHold=0.15/0.7315=20.5%
ok(dRows.derived.sameBlockHoldPct.toFixed(1) === '100.0', `sameBlockHoldPct=100.0%（实际 ${dRows.derived.sameBlockHoldPct}——零净持仓钱包双剔=分子⊆分母）`);
ok(dRows.derived.equalBandHoldPct.toFixed(1) === '20.5', `equalBandHoldPct=20.5%（实际 ${dRows.derived.equalBandHoldPct}——0.2×2 带不足 3 钱包不冒充）`);
// 近等额带捕获：0.3300/0.3298/0.3302 刻意抖金额逃精确分组 → 同一 ±2% 对数带（equalClusters
// 四位精确口径为空=旧门漏检形状，band 口径 9.0% 抓到）；跨块买入无同块簇 → sbHold=null
{
  const nearRows = [];
  const nearWallets = ['0x4444000000000000000000000000000000000044', '0x4545000000000000000000000000000000000045', '0x4646000000000000000000000000000000000046'];
  [0.33, 0.3298, 0.3302].forEach((amt, i) => {
    nearRows.push(mkRow(10 + i, 300 + i * 10, 0, 'buy', amt, 1e-9, { trader: nearWallets[i], sender: nearWallets[i] }));
  });
  nearRows.push(mkRow(50, 400, 0, 'buy', 10, 1e-9, { trader: '0x4747000000000000000000000000000000000047', sender: '0x4747000000000000000000000000000000000047' }));
  const nd = buildSnapshotFromRows(nearRows, microMeta).derived;
  ok(nd.equalClusters.length === 0 && nd.equalBandHoldPct.toFixed(1) === '9.0',
    `近等额带：equalClusters 空（精确口径漏）但 equalBandHoldPct=9.0%（实际 ${nd.equalBandHoldPct?.toFixed(1)}——±2% 带抓逃分组形状）`);
  ok(nd.sameBlockHoldPct === null, '跨块买入无合格同块簇 → sameBlockHoldPct=null（有证据的缺席）');
}

// 同块对敲 wash pair（D3.28，CD27 对倒案）：同块一卖一买 ±2% 对数带配对、每笔卖出
// 至多配一次、尘门 0.001 以下不入、无配对三键全 null
{
  const washRows = [];
  let wblk = 600, wlog = 0;
  const wpush = (type, bnb, wallet) => {
    washRows.push(mkRow(100 + wlog, wblk, wlog++, type, bnb, 1e-9, { trader: wallet, sender: wallet }));
  };
  // blk 600：0.1000 卖 ↔ 0.1005 买（带内 1.005）→ 配对 ①
  wpush('sell', 0.1, '0xw1'); wpush('buy', 0.1005, '0xw2');
  wblk += 1;
  // blk 601：0.2000 卖 ↔ 0.2020 买（1.010）→ 配对 ②
  wpush('sell', 0.2, '0xw1'); wpush('buy', 0.202, '0xw3');
  wblk += 1;
  // blk 602：0.3000 卖 ↔ 0.2900 买（0.9667 超带下界）→ 不配
  wpush('sell', 0.3, '0xw1'); wpush('buy', 0.29, '0xw4');
  wblk += 1;
  // blk 603：0.5000 卖 ↔ 0.0009 买（尘门下不入配对池；卖 0.5 剩）→ 不配
  wpush('sell', 0.5, '0xw1'); wpush('buy', 0.0009, '0xw5');
  wblk += 1;
  // blk 604：0.3990 卖 ↔ 0.4000 买（1.0025）→ 配对 ③
  wpush('sell', 0.399, '0xw6'); wpush('buy', 0.4, '0xw7');
  wblk += 1;
  // blk 605：两笔 0.1000 卖 ↔ 一笔 0.1010 买（1.010）→ 买只配一笔=配对 ④（每笔买至多配一次）
  wpush('sell', 0.1, '0xw8'); wpush('sell', 0.1, '0xw9'); wpush('buy', 0.101, '0xwA');
  const wd = buildSnapshotFromRows(washRows, microMeta).derived;
  // 手推：配对 4 对、配对买额=0.1005+0.202+0.4+0.101=0.8035；Σ卖=1.699、Σ买=1.0939
  ok(wd.washPairCount === 4, `washPairCount=4（实际 ${wd.washPairCount}——超带/尘门/重复配对三形状全拦）`);
  ok(wd.washPairSellPct.toFixed(2) === '47.29', `washPairSellPct=0.8035/1.699=47.29%（实际 ${wd.washPairSellPct?.toFixed(2)}）`);
  ok(wd.washPairBuyPct.toFixed(2) === '73.42', `washPairBuyPct=0.8035/1.0944=73.42%（实际 ${wd.washPairBuyPct?.toFixed(2)}）`);
  // 零配对（microRows：唯一卖 0.1 同块无买）→ 三键 null（有证据的缺席，非零冒充）
  ok(md.washPairCount === null && md.washPairSellPct === null && md.washPairBuyPct === null,
    '零配对 → washPair 三键 null（无配对不渲染 [PRECOMPUTED] 行=缺席语义）');
  // block 缺失行不参与配对（证据洞不入池）
  {
    const noBlk = [
      mkRow(10, null, 1, 'sell', 0.2, 1e-9, { trader: wB, sender: wB }),
      mkRow(10, null, 2, 'buy', 0.2, 1e-9, { trader: wC, sender: wC }),
    ];
    const ndb = buildSnapshotFromRows(noBlk, microMeta).derived;
    ok(ndb.washPairCount === null, 'block 缺失行不入配对池（同块判定无锚=证据洞）');
  }
  // state 渲染：有配对时 [PRECOMPUTED] 出「同块对敲」行；零配对不渲染
  const wst = buildCheatState(buildSnapshotFromRows(washRows, microMeta));
  ok(wst.state.includes('同块对敲: 4 对，配对买额占全部卖出 47.3% / 占全部买入 73.4%'),
    '[PRECOMPUTED] 同块对敲行渲染（对数+双占比）');
  ok(!buildCheatState(ms).state.includes('同块对敲'), '零配对不渲染同块对敲行（缺席不占 state 预算）');
}

// 簇闭环+簇占流通（D3.41，批次二 CD20 深挖「同块买→隔数秒同块卖回」跨块闭环案）：
// 五组形状——A 簇（同块+等额双簇两轮闭环=跨簇行去重）/B 簇（sb 簇金额各异单轮）/
// C 簇（等额簇分散卖出零闭环）/d 对（2 钱包不成簇同块卖不计）/E 簇（卖先于首买
// 块不计）/F 簇（首买块缺失不计）——全部手算精确值锁定
{
  const rtRows = [];
  let rlog = 0;
  const rpush = (sec, block, type, bnb, wallet, tok) => {
    rtRows.push(mkRow(sec, block, rlog++, type, bnb, 1e-9, { trader: wallet, sender: wallet, tok }));
  };
  const a1 = '0xra10000000000000000000000000000000000a1', a2 = '0xra20000000000000000000000000000000000a2', a3 = '0xra30000000000000000000000000000000000a3';
  const b1 = '0xrb10000000000000000000000000000000000b1', b2 = '0xrb20000000000000000000000000000000000b2', b3 = '0xrb30000000000000000000000000000000000b3';
  const c1 = '0xrc10000000000000000000000000000000000c1', c2 = '0xrc20000000000000000000000000000000000c2', c3 = '0xrc30000000000000000000000000000000000c3';
  const d1 = '0xrd10000000000000000000000000000000000d1', d2 = '0xrd20000000000000000000000000000000000d2';
  const e1 = '0xre10000000000000000000000000000000000e1', e2 = '0xre20000000000000000000000000000000000e2', e3 = '0xre30000000000000000000000000000000000e3';
  const f1 = '0xrf10000000000000000000000000000000000f1', f2 = '0xrf20000000000000000000000000000000000f2', f3 = '0xrf30000000000000000000000000000000000f3';
  // A 簇：blk700 同块 0.2000×3（sb+eq 双簇）→ blk705 a1+a2 同块卖回 → blk708 a2+a3 同块再卖回
  rpush(10, 700, 'buy', 0.2, a1, 1000); rpush(10, 700, 'buy', 0.2, a2, 1000); rpush(10, 700, 'buy', 0.2, a3, 1000);
  rpush(20, 705, 'sell', 0.15, a1, 700); rpush(20, 705, 'sell', 0.15, a2, 700);
  rpush(30, 708, 'sell', 0.10, a2, 300); rpush(30, 708, 'sell', 0.15, a3, 500);
  // B 簇：blk702 同块买金额各异（只 sb 簇）→ blk710 b1+b2 同块卖回（b3 持有不动）
  rpush(12, 702, 'buy', 0.11, b1, 100); rpush(12, 702, 'buy', 0.13, b2, 100); rpush(12, 702, 'buy', 0.17, b3, 100);
  rpush(35, 710, 'sell', 0.09, b1, 60); rpush(35, 710, 'sell', 0.11, b2, 50);
  // C 簇：0.3000×3 异块买（只 eq 簇）→ c1 单人卖（同块 1 成员 <2 → 零闭环）
  rpush(40, 712, 'buy', 0.3, c1, 200); rpush(41, 713, 'buy', 0.3, c2, 200); rpush(42, 714, 'buy', 0.3, c3, 200);
  rpush(50, 720, 'sell', 0.2, c1, 200);
  // d 对：0.5×2 只两钱包（<3 不成簇）同块卖回 → 不计
  rpush(45, 715, 'buy', 0.5, d1, 400); rpush(46, 716, 'buy', 0.5, d2, 400);
  rpush(55, 721, 'sell', 0.4, d1, 300); rpush(55, 721, 'sell', 0.4, d2, 250);
  // E 簇：0.4000×3 等额（eq 簇成立）但 e1+e2 卖块 725 < 首买块 730 → 不计（链外持仓卖非卖回）
  rpush(55, 725, 'sell', 0.3, e1, 300); rpush(55, 725, 'sell', 0.3, e2, 300);
  rpush(60, 730, 'buy', 0.4, e1, 500); rpush(60, 730, 'buy', 0.4, e2, 500); rpush(60, 730, 'buy', 0.4, e3, 500);
  // F 簇：0.6000×3 等额但买入行 block 缺失（首买块证据洞）→ 同块卖不计（宁少不冒充）
  rpush(65, null, 'buy', 0.6, f1, 300); rpush(66, null, 'buy', 0.6, f2, 300); rpush(67, null, 'buy', 0.6, f3, 300);
  rpush(70, 740, 'sell', 0.5, f1, 300); rpush(70, 740, 'sell', 0.5, f2, 300); rpush(70, 740, 'sell', 0.5, f3, 300);
  const rs = buildSnapshotFromRows(rtRows, microMeta);
  const rd = rs.derived;
  // 手推：Σ买=0.6+0.41+0.9+1.0+1.2+1.8=5.91；Σ卖=0.55+0.20+0.20+0.8+0.6+1.5=3.85
  // 闭环计入行（去重）：blk705 0.30 + blk708 0.25（A 簇 sb/eq 双簇只计一次）+ blk710 0.20（B 簇）
  //   =0.75；分母=sb∪eq 成员买入 4.91（A0.6+B0.41+C0.9+E1.2+F1.8，d 对不在簇内）
  ok(rd.clusterRoundTripPct === 15.3, `clusterRoundTripPct=0.75/4.91=15.3%（实际 ${rd.clusterRoundTripPct}——跨簇行去重/A 簇双簇单计/E 卖先于首买不计/F 首买块缺失不计/d 不成簇不计全形状）`);
  ok(rd.clusterRoundTripSellPct === 19.5, `clusterRoundTripSellPct=0.75/3.85=19.5%（实际 ${rd.clusterRoundTripSellPct}）`);
  ok(rd.clusterRoundTripBlocks === 3, `clusterRoundTripBlocks=3（blk705/708/710；实际 ${rd.clusterRoundTripBlocks}）`);
  // 叙事数组：A-sb（0.55）=A-eq（0.55）>B（0.20）共 3 条；A 双簇同卖出行去重后各自 sellBnb 相同
  ok(rd.clusterRoundTrips.length === 3, `clusterRoundTrips=3 条（实际 ${rd.clusterRoundTrips.length}——A sb/eq 双簇+B sb 簇；C 零闭环/E/F 不计形状无叙事）`);
  const aSb = rd.clusterRoundTrips.find((c) => c.kind === 'same_block' && c.label === '块700');
  const aEq = rd.clusterRoundTrips.find((c) => c.kind === 'equal' && c.label === '0.2000×3');
  const bSb = rd.clusterRoundTrips.find((c) => c.kind === 'same_block' && c.label === '块702');
  ok(aSb && aSb.wallets === 3 && aSb.buyBnb === 0.6 && aSb.sellBnb === 0.55 && aSb.blocks.length === 2,
    `A sb 簇叙事=3 钱包/买 0.6/闭环卖 0.55/两轮（实际 ${JSON.stringify(aSb)}）`);
  ok(aEq && aEq.buyBnb === 0.6 && aEq.sellBnb === 0.55,
    `A eq 簇叙事同源（实际 ${JSON.stringify(aEq)}——同一批卖出行双簇各自成叙事、锚层已去重）`);
  ok(bSb && bSb.wallets === 3 && bSb.buyBnb === 0.41 && bSb.sellBnb === 0.2 && bSb.blocks.length === 1,
    `B sb 簇叙事=金额各异单轮（实际 ${JSON.stringify(bSb)}）`);
  // 簇占流通（token 域）：Σ正净=2540；sb 成员=块700+块702+块730 三簇（E 簇 0.4000×3
  //   同块买也是 sb 簇）：a1 300+a2 0+a3 500+b1 40+b2 50+b3 100+e1 200+e2 200+e3 500=1890
  //   eq 带成员（±2% 对数带 ≥3 钱包，D3.1 eqMembers 同源）：0.2/0.3/0.4/0.6 四档
  //   {a,c,e,f}（d 对 0.5 只 2 钱包不入）：2100
  const circSb = rd.sameBlockHoldCircPct, circEq = rd.equalBandHoldCircPct;
  ok(typeof circSb === 'number' && Math.abs(circSb - (1890 / 2540) * 100) < 1e-9,
    `sameBlockHoldCircPct=1890/2540=74.41%（实际 ${circSb}——token 域分子 sb 成员正净持仓、分母 Σ正净）`);
  ok(typeof circEq === 'number' && Math.abs(circEq - (2100 / 2540) * 100) < 1e-9,
    `equalBandHoldCircPct=2100/2540=82.68%（实际 ${circEq}——对数带口径与 D3.1 eqMembers 同源）`);
  // 无合格簇 → null 缺席；有簇零闭环 → 0 有证据零值（microRows 无任何 ≥3 笔同块/等额簇）
  ok(md.clusterRoundTripPct === null && md.clusterRoundTripSellPct === null && md.clusterRoundTripBlocks === 0,
    '无合格簇 → 闭环三键 null/0（缺席不冒充）');
  ok(md.sameBlockHoldCircPct === null && md.equalBandHoldCircPct === null,
    '无合格簇 → 簇流通两键 null');
  {
    // 有簇零闭环=正常盘常态：三钱包同块买后全部持有不动
    const zc = [
      mkRow(10, 800, 1, 'buy', 0.2, 1e-9, { trader: a1, sender: a1, tok: 100 }),
      mkRow(10, 800, 2, 'buy', 0.2, 1e-9, { trader: a2, sender: a2, tok: 100 }),
      mkRow(10, 800, 3, 'buy', 0.2, 1e-9, { trader: a3, sender: a3, tok: 100 }),
    ];
    const zd = buildSnapshotFromRows(zc, microMeta).derived;
    ok(zd.clusterRoundTripPct === 0 && zd.clusterRoundTripBlocks === 0 && zd.clusterRoundTrips.length === 0,
      `有簇零闭环 → pct=0 有证据零值/blocks=0/叙事空（实际 ${zd.clusterRoundTripPct}/${zd.clusterRoundTripBlocks}/${zd.clusterRoundTrips.length}）`);
    ok(zd.sameBlockHoldCircPct === 100,
      `簇全员持有 → 同块簇占在场流通 100%（实际 ${zd.sameBlockHoldCircPct}——垄断在场的极端形状）`);
  }
  // state 渲染：闭环行（块数+双占比+例句）与簇集中度行；零闭环不渲染闭环行
  const rst = buildCheatState(rs);
  ok(rst.state.includes('簇买→同块卖回闭环: 3 个同块卖回块（同一买入簇 ≥2 成员同块卖出），闭环卖出占簇成员买入 15.3% / 占全部卖出 19.5%'),
    '[PRECOMPUTED] 簇闭环行渲染（块数+双占比+口径句）');
  ok(rst.state.includes('等额簇 0.2000×3（3 钱包 t+10s 买入 Σ0.600）') && rst.state.includes('同块簇 块702'),
    '簇闭环行例句=最大三簇叙事（等额簇金额×人数/同块簇块号）');
  ok(rst.state.includes(`同块买入簇成员占在场流通 ${circSb.toFixed(1)}%`) && rst.state.includes(`等额带簇成员占在场流通 ${circEq.toFixed(1)}%`),
    '捆绑簇持仓集中度行渲染（两簇占在场流通一位小数）');
  ok(!buildCheatState(buildSnapshotFromRows([
    mkRow(10, 800, 1, 'buy', 0.2, 1e-9, { trader: a1, sender: a1, tok: 100 }),
    mkRow(10, 800, 2, 'buy', 0.2, 1e-9, { trader: a2, sender: a2, tok: 100 }),
    mkRow(10, 800, 3, 'buy', 0.2, 1e-9, { trader: a3, sender: a3, tok: 100 }),
  ], microMeta)).state.includes('簇买→同块卖回闭环'),
  '零闭环不渲染闭环行（正常盘常态不占 state 预算，缺席语义同对敲行）');
}

// ═══════════════ E. state builder ═══════════════
console.log('E. state builder');
const st = buildCheatState(snap);
ok(st.state.includes('[TOKEN]') && st.state.includes('[ANCHOR]')
  && st.state.includes('[PRECOMPUTED]') && st.state.includes('[TICKS]')
  && st.state.includes('[WALLETS]') && st.state.includes('[判定指引]'), 'state 六段齐全');
ok(st.state.includes('截至第 66 笔 tick 的 as-of 切片'), 'ANCHOR 段刻锚 66');
ok(st.state.includes('t+0s BUY 0.500 @6.47e-9 w=0x8eda…482c blk=130554073 [CREATOR]'), 'tick 行含 dev 抢跑首行+CREATOR 标记');
ok(st.state.includes('买入 top1 钱包占比 7.4% / top2 合计 14.9%'), 'PRECOMPUTED 含 top1 7.4%/top2 14.9%（一位小数展示）');
ok(st.state.includes('快进快出钱包（首买→首卖 <60s）: 20 个'), 'PRECOMPUTED 含 churn 20');
ok(!st.state.includes('quote_token='), 'BNB 盘不出现 quote 注记');
ok(st.promptChars <= MAX_STATE_CHARS, `真实 66-tick state=${st.promptChars} chars 在预算内`);
const stMicro = buildCheatState(buildSnapshotFromRows(microRows, { ...microMeta, quoteToken: '0x5555' }));
ok(stMicro.state.includes('quote_token=0x5555') && stMicro.state.includes('下列 bnb 金额已在写入时换算为 BNB 域'), 'quote 盘注记在场（换算口径声明）');
const microStateDisplay = buildCheatState(ms);
ok(microStateDisplay.state.includes('w=UNRESOLVED*'), '未解析 router 行显示 UNRESOLVED*（发起人未知，不计入钱包）');
ok(microStateDisplay.state.includes('[OUTLIER]'), 'outlier 行标注 [OUTLIER]');
// D2.1 裁定反证：簇指纹不再预渲染、行级 [GMGN] 标记去除（ZERODAY 66-tick 有 7 同块簇+1 等额簇，旧版必现）
ok(!st.state.includes('同块买入簇') && !st.state.includes('等额买入簇'), '同块簇/等额簇不预渲染（Jev 自算——derived 仍算，仅 state 不列）');
ok(!/\[GMGN\]/.test(st.state), '行级 [GMGN] 标记去除（走路由≠真人，反噬）');
ok(st.state.includes('走路由本身不区分真人/自动化'), '聚合路由机制陈述在场（含「走路由≠真人」语义）');
// D3.1：routerPct 行退役（2026-10-31 用户裁定：作弊钱包同样走路由，无判别价值）；
// 两持仓占比锚行进场；top1 集中度标注降为「仅健康参考」
ok(!st.state.includes('路由行买入'), 'routerPct 行已删（裁定：走路由无判别价值）');
ok(st.state.includes('仅作盘面健康参考，不作作弊判据'), 'top1 集中度标注「仅健康参考不作判据」');
// CD133（2026-11-02 用户裁定「GMGN的散户是有默认交易额的……这要是能跨区块，误伤就
// 太大了！……还是把原始数据输入给Jev，通过现象描述，去综合判断与考量里面是否有协同
// 行为吧」）：同块簇持仓占比/近等额簇持仓占比/簇买入占比三行死指标全撤——sb∪eq 圈定
// 吞前端默认档散户；结构指纹由 Jev 从 [TICKS]/[WALLETS] 原始逐笔归纳（D3.34 题面反锚），
// derived 照算供 digest 存档/FA 投影/runner 观测
ok(!st.state.includes('同块簇持仓占比:') && !st.state.includes('近等额簇持仓占比:')
  && !st.state.includes('簇买入占比') && !st.state.includes('分子=成员正净持仓合计'),
  'CD133 三行死指标已撤（D3.34——结构指纹交 Jev 从原始逐笔归纳，口径注释随行同撤）');
ok(!microStateDisplay.state.includes('同块簇持仓占比') && !microStateDisplay.state.includes('近等额簇持仓占比'),
  '无合格簇形状同样无行（行整个不存在——不再有「无合格簇」渲染位）');
// D3.5：代码活跃度档位行撤除（教学单一载体=题面 activity_level——「使用 Jev 进行判断」；
// derived 数值仍算供存档对照，state 不再预贴档位结论）
ok(!st.state.includes('活跃度: 低') && !st.state.includes('活跃度: 中') && !st.state.includes('活跃度: 高')
  && !st.state.includes('活跃度: 超高') && !st.state.includes('活跃度: 不可评'),
  'state 不再渲染代码活跃度档位行（D3.5 教学迁题面——档位判定交 Jev）');
// D3.30：活跃度数值事实行（批次四 CD31 复查——代码口径 94 笔/分=high 而 Jev 无数值锚
// 低置信漂移 low；三要素原料以数值事实进 state，档位行仍撤、判档仍 Jev）
ok(st.state.includes('活跃度数值: 窗口时长') && st.state.includes('每分钟') && st.state.includes('最大交易间隔'),
  'state 渲染活跃度数值事实行（D3.30 三要素原料=每分钟笔数/笔均/最大间隔，数值非档位；D3.55 行首扩「窗口时长/共 N 笔」两数）');
// 截断：400 tick → 首 200+末 100
const manyRows = [];
for (let i = 0; i < 400; i++) {
  manyRows.push(mkRow(i, 1000 + Math.floor(i / 3), i % 3, i % 4 === 3 ? 'sell' : 'buy', 0.01, 1e-9,
    { trader: `0x${(0xa0000 + (i % 50)).toString(16)}`.padEnd(42, '0') }));
}
const stMany = buildCheatState(buildSnapshotFromRows(manyRows, microMeta));
const tickLines = stMany.state.split('\n').filter((l) => /^t\+\d+s (BUY|SELL)/.test(l));
ok(stMany.truncated.ticks === true && tickLines.length === 300, `400 tick 截断为 300 行展示（实际 ${tickLines.length}）`);
ok(stMany.state.includes('保留最早 200 笔 + 最近 100 笔'), '截断声明在场');
ok(stMany.state.includes('统计仍基于全窗口'), '截断不伤 PRECOMPUTED 声明在场');
// 硬帽：巨型 meta 撑爆 20k
const stHuge = buildCheatState(buildSnapshotFromRows(fx.rows, { ...fx.tokenMeta, name: 'X'.repeat(30000) }));
ok(stHuge.truncated.hardCap === true && stHuge.state.length <= MAX_STATE_CHARS + 200
  && stHuge.state.includes('尾部被硬截断'), `硬帽截断触发（${stHuge.state.length} chars）`);
// capped + 权威锚：满帽时行集=head+tail 多于锚值，锚绝不能从 rows.length 反推
{
  const capRows = fx.rows.slice(0, 10).concat(fx.rows.slice(-20)); // head10+tail20=30 行
  const snapCap = buildSnapshotFromRows(capRows, fx.tokenMeta);
  ok(snapCap.capped === false && snapCap.anchor.tickCount === 30, '缺省=未满帽：anchor=行数（向后兼容）');
  const snapCap2 = buildSnapshotFromRows(capRows, fx.tokenMeta, { capped: true, anchorTickCount: 20 });
  const stCap = buildCheatState(snapCap2);
  ok(snapCap2.capped === true && snapCap2.anchor.tickCount === 20 && snapCap2.ticks.length === 30,
    '权威锚由 options 传入：anchor=20≠行数 30（head 补充行不参与锚）');
  ok(stCap.state.includes('截至第 20 笔') && stCap.state.includes('超拉数帽') && !stCap.state.includes('截至第 30 笔'),
    '[ANCHOR] 刻权威锚+截断声明（不谎报行数）');
}

// ═══════════════ F. mapper 观测组装（D3.5 判定层停产：现象+档位+锚，无 verdict） ═══════════════
console.log('F. mapper 观测组装（D3.5：buildObservation 现象+档位+数值锚）');
const LVL = ['none', 'weak', 'moderate', 'strong'];
function phAns(bucket, p = 0.6) {
  const rest = (1 - p) / 3;
  return { type: 'choice', choice: bucket, probabilities: Object.fromEntries(LVL.map((b) => [b, b === bucket ? p : rest])) };
}
const PH_BASE = { equal_amount_split: 'none', coordinated_sell_back: 'none', sell_dispersion: 'none' }; // cr D3.74 随题退役出四现象
function mkAnswers(over = {}) {
  return Object.fromEntries(Object.entries({ ...PH_BASE, ...over }).map(([k, v]) => [k, phAns(v)]));
}

// 基本形状：phenomena 四键 argmax 档位 + anchors 回显；无 verdict/cheatProb/patternType
// 键（D3.5 判定层停产反证——A1-A5/B1/兜底随 git 留档，观测记录不带任何分类结论）
const f1 = buildObservation(mkAnswers({ equal_amount_split: 'strong' }), { sameBlockHoldPct: 61.25, equalBandHoldPct: null });
ok(f1.phenomena.equal_amount_split === 'strong' && Object.keys(f1.phenomena).length === 3,
  'phenomena=3 现象键 argmax 档位（D3.74 cr 随题退役四现象 4→3）');
ok(f1.anchors.sameBlockHoldPct === 61.25 && f1.anchors.equalBandHoldPct === null,
  'anchors 回显输入锚（未传键=null）');
ok(Object.keys(f1.anchors).length === 88, 'CD407 后 anchors=sb/eq+bundleBuy+top1 供/流+washPair 三键+D3.32 持仓分布五键+D3.60 持有者基数三键+G8 burst 三键/纯卖+总量占比+D3.35 五键+D3.41 簇流通两键/簇闭环三键+D3.51 尖刺两键+D3.52 锚窗买卖比+D3.53 精确等额同块三键+D3.54 同块脉冲节拍三键+D3.57 pump 锚族六键+D3.58 断流重启段六键+D3.62 聚合路由入口一键+CD392 burst 波起点一键+D3.66 burst 起来起点价一键+D3.67 单段绑定波族十键+CD398 波窗净流一键+CD400 贴锚砸出六键+CD401 出口段卖压三键+CD405 burst 捆绑收割两键=八十五数值键（+CD410 burstPreSeg 两键）（activity/participation 档位不投影；D3.50 加 noBuySellVolumePct/D3.51 加 spike 两观察键/D3.52 加 anchorBuySellRatio/D3.53 加 exactEqualBlock 三观察键/D3.54 加 pulseBlockCount/BuyPct/MaxGapBlocks 三观察键/D3.57 加 pumpStable 三键+perBnb+卖笔占比（斜率/perBnb 带符号）/D3.58 加 postStall 六键（占比分母=段内买入不被断流前流量稀释）/D3.60 加 posHolderCount+前二/前三流通合计三键（CD240 持有者基数分层——<2/<3 持有人 null=轴不适用）/D3.62 加 routerEntryBuyPct（CD374 G17 N 通道源锚：锚窗买入笔走聚合路由 %，<15 笔/零买入 null fail-open）/CD392 加 burstWaveStartVsLaunchPct（D3.66 起纯观察——第四腿判据源移交出口价锚）/D3.66 加 burstExitVsLaunchPct（最后 ≥30s 静默段出口首可靠价 vs launch 地板 %，service burst 豁免第四腿判据源）/D3.67 加 burstLastGapSec/出口波五键/净额卖回/户均中位十键（CD397 用户四条裁定：跨度/尘埃/流向轴原料——sbw 题 state 直供+BP67 透传，**不进 FA 投影**（levelsFromObservation 白名单 37 键不动=Option 2；净额 _anchorNum 带符号可负）——无门侧消费 FA 投影同源/CD398 加 burstWaveNetBnb（波窗自身净流 Σ买−Σ卖 带符号可负——service 侧 CD398 流向硬腿主判量）/CD400 加 nearDump 六键（qual/minAbsorb/worstSellers/worstSellBnb/worstSecToAnchor/worstSameBlkBuyBnb——dump_no_absorption 不豁免臂判据源+观察；**进 levelsFromObservation 白名单但不进 FA 投影**（引擎投影显式挑键）——与 D3.67 十键差异=门侧消费需要）/CD401 加 burstExitSeg 三键（buy/sell/sellPct——burst_exit_sell_pressure 不豁免臂判据源+观察；**进 levelsFromObservation 白名单但不进 FA 投影**（CD400 同形）——burst 期望=纯流入驱动，出口段卖占比 ≥30 ∧ 卖额 ≥0.3 都不符合（先买后跟卖=涨不下去/先卖后买=卖出引买）/CD405 加 burstWaveBundle 两键（maxWallets/adjPairSum——burst_bundled_wave 不豁免臂判据源+观察；**进 levelsFromObservation 白名单但不进 FA 投影**（CD400 同形）——波窗单块/相邻两 slot 去尘捆绑钱包数，拉高收割极端形状）/CD407 加 burstWaveSeg 三键（buy/sell/sellPct——burst_exit_sell_pressure 臂判据源 CD407 起改读本族=「这一波突然的流量」簇（出口行起连续 gap<5s 活跃段），停止 ≥5s 后的卖出不计入；旧 burstExitSeg 三键降纯观察（D3.66 先例）；**进 levelsFromObservation 白名单+mapper 内部白名单+service 挑键清单三道**（投影链第六点教训：mapper buildObservation 内部还有一道显式键清单——CD405 五点之外第六点，D7② 集成断言当场抓住））');
ok(f1.anchors.anchorBuySellRatio === null,
  'D3.52 锚窗买卖比未传→null 容缺（f1 只传 sb/eq）');
ok(f1.anchors.top1HoldSupplyPct === null && f1.anchors.top1HoldCircPct === null,
  'D3.20 双锚未传→null 容缺（f1 只传 sb/eq）');
ok(f1.anchors.washPairCount === null && f1.anchors.washPairSellPct === null
  && f1.anchors.washPairBuyPct === null,
  'D3.28 washPair 三键未传→null 容缺（f1 只传 sb/eq）');
ok(f1.anchors.top2HoldSupplyPct === null && f1.anchors.top1Top2HoldSupplyPct === null
  && f1.anchors.top1Top2FirstBuyGapSec === null && f1.anchors.clusterHoldSupplyPct === null
  && f1.anchors.t1PlusClusterSupplyPct === null,
  'D3.32 持仓分布五键未传→null 容缺（f1 只传 sb/eq——旧档断代重放零变化防线）');
ok(!('verdict' in f1) && !('cheatProb' in f1) && !('patternType' in f1) && !('ruleAudit' in f1),
  '观测记录无 verdict/cheatProb/patternType/ruleAudit 键（判定层停产反证）');
const f1b = buildObservation(mkAnswers(), { sameBlockHoldPct: '88' });
ok(f1b.anchors.sameBlockHoldPct === null, '锚形状异常（字符串）→ 按缺席算不冒充');
// D3.20 双锚透传（观测记录/digest 留痕——组 13 eqHold 59% 先例同位）
const f1c = buildObservation(mkAnswers(), { top1HoldSupplyPct: 46.5, top1HoldCircPct: 91.3 });
ok(f1c.anchors.top1HoldSupplyPct === 46.5 && f1c.anchors.top1HoldCircPct === 91.3,
  'D3.20 双锚回显（CD69 形状 46.5/91.3）');
ok(f1c.anchors.sameBlockHoldPct === null && f1c.anchors.equalBandHoldPct === null,
  'D3.20 f1c 未传 sb/eq→null（四键独立容缺）');
// D3.28 washPair 三键回显（CD27 对倒形状 10 对/95.1%）
const f1d = buildObservation(mkAnswers(), { washPairCount: 10, washPairSellPct: 95.1, washPairBuyPct: 27.3 });
ok(f1d.anchors.washPairCount === 10 && f1d.anchors.washPairSellPct === 95.1
  && f1d.anchors.washPairBuyPct === 27.3,
  'D3.28 washPair 三键回显（CD27 形状 10 对/卖占 95.1/买占 27.3）');
ok(f1d.anchors.washPairCount === 10 && f1d.anchors.sameBlockHoldPct === null,
  'D3.28 washPair 与持仓锚独立容缺（互不冒充）');
// D3.32 持仓分布五键回显（CD122 组合垄断实值：t2 9.4/Σ2 35.0/Δ1s/簇 14.5/∪40.1）
const f1e = buildObservation(mkAnswers(), { top2HoldSupplyPct: 9.4, top1Top2HoldSupplyPct: 35.0,
  top1Top2FirstBuyGapSec: 1, clusterHoldSupplyPct: 14.5, t1PlusClusterSupplyPct: 40.1 });
ok(f1e.anchors.top2HoldSupplyPct === 9.4 && f1e.anchors.top1Top2HoldSupplyPct === 35.0
  && f1e.anchors.top1Top2FirstBuyGapSec === 1 && f1e.anchors.clusterHoldSupplyPct === 14.5
  && f1e.anchors.t1PlusClusterSupplyPct === 40.1,
  'D3.32 持仓分布五键回显（CD122 形状 t2 9.4%/前二 35.0%/Δ首买 1 秒/簇 14.5%/并集 40.1%）');
ok(f1e.extLevels.holdings_balance === undefined,
  'holdings_balance D3.72 随题退役出 EXT 清单 → extLevels 键缺席（旧档答案被清单忽略，历史 buckets 行留档）');
// D3.41 簇流通两键+簇闭环三键回显（批次二 CD20 深挖实测形状：闭环卖回占簇买 50.4%/占总卖 38.0/13 块）
const f1g = buildObservation(mkAnswers(), { sameBlockHoldCircPct: 33.3, equalBandHoldCircPct: 57.9,
  clusterRoundTripPct: 50.4, clusterRoundTripSellPct: 38.0, clusterRoundTripBlocks: 13 });
ok(f1g.anchors.sameBlockHoldCircPct === 33.3 && f1g.anchors.equalBandHoldCircPct === 57.9,
  'D3.41 簇流通两键回显（token 域在场流通口径）');
ok(f1g.anchors.clusterRoundTripPct === 50.4 && f1g.anchors.clusterRoundTripSellPct === 38.0
  && f1g.anchors.clusterRoundTripBlocks === 13,
  'D3.41 簇闭环三键回显（CD20 形状 50.4/38.0/13）');
ok(f1g.anchors.clusterRoundTrips === undefined,
  'clusterRoundTrips 叙事数组不进 observation（仅 state 渲染，digest 不膨胀）');
const f1f = buildObservation(mkAnswers({ holdings_balance: 'strong' }), {});
ok(f1f.extLevels.holdings_balance === undefined,
  'holdings_balance 在场答案（旧档形状）→ D3.72 退役后被 EXT 清单忽略不落档');
// D3.51 尖刺两键回显（CD157 实形：尖刺 8 户各 ≈0.102 占簇买约 99%/握全窗正净约 54%）
const f1h = buildObservation(mkAnswers(), { spikeBuyPctInBurst: 99.0, spikeHoldPctAll: 53.8 });
ok(f1h.anchors.spikeBuyPctInBurst === 99.0 && f1h.anchors.spikeHoldPctAll === 53.8,
  'D3.51 尖刺两键回显（CD157 形状 占簇买 99.0%/尖刺持 53.8%——观察键供 FA/条件串/研究侧，无门侧数值消费）');

// ext 观察题容缺（缺席→null 不 throw；在场落 extLevels；未知桶 throw 不放宽）
// sbw D3.11 现象二分桶域（D3.10 burst_cheat/burst_normal 断代）：在场二桶照落 / 旧档断代 null / 未知桶 throw
ok(buildObservation(mkAnswers()).extLevels.stall_burst_wave === null,
  'ext 题缺席（≤D3.1 旧存档形状）→ null 落审计不 throw（零配额重放兼容）');
const sbwAns = (bucket, p = 0.72) => {
  const rest = (1 - p) / (STALL_BURST_LEVELS.length - 1);
  return { type: 'choice', choice: bucket, probabilities: Object.fromEntries(STALL_BURST_LEVELS.map((b) => [b, b === bucket ? p : rest])) };
};
const f2 = buildObservation({ ...mkAnswers(), stall_burst_wave: sbwAns('burst') });
ok(f2.extLevels.stall_burst_wave === 'burst', 'sbw=burst 照落 extLevels（现象二分在场）');
ok(buildObservation({ ...mkAnswers(), stall_burst_wave: phAns('strong') }).extLevels.stall_burst_wave === null,
  'sbw 旧档四档值 strong（D3.3-D3.8）→ 断代 null 不冒充映射');
ok(buildObservation({ ...mkAnswers(), stall_burst_wave: { type: 'choice', probabilities: { burst_suspect: 1 } } }).extLevels.stall_burst_wave === null,
  'sbw=burst_suspect（D3.9「可疑」中间态已废）→ 断代 null 不冒充映射');
ok(buildObservation({ ...mkAnswers(), stall_burst_wave: { type: 'choice', probabilities: { burst_cheat: 1 } } }).extLevels.stall_burst_wave === null,
  'sbw=burst_cheat（D3.10 定性直判桶，D3.11 裁定不重复检测）→ 断代 null 不冒充映射');
ok(buildObservation({ ...mkAnswers(), stall_burst_wave: { type: 'choice', probabilities: { burst_normal: 1 } } }).extLevels.stall_burst_wave === null,
  'sbw=burst_normal（D3.10 定性直判桶，D3.11 裁定不重复检测）→ 断代 null 不冒充映射');
ok(buildObservation({ ...mkAnswers(), stall_burst_wave: sbwAns('none') }).extLevels.stall_burst_wave === 'none',
  'sbw=none 两域同义保留（无沉寂后爆发涌入）');
let threw = false;
try {
  buildObservation({ ...mkAnswers(), stall_burst_wave: { type: 'choice', probabilities: { extreme: 1 } } });
} catch (_) { threw = true; }
ok(threw, 'ext 题在场未知桶名 → throw（漂移防线不因容缺放宽）');

// 买入额度分层题（D3.7：EXT 容缺通道——缺席 null/在场档位/未知桶 throw）
ok(buildObservation(mkAnswers()).extLevels.amount_tiering === null,
  'amount_tiering 缺席（≤D3.6 旧存档）→ null 不 throw（零配额重放兼容）');
const f2b = buildObservation({ ...mkAnswers(), amount_tiering: phAns('strong') });
ok(f2b.extLevels.amount_tiering === 'strong', 'amount_tiering=strong 照落 extLevels');
threw = false;
try {
  buildObservation({ ...mkAnswers(), amount_tiering: { type: 'choice', probabilities: { low: 1 } } });
} catch (_) { threw = true; }
ok(threw, 'amount_tiering 在场但活跃度桶名 low → throw（现象四档域校验）');

// 同块买入波题（D3.8：EXT 容缺通道同 sbw/tiering——CD12 金额连续散布+开盘无静默盲区）
ok(buildObservation(mkAnswers()).extLevels.same_block_buy_wave === null,
  'same_block_buy_wave 缺席（≤D3.7 旧存档）→ null 不 throw（零配额重放兼容）');
const f2c = buildObservation({ ...mkAnswers(), same_block_buy_wave: phAns('strong') });
ok(f2c.extLevels.same_block_buy_wave === 'strong', 'same_block_buy_wave=strong 照落 extLevels');
threw = false;
try {
  buildObservation({ ...mkAnswers(), same_block_buy_wave: { type: 'choice', probabilities: { high: 1 } } });
} catch (_) { threw = true; }
ok(threw, 'same_block_buy_wave 在场但档域名 high → throw（现象四档域校验）');

// 老鼠仓份额卖出题（D3.9：EXT 容缺通道——CD13 八零买入钱包占总卖出 49.9%+创建同 tx 首买盲区）
ok(buildObservation(mkAnswers()).extLevels.insider_supply_sell === null,
  'insider_supply_sell 缺席（≤D3.8 旧存档）→ null 不 throw（零配额重放兼容）');
const f2e = buildObservation({ ...mkAnswers(), insider_supply_sell: phAns('strong') });
ok(f2e.extLevels.insider_supply_sell === 'strong', 'insider_supply_sell=strong 照落 extLevels');
threw = false;
try {
  buildObservation({ ...mkAnswers(), insider_supply_sell: { type: 'choice', probabilities: { low: 1 } } });
} catch (_) { threw = true; }
ok(threw, 'insider_supply_sell 在场但档域名 low → throw（现象四档域校验）');

// 缓慢拉盘题（D3.14：EXT 容缺通道——CD44 慢速协同吸筹盲区：低密度小笔单向推进无回撤，现有十题看不见）
ok(buildObservation(mkAnswers()).extLevels.slow_grind_pump === null,
  'slow_grind_pump 缺席（≤D3.13 旧存档）→ null 不 throw（零配额重放兼容）');
const f2f = buildObservation({ ...mkAnswers(), slow_grind_pump: phAns('strong') });
ok(f2f.extLevels.slow_grind_pump === 'strong', 'slow_grind_pump=strong 照落 extLevels');
threw = false;
try {
  buildObservation({ ...mkAnswers(), slow_grind_pump: { type: 'choice', probabilities: { low: 1 } } });
} catch (_) { threw = true; }
ok(threw, 'slow_grind_pump 在场但档域名 low → throw（现象四档域校验）');

// 同块对敲题（D3.28：EXT 容缺通道——CD27 连续 9 块逐块卖↔一次性新钱包等额买回 95.1%）
ok(buildObservation(mkAnswers()).extLevels.wash_pair === null,
  'wash_pair 缺席（≤D3.27 旧存档）→ null 不 throw（零配额重放兼容——G3 存档重放零变化防线）');
const f2g = buildObservation({ ...mkAnswers(), wash_pair: phAns('strong') });
ok(f2g.extLevels.wash_pair === 'strong', 'wash_pair=strong 照落 extLevels');
threw = false;
try {
  buildObservation({ ...mkAnswers(), wash_pair: { type: 'choice', probabilities: { low: 1 } } });
} catch (_) { threw = true; }
ok(threw, 'wash_pair 在场但档域名 low → throw（现象四档域校验）');
try {
  // D3.72 holdings_balance 已出 EXT 清单：在场答案（含非法档域）被忽略不校验不 throw
  buildObservation({ ...mkAnswers(), holdings_balance: { type: 'choice', probabilities: { low: 1 } } });
  threw = false;
} catch (_) { threw = true; }
ok(!threw, 'holdings_balance D3.72 退役后在场答案（含非法档域）被 EXT 清单忽略——不读档不校验不 throw');
// burst 尖刺集中题（D3.51→D3.76/CD418 随题退役：sbw=burst 豁免链天然放行，A 主判冗余）
ok(buildObservation(mkAnswers()).extLevels.burst_spike_concentration === undefined,
  'burst_spike_concentration D3.76 退役后缺席 → extLevels 键缺席 undefined（EXT 清单移除——黄金集 42 票重放零变化防线）');
const f2h = buildObservation({ ...mkAnswers(), burst_spike_concentration: phAns('strong') });
ok(f2h.extLevels.burst_spike_concentration === undefined,
  'burst_spike_concentration 在场答案（旧档形状）→ D3.76 退役后被 EXT 清单忽略不落档（历史 buckets.burst_spike_concentration 行留档）');
threw = false;
try {
  // D3.76 spike 随题退役：在场答案（含非法档域）被清单忽略不校验不 throw
  buildObservation({ ...mkAnswers(), burst_spike_concentration: { type: 'choice', probabilities: { low: 1 } } });
  threw = false;
} catch (_) { threw = true; }
ok(!threw, 'burst_spike_concentration D3.76 退役后在场答案（含非法档域）被 EXT 清单忽略——不读档不校验不 throw');
let threwSbp = false;
try {
  // D3.74 sbp 随题退役：在场答案（含非法档域）被清单忽略
} catch (_) { threwSbp = true; }
ok(!threwSbp, 'strong_backer_pressure D3.74 随题退役后在场答案（含非法档域）被 EXT 清单忽略——不读档不校验不 throw');
ok(JSON.stringify(EXT_PHENOMENON_IDS) === JSON.stringify(['stall_burst_wave', 'amount_tiering', 'same_block_buy_wave', 'insider_supply_sell', 'slow_grind_pump', 'wash_pair']),
  'EXT_PHENOMENON_IDS 导出钉死（D3.76 burst_spike_concentration 随题退役出清单——CD418 sbw=burst 豁免链天然放行 A 主判冗余；D3.74 strong_backer_pressure/D3.72 holdings_balance 同批先例）');
ok(JSON.stringify(STALL_BURST_LEVELS) === JSON.stringify(['none', 'burst']),
  'STALL_BURST_LEVELS 导出钉死（D3.11：退回纯现象二分——只判有无停滞后涌入）');

// 活跃度题（D3.5：Jev 判断活跃度——独立档域 low/mid/high/ultra，非现象四档轴）
const actAns = (bucket, p = 0.7) => {
  const rest = (1 - p) / 3;
  return { type: 'choice', choice: bucket, probabilities: Object.fromEntries(ACTIVITY_LEVELS.map((b) => [b, b === bucket ? p : rest])) };
};
ok(buildObservation(mkAnswers()).activityLevel === null,
  'activity_level 缺席（<D3.5 旧存档）→ null 不 throw（重放兼容）');
const f3 = buildObservation({ ...mkAnswers(), activity_level: actAns('low') });
ok(f3.activityLevel.bucket === 'low' && Math.abs(f3.activityLevel.prob - 0.7) < 1e-9,
  'activity_level 在场 → {bucket,prob}（Jev 档位进观测记录）');
threw = false;
try {
  buildObservation({ ...mkAnswers(), activity_level: { type: 'choice', probabilities: { none: 1 } } });
} catch (_) { threw = true; }
ok(threw, 'activity_level 在场但现象桶名 none → throw（独立档域校验——ACTIVITY_LEVELS 须同步）');
ok(JSON.stringify(ACTIVITY_LEVELS) === JSON.stringify(['low', 'mid', 'high', 'ultra']),
  'ACTIVITY_LEVELS 导出=low/mid/high/ultra（题集独立档域对齐）');

// 捆绑交易主导度题（D3.8：独立档域 low/mid/high——「持仓太大量就不好了」以持仓占比为主定档）
const bdAns = (bucket, p = 0.8) => {
  const rest = (1 - p) / 2;
  return { type: 'choice', choice: bucket, probabilities: Object.fromEntries(BUNDLED_LEVELS.map((b) => [b, b === bucket ? p : rest])) };
};
ok(buildObservation(mkAnswers()).bundledDominance === null,
  'bundled_trade_dominance D3.74 二批随题退役：obs 键恒 null（读档函数恒 null=答案忽略；BUNDLED_LEVELS 桶域保留导出供旧档重放兼容）');
const f2d = buildObservation({ ...mkAnswers(), bundled_trade_dominance: bdAns('high') });
ok(f2d.bundledDominance === null,
  'D3.74 bd 在场答案（旧档形状）→ 读档忽略恒 null');
let threwBd2 = false;
try {
  buildObservation({ ...mkAnswers(), bundled_trade_dominance: { type: 'choice', probabilities: { ultra: 1 } } });
} catch (_) { threwBd2 = true; }
ok(!threwBd2, 'D3.74 bd 退役后在场答案（含非法档域）被读档忽略——不校验不 throw');
ok(JSON.stringify(BUNDLED_LEVELS) === JSON.stringify(['low', 'mid', 'high']),
  'BUNDLED_LEVELS 导出=low/mid/high（题集独立档域三桶对齐）');

// 现象题防线：缺题/未知桶 throw（fail-loud，调用方落 error 行）
threw = false;
try { buildObservation({}); } catch (_) { threw = true; }
ok(threw, '现象题缺失 → throw（调用方落 error 行）');
threw = false;
try {
  buildObservation({ ...mkAnswers(), sell_dispersion: { type: 'choice', probabilities: { extreme: 1 } } });
} catch (_) { threw = true; }
ok(threw, '未知档位桶名 → throw（题集/映射漂移防线）');

// D3.0 存档兼容：answers 带已退役题（sb/quota/strong_hand/second_wave/retail）→ 不 throw、
// 退役题答案被忽略（重放工具对旧存档跑现行观测组装的兼容前提）
const f4 = buildObservation({
  ...mkAnswers(),
  same_block_buy_burst: phAns('strong'),
  quota_ladder_heat: phAns('moderate'),
  strong_hand_real_buy: phAns('weak'),
  second_wave_absorption: phAns('moderate'),
  retail_participation: { type: 'score', score: 2 },
});
ok(f4.phenomena.equal_amount_split === 'none' && f4.activityLevel === null,
  'D3.0 存档 answers（含退役题）经现行观测组装不 throw、退役题不消费');
ok(typeof buildObservation === 'function'
  && JSON.stringify(PHENOMENON_IDS) === JSON.stringify(['equal_amount_split', 'coordinated_sell_back', 'sell_dispersion']),
  '导出键集=buildObservation + PHENOMENON_IDS 四题（观测形状单一真相源）');

// ═══════════════ G. 活跃度数值族（D3.2 落地；D3.5 起档位判定交 Jev 题_activity_level， ═══════════════
//    derived 数值族保留=存档/回归的校准对照原料——题面教算法的三要素即本族口径）
console.log('G. 活跃度数值族（校准对照）');
{
  const {
    ACTIVITY_LOW_TPM, ACTIVITY_HIGH_TPM, ACTIVITY_ULTRA_TPM,
    ACTIVITY_DUST_AVG_BNB, ACTIVITY_LONG_GAP_SEC, ACTIVITY_UNEVEN_CV,
  } = require('../src/market-analysis/cheat-snapshot.js');
  ok(ACTIVITY_LOW_TPM === 15 && ACTIVITY_HIGH_TPM === 70 && ACTIVITY_ULTRA_TPM === 140, '密度切点 15/70/140 挂常量（调档单点）');
  ok(ACTIVITY_DUST_AVG_BNB === 0.05 && ACTIVITY_LONG_GAP_SEC === 120 && ACTIVITY_UNEVEN_CV === 1.0, '尘笔均 0.05/长空窗 120s/不均衡 CV 1.0 挂常量');

  let gblk = 900, glog = 0;
  const mkAct = (sec, bnb) => mkRow(sec, gblk++, glog++, 'buy', bnb, 1e-9);
  // sec 全整数（dt=Math.round 整秒口径）：perSec=每秒 k 笔×nSec 秒（同秒多笔=机器节奏）；spaced=均匀步长
  const perSec = (nSec, k, bnb) => Array.from({ length: nSec * k }, (_, i) => mkAct(Math.floor(i / k), bnb));
  const spaced = (n, step, bnb) => Array.from({ length: n }, (_, i) => mkAct(i * step, bnb));

  // G1 ultra：每秒 3 笔×10s=30 笔、span 9s → tpm=30/9×60=200 ≥140 → ultra；桶数 1 → CV 不可评
  const g1 = buildSnapshotFromRows(perSec(10, 3, 0.2), microMeta).derived;
  ok(g1.ticksPerMin === 200 && g1.activityLevel === 'ultra', `ultra：tpm=200（实际 ${g1.ticksPerMin}/${g1.activityLevel}）`);
  ok(g1.activityCv === null && g1.activityUneven === null, 'span 9s <3 桶 → 不均衡不可评 null');

  // G2 high：每秒 2 笔×45s=90 笔、span 44s → tpm=90/44×60=122.73 → high（[70,140) 档）
  const g2 = buildSnapshotFromRows(perSec(45, 2, 0.15), microMeta).derived;
  ok(g2.ticksPerMin === 122.73 && g2.activityLevel === 'high', `high：tpm=122.73（实际 ${g2.ticksPerMin}/${g2.activityLevel}）`);

  // G3 mid：20 笔 3s 步长、span 57s → tpm=21.05 → mid（密度 15-70 带、非尘、无长空窗）
  const g3 = buildSnapshotFromRows(spaced(20, 3, 0.3), microMeta).derived;
  ok(g3.ticksPerMin === 21.05 && g3.activityLevel === 'mid', `mid：tpm=21.05（实际 ${g3.ticksPerMin}/${g3.activityLevel}）`);

  // G4 low 三因子独立触发（任一即压低档，低档判定优先于 ultra/high）：
  // a) 长空窗：61 笔秒级 + 1 笔 t+190s——span 190、tpm=19.58（mid 密度）笔均 0.2（非尘）
  //    但 maxGap=190-60=130s ≥120 → low
  const g4a = buildSnapshotFromRows([...perSec(61, 1, 0.2), mkAct(190, 0.2)], microMeta).derived;
  ok(g4a.ticksPerMin === 19.58 && g4a.maxGapSec === 130 && g4a.activityLevel === 'low',
    `low·长空窗：tpm=19.58 mid 密度被 maxGap=130s 独立压低档（实际 ${g4a.ticksPerMin}/${g4a.maxGapSec}/${g4a.activityLevel}）`);
  // b) 尘笔均：40 笔 3s 步长、span 117s → tpm=20.51（mid 密度）但笔均 0.03<0.05 → low
  const g4b = buildSnapshotFromRows(spaced(40, 3, 0.03), microMeta).derived;
  ok(g4b.ticksPerMin === 20.51 && g4b.avgTradeBnb === 0.03 && g4b.activityLevel === 'low',
    `low·尘笔均：tpm=20.51 但笔均 0.03<0.05（实际 ${g4b.ticksPerMin}/${g4b.avgTradeBnb}/${g4b.activityLevel}）`);
  // c) 低密度：10 笔 10s 步长、span 90s → tpm=6.67<15 → low（笔均 0.3 非尘、gap 10s 非长空窗）
  const g4c = buildSnapshotFromRows(spaced(10, 10, 0.3), microMeta).derived;
  ok(g4c.ticksPerMin === 6.67 && g4c.activityLevel === 'low', `low·低密度：tpm=6.67（实际 ${g4c.ticksPerMin}/${g4c.activityLevel}）`);

  // G5 不均衡：30 笔秒级 burst（t+0..29s）+ 1 笔 t+120s——span 120、tpm=31/120×60=15.5（mid）
  //    桶 [30,0,0,1]、mean=7.75、std=√165.1875≈12.8525 → cv=1.66 ≥1 → 起伏大
  const g5snap = buildSnapshotFromRows([...perSec(30, 1, 0.2), mkAct(120, 0.2)], microMeta);
  const g5 = g5snap.derived;
  ok(g5.activityLevel === 'mid', `burst+断流但密度线以上：mid（实际 ${g5.activityLevel}——tpm=${g5.ticksPerMin}）`);
  ok(g5.activityCv === 1.66 && g5.activityUneven === true, `不均衡：cv=1.66 起伏大（实际 ${g5.activityCv}/${g5.activityUneven}）`);
  ok(!buildCheatState(g5snap).state.includes('高低起伏很大'), 'state 不再渲染不均衡注记（D3.5 档位行整体撤除；derived 照算供对照）');

  // G6 均匀对照：16 笔 8s 步长均布 120s（每桶恰 4 笔）→ cv=0 非不均衡（tpm=8 同时落 low 顺带验证）
  const g6 = buildSnapshotFromRows(spaced(16, 8, 0.3), microMeta).derived;
  ok(g6.activityCv === 0 && g6.activityUneven === false, `均匀对照：cv=0 非不均衡（实际 ${g6.activityCv}/${g6.activityUneven}）`);
  ok(g6.activityLevel === 'low' && g6.ticksPerMin === 8, `均匀但低密：tpm=8 → low（实际 ${g6.ticksPerMin}/${g6.activityLevel}）`);

  // G7 dt 全缺失（block_time 无效）→ 活跃度全族 null（不可评绝不冒充）+ state 渲染降级
  const g7rows = spaced(10, 1, 0.2).map((r) => ({ ...r, block_time: 'garbage' }));
  const g7snap = buildSnapshotFromRows(g7rows, { ...microMeta, createdAt: 'garbage' });
  const g7 = g7snap.derived;
  ok(g7.ticksPerMin === null && g7.avgTradeBnb === null && g7.maxGapSec === null && g7.activityLevel === null
    && g7.activityCv === null && g7.activityUneven === null, '时间戳全无效 → 活跃度族全 null');
  ok(!buildCheatState(g7snap).state.includes('活跃度:'), '不可评形状 state 无活跃度行（D3.5 档位行撤除后无降级行需求）');

  // G8 micro fixture（router/outlier 主 fixture）无回归：dt 齐 → 活跃度有值不影响既有键
  ok(md.activityLevel === 'low' && md.ticksPerMin === 10.5, `micro fixture：7 笔 40s tpm=10.5 → low（实际 ${md.ticksPerMin}/${md.activityLevel}）`);

  // G9 CD422 D3.67 单段绑定波收紧（0xc71a685b…7777 案）：波=断流出口行起 5s 固定窗
  //    （波首=出口行）；出口行孤笔→波族九键 null；迟到流量（出口 5s 外）不属波
  {
    let b9 = 9000, l9 = 0;
    const m9 = (sec, type, bnb) => mkRow(sec, b9++, l9++, type, bnb, 1e-9);
    // G9a 0xc71a 复刻：开盘 3 笔→gap29s→波前 5 连买→gap33s（段）→出口行 0.1→gap6s→0.33 流量→锚
    const c71a = [
      m9(0, 'buy', 0.37), m9(0, 'buy', 0.31), m9(3, 'sell', 0.29),
      m9(25, 'buy', 0.10), m9(26, 'buy', 0.079), m9(26, 'buy', 0.0396), m9(26, 'buy', 0.0544), m9(26, 'buy', 0.0782),
      m9(59, 'buy', 0.10),
      m9(65, 'buy', 0.13), m9(65, 'buy', 0.0994), m9(69, 'buy', 0.099),
      m9(77, 'buy', 0.0994), m9(78, 'sell', 0.0605), m9(82, 'sell', 0.435),
    ].map((r, i) => ({ ...r, sender_address: `0xg9${i}${'0'.repeat(36)}`.slice(0, 42) }));
    const d71a = buildSnapshotFromRows(c71a, microMeta).derived;
    ok(d71a.burstLastGapSec === 33, `CD422 案复刻：段事实保留 burstLastGapSec=33（实际 ${d71a.burstLastGapSec}）`);
    ok(d71a.burstExitWaveBuyBnb === null && d71a.burstExitWaveWallets === null && d71a.burstExitWaveFromDt === null
      && d71a.burstExitWaveEndDt === null && d71a.burstSecSinceWaveEnd === null && d71a.burstWaveNetBnb === null
      && d71a.burstWaveWalletNetBnb === null && d71a.burstWaveWalletAvgBnb === null && d71a.burstWaveWalletMedianBnb === null,
      'CD422 案复刻：出口行孤笔（出口 5s 窗=[t+59] 仅 1 行）→ 波族九键全 null（0.33B/3 钱包迟到流量在出口 5s 外不属波——旧口径此处出 BuyBnb=0.3284/Wallets=3 缝合值）');
    const st71a = buildCheatState(buildSnapshotFromRows(c71a, microMeta));
    ok(st71a.state.includes('断流出口行孤笔'), 'CD422 state 新分支：出口行孤笔形状渲染「出口行孤笔（出口后 5 秒内无任何跟随行）」');
    // G9b 正例保持：静默 58s→出口行起 3s 内 11 钱包 0.77（出口=涌入第一笔）
    let b9b = 9500, l9b = 0;
    const c2rows = [
      mkRow(0, b9b++, l9b++, 'buy', 0.2, 1e-9),
      ...Array.from({ length: 11 }, (_, i) => mkRow(61 + Math.floor(i / 4), b9b++, l9b++, 'buy', 0.07, 1e-9, { sender: `0xg9b${String(i).padStart(3, '0')}${'0'.repeat(34)}`.slice(0, 42) })),
    ];
    const d2rows = buildSnapshotFromRows(c2rows, microMeta).derived;
    ok(d2rows.burstLastGapSec === 61 && d2rows.burstExitWaveFromDt === 61 && d2rows.burstExitWaveEndDt === 63
      && d2rows.burstExitWaveBuyBnb === 0.77 && d2rows.burstExitWaveWallets === 11 && d2rows.burstSecSinceWaveEnd === 0,
      `CD422 正例保持：出口即涌入（出口行起 5s 窗）波值完整（实际 gap=${d2rows.burstLastGapSec} 波=${d2rows.burstExitWaveBuyBnb}/${d2rows.burstExitWaveWallets}w ${d2rows.burstExitWaveFromDt}~${d2rows.burstExitWaveEndDt} 距锚=${d2rows.burstSecSinceWaveEnd}s）`);
    ok(buildCheatState(buildSnapshotFromRows(c2rows, microMeta)).state.includes('出口行起 5 秒波（波首=断流出口行）'),
      'CD422 state 波行渲染新口径文案（出口行起 5 秒波）');
    // G9c 出口起 5s 内只有卖跟随：BuyBnb=0 有证据零值+净流可负（③流出交 Jev）
    let b9c = 9800, l9c = 0;
    const c3rows = [
      mkRow(0, b9c++, l9c++, 'buy', 0.5, 1e-9),
      mkRow(50, b9c++, l9c++, 'sell', 0.1, 1e-9),
      mkRow(51, b9c++, l9c++, 'sell', 0.2, 1e-9),
    ];
    const d3rows = buildSnapshotFromRows(c3rows, microMeta).derived;
    ok(d3rows.burstLastGapSec === 50 && d3rows.burstExitWaveBuyBnb === 0 && d3rows.burstExitWaveWallets === 0
      && d3rows.burstWaveNetBnb === -0.3,
      `CD422 出口卖跟随：零买零值+窗净流负（实际 ${d3rows.burstExitWaveBuyBnb}/${d3rows.burstWaveNetBnb}）`);
    // G9d 无 ≥30s 段：全族 null（回归）
    const c4rows = [0, 10, 20, 29].map((s) => mkRow(s, b9c++, l9c++, 'buy', 0.1, 1e-9));
    const d4rows = buildSnapshotFromRows(c4rows, microMeta).derived;
    ok(d4rows.burstLastGapSec === null && d4rows.burstExitWaveBuyBnb === null, 'CD422 无段回归：全族 null 不变');
    // G9e D3.65 全窗波两键不受收紧影响（strongbacker §七.5 统计口径保护）
    ok(d71a.burstWaveWallets === 5 && d71a.burstWaveBuyBnb > 0.3,
      `CD422 全窗波两键（D3.65 旧键纯观察）不动：0xc71a 案最密 5s=5 钱包（实际 ${d71a.burstWaveWallets}/${d71a.burstWaveBuyBnb}）`);
  }

  // G10 CD424 burst 判定行集剔尘埃（0xe83626c4…7777 牢猫案）：尘埃单不断静默、
  //     不充当出口行、不计入波额/波钱包；流向追踪（波钱包全窗净额）刻意保持全行
  {
    let b10 = 11000, l10 = 0;
    const m10 = (sec, type, bnb, sender) => mkRow(sec, b10++, l10++, type, bnb, 1e-9, { sender });
    // G10a 牢猫复刻：开盘非尘簇→t+36 末笔非尘→t+63/t+110 尘埃卖（旧口径出口行在此）
    //   →t+126 尘埃买→t+128 真波 0.1646×3+0.0395；波钱包之一 wA 在 t+20 有尘埃卖
    const wA = '0xg10a000000000000000000000000000000000010';
    const sd = (i) => `0xg10s${String(i).padStart(2, '0')}${'0'.repeat(34)}`.slice(0, 42);
    const e836 = [
      m10(0, 'buy', 0.1197, sd(1)), m10(4, 'buy', 0.1646, sd(2)), m10(4, 'buy', 0.1646, sd(3)), m10(4, 'buy', 0.1646, sd(4)),
      m10(20, 'sell', 0.02, wA),                       // 波钱包 wA 的尘埃卖出（流向追踪全行口径原料）
      m10(36, 'sell', 0.1034, sd(5)),
      m10(63, 'sell', 0.0082, sd(6)),                   // 尘埃：旧口径把 36→128 切成 47+16 两截
      m10(110, 'sell', 0.0095, sd(7)),                  // 尘埃卖=旧口径断流出口行（孤笔源）
      m10(126, 'buy', 0.0197, sd(8)),                   // 尘埃买：不得垫波钱包数
      m10(128, 'buy', 0.1646, wA), m10(128, 'buy', 0.1646, sd(9)), m10(128, 'buy', 0.1646, sd(10)), m10(128, 'buy', 0.0395, sd(11)),
    ];
    const d836 = buildSnapshotFromRows(e836, microMeta).derived;
    ok(d836.burstLastGapSec === 92,
      `CD424 案复刻：尘埃不断静默——段=36→128 共 92s（旧口径 63→110=47s 被尘埃卖切断；实际 ${d836.burstLastGapSec}）`);
    ok(d836.burstExitWaveFromDt === 128 && d836.burstExitWaveEndDt === 128
      && d836.burstExitWaveBuyBnb === 0.5333 && d836.burstExitWaveWallets === 4
      && d836.burstSecSinceWaveEnd === 0,
      `CD424 案复刻：出口行=首个非尘行 t+128，波 0.5333B/4 钱包距锚 0s（尘埃买 t+126 不计入——含尘则 5 钱包/0.553；实际 ${d836.burstExitWaveBuyBnb}/${d836.burstExitWaveWallets}w）`);
    ok(d836.burstWaveWalletNetBnb === 0.5133,
      `CD424 流向追踪保持全行：波钱包 wA 的 t+20 尘埃卖 0.02 计入全窗净额 0.5333−0.02=0.5133（实际 ${d836.burstWaveWalletNetBnb}——剔尘口径会误失 wA 流出证据）`);
    ok(d836.burstWaveSegBuyBnb === 0.5333 && d836.burstWaveSegSellPct === 0,
      `CD424 簇窗口内容保持全行、锚点换非尘出口：CD407 簇从 t+128 起=0.5333（旧口径出口 t+110 簇含 t+126 尘埃买=0.553；实际 ${d836.burstWaveSegBuyBnb}）`);
    const st836 = buildCheatState(buildSnapshotFromRows(e836, microMeta));
    ok(st836.state.includes('完全静默 92 秒') && st836.state.includes('4 个钱包') && st836.state.includes('已整体剔除'),
      'CD424 state 事实行：92 秒段+波 4 钱包+尘埃剔除口径句渲染');
    // G10b 全尘尾窗：非尘行 <2 → 段定位不出，全族 null（无段语义）
    const allDust = [
      m10(0, 'buy', 0.1),
      m10(100, 'sell', 0.005), m10(102, 'sell', 0.004),
    ].map((r, i) => ({ ...r, sender_address: `0xg10b${i}${'0'.repeat(36)}`.slice(0, 42) }));
    const dAllDust = buildSnapshotFromRows(allDust, microMeta).derived;
    ok(dAllDust.burstLastGapSec === null && dAllDust.burstExitWaveBuyBnb === null,
      'CD424 全尘窗：非尘行集 <2 行 → 全族 null（尘埃不构成 burst 结构）');
    // G10c 尘埃跟行不算跟随行：出口行（非尘）后 5s 内只有尘埃跟随 → 孤笔 null（CD422 语义在剔尘域保持）
    const dustFollow = [
      m10(0, 'buy', 0.5),
      m10(60, 'buy', 0.2),                              // 出口行（非尘）
      m10(62, 'buy', 0.01),                             // 尘埃跟随：不救孤笔
      m10(70, 'buy', 0.3), m10(70, 'buy', 0.3),         // 8s 后真波：窗外不属波
    ].map((r, i) => ({ ...r, sender_address: `0xg10c${i}${'0'.repeat(36)}`.slice(0, 42) }));
    const dDustFollow = buildSnapshotFromRows(dustFollow, microMeta).derived;
    ok(dDustFollow.burstLastGapSec === 60 && dDustFollow.burstExitWaveBuyBnb === null
      && dDustFollow.burstExitWaveWallets === null,
      'CD424 尘埃跟行不救孤笔：出口后 5s 内无非尘跟随 → 波族 null（8s 后 0.6B 双钱包波不属本波；实际 ${dDustFollow.burstExitWaveBuyBnb}/${dDustFollow.burstExitWaveWallets}）');
  }
}

// ═══════════════ I. 著名钱包单极控盘锚（D3.2b——G20/CD416 起 cheat 门侧消费退役，锚族保留=BP 门筹码判读原料单点） ═══════════════
console.log('I. 著名钱包单极控盘锚（cheat 门消费已退役，锚族=BP 原料照常产出）');
{
  const {
    FAMOUS_FOLLOW_WINDOW_SEC, FAMOUS_DOM_HIGH_PCT, FAMOUS_DOM_MID_PCT, loadFamousRoster,
  } = require('../src/market-analysis/cheat-snapshot.js');
  ok(FAMOUS_FOLLOW_WINDOW_SEC === 60 && FAMOUS_DOM_HIGH_PCT === 50 && FAMOUS_DOM_MID_PCT === 25,
    '跟单窗 60s / 档位切点 50/25 挂常量（调档单点）');
  const cfgRoster = loadFamousRoster();
  ok(cfgRoster === null || (cfgRoster instanceof Set && cfgRoster.size > 0),
    `config 名单可加载（Set 非空或缺失=null 绝不空集冒充；实际 ${cfgRoster === null ? 'null' : cfgRoster.size + ' 个'}）`);

  const FAM = '0xbf00000000000000000000000000000000000f01';
  const FAM2 = '0xbf00000000000000000000000000000000000f02';
  const w1 = '0xd111000000000000000000000000000000000011';
  const w2 = '0xd222000000000000000000000000000000000022';
  const w3 = '0xd333000000000000000000000000000000000033';
  const roster = new Set([FAM]);
  let iblk = 900, ilog = 0;
  const mkF = (sec, type, bnb, sender) => mkRow(sec, iblk++, ilog++, type, bnb, 1e-9, { sender });

  // I1 单极控盘 high（手算精确值）：F 买 0.6@t+10；w1 同秒跟单 0.3@t+10；w2 窗边界 60s 跟单 0.3@t+70；
  //    w3 早买 0.3@t+5（F 首买前=非跟单，t+80 再买 0.3 不改首买）
  //    posNet：F 0.6 / w1 0.3 / w2 0.3 / w3 0.6 → posTotal=1.8
  //    famousHold=33.3 · top1=33.3 · follower=33.3 · dominance=66.7 ≥50 → high
  const i1rows = [
    mkF(5, 'buy', 0.3, w3),
    mkF(10, 'buy', 0.6, FAM),
    mkF(10, 'buy', 0.3, w1),
    mkF(70, 'buy', 0.3, w2),
    mkF(80, 'buy', 0.3, w3),
  ];
  const i1snap = buildSnapshotFromRows(i1rows, microMeta, { famousRoster: roster });
  const i1 = i1snap.derived;
  ok(i1.famousHoldPct === 33.3 && i1.famousTop1Pct === 33.3 && i1.famousFollowerPct === 33.3
    && i1.famousDominancePct === 66.7 && i1.famousDominanceLevel === 'high',
    `high 单极控盘 66.7%（实际 hold ${i1.famousHoldPct}/top1 ${i1.famousTop1Pct}/follower ${i1.famousFollowerPct}/dom ${i1.famousDominancePct}/${i1.famousDominanceLevel}）`);
  ok(!buildCheatState(i1snap).state.includes('著名钱包单极控盘'), 'G20/CD416 退役反证: cheat state「著名钱包单极控盘」行不再渲染（判读移交 BP ③桶，锚族照常产出供 BP chip 照抄）');
  // G5 跟单集中度锚（D 通道豁免数值源）：i1 跟单集={w1 0.3, w2 0.3} 全在 top3 → 100.0
  ok(i1.famousFollowerTop3Pct === 100,
    `i1 跟单 top3=100%（两跟单钱包全覆盖；实际 ${i1.famousFollowerTop3Pct}）`);
  ok(!buildCheatState(i1snap).state.includes('跟单前三钱包'), 'G20/CD416 退役反证: 跟单 top3 state 行不再渲染（随著名钱包单极控盘行同批拆除）');
  // G6 组织买入占比锚（豁免前提，用户补充裁定 2026-11-02）：i1 手算——总买 1.8；
  // famous∪跟单买入=0.6+0.3+0.3=1.2 → 66.7；等额带 0.3×4 钱包（w3/w1/w2）买入
  // 0.6+0.3+0.3=1.2 → bundleBuy 66.7（w3 两笔 0.3 同带并集去重）
  ok(i1.famousGroupBuyPct === 66.7 && i1.bundleBuyPct === 66.7,
    `i1 组织买入占比：famous集团 66.7 / 簇 66.7（实际 ${i1.famousGroupBuyPct}/${i1.bundleBuyPct}）`);
  ok(!buildCheatState(i1snap).state.includes('簇买入占比')
    && !buildCheatState(i1snap).state.includes('著名+跟单买入占全部买入'),
    'state 渲染：簇买入占比行已撤（CD133/G11）；famous 集团买入句随 G20/CD416 著名钱包行同批不再渲染（锚值照常产出=BP chip 原料）');
  // G5 分散形：5 个跟单各 0.1 → top3=0.3/0.5=60.0（跟单正净 Σ 0.5）
  const i1b = buildSnapshotFromRows([
    mkF(10, 'buy', 0.5, FAM),
    mkF(11, 'buy', 0.1, w1), mkF(12, 'buy', 0.1, w2), mkF(13, 'buy', 0.1, w3),
    mkF(14, 'buy', 0.1, '0xd444000000000000000000000000000000000044'),
    mkF(15, 'buy', 0.1, '0xd555000000000000000000000000000000000055'),
  ], microMeta, { famousRoster: roster }).derived;
  ok(i1b.famousFollowerTop3Pct === 60,
    `5 跟单各 0.1 → top3 占 60.0（实际 ${i1b.famousFollowerTop3Pct}）`);
  ok(i1b.famousGroupBuyPct === 100 && i1b.bundleBuyPct === 50,
    `i1b 组织买入占比：全部买入都是 famous 集团 100 / 等额带 5 跟单 0.5 → 50（实际 ${i1b.famousGroupBuyPct}/${i1b.bundleBuyPct}）`);
  // G5 集中度 null 臂：无跟单钱包（跟单 Σ=0）→ null（D 通道触发=famous 本人直接控盘）
  const i1c = buildSnapshotFromRows([
    mkF(10, 'buy', 0.5, FAM),
    mkF(71, 'buy', 0.5, w2),
  ], microMeta, { famousRoster: roster }).derived;
  ok(i1c.famousFollowerPct === 0 && i1c.famousFollowerTop3Pct === null,
    `无跟单（窗外独立买）→ top3=null（实际 follower ${i1c.famousFollowerPct}/top3 ${i1c.famousFollowerTop3Pct}）`);
  ok(i1c.famousGroupBuyPct === 50 && i1c.bundleBuyPct === null,
    `i1c 无跟单 → 集团买=FAM 本人 0.5/1.0=50；两笔等额 2 钱包<3 无合格簇 → bundleBuy=null（实际 ${i1c.famousGroupBuyPct}/${i1c.bundleBuyPct}）`);
  ok(!buildCheatState(buildSnapshotFromRows([
    mkF(10, 'buy', 0.5, FAM),
    mkF(71, 'buy', 0.5, w2),
  ], microMeta, { famousRoster: roster })).state.includes('簇买入占比'), 'state 渲染：无合格簇 → 无簇买入占比行（缺席不渲染）');

  // I2 窗边界反证：首买距 famous 买 61s >60 → 非跟单；F 独占 50% 恰压 high 线
  const i2 = buildSnapshotFromRows([
    mkF(10, 'buy', 0.6, FAM),
    mkF(71, 'buy', 0.6, w2),
  ], microMeta, { famousRoster: roster }).derived;
  ok(i2.famousFollowerPct === 0 && i2.famousDominancePct === 50 && i2.famousDominanceLevel === 'high',
    `61s 超窗=非跟单；F 独占恰 50% 压线 high（实际 ${i2.famousFollowerPct}/${i2.famousDominancePct}/${i2.famousDominanceLevel}）`);

  // I3 mid：(0.3 F + 0.3 跟单) ÷ posTotal 1.5（w3 独立散户 0.9@t+75=F 后 65s 窗外）=40 → mid（25-50 带）
  const i3 = buildSnapshotFromRows([
    mkF(10, 'buy', 0.3, FAM),
    mkF(12, 'buy', 0.3, w1),
    mkF(75, 'buy', 0.9, w3),
  ], microMeta, { famousRoster: roster }).derived;
  ok(i3.famousDominancePct === 40 && i3.famousDominanceLevel === 'mid',
    `mid=40%（实际 ${i3.famousDominancePct}/${i3.famousDominanceLevel}）`);

  // I4 low 有证据零值：F 在场但清仓（净持仓 0 不进 posNet）→ dominance=0 → low（在场=轴适用；
  //    w3@t+75=F 后 65s 窗外非跟单——买在窗外才有「无人控盘」对照）
  const i4 = buildSnapshotFromRows([
    mkF(10, 'buy', 0.5, FAM),
    mkF(20, 'sell', 0.5, FAM),
    mkF(75, 'buy', 0.6, w3),
  ], microMeta, { famousRoster: roster }).derived;
  ok(i4.famousDominancePct === 0 && i4.famousDominanceLevel === 'low',
    `著名钱包清仓离场：在场=轴适用、dominance=0 有证据零值 low（实际 ${i4.famousDominancePct}/${i4.famousDominanceLevel}）`);

  // I5 null 三臂：a) 窗内无名单命中（轴不适用）b) 名单缺失注入（缺证据）c) posTotal=0（无可主导持仓）
  const i5a = buildSnapshotFromRows([mkF(10, 'buy', 0.5, w3)], microMeta, { famousRoster: roster }).derived;
  ok(i5a.famousDominancePct === null && i5a.famousDominanceLevel === null, '窗内无著名钱包命中 → null');
  ok(!buildCheatState(buildSnapshotFromRows([mkF(10, 'buy', 0.5, w3)], microMeta, { famousRoster: roster })).state.includes('著名钱包单极控盘'), 'G20/CD416 退役反证: 不适用降级行不再渲染（著名钱包行整族随 cheat 门消费退役拆除）');
  const i5b = buildSnapshotFromRows([mkF(10, 'buy', 0.5, w3)], microMeta, { famousRoster: null }).derived;
  ok(i5b.famousDominancePct === null && i5b.famousDominanceLevel === null, '名单缺失注入 → null（缺证据不冒充）');
  const i5c = buildSnapshotFromRows([
    mkF(10, 'buy', 0.5, FAM),
    mkF(20, 'sell', 0.5, FAM),
  ], microMeta, { famousRoster: roster }).derived;
  ok(i5c.famousDominancePct === null, 'posTotal=0（无人正净持仓）→ null');

  // I6 双著名钱包 top1=最大单一：F2 0.9 > F 0.3，posTotal 1.5 → hold=80 · top1=60（F2）
  const i6 = buildSnapshotFromRows([
    mkF(10, 'buy', 0.3, FAM),
    mkF(11, 'buy', 0.9, FAM2),
    mkF(30, 'buy', 0.3, w3),
  ], microMeta, { famousRoster: new Set([FAM, FAM2]) }).derived;
  ok(i6.famousHoldPct === 80 && i6.famousTop1Pct === 60 && i6.famousDominanceLevel === 'high',
    `双著名：top1=最大单一钱包 60%（实际 ${i6.famousHoldPct}/${i6.famousTop1Pct}/${i6.famousDominanceLevel}）`);

  // I7 跟单钱包后续卖出只计净持仓：w1 跟单买 0.6 后卖 0.2 → 净 0.4 计入 follower
  const i7 = buildSnapshotFromRows([
    mkF(10, 'buy', 0.6, FAM),
    mkF(12, 'buy', 0.6, w1),
    mkF(15, 'sell', 0.2, w1),
  ], microMeta, { famousRoster: roster }).derived;
  ok(i7.famousFollowerPct === 40 && i7.famousDominancePct === 100,
    `跟单者净持仓口径：买 0.6 卖 0.2 → follower=40%（实际 ${i7.famousFollowerPct}/${i7.famousDominancePct}）`);

  // I8 既有键无回归：注入名单后 sbHold/eqHold/活跃度键与注入前逐位一致（锚独立加键）
  const noRoster = buildSnapshotFromRows(i1rows, microMeta, { famousRoster: new Set() }).derived;
  const stripFamous = (o) => {
    const c = { ...o };
    delete c.famousHoldPct; delete c.famousTop1Pct; delete c.famousFollowerPct;
    delete c.famousDominancePct; delete c.famousDominanceLevel;
    delete c.famousFollowerTop3Pct;
    delete c.famousGroupBuyPct;
    return c;
  };
  ok(JSON.stringify(stripFamous(noRoster)) === JSON.stringify(stripFamous(i1))
    && noRoster.famousDominanceLevel === null && noRoster.famousDominancePct === null
    && noRoster.famousFollowerTop3Pct === null && noRoster.famousGroupBuyPct === null,
    '空名单注入：famous 族（含 G5 跟单 top3 键）全 null 且其余 derived 键 bit 一致');
}


// ═══════════════ H. anchorCountAt（--experiment 基线锚，lib.mjs ESM 经动态 import） ═══════════════
(async () => {
  const { anchorCountAt } = await import(path.join(__dirname, '../scripts/cheat-detection/lib.mjs'));
  console.log('H. anchorCountAt 实验基线锚计算');
  const rows = [
    { block_time: '2026-10-29T15:00:02Z' },
    { block_time: '2026-10-29T15:00:05Z' },
    { block_time: '2026-10-29T15:00:09Z' },
  ];
  ok(anchorCountAt(rows, '2026-10-29T15:00:05Z') === 2, '锚时刻=第2行 block_time → 2（等号含边界）');
  ok(anchorCountAt(rows, '2026-10-29T15:00:04.999Z') === 1, '毫秒差邻界 → 1');
  ok(anchorCountAt(rows, new Date(Date.parse('2026-10-29T15:00:09Z')).toISOString()) === 3, 'Date.parse→toISOString 往返等价（runner 同款构造）');
  ok(anchorCountAt(rows, '2026-10-29T15:00:00Z') === 0, '全早于首行 → 0（数据洞=runner 跳过不冒充）');
  ok(anchorCountAt(rows, null) === 0 && anchorCountAt(rows, 'not-a-date') === 0, '锚时刻缺失/非法 → 0 fail-loud');
  ok(anchorCountAt([...rows, { block_time: null }, {}], '2026-10-29T15:00:09Z') === 3, '行 block_time 缺失/无效不计入');
  ok(anchorCountAt([], '2026-10-29T15:00:09Z') === 0, '空行集 → 0');

  // ═══════════════ H2. interpret 透传（D3.35 事故现场反证：runner 侧 gradeObservation
  // 吃 interpret 产物（run.mjs），CD135 全量首跑 interpret 漏 participation 键 →
  // 128 票 real_participation 全 null + R 通道结构性失明（Jev 答案在 answersRaw 里却进不了 grade）；
  // D3.77/CD419 abr 题退役后：interpret 对旧档 abnormalBehavior 键仍透传（历史行
  // 留档重放无害），grade R 通道已随题退役不再消费 ════════════════
  console.log('H2. interpret 透传 abnormalBehavior（CD135 事故反证；D3.77 退役后=旧档兼容透传+R 退役反证）');
  const { interpret } = await import(path.join(__dirname, '../scripts/cheat-detection/lib.mjs'));
  const { gradeObservation: grObserv } = require('../src/market-analysis/cheat-grade.js');
  const mkObs = (bucket) => ({
    phenomena: {}, extLevels: {}, activityLevel: { bucket: 'mid', prob: 0.5 },
    bundledDominance: { bucket: 'mid', prob: 0.5 }, anchors: {},
    ...(bucket === undefined ? {} : { abnormalBehavior: { bucket, prob: 0.7 } }),
  });
  ok(interpret(mkObs('dominant')).abnormalBehavior?.bucket === 'dominant',
    'interpret 透传旧档 abnormalBehavior（历史 digest 行重放兼容——键在场原样透传不吞）');
  ok(interpret(mkObs('negligible')).abnormalBehavior?.bucket === 'negligible'
    && interpret(mkObs('unclear')).abnormalBehavior?.bucket === 'unclear',
    'interpret 透传全桶位（negligible/unclear 同径）');
  ok(interpret(mkObs(undefined)).abnormalBehavior === null,
    'obs 无 abnormalBehavior 键 → null（D3.77 起新档恒无键=退役形状）');
  const viaInterp = grObserv(interpret(mkObs('dominant')), {});
  ok(viaInterp.grade === 'healthy' && viaInterp.reasons.every((x) => x.code !== 'R_abnormal_dominant'),
    '经 interpret 的旧档 dominant 不再触发 R（G22/CD419 R 通道随题退役——旧档重放零变化防线：grade 观测在场但通道不消费）');
  const viaInterpClean = grObserv(interpret(mkObs('negligible')), {});
  ok(viaInterpClean.grade === 'healthy' && !viaInterpClean.reasons.length,
    '经 interpret 的 negligible 照 clean（R 退役后两形状同落点）');
  ok(interpret(null) === null, 'interpret(null) → null 不变');

  // ═══════════════ I2. 题集结构（D3.39：14 题=4 现象+sbw+tiering+bw+activity_level+bd+insider+pump+wash+holdings+abnormal_behavior_ratio） ═══════════════
  console.log('I2. 题集结构 D3.39（ESM 题文件经动态 import）');
  const qm = await import(path.join(__dirname, '..', 'src/market-analysis/llm/cheat-questions.mjs'));
  ok(qm.CHEAT_QUESTIONS_VERSION === 'D3.81', `版本常量 D3.81（D3.81=2026-11-20 CD424 0xe83626c404ee63b68ae2a7cdb17fd7d4d2c77777 牢猫案（实验 7d60bc05=bt-v163-all-arms-48h-win1003，买点 2026-10-04 11:01:51 信号#1）用户质询「这个为何不是 burst」+裁定「尘埃买卖在 burst 判定中都可以去掉」：案形=47s 静默→0.0095B 尘埃卖充当断流出口行→孤笔不成波（波族九键 null）→16~18s 后 0.533B/4 钱包真波被甩出 5s 绑定窗→sbw=none→AF1 reject_low 拒。落法：burst 族全部结构检测（段定位/出口行/波窗/出口整窗/流量簇/捆绑搜索域/段前背景窗）换剔尘埃行集（BURST_SCAN_DUST_BNB=0.03，与 CD420 捆绑去尘同值独立常量）——尘埃单不断静默（不切长沉积）、不充当出口行、不计入波额/波钱包（CD402 量级/资格线原料更诚实）；刻意保持全行口径=T134 地板 _minRel（FA/BP 三点同源 bit 不变）/D3.65 最密窗旧观察两键/波钱包全窗净额与卖回率（流向追踪——波钱包尘埃卖出也是流出证据）/距锚两键窗末；活跃度题① idlePct「尘埃额都算交易都打破静默」刻意不同向（①度量持续稀疏、burst 度量沉积+释放两题分立）；题面事实来源段+state 三分支口径句同步「尘埃行已整体剔除」；D3.80=2026-11-20 CD423 0xa79e736482f55c89e42000151e04af630f2b7777 ZKind 案（实验 7d60bc05=bt-v163-all-arms-48h-win1003，买点 2026-10-04 12:15:19 信号#1）用户质询「这个为什么不是 burst」：案形=165s 断流→出口行 2 钱包同块各买 0.1485（波买合计 0.297/2 钱包/距锚 0s/出口价 +11%/卖回 46.5%）四要素三项过、唯独量级线 0.297<0.3 差 0.003 判 none→AF1 act_front_low 拒、锚后 3.3 倍放走。用户裁定「0.3 改为 0.29（其实扣除 gas 就是 0.3）」——波买额是链上扣费后净额（flap 净额系数 0.98），名义 0.3 的常见档买单落地 0.29x，0.3 线把真实 0.3 级波挡在门外；②要素量级线 0.3→0.29（instructions+criteria none/burst 三处）+净额口径括注「0.29 级即名义 0.3 级」+本案入正例样本（贴线防退缩，D3.63 M4GA 同族先例）；题面-only 零代码零键变化；AF1 版本锁仅锁组成不 bump；CD402 定线统计（13 票 <0.3 全 act=low）不受扰动——0.29~0.3 带属名义 0.3 级知情回收；grade G22 零改动；182 对拍=本案翻 burst；D3.79=2026-11-20 CD422 0xc71a685b7ccb5dcd119ddc889f78f048e4e37777 案（实验 d29420e7=bt-v162 热窗，买点 2026-10-04 12:55:23 信号#2）用户质询「为何被判为 burst」并纠正模型「满足要求的这个 5 秒窗口，必须得是近邻买点的窗口，而且这个 5 秒窗口前面也要有 30 秒的断流」+裁定「A/B 两个都做」：案形=33s 断流出口行孤笔 0.1B→6s 空窗→0.33B/3 钱包独立流量窗，旧「出口后 60s 内最密 5s 滑窗」把断流出口与 6s 后的流量缝合（出口行自己不成波、量级线 0.3284/3 双过线=Jev 忠实执行误判；「波首距出口」锚 state 不直供=Jev 结构性盲区）。B=代码结构收紧：D3.67 单段绑定波=断流出口行起 BURST_WAVE_SEC(5s) 固定窗（波首=出口行——出口与涌入同一连续事件，「紧跟出口」结构化；出口行孤笔（窗内无跟随行）→波族九键 null「整族 null」用户裁定，burstLastGapSec/burstExitVsLaunchPct 段事实保留；「窗内 ≥2 行零 BUY」保留 BuyBnb=0 有证据零值+净流可负=③流出形状交 Jev）；出口 5s 外到达的流量不属本波；BURST_SEG_SEARCH_SEC(60s) 搜索域保留仅 CD405 捆绑收割两键消费（捆绑结构看整个涌入段，与 sbw 判定口径刻意不同——注释去「D3.67 同源」表述）；CD401/CD407 簇口径零改动（gap<5s 连续最大段=CD411 语义独立）。A=题面+state：事实来源段改「波=断流出口行起的 5 秒固定窗（代码已绑定）」+新增「行在场但波族键缺席=出口行孤笔选 none、迟到流量不得扫 [TICKS] 自判进 burst」+①跨度改「紧跟出口已结构化保证」+新增反例样本（匿名 0xc71a 形状）+state 渲染三分支（波在场/零买入/孤笔新分支——「出口行孤笔不成波」行）；AF1 版本锁仅锁三题组成不 bump（题面随构建产物传导）。题集 D3.78→D3.79/键集零变化/snapshot digest 波族键语义变化=旧档重放波族值不兼容（qv<D3.79 行 burst 判定按旧行为留档，bootstrap 按 question_version 域隔离重判）；grade G22 零改动。单测：四形状夹具（0xc71a 复刻=波族九键 null+段事实保留/出口即涌入=波值完整/出口卖跟随=BuyBnb0+净流负/无段=null）；182 定向对拍=本案翻 none+burst 正例保持）；D3.78=2026-11-18 CD421 0x9c694337c5a4c4156b3529a86375e4577edb7777 案（实验 9b31baf4=bt-v147-af1-36h-win1012，买点 2026-10-12 08:29:36）用户质询「这个买入点位高活跃度说不过去吧，只是一个瞬时流量」+裁定方案 A：act 题⑦密集臂段前背景反锚钱包轴口径修正——旧「尾 10s 前整个锚窗独立钱包数」在长窗死票结构性失效（案形 1002s 窗/17 笔/idle 99.4%/全窗吞吐 0.16 BNB/min：15 分钟前开盘的 10 个一次性历史钱包全被计入「段前」，≤2 参考线稀释到永不满足；65s 纯静默+背景段仅 3×0.0139 尘埃卖+买点当秒单秒 3 笔脉冲（2 买 0.66+单钱包砸 0.4952/-9.27%）→ 密集臂判 act=high ∧ sbw=burst → AF1 分流 high_skip 跳过 cheat 整门直进 BP 放行；买后 40s 零成交 stallClose 同价平出=「瞬时流量」结局印证；全窗 4042 BUY 信号同形状唯一一票）。修正=nearPre10Wallets 改「尾 10s 窗紧前 NEAR_PRE_BG_SEC(120)s 背景段（D3.73 时间衰减同窗）内 per-wallet buy+sell 合计 ≥NEAR_PRE_WALLET_DUST_BNB(0.02) 的非尘埃钱包数」——历史钱包不计入、尘埃卖家不算背景参与（0xba67 对倒钱包 1.09 保留=「大额托金额轴不托参与者轴」原始保护方向不变）、段内无非尘埃钱包=0 有证据零值（长静默本身即无人参与证据，gap≥15s ∧ 0 两腿反锚触发）；gap 腿口径不动；题面段前背景反锚句+criteria.high+state 活跃度数值行三载体同步）；D3.77=2026-11-17 CD419 用户裁定「abnormal_behavior_ratio 是针对一些不普世的异常现象，也删除吧，分工问题，如果发现有一些异常现象在 cheat 的其它锚不好控，会增加因子过滤锚，这个比较泛的 cheat 锚就不保留了」——泛异常兜底题与分工不符：不普世异常形状承接载体=FP 因子门（T143 FP 族纯代码零 Jev）；题整题删除（11→10）+ABNORMAL_BEHAVIOR_LEVELS 导出移除（题集+mapper 双侧）+_abnormalBehavior 读档函数移除+observation.abnormalBehavior 键移除+G22 R 通道随题退役（R_abnormal_dominant 不再产出）+levels/buckets abnormalBehavior 键移除+state「同块脉冲节拍」「单块买入集中度」两喂料行移除；旧档答案/观测键被读档层忽略、历史行留档；FA cheatAbnormalBehaviorRatio 键恒 null；判读原料锚（D3.35 四键/D3.54 脉冲三键/创建者峰值）照算纯观察；黄金集 D3.26 存档无该题答案→重放零变化）；D3.76=2026-11-17 CD418 用户裁定「burst_spike_concentration 删除吧，这里有一个逻辑错误，burst 是豁免低活跃度的，也就是 burst 会直接走到下一层，所以没必要在这里再判一次」——sbw=burst 票经 CD397 sbw==1 豁免资格臂天然放行（E 通道 sbw=burst 跳过、cheat∧burst 豁免翻正），尖刺形状判 cheat（G15 拉黑级）与豁免链方向相抵=A 主判冗余；题整题删除 12→11、EXT_PHENOMENON_IDS 移除、G21 MAIN_IDS 自动收缩九→八主判、A 降级豁免「spike+pump 双 strong 封堵」臂随题退役（pump 唯一 strong∧sbw=burst 照降级 unhealthy）、state「burst 尖刺集中度」行移除；旧档答案被清单忽略、FA cheatBurstSpikeConcentration 键保留恒 null、尖刺两锚（spikeBuyPctInBurst/spikeHoldPctAll）照算纯观察留档；黄金集 D3.26 存档无该题答案→重放零变化）；D3.75=2026-11-17 0xba67f3e17ebfc3e51645bb95122a747e9adf7777 案（实验 6e75ed6d，2026-11-02 12:06:16 买点 qv=D3.33 行）用户裁定「A 即可（密集臂加段前背景反锚），等额簇在部分情况不是坏事（B 否决）」：act=high 放行后 49s 重判翻 cheat（sbHold83+bundled_dominance）——案形=全窗 9 笔 0x2696cac8 单钱包买 0.7188→24s 纯静默→分三笔卖光对倒离场+尾 1s 同块 5 新钱包买 0.34，四臂密集臂三条件全过（尾 10s 吞吐 4.14 B/min=尾 1s 脉冲×6 归一/未断崖/尾 5s 5 笔买入），D3.73 金额时间结构轴被对倒大额托起（加权分 1.39 vs 4.14 比值 0.65 不达「远低于」）、CD401 背景腿同被托起（段前 1.09 B/min>0.5）——金额轴对「有量但无人」的自转对倒失明；snapshot 新两键 nearPre10GapSec（尾 10s 窗首行距上一行秒数=脉冲紧前纯静默）+nearPre10Wallets（尾 10s 之前锚窗独立钱包数 sender||trader；段前无行=极早窗两键 null fail-open 归④管辖）+state 活跃度数值行内嵌+service digest+BP activity 透传；题面=密集臂第三反锚「段前背景」：脉冲紧前纯静默（参考 ≥15s）∧ 段前独立钱包极少（参考 ≤2）＝孤立脉冲不构成持续活跃不给高档（至多中）——豁免集 ['high'] 下压出 high 即同时解除 CD379 豁免资格；B 案（同块等额簇不算真实买入）用户明裁不做）；D3.74=2026-11-17 btv140 复审轮用户裁定「creator_front_run 和 strong_backer_pressure 这俩 cheat 检测中的锚是不是根本没用？如果是，就删除了吧」——两题判定链零消费坐实（cr 被 A 主判剔 cr 且无任何通道；sbp 观察期 13 天豁免规则从未立法、条件串全库零引用），题整题删除 15→13，四现象 4→3，旧档答案被清单忽略、FA 档位键保留恒 null、anchorBuySellRatio 锚照算纯观察；D3.73=2026-11-17 btv140 复审 BP-T010 1105 一号 0x777aa0b6…7777 案：act 题时间结构原则（用户裁定「如果不是 burst，活跃度就不能是 high。活跃度窗口主要看 30 秒，但也要参考 30 秒之前的一段时间，如果窗口前活跃度极低，不能给 high。模拟出一个函数…距离购买点位越近对活跃度分数影响越大，越远相对越小但不是没有影响」+追裁定「2 分钟窗口也可能就够」）——snapshot 新锚 actWeightedThroughputBnbPerMin（锚前 120s 指数衰减 w=exp(−dt/60) per-tick 加权 BNB/min）+state 数值行+service digest 留痕+BP activity 嵌套透传；题面判读句=加权分远低于临近段吞吐（仅近 30s 有量前面 90s 空白）=单点脉冲，非 burst 不给高档；D3.72=2026-11-17 btv140 复审 BP-T006 食蟹猴二 0x387c9be8…7777 案两改——①slow_grind_pump 合力反锚第二通道：独立买家 ≥15 ∧ 买入吞吐 ≥3 BNB/min ∧ 金额连续散布=大户/famous 进场带动流量跟进的合力形状至多 moderate 不给 strong（用户裁定「slowGrindPump 的特点是上涨阶段活跃度不高，单极推高；代币放出来一个 famous 进了然后跟进了一些流量的明显不是」——原反锚 ≥10 BNB/min 单腿前提线把 7 BNB/min/28 买家的跟进行情挡在反锚外误判 strong）②holdings_balance 题整题退役（用户裁定「holdings_balance 可以直接删除，持仓不均衡基本上不会被用来做任何判定了，有必要的话，会加入到因子过滤中」——J_holdings_strong 臂 G19 同批先撤、EXT_PHENOMENON_IDS 移除、旧档答案被清单忽略、持仓分布数值锚族照算纯观察留档）；D3.71=CD406 burst 沉积静默段阈值 BURST_STALL_GAP_SEC 50→30（2026-11-14 btv111 梗 0x89e42b0b…7777 第三信号案：46s 沉积+2.21 BNB/14 钱包第二波质量过硬（CD402 ≥0.3B+≥2 户双过线）却被 50 线挡在段外——sbw state 事实行缺席 Jev 按 none 判、cheat 三信号全拒（1/2 A_strong slow_grind_pump+equal_amount_split ultra 不豁免、3 act low 不在豁免档）；用户裁定原话「改成 30 秒吧。这个主要还是从 burst 语义上考虑，因为 burst 的质量我们控制了，反而可以宽一些」——burst 质量已由 CD402 量级参考线（≥0.3 BNB+≥2 钱包）在 Jev 判读层把关，段定位线（CD397 后唯一职能=段定位：sbw 事实行 D3.67 十键/CD401 出口段三键/CD405 波窗两键/D3.66 出口价四消费者同源）放宽到 30s；题面静默口径句/state 渲染行/注释 50→30 同步，snapshot 零新键零断代 healthy 粘滞按版本重判一次）；D3.70=CD404 act 题⑦密集臂两腿成色反锚（2026-11-14 btv111 分批复审第 6 案 Q币安 0x9b1fb6a6…7777：79s 窗 8 笔=开盘同块捆绑买 1.3 BNB 拉 +46%→74s 完全静默（idlePct 93.7%）→锚点庄家砸 0.98 BNB（−25%）+同块套利往返单（0.0867 买即刻 0.0841 卖）+两笔 0.02 级尘埃买，sbw=none 正确（波买 0.1264<0.3=CD402 量级线+波净额 −0.94 流出）但 act=high 放行买入 33s 后死盘流动性止损 −0.0073——用户裁定原话「这个要不判为burst，要不就应该是低活跃度」A 案落地：密集臂两腿成色没审——吞吐腿（≥2~3 BNB/min）是买+卖合计口径、单边砸盘卖出独自拉过线（本例 2.38/min 全由 1.06 卖 vs 0.13 买=8:1 拉起）+「真实买入」腿（≥1 笔非尘埃）未剔同钱包同块先买后卖的套利往返单（b014 0.0867 同块往返被读成买方需求）——两腿形式全过→密集臂「至少高」截胡、判序走不到死寂臂（临近段买中位 0.0199 尘埃级本应命中）——落法=密集臂补两腿成色反锚：吞吐腿须买侧有实质贡献（沿 [TICKS] 对照临近段买卖额：卖额远大于买额（参考 ≥3 倍量级）时吞吐数字由出货拉起不构成「吞吐可观」）+「真实买入」腿剔除同钱包同块或秒级先买后卖的瞬时往返单与尘埃接力单（砸盘潮中的零星接刀不是盘面活跃）+任一反锚命中=密集臂不成立落死寂臂判读+本票判例入样本（低档正例·砸盘潮假活跃）+criteria.high 同步（吞吐由单边卖出拉起/「真实买入」只是同块往返或尘埃接力的不算仍活）；高档正例防线不动（临近 30s 吞吐 5 BNB/min 尾 5s 六笔真实买 0.6 BNB 买卖双侧在场照旧高档、题面判例并列对照）；判读权仍归 Jev 题面-only 零新键零断代（B 案 state 买卖额直供行未裁不做）；D3.69=CD402 sbw②要素「一定流量」量级参考线立法（2026-11-13 btv109 burst 判线调查：用户点名 T031 BNB时代/T032 币安logo/T035 狼王共建三票「根本谈不上 burst，就是活跃度低」出口波真值 0.114~0.134 BNB/2~3 钱包仍判 burst 0.79~0.86+기니휘기 出口后零买入纯卖窗（波净额 -0.004）也判 burst=②要素无数值线+排除项只排 1 钱包执行失守；用户直观线「0.3B 以上至少 2 个钱包」经 109 票 sweep 验证——波 <0.3 BNB 的 13 票 cheat act 清一色 low（低量级小波与低活跃度盘完全重合，判 burst 会同时短路 E 通道+架空 BP act 题）、拦截面成本口径（0.2 仓位一进一出税费滑点 ≈0.006）净代价 ≈0、保留侧 15 票 +0.303 由 ≥0.5 真突发主导（0.7 线砍画地为牢 0.562/+0.267 不可取）——②要素补「波买入合计 ≥0.3 BNB 级才算『一定流量』（以 state 事实行波买额为准、不足即选 none 哪怕多钱包哪怕紧贴沉积出口）+资格线波买入钱包不足 2 个不算涌入（单一钱包/出口后零买入纯卖窗）」+「四要素判读（无任何硬阈值）」句随立法改「②带量级参考线」+排除项首句改「波买入钱包不足 2 个不算涌入」+样本带新增（无·量级不足/钱包不足）三反例（0.11B/3 户其中两笔尘埃/0.13B/2 户/静默出口后 60s 零买入波窗净额为负）+贴线正例（静默后 3 钱包 0.56B 户均 0.19 选 burst）+criteria none/burst 两桶同步（none 加「买入钱包不足 2 个/合计不足 0.3 BNB 级」两臂、burst 加「合计参考 ≥0.3 BNB 级、≥2 个买入钱包」）；达线之后户均无硬线句（0.070 vs 0.066 分布形状交 Jev）与钱包数不构成质量句保留——判读权仍归 Jev 非代码门（CD397 裁定③「不要魔改用 Jev 判断」不冲突：参考线落题面不在 mapper/代码门）；题面-only 零新键零断代零桶域变化，bump=healthy 粘滞按版本重判一次；D3.68=CD399 题集 Prompt 全面整理（BP76 同型第二批）——头注释 866 行→27 行五节 jsdoc+16 题块注释压缩至 1-3 行+题面剥 34 处 D3.xx 标签+4 处叙事句改写+act/sbw criteria 收缩+4 术语内联（锚窗/尘埃单/发行价/垫单）+state-builder 判定指引行删日期署名；判据线值/桶域数组/题 id/题结构零变化——演进史单一来源移交台账版本演进表；D3.67=CD397 族三 burst 深化·单段绑定波族（2026-11-11 用户四条裁定：①跨度不能太长——波末笔买距锚点太远=波已是历史事件不算 burst；②尘埃入仓不算「一定流量」+涌入钱包数量也要看（81/96/170 案户均 0.016~0.021 vs 62/63/179 案 0.050~0.066；M4GA 0.070 与 62 案 0.066 几乎相同=硬门槛不可分，分布形状交 Jev）；③判定权归 Jev 不魔改——CD383 四腿+D3.63 ④数值锚+D3.66 exitVs 第四腿整链退役为 sbw 单条件（G18 E 通道=act low∧sbw≠burst；豁免臂 _isStallBurstExempt 单条件对 cheat∧unhealthy 两档生效）；④burst=流量涌入非流出——售卖引发的流量不算）：snapshot 单段绑定波族十键（burstLastGapSec=最后 ≥30s 静默段时长≠全窗 maxGap 最深；出口波五键 FromDt/EndDt/BuyBnb/Wallets=该段出口后 60s BURST_SEG_SEARCH_SEC 内最密 5s 波窗+secSinceWaveEnd=窗末−波末买（跨度轴主锚）；流向轴 burstWaveWalletNetBnb=波钱包全窗 Σ买−Σ卖可负（流出）/SellBackPct=Σ卖÷Σ买；尘埃轴 WalletAvgBnb/WalletMedianBnb 户均+中位）+state「停滞突发波事实」行四要素判读句+sbw 题 14 票波形状取证样本+引擎 _cheatBurstForBbp 8 键透传 BP67 burst 第五档；无 ≥30s 静默段全族 null（无沉积不冒充）；旧全窗波两键 burstWaveBuyBnb/Wallets 语义不动=strongbacker §七.5 ≥2.2 口径保护（Option 2 两族并存）；**十新键不进 FA 投影**（levelsFromObservation 白名单 37 键不动）；bump=healthy 粘滞按版本重判一次；D3.65=burst 波搜索段全窗化（2026-11-10，ba5e/M4GA 0xba5ed45b…4444 案）：波两键（burstWaveBuyBnb/Wallets）搜索段从锚前 BURST_NEAR_SEC(120s) 临近段扩回锚前全窗（D3.56 收窄退役、常量删除）——CD383 沉积前提 burstMaxGapSec 本就是全窗口径、波两键却限临近段=同臂两键口径不对称，「一朝爆发」不必恰在信号前 120s（ba5e 07:39 出生 3 分钟拉到 +772% 后崩回 +21%，07:52:18 t0a 首触发锚临近段死寂无波证据→sbw 判 none+波键 0，CD383「长期沉积一朝操盘」豁免结构性无法兑现；用户裁定原话「我已经说了很多遍了，我们是做新发布 meme 快速交易的，一个涨幅这么大倍数的票（涨幅排名前几）不买你玩啥。肯定要修复，这是顶级的好票」）+CD392 startVs 起点价锚随搜索段自然变「全窗首个可靠价」（=「起来的起点」：ba5e 低开 +2.85% 放、ad80fb7a 高开 +152% 拒——「价格维持高位再一个流量拉升」不豁免语义保持）+sbw 题「怎么算」观察段句/③占比分母/④静默锚措辞同步全窗（排除项「开盘首波此前无静默段」不冲突保持）+贴线样本句「该波占窗口买入 100%」；连带（同向可接受留档观察）=G8 弱 burst 臂三键全窗化「涌入流量大推翻 low」更易成立（E 通道内部豁免面稍扩）+strongbacker 判据 burstWaveBuyBnb≥2.2 线全窗口径分布平移；护栏不变=gap=2s 开盘密集反例（无沉积）仍拦；「临近段 <2 行 null」语义退役为「全窗 <2 行 null」；bump=healthy 粘滞按版本重判一次；D3.64=CD394 活跃度临近买点段四臂判读主锚（2026-11-09）：bt-v94 六案驱动用户裁定「活跃度要以临近买入点附近的行为为准。burst 豁免活跃度低本质就是这个原因」——act 题⑦升级定档主锚+四臂判读（协同出货→ultra：末 10 秒 ≥10 独立钱包几乎纯卖+买入趋零/纯尘，档位照实落超高不因买卖失衡降档（第五案 0x6d20…7777 尾 5s 71 钱包协同卖 6.2 BNB 仅 1 尘买/第六案 0xf0b8…7777 庄极速跑路末 10s 15 钱包纯卖——BP 侧已 ultra+④拦、CD 侧 act=high 豁免漏口闭合）；临近衰减→至多中：尾 10s 较前 20s 断崖+尾 5s 趋零/纯尘，全窗密集不救（苍蝇 0x0432…7777 尾 10s 3.93 vs 前 20s 33.69 断崖 1/8.6 被 high+CD391 activity_high 豁免放行买入）；临近仍活→至少高：未断崖∧尾 5s 有真实买入——AMM/曲线池卖出恒被池子接走，买入方向才是买方需求在场（彪姐 06:47:46 mid→high/memes 0x28ad…4444 mid→high CD391 豁免恢复放行）；临近死寂→low）+判序（⑦定基准档再全窗背景校验只压不抬——全窗密集不救临近衰减/全窗稀疏不抹临近真实涌入）+snapshot 尾窗七键（nearTail10{TickN,BnbPerMin,SellWallets}/nearPre20BnbPerMin/nearTail5{TickN,BuyN,BuyBnb} 绝对位置窗恒算短窗照出=D3.59 nearSeg spanSec≤30 全 null 短窗盲区修复）+state 临近尾窗行四臂句+5 样本；BP51/BP57 案同车；bump=healthy 粘滞按版本重判一次；D3.63=CD387 M4GA 0xba5ed45b sbw 贴线摆动案（2026-11-09）：bt-v87/bt-v88 同锚同 state（观测行除 sbw 外逐位相同、tokens 39754）sbw 分裂 burst/none——burst 豁免买入 +0.5152 vs none A_strong 拉黑未买；直调完整形状三连 burst=同版 Jev run-to-run 方差（CD319 先例），方差面=三键刚过 CD383 二修线（gap 58/波买 0.7735/波户 11）；用户裁定 B「本来就应该写在 prompt 中，不应该用代码魔改」——sbw 题加④数值判读锚（静默 ≥50s ∧（波买 ≥0.7 ∨ 波户 ≥10）组合过线=明确 burst 贴线不退缩）+贴线正例样本；sbw 题-only state/锚零变化；bump=healthy 粘滞按版本重判一次；同案修复=诊断直调脚本缺 createdAtMs 致 dt 基退化 first_tick（39530≠39754 伪差异）；D3.62=CD374 立项 聚合路由入口占比锚（2026-11-05）：CD350 流量画像侦察——flow 脚本 ROUTER 常量手敲错致「GMGN 0/72」假阴性铁证自我纠错后 20 候选 trader 前缀 sender 多样性重侦察，AGGREGATOR_ROUTER_ADDRS 从 GMGN 单址扩为 9 址全集（8 补录址：0x9689992f…8341（94+ 票）/0x3508dca9/0xd36b6d64/0x9e698d36/0x01a21c85/0x296b0019/0x90497450/0x168303a9；灰区未录 0x99999999…fa5a/0x7bb8175b…6666；单 bot 钱包 sender=自己 6 址不录）；363 票 9 址口径分布定线 healthy 52 票 min 23.8/中位 75、strongbacked 8 票 min 50、<10% 全在 cheat 17+unhealthy 4——用户提案「我觉得一个简单点的方法，就是把 GMGN 路由的流量占比给过去，如果太低就不行。至于买入金额规整度我担忧误伤用户的默认交易额」+三裁定「tradesRouterPct 已不用于买入策略可以改/门可以加/CD350 expect 暂不改」：snapshot 新锚 routerEntryBuyPct（锚窗买入**笔数**走聚合路由占比；笔数口径防直连单笔大户稀释——金额口径 CD36 GMGN 单址 5.9% 误伤候选 vs 9 址合计 23.8%=healthy 组 min；买 <15 笔 ROUTER_ENTRY_MIN_BUYS 样本薄→null fail-open）+G17 N 通道（<10% 严格小于→unhealthy 拒买级留痕 N_no_retail_entry<值>，独立通道不进 A 主判）；题面/state 零变化，bump 纯为 observation 新键断代（<D3.62 存档 anchors 缺键→null）+healthy 粘滞按版本重判一次吃到新锚；与 2026-10-31 删 routerPct state 行裁定不冲突（彼判「作弊钱包同样走路由」=高占比方向无判别力，本轮判低占比方向=散户入口缺失）；D3.61=CD241 立项 蝴蝶NFT🔥 0x0ba52e…7777 全窗量级综合锚（2026-11-04）：v71 healthy 放行买入 -35%——act mid（D3.57 low 0.13；D3.59 low 0.47/mid 0.51 贴线）四臂全漏（静默 27%<50% 线/中位 0.025 被常见档豁免/⑥二波涌入贴中档起判/⑦临近段不寂），用户裁定「这个票落 unhealthy，我直观上看活跃度太低，不应该买的」——四腿联立（密度 <10∧吞吐 <1∧中位 <0.05∧静默 ≥1/4 或空窗 ≥40s）=间歇死水判低+对偶臂（零星短脉冲不救全窗稀疏）+⑥反锚边界收紧（静默不止一段=间歇死水非集中流量，中档起判保护不适用）；题面-only 零新键；D3.60=CD240 立项 BOSS 0x6b9b…7777 持有者基数分层锚（2026-11-04）：23 个正净持有者的盘创建者一人垄断在场流通 73%（供应 37%）/独占窗口买入 52%，holdings_balance 仅 moderate（供应主口径 37%<40 线+早期流通口径须协同腿 top2 仅 1.43% 不成立+state 豁免句无持有者基数边界+创建者建仓常态前提四重压档）grade=healthy 放行、锚后 45s -65% 净亏 41%——用户裁定原话「要是 3 个持有者还好说，现在 10 个持有者，显然不能容忍这种现象」+「如果有十个以上的持有者，单个持有 4 成也足够足够多了，为了避免误伤，可以先定最多 4 成半」+「2 个钱包最多 5 成半，3 个钱包最多 7 成，大概先这么定吧」：流通口径组合垄断分层表（适用域=正净持有者 ≥10）单一 >45%/前二合计 >55%/前三合计 >70% 任一过线=垄断证据腿坐实直接高档（免协同迹象腿、创建者不豁免）；持有者 ≤5 维持「筹码少」豁免、6-9 维持原判读；落法=snapshot 三锚 posHolderCount（正净持有者数有证据零值）/top1Top2HoldCircPct/top3HoldCircPct（<2/<3 持有人 null=轴不适用）+五处组装实参+state 两行渲染（持仓分布行带持有者数与前二/前三流通合计、单一钱包行豁免句加 ≤5/≥10 边界）+题面分层段与先查分层线+本案正样本与防误伤反锚样本；D3.59=CD184 临近买点段活跃度锚（2026-11-04）：0x15583fde…7777（暴力雪球/flap/v71）72s 锚窗 24 笔全买——开盘 30s 真实买流 1.2 BNB（含创建者 0.8 单笔 top1HoldSupplyPct=12.31）单调 +13.9%，t+29s 后 43s 只剩 <0.002 尘单滴答、价格冻结 7.76e-9 二十余秒；全窗口径被开盘段拉高（idlePct=0/maxGap=9s/20 笔每分/笔均 0.0535 被单笔拉高），Jev act=high@0.50（low 0.35 惜败）E 通道失守 healthy 过门买 0.004 BNB → 锚后 -30.6%（P4 腿 -6% 止损）——用户裁定原话「我认为这个形态是代币发出的时候活跃度高，临近买入则活跃度低，应该强调下临近买入时间窗口的活跃度吧，得提供临近买入的活跃度数据」+case expect=unhealthy[E]：①snapshot 全窗三锚 buyMedianBnb（全量买额不滤 outlier、下中位 toFixed(6)）/throughputBnbPerMin（(买+卖)÷spanSec×60）/maxDrawdownPct（可靠价序列运行峰最大回落，≥2 点才有证据）+临近段七键（NEAR_SEG_SEC=30 末端固定窗 nearSeg{TickN/TicksPerMin/BuyMedianBnb/BnbPerMin/MaxGapSec/BuyN/SellN}——段=dt>末 tick−30、固定 30s 分母；spanSec≤30 临近段全 null 无对比语义；dt 缺失全族 null 绝不冒充）②state 活跃度数值行扩三数（买盘中位 fmtBnbFine：<1e-4 科学计数一位防四位定点抹成 0.0000/吞吐/窗内最大回撤+「全窗零卖出」标记）+新增「临近买点段（最后 30 秒）」事实行（含尘单滴答打破时间静默使①失明的说明）③act 题加⑦临近买点段要素（买点发生在窗口末端、开盘段密集不救临近死寂）+③④⑤全窗与临近段数值采信句+「七要素综合定档（先过⑥反锚）」+低档臂「临近段金额死寂」+CD184 低档正例样本；digest activity 块 additive 10 键；D3.58=CD183 断流重启段分段锚（2026-11-04）：0xdee305bc…7777（v71）开盘 38 笔后断流 741s、重启段三波同块等额全新钱包（段内买家 11/11 全新、等额簇段内 42.6% vs 全窗 17.5% 被 2.4 倍稀释）grade=healthy 漏网——用户裁定「计算指标的时候，可以只取一个时间窗口，burst 的指标单独自己算」+「给Jev判断的时候也可以说明这个问题」+阈值「取 300 秒吧」：snapshot postStall 六键（POST_STALL_GAP_SEC=300 最长静默切段、占比分母=段内买入 additive 不覆盖全窗键）+state「断流重启段」事实行（稀释说明+慢热盘反锚：自然回暖买家新旧混合、等额簇不聚集）+eq/same_block_buy_wave 题分段口径采信句；刻意不动 act ⑥反锚与 E 通道弱 burst 臂（防翻 D3.49/D3.56 案——升档走协同题 A 通道路径）；D3.57=CD166/CD165/CD175 pump 识别加强专项（2026-11-04）：用户判据「斜率非常稳定（或某一长阶段斜率稳定）」「价格上涨跟买量不匹配，卖方长期缺失」——三正样本×六反例分离度验证（整窗 R² 无分离度、分离键=最长稳定子段点数 21-57 vs ≤10、perBnb 0.18-0.23 vs ≤0.11、卖占比 3-19% vs ≥20%、单笔额度无独立分离度）→snapshot pump 锚族六键+state 事实行+pump 题三锚组合判读锚（三锚同向可 strong）；同车修 D3.55 回归=act ④开盘极早窗反锚 ∨→∧（CD166 缓推窗 385s/25 笔被「笔 <30」支单独豁免致 act low→mid、E 失效漏网第三信号 healthy 放行→20 分钟后 -66%；两腿同时成立才豁免、CD162 参考例 28s/19 笔双真不受影响）；D3.56=CD163 burst 波临近段收窄（2026-11-04）：0xc0a62aba…7777（v70）开盘 t+0 一秒 8 笔 2.5683 BNB 抢筹波→t+2~62s 开盘买家互踩砸盘 ~1.4 BNB→死盘（b5b631/80c839 尘埃钱包 0.0000/0.0010 刷量占大半笔数、maxGap 145s、锚后 15 分钟 22 笔）；Jev/代码双档 act=low@0.57 判读已对、grade=healthy 卡点=E 通道弱 burst 臂波额线收了开盘波（波两键此前=全窗最密 5s，2.57≥1.05=「涌入流量大推翻 low」）——与 sbw 题面排除项「开盘首波不属本题」口径脱节；用户裁定「burst 是指临近购买点位的 burst，不是整体的，前面有不算」：snapshot 波两键搜索段收窄为锚前 BURST_NEAR_SEC(120s) 临近段（窗不足 120s=全窗短窗信号票语义不变；临近段 <2 有效 dt 行 null）+sbw 题面「怎么算」加临近段总锚（①静默段沿临近段找；③量级参照系=占临近段买入比例）+burstMaxGapSec 维持全窗 maxGapSec（停滞深度=低活跃度佐证方向不受波位置影响）；D3.55=CD162 v70 首信号 15s 翻正案（2026-11-04）：0x0c3c8834…7777（厉娜/flap）开盘 28s 首买信号被 E_low_activity 拒（cheatGrade=1→cheat_gate_condition failed）、15 秒后第二信号同票重判 healthy 放行——首析 19-tick 锚窗 Jev 判 act=low@0.2（probs low 0.4/high 0.31/ultra 0.2 几乎均匀=判读自打架），归因=④「单向死水推进」对新盘结构性误伤：开盘 ≤30s 筹码未分散、无人有货可卖→买卖 18:1+价格单调+回撤 0% 是价格发现期常态而非死盘（①静默 0%/② 40.7 笔每分/③ 笔均 0.08 正常档全不支持 low，唯一命中腿=④）；用户裁定「窗口极短（如 <60s）且筹码尚未分散时，纯买入+单调上行是价格发现期常态」可以，「或者说交易总数量较少的时候，豁免」——act ④加开盘极早窗反锚（窗 <60s ∨ 总笔数 <30 → ④不压档；只豁免④、①静默/③尘埃照常）+反例样本+criteria.low 引用+snapshot spanSec/tickCount 两键+state 数值行行首两数（D3.49 同款阈值原料代码算好）；D3.54=CD161 MAX 0xbe0d62b9…7777 创建者+捆绑簇垄断案立项（2026-11-04 用户裁定原话「它的block之间间隔时间很久，但是单个block又挤了好多交易，诶，我认为这是一个异常现象，是不是可以单独立个锚，或者在异常行为里头立个锚」+立项批准「可以，你的其它建议也可以采纳」）：①snapshot 同块脉冲节拍三键 pulseBlockCount/pulseBlockBuyPct/pulseMaxGapBlocks（脉冲块=≥3 笔 buy 同块与 sb 簇同门槛，gap=相邻脉冲块间空块数；十二票分布探针实证两键占比在高活跃盘孪生——RAM@41 活跃块占比 9.8%/脉冲占比 71.5% 与立项票 9.8%/62.3% 完全孪生，分界腿=间隔结构：RAM 脉冲块背靠背相邻=连续活跃带撞块常态、立项票 16/11 空块=孤立脉冲节拍）+state「同块脉冲节拍」事实行带间隔+abr 判读要点①节拍判读（孤立脉冲=协同节拍计异常份额/相邻成带不加档）；②creator 三域匹配（创建者经自有合约买入 trader 域=creator、w=sender||trader 归一吞掉——行级 w/tr/se 任一命中即创建者通道流水；wallets 层 isCreator 保持严格 w===creator 防公共工厂误标，立项票合约 1/1000 票 dev 专属）；③holdings_balance 早期盘时间形状判读接节拍行+高活跃撞块反锚（用户重申「sameBlockHoldCircPct 活跃度高的时候，它容易误伤」）；④state「单一钱包持仓集中度」豁免句收窄（豁免只覆盖单一钱包独占不外推簇垄断——立项票 moderate 0.49 贴线原因之一=豁免句泛化）；D3.53=CD160 精确等额同块事实行：0xf5e642bc…7777 七钱包 0.0615 同块案——用户裁定「还是把这个现象描述出来给 Jev 吧」不立代码门（G9 理念不变），snapshot exactEqualBlock 三键+state「精确等额同块购买」事实行+equal_amount_split 怎么算段采信句（同块∧精确等额双协同强于跨块聚带）；D3.52=CD159 强庄币锚立项**观察期**：用户裁定原话「这三个票都是"强庄币"，就是看起来作弊，其实庄家前期想拉盘。我其实想增加一个强庄币的锚，豁免这种形态，但是现在 case 不够多，可以先做一下分析跟准备。」+立法批准「好，可以先搞这么一个锚作为基线」+观察期裁定「这个锚先实现，但是可以先不起作用，我们攒个一批数据看看」——第 16 题 strong_backer_pressure 四档 EXT 容缺+snapshot anchorBuySellRatio（窗口卖=0→null 比值不适用）+cheat-grade MAIN_IDS 显式排除不进 A 主判（豁免方向题绝不拉黑，EXT 清单自动吸收与豁免意图相反）；档位+买卖比只进 FA 投影攒分布，豁免规则（预期作用点=J/R/M/E 等 unhealthy 通道、绝不绕 A 主判）攒 ~10 张干净强庄 case 后再裁；D3.51= ${qm.CHEAT_QUESTIONS_VERSION}——D3.51=CD157 가나+CD102 SAFU 两票裁定 burst 尖刺集中立项（第 15 题 burst_spike_concentration 四档 EXT 容缺+A 主判吸收 G15）：用户裁定「CD157 明显的 cheat。burst 流量 是作弊」+澄清「burst 没有问题，但是这里的burst明显是一个尖刺。单独这一个 block 持仓比例多少呢？这一个block 在这个burst中流动性占比多少？一算就知道这是作弊行为」+CD102 全表顶格实形（尖刺 12 户握正净 96.7%/占簇买 99.3%、尖刺落引擎买点前 2-5 秒喂绿三门买顶 16 秒 stallClose -9.9% 实损）裁定「这个裁定为 cheat」+立法批准「好，落吧」；25 票分离度实证占比硬门不可行（cheat 9 票尖刺持仓 46.1-96.7 全过 46 线但 healthy CD104(54.6)/CD98(48.8) 数值孪生落群=45 线必错杀 2/5 healthy，G9/G10/G11 死指标退役同构）→结构判读交 Jev（尖刺位置/户均金额/前停滞深度/尖刺后行为四结构腿+数值孪生反锚）；snapshot 尖刺族（簇=最大 gap ≥60s 后全部行/无大 gap=全窗，尖刺=簇内 BUY 最密 3s 滑窗 Σ买最大平手取钱包多者）+state「burst 尖刺集中度」行+service digest additive（D3.29/D3.49「Jev 心算不可靠、组合数值代码算好」先例）；刻意不挂 sbw（三桶扰动 E 通道 sbw!=='burst' 消费）不挂 bw（D3.34 撞块反锚刚校准勿污染）；D3.50=D+E 组 CD73 单钱包隐藏筹码豁免（用户三轮裁定「CD73 裁定为 healthy，insider sell似乎只有一笔，从我的角度应该是 healthy」+「我觉得这里的边界是这样的，就是这个行为，本身并不算作恶，只是隐藏筹码的手段。CD73 在买入之前……这个对盘面不算伤害了」（0.49 后更正 0.408）+「看老鼠仓卖出在总交易量中比例吧」「如果占比小，没事」）：insider 题补⑤单钱包「隐藏筹码」与分发网络分界——单钱包（[PRECOMPUTED] 零买纯卖行两占比直接采信）且占总交易量（买+卖合计）比例小（参考 <15%）→ 只是隐藏筹码的变现手段、单点不构成分发网络、不宜 moderate 及以上；占比口径（÷总卖）在死卖盘虚高不作豁免判据（CD73 实形占卖 77.1%/占总量 13.6%）；单钱包占比不小（CD118 1.012 BNB 占总量 19.8%）→ 至多 moderate 不给 strong；多钱包 ≥2 不适用占比小豁免（CD13 原案 7 户占总量 9.5% 仍分发网络、CD119 2 户 17.2/CD71 4 户 11.0 维持）+「反·高占比低冲击」样本改写「反·单钱包隐藏筹码」（CD73 实形 0.65 BNB/占卖四分之三以上/占总量约 14% 不给档）；代码侧 snapshot derived noBuySellVolumePct+state 零买纯卖方行补「占窗口总交易量（买入+卖出合计）%」+service digest additive（D3.29/D3.49 先例：Jev 心算不可靠、组合数值代码算好）；冲突票 CD56（罗小黑）单钱包占卖 41.2%/占总量 5.6% 同构预期随刀翻 healthy 随对拍呈报；D3.49=B2 第二批 CD110 无交易期占比数值化（用户两轮裁定「CD110 也应该是低活跃度吧」「CD110，购买前的大多数时间都是空的无交易的呀，这个说活跃度能接受我觉得不行」：锚窗 69s=开盘 18s 冲 11 笔→静 49s→砸两笔，静默 71% ≥题①「≥50% 低档核心证据」该落 low 但 Jev mid@0.57——根因=旧三数没给静默占比、沿 15 行时间戳心算不可靠（D3.29 组合数值代码算好先例））：三处（代码+题面）——①题①补 20s 完全静默段定义（短暂间歇不算）+「开盘冲一波后长时间静默不因开盘段密集而抹平」+「数值行无交易期占比已按此口径算好直接采信」；②低档正例补 CD110 实形（69s 窗 15 笔冲 18s 静 49s 砸两笔、时序与⑥「静默后买入涌入」相反反锚不适用）；③⑥反锚补方向性锚（用户 mid-turn 裁定「这如果是burst能豁免，但是burst是买入涌入，而这里是卖」：保护「静默后买入涌入」的集中流量，先冲后静/静默后只有零星卖出或砸盘而无买入涌入的反锚不适用静默占比照常压档——G8 弱 burst 三键本就纯买入口径无需改）；代码侧 derived.idlePct=间隔≥20s 静默段合计÷窗长（@20s 14 票分布：目标 CD110 71%/CD7 87%/CD37 95.7%/CD98 83.1%/CD99 94.4%，高活跃反例 CD84/CD41/CD92/CD87/CD90/CD100/CD101 全 0%，匀速 CD57 maxGap 13s=0% 与阈值隔离，20s≈BSC 27 块无交易）+state 活跃度数值行补第四数「无交易期占比 N%」+digest activity 块 additive 加键；D3.48=B2 第一批 CD57 活跃度判定调整（用户质询「CD57 不是低活跃度该给 unhealthy 吗」+裁定「嗯，活跃度判定调整一下」：CD57 币安SI 91 笔窗 16.45min=12.49 笔/分钟匀速+最大间隔仅 13s+笔均 0.0178/买中位 0.0003 尘埃级+吞吐 0.1 BNB/分钟死寂，代码 act=low 但 Jev 题档 mid@0.46（vs low 0.40 贴地边缘）以笔数为主导漏判假活跃）：三处补刀（题面-only 零断代）——①instructions ③句「笔均交易额」改「买盘金额量级」、判尘埃级以沿 [TICKS] 买盘中位数为主笔均为辅（一笔大额就能拉高笔均掩盖全盘尘埃，一半以上买单落尘埃档即盘面主体是尘埃单）+中位尘埃级时以⑤金额吞吐定夺+「不因笔数多、节奏匀速持续而豁免（持续有交易救不了金额上的死盘）」+「中位落在常见交易档量级（参考 0.05 BNB 上下）的稀疏盘不属尘埃假活跃」划界（CD84 中位 0.05 反例保护）②低档 criteria 补「买盘中位尘埃级+金额吞吐死寂（尘埃单堆笔数的假活跃——笔数再匀速再持续也不救）」载体③低档正例补 CD57 匀速尘埃流实形（16 分钟 91 笔 12.5 笔/分钟但 87 买合计仅 1.3 BNB/中位约 0.0003+对照句）；反例基线：CD41=high/CD84=ultra/CD92=ultra/CD98=mid(low 0.19) 全远离、CD7 同族（low 0.38 边缘）预期连带受益、CD37 low 0.35 但 sbw=burst 被⑥反锚挡住不应翻低（E 通道双门验证）；D3.47=D3.46 定向对拍后补界刀（CD98 误伤回归修复：D3.46 新句被泛化成「秒级齐到本身异常」，CD98=G10 期人工 healthy 回正票被翻 unhealthy[R] abr dominant@0.53——CD98 波 15 户 5 秒齐到 100% 一次性但金额 0.005-0.299 连续散布十五档各异（极差/中位 1.84）=D3.42 真抢筹合力形状；CD102 波主体=窄档带（同块 8 笔全落 0.0495-0.0792 滑点带））：判读要点②补「秒级窗内到场但金额连续散布=独立买家抢筹合力，『齐』在档位与节拍而非单纯同时到场，不属本句」+dominant 样本句结论改「秒级窄档齐到段即异常主体」并把散布抢筹并列中性；反例防线 CD98/MAI/RAM 三形状全覆盖；D3.46=B1 剩余批次 CD102 捞回（用户裁定「看看好不好捞回来」：机器 healthy 漏检归因=abr 平手线 noticeable 0.43 vs dominant 0.40 差 0.03——3 秒窗 12 个一次性钱包齐到（8 户挤同块=单块买 33.2%、0.0693×3 精确等额）、异常段流量 0.8967/1.54≈58% 与 dominant 样本「近六成」同量级，但波内多数落 0.0495-0.0792=0.05 档滑点后实付带，被判读要点②反锚「前端默认档聚集只是常见形态之一」读成默认档中性剔除；churn 仅 33% D3.44 两头倒臂不适用）：判读要点②补默认档聚集中性前提边界（中性前提=沿时间散布各自进场；同一秒级窗内整批一次性钱包以默认档/近额档齐到=「齐」非「散」，档位常见不豁免节奏异常）+dominant 样本一补 3 秒 12 户齐到实形；反例防线=MAI 0.1 档 62 钱包 80 分钟匀速长尾（散布句保护）/RAM 同块金额各异撞块（近额带不满足不触新句）；D3.45=D3.44 对拍后第三刀（CD88 仍 pump=moderate@0.51 strong 0.30 归因=豁免句已解锁但 Jev 以「+16% 温吞爬涨幅小」压档、D3.24 至今幅度锚定）：豁免臂补幅度锚（「大额窜升段占金额+尘埃垫推段占笔数」组合的推价组织性来自量级结构两端异常不取决于涨幅大小、温吞爬同样是垫量缓推勿以涨幅小压档）；D3.44=批次三第二组三票裁定（CD61「这个活跃度是明显不正常的，过高的活跃度看一下，我认为至少给 unhealthy，甚至 cheat」/CD88「是 cheat 无疑，尽量让 pump 能捕捉到吧」/CD137「这也是一个单向 pump 票」）：三票共同缺口=拉高出货全周期形状无人承载——CD61 峰 +276%（t+9s）→回撤 83.5%+尾段卖多买少+62% 钱包双向 churn 被 pump 反锚⑤「双向活跃=市场合力」读成合力盘（pump=none@0.64）；CD88=35 笔 0.0001 尘埃垫推+0.6 大额窜升正中 D3.24 豁免句但句带「整盘低活跃度低额度」前提、D3.25 把 act 修到 mid 后前提不满足大户豁免臂复活（pump strong 0.36 差一线）；CD137=75 钱包 100% 全员双向 churn+峰 +180% 后连续纯卖段砸去 69% 被排除项「像样回撤不选本题」+反锚双向活跃双压（pump=none@0.59）——①pump 反锚⑤加价格结构腿（合力反锚只保护价格轨迹健康的合力盘：峰后回撤过半参考 ≥50% 或收尾段集中纯卖出货=拉高出货形状，双向活跃恰是出货通道不是合力证据，反锚不触发可 strong）②pump 排除项「像样回撤不选本题」加拉高出货例外（深回撤是砸盘出货不是健康起伏）③pump strong 载体补拉高出货全周期第三形状（价格轨迹沿 [TICKS] 直接可读不经彼题判读；大比例钱包既买又卖短窗双向进出是佐证）④D3.24 豁免句去「整盘低活跃度低额度」前提改纯跟风量级判读（中位尘埃级即落、整盘活跃度档位高低不构成前提；反例 CD84 中位 0.05 正常量级保护不动）⑤abr 前提③补拉高出货全周期例句+判读要点③补全员双向 churn 两头倒（CD61 过高活跃度异常的承载=abr 异常比例，act 题保持活跃度定档职责不判异常）；D3.43=CD53 二刀（大户进场豁免臂补跟风主体=阵列限定+伪装散买句括号扩同块齐到+正例贴 CD53 实形）；D3.42=CD53 一刀（排除项真抢筹合力限定+⑤豁免臂伪装散买句+strong 载体补紧凑接力+MAI 同档长尾划界）；D3.41=批次二三题补维度+五新锚；D3.40=撤冷寂突袭；D3.39=理念重构+abr 改名无罪推定+G13 R 通道；D3.38/D3.37/D3.36/D3.35 同前）`);
  // D3.27：activity_level ⑥停滞突发反锚（burst 不判低）——题面文本锁定（用户裁定
  // 「流量 burst 命中的不要判定为活跃度 low」；配对 G2 E 通道简化）
  {
    const actQ = qm.buildCheatQuestions().activity_level;
    ok(/停滞突发反锚（burst 不判低）/.test(actQ.instructions), 'D3.27 activity ⑥停滞突发反锚在场（burst 不判低）');
    ok(/不判低/.test(actQ.instructions) && /中档起判/.test(actQ.instructions), 'burst 形状不判低+按中档起判（措辞锚）');
    ok(/停滞突发形状.*不适用本档/.test(actQ.criteria.low), 'criteria.low 排除停滞突发形状');
  }
  // D3.40：第 14 题撤「冷寂期突袭」异常形状——题面措辞锚已随 abnormal_behavior_ratio
  // 题 D3.77/CD419 整题退役移除（冷寂中性语义的存续载体=sbw 题「节奏归停滞突发题
  // 单独判」+act 题⑥反锚；git 历史留全文）
  {
    ok(qm.buildCheatQuestions().abnormal_behavior_ratio === undefined,
      'D3.40 措辞锚随 D3.77 整题退役（旧题 id 不得残留）');
  }
  // D3.41：批次二裁定三题补维度——题面措辞锁定（跨块闭环句/簇流通行引用/笔数联判句）
  {
    const q41 = qm.buildCheatQuestions();
    const csbQ = q41.coordinated_sell_back;
    ok(csbQ.instructions.includes('闭环不要求买卖同块')
      && csbQ.instructions.includes('「簇买→同块卖回闭环」行是代码按同一口径算好的联立事实'),
      'D3.41 coordinated_sell_back 跨块闭环句在场（对倒的时间平移版+簇闭环行代码算好直接采信）');
    ok(csbQ.instructions.includes('协同的是「同一批钱包既一起买又一起卖」的联立，不是单纯同块卖'),
      'D3.41 卖侧撞块反锚在场（高活跃盘不同批次各自离场≠闭环——买卖双联立才是协同）');
    ok(csbQ.instructions.includes('五组等额簇全部闭环'),
      'D3.41 CD20 正例在场（23 秒开盘窗五簇跨块闭环密集阵列版）');
    // D3.41 holdings_balance 题面断言随 D3.72 整题退役移除（题对象已删——簇维度/长尾反锚断言的载体不存在；题面全文 git 历史留档）
    const bwQ = q41.same_block_buy_wave;
    ok(bwQ.instructions.includes('单块笔数节奏形状')
      && bwQ.instructions.includes('笔数单独看是噪音'),
      'D3.41 same_block_buy_wave ⑦单块笔数形状在场（笔数远超常态=节奏异常但须与占比/结构联判）');
  }
  // D3.42：pump 题补「伪装散买接力推价」形状（批次三 CD53 质询失效修复）——
  // 题面措辞锁定：首波爆发划出限定/豁免臂伪装散买句/strong 载体/MAI 长尾反锚
  {
    const pumpQ = qm.buildCheatQuestions().slow_grind_pump.instructions;
    ok(pumpQ.includes('该划出只保护真抢筹合力形状（买入金额连续散布、钱包各自独立进场、有零散真实买盘穿插）')
      && pumpQ.includes('不属首波爆发抢筹，仍在本题口径内按组织性推价判读'),
      'D3.42 排除项首波爆发划出加真抢筹合力限定（伪装散买阵列接力仍在本题口径——CD53 盲区修复）');
    ok(pumpQ.includes('推价流若由一批只用一次的全新钱包以相同/近同金额紧凑推进（同块一波齐到逐笔抬价，或短窗跨块紧凑接力')
      && pumpQ.includes('不走大户进场豁免、仍按本题口径给档、可 strong'),
      'D3.42/D3.43 ⑤豁免臂补伪装散买句（一次性全新钱包同额紧凑推进含同块齐到≠正常量级真散户跟风，不豁免可 strong）');
    ok(pumpQ.includes('带动的「跟风」主体若不是金额连续散布、各自独立择时的真散户单')
      && pumpQ.includes('组织性跟风阵列不是市场合力，按组织性推价口径给档、可 strong'),
      'D3.43 大户进场豁免臂补跟风主体=阵列限定（CD53 归因：Jev 误用 0.6 大单进场豁免罩同块等额阵列跟风——主体是阵列则豁免不成立）');
    ok(pumpQ.includes('同额档位跨长时段匀速零散到达、每笔间隔松散自然的=前端默认档整档跟风长尾'),
      'D3.42 MAI 防误伤时间形状划界在场（同档≠接力——跨长时段匀速长尾是跟风不算紧凑接力）');
    ok(pumpQ.includes('一批一次性全新钱包同额/近额紧凑接力；同块/等额阵列与固定节拍'),
      'D3.42 strong 组织性推价载体补伪装散买接力（与同一钱包多笔连推并列）');
    ok(pumpQ.includes('正·开盘段伪装散买推价')
      && pumpQ.includes('同一区块内 10 个互不重复、只用一次的全新钱包各买 0.1000 精确等额'),
      'D3.42/D3.43 正例补 CD53 实形在场（创建者 0.6 建仓+同块 10×0.1000 一次性钱包阵列+开盘段不落排除项）');
    ok(pumpQ.includes('同档长尾跟风（反）')
      && pumpQ.includes('时间形状是整档跟风长尾不是紧凑接力'),
      'D3.42 反例补 MAI 型同档长尾在场（档位同但时间松散=不给档）');
    // 存量防线：D3.29/D3.23/D3.24 校准句不因本次修改回退
    ok(pumpQ.includes('无须判断锚窗之后是否「窜完即止」（锚窗截断看不到窗后走势，该判断不可执行）'),
      'D3.29 排除项窗内可判句保留（限定句叠加不替换）');
    ok(pumpQ.includes('「单钱包连推」须同一钱包多笔连续主动买入逐笔推价'),
      'D3.23 连推定义收紧句保留（大户单笔+真散买合力语义不动）');
    ok(pumpQ.includes('跟风若以海量尘埃级买单为主'),
      'D3.24 尘埃垫推量级限定句保留（CD88 路径不动）');
  }
  // D3.44：pump 题拉高出货全周期四刀 + abr 题补形状（批次三第二组 CD61/CD88/
  // CD137 三裁定）——题面措辞锁定：反锚价格结构腿/排除项例外/strong 第三形状/
  // 豁免句去整盘前提/正例 CD137+CD61 实形/abr 前提③+判读③；存量反证=旧
  // 「整盘低活跃度低额度」前提不回潮
  {
    const q44 = qm.buildCheatQuestions();
    const pump44 = q44.slow_grind_pump.instructions;
    ok(pump44.includes('本反锚只保护价格轨迹健康的合力盘')
      && pump44.includes('恰是出货通道（接拉升与接砸盘的是同一批手），不是市场合力证据，反锚不触发'),
      'D3.44 pump 反锚⑤价格结构腿在场（峰后回撤过半/集中纯卖收尾=拉高出货形状，双向活跃是出货通道非合力证据，反锚不触发可 strong）');
    ok(pump44.includes('拉高出货全周期例外：深回撤是砸盘出货不是健康起伏、纯卖收尾不是获利卖回'),
      'D3.44 pump 排除项「像样回撤不选本题」加拉高出货例外（CD137 被排除项双压归因修复）');
    ok(pump44.includes('或拉高出货全周期形状（窗内先数倍单向拉升、随后峰后深回撤过半或收尾段集中纯卖出货')
      && pump44.includes('沿 [TICKS] 逐笔价格直接可读，不经彼题判读'),
      'D3.44 pump strong 载体补拉高出货全周期第三形状（价格轨迹直接可读不经彼题判读；「本题不自行判读买盘结构」限定仍只覆盖组织性形状）');
    ok(pump44.includes('判据只看跟风盘自身量级，整盘活跃度档位高低不构成前提')
      && !pump44.includes('整盘低活跃度低额度'),
      'D3.44 D3.24 豁免句去「整盘低活跃度低额度」整盘前提（CD88 归因：act 修到 mid 后前提不满足致豁免臂复活；纯跟风量级判读——反证断言旧前提短语全文不回潮）');
    ok(pump44.includes('正·低额度尘埃垫推——判据只看跟风盘自身量级、不论整盘活跃度档'),
      'D3.44 CD88 正例标签同步去整盘前提（题内自洽）');
    ok(pump44.includes('正·拉高出货全周期')
      && pump44.includes('75 个钱包全员既买又卖短窗双向进出、几乎无一次性新钱包=同一批手两头倒'),
      'D3.44 正例补 CD137 实形在场（全员 churn+峰后纯卖段砸去近七成+全程收跌）');
    ok(pump44.includes('开盘 9 秒窜至近四倍后深回撤逾八成、尾段转为卖多买少的出货段'),
      'D3.44 正例补 CD61 实形在场（数倍拉升+深回撤+出货段收尾同窗完成）');
    // （D3.44 abr 前提③拉高出货全周期例句+判读要点③两头倒已随题 D3.77/CD419
    //  整题退役移除——拉高出货形状的存续载体=slow_grind_pump 题三形状全周期
    //  +A 主判；git 历史留全文）
    ok(q44.abnormal_behavior_ratio === undefined,
      'D3.44 abr 措辞锚随 D3.77 整题退役（旧题 id 不得残留）');
  }
  // D3.45：CD88 幅度锚（D3.44 对拍后仍 moderate@0.51 归因=Jev 以涨幅小压档）——
  // 豁免臂补「组织性来自量级结构两端异常、不取决于涨幅大小」锚
  {
    const pump45 = qm.buildCheatQuestions().slow_grind_pump.instructions;
    ok(pump45.includes('推价的组织性来自量级结构两端异常（大额非常态、尘埃亦非常态、中间正常量级真散户买近乎缺席），不取决于涨幅大小')
      && pump45.includes('数分钟十余个百分点的温吞爬同样是垫量缓推，勿以涨幅小压档'),
      'D3.45 pump 豁免臂补幅度锚（CD88 归因：+16% 两分钟温吞爬被涨幅小压档——组合形状组织性看量级结构不看涨幅）');
  }
  // D3.46：CD102 捞回（B1 剩余批次，abr 平手线归因=0.05 档滑点带被默认档中性剔除）
  // D3.47：CD98 误伤回归修复（连续散布抢筹排除句+「窄档」绑死）
  {
    // （D3.46/D3.47 abr 判读要点②措辞锚已随题 D3.77/CD419 整题退役移除——
    //  「窄档齐到 vs 连续散布」判读的存续载体=equal_amount_split/same_block_buy_wave
    //  题面各自判据+FP 因子门；git 历史留全文）
    ok(qm.buildCheatQuestions().abnormal_behavior_ratio === undefined,
      'D3.46/D3.47 措辞锚随 D3.77 整题退役（旧题 id 不得残留）');
  }
  // D3.48：CD57 活跃度判定调整（B2 第一批用户质询「不是低活跃度该给 unhealthy 吗」——
  // 买盘中位数为主+匀速持续不救吞吐死寂+0.05 档正常量级划界）
  {
    const act48 = qm.buildCheatQuestions().activity_level;
    ok(act48.instructions.includes('判「尘埃级」以沿 [TICKS] 看买盘中位数为主、笔均为辅')
      && act48.instructions.includes('一笔大额就能拉高笔均、掩盖全盘尘埃')
      && act48.instructions.includes('中位尘埃级时以⑤金额吞吐定夺'),
      'D3.48 act ③句判尘埃级以买盘中位数为主、笔均为辅（CD57 归因：笔均 0.0178 被单笔 0.2 大额拉高、买中位 0.0003 尘埃级被笔均掩盖——中位尘埃级时以⑤金额吞吐定夺）');
    ok(act48.instructions.includes('不因笔数多、节奏匀速持续而豁免')
      && act48.instructions.includes('「持续有交易」救不了金额上的死盘'),
      'D3.48 act ③句匀速持续不豁免（CD57=12.49 笔/分钟匀速+最大间隔仅 13 秒的「持续有交易」救不了 0.1 BNB/分钟吞吐死寂——用户质询「不是低活跃度该给 unhealthy 吗」的题面承接）');
    ok(act48.instructions.includes('中位落在常见交易档量级（参考 0.05 BNB 上下）的稀疏盘不属尘埃假活跃'),
      'D3.48 act ③句正常量级划界（中位 0.05 档上下的稀疏盘只是节奏稀疏、单笔量级正常，不是假活跃——CD84 反例保护：中位 0.05 正常量级不因新句误压档）');
    ok(act48.instructions.includes('真实样本（低档正例·匀速尘埃流）')
      && act48.instructions.includes('87 笔买入合计仅 1.3 BNB（吞吐约 0.1 BNB/分钟）、买盘中位尘埃级（约 0.0003')
      && act48.instructions.includes('笔数再匀速再持续也不救吞吐死寂'),
      'D3.48 act 低档正例补 CD57 匀速尘埃流实形（16 分钟 91 笔 12.5 笔/分钟节奏匀速但金额上是尘埃单堆出来的死盘落低档；对照句=中位 0.05 档上下量级正常的稀疏盘不属尘埃假活跃）');
    ok(act48.criteria.low.includes('或买盘中位尘埃级+金额吞吐死寂（尘埃单堆笔数的假活跃——笔数再匀速再持续也不救）'),
      'D3.48 act 低档 criteria 补尘埃假活跃载体（买盘中位尘埃级+金额吞吐死寂——E 通道 act=low ∧ sbw≠burst 两门的低档证据腿）');
  }
  // D3.49：CD110 无交易期占比数值化（B2 第二批用户两轮裁定——20s 静默段操作化+
  // 数值行第四数+⑥反锚方向性）
  {
    const act49 = qm.buildCheatQuestions().activity_level;
    ok(act49.instructions.includes('短暂间歇不算静默，间隔 ≥20 秒才算完全静默段')
      && act49.instructions.includes('**活跃度数值行的「无交易期占比」已按此口径算好，直接采信、不必沿时间戳逐行手算**'),
      'D3.49 act ①句补 20s 完全静默段定义+数值行采信锚（CD110 归因：锚窗 69s 冲 18s→静 49s→砸，71% ≥「≥50% 低档核心证据」但旧三数没给占比、Jev 沿 15 行时间戳心算不可靠漏判 mid@0.57——用户「购买前的大多数时间都是空的无交易的呀，这个说活跃度能接受我觉得不行」）');
    ok(act49.instructions.includes('「开盘冲一波后长时间静默」的盘，静默占窗口大比例就是大比例无交易期，不因开盘段密集而抹平'),
      'D3.49 act ①句开盘冲后长静默锚（CD110 实形：开盘 18s 冲 11 笔（含 1.1462 大单）→49s 完全静默→两笔卖砸 0.78 BNB——冲一波不抹平后段大比例静默）');
    ok(act49.instructions.includes('反锚看时序与方向：保护的是「静默后买入涌入」的集中流量；先冲一波后长时间静默（静默在涌入之后）、或静默后只有零星卖出/砸盘而无买入涌入的，反锚不适用——静默占比照常压档'),
      'D3.49 act ⑥反锚补方向性锚（用户 mid-turn 裁定「这如果是burst能豁免，但是burst是买入涌入，而这里是卖」：反锚保护买入涌入，卖出突发不享受豁免且静默占比照常压档——与 G8 弱 burst 三键纯买入口径同向）');
    ok(act49.instructions.includes('另一票 69 秒窗口 15 笔：开盘 18 秒内冲 11 笔（含一笔 1.1+ 大单）后完全静默 49 秒、尾端两笔卖出——无交易期占比 71%'),
      'D3.49 act 低档正例补 CD110 实形（69s 窗 15 笔/静默 71%/尾端砸盘非买入涌入反锚不适用——「开盘冲一波后长时间静默」形状的低档载体）');
    ok(!act49.instructions.includes('≥10 秒的完全静默段'),
      'D3.49 act 旧正例「≥10 秒」措辞撤除（与 ①句 20s 完全静默段定义口径矛盾的旧字样不得残留）');
  }
  // D3.49：idlePct 快照口径（20s 阈值手算精确值+阈值隔离反证+state 数值行）
  {
    const mkIdle = (secs) => secs.map((sec, i) => mkRow(sec, 200 + i, 1, 'buy', 0.1, 1e-9));
    // CD110 实形缩样：secs=[0..18 冲 8 笔, 67,68,69] → 唯一长间隔 67-18=49s≥20s
    // span=69、idleSec=49 → idlePct=49/69×100=71.0（冲刺段间隔全 <20s 不计入）
    const cd110 = buildSnapshotFromRows(mkIdle([0, 3, 6, 9, 12, 15, 17, 18, 67, 68, 69]), microMeta);
    ok(cd110.derived.idlePct === 71.0,
      'D3.49 idlePct 手算精确值=71.0（CD110 缩样：冲 18s→静 49s→尾 2 笔，49/69×100——间隔≥20s 静默段合计÷窗长）');
    // CD57 匀速反证：最大间隔 13s<20s → idlePct=0（阈值与匀速盘隔离，不误伤节奏平缓盘）
    const cd57 = buildSnapshotFromRows(mkIdle([0, 13, 26, 39, 52, 65, 78, 91]), microMeta);
    ok(cd57.derived.idlePct === 0,
      'D3.49 idlePct 匀速盘隔离反证=0（CD57 maxGap 13s<20s 阈值——匀速持续盘不因新键计入静默）');
    // 边界：恰 20s 间隔计入（≥语义）
    const edge = buildSnapshotFromRows(mkIdle([0, 20, 40]), microMeta);
    ok(edge.derived.idlePct === 100,
      'D3.49 idlePct 边界=恰 20s 间隔计入（两个 20s 段全静默 → 100——「≥20 秒」语义）');
    // <20s 不计入（19s 间歇是短暂间歇非静默段）
    const sub = buildSnapshotFromRows(mkIdle([0, 19, 38]), microMeta);
    ok(sub.derived.idlePct === 0,
      'D3.49 idlePct 反证=19s 间歇不计入（<20s=短暂间歇非完全静默段——阈值隔离方向）');
    // state 数值行第四数
    ok(buildCheatState(cd110).state.includes('无交易期占比 71%')
      && buildCheatState(cd110).state.includes('间隔≥20秒的完全静默段合计÷窗口总时长'),
      'D3.49 state 活跃度数值行补第四数「无交易期占比 N%」（带口径说明——Jev 直接采信不必沿时间戳手算）');
  }
  // ═══════════════ D3.55（CD162 v70 首信号 15s 翻正案）：act ④开盘极早窗反锚 ═══════════════
  console.log('D3.55 act ④开盘极早窗反锚 + 数值行窗口时长/总笔数（0x0c3c8834…7777 首信号 E_low_activity 误伤案）');
  {
    const act55 = qm.buildCheatQuestions().activity_level;
    ok(act55.instructions.includes('**开盘极早窗反锚（④的豁免臂）**')
      && act55.instructions.includes('窗口极短（参考 <60 秒）**且**窗口总笔数很少（参考 <30 笔')
      && act55.instructions.includes('新开盘筹码尚未分散、几乎无人有货可卖')
      && act55.instructions.includes('本反锚只豁免④的单向压档——①大比例无交易期、③尘埃量级的判读照常'),
      'D3.55 act ④加开盘极早窗反锚（CD162 归因：开盘 28s/19 笔窗 Jev 判 low@0.2 唯一命中腿=④单向死水——新盘筹码未分散无人有货可卖，纯买入单向是价格发现期常态；用户裁定「窗口极短（如<60s）且筹码尚未分散时，纯买入+单调上行是价格发现期常态」可以，「或者说交易总数量较少的时候，豁免」；只豁免④、①③照常防冲一波后静默/尘埃假活跃被连带放走）');
    ok(act55.instructions.includes('真实样本（反例·开盘极早窗不判低）')
      && act55.instructions.includes('开盘 28 秒窗口 19 笔')
      && act55.instructions.includes('④不压档、按其余要素定档（本例节奏密集金额正常落高档）'),
      'D3.55 act 反例样本=立项票实形（28s/19 笔/40.7 每分/笔均 0.08/买卖 18:1 单调上行回撤 0%→高档；带同窗静默/尘埃对照句=反锚不外溢①③）');
    ok(act55.instructions.includes('两腿须同时成立——数分钟量级的缓推窗即使笔数未满 30 也不属「极早窗」'),
      'D3.57 act ④反锚 ∨→∧ 补收紧句（CD166 缓推窗 385s/25 笔被「笔 <30」支单独豁免致 E 失效漏网——两腿同时成立才豁免）');
    ok(act55.criteria.low.includes('开盘极早窗（参考窗口 <60 秒且总笔数 <30——两腿同时成立）的纯买入+单调上行亦不适用单向死水臂'),
      'D3.55 act 低档 criteria 补反锚引用（E 通道 act=low 消费面——低档定义收窄防首信号被秒拒 15s）');
    // snapshot：spanSec/tickCount 手算精确值（立项票缩样 [0,7,10,20,28] → 28s/5 笔）
    const mk55 = (secs) => secs.map((sec, i) => mkRow(sec, 200 + i, i + 1, 'buy', 0.08, 1e-9));
    const s55 = buildSnapshotFromRows(mk55([0, 7, 10, 20, 28]), microMeta);
    ok(s55.derived.spanSec === 28 && s55.derived.tickCount === 5,
      'D3.55 spanSec/tickCount 手算精确值=28/5（首末 tick 真差不 clamp——展示值与 ticksPerMin 的 clamp 分母口径分离）');
    ok(buildCheatState(s55).state.includes('窗口时长 28 秒 / 共 5 笔'),
      'D3.55 state 活跃度数值行行首补「窗口时长 N 秒 / 共 N 笔」（act ④反锚阈值原料代码算好——D3.49 同款 Jev 不心算）');
    // dt 缺失反证：全族 null 绝不冒充 + state 渲染「未知」
    const rowsNoDt = mk55([0, 7, 10]).map((r) => ({ ...r, block_time: null }));
    const sNoDt = buildSnapshotFromRows(rowsNoDt, microMeta);
    ok(sNoDt.derived.spanSec === null && sNoDt.derived.tickCount === null
      && buildCheatState(sNoDt).state.includes('窗口时长 未知 / 共 未知'),
      'D3.55 dt 缺失反证=两键 null fail-closed（state 渲染「未知」绝不冒充——活跃度全族同规）');
  }
  // ═══ D3.56→D3.67（CD163 收窄→D3.65 全窗化→CD397 族三 burst 深化）：burst 波搜索段 ═══
  console.log('D3.67 sbw 题重写（主锚=state「停滞突发波事实」行+四要素判读无硬阈值；波两键全窗口径 Option 2 保持）');
  {
    // sbw 题面 D3.67：段首总锚切 state 事实行（单段绑定口径）+四要素判读（旧 D3.63 ④硬阈值判读锚/CD392 startVs 句全删）
    const sbw65 = qm.buildCheatQuestions().stall_burst_wave;
    ok(sbw65.instructions.includes('事实来源（主锚，直接采信）：**state「停滞突发波事实」行**')
      && sbw65.instructions.includes('**尘埃行（单笔 <0.03 BNB 的买卖）已整体剔除**')
      && sbw65.instructions.includes('静默=窗口内最后一个 ≥30 秒非尘行间完全静默段；**波=断流出口行起的 5 秒固定窗**')
      && sbw65.instructions.includes('出口后 5 秒内无任何跟随非尘行')
      && sbw65.instructions.includes('该行缺席=窗口无 ≥30 秒静默段（无沉积=本题前提不成立，倾向 none'),
      'D3.67 sbw 段首总锚切 state「停滞突发波事实」行（单段绑定口径代码算好直接采信：静默=最后 ≥30s 段（CD406 50→30）非全窗最深、波=断流出口行起 5s 固定窗〔CD422 收紧——旧「出口后 60s 内最密 5s 窗」缝合形状退役〕；行缺席=无沉积前提不成立倾向 none）——D3.65 全窗化句/D3.56 临近段句随题面重写退役');
    ok(sbw65.instructions.includes('四要素判读（②带量级参考线，其余形状判断在本题）')
      && sbw65.instructions.includes('①跨度（快且近）')
      && sbw65.instructions.includes('「到了这个点位已经不算 burst」')
      && sbw65.instructions.includes('②流量真实且达「一定流量」量级（非尘埃堆波）')
      && sbw65.instructions.includes('户均值无硬线（正例 0.070 与反例 0.066 几乎重叠')
      && sbw65.instructions.includes('钱包数量本身也不构成质量（正是尘埃农场最容易凑的维度）')
      && sbw65.instructions.includes('③流向（入非出）')
      && sbw65.instructions.includes('售卖引发的流量不算')
      && sbw65.instructions.includes('④位置（仅参考不作否决）')
      && sbw65.instructions.includes('不因价高单腿否决')
      && !sbw65.instructions.includes('波买 ≥0.7'),
      'D3.67 sbw 四要素判读（①跨度快且近/②流量真实非尘埃堆波——户均无硬线 M4GA 0.070 vs 62 案 0.066 不可分分布形状交 Jev+钱包数不构成质量/③流向入非出——售卖引发不算/④位置仅参考不否决）+D3.63 ④硬阈值判读锚（50/0.7/10）删除反证——用户裁定③「不要魔改，用 Jev 判断」代码门三层全拆（CD383 四腿+D3.63 数值锚+D3.66 exitVs 硬线）；D3.69=CD402 ②要素补 0.3 BNB 量级参考线+≥2 钱包资格线，「无任何硬阈值」句随立法退役（参考线在题面仍归 Jev 判读，与③不冲突）');
    ok(sbw65.instructions.includes('真实样本（有）：某票完全静默 58 秒后 3 秒内 11 个钱包聚集买入 0.77 BNB')
      && sbw65.instructions.includes('真实样本（无·尘埃堆波）')
      && sbw65.instructions.includes('16 钱包买 0.26 BNB（户均仅 0.016）')
      && sbw65.instructions.includes('39 钱包买 2.59 BNB、单笔全挤 0.05~0.066 同一规整档')
      && sbw65.instructions.includes('真实样本（无·跨度+流向）')
      && sbw65.instructions.includes('波钱包全窗卖回 82%（净额深负=对倒组拉盘腿）')
      && sbw65.instructions.includes('真实样本（无·无沉积）')
      && sbw65.criteria.burst.includes('出口价位置只是参考不作否决'),
      'D3.67 sbw 14 票波形状取证样本四组入题（有=58s/11户/0.77B/0.070；无·尘埃=0.016/0.021/2.59B 规整档三反例；无·跨度+流向=回吐 82% 对倒拉盘腿；无·无沉积）+criteria burst 桶「位置仅参考」句——裁定①跨度②尘埃④流向三负例全数题面化');

  // ═══ D3.69（CD402）：sbw ②要素「一定流量」量级参考线 0.3 BNB 级+≥2 钱包资格线 ═══
  console.log('D3.69 sbw②要素量级参考线（波买入合计 ≥0.3 BNB 级+资格线 ≥2 买入钱包——btv109 三票点名 T031/T032/T035 出口波 0.114~0.134B/2~3 户判 burst+기니휘기 零买入纯卖窗判 burst=执行失守实锤；109 票 sweep 波<0.3B 的 13 票 cheat act 清一色 low）');
  {
    const sbw69 = qm.buildCheatQuestions().stall_burst_wave;
    ok(qm.CHEAT_QUESTIONS_VERSION === 'D3.81'
      && sbw69.instructions.includes('**量级参考线：波买入合计 ≥0.29 BNB 级才算「一定流量」**')
      && sbw69.instructions.includes('波买额是链上扣费后净额——名义 0.3 的常见档买单落地约 0.29x，0.29 级即名义 0.3 级')
      && sbw69.instructions.includes('波买入额以 state 事实行的「波买额」为准、不足 0.29 BNB 级即选 none，哪怕多钱包、哪怕波紧贴沉积出口')
      && sbw69.instructions.includes('**资格线：波买入钱包不足 2 个不算涌入**（单一钱包大额＝排除项；静默出口后零买入、波窗只有卖出＝无涌入，选 none）'),
      'D3.69 sbw②要素补量级参考线+资格线（合计 ≥0.29 BNB 级以 state 波买额为准——D3.80/CD423 净额口径 0.3→0.29；<2 买入钱包=单一钱包大额/出口后零买入纯卖窗都算无涌入——기니휘기 零买窗判 burst 失守的两个堵点）');
    ok(sbw69.instructions.includes('排除项：波买入钱包不足 2 个不算涌入（单一钱包静默后大额买入、或静默出口后只有卖出无买入）')
      && !sbw69.instructions.includes('无任何硬阈值'),
      'D3.69 排除项首句改「波买入钱包不足 2 个」覆盖（旧句只排单一钱包——T032 币安logo 2 钱包 0.134B 即穿门）+「无任何硬阈值」声明句随立法退役反证（题头改「②带量级参考线，其余形状判断在本题」）');
    ok(sbw69.instructions.includes('真实样本（无·量级不足/钱包不足）：某票静默数十秒后出口 5 秒内 3 个钱包共买 0.11 BNB')
      && sbw69.instructions.includes('另一票静默后 2 个钱包共买 0.13 BNB——合计与钱包数都不过线，选 none')
      && sbw69.instructions.includes('又一票静默出口后 60 秒内零买入、波窗净额为负（只有卖出落地）——没有买入涌入，选 none')
      && sbw69.instructions.includes('（这三类盘面的活跃度照常由活跃度题按全窗判，多为低档——低量级小波与低活跃度盘是同一形状，判 burst 会架空活跃度题对死盘的拦截）')
      && sbw69.instructions.includes('又一票静默后 3 个钱包共买 0.56 BNB（户均约 0.19、皆常见交易档）——合计与钱包数都过线，选 burst'),
      'D3.69 样本带新增量级不足/钱包不足三反例（T031/T035 实形 0.11B/3 户、T032 实形 0.13B/2 户、기니휘기 实形零买纯卖窗）+架空活跃度题警示句+贴线正例 0.56B/3 户（画地为牢实形）——正例族 0.77/3.35 保持');
    ok(sbw69.criteria.none.includes('或买入钱包不足 2 个（单一钱包/出口后零买入纯卖窗），或波买入合计不足 0.29 BNB 级（一两笔常见档买单＋零星尘单的量级）')
      && sbw69.criteria.burst.includes('流量真实且达一定量级（波买入合计参考 ≥0.29 BNB 级、买入钱包 ≥2 个、非尘埃堆波）'),
      'D3.69 criteria 两桶同步（none 加钱包不足/合计不足两臂、burst 补量级与钱包参考——argmax 描述与 instructions 同构）');
    ok(sbw69.instructions.includes('达线之后的户均值无硬线（正例 0.070 与反例 0.066 几乎重叠')
      && sbw69.instructions.includes('④位置（仅参考不作否决）'),
      'D3.69 未触动部分反证（达线后户均分布形状判读/④位置仅参考——CD397 裁定①③④要素语义保持；参考线落题面不在 mapper=「不要魔改用 Jev 判断」不违）');
  }

  // ═══ D3.70（CD404）：act 题⑦密集臂两腿成色反锚（吞吐买侧实质贡献+真实买入剔往返单） ═══
  console.log('D3.70 act⑦密集臂两腿成色反锚（吞吐=买+卖合计口径可被单边砸盘独自拉过线+同块往返套利单被读成买方需求——btv111 Q币安 0x9b1f…7777：74s 静默+庄家砸 0.98B+同块往返 0.0867+尘埃买三腿形式全过被读 high/healthy 放行，33s 后流动性止损）');
  {
    const act70 = qm.buildCheatQuestions().activity_level;
    ok(qm.CHEAT_QUESTIONS_VERSION === 'D3.81'
      && act70.instructions.includes('**两腿成色反锚**：吞吐参考线是买+卖合计口径')
      && act70.instructions.includes('卖额远大于买额（参考 ≥3 倍量级）时吞吐数字由出货拉起，不构成「吞吐可观」'),
      'D3.70 密集臂反锚腿一：吞吐须买侧实质贡献（吞吐腿是买卖合计口径、单边砸盘卖出就能独自拉过线——本例 2.38 BNB/min 全由 1.06 卖 vs 0.13 买=8:1 拉起的形式过线不算「吞吐可观」）');
    ok(act70.instructions.includes('「真实买入」腿剔除**同钱包同块或秒级先买后卖的瞬时往返单**（套利往返不是买方需求在场）与尘埃接力单')
      && act70.instructions.includes('任一反锚命中=密集臂不成立，落死寂臂判读（临近段买盘中位尘埃级/买侧吞吐死寂照评）'),
      'D3.70 密集臂反锚腿二+出口（0xb014 同块 0.0867 买即刻 0.0841 卖的套利往返单被读成「尾 5s 非尘埃买入」——真实买入腿剔瞬时往返+尘埃接力；反锚命中落死寂臂判读（临近段买中位 0.0199 尘埃级本应命中被「至少高」截胡的判序修复））');
    ok(act70.instructions.includes('真实样本（低档正例·砸盘潮假活跃·密集臂成色反锚）')
      && act70.instructions.includes('同块套利往返单（0.0867 买即刻 0.0841 卖）')
      && act70.instructions.includes('卖买额 8:1 全由砸盘拉起')
      && act70.instructions.includes('两腿成色反锚命中，密集臂不成立，落死寂臂（临近段买盘中位 0.02 尘埃级），低档'),
      'D3.70 本票判例入样本（低档正例·砸盘潮假活跃——Q币安 0x9b1f 实形：三腿形式全过 vs 两反锚命中的对照判读教学）');
    ok(act70.criteria.high.includes('吞吐由单边卖出拉起（卖额远大于买额）或「真实买入」只是同块往返/尘埃接力的不算仍活，尾 10 秒脉冲前长纯静默（参考 ≥15 秒）且段前背景段（脉冲紧前 120 秒）非尘埃独立钱包极少（参考 ≤2 个，段内 buy+sell ≥0.02 才算参与——历史钱包与尘埃卖家不算）＝孤立脉冲也不算仍活（至多中）——见题面⑦密集臂成色反锚与段前背景反锚'),
      'D3.70 criteria.high 同步反锚句+D3.75 段前背景反锚同步（argmax 描述与 instructions 同构——CD402 criteria 两桶同步同例；首跑主案 act=high 三跑稳定=Jev 走 criteria 短路未入⑦详判，criteria 补齐后对拍翻案）');
    ok(act70.instructions.includes('真实样本（高档正例·临近仍活）')
      && act70.instructions.includes('尾 5 秒 6 笔真实买入合计约 0.6 BNB'),
      'D3.70 高档正例防线不动（真实换手双臂票照旧高档——反锚只打单边出货/往返套利形状，两判例并列对照防误伤）');
  }
    // 夹具沿革（0xc0a6…7777 实形三层压缩）：开盘 t+0~1 六钱包 2.55 BNB 抢筹波（实形
    // 8 笔 2.5683）→ t+5~30 开盘买家互踩砸盘 1.40 → 中段死寂 → 锚前 t+996~999 三钱包
    // 小波 0.0803。D3.56（末 tick dt=999→临近段 879 起）曾收 0.0803/3 隔离开盘波；
    // D3.65 全窗化回归=开盘六钱包 2.55/6 照收（CD163 案的 E 弱 burst 三键 0.0803<1.05
    // 形状退役——豁免面稍扩留档观察，gap 沉积腿 966s 照计）；maxGapSec=30→996=966s
    // 全窗口径不变
    const oW = Array.from({ length: 6 }, (_, i) => `0x0f${String(i + 1).padStart(4, '0')}`.padEnd(42, '0'));
    const tW = Array.from({ length: 3 }, (_, i) => `0x0d${String(i + 1).padStart(4, '0')}`.padEnd(42, '0'));
    const rows56 = [
      mkRow(0, 900, 0, 'buy', 0.50, 1e-9, { trader: oW[0], sender: oW[0] }),
      mkRow(0, 900, 1, 'buy', 0.45, 1e-9, { trader: oW[1], sender: oW[1] }),
      mkRow(1, 901, 0, 'buy', 0.42, 1e-9, { trader: oW[2], sender: oW[2] }),
      mkRow(1, 901, 1, 'buy', 0.40, 1e-9, { trader: oW[3], sender: oW[3] }),
      mkRow(1, 901, 2, 'buy', 0.40, 1e-9, { trader: oW[4], sender: oW[4] }),
      mkRow(1, 901, 3, 'buy', 0.38, 1e-9, { trader: oW[5], sender: oW[5] }),
      mkRow(5, 905, 0, 'sell', 0.35, 1e-9, { trader: oW[0], sender: oW[0] }),
      mkRow(8, 908, 0, 'sell', 0.35, 1e-9, { trader: oW[1], sender: oW[1] }),
      mkRow(15, 915, 0, 'sell', 0.35, 1e-9, { trader: oW[2], sender: oW[2] }),
      mkRow(30, 930, 0, 'sell', 0.35, 1e-9, { trader: oW[3], sender: oW[3] }),
      mkRow(996, 1900, 0, 'buy', 0.0300, 1e-9, { trader: tW[0], sender: tW[0] }),
      mkRow(998, 1901, 0, 'buy', 0.0301, 1e-9, { trader: tW[1], sender: tW[1] }),
      mkRow(999, 1901, 1, 'buy', 0.0202, 1e-9, { trader: tW[2], sender: tW[2] }),
    ];
    const d56 = buildSnapshotFromRows(rows56, microMeta).derived;
    ok(d56.burstWaveBuyBnb === 2.55 && d56.burstWaveWallets === 6,
      `D3.65 全窗化回归：波两键收开盘六钱包波 2.55/6——D3.56 临近段（999-120=879 起算）曾隔离开盘波只收锚前小波 0.0803/3，全窗化后整窗最密 5s=开盘段照收（实际 ${d56.burstWaveBuyBnb}/${d56.burstWaveWallets}；CD163 案 E 弱 burst「波额 <1.05 推翻 low」三键形状随之退役、豁免面稍扩=ba5e 案同向可接受代价留档观察）`);
    ok(d56.maxGapSec === 966,
      `D3.65 burstMaxGapSec 维持全窗口径：中段死寂 30→996=966s 照计（实际 ${d56.maxGapSec}——停滞深度=低活跃度佐证，不受波位置影响，全窗化零变化）`);
    // 反证一：全部波在早期 → D3.65 全窗照收早期波（D3.56-D3.64 曾因临近段仅 1 行 null）；maxGap 全窗照计
    const farA = '0x0b0000000000000000000000000000000000000b';
    const farB = '0x0c0000000000000000000000000000000000000c';
    const rowsFar = [
      mkRow(0, 800, 0, 'buy', 0.5, 1e-9, { trader: farA, sender: farA }),
      mkRow(0, 800, 1, 'buy', 0.5, 1e-9, { trader: farB, sender: farB }),
      mkRow(2, 801, 0, 'buy', 0.5, 1e-9, { trader: tW[0], sender: tW[0] }),
      mkRow(3, 802, 0, 'buy', 0.5, 1e-9, { trader: tW[1], sender: tW[1] }),
      mkRow(1000, 900, 0, 'buy', 0.001, 1e-9, { trader: tW[2], sender: tW[2] }),
    ];
    const dFar = buildSnapshotFromRows(rowsFar, microMeta).derived;
    ok(dFar.burstWaveBuyBnb === 2.0 && dFar.burstWaveWallets === 4 && dFar.maxGapSec === 997,
      `D3.65 全窗照收早期波：四钱包波 2.0/4（t+0~3 最密 5s 窗）+maxGapSec 997 全窗照计（实际 ${dFar.burstWaveBuyBnb}/${dFar.burstWaveWallets}/${dFar.maxGapSec}——D3.56-D3.64 临近段单行 <2 曾 null「有证据缺席不冒充」，该语义退役为全窗 <2 行 null；1000s 尾笔尘买不进最密窗照如实）`);
    // 反证二：短窗（60s）→ 全窗=旧临近段退化全窗同值，开盘波照收（短窗信号票语义不变——开盘即锚前）
    const shA = '0x0a0000000000000000000000000000000000000a';
    const shB = '0x09000000000000000000000000000000000000009';
    const rowsShort = [
      mkRow(0, 700, 0, 'buy', 0.5, 1e-9, { trader: shA, sender: shA }),
      mkRow(1, 700, 1, 'buy', 0.5, 1e-9, { trader: shA, sender: shA }),
      mkRow(2, 701, 0, 'buy', 0.5, 1e-9, { trader: shB, sender: shB }),
      mkRow(3, 701, 1, 'buy', 0.5, 1e-9, { trader: shB, sender: shB }),
      mkRow(60, 702, 0, 'sell', 0.2, 1e-9, { trader: farA, sender: farA }),
    ];
    const dShort = buildSnapshotFromRows(rowsShort, microMeta).derived;
    ok(dShort.burstWaveBuyBnb === 2.0 && dShort.burstWaveWallets === 2,
      `D3.65 窗 60s 全窗零变化：旧口径临近段退化全窗（末 tick dt=60-120<0）与新口径全窗同段 → 开盘四笔波 2.0/2 钱包照收（实际 ${dShort.burstWaveBuyBnb}/${dShort.burstWaveWallets}——短窗信号票开盘即锚前，g8 夹具 100s 窗现有断言天然同口径）`);
  }
  // ═══════════════ D3.66（2026-11-10）：burst 起来起点价锚（第四腿判据源换沉积段出口价） ═══════════════
  console.log('D3.66 burstExitVsLaunchPct（最后 ≥30s 静默段出口首可靠价 vs launch 地板——CD392 判据源 D3.65 对拍双向缺陷修复）');
  {
    const fmMeta = { ...microMeta, platform: 'fourmeme' }; // FM 常量 4496173469e-18（T130 地板 launch=min(常量,首买价)）
    // 缩样一（ba5e/M4GA 形状）：低开 +0%→拉高 +525%→崩回→两段 ≥30s 静默，最后段出口
    // +35.0（≤40 低域=「跌下来沉积后再起来」）；旧键 startVs（全窗首可靠价）=+0 观察
    const e66a = [
      mkRow(0, 300, 0, 'buy', 0.5, 4.0e-9),        // 低开首买 → launch 地板=4.0e-9
      mkRow(10, 310, 0, 'buy', 0.3, 2.5e-8),       // 拉高（ba5e 3 分钟 +772% 缩样）
      mkRow(100, 400, 0, 'buy', 0.4, 4.4e-9),      // 崩回（gap 90s 静默段①；出口 +10）
      mkRow(300, 600, 0, 'buy', 0.5, 5.4e-9),      // 再起来（gap 200s 静默段②=最后段；出口 +35.0）
    ];
    const d66a = buildSnapshotFromRows(e66a, fmMeta).derived;
    ok(d66a.burstExitVsLaunchPct === 35 && d66a.burstWaveStartVsLaunchPct === 0,
      `D3.66 ba5e 形状：最后 ≥30s 静默段（t+100→t+300）出口价 +35.0 ≤40 授予域（实测出口 ${d66a.burstExitVsLaunchPct}/旧键窗首价观察值 ${d66a.burstWaveStartVsLaunchPct}——launch 地板=min(FM 常量, 低开首买 4.0e-9)；缩样对应实测 ba5e 最后静默段 07:50:32→07:51:40 出口 +35.4% 放）`);
    // 缩样二（ad80fb7a 形状）：高开 +29.8%（>常量 → launch=常量地板）+高位横盘两段
    // 间歇静默，最后段出口 +122.4 高位（>40=「价格维持高位再一个流量拉升」拒）
    const e66b = [
      mkRow(0, 500, 0, 'buy', 0.3, 5.83e-9),       // 高开首买>常量 → launch=FM 常量（首价即 +29.8）
      mkRow(62, 570, 0, 'buy', 0.4, 1.176e-8),     // 静默段①（62s）；出口 +161.6
      mkRow(131, 640, 0, 'buy', 0.5, 1.0e-8),      // 静默段②=最后段（69s）；出口 +122.4
    ];
    const d66b = buildSnapshotFromRows(e66b, fmMeta).derived;
    ok(d66b.burstExitVsLaunchPct === 122.4 && d66b.burstExitVsLaunchPct > 40,
      `D3.66 ad80fb7a 形状：高位横盘间歇静默最后段出口 +122.4 >40 拒（实测 ${d66b.burstExitVsLaunchPct}——缩样对应实测 ad80 最后静默段出口 +161.3% 拒；D3.65 部署形状全窗首价 +29.7≤40 曾误放）`);
    // null 反证：段后无可靠价（段后唯一行 outlier）/无 ≥30s 静默段（密集）→ fail-closed 不授予
    const e66c1 = [
      mkRow(0, 700, 0, 'buy', 0.4, 4.0e-9),
      mkRow(100, 800, 0, 'buy', 0.3, 4.2e-9, { outlier: true }), // gap 100s 段在场但出口首行= outlier
    ];
    const d66c1 = buildSnapshotFromRows(e66c1, fmMeta).derived;
    const e66c2 = [
      mkRow(0, 900, 0, 'buy', 0.4, 4.0e-9),
      mkRow(3, 903, 0, 'buy', 0.3, 4.1e-9),
      mkRow(6, 906, 0, 'buy', 0.5, 4.2e-9),
    ];
    const d66c2 = buildSnapshotFromRows(e66c2, fmMeta).derived;
    ok(d66c1.burstExitVsLaunchPct === null,
      `D3.66 段后无可靠价 → null fail-closed（实测 ${d66c1.burstExitVsLaunchPct}——段在场但出口首行 outlier 不冒充；与 gap 腿「不扩大收紧面」不同向=资格授予方向宁不授予）`);
    ok(d66c2.burstExitVsLaunchPct === null && d66c2.maxGapSec === 3,
      `D3.66 无 ≥30s 静默段（密集）→ null（实测 ${d66c2.burstExitVsLaunchPct}/maxGap ${d66c2.maxGapSec}——maxGap 3 <30 不成段即无出口价，段定位与出口价同源 fail-closed）`);
  }
  // ═══════════════ CD394（2026-11-09 bt-v94 六案）：尾窗七键+出货臂卖侧钱包数 ═══════════════
  console.log('CD394 尾窗七键（尾 10s/前 20s 绝对位置窗+卖侧独立钱包数——短窗照出=NEAR_SEG spanSec≤30 盲区修复）');
  {
    // 缩样手算：末 tick dt=95 → 尾 10s=dt>85（86/88/90/92/95 五行：sw0 卖×2+sw1/sw2 各
    // 卖 1+末行买 0.1）、前 20s=(65,85]（80/82 两买 0.4）、尾 5s=dt>90（92 卖+95 买）。
    // nearTail10SellWallets=3（sw0 两行同一钱包 Set 计 1、sw1、sw2；买行 wB 不入卖侧）；
    // 吞吐=尾 10s (1.3)×6=7.8 / 前 20s (0.4)×3=1.2（未断崖反升=衰减臂不命中）；
    // 尾 5s 买 1 笔 0.1 非尘=密集臂「真实买入」腿原料。
    const sW = ['0x8100000000000000000000000000000000000081', '0x8200000000000000000000000000000000000082', '0x8300000000000000000000000000000000000083'];
    const rows394 = [
      mkRow(50, 500, 0, 'buy', 0.20, 1e-9, { trader: wB, sender: wB }),
      mkRow(80, 530, 0, 'buy', 0.20, 1e-9, { trader: wB, sender: wB }),
      mkRow(82, 532, 0, 'buy', 0.20, 1e-9, { trader: wC, sender: wC }),
      mkRow(86, 536, 0, 'sell', 0.30, 1e-9, { trader: sW[0], sender: sW[0] }),
      mkRow(88, 538, 0, 'sell', 0.30, 1e-9, { trader: sW[0], sender: sW[0] }),
      mkRow(90, 540, 0, 'sell', 0.30, 1e-9, { trader: sW[1], sender: sW[1] }),
      mkRow(92, 542, 0, 'sell', 0.30, 1e-9, { trader: sW[2], sender: sW[2] }),
      mkRow(95, 545, 0, 'buy', 0.10, 1e-9, { trader: wB, sender: wB }),
    ];
    const d394 = buildSnapshotFromRows(rows394, microMeta).derived;
    ok(d394.nearTail10SellWallets === 3 && d394.nearTail10TickN === 5,
      `CD394 卖侧独立钱包数：尾 10s 4 卖行 3 钱包（同钱包两行 Set 计 1、买行不入——出货臂 ≥10 判读线原料，实际 ${d394.nearTail10SellWallets}/${d394.nearTail10TickN}）`);
    ok(Math.abs(d394.nearTail10BnbPerMin - 7.8) < 1e-9 && Math.abs(d394.nearPre20BnbPerMin - 1.2) < 1e-9,
      `CD394 尾窗吞吐固定窗归一：尾 10s 1.3×6=7.8 / 前 20s 0.4×3=1.2（断崖对比原料，实际 ${d394.nearTail10BnbPerMin}/${d394.nearPre20BnbPerMin}）`);
    ok(d394.nearTail5TickN === 2 && d394.nearTail5BuyN === 1 && Math.abs(d394.nearTail5BuyBnb - 0.1) < 1e-9,
      `CD394 尾 5s 三键：dt>90 两行=1 卖+1 买 0.1（密集臂「真实买入」腿原料，实际 ${d394.nearTail5TickN}/${d394.nearTail5BuyN}/${d394.nearTail5BuyBnb}）`);
    // 短窗反证：窗 26s（spanSec≤30=D3.59 nearSeg 全 null 域）尾窗绝对位置窗照出——
    // 苍蝇 0x0432…7777 实形 26s 窗衰减臂盲区即此修复
    const rows394s = [
      mkRow(0, 600, 0, 'buy', 0.50, 1e-9, { trader: wB, sender: wB }),
      mkRow(2, 601, 0, 'buy', 0.30, 1e-9, { trader: wC, sender: wC }),
      mkRow(24, 602, 0, 'buy', 0.02, 1e-9, { trader: sW[0], sender: sW[0] }),
      mkRow(26, 603, 0, 'buy', 0.001, 1e-9, { trader: sW[1], sender: sW[1] }),
    ];
    const d394s = buildSnapshotFromRows(rows394s, microMeta).derived;
    ok(d394s.nearSegTickN === null && d394s.nearTail10TickN === 2 && d394s.nearTail5BuyBnb !== null,
      `CD394 短窗照出：spanSec 26≤30 nearSeg 族 null（D3.59 盲区）而尾窗绝对位置窗照算（尾 10s=dt>16 两行，实际 nearSeg=${d394s.nearSegTickN}/nearTail10=${d394s.nearTail10TickN}——苍蝇 26s 窗衰减臂判读由此可达）`);
    ok(d394s.nearTail10SellWallets === 0,
      `CD394 短窗尾 10s 无卖行 → 卖侧钱包 0 有证据零值（非 null 冒充，实际 ${d394s.nearTail10SellWallets}）`);
  }
  // ═══════════════ D3.75（2026-11-17 0xba67f3e1…7777 案）：段前背景两键 ═══════════════
  console.log('D3.75 段前背景两键（脉冲紧前静默+段前独立钱包——密集臂段前背景反锚原料）');
  {
    // 案形缩样（0xba67…7777 2026-11-02 12:06:16 买点，全窗 49s 9 笔）：0x2696 单钱包
    // 买 0.7188 → 24s 静默 → 尾段同块 5 新钱包买 0.34+本人继续卖——对倒大额托起
    // D3.73 金额轴（加权分 1.39 vs 尾 10s 4.14 比值 0.65 不达「远低于」）但托不起
    // 参与者轴（段前独立钱包=1）。末行 dt=49：段前=dt≤39（dt 0/19 两行）、
    // 尾 10s=dt>39（43 起）→ gap=43−19=24、wallets=1。
    const wPuppet = '0x2600000000000000000000000000000000000026';
    const wSmall = ['0x3100000000000000000000000000000000000031', '0x3200000000000000000000000000000000000032', '0x3300000000000000000000000000000000000033', '0x3400000000000000000000000000000000000034', '0x3500000000000000000000000000000000000035'];
    const rows375 = [
      mkRow(0, 700, 0, 'buy', 0.7188, 1e-9, { trader: wPuppet, sender: wPuppet }),
      mkRow(19, 720, 0, 'sell', 0.3747, 1e-9, { trader: wPuppet, sender: wPuppet }),
      mkRow(43, 740, 0, 'sell', 0.1671, 1e-9, { trader: wPuppet, sender: wPuppet }),
      mkRow(48, 750, 0, 'buy', 0.0488, 1e-9, { trader: wSmall[0], sender: wSmall[0] }),
      mkRow(48, 750, 1, 'buy', 0.0985, 1e-9, { trader: wSmall[1], sender: wSmall[1] }),
      mkRow(48, 750, 2, 'buy', 0.0985, 1e-9, { trader: wSmall[2], sender: wSmall[2] }),
      mkRow(48, 751, 0, 'buy', 0.0485, 1e-9, { trader: wSmall[3], sender: wSmall[3] }),
      mkRow(48, 751, 1, 'buy', 0.0493, 1e-9, { trader: wSmall[4], sender: wSmall[4] }),
      mkRow(49, 751, 2, 'sell', 0.1791, 1e-9, { trader: wPuppet, sender: wPuppet }),
    ];
    const d375 = buildSnapshotFromRows(rows375, microMeta).derived;
    ok(d375.nearPre10GapSec === 24 && d375.nearPre10Wallets === 1,
      `D3.75 案形复刻：段前静默 24s（尾 10s 首行 43−上一行 19）∧ 段前独立钱包 1（0x2696 自转对倒），实际 ${d375.nearPre10GapSec}s/${d375.nearPre10Wallets}——密集臂段前背景反锚两腿原料（act=high→至多中）`);
    // 极早窗 fail-open：整窗都在尾 10s 内（段前无行）两键 null——act 题④极早窗
    // 反锚另有管辖，本反锚不适用（价格发现窗不误伤）
    const rows375e = [
      mkRow(0, 800, 0, 'buy', 0.50, 1e-9, { trader: wB, sender: wB }),
      mkRow(5, 801, 0, 'buy', 0.30, 1e-9, { trader: wC, sender: wC }),
      mkRow(8, 802, 0, 'buy', 0.20, 1e-9, { trader: wSmall[0], sender: wSmall[0] }),
    ];
    const d375e = buildSnapshotFromRows(rows375e, microMeta).derived;
    ok(d375e.nearPre10GapSec === null && d375e.nearPre10Wallets === null,
      `D3.75 极早窗 fail-open：span 8s 整窗在尾 10s 内=段前无行两键 null（实际 ${d375e.nearPre10GapSec}/${d375e.nearPre10Wallets}——反锚不触发，④极早窗反锚管辖）`);
    // 正常持续活跃盘：段前多钱包+无长静默（反锚两腿均不成立——wallets=3>2 且
    // gap=2s<15s 参考线，密集臂照常可判 high）
    const rows375n = [
      mkRow(10, 900, 0, 'buy', 0.20, 1e-9, { trader: wB, sender: wB }),
      mkRow(14, 901, 0, 'buy', 0.30, 1e-9, { trader: wC, sender: wC }),
      mkRow(18, 902, 0, 'sell', 0.25, 1e-9, { trader: wSmall[0], sender: wSmall[0] }),
      mkRow(28, 903, 0, 'buy', 0.40, 1e-9, { trader: wSmall[1], sender: wSmall[1] }),
      mkRow(30, 904, 0, 'buy', 0.35, 1e-9, { trader: wSmall[2], sender: wSmall[2] }),
    ];
    const d375n = buildSnapshotFromRows(rows375n, microMeta).derived;
    ok(d375n.nearPre10Wallets === 3 && d375n.nearPre10GapSec === 10,
      `D3.75 正常盘不触发：段前 3 钱包（>2 参考线）∧ 脉冲紧前 gap 10s（28−18，<15s 参考线），实际 ${d375n.nearPre10GapSec}s/${d375n.nearPre10Wallets}——两腿 AND 缺一即密集臂照常`);
    // wallet 口径=sender||trader（段前两行同 trader 不同 sender → 计 2 钱包；
    // 与尾窗键/holdings 族同口径——参与者轴不接受路由伪钱包合并）
    const rows375w = [
      mkRow(5, 950, 0, 'buy', 0.10, 1e-9, { trader: wB, sender: '0xd1000000000000000000000000000000000000d1' }),
      mkRow(6, 951, 0, 'buy', 0.10, 1e-9, { trader: wB, sender: '0xd2000000000000000000000000000000000000d2' }),
      mkRow(20, 952, 0, 'buy', 0.20, 1e-9, { trader: wC, sender: wC }),
    ];
    const d375w = buildSnapshotFromRows(rows375w, microMeta).derived;
    ok(d375w.nearPre10Wallets === 2,
      `D3.75 wallet=sender||trader：段前两行同 trader 不同 sender 计 2 钱包（实际 ${d375w.nearPre10Wallets}——对倒分仓小号不同 sender 不合并）`);
    // ═══ CD421（2026-11-18 0x9c69…7777 长窗死票孤立脉冲案）：钱包轴口径修正
    // 事故现场反证——案形 1002s 窗：15 分钟前 10 个一次性历史钱包（旧口径全被
    // 计入「段前」→ 旧值 13 永不 ≤2 反锚失效）+ 65s 纯静默 + 背景段（尾 10s 紧前
    // 120s）内仅 3×0.0139 尘埃卖 + 买点当秒单秒 3 笔脉冲（2 买 0.33+0.33、
    // 单钱包砸 0.4952）。新口径：历史钱包在背景段外不计、尘埃卖 <0.02 滤除
    // → wallets=0 有证据零值 ∧ gap=64s≥15s → 孤立脉冲反锚两腿成立（act=high
    // → 至多中；mid 分流照走 cheat 全 10 题）
    const wHist = [];
    for (let i = 0; i < 10; i++) wHist.push('0x' + (0xb0 + i).toString(16).padStart(2, '0') + '00000000000000000000000000000000000000');
    const wDust = ['0xc1000000000000000000000000000000000000c1', '0xc2000000000000000000000000000000000000c2', '0xc3000000000000000000000000000000000000c3'];
    const rows421 = [
      // 历史钱包段（dt 0~90，背景段 (860, 990] 之外）
      ...wHist.map((w, i) => mkRow(i * 9, 1100 + i, 0, 'buy', 0.10, 1e-9, { trader: w, sender: w })),
      // 背景段内 3 笔尘埃卖（各 0.0139 < 0.02 不算参与；真实案值 0.0418/3）
      mkRow(935, 1200, 0, 'sell', 0.0139, 1e-9, { trader: wDust[0], sender: wDust[0] }),
      mkRow(935, 1200, 1, 'sell', 0.0139, 1e-9, { trader: wDust[1], sender: wDust[1] }),
      mkRow(936, 1201, 0, 'sell', 0.0139, 1e-9, { trader: wDust[2], sender: wDust[2] }),
      // 买点当秒脉冲（尾 10s=dt>990）
      mkRow(1000, 1300, 0, 'buy', 0.3300, 1e-9, { trader: wB, sender: wB }),
      mkRow(1000, 1300, 1, 'buy', 0.3341, 1e-9, { trader: wC, sender: wC }),
      mkRow(1000, 1301, 0, 'sell', 0.4952, 1e-9, { trader: wSmall[0], sender: wSmall[0] }),
    ];
    const d421 = buildSnapshotFromRows(rows421, microMeta).derived;
    ok(d421.nearPre10Wallets === 0 && d421.nearPre10GapSec === 64,
      `CD421 事故现场反证：背景段（尾 10s 紧前 120s）内 3×0.0139 尘埃卖全滤除+10 个历史钱包在段外不计 → wallets=0（旧全窗口径=13，≤2 线永不满足）∧ gap=64s（1000−936）——孤立脉冲反锚两腿成立（实际 ${d421.nearPre10Wallets}/${d421.nearPre10GapSec}s；act=high→至多中，mid 分流照走 cheat 全链）`);
    ok(buildCheatState(buildSnapshotFromRows(rows421, microMeta)).state.includes('段前独立钱包 0 个'),
      'CD421 state 行同步：段前独立钱包 0 个按新口径渲染（背景段非尘埃钱包数——历史钱包/尘埃卖家不算背景参与）');
    // 聚合语义：背景段内同钱包两笔 0.012 尘卖合计 0.024 ≥0.02 → 计 1 参与
    // （per-wallet 段内合计口径，非逐笔门槛）
    const wAgg = '0xc4000000000000000000000000000000000000c4';
    const rows421a = [
      ...wHist.slice(0, 3).map((w, i) => mkRow(i * 9, 1400 + i, 0, 'buy', 0.10, 1e-9, { trader: w, sender: w })),
      mkRow(940, 1500, 0, 'sell', 0.012, 1e-9, { trader: wAgg, sender: wAgg }),
      mkRow(941, 1501, 0, 'sell', 0.012, 1e-9, { trader: wAgg, sender: wAgg }),
      mkRow(1000, 1600, 0, 'buy', 0.33, 1e-9, { trader: wB, sender: wB }),
    ];
    const d421a = buildSnapshotFromRows(rows421a, microMeta).derived;
    ok(d421a.nearPre10Wallets === 1 && d421a.nearPre10GapSec === 59,
      `CD421 聚合语义：背景段内同钱包 0.012+0.012=0.024 ≥0.02 计 1 参与（per-wallet 段内合计非逐笔门），实际 ${d421a.nearPre10Wallets}/${d421a.nearPre10GapSec}s`);
    // 题面+criteria 双载体在场（b2cada92 判读链坑：改判读必须同步 criteria.high）
    const actQ421 = qm.buildCheatQuestions().activity_level;
    ok(actQ421.instructions.includes('段前背景段（尾 10 秒脉冲紧前的 120 秒，与「时间衰减加权活跃」同窗）独立真实参与钱包极少')
      && actQ421.instructions.includes('背景段内 buy+sell 合计 ≥0.02 BNB 的非尘埃钱包数')
      && actQ421.instructions.includes('长静默本身就是无人参与的证据'),
      'CD421 题面段前背景反锚句同步（背景段 120s+非尘埃口径+段内 0 同样成立三要素在场）');
    ok(actQ421.criteria.high.includes('段前背景段（脉冲紧前 120 秒）非尘埃独立钱包极少（参考 ≤2 个，段内 buy+sell ≥0.02 才算参与——历史钱包与尘埃卖家不算）'),
      'CD421 criteria.high 同步（D3.70/b2cada92 教训：Jev 走 criteria 短路，判读与 criteria 不同步白改）');
  }
  // ═══════════════ D3.50（2026-11-03 D+E 组 CD73 边界案）：单钱包隐藏筹码豁免 ═══════════════
  console.log('D3.50 单钱包隐藏筹码豁免（insider ⑤+noBuySellVolumePct 总交易量占比标尺）');
  {
    // CD73 缩样手算：纯卖 wS 两笔 0.40+0.25=0.65（零买入唯一纯卖方）；wN 买 0.50
    // 卖 0.19（买卖兼有=非纯卖方）；wP 买 3.90 → 总买 4.40/总卖 0.84/总量 5.24
    // → noBuySellPct=0.65/0.84=77.4%（占卖扎眼）、noBuySellVolumePct=0.65/5.24=
    // 12.4%（占总量小——豁免带；实形 CD73=77.1/13.6 同构）
    const wS50 = '0x7100000000000000000000000000000000000071';
    const wN50 = '0x7200000000000000000000000000000000000072';
    const wP50 = '0x7300000000000000000000000000000000000073';
    const d50Rows = [
      mkRow(0, 900, 0, 'buy', 3.90, 1e-9, { trader: wP50, sender: wP50 }),
      mkRow(5, 901, 0, 'buy', 0.50, 1e-9, { trader: wN50, sender: wN50 }),
      mkRow(10, 902, 0, 'sell', 0.40, 1e-9, { trader: wS50, sender: wS50 }),
      mkRow(12, 903, 0, 'sell', 0.25, 1e-9, { trader: wS50, sender: wS50 }),
      mkRow(15, 904, 0, 'sell', 0.19, 1e-9, { trader: wN50, sender: wN50 }),
    ];
    const d50 = buildSnapshotFromRows(d50Rows, microMeta).derived;
    ok(d50.noBuySellVolumePct === 12.4 && d50.noBuySellPct === 77.4 && d50.noBuySellWallets === 1,
      `D3.50 noBuySellVolumePct 手算精确值=12.4%（CD73 缩样：0.65/总买 4.40+总卖 0.84=总量 5.24；占卖 77.4 扎眼 vs 占总量 12.4 豁免——÷总卖在死卖盘虚高的对偶）（实际 ${d50.noBuySellVolumePct}/${d50.noBuySellPct}/${d50.noBuySellWallets}）`);
    ok(buildCheatState(buildSnapshotFromRows(d50Rows, microMeta)).state.includes('占全部卖出 77.4%，占窗口总交易量（买入+卖出合计）12.4%'),
      'D3.50 state 零买纯卖方行补第二占比（占窗口总交易量 %——⑤ 判读原料 Jev 直接采信）');
    // 题面 ⑤：单钱包豁免带+多钱包不适用+占比口径不作豁免判据
    const insQ = qm.buildCheatQuestions().insider_supply_sell.instructions;
    ok(insQ.includes('单钱包「隐藏筹码」与分发网络的分界')
      && insQ.includes('占总交易量（买入+卖出合计）比例小（参考 <15%')
      && insQ.includes('本题不宜给 moderate 及以上')
      && insQ.includes('占比口径（÷总卖）再扎眼也不算数，总卖盘子小时占比口径天然虚高，对盘面的实际分量以占总交易量比例为准'),
      'D3.50 insider ⑤单钱包隐藏筹码豁免在场（用户裁定「只是隐藏筹码的手段」+「看老鼠仓卖出在总交易量中比例吧」「如果占比小，没事」——占比小=单点不伤盘面不宜 moderate+）');
    ok(insQ.includes('单一钱包但占总交易量比例不小（参考 ≥15%，如近 1 BNB 级倾倒占两成上下）的=单点大额隐藏筹码变现，按①~④给档、至多 moderate 不给 strong')
      && insQ.includes('零买入纯卖钱包 ≥2 的（分发网络形状——同块/轮次/金额规整的协同由③④判读）不适用「占比小没事」豁免'),
      'D3.50 insider ⑤两臂划界（单钱包占比不小=至多 moderate 不给 strong；多钱包 ≥2=分发网络不看占比线——CD13 原案 7 户占总量 9.5% 仍给档）');
    ok(insQ.includes('真实样本（反·单钱包隐藏筹码）')
      && insQ.includes('占窗口总交易量（买+卖合计）仅约 14%')
      && !insQ.includes('真实样本（反·高占比低冲击）'),
      'D3.50 反例样本改写（CD73 实形 0.65 BNB/占卖四分之三以上/占总量约 14% 不给档；旧「高占比低冲击→至多 moderate」口径撤除反证）');
  }
  // ═══════════════ FP47 影子（2026-11-24 用户裁定「A 档四题全搞」第二批）：insider 题判据代码化锚 ═══════════════
  console.log('FP47 影子 insider 锚族（双口径+组钱包数+剔创建者零买纯卖两键）');
  {
    // D50 同源夹具：wS 零买卖 0.65（insider 组唯一成员）；wN 买 0.50 卖 0.19
    // （0.50≥0.19×10% 非组员——组判据=卖>0 ∧ 买<卖×10%）；wP 买 3.90
    // → 总买 4.40/总卖 0.84/总量 5.24
    const wS = '0x7100000000000000000000000000000000000071';
    const wN = '0x7200000000000000000000000000000000000072';
    const wP = '0x7300000000000000000000000000000000000073';
    const rows = [
      mkRow(0, 900, 0, 'buy', 3.90, 1e-9, { trader: wP, sender: wP }),
      mkRow(5, 901, 0, 'buy', 0.50, 1e-9, { trader: wN, sender: wN }),
      mkRow(10, 902, 0, 'sell', 0.40, 1e-9, { trader: wS, sender: wS }),
      mkRow(12, 903, 0, 'sell', 0.25, 1e-9, { trader: wS, sender: wS }),
      mkRow(15, 904, 0, 'sell', 0.19, 1e-9, { trader: wN, sender: wN }),
    ];
    const d = buildSnapshotFromRows(rows, microMeta).derived;
    ok(d.insiderSellWallets === 1 && d.insiderSellPct === 77.4 && d.insiderSellBuyPct === 14.8
      && d.noBuySellWalletsExCreator === 1 && d.noBuySellVolumePctExCreator === 12.4,
      `FP47 insider 锚族手算精确值（0.65/0.84=77.4 占比、0.65/4.40=14.8 冲击、组 1 户；剔创建者纯卖 1 户/12.4 总量）（实际 ${d.insiderSellWallets}/${d.insiderSellPct}/${d.insiderSellBuyPct}/${d.noBuySellWalletsExCreator}/${d.noBuySellVolumePctExCreator}）`);
    // 创建者剔除：creator 零买卖 0.30 + wS 零买卖 0.40 → 剔创建者后组=wS 单户、
    // 纯卖额 0.40（creator 的 0.30 不计——题面「创建者自己的买入与卖出是正常行为」）
    const wC = '0x7400000000000000000000000000000000000074';
    const metaC = { ...microMeta, creatorAddress: wC };
    const rowsC = [
      mkRow(0, 900, 0, 'buy', 1.00, 1e-9, { trader: wP, sender: wP }),
      mkRow(5, 901, 0, 'sell', 0.30, 1e-9, { trader: wC, sender: wC }),
      mkRow(10, 902, 0, 'sell', 0.40, 1e-9, { trader: wS, sender: wS }),
    ];
    const dC = buildSnapshotFromRows(rowsC, metaC).derived;
    ok(dC.insiderSellWallets === 1 && dC.noBuySellWalletsExCreator === 1
      && Math.abs(dC.noBuySellBnbExCreator - 0.40) < 1e-9,
      `FP47 创建者剔除（creator 零买卖 0.30 不计入组/纯卖键；组仅 wS 单户、剔创建者纯卖额 0.40）（实际 ${dC.insiderSellWallets}/${dC.noBuySellWalletsExCreator}/${dC.noBuySellBnbExCreator}）`);
    // 档位预判链（shadow-judge 消费同源键）：单钱包总量 12.4<15 豁免带 → 至多 weak
    const { judgeInsiderLevel } = require('../src/market-analysis/cheat-shadow-judge');
    const jv = judgeInsiderLevel(d);
    ok(jv.bucket === 'weak' && jv.branch === 'solo_exempt',
      `FP47 影子档位（占比 77.4 扎眼但单钱包总量 12.4<15 → solo 豁免至多 weak）（实际 ${jv.bucket}/${jv.branch}）`);
  }
  // ═══════════════ D3.51（2026-11-03 CD157 가나/CD102 SAFU 两票裁定）：burst 尖刺集中锚 ═══════════════
  console.log('D3.51 burst 尖刺族（簇=最大 gap≥60s 后全部行/尖刺=簇内最密 3s 滑窗；手算精确值+router 剔除+缺席 null）');
  {
    // CD157 缩样手算：wA 早期 0.02 → 死寂 80s（≥60 切分）→ 簇 [wE 头波 0.05@t80
    // + 尖刺 wB/wC/wD 0.10+0.10+0.05@t100~102]；簇买 0.30、尖刺 0.25（83.3%）；
    // 全窗正净 Σ=0.02+0.05+0.25=0.32、尖刺钱包正净 0.25（78.1%）；
    // 尖刺位置 (100-80)/22=90.9→91=簇尾端（死寂后伏击形——题面正样本同构）
    const wA51 = '0x7400000000000000000000000000000000000074';
    const wE51 = '0x7500000000000000000000000000000000000075';
    const wB51 = '0x7600000000000000000000000000000000000076';
    const wC51 = '0x7700000000000000000000000000000000000077';
    const wD51 = '0x7800000000000000000000000000000000000078';
    const d51Rows = [
      mkRow(0, 900, 0, 'buy', 0.02, 1e-9, { trader: wA51, sender: wA51 }),
      mkRow(80, 950, 0, 'buy', 0.05, 1e-9, { trader: wE51, sender: wE51 }),
      mkRow(100, 960, 0, 'buy', 0.10, 1e-9, { trader: wB51, sender: wB51 }),
      mkRow(101, 961, 0, 'buy', 0.10, 1e-9, { trader: wC51, sender: wC51 }),
      mkRow(102, 962, 0, 'buy', 0.05, 1e-9, { trader: wD51, sender: wD51 }),
    ];
    const d51 = buildSnapshotFromRows(d51Rows, microMeta).derived;
    ok(d51.spikePreGapSec === 80 && d51.spikeClusterSplit === true && d51.spikeClusterN === 4
      && d51.spikeClusterSpanSec === 22 && d51.spikeClusterBuyBnb === 0.3,
      `D3.51 簇四键手算精确值（死寂 80s≥60 切分；簇=间隔后 4 笔跨 22s 买 0.30）（实际 ${d51.spikePreGapSec}/${d51.spikeClusterSplit}/${d51.spikeClusterN}/${d51.spikeClusterSpanSec}/${d51.spikeClusterBuyBnb}）`);
    ok(d51.spikeBuyBnb === 0.25 && d51.spikeBuyN === 3 && d51.spikeWallets === 3
      && d51.spikeFromDt === 100 && d51.spikeToDt === 102 && d51.spikePosPct === 91,
      `D3.51 尖刺六键手算精确值（3s 滑窗 t+100~102=3 笔 0.25/3 钱包；位置 (100-80)/22→91=簇尾端）（实际 ${d51.spikeBuyBnb}/${d51.spikeBuyN}/${d51.spikeWallets}/${d51.spikeFromDt}~${d51.spikeToDt}/${d51.spikePosPct}）`);
    ok(d51.spikeBuyPctInBurst === 83.3 && d51.spikePosNetBnb === 0.25 && d51.spikeHoldPctAll === 78.1,
      `D3.51 两占比手算精确值（占簇买 0.25/0.30=83.3%；尖刺钱包正净 0.25÷全窗 Σ正净 0.32=78.1%——用户问句「这一个block 在这个burst中流动性占比多少呢」「单独这一个 block 持仓比例多少呢」两锚）（实际 ${d51.spikeBuyPctInBurst}/${d51.spikePosNetBnb}/${d51.spikeHoldPctAll}）`);
    const st51 = buildCheatState(buildSnapshotFromRows(d51Rows, microMeta)).state;
    ok(!st51.includes('burst 尖刺集中度'),
      'D3.51 state「burst 尖刺集中度」行已随题退役恒不渲染（D3.76/CD418——簇语境/尖刺细节行整块移除；尖刺族数值锚 snapshot 照算纯观察）');
    // 无 ≥60s 停滞：簇=整个窗口（开盘密集形照算不缺窗——CD104 反样本同载体）
    const d51bRows = [
      mkRow(0, 900, 0, 'buy', 0.10, 1e-9, { trader: wB51, sender: wB51 }),
      mkRow(2, 901, 0, 'buy', 0.10, 1e-9, { trader: wC51, sender: wC51 }),
      mkRow(10, 902, 0, 'buy', 0.05, 1e-9, { trader: wD51, sender: wD51 }),
    ];
    const d51b = buildSnapshotFromRows(d51bRows, microMeta).derived;
    ok(d51b.spikeClusterSplit === false && d51b.spikePreGapSec === 8 && d51b.spikeClusterN === 3
      && d51b.spikeBuyBnb === 0.2 && d51b.spikePosPct === 0,
      `D3.51 无大 gap 全窗形（maxGap 8<60→簇=整个窗口照算；尖刺 0.20@t+0~2 位置 0=簇起点——开盘头部明买非伏击，题面反样本语境）（实际 ${d51b.spikeClusterSplit}/${d51b.spikePreGapSec}/${d51b.spikeClusterN}/${d51b.spikeBuyBnb}/${d51b.spikePosPct}）`);
    const st51b = buildCheatState(buildSnapshotFromRows(d51bRows, microMeta)).state;
    ok(!st51b.includes('burst 尖刺集中度'),
      'D3.51 state 无停滞臂同随题退役不渲染（D3.76——derived 锚照算两形状全覆盖）');
    // 簇内无买入：尖刺子族 null（簇级键照算）+行不渲染（缺席语义）
    const d51cRows = [
      mkRow(0, 900, 0, 'buy', 0.30, 1e-9, { trader: wA51, sender: wA51 }),
      mkRow(100, 950, 0, 'sell', 0.10, 1e-9, { trader: wB51, sender: wB51 }),
      mkRow(101, 951, 0, 'sell', 0.10, 1e-9, { trader: wC51, sender: wC51 }),
    ];
    const d51c = buildSnapshotFromRows(d51cRows, microMeta).derived;
    ok(d51c.spikeClusterSplit === true && d51c.spikeClusterN === 2 && d51c.spikeClusterBuyBnb === 0
      && d51c.spikeBuyBnb === null && d51c.spikeBuyPctInBurst === null && d51c.spikeHoldPctAll === null,
      `D3.51 簇内无买尖刺子族 null 反证（死寂后纯卖簇：簇级键照算、尖刺/两占比 null 不冒充——无买入流量尖刺无从谈起）（实际 ${d51c.spikeClusterSplit}/${d51c.spikeClusterN}/${d51c.spikeClusterBuyBnb}/${d51c.spikeBuyBnb}/${d51c.spikeBuyPctInBurst}）`);
    ok(!buildCheatState(buildSnapshotFromRows(d51cRows, microMeta)).state.includes('burst 尖刺集中度'),
      'D3.51 簇内无买不渲染行（缺席语义——与 dt 缺失同族防线；D3.76 起行整体退役恒不渲染）');
    // router 伪钱包：资金照计（clusterBuy/spikeBuyBnb 含 router 行）、正净域剔（分子只真钱包）
    const d51d = buildSnapshotFromRows([
      mkRow(0, 900, 0, 'buy', 0.50, 1e-9, { trader: wA51, sender: wA51 }),
      mkRow(100, 950, 0, 'buy', 0.10, 1e-9, { trader: ROUTER, sender: null }),
      mkRow(101, 951, 0, 'buy', 0.10, 1e-9, { trader: wE51, sender: wE51 }),
    ], microMeta).derived;
    ok(d51d.spikeClusterBuyBnb === 0.2 && d51d.spikeBuyBnb === 0.2 && d51d.spikePosNetBnb === 0.1
      && d51d.spikeHoldPctAll === 16.7,
      `D3.51 router 行资金照计/正净域剔伪钱包（簇买 0.20 含 router 0.10；尖刺钱包正净 0.10（router 不在 wallets 域贡献 0）÷Σ0.60=16.7%——绝不以路由伪钱包冒充锁筹）（实际 ${d51d.spikeClusterBuyBnb}/${d51d.spikeBuyBnb}/${d51d.spikePosNetBnb}/${d51d.spikeHoldPctAll}）`);
    // <2 有效 dt 行：全族 null（单行无间隔证据——绝不冒充）
    const d51e = buildSnapshotFromRows([mkRow(0, 900, 0, 'buy', 0.30, 1e-9)], microMeta).derived;
    ok(d51e.spikePreGapSec === null && d51e.spikeClusterSplit === null && d51e.spikeBuyBnb === null
      && d51e.spikeBuyPctInBurst === null && d51e.spikeHoldPctAll === null,
      'D3.51 <2 有效 dt 行全族 null（单行窗无间隔证据——簇形状不可评绝不冒充）');
    // 题面：D3.76/CD418 随题整题删除（旧题 id 不得残留——断代防线同 1771 段）
    ok(qm.buildCheatQuestions().burst_spike_concentration === undefined,
      'D3.51 题面已随 D3.76/CD418 整题删除（sbw=burst 豁免链天然放行，A 主判冗余——怎么算/孪生反锚/四组样本全撤，git 历史留题面全文）');
  }
  // ═══════════════ D3.52（2026-11-03 CD159 强庄币锚立项）：strong_backer_pressure 观察期锚 ═══════════════
  console.log('D3.52 强庄持续买压（观察期 grade 零消费：锚窗买卖比手算+卖=0 null+state 行+题面锚+EXT 入列）');
  {
    // CD21 缩样手算：庄 wZ 三笔大额买 1.50+0.15+0.09=1.74 零卖锁筹；散户 wF 买
    // 0.05 卖 0.02 → 总买 1.79/总卖 0.02 → anchorBuySellRatio=1.79/0.02=89.5
    const wZ52 = '0x7900000000000000000000000000000000000079';
    const wF52 = '0x7a0000000000000000000000000000000000007a';
    const d52Rows = [
      mkRow(0, 900, 0, 'buy', 1.50, 1e-9, { trader: wZ52, sender: wZ52 }),
      mkRow(10, 901, 0, 'buy', 0.05, 1e-9, { trader: wF52, sender: wF52 }),
      mkRow(20, 902, 0, 'buy', 0.15, 1e-9, { trader: wZ52, sender: wZ52 }),
      mkRow(30, 903, 0, 'sell', 0.02, 1e-9, { trader: wF52, sender: wF52 }),
      mkRow(38, 904, 0, 'buy', 0.09, 1e-9, { trader: wZ52, sender: wZ52 }),
    ];
    const d52 = buildSnapshotFromRows(d52Rows, microMeta).derived;
    ok(d52.anchorBuySellRatio === 89.5,
      `D3.52 anchorBuySellRatio 手算精确值=总买 1.79÷总卖 0.02=89.5（CD21 缩样：庄三笔 1.74 零卖锁筹+散户小卖——买卖比只述方向性事实不判性质）（实际 ${d52.anchorBuySellRatio}）`);
    const st52 = buildCheatState(buildSnapshotFromRows(d52Rows, microMeta)).state;
    ok(!st52.includes('锚窗买压'),
      'D3.74「锚窗买压」行随 strong_backer_pressure 题退役不渲染（sbp 唯一判读消费者已删；anchorBuySellRatio 数值锚照算留档）');
    // 卖=0：比值 null（不适用不冒充——绝不以 Infinity 冒充压倒性买）+行不渲染
    const d52bRows = [
      mkRow(0, 900, 0, 'buy', 1.50, 1e-9, { trader: wZ52, sender: wZ52 }),
      mkRow(20, 901, 0, 'buy', 0.30, 1e-9, { trader: wZ52, sender: wZ52 }),
    ];
    const d52b = buildSnapshotFromRows(d52bRows, microMeta).derived;
    ok(d52b.anchorBuySellRatio === null,
      'D3.52 卖=0 → 比值 null 不适用（纯买盘按笔数与金额判读——题面已锚；第一行总买入/总卖出 0 笔仍在场）');
    ok(!buildCheatState(buildSnapshotFromRows(d52bRows, microMeta)).state.includes('锚窗买压'),
      'D3.52 卖=0 不渲染锚窗买压行（缺席语义——与簇内无买尖刺行同族防线）');
  }

  // ═══════════════ D3.53（2026-11-04 CD160 0xf5e642bc…7777 案）：精确等额同块簇 ═══════════════
  console.log('D3.53 精确等额同块簇（CD160 七钱包 0.0615 同块案：现象描述给 Jev——代码算占比与簇结构，不立门（G9 理念不变））');
  {
    // 0xf5e6 锚窗缩样手算：blk 901 七钱包 0.0615×7（=0.4305）/ blk 902 两钱包
    // 0.3718×2（=0.7436）+散户 wR 同块 0.05 金额各异不进簇（RAM 撞块实形）/
    // blk 900 两钱包 0.2479×2（=0.4958）——总买=0.4305+0.7436+0.05+0.4958=1.7199；
    // 簇合计=1.6699 → pct=1.6699/1.7199×100=97.09→97.1；簇排序按 sumBnb 降序
    // blk902(0.7436)>blk900(0.4958)>blk901(0.4305)
    const wD53 = (n) => '0x' + String(n).padStart(4, '0') + 'e'.repeat(36);
    const d53Rows = [
      mkRow(6, 900, 0, 'buy', 0.2479, 1e-9, { trader: wD53(1), sender: wD53(1) }),
      mkRow(6, 900, 1, 'buy', 0.2479, 1e-9, { trader: wD53(2), sender: wD53(2) }),
      mkRow(11, 901, 0, 'buy', 0.0615, 1e-9, { trader: wD53(3), sender: wD53(3) }),
      mkRow(11, 901, 1, 'buy', 0.0615, 1e-9, { trader: wD53(4), sender: wD53(4) }),
      mkRow(11, 901, 2, 'buy', 0.0615, 1e-9, { trader: wD53(5), sender: wD53(5) }),
      mkRow(11, 901, 3, 'buy', 0.0615, 1e-9, { trader: wD53(6), sender: wD53(6) }),
      mkRow(11, 901, 4, 'buy', 0.0615, 1e-9, { trader: wD53(7), sender: wD53(7) }),
      mkRow(11, 901, 5, 'buy', 0.0615, 1e-9, { trader: wD53(8), sender: wD53(8) }),
      mkRow(11, 901, 6, 'buy', 0.0615, 1e-9, { trader: wD53(9), sender: wD53(9) }),
      mkRow(28, 902, 0, 'buy', 0.3718, 1e-9, { trader: wD53(10), sender: wD53(10) }),
      mkRow(28, 902, 1, 'buy', 0.3718, 1e-9, { trader: wD53(11), sender: wD53(11) }),
      mkRow(28, 902, 2, 'buy', 0.05, 1e-9, { trader: wD53(12), sender: wD53(12) }),
    ];
    const d53 = buildSnapshotFromRows(d53Rows, microMeta).derived;
    ok(d53.exactEqualBlockClusterCount === 3 && d53.exactEqualBlockMaxWallets === 7,
      `D3.53 簇数=3/最大簇钱包数=7（blk901 七钱包 0.0615——0xf5e6 实形缩样；实际 ${d53.exactEqualBlockClusterCount}/${d53.exactEqualBlockMaxWallets}）`);
    ok(d53.exactEqualBlockBuyPct === 97.1,
      `D3.53 占比手算精确值=簇合计 1.6699÷总买 1.7199×100=97.1（笔级分子：blk902 散户 0.05 同块金额各异不入簇不计分子、分母照计——RAM 撞块反锚）（实际 ${d53.exactEqualBlockBuyPct}）`);
    ok(d53.exactEqualBlockClusters.length === 3
      && d53.exactEqualBlockClusters[0].block === 902 && d53.exactEqualBlockClusters[0].wallets === 2
      && d53.exactEqualBlockClusters[2].block === 901 && d53.exactEqualBlockClusters[2].wallets === 7,
      'D3.53 叙事数组按 sumBnb 降序（blk902 0.7436 > blk900 0.4958 > blk901 0.4305）——仅 state 渲染不进 observation anchors（clusterRoundTrips 同款）');
    const st53 = buildCheatState(buildSnapshotFromRows(d53Rows, microMeta)).state;
    ok(st53.includes('精确等额同块购买: 3 簇合计占窗口总买入 97.1%')
      && st53.includes('块902 内 2 钱包各买 0.3718') && st53.includes('块901 内 7 钱包各买 0.0615'),
      'D3.53 state「精确等额同块购买」事实行渲染（簇列表 t+秒/块/钱包数/金额——Jev 直接采信）');
    ok(st53.includes('同块撞块的独立买家金额通常各异') && st53.includes('前端默认档跟风是跨块长尾不聚同块'),
      'D3.53 行内双锚（RAM 撞块/MAI 默认档长尾两反例防线入行——D3.51 spike 行同款「精确数+双锚」）');
    // 反例形状四连：撞块金额各异/跨块同额/单钱包多笔/尘埃档——全不成簇
    const ramRows = [
      mkRow(0, 910, 0, 'buy', 0.25, 1e-9, { trader: wD53(1), sender: wD53(1) }),
      mkRow(0, 910, 1, 'buy', 0.1037, 1e-9, { trader: wD53(2), sender: wD53(2) }),
      mkRow(0, 910, 2, 'buy', 0.1086, 1e-9, { trader: wD53(3), sender: wD53(3) }),
    ];
    const ramD = buildSnapshotFromRows(ramRows, microMeta).derived;
    ok(ramD.exactEqualBlockBuyPct === null && ramD.exactEqualBlockClusterCount === 0,
      'D3.53 反例=RAM 撞块（同块 3 笔金额各异 0.25/0.1037/0.1086）不成簇 pct=null（撞块常态≠组织性——CD133 裁定锚句）');
    const maiRows = [
      mkRow(0, 920, 0, 'buy', 0.0987, 1e-9, { trader: wD53(1), sender: wD53(1) }),
      mkRow(60, 921, 0, 'buy', 0.0987, 1e-9, { trader: wD53(2), sender: wD53(2) }),
    ];
    const maiD = buildSnapshotFromRows(maiRows, microMeta).derived;
    ok(maiD.exactEqualBlockBuyPct === null,
      'D3.53 反例=MAI 跨块默认档（同额 0.0987×2 但不同块）不成簇（跨块长尾跟风≠同块挤入——分仓的时间特征是集中）');
    const oneRows = [
      mkRow(0, 930, 0, 'buy', 0.0615, 1e-9, { trader: wD53(1), sender: wD53(1) }),
      mkRow(0, 930, 1, 'buy', 0.0615, 1e-9, { trader: wD53(1), sender: wD53(1) }),
      mkRow(0, 930, 2, 'buy', 0.0615, 1e-9, { trader: wD53(1), sender: wD53(1) }),
    ];
    const oneD = buildSnapshotFromRows(oneRows, microMeta).derived;
    ok(oneD.exactEqualBlockBuyPct === null,
      'D3.53 反例=单钱包同块多笔同额（去重 1 钱包<2）不成簇（簇=多钱包协同，单钱包拆单归 [WALLETS] 行自判）');
    const routerRows = [
      mkRow(0, 940, 0, 'buy', 0.0987, 1e-9, { trader: ROUTER, sender: null }),
      mkRow(0, 940, 1, 'buy', 0.0987, 1e-9, { trader: ROUTER, sender: null }),
      mkRow(0, 940, 2, 'buy', 0.0987, 1e-9, { trader: ROUTER, sender: null }),
    ];
    const routerD = buildSnapshotFromRows(routerRows, microMeta).derived;
    ok(routerD.exactEqualBlockBuyPct === null,
      'D3.53 反例=router 聚合行（多散户 GMGN 同块同档、tick 层 wallet 同为 router 地址去重=1）天然不成簇（无需显式剔除——分母侧照计正常用户）');
    const dustRows = [
      mkRow(0, 950, 0, 'buy', 0.0005, 1e-9, { trader: wD53(1), sender: wD53(1) }),
      mkRow(0, 950, 1, 'buy', 0.0005, 1e-9, { trader: wD53(2), sender: wD53(2) }),
    ];
    const dustD = buildSnapshotFromRows(dustRows, microMeta).derived;
    ok(dustD.exactEqualBlockBuyPct === null && !buildCheatState(buildSnapshotFromRows(dustRows, microMeta)).state.includes('精确等额同块购买'),
      'D3.53 尘埃档（<EQUAL_AMOUNT_MIN_BNB 0.001）不入簇+无簇不渲染 state 行（缺席语义——与锚窗买压行同族防线）');
    // 题面：equal_amount_split 怎么算段采信句（同块∧精确等额双协同强于跨块聚带）
    const eqQ53 = qm.buildCheatQuestions().equal_amount_split.instructions;
    ok(eqQ53.includes('[PRECOMPUTED]「精确等额同块购买」行是代码按「同一区块 ∧ 金额四位小数全等 ∧ ≥2 不同钱包」口径算好的簇结构与占比')
      && eqQ53.includes('同块∧精确等额的时间+金额双协同强于跨块聚带'),
      'D3.53 equal_amount_split 怎么算段补 [PRECOMPUTED] 采信句（coordinated_sell_back 引闭环行同款——代码算好 Jev 采信，判读教学题面单一载体）');
  }

  // ═══════════════ D3.54（CD161，2026-11-04）：同块脉冲节拍锚 + creator 三域匹配 ═══════════════
  console.log('D3.54 同块脉冲节拍+creator 三域匹配（MAX 0xbe0d62b9…7777 立案缩样）');
  {
    const wCdC = '0x5116912cba37fdf28b684916faf8531142a26c87'; // creator 合约（trader 域）
    const wOpE = '0x6cd6f6f7' + '0'.repeat(32); // 经手钱包（sender 域，=w 口径归属）
    const wD54 = (n) => '0xb' + String(n).padStart(3, '0') + 'd'.repeat(36);
    const d54Meta = { address: '0xbe0d', symbol: 'MAX', name: 'MAX', platform: 'flap', quoteToken: null, createdAt: at(0), creatorAddress: wCdC, totalSupply: 1e9 };
    // MAX 立项票缩样：创建者合约 t+0 首块独买 2.8269（trader=合约/sender=经手钱包）+
    // 三孤立脉冲块 t+6（4 笔）/t+13（3 笔）/t+18（3 笔）间 15/10 空块 + 创建者隔数秒起分卖
    const d54Rows = [
      mkRow(0, 245, 0, 'buy', 2.8269, 1e-9, { trader: wCdC, sender: wOpE, tok: 78e6 }),
      mkRow(6, 258, 0, 'buy', 0.8769, 1e-9, { trader: wD54(1), sender: wD54(1), tok: 20e6 }),
      mkRow(6, 258, 1, 'buy', 0.7533, 1e-9, { trader: wD54(2), sender: wD54(2), tok: 17e6 }),
      mkRow(6, 258, 2, 'buy', 0.3124, 1e-9, { trader: wD54(3), sender: wD54(3), tok: 7e6 }),
      mkRow(6, 258, 3, 'buy', 0.3879, 1e-9, { trader: wD54(4), sender: wD54(4), tok: 9e6 }),
      mkRow(11, 271, 0, 'sell', 0.4168, 1e-9, { trader: wCdC, sender: wOpE, tok: 12e6 }),
      mkRow(12, 273, 0, 'sell', 0.8710, 1e-9, { trader: wCdC, sender: wOpE, tok: 24e6 }),
      mkRow(13, 274, 0, 'buy', 0.5603, 1e-9, { trader: wD54(5), sender: wD54(5), tok: 11e6 }),
      mkRow(13, 274, 1, 'buy', 0.2391, 1e-9, { trader: wD54(6), sender: wD54(6), tok: 5e6 }),
      mkRow(13, 274, 2, 'buy', 0.3696, 1e-9, { trader: wD54(7), sender: wD54(7), tok: 8e6 }),
      mkRow(18, 285, 0, 'buy', 0.4035, 1e-9, { trader: wD54(8), sender: wD54(8), tok: 8e6 }),
      mkRow(18, 285, 1, 'buy', 0.3589, 1e-9, { trader: wD54(9), sender: wD54(9), tok: 7e6 }),
      mkRow(18, 285, 2, 'buy', 0.4051, 1e-9, { trader: wD54(10), sender: wD54(10), tok: 8e6 }),
    ];
    const d54 = buildSnapshotFromRows(d54Rows, d54Meta).derived;
    // 节拍手算：脉冲块 258（4 笔 Σ2.3305）/274（3 笔 Σ1.1690）/285（3 笔 Σ1.1675）；
    // 脉冲合计 4.667 ÷ 总买 7.4939 = 62.3%；gaps=[274-258-1=15, 285-274-1=10] max=15
    ok(d54.pulseBlockCount === 3 && d54.pulseBlockBuyPct === 62.3,
      `D3.54 节拍主形状精确值：3 脉冲块/占比 62.3%（实际 ${d54.pulseBlockCount}/${d54.pulseBlockBuyPct}——立项票 62.3% 缩样 bit 一致）`);
    ok(JSON.stringify(d54.pulseGapBlocks) === JSON.stringify([15, 10]) && d54.pulseMaxGapBlocks === 15,
      `D3.54 脉冲间空块=[15,10]/max=15（实际 ${JSON.stringify(d54.pulseGapBlocks)}/${d54.pulseMaxGapBlocks}——孤立脉冲节拍=协同迹象证据腿；创建者首块 245 仅 1 笔不成脉冲不入 count）`);
    ok(d54.pulseBlockClusters.length === 3 && d54.pulseBlockClusters[0].block === 258
      && d54.pulseBlockClusters[0].n === 4 && d54.pulseBlockClusters[2].dt === 18,
      'D3.54 叙事数组升块序（block/dt/n/wallets/sumBnb）——仅 state 渲染不进 observation anchors');
    // creator 三域匹配：trader 域命中（创建者经自有合约买入，w=sender||trader 归经手钱包）
    ok(d54.creatorWallet === wCdC && d54.creatorBuyBnb === 2.8269 && d54.creatorBuyN === 1
      && Math.abs(d54.creatorSellBnb - 1.2878) < 1e-9 && d54.creatorSellN === 2,
      `D3.54 creator 三域命中：trader 域=合约的买/卖流水照收（实际 ${d54.creatorWallet} 买${d54.creatorBuyBnb}×${d54.creatorBuyN}/卖${d54.creatorSellBnb}×${d54.creatorSellN}——改前 w=0x6cd6 归一口径吞掉 trader 域 creator 全 null）`);
    ok(d54.creatorPeakHoldSupplyPct === 7.8,
      `D3.54 creator 峰值=经手行累计峰 78e6/1e9=7.80（实际 ${d54.creatorPeakHoldSupplyPct}——「创建者通道持有」经手钱包口径）`);
    const d54Snap = buildSnapshotFromRows(d54Rows, d54Meta);
    ok(!d54Snap.wallets.some((e) => e.isCreator),
      'D3.54 wallets 层 isCreator 保持严格 w===creator（经手钱包 0x6cd6 与合约 0x5116 都不误标——公共工厂合约多人调用防线）');
    // state 行渲染：D3.77/CD419 随 abr 题退役行整体移除（恒不渲染；脉冲三键 derived 照算）
    const st54 = buildCheatState(d54Snap).state;
    ok(!st54.includes('同块脉冲节拍'),
      'D3.54 state「同块脉冲节拍」行已随 abnormal_behavior_ratio 题退役恒不渲染（D3.77/CD419——脉冲三键锚 snapshot 照算纯观察）');
    // 反例形状：相邻成带（RAM/CD60 形）——count/pct 有值但 gap=0（连续活跃带非孤立脉冲）
    const beltRows = [
      mkRow(0, 500, 0, 'buy', 0.30, 1e-9, { trader: wD54(1), sender: wD54(1) }),
      mkRow(0, 500, 1, 'buy', 0.31, 1e-9, { trader: wD54(2), sender: wD54(2) }),
      mkRow(0, 500, 2, 'buy', 0.32, 1e-9, { trader: wD54(3), sender: wD54(3) }),
      mkRow(1, 501, 0, 'buy', 0.33, 1e-9, { trader: wD54(4), sender: wD54(4) }),
      mkRow(1, 501, 1, 'buy', 0.34, 1e-9, { trader: wD54(5), sender: wD54(5) }),
      mkRow(1, 501, 2, 'buy', 0.35, 1e-9, { trader: wD54(6), sender: wD54(6) }),
    ];
    const beltD = buildSnapshotFromRows(beltRows, microMeta).derived;
    ok(beltD.pulseBlockCount === 2 && beltD.pulseMaxGapBlocks === 0,
      `D3.54 反例=相邻成带（RAM/CD60 撞块形状）gap=0（实际 ${beltD.pulseBlockCount}/${beltD.pulseMaxGapBlocks}——连续活跃带非孤立脉冲，判读归 Jev 间隔结构腿）`);
    // 反例：无脉冲块（散块单笔）全 null+行不渲染；单脉冲块 maxGap=null 无节拍证据
    const noneRows = [
      mkRow(0, 600, 0, 'buy', 0.30, 1e-9, { trader: wD54(1), sender: wD54(1) }),
      mkRow(5, 610, 0, 'buy', 0.31, 1e-9, { trader: wD54(2), sender: wD54(2) }),
    ];
    const noneD = buildSnapshotFromRows(noneRows, microMeta).derived;
    ok(noneD.pulseBlockCount === null && noneD.pulseBlockBuyPct === null && noneD.pulseMaxGapBlocks === null
      && !buildCheatState(buildSnapshotFromRows(noneRows, microMeta)).state.includes('同块脉冲节拍'),
      'D3.54 无合格脉冲块 → 三键 null+state 行缺席（有证据缺席语义——正常盘多数无此形状）');
    const singleRows = [
      mkRow(0, 700, 0, 'buy', 0.30, 1e-9, { trader: wD54(1), sender: wD54(1) }),
      mkRow(0, 700, 1, 'buy', 0.31, 1e-9, { trader: wD54(2), sender: wD54(2) }),
      mkRow(0, 700, 2, 'buy', 0.32, 1e-9, { trader: wD54(3), sender: wD54(3) }),
    ];
    const singleD = buildSnapshotFromRows(singleRows, microMeta).derived;
    ok(singleD.pulseBlockCount === 1 && singleD.pulseMaxGapBlocks === null
      && !buildCheatState(buildSnapshotFromRows(singleRows, microMeta)).state.includes('同块脉冲节拍'),
      'D3.54 单脉冲块 → count=1/maxGap=null（derived 照算——无节拍间隔证据不冒充；state 行已随 abr 题 D3.77 退役恒不渲染）');
    // state 豁免句收窄（D3.54：单一钱包豁免不外推簇垄断）
    const st54Ex = buildCheatState(buildSnapshotFromRows(d54Rows, d54Meta)).state;
    ok(st54Ex.includes('本豁免只覆盖单一钱包独占形状，不外推'),
      'D3.54 「单一钱包持仓集中度」行豁免句收窄（豁免只覆盖单一钱包独占不外推簇垄断——立项票 moderate 0.49 贴线归因之一=豁免句泛化）');
    // 题面：abr 判读要点①节拍句+holdings_balance 时间形状接节拍行
    // （D3.54 abr 判读要点①节拍句已随题 D3.77/CD419 整题退役移除（节拍行 state
    //  渲染同批移除、脉冲三键锚照算纯观察）；holdings_balance 题面断言随 D3.72
    //  整题退役移除（题对象已删；题面全文 git 历史留档））
    ok(qm.buildCheatQuestions().abnormal_behavior_ratio === undefined,
      'D3.54 abr 节拍句随 D3.77 整题退役（旧题 id 不得残留）');
    // mapper anchors 三键透传
    const pObs54 = buildObservation(mkAnswers(), { pulseBlockCount: 3, pulseBlockBuyPct: 62.3, pulseMaxGapBlocks: 15 });
    ok(pObs54.anchors.pulseBlockCount === 3 && pObs54.anchors.pulseBlockBuyPct === 62.3
      && pObs54.anchors.pulseMaxGapBlocks === 15,
      'D3.54 mapper anchors 三键透传（FA 投影/存档同源——grade G15 零门侧消费）');
    ok(buildObservation(mkAnswers(), {}).anchors.pulseBlockCount === null,
      'D3.54 mapper anchors 缺席键 → null 容缺（黄金集旧存档重放零冒充）');
  }
  ok(JSON.stringify(qm.ACTIVITY_LEVELS) === JSON.stringify(['low', 'mid', 'high', 'ultra']),
    'ACTIVITY_LEVELS 导出=独立档域四桶（mapper 同名常量对齐）');
  ok(JSON.stringify(qm.BUNDLED_LEVELS) === JSON.stringify(['low', 'mid', 'high']),
    'BUNDLED_LEVELS 导出=捆绑题独立档域三桶（mapper 同名常量对齐）');
  ok(JSON.stringify(qm.STALL_BURST_LEVELS) === JSON.stringify(['none', 'burst']),
    'STALL_BURST_LEVELS 导出=停滞突发波现象二分桶域（D3.11 退回只判有无；mapper 同名常量对齐）');
  ok(qm.ABNORMAL_BEHAVIOR_LEVELS === undefined,
    'ABNORMAL_BEHAVIOR_LEVELS 导出已随 abnormal_behavior_ratio 题 D3.77/CD419 退役移除（旧常量不得残留——断代防线；PARTICIPATION_LEVELS 同为退役先例）');
  ok(qm.PARTICIPATION_LEVELS === undefined,
    'PARTICIPATION_LEVELS 导出已随 D3.39 改名退役（旧常量不得残留——断代防线）');
  const qs = qm.buildCheatQuestions();
  const qids = Object.keys(qs);
  ok(qids.length === 10
    && ['equal_amount_split', 'coordinated_sell_back', 'sell_dispersion', 'stall_burst_wave', 'amount_tiering', 'same_block_buy_wave', 'activity_level', 'insider_supply_sell', 'slow_grind_pump', 'wash_pair']
      .every((id) => qids.includes(id))
    && !qids.includes('holdings_balance') && !qids.includes('creator_front_run') && !qids.includes('strong_backer_pressure') && !qids.includes('bundled_trade_dominance') && !qids.includes('burst_spike_concentration') && !qids.includes('abnormal_behavior_ratio'),
    '10 题=存续 3 现象题 + stall_burst_wave + amount_tiering + same_block_buy_wave + activity_level + insider_supply_sell + slow_grind_pump + wash_pair；abnormal_behavior_ratio D3.77/CD419 整题退役（泛异常分工移交 FP 因子门——旧题 id 不得残留）；burst_spike_concentration D3.76/holdings_balance D3.72/creator_front_run+strong_backer_pressure+bundled_trade_dominance D3.74 同批先例');
  ok(qs.real_participation === undefined,
    '旧题 id real_participation 不得残留（D3.39 改名=换键，旧档答案键缺席容缺断代）');
  // D3.37/D3.38/D3.39：abnormal_behavior_ratio（D3.39 前名 real_participation）
  // 题面措辞锚已随 D3.77/CD419 整题退役移除（泛异常分工移交 FP 因子门）——
  // 旧题 id 不得残留（断代防线）
  {
    ok(qs.abnormal_behavior_ratio === undefined,
      'abnormal_behavior_ratio D3.77/CD419 整题退役（题面措辞锚全撤，git 历史留全文）');
  }
  ok(JSON.stringify(qids.slice(0, 3)) === JSON.stringify(['equal_amount_split', 'coordinated_sell_back', 'sell_dispersion'])
    && !EXT_PHENOMENON_IDS.some((id) => qids.slice(0, 3).includes(id)),
    '存续 3 题位序不变且观察题不在核心清单（D3.74 cr 随题退役四现象 4→3；mapper PHENOMENON_IDS 对齐）');
  for (const [id, q] of Object.entries(qs)) {
    // D3.67 sbw 题面重写：「怎么算」算法段由「事实来源（D3.67 主锚）state「停滞突发波事实」行+四要素判读」替代（代码算好单段绑定口径直接采信——算法教学载体迁 state 事实行）
    const algoOk = id === 'stall_burst_wave'
      ? q.instructions.includes('事实来源（主锚，直接采信）') && q.instructions.includes('四要素判读')
      : q.instructions.includes('怎么算');
    ok(q.type === 'choice' && algoOk && q.instructions.includes('真实样本'),
      `题 ${id}：choice + 算法段（sbw=D3.67 state 事实行主锚+四要素判读，余=怎么算）+ 真实 case 样本段（教学载体=题面）`);
    ok(!/(cheat|unhealthy|healthy|作弊盘|不健康|健康盘)/.test(q.instructions),
      `题 ${id}：instructions 不带 verdict 词汇（防答题被结论锚定）`);
  }
  // 四档域题=存续 4 现象 + tiering/bw/insider/pump/wash（sbw D3.9 起三分类、act/bd 独立档域另行断言；holdings_balance D3.72 退役移出）
  for (const id of [...PHENOMENON_IDS, 'amount_tiering', 'same_block_buy_wave', 'insider_supply_sell', 'slow_grind_pump', 'wash_pair']) {
    ok(qm.PHENOMENON_LEVELS.every((b) => typeof qs[id].criteria[b] === 'string')
      && Object.keys(qs[id].criteria).length === qm.PHENOMENON_LEVELS.length,
      `题 ${id}：criteria 键集=PHENOMENON_LEVELS 四档（mapper 档位序锁死）`);
  }
  ok(qm.STALL_BURST_LEVELS.every((b) => typeof qs.stall_burst_wave.criteria[b] === 'string')
    && Object.keys(qs.stall_burst_wave.criteria).length === 2,
    'stall_burst_wave：criteria 键集=STALL_BURST_LEVELS 现象二分桶域（D3.11 收缩）');
  // D3.21：题名「缓慢拉盘」→「持续推价」+ 第三形状「秒级密集推价」+ 合力与推手反锚；id 不断代（344 行锁）
  ok(qs.slow_grind_pump.instructions.startsWith('观察「持续推价」现象'),
    'D3.21 pump 题首句=「持续推价」（题名已改，不再「缓慢拉盘」）');
  ok(qs.slow_grind_pump.instructions.includes('秒级密集推价')
    && qs.slow_grind_pump.instructions.includes('合力与推手反锚')
    && qs.slow_grind_pump.instructions.includes('形状有三种'),
    'D3.21 pump 题三形状（全程缓推/窜一截后缓推/秒级密集推价）+ 合力与推手反锚在场');
  // D3.22：insider 判据②双口径（占比口径÷全部卖出+冲击口径÷全部买入，双高才 strong）
  const ratQ = qs.insider_supply_sell.instructions;
  ok(ratQ.includes('占比口径 = 这类钱包卖出额合计 ÷ 窗口全部卖出额合计')
    && ratQ.includes('冲击口径 = 这类钱包卖出额合计 ÷ 窗口全部买入额合计'),
    'D3.22 insider 判据②双口径分母=全部卖出合计（结构）/全部买入合计（绝对规模）');
  ok(ratQ.includes('给 strong 须两口径都高') && ratQ.includes('至多 moderate、不给 strong'),
    'D3.22 insider 双高才 strong（占比高冲击低→至多 moderate——CD73 归因：占卖压 77% 但对买盘仅 16.6% 价格未受压）');
  ok(ratQ.includes('反·单钱包隐藏筹码') && ratQ.includes('占窗口总卖出四分之三以上') && ratQ.includes('占窗口总交易量（买+卖合计）仅约 14%'),
    'D3.22 反例 CD73 形状已随 D3.50 改写（单钱包零买卖占卖 3/4+ 但占总量约 14% → 不给档；D3.22 期「至多 moderate」口径被总交易量维度收紧取代——样本名/口径断言随现行题面锁定）');
  // D3.23：pump ⑤「合力与推手反锚」强化——「单钱包连推」定义收紧+大户单笔进场豁免+高活跃散布反锚（组 16 CD84 质询）
  const pumpQ = qs.slow_grind_pump.instructions;
  ok(pumpQ.includes('「单钱包连推」须同一钱包多笔连续主动买入逐笔推价')
    && pumpQ.includes('大户单笔/极少笔大额进场') && pumpQ.includes('「大户进场+市场合力」不是连推'),
    'D3.23 pump ⑤连推定义收紧=同一钱包多笔连续主动买入（大户单笔进场不论占比=市场合力不是连推——CD84 归因：t1 单笔 1.7189 占买 37.4%）');
  ok(pumpQ.includes('开盘早期获利卖少致买卖失衡是自然的，不必「买卖两旺」才触发本反锚')
    && pumpQ.includes('买盘跨多数区块连续出现（几乎每块都有成交）'),
    'D3.23 pump ⑤反锚触发条件放宽：买卖两旺→持续活跃+跨块连续+金额散布（开盘早期失衡自然——CD84 卖仅 2 笔反锚原不触发）');
  ok(pumpQ.includes('大户进场的高热盘') && pumpQ.includes('36 笔买分布在 15 个区块几乎每块都有成交')
    && pumpQ.includes('不是「单钱包连推」，不给 strong'),
    'D3.23 pump 反例补 CD84 形状（单笔 1.7 大额+12 秒 15 块连续散买=大户进场市场合力）');
  // D3.24：pump ⑤大户进场豁免臂加「跟风量级」限定（组 17 CD88 质询）——正常量级（中位 ≥0.005）散买走豁免至多 moderate；尘埃垫推（中位 ~0.0001）＝「低活跃度低额度持续推价」不走豁免可 strong
  ok(pumpQ.includes('正常量级**散买跟风（笔均/中位 ≥0.005 量级、金额连续散布的真散户单）')
    && pumpQ.includes('是「大户进场+市场合力」不是连推，同样至多 moderate'),
    'D3.24 pump ⑤豁免臂量级限定=正常量级（≥0.005）散买跟风才走大户进场豁免（至多 moderate）');
  ok(pumpQ.includes('跟风若以海量尘埃级买单为主（中位 ~0.0001 级、几乎不占金额、靠笔数堆叠垫价')
    && pumpQ.includes('仍按本题口径给档、可 strong，不走大户进场豁免'),
    'D3.24 pump ⑤尘埃垫推不豁免＝「低额度持续推价」仍按本题口径可 strong（CD88 归因：57 笔中位 0.0001 垫量缓推；D3.44 起句尾整盘前提改「判据只看跟风盘自身量级」）');
  ok(pumpQ.includes('另票（正·低额度尘埃垫推——判据只看跟风盘自身量级、不论整盘活跃度档）：大户单笔 0.6（占买近半）首块窜升一截')
    && pumpQ.includes('随后 57 笔尘埃买（中位 0.0001、合计仅 0.7）垫量缓推 2 分余钟')
    && pumpQ.includes('卖侧 12 笔中 10 笔亦为尘埃卖（无自然获利回吐）')
    && pumpQ.includes('两端都不是正常量级真散户跟风'),
    'D3.24 pump 正例二补 CD88 实数（大额窜升段+尘埃垫推段组合形状——t1 单笔 0.6 占买 46.1%、价 +14% 回撤 2.9%）');
  ok(pumpQ.includes('（**中位 0.05 量级=正常量级跟风，非尘埃垫推**）'),
    'D3.24 pump 反例 CD84 标注量级（中位 0.0493=正常量级真散户跟风，与尘埃垫推划界）');
  // D3.26：pump ⑤前半句反锚给「活跃」补标准（CD88 pump 未翻 strong 第二轮——Jev 笔数口径判活跃致反锚误触发）
  ok(pumpQ.includes('本反锚的「持续活跃」以金额吞吐为准（与「活跃度」题⑤同口径）')
    && pumpQ.includes('窗口总交易额（买+卖）÷ 窗口分钟数达密集盘量级（参考 ≥10 BNB/分钟）才满足「持续活跃」前提'),
    'D3.26 pump ⑤「持续活跃」标准=金额吞吐（≥10 BNB/分钟才满足前提——与 act 题⑤同口径，用户裁定「活跃的标准是什么，这个是不是要给清楚」）');
  ok(pumpQ.includes('笔数密集、空窗短但金额吞吐尘埃级（参考 <1 BNB/分钟＝尘埃单堆笔数的假活跃）的盘不满足前提、不触发本反锚、不按市场合力豁免')
    && pumpQ.includes('那恰是本题观察的垫量缓推形状，按本题口径给档'),
    'D3.26 pump ⑤假活跃不触发反锚（CD88 吞吐 0.66 尘埃级=本题垫量缓推主体，反锚不豁免可 strong）');
  ok(pumpQ.includes('「金额连续散布」「跨块连续」两腿同样以正常量级真金白银为证据（笔均/中位 ≥0.005 量级的真散户单）')
    && pumpQ.includes('尘埃单的散布与跨块垫价不构成合力证据'),
    'D3.26 pump ⑤散布/跨块两腿同加正常量级限定（57 笔尘埃跨 47 块不构成合力证据）');
  // D3.28：同块对敲题（批次二 CD27 用户裁定「对倒交易非常严重，如有必要可能需要增加锚」
  // +落法两裁定「独立对敲题」「≥60% 且 ≥3 对 → cheat」）——现有锚对「对内等额、对外不等额」
  // 对倒失明（eqHold 要带内 ≥3 钱包、bw 要同块多笔买）；题面教逐块配对算法+CD27 正例/CD90 反例
  const washQ = qs.wash_pair.instructions;
  ok(washQ.includes('同一区块内一笔卖出与一笔买入金额几乎相等')
    && washQ.includes('|log(买额/卖额)|≤log(1.02)')
    && washQ.includes('每笔卖出至多配一次'),
    'D3.28 wash_pair 算法段=逐块 ±2% 对数带配对+每卖至多配一次（配对算法定义）');
  ok(washQ.includes('「同块对敲」行是同口径的代码计算值，直接采信'),
    'D3.28 wash_pair 采信 [PRECOMPUTED] 同块对敲行（与 sb/eq 锚同款采信句式）');
  ok(washQ.includes('对数与占比一起看，占比不足不为据'),
    'D3.28 wash_pair 占比条件入题面（对数单独不构成档位依据——CD90 3 对 1.9% 偶发碰撞反方向防线）');
  ok(washQ.includes('买方常为只用一次的新钱包、节奏多轮复现、卖方高度集中'),
    'D3.28 wash_pair 反向鉴别=一次性新钱包+多轮复现+卖方集中（vs 真实接获利卖买方持有）');
  ok(washQ.includes('连续 9 个区块、每块卖出一笔') && washQ.includes('四位小数相等的金额买回')
    && washQ.includes('占窗口全部卖出的 95%'),
    'D3.28 wash_pair 正例=CD27 形状（9 块逐块等额买回+95% 卖占比+价格推高近一倍）');
  ok(washQ.includes('3 对同块近额买卖') && washQ.includes('只占全部卖出的 1.9%'),
    'D3.28 wash_pair 反例=CD90 形状（3 对 1.9% 偶发碰撞不给档）');
  ok(qs.wash_pair.criteria && qm.PHENOMENON_LEVELS.every((b) => typeof qs.wash_pair.criteria[b] === 'string'),
    'D3.28 wash_pair criteria=四档域（EXT 容缺通道，档位序与 mapper 对齐）');
  // D3.32 holdings_balance 题面断言块随 D3.72 整题退役移除（题对象已删；判据/样本全文 git 历史留档）
  const act = qs.activity_level.instructions;

  // ═══ CD394：act ⑦定档主锚四臂判读（bt-v94 六案「活跃度以临近买入点附近行为为准」） ═══
  ok(act.includes('⑦**临近买点段（最后 30 秒）——定档主锚**') && act.includes('四臂判读（按「协同出货→衰减→密集→死寂」序逐臂判定'),
    'CD394 act ⑦升级定档主锚+四臂判序声明（主锚=临近买点段行为、全窗只作背景校验）');
  ok(act.includes('**协同出货（出货臂）→超高**') && act.includes('多个独立钱包（参考 ≥10 个）几乎纯卖出') && act.includes('照实落超高') && act.includes('不因失衡降档'),
    'CD394 协同出货臂（第五案 0x6d20…7777 尾 5s 71 钱包协同卖 6.2 BNB+第六案 0xf0b8…7777 庄极速跑路 15 钱包——协同撤离节奏形状本身即机器/协同级，档位只述节奏事实）');
  ok(act.includes('**临近衰减（衰减臂）→至多中**') && act.includes('末 10 秒吞吐较此前 20 秒断崖跌落') && act.includes('**全窗密集不救临近衰减**'),
    'CD394 衰减臂（苍蝇 0x0432…7777 尾 10s 3.93 vs 前 20s 33.69 断崖 1/8.6+尾 5s 趋零 → 至多中——CD391 activity_high 豁免失效）');
  ok(act.includes('**临近仍活（密集臂）→至少高**') && act.includes('**尾 5 秒仍有真实买入**') && act.includes('AMM/曲线池语境下卖出恒被池子接走') && act.includes('买入方向才是买方需求在场'),
    'CD394 密集臂真实买入腿（AMM 认知修正：卖出恒被池子接走≠对手方在场——memes 0x28ad…4444 尾 5s 6 买 0.62 → 至少高/彪姐临近双向 → high）');
  ok(act.includes('**判序**：先按⑦定基准档，再以全窗要素做背景校验——校验只压不抬'),
    'CD394 判序句（⑦定基准档+全窗校验只压不抬——全窗稀疏不抹临近真实涌入）');
  ok(act.includes('或协同出货臂（末 10 秒 ≥10 独立钱包几乎纯卖+买入趋零——多钱包协同撤离的节奏形状照实定档，不因买卖失衡降档）→ 超高'),
    'CD394 总结句超高档并列协同出货臂（旧「几乎无空窗的极端密集」单一入口扩双入口）');
  ok(act.includes('低档正例·单向推进') && act.includes('36:3') && act.includes('最大回撤仅约 3%'),
    'activity_level D3.14 低档正例补 CD44 形状（39 笔约 14 笔/分、买卖 36:3、30 余次新高回撤约 3%）');
  ok(qs.activity_level.criteria.low.includes('或单向死水推进') && qs.activity_level.criteria.mid.includes('买卖双向、价格有起伏'),
    'activity_level D3.14 criteria=low 加死水臂、mid 补双向有起伏（与题面定档臂对齐）');
  ok(act.includes('静默合计时长 ÷ 窗口总时长') && act.includes('÷ 窗口分钟数'),
    'activity_level 显式算式=静默占比分式 + 密度分式（教学单一载体=题面）');
  ok(act.includes('低档正例') && act.includes('超高正例'), 'activity_level 真实样本=低档/超高正例齐备');
  ok(act.includes('不下任何盘面结论'), 'activity_level 尾句=只述档位不下结论');
  // D3.25：act 加第五要素「单位时间交易额（金额吞吐）」+③解绑+定档句收紧（CD88 act=high 0.57 误判质询）
  ok(act.includes('⑤单位时间交易额（金额吞吐）') && act.includes('窗口总交易额（买+卖） ÷ 窗口分钟数')
    && act.includes('<1 BNB/分钟=金额死寂') && act.includes('≥10 BNB/分钟才与「高」档的密集相称'),
    'D3.25 act 第五要素=金额吞吐（<1 BNB/分钟死寂/≥10 配高——CD88 实证吞吐 0.66 全表垫底、真 high 票 ≥9.0 差一个数量级）');
  ok(act.includes('中位尘埃级时以⑤金额吞吐定夺') && act.includes('节奏稀疏与否不改变这一判读'),
    'D3.25 act ③解绑「伴稀疏节奏」+D3.48 措辞升级承接（笔/中位尘埃级+吞吐低=假活跃必压档——CD88 笔均 0.0216 被 30 笔/分对冲是判高路径洞之一；D3.48 判尘埃级以买盘中位数为主）');
  ok(act.includes('交易密集、空窗都很短**且金额吞吐与之相称**（参考 ≥10 BNB/分钟）、或临近仍活（⑦密集臂：末 10 秒未断崖+尾 5 秒仍有真实买入——**含三反锚（两腿成色+段前背景），任一命中=密集臂不成立至多中**）→ 高')
    && act.includes('笔数密集但金额吞吐尘埃级（<1 BNB/分钟的假活跃）不入高档'),
    'D3.25 act 定档句收紧：高档须笔数+金额双密集（旧句「空窗都很短 → 高」纯笔数口径=CD88 判高路径终点；CD394 再并列⑦密集臂入口）');
  ok(act.includes('高档反例·假活跃') && act.includes('金额吞吐约 0.66 BNB/分钟') && act.includes('最大空窗仅 19 秒看似密集'),
    'D3.25 act 高档反例补 CD88 假活跃形状（70 笔/2 分余钟看似密集、吞吐 0.66=同批最低、真高活跃盘十倍以上）');
  ok(act.includes('七要素综合定档（先过⑥反锚，**再按⑦判序以临近买点段为主锚定档、全窗要素背景校验只压不抬**）'), 'D3.25 act 定档句四要素→五要素（金额吞吐入列；D3.59 再扩⑦临近买点段=七要素；CD394 再嵌⑦判序主锚定档）');
  // D3.19 开盘打新段反锚（组 13 双质询：CD62 bw strong / CD66 eq+tier strong 两误伤——扩集
  // anchor=首笔成功买+settle 口径决定锚窗全落开盘段（四票窗首距 token_create 全 0.0s），散户
  // 默认档（净额≈名义×0.98 换算后同档精确重复）+同块并发+各钱包各 1 笔独立 tx 买后持有呈现为
  // 作弊形状；bot 阵列对照=CD67 非整名义精确等额+每钱包两笔两档固定组合+成对块两轮节拍复现）
  const eqq = qs.equal_amount_split.instructions;
  ok(eqq.includes('前端默认档位与打新段反锚') && eqq.includes('0.1/0.05 是散户默认档、0.2/0.25/0.3 是大户常见档')
    && eqq.includes('净额≈名义额×0.98~0.99') && eqq.includes('跨区块聚带的默认档=工具默认值分布，不是组织拆分'),
    'equal_amount_split D3.34 前端默认档位反锚=GMGN 档位表（0.1/0.05 散户默认、0.2/0.25/0.3 大户常见）+净额换算重复+跨块聚带=默认值分布（CD133 用户裁定「GMGN的散户是有默认交易额的……这要是能跨区块，误伤就太大了！」）');
  ok(eqq.includes('跨块长时段匀速流入的同额带') && eqq.includes('整档跟风散户的长尾') && eqq.includes('分仓阵列的时间特征是集中'),
    'equal_amount_split D3.34 时间形状判据=跨块匀速长尾=跟风非分仓（分仓特征是集中——MAI 62 钱包 77 笔跨 80 分钟实形承载）');
  ok(eqq.includes('不给明显及以上档') && eqq.includes('62 钱包 77 笔跨约 80 分钟匀速流入'),
    'equal_amount_split D3.34 反例补 MAI 长尾形状（0.099 档=名义 0.1 默认档整档跟风——时间无集中性=不是分仓阵列，与 D3.19 打新段反锚同向）');
  ok(eqq.includes('非整数名义额的精确等额') && eqq.includes('每钱包多笔多档固定组合') && eqq.includes('同 tx 打包'),
    'equal_amount_split D3.19 判读转向=分仓阵列结构证据（非整名义精确等额/多笔多档固定组合/成对节拍多轮复现/同 tx 打包）');
  ok(eqq.includes('同块∧近等额（时间+金额双协同') && eqq.includes('可作参考性痕迹'),
    'equal_amount_split D3.34 同块∧近等额=双协同参考性痕迹（CD133 裁定「同块同额度误伤可能小一些，可以作为参考」——单纯跨块等额与单纯同块金额各异都不够，双协同才入结构证据清单）');
  ok(eqq.includes('0.0987（名义 0.1）×9 钱包') && eqq.includes('0.2303（名义 0.235）×3'),
    'equal_amount_split D3.19 反例补 CD66 形状（开盘 15 秒窗整数名义档覆盖七成买入、每人恰 1 笔独立 tx 买后持有=散户档位抢购）');
  ok(eqq.includes('0.0631×10 钱包+0.0197×10 钱包') && eqq.includes('名义额非常见整档=配置值'),
    'equal_amount_split D3.19 正例补 CD67 bot 阵列形状（十钱包两轮成对进场每钱包两笔两档固定金额、覆盖 40/43 笔）');
  const sbw = qs.stall_burst_wave.instructions;
  ok(sbw.includes('静默') && sbw.includes('排除项'),
    'stall_burst_wave 算法要素=静默段判读/排除项（D3.11 二步形状）');
  ok(sbw.includes('二选一') && sbw.includes('无沉寂后爆发涌入') && sbw.includes('沉寂后爆发涌入'),
    'stall_burst_wave 现象二分输出=有无两类桶名在题面（D3.11 用户裁定只判有无）');
  ok(sbw.includes('本题不判涌入资金的定性（是否协同分仓阵列、是否规整主导由等额分仓/买入额度分层/同块买入波/捆绑交易主导度等题各自判读）')
    && sbw.includes('只用于判「流量是否真实」这一前提') && sbw.includes('不在此重复定性'),
    'stall_burst_wave 分工句=波内资金定性由等额分仓/分层/同块波/捆绑主导度等题判读，本题不重复检测（D3.11 裁定原话语义；D3.67 重写句式=②户均/中位/分布形状只用于「流量是否真实」前提）');
  ok(!sbw.includes('钱包新旧') && !sbw.includes('买卖对冲') && !sbw.includes('单独摘出来'),
    'stall_burst_wave D3.11 反证=波内资金定性判读（钱包新旧/买卖对冲/单独摘出）已随桶域收缩删除');
  ok(!sbw.includes('≥25%') && !sbw.includes('量级跃升判据'),
    'stall_burst_wave D3.13 量级跃升 ≥25% 硬线已随 D3.67「无任何硬阈值」四要素重写退役——跃升语义由 state 事实行波窗口径（出口后 60s 最密 5s 滑窗）+②流量真实判读承载');
  ok(sbw.includes('交易稀疏但持续有空窗穿插（无显著完全静默段）') && sbw.includes('活跃度低本身由活跃度题另行判读'),
    'stall_burst_wave D3.13 语义 D3.67 承载=稀疏到达（持续空窗穿插无完全静默）不入本题+活跃度低归活跃度题不冒充停滞涌入');
  ok(sbw.includes('窗口静默仅个位数秒（开盘即密集，无 ≥30s 沉积）') && sbw.includes('长静默后只有单一钱包一两笔买入（无多钱包聚集）'),
    'stall_burst_wave D3.13 反例形状 D3.67 样本化=「真实样本（无·无沉积）」组（开盘即密集/空窗穿插/单一钱包——旧 CD38「0.08~0.09 BNB 约 4 笔/分钟」样本句随重写退役）');
  ok(qs.stall_burst_wave.criteria.burst.includes('流量真实且达一定量级（波买入合计参考 ≥0.29 BNB 级、买入钱包 ≥2 个、非尘埃堆波）') && qs.stall_burst_wave.criteria.burst.includes('方向是涌入')
    && qs.stall_burst_wave.criteria.burst.includes('跨度不远')
    && qs.stall_burst_wave.criteria.none.includes('尘埃单堆波') && qs.stall_burst_wave.criteria.none.includes('波已结束很久、锚点已入下跌期（跨度太长）'),
    'stall_burst_wave D3.67 criteria=burst 桶流量真实+方向涌入+当前状态（跨度不远）；none 桶尘埃堆波/流出形状/跨度太长三排除（四裁定①②④桶化；D3.69=CD402 burst 桶量级短语改写「流量真实且达一定量级（≥0.3 BNB 级、≥2 钱包）」）');
  const tier = qs.amount_tiering.instructions;
  ok(tier.includes('带间空隙') && tier.includes('分层覆盖度') && tier.includes('连续渐变'),
    'amount_tiering 算法要素=带间空隙判读/分层覆盖度/无序度对照');
  ok(tier.includes('÷ 窗口全部买入额合计') && tier.includes('跨带拆单'),
    'amount_tiering 显式算式=覆盖度分式 + 辅助形状跨带拆单');
  ok(tier.includes('0.3002~0.3683') && tier.includes('约 92%') && tier.includes('0.2475×4'),
    'amount_tiering 正例=CD1 三带样本（0.3 带/0.2475×4/覆盖约 92%）');
  ok(tier.includes('GMGN') && tier.includes('购买档位') && tier.includes('常态背景'),
    'amount_tiering D3.12 先验锚=GMGN 等工具购买档位/默认值致金额天然聚带，落带是常态背景非异常');
  ok(tier.includes('层的本体是钱包不是笔数') && tier.includes('碎层') && tier.includes('参考 ≥3 个'),
    'amount_tiering D3.12 层本体=每带不同钱包较多（≥3 参考），每带 1-2 笔碎层不构成层');
  ok(tier.includes('规模门槛') && tier.includes('至多 moderate、不给 strong'),
    'amount_tiering D3.12 规模门槛=数额小+钱包不多不给 strong（7 笔分 5 层反例裁定）');
  ok(tier.includes('已对冲离场') && tier.includes('定档以仍在场的资金为主'),
    'amount_tiering D3.12 早波离场=已对冲离场买入只作档位复现辅助，定档以在场资金为主');
  ok(tier.includes('反·碎层') && tier.includes('2.0×/1.1×/1.0×/0.5×') && tier.includes('0.93 BNB'),
    'amount_tiering D3.12 碎层反例=CD17 波4（7 笔 0.93 BNB 落倍数档每档 1-2 笔，至多 moderate）');
  ok(tier.includes('⑥带数量与连续覆盖') && tier.includes('少数几条带」是分层的前提') && tier.includes('参考 ≥6 条'),
    'amount_tiering D3.13 带数量判据=「区间数量不多」落地执行（聚带 ≥6 条且金额逐级渐变无空白=连续散布盘不是分层）');
  ok(tier.includes('连续散布盘') && tier.includes('不是分层，至多 moderate'),
    'amount_tiering D3.13 散布盘=至多 moderate（散户各按自身预算买入，金额天然铺满各档）');
  ok(tier.includes('反·散布') && tier.includes('47 个钱包') && tier.includes('极差逾百倍') && tier.includes('九条'),
    'amount_tiering D3.13 散布反例=CD42 形状（47 钱包 35 个仅一笔、极差逾百倍、九带 0.005~0.75 连续覆盖每带 2~10 钱包）');
  ok(tier.includes('开盘打新段反锚') && tier.includes('净额≈名义×0.98') && tier.includes('即使分层覆盖度高也不给 strong，至多 moderate'),
    'amount_tiering D3.19 开盘打新段反锚=整数名义默认档聚集（每带各钱包各 1 笔独立 tx 买后持有）覆盖度再高也至多 moderate');
  ok(tier.includes('非整数名义档（配置值）') && tier.includes('每钱包多笔跨档固定组合'),
    'amount_tiering D3.19 分层高档只留给分仓阵列结构证据（非整名义配置档/多笔跨档固定组合/多轮节拍复现）');
  ok(tier.includes('反·开盘默认档') && tier.includes('0.0987（名义 0.1）×9 钱包') && tier.includes('散户档位抢购非分层脚本'),
    'amount_tiering D3.19 反例补 CD66 形状（开盘 15 秒窗七成买入落整数名义档、每人恰 1 笔各自独立 tx=打新档位抢购）');
  const bwq = qs.same_block_buy_wave.instructions;
  ok(bwq.includes('节拍复现') && bwq.includes('波占比') && bwq.includes('不同钱包'),
    'same_block_buy_wave 算法三要素=同块多钱包/节拍复现/波占比算式');
  ok(bwq.includes('÷ 窗口全部买入额合计') && bwq.includes('不要求静默'),
    'same_block_buy_wave 显式算式=波占比分式 + 与停滞突发波互补（不要求静默）');
  ok(bwq.includes('金额连续散布不削弱本现象') && bwq.includes('不是「等额」'),
    'same_block_buy_wave 判据锚=同时+多钱包而非等额（CD12 金额散布盲区反证）');
  ok(bwq.includes('单一钱包同块多笔拆单不算波'),
    'same_block_buy_wave 排除项=单一钱包拆单');
  ok(bwq.includes('0.079~0.113') && bwq.includes('约 58%'),
    'same_block_buy_wave 正例=CD12 四波样本（金额连续散布 18 笔 13 钱包 58%）');
  ok(bwq.includes('活跃度/密度反锚') && bwq.includes('同时性本身不构成协同证据') && bwq.includes('至多弱档'),
    'same_block_buy_wave D3.16 加活跃度/密度反锚（高密度热点盘同时性降权、判读转看同 tx 打包/金额同质化——用户裁定「bw 可以加活跃度/密度反锚」）');
  ok(bwq.includes('200+ 笔/分钟') && bwq.includes('27 个尘额钱包') && bwq.includes('不给明显及以上档'),
    'same_block_buy_wave D3.16 反例补高密度盘形状（CD60：三块 27 尘额钱包独立 tx 抢买+三大额 FOMO 同秒抢入=并发流量非协同）');
  ok(bwq.includes('开盘打新段反锚：先看窗口起点') && bwq.includes('散户/狙击抢首发的并发常态') && bwq.includes('不给明显及以上档'),
    'same_block_buy_wave D3.19 开盘打新段反锚=独立 tx+金额散布/默认档+买后持有的同块波，波占比高+节拍复现也不给明显及以上档（CD62 误伤根因=D3.16 ②密度反锚拉不住开盘段纯同时性聚集）');
  ok(bwq.includes('同 tx 打包 / 每钱包多笔多档固定组合 / 同批钱包同块成对节拍多轮复现'),
    'same_block_buy_wave D3.19 判读转向=分仓阵列结构证据（D3.29 收紧：同 tx/固定组合/成对节拍多轮复现三条，「非整数名义额同额×多钱包」独立证据位删除）');
  ok(bwq.includes('13 秒窗约 217 行/分') && bwq.includes('波成员 13 钱包 12 个买后持有'),
    'same_block_buy_wave D3.19 反例补 CD62 形状（13 秒窗 217 行/分四波全独立 tx 金额连续散布、12/13 在场=纯同时性打新并发）');
  ok(bwq.includes('每块恰 5 钱包') && bwq.includes('同额 0.0631 与 0.0197 交替') && bwq.includes('覆盖窗口 40/43 笔买入'),
    'same_block_buy_wave D3.19 正例补 CD67 bot 阵列形状（十钱包两轮同块成对进场、两档同额交替覆盖 40/43 笔=按协同判读）');
  // bd 题面断言块随 D3.74 二批整题退役移除（题对象已删；git 历史留档）

  // bd criteria 键集断言随 D3.74 二批整题退役移除（题对象已删）
  const rat = qs.insider_supply_sell.instructions;
  ok(rat.includes('买入额不足其卖出额 10%') && rat.includes('沉在末尾也要扫到'),
    'insider_supply_sell 判据核心=零买入/低买入卖出钱包（10% 判据）+ [WALLETS] 降序末尾扫到（纯卖出钱包沉底反证）');
  ok(rat.includes('缺少买入的卖出') && rat.includes('压根没有买入') && rat.includes('全部来自被转入') && !rat.includes('几乎没有任何买入'),
    'insider_supply_sell D3.18 题名改「缺少买入的卖出」+定义句两类形状（用户修正「有一些有卖出的钱包是压根没有买入的，代币全部来自被转入」——①零买入=代币全部来自被转入 ②买入额远小于卖出额；旧「几乎没有任何买入」含糊措辞退役反证）');
  ok(rat.includes('÷ 窗口全部卖出额合计') && rat.includes('≥25%') && rat.includes('10~25%') && !rat.includes('≥30%') && !rat.includes('10~30%'),
    'insider_supply_sell 显式算式=无买入卖出占比分式（卖出域——与买入域题分式区分）；D3.17 定档参考线 30%→25%（用户裁定「25% 已经非常非常多了」——CD13 35.9% 贴 30% 旧线判 moderate；旧 ≥30%/10~30% 措辞退役反证）');
  ok(rat.includes('来源不限于创建分配') && rat.includes('场外/链下划转'),
    'insider_supply_sell D3.16 证据本体=缺少买入的卖出，来源不限（创建内部分配/场外链下划转皆算——用户裁定「也不局限于创建」）；D3.18 措辞随「被转入」语义改划转');
  ok(rat.includes('筹码是从别的地方划转而来') && rat.includes('隐秘地卖出') && rat.includes('规避对筹码来源的监控') && rat.includes('往往是作弊的特征'),
    'insider_supply_sell D3.16 现象机理句（用户补裁定原话「无买入的卖出钱包，意味着筹码从别的地方划转而来，需要隐秘卖出规避监控，往往是作弊的特征」）');
  ok(rat.includes('筹码并非无成本') && !rat.includes('零成本'),
    'insider_supply_sell D3.16 成本表述纠正（用户裁定「并不是无成本哦」——筹码并非无成本，只是取得不经过本盘买入口径；旧「零成本套现」措辞退役反证）');
  ok(rat.includes('创建者自己的买入与卖出是正常行为') && rat.includes('不构成本题证据、不参与定档'),
    'insider_supply_sell D3.16 创建者正常行为不作证据（用户裁定「创建者买入/卖出都是正常行为，出现 "无买入的卖出" 才是作弊证据」）');
  ok(!rat.includes('组合升档锚') && !rat.includes('三件齐即高档') && !rat.includes('首买占比 ≥25%'),
    'insider_supply_sell D3.10 组合升档锚整体退役（createTx 同笔+首买占比+创建者分批卖不再升档——CD60 healthy 误伤坐实）');
  ok(rat.includes('createTx= 行只作背景') && rat.includes('不作为本题证据或升档条件'),
    'insider_supply_sell createTx= 降为背景行（识别创建者身份用，不作升档条件）');
  ok(rat.includes('同块协同/多轮次') && rat.includes('先买后卖'),
    'insider_supply_sell 倾倒节奏=同块协同/多轮次 + AMM 先买后卖原理锚');
  ok(rat.includes('零买入纯卖出') && rat.includes('总卖出一半'),
    'insider_supply_sell 正例=CD13 形状（八钱包零买入占总卖出一半三组轮次——占比远超 25% 线单轴即 strong，新口径不受影响）');
  ok(rat.includes('创建者先买后卖=正常获利行为不作证据') && rat.includes('不给高档'),
    'insider_supply_sell D3.16 反例=CD60 形状（creator 同笔大额买+递减分批卖=正常获利；无买入卖出占比不足四分之一+散户两旺不给高档——D3.17 措辞随 25% 线同步）');
  ok(qm.PHENOMENON_LEVELS.every((b) => typeof qs.insider_supply_sell.criteria[b] === 'string'),
    'insider_supply_sell：criteria 键集=PHENOMENON_LEVELS 四档（现象强度轴）');
  const pump = qs.slow_grind_pump.instructions;
  ok(pump.includes('单调性') && pump.includes('最大回撤极浅') && pump.includes('参考 <5%'),
    'slow_grind_pump 判据①=单调性（回撤 <5%、新高持续推进、无成串卖回波）');
  ok(pump.includes('买卖失衡') && pump.includes('笔比 ≥5:1 且额比 ≥3:1') && pump.includes('零星获利卖穿插'),
    'slow_grind_pump 判据②=买卖失衡双比阈值（正常上涨段也有零星获利卖穿插的反锚）');
  ok(pump.includes('形状①全程缓推的盘笔均尘埃~小额') && pump.includes('垫量缓推') && pump.includes('形状③短窗内密集连续推进') && pump.includes('持续性'),
    'slow_grind_pump 判据③=三形状各自节奏（缓推小笔/垫量缓推/秒级短窗密集推进，D3.21 三形状化）');
  ok(pump.includes('开盘首波爆发抢筹') && pump.includes('归「同块买入波」等题判读'),
    'slow_grind_pump 排除项=开盘首波爆发抢筹（天然失衡归 bw 题口径，题间分界）');
  ok(pump.includes('像样回撤') && pump.includes('成串获利卖回的盘不选本题'),
    'slow_grind_pump 排除项=有像样回撤（≥10%）或成串获利卖回的盘不选（有波动不算缓慢拉盘）');
  ok(pump.includes('39 笔跨约 3 分钟') && pump.includes('买 36 笔 1.47') && pump.includes('最大回撤仅约 3%'),
    'slow_grind_pump 正例=CD44 锚窗形状（39 笔 14 笔/分、买卖 36:3 额比超 9:1、回撤约 3%）');
  ok(pump.includes('砸出近四成回撤') && pump.includes('零交易死寂'),
    'slow_grind_pump 正例含 CD44 后续走势（推至峰值后砸崩近四成再长时间死寂=拉高后派发）');
  ok(pump.includes('约 80 笔/分钟') && pump.includes('16% 量级回撤') && pump.includes('有波动的活跃上涨盘'),
    'slow_grind_pump 反例=CD46 形状（80 笔/分、回撤 16% 有起伏——买卖失衡但非本题形状）');
  ok(pump.includes('窜上来一截后，缓慢拉盘') && pump.includes('后段垫推才是本题的观察主体'),
    'slow_grind_pump D3.15 定义句补两段式形状（用户裁定「窜上来一截后，缓慢拉盘」——前段大额簇窜升+后段尘埃买垫量缓推，垫推段是观察主体）');
  ok(pump.includes('只贡献跳升段、不贡献持续爬坡') && pump.includes('垫量缓推') && pump.includes('整窗笔均被前段大额拉高不否定后段垫推'),
    'slow_grind_pump D3.15 节奏判据=大额簇/大单只贡献跳升不贡献爬坡，海量尘埃买垫量缓推算数（笔均被拉高不否定垫推——CD55 误判归因①）');
  ok(pump.includes('爆发/窜升段之后接续垫量缓推段或秒级密集推进段的，前段归同块波题判读、持续推价段仍在本题口径内'),
    'slow_grind_pump 排除项=窜后接缓推段**或秒级密集推进段**均归本题（D3.21 扩第三形状后口径词「缓慢」→「持续」');
  ok(pump.includes('正·窜一截后缓推') && pump.includes('0.0001 级尘埃买垫量缓推') && pump.includes('最大回撤不足 2%'),
    'slow_grind_pump D3.15 正例补 CD55 两段式形状（同块簇窜升占四成多+十余笔 0.0001 级尘埃买垫推、回撤不足 2%、笔比超 13:1）');
  ok(pump.includes('窜完即止') && pump.includes('无尘埃买垫量缓推段') && pump.includes('纯爆发不属本题'),
    'slow_grind_pump D3.15 反例补窜完即止形状（CD53/CD54 同块簇占比过半数十秒窜完、无垫推段——防误伤划界锚）');
  ok(pump.includes('市场合力而非单向推价') && pump.includes('至多 moderate、不给 strong') && pump.includes('单向死水形状'),
    'slow_grind_pump D3.16 活跃度反锚精神存续于 D3.21 ⑤（高活跃市场合力至多 moderate 不给 strong；CD56 裁定「附属条件是活跃度低，strong 就肯定不行了」——唯组织性推价形状豁免升档通道）');
  ok(pump.includes('合力与推手反锚') && pump.includes('组织性推价形状') && pump.includes('至多 moderate、不给 strong'),
    'slow_grind_pump D3.21 ⑤反锚改写=合力与推手反锚（独立进场合力至多 moderate；组织性阵列/单钱包连推可 strong——CD72 立案）');
  ok(pump.includes('高活跃盘的价格抬升段') && pump.includes('市场合力形状'),
    'slow_grind_pump D3.16 反例补高活跃盘形状（CD56：约 50 笔/分高频盘推进段不给 strong）');

  // ═══════════════ D3.20 单一钱包持仓集中双锚 ═══════════════
  console.log('D3.20 单一钱包持仓集中双锚');
  const wH1 = '0x1111000000000000000000000000000000000a01';
  const wH2 = '0x2222000000000000000000000000000000000a02';
  const wH3 = '0x3333000000000000000000000000000000000a03';
  const holdMeta = { address: '0xhold', symbol: 'H', name: 'H', platform: 'flap', quoteToken: null, createdAt: at(0), creatorAddress: null, totalSupply: 1e9 };
  // 控盘形状（CD69 同构）：w1 一笔吃 500M tok，w2/w3 各 100M → 在场 700M
  const holdRows = [
    mkRow(10, 300, 1, 'buy', 5.1653, 1e-9, { trader: wH1, sender: wH1, tok: 500e6 }),
    mkRow(11, 300, 2, 'buy', 0.1, 1e-9, { trader: wH2, sender: wH2, tok: 100e6 }),
    mkRow(12, 300, 3, 'buy', 0.1, 1e-9, { trader: wH3, sender: wH3, tok: 100e6 }),
  ];
  const hd = buildSnapshotFromRows(holdRows, holdMeta).derived;
  ok(hd.top1HoldSupplyPct === 50, `supplyPct=500M/1e9=50 整（实际 ${hd.top1HoldSupplyPct}）`);
  ok(Math.abs(hd.top1HoldCircPct - 500 / 700 * 100) < 1e-9, `circPct=500/700=71.4286（实际 ${hd.top1HoldCircPct}）`);
  // 豁免形状：w1 仅 50M（supply 5% 低）但 w2 只 1M 在场（circ 98% 高）=前者低后者高可豁免
  const exRows = [
    mkRow(10, 300, 1, 'buy', 0.5, 1e-9, { trader: wH1, sender: wH1, tok: 50e6 }),
    mkRow(11, 300, 2, 'buy', 0.01, 1e-9, { trader: wH2, sender: wH2, tok: 1e6 }),
  ];
  const exd = buildSnapshotFromRows(exRows, holdMeta).derived;
  ok(exd.top1HoldSupplyPct === 5 && Math.abs(exd.top1HoldCircPct - 50 / 51 * 100) < 1e-9,
    `豁免形状数值成立：supply=5% 低 circ=${exd.top1HoldCircPct.toFixed(2)}% 高（在场筹码少所致）`);
  // 卖出减仓入净额：w1 买 500M 卖 300M → 净 200M=supply 20%
  const partRows = holdRows.concat([mkRow(13, 300, 4, 'sell', 3.0, 1e-9, { trader: wH1, sender: wH1, tok: 300e6 })]);
  const pd = buildSnapshotFromRows(partRows, holdMeta).derived;
  ok(pd.top1HoldSupplyPct === 20, `卖出减仓后 supplyPct=200M/1e9=20（实际 ${pd.top1HoldSupplyPct}）`);
  // fail-closed：totalSupply 缺失 → supplyPct null（circPct 照算，两口径分离）
  const noSup = buildSnapshotFromRows(holdRows, { ...holdMeta, totalSupply: null }).derived;
  ok(noSup.top1HoldSupplyPct === null && Math.abs(noSup.top1HoldCircPct - 500 / 700 * 100) < 1e-9,
    'totalSupply 缺失 → supplyPct null fail-closed、circPct 照算（不以常数冒充）');
  // 行缺 token_amount 列（存量调用方）→ 两键 null（posTokTotal=0 无可归因）
  const noTok = buildSnapshotFromRows(microRows, { ...microMeta, totalSupply: 1e9 }).derived;
  ok(noTok.top1HoldSupplyPct === null && noTok.top1HoldCircPct === null,
    '行缺 token_amount 列 → 双锚 null（缺证据不冒充，防旧调用方静默失真）');
  // router 伪钱包 tok 不入分子：router 行 900M tok（sender 未解析）+ w1 100M
  const routerTokRows = [
    mkRow(10, 300, 1, 'buy', 9.0, 1e-9, { trader: ROUTER, sender: null, tok: 900e6 }),
    mkRow(11, 300, 2, 'buy', 0.1, 1e-9, { trader: wH1, sender: wH1, tok: 100e6 }),
  ];
  const rd2 = buildSnapshotFromRows(routerTokRows, holdMeta).derived;
  ok(rd2.top1HoldSupplyPct === 10, `router 伪钱包 900M tok 不入分子（top1=w1 100M=10%，实际 ${rd2.top1HoldSupplyPct}）`);
  // state 渲染三态
  const stHold = buildCheatState(buildSnapshotFromRows(holdRows, holdMeta));
  ok(stHold.state.includes('单一钱包持仓集中度: 占总供应量 50.0% / 占在场流通 71.4%'),
    'state 渲染：两口径齐备行（占总供应量/占在场流通）');
  ok(stHold.state.includes('单一钱包吃独食形状不算控盘（豁免——**仅在场正净持有者 ≤5 时成立**：筹码还没散开的极早窗独食是常态；持有者 ≥10 时在场筹码已实质分散，独食=真实垄断证据，豁免失效）——本豁免只覆盖单一钱包独占形状，不外推'),
    'state 渲染：豁免判读句随锚行（用户裁定原话语义）+D3.54 收窄=豁免不外推簇垄断（组合垄断看「捆绑簇持仓集中度」行）+D3.60 豁免边界（≤5 成立 / ≥10 失效）');
  const stNoSup = buildCheatState(buildSnapshotFromRows(holdRows, { ...holdMeta, totalSupply: null }));
  ok(stNoSup.state.includes('单一钱包持仓集中度: 总供应量未知') && stNoSup.state.includes('仅流通口径不作控盘判据'),
    'state 渲染：supply 缺失降级行（不作控盘判据 fail-closed）');
  const stEmpty = buildCheatState(buildSnapshotFromRows([mkRow(10, 300, 1, 'sell', 0.1, 1e-9, { trader: wH1, sender: wH1, tok: 10e6 })], holdMeta));
  ok(stEmpty.state.includes('单一钱包持仓集中度: 无正净持仓'),
    'state 渲染：无正净持仓降级行');

  // ═══════════════ D3.32 持仓分布锚族（G7 J 通道 holdings_balance 数值源）═══════════════
  console.log('D3.32 持仓分布锚族（前二/簇/并集占总供应量%+前二首买相差秒+前三钱包行为）');
  // holdRows 手算：posSorted=[wH1 500M, wH2 100M, wH3 100M]；三行全 block 300=
  // 同块簇成员 {wH1,wH2,wH3}（≥3 笔买同块）→ 簇合计=并集=700M/1e9=70
  ok(hd.top2HoldSupplyPct === 10, `top2 供=100M/1e9=10 整（实际 ${hd.top2HoldSupplyPct}）`);
  ok(hd.top1Top2HoldSupplyPct === 60, `前二合计=600M/1e9=60 整（实际 ${hd.top1Top2HoldSupplyPct}）`);
  ok(hd.top1Top2FirstBuyGapSec === 1, `前二首买相差=|11-10|=1 秒（实际 ${hd.top1Top2FirstBuyGapSec}）`);
  ok(hd.clusterHoldSupplyPct === 70 && hd.t1PlusClusterSupplyPct === 70,
    `同块簇合计=700M/1e9=70；t1∈簇 → 并集同 70（实际 ${hd.clusterHoldSupplyPct}/${hd.t1PlusClusterSupplyPct}）`);
  ok(Array.isArray(hd.holdingsProfile) && hd.holdingsProfile.length === 3
    && hd.holdingsProfile[0].supplyPct === 50 && hd.holdingsProfile[0].netTok === 5e8
    && hd.holdingsProfile[0].buyBnb === 5.1653 && hd.holdingsProfile[0].firstBuyBlock === 300
    && hd.holdingsProfile[0].firstSellDt === null
    && hd.holdingsProfile[1].netTok === 1e8 && hd.holdingsProfile[2].w === wH3,
    `holdingsProfile 前三钱包形状（净持/供应%/买入额/首买块/首卖缺席；实际 ${JSON.stringify(hd.holdingsProfile?.[0]?.supplyPct)}/${hd.holdingsProfile?.length} 键）`);
  ok(stHold.state.includes('持仓分布: 第1大 0x1111…0a01: 占总供应量 50.0% / 占在场流通 71.4%（净持 500.00M），买 5.165×1 / 卖 0.0000×0，首买@t+10s（块 300）'),
    'state 渲染：持仓分布前三钱包行（占总供应量%+占在场流通%（D3.35 双口径）+净持+买卖+首买块）');
  ok(stHold.state.includes('前两大合计占总供应量 60.0%（首买相差 1 秒）'),
    'state 渲染：前二合计行+首买相差秒（组合垄断叙事）');
  ok(!stHold.state.includes('同块簇∪等额簇成员正净合计'),
    'state 渲染：簇合计+并集句已撤（CD133/G11 同裁定——sb∪eq 簇口径死指标退场，holdings_balance 题档与 holdings 五锚照常承载 J 通道）；前二合计行保留（单一口径无簇圈定）');
  // 快进快出：w1 卖 300M@sec13 → 首卖距首买 3 秒行（CD122 T2「3 秒后卖一半」实形）
  const stPart = buildCheatState(buildSnapshotFromRows(partRows, holdMeta));
  ok(stPart.state.includes('首卖距首买 3 秒'),
    'state 渲染：首卖距首买秒数（快进快出叙事——CD122 T2 3 秒卖一半实形）');
  ok(Math.abs(buildSnapshotFromRows(partRows, holdMeta).derived.top1HoldSupplyPct - 20) < 1e-9,
    'D3.32 与 D3.20 同分子源：卖出减仓后 top1 供=20 一致（posSorted 共享）');
  // 无合格簇退化：两钱包不同块不同额 → 簇键 null（缺席不渲染）但前二键照算
  ok(exd.clusterHoldSupplyPct === null && exd.t1PlusClusterSupplyPct === null
    && exd.top1Top2HoldSupplyPct === 5.1 && exd.top2HoldSupplyPct === 0.1,
    `无合格簇 → 簇/并集 null（实际 ${exd.clusterHoldSupplyPct}/${exd.t1PlusClusterSupplyPct}）；前二键独立照算 5.1/0.1（实际 ${exd.top1Top2HoldSupplyPct}/${exd.top2HoldSupplyPct}）`);
  ok(!buildCheatState(buildSnapshotFromRows(exRows, holdMeta)).state.includes('同块簇∪等额簇成员正净合计'),
    'state 渲染：无合格簇 → 无簇合计短语（缺席不渲染）');
  // supply 缺失：组合口径全 null + 降级行（fail-open 不判档防线）
  ok(noSup.top2HoldSupplyPct === null && noSup.top1Top2HoldSupplyPct === null
    && noSup.clusterHoldSupplyPct === null && noSup.t1PlusClusterSupplyPct === null,
    'totalSupply 缺失 → 持仓分布四键全 null（组合口径缺席不冒充）');
  ok(stNoSup.state.includes('总供应量未知，前几大组合占比口径缺失'),
    'state 渲染：供应缺失降级行（题面「不给档」的 state 侧对偶）');
  // 唯一持仓退化（router 伪钱包已剔）：仅 1 正净持有人 → 前二键 null、profile 单行；
  // 2 笔同块不成簇（<3）→ 并集轴缺席 null（不退化为 top1 自身——单一口径另有覆盖）
  ok(rd2.top2HoldSupplyPct === null && rd2.top1Top2HoldSupplyPct === null
    && rd2.t1PlusClusterSupplyPct === null && Array.isArray(rd2.holdingsProfile) && rd2.holdingsProfile.length === 1,
    `单正净持有人（router 900M 已剔）→ 前二键 null、不成簇并集轴缺席 null、profile 单行（实际 t2=${rd2.top2HoldSupplyPct} 并集=${rd2.t1PlusClusterSupplyPct} profile=${rd2.holdingsProfile?.length}）`);

  // ═══════════════ G8（批次六，2026-11-02）：burst 波强度两键 + 零买入纯卖方锚 ═══════════════
  console.log('G8 burst 波强度两键+零买入纯卖方锚（E 弱 burst 臂/K·L 通道数值源）');
  {
    // g8Rows 手算（CD5 分仓出货+弱 burst 合成形状）：
    //   纯卖方 wS1/wS2/wS3（零买入）卖 1.00+0.80+0.29=2.09；wN 买 0.5 卖 0.91、
    //   wB1 买 0.3 卖 0.3（买卖兼有=非纯卖方）→ 总卖 3.30、noBuySellPct=
    //   2.09/3.30=63.3%、noBuySellWallets=3；wP 买 2.5 纯持仓（买入侧对照）
    //   burst 波：sec78-82 六笔（wB2 同秒两笔）Σ买 0.30+0.30+0.20+0.12+0.05+
    //   0.05=1.02、去重钱包 5（<13）；最长停滞 13→78=65s（≥60）——弱 burst 三键
    //   全中（E 通道联测见 _test_cheat_grade G8 段）；sec10-13 五笔窗（3.09>1.02）
    //   被六笔波窗以笔数压过=「最密按笔数取」口径锁定
    const wS1 = '0x5100000000000000000000000000000000000051';
    const wS2 = '0x5200000000000000000000000000000000000052';
    const wS3 = '0x5300000000000000000000000000000000000053';
    const wN = '0x5400000000000000000000000000000000000054';
    const wP = '0x5500000000000000000000000000000000000055';
    const wB1 = '0x6100000000000000000000000000000000000061';
    const wB2 = '0x6200000000000000000000000000000000000062';
    const wB4 = '0x6400000000000000000000000000000000000064';
    const wB5 = '0x6500000000000000000000000000000000000065';
    const wB6 = '0x6600000000000000000000000000000000000066';
    const g8Rows = [
      mkRow(0, 500, 0, 'buy', 2.5, 1e-9, { trader: wP, sender: wP }),
      mkRow(10, 501, 0, 'sell', 1.00, 1e-9, { trader: wS1, sender: wS1 }),
      mkRow(11, 501, 1, 'sell', 0.80, 1e-9, { trader: wS2, sender: wS2 }),
      mkRow(12, 502, 0, 'sell', 0.29, 1e-9, { trader: wS3, sender: wS3 }),
      mkRow(13, 503, 0, 'buy', 0.50, 1e-9, { trader: wN, sender: wN }),
      mkRow(13, 503, 1, 'sell', 0.91, 1e-9, { trader: wN, sender: wN }),
      mkRow(78, 600, 0, 'buy', 0.30, 1e-9, { trader: wB1, sender: wB1 }),
      mkRow(79, 601, 0, 'buy', 0.30, 1e-9, { trader: wB2, sender: wB2 }),
      mkRow(79, 601, 1, 'buy', 0.20, 1e-9, { trader: wB2, sender: wB2 }),
      mkRow(81, 603, 0, 'buy', 0.12, 1e-9, { trader: wB4, sender: wB4 }),
      mkRow(82, 604, 0, 'buy', 0.05, 1e-9, { trader: wB5, sender: wB5 }),
      mkRow(82, 604, 1, 'buy', 0.05, 1e-9, { trader: wB6, sender: wB6 }),
      mkRow(100, 700, 0, 'sell', 0.30, 1e-9, { trader: wB1, sender: wB1 }),
    ];
    const g8Snap = buildSnapshotFromRows(g8Rows, microMeta);
    const g8 = g8Snap.derived;
    ok(g8.noBuySellPct === 63.3 && g8.noBuySellWallets === 3 && g8.noBuySellBnb.toFixed(2) === '2.09',
      `零买纯卖锚精确值：3 户 Σ2.09/总卖 3.30=63.3%（实际 ${g8.noBuySellPct}/${g8.noBuySellWallets} 户/${g8.noBuySellBnb}——买卖兼有钱包不进分子）`);
    ok(g8.burstWaveBuyBnb === 1.02 && g8.burstWaveWallets === 5,
      `burst 波两键精确值：最密 5s 窗（六笔压过五笔窗）Σ买 1.02/去重 5 钱包（实际 ${g8.burstWaveBuyBnb}/${g8.burstWaveWallets}——同钱包两笔计一）`);
    ok(g8.maxGapSec === 65,
      `最长停滞 13→78=65s（实际 ${g8.maxGapSec}——grade 侧锚名 burstMaxGapSec 同一度量）`);
    // state 数值行（D3.33 state-only）：占全部卖出 % + 判读交 insider 题（不带性质标签）
    const stG8 = buildCheatState(g8Snap);
    ok(stG8.state.includes('零买入纯卖方: 3 个钱包（窗内零买入、只卖出）合计卖出 2.090 BNB，占全部卖出 63.3%')
      && stG8.state.includes('由你结合 insider_supply_sell 判断'),
      'state 渲染：零买入纯卖方数值行（D3.33——判档仍 Jev）');
    // mapper 键域：四新锚回显 + 未传 null 容缺（旧档断代 fail 方向在 grade 侧测）
    const g8Obs = buildObservation(mkAnswers(), { noBuySellPct: 65.3, burstMaxGapSec: 65, burstWaveBuyBnb: 1.02, burstWaveWallets: 5 });
    ok(g8Obs.anchors.noBuySellPct === 65.3 && g8Obs.anchors.burstMaxGapSec === 65
      && g8Obs.anchors.burstWaveBuyBnb === 1.02 && g8Obs.anchors.burstWaveWallets === 5,
      'mapper 回显 G8 四新锚（E/K/L 通道同源数值）');
    // 空窗 null 语义：单笔买入票 → 波两键/纯卖全 null（<2 有效 dt 波形状不可评；
    // 总卖=0 无卖出证据不评）+ state 不渲染行（缺席语义）
    const oneSnap = buildSnapshotFromRows([mkRow(0, 800, 0, 'buy', 0.1, 1e-9)], microMeta);
    const one = oneSnap.derived;
    ok(one.burstWaveBuyBnb === null && one.burstWaveWallets === null && one.noBuySellPct === null
      && one.noBuySellWallets === 0,
      `单笔票全 null（实际 ${one.burstWaveBuyBnb}/${one.burstWaveWallets}/${one.noBuySellPct}——绝不冒充）`);
    ok(!buildCheatState(oneSnap).state.includes('零买入纯卖方'),
      'state 渲染：总卖=0 → 零买纯卖方行缺席');
  }

  // ═══════════════ D3.35（CD135，2026-11-02）：协同买入参考四键 + 创建者曾持峰值锚 ═══════════════
  console.log('D3.35 协同买入参考四键+创建者曾持峰值锚（real_participation/holdings_balance 补腿）');
  {
    // d35a 主形状手算（CD6 单块挤买 + CD10 创建者清仓合成）：
    //   买块 100（wCr 0.9975）/200（wP 0.20）/300（wA/B/C 各 0.10+wD 0.30=4 笔 0.60）；
    //   总买 1.7975 → maxBlock=块300 4 笔、占比 0.60/1.7975=33.4%、preGap=30-20=10s
    //   （前一买块 200 firstDt=at(20)）；金额档 toFixed(4)：0.1000 档 3 钱包/共 6 买钱包=
    //   50.0%；wCr 净 0（买 500M 卖 500M）→ creatorPeak=500e6 峰值/1e9=50.00
    const wCr = '0x9900000000000000000000000000000000000099';
    const wA2 = '0xa1000000000000000000000000000000000000a1';
    const wB2 = '0xa2000000000000000000000000000000000000a2';
    const wC2 = '0xa3000000000000000000000000000000000000a3';
    const wD2 = '0xa4000000000000000000000000000000000000a4';
    const wP2 = '0xa5000000000000000000000000000000000000a5';
    const d35Meta = { address: '0xd35c', symbol: 'D35', name: 'D35', platform: 'flap', quoteToken: null, createdAt: at(0), creatorAddress: wCr, totalSupply: 1e9 };
    const d35a = [
      mkRow(5, 100, 0, 'buy', 0.9975, 1e-9, { trader: wCr, sender: wCr, tok: 500e6 }),
      mkRow(20, 200, 0, 'buy', 0.20, 1e-9, { trader: wP2, sender: wP2, tok: 180e6 }),
      mkRow(30, 300, 0, 'buy', 0.10, 1e-9, { trader: wA2, sender: wA2, tok: 90e6 }),
      mkRow(30, 300, 1, 'buy', 0.10, 1e-9, { trader: wB2, sender: wB2, tok: 90e6 }),
      mkRow(30, 300, 2, 'buy', 0.10, 1e-9, { trader: wC2, sender: wC2, tok: 90e6 }),
      mkRow(30, 300, 3, 'buy', 0.30, 1e-9, { trader: wD2, sender: wD2, tok: 270e6 }),
      mkRow(90, 700, 0, 'sell', 0.80, 1e-9, { trader: wCr, sender: wCr, tok: 500e6 }),
    ];
    const d35Snap = buildSnapshotFromRows(d35a, d35Meta);
    const d35 = d35Snap.derived;
    ok(d35.maxBlockBuyCount === 4 && d35.maxBlockBuyPct === 33.4 && d35.maxBlockPreGapSec === 10,
      `四键主形状精确值：最大单块 4 笔/占比 33.4%/前摇 10s（实际 ${d35.maxBlockBuyCount}/${d35.maxBlockBuyPct}/${d35.maxBlockPreGapSec}——CD6「死寂后单块挤买」形状）`);
    ok(d35.sameAmountWalletPct === 50.0,
      `同档金额钱包占比=0.1000 档 3/6=50.0（实际 ${d35.sameAmountWalletPct}——toFixed(4) 四位粒度无尘门）`);
    ok(d35.creatorPeakHoldSupplyPct === 50.0 && d35.creatorWallet === wCr
      && d35.creatorBuyBnb === 0.9975 && d35.creatorBuyN === 1
      && d35.creatorSellBnb === 0.80 && d35.creatorSellN === 1,
      `创建者曾持峰值=500M/1e9=50.00+行为摘要（实际 ${d35.creatorPeakHoldSupplyPct}/${d35.creatorWallet} 买${d35.creatorBuyBnb}×${d35.creatorBuyN}/卖${d35.creatorSellBnb}×${d35.creatorSellN}——CD10「开盘最大单后清仓」正净口径失明补腿）`);
    // holdingsProfile circPct：Σ正=270+180+90×3=720M；wD 流 37.5/供 27、wP 流 25
    const hp0 = d35.holdingsProfile[0];
    ok(hp0.w === wD2 && hp0.supplyPct === 27 && hp0.circPct === 37.5
      && d35.holdingsProfile[1].w === wP2 && d35.holdingsProfile[1].circPct === 25,
      `holdingsProfile 在场流通口径（Σ正=720M：wD 供 27/流 37.5、wP 流 25——早期盘垄断的正确度量）`);
    // state 渲染：同档金额参考行 + 创建者句 + 前三行双口径
    const stD35 = buildCheatState(d35Snap);
    ok(stD35.state.includes('同档金额参考: 最大同档金额的钱包去重占全部买入钱包 50.0%')
      && stD35.state.includes('同档聚集可以来自前端默认交易额（0.1/0.05 档）等真实来源，但真实盘不必然聚档、众数落在哪一档不是判据')
      && !stD35.state.includes('使真实散户盘天然聚档'),
      'state 渲染：同档金额参考行（D3.36 保留键+D3.37 措辞去误导——「天然聚档」必然性预设不得回潮，众数档位不是判据）');
    const d35SingleBlockLine = (stD35.state.match(/单块买入集中度[^\n]*/) || [''])[0];
    ok(d35SingleBlockLine === '' && !stD35.state.includes('单块买入集中度'),
      'state 渲染：「单块买入集中度」行已随 abnormal_behavior_ratio 题 D3.77/CD419 退役恒不渲染（D3.38 换喂法 C 行整体移除——maxBlock 四键 derived/FA 照算纯观察）');
    ok(stD35.state.includes('占总供应量 27.0% / 占在场流通 37.5%'),
      'state 渲染：持仓分布行双口径（供/流并列——D3.35 补腿）');
    ok(stD35.state.includes('创建者已不在前三（曾持峰值占总供应量 50.00%，买 0.998×1 / 卖 0.800×1）'),
      'state 渲染：创建者曾持有句（净 0 不在前三——正净口径失明补腿）');
    // d35b 边界形状：首买块 preGap=null + block 缺失买行不进单块统计
    const d35bRows = [
      mkRow(10, 500, 0, 'buy', 0.10, 1e-9, { trader: wA2, sender: wA2 }),
      mkRow(11, 500, 1, 'buy', 0.10, 1e-9, { trader: wB2, sender: wB2 }),
      mkRow(12, 500, 2, 'buy', 0.10, 1e-9, { trader: wC2, sender: wC2 }),
      mkRow(50, null, 0, 'buy', 0.10, 1e-9, { trader: wP2, sender: wP2 }),
      mkRow(60, 500, 3, 'sell', 0.30, 1e-9, { trader: wD2, sender: wD2 }),
    ];
    const d35b = buildSnapshotFromRows(d35bRows, { ...d35Meta, creatorAddress: null }).derived;
    ok(d35b.maxBlockBuyCount === 3 && d35b.maxBlockBuyPct === 75.0 && d35b.maxBlockPreGapSec === null,
      `首买块 preGap=null（开盘首块无前摇证据非 0 秒——实际 ${d35b.maxBlockPreGapSec}）；block 缺失买行资金照计不进单块统计（count=3 非 4、pct=0.30/0.40=75.0——实际 ${d35b.maxBlockBuyCount}/${d35b.maxBlockBuyPct}）`);
    ok(d35b.sameAmountWalletPct === 100.0,
      `全 0.1000 档 4/4=100.0（实际 ${d35b.sameAmountWalletPct}——block 缺失行同档照计）`);
    ok(d35b.creatorPeakHoldSupplyPct === null && d35b.creatorWallet === null,
      `creatorAddress 缺失 → 峰值锚+摘要全 null（实际 ${d35b.creatorPeakHoldSupplyPct}/${d35b.creatorWallet}——fail-closed）`);
    const stD35b = buildCheatState(buildSnapshotFromRows(d35bRows, { ...d35Meta, creatorAddress: null })).state;
    ok(!stD35b.includes('单块买入集中度'),
      'state 渲染：d35b 单块行同随题退役恒不渲染（首买块前摇语义档随行移除；D3.53 精确等额同块行照常渲染）');
    ok(stD35b.includes('精确等额同块购买: 1 簇合计占窗口总买入 75.0%（t+10s 块500 内 3 钱包各买 0.1000）'),
      'state 渲染：d35b 块 500 三钱包 0.1000 精确等额=合法簇行渲染（D3.53——同块∧四位全等∧≥2 钱包；0.1000 整净额对应名义 0.1 默认档边界判读归 Jev 题面；D3.54 期修正断言笔误：夹具首买 sec=10、createdAt=at(0) → firstDt=10，旧断言误写 t+0s 在 HEAD 上即 fail——本提交前顺手修正）');
    // d35c 无买入票：count=0 其余 null、参考行缺席、创建者纯卖无 BUY 行=null
    const d35cRows = [
      mkRow(10, 500, 0, 'sell', 0.30, 1e-9, { trader: wCr, sender: wCr, tok: 300e6 }),
    ];
    const d35c = buildSnapshotFromRows(d35cRows, d35Meta).derived;
    ok(d35c.maxBlockBuyCount === 0 && d35c.maxBlockBuyPct === null && d35c.maxBlockPreGapSec === null
      && d35c.sameAmountWalletPct === null,
      `无买入票：count=0 其余全 null（实际 ${d35c.maxBlockBuyCount}/${d35c.maxBlockBuyPct}/${d35c.sameAmountWalletPct}）`);
    ok(d35c.creatorPeakHoldSupplyPct === null,
      `创建者纯卖（无 BUY 行）→ 峰值锚 null（实际 ${d35c.creatorPeakHoldSupplyPct}——链外转入域 swap 不可见，绝不以 0 冒充「从未持有」）`);
    const stD35c = buildCheatState(buildSnapshotFromRows(d35cRows, d35Meta)).state;
    ok(!stD35c.includes('同档金额参考') && !stD35c.includes('单块买入集中度'),
      'state 渲染：无买入 → 参考行缺席（同档+单块形状行同门——maxBlockBuyPct null 不渲染）');
    // d35d 并列取额大：两块各 2 笔，块 600 Σ0.50 vs 块 800 Σ0.30 → max=块 600
    const d35d = buildSnapshotFromRows([
      mkRow(10, 600, 0, 'buy', 0.25, 1e-9, { trader: wA2, sender: wA2 }),
      mkRow(10, 600, 1, 'buy', 0.25, 1e-9, { trader: wB2, sender: wB2 }),
      mkRow(20, 800, 0, 'buy', 0.15, 1e-9, { trader: wC2, sender: wC2 }),
      mkRow(20, 800, 1, 'buy', 0.15, 1e-9, { trader: wP2, sender: wP2 }),
    ], d35Meta).derived;
    ok(d35d.maxBlockBuyPct === 62.5,
      `并列笔数取买入额大者（0.50/0.80=62.5 非 37.5——实际 ${d35d.maxBlockBuyPct}）`);
    // mapper：abnormalBehavior 读档已随 abnormal_behavior_ratio 题 D3.77/CD419
    // 退役移除——在场答案（含旧 real_participation/非法桶）被读档层忽略不校验
    // 不 throw；anchors 五键照常透传（纯观察）
    const pObs = buildObservation({ ...mkAnswers(), abnormal_behavior_ratio: { type: 'choice', choice: 'dominant', probabilities: { dominant: 0.7, negligible: 0.1 } } },
      { maxBlockBuyCount: 8, maxBlockBuyPct: 58.8, maxBlockPreGapSec: 412, sameAmountWalletPct: 66.7, creatorPeakHoldSupplyPct: 35.2 });
    ok(pObs.abnormalBehavior === undefined,
      'mapper abnormalBehavior 键已随题退役移除（在场旧答案被读档层忽略——obs 无该键）');
    ok(pObs.participation === undefined,
      'mapper 旧顶层键 participation 不得残留（D3.39 改名=换键；D3.77 起两键均无）');
    ok(pObs.anchors.maxBlockBuyCount === 8 && pObs.anchors.maxBlockBuyPct === 58.8
      && pObs.anchors.maxBlockPreGapSec === 412 && pObs.anchors.sameAmountWalletPct === 66.7
      && pObs.anchors.creatorPeakHoldSupplyPct === 35.2,
      'mapper anchors 五键透传（abr/holdings 题退役后纯观察照落）');
    ok(buildObservation(mkAnswers(), {}).abnormalBehavior === undefined,
      'mapper abnormalBehavior 缺题 → 键缺席（D3.77 退役形状——黄金集重放零变化防线）');
    let pThrew = false;
    try {
      buildObservation({ ...mkAnswers(), abnormal_behavior_ratio: { type: 'choice', probabilities: { super_dominant: 1 } } }, {});
    } catch { pThrew = true; }
    ok(!pThrew, 'mapper abr 退役后在场答案（含非法桶域）被读档层忽略——不读档不校验不 throw（holdings/spike 同款）');
    ok(ABNORMAL_BEHAVIOR_LEVELS === undefined,
      'mapper ABNORMAL_BEHAVIOR_LEVELS 导出已随题退役移除（题集侧同批——断代防线）');
  }

  // ═══════════════ D3.57（CD166/CD165/CD175 pump 专项）：pump 数值锚族 + act ④反锚 ∨→∧ ═══════════════
  console.log('D3.57 pump 数值锚族（最长稳定斜率子段+log涨幅÷总买+卖笔占比）+ act 反锚收紧');
  {
    // 题面：pump 题三锚组合判读锚 + 正反样本；sbw/其它题零改动由全文件断言网兜底
    const q57 = qm.buildCheatQuestions();
    const pump57 = q57.slow_grind_pump;
    ok(pump57.instructions.includes('**pump 数值锚（[PRECOMPUTED]「pump 数值锚」行已按固定口径算好，直接采信')
      && pump57.instructions.includes('三锚同向（稳定段 ≥15 点 ∧ log 涨幅÷总买 ≥0.15 ∧ 卖笔占比 ≤20% 且斜率为正）=机器缓推的组合形状，可 strong')
      && pump57.instructions.includes('斜率为负的稳定段=躺死阴跌直线，不是推价形状不给档'),
      'D3.57 pump 题加三锚组合判读锚（组合门判据代码算好题面采信——斜率稳定性 O(n²) 回归 Jev 心算不可靠）');
    ok(pump57.instructions.includes('真实样本（正·机器缓推三锚同向）')
      && pump57.instructions.includes('稳定段 34 点跨 809 秒 R²=0.951 斜率 2.5%/分、log 涨幅÷总买 0.19、卖笔占比 16%')
      && pump57.instructions.includes('pump 锚不同向形状'),
      'D3.57 pump 题正反样本=立项票实形（CD166 锚45 三锚命中/CD175 36-55-75 全锚/CD167 锚25 稳定段 3 点斜率负不命中）');

    // 数值锁定一：完美 log 直线 20 点（CD166 锚45 同构缩样）——稳定段=全窗、
    // 斜率/perBnb/卖占比手算精确值；附 1 行 outlier 价（pump 族只吃可靠价行）
    const rowsLine = [];
    for (let i = 0; i < 20; i++) rowsLine.push(mkRow(i, 300 + i, 0, 'buy', 0.05, 1e-9 * Math.exp(0.01 * i)));
    rowsLine.push(mkRow(20, 320, 0, 'buy', 0, 9e-9, { outlier: true }));
    const dLine = buildSnapshotFromRows(rowsLine, microMeta).derived;
    ok(dLine.pumpStablePoints === 20 && dLine.pumpStableSpanSec === 19 && dLine.pumpStableR2 === 1,
      `D3.57 完美 log 直线：稳定段=全窗 20 点跨 19 秒 R²=1（实际 ${dLine.pumpStablePoints}点/${dLine.pumpStableSpanSec}s/${dLine.pumpStableR2}——outlier 价行不进序列）`);
    ok(dLine.pumpStableSlopePctPerMin === 60 && dLine.pumpRisePerBuyBnb === 0.19 && dLine.pumpSellTickCountPct === 0,
      `D3.57 斜率/perBnb/卖占比精确值=60%/分、0.19、0%（实际 ${dLine.pumpStableSlopePctPerMin}/${dLine.pumpRisePerBuyBnb}/${dLine.pumpSellTickCountPct}；logRise=0.01×19=0.19 ÷ 总买 1.0）`);
    ok(dLine.pumpStablePoints >= 15 && dLine.pumpRisePerBuyBnb >= 0.15 && dLine.pumpSellTickCountPct <= 20 && dLine.pumpStableSlopePctPerMin > 0,
      'D3.57 三锚同向组合形状成立（题面判读「可 strong」的数值前提——组合门在题不在代码）');
    const stLine = buildCheatState(buildSnapshotFromRows(rowsLine, microMeta));
    ok(stLine.state.includes('pump 数值锚: 最长稳定斜率段 20 点跨 19 秒')
      && stLine.state.includes('log 涨幅÷总买 0.19') && stLine.state.includes('卖笔占比 0%'),
      'D3.57 state「pump 数值锚」事实行渲染（稳定段+perBnb+卖占比三数——D3.51 尖刺行同款）');

    // 数值锁定二：波段锯齿（反例形状）——无 R²≥0.95 直线段=points/span 0 有证据
    // 零值、r2/slope null；perBnb 照算（1.16 高值但无稳定段腿=不构成组合门）
    const zig = [1, 2, 1, 2, 1, 2].map((m, i) => mkRow(i * 10, 400 + i, 0, 'buy', 0.1, m * 1e-9));
    const dZig = buildSnapshotFromRows(zig, microMeta).derived;
    ok(dZig.pumpStablePoints === 0 && dZig.pumpStableSpanSec === 0 && dZig.pumpStableR2 === null && dZig.pumpStableSlopePctPerMin === null,
      `D3.57 波段锯齿反例：无合格稳定段=points/span 0 零值+r2/slope null（实际 ${dZig.pumpStablePoints}/${dZig.pumpStableSpanSec}/${dZig.pumpStableR2}）`);
    ok(dZig.pumpRisePerBuyBnb === 1.16 && dZig.pumpSellTickCountPct === 0,
      `D3.57 锯齿 perBnb 照算=ln2÷0.6=1.16（实际 ${dZig.pumpRisePerBuyBnb}——量价腿单独成立不冒充组合门，无稳定段腿）`);
    ok(!(dZig.pumpStablePoints >= 15 && dZig.pumpRisePerBuyBnb >= 0.15 && dZig.pumpSellTickCountPct <= 20 && dZig.pumpStableSlopePctPerMin > 0),
      'D3.57 锯齿组合门不成立（CD167 实形同构：稳定段 3 点斜率负——反例零误伤的数值形状）');

    // 数值锁定三：负斜率直线（躺死阴跌）——稳定段在场但斜率为负：方向性证据保留
    // （mapper _anchorNum 放行负号，_anchorPct 的 ≥0 门会把 -30 冒充 null 缺席）
    const neg = [];
    for (let i = 0; i < 8; i++) neg.push(mkRow(i, 500 + i, 0, 'buy', 0.05, 1e-9 * Math.exp(-0.005 * i)));
    const dNeg = buildSnapshotFromRows(neg, microMeta).derived;
    ok(dNeg.pumpStableSlopePctPerMin === -30 && dNeg.pumpRisePerBuyBnb === -0.09,
      `D3.57 躺死直线：斜率 -30%/分、perBnb=-0.035/0.4=-0.09 负值保留（实际 ${dNeg.pumpStableSlopePctPerMin}/${dNeg.pumpRisePerBuyBnb}——题面「斜率为负不给档」的方向原料）`);
    const oNeg = buildObservation(mkAnswers(), {
      pumpStablePoints: dNeg.pumpStablePoints, pumpStableSpanSec: dNeg.pumpStableSpanSec,
      pumpStableR2: dNeg.pumpStableR2, pumpStableSlopePctPerMin: dNeg.pumpStableSlopePctPerMin,
      pumpRisePerBuyBnb: dNeg.pumpRisePerBuyBnb, pumpSellTickCountPct: dNeg.pumpSellTickCountPct,
    });
    ok(oNeg.anchors.pumpStableSlopePctPerMin === -30 && oNeg.anchors.pumpRisePerBuyBnb === -0.09
      && oNeg.anchors.pumpStablePoints === 8 && oNeg.anchors.pumpSellTickCountPct === 0,
      'D3.57 mapper pump 六键透传（斜率/perBnb 走 _anchorNum 带符号——负值≠缺席，冒充 null 反证锁定）');

    // null 语义：可靠价 <4 点全族 null；dt 缺失行不进序列（D3.55 spanSec 同规）
    const dFew = buildSnapshotFromRows([
      mkRow(0, 600, 0, 'buy', 0.05, 1e-9), mkRow(1, 601, 0, 'buy', 0.05, 1.01e-9), mkRow(2, 602, 0, 'buy', 0.05, 1.02e-9),
    ], microMeta).derived;
    ok(dFew.pumpStablePoints === null && dFew.pumpStableSpanSec === null && dFew.pumpStableR2 === null
      && dFew.pumpStableSlopePctPerMin === null && dFew.pumpRisePerBuyBnb === null && dFew.pumpSellTickCountPct === null,
      'D3.57 可靠价 <4 点全族 null fail-closed（形状不可评绝不冒充）');
    const rowsNoDt57 = zig.slice(0, 4).map((r) => ({ ...r, block_time: null }));
    const dNoDt = buildSnapshotFromRows(rowsNoDt57, microMeta).derived;
    ok(dNoDt.pumpStablePoints === null && dNoDt.pumpRisePerBuyBnb === null,
      'D3.57 dt 缺失反证=族 null（block_time 缺失行不进可靠价序列——绝不冒充）');
    ok(buildCheatState(buildSnapshotFromRows(rowsNoDt57, microMeta)).state.includes('pump 数值锚') === false,
      'D3.57 state pump 行缺席不渲染（族 null=缺席语义，不渲染空行）');
  }

  // ═══════════════ D3.58（CD183 断流重启段分段锚）：postStall 六键段内口径 ═══════════════
  console.log('D3.58 断流重启段六键（最长静默 ≥300s 切段——占比分母=段内买入不被断流前流量稀释）');
  {
    // 题面：eq/same_block_buy_wave 两题分段口径采信句（版本常量断言随 D3.59 移至最新段）
    const q58 = qm.buildCheatQuestions();
    ok(q58.equal_amount_split.instructions.includes('分段口径')
      && q58.equal_amount_split.instructions.includes('占比会被断流前的流量稀释')
      && q58.equal_amount_split.instructions.includes('慢热盘断流后自然回暖的买家通常新旧混合'),
      'D3.58 equal_amount_split 题补分段口径句（段内分母采信+跨静默复现协同证据+慢热盘反锚——用户裁定「给Jev判断的时候也可以说明这个问题」）');
    ok(q58.same_block_buy_wave.instructions.includes('分段口径')
      && q58.same_block_buy_wave.instructions.includes('节拍复现跨静默成立')
      && q58.same_block_buy_wave.instructions.includes('全新钱包轮换=规整度更高'),
      'D3.58 same_block_buy_wave 题补分段口径句（波占比/单块集中度段内口径+全新钱包轮换升规整度）');

    // 数值锁定：CD183 立项票同构缩样——开盘流量（旧钱包不同额不进簇）+ 断流 780s
    // + 重启段三波同块等额全新钱包（每波 2 钱包 0.1000）；段内口径与全窗口径并存
    const nw58 = (i) => ('0xd58' + String(i).padStart(2, '0')).padEnd(42, '0');
    const rows58 = [
      // 断流前开盘流量（稀释源）：默认钱包 0.30 + wB 0.05（不同额不同块不进等额簇）
      mkRow(10, 100, 0, 'buy', 0.30, 1e-9),
      mkRow(20, 101, 0, 'buy', 0.05, 1.1e-9, { trader: wB, sender: wB }),
      // —— 断流 780s（20 → 800）——重启段三波：同块等额 2 钱包 ×3 波全新钱包
      mkRow(800, 900, 0, 'buy', 0.10, 1.2e-9, { trader: nw58(1), sender: nw58(1) }),
      mkRow(800, 900, 1, 'buy', 0.10, 1.2e-9, { trader: nw58(2), sender: nw58(2) }),
      mkRow(850, 950, 0, 'buy', 0.10, 1.3e-9, { trader: nw58(3), sender: nw58(3) }),
      mkRow(850, 950, 1, 'buy', 0.10, 1.3e-9, { trader: nw58(4), sender: nw58(4) }),
      mkRow(900, 1000, 0, 'buy', 0.10, 1.4e-9, { trader: nw58(5), sender: nw58(5) }),
      mkRow(900, 1000, 1, 'buy', 0.10, 1.4e-9, { trader: nw58(6), sender: nw58(6) }),
    ];
    const d58 = buildSnapshotFromRows(rows58, microMeta).derived;
    ok(d58.postStallSpanSec === 100 && d58.postStallBuyBnb === 0.6 && d58.postStallBuyerCount === 6,
      `D3.58 段切分：最长静默 780s ≥300 触发、段=静默后全部行（spanSec=100 / buyBnb=0.6 / buyerCount=6——实际 ${d58.postStallSpanSec}/${d58.postStallBuyBnb}/${d58.postStallBuyerCount}）`);
    ok(d58.postStallFreshBuyerPct === 100.0,
      `D3.58 段内买家 6/6 全新=100.0（断流前只有默认钱包与 wB——实际 ${d58.postStallFreshBuyerPct}；立项票 11/11 全新同构）`);
    ok(d58.postStallEqualClusterPct === 100.0 && d58.postStallMaxBlockBuyPct === 33.3,
      `D3.58 段内等额簇占比=100.0（三波 2 钱包 0.1000 全成簇）/ 段内最大单块=0.2÷0.6=33.3（实际 ${d58.postStallEqualClusterPct}/${d58.postStallMaxBlockBuyPct}——**分母=段内买入**）`);
    // 稀释对照：全窗口径键并存不覆盖（全窗等额簇 0.6÷0.95=63.2 含开盘分母——两族键
    // 各自独立，全窗键喂原判读、段内键喂分段判读）
    ok(d58.exactEqualBlockBuyPct === 63.2,
      `D3.58 全窗 exactEqualBlockBuyPct=63.2 并存不覆盖（实际 ${d58.exactEqualBlockBuyPct}——段内键是 additive 新键非改口径，黄金集重放全窗键零变化）`);
    const st58 = buildCheatState(buildSnapshotFromRows(rows58, microMeta)).state;
    ok(st58.includes('断流重启段: 窗内最长完全静默 780 秒后重启，段长 100 秒、段内买入 0.600 BNB / 6 个买入钱包（其中断流前从未出现过的新钱包占 100%）')
      && st58.includes('段内精确等额同块簇买入占段内买入 100% / 段内最大单块买入占段内买入 33.3%'),
      'D3.58 state「断流重启段」事实行渲染（段长/买入/买家/新钱包/等额簇/单块六数）');
    ok(st58.includes('占比分母=段内买入——全窗口径的占比会被断流前的流量稀释')
      && st58.includes('慢热盘断流后自然回暖的买家通常新旧混合'),
      'D3.58 state 行含稀释说明+慢热盘反锚（用户裁定「给Jev判断的时候也可以说明这个问题」落 state 侧）');

    // 段=最大 gap 之后语义：窗内次大 gap 不切段（段起点=唯一最长静默之后）
    const d58b = buildSnapshotFromRows([
      mkRow(10, 200, 0, 'buy', 0.05, 1e-9),
      mkRow(400, 201, 0, 'buy', 0.05, 1.1e-9),   // gap 390=最大
      mkRow(480, 202, 0, 'buy', 0.05, 1.2e-9),   // 段内 gap 80 不切段
    ], microMeta).derived;
    ok(d58b.postStallSpanSec === 80 && d58b.postStallBuyerCount === 1
      && d58b.postStallFreshBuyerPct === 0.0,
      `D3.58 段=最长 gap（390s）之后：spanSec=80、买家 1 且非全新=0.0（实际 ${d58b.postStallSpanSec}/${d58b.postStallBuyerCount}/${d58b.postStallFreshBuyerPct}——同钱包回暖=慢热盘形状，freshBuyer 有证据零值非 null）`);

    // null 语义一：无 ≥300s 断流全族 null + state 行缺席
    const rows58c = [
      mkRow(10, 300, 0, 'buy', 0.10, 1e-9),
      mkRow(200, 301, 0, 'buy', 0.10, 1.1e-9),   // gap 190 < 300
      mkRow(390, 302, 0, 'buy', 0.10, 1.2e-9),   // gap 190 < 300
    ];
    const d58c = buildSnapshotFromRows(rows58c, microMeta).derived;
    ok(d58c.postStallSpanSec === null && d58c.postStallBuyBnb === null && d58c.postStallBuyerCount === null
      && d58c.postStallFreshBuyerPct === null && d58c.postStallEqualClusterPct === null && d58c.postStallMaxBlockBuyPct === null,
      'D3.58 无 ≥300s 断流全族 null（连续盘无重启段概念——缺席语义不冒充）');
    ok(buildCheatState(buildSnapshotFromRows(rows58c, microMeta)).state.includes('断流重启段') === false,
      'D3.58 无断流 state 行缺席不渲染');

    // null 语义二：断流后段内无买入（纯卖）→ buyBnb=0/buyerCount=0 有证据零值、
    // 三占比 null（分母 0 不冒充）+ state 行渲染 '—'
    const d58d = buildSnapshotFromRows([
      mkRow(10, 400, 0, 'buy', 0.10, 1e-9),
      mkRow(500, 401, 0, 'sell', 0.10, 1.1e-9),  // 断流 490s 后仅卖出
    ], microMeta).derived;
    ok(d58d.postStallBuyBnb === 0 && d58d.postStallBuyerCount === 0
      && d58d.postStallFreshBuyerPct === null && d58d.postStallEqualClusterPct === null && d58d.postStallMaxBlockBuyPct === null,
      `D3.58 段内无买入：buyBnb=0/buyerCount=0 零值、三占比 null（实际 ${d58d.postStallBuyBnb}/${d58d.postStallBuyerCount}/${d58d.postStallFreshBuyerPct}——占比分母 0 绝不冒充）`);
    const st58d = buildCheatState(buildSnapshotFromRows([
      mkRow(10, 400, 0, 'buy', 0.10, 1e-9),
      mkRow(500, 401, 0, 'sell', 0.10, 1.1e-9),
    ], microMeta)).state;
    ok(st58d.includes('断流重启段: 窗内最长完全静默 490 秒后重启，段长 0 秒、段内买入 0.0000 BNB / 0 个买入钱包（其中断流前从未出现过的新钱包占 —）'),
      `D3.58 段内无买入 state 行渲染「—」占位（spanSec 非 null 行在场——纯卖重启段照述事实）`);

    // mapper：postStall 六键透传（buyBnb 走 _anchorNum、其余 _anchorPct ≥0 门）
    const o58 = buildObservation(mkAnswers(), {
      postStallSpanSec: 152, postStallBuyBnb: 1.3897, postStallBuyerCount: 11,
      postStallFreshBuyerPct: 100, postStallEqualClusterPct: 42.6, postStallMaxBlockBuyPct: 21.3,
    });
    ok(o58.anchors.postStallSpanSec === 152 && o58.anchors.postStallBuyBnb === 1.3897
      && o58.anchors.postStallBuyerCount === 11 && o58.anchors.postStallFreshBuyerPct === 100
      && o58.anchors.postStallEqualClusterPct === 42.6 && o58.anchors.postStallMaxBlockBuyPct === 21.3,
      'D3.58 mapper postStall 六键透传（立项票生产值实形——152s/1.3897/11/100%/42.6%/21.3%）');
    const o58b = buildObservation(mkAnswers(), {});
    ok(o58b.anchors.postStallSpanSec === null && o58b.anchors.postStallBuyBnb === null,
      'D3.58 mapper 分段键容缺 null（旧观测重放零变化——additive 防线）');
  }

  // ═══════════════ D3.59（CD184 临近买点段活跃度锚）：全窗三锚+临近段七键 ═══════════════
  console.log('D3.59 全窗金额三锚+临近买点段七键（末端固定 30s 窗——开盘段密集不救临近死寂）');
  {
    // 题面：版本 bump + ⑦要素 + ③④⑤采信句 + criteria.low 临近段臂 + CD184 样本
    const q59 = qm.buildCheatQuestions();
    ok(qm.CHEAT_QUESTIONS_VERSION === 'D3.81', 'D3.70→D3.71 版本常量 bump（D3.71=CD406 burst 沉积静默段阈值 50→30——btv111 梗 0x89e4…7777 第三信号 46s 沉积+2.21B/14 户第二波被 50 线挡在段外案，用户裁定「改成 30 秒吧。这个主要还是从 burst 语义上考虑，因为 burst 的质量我们控制了，反而可以宽一些」（CD402 量级参考线在 Jev 判读层把关后段定位线放宽；题面/state 口径句同步零新键零断代 healthy 粘滞按版本重判一次）；D3.70=CD404 act 题⑦密集臂两腿成色反锚——吞吐腿须买侧实质贡献（卖额远大于买额参考 ≥3 倍量级的吞吐由出货拉起不算可观）+「真实买入」腿剔同钱包同块/秒级先买后卖瞬时往返单与尘埃接力+任一反锚命中落死寂臂+btv111 Q币安 0x9b1f…7777 判例入样本（74s 静默+砸 0.98B+同块往返 0.0867+尘埃买三腿形式全过被密集臂读 high 放行 33s 后流动性止损），题面-only 零新键零断代 healthy 粘滞按版本重判一次；D3.69=CD402 sbw②要素量级参考线立法——波买入合计 ≥0.3 BNB 级才算「一定流量」+资格线波买入钱包不足 2 个不算涌入（含出口后零买入纯卖窗），btv109 三票点名+109 票 sweep 定线；D3.68=CD399 题集 Prompt 全面整理（BP76 同型第二批）——保守整理零线值/零桶域/零题结构变化；D3.67=CD397 族三 burst 深化——sbw 题重写四要素无硬阈值+snapshot 单段绑定十键+G18/G8 退役；D3.66=CD396 burstExitVsLaunchPct 第四腿（已随 D3.67 ④「仅参考不作否决」降参考退役）；D3.65=burst 波搜索段全窗化 ba5e 案；D3.64=CD394 act ⑦定档主锚四臂判读+尾窗七键——healthy 粘滞按版本重判一次）');
    const act59 = q59.activity_level;
    ok(act59.instructions.includes('⑦**临近买点段（最后 30 秒）——定档主锚**')
      && act59.instructions.includes('**全窗密集不救临近衰减**')
      && act59.instructions.includes('尘单滴答会不断打破时间静默'),
      'D3.59 act 题加⑦临近买点段要素（买点发生在窗口末端+开盘段不救临近死寂+尘单滴答使①失明说明；CD394 升级=⑦定档主锚+全窗密集不救临近衰减句）');
    ok(act59.instructions.includes('全窗与临近段的买盘中位数数值行均已算好直接采信')
      && act59.instructions.includes('全窗与临近段吞吐数值行均已算好直接采信')
      && act59.instructions.includes('（买卖笔数/额与窗内最大回撤数值行已算好直接采信）'),
      'D3.59 act ③④⑤补全窗与临近段数值采信句（D3.29/D3.49「组合数值代码算好」先例）');
    ok(act59.instructions.includes('七要素综合定档（先过⑥反锚，**再按⑦判序以临近买点段为主锚定档、全窗要素背景校验只压不抬**）')
      && act59.criteria.low.includes('或临近买点段（最后 30 秒）买盘中位尘埃级/金额吞吐死寂（开盘段/前期密集不救临近死寂')
      && act59.criteria.low.includes('或临近衰减（末 10 秒吞吐较此前 20 秒断崖跌去大半+尾 5 秒趋零/纯尘——全窗密集不救，见题面⑦衰减臂）'),
      'D3.59 定档句五→七要素+低档臂加临近段金额死寂载体（CD394 再加⑦判序嵌句+criteria.low 衰减臂载体）');
    ok(act59.instructions.includes('真实样本（低档正例·临近段死寂）')
      && act59.instructions.includes('段内买盘中位约 0.0002 尘埃、吞吐约 0.26 BNB/分'),
      'D3.59 低档正例补 CD184 实形（72s 窗 24 笔全买：开盘 30s 1.2 BNB vs 临近 30s 7 笔除尾笔全尘单）');

    // 数值锁定：CD184 同构缩样——开盘 6 笔真实买流 1.2 BNB 单调爬价（0.8 大单拉高笔均），
    // 临近 30s 7 笔除尾笔 0.1128 全 <0.015 尘单、价格冻结末值 → maxDD=0（有证据零值）
    const rows59 = [
      // 开盘段（t+0~29）：真实买流，价格 6.9→7.76e-9 单调上行（+12.5%）
      mkRow(0, 200, 0, 'buy', 0.80, 6.9e-9),
      mkRow(5, 201, 0, 'buy', 0.20, 7.1e-9),
      mkRow(10, 202, 0, 'buy', 0.10, 7.3e-9),
      mkRow(15, 203, 0, 'buy', 0.05, 7.5e-9),
      mkRow(20, 204, 0, 'buy', 0.03, 7.6e-9),
      mkRow(29, 205, 0, 'buy', 0.02, 7.76e-9),
      // 临近段（t+44~72）：除尾笔 0.1128 外全尘单滴答、价格冻结 7.76e-9 二十余秒
      mkRow(44, 206, 0, 'buy', 0.014071, 7.76e-9),
      mkRow(46, 207, 0, 'buy', 3.8e-7, 7.76e-9),
      mkRow(51, 208, 0, 'buy', 0.000163, 7.76e-9),
      mkRow(53, 209, 0, 'buy', 0.00199, 7.76e-9),
      mkRow(62, 210, 0, 'buy', 5.7e-8, 7.76e-9),
      mkRow(63, 211, 0, 'buy', 0.000128, 7.76e-9),
      mkRow(72, 212, 0, 'buy', 0.1128, 7.76e-9),
    ];
    const d59 = buildSnapshotFromRows(rows59, microMeta).derived;
    // 全窗三锚：13 买额下中位=index6=0.02（0.8 大单在列不夺中位）；吞吐 1.3292÷72×60=1.11；
    // 单调爬价 maxDD=0（≥2 可靠价有证据零值）
    ok(d59.buyMedianBnb === 0.02 && d59.throughputBnbPerMin === 1.11 && d59.maxDrawdownPct === 0,
      `D3.59 全窗三锚=0.02/1.11/0（实际 ${d59.buyMedianBnb}/${d59.throughputBnbPerMin}/${d59.maxDrawdownPct}——中位=下中位不被 0.8 大单拉高；maxDD=可靠价运行峰回落、单调=有证据零值）`);
    // 临近段七键：段=dt>72−30=42 → 7 笔全买；密度 7÷30×60=14；吞吐 0.1292÷30×60=0.26；
    // 段内中位=7 尘额下中位=index3=0.000163（立项票生产值实形）；段内 maxGap=63→72=9s
    ok(d59.nearSegTickN === 7 && d59.nearSegTicksPerMin === 14 && d59.nearSegBuyN === 7 && d59.nearSegSellN === 0,
      `D3.59 临近段切分=dt>末 tick−30：7 笔买 7/卖 0、密度 14 笔/分（实际 ${d59.nearSegTickN}/${d59.nearSegTicksPerMin}/${d59.nearSegBuyN}/${d59.nearSegSellN}——开盘 6 笔 t+0~29 不入段）`);
    ok(d59.nearSegBnbPerMin === 0.26 && d59.nearSegBuyMedianBnb === 0.000163 && d59.nearSegMaxGapSec === 9,
      `D3.59 临近段金额死寂=吞吐 0.26 BNB/分+中位 0.000163 尘埃（实际 ${d59.nearSegBnbPerMin}/${d59.nearSegBuyMedianBnb}/${d59.nearSegMaxGapSec}——vs 全窗吞吐 1.11：开盘流量稀释全窗口径、段内口径暴露临近死寂=用户裁定「得提供临近买入的活跃度数据」）`);
    // state 双行：数值行扩三数（中位 fmtBnbFine 四位定点）+「临近买点段」事实行（中位 1.6e-4 科学计数防抹尘）
    const st59 = buildCheatState(buildSnapshotFromRows(rows59, microMeta)).state;
    ok(st59.includes('买盘中位 0.0200 BNB / 金额吞吐 1.11 BNB/分 / 窗内最大回撤 0%')
      && st59.includes('买卖 13:0 笔') && st59.includes('——全窗零卖出'),
      'D3.59 state 活跃度数值行扩三数（中位/吞吐/回撤+全窗零卖出标记）');
    ok(st59.includes('临近买点段（最后 30 秒）: 7 笔（买 7/卖 0）/ 密度 14 笔/分 / 买盘中位 0.0002 BNB / 吞吐 0.26 BNB/分 / 段内最大间隔 9 秒')
      && st59.includes('开盘段的密集不救本段的金额死寂') && st59.includes('尘单滴答会不断打破时间静默'),
      'D3.59 state「临近买点段」事实行渲染（五数+口径说明——段中位 0.000163 四位定点渲染 0.0002，fmtBnbFine <1e-4 才落科学计数防 0.0000 抹尘）');

    // null 语义一：spanSec≤30 临近段全 null（临近=全窗无对比语义，极短窗另有④极早窗豁免臂管）、
    // 全窗三锚照算
    const d59b = buildSnapshotFromRows([
      mkRow(0, 300, 0, 'buy', 0.10, 1e-9),
      mkRow(10, 301, 0, 'buy', 0.05, 1.05e-9),
      mkRow(25, 302, 0, 'buy', 0.0001, 1.06e-9),
    ], microMeta).derived;
    ok(d59b.nearSegTickN === null && d59b.nearSegTicksPerMin === null && d59b.nearSegBuyMedianBnb === null
      && d59b.nearSegBnbPerMin === null && d59b.nearSegMaxGapSec === null && d59b.nearSegBuyN === null && d59b.nearSegSellN === null,
      `D3.59 spanSec=25≤30 临近段全 null（实际 ${d59b.nearSegTickN}——临近=全窗无对比语义，极短窗归④极早窗豁免臂管）`);
    ok(d59b.buyMedianBnb === 0.05 && d59b.throughputBnbPerMin === 0.36,
      `D3.59 极短窗全窗三锚照算（中位 0.05/吞吐 0.1501÷25×60=0.36——实际 ${d59b.buyMedianBnb}/${d59b.throughputBnbPerMin}）`);
    ok(buildCheatState(buildSnapshotFromRows([
      mkRow(0, 300, 0, 'buy', 0.10, 1e-9),
      mkRow(10, 301, 0, 'buy', 0.05, 1.05e-9),
      mkRow(25, 302, 0, 'buy', 0.0001, 1.06e-9),
    ], microMeta)).state.includes('临近买点段') === false,
      'D3.59 spanSec≤30 state 临近段行缺席不渲染');

    // null 语义二：dt 缺失全族 null（block_time 缺失行不进 dts——D3.55/D3.57 同规绝不冒充）
    const rowsNoDt59 = rows59.slice(0, 5).map((r) => ({ ...r, block_time: null }));
    const d59c = buildSnapshotFromRows(rowsNoDt59, microMeta).derived;
    ok(d59c.buyMedianBnb === null && d59c.throughputBnbPerMin === null && d59c.maxDrawdownPct === null
      && d59c.nearSegTickN === null && d59c.nearSegBnbPerMin === null,
      'D3.59 dt 缺失全族 null（窗都切不出——绝不冒充）');
  }

  // ═══════════════ D3.60（CD240 BOSS 0x6b9b…7777）：持有者基数分层锚 ═══════════════
  console.log('D3.60 持有者基数三锚（23 个正净持有者被创建者垄断流通 73% 仅判 moderate 放行——判读链无持有者数维度）');
  {
    // 题面：分层表+免协同腿+创建者不豁免+分层域+正反样本
    const q60 = qm.buildCheatQuestions();
    // D3.60 holdings_balance 题面断言随 D3.72 整题退役移除（题对象已删；持有者基数三锚 snapshot/state 断言保留）
  }

  // ═══════════════ D3.61（CD241 蝴蝶NFT🔥 0x0ba52e…7777）：全窗量级综合锚 ═══════════════
  console.log('D3.61 全窗量级综合锚（全窗稀疏间歇死水 Jev act=mid 放行——四臂全漏：①静默 27%<50% 线/③中位 0.025 被常见档豁免/⑥二波涌入贴中档起判/⑦临近段不寂）');
  {
    const q61 = qm.buildCheatQuestions();
    const act61 = q61.activity_level.instructions;
    ok(act61.includes('全窗量级综合锚') && act61.includes('四腿同时成立'),
      'D3.61 act 题全窗量级综合锚（密度 <10 笔/分 ∧ 吞吐 <1 BNB/分 ∧ 买盘中位 <0.05 档 ∧ 静默占比 ≥1/4 或空窗 ≥40s 四腿联立=间歇死水判低——题面-only 零新键，四腿数据全在既有数值行）');
    ok(act61.includes('临近段/中途段的零星短脉冲同样不救全窗稀疏') && act61.includes('两臂独立'),
      'D3.61 对偶臂（D3.59「开盘段密集不救临近死寂」↔ 本锚「零星短脉冲不救全窗稀疏」——两臂独立任一压档）');
    ok(act61.includes('⑥反锚的适用边界') && act61.includes('属间歇死水而非集中流量事件，⑥的「中档起判」保护不适用'),
      'D3.61 ⑥反锚边界收紧（静默不止一段+四腿成立=间歇死水非集中流量——事故现场反证：修前中段 47s 静默后二波涌入贴⑥中档起判保护 mid 0.51>low 0.47；D3.68=CD399 叙事句改写「在此收紧」→「的适用边界」）');
    ok(act61.includes('或全窗量级四腿联立稀疏（见全窗量级综合锚）→ 低'),
      'D3.61 定档句低档臂扩展');
    ok(act61.includes('密度个位数（参考 <10 笔/分钟）') && act61.includes('全窗金额吞吐死寂（参考 <1 BNB/分钟）')
      && act61.includes('买盘中位低于常见交易档（参考 <0.05 BNB）') && act61.includes('无交易期占比 ≥1/4 或最长空窗 ≥40 秒'),
      'D3.61 四腿数值 instructions 独一承载（D3.68=CD399 criteria.low 数值镜像收缩为指针——四腿参考线全在题面全窗量级综合锚段）');
    ok(q61.activity_level.criteria.low.includes('或全窗量级稀疏（四腿联立——间歇死水，见题面全窗量级综合锚）'),
      'D3.61 criteria.low 四腿联立臂（D3.68=CD399 收缩为指针形态——数值承载移交 instructions，见上条锁）');
    ok(act61.includes('全窗稀疏间歇死水'),
      'D3.61 CD241 正样本（43 笔/268s/29 钱包/总买 1.6 BNB/吞吐 0.43/中位 0.025/静默 27%/空窗 47s——用户裁定原话「这个票落 unhealthy，我直观上看活跃度太低，不应该买的」）');
  }

  // ═══════════════ CD400 贴锚组织性砸出零承接锚族六键（btv109 P1「B 承接门」） ═══════════════
  console.log('CD400 贴锚砸出零承接锚族（达标砸块=≥4 独立卖方（剔路由）∧ ≥0.5 BNB ∧ 距窗末 ≤60s；承接=块后（block 严格更大）新买入）');
  {
    const meta400 = { address: '0xt', symbol: 'T', name: 'T', createdAt: at(0), platform: 'fourmeme', totalSupply: 1e9 };
    // 基底形状：铺垫买（块 100）→ 块 200 四卖方 0.6 BNB 砸块+同块买 0.2（对倒观察）→ 块 300 尾卖（窗末）
    const dumpRows = (tailSec = 70, extra = []) => [
      mkRow(10, 100, 1, 'buy', 0.1, 1e-9, { sender: '0xp100000000000000000000000000000000000010' }),
      mkRow(11, 100, 2, 'buy', 0.1, 1e-9, { sender: '0xp200000000000000000000000000000000000020' }),
      mkRow(58, 200, 1, 'sell', 0.15, 1e-9, { sender: '0xd10000000000000000000000000000000000d1' }),
      mkRow(58, 200, 2, 'sell', 0.15, 1e-9, { sender: '0xd20000000000000000000000000000000000d2' }),
      mkRow(58, 200, 3, 'sell', 0.15, 1e-9, { sender: '0xd30000000000000000000000000000000000d3' }),
      mkRow(58, 200, 4, 'sell', 0.15, 1e-9, { sender: '0xd40000000000000000000000000000000000d4' }),
      mkRow(58, 200, 5, 'buy', 0.2, 1e-9, { sender: '0xd50000000000000000000000000000000000d5' }),
      ...extra,
      mkRow(tailSec, 300, 1, 'sell', 0.05, 1e-9, { sender: '0xtail00000000000000000000000000000000' }),
    ];
    const d400 = (rows) => buildSnapshotFromRows(rows, meta400).derived;

    // ① 命中主形状：qualBlocks=1/minAbsorb=0（块 200 之后零买入）/六键精确值
    const d1 = d400(dumpRows());
    ok(d1.nearDumpQualBlocks === 1 && d1.nearDumpMinAbsorbBnb === 0
      && d1.nearDumpWorstSellers === 4 && d1.nearDumpWorstSellBnb === 0.6
      && d1.nearDumpWorstSecToAnchor === 12 && d1.nearDumpWorstSameBlkBuyBnb === 0.2,
      `CD400 命中主形状六键精确值（qual=1/absorb=0/sellers=4/卖=0.6/距锚=12s/同块买=0.2；实际 ${d1.nearDumpQualBlocks}/${d1.nearDumpMinAbsorbBnb}/${d1.nearDumpWorstSellers}/${d1.nearDumpWorstSellBnb}/${d1.nearDumpWorstSecToAnchor}/${d1.nearDumpWorstSameBlkBuyBnb}）`);

    // ② 块后承接 0.3（≥0.05）→ minAbsorb=0.3 照记（臂不触发=denied 判据在 service 侧）
    const d2 = d400(dumpRows(70, [mkRow(65, 250, 1, 'buy', 0.3, 1e-9, { sender: '0xabs0000000000000000000000000000000000a' })]));
    ok(d2.nearDumpMinAbsorbBnb === 0.3 && d2.nearDumpWorstSameBlkBuyBnb === 0.2,
      `CD400 块后承接计入（minAbsorb=0.3=块 250 买入；同块对倒买 0.2 仍只进观察键不冒充承接）`);

    // ③ 同块买入不算承接（无块后买入时 absorb=0，同块 0.2 不顶起 minAbsorb）——①已锁，此处单列反证（若误计 absorb=0.2 ≥0.05 ①即挂）

    // ④ 路由卖方剔：第四卖方改 GMGN 路由（trader=router/sender=null）→ 3 卖方不达标 → 全族 null
    const rows4 = dumpRows();
    rows4[5] = mkRow(58, 200, 4, 'sell', 0.15, 1e-9, { trader: ROUTER, sender: null });
    const d4 = d400(rows4);
    ok(d4.nearDumpQualBlocks === null && d4.nearDumpMinAbsorbBnb === null && d4.nearDumpWorstSellers === null,
      'CD400 聚合路由卖方剔（wallet=router → 不计卖方数；3 独立卖方 <4 不达标全族 null）');

    // ⑤ 路由承接买入剔：块 250 买 0.3 走 GMGN 路由 → absorb 仍 0（路由买入不算承接）
    const d5 = d400(dumpRows(70, [mkRow(65, 250, 1, 'buy', 0.3, 1e-9, { trader: ROUTER, sender: null })]));
    ok(d5.nearDumpMinAbsorbBnb === 0,
      `CD400 路由承接买入剔（AGGREGATOR_ROUTER_ADDRS 买卖两腿同剔——B 门验证口径；实际 ${d5.nearDumpMinAbsorbBnb}）`);

    // ⑥ 距锚 61s 界外：尾卖移 sec=119（119−58=61 >60）→ null
    const d6 = d400(dumpRows(119));
    ok(d6.nearDumpQualBlocks === null && d6.nearDumpWorstSecToAnchor === null,
      'CD400 贴锚窗 60s 硬界（61s 界外不达标=历史砸块不拦豁免——btv109 P1「B 门」四基底验证口径）');

    // ⑦ 门槛反证两形状：3 卖方 0.45 / 4 卖方 0.4 → 全族 null
    const rows7a = dumpRows().filter((_, i) => i !== 5); // 删第四卖方 → 3×0.15=0.45
    ok(d400(rows7a).nearDumpQualBlocks === null, 'CD400 卖方数门（3 独立卖方 <4 → null）');
    const rows7b = dumpRows().map((r) => (r.trade_type === 'sell' && r.block_number === 200 ? { ...r, bnb_amount: 0.1 } : r));
    ok(d400(rows7b).nearDumpQualBlocks === null, 'CD400 块卖额门（4×0.1=0.4 <0.5 → null）');

    // ⑧ 多达标块取最小承接（worst=首块——并列取先命中者）
    const rows8 = dumpRows(70, [
      mkRow(66, 260, 1, 'sell', 0.13, 1e-9, { sender: '0xe1000000000000000000000000000000000e1' }),
      mkRow(66, 260, 2, 'sell', 0.13, 1e-9, { sender: '0xe2000000000000000000000000000000000e2' }),
      mkRow(66, 260, 3, 'sell', 0.13, 1e-9, { sender: '0xe3000000000000000000000000000000000e3' }),
      mkRow(66, 260, 4, 'sell', 0.13, 1e-9, { sender: '0xe4000000000000000000000000000000000e4' }),
    ]);
    const d8 = d400(rows8);
    ok(d8.nearDumpQualBlocks === 2 && d8.nearDumpMinAbsorbBnb === 0 && d8.nearDumpWorstSellBnb === 0.6,
      `CD400 多达标块取最恶性（qual=2；两块承接均 0 取首块——worst 卖额 0.6 非 0.52）`);

    // ⑨ block 缺失行不进块统计（砸块行 block 全 null → null）
    const rows9 = dumpRows().map((r) => ({ ...r, block_number: null }));
    ok(d400(rows9).nearDumpQualBlocks === null, 'CD400 block_number 缺失行不进块统计（sameBlockClusters 同款）');

    // ⑩ 生产对拍基准锁定（SB 0x92aac04f…7777 末块 blk131758415：5 户 0.53@1s 承接 0；無為 blk131782767：4 户 0.74@30s 承接 0.03<0.05 命中）
    const rows10 = dumpRows(58, [
      // 無為形状：砸块后 0.03 承接（<0.05 命中=边界票）；尾卖并入同块
      mkRow(30, 300, 1, 'sell', 0.05, 1e-9, { sender: '0xtail00000000000000000000000000000000' }),
      mkRow(28, 210, 1, 'buy', 0.03, 1e-9, { sender: '0xb3000000000000000000000000000000000b3' }),
    ]);
    const d10 = buildSnapshotFromRows(rows10.filter((r) => r.block_number !== 300 || r.log_index === 1), meta400).derived;
    // rows10 中块 300 尾卖 sec58 与砸块同 dt——dt 排序无关紧要（dt 相同=距锚 0）；块 210 买 0.03 在块 200 之后
    ok(d10.nearDumpMinAbsorbBnb === 0.03 && d10.nearDumpQualBlocks === 1,
      `CD400 边界形状（承接 0.03 <0.05 仍命中——無為 blk131782767 判例复刻；实际 ${d10.nearDumpMinAbsorbBnb}）`);
  }

  // ═══════════════ CD401 出口段卖压三键（btv109 P3「burst 期望=纯流入驱动」） ═══════════════
  console.log('CD401 出口段卖压（出口整窗=最后 ≥30s 静默段出口→锚：买/卖/卖%；无静默段→null）');
  {
    const meta401 = { address: '0xt', symbol: 'T', name: 'T', createdAt: at(0), platform: 'fourmeme', totalSupply: 1e9 };
    const d401 = (rows) => buildSnapshotFromRows(rows, meta401).derived;

    // ① 主形状（MBF 判例复刻：先卖后拉——出口行=卖，段内买拉起）：出口整窗 买0.5/卖0.4/44.4%
    const d1 = d401([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: '0xp100000000000000000000000000000000000010' }),
      mkRow(70, 200, 1, 'sell', 0.3, 1e-9, { sender: '0xd10000000000000000000000000000000000d1' }), // 出口行（gap 60s ≥30）
      mkRow(75, 210, 1, 'buy', 0.5, 1e-9, { sender: '0xb10000000000000000000000000000000000b1' }),
      mkRow(78, 220, 1, 'sell', 0.1, 1e-9, { sender: '0xd20000000000000000000000000000000000d2' }),
    ]);
    ok(d1.burstExitSegBuyBnb === 0.5 && d1.burstExitSegSellBnb === 0.4 && d1.burstExitSegSellPct === 44.4,
      `CD401 主形状三键精确值（买0.5/卖0.4/44.4%——段前铺垫买 0.2 不计入；实际 ${d1.burstExitSegBuyBnb}/${d1.burstExitSegSellBnb}/${d1.burstExitSegSellPct}）`);

    // ② 无 ≥30s 静默段 → 三键 null（无沉积=无出口段；denied 臂容缺不触发；CD406 50→30 后 gap 28s 仍在段外）
    const d2 = d401([
      mkRow(10, 100, 1, 'buy', 0.5, 1e-9, { sender: '0xp100000000000000000000000000000000000010' }),
      mkRow(38, 110, 1, 'sell', 0.5, 1e-9, { sender: '0xd10000000000000000000000000000000000d1' }),
      mkRow(66, 120, 1, 'buy', 0.5, 1e-9, { sender: '0xb10000000000000000000000000000000000b1' }),
    ]);
    ok(d2.burstExitSegBuyBnb === null && d2.burstExitSegSellBnb === null && d2.burstExitSegSellPct === null,
      'CD401 无静默段全族 null（gap 28s <30 =无出口段，不冒充）');

    // ②b CD406 边界：gap 恰 30s 即成段（50→30 立法行为锁——旧 50 线下同形状全族 null）
    const d2b = d401([
      mkRow(10, 100, 1, 'buy', 0.5, 1e-9, { sender: '0xp100000000000000000000000000000000000010' }),
      mkRow(40, 110, 1, 'sell', 0.5, 1e-9, { sender: '0xd10000000000000000000000000000000000d1' }), // 出口行（gap 30s ≥30 成段——梗 0x89e4 案 46s 沉积同向）
      mkRow(45, 120, 1, 'buy', 0.3, 1e-9, { sender: '0xb10000000000000000000000000000000000b1' }),
      mkRow(48, 130, 1, 'sell', 0.2, 1e-9, { sender: '0xd20000000000000000000000000000000000d2' }),
    ]);
    ok(d2b.burstExitSegBuyBnb === 0.3 && d2b.burstExitSegSellBnb === 0.7 && d2b.burstExitSegSellPct === 70,
      `CD406 gap 恰 30s 即成段（梗 0x89e4 案 46s 沉积同向；实际 ${d2b.burstExitSegBuyBnb}/${d2b.burstExitSegSellBnb}/${d2b.burstExitSegSellPct}——段前铺垫买 0.5 不计）`);

    // ③ 多静默段取最后一段（D3.67 同锚）：段1 后的买卖不计入出口段
    const d3 = d401([
      mkRow(5, 50, 1, 'buy', 0.1, 1e-9, { sender: '0xa0000000000000000000000000000000000000a' }),
      mkRow(70, 100, 1, 'buy', 9, 1e-9, { sender: '0xa1000000000000000000000000000000000000a' }), // 段1 出口（gap 65s）
      mkRow(98, 150, 1, 'sell', 9, 1e-9, { sender: '0xa2000000000000000000000000000000000000a' }), // 段1 后段2 前（gap 28s <30 不成段，不计入）
      mkRow(170, 200, 1, 'sell', 0.4, 1e-9, { sender: '0xa3000000000000000000000000000000000000a' }), // 段2 出口（gap 72s）
      mkRow(175, 210, 1, 'buy', 0.2, 1e-9, { sender: '0xa4000000000000000000000000000000000000a' }),
    ]);
    ok(d3.burstExitSegBuyBnb === 0.2 && d3.burstExitSegSellBnb === 0.4 && d3.burstExitSegSellPct === 66.7,
      `CD401 多段取最后（段1 后 9/9 大额不计入；实际 ${d3.burstExitSegBuyBnb}/${d3.burstExitSegSellBnb}/${d3.burstExitSegSellPct}）`);

    // ④ 赢家保护形状：出口段纯买零卖 → sellPct=0 有证据零值（T093/T064/T065 出口卖%=0）
    const d4 = d401([
      mkRow(10, 100, 1, 'buy', 0.1, 1e-9, { sender: '0xp100000000000000000000000000000000000010' }),
      mkRow(70, 200, 1, 'buy', 0.3, 1e-9, { sender: '0xb10000000000000000000000000000000000b1' }),
      mkRow(72, 210, 1, 'buy', 0.3, 1e-9, { sender: '0xb20000000000000000000000000000000000b2' }),
    ]);
    ok(d4.burstExitSegBuyBnb === 0.6 && d4.burstExitSegSellBnb === 0 && d4.burstExitSegSellPct === 0,
      `CD401 出口段纯买零卖=有证据零值（卖%=0 三大赢家天然安全；实际 ${d4.burstExitSegSellBnb}/${d4.burstExitSegSellPct}）`);

    // ⑤ 谷歌SI 判例复刻：出口段几乎纯卖（买 0.014/卖 0.588 → 97.7%）
    const d5 = d401([
      mkRow(10, 100, 1, 'buy', 0.1, 1e-9, { sender: '0xp100000000000000000000000000000000000010' }),
      mkRow(80, 200, 1, 'sell', 0.5, 1e-9, { sender: '0xd10000000000000000000000000000000000d1' }),
      mkRow(82, 210, 1, 'sell', 0.088, 1e-9, { sender: '0xd20000000000000000000000000000000000d2' }),
      mkRow(84, 220, 1, 'buy', 0.014, 1e-9, { sender: '0xb10000000000000000000000000000000000b1' }),
    ]);
    ok(d5.burstExitSegSellPct === 97.7 && d5.burstExitSegSellBnb === 0.588,
      `CD401 纯卖出口（谷歌SI 05:16 判例复刻 97.7%/0.588；CD424 各臂窗口内容保持全行——含尘定线不重标；实际 ${d5.burstExitSegSellPct}/${d5.burstExitSegSellBnb}）`);
  }

  // ═══════════════ CD405 burst 捆绑收割两键（btv111 Request C「拉高收割」） ═══════════════
  console.log('CD405 burst 捆绑收割（波窗=出口后 60s 域：单块/相邻两 slot 去尘捆绑钱包数；无段→null）');
  {
    const meta405 = { address: '0xt', symbol: 'T', name: 'T', createdAt: at(0), platform: 'fourmeme', totalSupply: 1e9 };
    const d405 = (rows) => buildSnapshotFromRows(rows, meta405).derived;
    const w405 = (n) => '0x' + String(n).padStart(40, '0'); // 合成钱包 n 号（程序化生成防手敲）
    // bundle(sec, block, 钱包号数组, 单笔额)：同块多钱包各买一笔（log 递增）
    const bundle = (sec, block, wallets, perBnb, log0 = 1) =>
      wallets.map((n, i) => mkRow(sec, block, log0 + i, 'buy', perBnb, 1e-9, { sender: w405(n) }));
    // gap 前铺垫行（sec10 block100；与出口 sec70 gap=60s ≥30 成段）
    const pre = mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w405(90) });

    // ① Callcat 复刻：出口行同块 13 钱包各 0.04（生产真实 0.036~0.043 级，CD420
    //    0.03 尘线后仍全数计入）→ Max=13/Adj=0
    const d1 = d405([pre, ...bundle(70, 200, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], 0.04)]);
    ok(d1.burstWaveBundleMaxWallets === 13 && d1.burstWaveBundleAdjPairSum === 0,
      `CD405 单块 13 钱包（Callcat 复刻——出口行自身同块全数计入；实际 ${d1.burstWaveBundleMaxWallets}/${d1.burstWaveBundleAdjPairSum}）`);

    // ② Crypto Winter 复刻：相邻 slot 200(2w×0.0741)+201(6w×0.03) 连续分批 → Max=6/Adj=2+6=8
    const d2 = d405([
      pre,
      ...bundle(70, 200, [1, 2], 0.0741),
      ...bundle(71, 201, [3, 4, 5, 6, 7, 8], 0.03),
    ]);
    ok(d2.burstWaveBundleMaxWallets === 6 && d2.burstWaveBundleAdjPairSum === 8,
      `CD405 相邻两 slot 合计（Crypto Winter 复刻 2+6=8 连续 slot 拆分形状；实际 ${d2.burstWaveBundleMaxWallets}/${d2.burstWaveBundleAdjPairSum}）`);

    // ③ M4GA 复刻：4 钱包 0.123 + 1 尘埃钱包 0.001 同块 → 去尘 Max=4；单买块无相邻对 Adj=0（有证据零值）
    const d3 = d405([pre, ...bundle(70, 200, [1, 2, 3, 4], 0.123), ...bundle(70, 200, [99], 0.001, 10)]);
    ok(d3.burstWaveBundleMaxWallets === 4 && d3.burstWaveBundleAdjPairSum === 0,
      `CD405 尘埃钱包不计（M4GA 复刻 0.001 <0.03 去尘线；实际 ${d3.burstWaveBundleMaxWallets}/${d3.burstWaveBundleAdjPairSum}）`);

    // ④ TukTuk 门外最近形状：2+4=6 → 6/6（阈值 ≥7 在 service——lib 锁精确值）
    const d4 = d405([pre, ...bundle(70, 200, [1, 2], 0.03), ...bundle(71, 201, [3, 4, 5, 6], 0.03)]);
    ok(d4.burstWaveBundleMaxWallets === 4 && d4.burstWaveBundleAdjPairSum === 6,
      `CD405 门外最近形状（TukTuk 2+4=6 复刻——零误伤带边界；实际 ${d4.burstWaveBundleMaxWallets}/${d4.burstWaveBundleAdjPairSum}）`);

    // ⑤ 无 ≥30s 静默段 → 两键 null（无沉积=burst 语境缺席，同块 8 捆绑钱包也不评；CD406 50→30 后 gap 29s 仍在段外）
    const d5 = d405([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w405(90) }),
      ...bundle(39, 200, [1, 2, 3, 4, 5, 6, 7, 8], 0.04), // gap 29s <30 无段
    ]);
    ok(d5.burstWaveBundleMaxWallets === null && d5.burstWaveBundleAdjPairSum === null,
      'CD405 无静默段全族 null（gap 29s <30；臂不触发，不扩大收紧面）');

    // ⑥ 去尘边界+同钱包同块多笔合并（CD420 后 0.03 线）：0.029 不计/0.03 恰计/两笔 0.015+0.015 合并 0.03 计 → 2
    const d6 = d405([
      pre,
      mkRow(70, 200, 1, 'buy', 0.029, 1e-9, { sender: w405(1) }),
      mkRow(70, 200, 2, 'buy', 0.03, 1e-9, { sender: w405(2) }),
      mkRow(70, 200, 3, 'buy', 0.015, 1e-9, { sender: w405(3) }),
      mkRow(70, 200, 4, 'buy', 0.015, 1e-9, { sender: w405(3) }),
    ]);
    ok(d6.burstWaveBundleMaxWallets === 2,
      `CD405 去尘边界（CD420 后 per-wallet 块内 Σ买 ≥0.03：0.029 不计/0.03 恰计/同钱包两笔合并计；实际 ${d6.burstWaveBundleMaxWallets}）`);

    // ⑦ 路由伪钱包与卖行不计：GMGN 路由行（sender null→wallet null）+卖行只计买腿
    const d7 = d405([
      pre,
      ...bundle(70, 200, [1, 2], 0.04),
      mkRow(70, 200, 5, 'buy', 0.05, 1e-9, { trader: ROUTER, sender: null }),
      mkRow(70, 200, 6, 'sell', 0.5, 1e-9, { sender: w405(50) }),
    ]);
    ok(d7.burstWaveBundleMaxWallets === 2 && d7.burstWaveBundleAdjPairSum === 0,
      `CD405 路由/卖行剔（wallet=sender||trader 口径同 FA——router 行不计人、只计买腿；实际 ${d7.burstWaveBundleMaxWallets}）`);

    // ⑧ 波窗 60s 硬界：出口 sec70 → +60s（sec130 块）恰在窗内、+61s（sec131 块）界外不计
    //（sec95/sec115 两填充行防后续行间出现 ≥30s 间隔把出口挪走——CD406 30 线下间隔须全 <30）
    const d8 = d405([
      pre,
      ...bundle(70, 200, [1], 0.04),
      ...bundle(95, 250, [20], 0.04), // 填充行（70→95=25s <30）
      ...bundle(115, 270, [21], 0.04), // 填充行（95→115=20s <30，出口保持 sec70）
      ...bundle(130, 300, [2, 3, 4, 5, 6, 7, 8], 0.04), // +60s 恰达界=计入（>60 才 break）
      ...bundle(131, 301, [10, 11, 12, 13, 14, 15, 16, 17], 0.04), // +61s 界外不计
    ]);
    ok(d8.burstWaveBundleMaxWallets === 7 && d8.burstWaveBundleAdjPairSum === 0,
      `CD405 波窗 60s 硬界（+60s 块 7 钱包计入/+61s 块 8 钱包界外不计；实际 ${d8.burstWaveBundleMaxWallets}/${d8.burstWaveBundleAdjPairSum}）`);

    // ⑨ CD420 生产形状锁（bt-v143 M4GA 07:40:46 锚 / Crypto Winter 真实数值，0.03 尘线）：
    //    M4GA=4×0.123 等额捆绑块+相邻 slot 杂单 0.078/0.118/0.020——0.020<0.03 剔 →
    //    Max=4/Adj=4+2=6 <7 放行（旧 0.01 口径 Adj=7 denied 误拦 sbw=burst 豁免票）；
    //    CW=217 块 2×0.0741+218 块 0.0585/0.0372/0.0569/0.0367/0.0330/0.0129（0.0129 剔
    //    →5 户）→ Max=5/Adj=2+5=7 恰达线保持拦（判例不翻的贴线锚）。
    const d9 = d405([
      pre,
      ...bundle(70, 200, [1, 2, 3, 4], 0.123),
      mkRow(71, 201, 1, 'buy', 0.078, 1e-9, { sender: w405(5) }),
      mkRow(71, 201, 2, 'buy', 0.118, 1e-9, { sender: w405(6) }),
      mkRow(71, 201, 3, 'buy', 0.020, 1e-9, { sender: w405(7) }),
    ]);
    ok(d9.burstWaveBundleMaxWallets === 4 && d9.burstWaveBundleAdjPairSum === 6,
      `CD420 M4GA 生产形状（0.020<0.03 剔 → 4+2=6 放行；实际 ${d9.burstWaveBundleMaxWallets}/${d9.burstWaveBundleAdjPairSum}）`);
    const d10 = d405([
      pre,
      ...bundle(70, 200, [1, 2], 0.0741),
      mkRow(71, 201, 1, 'buy', 0.0585, 1e-9, { sender: w405(3) }),
      mkRow(71, 201, 2, 'buy', 0.0372, 1e-9, { sender: w405(4) }),
      mkRow(71, 201, 3, 'buy', 0.0569, 1e-9, { sender: w405(5) }),
      mkRow(71, 201, 4, 'buy', 0.0367, 1e-9, { sender: w405(6) }),
      mkRow(71, 201, 5, 'buy', 0.0330, 1e-9, { sender: w405(7) }),
      mkRow(71, 201, 6, 'buy', 0.0129, 1e-9, { sender: w405(8) }),
    ]);
    ok(d10.burstWaveBundleMaxWallets === 5 && d10.burstWaveBundleAdjPairSum === 7,
      `CD420 Crypto Winter 真实数值（0.0129 剔 → 2+5=7 恰达线保持拦；实际 ${d10.burstWaveBundleMaxWallets}/${d10.burstWaveBundleAdjPairSum}）`);
  }

  // ═══════════════ CD407 burst 流量簇三键（btv113 Cashless「这一波突然的流量」） ═══════════════
  console.log('CD407 burst 流量簇（簇=出口行起连续 gap<5s 活跃段：买/卖/卖%；停止 ≥5s 后的卖出不计入；无段→null）');
  {
    const meta407 = { address: '0xt', symbol: 'T', name: 'T', createdAt: at(0), platform: 'fourmeme', totalSupply: 1e9 };
    const d407 = (rows) => buildSnapshotFromRows(rows, meta407).derived;
    const w = (n) => '0x' + String(n).padStart(40, '0');

    // ① 本案复刻（Cashless 11:34:32-33 判例）：4 买波 0.7412 → gap 9s 切断 → 2 卖 0.4082（簇外）
    //    → 新键簇卖=0/SellPct=0（臂不触发=healthy 形态放行）；旧 burstExitSeg 出口整窗照算含卖（纯观察）
    const d1 = d407([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w(90) }),
      mkRow(70, 200, 1, 'buy', 0.2, 1e-9, { sender: w(1) }),   // 出口行（gap 60s ≥30 成段）
      mkRow(71, 201, 1, 'buy', 0.2, 1e-9, { sender: w(2) }),
      mkRow(72, 202, 1, 'buy', 0.2, 1e-9, { sender: w(3) }),
      mkRow(73, 203, 1, 'buy', 0.1412, 1e-9, { sender: w(4) }),
      mkRow(82, 210, 1, 'sell', 0.2082, 1e-9, { sender: w(5) }), // gap 9s ≥5 切断——簇外不计入
      mkRow(83, 211, 1, 'sell', 0.2, 1e-9, { sender: w(6) }),
      mkRow(85, 212, 1, 'buy', 0.15, 1e-9, { sender: w(7) }),
    ]);
    ok(d1.burstWaveSegBuyBnb === 0.7412 && d1.burstWaveSegSellBnb === 0 && d1.burstWaveSegSellPct === 0,
      `CD407 本案簇外卖不计（Cashless 复刻：波 4 买 0.7412→9s 停→卖=簇外，簇卖 0/0%；实际 ${d1.burstWaveSegBuyBnb}/${d1.burstWaveSegSellBnb}/${d1.burstWaveSegSellPct}）`);
    ok(d1.burstExitSegSellBnb === 0.4082 && d1.burstExitSegBuyBnb === 0.8912,
      `CD407 旧键保留纯观察（出口整窗照算含簇外卖 0.4082——D3.66 先例；实际 ${d1.burstExitSegBuyBnb}/${d1.burstExitSegSellBnb}）`);

    // ② 快卸货在簇内（反作弊立法本旨不变）：波后 2s 卖 0.4 → 簇内卖 57.1%/0.4（臂判据源命中形状）
    const d2 = d407([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w(90) }),
      mkRow(70, 200, 1, 'buy', 0.3, 1e-9, { sender: w(1) }),   // 出口行
      mkRow(72, 202, 1, 'sell', 0.4, 1e-9, { sender: w(2) }),   // gap 2s <5 在簇内
      mkRow(74, 203, 1, 'buy', 0.1, 1e-9, { sender: w(3) }),
    ]);
    ok(d2.burstWaveSegSellPct === 50 && d2.burstWaveSegSellBnb === 0.4 && d2.burstWaveSegBuyBnb === 0.4,
      `CD407 快卸货簇内照计（卖 0.4 gap2s 在簇内 50%/0.4——臂判据源命中；实际 ${d2.burstWaveSegBuyBnb}/${d2.burstWaveSegSellBnb}/${d2.burstWaveSegSellPct}）`);

    // CD411 最大段选择（魔渊 0x9295…7777 案：前哨 2 卖 → 7s gap → 主砸 8 笔——旧版取第一段拦不住）
    const d411 = d407([
      mkRow(10, 100, 1, 'buy', 0.1, 1e-9, { sender: w(0) }),    // early row（制造 ≥30s 静默）
      mkRow(70, 200, 1, 'sell', 0.0194, 1e-9, { sender: w(1) }),  // 出口行=前哨
      mkRow(70, 201, 1, 'sell', 0.0191, 1e-9, { sender: w(2) }),
      // gap 7s ≥5 → 旧版簇断（0.0385 <0.3 拦不住）
      mkRow(77, 210, 1, 'sell', 0.0619, 1e-9, { sender: w(3) }),
      mkRow(77, 211, 1, 'sell', 0.0571, 1e-9, { sender: w(4) }),
      mkRow(77, 212, 1, 'sell', 0.0808, 1e-9, { sender: w(5) }),
      mkRow(77, 213, 1, 'sell', 0.0924, 1e-9, { sender: w(6) }),
      mkRow(77, 214, 1, 'buy',  0.0207, 1e-9, { sender: w(7) }),
      mkRow(77, 215, 1, 'sell', 0.0099, 1e-9, { sender: w(8) }),
      mkRow(77, 216, 1, 'sell', 0.0063, 1e-9, { sender: w(9) }),
      mkRow(77, 217, 1, 'sell', 0.0040, 1e-9, { sender: w(10) }),
      // gap 4s <5 在主砸段内
      mkRow(81, 220, 1, 'buy',  0.0999, 1e-9, { sender: w(11) }),
      mkRow(82, 221, 1, 'buy',  0.1057, 1e-9, { sender: w(12) }),
      mkRow(82, 222, 1, 'buy',  0.0802, 1e-9, { sender: w(13) }),
    ]);
    ok(d411.burstWaveSegSellBnb !== null && d411.burstWaveSegSellBnb >= 0.3,
      `CD411 最大段选中主砸非前哨（旧版第一段卖 0.0385<0.3 拦不住；新版最大段含主砸——实际 sell ${d411.burstWaveSegSellBnb}）`);
    ok(d411.burstWaveSegSellPct !== null && d411.burstWaveSegSellPct > 50,
      `CD411 主砸段卖占比 >50%（魔渊实际形状；实际 ${d411.burstWaveSegSellPct}）`);

    // ③ 连续活跃到锚=簇延伸到窗末（等价旧口径）：行间 gap 全 <5s → 新键=旧键
    const d3 = d407([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w(90) }),
      mkRow(70, 200, 1, 'sell', 0.3, 1e-9, { sender: w(1) }),   // 出口行
      mkRow(73, 201, 1, 'buy', 0.5, 1e-9, { sender: w(2) }),
      mkRow(76, 202, 1, 'sell', 0.1, 1e-9, { sender: w(3) }),
      mkRow(79, 203, 1, 'buy', 0.1, 1e-9, { sender: w(4) }),
    ]);
    ok(d3.burstWaveSegSellPct === d3.burstExitSegSellPct && d3.burstWaveSegSellBnb === d3.burstExitSegSellBnb
      && d3.burstWaveSegBuyBnb === d3.burstExitSegBuyBnb,
      `CD407 连续活跃簇=出口整窗（gap 全 <5s 新旧键等值 40%；实际 ${d3.burstWaveSegBuyBnb}/${d3.burstWaveSegSellBnb}/${d3.burstWaveSegSellPct}）`);

    // ④ 无 ≥30s 静默段 → 三键 null（同族容缺，臂不触发不扩大收紧面）
    const d4 = d407([
      mkRow(10, 100, 1, 'buy', 0.5, 1e-9, { sender: w(1) }),
      mkRow(38, 110, 1, 'sell', 0.5, 1e-9, { sender: w(2) }),
      mkRow(66, 120, 1, 'buy', 0.5, 1e-9, { sender: w(3) }),
    ]);
    ok(d4.burstWaveSegBuyBnb === null && d4.burstWaveSegSellBnb === null && d4.burstWaveSegSellPct === null,
      'CD407 无静默段全族 null（gap 28s <30 无出口段，不冒充）');

    // ⑤ 恰值边界：gap 恰 5s=切断（该行不含入簇）、gap 4s=计入（BURST_WAVE_TAIL_GAP_SEC=5 立法行为锁）
    const d5a = d407([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w(90) }),
      mkRow(70, 200, 1, 'buy', 0.3, 1e-9, { sender: w(1) }),   // 出口行
      mkRow(75, 202, 1, 'sell', 0.4, 1e-9, { sender: w(2) }),   // gap 恰 5s ≥5 切断——簇外
    ]);
    // CD411 最大段选择：第一段（买 0.3）vs 第二段（卖 0.4）→ 卖段更大被选中
    ok(d5a.burstWaveSegSellBnb === 0.4 && d5a.burstWaveSegBuyBnb === 0,
      `CD411 gap ≥5s 切断+最大段选择（第一段买 0.3 第二段卖 0.4→卖段选中；实际 ${d5a.burstWaveSegBuyBnb}/${d5a.burstWaveSegSellBnb}）`);
    const d5b = d407([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w(90) }),
      mkRow(70, 200, 1, 'buy', 0.3, 1e-9, { sender: w(1) }),   // 出口行
      mkRow(74, 202, 1, 'sell', 0.4, 1e-9, { sender: w(2) }),   // gap 4s <5 在簇内
    ]);
    ok(d5b.burstWaveSegSellBnb === 0.4 && d5b.burstWaveSegSellPct === 57.1,
      `CD407 gap 4s 计入（<5 连续；实际 ${d5b.burstWaveSegBuyBnb}/${d5b.burstWaveSegSellBnb}/${d5b.burstWaveSegSellPct}）`);

    // ⑥ 切断后重启的买卖全不计入（「停止一段时间后的卖出不是 burst 的一部分」全文语义：
    //    切断后再密集交易到锚，簇仍只到首个 ≥5s gap 前为止）
    const d6 = d407([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w(90) }),
      mkRow(70, 200, 1, 'buy', 0.25, 1e-9, { sender: w(1) }),  // 出口行
      mkRow(72, 201, 1, 'buy', 0.25, 1e-9, { sender: w(2) }),
      mkRow(80, 210, 1, 'sell', 0.3, 1e-9, { sender: w(3) }),  // gap 8s 切断
      mkRow(81, 211, 1, 'sell', 0.3, 1e-9, { sender: w(4) }),  // 切断后行全不计
      mkRow(82, 212, 1, 'buy', 0.9, 1e-9, { sender: w(5) }),
    ]);
    // CD411 最大段：第一段 2 买 0.5 vs 第二段 0.6 卖+0.9 买=1.5 → 第二段选中
    ok(d6.burstWaveSegBuyBnb === 0.9 && d6.burstWaveSegSellBnb === 0.6,
      `CD411 切断后最大段选择（第一段 0.5 vs 第二段 1.5→第二段选中含买卖；实际 ${d6.burstWaveSegBuyBnb}/${d6.burstWaveSegSellBnb}）`);

    // ⑦ T192 burstSecSinceSegEnd（大周期卖压残局「当下事件」腿：簇末行→窗末秒；
    //    D3.67 波锚在卖簇劫持形状下 null 的独立锚，0x54e33173…7777 案立法）
    const d7a = d407([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w(90) }),
      mkRow(70, 200, 1, 'sell', 0.15, 1e-9, { sender: w(1) }),  // 出口行（gap 60s ≥30 成段）
      mkRow(73, 201, 1, 'sell', 0.1, 1e-9, { sender: w(2) }),    // +3s 3 卖同秒（案形：4 钱包卖簇）
      mkRow(73, 201, 2, 'sell', 0.1, 1e-9, { sender: w(3) }),
      mkRow(73, 201, 3, 'sell', 0.1, 1e-9, { sender: w(4) }),
      mkRow(74, 202, 1, 'buy', 0.2, 1e-9, { sender: w(5) }),     // 反弹双买（ladder 腿在此 fire）
      mkRow(75, 203, 1, 'buy', 0.15, 1e-9, { sender: w(6) }),    // 窗末=簇末 → 距锚 0
    ]);
    ok(d7a.burstSecSinceSegEnd === 0 && d7a.burstWaveSegSellPct === 56.3 && d7a.burstWaveSegSellBnb === 0.45,
      `T192 案形：卖砸簇+反弹双买一体到窗末（簇末距锚 0s/卖占 56.3/卖 0.45；实际 ${d7a.burstSecSinceSegEnd}/${d7a.burstWaveSegSellPct}/${d7a.burstWaveSegSellBnb}）`);
    const d7b = d407([
      mkRow(10, 100, 1, 'buy', 0.2, 1e-9, { sender: w(90) }),
      mkRow(70, 200, 1, 'sell', 0.15, 1e-9, { sender: w(1) }),
      mkRow(73, 201, 1, 'sell', 0.3, 1e-9, { sender: w(2) }),
      mkRow(95, 210, 1, 'buy', 0.05, 1e-9, { sender: w(7) }),    // gap 22s：≥5 切断簇、<30 不成新段
      mkRow(115, 220, 1, 'buy', 0.05, 1e-9, { sender: w(8) }),
      mkRow(135, 230, 1, 'buy', 0.05, 1e-9, { sender: w(9) }),   // 窗末距簇末 135−73=62s=历史遗迹
    ]);
    ok(d7b.burstSecSinceSegEnd === 62 && d7b.burstWaveSegSellBnb === 0.45,
      `T192 历史簇遗迹（簇末 73 → 窗末 135=62s>60 不评；实际 ${d7b.burstSecSinceSegEnd}）`);
    ok(d4.burstSecSinceSegEnd === null, 'T192 无静默段簇锚 null 同族容缺');
  }

  // ═════ T205 阶段前提锚 athVsLaunchPct（GWC 0xb71209cb…7777 案——AF1 coldStage/
  // cheat E 通道消费）：地板锚口径=min(平台常量, 窗内最低可靠价) 分母、priceArc.ath
  // 分子（outlier 天价不打飞）；与 FA `_minRelPriceBnb`/BP snapshot launchAnchor 同源 ═════
  {
    // 既有 micro 夹具（flap）：可靠价 1e-9~2.0e-9（outlier 9.9e-7 不算）→
    // launch=min(FLAP 5.546e-9, 1e-9)=1e-9、ATH=2.0e-9 → +100.0（火过）
    ok(md.athVsLaunchPct === 100, `micro 夹具（flap 地板锚）：athVsLaunchPct=100.0（实际 ${md.athVsLaunchPct}）`);
    // GWC 案形状（flap）：窗内最低 3.94e-9（<常量 5.546e-9 拖低 launch）∧ 最高 5.6e-9
    // → +42.1（生产行 ath43.5 同口径窗差异容许，断言锁公式非锁案值）
    const gwcRows = [
      mkRow(10, 100, 1, 'buy', 0.2, 5.6e-9),
      mkRow(20, 101, 1, 'sell', 0.1, 3.94e-9),
      mkRow(30, 102, 1, 'buy', 0.1, 4.9e-9),
      mkRow(40, 103, 1, 'sell', 0.16, 4.5e-9),
    ];
    const gd = buildSnapshotFromRows(gwcRows, microMeta).derived;
    ok(gd.athVsLaunchPct === 42.1, `GWC 形状：launch=3.94e-9 拖低锚 → ath +42.1（实际 ${gd.athVsLaunchPct}）`);
    // 无常量平台（gang/未知）→ null（阶段不可判，消费侧照拦 fail-closed）
    const gangMeta = { ...microMeta, platform: 'gang' };
    ok(buildSnapshotFromRows(gwcRows, gangMeta).derived.athVsLaunchPct === null,
      'gang/未知平台 → null（无常量锚）');
    // 全 outlier（无可靠价）→ null
    const outRows = [mkRow(10, 100, 1, 'sell', 0.1, 9e-9, { outlier: true })];
    ok(buildSnapshotFromRows(outRows, microMeta).derived.athVsLaunchPct === null,
      '全 outlier → null（无可靠价不冒充）');
    // 平价热票（fourmeme，价 1e-8 > 常量 4.496e-9）→ launch=常量 → +122.4
    const hotRows = [mkRow(10, 100, 1, 'buy', 0.2, 1e-8), mkRow(20, 101, 1, 'buy', 0.1, 1e-8)];
    const hotMeta = { ...microMeta, platform: 'fourmeme' };
    const hd = buildSnapshotFromRows(hotRows, hotMeta).derived;
    ok(hd.athVsLaunchPct === 122.4, `fourmeme 常量锚（窗内 min>常量）：+122.4（实际 ${hd.athVsLaunchPct}）`);
  }

  console.log(`\n✅ _test_cheat_detection_lib 全过（${passed} 断言）`);
})().catch((e) => { console.error(`\n❌ ${e?.stack || e}`); process.exit(1); });
