# M5 生产影子运行报告（182 实测；virtual 影子实验；范围限定，不构成 Gate 4/5/M5 完成）

- 执行者：rm-integration-dev / live-ops
- 日期：2026-12-25
- 本地分支：`feat/m5-prod-shadow-run`（worktree `/private/tmp/rm-m5-shadow`，基于 main `80f60b318063ef4e1c66bdd8451ffb81ea80cc11`；未改 main、未 push、未碰 Desktop 仓库）
- 182：主树 `/home/ubuntu/richer-js`（HEAD `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`，**全程未改**）；隔离 worktree `/home/ubuntu/rm-m5-shadow-run`（detached `80f60b318`，运行后已删除）；实际运行使用最新 main `80f60b318` 的 Rust release 二进制
- 影子实验：`f7a1b16d-a2b9-4c07-b04e-5588246fff47`（`rust-shadow-20261225-0545Z`，virtual，platform=both，策略包 `trading-standard-v1` v185 / `479f3109-41ac-4424-bb2b-5309c47ee88a`）
- **结论：生产影子链路跑通（范围限定），并发 DB 写安全、虚拟模式零 live 发单、优雅停止/锁释放/数据落库均通过；但发现 1 项启动期阻断级问题（B1：大 wss_events 下同步 quote-map 全表加载阻塞主循环 ~5.5min、峰值 RSS ~7.1GB、触发断流强制重连并丢失 6 个启动窗内 fourmeme 新币）——建议先修复 B1 再进真实 live canary。未执行真实 live canary，未标 Gate 4/5/M5 完成。**

## 1. 182 环境、隔离与构建闸门

| 项目 | 值 |
|---|---|
| 182 主树 | `/home/ubuntu/richer-js`，HEAD 实测前后均 `3edb9f6e3e429f99110aa59a64023a8adfe56c6f`；`git status` 无新增修改（仅既有未跟踪 `scripts/buy-point/data/*` 等） |
| 现有 live | `a000d92c-a5d9-46f2-96e1-b69de60ad3cc`（`node main.js start-experiment -e a000d92c... --force`，PID **1465911**，2026-12-24T05:53:49Z 起）——**全程未触碰**；影子运行前/中/后 PID 存活，DB `status=running` 未变 |
| 其他运行任务 | 运行前后均无 backtest running、无 cargo/rustc 占用；未启动 web server |
| 远端拉取 | 在 182 主树仅 `git fetch origin main`（仅更新 refs，不动工作树/HEAD）：`origin/main` → `80f60b318063ef4e1c66bdd8451ffb81ea80cc11` |
| 隔离 worktree | `/home/ubuntu/rm-m5-shadow-run`（detached `80f60b318…`；干净）；`.env` 由 `/home/ubuntu/richer-js/config/.env` 只读复制 `install -m 600`（3576 B，未打印任何值，随 worktree 删除） |
| 版本闸门 | 本地/工作树常量：`POINT_TYPE_VERSION='PT333'`、`FACTOR_PREBUY_VERSION='FP183'`、`SELL_POINT_TYPE_VERSION='SPT8'`；策略包 `trading-standard-v1 v185`，modules：`pointType:v1 cheatCheck:v2 factorCheck:v1 actFrontGate:v2 buyPointCheck:v2` |
| 构建 | `CARGO_TARGET_DIR=/home/ubuntu/rm-m5-shadow-target cargo build -p richer-cli --release --offline --locked`：**成功 1m38s**，无新依赖/锁变更；二进制 18,355,560 B，sha256 `b7ae1eb1603f4fc2d70f8f9ed342703c90d87d1c69f3bebeac56c3ffc0fdf4eb` |
| 准备检查 | `richer-cli --dry-run --force`（零 I/O 校验）：exit=0，`initialized=true`，`tradingMode=virtual`，`platforms=[fourmeme,flap]`，日志含 SPT8 与 `FA preFilter 已启用（11 个 age 区间）` |

## 2. 安全审计（运行前完成）

### 2.1 虚拟模式不会触发 live 执行/发单

- 引擎生命周期只在 `self.is_live()`（= `EngineMode::Live`，由 `experiments.trading_mode='live'` 决定）下调用 `initialize_live_trader()` / `load_holdings_live()`；virtual 走 `load_holdings_virtual()`。
- `execute_buy` / `execute_sell` 仅在 `self.is_live()` 分支进入 `execute_buy_live` / `execute_sell_live`；外盘 watcher 初始化/泵、Telegram liveAlerts 都按 `is_live()` / `mode==Live` 门控。
- 影子实验从 live 克隆为 virtual 后，额外剥离 `config.wallet` 与 `config.fourmemeWs.live`（DB 回读 `wallet_present=false`），彻底移除 live 钱包引用；未传 `--approve-live`，日志无任何发单/签名行为。

