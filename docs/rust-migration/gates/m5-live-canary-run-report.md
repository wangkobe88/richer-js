# M5 真实 live canary 首次运行报告（维护窗；同执行器钱包；阻断发现：零买入触发）

- 日期：2026-12-25（UTC 06:38–07:13 维护窗）
- 授权：用户明确「授权维护窗短暂停正式 live 复用同钱包」（2026-12-25）；独立钱包不可得（182 仅 1 个执行器 `98ed90fd-2f61-45ab-a4dd-a3793d3d694f`，正被正式 live 独占），故按维护窗方案执行：停正式 live → Rust canary 实验 → 恢复正式 live；全程单写者、保留全部实验行、不删任何行。
- 代码/二进制：main `eca4db56b`（含 B1 流式 quote-map 修复 `7a4b7e010` + QA DEF-1 退避修复 `a30fe590e`）；182 隔离 worktree `/home/ubuntu/rm-m5-canary`；release `richer-cli` sha256 `c85bb8ea6b68021552fc0f1eafa69773197a456e9259811473e94d7bba2a797a`（离线 `--locked` 构建 3m31s）；未改 182 主树（HEAD `3edb9f6e3`）。
- 结论：**canary 未通过真实买卖闭环验收**（0 信号/0 成交，真实买/卖/回执/余额差/SIGTERM 优雅停未验证），发现 **B-LIVE-1（阻断：Rust live 实时路径 30min/183 币零买入触发）** 与 **B-LIVE-2（停止时 ERROR：统计服务未注入）**；已恢复正式 live 并另分支修复 B-LIVE-1/2。**不构成 Gate 4/5/M5 完成**。

## 1. 实验与环境

| 项 | 值 |
|---|---|
| 正式 live（被短暂停） | `a000d92c-a5d9-46f2-96e1-b69de60ad3cc`（`live-20261224-r2a-s2`，PID 1465911，JS，`both`，v185 主包，perCardBNB 0.001，12 激活点位类型） |
| 维护窗前状态 | 生产近 24h 78 笔成交（38 币）；FIFO 复核**无未平仓持仓**（flat）；钱包余额 0.624121940968602557 BNB |
| 停正式 live | 2026-12-25T06:38:54Z 发送 `SIGTERM`；2s 内优雅退出（日志 `引擎已停止`/`ExperimentFactory.updateStatus status=stopped`），锁释放、无残留引擎进程、DB status=stopped。停时 `WSS` 统计正常（reconnects=0，resolver errors=0，quoteSetPersistLoaded=3,820,639） |
| canary 实验（新行，保留） | `2cc7a481-7b79-49b9-b9e2-44a1386f36b3`（`rust-live-canary-20261225`，`trading_mode=live`，`platform=both`，`stopped`） |
| canary 配置 | 由 `scripts/clone-experiment.cjs --src a000d92c… --per-card-bnb 0.001` 克隆；除克隆必剥 `strategyResolved` 外与生产一致（strategyId `479f3109-41ac-4424-bb2b-5309c47ee88a` = `trading-standard-v1` v185，executorId `98ed90fd…`，perCardBNB 0.001，12 激活点位类型，buySignalMaxPerToken 15，live reserve 0.01/滑点 20%/maxGas 10 gwei） |
| 启动前校验 | `engine -e 2cc7a481 --dry-run --approve-live --force` → RC=0，初始/策略/SPT8 日志/钱包 0.624121940968602557 BNB、持仓恢复 0 代币、不写状态；`run-engine -e 2cc7a481 --force` → 正确拒绝「live 实验不能用 run-engine 启动」；`engine --status` 停在 stopped、无锁残留 |
| canary 运行 | `setsid nohup richer-cli engine -e 2cc7a481 --approve-live --force --max-runtime-ms 1800000`；DB `started_at=06:39:06.329Z`，`stopped_at=07:09:08.047Z`（30min 兜底到点自动 stop）；期间正式 live 全程停（无并发写者） |
| 恢复正式 live | 2026-12-25T07:12:30Z `setsid nohup node main.js start-experiment -e a000d92c… --force`（182 主树，日志 `logs/live-start-a000d92c-r2-20261225.out`）；新 PID 3741395；`live 持仓恢复完成: 0 个代币, cash=286.39 USD`、`事件循环已启动`、`引擎启动 mode=live`；DB status=running、`started_at=07:13:06.371Z`；重启后 `[ERROR]=0`。维护窗停正式 live 约 33.5 分钟 |

