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

   产物拉回本地 `logs/mm-audit-20261210/`（不进 git）。换别的实验：放别的目录，分析时带 `MM_AUDIT_DIR=<目录>`。
   结束行须有 `AUDIT_OK`；`Σpnl` 须与 `scripts/tmp-round-pnl.cjs` 的官方回合净额逐类对上再往下分析。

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

## 口径与坑

- **回合盈亏必须按票分开调 `attributeRounds`**：它的 FIFO 队列不分票，整个实验的成交一起喂会串票（A 票的卖出吃掉 B 票的买入）。`audit.cjs` 已按票分组，买成交配信号优先用成交行 `metadata.signalId`。
- `strategy_signals` 没有 `execution_status` / `execution_reason` 列（在 `metadata` 里）；Supabase JSON 路径列不能起别名。
- **金狗 68 集合不是独立样本**：它的票取自 w1 / w2 同一时段（两窗里有同名同地址的回合）。在这个集合上只看「会不会伤到金狗」，不把「三窗同向」当独立验证。
- `hit[]` 存的是门的 id（如 `split_buy`），`xr` 主拒因存的是臂码（如 `split_buy_mid`）。
- 事后走势口径：入场价 = 信号时刻最后一笔可靠 tick；`retN` = N 秒后最后一笔可靠 tick 的涨跌；`max600` / `min600` = 信号后 10 分钟内最高 / 最低。「涨过 ≥100%」≠ 拿到了——很多是先砸后拉、止损在先。
- **扫描数字只定方向**：`20-scan.js` 一口气试了 234 个键 × 两侧 × 19 档分位，必有偶然命中；候选一律要引擎 A/B（[[gate-effect-engine-ab]]）。静态估算没建模：被拦票的真实成交价、触发预算消耗、换点买进、滑点、早卖后的回补。
