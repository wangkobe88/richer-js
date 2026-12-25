/**
 * 买入点位分析快照构建（BP1，2026-11-03）——纯函数，零 DB 零网络
 *
 * 定位（用户裁定 2026-11-03）：输入同样是 wss_price_ticks，但判的是「**当前点位
 * 是否适合买入**」（入场时机），与反作弊模块（CD）判「盘面是否作弊」分工不同。
 * 判定形态=**Jev 综合判定**（维度题组+一道综合题由 Jev 直接给适合买入程度；
 * 代码只透传不做规则映射——不建 grade）。本期=模块本体+测试集，引擎融合（Service/
 * DB 表/FA 投影/挂点/回测接线）明确不做。
 *
 * 组装路径：内部调 cheat 的 buildSnapshotFromRows（规范化 ticks/wallets/derived
 * **复用不复制**——钱包口径=sender||trader、router 伪钱包剔除、链上真序稳定重排、
 * 资金口径不滤 outlier 全部单点在 cheat-snapshot），再算买点特有 buyDerived。
 * 背景事实（全窗总量/活跃度/价格拱/对敲/持仓分布族）不重算，state 直接读
 * cheatDerived。
 *
 * 口径总则（与 CD 对齐的既定事实，勿改）：
 * - 近窗=以**锚末 tick 时刻** tEnd（=max dt）为终点的 W 秒半开区间 (tEnd−W, tEnd]
 *   （下界exclusive——dt 恰=tEnd−W 不入窗，单测锁死）；dt 基准沿用 cheat：created，
 *   缺失退化 first_tick（snapshot.dtBase 标注）
 * - 资金族不滤 outlier（资金行为照算）；价格族仅 outlier=false 且 price>0（可靠价）
 * - 集中度/参与人数类剔 AGGREGATOR_ROUTER_ADDRS 伪钱包（cheat 同款反偏置方向）
 * - 全部纯函数**禁 Date.now**（防前视；时间全部走 dt 域相对秒）
 * - 缺证据=null（有证据的缺席，不以 0 冒充）；窗内无行=0（有证据零值）
 * - token 域锚（bigHolderSellBnb60/exitSellerCount60）：token_amount 任一行缺失
 *   → null fail-closed（cheat creator 峰值锚同款纪律）
 */

const { buildSnapshotFromRows, isRouterWallet, loadFamousRoster } = require('./cheat-snapshot');
const { resolveLaunchPriceBnb, floorLaunchPriceBnb } = require('./launch-price');

/** 近窗宽度族（秒）：30/60/120 */
const BP_WINDOWS = [30, 60, 120];
/** 大持仓卖压锚的持仓 top N（全窗正净 token 持仓前 N 钱包） */
const BP_TOP_HOLDER_N = 5;
/** T230/FP45 换手自证尘线（BNB）：top5 大户窗内卖出 <此值不计入豁免判定（防尘卖冒充纯卖方） */
const BP_TURNOVER_SELL_DUST_BNB = 0.005;
/** burst 滑窗宽度（秒，cheat BURST_WAVE_SEC 同值——买点版按窗内笔数+买入额+钱包数） */
const BP_BURST_SEC = 5;
/** 价格轨迹等份桶数 */
const BP_PRICE_BUCKETS = 20;
/** 发行价覆盖判据容差（秒）：数组最早 dt ≤ 此值 = ticks 含出生段（BP5 发行价锚） */
const BP_LAUNCH_COVER_TOL = 90;
/** T197/FP29 分仓出货残局盘提取口径线（超卖钱包=卖出远超买入的 curve 外筹码
 * 来源账户——链上 transfer 分仓在买卖账本上的唯一可见指纹）：单钱包卖出门
 * 0.3B ∧ 卖>买×1.5；合计门线 0.5B/钱包数 ≤12 在 factor-pre-buy-check 臂侧 */
const BP_OVERSELL_WALLET_MIN_BNB = 0.3;
const BP_OVERSELL_BUY_RATIO = 1.5;
/** T180 首两波大部队×高占比锚（2026-11-18 0x17b09420…7777 案，用户裁定迁移
 * 因子过滤模块）：四参数全与 FA launch 键同线（launchBundleWinMs=90s /
 * holderDustBnb=0.015 / LAUNCH_FIRST_WAVE_MS=2s / LAUNCH_BUNDLE_WAVE_MIN_WALLETS=5
 * ——snapshot 镜像口径，判定线在 factor-pre-buy-check launch_squad 臂） */
const BP_LAUNCH_SQUAD_WIN_SEC = 90;
const BP_LAUNCH_SQUAD_DUST_BNB = 0.015;
const BP_LAUNCH_SQUAD_WAVE_SEC = 2;
const BP_LAUNCH_SQUAD_BLOCK_WALLETS = 5;
/** T201 大户推迟锚（ladder v34 G2 迁 FP 因子门 big_buy_defer 臂——T180 同款迁移；
 * 判定线在 factor-pre-buy-check）。三线全与 FA 同源：0.001=FA minTickBnb 尘 tick
 * 不进因子镜像（collectors 默认值）；0.01=FA earlyUniformDustBnb 同块等额合并
 * 指纹尘门；0.19=FA T169 大户线（0.19~0.2 视同 0.2 级） */
const BP_LAUNCH_DEFER_MIN_TICK_BNB = 0.001;
const BP_LAUNCH_DEFER_UNIFORM_DUST_BNB = 0.01;
const BP_LAUNCH_DEFER_BIG_BUY_BNB = 0.19;
// FP42/JG-32f big_buy_defer 豁免腿线（用户框架「sniper 走光+有人接盘+接盘≠famous 布局」；
// 线值=JG-32f 域内 2×2 验证口径逐字：首波窗 10s/波线 0.1B/清仓线 10%/持有线 50%/≥2 家）
const BP_LAUNCH_DEFER_EXEMPT_FIRST_WAVE_SEC = 10;
const BP_LAUNCH_DEFER_EXEMPT_WAVE_BNB = 0.1;
const BP_LAUNCH_DEFER_EXEMPT_CLEARED_RATIO = 0.1;
const BP_LAUNCH_DEFER_EXEMPT_HOLD_RATIO = 0.5;
/** 摆动确认阈值（%）：zigzag 反向运动超此值确认峰/谷摆点（BP8 圣诞树原料；初版待校准） */
const BP_SWING_THRESHOLD_PCT = 20;
/** 开盘段宽度（秒）：dt < 此值=开盘段（BP18 盘面分类锚——首段购买力结构度量） */
const BP_OPEN_SEG_SEC = 30;
/** 开盘段大额单判线（BNB）：单笔买入 ≥ 此值计大额（BP18；与 BP16 大户判据「0.3+ BNB 级」同线） */
const BP_OPEN_BIG_BUY_BNB = 0.3;
/** 锚前尾段固定子窗（秒）：锚前最后 5 秒行数/买笔数/买额——「买点时刻即时状态」时序证据（BP28 案四改，S053 三段形状 state 盲区） */
const BP_TAIL_SEC = 5;
/** 点位性质临近段宽度（秒）：锚前 120s 内 5 秒段最大涨/跌幅（BP58 entry_shape——很久以前的急拉/急砸不定义买点当下的点位性质） */
const BP_NEAR_SPEED_SEC = 120;
/** BP72 暴跌血缘域宽（秒）：锚前 30s 内最深 5 秒段三键的取值域——「近期暴跌」的时间界
 * （v100 族二判例：目标票最深段距锚 0~17s、反例 a813 57s/CR 651s 都在域外） */
const BP_RECENT_DIP_SEC = 30;
/** BP77 塞单簇尘门（BNB）：exactEqualBlock 等额判定单笔下限（与 CD 侧
 * EQUAL_AMOUNT_MIN_BNB 同线——尘埃单不进簇） */
const BP_STUFF_DUST_BNB = 0.001;
/** BP77 砸块预筛卖额下限（BNB）：候选=块内跌幅 ≤-8% ∧ 块卖额 ≥ 此值——
 * 预筛线宽于题面判读线（0.5）一档防边缘截断，锚只报事实、判读线在题面 */
const BP_DUMP_MIN_SELL_BNB = 0.3;
/** BP77 砸块预筛跌幅（% 绝对值）：块首行价→末行价（含 outlier=价格影响事实口径） */
const BP_DUMP_MIN_DROP_PCT = 8;
/** BP77 砸块承接观察窗（秒）：砸块末行 dt 后此窗内买入额 ÷ 砸卖额=承接比 */
const BP_DUMP_FOLLOW_SEC = 60;
/** BP77 承接观察窗下限（秒）：锚末距砸块末行不足此值=观察窗不足，承接比 null 不冒充 */
const BP_DUMP_FOLLOW_MIN_OBS_SEC = 10;
/** BP88 恶意砸块时间隔断窗（秒）：砸块末行距窗末（锚）≥ 此值 = 上一轮旧砸盘，不进
 *  dumpBlock/dump2Block 候选——旧砸盘不进判读原料（方案 A，snapshot 侧剪除，题面/
 *  state/mapper 零改动）。案源金狗集合 ZKind 0xa79e7364…7777（2026-11-21 用户观点：
 *  「沉寂期之前有一个快速下跌，但并非从高点位下来、并经历了较长沉寂期，不应判
 *  malicious_dump」）：dump2 对距锚 206s/dump 块 172s、其后 165s 零成交沉寂、买点
 *  +16% 贴发行价 burst 涌入触发（chg5 +9.32），被判 malicious_dump 拒、锚后 +188%。
 *  判读四腿（卖额/跌幅/卖方/承接比）原本无任何时间距锚约束——40 分钟前的旧砸盘
 *  与 2 秒前的进行时砸盘同等定罪（secToAnchor 只被 BP82 贴锚臂 <10s 消费）。71 票
 *  分组（11 实验同桶）：距锚 <30s 组 26 票 avgLast15=-4.9%（急跌接刀拦对了）、
 *  120-240s 组 10 票 avgLast15=+25.1%（系统性误拦最肥带）、≥240s 组 +4.5%（混死盘）。
 *  120s=分组分界线；tEnd 缺失（dt 异常）不过滤保持旧行为（fail-open 容缺）。 */
const BP_DUMP_MAX_SEC_TO_ANCHOR = 120;
/** BP79 买期/卖期分界尘门（BNB）：买侧 <此值=尘级不计入买期（GNusmas 尾段
 * 0.039/笔尘级买被当买期延续的误判源）；卖侧 <此值=探路碎卖不算卖期启动
 * （防单笔尘卖打断轴致⑨漏判误放） */
const BP_PHASE_BUY_DUST_BNB = 0.05;
const BP_PHASE_SELL_DUST_BNB = 0.01;
/** T166/FP9 famous 系突发波静默段线（秒）：最后 ≥此值静默段后的出口活跃簇才构成
 * burst 语境（与 cheat 侧 BURST_STALL_GAP_SEC=30 同线同值——CD406 定线，各自常量） */
const BP_FAM_BURST_STALL_SEC = 30;
/** T166/FP9 波簇尾界（秒）：出口行起行间 gap <此值的连续活跃段（与 CD407
 * burst 流量簇 BURST_WAVE_TAIL_GAP_SEC=5 同线同值——「只考量这一波突然的流量」） */
const BP_FAM_BURST_TAIL_GAP_SEC = 5;
/** T166/FP9 镜像簇尘门（BNB）：同块同额判定的单笔下限（BP_STUFF_DUST_BNB 同线） */
const BP_FAM_BURST_MIRROR_DUST_BNB = 0.001;
/** T174/FP13 burst 弱波三键——波窗宽度（秒）：最后 ≥30s 静默段出口起此窗内
 * （cheat 侧 BURST_SEG_SEARCH_SEC=60 同线同值——CD405 波窗/D3.67 段定位同源；
 * 复审口径=tmp-burst-review 同款 [出口,出口+60s]，各常量独立） */
const BP_BURST_WAVE_WIN_SEC = 60;
/** T174/FP13 波内大户线（BNB）：波窗单钱包买入合计 ≥此=大户（2026-11-18 用户
 * 裁定定线 0.15——0.2→0.15 收紧后大户轴单调成立；BP 大户线 0.19/0.2 族独立） */
const BP_BURST_WHALE_BNB = 0.15;

/** 锚末时刻 tEnd=max dt（ticks 任意序皆稳；无有效 dt → null） */
function bpTEndOf(ticks) {
  let tEnd = null;
  for (const t of ticks || []) {
    if (t.dt === null || t.dt === undefined) continue;
    if (tEnd === null || t.dt > tEnd) tEnd = t.dt;
  }
  return tEnd;
}

/** 窗成员判定：半开区间 (tEnd−W, tEnd]（下界 exclusive，单测锁死） */
function bpInWin(t, tEnd, W) {
  return tEnd !== null && t.dt !== null && t.dt !== undefined && t.dt > tEnd - W && t.dt <= tEnd;
}

/**
 * zigzag 摆动检测（BP8 圣诞树原料）——阈值化峰谷交替，纯事实不判形状。
 * dir=0（未定向）期双向追踪 runningMax/runningMin，反向幅度先触阈者确认首摆点
 * （两阈同点命中时峰确认优先——确定性声明，罕见中间价深震荡形状）；
 * 进段后常规：涨段找峰（自段内高点回落 ≥thr 确认峰）/跌段找谷（反弹 ≥thr 确认谷）。
 * 返回 points=已确认摆点 {dt,price,kind}、ext=当前段极值候选（未完成段暂态，不冒充
 * 树峰）、lastDir=当前段方向（1 涨/-1 跌/0 未定向）、legs=摆点（含末候选）相邻段
 * {fromDt,toDt,amplPct}——树分段/位置判读的原料。
 */
function detectSwings(rel, thrPct) {
  if (rel.length < 2) return { points: [], legs: [], lastDir: null, ext: null };
  const points = [];
  let dir = 0;
  let ext = rel[0];
  let runMax = rel[0], runMin = rel[0];
  for (let i = 1; i < rel.length; i++) {
    const t = rel[i];
    if (dir === 0) {
      if (t.priceBnb >= runMax.priceBnb) { runMax = t; ext = t; }
      else if (t.priceBnb <= runMin.priceBnb) { runMin = t; ext = t; }
      else {
        const fromMax = (t.priceBnb / runMax.priceBnb - 1) * 100;
        const fromMin = (t.priceBnb / runMin.priceBnb - 1) * 100;
        if (fromMax <= -thrPct) { points.push({ dt: runMax.dt, price: runMax.priceBnb, kind: 'high' }); dir = -1; ext = t; }
        else if (fromMin >= thrPct) { points.push({ dt: runMin.dt, price: runMin.priceBnb, kind: 'low' }); dir = 1; ext = t; }
      }
    } else if (dir === 1) {
      if (t.priceBnb >= ext.priceBnb) ext = t;
      else if ((t.priceBnb / ext.priceBnb - 1) * 100 <= -thrPct) { points.push({ dt: ext.dt, price: ext.priceBnb, kind: 'high' }); dir = -1; ext = t; }
    } else {
      if (t.priceBnb <= ext.priceBnb) ext = t;
      else if ((t.priceBnb / ext.priceBnb - 1) * 100 >= thrPct) { points.push({ dt: ext.dt, price: ext.priceBnb, kind: 'low' }); dir = 1; ext = t; }
    }
  }
  const seq = points.map((p) => ({ dt: p.dt, price: p.price })).concat([{ dt: ext.dt, price: ext.priceBnb }]);
  const legs = [];
  for (let i = 1; i < seq.length; i++) {
    legs.push({ fromDt: seq[i - 1].dt, toDt: seq[i].dt, amplPct: +(((seq[i].price / seq[i - 1].price) - 1) * 100).toFixed(2) });
  }
  return { points, legs, lastDir: dir, ext };
}

/**
 * 买点派生统计（纯函数；cheat snapshot 形状 → buyDerived）。
 * @param {Object} snapshot - buildSnapshotFromRows 产物（消费 ticks/wallets/derived）
 * @param {Set<string>|undefined|null} [famousRoster] - 著名钱包名单注入（单测用；
 *   undefined=读 config 名单（loadFamousRoster），null=模拟名单缺失——famousTraces
 *   整体 null（轴不可评），与 cheatDerived famous 族 null 语义同向
 * @param {Set<string>|undefined|null} [arbBotWallets] - T198/FP30 arbBot 钱包集注入
 *   （GMGN 画像 arbitrager/sandwich_bot/wash_trader 标签并集；service 侧进程启动
 *   预加载静态快照注入——**snapshot 侧零 DB**，undefined/null=未注入 → 键 null 容缺
 *   （臂不触发宁漏不冒充）；空集=表空/查询失败 fail-open → 0 有证据零值恒放行）
 * @returns {Object} buyDerived（菜单见模块头注；win 嵌套 {30:{…},60:{…},120:{…}}）
 */
