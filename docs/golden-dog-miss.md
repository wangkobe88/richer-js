# 金狗漏买定位工具（golden-dog-miss）

## 定位

交易策略在「高胜率/收益率」与「金狗召回率」之间存在平衡——收紧胜率会压低金狗召回。本工具把「圈漏买金狗 + 机械归因」自动化为一条可复现的 CLI 流程，产出「该买没买」的正样本候选，喂给 `docs/金狗Case集合台账.md` 的 JG 立法流程（发现系统性误拦/漏买）。

**只读分析，不写库**。重查询须在 182 远程跑（本地 VPN 直连 Supabase 必超时）。

## 资产表

| 文件 | 职责 |
|---|---|
| `scripts/golden-dog-miss/run.mjs` | CLI 入口 + DB 拉数 + 输出（`#!/usr/bin/env node`） |
| `scripts/golden-dog-miss/lib.mjs` | 纯函数（零 DB 零网络）：圈金狗过滤 / 漏买分桶 / age 并集 / 深挖映射 / CSV |
| `test/_test_golden_dog_miss.cjs` | 纯函数单测（`node test/_test_golden_dog_miss.cjs`） |
| `scripts/golden-dog-miss/data/<ts>/` | 每次运行存档（json/csv/report.md，进 git 长期可追溯） |

## 快速开始

```bash
# 实验模式（圈金狗 + 逐只归因）
node scripts/golden-dog-miss/run.mjs --exp <expId> --deep

# 只看圈金狗清单（Phase 1）
node scripts/golden-dog-miss/run.mjs --exp <expId> --list

# 时间窗模式（token_create 窗口圈金狗 + 对 --pack 深挖该买腿）
node scripts/golden-dog-miss/run.mjs --window <startIso> <endIso> --pack trading-standard-v1 --deep

# 单票深挖
node scripts/golden-dog-miss/run.mjs --exp <expId> --only 0x… --deep

# 只组装不写文件
node scripts/golden-dog-miss/run.mjs --exp <expId> --deep --dry
```

参数：`--min-gain`（金狗涨幅阈值，缺省 500%）/ `--exclude-cat`（剔除分类，缺省 `wash,high_mcap_wash,pump_dump`）。退出码 0 完成 / 1 致命错 / 2 部分票深挖失败。

## 口径（与代币页同源同值）

- **最高涨幅** = `token_profiles.max_change_percent`（峰值价 / 首个可用价 tick − 1，`scripts/shared/token-classifier.js` bsc-v3 产出），与 `/experiment/:id/tokens` 页「最高涨幅」列完全同源同值。
- **分类** = `token_profiles.category`（bsc-v3 八桶）。`wash`=流水盘、`high_mcap_wash`=高市值流水盘、`pump_dump`=拉高出货（「暴涨后暴跌作弊票」），三者缺省剔除；**分类缺失（profile 未补全）也不列入金狗**——近窗 token 若 `max_change_percent`/category 缺失，先跑 `node scripts/build-token-profiles.cjs --experiment <近窗实验id>` 补 profile。
- **快出内盘剔除（2026-12-21 用户裁定）**：金狗不能只靠最高收益率判定——「很少几个区块以内一下子拉盘出内盘」的票不算金狗。判据 = `wss_events(kind=graduation).payload.blockNumber − wss_events(kind=token_create).payload.blockNumber <= 100`（w0 数据自然空档：非排除分类毕业票跨度 49/51 块（表弟/活出个羊）→ 下一档 227 块；阈值 100 落在空档）。仅当存在 graduation 事件且 create/graduation 块号齐全时判定，缺证据不排除；被剔除票写入 `excluded-fast-graduation.json`。
- **宇宙**：`--exp`=experiment_tokens（回测实验自动重定向到 `config.backtest.sourceExperimentId`，同代币页口径）；`--window`=wss_events `token_create` 时间窗。

## 分桶 DSL（Phase 2 逐只归因）

| 桶 | 判据 | 数据来源 |
|---|---|---|
| A 已买入 | `experiment_tokens.status ∈ {bought, exited, sold}`（sold=已清仓）或存在 executed 信号 | experiment_tokens / strategy_signals.executed |
| B 有信号被门链拒 | 有 BUY 信号、无一成交、有被拦信号 | `metadata.gateLayer.primary.code` + `metadata.factorCheck.gates[]` 三元组 |
| C 过门未成交 | 有 BUY 信号、无一被拦、无一成交 | 同上（`gateLayer.pass===true` 且 `executed=false`） |
| D 零信号 | 无 BUY 信号 | 无信号行 |
| D1 | 出生晚于实验活跃期（最后信号/停止之后） | token_create.block_time vs 最后 BUY 信号时刻 |
| D2 | 实验期内存活 age 从未达买腿 age 并集下界（FA prefilter 跳过） | `ConditionEvaluator.extractBuyRangeFromCondition` 并集 |
| D3 | 重放零命中（所有腿 condition 从未满足） | `mine-ladder.mjs` `mineLadderPoints` |
| D4 | 重放有首命中但实际没信号（prefilter 遗漏/节流/腿未激活/时序差）→ 重点 review | 同上 |

## 工作流（对齐 JG 立法）

1. 182 跑 `--exp <expId> --deep`（或 `--window`）→ `data/<ts>/` 出 `golden-dogs.csv`（金狗清单 + 分桶）+ `report.md`（逐票门行三元组）。
2. 优先 review **D4**（理论命中但没买）与 **B**（被门链拒）——这两类是「策略漏买/误拦」的正样本。
3. 用 `scripts/backtest-token-case.cjs --src <基底> --token <addr> --commit`（182 跑）做门层精确深挖（`mineLadderPoints` 只评腿 condition、不跑统一门层；「condition 满足但会不会被门拦」须真跑引擎门链回答）。
4. 立法或不立法，机制侧同步主台账（BP/CD/T 编号），案例归档 `docs/金狗Case集合台账.md` 的 JG 编号。

## 已知边界

- `mineLadderPoints` 只评估腿 `condition`，**不跑统一门层**（factorCheck/actFront/cheat/BP 不参与）；「理论命中」≠「当时会被放行」——门层精确判定交给 `backtest-token-case.cjs`。
- 「理念上该接住的类型」由买腿 `pointType` 绑定给出（主包 P16~P20 专属腿）；未绑定的 ladder 腿只映射到腿优先级 `P<priority>`、无类型。
- v1 不做 Jev/LLM 归因；interpretive 复审走已有 JG 台账人工流程。
- D1/D2 是零成本启发式预筛，D3/D4 以 `--deep` 重放为准。

## 姊妹资产

- `docs/金狗Case集合台账.md`（JG 编号，本工具的正样本下游）
- `scripts/backtest-token-case.cjs`（单 token 门链精确回测）
- `scripts/buy-point/mine-ladder.mjs`（FA 重放纯函数，本工具深挖复用）
- `scripts/shared/token-classifier.js`（涨幅/分类单一真相）
