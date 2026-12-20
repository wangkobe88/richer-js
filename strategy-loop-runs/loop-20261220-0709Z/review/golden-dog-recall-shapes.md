# 金狗召回形态结论：能召回的金狗 vs 不能召回的金狗（分类）

- runId：`loop-20261220-0709Z`
- 样本范围：T430 五窗基线近期两窗 **w0（2026-12-18~12-20）+ w1（2026-12-16~12-18）** 共 **139 只金狗**（`golden-dog-miss --deep`，剔除 wash/high_mcap_wash/pump_dump，最高涨幅 ≥500%），基线版本 PT281/FP141/v175。
- 口径：**能召回 = 基线策略实际已买入（A 桶，25 只）**；**不能召回 = 未买入（B 门链拒 75 只 + D3 零信号 39 只 = 114 只）**；C 过门未成交 0、D4 0。GD-P-1/GD-P-2 试验性放行 4 只（CHEPE/Fsoul/串子/Devbuy）已被五窗 A/B + post_ab 否决，不计入当前能召回集合（其低 ROI 根因见 `golden-dog-low-roi-rootcause.md`）。
- 数据源：`findings/golden-dog.json`（shapeProfiles 139 / bCases 75 / d3 列表）、`golden-shapes-w0/w1.json`、`golden-dog-w0/w1/golden-dogs.json`、`golden-block-w0/w1.json`；机读聚合：`review/golden-recall-analysis.json`；生成脚本：`tools/golden-recall-analysis.cjs`。

---

## 0. 一句话结论

- **能召回的金狗：早期“热 + 快 + 买额厚 + 买在加速段”的金狗。** 首 60 秒高活跃（中位 135 笔、买 104 笔、买额 14.09 BNB、71 钱包、60 块、60s 涨幅 +258%）；峰值来得快（见顶中位 491s ≈ 8 分钟、峰在 1m 第 8 根）；峰前回撤浅（中位 16.4%）；主要由早买/动量系买腿接住（`mm_early_organic_momentum` 11、`mm_early_confirm` 3、`high_momentum_cool_turnover` 3，合计 17/25），HHR 接住 4 只；平台几乎全是 flap（24/25）；形态集中于 `fast_ladder` / `instant_spike` / `pullback_relaunch` / `steady_climb`，`slow_heat` 与 `choppy_wave` 零召回。
- **不能召回的金狗：两大类、六种画像。**
  - **B 类（有信号被门链拒，75 只，65.8%）＝“看到了但主动不追/风控拦”**：买点偏后段（峰值中位 1086s ≈ 18 分钟、峰前回撤 30.2%、61% 多段拉升）；被 **HHR 门臂 39 只**（52%）+ **做市保护臂 28 只**（37%）+ **早买保护臂 8 只**（11%）拦下。代表形态：`pullback_relaunch` 46 只（追高带/峰后枯竭）、`instant_spike` 12 只（原数卖回/臭名钱包等）、`fast_ladder` 10 只。
  - **D3 类（零信号，39 只，34.2%）＝“现有 7 条有效买腿一条都没命中”**：首 60 秒整体偏冷（中位 27 笔、1.47 BNB、16 钱包、60s +15%），峰值很慢（见顶中位 3828s ≈ 64 分钟、峰在 1m 第 63 根）；内部再分 3 类：**低活跃长尾慢热 15 只**（慢热 6 + 低活回调 9，首 60s 1~2 笔/0.5~0.7 BNB）、**高活跃急拉/阶梯零命中 10 只**（instant 6 + fast_ladder 4，首 60s 巨量急拉 89 笔/14.7 BNB/60s +470%，但峰在 ≤1~3 根 1m 内，腿条件全失配）、**中高活跃回调/稳步零命中 14 只**（pullback 10 + steady 4，首 60s 41.5 笔/3.84 BNB/60s +60%，回调/慢爬结构但 7 腿零命中）。
  - **核心差异**：不是单一形态决定，而是 **首 60 秒活跃度 / 买额 / 钱包广度 / 买点相对峰值的时机** 决定能否被早买动量系接住；若没被早买系接住，HHR/做市/早买保护臂会在后段（追高、峰后枯竭、捆绑/脉冲/原数卖回）主动拦截；再往下就是现有腿条件完全覆盖不到的稀疏慢热与极端急拉结构。

---

## 1. 三类金狗核心特征对比（中位数）