### 2.2 与现役 JS collector 并发写 DB 的安全性

| 表 | 写语义（Rust 生产 collector / engine） | 与 JS live 并发时的评估 |
|---|---|---|
| `wss_price_ticks` | `upsert` `onConflict=tx_hash,log_index` + `resolution=ignore-duplicates`；`experiment_id` 恒 NULL；行 17 字段与 JS 同形 | **与 JS 完全相同**（JS 也是 upsert ignore-duplicates）。重复行由 DB 忽略；首写者胜（与多实验设计一致）。影子日志 0 `落库失败`、0 ERROR |
| `wss_events` | `insert`（无唯一约束）；per-row 独立重试 | **按设计容忍重复**：JS `wss-event-writer.js` 明确「wss_events 无唯一约束，重复行可容忍（多实验并发各自写一份；读方取最早 token_create / quote map 按 (blockNumber,logIndex) 排序幂等）」。实测影子激活后窗口快照（limit 200 行）出现 **83 个重复 key**（各 2 行 = live+shadow），无错误、未影响 live（详见 §5 N1） |
| `strategy_signals` / `trades` / `experiment_tokens` / `portfolio_snapshots` / `experiment_events` / `cheat_detection` / `buy_point_analyses` | 均按影子实验 id 写入 | 完全隔离；live 实验零行被触碰 |
| `market_regime_snapshots` | 有 repo 写路径，但 `market_feed_enabled=false`（从未启用）→ `get_market_snapshot()` 恒 None，不写 | 无并发冲突 |
| `token_profiles` / `gmgn_wallet_profiles` | 只读 | 无写入 |
| 实例锁 | 每实验独立 `/tmp/richer-js-exp-<experimentId>.lock` | 影子 id 独立；获取/释放正常（退出后锁文件不存在） |

审计结论：**并发写安全**（残余 N1/N2 见 §5），不需要改只读/跳过 sink；未发现 DDL 需求。

## 3. 影子实验克隆与配置

- 在 182 worktree 用最新 main 的 `scripts/clone-experiment.cjs --src a000d92c-a5d9-46f2-96e1-b69de60ad3cc --mode virtual --name rust-shadow-20261225-0545Z`（先 `--dry` 确认：策略包 v185、12 个激活点位类型与 live 一致、platform=both、仅注入 `virtual={initialBalance:100,tradeAmount:0.1}`）。
- 落库后对影子行做最小清理（node 脚本直连 DB，仅改本行 config）：删除 `config.wallet`（原 `executorId+address`）与 `config.fourmemeWs.live`；保留 `strategyId`、`pointTypes`（12 激活 / 17 未激活，与 live 同）、`cheatCheck.gate.alwaysRecheck=true` 等全部策略配置；新增 `virtual` 段。
- 落库结果：`trading_mode=virtual`、`platform=both`、`status=stopped`、`wallet_present=false`、`fourmemeWs.live` 缺席；初始 `strategy_signals=0 / trades=0 / experiment_tokens=0`。影子行与数据**保留不删**。
- 与 live 的唯一配置差异 = 新增 `virtual` 段 + 剥离 wallet/live 执行段（virtual 不用）；策略包/点位类型/门控配置一致。live 的 `pointTypes` 中激活 12 类含 `mm_early_sellpoint` 等，影子同表继承。

## 4. 运行结果（05:39:01Z 启动 → 05:54:07Z 自动优雅停止，约 15m01s）

命令（cwd=worktree；`--force` 把 stopped→initializing→running；`--max-runtime-ms 900000` 自动优雅停止）：

```text
/home/ubuntu/rm-m5-shadow-target/release/richer-cli engine -e f7a1b16d-a2b9-4c07-b04e-5588246fff47 --force --max-runtime-ms 900000
```

