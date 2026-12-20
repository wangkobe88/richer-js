# 金狗召回形态结论：能召回的金狗 vs 不能召回的金狗（loop-20261220-1130Z）

- runId：`loop-20261220-1130Z`；基线：PT282/FP141/SPT6/主包 v175（182 `/home/ubuntu/richer-js-loop-1130` HEAD `dd5c0f2f`）；窗口：w0（12-18~12-20，`a388c325`）/ w1（12-16~12-18，`fdf6fa82`）。
- 样本：w0 58 + w1 81 = **139 只金狗**（minGain=500，剔除 wash/high_mcap_wash/pump_dump，`--exp --deep`）；分桶 A 31 / B 69 / C 0 / D3 39 / D4 0。
- 口径：**能召回 = 基线策略实际已买入（A 桶 31 只）**；**不能召回 = B 门链拒 69 只 + D3 零信号 39 只 = 108 只**；形态用 `golden-shapes-w0/w1.json` 真实 ticks 前 60s + 1m/5m K 线；数据源 `golden-dog-w0/w1/golden-dogs.json`、`golden-block-w0/w1.json`、`review/golden-recall-analysis.json`。

## 0. 一句话结论

- **能召回金狗**：早期“热 + 快 + 买额厚 + 买在加速段”。首 60s 中位 **125 笔 / 买 104 卖 33 / 买额 14.09 BNB / 78 钱包 / 60 块 / 涨跌 +232.74%**；见顶中位 **405s**（峰在 1m 第 6 根）、峰前回撤中位 **16.39%**；买腿 mm_early_organic_momentum 17/31、HHR 4、mm_early_confirm 3、cool_turnover 3、regular 2、late_pit 1、rhythm_pit 1；平台 flap 30/31。
- **不能召回金狗（108 只）**：
  - **B 类（有信号被门链拒，69 只，63.9%）＝看到了但既有门层主动保护**：首 60s 中位 75 笔 / 7.11 BNB / 50 钱包 / +98.75%；见顶 1141s、峰前回撤 30.31%、末价相对峰值 -76.98%。主拒族 **HHR 门臂 45 只、做市保护臂 22 只、早买保护臂 1 只、dev_unwound 1 只**；形态 pullback_relaunch 43 / instant_spike 10 / fast_ladder 9 / steady_climb 4 / slow_heat 2 / choppy_wave 1。
  - **D3 类（零信号，39 只，36.1%）＝触发层盲区**：首 60s 中位 27 笔 / 1.47 BNB / 16 钱包 / +15.42%；见顶 3828s（约第 63 根 1m）；形态 pullback_relaunch 19 / instant_spike 6 / slow_heat 6 / steady_climb 4 / fast_ladder 4；按活跃度细分：低活跃长尾 17 / 高活跃急拉阶梯 10 / 中高活跃回调稳步 12。
  - **核心差异**：是否在早买/动量窗口前 60s 足够热（笔数/买额/钱包广度）+ 买点相对峰值时机决定能否被现有类型接住；没接住的 B 桶由既有 HHR/做市/早买保护臂主动拦截（多为共拦、单臂不释放），再往下 D3 是现有 7 条有效买腿条件完全失配的慢热/极端急拉/中高活跃回调结构。

## 1. 三类金狗核心特征对比（中位数）

| 特征（中位） | 能召回 A（31） | B 门链拒（69） | D3 零信号（39） |
|---|---:|---:|---:|
| 首 60s 成交笔数 | 125 | 75 | 27 |
| 首 60s 买/卖笔数 | 104/33 | 54/26 | 26/1 |
| 首 60s 买额 BNB | 14.09 | 7.11 | 1.47 |
| 首 60s 钱包数 | 78 | 50 | 16 |
| 首 60s 区块数 | 60 | 45 | 11 |
| 首 60s 价格涨幅 | +232.74% | +98.75% | +15.42% |
| 首 60s 买笔占比 | +71.60% | +65.06% | +94.74% |
| 见顶时间（相对首笔） | 405s | 1141s | 3828s |
| 峰值所在 1m 根 | 6 | 19 | 63 |
| 峰前最大回撤 | 16.39% | 30.31% | 21.49% |
| 末价相对峰值 | 0.00% | -76.98% | 0.00% |
| 平台 flap 占比 | 30/31 | — | — |

## 2. 六种形态的召回率