| 特征（中位） | **能召回 A（25）** | **B 门链拒（75）** | **D3 零信号（39）** | 读法 |
|---|---:|---:|---:|---|
| 首 60s 成交笔数 | **135** | 83 | 27 | A 最热；D3 明显偏冷 |
| 首 60s 买/卖笔数 | **104 / 34** | 59 / 25 | 26 / 1 | D3 几乎只有买单（买笔数占比 94.7%） |
| 首 60s 买额 BNB | **14.09** | 8.33 | 1.47 | A 买盘最厚；D3 仅零头 |
| 首 60s 钱包数 | **71** | 52 | 16 | A 参与最广；D3 少数钱包 |
| 首 60s 区块数 | **60** | 48 | 11 | D3 成交集中/稀疏 |
| 首 60s 价格涨幅 | **+258.0%** | +112.7% | +15.4% | A 买在明显加速段 |
| 首 60s 内最大涨幅 | **+288.2%** | +161.6% | +25.3% | 同上 |
| 首块买钱包数 / 首块买额 | 2 / 0.77B | 1 / 0.50B | 1 / 0.52B | A 首块不过度集中、后续扩散更好 |
| 见顶时间（相对首笔） | **491s（≈8.2min）** | 1086s（≈18min） | 3828s（≈64min） | A 最快，D3 最慢 |
| 峰值所在 1m K 线 | 第 8 根 | 第 18 根 | 第 63 根 | 同上 |
| 峰前最大回撤 | **16.4%** | 30.2% | 21.5% | A 走势更干净，B 回调更深/多段 |
| 多段拉升（二次创新高）占比 | 44% | **61%** | 49% | B 以回调后再启动为主 |
| 全生命周期最高涨幅 | +1000.4% | +812.7% | +991.3% | 都是 ≥5x 金狗 |
| 平台（flap 占比） | **24/25（96%）** | 65/75（87%） | 37/39（95%） | 主战场在 flap |

> 风险提示：以上是 T430 基线的事后画像；买点后能否兑现取决于卖腿（见 `golden-dog-low-roi-rootcause.md`：放行的 CHEPE/Fsoul 均出现买后 MFE +80%/+73% 但被 profitLock −30% 回撤截断）。

---

## 2. 六种形态的召回率

| 形态 | 总数 | 能召回 A | 不能召回 B（门链拒） | 不能召回 D3（零信号） | 召回率 | 一句话 |
|---|---:|---:|---:|---:|---:|---|
| **快速阶梯拉升** `fast_ladder` | 20 | 6 | 10 | 4 | **30.0%** | 最容易召回：首 60s 最热、3~5 根 1m 见顶，早买动量系能接住 |
| **首 2 分钟急拉见顶** `instant_spike` | 24 | 6 | 12 | 6 | **25.0%** | 次易：能接住的买在急拉前半段；接不住的被原数卖回/臭名钱包等保护臂拦，或零信号 |
| **稳步爬升** `steady_climb` | 10 | 2 | 4 | 4 | **20.0%** | 样本薄；A 首 60s 很热（170 笔/14.7B），D3 只有 36 笔/2.8B 偏冷 |
| **回调后再启动** `pullback_relaunch` | 76 | 11 | 46 | 19 | **14.5%** | 数量最大但最难召回：多数在第二波/回调后已过最佳买点，被 HHR 追高/峰后枯竭臂拦或零信号 |
| **慢热低早期活跃** `slow_heat` | 8 | 0 | 2 | 6 | **0%** | 首 60s 仅 ~2 笔/0.5B，与现有做市/早买/HHR 门槛结构性失配 |
| **震荡上行** `choppy_wave` | 1 | 0 | 1 | 0 | **0%** | 仅 1 只样本，做市保护臂拦 |

**能召回的形态集合 = {fast_ladder, instant_spike, pullback_relaunch, steady_climb}；召不回的极端 = slow_heat / choppy_wave。**

---

## 3. 能召回的金狗是什么样子（A 桶 25 只）

### 3.1 由谁买到的（买腿 × 类型）