- DB 状态：`started_at=2026-12-25T05:39:05.911+00:00`，`stopped_at=2026-12-25T05:54:07.058+00:00`，最终 `status=stopped`，`stopped_at` 已写，锁文件已删，进程退出。
- 退出终态日志：`{"ok":true,"experimentId":"f7a1b16d-…","tradingMode":"virtual","engineKind":"fourmeme","finalStatus":"stopped"}`；停止顺序日志完整（collector 停止 → resolver/collector 收尾 → 引擎停止 → 最终快照）。
- 日志完整性：`[ERROR]` **0**、`落库失败` **0**、`因子门异常` **0**；WARN 仅 2 条（`sellDebounceMinTicks` 退役忽略 + `Collector 强制重连（断流守护触发）`）；secret 扫描（`eyJ`/`apikey`/`Bearer `/`ANKR_API_KEY`/`SUPABASE_SERVICE`/完整 ws key 路径）**0 命中**。
- 引擎 metrics：`factorsUpdated:3076`、`debounceFired:146`；影子落库：`experiment_tokens=106`（flap 89 / fourmeme 17）、`strategy_signals=0`、`trades=0`。
- 真实采集：fourmeme + flap 双 collector 均连接 `wss://rpc.ankr.com/bsc/ws/***`，订阅确认；真实 TokenCreate 回填（two platforms 各 chain events=2 existing=2 inserted=0）；真实新币入池/非 BNB 计价汇率换算日志；sender resolver 统计 `submitted=3553, eoaFast=95, routerMapHits=724, wssTxResolved=2719, wssTxLookups=2648, senderNull=6, wssOverflows=0, rpcErrors=0, callTimeouts=0, pushFailures=0`。
- 启动期 quote-map 持久映射加载（**B1 证据**）：加载 `wss_events token_quote_set` **3,829,691 条** → 非 BNB 计价 **705,129** 个、水位 `141354903`；耗时约 **5.5–6 分钟**（约 8 次 GET/s、1000 行/页从 id 0 扫描），期间进程 RSS 由 ~2GB 升至峰值 **7,141 MB**（占 182 15.2GB 内存 46.9%，主机可用内存一度降至 ~5.3GB）；阻塞结束后日志出现 `Collector 强制重连（断流守护触发）` 并完成一次重连；之后才进入正常事件/因子/买腿处理（活跃处理约 7 分钟）。

## 5. 影子 vs JS live `a000d92c` 对照（窗口 2026-12-25T05:39:00Z–05:54:10Z）

| 指标 | Rust shadow | JS live `a000d92c` |
|---|---|---|
| 新 token 集合（experiment_tokens） | 106（flap 89 / fourmeme 17） | 113（窗口内） |
| 共同 token / 影子独有 / live 独有 | **106** / 0 / **7** | — |
| 策略信号（BUY/卖） | **0** | **1**（BUY，execution_status=failed） |
| 成交 trades | **0** | **0** |
| 共同 token 上的信号 | 0 | 0 |
| pointType 分布 | 无信号 | `high_hold_retail` ×1（leg `buy_2_27`） |
| 门层拒绝码 | 无信号 | `gateLayer.primary = {gate:"fp", code:"factor_gate_hhr_price_vs_mean180_low"}`；`factorCheck.reason=hhr_price_vs_mean180_low`；GL2 summary `hit=1/total=21/blocked=1`；cheatCheck/buyPoint=`not_reached` |

- 7 个 live 独有 token 全部解释清楚：1 个 flap token 创建于 `05:39:04`（早于影子 `05:39:05` 启动 1 秒）；其余 **6 个 fourmeme token 创建于 05:40:24–05:46:18**，正好落在启动期 quote-map 阻塞扫描窗口内，`wss_events` 中这些 token 的 `token_create` 均只有 1 行（仅 live 写入）= 影子未接收/未持久化；与 B1 的强制重连/启动阻塞吻合。影子 token 集合 106 个全部被 live 覆盖，无影子独有 token。
- live 窗口内唯一信号 `bcc60c9a…` 的 token `0xf55844a5…7777` 创建于 **05:32:39Z（flap）**，早于影子启动，不在影子 token 宇宙（`f558_in_shadow=false`），因此不构成同 token 判定差异。
- 在 106 个共同 token 上，双方窗口内均为 0 信号（live 唯一信号不在共同集）→ **未观察到矛盾**；但信号样本量极低（且影子实际活跃仅 ~7 分钟），不足以证明信号层 parity，只能确认生产采集/入池/因子更新/去抖评估/落库管道在真实环境下运行正常。

## 6. 发现 B / N

