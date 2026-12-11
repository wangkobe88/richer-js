# 新三窗「因子过滤」审计（T313 续十五）

对一个回测实验的全部 BUY 信号做三件事：① 漏斗（触发 → 类型 → 各门 → 成交）；② 每条被拒信号的事后走势（拦对 / 拦错）；③ 每个已成交回合的形状（死单 / 冲高回落 / 大涨）与单因子扫描（漏拦候选）。**全部只读**：不改代码 / 包 / 注册表，不跑引擎。

## 两步

1. **取数（182 跑，只读）**——`audit.cjs` 把一个实验的全部 BUY 信号压成 jsonl.gz，读 tick 缓存给每条信号补事后走势，用 `scripts/tmp-round-pnl.cjs` 的 FIFO 口径给成交信号配回合盈亏：

   ```bash
   cd /home/ubuntu/richer-js-t313a            # 须 checkout 到该实验跑的那个提交
   RJ_ROOT=$PWD node scripts/mm-gate-audit/audit.cjs <实验id> data/tick-cache/backtest/<scopeKey> <输出目录>/audit-<窗>.jsonl.gz
   ```

   `<窗>` 取 `coll` / `w1` / `w2`（本地 `lib.js` 按这三个文件名读）。新基线三窗（代码 `8e06fa25`，主包 v112 + PT145）：

   | 窗 | 实验 id | scopeKey |
   |---|---|---|
   | 金狗 68 | `e151b162-f376-4324-af52-a71047bb038f` | `case-afd3c34f-19d7-431a-a13f-19d94f9aab0c` |
   | w1 | `6d8ca970-8751-42c5-a8ed-e9fea9dc9e54` | `win-20261205t031914000z_20261207t000000000z` |
   | w2 | `16e26b91-ba3e-4d8a-91ad-cb46afe9ddd1` | `win-20261207t000000000z_20261208t160000000z` |

   **现行基线（七条做市门臂：四条 + `mm_pure_pair_share` / `mm_fast_block_pull` / `mm_pulse_leg`，PT147 / FP77，代码 `a65a7257`；2026-12-11 落地验收对拍）——★以后做市线的分析一律用它，数据放 `logs/mm-audit-20261211-7arms/`（audit + blocks 都已取；182 同名目录）：**

   | 窗 | 实验 id | 官方口径（对不上就是拉错了） |
   |---|---|---|
   | 金狗 68 | `fb6103d0-d474-4b72-9476-a4f69a36e81b` | 21 票 +5.9214 B |
   | w1 | `ffa15e74-008d-4896-a3a1-e1a4bc002013` | 106 票 +2.0854 B |
   | w2 | `a3bdf473-1023-41cf-b749-9859a79093e9` | 92 票 +5.9119 B |

   （上一版）加了候选 C 臂（`mm_pure_pair_share`，只在 182 本地补丁 `ab/t313x17-c92-r1`）的三个实验——2026-12-11 当天上午的分析基线，数据放 `logs/mm-audit-20261211-c92/`：

   | 窗 | 实验 id | 官方口径（对不上就是拉错了） |
   |---|---|---|
   | 金狗 68 | `1045e06b-d578-43c4-adfa-56ebf0c79f67` | 24 票 +6.4159 B |
   | w1 | `32943ba8-12ec-414f-ab06-cb1bf19f86b7` | 129 票 +1.8395 B |
   | w2 | `983caad8-eb56-4ce9-8d11-28437efbf081` | 142 票 +4.8247 B |

   产物拉回本地（不进 git）。换别的实验：放别的目录，分析时带 `MM_AUDIT_DIR=<目录>`。
   结束行 `AUDIT_OK` 带 **实验 id / 信号数 / 成交条数与票数 / Σpnl / 买点定位各口径条数**，旁边落 `<输出>.summary.json`；本地 `lib.js` 装载时也打印一行同样的身份行——**每次分析先拿它跟官方口径对一遍**（2026-12-11：临时核对脚本没带 `MM_AUDIT_DIR`，读的是缺省目录里的旧基线数据，被当成新基线看了一轮）。