| 形态 | 总数 | 能召回 A | 不能召回 B | 不能召回 D3 | 召回率 | 一句话 |
|---|---:|---:|---:|---:|---:|---|
| **回调后再启动（多段拉升）** `pullback_relaunch` | 76 | 14 | 43 | 19 | **18.4%** | 数量最大；A 14 只已买，B 43 只被 HHR/做市臂拦，D3 19 只零信号 |
| **首2分钟急拉见顶** `instant_spike` | 24 | 8 | 10 | 6 | **33.3%** | 次易召回；接不住的被原数卖回/做市保护臂拦或零信号 |
| **快速阶梯拉升** `fast_ladder` | 20 | 7 | 9 | 4 | **35%** | 最容易召回；首 60s 最热、3~5 根 1m 见顶 |
| **稳步爬升** `steady_climb` | 10 | 2 | 4 | 4 | **20%** | 样本薄；与 HHR 机制重叠 |
| **慢热低早期活跃（长时爬升）** `slow_heat` | 8 | 0 | 2 | 6 | **0%** | 首 60s 极低活跃（中位 2.5 笔/2 钱包），结构性失配 |
| **震荡上行（回撤大/方向反复）** `choppy_wave` | 1 | 0 | 1 | 0 | **0%** | 仅 1 只样本，无统计意义 |

## 3. 能召回的金狗是什么样子（A 桶 31 只）

- **点类型分布**：`mm_early_organic_momentum` 17、`high_hold_retail` 4、`mm_early_confirm` 3、`high_momentum_cool_turnover` 3、`market_maker_regular_pit` 2、`market_maker_late_pit` 1、`market_maker_rhythm_pit` 1；平台 flap 30 / fourmeme 1。
- **形态分布**：`pullback_relaunch` 14、`instant_spike` 8、`fast_ladder` 7、`steady_climb` 2；`slow_heat` 与 `choppy_wave` 零召回。
- **首60s 特征**：中位 125 笔（买 104/卖 33）、买额 14.09 BNB、78 钱包、60 块、60s 涨跌 +232.74%（区间 47.93–1126.06%）、首块买 2 钱包/0.77 BNB。
- **趋势**：见顶中位 405s、峰值 1m 第 6 根、峰前回撤 16.39%、峰值涨幅中位 +975.19%。
- **实际收益**（详见 `findings/golden-dog.json#releasedGoldenAttribution`）：w0 12 只 8 胜 66.67% / 均 ROI +68.16%（ex-top2 +38.95%）；w1 19 只 13 胜 68.42% / 均 ROI +65.88%（ex-top2 +48.63%）；合并 31 只 21 胜 / 67.74% / 均 ROI +66.76%（ex-top2 +56.19%）。分类 real_capture 16 / sell_leg_truncated 8 / failed_stop_loss_reversal 7。

**代表票**：

| 窗口 | 代币（地址） | 买点类型 | 形态 | 已实现 ROI | MFE | entryVsAth | exitLeg | 分类 |
|---|---|---|---|---:|---:|---:|---|---|
| w0 | SPACE SHEEP `0x4f1e81a9d5b9212ebb8542657bff153592f77777` 🆕 | mm_early_organic_momentum | instant_spike | +226.57% | +477.35% | -82.68% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | real_capture |
| w1 | 招财猫 `0xae4040dc0fc1f5e199b2365b08635b8274c67777` 🆕 | mm_early_organic_momentum | pullback_relaunch | +213.58% | +341.47% | -77.88% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 | real_capture |
| w1 | 美绵绵祥绵绵善绵绵 `0xb065ff9a1092773070edb295cb665ed596497777` | mm_early_organic_momentum | instant_spike | +211.38% | +505.66% | -83.49% | 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | real_capture |
| w0 | 大孜然 `0x806c8c6027205654392eae85f99aea3843887777` | mm_early_organic_momentum | instant_spike | +201.77% | +420.07% | -80.77% | 尖刺上涨-冲高落袋1卡 + 毕业事件全清 | real_capture |
| w1 | BOME `0x396f7fbe81815b88f9e469d011dfe5bfd7b47777` | market_maker_regular_pit | fast_ladder | +189.57% | +471.68% | -82.51% | 尖刺上涨-冲高落袋1卡 + 收益100%止盈-回踩落袋1卡 + 毕业事件全清 | real_capture |
| w1 | psyopcat `0x3636b425cf1ae63b3460ded96566e5c65d2d7777` | mm_early_organic_momentum | pullback_relaunch | -32.99% | -1.09% | -76.01% | 高点回撤锁利-即刻全清 | failed_stop_loss_reversal |
| w0 | 树懒 `0x004646adf281376c3eede8558fc68cea16747777` | mm_early_confirm | steady_climb | -35.42% | +45.45% | -72.71% | 高点回撤锁利-即刻全清 | sell_leg_truncated |
| w1 | 币圈不打羊 `0xd905eecd197349d92695504b7b70955b6e217777` | high_hold_retail | pullback_relaunch | -35.45% | -1.61% | -74.64% | 下跌止损A-趋势确认全清 | failed_stop_loss_reversal |