| 编号 | 类别 | 描述 | 处置/影响 |
|---|---|---|---|
| **B1** | **阻断（建议 live canary 前修）** | **启动期同步 quote-map 全表加载阻塞主循环并丢失启动窗事件**：flap `load_quote_map_from_db` 在引擎 pump 内同步分页扫描全部 `wss_events(token_quote_set, platform=flap)`（本次 3,829,691 行 / 705,129 非 BNB 币），耗时 ~5.5–6 分钟、RSS 峰值 7,141MB；阻塞期间 `wssDownGuard` 不能在主循环触发，恢复后立刻触发 `Collector 强制重连（断流守护触发）`；本窗口 6 个 fourmeme 新币（05:40:24–05:46:18）影子未处理（`wss_events` 行数=1，仅 live）。JS 侧同名加载是 async（不阻塞事件循环），但 Rust 同步执行。 | 本次**不改代码**（仅留档）。建议：①quote-map 启动加载异步化/增量水位化（避免每次从 id 0 全表读）；②pending-log 回退在连接重建时保留/重试（当前 `rpc_requested=true` 后不重发，且重连可能丢缓冲）；③自愈重连前先完成宿主事件消费，避免启动期误判断流。未修复前不建议切 live canary（重启/首次启动都会遭遇该窗口）。 |
| N1 | 非阻断 | **`wss_events` 并发重复行**：影子激活后窗口快照（limit 200）出现 83 个重复 key（同 kind+token 2 行 = live+shadow）；无唯一约束、无写错误。 | 设计上容忍（JS 注释明示多实验并发各写一份）；仅窗口期冗余数据；如需去重可后续按 `(kind,token,tx)` 幂等（DDL/表结构改动需另行评审）。 |
| N2 | 非阻断 | **`wss_price_ticks` 首写者胜残留**：与 JS 同款 `ignore-duplicates`，影子先写时其行被保留；resolver 统计 `senderNull=6`，存在极小概率影子先写入 NULL sender 行而 JS 后写被忽略。 | 语义与多实验设计一致；未观察到错误/异常；生产双写窗口内风险很低。 |
| N3 | 非阻断 | 停止日志有 `totalTrades=undefined`（JS parity 文案），其余终态 JSON 正常。 | 仅文案；可后续清理。 |
| N4 | 非阻断 | quote-map 全表加载（同 JS 逻辑）随 `wss_events` 增长无上限扩展（本次 3.83M 行 → ~5.5min/7.1GB）；与 B1 同源。 | 与 B1 一并修（分页/水位/异步化）。 |
| N5 | 范围/样本 | 影子 15 分钟中前 ~5.5 分钟被启动加载占用，活跃窗口 ~7 分钟；共同 token 信号数 0/0、成交 0/0。 | 未发现差异但统计效力低；后续 B1 修复后可跑更长/多窗影子对拍。 |
| N6 | 环境 | 182 主树 HEAD 落后最新 main（`3edb9f6e3` vs `80f60b318`），本次用隔离 worktree 锚定最新 main 并打印版本；未改主树。 | 已按隔离/闸门纪律执行。 |

## 7. 清理状态与残余

- 182：隔离 worktree `/home/ubuntu/rm-m5-shadow-run`（含 `.env` 副本）已删除；build target `/home/ubuntu/rm-m5-shadow-target`（193M）已删除；临时 curl 配置 0 残留；上传的 `/tmp/rm-shadow-*.cjs` 已删除；无 `richer-cli engine -e f7a1b16d…` 残留进程；锁文件不存在；小证据保留 `/home/ubuntu/rm-m5-shadow-evidence/{shadow-engine.log,compare.json,verify.json}`（共 ~41KB，脱敏）；主树 HEAD `3edb9f6e3…` 未变、主树 `config/.env` 未动；现有 live PID 1465911 仍在跑、DB 仍 `running`。
- DB：影子实验行 `f7a1b16d…` 及其 106 个 `experiment_tokens`、快照等全部保留（未删任何实验/数据）；`wss_events` 并发重复行为副产品（按设计容忍）。
- 本地：仅新增分支 `feat/m5-prod-shadow-run`（worktree `/private/tmp/rm-m5-shadow`）的报告/证据与 README/spec 注记；未改 main、未 push、未碰 Desktop 仓库。

## 8. 是否具备进 live canary 条件

- **当前不建议直接进真实 live canary**：应先修复 B1（启动期同步 quote-map 全表加载导致的 5–6 分钟主循环阻塞、7GB 内存尖峰、强制重连与启动窗 token 丢失），并补齐 pending-log 重连恢复；否则 live 重启/冷启动期间可能漏掉新币并给主机造成压力。
- 若 B1 修复并复测（同样本 15 分钟影子 + 启动窗 token 零丢失），剩余 N1–N4 可在 canary 方案里明确接受（`wss_events` 冗余、首写者胜、quote-map 扫描优化）。
- 本次仅完成「生产影子」；**未做真实 live canary，未标 Gate 4/5/M5 完成**；钱包/单写者安排（live 单写者、同一钱包不双写、实验 id 唯一）留待下一阶段另行评审。

## 9. 证据文件

- `docs/rust-migration/gates/m5-prod-shadow-run-evidence.json`（脱敏；环境/安全审计/运行/DB/对照/B-N/清理全量记录；无 key、无完整含密 URL）
- 本地原始日志 `/private/tmp/rm-m5-evidence/shadow-engine.log`、`compare.json`（不随仓库分发）
- 182 小证据 `/home/ubuntu/rm-m5-shadow-evidence/{shadow-engine.log,compare.json,verify.json}`