| 买腿 / pointType | 数量 | 占 A | 触发腿 id | 典型票 |
|---|---:|---:|---|---|
| `mm_early_organic_momentum` | **11** | 44% | `buy_5_24` | 大孜然、埃隆皇帝、ARTEX、CARDS、羊你一生、psyopcat、FLOOR、BC、NIUNIU |
| `high_hold_retail` | 4 | 16% | `buy_2_27` | Hooke、币圈不打羊、BSC不打烊、NPC |
| `mm_early_confirm` | 3 | 12% | `buy_3_29` | BIBI、温暖小羊、树懒 |
| `high_momentum_cool_turnover` | 3 | 12% | `buy_6_25` | alife、QRM、nobodyinc |
| `market_maker_regular_pit` | 2 | 8% | `buy_1_26` | WAJ、BOME |
| `market_maker_late_pit` | 1 | 4% | `buy_4_31` | 橘宝 |
| `market_maker_rhythm_pit` | 1 | 4% | `buy_0_20` | C20BNB |

- **早买/动量系是召回主力**：`mm_early_organic_momentum + mm_early_confirm + high_momentum_cool_turnover` 合计 17/25（68%）；HHR 4 只（16%）；其余做市系 4 只（16%）。
- 25 只平均 ROI **+57.12%**、中位 **+41.34%**、16/25 胜（`bought_both`，control=处理同笔），说明 A 桶不仅“买到了”，平均收益也为正。

### 3.2 按形态看能召回的代表票与特征

| 形态 | A 数 | 代表票（窗口 / 类型） | A 组特征（中位） |
|---|---:|---|---|
| `pullback_relaunch` | 11 | BIBI(w0/early_confirm)、E/Skill(w0/organic)、橘宝(w0/late_pit)、ARTEX(w1/organic)、Hooke(w1/HHR)、CARDS(w1/organic)、羊你一生(w1/organic)、币圈不打羊(w1/HHR)、psyopcat(w1/organic)、温暖小羊(w1/early_confirm)、BSC不打烊(w1/HHR) | 首60s 93 笔/8.49B/55 钱包/+129%；峰 3500s；这类能召回多靠早买系在第一次启动时介入，或 HHR 在站住后接住；仍是最难召回形态（14.5%） |
| `instant_spike` | 6 | 大孜然、埃隆皇帝、C20BNB、美绵绵祥绵绵善绵绵、nobodyinc、BC | 首60s **139 笔/14.81B/86 钱包/+582%**；峰 74.5s（1m 第 1 根）——极热极快，早买系在急拉前段接住 |
| `fast_ladder` | 6 | alife、WAJ、QRM、BOME、NIUNIU、NPC | 首60s **172 笔/15.19B/109.5 钱包/+257%**；峰 242.5s（1m 第 3.5 根）；峰前回撤仅 2.1%——最干净的加速阶梯 |
| `steady_climb` | 2 | FLOOR、树懒 | 首60s **170 笔/14.72B/88.5 钱包/+256%**；峰 880s（1m 第 14 根）——样本少但早期同样很热 |

**能召回的共性画像**：
1. **首 60 秒就很热**：大量真实买卖（中位 135 笔）、买额厚（14 BNB）、钱包广（71 个）、金额分散在多个块（60s 前块均 2.4 笔/块，首块单钱包集中度低）；
2. **买在加速段、见顶快**：60s 已经 +258%，但 60s 后到峰值还有 +226% 空间；峰在 1m 第 8 根左右（中位 8.2 分钟）；
3. **走势干净**：峰前最大回撤 16.4%，非深回撤/多段反复（多段拉升仅 44%）；平台几乎全 flap；
4. **被早买/动量系类型或站住后的 HHR 接住**；6 种形态中只有 4 种能召回，`slow_heat` / `choppy_wave` 完全接不到。

---

## 4. 不能召回的金狗分类（114 只，完整划分）

### 4.1 分类树（数量闭合）

```
不能召回金狗 114
├── B 有信号被门链拒 75（65.8%）
│   ├── B-HHR 点位形态/派发臂 39（主拒：high_hold_60s_band 20、high_hold_peak_dry 10、long_gap 3、thin_turnover 2、thin_roundtrip 1、near_peak_high_cap 1、ma60_deep_fall 1、holder_shrink 1）
│   ├── B-做市系保护臂 28（主拒：double_giant_block 6、pulse_leg 6、notorious_holder 5、giant_buy_block 2、fast_block_pull 2、heavy_sell_pressure 1、micro_bundle_streak 1、burst_then_dry 1、first_big_buy_blocks 1、multi_wallet_bundle 1、exact_roundtrip 1、holder_recent4_weak 1）
│   └── B-早买系保护臂 8（主拒：mm_early_low_exact_sell 7、mm_early_high_ath 1）
└── D3 零信号 39（34.2%）
    ├── D3-低活跃长尾慢热 15（slow_heat 6 + 低活跃回调后再启动 9）
    ├── D3-高活跃急拉/阶梯零命中 10（instant_spike 6 + fast_ladder 4）
    └── D3-中高活跃回调/稳步零命中 14（pullback_relaunch 活跃 10 + steady_climb 4）
```