## 4. 不能召回的金狗是什么样子（108 只）

### 4.1 B 桶（有信号被门链拒，69 只）— 形态 × 主拒族闭合表

| 形态 | 主拒族 | 票数 | 说明 |
|---|---|---:|---|
| pullback_relaunch | HHR 门臂 | 35 | 保护臂主动拦（多为多臂共拦） |
| instant_spike | 做市保护臂 | 8 | 保护臂主动拦（多为多臂共拦） |
| pullback_relaunch | 做市保护臂 | 7 | 保护臂主动拦（多为多臂共拦） |
| fast_ladder | 做市保护臂 | 5 | 保护臂主动拦（多为多臂共拦） |
| fast_ladder | HHR 门臂 | 4 | 保护臂主动拦（多为多臂共拦） |
| steady_climb | HHR 门臂 | 3 | 保护臂主动拦（多为多臂共拦） |
| slow_heat | HHR 门臂 | 2 | 保护臂主动拦（多为多臂共拦） |
| pullback_relaunch | 早买保护臂 | 1 | 保护臂主动拦（多为多臂共拦） |
| instant_spike | dev_unwound | 1 | 保护臂主动拦（多为多臂共拦） |
| instant_spike | HHR 门臂 | 1 | 保护臂主动拦（多为多臂共拦） |
| steady_climb | 做市保护臂 | 1 | 保护臂主动拦（多为多臂共拦） |
| choppy_wave | 做市保护臂 | 1 | 保护臂主动拦（多为多臂共拦） |

- **主拒臂 TOP（按 B 信号数/票）**：`high_hold_60s_band` 74信号/38票、`high_hold_peak_dry` 52信号/27票、`mm_double_giant_block` 22信号/9票、`mm_notorious_holder` 13信号/6票、`mm_pulse_leg` 10信号/8票、`mm_heavy_sell_pressure` 9信号/6票、`mm_fast_block_pull` 9信号/8票、`high_hold_thin_turnover` 8信号/7票、`mm_giant_buy_block` 6信号/2票、`high_hold_long_gap` 6信号/3票。
- **B 票的类型（按票）**：`high_hold_retail` 54、`market_maker_regular_pit` 27、`mm_early_confirm` 10、`high_momentum_cool_turnover` 4、`mm_early_organic_momentum` 3、`market_maker_late_pit` 2；B 桶有 ≥1 条 sole 信号 32 只，仅 w0 埃隆·（mm_dev_partial_sell） 全部信号同臂 sole。
- **B 桶首60s/趋势中位**：75 笔 / 7.11 BNB / 50 钱包 / +98.75%；见顶 1141s、峰前回撤 30.31%、末价相对峰值 -76.98%（回吐显著）。
- **B 代表票**（按主拒族）：
  - **HHR门臂**：w0 ANON `0xa1496185ccd9618b35531f48a205488a5683ffff`（pullback_relaunch；主拒 high_hold_60s_band；+1391%）；w0 WAJ `0xd4ff7c3292af3868c9c12077481fbb9f20acffff`（pullback_relaunch；主拒 high_hold_peak_dry；+1365%）；w0 Bridge `0x18796ebfd6598b1f04938a8c33706ca88cf07777`（pullback_relaunch；主拒 high_hold_60s_band；+1049%）；w0 CHEPE `0x89a2b755de7dd7a4623e7da16d412bab83e17777`（pullback_relaunch；主拒 high_hold_peak_dry；+1032%）
  - **做市保护臂**：w0 豆豆 `0xa7fb28baeaf44d0dbd343a0668076add4a5c7777`（pullback_relaunch；主拒 mm_double_giant_block；+1182%）；w0 goat `0x91acc7cf552ca9b435c166bda41d81a3a2e37777`（pullback_relaunch；主拒 mm_heavy_sell_pressure；+1155%）；w0 Pampuh `0x6c06a8122ee5c637914028b349d60bea0dd87777`（instant_spike；主拒 mm_heavy_sell_pressure；+1121%）；w0 回首羊 `0x2cb3259147c06e9a10d408e009875ad0cf5c7777`（pullback_relaunch；主拒 mm_tail_quiet；+1110%）
  - **早买保护臂**：w0 ZGOAT `0x43235d66062a28f8ead3c9d04b81f7b9f9f94444`（pullback_relaunch；主拒 mm_early_high_ath；+1017%）
  - **dev_unwound**：w0 Capybara `0x77e59957efa4509639726bc7c4865994fbc57777`（instant_spike；主拒 dev_unwound；+869.43%）