## 2. Rust canary 实测结果（范围限定）

- **启动/采集（正常）**：
  - 双平台 collector 订阅确认（fourmeme id=1/2/3，flap id=1/2），TokenCreate 回填：fourmeme `141361832→141361990`（水位 141361882，链上 1/已存在 1/补写 0）、flap `141361904→141361992`（水位 141361954，链上 2/已存在 2/补写 0）；
  - **B1 流式 quote-map 修复生效**：`QuoteSet 持久映射加载(异步流式): workers=16 页大小=1000` → `3,830,194 条 → 非BNB计价=705,188 水位=141362081`（约 2–3min，非阻塞：期间新币持续入池）；回放 `blocks 141361981→141362269（水位增量） events=8`；`回放缺口暂存重放 350 条（换算=54）` 全部重放；
  - 调度/成交处理期间 **`[ERROR]` 仅在停止时 1 条（B-LIVE-2）**，无 `落库失败`、无 `因子门异常`、无 `强制重连`；collector 停止统计：`submitted=8421 eoaFast=419 routerMapHits=1216 routerMapMisses=6786 blockPulls=283 wssTxResolved=6266 wssTxLookups=6523 wssTxFallbacks=520 wssOverflows=0 rpcErrors=0 callTimeouts=0 senderNull=0 pushFailures=0`；RSS 启动加载后约 797MB（峰值），进程正常退出；
  - **因子/评估在跑但无触发**：183 个新币入池；结束 metrics `factorsUpdated:7040 debounceFired:1014`；**0 次 `BuyEval 触发买入策略` 日志、0 `strategy_signals` 行、0 `trades` 行**；wallet 链上余额未变（无发单）；canary 结束 `stats=null`（无成交统计）。
- **B-LIVE-1（阻断）零买入触发**：Rust canary 30min / 183 币 / factorsUpdated 7040 / debounceFired 1014 → 零触发、零信号；对照 JS 生产近 6h 130 条 BUY 信号（含 06:34–06:36 的 P33/P29/P26），且 M2 回测多窗 parity 通过，说明回测买腿/门链正确但**实时 live 链路（collector→FA 两阶段喂食/factor 构建/买腿去抖评估/配置覆盖等）存在差异**，需根因修复后再复测。更早 5min 虚拟 shadow（`f7a1b16d`，3076 factorsUpdated/146 debounceFired）同样 0 信号，可作低成本复现载体（虚拟模式无需停生产 live）。
- **B-LIVE-2（停止 ERROR，非阻断但违反完整性）**：到点 stop 时日志 `[ERROR] 计算统计数据失败: 统计服务未注入`；`finalStatus=stopped` 正常、锁释放正常；`引擎停止 totalTrades=undefined` 为已留档 N3 文案。
- **未验证项（canary 未覆盖）**：真实买/卖成交与回执、余额差实收、portfolio 对账、链上核对、live 持仓/卡账本重启恢复、失败路径（现金门/高税拒买等）、SIGTERM/SIGINT 单信号优雅停实测（本次由 `--max-runtime-ms` 到点 stop；SIGTERM 优雅停单测已有）——待 B-LIVE-1 修复后重新 canary。
- **canary 数据清理**：未删除任何实验行/交易/信号；`2cc7a481` 行保留 stopped；`wss_price_ticks` 行（exp_id NULL）按设计保留；`wss_events` 无并发双写（正式 live 已停）。182 证据 `/home/ubuntu/rm-canary-evidence/rust-canary-engine.log`（66KB）；worktree/target 待复测后清理。

## 3. 后续

1. 分支 `fix/m5-live-buy-trigger`（并行）定位并修复 B-LIVE-1/B-LIVE-2；虚拟 shadow 复现验证触发/信号（不发真实单）。
2. 修复 QA 后再次短维护窗 canary（同钱包、同方案），目标至少 1 笔真实买+卖闭环、回执/余额差/DB 行/优雅停（SIGTERM）验证；仍保留全部实验行并恢复正式 live。
3. 本报告不标 Gate；M5 Gate 5 仍待 real canary 通过。