> 按形态 × 原因细分（每行合计=该形态不能召回数）：

| 形态 | B-HHR臂 | B-做市保护臂 | B-早买保护臂 | D3-低活跃长尾 | D3-高活跃急拉阶梯 | D3-中高活跃回调稳步 | 不能召回合计 | 能召回 A | 召回率 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `pullback_relaunch` | 30 | 13 | 3 | 9 | 0 | 10 | 65 | 11 | 14.5% |
| `instant_spike` | 1 | 7 | 4 | 0 | 6 | 0 | 18 | 6 | 25.0% |
| `fast_ladder` | 4 | 5 | 1 | 0 | 4 | 0 | 14 | 6 | 30.0% |
| `steady_climb` | 2 | 2 | 0 | 0 | 0 | 4 | 8 | 2 | 20.0% |
| `slow_heat` | 2 | 0 | 0 | 6 | 0 | 0 | 8 | 0 | 0% |
| `choppy_wave` | 0 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0% |
| **合计** | **39** | **28** | **8** | **15** | **10** | **14** | **114** | **25** | **18.0%** |

### 4.2 六种不能召回画像（逐类说明）

#### ① B-HHR-追高带/回踩带拒（`high_hold_60s_band` 20 只等 HHR 臂 39 只中的主体）
- **样子**：首 60s 有真实热度（中位 69~166 笔、买 5~11 BNB），随后走成 **回调后再启动/多段拉升** 或高位急拉；买点出现时 60s 涨幅已 >15%（追高）或 <0（下跌反抽），或买入时已贴近峰顶。
- **为什么不能召回**：HHR 显式激活臂 `high_hold_60s_band: chg60Pct < 0 OR > 15` 直接拒绝——系统看到了，但按“缓慢抬升带”的 HHR 买点定义不追；同族 `high_hold_peak_dry`（峰后流动性枯竭）、`high_hold_long_gap`（长断档）、`high_hold_thin_turnover`（高市值空心换手）等进一步拦。
- **代表票**：ANON（w0，60s 涨幅 +98.85% 被 `high_hold_60s_band` 拒；后续 +1390%）、WAJ（peak_dry + 峰后枯竭）、Bridge（peak_dry）、CHEPE（60s_band；GD-P-1 曾放行，+24.23% 被卖腿截断）、燃烧羊2027、恶魔小猫、KATAKANA（60s_band；GD-P-2 放行唯一正例 +153.62%）、LOCKIN/一只羊/烤了熊（fast_ladder）。
- **性质**：**主动风控拒**，不是没信号；GD-P-1/GD-P-2 已实测放宽 `peak_dry`/`ma60` 阈值均不成立（近期/放行带负），不应把这 39 只简单归为误伤。

#### ② B-HHR-峰后枯竭/贴顶/派发类（`high_hold_peak_dry` 10、`long_gap` 3、`thin_turnover` 2、`thin_roundtrip` 1、`near_peak_high_cap` 1、`ma60_deep_fall` 1、`holder_shrink` 1）
- **样子**：早期拉过一波（首 60s 常见 100~200 笔），但买点出现时已在高位横盘/回落：峰后成交额只剩峰值 4~8%、长断档、高市值低换手、贴近峰顶市值、买前 1 分钟均价深跌或峰后持币地址净减少。
- **为什么不能召回**：HHR 的保护逻辑是“冲高后无承接 / 高位派发不接”，`high_hold_peak_dry` 等臂命中；这些是高位接盘风险；B 桶 `pullback_relaunch` 46 只末价较峰值回撤中位 −35.6%，其中 20/46（43.5%）回吐 ≥80%，多数是回吐票而非可持有票。
- **代表票**：WAJ、Bridge、旺柴、BurnKing、串子、1比特宇宙、GalaxyCoin、美羊羊、祥绵绵、祥祥美美善善。
- **注意**：`串子` 被 `high_hold_peak_dry` 拦（GD-P-1 放行后 −19.77%）；`WAJ` 在 GD-P-1 里被放行部分表现亦弱。

