/**
 * 发行价常量（2026-11-08 合约实证 + 用户裁定「fourmeme 使用主流档即可，flap 也是
 * 使用主力档即可」）——currentVsLaunchPct 族（BP 位置门/黄金点、CD reset 截窗、FA
 * 因子、ladder 价格门）的分母从「锚窗首可靠价」换为平台 curve 初始价常量。
 *
 * ## 实证出处（全档调研详见 memory/launch-price-curve-constants.md 与 T 台账本案）
 * - four.meme：模板制曲线（TokenManager2 0x5c95…762b `_tokenInfos(token)` 可链上直读
 *   per-token K/maxRaising）；143 档横跨 ~700 倍（初始市值 4.5→3194 BNB），但**主流档
 *   maxRaising=14.1（raw 14100000000000000000）/ K=5185963595112328765205010321 占当前
 *   活跃票绝大多数**。主流档 P₀=零成交票（funds=0）链上 lastPrice 直读原值
 *   **4496173469 wei = 4.496173469e-9 BNB/枚（初始市值 4.4962 BNB）**，与统计首可靠价
 *   锐下限 4.50 完全吻合；跨档闭式 P₀ = K×8.66989e-19 = maxRaising×3.1888e-10 五档
 *   全验（误差 <0.01%；2026-11-11 勘误：143 档谱最高档 P₀=3.1888e-6=主流档 709.2 倍、
 *   初始市值 3,188.8 BNB——首版「3194」为手算舍入错）。用户裁定不逐票 eth_call 读
 *   曲线参数——**统一用主流档常量**
 *   （高价位模板票如小四 0xca7b4ed5…ffff 真发行价 6.34e-7，按主流档常量判为深度破发
 *   =设计内取舍）。
 * - flap：tier 制常量表（Portal 0xe2cE…C9De0，ICurveModule `curveByType` external pure）；
 *   LibCurve `(1e9+h−s)×(eth+r)=k`，初始价 P₀=r/(h+1e9)。**BNB 盘主力档
 *   CURVE_RH_BNB(20)：r=6.14、h=107036752 → P₀=6.14/(107036752+1e9)=5.546e-9（初始市值
 *   5.55 BNB）**，落统计主簇 [4,6)。用户裁定统一用主力档常量。
 * - quote 盘（flap 非 BNB 计价）：T127 调研曾判「per-token snapshot 定价
 *   （signed QuoteCurveAuth，fromPrice USD 逐票可变）无常量可言」——2026-11-09
 *   182 实证推翻：wss_events token_quote_set 近 400 票中 11 张有成交票首 tick
 *   （price_bnb=换算后 BNB 域）全部 5.10~5.68e-9、p50=5.55e-9=FL 常量 1.00x
 *   （池初始价即常量，生态同 four.meme「43 档但主流档占绝大多数」）；赵公主
 *   0x5793b7ea…7777 案（bt-v89 亏损 Top1 -0.0867）11:17:12 买点首 tick 口径
 *   +38.5% 实为常量口径 +107.3%>40 被放走——用户裁定「落码吧，quote 盘也直接
 *   用常量」。quoteToken 参数保留（调用方签名不变）但不再影响返回值。
 * - gang：已停（T86），未调研 → 返回 null=旧口径。
 *
 * ## 接口语义
 * resolveLaunchPriceBnb(platform, quoteToken) → number|null：
 * - 'fourmeme' → 主流档常量（2026-12-03 起含 ERC20 quote 盘同主流档常量，quoteToken 不分流）
 * - 'flap' → 主力档常量（2026-11-09 起 quote 盘同常量，quoteToken 不再分流）
 * - 其余（gang/未知/null）→ null=调用方走旧口径（首可靠价）
 *
 * 零依赖叶子模块（不 require 本项目任何文件）——BP/CD/FA/引擎任意层可安全引入。
 */
'use strict';

// four.meme 主流档（模板 maxRaising=14.1）P₀：零成交票链上 lastPrice raw 原值 4496173469 wei
const FOURMEME_LAUNCH_PRICE_BNB = 4496173469e-18; // = 4.496173469e-9 BNB/枚

// flap BNB 盘主力档 CURVE_RH_BNB(20)：r=6.14, h=107036752 → P₀ = r/(h+1e9)
const FLAP_LAUNCH_PRICE_BNB = 6.14 / (107036752 + 1e9); // ≈ 5.546e-9 BNB/枚

/**
 * 平台 curve 发行价（常量锚）解析。
 * @param {string|null} platform 平台标识（'fourmeme'|'flap'|'gang'|null）
 * @param {string|null} quoteToken flap 非 BNB 计价盘 quote 地址——2026-11-09 起
 *   不再影响返回值（quote 盘同常量，保留参数为调用方签名兼容；透传链另有
 *   毕业阈值学习/PCS 二跳路由消费者）
 * @returns {number|null} 发行价 BNB 常量；null=无常量锚（gang/未知，调用方保留旧口径首可靠价）
 */