## 买点定位（as-of）：fire tick，不是「信号时刻的最后一笔」

`audit.cjs` / `block-features.cjs` 共用 `asis.js`：把每条买信号对到**触发它的那一笔 tick**（fire tick）——因子表 `sinceLaunchTrades`=喂进 FA 的全史笔数 N，fire tick=该票非尘 tick（≥0.001 B，回测尘门同线）按链上真序的第 N 笔；自检①方向=`anchorTickIsBuy` ②前 N 笔的有成交块数 − `tradedBlkCount`（块数差）须 ≥ 0——`tradedBlkCount` 只数可靠价 tick 所在的块，只含小额 tick 的块不开块，小正数是正常的；差 < 0=状态被清过（prune 复流后笔数从 0 重计）不认。定位不到（`mismatch` / `prune_suspect` / `nofed` / `timecut`）回落时刻截并如实标 `asis`；`blib.js` 只保留 `verified` 的行。独立佐证=`audit.cjs` 的「成交价÷fire tick 价」分位数行（虚拟买入按 fire 价成交，应集中在中位 ±1% 内）。

为什么不能按信号时刻截：回测买评估是去抖到期后由**下一笔 tick 的到达**触发，因子表 / 门层建在这一笔之上；信号行时刻是到期时刻，落在上一块与这一块之间；而 `block_time` 只有整秒、一秒里有 2~3 个块——「时刻 ≤ 信号时刻的最后一笔」取到的是该秒链上最晚的一笔，常常在 fire tick **之后**（同秒后面的块=马后炮）。首版静态口径「买点最新一笔是卖出」就是这样被污染的：w2 静态 31 回合 vs 引擎键 `anchorTickIsBuy==0` 只有 20 回合、仅 13 回合重合，且静态命中的「亏」有一大半是买点之后才发生的卖出。**凡「买点时刻的状态」一律读 fire 因子表（`tf.*`）或 `asis` 定位过的区块原料**；`42` / `44` / `45` 里的「卖单触发」读数是时刻截口径，已作废。

2. **分析（本地跑，秒级）**——每个脚本直接 `node scripts/mm-gate-audit/<脚本>`，需要参数的见各自文件头。