#### ③ B-做市保护臂拦截（28 只：`mm_double_giant_block` 6、`mm_pulse_leg` 6、`mm_notorious_holder` 5、`mm_giant_buy_block` 2、`mm_fast_block_pull` 2、`mm_heavy_sell_pressure` 1、`mm_micro_bundle_streak` 1、`mm_burst_then_dry` 1、`mm_first_big_buy_blocks` 1、`mm_multi_wallet_bundle` 1、`mm_exact_roundtrip` 1、`mm_holder_recent4_weak` 1）
- **样子**：以 `instant_spike`（7）、`pullback_relaunch`（13）、`fast_ladder`（5）为主，首 60s 很热（instant 组中位 193 笔/24.8B/109 钱包/+532%）——出现单块巨买/双巨块/脉冲拉盘/臭名钱包参与/多钱包捆绑/原数往返/卖压沉重/前期主块过小等做市或作弊特征。
- **为什么不能召回**：做市系/通用保护臂命中，属于“看见但判定为拉盘/操纵形态，不追”；`mm_pulse_leg`（腿内涨幅过度集中）尤其针对急拉末端；`mm_exact_roundtrip` 抓原数往返。
- **代表票**：嗅嗅（instant/mm_notorious_holder）、豆豆（double_giant_block）、Pampuh（giant_buy_block）、回首羊（pulse_leg）、理财羊（double_giant_block）、PIGGYBANK（micro_bundle_streak）、QUTA（burst_then_dry）、PEPEOW（first_big_buy_blocks）、ZERODAY（multi_wallet_bundle）、Fsoul/Devbuy（pulse_leg/exact_roundtrip，GD-P-1 放行均低收益）、ONE（choppy_wave/double_giant_block）。
- **性质**：**高风险保护臂**；B 中 35/75 有 sole 臂、40/75 多臂共拦（无 sole）；无 sole 的多臂共拦票单改一臂也放行不了。

#### ④ B-早买保护臂拦截（8 只：`mm_early_low_exact_sell` 7 + `mm_early_high_ath` 1）
- **样子**：早买系触发（instant_spike 4、pullback 3、fast_ladder 1），但存在「有卖单但原数卖回笔数占比 <20%」（缺乏原数接盘/纯散卖出货）或早期涨幅已过高（ath 过高）。
- **为什么不能召回**：早买系共享保护臂；用户已看过命中票页并裁定作弊概率高；T337 引擎 A/B 支撑、T336 小额豁免测试全部更差。代表：SPACE SHEEP、埃隆·、APARTMENT、BRRRRR、量子、吉祥羊、招财猫、ZGOAT。
- **性质**：**保护臂主动拦**；`mm_early_low_exact_sell` 7/8 是 B 中 sole 比例最高的家族（7/8 sole），即单改这一臂理论上可放行最多 7 只——但 T424b 全信号静态/引擎证据均为负，不能为了金狗个别票放宽。

#### ⑤ D3-低活跃长尾慢热（15 只：`slow_heat` 6 + 低活跃 `pullback_relaunch` 9）
- **样子**：首 60s **极冷**——slow_heat 中位仅 2 笔/0.5 BNB/2 钱包/60s +0.37%；低活回调中位 1 笔/0.72 BNB/1 钱包/60s 几乎 0%；随后用几十分钟到十几小时慢拉（峰在 1m 第 18~1157 根，峰中位 1064s / 69473s）。
- **代表票**：`slow_heat`：Djungelskog、恩皮西、火羊、RSG、春晚不打羊、善绵绵；`低活回调`：币安不打烊、不打羊就不打烊、WAJ(w0)、羊光大道、Santa、喜气洋洋、春晚不打羊(w1)、像素谷、领头羊。
- **为什么不能召回**：现有 7 条有效买腿都要求「早期活跃/每块有交易/成对/高 tps/HHR age≥180 且持续站住」；这类票首 60s 交易稀疏、金额极小，`replayHits=[]`（7 腿全零命中）。且窗口集中 w1（羊系/春晚仿盘主题），叙事主题不可作链上截面因子；既有 late-entry 候选在 w0/w1 前向收益全负。
- **性质**：**结构性盲区（新类型候选观察区）**——若未来做低活跃慢热新 pointType，需要能事前算的“低沉闷后启动”因子，并先证明 ROI≥15% 且召回够多；目前不立项。