function computeBuyPointDerived(snapshot, famousRoster, arbBotWallets) {
  const ticks = snapshot.ticks || [];
  const tEnd = bpTEndOf(ticks);
  const dts = ticks.map((t) => t.dt).filter((v) => v !== null && v !== undefined);
  const arc = snapshot.derived && snapshot.derived.priceArc ? snapshot.derived.priceArc : null;

  // ── 时点位置族 ──
  const tokenAgeSec = tEnd;
  const spanSec = dts.length >= 2 ? Math.max(...dts) - Math.min(...dts) : null;
  const currentVsAthPct = arc && arc.ath > 0 ? +(((arc.last / arc.ath) - 1) * 100).toFixed(2) : null;
  const secSinceAth = arc && arc.athDt !== null && arc.athDt !== undefined && tEnd !== null
    ? tEnd - arc.athDt : null;
  const madeHigh120 = arc && arc.athDt !== null && arc.athDt !== undefined && tEnd !== null
    ? (arc.athDt > tEnd - 120 && arc.athDt <= tEnd) : null;

  // ── 价格族（仅可靠价：outlier=false 且 price>0；含 dt 才能进窗）──
  const rel = ticks.filter((t) => !t.outlier && t.priceBnb !== null && t.priceBnb !== undefined
    && t.priceBnb > 0 && t.dt !== null && t.dt !== undefined);
  const chgOf = (W) => {
    if (rel.length < 2) return null;
    const lastPrice = rel[rel.length - 1].priceBnb;
    let prev = null;
    for (const t of rel) { if (t.dt <= tEnd - W) prev = t.priceBnb; }
    if (prev === null) prev = rel[0].priceBnb; // 窗起点前无可靠价 → 全窗首可靠价
    return +(((lastPrice / prev) - 1) * 100).toFixed(2);
  };
  // BP6 用户裁定：价格动量短窗 5/10/30s（近窗趋势判定，30/60/120 太大——秒级狙击视角）
  const chg5Pct = chgOf(5), chg10Pct = chgOf(10), chg30Pct = chgOf(30);
  // BP10 回看速度锚：锚窗内任意 5 秒段最大涨幅（当前时点 chg5 测不到「此前段的暴涨」——
  // SB 案 S022 锚落脉冲后平台 chg5 仅 +9.1 但此前 5 秒段 +58.3）。纯事实（代码只组数据，
  // 快慢判读归 Jev）；滑动窗最低价单调队列 O(n)：对每个终点 j 取 5 秒窗内最低价为起点。
  let maxChg5Pct = null;
  if (rel.length >= 2) {
    const dq = []; // 存 idx，价格单调递增（队头=窗内最低）
    for (let j = 0; j < rel.length; j++) {
      while (dq.length && rel[dq[dq.length - 1]].priceBnb >= rel[j].priceBnb) dq.pop();
      dq.push(j);
      while (dq.length && rel[j].dt - rel[dq[0]].dt > 5) dq.shift();
      if (dq.length && dq[0] < j) {
        const chg = (rel[j].priceBnb / rel[dq[0]].priceBnb - 1) * 100;
        if (maxChg5Pct === null || chg > maxChg5Pct) maxChg5Pct = chg;
      }
    }
    if (maxChg5Pct !== null) maxChg5Pct = +maxChg5Pct.toFixed(2);
  }
  // BP58 点位性质速度锚三键：maxDn5Pct=锚窗任意 5 秒段最大跌幅（maxChg5Pct 对称
  // 跌方向——「直线砸盘」直接度量，单调队列队头=窗内最高价为起点）；nearMaxUp5/
  // nearMaxDn5=**锚前 120s 临近段**（BP_NEAR_SPEED_SEC）内 5 秒段最大涨/跌幅——很久
  // 以前的急拉/急砸不定义买点当下的点位性质（全窗 maxChg5 对长票锚不住「此刻正在
  // 尖刺/砸盘」）；起点可略早于段界（5 秒滑窗自身限界），终点须落在段内；<2 可靠价
  // 全族 null；纯事实（代码只组数据，形状判读归 Jev entry_shape 题）
  let maxDn5Pct = null, nearMaxUp5Pct = null, nearMaxDn5Pct = null;
  // BP72 暴跌血缘三键：锚前 BP_RECENT_DIP_SEC（30s）域内最深 5 秒段——深度 /
  // 距锚秒数 / 现价距该段起点的未收复幅度（v100 族二裁定「或者是暴跌后的交易
  // 小活跃期（这个要识别近期的暴跌）」：idx195/idx5/idx206 形状=深 5s 段就在
  // 近 20s 内、现价未收复 -25%~-50%、chg5 已收敛——BP63「chg5 浅于 chg10」
  // 安全臂把这类票放行，三键给 Jev 直供「暴跌刚走完≠企稳」的判读原料；与
  // nearMaxDn5（120s 临近段最深幅、无距今/未收复）同算法不同域不同产物）。
  // 段起点价循环后才能算未收复（锚末价），先存最深段起点 idx。
  let recentDip5Pct = null, recentDip5SecAgo = null, recentDip5UnrecoveredPct = null, recentDip5StartIdx = null;
  if (rel.length >= 2) {
    const dqLo = []; // 涨：队头=窗内最低
    const dqHi = []; // 跌：队头=窗内最高
    for (let j = 0; j < rel.length; j++) {
      while (dqLo.length && rel[dqLo[dqLo.length - 1]].priceBnb >= rel[j].priceBnb) dqLo.pop();
      dqLo.push(j);
      while (dqHi.length && rel[dqHi[dqHi.length - 1]].priceBnb <= rel[j].priceBnb) dqHi.pop();
      dqHi.push(j);
      while (dqLo.length && rel[j].dt - rel[dqLo[0]].dt > 5) dqLo.shift();
      while (dqHi.length && rel[j].dt - rel[dqHi[0]].dt > 5) dqHi.shift();
      if (dqHi.length && dqHi[0] < j) {
        const chg = (rel[j].priceBnb / rel[dqHi[0]].priceBnb - 1) * 100;
        if (maxDn5Pct === null || chg < maxDn5Pct) maxDn5Pct = chg;
      }
      if (tEnd !== null && rel[j].dt >= tEnd - BP_NEAR_SPEED_SEC) {
        if (dqLo.length && dqLo[0] < j) {
          const chg = (rel[j].priceBnb / rel[dqLo[0]].priceBnb - 1) * 100;
          if (nearMaxUp5Pct === null || chg > nearMaxUp5Pct) nearMaxUp5Pct = chg;
        }
        if (dqHi.length && dqHi[0] < j) {
          const chg = (rel[j].priceBnb / rel[dqHi[0]].priceBnb - 1) * 100;
          if (nearMaxDn5Pct === null || chg < nearMaxDn5Pct) nearMaxDn5Pct = chg;
        }
        // BP72：30s 子域三件套（段终点 j 落域内才计——段的「距今」以段终点计）
        if (rel[j].dt >= tEnd - BP_RECENT_DIP_SEC && dqHi.length && dqHi[0] < j) {
          const chg = (rel[j].priceBnb / rel[dqHi[0]].priceBnb - 1) * 100;
          if (recentDip5Pct === null || chg < recentDip5Pct) {
            recentDip5Pct = chg;
            recentDip5SecAgo = +(tEnd - rel[j].dt).toFixed(0);
            recentDip5StartIdx = dqHi[0];
          }
        }
      }
    }
    if (maxDn5Pct !== null) maxDn5Pct = +maxDn5Pct.toFixed(2);
    if (nearMaxUp5Pct !== null) nearMaxUp5Pct = +nearMaxUp5Pct.toFixed(2);
    if (nearMaxDn5Pct !== null) nearMaxDn5Pct = +nearMaxDn5Pct.toFixed(2);
    if (recentDip5Pct !== null) {
      recentDip5Pct = +recentDip5Pct.toFixed(2);
      recentDip5UnrecoveredPct = +((rel[rel.length - 1].priceBnb / rel[recentDip5StartIdx].priceBnb - 1) * 100).toFixed(2);
    }
  }
  // 价格轨迹：全窗可靠价等笔距 20 桶（桶价=桶内末笔可靠价；<20 行时空桶自然缺席）
  const priceBuckets = [];
  if (rel.length >= 2) {
    const n = rel.length;
    const per = n / BP_PRICE_BUCKETS;
    for (let b = 0; b < BP_PRICE_BUCKETS; b++) {
      const start = Math.floor(b * per), end = Math.floor((b + 1) * per);
      if (end <= start) continue;
      const lastTick = rel[Math.min(end, n) - 1];
      priceBuckets.push({ dt: lastTick.dt, price: lastTick.priceBnb });
    }
  }

  // ── 摆动结构族（BP8 圣诞树原料）：zigzag 阈值化峰谷检测（纯事实，形状与位置
  // 判读归 Jev——「代码只组数据」纪律）；<2 可靠价全族 null；secSince/currentVs
  // 族锚定**最近已确认**摆点（当前段极值候选是未完成段暂态，不冒充树峰）；
  // swingLastDir=当前段方向（1=涨段/-1=跌段/0=未定向）；swingMaxAmplPct=段序列
  // （含当前未完成段）最大幅度绝对值；swingPoints/swingLegs=state 渲染原料不进锚 ──
  let swing = null;
  if (rel.length >= 2) {
    const s = detectSwings(rel, BP_SWING_THRESHOLD_PCT);
    const lastPrice = rel[rel.length - 1].priceBnb;
    const lastHigh = [...s.points].reverse().find((p) => p.kind === 'high') || null;
    const lastLow = [...s.points].reverse().find((p) => p.kind === 'low') || null;
    // 上升腿（趋势打断轴形态前提）：最近确认 high 的前一个确认点（zigzag 高低交替
    // 确认，前一点必为 low；无前点=序列起点）→ 该 high 的涨幅/时长。秒级开盘脉冲
    // （如 7s 翻倍）与分钟级持续拉涨在 riseSec 上量级分离——「涨着涨着」判读原料
    const highIdx = lastHigh !== null ? s.points.lastIndexOf(lastHigh) : -1;
    // points 元素字段=price（{dt,price,kind}）、rel 元素=priceBnb——两形状归一后取腿
    const legFromPt = highIdx > 0 ? s.points[highIdx - 1] : null;
    const legFromPrice = legFromPt !== null ? legFromPt.price : (rel[0] ? rel[0].priceBnb : null);
    const legFromDt = legFromPt !== null ? legFromPt.dt : (rel[0] ? rel[0].dt : null);
    swing = {
      points: s.points,
      legs: s.legs,
      lastDir: s.lastDir,
      highCount: s.points.filter((p) => p.kind === 'high').length,
      lowCount: s.points.filter((p) => p.kind === 'low').length,
      secSinceHigh: lastHigh !== null && tEnd !== null ? tEnd - lastHigh.dt : null,
      secSinceLow: lastLow !== null && tEnd !== null ? tEnd - lastLow.dt : null,
      vsHighPct: lastHigh !== null && lastHigh.price > 0 ? +(((lastPrice / lastHigh.price) - 1) * 100).toFixed(2) : null,
      vsLowPct: lastLow !== null && lastLow.price > 0 ? +(((lastPrice / lastLow.price) - 1) * 100).toFixed(2) : null,
      risePct: lastHigh !== null && lastHigh.price > 0 && legFromPrice !== null && legFromPrice > 0
        ? +(((lastHigh.price / legFromPrice) - 1) * 100).toFixed(2) : null,
      riseSec: lastHigh !== null && legFromDt !== null ? +((lastHigh.dt - legFromDt).toFixed(1)) : null,
      maxAmplPct: s.legs.length ? Math.max(...s.legs.map((l) => Math.abs(l.amplPct))) : null,
    };
  }

  // ── win[W] 族（资金口径不滤 outlier；人数类剔伪钱包；无钱包行计量不计人）──
  const win = {};
  for (const W of BP_WINDOWS) {
    let buyBnb = 0, sellBnb = 0, buyN = 0, sellN = 0, maxBuyBnb = 0;
    const buyers = new Set(), sellers = new Set();
    for (const t of ticks) {
      if (!bpInWin(t, tEnd, W)) continue;
      const bnb = t.bnb || 0;
      const isBuy = t.side === 'BUY';
      if (isBuy) { buyBnb += bnb; buyN++; if (bnb > maxBuyBnb) maxBuyBnb = bnb; } else { sellBnb += bnb; sellN++; }
      if (t.wallet && !isRouterWallet(t.wallet)) (isBuy ? buyers : sellers).add(t.wallet);
    }
    win[W] = {
      buyBnb: +buyBnb.toFixed(4), sellBnb: +sellBnb.toFixed(4),
      buyN, sellN, netBnb: +(buyBnb - sellBnb).toFixed(4),
      buySharePct: buyBnb + sellBnb > 0 ? +((buyBnb / (buyBnb + sellBnb)) * 100).toFixed(1) : null,
      ticksPerMin: +(((buyN + sellN) / W) * 60).toFixed(2),
      buyers: buyers.size, sellers: sellers.size,
      // FP47b 臂 A 反例区分腿原料：窗内最大单笔买入（零买=0 有证据零值；
      // 「近窗像样买单」判据=含单笔 ≥0.19 BNB 的换手盘不落臂 A）
      maxBuyBnb: +maxBuyBnb.toFixed(4),
    };
  }
  // 全窗首见买入钱包（剔伪钱包）→ newBuyers=首买 dt 落在窗内的钱包数
  const firstBuyDtOf = new Map();
  for (const t of ticks) {
    if (t.side !== 'BUY' || !t.wallet || isRouterWallet(t.wallet)) continue;
    if (!firstBuyDtOf.has(t.wallet)) firstBuyDtOf.set(t.wallet, t.dt);
  }
  for (const W of BP_WINDOWS) {
    let n = 0;
    for (const dt of firstBuyDtOf.values()) {
      if (dt !== null && dt !== undefined && dt > tEnd - W && dt <= tEnd) n++;
    }
    win[W].newBuyers = n;
  }

  // ── BP78 全窗总成交额（锚窗买+卖合计 BNB；口径与 win 族同——资金不滤 outlier、
  //    side 归一）：malicious_dump 豁免臂判据源（「交易了比较久往下的过程中的恐慌
  //    砸盘不像是恶意的」——市场化深跌与庄出逃的分离轴），0 行=0 有证据零值 ──
  let totalVolumeBnb = 0;
  for (const t of ticks) totalVolumeBnb += t.bnb || 0;
  totalVolumeBnb = +totalVolumeBnb.toFixed(4);

  // ── 动能族（集中度剔伪钱包；routerBuyPct 是散户通道代理=纯事实）──
  const win60 = win[60];
  let top1BuyPct60 = null, top1SellPct60 = null, routerBuyPct60 = null;
  {
    const buyBy = new Map(), sellBy = new Map();
    let routerBuyBnb60 = 0;
    for (const t of ticks) {
      if (!bpInWin(t, tEnd, 60)) continue;
      if (t.side === 'BUY') {
        if (t.viaRouter) routerBuyBnb60 += t.bnb || 0;
        if (t.wallet && !isRouterWallet(t.wallet)) {
          buyBy.set(t.wallet, (buyBy.get(t.wallet) || 0) + (t.bnb || 0));
        }
      } else if (t.wallet && !isRouterWallet(t.wallet)) {
        sellBy.set(t.wallet, (sellBy.get(t.wallet) || 0) + (t.bnb || 0));
      }
    }
    const maxOf = (m) => (m.size ? Math.max(...m.values()) : null);
    const mb = maxOf(buyBy), ms = maxOf(sellBy);
    top1BuyPct60 = win60.buyBnb > 0 && mb !== null ? +((mb / win60.buyBnb) * 100).toFixed(1) : null;
    top1SellPct60 = win60.sellBnb > 0 && ms !== null ? +((ms / win60.sellBnb) * 100).toFixed(1) : null;
    routerBuyPct60 = win60.buyBnb > 0 ? +((routerBuyBnb60 / win60.buyBnb) * 100).toFixed(1) : null;
  }

  // ── 节奏趋势：近 120s 对半两段（early=(tEnd−120,tEnd−60] / late=(tEnd−60,tEnd]）
  // 笔/分（60s 半窗 tpm=行数）；late/early>1.2='up'、<0.8='down'、其余='flat'；
  // early=0∧late>0='up'（从静默启动）；两段皆 0 → null（窗内无行=轴不可评）──
  let halfTpmEarly = null, halfTpmLate = null, rateTrend = null;
  {
    let nE = 0, nL = 0;
    for (const t of ticks) {
      if (!bpInWin(t, tEnd, 120)) continue;
      if (t.dt > tEnd - 60) nL++; else nE++;
    }
    if (nE > 0 || nL > 0) {
      halfTpmEarly = nE;
      halfTpmLate = nL;
      rateTrend = nE === 0 ? 'up' : (nL / nE > 1.2 ? 'up' : nL / nE < 0.8 ? 'down' : 'flat');
    }
  }

  // ── burst5In120：近 120s 最密 BP_BURST_SEC 秒滑窗（照 cheat burstWave 双指针；
  // 窗内行按 dt 稳定排序防 block_time 倒退行扰动指针）──
  let burst5In120 = null;
  {
    const wave = ticks.filter((t) => bpInWin(t, tEnd, 120))
      .sort((a, b) => a.dt - b.dt);
    if (wave.length >= 2) {
      let j = 0, curN = 0, curBuy = 0, bestN = 0, bestBuy = 0, bestWalletN = 0;
      const curWallets = new Map(); // wallet → 窗内笔数（同钱包多笔逐出时不误删）
      for (let i = 0; i < wave.length; i++) {
        const t = wave[i];
        curN++;
        if (t.side === 'BUY') curBuy += t.bnb || 0;
        if (t.wallet) curWallets.set(t.wallet, (curWallets.get(t.wallet) || 0) + 1);
        while (t.dt - wave[j].dt > BP_BURST_SEC) {
          const u = wave[j];
          curN--;
          if (u.side === 'BUY') curBuy -= u.bnb || 0;
          if (u.wallet) {
            const n = (curWallets.get(u.wallet) || 1) - 1;
            if (n <= 0) curWallets.delete(u.wallet); else curWallets.set(u.wallet, n);
          }
          j++;
        }
        if (curN > bestN) { bestN = curN; bestBuy = curBuy; bestWalletN = curWallets.size; }
      }
      burst5In120 = { n: bestN, buyBnb: +bestBuy.toFixed(4), wallets: bestWalletN };
    }
  }

  // ── bundledBlock：锚窗内单 block 买入合计最大块（BP73 ②桶量维度捆绑口径——
  //    「有捆绑买入且单个 block 汇总大于 0.3 BNB」；链上同时性=捆绑 bots/庄分仓
  //    的组织性买入证据。剔 router 伪钱包（集中度/参与人数类口径总则——经聚合路由
  //    的散单堆凑不算组织性买入，那正是散户 PVP 本身）；block 缺失行不进单块统计
  //    （cheat sameBlockClusters 同款）；无 BUY 行 → null 缺证据不冒充）──
  let bundledBlock = null;
  {
    const bb = new Map();
    for (const t of ticks) {
      if (t.side !== 'BUY' || t.block === null || t.block === undefined) continue;
      if (!t.wallet || isRouterWallet(t.wallet)) continue;
      let e = bb.get(t.block);
      if (!e) { e = { block: t.block, n: 0, buyBnb: 0, wallets: new Set(), dt: t.dt }; bb.set(t.block, e); }
      e.n++;
      e.buyBnb += t.bnb || 0;
      e.wallets.add(t.wallet);
    }
    let best = null;
    for (const e of bb.values()) if (!best || e.buyBnb > best.buyBnb) best = e;
    if (best) {
      bundledBlock = {
        block: best.block, n: best.n,
        buyBnb: +best.buyBnb.toFixed(4),
        wallets: best.wallets.size,
        dt: best.dt, // 块内首行 dt（ticks 链上真序稳定——判读该块在开盘段/近窗的时点用）
      };
    }
  }

  // ── BP77 塞单簇（exactEqualBlock）：同 block ∧ BUY ∧ 金额 toFixed(4) 全等 ∧
  //    ≥2 不同钱包（尘门 BP_STUFF_DUST_BNB）——「同一 block 内完全等额金额的
  //    多钱包买入」=链上同时性的组织性分仓/塞单形状（CD 侧 cheat-snapshot
  //    exactEqualBlockBuy 算法同款搬移；router 聚合行天然不成簇：多散户同块
  //    同档买入在 tick 层 wallet 同为 router 地址，去重后 1 钱包 <2 不成簇）。
  //    maxWallets=最大簇去重钱包数（0=无合格簇有证据零值——mapper 塞单门消费）；
  //    clusters=按 sumBnb 降序 top3（state 渲染原料，不进锚）──
  let exactEqualBlockMaxWallets = 0;
  const exactEqualBlockClusters = [];
  {
    const blocks = new Map(); // block -> BUY 行数组
    for (const t of ticks) {
      if (t.side !== 'BUY' || t.block === null || t.block === undefined) continue;
      if (t.wallet === null || t.wallet === undefined) continue;
      let a = blocks.get(t.block);
      if (!a) { a = []; blocks.set(t.block, a); }
      a.push(t);
    }
    const clusters = [];
    for (const a of blocks.values()) {
      const buckets = new Map(); // toFixed(4) 档 -> 行数组
      for (const t of a) {
        if ((t.bnb || 0) < BP_STUFF_DUST_BNB) continue;
        const k = Number(t.bnb).toFixed(4);
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k).push(t);
      }
      for (const [k, rows] of buckets) {
        const wallets = new Set(rows.map((t) => t.wallet)).size;
        if (wallets < 2) continue;
        clusters.push({
          block: rows[0].block, amt: Number(k), wallets, n: rows.length,
          sumBnb: rows.reduce((s, t) => s + (t.bnb || 0), 0),
          firstDt: rows[0].dt,
        });
      }
    }
    if (clusters.length > 0) {
      clusters.sort((x, y) => y.sumBnb - x.sumBnb);
      exactEqualBlockMaxWallets = clusters.reduce((m, c) => Math.max(m, c.wallets), 0);
      exactEqualBlockClusters.push(...clusters.slice(0, 3));
    }
  }

  // ── BP77 恶意砸块族（dumpBlock/dump2Block）：锚窗内「块内大额卖出把价格砸出
  //    深跌幅」的块级结构证据——代码只算事实（卖额/块内跌幅/卖方阵列/砸后承接
  //    比），判形状归 Jev（crash 桶恶意砸盘臂）。预筛=块内跌幅 ≤-8% ∧ 块卖额
  //    ≥0.3（宽于判读线一档防边缘截断），各取卖额最大者；dropPct=块首行价→
  //    末行价（含 outlier=价格影响事实口径，非可靠价口径）；sellers/topSellerPct
  //    剔 router 伪钱包（组织性判读）÷ 块全卖额（规模量全口径）；followBuyRatio=
  //    砸块末行 dt 后 60s 买入额（含 router——任何承接都算）÷ 砸卖额，锚末距砸块
  //    <10s 观察窗不足 → null 不冒充。BP82 贴锚臂补两键：followBuyBnb=承接窗买入
  //    部分和（ratio 的分子，<10s 时为已见部分）、secToAnchor=砸块末行距锚秒数
  //    ——贴锚砸盘（砸完立刻到买点）形状 ratio 恒 null≠无承接证据，Jev 按已见
  //    买入/砸卖额判「贴锚砸盘无人接」（题面四腿④承接腿 BP82 臂）。dump2Block=
  //    相邻 block 对（b+1）合并同款（接力砸拆块形状）。BP88（2026-11-21）：候选
  //    加时间隔断——砸块末行距窗末 ≥BP_DUMP_MAX_SEC_TO_ANCHOR(120s) 的旧一轮砸盘
  //    不进候选（沉寂隔断后的买点是新一轮形状，旧砸盘不应压新轮判读）──
  let dumpBlock = null, dump2Block = null;
  {
    const blocks = new Map(); // block -> {firstDt,endDt,firstPx,lastPx,sells,sellBnb}
    for (const t of ticks) {
      if (t.block === null || t.block === undefined) continue;
      let e = blocks.get(t.block);
      if (!e) {
        e = { firstDt: t.dt, endDt: t.dt, firstPx: null, lastPx: null, sells: new Map(), sellBnb: 0 };
        blocks.set(t.block, e);
      }
      if (typeof t.priceBnb === 'number' && t.priceBnb > 0) {
        if (e.firstPx === null) e.firstPx = t.priceBnb;
        e.lastPx = t.priceBnb;
      }
      e.endDt = t.dt;
      if (t.side === 'SELL') {
        e.sellBnb += t.bnb || 0;
        if (t.wallet && !isRouterWallet(t.wallet)) e.sells.set(t.wallet, (e.sells.get(t.wallet) || 0) + (t.bnb || 0));
      }
    }
    const dropOf = (a, b) => (a && b ? +(((b / a) - 1) * 100).toFixed(2) : null);
    // followObs（BP82 承接观察部分和口径）：buy=砸块末行后 (endDt, endDt+60s] 买入
    // 合计（行集=锚窗内，天然截至锚时刻——距砸块 ≥60s 即完整窗分子、<60s 为已见
    // 部分和）；ratio 仅锚末距砸块 ≥10s 才给（<10s 观察窗未启 null 不冒充——现状
    // bit 不变）；secToAnchor/followBuyBnb 恒直供——贴锚砸盘（砸完立刻到买点）
    // 的形状 ratio 恒 null≠无承接证据：已见买入绝对额+距锚秒数让 Jev 可判「贴锚
    // 砸盘无人接」（BP82 贴锚臂判读原料，题面四腿④承接腿）
    // BP85 同块闪进闪出剔除（案源「幕后」0x6957ace8…7777，bt-v147-af1-36h-win1012）：
    // followObs 原纯时间窗 (endDt, endDt+60] 会把「同钱包同块先买后卖」的套利/对倒单
    // 计入承接——案值 0x5e08f9e3 砸后同块 6.198e-9 买 0.3191 → 同块 5.554e-9 卖回
    // 0.3096（净吸筹 ≈0.01），占 followBuy 0.4633 的 69%，把贴锚已见承接 34.5% 恰好
    // 抬过 30% 参考线 → Jev 判「承接形成」不落 malicious_dump，买入后 79s 断流止损。
    // 与 CD400 块序口径同向对齐（同块买≠承接；CD400 靠「block 严格更大」天然剔同块、
    // 且多块取承接最小者躲开闪进闪出块）：同钱包同块内存在卖出行的买入不计承接
    // （块内往返不是吸筹，无序匹配——先卖后买同剔；方向=少算承接更严，宁拦不冒充）。
    // 同块不同钱包互不影响；钱包在别的块卖出、后续块买入（回补）照计──
    const blockWalletSold = new Set();
    for (const t of ticks) {
      if (t.side !== 'SELL' || t.block === null || t.block === undefined) continue;
      if (t.wallet === null || t.wallet === undefined) continue;
      blockWalletSold.add(`${t.block}\u0000${t.wallet}`);
    }
    const followObs = (endDt, sellBnb) => {
      if (tEnd === null || endDt === null || endDt === undefined) return { buyBnb: null, ratio: null, sec: null };
      let buy = 0;
      for (const t of ticks) {
        if (t.side !== 'BUY' || t.dt === null || t.dt === undefined) continue;
        if (t.block != null && t.wallet != null
          && blockWalletSold.has(`${t.block}\u0000${t.wallet}`)) continue;  // BP85 同块闪进闪出
        if (t.dt > endDt && t.dt <= endDt + BP_DUMP_FOLLOW_SEC) buy += t.bnb || 0;
      }
      const ratio = tEnd - endDt >= BP_DUMP_FOLLOW_MIN_OBS_SEC && sellBnb > 0
        ? +(buy / sellBnb).toFixed(3) : null;
      return { buyBnb: +buy.toFixed(4), ratio, sec: +(tEnd - endDt).toFixed(1) };
    };
    const mkDump = (block, block2, sellBnb, dropPct, sells, firstDt, endDt) => {
      const fo = followObs(endDt, sellBnb);
      return {
        block, block2, sellBnb: +sellBnb.toFixed(4), dropPct,
        sellers: sells.size,
        topSellerPct: sellBnb > 0
          ? +((Math.max(0, ...sells.values()) / sellBnb) * 100).toFixed(1)
          : null,
        dt: firstDt, endDt,
        followBuyRatio: fo.ratio,
        followBuyBnb: fo.buyBnb,
        secToAnchor: fo.sec,
      };
    };
    // BP88 时间隔断（2026-11-21）：砸块末行距窗末 ≥BP_DUMP_MAX_SEC_TO_ANCHOR = 上一轮
    // 旧砸盘不进候选（限窗内取卖额最大者=递补语义）；tEnd 缺失不过滤（旧行为容缺）。
    const dumpStale = (endDt) => tEnd !== null && endDt !== null && endDt !== undefined
      && (tEnd - endDt) >= BP_DUMP_MAX_SEC_TO_ANCHOR;
    let best1 = null, best1Bnb = -1;
    for (const [block, e] of blocks) {
      const d = dropOf(e.firstPx, e.lastPx);
      if (d === null || d > -BP_DUMP_MIN_DROP_PCT) continue;
      if (e.sellBnb < BP_DUMP_MIN_SELL_BNB) continue;
      if (dumpStale(e.endDt)) continue;
      if (e.sellBnb > best1Bnb) {
        best1Bnb = e.sellBnb;
        best1 = mkDump(block, null, e.sellBnb, d, e.sells, e.firstDt, e.endDt);
      }
    }
    dumpBlock = best1;
    let best2 = null, best2Bnb = -1;
    for (const [b1, e1] of blocks) {
      const e2 = blocks.get(b1 + 1);
      if (!e2) continue;
      const sellBnb = e1.sellBnb + e2.sellBnb;
      const d = dropOf(e1.firstPx, e2.lastPx);
      if (d === null || d > -BP_DUMP_MIN_DROP_PCT) continue;
      if (sellBnb < BP_DUMP_MIN_SELL_BNB) continue;
      if (dumpStale(e2.endDt)) continue;
      if (sellBnb > best2Bnb) {
        best2Bnb = sellBnb;
        const merged = new Map(e1.sells);
        for (const [w, v] of e2.sells) merged.set(w, (merged.get(w) || 0) + v);
        best2 = mkDump(b1, b1 + 1, sellBnb, d, merged, e1.firstDt, e2.endDt);
      }
    }
    dump2Block = best2;
  }

  // ── BP79 买期/卖期分界（phaseSplit）：⑨先买后卖一波流直供行原料。用户语义
  //    （2026-11-12 bt-v104 R1 裁定）：「买入之前基本上只有买没有卖，买入的
  //    时候刚好是卖开始了；这种盘本质就是没有对倒换手（至少暂时尚未出现明显
  //    的对倒换手），不符合我们的交易理念」。分界点=窗口内链上真序首笔像样卖
  //    （卖尘门 0.01——bots 探路级碎卖不算卖期启动，防单笔尘卖打断轴致⑨漏判
  //    误放）；首卖前买侧尘门 0.05（GNusmas 尾段 0.039/笔尘级买被当买期延续的
  //    误判源）。postBundled=首卖后最大同块买入合计（≥2 笔 BUY 同块、剔路由
  //    ——bundledBlock 同款口径限首卖后段：尾段捆绑=组织性分仓非换手承接，防
  //    被读成「对倒换手在场」）。null=窗口零像样卖（无卖期可分，⑨轴不适用——
  //    死盘归 activity low 域，宁缺不冒充）或行 <4。代码只组事实，判读归题面⑨桶。
  let phaseSplit = null;
  {
    const BUY_DUST = BP_PHASE_BUY_DUST_BNB, SELL_DUST = BP_PHASE_SELL_DUST_BNB;
    if (ticks.length >= 4) {
      let firstSellIdx = -1;
      for (let i = 0; i < ticks.length; i++) {
        const t = ticks[i];
        if (t.side === 'SELL' && (t.bnb || 0) >= SELL_DUST) { firstSellIdx = i; break; }
      }
      if (firstSellIdx >= 0) {
        const firstSell = ticks[firstSellIdx];
        let preBuyBnb = 0, preBuyN = 0, preDustBuyN = 0, preDustSellN = 0;
        let postBuyBnb = 0, postBuyN = 0, postSellBnb = 0, postSellN = 0;
        for (let i = 0; i < ticks.length; i++) {
          const t = ticks[i];
          const bnb = t.bnb || 0;
          if (t.side === 'BUY') {
            if (bnb >= BUY_DUST) {
              if (i < firstSellIdx) { preBuyBnb += bnb; preBuyN++; }
              else { postBuyBnb += bnb; postBuyN++; }
            } else if (i < firstSellIdx) preDustBuyN++;
          } else if (i >= firstSellIdx) {
            postSellBnb += bnb; postSellN++;
          } else preDustSellN++;
        }
        const pbb = new Map(); // 首卖后同块买入合计（组织性分仓识别）
        for (let i = firstSellIdx; i < ticks.length; i++) {
          const t = ticks[i];
          if (t.side !== 'BUY' || t.block === null || t.block === undefined) continue;
          if (!t.wallet || isRouterWallet(t.wallet)) continue;
          const e = pbb.get(t.block) || { n: 0, buyBnb: 0 };
          e.n++; e.buyBnb += t.bnb || 0;
          pbb.set(t.block, e);
        }
        let postBundledBlock = null;
        for (const [block, e] of pbb) {
          if (e.n >= 2 && (!postBundledBlock || e.buyBnb > postBundledBlock.buyBnb)) {
            postBundledBlock = { block, n: e.n, buyBnb: +e.buyBnb.toFixed(4) };
          }
        }
        const totalSubBuy = preBuyBnb + postBuyBnb;
        phaseSplit = {
          firstSellDt: firstSell.dt,
          secSinceFirstSell: (tEnd !== null && firstSell.dt !== null && firstSell.dt !== undefined)
            ? tEnd - firstSell.dt : null,
          preBuyBnb: +preBuyBnb.toFixed(4), preBuyN, preDustBuyN, preDustSellN,
          preBuySharePct: totalSubBuy > 0 ? +((preBuyBnb / totalSubBuy) * 100).toFixed(1) : null,
          postBuyBnb: +postBuyBnb.toFixed(4), postBuyN,
          postSellBnb: +postSellBnb.toFixed(4), postSellN,
          postBundledBlock,
        };
      }
    }
  }

  // ── 卖压族（token 域；token_amount 任一行缺失 → 全族 null fail-closed）──
  const tokMissing = ticks.some((t) => t.tok === null || t.tok === undefined);
  let bigHolderSellBnb60 = null, exitSellerCount60 = null, bigHolderSellerMinBuyRatio60 = null;
  if (!tokMissing) {
    // 全窗正净 token 持仓 top N（剔伪钱包）
    const netTok = new Map();
    for (const t of ticks) {
      if (!t.wallet || isRouterWallet(t.wallet)) continue;
      const e = netTok.get(t.wallet) || 0;
      netTok.set(t.wallet, e + (t.side === 'BUY' ? (t.tok || 0) : -(t.tok || 0)));
    }
    const posSorted = [...netTok.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    if (posSorted.length > 0) {
      const topSet = new Set(posSorted.slice(0, BP_TOP_HOLDER_N).map(([w]) => w));
      let s = 0;
      for (const t of ticks) {
        if (t.side !== 'SELL' || !bpInWin(t, tEnd, 60)) continue;
        if (t.wallet && topSet.has(t.wallet)) s += t.bnb || 0;
      }
      bigHolderSellBnb60 = +s.toFixed(4);
      // T230/FP45 换手自证键：top5 每个 60s 窗卖出（>尘线）钱包的 窗内买入/卖出比 最小值
      // （null=top5 无窗内卖出者；0=存在纯卖方=老庄离场形状）。豁免判据=min ≥ 1
      // （每个卖出大户都是窗内净买入者——先买后卖留仓的换手/止盈，非离场砸盘）。
      const wb = new Map(), ws = new Map();
      for (const t of ticks) {
        if (!bpInWin(t, tEnd, 60)) continue;
        if (!t.wallet || !topSet.has(t.wallet)) continue;
        if (t.side === 'BUY') wb.set(t.wallet, (wb.get(t.wallet) || 0) + (t.bnb || 0));
        else ws.set(t.wallet, (ws.get(t.wallet) || 0) + (t.bnb || 0));
      }
      let minRatio = null;
      for (const [w, sv] of ws) {
        if (sv <= BP_TURNOVER_SELL_DUST_BNB) continue;
        const bv = wb.get(w) || 0;
        const r = sv > 0 ? bv / sv : 0;
        if (minRatio === null || r < minRatio) minRatio = r;
      }
      bigHolderSellerMinBuyRatio60 = minRatio === null ? null : +minRatio.toFixed(4);
    }
    // 清仓式卖出：近 60s 有卖出 ∧ 全窗净持仓 ≤0 的钱包数（含零买入纯卖方）
    const exited = new Set();
    for (const t of ticks) {
      if (t.side !== 'SELL' || !bpInWin(t, tEnd, 60)) continue;
      if (!t.wallet || isRouterWallet(t.wallet)) continue;
      const net = netTok.get(t.wallet) || 0;
      if (net <= 0) exited.add(t.wallet);
    }
    exitSellerCount60 = exited.size;
  }

  // ── 市值位置族（BP2/T117 2026-11-05）：priceArc × tokenMeta.totalSupply
  // snapshot 自算（引擎/runner 单点同源，as-of 窗自洽——BP 窗=拉数窗，短龄票
  // ≈全史、长票=窗口内位置）；totalSupply 缺失 → 全族 null fail-closed
  //（FA mcapFromPeakPct 同向纪律——市值锚无 supply 不冒充）──
  const supply = snapshot.tokenMeta && Number(snapshot.tokenMeta.totalSupply) > 0
    ? Number(snapshot.tokenMeta.totalSupply) : null;
  let mcapBnb = null, mcapPeakBnb = null, mcapFromPeakPct = null;
  if (arc && supply !== null && arc.last > 0 && arc.ath > 0) {
    mcapBnb = +(arc.last * supply).toFixed(2);
    mcapPeakBnb = +(arc.ath * supply).toFixed(2);
    mcapFromPeakPct = +((1 - arc.last / arc.ath) * 100).toFixed(2);
  }

  // ── holder 流向族（BP2/T117）：holdersNow=全窗末正净持仓钱包数（剔伪钱包）；
  // holdersDelta60=末点与 60s 前同口径计数之差（两遍重放：净持仓=Σ买−Σ卖
  // 求和交换律与序无关，pass1 只取 dt≤tEnd−60 行/pass2 全行——dt 缺失行末点
  // 计入、时点计数排除）；token_amount 任一行缺失 → 全族 null fail-closed
  //（与卖压族同一 tokMissing 纪律）──
  let holdersNow = null, holdersDelta60 = null;
  if (!tokMissing) {
    const holdersAt = (untilDt) => {
      const net = new Map();
      for (const t of ticks) {
        if (untilDt !== null && (t.dt === null || t.dt === undefined || t.dt > untilDt)) continue;
        if (!t.wallet || isRouterWallet(t.wallet)) continue;
        net.set(t.wallet, (net.get(t.wallet) || 0) + (t.side === 'BUY' ? (t.tok || 0) : -(t.tok || 0)));
      }
      let n = 0;
      for (const v of net.values()) if (v > 0) n++;
      return n;
    };
    holdersNow = holdersAt(null);
    if (tEnd !== null) holdersDelta60 = holdersNow - holdersAt(tEnd - 60);
  }

  // ── 发行价位置族（BP5/绝对价格高低维度锚）——锚=平台 curve 初始价（2026-11-08
  // 发行价口径修正：four.meme 主流档 P₀=4.496173469e-9 / flap BNB 盘主力档
  // 5.546e-9 常量，用户裁定「主流档即可」；出处与全档实证=launch-price.js 头注）。
  // 常量平台锚**恒有效不依赖 launchCovered**（锚窗截窗的长票/首行远离创建点照样有
  // 真发行价——旧口径「首笔成交价」对首单滑点/高价模板票的结构性失真就此消除）；
  // quote 盘（flap 非 BNB 计价）2026-11-09 起同 FL 常量（实证 11/11 首 tick=1.00x）；
  // gang/未知平台=null 走旧口径=launchCovered 门下
  // 的全数组首个可靠价（非 outlier/price>0 最早行，链上真序 rel[0]）；出生覆盖
  // 判据=数组最早 dt ≤ BP_LAUNCH_COVER_TOL（首行贴近创建点=数组含出生段；锚窗
  // 截窗的长票不覆盖 → 全族 null fail-closed 截窗不冒充发行价）；launchCovered
  // 键两口径下照落（观测：窗口是否覆盖出生段）；
  // currentVsLaunchPct=末可靠价较发行价 %（可破发为负）；athVsLaunchPct=锚窗最高
  // 可靠价（arc.ath）较发行价 %（BP39/案号 BP34「开盘拉得过高」直接度量锚——Jev
  // 结构性组合不了 currentVsLaunch+currentVsAth 两数，直供；launchCovered 域内
  // arc.ath≤0 时 null fail-closed）；minVsLaunchPct=锚窗**涨起后最低**可靠价较发行价 %
  //（BP43 restart 重启盘「涨起来→又跌回 almost_launch」往返轨迹直供锚——**涨起后**
  // 而非整窗最低：launchCovered 窗含出生段，整窗最低恒=发行价本身 → ≤+10 恒真=判据腿
  // 结构性失效；涨起后段=**首个突破 almost_launch 上界（>+10%，严格大于——+10 恰在
  // almost_launch 桶界内不算离开）的可靠价之后**的全段；BP44（案号 BP39）锚定义修正：
  // BP43 首版「首个最高价之后」对「回落→重新拉起创新高」的重启形状结构性失明——ATH
  // 被新一轮拉起推到锚窗末位 → 峰后段空 → null 不冒充 → 判据腿材料缺席（bt-s01
  // 0x28ad2c7d 对拍 0/9 实证：07:15:41 回到 almost_launch 后 07:16 重新拉起创新高，锚 null，
  // Jev 看不到「回到过」证据判④）；涨起后定义下创新高不遮蔽回落（突破点之后的最低
  // 覆盖全部回落段）；从未 >+10%（整窗都在 almost_launch 内没离开过）或突破点即末位
  // （刚离开无回落证据）→ null 不冒充；Jev 组合不了涨起后最低与发行价两数故直供；
  // BP 侧 rel 自算零 CD 改动；破发为负）──
  let launchPriceBnb = null, currentVsLaunchPct = null, launchCovered = null, athVsLaunchPct = null;
  let minVsLaunchPct = null, curVsMinGapPct = null;
  // T145「经历过破发」历史事实锚·**锚窗版**（FP16 深破豁免/CD412 破发豁免腿消费，
  // 2026-11-18）：FA 同名键（G1 消费）是全史滚动口径，而 FP 门 snapshot 不合并
  // FA 因子——此前 buyDerived 恒无此键=CD412 豁免腿自立法读恒 undefined 静默失效
  // （方向=更拦安全但违背立法意图，CD405 案「投影链五点教训」同族）。分子=锚窗
  // 全量最低可靠价（截窗长票窗内 min ≥ 全史 min=只偏高不冒充，T134 同约定）；
  // 分母=min(平台常量, 首笔买入可靠价)——刻意不含滚动最低（分子已是最低，分母
  // 再含则 ≤0 恒真废门，T142 同款）；截窗长票首买不在窗内 → 分母退化为常量；
  // 无常量平台/无可靠价 → null（豁免证据缺席不豁免）
  let launchMinVsFloorPct = null;
  // BP63（KOL 研究 2026-11-12）：famous 入场价锚=**未做 T134 滚动地板**的
  // 票自身首可靠价（研究口径 GMGN launch=首 tick 价）——二修（2026-11-12 对拍实证）：
  // 首版常量优先被 182 探针反证——六票首 tick 全部高开 +12~41%（常量 4.496e-9 上的
  // 开盘 bot 抢筹溢价，小四首 tick +30.1%）→ KOL「首价买入」被伪算 +30~69% → 全员
  // lowEntryN=0 臂失明；研究「低价 ≤+15%」的标定基准=票自身首 tick（KOL 拿到该票
  // 生命周期的最低可得价=区间底部，判别力实证来源），翻转优先级=launchCovered 首可靠价
  // 优先、常量仅在窗口未覆盖出生段时 fallback（fallback 高估方向=宁漏不误伤）。
  // 滚动地板锚仍刻意不用（砸落段拖低锚同样抬高 entryVs）；锚不可得 → entryVs null
  // fail-closed 宁漏不冒充
  let famousEntryLaunchBnb = null;
  if (rel.length >= 1) {
    const firstDt = dts.length ? Math.min(...dts) : null;
    launchCovered = tEnd !== null && firstDt !== null && firstDt <= BP_LAUNCH_COVER_TOL;
    // 常量锚解析：platform 缺席（旧夹具/旧档）或 gang/未知 → null=旧口径 bit 不变；
    // quote 判定=rows 行 quote_token（flap collector write 行级标记，2026-11-09 起
    // quote 盘同 FL 常量不再分流，传参保留）
    const quoteToken = ticks.some((t) => t.quote) ? 'quote' : null;
    // 每票真实发行价 P₀ 优先（tokenMeta.launchPriceBnb，回填/回测注入），缺席回落平台常量
    const perTokenP0 = (snapshot.tokenMeta && snapshot.tokenMeta.launchPriceBnb > 0)
      ? snapshot.tokenMeta.launchPriceBnb : null;
    const constLaunch = perTokenP0 !== null
      ? perTokenP0
      : resolveLaunchPriceBnb(
        snapshot.tokenMeta ? snapshot.tokenMeta.platform : null, quoteToken);
    if (launchCovered && rel[0].priceBnb > 0) {
      famousEntryLaunchBnb = rel[0].priceBnb; // BP63 二修：研究口径=票自身首可靠价（原值精度，toFixed(10) 对 e-9 量级只留 1 位有效数字不可用——同 toFixed 磨常量锚事故反证）
    } else if (constLaunch !== null) {
      famousEntryLaunchBnb = constLaunch; // fallback：窗口未覆盖出生段（高估方向=宁漏）
    }
    // 常量锚保原值精度（4.496173469e-9 量级 toFixed(10) 只剩 1 位有效数字不可磨）；
    // 旧口径锚保 toFixed(10) bit 不变
    let launchAnchor = null;
    if (constLaunch !== null) {
      // T130 地板补丁（2026-11-09，67ad68e0/6efa11ce 低开票案）：首笔买入可靠价低于
      // 平台常量时地板改为首买价（launch 锚=min(常量, 首买价)，floorLaunchPriceBnb）。
      // **T134 滚动地板（2026-11-11 v100 族一 9/9 案，用户方案三「出现价格更低以其
      // 为准」）**：地板原料从「窗内首笔 BUY」推广为「锚窗 rel 全量最低可靠价」——
      // 族一案主体=首买后运行期跌出新低而锚不动（idx2 -29.3%/idx192 -31.7%）；
      // sell 低价同样是真实成交价（不限 BUY）；launchCovered 门随之退役（min 是窗内
      // 因果统计量：截窗长票窗内 min ≥ 全局 min 恒成立=锚只会偏高不冒充低锚，
      // as-of 因果天然干净；旧 launchCovered 保护针对 write-once「首买」冒充，对
      // min 语义无意义）。与 FA `_minRelPriceBnb`/CD waveTicksAll min 三点同源。
      let minRel = 0;
      for (const t of rel) {
        if (t.priceBnb > 0 && (minRel === 0 || t.priceBnb < minRel)) minRel = t.priceBnb;
      }
      launchAnchor = floorLaunchPriceBnb(constLaunch, minRel); // 常量平台锚恒有效（不看 launchCovered）
      // T145 锚窗版：首笔 BUY 可靠价缺席（截窗长票）→ floor 退化为常量（floorLaunchPriceBnb 0 参透传）
      let firstBuyRel = 0;
      for (const t of ticks) {
        if (t.side === 'BUY' && !t.outlier && t.priceBnb > 0) { firstBuyRel = t.priceBnb; break; }
      }
      const floorAnchor = floorLaunchPriceBnb(constLaunch, firstBuyRel);
      if (floorAnchor > 0 && minRel > 0) {
        launchMinVsFloorPct = +((100 * (minRel / floorAnchor - 1)).toFixed(2));
      }
    } else if (launchCovered && rel[0].priceBnb > 0) {
      launchAnchor = +rel[0].priceBnb.toFixed(10); // 旧口径：覆盖出生段时的首可靠价
    }
    if (launchAnchor !== null && arc && arc.last > 0) {
      launchPriceBnb = launchAnchor;
      currentVsLaunchPct = +(((arc.last / launchPriceBnb) - 1) * 100).toFixed(1);
      if (arc.ath > 0) athVsLaunchPct = +(((arc.ath / launchPriceBnb) - 1) * 100).toFixed(1);
      // 涨起后最低：首个突破 almost_launch 上界（严格 > 1.1×发行价）的可靠价起
      //（含离开那一笔——突破点本身必然 >+10 不影响「≤+10」判定）全段的最低——
      // 多轮回落/再拉起全覆盖（ATH 位置无关）；从未突破（整窗未离开 almost_launch）
      // 或突破点为末位（刚离开无后续）→ null 不冒充「回到过」；
      // 2026-11-09 用户裁定 almost 上界 20→10「基本再次归零」——1.2→1.1 同步
      const exitThreshold = launchPriceBnb * 1.1;
      let exitIdx = -1;
      for (let i = 0; i < rel.length; i++) {
        if (rel[i].priceBnb > exitThreshold) { exitIdx = i; break; }
      }
      if (exitIdx >= 0 && exitIdx < rel.length - 1) {
        let minRel = rel[exitIdx].priceBnb;
        for (let i = exitIdx + 1; i < rel.length; i++) if (rel[i].priceBnb < minRel) minRel = rel[i].priceBnb;
        if (minRel > 0) minVsLaunchPct = +(((minRel / launchPriceBnb) - 1) * 100).toFixed(1);
      }
      // BP58 点位性质：现价距涨起后最低的差值（curVs−minVs，pp）——「正在创新低 /
      // 已从低点回升」直接度量锚（Jev 结构性组合不了两数差，直供）；minVs null
      //（从未离开 almost_launch/刚离开无回落）→ null 不冒充
      if (minVsLaunchPct !== null) curVsMinGapPct = +(currentVsLaunchPct - minVsLaunchPct).toFixed(1);
    }
  }

  // ── 活跃度锚族透传（BP13/案号 BP12：CD activity_level 七要素判法搬运——数值在
  // cheat-snapshot 单点计算（D3.49/D3.55/D3.59/D3.61 演进产物）BP 不重算照抄；
  // BP 锚窗=买入点位之前的窗口（锚=买点信号时刻），临近段 nearSeg=锚窗末端
  // 30s=买点前最后 30 秒——「活跃度检测倾向于买点之前」的判读原料全在此族；
  // dt 缺失全族 null（cheat 同款绝不冒充）；spanSec/tickCount=D3.55 开盘极早窗
  // 反锚两原料（窗 <60s 且笔 <30 双腿）──
  const cd = snapshot.derived || {};

  // ── 锚前尾段三键（BP28 案四改：S053 三段形状 state 时序盲区）——nearSeg 30s
  // 段 totals 无时序：「中段静默占比 54.5% + 段内最大间隔 24s」整体呈现为临近
  // 死寂，锚前最后数秒的集中涌入被段 totals 稀释、Jev 结构性看不到（BP30 纯
  // 题面三段形状句三连跑稳定 low 0.58/0.54/0.61 证实救不动——判读锚定「买点
  // 时刻即时状态」却无时序原料可判）。尾段=锚前最后 BP_TAIL_SEC（5s）固定子窗
  // 行数/买笔数/买额，BP 侧自算（CD 层零改动）；末行 dt=tEnd 恒在窗内=尾段最少
  // 1 笔（「0 笔」不存在）——判读看行数与买额：仅末行 1 笔且尘级=锚点即静默边界
  // （买点时刻死寂），多笔大额=涌入波内（双向锚）；dt 缺失全族 null（tEnd null
  // 即 null 绝不冒充）──
  let nearTail5TickN = null, nearTail5BuyN = null, nearTail5BuyBnb = null, nearTail5BuySharePct = null;
  // T195/FP28 尾段 7s 窗买入笔数（早窗启动失败死盘臂腿——5s 窗边界效应：Missy
  // 0x89aa 案值尾 5s 0 笔但 t-6s 三笔真实买力恰在格外、6/7s 窗=3 笔即救出；
  // 7s 取代 5s 一步到位不纠结 6s——真死盘 7s 内也凑不满 3 笔；与 nearTail5 族
  // 并存：5s 族是 BP 题面判读原料（题集不 bump），7s 单键仅供 FP28 消费）
  let nearTail7BuyN = null;
  if (tEnd !== null) {
    let tn7 = 0;
    for (const t of ticks) {
      if (!bpInWin(t, tEnd, 7)) continue;
      if (t.side === 'BUY') tn7++;
    }
    nearTail7BuyN = tn7;
    let tn5 = 0, bn5 = 0, bb5 = 0;
    for (const t of ticks) {
      if (!bpInWin(t, tEnd, BP_TAIL_SEC)) continue;
      tn5++;
      if (t.side === 'BUY') { bn5++; bb5 += t.bnb || 0; }
    }
    nearTail5TickN = tn5;
    nearTail5BuyN = bn5;
    nearTail5BuyBnb = +bb5.toFixed(4);
    // BP41 真庄反锚腿②机械锚：尾段买 ÷ 全窗买 ×100（「与拉升同量级」的占比口径
    // ——拉升进行时=买量仍占全窗流量实质份额；资金口径不滤 outlier 同 openSeg。
    // 有证据零值：tEnd 在场即数值（全窗零买=0），tEnd 缺失才 null 族语义）
    let winBuyBnb = 0;
    for (const t of ticks) if (t.side === 'BUY') winBuyBnb += t.bnb || 0;
    nearTail5BuySharePct = winBuyBnb > 0 ? +((bb5 / winBuyBnb) * 100).toFixed(1) : 0;
  }
  // ── BP72 本地买方在场性三键（尾 10 秒买卖分解）——v100 族二裁定「买入前一段
  // 时间（或者说一批交易），根本没有对倒换手，就是先买入，然后只有卖出（买入
  // 很弱）」：nearTail5 只有买侧，卖侧推进 vs 双边换手 vs 量能枯竭三态判读需要
  // 尾 10s 买卖对照（判例：idx19/idx98/idx175 尾 10s 买 0~0.06B 对卖 0.2~1B
  // =单边出货；c84a 买 0.11~1.9B=双边换手；a813 买 0.03/卖 0.05=枯竭平静）。
  // BP 侧自算（CD394 nearTail10 族是吞吐口径无买卖分解）；tEnd 缺失全族 null。
  let nearTail10BuyN = null, nearTail10BuyBnb = null, nearTail10SellBnb = null;
  if (tEnd !== null) {
    let bn10 = 0, bb10 = 0, sb10 = 0;
    for (const t of ticks) {
      if (!bpInWin(t, tEnd, 10)) continue;
      if (t.side === 'BUY') { bn10++; bb10 += t.bnb || 0; } else sb10 += t.bnb || 0;
    }
    nearTail10BuyN = bn10;
    nearTail10BuyBnb = +bb10.toFixed(4);
    nearTail10SellBnb = +sb10.toFixed(4);
  }
  const activity = {
    spanSec: cd.spanSec ?? null,
    tickCount: cd.tickCount ?? null,
    idlePct: cd.idlePct ?? null,
    buyMedianBnb: cd.buyMedianBnb ?? null,
    throughputBnbPerMin: cd.throughputBnbPerMin ?? null,
    maxDrawdownPct: cd.maxDrawdownPct ?? null,
    nearSegTickN: cd.nearSegTickN ?? null,
    nearSegTicksPerMin: cd.nearSegTicksPerMin ?? null,
    nearSegBuyMedianBnb: cd.nearSegBuyMedianBnb ?? null,
    nearSegBnbPerMin: cd.nearSegBnbPerMin ?? null,
    nearSegMaxGapSec: cd.nearSegMaxGapSec ?? null,
    nearSegBuyN: cd.nearSegBuyN ?? null,
    nearSegSellN: cd.nearSegSellN ?? null,
    // CD394 尾窗键透传（act 题定档主锚判读原料——cheat-snapshot 单点计算，BP 不
    // 重算照抄，与 nearSeg 族同款；短窗票照出=临近段内部趋势判读）
    nearTail10TickN: cd.nearTail10TickN ?? null,
    nearTail10BnbPerMin: cd.nearTail10BnbPerMin ?? null,
    nearPre20BnbPerMin: cd.nearPre20BnbPerMin ?? null,
    nearTail10SellWallets: cd.nearTail10SellWallets ?? null, // CD394 出货臂判读线（末 10s 独立卖侧钱包数）
    actWeightedThroughputBnbPerMin: cd.actWeightedThroughputBnbPerMin ?? null, // D3.73 时间衰减加权活跃分（cheat 题判读原料透传）
    nearPre10GapSec: cd.nearPre10GapSec ?? null, // D3.75 段前静默秒数（cheat act 题密集臂段前背景反锚原料透传）
    nearPre10Wallets: cd.nearPre10Wallets ?? null, // D3.75 段前独立钱包数（同上透传）
    nearTail5TickN,
    nearTail5BuyN,
    nearTail5BuyBnb,
    nearTail5BuySharePct,
    nearTail7BuyN, // T195/FP28 尾段 7s 窗买入笔数（启动失败死盘臂腿）
    // BP72 本地买方在场性（尾 10s 买卖分解，BP 侧自算）
    nearTail10BuyN,
    nearTail10BuyBnb,
    nearTail10SellBnb,
  };

  // ── 筹码结构锚族透传（BP14/案号 BP14：CD famous 控盘+持仓集中判法搬运——
  // BEM Miner 案 0x75d5…7777 用户裁定「全部搬过来直接用于判定」：①famous 控盘
  // （famousDominancePct=famous+跟单正净÷全场正净，CD D3.2 三档切点 50/25；
  // D 通道联立臂原料 followerTop3/groupBuy）②持仓集中分层（CD240 案用户裁定
  // 分层线：持有者 ≥10 单一 >45%/前二 >55%/前三 >70% 任一过线=垄断证据坐实，
  // ≤5=筹码少豁免）③参与/持有分叉（buyersTotal=买过钱包数 vs posHolderCount
  // =正净持有者数——「买过的人不少、拿货的只有两三个」=拉高出货温床直接度量；
  // buyersTotal 为 BP 侧新增计数，其余全部 cheatDerived 同名单点照抄零重算，
  // top1HoldCircPct 自 holdingsProfile[0] 切片派生）──
  const hp = Array.isArray(cd.holdingsProfile) ? cd.holdingsProfile : [];
  const buyersTotal = (snapshot.wallets || []).reduce((n, e) => n + ((e.buyN || 0) > 0 ? 1 : 0), 0);
  const chip = {
    famousDominancePct: cd.famousDominancePct ?? null,
    famousFollowerTop3Pct: cd.famousFollowerTop3Pct ?? null,
    famousGroupBuyPct: cd.famousGroupBuyPct ?? null,
    posHolderCount: cd.posHolderCount ?? null,
    top1HoldCircPct: hp.length > 0 ? hp[0].circPct ?? null : null,
    top1Top2HoldCircPct: cd.top1Top2HoldCircPct ?? null,
    top3HoldCircPct: cd.top3HoldCircPct ?? null,
    // T188/FP22 持仓均等度（正净分布 HHI，cheat-snapshot 直切；团伙分仓指纹）
    holderHHI: cd.holderHHI ?? null,
    // FP41 实体口径 HHI（同首买块捆绑钱包合并算 Σ份额²；豁免腿消费）
    holderHHIEntities: cd.holderHHIEntities ?? null,
    // T188 流通腿（在场流通占比=Σ正净÷总量；HHI 臂派发进度条件——低流通救回）
    circSupplyPct: cd.circSupplyPct ?? null,
    sameBlockHoldPct: cd.sameBlockHoldPct ?? null,
    equalBandHoldPct: cd.equalBandHoldPct ?? null,
    buyersTotal,
  };

  // ── T197/FP29 分仓出货残局盘族（锚窗钱包级单点：超卖钱包=卖出远超买入的
  //    curve 外筹码来源账户——transfer 分仓出货在买卖账本上的指纹；wallets
  //    已剔聚合路由伪钱包与 buy∪卖全集同研究口径；oversellBnb=0 有证据零值
  //    =无超卖钱包；wallets 空=证据缺席全 null 容缺不拦〔宁漏不冒充〕）──
  // T235/FP46 沉寂豁免键 oversellSecToAnchor（2026-11-24 用户裁定「洗筹码后
  //   沉寂比较久，可通过买入前的沉寂时间豁免」——案源 神龙犬 0x3beb…7777
  //   FP29 误拦 +960% 毕业票）：超卖户最后一笔卖距锚秒数=洗筹离场→买点间隔
  //   （dt 域：tEnd=锚末 tick dt；超卖户最后卖 tick dt；无超卖户/锚 dt 缺失/
  //   wallets 空=null fail-closed 不豁免——FP33/36/39/42/43/45 惯例）。
  //   198 命中面扫描（182 全 factorCheck 实验去重）：≥55s 豁免面 47 行含 3
  //   mega 赢（3beb +960/7c3ad817 +688/f82b045c +298）+2 中赢（+59/+35），
  //   深跌 5 行多为赢家回撤；<30s 保持拦面大赢率仅 4.7%（贴锚出货=接刀盘）。
  const oversell = (() => {
    const ws = snapshot.wallets || [];
    if (!ws.length) return { oversellBnb: null, oversellerN: null, anchorWalletN: null, oversellSecToAnchor: null };
    let bnb = 0, n = 0;
    const oversellers = [];
    for (const e of ws) {
      if (e.sellBnb >= BP_OVERSELL_WALLET_MIN_BNB && e.sellBnb > e.buyBnb * BP_OVERSELL_BUY_RATIO) { bnb += e.sellBnb; n++; oversellers.push(e.w); }
    }
    let oversellSecToAnchor = null;
    const _ticks = snapshot.ticks || [];
    if (n > 0 && _ticks.length) {
      const tEnd = _ticks[_ticks.length - 1].dt;
      let lastSell = -Infinity;
      for (const t of _ticks) {
        if (t.side === 'SELL' && t.dt !== null && oversellers.includes(t.wallet)) {
          if (t.dt > lastSell) lastSell = t.dt;
        }
      }
      if (tEnd !== null && lastSell !== -Infinity) oversellSecToAnchor = Math.max(0, Math.round(tEnd - lastSell));
    }
    return { oversellBnb: +bnb.toFixed(4), oversellerN: n, anchorWalletN: ws.length, oversellSecToAnchor };
  })();

  // ── T198/FP30 arbBot 持筹垄断族（锚窗钱包级净持仓 × 注入 arbBot 钱包集：
  //    「机器坐着筹码」的存量口径——流量轴看不见买完停止买入的坐庄机器，
  //    0x788fd8a9 流量 11%/持筹 45% 类形状只有本口径可见。wallets 已剔聚合路由
  //    伪钱包（aggregateWallets 同口径）；分母=Σ正净（D3.35 在场流通同域）──
  //    arbBotHoldCircPct = 集净持仓合计（buyTok−sellTok，**可负**：组内机器清仓
  //    离场 → 负值 <30 恒放行=方向安全，卖光的不坐庄）÷ Σ正净 ×100
  //    arbBotHolderN     = 集内正净持有者数（留痕观察）
  //    未注入名单（null/undefined）→ 全 null 容缺不拦〔宁漏不冒充〕；空集 →
  //    0 有证据零值（表空/查询失败 fail-open 臂钝化）；wallets 空/Σ正净 ≤0 → null ──
  const arbHold = (() => {
    if (!arbBotWallets) return { arbBotHoldCircPct: null, arbBotHolderN: null };
    const ws = snapshot.wallets || [];
    if (!ws.length) return { arbBotHoldCircPct: null, arbBotHolderN: null };
    let posTotal = 0, grpNet = 0, grpN = 0;
    for (const e of ws) {
      const net = (e.buyTok || 0) - (e.sellTok || 0);
      if (net > 0) posTotal += net;
      if (arbBotWallets.has(e.w)) { grpNet += net; if (net > 0) grpN++; }
    }
    if (posTotal <= 0) return { arbBotHoldCircPct: null, arbBotHolderN: null };
    return { arbBotHoldCircPct: +((grpNet / posTotal) * 100).toFixed(2), arbBotHolderN: grpN };
  })();

  // ── 开盘段结构族（BP18 盘面分类锚：判「强庄开盘进入 / 开盘狙击衰竭」的直接
  // 度量）：开盘段=dt < 30s；资金口径不滤 outlier；大额线 0.3 BNB 与 BP16 大户
  // 判据同线；截窗未覆盖开盘段（首行 dt > BP_LAUNCH_COVER_TOL 同款判据）全族
  // null 不冒充；窗口 ≤30s 无后段 → late 族 null 无对比语义（开盘段内锚照出——
  // 判「强庄在场」只需开盘段大额单在场，不需后段对照）──
  const openSeg = (() => {
    const firstDtAll = dts.length ? Math.min(...dts) : null;
    if (firstDtAll === null || firstDtAll > BP_LAUNCH_COVER_TOL) {
      return { buyBnb: null, buyN: null, buySharePct: null, bigBuyN: null, bigBuyBnb: null, lateBuyBnb: null, lateTicksPerMin: null };
    }
    let openBuyBnb = 0, openBuyN = 0, bigBuyN = 0, bigBuyBnb = 0;
    let totalBuyBnb = 0, lateBuyBnb = 0, lateN = 0;
    for (const t of ticks) {
      if (t.dt === null || t.dt === undefined) continue;
      const bnb = t.bnb || 0;
      const isBuy = t.side === 'BUY';
      if (isBuy) totalBuyBnb += bnb;
      if (t.dt < BP_OPEN_SEG_SEC) {
        if (isBuy) {
          openBuyBnb += bnb; openBuyN++;
          if (bnb >= BP_OPEN_BIG_BUY_BNB) { bigBuyN++; bigBuyBnb += bnb; }
        }
      } else {
        lateN++;
        if (isBuy) lateBuyBnb += bnb;
      }
    }
    const hasLate = spanSec !== null && spanSec > BP_OPEN_SEG_SEC;
    return {
      buyBnb: +openBuyBnb.toFixed(4),
      buyN: openBuyN,
      buySharePct: totalBuyBnb > 0 ? +((openBuyBnb / totalBuyBnb) * 100).toFixed(1) : null,
      bigBuyN,
      bigBuyBnb: +bigBuyBnb.toFixed(4),
      lateBuyBnb: hasLate ? +lateBuyBnb.toFixed(4) : null,
      lateTicksPerMin: hasLate ? +((lateN / (spanSec - BP_OPEN_SEG_SEC)) * 60).toFixed(2) : null,
    };
  })();

  // ── 首笔买入族（BP69/btv134 复审轮 B 55%/BSI 59% 双案立法：用户裁定「首笔
  // 买入过大加进去」）──首笔买入=锚窗链上真序第一笔 BUY；sharePct=÷锚窗总买
  // ×100（与 openSeg.totalBuyBnb 同口径全 BUY 不滤 outlier）。单笔巨量首买+
  // 其后全尘埃单=开盘一次性组织建仓（B 票 1.92/55%、BSI 2.50/59% 双案源——
  // BSI 首买钱包 t+4~8s 自砸实证同伙）。纯事实：代码只组数不产结论，判读归
  // 题面⑨/③开盘段判读参考线；无 BUY 行全族 null 缺证据不冒充。
  const firstBuy = (() => {
    let fb = null, totalBuyBnb2 = 0;
    for (const t of ticks) {
      if (t.side !== 'BUY') continue;
      const bnb = t.bnb || 0;
      totalBuyBnb2 += bnb;
      if (fb === null) {
        fb = {
          bnb: +bnb.toFixed(4),
          sharePct: null, // 下方统一算
          wallet: t.wallet || null,
          dtSec: t.dt ?? null,
        };
      }
    }
    if (fb === null) return { bnb: null, sharePct: null, wallet: null, dtSec: null };
    fb.sharePct = totalBuyBnb2 > 0 ? +((fb.bnb / totalBuyBnb2) * 100).toFixed(1) : null;
    return fb;
  })();

  // ── famous 痕迹族（BP53 二修/案号 BP61：S053→BP31 state 补行路线）──
  // ③桶收割完臂/退出臂前提「famous 还在场吗」的时序证据直供：名单钱包各自
  // 首买/首卖时刻+买卖额+全窗净持仓。此前 Jev 只有筹码结构行的聚合数（控盘
  // 占比/集团买入占比），[WALLETS] 前列行不标名单身份——在场性无从判定，实测
  // 四票（147d/0432/59f5/米338a）dom 81~100 groupBuy 71~100 全 high 仍判 none
  // （走厚度退出臂归 none），题面判据 BP53/BP57 句不被执行。纯事实：代码只组
  // 时间线不产「收割完」结论（D3.5 同哲学），在场性判读句在题面。
  // null 语义：roster 缺失 → 键整体 null（轴不可评，与 cheatDerived famous 族
  // 同向）；窗内无名单命中 → wallets=[] / inCustodyCount=0（有证据的缺席）。
  // 占比分母=cheatDerived totalBuy/totalSell（与 famousGroupBuyPct 同源口径，
  // 但分子只计 famous 本人不含跟单——跟单者归 followers 轴不冒充 famous 痕迹）。
  // roster 单点装载（famousTraces 与 T166 famBurstWave 共用；注入/缺失语义两族一致）
  const rosterFamous = famousRoster !== undefined ? famousRoster : loadFamousRoster();
  const famousTraces = (() => {
    const rosterFt = rosterFamous;
    if (!rosterFt) return null;
    const fam = new Map();
    for (const t of ticks) {
      if (!t.wallet) continue;
      const w = t.wallet.toLowerCase();
      if (!rosterFt.has(w)) continue;
      const e = fam.get(w) || {
        w, buyBnb: 0, buyN: 0, firstBuyDt: null, firstBuyPriceBnb: null, lastSellDt: null,
        sellBnb: 0, sellN: 0, firstSellDt: null, netBnb: 0,
      };
      const bnb = t.bnb || 0;
      if (t.side === 'BUY') {
        e.buyBnb += bnb; e.buyN++; e.netBnb += bnb;
        if (t.dt !== null && t.dt !== undefined && (e.firstBuyDt === null || t.dt < e.firstBuyDt)) {
          e.firstBuyDt = t.dt;
          // 首买笔自身价（可靠价才记——outlier/零价行不冒充入场价，null fail-closed）
          e.firstBuyPriceBnb = !t.outlier && t.priceBnb !== null && t.priceBnb !== undefined && t.priceBnb > 0
            ? t.priceBnb : null;
        }
      } else {
        e.sellBnb += bnb; e.sellN++; e.netBnb -= bnb;
        if (t.dt !== null && t.dt !== undefined && (e.firstSellDt === null || t.dt < e.firstSellDt)) e.firstSellDt = t.dt;
        if (t.dt !== null && t.dt !== undefined && (e.lastSellDt === null || t.dt > e.lastSellDt)) e.lastSellDt = t.dt;
      }
      fam.set(w, e);
    }
    const wallets = [...fam.values()].sort((a, b) => b.buyBnb - a.buyBnb)
      .map((e) => {
        // BP63（KOL 研究 I 判据/asof-严 题面化）：per-wallet 入场价/持仓时长/速倒三键。
        // entryVsLaunchPct=首买笔价较**未地板**发行价锚 %（锚=常量优先；null fail-closed
        // 宁漏不冒充）；holdSec=首买→末卖时长（无卖/末卖早于首买=砸窗前底仓形状 → null
        // 不冒充）；fastFlip=holdSec ≤60 ∧ 已清仓（netBnb ≤0.005 与 BP79 清仓线同线）
        const entryVsLaunchPct = e.firstBuyPriceBnb !== null && famousEntryLaunchBnb !== null
          ? +(((e.firstBuyPriceBnb / famousEntryLaunchBnb) - 1) * 100).toFixed(1) : null;
        const holdSec = e.firstBuyDt !== null && e.lastSellDt !== null && e.lastSellDt > e.firstBuyDt
          ? e.lastSellDt - e.firstBuyDt : null;
        const netR = +e.netBnb.toFixed(4);
        return {
          ...e,
          buyBnb: +e.buyBnb.toFixed(4), sellBnb: +e.sellBnb.toFixed(4), netBnb: netR,
          entryVsLaunchPct, holdSec, fastFlip: holdSec !== null && holdSec <= 60 && netR <= 0.005,
        };
      });
    const groupBuyBnb = +wallets.reduce((s, e) => s + e.buyBnb, 0).toFixed(4);
    const groupSellBnb = +wallets.reduce((s, e) => s + e.sellBnb, 0).toFixed(4);
    // ── T171/FP11 famous 早窗快闪双支臂原料（bt-v141 거침없이/SI 案）──
    // 群体首买 dt=wallets 首买最早时刻 + 群体首买顺位=全盘 BUY 行序中首个 roster
    // 钱包买笔的序号（「极早入场」双轴：前几秒 ∨ 前几个顺位——用户裁定「就是前几
    // 个顺位，或者前几秒入场」；判据粒度直供=BP61 铁律）；无痕迹钱包/首买全缺 →
    // dt null（前提不成立不触发，与 famous 族容缺同向）；有 famous 但无 BUY 笔
    // （理论不可达——痕迹由买笔产生）rank 兜底 null
    const firstBuyDts = wallets.map((e) => e.firstBuyDt).filter((x) => x !== null && x !== undefined);
    const groupFirstBuyDt = firstBuyDts.length ? Math.min(...firstBuyDts) : null;
    let groupFirstBuyRank = null;
    if (wallets.length > 0) {
      let rank = 0;
      for (const t of ticks) {
        if (t.side !== 'BUY') continue;
        rank++;
        if (t.wallet && rosterFt.has(String(t.wallet).toLowerCase())) { groupFirstBuyRank = rank; break; }
      }
    }
    // ── T200/FP31 famous 即时跟单额（slot 级窄定义，用户裁定口径：同 slot+2）──
    // famous 群体首买 block 起 3 个 slot（block 差 ∈[0,2]≈2.25s）内的**非 famous**
    // 买入合计——归因严格：再远的买入不归因 famous（宽定义〔首买后全窗〕把远端独立
    // 买入错归因：蚊脑 0x…案宽 3.39B 里窄跟单仅 0.002B）。四窗 U 型实证：中等带
    // [0.05,0.2) win 71% 最好（有机热度）、零响应 <0.05 win 20% 与重跟单 ≥0.2
    // win 31% 都差——FP3 thin 豁免腿消费。famous 首买 block 缺失（block 列 null）
    // → null fail-closed（豁免证据缺席不豁免保持拦）。
    let famousFollowBnb = null;
    {
      let famFirstBlock = null;
      for (const t of ticks) {
        if (t.side !== 'BUY' || t.block == null) continue;
        if (!t.wallet || !rosterFt.has(String(t.wallet).toLowerCase())) continue;
        if (famFirstBlock === null || t.block < famFirstBlock) famFirstBlock = t.block;
      }
      if (famFirstBlock !== null) {
        let fb = 0;
        for (const t of ticks) {
          if (t.side !== 'BUY' || t.block == null) continue;
          const dBlk = t.block - famFirstBlock;
          if (dBlk < 0 || dBlk > 2) continue;
          if (t.wallet && rosterFt.has(String(t.wallet).toLowerCase())) continue;
          fb += t.bnb || 0;
        }
        famousFollowBnb = +fb.toFixed(4);
      }
    }
    // ── JG6/FP33 tail_dip 有机盘豁免原料：famous 同块跟单最大钱包数 ──
    // famous 任一买笔所在 block 内「非 famous 独立 BUY 钱包数」的最大值——
    // kroea 反例=4（famous 点火同块带跟买簇）、쿠우타=3、SI/릴테이=2（2026-11-21
    // 金狗 JG-6 案三窗跨验线：≤3 豁免带内、≥4=famous 粉丝团冲量非自然流量）。
    // 与 famousFollowBnb（slot 级金额）刻意不同口径：本键数「人头」不数钱——
    // 跟单簇的形状指纹是同秒多个独立钱包，金额可大可小。roster 缺失 → 不计算
    // （famousTraces 整体 null 同批，豁免证据缺席不豁免保持拦）。
    let famousCohortMaxWallets = null;
    if (rosterFt) {
      const buyWalletsByBlock = new Map();
      for (const t of ticks) {
        if (t.side !== 'BUY' || t.block == null) continue;
        const w = t.wallet && String(t.wallet).toLowerCase();
        if (!w) continue;
        const set = buyWalletsByBlock.get(t.block) || new Set();
        set.add(w); buyWalletsByBlock.set(t.block, set);
      }
      let mx = 0;
      for (const t of ticks) {
        if (t.side !== 'BUY' || t.block == null) continue;
        const w = t.wallet && String(t.wallet).toLowerCase();
        if (!w || !rosterFt.has(w)) continue;
        let cohort = 0;
        for (const x of (buyWalletsByBlock.get(t.block) || new Set())) {
          if (!rosterFt.has(x)) cohort++;
        }
        if (cohort > mx) mx = cohort;
      }
      famousCohortMaxWallets = mx;
    }
    // ── T167/FP10 famous 低价全清冷却臂原料（btv140 BP-T055/T056 案）──
    // 群体末笔卖（**可靠价行**：outlier/零价/dt 缺失跳过——退出价证据不冒充）时刻/价格/
    // 较地板发行价 %（launchPriceBnb=T134 地板锚，与 currentVsLaunchPct 同分母——「低价」
    // 参照系与位置门 40 同线）/距锚秒（「立马接盘」冷却窗判据）。判据粒度直供（BP61
    // 铁律），判定归 FP 因子门 armFamousLowExit；无可靠价卖行/锚缺失 → null fail-closed
    const lastRelSell = (() => {
      let best = null;
      for (const t of ticks) {
        if (t.side !== 'SELL' || !t.wallet) continue;
        if (!rosterFt.has(String(t.wallet).toLowerCase())) continue;
        if (t.outlier || !t.priceBnb || t.priceBnb <= 0) continue;
        if (t.dt === null || t.dt === undefined) continue;
        if (best === null || t.dt > best.dt) best = t;
      }
      return best;
    })();
    const tEndFt = ticks.length ? ticks[ticks.length - 1].dt : null;
    // ── T167b/FP10 famous 破发豁免原料（bt-v143 28ad 案，2026-11-17 用户裁定「famous
    // 买入后破发豁免——破发意味着这个 famous 带来的流量已经基本清场了，之后这一波起来
    // 基本不受影响」，破发锚=盘面跌破 famous 买入价）──群体可靠价买行 BNB 加权平均入场
    // 价 + 群体首买时刻之后盘面可靠价最低（时序限定：首买前的低价不算——低位进场票
    // 不构成「流量清场」证据）。无可靠价买行/首买后无可靠价 → null fail-closed（豁免是
    // 放行方向例外，证据缺失保持拦截宁拦不冒充）；判定归 FP 因子门（破深 ≥20% 豁免）。
    let entryCostSum = 0, entryAmtSum = 0;
    for (const t of ticks) {
      if (t.side !== 'BUY' || !t.wallet) continue;
      if (!rosterFt.has(String(t.wallet).toLowerCase())) continue;
      if (t.outlier || !t.priceBnb || t.priceBnb <= 0) continue;
      entryCostSum += (t.bnb || 0) * t.priceBnb;
      entryAmtSum += t.bnb || 0;
    }
    const groupEntryAvgBnb = entryAmtSum > 0 ? entryCostSum / entryAmtSum : null;
    let postEntryMinBnb = null;
    if (groupFirstBuyDt !== null) {
      for (const t of ticks) {
        if (t.outlier || !t.priceBnb || t.priceBnb <= 0) continue;
        if (t.dt === null || t.dt === undefined || t.dt < groupFirstBuyDt) continue;
        if (postEntryMinBnb === null || t.priceBnb < postEntryMinBnb) postEntryMinBnb = t.priceBnb;
      }
    }
    // ── T167d/FP20 豁免换轨原料（2026-11-19 0x6075 苏琳案二修，用户口径原话
    // 「famous卖出后，最低的在外流通量还剩多少。如果没有多少了，代表抛压彻底
    // 清除，之后的流量算是新一波」）──末卖后在外流通谷值：逐 tick 维护
    // outFloating=Σ(BUY.tok−SELL.tok)（未卖回池筹码总量）与 circ=Σ(BUY.tok)（曲线
    // 累计流出），lastRelSell 起（含同刻）取 outFloating 最小值；发射 pct=谷值÷
    // 谷值时刻 circ×100。谷值小=出清彻底完成过（8baf 0.0%/28ad 2.9% vs
    // 0x6075 10.0%/a035 40.3%，182 十一票面验证 ≤8.5% 四张全正）；tok 缺失行计 0
    // （SELL 缺 tok 不扣=谷值偏高=豁免更难 fail-closed）。无 famous 可靠价卖行/
    // 末卖后零 tick → null 不豁免保持拦（宁拦不冒充）。
    let postSellTroughPct = null;
    if (lastRelSell && !snapshot.capped) { // capped=锚窗 tick>拉数帽中段被裁（慢票）——累计起点失真，null 不豁免保持拦（宁拦不冒充，f63f/a035 重放实证漂移 11.7→2.8/40.3→5.6）
      let fl = 0, ci = 0, trough = null, troughCirc = 0;
      for (const t of ticks) {
        const tk = Number(t.tok) || 0;
        if (t.side === 'BUY') { fl += tk; ci += tk; } else fl -= tk;
        if (t.dt !== null && t.dt !== undefined && t.dt >= lastRelSell.dt && ci > 0) {
          if (trough === null || fl < trough) { trough = fl; troughCirc = ci; }
        }
      }
      if (trough !== null && troughCirc > 0) postSellTroughPct = +((trough / troughCirc) * 100).toFixed(1);
    }
    return {
      wallets,
      lastSellDt: lastRelSell ? lastRelSell.dt : null,
      lastSellPriceBnb: lastRelSell ? lastRelSell.priceBnb : null,
      lastSellVsLaunchPct: lastRelSell && launchPriceBnb !== null && launchPriceBnb > 0
        ? +(((lastRelSell.priceBnb / launchPriceBnb) - 1) * 100).toFixed(1) : null,
      lastSellToAnchorSec: lastRelSell && tEndFt !== null && tEndFt !== undefined ? tEndFt - lastRelSell.dt : null,
      groupBuyBnb,
      groupBuyPct: cd.totalBuyBnb > 0 ? +((groupBuyBnb / cd.totalBuyBnb) * 100).toFixed(1) : null,
      // T200/FP31 famous 即时跟单额（slot 级，同 slot+2——thin 豁免腿消费）
      famousFollowBnb,
      // JG6/FP33 tail_dip 有机盘豁免腿（famous 同块跟单人头 max）
      famousCohortMaxWallets,
      // T167b/FP10 破发豁免直供（上段注释）：加权入场价 + 首买后盘面最低（可靠价域）
      groupEntryAvgBnb, postEntryMinBnb,
      // T167d/FP20 豁免换轨直供：末卖后在外流通谷值%（上段注释）
      postSellTroughPct,
      groupSellBnb,
      groupSellPct: cd.totalSellBnb > 0 ? +((groupSellBnb / cd.totalSellBnb) * 100).toFixed(1) : null,
      groupFirstBuyDt, groupFirstBuyRank,
      netSumBnb: +wallets.reduce((s, e) => s + e.netBnb, 0).toFixed(4),
      // BP70：在场净和=净>0 钱包净额合计（尘埃残仓判读锚——burst 重启盘 famous
      // 在场净额是否尘埃量级；与 netSumBnb（含负钱包）刻意分开，判读归题面③桶）
      presenceNetBnb: +wallets.filter((e) => e.netBnb > 0).reduce((s, e) => s + e.netBnb, 0).toFixed(4),
      inCustodyCount: wallets.filter((e) => e.netBnb > 0).length,
      // BP63（KOL 研究 I 判据题面化——③桶低价抢进速倒臂三要件原料，纯计数无判定词）：
      // lowEntryN=低位入场（首买价较未地板发行价锚 ≤+15% 且合计买入 ≥0.05 BNB 尘门）；
      // fastFlipN=快进快出（首买→末卖 ≤60s 且已清仓）；holdingN=买点在场持有（净 >0.005
      // 与 BP79 活跃在场线同向）——三要件判读（≥1 ∧ 全员速倒 ∧ 在场 0）归题面③桶；
      // fastFlipArmReady=三要件组合布尔（痕迹钱包 >0 ∧ 低位 ≥1 ∧ 在场 0 ∧ 全员速倒）——
      // BP63 三修（2026-11-12 对拍实证：股股嘎嘎/FOUR米米三要件全真 Jev 仍判 none
      // 0.59-0.69，famous 占买仅 7.9~20% 时 Jev 被③桶主判据「占比/绝对额双大」带走
      // ——判据拼装不可靠，state 须直供到判据粒度=BP61 三修同构铁律第三例）；
      // 布尔只覆盖三要件主干，反锚（破发承接/二次进场在场）仍归 Jev
      ...((() => {
        const lowEntryN = wallets.filter((e) => e.entryVsLaunchPct !== null && e.entryVsLaunchPct <= 15
          && e.buyBnb >= 0.05).length;
        const fastFlipN = wallets.filter((e) => e.fastFlip).length;
        const holdingN = wallets.filter((e) => e.netBnb > 0.005).length;
        return {
          lowEntryN, fastFlipN, holdingN,
          fastFlipArmReady: wallets.length > 0 && lowEntryN >= 1 && holdingN === 0
            && fastFlipN === wallets.length,
        };
      })()),
    };
  })();

  // ── T166/FP9 famous 系突发波族（btv140 BP-T048 TYB 0x21bf04d3…7777 案，2026-11-17
  //    用户裁定「burst 是纯 famous 带起来的，这种 burst 得阻挡住」）──
  // 案形：499s 完全静默 → 1 秒内 3 笔完全等额 0.264B（其一=famous roster 0x20ff…e756，
  // 另两笔=同块同额镜像跟单/分仓）+1 笔 0.099 GMGN 路由单 → 拉起 +30%，锚点即波内；
  // cheat 门 A_strong 等额分仓+缓推+尖刺集中 originalGrade=cheat，被 activity_high 豁免
  // 翻 healthy 放行（撑起 act=high 的流量正是 famous 系这 0.891B 自己）→ 止损 −0.036。
  // famous 系全窗在场筹码控制 97.6%/跟单者占正净持 82.8%，但 FP3 famousTraces 分子只计
  // 本人不含跟单（14.7%）→ 全部既有 famous 臂（FP3/FP6/FP8b）对此形状失明。
  // 波=famous 系 vs 散户的**波内**构成直供：波=最后 ≥30s 静默段出口起、行间 gap <5s
  // 连续活跃簇（CD407 burst 流量簇同源口径）；famous 系=roster 本人 ∪ 同块同额
  // （toFixed(4)）≥2 且簇内含 ≥1 famous 的镜像簇成员（链上同时性+等额=跟单/分仓
  // 硬证据，等额判读同 cheat equal_amount_split 哲学）。纯事实：share/首进只组数据，
  // 「这种 burst 要挡住」的判定归 FP 因子门（factor-pre-buy-check armFamousBurstWave）。
  // null 语义：无 ≥30s 静默段（非 burst 语境）→ 整体 null；roster 缺失 → null（轴不可
  // 评，宁漏不冒充）；波买=0 → share null（有波无买，证据缺席）。
  const famBurstWave = (() => {
    if (!rosterFamous) return null;
    let exitIdx = null, stallSec = null;
    for (let i = 1; i < ticks.length; i++) {
      const a = ticks[i - 1].dt, b = ticks[i].dt;
      if (a === null || a === undefined || b === null || b === undefined) continue;
      if (b - a >= BP_FAM_BURST_STALL_SEC) { exitIdx = i; stallSec = b - a; }
    }
    if (exitIdx === null) return null;
    let waveEnd = ticks.length;
    for (let i = exitIdx + 1; i < ticks.length; i++) {
      const a = ticks[i - 1].dt, b = ticks[i].dt;
      if (a === null || a === undefined || b === null || b === undefined) { waveEnd = i; break; }
      if (b - a >= BP_FAM_BURST_TAIL_GAP_SEC) { waveEnd = i; break; }
    }
    const wave = ticks.slice(exitIdx, waveEnd);
    const waveBuys = wave.filter((t) => t.side === 'BUY');
    const waveBuyBnb = waveBuys.reduce((s, t) => s + (t.bnb || 0), 0);
    // 同块同额镜像簇（含 famous 成员才整簇归 famous 系——纯 sybil 等额簇不冒充 famous）
    const byKey = new Map();
    for (const t of waveBuys) {
      if ((t.bnb || 0) < BP_FAM_BURST_MIRROR_DUST_BNB || t.block === null || t.block === undefined) continue;
      const k = `${t.block}|${(t.bnb || 0).toFixed(4)}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(t);
    }
    const mirrorWallets = new Set();
    let mirrorClusters = 0;
    for (const xs of byKey.values()) {
      if (xs.length >= 2 && xs.some((t) => t.wallet && rosterFamous.has(String(t.wallet).toLowerCase()))) {
        mirrorClusters++;
        for (const t of xs) mirrorWallets.add(String(t.wallet).toLowerCase());
      }
    }
    let famSysBnb = 0;
    for (const t of waveBuys) {
      const w = t.wallet ? String(t.wallet).toLowerCase() : '';
      if (rosterFamous.has(w) || mirrorWallets.has(w)) famSysBnb += t.bnb || 0;
    }
    // famous 是波的发动者：roster 钱包全窗首买落在波内（早就在场持仓的 famous 不算
    // ——它只是恰好没卖，波不是它带起来的；首笔=链上真序首见）
    const waveFromDt = wave[0].dt;
    const seenFirstBuy = new Set();
    let famousFirstInWave = false;
    for (const t of ticks) {
      if (t.side !== 'BUY' || !t.wallet) continue;
      const w = String(t.wallet).toLowerCase();
      if (!rosterFamous.has(w) || seenFirstBuy.has(w)) continue;
      seenFirstBuy.add(w);
      if (t.dt !== null && t.dt !== undefined && t.dt >= waveFromDt) famousFirstInWave = true;
    }
    const tEndWave = ticks[ticks.length - 1].dt;
    return {
      stallSec: stallSec !== null ? +stallSec.toFixed(1) : null,
      waveFromDt, waveToDt: wave[wave.length - 1].dt,
      waveRows: wave.length, waveBuyN: waveBuys.length,
      waveBuyBnb: +waveBuyBnb.toFixed(4),
      famSysSharePct: waveBuyBnb > 0 ? +((famSysBnb / waveBuyBnb) * 100).toFixed(1) : null,
      famousFirstInWave, mirrorClusters,
      anchorNearWave: tEndWave !== null && tEndWave !== undefined
        && (tEndWave - wave[wave.length - 1].dt) < BP_FAM_BURST_TAIL_GAP_SEC,
    };
  })();

  // ── T174/FP13 burst 弱波构成三键（2026-11-18 burst 复审立法，用户裁定「落线A」：
  //     波内无 ≥0.15 大户 ∧ 出口前压箱 <1B 的 burst=既无大户认可又无交易沉淀的
  //     空波 → FP 门拒 burst_weak_wave。数据（v141/142/143 59 成交票，净收益 ≤5%
  //     计损基准）：联立命中 16 票账面 +0.012/净胜仅 3、扣 0.2B×5% 手续费滑点磨损
  //     真实经济价值 ≈−0.15 该拦；两轴互补证据非独立风险——单轴命中组均 +0.030~
  //     +0.034（Cashless 3 户 +184%/情书厚压箱 +43%），「或」口径拦 40 票把利润
  //     主力全误伤，刻意联立）。纯事实键不判形状：出口定位=最后 ≥30s 静默段
  //     （famBurstWave 同款）；波窗=[出口,出口+60s]（CD405 同源）；whaleWallets
  //     =波窗 per-wallet 买合计 ≥0.15 的钱包数（0=有证据零值）；preWaveBuyBnb
  //     =出口前锚窗累计买入（压箱额）。无静默段 → 整体 null（非 burst 语境，
  //     FP 臂不拦——宁不拦不冒充）；wallet null 行计量不计人（FA 口径） ──
  const burstWaveQuality = (() => {
    let exitIdx = null;
    for (let i = 1; i < ticks.length; i++) {
      const a = ticks[i - 1].dt, b = ticks[i].dt;
      if (a === null || a === undefined || b === null || b === undefined) continue;
      if (b - a >= BP_FAM_BURST_STALL_SEC) exitIdx = i;
    }
    if (exitIdx === null) return null;
    const exitDt = ticks[exitIdx].dt;
    const winEnd = exitDt + BP_BURST_WAVE_WIN_SEC;
    const perWallet = new Map();
    let waveBuyBnb = 0;
    for (const t of ticks) {
      if (t.dt === null || t.dt === undefined || t.dt < exitDt || t.dt > winEnd) continue;
      if (t.side !== 'BUY') continue;
      const amt = t.bnb || 0;
      waveBuyBnb += amt;
      if (t.wallet) {
        const w = String(t.wallet).toLowerCase();
        perWallet.set(w, (perWallet.get(w) || 0) + amt);
      }
    }
    let whaleWallets = 0;
    let whaleMergedGroups = 0;
    // T174b/FP14 合并口径（2026-11-18 bt-v144 M4GA 0xba5ed45b…e444 案用户裁定：
    // 「burst 中钱包购买是捆绑或者同额，视为一个钱包。这样这个可以豁免无大户」）
    // ——波内**同块捆绑 ∨ 同额**的钱包=同一实体（T172 launchBigBuyBnb 合并同族：
    // 组织性堆单背后是一个买家），并查集聚合后实体金额 ≥0.15 计一个大户；组内
    // 钱包不再单独计（防重复）。M4GA 案=CD420 豁免票（锚后 +730%）被 FP13 首版
    // 「大户 0 户」误拦——frenzy 波由 0.02~0.04 级杂单同块/相邻 slot 堆起，逐户
    // 计数无一大户、合并后单实体 0.3B+。同额组=per-wallet 波窗买合计四位归一
    // （toFixed(4)，T172/FA evenCluster 同款浮点安全口径）全等；合并为放行方向
    // （豁免拒线）——巧合同额散户并组=漏拦非误拦，方向安全。
    {
      // 同块组：波窗 buy 行按 block 聚钱包
      const byBlock = new Map();
      for (const t of ticks) {
        if (t.dt === null || t.dt === undefined || t.dt < exitDt || t.dt > winEnd) continue;
        if (t.side !== 'BUY' || t.block === null || t.block === undefined || !t.wallet) continue;
        const w = String(t.wallet).toLowerCase();
        if (!byBlock.has(t.block)) byBlock.set(t.block, new Set());
        byBlock.get(t.block).add(w);
      }
      // 并查集（波内钱包为节点）
      const parent = new Map();
      for (const w of perWallet.keys()) parent.set(w, w);
      const find = (x) => { let r = x; while (parent.get(r) !== r) r = parent.get(r); let c = x; while (parent.get(c) !== c) { const n = parent.get(c); parent.set(c, r); c = n; } return r; };
      const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
      for (const s of byBlock.values()) {
        const arr = [...s];
        for (let i = 1; i < arr.length; i++) union(arr[0], arr[i]);
      }
      // 同额组：per-wallet 合计四位归一全等（≥2 户）
      const byAmt = new Map();
      for (const [w, b] of perWallet) {
        const k = b.toFixed(4);
        if (!byAmt.has(k)) byAmt.set(k, []);
        byAmt.get(k).push(w);
      }
      for (const arr of byAmt.values()) {
        for (let i = 1; i < arr.length; i++) union(arr[0], arr[i]);
      }
      // 实体聚合：金额=Σ成员 perWallet；whale=实体 ≥0.15；mergedGroups=过线实体中成员 ≥2 的组数
      const entityBnb = new Map(), entityMembers = new Map();
      for (const [w, b] of perWallet) {
        const r = find(w);
        entityBnb.set(r, (entityBnb.get(r) || 0) + b);
        if (!entityMembers.has(r)) entityMembers.set(r, []);
        entityMembers.get(r).push(w);
      }
      for (const [root, b] of entityBnb) {
        if (b >= BP_BURST_WHALE_BNB) {
          whaleWallets++;
          if (entityMembers.get(root).length >= 2) whaleMergedGroups++;
        }
      }
    }
    let preWaveBuyBnb = 0;
    for (const t of ticks) {
      if (t.dt === null || t.dt === undefined) continue;
      if (t.dt >= exitDt) break;
      if (t.side === 'BUY') preWaveBuyBnb += t.bnb || 0;
    }
    return {
      exitDt,
      waveBuyBnb: +waveBuyBnb.toFixed(4),
      waveWallets: perWallet.size,
      whaleWallets,
      whaleMergedGroups,
      preWaveBuyBnb: +preWaveBuyBnb.toFixed(4),
    };
  })();

  // ── T180 首两波大部队×高占比锚（2026-11-18 0x17b09420…7777 案，用户裁定「放到
  //    因子过滤模块」——FA launch 键的 snapshot 镜像，FP 因子门 launch_squad 臂原料）：
  //    waveWallets=首块+首块后 ≤2s 全部块的尘线**首买**钱包数（T150 launchFirstWave
  //    Wallets 镜像）；domPct=「≥5 尘线钱包同块买入」块（raw 逐块**含复购**）的尘线
  //    钱包买入合计 ÷ 出生窗总买入 ×100（T178 launchBuyBundleDominancePct 镜像）。
  //    尘线=窗内每钱包累计买入 ≥0.015（FA holderDustBnb 同线）；wallet=行 sender||
  //    trader（router 归一为 1 不剔除——FA 同口径）；块号缺失行不入块聚（FA null
  //    block 写口同向）。窗=dt ≤90（dt=距创建秒，缺失退化 first_tick 与 FA
  //    firstTickAt 锚同构）；**截窗未覆盖出生段（firstDt>90）→ 整段 null 不评**
  //    （分母截断会虚高 domPct 误拒——宁不拦）；窗内零买 → null；有买无尘线钱包
  //    → waveWallets=0/domPct=0 有证据零值。──
  let launchSquad = null;
  {
    const winRows = ticks.filter((t) => t.dt !== null && t.dt !== undefined && t.dt <= BP_LAUNCH_SQUAD_WIN_SEC);
    const firstDt = winRows.length ? winRows[0].dt : null;
    if (firstDt !== null && firstDt <= BP_LAUNCH_COVER_TOL) {
      const wBuy = new Map();
      const firstBuyBlk = new Map();
      const blkFirstDt = new Map();
      const blkBuys = new Map();
      let winBuyBnb = 0;
      for (const t of winRows) {
        const blk = t.block ?? null;
        if (blk !== null && !blkFirstDt.has(blk)) blkFirstDt.set(blk, t.dt);
        if (t.side !== 'BUY') continue;
        winBuyBnb += t.bnb || 0;
        if (!t.wallet || blk === null) continue;
        wBuy.set(t.wallet, (wBuy.get(t.wallet) || 0) + (t.bnb || 0));
        if (!firstBuyBlk.has(t.wallet)) firstBuyBlk.set(t.wallet, blk);
        let m = blkBuys.get(blk);
        if (!m) { m = new Map(); blkBuys.set(blk, m); }
        m.set(t.wallet, (m.get(t.wallet) || 0) + (t.bnb || 0));
      }
      if (winBuyBnb > 0) {
        const dust = (w) => (wBuy.get(w) || 0) >= BP_LAUNCH_SQUAD_DUST_BNB;
        const fbBlk = winRows[0].block ?? null;
        const fbTs = fbBlk !== null ? blkFirstDt.get(fbBlk) : undefined;
        const waveBlocks = new Set(fbBlk !== null ? [fbBlk] : []);
        if (fbTs !== undefined) {
          for (const [blk, ts] of blkFirstDt) {
            if (blk !== fbBlk && ts - fbTs <= BP_LAUNCH_SQUAD_WAVE_SEC) waveBlocks.add(blk);
          }
        }
        let waveWallets = 0;
        for (const [w, blk] of firstBuyBlk) {
          if (dust(w) && waveBlocks.has(blk)) waveWallets++;
        }
        let squadBlockBnb = 0;
        for (const m of blkBuys.values()) {
          let n = 0, bnb = 0;
          for (const [w, v] of m) if (dust(w)) { n++; bnb += v; }
          if (n >= BP_LAUNCH_SQUAD_BLOCK_WALLETS) squadBlockBnb += bnb;
        }
        launchSquad = {
          waveWallets,
          domPct: +(100 * squadBlockBnb / winBuyBnb).toFixed(1),
        };
      }
    }
  }

  // ── T201 大户推迟锚（ladder v34 G2 自条件串迁入 FP 因子门 big_buy_defer 臂——
  //    T180 同款迁移；FA launchBigBuyBnb/sinceFirstTradeSec 的 snapshot 镜像）：
  //    bigBuyBnb=出生窗（dt≤90，FA firstTickAt+90s 锚同构——dt 缺失退化 first_tick）
  //    每钱包累计买入（≥0.001=FA minTickBnb 尘 tick 不进因子镜像；raw 全量含复购、
  //    不滤 outlier——「前期买入太多」历史事实载体口径）经 T172/T173 同块等额合并
  //    （首买同块四位归一全等 ≥2 钱包组=一个「用户」，指纹尘门 0.01=FA
  //    earlyUniformDustBnb 镜像；组外钱包与合并组各自过 0.19 线=T169）后合计；
  //    sinceFirstTradeSec=锚末−首笔可靠买价时刻（T149 口径镜像；谓词与
  //    launchMinVsFloorPct 的 firstBuyRel 同款 !outlier∧priceBnb>0）；
  //    minVsFloorPct=T145 锚窗版已有键直传（深破豁免腿复用零重算）。
  //    截窗未覆盖出生段（firstDt>90）→ 整段 null 不评（老票 sFT>60 域放行语义
  //    等价——T180 launchSquad 同约定）；窗内零买 → null（fire 必有买，防御形状）。──
  let launchDefer = null;
  {
    const winRows = ticks.filter((t) => t.dt !== null && t.dt !== undefined && t.dt <= BP_LAUNCH_SQUAD_WIN_SEC);
    const firstDt = winRows.length ? winRows[0].dt : null;
    if (firstDt !== null && firstDt <= BP_LAUNCH_COVER_TOL) {
      const wCum = new Map();
      const wFirst = new Map();
      // FP42/JG-32f 豁免腿账本：卖出全量计（净持仓语义）、首买 dt、famous 块结构（尘线后买）
      const wSell = new Map();
      const wFirstDt = new Map();
      const blkBuy = new Map();
      let firstTradeDt = null;
      let exemptWinBuyBnb = 0;
      for (const t of winRows) {
        if (t.wallet && t.side !== 'BUY') wSell.set(t.wallet, (wSell.get(t.wallet) || 0) + (t.bnb || 0));
        if (t.side !== 'BUY' || (t.bnb || 0) < BP_LAUNCH_DEFER_MIN_TICK_BNB) continue;
        if (t.wallet) {
          wCum.set(t.wallet, (wCum.get(t.wallet) || 0) + (t.bnb || 0));
          if (!wFirst.has(t.wallet)) { wFirst.set(t.wallet, { blk: t.block ?? null, bnb: t.bnb || 0 }); wFirstDt.set(t.wallet, t.dt); }
          if (t.block != null) {
            let x = blkBuy.get(t.block);
            if (!x) { x = { bnb: 0, wallets: new Set(), fam: false }; blkBuy.set(t.block, x); }
            x.bnb += t.bnb || 0; x.wallets.add(t.wallet);
            if (rosterFamous && rosterFamous.has(t.wallet)) x.fam = true;
          }
        }
        exemptWinBuyBnb += t.bnb || 0;
        if (firstTradeDt === null && !t.outlier && t.priceBnb > 0) firstTradeDt = t.dt;
      }
      const eqGroups = new Map();
      const grouped = new Set();
      for (const [w, f] of wFirst) {
        if (f.blk === null || f.bnb < BP_LAUNCH_DEFER_UNIFORM_DUST_BNB) continue;
        const k = f.blk + '|' + (Math.round(f.bnb * 1e4) / 1e4);
        let arr = eqGroups.get(k);
        if (!arr) { arr = []; eqGroups.set(k, arr); }
        arr.push(w);
      }
      for (const arr of eqGroups.values()) if (arr.length >= 2) for (const w of arr) grouped.add(w);
      let bigBuyBnb = 0;
      for (const [w, v] of wCum) if (!grouped.has(w) && v >= BP_LAUNCH_DEFER_BIG_BUY_BNB) bigBuyBnb += v;
      for (const arr of eqGroups.values()) {
        if (arr.length < 2) continue;
        let merged = 0;
        for (const w of arr) merged += wCum.get(w) || 0;
        if (merged >= BP_LAUNCH_DEFER_BIG_BUY_BNB) bigBuyBnb += merged;
      }
      // FP42/JG-32f 豁免腿分组：首波=firstDt+10s 前首买且累计买 ≥0.1B；后波=其后 ≥0.1B
      const exemptEarlyCut = firstDt + BP_LAUNCH_DEFER_EXEMPT_FIRST_WAVE_SEC;
      const earlyWs = [], laterWs = [];
      for (const [w, v] of wCum) {
        if (v < BP_LAUNCH_DEFER_EXEMPT_WAVE_BNB) continue;
        const fd = wFirstDt.get(w);
        if (fd === null || fd === undefined) continue;
        (fd <= exemptEarlyCut ? earlyWs : laterWs).push(w);
      }
      launchDefer = {
        bigBuyBnb: +bigBuyBnb.toFixed(4),
        sinceFirstTradeSec: firstTradeDt !== null && tEnd !== null
          ? +((tEnd - firstTradeDt).toFixed(1)) : null,
        minVsFloorPct: launchMinVsFloorPct,
        // FP42/JG-32f 豁免腿三键：firstWaveCleared（首波全清仓 true/false；无首波=null 证据缺席）
        // + laterHolders（后波持有家数）+ famBlockPct（famous 所在块≥2 买钱包买入占比%；
        // roster 缺失=null）。null 语义=豁免证据缺席不豁免保持拦（FP33/FP36/FP39 惯例）。
        firstWaveCleared: (() => {
          if (earlyWs.length < 1) return null;
          return earlyWs.every((w) => (wCum.get(w) || 0) - (wSell.get(w) || 0) <= (wCum.get(w) || 0) * BP_LAUNCH_DEFER_EXEMPT_CLEARED_RATIO);
        })(),
        laterHolders: laterWs.filter((w) => (wCum.get(w) || 0) - (wSell.get(w) || 0) >= (wCum.get(w) || 0) * BP_LAUNCH_DEFER_EXEMPT_HOLD_RATIO).length,
        famBlockPct: rosterFamous && exemptWinBuyBnb > 0
          ? +(100 * [...blkBuy.values()].filter((x) => x.fam && x.wallets.size >= 2).reduce((s, x) => s + x.bnb, 0) / exemptWinBuyBnb).toFixed(1)
          : null,
      };
    }
  }

  return {
    // 时点位置
    tokenAgeSec, spanSec, currentVsAthPct, secSinceAth, madeHigh120,
    // 价格（可靠价口径；BP6 短窗 5/10/30s；BP10 maxChg5=回看速度锚；BP58 跌方向
    // 对称键 maxDn5 + 临近段速度双键——entry_shape 判读原料；BP72 暴跌血缘三键
    // recentDip5*=锚前 30s 最深 5s 段深度/距今/未收复幅度）
    chg5Pct, chg10Pct, chg30Pct, maxChg5Pct, maxDn5Pct, nearMaxUp5Pct, nearMaxDn5Pct,
    recentDip5Pct, recentDip5SecAgo, recentDip5UnrecoveredPct, priceBuckets,
    // 摆动结构族（BP8 圣诞树原料；<2 可靠价全族 null；points/legs=state 渲染原料）
    swingPoints: swing ? swing.points : null,
    swingLegs: swing ? swing.legs : null,
    swingHighCount: swing ? swing.highCount : null,
    swingLowCount: swing ? swing.lowCount : null,
    swingLastDir: swing ? swing.lastDir : null,
    secSinceSwingHigh: swing ? swing.secSinceHigh : null,
    secSinceSwingLow: swing ? swing.secSinceLow : null,
    currentVsSwingHighPct: swing ? swing.vsHighPct : null,
    currentVsSwingLowPct: swing ? swing.vsLowPct : null,
    swingRisePct: swing ? swing.risePct : null,
    swingRiseSec: swing ? swing.riseSec : null,
    swingMaxAmplPct: swing ? swing.maxAmplPct : null,
    // 发行价位置族（BP5：截窗未覆盖出生段 → null 不冒充；launchCovered=覆盖判据观测键；
    // athVsLaunchPct=锚窗最高可靠价较发行价 %，BP39「开盘拉高出货盘」度量锚；
    // minVsLaunchPct=锚窗涨起后最低可靠价较发行价 %，BP43 restart 重启盘轨迹锚——
    // BP44 修正为「首个突破 almost 上界之后」定义（创新高不遮蔽回落）；2026-11-09 上界 20→10））
    launchPriceBnb, currentVsLaunchPct, athVsLaunchPct, minVsLaunchPct, curVsMinGapPct, launchCovered,
    launchMinVsFloorPct,
    // T180 首两波大部队×高占比（{waveWallets,domPct}；截窗不覆盖出生段/窗内零买
    // → null 不评——FP launch_squad 臂原料，见上方注释）
    launchSquad,
    launchDefer,
    // 市值位置族（BP2：supply 缺失全族 null）
    mcapBnb, mcapPeakBnb, mcapFromPeakPct,
    // holder 流向族（BP2：tok 缺失全族 null）
    holdersNow, holdersDelta60,
    // 近窗族（W∈{30,60,120}：buyBnb/sellBnb/buyN/sellN/netBnb/buySharePct/
    // ticksPerMin/buyers/sellers/newBuyers）
    win,
    // 动能族
    top1BuyPct60, top1SellPct60, routerBuyPct60,
    halfTpmEarly, halfTpmLate, rateTrend, burst5In120, bundledBlock,
    // BP77 塞单簇/恶意砸块族（exactEqualBlockMaxWallets 0=无合格簇有证据零值——
    // mapper 塞单门消费；clusters top3=state 渲染原料不进锚；dumpBlock/dump2Block
    // =砸块结构锚，判读线在题面 crash 桶恶意砸盘臂，缺候选=null 不判砸盘）；
    // BP78 totalVolumeBnb=全窗总成交额——mapper malicious_dump 豁免臂消费
    exactEqualBlockMaxWallets, exactEqualBlockClusters, dumpBlock, dump2Block, totalVolumeBnb,
    // 卖压族
    bigHolderSellBnb60, exitSellerCount60, bigHolderSellerMinBuyRatio60,
    // T197/FP29 分仓出货残局盘三键（超卖钱包合计/户数+锚窗独立钱包数——
    // FP 门 oversell_residual 臂原料；判据史与四窗验证见台账 T197）
    oversellBnb: oversell.oversellBnb,
    oversellerN: oversell.oversellerN,
    anchorWalletN: oversell.anchorWalletN,
    oversellSecToAnchor: oversell.oversellSecToAnchor,
    // T198/FP30 arbBot 持筹垄断两键（组净持筹占在场流通%+组内正净持有者数——
    // FP 门 arb_bot_holdings 臂原料；净额可负=机器清仓离场恒放行；判据史与
    // 四窗验证见台账 T198）
    arbBotHoldCircPct: arbHold.arbBotHoldCircPct,
    arbBotHolderN: arbHold.arbBotHolderN,
    // 活跃度锚族透传（BP13：cheatDerived 同名单点照抄——判读归 Jev activity_level 题）
    activity,
    // 筹码结构锚族透传（BP14：famous 控盘+持仓集中分层+参与/持有分叉——famous 判读
    // 归 market_pattern ③独食桶+互斥检查（famous_domination 题已随 BP49 退役）；
    // holder_concentration 题照旧、门桶由 mapper 硬消费）
    chip,
    // 开盘段结构族（BP18 盘面分类锚：首 30s 买入占比/大额单/后段密度——判读归
    // Jev market_pattern 题，strong_backer/retail_pvp 桶判据直接原料）
    openSeg,
    // BP69 首笔买入族（扁平键；firstBuyWallet 只进 state 行不进 mapper 锚）
    firstBuyBnb: firstBuy.bnb,
    firstBuySharePct: firstBuy.sharePct,
    firstBuyDtSec: firstBuy.dtSec,
    firstBuyWallet: firstBuy.wallet,
    // BP79 买期/卖期分界族（⑨先买后卖一波流判读原料：首卖位置/首卖前纯买期/
    // 首卖后买卖结构+捆绑分仓；零像样卖 null=⑨轴不适用不冒充）
    phaseSplit,
    // famous 痕迹族（BP53 二修/案号 BP61：名单钱包时间线+在场性——③桶收割完臂/
    // 退出臂前提的证据行；roster 缺失整体 null）
    famousTraces,
    // T174/FP13 burst 弱波构成三键（FP 门 burst_weak_wave 臂原料；无静默段整体
    // null=非 burst 语境；whaleWallets/preWaveBuyBnb 纯事实，判据线在 FP 侧）
    burstWaveQuality,
    // famous 系突发波族（T166/FP9：burst 纯 famous 带起来的——波内构成直供，
    // 判定归 FP 因子门；无 ≥30s 静默段/roster 缺失 → 整体 null）
    famBurstWave,
  };
}

/**
 * DB 行集 → BuyPointSnapshot（纯函数；rows/tokenMeta/options 口径同
 * buildSnapshotFromRows——见 cheat-snapshot 头注）。options 额外：
 * - signalInfo：{ signalId, createdAt, firePriceBnb, strategyName }——买点信号
 *   溯源（state [ANCHOR] 渲染；runner 透传），可选
 * - cheatBurst：作弊门 burst 判定透传（BP67：{ source, sbw, maxGapSec,
 *   waveBuyBnb, waveWallets, exitVsLaunchPct }——cheat 侧 levels.stallBurstWave==1
 *   时引擎组装；null/缺=无 burst 证据，state 不渲染该行、act 照常判），可选
 * - arbBotWallets：T198/FP30 arbBot 钱包集注入（service 预加载；缺=键 null 容缺）
 * @returns {Object} { tokenMeta, anchor, capped, dtBase, ticks, wallets,
 *   cheatDerived, buyDerived, signalInfo, cheatBurst }——cheatDerived=cheat 快照
 *   derived 原样（背景事实不重算）；buyDerived=computeBuyPointDerived 产物
 */
function buildBuyPointSnapshot(rows, tokenMeta, options = {}) {
  const base = buildSnapshotFromRows(rows, tokenMeta, options);
  return {
    tokenMeta: base.tokenMeta,
    anchor: base.anchor,
    capped: base.capped,
    dtBase: base.dtBase,
    ticks: base.ticks,
    wallets: base.wallets,
    cheatDerived: base.derived,
    buyDerived: computeBuyPointDerived(base, options.famousRoster, options.arbBotWallets),
    signalInfo: options.signalInfo || null,
    cheatBurst: options.cheatBurst || null,
  };
}

module.exports = {
  buildBuyPointSnapshot,
  computeBuyPointDerived,
  bpTEndOf,
  bpInWin,
  BP_WINDOWS,
  BP_TOP_HOLDER_N,
  BP_BURST_SEC,
  BP_PRICE_BUCKETS,
  BP_SWING_THRESHOLD_PCT,
  BP_OPEN_SEG_SEC,
  BP_OPEN_BIG_BUY_BNB,
  BP_TAIL_SEC,
  BP_PHASE_BUY_DUST_BNB,
  BP_PHASE_SELL_DUST_BNB,
  BP_BURST_WAVE_WIN_SEC,
  BP_BURST_WHALE_BNB,
  detectSwings,
};