| 脚本 | 看什么 |
|---|---|
| `01-funnel.js` | 信号漏斗：类型 × 结局（成交 / 因子门 / 活跃度门 / BP 门 / 类型丢弃）+ 各类型已实现盈亏 |
| `02-blocked-by-arm.js` | 被因子门拒的信号：类型 × 主拒因的事后走势 |
| `03-unactivated-hits.js` | 已成交信号上「命中但没拦」的臂：类型 × 臂的已实现回合盈亏 |
| `04-af-bp-and-mm-blocked.js` | 活跃度门 / BP 门拒掉的信号的事后走势；被四条做市臂拒掉的逐条 |
| `05-blocked-big-movers.js` | 因子门拦掉、事后 +5 分钟 ≥ +40% 的信号逐条（按臂） |
| `06-single-arm-rejections.js` | 某条臂单独拦下多少（关掉它之后会不会被别的臂接着拦） |
| `07-token-funnel.js` | 票级漏斗：出过信号的票按事后最大涨幅分档 × 是否买到；没买到的大票归因 |
| `10-round-shape.js` | 已成交回合：类型 × 事后最大涨幅档（死单 / 小涨 / 大涨） |
| `11-dead-loss-by-cap.js` | 死单亏损幅度 × 买入时市值档 |
| `12-mm-path.js` | 普通做市币死单 / 小涨 / 大涨三类回合的买入后路径 |
| `13-fast-stop-estimate.js` | 「买入后 N 秒内已跌 ≥X% 就离场」的静态估算（只定方向） |
| `14-recovery-by-first-buy.js` | 回补两腿的回合按「这张票首买的类型」拆 |
| `15-rose-but-lost.js` | 买入后涨过却亏的回合（冲高回落）规模 |
| `16-examples-and-concentration.js` | 票例（回补 / 持续上涨 / 活跃度门拦掉的大涨票）+ 利润集中度 |
| `20-scan.js` `<类型id,…> [最少回合=5] [合计亏=0.15]` | 单因子静态扫描：两窗同向亏损的因子区间（`TOP=n` 控制输出条数） |
| `21-grid.js` `<类型id,…> <因子键> <low\|high> <阈值,…｜q:分位,…>` | 一个因子在各阈值下的三窗表现 |
| `22-bucket.js` `<类型id,…> <因子键> <边界,…>` | 按因子区间分桶的三窗表现 |
| `23-path.js` `<类型id,…> <名=表达式>…` | 任意类型 × 条件的买入后路径（中位数） |
| `30-mm-candidates.js` | 普通做市币四个候选条件的汇总表与逐条 |
| `31-mm-overlap.js` | 做市候选条件的重叠矩阵与并集 |
| `32-mm-stratified.js` | 做市候选条件在票龄 / 市值 / 较发行价层内是否仍成立（混杂检查） |
| `33-mm-candidate-path.js` | 做市候选条件命中 / 不命中的买入后路径 |
| `34-mm-leg-shape.js` | 做市币「整条腿一个 10 秒桶」× 尾跳占比 × 腿龄 × 腿幅度 |
| `35-recovery-overlap.js` | 回补腿「块块有交易」条件与「首买 = 做市币」的重叠 |
| `36-steady-union.js` | 持续上涨家族三个候选（大单 / 筹码集中）的重叠与并集 |
| `37-mm-union-stratified.js` | 做市两候选并集的分层检查 |
| `60-winrate-roi.js` `[类型id,…]` | 胜率 / 收益率口径总览（回合=一条已成交买信号，成本 0.2 B）：分类型、盈亏构成、利润集中度；导出 `stat` / `cell` |
| `61-candidates-wr.js` | 各候选条件在「新基线」上的增量读数（只算候选 C 臂没拦掉的回合） |
| `62-scan-wr.js` | 胜率口径单因子扫描：拿掉某因子区间后整窗胜率 / 收益率的变化 |
| `63-mm-block-speed.js` | 做市币「区块角度拉盘速度」：现成 FA 键（`tradedBlkChg*` / `riseConcentrationPct` / 腿龄）|
| `64-bottleneck.js` | 瓶颈三口袋拆解：各口袋读数、拿掉后整窗变化、合并、卖出侧线索（死单 / 冲高回落）|
| `65-soft-leg-exemption.js` | 「柔性上涨腿」能不能替代 / 豁免 `mm_pulse_leg`：A 直接替换各口径 / B 命中里放行各口径（现行 5% 与放宽到 10%~30% 容忍的上涨周期）/ C 点名票；附聚焦度键在短腿上的取值机制（=100 ⇔ 腿起点是该秒最后一笔或一跳） |
| `66-pulse-leg-amplitude.js` `[--detail]` | `mm_pulse_leg` 要不要再加「上涨幅度」：命中回合里按腿幅 / 买点前 3·5·10 秒涨幅 / 较发行价涨幅切分（放行组 vs 仍拦组，两窗同向才标 ✓）；`--detail` 列出命中回合的买点前涨幅明细 |
| `67-steady-pqr.js` `[--list]` | 口袋②「持续上涨家族：大单 / 参与密度低 / 筹码集中」详查：家族整体 / 三条件各自与重叠 / 各键分桶 / 对半切 / `--list` 逐条（三键读数·票龄·离场·事后） |
| `68-mm-c-speed.js` | 普通做市币已成交回合上「同块成对买入占比 ≥92」（`mm_pure_pair_share`）与涨速的关系：C 命中 vs 未命中的战绩 / 自首笔每个有交易块的平均涨幅 / 平均涨速 / 买点票龄，以及 C 与 `mm_fast_block_pull` / `mm_pulse_leg` 的重叠（只有 C 拦的回合）——用户观察「这个门控其实也是控制拉盘过快」的核对（T313 续十九；缺省读未加任何新臂的基线目录） |
| `70-recovery-blockgap.js` `[--list]` | 回补两腿「回补买点前成交还比较密」（`blockGapLe1Pct64 >= 44`，续十五起叫 G、曾写作「块块有交易」——命名勘误见文件头）复核：总览 / 阈值网格与两窗独立选线互验 / 命中拆分（回补类型 × 首买类型 × 回补价较首买价）/ 同族键重叠 / 对半切 / 事后走势（T313 续二十二） |