function resolveLaunchPriceBnb(platform, quoteToken) {
  if (platform === 'fourmeme') return FOURMEME_LAUNCH_PRICE_BNB;
  if (platform === 'flap') return FLAP_LAUNCH_PRICE_BNB;
  return null; // gang/未知平台：旧口径
}

/**
 * T130 地板补丁（2026-11-09 用户裁定，67ad68e0/6efa11ce 案）：「很多币的第一次购买
 * 价格低于普遍代币的发布价格……如果代币首次购买价格低于我们配置的代币初始价格，
 * 那么地板改为首次购买价」——launch 锚取 min(平台常量, 首笔买入价)。
 *
 * **T134 滚动地板推广（2026-11-11 v100 族一 9/9 案 + launch 三方案调研）**：用户
 * 方案三「如果出现价格比首交易/配置价格更低，那么以其为准」——第二参从「首笔买入
 * 可靠价」推广为「≤t 滚动最低可靠价」（FA `_minRelPriceBnb` / BP 锚窗 rel min /
 * CD 锚窗 waveTicksAll min，三消费点同源）。调研实证：族一 9/9 的 min 发生在首买
 * 之后（运行期新低，idx2 -29.3%/idx192 -31.7%/idx180 -27.9%）——T130 只修「起点
 * 错」，运行期跌出新低而锚不动的主体形状由本推广覆盖；flap 11.6% 有首买票首买后
 * 跌穿常量 -5%（quote 盘锚错的结构性兜底）。取值域=可靠价（outlier/chainLate 已滤；
 * sell 低价同样是真实成交价，不限 BUY）；无下移速率上限（「回到 almost_launch」
 * 判定基准随真实低位下移=restart 桶更灵敏，为修复非风险——全档论证见
 * scripts/cheat-detection/data/launch-price-three-options-research.md）。
 *
 * 形状：flap quote 盘/低开票首笔成交价可显著低于常量（67ad68e0 -4.9%、6efa11ce
 * -20.2%），以常量为地板会把这类票的 currentVsLaunchPct 整体抬高（首 tick 即 +20%
 * =low 档），near_launch/almost_launch 位置判定系统性失真。
 *
 * @param {number|null} launchConstBnb resolveLaunchPriceBnb 结果（null=无常量锚，
 *   返回 null=调用方保留旧口径首可靠价，不应用地板）
 * @param {number} minRelPriceBnb T134 滚动最低可靠价（0/null=尚无可靠价，返回常量
 *   原值；≤首买价恒成立=min(常量,首买,滚动最低) 三者合一单参表达）
 * @returns {number|null} 地板修正后 launch 锚；null=无常量锚（透传，调用方走旧口径）
 */
function floorLaunchPriceBnb(launchConstBnb, minRelPriceBnb) {
  if (launchConstBnb === null || !(launchConstBnb > 0)) return null;
  if (minRelPriceBnb != null && minRelPriceBnb > 0 && minRelPriceBnb < launchConstBnb) {
    return minRelPriceBnb;
  }
  return launchConstBnb;
}

// four.meme 逐票 P₀ 系数：P₀_quote = maxRaising(quote 域) × coef（143 档五档全验 <0.01%）
const FOURMEME_P0_MAXRAISING_COEF = 3.1888e-10;

/**
 * four.meme 逐票真实发行价（BNB 域）。
 * P₀_quote = maxRaising_wei × 3.1888e-10 / 1e18（quote 域）；再乘 quote→BNB 汇率。
 * @param {bigint|number|string} maxRaisingWei TokenManager2 `_tokenInfos` 的 maxRaising（wei）
 * @param {number} quoteBnbRate quote→BNB 汇率（BNB 盘=1；USDT/USDC=1/bnbUsd；
 *   其它 quote=该 quote 币的 BNB 价，复用 collector 的 quote→BNB 换算）
 * @returns {number|null} 真实发行价（BNB）；入参非法返回 null
 */
function p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate) {
  if (maxRaisingWei == null || !(Number(maxRaisingWei) > 0)) return null;
  if (quoteBnbRate == null || !(quoteBnbRate > 0)) return null;
  return Number(maxRaisingWei) * FOURMEME_P0_MAXRAISING_COEF / 1e18 * quoteBnbRate;
}