#### ⑥ D3-高活跃急拉/阶梯零命中（10 只：`instant_spike` 6 + `fast_ladder` 4）
- **样子**：与 A 桶最像甚至更猛——首 60s 中位 **89 笔/14.74 BNB/60 钱包/60s +470%**，峰在 1m 第 0~3 根（中位 67.5s，instant 9~30s）；例：电子羊（73 笔/20.8B/60s +1176%）、美祥善（145 笔/30B/+1122%）、Plink（115 笔/12.8B/+279%）、你放羊过来、SFM、YZ、K线上羊、PI、美绵绵祥绵绵善绵绵。
- **为什么不能召回**：7 条有效买腿条件全部零命中（`replayHits=[]`）——它们太早/太快/年龄太小或结构不符现有腿阈值；等符合条件的帧出现时往往已过峰（多数末价回吐大）。不是被门拒（没有信号），而是**触发层完全没覆盖**。
- **性质**：**触发层盲区**；潜在新 pointType 方向，但之前 instant_spike 形态立项评估结论为不立项（追高无正收益/与 HHR age≥180 冲突、D3 6 只需 fire 帧因子重放），当前只作观察。

#### ⑦ D3-中高活跃回调/稳步零命中（14 只：活跃 `pullback_relaunch` 10 + `steady_climb` 4）
- **样子**：首 60s 有中高活跃度（中位 41.5 笔/3.84 BNB/27.5 钱包/60s +60%），后走多段回调或稳步长爬（峰在 1m 第 105 根左右，峰中位 6351s ≈ 106 分钟）；例：马始皇（69 笔/6.7B/+23%）、ZGOAT（29 笔/4.2B/+73%）、SPACESHEEP（65 笔/12B/+380%）、TWO（38 笔/9.3B/+470%）、币安人不打羊/币安不打羊/祥绵绵/薅羊毛（steady）。
- **为什么不能召回**：7 腿重放零命中；买点触发需要特定子句组合（早买系的年龄/成交额/捆绑/HHR 的 age+站住+名单参与等），这批票在“有活跃度但结构不匹配”的缝隙里。
- **性质**：**触发层/判据缝隙**；需要 fire 帧因子重放逐条定位 7 腿失配子句，暂不立项。

---

## 5. 方法论结论与后续含义（Lead 视角）

1. **能召回的核心不是“金狗”标签，而是早期热度+买额+钱包广度+买在加速段**；A 25 只的 60s 买额/钱包/先峰时间/浅回撤显著优于 B/D3。现有早买动量系（`mm_early_organic_momentum` / `mm_early_confirm` / `high_momentum_cool_turnover`）是最有效的召回腿；HHR 只补到 4 只。
2. **不能召回的 114 只中：75 只（65.8%）是“有信号但被保护臂/门臂拦”**，主要是 HHR 追高/峰后枯竭（39）+ 做市/早买保护臂（36）；这些多为主动风控，不是简单误伤（GD-P-1/GD-P-2 五窗 A/B 已否决放宽，T317/T337/T336 等保护臂有正 A/B 支撑）。**不要把这 75 只当“漏买损失”直接放宽。**
3. **D3 39 只是“触发层没覆盖”**：低活跃慢热 15、高活跃急拉/阶梯 10、中高活跃回调/稳步 14。若下一阶段要扩召回，优先研究方向不是继续放宽被证伪的 HHR 门臂，而是：
   - 对 **D3 高活跃急拉/阶梯 10 只**做 fire 帧因子重放，定位 7 条腿失配子句（是否存在可事前编码的早买新形态，须过 §3.1 业务/数据/ROI≥15%+召回门槛）；
   - 对 **D3 中高活跃回调/稳步 14 只**做同样失配子句审计；
   - **D3 低活跃慢热 15 只**属主题/极稀疏盘，暂不立项。
4. **能召回并不等于赚钱**：A 25 只平均 +57.12%，但单看放行的 4 只 HHR 金狗平均 +4.85%（且被 profitLock −30% 截断）；下一阶段策略已把召回能力更强的 `mm_early_organic_momentum` / `high_momentum_cool_turnover` 设全额，其余近窗弱类型半额，`market_maker_rhythm_pit` 不激活（见 `next-strategy.md`）。