## 按区块取原料（「区块维度的拉盘速度」分析）

`block-features.cjs`（182 跑，只读、零 DB；上传到审计产物目录即可，不需要进工作树）：对 `audit.cjs` 产物里已成交的信号，从 tick 缓存取该票从首笔到 **fire tick**（含；定位见 `asis.js`）的全部区块，逐块汇总价格 / 买入额 / 卖出额 / 大额买入（≥ 线，缺省 0.09）。

```bash
node block-features.cjs <audit.jsonl.gz> data/tick-cache/backtest/<scopeKey> <输出目录>/blocks-<窗>.jsonl.gz 0.09 all
```

本地分析读 `logs/mm-audit-<日期>/blocks-<窗>.jsonl.gz`（`blib.js`：只保留 `asis` 定位过的行；`blockPull()` 给每条信号算区块口径——全部口径的逐块涨跌 / 近 N 块累计涨幅 / 回看 M 个区块号，与过滤口径〔买入额 < 线的买单剔掉、卖出全留〕的 `k_*` 序列）。`block-features.selftest.cjs` = 临时目录里造 13 笔 tick 跑一遍真脚本的自检（含 fire tick 定位的现场反证与各回落形状）。

| 脚本 | 看什么 |
|---|---|
| `40-block-pull-shape.js` | 各区块口径在 死单 / 小涨 / 大涨 三档里的中位数（逐窗） |
| `41-block-pull-scan.js` `<类型id,…> [最少回合=6] [合计亏=0.15]` | 区块口径扫描：死单对大涨的区分度 AUC + 两窗同向亏损的区间 |
| ~~`42-block-fire-tick.js`~~ | ⚠「信号时刻最后一笔 tick」是时刻截口径，含买点之后的 tick——**读数作废**；买点最新一笔是买是卖读 `tf.anchorTickIsBuy` |
| `43-block-pull-attribution.js` | 做市币：小额买单占比、近 3 块的急拉块是哪类块推的、各自结局 |
| `44-block-fire-tick-detail.js` | 末块有卖出那组逐票的最后几块 + 截止前尾部 tick |
| `45-block-fastpull-and-selltick.js` | 做市币：「近 3 块里有单块急拉 ≥X%」与「卖单触发」两条线的阈值细看、路径确认、与候选 C / B 的重叠 |
| `46-block-fastpull-composition.js` | 做市币急拉回合：急拉块的买单构成（有没有只靠小额买单拉起来的）与买点相对急拉块的位置 |
| `50-ab-tokens-diff.cjs` `<对照输出> <实验输出> [窗口名,…]` | 两个实验的逐票对拍（输入 = `scripts/tmp-noconv-tokens.cjs` 的输出） |
| `51-ab-decompose.js` `<对照文件> <实验文件> [窗口名,…]` | 两实验逐票对拍的差额拆解：Δ = ①只在对照的票（实验臂没再买）②只在实验的票（新增买入）③两臂都买但有变化（变好 / 变差 / 首买时刻或类型变了） |
| `52-ab-identical.js` <甲输出> <乙输出> [窗口名,…] | 两个实验「逐票逐位相同」核对（票集合 / 每票盈亏 / 首买时刻与类型）；退出码 1=有差异并逐票列出。典型用途=落地提交 vs 已验证的对拍提交（修实时侧缺陷后回测结果必须不变） |

## 按逐笔取原料（「上涨腿之前」的形状分析）