// 确定性 PRNG（fit 坐标下降的随机扰动源；同输入同输出，便于回填/回测 as-of 干净）
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * flap 逐票真实发行价（BNB 域）：首 ~30 笔 tick 恒积曲线反解 P₀。
 * 曲线 N×(eth+R)=k，N₀=1e9+h，k=N₀R；buy de=lb·g → eth+=de；N2=k/(eth+R)；
 * tokens=N−N2（sell 取 N2−N）；post=k/N2²。坐标下降拟合 R,h,lb,ls，P₀=R/(1e9+h)。
 * 误差 <1%（对照组：표표 主档拟合 R=6.14、P₀=5.51e-9 ≈ FL 常量 5.546e-9）。
 * @param {Array<{trade_type:string, bnb_amount:number, token_amount:number, price_bnb:number}>} ticks
 * @returns {number|null} P₀（BNB）；ticks 不足 2 条返回 null
 */
function fitFlapP0Bnb(ticks) {
  if (!Array.isArray(ticks) || ticks.length < 2) return null;
  // 2026-12-17 回测提速：原实现每次 loss（每票 14400 次）都 simulate 出一整组
  // {ds,post} 对象数组再二次遍历 → 每票 ~50 万次对象分配（真实 w1 窗 689k tick
  // 的 FA processTick profile 里 loss 占 48.6%）。改为预抽标量数组 + 融合循环
  // 直接算 log 残差：PRNG 调用次序 / 候选算术次序 / s 累加次序与旧实现逐字相同，
  // 返回 P₀ 逐位不变（单测对拍锁定）。
  const n = ticks.length;
  const buyA = new Array(n);
  const gA = new Array(n);
  const tokA = new Array(n);
  const pxA = new Array(n);
  for (let i = 0; i < n; i++) {
    const t = ticks[i];
    buyA[i] = t.trade_type === 'buy';
    gA[i] = t.bnb_amount;
    tokA[i] = t.token_amount;
    pxA[i] = t.price_bnb;
  }
  // cutoff：残差和只增（每项 e²≥0；NaN 时比较恒 false = 与旧实现不更新同判）→ 一旦
  // s ≥ cutoff 即可提前返回（该候选最终必不 < bestL，坐标下降的接受/拒绝决定逐位不变）。
  // 初始 loss 传 Infinity 求完整 bestL；候选传当前 bestL 剪枝——被剪候选不入 best。
  const loss = (R, h, lb, ls, cutoff) => {
    if (!(R > 0 && h > -1e9 && lb > 0.5 && lb < 1.5 && ls > 0.5 && ls < 1.5)) return 1e18;
    const N0 = 1e9 + h, k = N0 * R;
    let eth = 0, N = N0, s = 0;
    for (let i = 0; i < n; i++) {
      const isBuy = buyA[i];
      const g = gA[i];
      const de = isBuy ? lb * g : ls * g;
      eth += (isBuy ? de : -de);
      const N2 = k / (eth + R);
      const ds = isBuy ? N - N2 : N2 - N;
      const post = k / (N2 * N2);
      const e1 = Math.log(ds / tokA[i]);
      const e2 = Math.log(post / pxA[i]);
      s += e1 * e1 + e2 * e2 * 4;
      N = N2;
      if (i < n - 1 && s >= cutoff) return s;
    }
    return s;
  };
  // 确定性种子：由首笔 tick 的 price_bnb/token_amount 位型派生
  let seed = 0;
  for (const c of String(ticks[0].price_bnb) + '|' + String(ticks[0].token_amount)) {
    seed = (seed * 31 + c.charCodeAt(0)) % 1000003;
  }
  const rnd = mulberry32(seed);
  let b0 = 6.14, b1 = 107036752, b2 = 0.99, b3 = 1.01;
  let bestL = loss(b0, b1, b2, b3, Infinity);
  let step0 = 1.0, step1 = 2e7, step2 = 0.02, step3 = 0.02;
  const dirs = [1, -1];
  for (let it = 0; it < 1800; it++) {
    for (let j = 0; j < 4; j++) {
      for (let di = 0; di < 2; di++) {
        const d = dirs[di];
        const sj = j === 0 ? step0 : j === 1 ? step1 : j === 2 ? step2 : step3;
        const delta = d * sj * (0.3 + rnd());
        let c0 = b0, c1 = b1, c2 = b2, c3 = b3;
        if (j === 0) c0 += delta;
        else if (j === 1) c1 += delta;
        else if (j === 2) c2 += delta;
        else c3 += delta;
        const l = loss(c0, c1, c2, c3, bestL);
        if (l < bestL) { b0 = c0; b1 = c1; b2 = c2; b3 = c3; bestL = l; }
      }
    }
    if (it % 300 === 299) {
      step0 *= 0.5;
      step1 *= 0.5;
      step2 *= 0.5;
      step3 *= 0.5;
    }
  }
  return b0 / (1e9 + b1);
}

module.exports = {
  FOURMEME_LAUNCH_PRICE_BNB,
  FLAP_LAUNCH_PRICE_BNB,
  FOURMEME_P0_MAXRAISING_COEF,
  resolveLaunchPriceBnb,
  floorLaunchPriceBnb,
  p0BnbFromMaxRaising,
  fitFlapP0Bnb,
};