### 4.2 D3 零信号（39 只）— 形态 × 活跃度细分

| 活跃度类 | n | w0/w1 | 形态 | 首60s 中位（笔/买BNB/钱包/涨跌） | 见顶中位(s) | 代表票 |
|---|---:|---|---|---|---:|---|
| 低活跃慢热 | 6 | 1/5 | slow_heat×6 | 2 / 0.50 / 2 / +0.37% | 1065 | Djungelskog `0x0d3a335ae5257b57511dc2f7a05712f6d75e7777`、恩皮西 `0xb4230d77bc9b3c520e7fe7dbf6144832c19a7777`、火羊 `0xa453df7cb863a9422746f63c2b6fda89967a7777`、RSG `0x79ac9945818c63654fa860f199ff0814de167777` |
| 低活跃长尾回调 | 11 | 5/6 | pullback_relaunch×11 | 3 / 0.80 / 3 / +1.72% | 61652 | 币安不打烊 `0x3b2b0439b755faf88e10d8c96ecbbf2dfc147777`、不打羊就不打烊 `0x35af26380c7261a77b27d7e56b57c88f1a587777`、WAJ `0xa411a9d93dc4b02ab695453729927fab61057777`、羊光大道 `0x801f48c3ee85b65f2541faa9ed026d3e9d907777` |
| 高活跃急拉/阶梯 | 10 | 2/8 | instant_spike×6、fast_ladder×4 | 89 / 14.74 / 60 / +470.31% | 68 | 电子羊 `0x8538cdd6fd820cee7d89a39673c34f6fda007777`、Plink `0xc423edb39a6ca119d747b0ed5174e532dc2e7777`、你放羊过来 `0xce257a2d3af5b854c918781309bb57e1bff47777`、SFM `0xd7ab9513476ec7f2a27b1d5965ddcfe771637777` |
| 中高活跃回调 | 8 | 5/3 | pullback_relaunch×8 | 60.5 / 5.45 / 29 / +73.34% | 3796 | 马始皇 `0x02eac8bca758e3f1176c7892ec5fb658ce9a7777`、ZGOAT `0x0b00494577c64b852a3530bd2069ea88e1b67777`、善绵绵 `0x59b97c48fb0bdf6bc43c4152ca3b0ca9f4b87777`、SPACESHEEP `0x1143b5f1519658091c77284bf22e32e2503d7777` |
| 中高活跃稳步 | 4 | 2/2 | steady_climb×4 | 36 / 2.77 / 25 / +59.93% | 8061 | 币安人不打羊 `0x32e51de0ff6c307371ceac7383aec04ee0d87777`、币安不打羊 `0x1ba6cf2480a1d5e6388844ed954b7f1468557777`、祥绵绵 `0xd257a47be9b7c7534573b5191863364e18487777`、薅羊毛 `0xc5dbaea572235704c91dc2dc008912c1a2417777` |

- **为何不能召回**：D3 39 只均 `replayHits=[]`，现有 7 条有效激活买腿条件在窗内零命中；首60s 整体中位 27 笔 / 1.47 BNB / 16 钱包 / +15.42%；低活跃长尾 17 只（中位 2~3 笔/2~3 钱包）与做市/早买/HHR 门槛结构性失配；高活跃急拉阶梯 10 只（中位 89 笔/14.74 BNB/+470%）峰在 ≤1~3 根 1m 内、existing legs 失配；中高活跃回调稳步 12 只（中位首60s 约 60 笔/5.45 BNB）同样零命中。性质=**触发层盲区**（非保护臂主动拦）。