`preleg-ticks.cjs`（182 跑，只读、零 DB；与 `asis.js` 一起放在工作树之外即可）：对 `audit.cjs` 产物里已成交的信号，从 tick 缓存取该票从首笔到 **fire tick**（含）的全部非尘 tick（价 ÷ fire 价、是否离群价行、额度、买卖、钱包序号）。

```bash
node preleg-ticks.cjs <audit.jsonl.gz> data/tick-cache/backtest/<scopeKey> <输出目录>/preleg-<窗>.jsonl.gz all
```

本地 `plib.js` 读 `preleg-<窗>.jsonl.gz`（只保留 `asis=verified` 的行）；`preleg(r)` 给每条信号算「腿前 / 腿内」形状——**腿起点** = FA 当前上涨腿的起点 tick（`riseLegSec` 反推的时刻 ±1.2 秒内可靠价最低的一笔；腿从发行开始时=首笔），起点之前=腿前（腿前笔数 / 秒 / 成交额 / 钱包数 / 最大回撤 / 最急 10 秒跌幅 / 进腿回撤），起点到 fire tick=腿内（腿幅 / 腿内回撤 / 最大成交间隔）。结束行 `PRELEG_TICKS_OK` 带买点定位各口径条数。

| 脚本 | 看什么 |
|---|---|
| `69-steady-bigorder-exempt.js` `[--list]` | 持续上涨家族「大单」臂（`bundledAvgTradeBnb300 >= 0.168`）的腿前放行条件（T313 续二十一）：大单命中回合按「上涨腿之前」拆三块（A 腿从发行开始 / B 腿前有成交·没大跌 / C 腿前跌过）、放行试算（整族胜率 / 收益率）、对半切、两条线的敏感度、「有一定交易量」的方向、现成键 `max10sDropPct` 与 `bundledEffBuyers300` 能否替代；`--list` 逐条带地址 |

## 口径与坑

- `block-features.cjs` 的截止 tick 倒序查找在命中后必须 `break`（首版漏了 → 截止落到首笔、只取到 1 个块，自检抓住）；有 `.delta.jsonl` 侧车的缓存必须能读（`new (X())()` 是先调用再 new，PassThrough 类不能不带 new 调用）。
- **as-of 对齐的自证**：`入场价与审计不一致 0`（截止 tick 之前的最后一笔非尘可靠价 ≡ audit 的 `oc.entry`）才可信；结束行 `买点定位 …` 里 `verified` 应占绝大多数，`mismatch` 多=因子表笔数口径与缓存不符（先查这个再往下看）。
- **回合盈亏必须按票分开调 `attributeRounds`**：它的 FIFO 队列不分票，整个实验的成交一起喂会串票（A 票的卖出吃掉 B 票的买入）。`audit.cjs` 已按票分组，买成交配信号优先用成交行 `metadata.signalId`。
- `strategy_signals` 没有 `execution_status` / `execution_reason` 列（在 `metadata` 里）；Supabase JSON 路径列不能起别名。
- **金狗 68 集合不是独立样本**：它的票取自 w1 / w2 同一时段（两窗里有同名同地址的回合）。在这个集合上只看「会不会伤到金狗」，不把「三窗同向」当独立验证。
- `hit[]` 存的是门的 id（如 `split_buy`），`xr` 主拒因存的是臂码（如 `split_buy_mid`）。
- 事后走势口径：入场价 = 信号时刻最后一笔可靠 tick；`retN` = N 秒后最后一笔可靠 tick 的涨跌；`max600` / `min600` = 信号后 10 分钟内最高 / 最低。「涨过 ≥100%」≠ 拿到了——很多是先砸后拉、止损在先。
- **扫描数字只定方向**：`20-scan.js` 一口气试了 234 个键 × 两侧 × 19 档分位，必有偶然命中；候选一律要引擎 A/B（[[gate-effect-engine-ab]]）。静态估算没建模：被拦票的真实成交价、触发预算消耗、换点买进、滑点、早卖后的回补。
