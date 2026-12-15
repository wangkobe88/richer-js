# famous 两课题研究工具（T318）

> 结论与案史在 `docs/交易策略改进与Case台账.md` 的 **T318**；这里只放工具与运行方式。

## 课题

1. **做市臂上 famous 的质量**：普通做市币成交买点前有 famous 抢筹的票明显更差；按行为习惯分组、逐地址看谁好谁坏。
2. **卖出锁定 × 大持仓剩余比**：`famous_hold` / `smart_hold` 拦下卖信号时，名单钱包的「大持仓」是否已基本卖完——卖完了还锁着就是错。

## 数据与口径

- 基线 = PT163 / FP83 五实验（四窗 w1~w4 + 金狗 190），id 见 `lib.cjs` 的 `BASELINES`（引用前查库核对）。⚠T318 续三起现行缺省基线换成 `t318on-def-*` 五条（见记忆 current-baseline-experiments）——01 ~ 11 的产物按旧五条算，`lib.cjs` 的 `BASELINES` 没跟着改；换基线须整表重跑。
- ticks = 回测装载缓存 `data/tick-cache/backtest/win-*`（`CACHE_ROOT`，环境变量 `FQS_TICK_CACHE` 可覆盖）；零 DB。
- 买点对齐 fire tick（`sinceLaunchTrades` 第 N 笔非尘 tick）；被拦卖信号对齐触发句（信号留痕美元价 = 触发句美元价）。
- **★金狗 190 集合与 w2 / w3 时间窗重叠：跨实验合并一律按「票 × 时刻 × 腿」去重**（04 / 05 / 06 / 07 已内置）。
- 钱包口径 sender||trader；持仓 = 池内买卖 tick 净持仓；famous 身份取 `config/rosters/famous-wallet-profiles.json`。

## 脚本（182 隔离工作树内跑；`_push.sh` 把本目录推过去）

| 脚本 | 作用 | 产物 |
|---|---|---|
| `lib.cjs` | 时间线 / famous 钱包前缀状态 / 大持仓剩余比 `groupUnwind` / 四窗缓存读取 / FIFO 回合 | — |
| `01-universe.cjs` | 四窗全市场 famous 逐票事件（持有 / 清仓 / 首买后币价 / 它自己的收益） | `universe.json` |
| `02-rounds.cjs` | 五基线全部成交买点 as-of 的 famous 状态 + 钱包此前履历 + 回合盈亏（与引擎官方逐票对账） | `rounds.json` |
| `03-fh-unwind.cjs` | `famous_hold` 拦下的卖信号：触发句、famous 状态、大持仓剩余比、反事实 | `fh.json` |
| `04-mm-famous-report.cjs` | 报告：做市买点 × famous（总览 / 逐钱包 / as-of 质量分） | 本地读 `out/*.json` |
| `05-fh-unwind-report.cjs` | 报告：famous_hold 拦截 × 剩余比分桶（`--line 0.2` `--mm-only` `--detail`） | 同上 |
| `06-behavior-groups.cjs` | 报告：famous 按行为习惯分组 → 做市买点 / 卖出锁定 | 同上 |
| `07-smart-hold-unwind.cjs` | smart_hold / famous+smart 联合放行的静态分析（`FQS_DUMP_SMART=1` 转写案源帧） | 182 跑 |
| `08-group-names.cjs` | 分组逐地址名单 + 推特名（`--group G1|G2|G3|G0|ALL`） | 同上 |
| `09-big-holder-exit.cjs` | T318 续：价格高位时的「大户」（按市值 / 按占在场筹码比例两种定义）+ 大户卖出流 / 离场程度 → S1 被拦卖信号的放行反事实、S2 持仓逐秒首次触发即全卖的反事实（154 条规则）；追踪器 `lib.cjs` `BigHolderTracker` | `bh.json` |
| `10-big-holder-exit-report.cjs` | T318 续报告：S1 按大户读数分桶、S2 规则表（`--detail <规则名>` 逐回合） | 本地读 `out/bh.json` |
| `11-peak-cohort-exit.cjs` | T318 续二：**峰值锚定**的大户——在截至此刻的最高价那一刻确定大户 / 早期买入大户，之后看他们相对峰值时刻卖掉了多少（每创新高重新锚定）。P1 前提（回落同样幅度时，大户卖得多的之后更难回到峰值）/ P2 首次触发即全卖 / P3 放行被拦卖信号 / P4 买点那一刻的读数；追踪器 `lib.cjs` `PeakCohortTracker` | `pc.json` |
| `13-build-behavior-roster.cjs` | T320：按四窗行为习惯给每个 famous 钱包打分组，写进名单 `behavior` / `behaviorTaxonomy` / `behaviorSnapshot` / `behaviorNotes` 四段（`--dry` 只打印；`--check` 只比对；`behaviorNotes` 里 `manual:true` 的条目保留；分组改判由用户裁定） | `config/rosters/famous-copy-wallets.json`（v18） |
| `14-behavior-factors-check.cjs` | T320：十六键 `famous<组>{BuyN,BuyBnb,HoldSharePct,SinceBuySec}` 真数据对账——成交买点 fire tick 之前的真实 tick 喂**真 FA**（真名单真分组），⓪ 评估时刻（= 回测成交行时刻，亚秒块时钟）自检 ① ≡ 独立参考实现 ② 重放的合计键 ≡ 引擎落库 fire 快照 ③ 新代码实验的快照十六键 ≡ 重放；任一不符 = 非零退出；另出「成交买点 × 分组命中」分布表（`--exps <id,…>` 指定实验；`--json` 写 `bf.json`；只支持时间窗通道） | `bf.json`（`--json`） |
| `t318-run-ab.sh` | 引擎 A/B 编排：逐窗克隆对照臂 → 立即起跑 → 克隆实验臂 → 打补丁 → 立即起跑（可续跑） | `logs/t318-ab-plan.txt` |
| `t318-patch-config.cjs` | 给未跑过的 `t318-su*` 回测行写 `smartHold.unwoundReleasePct`（防呆 + 键序无关回读 + 幂等） | — |
| `t318-ab-report.cjs` | A/B 报告：对照 ≡ 旧基线？逐票 Δ、被放行信号逐条归因 | — |

产物落 `logs/famous-study/`（182）与 `out/`（本地副本，不进 git）。

## 运行

```bash
# 182：cd <工作树> && node scripts/famous-quality-study/01-universe.cjs && node …/02-rounds.cjs && node …/03-fh-unwind.cjs
# 引擎 A/B（提交须已 push；在隔离工作树内）
setsid nohup bash scripts/famous-quality-study/t318-run-ab.sh <提交短sha> <主包版本> > logs/t318-ab.out 2>&1 &
node scripts/famous-quality-study/t318-ab-report.cjs --ctl <对照id> --arm <实验id> --old <旧基线id> --label w1
```
